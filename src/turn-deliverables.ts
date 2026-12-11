/**
 * Extract files actually modified by a turn's file-writing tool calls (D105).
 *
 * Truth lives strictly in structured `tool` blocks (`toolKind: 'edit' | 'delete' | 'move'`,
 * `diff` content blocks, or explicit file-write tool titles), NEVER in Markdown links
 * mentioned in reply prose and NEVER by guessing shell redirections inside `execute` calls.
 *
 * @module dsh-acp-resume/turn-deliverables
 */

import { isAbsolute, resolve } from 'node:path'
import type { TurnBlock } from './turn-events.js'
import type { LoggedBlock } from './turn-log.js'

/** One file modified during a turn, with optional line-level diff totals. */
export interface TurnChangedFile {
  readonly path: string
  readonly addedLines?: number
  readonly removedLines?: number
}

const MAX_CHANGED_FILES = 64

const WRITE_TOOL_TITLE_RE =
  /^(?:write(?:_file|\s+file)?|edit(?:_file|\s+file)?|create(?:_file|\s+file)?|replace(?:_in_file|\s+in\s+file)?|apply_patch|multi_edit|fs_write|delete_file|remove_file)\b/i

const RAW_INPUT_PATH_KEYS = [
  'path',
  'Path',
  'file_path',
  'filePath',
  'TargetFile',
  'target_file',
  'filename',
  'file',
] as const

type AnyBlock = TurnBlock | LoggedBlock

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

function countLines(text: string): number {
  if (text === '') return 0
  const normalized = text.replace(/\r\n/g, '\n')
  const parts = normalized.split('\n')
  return parts.at(-1) === '' ? Math.max(0, parts.length - 1) : parts.length
}

/**
 * Lightweight deterministic line-change estimator for a single replacement or full-file write.
 * Strips identical leading/trailing lines so localized edits produce accurate `+N -M` counts
 * without O(N^2) LCS blowups on huge files.
 */
function estimateTextChangeStats(
  oldText: string | undefined,
  newText: string | undefined,
): { readonly added: number; readonly removed: number } | undefined {
  if (oldText === undefined && newText === undefined) return undefined
  if (oldText === undefined) {
    return { added: countLines(newText ?? ''), removed: 0 }
  }
  if (newText === undefined) {
    return { added: 0, removed: countLines(oldText) }
  }
  if (oldText === newText) return { added: 0, removed: 0 }
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n')
  const newLines = newText.replace(/\r\n/g, '\n').split('\n')
  if (oldLines.at(-1) === '') oldLines.pop()
  if (newLines.at(-1) === '') newLines.pop()
  let start = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (start < minLen && oldLines[start] === newLines[start]) start += 1
  let oldEnd = oldLines.length - 1
  let newEnd = newLines.length - 1
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1
    newEnd -= 1
  }
  return {
    removed: Math.max(0, oldEnd - start + 1),
    added: Math.max(0, newEnd - start + 1),
  }
}

function extractRawInputStats(rawInput: unknown): { readonly added: number; readonly removed: number } | undefined {
  const rec = asRecord(rawInput)
  if (rec === undefined) return undefined
  // Agy edit_file: { Target, Replacement }
  if (typeof rec['Target'] === 'string' && typeof rec['Replacement'] === 'string') {
    return estimateTextChangeStats(rec['Target'], rec['Replacement'])
  }
  // Kiro / Claude Replace in File: { oldStr, newStr } | { old_str, new_str } | { old_string, new_string }
  const oldPairs: readonly (readonly [string, string])[] = [
    ['oldStr', 'newStr'],
    ['old_str', 'new_str'],
    ['old_string', 'new_string'],
    ['oldText', 'newText'],
  ]
  for (const [oldKey, newKey] of oldPairs) {
    if (typeof rec[oldKey] === 'string' && typeof rec[newKey] === 'string') {
      return estimateTextChangeStats(rec[oldKey], rec[newKey])
    }
  }
  // Full-file write / append: { Content } | { text } | { content } | { file_text }
  for (const key of ['Content', 'text', 'content', 'file_text'] as const) {
    if (typeof rec[key] === 'string') {
      return { added: countLines(rec[key]), removed: 0 }
    }
  }
  return undefined
}

function isFileMutatingTool(block: Extract<AnyBlock, { readonly kind: 'tool' }>): boolean {
  if (block.status === 'failed') return false
  if (block.toolKind === 'execute' || block.toolKind === 'read' || block.toolKind === 'search' || block.toolKind === 'fetch' || block.toolKind === 'think') {
    return false
  }
  if (block.toolKind === 'edit' || block.toolKind === 'delete' || block.toolKind === 'move') {
    return true
  }
  if (block.content?.some(c => c.type === 'diff') === true) {
    return true
  }
  const title = block.title?.trim() ?? ''
  if (title !== '' && WRITE_TOOL_TITLE_RE.test(title)) {
    return true
  }
  return false
}

function canonicalPath(rawPath: string, cwd: string | undefined): string {
  const trimmed = rawPath.trim()
  if (trimmed === '') return ''
  if (isAbsolute(trimmed)) return trimmed
  if (cwd !== undefined && cwd.trim() !== '') return resolve(cwd, trimmed)
  return trimmed
}

/**
 * Extract deduplicated files modified by write/edit/delete/move tool calls in `blocks`,
 * ordered by most recent modification time first.
 */
export function extractChangedFilesFromBlocks(
  blocks: readonly AnyBlock[] | undefined,
  cwd?: string,
): readonly TurnChangedFile[] {
  if (blocks === undefined || blocks.length === 0) return []

  const byKey = new Map<string, {
    path: string
    addedLines: number
    removedLines: number
    hasStats: boolean
    modifiedAt: number
    order: number
  }>()

  const record = (
    rawPath: string,
    modifiedAt: number,
    order: number,
    stats?: { readonly added: number; readonly removed: number },
  ): void => {
    const clean = rawPath.trim()
    if (clean === '') return
    const key = canonicalPath(clean, cwd)
    const existing = byKey.get(key)
    if (existing !== undefined) {
      if (stats !== undefined) {
        existing.addedLines += stats.added
        existing.removedLines += stats.removed
        existing.hasStats = true
      }
      if (modifiedAt >= existing.modifiedAt) {
        existing.modifiedAt = modifiedAt
        existing.order = order
      }
      return
    }
    byKey.set(key, {
      path: key,
      addedLines: stats?.added ?? 0,
      removedLines: stats?.removed ?? 0,
      hasStats: stats !== undefined,
      modifiedAt,
      order,
    })
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!
    if (block.kind !== 'tool' || !isFileMutatingTool(block)) continue
    const modifiedAt = block.endedAt ?? block.startedAt ?? i

    // 1. Structured diff content items (carry exact path + oldText/newText).
    let recordedFromDiff = false
    if (block.content !== undefined) {
      for (const item of block.content) {
        if (item.type !== 'diff') continue
        const p = nonEmptyString(item.path)
        if (p === undefined) continue
        recordedFromDiff = true
        const stats = estimateTextChangeStats(item.oldText ?? undefined, item.newText)
        record(p, modifiedAt, i, stats)
      }
    }
    if (recordedFromDiff) continue

    // 2. Locations (present on both kiro-cli and agy edit calls, even when rawInput is truncated).
    const rawStats = extractRawInputStats(block.rawInput)
    let recordedFromLocations = false
    if (block.locations !== undefined && block.locations.length > 0) {
      const seenInBlock = new Set<string>()
      for (const loc of block.locations) {
        const p = nonEmptyString(loc.path)
        if (p === undefined) continue
        const key = canonicalPath(p, cwd)
        if (seenInBlock.has(key)) continue
        seenInBlock.add(key)
        recordedFromLocations = true
        record(p, modifiedAt, i, seenInBlock.size === 1 ? rawStats : undefined)
      }
    }
    if (recordedFromLocations) continue

    // 3. Fallback to rawInput path fields when locations are absent.
    const rec = asRecord(block.rawInput)
    if (rec !== undefined) {
      for (const key of RAW_INPUT_PATH_KEYS) {
        const p = nonEmptyString(rec[key])
        if (p !== undefined) {
          record(p, modifiedAt, i, rawStats)
          break
        }
      }
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => (b.modifiedAt - a.modifiedAt) || (b.order - a.order))
    .slice(0, MAX_CHANGED_FILES)
    .map(entry => (
      entry.hasStats
        ? { path: entry.path, addedLines: entry.addedLines, removedLines: entry.removedLines }
        : { path: entry.path }
    ))
}
