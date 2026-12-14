/**
 * Client-side classification of backend fault sentences emitted with `stopReason: 'completed'`
 * (D116 appendix / D117 Phase 3a).
 *
 * Host turn logs and `stopReason` remain truthful and untouched; only the UI elevates a
 * zero-tool-call, exact-phrase fault reply into a red failure card with "换新会话 / 重试".
 *
 * Zero `node:*` imports.
 *
 * @module dsh-acp-resume/client/backend-fault-reply
 */

import type { ViewBlock } from './turn-blocks.tsx'

/**
 * Fixed literal phrases indicating the backend failed to launch/run the model executor
 * rather than producing a normal assistant reply. Strictly literal substring matching
 * (no generic regexes) so normal replies or single-character typos never false-trigger.
 */
export const BACKEND_FAULT_PHRASES = [
  'failed to construct executor',
  'unknown model key',
  'model not found',
  'not logged in',
  'command not found',
] as const

const MAX_FAULT_OUTPUT_CHARS = 400
const MAX_FAULT_NON_EMPTY_LINES = 2

export interface FaultReplyCandidate {
  readonly stopReason: string
  readonly output: string
  readonly toolCallCount?: number
  readonly changedFiles?: readonly unknown[]
  readonly activities?: readonly unknown[]
}

/**
 * Returns `true` ONLY when a settled `completed` reply has ZERO tool calls and its
 * entire output is a compact backend fault message matching one of the 5 fixed phrases.
 */
export function isBackendFaultReply(
  entry: FaultReplyCandidate,
  loadedBlocks?: readonly ViewBlock[],
): boolean {
  if (entry.stopReason !== 'completed') return false
  if (entry.toolCallCount !== undefined && entry.toolCallCount > 0) return false
  if ((entry.changedFiles?.length ?? 0) > 0) return false
  if ((entry.activities?.length ?? 0) > 0) return false
  if (loadedBlocks !== undefined && loadedBlocks.some(b => b.kind === 'tool')) return false

  const trimmed = entry.output.trim()
  if (trimmed === '' || trimmed.length > MAX_FAULT_OUTPUT_CHARS) return false
  if (trimmed.startsWith('```') || trimmed.startsWith('>')) return false
  if (/\r?\n\s*\r?\n/.test(trimmed)) return false
  const nonEmptyLines = trimmed.split(/\r?\n/).filter(line => line.trim() !== '')
  if (nonEmptyLines.length === 0 || nonEmptyLines.length > MAX_FAULT_NON_EMPTY_LINES) return false

  const lower = trimmed.toLowerCase()
  return BACKEND_FAULT_PHRASES.some(phrase => lower.includes(phrase))
}
