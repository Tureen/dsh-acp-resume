/** Safe Markdown bodies and plain-text excerpts for the ACP detail tab & Bot workbench. @module */
import { useMemo } from 'react'
import { MarkdownText, MARKDOWN_COMPACT_CLASS, cleanPreviewResult, useMarkdownLabels } from './panel-chrome.tsx'
import type { PanelTranslate } from './locales.ts'

/**
 * Rewrite `file:///abs/path` (or `file://localhost/abs/path`) inside Markdown link
 * targets `](file://...)` to plain `/abs/path` so DSH's `MarkdownText` routes `agy`-style
 * file URLs through the file-link delegate instead of dead `<a>` tags (D101-G).
 * Leaves fenced code blocks, inline code spans, and plain body prose untouched.
 */
export function rewriteFileSchemeLinks(markdown: string): string {
  if (!markdown.includes('file://')) return markdown
  const lines = markdown.split('\n')
  let fenceChar: '`' | '~' | undefined
  let fenceLen = 0
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch !== null) {
      const ch = fenceMatch[1]![0] as '`' | '~'
      const len = fenceMatch[1]!.length
      if (fenceChar === undefined) {
        // CommonMark: single-line inline code like ```foo``` is NOT an opening fence.
        const rest = trimmed.slice(len)
        if (!rest.includes(fenceMatch[1]!)) {
          fenceChar = ch
          fenceLen = len
          out.push(line)
          continue
        }
      } else if (ch === fenceChar && len >= fenceLen && trimmed.slice(len).trim() === '') {
        fenceChar = undefined
        fenceLen = 0
        out.push(line)
        continue
      }
    }
    if (fenceChar !== undefined) {
      out.push(line)
      continue
    }
    out.push(rewriteInlineLine(line))
  }
  return out.join('\n')
}

function rewriteInlineLine(line: string): string {
  if (!line.includes('](file://')) return line
  let res = ''
  let i = 0
  while (i < line.length) {
    // Skip inline code spans verbatim.
    if (line[i] === '`') {
      let ticks = 1
      while (i + ticks < line.length && line[i + ticks] === '`') ticks += 1
      const marker = '`'.repeat(ticks)
      const close = line.indexOf(marker, i + ticks)
      if (close !== -1) {
        res += line.slice(i, close + ticks)
        i = close + ticks
        continue
      }
    }
    if (line.startsWith('](file://', i)) {
      const targetStart = i + 2
      let end = targetStart
      let depth = 0
      while (end < line.length) {
        const ch = line[end]!
        if (ch === '(') depth += 1
        else if (ch === ')') {
          if (depth === 0) break
          depth -= 1
        } else if (ch === ' ' || ch === '\t') {
          break
        }
        end += 1
      }
      const rawUrl = line.slice(targetStart, end)
      const rewritten = fileUrlToAbsolutePath(rawUrl)
      if (rewritten !== undefined) {
        res += `](${rewritten}`
        i = end
        continue
      }
    }
    res += line[i]
    i += 1
  }
  return res
}

function fileUrlToAbsolutePath(rawUrl: string): string | undefined {
  let rest: string
  if (rawUrl.startsWith('file:///')) {
    rest = rawUrl.slice('file://'.length)
  } else if (rawUrl.startsWith('file://localhost/')) {
    rest = rawUrl.slice('file://localhost'.length)
  } else {
    return undefined
  }
  const hashIdx = rest.indexOf('#')
  const pathPart = hashIdx === -1 ? rest : rest.slice(0, hashIdx)
  const hashPart = hashIdx === -1 ? '' : rest.slice(hashIdx)
  if (!pathPart.startsWith('/')) return undefined
  let decoded = pathPart
  try {
    decoded = decodeURIComponent(pathPart)
  } catch { /* keep raw if malformed percent sequence */ }
  // Preserve spaces encoded so Markdown link parser does not split target.
  const safePath = decoded.includes(' ') ? decoded.replaceAll(' ', '%20') : decoded
  return `${safePath}${hashPart}`
}

/** Extract readable lines before applying the narrow sidebar's excerpt limits. */
export function detailPreview(text: string, maxLines: number) {
  return cleanPreviewResult(text, { maxLines, maxChars: 200 })
}

/** Stable labels retain the official streaming renderer's block cache; `compact` matches DSH ReasoningContent. */
export function DetailMarkdown({ text, t, streaming = false, variant = 'body' }: {
  text: string
  t: PanelTranslate
  streaming?: boolean
  variant?: 'body' | 'compact'
}) {
  const labels = useMarkdownLabels(t)
  const normalized = useMemo(() => rewriteFileSchemeLinks(text), [text])
  return <div className={MARKDOWN_COMPACT_CLASS}>
    <MarkdownText text={normalized} variant={variant} streaming={streaming} omitHtml={true} labels={labels} />
  </div>
}
