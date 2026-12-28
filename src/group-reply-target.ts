/**
 * Pure implicit reply-target resolution for Group Room posts without explicit `@mentions` (D103 Node 15 + D105 + 2.1.1).
 * Shared verbatim by host (`src/pool.ts`) and client (`src/client/GroupRoomView.tsx`) so composer preview
 * and actual delivery can NEVER drift. Zero `node:*` imports.
 *
 * Priority rules (2.1.1 Decision A — visually bottom-most member card wins):
 * 1. Tail non-system/non-handoff entry is a user `post` with explicit `@` mention(s) -> pick its LAST mentioned
 *    current member (skip if that member errored on this post).
 * 2. Visually bottom-most member card in the stream (comparing completed replies and in-flight running cards by
 *    their owning post block `blockSeq`, then call order inside the same block, then `seq`/`startedAt`):
 *    - An earlier Bot still running higher up in the stream NEVER hijacks routing from a Bot whose card is below it.
 *    - If the bottom-most card is a running Bot -> steer it; if it is a completed reply -> follow up with that Bot.
 *    - Tail system notices, handoff events, or unmentioned posts are skipped upward.
 * 3. Earlier explicit `@` user post whose target did not error on that post -> pick its last target.
 * 4. Otherwise fall back to `hostChatId` when present and still in the group (`reason: 'host'`).
 *
 * @module dsh-acp-resume/group-reply-target
 */

export interface ImplicitGroupReplyEntry {
  readonly kind: 'post' | 'reply' | 'system' | 'handoff' | 'handoff-migrated' | 'user-ask' | 'attention-dismissed'
  readonly seq?: number
  readonly inReplyToSeq?: number
  readonly chatId?: string
  readonly stopReason?: string
  readonly mentions?: readonly string[]
  readonly routedToHost?: true
  readonly routedToLastReplier?: true
  /** Focus Direct turn (`postToGroupMember`, D107); folded into a strip in Group Room and excluded from implicit routing. */
  readonly direct?: true
}

export interface ImplicitGroupInFlightMember {
  readonly chatId: string
  readonly startedAt: number
  /** Owning user post `seq` for this running turn (positions the card accurately in the stream, 2.1.1). */
  readonly inReplyToSeq?: number
}

export interface ImplicitGroupReplyTarget {
  readonly chatId: string
  readonly reason: 'last-replier' | 'host'
}

function isExplicitMentionPost(item: ImplicitGroupReplyEntry): boolean {
  return (
    item.kind === 'post'
    && Array.isArray(item.mentions)
    && item.mentions.length > 0
    && item.routedToHost !== true
    && item.routedToLastReplier !== true
  )
}

function pickLastExplicitTarget(
  post: ImplicitGroupReplyEntry,
  memberChatIds: ReadonlySet<string>,
  failedKeys: ReadonlySet<string>,
): string | undefined {
  const mentions = post.mentions
  if (mentions === undefined || mentions.length === 0) return undefined
  for (let j = mentions.length - 1; j >= 0; j -= 1) {
    const id = mentions[j]!
    if (!memberChatIds.has(id)) continue
    if (post.seq !== undefined && failedKeys.has(`${post.seq}:${id}`)) continue
    return id
  }
  return undefined
}

function callOrderRankFor(
  post: ImplicitGroupReplyEntry | undefined,
  chatId: string,
): number {
  if (post === undefined || post.routedToHost === true || post.routedToLastReplier === true) {
    return Number.MAX_SAFE_INTEGER
  }
  const idx = post.mentions?.indexOf(chatId) ?? -1
  return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER
}

export function resolveImplicitGroupReplyTarget(
  entries: readonly ImplicitGroupReplyEntry[],
  memberChatIds: ReadonlySet<string>,
  hostChatId: string | undefined,
  inFlightMembers?: readonly ImplicitGroupInFlightMember[],
): ImplicitGroupReplyTarget | undefined {
  const failedKeys = new Set<string>()
  const postBySeq = new Map<number, ImplicitGroupReplyEntry>()
  const directPostSeqs = new Set<number>()
  for (const item of entries) {
    if (item.kind === 'post' && item.seq !== undefined) {
      postBySeq.set(item.seq, item)
      if (item.direct === true) directPostSeqs.add(item.seq)
    }
    if (
      item.kind === 'reply'
      && item.stopReason !== 'completed'
      && item.inReplyToSeq !== undefined
      && item.chatId !== undefined
    ) {
      failedKeys.add(`${item.inReplyToSeq}:${item.chatId}`)
    }
  }
  const isDirectEntry = (item: ImplicitGroupReplyEntry): boolean =>
    item.direct === true
    || (item.kind === 'reply' && item.inReplyToSeq !== undefined && directPostSeqs.has(item.inReplyToSeq))

  // Rule 1: Tail non-system/non-handoff/non-direct entry is an explicit `@` user post -> target its last mentioned member.
  let tail: ImplicitGroupReplyEntry | undefined
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!
    if (isDirectEntry(item)) continue
    if (item.kind === 'post' || item.kind === 'reply') {
      tail = item
      break
    }
  }
  if (tail !== undefined && isExplicitMentionPost(tail)) {
    const explicit = pickLastExplicitTarget(tail, memberChatIds, failedKeys)
    if (explicit !== undefined) return { chatId: explicit, reason: 'last-replier' }
  }

  // Rule 2: Visually bottom-most member card in the stream (completed reply OR running card).
  // Position each card by `(blockSeq, callOrderRank, tieBreaker)` matching `room-flow-order.ts`.
  interface MemberCardCandidate {
    readonly chatId: string
    readonly blockSeq: number
    readonly callRank: number
    readonly isRunning: boolean
    readonly seq: number
    readonly startedAt: number
  }
  let bottomCard: MemberCardCandidate | undefined
  const isLowerInStream = (candidate: MemberCardCandidate, current: MemberCardCandidate): boolean => {
    if (candidate.blockSeq !== current.blockSeq) return candidate.blockSeq > current.blockSeq
    if (candidate.callRank !== current.callRank) return candidate.callRank > current.callRank
    if (candidate.isRunning !== current.isRunning) return candidate.isRunning
    if (candidate.seq !== current.seq) return candidate.seq > current.seq
    return candidate.startedAt >= current.startedAt
  }

  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i]!
    if (isDirectEntry(item)) continue
    if (
      item.kind === 'reply'
      && item.stopReason === 'completed'
      && item.chatId !== undefined
      && memberChatIds.has(item.chatId)
    ) {
      const seq = item.seq ?? i + 1
      const blockSeq = item.inReplyToSeq !== undefined && item.inReplyToSeq > 0 ? item.inReplyToSeq : seq
      const ownerPost = item.inReplyToSeq !== undefined ? postBySeq.get(item.inReplyToSeq) : undefined
      const cand: MemberCardCandidate = {
        chatId: item.chatId,
        blockSeq,
        callRank: callOrderRankFor(ownerPost, item.chatId),
        isRunning: false,
        seq,
        startedAt: 0,
      }
      if (bottomCard === undefined || isLowerInStream(cand, bottomCard)) {
        bottomCard = cand
      }
    }
  }

  if (inFlightMembers !== undefined && inFlightMembers.length > 0) {
    for (const m of inFlightMembers) {
      if (!memberChatIds.has(m.chatId)) continue
      if (m.inReplyToSeq !== undefined && directPostSeqs.has(m.inReplyToSeq)) continue
      let blockSeq: number | undefined = m.inReplyToSeq !== undefined && m.inReplyToSeq > 0 ? m.inReplyToSeq : undefined
      if (blockSeq === undefined) {
        // Infer owning block from newest non-direct post mentioning this member; if none, it sits as an orphan card at stream bottom.
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const item = entries[i]!
          if (item.kind === 'post' && item.direct !== true && item.mentions?.includes(m.chatId) && item.seq !== undefined) {
            blockSeq = item.seq
            break
          }
        }
      }
      const resolvedBlockSeq = blockSeq ?? Number.MAX_SAFE_INTEGER
      const ownerPost = blockSeq !== undefined ? postBySeq.get(blockSeq) : undefined
      const cand: MemberCardCandidate = {
        chatId: m.chatId,
        blockSeq: resolvedBlockSeq,
        callRank: callOrderRankFor(ownerPost, m.chatId),
        isRunning: true,
        seq: Number.MAX_SAFE_INTEGER,
        startedAt: m.startedAt,
      }
      if (bottomCard === undefined || isLowerInStream(cand, bottomCard)) {
        bottomCard = cand
      }
    }
  }

  if (bottomCard !== undefined) {
    return { chatId: bottomCard.chatId, reason: 'last-replier' }
  }

  // Rule 3: No completed reply or running card yet — scan backwards for an earlier non-direct explicit `@` post.
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!
    if (isDirectEntry(item)) continue
    if (isExplicitMentionPost(item)) {
      const explicit = pickLastExplicitTarget(item, memberChatIds, failedKeys)
      if (explicit !== undefined) return { chatId: explicit, reason: 'last-replier' }
    }
  }

  // Rule 4: Fallback to group's Main Bot (`hostChatId`).
  if (hostChatId !== undefined && hostChatId.trim() !== '' && memberChatIds.has(hostChatId)) {
    return { chatId: hostChatId, reason: 'host' }
  }
  return undefined
}
