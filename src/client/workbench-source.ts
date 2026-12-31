/**
 * Reference-stable observables for D100 workbench state (`workbenchState`) and
 * per-room Group Room streams (`workbenchGroupPosts`).
 *
 * Performance & lifecycle guarantees (D21 / D46 / D62):
 * - Polls ONLY while at least one subscriber is mounted; stops immediately when
 *   the last subscriber leaves.
 * - Preserves prior item object references across JSON deserialization when an
 *   entry is unchanged (`reconcileByKey`) so `memo`-wrapped cards do not re-render.
 * - Uses D21 exponential backoff on failure without dropping the last good data.
 *
 * @module dsh-acp-resume/client/workbench-source
 */

import { callPanel, type PanelRpc } from './chats-source.ts'
import type {
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelGroupAttentionNotice,
  PanelGroupBoard,
  PanelGroupHandoff,
  PanelGroupMemberAvailability,
  PanelGroupRecord,
  PanelGroupRelayChain,
  PanelGroupRoomEntry,
  PanelPostSteerStatus,
  PanelGroupTask,
  PanelGroupTurnActivity,
  PanelGroupUserAsk,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from './face.ts'

const POLL_MS = 3_000
const ROOM_POLL_MS = 1_500
/** D113 A4: Idle backoff poll interval once consecutive incremental room polls see zero new entries. */
const ROOM_IDLE_POLL_MS = 6_000
const ROOM_IDLE_BACKOFF_POLLS = 2
const MAX_BACKOFF_MS = 30_000

/** Shallow per-field equality over every rendered `PanelBotProfile` field (D113 A9). */
export function botEqual(a: PanelBotProfile, b: PanelBotProfile): boolean {
  return a.id === b.id
    && a.name === b.name
    && a.purpose === b.purpose
    && a.backend === b.backend
    && a.variant === b.variant
    && a.model === b.model
    && a.effort === b.effort
    && a.defaultCwd === b.defaultCwd
    && a.avatar === b.avatar
    && a.forkedFrom === b.forkedFrom
    && a.promotedFrom?.chatId === b.promotedFrom?.chatId
    && a.promotedFrom?.label === b.promotedFrom?.label
    && a.promotedFrom?.at === b.promotedFrom?.at
    && a.createdAt === b.createdAt
    && a.updatedAt === b.updatedAt
}

/** Shallow per-field equality over every rendered `PanelGroupRecord` field (D113 A9). */
export function groupEqual(a: PanelGroupRecord, b: PanelGroupRecord): boolean {
  if (
    a.id !== b.id
    || a.name !== b.name
    || a.defaultCwd !== b.defaultCwd
    || a.hostChatId !== b.hostChatId
    || a.revision !== b.revision
    || a.blockedTaskCount !== b.blockedTaskCount
    || a.pendingHandoffCount !== b.pendingHandoffCount
    || a.pendingUserAskCount !== b.pendingUserAskCount
    || a.decisionCount !== b.decisionCount
    || a.attentionCount !== b.attentionCount
    || a.latestReplySeq !== b.latestReplySeq
    || a.handoffDefaultMode !== b.handoffDefaultMode
    || a.maxAutoHops !== b.maxAutoHops
    || a.groupRules !== b.groupRules
    || a.groupRulesUpdatedAt !== b.groupRulesUpdatedAt
    || a.createdAt !== b.createdAt
    || a.updatedAt !== b.updatedAt
    || a.members.length !== b.members.length
  ) return false
  for (let i = 0; i < a.members.length; i += 1) {
    const am = a.members[i]!
    const bm = b.members[i]!
    if (
      am.chatId !== bm.chatId
      || am.roleHint !== bm.roleHint
      || am.displayName !== bm.displayName
      || am.errorAcknowledged !== bm.errorAcknowledged
      || am.latestCompletedReplySeq !== bm.latestCompletedReplySeq
      || am.latestCompletedReplyAt !== bm.latestCompletedReplyAt
    ) return false
  }
  const ap = a.handoffPolicies ?? []
  const bp = b.handoffPolicies ?? []
  if (ap.length !== bp.length) return false
  for (let i = 0; i < ap.length; i += 1) {
    const x = ap[i]!
    const y = bp[i]!
    if (x.id !== y.id || x.fromBotId !== y.fromBotId || x.toBotId !== y.toBotId || x.mode !== y.mode || x.maxAutoHops !== y.maxAutoHops || x.enabled !== y.enabled) return false
  }
  return true
}

function attentionNoticeEqual(a: PanelGroupAttentionNotice, b: PanelGroupAttentionNotice): boolean {
  return a.id === b.id
    && a.kind === b.kind
    && a.at === b.at
    && a.chatId === b.chatId
    && a.authorName === b.authorName
    && a.summary === b.summary
    && a.postSeq === b.postSeq
    && a.handoffId === b.handoffId
    && a.policyId === b.policyId
    && a.fromBotId === b.fromBotId
    && a.toBotId === b.toBotId
    && a.count === b.count
}

function handoffEqual(a: PanelGroupHandoff, b: PanelGroupHandoff): boolean {
  return a.handoffId === b.handoffId
    && a.sourceReplySeq === b.sourceReplySeq
    && a.taskId === b.taskId
    && a.fromChatId === b.fromChatId
    && a.fromName === b.fromName
    && a.fromLeftGroup === b.fromLeftGroup
    && a.targetChatId === b.targetChatId
    && a.targetName === b.targetName
    && a.intent === b.intent
    && a.summary === b.summary
    && a.context === b.context
    && a.deliverable === b.deliverable
    && a.origin === b.origin
    && a.approvalMode === b.approvalMode
    && a.hopCount === b.hopCount
    && a.policyId === b.policyId
    && a.riskFlag === b.riskFlag
    && a.autoReason === b.autoReason
    && a.autoMaxHops === b.autoMaxHops
    && (a.autoLoopPath?.length ?? 0) === (b.autoLoopPath?.length ?? 0)
    && (a.autoLoopPath === undefined || a.autoLoopPath.every((n, i) => b.autoLoopPath?.[i] === n))
    && a.state === b.state
    && a.outcome === b.outcome
    && a.approvedPostSeq === b.approvedPostSeq
    && a.outcomeReplySeq === b.outcomeReplySeq
    && a.reason === b.reason
    && a.unavailableDetail === b.unavailableDetail
    && a.resolvedByName === b.resolvedByName
    && a.resolvedBy === b.resolvedBy
    && a.declineReason === b.declineReason
    && a.createdAt === b.createdAt
    && a.updatedAt === b.updatedAt
}

function userAskEqual(a: PanelGroupUserAsk, b: PanelGroupUserAsk): boolean {
  if (
    a.askId !== b.askId
    || a.fromChatId !== b.fromChatId
    || a.fromName !== b.fromName
    || a.question !== b.question
    || a.context !== b.context
    || a.sourceReplySeq !== b.sourceReplySeq
    || a.state !== b.state
    || a.replyPostSeq !== b.replyPostSeq
    || a.chosenOption !== b.chosenOption
    || a.resolvedBy !== b.resolvedBy
    || a.reason !== b.reason
    || a.createdAt !== b.createdAt
    || a.updatedAt !== b.updatedAt
  ) return false
  const ao = a.options
  const bo = b.options
  if (ao === bo) return true
  if (ao === undefined || bo === undefined || ao.length !== bo.length) return false
  for (let i = 0; i < ao.length; i += 1) {
    if (ao[i] !== bo[i]) return false
  }
  return true
}

function availabilityEqual(
  a: Readonly<Record<string, PanelGroupMemberAvailability>> | undefined,
  b: Readonly<Record<string, PanelGroupMemberAvailability>> | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) {
    const av = a[k]
    const bv = b[k]
    if (av === undefined || bv === undefined) return false
    if (av.busy !== bv.busy || av.unavailableReason !== bv.unavailableReason) return false
  }
  return true
}

function stringListEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function activitiesEqual(
  a: readonly PanelGroupTurnActivity[] | undefined,
  b: readonly PanelGroupTurnActivity[] | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i]!
    const bi = b[i]!
    if (ai.kind !== bi.kind || ai.taskId !== bi.taskId || ai.summary !== bi.summary || ai.at !== bi.at) return false
  }
  return true
}

function relayChainEqual(a: PanelGroupRelayChain, b: PanelGroupRelayChain): boolean {
  if (
    a.id !== b.id
    || a.state !== b.state
    || a.title !== b.title
    || a.taskId !== b.taskId
    || a.hopCount !== b.hopCount
    || a.startedAt !== b.startedAt
    || a.updatedAt !== b.updatedAt
    || a.completedAt !== b.completedAt
    || a.summary !== b.summary
    || a.nodes.length !== b.nodes.length
  ) {
    return false
  }
  for (let i = 0; i < a.nodes.length; i += 1) {
    const an = a.nodes[i]!
    const bn = b.nodes[i]!
    if (
      an.step !== bn.step
      || an.chatId !== bn.chatId
      || an.botId !== bn.botId
      || an.name !== bn.name
      || an.state !== bn.state
      || an.jumpSeq !== bn.jumpSeq
      || an.durationMs !== bn.durationMs
      || an.at !== bn.at
      || an.handoffBy !== bn.handoffBy
      || an.handoffId !== bn.handoffId
    ) {
      return false
    }
  }
  return true
}

function taskEqual(a: PanelGroupTask, b: PanelGroupTask): boolean {
  return a.id === b.id
    && a.title === b.title
    && a.status === b.status
    && a.version === b.version
    && a.assigneeChatId === b.assigneeChatId
    && a.assigneeName === b.assigneeName
    && a.notes === b.notes
    && a.blockedReason === b.blockedReason
    && a.blockedOn === b.blockedOn
    && a.outcome === b.outcome
    && a.updatedAt === b.updatedAt
    && a.updatedBy.name === b.updatedBy.name
    && a.deletedAt === b.deletedAt
    && a.deleteReason === b.deleteReason
    && a.sourcePostSeq === b.sourcePostSeq
}

function boardEqual(a: PanelGroupBoard, b: PanelGroupBoard): boolean {
  return a.chatId === b.chatId
    && a.authorName === b.authorName
    && a.botId === b.botId
    && a.content === b.content
    && a.bytes === b.bytes
    && a.updatedAt === b.updatedAt
    && a.sourcePostSeq === b.sourcePostSeq
}

function imagesEqual(
  a: readonly import('./face.ts').PanelGroupPostImage[] | undefined,
  b: readonly import('./face.ts').PanelGroupPostImage[] | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i]!
    const bi = b[i]!
    if (ai.path !== bi.path || ai.name !== bi.name || ai.mimeType !== bi.mimeType || ai.width !== bi.width || ai.height !== bi.height) {
      return false
    }
  }
  return true
}

function filesEqual(
  a: readonly import('./face.ts').PanelGroupPostFile[] | undefined,
  b: readonly import('./face.ts').PanelGroupPostFile[] | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i]!
    const bi = b[i]!
    if (ai.path !== bi.path || ai.name !== bi.name || ai.mimeType !== bi.mimeType || ai.size !== bi.size) {
      return false
    }
  }
  return true
}

function steerStatesEqual(
  a: Readonly<Record<string, PanelPostSteerStatus>> | undefined,
  b: Readonly<Record<string, PanelPostSteerStatus>> | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => {
    const x = a[k]
    const y = b[k]
    return x !== undefined && y !== undefined && x.state === y.state && x.reason === y.reason && x.error === y.error && x.queueId === y.queueId && x.at === y.at
  })
}

/**
 * Fold the room's per-target steer outcomes into the posts they belong to (D173). Posts are fetched incrementally and
 * never re-sent, while their outcomes keep changing; the snapshot carries the whole outcome list on every poll.
 */
export function foldSteerStates(
  entries: readonly PanelGroupRoomEntry[],
  states: readonly PanelPostSteerStatus[],
): readonly PanelGroupRoomEntry[] {
  const byPost = new Map<number, Record<string, PanelPostSteerStatus>>()
  for (const st of states) {
    const rec = byPost.get(st.postSeq) ?? {}
    rec[st.chatId] = st
    byPost.set(st.postSeq, rec)
  }
  let changed = false
  const out = entries.map((entry) => {
    if (entry.kind !== 'post') return entry
    const next = byPost.get(entry.seq)
    if (next === undefined) {
      if (entry.steerStates === undefined) return entry
      changed = true
      const { steerStates: _dropped, ...rest } = entry
      return rest
    }
    if (steerStatesEqual(entry.steerStates, next)) return entry
    changed = true
    return { ...entry, steerStates: next }
  })
  return changed ? out : entries
}

/** Structural equality for one Group Room entry (preserves object identity across polls, D62). */
export function roomEntryEqual(a: PanelGroupRoomEntry, b: PanelGroupRoomEntry): boolean {
  if (a.kind !== b.kind || a.seq !== b.seq || a.at !== b.at) return false
  if (a.kind === 'post' && b.kind === 'post') {
    return a.text === b.text
      && a.routedToHost === b.routedToHost
      && a.routedToLastReplier === b.routedToLastReplier
      && a.steered === b.steered
      && a.direct === b.direct
      && stringListEqual(a.mentions, b.mentions)
      && stringListEqual(a.mentionNames, b.mentionNames)
      && imagesEqual(a.images, b.images)
      && filesEqual(a.files, b.files)
      && stringListEqual(a.steerTargets, b.steerTargets)
      && steerStatesEqual(a.steerStates, b.steerStates)
  }
  if (a.kind === 'system' && b.kind === 'system') {
    return a.event === b.event
      && a.chatId === b.chatId
      && a.authorName === b.authorName
      && a.summary === b.summary
      && a.count === b.count
      && a.hours === b.hours
      && a.minutes === b.minutes
      && a.taskId === b.taskId
      && a.previousAssigneeName === b.previousAssigneeName
  }
  if (a.kind === 'reply' && b.kind === 'reply') {
    return a.inReplyToSeq === b.inReplyToSeq
      && a.chatId === b.chatId
      && a.botId === b.botId
      && a.authorName === b.authorName
      && a.cwd === b.cwd
      && a.turnSeq === b.turnSeq
      && a.output === b.output
      && a.finalText === b.finalText
      && a.stopReason === b.stopReason
      && a.durationMs === b.durationMs
      && a.error === b.error
      && a.toolCallCount === b.toolCallCount
      && a.compacted === b.compacted
      && a.freshSession === b.freshSession
      && activitiesEqual(a.activities, b.activities)
  }
  return false
}

/** Reuse previous item references for unchanged entries so `memo` cards skip re-rendering (D62). */
export function reconcileList<T>(
  prev: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string | number,
  equal: (a: T, b: T) => boolean,
): { readonly items: readonly T[]; readonly changed: boolean } {
  const prevByKey = new Map<string | number, T>()
  for (const item of prev) prevByKey.set(keyOf(item), item)
  let changed = prev.length !== next.length
  const merged: T[] = new Array(next.length)
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i]!
    const existing = prevByKey.get(keyOf(item))
    if (existing !== undefined && equal(existing, item)) {
      merged[i] = existing
      if (prev[i] !== existing) changed = true
    } else {
      merged[i] = item
      changed = true
    }
  }
  return changed ? { items: merged, changed: true } : { items: prev, changed: false }
}

/** Observable source for `acpResume/workbenchState` (`bots` and `groups`). */
export class WorkbenchStateSource implements WorkbenchStateSourceFace {
  private snapshot: WorkbenchStateSnapshot = { status: 'loading', bots: [], groups: [] }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight: Promise<void> | undefined
  private failures = 0
  private disposed = false

  constructor(private readonly rpc: PanelRpc, private readonly pollMs = POLL_MS) {}

  getSnapshot = (): WorkbenchStateSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      void this.refresh()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.clearTimer()
    }
  }

  refresh = (): Promise<void> => {
    if (this.disposed) return Promise.resolve()
    if (this.inFlight !== undefined) return this.inFlight
    this.clearTimer()
    const run = (async () => {
      try {
        const raw = await callPanel(this.rpc, 'workbenchState', {}) as {
          readonly bots?: readonly PanelBotProfile[]
          readonly groups?: readonly PanelGroupRecord[]
        } | undefined
        if (this.disposed) return
        this.failures = 0
        const nextBots = Array.isArray(raw?.bots) ? raw.bots : []
        const nextGroups = Array.isArray(raw?.groups) ? raw.groups : []
        const botsRec = reconcileList(this.snapshot.bots, nextBots, b => b.id, botEqual)
        const groupsRec = reconcileList(this.snapshot.groups, nextGroups, g => g.id, groupEqual)
        if (this.snapshot.status === 'ready' && !botsRec.changed && !groupsRec.changed) {
          return
        }
        this.snapshot = {
          status: 'ready',
          bots: botsRec.items,
          groups: groupsRec.items,
          fetchedAt: Date.now(),
        }
        this.emit()
      } catch {
        if (this.disposed) return
        this.failures += 1
        // D31: never expose raw internal errors; keep last good snapshot rows.
        if (this.snapshot.status !== 'error') {
          this.snapshot = {
            ...this.snapshot,
            status: 'error',
            error: 'load-failed',
          }
          this.emit()
        }
      } finally {
        this.inFlight = undefined
        if (!this.disposed && this.listeners.size > 0) this.scheduleNext()
      }
    })()
    this.inFlight = run
    return run
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
    this.listeners.clear()
  }

  private scheduleNext(): void {
    this.clearTimer()
    const delay = this.failures === 0
      ? this.pollMs
      : Math.min(MAX_BACKOFF_MS, this.pollMs * (2 ** Math.min(this.failures, 4)))
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.disposed && this.listeners.size > 0) void this.refresh()
    }, delay)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener() } catch { /* isolate failing subscriber */ }
    }
  }
}

/** Observable source for one Group's Shared Domain (`acpResume/workbenchGroupDomain`, D101-B / D101-C). */
export class GroupDomainSource implements GroupDomainSourceFace {
  private snapshot: GroupDomainSnapshot = {
    status: 'loading',
    tasksRevision: 0,
    tasks: [],
    deletedTasks: [],
    boards: [],
  }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight: Promise<void> | undefined
  private pendingRefresh = false
  private failures = 0
  private disposed = false

  constructor(
    private readonly rpc: PanelRpc,
    readonly groupId: string,
    private readonly pollMs = POLL_MS,
    private readonly onMutationSignal?: () => void,
  ) {}

  getSnapshot = (): GroupDomainSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      void this.refresh()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.clearTimer()
    }
  }

  refresh = (): Promise<void> => {
    if (this.disposed) return Promise.resolve()
    if (this.inFlight !== undefined) {
      // D116 L6: If a stale poll is already in flight when a user mutation triggers `refresh()`,
      // queue an immediate follow-up fetch instead of returning the stale promise and waiting `pollMs`.
      this.pendingRefresh = true
      return this.inFlight.then(() => (this.inFlight ?? Promise.resolve()))
    }
    this.clearTimer()
    const run = (async () => {
      try {
        const raw = await callPanel(this.rpc, 'workbenchGroupDomain', { groupId: this.groupId }) as {
          readonly tasksRevision?: number
          readonly tasks?: readonly PanelGroupTask[]
          readonly deletedTasks?: readonly PanelGroupTask[]
          readonly boards?: readonly PanelGroupBoard[]
          readonly handoffs?: readonly PanelGroupHandoff[]
          readonly userAsks?: readonly PanelGroupUserAsk[]
          readonly memberAvailability?: Readonly<Record<string, PanelGroupMemberAvailability>>
          readonly attentionNotices?: readonly PanelGroupAttentionNotice[]
          readonly relayChains?: readonly PanelGroupRelayChain[]
        } | undefined
        if (this.disposed) return
        this.failures = 0
        const nextTasks = Array.isArray(raw?.tasks) ? raw.tasks : []
        const nextDeleted = Array.isArray(raw?.deletedTasks) ? raw.deletedTasks : []
        const nextBoards = Array.isArray(raw?.boards) ? raw.boards : []
        const nextHandoffs = Array.isArray(raw?.handoffs) ? raw.handoffs : []
        const nextUserAsks = Array.isArray(raw?.userAsks) ? raw.userAsks : []
        const nextAttention = Array.isArray(raw?.attentionNotices) ? raw.attentionNotices : []
        const nextRelays = Array.isArray(raw?.relayChains) ? raw.relayChains : []
        const nextAvailability = raw?.memberAvailability
        const nextRevision = typeof raw?.tasksRevision === 'number' ? raw.tasksRevision : 0
        const tasksRec = reconcileList(this.snapshot.tasks, nextTasks, t => t.id, taskEqual)
        const deletedRec = reconcileList(this.snapshot.deletedTasks, nextDeleted, t => t.id, taskEqual)
        const boardsRec = reconcileList(this.snapshot.boards, nextBoards, b => b.chatId, boardEqual)
        const handoffsRec = reconcileList(this.snapshot.handoffs ?? [], nextHandoffs, h => h.handoffId, handoffEqual)
        const userAsksRec = reconcileList(this.snapshot.userAsks ?? [], nextUserAsks, a => a.askId, userAskEqual)
        const attentionRec = reconcileList(this.snapshot.attentionNotices ?? [], nextAttention, n => n.id, attentionNoticeEqual)
        const relaysRec = reconcileList(this.snapshot.relayChains ?? [], nextRelays, c => c.id, relayChainEqual)
        const availUnchanged = availabilityEqual(this.snapshot.memberAvailability, nextAvailability)
        const wasReady = this.snapshot.status === 'ready'
        const revisionOrHandoffsChanged = this.snapshot.tasksRevision !== nextRevision || handoffsRec.changed || userAsksRec.changed
        if (
          wasReady
          && this.snapshot.tasksRevision === nextRevision
          && !tasksRec.changed
          && !deletedRec.changed
          && !boardsRec.changed
          && !handoffsRec.changed
          && !userAsksRec.changed
          && !attentionRec.changed
          && !relaysRec.changed
          && availUnchanged
        ) {
          return
        }
        this.snapshot = {
          status: 'ready',
          tasksRevision: nextRevision,
          tasks: tasksRec.items,
          deletedTasks: deletedRec.items,
          boards: boardsRec.items,
          handoffs: handoffsRec.items,
          userAsks: userAsksRec.items,
          attentionNotices: attentionRec.items,
          relayChains: relaysRec.items,
          ...(nextAvailability === undefined ? {} : { memberAvailability: availUnchanged ? this.snapshot.memberAvailability : nextAvailability }),
          fetchedAt: Date.now(),
        }
        this.emit()
        if (wasReady && revisionOrHandoffsChanged) {
          try { this.onMutationSignal?.() } catch { /* isolate signal callback */ }
        }
      } catch (error: unknown) {
        if (this.disposed) return
        const msg = error instanceof Error ? error.message : ''
        if (msg.includes('unknown group')) {
          this.snapshot = { status: 'gone', tasksRevision: 0, tasks: [], deletedTasks: [], boards: [] }
          this.emit()
          return
        }
        this.failures += 1
        if (this.snapshot.status !== 'error') {
          this.snapshot = { ...this.snapshot, status: 'error', error: 'load-failed' }
          this.emit()
        }
      } finally {
        this.inFlight = undefined
        if (!this.disposed && this.pendingRefresh && this.snapshot.status !== 'gone') {
          this.pendingRefresh = false
          void this.refresh()
        } else if (!this.disposed && this.listeners.size > 0 && this.snapshot.status !== 'gone') {
          this.scheduleNext()
        }
      }
    })()
    this.inFlight = run
    return run
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
    this.listeners.clear()
  }

  private scheduleNext(): void {
    this.clearTimer()
    const delay = this.failures === 0
      ? this.pollMs
      : Math.min(MAX_BACKOFF_MS, this.pollMs * (2 ** Math.min(this.failures, 4)))
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.disposed && this.listeners.size > 0) void this.refresh()
    }, delay)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener() } catch { /* isolate failing subscriber */ }
    }
  }
}

/** Observable source for one Group Room (`acpResume/workbenchGroupPosts`). */
export class GroupRoomSource implements GroupRoomSourceFace {
  private snapshot: GroupRoomSnapshot = { status: 'loading', entries: [] }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight: Promise<void> | undefined
  private pendingRefresh = false
  private pendingForceFull = false
  private failures = 0
  private idlePolls = 0
  private disposed = false
  readonly domain?: GroupDomainSource
  readonly clearBoard?: (chatId: string) => Promise<void>
  readonly purgeTask?: (taskId: string) => Promise<void>

  constructor(
    private readonly rpc: PanelRpc,
    readonly groupId: string,
    private readonly pollMs = ROOM_POLL_MS,
    options?: { readonly withDomain?: boolean },
  ) {
    if (options?.withDomain === true) {
      const domain = new GroupDomainSource(rpc, groupId, POLL_MS, () => {
        if (!this.disposed && this.listeners.size > 0 && this.snapshot.status !== 'gone') {
          this.idlePolls = 0
          void this.refreshInternal(false)
        }
      })
      this.domain = domain
      this.clearBoard = async (chatId: string) => {
        await callPanel(rpc, 'workbenchClearGroupBoard', { groupId, chatId })
        await domain.refresh()
      }
      this.purgeTask = async (taskId: string) => {
        await callPanel(rpc, 'workbenchPurgeGroupTask', { groupId, taskId })
        this.idlePolls = 0
        await Promise.all([domain.refresh(), this.refreshInternal(true)])
      }
    }
  }

  hasSubscribers(): boolean {
    return this.listeners.size > 0
  }

  getSnapshot = (): GroupRoomSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.idlePolls = 0
      void this.refresh()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.clearTimer()
    }
  }

  refresh = (): Promise<void> => {
    this.idlePolls = 0
    return this.refreshInternal(false)
  }

  private refreshInternal(forceFull: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.inFlight !== undefined) {
      // D116 L6: Queue an immediate follow-up refresh when called while a stale poll is in flight.
      this.pendingRefresh = true
      if (forceFull) this.pendingForceFull = true
      this.idlePolls = 0
      return this.inFlight.then(() => (this.inFlight ?? Promise.resolve()))
    }
    this.clearTimer()
    const run = (async () => {
      try {
        const lastSeq = !forceFull && this.snapshot.status === 'ready' && this.snapshot.entries.length > 0
          ? this.snapshot.entries[this.snapshot.entries.length - 1]!.seq
          : undefined
        const raw = await callPanel(this.rpc, 'workbenchGroupPosts', {
          groupId: this.groupId,
          ...(lastSeq === undefined ? {} : { afterSeq: lastSeq }),
        }) as {
          readonly group?: PanelGroupRecord
          readonly entries?: readonly PanelGroupRoomEntry[]
          readonly handoffs?: readonly PanelGroupHandoff[]
          readonly userAsks?: readonly PanelGroupUserAsk[]
          readonly queuedSends?: readonly import('./face.ts').PanelQueuedSend[]
          readonly queuedDrops?: readonly import('./face.ts').PanelQueuedDropNotice[]
          readonly steerStates?: readonly PanelPostSteerStatus[]
        } | undefined
        if (this.disposed) return
        this.failures = 0
        if (raw?.group === undefined) {
          this.snapshot = { status: 'gone', entries: [] }
          this.emit()
          return
        }
        const incoming = Array.isArray(raw.entries) ? raw.entries : []
        let nextEntries: readonly PanelGroupRoomEntry[]
        if (lastSeq === undefined) {
          nextEntries = incoming
        } else if (incoming.length === 0) {
          nextEntries = this.snapshot.entries
        } else if (incoming[0]!.seq > lastSeq) {
          // Pure incremental delta strictly after `lastSeq`: append without copying/re-transferring history.
          nextEntries = [...this.snapshot.entries, ...incoming]
        } else {
          // Fallback if host returned full history (e.g. older host ignoring `afterSeq`): merge cleanly.
          nextEntries = incoming
        }
        const nextSteerStates = Array.isArray(raw.steerStates) ? raw.steerStates : []
        const foldedEntries = foldSteerStates(nextEntries, nextSteerStates)
        const entriesRec = foldedEntries === this.snapshot.entries
          ? { items: this.snapshot.entries, changed: false }
          : reconcileList(this.snapshot.entries, foldedEntries, e => e.seq, roomEntryEqual)
        const prevSteerStates = this.snapshot.steerStates ?? []
        const steerStatesChanged = nextSteerStates.length !== prevSteerStates.length
          || nextSteerStates.some((st, idx) => {
            const prev = prevSteerStates[idx]
            return prev === undefined || prev.postSeq !== st.postSeq || prev.chatId !== st.chatId || prev.state !== st.state || prev.at !== st.at
          })
        const incomingHandoffs = Array.isArray(raw.handoffs) ? raw.handoffs : undefined
        const handoffsRec = incomingHandoffs === undefined
          ? { items: this.snapshot.handoffs, changed: false }
          : reconcileList(this.snapshot.handoffs ?? [], incomingHandoffs, h => h.handoffId, handoffEqual)
        const incomingUserAsks = Array.isArray(raw.userAsks) ? raw.userAsks : undefined
        const userAsksRec = incomingUserAsks === undefined
          ? { items: this.snapshot.userAsks, changed: false }
          : reconcileList(this.snapshot.userAsks ?? [], incomingUserAsks, a => a.askId, userAskEqual)
        const nextQueuedSends = Array.isArray(raw.queuedSends) ? raw.queuedSends : []
        const prevQueuedSends = this.snapshot.queuedSends ?? []
        const queuedSendsChanged = nextQueuedSends.length !== prevQueuedSends.length
          || nextQueuedSends.some((item, idx) => item.id !== prevQueuedSends[idx]?.id)
        const nextQueuedDrops = Array.isArray(raw.queuedDrops) ? raw.queuedDrops : []
        const prevQueuedDrops = this.snapshot.queuedDrops ?? []
        const queuedDropsChanged = nextQueuedDrops.length !== prevQueuedDrops.length
          || nextQueuedDrops.some((item, idx) => item.id !== prevQueuedDrops[idx]?.id)
        const groupUnchanged = this.snapshot.group !== undefined && groupEqual(this.snapshot.group, raw.group)
        if (
          this.snapshot.status === 'ready'
          && groupUnchanged
          && !entriesRec.changed
          && !handoffsRec.changed
          && !userAsksRec.changed
          && !queuedSendsChanged
          && !queuedDropsChanged
          && !steerStatesChanged
        ) {
          this.idlePolls += 1
          return
        }
        this.idlePolls = 0
        const finalQueuedSends = queuedSendsChanged ? nextQueuedSends : prevQueuedSends
        const finalQueuedDrops = queuedDropsChanged ? nextQueuedDrops : prevQueuedDrops
        this.snapshot = {
          status: 'ready',
          group: groupUnchanged ? this.snapshot.group : raw.group,
          entries: entriesRec.items,
          ...(handoffsRec.items === undefined ? {} : { handoffs: handoffsRec.items }),
          ...(userAsksRec.items === undefined ? {} : { userAsks: userAsksRec.items }),
          ...(finalQueuedSends.length > 0 ? { queuedSends: finalQueuedSends } : {}),
          ...(finalQueuedDrops.length > 0 ? { queuedDrops: finalQueuedDrops } : {}),
          ...(steerStatesChanged ? (nextSteerStates.length > 0 ? { steerStates: nextSteerStates } : {}) : (prevSteerStates.length > 0 ? { steerStates: prevSteerStates } : {})),
          fetchedAt: Date.now(),
        }
        this.emit()
      } catch (error: unknown) {
        if (this.disposed) return
        const msg = error instanceof Error ? error.message : ''
        if (msg.includes('unknown group')) {
          this.snapshot = { status: 'gone', entries: [] }
          this.emit()
          return
        }
        this.failures += 1
        if (this.snapshot.status !== 'error') {
          this.snapshot = {
            ...this.snapshot,
            status: 'error',
            error: 'load-failed',
          }
          this.emit()
        }
      } finally {
        this.inFlight = undefined
        if (!this.disposed && this.pendingRefresh && this.snapshot.status !== 'gone') {
          const nextForceFull = this.pendingForceFull
          this.pendingRefresh = false
          this.pendingForceFull = false
          void this.refreshInternal(nextForceFull)
        } else if (!this.disposed && this.listeners.size > 0 && this.snapshot.status !== 'gone') {
          this.scheduleNext()
        }
      }
    })()
    this.inFlight = run
    return run
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
    this.listeners.clear()
    this.domain?.dispose()
  }

  private scheduleNext(): void {
    this.clearTimer()
    const baseDelay = this.idlePolls >= ROOM_IDLE_BACKOFF_POLLS
      ? Math.max(this.pollMs, ROOM_IDLE_POLL_MS)
      : this.pollMs
    const delay = this.failures === 0
      ? baseDelay
      : Math.min(MAX_BACKOFF_MS, this.pollMs * (2 ** Math.min(this.failures, 4)))
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.disposed && this.listeners.size > 0) void this.refreshInternal(false)
    }, delay)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener() } catch { /* isolate failing subscriber */ }
    }
  }
}
