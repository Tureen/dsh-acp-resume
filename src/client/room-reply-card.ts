/**
 * Pure conclusion-card helpers for Group Room Bot replies (D103).
 * - Extracts the first paragraph (before the first blank line) as an untrusted display summary.
 * - Extracts deduplicated workspace/file Markdown links outside fenced code blocks for the single-line deliverables bar.
 * Zero `node:*` imports; safe for both browser/client and test environments.
 *
 * @module dsh-acp-resume/client/room-reply-card
 */

export interface ReplySummaryResult {
  /** Plain single/multi-line summary from the reply's first paragraph (untrusted display only). */
  readonly summary: string
  /** True when the full reply contains additional paragraphs, blocks, or length beyond the collapsed preview. */
  readonly hasMore: boolean
}

export interface ReplyDeliverableFile {
  /** Human-readable label shown in the deliverables row (basename or clean link text). */
  readonly label: string
  /** Original link href as written in Markdown. */
  readonly href: string
  /** Path passed to `onPreviewFile` / `onOpenWorkspacePath` (`file://` stripped & decoded). */
  readonly path: string
}

const STANDALONE_HEADING_RE = /^#{1,6}\s+\S[^\n]*$/
const EXTERNAL_URI_RE = /^(?:https?:|mailto:|tel:|data:|javascript:|#)/i

function stripInlineMarkdown(text: string): string {
  return text
    // Strip leading heading markers if a paragraph starts with `# `
    .replace(/^#{1,6}\s+/gm, '')
    // Markdown links `[label](href)` -> `label`
    .replace(/!?\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))+\)/g, '$1')
    // Inline code `` `code` `` -> `code`
    .replace(/`([^`]+)`/g, '$1')
    // Bold / italic / strikethrough markers
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[\s(（【「])\*([^*\n]+)\*(?=[\s,，.。!！?？)）】」]|$)/g, '$1$2')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/**
 * Extract the first paragraph (before the first blank line) of a Bot reply for the collapsed Conclusion Card.
 * - If the first block is a standalone Markdown heading (e.g. `## 结论`) followed by a prose paragraph,
 *   uses that prose paragraph as the conclusion so headings never waste the 3-line summary slot.
 * - Marks `hasMore: true` whenever additional paragraphs exist, or the first paragraph exceeds 3 lines / 220 chars.
 */
export function extractReplySummary(rawOutput: string): ReplySummaryResult {
  const normalized = rawOutput.replace(/\r\n/g, '\n').trim()
  if (normalized === '') return { summary: '', hasMore: false }

  const rawBlocks = normalized.split(/\n[ \t]*\n+/).map(b => b.trim()).filter(b => b !== '')
  if (rawBlocks.length === 0) return { summary: '', hasMore: false }

  let chosenIndex = 0
  if (rawBlocks.length > 1 && STANDALONE_HEADING_RE.test(rawBlocks[0]!)) {
    chosenIndex = 1
  }
  const rawPara = rawBlocks[chosenIndex]!
  const summary = stripInlineMarkdown(rawPara)
  const lineCount = summary === '' ? 0 : summary.split('\n').length
  const hasMore = rawBlocks.length > chosenIndex + 1 || lineCount > 3 || Array.from(summary).length > 220

  return { summary, hasMore }
}

function decodeFileHref(href: string): string {
  let clean = href.trim()
  if (clean.startsWith('<') && clean.endsWith('>')) {
    clean = clean.slice(1, -1).trim()
  }
  // Drop optional Markdown title `"..."` or `'...'` after whitespace
  const titleMatch = /^(\S+)\s+["']/.exec(clean)
  if (titleMatch !== null) clean = titleMatch[1]!
  // Drop `#L12-L34` line fragments when resolving file path
  const hashIdx = clean.indexOf('#')
  if (hashIdx >= 0) clean = clean.slice(0, hashIdx)
  if (clean.toLowerCase().startsWith('file://')) {
    let pathPart = clean.slice('file://'.length)
    if (pathPart.toLowerCase().startsWith('localhost/')) {
      pathPart = pathPart.slice('localhost'.length)
    }
    try {
      return decodeURIComponent(pathPart)
    } catch {
      return pathPart
    }
  }
  try {
    return decodeURIComponent(clean)
  } catch {
    return clean
  }
}

function looksLikeWorkspaceFileHref(href: string): boolean {
  const trimmed = href.trim()
  if (trimmed === '' || EXTERNAL_URI_RE.test(trimmed)) return false
  if (trimmed.toLowerCase().startsWith('file://')) return true
  if (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true
  }
  // Relative path with extension or slash (e.g. `docs/report.md`, `src/pool.ts#L10`)
  const withoutHash = trimmed.split('#')[0] ?? ''
  return /(?:^|\/)[^/\s]+\.[a-zA-Z0-9]{1,10}$/.test(withoutHash)
}

function basenameOf(filePath: string): string {
  const clean = filePath.replace(/[/\\]+$/, '')
  const parts = clean.split(/[/\\]/)
  return parts[parts.length - 1] || filePath
}

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let fence: string | undefined
  for (const line of lines) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line)
    if (m !== null) {
      const marker = m[1]!
      if (fence === undefined) {
        fence = marker[0]
      } else if (marker[0] === fence) {
        fence = undefined
      }
      continue
    }
    if (fence === undefined) out.push(line)
  }
  return out.join('\n')
}

/**
 * Extract deduplicated workspace/file Markdown links (`[label](path)`) from a Bot reply outside fenced code blocks.
 */
export function extractReplyFileLinks(rawOutput: string): readonly ReplyDeliverableFile[] {
  if (rawOutput.trim() === '') return []
  const cleaned = stripFencedCodeBlocks(rawOutput)
  const linkRe = /(?<!!)\[([^\]]+)\]\(([^)\n]+)\)/g
  const seen = new Set<string>()
  const files: ReplyDeliverableFile[] = []
  let match: RegExpExecArray | null
  while ((match = linkRe.exec(cleaned)) !== null) {
    const rawLabel = match[1]!.trim()
    const rawHref = match[2]!.trim()
    if (!looksLikeWorkspaceFileHref(rawHref)) continue
    const resolved = decodeFileHref(rawHref)
    if (resolved === '' || seen.has(resolved)) continue
    seen.add(resolved)
    const cleanLabel = stripInlineMarkdown(rawLabel)
    const label = cleanLabel !== '' && cleanLabel.length <= 48 ? cleanLabel : basenameOf(resolved)
    files.push({ label, href: rawHref, path: resolved })
    if (files.length >= 24) break
  }
  return files
}
