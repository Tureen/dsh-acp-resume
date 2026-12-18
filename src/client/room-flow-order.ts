/**
 * Pure post-grouped Group Room stream ordering with stable `postSeq:chatId` keys (1.9.4).
 *
 * Invariants:
 * 1. Post = block: a user post and ALL its replies (settled + running + connecting) stay grouped
 *    together; blocks are ordered strictly by post sequence / creation time.
 * 2. Within each block: post -> settled replies (by completion time `at`, then `seq`) -> active
 *    running/connecting cards (ordered by `@` mention order in `post.mentions`, with implicit/handoff
 *    targets last).
 * 3. Stable key across lifecycle: `connecting` -> `running` -> settled `reply` for `(postSeq, chatId)`
 *    share the EXACT SAME key `${postSeq}:${chatId}` so virtualized rows transform in-place without
 *    remounting or jumping from the bottom of the stream.
 * 4. Handoff tail placement (D116): approved handoff replies (and their running/connecting cards)
 *    land chronologically at the stream tail (`post.seq`), carrying `handoffFromName = A` so their
 *    header displays `← 由 A 交接` without tucking new results back into ancient post blocks.
 * 5. Direct-chat folding (D107): consecutive `direct: true` posts/replies for the same Bot in the
 *    Group Room collapse into one compact `direct-cluster` strip.
 *
 * @module dsh-acp-resume/client/room-flow-order
 */

import type { PanelChat, PanelGroupReplyPost, PanelGroupRoomEntry, PanelGroupSystemNotice, PanelGroupUserPost } from './face.ts'


/**
 * Whether `chatId` actually took `entry` as a mid-turn steer (D173). A steered post whose target ended up queued,
 * dispatched later, dropped, cancelled or failed did not reach that turn, so it is laid out as a plain post for that target.
 */
export function isPostSteeredFor(entry: PanelGroupUserPost, chatId: string): boolean {
  if (entry.steered !== true) return false
  if (entry.steerTargets === undefined || !entry.steerTargets.includes(chatId)) return entry.steerTargets === undefined
  const state = entry.steerStates?.[chatId]?.state
  return state === undefined || state === 'pending' || state === 'steered'
}

export interface FlowMemberLike {
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly chat: PanelChat
}

export interface FlowConnectingInput<M extends FlowMemberLike = FlowMemberLike> {
  readonly member: M
  readonly startedAt: number
  readonly postSeq?: number
  readonly handoffFromName?: string
  readonly handoffRootPostSeq?: number
}

export interface DirectClusterFlowItem {
  readonly kind: 'direct-cluster'
  readonly key: string
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly turnCount: number
  readonly lastAt: number
  readonly lastSeq: number
  readonly running: boolean
  /** True when the user clicked the strip to expand these direct turns in-place inside Group Room (D123 Decision #5). */
  readonly expanded?: boolean
}

export type OrderedRoomFlowItem<M extends FlowMemberLike = FlowMemberLike> =
  | { readonly kind: 'post'; readonly key: string; readonly entry: PanelGroupUserPost }
  | { readonly kind: 'system'; readonly key: string; readonly entry: PanelGroupSystemNotice }
  | {
      readonly kind: 'reply'
      readonly key: string
      readonly postSeq: number
      readonly entry: PanelGroupReplyPost
      readonly handoffFromName?: string
      /** D130 D1: Focus Direct steered posts attached to this turn for inline segmentation (never hoisted above the turn). */
      readonly steeredPosts?: readonly PanelGroupUserPost[]
    }
  | DirectClusterFlowItem
  | {
      readonly kind: 'connecting'
      readonly key: string
      readonly postSeq: number
      readonly member: M
      readonly startedAt: number
      readonly handoffFromName?: string
      /** D130 D1: Focus Direct steered posts attached to this connecting turn. */
      readonly steeredPosts?: readonly PanelGroupUserPost[]
    }
  | {
      readonly kind: 'running'
      readonly key: string
      readonly postSeq: number
      readonly member: M
      readonly handoffFromName?: string
      /** D130 D1: Focus Direct steered posts attached to this running turn for inline segmentation. */
      readonly steeredPosts?: readonly PanelGroupUserPost[]
    }

interface ActiveSlot<M extends FlowMemberLike> {
  readonly kind: 'running' | 'connecting'
  readonly member: M
  readonly startedAt: number
  readonly postSeq: number
  readonly originPostSeq: number
  readonly handoffFromName?: string
}

/**
 * Compute post-grouped Group Room (or Focus Direct View) flow items with stable `postSeq:chatId` keys.
 */
export function buildOrderedRoomFlowItems<M extends FlowMemberLike>({
  scopedEntries,
  membersByChatId,
  connectingMembers,
  roomRunningMembers,
  focusedMember,
  expandedDirectClusters,
}: {
  readonly scopedEntries: readonly PanelGroupRoomEntry[]
  readonly membersByChatId: ReadonlyMap<string, M>
  readonly connectingMembers: readonly FlowConnectingInput<M>[]
  readonly roomRunningMembers: readonly M[]
  readonly focusedMember?: M
  readonly expandedDirectClusters?: ReadonlySet<string>
}): readonly OrderedRoomFlowItem<M>[] {
  if (focusedMember !== undefined) {
    return buildFocusedFlowItems(scopedEntries, connectingMembers, roomRunningMembers, focusedMember)
  }

  // 1. Identify direct: true posts (S1 / D107) that collapse into compact strips.
  const directPostTarget = new Map<number, string>()
  for (const entry of scopedEntries) {
    if (entry.kind === 'post' && entry.direct === true && entry.mentions.length === 1) {
      directPostTarget.set(entry.seq, entry.mentions[0]!)
    }
  }

  // 2. Index replies and handoff posts so every approved handoff reply preserves `handoffFromName`
  // while staying at its chronological tail position (D116 §2: never tucked back into ancient blocks).
  const replyBySeq = new Map<number, PanelGroupReplyPost>()
  const postBySeq = new Map<number, PanelGroupUserPost>()
  const handoffSystemSeqs = new Set<number>()
  const handoffPostFromName = new Map<number, string>()
  for (const entry of scopedEntries) {
    if (entry.kind === 'reply') replyBySeq.set(entry.seq, entry)
    else if (entry.kind === 'post') postBySeq.set(entry.seq, entry)
  }
  for (const entry of scopedEntries) {
    const h = entry.kind === 'post'
      ? entry.handoff
      : (entry.kind === 'system' && entry.event === 'handoff-approved' ? entry.handoff : undefined)
    if (h === undefined) continue
    const fromName = h.fromName
      ?? (h.sourceReplySeq !== undefined ? replyBySeq.get(h.sourceReplySeq)?.authorName : undefined)
    if (fromName !== undefined && fromName !== '') {
      handoffPostFromName.set(entry.seq, fromName)
    }
  }

  // 3. Collect root posts and cluster consecutive direct entries into timeline slots.
  type TimelineSlot =
    | { readonly kind: 'post-block'; readonly post: PanelGroupUserPost }
    | { readonly kind: 'handoff-system-block'; readonly entry: PanelGroupSystemNotice }
    | { readonly kind: 'direct-cluster'; readonly item: DirectClusterFlowItem; readonly entries: PanelGroupRoomEntry[] }
    | { readonly kind: 'orphan-reply'; readonly entry: PanelGroupReplyPost }
    | { readonly kind: 'system'; readonly entry: PanelGroupSystemNotice }

  const activeSet = new Set<string>([
    ...roomRunningMembers.map(m => m.chatId),
    ...connectingMembers.map(c => c.member.chatId),
  ])

  const slots: TimelineSlot[] = []
  const blockReplies = new Map<number, { readonly entry: PanelGroupReplyPost; readonly originPostSeq: number; readonly handoffFromName?: string }[]>()
  const blockPostOrder: PanelGroupUserPost[] = []
  /** Tracks the slot index of each member's active `member-background-activity` notice so only the latest + count shows (1.9.4 P0). */
  const bgNoticeSlotByChat = new Map<string, { readonly index: number; readonly count: number }>()

  // D130 G1: Steered (`补充`) posts stay chronologically at stream tail (replacing D113 B2 hoisting).
  // Track non-direct steer posts, non-steer posts, and settled replies per chatId so ONLY the steered
  // turn's running/settled card migrates beneath its latest matching steer post while keeping its
  // stable `${originPostSeq}:${chatId}` key (zero placeholder under the originating post).
  const steerPostSeqsByChat = new Map<string, number[]>()
  const nonSteerPostSeqsByChat = new Map<string, number[]>()
  const lastSettledReplyByChat = new Map<string, { readonly seq: number; readonly originPostSeq: number }>()
  const migratedHandoffPostSeqs = new Set<number>()

  const minExclusiveFloorFor = (chatId: string, originPostSeq: number): number | undefined => {
    const prev = lastSettledReplyByChat.get(chatId)
    // D134 S2: Retrying the SAME `originPostSeq` (e.g. steered turn failed then retried) inherits
    // its steer anchor so the retry card stays beneath the steer post instead of jumping back above it.
    // A settled reply from a DIFFERENT turn still raises the floor so an older turn cannot steal a later steer.
    if (prev === undefined || prev.originPostSeq === originPostSeq) return undefined
    return prev.seq
  }

  const latestSteerAnchor = (
    chatId: string,
    originPostSeq: number,
    maxExclusiveSeq?: number,
    minExclusiveSeq?: number,
  ): number | undefined => {
    const steers = steerPostSeqsByChat.get(chatId)
    if (steers === undefined || steers.length === 0) return undefined
    const nonSteers = nonSteerPostSeqsByChat.get(chatId)
    for (let i = steers.length - 1; i >= 0; i -= 1) {
      const sSeq = steers[i]!
      if (maxExclusiveSeq !== undefined && sSeq >= maxExclusiveSeq) continue
      if (sSeq <= originPostSeq) break
      if (minExclusiveSeq !== undefined && sSeq <= minExclusiveSeq) break
      if (!blockReplies.has(sSeq)) continue
      const interruptedByNewPost = nonSteers !== undefined
        && nonSteers.some(pSeq => pSeq > originPostSeq && pSeq < sSeq)
      if (interruptedByNewPost) continue
      return sSeq
    }
    return undefined
  }

  for (const entry of scopedEntries) {
    // S1 direct-chat collapsing
    let directChatId: string | undefined
    let isPostTurn = false
    let fallbackName: string | undefined
    if (entry.kind === 'post' && entry.direct === true && entry.mentions.length === 1) {
      directChatId = entry.mentions[0]!
      isPostTurn = true
      fallbackName = entry.mentionNames?.[0]
    } else if (entry.kind === 'reply' && entry.inReplyToSeq > 0 && directPostTarget.get(entry.inReplyToSeq) === entry.chatId) {
      directChatId = entry.chatId
      fallbackName = entry.authorName
    }
    if (directChatId !== undefined) {
      const prev = slots.at(-1)
      const member = membersByChatId.get(directChatId)
      const name = member?.name ?? fallbackName ?? directChatId
      if (prev !== undefined && prev.kind === 'direct-cluster' && prev.item.chatId === directChatId) {
        prev.entries.push(entry)
        slots[slots.length - 1] = {
          kind: 'direct-cluster',
          entries: prev.entries,
          item: {
            ...prev.item,
            turnCount: prev.item.turnCount + (isPostTurn && !(entry.kind === 'post' && isPostSteeredFor(entry, directChatId)) ? 1 : 0),
            lastAt: Math.max(prev.item.lastAt, entry.at),
            lastSeq: Math.max(prev.item.lastSeq, entry.seq),
          },
        }
      } else {
        slots.push({
          kind: 'direct-cluster',
          entries: [entry],
          item: {
            kind: 'direct-cluster',
            key: `direct:${directChatId}:${entry.seq}`,
            chatId: directChatId,
            ...(member?.botId === undefined ? {} : { botId: member.botId }),
            name,
            ...(member?.avatar === undefined ? {} : { avatar: member.avatar }),
            turnCount: 1,
            lastAt: entry.at,
            lastSeq: entry.seq,
            running: activeSet.has(directChatId),
          },
        })
      }
      continue
    }

    if (entry.kind === 'system') {
      if (entry.event === 'member-background-activity') {
        const prev = bgNoticeSlotByChat.get(entry.chatId)
        if (prev !== undefined) {
          const nextCount = Math.max(entry.count ?? 1, prev.count + 1)
          slots[prev.index] = { kind: 'system', entry: { ...entry, count: nextCount } }
          bgNoticeSlotByChat.set(entry.chatId, { index: prev.index, count: nextCount })
          continue
        }
        const initialCount = entry.count ?? 1
        bgNoticeSlotByChat.set(entry.chatId, { index: slots.length, count: initialCount })
        slots.push({ kind: 'system', entry: { ...entry, count: initialCount } })
        continue
      }
      if (entry.event === 'member-released-out-of-turn-cap') {
        bgNoticeSlotByChat.delete(entry.chatId)
      }
      if (entry.event === 'handoff-approved') {
        handoffSystemSeqs.add(entry.seq)
        slots.push({ kind: 'handoff-system-block', entry })
        blockReplies.set(entry.seq, [])
        const list = nonSteerPostSeqsByChat.get(entry.chatId) ?? []
        list.push(entry.seq)
        nonSteerPostSeqsByChat.set(entry.chatId, list)
        continue
      }
      slots.push({ kind: 'system', entry })
      continue
    }

    if (entry.kind === 'post') {
      slots.push({ kind: 'post-block', post: entry })
      blockReplies.set(entry.seq, [])
      blockPostOrder.push(entry)
      for (const cid of entry.mentions) {
        const map = isPostSteeredFor(entry, cid) ? steerPostSeqsByChat : nonSteerPostSeqsByChat
        const list = map.get(cid) ?? []
        list.push(entry.seq)
        map.set(cid, list)
      }
      continue
    }

    // Settled reply: resets any prior out-of-turn background notice accumulation for this member.
    bgNoticeSlotByChat.delete(entry.chatId)
    const directSourceReply = entry.handoff?.sourceReplySeq !== undefined
      ? replyBySeq.get(entry.handoff.sourceReplySeq)
      : undefined
    const replyHandoffFrom = entry.handoff?.fromName
      ?? handoffPostFromName.get(entry.inReplyToSeq)
      ?? directSourceReply?.authorName

    if (entry.inReplyToSeq > 0 && blockReplies.has(entry.inReplyToSeq)) {
      const originPostSeq = entry.inReplyToSeq
      const steerAnchor = latestSteerAnchor(
        entry.chatId,
        originPostSeq,
        entry.seq,
        minExclusiveFloorFor(entry.chatId, originPostSeq),
      )
      const displayPostSeq = steerAnchor ?? originPostSeq
      if (steerAnchor !== undefined && (postBySeq.get(originPostSeq)?.handoff !== undefined || handoffSystemSeqs.has(originPostSeq))) {
        migratedHandoffPostSeqs.add(originPostSeq)
      }
      blockReplies.get(displayPostSeq)!.push({
        entry,
        originPostSeq,
        ...(replyHandoffFrom === undefined ? {} : { handoffFromName: replyHandoffFrom }),
      })
      lastSettledReplyByChat.set(entry.chatId, { seq: entry.seq, originPostSeq })
      continue
    }
    lastSettledReplyByChat.set(entry.chatId, { seq: entry.seq, originPostSeq: entry.inReplyToSeq })
    // Reply whose original post is outside the loaded window: preserve in place.
    slots.push({ kind: 'orphan-reply', entry })
  }

  // 4. Attach active running / connecting cards to their owning post blocks (or latest steer post under D130 G1).
  const blockActives = new Map<number, ActiveSlot<M>[]>()
  const orphanActives: ActiveSlot<M>[] = []

  const resolveBlockForActive = (
    chatId: string,
    explicitRootSeq?: number,
    explicitReplyToSeq?: number,
  ): { readonly postSeq: number | undefined; readonly handoffFromName?: string } => {
    if (explicitReplyToSeq !== undefined && blockReplies.has(explicitReplyToSeq)) {
      const fromName = handoffPostFromName.get(explicitReplyToSeq)
      return { postSeq: explicitReplyToSeq, ...(fromName === undefined ? {} : { handoffFromName: fromName }) }
    }
    if (explicitRootSeq !== undefined && blockReplies.has(explicitRootSeq)) {
      const fromName = handoffPostFromName.get(explicitRootSeq)
      return { postSeq: explicitRootSeq, ...(fromName === undefined ? {} : { handoffFromName: fromName }) }
    }
    // Fallback when host snapshot lacks `inReplyToSeq` (e.g. older host or optimistic connecting before RPC reply):
    // find the newest post mentioning `chatId`, otherwise the newest visible post in the room.
    for (let i = blockPostOrder.length - 1; i >= 0; i -= 1) {
      const p = blockPostOrder[i]!
      if (p.mentions.includes(chatId)) return { postSeq: p.seq }
    }
    const newest = blockPostOrder.at(-1)
    return { postSeq: newest?.seq }
  }

  // Running members first (they supersede connecting placeholders for the same chatId).
  const placedActiveChatIds = new Set<string>()
  for (const member of roomRunningMembers) {
    const inf = member.chat.inFlight
    const resolved = resolveBlockForActive(member.chatId, inf?.handoffRootPostSeq, inf?.inReplyToSeq)
    const handoffFromName = inf?.handoffFromName ?? resolved.handoffFromName
    // Do not render a separate running card in the room for a member whose active turn belongs to a collapsed direct post.
    if (inf?.inReplyToSeq !== undefined && directPostTarget.get(inf.inReplyToSeq) === member.chatId) {
      continue
    }
    placedActiveChatIds.add(member.chatId)
    const originPostSeq = resolved.postSeq
    const steerAnchor = originPostSeq !== undefined
      ? latestSteerAnchor(member.chatId, originPostSeq, undefined, minExclusiveFloorFor(member.chatId, originPostSeq))
      : undefined
    const displayPostSeq = steerAnchor ?? originPostSeq
    if (originPostSeq !== undefined && steerAnchor !== undefined && (postBySeq.get(originPostSeq)?.handoff !== undefined || handoffSystemSeqs.has(originPostSeq))) {
      migratedHandoffPostSeqs.add(originPostSeq)
    }
    const slot: ActiveSlot<M> = {
      kind: 'running',
      member,
      startedAt: inf?.startedAt ?? 0,
      postSeq: displayPostSeq ?? 0,
      originPostSeq: originPostSeq ?? 0,
      ...(handoffFromName === undefined ? {} : { handoffFromName }),
    }
    if (displayPostSeq !== undefined) {
      const list = blockActives.get(displayPostSeq) ?? []
      list.push(slot)
      blockActives.set(displayPostSeq, list)
    } else {
      orphanActives.push(slot)
    }
  }

  for (const item of connectingMembers) {
    if (placedActiveChatIds.has(item.member.chatId)) continue
    const resolved = resolveBlockForActive(item.member.chatId, item.handoffRootPostSeq, item.postSeq)
    const handoffFromName = item.handoffFromName ?? resolved.handoffFromName
    placedActiveChatIds.add(item.member.chatId)
    const originPostSeq = resolved.postSeq
    const steerAnchor = originPostSeq !== undefined
      ? latestSteerAnchor(item.member.chatId, originPostSeq, undefined, minExclusiveFloorFor(item.member.chatId, originPostSeq))
      : undefined
    const displayPostSeq = steerAnchor ?? originPostSeq
    if (originPostSeq !== undefined && steerAnchor !== undefined && (postBySeq.get(originPostSeq)?.handoff !== undefined || handoffSystemSeqs.has(originPostSeq))) {
      migratedHandoffPostSeqs.add(originPostSeq)
    }
    const slot: ActiveSlot<M> = {
      kind: 'connecting',
      member: item.member,
      startedAt: item.startedAt,
      postSeq: displayPostSeq ?? 0,
      originPostSeq: originPostSeq ?? 0,
      ...(handoffFromName === undefined ? {} : { handoffFromName }),
    }
    if (displayPostSeq !== undefined) {
      const list = blockActives.get(displayPostSeq) ?? []
      list.push(slot)
      blockActives.set(displayPostSeq, list)
    } else {
      orphanActives.push(slot)
    }
  }

  // Precompute canonical ownership across ALL blocks keyed by `${originPostSeq}:${chatId}` so
  // retries that migrated to a steer post never collide on keys with an earlier reply under originPostSeq.
  const latestReplySeqByOriginAndChat = new Map<string, number>()
  for (const list of blockReplies.values()) {
    for (const r of list) {
      const k = `${r.originPostSeq}:${r.entry.chatId}`
      const prev = latestReplySeqByOriginAndChat.get(k)
      if (prev === undefined || r.entry.seq > prev) {
        latestReplySeqByOriginAndChat.set(k, r.entry.seq)
      }
    }
  }
  const activeOriginChats = new Set<string>()
  for (const list of blockActives.values()) {
    for (const a of list) {
      activeOriginChats.add(`${a.originPostSeq}:${a.member.chatId}`)
    }
  }

  // 5. Emit flattened ordered items with stable `${originPostSeq}:${chatId}` keys!
  const out: OrderedRoomFlowItem<M>[] = []
  for (const slot of slots) {
    if (slot.kind === 'direct-cluster') {
      const expanded = expandedDirectClusters?.has(slot.item.key) === true
      out.push({ ...slot.item, expanded })
      if (expanded) {
        // D123 Decision #5: Expand these direct turns in-place inside Group Room without leaving the room.
        for (const sub of slot.entries) {
          if (sub.kind === 'post') {
            out.push({ kind: 'post', key: `post:${sub.seq}`, entry: sub })
          } else if (sub.kind === 'reply') {
            const pSeq = sub.inReplyToSeq > 0 ? sub.inReplyToSeq : sub.seq
            out.push({
              kind: 'reply',
              key: `${pSeq}:${sub.chatId}:direct:${sub.seq}`,
              postSeq: pSeq,
              entry: sub,
            })
          }
        }
      }
      continue
    }
    if (slot.kind === 'system') {
      out.push({ kind: 'system', key: `system:${slot.entry.seq}`, entry: slot.entry })
      continue
    }
    if (slot.kind === 'orphan-reply') {
      const pSeq = slot.entry.inReplyToSeq > 0 ? slot.entry.inReplyToSeq : slot.entry.seq
      out.push({
        kind: 'reply',
        key: `${pSeq}:${slot.entry.chatId}:orphan:${slot.entry.seq}`,
        postSeq: pSeq,
        entry: slot.entry,
      })
      continue
    }

    const blockSeq = slot.kind === 'post-block' ? slot.post.seq : slot.entry.seq
    const replies = [...(blockReplies.get(blockSeq) ?? [])]
    const actives = [...(blockActives.get(blockSeq) ?? [])]
    // D116 §2 + D130 G1 + D134: Synthetic handoff approval entries (new `kind: 'system'` or legacy `kind: 'post'`)
    // do NOT render a redundant row once their running/connecting/settled reply card is present (or migrated beneath a steer post).
    const isHandoffAnchor = slot.kind === 'handoff-system-block' || slot.post.handoff !== undefined
    const suppressSyntheticHandoff = isHandoffAnchor
      && (replies.length > 0 || actives.length > 0 || migratedHandoffPostSeqs.has(blockSeq))
    if (!suppressSyntheticHandoff) {
      if (slot.kind === 'post-block') {
        out.push({ kind: 'post', key: `post:${slot.post.seq}`, entry: slot.post })
      } else {
        out.push({ kind: 'system', key: `system:${slot.entry.seq}`, entry: slot.entry })
      }
    }

    // D110 (B4): In-place ordering within each post block is determined strictly by CALL ORDER
    // (`@` mention index in `post.mentions`; implicit/handoff cards come after explicit mentions).
    // Completion status NEVER moves a card's position — a card transforms in place from
    // connecting -> running -> reply without jumping above earlier still-running siblings!
    const isImplicitPost = slot.kind === 'handoff-system-block'
      || slot.post.routedToHost === true
      || slot.post.routedToLastReplier === true
    const postMentions = slot.kind === 'post-block' ? slot.post.mentions : undefined
    const callOrderRank = (chatId: string, isHandoff: boolean): number => {
      if (isImplicitPost || isHandoff || postMentions === undefined) return Number.MAX_SAFE_INTEGER
      const idx = postMentions.indexOf(chatId)
      return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER
    }

    type BlockCard =
      | {
          readonly kind: 'reply'
          readonly rank: number
          readonly time: number
          readonly seq: number
          readonly item: Extract<OrderedRoomFlowItem<M>, { readonly kind: 'reply' }>
        }
      | {
          readonly kind: 'active'
          readonly rank: number
          readonly time: number
          readonly seq: number
          readonly item: Extract<OrderedRoomFlowItem<M>, { readonly kind: 'running' | 'connecting' }>
        }

    const blockCards: BlockCard[] = []
    for (const r of replies) {
      const originKey = `${r.originPostSeq}:${r.entry.chatId}`
      const isCanonical = !activeOriginChats.has(originKey)
        && latestReplySeqByOriginAndChat.get(originKey) === r.entry.seq
      const key = isCanonical
        ? originKey
        : `${originKey}:old:${r.entry.seq}`
      blockCards.push({
        kind: 'reply',
        rank: callOrderRank(r.entry.chatId, r.handoffFromName !== undefined),
        time: r.entry.at,
        seq: r.entry.seq,
        item: {
          kind: 'reply',
          key,
          postSeq: r.originPostSeq,
          entry: r.entry,
          ...(r.handoffFromName === undefined ? {} : { handoffFromName: r.handoffFromName }),
        },
      })
    }

    for (const a of actives) {
      const key = `${a.originPostSeq}:${a.member.chatId}`
      const item: Extract<OrderedRoomFlowItem<M>, { readonly kind: 'running' | 'connecting' }> = a.kind === 'running'
        ? {
            kind: 'running',
            key,
            postSeq: a.originPostSeq,
            member: a.member,
            ...(a.handoffFromName === undefined ? {} : { handoffFromName: a.handoffFromName }),
          }
        : {
            kind: 'connecting',
            key,
            postSeq: a.originPostSeq,
            member: a.member,
            startedAt: a.startedAt,
            ...(a.handoffFromName === undefined ? {} : { handoffFromName: a.handoffFromName }),
          }
      blockCards.push({
        kind: 'active',
        rank: callOrderRank(a.member.chatId, a.handoffFromName !== undefined),
        time: a.startedAt,
        seq: Number.MAX_SAFE_INTEGER,
        item,
      })
    }

    blockCards.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank
      // Same rank (e.g. retries of the same member, or multiple handoff/implicit cards): keep chronological/seq order.
      if (a.time !== b.time) return a.time - b.time
      return a.seq - b.seq
    })

    for (const card of blockCards) {
      out.push(card.item)
    }
  }

  for (const a of orphanActives) {
    const key = `0:${a.member.chatId}`
    if (a.kind === 'running') {
      out.push({
        kind: 'running',
        key,
        postSeq: 0,
        member: a.member,
        ...(a.handoffFromName === undefined ? {} : { handoffFromName: a.handoffFromName }),
      })
    } else {
      out.push({
        kind: 'connecting',
        key,
        postSeq: 0,
        member: a.member,
        startedAt: a.startedAt,
        ...(a.handoffFromName === undefined ? {} : { handoffFromName: a.handoffFromName }),
      })
    }
  }

  return out
}

function buildFocusedFlowItems<M extends FlowMemberLike>(
  scopedEntries: readonly PanelGroupRoomEntry[],
  connectingMembers: readonly FlowConnectingInput<M>[],
  roomRunningMembers: readonly M[],
  focusedMember: M,
): readonly OrderedRoomFlowItem<M>[] {
  const targetId = focusedMember.chatId
  const runningMember = roomRunningMembers.find(m => m.chatId === targetId)
  const connectingItem = runningMember === undefined ? connectingMembers.find(c => c.member.chatId === targetId) : undefined
  const isTargetActive = runningMember !== undefined || connectingItem !== undefined

  // Pre-scan max reply seq per post so steered posts know whether a reply settled after them (D123 H3).
  const maxReplySeqByPost = new Map<number, number>()
  for (const entry of scopedEntries) {
    if (entry.kind === 'reply' && entry.chatId === targetId && entry.inReplyToSeq > 0) {
      const prev = maxReplySeqByPost.get(entry.inReplyToSeq)
      if (prev === undefined || entry.seq > prev) maxReplySeqByPost.set(entry.inReplyToSeq, entry.seq)
    }
  }

  type FocusedSlot =
    | { readonly kind: 'post'; readonly post: PanelGroupUserPost }
    | { readonly kind: 'handoff-system'; readonly entry: PanelGroupSystemNotice }
    | { readonly kind: 'system'; readonly entry: PanelGroupSystemNotice }
  const slots: FocusedSlot[] = []
  const anchorSeqs: number[] = []
  const repliesByPost = new Map<number, PanelGroupReplyPost[]>()
  const steerPostsByPost = new Map<number, PanelGroupUserPost[]>()
  const orphanReplies: PanelGroupReplyPost[] = []

  for (const entry of scopedEntries) {
    if (entry.kind === 'system') {
      // D123 H4: Preserve ONLY this Bot's `session-rebuilt` divider in chronological position.
      if (entry.event === 'session-rebuilt' && entry.chatId === targetId) {
        slots.push({ kind: 'system', entry })
      } else if (entry.event === 'handoff-approved' && entry.chatId === targetId) {
        slots.push({ kind: 'handoff-system', entry })
        anchorSeqs.push(entry.seq)
        repliesByPost.set(entry.seq, [])
      }
      continue
    }
    if (entry.kind === 'post') {
      if (!entry.mentions.includes(targetId)) continue
      // D123 H3: Attach steered (`补充`) post into the owning post block right above the running/settled reply.
      if (isPostSteeredFor(entry, targetId)) {
        let ownerSeq: number | undefined
        for (let i = anchorSeqs.length - 1; i >= 0; i -= 1) {
          const prevSeq = anchorSeqs[i]!
          const settledSeq = maxReplySeqByPost.get(prevSeq)
          if (isTargetActive || (settledSeq !== undefined && settledSeq > entry.seq)) {
            ownerSeq = prevSeq
            break
          }
        }
        if (ownerSeq !== undefined) {
          const list = steerPostsByPost.get(ownerSeq) ?? []
          list.push(entry)
          steerPostsByPost.set(ownerSeq, list)
          continue
        }
      }
      slots.push({ kind: 'post', post: entry })
      anchorSeqs.push(entry.seq)
      repliesByPost.set(entry.seq, [])
    } else if (entry.chatId === targetId) {
      if (entry.inReplyToSeq > 0 && repliesByPost.has(entry.inReplyToSeq)) {
        repliesByPost.get(entry.inReplyToSeq)!.push(entry)
      } else {
        orphanReplies.push(entry)
      }
    }
  }

  const activePostSeq = runningMember?.chat.inFlight?.inReplyToSeq
    ?? connectingItem?.postSeq
    ?? anchorSeqs.at(-1)

  const out: OrderedRoomFlowItem<M>[] = []
  for (const orphan of orphanReplies) {
    const pSeq = orphan.inReplyToSeq > 0 ? orphan.inReplyToSeq : orphan.seq
    out.push({ kind: 'reply', key: `${pSeq}:${targetId}:orphan:${orphan.seq}`, postSeq: pSeq, entry: orphan })
  }
  for (const slot of slots) {
    if (slot.kind === 'system') {
      out.push({ kind: 'system', key: `sys:${slot.entry.seq}`, entry: slot.entry })
      continue
    }
    const anchorSeq = slot.kind === 'post' ? slot.post.seq : slot.entry.seq
    const steered = steerPostsByPost.get(anchorSeq) ?? []
    const replies = [...(repliesByPost.get(anchorSeq) ?? [])].sort((a, b) => (a.at - b.at) || (a.seq - b.seq))
    const hasActiveHere = activePostSeq === anchorSeq && (runningMember !== undefined || connectingItem !== undefined)
    const latestSeq = replies.at(-1)?.seq
    if (slot.kind === 'post') {
      out.push({ kind: 'post', key: `post:${slot.post.seq}`, entry: slot.post })
    } else if (replies.length === 0 && !hasActiveHere) {
      out.push({ kind: 'system', key: `sys:${slot.entry.seq}`, entry: slot.entry })
    }

    // D130 D1: Never hoist steered posts above the Focus Direct running/settled turn card.
    // Attach them to the owning reply or active turn so Focus Direct segments the single turn
    // inline using `TurnTimeline.blocks` / `TurnLogEntry.blocks` (with `steeredPosts` as fallback).
    let prevReplySeq = 0
    const attachedSteerSeqs = new Set<number>()
    for (const r of replies) {
      const key = !hasActiveHere && r.seq === latestSeq ? `${anchorSeq}:${targetId}` : `${anchorSeq}:${targetId}:old:${r.seq}`
      const turnSteers = steered.filter(s => s.seq > prevReplySeq && s.seq < r.seq)
      for (const s of turnSteers) attachedSteerSeqs.add(s.seq)
      out.push({
        kind: 'reply',
        key,
        postSeq: anchorSeq,
        entry: r,
        ...(turnSteers.length > 0 ? { steeredPosts: turnSteers } : {}),
      })
      prevReplySeq = r.seq
    }
    if (hasActiveHere) {
      const activeSteers = steered.filter(s => !attachedSteerSeqs.has(s.seq) && s.seq > prevReplySeq)
      for (const s of activeSteers) attachedSteerSeqs.add(s.seq)
      if (runningMember !== undefined) {
        out.push({
          kind: 'running',
          key: `${anchorSeq}:${targetId}`,
          postSeq: anchorSeq,
          member: runningMember,
          ...(activeSteers.length > 0 ? { steeredPosts: activeSteers } : {}),
        })
      } else if (connectingItem !== undefined) {
        out.push({
          kind: 'connecting',
          key: `${anchorSeq}:${targetId}`,
          postSeq: anchorSeq,
          member: connectingItem.member,
          startedAt: connectingItem.startedAt,
          ...(activeSteers.length > 0 ? { steeredPosts: activeSteers } : {}),
        })
      }
    }
    // Fallback: if any steer post had neither a matching reply nor an active card, emit it in place so nothing is ever lost.
    for (const s of steered) {
      if (!attachedSteerSeqs.has(s.seq)) {
        out.push({ kind: 'post', key: `post:${s.seq}`, entry: s })
      }
    }
  }
  if (activePostSeq === undefined || !repliesByPost.has(activePostSeq)) {
    if (runningMember !== undefined) {
      out.push({ kind: 'running', key: `0:${targetId}`, postSeq: 0, member: runningMember })
    } else if (connectingItem !== undefined) {
      out.push({ kind: 'connecting', key: `0:${targetId}`, postSeq: 0, member: connectingItem.member, startedAt: connectingItem.startedAt })
    }
  }
  return out
}
