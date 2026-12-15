/**
 * Browser-local per-group seen reply watermark (`localStorage`, D123).
 * Never sent to Host — "whether this screen has seen the latest Bot reply" is strictly client-local.
 * @module dsh-acp-resume/client/group-seen-storage
 */

export const GROUP_SEEN_SEQ_STORAGE_KEY = 'dsh-acp-resume:group-seen-seq:v1'

export function parseGroupSeenSeqs(raw: string | null): Readonly<Record<string, number>> {
  if (raw === null || raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) {
        out[k] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function readGroupSeenSeqs(): Readonly<Record<string, number>> {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return {}
    return parseGroupSeenSeqs(window.localStorage.getItem(GROUP_SEEN_SEQ_STORAGE_KEY))
  } catch {
    return {}
  }
}

export function writeGroupSeenSeq(groupId: string, seq: number): Readonly<Record<string, number>> {
  const prev = readGroupSeenSeqs()
  if (!Number.isSafeInteger(seq) || seq <= 0) return prev
  const current = prev[groupId] ?? 0
  if (seq <= current) return prev
  const next: Record<string, number> = { ...prev, [groupId]: seq }
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota or private-mode restrictions degrade cleanly to in-memory state.
  }
  return next
}
