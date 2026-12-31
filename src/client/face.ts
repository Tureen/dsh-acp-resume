/**
 * Browser-half contracts of the persistent-chat panel (D15): the wire DTO the
 * host `acpResume/list` method returns, the snapshot the apply world publishes,
 * and the injected face the panel component receives. Types only; the plugin
 * depends on no official Client package types, so the framework seats it uses
 * are restated here structurally (PANEL-DESIGN §3.6.2).
 * @module dsh-acp-resume/client/face
 */

import type { PanelFeatures } from '../panel-features.ts'
import type { BackendStatusSnapshot, BackendVariantCapabilities } from '../backend-status.ts'
import type { FailureKind } from '../failure-class.ts'
import type { StartErrorDetails } from '../start-error.ts'
import type { LatestTurnSummary } from '../team-view.ts'
import type { LoggedBlock } from '../turn-log.ts'
import type { BlocksOmitted, TurnPlan, TurnUsage } from '../turn-events.ts'
import type { BackendSelectableOptions } from '../chat-options.ts'
export type { BackendSelectableOptions }

/** One ACP slash command projected from the live backend (2.1.7 协议层先行；后端报了再接 UI). */
export interface PanelAvailableCommand {
  readonly name: string
  readonly description: string
  readonly inputHint?: string
}

/** One explicit deferred queued human send waiting for a busy chat's active turn to finish (D168). */
export interface PanelQueuedSend {
  readonly id: string
  readonly chatId: string
  readonly targetName: string
  readonly groupId?: string
  readonly text: string
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
  readonly queuedAt: number
  readonly reason: 'attachment-steer-unsupported' | 'steer-unsupported' | 'handoff-target-busy' | 'turn-ended'
  readonly viaFocus?: true
  /** The already-written post this item re-delivers after its steer failed (D173). */
  readonly fromPostSeq?: number
  /** Policy-approved handoff waiting for busy target Bot to settle before delivery (2.3.2). */
  readonly fromHandoffId?: string
}

/** Steer outcome of one target of one group post. Mirrors host `PostSteerStatus` (D173). */
export interface PanelPostSteerStatus {
  readonly postSeq: number
  readonly chatId: string
  readonly state: 'pending' | 'steered' | 'queued' | 'dispatched' | 'dropped' | 'cancelled' | 'failed'
  readonly reason?: string
  readonly error?: string
  readonly queueId?: string
  readonly at: number
}

/** In-memory circuit-breaker drop notice when queued sends are cleared on turn error/abort/removal (D168). */
export interface PanelQueuedDropNotice {
  readonly id: string
  readonly chatId: string
  readonly targetName: string
  readonly groupId?: string
  readonly reason: 'turn-error' | 'turn-aborted' | 'member-removed' | 'group-deleted'
  readonly at: number
  readonly items: readonly PanelQueuedSend[]
}

/**
 * One chat as `acpResume/list` returns it. Mirrors the host `PooledChatInfo`
 * (src/pool.ts); restated because the browser half must not reach the node half.
 */
export interface PanelChat {
  readonly connectionId?: string
  readonly currentModel?: string
  readonly currentEffort?: string
  /** ACP slash commands reported by the live backend (2.1.7 协议层先行；后端报了再接 UI). */
  readonly availableCommands?: readonly PanelAvailableCommand[]
  readonly chatId: string
  readonly remoteSessionId: string
  readonly cwd: string
  readonly label?: string
  /** First completed turn's message, at most 40 characters. */
  readonly title?: string
  /** Completed turns; absent in registries written before turn counting. */
  readonly turnCount?: number
  /** A live process is attached. */
  readonly active: boolean
  /** Epoch milliseconds when this chat's process was last released due to idle or manual close (1.9.4). */
  readonly releasedAt?: number
  /** Epoch milliseconds of the last settled turn. */
  readonly lastActive: number
  /** The DSH session that opened this chat (D20); absent for chats started before attribution. */
  readonly ownerSessionId?: string
  /** The prompt currently running, supplied from pool memory only. */
  readonly inFlight?: {
    readonly chatId: string
    readonly message: string
    readonly startedAt: number
    readonly groupId?: string
    readonly inReplyToSeq?: number
    readonly handoffFromName?: string
    readonly handoffRootPostSeq?: number
    readonly phase?: 'tool' | 'thought' | 'reply'
    readonly lastActivityAt?: number
    readonly stuck?: true
  }
  /** Chat backend identity (`default` or a configured name); absent with an older host. */
  readonly backend?: string
  /** What the newest log entry asks the user to notice (`error` / `warning`); absent when nothing does or with an older host. */
  readonly attention?: 'error' | 'warning'
  /** The newest log entry is a plainly completed turn; absent otherwise or with an older host. */
  readonly lastCompleted?: true
  /** Backend label for display (default backend shows its command basename); absent with an older host. */
  readonly backendDisplay?: string
  /** Configured backend count; controls whether a badge is useful. */
  readonly backendCount?: number
  /** Bound role name in this chat's ownerSessionId roster (D27 / D47); absent for standalone chats or older hosts. */
  readonly role?: string
  /** Bound team id in this chat's ownerSessionId roster (D57); absent for standalone chats or older hosts. */
  readonly team?: string
  /** Bound instance id for parallel instances of the same role (D90); absent for the default instance or older hosts. */
  readonly instance?: string
  /** Latest settled turn summary projected from the cached turn log (D47); absent when no turn settled or with older hosts. */
  readonly latestTurn?: LatestTurnSummary
  /** The backend declared `session/delete` at its latest handshake (D54); absent means the remote-delete menu item stays hidden. */
  readonly remoteDelete?: 'supported'
  /** Mid-turn steering capability of the chat's backend (D51/D85); absent with older hosts. */
  readonly steer?: 'supported' | 'unsupported' | 'unknown'
  /** True ONLY when the backend's steer transport natively accepts content blocks (`prompt-handoff`, e.g. agy >= 1.5.0, D157). */
  readonly steerWithAttachments?: true
  /** Opened directly by the user from the right sidebar without main-model dispatch (D89); persisted since D93. */
  readonly direct?: true
  /** Companion direct chat could not attach the on-demand main-session MCP tool on this backend (D99); memory-only. */
  readonly mainContextUnavailable?: true
  /** Persistent Bot profile id owning this standalone workbench chat (D100). */
  readonly botId?: string
  /** Workbench Group id this ownerless direct chat currently belongs to (D100); memory-only. */
  readonly groupId?: string
  /** Workbench Group display name this ownerless direct chat currently belongs to (D101-F); memory-only. */
  readonly groupName?: string
  /** Workbench Group member cannot mount on-demand peer history reading on this backend (D100); memory-only. */
  readonly groupContextUnavailable?: true
  /** Latest reported context usage for this chat (D105); memory-only projection for composer dock ring. */
  readonly latestUsage?: TurnUsage
  /** Epoch ms when the current remote session was created or last rebuilt (D117 Phase 3a). */
  readonly sessionStartedAt?: number
  /** Epoch ms of the most recent observed context compaction for this chat; memory-only projection (D117 Phase 3a). */
  readonly lastCompactedAt?: number
  /** Active launch variant id on this chat's Bot/backend, when configured or preset (D119). */
  readonly variant?: string
  /** Active launch variant display label, when configured or preset (D119). */
  readonly variantLabel?: string
  readonly effectiveCapabilities?: BackendVariantCapabilities
  /** Explicit deferred queued human sends waiting for this chat's in-flight turn (D168). */
  readonly queuedSends?: readonly PanelQueuedSend[]
  /** Latest circuit-breaker drop notice for this chat (D168). */
  readonly queuedDrop?: PanelQueuedDropNotice
}

/** Provenance metadata recorded when a legacy 1.x ACP chat is promoted in place to a Bot (D178). */
export interface PanelBotPromotedFrom {
  readonly chatId: string
  readonly label?: string
  readonly at: number
}

/** Input for in-place ACP chat promotion (`acpResume/promoteChatToBot`, D178). */
export interface PanelPromoteChatInput {
  readonly name: string
  readonly purpose?: string
  readonly avatar?: string
}

/** Result returned by `acpResume/promoteChatToBot` (D178). */
export interface PanelPromoteChatResult {
  readonly bot: PanelBotProfile
  readonly chat: PanelChat
  readonly unboundRole?: string
}

/** Persistent workbench Bot profile (D100 / 1.9.3; structural twin of `BotProfile`). */
export interface PanelBotProfile {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly backend?: string
  readonly variant?: string
  readonly model?: string
  readonly effort?: string
  readonly defaultCwd?: string
  /** Optional single-emoji avatar override (S3; deterministic SVG identicon when absent). */
  readonly avatar?: string
  /** Source Bot id when this Bot was forked into a new group (D106). */
  readonly forkedFrom?: string
  /** Source 1.x ACP chat metadata when this Bot was promoted in place (D178). */
  readonly promotedFrom?: PanelBotPromotedFrom
  readonly createdAt: number
  readonly updatedAt: number
}

/** One member inside a workbench Group (D100; structural twin of `GroupMember`). */
export interface PanelGroupMember {
  readonly chatId: string
  readonly roleHint?: string
  /** Server-computed canonical member name (single source of truth matching host `@` parsing, D100 Round-4). */
  readonly displayName?: string
  /** Provenance chatId recorded when this member joined the group (D164). */
  readonly joinedFromChatId?: string
  /** How this member's session was resolved on join (D164). */
  readonly joinDisposition?: 'taken-over' | 'created-fresh' | 'forked'
  /** Why a fresh session was created instead of taking over an existing one (D164). */
  readonly joinSkipReason?: 'forked-from-group' | 'no-existing-session' | 'owner-bound' | 'non-direct'
  /** Memory-only: user acknowledged this member's latest failed group reply via "知道了" (D204). */
  readonly errorAcknowledged?: true
  /** Memory-only: highest persisted `seq` when this member's latest group reply settled `completed` (D211). */
  readonly latestCompletedReplySeq?: number
  /** Memory-only: epoch ms of this member's latest `completed` group reply (D211). */
  readonly latestCompletedReplyAt?: number
}

/** Group-level default handoff approval mode (D199, 2.4.0). */
export type PanelGroupHandoffDefaultMode = 'manual' | 'auto'

/** Group-scoped ordered-pair handoff approval policy (D132 / D174 / D199). */
export interface PanelGroupHandoffPolicy {
  readonly id: string
  readonly fromBotId: string
  readonly toBotId: string
  readonly mode: 'require-approval' | 'auto-when-viewing' | 'auto'
  readonly maxAutoHops?: number
  readonly enabled: boolean
  readonly createdAt?: number
}

/** Persistent workbench Group record (D100; structural twin of `GroupRecord`). */
export interface PanelGroupRecord {
  readonly id: string
  readonly name: string
  readonly defaultCwd?: string
  readonly hostChatId?: string
  readonly revision?: number
  readonly handoffDefaultMode?: PanelGroupHandoffDefaultMode
  readonly maxAutoHops?: number
  readonly handoffPolicies?: readonly PanelGroupHandoffPolicy[]
  readonly groupRules?: string
  readonly groupRulesUpdatedAt?: number
  readonly blockedTaskCount?: number
  readonly pendingHandoffCount?: number
  readonly pendingUserAskCount?: number
  /** Tier-1 decision count: pending handoffs + active expired handoffs + pending user asks (D116/D149/D151). */
  readonly decisionCount?: number
  /** Tier-2 attention count: member error/abort + 2h cap release + ignored handoffs (D116 Block C). */
  readonly attentionCount?: number
  /** Highest `seq` among persisted `kind: 'reply'` entries for client unread green-dot tracking (D123). */
  readonly latestReplySeq?: number
  readonly members: readonly PanelGroupMember[]
  readonly createdAt: number
  readonly updatedAt: number
}

/** Provenance metadata when saving a Bot reply excerpt to Memory (D100 B2). */
export interface PanelMemoryExcerptMeta {
  readonly authorName?: string
  readonly chatId?: string
  readonly turnSeq?: number
  readonly at?: number
}

/** Lifecycle state of a persisted Group Room handoff entity (D116 + D120). */
export type PanelGroupHandoffState =
  | 'pending'
  | 'approved'
  | 'bot-declined'
  | 'ignored'
  | 'cancelled'
  | 'handled-directly'
  | 'superseded'
  | 'target-unavailable'
  | 'expired'

export type PanelGroupHandoffResolvedBy = 'user' | 'target-bot' | 'policy'

export type PanelGroupHandoffOrigin = 'tool' | 'text-fallback'

export type PanelGroupHandoffApprovalMode = 'manual' | 'auto-policy'

export type PanelGroupHandoffPolicyDenyReason =
  | 'not-pending'
  | 'not-tool'
  | 'risk-flagged'
  | 'loop-detected'
  | 'no-policy'
  | 'require-approval'
  | 'max-hops'
  | 'target-stopped'
  | 'target-errored'
  | 'backend-unavailable'

export type PanelGroupHandoffOutcome = 'pending' | 'completed' | 'failed'

export type PanelGroupHandoffReasonCode =
  | 'user-approved'
  | 'user-manual-approved'
  | 'policy-approved'
  | 'user-ignored'
  | 'user-cancelled'
  | 'user-woke'
  | 'bot-claimed'
  | 'bot-declined'
  | 'direct-mention'
  | 'target-started'
  | 'author-completed'
  | 'task-done'
  | 'task-deleted'
  | 'task-reassigned'
  | 'replaced-by-newer'
  | 'target-removed'
  | 'backend-unavailable'
  | 'timeout-30m'
  | 'legacy-migration'

/** Host-projected event-sourced handoff record (D116 + D120). */
export interface PanelGroupHandoff {
  readonly handoffId: string
  readonly sourceReplySeq?: number
  readonly taskId?: string
  readonly fromChatId: string
  readonly fromName: string
  readonly fromLeftGroup?: true
  readonly targetChatId: string
  readonly targetName: string
  readonly intent: string
  readonly summary?: string
  readonly context?: string
  readonly deliverable?: string
  readonly origin?: PanelGroupHandoffOrigin
  readonly approvalMode?: PanelGroupHandoffApprovalMode
  readonly hopCount?: number
  readonly policyId?: string
  readonly riskFlag?: true
  readonly autoReason?: PanelGroupHandoffPolicyDenyReason
  readonly autoMaxHops?: number
  readonly autoLoopPath?: readonly string[]
  readonly state: PanelGroupHandoffState
  readonly outcome?: PanelGroupHandoffOutcome
  readonly approvedPostSeq?: number
  readonly outcomeReplySeq?: number
  readonly reason?: PanelGroupHandoffReasonCode
  readonly unavailableDetail?: string
  readonly resolvedByName?: string
  readonly resolvedBy?: PanelGroupHandoffResolvedBy
  readonly declineReason?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Per-member sendability projection (D116). */
export interface PanelGroupMemberAvailability {
  readonly busy: boolean
  readonly unavailableReason?: string
}

/** Metadata recorded on a human- or policy-approved handoff post or its resulting Bot reply (D104 / D116 / D174). */
export interface PanelGroupHandoffMeta {
  readonly handoffId?: string
  readonly sourceReplySeq?: number
  readonly taskId?: string
  readonly fromChatId?: string
  readonly fromName?: string
  readonly targetChatId: string
  readonly approvedAt: number
  readonly by: 'user' | 'policy'
  readonly policyId?: string
  readonly hops?: number
  readonly maxAutoHops?: number
}

/** One persisted image attachment on a Group Room user post (1.9.4). */
export interface PanelGroupPostImage {
  readonly path: string
  readonly name: string
  readonly mimeType?: string
  readonly width?: number
  readonly height?: number
}

/** One persisted non-image file attachment on a Group Room post or direct turn (D123 Decision #3). */
export interface PanelGroupPostFile {
  readonly path: string
  readonly name: string
  readonly mimeType?: string
  readonly size: number
}

/** User post in a Group Room (`groups/<id>.jsonl`, D100). */
export interface PanelGroupUserPost {
  readonly seq: number
  readonly kind: 'post'
  readonly at: number
  readonly author: 'user'
  readonly text: string
  readonly mentions: readonly string[]
  readonly mentionNames?: readonly string[]
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
  readonly routedToHost?: true
  readonly routedToLastReplier?: true
  readonly steered?: true
  /** Posted from Focus Direct View (`focusBotId`, D107); collapsed into a single summary strip in group room stream. */
  readonly direct?: true
  readonly handoff?: PanelGroupHandoffMeta
  readonly handoffChain?: readonly string[]
  readonly dispatchedFromQueueId?: string
  /** Busy members this post was steered into (D173). */
  readonly steerTargets?: readonly string[]
  /** Client-side fold of the room snapshot's `steerStates` for this post, keyed by chatId (D173). */
  readonly steerStates?: Readonly<Record<string, PanelPostSteerStatus>>
}

/** One shared-domain write activity performed during a Bot's group turn (D101-B / D101-C). */
export interface PanelGroupTurnActivity {
  readonly kind: 'task-created' | 'task-updated' | 'task-blocked' | 'task-done' | 'task-deleted' | 'board-updated' | 'memory-updated'
  readonly taskId?: string
  readonly summary: string
  readonly at: number
}

/** One file modified by a write/edit tool call during a Bot's group turn (D105). */
export interface PanelGroupChangedFile {
  readonly path: string
  readonly addedLines?: number
  readonly removedLines?: number
}

/** Pointer-only Bot reply in a Group Room (`groups/<id>.jsonl`, D100). */
export interface PanelGroupReplyPost {
  readonly seq: number
  readonly kind: 'reply'
  readonly at: number
  readonly inReplyToSeq: number
  readonly chatId: string
  readonly botId?: string
  readonly authorName: string
  readonly cwd: string
  readonly turnSeq: number
  readonly output: string
  readonly outputTruncated?: true
  readonly finalText?: string
  readonly finalTextTruncated?: true
  readonly stopReason: string
  readonly durationMs?: number
  readonly error?: string
  readonly errorDetails?: StartErrorDetails
  readonly activities?: readonly PanelGroupTurnActivity[]
  readonly changedFiles?: readonly PanelGroupChangedFile[]
  readonly handoff?: PanelGroupHandoffMeta
  readonly handoffChain?: readonly string[]
  readonly toolCallCount?: number
  readonly usage?: TurnUsage
  readonly compacted?: true
  readonly freshSession?: true
}

/** One shared work item in a Group's Shared Domain panel (D101-B / D101-C). */
export interface PanelGroupTask {
  readonly id: string
  readonly title: string
  readonly status: 'todo' | 'doing' | 'blocked' | 'done'
  readonly assigneeChatId?: string
  readonly assigneeName?: string
  readonly notes?: string
  readonly blockedReason?: string
  readonly blockedOn?: string
  readonly outcome?: string
  readonly createdBy: { readonly kind: 'bot' | 'user'; readonly chatId?: string; readonly name: string }
  readonly updatedBy: { readonly kind: 'bot' | 'user'; readonly chatId?: string; readonly name: string }
  readonly sourcePostSeq?: number
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly startedAt?: number
  readonly completedAt?: number
  readonly deletedAt?: number
  readonly deletedBy?: { readonly kind: 'bot' | 'user'; readonly chatId?: string; readonly name: string }
  readonly deleteReason?: string
}

/** One tiered entry on a member's group board (D108). */
export interface PanelGroupBoardEntry {
  readonly id: string
  readonly at: number
  readonly kind: 'current' | 'done' | 'pitfall'
  readonly text: string
  readonly compressedFrom?: string
  readonly sourcePostSeq?: number
}

/** One member's read-only board entry in a Group's Shared Domain panel (D101-B / D101-C / D108). */
export interface PanelGroupBoard {
  readonly chatId: string
  readonly authorName: string
  readonly botId?: string
  readonly entries?: readonly PanelGroupBoardEntry[]
  readonly content: string
  readonly bytes: number
  readonly updatedAt?: number
  readonly sourcePostSeq?: number
}

/** State of one Bot node along a projected multi-Bot relay chain (D210). */
export type PanelGroupRelayNodeState =
  | 'completed'
  | 'running'
  | 'queued'
  | 'awaiting-approval'
  | 'error'
  | 'aborted'

/** One ordered Bot step in a projected multi-Bot relay chain (D210). */
export interface PanelGroupRelayNode {
  readonly step: number
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly state: PanelGroupRelayNodeState
  readonly jumpSeq?: number
  readonly durationMs?: number
  readonly at: number
  readonly handoffBy?: 'user' | 'target-bot' | 'policy'
  readonly handoffId?: string
}

/** Overall runtime state of a projected multi-Bot relay chain (D210). */
export type PanelGroupRelayChainState =
  | 'running'
  | 'queued'
  | 'awaiting-approval'
  | 'completed'

/** Live or recently completed multi-Bot relay chain projected for the right-hand Shared Domain panel (D210). */
export interface PanelGroupRelayChain {
  readonly id: string
  readonly state: PanelGroupRelayChainState
  readonly title: string
  readonly taskId?: string
  readonly hopCount: number
  readonly startedAt: number
  readonly updatedAt: number
  readonly completedAt?: number
  readonly summary?: string
  readonly nodes: readonly PanelGroupRelayNode[]
}

/** Tier-2 persistent attention notice for a group (D116 Block C / D174 / D210). */
export interface PanelGroupAttentionNotice {
  readonly id: string
  readonly kind: 'member-error' | 'member-aborted' | 'out-of-turn-cap' | 'handoff-ignored' | 'auto-handoff' | 'auto-handoff-failed'
  readonly at: number
  readonly chatId?: string
  readonly authorName: string
  readonly summary: string
  readonly postSeq?: number
  readonly handoffId?: string
  readonly policyId?: string
  readonly fromBotId?: string
  readonly toBotId?: string
  readonly count?: number
}

/** Authoritative host-projected `ask_user` prompt in one Group (D151). */
export interface PanelGroupUserAsk {
  readonly askId: string
  readonly fromChatId: string
  readonly fromName: string
  readonly question: string
  readonly context?: string
  readonly options?: readonly string[]
  readonly sourceReplySeq?: number
  readonly state: 'pending' | 'replied' | 'dismissed' | 'superseded'
  readonly replyPostSeq?: number
  readonly chosenOption?: string
  readonly resolvedBy?: 'user'
  readonly reason?: 'user-replied' | 'user-option' | 'user-dismissed' | 'bot-removed' | 'session-reset'
  readonly createdAt: number
  readonly updatedAt: number
}

/** Snapshot of one Group's shared domain (tasks + deleted tasks + per-member boards + handoffs + userAsks + availability + attention notices, D101-B / D101-C / D116 / D151). */
export interface GroupDomainSnapshot {
  readonly status: 'loading' | 'ready' | 'error' | 'gone'
  readonly tasksRevision: number
  readonly tasks: readonly PanelGroupTask[]
  readonly deletedTasks: readonly PanelGroupTask[]
  readonly boards: readonly PanelGroupBoard[]
  readonly handoffs?: readonly PanelGroupHandoff[]
  readonly userAsks?: readonly PanelGroupUserAsk[]
  readonly memberAvailability?: Readonly<Record<string, PanelGroupMemberAvailability>>
  readonly attentionNotices?: readonly PanelGroupAttentionNotice[]
  readonly relayChains?: readonly PanelGroupRelayChain[]
  readonly error?: string
  readonly fetchedAt?: number
}

/** Observable source for one Group's Shared Domain (D101-B / D101-C). */
export interface GroupDomainSourceFace extends Observable<GroupDomainSnapshot> {
  refresh(): Promise<void>
}

/** Lightweight 1-line system notice in a Group Room stream (1.9.4 P0 / D110). */
export interface PanelGroupSystemNotice {
  readonly seq: number
  readonly kind: 'system'
  readonly at: number
  readonly event:
    | 'member-background-activity'
    | 'member-released-out-of-turn-cap'
    | 'member-closed-bg-work'
    | 'task-transferred'
    | 'session-rebuilt'
    | 'handoff-approved'
    | 'handoff-queued'
    | 'handoff-cancelled'
  readonly chatId: string
  readonly authorName: string
  /** Concise 1-line summary of out-of-turn assistant/tool activity, task transfer, or handoff trace. */
  readonly summary?: string
  /** Linked handoff id for `handoff-queued` / `handoff-cancelled` traces (D183). */
  readonly handoffId?: string
  /** Cumulative count of out-of-turn background updates since the last turn. */
  readonly count?: number
  /** Hours of out-of-turn activity before the safety cap forced release. */
  readonly hours?: number
  /** Optional minutes duration (legacy compatibility). */
  readonly minutes?: number
  /** Task ID transferred by user-approved handoff (`task-transferred` / `handoff-approved`, D116 §4 / D134). */
  readonly taskId?: string
  /** Previous assignee display name before transfer (`task-transferred`, D116 §4). */
  readonly previousAssigneeName?: string
  /** Provenance metadata for an approved handoff system trace (`handoff-approved`, D134). */
  readonly handoff?: PanelGroupHandoffMeta
}

/** One entry in a Group Room stream (D100 / 1.9.4). */
export type PanelGroupRoomEntry = PanelGroupUserPost | PanelGroupReplyPost | PanelGroupSystemNotice

/** Snapshot of persistent workbench Bots and Groups (D100). */
export interface WorkbenchStateSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly bots: readonly PanelBotProfile[]
  readonly groups: readonly PanelGroupRecord[]
  readonly error?: string
  readonly fetchedAt?: number
}

/** Snapshot of one Group Room's stream + authoritative projected handoffs, user asks & deferred queue (D100 / D116 / D151 / D168). */
export interface GroupRoomSnapshot {
  readonly status: 'loading' | 'ready' | 'error' | 'gone'
  readonly group?: PanelGroupRecord
  readonly entries: readonly PanelGroupRoomEntry[]
  readonly handoffs?: readonly PanelGroupHandoff[]
  readonly userAsks?: readonly PanelGroupUserAsk[]
  readonly queuedSends?: readonly PanelQueuedSend[]
  readonly queuedDrops?: readonly PanelQueuedDropNotice[]
  /** Per-target steer outcomes as the host sent them; also folded into each post's `steerStates` (D173). */
  readonly steerStates?: readonly PanelPostSteerStatus[]
  readonly error?: string
  readonly fetchedAt?: number
}

/** Observable source for workbench Bots & Groups (D100). */
export interface WorkbenchStateSourceFace extends Observable<WorkbenchStateSnapshot> {
  refresh(): Promise<void>
}

/** Observable source for one Group Room (D100 / D101-B). */
export interface GroupRoomSourceFace extends Observable<GroupRoomSnapshot> {
  refresh(): Promise<void>
  /** Optional paired Shared Domain observable (tasks + per-member boards, D101-B / D101-C). */
  readonly domain?: GroupDomainSourceFace
  /** Human safety escape hatch: clear one member's board from disk (D101-C). */
  readonly clearBoard?: (chatId: string) => Promise<void>
  /** Human safety escape hatch: physically purge a task from disk (D101-C). */
  readonly purgeTask?: (taskId: string) => Promise<void>
}

/** One backend's quota as the host reports it (D28; structural twin of the host `BackendUsage`). */
export interface PanelUsage {
  readonly backend: string
  readonly protocol: 'codex' | 'acp'
  readonly status: 'ok' | 'unsupported' | 'error'
  readonly plan?: string
  readonly usedPercent?: number
  readonly remainingPercent?: number
  readonly windowMins?: number
  readonly resetsAt?: number
  readonly fetchedAt: number
  readonly error?: string
}

/** One backend block inside the D148 group context popover quota view. */
export interface PanelGroupBackendQuota {
  readonly backend: string
  readonly label: string
  readonly kind: 'codex' | 'kiro' | 'lingee' | 'agy' | 'custom'
  readonly memberNames: readonly string[]
  readonly usage: PanelUsage
  readonly spent: {
    readonly turns: number
    readonly tokens?: number
    readonly credits?: number
  }
}

/** Response of `workbenchGroupQuota` (D148). */
export interface PanelGroupQuotaResponse {
  readonly groupId: string
  readonly fetchedAt: number
  readonly backends: readonly PanelGroupBackendQuota[]
}

/** One valid workspace team shown in the sidebar switcher (D57; structural twin of host `PanelTeamOption`). */
export interface PanelTeamOption {
  readonly id: string
  readonly label?: string
  readonly roleCount: number
  readonly provisionedCount: number
  readonly runningCount: number
}

/** Session-scoped workspace team state (D57; structural twin of host `SessionTeamState`). */
export interface PanelTeamState {
  readonly activeTeam?: string
  readonly teams: readonly PanelTeamOption[]
  readonly definedRoles: readonly string[]
  readonly errors?: readonly { readonly id: string; readonly error: string }[]
}

/** Startup-window Dispatcher fallback status for the viewing session (D60; structural twin of host `SessionPresetFallback`). */
export interface PanelPresetFallback {
  readonly fallenBack: boolean
  readonly recordedPreset?: string
  readonly actualPreset?: string
  readonly dispatcherAvailable: boolean
  readonly canSwitch: boolean
}

/** The panel's published view of the pool. */
export interface ChatsSnapshot {
  /** `loading` until the first answer; `error` keeps the last good rows. */
  readonly status: 'loading' | 'ready' | 'error'
  /** Rows ordered by `lastActive`, newest first. */
  readonly chats: readonly PanelChat[]
  /** Failure text of the latest refresh when `status` is `error`. */
  readonly error?: string
  /** Epoch milliseconds the rows were fetched at: the reference for relative times. */
  readonly fetchedAt?: number
  /** Backend quotas (D28), fetched apart from the rows; absent until the first answer or with an older host. */
  readonly usage?: readonly PanelUsage[]
  /** Defined workspace role names for the viewing session (D47 2026-11-27); absent until fetched or with an older host. */
  readonly teamRoles?: readonly string[]
  /** Full multi-team state for the viewing session (D57); absent until fetched or with an older host. */
  readonly teamState?: PanelTeamState
  /** Startup-window Dispatcher fallback state for the viewing session (D60); absent until fetched or with an older host. */
  readonly presetFallback?: PanelPresetFallback
}

/** Structural twin of the official `ObservableSnapshot`. */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Host capability read result. Only a missing endpoint selects the legacy protocol. */
export type FeatureView =
  | { readonly status: 'loading' | 'legacy' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly features: PanelFeatures }

/** Shared by every sidebar body and title in the connection scope. */
export interface FeatureStore extends Observable<FeatureView> {
  refresh(): Promise<void>
}

/** Structural twin of the official `SnapshotSelectorHook` the renderer binds from a `hooks` source. */
export type SelectorHook<T> = <S>(selector: (snapshot: T) => S, equal?: (a: S, b: S) => boolean) => S

/** Structural slice of the framework's `useTabInfo()` the panel bodies use (the official type is not imported; PANEL-DESIGN §3.6.2). */
export type TabInfoHook = () => {
  readonly tab: {
    /** The address the tab was opened at; for a detail tab, `dsh-resource://acp-resume-chat/<chatId>`. */
    readonly signal?: AbortSignal
    readonly visible?: boolean
    readonly contentId: string
    readonly actions: {
      openResource(address: string, options?: { readonly replaceTab?: boolean }): void
      openTab?(kind: string, options?: { readonly replaceTab?: boolean }): void
      close(): void
    }
  }
}

/** A turn as `acpResume/turns` previews it. Mirrors the host `TurnSummary` (src/panel.ts). */
export interface TurnItem {
  readonly seq: number
  readonly kind: 'turn'
  readonly startedAt: number
  readonly at: number
  readonly message: string
  readonly output: string
  readonly messageMore: boolean
  readonly outputMore: boolean
  /** Non-empty line count of the full answer text in the turn log (D47); absent with older hosts. */
  readonly outputLines?: number
  readonly stopReason: string
  readonly freshSession: boolean
  readonly diagnostic?: string
  /** Host-classified failure reason for an `error` turn (D50); absent otherwise or with older hosts. */
  readonly failureKind?: FailureKind
  /** Structured blocks the full entry carries (D58); absent for older records, text-only turns, or older hosts. Load them with `loadEntry`. */
  readonly blockCount?: number
  /** The full entry also carries a plan, a usage report, or a cut-blocks flag (D58 review #6); load it with `loadEntry`. Absent with older hosts. */
  readonly hasMeta?: true
  /** User-attached images saved under `chats/<chatId>/images/` for standalone direct turns (D123 B1). */
  readonly images?: readonly PanelGroupPostImage[]
  /** User-attached non-image files saved under `chats/<chatId>/files/` for standalone direct turns (D123 Decision #3). */
  readonly files?: readonly PanelGroupPostFile[]
  /** Standalone `user-post` turn-log `seq` persisted at direct-send time (D135 D). */
  readonly userPostSeq?: number
}

/** A standalone direct-chat user message persisted immediately on send (D135 D). Mirrors host `UserPostSummary`. */
export interface UserPostItem {
  readonly seq: number
  readonly kind: 'user-post'
  readonly at: number
  readonly message: string
  readonly messageMore: boolean
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
  readonly dispatchedFromQueueId?: string
}

/** A reconnect event. Mirrors the host `EventSummary`. */
export interface EventItem {
  readonly seq: number
  readonly kind: 'event'
  readonly event: 'session-lost' | 'session-reset-after-errors' | 'reconnect-failed'
  readonly at: number
  readonly message?: string
  readonly error?: string
}

export interface RunningItem {
  readonly kind: 'running'
  readonly message: string
  readonly startedAt: number
  /** Standalone `user-post` turn-log `seq` already persisted for this running turn (D135 D). */
  readonly userPostSeq?: number
}

/** One turn-log entry in full, as `acpResume/turn` returns it (subset the page reads). */
export type FullEntry =
  | {
    readonly seq: number; readonly kind: 'turn'; readonly message: string; readonly output: string; readonly outputTruncated?: true; readonly diagnostic?: string; readonly failureKind?: FailureKind
    /** The turn's ordered blocks as logged (D58): binary content replaced by references. */
    readonly blocks?: readonly LoggedBlock[]
    readonly blocksTruncated?: true
    /** What the turn's bounds left out (D75): dropped blocks and tool calls kept without outputs; absent on older records. */
    readonly blocksOmitted?: BlocksOmitted
    /** The turn's final plan and the latest usage report (D58 Step 4); absent when the agent sent neither. */
    readonly plan?: TurnPlan
    readonly usage?: TurnUsage
    readonly userPostSeq?: number
  }
  | { readonly seq: number; readonly kind: 'event'; readonly message?: string; readonly error?: string }
  | {
    readonly seq: number
    readonly kind: 'user-post'
    readonly at: number
    readonly message: string
    readonly images?: readonly PanelGroupPostImage[]
    readonly files?: readonly PanelGroupPostFile[]
  }

/** The detail page's published view of one chat. */
export interface DetailSnapshot {
  /** `loading` until the first answer; `error` keeps the last good data; `gone` once the host reports the chat unknown. */
  readonly status: 'loading' | 'ready' | 'error' | 'gone'
  readonly chat?: PanelChat
  /** The newest retained entries, plus a running entry first when the host has one. */
  readonly entries: readonly (TurnItem | EventItem | UserPostItem | RunningItem)[]
  /** Entries the host retains for this chat. */
  readonly total: number
  readonly error?: string
  readonly fetchedAt?: number
}

/** One chat's detail data source (apply world). */
export interface DetailSource extends Observable<DetailSnapshot> {
  refresh(): Promise<void>
  /** Show more history: raise the entry limit and refetch. */
  loadMore(): Promise<void>
  /** One entry in full; rejects with the failure text. */
  loadEntry(seq: number): Promise<FullEntry>
}

/** What the detail body's registration injects. */
export interface ChatDetailInjected {
  readonly followTurn?: import('./live-source.ts').FollowTurn
  readonly features: FeatureStore
  /** The data source for a chat; one per chatId, shared by the body and the chip title. */
  readonly sourceFor: (chatId: string) => DetailSource
  /** Per-chat model/effort selector actions (moved from list cards into detail header in 1.3.0). */
  readonly settings?: ChatSettingsActions
  /** The DSH session hosting this right-sidebar detail tab (D44/D85); undefined outside a session seat. */
  readonly currentSessionId?: string
  /** Send a new message to an idle/released chat (auto-reconnect; D94 defaults to quiet `notifyOwner: false`, explicit `true` mounts an `acp-user-chat` sync job). */
  readonly sendMessage?: (chatId: string, message: string, notifyOwner?: boolean) => Promise<{ readonly jobId?: string; readonly direct?: true }>
  /** Queue a mid-turn steering instruction into a running turn (D85). */
  readonly steerTurn?: (chatId: string, message: string) => Promise<{ readonly queued: boolean; readonly messageId?: string }>
  /** Jump to the owning DSH conversation via `uiWorkspace.openSession(sessionId)` (D85). */
  readonly openSession?: (sessionId: string) => void
  readonly close: (chatId: string) => Promise<void>
  readonly purge: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  /** Promote this 1.x ACP chat in place to a persistent Bot (D178). */
  readonly promoteChat?: (chatId: string, input: PanelPromoteChatInput) => Promise<PanelPromoteChatResult>
  /** Jump directly to the Bot Groups workbench and select the promoted Bot (D178). */
  readonly openWorkbenchBot?: (botId: string, chatId: string) => void
}

/** What the slot registration injects (before the renderer binds `hooks`). */
/** One step of a workflow run (D29): its members, never their answers. */
export interface PanelWorkflowStep {
  readonly id: string
  readonly members: readonly { readonly role: string; readonly chatId?: string; readonly outcome?: 'completed' | 'failed' | 'cancelled' }[]
}

/** A workflow running in the host's pool instance. */
export interface PanelRunningWorkflow {
  readonly runId: string
  readonly template: string
  readonly startedAt: number
  readonly jobId?: string
  readonly currentStep?: string
  readonly steps: readonly PanelWorkflowStep[]
}

/** A finished (or interrupted) workflow run. */
export interface PanelWorkflowRun {
  readonly runId: string
  readonly template: string
  readonly startedAt: number
  readonly endedAt?: number
  readonly status: 'completed' | 'failed' | 'aborted' | 'interrupted'
  readonly error?: string
  readonly steps: readonly PanelWorkflowStep[]
}

/** One session's workflows as the panel shows them (D29). */
export interface WorkflowsSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly running: readonly PanelRunningWorkflow[]
  /** Newest first, at most five. */
  readonly recent: readonly PanelWorkflowRun[]
  /** Epoch ms of the fetch: the reference for relative and running times. */
  readonly fetchedAt?: number
}

/** Client state around the Host readiness snapshot; failed requests keep the last good data. */
export interface BackendStatusView {
  readonly status: 'loading' | 'ready' | 'error' | 'unavailable'
  readonly data?: BackendStatusSnapshot
  /** An explicit check requested by this Client is still in flight. */
  readonly checking: boolean
  readonly checkFailed?: boolean
  readonly checkCompleted?: boolean
}

/** Profile-wide readiness source and its explicit refresh action. */
export interface BackendStatusSourceFace extends Observable<BackendStatusView> {
  check(): Promise<void>
  /** On-demand throttled (10s) refresh of only stale/timed-out/unverified backends when opening pickers. */
  refreshIfStale?(): Promise<void>
  /** Explicitly restart a Lingee backend's per-`LINGEE_HOME` background service and refresh snapshot (D146). */
  restartService?(backendId: string): Promise<void>
}

/** What the sidebar slot injects before the renderer binds `hooks`. */
export interface ChatSettingsActions {
  read(chatId: string, options?: { readonly probe?: boolean }): Promise<import('../chat-options.ts').ChatOptions>
  change(chatId: string, field: 'model' | 'effort', value: string): Promise<void>
}

/** Options passed when starting a direct ACP chat from the sidebar (D89). */
export interface StartChatOptions {
  readonly backend?: string
  readonly role?: string
}

/** Result returned by `acpResume/start` (D89). */
export interface StartChatResult {
  readonly chatId: string
  readonly backend: string
  readonly backendDisplay: string
  readonly role?: string
  readonly fallbackNotice?: string
}

export interface ChatsPanelInjected {
  readonly profileForms?: () => import('./ProfileSettings.tsx').ProfileForms | undefined
  /** Low-weight outbound link at the bottom of Backend status jumping to `openBundle('dsh-acp-resume')` (1.2.2; never a header gear). */
  readonly openSettingsLink?: () => void
  readonly settings?: ChatSettingsActions
  readonly features: FeatureStore
  readonly hooks: { readonly chats: Observable<ChatsSnapshot> }
  readonly backendStatus?: BackendStatusSourceFace
  /** The viewing session's workflow runs (D29); absent without a session on screen. */
  readonly workflowsFor?: (poll: boolean) => Observable<WorkflowsSnapshot>
  /** The DSH session viewing the panel (the seat's `inject` sessionId); `undefined` when none is on screen. */
  readonly currentSessionId: string | undefined
  /** Open a new direct ACP chat from the right sidebar without going through the main model (D89). */
  readonly startChat?: (options?: StartChatOptions) => Promise<StartChatResult>
  /** Fetch now; the result arrives through `chats`. */
  readonly refresh: () => void
  /** Release the chat's process (record kept); rejects with the failure text. */
  readonly close: (chatId: string) => Promise<void>
  /** Release and delete the record; rejects with the failure text. */
  readonly purge: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  /** Switch the viewing session's active team (D57); rejects with the failure text. */
  readonly selectTeam?: (teamId: string) => Promise<void>
  /** Switch a fallen-back blank session back to ACP Dispatcher via DSH's `agentPresets.select` (D60). */
  readonly restoreDispatcher?: () => Promise<void>
  /** Promote a 1.x ACP chat in place to a persistent Bot (D178). */
  readonly promoteChat?: (chatId: string, input: PanelPromoteChatInput) => Promise<PanelPromoteChatResult>
  /** Jump directly to the Bot Groups workbench and select the promoted Bot (D178). */
  readonly openWorkbenchBot?: (botId: string, chatId: string) => void
}
