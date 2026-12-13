/**
 * Pure conclusion-card helpers for Group Room Bot replies (D103).
 * - Extracts the first paragraph (before the first blank line) as an untrusted display summary.
 * - Extracts deduplicated workspace/file Markdown links outside fenced code blocks for the single-line deliverables bar.
 * Zero `node:*` imports; safe for both browser/client and test environments.
 *
 * @module dsh-acp-resume/client/room-reply-card
 */

export interface ReplySummaryResult {
  /** Plain single/multi-line summary from the reply's first real prose paragraph (untrusted display only). */
  readonly summary: string
  /** True when the full reply contains additional paragraphs, blocks, or length beyond the collapsed preview. */
  readonly hasMore: boolean
  /** Total codepoint length of the trimmed full reply (for "展开全文 · N 字" affordance). */
  readonly totalChars: number
}

export interface ReplyDeliverableFile {
  /** Human-readable label shown in the deliverables row (basename or clean link text). */
  readonly label: string
  /** Original link href as written in Markdown. */
  readonly href: string
  /** Path passed to `onPreviewFile` / `onOpenWorkspacePath` (`file://` stripped & decoded). */
  readonly path: string
}

const EXTERNAL_URI_RE = /^(?:https?:|mailto:|tel:|data:|javascript:|#)/i
const ATX_HEADING_RE = /^#{1,6}\s+\S/
const HR_OR_SETEXT_RE = /^(?:[-=*_]{3,}|={2,})\s*$/
const BOLD_ONLY_LINE_RE = /^\*\*[^*\n]{1,64}\*\*[：:]?\s*$/
const SECTION_TITLE_RE = /^(?:[一二三四五六七八九十百]+[、.．]\s*|(?:（|\()[一二三四五六七八九十\d]+(?:）|\))\s*|第[一二三四五六七八九十\d]+[章节部分步点条]\s*|\d+(?:\.\d+)*[、.)）]\s*)/
const COLON_LABEL_LINE_RE = /^[^\n。！？.!?]{2,36}[：:]\s*$/

/**
 * True when a single line is a structural heading/section title rather than prose conclusion text.
 * Used to skip ALL leading heading lines (e.g. `# 架构师视角：0.1.0 风险清单`, `## 一、现状`, `**核心总结**`, `---`)
 * so kiro-cli replies that open with stacked titles still display their first real prose conclusion (D103 B3).
 */
function isStructuralHeadingLine(rawLine: string): boolean {
  const line = rawLine.trim()
  if (line === '') return true
  if (ATX_HEADING_RE.test(line)) return true
  if (HR_OR_SETEXT_RE.test(line)) return true
  if (BOLD_ONLY_LINE_RE.test(line)) return true
  if (COLON_LABEL_LINE_RE.test(line)) return true
  // Short numbered/Chinese-numeral section title without sentence-ending punctuation (e.g. "一、现状", "1. 架构背景").
  if (SECTION_TITLE_RE.test(line)) {
    const plain = stripInlineMarkdown(line)
    if (Array.from(plain).length <= 42 && !/[。！？!?]/.test(plain)) {
      return true
    }
  }
  return false
}

function isFencedOrTableBlock(block: string): boolean {
  const first = block.split('\n')[0]?.trim() ?? ''
  if (/^(`{3,}|~{3,})/.test(first)) return true
  const lines = block.split('\n').map(l => l.trim()).filter(l => l !== '')
  return lines.length >= 2 && lines.every(l => l.startsWith('|'))
}

function stripInlineMarkdown(text: string): string {
  return text
    // Normalize HTML `<br>` breaks into newlines
    .replace(/<br\s*\/?>/gi, '\n')
    // Strip leading heading markers if a fallback heading is rendered
    .replace(/^#{1,6}\s+/gm, '')
    // Strip leading list bullet markers (`- `, `* `, `+ `) on summary bullets
    .replace(/^[ \t]*[-*+]\s+/gm, '')
    // Strip leading blockquote markers
    .replace(/^[ \t]*>\s?/gm, '')
    // Markdown links `[label](href)` and reference links `[label][ref]` -> `label`
    .replace(/!?\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))+\)/g, '$1')
    .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    // Inline code `` `code` `` -> `code` (including multi-backtick spans)
    .replace(/`+([^`\n]+)`+/g, '$1')
    // Bold / italic / strikethrough markers (including multiline bold spans)
    .replace(/\*\*([\s\S]+?)\*\*/g, '$1')
    .replace(/__([\s\S]+?)__/g, '$1')
    .replace(/~~([\s\S]+?)~~/g, '$1')
    .replace(/(^|[\s(（【「])\*([^*\n]+)\*(?=[\s,，.。!！?？)）】」]|$)/g, '$1$2')
    // Strip any stray unmatched `**` or `__` tokens left by truncated/nested Markdown
    .replace(/\*\*/g, '')
    .replace(/(^|\s)__(?=\S)|(?<=\S)__(\s|$)/g, '$1$2')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/**
 * Split normalized Markdown into top-level blank-line-separated blocks WITHOUT splitting inside
 * fenced code blocks (```` ``` ```` / `~~~`), so blank lines inside `mermaid` / `flowchart` fences
 * can never leak into collapsed conclusion summaries (1.9.4).
 */
function splitTopLevelMarkdownBlocks(normalized: string): string[] {
  const lines = normalized.split('\n')
  const blocks: string[] = []
  let current: string[] = []
  let fenceChar: '`' | '~' | undefined
  let fenceLen = 0

  const flush = () => {
    const joined = current.join('\n').trim()
    if (joined !== '') blocks.push(joined)
    current = []
  }

  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch !== null) {
      const ch = fenceMatch[1]![0] as '`' | '~'
      const len = fenceMatch[1]!.length
      if (fenceChar === undefined) {
        const rest = trimmed.slice(len)
        if (!rest.includes(fenceMatch[1]!)) {
          fenceChar = ch
          fenceLen = len
        }
      } else if (ch === fenceChar && len >= fenceLen && trimmed.slice(len).trim() === '') {
        fenceChar = undefined
        fenceLen = 0
      }
      current.push(line)
      continue
    }
    if (fenceChar === undefined && line.trim() === '') {
      flush()
      continue
    }
    current.push(line)
  }
  flush()
  return blocks
}

/**
 * Extract the first real prose conclusion paragraph of a Bot reply for the collapsed Conclusion Card (D103 B3).
 * - Skips ALL consecutive leading structural headings/titles (`#`, `##`, `一、`, `1.`, `**title**`, `---`, `label:`),
 *   both across separate blocks and at the top of a multi-line block, plus leading code fences/tables when prose follows.
 * - Falls back to the first heading ONLY when the entire reply has no prose body at all.
 * - Marks `hasMore: true` whenever additional blocks/headings were skipped, or summary exceeds 3 lines / 220 chars.
 */
export function extractReplySummary(rawOutput: string): ReplySummaryResult {
  const normalized = rawOutput.replace(/\r\n/g, '\n').trim()
  if (normalized === '') return { summary: '', hasMore: false, totalChars: 0 }
  const totalChars = Array.from(normalized).length

  const rawBlocks = splitTopLevelMarkdownBlocks(normalized)
  if (rawBlocks.length === 0) return { summary: '', hasMore: false, totalChars }

  let chosenSummary: string | undefined
  let chosenIndex = 0
  let skippedLeading = false

  for (let i = 0; i < rawBlocks.length; i += 1) {
    const block = rawBlocks[i]!
    if (isFencedOrTableBlock(block)) {
      skippedLeading = true
      continue
    }
    const lines = block.split('\n')
    let firstBodyLine = 0
    while (firstBodyLine < lines.length && isStructuralHeadingLine(lines[firstBodyLine]!)) {
      firstBodyLine += 1
    }
    if (firstBodyLine >= lines.length) {
      skippedLeading = true
      continue
    }
    if (firstBodyLine > 0) skippedLeading = true
    const candidate = stripInlineMarkdown(lines.slice(firstBodyLine).join('\n'))
    if (candidate !== '') {
      chosenSummary = candidate
      chosenIndex = i
      break
    }
    skippedLeading = true
  }

  // Fallback: reply consists solely of headings/titles or a code block with zero prose.
  const firstBlockLines = rawBlocks[0]!.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^(`{3,}|~{3,})/.test(l))
  const fallbackFirstLine = firstBlockLines[0] ?? rawBlocks[0]!.split('\n').find(l => l.trim() !== '') ?? rawBlocks[0]!
  const summary = chosenSummary ?? stripInlineMarkdown(fallbackFirstLine)
  const lineCount = summary === '' ? 0 : summary.split('\n').length
  const hasMore = skippedLeading
    || rawBlocks.length > chosenIndex + 1
    || lineCount > 3
    || Array.from(summary).length > 220

  return { summary, hasMore, totalChars }
}

const MENTION_BOUNDARY_RE = /^[\s,，;；:：!！?？.。、)）\]】}」』"'\n\r\t]/

/**
 * Strip ONLY leading routing `@<member>` tokens that correspond 1:1 to `mentionNames`
 * (the recipients already shown in the `→ <recipients>` tag outside the bubble, D105).
 *
 * Strictly preserves:
 * - Mid-text `@member` references (e.g. `让 @构建师 看一下`)
 * - Non-member `@` tokens (e.g. `@types/react`, `user@example.com`)
 * - Inline code or fenced code blocks (e.g. `` `@验证官` 请看 ``)
 * Never mutates persisted `groups/<id>.jsonl` text; display-layer only.
 */
export function stripLeadingRoutingMentions(rawText: string, mentionNames: readonly string[] = []): string {
  if (rawText === '' || mentionNames.length === 0) return rawText.trim()
  const sortedNames = [...mentionNames]
    .map(n => n.trim())
    .filter(n => n !== '')
    .sort((a, b) => b.length - a.length)
  if (sortedNames.length === 0) return rawText.trim()

  const normalized = rawText.replace(/\r\n/g, '\n')
  let rest = normalized.replace(/^[ \t\n]+/, '')
  let matchedAny = false

  while (rest.startsWith('@') || rest.startsWith('＠')) {
    const afterAt = rest.slice(1)
    const afterAtLower = afterAt.toLowerCase()
    let matchedLen: number | undefined
    for (const name of sortedNames) {
      if (afterAtLower.startsWith(name.toLowerCase())) {
        const tail = afterAt.slice(name.length)
        if (tail === '' || MENTION_BOUNDARY_RE.test(tail)) {
          matchedLen = 1 + name.length
          break
        }
      }
    }
    if (matchedLen === undefined) break
    matchedAny = true
    rest = rest.slice(matchedLen).replace(/^[ \t,，;；:：、\n]+/, '')
  }

  return matchedAny ? rest.trimEnd() : normalized.trim()
}

/**
 * Build the folded 1-line preview for a long user post in the Group Room (D103 R2 + D105):
 * strips leading routing `@member` tokens and blank lines so the folded line shows the
 * actual task title / first prose sentence instead of `@A @B @C`.
 */
export function extractUserPostPreview(rawText: string, mentionNames: readonly string[] = []): string {
  const stripped = stripLeadingRoutingMentions(rawText, mentionNames)
  if (stripped === '') return ''
  const firstLine = stripped.split('\n').map(l => l.trim()).find(l => l !== '')
  return firstLine ?? stripped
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
