/**
 * Browser-local per-group and per-member seen reply watermarks (`localStorage`, D123 / D156).
 * Never sent to Host — "whether this screen has seen a Bot's latest reply" is strictly client-local.
 * @module dsh-acp-resume/client/group-seen-storage
 */

export const GROUP_SEEN_SEQ_STORAGE_KEY = 'dsh-acp-resume:group-seen-seq:v1'
export const GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY = 'dsh-acp-resume:group-member-seen-seq:v1'
export const GROUP_UNREAD_MEMBERS_STORAGE_KEY = 'dsh-acp-resume:group-unread-members:v1'
export const DIRECT_BOT_SEEN_TURN_STORAGE_KEY = 'dsh-acp-resume:direct-bot-seen-turn:v1'
/** Minimum continuous viewport dwell (>=40% visible) after scrolling before marking a reply seen (D158). */
export const MEMBER_REPLY_SEEN_DWELL_MS = 300

export type GroupMemberSeenSeqs = Readonly<Record<string, Readonly<Record<string, number>>>>

const memberSeenListeners = new Set<(next: GroupMemberSeenSeqs) => void>()
const directSeenListeners = new Set<(next: Readonly<Record<string, number>>) => void>()

/** Subscribe to same-tab updates of `GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY` (D211 M1 single source of truth). */
export function subscribeGroupMemberSeenSeqs(listener: (next: GroupMemberSeenSeqs) => void): () => void {
  memberSeenListeners.add(listener)
  return () => { memberSeenListeners.delete(listener) }
}

/** Subscribe to same-tab updates of `DIRECT_BOT_SEEN_TURN_STORAGE_KEY` (D211 M1 single source of truth). */
export function subscribeDirectBotSeenTurns(listener: (next: Readonly<Record<string, number>>) => void): () => void {
  directSeenListeners.add(listener)
  return () => { directSeenListeners.delete(listener) }
}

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

export function parseGroupMemberSeenSeqs(raw: string | null): GroupMemberSeenSeqs {
  if (raw === null || raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, Readonly<Record<string, number>>> = {}
    for (const [groupId, memberMap] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof memberMap !== 'object' || memberMap === null || Array.isArray(memberMap)) continue
      const cleanMembers: Record<string, number> = {}
      for (const [chatId, seq] of Object.entries(memberMap as Record<string, unknown>)) {
        if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) {
          cleanMembers[chatId] = seq
        }
      }
      out[groupId] = cleanMembers
    }
    return out
  } catch {
    return {}
  }
}

export function readGroupMemberSeenSeqs(): GroupMemberSeenSeqs {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return {}
    return parseGroupMemberSeenSeqs(window.localStorage.getItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY))
  } catch {
    return {}
  }
}

/**
 * Monotonically advance per-member seen reply watermarks for `groupId` (D156).
 * Passing an empty `updates` map on an uninitialized group still persists `{}` so
 * legacy one-time initialization runs at most once per group.
 */
export function writeGroupMemberSeenSeqs(
  groupId: string,
  updates: Readonly<Record<string, number>>,
): GroupMemberSeenSeqs {
  const prev = readGroupMemberSeenSeqs()
  const existing = prev[groupId]
  let changed = existing === undefined
  const merged: Record<string, number> = existing === undefined ? {} : { ...existing }
  for (const [chatId, seq] of Object.entries(updates)) {
    if (!Number.isSafeInteger(seq) || seq < 0) continue
    const cur = merged[chatId] ?? -1
    if (seq > cur) {
      merged[chatId] = seq
      changed = true
    }
  }
  if (!changed) return prev
  const next: Record<string, Readonly<Record<string, number>>> = { ...prev, [groupId]: merged }
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota or private-mode restrictions degrade cleanly to in-memory state.
  }
  for (const listener of memberSeenListeners) listener(next)
  return next
}

/**
 * Batch-advance per-member seen reply watermarks across multiple groups atomically (D211).
 * Used for one-time legacy initialization and "全部已读" in the bottom-right anchor.
 */
export function writeGroupMemberSeenSeqsBatch(
  updatesByGroup: Readonly<Record<string, Readonly<Record<string, number>>>>,
): GroupMemberSeenSeqs {
  const prev = readGroupMemberSeenSeqs()
  let changed = false
  const next: Record<string, Readonly<Record<string, number>>> = { ...prev }
  for (const [groupId, updates] of Object.entries(updatesByGroup)) {
    const existing = next[groupId]
    let groupChanged = existing === undefined
    const merged: Record<string, number> = existing === undefined ? {} : { ...existing }
    for (const [chatId, seq] of Object.entries(updates)) {
      if (!Number.isSafeInteger(seq) || seq < 0) continue
      const cur = merged[chatId] ?? -1
      if (seq > cur) {
        merged[chatId] = seq
        groupChanged = true
      }
    }
    if (groupChanged) {
      next[groupId] = merged
      changed = true
    }
  }
  if (!changed) return prev
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota or private-mode restrictions degrade cleanly to in-memory state.
  }
  for (const listener of memberSeenListeners) listener(next)
  return next
}

export function parseDirectBotSeenTurns(raw: string | null): Readonly<Record<string, number>> {
  if (raw === null || raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) {
        out[k] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function readDirectBotSeenTurns(): Readonly<Record<string, number>> {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return {}
    return parseDirectBotSeenTurns(window.localStorage.getItem(DIRECT_BOT_SEEN_TURN_STORAGE_KEY))
  } catch {
    return {}
  }
}

export function writeDirectBotSeenTurns(
  updates: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  const prev = readDirectBotSeenTurns()
  let changed = false
  const next: Record<string, number> = { ...prev }
  for (const [chatId, turns] of Object.entries(updates)) {
    if (!Number.isSafeInteger(turns) || turns < 0) continue
    const cur = next[chatId] ?? -1
    if (turns > cur) {
      next[chatId] = turns
      changed = true
    }
  }
  if (!changed) return prev
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(DIRECT_BOT_SEEN_TURN_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota or private-mode restrictions degrade cleanly to in-memory state.
  }
  for (const listener of directSeenListeners) listener(next)
  return next
}

export function parseGroupUnreadMemberCounts(raw: string | null): Readonly<Record<string, number>> {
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

export function readGroupUnreadMemberCounts(): Readonly<Record<string, number>> {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return {}
    return parseGroupUnreadMemberCounts(window.localStorage.getItem(GROUP_UNREAD_MEMBERS_STORAGE_KEY))
  } catch {
    return {}
  }
}

export function writeGroupUnreadMemberCount(groupId: string, count: number): Readonly<Record<string, number>> {
  const prev = readGroupUnreadMemberCounts()
  const normalized = Number.isSafeInteger(count) && count > 0 ? count : 0
  if ((prev[groupId] ?? 0) === normalized) return prev
  const next: Record<string, number> = { ...prev }
  if (normalized > 0) next[groupId] = normalized
  else delete next[groupId]
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(GROUP_UNREAD_MEMBERS_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota or private-mode restrictions degrade cleanly to in-memory state.
  }
  return next
}

/**
 * Determine whether a virtualized reply card intersects the visible scroll viewport
 * sufficiently to count as "seen" (visible >= 40% of the card or covering >= 40% of viewport, D156).
 * Returns `false` when `viewportHeight <= 0` (pre-layout or hidden container has 0 visible pixels).
 */
export function isMemberReplyCardVisible(
  item: { readonly start: number; readonly size: number },
  scrollTop: number,
  viewportHeight: number,
): boolean {
  if (viewportHeight <= 0) return false
  const itemEnd = item.start + Math.max(0, item.size)
  const viewEnd = scrollTop + viewportHeight
  const overlap = Math.max(0, Math.min(itemEnd, viewEnd) - Math.max(item.start, scrollTop))
  if (overlap <= 0) return false
  return overlap >= item.size * 0.4 || overlap >= viewportHeight * 0.4
}
