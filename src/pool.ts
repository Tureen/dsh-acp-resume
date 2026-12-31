/**
 * Persistent ACP session pool: the asset behind the continuable chat tools.
 * Each pooled chat owns one remote agent session (spawned process kept alive
 * between turns), a durable registry entry (remote session id + cwd, so a
 * dead process reconnects through `session/load`), an idle timer that
 * releases the process while PRESERVING the registry, and single-flight
 * prompt semantics per chat. A `session/load` rejection that proves the saved
 * session missing (the error names it, or the agent lacks `loadSession`), or
 * three consecutive settled `error` turns in this pool instance, falls back
 * to a fresh remote session; any other reconnect failure fails the send and
 * leaves the saved remote session id untouched. The error count is volatile
 * pool state, never a registry field, and resets when the pool restarts.
 * A reconnect whose registry entry was recorded under a different
 * command/args fails without loading: the saved session belongs to another
 * agent. A turn that settles `aborted` or `error` releases its process.
 * Teardown (`close`, `disposeAll`) aborts open windows, each wait bounded by
 * one full dispose ladder (`disposeEofGraceMs + 2 × disposeGraceMs`), and
 * cancels in-flight turns (bounded by `disposeGraceMs`), so a hung
 * `session/load` cannot stall it and no process outlives the pool. A chat
 * stays live until its released process has exited: a send arriving while a
 * release is underway waits for it, so two processes never serve one chat.
 * Each `completed` turn bumps the entry's `turnCount` and, while the entry
 * has no title yet, records the turn's message (trimmed, first 40
 * characters) as its `title`; `aborted` and `error` turns record neither.
 * `steer` forwards a private `_session/steer` to the live connection while a
 * turn is in flight; `stopTurn` (D59) stops that turn through the same cancel
 * path as `close` and keeps the registry entry, reporting `stopped: false`
 * when nothing is in flight. The reconnect fingerprint ignores `--agent-engine` (D19).
 * `start` records the opening DSH session as `ownerSessionId` when given one
 * (D20): attribution metadata the panel filters on, never access control — the
 * registry stays profile-global and every method serves every chat.
 * Every settled turn and every reconnect event (`session-lost`,
 * `session-reset-after-errors`, `reconnect-failed`) is also appended to the chat's turn log (`turns/<chatId>.jsonl`
 * next to the registry, D18); the log is a mirror for the panel's detail page,
 * its write failures only warn, and `remove` deletes it with the record.
 * Optional send observers ({@link PoolSendHooks}) receive the turn's text
 * chunks as they stream and learn of a fresh-session fallback before the
 * prompt goes out.
 *
 * @module dsh-acp-resume/pool
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import { variantMeetsMinVersion } from './backend-compatibility.js'
import { effectiveCapabilities, isBackendSelectableInPicker, resolveBackendVariant, type BackendReport, type BackendStatusSnapshot, type BackendVariantCapabilities, type BackendVariantSpec } from './backend-status.js'
import { LiveBuffer, type LiveSubscription } from './live-buffer.js'
import { detectUnsettledBackgroundWork, isContextCompactedDrop, TurnTimeline, type TurnEvent, type TurnUsage } from './turn-events.js'
import { extractChangedFilesFromBlocks, type TurnChangedFile } from './turn-deliverables.js'
import { mergeSessionChoices } from './acp-reported-settings.js'
import type { BackendSelectableOptions, ChatOptions, Selection, SessionChoices } from './chat-options.js'
import type { AcpAgentCapabilities, AcpConnection, AcpSessionSpec, AcpSteerMode, AcpSteerResult, OpenAcpMode } from './connection.js'
import { AcpConnectionError, AcpSteerUnsupportedError, isLoadSessionMissing, openAcpAdmin, openAcpConnection } from './connection.js'
import { classifyStartErrorDetails, extractDeepErrorDetail, extractExitCode, parseServiceVersionMismatch, sanitizeStartErrorDetail, StartBotDiagnosticError } from './start-error.js'
import { presetIdFor, resolveBackendDisplayLabel } from './backend-presets.js'
import { openCodexConnection } from './connection-codex.js'
import type { MainContextBridge } from './main-context-bridge.js'
import {
  BOT_MEMORY_MAX_BYTES,
  BOT_SELF_MEMORY_NOTICE,
  BOT_PURPOSE_MAX_CHARS,
  resolveGroupToolName,
  type GroupMcpToolNaming,
  BotMemoryStore,
  buildBotContextResources,
  buildGroupHandoffPrompt,
  buildGroupHandoffResource,
  buildGroupRoomDeltaResource,
  buildGroupRulesFallbackResource,
  buildGroupTrustedSummary,
  buildGroupTurnHeaderResource,
  appendPinnedGroupRule,
  assertGroupRulesByteLimit,
  buildGroupAgreementsResource,
  buildPendingHandoffsUntrustedResource,
  collectDismissedAttentionIds,
  formatUserAskQuotePrefix,
  generateEntityId,
  generateFenceNonce,
  generateHandoffId,
  GROUP_DEFAULT_AUTO_POLICY_ID,
  GROUP_HANDOFF_POLICY_ANY_BOT,
  GROUP_HANDOFF_TTL_MS,
  GROUP_MAX_AUTO_HOPS_DEFAULT,
  GROUP_MAX_AUTO_HOPS_MAX,
  GROUP_MAX_AUTO_HOPS_MIN,
  GROUP_MAX_AUTO_HOPS_SCHEMA_VERSION,
  GROUP_MAX_AUTO_HOPS_UNLIMITED,
  GROUP_MAX_CONCURRENT_WAKES,
  GROUP_POST_MAX_CHARS,
  GROUP_ROLE_HINT_MAX_CHARS,
  GROUP_RULES_MAX_BYTES,
  GroupCursorStore,
  GroupRoomLog,
  groupToolNamingForCommand,
  GROUP_POST_MAX_FILES,
  GROUP_POST_MAX_IMAGES,
  GroupFileError,
  GroupFileStore,
  GroupImageError,
  GroupImageStore,
  normalizeGroupRulesText,
  normalizeMultilineText,
  normalizeSingleLineText,
  parseRoomMentions,
  stripRoutableAtSigns,
  projectGroupHandoffs,
  projectGroupRelayChains,
  projectGroupUserAsks,
  redactTaskActivities,
  renderNonceFencedJson,
  SAFE_ENTITY_ID_PATTERN,
  USER_ASK_CONTEXT_MAX_CHARS,
  USER_ASK_MAX_OPTIONS,
  USER_ASK_OPTION_MAX_CHARS,
  USER_ASK_QUESTION_MAX_CHARS,
  WORKBENCH_NAME_MAX_CHARS,
  type BotMemoryExcerptMeta,
  type BotProfile,
  type BotPromotedFrom,
  type GroupAttentionNotice,
  type GroupContextProvider,
  type GroupContextSnapshot,
  type GroupDomainToolResult,
  type GroupHandoffBoardCurrent,
  type GroupHandoffChainStep,
  type GroupHandoffDefaultMode,
  type GroupHandoffMeta,
  type GroupHandoffPolicy,
  type GroupHandoffPolicyMode,
  type GroupHandoffReasonCode,
  type GroupHandoffStructuredProposal,
  type GroupHandoffTaskSnapshot,
  type GroupMember,
  type GroupPeerSnapshot,
  type GroupUserAskReasonCode,
  type ProjectedGroupUserAsk,
  type GroupPeerTurnSnapshot,
  type GroupPostFile,
  type GroupPostImage,
  type GroupRecord,
  type GroupRelayChain,
  type GroupReplyPost,
  type GroupRoomEntry,
  type GroupSystemNotice,
  type GroupTurnActivity,
  type GroupUserPost,
  type PendingTurnHandoffBrief,
  type ProjectedGroupHandoff,
  GROUP_HANDOFF_CONTEXT_MAX_CHARS,
  GROUP_HANDOFF_DELIVERABLE_MAX_CHARS,
  GROUP_HANDOFF_SUMMARY_MAX_CHARS,
  evaluateGroupHandoffPolicy,
  type SaveGroupFileInput,
  type SaveGroupImageInput,
} from './bot-group-store.js'
import { resolveImplicitGroupReplyTarget } from './group-reply-target.js'
import {
  isTaskBlockedOnPrerequisite,
  resolveTaskHandoffTarget,
} from './task-handoff-target.js'
import { MainContextArgError } from './main-context-reader.js'
import { extractReplyHandoffProposals } from './room-mentions.js'
import {
  formatListTasks,
  formatTaskConflict,
  formatTaskMutation,
  GroupTaskConflictError,
  GroupTaskStore,
  parseCreateTaskArgs,
  parseDeleteTaskArgs,
  parseListTasksArgs,
  parseUpdateTaskArgs,
  type GroupTaskRecord,
} from './group-tasks.js'
import {
  formatListBoards,
  formatReadBoard,
  formatWriteOwnBoard,
  GroupBoardStore,
  parseListBoardsArgs,
  parseReadBoardArgs,
  parseWriteOwnBoardArgs,
  parseWriteOwnMemoryArgs,
  type GroupBoardFreshnessContext,
  type GroupBoardRecord,
} from './group-boards.js'
import { assertUsableCwd } from '@deepseek-ai/dsh-subagent'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { buildChildArgs, stripVolatileFlags, type AgentEngineSetting, type ModelSelect } from './engine.js'
import { classifyFailure, isAuthFailure, type FailureKind } from './failure-class.js'
import { commandKind, effortKindFor, effortLevelsFor, resolveEffectiveBackendDefault, validateBackendDefaultEffort, type BackendDefault } from './settings-rules.js'
import { TurnLog, type LogEntry, type LogEntryInput } from './turn-log.js'
import type { PermissionRequestResolver } from './permission-request.js'
import { backendCandidateConfigHash, type DispatchRoute } from './backend-readiness.js'
import { Roster, entryTeam, toRosterTable, type RosterBinding, type RosterEntry, type RosterStore, type RosterTable } from './roster.js'
import { projectChatTeamView, type LatestTurnSummary } from './team-view.js'
import { DEFAULT_TEAM_ID, TeamConfigWarnDeduper, normalizeInstanceName, readWorkspaceTeams, seedingWithTeam, TEAM_CONFIG_FILE, type NamedTeamConfig, type RoleBlueprint, type Template, type WorkspaceTeamsRead } from './team-config.js'
import { WorkflowLog, type WorkflowRunRecord, type WorkflowStepSummary } from './workflow-log.js'
import { GroupSteerStateStore, type PostSteerReason, type PostSteerStatus } from './group-steer-states.js'
import type { WorkflowObserver, WorkflowResult } from './workflow-engine.js'
import type { MemberOutcome } from './workflow-record.js'

/** Input for creating a persistent D100 workbench Bot. */
export interface CreateBotInput {
  readonly name: string
  readonly purpose?: string
  readonly backend?: string
  readonly variant?: string
  readonly model?: string
  readonly effort?: string
  readonly defaultCwd?: string
  readonly avatar?: string
}

/** Patch input for updating a persistent D100 workbench Bot. */
export interface UpdateBotInput {
  readonly name?: string
  readonly purpose?: string
  readonly backend?: string | null
  readonly variant?: string | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly defaultCwd?: string | null
  readonly avatar?: string | null
  readonly memory?: string
}

/** Input for creating a D100 workbench Group. */
export interface CreateGroupInput {
  readonly name: string
  readonly defaultCwd?: string
  readonly hostChatId?: string
  readonly members?: readonly GroupMember[]
}

/** Patch input for updating a D100 workbench Group. */
export interface UpdateGroupInput {
  readonly name?: string
  readonly defaultCwd?: string | null
  readonly hostChatId?: string
  /** Group-level default handoff approval mode (`'manual'` whitelist vs `'auto'` blacklist auto-all, D199; owner-editable only). */
  readonly handoffDefaultMode?: GroupHandoffDefaultMode
  /** Group-level consecutive automatic handoff hop budget (`0` = unlimited, or `1–20`; D186 / D199; owner-editable only). */
  readonly maxAutoHops?: number
  /** Ordered-pair handoff approval policies (`fromBotId -> toBotId`, D132 / D174; owner-editable only). */
  readonly handoffPolicies?: readonly GroupHandoffPolicy[]
  /** Human-authored group agreements / pinned decisions (<= 2 KiB UTF-8, null/empty clears, D189; owner-editable only). */
  readonly groupRules?: string | null
}

/** Structured D31-safe reason why an unmentioned post could not route to the group's Main Bot (D100 A2). */
export type GroupHostUnavailableReason =
  | 'missing'
  | 'deleted'
  | 'removed'
  | 'busy'
  | 'backend-missing'
  | 'backend-login'
  | 'backend-timeout'
  | 'backend-unready'

/** Thrown when a Bot would get a second session in one group (D101-F: one dedicated session per Bot per group). */
export class GroupBotDuplicateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GroupBotDuplicateError'
  }
}

/** Thrown when an unmentioned group post cannot be delivered to the group's Main Bot (never queued or downgraded). */
export class GroupHostUnavailableError extends Error {
  readonly reason: GroupHostUnavailableReason
  readonly hostName?: string
  constructor(reason: GroupHostUnavailableReason, hostName?: string) {
    super(`acp-resume: group main bot unavailable (${reason})`)
    this.name = 'GroupHostUnavailableError'
    this.reason = reason
    if (hostName !== undefined) this.hostName = hostName
  }
}

/** Thrown when a Group Room post starts with an unrecognized `@mention` typo (D100 Round-3). */
export class GroupUnknownMentionError extends Error {
  readonly mention: string
  constructor(mention: string) {
    super(`acp-resume: unknown group member mention "@${mention}"`)
    this.name = 'GroupUnknownMentionError'
    this.mention = mention
  }
}

/** Thrown when a Group Room post uses raw `@name` while >=2 members share that name without autocomplete disambiguation (D106). */
export class GroupAmbiguousMentionError extends Error {
  readonly mention: string
  readonly count: number
  constructor(mention: string, count: number) {
    super(`acp-resume: ambiguous group member mention "@${mention}" (${count} members share this name)`)
    this.name = 'GroupAmbiguousMentionError'
    this.mention = mention
    this.count = count
  }
}

/** Maximum number of explicit deferred queued messages buffered per chatId in memory (D168). */
export const QUEUED_SEND_MAX_PER_CHAT = 3

/** Default wait for a human panel mid-turn steer before it is treated as unsupported and queued (D173). */
export const STEER_TIMEOUT_MS = 5_000

/**
 * Default silence window (ms) after the latest live `session/update` before an in-flight turn is projected
 * as `stuck: true` in `listChats()` (2.3.2). Set to 8 minutes to avoid false positives during long `agy`
 * thinking/command steps while still surfacing genuinely hung child turns; never auto-kills.
 */
export const DEFAULT_STUCK_TURN_MS = 8 * 60_000

/** Reason a send degraded from immediate execution to explicit deferred queue (D168 / 2.3.2 / D207). */
export type QueuedSendReason = 'attachment-steer-unsupported' | 'steer-unsupported' | 'handoff-target-busy' | 'turn-ended'

/** Reason a chat's queued messages were dropped / circuit-broken instead of auto-dispatched (D168). */
export type QueuedDropReason = 'turn-error' | 'turn-aborted' | 'member-removed' | 'group-deleted'

/** Public read-only projection of one queued send waiting for the active turn to settle (D168 / 2.3.2). */
export interface QueuedSendSummary {
  readonly id: string
  readonly chatId: string
  readonly targetName: string
  readonly groupId?: string
  readonly text: string
  readonly images?: readonly GroupPostImage[]
  readonly files?: readonly GroupPostFile[]
  readonly queuedAt: number
  readonly reason: QueuedSendReason
  /** True when queued from Focus Direct view (so dispatch writes `direct: true` and Focus Direct displays it). */
  readonly viaFocus?: true
  /** The already-written group post this item re-delivers after its steer failed; dispatch writes no second post (D173). */
  readonly fromPostSeq?: number
  /** Policy-approved handoff waiting for busy target Bot to settle before delivery & task transfer (2.3.2). */
  readonly fromHandoffId?: string
}

/** In-memory circuit-breaker notice recorded when queued items are dropped due to error/stop/removal (D168). */
export interface QueuedDropNotice {
  readonly id: string
  readonly chatId: string
  readonly targetName: string
  readonly groupId?: string
  readonly reason: QueuedDropReason
  readonly at: number
  readonly items: readonly QueuedSendSummary[]
}

/** Thrown when a human panel send attempts to queue past {@link QUEUED_SEND_MAX_PER_CHAT} for a single chat (D168). */
export class QueuedSendLimitError extends Error {
  readonly chatId: string
  readonly max: number
  readonly memberName?: string
  constructor(chatId: string, max: number = QUEUED_SEND_MAX_PER_CHAT, memberName?: string) {
    super(`acp-resume: queued send limit (${max}) reached for ${memberName ?? chatId}`)
    this.name = 'QueuedSendLimitError'
    this.chatId = chatId
    this.max = max
    if (memberName !== undefined) this.memberName = memberName
  }
}

/** Thrown when a Group Room post's expected `revision` is stale after membership or Main Bot changed (D100 Round-3). */
export class GroupRevisionMismatchError extends Error {
  readonly expectedRevision: number
  readonly currentRevision: number
  constructor(expectedRevision: number, currentRevision: number) {
    super(`acp-resume: group revision mismatch (expected ${expectedRevision}, current ${currentRevision})`)
    this.name = 'GroupRevisionMismatchError'
    this.expectedRevision = expectedRevision
    this.currentRevision = currentRevision
  }
}

/** Reason an ACP chat cannot be promoted in place to a persistent Bot (D178). */
export type PromoteChatErrorReason = 'unknown-chat' | 'already-bot' | 'workflow-running' | 'invalid-input'

/** Structured error thrown by {@link AcpSessionPool.promoteChatToBot} (D178). */
export class PromoteChatError extends Error {
  readonly reason: PromoteChatErrorReason
  constructor(reason: PromoteChatErrorReason, message: string) {
    super(`acp-resume: ${message}`)
    this.name = 'PromoteChatError'
    this.reason = reason
  }
}

/** Input for {@link AcpSessionPool.promoteChatToBot} (D178). */
export interface PromoteChatToBotInput {
  readonly name: string
  readonly purpose?: string
  readonly avatar?: string
}

/** Result of {@link AcpSessionPool.promoteChatToBot} (D178). */
export interface PromoteChatToBotResult {
  readonly bot: BotProfile
  readonly chat: PooledChatInfo
  /** Workspace role name unbound from the owner's roster on promotion, if any. */
  readonly unboundRole?: string
}

/** Reason a human-approved Group Room handoff cannot proceed (D104 / D116). */
export type GroupHandoffErrorReason =
  | 'invalid-group'
  | 'invalid-target'
  | 'self-handoff'
  | 'source-not-found'
  | 'task-not-actionable'
  | 'target-busy'
  | 'backend-unavailable'
  | 'risk-flagged'

/** Structured error thrown by {@link AcpSessionPool.approveGroupHandoff} (D104 / D116). */
export class GroupHandoffError extends Error {
  readonly reason: GroupHandoffErrorReason
  readonly targetName?: string
  readonly detail?: string
  constructor(reason: GroupHandoffErrorReason, message: string, targetName?: string, detail?: string) {
    super(`acp-resume: ${message}`)
    this.name = 'GroupHandoffError'
    this.reason = reason
    if (targetName !== undefined) this.targetName = targetName
    if (detail !== undefined) this.detail = detail
  }
}

/** Input for {@link AcpSessionPool.approveGroupHandoff} (D104 / D116). */
export interface ApproveGroupHandoffInput {
  readonly groupId: string
  readonly targetChatId: string
  /** Authoritative D116 handoff entity id when approving an existing pending handoff. */
  readonly handoffId?: string
  readonly sourceReplySeq?: number
  readonly taskId?: string
  /** Explicit human manual override allowing `bot-declined` or `expired` handoffs to be approved (D120; `ignored` stays permanent). */
  readonly manualOverride?: boolean
  /** Explicit human fallback on a handoff whose linked task is already `done`: strip `taskId` and wake target in `assist` mode without mutating the task (D146 Scenario 2). */
  readonly assistOnly?: boolean
  /** Approval actor: `'user'` (default) or `'policy'` (host-only D174 auto-when-viewing policy gate). */
  readonly approvedBy?: 'user' | 'policy'
  /** Matching policy id when `approvedBy === 'policy'` (D174). */
  readonly policyId?: string
  /** Policy hop limit active when `approvedBy === 'policy'` (D174). */
  readonly maxAutoHops?: number
  /** Internal: delivering a policy-approved handoff previously queued on `target-busy` (2.3.2). */
  readonly fromQueuedHandoff?: true
  readonly backendStatus?: BackendStatusSnapshot
  readonly signal?: AbortSignal
}

/** Result of {@link AcpSessionPool.approveGroupHandoff} (D104 / D116 / D134). */
export interface ApproveGroupHandoffResult {
  readonly post?: GroupSystemNotice | GroupUserPost
  readonly handoff?: ProjectedGroupHandoff
  readonly alreadyApproved: boolean
  /** True when the handoff was already in a non-pending terminal state -> strict idempotent no-op, zero wake (D116). */
  readonly noOp?: boolean
  readonly wake?: Promise<void>
}

/** Input for {@link AcpSessionPool.wakeGroupTaskMember} (D149 Scheme A: human-initiated Kanban task wake/reassign). */
export interface WakeGroupTaskMemberInput {
  readonly groupId: string
  readonly taskId: string
  readonly targetChatId: string
  readonly backendStatus?: BackendStatusSnapshot
  readonly signal?: AbortSignal
}

/** Result of {@link AcpSessionPool.wakeGroupTaskMember} (D149 Scheme A). */
export interface WakeGroupTaskMemberResult {
  readonly post: GroupUserPost
  readonly task: GroupTaskRecord
  readonly previousAssigneeChatId?: string
  readonly previousAssigneeName?: string
  readonly wakes: readonly Promise<void>[]
}

/** Per-backend consumption & identity summary for one group's D148 quota view. */
export interface GroupQuotaBackendEntry {
  readonly backend: string
  readonly label: string
  readonly kind: 'codex' | 'kiro' | 'lingee' | 'agy' | 'custom'
  readonly protocol: 'acp' | 'codex'
  readonly memberNames: readonly string[]
  readonly spent: {
    readonly turns: number
    readonly tokens?: number
    readonly credits?: number
  }
}

/** Per-member sendability projection for right-rail decision center & busy/unavailable honesty (D116). */
export interface GroupMemberAvailability {
  readonly busy: boolean
  readonly unavailableReason?: string
}

/** Result of posting a human message into a D100 Group Room (D168 adds explicit deferred queue fields). */
export interface GroupPostResult {
  /** Persisted user post; `undefined` when ALL targets degraded to explicit deferred queue (actual post written on dispatch, D168). */
  readonly post?: GroupUserPost
  readonly wokenChatIds: readonly string[]
  readonly steeredChatIds: readonly string[]
  /** Chat ids whose delivery degraded from unsupported steer to explicit deferred queue (D168). */
  readonly queuedChatIds: readonly string[]
  /** Public queue item summaries created by this call (D168). */
  readonly queued: readonly QueuedSendSummary[]
  readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[]
  /** Settling promises for each woken/steered bot turn. */
  readonly wakes: readonly Promise<void>[]
}

/** Result of retrying a single failed Bot reply in a D100 Group Room without re-parsing `@` or duplicating the user post. */
export interface GroupRetryResult {
  readonly retriedChatId: string
  readonly inReplyToSeq: number
  readonly wake: Promise<void>
}

/** Normalize a Bot display name for duplicate checks (Unicode NFKC + trim + lowercase, D100). */
export function normalizeBotNameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
}

/** A workflow running in this pool instance (D29), as the panel sees it; memory only. */
export interface RunningWorkflow {
  readonly runId: string
  readonly template: string
  readonly startedAt: number
  readonly jobId?: string
  /** The step whose sends are going out; absent before the first step starts. */
  readonly currentStep?: string
  readonly steps: readonly WorkflowStepSummary[]
}

/** One session's workflows for the panel: running (memory) and the newest finished ones (file). */
export interface SessionWorkflows {
  readonly running: readonly RunningWorkflow[]
  readonly recent: readonly WorkflowRunRecord[]
}

/** The pool's handle on one tracked run: its id, the observer to pass the engine, and how to close it. */
export interface WorkflowTracker {
  readonly runId: string
  readonly observer: WorkflowObserver
  /** Record the run's end (file) and drop it from the running set. Idempotent. */
  finish(result: WorkflowResult): void
}

interface TrackedRun {
  runId: string
  template: string
  startedAt: number
  jobId: string | undefined
  currentStep: string | undefined
  steps: { id: string; members: { role: string; chatId?: string; outcome?: MemberOutcome }[] }[]
}

function summarize(run: TrackedRun): WorkflowStepSummary[] {
  return run.steps.map(step => ({ id: step.id, members: step.members.map(m => ({ ...m })) }))
}

/** One pooled chat as reportable state (registry projection + liveness). */
export interface PooledChatInfo {
  readonly chatId: string
  readonly remoteSessionId: string
  readonly cwd: string
  /** Caller-chosen display label, when one was given at start. */
  readonly label?: string
  /** Agent-reported session title (memory-only, D58 Step 4), else first completed turn's message (trimmed, 40 chars); absent until one exists. */
  readonly title?: string
  /** Completed turns so far; absent until the first one (registries written before turn counting omit it). */
  readonly turnCount?: number
  /** A live process is attached (false once idle-released or after a restart). */
  readonly active: boolean
  readonly lastActive: number
  /** Epoch ms when this chat's live process was last released (absent while live or never released; 1.9.4 dynamic connecting copy). */
  readonly releasedAt?: number
  /** Session id of the DSH chat that opened this chat (D20); absent for chats started before attribution, or without a calling session. */
  readonly ownerSessionId?: string
  /** Backend that owns this chat, as a name `start` accepts back; old records read as `default`. */
  readonly backend: string
  /** Display name for UI: the default backend shows its command basename (e.g. `kiro-cli`), named backends their name. Never pass it back to `start`. */
  readonly backendDisplay: string
  /** Number of configured backends, for optional panel badges. */
  readonly backendCount: number
  /** Live backend-reported setting, omitted once the process is released. */
  readonly currentModel?: string
  readonly currentEffort?: string
  /** ACP slash commands reported by the live backend (2.1.7 协议层先行；后端报了再接 UI). */
  readonly availableCommands?: readonly import('./connection.js').AcpAvailableCommand[]
  /** Lets the panel discard an open selector when the live connection changes. */
  readonly connectionId?: string
  /** Current prompt state, kept only in pool memory and omitted after settlement (D15). */
  readonly inFlight?: InFlightTurn
  /** What the newest turn-log entry asks the user to notice; absent when it settled normally or the log is empty. */
  readonly attention?: ChatAttention
  /** The newest turn-log entry is a turn that settled `completed` on its saved session; absent otherwise. */
  readonly lastCompleted?: true
  /** Bound role name in this chat's ownerSessionId roster (D27 / D47); memory-only projection, never written to the session row. */
  readonly role?: string
  /** Bound team id in this chat's ownerSessionId roster (D57); memory-only projection, never written to the session row. */
  readonly team?: string
  /** Bound instance name in this chat's ownerSessionId roster (D90); memory-only projection, never written to the session row. */
  readonly instance?: string
  /** Latest settled turn summary from the cached turn log (D47); memory-only projection, zero extra disk IO. */
  readonly latestTurn?: LatestTurnSummary
  /**
   * Set only on the result of the `start` that created the chat, when the
   * configured default's executable was not found and this chat was routed to
   * another backend (D31): the fixed notice to show. Never persisted.
   */
  readonly fallbackNotice?: string
  /** Known mid-turn steer capability derived from connection config / memory cache, never persisted (D51). */
  readonly steer: SteerSupport
  /** True ONLY when the backend's steer transport supports content blocks (`prompt-handoff`, e.g. agy >= 1.5.0); memory-only (D157). */
  readonly steerWithAttachments?: true
  /** Present only when the backend declared `session/delete` (D54); absent means the menu item stays hidden. */
  readonly remoteDelete?: 'supported'
  /** Opened directly by the user from the right sidebar without main-model dispatch (D89); persisted in the registry entry since D93. */
  readonly direct?: true
  /** Companion direct chat could not attach the on-demand main-session MCP tool on this backend (D99); memory-only projection. */
  readonly mainContextUnavailable?: true
  /** Persistent Bot identity owning this standalone workbench chat (D100); optional additive registry field. */
  readonly botId?: string
  /** Workbench group id this ownerless chat currently belongs to (D100); memory-only projection from `registry.groups`. */
  readonly groupId?: string
  /** Workbench group display name this ownerless chat currently belongs to (D101-F); memory-only projection from `registry.groups`. */
  readonly groupName?: string
  /** Workbench group member cannot mount read-only peer MCP tools on this backend (rejected/silent-ignore MCP); memory-only projection. */
  readonly groupContextUnavailable?: true
  /** Latest reported context usage for this chat (live or most recent settled turn); memory-only projection (D105). */
  readonly latestUsage?: TurnUsage
  /** Epoch ms when the current remote session was created or last rebuilt (D117 Phase 3a). */
  readonly sessionStartedAt?: number
  /** Epoch ms of the most recent observed context compaction for this chat; memory-only projection (D117 Phase 3a). */
  readonly lastCompactedAt?: number
  /** Active launch variant id on this chat's Bot/backend, when configured or preset (D119). */
  readonly variant?: string
  /** Active launch variant display label, when configured or preset (D119). */
  readonly variantLabel?: string
  /** Conservatively merged effective capabilities (handshake + variant; unreported fields omitted, D119). */
  readonly effectiveCapabilities?: BackendVariantCapabilities
  /** Explicit deferred human sends waiting for this chat's in-flight turn to settle normally; memory-only (D168). */
  readonly queuedSends?: readonly QueuedSendSummary[]
  /** Most recent circuit-breaker notice when queued sends were dropped on turn error/stop; memory-only (D168). */
  readonly queuedDrop?: QueuedDropNotice
}

/** Mid-turn steer availability reported by list tools (D51). */
export type SteerSupport = 'supported' | 'unsupported' | 'unknown'

/**
 * Panel attention derived from the chat's newest turn-log entry: `error` for a
 * turn that settled `error` or a send that failed to reconnect, `warning` for a
 * turn answered by a fresh session (or a fresh-session event awaiting its turn).
 */
export type ChatAttention = 'error' | 'warning'

/** Attention of the newest log entry, if any (see {@link ChatAttention}). */
export function attentionOf(entry: LogEntry | undefined): ChatAttention | undefined {
  if (entry === undefined || entry.kind === 'user-post') return undefined
  if (entry.kind === 'turn') {
    if (entry.stopReason === 'error') {
      return entry.failureKind === 'quota' || entry.failureKind === 'upstream-unavailable' ? 'warning' : 'error'
    }
    return entry.freshSession ? 'warning' : undefined
  }
  return entry.event === 'reconnect-failed' ? 'error' : 'warning'
}

/** Reason the current send replaced its saved remote session. */
export type FreshSessionReason = 'load-rejected' | 'repeated-errors'

/** Number of consecutive settled `error` turns before the next send starts a fresh remote session (D6). */
export const CONSECUTIVE_ERROR_FRESH_SESSION_THRESHOLD = 3
/** Grace window (ms) after opening a companion chat before an uninitialized MCP shim is reported unavailable (D99: prevents false positives on async-init CLIs like kiro-cli). */
export const MAIN_CONTEXT_INIT_GRACE_MS = 5_000
/** Stable identity of the legacy top-level backend (D24). */
export const DEFAULT_BACKEND = 'default'

/** Return the model-facing notice for a fresh-session fallback. */
export function freshSessionNotice(reason: FreshSessionReason): string {
  return reason === 'load-rejected'
    ? '[remote session lost, started fresh — prior context is gone; restate what matters and re-ask]'
    : '[remote session failed repeatedly, started fresh — prior context is gone; restate what matters and re-ask]'
}

/**
 * Default maximum total wall-clock window (2 hours) that out-of-turn `session/update`
 * activity may extend an idle process before forced release (1.9.4 P0).
 * Chosen over an update-count cap because a legitimate background build/test + SSE summary
 * easily emits 130+ steps and hundreds of text chunks inside 10 minutes.
 */
export const DEFAULT_MAX_OUT_OF_TURN_EXTEND_MS = 2 * 60 * 60 * 1000
/** Default quiet debounce (ms) before flushing buffered out-of-turn background text to the group room. */
export const DEFAULT_OUT_OF_TURN_FLUSH_MS = 1_200
/** Default settle grace (ms) before closing a remaining group member queued for MCP refresh (1.9.4 P0 Rev 3). */
export const DEFAULT_DIRTY_MCP_SETTLE_GRACE_MS = 200

/** Terminal result of one pooled send. */
export interface PoolSendResult {
  readonly chatId: string
  readonly remoteSessionId: string
  /** The turn's assistant text. */
  readonly output: string
  readonly stopReason: string
  /** True when the saved remote session was replaced and a FRESH one answered instead. */
  readonly freshSession: boolean
  /** Why `freshSession` is true; absent when this turn stayed on its saved session. */
  readonly freshSessionReason: FreshSessionReason | undefined
  readonly diagnostic: string | undefined
  /** Host-classified failure reason when `stopReason === 'error'` (D50); absent otherwise. */
  readonly failureKind?: FailureKind
  /** Files actually modified by write/edit tool calls in this turn (D105); absent when none. */
  readonly changedFiles?: readonly TurnChangedFile[]
  /** Number of tool calls executed in this turn (D117 Phase 3a). */
  readonly toolCallCount?: number
  /** Last non-empty text block when the turn interleaved multiple text blocks (D131). */
  readonly finalText?: string
  /** Final context usage reported in this turn (D117 Phase 3a). */
  readonly usage?: TurnUsage
  /** True when backend auto-compaction was observed during or before this turn settled (D117 Phase 3a). */
  readonly compacted?: true
}

/**
 * Result of {@link AcpSessionPool.stopTurn} (D59): `stopped: true` when a turn (or the
 * reconnect window of an accepted send) was in flight and has been stopped; `stopped: false`
 * when there was nothing to stop.
 */
export type PoolStopResult = { readonly stopped: true; readonly stopReason: 'aborted' } | { readonly stopped: false }

/** Thrown when a Group Room post carrying images attempts to steer an in-flight member (1.9.4). */
export class GroupImageSteerUnsupportedError extends Error {
  constructor(readonly chatId: string, readonly memberName?: string, readonly backendDisplay?: string) {
    super(`acp-resume: posts with images cannot steer in-flight member ${memberName ?? chatId}`)
    this.name = 'GroupImageSteerUnsupportedError'
  }
}

/** Thrown when a Group Room or direct post carrying images targets a backend whose capabilities disallow image blocks (D113 A10 / D119). */
export class GroupImageUnsupportedBackendError extends Error {
  constructor(readonly chatId: string, readonly backend: string, readonly memberName?: string) {
    super(`acp-resume: ${memberName ?? chatId} (${backend}) 暂不支持发送图片，请改用文字或选择支持图片的后端`)
    this.name = 'GroupImageUnsupportedBackendError'
  }
}

/** Thrown when a Group Room post carrying non-image files tries to steer an in-flight member (D123 Decision #3 / D157). */
export class GroupFileSteerUnsupportedError extends Error {
  constructor(readonly chatId: string, readonly memberName?: string, readonly backendDisplay?: string) {
    super(`acp-resume: posts with file attachments cannot steer in-flight member ${memberName ?? chatId}`)
    this.name = 'GroupFileSteerUnsupportedError'
  }
}

/** Thrown when a human `ask_user` reply or dismissal fails validation or targets a non-pending ask (D151). */
export class GroupUserAskError extends Error {
  constructor(
    readonly reason: 'not-found' | 'not-pending' | 'empty-reply' | 'not-member' | 'target-busy',
    message: string,
  ) {
    super(message)
    this.name = 'GroupUserAskError'
  }
}

/** Thrown when a post carrying non-image files targets a backend that reports `promptCapabilities.embeddedContext: false` or lacks resource support (D123 Decision #3). */
export class GroupFileUnsupportedBackendError extends Error {
  constructor(readonly chatId: string, readonly backend: string, readonly memberName?: string) {
    super(`acp-resume: ${memberName ?? chatId} (${backend}) 暂不支持发送本地文件附件（后端未启用 embeddedContext）`)
    this.name = 'GroupFileUnsupportedBackendError'
  }
}

/** Faster stdin-EOF grace for confirmed-idle silent process refreshes triggered by group membership changes (D113 B4). */
const FAST_IDLE_MCP_REFRESH_EOF_GRACE_MS = 600

/** Optional observers of one {@link AcpSessionPool.send}; a throwing observer is contained. */
export interface PoolSendHooks {
  /** Called once, before the message is sent, when a role was just provisioned on a fallback backend (D31); receives the fixed notice. */
  readonly onBackendFallback?: (notice: string) => void
  /** Called once, before the prompt is sent, when a FRESH remote session replaces the saved one. */
  readonly onFreshSession?: (reason: FreshSessionReason) => void
  /** Called once right after the connection is open/reconnected and `inFlight` is registered, before `prompt()` begins (D139). */
  readonly onTurnStarted?: () => void
  /** Each assistant text chunk of this turn, in arrival order; their concatenation is `output`. */
  readonly onText?: (text: string) => void
  /** Resolves this turn's ACP permission request under `permission: ask`; absent fails closed. */
  readonly permissionResolver?: PermissionRequestResolver
  /** Optional protocol-native ACP `ContentBlock::Resource` blocks sent ahead of the clean user text block (D100 A4). */
  readonly contextResources?: readonly AcpContentBlock[]
  /** Optional protocol-native ACP `ContentBlock::Image` blocks attached after the user text block (1.9.4). */
  readonly imageBlocks?: readonly AcpContentBlock[]
  /** Persisted image metadata attached by the user to this turn (D123 B1: stored on TurnLog for standalone direct chats). */
  readonly images?: readonly GroupPostImage[]
  /** Optional protocol-native ACP `ContentBlock::Resource` blocks for user-attached local files (D123 Decision #3). */
  readonly fileBlocks?: readonly AcpContentBlock[]
  /**
   * When true, `send()` defers invoking `drainNextQueuedSend` until the caller explicitly calls
   * `flushDeferredQueueDrain(chatId)` after persisting the group reply and running handoff policy
   * evaluation (D183 M2). Prevents the next queued turn from clearing proposals before the prior turn settles.
   */
  readonly deferQueueDrain?: true
  /** Persisted file attachment metadata attached by the user to this turn (D123 Decision #3). */
  readonly files?: readonly GroupPostFile[]
  /** Group Room id that initiated this turn (D101-A volatile projection; absent for 1:1 standalone sends). */
  readonly groupId?: string
  /** Group Room user post `seq` this turn is replying to (1.9.4 volatile projection for post-grouped ordering). */
  readonly inReplyToSeq?: number
  /** Peer author name when this turn was triggered by human-approved handoff (1.9.4 volatile projection). */
  readonly handoffFromName?: string
  /** Root post `seq` of the peer reply that proposed this handoff (1.9.4 volatile projection). */
  readonly handoffRootPostSeq?: number
  /** Standalone `user-post` turn-log `seq` persisted at direct-send time (D135 D). */
  readonly userPostSeq?: number
}

/** Pool construction inputs: the spawn base plus durability knobs. */
export interface BackendSpec {
  readonly name: string
  readonly description: string
  readonly specBase: Omit<AcpSessionSpec, 'cwd'>
  /** Wire protocol of the child (D25). Absent means `acp`. */
  readonly protocol?: 'acp' | 'codex'
  /** Synthesized from installed CLI discovery, rather than authored by the user. */
  readonly automatic?: true
  /** Static launch metadata needed to overlay live `backendDefaults` without remounting (D48). */
  readonly rawArgs?: readonly string[]
  readonly agentEngine?: AgentEngineSetting
  readonly modelSelect?: ModelSelect
  readonly staticModel?: string
  readonly staticEffort?: string
  /** Optional launch variants declared on this backend (D119). */
  readonly variants?: readonly BackendVariantSpec[]
  /** Version-gated steer transport resolver (D51: e.g. agy >= 1.5.0 -> `'prompt-handoff'`). */
  readonly steerModeFor?: (version: string | undefined) => AcpSteerMode | undefined
  /** Codex thread parameters; model may be resolved by the readiness probe. */
  readonly codex?: {
    readonly model?: string
    readonly sandbox?: string
    readonly approvalPolicy?: string
    readonly effort?: string
  }
}

export interface PoolOptions {
  /** Everything except `cwd` of the default backend's per-run spawn spec. */
  readonly specBase: Omit<AcpSessionSpec, 'cwd'>
  /** Named backends in addition to the default backend (D24). */
  readonly backends?: ReadonlyMap<string, BackendSpec>
  /** Registry file path; created (with parent dirs) on first change. */
  readonly registryPath: string
  /** Idle window (ms) after a settled turn before the process is released; positive, ≤ `MAX_TIMER_DELAY_MS`. */
  readonly idleTimeoutMs: number
  /** Live per-backend default model/effort overrides, read on each new session and reconnect (D48). */
  readonly backendDefaults?: () => Readonly<Record<string, BackendDefault>>
  /** Non-fatal pool conditions (e.g. a corrupt registry file set aside). */
  readonly onWarn?: (message: string) => void
  /** In-process Host loopback MCP bridge for D99 companion direct chats; absent disables companion MCP mounting. */
  readonly mainContextBridge?: MainContextBridge
  /** Override async MCP `initialize` grace window (ms) before reporting `mainContextUnavailable` (default {@link MAIN_CONTEXT_INIT_GRACE_MS}). */
  readonly mainContextInitGraceMs?: number
  /** Cap total wall-clock duration (ms) out-of-turn updates may extend idle eviction (default 2 hours, 1.9.4 P0). */
  readonly maxOutOfTurnExtendMs?: number
  /** Debounce window (ms) before flushing out-of-turn background text into the group room (default 1200ms, 1.9.4 P0). */
  readonly outOfTurnFlushMs?: number
  /** Grace window (ms) after turn settle before closing a remaining group member queued for MCP refresh (default 200ms, 1.9.4 P0 Rev 3). */
  readonly dirtyMcpSettleGraceMs?: number
  /** Best-effort handshake-only diagnostic timeout (ms) when a Lingee cloud/edge Bot fails to start (default 3000ms, D139). */
  readonly cloudDiagTimeoutMs?: number
  /** How long a human panel mid-turn steer may wait for the backend before it counts as unsupported (default {@link STEER_TIMEOUT_MS}, D173). */
  readonly steerTimeoutMs?: number
  /** Silence window (ms) after the last turn activity before `listChats()` flags `inFlight.stuck = true` (default {@link DEFAULT_STUCK_TURN_MS}, 2.3.2; `<= 0` disables). */
  readonly stuckTurnMs?: number
  /** Optional read-only backend readiness snapshot provider for Main Bot availability checks (D100 A2). */
  readonly backendStatus?: () => BackendStatusSnapshot
  /** Host admission for new chats, independent of existing chats' saved bindings. */
  readonly dispatch?: {
    select(backend?: string, signal?: AbortSignal, options?: { readonly explicitModel?: string }): string | Promise<string>
    /** Like `select`, plus whether the configured default was replaced because its executable was not found. */
    route?(backend?: string, signal?: AbortSignal, options?: { readonly explicitModel?: string }): DispatchRoute | Promise<DispatchRoute>
    executable?(backend: string): string | undefined
    model?(backend: string): string | undefined
    /** CLI version observed by startup detection, when available (D51). */
    version?(backend: string): string | undefined
    failure?(backend: string, reason: 'login-required'): void
    /** Where a new chat that names no backend goes right now, without starting anything (D95). */
    newChatDefault?(): string | undefined
  }
}

interface RegistryEntry {
  chatId: string
  remoteSessionId: string
  cwd: string
  /** Optional; registries written before labels existed omit it. */
  label?: string
  /** Optional; set once by the first completed turn with non-empty message text. */
  title?: string
  /** Optional; completed turns only. Older registries omit it and count from 0. */
  turnCount?: number
  /** Optional (D20); the DSH session that opened the chat. Older registries omit it. */
  ownerSessionId?: string
  /** Missing only in version-1 records, which route to the default backend. */
  backend?: string
  /**
   * Optional (D93): the user opened this chat directly from the right sidebar (D89).
   * Persisted so sidebar sends keep the no-owner-notification default across restarts
   * and pool reloads; older registries omit it and mean a dispatched chat.
   */
  direct?: true
  /** Optional (D100): persistent Bot profile id owning this standalone workbench chat; omitted when absent. */
  botId?: string
  command: string
  args: readonly string[]
  lastActive: number
  /** Optional (D117 Phase 3a): epoch ms when the current remote session was opened/rebuilt. */
  sessionStartedAt?: number
}

/** Optional inputs for {@link AcpSessionPool.start}. */
export interface PoolStartOptions {
  /** Display label persisted with the chat (trimmed; empty means none). */
  readonly label?: string
  /** The DSH session opening the chat, recorded for panel attribution (D20); empty/undefined means none. */
  readonly ownerSessionId?: string
  /** Backend selected at chat creation; omitted means the default backend. */
  readonly backend?: string
  /**
   * Use this id for the new chat instead of generating one (D63): a background
   * role send names the chat its dispatch card points to before provisioning
   * starts. Must look like `chat-<id>` and be unknown to the pool.
   */
  readonly chatId?: string
  /** Record the chat as opened directly from the sidebar (D89/D93), in the same registry write that creates it. */
  readonly direct?: true
  /** Bind this new ownerless standalone chat to a persistent Bot profile (D100). */
  readonly botId?: string
}

/** One prompt currently running on a pooled chat; a volatile panel projection, not a turn-log record. */
export interface InFlightTurn {
  readonly chatId: string
  readonly message: string
  readonly startedAt: number
  /** Present ONLY when this turn belongs to a Group Room (started or steered from that room, D101-A). */
  readonly groupId?: string
  /** Group Room post `seq` this running turn belongs to (1.9.4 volatile projection). */
  readonly inReplyToSeq?: number
  /** Source peer display name when woken via human-approved handoff (1.9.4 volatile projection). */
  readonly handoffFromName?: string
  /** Root post `seq` of the handoff's source reply so running & settled cards attach to that block (1.9.4). */
  readonly handoffRootPostSeq?: number
  /** Standalone `user-post` turn-log `seq` already written before prompt launch (D135 D). */
  readonly userPostSeq?: number
  /** Current coarse execution phase derived from the live TurnTimeline (D137 volatile projection). */
  readonly phase?: 'tool' | 'thought' | 'reply'
  /** Epoch ms of the most recent live event on this in-flight turn (D137 volatile projection). */
  readonly lastActivityAt?: number
  /** True when the in-flight turn has produced no live activity for at least `stuckTurnMs` (2.3.2; never auto-kills). */
  readonly stuck?: true
}

/** An open window (`start` or reconnect) and the controller teardown aborts it with. */
interface OpenWindow {
  readonly promise: Promise<unknown>
  readonly controller: AbortController
  /** D210 M2: Group-turn metadata populated while a sleeping member reconnects (`session/load` / `thread/resume`) so relay chains stay `running` instead of flashing. */
  readonly groupId?: string
  readonly startedAt?: number
  readonly inReplyToSeq?: number
}

interface RegistryFile {
  version: 1
  sessions: RegistryEntry[]
  /** D27 role rosters by owner session; absent in registries written before rosters. */
  rosters?: RosterTable
  /** D100 persistent workbench Bots; omitted when empty so pre-D100 registries round-trip byte-identical. */
  bots?: BotProfile[]
  /** D100 persistent workbench Groups; omitted when empty so pre-D100 registries round-trip byte-identical. */
  groups?: GroupRecord[]
}

/** Who addresses a role and where its workspace team file is looked up from (D27). */
export interface RoleCallContext {
  /** The calling DSH session; rosters are per session. */
  readonly ownerSessionId: string
  /** The calling session's working directory: start of the `.agents/acp-team.yml` search. */
  readonly workspaceDir: string
}

/** Per-call options of a role send or start (D63 / D64 / D90). */
export interface RoleSendOptions {
  /** Id for the chat if this call provisions the role (D63); ignored when the role already has one. */
  readonly newChatId?: string
  /** Mark a newly provisioned role chat as a right-sidebar companion direct chat (D89/D93/D99). */
  readonly direct?: true
  /**
   * Absolute working directory for the role's chat if this call provisions it
   * (D64), instead of the blueprint's `cwd`. A role already bound to a chat
   * accepts the same directory (compared after `path.resolve`) and refuses
   * another one: the chat's cwd is fixed and moving it means a new session.
   */
  readonly cwd?: string
  /**
   * Optional instance name (D90) to open or address a separate parallel
   * instance of the same role (e.g. a second working directory). Omitted or
   * empty addresses the role's default instance.
   */
  readonly instance?: string
}

/** A send addressed by role: the pool result plus the role, optional instance, and whether this call provisioned it. */
export type RoleSendResult = PoolSendResult & {
  readonly role: string
  readonly instance?: string
  readonly provisioned: boolean
  /** Set when this call provisioned the role on a fallback backend (D31): the fixed notice. */
  readonly fallbackNotice?: string
}

/** A pooled chat's live state (absent while released). */
interface LiveChat {
  buffer?: LiveBuffer
  /** The in-flight turn's structured state (D58), folded from its events with or without viewers; logged at settlement. */
  timeline?: TurnTimeline
  jobText?: PoolSendHooks['onText']
  receiveText(text: string): void
  receiveEvent(event: TurnEvent): void
  readonly chatId: string
  conn: AcpConnection
  /** Epoch ms when this live connection was attached (D99 async MCP init grace window). */
  readonly openedAt: number
  /** Turns settled on this specific connection instance (for D99/D100 post-reconnect MCP init grace). */
  turnsOnConnection: number
  idleTimer: NodeJS.Timeout | undefined
  busy: boolean
  changing?: boolean
  /** The in-flight turn's promise; a release cancels it and waits (bounded) for it to settle. */
  busyPromise: Promise<unknown> | undefined
  /** The in-flight prompt's volatile panel projection; removed when this turn settles. */
  inFlight: InFlightTurn | undefined
  /** Epoch ms of the most recent in-flight TurnEvent (D137 sorting). */
  inFlightLastActivityAt?: number
  /** Set when a Group Room steers an in-flight 1:1 turn so its settled reply is written back to that room (D101-A). */
  steeredGroupReply?: {
    readonly groupId: string
    readonly inReplyToSeq: number
    readonly authorName: string
    readonly botId?: string
    readonly cwd: string
  }
  /** Bot-level model/effort last applied on this live connection (used to detect `updateBot` changes on next turn, 1.9.3). */
  appliedBotModel?: string
  appliedBotEffort?: string
  /** Callback invoked when a `session/update` arrives outside an active prompt turn (1.9.4 P0). */
  onOutOfTurn?: (event: TurnEvent) => void
  /** Epoch ms when the current out-of-turn activity burst started after turn settlement (1.9.4 P0). */
  outOfTurnWindowStart?: number
  /** Epoch ms of the most recent out-of-turn `session/update` (1.9.4 P0). */
  outOfTurnLastActivityAt?: number
  /** Buffered out-of-turn assistant text waiting to be flushed as a 1-line background-activity notice (1.9.4 P0). */
  outOfTurnTextBuf?: string
  /** Latest out-of-turn tool title observed when no text arrived yet (1.9.4 P0). */
  outOfTurnToolLabel?: string
  /** Debounce timer flushing buffered out-of-turn activity to the group room (1.9.4 P0). */
  outOfTurnFlushTimer?: NodeJS.Timeout
  /** Last known group id for this live process so out-of-turn notices land in the right room (1.9.4 P0). */
  outOfTurnGroupId?: string
  /** True once this live connection hit `maxOutOfTurnExtendMs` and triggered forced release (1.9.4 P0). */
  outOfTurnCapHit?: boolean
  /** Count of debounced out-of-turn background activity bursts flushed since the last turn (1.9.4 P0). */
  outOfTurnNoticeCount?: number
  /** True when the most recent completed turn launched a daemon/background task (D110 B2/B3). */
  hasBackgroundWorkFlag?: boolean
  /** Short grace timer before closing a remaining member queued in `dirtyMcpChats` on turn settle (1.9.4 P0 Rev 3). */
  dirtyMcpCloseTimer?: NodeJS.Timeout
  /** Set once a release started; concurrent closes share it. */
  closing: Promise<void> | undefined
}

/** Shared function: the job observer only; the panel reads the timeline, which the matching event already updated. */
function receiveText(this: LiveChat, text: string): void {
  if (this.inFlight !== undefined && text !== '') {
    this.inFlightLastActivityAt = Date.now()
  }
  try { this.jobText?.(text) } catch { /* A failing job observer cannot starve the panel. */ }
}

/** Shared function: fold the event into the turn's timeline; out-of-turn events reset idle eviction (D46 / 1.9.4 P0). */
function receiveEvent(this: LiveChat, event: TurnEvent): void {
  const timeline = this.timeline
  if (timeline === undefined) {
    try { this.onOutOfTurn?.(event) } catch { /* out-of-turn observer cannot break connection */ }
    return
  }
  if (!timeline.apply(event)) return
  this.inFlightLastActivityAt = Date.now()
  try { this.buffer?.touch() } catch { /* A failing viewer cannot break the turn or the job observer. */ }
}

/** Coarse running phase projected from a live TurnTimeline for cross-group status anchors (D137). */
function inFlightPhaseFromTimeline(timeline: TurnTimeline | undefined): 'tool' | 'thought' | 'reply' | undefined {
  if (timeline === undefined) return undefined
  const blocks = timeline.snapshot().blocks
  if (blocks.length === 0) return undefined
  let latest: (typeof blocks)[number] | undefined
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i]!
    if (b.kind === 'steer') continue
    if (b.kind === 'tool' && (b.status === 'in_progress' || b.status === 'pending')) return 'tool'
    if (latest === undefined) latest = b
  }
  if (latest === undefined) return undefined
  if (latest.kind === 'tool') return 'tool'
  if (latest.kind === 'thought') return 'thought'
  if (latest.kind === 'text' && latest.text.trim() !== '') return 'reply'
  return undefined
}

/** Maximum `title` length, in characters (code points, so a surrogate pair is never split). */
const TITLE_MAX_CHARS = 40

/**
 * The registry entry after a settled turn. Only `completed` turns count and
 * may set the title. An entry written before these fields existed (no
 * `turnCount`, no `title`) is the established case of "no completed turn
 * recorded yet": its first completed turn counts as 1 and writes the title.
 * A non-numeric `turnCount` (hand-edited file) is treated the same way.
 */
function settledEntry(entry: RegistryEntry, stopReason: string, message: string, now: number): RegistryEntry {
  if (stopReason !== 'completed') return { ...entry, lastActive: now }
  const prior = typeof entry.turnCount === 'number' && Number.isFinite(entry.turnCount) ? entry.turnCount : 0
  const next: RegistryEntry = { ...entry, turnCount: prior + 1, lastActive: now }
  if (typeof entry.title !== 'string' || entry.title === '') {
    const title = Array.from(message.trim()).slice(0, TITLE_MAX_CHARS).join('')
    if (title !== '') next.title = title
  }
  return next
}

function emptyRegistry(): RegistryFile {
  return { version: 1, sessions: [] }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function blockText(blocks: readonly { type: string; text?: string }[]): string {
  return blocks.filter(b => b.type === 'text').map(b => b.text).join('')
}

function roleKey(role: string, ownerSessionId: string, team: string = DEFAULT_TEAM_ID, instance?: string): string {
  return `${ownerSessionId}\u0000${team}\u0000${role}\u0000${instance ?? ''}`
}

/** Internal: a refusal the caller chose (capability missing), reported with its own fixed text rather than a transport category. */
class RemoteDeleteRefused extends Error {}

/** Whole-of-life budget for the D54 admin connection: handshake, one list, one delete, teardown (D43 uses 5 s for ACP probes). */
const ADMIN_TIMEOUT_MS = 5_000

const BUSY_TURN_GUIDANCE = 'Retry after the current turn finishes. For a background job, wait_agent can wait for the completion notice or user input if available.'
/** Appended when the caller clearly meant to inject into the running turn rather than start a new one (D51). */
const IN_FLIGHT_STEER_HINT = 'To add an instruction to the running turn now, use the steer tool instead of send.'

function roleInFlight(role: string, forSend = false, instance?: string): Error {
  const who = instance === undefined ? `role ${role}` : `role ${role} (instance ${instance})`
  return new Error(`acp-resume: ${who} is still being set up or already has a prompt in flight. ${BUSY_TURN_GUIDANCE}${forSend ? ` ${IN_FLIGHT_STEER_HINT}` : ''}`)
}

/** Resolve once `promise` settles or `ms` elapses, whichever comes first. Never rejects. */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const elapsed = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.ceil(ms)) })
  try {
    await Promise.race([promise.then(() => undefined, () => undefined), elapsed])
  } finally {
    clearTimeout(timer)
  }
}

/** The caller's signal joined with the pool-owned window controller. */
function windowSignal(controller: AbortController, signal: AbortSignal | undefined): AbortSignal {
  return signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function sameArgs(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function isRegistryFile(value: unknown): value is RegistryFile {
  return typeof value === 'object' && value !== null
    && Reflect.get(value, 'version') === 1
    && Array.isArray(Reflect.get(value, 'sessions'))
}

function sanitizeBotAvatar(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 16) return undefined
  if (/[<>&"'\u0000-\u001f\u007f]/.test(trimmed)) return undefined
  return trimmed
}

function sanitizeBotProfile(raw: unknown): BotProfile | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const id = rec['id']
  const name = rec['name']
  const purpose = rec['purpose']
  const createdAt = rec['createdAt']
  const updatedAt = rec['updatedAt']
  if (typeof id !== 'string' || !SAFE_ENTITY_ID_PATTERN.test(id)) return undefined
  if (typeof name !== 'string' || name.trim() === '') return undefined
  if (typeof purpose !== 'string') return undefined
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return undefined
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return undefined
  const backend = typeof rec['backend'] === 'string' && rec['backend'].trim() !== '' ? rec['backend'] : undefined
  const variant = typeof rec['variant'] === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(rec['variant'].trim()) ? rec['variant'].trim() : undefined
  const model = typeof rec['model'] === 'string' && rec['model'].trim() !== '' ? rec['model'].trim() : undefined
  const effort = typeof rec['effort'] === 'string' && rec['effort'].trim() !== '' ? rec['effort'].trim() : undefined
  const defaultCwd = typeof rec['defaultCwd'] === 'string' && rec['defaultCwd'].trim() !== '' ? rec['defaultCwd'] : undefined
  const avatar = sanitizeBotAvatar(rec['avatar'])
  const forkedFrom = typeof rec['forkedFrom'] === 'string' && SAFE_ENTITY_ID_PATTERN.test(rec['forkedFrom']) ? rec['forkedFrom'] : undefined
  let promotedFrom: BotPromotedFrom | undefined
  const rawPromoted = rec['promotedFrom']
  if (typeof rawPromoted === 'object' && rawPromoted !== null && !Array.isArray(rawPromoted)) {
    const pRec = rawPromoted as Record<string, unknown>
    const pChatId = pRec['chatId']
    const pAt = pRec['at']
    if (typeof pChatId === 'string' && pChatId.trim() !== '' && typeof pAt === 'number' && Number.isFinite(pAt)) {
      const pLabel = typeof pRec['label'] === 'string' && pRec['label'].trim() !== ''
        ? Array.from(pRec['label'].trim()).slice(0, 80).join('')
        : undefined
      promotedFrom = {
        chatId: pChatId.trim(),
        ...(pLabel === undefined ? {} : { label: pLabel }),
        at: pAt,
      }
    }
  }
  return {
    id,
    name,
    purpose,
    ...(backend === undefined ? {} : { backend }),
    ...(variant === undefined ? {} : { variant }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(defaultCwd === undefined ? {} : { defaultCwd }),
    ...(avatar === undefined ? {} : { avatar }),
    ...(forkedFrom === undefined ? {} : { forkedFrom }),
    ...(promotedFrom === undefined ? {} : { promotedFrom }),
    createdAt,
    updatedAt,
  }
}

function sanitizeGroupRecord(raw: unknown): { readonly record?: GroupRecord; readonly droppedMembers: number; readonly migratedLegacyHops?: boolean } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { droppedMembers: 0 }
  const rec = raw as Record<string, unknown>
  const id = rec['id']
  const name = rec['name']
  const rawMembers = rec['members']
  const createdAt = rec['createdAt']
  const updatedAt = rec['updatedAt']
  if (typeof id !== 'string' || !SAFE_ENTITY_ID_PATTERN.test(id)) return { droppedMembers: 0 }
  if (typeof name !== 'string' || name.trim() === '') return { droppedMembers: 0 }
  if (!Array.isArray(rawMembers)) return { droppedMembers: 0 }
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return { droppedMembers: 0 }
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return { droppedMembers: 0 }
  const members: GroupMember[] = []
  const seen = new Set<string>()
  let droppedMembers = 0
  for (const item of rawMembers) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      droppedMembers += 1
      continue
    }
    const m = item as Record<string, unknown>
    const chatId = m['chatId']
    if (typeof chatId !== 'string' || chatId.trim() === '' || seen.has(chatId)) {
      droppedMembers += 1
      continue
    }
    seen.add(chatId)
    const roleHint = typeof m['roleHint'] === 'string' && m['roleHint'].trim() !== '' ? m['roleHint'] : undefined
    const joinedFromChatId = typeof m['joinedFromChatId'] === 'string' && m['joinedFromChatId'].trim() !== '' ? m['joinedFromChatId'] : undefined
    const rawDisp = m['joinDisposition']
    const joinDisposition = rawDisp === 'taken-over' || rawDisp === 'created-fresh' || rawDisp === 'forked' ? rawDisp : undefined
    const rawSkip = m['joinSkipReason']
    const joinSkipReason = rawSkip === 'forked-from-group' || rawSkip === 'no-existing-session' || rawSkip === 'owner-bound' || rawSkip === 'non-direct'
      ? rawSkip
      : undefined
    members.push({
      chatId,
      ...(roleHint === undefined ? {} : { roleHint }),
      ...(joinedFromChatId === undefined ? {} : { joinedFromChatId }),
      ...(joinDisposition === undefined ? {} : { joinDisposition }),
      ...(joinSkipReason === undefined ? {} : { joinSkipReason }),
    })
  }
  const defaultCwd = typeof rec['defaultCwd'] === 'string' && rec['defaultCwd'].trim() !== '' ? rec['defaultCwd'] : undefined
  const hostChatId = typeof rec['hostChatId'] === 'string' && rec['hostChatId'].trim() !== '' ? rec['hostChatId'] : undefined
  const rawRev = rec['revision']
  const revision = typeof rawRev === 'number' && Number.isSafeInteger(rawRev) && rawRev >= 0 ? rawRev : undefined
  const rawDefaultMode = rec['handoffDefaultMode']
  const handoffDefaultMode: GroupHandoffDefaultMode | undefined = rawDefaultMode === 'auto' || rawDefaultMode === 'manual'
    ? rawDefaultMode
    : undefined
  const rawMaxHops = rec['maxAutoHops']
  const parsedMaxHops = typeof rawMaxHops === 'number'
    && Number.isSafeInteger(rawMaxHops)
    && (rawMaxHops === GROUP_MAX_AUTO_HOPS_UNLIMITED || (rawMaxHops >= GROUP_MAX_AUTO_HOPS_MIN && rawMaxHops <= GROUP_MAX_AUTO_HOPS_MAX))
    ? rawMaxHops
    : undefined
  const rawMaxHopsVersion = rec['maxAutoHopsVersion'] === GROUP_MAX_AUTO_HOPS_SCHEMA_VERSION
    ? GROUP_MAX_AUTO_HOPS_SCHEMA_VERSION
    : undefined
  // D200 M1 (2.4.0): Pre-2.4.0 legacy groups omit `maxAutoHopsVersion`; normalize any saved legacy finite cap (e.g. 2 or 6)
  // to unlimited (0) with `maxAutoHopsVersion: 2`, while preserving explicit finite caps saved in 2.4.0+.
  const migratedLegacyHops = rawMaxHopsVersion === undefined
    && parsedMaxHops !== undefined
    && parsedMaxHops !== GROUP_MAX_AUTO_HOPS_UNLIMITED
  const maxAutoHops = migratedLegacyHops ? GROUP_MAX_AUTO_HOPS_UNLIMITED : parsedMaxHops
  const maxAutoHopsVersion = migratedLegacyHops ? GROUP_MAX_AUTO_HOPS_SCHEMA_VERSION : rawMaxHopsVersion
  const handoffPolicies = sanitizeGroupHandoffPolicies(rec['handoffPolicies'])
  const rawGroupRules = typeof rec['groupRules'] === 'string' ? normalizeGroupRulesText(rec['groupRules']) : ''
  const groupRules = rawGroupRules !== '' && Buffer.byteLength(rawGroupRules, 'utf8') <= GROUP_RULES_MAX_BYTES
    ? rawGroupRules
    : undefined
  const rawGroupRulesAt = rec['groupRulesUpdatedAt']
  const groupRulesUpdatedAt = typeof rawGroupRulesAt === 'number' && Number.isFinite(rawGroupRulesAt) && rawGroupRulesAt > 0
    ? rawGroupRulesAt
    : undefined
  return {
    record: {
      id,
      name,
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      ...(hostChatId === undefined ? {} : { hostChatId }),
      ...(revision === undefined ? {} : { revision }),
      ...(handoffDefaultMode === undefined ? {} : { handoffDefaultMode }),
      ...(maxAutoHops === undefined ? {} : { maxAutoHops }),
      ...(maxAutoHopsVersion === undefined ? {} : { maxAutoHopsVersion }),
      ...(handoffPolicies === undefined ? {} : { handoffPolicies }),
      ...(groupRules === undefined ? {} : { groupRules }),
      ...(groupRulesUpdatedAt === undefined ? {} : { groupRulesUpdatedAt }),
      members,
      createdAt,
      updatedAt,
    },
    droppedMembers,
    ...(migratedLegacyHops ? { migratedLegacyHops: true } : {}),
  }
}

const VALID_HANDOFF_POLICY_MODES = new Set<GroupHandoffPolicyMode>(['require-approval', 'auto-when-viewing', 'auto'])

function sanitizeGroupHandoffPolicies(raw: unknown): readonly GroupHandoffPolicy[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: GroupHandoffPolicy[] = []
  const seenIds = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = typeof rec['id'] === 'string' && rec['id'].trim() !== '' ? rec['id'].trim() : undefined
    const fromBotId = typeof rec['fromBotId'] === 'string'
      && (rec['fromBotId'] === GROUP_HANDOFF_POLICY_ANY_BOT || SAFE_ENTITY_ID_PATTERN.test(rec['fromBotId']))
      ? rec['fromBotId']
      : undefined
    const toBotId = typeof rec['toBotId'] === 'string' && SAFE_ENTITY_ID_PATTERN.test(rec['toBotId']) ? rec['toBotId'] : undefined
    const mode = typeof rec['mode'] === 'string' && VALID_HANDOFF_POLICY_MODES.has(rec['mode'] as GroupHandoffPolicyMode)
      ? rec['mode'] as GroupHandoffPolicyMode
      : undefined
    const enabled = typeof rec['enabled'] === 'boolean' ? rec['enabled'] : undefined
    if (id === undefined || seenIds.has(id) || fromBotId === undefined || toBotId === undefined || mode === undefined || enabled === undefined) continue
    seenIds.add(id)
    const allowedKinds = Array.isArray(rec['allowedKinds'])
      ? rec['allowedKinds'].filter((k): k is string => typeof k === 'string' && k.trim() !== '').slice(0, 16)
      : undefined
    const maxAutoHops = typeof rec['maxAutoHops'] === 'number'
      && Number.isSafeInteger(rec['maxAutoHops'])
      && (rec['maxAutoHops'] === GROUP_MAX_AUTO_HOPS_UNLIMITED || (rec['maxAutoHops'] >= GROUP_MAX_AUTO_HOPS_MIN && rec['maxAutoHops'] <= GROUP_MAX_AUTO_HOPS_MAX))
      ? rec['maxAutoHops']
      : undefined
    const createdAt = typeof rec['createdAt'] === 'number' && Number.isFinite(rec['createdAt']) && rec['createdAt'] > 0
      ? rec['createdAt']
      : undefined
    out.push({
      id,
      fromBotId,
      toBotId,
      mode,
      ...(allowedKinds !== undefined && allowedKinds.length > 0 ? { allowedKinds } : {}),
      ...(maxAutoHops === undefined ? {} : { maxAutoHops }),
      enabled,
      ...(createdAt === undefined ? {} : { createdAt }),
    })
  }
  return out.length > 0 ? out : undefined
}

/**
 * Durable, atomically-written chat registry. Single-writer (this pool).
 * A missing file is an empty registry. An unreadable, unparsable, or
 * mis-shaped file is renamed to `<path>.corrupt-<timestamp>` and the pool
 * continues with an empty registry, reporting through `onWarn`.
 */
class ChatRegistry implements RosterStore {
  private file: RegistryFile

  constructor(private readonly path: string, onWarn: ((message: string) => void) | undefined) {
    let raw: string
    try {
      raw = readFileSync(path, 'utf8')
    } catch (error: unknown) {
      if (Reflect.get(toError(error), 'code') === 'ENOENT') {
        this.file = emptyRegistry()
        return
      }
      this.file = this.setAside(`unreadable (${toError(error).message})`, onWarn)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error: unknown) {
      this.file = this.setAside(`not valid JSON (${toError(error).message})`, onWarn)
      return
    }
    this.file = isRegistryFile(parsed)
      ? parsed
      : this.setAside('not a version 1 registry with a sessions array', onWarn)
    const rosters = this.file.rosters
    if (rosters !== undefined && Object.keys(toRosterTable(rosters)).length !== Object.keys(rosters).length) {
      onWarn?.(`acp-resume: registry ${path} has a malformed rosters section; unreadable rosters are treated as empty`)
    }
    // D100 B1: validate every Bot, Group, and session.botId entry on load; skip corrupt items with onWarn
    // so a single malformed record can never crash listChats() or lock the panel.
    const rawBots: unknown = this.file.bots
    if (rawBots !== undefined) {
      if (!Array.isArray(rawBots)) {
        delete this.file.bots
        onWarn?.(`acp-resume: registry ${path} has a malformed bots section; treating as empty`)
      } else {
        const cleanBots: BotProfile[] = []
        let dropped = 0
        for (const item of rawBots) {
          const valid = sanitizeBotProfile(item)
          if (valid !== undefined) cleanBots.push(valid)
          else dropped += 1
        }
        if (dropped > 0) {
          onWarn?.(`acp-resume: registry ${path} skipped ${dropped} malformed bot entry(ies)`)
        }
        if (cleanBots.length === 0) delete this.file.bots
        else this.file.bots = cleanBots
      }
    }
    const rawGroups: unknown = this.file.groups
    if (rawGroups !== undefined) {
      if (!Array.isArray(rawGroups)) {
        delete this.file.groups
        onWarn?.(`acp-resume: registry ${path} has a malformed groups section; treating as empty`)
      } else {
        const cleanGroups: GroupRecord[] = []
        let droppedGroups = 0
        let droppedMembers = 0
        let migratedLegacyHopsCount = 0
        for (const item of rawGroups) {
          const res = sanitizeGroupRecord(item)
          droppedMembers += res.droppedMembers
          if (res.migratedLegacyHops === true) migratedLegacyHopsCount += 1
          if (res.record !== undefined) cleanGroups.push(res.record)
          else droppedGroups += 1
        }
        if (droppedGroups > 0 || droppedMembers > 0) {
          onWarn?.(`acp-resume: registry ${path} skipped ${droppedGroups} malformed group(s) and ${droppedMembers} malformed member entry(ies)`)
        }
        if (cleanGroups.length === 0) delete this.file.groups
        else this.file.groups = cleanGroups
        // D200 M1: atomically persist one-time normalization of pre-2.4.0 finite `maxAutoHops` to unlimited (`0` + `maxAutoHopsVersion: 2`).
        if (migratedLegacyHopsCount > 0) {
          try {
            this.write(this.file)
          } catch (error: unknown) {
            onWarn?.(`acp-resume: failed to persist D200 legacy group maxAutoHops migration (${toError(error).message})`)
          }
        }
      }
    }
    let invalidSessionBotIds = 0
    for (const session of this.file.sessions) {
      if (typeof session !== 'object' || session === null) continue
      const rawBotId: unknown = Reflect.get(session, 'botId')
      if (rawBotId !== undefined && (typeof rawBotId !== 'string' || !SAFE_ENTITY_ID_PATTERN.test(rawBotId))) {
        delete (session as { botId?: unknown }).botId
        invalidSessionBotIds += 1
      }
    }
    if (invalidSessionBotIds > 0) {
      onWarn?.(`acp-resume: registry ${path} cleared ${invalidSessionBotIds} invalid session botId reference(s)`)
    }
  }

  readRosters(): unknown {
    return this.file.rosters
  }

  writeRosters(next: RosterTable): void {
    this.write({ ...this.file, rosters: next })
  }

  private setAside(reason: string, onWarn: ((message: string) => void) | undefined): RegistryFile {
    const target = `${this.path}.corrupt-${Date.now()}`
    try {
      renameSync(this.path, target)
      onWarn?.(`acp-resume: registry ${this.path} is ${reason}; moved to ${target}, starting with an empty registry`)
    } catch (error: unknown) {
      onWarn?.(`acp-resume: registry ${this.path} is ${reason} and could not be moved to ${target} (${toError(error).message}); starting with an empty registry, the next write replaces the file`)
    }
    return emptyRegistry()
  }

  all(): readonly RegistryEntry[] {
    return this.file.sessions
  }

  get(chatId: string): RegistryEntry | undefined {
    return this.file.sessions.find(s => s.chatId === chatId)
  }

  remove(chatId: string): void {
    this.write({ ...this.file, sessions: this.file.sessions.filter(s => s.chatId !== chatId) })
  }

  upsert(entry: RegistryEntry): void {
    const next = this.file.sessions.filter(s => s.chatId !== entry.chatId)
    next.push(entry)
    this.write({ ...this.file, sessions: next })
  }

  bots(): readonly BotProfile[] {
    return Array.isArray(this.file.bots) ? this.file.bots : []
  }

  getBot(botId: string): BotProfile | undefined {
    return this.bots().find(bot => bot.id === botId)
  }

  upsertBot(bot: BotProfile): void {
    const next = this.bots().filter(existing => existing.id !== bot.id)
    next.push(bot)
    this.write({ ...this.file, bots: next })
  }

  /** Atomically persist a promoted Bot profile and its updated RegistryEntry in one registry write (D178). */
  promoteChat(bot: BotProfile, entry: RegistryEntry): void {
    const nextBots = this.bots().filter(existing => existing.id !== bot.id)
    nextBots.push(bot)
    const nextSessions = this.file.sessions.filter(existing => existing.chatId !== entry.chatId)
    nextSessions.push(entry)
    this.write({ ...this.file, bots: nextBots, sessions: nextSessions })
  }

  /** Roll back a failed {@link promoteChat} write (e.g. if roster unbind fails), restoring the pre-promotion entry atomically. */
  rollbackPromoteChat(botId: string, originalEntry: RegistryEntry): void {
    const nextBots = this.bots().filter(existing => existing.id !== botId)
    const nextSessions = this.file.sessions.filter(existing => existing.chatId !== originalEntry.chatId)
    nextSessions.push(originalEntry)
    const file: RegistryFile = { ...this.file, sessions: nextSessions }
    if (nextBots.length === 0) delete file.bots
    else file.bots = nextBots
    this.write(file)
  }

  removeBot(botId: string): void {
    const current = this.bots()
    if (!current.some(bot => bot.id === botId)) return
    const next = current.filter(bot => bot.id !== botId)
    const file: RegistryFile = { ...this.file }
    if (next.length === 0) delete file.bots
    else file.bots = next
    this.write(file)
  }

  groups(): readonly GroupRecord[] {
    return Array.isArray(this.file.groups) ? this.file.groups : []
  }

  getGroup(groupId: string): GroupRecord | undefined {
    return this.groups().find(group => group.id === groupId)
  }

  groupOfChat(chatId: string): GroupRecord | undefined {
    return this.groups().find(group => group.members.some(m => m.chatId === chatId))
  }

  upsertGroup(group: GroupRecord): void {
    const next = this.groups().filter(existing => existing.id !== group.id)
    next.push(group)
    this.write({ ...this.file, groups: next })
  }

  removeGroup(groupId: string): void {
    const current = this.groups()
    if (!current.some(group => group.id === groupId)) return
    const next = current.filter(group => group.id !== groupId)
    const file: RegistryFile = { ...this.file }
    if (next.length === 0) delete file.groups
    else file.groups = next
    this.write(file)
  }

  removeChatFromGroups(chatId: string): readonly string[] {
    const current = this.groups()
    if (current.length === 0) return []
    const affected: string[] = []
    const next = current.map(group => {
      if (!group.members.some(m => m.chatId === chatId)) return group
      affected.push(group.id)
      return {
        ...group,
        members: group.members.filter(m => m.chatId !== chatId),
        revision: (group.revision ?? 0) + 1,
        updatedAt: Date.now(),
      }
    })
    if (affected.length === 0) return []
    this.write({ ...this.file, groups: next })
    return affected
  }

  /** Disk first, then memory: a failed write throws and leaves both at the previous state. */
  private write(next: RegistryFile): void {
    const clean: RegistryFile = { ...next }
    if (clean.bots !== undefined && clean.bots.length === 0) delete clean.bots
    if (clean.groups !== undefined && clean.groups.length === 0) delete clean.groups
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(clean, undefined, 2))
    renameSync(tmp, this.path)
    this.file = clean
  }
}

/**
 * The persistent ACP chat pool. One instance per plugin; chats are addressed
 * by their parent-minted chatId and survive process release, pool
 * reconstruction, and host restarts through the registry file.
 */
export class AcpSessionPool {
  private readonly live = new Map<string, LiveChat>()
  /** Consecutive settled `error` turns by chat; volatile D6 recovery state, never persisted. */
  private readonly consecutiveErrorTurns = new Map<string, number>()
  /**
   * Open windows in progress (`start` and reconnects), keyed by chatId. Each
   * promise settles only after its connection is tracked or disposed. Teardown
   * aborts the window's controller (the startup race then disposes the child)
   * and waits at most one dispose ladder (see {@link windowGraceMs}); a window
   * that settles later with a connection sees its aborted controller and
   * discards it.
   */
  private readonly starting = new Map<string, OpenWindow>()
  /** Synchronous single-flight send claims acquired BEFORE any pre-send close/refresh await (D113 A3). */
  private readonly sendClaims = new Set<string>()
  /** Synchronous double-click approval claims keyed by `handoffId` (D116). */
  private readonly handoffApprovalClaims = new Set<string>()
  /** Groups whose legacy pre-1.9.10 handoffs have been lazily reconciled in this process (D116). */
  private readonly handoffsMigratedGroups = new Set<string>()
  private readonly backends: ReadonlyMap<string, BackendSpec>
  private readonly registry: ChatRegistry
  private readonly roster: Roster
  /** Role provisioning in progress, keyed by owner and role: the D27 single-flight claim. */
  private readonly provisioning = new Map<string, Promise<PooledChatInfo>>()
  private readonly turnLog: TurnLog
  /** D29 run log, one file per owner session. */
  private readonly workflowLog: WorkflowLog
  /** D29 runs in progress by owner session; memory only. */
  private readonly runningWorkflows = new Map<string, Map<string, TrackedRun>>()
  /** Per-backend latest reported SessionChoices cache for released chats and cold Bot creation; persisted to `backend-choices.json` (D48 / D123). */
  private readonly backendChoicesCache = new Map<string, SessionChoices>()
  /** Per-backend `command + args + env` fingerprint matching `backendChoicesCache` (D136). */
  private readonly backendChoicesHash = new Map<string, string>()
  /** Disk path for persisted per-backend `configOptions` catalog (`<storageDir>/backend-choices.json`, D123). */
  private readonly backendChoicesPath: string
  /** In-flight single-flight deduplication for on-demand per-model `thought_level` probes (D135). */
  private readonly modelProbeInFlight = new Map<string, Promise<BackendSelectableOptions>>()
  /** Per-backend single-concurrency probe serialization slots with latest-wins pending coalescing (D136). */
  private readonly backendProbeSlots = new Map<string, {
    pending?: {
      model: string | undefined
      cwd: string | undefined
      promise: Promise<BackendSelectableOptions>
      resolve: (value: BackendSelectableOptions) => void
    }
  }>()
  /** Short-lived negative cache timestamps (60s TTL) for failed / unknown-model probes keyed by `backend::hash::model` (D136). */
  private readonly modelProbeFailedAt = new Map<string, number>()
  /** Per-backend latest known steer transport for released chats; memory only, never persisted (D51). */
  private readonly backendSteerModeCache = new Map<string, AcpSteerMode>()
  /**
   * Steer capability learned per chat from a real attempt (D171 / D173): `unsupported` after `-32601` or a timeout,
   * `supported` after an accepted steer. Memory only; cleared when the chat is removed or its session reset. An explicit
   * Config `steerMode` always wins over it, so a stray rejection cannot pin a declared backend to the queue.
   */
  private readonly steerLearned = new Map<string, 'supported' | 'unsupported'>()
  /** Per-target outcomes of group post steers (D173). */
  private readonly steerStates: GroupSteerStateStore
  /** Per-chat session-level overrides applied after config defaults on reconnect; memory only, never persisted (D44/D48). */
  private readonly reconnectOverrides = new Map<string, { readonly model?: string; readonly effort?: string }>()
  /** Companion direct chats whose backend fell back without main-session MCP (D99); memory only, never persisted. */
  private readonly mainContextFallbackChats = new Set<string>()
  /** Workbench group members whose backend cannot mount group MCP (rejected mcpServers, D100 / D206); memory only. */
  private readonly groupContextFallbackChats = new Set<string>()
  /** Latest handshake-observed ACP agent capabilities cached per `(backend, variantId)` key (D119); memory only. */
  private readonly observedCapabilitiesByKey = new Map<string, AcpAgentCapabilities>()
  /** Chats whose group membership changed while a turn was in flight; released on turn settle so next turn refreshes MCP (D100). */
  private readonly dirtyMcpChats = new Set<string>()
  /** Codex group chats whose membership changed while busy; injected via `thread/inject_items` after turn settle (D100 A4). */
  private readonly dirtyCodexContextChats = new Set<string>()
  /**
   * Last Codex group developer summary confirmed injected into `chatId` during this pool's lifetime (D208).
   * Memory only: after DSH restarts or upgrades, the first `thread/resume` sees no entry and injects the
   * updated group MCP summary via `thread/inject_items`, while subsequent idle reconnects with identical
   * summary avoid bloating the thread.
   */
  private readonly codexInjectedSummaryByChat = new Map<string, string>()
  /** Host-managed `bots/<id>/MEMORY.md` store (D100). */
  private readonly botMemory: BotMemoryStore
  /** Pointer-only `groups/<id>.jsonl` room log (D100). */
  private readonly groupLog: GroupRoomLog
  /** Group shared work items store `groups/<id>/tasks.json` (D101-B / D101-C). */
  private readonly groupTasks: GroupTaskStore
  /** Per-member group boards store `groups/<id>/boards/<chatId>.json` (D101-B / D101-C / D108). */
  private readonly groupBoards: GroupBoardStore
  /** Persistent per-member room read cursors `groups/<id>/cursors.json` (D116 §3). */
  private readonly groupCursors: GroupCursorStore
  /** Per-group image attachment store `groups/<id>/images/<uuid>.<ext>` (1.9.4). */
  private readonly groupImages: GroupImageStore
  /** Per-chat image attachment store `chats/<chatId>/images/<uuid>.<ext>` for standalone/ungrouped direct chats (D123 B1). */
  private readonly chatImages: GroupImageStore
  /** Per-group non-image file attachment store `groups/<id>/files/<uuid><ext>` (D123 Decision #3). */
  private readonly groupFiles: GroupFileStore
  /** Per-chat non-image file attachment store `chats/<chatId>/files/<uuid><ext>` (D123 Decision #3). */
  private readonly chatFiles: GroupFileStore
  /**
   * Last `BotMemoryStore` version injected into each chatId (cross-group `write_own_memory` propagation, D101-F).
   * Memory only: after a restart the first turn compares the file version with that chat's last prompt time instead.
   */
  private readonly lastMemoryVersionByChat = new Map<string, number>()
  private readonly lastGroupRulesVersionByChat = new Map<string, number>()
  /** Active room user post `seq` currently being answered by `chatId` (binds `sourcePostSeq` on MCP writes). */
  private readonly activeRoomPostSeqByChat = new Map<string, number>()
  /** Shared-domain write activities accumulated during the current group turn for `chatId` (attached to `GroupReplyPost`). */
  private readonly turnActivitiesByChat = new Map<string, GroupTurnActivity[]>()
  /** Dedupe one-shot warnings for stale `inFlight` projections where `busy !== true` (2.3.2). */
  private readonly staleInFlightWarned = new Set<string>()
  /** D132: structured handoffs proposed via `propose_handoff` during a chat's active turn, bound to `sourceReplySeq` on settle to deduplicate prose `@Peer` fallback. */
  private readonly turnProposedHandoffsByChat = new Map<string, { readonly handoffId: string; readonly targetChatId: string; readonly taskId?: string }[]>()
  /** D174: transient Tier-2 attention notices when an auto-approved handoff fails to wake/dispatch and falls back to `pending`. */
  private readonly autoHandoffFailuresByGroup = new Map<string, GroupAttentionNotice[]>()
  /** D168: in-memory explicit deferred queue for human panel sends when mid-turn steer is unsupported (max {@link QUEUED_SEND_MAX_PER_CHAT} per chat; cleared on dispose/restart). */
  private readonly queuedSendsByChat = new Map<string, Array<QueuedSendSummary & {
    readonly replyToAskId?: string
    readonly routedToHost?: true
    readonly routedToLastReplier?: true
    readonly backendStatus?: BackendStatusSnapshot
    readonly handoffFromName?: string
    readonly handoffPolicyId?: string
    readonly handoffMaxAutoHops?: number
  }>>()
  /** D168: latest circuit-breaker drop notice per chat so UI can restore draft + attachments and alert the user. */
  private readonly queuedDropsByChat = new Map<string, QueuedDropNotice>()
  /** D168: re-entrancy guard while popping & kicking off the next queued send on turn settle. */
  private readonly drainingQueueChats = new Set<string>()
  /** D183 M2: deferred post-turn queue drain thunks flushed by group callers AFTER reply persistence & policy evaluation. */
  private readonly deferredPostTurnDrainByChat = new Map<string, () => void>()
  /** D168: monotonic counter for deterministic queue item & drop notice ids. */
  private queueSeq = 0
  /** Session-scoped active team choice; memory only, never persisted (D57). */
  private readonly activeTeams = new Map<string, string>()
  /** Latest session title reported by `session_info_update` per chat; memory only, never persisted (D58 Step 4). */
  private readonly sessionTitles = new Map<string, string>()
  /** Latest context usage reported per chat; memory only, never persisted (D105). */
  private readonly latestUsageByChat = new Map<string, TurnUsage>()
  /** Most recent settled turn's context usage per chat, for >=15pct compaction-drop detection (D117 Phase 3a). */
  private readonly lastSettledUsageByChat = new Map<string, TurnUsage>()
  /** Epoch ms of most recent observed context compaction per chat; memory only (D117 Phase 3a). */
  private readonly lastCompactedAtByChat = new Map<string, number>()
  /** Epoch milliseconds when each chat's live process was last released; memory only, never persisted (1.9.4). */
  private readonly releasedAtByChat = new Map<string, number>()
  /** Deduplicates repeated team-config warnings per `(path, error)` across calls (D57). */
  private readonly teamWarnDeduper = new TeamConfigWarnDeduper()
  private disposed = false

  constructor(private readonly opts: PoolOptions) {
    const idle = opts.idleTimeoutMs
    if (!Number.isFinite(idle) || idle <= 0 || idle > MAX_TIMER_DELAY_MS) {
      throw new Error(`acp-resume: idleTimeoutMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
    }
    this.backends = new Map([[DEFAULT_BACKEND, { name: DEFAULT_BACKEND, description: basename(opts.specBase.command), specBase: opts.specBase }], ...(opts.backends ?? new Map()).entries()])
    this.registry = new ChatRegistry(opts.registryPath, opts.onWarn)
    this.roster = new Roster(this.registry)
    this.groupImages = new GroupImageStore(opts.registryPath)
    this.chatImages = new GroupImageStore(opts.registryPath, 'chats')
    this.groupFiles = new GroupFileStore(opts.registryPath, 'groups')
    this.chatFiles = new GroupFileStore(opts.registryPath, 'chats')
    this.turnLog = new TurnLog(join(dirname(opts.registryPath), 'turns'), opts.onWarn, (chatId, kept) => {
      const refImgs = new Set<string>()
      const refFiles = new Set<string>()
      for (const entry of kept) {
        if (entry.kind !== 'turn' && entry.kind !== 'user-post') continue
        for (const img of entry.images ?? []) refImgs.add(img.path)
        for (const f of entry.files ?? []) refFiles.add(f.path)
      }
      // D173: a standalone direct message still waiting in the queue (or held by a drop notice) keeps its attachments.
      this.addPendingAttachmentRefs(item => item.groupId === undefined && item.chatId === chatId, refImgs, refFiles)
      this.chatImages.pruneUnreferenced(chatId, refImgs)
      this.chatFiles.pruneUnreferenced(chatId, refFiles)
    })
    this.workflowLog = new WorkflowLog(join(dirname(opts.registryPath), 'workflows'), opts.onWarn)
    this.botMemory = new BotMemoryStore(opts.registryPath)
    this.groupLog = new GroupRoomLog(opts.registryPath, opts.onWarn, (groupId, kept) => {
      const refImgs = new Set<string>()
      const refFiles = new Set<string>()
      for (const entry of kept) {
        if (entry.kind !== 'post') continue
        for (const img of entry.images ?? []) refImgs.add(img.path)
        for (const f of entry.files ?? []) refFiles.add(f.path)
      }
      // D173: a group message still waiting in the queue (or held by a drop notice) keeps its attachments.
      this.addPendingAttachmentRefs(item => item.groupId === groupId, refImgs, refFiles)
      this.groupImages.pruneUnreferenced(groupId, refImgs)
      this.groupFiles.pruneUnreferenced(groupId, refFiles)
    })
    this.groupTasks = new GroupTaskStore(opts.registryPath, opts.onWarn)
    this.groupBoards = new GroupBoardStore(opts.registryPath, opts.onWarn)
    this.groupCursors = new GroupCursorStore(opts.registryPath)
    this.steerStates = new GroupSteerStateStore(opts.registryPath, opts.onWarn)
    this.backendChoicesPath = join(dirname(opts.registryPath), 'backend-choices.json')
    this.loadPersistedBackendChoices()
    this.opts.mainContextBridge?.setGroupProvider(this.createGroupContextProvider())
  }

  /** Registry rows (durable chats, live or released). */
  listChats(): readonly PooledChatInfo[] {
    return this.registry.all().map(e => {
      const backend = this.backendName(e)
      const title = this.titleFor(e.chatId, e)
      const memberGroup = this.isGroupMemberEligible(e)
        ? this.registry.groupOfChat(e.chatId)
        : undefined
      const groupId = memberGroup?.id
      const groupName = memberGroup?.name
      const active = this.live.has(e.chatId)
      const backendSpec = this.backends.get(backend)
      const activeVariant = backendSpec === undefined ? undefined : this.resolveVariantFor(backendSpec, e.botId)
      const effCaps = this.effectiveCapabilitiesFor(e)
      const hasEffCaps = effCaps.image !== undefined || effCaps.embeddedContext !== undefined || effCaps.systemPrompt !== undefined || effCaps.mcpHttp !== undefined || effCaps.mcp !== undefined || effCaps.localWorkspace !== undefined
      return this.withAttention(e.chatId, {
        chatId: e.chatId,
        remoteSessionId: e.remoteSessionId,
        cwd: e.cwd,
        ...(typeof e.label === 'string' && e.label !== '' ? { label: e.label } : {}),
        ...(title === undefined ? {} : { title }),
        ...(typeof e.turnCount === 'number' ? { turnCount: e.turnCount } : {}),
        ...(typeof e.ownerSessionId === 'string' && e.ownerSessionId !== '' ? { ownerSessionId: e.ownerSessionId } : {}),
        backend,
        backendDisplay: this.displayBackend(backend),
        backendCount: this.backends.size,
        ...((): { readonly inFlight?: InFlightTurn } => {
          const liveChat = this.live.get(e.chatId)
          if (liveChat?.inFlight === undefined) return {}
          if (liveChat.busy !== true) {
            const warnKey = `${e.chatId}:${liveChat.inFlight.startedAt}`
            if (!this.staleInFlightWarned.has(warnKey)) {
              this.staleInFlightWarned.add(warnKey)
              console.warn(`[acp-resume] suppressing stale inFlight on idle chat ${e.chatId} (startedAt=${liveChat.inFlight.startedAt})`)
            }
            return {}
          }
          const phase = inFlightPhaseFromTimeline(liveChat.timeline)
          const lastActivityAt = liveChat.inFlightLastActivityAt ?? liveChat.inFlight.startedAt
          const stuckAfterMs = this.opts.stuckTurnMs ?? DEFAULT_STUCK_TURN_MS
          const stuck = stuckAfterMs > 0 && Date.now() - lastActivityAt >= stuckAfterMs
          return {
            inFlight: {
              ...liveChat.inFlight,
              ...(phase === undefined ? {} : { phase }),
              lastActivityAt,
              ...(stuck ? { stuck: true as const } : {}),
            },
          }
        })(),
        ...this.rowSettings(e.chatId),
        active,
        lastActive: e.lastActive,
        ...(!active && this.releasedAtByChat.has(e.chatId) ? { releasedAt: this.releasedAtByChat.get(e.chatId)! } : {}),
        steer: this.steerSupportFor(e.chatId, backend),
        ...(this.steerSupportsBlocksFor(e.chatId, backend) ? { steerWithAttachments: true as const } : {}),
        ...(this.remoteDeleteFor(e.chatId, backend) === undefined ? {} : { remoteDelete: 'supported' as const }),
        ...(e.direct === true ? { direct: true as const } : {}),
        ...(typeof e.botId === 'string' && e.botId !== '' ? { botId: e.botId } : {}),
        ...(groupId === undefined ? {} : { groupId }),
        ...(groupName === undefined ? {} : { groupName }),
        ...(this.isMainContextUnavailable(e.chatId, e.direct === true, e.ownerSessionId, active, e.turnCount) ? { mainContextUnavailable: true as const } : {}),
        ...(this.isGroupContextUnavailable(e.chatId, backend, groupId, active, e.turnCount) ? { groupContextUnavailable: true as const } : {}),
        ...(this.latestUsageFor(e.chatId) === undefined ? {} : { latestUsage: this.latestUsageFor(e.chatId) }),
        ...(typeof e.sessionStartedAt === 'number' && Number.isFinite(e.sessionStartedAt) ? { sessionStartedAt: e.sessionStartedAt } : {}),
        ...(this.lastCompactedAtByChat.has(e.chatId) ? { lastCompactedAt: this.lastCompactedAtByChat.get(e.chatId)! } : {}),
        ...(activeVariant === undefined ? {} : { variant: activeVariant.id, variantLabel: activeVariant.label }),
        ...(hasEffCaps ? { effectiveCapabilities: effCaps } : {}),
        ...(() => {
          const qs = this.queuedSendsFor(e.chatId)
          return qs.length > 0 ? { queuedSends: qs } : {}
        })(),
        ...(() => {
          const drop = this.queuedDropsByChat.get(e.chatId)
          return drop !== undefined ? { queuedDrop: drop } : {}
        })(),
      })
    })
  }

  /** Whether the user opened this chat directly from the sidebar (D89/D93); read from the registry, so it survives restarts. */
  isDirect(chatId: string): boolean {
    return this.registry.get(chatId)?.direct === true
  }

  /**
   * Persist that the user opened this chat directly from the sidebar (D93), for chats
   * created through a path that cannot pass {@link PoolStartOptions.direct} (a role
   * provisioned by `startForRole`). Idempotent; throws for an unknown chat or a failed write.
   */
  markDirect(chatId: string): void {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    if (entry.direct === true) return
    this.registry.upsert({ ...entry, direct: true })
  }

  /** Memory-only session title projection (D58 Step 4): `session_info_update` title overrides first-turn `entry.title`; registry untouched. */
  private titleFor(chatId: string, entry: RegistryEntry): string | undefined {
    const chat = this.live.get(chatId)
    if (chat && !chat.closing && !chat.conn.processSettled) {
      const liveTitle = chat.conn.sessionTitle
      if (liveTitle === null) {
        this.sessionTitles.delete(chatId)
        return typeof entry.title === 'string' && entry.title !== '' ? entry.title : undefined
      }
      if (typeof liveTitle === 'string' && liveTitle !== '') {
        this.sessionTitles.set(chatId, liveTitle)
        return liveTitle
      }
    }
    const remembered = this.sessionTitles.get(chatId)
    if (remembered !== undefined && remembered !== '') return remembered
    return typeof entry.title === 'string' && entry.title !== '' ? entry.title : undefined
  }

  private resolveSteerMode(backend: BackendSpec | undefined): AcpSteerMode | undefined {
    if (backend === undefined) return undefined
    if (backend.specBase.steerMode !== undefined) return backend.specBase.steerMode
    return backend.steerModeFor?.(this.opts.dispatch?.version?.(backend.name))
  }

  /** Backends whose latest handshake declared `session/delete` (D54); memory only, refreshed by every live connection. */
  private readonly backendRemoteDelete = new Set<string>()

  /**
   * Honest availability check for D99 companion MCP:
   * - Explicit fallback (backend rejected `mcpServers`) -> unavailable immediately.
   * - Live companion chat whose shim has NOT sent MCP `initialize` to the Bridge -> unavailable once
   *   either the async-handshake grace window (`mainContextInitGraceMs`) elapses OR a turn has
   *   settled without `initialize` (avoids false positives on async-init CLIs like kiro-cli while
   *   still catching backends that silently ignore `mcpServers`).
   * - Non-companion chats (workbench direct or D85 dispatched) -> false (not applicable).
   */
  private isMainContextUnavailable(chatId: string, direct: boolean, ownerSessionId: string | undefined, active: boolean, turnCount?: number): boolean {
    if (!direct || ownerSessionId === undefined || ownerSessionId === '') return false
    if (this.mainContextFallbackChats.has(chatId)) return true
    if (active && this.opts.mainContextBridge !== undefined && !this.opts.mainContextBridge.isInitialized(chatId, 'companion')) {
      const live = this.live.get(chatId)
      const graceMs = this.opts.mainContextInitGraceMs ?? MAIN_CONTEXT_INIT_GRACE_MS
      if (live !== undefined && (turnCount ?? 0) === 0 && (Date.now() - live.openedAt) < graceMs) {
        return false
      }
      return true
    }
    return false
  }

  /**
   * Honest availability check for D100 / D206 group peer-reading & shared-domain tools:
   * - No bridge or explicit fallback (backend rejected MCP) -> unavailable.
   * - Live ACP or Codex group member whose shim did not initialize within the grace window or after a turn -> unavailable.
   */
  private isGroupContextUnavailable(chatId: string, _backend: string, groupId: string | undefined, active: boolean, _turnCount?: number): boolean {
    if (groupId === undefined) return false
    if (this.opts.mainContextBridge === undefined) return true
    if (this.groupContextFallbackChats.has(chatId)) return true
    if (active && this.opts.mainContextBridge.hasTokenKind(chatId, 'group') && !this.opts.mainContextBridge.isInitialized(chatId, 'group')) {
      const live = this.live.get(chatId)
      const graceMs = this.opts.mainContextInitGraceMs ?? MAIN_CONTEXT_INIT_GRACE_MS
      // Allow the async-init grace window after every new connection or reconnect before any turn settles on it.
      if (live !== undefined && live.turnsOnConnection === 0 && (Date.now() - live.openedAt) < graceMs) {
        return false
      }
      return true
    }
    return false
  }

  /**
   * Authoritative per-turn check for whether group shared-domain MCP tools are live for `chatId` (D122 H1 / D206):
   * returns `false` on `groupContextFallbackChats`, declared `capabilities.mcp === false`, OR
   * confirmed silent-ignore MCP (`isGroupContextUnavailable`: live session past grace / after turn 0 with `!isInitialized`).
   */
  private hasLiveGroupMcp(chatId: string, entry: RegistryEntry, groupId: string): boolean {
    if (this.effectiveCapabilitiesFor(entry).mcp === false) return false
    return !this.isGroupContextUnavailable(chatId, this.backendName(entry), groupId, this.live.has(chatId))
  }
  private latestUsageFor(chatId: string): TurnUsage | undefined {
    const live = this.live.get(chatId)
    const liveUsage = live?.timeline?.snapshot().usage
    if (liveUsage !== undefined) {
      this.latestUsageByChat.set(chatId, liveUsage)
      return liveUsage
    }
    return this.latestUsageByChat.get(chatId)
  }

  /** Whether this chat's backend can delete its remote session: a live connection's word, else the last one remembered. */
  private remoteDeleteFor(chatId: string, backend: string): 'supported' | undefined {
    const chat = this.live.get(chatId)
    if (chat && !chat.closing && !chat.conn.processSettled) {
      if (chat.conn.remoteDelete === 'supported') this.backendRemoteDelete.add(backend)
      else this.backendRemoteDelete.delete(backend)
    }
    return this.backendRemoteDelete.has(backend) ? 'supported' : undefined
  }

  /**
   * Effective steer transport for one chat (D171 / D173): explicit Config `steerMode` first, then what a real attempt
   * taught us about this chat, then the live connection's mode, the detected mode, and the last mode a connection
   * resolved for the backend.
   */
  private effectiveSteerMode(chatId: string, backend: string): AcpSteerMode | undefined {
    const spec = this.backends.get(backend)
    // D173: an explicit Config `steerMode` beats everything learned at runtime.
    if (spec?.specBase.steerMode !== undefined) return spec.specBase.steerMode
    const learned = this.steerLearned.get(chatId)
    if (learned === 'unsupported') return 'unsupported'
    const chat = this.live.get(chatId)
    const liveMode = chat && !chat.closing && !chat.conn.processSettled ? chat.conn.steerMode : undefined
    const detected = liveMode ?? this.resolveSteerMode(spec) ?? this.backendSteerModeCache.get(backend)
    if (learned === 'supported') return detected === 'prompt-handoff' ? 'prompt-handoff' : 'ext'
    return detected
  }

  private steerSupportFor(chatId: string, backend: string): SteerSupport {
    const mode = this.effectiveSteerMode(chatId, backend)
    if (mode === 'prompt-handoff' || mode === 'ext') return 'supported'
    if (mode === 'unsupported') return 'unsupported'
    return 'unknown'
  }

  /**
   * True ONLY when the backend's steer transport natively accepts content blocks (`resource` / `image`) —
   * `prompt-handoff` (concurrent `session/prompt`, e.g. agy >= 1.5.0) or Codex native `turn/steer` (`ext`,
   * which accepts full `UserInput[]` including `image` and embedded text resources, D209). Text-only ACP
   * `_session/steer` (`ext`, such as kiro-cli and lingee-cli) and `'unsupported'` return `false` (D157).
   */
  private steerSupportsBlocksFor(chatId: string, backend: string): boolean {
    const mode = this.effectiveSteerMode(chatId, backend)
    if (this.backends.get(backend)?.protocol === 'codex') {
      return mode === 'ext'
    }
    return mode === 'prompt-handoff'
  }

  private rowSettings(chatId: string) {
    const chat = this.live.get(chatId)
    if (!chat || chat.closing || chat.conn.processSettled) return {}
    const report = chat.conn.settingsReport
    return {
      connectionId: chat.conn.id,
      ...(report?.model && { currentModel: report.model }),
      ...(report?.effort && { currentEffort: report.effort }),
      ...(chat.conn.availableCommands !== undefined && { availableCommands: chat.conn.availableCommands }),
    }
  }

  /** Add attention, completion, persisted usage fallback, and memory-only team projections (`role` / `team` / `latestTurn`); reuses the single cached turn-log read. */
  private withAttention(chatId: string, info: PooledChatInfo): PooledChatInfo {
    const entries = this.turnLog.read(chatId)
    let newest: LogEntry | undefined
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i]?.kind !== 'user-post') {
        newest = entries[i]
        break
      }
    }
    const attention = attentionOf(newest)
    const team = projectChatTeamView(chatId, info.ownerSessionId, (id, owner) => this.roster.bindingOf(id, owner), entries)
    let persistedUsage: TurnUsage | undefined
    if (info.latestUsage === undefined) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i]
        if (entry?.kind === 'turn' && entry.usage !== undefined) {
          persistedUsage = entry.usage
          break
        }
      }
    }
    return {
      ...info,
      ...team,
      ...(persistedUsage === undefined ? {} : { latestUsage: persistedUsage }),
      ...(attention !== undefined
        ? { attention }
        : newest?.kind === 'turn' && newest.stopReason === 'completed'
          ? { lastCompleted: true as const }
          : {}),
    }
  }

  /** One chat's registry projection, or undefined when the chatId is unknown. */
  chatInfo(chatId: string): PooledChatInfo | undefined {
    return this.listChats().find(chat => chat.chatId === chatId)
  }

  /** The chat's retained turn-log entries, oldest first (empty for an unknown chat or a chat with no log). */
  turnEntries(chatId: string): readonly LogEntry[] {
    return this.registry.get(chatId) === undefined ? [] : this.turnLog.read(chatId)
  }

  /** Does the chatId exist in the durable registry? */
  knows(chatId: string): boolean {
    return this.registry.get(chatId) !== undefined
  }

  /** Owner claimed by the creating DSH session, including for released chats. */
  chatOwner(chatId: string): string | undefined { return this.registry.get(chatId)?.ownerSessionId }

  /** Persistent Bot id bound to this chat, if any (D100 / D178). */
  chatBotId(chatId: string): string | undefined { return this.registry.get(chatId)?.botId }

  /** Bind to this turn only. A viewer arriving late reads the turn's timeline as it stands. */
  subscribeLive(chatId: string): LiveSubscription {
    const chat = this.live.get(chatId)
    const timeline = chat?.timeline
    if (!chat?.inFlight || timeline === undefined) return { frames: (async function* () { yield { kind: 'settled' as const, seq: 0 } })(), close() {} }
    if (!chat.buffer) {
      const buffer: LiveBuffer = new LiveBuffer(timeline, () => {
        if (chat.buffer === buffer) chat.buffer = undefined
      })
      chat.buffer = buffer
    }
    return chat.buffer.subscribe()
  }

  /** Stable SHA-256 fingerprint of a backend's `command + args + env` (reusing `backendCandidateConfigHash`, D136). */
  private backendConfigHash(backendId: string): string | undefined {
    const spec = this.backends.get(backendId)
    if (spec === undefined) return undefined
    return backendCandidateConfigHash({
      command: spec.specBase.command,
      args: spec.rawArgs ?? spec.specBase.args ?? [],
      env: spec.specBase.env ?? {},
    })
  }

  /** Load persisted per-backend `configOptions` cache from `backend-choices.json` on startup, rejecting stale env fingerprints (D123 / D136). */
  private loadPersistedBackendChoices(): void {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.backendChoicesPath, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
      const entries = (parsed as Record<string, unknown>).backends
      if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return
      for (const [id, raw] of Object.entries(entries as Record<string, unknown>)) {
        const expectedHash = this.backendConfigHash(id)
        const storedHash = typeof raw === 'object' && raw !== null && !Array.isArray(raw) && typeof (raw as Record<string, unknown>).configHash === 'string'
          ? (raw as Record<string, unknown>).configHash as string
          : undefined
        // D136: Reject entries from a different `command + args + env` (e.g., switched `LINGEE_HOME`).
        if (expectedHash !== undefined && storedHash !== undefined && storedHash !== expectedHash) {
          continue
        }
        const clean = this.sanitizeSessionChoices(raw)
        if (clean !== undefined) {
          this.backendChoicesCache.set(id, clean)
          if (expectedHash !== undefined) this.backendChoicesHash.set(id, expectedHash)
        }
      }
    } catch {
      // Corrupt or unreadable cache degrades cleanly to empty; next probe or session repopulates it.
    }
  }

  private sanitizeSessionChoices(raw: unknown): SessionChoices | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
    const obj = raw as Record<string, unknown>
    const readSel = (v: unknown): { readonly current?: string; readonly options: readonly { value: string; name: string }[] } | undefined => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
      const s = v as Record<string, unknown>
      if (!Array.isArray(s.options)) return undefined
      const options: { value: string; name: string }[] = []
      for (const item of s.options) {
        if (typeof item !== 'object' || item === null) continue
        const row = item as Record<string, unknown>
        if (typeof row.value === 'string' && row.value.trim() !== '') {
          options.push({
            value: row.value,
            name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name : row.value,
          })
        }
      }
      const current = typeof s.current === 'string' && s.current.trim() !== '' ? s.current : undefined
      return { ...(current === undefined ? {} : { current }), options }
    }
    const model = readSel(obj.model)
    const effort = obj.effort === 'not-offered' ? 'not-offered' as const : readSel(obj.effort)
    const effortId = typeof obj.effortId === 'string' && obj.effortId.trim() !== '' ? obj.effortId : undefined
    let effortByModel: Record<string, Selection | 'not-offered'> | undefined
    if (typeof obj.effortByModel === 'object' && obj.effortByModel !== null && !Array.isArray(obj.effortByModel)) {
      const cleaned: Record<string, Selection | 'not-offered'> = {}
      for (const [mKey, mVal] of Object.entries(obj.effortByModel as Record<string, unknown>)) {
        const trimmedKey = mKey.trim()
        if (trimmedKey === '') continue
        const parsedVal = mVal === 'not-offered' ? 'not-offered' as const : readSel(mVal)
        if (parsedVal !== undefined) cleaned[trimmedKey] = parsedVal
      }
      if (Object.keys(cleaned).length > 0) effortByModel = cleaned
    }
    if (model === undefined && effort === undefined && effortByModel === undefined) return undefined
    return {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(effortId === undefined ? {} : { effortId }),
      ...(effortByModel === undefined ? {} : { effortByModel }),
    }
  }

  private persistBackendChoices(): void {
    try {
      const backendsPayload: Record<string, unknown> = {}
      for (const [id, choices] of this.backendChoicesCache.entries()) {
        const configHash = this.backendChoicesHash.get(id) ?? this.backendConfigHash(id)
        backendsPayload[id] = configHash === undefined ? choices : { ...choices, configHash }
      }
      const payload = {
        version: 1,
        backends: backendsPayload,
      }
      mkdirSync(dirname(this.backendChoicesPath), { recursive: true })
      const tmp = `${this.backendChoicesPath}.tmp`
      writeFileSync(tmp, JSON.stringify(payload, undefined, 2))
      renameSync(tmp, this.backendChoicesPath)
    } catch {
      // Cache persistence is best-effort; never break live turns or readiness checks.
    }
  }

  /** Whether this backend already has a cached `configOptions` catalog (live or loaded from disk, D123). */
  hasCachedBackendChoices(backendId: string): boolean {
    return this.backendChoicesCache.has(backendId)
  }

  /** Seed and persist observed `configOptions` for a backend (accumulating per-model `effortByModel` per env fingerprint, D123 / D135 / D136). */
  seedBackendChoices(backendId: string, choices: SessionChoices): void {
    const currentHash = this.backendConfigHash(backendId)
    const prevHash = this.backendChoicesHash.get(backendId)
    const hashChanged = currentHash !== undefined && prevHash !== undefined && prevHash !== currentHash
    const prev = hashChanged ? undefined : this.backendChoicesCache.get(backendId)
    const merged = mergeSessionChoices(prev, choices)
    this.backendChoicesCache.set(backendId, merged)
    if (currentHash !== undefined) this.backendChoicesHash.set(backendId, currentHash)
    // Clear negative-cache entries for this backend/hash now that live choices arrived.
    const prefix = `${backendId}::${currentHash ?? ''}::`
    for (const key of this.modelProbeFailedAt.keys()) {
      if (key.startsWith(prefix)) this.modelProbeFailedAt.delete(key)
    }
    if (hashChanged || prev === undefined || JSON.stringify(prev) !== JSON.stringify(merged)) {
      this.persistBackendChoices()
    }
  }

  /** Cache and persist the latest choices observed for a chat's backend (D48 / D123). */
  private recordBackendChoices(chatId: string, choices: SessionChoices | undefined): void {
    if (!choices) return
    const entry = this.registry.get(chatId)
    if (!entry) return
    this.seedBackendChoices(this.backendName(entry), choices)
  }

  /** Find options for a backend: merge live connection choices with persisted per-model `effortByModel` cache (D48 / D135). */
  private choicesForBackend(backend: string): SessionChoices | undefined {
    const cached = this.backendChoicesCache.get(backend)
    let best: SessionChoices | undefined
    let bestAt = -1
    for (const live of this.live.values()) {
      if (live.closing || live.conn.processSettled || !live.conn.sessionChoices) continue
      const row = this.registry.get(live.chatId)
      if (!row || this.backendName(row) !== backend) continue
      const at = live.conn.settingsReport?.at ?? 0
      if (best === undefined || at >= bestAt) {
        best = live.conn.sessionChoices
        bestAt = at
      }
    }
    if (best !== undefined) {
      const merged = mergeSessionChoices(cached, best)
      this.backendChoicesCache.set(backend, merged)
      return merged
    }
    return cached
  }

  /** Effective defaults for a backend: live `backendDefaults[id]` > static profile fields (D48). */
  private effectiveDefaultsFor(backend: BackendSpec): { readonly model?: string; readonly effort?: string } {
    return resolveEffectiveBackendDefault(
      this.opts.backendDefaults?.()[backend.name],
      backend.protocol === 'codex' ? backend.codex?.model : (backend.staticModel ?? backend.specBase.sessionModel),
      backend.protocol === 'codex' ? backend.codex?.effort : (backend.staticEffort ?? backend.specBase.sessionEffort),
    )
  }

  /** Bot-level model/effort override when the Bot belongs to this backend (1.9.3: `backend default -> bot -> session`). */
  private botOverrideFor(botId: string | undefined, backendName: string): { readonly model?: string; readonly effort?: string } | undefined {
    if (botId === undefined || botId === '') return undefined
    const bot = this.registry.getBot(botId)
    if (bot === undefined) return undefined
    if (bot.backend !== undefined && bot.backend !== backendName) return undefined
    const model = bot.model?.trim() || undefined
    const effort = bot.effort?.trim() || undefined
    if (model === undefined && effort === undefined) return undefined
    return {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    }
  }

  /**
   * Read-only backend-level model & effort catalog + effective configured defaults
   * for Bot creation and Bot settings modals before any session exists (1.9.3 / D135).
   * When `model` is specified, resolves effort options strictly for `(backend, model)` so
   * stale options from another model are never returned on a cache miss.
   */
  backendOptions(backendId?: string, model?: string): BackendSelectableOptions {
    const requested = backendId?.trim() || undefined
    let targetName = requested
    if (targetName === undefined) {
      const configuredDefault = this.opts.backendStatus?.().defaultBackend?.trim()
      if (configuredDefault !== undefined && configuredDefault !== '' && this.backends.has(configuredDefault)) {
        targetName = configuredDefault
      } else {
        targetName = this.backends.has(DEFAULT_BACKEND)
          ? DEFAULT_BACKEND
          : this.backends.keys().next().value
      }
    }
    if (targetName === undefined || !this.backends.has(targetName)) {
      throw new Error(`acp-resume: unknown backend ${requested ?? DEFAULT_BACKEND}`)
    }
    const spec = this.backends.get(targetName)!
    const effortKind = effortKindFor({ protocol: spec.protocol, command: spec.specBase.command, args: spec.rawArgs })
    const defaults = this.effectiveDefaultsFor(spec)
    const choices = this.choicesForBackend(targetName)
    const effortLevels = effortLevelsFor(effortKind)
    const requestedModel = model?.trim() || undefined
    const effectiveModel = requestedModel ?? defaults.model ?? choices?.model?.current
    const { effort: scopedEffort, known: effortKnownForModel } = this.resolveModelScopedEffort(choices, effectiveModel, requestedModel !== undefined)

    return {
      backend: targetName,
      protocol: spec.protocol === 'codex' ? 'codex' : 'acp',
      effortKind,
      ...(defaults.model === undefined ? {} : { defaultModel: defaults.model }),
      ...(defaults.effort === undefined ? {} : { defaultEffort: defaults.effort }),
      ...(choices?.model === undefined ? {} : { model: choices.model }),
      ...(scopedEffort === undefined ? {} : { effort: scopedEffort }),
      ...(choices?.effortByModel === undefined ? {} : { effortByModel: choices.effortByModel }),
      effortKnownForModel,
      ...(effortLevels === undefined ? {} : { effortLevels }),
      catalogKnown: choices !== undefined,
    }
  }

  /**
   * Single source of truth for per-model effort resolution shared by BOTH Bot settings (`backendOptions`)
   * and Direct Chat settings (`chatOptions`, D161). Never leaks another model's `'not-offered'` (e.g. kiro
   * `glm-5`) onto a reasoning model (e.g. `claude-opus-5.5`) when `effortByModel` misses.
   */
  private resolveModelScopedEffort(
    choices: SessionChoices | undefined,
    modelId: string | undefined,
    strictModelMatch: boolean,
  ): { readonly effort: Selection | 'not-offered' | undefined; readonly known: boolean } {
    if (choices === undefined) return { effort: undefined, known: false }
    if (modelId !== undefined) {
      const mapped = choices.effortByModel?.[modelId]
      if (mapped !== undefined) return { effort: mapped, known: true }
      if (choices.model?.current === modelId && choices.effort !== undefined) {
        return { effort: choices.effort, known: true }
      }
      if (strictModelMatch) return { effort: undefined, known: false }
      return { effort: choices.effort, known: choices.effort !== undefined }
    }
    return { effort: choices.effort, known: choices.effort !== undefined }
  }

  /**
   * On-demand best-effort probe for a specific `(backend, model)` effort catalog when cache misses (D135 / D136).
   * - Exact `(backend, model)` concurrent requests share one in-flight promise (dedupe).
   * - Distinct models for the SAME backend are serialized (max concurrency === 1) with latest-wins coalescing:
   *   intermediate stale prefixes are dropped instead of spawning multiple child processes.
   * - Failed / unknown-model probes enter a 60s negative cache so unauthenticated or invalid models do not respawn.
   */
  async probeBackendModelOptions(
    backendId?: string,
    model?: string,
    cwd?: string,
  ): Promise<BackendSelectableOptions> {
    const initial = this.backendOptions(backendId, model)
    const cleanModel = model?.trim() || undefined
    const spec = this.backends.get(initial.backend)
    if (spec === undefined) return initial
    if (spec.protocol === 'codex') {
      if (initial.model !== undefined && initial.model.options.length > 0) return initial
      const configHash = this.backendConfigHash(initial.backend) ?? ''
      const backendNegKey = `${initial.backend}::${configHash}::*`
      const failedAt = this.modelProbeFailedAt.get(backendNegKey)
      if (failedAt !== undefined && Date.now() - failedAt < 60_000) return initial
      const flightKey = `${initial.backend}::codex-models`
      const existingFlight = this.modelProbeInFlight.get(flightKey)
      if (existingFlight !== undefined) return existingFlight
      const task = (async (): Promise<BackendSelectableOptions> => {
        try {
          const { probeCodexChoices } = await import('./backend-verification.js')
          const probedChoices = await probeCodexChoices(spec, AbortSignal.timeout(10_000))
          if (probedChoices !== undefined) {
            this.seedBackendChoices(initial.backend, probedChoices)
          } else {
            this.modelProbeFailedAt.set(backendNegKey, Date.now())
          }
        } catch {
          this.modelProbeFailedAt.set(backendNegKey, Date.now())
        }
        return this.backendOptions(initial.backend, cleanModel)
      })().finally(() => {
        if (this.modelProbeInFlight.get(flightKey) === task) this.modelProbeInFlight.delete(flightKey)
      })
      this.modelProbeInFlight.set(flightKey, task)
      return task
    }
    if (initial.protocol !== 'acp' || initial.effortKnownForModel === true) {
      return initial
    }

    const configHash = this.backendConfigHash(initial.backend) ?? ''
    const negKey = `${initial.backend}::${configHash}::${cleanModel ?? ''}`
    const backendNegKey = `${initial.backend}::${configHash}::*`
    const now = Date.now()
    const failedAt = this.modelProbeFailedAt.get(negKey) ?? this.modelProbeFailedAt.get(backendNegKey)
    if (failedAt !== undefined && now - failedAt < 60_000) {
      return initial
    }

    const flightKey = `${initial.backend}::${cleanModel ?? ''}`
    const existing = this.modelProbeInFlight.get(flightKey)
    if (existing !== undefined) return existing

    const runOne = async (targetModel: string | undefined, targetCwd: string | undefined): Promise<BackendSelectableOptions> => {
      const current = this.backendOptions(initial.backend, targetModel)
      if (current.effortKnownForModel === true) return current
      const tNegKey = `${initial.backend}::${configHash}::${targetModel ?? ''}`
      const tFailedAt = this.modelProbeFailedAt.get(tNegKey) ?? this.modelProbeFailedAt.get(backendNegKey)
      if (tFailedAt !== undefined && Date.now() - tFailedAt < 60_000) {
        return current
      }
      const candidateCwd = targetCwd?.trim() || undefined
      const fallbackCwd = this.registry.all()
        .find(e => this.backendName(e) === initial.backend && e.cwd && existsSync(e.cwd))?.cwd
        ?? this.listBots().find(b => b.backend === initial.backend && b.defaultCwd && existsSync(b.defaultCwd))?.defaultCwd
        ?? homedir()
      const probeCwd = candidateCwd !== undefined && existsSync(candidateCwd) ? candidateCwd : fallbackCwd
      const probeSpec: AcpSessionSpec = {
        ...spec.specBase,
        cwd: probeCwd,
        permission: 'reject',
      }
      let conn: AcpConnection | undefined
      let connectionFailed = false
      try {
        conn = await openAcpConnection(
          probeSpec,
          { mode: 'probe', probeCatalog: true, ...(targetModel === undefined ? {} : { probeModel: targetModel }) },
          AbortSignal.timeout(10_000),
        )
        if (conn.sessionChoices !== undefined) {
          this.seedBackendChoices(initial.backend, conn.sessionChoices)
        }
      } catch {
        connectionFailed = true
      } finally {
        if (conn !== undefined) {
          await conn.dispose({ eofGraceMs: 400 }).catch(() => {})
        }
      }
      const refreshed = this.backendOptions(initial.backend, targetModel)
      if (refreshed.effortKnownForModel !== true) {
        const stamp = Date.now()
        this.modelProbeFailedAt.set(tNegKey, stamp)
        if (connectionFailed) this.modelProbeFailedAt.set(backendNegKey, stamp)
      }
      return refreshed
    }

    const activeSlot = this.backendProbeSlots.get(initial.backend)
    if (activeSlot !== undefined) {
      // Same backend already has a probe running: coalesce into its single pending latest-wins slot (max concurrency === 1).
      if (activeSlot.pending === undefined) {
        let resolvePending!: (value: BackendSelectableOptions) => void
        const pendingPromise = new Promise<BackendSelectableOptions>(resolve => { resolvePending = resolve })
        activeSlot.pending = { model: cleanModel, cwd, promise: pendingPromise, resolve: resolvePending }
      } else {
        activeSlot.pending.model = cleanModel
        activeSlot.pending.cwd = cwd
      }
      const pendingRef = activeSlot.pending.promise
      let waitPending!: Promise<BackendSelectableOptions>
      waitPending = (async (): Promise<BackendSelectableOptions> => {
        try {
          await pendingRef
          return this.backendOptions(initial.backend, cleanModel)
        } finally {
          if (this.modelProbeInFlight.get(flightKey) === waitPending) {
            this.modelProbeInFlight.delete(flightKey)
          }
        }
      })()
      this.modelProbeInFlight.set(flightKey, waitPending)
      return waitPending
    }

    const slot: {
      pending?: {
        model: string | undefined
        cwd: string | undefined
        promise: Promise<BackendSelectableOptions>
        resolve: (value: BackendSelectableOptions) => void
      }
    } = {}
    this.backendProbeSlots.set(initial.backend, slot)

    const run = (async (): Promise<BackendSelectableOptions> => {
      try {
        return await runOne(cleanModel, cwd)
      } finally {
        // Drain any coalesced latest-wins pending request sequentially (still strictly 1 process at a time).
        while (slot.pending !== undefined) {
          const next = slot.pending
          slot.pending = undefined
          const nextResult = await runOne(next.model, next.cwd)
          next.resolve(nextResult)
        }
        if (this.backendProbeSlots.get(initial.backend) === slot) {
          this.backendProbeSlots.delete(initial.backend)
        }
      }
    })()

    this.modelProbeInFlight.set(flightKey, run)
    try {
      return await run
    } finally {
      if (this.modelProbeInFlight.get(flightKey) === run) {
        this.modelProbeInFlight.delete(flightKey)
      }
    }
  }

  /** Snapshot of the connection report or released-chat catalog. Reading options never opens or wakes a chat. */
  chatOptions(chatId: string): ChatOptions {
    const entry = this.registry.get(chatId)
    if (!entry) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const backend = this.backendName(entry)
    if (this.backends.get(backend)?.protocol === 'codex') {
      return { backend, supported: false, canChange: false, reason: 'codex session-level switch is not available yet' }
    }
    const chat = this.live.get(chatId)
    if (!chat || chat.closing || chat.conn.processSettled) {
      const choices = this.choicesForBackend(backend)
      if (!choices) return { backend, supported: true, canChange: true, choicesUnknown: true, reason: 'released' }
      const override = this.reconnectOverrides.get(chatId)
      const botOverride = this.botOverrideFor(entry.botId, backend)
      const spec = this.backends.get(backend)
      const defaults = spec ? this.effectiveDefaultsFor(spec) : {}
      // 3-tier precedence: session override > bot override > backend effective default > reported default.
      const modelCurrent = override?.model ?? botOverride?.model ?? defaults.model ?? choices.model?.current
      // Share per-model effort resolution with `backendOptions` (D161): never leak another model's `'not-offered'`.
      const scoped = this.resolveModelScopedEffort(choices, modelCurrent, modelCurrent !== undefined)
      const effortCurrent = override?.effort ?? botOverride?.effort ?? defaults.effort
        ?? (scoped.effort && scoped.effort !== 'not-offered' ? scoped.effort.current : undefined)
      let projectedEffort: Selection | 'not-offered' | undefined
      if (scoped.effort === 'not-offered') {
        projectedEffort = 'not-offered'
      } else if (scoped.effort !== undefined) {
        projectedEffort = { ...scoped.effort, ...(effortCurrent === undefined ? {} : { current: effortCurrent }) }
      }
      // D163: When `scoped.known === false` (uncached model), keep `projectedEffort = undefined` strictly
      // aligned with `backendOptions` — NEVER borrow another model's options or `current` value.
      const projected: SessionChoices = {
        ...(choices.model ? { model: { ...choices.model, ...(modelCurrent === undefined ? {} : { current: modelCurrent }) } } : {}),
        ...(projectedEffort === undefined ? {} : { effort: projectedEffort }),
        ...(choices.effortId === undefined ? {} : { effortId: choices.effortId }),
      }
      return {
        ...projected,
        backend,
        supported: true,
        canChange: true,
        effortKnownForModel: scoped.known,
        reason: 'released',
      }
    }
    this.recordBackendChoices(chatId, chat.conn.sessionChoices)
    const reason = (chat.busy || this.starting.has(chatId)) ? 'running' : chat.changing ? 'changing' : undefined
    return { ...chat.conn.sessionChoices, backend, supported: true, canChange: !reason, ...(reason && { reason }) }
  }

  /**
   * On-demand best-effort probe for a released chat whose current model has no cached per-model
   * effort catalog yet (D161). Reuses `probeBackendModelOptions` (serialized, coalesced, negative-cached).
   */
  async probeChatOptions(chatId: string): Promise<ChatOptions> {
    const initial = this.chatOptions(chatId)
    if (initial.reason !== 'released' || initial.effortKnownForModel !== false) return initial
    const entry = this.registry.get(chatId)
    const model = initial.model?.current?.trim() || undefined
    if (entry === undefined || model === undefined) return initial
    await this.probeBackendModelOptions(initial.backend, model, entry.cwd)
    return this.chatOptions(chatId)
  }

  setChatModel(chatId: string, value: string): Promise<void> { return this.changeSelection(chatId, 'model', value) }
  setChatEffort(chatId: string, value: string): Promise<void> { return this.changeSelection(chatId, 'effort', value) }

  private async changeSelection(chatId: string, field: 'model' | 'effort', value: string): Promise<void> {
    this.assertLive()
    const state = this.chatOptions(chatId)
    if (state.reason === 'running') throw new Error(`chat ${chatId} is running; wait for the turn to finish`)
    if (state.reason === 'changing') throw new Error('a session setting change is in progress')
    if (!state.supported) throw new Error(state.reason ?? 'session-level settings are unavailable')
    if (state.reason === 'released') {
      if (!state.choicesUnknown) {
        const selection = state[field]
        if (!selection || selection === 'not-offered' || !selection.options.some(option => option.value === value)) {
          throw new Error(`backend does not offer ${field} "${value}" for this chat`)
        }
      } else {
        if (!value.trim()) throw new Error(`${field} must be a non-empty string`)
        if (field === 'effort') {
          const spec = this.backends.get(state.backend)
          const kind = spec ? effortKindFor({ protocol: spec.protocol, command: spec.specBase.command, args: spec.rawArgs }) : 'kiro'
          const invalid = validateBackendDefaultEffort(state.backend, value, kind)
          if (invalid !== undefined) throw new Error(invalid)
        }
      }
      const prior = this.reconnectOverrides.get(chatId) ?? {}
      if (field === 'model') {
        // D163: Drop any prior effort override that is unknown or unsupported on the newly chosen model.
        const choices = this.choicesForBackend(state.backend)
        const nextScoped = this.resolveModelScopedEffort(choices, value, true)
        const keepEffort = prior.effort !== undefined
          && nextScoped.known
          && nextScoped.effort !== undefined
          && nextScoped.effort !== 'not-offered'
          && nextScoped.effort.options.some(option => option.value === prior.effort)
        this.reconnectOverrides.set(chatId, { model: value, ...(keepEffort ? { effort: prior.effort } : {}) })
      } else {
        this.reconnectOverrides.set(chatId, { ...prior, [field]: value })
      }
      return
    }
    const selection = state[field]
    if (!selection || selection === 'not-offered' || !selection.options.some(option => option.value === value)) {
      throw new Error(`backend does not offer ${field} "${value}" for this chat`)
    }
    const chat = this.live.get(chatId)!
    if (!chat.conn.setSelection) throw new Error('session-level settings are unavailable')
    chat.changing = true
    this.clearIdleTimer(chat)
    try {
      await chat.conn.setSelection(field, value)
      if (chat.closing || this.live.get(chatId) !== chat) throw new Error(`chat ${chatId} was released during the setting change`)
      this.recordBackendChoices(chatId, chat.conn.sessionChoices)
      const prior = this.reconnectOverrides.get(chatId) ?? {}
      if (field === 'model') {
        const nextEffort = chat.conn.sessionChoices?.effort
        const keepEffort = prior.effort !== undefined && nextEffort !== undefined && nextEffort !== 'not-offered'
          && nextEffort.options.some(option => option.value === prior.effort)
        this.reconnectOverrides.set(chatId, { model: value, ...(keepEffort ? { effort: prior.effort } : {}) })
      } else {
        this.reconnectOverrides.set(chatId, { ...prior, effort: value })
      }
    } catch (error) {
      this.report(error)
      throw error
    } finally {
      chat.changing = false
      this.armIdle(chat)
    }
  }

  /** Start a fresh durable chat: new process, new remote session. */
  async start(cwd: string, signal?: AbortSignal, options: PoolStartOptions = {}): Promise<PooledChatInfo> {
    this.assertLive()
    // Fail loud at the earliest resolvable point, mirroring the official provider start.
    assertUsableCwd('acp-resume', 'chat cwd', cwd)
    const label = options.label?.trim() ?? ''
    const dispatch = this.opts.dispatch
    const botIdForRoute = options.botId?.trim() || undefined
    const explicitModelForRoute = botIdForRoute !== undefined
      ? (this.registry.getBot(botIdForRoute)?.model?.trim() || undefined)
      : undefined
    const routeOptions = explicitModelForRoute === undefined ? undefined : { explicitModel: explicitModelForRoute }
    const routed: DispatchRoute | Promise<DispatchRoute> = dispatch === undefined
      ? { backend: options.backend ?? DEFAULT_BACKEND }
      : dispatch.route !== undefined
        ? dispatch.route(options.backend, signal, routeOptions)
        : (() => {
            const picked = dispatch.select(options.backend, signal, routeOptions)
            return typeof picked === 'string' ? { backend: picked } : picked.then(backend => ({ backend }))
          })()
    const route = routed instanceof Promise ? await routed : routed
    const backend = route.backend
    this.assertLive()
    const backendSpec = this.backends.get(backend)
    if (backendSpec === undefined) throw new Error(`acp-resume: unknown backend ${backend}`)
    const ownerSessionId = options.ownerSessionId?.trim() ?? ''
    const botId = options.botId?.trim() ?? ''
    if (botId !== '') {
      if (options.direct !== true || ownerSessionId !== '') {
        throw new Error('acp-resume: bot chats must be ownerless direct workbench chats')
      }
      if (this.registry.getBot(botId) === undefined) {
        throw new Error(`acp-resume: unknown bot ${botId}`)
      }
    }
    const chatId = options.chatId ?? `chat-${randomUUID()}`
    if (options.chatId !== undefined && (!/^chat-[\w-]+$/.test(chatId) || this.registry.get(chatId) !== undefined || this.starting.has(chatId))) {
      throw new Error(`acp-resume: chat id ${chatId} is malformed or already in use`)
    }
    const now = Date.now()
    const controller = new AbortController()
    const mcpScope = options.direct === true && ownerSessionId !== ''
      ? { kind: 'companion' as const, chatId, ownerSessionId }
      : undefined
    const resolvedBotId = botId === '' ? undefined : botId
    const botOverride = this.botOverrideFor(resolvedBotId, backend)
    this.assertVariantMinVersion(backendSpec, this.resolveVariantFor(backendSpec, resolvedBotId))
    const resolvedSpawn = this.resolveSpawnSpec({ backend, ...(resolvedBotId === undefined ? {} : { botId: resolvedBotId }) })
    const opening = (async (): Promise<AcpConnection> => {
      const startupSignal = windowSignal(controller, signal)
      let conn: AcpConnection
      try {
        conn = await this.connect(backendSpec, cwd, { mode: 'new' }, startupSignal, 'start', mcpScope, botOverride, resolvedBotId)
      } catch (error: unknown) {
        this.opts.mainContextBridge?.revoke(chatId)
        if (!startupSignal.aborted && error instanceof AcpConnectionError && this.opts.dispatch !== undefined) {
          const isServiceMismatch = parseServiceVersionMismatch(error) !== undefined
          const needsLogin = !isServiceMismatch && backendSpec.protocol !== 'codex' && error.category === 'protocol' && error.jsonRpcCode === -32000 // ACP AuthRequired
          if (needsLogin || error.stage === 'initialize') {
            if (needsLogin) this.opts.dispatch.failure?.(backend, 'login-required')
            const action = needsLogin ? 'Sign in using the backend CLI, then open Right sidebar → ACP chats → Recheck backends next to Backend status (右侧栏 → ACP 会话 → 后端状态旁的「重新检测后端」).'
              : 'Retry this backend, or open Right sidebar → ACP chats → Recheck backends next to Backend status (右侧栏 → ACP 会话 → 后端状态旁的「重新检测后端」) for diagnostics.'
            throw new Error(`${error.message}\nBackend ${backend} did not open a session. ${action}`, { cause: error })
          }
        }
        throw error
      }
      if (this.disposed) {
        this.opts.mainContextBridge?.revoke(chatId)
        await this.discard(conn, 'acp-resume: pool already disposed')
      }
      if (controller.signal.aborted) {
        this.opts.mainContextBridge?.revoke(chatId)
        await this.discard(conn, `acp-resume: chat ${chatId} was released before it started`)
      }
      try {
        this.registry.upsert({
          chatId,
          remoteSessionId: conn.remoteSessionId,
          cwd,
          ...(label === '' ? {} : { label }),
          ...(ownerSessionId === '' ? {} : { ownerSessionId }),
          backend,
          ...(options.direct === true ? { direct: true as const } : {}),
          ...(botId === '' ? {} : { botId }),
          command: resolvedSpawn.command,
          args: [...resolvedSpawn.args],
          lastActive: now,
          sessionStartedAt: now,
        })
      } catch (error: unknown) {
        // Not tracked yet: without this dispose the child would be an orphan no close or teardown reaches.
        this.opts.mainContextBridge?.revoke(chatId)
        await this.disposeQuietly(conn)
        throw error
      }
      this.track(chatId, conn, botOverride)
      return conn
    })()
    this.starting.set(chatId, { promise: opening, controller })
    let conn: AcpConnection
    try {
      conn = await opening
    } catch (error: unknown) {
      this.assertLive()
      throw error
    } finally {
      this.starting.delete(chatId)
    }
    this.assertLive()
    const fallbackNotice = route.fallbackFrom === undefined ? undefined : this.fallbackNotice(route.fallbackFrom, backend)
    return { chatId, remoteSessionId: conn.remoteSessionId, cwd, ...(label === '' ? {} : { label }), ...(ownerSessionId === '' ? {} : { ownerSessionId }), backend, backendDisplay: this.displayBackend(backend), backendCount: this.backends.size, active: true, lastActive: now, steer: this.steerSupportFor(chatId, backend), ...(options.direct === true ? { direct: true as const } : {}), ...(botId === '' ? {} : { botId }), ...(this.isMainContextUnavailable(chatId, options.direct === true, ownerSessionId === '' ? undefined : ownerSessionId, true) ? { mainContextUnavailable: true as const } : {}), ...(fallbackNotice === undefined ? {} : { fallbackNotice }) }
  }

  /**
   * The fixed model- and user-facing sentence for a fallback (D31, 2026-11-25):
   * `kiro-cli was not found; this chat uses codex (read-only)`. `(read-only)`
   * appears for a Codex backend whose sandbox is read-only (the auto-discovered
   * one always is); the missing command is the replaced backend's basename.
   */
  private fallbackNotice(from: string, backend: string): string {
    const spec = this.backends.get(backend)
    const readOnly = spec?.protocol === 'codex' && (spec.codex?.sandbox ?? 'read-only') === 'read-only'
    return `${this.displayBackend(from)} was not found; this chat uses ${backend}${readOnly ? ' (read-only)' : ''}`
  }

  /**
   * Send one message to a durable chat, reconnecting through `session/load`
   * when no live process exists. A `session/load` rejection proving the saved session missing,
   * or a prior run of three settled `error` turns in this pool instance,
   * answers from a FRESH remote session (`freshSession: true`); any other
   * reconnect failure rejects and keeps the saved remote session id.
   * Rejects while another prompt on the same chat is in flight, and rejects
   * an already-aborted signal without touching the chat's connection. The
   * in-flight claim is taken synchronously within this call (before its first
   * await) unless a release of the chat is already underway.
   */
  async send(chatId: string, message: string, signal?: AbortSignal, hooks: PoolSendHooks = {}): Promise<PoolSendResult> {
    this.assertLive()
    if (isAborted(signal)) throw new Error('acp-resume: send aborted before it started')
    const initialEntry = this.registry.get(chatId)
    if (initialEntry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const initialLive = this.live.get(chatId)
    if (initialLive?.changing) throw new Error(`chat ${chatId} is changing session settings; try again when it finishes`)
    if (initialLive?.busy === true || this.starting.has(chatId) || this.sendClaims.has(chatId)) {
      throw new Error(`acp-resume: chat ${chatId} already has a prompt in flight. ${BUSY_TURN_GUIDANCE} ${IN_FLIGHT_STEER_HINT}`)
    }
    // D113 A3: Claim single-flight synchronously BEFORE any `await` (including `closing`,
    // `processSettled`, or `dirtyMcpChats` refresh close) so concurrent `send()` or
    // `approveGroupHandoff()` -> `assertSendable()` can NEVER penetrate the refresh window.
    this.sendClaims.add(chatId)
    this.deferredPostTurnDrainByChat.delete(chatId)
    let afterReleaseClaim: (() => void) | undefined
    try {
      return await this.sendClaimed(chatId, message, signal, hooks, fn => { afterReleaseClaim = fn })
    } catch (error: unknown) {
      // D169: If `sendClaimed` fails BEFORE entering the prompt try/finally (e.g. reconnect/spawn error during drain),
      // circuit-break any remaining queued sends immediately so they never stay stuck and fire out-of-order later.
      if (!this.disposed && (this.queuedSendsByChat.get(chatId)?.length ?? 0) > 0) {
        this.dropQueuedSends(chatId, isAborted(signal) ? 'turn-aborted' : 'turn-error')
      }
      throw error
    } finally {
      this.sendClaims.delete(chatId)
      afterReleaseClaim?.()
    }
  }

  private async sendClaimed(
    chatId: string,
    message: string,
    signal?: AbortSignal,
    hooks: PoolSendHooks = {},
    onAfterReleaseClaim?: (fn: () => void) => void,
  ): Promise<PoolSendResult> {
    let entry: RegistryEntry | undefined
    let existing: LiveChat | undefined
    for (;;) {
      this.assertLive()
      if (isAborted(signal)) throw new Error('acp-resume: send aborted before it started')
      entry = this.registry.get(chatId)
      if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
      existing = this.live.get(chatId)
      if (existing?.changing) throw new Error(`chat ${chatId} is changing session settings; try again when it finishes`)
      if (existing?.busy === true || this.starting.has(chatId)) {
        throw new Error(`acp-resume: chat ${chatId} already has a prompt in flight. ${BUSY_TURN_GUIDANCE} ${IN_FLIGHT_STEER_HINT}`)
      }
      if (existing?.closing !== undefined) {
        // A release is underway: let it finish while holding `sendClaims`, then re-check.
        await existing.closing.catch(() => undefined)
        continue
      }
      if (existing?.conn.processSettled === true) {
        // The process already exited: release the dead connection while holding `sendClaims`.
        await this.close(chatId).catch((error: unknown) => { this.report(error) })
        continue
      }
      if (existing !== undefined && this.dirtyMcpChats.delete(chatId)) {
        // Deferred MCP refresh from a prior membership change (1.9.4 P0 Rev 3 / D113 B4):
        // refresh cleanly while holding `sendClaims`; use faster EOF grace when confirmed idle without background work.
        this.clearDirtyMcpTimer(existing)
        const fastIdle = !existing.busy && !this.hasRecentOutOfTurnActivity(existing) && existing.hasBackgroundWorkFlag !== true
        await this.close(chatId, fastIdle ? { eofGraceMs: FAST_IDLE_MCP_REFRESH_EOF_GRACE_MS } : undefined)
          .catch((error: unknown) => { this.report(error) })
        continue
      }
      break
    }

    let freshSession = false
    let rebuiltSession = false
    let freshSessionReason: FreshSessionReason | undefined
    if (existing !== undefined && entry.remoteSessionId !== '') {
      // D119: Even when a warm process is still alive, changing a Bot's launch variant without
      // resetting the session must refuse cleanly rather than silently running on the old runtime.
      this.assertSameAgent(entry)
    }
    if (existing === undefined) {
      const sendBackend = this.backendFor(entry)
      this.assertVariantMinVersion(sendBackend, this.resolveVariantFor(sendBackend, entry.botId))
      if (entry.remoteSessionId !== '') {
        try {
          this.assertSameAgent(entry)
        } catch (error: unknown) {
          this.logReconnectFailed(chatId, message, error)
          throw error
        }
      }
      const released = `acp-resume: chat ${chatId} was released before the prompt started`
      // Claim the open window BEFORE awaiting: a concurrent send on this chat
      // must be rejected above, not leak a second connection.
      const reconnectStartedAt = Date.now()
      const controller = new AbortController()
      const reconnect = (async (): Promise<{ readonly freshSessionReason: FreshSessionReason | undefined; readonly rebuilt: boolean }> => {
        const forceFresh = (this.consecutiveErrorTurns.get(chatId) ?? 0) >= CONSECUTIVE_ERROR_FRESH_SESSION_THRESHOLD
        const opened = await this.reopen(entry, windowSignal(controller, signal), forceFresh)
        if (this.disposed) await this.discard(opened.conn, 'acp-resume: pool already disposed')
        if (controller.signal.aborted) await this.discard(opened.conn, released)
        const current = this.registry.get(chatId)
        if (current === undefined) await this.discard(opened.conn, `acp-resume: chat ${chatId} was removed while reconnecting`)
        else if (opened.rebuilt === true) {
          const rebuiltAt = Date.now()
          const rebuiltSpec = this.resolveSpawnSpec(current)
          try {
            this.registry.upsert({
              ...current,
              command: rebuiltSpec.command,
              args: [...rebuiltSpec.args],
              remoteSessionId: opened.conn.remoteSessionId,
              sessionStartedAt: rebuiltAt,
              lastActive: rebuiltAt,
            })
          } catch (error: unknown) {
            await this.disposeQuietly(opened.conn)
            throw error
          }
          this.sessionTitles.delete(chatId)
          this.lastMemoryVersionByChat.delete(chatId)
          this.lastGroupRulesVersionByChat.delete(chatId)
        } else if (opened.freshSessionReason !== undefined) {
          const freshAt = Date.now()
          try {
            this.registry.upsert({ ...current, remoteSessionId: opened.conn.remoteSessionId, sessionStartedAt: freshAt, lastActive: freshAt })
          } catch (error: unknown) {
            // Same orphan guard as start(); the registry keeps the old remote session id.
            await this.disposeQuietly(opened.conn)
            throw error
          }
          this.sessionTitles.delete(chatId)
          this.latestUsageByChat.delete(chatId)
          this.lastSettledUsageByChat.delete(chatId)
          this.lastCompactedAtByChat.delete(chatId)
          this.lastMemoryVersionByChat.delete(chatId)
          this.lastGroupRulesVersionByChat.delete(chatId)
          this.logEntry(chatId, {
            kind: 'event',
            event: opened.freshSessionReason === 'load-rejected' ? 'session-lost' : 'session-reset-after-errors',
            at: freshAt,
            ...(opened.lost === undefined ? {} : { error: opened.lost.message }),
          })
        }
        this.track(chatId, opened.conn, this.botOverrideFor(entry.botId, this.backendName(entry)))
        return { freshSessionReason: opened.freshSessionReason, rebuilt: opened.rebuilt === true }
      })()
      this.starting.set(chatId, {
        promise: reconnect,
        controller,
        ...(hooks.groupId === undefined ? {} : { groupId: hooks.groupId }),
        startedAt: reconnectStartedAt,
        ...(hooks.inReplyToSeq === undefined ? {} : { inReplyToSeq: hooks.inReplyToSeq }),
      })
      try {
        const openedResult = await reconnect
        freshSessionReason = openedResult.freshSessionReason
        freshSession = freshSessionReason !== undefined
        rebuiltSession = openedResult.rebuilt
      } catch (error: unknown) {
        // A teardown-aborted window reports the teardown, not the startup race's abort text.
        this.assertLive()
        if (controller.signal.aborted && !isAborted(signal)) throw new Error(released, { cause: error })
        const diagnosed = await this.diagnoseLingeeRuntimeFailure(
          { backend: this.backendName(entry), ...(entry.botId === undefined ? {} : { botId: entry.botId }), cwd: entry.cwd },
          error,
        ).catch(() => undefined)
        const finalError = diagnosed ?? error
        this.logReconnectFailed(chatId, message, finalError)
        throw finalError
      } finally {
        this.starting.delete(chatId)
      }
      this.assertLive()
      if (freshSessionReason !== undefined && hooks.onFreshSession !== undefined) {
        try { hooks.onFreshSession(freshSessionReason) } catch { /* an observer cannot break the send */ }
      }
    }

    const chat = this.live.get(chatId)
    if (chat === undefined || chat.closing !== undefined) {
      throw new Error(`acp-resume: chat ${chatId} was released before the prompt started`)
    }
    const conn = chat.conn
    // D119 Phase 2: Post-connect image gate catches cold backends whose handshake first reveals `image: false`.
    if (hooks.imageBlocks !== undefined && hooks.imageBlocks.length > 0 && !this.supportsImagesFor(entry)) {
      throw new GroupImageUnsupportedBackendError(chatId, this.backendName(entry), this.displayNameForMember(entry))
    }
    // D123 Decision #3: Post-connect file-attachment gate catches cold backends reporting `embeddedContext: false`.
    if (hooks.fileBlocks !== undefined && hooks.fileBlocks.length > 0 && !this.supportsFilesFor(entry)) {
      throw new GroupFileUnsupportedBackendError(chatId, this.backendName(entry), this.displayNameForMember(entry))
    }
    this.flushOutOfTurnActivity(chatId, chat)
    this.clearDirtyMcpTimer(chat)
    chat.outOfTurnWindowStart = undefined
    chat.outOfTurnLastActivityAt = undefined
    chat.outOfTurnNoticeCount = 0
    chat.outOfTurnCapHit = undefined
    chat.hasBackgroundWorkFlag = false
    chat.outOfTurnGroupId = hooks.groupId ?? this.registry.groupOfChat(chatId)?.id
    chat.busy = true
    this.clearIdleTimer(chat)
    this.disarmGroupIdleTimers(chatId)
    this.opts.mainContextBridge?.resetTurnWriteBudget(chatId)
    const startedAt = Date.now()
    const inFlight: InFlightTurn = {
      chatId,
      message,
      startedAt,
      ...(hooks.groupId === undefined ? {} : { groupId: hooks.groupId }),
      ...(hooks.inReplyToSeq === undefined ? {} : { inReplyToSeq: hooks.inReplyToSeq }),
      ...(hooks.handoffFromName === undefined ? {} : { handoffFromName: hooks.handoffFromName }),
      ...(hooks.handoffRootPostSeq === undefined ? {} : { handoffRootPostSeq: hooks.handoffRootPostSeq }),
      ...(hooks.userPostSeq === undefined ? {} : { userPostSeq: hooks.userPostSeq }),
    }
    chat.inFlight = inFlight
    chat.inFlightLastActivityAt = startedAt
    chat.steeredGroupReply = undefined
    chat.jobText = hooks.onText
    const timeline = new TurnTimeline()
    chat.timeline = timeline
    try { hooks.onTurnStarted?.() } catch { /* an observer cannot break the send */ }
    const promptBlocks: AcpContentBlock[] = []
    const isNewRemoteSession = freshSession || rebuiltSession
    const hasPriorTurn = !isNewRemoteSession && ((entry.turnCount ?? 0) > 0 || this.turnLog.read(chatId).some(e => e.kind === 'turn'))
    let pendingDeliveredMemoryVersion: number | undefined
    if (entry.botId !== undefined) {
      const memVersion = this.botMemory.versionOf(entry.botId)
      const prevVersion = this.lastMemoryVersionByChat.get(chatId)
      // Versions are epoch-ms (write time, or file mtime after a restart), so with no in-memory record yet
      // (first turn since the host started) the memory changed iff it was written after this chat's last prompt.
      const memoryChanged = prevVersion !== undefined
        ? prevVersion !== memVersion
        : (hasPriorTurn && memVersion > this.lastPromptAt(chatId, entry))
      if (!hasPriorTurn || memoryChanged) {
        const bot = this.registry.getBot(entry.botId)
        if (bot !== undefined) {
          const memoryDoc = this.botMemory.readDoc(bot.id)
          promptBlocks.push(...buildBotContextResources({
            bot,
            memory: this.botMemory.read(bot.id),
            memoryDoc,
          }))
        }
      }
      pendingDeliveredMemoryVersion = memVersion
    }
    let pendingDeliveredGroupRulesVersion: number | undefined
    if (hooks.groupId !== undefined) {
      const rulesUri = `dsh://group/${hooks.groupId}/rules`
      const alreadyHasRules = (hooks.contextResources ?? []).some(
        b => b.type === 'resource' && 'uri' in b.resource && b.resource.uri === rulesUri,
      )
      const group = this.registry.getGroup(hooks.groupId)
      if (!alreadyHasRules && group !== undefined) {
        const hasGroupMcp = this.hasLiveGroupMcp(chatId, entry, hooks.groupId)
        const fallbackRules = this.maybeGroupRulesFallbackResource(
          group,
          entry,
          this.buildGroupPeers(group),
          hasGroupMcp,
          this.groupTasks.summarizePulse(group.id, chatId),
        )
        if (fallbackRules !== undefined) {
          promptBlocks.push(fallbackRules)
        }
      }
      // D189 + D190 M1: Inject human-authored read-only Group Agreements (`dsh://group/<id>/agreements`):
      // - Whenever this process has no delivery record for `chatId` and the group has agreements (covers new
      //   members, standalone chats taken over into the group, reset/rebuilt sessions, and post-restart recovery),
      // - Whenever agreements changed or were cleared since the last successful delivery (or post-restart clear
      //   newer than `lastPromptAt`).
      // Delivery is committed ONLY after this turn settles cleanly (`stopReason === 'completed'`).
      if (group !== undefined) {
        const rulesVersion = group.groupRulesUpdatedAt ?? (group.groupRules !== undefined ? group.updatedAt : 0)
        const prevRulesVersion = this.lastGroupRulesVersionByChat.get(chatId)
        const hasRules = group.groupRules !== undefined
        const rulesChanged = prevRulesVersion !== undefined
          ? prevRulesVersion !== rulesVersion
          : (hasRules || (hasPriorTurn && rulesVersion > 0 && rulesVersion > this.lastPromptAt(chatId, entry)))
        const shouldInjectAgreements = (!hasPriorTurn && hasRules) || rulesChanged
        if (shouldInjectAgreements) {
          const agreementsBlock = buildGroupAgreementsResource(group, {
            cleared: !hasRules && rulesChanged,
          })
          if (agreementsBlock !== undefined) {
            promptBlocks.push(agreementsBlock)
          }
        }
        pendingDeliveredGroupRulesVersion = rulesVersion
      }
    }
    if (hooks.contextResources !== undefined && hooks.contextResources.length > 0) {
      promptBlocks.push(...hooks.contextResources)
    }
    // D100 A4: User prompt text block stays 100% pure — never prepend background strings onto user text.
    promptBlocks.push({ type: 'text', text: message })
    if (hooks.imageBlocks !== undefined && hooks.imageBlocks.length > 0) {
      promptBlocks.push(...hooks.imageBlocks)
    }
    if (hooks.fileBlocks !== undefined && hooks.fileBlocks.length > 0) {
      promptBlocks.push(...hooks.fileBlocks)
    }
    let caughtTurnError: unknown
    let settledStopReason: string | undefined
    try {
      // 1.9.3: When a Bot's model/effort was edited after this live session opened, apply the updated Bot
      // preference before the next turn unless this specific chat already has a per-session override.
      if (existing !== undefined && entry.botId !== undefined) {
        await this.syncBotSettingsOnLiveChat(chatId, entry, chat, signal)
      }
      const turnPromise = conn.prompt(
        promptBlocks,
        signal ?? new AbortController().signal,
        chat,
        hooks.permissionResolver,
        chat,
      )
      chat.busyPromise = turnPromise
      const turn = await turnPromise
      // Re-read: a purge during the turn must not be resurrected by this update.
      const current = this.registry.get(chatId)
      const settledAt = Date.now()
      const output = blockText(turn.output)
      if (current !== undefined) {
        this.registry.upsert(settledEntry(current, turn.stopReason, message, settledAt))
        this.recordSettledTurn(chatId, turn.stopReason)
      } else {
        this.consecutiveErrorTurns.delete(chatId)
      }
      const failureKind = turn.stopReason === 'error' ? turn.failureKind : undefined
      // A thought still open at settle ends at the turn's settle time (D59).
      timeline.settle(settledAt)
      const structured = timeline.snapshot()
      if (turn.stopReason === 'completed') {
        chat.hasBackgroundWorkFlag = detectUnsettledBackgroundWork(structured.blocks)
        if (pendingDeliveredMemoryVersion !== undefined) {
          // Only advance memory version if it was not already moved forward during this turn (e.g. `write_own_memory`).
          const curRecorded = this.lastMemoryVersionByChat.get(chatId)
          if (curRecorded === undefined || curRecorded < pendingDeliveredMemoryVersion) {
            this.lastMemoryVersionByChat.set(chatId, pendingDeliveredMemoryVersion)
          }
        }
        if (pendingDeliveredGroupRulesVersion !== undefined) {
          this.lastGroupRulesVersionByChat.set(chatId, pendingDeliveredGroupRulesVersion)
        }
      }
      const prevSettledUsage = freshSession ? undefined : this.lastSettledUsageFor(chatId)
      const toolCallCount = structured.blocks.filter(b => b.kind === 'tool').length
      const hasCompactionBlock = structured.blocks.some(b => b.kind === 'compaction')
      const compacted = (hasCompactionBlock || isContextCompactedDrop(prevSettledUsage, structured.usage))
        ? true as const
        : undefined
      if (structured.usage !== undefined) {
        this.latestUsageByChat.set(chatId, structured.usage)
        this.lastSettledUsageByChat.set(chatId, structured.usage)
      }
      if (compacted === true) {
        this.lastCompactedAtByChat.set(chatId, settledAt)
      }
      const changedFiles = extractChangedFilesFromBlocks(structured.blocks, entry.cwd)
      let lastTextBlock: string | undefined
      for (let i = structured.blocks.length - 1; i >= 0; i -= 1) {
        const b = structured.blocks[i]
        if (b !== undefined && b.kind === 'text' && b.text.trim() !== '') {
          lastTextBlock = b.text
          break
        }
      }
      const finalText = lastTextBlock !== undefined && lastTextBlock.trim() !== output.trim()
        ? lastTextBlock
        : undefined
      const hasStandaloneUserPost = hooks.userPostSeq !== undefined
      this.logEntry(chatId, {
        kind: 'turn',
        startedAt,
        at: settledAt,
        message: hasStandaloneUserPost ? '' : message,
        output,
        stopReason: turn.stopReason,
        freshSession,
        ...(hooks.userPostSeq === undefined ? {} : { userPostSeq: hooks.userPostSeq }),
        ...(turn.diagnostic === undefined ? {} : { diagnostic: turn.diagnostic }),
        ...(failureKind === undefined ? {} : { failureKind }),
        ...(structured.blocks.length === 0 ? {} : { blocks: structured.blocks }),
        ...(structured.truncated ? { blocksTruncated: true as const } : {}),
        ...(structured.omitted === undefined ? {} : { blocksOmitted: structured.omitted }),
        ...(structured.plan === undefined ? {} : { plan: structured.plan }),
        ...(structured.usage === undefined ? {} : { usage: structured.usage }),
        ...(!hasStandaloneUserPost && hooks.images !== undefined && hooks.images.length > 0 ? { images: hooks.images } : {}),
        ...(!hasStandaloneUserPost && hooks.files !== undefined && hooks.files.length > 0 ? { files: hooks.files } : {}),
      })
      // D101-A: If a Group Room steered this originally 1:1 turn mid-flight, persist its settled reply to that room log.
      const steeredOnSettle = this.takeSteeredGroupReply(chat)
      if (steeredOnSettle !== undefined) {
        const steeredActivities = this.takeTurnActivities(chatId)
        this.activeRoomPostSeqByChat.delete(chatId)
        if (this.registry.getGroup(steeredOnSettle.groupId) !== undefined) {
          const turnEntries = this.turnLog.read(chatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          this.appendGroupReplySafe(steeredOnSettle.groupId, {
            kind: 'reply',
            at: settledAt,
            inReplyToSeq: steeredOnSettle.inReplyToSeq,
            chatId,
            ...(steeredOnSettle.botId === undefined ? {} : { botId: steeredOnSettle.botId }),
            authorName: steeredOnSettle.authorName,
            cwd: steeredOnSettle.cwd,
            turnSeq,
            output,
            ...(finalText === undefined ? {} : { finalText }),
            stopReason: turn.stopReason,
            durationMs: Math.max(0, settledAt - startedAt),
            ...(turn.stopReason === 'error' ? { error: failureKind ?? 'error' } : {}),
            ...(steeredActivities.length > 0 ? { activities: steeredActivities } : {}),
            ...(changedFiles.length > 0 ? { changedFiles } : {}),
            ...(toolCallCount > 0 ? { toolCallCount } : {}),
            ...(structured.usage === undefined ? {} : { usage: structured.usage }),
            ...(compacted === true ? { compacted: true as const } : {}),
            ...(freshSession ? { freshSession: true as const } : {}),
          })
        }
      }
      // A cancelled turn leaves the connection's stream state indeterminate: ACP
      // updates carry no turn identity, so a late chunk from the cancelled turn
      // would pollute the next turn on the SAME connection. A failed turn usually
      // means a dead or broken child. The official one-shot answers both with
      // process teardown; the pool does the same and lets the next send rebuild
      // context through session/load. The turn result outranks a teardown failure.
      if (turn.stopReason === 'aborted' || turn.stopReason === 'error') {
        await this.close(chatId).catch((error: unknown) => { this.report(error) })
      }
      settledStopReason = turn.stopReason
      return {
        chatId,
        remoteSessionId: conn.remoteSessionId,
        output,
        stopReason: turn.stopReason,
        freshSession,
        freshSessionReason,
        diagnostic: turn.diagnostic,
        ...(failureKind === undefined ? {} : { failureKind }),
        ...(changedFiles.length > 0 ? { changedFiles } : {}),
        ...(toolCallCount > 0 ? { toolCallCount } : {}),
        ...(finalText === undefined ? {} : { finalText }),
        ...(structured.usage === undefined ? {} : { usage: structured.usage }),
        ...(compacted === true ? { compacted: true as const } : {}),
      }
    } catch (turnError: unknown) {
      caughtTurnError = turnError
      throw turnError
    } finally {
      const steeredOnError = this.takeSteeredGroupReply(chat)
      if (steeredOnError !== undefined) {
        if (this.registry.getGroup(steeredOnError.groupId) !== undefined) {
          const turnEntries = this.turnLog.read(chatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          const now = Date.now()
          const errorDetails = caughtTurnError !== undefined
            ? classifyStartErrorDetails(caughtTurnError, caughtTurnError instanceof AcpConnectionError ? caughtTurnError.stage : undefined)
            : undefined
          this.appendGroupReplySafe(steeredOnError.groupId, {
            kind: 'reply',
            at: now,
            inReplyToSeq: steeredOnError.inReplyToSeq,
            chatId,
            ...(steeredOnError.botId === undefined ? {} : { botId: steeredOnError.botId }),
            authorName: steeredOnError.authorName,
            cwd: steeredOnError.cwd,
            turnSeq,
            output: '',
            stopReason: 'error',
            durationMs: Math.max(0, now - startedAt),
            error: 'turn-failed',
            ...(errorDetails === undefined ? {} : { errorDetails }),
          })
        }
      }
      this.recordBackendChoices(chatId, chat.conn.sessionChoices)
      chat.turnsOnConnection += 1
      chat.busy = false
      chat.busyPromise = undefined
      chat.jobText = undefined
      if (chat.inFlight?.startedAt === startedAt) {
        chat.inFlight = undefined
        chat.inFlightLastActivityAt = undefined
      }
      if (chat.timeline === timeline) chat.timeline = undefined
      chat.buffer?.settle()
      chat.buffer = undefined
      const pendingQueuedCount = this.queuedSendsByChat.get(chatId)?.length ?? 0
      // D169: `max-tokens` and `refusal` leave the session healthy (unlike `error`/`aborted`), so continue draining queued sends.
      const isNormalQueuedSettle = settledStopReason === 'completed'
        || settledStopReason === 'max-tokens'
        || settledStopReason === 'refusal'
      const canDrainQueued = pendingQueuedCount > 0 && isNormalQueuedSettle && !this.disposed
      if (pendingQueuedCount > 0 && !canDrainQueued) {
        if (this.disposed) {
          this.queuedSendsByChat.delete(chatId)
        } else {
          this.dropQueuedSends(chatId, settledStopReason === 'aborted' ? 'turn-aborted' : 'turn-error')
        }
      }
      if (canDrainQueued) {
        if (this.dirtyMcpChats.has(chatId) && this.live.get(chatId) === chat && chat.closing === undefined) {
          this.dirtyMcpChats.delete(chatId)
          if (this.registry.groupOfChat(chatId) === undefined) {
            this.dropQueuedSends(chatId, 'member-removed')
            void this.close(chatId).catch((error: unknown) => { this.report(error) })
          } else {
            // D168 / D183 M2: Complete dirtyMcpChats rotation BEFORE dispatching the next queued send (and before armIdle).
            const runRotateDrain = () => { void this.rotateDirtyMcpThenDrainQueue(chatId) }
            const scheduleDrain = hooks.deferQueueDrain === true
              ? () => { this.deferredPostTurnDrainByChat.set(chatId, runRotateDrain) }
              : runRotateDrain
            if (onAfterReleaseClaim !== undefined) onAfterReleaseClaim(scheduleDrain)
            else queueMicrotask(scheduleDrain)
          }
        } else {
          if (this.dirtyCodexContextChats.delete(chatId) && this.live.get(chatId) === chat && chat.closing === undefined) {
            this.injectCodexGroupContext(chatId, chat)
          }
          // D168 / D183 M2: Dispatch head of explicit deferred queue AFTER `sendClaims.delete(chatId)` and (for group turns)
          // AFTER `appendGroupReplySafe` + `evaluateAutoApproveForSettledTurn` complete.
          const runDrain = () => { void this.drainNextQueuedSend(chatId) }
          const scheduleDrain = hooks.deferQueueDrain === true
            ? () => { this.deferredPostTurnDrainByChat.set(chatId, runDrain) }
            : () => { queueMicrotask(runDrain) }
          if (onAfterReleaseClaim !== undefined) onAfterReleaseClaim(scheduleDrain)
          else scheduleDrain()
        }
      } else if (this.dirtyMcpChats.has(chatId) && !this.disposed && this.live.get(chatId) === chat && chat.closing === undefined) {
        if (this.registry.groupOfChat(chatId) === undefined) {
          // Member removed or group dissolved: enforce security boundary immediately.
          this.dirtyMcpChats.delete(chatId)
          void this.close(chatId).catch((error: unknown) => { this.report(error) })
        } else if (this.hasOpenOutOfTurnWindow(chat) || (chat.hasBackgroundWorkFlag === true && chat.outOfTurnCapHit !== true)) {
          // D110 B2 / D117 Phase 3b: member either has an open uncapped out-of-turn window OR launched a
          // background/daemon task this turn (e.g. agy IsDaemon whose first out-of-turn frame arrives +20~40s later) —
          // defer membership-change close until idle expiry (30 min) or 2h cap instead of cutting off at 200ms!
          this.armIdle(chat)
          this.armGroupIdleTimersIfQuiet(chatId)
        } else {
          // 1.9.4 P0 (Rev 3): allow a brief settle grace so an immediate post-settle out-of-turn wake
          // cancels the close; otherwise rotate cleanly so fresh MCP applies on next turn.
          this.scheduleDirtyMcpSettleClose(chatId, chat)
          this.armIdle(chat)
          this.armGroupIdleTimersIfQuiet(chatId)
        }
      } else {
        if (this.dirtyCodexContextChats.delete(chatId) && !this.disposed && this.live.get(chatId) === chat && chat.closing === undefined) {
          this.injectCodexGroupContext(chatId, chat)
        }
        if (!this.disposed) {
          this.armIdle(chat)
          this.armGroupIdleTimersIfQuiet(chatId)
        }
      }
    }
  }

  /**
   * Synchronous preflight with the same verdicts {@link send} reaches before
   * it claims the chat: throws when the pool is disposed, the chat is unknown,
   * a prompt is already in flight on it, or (for a released chat) its record
   * belongs to another agent command. Lets a caller refuse a send before
   * committing to background work.
   */
  assertSendable(chatId: string): void {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const existing = this.live.get(chatId)
    if (existing?.busy === true || this.starting.has(chatId) || this.sendClaims.has(chatId)) {
      throw new Error(`acp-resume: chat ${chatId} already has a prompt in flight. ${BUSY_TURN_GUIDANCE} ${IN_FLIGHT_STEER_HINT}`)
    }
    // D93: the same refusal send() makes; checked here so a caller that does not await send() cannot lose the message.
    if (existing?.changing) throw new Error(`chat ${chatId} is changing session settings; try again when it finishes`)
    if (entry.remoteSessionId !== '') this.assertSameAgent(entry)
    // D134 / D139: Check variant minVersion synchronously so version-gate mismatches reject immediately with exact guidance.
    const sendBackend = this.backendFor(entry)
    this.assertVariantMinVersion(sendBackend, this.resolveVariantFor(sendBackend, entry.botId))
  }

  /**
   * Queue a steering message into the chat's in-flight turn. Needs a live
   * connection with a turn in flight; it neither claims the chat nor relaxes
   * D6 single-flight on `send()`, delegating to the connection's steer
   * transport (`_session/steer`, agy concurrent `session/prompt` handoff, or
   * Codex `turn/steer`). Several steers may be sent while a turn runs.
   * @throws when the pool is disposed, the chat is unknown, or no turn is in
   *   flight; {@link AcpSteerUnsupportedError} when the backend does not support steering.
   */
  async steer(
    chatId: string,
    message: string,
    options?: {
      readonly images?: readonly GroupPostImage[]
      readonly files?: readonly GroupPostFile[]
      readonly extraBlocks?: readonly AcpContentBlock[]
    },
  ): Promise<AcpSteerResult> {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const chat = this.live.get(chatId)
    if (chat === undefined || !chat.busy || chat.closing !== undefined) {
      throw new Error(`acp-resume: chat ${chatId} has no turn in flight, so there is nothing to steer; use send instead`)
    }
    const backendName = this.backendName(entry)
    const backendDisplay = this.displayBackend(backendName)
    const memberName = this.displayNameForMember(entry)
    const extraBlocks: AcpContentBlock[] = []
    if (options?.images !== undefined && options.images.length > 0) {
      if (!this.supportsImagesFor(entry)) {
        throw new GroupImageUnsupportedBackendError(chatId, backendName, memberName)
      }
      if (!this.steerSupportsBlocksFor(chatId, backendName)) {
        throw new GroupImageSteerUnsupportedError(chatId, memberName, backendDisplay)
      }
      const group = this.groupOfChat(chatId)
      const loaded = group !== undefined
        ? this.loadGroupImageBlocks(group.id, options.images)
        : this.prepareDirectImageSend(chatId, options.images)
      extraBlocks.push(...loaded.blocks)
    }
    if (options?.files !== undefined && options.files.length > 0) {
      if (!this.supportsFilesFor(entry)) {
        throw new GroupFileUnsupportedBackendError(chatId, backendName, memberName)
      }
      if (!this.steerSupportsBlocksFor(chatId, backendName)) {
        throw new GroupFileSteerUnsupportedError(chatId, memberName, backendDisplay)
      }
      const group = this.groupOfChat(chatId)
      const loaded = group !== undefined
        ? this.loadGroupFileBlocks(group.id, options.files)
        : this.prepareDirectFileSend(chatId, options.files)
      extraBlocks.push(...loaded.blocks)
    }
    if (options?.extraBlocks !== undefined && options.extraBlocks.length > 0) {
      if (!this.steerSupportsBlocksFor(chatId, backendName)) {
        const hasImg = options.extraBlocks.some(b => b.type === 'image')
        if (hasImg) throw new GroupImageSteerUnsupportedError(chatId, memberName, backendDisplay)
        throw new GroupFileSteerUnsupportedError(chatId, memberName, backendDisplay)
      }
      extraBlocks.push(...options.extraBlocks)
    }
    let result: AcpSteerResult
    try {
      result = extraBlocks.length > 0
        ? await chat.conn.steer(message, extraBlocks)
        : await chat.conn.steer(message)
    } catch (error: unknown) {
      // D171 / D173: remember the rejection for this chat only, so its later sends queue without trying again.
      if (error instanceof AcpSteerUnsupportedError) {
        this.steerLearned.set(chatId, 'unsupported')
      }
      throw error
    }
    if (result.queued) this.steerLearned.set(chatId, 'supported')
    const steerLabel = message.trim() !== ''
      ? message
      : (options?.files && options.files.length > 0
          ? options.files.map(f => `[${f.name}]`).join(' ')
          : options?.images && options.images.length > 0
            ? options.images.map(img => `[${img.name}]`).join(' ')
            : '[附件]')
    if (result.queued && chat.timeline?.recordSteer(steerLabel) === true) {
      chat.buffer?.touch()
    }
    return result
  }

  private get steerTimeoutMs(): number {
    const configured = this.opts.steerTimeoutMs
    return configured !== undefined && Number.isFinite(configured) && configured > 0 ? configured : STEER_TIMEOUT_MS
  }

  /**
   * One bounded mid-turn steer for a human panel send (D173). Never rejects: resolves `accepted`, `declined`
   * (the backend answered `queued: false`), `unsupported` (`-32601`), `timeout` after {@link steerTimeoutMs}, or `error`.
   * A timeout is learned as unsupported for this chat; the original attempt keeps running and comes back as `late`
   * so the caller can withdraw its fallback if the backend accepts after all.
   */
  private async boundedSteer(
    chatId: string,
    text: string,
    options?: Parameters<AcpSessionPool['steer']>[2],
  ): Promise<
    | { readonly kind: 'accepted'; readonly result: AcpSteerResult }
    | { readonly kind: 'declined' }
    | { readonly kind: 'unsupported' }
    | { readonly kind: 'timeout'; readonly late: Promise<AcpSteerResult> }
    | { readonly kind: 'error'; readonly error: unknown }
  > {
    const attempt = this.steer(chatId, text, options)
    attempt.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => { resolve('timeout') }, this.steerTimeoutMs)
      timer.unref?.()
    })
    try {
      const raced = await Promise.race([attempt, timeout])
      if (raced === 'timeout') {
        this.steerLearned.set(chatId, 'unsupported')
        return { kind: 'timeout', late: attempt }
      }
      return raced.queued ? { kind: 'accepted', result: raced } : { kind: 'declined' }
    } catch (error: unknown) {
      return error instanceof AcpSteerUnsupportedError ? { kind: 'unsupported' } : { kind: 'error', error }
    } finally {
      clearTimeout(timer)
    }
  }

  /** A steer that timed out was accepted after all: withdraw its still-waiting queued copy, then report it (D173). */
  private reconcileLateSteer(chatId: string, late: Promise<AcpSteerResult>, queueId: string | undefined, onAccepted: () => void): void {
    void late.then((result) => {
      if (!result.queued || this.disposed) return
      // Already dispatched or dropped: the copy is out of our hands, keep its recorded outcome.
      if (queueId !== undefined && this.cancelQueuedSend(chatId, queueId) === undefined) return
      onAccepted()
    }, () => {})
  }

  private setPostSteerState(
    groupId: string,
    postSeq: number,
    chatId: string,
    state: PostSteerStatus['state'],
    extra: { readonly reason?: PostSteerReason; readonly error?: string; readonly queueId?: string } = {},
  ): void {
    if (this.registry.getGroup(groupId) === undefined) return
    this.steerStates.set(groupId, { postSeq, chatId, state, ...extra })
  }

  /**
   * Focus Direct mid-turn send (D173 / D209): the direct post is written first (`steered`, `steerTargets: [chatId]`), then it is
   * steered with the same bounded, per-target outcome as a room post. Throws BEFORE writing anything when this message
   * cannot be steered at all (known unsupported, or attachments the transport cannot carry), so the caller queues it.
   */
  steerFocusDirect(
    groupId: string,
    chatId: string,
    rawText: string,
    options: { readonly images?: readonly GroupPostImage[]; readonly files?: readonly GroupPostFile[] } = {},
  ): { readonly post: GroupUserPost; readonly wake: Promise<void> } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (!group.members.some(m => m.chatId === chatId)) throw new Error(`acp-resume: chat ${chatId} is not a member of group ${groupId}`)
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const live = this.live.get(chatId)
    if (live === undefined || !live.busy || live.closing !== undefined) {
      throw new Error(`acp-resume: chat ${chatId} has no turn in flight, so there is nothing to steer; use send instead`)
    }
    const text = rawText.trim()
    const { images: validatedImages, blocks: imageBlocks } = this.loadGroupImageBlocks(groupId, options.images)
    const { files: validatedFiles, blocks: fileBlocks } = this.loadGroupFileBlocks(groupId, options.files)
    if (text === '' && validatedImages.length === 0 && validatedFiles.length === 0) throw new Error('acp-resume: message must not be empty')
    if (Array.from(text).length > GROUP_POST_MAX_CHARS) {
      throw new Error(`acp-resume: group post exceeds maximum length of ${GROUP_POST_MAX_CHARS} characters`)
    }
    const backendName = this.backendName(entry)
    const name = this.displayNameForMember(entry)
    const backendDisplay = this.displayBackend(backendName)
    if (validatedImages.length > 0) {
      if (!this.supportsImagesFor(entry)) throw new GroupImageUnsupportedBackendError(chatId, backendName, name)
      if (!this.steerSupportsBlocksFor(chatId, backendName)) throw new GroupImageSteerUnsupportedError(chatId, name, backendDisplay)
    }
    if (validatedFiles.length > 0) {
      if (!this.supportsFilesFor(entry)) throw new GroupFileUnsupportedBackendError(chatId, backendName, name)
      if (!this.steerSupportsBlocksFor(chatId, backendName)) throw new GroupFileSteerUnsupportedError(chatId, name, backendDisplay)
    }
    if (this.steerSupportFor(chatId, backendName) === 'unsupported') {
      throw new AcpSteerUnsupportedError()
    }
    const post = this.groupLog.append(groupId, {
      kind: 'post',
      at: Date.now(),
      author: 'user',
      text,
      mentions: [chatId],
      mentionNames: [name],
      ...(validatedImages.length > 0 ? { images: validatedImages } : {}),
      ...(validatedFiles.length > 0 ? { files: validatedFiles } : {}),
      steered: true,
      direct: true,
      steerTargets: [chatId],
    }) as GroupUserPost
    const wake = this.runPostSteer({
      groupId,
      post,
      chatId,
      targetName: name,
      text,
      extraBlocks: [...imageBlocks, ...fileBlocks],
      images: validatedImages,
      files: validatedFiles,
      allowQueue: true,
      viaFocus: true,
    })
    return { post, wake }
  }

  /**
   * Standalone direct mid-turn send (D173 / D207): one bounded steer. `-32601` and unexpected failures throw
   * (the caller queues on unsupported); when the turn ends right before/during steer (`declined` such as
   * Codex `-32600` or startup-window cancel, or a turn-ended error) or times out, the message is pushed to
   * the deferred queue (with microtask drain if the chat is already idle) so the user's message is never
   * silently dropped. On timeout the queued copy is withdrawn if the backend accepts late.
   */
  async steerDirectBounded(
    chatId: string,
    message: string,
    options: { readonly images?: readonly GroupPostImage[]; readonly files?: readonly GroupPostFile[] } = {},
  ): Promise<{ readonly kind: 'steered'; readonly result: AcpSteerResult } | { readonly kind: 'queued'; readonly item: QueuedSendSummary }> {
    const hasAttachments = (options.images?.length ?? 0) > 0 || (options.files?.length ?? 0) > 0
    const outcome = await this.boundedSteer(chatId, message, hasAttachments ? options : undefined)
    if (outcome.kind === 'accepted') return { kind: 'steered', result: outcome.result }
    const enqueueAfterTurn = (reason: QueuedSendReason): QueuedSendSummary => {
      const item = this.enqueueQueuedSendCore(chatId, message, {
        ...(options.images === undefined || options.images.length === 0 ? {} : { images: options.images }),
        ...(options.files === undefined || options.files.length === 0 ? {} : { files: options.files }),
        reason,
      }, { allowIdle: true })
      // The turn may have settled while we waited for the backend; its settle-time drain has already run.
      const live = this.live.get(chatId)
      if (live === undefined || (!live.busy && live.closing === undefined)) {
        queueMicrotask(() => { void this.drainNextQueuedSend(chatId) })
      }
      return item
    }
    if (outcome.kind === 'declined') {
      return { kind: 'queued', item: enqueueAfterTurn('turn-ended') }
    }
    if (outcome.kind === 'unsupported') throw new AcpSteerUnsupportedError()
    if (outcome.kind === 'error') {
      const errMsg = toError(outcome.error).message
      const turnEnded = errMsg.includes('no turn in flight')
        || errMsg.includes('turn ended before')
        || errMsg.includes('no Codex turn is in flight')
        || errMsg.includes('no active turn to steer')
      if (turnEnded) {
        return { kind: 'queued', item: enqueueAfterTurn('turn-ended') }
      }
      throw outcome.error
    }
    const item = enqueueAfterTurn('steer-unsupported')
    this.reconcileLateSteer(chatId, outcome.late, item.id, () => {})
    return { kind: 'queued', item }
  }

  /** Per-target steer outcomes recorded for `groupId`'s posts, oldest first (D173). */
  listGroupSteerStates(groupId: string): readonly PostSteerStatus[] {
    return this.registry.getGroup(groupId) === undefined ? [] : this.steerStates.list(groupId)
  }

  /**
   * Steer an already-written group post into one busy target and record the outcome on that post (D173):
   * accepted → `steered`; `-32601` or no answer in time → `queued`, with a queue item that re-delivers this same post
   * after the turn (no second post); any other failure → `failed` and nothing is queued. Never throws.
   */
  private async runPostSteer(p: {
    readonly groupId: string
    readonly post: GroupUserPost
    readonly chatId: string
    readonly targetName: string
    readonly text: string
    readonly extraBlocks: readonly AcpContentBlock[]
    readonly images: readonly GroupPostImage[]
    readonly files: readonly GroupPostFile[]
    readonly allowQueue: boolean
    readonly viaFocus?: true
    readonly backendStatus?: BackendStatusSnapshot
  }): Promise<void> {
    const mark = (state: PostSteerStatus['state'], extra?: { readonly reason?: PostSteerReason; readonly error?: string; readonly queueId?: string }) => {
      this.setPostSteerState(p.groupId, p.post.seq, p.chatId, state, extra)
    }
    mark('pending')
    const outcome = await this.boundedSteer(p.chatId, p.text, p.extraBlocks.length > 0 ? { extraBlocks: p.extraBlocks } : undefined)
    if (outcome.kind === 'accepted') {
      mark('steered')
      return
    }
    if (outcome.kind === 'declined') {
      // The turn ended between the post and the steer. The user still wants the message delivered, and the
      // queue drains the moment the chat is idle, so this is the queue's job rather than a failure (D173).
      await this.queueInsteadOfSteer(p, mark, 'turn-ended')
      return
    }
    if (outcome.kind === 'error') {
      const message = toError(outcome.error).message
      const turnEnded = message.includes('no turn in flight')
        || message.includes('turn ended before')
        || message.includes('no Codex turn is in flight')
        || message.includes('no active turn to steer')
      if (turnEnded) {
        await this.queueInsteadOfSteer(p, mark, 'turn-ended')
        return
      }
      this.report(outcome.error)
      mark('failed', { reason: 'error', error: message.slice(0, 160) })
      return
    }
    const reason: PostSteerReason = outcome.kind === 'timeout' ? 'timeout' : 'unsupported'
    const queueId = await this.queueInsteadOfSteer(p, mark, reason)
    if (outcome.kind === 'timeout') {
      this.reconcileLateSteer(p.chatId, outcome.late, queueId, () => { mark('steered', queueId === undefined ? undefined : { queueId }) })
    }
  }

  /**
   * Queue the post for the target instead of steering it (D173): the backend declined, timed out, or the turn
   * ended between posting and steering. Marks the post `queued` (or `failed` when the queue is closed or full)
   * and, when the chat is already idle, drains on the next microtask so a turn that ended mid-steer does not
   * leave the message waiting for a send that never comes. Returns the queue item id, if any.
   */
  private async queueInsteadOfSteer(
    p: { readonly chatId: string; readonly groupId: string; readonly targetName: string; readonly text: string
      readonly images: readonly GroupPostImage[]; readonly files: readonly GroupPostFile[]
      readonly allowQueue: boolean; readonly viaFocus?: true; readonly backendStatus?: BackendStatusSnapshot
      readonly post: { readonly seq: number } },
    mark: (state: PostSteerStatus['state'], extra?: { readonly reason?: PostSteerReason; readonly error?: string; readonly queueId?: string }) => void,
    reason: PostSteerReason,
  ): Promise<string | undefined> {
    let item: QueuedSendSummary | undefined
    if (p.allowQueue) {
      try {
        item = this.pushQueuedSendInternal(p.chatId, {
          targetName: p.targetName,
          groupId: p.groupId,
          text: p.text,
          ...(p.images.length > 0 ? { images: p.images } : {}),
          ...(p.files.length > 0 ? { files: p.files } : {}),
          reason: 'steer-unsupported',
          fromPostSeq: p.post.seq,
          ...(p.viaFocus === true ? { viaFocus: true as const } : {}),
          ...(p.backendStatus === undefined ? {} : { backendStatus: p.backendStatus }),
        })
      } catch (error: unknown) {
        if (!(error instanceof QueuedSendLimitError)) this.report(error)
      }
    }
    if (item === undefined) {
      mark('failed', { reason: p.allowQueue ? 'queue-limit' : reason })
      return undefined
    }
    mark('queued', { reason, queueId: item.id })
    // The turn may have settled while we waited for the backend; its settle-time drain has already run.
    const live = this.live.get(p.chatId)
    if (live === undefined || (!live.busy && live.closing === undefined)) {
      queueMicrotask(() => { void this.drainNextQueuedSend(p.chatId) })
    }
    return item.id
  }

  /**
   * Stop the chat's in-flight turn now (D59). It takes the D6 cancel path that
   * {@link close} uses: best-effort `session/cancel`, up to `disposeGraceMs` for
   * the turn to settle, then the process is released. The turn settles
   * `aborted`; the registry entry is untouched, so the next send reconnects
   * through `session/load`. A send still in its reconnect window has the window
   * aborted (that send then rejects as released before its prompt started).
   * Idempotent: with nothing in flight it changes nothing and reports
   * `stopped: false`, and an idle live process is left running.
   * @throws when the pool is disposed or the chat is unknown.
   */
  async stopTurn(chatId: string): Promise<PoolStopResult> {
    this.assertLive()
    if (this.registry.get(chatId) === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const chat = this.live.get(chatId)
    const turnInFlight = chat !== undefined && chat.busy && chat.closing === undefined
    if (!turnInFlight && !this.starting.has(chatId)) return { stopped: false }
    // D168: Circuit-break any queued messages for this chat when the user explicitly stops its active turn.
    if ((this.queuedSendsByChat.get(chatId)?.length ?? 0) > 0) {
      this.dropQueuedSends(chatId, 'turn-aborted')
    }
    // Through close, not cancelInFlight then close: a turn that ignores the cancel
    // would otherwise wait out the grace twice before the process is torn down.
    await this.close(chatId)
    return { stopped: true, stopReason: 'aborted' }
  }

  /**
   * Release the process AND delete the durable record (cannot reconnect
   * afterwards). If the release fails, the record is kept and the error says so.
   */
  /**
   * Remove a chat's local record (D54 adds the optional remote step). The order is fixed:
   * release the process first — a failure there keeps everything — then, when `remote` is set,
   * delete the remote session through a short-lived admin connection — a failure there also keeps
   * every local record — and only then drop the registry row, roster entry, memory and logs.
   * @param chatId - a known chat.
   * @param options.remote - also delete the remote session; refused, with nothing removed, when the backend did not declare `session/delete`.
   */
  async remove(chatId: string, options: { readonly remote?: boolean } = {}): Promise<{ readonly remote?: 'deleted' | 'already-gone' }> {
    try {
      await this.close(chatId)
    } catch (error: unknown) {
      throw new Error(`acp-resume: releasing chat ${chatId} failed; its record is kept: ${toError(error).message}`, { cause: error })
    }
    const entry = this.registry.get(chatId)
    let remote: 'deleted' | 'already-gone' | undefined
    if (options.remote === true && entry !== undefined) remote = await this.deleteRemoteSession(entry)
    const owner = entry?.ownerSessionId
    const affectedGroup = this.registry.groupOfChat(chatId)
    const remainingPeers = affectedGroup === undefined ? [] : affectedGroup.members.map(m => m.chatId).filter(id => id !== chatId)
    this.registry.remove(chatId)
    this.chatImages.removeGroup(chatId)
    this.chatFiles.removeScope(chatId)
    this.registry.removeChatFromGroups(chatId)
    this.roster.removeChat(chatId)
    this.consecutiveErrorTurns.delete(chatId)
    this.queuedSendsByChat.delete(chatId)
    this.queuedDropsByChat.delete(chatId)
    this.mainContextFallbackChats.delete(chatId)
    this.groupContextFallbackChats.delete(chatId)
    this.dirtyMcpChats.delete(chatId)
    this.dirtyCodexContextChats.delete(chatId)
    this.codexInjectedSummaryByChat.delete(chatId)
    this.opts.mainContextBridge?.revoke(chatId)
    if (remainingPeers.length > 0) {
      this.refreshGroupMembersContext(remainingPeers, { revokeNow: false })
    }
    this.reconnectOverrides.delete(chatId)
    this.sessionTitles.delete(chatId)
    this.steerLearned.delete(chatId)
    this.latestUsageByChat.delete(chatId)
    this.lastSettledUsageByChat.delete(chatId)
    this.lastCompactedAtByChat.delete(chatId)
    this.turnLog.remove(chatId)
    this.lastMemoryVersionByChat.delete(chatId)
    this.lastGroupRulesVersionByChat.delete(chatId)
    this.activeRoomPostSeqByChat.delete(chatId)
    this.turnActivitiesByChat.delete(chatId)
    this.turnProposedHandoffsByChat.delete(chatId)
    // D29: once a session has no chat left, its workflow log has nothing to point to.
    if (owner !== undefined && owner !== '' && !this.registry.all().some(e => e.ownerSessionId === owner)) this.workflowLog.remove(owner)
    return remote === undefined ? {} : { remote }
  }

  /**
   * Delete one chat's remote session through an admin connection (D54). Nothing local is touched
   * here; the caller decides what to drop after this resolves. Rejections carry only structured
   * facts — the agent's own error text stays in `onError` (D31).
   */
  private async deleteRemoteSession(entry: RegistryEntry): Promise<'deleted' | 'already-gone'> {
    const name = entry.backend ?? DEFAULT_BACKEND
    const backend = this.backends.get(name)
    if (backend === undefined) throw new Error(`acp-resume: backend ${name} is not configured; the local record is kept`)
    // Codex speaks app-server, not ACP; there is no admin handshake to open. (Its thread/delete lands with D53.)
    if (backend.protocol === 'codex') throw new Error(`acp-resume: backend ${name} does not support deleting remote sessions through ACP; the local record is kept`)
    const base = backend.specBase
    const resolved = this.resolveSpawnSpec(entry)
    const spec: AcpSessionSpec = {
      ...base,
      command: resolved.command,
      args: [...resolved.args],
      cwd: entry.cwd,
      // The admin connection prompts nothing; it must never be able to reach a tool.
      permission: 'reject',
      onError: (error: Error) => { base.onError?.(error, 'error') },
    }
    // Every failure below reaches the caller as a fixed, structured line; the agent's own error
    // text goes to `onError` only (D31). Nothing local is touched on any of these paths.
    try {
      const admin = await openAcpAdmin(spec, AbortSignal.timeout(ADMIN_TIMEOUT_MS))
      try {
        if (!admin.capabilities.delete) throw new RemoteDeleteRefused(`backend ${name} does not support deleting remote sessions`)
        const present = admin.capabilities.list
          && (await admin.listSessions(entry.cwd)).sessions.some(row => row.sessionId === entry.remoteSessionId)
        if (!present) return 'already-gone'
        await admin.deleteSession(entry.remoteSessionId)
        return 'deleted'
      } finally {
        await admin.dispose().catch(() => {})
      }
    } catch (error: unknown) {
      if (error instanceof RemoteDeleteRefused) throw new Error(`acp-resume: ${error.message}; the local record is kept`, { cause: error })
      const category = error instanceof AcpConnectionError ? error.category : 'transport'
      throw new Error(`acp-resume: deleting the remote session for chat ${entry.chatId} failed (stage: remote-delete; category: ${category}); the local record is kept`, { cause: error })
    }
  }

  // ---- D100 Pure ACP Bots, Groups & Group Rooms -------------------------

  /** All persistent workbench Bots (sorted by most recently updated first). */
  listBots(): readonly BotProfile[] {
    return [...this.registry.bots()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** One persistent workbench Bot by id. */
  getBot(botId: string): BotProfile | undefined {
    return this.registry.getBot(botId)
  }

  private normalizeBotModel(raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    return normalizeSingleLineText(trimmed, 'bot model', 128)
  }

  private normalizeBotEffort(raw: string | undefined, backendId: string | undefined): string | undefined {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    const clean = normalizeSingleLineText(trimmed, 'bot effort', 64)
    const spec = this.resolveBackendSpecForBot(backendId)
    if (spec !== undefined) {
      const kind = effortKindFor({ protocol: spec.protocol, command: spec.specBase.command, args: spec.rawArgs })
      const err = validateBackendDefaultEffort(spec.name, clean, kind)
      if (err !== undefined) throw new Error(err)
    }
    return clean
  }

  private normalizeBotVariant(raw: string | undefined, backendId: string | undefined): string | undefined {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(trimmed)) {
      throw new Error(`acp-resume: bot variant ${JSON.stringify(raw)} must match [A-Za-z0-9_-]{1,32}`)
    }
    const spec = this.resolveBackendSpecForBot(backendId)
    if (spec !== undefined) {
      if (spec.variants === undefined || spec.variants.length === 0) {
        throw new Error(`acp-resume: backend ${spec.name} does not define variants`)
      }
      if (!spec.variants.some(v => v.id === trimmed)) {
        throw new Error(`acp-resume: unknown variant ${trimmed} for backend ${spec.name}`)
      }
    }
    return trimmed
  }

  private resolveBackendSpecForBot(backendId: string | undefined): BackendSpec | undefined {
    if (backendId !== undefined && backendId.trim() !== '') return this.backends.get(backendId.trim())
    const configuredDefault = this.opts.backendStatus?.().defaultBackend?.trim()
    if (configuredDefault !== undefined && configuredDefault !== '' && this.backends.has(configuredDefault)) {
      return this.backends.get(configuredDefault)
    }
    return this.backends.get(DEFAULT_BACKEND) ?? this.backends.values().next().value
  }

  /** Create a persistent workbench Bot profile (`registry.bots`, D100 / 1.9.3 / D106 duplicate names allowed). */
  createBot(input: CreateBotInput): BotProfile {
    this.assertLive()
    const name = normalizeSingleLineText(input.name, 'bot name', WORKBENCH_NAME_MAX_CHARS)
    if (name.includes('/')) {
      throw new Error('acp-resume: bot name must not contain "/"')
    }
    const purpose = input.purpose === undefined
      ? ''
      : normalizeMultilineText(input.purpose, 'bot purpose', BOT_PURPOSE_MAX_CHARS)
    const backend = input.backend?.trim() || undefined
    if (backend !== undefined && !this.backends.has(backend)) {
      throw new Error(`acp-resume: unknown backend ${backend}`)
    }
    const variant = this.normalizeBotVariant(input.variant, backend)
    const resolvedBackendSpec = this.resolveBackendSpecForBot(backend)
    if (resolvedBackendSpec !== undefined && variant !== undefined) {
      const variantSpec = resolveBackendVariant(resolvedBackendSpec.variants, variant)
      this.assertVariantMinVersion(resolvedBackendSpec, variantSpec)
    }
    const model = this.normalizeBotModel(input.model)
    const effort = this.normalizeBotEffort(input.effort, backend)
    const defaultCwd = input.defaultCwd?.trim() || undefined
    if (defaultCwd !== undefined) {
      assertUsableCwd('acp-resume', 'bot defaultCwd', defaultCwd)
    }
    const avatar = sanitizeBotAvatar(input.avatar)
    const now = Date.now()
    const bot: BotProfile = {
      id: generateEntityId('bot'),
      name,
      purpose,
      ...(backend === undefined ? {} : { backend }),
      ...(variant === undefined ? {} : { variant }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      ...(avatar === undefined ? {} : { avatar }),
      createdAt: now,
      updatedAt: now,
    }
    this.registry.upsertBot(bot)
    return bot
  }

  /** Whether `chatId` (or its bound workspace role) is currently participating in an active `acp_workflow` run (D178). */
  isChatInRunningWorkflow(chatId: string): boolean {
    const entry = this.registry.get(chatId)
    const owner = entry?.ownerSessionId
    if (owner === undefined || owner === '') return false
    const runs = this.runningWorkflows.get(owner)
    if (runs === undefined || runs.size === 0) return false
    const binding = this.roster.bindingOf(chatId, owner)
    for (const run of runs.values()) {
      for (const step of run.steps) {
        for (const member of step.members) {
          if (member.chatId === chatId) return true
          if (binding !== undefined && member.role === binding.role) return true
        }
      }
    }
    return false
  }

  /**
   * Promote an existing 1.x ACP chat (ownerless, quick direct, or owner-bound) IN PLACE to a persistent Bot (D178).
   * - Preserves `chatId`, `remoteSessionId`, `cwd`, `backend`, `command`, `args`, `turns/<chatId>.jsonl`, and
   *   `ownerSessionId` (so D99 read-only main-session bridge stays intact; group join for owner-bound Bots stays
   *   blocked until D179).
   * - Does NOT spawn a new session (`startBotChat`), does NOT interrupt an in-flight `acp_chat_send` / D17 job.
   * - Unbinds any workspace role roster slot so `acp_team_list` returns that role to `not provisioned`.
   * - Refuses chats currently participating in an active `acp_workflow` run.
   */
  promoteChatToBot(chatId: string, input: PromoteChatToBotInput): PromoteChatToBotResult {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) {
      throw new PromoteChatError('unknown-chat', `unknown chat ${chatId}`)
    }
    if (entry.botId !== undefined && entry.botId !== '') {
      throw new PromoteChatError('already-bot', `chat ${chatId} is already a Bot`)
    }
    if (this.isChatInRunningWorkflow(chatId)) {
      throw new PromoteChatError('workflow-running', '该会话正在运行工作流，请等待当前工作流结束后再升级为 Bot')
    }
    let name: string
    let purpose: string
    try {
      name = normalizeSingleLineText(input.name, 'bot name', WORKBENCH_NAME_MAX_CHARS)
      if (name.includes('/')) {
        throw new Error('acp-resume: bot name must not contain "/"')
      }
      purpose = input.purpose === undefined
        ? ''
        : normalizeMultilineText(input.purpose, 'bot purpose', BOT_PURPOSE_MAX_CHARS)
    } catch (error: unknown) {
      throw new PromoteChatError('invalid-input', error instanceof Error ? error.message.replace(/^acp-resume:\s*/i, '') : 'invalid bot fields')
    }
    const avatar = sanitizeBotAvatar(input.avatar)
    const owner = entry.ownerSessionId
    const binding = this.roster.bindingOf(chatId, owner)
    const originLabelRaw = binding?.role ?? entry.label ?? entry.title
    const originLabel = originLabelRaw !== undefined && originLabelRaw.trim() !== ''
      ? Array.from(originLabelRaw.trim()).slice(0, 80).join('')
      : undefined
    const now = Date.now()
    const bot: BotProfile = {
      id: generateEntityId('bot'),
      name,
      purpose,
      ...(entry.backend === undefined ? {} : { backend: entry.backend }),
      defaultCwd: entry.cwd,
      ...(avatar === undefined ? {} : { avatar }),
      promotedFrom: {
        chatId,
        ...(originLabel === undefined ? {} : { label: originLabel }),
        at: now,
      },
      createdAt: now,
      updatedAt: now,
    }
    const isOwnerless = owner === undefined || owner === ''
    const updatedEntry: RegistryEntry = {
      ...entry,
      botId: bot.id,
      label: name,
      ...(isOwnerless ? { direct: true as const } : {}),
    }
    this.registry.promoteChat(bot, updatedEntry)
    if (binding !== undefined) {
      try {
        this.roster.removeChat(chatId)
      } catch (error: unknown) {
        try { this.registry.rollbackPromoteChat(bot.id, entry) } catch { /* preserve primary roster error */ }
        throw error
      }
    }
    const chat = this.chatInfo(chatId)!
    return {
      bot,
      chat,
      ...(binding === undefined ? {} : { unboundRole: binding.role }),
    }
  }

  /** Update a persistent Bot profile and optionally overwrite its `MEMORY.md`. Workspace (`defaultCwd`) is immutable after creation (D100 A5). */
  updateBot(botId: string, patch: UpdateBotInput): BotProfile {
    this.assertLive()
    const existing = this.registry.getBot(botId)
    if (existing === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    const name = patch.name === undefined
      ? existing.name
      : normalizeSingleLineText(patch.name, 'bot name', WORKBENCH_NAME_MAX_CHARS)
    if (name.includes('/')) {
      throw new Error('acp-resume: bot name must not contain "/"')
    }
    const purpose = patch.purpose === undefined
      ? existing.purpose
      : normalizeMultilineText(patch.purpose, 'bot purpose', BOT_PURPOSE_MAX_CHARS)
    let backend = existing.backend
    if (patch.backend === null || patch.backend === '') {
      backend = undefined
    } else if (patch.backend !== undefined) {
      const trimmed = patch.backend.trim()
      if (!this.backends.has(trimmed)) throw new Error(`acp-resume: unknown backend ${trimmed}`)
      backend = trimmed
    }
    let variant = existing.variant
    if (patch.variant === null || patch.variant === '') {
      variant = undefined
    } else if (patch.variant !== undefined) {
      variant = this.normalizeBotVariant(patch.variant, backend)
    } else if (variant !== undefined && backend !== existing.backend) {
      const spec = this.resolveBackendSpecForBot(backend)
      if (spec?.variants === undefined || !spec.variants.some(v => v.id === variant)) {
        variant = undefined
      }
    }
    let model = existing.model
    if (patch.model === null || patch.model === '') {
      model = undefined
    } else if (patch.model !== undefined) {
      model = this.normalizeBotModel(patch.model)
    }
    let effort = existing.effort
    if (patch.effort === null || patch.effort === '') {
      effort = undefined
    } else if (patch.effort !== undefined) {
      effort = this.normalizeBotEffort(patch.effort, backend)
    } else if (effort !== undefined && backend !== existing.backend) {
      // Switching backends drops an inherited effort level that is invalid for the new backend family (e.g. kiro `max` -> agy).
      const spec = this.resolveBackendSpecForBot(backend)
      if (spec !== undefined) {
        const kind = effortKindFor({ protocol: spec.protocol, command: spec.specBase.command, args: spec.rawArgs })
        if (validateBackendDefaultEffort(spec.name, effort, kind) !== undefined) {
          effort = undefined
        }
      }
    }
    // D100 A5: Bot workspace (`defaultCwd`) is fixed after creation to keep AGENTS.md and workspace skills consistent.
    if (patch.defaultCwd !== undefined) {
      const requested = patch.defaultCwd === null || patch.defaultCwd.trim() === '' ? undefined : patch.defaultCwd.trim()
      if (requested !== existing.defaultCwd) {
        throw new Error('acp-resume: bot workspace cannot be changed after creation')
      }
    }
    const defaultCwd = existing.defaultCwd
    let avatar = existing.avatar
    if (patch.avatar === null || patch.avatar === '') {
      avatar = undefined
    } else if (patch.avatar !== undefined) {
      avatar = sanitizeBotAvatar(patch.avatar)
    }
    if (patch.memory !== undefined) {
      this.botMemory.write(botId, patch.memory)
    }
    const updated: BotProfile = {
      id: existing.id,
      name,
      purpose,
      ...(backend === undefined ? {} : { backend }),
      ...(variant === undefined ? {} : { variant }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      ...(avatar === undefined ? {} : { avatar }),
      ...(existing.forkedFrom === undefined ? {} : { forkedFrom: existing.forkedFrom }),
      ...(existing.promotedFrom === undefined ? {} : { promotedFrom: existing.promotedFrom }),
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    }
    this.registry.upsertBot(updated)
    // D113 B8: When a Bot is renamed, refresh live group peers' MCP context so they address it by its new name.
    if (name !== existing.name) {
      const affectedChatIds = new Set<string>()
      for (const group of this.registry.groups()) {
        if (group.members.some(m => this.registry.get(m.chatId)?.botId === botId)) {
          for (const m of group.members) affectedChatIds.add(m.chatId)
        }
      }
      if (affectedChatIds.size > 0) {
        this.refreshGroupMembersContext([...affectedChatIds], { revokeNow: false })
      }
    }
    return updated
  }

  /** Read a Bot's host-managed `bots/<id>/MEMORY.md` (empty when absent, ≤ 8 KiB). */
  readBotMemory(botId: string): string {
    if (this.registry.getBot(botId) === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    return this.botMemory.read(botId)
  }

  /** Overwrite a Bot's host-managed `bots/<id>/MEMORY.md` (≤ 8 KiB UTF-8, atomic). */
  writeBotMemory(botId: string, content: string): { readonly content: string; readonly truncated: boolean } {
    this.assertLive()
    if (this.registry.getBot(botId) === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    return this.botMemory.write(botId, content)
  }

  /** Append one provenance-tagged bot reply excerpt to a Bot's `MEMORY.md` without evicting user-authored rules (D100 B2). */
  appendBotMemory(
    botId: string,
    note: string,
    meta?: BotMemoryExcerptMeta,
  ): { readonly content: string; readonly truncated: boolean; readonly droppedExcerpts: number } {
    this.assertLive()
    if (this.registry.getBot(botId) === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    return this.botMemory.append(botId, note, meta)
  }

  /** Start a new ownerless standalone chat session owned by `botId` in its fixed creation workspace (D100 A5 / D139). */
  async startBotChat(botId: string, options: { readonly cwd?: string; readonly signal?: AbortSignal } = {}): Promise<PooledChatInfo> {
    this.assertLive()
    const bot = this.registry.getBot(botId)
    if (bot === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    const fixedCwd = bot.defaultCwd ?? homedir()
    if (options.cwd !== undefined && options.cwd.trim() !== '' && resolve(options.cwd.trim()) !== resolve(fixedCwd)) {
      throw new Error('acp-resume: bot workspace is fixed after creation')
    }
    try {
      return await this.start(fixedCwd, options.signal, {
        direct: true,
        botId: bot.id,
        label: bot.name,
        ...(bot.backend === undefined ? {} : { backend: bot.backend }),
      })
    } catch (error: unknown) {
      const sanitized = sanitizeStartErrorDetail(error instanceof Error ? error.message : String(error))
      this.opts.onWarn?.(
        `acp-resume: startBotChat failed for bot ${bot.id} (${bot.name}, backend=${bot.backend ?? 'default'}, variant=${bot.variant ?? 'default'}): ${sanitized}`,
      )
      const diagnosed = await this.diagnoseLingeeRuntimeStartFailure(bot, fixedCwd, error).catch(() => undefined)
      throw diagnosed ?? error
    }
  }

  /** Thin wrapper for `startBotChat` (kept for D139 testability). */
  private diagnoseLingeeRuntimeStartFailure(
    bot: BotProfile,
    cwd: string,
    originalError: unknown,
  ): Promise<StartBotDiagnosticError | undefined> {
    return this.diagnoseLingeeRuntimeFailure(
      { ...(bot.backend === undefined ? {} : { backend: bot.backend }), botId: bot.id, cwd },
      originalError,
    )
  }

  /**
   * Best-effort active handshake diagnostic (`initialize` ONLY, no `session/new`, 3s timeout) when starting
   * or reconnecting a Lingee `cloud` or `edge` Bot fails (D139). Never masks or crashes on probe errors.
   */
  private async diagnoseLingeeRuntimeFailure(
    target: { readonly backend?: string; readonly botId?: string; readonly cwd: string },
    originalError: unknown,
  ): Promise<StartBotDiagnosticError | undefined> {
    if (this.disposed) return undefined
    const rawMsg = originalError instanceof Error ? originalError.message : String(originalError)
    // Skip pre-spawn / deterministic rejections that never launched the CLI.
    if (
      parseServiceVersionMismatch(originalError) !== undefined
      || rawMsg.includes('unknown backend')
      || rawMsg.includes('workspace is fixed')
      || rawMsg.includes('ENOENT')
      || rawMsg.includes('already being provisioned')
      || rawMsg.includes('in flight')
      || /需\s+.+\s+≥\s+\d+\.\d+\.\d+/.test(rawMsg)
    ) {
      return undefined
    }
    const backendId = target.backend
      ?? this.opts.backendStatus?.().defaultBackend?.trim()
      ?? this.opts.dispatch?.newChatDefault?.()
      ?? 'default'
    const backendSpec = this.backends.get(backendId)
    if (backendSpec === undefined || backendSpec.protocol === 'codex') return undefined
    const rawArgs = backendSpec.rawArgs ?? backendSpec.specBase.args
    const isLingee = presetIdFor(backendId, backendSpec.specBase.command, rawArgs) === 'lingee-cli'
    if (!isLingee) return undefined

    const resolvedSpawn = this.resolveSpawnSpec({
      backend: backendId,
      ...(target.botId === undefined ? {} : { botId: target.botId }),
    })
    const variantId = resolvedSpawn.variant?.id
    let runtimeMode: 'cloud' | 'edge' | undefined = variantId === 'cloud' || variantId === 'edge' ? variantId : undefined
    if (runtimeMode === undefined) {
      const rtIdx = resolvedSpawn.args.indexOf('--runtime')
      const rtArg = rtIdx >= 0 ? resolvedSpawn.args[rtIdx + 1] : undefined
      if (rtArg === 'cloud' || rtArg === 'edge') runtimeMode = rtArg
    }
    if (runtimeMode === undefined) return undefined

    const originalDetail = extractDeepErrorDetail(originalError) || sanitizeStartErrorDetail(rawMsg)
    const timeoutMs = this.opts.cloudDiagTimeoutMs ?? 3_000
    const probeSignal = AbortSignal.timeout(timeoutMs)
    const probeSpec: AcpSessionSpec = {
      ...backendSpec.specBase,
      command: resolvedSpawn.command,
      args: [...resolvedSpawn.args],
      cwd: target.cwd,
      permission: 'reject',
    }
    try {
      const admin = await openAcpAdmin(probeSpec, probeSignal)
      await admin.dispose().catch(() => {})
      // Handshake succeeded, so the failure happened during `session/new`.
      return new StartBotDiagnosticError({
        reason: 'cloud-session-failed',
        variant: runtimeMode,
        backend: backendId,
        originalDetail,
        cause: originalError,
      })
    } catch (probeError: unknown) {
      const probeMsg = probeError instanceof Error ? probeError.message : String(probeError)
      const timedOut = probeSignal.aborted
        || (probeError instanceof Error && (probeError.name === 'TimeoutError' || probeError.name === 'AbortError'))
        || /timed?\s*out|aborted/i.test(probeMsg)
      if (timedOut) {
        return new StartBotDiagnosticError({
          reason: 'cloud-timeout',
          variant: runtimeMode,
          backend: backendId,
          originalDetail,
          cause: originalError,
        })
      }
      const exitCode = extractExitCode(probeMsg) ?? extractExitCode(originalDetail) ?? extractExitCode(rawMsg)
      return new StartBotDiagnosticError({
        reason: 'cloud-handshake-failed',
        variant: runtimeMode,
        backend: backendId,
        ...(exitCode === undefined ? {} : { exitCode }),
        probeDetail: sanitizeStartErrorDetail(probeMsg),
        originalDetail,
        cause: originalError,
      })
    }
  }

  /** Delete a persistent Bot, cascading deletion of all its chats (and removing them from groups) + its `MEMORY.md`. */
  async deleteBot(botId: string): Promise<void> {
    this.assertLive()
    if (this.registry.getBot(botId) === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)
    const ownedChats = this.registry.all().filter(entry => entry.botId === botId).map(entry => entry.chatId)
    for (const chatId of ownedChats) {
      await this.remove(chatId)
    }
    this.registry.removeBot(botId)
    this.botMemory.remove(botId)
    // D174: Clean up any dangling handoff policies referencing the deleted Bot.
    for (const group of this.registry.groups()) {
      if (group.handoffPolicies === undefined || group.handoffPolicies.length === 0) continue
      const kept = group.handoffPolicies.filter(p => p.fromBotId !== botId && p.toBotId !== botId)
      if (kept.length !== group.handoffPolicies.length) {
        const next: GroupRecord = {
          ...group,
          ...(kept.length > 0 ? { handoffPolicies: kept } : {}),
          updatedAt: Date.now(),
        }
        if (kept.length === 0) delete (next as { handoffPolicies?: readonly GroupHandoffPolicy[] }).handoffPolicies
        this.registry.upsertGroup(next)
      }
    }
  }

  /** All persistent workbench Groups (sorted by most recently updated first). */
  listGroups(): readonly GroupRecord[] {
    return [...this.registry.groups()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** One persistent workbench Group by id. */
  getGroup(groupId: string): GroupRecord | undefined {
    return this.registry.getGroup(groupId)
  }

  /** Reject a second session of the same Bot in one group (D101-F: one dedicated session per Bot per group). */
  private assertBotNotInGroupTwice(entry: RegistryEntry, memberChatIds: readonly string[]): void {
    const botId = entry.botId
    if (botId === undefined || botId === '') return
    const clash = memberChatIds.find(id => id !== entry.chatId && this.registry.get(id)?.botId === botId)
    if (clash === undefined) return
    const name = this.registry.getBot(botId)?.name ?? botId
    throw new GroupBotDuplicateError(`acp-resume: bot "${name}" already has a session in this group`)
  }

  /**
   * Whether a registry entry is eligible to belong to a workbench Group and participate in group MCP (D100 / D178 / 2.3.1):
   * - Any persistent Bot session (`botId` set, including owner-bound promoted Bots — they join via the D100 privacy modal), OR
   * - Any standalone ownerless direct workbench chat (`direct === true && !ownerSessionId`).
   * Un-promoted 1.x owned or non-direct chats (`botId` absent) remain excluded.
   */
  private isGroupMemberEligible(entry: RegistryEntry | undefined): entry is RegistryEntry {
    if (entry === undefined) return false
    if (entry.botId !== undefined && entry.botId !== '') {
      return (entry.direct as boolean | undefined) !== false
    }
    return entry.direct === true && (entry.ownerSessionId === undefined || entry.ownerSessionId === '')
  }

  /** Assert `chatId` is eligible to join a workbench Group: either a persistent Bot (`botId` set, not explicitly `direct: false`) or a standalone ownerless direct chat (D100 / 2.3.1). */
  private assertGroupEligibleChat(chatId: string, allowGroupId?: string): RegistryEntry {
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const isPersistentBot = entry.botId !== undefined && entry.botId !== ''
    if (isPersistentBot) {
      if ((entry.direct as boolean | undefined) === false) {
        throw new Error('acp-resume: only standalone direct workbench chats can join a group')
      }
    } else {
      if (entry.ownerSessionId !== undefined && entry.ownerSessionId !== '') {
        throw new Error('acp-resume: chats bound to a main session cannot join a workbench group')
      }
      if (entry.direct !== true) {
        throw new Error('acp-resume: only standalone direct workbench chats can join a group')
      }
    }
    const currentGroup = this.registry.groupOfChat(chatId)
    if (currentGroup !== undefined && currentGroup.id !== allowGroupId) {
      throw new Error(`acp-resume: chat ${chatId} already belongs to group "${currentGroup.name}"`)
    }
    return entry
  }

  /** Create a workbench Group (`registry.groups`, D100). */
  createGroup(input: CreateGroupInput): GroupRecord {
    this.assertLive()
    const name = normalizeSingleLineText(input.name, 'group name', WORKBENCH_NAME_MAX_CHARS)
    const defaultCwd = input.defaultCwd?.trim() || undefined
    if (defaultCwd !== undefined) {
      assertUsableCwd('acp-resume', 'group defaultCwd', defaultCwd)
    }
    const members: GroupMember[] = []
    const seen = new Set<string>()
    for (const raw of input.members ?? []) {
      const chatId = raw.chatId.trim()
      if (seen.has(chatId)) continue
      const entry = this.assertGroupEligibleChat(chatId)
      this.assertBotNotInGroupTwice(entry, [...seen])
      const roleHint = raw.roleHint === undefined || raw.roleHint.trim() === ''
        ? undefined
        : normalizeSingleLineText(raw.roleHint, 'roleHint', GROUP_ROLE_HINT_MAX_CHARS, true)
      seen.add(chatId)
      members.push(roleHint === undefined ? { chatId } : { chatId, roleHint })
    }
    const hostChatId = input.hostChatId?.trim() || undefined
    if (hostChatId !== undefined && !seen.has(hostChatId)) {
      throw new Error('acp-resume: group main bot (hostChatId) must be one of the group members')
    }
    const now = Date.now()
    const group: GroupRecord = {
      id: generateEntityId('grp'),
      name,
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      ...(hostChatId === undefined ? {} : { hostChatId }),
      revision: 1,
      members,
      createdAt: now,
      updatedAt: now,
    }
    this.registry.upsertGroup(group)
    this.refreshGroupMembersContext(members.map(m => m.chatId))
    return group
  }

  /** Update a Group's name, defaultCwd, or designated Main Bot (`hostChatId`). */
  updateGroup(groupId: string, patch: UpdateGroupInput): GroupRecord {
    this.assertLive()
    const existing = this.registry.getGroup(groupId)
    if (existing === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const name = patch.name === undefined
      ? existing.name
      : normalizeSingleLineText(patch.name, 'group name', WORKBENCH_NAME_MAX_CHARS)
    let defaultCwd = existing.defaultCwd
    if (patch.defaultCwd === null || patch.defaultCwd === '') {
      defaultCwd = undefined
    } else if (patch.defaultCwd !== undefined) {
      const trimmed = patch.defaultCwd.trim()
      assertUsableCwd('acp-resume', 'group defaultCwd', trimmed)
      defaultCwd = trimmed
    }
    let hostChatId = existing.hostChatId
    if (patch.hostChatId !== undefined) {
      if (typeof patch.hostChatId !== 'string') {
        throw new Error('acp-resume: group main bot (hostChatId) must be a string')
      }
      const trimmed = patch.hostChatId.trim()
      if (trimmed === '' || !existing.members.some(m => m.chatId === trimmed)) {
        throw new Error('acp-resume: group main bot (hostChatId) must be a current member of the group')
      }
      hostChatId = trimmed
    }
    let handoffDefaultMode = existing.handoffDefaultMode
    if (patch.handoffDefaultMode !== undefined) {
      if (patch.handoffDefaultMode !== 'manual' && patch.handoffDefaultMode !== 'auto') {
        throw new Error('acp-resume: handoffDefaultMode must be manual or auto')
      }
      handoffDefaultMode = patch.handoffDefaultMode
    }
    let groupMaxAutoHops = existing.maxAutoHops
    let maxAutoHopsVersion = existing.maxAutoHopsVersion
    if (patch.maxAutoHops !== undefined) {
      const validHop = typeof patch.maxAutoHops === 'number'
        && Number.isSafeInteger(patch.maxAutoHops)
        && (patch.maxAutoHops === GROUP_MAX_AUTO_HOPS_UNLIMITED
          || (patch.maxAutoHops >= GROUP_MAX_AUTO_HOPS_MIN && patch.maxAutoHops <= GROUP_MAX_AUTO_HOPS_MAX))
      if (!validHop) {
        throw new Error(`acp-resume: maxAutoHops must be 0 (unlimited) or an integer between ${GROUP_MAX_AUTO_HOPS_MIN} and ${GROUP_MAX_AUTO_HOPS_MAX}`)
      }
      groupMaxAutoHops = patch.maxAutoHops
      maxAutoHopsVersion = GROUP_MAX_AUTO_HOPS_SCHEMA_VERSION
    }
    let handoffPolicies = existing.handoffPolicies
    if (patch.handoffPolicies !== undefined) {
      if (!Array.isArray(patch.handoffPolicies)) {
        throw new Error('acp-resume: handoffPolicies must be an array')
      }
      const memberBotIds = new Set<string>()
      for (const m of existing.members) {
        const botId = this.registry.get(m.chatId)?.botId
        if (botId !== undefined && botId !== '') memberBotIds.add(botId)
      }
      const existingActivePolicyByPair = new Map<string, GroupHandoffPolicy>()
      for (const oldPol of existing.handoffPolicies ?? []) {
        if (oldPol.enabled && oldPol.mode !== 'require-approval') {
          existingActivePolicyByPair.set(`${oldPol.fromBotId}->${oldPol.toBotId}`, oldPol)
        }
      }
      let latestPriorAutoHandoffAt: number | undefined
      const resolveActivatedAt = (): number => {
        if (latestPriorAutoHandoffAt === undefined) {
          latestPriorAutoHandoffAt = this.reconcileGroupHandoffs(groupId)
            .filter(h => h.state === 'approved' && h.approvalMode === 'auto-policy')
            .reduce((max, h) => Math.max(max, h.updatedAt, h.createdAt), 0)
        }
        return Math.max(Date.now(), latestPriorAutoHandoffAt + 1)
      }
      const nextPolicies: GroupHandoffPolicy[] = []
      const seenPairs = new Set<string>()
      for (let i = 0; i < patch.handoffPolicies.length; i += 1) {
        const rawPol = patch.handoffPolicies[i]
        if (typeof rawPol !== 'object' || rawPol === null || Array.isArray(rawPol)) {
          throw new Error('acp-resume: each handoff policy must be an object')
        }
        const fromBotId = typeof rawPol.fromBotId === 'string' ? rawPol.fromBotId.trim() : ''
        const toBotId = typeof rawPol.toBotId === 'string' ? rawPol.toBotId.trim() : ''
        const isWildcardFrom = fromBotId === GROUP_HANDOFF_POLICY_ANY_BOT
        if (
          fromBotId === ''
          || toBotId === ''
          || (!isWildcardFrom && !SAFE_ENTITY_ID_PATTERN.test(fromBotId))
          || !SAFE_ENTITY_ID_PATTERN.test(toBotId)
        ) {
          throw new Error('acp-resume: handoff policy fromBotId and toBotId must be valid bot IDs')
        }
        if (!isWildcardFrom && fromBotId === toBotId) {
          throw new Error('acp-resume: handoff policy cannot target the same Bot')
        }
        if ((!isWildcardFrom && !memberBotIds.has(fromBotId)) || !memberBotIds.has(toBotId)) {
          throw new Error('acp-resume: handoff policy Bots must both be current members of the group')
        }
        if (rawPol.mode !== 'auto-when-viewing' && rawPol.mode !== 'auto' && rawPol.mode !== 'require-approval') {
          throw new Error('acp-resume: handoff policy mode must be auto-when-viewing, auto, or require-approval')
        }
        const mode: GroupHandoffPolicyMode = rawPol.mode === 'require-approval' ? 'require-approval' : 'auto-when-viewing'
        const pairKey = `${fromBotId}->${toBotId}`
        if (seenPairs.has(pairKey)) continue
        seenPairs.add(pairKey)
        const rawMax = rawPol.maxAutoHops
        const defaultHopForPolicy = groupMaxAutoHops ?? GROUP_MAX_AUTO_HOPS_DEFAULT
        const maxAutoHops = mode === 'require-approval'
          ? undefined
          : rawMax === undefined
            ? defaultHopForPolicy
            : (typeof rawMax === 'number'
                && Number.isSafeInteger(rawMax)
                && (rawMax === GROUP_MAX_AUTO_HOPS_UNLIMITED || (rawMax >= GROUP_MAX_AUTO_HOPS_MIN && rawMax <= GROUP_MAX_AUTO_HOPS_MAX))
                ? rawMax
                : (() => { throw new Error(`acp-resume: maxAutoHops must be 0 (unlimited) or an integer between ${GROUP_MAX_AUTO_HOPS_MIN} and ${GROUP_MAX_AUTO_HOPS_MAX}`) })())
        const id = typeof rawPol.id === 'string' && rawPol.id.trim() !== ''
          ? rawPol.id.trim().slice(0, 80)
          : `pol-${isWildcardFrom ? 'any' : fromBotId}-${toBotId}`
        const enabled = rawPol.enabled !== false
        const prevActive = existingActivePolicyByPair.get(pairKey)
        const createdAt = mode !== 'require-approval' && enabled
          ? (prevActive !== undefined ? prevActive.createdAt : resolveActivatedAt())
          : (typeof rawPol.createdAt === 'number' && Number.isFinite(rawPol.createdAt) ? rawPol.createdAt : undefined)
        nextPolicies.push({
          id,
          fromBotId,
          toBotId,
          mode,
          ...(maxAutoHops === undefined ? {} : { maxAutoHops }),
          enabled,
          ...(createdAt === undefined ? {} : { createdAt }),
        })
      }
      handoffPolicies = nextPolicies.length > 0 ? nextPolicies : undefined
    }
    let groupRules = existing.groupRules
    let groupRulesUpdatedAt = existing.groupRulesUpdatedAt
    const bumpGroupRulesVersion = (): number => Math.max(Date.now(), (existing.groupRulesUpdatedAt ?? 0) + 1)
    if (patch.groupRules !== undefined) {
      if (patch.groupRules === null) {
        if (existing.groupRules !== undefined) {
          groupRules = undefined
          groupRulesUpdatedAt = bumpGroupRulesVersion()
        }
      } else if (typeof patch.groupRules === 'string') {
        const normalizedRules = normalizeGroupRulesText(patch.groupRules)
        if (normalizedRules === '') {
          if (existing.groupRules !== undefined) {
            groupRules = undefined
            groupRulesUpdatedAt = bumpGroupRulesVersion()
          }
        } else {
          assertGroupRulesByteLimit(normalizedRules)
          if (normalizedRules !== existing.groupRules) {
            groupRules = normalizedRules
            groupRulesUpdatedAt = bumpGroupRulesVersion()
          }
        }
      } else {
        throw new Error('acp-resume: groupRules must be a string or null')
      }
    }
    const hostChanged = hostChatId !== existing.hostChatId
    const nextRevision = hostChanged ? (existing.revision ?? 0) + 1 : existing.revision
    const updated: GroupRecord = {
      ...existing,
      name,
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      ...(hostChatId === undefined ? {} : { hostChatId }),
      ...(handoffDefaultMode === undefined ? {} : { handoffDefaultMode }),
      ...(groupMaxAutoHops === undefined ? {} : { maxAutoHops: groupMaxAutoHops }),
      ...(maxAutoHopsVersion === undefined ? {} : { maxAutoHopsVersion }),
      ...(handoffPolicies === undefined ? {} : { handoffPolicies }),
      ...(groupRules === undefined ? {} : { groupRules }),
      ...(groupRulesUpdatedAt === undefined ? {} : { groupRulesUpdatedAt }),
      ...(nextRevision === undefined ? {} : { revision: nextRevision }),
      updatedAt: Date.now(),
    }
    if (defaultCwd === undefined) delete (updated as { defaultCwd?: string }).defaultCwd
    if (handoffPolicies === undefined) delete (updated as { handoffPolicies?: readonly GroupHandoffPolicy[] }).handoffPolicies
    if (groupRules === undefined) delete (updated as { groupRules?: string }).groupRules
    this.registry.upsertGroup(updated)
    if (name !== existing.name) {
      this.refreshGroupMembersContext(updated.members.map(m => m.chatId))
    }
    return updated
  }

  /**
   * Append one human message / ask_user answer to a Group's read-only agreements (`groupRules`, D189).
   * Idempotent for duplicate lines, enforces 2 KiB UTF-8 limit, and NEVER wakes any Bot.
   */
  pinGroupRule(groupId: string, rawText: string): GroupRecord {
    this.assertLive()
    const existing = this.registry.getGroup(groupId)
    if (existing === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (typeof rawText !== 'string') {
      throw new Error('acp-resume: pinned group rule text must be a string')
    }
    const { nextRules, changed } = appendPinnedGroupRule(existing.groupRules, rawText)
    if (!changed) return existing
    return this.updateGroup(groupId, { groupRules: nextRules })
  }

  /** Add an ownerless standalone direct chat to a Group and refresh every member's protocol context. */
  addGroupMember(
    groupId: string,
    chatId: string,
    roleHint?: string,
    provenance?: {
      readonly joinedFromChatId?: string
      readonly joinDisposition?: 'taken-over' | 'created-fresh' | 'forked'
      readonly joinSkipReason?: 'forked-from-group' | 'no-existing-session' | 'owner-bound' | 'non-direct'
    },
  ): GroupRecord {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const entry = this.assertGroupEligibleChat(chatId, groupId)
    this.assertBotNotInGroupTwice(entry, group.members.map(m => m.chatId))
    const normalizedHint = roleHint === undefined || roleHint.trim() === ''
      ? undefined
      : normalizeSingleLineText(roleHint, 'roleHint', GROUP_ROLE_HINT_MAX_CHARS, true)
    const alreadyMember = group.members.some(m => m.chatId === chatId)
    const buildMember = (existing?: GroupMember): GroupMember => {
      const joinedFromChatId = provenance?.joinedFromChatId ?? existing?.joinedFromChatId
      const joinDisposition = provenance?.joinDisposition ?? existing?.joinDisposition
      const joinSkipReason = provenance?.joinSkipReason ?? existing?.joinSkipReason
      return {
        chatId,
        ...(normalizedHint === undefined ? {} : { roleHint: normalizedHint }),
        ...(joinedFromChatId === undefined ? {} : { joinedFromChatId }),
        ...(joinDisposition === undefined ? {} : { joinDisposition }),
        ...(joinSkipReason === undefined ? {} : { joinSkipReason }),
      }
    }
    const nextMembers: GroupMember[] = alreadyMember
      ? group.members.map(m => (m.chatId === chatId ? buildMember(m) : m))
      : [...group.members, buildMember()]
    const updated: GroupRecord = {
      ...group,
      members: nextMembers,
      revision: (group.revision ?? 0) + 1,
      updatedAt: Date.now(),
    }
    this.registry.upsertGroup(updated)
    // Refresh all members (new + existing) so every peer's MCP instructions/description or Codex developer context reflects the new member list.
    this.refreshGroupMembersContext(nextMembers.map(m => m.chatId))
    return updated
  }

  /** Remove a member from a Group, revoking its group MCP token and refreshing remaining members (keeps `hostChatId` intact so dangling host is honestly diagnosed). */
  removeGroupMember(groupId: string, chatId: string): GroupRecord {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (!group.members.some(m => m.chatId === chatId)) return group
    const remaining = group.members.filter(m => m.chatId !== chatId)
    const removedBotId = this.registry.get(chatId)?.botId
    const nextPolicies = removedBotId !== undefined && group.handoffPolicies !== undefined
      ? group.handoffPolicies.filter(p => p.fromBotId !== removedBotId && p.toBotId !== removedBotId)
      : group.handoffPolicies
    const updated: GroupRecord = {
      ...group,
      members: remaining,
      ...(nextPolicies !== undefined && nextPolicies.length > 0 ? { handoffPolicies: nextPolicies } : {}),
      revision: (group.revision ?? 0) + 1,
      updatedAt: Date.now(),
    }
    if (nextPolicies === undefined || nextPolicies.length === 0) {
      delete (updated as { handoffPolicies?: readonly GroupHandoffPolicy[] }).handoffPolicies
    }
    this.registry.upsertGroup(updated)
    this.groupCursors.removeChat(groupId, chatId)
    this.dropQueuedSendsForGroup(groupId, 'member-removed', chatId)
    // D100 Round-2 #3: immediately revoke ONLY the removed member's token; keep remaining in-flight members' tokens valid until their turn settles.
    this.refreshGroupMembersContext([chatId], { revokeNow: true })
    this.refreshGroupMembersContext(remaining.map(m => m.chatId), { revokeNow: false })
    // D116: Pending handoffs targeting the removed member transition to `target-unavailable` (leaving trace);
    // handoffs *authored* by the removed member stay `pending` (the work item still needs a decision).
    this.markPendingHandoffsTargetUnavailable(groupId, chatId, 'target-removed')
    return updated
  }

  /**
   * Add a Bot to a Group (D106 single-group ownership + fork):
   * - One `botId` belongs to at most one group.
   * - If `botId` is already a member of `groupId`, throws {@link GroupBotDuplicateError}.
   * - If `botId` already belongs to another group, forks a new independent `BotProfile` (`forkedFrom: bot.id`,
   *   copying name/purpose/backend/model/effort/defaultCwd + `MEMORY.md` user & bot sections ONLY, excluding excerpts),
   *   starts a brand-new session with an empty board, and adds the fork to `groupId`.
   * - Legacy pre-1.9.4 multi-group records load untouched without migration; attempting to add a legacy multi-group
   *   Bot into a new group cleanly forks it.
   */
  async addGroupBot(
    groupId: string,
    botId: string,
    options: { readonly roleHint?: string; readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly group: GroupRecord
    readonly chatId: string
    readonly forkedBot?: BotProfile
    readonly sessionDisposition: 'taken-over' | 'created-fresh' | 'forked'
    readonly joinedFromChatId?: string
    readonly joinSkipReason?: 'forked-from-group' | 'no-existing-session' | 'owner-bound' | 'non-direct'
  }> {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const bot = this.registry.getBot(botId)
    if (bot === undefined) throw new Error(`acp-resume: unknown bot ${botId}`)

    if (group.members.some(member => this.registry.get(member.chatId)?.botId === botId)) {
      throw new GroupBotDuplicateError(`acp-resume: bot "${bot.name}" is already a member of group "${group.name}"`)
    }

    // D106: Check whether `botId` already belongs to any OTHER group -> if so, fork a brand-new independent Bot!
    const otherGroupMember = this.registry.groups()
      .filter(g => g.id !== groupId)
      .flatMap(g => g.members)
      .find(member => this.registry.get(member.chatId)?.botId === botId)
    if (otherGroupMember !== undefined) {
      const now = Date.now()
      const forkedBot: BotProfile = {
        id: generateEntityId('bot'),
        name: bot.name,
        purpose: bot.purpose,
        ...(bot.backend === undefined ? {} : { backend: bot.backend }),
        ...(bot.variant === undefined ? {} : { variant: bot.variant }),
        ...(bot.model === undefined ? {} : { model: bot.model }),
        ...(bot.effort === undefined ? {} : { effort: bot.effort }),
        ...(bot.defaultCwd === undefined ? {} : { defaultCwd: bot.defaultCwd }),
        ...(bot.avatar === undefined ? {} : { avatar: bot.avatar }),
        forkedFrom: bot.id,
        createdAt: now,
        updatedAt: now,
      }
      this.registry.upsertBot(forkedBot)
      // Copy ONLY user-authored & bot-managed memory sections (zero excerpts, zero board history).
      this.botMemory.copyForFork(bot.id, forkedBot.id)
      try {
        const started = await this.startBotChat(forkedBot.id, {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
        const updated = this.addGroupMember(groupId, started.chatId, options.roleHint, {
          joinedFromChatId: otherGroupMember.chatId,
          joinDisposition: 'forked',
          joinSkipReason: 'forked-from-group',
        })
        return {
          group: updated,
          chatId: started.chatId,
          forkedBot,
          sessionDisposition: 'forked',
          joinedFromChatId: otherGroupMember.chatId,
          joinSkipReason: 'forked-from-group',
        }
      } catch (error: unknown) {
        // Roll back the forked Bot cleanly if starting its initial session failed.
        this.registry.removeBot(forkedBot.id)
        this.botMemory.remove(forkedBot.id)
        throw error
      }
    }

    // D107 (S1) + D164 + 2.3.1: An ungrouped Bot's first group join ALWAYS takes over its existing session
    // (including owner-bound promoted Bots and busy sessions — `scheduleMcpRefresh` defers rotation via
    // `dirtyMcpChats` until the in-flight turn settles, so we NEVER silently abandon prior turns).
    const botChats = this.registry.all()
      .filter(entry => entry.botId === botId)
      .sort((a, b) => b.lastActive - a.lastActive)
    const ungroupedChats = botChats.filter(entry => (
      this.isGroupMemberEligible(entry)
      && this.registry.groupOfChat(entry.chatId) === undefined
    ))
    const reusable = ungroupedChats[0]

    if (reusable !== undefined) {
      const updated = this.addGroupMember(groupId, reusable.chatId, options.roleHint, {
        joinedFromChatId: reusable.chatId,
        joinDisposition: 'taken-over',
      })
      return {
        group: updated,
        chatId: reusable.chatId,
        sessionDisposition: 'taken-over',
        joinedFromChatId: reusable.chatId,
      }
    }

    // No eligible existing session: record why a fresh session was created and any skipped chatId for full provenance.
    const skipped = botChats[0]
    const joinSkipReason: 'no-existing-session' | 'owner-bound' | 'non-direct' = skipped === undefined
      ? 'no-existing-session'
      : 'non-direct'
    const chatId = (await this.startBotChat(botId, { ...(options.signal === undefined ? {} : { signal: options.signal }) })).chatId
    const updated = this.addGroupMember(groupId, chatId, options.roleHint, {
      ...(skipped === undefined ? {} : { joinedFromChatId: skipped.chatId }),
      joinDisposition: 'created-fresh',
      joinSkipReason,
    })
    return {
      group: updated,
      chatId,
      sessionDisposition: 'created-fresh',
      ...(skipped === undefined ? {} : { joinedFromChatId: skipped.chatId }),
      joinSkipReason,
    }
  }

  /**
   * Read the full shared domain state (tasks + soft-deleted tasks + per-member boards + projected handoffs +
   * live/recent multi-Bot relay chains + member sendability + Tier-2 alerts) for one group (D101-B / D101-C / D116 / D210).
   */
  getGroupDomain(groupId: string, backendStatus?: BackendStatusSnapshot): {
    readonly groupId: string
    readonly tasksRevision: number
    readonly tasks: readonly GroupTaskRecord[]
    readonly deletedTasks: readonly GroupTaskRecord[]
    readonly boards: readonly GroupBoardRecord[]
    readonly handoffs: readonly ProjectedGroupHandoff[]
    readonly userAsks: readonly ProjectedGroupUserAsk[]
    readonly memberAvailability: Readonly<Record<string, GroupMemberAvailability>>
    readonly attentionNotices: readonly GroupAttentionNotice[]
    readonly relayChains: readonly GroupRelayChain[]
  } {
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const peers = this.buildGroupPeers(group)
    const taskSnap = this.groupTasks.snapshot(groupId)
    const boards = this.groupBoards.list(groupId, peers)
    const handoffs = this.reconcileGroupHandoffs(groupId)
    const userAsks = this.reconcileGroupUserAsks(groupId)
    const attentionNotices = this.projectGroupAttentionNotices(groupId, handoffs, backendStatus)
    const inFlightByChat = new Map<string, { readonly startedAt: number; readonly inReplyToSeq?: number }>()
    const queuedHandoffs: Array<{ readonly chatId: string; readonly handoffId: string; readonly createdAt: number }> = []
    const memberAvailability: Record<string, GroupMemberAvailability> = {}
    for (const member of group.members) {
      const live = this.live.get(member.chatId)
      if (live !== undefined && live.busy && live.closing === undefined && live.inFlight !== undefined && live.inFlight.groupId === groupId) {
        inFlightByChat.set(member.chatId, {
          startedAt: live.inFlight.startedAt,
          ...(live.inFlight.inReplyToSeq === undefined ? {} : { inReplyToSeq: live.inFlight.inReplyToSeq }),
        })
      } else {
        // D210 M2: Include sleeping members currently reconnecting (`session/load` / `thread/resume`)
        // so the relay chain stays `running` across the cold-start window instead of vanishing or flashing.
        const opening = this.starting.get(member.chatId)
        if (opening !== undefined && opening.groupId === groupId && opening.startedAt !== undefined) {
          inFlightByChat.set(member.chatId, {
            startedAt: opening.startedAt,
            ...(opening.inReplyToSeq === undefined ? {} : { inReplyToSeq: opening.inReplyToSeq }),
          })
        }
      }
      const queue = this.queuedSendsByChat.get(member.chatId)
      if (queue !== undefined) {
        for (const item of queue) {
          if (item.groupId === groupId && item.reason === 'handoff-target-busy' && item.fromHandoffId !== undefined) {
            queuedHandoffs.push({ chatId: member.chatId, handoffId: item.fromHandoffId, createdAt: item.queuedAt })
          }
        }
      }
      const diag = this.diagnoseMemberSendability(member.chatId, backendStatus)
      memberAvailability[member.chatId] = diag.ok
        ? { busy: false }
        : diag.kind === 'busy'
          ? { busy: true }
          : { busy: false, unavailableReason: diag.detail }
    }
    const relayChains = projectGroupRelayChains({
      entries: this.groupLog.read(groupId),
      handoffs,
      tasks: taskSnap.active,
      peers: peers.map(p => ({ chatId: p.chatId, name: p.name, ...(p.botId === undefined ? {} : { botId: p.botId }) })),
      inFlightByChat,
      queuedHandoffs,
    })
    return {
      groupId,
      tasksRevision: taskSnap.revision,
      tasks: taskSnap.active,
      deletedTasks: taskSnap.deleted,
      boards,
      handoffs,
      userAsks,
      memberAvailability,
      attentionNotices,
      relayChains,
    }
  }

  /** Human safety escape hatch: clear one member's board from disk (D101-C). */
  clearGroupBoard(groupId: string, chatId: string): boolean {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    return this.groupBoards.clear(groupId, chatId)
  }

  /**
   * Human safety escape hatch: physically purge a toxic/corrupt task from disk (D101-C), and replace the text of
   * every room activity chip about it (persisted replies and member turns still in flight) with a placeholder.
   * Bot reply prose that quoted the task is not rewritten.
   */
  purgeGroupTask(groupId: string, taskId: string): boolean {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const purged = this.groupTasks.purgeTask(groupId, taskId)
    const normalized = taskId.trim().toUpperCase()
    this.markPendingHandoffsSupersededForTask(groupId, { id: normalized }, 'task-deleted', '用户')
    this.groupLog.redactTaskActivities(groupId, normalized)
    for (const member of group.members) {
      const pending = this.turnActivitiesByChat.get(member.chatId)
      if (pending !== undefined && pending.some(a => a.taskId === normalized)) {
        this.turnActivitiesByChat.set(member.chatId, redactTaskActivities(pending, normalized))
      }
    }
    return purged
  }

  /** Dissolve a Group, remove its room log, tasks, boards, and immediately revoke every member's group MCP token. */
  deleteGroup(groupId: string): void {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const formerMembers = group.members.map(m => m.chatId)
    this.registry.removeGroup(groupId)
    this.groupLog.remove(groupId)
    this.groupTasks.removeGroup(groupId)
    this.groupBoards.removeGroup(groupId)
    this.groupCursors.deleteGroup(groupId)
    this.groupImages.removeGroup(groupId)
    this.groupFiles.removeScope(groupId)
    this.autoHandoffFailuresByGroup.delete(groupId)
    this.handoffsMigratedGroups.delete(groupId)
    this.dropQueuedSendsForGroup(groupId, 'group-deleted')
    this.steerStates.deleteGroup(groupId)
    this.refreshGroupMembersContext(formerMembers, { revokeNow: true })
  }

  /** Save one pasted/dropped/picked image under `groups/<groupId>/images/<uuid>.<ext>` (1.9.4). */
  saveGroupImage(groupId: string, input: SaveGroupImageInput): GroupPostImage {
    this.assertLive()
    if (this.registry.getGroup(groupId) === undefined) {
      throw new Error(`acp-resume: unknown group ${groupId}`)
    }
    return this.groupImages.save(groupId, input)
  }

  /** Read one persisted group image (contained strictly inside `groups/<groupId>/images/`, 1.9.4). */
  readGroupImage(groupId: string, imagePath: string): { readonly mimeType: string; readonly data: string } {
    this.assertLive()
    if (this.registry.getGroup(groupId) === undefined) {
      throw new Error(`acp-resume: unknown group ${groupId}`)
    }
    return this.groupImages.read(groupId, imagePath)
  }

  /** Save one pasted/dropped/picked image for a standalone/ungrouped direct chat (`chats/<chatId>/images/`, D123 B1). */
  saveChatImage(chatId: string, input: SaveGroupImageInput): GroupPostImage {
    this.assertLive()
    if (this.registry.get(chatId) === undefined) {
      throw new Error(`acp-resume: unknown chat ${chatId}`)
    }
    return this.chatImages.save(chatId, input)
  }

  /** Read one persisted standalone chat image (contained strictly inside `chats/<chatId>/images/`, D123 B1). */
  readChatImage(chatId: string, imagePath: string): { readonly mimeType: string; readonly data: string } {
    this.assertLive()
    if (this.registry.get(chatId) === undefined) {
      throw new Error(`acp-resume: unknown chat ${chatId}`)
    }
    return this.chatImages.read(chatId, imagePath)
  }

  /** Validate & load standalone direct-chat image blocks, enforcing `supportsImagesFor(entry)` before sending (D123 B1). */
  prepareDirectImageSend(chatId: string, images: readonly GroupPostImage[] | undefined): {
    readonly images: readonly GroupPostImage[]
    readonly blocks: readonly AcpContentBlock[]
  } {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    if (images === undefined || images.length === 0) return { images: [], blocks: [] }
    const capped = images.slice(0, GROUP_POST_MAX_IMAGES)
    const normalized: GroupPostImage[] = []
    const blocks: AcpContentBlock[] = []
    for (const img of capped) {
      const loaded = this.chatImages.read(chatId, img.path)
      normalized.push({
        path: img.path,
        name: img.name,
        mimeType: loaded.mimeType,
        ...(img.width === undefined ? {} : { width: img.width }),
        ...(img.height === undefined ? {} : { height: img.height }),
      })
      blocks.push({ type: 'image', mimeType: loaded.mimeType, data: loaded.data })
    }
    if (blocks.length > 0 && !this.supportsImagesFor(entry)) {
      throw new GroupImageUnsupportedBackendError(chatId, this.backendName(entry), this.displayNameForMember(entry))
    }
    return { images: normalized, blocks }
  }

  /** Save one non-image local file attachment under `groups/<groupId>/files/` (D123 Decision #3). */
  saveGroupFile(groupId: string, input: SaveGroupFileInput): GroupPostFile {
    this.assertLive()
    if (this.registry.getGroup(groupId) === undefined) {
      throw new Error(`acp-resume: unknown group ${groupId}`)
    }
    return this.groupFiles.save(groupId, input)
  }

  /** Read one persisted group file attachment for preview & download (D153 / D155). */
  readGroupFile(
    groupId: string,
    filePath: string,
    options?: { readonly includeBase64?: boolean },
  ): import('./bot-group-store.js').GroupFileReadResult {
    this.assertLive()
    if (this.registry.getGroup(groupId) === undefined) {
      throw new Error(`acp-resume: unknown group ${groupId}`)
    }
    return this.groupFiles.read(groupId, filePath, options)
  }

  /** Save one non-image local file attachment under `chats/<chatId>/files/` for standalone direct chats (D123 Decision #3). */
  saveChatFile(chatId: string, input: SaveGroupFileInput): GroupPostFile {
    this.assertLive()
    if (this.registry.get(chatId) === undefined) {
      throw new Error(`acp-resume: unknown chat ${chatId}`)
    }
    return this.chatFiles.save(chatId, input)
  }

  /** Read one persisted standalone direct-chat file attachment for preview & download (D153 / D155). */
  readChatFile(
    chatId: string,
    filePath: string,
    options?: { readonly includeBase64?: boolean },
  ): import('./bot-group-store.js').GroupFileReadResult {
    this.assertLive()
    if (this.registry.get(chatId) === undefined) {
      throw new Error(`acp-resume: unknown chat ${chatId}`)
    }
    return this.chatFiles.read(chatId, filePath, options)
  }

  /** Validate & load standalone direct-chat file attachments as ACP `ContentBlock::Resource`, enforcing `supportsFilesFor` (D123 Decision #3). */
  prepareDirectFileSend(chatId: string, files: readonly GroupPostFile[] | undefined): {
    readonly files: readonly GroupPostFile[]
    readonly blocks: readonly AcpContentBlock[]
  } {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    if (files === undefined || files.length === 0) return { files: [], blocks: [] }
    if (!this.supportsFilesFor(entry)) {
      throw new GroupFileUnsupportedBackendError(chatId, this.backendName(entry), this.displayNameForMember(entry))
    }
    const capped = files.slice(0, GROUP_POST_MAX_FILES)
    const normalized: GroupPostFile[] = []
    const blocks: AcpContentBlock[] = []
    for (const file of capped) {
      const block = this.chatFiles.readAsResource(chatId, file)
      normalized.push({
        path: file.path,
        name: file.name,
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
        size: file.size,
      })
      blocks.push(block)
    }
    return { files: normalized, blocks }
  }

  /** Build ACP `ContentBlock::Resource` blocks for a validated list of group file attachment references (D123 Decision #3). */
  private loadGroupFileBlocks(groupId: string, files: readonly GroupPostFile[] | undefined): {
    readonly files: readonly GroupPostFile[]
    readonly blocks: readonly AcpContentBlock[]
  } {
    if (files === undefined || files.length === 0) {
      return { files: [], blocks: [] }
    }
    const capped = files.slice(0, GROUP_POST_MAX_FILES)
    const normalized: GroupPostFile[] = []
    const blocks: AcpContentBlock[] = []
    for (const file of capped) {
      const block = this.groupFiles.readAsResource(groupId, file)
      normalized.push({
        path: file.path,
        name: file.name,
        ...(file.mimeType === undefined ? {} : { mimeType: file.mimeType }),
        size: file.size,
      })
      blocks.push(block)
    }
    return { files: normalized, blocks }
  }

  /** Build ACP `ContentBlock::Image` blocks for a validated list of group image references. */
  private loadGroupImageBlocks(groupId: string, images: readonly GroupPostImage[] | undefined): {
    readonly images: readonly GroupPostImage[]
    readonly blocks: readonly AcpContentBlock[]
  } {
    if (images === undefined || images.length === 0) {
      return { images: [], blocks: [] }
    }
    const capped = images.slice(0, GROUP_POST_MAX_IMAGES)
    const normalized: GroupPostImage[] = []
    const blocks: AcpContentBlock[] = []
    for (const img of capped) {
      const loaded = this.groupImages.read(groupId, img.path)
      normalized.push({
        path: img.path,
        name: img.name,
        mimeType: loaded.mimeType,
        ...(img.width === undefined ? {} : { width: img.width }),
        ...(img.height === undefined ? {} : { height: img.height }),
      })
      blocks.push({
        type: 'image',
        mimeType: loaded.mimeType,
        data: loaded.data,
      })
    }
    return { images: normalized, blocks }
  }

  /**
   * Append a Focus Direct mid-turn steer (`补充`) post into `groups/<groupId>.jsonl` so the steered
   * supplement is persisted and visible as a user bubble in Focus Direct View (D123 H3).
   */
  recordGroupMemberSteer(
    groupId: string,
    chatId: string,
    rawText: string,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
  ): GroupUserPost | undefined {
    const group = this.registry.getGroup(groupId)
    if (group === undefined || !group.members.some(m => m.chatId === chatId)) return undefined
    const entry = this.registry.get(chatId)
    if (entry === undefined) return undefined
    const text = rawText.trim()
    const hasImages = images !== undefined && images.length > 0
    const hasFiles = files !== undefined && files.length > 0
    if (text === '' && !hasImages && !hasFiles) return undefined
    const name = this.displayNameForMember(entry)
    return this.groupLog.append(groupId, {
      kind: 'post',
      at: Date.now(),
      author: 'user',
      text,
      mentions: [chatId],
      mentionNames: [name],
      ...(hasImages ? { images } : {}),
      ...(hasFiles ? { files } : {}),
      steered: true,
      direct: true,
    }) as GroupUserPost
  }

  /** Find the Group that currently contains `chatId`, if any (D103). */
  groupOfChat(chatId: string): GroupRecord | undefined {
    return this.listGroups().find(g => g.members.some(m => m.chatId === chatId))
  }

  /** Read persisted pointer-only conversation entries of a Group Room (excludes internal `kind: 'handoff'` state events and stale queued traces). */
  readGroupPosts(groupId: string, options?: { readonly afterSeq?: number; readonly limit?: number }): readonly GroupRoomEntry[] {
    if (this.registry.getGroup(groupId) === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const rawFull = this.groupLog.read(groupId)
    // D183: Collect active queued handoff IDs and delivered handoff IDs so any `handoff-queued` trace whose
    // handoff later failed, was stopped, or was cancelled is cleared cleanly from room reads.
    const activeQueuedHandoffIds = new Set<string>()
    for (const list of this.queuedSendsByChat.values()) {
      for (const item of list) {
        if (item.groupId === groupId && item.fromHandoffId !== undefined) {
          activeQueuedHandoffIds.add(item.fromHandoffId)
        }
      }
    }
    const projectedHandoffs = projectGroupHandoffs(rawFull)
    const deliveredHandoffIds = new Set<string>()
    for (const h of projectedHandoffs) {
      if (h.state === 'approved' && h.approvedPostSeq !== undefined) {
        deliveredHandoffIds.add(h.handoffId)
      }
    }
    const afterSeq = options?.afterSeq
    const all = rawFull.filter(entry => {
      if (afterSeq !== undefined && entry.seq <= afterSeq) return false
      if (entry.kind === 'handoff' || entry.kind === 'handoff-migrated' || entry.kind === 'attention-dismissed') return false
      if (entry.kind === 'system' && entry.event === 'handoff-queued' && entry.handoffId !== undefined) {
        return activeQueuedHandoffIds.has(entry.handoffId) || deliveredHandoffIds.has(entry.handoffId)
      }
      return true
    })
    const limit = options?.limit
    if (limit !== undefined && limit >= 0 && all.length > limit) {
      return all.slice(all.length - limit)
    }
    return all
  }

  /**
   * Check whether a group's implicit target Bot (last completed replier or designated Main Bot) is available
   * to receive an unmentioned post (D100 A2 / D103 Node 15).
   * Distinguishes: missing / deleted / removed / busy / backend-unready (missing/login/timeout).
   * Idle-released chats with a valid registry entry, in-group membership, non-busy state, and ready backend ARE AVAILABLE (Case ⑤).
   */
  private assertGroupTargetAvailable(
    group: GroupRecord,
    targetChatId: string | undefined,
    backendSnapshot: BackendStatusSnapshot | undefined,
  ): { readonly chatId: string; readonly name: string } {
    if (targetChatId === undefined || targetChatId.trim() === '') {
      throw new GroupHostUnavailableError('missing')
    }
    const entry = this.registry.get(targetChatId)
    if (entry === undefined) {
      throw new GroupHostUnavailableError('deleted')
    }
    const targetName = this.displayNameForMember(entry)
    if (!group.members.some(m => m.chatId === targetChatId)) {
      throw new GroupHostUnavailableError('removed', targetName)
    }
    const live = this.live.get(targetChatId)
    // 1.9.3: Do NOT reject `live.busy` here — an in-flight implicit target takes the same mid-turn
    // steer (or `steer-unsupported` fallback for Codex) path as an explicit `@` mention.
    // Still reject while starting/reconnecting or changing settings (`closing` is awaited inside `send()`).
    if (this.starting.has(targetChatId) || live?.changing === true) {
      throw new GroupHostUnavailableError('busy', targetName)
    }
    const backendName = this.backendName(entry)
    if (!this.backends.has(backendName)) {
      throw new GroupHostUnavailableError('backend-unready', targetName)
    }
    const status = backendSnapshot?.backends.find(b => b.id === backendName)
    const botExplicitModel = entry.botId !== undefined ? this.registry.getBot(entry.botId)?.model?.trim() : undefined
    const hasExplicitModel = botExplicitModel !== undefined && botExplicitModel !== ''
    if (status !== undefined && !isBackendSelectableInPicker(status, { allowModelRequired: hasExplicitModel })) {
      if (status.reason === 'missing-executable') {
        throw new GroupHostUnavailableError('backend-missing', targetName)
      }
      if (status.readiness === 'needs-login' || status.reason === 'login-required') {
        throw new GroupHostUnavailableError('backend-login', targetName)
      }
      if (status.reason === 'probe-timeout') {
        throw new GroupHostUnavailableError('backend-timeout', targetName)
      }
      throw new GroupHostUnavailableError('backend-unready', targetName)
    }
    if (live === undefined) {
      const backendSpec = this.backends.get(backendName)
      if (backendSpec !== undefined) {
        this.assertVariantMinVersion(backendSpec, this.resolveVariantFor(backendSpec, entry.botId), backendSnapshot)
      }
      if (entry.remoteSessionId !== '') {
        try {
          this.assertSameAgent(entry)
        } catch {
          throw new GroupHostUnavailableError('backend-unready', targetName)
        }
      }
    }
    return { chatId: targetChatId, name: targetName }
  }

  /**
   * Post one human message to a Group Room (D100 calibrated / D103 Node 15):
   * - Explicit `@name` mentions address ONLY those members (idle/released -> new turn via protocol-native context;
   *   in-flight -> steer/插话 when supported, else D31 `steer-unsupported` skip for Codex/unsupported).
   * - Zero explicit `@` mentions -> resolve via shared `resolveImplicitGroupReplyTarget`:
   *   most recent `completed` replier after the last user post, falling back to `hostChatId`;
   *   refuse with {@link GroupHostUnavailableError} (WITHOUT logging/sending) if that target is unavailable/busy/deleted/removed.
   * - Human-driven invariant: bot replies NEVER trigger another wake; bots never forward to other bots.
   */
  postToGroupRoom(
    groupId: string,
    rawText: string,
    options: {
      readonly signal?: AbortSignal
      readonly backendStatus?: BackendStatusSnapshot
      readonly expectedRevision?: number
      /** Explicit member chatIds chosen via `@` autocomplete to disambiguate duplicate Bot names in the group (D106). */
      readonly explicitMentions?: readonly string[]
      /**
       * When `true`, strictly route ONLY to `explicitMentions` and NEVER parse prose `@` from `rawText` (D155).
       * Used for `ask_user` replies and Kanban task wakes so untrusted Bot text or manual `@Peer` cannot wake unrelated Bots.
       */
      readonly skipProseMentions?: boolean
      /** Optional pending `ask_user` id being replied to (locks routing to `ask.fromChatId`, skips prose `@`, resolves only that ask, D155). */
      readonly replyToAskId?: string
      /** When `true`, skip bulk auto-resolving pending `ask_user` prompts on the target Bot (caller handles resolution or keeps asks pending, D155). */
      readonly skipAutoResolveUserAsks?: boolean
      /**
       * When `false`, disable D168 deferred-queue degradation and reject in-flight unsupported targets pre-send
       * (used by `replyGroupUserAsk` & `wakeGroupTaskMember` so ask resolution / task state never drifts on drop, D169).
       */
      readonly allowQueuedFallback?: boolean
      /** Persisted image attachments saved under `groups/<groupId>/images/` (1.9.4). */
      readonly images?: readonly GroupPostImage[]
      /** Persisted non-image file attachments saved under `groups/<groupId>/files/` (D123 Decision #3). */
      readonly files?: readonly GroupPostFile[]
    } = {},
  ): GroupPostResult {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (options.expectedRevision !== undefined && (group.revision ?? 0) !== options.expectedRevision) {
      throw new GroupRevisionMismatchError(options.expectedRevision, group.revision ?? 0)
    }
    const text = rawText.trim()
    const { images: validatedImages, blocks: imageBlocks } = this.loadGroupImageBlocks(groupId, options.images)
    const { files: validatedFiles, blocks: fileBlocks } = this.loadGroupFileBlocks(groupId, options.files)
    if (text === '' && validatedImages.length === 0 && validatedFiles.length === 0) throw new Error('acp-resume: message must not be empty')
    if (Array.from(text).length > GROUP_POST_MAX_CHARS) {
      throw new Error(`acp-resume: group post exceeds maximum length of ${GROUP_POST_MAX_CHARS} characters`)
    }

    const peers = this.buildGroupPeers(group)
    const existingPosts = this.groupLog.read(groupId)

    let strictSkipProse = options.skipProseMentions === true
    let strictExplicitMentions = options.explicitMentions
    let onlyResolveAskId: string | undefined
    if (options.replyToAskId !== undefined && options.replyToAskId.trim() !== '') {
      const targetAsk = this.reconcileGroupUserAsks(groupId).find(
        a => a.askId === options.replyToAskId!.trim() && a.state === 'pending',
      )
      if (targetAsk !== undefined) {
        strictSkipProse = true
        strictExplicitMentions = [targetAsk.fromChatId]
        onlyResolveAskId = targetAsk.askId
      }
    }

    let targetChatIds: readonly string[]
    let targetNames: readonly string[]
    let routedToHost = false
    let routedToLastReplier = false

    if (strictSkipProse) {
      const seenExplicit = new Set<string>()
      const explicitIds: string[] = []
      const explicitNames: string[] = []
      for (const id of strictExplicitMentions ?? []) {
        if (seenExplicit.has(id)) continue
        const peer = peers.find(p => p.chatId === id)
        if (peer === undefined) continue
        seenExplicit.add(id)
        explicitIds.push(peer.chatId)
        explicitNames.push(peer.name)
      }
      if (explicitIds.length === 0) {
        throw new Error('acp-resume: explicit mention target is unavailable in group')
      }
      if (explicitIds.length > GROUP_MAX_CONCURRENT_WAKES) {
        throw new Error(`acp-resume: at most ${GROUP_MAX_CONCURRENT_WAKES} bots may be mentioned in a single post`)
      }
      targetChatIds = explicitIds
      targetNames = explicitNames
    } else {
      const parsed = parseRoomMentions(
        text,
        peers.map(p => ({ chatId: p.chatId, name: p.name, ...(p.botId === undefined ? {} : { botId: p.botId }) })),
        strictExplicitMentions,
      )
      if (parsed.unknownLeadingMention !== undefined) {
        throw new GroupUnknownMentionError(parsed.unknownLeadingMention)
      }
      if (parsed.ambiguousMentions !== undefined && parsed.ambiguousMentions.length > 0) {
        const first = parsed.ambiguousMentions[0]!
        throw new GroupAmbiguousMentionError(first.name, first.count)
      }

      if (parsed.chatIds.length === 0) {
        // D103 Node 15 + D105: unmentioned post routes via 4-tier priority (explicit tail @ -> in-flight -> last completed replier -> Main Bot).
        const memberIds = new Set(group.members.map(m => m.chatId))
        const inFlightInGroup: { readonly chatId: string; readonly startedAt: number; readonly inReplyToSeq?: number }[] = []
        for (const m of group.members) {
          const liveM = this.live.get(m.chatId)
          const inf = liveM?.busy === true ? liveM.inFlight : undefined
          if (inf !== undefined && inf.groupId === groupId) {
            inFlightInGroup.push({
              chatId: m.chatId,
              startedAt: inf.startedAt,
              ...(inf.inReplyToSeq === undefined ? {} : { inReplyToSeq: inf.inReplyToSeq }),
            })
          }
        }
        const implicit = resolveImplicitGroupReplyTarget(existingPosts, memberIds, group.hostChatId, inFlightInGroup)
        const resolved = this.assertGroupTargetAvailable(
          group,
          implicit?.chatId ?? group.hostChatId,
          options.backendStatus ?? this.opts.backendStatus?.(),
        )
        targetChatIds = [resolved.chatId]
        targetNames = [resolved.name]
        if (implicit?.reason === 'last-replier') routedToLastReplier = true
        else routedToHost = true
      } else {
        if (parsed.chatIds.length > GROUP_MAX_CONCURRENT_WAKES) {
          throw new Error(`acp-resume: at most ${GROUP_MAX_CONCURRENT_WAKES} bots may be mentioned in a single post`)
        }
        targetChatIds = parsed.chatIds
        targetNames = parsed.names
      }
    }

    // 1.9.4 + D113 A10 + D157 + D158 + D209: If this post carries images or files, validate up front before appending:
    // (1) reject backends whose effective capabilities disallow image/resource blocks instead of silently dropping them;
    // (2) when steering an in-flight member, allow ONLY transports that natively carry content blocks (`prompt-handoff`,
    //     e.g. agy >= 1.5.0, or Codex native `turn/steer`). When ALL targeted members are blocked (including single-target
    //     posts), reject the post before appending; when a multi-mention post has both supported and unsupported targets,
    //     skip ONLY the unsupported running targets and deliver to the rest (D158).
    const attachmentSteerSkipped = new Map<string, { readonly kind: 'image' | 'file' | 'media'; readonly name?: string; readonly backendDisplay?: string }>()
    if (imageBlocks.length > 0) {
      for (const targetChatId of targetChatIds) {
        const targetEntry = this.registry.get(targetChatId)
        const targetPeer = peers.find(p => p.chatId === targetChatId)
        const backendName = targetEntry !== undefined ? this.backendName(targetEntry) : undefined
        if (targetEntry !== undefined && backendName !== undefined) {
          if (!this.supportsImagesFor(targetEntry)) {
            throw new GroupImageUnsupportedBackendError(targetChatId, backendName, targetPeer?.name)
          }
        }
        const live = this.live.get(targetChatId)
        if (live !== undefined && live.busy && live.closing === undefined) {
          if (backendName === undefined || !this.steerSupportsBlocksFor(targetChatId, backendName)) {
            attachmentSteerSkipped.set(targetChatId, {
              kind: fileBlocks.length > 0 ? 'media' : 'image',
              ...(targetPeer?.name === undefined ? {} : { name: targetPeer.name }),
              ...(backendName === undefined ? {} : { backendDisplay: this.displayBackend(backendName) }),
            })
          }
        }
      }
    }
    if (fileBlocks.length > 0) {
      for (const targetChatId of targetChatIds) {
        const targetEntry = this.registry.get(targetChatId)
        const targetPeer = peers.find(p => p.chatId === targetChatId)
        const backendName = targetEntry !== undefined ? this.backendName(targetEntry) : undefined
        if (targetEntry !== undefined && backendName !== undefined) {
          if (!this.supportsFilesFor(targetEntry)) {
            throw new GroupFileUnsupportedBackendError(targetChatId, backendName, targetPeer?.name)
          }
        }
        const live = this.live.get(targetChatId)
        if (live !== undefined && live.busy && live.closing === undefined) {
          if (backendName === undefined || !this.steerSupportsBlocksFor(targetChatId, backendName)) {
            const prev = attachmentSteerSkipped.get(targetChatId)
            attachmentSteerSkipped.set(targetChatId, {
              kind: prev !== undefined ? 'media' : 'file',
              ...(targetPeer?.name === undefined ? {} : { name: targetPeer.name }),
              ...(backendName === undefined ? {} : { backendDisplay: this.displayBackend(backendName) }),
            })
          }
        }
      }
    }
    // D168 / D169 / D206 / D209: Partition in-flight targets whose mid-turn steer cannot carry this payload into the
    // explicit deferred queue (`attachment-steer-unsupported`, `steer-unsupported`, OR unknown-capability custom ACP
    // fail-closed to prevent duplicate steered+drained posts), while preserving immediate true steer for known
    // steer-capable targets (kiro/lingee pure text, agy `prompt-handoff`, and Codex native `turn/steer`!).
    const allowQueued = options.allowQueuedFallback !== false && onlyResolveAskId === undefined
    const queuedReasonByChat = new Map<string, QueuedSendReason>()
    for (const targetChatId of targetChatIds) {
      if (attachmentSteerSkipped.has(targetChatId)) {
        if (!allowQueued) {
          const skipInfo = attachmentSteerSkipped.get(targetChatId)!
          if (skipInfo.kind === 'image') throw new GroupImageSteerUnsupportedError(targetChatId, skipInfo.name, skipInfo.backendDisplay)
          throw new GroupFileSteerUnsupportedError(targetChatId, skipInfo.name, skipInfo.backendDisplay)
        }
        queuedReasonByChat.set(targetChatId, 'attachment-steer-unsupported')
        continue
      }
      const entry = this.registry.get(targetChatId)
      if (entry === undefined) continue
      const live = this.live.get(targetChatId)
      if (live === undefined || !live.busy || live.closing !== undefined) continue
      const backendName = this.backendName(entry)
      const steerSupport = this.steerSupportFor(targetChatId, backendName)
      // D173 / D206: known-unsupported (declared, version-gated, or learned for this chat) queues with no post.
      // Supported (including Codex native `turn/steer`) AND unknown targets get the post first and a bounded steer after it;
      // ask replies never queue, so an unknown target there still fails closed before anything is written.
      if (steerSupport === 'unsupported' || (steerSupport === 'unknown' && !allowQueued)) {
        if (!allowQueued) {
          throw new AcpSteerUnsupportedError()
        }
        queuedReasonByChat.set(targetChatId, 'steer-unsupported')
      }
    }

    const queueTargets = targetChatIds.filter(id => queuedReasonByChat.has(id))
    const immediateTargets = targetChatIds.filter(id => !queuedReasonByChat.has(id))

    // Enforce per-chat queue cap atomically BEFORE mutating group room log or any target queue.
    for (const targetChatId of queueTargets) {
      const existingQueue = this.queuedSendsByChat.get(targetChatId)
      if (existingQueue !== undefined && existingQueue.length >= QUEUED_SEND_MAX_PER_CHAT) {
        const targetPeer = peers.find(p => p.chatId === targetChatId)
        throw new QueuedSendLimitError(targetChatId, QUEUED_SEND_MAX_PER_CHAT, targetPeer?.name)
      }
    }

    const queuedChatIds: string[] = []
    const queuedItems: QueuedSendSummary[] = []
    for (const targetChatId of queueTargets) {
      const targetPeer = peers.find(p => p.chatId === targetChatId)
      const reason = queuedReasonByChat.get(targetChatId)!
      const item = this.pushQueuedSendInternal(targetChatId, {
        targetName: targetPeer?.name ?? targetChatId,
        groupId,
        text,
        ...(validatedImages.length > 0 ? { images: validatedImages } : {}),
        ...(validatedFiles.length > 0 ? { files: validatedFiles } : {}),
        reason,
        ...(onlyResolveAskId === undefined ? {} : { replyToAskId: onlyResolveAskId }),
        ...(routedToHost ? { routedToHost: true as const } : {}),
        ...(routedToLastReplier ? { routedToLastReplier: true as const } : {}),
        ...(options.backendStatus === undefined ? {} : { backendStatus: options.backendStatus }),
      })
      queuedChatIds.push(targetChatId)
      queuedItems.push(item)
    }

    // D168: When ALL targets degraded to explicit deferred queue, do NOT write a post to `groups/<groupId>.jsonl` yet;
    // the actual post is appended with its real dispatch timestamp once the active turn settles normally!
    if (immediateTargets.length === 0) {
      return {
        wokenChatIds: [],
        steeredChatIds: [],
        queuedChatIds,
        queued: queuedItems,
        skipped: [],
        wakes: [],
      }
    }

    const immediateNames = immediateTargets
      .map(cid => peers.find(p => p.chatId === cid)?.name)
      .filter((name): name is string => name !== undefined)
    // Pre-check whether any immediate target will be steered mid-turn so the persisted user post carries `steered: true`.
    const steerTargets = immediateTargets.filter(targetChatId => {
      const live = this.live.get(targetChatId)
      return live !== undefined && live.busy && live.closing === undefined
    })
    const willSteerAny = steerTargets.length > 0
    const post = this.groupLog.append(groupId, {
      kind: 'post',
      at: Date.now(),
      author: 'user',
      text,
      mentions: immediateTargets,
      ...(immediateNames.length > 0 ? { mentionNames: immediateNames } : {}),
      ...(validatedImages.length > 0 ? { images: validatedImages } : {}),
      ...(validatedFiles.length > 0 ? { files: validatedFiles } : {}),
      ...(routedToHost ? { routedToHost: true as const } : {}),
      ...(routedToLastReplier ? { routedToLastReplier: true as const } : {}),
      ...(willSteerAny ? { steered: true as const, steerTargets } : {}),
    }) as GroupUserPost

    const wokenChatIds: string[] = []
    const steeredChatIds: string[] = []
    const skipped: Array<{ readonly chatId: string; readonly name?: string; readonly reason: string }> = []
    const wakes: Promise<void>[] = []

    // D151 / D155: Auto-resolve pending `user-ask` prompts for immediate targets only (queued targets resolve on actual dispatch).
    if (options.skipAutoResolveUserAsks !== true) {
      for (const targetChatId of immediateTargets) {
        this.resolvePendingUserAsksForChat(groupId, targetChatId, post.seq, 'user-replied', undefined, onlyResolveAskId)
      }
    }

    for (const targetChatId of immediateTargets) {
      const targetPeer = peers.find(p => p.chatId === targetChatId)
      const entry = this.registry.get(targetChatId)
      if (targetPeer === undefined || entry === undefined) {
        skipped.push({ chatId: targetChatId, reason: 'member-unavailable' })
        continue
      }
      const backendSpec = this.backendFor(entry)
      const live = this.live.get(targetChatId)

      // D100 A3 + 1.9.3 + D158 + D168 + D173: an in-flight target gets this already-written post as a mid-turn steer;
      // runPostSteer records the outcome per target (steered / queued on -32601 or timeout / failed) and never posts again.
      if (steerTargets.includes(targetChatId) && live !== undefined) {
        steeredChatIds.push(targetChatId)
        // D101-A: If this in-flight turn originated in a 1:1 standalone chat (not this Group Room),
        // bind its volatile inFlight projection to this group and record a single room-reply hook
        // so its settled reply lands in `groups/<groupId>.jsonl` instead of disappearing.
        if (live.inFlight !== undefined && live.inFlight.groupId !== groupId && live.steeredGroupReply === undefined) {
          live.inFlight = { ...live.inFlight, groupId }
          live.steeredGroupReply = {
            groupId,
            inReplyToSeq: post.seq,
            authorName: targetPeer.name,
            ...(entry.botId === undefined ? {} : { botId: entry.botId }),
            cwd: entry.cwd,
          }
        }
        wakes.push(this.runPostSteer({
          groupId,
          post,
          chatId: targetChatId,
          targetName: targetPeer.name,
          text,
          extraBlocks: [...imageBlocks, ...fileBlocks],
          images: validatedImages,
          files: validatedFiles,
          allowQueue: allowQueued,
          ...(options.backendStatus === undefined ? {} : { backendStatus: options.backendStatus }),
        }))
        continue
      }

      const diag = this.diagnoseMemberSendability(targetChatId, options.backendStatus)
      if (!diag.ok) {
        skipped.push({
          chatId: targetChatId,
          name: targetPeer.name,
          reason: diag.kind === 'busy' ? 'busy' : `backend-unavailable:${diag.detail}`,
        })
        continue
      }

      // D116 §3: Delta posts strictly after this member's persisted `lastReadRoomSeq` (fallback once to last reply),
      // so room posts arriving while this member was busy are NEVER dropped into a delta black hole.
      const { deltaPosts, readMaxSeq } = this.computeMemberRoomDelta(groupId, targetChatId, existingPosts, post.seq)
      const hasGroupMcp = this.hasLiveGroupMcp(targetChatId, entry, groupId)
      const taskPulse = this.groupTasks.summarizePulse(groupId, targetChatId)
      const pendingTurnHandoffs = this.buildPendingTurnHandoffBriefs(groupId, targetChatId, peers)
      const pendingHandoffsNonce = pendingTurnHandoffs.length > 0 ? generateFenceNonce() : undefined
      const turnHeaderResource = buildGroupTurnHeaderResource(
        groupId,
        taskPulse,
        pendingTurnHandoffs,
        groupToolNamingForCommand(backendSpec.specBase.command),
        pendingHandoffsNonce,
        hasGroupMcp,
        backendSpec.protocol === 'codex' && hasGroupMcp,
      )
      const pendingHandoffsUntrustedResource = pendingHandoffsNonce === undefined
        ? undefined
        : buildPendingHandoffsUntrustedResource(groupId, pendingTurnHandoffs, pendingHandoffsNonce)
      const taskSlice = this.groupTasks.buildDeltaSlice(groupId, targetChatId)
      const boardPreviews = hasGroupMcp
        ? undefined
        : this.groupBoards.list(groupId, peers)
            .filter(b => b.bytes > 0)
            .map(b => ({ owner: b.authorName, preview: b.content.slice(0, 320) }))
      const deltaResource = buildGroupRoomDeltaResource({
        group,
        target: targetPeer,
        peers,
        deltaPosts,
        hasGroupMcp,
        taskSlice,
        ...(boardPreviews === undefined || boardPreviews.length === 0 ? {} : { boardPreviews }),
      })
      const rulesResource = this.maybeGroupRulesFallbackResource(group, entry, peers, hasGroupMcp, taskPulse)
      const contextResources = [
        ...(rulesResource === undefined ? [] : [rulesResource]),
        turnHeaderResource,
        ...(pendingHandoffsUntrustedResource === undefined ? [] : [pendingHandoffsUntrustedResource]),
        ...(deltaResource === undefined ? [] : [deltaResource]),
      ]

      const startedAt = Date.now()
      this.activeRoomPostSeqByChat.set(targetChatId, post.seq)
      this.turnActivitiesByChat.delete(targetChatId)
      this.turnProposedHandoffsByChat.delete(targetChatId)
      wokenChatIds.push(targetChatId)
      const wakePromise = this.send(targetChatId, text, options.signal, {
        groupId,
        inReplyToSeq: post.seq,
        contextResources,
        deferQueueDrain: true,
        ...(imageBlocks.length > 0 ? { imageBlocks } : {}),
        ...(fileBlocks.length > 0 ? { fileBlocks } : {}),
      })
        .then(result => {
          const activities = this.takeTurnActivities(targetChatId)
          this.activeRoomPostSeqByChat.delete(targetChatId)
          if (this.registry.getGroup(groupId) === undefined) return
          // D116 §3: Advance cursor ONLY on completed turn to prompt-assembly `readMaxSeq` (`error` never advances).
          if (result.stopReason === 'completed') {
            this.groupCursors.set(groupId, targetChatId, readMaxSeq)
          }
          const turnEntries = this.turnLog.read(targetChatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          const now = Date.now()
          this.appendGroupReplySafe(groupId, {
            kind: 'reply',
            at: now,
            inReplyToSeq: post.seq,
            chatId: targetChatId,
            ...(entry.botId === undefined ? {} : { botId: entry.botId }),
            authorName: targetPeer.name,
            cwd: entry.cwd,
            turnSeq,
            output: result.output,
            ...(result.finalText === undefined ? {} : { finalText: result.finalText }),
            stopReason: result.stopReason,
            durationMs: Math.max(0, now - startedAt),
            ...(result.stopReason === 'error' ? { error: result.failureKind ?? 'error' } : {}),
            ...(activities.length > 0 ? { activities } : {}),
            ...(result.changedFiles !== undefined && result.changedFiles.length > 0 ? { changedFiles: result.changedFiles } : {}),
            ...(result.toolCallCount !== undefined && result.toolCallCount > 0 ? { toolCallCount: result.toolCallCount } : {}),
            ...(result.usage === undefined ? {} : { usage: result.usage }),
            ...(result.compacted === true ? { compacted: true as const } : {}),
            ...(result.freshSession ? { freshSession: true as const } : {}),
          })
        })
        .catch((error: unknown) => {
          const activities = this.takeTurnActivities(targetChatId)
          this.activeRoomPostSeqByChat.delete(targetChatId)
          if (this.registry.getGroup(groupId) === undefined) return
          const turnEntries = this.turnLog.read(targetChatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          const now = Date.now()
          const connErr = error instanceof AcpConnectionError
            ? error
            : (error instanceof Error && error.cause instanceof AcpConnectionError ? error.cause : undefined)
          const isUnsupportedFile = error instanceof GroupFileUnsupportedBackendError
          const isUnsupportedImage = error instanceof GroupImageUnsupportedBackendError
          const errorDetails = isUnsupportedFile || isUnsupportedImage
            ? undefined
            : classifyStartErrorDetails(error, connErr?.stage)
          this.appendGroupReplySafe(groupId, {
            kind: 'reply',
            at: now,
            inReplyToSeq: post.seq,
            chatId: targetChatId,
            ...(entry.botId === undefined ? {} : { botId: entry.botId }),
            authorName: targetPeer.name,
            cwd: entry.cwd,
            turnSeq,
            output: '',
            stopReason: 'error',
            durationMs: Math.max(0, now - startedAt),
            error: isUnsupportedFile
              ? 'file-unsupported-backend'
              : isUnsupportedImage
                ? 'image-unsupported-backend'
                : (errorDetails?.reason === 'start-failed' ? 'turn-failed' : (errorDetails?.reason ?? 'turn-failed')),
            ...(errorDetails === undefined ? {} : { errorDetails }),
            ...(activities.length > 0 ? { activities } : {}),
          })
        })
        .finally(() => {
          this.flushDeferredQueueDrain(targetChatId)
        })
      wakes.push(wakePromise)
    }

    // D119 Phase 3.5: Direct `@target` in the group room keeps non-deferred `pending` handoffs pending (so the Bot can
    // claim/decline via turn-header injection). For already-`expired` handoffs targeting an addressed member
    // (D150), the 30m window already elapsed — addressing that member directly resolves the stale expired card
    // as `superseded` (`direct-mention`) so it exits top "待你拍板" and decrements the amber badge.
    const addressedChatIds = [...wokenChatIds, ...steeredChatIds]
    if (addressedChatIds.length > 0) {
      this.markExpiredHandoffsSupersededByDirectMention(groupId, addressedChatIds)
    }

    return { post, wokenChatIds, steeredChatIds, queuedChatIds, queued: queuedItems, skipped, wakes }
  }

  /**
   * Send a human message directly inside one Bot's group-dedicated session detail page (D103 Node 12):
   * - Targets ONLY `chatId` (NEVER parses `@` to wake or steer sibling bots).
   * - Writes BOTH the user `post` and the settled Bot `reply` (including activities) into `groups/<groupId>.jsonl`
   *   so returning to the Group Room reflects the full exchange seamlessly.
   * - Rejects via `assertSendable(chatId)` BEFORE mutating the room log when busy or changing settings.
   */
  postToGroupMember(
    groupId: string,
    chatId: string,
    rawText: string,
    options: {
      readonly signal?: AbortSignal
      readonly direct?: boolean
      readonly skipAutoResolveUserAsks?: boolean
      readonly onlyResolveAskId?: string
      readonly routedToHost?: true
      readonly routedToLastReplier?: true
      readonly images?: readonly GroupPostImage[]
      readonly files?: readonly GroupPostFile[]
      readonly onTurnStarted?: () => void
      readonly onWakeError?: (error: unknown) => void
      /** Deferred queue item this post dispatches (D171); stored on the post for exact client reconciliation. */
      readonly dispatchedFromQueueId?: string
      /**
       * Re-deliver this existing post instead of writing a new one (D173): a queued copy whose steer failed after its
       * post was written. Falls back to a new post when that post is gone from the log.
       */
      readonly reusePostSeq?: number
    } = {},
  ): { readonly post: GroupUserPost; readonly wake: Promise<void> } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (!group.members.some(m => m.chatId === chatId)) {
      throw new Error(`acp-resume: chat ${chatId} is not a member of group ${groupId}`)
    }
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const text = rawText.trim()
    const { images: validatedImages, blocks: imageBlocks } = this.loadGroupImageBlocks(groupId, options.images)
    const { files: validatedFiles, blocks: fileBlocks } = this.loadGroupFileBlocks(groupId, options.files)
    if (text === '' && validatedImages.length === 0 && validatedFiles.length === 0) throw new Error('acp-resume: message must not be empty')
    if (Array.from(text).length > GROUP_POST_MAX_CHARS) {
      throw new Error(`acp-resume: group post exceeds maximum length of ${GROUP_POST_MAX_CHARS} characters`)
    }

    this.assertSendable(chatId)
    if (imageBlocks.length > 0) {
      const backendName = this.backendName(entry)
      if (!this.supportsImagesFor(entry)) {
        throw new GroupImageUnsupportedBackendError(chatId, backendName, this.displayNameForMember(entry))
      }
    }
    if (fileBlocks.length > 0) {
      const backendName = this.backendName(entry)
      if (!this.supportsFilesFor(entry)) {
        throw new GroupFileUnsupportedBackendError(chatId, backendName, this.displayNameForMember(entry))
      }
    }

    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === chatId)
    if (targetPeer === undefined) throw new Error(`acp-resume: unknown member ${chatId}`)

    const existingPosts = this.groupLog.read(groupId)
    const reused = options.reusePostSeq === undefined
      ? undefined
      : existingPosts.find((e): e is GroupUserPost => e.kind === 'post' && e.seq === options.reusePostSeq && e.author === 'user' && e.mentions.includes(chatId))
    const post = reused ?? this.groupLog.append(groupId, {
      kind: 'post',
      at: Date.now(),
      author: 'user',
      text,
      mentions: [chatId],
      mentionNames: [targetPeer.name],
      ...(validatedImages.length > 0 ? { images: validatedImages } : {}),
      ...(validatedFiles.length > 0 ? { files: validatedFiles } : {}),
      ...(options.routedToHost === true ? { routedToHost: true as const } : {}),
      ...(options.routedToLastReplier === true ? { routedToLastReplier: true as const } : {}),
      ...(options.direct === true ? { direct: true as const } : {}),
      ...(options.dispatchedFromQueueId === undefined ? {} : { dispatchedFromQueueId: options.dispatchedFromQueueId }),
    }) as GroupUserPost

    // D151 / D155: Human reply in Focus Direct automatically resolves pending `user-ask` prompts from this Bot
    // (unless `skipAutoResolveUserAsks` is set by `replyGroupUserAsk` which resolves ONLY the targeted ask).
    // A reused post already resolved its asks when it was first written (D173).
    if (options.skipAutoResolveUserAsks !== true && reused === undefined) {
      this.resolvePendingUserAsksForChat(groupId, chatId, post.seq, 'user-replied', undefined, options.onlyResolveAskId)
    }

    const { deltaPosts, readMaxSeq } = this.computeMemberRoomDelta(groupId, chatId, existingPosts, post.seq, reused === undefined ? undefined : new Set([post.seq]))
    const hasGroupMcp = this.hasLiveGroupMcp(chatId, entry, groupId)
    const taskPulse = this.groupTasks.summarizePulse(groupId, chatId)
    // D123 Decision #4: Focus Direct shares the exact same pending-handoff turn-header closed loop as `@` mention
    // (never auto-dismisses pending handoffs; Bot sees pending handoffs via fenced resource & can claim/decline).
    const backendSpec = this.backendFor(entry)
    const pendingTurnHandoffs = this.buildPendingTurnHandoffBriefs(groupId, chatId, peers)
    const pendingHandoffsNonce = pendingTurnHandoffs.length > 0 ? generateFenceNonce() : undefined
    const turnHeaderResource = buildGroupTurnHeaderResource(
      groupId,
      taskPulse,
      pendingTurnHandoffs,
      groupToolNamingForCommand(backendSpec.specBase.command),
      pendingHandoffsNonce,
      hasGroupMcp,
      backendSpec.protocol === 'codex' && hasGroupMcp,
    )
    const pendingHandoffsUntrustedResource = pendingHandoffsNonce === undefined
      ? undefined
      : buildPendingHandoffsUntrustedResource(groupId, pendingTurnHandoffs, pendingHandoffsNonce)
    const taskSlice = this.groupTasks.buildDeltaSlice(groupId, chatId)
    const boardPreviews = hasGroupMcp
      ? undefined
      : this.groupBoards.list(groupId, peers)
          .filter(b => b.bytes > 0)
          .map(b => ({ owner: b.authorName, preview: b.content.slice(0, 320) }))
    const deltaResource = buildGroupRoomDeltaResource({
      group,
      target: targetPeer,
      peers,
      deltaPosts,
      hasGroupMcp,
      taskSlice,
      ...(boardPreviews === undefined || boardPreviews.length === 0 ? {} : { boardPreviews }),
    })
    const rulesResource = this.maybeGroupRulesFallbackResource(group, entry, peers, hasGroupMcp, taskPulse)
    const contextResources = [
      ...(rulesResource === undefined ? [] : [rulesResource]),
      turnHeaderResource,
      ...(pendingHandoffsUntrustedResource === undefined ? [] : [pendingHandoffsUntrustedResource]),
      ...(deltaResource === undefined ? [] : [deltaResource]),
    ]

    const startedAt = Date.now()
    this.activeRoomPostSeqByChat.set(chatId, post.seq)
    this.turnActivitiesByChat.delete(chatId)
    this.turnProposedHandoffsByChat.delete(chatId)
    const wake = this.send(chatId, text, options.signal, {
      groupId,
      inReplyToSeq: post.seq,
      contextResources,
      deferQueueDrain: true,
      ...(options.onTurnStarted === undefined ? {} : { onTurnStarted: options.onTurnStarted }),
      ...(imageBlocks.length > 0 ? { imageBlocks } : {}),
      ...(fileBlocks.length > 0 ? { fileBlocks } : {}),
    })
      .then(result => {
        const activities = this.takeTurnActivities(chatId)
        this.activeRoomPostSeqByChat.delete(chatId)
        if (this.registry.getGroup(groupId) === undefined) return
        if (result.stopReason === 'completed') {
          this.groupCursors.set(groupId, chatId, readMaxSeq)
        }
        const turnEntries = this.turnLog.read(chatId)
        const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
        const turnSeq = lastTurn?.seq ?? 0
        const now = Date.now()
        this.appendGroupReplySafe(groupId, {
          kind: 'reply',
          at: now,
          inReplyToSeq: post.seq,
          chatId,
          ...(entry.botId === undefined ? {} : { botId: entry.botId }),
          authorName: targetPeer.name,
          cwd: entry.cwd,
          turnSeq,
          output: result.output,
          ...(result.finalText === undefined ? {} : { finalText: result.finalText }),
          stopReason: result.stopReason,
          durationMs: Math.max(0, now - startedAt),
          ...(result.stopReason === 'error' ? { error: result.failureKind ?? 'error' } : {}),
          ...(activities.length > 0 ? { activities } : {}),
          ...(result.changedFiles !== undefined && result.changedFiles.length > 0 ? { changedFiles: result.changedFiles } : {}),
          ...(result.toolCallCount !== undefined && result.toolCallCount > 0 ? { toolCallCount: result.toolCallCount } : {}),
          ...(result.usage === undefined ? {} : { usage: result.usage }),
          ...(result.compacted === true ? { compacted: true as const } : {}),
          ...(result.freshSession ? { freshSession: true as const } : {}),
        })
      })
      .catch((error: unknown) => {
        try { options.onWakeError?.(error) } catch { /* observer cannot break wake settlement */ }
        const activities = this.takeTurnActivities(chatId)
        this.activeRoomPostSeqByChat.delete(chatId)
        if (this.registry.getGroup(groupId) === undefined) return
        const turnEntries = this.turnLog.read(chatId)
        const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
        const turnSeq = lastTurn?.seq ?? 0
        const now = Date.now()
        const connErr = error instanceof AcpConnectionError
          ? error
          : (error instanceof Error && error.cause instanceof AcpConnectionError ? error.cause : undefined)
        const errorDetails = classifyStartErrorDetails(error, connErr?.stage)
        this.appendGroupReplySafe(groupId, {
          kind: 'reply',
          at: now,
          inReplyToSeq: post.seq,
          chatId,
          ...(entry.botId === undefined ? {} : { botId: entry.botId }),
          authorName: targetPeer.name,
          cwd: entry.cwd,
          turnSeq,
          output: '',
          stopReason: 'error',
          durationMs: Math.max(0, now - startedAt),
          error: errorDetails.reason === 'start-failed' ? 'turn-failed' : errorDetails.reason,
          errorDetails,
          ...(activities.length > 0 ? { activities } : {}),
        })
      })
      .finally(() => {
        this.flushDeferredQueueDrain(chatId)
      })

    return { post, wake }
  }

  /** Project internal queued item to public read-only summary (D168). */
  /** Add attachment paths of queued sends and unacknowledged drop notices matching `match` to GC keep sets (D173). */
  private addPendingAttachmentRefs(match: (item: QueuedSendSummary) => boolean, images: Set<string>, files: Set<string>): void {
    const add = (item: QueuedSendSummary) => {
      if (!match(item)) return
      for (const img of item.images ?? []) images.add(img.path)
      for (const f of item.files ?? []) files.add(f.path)
    }
    for (const queue of this.queuedSendsByChat.values()) for (const item of queue) add(item)
    for (const drop of this.queuedDropsByChat.values()) for (const item of drop.items) add(item)
  }

  private toPublicQueuedSend(item: QueuedSendSummary): QueuedSendSummary {
    return {
      id: item.id,
      chatId: item.chatId,
      targetName: item.targetName,
      ...(item.groupId === undefined ? {} : { groupId: item.groupId }),
      text: item.text,
      ...(item.images === undefined || item.images.length === 0 ? {} : { images: item.images }),
      ...(item.files === undefined || item.files.length === 0 ? {} : { files: item.files }),
      queuedAt: item.queuedAt,
      reason: item.reason,
      ...(item.viaFocus === true ? { viaFocus: true as const } : {}),
      ...(item.fromPostSeq === undefined ? {} : { fromPostSeq: item.fromPostSeq }),
      ...(item.fromHandoffId === undefined ? {} : { fromHandoffId: item.fromHandoffId }),
    }
  }

  /** Push one validated item onto a chat's in-memory deferred queue (D168 / 2.3.2). */
  private pushQueuedSendInternal(
    chatId: string,
    draft: {
      readonly targetName: string
      readonly groupId?: string
      readonly text: string
      readonly images?: readonly GroupPostImage[]
      readonly files?: readonly GroupPostFile[]
      readonly reason: QueuedSendReason
      readonly viaFocus?: true
      readonly replyToAskId?: string
      readonly routedToHost?: true
      readonly routedToLastReplier?: true
      readonly backendStatus?: BackendStatusSnapshot
      readonly fromPostSeq?: number
      readonly fromHandoffId?: string
      readonly handoffFromName?: string
      readonly handoffPolicyId?: string
      readonly handoffMaxAutoHops?: number
    },
  ): QueuedSendSummary {
    const queue = this.queuedSendsByChat.get(chatId) ?? []
    if (queue.length >= QUEUED_SEND_MAX_PER_CHAT) {
      throw new QueuedSendLimitError(chatId, QUEUED_SEND_MAX_PER_CHAT, draft.targetName)
    }
    const id = `q-${++this.queueSeq}-${Date.now()}`
    const item = {
      id,
      chatId,
      targetName: draft.targetName,
      ...(draft.groupId === undefined ? {} : { groupId: draft.groupId }),
      text: draft.text,
      ...(draft.images === undefined || draft.images.length === 0 ? {} : { images: [...draft.images] }),
      ...(draft.files === undefined || draft.files.length === 0 ? {} : { files: [...draft.files] }),
      queuedAt: Date.now(),
      reason: draft.reason,
      ...(draft.viaFocus === true ? { viaFocus: true as const } : {}),
      ...(draft.replyToAskId === undefined ? {} : { replyToAskId: draft.replyToAskId }),
      ...(draft.routedToHost === true ? { routedToHost: true as const } : {}),
      ...(draft.routedToLastReplier === true ? { routedToLastReplier: true as const } : {}),
      ...(draft.backendStatus === undefined ? {} : { backendStatus: draft.backendStatus }),
      ...(draft.fromPostSeq === undefined ? {} : { fromPostSeq: draft.fromPostSeq }),
      ...(draft.fromHandoffId === undefined ? {} : { fromHandoffId: draft.fromHandoffId }),
      ...(draft.handoffFromName === undefined ? {} : { handoffFromName: draft.handoffFromName }),
      ...(draft.handoffPolicyId === undefined ? {} : { handoffPolicyId: draft.handoffPolicyId }),
      ...(draft.handoffMaxAutoHops === undefined ? {} : { handoffMaxAutoHops: draft.handoffMaxAutoHops }),
    }
    queue.push(item)
    this.queuedSendsByChat.set(chatId, queue)
    // A newly queued item supersedes any stale circuit-breaker drop notice on the same chat.
    this.queuedDropsByChat.delete(chatId)
    return this.toPublicQueuedSend(item)
  }

  /** Return all explicit deferred queued sends currently buffered for `chatId` (D168). */
  queuedSendsFor(chatId: string): readonly QueuedSendSummary[] {
    const list = this.queuedSendsByChat.get(chatId)
    return list === undefined || list.length === 0 ? [] : list.map(item => this.toPublicQueuedSend(item))
  }

  /** Return all explicit deferred queued sends scoped to `groupId`, ordered by `queuedAt` (D168). */
  listGroupQueuedSends(groupId: string): readonly QueuedSendSummary[] {
    const out: QueuedSendSummary[] = []
    for (const list of this.queuedSendsByChat.values()) {
      for (const item of list) {
        if (item.groupId === groupId) out.push(this.toPublicQueuedSend(item))
      }
    }
    out.sort((a, b) => a.queuedAt - b.queuedAt)
    return out
  }

  /** Return all unacknowledged circuit-breaker drop notices scoped to `groupId` (D168). */
  listGroupQueuedDrops(groupId: string): readonly QueuedDropNotice[] {
    const out: QueuedDropNotice[] = []
    for (const drop of this.queuedDropsByChat.values()) {
      if (drop.groupId === groupId) out.push(drop)
    }
    out.sort((a, b) => a.at - b.at)
    return out
  }

  /** Enqueue one human panel send on an in-flight chat whose steer transport cannot accept it (Focus Direct / Standalone Direct, D168). */
  enqueueQueuedSend(
    chatId: string,
    rawText: string,
    options: {
      readonly groupId?: string
      readonly viaFocus?: true
      readonly images?: readonly GroupPostImage[]
      readonly files?: readonly GroupPostFile[]
      readonly reason?: QueuedSendReason
    } = {},
  ): QueuedSendSummary {
    return this.enqueueQueuedSendCore(chatId, rawText, options, { allowIdle: false })
  }

  private enqueueQueuedSendCore(
    chatId: string,
    rawText: string,
    options: {
      readonly groupId?: string
      readonly viaFocus?: true
      readonly images?: readonly GroupPostImage[]
      readonly files?: readonly GroupPostFile[]
      readonly reason?: QueuedSendReason
    },
    mode: { readonly allowIdle: boolean },
  ): QueuedSendSummary {
    this.assertLive()
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    if (!mode.allowIdle) {
      const live = this.live.get(chatId)
      if (live === undefined || !live.busy || live.closing !== undefined) {
        throw new Error(`acp-resume: chat ${chatId} has no turn in flight`)
      }
    }
    const text = rawText.trim()
    const hasImages = options.images !== undefined && options.images.length > 0
    const hasFiles = options.files !== undefined && options.files.length > 0
    if (text === '' && !hasImages && !hasFiles) {
      throw new Error('acp-resume: message must not be empty')
    }
    if (Array.from(text).length > GROUP_POST_MAX_CHARS) {
      throw new Error(`acp-resume: message exceeds maximum length of ${GROUP_POST_MAX_CHARS} characters`)
    }
    const group = options.groupId !== undefined ? this.registry.getGroup(options.groupId) : this.registry.groupOfChat(chatId)
    const targetName = this.displayNameForMember(entry)
    let validatedImages: readonly GroupPostImage[] | undefined
    let validatedFiles: readonly GroupPostFile[] | undefined
    if (hasImages) {
      if (!this.supportsImagesFor(entry)) {
        throw new GroupImageUnsupportedBackendError(chatId, this.backendName(entry), targetName)
      }
      validatedImages = group !== undefined
        ? this.loadGroupImageBlocks(group.id, options.images).images
        : this.prepareDirectImageSend(chatId, options.images!).images
    }
    if (hasFiles) {
      if (!this.supportsFilesFor(entry)) {
        throw new GroupFileUnsupportedBackendError(chatId, this.backendName(entry), targetName)
      }
      validatedFiles = group !== undefined
        ? this.loadGroupFileBlocks(group.id, options.files).files
        : this.prepareDirectFileSend(chatId, options.files!).files
    }
    const reason: QueuedSendReason = options.reason ?? ((hasImages || hasFiles) ? 'attachment-steer-unsupported' : 'steer-unsupported')
    return this.pushQueuedSendInternal(chatId, {
      targetName,
      ...(group === undefined ? {} : { groupId: group.id }),
      text,
      ...(validatedImages === undefined || validatedImages.length === 0 ? {} : { images: validatedImages }),
      ...(validatedFiles === undefined || validatedFiles.length === 0 ? {} : { files: validatedFiles }),
      reason,
      ...(options.viaFocus === true ? { viaFocus: true as const } : {}),
    })
  }

  /** Cancel and remove one queued item by id; returns its payload so UI `[编辑]` can restore draft & attachments (D168 / 2.3.2). */
  cancelQueuedSend(chatId: string, queueId: string): QueuedSendSummary | undefined {
    const queue = this.queuedSendsByChat.get(chatId)
    if (queue === undefined || queue.length === 0) return undefined
    const idx = queue.findIndex(item => item.id === queueId)
    if (idx < 0) return undefined
    const [removed] = queue.splice(idx, 1)
    if (queue.length === 0) this.queuedSendsByChat.delete(chatId)
    if (removed === undefined) return undefined
    this.markQueuedPostCopies([removed], 'cancelled')
    if (removed.fromHandoffId !== undefined && removed.groupId !== undefined) {
      const cancelNow = Date.now()
      this.appendGroupHandoffSafe(removed.groupId, {
        kind: 'handoff',
        at: cancelNow,
        handoffId: removed.fromHandoffId,
        state: 'cancelled',
        resolvedBy: 'user',
        reason: 'user-cancelled',
      })
      const cancelSummary = removed.handoffFromName !== undefined && removed.handoffFromName !== ''
        ? `已取消 ${removed.handoffFromName} → ${removed.targetName} 的交接`
        : `已取消交给 ${removed.targetName} 的交接`
      try {
        this.groupLog.append(removed.groupId, {
          kind: 'system',
          at: cancelNow,
          event: 'handoff-cancelled',
          chatId,
          authorName: removed.targetName,
          handoffId: removed.fromHandoffId,
          summary: cancelSummary,
        })
      } catch (logErr: unknown) {
        this.opts.onWarn?.(`acp-resume: failed to write cancelled handoff trace for ${removed.groupId}: ${logErr instanceof Error ? logErr.message : String(logErr)}`)
      }
    }
    return this.toPublicQueuedSend(removed)
  }

  /** Revert or cancel any queued policy-approved handoff items dropped by circuit-breaker / removal (2.3.2 / D183). */
  private settleDroppedQueuedHandoffs(items: readonly QueuedSendSummary[], reason: QueuedDropReason): void {
    const now = Date.now()
    for (const item of items) {
      if (item.fromHandoffId === undefined || item.groupId === undefined) continue
      if (reason === 'group-deleted') continue
      if (reason === 'member-removed') {
        this.appendGroupHandoffSafe(item.groupId, {
          kind: 'handoff',
          at: now,
          handoffId: item.fromHandoffId,
          state: 'cancelled',
          reason: 'target-removed',
        })
      } else {
        this.appendGroupHandoffSafe(item.groupId, {
          kind: 'handoff',
          at: now,
          handoffId: item.fromHandoffId,
          state: 'pending',
          approvalMode: 'manual',
          autoReason: reason === 'turn-aborted' ? 'target-stopped' : 'target-errored',
        })
      }
    }
  }

  /** Record how queued copies of already-written posts ended (D173); items queued without a post are skipped. */
  private markQueuedPostCopies(items: readonly QueuedSendSummary[], state: 'cancelled' | 'dropped', reason?: QueuedDropReason): void {
    for (const item of items) {
      if (item.fromPostSeq === undefined || item.groupId === undefined) continue
      this.setPostSteerState(item.groupId, item.fromPostSeq, item.chatId, state, { queueId: item.id, ...(reason === undefined ? {} : { reason }) })
    }
  }

  /** Clear an acknowledged circuit-breaker drop notice once the client has restored the draft (D168). */
  acknowledgeQueuedDrop(chatId: string, dropId: string): boolean {
    const existing = this.queuedDropsByChat.get(chatId)
    if (existing === undefined || existing.id !== dropId) return false
    this.queuedDropsByChat.delete(chatId)
    return true
  }

  /** Circuit-break and clear all queued sends for `chatId`, recording one drop notice for client draft recovery (D168 / 2.3.2). */
  private dropQueuedSends(chatId: string, reason: QueuedDropReason): void {
    const queue = this.queuedSendsByChat.get(chatId)
    if (queue === undefined || queue.length === 0) return
    this.queuedSendsByChat.delete(chatId)
    const items = queue.map(item => this.toPublicQueuedSend(item))
    this.markQueuedPostCopies(items, 'dropped', reason)
    this.settleDroppedQueuedHandoffs(items, reason)
    const userItems = items.filter(item => item.reason !== 'handoff-target-busy')
    if (userItems.length === 0) return
    const first = userItems[0]!
    const entry = this.registry.get(chatId)
    const targetName = first.targetName || (entry !== undefined ? this.displayNameForMember(entry) : chatId)
    this.queuedDropsByChat.set(chatId, {
      id: `qdrop-${++this.queueSeq}-${Date.now()}`,
      chatId,
      targetName,
      ...(first.groupId === undefined ? {} : { groupId: first.groupId }),
      reason,
      at: Date.now(),
      items: userItems,
    })
  }

  /** Drop queued sends belonging to `groupId` (optionally restricted to `onlyChatId`) on removal/deletion (D168 / 2.3.2). */
  private dropQueuedSendsForGroup(groupId: string, reason: QueuedDropReason, onlyChatId?: string): void {
    for (const [chatId, queue] of [...this.queuedSendsByChat.entries()]) {
      if (onlyChatId !== undefined && chatId !== onlyChatId) continue
      const dropped = queue.filter(item => item.groupId === groupId)
      if (dropped.length === 0) continue
      const remaining = queue.filter(item => item.groupId !== groupId)
      if (remaining.length === 0) this.queuedSendsByChat.delete(chatId)
      else this.queuedSendsByChat.set(chatId, remaining)
      const items = dropped.map(item => this.toPublicQueuedSend(item))
      this.markQueuedPostCopies(items, 'dropped', reason)
      this.settleDroppedQueuedHandoffs(items, reason)
      const userItems = items.filter(item => item.reason !== 'handoff-target-busy')
      if (userItems.length === 0) continue
      const first = userItems[0]!
      this.queuedDropsByChat.set(chatId, {
        id: `qdrop-${++this.queueSeq}-${Date.now()}`,
        chatId,
        targetName: first.targetName,
        groupId,
        reason,
        at: Date.now(),
        items: userItems,
      })
    }
  }

  /** D183 M2: Flush any deferred post-turn queue drain AFTER group reply persistence & handoff policy evaluation. */
  private flushDeferredQueueDrain(chatId: string): void {
    const thunk = this.deferredPostTurnDrainByChat.get(chatId)
    if (thunk === undefined) return
    this.deferredPostTurnDrainByChat.delete(chatId)
    if (this.disposed) return
    queueMicrotask(thunk)
  }

  /** D168: Complete pending `dirtyMcpChats` process rotation BEFORE dispatching the next queued send. */
  private async rotateDirtyMcpThenDrainQueue(chatId: string): Promise<void> {
    try {
      await this.close(chatId)
    } catch (error: unknown) {
      this.report(error)
    }
    if (this.disposed) return
    await this.drainNextQueuedSend(chatId)
  }

  /**
   * Pop and dispatch the head queued send for `chatId` after a normal (`completed`) turn settles (D168 / D183 M1).
   * Writes the actual group post / direct `user-post` at dispatch time (`Date.now()`) and runs one turn;
   * subsequent queued items drain sequentially when that turn settles normally. If a queued policy handoff
   * fails at delivery (e.g. high-risk or backend-unavailable), it rolls back to `pending` and the loop
   * immediately continues to the next queued item instead of stalling the queue.
   */
  private async drainNextQueuedSend(chatId: string): Promise<void> {
    if (this.disposed || this.drainingQueueChats.has(chatId)) return
    this.drainingQueueChats.add(chatId)
    let startedTurn = false
    try {
      while (!this.disposed) {
        if (this.live.get(chatId)?.busy === true || this.sendClaims.has(chatId) || this.starting.has(chatId)) {
          startedTurn = true
          return
        }
        const queue = this.queuedSendsByChat.get(chatId)
        if (queue === undefined || queue.length === 0) break
        const entry = this.registry.get(chatId)
        if (entry === undefined) {
          this.dropQueuedSends(chatId, 'member-removed')
          break
        }
        const peek = queue[0]!
        if (peek.groupId !== undefined) {
          const group = this.registry.getGroup(peek.groupId)
          if (group === undefined) {
            this.dropQueuedSendsForGroup(peek.groupId, 'group-deleted', chatId)
            continue
          }
          if (!group.members.some(m => m.chatId === chatId)) {
            this.dropQueuedSendsForGroup(peek.groupId, 'member-removed', chatId)
            continue
          }
        }
        const next = queue.shift()!
        if (queue.length === 0) this.queuedSendsByChat.delete(chatId)
        if (next.fromHandoffId !== undefined && next.groupId !== undefined) {
          try {
            const approved = this.approveGroupHandoff({
              groupId: next.groupId,
              targetChatId: chatId,
              handoffId: next.fromHandoffId,
              approvedBy: 'policy',
              ...(next.handoffPolicyId === undefined ? {} : { policyId: next.handoffPolicyId }),
              ...(next.handoffMaxAutoHops === undefined ? {} : { maxAutoHops: next.handoffMaxAutoHops }),
              fromQueuedHandoff: true,
            })
            if (!approved.alreadyApproved && approved.wake !== undefined) {
              startedTurn = true
              return
            }
            // Already handled / no wake launched -> continue draining subsequent queued items!
            continue
          } catch (error: unknown) {
            const failNow = Date.now()
            const autoReason = error instanceof GroupHandoffError && error.reason === 'backend-unavailable'
              ? 'backend-unavailable' as const
              : undefined
            this.appendGroupHandoffSafe(next.groupId, {
              kind: 'handoff',
              at: failNow,
              handoffId: next.fromHandoffId,
              state: 'pending',
              approvalMode: 'manual',
              ...(autoReason === undefined ? {} : { autoReason }),
            })
            const reasonText = error instanceof Error
              ? error.message.replace(/^acp-resume:\s*/i, '')
              : '自动交接失败，已退回待你拍板'
            const routeAuthor = next.handoffFromName !== undefined && next.handoffFromName !== ''
              ? `${next.handoffFromName} → ${next.targetName}`
              : next.targetName
            this.recordAutoHandoffFailureNotice(next.groupId, {
              id: `auto-fail:${next.fromHandoffId}:${failNow}`,
              kind: 'auto-handoff-failed',
              at: failNow,
              chatId,
              authorName: routeAuthor,
              summary: reasonText,
              handoffId: next.fromHandoffId,
              ...(next.handoffPolicyId === undefined ? {} : { policyId: next.handoffPolicyId }),
            })
            // D183 M1: Delivery failed without starting a turn -> immediately continue to the next queued item!
            continue
          }
        }
        try {
          if (next.groupId !== undefined) {
            this.postToGroupMember(next.groupId, chatId, next.text, {
              ...(next.viaFocus === true ? { direct: true as const } : {}),
              ...(next.routedToHost === true ? { routedToHost: true as const } : {}),
              ...(next.routedToLastReplier === true ? { routedToLastReplier: true as const } : {}),
              ...(next.replyToAskId === undefined ? {} : { onlyResolveAskId: next.replyToAskId }),
              ...(next.images === undefined || next.images.length === 0 ? {} : { images: next.images }),
              ...(next.files === undefined || next.files.length === 0 ? {} : { files: next.files }),
              dispatchedFromQueueId: next.id,
              ...(next.fromPostSeq === undefined ? {} : { reusePostSeq: next.fromPostSeq }),
            })
            if (next.fromPostSeq !== undefined) {
              this.setPostSteerState(next.groupId, next.fromPostSeq, chatId, 'dispatched', { queueId: next.id })
            }
            startedTurn = true
            return
          }
          // Standalone direct chat dispatch: persist `user-post` at actual dispatch time (`Date.now()`) and start turn.
          const preparedImages = next.images !== undefined && next.images.length > 0
            ? this.prepareDirectImageSend(chatId, next.images)
            : undefined
          const preparedFiles = next.files !== undefined && next.files.length > 0
            ? this.prepareDirectFileSend(chatId, next.files)
            : undefined
          const userPostSeq = this.recordDirectUserPost(
            chatId,
            next.text,
            preparedImages?.images,
            preparedFiles?.files,
            next.id,
          )
          void this.send(chatId, next.text, undefined, {
            ...(userPostSeq === undefined ? {} : { userPostSeq }),
            ...(preparedImages !== undefined && preparedImages.blocks.length > 0 ? { imageBlocks: preparedImages.blocks } : {}),
            ...(preparedImages !== undefined && preparedImages.images.length > 0 ? { images: preparedImages.images } : {}),
            ...(preparedFiles !== undefined && preparedFiles.blocks.length > 0 ? { fileBlocks: preparedFiles.blocks } : {}),
            ...(preparedFiles !== undefined && preparedFiles.files.length > 0 ? { files: preparedFiles.files } : {}),
          }).catch((error: unknown) => {
            if (!this.disposed && (this.queuedSendsByChat.get(chatId)?.length ?? 0) > 0) {
              this.dropQueuedSends(chatId, 'turn-error')
            }
            this.report(error)
          })
          startedTurn = true
          return
        } catch (error: unknown) {
          // Dispatch failed synchronously (e.g. missing attachment file or unsendable state): restore item + remaining as drop notice.
          const remaining = this.queuedSendsByChat.get(chatId) ?? []
          this.queuedSendsByChat.set(chatId, [next, ...remaining])
          this.dropQueuedSends(chatId, 'turn-error')
          this.report(error)
          break
        }
      }
    } finally {
      this.drainingQueueChats.delete(chatId)
      if (!startedTurn && !this.disposed) {
        const live = this.live.get(chatId)
        if (live !== undefined && !live.busy && live.closing === undefined) {
          this.armIdle(live)
          this.armGroupIdleTimersIfQuiet(chatId)
        }
      }
    }
  }

  /**
   * Diagnose whether `chatId` can start a new turn right now, strictly separating
   * transient `'busy'` (in-flight / starting / changing settings) from `'backend-unavailable'`
   * (command changed, executable missing, login required, probe failed) so the UI NEVER
   * misreports a broken backend as "正在运行" (D116 #14 / Scenario 9a).
   */
  private diagnoseMemberSendability(
    chatId: string,
    backendStatus?: BackendStatusSnapshot,
  ): { readonly ok: true } | { readonly ok: false; readonly kind: 'busy' } | { readonly ok: false; readonly kind: 'backend-unavailable'; readonly detail: string } {
    const entry = this.registry.get(chatId)
    if (entry === undefined) return { ok: false, kind: 'backend-unavailable', detail: 'unknown-chat' }
    const existing = this.live.get(chatId)
    if (existing?.busy === true || this.starting.has(chatId) || this.sendClaims.has(chatId) || existing?.changing === true) {
      return { ok: false, kind: 'busy' }
    }
    if (entry.remoteSessionId !== '') {
      try {
        this.assertSameAgent(entry)
      } catch {
        return { ok: false, kind: 'backend-unavailable', detail: 'command-changed' }
      }
    }
    const memberBackend = this.backends.get(this.backendName(entry))
    if (memberBackend !== undefined) {
      const issue = this.variantMinVersionIssue(memberBackend, this.resolveVariantFor(memberBackend, entry.botId), backendStatus)
      if (issue !== undefined) {
        return {
          ok: false,
          kind: 'backend-unavailable',
          detail: `${issue.variantLabel}需 ${issue.backendLabel} ≥ ${issue.minVersion}（当前 ${issue.currentVersion}）`,
        }
      }
    }
    if (backendStatus !== undefined) {
      const bName = this.backendName(entry)
      const st = backendStatus.backends.find(b => b.id === bName)
      if (st !== undefined) {
        if (st.readiness === 'needs-login' || st.reason === 'login-required') {
          return { ok: false, kind: 'backend-unavailable', detail: 'auth-required' }
        }
        if (st.reason === 'missing-executable') {
          return { ok: false, kind: 'backend-unavailable', detail: 'not-installed' }
        }
        const botExplicitModel = entry.botId !== undefined ? this.registry.getBot(entry.botId)?.model?.trim() : undefined
        const hasExplicitModel = botExplicitModel !== undefined && botExplicitModel !== ''
        if (st.readiness === 'unavailable' || (st.readiness === 'needs-configuration' && !(st.reason === 'model-required' && hasExplicitModel))) {
          return { ok: false, kind: 'backend-unavailable', detail: st.reason ?? 'backend-unready' }
        }
      }
    }
    return { ok: true }
  }

  /**
   * Authoritative host reconciliation of Group Room handoffs (D116):
   * 1. One-time zero-zombie legacy migration for pre-1.9.10 replies without `kind: 'handoff'` records
   *    (writes terminal states whenever target was later `@`-addressed, replied, removed, task done, or >=30m old).
   * 2. Lazy 30-minute expiration (`pending` -> `expired`) and membership check (`pending` -> `target-unavailable`).
   * 3. Projects the event-sourced handoff list keyed strictly by `handoffId` and `chatId`.
   */
  reconcileGroupHandoffs(groupId: string, now = Date.now()): readonly ProjectedGroupHandoff[] {
    const group = this.registry.getGroup(groupId)
    if (group === undefined) return []
    const peers = this.buildGroupPeers(group)
    const currentMembersByChatId = new Map(peers.map(p => [p.chatId, { name: p.name }]))
    let entries = this.groupLog.read(groupId)
    let mutated = false

    // 1. One-time zero-zombie legacy migration for pre-1.9.10 room logs & tasks (D116 R1-b + B1: gated by persisted `handoff-migrated` watermark).
    // Once a group has a `handoff-migrated` watermark, native 1.9.10+ replies/tasks are NEVER re-scanned or backfilled across restarts.
    const alreadyWatermarked = entries.some(e => e.kind === 'handoff-migrated')
    if (alreadyWatermarked) {
      this.handoffsMigratedGroups.add(groupId)
    } else if (!this.handoffsMigratedGroups.has(groupId)) {
      const taskSnap = this.groupTasks.snapshot(groupId)
      if (entries.length > 0 || taskSnap.active.length > 0) {
        this.handoffsMigratedGroups.add(groupId)
        let firstHandoffSeq: number | undefined
        const recordedByReplyAndTarget = new Set<string>()
        const recordedByTaskAndTarget = new Set<string>()
        const recordedIds = new Set<string>()
        const approvedPostByReplyAndTarget = new Map<string, GroupSystemNotice | GroupUserPost>()
        const approvedPostByTaskAndTarget = new Map<string, GroupSystemNotice | GroupUserPost>()
        const replyByPostAndChat = new Map<string, GroupReplyPost>()
        for (const item of entries) {
          if (item.kind === 'handoff') {
            if (firstHandoffSeq === undefined || item.seq < firstHandoffSeq) {
              firstHandoffSeq = item.seq
            }
            recordedIds.add(item.handoffId)
            if (item.sourceReplySeq !== undefined && item.targetChatId !== undefined) {
              recordedByReplyAndTarget.add(`${item.sourceReplySeq}:${item.targetChatId}`)
            }
            if (item.taskId !== undefined && item.targetChatId !== undefined) {
              recordedByTaskAndTarget.add(`${item.taskId}:${item.targetChatId}`)
            }
          } else if (
            ((item.kind === 'system' && item.event === 'handoff-approved') || item.kind === 'post')
            && item.handoff !== undefined
          ) {
            if (item.handoff.sourceReplySeq !== undefined) {
              approvedPostByReplyAndTarget.set(`${item.handoff.sourceReplySeq}:${item.handoff.targetChatId}`, item)
            }
            if (item.handoff.taskId !== undefined) {
              approvedPostByTaskAndTarget.set(`${item.handoff.taskId}:${item.handoff.targetChatId}`, item)
            }
          } else if (item.kind === 'reply' && item.inReplyToSeq > 0) {
            replyByPostAndChat.set(`${item.inReplyToSeq}:${item.chatId}`, item)
          }
        }
        // Only migrate replies strictly BEFORE the first native `handoff` event (if any), or up to current tail seq.
        const watermarkSeq = firstHandoffSeq !== undefined
          ? Math.max(0, firstHandoffSeq - 1)
          : (entries.length > 0 ? entries[entries.length - 1]!.seq : 0)
        const doneByPostSeq = new Map<number, { readonly resolver: string; readonly reason: 'task-done' | 'task-deleted' }>()
        const doneByTaskId = new Map<string, { readonly resolver: string; readonly reason: 'task-done' | 'task-deleted' }>()
        for (const task of [...taskSnap.active, ...taskSnap.deleted]) {
          if (task.status === 'done' || task.deletedAt !== undefined) {
            const info = {
              resolver: task.deletedBy?.name ?? task.updatedBy.name,
              reason: (task.deletedAt !== undefined ? 'task-deleted' : 'task-done') as 'task-done' | 'task-deleted',
            }
            doneByTaskId.set(task.id, info)
            if (task.sourcePostSeq !== undefined && task.sourcePostSeq > 0) {
              doneByPostSeq.set(task.sourcePostSeq, info)
            }
          }
        }
        const candidates = peers.map(p => ({ chatId: p.chatId, name: p.name }))
        for (let i = 0; i < entries.length; i += 1) {
          const item = entries[i]!
          if (item.seq > watermarkSeq) continue
          if (item.kind !== 'reply' || item.stopReason !== 'completed') continue
          const proposals = extractReplyHandoffProposals(item.output, item.chatId, candidates)
          for (const prop of proposals) {
            const key = `${item.seq}:${prop.targetChatId}`
            const legacyId = `ho-legacy-r${item.seq}-${prop.targetChatId}`
            if (recordedByReplyAndTarget.has(key) || recordedIds.has(legacyId)) continue
            const priorPost = approvedPostByReplyAndTarget.get(key)
            const laterTargetActivity = entries.slice(i + 1).some(later =>
              later.at <= item.at + GROUP_HANDOFF_TTL_MS && (
                (later.kind === 'post' && later.handoff === undefined && later.mentions.includes(prop.targetChatId))
                || (later.kind === 'reply' && later.chatId === prop.targetChatId && later.handoff === undefined)
              ),
            )
            const laterAuthorReply = entries.slice(i + 1).some(later =>
              later.at <= item.at + GROUP_HANDOFF_TTL_MS
              && later.kind === 'reply'
              && later.chatId === item.chatId
              && later.stopReason === 'completed',
            )
            const doneInfoFromPost = item.inReplyToSeq > 0 ? doneByPostSeq.get(item.inReplyToSeq) : undefined
            const doneActivity = item.activities?.find(a => a.taskId !== undefined && doneByTaskId.has(a.taskId))
            const doneInfoFromActivity = doneActivity?.taskId !== undefined ? doneByTaskId.get(doneActivity.taskId) : undefined
            const doneInfo = doneInfoFromActivity ?? doneInfoFromPost
            const linkedDoneTask = doneInfo !== undefined

            if (priorPost !== undefined) {
              const outcomeReply = replyByPostAndChat.get(`${priorPost.seq}:${prop.targetChatId}`)
              const outcome = outcomeReply === undefined
                ? 'pending'
                : outcomeReply.stopReason === 'completed'
                  ? 'completed'
                  : 'failed'
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: priorPost.at,
                handoffId: legacyId,
                state: 'approved',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                approvedPostSeq: priorPost.seq,
                outcome,
                ...(outcomeReply === undefined ? {} : { outcomeReplySeq: outcomeReply.seq }),
                reason: 'legacy-migration',
              })
              mutated = true
            } else if (!currentMembersByChatId.has(prop.targetChatId)) {
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: now,
                handoffId: legacyId,
                state: 'target-unavailable',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: 'target-removed',
              })
              mutated = true
            } else if (laterTargetActivity) {
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: now,
                handoffId: legacyId,
                state: 'handled-directly',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: 'legacy-migration',
              })
              mutated = true
            } else if (linkedDoneTask) {
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: now,
                handoffId: legacyId,
                state: 'superseded',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: doneInfo.reason,
                resolvedByName: doneInfo.resolver,
              })
              mutated = true
            } else if (laterAuthorReply) {
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: now,
                handoffId: legacyId,
                state: 'superseded',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: 'author-completed',
                resolvedByName: item.authorName,
              })
              mutated = true
            } else if (now - item.at >= GROUP_HANDOFF_TTL_MS) {
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: now,
                handoffId: legacyId,
                state: 'expired',
                sourceReplySeq: item.seq,
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: 'timeout-30m',
              })
              mutated = true
            } else {
              // Fresh (<30m) unaddressed proposal -> preserve as actionable pending with original timestamp and same-turn linked task.
              const linkedTask = taskSnap.active.find(t =>
                item.inReplyToSeq > 0
                && t.sourcePostSeq === item.inReplyToSeq
                && (t.status === 'todo' || t.status === 'blocked')
                && (t.assigneeChatId === prop.targetChatId || t.blockedOn === prop.targetChatId || t.blockedOn === prop.targetName),
              )
              if (linkedTask !== undefined) {
                recordedByTaskAndTarget.add(`${linkedTask.id}:${prop.targetChatId}`)
              }
              this.appendGroupHandoffSafe(groupId, {
                kind: 'handoff',
                at: item.at,
                handoffId: legacyId,
                state: 'pending',
                sourceReplySeq: item.seq,
                ...(linkedTask === undefined ? {} : { taskId: linkedTask.id }),
                fromChatId: item.chatId,
                fromName: item.authorName,
                targetChatId: prop.targetChatId,
                targetName: prop.targetName,
                intent: prop.intent,
                ...(prop.riskFlag ? { riskFlag: true as const } : {}),
                reason: 'legacy-migration',
              })
              mutated = true
            }
          }
        }
        // D116 B1 #3 + D119 Phase 3.5: Migrate pre-1.9.10 active `blocked` tasks (excluding prerequisite-waiting
        // tasks and `todo` scheduling assignments) using the shared target rule and 30-minute zero-zombie TTL.
        const allLegacyTasks = [...taskSnap.active, ...taskSnap.deleted]
        for (const task of taskSnap.active) {
          if (task.status !== 'blocked') continue
          if (isTaskBlockedOnPrerequisite(task, allLegacyTasks)) continue
          const actorChatId = task.updatedBy.chatId ?? task.createdBy.chatId
          const targetPeer = resolveTaskHandoffTarget(task, actorChatId, peers)
          if (targetPeer === undefined) continue
          const taskKey = `${task.id}:${targetPeer.chatId}`
          const legacyTaskId = `ho-legacy-t${task.id}-${targetPeer.chatId}`
          if (recordedByTaskAndTarget.has(taskKey) || recordedIds.has(legacyTaskId)) continue
          const priorTaskPost = approvedPostByTaskAndTarget.get(taskKey)
          const intent = (task.blockedReason !== undefined && task.blockedReason.trim() !== '')
            ? task.blockedReason.trim()
            : task.title
          const fromChatId = actorChatId ?? ''
          const fromName = task.updatedBy.name || task.createdBy.name
          if (priorTaskPost !== undefined) {
            const outcomeReply = replyByPostAndChat.get(`${priorTaskPost.seq}:${targetPeer.chatId}`)
            const outcome = outcomeReply === undefined
              ? 'pending'
              : outcomeReply.stopReason === 'completed'
                ? 'completed'
                : 'failed'
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: priorTaskPost.at,
              handoffId: legacyTaskId,
              state: 'approved',
              taskId: task.id,
              fromChatId,
              fromName,
              targetChatId: targetPeer.chatId,
              targetName: targetPeer.name,
              intent,
              approvedPostSeq: priorTaskPost.seq,
              outcome,
              ...(outcomeReply === undefined ? {} : { outcomeReplySeq: outcomeReply.seq }),
              reason: 'legacy-migration',
            })
            mutated = true
          } else if (!currentMembersByChatId.has(targetPeer.chatId)) {
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: now,
              handoffId: legacyTaskId,
              state: 'target-unavailable',
              taskId: task.id,
              fromChatId,
              fromName,
              targetChatId: targetPeer.chatId,
              targetName: targetPeer.name,
              intent,
              reason: 'target-removed',
            })
            mutated = true
          } else if (now - task.updatedAt >= GROUP_HANDOFF_TTL_MS) {
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: now,
              handoffId: legacyTaskId,
              state: 'expired',
              taskId: task.id,
              fromChatId,
              fromName,
              targetChatId: targetPeer.chatId,
              targetName: targetPeer.name,
              intent,
              reason: 'timeout-30m',
            })
            mutated = true
          } else {
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: task.updatedAt,
              handoffId: legacyTaskId,
              state: 'pending',
              taskId: task.id,
              fromChatId,
              fromName,
              targetChatId: targetPeer.chatId,
              targetName: targetPeer.name,
              intent,
              reason: 'legacy-migration',
            })
            mutated = true
          }
          recordedByTaskAndTarget.add(taskKey)
        }
        // Persist one-time migration watermark so 1.9.10+ replies & tasks are NEVER backfilled on restart.
        try {
          this.groupLog.append(groupId, { kind: 'handoff-migrated', at: now, watermarkSeq })
          mutated = true
        } catch (error: unknown) {
          this.opts.onWarn?.(`acp-resume: failed to write handoff migration watermark for ${groupId}: ${error instanceof Error ? error.message : String(error)}`)
        }
        if (mutated) entries = this.groupLog.read(groupId)
      }
    }

    // 2. Lazy 30-minute expiration + target-removed reconciliation for active pending handoffs.
    const projected = projectGroupHandoffs(entries, { currentMembersByChatId })
    let lazyMutated = false
    for (const h of projected) {
      if (h.state !== 'pending') continue
      if (!currentMembersByChatId.has(h.targetChatId)) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'target-unavailable',
          reason: 'target-removed',
        })
        lazyMutated = true
      } else if (now - (h.pendingSince ?? h.createdAt) >= GROUP_HANDOFF_TTL_MS) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'expired',
          reason: 'timeout-30m',
        })
        lazyMutated = true
      }
    }
    return lazyMutated
      ? projectGroupHandoffs(this.groupLog.read(groupId), { currentMembersByChatId })
      : projected
  }

  /**
   * Build sanitized pending-handoff briefs strictly for `targetChatId` to inject into its
   * `dsh://group/<id>/turn-header` resource when the user `@`s it (D120; never broadcast to other bots).
   */
  private buildPendingTurnHandoffBriefs(
    groupId: string,
    targetChatId: string,
    peers: readonly GroupPeerSnapshot[],
  ): readonly PendingTurnHandoffBrief[] {
    const pending = this.reconcileGroupHandoffs(groupId)
      .filter(h => h.state === 'pending' && h.targetChatId === targetChatId)
    if (pending.length === 0) return []
    const taskSnap = this.groupTasks.snapshot(groupId)
    const tasksById = new Map(taskSnap.active.map(t => [t.id, t]))
    const boardCurrentCache = new Map<string, string | undefined>()
    const readBoardCurrent = (fromChatId: string, fromName: string): string | undefined => {
      if (fromChatId === '') return undefined
      if (boardCurrentCache.has(fromChatId)) return boardCurrentCache.get(fromChatId)
      const board = this.groupBoards.read(groupId, fromChatId, fromName, this.registry.get(fromChatId)?.botId)
      const current = board.entries.find(e => e.kind === 'current' && e.text.trim() !== '')?.text.trim()
      boardCurrentCache.set(fromChatId, current)
      return current
    }
    return pending.map(h => {
      const linkedTask = h.taskId !== undefined ? tasksById.get(h.taskId) : undefined
      const summary = h.summary !== undefined && h.summary.trim() !== ''
        ? h.summary.trim()
        : linkedTask !== undefined ? linkedTask.title : h.intent
      const fromName = this.trustedNameForMember(h.fromChatId)
      const boardCurrent = readBoardCurrent(h.fromChatId, fromName)
      return {
        handoffId: h.handoffId,
        fromName,
        ...(h.taskId === undefined ? {} : { taskId: h.taskId }),
        summary,
        ...(h.context === undefined || h.context.trim() === '' ? {} : { context: h.context.trim() }),
        ...(h.deliverable === undefined || h.deliverable.trim() === '' ? {} : { deliverable: h.deliverable.trim() }),
        ...(boardCurrent === undefined ? {} : { boardCurrent }),
      }
    })
  }

  /**
   * Persist an authoritative `ignored` transition for a `pending`, `bot-declined`, or `expired` handoff
   * (permanent, no undo; survives refresh & restart, D116 #18 + D120).
   */
  ignoreGroupHandoff(groupId: string, handoffId: string): ProjectedGroupHandoff {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new GroupHandoffError('invalid-group', `unknown group ${groupId}`)
    }
    const trimmed = handoffId.trim()
    const handoffs = this.reconcileGroupHandoffs(groupId)
    const found = handoffs.find(h => h.handoffId === trimmed)
    if (found === undefined) {
      throw new GroupHandoffError('source-not-found', `handoff ${trimmed} not found in group ${groupId}`)
    }
    if (found.state !== 'pending' && found.state !== 'bot-declined' && found.state !== 'expired') return found
    this.appendGroupHandoffSafe(groupId, {
      kind: 'handoff',
      at: Date.now(),
      handoffId: found.handoffId,
      state: 'ignored',
      resolvedBy: 'user',
      reason: 'user-ignored',
    })
    return this.reconcileGroupHandoffs(groupId).find(h => h.handoffId === found.handoffId)
      ?? { ...found, state: 'ignored', resolvedBy: 'user', reason: 'user-ignored' }
  }

  /**
   * Human-initiated Kanban task wake or reassignment (D149 Scheme A):
   * - Completely decoupled from `pending` handoff proposals: works on plain `todo`, `blocked` after
   *   ignoring/expiring a handoff, or self-blocked tasks without fabricating or mutating any `ignored`
   *   handoff audit record.
   * - Strictly human-driven (D116): only called from an explicit user click on a Kanban card; transfers
   *   ownership (`blocked -> doing`), supersedes any active `pending` handoff on that task if reassigned,
   *   and dispatches one explicit user `@target` post via `postToGroupRoom`.
   */
  wakeGroupTaskMember(input: WakeGroupTaskMemberInput): WakeGroupTaskMemberResult {
    this.assertLive()
    const groupId = input.groupId.trim()
    const normTaskId = input.taskId.trim().toUpperCase()
    const targetChatId = input.targetChatId.trim()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new GroupHandoffError('invalid-group', `unknown group ${groupId}`)
    }
    if (!group.members.some(m => m.chatId === targetChatId)) {
      throw new GroupHandoffError('invalid-target', `chat ${targetChatId} is not a member of group ${groupId}`)
    }
    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === targetChatId)
    if (targetPeer === undefined) {
      throw new GroupHandoffError('invalid-target', `unknown member ${targetChatId}`)
    }

    const taskSnap = this.groupTasks.snapshot(groupId)
    const sourceTask = taskSnap.active.find(t => t.id === normTaskId)
    if (sourceTask === undefined) {
      throw new GroupHandoffError('source-not-found', `task ${normTaskId} not found in group ${groupId}`)
    }
    if (sourceTask.status !== 'todo' && sourceTask.status !== 'blocked') {
      throw new GroupHandoffError('task-not-actionable', `task ${sourceTask.id} is ${sourceTask.status} and cannot be woken`, targetPeer.name)
    }
    const allTasks = [...taskSnap.active, ...taskSnap.deleted]
    if (isTaskBlockedOnPrerequisite(sourceTask, allTasks)) {
      throw new GroupHandoffError('task-not-actionable', `task ${sourceTask.id} is waiting on prerequisite ${sourceTask.blockedOn ?? ''}`, targetPeer.name)
    }
    const isReassignTarget = sourceTask.assigneeChatId !== undefined && sourceTask.assigneeChatId !== targetPeer.chatId
    if (!isReassignTarget) {
      const activeHandoffs = this.reconcileGroupHandoffs(groupId)
      if (activeHandoffs.some(h => h.state === 'pending' && h.taskId === sourceTask.id)) {
        throw new GroupHandoffError('task-not-actionable', `task ${sourceTask.id} has a pending handoff proposal; approve or ignore it first`, targetPeer.name)
      }
    }

    const sendability = this.diagnoseMemberSendability(targetChatId, input.backendStatus)
    if (!sendability.ok) {
      if (sendability.kind === 'busy') {
        throw new GroupHandoffError('target-busy', `member ${targetPeer.name} is busy`, targetPeer.name)
      }
      throw new GroupHandoffError(
        'backend-unavailable',
        `member ${targetPeer.name} backend is unavailable (${sendability.detail})`,
        targetPeer.name,
        sendability.detail,
      )
    }

    const transferred = this.groupTasks.transferOwnershipOnHandoff(
      groupId,
      sourceTask.id,
      sourceTask.version,
      targetPeer,
      '用户',
    )
    const updatedTask = transferred.task
    const isReassign = transferred.previousAssigneeChatId !== undefined && transferred.previousAssigneeChatId !== targetPeer.chatId
    if (isReassign) {
      this.markPendingHandoffsSupersededForTask(groupId, updatedTask, 'task-reassigned', '用户', { includeExpired: true })
      this.groupLog.append(groupId, {
        kind: 'system',
        at: Date.now(),
        event: 'task-transferred',
        chatId: targetPeer.chatId,
        authorName: targetPeer.name,
        taskId: updatedTask.id,
        previousAssigneeChatId: transferred.previousAssigneeChatId,
        ...(transferred.previousAssigneeName === undefined ? {} : { previousAssigneeName: transferred.previousAssigneeName }),
        summary: `${updatedTask.title} 已由用户改派给 ${targetPeer.name}`,
      })
    } else {
      // D150: Pure Kanban wake on a task with an expired handoff supersedes the expired card cleanly.
      this.markPendingHandoffsSupersededForTask(groupId, updatedTask, 'user-woke', '用户', { includeExpired: true })
    }

    const safeTitle = Array.from(stripRoutableAtSigns(updatedTask.title)).slice(0, 48).join('')
    const postText = isReassign
      ? `@${targetPeer.name} 改派给你处理「${safeTitle}」`
      : `@${targetPeer.name} 请处理「${safeTitle}」`
    const posted = this.postToGroupRoom(groupId, postText, {
      explicitMentions: [targetPeer.chatId],
      skipProseMentions: true,
      skipAutoResolveUserAsks: true,
      allowQueuedFallback: false,
      ...(input.backendStatus === undefined ? {} : { backendStatus: input.backendStatus }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    return {
      post: posted.post!,
      task: updatedTask,
      ...(transferred.previousAssigneeChatId === undefined ? {} : { previousAssigneeChatId: transferred.previousAssigneeChatId }),
      ...(transferred.previousAssigneeName === undefined ? {} : { previousAssigneeName: transferred.previousAssigneeName }),
      wakes: posted.wakes,
    }
  }

  /**
   * Deduplicated per-backend identity + group-local cumulative consumption for D148 quota view.
   * Includes ONLY backends used by at least one current member of `groupId` (never unrelated configured backends).
   */
  groupQuotaBackends(groupId: string): readonly GroupQuotaBackendEntry[] {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new Error(`acp-resume: unknown group ${groupId}`)
    }
    const grouped = new Map<string, {
      readonly backend: string
      readonly memberNames: string[]
      readonly chatIds: Set<string>
    }>()
    for (const member of group.members) {
      const entry = this.registry.get(member.chatId)
      if (entry === undefined) continue
      const backend = entry.backend ?? DEFAULT_BACKEND
      let bucket = grouped.get(backend)
      if (bucket === undefined) {
        bucket = { backend, memberNames: [], chatIds: new Set<string>() }
        grouped.set(backend, bucket)
      }
      bucket.memberNames.push(this.displayNameForMember(entry))
      bucket.chatIds.add(entry.chatId)
    }
    if (grouped.size === 0) return []

    const entries = this.groupLog.read(groupId)
    const turnsByChat = new Map<string, number>()
    const fallbackTokensByChat = new Map<string, number>()
    // D150: Track monotonic cumulative counters per session so session resets (`freshSession` or counter drop)
    // accumulate across sessions instead of under-counting or double-summing cumulative totals.
    const cumulativeTokenTracker = new Map<string, { total: number; last: number }>()
    const creditTracker = new Map<string, { total: number; last: number }>()
    for (const item of entries) {
      if (item.kind !== 'reply') continue
      turnsByChat.set(item.chatId, (turnsByChat.get(item.chatId) ?? 0) + 1)
      if (item.usage !== undefined) {
        if (item.usage.kind !== 'percent') {
          if (typeof item.usage.cumulativeTokens === 'number' && Number.isFinite(item.usage.cumulativeTokens) && item.usage.cumulativeTokens > 0) {
            const cur = cumulativeTokenTracker.get(item.chatId) ?? { total: 0, last: 0 }
            const val = item.usage.cumulativeTokens
            if (item.freshSession === true || val < cur.last) {
              cur.total += val
            } else {
              cur.total += val - cur.last
            }
            cur.last = val
            cumulativeTokenTracker.set(item.chatId, cur)
          } else if (Number.isFinite(item.usage.used) && item.usage.used > 0) {
            fallbackTokensByChat.set(item.chatId, (fallbackTokensByChat.get(item.chatId) ?? 0) + item.usage.used)
          }
        }
        if (
          item.usage.cost !== undefined
          && item.usage.cost.currency === 'credits'
          && Number.isFinite(item.usage.cost.amount)
          && item.usage.cost.amount > 0
        ) {
          const cur = creditTracker.get(item.chatId) ?? { total: 0, last: 0 }
          const amount = item.usage.cost.amount
          if (item.freshSession === true || amount < cur.last) {
            cur.total += amount
          } else {
            cur.total += amount - cur.last
          }
          cur.last = amount
          creditTracker.set(item.chatId, cur)
        }
      }
    }

    const classifyKind = (backendId: string, spec?: BackendSpec): GroupQuotaBackendEntry['kind'] => {
      if (spec?.protocol === 'codex') return 'codex'
      const cmd = spec?.specBase.command ?? ''
      const args = spec?.specBase.args
      if (presetIdFor(backendId, cmd, args) === 'lingee-cli') return 'lingee'
      const stem = cmd.trim().split(/[/\\]/).pop()?.replace(/\.(exe|cmd|bat|mjs|cjs|js)$/i, '').toLowerCase() ?? ''
      const idLow = backendId.trim().toLowerCase()
      if (stem === 'kiro-cli' || idLow === 'kiro' || idLow === 'kiro-cli') return 'kiro'
      if (stem === 'agy' || idLow === 'agy') return 'agy'
      if (stem === 'codex' || idLow === 'codex') return 'codex'
      if (stem === 'lingee-cli' || idLow.startsWith('lingee')) return 'lingee'
      return 'custom'
    }

    const out: GroupQuotaBackendEntry[] = []
    for (const bucket of grouped.values()) {
      const spec = this.backends.get(bucket.backend)
      const protocol: 'acp' | 'codex' = spec?.protocol ?? 'acp'
      const kind = classifyKind(bucket.backend, spec)
      const label = resolveBackendDisplayLabel({
        id: bucket.backend,
        command: spec?.specBase.command ?? '',
        args: spec?.specBase.args,
      }) ?? bucket.backend
      let turns = 0
      let tokens = 0
      let credits = 0
      for (const chatId of bucket.chatIds) {
        turns += turnsByChat.get(chatId) ?? 0
        const cumTok = cumulativeTokenTracker.get(chatId)
        tokens += cumTok !== undefined ? cumTok.total : (fallbackTokensByChat.get(chatId) ?? 0)
        const liveCredits = this.live.get(chatId)?.conn.kiroSessionCredits ?? 0
        const loggedCred = creditTracker.get(chatId)
        if (loggedCred === undefined) {
          credits += liveCredits
        } else {
          credits += loggedCred.total + (liveCredits > loggedCred.last ? liveCredits - loggedCred.last : 0)
        }
      }
      const roundedCredits = Math.round(credits * 100) / 100
      out.push({
        backend: bucket.backend,
        label,
        kind,
        protocol,
        memberNames: bucket.memberNames,
        spent: {
          turns,
          ...(tokens > 0 ? { tokens } : {}),
          ...(roundedCredits > 0 ? { credits: roundedCredits } : {}),
        },
      })
    }
    return out
  }

  /**
   * Target Bot claims a `pending` handoff addressed to itself via `claim_handoff` MCP tool (D120):
   * - Host enforces `callerChatId === handoff.targetChatId` (non-targets rejected with zero state change).
   * - Non-pending handoffs return `{ noOp: true, handoff }` with zero mutation and zero wakes.
   * - Transitions `pending -> approved` (`resolvedBy: 'target-bot'`, `reason: 'bot-claimed'`), transfers
   *   linked active task ownership to the target Bot, and wakes ZERO Bots (target is already awake).
   */
  claimGroupHandoffByBot(
    groupId: string,
    callerChatId: string,
    handoffId: string,
  ): { readonly noOp: boolean; readonly handoff: ProjectedGroupHandoff; readonly transferredTaskId?: string } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new MainContextArgError(`unknown group ${groupId}`)
    }
    const trimmed = handoffId.trim()
    if (trimmed === '') {
      throw new MainContextArgError('handoffId must be a non-empty string')
    }
    const handoffs = this.reconcileGroupHandoffs(groupId)
    const found = handoffs.find(h => h.handoffId === trimmed)
    if (found === undefined) {
      throw new MainContextArgError(`handoff ${trimmed} not found in this group`)
    }
    if (found.targetChatId !== callerChatId) {
      throw new MainContextArgError('only the target bot of this handoff may claim it')
    }
    if (found.state !== 'pending') {
      return { noOp: true, handoff: found }
    }
    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === callerChatId)
    if (targetPeer === undefined) {
      throw new MainContextArgError('caller is no longer a member of this group')
    }

    const now = Date.now()
    // Transfer linked active task ownership (same rule as human approve, zero Bot wakes).
    let transferredTaskId: string | undefined
    const taskSnap = this.groupTasks.snapshot(groupId)
    let linkedTask: GroupTaskRecord | undefined = found.taskId !== undefined
      ? taskSnap.active.find(t => t.id === found.taskId && t.status !== 'done' && t.deletedAt === undefined)
      : undefined
    if (linkedTask === undefined && found.sourceReplySeq !== undefined) {
      const existingPosts = this.groupLog.read(groupId)
      const sourceReply = existingPosts.find(
        (item): item is GroupReplyPost => item.kind === 'reply' && item.seq === found.sourceReplySeq,
      )
      if (sourceReply !== undefined) {
        const activityTaskIds = new Set(
          (sourceReply.activities ?? [])
            .map(a => a.taskId)
            .filter((id): id is string => typeof id === 'string' && id !== ''),
        )
        linkedTask = taskSnap.active.find(t =>
          t.status !== 'done'
          && t.deletedAt === undefined
          && (
            activityTaskIds.has(t.id)
            || (
              sourceReply.inReplyToSeq > 0
              && t.sourcePostSeq === sourceReply.inReplyToSeq
              && (t.assigneeChatId === callerChatId || t.assigneeChatId === sourceReply.chatId || t.blockedOn === callerChatId || t.blockedOn === targetPeer.name)
            )
          ),
        )
      }
    }
    if (linkedTask !== undefined) {
      const transferred = this.groupTasks.transferOwnershipOnHandoff(
        groupId,
        linkedTask.id,
        linkedTask.version,
        targetPeer,
        targetPeer.name,
      )
      transferredTaskId = transferred.task.id
      const prevOwnerName = transferred.previousAssigneeName
        ?? (transferred.previousAssigneeChatId !== undefined
          ? peers.find(p => p.chatId === transferred.previousAssigneeChatId)?.name
          : undefined)
      this.groupLog.append(groupId, {
        kind: 'system',
        at: now,
        event: 'task-transferred',
        chatId: callerChatId,
        authorName: targetPeer.name,
        taskId: transferred.task.id,
        ...(transferred.previousAssigneeChatId === undefined ? {} : { previousAssigneeChatId: transferred.previousAssigneeChatId }),
        ...(prevOwnerName === undefined ? {} : { previousAssigneeName: prevOwnerName }),
        summary: `${transferred.task.title} 已由 ${targetPeer.name} 接手`,
      })
    }

    this.appendGroupHandoffSafe(groupId, {
      kind: 'handoff',
      at: now,
      handoffId: found.handoffId,
      state: 'approved',
      ...(transferredTaskId === undefined ? {} : { taskId: transferredTaskId }),
      outcome: 'completed',
      resolvedBy: 'target-bot',
      resolvedByName: targetPeer.name,
      reason: 'bot-claimed',
    })
    const updated = this.reconcileGroupHandoffs(groupId).find(h => h.handoffId === found.handoffId)
      ?? { ...found, state: 'approved' as const, outcome: 'completed' as const, resolvedBy: 'target-bot' as const, resolvedByName: targetPeer.name, reason: 'bot-claimed' as const }
    return {
      noOp: false,
      handoff: updated,
      ...(transferredTaskId === undefined ? {} : { transferredTaskId }),
    }
  }

  /**
   * Target Bot declines a `pending` handoff addressed to itself via `decline_handoff` MCP tool (D120):
   * - Host enforces `callerChatId === handoff.targetChatId` (non-targets rejected with zero state change).
   * - Non-pending handoffs return `{ noOp: true, handoff }` with zero mutation.
   * - Transitions `pending -> bot-declined` (`resolvedBy: 'target-bot'`, `declineReason`), leaving the
   *   human user free to manually approve (`manualOverride: true`) or permanently ignore it in the right rail.
   */
  declineGroupHandoffByBot(
    groupId: string,
    callerChatId: string,
    handoffId: string,
    reason: string,
  ): { readonly noOp: boolean; readonly handoff: ProjectedGroupHandoff } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new MainContextArgError(`unknown group ${groupId}`)
    }
    const trimmed = handoffId.trim()
    if (trimmed === '') {
      throw new MainContextArgError('handoffId must be a non-empty string')
    }
    const cleanReason = reason.trim()
    if (cleanReason === '' || Array.from(cleanReason).length > 300) {
      throw new MainContextArgError('reason must be a non-empty string (<= 300 chars)')
    }
    const handoffs = this.reconcileGroupHandoffs(groupId)
    const found = handoffs.find(h => h.handoffId === trimmed)
    if (found === undefined) {
      throw new MainContextArgError(`handoff ${trimmed} not found in this group`)
    }
    if (found.targetChatId !== callerChatId) {
      throw new MainContextArgError('only the target bot of this handoff may decline it')
    }
    if (found.state !== 'pending') {
      return { noOp: true, handoff: found }
    }
    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === callerChatId)
    const resolverName = targetPeer?.name ?? found.targetName
    this.appendGroupHandoffSafe(groupId, {
      kind: 'handoff',
      at: Date.now(),
      handoffId: found.handoffId,
      state: 'bot-declined',
      resolvedBy: 'target-bot',
      resolvedByName: resolverName,
      reason: 'bot-declined',
      declineReason: cleanReason,
    })
    const updated = this.reconcileGroupHandoffs(groupId).find(h => h.handoffId === found.handoffId)
      ?? { ...found, state: 'bot-declined' as const, resolvedBy: 'target-bot' as const, resolvedByName: resolverName, reason: 'bot-declined' as const, declineReason: cleanReason }
    return { noOp: false, handoff: updated }
  }

  /**
   * Propose a structured handoff to ONE peer via `propose_handoff` MCP tool (D132):
   * - Validates `target` (unique current peer other than caller), non-empty `summary` (<= 120 chars),
   *   non-empty `context` (<= 300 chars), optional `deliverable` (<= 200 chars), and optional active `taskId`.
   * - Always records `origin: 'tool'`, `approvalMode: 'manual'`, `hopCount: 0`; NEVER wakes any Bot.
   * - Tracked in `turnProposedHandoffsByChat` so reply settle binds `sourceReplySeq` and deduplicates
   *   prose `@Peer` fallback on `(sourceReplySeq, targetChatId)`.
   */
  proposeGroupHandoffByBot(
    groupId: string,
    callerChatId: string,
    input: {
      readonly target: string
      readonly summary: string
      readonly context: string
      readonly deliverable?: string
      readonly taskId?: string
    },
  ): { readonly handoff: ProjectedGroupHandoff } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new MainContextArgError(`unknown group ${groupId}`)
    }
    const peers = this.buildGroupPeers(group)
    const callerPeer = peers.find(p => p.chatId === callerChatId)
    if (callerPeer === undefined) {
      throw new MainContextArgError('caller is no longer a member of this group')
    }
    const cleanTarget = input.target.trim()
    if (cleanTarget === '') {
      throw new MainContextArgError('propose_handoff requires a non-empty target (peer display name or chat_id)')
    }
    const cleanSummary = input.summary.trim()
    const summaryLen = Array.from(cleanSummary).length
    if (cleanSummary === '' || summaryLen > GROUP_HANDOFF_SUMMARY_MAX_CHARS) {
      throw new MainContextArgError(
        cleanSummary === ''
          ? `propose_handoff requires a non-empty summary (<= ${GROUP_HANDOFF_SUMMARY_MAX_CHARS} chars)`
          : `propose_handoff summary exceeds limit (got ${summaryLen} chars, max ${GROUP_HANDOFF_SUMMARY_MAX_CHARS}; rejected, not truncated) — summarize in one concise sentence`,
      )
    }
    const cleanContext = input.context.trim()
    const contextLen = Array.from(cleanContext).length
    if (cleanContext === '' || contextLen > GROUP_HANDOFF_CONTEXT_MAX_CHARS) {
      throw new MainContextArgError(
        cleanContext === ''
          ? `propose_handoff requires a non-empty context (<= ${GROUP_HANDOFF_CONTEXT_MAX_CHARS} chars)`
          : `propose_handoff context exceeds limit (got ${contextLen} chars, max ${GROUP_HANDOFF_CONTEXT_MAX_CHARS}; rejected, not truncated) — keep key evidence/decisions here and put long details on your board`,
      )
    }
    const cleanDeliverable = input.deliverable !== undefined && input.deliverable.trim() !== ''
      ? input.deliverable.trim()
      : undefined
    const deliverableLen = cleanDeliverable === undefined ? 0 : Array.from(cleanDeliverable).length
    if (cleanDeliverable !== undefined && deliverableLen > GROUP_HANDOFF_DELIVERABLE_MAX_CHARS) {
      throw new MainContextArgError(
        `propose_handoff deliverable exceeds limit (got ${deliverableLen} chars, max ${GROUP_HANDOFF_DELIVERABLE_MAX_CHARS}; rejected, not truncated)`,
      )
    }

    // Resolve target strictly: exact chat_id match first, then unambiguous case-insensitive display name match.
    const byChatId = peers.find(p => p.chatId === cleanTarget)
    let targetPeer: GroupPeerSnapshot | undefined = byChatId
    if (targetPeer === undefined) {
      const lower = cleanTarget.toLowerCase()
      const nameMatches = peers.filter(p => p.name.toLowerCase() === lower)
      if (nameMatches.length > 1) {
        throw new MainContextArgError(
          `ambiguous target "${cleanTarget}" matches ${nameMatches.length} group members; pass an exact chat_id from list_group_peers`,
        )
      }
      targetPeer = nameMatches[0]
    }
    if (targetPeer === undefined) {
      throw new MainContextArgError(`target "${cleanTarget}" is not a current member of this group`)
    }
    if (targetPeer.chatId === callerChatId) {
      throw new MainContextArgError('cannot propose a handoff to yourself')
    }

    let cleanTaskId: string | undefined
    if (input.taskId !== undefined && input.taskId.trim() !== '') {
      const tid = input.taskId.trim()
      const taskSnap = this.groupTasks.snapshot(groupId)
      const foundTask = taskSnap.active.find(t => t.id === tid && t.deletedAt === undefined)
      if (foundTask === undefined) {
        throw new MainContextArgError(`taskId "${tid}" not found among active tasks in this group`)
      }
      if (foundTask.status === 'done') {
        throw new MainContextArgError(
          `task "${tid}" is already done and cannot be transferred; omit taskId for a follow-up assist handoff or create a new follow-up task first`,
        )
      }
      cleanTaskId = foundTask.id
    }

    const now = Date.now()
    // D138: Structured `propose_handoff(taskId)` marks a linked `doing`/`todo` task `blocked` immediately
    // so mid-turn right-rail approval succeeds without waiting for reply settle (preserves `task.version`
    // so same-turn `update_task` never collides; leaves `done` / already-`blocked` tasks untouched).
    if (cleanTaskId !== undefined) {
      const blockedOutcome = this.groupTasks.markBlockedOnHandoffProposal(
        groupId,
        cleanTaskId,
        { kind: 'bot', chatId: callerChatId, name: callerPeer.name },
        cleanSummary,
      )
      if (blockedOutcome !== undefined) {
        const chars = Array.from(blockedOutcome.task.title.trim())
        const summary = chars.length <= 20 ? chars.join('') : `${chars.slice(0, 20).join('')}…`
        this.recordTurnActivity(callerChatId, {
          kind: 'task-blocked',
          taskId: blockedOutcome.task.id,
          summary,
          at: blockedOutcome.task.updatedAt,
        })
      }
    }

    const existing = this.reconcileGroupHandoffs(groupId, now)
    // Supersede an earlier pending proposal from this same active turn (or bare task-only handoff for the same
    // `(taskId, targetChatId)` created by `update_task(blocked)` earlier in the turn) so the structured card
    // cleanly replaces it with zero duplicate cards.
    const supersededIds = new Set<string>()
    const currentTurnProposed = this.turnProposedHandoffsByChat.get(callerChatId) ?? []
    for (const prev of currentTurnProposed) {
      if (prev.targetChatId !== targetPeer.chatId) continue
      const sameMatter = (cleanTaskId !== undefined && prev.taskId === cleanTaskId)
        || (cleanTaskId === undefined && prev.taskId === undefined)
      if (!sameMatter) continue
      const livePrev = existing.find(h => h.handoffId === prev.handoffId && h.state === 'pending')
      if (livePrev !== undefined && !supersededIds.has(livePrev.handoffId)) {
        supersededIds.add(livePrev.handoffId)
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: livePrev.handoffId,
          state: 'superseded',
          reason: 'replaced-by-newer',
        })
      }
    }
    if (cleanTaskId !== undefined) {
      for (const livePrev of existing) {
        if (
          livePrev.state === 'pending'
          && livePrev.taskId === cleanTaskId
          && livePrev.targetChatId === targetPeer.chatId
          && livePrev.fromChatId === callerChatId
          && !supersededIds.has(livePrev.handoffId)
        ) {
          supersededIds.add(livePrev.handoffId)
          this.appendGroupHandoffSafe(groupId, {
            kind: 'handoff',
            at: now,
            handoffId: livePrev.handoffId,
            state: 'superseded',
            reason: 'replaced-by-newer',
          })
        }
      }
    }

    const chainCtx = this.computeTurnHandoffChainContext(groupId, callerChatId, cleanTaskId)
    const handoffId = generateHandoffId()
    this.appendGroupHandoffSafe(groupId, {
      kind: 'handoff',
      at: now,
      handoffId,
      state: 'pending',
      ...(cleanTaskId === undefined ? {} : { taskId: cleanTaskId }),
      fromChatId: callerChatId,
      fromName: callerPeer.name,
      targetChatId: targetPeer.chatId,
      targetName: targetPeer.name,
      intent: cleanSummary,
      summary: cleanSummary,
      context: cleanContext,
      ...(cleanDeliverable === undefined ? {} : { deliverable: cleanDeliverable }),
      origin: 'tool',
      approvalMode: 'manual',
      hopCount: chainCtx.hopCount,
    })
    this.recordTurnProposedHandoff(callerChatId, {
      handoffId,
      targetChatId: targetPeer.chatId,
      ...(cleanTaskId === undefined ? {} : { taskId: cleanTaskId }),
    })

    const updated = this.reconcileGroupHandoffs(groupId, now).find(h => h.handoffId === handoffId)
      ?? {
        handoffId,
        ...(cleanTaskId === undefined ? {} : { taskId: cleanTaskId }),
        fromChatId: callerChatId,
        fromName: callerPeer.name,
        targetChatId: targetPeer.chatId,
        targetName: targetPeer.name,
        intent: cleanSummary,
        summary: cleanSummary,
        context: cleanContext,
        ...(cleanDeliverable === undefined ? {} : { deliverable: cleanDeliverable }),
        origin: 'tool' as const,
        approvalMode: 'manual' as const,
        hopCount: chainCtx.hopCount,
        state: 'pending' as const,
        createdAt: now,
        updatedAt: now,
      }
    return { handoff: updated }
  }

  /** Create event-sourced `pending` handoff entities when a Bot reply settles cleanly (`stopReason === 'completed'`, D116 / D132). */
  private recordReplyHandoffProposals(
    groupId: string,
    reply: GroupReplyPost,
    toolProposedTargetsThisTurn?: ReadonlySet<string>,
  ): void {
    if (reply.stopReason !== 'completed') return
    const group = this.registry.getGroup(groupId)
    if (group === undefined || group.members.length <= 1) return
    const peers = this.buildGroupPeers(group)
    const proposals = extractReplyHandoffProposals(
      reply.output,
      reply.chatId,
      peers.map(p => ({ chatId: p.chatId, name: p.name })),
    )
    if (proposals.length === 0) return

    const existing = this.reconcileGroupHandoffs(groupId, reply.at)
    const taskSnap = this.groupTasks.snapshot(groupId)
    const touchedTaskIds = new Set(
      (reply.activities ?? [])
        .filter(a => a.kind === 'task-created' || a.kind === 'task-updated' || a.kind === 'task-blocked')
        .map(a => a.taskId)
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    )

    for (const prop of proposals) {
      // D132 Decision #3: Structured `propose_handoff` overrides prose `@Peer` regex on `(sourceReplySeq, targetChatId)`.
      if (toolProposedTargetsThisTurn?.has(prop.targetChatId) === true) continue
      // Link a task created/updated/blocked in this same turn if assigned to or blockedOn the target.
      const linkedTask = taskSnap.active.find(t =>
        (touchedTaskIds.has(t.id) || (reply.inReplyToSeq > 0 && t.sourcePostSeq === reply.inReplyToSeq))
        && (t.status === 'todo' || t.status === 'blocked')
        && (t.assigneeChatId === prop.targetChatId || t.blockedOn === prop.targetChatId || t.blockedOn === prop.targetName),
      )
      // If `create_task`/`update_task` in this same turn already created a task-only pending handoff for `(linkedTask, target)`,
      // enrich it with `sourceReplySeq` & `intent` under the same `handoffId` instead of creating a duplicate row.
      const sameTurnTaskPending = linkedTask === undefined
        ? undefined
        : existing.find(prior =>
            prior.state === 'pending'
            && prior.fromChatId === reply.chatId
            && prior.targetChatId === prop.targetChatId
            && prior.taskId === linkedTask.id
            && prior.sourceReplySeq === undefined,
          )
      // D116 M6: Only supersede an existing pending proposal on the SAME matter:
      // - Both carry the same `taskId`, OR
      // - Both have NO `taskId` AND come from the same `sourceReplySeq` (duplicate mention in one reply).
      // Proposals for distinct tasks NEVER overwrite each other even from the same author to the same target.
      for (const prior of existing) {
        const sameTaskMatter = linkedTask !== undefined && prior.taskId === linkedTask.id
        const sameReplyTaskless = linkedTask === undefined && prior.taskId === undefined && prior.sourceReplySeq === reply.seq
        if (
          prior.state === 'pending'
          && prior.fromChatId === reply.chatId
          && prior.targetChatId === prop.targetChatId
          && prior.handoffId !== sameTurnTaskPending?.handoffId
          && (sameTaskMatter || sameReplyTaskless)
        ) {
          this.appendGroupHandoffSafe(groupId, {
            kind: 'handoff',
            at: reply.at,
            handoffId: prior.handoffId,
            state: 'superseded',
            reason: 'replaced-by-newer',
          })
        }
      }
      this.appendGroupHandoffSafe(groupId, {
        kind: 'handoff',
        at: reply.at,
        handoffId: sameTurnTaskPending?.handoffId ?? generateHandoffId(),
        state: 'pending',
        sourceReplySeq: reply.seq,
        ...(linkedTask === undefined ? {} : { taskId: linkedTask.id }),
        fromChatId: reply.chatId,
        fromName: reply.authorName,
        targetChatId: prop.targetChatId,
        targetName: prop.targetName,
        intent: prop.intent,
        origin: 'text-fallback',
        approvalMode: 'manual',
        hopCount: 0,
        ...(prop.riskFlag ? { riskFlag: true as const } : {}),
      })
    }
  }

  /**
   * Create a real event-sourced `pending` handoff record when a Bot marks a task `blocked` on another peer
   * (D116 R1-a + B1 + D119 Phase 3.5).
   * - Assigning a Bot role on a `todo` task is backlog scheduling ONLY: it NEVER wakes any Bot and NEVER
   *   creates a pending decision (`todo -> doing` is driven by the Bot itself or an explicit room `@` proposal).
   * - Tasks blocked on a prerequisite task (`blockedOn` pointing to another task) NEVER create a pending handoff.
   */
  private recordTaskHandoffProposalIfNeeded(
    groupId: string,
    task: GroupTaskRecord,
    actor: { readonly chatId: string; readonly name: string },
    peers: readonly GroupPeerSnapshot[],
  ): void {
    if (task.status !== 'blocked') return
    const taskSnap = this.groupTasks.snapshot(groupId)
    if (isTaskBlockedOnPrerequisite(task, [...taskSnap.active, ...taskSnap.deleted])) return
    const targetPeer = resolveTaskHandoffTarget(task, actor.chatId, peers)
    if (targetPeer === undefined) return
    const existing = this.reconcileGroupHandoffs(groupId, task.updatedAt)
    if (existing.some(h => h.state === 'pending' && h.taskId === task.id && h.targetChatId === targetPeer.chatId)) {
      return
    }
    const intent = (task.blockedReason !== undefined && task.blockedReason.trim() !== '')
      ? task.blockedReason.trim()
      : task.title
    this.appendGroupHandoffSafe(groupId, {
      kind: 'handoff',
      at: task.updatedAt,
      handoffId: generateHandoffId(),
      state: 'pending',
      taskId: task.id,
      fromChatId: actor.chatId,
      fromName: actor.name,
      targetChatId: targetPeer.chatId,
      targetName: targetPeer.name,
      intent,
    })
  }

  /**
   * D116 H1 + M6: When a proposing member posts a NEWER completed reply (`newReplySeq > h.sourceReplySeq`),
   * supersede its earlier taskless pending reply handoffs (`h.taskId === undefined`, `reason: 'author-completed'`)
   * so the user can never accidentally wake the peer to redo work the author already carried forward, while
   * preserving independent task-backed handoffs whose lifecycle follows their task (`task-done`/`task-deleted`/`task-reassigned`).
   */
  private supersedePendingHandoffsFromSource(
    groupId: string,
    sourceChatId: string,
    newReplySeq: number,
    authorName: string,
    at: number,
  ): void {
    const handoffs = this.reconcileGroupHandoffs(groupId, at)
    for (const h of handoffs) {
      if (
        h.state === 'pending'
        && h.taskId === undefined
        && h.fromChatId === sourceChatId
        && h.sourceReplySeq !== undefined
        && h.sourceReplySeq < newReplySeq
      ) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at,
          handoffId: h.handoffId,
          state: 'superseded',
          reason: 'author-completed',
          resolvedByName: authorName,
        })
      }
    }
  }

  /** Transition all `pending` handoffs targeting any of `targetChatIds` to `handled-directly` (D116 #4). */
  private markPendingHandoffsHandledDirectly(
    groupId: string,
    targetChatIds: readonly string[],
    reason: 'direct-mention' | 'target-started',
  ): void {
    if (targetChatIds.length === 0) return
    const targetSet = new Set(targetChatIds)
    const now = Date.now()
    const handoffs = this.reconcileGroupHandoffs(groupId, now)
    for (const h of handoffs) {
      if (h.state === 'pending' && targetSet.has(h.targetChatId)) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'handled-directly',
          reason,
        })
      }
    }
  }

  /** Transition `expired` handoffs targeting any of `targetChatIds` to `superseded` when the user directly addresses them (D150). */
  private markExpiredHandoffsSupersededByDirectMention(
    groupId: string,
    targetChatIds: readonly string[],
  ): void {
    if (targetChatIds.length === 0) return
    const targetSet = new Set(targetChatIds)
    const now = Date.now()
    const handoffs = this.reconcileGroupHandoffs(groupId, now)
    for (const h of handoffs) {
      if (h.state === 'expired' && targetSet.has(h.targetChatId)) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'superseded',
          reason: 'direct-mention',
          resolvedByName: '用户',
        })
      }
    }
  }

  /** Transition `pending` (and optionally `expired`) handoffs linked to a completed, deleted, woken, or reassigned task to `superseded` (D116 / D150). */
  private markPendingHandoffsSupersededForTask(
    groupId: string,
    task: { readonly id: string; readonly sourcePostSeq?: number; readonly assigneeChatId?: string },
    reason: 'task-done' | 'task-deleted' | 'task-reassigned' | 'user-woke',
    resolvedByName?: string,
    options?: { readonly includeExpired?: boolean },
  ): void {
    const now = Date.now()
    const handoffs = this.reconcileGroupHandoffs(groupId, now)
    const entries = this.groupLog.read(groupId)
    const replyInReplyTo = new Map<number, number>()
    for (const e of entries) {
      if (e.kind === 'reply' && e.inReplyToSeq > 0) replyInReplyTo.set(e.seq, e.inReplyToSeq)
    }
    const includeExpired = options?.includeExpired === true
    for (const h of handoffs) {
      const stateMatch = h.state === 'pending' || (includeExpired && h.state === 'expired')
      if (!stateMatch) continue
      const directLink = h.taskId === task.id
      const sameTurnLink = (reason === 'task-done' || reason === 'task-deleted')
        && task.sourcePostSeq !== undefined
        && task.sourcePostSeq > 0
        && h.sourceReplySeq !== undefined
        && replyInReplyTo.get(h.sourceReplySeq) === task.sourcePostSeq
      if (reason === 'task-reassigned' || reason === 'user-woke') {
        if (directLink) {
          this.appendGroupHandoffSafe(groupId, {
            kind: 'handoff',
            at: now,
            handoffId: h.handoffId,
            state: 'superseded',
            reason,
            ...(resolvedByName === undefined ? {} : { resolvedByName }),
          })
        }
      } else if (directLink || sameTurnLink) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'superseded',
          reason,
          ...(resolvedByName === undefined ? {} : { resolvedByName }),
        })
      }
    }
  }

  /** Transition `pending` handoffs targeting `targetChatId` to `target-unavailable` (D116 #10 / #14 / #16). */
  private markPendingHandoffsTargetUnavailable(
    groupId: string,
    targetChatId: string,
    reason: 'target-removed' | 'backend-unavailable',
    unavailableDetail?: string,
  ): void {
    const now = Date.now()
    const handoffs = this.reconcileGroupHandoffs(groupId, now)
    for (const h of handoffs) {
      if (h.state === 'pending' && h.targetChatId === targetChatId) {
        this.appendGroupHandoffSafe(groupId, {
          kind: 'handoff',
          at: now,
          handoffId: h.handoffId,
          state: 'target-unavailable',
          reason,
          ...(unavailableDetail === undefined ? {} : { unavailableDetail }),
        })
      }
    }
  }

  /**
   * Human-approved handoff to ONE group member B from a persisted `handoffId`, a peer reply (`sourceReplySeq`),
   * or a shared work item (`taskId`) (D104 + D116):
   * - ONLY `pending` handoffs execute; terminal states (`approved`/`ignored`/`handled-directly`/`superseded`/
   *   `target-unavailable`/`expired`) return idempotently as strict no-op with ZERO wake.
   * - Two Bots proposing handoff to the same target are TWO independent `handoffId` records — never merged.
   * - Strictly distinguishes `target-busy` (stays `pending`) from `backend-unavailable` (transitions to
   *   `target-unavailable` with real detail; never misreports a broken backend as busy).
   * - Records `approved` -> `outcome: 'completed' | 'failed'` on turn settle so failures never misreport success.
   */
  approveGroupHandoff(input: ApproveGroupHandoffInput): ApproveGroupHandoffResult {
    this.assertLive()
    const { groupId, targetChatId, handoffId: requestedHandoffId, sourceReplySeq, taskId, backendStatus, signal } = input
    const hasHandoffId = requestedHandoffId !== undefined && requestedHandoffId.trim() !== ''
    const hasReplySource = sourceReplySeq !== undefined
    const hasTaskSource = taskId !== undefined && taskId.trim() !== ''
    if (!hasHandoffId && hasReplySource === hasTaskSource) {
      throw new GroupHandoffError('source-not-found', 'exactly one of handoffId, sourceReplySeq, or taskId must be provided')
    }

    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new GroupHandoffError('invalid-group', `unknown group ${groupId}`)
    }

    const reconciled = this.reconcileGroupHandoffs(groupId)
    let matchedHandoff: ProjectedGroupHandoff | undefined
    if (hasHandoffId) {
      matchedHandoff = reconciled.find(h => h.handoffId === requestedHandoffId!.trim())
      if (matchedHandoff === undefined) {
        throw new GroupHandoffError('source-not-found', `handoff ${requestedHandoffId} not found in group ${groupId}`)
      }
    } else if (hasReplySource) {
      // D116 R1-a: Strict event-sourced gate — NEVER fabricate or wake when no handoff record exists for `(sourceReplySeq, targetChatId)`.
      matchedHandoff = reconciled.find(h => h.sourceReplySeq === sourceReplySeq && h.targetChatId === targetChatId)
      if (matchedHandoff === undefined) {
        throw new GroupHandoffError(
          'source-not-found',
          `no handoff proposal exists for reply #${sourceReplySeq} targeting ${targetChatId} in group ${groupId}`,
        )
      }
    } else if (hasTaskSource) {
      // D116 R1-a + B1 #4: Task-card entry requires an existing persisted handoff record — never fabricates on arbitrary taskId.
      // When the task itself exists on disk, return truthful `no-pending-handoff` detail instead of claiming the task does not exist.
      const normTaskId = taskId!.trim()
      matchedHandoff = reconciled.find(h => h.taskId === normTaskId && h.targetChatId === targetChatId && h.state === 'pending')
        ?? reconciled.find(h => h.taskId === normTaskId && h.targetChatId === targetChatId && h.state === 'approved')
        ?? reconciled.find(h => h.taskId === normTaskId && h.targetChatId === targetChatId)
      if (matchedHandoff === undefined) {
        const taskExists = this.groupTasks.snapshot(groupId).active.some(t => t.id === normTaskId)
        throw new GroupHandoffError(
          'source-not-found',
          taskExists
            ? '这项工作事项没有待处理的交接'
            : `no handoff proposal exists for task ${normTaskId} targeting ${targetChatId} in group ${groupId}`,
          undefined,
          taskExists ? 'no-pending-handoff' : undefined,
        )
      }
    }

    const effectiveTargetChatId = matchedHandoff?.targetChatId ?? targetChatId
    const effectiveSourceReplySeq = matchedHandoff?.sourceReplySeq ?? sourceReplySeq
    const effectiveTaskId = input.assistOnly === true
      ? undefined
      : (matchedHandoff?.taskId ?? (hasTaskSource ? taskId!.trim() : undefined))

    const existingPosts = this.groupLog.read(groupId)

    // 2.2: policy gate here — in 2.1.3 all handoffs require explicit human approval (empty `group.handoffPolicies`
    // and all `text-fallback` proposals never bypass manual approval).
    // D116 + D120: Normally ONLY `pending` is executable. With explicit `manualOverride: true` (human clicking
    // "手动允许" on a `bot-declined` or `expired` handoff), those two states may be revived; `ignored` is
    // permanently non-overridable and all other terminal states return strict idempotent no-op with ZERO wake.
    const isManualOverride = input.manualOverride === true
      && matchedHandoff !== undefined
      && (matchedHandoff.state === 'bot-declined' || matchedHandoff.state === 'expired')
    const isQueuedHandoffDelivery = input.fromQueuedHandoff === true
      && matchedHandoff !== undefined
      && matchedHandoff.state === 'approved'
      && matchedHandoff.approvedPostSeq === undefined
    if (matchedHandoff !== undefined && matchedHandoff.state !== 'pending' && !isManualOverride && !isQueuedHandoffDelivery) {
      if (matchedHandoff.state === 'approved') {
        const isApprovedHandoffEntry = (p: GroupRoomEntry): p is GroupSystemNotice | GroupUserPost =>
          (p.kind === 'system' && p.event === 'handoff-approved') || (p.kind === 'post' && p.handoff !== undefined)
        const priorPost = matchedHandoff.approvedPostSeq !== undefined
          ? existingPosts.find((p): p is GroupSystemNotice | GroupUserPost =>
              isApprovedHandoffEntry(p) && p.seq === matchedHandoff!.approvedPostSeq,
            )
          : existingPosts.find((p): p is GroupSystemNotice | GroupUserPost =>
              isApprovedHandoffEntry(p)
              && p.handoff !== undefined
              && p.handoff.targetChatId === effectiveTargetChatId
              && ((matchedHandoff!.handoffId !== '' && p.handoff.handoffId === matchedHandoff!.handoffId)
                || (effectiveSourceReplySeq !== undefined && p.handoff.sourceReplySeq === effectiveSourceReplySeq)
                || (effectiveTaskId !== undefined && p.handoff.taskId === effectiveTaskId)),
            )
        return { ...(priorPost === undefined ? {} : { post: priorPost }), handoff: matchedHandoff, alreadyApproved: true }
      }
      return { handoff: matchedHandoff, alreadyApproved: false, noOp: true }
    }

    // Verify target is still a current member of `groupId`.
    if (!group.members.some(m => m.chatId === effectiveTargetChatId)) {
      if (matchedHandoff !== undefined) {
        this.markPendingHandoffsTargetUnavailable(groupId, effectiveTargetChatId, 'target-removed')
      }
      throw new GroupHandoffError('invalid-target', `chat ${effectiveTargetChatId} is not a member of group ${groupId}`)
    }
    const targetEntry = this.registry.get(effectiveTargetChatId)
    if (targetEntry === undefined) {
      throw new GroupHandoffError('invalid-target', `unknown chat ${effectiveTargetChatId}`)
    }
    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === effectiveTargetChatId)
    if (targetPeer === undefined) {
      throw new GroupHandoffError('invalid-target', `unknown member ${effectiveTargetChatId}`)
    }

    const taskSnap = this.groupTasks.snapshot(groupId)
    let sourceReply: GroupReplyPost | undefined
    let sourceTask: GroupTaskRecord | undefined
    let sourceChatId: string | undefined
    let sourceName: string | undefined

    if (effectiveSourceReplySeq !== undefined) {
      sourceReply = existingPosts.find(
        (item): item is GroupReplyPost => item.kind === 'reply' && item.seq === effectiveSourceReplySeq,
      )
      if (sourceReply === undefined) {
        throw new GroupHandoffError('source-not-found', `reply #${effectiveSourceReplySeq} not found in group ${groupId}`)
      }
      if (sourceReply.chatId === effectiveTargetChatId) {
        throw new GroupHandoffError('self-handoff', 'cannot hand off a reply to its own author', targetPeer.name)
      }
      sourceChatId = sourceReply.chatId
      sourceName = sourceReply.authorName
    }
    if (effectiveTaskId !== undefined) {
      sourceTask = taskSnap.active.find(t => t.id === effectiveTaskId)
      if (sourceReply === undefined) {
        if (sourceTask === undefined) {
          throw new GroupHandoffError('source-not-found', `task ${effectiveTaskId} not found in group ${groupId}`)
        }
        if (sourceTask.status !== 'todo' && sourceTask.status !== 'blocked') {
          throw new GroupHandoffError('task-not-actionable', `task ${sourceTask.id} is ${sourceTask.status} and cannot be handed off`, targetPeer.name)
        }
        sourceChatId = sourceTask.updatedBy.chatId ?? sourceTask.createdBy.chatId
        sourceName = sourceTask.updatedBy.name
      }
    }
    if (sourceReply === undefined && sourceTask === undefined && matchedHandoff !== undefined) {
      if (matchedHandoff.fromChatId === effectiveTargetChatId) {
        throw new GroupHandoffError('self-handoff', 'cannot hand off a proposal to its own author', targetPeer.name)
      }
      sourceChatId = matchedHandoff.fromChatId || undefined
      sourceName = matchedHandoff.fromName || undefined
    }

    // Legacy idempotency check when no `handoff` record existed yet (e.g. direct task card approve twice).
    // D146 Scenario 1: When a distinct `matchedHandoff` record exists (e.g., Round-2 ping-pong mid-turn
    // `propose_handoff(taskId)` whose `sourceReplySeq` is not yet backfilled), match ONLY by its own
    // `handoffId` so Round-1's historical `handoff-approved` for the same `taskId` never causes a silent no-op.
    // D175 M1: Skip rolled-back policy approvals — if `matchedHandoff` (or the prior entry's own projected handoff)
    // is currently `pending`, the user MUST be able to approve and actually wake the target Bot!
    const projectedStateById = new Map(reconciled.map(h => [h.handoffId, h.state]))
    const priorApproved = matchedHandoff !== undefined && matchedHandoff.state === 'pending'
      ? undefined
      : existingPosts.find((item): item is GroupSystemNotice | GroupUserPost => {
          if (!((item.kind === 'system' && item.event === 'handoff-approved') || item.kind === 'post') || item.handoff === undefined) return false
          if (item.handoff.targetChatId !== effectiveTargetChatId) return false
          if (item.handoff.handoffId !== undefined && projectedStateById.get(item.handoff.handoffId) === 'pending') return false
          if (matchedHandoff !== undefined && item.handoff.handoffId === matchedHandoff.handoffId) return true
          if (sourceReply !== undefined && item.handoff.sourceReplySeq === sourceReply.seq) return true
          if (matchedHandoff === undefined && sourceReply === undefined && sourceTask !== undefined && item.handoff.taskId === sourceTask.id) return true
          return false
        })
    if (priorApproved !== undefined) {
      return { post: priorApproved, ...(matchedHandoff === undefined ? {} : { handoff: matchedHandoff }), alreadyApproved: true }
    }

    const activeHandoffId = matchedHandoff?.handoffId ?? generateHandoffId()
    if (this.handoffApprovalClaims.has(activeHandoffId)) {
      throw new GroupHandoffError('target-busy', `handoff ${activeHandoffId} is already being approved`, targetPeer.name)
    }

    // D116 #14 / D183: Strictly distinguish `target-busy` from `backend-unavailable`.
    // For policy approvals, defer throwing `target-busy` until AFTER the single-source-of-truth whole-packet
    // risk scan below so risky handoffs NEVER enqueue or emit a false "已按策略交接" trace.
    const sendability = this.diagnoseMemberSendability(effectiveTargetChatId, backendStatus)
    let targetIsBusy = false
    if (!sendability.ok) {
      if (sendability.kind === 'busy') {
        if (input.approvedBy !== 'policy') {
          throw new GroupHandoffError('target-busy', `member ${targetPeer.name} is busy`, targetPeer.name)
        }
        targetIsBusy = true
      } else {
        // D122 H2: `command-changed` is recoverable by resetting the session — keep the handoff `pending`
        // instead of permanently transitioning it to `target-unavailable`.
        if (matchedHandoff !== undefined && sendability.detail !== 'command-changed') {
          this.appendGroupHandoffSafe(groupId, {
            kind: 'handoff',
            at: Date.now(),
            handoffId: matchedHandoff.handoffId,
            state: 'target-unavailable',
            reason: 'backend-unavailable',
            unavailableDetail: sendability.detail,
          })
        }
        throw new GroupHandoffError(
          'backend-unavailable',
          `member ${targetPeer.name} backend is unavailable (${sendability.detail})`,
          targetPeer.name,
          sendability.detail,
        )
      }
    }

    this.handoffApprovalClaims.add(activeHandoffId)
    try {
      const now = Date.now()
      // 1. Resolve linked active task (either explicit task-card approval, handoff.taskId, or same-turn task touched by sourceReply).
      // D146 Scenario 2: When `assistOnly: true` is requested on a legacy done-task handoff, never attach or mutate any task.
      let linkedTask: GroupTaskRecord | undefined = sourceTask
      if (input.assistOnly !== true && linkedTask === undefined && sourceReply !== undefined) {
        const activityTaskIds = new Set(
          (sourceReply.activities ?? [])
            .map(a => a.taskId)
            .filter((id): id is string => typeof id === 'string' && id !== ''),
        )
        linkedTask = taskSnap.active.find(t =>
          t.status !== 'done'
          && t.deletedAt === undefined
          && (
            activityTaskIds.has(t.id)
            || (
              sourceReply.inReplyToSeq > 0
              && t.sourcePostSeq === sourceReply.inReplyToSeq
              && (t.assigneeChatId === effectiveTargetChatId || t.assigneeChatId === sourceReply.chatId || t.blockedOn === effectiveTargetChatId || t.blockedOn === targetPeer.name)
            )
          ),
        )
      }

      // 2. Read proposer's latest board `current` and compute `staleWarning` BEFORE any atomic task transfer mutation (D116 §3).
      const boards = this.groupBoards.list(groupId, peers)
      const proposerBoard = sourceChatId !== undefined
        ? this.groupBoards.read(
            groupId,
            sourceChatId,
            sourceName ?? peers.find(p => p.chatId === sourceChatId)?.name ?? sourceChatId,
            this.registry.get(sourceChatId)?.botId,
          )
        : undefined
      const proposerCurrentEntry = proposerBoard?.entries.find(e => e.kind === 'current' && e.text.trim() !== '')
      const proposerBoardCurrent: GroupHandoffBoardCurrent | undefined = proposerBoard !== undefined
        && proposerCurrentEntry !== undefined
        ? {
            ownerChatId: proposerBoard.chatId,
            ownerName: proposerBoard.authorName,
            current: proposerCurrentEntry.text.trim(),
            updatedAt: proposerCurrentEntry.at || proposerBoard.updatedAt || now,
          }
        : undefined

      const staleReasons: string[] = []
      if (sourceReply !== undefined) {
        if (linkedTask !== undefined && linkedTask.updatedAt > sourceReply.at) {
          staleReasons.push('task-updated')
        }
        if (
          proposerBoard !== undefined
          && proposerBoard.updatedAt !== undefined
          && proposerBoard.updatedAt > sourceReply.at
          && proposerBoard.bytes > 0
        ) {
          staleReasons.push('board-updated')
        }
        if (existingPosts.some(e => e.seq > sourceReply.seq && e.kind === 'reply' && e.chatId === sourceReply.chatId)) {
          staleReasons.push('proposer-replied')
        }
      }
      const staleWarning = staleReasons.length > 0 && sourceReply !== undefined
        ? `来源回复 #${sourceReply.seq} 之后有更新（${staleReasons.join(', ')}），以包内最新任务快照与发起者黑板为准。`
        : undefined

      // 3. Determine Transfer vs Assist (D116 §4) and pre-assemble the EXACT target resource packets
      //    (`handoffResource` + `deltaResource`) BEFORE any task mutation, log write, or wake (D176 M1).
      //    Policy approvals scan this single-source-of-truth assembled packet so room deltas, prior turns,
      //    sibling Bot C messages, and 3rd-path linked tasks can NEVER bypass the high-risk guardrail.
      const isPolicyApproved = input.approvedBy === 'policy'
      const approvalActor: 'user' | 'policy' = isPolicyApproved ? 'policy' : 'user'
      const mode: 'transfer' | 'assist' = linkedTask !== undefined && linkedTask.status !== 'done' && linkedTask.deletedAt === undefined
        ? 'transfer'
        : 'assist'

      const peersByChatId = new Map(peers.map(p => [p.chatId, p]))
      const chainInfo = this.buildHandoffChainInfo(
        existingPosts,
        sourceReply,
        sourceChatId,
        sourceName,
        targetPeer,
        peersByChatId,
      )
      const handoffChain = chainInfo.chatIds

      // Build concise human-readable room post text (NEVER exposing internal `T-N` task id).
      const clipLabel = (s: string, max: number): string => {
        const chars = Array.from(s.trim())
        return chars.length <= max ? chars.join('') : `${chars.slice(0, max).join('')}…`
      }
      const intentText = matchedHandoff?.summary ?? matchedHandoff?.intent ?? (
        sourceReply !== undefined
          ? (extractReplyHandoffProposals(sourceReply.output, sourceReply.chatId, peers).find(p => p.targetChatId === effectiveTargetChatId)?.intent ?? '')
          : (linkedTask !== undefined ? clipLabel(linkedTask.title, 48) : '')
      )
      const structuredProposal: GroupHandoffStructuredProposal | undefined = matchedHandoff?.summary !== undefined && matchedHandoff.summary.trim() !== ''
        ? {
            summary: matchedHandoff.summary.trim(),
            ...(matchedHandoff.context !== undefined && matchedHandoff.context.trim() !== '' ? { context: matchedHandoff.context.trim() } : {}),
            ...(matchedHandoff.deliverable !== undefined && matchedHandoff.deliverable.trim() !== '' ? { deliverable: matchedHandoff.deliverable.trim() } : {}),
          }
        : undefined

      const toTaskSnapshot = (task: GroupTaskRecord): GroupHandoffTaskSnapshot => ({
        id: task.id,
        title: task.title,
        status: task.status,
        version: task.version,
        ...(task.assigneeChatId === undefined ? {} : { assigneeChatId: task.assigneeChatId }),
        ...(task.assigneeName === undefined ? {} : { assigneeName: task.assigneeName }),
        ...(task.notes === undefined ? {} : { notes: task.notes }),
        ...(task.blockedReason === undefined ? {} : { blockedReason: task.blockedReason }),
        ...(task.blockedOn === undefined ? {} : { blockedOn: task.blockedOn }),
        ...(task.outcome === undefined ? {} : { outcome: task.outcome }),
        ...(task.sourcePostSeq === undefined ? {} : { sourcePostSeq: task.sourcePostSeq }),
        updatedByName: task.updatedBy.name,
        updatedAt: task.updatedAt,
      })

      const buildHandoffResourceFor = (packetTask: GroupTaskRecord | undefined): AcpContentBlock => (
        sourceReply !== undefined
          ? buildGroupHandoffResource({
              kind: 'reply',
              group,
              target: targetPeer,
              sourceReply,
              handoffId: activeHandoffId,
              mode,
              approvedBy: approvalActor,
              handoffChain: chainInfo.steps,
              ...(packetTask === undefined ? {} : { linkedTask: toTaskSnapshot(packetTask) }),
              ...(structuredProposal === undefined ? {} : { structuredProposal }),
              ...(proposerBoardCurrent === undefined ? {} : { proposerBoardCurrent }),
              ...(staleWarning === undefined ? {} : { staleWarning, staleReasons }),
            })
          : packetTask !== undefined
            ? buildGroupHandoffResource({
                kind: 'task',
                group,
                target: targetPeer,
                task: toTaskSnapshot(packetTask),
                boardPointers: boards.map(b => ({ chatId: b.chatId, ownerName: b.authorName, bytes: b.bytes })),
                handoffId: activeHandoffId,
                mode,
                approvedBy: approvalActor,
                handoffChain: chainInfo.steps,
                ...(structuredProposal === undefined ? {} : { structuredProposal }),
                ...(proposerBoardCurrent === undefined ? {} : { proposerBoardCurrent }),
                ...(staleWarning === undefined ? {} : { staleWarning, staleReasons }),
              })
            : buildGroupHandoffResource({
                kind: 'proposal',
                group,
                target: targetPeer,
                fromMember: {
                  chatId: sourceChatId ?? '',
                  name: sourceName ?? '未命名成员',
                  ...(sourceChatId !== undefined ? { cwd: peersByChatId.get(sourceChatId)?.cwd } : {}),
                },
                structuredProposal: structuredProposal ?? { summary: intentText || '接手协作事项' },
                boardPointers: boards.map(b => ({ chatId: b.chatId, ownerName: b.authorName, bytes: b.bytes })),
                handoffId: activeHandoffId,
                mode,
                approvedBy: approvalActor,
                handoffChain: chainInfo.steps,
                ...(proposerBoardCurrent === undefined ? {} : { proposerBoardCurrent }),
                ...(staleWarning === undefined ? {} : { staleWarning, staleReasons }),
              })
      )

      // Pre-assemble target's room delta resource from persisted `lastReadRoomSeq` (excluding `sourceReply`
      // and already-attached `linkedTask`). `deltaPosts` depends strictly on `existingPosts`, `cursor`, and
      // `excludeSeqs` (the post/transfer seqs appended below are NOT in `existingPosts`), so this is the exact
      // same `deltaResource` delivered to target Bot B on wake (D176 M1).
      const excludeSeqs = new Set<number>()
      if (sourceReply !== undefined) excludeSeqs.add(sourceReply.seq)
      const deltaCalc = this.computeMemberRoomDelta(
        groupId,
        effectiveTargetChatId,
        existingPosts,
        0,
        excludeSeqs,
      )
      const hasGroupMcp = this.hasLiveGroupMcp(effectiveTargetChatId, targetEntry, groupId)
      const taskSlice = this.groupTasks.buildDeltaSlice(
        groupId,
        effectiveTargetChatId,
        linkedTask === undefined ? undefined : { excludeTaskId: linkedTask.id },
      )
      const boardPreviews = hasGroupMcp
        ? undefined
        : boards
            .filter(b => b.bytes > 0)
            .map(b => ({ owner: b.authorName, preview: b.content.slice(0, 320) }))
      const deltaResource = buildGroupRoomDeltaResource({
        group,
        target: targetPeer,
        peers,
        deltaPosts: deltaCalc.deltaPosts,
        hasGroupMcp,
        taskSlice,
        ...(boardPreviews === undefined || boardPreviews.length === 0 ? {} : { boardPreviews }),
      })

      if (targetIsBusy) {
        throw new GroupHandoffError('target-busy', `member ${targetPeer.name} is busy`, targetPeer.name)
      }

      let attachedTask: GroupTaskRecord | undefined = linkedTask
      let preTransferSnapshot: {
        readonly taskId: string
        readonly transferredVersion: number
        readonly prior: {
          readonly status: GroupTaskRecord['status']
          readonly assigneeChatId?: string
          readonly assigneeName?: string
          readonly blockedReason?: string
          readonly blockedOn?: string
          readonly updatedBy: GroupTaskRecord['updatedBy']
          readonly startedAt?: number
          readonly transferredAt?: number
          readonly transferredFromChatId?: string
          readonly handedOffBy?: string
          readonly handedOffTo?: string
          readonly handedOffAt?: number
        }
      } | undefined
      let transferSystemSeq: number | undefined
      if (mode === 'transfer' && linkedTask !== undefined) {
        const priorTask = linkedTask
        const transferred = this.groupTasks.transferOwnershipOnHandoff(
          groupId,
          priorTask.id,
          priorTask.version,
          targetPeer,
          isPolicyApproved ? '策略' : '用户',
        )
        attachedTask = transferred.task
        preTransferSnapshot = {
          taskId: priorTask.id,
          transferredVersion: transferred.task.version,
          prior: {
            status: priorTask.status,
            ...(priorTask.assigneeChatId === undefined ? {} : { assigneeChatId: priorTask.assigneeChatId }),
            ...(priorTask.assigneeName === undefined ? {} : { assigneeName: priorTask.assigneeName }),
            ...(priorTask.blockedReason === undefined ? {} : { blockedReason: priorTask.blockedReason }),
            ...(priorTask.blockedOn === undefined ? {} : { blockedOn: priorTask.blockedOn }),
            updatedBy: priorTask.updatedBy,
            ...(priorTask.startedAt === undefined ? {} : { startedAt: priorTask.startedAt }),
            ...(priorTask.transferredAt === undefined ? {} : { transferredAt: priorTask.transferredAt }),
            ...(priorTask.transferredFromChatId === undefined ? {} : { transferredFromChatId: priorTask.transferredFromChatId }),
            ...(priorTask.handedOffBy === undefined ? {} : { handedOffBy: priorTask.handedOffBy }),
            ...(priorTask.handedOffTo === undefined ? {} : { handedOffTo: priorTask.handedOffTo }),
            ...(priorTask.handedOffAt === undefined ? {} : { handedOffAt: priorTask.handedOffAt }),
          },
        }
        const prevOwnerName = transferred.previousAssigneeName ?? sourceName
        const sysNotice = this.groupLog.append(groupId, {
          kind: 'system',
          at: now,
          event: 'task-transferred',
          chatId: effectiveTargetChatId,
          authorName: targetPeer.name,
          taskId: attachedTask.id,
          ...(transferred.previousAssigneeChatId === undefined ? {} : { previousAssigneeChatId: transferred.previousAssigneeChatId }),
          ...(prevOwnerName === undefined ? {} : { previousAssigneeName: prevOwnerName }),
          summary: isPolicyApproved
            ? `${attachedTask.id}（${attachedTask.title}）已按策略移交给 ${targetPeer.name}`
            : `${attachedTask.id}（${attachedTask.title}）已由用户移交给 ${targetPeer.name}`,
        })
        transferSystemSeq = sysNotice.seq
      }

      // D185 (revises D175 L2): Track consecutive automatic hops since the last human checkpoint.
      // Policy approvals advance `hops` (`1..maxAutoHops`); human manual approvals (`by: 'user'`)
      // act as an explicit human checkpoint and omit `hops` so the next autonomous segment starts at 0.
      const priorAutoHops = isPolicyApproved && sourceChatId !== undefined
        ? this.computeTurnHandoffChainContext(groupId, sourceChatId, attachedTask?.id ?? effectiveTaskId, sourceReply).hopCount
        : 0
      const baseAutoHops = isPolicyApproved ? Math.max(matchedHandoff?.hopCount ?? 0, priorAutoHops) : 0
      const policyHops = isPolicyApproved ? baseAutoHops + 1 : undefined
      const policyMaxHops = isPolicyApproved
        ? (input.maxAutoHops ?? group.maxAutoHops ?? GROUP_MAX_AUTO_HOPS_DEFAULT)
        : undefined
      const handoffMeta: GroupHandoffMeta = {
        handoffId: activeHandoffId,
        ...(sourceReply !== undefined ? { sourceReplySeq: sourceReply.seq } : {}),
        ...(attachedTask !== undefined ? { taskId: attachedTask.id } : {}),
        ...(sourceChatId !== undefined ? { fromChatId: sourceChatId } : {}),
        ...(sourceName !== undefined ? { fromName: sourceName } : {}),
        targetChatId: effectiveTargetChatId,
        approvedAt: now,
        by: isPolicyApproved ? 'policy' : 'user',
        ...(isPolicyApproved && input.policyId !== undefined && input.policyId !== '' ? { policyId: input.policyId } : {}),
        ...(policyHops !== undefined ? { hops: policyHops } : {}),
        ...(policyMaxHops !== undefined ? { maxAutoHops: policyMaxHops } : {}),
      }

      const policyHopBadge = policyMaxHops === GROUP_MAX_AUTO_HOPS_UNLIMITED
        ? `第 ${policyHops} 跳`
        : `第 ${policyHops}/${policyMaxHops} 跳`
      const postDisplayText = isPolicyApproved
        ? `已按策略自动交接：${sourceName ?? '成员'} → ${targetPeer.name}（${policyHopBadge}）${intentText !== '' ? `：${clipLabel(intentText, 48)}` : ''}`
        : sourceReply !== undefined
          ? (intentText !== '' ? `→ 已交接给 ${targetPeer.name}：${intentText}` : `→ 已交接给 ${targetPeer.name}`)
          : attachedTask !== undefined
            ? `→ 已交接「${clipLabel(attachedTask.title, 24)}」给 ${targetPeer.name}`
            : (intentText !== '' ? `→ 已交接给 ${targetPeer.name}：${clipLabel(intentText, 48)}` : `→ 已交接给 ${targetPeer.name}`)

      // 5. Finalize nonce-fenced handoff packet (refreshing task version/assignee on transfer)
      //    and build host-trusted prompt header (zero untrusted prose in header!).
      const taskPulse = this.groupTasks.summarizePulse(groupId, effectiveTargetChatId)
      const handoffResource = buildHandoffResourceFor(attachedTask)
      const trustedChainNames = chainInfo.chatIds.length > 0
        ? chainInfo.chatIds.map(id => this.trustedNameForMember(id))
        : chainInfo.names
      const targetBackendSpec = this.backendFor(targetEntry)
      const codexGroupMcpReminder = targetBackendSpec.protocol === 'codex' && this.hasLiveGroupMcp(effectiveTargetChatId, targetEntry, groupId)
      const handoffPrompt = sourceReply !== undefined
        ? buildGroupHandoffPrompt({
            kind: 'reply',
            fromName: this.trustedNameForMember(sourceReply.chatId),
            sourceReplySeq: sourceReply.seq,
            groupName: group.name,
            handoffId: activeHandoffId,
            mode,
            approvedBy: approvalActor,
            ...(attachedTask === undefined ? {} : { taskId: attachedTask.id }),
            handoffChainNames: trustedChainNames,
            ...(staleWarning === undefined ? {} : { staleWarning }),
            taskPulse,
            ...(codexGroupMcpReminder ? { codexGroupMcpReminder: true } : {}),
          })
        : attachedTask !== undefined
          ? buildGroupHandoffPrompt({
              kind: 'task',
              taskId: attachedTask.id,
              assignedBy: attachedTask.updatedBy.kind === 'bot'
                ? this.trustedNameForMember(attachedTask.updatedBy.chatId)
                : attachedTask.updatedBy.name,
              groupName: group.name,
              handoffId: activeHandoffId,
              mode,
              approvedBy: approvalActor,
              handoffChainNames: trustedChainNames,
              ...(staleWarning === undefined ? {} : { staleWarning }),
              taskPulse,
              ...(codexGroupMcpReminder ? { codexGroupMcpReminder: true } : {}),
            })
          : buildGroupHandoffPrompt({
              kind: 'proposal',
              fromName: sourceChatId !== undefined ? this.trustedNameForMember(sourceChatId) : (sourceName ?? '未命名成员'),
              groupName: group.name,
              handoffId: activeHandoffId,
              mode,
              approvedBy: approvalActor,
              handoffChainNames: trustedChainNames,
              ...(staleWarning === undefined ? {} : { staleWarning }),
              taskPulse,
              ...(codexGroupMcpReminder ? { codexGroupMcpReminder: true } : {}),
            })

      // D134: Persist approved handoff trace as `kind: 'system'` (NEVER `kind: 'post', author: 'user'`) so
      // Bot-authored handoff summaries are attributed to system rather than the human user in peer room deltas.
      const post = this.groupLog.append(groupId, {
        kind: 'system',
        at: now,
        event: 'handoff-approved',
        chatId: effectiveTargetChatId,
        authorName: targetPeer.name,
        ...(attachedTask === undefined ? {} : { taskId: attachedTask.id }),
        summary: postDisplayText,
        handoff: handoffMeta,
        handoffChain,
      }) as GroupSystemNotice

      // Append authoritative `approved` handoff event (outcome starts `pending`, updated to `completed`/`failed` on settle).
      this.appendGroupHandoffSafe(groupId, {
        kind: 'handoff',
        at: now,
        handoffId: activeHandoffId,
        state: 'approved',
        ...(sourceReply !== undefined ? { sourceReplySeq: sourceReply.seq } : {}),
        ...(attachedTask !== undefined ? { taskId: attachedTask.id } : {}),
        ...(sourceChatId !== undefined ? { fromChatId: sourceChatId } : {}),
        ...(sourceName !== undefined ? { fromName: sourceName } : {}),
        targetChatId: effectiveTargetChatId,
        targetName: targetPeer.name,
        ...(matchedHandoff === undefined ? { intent: intentText } : {}),
        approvedPostSeq: post.seq,
        outcome: 'pending',
        approvalMode: isPolicyApproved ? 'auto-policy' : 'manual',
        ...(isPolicyApproved && input.policyId !== undefined && input.policyId !== '' ? { policyId: input.policyId } : {}),
        resolvedBy: isPolicyApproved ? 'policy' : 'user',
        reason: isPolicyApproved ? 'policy-approved' : (isManualOverride ? 'user-manual-approved' : 'user-approved'),
      })

      const readMaxSeq = Math.max(deltaCalc.readMaxSeq, post.seq, transferSystemSeq ?? 0)

      const startedAt = Date.now()
      this.activeRoomPostSeqByChat.set(effectiveTargetChatId, post.seq)
      this.turnActivitiesByChat.delete(effectiveTargetChatId)
      this.turnProposedHandoffsByChat.delete(effectiveTargetChatId)
      const rulesResource = this.maybeGroupRulesFallbackResource(
        group,
        targetEntry,
        peers,
        hasGroupMcp,
        this.groupTasks.summarizePulse(groupId, effectiveTargetChatId),
      )
      const contextResources = [
        ...(rulesResource === undefined ? [] : [rulesResource]),
        handoffResource,
        ...(deltaResource === undefined ? [] : [deltaResource]),
      ]
      // D116 §2: Approved handoff reply lives at the chronological tail (`post.seq`), NOT tucked under an ancient post block.
      const wake = this.send(effectiveTargetChatId, handoffPrompt, signal, {
        groupId,
        inReplyToSeq: post.seq,
        ...(sourceName === undefined ? {} : { handoffFromName: sourceName }),
        handoffRootPostSeq: post.seq,
        contextResources,
        deferQueueDrain: true,
      })
        .then(result => {
          const activities = this.takeTurnActivities(effectiveTargetChatId)
          this.activeRoomPostSeqByChat.delete(effectiveTargetChatId)
          if (this.registry.getGroup(groupId) === undefined) return
          if (result.stopReason === 'completed') {
            this.groupCursors.set(groupId, effectiveTargetChatId, readMaxSeq)
          }
          const turnEntries = this.turnLog.read(effectiveTargetChatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          const settledAt = Date.now()
          const savedReply = this.appendGroupReplySafe(groupId, {
            kind: 'reply',
            at: settledAt,
            inReplyToSeq: post.seq,
            chatId: effectiveTargetChatId,
            ...(targetEntry.botId === undefined ? {} : { botId: targetEntry.botId }),
            authorName: targetPeer.name,
            cwd: targetEntry.cwd,
            turnSeq,
            output: result.output,
            ...(result.finalText === undefined ? {} : { finalText: result.finalText }),
            stopReason: result.stopReason,
            durationMs: Math.max(0, settledAt - startedAt),
            ...(result.stopReason === 'error' ? { error: result.failureKind ?? 'error' } : {}),
            ...(activities.length > 0 ? { activities } : {}),
            ...(result.changedFiles !== undefined && result.changedFiles.length > 0 ? { changedFiles: result.changedFiles } : {}),
            ...(result.toolCallCount !== undefined && result.toolCallCount > 0 ? { toolCallCount: result.toolCallCount } : {}),
            ...(result.usage === undefined ? {} : { usage: result.usage }),
            ...(result.compacted === true ? { compacted: true as const } : {}),
            ...(result.freshSession ? { freshSession: true as const } : {}),
            handoff: handoffMeta,
            handoffChain,
          })
          // D116 #15: Record exact execution outcome so failures never misreport "已交接".
          this.appendGroupHandoffSafe(groupId, {
            kind: 'handoff',
            at: settledAt,
            handoffId: activeHandoffId,
            state: 'approved',
            outcome: result.stopReason === 'completed' ? 'completed' : 'failed',
            ...(savedReply === undefined ? {} : { outcomeReplySeq: savedReply.seq }),
          })
        })
        .catch((wakeError: unknown) => {
          const activities = this.takeTurnActivities(effectiveTargetChatId)
          this.activeRoomPostSeqByChat.delete(effectiveTargetChatId)
          if (this.registry.getGroup(groupId) === undefined) return
          const turnEntries = this.turnLog.read(effectiveTargetChatId)
          const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
          const turnSeq = lastTurn?.seq ?? 0
          const settledAt = Date.now()
          const errorDetails = classifyStartErrorDetails(
            wakeError,
            wakeError instanceof AcpConnectionError ? wakeError.stage : undefined,
          )
          const savedReply = this.appendGroupReplySafe(groupId, {
            kind: 'reply',
            at: settledAt,
            inReplyToSeq: post.seq,
            chatId: effectiveTargetChatId,
            ...(targetEntry.botId === undefined ? {} : { botId: targetEntry.botId }),
            authorName: targetPeer.name,
            cwd: targetEntry.cwd,
            turnSeq,
            output: '',
            stopReason: 'error',
            durationMs: Math.max(0, settledAt - startedAt),
            error: 'turn-failed',
            errorDetails,
            ...(activities.length > 0 ? { activities } : {}),
            handoff: handoffMeta,
            handoffChain,
          })
          if (isPolicyApproved) {
            // D174 Mutation ⑨ + D175 M1 + D176 L4: Policy auto-handoff failed during wake -> revert task ownership transfer
            // (guarded by version), roll handoff back to `pending` so user sees & can manually approve it in "待你拍板",
            // and record a Tier-2 notice in "需要你知道" (explicitly noting if version conflict left task on target).
            let revertConflict = false
            if (preTransferSnapshot !== undefined) {
              const reverted = this.groupTasks.revertHandoffTransfer(
                groupId,
                preTransferSnapshot.taskId,
                preTransferSnapshot.transferredVersion,
                preTransferSnapshot.prior,
              )
              if (!reverted) revertConflict = true
            }
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: settledAt,
              handoffId: activeHandoffId,
              state: 'pending',
              approvalMode: 'manual',
            })
            const fromBotId = sourceChatId === undefined ? undefined : this.registry.get(sourceChatId)?.botId
            const toBotId = targetEntry.botId
            const baseSummary = errorDetails.detail || '唤醒失败，已退回待你拍板'
            const noticeSummary = revertConflict
              ? `${baseSummary}（任务已被修改，仍在 ${targetPeer.name} 名下）`
              : baseSummary
            this.recordAutoHandoffFailureNotice(groupId, {
              id: `auto-fail:${activeHandoffId}:${settledAt}`,
              kind: 'auto-handoff-failed',
              at: settledAt,
              chatId: effectiveTargetChatId,
              authorName: `${sourceName ?? '成员'} → ${targetPeer.name}`,
              summary: noticeSummary,
              ...(savedReply === undefined ? {} : { postSeq: savedReply.seq }),
              handoffId: activeHandoffId,
              ...(input.policyId === undefined ? {} : { policyId: input.policyId }),
              ...(fromBotId === undefined ? {} : { fromBotId }),
              ...(toBotId === undefined ? {} : { toBotId }),
            })
          } else {
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: settledAt,
              handoffId: activeHandoffId,
              state: 'approved',
              outcome: 'failed',
              ...(savedReply === undefined ? {} : { outcomeReplySeq: savedReply.seq }),
            })
          }
        })
        .finally(() => {
          this.flushDeferredQueueDrain(effectiveTargetChatId)
        })

      const updatedHandoff = this.reconcileGroupHandoffs(groupId, now).find(h => h.handoffId === activeHandoffId)
      return { post, ...(updatedHandoff === undefined ? {} : { handoff: updatedHandoff }), alreadyApproved: false, wake }
    } finally {
      this.handoffApprovalClaims.delete(activeHandoffId)
    }
  }

  /**
   * Retry ONE failed Bot reply in a Group Room (D100 Round-2 P0 #1):
   * - Targets ONLY `chatId` directly — NEVER re-parses `@mentions` and NEVER wakes/steers sibling bots from the original post.
   * - Does NOT append a duplicate user `post` entry into `groups/<groupId>.jsonl`.
   * - Rejects via `assertSendable(chatId)` when that Bot is already running or changing settings.
   */
  retryGroupReply(
    groupId: string,
    chatId: string,
    replySeq: number,
    options: { readonly signal?: AbortSignal } = {},
  ): GroupRetryResult {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    if (!group.members.some(m => m.chatId === chatId)) {
      throw new Error(`acp-resume: chat ${chatId} is not a member of group ${groupId}`)
    }
    const entry = this.registry.get(chatId)
    if (entry === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)

    const existingPosts = this.groupLog.read(groupId)
    const failedReply = existingPosts.find(
      (item): item is GroupReplyPost => item.kind === 'reply' && item.seq === replySeq && item.chatId === chatId,
    )
    if (failedReply === undefined || failedReply.stopReason !== 'error') {
      throw new Error(`acp-resume: reply #${replySeq} is not a retryable failed reply for ${chatId}`)
    }
    const origEntry = existingPosts.find(
      (item): item is GroupUserPost | GroupSystemNotice =>
        item.seq === failedReply.inReplyToSeq
        && (item.kind === 'post' || (item.kind === 'system' && item.event === 'handoff-approved')),
    )
    const origText = origEntry === undefined
      ? ''
      : origEntry.kind === 'post'
        ? origEntry.text
        : (origEntry.summary ?? '')
    const origImages = origEntry?.kind === 'post' ? origEntry.images : undefined
    const origFiles = origEntry?.kind === 'post' ? origEntry.files : undefined
    if (origEntry === undefined || (origText.trim() === '' && (origImages === undefined || origImages.length === 0))) {
      throw new Error(`acp-resume: original post #${failedReply.inReplyToSeq} is no longer available for retry`)
    }
    const alreadySucceeded = existingPosts.some(
      item => item.kind === 'reply' && item.chatId === chatId && item.inReplyToSeq === origEntry.seq && item.stopReason === 'completed',
    )
    if (alreadySucceeded) {
      throw new Error(`acp-resume: post #${origEntry.seq} already has a completed reply from ${chatId}`)
    }

    this.assertSendable(chatId)
    if (origImages !== undefined && origImages.length > 0) {
      const backendName = this.backendName(entry)
      if (!this.supportsImagesFor(entry)) {
        throw new GroupImageUnsupportedBackendError(chatId, backendName, this.displayNameForMember(entry))
      }
    }
    if (origFiles !== undefined && origFiles.length > 0) {
      const backendName = this.backendName(entry)
      if (!this.supportsFilesFor(entry)) {
        throw new GroupFileUnsupportedBackendError(chatId, backendName, this.displayNameForMember(entry))
      }
    }

    const peers = this.buildGroupPeers(group)
    const targetPeer = peers.find(p => p.chatId === chatId)
    if (targetPeer === undefined) throw new Error(`acp-resume: unknown member ${chatId}`)

    // D116 §3: Room delta since this member's persisted `lastReadRoomSeq` (fallback once to last reply), excluding origEntry & failed reply.
    const { deltaPosts, readMaxSeq } = this.computeMemberRoomDelta(
      groupId,
      chatId,
      existingPosts,
      origEntry.seq,
      new Set([origEntry.seq, replySeq]),
    )

    const hasGroupMcp = this.hasLiveGroupMcp(chatId, entry, groupId)
    const taskPulse = this.groupTasks.summarizePulse(groupId, chatId)
    const retryBackendSpec = this.backendFor(entry)
    const turnHeaderResource = buildGroupTurnHeaderResource(
      groupId,
      taskPulse,
      undefined,
      undefined,
      undefined,
      hasGroupMcp,
      retryBackendSpec.protocol === 'codex' && hasGroupMcp,
    )
    const taskSlice = this.groupTasks.buildDeltaSlice(groupId, chatId)
    const boardPreviews = hasGroupMcp
      ? undefined
      : this.groupBoards.list(groupId, peers)
          .filter(b => b.bytes > 0)
          .map(b => ({ owner: b.authorName, preview: b.content.slice(0, 320) }))
    const deltaResource = buildGroupRoomDeltaResource({
      group,
      target: targetPeer,
      peers,
      deltaPosts,
      hasGroupMcp,
      taskSlice,
      ...(boardPreviews === undefined || boardPreviews.length === 0 ? {} : { boardPreviews }),
    })
    const rulesResource = this.maybeGroupRulesFallbackResource(group, entry, peers, hasGroupMcp, taskPulse)
    const contextResources = [
      ...(rulesResource === undefined ? [] : [rulesResource]),
      turnHeaderResource,
      ...(deltaResource === undefined ? [] : [deltaResource]),
    ]

    const retryImages = this.loadGroupImageBlocks(groupId, origImages)
    const retryFiles = this.loadGroupFileBlocks(groupId, origFiles)
    const startedAt = Date.now()
    this.activeRoomPostSeqByChat.set(chatId, origEntry.seq)
    this.turnActivitiesByChat.delete(chatId)
    this.turnProposedHandoffsByChat.delete(chatId)
    const wake = this.send(chatId, origText, options.signal, {
      groupId,
      inReplyToSeq: origEntry.seq,
      contextResources,
      deferQueueDrain: true,
      ...(retryImages.blocks.length > 0 ? { imageBlocks: retryImages.blocks } : {}),
      ...(retryFiles.blocks.length > 0 ? { fileBlocks: retryFiles.blocks } : {}),
    })
      .then(result => {
        const activities = this.takeTurnActivities(chatId)
        this.activeRoomPostSeqByChat.delete(chatId)
        if (this.registry.getGroup(groupId) === undefined) return
        if (result.stopReason === 'completed') {
          this.groupCursors.set(groupId, chatId, readMaxSeq)
        }
        const turnEntries = this.turnLog.read(chatId)
        const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
        const turnSeq = lastTurn?.seq ?? 0
        const now = Date.now()
        this.appendGroupReplySafe(groupId, {
          kind: 'reply',
          at: now,
          inReplyToSeq: origEntry.seq,
          chatId,
          ...(entry.botId === undefined ? {} : { botId: entry.botId }),
          authorName: targetPeer.name,
          cwd: entry.cwd,
          turnSeq,
          output: result.output,
          ...(result.finalText === undefined ? {} : { finalText: result.finalText }),
          stopReason: result.stopReason,
          durationMs: Math.max(0, now - startedAt),
          ...(result.stopReason === 'error' ? { error: result.failureKind ?? 'error' } : {}),
          ...(activities.length > 0 ? { activities } : {}),
          ...(result.changedFiles !== undefined && result.changedFiles.length > 0 ? { changedFiles: result.changedFiles } : {}),
          ...(result.toolCallCount !== undefined && result.toolCallCount > 0 ? { toolCallCount: result.toolCallCount } : {}),
          ...(result.usage === undefined ? {} : { usage: result.usage }),
          ...(result.compacted === true ? { compacted: true as const } : {}),
          ...(result.freshSession ? { freshSession: true as const } : {}),
          ...(origEntry.handoff === undefined ? {} : { handoff: origEntry.handoff }),
          ...(origEntry.handoffChain === undefined ? {} : { handoffChain: origEntry.handoffChain }),
        })
      })
      .catch((error: unknown) => {
        const activities = this.takeTurnActivities(chatId)
        this.activeRoomPostSeqByChat.delete(chatId)
        if (this.registry.getGroup(groupId) === undefined) return
        const turnEntries = this.turnLog.read(chatId)
        const lastTurn = [...turnEntries].reverse().find(e => e.kind === 'turn')
        const turnSeq = lastTurn?.seq ?? 0
        const now = Date.now()
        const connErr = error instanceof AcpConnectionError
          ? error
          : (error instanceof Error && error.cause instanceof AcpConnectionError ? error.cause : undefined)
        const errorDetails = classifyStartErrorDetails(error, connErr?.stage)
        this.appendGroupReplySafe(groupId, {
          kind: 'reply',
          at: now,
          inReplyToSeq: origEntry.seq,
          chatId,
          ...(entry.botId === undefined ? {} : { botId: entry.botId }),
          authorName: targetPeer.name,
          cwd: entry.cwd,
          turnSeq,
          output: '',
          stopReason: 'error',
          durationMs: Math.max(0, now - startedAt),
          error: errorDetails.reason === 'start-failed' ? 'turn-failed' : errorDetails.reason,
          errorDetails,
          ...(activities.length > 0 ? { activities } : {}),
        })
      })
      .finally(() => {
        this.flushDeferredQueueDrain(chatId)
      })

    return { retriedChatId: chatId, inReplyToSeq: origEntry.seq, wake }
  }

  /** Consume and clear a pending room-steered reply attachment on `chat` (avoids TS CFA narrowing across await). */
  private takeSteeredGroupReply(chat: LiveChat): LiveChat['steeredGroupReply'] {
    const pending = chat.steeredGroupReply
    chat.steeredGroupReply = undefined
    return pending
  }

  /** Append one event-sourced handoff record with D18 log-failure containment. */
  private appendGroupHandoffSafe(groupId: string, entry: Omit<import('./bot-group-store.js').GroupHandoffEvent, 'seq'>): void {
    try {
      this.groupLog.append(groupId, entry)
    } catch (error: unknown) {
      this.opts.onWarn?.(`acp-resume: failed to write group handoff event for ${groupId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Append one group reply with D18 log-failure containment, then materialize any completed handoff proposals (D116). */
  private appendGroupReplySafe(groupId: string, entry: Omit<GroupReplyPost, 'seq'>): GroupReplyPost | undefined {
    try {
      // D116 R1-b: Stamp pre-1.9.10 migration watermark BEFORE appending native 1.9.10+ replies so
      // runtime-skipped replies (e.g. duplicate-name ambiguity) are NEVER backfilled after restart.
      this.reconcileGroupHandoffs(groupId, entry.at)
      const saved = this.groupLog.append(groupId, entry) as GroupReplyPost
      const turnToolProposals = this.takeTurnProposedHandoffs(saved.chatId)
      const toolProposedTargets = new Set<string>()
      if (turnToolProposals.length > 0) {
        const currentProjected = this.reconcileGroupHandoffs(groupId, saved.at)
        for (const item of turnToolProposals) {
          toolProposedTargets.add(item.targetChatId)
          const live = currentProjected.find(h => h.handoffId === item.handoffId)
          if (live !== undefined && live.state === 'pending' && live.sourceReplySeq === undefined) {
            this.appendGroupHandoffSafe(groupId, {
              kind: 'handoff',
              at: saved.at,
              handoffId: item.handoffId,
              state: 'pending',
              sourceReplySeq: saved.seq,
            })
          }
        }
      }
      this.recordReplyHandoffProposals(groupId, saved, toolProposedTargets)
      if (saved.stopReason === 'completed') {
        // D116 H1: Conservatively supersede any older pending handoffs from this same source member
        // (`sourceReplySeq < saved.seq`) now that the author has continued handling the thread.
        this.supersedePendingHandoffsFromSource(groupId, saved.chatId, saved.seq, saved.authorName, saved.at)
        // D174: Evaluate auto-when-viewing policies ONLY after the source Bot settles cleanly (`completed`).
        if (turnToolProposals.length > 0) {
          this.evaluateAutoApproveForSettledTurn(groupId, saved, turnToolProposals)
        }
      }
      return saved
    } catch (error: unknown) {
      this.opts.onWarn?.(`acp-resume: failed to write group reply for ${groupId}: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** Refresh protocol-level group membership context across all affected ACP & Codex members without interrupting in-flight turns (D100 A4 / Round-2 #3 / D206). */
  private refreshGroupMembersContext(chatIds: readonly string[], options?: { readonly revokeNow?: boolean }): void {
    const revokeNow = options?.revokeNow === true
    const seen = new Set<string>()
    for (const chatId of chatIds) {
      if (seen.has(chatId)) continue
      seen.add(chatId)
      const entry = this.registry.get(chatId)
      const isCodex = entry !== undefined && this.backends.get(this.backendName(entry))?.protocol === 'codex'
      if (isCodex) {
        // D206: Removed/dissolved Codex members must immediately revoke their group MCP token and recycle their process;
        // standalone Codex chats joining a group for the first time also recycle to mount `-c mcp_servers.dsh_group_context.*`.
        const needsMcpMount = !revokeNow
          && this.opts.mainContextBridge !== undefined
          && !this.opts.mainContextBridge.hasTokenKind(chatId, 'group')
        if (revokeNow || needsMcpMount) {
          this.scheduleMcpRefresh(chatId, { revokeNow })
          continue
        }
        const live = this.live.get(chatId)
        if (live === undefined || live.closing !== undefined) continue
        if (live.busy || this.starting.has(chatId)) {
          this.dirtyCodexContextChats.add(chatId)
          continue
        }
        this.injectCodexGroupContext(chatId, live)
      } else {
        this.scheduleMcpRefresh(chatId, { revokeNow })
      }
    }
  }

  /** Push updated trusted group membership into an idle Codex thread via `thread/inject_items` (D100 A4). */
  private injectCodexGroupContext(chatId: string, chat: LiveChat): void {
    if (chat.conn.injectDeveloperContext === undefined || chat.conn.processSettled) return
    const summary = this.codexGroupDeveloperSummary(chatId)
    if (summary === undefined) return
    void chat.conn.injectDeveloperContext(summary).then(() => {
      this.codexInjectedSummaryByChat.set(chatId, summary)
    }, (error: unknown) => {
      this.report(error)
    })
  }

  /** Build Codex developer-role summary for a group member (or departure notice when removed). */
  private codexGroupDeveloperSummary(chatId: string): string | undefined {
    const group = this.registry.groupOfChat(chatId)
    if (group === undefined) {
      return 'ACP Group Context Update: You are no longer a member of any ACP workbench group.'
    }
    const peers = this.buildGroupPeers(group)
    const hasGroupMcp = this.opts.mainContextBridge !== undefined && !this.groupContextFallbackChats.has(chatId)
    return buildGroupTrustedSummary({
      groupId: group.id,
      groupName: group.name,
      ...(group.defaultCwd === undefined ? {} : { defaultCwd: group.defaultCwd }),
      selfChatId: chatId,
      peers,
      hasGroupMcp,
      toolNaming: 'bare',
    })
  }

  /**
   * Hot-swap group MCP attachment when a chat joins/leaves a group or its group membership changes (D100 / Round-2 #3):
   * - When `revokeNow === true` (removed member or dissolved group): immediately revokes the bridge token so removed members lose access at once.
   * - When `revokeNow !== true` (remaining member during a roster change): if `starting` or `live.busy`, keeps the current token valid until the in-flight turn finishes (`dirtyMcpChats` releases & rotates on settle).
   * - If live and idle, immediately revokes and silently closes so the next turn reconnects via `session/load` with the updated MCP scope & instructions.
   */
  private scheduleMcpRefresh(chatId: string, options?: { readonly revokeNow?: boolean }): void {
    const revokeNow = options?.revokeNow === true
    if (revokeNow) {
      this.opts.mainContextBridge?.revokeGroup(chatId)
      this.codexInjectedSummaryByChat.delete(chatId)
    }
    this.groupContextFallbackChats.delete(chatId)
    if (this.starting.has(chatId)) {
      this.dirtyMcpChats.add(chatId)
      return
    }
    const live = this.live.get(chatId)
    if (live === undefined || live.closing !== undefined) {
      if (!revokeNow) this.opts.mainContextBridge?.revoke(chatId)
      return
    }
    if (live.busy) {
      this.dirtyMcpChats.add(chatId)
      return
    }
    // D110 B2 / D117 Phase 3b: if a remaining idle member has an open uncapped out-of-turn window OR launched a
    // background/daemon task in its last turn, keep its token & process alive and defer close to idle/cap!
    // Never reset an already-running idle timer here; only arm one if absent (so preserved chats never hang forever).
    if (!revokeNow && (this.hasOpenOutOfTurnWindow(live) || (live.hasBackgroundWorkFlag === true && live.outOfTurnCapHit !== true))) {
      this.dirtyMcpChats.add(chatId)
      if (live.idleTimer === undefined) this.armIdle(live)
      return
    }
    if (!revokeNow) {
      this.opts.mainContextBridge?.revoke(chatId)
    }
    this.dirtyMcpChats.delete(chatId)
    this.clearDirtyMcpTimer(live)
    void this.close(chatId, { eofGraceMs: FAST_IDLE_MCP_REFRESH_EOF_GRACE_MS }).catch((error: unknown) => { this.report(error) })
  }

  /**
   * User-configured trusted name for a group member (D122 / D126 2.1.1):
   * uses ONLY user-authored Bot profile name -> user-authored `entry.label` -> backend id or `'未命名成员'`.
   * NEVER falls back to backend-reported session `title` (`titleFor`) so untrusted model/backend titles
   * can NEVER enter trusted turn-header lines or handoff lead prompts.
   */
  private trustedNameForMember(chatId: string | undefined): string {
    if (chatId === undefined || chatId === '') return '未命名成员'
    const entry = this.registry.get(chatId)
    if (entry === undefined) return '未命名成员'
    if (entry.botId !== undefined) {
      const bot = this.registry.getBot(entry.botId)
      if (bot !== undefined && bot.name.trim() !== '') return bot.name.trim()
    }
    if (typeof entry.label === 'string' && entry.label.trim() !== '') return entry.label.trim()
    const backend = this.backendName(entry)
    return backend !== '' ? backend : '未命名成员'
  }

  /**
   * Single source of truth for a group member's canonical display name (D100 Round-4):
   * uses Bot profile name -> user label -> live backend-reported session title (`titleFor`) -> chatId.
   * Shared by both server-side `@` mention parsing (`buildGroupPeers`) and panel projections (`projectGroup`).
   * Trusted prompt layers MUST call `trustedNameForMember` instead so backend titles never enter trusted headers.
   */
  private displayNameForMember(entry: RegistryEntry): string {
    if (entry.botId !== undefined) {
      const bot = this.registry.getBot(entry.botId)
      if (bot !== undefined && bot.name.trim() !== '') return bot.name
    }
    if (typeof entry.label === 'string' && entry.label.trim() !== '') return entry.label.trim()
    const title = this.titleFor(entry.chatId, entry)
    if (title !== undefined && title.trim() !== '') return title.trim()
    return entry.chatId
  }

  /** Memory-only projection attaching server-computed `displayName`, `blockedTaskCount`, `pendingHandoffCount`, `pendingUserAskCount`, `decisionCount`, and `attentionCount` (never persisted to `registry.json`). */
  projectGroup(group: GroupRecord): GroupRecord {
    const taskSnap = this.groupTasks.snapshot(group.id)
    const allTasks = [...taskSnap.active, ...taskSnap.deleted]
    const handoffs = this.reconcileGroupHandoffs(group.id)
    const pendingHandoffs = handoffs.filter(h => h.state === 'pending')
    const userAsks = this.reconcileGroupUserAsks(group.id)
    const pendingUserAsks = userAsks.filter(a => a.state === 'pending')
    const deletedTaskIds = new Set(
      allTasks
        .filter(t => t.deletedAt !== undefined)
        .map(t => t.id),
    )
    const activeExpiredHandoffs = handoffs.filter(
      h => h.state === 'expired' && (h.taskId === undefined || h.taskId === '' || !deletedTaskIds.has(h.taskId)),
    )
    // D149 Scheme A + D150 + D151: "待你拍板" (`decisionCount`) counts actionable handoff proposals (`pending` +
    // non-deleted `expired`) PLUS pending Bot `ask_user` prompts awaiting human reply.
    const blocked = taskSnap.active.filter(t => t.status === 'blocked' && !isTaskBlockedOnPrerequisite(t, allTasks)).length
    const decisionCount = pendingHandoffs.length + activeExpiredHandoffs.length + pendingUserAsks.length
    // D210: Routine `auto-handoff` notices are retired from "需要你知道"; the filter is retained only for historical compatibility.
    const attentionCount = this.projectGroupAttentionNotices(group.id, handoffs).filter(n => n.kind !== 'auto-handoff').length
    const entries = this.groupLog.read(group.id)
    const dismissedIds = collectDismissedAttentionIds(entries)
    // D211 (user follow-up): Replies that handed the baton to another Bot (`approved` or `pending` handoff)
    // are intermediate relay steps (or already in "待你拍板"), NOT terminal completions awaiting human review.
    const handedOffReplySeqs = new Set<number>()
    for (const h of handoffs) {
      if (h.sourceReplySeq !== undefined && (h.state === 'approved' || h.state === 'pending')) {
        handedOffReplySeqs.add(h.sourceReplySeq)
      }
    }
    const memberSet = new Set(group.members.map(m => m.chatId))
    const latestReplyByChat = new Map<string, GroupReplyPost>()
    let latestReplySeq = 0
    for (const entry of entries) {
      if (entry.kind === 'reply') {
        if (entry.seq > latestReplySeq) latestReplySeq = entry.seq
        if (memberSet.has(entry.chatId)) latestReplyByChat.set(entry.chatId, entry)
      }
    }
    return {
      ...group,
      ...(blocked > 0 ? { blockedTaskCount: blocked } : {}),
      ...(pendingHandoffs.length > 0 ? { pendingHandoffCount: pendingHandoffs.length } : {}),
      ...(pendingUserAsks.length > 0 ? { pendingUserAskCount: pendingUserAsks.length } : {}),
      decisionCount,
      ...(attentionCount > 0 ? { attentionCount } : {}),
      ...(latestReplySeq > 0 ? { latestReplySeq } : {}),
      members: group.members.map(member => {
        const entry = this.registry.get(member.chatId)
        const displayName = entry === undefined ? member.chatId : this.displayNameForMember(entry)
        const latestReply = latestReplyByChat.get(member.chatId)
        let errorAcknowledged = false
        if (latestReply !== undefined && latestReply.stopReason === 'error' && dismissedIds.has(`err:${member.chatId}:${latestReply.seq}`)) {
          // Only a newer actual turn (e.g. a later Focus Direct failure) invalidates acknowledgement;
          // non-turn lifecycle events such as `idle-released` or `reconnected` must never re-light red (D204).
          const turnEntries = this.turnLog.read(member.chatId)
          let lastTurnSeq: number | undefined
          let lastTurnAt: number | undefined
          for (let i = turnEntries.length - 1; i >= 0; i -= 1) {
            const item = turnEntries[i]!
            if (item.kind === 'turn') {
              lastTurnSeq = item.seq
              lastTurnAt = item.at
              break
            }
          }
          if (
            lastTurnSeq === undefined
            || (latestReply.turnSeq > 0
              ? lastTurnSeq <= latestReply.turnSeq
              : (lastTurnAt !== undefined && lastTurnAt <= latestReply.at))
          ) {
            errorAcknowledged = true
          }
        }
        const isLatestCompleted = latestReply !== undefined
          && latestReply.stopReason === 'completed'
          && !handedOffReplySeqs.has(latestReply.seq)
        return {
          chatId: member.chatId,
          ...(member.roleHint === undefined ? {} : { roleHint: member.roleHint }),
          displayName,
          ...(errorAcknowledged ? { errorAcknowledged: true as const } : {}),
          ...(isLatestCompleted ? { latestCompletedReplySeq: latestReply.seq, latestCompletedReplyAt: latestReply.at } : {}),
        }
      }),
    }
  }

  /**
   * Persist a structured Bot-to-Human question via `ask_user` MCP tool (D151):
   * - Strictly zero Bot-to-Bot wake.
   * - Validates `question` (1..300 chars), optional `context` (<= 400 chars), optional `options` (<= 4 items, each 1..40 chars).
   * - Persists `kind: 'user-ask', state: 'pending'` in `groups/<groupId>.jsonl` (never auto-expires on 30m TTL).
   */
  askUserByBot(
    groupId: string,
    callerChatId: string,
    input: {
      readonly question: string
      readonly context?: string
      readonly options?: readonly string[]
    },
  ): { readonly ask: ProjectedGroupUserAsk } {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new MainContextArgError(`unknown group ${groupId}`)
    }
    if (!group.members.some(m => m.chatId === callerChatId)) {
      throw new MainContextArgError('caller is no longer a member of this group')
    }
    const question = input.question.trim()
    if (question === '' || Array.from(question).length > USER_ASK_QUESTION_MAX_CHARS) {
      throw new MainContextArgError(`ask_user requires a non-empty question (<= ${USER_ASK_QUESTION_MAX_CHARS} chars)`)
    }
    const context = input.context === undefined ? undefined : input.context.trim()
    if (context !== undefined && Array.from(context).length > USER_ASK_CONTEXT_MAX_CHARS) {
      throw new MainContextArgError(`ask_user context must be <= ${USER_ASK_CONTEXT_MAX_CHARS} chars`)
    }
    let cleanOptions: string[] | undefined
    if (input.options !== undefined) {
      if (!Array.isArray(input.options)) {
        throw new MainContextArgError('ask_user options must be an array of strings')
      }
      if (input.options.length > USER_ASK_MAX_OPTIONS) {
        throw new MainContextArgError(`ask_user accepts at most ${USER_ASK_MAX_OPTIONS} options`)
      }
      const seen = new Set<string>()
      cleanOptions = []
      for (const rawOpt of input.options) {
        if (typeof rawOpt !== 'string') {
          throw new MainContextArgError('ask_user options must contain only strings')
        }
        const opt = rawOpt.trim()
        if (opt === '' || Array.from(opt).length > USER_ASK_OPTION_MAX_CHARS) {
          throw new MainContextArgError(`ask_user each option must be 1..${USER_ASK_OPTION_MAX_CHARS} chars`)
        }
        if (!seen.has(opt)) {
          seen.add(opt)
          cleanOptions.push(opt)
        }
      }
    }
    const callerEntry = this.registry.get(callerChatId)
    const fromName = callerEntry !== undefined ? this.displayNameForMember(callerEntry) : callerChatId
    const askId = generateEntityId('ask')
    const now = Date.now()
    this.groupLog.append(groupId, {
      kind: 'user-ask',
      at: now,
      askId,
      state: 'pending',
      fromChatId: callerChatId,
      fromName,
      question,
      ...(context !== undefined && context !== '' ? { context } : {}),
      ...(cleanOptions !== undefined && cleanOptions.length > 0 ? { options: cleanOptions } : {}),
    })
    const projected = this.reconcileGroupUserAsks(groupId).find(a => a.askId === askId)
    if (projected === undefined) {
      throw new MainContextArgError('ask_user failed to persist prompt')
    }
    return { ask: projected }
  }

  /**
   * Authoritative host projection of `kind: 'user-ask'` prompts in one group (D151).
   * Pending asks NEVER auto-expire on a 30-minute timer; only removed members are lazily superseded.
   */
  reconcileGroupUserAsks(groupId: string, now = Date.now()): readonly ProjectedGroupUserAsk[] {
    const group = this.registry.getGroup(groupId)
    if (group === undefined) return []
    const peers = this.buildGroupPeers(group)
    const currentMembersByChatId = new Map(peers.map(p => [p.chatId, { name: p.name }]))
    let entries = this.groupLog.read(groupId)
    const projected = projectGroupUserAsks(entries, { currentMembersByChatId })
    let mutated = false
    for (const ask of projected) {
      if (ask.state !== 'pending') continue
      if (!currentMembersByChatId.has(ask.fromChatId)) {
        try {
          this.groupLog.append(groupId, {
            kind: 'user-ask',
            at: now,
            askId: ask.askId,
            state: 'superseded',
            reason: 'bot-removed',
          })
          mutated = true
        } catch {
          // best-effort lazy cleanup
        }
      }
    }
    if (mutated) {
      entries = this.groupLog.read(groupId)
      return projectGroupUserAsks(entries, { currentMembersByChatId })
    }
    return projected
  }

  /** Auto-resolve pending `user-ask` prompts from `chatId` when the human user replies directly (D151). */
  private resolvePendingUserAsksForChat(
    groupId: string,
    chatId: string,
    replyPostSeq: number,
    reason: 'user-replied' | 'user-option',
    chosenOption?: string,
    onlyAskId?: string,
  ): void {
    const asks = this.reconcileGroupUserAsks(groupId)
    const now = Date.now()
    for (const ask of asks) {
      if (ask.state !== 'pending') continue
      if (ask.fromChatId !== chatId) continue
      if (onlyAskId !== undefined && ask.askId !== onlyAskId) continue
      try {
        this.groupLog.append(groupId, {
          kind: 'user-ask',
          at: now,
          askId: ask.askId,
          state: 'replied',
          replyPostSeq,
          resolvedBy: 'user',
          reason,
          ...(chosenOption === undefined || chosenOption === '' ? {} : { chosenOption }),
        })
      } catch {
        // never block user post on ask resolution log error
      }
    }
  }

  /** Supersede pending `user-ask` prompts from `chatId` when its session is reset (D151). */
  private supersedePendingUserAsksForChat(groupId: string, chatId: string, reason: GroupUserAskReasonCode): void {
    const asks = this.reconcileGroupUserAsks(groupId)
    const now = Date.now()
    for (const ask of asks) {
      if (ask.state !== 'pending' || ask.fromChatId !== chatId) continue
      try {
        this.groupLog.append(groupId, {
          kind: 'user-ask',
          at: now,
          askId: ask.askId,
          state: 'superseded',
          reason,
        })
      } catch {
        // best-effort cleanup
      }
    }
  }

  /**
   * Human reply to a pending `ask_user` prompt (quick option button or quoted reply, D151).
   * Always formats `↩ 回复你的提问: <clipped question>\n<reply>`, routes ONLY to `ask.fromChatId`,
   * and marks the ask `replied` with `resolvedBy: 'user'`.
   */
  replyGroupUserAsk(input: {
    readonly groupId: string
    readonly askId: string
    readonly text: string
    readonly chosenOption?: string
    readonly viaFocus?: boolean
    readonly backendStatus?: BackendStatusSnapshot
  }): {
    readonly ask: ProjectedGroupUserAsk
    readonly post?: GroupUserPost
    readonly wakes: readonly Promise<void>[]
  } {
    this.assertLive()
    const group = this.registry.getGroup(input.groupId)
    if (group === undefined) {
      throw new GroupUserAskError('not-found', `acp-resume: unknown group ${input.groupId}`)
    }
    const answerText = input.text.trim()
    if (answerText === '') {
      throw new GroupUserAskError('empty-reply', 'acp-resume: reply text must be non-empty')
    }
    const existing = this.reconcileGroupUserAsks(input.groupId).find(a => a.askId === input.askId)
    if (existing === undefined) {
      throw new GroupUserAskError('not-found', `acp-resume: unknown ask ${input.askId}`)
    }
    if (existing.state !== 'pending') {
      throw new GroupUserAskError('not-pending', `acp-resume: ask ${input.askId} is already ${existing.state}`)
    }
    if (!group.members.some(m => m.chatId === existing.fromChatId)) {
      throw new GroupUserAskError('not-member', 'acp-resume: asking Bot is no longer a member of this group')
    }
    const targetEntry = this.registry.get(existing.fromChatId)
    const targetName = targetEntry !== undefined ? this.displayNameForMember(targetEntry) : existing.fromName
    const quoteLine = formatUserAskQuotePrefix(existing.question)
    const rawChosenOption = input.chosenOption?.trim() || undefined
    // D155: Strip routable `@`/`＠`/`﹫` from Bot-supplied option payloads too (defense-in-depth alongside skipProseMentions).
    const chosenOption = rawChosenOption === undefined ? undefined : (stripRoutableAtSigns(rawChosenOption) || rawChosenOption)
    const outgoingAnswer = rawChosenOption !== undefined
      ? (stripRoutableAtSigns(answerText) || '(选项)')
      : answerText
    const reason = chosenOption !== undefined ? 'user-option' : 'user-replied'

    // D169: Ask replies MUST NOT degrade into the deferred queue (the ask would be marked `replied` immediately
    // while the reply sits queued and could be dropped on circuit-break). Reject pre-send if busy & cannot live-steer!
    if (targetEntry !== undefined) {
      const live = this.live.get(existing.fromChatId)
      const busy = live !== undefined && live.busy && live.closing === undefined
      if (busy) {
        if (input.viaFocus === true) {
          throw new GroupUserAskError('target-busy', `acp-resume: ${targetName} is currently running; wait for the turn to finish before replying`)
        }
        const backendName = this.backendName(targetEntry)
        if (this.steerSupportFor(existing.fromChatId, backendName) !== 'supported') {
          throw new GroupUserAskError('target-busy', `acp-resume: ${targetName} is currently running and cannot accept live steer; wait for the turn to finish before replying`)
        }
      }
    }

    // D155: Post strictly to `existing.fromChatId` with `skipProseMentions: true` and `skipAutoResolveUserAsks: true`,
    // then resolve ONLY `existing.askId` so concurrent pending asks from the same Bot stay pending.
    let post: GroupUserPost | undefined
    let wakes: readonly Promise<void>[]
    if (input.viaFocus === true) {
      const body = `${quoteLine}\n${outgoingAnswer}`
      const sent = this.postToGroupMember(input.groupId, existing.fromChatId, body, {
        direct: true,
        skipAutoResolveUserAsks: true,
        ...(input.backendStatus === undefined ? {} : { backendStatus: input.backendStatus }),
      })
      post = sent.post
      wakes = [sent.wake]
    } else {
      const body = `@${targetName} ${quoteLine}\n${outgoingAnswer}`
      const sent = this.postToGroupRoom(input.groupId, body, {
        explicitMentions: [existing.fromChatId],
        skipProseMentions: true,
        skipAutoResolveUserAsks: true,
        allowQueuedFallback: false,
        ...(input.backendStatus === undefined ? {} : { backendStatus: input.backendStatus }),
      })
      post = sent.post
      wakes = sent.wakes
    }
    // Ensure authoritative record carries exact `chosenOption`, `reason`, `replyPostSeq`, and `resolvedBy: 'user'`.
    this.groupLog.append(input.groupId, {
      kind: 'user-ask',
      at: Date.now(),
      askId: existing.askId,
      state: 'replied',
      ...(post === undefined ? {} : { replyPostSeq: post.seq }),
      resolvedBy: 'user',
      reason,
      ...(chosenOption === undefined ? {} : { chosenOption }),
    })
    const updated = this.reconcileGroupUserAsks(input.groupId).find(a => a.askId === existing.askId)!
    return { ask: updated, post, wakes }
  }

  /** Human dismissal of a pending `ask_user` prompt (`resolvedBy: 'user'`, zero wakes, D151). */
  dismissGroupUserAsk(groupId: string, askId: string): ProjectedGroupUserAsk {
    this.assertLive()
    const group = this.registry.getGroup(groupId)
    if (group === undefined) {
      throw new GroupUserAskError('not-found', `acp-resume: unknown group ${groupId}`)
    }
    const existing = this.reconcileGroupUserAsks(groupId).find(a => a.askId === askId)
    if (existing === undefined) {
      throw new GroupUserAskError('not-found', `acp-resume: unknown ask ${askId}`)
    }
    if (existing.state !== 'pending') {
      return existing
    }
    this.groupLog.append(groupId, {
      kind: 'user-ask',
      at: Date.now(),
      askId: existing.askId,
      state: 'dismissed',
      resolvedBy: 'user',
      reason: 'user-dismissed',
    })
    return this.reconcileGroupUserAsks(groupId).find(a => a.askId === existing.askId)!
  }

  /**
   * Compute room delta posts for `targetChatId` using its persisted `lastReadRoomSeq` cursor (D116 §3).
   * - If cursor exists: returns entries with `seq > cursor` (excluding target's own replies and `excludeSeqs`).
   * - If no cursor yet (legacy member): falls back ONCE to entries strictly after target's last reply.
   * - Returns `readMaxSeq`: highest room seq seen at prompt assembly time (saved ONLY when the turn completes).
   */
  private computeMemberRoomDelta(
    groupId: string,
    targetChatId: string,
    existingPosts: readonly GroupRoomEntry[],
    triggerPostSeq: number,
    excludeSeqs?: ReadonlySet<number>,
  ): { readonly deltaPosts: readonly GroupRoomEntry[]; readonly readMaxSeq: number } {
    const cursor = this.groupCursors.get(groupId, targetChatId)
    let rawSlice: readonly GroupRoomEntry[]
    if (cursor !== undefined) {
      rawSlice = existingPosts.filter(item =>
        item.seq > cursor
        && !(item.kind === 'reply' && item.chatId === targetChatId),
      )
    } else {
      let lastReplyIndex = -1
      for (let i = existingPosts.length - 1; i >= 0; i -= 1) {
        const item = existingPosts[i]!
        if (item.kind === 'reply' && item.chatId === targetChatId) {
          lastReplyIndex = i
          break
        }
      }
      rawSlice = lastReplyIndex >= 0 ? existingPosts.slice(lastReplyIndex + 1) : existingPosts
    }
    const deltaPosts = excludeSeqs === undefined || excludeSeqs.size === 0
      ? rawSlice
      : rawSlice.filter(item => !excludeSeqs.has(item.seq))
    let readMaxSeq = Math.max(cursor ?? 0, triggerPostSeq)
    for (const item of existingPosts) {
      if (item.seq > readMaxSeq) readMaxSeq = item.seq
    }
    return { deltaPosts, readMaxSeq }
  }

  /** Extract a concise 1-sentence conclusion from a settled Bot reply for untrusted handoff chain hops (D116 §3/§4). */
  private extractFirstConclusion(output: string): string | undefined {
    const firstLine = output
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line !== '' && !/^[-*_]{3,}$/.test(line))
    if (firstLine === undefined) return undefined
    const cleaned = firstLine.replace(/^#{1,6}\s+/, '').trim()
    if (cleaned === '') return undefined
    const sentenceMatch = /^(.+?[。！？!?])(?:\s|$)/.exec(cleaned)
    const pick = sentenceMatch !== null ? sentenceMatch[1]! : cleaned
    const chars = Array.from(pick)
    return chars.length <= 120 ? pick : `${chars.slice(0, 120).join('')}…`
  }

  /**
   * Walk backwards through prior approved handoffs (up to 12 hops, cycle-safe) to build the complete
   * `handoffChain` (chatIds, host-trusted display names, and untrusted per-hop 1-sentence conclusions, D116 §3/§4).
   */
  private buildHandoffChainInfo(
    existingPosts: readonly GroupRoomEntry[],
    sourceReply: GroupReplyPost | undefined,
    sourceChatId: string | undefined,
    sourceName: string | undefined,
    targetPeer: GroupPeerSnapshot,
    peersByChatId: ReadonlyMap<string, GroupPeerSnapshot>,
  ): {
    readonly chatIds: readonly string[]
    readonly names: readonly string[]
    readonly steps: readonly GroupHandoffChainStep[]
  } {
    const replyBySeq = new Map<number, GroupReplyPost>()
    for (const entry of existingPosts) {
      if (entry.kind === 'reply') replyBySeq.set(entry.seq, entry)
    }

    const nameForChat = (cid: string | undefined, fallback?: string): string => {
      if (fallback !== undefined && fallback.trim() !== '') return fallback.trim()
      if (cid === undefined) return '未知成员'
      const peer = peersByChatId.get(cid)
      if (peer !== undefined) return peer.name
      const entry = this.registry.get(cid)
      return entry !== undefined ? this.displayNameForMember(entry) : cid
    }

    // Reconstruct predecessor hops by following `handoff.sourceReplySeq` backwards (max 11 prior hops + current hop = 12).
    const priorReplies: GroupReplyPost[] = []
    const visitedSeqs = new Set<number>()
    let cursorReply: GroupReplyPost | undefined = sourceReply
    while (cursorReply !== undefined && !visitedSeqs.has(cursorReply.seq) && priorReplies.length < 12) {
      visitedSeqs.add(cursorReply.seq)
      priorReplies.unshift(cursorReply)
      const prevSeq = cursorReply.handoff?.sourceReplySeq
      cursorReply = prevSeq !== undefined ? replyBySeq.get(prevSeq) : undefined
    }

    const chatIds: string[] = []
    const names: string[] = []
    const steps: GroupHandoffChainStep[] = []

    if (priorReplies.length > 0) {
      for (let i = 0; i < priorReplies.length; i += 1) {
        const rep = priorReplies[i]!
        const fromId = rep.chatId
        const fromLabel = nameForChat(fromId, rep.authorName)
        if (i === 0) {
          chatIds.push(fromId)
          names.push(fromLabel)
        }
        const nextRep = priorReplies[i + 1]
        const toId = nextRep !== undefined ? nextRep.chatId : targetPeer.chatId
        const toLabel = nextRep !== undefined ? nameForChat(toId, nextRep.authorName) : targetPeer.name
        chatIds.push(toId)
        names.push(toLabel)
        const conclusion = this.extractFirstConclusion(rep.output)
        steps.push({
          hop: i + 1,
          fromChatId: fromId,
          fromName: fromLabel,
          toChatId: toId,
          toName: toLabel,
          replySeq: rep.seq,
          ...(conclusion === undefined ? {} : { conclusion }),
        })
      }
      return { chatIds, names, steps }
    }

    // Task-card handoff without a source reply: single hop from task updater/assignee to target.
    if (sourceChatId !== undefined && sourceChatId !== targetPeer.chatId) {
      const fromLabel = nameForChat(sourceChatId, sourceName)
      return {
        chatIds: [sourceChatId, targetPeer.chatId],
        names: [fromLabel, targetPeer.name],
        steps: [{ hop: 1, fromChatId: sourceChatId, fromName: fromLabel, toChatId: targetPeer.chatId, toName: targetPeer.name }],
      }
    }
    return {
      chatIds: [targetPeer.chatId],
      names: [targetPeer.name],
      steps: [{ hop: 1, fromName: sourceName ?? '用户', toChatId: targetPeer.chatId, toName: targetPeer.name }],
    }
  }

  /**
   * Single-source F01/D204 failure reason classifier shared between `workbenchGroupPosts` (left stream)
   * and `projectGroupAttentionNotices` (right rail "需要你知道"), preventing label drift when a generic
   * `turn-failed` / `error` reply was caused by `needs-login` or a nearby `reconnect-failed` event.
   */
  classifyGroupReplyFailure(
    reply: Pick<GroupReplyPost, 'chatId' | 'at' | 'error' | 'errorDetails'>,
    backendStatus?: BackendStatusSnapshot,
  ): string {
    const rawErr = reply.error !== undefined && reply.error !== '' ? reply.error : undefined
    if (rawErr !== undefined && rawErr !== 'turn-failed' && rawErr !== 'error') {
      return rawErr
    }
    if (reply.errorDetails?.reason !== undefined && reply.errorDetails.reason !== 'start-failed') {
      return reply.errorDetails.reason
    }
    const chatEntry = this.registry.get(reply.chatId)
    if (chatEntry !== undefined && backendStatus !== undefined) {
      const backendId = this.backendName(chatEntry)
      const status = backendStatus.backends.find(b => b.id === backendId)
      if (status !== undefined && (status.readiness === 'needs-login' || status.reason === 'login-required')) {
        return 'auth-required'
      }
    }
    if (chatEntry !== undefined) {
      const recent = this.turnLog.read(reply.chatId)
      for (let i = recent.length - 1; i >= 0; i -= 1) {
        const ev = recent[i]!
        if (ev.kind === 'event' && ev.event === 'reconnect-failed' && Math.abs(ev.at - reply.at) <= 15_000) {
          if (isAuthFailure({ message: ev.error })) return 'auth-required'
          const kind = classifyFailure({ message: ev.error })
          if (kind !== undefined) return kind
        }
      }
    }
    return rawErr ?? 'execution-failed'
  }

  /**
   * Project Tier-2 persistent attention notices for a group (D116 Block C):
   * 1. Member latest reply failed (`stopReason === 'error'`) or was aborted (`'cancelled'`).
   * 2. Member hit the 2h out-of-turn background work cap (`member-released-out-of-turn-cap`) after its last completed reply.
   * 3. Ignored handoffs (`state === 'ignored'`).
   */
  projectGroupAttentionNotices(
    groupId: string,
    reconciledHandoffs?: readonly ProjectedGroupHandoff[],
    backendStatus?: BackendStatusSnapshot,
  ): readonly GroupAttentionNotice[] {
    const group = this.registry.getGroup(groupId)
    if (group === undefined) return []
    const memberSet = new Set(group.members.map(m => m.chatId))
    const entries = this.groupLog.read(groupId)
    const dismissedIds = collectDismissedAttentionIds(entries)
    const notices: GroupAttentionNotice[] = []

    // Track per-member latest reply and latest 2h-cap release after their last completed reply.
    const latestReplyByChat = new Map<string, GroupReplyPost>()
    const lastCompletedSeqByChat = new Map<string, number>()
    const latestCapByChat = new Map<string, GroupSystemNotice>()
    for (const entry of entries) {
      if (entry.kind === 'reply' && memberSet.has(entry.chatId)) {
        latestReplyByChat.set(entry.chatId, entry)
        if (entry.stopReason === 'completed') {
          lastCompletedSeqByChat.set(entry.chatId, entry.seq)
        }
      } else if (
        entry.kind === 'system'
        && entry.event === 'member-released-out-of-turn-cap'
        && memberSet.has(entry.chatId)
      ) {
        latestCapByChat.set(entry.chatId, entry)
      }
    }

    for (const [chatId, reply] of latestReplyByChat) {
      if (reply.stopReason === 'error') {
        const effectiveErr = this.classifyGroupReplyFailure(reply, backendStatus)
        notices.push({
          id: `err:${chatId}:${reply.seq}`,
          kind: 'member-error',
          at: reply.at,
          chatId,
          authorName: reply.authorName,
          summary: effectiveErr,
          postSeq: reply.seq,
        })
      } else if (reply.stopReason === 'cancelled') {
        notices.push({
          id: `abort:${chatId}:${reply.seq}`,
          kind: 'member-aborted',
          at: reply.at,
          chatId,
          authorName: reply.authorName,
          summary: 'aborted',
          postSeq: reply.seq,
        })
      }
    }

    for (const [chatId, cap] of latestCapByChat) {
      const lastOk = lastCompletedSeqByChat.get(chatId) ?? 0
      if (cap.seq > lastOk) {
        notices.push({
          id: `cap:${chatId}:${cap.seq}`,
          kind: 'out-of-turn-cap',
          at: cap.at,
          chatId,
          authorName: cap.authorName,
          summary: `${cap.hours ?? 2}h`,
          postSeq: cap.seq,
        })
      }
    }

    // D175 L4 / D210: Routine successful `auto-handoff` history is NO LONGER surfaced in Tier-2 "需要你知道"
    // (replaced by live/recent multi-Bot `relayChains` while room stream preserves system trace and Group Settings
    // manages rules). Target execution errors (`outcome === 'failed'`) still surface as dismissible `auto-handoff-failed` alerts.
    const effectiveHandoffs = reconciledHandoffs ?? this.reconcileGroupHandoffs(groupId)
    for (const h of effectiveHandoffs) {
      if (h.state !== 'approved' || h.approvalMode !== 'auto-policy') continue
      if (h.outcome !== 'failed') continue
      const fromBotId = this.registry.get(h.fromChatId)?.botId
      const toBotId = this.registry.get(h.targetChatId)?.botId
      const route = `${h.fromName} → ${h.targetName}`
      notices.push({
        id: `auto-outcome-fail:${h.handoffId}`,
        kind: 'auto-handoff-failed',
        at: h.updatedAt,
        chatId: h.targetChatId,
        authorName: route,
        summary: '自动交接后目标执行出错',
        ...(h.outcomeReplySeq !== undefined
          ? { postSeq: h.outcomeReplySeq }
          : h.approvedPostSeq !== undefined
            ? { postSeq: h.approvedPostSeq }
            : {}),
        handoffId: h.handoffId,
        ...(h.policyId === undefined ? {} : { policyId: h.policyId }),
        ...(fromBotId === undefined ? {} : { fromBotId }),
        ...(toBotId === undefined ? {} : { toBotId }),
      })
    }
    const failures = this.autoHandoffFailuresByGroup.get(groupId)
    if (failures !== undefined && failures.length > 0) {
      const pendingIds = new Set(effectiveHandoffs.filter(h => h.state === 'pending').map(h => h.handoffId))
      for (const fail of failures) {
        if (fail.handoffId !== undefined && !pendingIds.has(fail.handoffId)) continue
        notices.push(fail)
      }
    }

    // D116 H2 + D204 + D210: Tier-2 attention notices strictly cover errors, aborts, 2h background-cap releases,
    // and auto-handoff fallback failures (routine `auto-handoff` was retired by D210; the guard is kept only for historical compatibility).
    const filtered = dismissedIds.size > 0
      ? notices.filter(n => n.kind === 'auto-handoff' || !dismissedIds.has(n.id))
      : notices
    filtered.sort((a, b) => b.at - a.at)
    return filtered
  }

  /**
   * Persist human acknowledgment ("知道了" / "全部知道了") for one or more Tier-2 alert notices in a group (D204, 2.4.2):
   * - Writes a hidden event-sourced `attention-dismissed` entry to `groups/<groupId>.jsonl` (zero `registry.json` change, survives restarts).
   * - Retains the historical `auto-handoff` guard only for backward compatibility (routine `auto-handoff` notices were retired by D210) and never silences future failures on newer turns.
   * - Idempotent: no-op when no active alert notice matches.
   */
  dismissGroupAttention(groupId: string, noticeIds?: readonly string[]): { readonly dismissedIds: readonly string[] } {
    this.assertLive()
    if (this.registry.getGroup(groupId) === undefined) throw new Error(`acp-resume: unknown group ${groupId}`)
    const activeAlertIds = new Set(
      this.projectGroupAttentionNotices(groupId)
        .filter(n => n.kind !== 'auto-handoff')
        .map(n => n.id),
    )
    const requested = noticeIds === undefined || noticeIds.length === 0
      ? [...activeAlertIds]
      : [...new Set(noticeIds.map(id => id.trim()).filter(id => id !== '' && activeAlertIds.has(id)))]
    if (requested.length === 0) return { dismissedIds: [] }
    const now = Date.now()
    // Chunk into 64-ID log lines (matching `GroupRoomLog.append`'s per-line cap) so dismiss-all
    // with >64 active alerts persists every returned ID without silent truncation (D205 L3).
    for (let i = 0; i < requested.length; i += 64) {
      this.groupLog.append(groupId, {
        kind: 'attention-dismissed',
        at: now,
        noticeIds: requested.slice(i, i + 64),
      })
    }
    const failures = this.autoHandoffFailuresByGroup.get(groupId)
    if (failures !== undefined && failures.length > 0) {
      const dismissedSet = new Set(requested)
      const remaining = failures.filter(f => !dismissedSet.has(f.id))
      if (remaining.length === 0) this.autoHandoffFailuresByGroup.delete(groupId)
      else this.autoHandoffFailuresByGroup.set(groupId, remaining)
    }
    return { dismissedIds: requested }
  }

  /**
   * Compute consecutive automatic `hopCount` (0-based prior `by: 'policy'` hops), autonomous-segment
   * `visitedChatIds`, and directed `autoEdgeCounts` (`fromChatId->targetChatId`) since the most recent
   * human checkpoint (plain human post or `by: 'user'` approval, D174 / D185 / D186).
   * Full causal `handoffChain` context (up to 12 hops) stays intact in `buildHandoffChainInfo`.
   */
  private computeTurnHandoffChainContext(
    groupId: string,
    callerChatId: string,
    taskId?: string,
    sourceReply?: GroupReplyPost,
  ): {
    readonly hopCount: number
    readonly visitedChatIds: ReadonlySet<string>
    readonly autoEdgeCounts: ReadonlyMap<string, number>
    readonly autoPathChatIds: readonly string[]
  } {
    const entries = this.groupLog.read(groupId)
    const entryBySeq = new Map<number, GroupRoomEntry>()
    const replyBySeq = new Map<number, GroupReplyPost>()
    for (const e of entries) {
      entryBySeq.set(e.seq, e)
      if (e.kind === 'reply') replyBySeq.set(e.seq, e)
    }
    const visited = new Set<string>([callerChatId])
    const autoEdgeCounts = new Map<string, number>()
    const countedHandoffIds = new Set<string>()
    const recordPolicyEdge = (h: GroupHandoffMeta): void => {
      if (h.fromChatId === undefined || h.fromChatId === '' || h.targetChatId === '') return
      if (h.handoffId !== undefined && h.handoffId !== '') {
        if (countedHandoffIds.has(h.handoffId)) return
        countedHandoffIds.add(h.handoffId)
      }
      const key = `${h.fromChatId}->${h.targetChatId}`
      autoEdgeCounts.set(key, (autoEdgeCounts.get(key) ?? 0) + 1)
    }
    let hopCount = 0
    const autoPathChatIds: string[] = []

    // 1. Walk backwards ONLY across consecutive `by === 'policy'` edges; stop immediately at any human checkpoint
    //    (plain human post or `by === 'user'` approval, including legacy logs carrying `hops` on `by: 'user'`).
    const activePostSeq = sourceReply?.inReplyToSeq ?? this.activeRoomPostSeqByChat.get(callerChatId)
    const triggerEntry = activePostSeq !== undefined ? entryBySeq.get(activePostSeq) : undefined
    const triggerHandoff = sourceReply?.handoff
      ?? (triggerEntry !== undefined && (triggerEntry.kind === 'post' || (triggerEntry.kind === 'system' && triggerEntry.event === 'handoff-approved'))
        ? triggerEntry.handoff
        : undefined)

    if (triggerHandoff?.by === 'policy') {
      let cursorHandoff: GroupHandoffMeta | undefined = triggerHandoff
      let walkedAutoHops = 0
      const walkedSeqs = new Set<number>()
      const walkedEdges: { readonly from?: string; readonly to: string }[] = []
      while (cursorHandoff !== undefined && cursorHandoff.by === 'policy' && walkedAutoHops < 64) {
        walkedAutoHops += 1
        if (cursorHandoff.fromChatId !== undefined) visited.add(cursorHandoff.fromChatId)
        visited.add(cursorHandoff.targetChatId)
        recordPolicyEdge(cursorHandoff)
        walkedEdges.push({ from: cursorHandoff.fromChatId, to: cursorHandoff.targetChatId })
        const prevReplySeq = cursorHandoff.sourceReplySeq
        if (prevReplySeq === undefined || walkedSeqs.has(prevReplySeq)) break
        walkedSeqs.add(prevReplySeq)
        const prevReply = replyBySeq.get(prevReplySeq)
        if (prevReply === undefined) break
        cursorHandoff = prevReply.handoff
      }
      for (let i = walkedEdges.length - 1; i >= 0; i -= 1) {
        const edge = walkedEdges[i]!
        if (edge.from !== undefined && edge.from !== '' && autoPathChatIds[autoPathChatIds.length - 1] !== edge.from) {
          autoPathChatIds.push(edge.from)
        }
        if (edge.to !== '' && autoPathChatIds[autoPathChatIds.length - 1] !== edge.to) {
          autoPathChatIds.push(edge.to)
        }
      }
      // Preserve persisted `triggerHandoff.hops` if larger (e.g., older replies trimmed past 500-entry log cap).
      const persistedPolicyHops = triggerHandoff.hops !== undefined && triggerHandoff.hops > 0 ? triggerHandoff.hops : 0
      hopCount = Math.max(walkedAutoHops, persistedPolicyHops)
    }

    // 2. Also union `by === 'policy'` approved handoffs for the same `taskId` since the most recent task-scoped
    //    human checkpoint (plain human post, manual `by: 'user'` approval on this task, or this turn's own `by: 'user'`
    //    trigger). Never pull cross-checkpoint `e.handoffChain` into `visited`, and never let another task's manual
    //    approval reset this task's cycle window.
    if (taskId !== undefined && taskId !== '') {
      let lastTaskCheckpointSeq = triggerHandoff?.by === 'user' && triggerHandoff.taskId === taskId && activePostSeq !== undefined
        ? activePostSeq
        : 0
      for (const e of entries) {
        if (e.kind === 'post' && e.handoff === undefined && e.seq > lastTaskCheckpointSeq) {
          lastTaskCheckpointSeq = e.seq
        } else if (
          ((e.kind === 'system' && e.event === 'handoff-approved') || e.kind === 'post')
          && e.handoff?.by === 'user'
          && e.handoff.taskId === taskId
          && e.seq > lastTaskCheckpointSeq
        ) {
          lastTaskCheckpointSeq = e.seq
        }
      }
      for (const e of entries) {
        if (e.seq <= lastTaskCheckpointSeq) continue
        if (
          e.kind === 'system'
          && e.event === 'handoff-approved'
          && e.handoff?.by === 'policy'
          && e.handoff.taskId === taskId
        ) {
          if (e.handoff.fromChatId !== undefined) visited.add(e.handoff.fromChatId)
          visited.add(e.handoff.targetChatId)
          recordPolicyEdge(e.handoff)
        }
      }
    }
    return { hopCount, visitedChatIds: visited, autoEdgeCounts, autoPathChatIds }
  }

  /** Evaluate all structured `propose_handoff` proposals created during a settled (`completed`) turn (D174 / 2.3.2). */
  private evaluateAutoApproveForSettledTurn(
    groupId: string,
    savedReply: GroupReplyPost,
    turnToolProposals: readonly { readonly handoffId: string; readonly targetChatId: string; readonly taskId?: string }[],
  ): void {
    const group = this.registry.getGroup(groupId)
    if (group === undefined) return
    const now = Date.now()
    const projected = this.reconcileGroupHandoffs(groupId, now)
    for (const item of turnToolProposals) {
      const h = projected.find(p => p.handoffId === item.handoffId)
      if (h === undefined || h.state !== 'pending') continue
      this.evaluateAndMaybeAutoApproveSingle(group, h, now, savedReply)
    }
  }

  /** Run the D174/2.3.2 policy gate for one pending structured handoff; auto-approve unconditionally if matched, or record `autoReason` on the handoff event. */
  private evaluateAndMaybeAutoApproveSingle(
    group: GroupRecord,
    handoff: ProjectedGroupHandoff,
    now: number,
    sourceReply?: GroupReplyPost,
  ): boolean {
    if (
      handoff.fromChatId !== ''
      && (this.live.get(handoff.fromChatId)?.busy === true || this.sendClaims.has(handoff.fromChatId))
    ) {
      return false
    }
    const taskSnap = this.groupTasks.snapshot(group.id)
    // D146 Scenario 2: never auto-approve if the linked task is already completed or deleted.
    if (handoff.taskId !== undefined && handoff.taskId !== '') {
      const linkedTask = taskSnap.active.find(t => t.id === handoff.taskId)
      if (linkedTask === undefined || linkedTask.status === 'done' || linkedTask.deletedAt !== undefined) return false
    }
    const fromBotId = this.registry.get(handoff.fromChatId)?.botId
    const toBotId = this.registry.get(handoff.targetChatId)?.botId
    const resolvedSourceReply = sourceReply ?? (
      handoff.sourceReplySeq !== undefined
        ? this.groupLog.read(group.id).find(
            (e): e is GroupReplyPost => e.kind === 'reply' && e.seq === handoff.sourceReplySeq,
          )
        : undefined
    )
    const chainCtx = this.computeTurnHandoffChainContext(group.id, handoff.fromChatId, handoff.taskId, resolvedSourceReply)
    const effectiveHopCount = Math.max(handoff.hopCount ?? 0, chainCtx.hopCount)
    const decision = evaluateGroupHandoffPolicy(
      { ...handoff, hopCount: effectiveHopCount },
      group.handoffPolicies,
      {
        ...(fromBotId === undefined ? {} : { fromBotId }),
        ...(toBotId === undefined ? {} : { toBotId }),
        fromChatId: handoff.fromChatId,
        targetChatId: handoff.targetChatId,
        visitedChatIds: chainCtx.visitedChatIds,
        autoEdgeCounts: chainCtx.autoEdgeCounts,
        ...(group.handoffDefaultMode === undefined ? {} : { groupDefaultMode: group.handoffDefaultMode }),
        ...(group.maxAutoHops === undefined ? {} : { groupMaxAutoHops: group.maxAutoHops }),
      },
    )
    if (!decision.allowed) {
      let autoLoopPath: readonly string[] | undefined
      if (decision.reason === 'loop-detected' && chainCtx.autoPathChatIds.length >= 2) {
        const cycleStart = chainCtx.autoPathChatIds.lastIndexOf(handoff.targetChatId)
        if (cycleStart >= 0) {
          const peerNameByChatId = new Map(this.buildGroupPeers(group).map(p => [p.chatId, p.name]))
          const nameOf = (chatId: string): string => {
            const peerName = peerNameByChatId.get(chatId)
            if (peerName !== undefined && peerName !== '') return peerName
            const reg = this.registry.get(chatId)
            const bot = reg?.botId !== undefined ? this.registry.getBot(reg.botId) : undefined
            return bot?.name ?? reg?.label ?? chatId
          }
          const cycleIds = [...chainCtx.autoPathChatIds.slice(cycleStart), handoff.targetChatId]
          if (cycleIds.length >= 2) {
            autoLoopPath = cycleIds.slice(0, 16).map(nameOf)
          }
        }
      }
      const sameLoopPath = (handoff.autoLoopPath?.length ?? 0) === (autoLoopPath?.length ?? 0)
        && (autoLoopPath ?? []).every((name, idx) => handoff.autoLoopPath?.[idx] === name)
      if (
        handoff.autoReason !== decision.reason
        || handoff.hopCount !== effectiveHopCount
        || handoff.autoMaxHops !== decision.maxAutoHops
        || !sameLoopPath
      ) {
        this.appendGroupHandoffSafe(group.id, {
          kind: 'handoff',
          at: now,
          handoffId: handoff.handoffId,
          state: 'pending',
          hopCount: effectiveHopCount,
          autoReason: decision.reason,
          ...(decision.maxAutoHops === undefined ? {} : { autoMaxHops: decision.maxAutoHops }),
          ...(autoLoopPath === undefined ? {} : { autoLoopPath }),
        })
      }
      return false
    }
    try {
      this.approveGroupHandoff({
        groupId: group.id,
        targetChatId: handoff.targetChatId,
        handoffId: handoff.handoffId,
        approvedBy: 'policy',
        policyId: decision.policyId,
        maxAutoHops: decision.maxAutoHops,
      })
      return true
    } catch (error: unknown) {
      // 2.3.2: Target busy is a timing condition, NOT a trust failure — approve by policy and enqueue onto
      // target's D168 deferred queue so delivery & task transfer run automatically when target's current turn settles!
      if (error instanceof GroupHandoffError && error.reason === 'target-busy') {
        const existingQueue = this.queuedSendsByChat.get(handoff.targetChatId)
        if (existingQueue?.some(q => q.fromHandoffId === handoff.handoffId)) {
          return true
        }
        const previewText = (handoff.summary?.trim() || handoff.intent.trim() || `来自 ${handoff.fromName} 的交接`).slice(0, 240)
        try {
          this.pushQueuedSendInternal(handoff.targetChatId, {
            targetName: handoff.targetName,
            groupId: group.id,
            text: previewText,
            reason: 'handoff-target-busy',
            fromHandoffId: handoff.handoffId,
            handoffFromName: handoff.fromName,
            handoffPolicyId: decision.policyId,
            handoffMaxAutoHops: decision.maxAutoHops,
          })
          this.appendGroupHandoffSafe(group.id, {
            kind: 'handoff',
            at: now,
            handoffId: handoff.handoffId,
            state: 'approved',
            approvalMode: 'auto-policy',
            policyId: decision.policyId,
            resolvedBy: 'policy',
            reason: 'policy-approved',
            outcome: 'pending',
          })
          try {
            this.groupLog.append(group.id, {
              kind: 'system',
              at: now,
              event: 'handoff-queued',
              chatId: handoff.targetChatId,
              authorName: handoff.targetName,
              handoffId: handoff.handoffId,
              summary: `已按策略交接给 ${handoff.targetName}，等 ${handoff.targetName} 本轮结束后送达`,
            })
          } catch (logErr: unknown) {
            this.opts.onWarn?.(`acp-resume: failed to write queued handoff trace for ${group.id}: ${logErr instanceof Error ? logErr.message : String(logErr)}`)
          }
          return true
        } catch (queueErr: unknown) {
          // Queue full (past QUEUED_SEND_MAX_PER_CHAT): fall through to pending + failure notice cleanly.
          const reasonText = queueErr instanceof Error
            ? queueErr.message.replace(/^acp-resume:\s*/i, '')
            : '目标待发队列已满，已退回待你拍板'
          this.recordAutoHandoffFailureNotice(group.id, {
            id: `auto-fail:${handoff.handoffId}:${now}`,
            kind: 'auto-handoff-failed',
            at: now,
            chatId: handoff.targetChatId,
            authorName: `${handoff.fromName} → ${handoff.targetName}`,
            summary: reasonText,
            ...(handoff.sourceReplySeq === undefined ? {} : { postSeq: handoff.sourceReplySeq }),
            handoffId: handoff.handoffId,
            policyId: decision.policyId,
            ...(fromBotId === undefined ? {} : { fromBotId }),
            ...(toBotId === undefined ? {} : { toBotId }),
          })
          return false
        }
      }
      // Real failure (backend-unavailable / target removed / non-busy error): stay `pending` + Tier-2 notice.
      const reasonText = error instanceof Error
        ? error.message.replace(/^acp-resume:\s*/i, '')
        : '自动交接失败，已退回待你拍板'
      this.recordAutoHandoffFailureNotice(group.id, {
        id: `auto-fail:${handoff.handoffId}:${now}`,
        kind: 'auto-handoff-failed',
        at: now,
        chatId: handoff.targetChatId,
        authorName: `${handoff.fromName} → ${handoff.targetName}`,
        summary: reasonText,
        ...(handoff.sourceReplySeq === undefined ? {} : { postSeq: handoff.sourceReplySeq }),
        handoffId: handoff.handoffId,
        policyId: decision.policyId,
        ...(fromBotId === undefined ? {} : { fromBotId }),
        ...(toBotId === undefined ? {} : { toBotId }),
      })
      return false
    }
  }

  private recordAutoHandoffFailureNotice(groupId: string, notice: GroupAttentionNotice): void {
    const existing = this.autoHandoffFailuresByGroup.get(groupId) ?? []
    const filtered = existing.filter(n => n.handoffId !== notice.handoffId)
    filtered.push(notice)
    if (filtered.length > 20) filtered.splice(0, filtered.length - 20)
    this.autoHandoffFailuresByGroup.set(groupId, filtered)
  }

  private buildGroupPeers(group: GroupRecord): readonly GroupPeerSnapshot[] {
    const peers: GroupPeerSnapshot[] = []
    for (const member of group.members) {
      const entry = this.registry.get(member.chatId)
      if (!this.isGroupMemberEligible(entry)) {
        continue
      }
      const live = this.live.get(entry.chatId)
      peers.push({
        chatId: entry.chatId,
        name: this.displayNameForMember(entry),
        trustedName: this.trustedNameForMember(entry.chatId),
        ...(entry.botId === undefined ? {} : { botId: entry.botId }),
        cwd: entry.cwd,
        ...(member.roleHint === undefined ? {} : { roleHint: member.roleHint }),
        backend: this.backendName(entry),
        active: live !== undefined && live.closing === undefined,
        inFlight: live?.busy === true && live.inFlight !== undefined,
      })
    }
    return peers
  }

  /** Epoch ms of `chatId`'s last prompt (turn log `startedAt`), falling back to the registry's `lastActive`. */
  private lastPromptAt(chatId: string, entry: RegistryEntry): number {
    const turns = this.turnLog.read(chatId)
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i]!
      if (t.kind === 'turn') return t.startedAt
    }
    return entry.lastActive
  }

  private recordTurnActivity(chatId: string, activity: GroupTurnActivity): void {
    const list = this.turnActivitiesByChat.get(chatId)
    if (list === undefined) {
      this.turnActivitiesByChat.set(chatId, [activity])
    } else if (list.length < 12) {
      list.push(activity)
    }
  }

  private takeTurnActivities(chatId: string): readonly GroupTurnActivity[] {
    const list = this.turnActivitiesByChat.get(chatId)
    this.turnActivitiesByChat.delete(chatId)
    return list ?? []
  }

  private recordTurnProposedHandoff(
    chatId: string,
    item: { readonly handoffId: string; readonly targetChatId: string; readonly taskId?: string },
  ): void {
    const list = this.turnProposedHandoffsByChat.get(chatId)
    if (list === undefined) {
      this.turnProposedHandoffsByChat.set(chatId, [item])
    } else if (list.length < 12) {
      list.push(item)
    }
  }

  private takeTurnProposedHandoffs(
    chatId: string,
  ): readonly { readonly handoffId: string; readonly targetChatId: string; readonly taskId?: string }[] {
    const list = this.turnProposedHandoffsByChat.get(chatId)
    this.turnProposedHandoffsByChat.delete(chatId)
    return list ?? []
  }

  private createGroupContextProvider(): GroupContextProvider {
    return {
      resolveGroupContext: (callerChatId: string): GroupContextSnapshot | undefined => {
        if (this.disposed) return undefined
        const caller = this.registry.get(callerChatId)
        if (!this.isGroupMemberEligible(caller)) {
          return undefined
        }
        const group = this.registry.groupOfChat(callerChatId)
        if (group === undefined) return undefined
        const peers = this.buildGroupPeers(group)
        if (!peers.some(p => p.chatId === callerChatId)) return undefined
        return {
          groupId: group.id,
          groupName: group.name,
          ...(group.defaultCwd === undefined ? {} : { defaultCwd: group.defaultCwd }),
          callerChatId,
          peers,
          roomPosts: this.groupLog.read(group.id),
        }
      },
      readPeerTurns: (callerChatId: string, peerChatId: string, limit: number): { readonly peer: GroupPeerSnapshot; readonly turns: readonly GroupPeerTurnSnapshot[] } | undefined => {
        if (this.disposed) return undefined
        const caller = this.registry.get(callerChatId)
        if (!this.isGroupMemberEligible(caller)) {
          return undefined
        }
        const group = this.registry.groupOfChat(callerChatId)
        if (group === undefined) return undefined
        const peers = this.buildGroupPeers(group)
        const target = peers.find(p => p.chatId === peerChatId)
        if (target === undefined) return undefined
        const peerEntry = this.registry.get(peerChatId)
        if (!this.isGroupMemberEligible(peerEntry)) {
          return undefined
        }
        const rawTurns = this.turnLog.read(peerChatId).filter(entry => entry.kind === 'turn')
        const sliced = rawTurns.length > limit ? rawTurns.slice(rawTurns.length - limit) : rawTurns
        const turns: GroupPeerTurnSnapshot[] = sliced.map(t => {
          const toolSummary = (t.blocks ?? [])
            .filter(b => b.kind === 'tool')
            .slice(0, 24)
            .map(b => ({
              ...(b.toolKind === undefined ? {} : { kind: b.toolKind }),
              title: b.title || b.toolKind || 'tool',
              ...(b.status === undefined ? {} : { status: b.status }),
            }))
          const changedFiles = t.blocks !== undefined
            ? extractChangedFilesFromBlocks(t.blocks).map(f => f.path)
            : []
          return {
            seq: t.seq,
            at: t.at,
            message: t.message,
            output: t.output,
            stopReason: t.stopReason,
            ...(t.startedAt !== undefined ? { durationMs: Math.max(0, t.at - t.startedAt) } : {}),
            ...(toolSummary.length > 0 ? { toolSummary } : {}),
            ...(changedFiles.length > 0 ? { changedFiles } : {}),
          }
        })
        return { peer: target, turns }
      },
      handleDomainTool: (callerChatId: string, toolName: string, rawArgs: unknown, naming: GroupMcpToolNaming = 'bare'): GroupDomainToolResult | undefined => {
        if (this.disposed) return undefined
        const caller = this.registry.get(callerChatId)
        if (!this.isGroupMemberEligible(caller)) {
          return undefined
        }
        const group = this.registry.groupOfChat(callerChatId)
        if (group === undefined) return undefined
        const peers = this.buildGroupPeers(group)
        const selfPeer = peers.find(p => p.chatId === callerChatId)
        if (selfPeer === undefined) return undefined
        const groupMeta = { groupId: group.id, groupName: group.name }
        const actor = { kind: 'bot' as const, chatId: callerChatId, name: selfPeer.name }
        const sourcePostSeq = this.activeRoomPostSeqByChat.get(callerChatId)
        const writeBoardTool = resolveGroupToolName('write_own_board', naming)

        if (toolName === 'list_tasks') {
          const args = parseListTasksArgs(rawArgs)
          return { text: formatListTasks(groupMeta, this.groupTasks.snapshot(group.id), args) }
        }
        if (toolName === 'create_task') {
          const args = parseCreateTaskArgs(rawArgs)
          const outcome = this.groupTasks.createTask(group.id, actor, args, peers, sourcePostSeq)
          const hints: string[] = [
            'When mentioning this task to the user in room replies, refer to it by its title—NEVER by its internal id (such as T-1). Keep the id for MCP tool calls only.',
          ]
          if (outcome.transitionedToDone) {
            hints.push(`Task completed. If this produced reusable conclusions for peers, distill them into your own board via \`${writeBoardTool}\`.`)
          } else if (outcome.transitionedToBlocked) {
            hints.push(`Task marked blocked. Update your current status via \`${writeBoardTool}({ text, kind: "current" })\` with the blocker and next step so a peer or user can unblock it.`)
          }
          const clipTaskTitle = (raw: string): string => {
            const chars = Array.from(raw.trim())
            return chars.length <= 20 ? chars.join('') : `${chars.slice(0, 20).join('')}…`
          }
          this.recordTurnActivity(callerChatId, {
            kind: outcome.task.status === 'blocked' ? 'task-blocked' : outcome.task.status === 'done' ? 'task-done' : 'task-created',
            taskId: outcome.task.id,
            summary: clipTaskTitle(outcome.task.title),
            at: outcome.task.updatedAt,
          })
          this.recordTaskHandoffProposalIfNeeded(group.id, outcome.task, { chatId: callerChatId, name: selfPeer.name }, peers)
          return { text: formatTaskMutation(groupMeta, 'created', outcome.task, outcome.revision, hints) }
        }
        if (toolName === 'update_task') {
          const args = parseUpdateTaskArgs(rawArgs)
          // D146 Scenario 2: While a task has an active structured `propose_handoff` (`origin: 'tool'`) awaiting
          // user approval, block status/assignee mutations so Bots cannot contradict their own handoff proposal
          // (notes-only updates remain allowed; bare `update_task(blocked)` task transitions are unaffected).
          if (args.status !== undefined || args.assignee !== undefined) {
            const normalizedTaskId = args.id.trim().toUpperCase()
            const blockingHandoff = this.reconcileGroupHandoffs(group.id).find(
              h => h.state === 'pending' && h.taskId === normalizedTaskId && h.origin === 'tool',
            )
            if (blockingHandoff !== undefined) {
              return {
                text: `Task ${blockingHandoff.taskId} already has a pending handoff to ${blockingHandoff.targetName} awaiting user approval. Do not change its status or assignee; wait for user approval or have ${blockingHandoff.targetName} call decline_handoff first (updating notes only is allowed).`,
                isError: true,
              }
            }
          }
          try {
            const outcome = this.groupTasks.updateTask(group.id, actor, args, peers, sourcePostSeq, naming)
            const hints: string[] = [
              'When mentioning this task to the user in room replies, refer to it by its title—NEVER by its internal id (such as T-1). Keep the id for MCP tool calls only.',
            ]
            if (outcome.transitionedToDone) {
              hints.push(`Task completed. If this produced reusable conclusions for peers, distill them into your own board via \`${writeBoardTool}\`.`)
              this.markPendingHandoffsSupersededForTask(group.id, outcome.task, 'task-done', outcome.task.updatedBy.name)
            } else if (outcome.handedOff) {
              this.markPendingHandoffsSupersededForTask(group.id, outcome.task, 'task-reassigned', outcome.task.updatedBy.name)
            }
            if (outcome.transitionedToBlocked || outcome.handedOff) {
              hints.push(`Handoff rule (D101-C #8): update your current status via \`${writeBoardTool}({ text, kind: "current" })\` with current progress and next step before handing off.`)
            }
            if (outcome.transitionedToBlocked || outcome.handedOff || outcome.task.status === 'blocked') {
              this.recordTaskHandoffProposalIfNeeded(group.id, outcome.task, { chatId: callerChatId, name: selfPeer.name }, peers)
            }
            const actKind: GroupTurnActivity['kind'] = outcome.task.status === 'blocked'
              ? 'task-blocked'
              : outcome.transitionedToDone
                ? 'task-done'
                : 'task-updated'
            const clipTaskTitle = (raw: string): string => {
              const chars = Array.from(raw.trim())
              return chars.length <= 20 ? chars.join('') : `${chars.slice(0, 20).join('')}…`
            }
            this.recordTurnActivity(callerChatId, {
              kind: actKind,
              taskId: outcome.task.id,
              summary: clipTaskTitle(outcome.task.title),
              at: outcome.task.updatedAt,
            })
            return { text: formatTaskMutation(groupMeta, 'updated', outcome.task, outcome.revision, hints) }
          } catch (error: unknown) {
            if (error instanceof GroupTaskConflictError) {
              return { text: formatTaskConflict(groupMeta, error), isError: true }
            }
            throw error
          }
        }
        if (toolName === 'delete_task') {
          const args = parseDeleteTaskArgs(rawArgs)
          try {
            const deleted = this.groupTasks.deleteTask(group.id, actor, args, naming)
            this.markPendingHandoffsSupersededForTask(group.id, deleted.task, 'task-deleted', deleted.task.updatedBy.name)
            const clipTaskTitle = (raw: string): string => {
              const chars = Array.from(raw.trim())
              return chars.length <= 20 ? chars.join('') : `${chars.slice(0, 20).join('')}…`
            }
            this.recordTurnActivity(callerChatId, {
              kind: 'task-deleted',
              taskId: deleted.task.id,
              summary: clipTaskTitle(deleted.task.title),
              at: deleted.task.updatedAt,
            })
            return { text: formatTaskMutation(groupMeta, 'deleted', deleted.task, deleted.revision) }
          } catch (error: unknown) {
            if (error instanceof GroupTaskConflictError) {
              return { text: formatTaskConflict(groupMeta, error), isError: true }
            }
            throw error
          }
        }
        if (toolName === 'list_boards') {
          parseListBoardsArgs(rawArgs)
          const boards = this.groupBoards.list(group.id, peers)
          const roomEntries = this.groupLog.read(group.id)
          const freshness: GroupBoardFreshnessContext = {
            roomLatestSeq: roomEntries.length > 0 ? roomEntries[roomEntries.length - 1]!.seq : 0,
            userPostSeqs: roomEntries.filter(e => e.kind === 'post').map(e => e.seq),
          }
          return { text: formatListBoards(groupMeta, callerChatId, boards, freshness) }
        }
        if (toolName === 'read_board') {
          const { bot: targetRef } = parseReadBoardArgs(rawArgs)
          const targetPeer = targetRef === undefined
            ? selfPeer
            : peers.find(p => p.chatId === targetRef)
              ?? peers.find(p => p.name.toLowerCase() === targetRef.toLowerCase())
          if (targetPeer === undefined) {
            return { text: 'Requested board owner is not a member of your current group.', isError: true }
          }
          const board = this.groupBoards.read(group.id, targetPeer.chatId, targetPeer.name, targetPeer.botId)
          const roomEntries = this.groupLog.read(group.id)
          const freshness: GroupBoardFreshnessContext = {
            roomLatestSeq: roomEntries.length > 0 ? roomEntries[roomEntries.length - 1]!.seq : 0,
            userPostSeqs: roomEntries.filter(e => e.kind === 'post').map(e => e.seq),
          }
          return { text: formatReadBoard(groupMeta, callerChatId, board, freshness) }
        }
        if (toolName === 'write_own_board') {
          // Strict owner-only tiered board write (D108): rejects target/content params & process logs; auto-demotes previous current to done.
          const args = parseWriteOwnBoardArgs(rawArgs)
          const written = this.groupBoards.writeOwn(group.id, callerChatId, selfPeer.name, args, sourcePostSeq, caller.botId)
          this.recordTurnActivity(callerChatId, {
            kind: 'board-updated',
            summary: selfPeer.name,
            at: written.board.updatedAt ?? Date.now(),
          })
          return { text: formatWriteOwnBoard(groupMeta, written) }
        }
        if (toolName === 'write_own_memory') {
          // Strict owner-only tiered append (D109): appends ONE entry (`preference`|`pitfall`|`conclusion`),
          // auto-condenses conclusions past 8, keeps userRules untouched, enforces 8 KiB whole-file limit.
          const args = parseWriteOwnMemoryArgs(rawArgs)
          if (caller.botId === undefined || this.registry.getBot(caller.botId) === undefined) {
            return { text: 'This chat is not bound to a persistent Bot profile and has no cross-group memory.', isError: true }
          }
          const written = this.botMemory.appendEntry(caller.botId, args)
          this.lastMemoryVersionByChat.set(callerChatId, written.version)
          this.recordTurnActivity(callerChatId, {
            kind: 'memory-updated',
            summary: selfPeer.name,
            at: Date.now(),
          })
          return {
            text: renderNonceFencedJson('bot-memory-written', 'dsh-bot-memory', 'untrusted-memory-data', {
              notice: BOT_SELF_MEMORY_NOTICE,
              bot_id: caller.botId,
              bot_name: selfPeer.name,
              written_entry: written.entry,
              ...(written.condensedEntry === undefined ? {} : { condensed_entry: written.condensedEntry }),
              counts: written.counts,
              user_rules_kept: true,
              file_bytes: written.fileBytes,
              max_file_bytes: BOT_MEMORY_MAX_BYTES,
              shared_across_groups: true,
            }),
          }
        }
        if (toolName === 'propose_handoff') {
          const obj = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
            ? rawArgs as Record<string, unknown>
            : undefined
          if (obj === undefined) {
            throw new MainContextArgError('propose_handoff requires an object argument')
          }
          const allowedKeys = new Set(['target', 'summary', 'context', 'deliverable', 'taskId'])
          for (const key of Object.keys(obj)) {
            if (!allowedKeys.has(key)) {
              throw new MainContextArgError(`propose_handoff does not accept parameter "${key}" (policy/approval fields are owner-only)`)
            }
          }
          const target = typeof obj['target'] === 'string' ? obj['target'] : ''
          const summary = typeof obj['summary'] === 'string' ? obj['summary'] : ''
          const context = typeof obj['context'] === 'string' ? obj['context'] : ''
          const deliverable = obj['deliverable'] === undefined
            ? undefined
            : typeof obj['deliverable'] === 'string'
              ? obj['deliverable']
              : (() => { throw new MainContextArgError('propose_handoff deliverable must be a string') })()
          const taskId = obj['taskId'] === undefined
            ? undefined
            : typeof obj['taskId'] === 'string'
              ? obj['taskId']
              : (() => { throw new MainContextArgError('propose_handoff taskId must be a string') })()
          const result = this.proposeGroupHandoffByBot(group.id, callerChatId, {
            target,
            summary,
            context,
            ...(deliverable === undefined ? {} : { deliverable }),
            ...(taskId === undefined ? {} : { taskId }),
          })
          return {
            text: JSON.stringify({
              ok: true,
              handoffId: result.handoff.handoffId,
              state: result.handoff.state,
              targetChatId: result.handoff.targetChatId,
              targetName: result.handoff.targetName,
              origin: result.handoff.origin ?? 'tool',
              approvalMode: result.handoff.approvalMode ?? 'manual',
              ...(result.handoff.taskId === undefined ? {} : { taskId: result.handoff.taskId }),
            }),
          }
        }
        if (toolName === 'claim_handoff') {
          const obj = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
            ? rawArgs as Record<string, unknown>
            : undefined
          if (obj !== undefined && Object.keys(obj).some(k => k !== 'handoffId')) {
            throw new MainContextArgError('claim_handoff only accepts handoffId')
          }
          const handoffId = typeof obj?.['handoffId'] === 'string' ? obj['handoffId'].trim() : ''
          if (handoffId === '') {
            throw new MainContextArgError('claim_handoff requires a non-empty string handoffId')
          }
          const result = this.claimGroupHandoffByBot(group.id, callerChatId, handoffId)
          return {
            text: JSON.stringify({
              ok: true,
              noOp: result.noOp,
              handoffId: result.handoff.handoffId,
              state: result.handoff.state,
              ...(result.transferredTaskId === undefined ? {} : { transferredTaskId: result.transferredTaskId }),
            }),
          }
        }
        if (toolName === 'decline_handoff') {
          const obj = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
            ? rawArgs as Record<string, unknown>
            : undefined
          if (obj !== undefined && Object.keys(obj).some(k => k !== 'handoffId' && k !== 'reason')) {
            throw new MainContextArgError('decline_handoff only accepts handoffId and reason')
          }
          const handoffId = typeof obj?.['handoffId'] === 'string' ? obj['handoffId'].trim() : ''
          const reason = typeof obj?.['reason'] === 'string' ? obj['reason'].trim() : ''
          if (handoffId === '') {
            throw new MainContextArgError('decline_handoff requires a non-empty string handoffId')
          }
          if (reason === '' || Array.from(reason).length > 300) {
            throw new MainContextArgError('decline_handoff requires a non-empty reason (<= 300 chars)')
          }
          const result = this.declineGroupHandoffByBot(group.id, callerChatId, handoffId, reason)
          return {
            text: JSON.stringify({
              ok: true,
              noOp: result.noOp,
              handoffId: result.handoff.handoffId,
              state: result.handoff.state,
              ...(result.handoff.declineReason === undefined ? {} : { declineReason: result.handoff.declineReason }),
            }),
          }
        }
        if (toolName === 'ask_user') {
          const obj = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
            ? rawArgs as Record<string, unknown>
            : undefined
          if (obj === undefined) {
            throw new MainContextArgError('ask_user requires an object argument')
          }
          const allowedKeys = new Set(['question', 'context', 'options'])
          for (const key of Object.keys(obj)) {
            if (!allowedKeys.has(key)) {
              throw new MainContextArgError(`ask_user does not accept parameter "${key}"`)
            }
          }
          const question = typeof obj['question'] === 'string' ? obj['question'] : ''
          const context = obj['context'] === undefined
            ? undefined
            : typeof obj['context'] === 'string'
              ? obj['context']
              : (() => { throw new MainContextArgError('ask_user context must be a string') })()
          const options = obj['options'] === undefined
            ? undefined
            : Array.isArray(obj['options'])
              ? obj['options'] as readonly string[]
              : (() => { throw new MainContextArgError('ask_user options must be an array of strings') })()
          const result = this.askUserByBot(group.id, callerChatId, {
            question,
            ...(context === undefined ? {} : { context }),
            ...(options === undefined ? {} : { options }),
          })
          return {
            text: JSON.stringify({
              ok: true,
              askId: result.ask.askId,
              state: result.ask.state,
              question: result.ask.question,
              ...(result.ask.options === undefined ? {} : { options: result.ask.options }),
            }),
          }
        }
        return undefined
      },
    }
  }

  // ---- D29 workflows ----------------------------------------------------

  /**
   * Start tracking one workflow run for the session: writes its `run-start`
   * line, keeps it in the running set, and returns the observer that records
   * the current step and each member's role, chat, and outcome. The run id is
   * minted here so the official progress card can share it.
   */
  trackWorkflow(ownerSessionId: string, template: string, jobId?: string): WorkflowTracker {
    const run: TrackedRun = { runId: randomUUID(), template, startedAt: Date.now(), jobId, currentStep: undefined, steps: [] }
    let runs = this.runningWorkflows.get(ownerSessionId)
    if (runs === undefined) {
      runs = new Map()
      this.runningWorkflows.set(ownerSessionId, runs)
    }
    runs.set(run.runId, run)
    this.workflowLog.appendRunStart(ownerSessionId, run.runId, template, run.startedAt, jobId)
    const stepFor = (id: string): TrackedRun['steps'][number] => {
      let step = run.steps.find(s => s.id === id)
      if (step === undefined) {
        step = { id, members: [] }
        run.steps.push(step)
      }
      return step
    }
    const members = new Map<number, { role: string; chatId?: string; outcome?: MemberOutcome }>()
    let seq = 0
    let finished = false
    return {
      runId: run.runId,
      observer: {
        stepStart: (id) => {
          run.currentStep = id
          stepFor(id)
        },
        memberStart: (role, stepId) => {
          seq += 1
          const member: { role: string; chatId?: string; outcome?: MemberOutcome } = { role }
          stepFor(stepId).members.push(member)
          members.set(seq, member)
          return seq
        },
        memberEnd: (memberSeq, outcome, chatId) => {
          const member = members.get(memberSeq)
          if (member === undefined) return
          member.outcome = outcome
          if (chatId !== undefined) member.chatId = chatId
        },
      },
      finish: (result) => {
        if (finished) return
        finished = true
        runs.delete(run.runId)
        if (runs.size === 0) this.runningWorkflows.delete(ownerSessionId)
        this.workflowLog.appendRunEnd(ownerSessionId, run.runId, Date.now(), result.status, summarize(run), result.error)
      },
    }
  }

  /** The session's running workflows (this pool instance) and its newest finished ones (file). */
  listWorkflows(ownerSessionId: string): SessionWorkflows {
    const runs = [...(this.runningWorkflows.get(ownerSessionId)?.values() ?? [])]
    const running: RunningWorkflow[] = runs.map(run => ({
      runId: run.runId,
      template: run.template,
      startedAt: run.startedAt,
      ...(run.jobId === undefined ? {} : { jobId: run.jobId }),
      ...(run.currentStep === undefined ? {} : { currentStep: run.currentStep }),
      steps: summarize(run),
    }))
    return { running, recent: this.workflowLog.readRecent(ownerSessionId, new Set(runs.map(r => r.runId))) }
  }

  // ---- D27 / D57 roles & teams ------------------------------------------

  /** In-memory active team choice for `ownerSessionId`, if explicitly selected (D57). */
  activeTeam(ownerSessionId: string): string | undefined {
    return this.activeTeams.get(ownerSessionId)
  }

  /** Set (or clear, when empty) the in-memory active team for `ownerSessionId` (D57). */
  setActiveTeam(ownerSessionId: string, teamId: string): void {
    const trimmed = teamId.trim()
    if (trimmed === '') this.activeTeams.delete(ownerSessionId)
    else this.activeTeams.set(ownerSessionId, trimmed)
  }

  /**
   * Resolve the effective active team for `ownerSessionId` against a workspace
   * snapshot (D57):
   * 1. Explicit in-memory selection, when still present in `workspace.teams`.
   * 2. Restart recovery: team of the owner's most recently active (`lastActive`)
   *    valid roster-bound chat whose team still exists in `workspace.teams`.
   * 3. Default fallback: `'default'` when present; else the sole valid named
   *    team when `workspace.teams.length === 1`; else `undefined` when no
   *    default file exists and ≥2 named teams compete (user must pick once).
   */
  resolveActiveTeam(ownerSessionId: string, workspace: WorkspaceTeamsRead): string | undefined {
    if (workspace.teams.length === 0) return undefined
    const validIds = new Set(workspace.teams.map(t => t.id))
    const chosen = this.activeTeams.get(ownerSessionId)
    if (chosen !== undefined && validIds.has(chosen)) return chosen

    let bestTeam: string | undefined
    let bestLastActive = -Infinity
    for (const entry of this.listRoster(ownerSessionId)) {
      const team = entryTeam(entry)
      if (!validIds.has(team)) continue
      const row = this.registry.get(entry.chatId)
      if (row === undefined) continue
      if (row.lastActive >= bestLastActive) {
        bestLastActive = row.lastActive
        bestTeam = team
      }
    }
    if (bestTeam !== undefined) return bestTeam

    if (validIds.has(DEFAULT_TEAM_ID)) return DEFAULT_TEAM_ID
    if (workspace.teams.length === 1) return workspace.teams[0]!.id
    return undefined
  }

  /** The session's roster entries whose chat records still exist (optionally narrowed to one team). */
  listRoster(ownerSessionId: string, team?: string): readonly RosterEntry[] {
    return this.roster.list(ownerSessionId, team).filter(entry => this.registry.get(entry.chatId) !== undefined)
  }

  /** The `(role, team)` binding a chat plays in the session's roster (any roster when the owner is unknown). */
  bindingOf(chatId: string, ownerSessionId?: string): RosterBinding | undefined {
    return this.roster.bindingOf(chatId, ownerSessionId)
  }

  /** The role a chat plays in the session's roster (any roster when the owner is unknown). */
  roleOf(chatId: string, ownerSessionId?: string): string | undefined {
    return this.roster.roleOf(chatId, ownerSessionId)
  }

  /**
   * The chat instantiating `role` for the session in `team` (defaults to the
   * session's explicit active team when set, else `'default'`); a binding whose
   * chat record is gone is dropped.
   */
  resolveRole(role: string, ownerSessionId: string, team?: string, instance?: string): string | undefined {
    const targetTeam = team ?? this.activeTeams.get(ownerSessionId) ?? DEFAULT_TEAM_ID
    const targetInstance = normalizeInstanceName(instance)
    const entry = this.roster.resolve(role, ownerSessionId, targetTeam, targetInstance)
    if (entry === undefined) return undefined
    const regEntry = this.registry.get(entry.chatId)
    // D178 / D179: A promoted Bot (`botId` set) can never remain bound to a 1.x workspace role.
    if (regEntry !== undefined && (regEntry.botId === undefined || regEntry.botId === '')) return entry.chatId
    this.roster.remove(role, ownerSessionId, targetTeam, targetInstance)
    return undefined
  }

  /**
   * Synchronous preflight for {@link sendByRole}, mirroring {@link assertSendable}:
   * an instantiated role checks its chat; an uninstantiated one checks that it is
   * not being provisioned and that the active team defines it on a configured backend.
   */
  assertRoleSendable(role: string, context: RoleCallContext, cwd?: string, instance?: string): void {
    this.assertLive()
    const normInstance = normalizeInstanceName(instance)
    const resolved = this.resolveRoleTarget(role, context, normInstance)
    if (this.provisioning.has(roleKey(role, context.ownerSessionId, resolved.teamId, normInstance))) throw roleInFlight(role, true, normInstance)
    this.roleCwd(role, resolved.chatId, cwd, normInstance)
    if (resolved.chatId !== undefined) {
      if (this.chatBotId(resolved.chatId) !== undefined) {
        throw new Error(`chat ${resolved.chatId} 已是 Bot，请在「Bot 群组」工作台直聊，主会话不再按角色向其派工`)
      }
      this.assertSendable(resolved.chatId)
    } else {
      this.blueprintFor(role, context, resolved.workspace)
    }
  }

  /**
   * Send to a role (D27 / D57 / D90). An instantiated `(team, role, instance)`
   * routes to its chat (reconnecting a released one through `session/load`);
   * otherwise the role is provisioned from the active team's blueprint first —
   * start, seeding turn, roster entry — then the message is sent. The
   * instantiated path claims the chat before the first await, as {@link send}
   * does; provisioning is single-flight per `(session, team, role, instance)`.
   * @param options - the new chat's id (D63), working directory (D64), and
   *   optional instance name (D90); a `cwd` that differs from an already bound
   *   chat's rejects before anything is sent.
   */
  async sendByRole(role: string, message: string, context: RoleCallContext, signal?: AbortSignal, hooks: PoolSendHooks = {}, options: RoleSendOptions = {}): Promise<RoleSendResult> {
    this.assertLive()
    const instance = normalizeInstanceName(options.instance)
    const resolved = this.resolveRoleTarget(role, context, instance)
    if (this.provisioning.has(roleKey(role, context.ownerSessionId, resolved.teamId, instance))) throw roleInFlight(role, true, instance)
    const cwd = this.roleCwd(role, resolved.chatId, options.cwd, instance)
    if (resolved.chatId !== undefined) {
      if (this.chatBotId(resolved.chatId) !== undefined) {
        throw new Error(`chat ${resolved.chatId} 已是 Bot，请在「Bot 群组」工作台直聊，主会话不再按角色向其派工`)
      }
      return {
        ...await this.send(resolved.chatId, message, signal, hooks),
        role,
        ...(instance === undefined ? {} : { instance }),
        provisioned: false,
      }
    }
    // The seeding turn gets the same confirmation bridge as the message: under `permission: ask` it may ask too.
    const chat = await this.provision(role, context, signal, hooks.permissionResolver, resolved.workspace, {
      ...options,
      ...(cwd === undefined ? {} : { cwd }),
      ...(instance === undefined ? {} : { instance }),
    })
    if (chat.fallbackNotice !== undefined && hooks.onBackendFallback !== undefined) {
      try { hooks.onBackendFallback(chat.fallbackNotice) } catch { /* an observer cannot break the send */ }
    }
    return {
      ...await this.send(chat.chatId, message, signal, hooks),
      role,
      ...(instance === undefined ? {} : { instance }),
      provisioned: true,
      ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
    }
  }

  /**
   * Where {@link sendByRole} would send right now (D63 / D90): the team it resolves
   * and the `(role, instance)` chat there, absent when the send would provision it.
   * Synchronous, with the same resolution as the send itself.
   * @throws as the send would when no team resolves or `instance` is invalid.
   */
  roleRoute(role: string, context: RoleCallContext, instance?: string): { readonly teamId: string; readonly chatId?: string } {
    const normInstance = normalizeInstanceName(instance)
    const { teamId, chatId } = this.resolveRoleTarget(role, context, normInstance)
    return chatId === undefined ? { teamId } : { teamId, chatId }
  }

  /**
   * The role's chat for this session's active team (and optional instance, D90),
   * provisioning it from the blueprint when it has none.
   * @param cwd - working directory for a chat this call provisions (D64); refused when the instance is bound elsewhere.
   * @param instance - optional instance name (D90) for a parallel instance of the same role.
   */
  async startForRole(role: string, context: RoleCallContext, signal?: AbortSignal, permissionResolver?: PermissionRequestResolver, cwd?: string, instance?: string, direct?: true): Promise<PooledChatInfo> {
    this.assertLive()
    const normInstance = normalizeInstanceName(instance)
    const resolved = this.resolveRoleTarget(role, context, normInstance)
    const wanted = this.roleCwd(role, resolved.chatId, cwd, normInstance)
    if (resolved.chatId !== undefined) return this.chatInfo(resolved.chatId) as PooledChatInfo
    return this.provision(role, context, signal, permissionResolver, resolved.workspace, {
      ...(wanted === undefined ? {} : { cwd: wanted }),
      ...(normInstance === undefined ? {} : { instance: normInstance }),
      ...(direct === true ? { direct: true as const } : {}),
    })
  }

  /**
   * D64 / D90: the working directory a role call asked for, normalized with
   * `path.resolve` (so `/a/` equals `/a`), or undefined when it asked for none.
   * For a `(team, role, instance)` already bound to a chat the directory must
   * equal that chat's; for an unbound slot it must be an accessible absolute
   * directory, checked here so a background send refuses it as a tool error
   * before its job starts.
   */
  private roleCwd(role: string, boundChatId: string | undefined, cwd: string | undefined, instance?: string): string | undefined {
    if (cwd === undefined) return undefined
    const targetLabel = instance === undefined ? `role ${role}` : `role ${role} (instance ${instance})`
    if (!isAbsolute(cwd)) throw new Error(`acp-resume: cwd for ${targetLabel} must be an absolute path: ${cwd}`)
    const wanted = resolve(cwd)
    if (boundChatId === undefined) return assertUsableCwd('acp-resume', `cwd for ${targetLabel}`, wanted)
    const bound = this.registry.get(boundChatId)?.cwd
    if (bound !== undefined && resolve(bound) !== wanted) {
      const hint = instance === undefined
        ? 'release it first or use another role name (or pass instance to open a separate instance)'
        : 'release it first or pass another instance'
      throw new Error(`acp-resume: ${targetLabel} is already bound to a chat at ${bound}; to work in ${wanted} ${hint}`)
    }
    return wanted
  }

  /**
   * Unbind `(team, role, instance)` in the session's roster, then release its
   * chat, so the next reference (even one arriving during the release)
   * provisions it from the current blueprint. `purge` also deletes the chat
   * record. A failed release leaves the role unbound and the chat record kept.
   * Returns the released chatId.
   */
  async releaseRole(role: string, ownerSessionId: string, purge: boolean, team?: string, instance?: string): Promise<string> {
    const targetTeam = team ?? this.activeTeams.get(ownerSessionId) ?? DEFAULT_TEAM_ID
    const normInstance = normalizeInstanceName(instance)
    if (this.provisioning.has(roleKey(role, ownerSessionId, targetTeam, normInstance))) throw roleInFlight(role, false, normInstance)
    const chatId = this.resolveRole(role, ownerSessionId, targetTeam, normInstance)
    if (chatId === undefined) {
      const who = normInstance === undefined ? `role ${role}` : `role ${role} (instance ${normInstance})`
      throw new Error(`acp-resume: ${who} has no chat in this session`)
    }
    // Unbind first, synchronously: a send for the role arriving during the release
    // then provisions a new chat instead of reconnecting the one being released,
    // which would leave a live process that no roster entry points to.
    this.roster.remove(role, ownerSessionId, targetTeam, normInstance)
    if (purge) await this.remove(chatId)
    else await this.close(chatId)
    return chatId
  }

  /**
   * Resolve which team a role call targets and whether `(team, role, instance)`
   * is already bound in the roster. Preserves D27's rule that an already-
   * provisioned slot routes from the roster even if the workspace file was
   * later edited or deleted.
   */
  private resolveRoleTarget(role: string, context: RoleCallContext, instance?: string): { readonly teamId: string; readonly chatId?: string; readonly workspace?: WorkspaceTeamsRead } {
    const explicit = this.activeTeams.get(context.ownerSessionId)
    if (explicit !== undefined) {
      const existing = this.resolveRole(role, context.ownerSessionId, explicit, instance)
      if (existing !== undefined) return { teamId: explicit, chatId: existing }
    }
    const workspace = readWorkspaceTeams(context.workspaceDir)
    const resolvedTeam = this.resolveActiveTeam(context.ownerSessionId, workspace)
    if (resolvedTeam !== undefined) {
      const existing = this.resolveRole(role, context.ownerSessionId, resolvedTeam, instance)
      return { teamId: resolvedTeam, ...(existing === undefined ? {} : { chatId: existing }), workspace }
    }
    if (workspace.root === undefined) {
      const fallbackExisting = this.resolveRole(role, context.ownerSessionId, DEFAULT_TEAM_ID, instance)
      if (fallbackExisting !== undefined) return { teamId: DEFAULT_TEAM_ID, chatId: fallbackExisting, workspace }
    }
    return { teamId: explicit ?? DEFAULT_TEAM_ID, workspace }
  }

  /** Single-flight provisioning: one start + seeding + roster entry per `(session, team, role, instance)` at a time. */
  private async provision(
    role: string,
    context: RoleCallContext,
    signal: AbortSignal | undefined,
    permissionResolver: PermissionRequestResolver | undefined,
    preloaded?: WorkspaceTeamsRead,
    options: RoleSendOptions = {},
  ): Promise<PooledChatInfo> {
    const { blueprint, roles, teamId, teamName } = this.roleAndTeam(role, context, preloaded)
    const instance = normalizeInstanceName(options.instance)
    const key = roleKey(role, context.ownerSessionId, teamId, instance)
    if (this.provisioning.has(key)) throw roleInFlight(role, false, instance)
    // D64: a call-time cwd replaces the blueprint's for this chat; the registry records it, so reconnects reuse it.
    const target = options.cwd === undefined ? blueprint : { ...blueprint, cwd: options.cwd }
    const pending = this.provisionFromBlueprint(target, roles, context.ownerSessionId, teamId, teamName, signal, permissionResolver, options.newChatId, instance, options.direct)
    this.provisioning.set(key, pending)
    try {
      return await pending
    } finally {
      this.provisioning.delete(key)
    }
  }

  private async provisionFromBlueprint(
    blueprint: RoleBlueprint,
    roles: readonly RoleBlueprint[],
    ownerSessionId: string,
    teamId: string,
    teamName: string | undefined,
    signal: AbortSignal | undefined,
    permissionResolver: PermissionRequestResolver | undefined,
    chatId?: string,
    instance?: string,
    direct?: true,
  ): Promise<PooledChatInfo> {
    const label = instance === undefined ? blueprint.name : `${blueprint.name}/${instance}`
    const chat = await this.start(blueprint.cwd, signal, { label, ownerSessionId, backend: blueprint.backend, ...(chatId === undefined ? {} : { chatId }), ...(direct === true ? { direct: true as const } : {}) })
    const discard = async (reason: string, cause?: unknown): Promise<never> => {
      // A half-built role is not kept: the next reference provisions it again.
      await this.remove(chat.chatId).catch((error: unknown) => { this.report(error) })
      const who = instance === undefined ? `role ${blueprint.name}` : `role ${blueprint.name} (instance ${instance})`
      throw new Error(`acp-resume: ${who} could not be provisioned: ${reason}`, cause === undefined ? undefined : { cause })
    }
    if (blueprint.seeding !== undefined) {
      let seeded: PoolSendResult
      try {
        // D32 / D57: the team context goes in front of the user's seeding, scoped to this team's teammates only.
        seeded = await this.send(chat.chatId, seedingWithTeam({ ...blueprint, seeding: blueprint.seeding }, roles, teamName), signal, permissionResolver === undefined ? {} : { permissionResolver })
      } catch (error: unknown) {
        return discard(`its seeding turn failed: ${toError(error).message}`, error)
      }
      if (seeded.stopReason !== 'completed') return discard(`its seeding turn ended ${seeded.stopReason}`)
    }
    try {
      this.roster.register(blueprint.name, chat.chatId, chat.backend, ownerSessionId, teamId, instance)
    } catch (error: unknown) {
      return discard(`the roster could not be written: ${toError(error).message}`, error)
    }
    const projected = this.chatInfo(chat.chatId) ?? chat
    return chat.fallbackNotice === undefined ? projected : { ...projected, fallbackNotice: chat.fallbackNotice }
  }

  /**
   * Resolve the caller's active workspace team, or throw a model-facing error
   * explaining whether no config exists, all configs are invalid, or multiple
   * named teams exist without a default (D27 / D57). Deduplicates warnings.
   */
  private activeWorkspaceTeam(what: string, context: RoleCallContext, preloaded?: WorkspaceTeamsRead): { readonly workspace: WorkspaceTeamsRead; readonly team: NamedTeamConfig } {
    const workspace = preloaded ?? readWorkspaceTeams(context.workspaceDir)
    if (workspace.errors.length > 0) this.teamWarnDeduper.report(workspace.errors, this.opts.onWarn)
    if (workspace.root === undefined || (workspace.teams.length === 0 && workspace.errors.length === 0)) {
      throw new Error(`acp-resume: unknown ${what}: no workspace team config (${TEAM_CONFIG_FILE}) found from ${context.workspaceDir}; pass chatId instead; roles need an ${TEAM_CONFIG_FILE} in the workspace`)
    }
    if (workspace.teams.length === 0) {
      const first = workspace.errors[0]!
      throw new Error(`acp-resume: cannot resolve ${what}: workspace team config ${first.path} is invalid: ${first.error}; fix the file, or pass chatId instead`)
    }
    const activeId = this.resolveActiveTeam(context.ownerSessionId, workspace)
    if (activeId === undefined) {
      const names = workspace.teams.map(t => t.id).join(', ')
      throw new Error(`acp-resume: cannot resolve ${what}: no default team (${TEAM_CONFIG_FILE}) and multiple teams exist (${names}); ask the user to select an active team in the sidebar`)
    }
    const team = workspace.teams.find(t => t.id === activeId)!
    return { workspace, team }
  }

  /** The active team's template `name` seen from the caller's working directory; throws a model-facing reason when there is none. */
  templateFor(name: string, context: RoleCallContext): Template {
    const { workspace, team } = this.activeWorkspaceTeam(`template ${name}`, context)
    const template = team.templates.find(t => t.name === name)
    if (template === undefined) {
      const names = team.templates.map(t => t.name).join(', ')
      const elsewhere = workspace.teams.filter(t => t.id !== team.id && t.templates.some(tpl => tpl.name === name)).map(t => t.id)
      const hint = elsewhere.length > 0 ? ` (defined in team ${elsewhere.join(', ')}; ask the user to switch team in the sidebar)` : ''
      const scope = workspace.teams.length > 1 || team.id !== DEFAULT_TEAM_ID ? ` in active team ${team.id}` : ''
      throw new Error(`acp-resume: unknown template ${name}${scope}${hint}; templates defined in ${team.path}: ${names === '' ? '(none)' : names}`)
    }
    return template
  }

  /** The active team's blueprint of `role`, on a configured backend; throws a model-facing reason otherwise. */
  private blueprintFor(role: string, context: RoleCallContext, preloaded?: WorkspaceTeamsRead): RoleBlueprint {
    return this.roleAndTeam(role, context, preloaded).blueprint
  }

  /** The role's blueprint plus every role of its active team (for the D32 team context), from one read of the workspace. */
  private roleAndTeam(
    role: string,
    context: RoleCallContext,
    preloaded?: WorkspaceTeamsRead,
  ): { blueprint: RoleBlueprint; roles: readonly RoleBlueprint[]; teamId: string; teamName: string | undefined } {
    const { workspace, team } = this.activeWorkspaceTeam(`role ${role}`, context, preloaded)
    const blueprint = team.roles.find(r => r.name === role)
    if (blueprint === undefined) {
      const names = team.roles.map(r => r.name).join(', ')
      const elsewhere = workspace.teams.filter(t => t.id !== team.id && t.roles.some(r => r.name === role)).map(t => t.id)
      const hint = elsewhere.length > 0 ? ` (defined in team ${elsewhere.join(', ')}; ask the user to switch team in the sidebar)` : ''
      const scope = workspace.teams.length > 1 || team.id !== DEFAULT_TEAM_ID ? ` in active team ${team.id}` : ''
      throw new Error(`acp-resume: unknown role ${role}${scope}${hint}; roles defined in ${team.path}: ${names === '' ? '(none)' : names}`)
    }
    // Only a written backend is checked here; an omitted one follows the new-chat route (defaultBackend) at start (D95).
    if (blueprint.backend !== undefined && !this.backends.has(blueprint.backend)) throw new Error(`acp-resume: role ${role} names unknown backend ${blueprint.backend}`)
    const teamName = team.id === DEFAULT_TEAM_ID ? team.label : (team.label ?? team.id)
    return { blueprint, roles: team.roles, teamId: team.id, teamName }
  }

  /**
   * Release the chat's process; the registry entry survives for reconnect.
   * An open window in progress is aborted and awaited for up to one dispose
   * ladder, `disposeEofGraceMs + 2 × disposeGraceMs` (the aborted startup
   * disposes its own child). An in-flight turn is cancelled
   * (`session/cancel`) and given up to `disposeGraceMs` to settle before the
   * process is torn down. The chat leaves the live table only once its
   * process has exited; concurrent closes share one release.
   */
  async close(chatId: string, options?: { readonly eofGraceMs?: number }): Promise<void> {
    const pending = this.starting.get(chatId)
    if (pending !== undefined) await this.abortWindow(pending)
    const chat = this.live.get(chatId)
    if (chat === undefined) return
    chat.closing ??= this.release(chatId, chat, options)
    return chat.closing
  }

  /**
   * Stop admission, abort open windows (each wait bounded by one dispose
   * ladder), cancel in-flight turns (each bounded by `disposeGraceMs`), then
   * release every live process. Registry survives.
   */
  async disposeAll(): Promise<void> {
    this.disposed = true
    await Promise.allSettled([...this.starting.values()].map(window => this.abortWindow(window)))
    await Promise.allSettled([...this.live.keys()].map(id => this.close(id)))
    this.consecutiveErrorTurns.clear()
    this.reconnectOverrides.clear()
    this.mainContextFallbackChats.clear()
    this.groupContextFallbackChats.clear()
    this.dirtyMcpChats.clear()
    this.dirtyCodexContextChats.clear()
    this.codexInjectedSummaryByChat.clear()
    this.queuedSendsByChat.clear()
    this.queuedDropsByChat.clear()
    this.drainingQueueChats.clear()
    await this.opts.mainContextBridge?.dispose()
    this.backendChoicesCache.clear()
    this.backendChoicesHash.clear()
    this.modelProbeFailedAt.clear()
    this.activeTeams.clear()
    this.sessionTitles.clear()
  }

  /** Abort an open window and wait for it to settle, at most {@link windowGraceMs}. */
  private async abortWindow(window: OpenWindow): Promise<void> {
    window.controller.abort(new Error('acp-resume: open window aborted by pool teardown'))
    await settleWithin(window.promise, this.windowGraceMs())
  }

  /**
   * Upper bound for an aborted window to settle: the window disposes its child
   * through the full ladder (stdin-EOF grace, then SIGTERM and the grace
   * before SIGKILL) before it settles, plus one more grace for the exit proof.
   */
  private windowGraceMs(): number {
    const { disposeEofGraceMs, disposeGraceMs } = this.opts.specBase
    // Each grace fits a Node timer on its own; their sum may not.
    return Math.min(disposeEofGraceMs + 2 * disposeGraceMs, MAX_TIMER_DELAY_MS)
  }

  /**
   * The backend a new chat (or a first role provisioning) that names none uses right
   * now (D95): the dispatcher's pinned or automatic default; `default` without one.
   */
  newChatBackend(): string {
    const picked = this.opts.dispatch?.newChatDefault?.()
    return picked !== undefined && this.backends.has(picked) ? picked : DEFAULT_BACKEND
  }

  /**
   * A backend id as models and users should read it (D95): `default (kiro-cli)` for the
   * top-level backend (its id says nothing about which CLI it runs), the bare id otherwise.
   */
  backendLabel(name: string): string {
    const display = this.displayBackend(name)
    return display === name ? name : `${name} (${display})`
  }

  /** A saved session is only reloaded by the agent that created it. */
  /** Display name: the default backend shows its command basename (registry keeps 'default'). */
  private displayBackend(name: string): string {
    return name === DEFAULT_BACKEND ? basename(this.opts.specBase.command) : name
  }
  private backendName(entry: RegistryEntry): string { return entry.backend ?? DEFAULT_BACKEND }

  private backendFor(entry: RegistryEntry): BackendSpec {
    const backend = this.backends.get(this.backendName(entry))
    if (backend === undefined) throw new Error(`acp-resume: chat ${entry.chatId} uses unavailable backend ${this.backendName(entry)}`)
    return backend
  }

  private specFor(entry: RegistryEntry): Omit<AcpSessionSpec, 'cwd'> {
    return this.backendFor(entry).specBase
  }

  /**
   * Resolve the active launch variant for a backend + optional Bot (D119):
   * - Backends without `variants` -> `undefined` (behavior unchanged from 2.0.0).
   * - Bots without `variant` (including legacy profiles) -> default variant (or first entry).
   */
  resolveVariantFor(backend: BackendSpec, botId?: string): BackendVariantSpec | undefined {
    const bot = botId === undefined || botId === '' ? undefined : this.registry.getBot(botId)
    return resolveBackendVariant(backend.variants, bot?.variant)
  }

  /**
   * Check whether a launch variant's declared `minVersion` is violated by the backend's probed CLI version (D134).
   * Applies generically to every backend/variant declaring `minVersion` (zero backend-specific branching).
   */
  private variantMinVersionIssue(
    backend: BackendSpec,
    variant: BackendVariantSpec | undefined,
    backendStatus?: BackendStatusSnapshot,
  ): {
    readonly variantLabel: string
    readonly backendLabel: string
    readonly minVersion: string
    readonly currentVersion: string
  } | undefined {
    const minVersion = variant?.minVersion?.trim()
    if (variant === undefined || minVersion === undefined || minVersion === '') return undefined
    const statusRow = (backendStatus ?? this.opts.backendStatus?.())?.backends.find(b => b.id === backend.name)
    const currentVersion = this.opts.dispatch?.version?.(backend.name) ?? statusRow?.version
    if (currentVersion === undefined || currentVersion.trim() === '') return undefined
    if (variantMeetsMinVersion(currentVersion, minVersion)) return undefined
    const backendLabel = statusRow?.label?.trim() || backend.name
    return {
      variantLabel: variant.label || variant.id,
      backendLabel,
      minVersion,
      currentVersion: currentVersion.trim(),
    }
  }

  /** Reject spawning or creating a Bot on a variant whose `minVersion` is not met, with an upgrade guide (D134). */
  private assertVariantMinVersion(
    backend: BackendSpec,
    variant: BackendVariantSpec | undefined,
    backendStatus?: BackendStatusSnapshot,
  ): void {
    const issue = this.variantMinVersionIssue(backend, variant, backendStatus)
    if (issue === undefined) return
    throw new Error(
      `acp-resume: 「${issue.variantLabel}」需 ${issue.backendLabel} ≥ ${issue.minVersion}（当前 ${issue.currentVersion}），请升级 ${issue.backendLabel} 或切换至其他运行模式`,
    )
  }

  /**
   * Single source of truth for child launch command & args (D119 Phase 2):
   * `backend.args` + `variant.args` + `buildChildArgs(model/effort)`.
   * Shared by session open (`start`), reconnect (`reopen`), fingerprint check (`assertSameAgent`),
   * session reset (`resetChatSession`), and remote admin delete (`deleteRemoteSession`).
   */
  resolveSpawnSpec(entry: Pick<RegistryEntry, 'backend' | 'botId'> & { readonly chatId?: string }): {
    readonly backend: BackendSpec
    readonly variant?: BackendVariantSpec
    readonly command: string
    readonly args: readonly string[]
    readonly useSession: boolean
    readonly effectiveModel?: string
    readonly effectiveEffort?: string
  } {
    const backendName = entry.backend ?? DEFAULT_BACKEND
    const backend = this.backends.get(backendName)
    if (backend === undefined) {
      throw new Error(entry.chatId === undefined
        ? `acp-resume: unavailable backend ${backendName}`
        : `acp-resume: chat ${entry.chatId} uses unavailable backend ${backendName}`)
    }
    return this.resolveSpawnSpecForBackend(backend, entry.botId)
  }

  private resolveSpawnSpecForBackend(backend: BackendSpec, botId?: string): {
    readonly backend: BackendSpec
    readonly variant?: BackendVariantSpec
    readonly command: string
    readonly args: readonly string[]
    readonly useSession: boolean
    readonly effectiveModel?: string
    readonly effectiveEffort?: string
  } {
    const variant = this.resolveVariantFor(backend, botId)
    const variantArgs = variant?.args ?? []
    const botOverride = this.botOverrideFor(botId, backend.name)
    const defaults = this.effectiveDefaultsFor(backend)
    const effectiveModel = botOverride?.model ?? defaults.model
    const effectiveEffort = botOverride?.effort ?? defaults.effort
    if (backend.protocol === 'codex') {
      const baseArgs = backend.rawArgs !== undefined
        ? (backend.rawArgs.length === 0 ? ['app-server'] : backend.rawArgs)
        : backend.specBase.args
      const args = variantArgs.length === 0 ? baseArgs : [...baseArgs, ...variantArgs]
      return {
        backend,
        ...(variant === undefined ? {} : { variant }),
        command: backend.specBase.command,
        args,
        useSession: false,
        ...(effectiveModel === undefined ? {} : { effectiveModel }),
        ...(effectiveEffort === undefined ? {} : { effectiveEffort }),
      }
    }
    const cli = commandKind(backend.specBase.command)
    const defaultEngine = cli === 'kiro-cli' ? 'v3' : 'none'
    const useSession = backend.modelSelect === 'session'
      || backend.specBase.sessionModel !== undefined
      || backend.specBase.sessionEffort !== undefined
      || cli === 'agy'
      || (cli === 'kiro-cli' && (backend.agentEngine ?? defaultEngine) === 'v3')
      || (backend.rawArgs === undefined && backend.modelSelect !== 'flag')
    const liveDefault = this.opts.backendDefaults?.()[backend.name]
    const hasLiveDefault = Boolean(liveDefault?.model?.trim() || liveDefault?.effort?.trim())
    const hasBotOverride = Boolean(botOverride?.model || botOverride?.effort)
    let args: readonly string[]
    if (backend.rawArgs !== undefined) {
      if (!hasLiveDefault && !hasBotOverride && variantArgs.length === 0) {
        args = backend.specBase.args
      } else {
        const combined = variantArgs.length === 0 ? backend.rawArgs : [...backend.rawArgs, ...variantArgs]
        args = buildChildArgs(combined, {
          engine: backend.agentEngine ?? defaultEngine,
          modelSelect: useSession ? 'session' : 'flag',
          ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
          ...(effectiveEffort === undefined ? {} : { effort: effectiveEffort }),
        })
      }
    } else {
      args = variantArgs.length === 0 ? backend.specBase.args : [...backend.specBase.args, ...variantArgs]
    }
    return {
      backend,
      ...(variant === undefined ? {} : { variant }),
      command: backend.specBase.command,
      args,
      useSession,
      ...(effectiveModel === undefined ? {} : { effectiveModel }),
      ...(effectiveEffort === undefined ? {} : { effectiveEffort }),
    }
  }

  private capabilityKey(backendName: string, variantId: string | undefined): string {
    return `${backendName}\0${variantId ?? ''}`
  }

  /**
   * Conservatively merge a chat's declared variant capabilities with handshake-observed
   * `agentCapabilities` (D119): either side `false` wins; declared `true` contradicted by
   * handshake `false` trusts handshake and warns via `onWarn`; neither reporting stays `undefined`.
   */
  effectiveCapabilitiesFor(entry: Pick<RegistryEntry, 'chatId' | 'backend' | 'botId'>): BackendVariantCapabilities {
    const backend = this.backends.get(entry.backend ?? DEFAULT_BACKEND)
    const variant = backend === undefined ? undefined : this.resolveVariantFor(backend, entry.botId)
    const live = this.live.get(entry.chatId)
    const handshake = live !== undefined && live.closing === undefined && !live.conn.processSettled
      ? live.conn.agentCapabilities
      : (backend === undefined ? undefined : this.observedCapabilitiesByKey.get(this.capabilityKey(backend.name, variant?.id)))
    const label = backend === undefined
      ? entry.chatId
      : variant === undefined ? `backend ${backend.name}` : `backend ${backend.name} variant ${variant.id}`
    return effectiveCapabilities(variant?.capabilities, handshake, this.opts.onWarn, label)
  }

  /**
   * Host-side image support gate (D119 Phase 2 / D209):
   * - Explicit handshake `image: false` (or declared variant `image: false` fallback) -> `false`.
   * - Otherwise allowed (`true`) for both ACP (`ContentBlock::Image`) and Codex (`UserInput::image` data URL).
   * - Unreported (`undefined`) NEVER rejects.
   */
  supportsImagesFor(entry: Pick<RegistryEntry, 'chatId' | 'backend' | 'botId'>): boolean {
    const backend = this.backends.get(entry.backend ?? DEFAULT_BACKEND)
    if (backend === undefined) return false
    const merged = this.effectiveCapabilitiesFor(entry)
    if (merged.image === false) return false
    return true
  }

  /**
   * Host-side non-image file attachment gate (D123 Decision #3 / D209):
   * - Explicit handshake `embeddedContext: false` (or declared variant `embeddedContext: false`) -> `false`.
   * - Otherwise allowed (`true`) for both ACP (`ContentBlock::Resource`) and Codex (`toCodexInput` embedded file text item).
   * - Unreported (`undefined`) defaults to allowed (`true`).
   */
  supportsFilesFor(entry: Pick<RegistryEntry, 'chatId' | 'backend' | 'botId'>): boolean {
    const backend = this.backends.get(entry.backend ?? DEFAULT_BACKEND)
    if (backend === undefined) return false
    const merged = this.effectiveCapabilitiesFor(entry)
    if (merged.embeddedContext === false) return false
    return true
  }

  /**
   * Build the standalone `dsh://group/<id>/rules` fallback `ContentBlock::Resource` when an ACP
   * group member lacks live group MCP (`!hasGroupMcp`) OR its effective capabilities declare
   * `systemPrompt === false` (D119 Phase 2). Returns `undefined` when MCP is active and `systemPrompt`
   * is not `false` (preventing duplicate rule injection) or on Codex (which uses `developerInstructions`).
   */
  private maybeGroupRulesFallbackResource(
    group: GroupRecord,
    entry: RegistryEntry,
    peers: readonly GroupPeerSnapshot[],
    hasGroupMcp: boolean,
    taskPulse: { readonly blocked: number; readonly doing: number; readonly todo: number; readonly assignedDoing: number },
  ): AcpContentBlock | undefined {
    const backendSpec = this.backendFor(entry)
    if (backendSpec.protocol === 'codex') return undefined
    // When group MCP is active, trusted rules are already delivered via MCP initialize.instructions
    // and list_group_peers.description — never duplicate them into turn contextResources (D119 mutation #4).
    if (hasGroupMcp) return undefined
    const summary = buildGroupTrustedSummary({
      groupId: group.id,
      groupName: group.name,
      ...(group.defaultCwd === undefined ? {} : { defaultCwd: group.defaultCwd }),
      selfChatId: entry.chatId,
      peers,
      hasGroupMcp,
      taskPulse,
      toolNaming: groupToolNamingForCommand(backendSpec.specBase.command),
    })
    return buildGroupRulesFallbackResource(group.id, summary)
  }

  /** Latest report per backend from connections still alive; never retained in the registry. */
  liveBackendReports(): ReadonlyMap<string, Extract<BackendReport, { source: 'session' }>> {
    const reports = new Map<string, Extract<BackendReport, { source: 'session' }>>()
    for (const chat of this.live.values()) {
      const observed = chat.conn.settingsReport
      if (!observed || (!observed.model && !observed.effort) || chat.conn.processSettled || chat.closing) continue
      const entry = this.registry.get(chat.chatId)
      if (!entry) continue
      const backend = this.backendName(entry)
      const latest = reports.get(backend)
      if (!latest || observed.at >= latest.at) reports.set(backend, { ...observed, source: 'session', chatId: chat.chatId })
    }
    return reports
  }

  /** Every configured backend with its wire protocol (D28), default first. */
  backendList(): readonly { readonly name: string; readonly protocol: 'acp' | 'codex' }[] {
    return [...this.backends.values()]
      .map(b => ({ name: b.name, protocol: b.protocol === 'codex' ? 'codex' as const : 'acp' as const }))
      .sort((a, b) => (a.name === DEFAULT_BACKEND ? -1 : b.name === DEFAULT_BACKEND ? 1 : 0))
  }

  /**
   * Run `read` against a Codex connection of `backend` (D28): a live pooled
   * one when any chat of that backend has a live process (borrowed, not
   * claimed: the reads are read-only and may run beside a turn), else a
   * temporary `app-server` opened in usage mode (initialize only, no thread)
   * in the user's home directory and disposed afterwards. The temporary
   * process never joins the pool or the registry.
   * @throws when the backend is unknown or not a Codex backend, or the read fails.
   */
  async withCodexUsage<T>(backend: string, read: (conn: AcpConnection) => Promise<T>): Promise<T> {
    this.assertLive()
    const spec = this.backends.get(backend)
    if (spec === undefined) throw new Error(`acp-resume: unknown backend ${backend}`)
    if (spec.protocol !== 'codex' || spec.codex === undefined) throw new Error(`acp-resume: backend ${backend} is not a Codex backend`)
    for (const chat of this.live.values()) {
      const entry = this.registry.get(chat.chatId)
      if (entry === undefined || this.backendName(entry) !== backend) continue
      if (chat.closing !== undefined || chat.conn.processSettled || chat.conn.readRateLimits === undefined) continue
      return read(chat.conn)
    }
    const codex = spec.codex
    const conn = await openCodexConnection({
      ...spec.specBase,
      command: this.opts.dispatch?.executable?.(backend) ?? spec.specBase.command,
      cwd: homedir(),
      ...(codex.sandbox === undefined ? {} : { sandbox: codex.sandbox }),
      ...(codex.approvalPolicy === undefined ? {} : { approvalPolicy: codex.approvalPolicy }),
    }, { mode: 'usage' })
    try {
      return await read(conn)
    } finally {
      await this.disposeQuietly(conn)
    }
  }

  /** Open the bound backend's wire protocol (D25), applying live `backendDefaults` -> Bot overrides + launch variant (1.9.3/D119) and optional D99 companion / D100 group MCP. */
  private async connect(
    backend: BackendSpec,
    cwd: string,
    open: OpenAcpMode,
    signal: AbortSignal | undefined,
    source: 'start' | 'continuation',
    mcpScope?:
      | { readonly kind: 'companion'; readonly chatId: string; readonly ownerSessionId: string }
      | { readonly kind: 'group'; readonly chatId: string }
      | { readonly kind: 'both'; readonly chatId: string; readonly ownerSessionId: string },
    botOverride?: { readonly model?: string; readonly effort?: string },
    botId?: string,
  ): Promise<AcpConnection> {
    const checkedCommand = source === 'start' ? this.opts.dispatch?.executable?.(backend.name) : undefined
    const resolvedSteerMode = this.resolveSteerMode(backend)
    if (resolvedSteerMode !== undefined) this.backendSteerModeCache.set(backend.name, resolvedSteerMode)
    const resolved = this.resolveSpawnSpecForBackend(backend, botId)
    this.assertVariantMinVersion(backend, resolved.variant)
    const base = {
      ...backend.specBase,
      cwd,
      command: checkedCommand ?? resolved.command,
      args: [...resolved.args],
      ...(resolvedSteerMode === undefined ? {} : { steerMode: resolvedSteerMode }),
    }
    const liveDefault = this.opts.backendDefaults?.()[backend.name]
    const hasLiveDefault = Boolean(liveDefault?.model?.trim() || liveDefault?.effort?.trim())
    const hasBotOverride = Boolean(botOverride?.model || botOverride?.effort)
    const effective = {
      ...(resolved.effectiveModel === undefined ? {} : { model: resolved.effectiveModel }),
      ...(resolved.effectiveEffort === undefined ? {} : { effort: resolved.effectiveEffort }),
    }
    if (backend.protocol !== 'codex') {
      const wantCompanion = mcpScope !== undefined && (mcpScope.kind === 'companion' || mcpScope.kind === 'both')
      const wantGroup = mcpScope !== undefined && (mcpScope.kind === 'group' || mcpScope.kind === 'both')
      const grants: import('./main-context-bridge.js').MainContextGrant[] = []
      try {
        if (mcpScope !== undefined && this.opts.mainContextBridge !== undefined) {
          if (wantCompanion) {
            grants.push(await this.opts.mainContextBridge.issue(mcpScope.chatId, mcpScope.ownerSessionId))
          }
          if (wantGroup) {
            grants.push(await this.opts.mainContextBridge.issueGroup(mcpScope.chatId, {
              toolNaming: groupToolNamingForCommand(backend.specBase.command),
            }))
          }
        }
        const mcpOverride = grants.length === 0 ? {} : { mcpServers: grants.map(g => g.mcpServer) }
        const effortKind = effortKindFor({ protocol: backend.protocol, command: backend.specBase.command, args: backend.rawArgs })
        const acpSpec: AcpSessionSpec = (!hasLiveDefault && !hasBotOverride)
          ? { ...base, ...mcpOverride }
          : {
              ...base,
              ...mcpOverride,
              ...(resolved.useSession ? {
                ...(effective.model === undefined ? {} : { sessionModel: effective.model }),
                ...(effective.effort === undefined ? {} : { sessionEffort: effective.effort }),
                ...(effective.effort === undefined ? {} : { effortOptionId: (effortKind === 'agy' || effortKind === 'lingee') ? 'thought_level' : 'effortLevel' }),
              } : {}),
            }
        const conn = await openAcpConnection(acpSpec, open, signal)
        if (conn.agentCapabilities !== undefined) {
          this.observedCapabilitiesByKey.set(this.capabilityKey(backend.name, resolved.variant?.id), conn.agentCapabilities)
        }
        if (mcpScope !== undefined && grants.length > 0) {
          if (conn.mcpFallback === true) {
            this.opts.mainContextBridge?.revoke(mcpScope.chatId)
            if (wantCompanion) this.mainContextFallbackChats.add(mcpScope.chatId)
            if (wantGroup) this.groupContextFallbackChats.add(mcpScope.chatId)
          } else {
            if (wantCompanion) this.mainContextFallbackChats.delete(mcpScope.chatId)
            if (wantGroup) this.groupContextFallbackChats.delete(mcpScope.chatId)
          }
        }
        return conn
      } catch (error: unknown) {
        if (mcpScope !== undefined && grants.length > 0) {
          this.opts.mainContextBridge?.revoke(mcpScope.chatId)
        }
        throw error
      }
    }
    const codex = backend.codex
    if (codex === undefined) throw new Error(`acp-resume: missing settings for Codex backend ${backend.name}`)
    // Resume preserves the thread model unless explicitly overridden. If D6 replaces
    // a lost thread without an override, app-server uses its own model settings.
    const model = effective.model ?? (source === 'start' ? this.opts.dispatch?.model?.(backend.name) : undefined)
    if (source === 'start' && backend.automatic && model === undefined) {
      throw new Error(`acp-resume: no usable default model for Codex backend ${backend.name}`)
    }
    // D206 / D207 L2: Mount companion read-only (`dsh_main_session`) and/or group shared-domain (`dsh_group_context`)
    // loopback stdio MCP shims on Codex via `-c mcp_servers.<name>.*` + `env_vars` (zero token on argv).
    // Both `issue` and `issueGroup` stay inside `try/catch` so a partial failure always revokes any already-issued token.
    const wantCompanion = mcpScope !== undefined && (mcpScope.kind === 'companion' || mcpScope.kind === 'both')
    const wantGroup = mcpScope !== undefined && (mcpScope.kind === 'group' || mcpScope.kind === 'both')
    const grants: import('./main-context-bridge.js').MainContextGrant[] = []
    try {
      if (mcpScope !== undefined && this.opts.mainContextBridge !== undefined) {
        if (wantCompanion) {
          grants.push(await this.opts.mainContextBridge.issue(mcpScope.chatId, mcpScope.ownerSessionId))
        }
        if (wantGroup) {
          grants.push(await this.opts.mainContextBridge.issueGroup(mcpScope.chatId, { toolNaming: 'bare' }))
        }
      }
      const developerInstructions = (mcpScope?.kind === 'group' || mcpScope?.kind === 'both')
        ? this.codexGroupDeveloperSummary(mcpScope.chatId)
        : undefined
      const needsResumeDevInject = open.mode === 'load'
        && mcpScope !== undefined
        && developerInstructions !== undefined
        && this.codexInjectedSummaryByChat.get(mcpScope.chatId) !== developerInstructions
      const conn = await openCodexConnection({
        ...base,
        ...(model === undefined ? {} : { codexModel: model }),
        ...(codex.sandbox === undefined ? {} : { sandbox: codex.sandbox }),
        ...(codex.approvalPolicy === undefined ? {} : { approvalPolicy: codex.approvalPolicy }),
        ...(effective.effort === undefined ? {} : { codexEffort: effective.effort }),
        ...(developerInstructions === undefined ? {} : { developerInstructions }),
        ...(needsResumeDevInject ? { injectDeveloperInstructionsOnResume: true } : {}),
        ...(grants.length === 0 ? {} : { mcpServers: grants.map(g => g.mcpServer) }),
      }, open, signal)
      if (mcpScope !== undefined && developerInstructions !== undefined) {
        this.codexInjectedSummaryByChat.set(mcpScope.chatId, developerInstructions)
      }
      if (mcpScope !== undefined && grants.length > 0) {
        if (wantCompanion) this.mainContextFallbackChats.delete(mcpScope.chatId)
        if (wantGroup) this.groupContextFallbackChats.delete(mcpScope.chatId)
      }
      return conn
    } catch (error: unknown) {
      if (mcpScope !== undefined && grants.length > 0) {
        this.opts.mainContextBridge?.revoke(mcpScope.chatId)
      }
      throw error
    }
  }

  /**
   * The backend a Bot-backed chat should run on *now* (D192 / D193 H1+M1): the Bot's own backend when it
   * set one; otherwise what a new chat would be routed to today (`defaultBackend` / Kiro-missing fallback),
   * so 「切回默认」 is a visible switch and an unset Bot follows routing instead of drifting to the
   * `default` constant. Chats without a Bot keep the backend they were created with.
   */
  private effectiveBackendFor(entry: RegistryEntry, bot: BotProfile | undefined): string | undefined {
    if (bot === undefined) return entry.backend
    if (bot.backend !== undefined) return bot.backend
    return this.opts.dispatch?.newChatDefault?.() ?? entry.backend
  }

  private assertSameAgent(entry: RegistryEntry): void {
    // D192: resolve against the Bot's current backend too, so a backend switch that only differs by
    // `env` (same command/args) is still caught here and routed to 换新会话 instead of silently
    // running the old session with the old environment.
    const botForAgent = entry.botId === undefined ? undefined : this.registry.getBot(entry.botId)
    // A Bot's EFFECTIVE backend: its own if set, else what a new chat would be routed to today (the UI
    // default is `undefined`). Comparing against that (not the session's stale backend) is what makes
    // 「切回默认」 visible to the guard — and keeps a routed-but-unset Bot quiet while routing is stable.
    const backendForAgent = this.effectiveBackendFor(entry, botForAgent)
    const { backend, command, args } = this.resolveSpawnSpec({ ...entry, backend: backendForAgent })
    // The backend NAME is part of the identity (D192): two blocks may share command/args and differ
    // only by `env` (agy vs agy-release carrying GITHUB_TOKEN). A saved session from the other block
    // must not load — it would run with the wrong environment.
    const sameBackend = (entry.backend ?? DEFAULT_BACKEND) === (backendForAgent ?? DEFAULT_BACKEND)
    // Engine/model/effort are not part of the fingerprint (D19): saved sessions
    // load across engines, and `auto` already swaps models within a session.
    if (sameBackend && entry.command === command && Array.isArray(entry.args) && sameArgs(stripVolatileFlags(entry.args), stripVolatileFlags(args))) return
    throw new Error(
      `acp-resume: 运行模式或启动参数已变更，请先「换新会话」后再发送（chat ${entry.chatId} was recorded for agent `
      + `${JSON.stringify([entry.command, ...(Array.isArray(entry.args) ? entry.args : [])])}, `
      + `but the plugin is now configured for ${JSON.stringify([command, ...args])}; the saved session belongs to another agent and was not loaded. `
      + 'Restore the old command/args to continue it, or start a new chat）',
    )
  }

  private async release(chatId: string, chat: LiveChat, options?: { readonly eofGraceMs?: number }): Promise<void> {
    // D99: revoke the companion MCP capability token immediately as release begins.
    this.opts.mainContextBridge?.revoke(chatId)
    // 1.9.4 P0: detach out-of-turn observer, cancel any pending settle-grace close timer, and flush buffered activity.
    chat.conn.setOutOfTurnObserver?.(undefined)
    chat.onOutOfTurn = undefined
    this.clearDirtyMcpTimer(chat)
    this.flushOutOfTurnActivity(chatId, chat)
    // D110 B3: if closing a group member whose last turn launched a silent background/daemon task (and it did
    // not already emit a cap-release notice), leave a subtle 1-line warning in the group room.
    if (!this.disposed && chat.hasBackgroundWorkFlag === true && chat.outOfTurnCapHit !== true) {
      chat.hasBackgroundWorkFlag = false
      const noticeGroupId = this.registry.groupOfChat(chatId)?.id ?? chat.outOfTurnGroupId
      if (noticeGroupId !== undefined && this.registry.getGroup(noticeGroupId) !== undefined) {
        const entry = this.registry.get(chatId)
        const authorName = entry !== undefined ? this.displayNameForMember(entry) : chatId
        try {
          this.groupLog.append(noticeGroupId, {
            kind: 'system',
            at: Date.now(),
            event: 'member-closed-bg-work',
            chatId,
            authorName,
          })
        } catch (error: unknown) {
          this.report(error)
        }
      }
    }
    this.recordBackendChoices(chatId, chat.conn.sessionChoices)
    if (chat.conn.sessionTitle === null) {
      this.sessionTitles.delete(chatId)
    } else if (typeof chat.conn.sessionTitle === 'string' && chat.conn.sessionTitle !== '') {
      this.sessionTitles.set(chatId, chat.conn.sessionTitle)
    }
    this.clearIdleTimer(chat)
    // 1.9.10: the whole teardown runs under ONE try/finally. `cancelInFlight` used to sit outside it, so any
    // throw there (e.g. a connection without `notifyCancel`) left `chat.closing` as a rejected promise and the
    // chat in `live` forever — the next `send()` then spun on `await existing.closing` without ever proceeding.
    try {
      await this.cancelInFlight(chat)
      await chat.conn.dispose(options)
    } finally {
      // Leave the live table only after the process is gone (or its teardown
      // failed): until then a send sees `closing` and waits instead of opening
      // a second process on the same remote session.
      if (this.live.get(chatId) === chat) {
        this.live.delete(chatId)
        if (!this.disposed && this.registry.get(chatId) !== undefined) {
          this.releasedAtByChat.set(chatId, Date.now())
        }
      }
    }
  }

  /**
   * Cancel the chat's in-flight turn, if any (D6): best-effort `session/cancel`,
   * then up to `disposeGraceMs` for the turn to settle. The turn settles
   * `aborted` once the agent answers the cancel or its process is torn down;
   * the caller owns that teardown.
   */
  private async cancelInFlight(chat: LiveChat): Promise<void> {
    if (chat.busyPromise === undefined) return
    chat.conn.notifyCancel()
    await settleWithin(chat.busyPromise, this.opts.specBase.disposeGraceMs)
  }

  /** Apply any per-chat reconnect override on top of configured defaults & Bot overrides after openLoad/openNew (D44/D48/1.9.3). */
  private async applyReconnectOverride(
    chatId: string,
    backend: BackendSpec,
    conn: AcpConnection,
    signal: AbortSignal | undefined,
    botOverride?: { readonly model?: string; readonly effort?: string },
  ): Promise<void> {
    if (backend.protocol === 'codex' || !conn.setSelection) return
    const override = this.reconnectOverrides.get(chatId)
    if (!override) return
    const defaults = this.effectiveDefaultsFor(backend)
    const baseModel = botOverride?.model ?? defaults.model
    const baseEffort = botOverride?.effort ?? defaults.effort
    let modelChanged = false
    if (override.model !== undefined && !signal?.aborted) {
      const needsModel = baseModel !== undefined || conn.sessionChoices?.model?.current !== override.model
      if (needsModel) {
        try {
          await conn.setSelection('model', override.model)
          modelChanged = true
        } catch (error: unknown) { this.report(error) }
      }
    }
    const targetEffort = override.effort ?? (modelChanged ? baseEffort : undefined)
    if (targetEffort !== undefined && !signal?.aborted) {
      const currentEffort = conn.sessionChoices?.effort && conn.sessionChoices.effort !== 'not-offered' ? conn.sessionChoices.effort.current : undefined
      const needsEffort = override.effort !== undefined
        ? (baseEffort !== undefined || override.model !== undefined || currentEffort !== targetEffort)
        : currentEffort !== targetEffort
      if (needsEffort) {
        try { await conn.setSelection('effort', targetEffort) } catch (error: unknown) { this.report(error) }
      }
    }
  }

  /**
   * Synchronize updated Bot-level model/effort onto an already live ACP chat before its next turn (1.9.3).
   * Per-session overrides (`reconnectOverrides`) always take precedence over Bot-level preferences.
   */
  private async syncBotSettingsOnLiveChat(
    chatId: string,
    entry: RegistryEntry,
    chat: LiveChat,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const backend = this.backendFor(entry)
    if (backend.protocol === 'codex' || !chat.conn.setSelection) return
    const botOverride = this.botOverrideFor(entry.botId, backend.name)
    const sessionOverride = this.reconnectOverrides.get(chatId)
    const defaults = this.effectiveDefaultsFor(backend)

    let modelChanged = false
    if (sessionOverride?.model === undefined && !signal?.aborted) {
      const desiredBotModel = botOverride?.model
      if (desiredBotModel !== chat.appliedBotModel) {
        const targetModel = desiredBotModel ?? defaults.model
        if (targetModel !== undefined && chat.conn.sessionChoices?.model?.current !== targetModel) {
          try {
            await chat.conn.setSelection('model', targetModel)
            modelChanged = true
          } catch (error: unknown) { this.report(error) }
        }
        chat.appliedBotModel = desiredBotModel
      }
    }

    if (!signal?.aborted) {
      const desiredBotEffort = botOverride?.effort
      const botEffortChanged = sessionOverride?.effort === undefined && desiredBotEffort !== chat.appliedBotEffort
      if (botEffortChanged || modelChanged) {
        const targetEffort = sessionOverride?.effort ?? desiredBotEffort ?? defaults.effort
        const currentEffort = chat.conn.sessionChoices?.effort && chat.conn.sessionChoices.effort !== 'not-offered'
          ? chat.conn.sessionChoices.effort.current
          : undefined
        if (targetEffort !== undefined && currentEffort !== targetEffort) {
          try { await chat.conn.setSelection('effort', targetEffort) } catch (error: unknown) { this.report(error) }
        }
        if (sessionOverride?.effort === undefined) chat.appliedBotEffort = desiredBotEffort
      }
    }
    this.recordBackendChoices(chatId, chat.conn.sessionChoices)
  }

  /** Reconnect a saved remote session, or skip load after repeated failed turns (D6). */
  /**
   * Close any live process and clear `remoteSessionId` so the next prompt starts a brand-new remote session
   * (D117 Phase 3a: "换新会话" recovery from backend model/executor faults). Keeps `chatId`, group membership,
   * Bot profile, and turn history intact, and records a quiet `session-rebuilt` trace in the group room.
   */
  async resetChatSession(chatId: string): Promise<{ readonly chatId: string; readonly remoteSessionId: string; readonly sessionStartedAt: number }> {
    this.assertLive()
    const before = this.registry.get(chatId)
    if (before === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const existing = this.live.get(chatId)
    if (existing?.busy === true || this.starting.has(chatId) || this.sendClaims.has(chatId)) {
      throw new Error(`acp-resume: chat ${chatId} already has a prompt in flight. ${BUSY_TURN_GUIDANCE} ${IN_FLIGHT_STEER_HINT}`)
    }
    if (existing?.changing) throw new Error(`chat ${chatId} is changing session settings; try again when it finishes`)
    await this.close(chatId)
    this.codexInjectedSummaryByChat.delete(chatId)
    const current = this.registry.get(chatId)
    if (current === undefined) throw new Error(`acp-resume: unknown chat ${chatId}`)
    const now = Date.now()
    // D119 Phase 2: refresh persisted command/args to the latest `resolveSpawnSpec(current)` so
    // switching a Bot's launch variant/tier takes effect cleanly on the next fresh session.
    // D192: a Bot's *backend* switch in Bot Settings must land here too. The session entry freezes
    // `backend` at creation, so resolve against the Bot's current backend when the chat has one;
    // a backend missing from config throws here (before the upsert), leaving the old entry intact.
    const bot = current.botId === undefined ? undefined : this.registry.getBot(current.botId)
    const resolved = this.resolveSpawnSpec({ ...current, backend: this.effectiveBackendFor(current, bot) })
    this.registry.upsert({
      ...current,
      backend: resolved.backend.name,
      command: resolved.command,
      args: [...resolved.args],
      remoteSessionId: '',
      sessionStartedAt: now,
      lastActive: now,
    })
    this.sessionTitles.delete(chatId)
    this.steerLearned.delete(chatId)
    this.latestUsageByChat.delete(chatId)
    this.lastSettledUsageByChat.delete(chatId)
    this.lastCompactedAtByChat.delete(chatId)
    this.consecutiveErrorTurns.delete(chatId)
    this.lastMemoryVersionByChat.delete(chatId)
    this.lastGroupRulesVersionByChat.delete(chatId)
    this.logEntry(chatId, {
      kind: 'event',
      event: 'session-lost',
      at: now,
      error: 'user-reset',
    })
    this.appendSessionRebuiltNoticeIfGrouped(chatId, current, now)
    return { chatId, remoteSessionId: '', sessionStartedAt: now }
  }

  private lastSettledUsageFor(chatId: string): TurnUsage | undefined {
    const cached = this.lastSettledUsageByChat.get(chatId)
    if (cached !== undefined) return cached
    const entries = this.turnLog.read(chatId)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const e = entries[i]!
      if (e.kind === 'event' && (e.event === 'session-lost' || e.event === 'session-reset-after-errors')) return undefined
      if (e.kind === 'turn' && e.usage !== undefined) return e.usage
    }
    return undefined
  }

  private appendSessionRebuiltNoticeIfGrouped(chatId: string, entry: RegistryEntry, at: number): void {
    const group = this.registry.groupOfChat(chatId)
    if (group === undefined) return
    this.supersedePendingUserAsksForChat(group.id, chatId, 'session-reset')
    const bot = entry.botId === undefined ? undefined : this.registry.getBot(entry.botId)
    const authorName = bot?.name ?? entry.label ?? entry.title ?? chatId
    try {
      this.groupLog.append(group.id, {
        kind: 'system',
        at,
        event: 'session-rebuilt',
        chatId,
        authorName,
      })
    } catch (error: unknown) {
      this.opts.onWarn?.(`acp-resume: failed to write session-rebuilt notice for ${group.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async reopen(entry: RegistryEntry, signal: AbortSignal | undefined, forceFresh: boolean): Promise<{ conn: AcpConnection; freshSessionReason: FreshSessionReason | undefined; lost?: Error; rebuilt?: true }> {
    const backend = this.backendFor(entry)
    const botOverride = this.botOverrideFor(entry.botId, backend.name)
    const hasCompanion = entry.direct === true && entry.ownerSessionId !== undefined && entry.ownerSessionId !== ''
    const inGroup = this.isGroupMemberEligible(entry) && this.registry.groupOfChat(entry.chatId) !== undefined
    const mcpScope = hasCompanion && inGroup
      ? { kind: 'both' as const, chatId: entry.chatId, ownerSessionId: entry.ownerSessionId! }
      : hasCompanion
        ? { kind: 'companion' as const, chatId: entry.chatId, ownerSessionId: entry.ownerSessionId! }
        : inGroup
          ? { kind: 'group' as const, chatId: entry.chatId }
          : undefined
    if (entry.remoteSessionId === '') {
      const conn = await this.connect(backend, entry.cwd, { mode: 'new' }, signal, 'continuation', mcpScope, botOverride, entry.botId)
      await this.applyReconnectOverride(entry.chatId, backend, conn, signal, botOverride)
      return { conn, freshSessionReason: undefined, rebuilt: true }
    }
    if (forceFresh) {
      const conn = await this.connect(backend, entry.cwd, { mode: 'new' }, signal, 'continuation', mcpScope, botOverride, entry.botId)
      await this.applyReconnectOverride(entry.chatId, backend, conn, signal, botOverride)
      return { conn, freshSessionReason: 'repeated-errors' }
    }
    try {
      const conn = await this.connect(backend, entry.cwd, { mode: 'load', sessionId: entry.remoteSessionId }, signal, 'continuation', mcpScope, botOverride, entry.botId)
      await this.applyReconnectOverride(entry.chatId, backend, conn, signal, botOverride)
      return { conn, freshSessionReason: undefined }
    } catch (error: unknown) {
      // Only a proven missing session is replaced; any other rejection keeps the binding (D6).
      if (!isLoadSessionMissing(error)) throw error
      this.assertLive()
      const conn = await this.connect(backend, entry.cwd, { mode: 'new' }, signal, 'continuation', mcpScope, botOverride, entry.botId)
      await this.applyReconnectOverride(entry.chatId, backend, conn, signal, botOverride)
      return { conn, freshSessionReason: 'load-rejected', lost: error }
    }
  }

  /** Track a settled outcome for the volatile repeated-error fallback threshold (D6). */
  private recordSettledTurn(chatId: string, stopReason: string): void {
    if (stopReason === 'error') {
      this.consecutiveErrorTurns.set(chatId, (this.consecutiveErrorTurns.get(chatId) ?? 0) + 1)
    } else {
      this.consecutiveErrorTurns.delete(chatId)
    }
  }

  /** Dispose an untracked connection; a teardown failure is reported, never thrown. */
  private async disposeQuietly(conn: AcpConnection): Promise<void> {
    await conn.dispose().catch((error: unknown) => { this.report(error) })
  }

  /** Dispose a connection that must not join the pool, then reject with `reason`. */
  private async discard(conn: AcpConnection, reason: string): Promise<never> {
    await this.disposeQuietly(conn)
    throw new Error(reason)
  }

  /**
   * Persist a standalone direct-chat user message immediately on send before the turn settles (D135 D).
   * Diagnostic mirror (D18): write failures warn via `onWarn` and return `undefined` without throwing.
   */
  recordDirectUserPost(
    chatId: string,
    message: string,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
    dispatchedFromQueueId?: string,
  ): number | undefined {
    return this.logEntry(chatId, {
      kind: 'user-post',
      at: Date.now(),
      message,
      ...(images === undefined || images.length === 0 ? {} : { images }),
      ...(files === undefined || files.length === 0 ? {} : { files }),
      ...(dispatchedFromQueueId === undefined ? {} : { dispatchedFromQueueId }),
    })
  }

  /** Mirror an entry into the chat's turn log, unless the chat was purged meanwhile (no log may outlive its record). */
  private logEntry(chatId: string, input: LogEntryInput): number | undefined {
    if (this.registry.get(chatId) === undefined) return undefined
    return this.turnLog.append(chatId, input)
  }

  private logReconnectFailed(chatId: string, message: string, error: unknown): void {
    this.logEntry(chatId, { kind: 'event', event: 'reconnect-failed', at: Date.now(), message, error: toError(error).message })
  }

  private report(error: unknown): void {
    try { this.opts.specBase.onError?.(toError(error), 'error') } catch { /* sink cannot replace the failure */ }
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('acp-resume: pool already disposed')
  }

  private track(
    chatId: string,
    conn: AcpConnection,
    botOverride?: { readonly model?: string; readonly effort?: string },
  ): void {
    const chat: LiveChat = {
      chatId,
      conn,
      openedAt: Date.now(),
      turnsOnConnection: 0,
      receiveText,
      receiveEvent,
      idleTimer: undefined,
      busy: false,
      busyPromise: undefined,
      inFlight: undefined,
      ...(botOverride?.model === undefined ? {} : { appliedBotModel: botOverride.model }),
      ...(botOverride?.effort === undefined ? {} : { appliedBotEffort: botOverride.effort }),
      closing: undefined,
    }
    chat.onOutOfTurn = (event: TurnEvent) => {
      this.handleOutOfTurnEvent(chatId, chat, event)
    }
    conn.setOutOfTurnObserver?.(chat.onOutOfTurn)
    this.live.set(chatId, chat)
    this.releasedAtByChat.delete(chatId)
    this.recordBackendChoices(chatId, conn.sessionChoices)
    this.armIdle(chat)
    // D99: revoke the companion token immediately if the backend child dies unexpectedly (e.g. SIGKILL),
    // instead of leaving it valid until the next send or idle release notices the dead process.
    void conn.processDone?.then(() => {
      if (this.live.get(chatId) === chat) {
        this.opts.mainContextBridge?.revoke(chatId)
      }
    })
  }

  /** True when `chat` has emitted out-of-turn work activity within the current idle window and has not hit its cap (1.9.4 P0 Rev 3). */
  private hasRecentOutOfTurnActivity(chat: LiveChat): boolean {
    return chat.outOfTurnCapHit !== true
      && chat.outOfTurnLastActivityAt !== undefined
      && Date.now() - chat.outOfTurnLastActivityAt < this.opts.idleTimeoutMs
  }

  /**
   * True when `chat` has an open out-of-turn activity window that has neither hit `outOfTurnCapHit`
   * nor elapsed past `maxOutOfTurnExtendMs` (2h cap; D117 Phase 3b).
   * Used ONLY for membership-change MCP-refresh preservation so a quiet daemon is never killed
   * by a roster change, while idle eviction (`armIdle`) and user-triggered fast-idle reconnect
   * (`sendClaimed`) preserve their original narrow semantics.
   */
  private hasOpenOutOfTurnWindow(chat: LiveChat): boolean {
    if (chat.outOfTurnCapHit === true) return false
    if (chat.outOfTurnWindowStart === undefined) return false
    const maxExtendMs = this.opts.maxOutOfTurnExtendMs ?? DEFAULT_MAX_OUT_OF_TURN_EXTEND_MS
    return Date.now() - chat.outOfTurnWindowStart < maxExtendMs
  }

  private clearDirtyMcpTimer(chat: LiveChat): void {
    if (chat.dirtyMcpCloseTimer !== undefined) {
      clearTimeout(chat.dirtyMcpCloseTimer)
      chat.dirtyMcpCloseTimer = undefined
    }
  }

  /** Defer turn-settle MCP refresh close by a brief grace so immediate post-settle out-of-turn work is never cut off (1.9.4 P0 Rev 3). */
  private scheduleDirtyMcpSettleClose(chatId: string, chat: LiveChat): void {
    this.clearDirtyMcpTimer(chat)
    const graceMs = this.opts.dirtyMcpSettleGraceMs ?? DEFAULT_DIRTY_MCP_SETTLE_GRACE_MS
    chat.dirtyMcpCloseTimer = setTimeout(() => {
      chat.dirtyMcpCloseTimer = undefined
      if (this.disposed || chat.busy || chat.closing !== undefined || this.live.get(chatId) !== chat) return
      if (!this.dirtyMcpChats.has(chatId)) return
      if (this.hasOpenOutOfTurnWindow(chat) || (chat.hasBackgroundWorkFlag === true && chat.outOfTurnCapHit !== true)) return
      this.dirtyMcpChats.delete(chatId)
      void this.close(chatId).catch((error: unknown) => { this.report(error) })
    }, graceMs)
    chat.dirtyMcpCloseTimer.unref()
  }

  /**
   * Handle a work-class `session/update` emitted by a live backend outside any active prompt turn (1.9.4 P0):
   * 1. Rejects non-work metadata events (`info`, `user_text`) so idle processes are never extended by metadata chatter.
   * 2. Resets the idle timer & cancels any pending settle-grace MCP refresh close so active background work finishes.
   * 3. Caps total out-of-turn extension at `maxOutOfTurnExtendMs` (default 2 hours) to bound runaway loops.
   * 4. Buffers visible text/tool updates and flushes them as a 1-line secondary system notice with cumulative count (zero turnLog write).
   */
  private handleOutOfTurnEvent(chatId: string, chat: LiveChat, event: TurnEvent): void {
    if (this.disposed || chat.closing !== undefined || this.live.get(chatId) !== chat) return
    if (chat.outOfTurnCapHit === true) return
    // Defense-in-depth work-class filter (connection.ts already filters ACP sessionUpdate kinds).
    if (event.kind === 'info' || event.kind === 'user_text') return
    const now = Date.now()
    if (chat.outOfTurnWindowStart === undefined) {
      chat.outOfTurnWindowStart = now
    }
    chat.outOfTurnLastActivityAt = now
    // Active out-of-turn work cancels any pending post-settle membership-change close timer (1.9.4 P0 Rev 3).
    this.clearDirtyMcpTimer(chat)

    if (!chat.busy) {
      const maxExtendMs = this.opts.maxOutOfTurnExtendMs ?? DEFAULT_MAX_OUT_OF_TURN_EXTEND_MS
      const elapsedMs = now - chat.outOfTurnWindowStart
      if (elapsedMs >= maxExtendMs) {
        chat.outOfTurnCapHit = true
        this.flushOutOfTurnActivity(chatId, chat)
        this.clearIdleTimer(chat)
        const noticeGroupId = this.registry.groupOfChat(chatId)?.id ?? chat.outOfTurnGroupId
        if (noticeGroupId !== undefined && this.registry.getGroup(noticeGroupId) !== undefined) {
          const entry = this.registry.get(chatId)
          const authorName = entry !== undefined ? this.displayNameForMember(entry) : chatId
          const hours = Math.max(1, Math.round(elapsedMs / 3_600_000))
          try {
            this.groupLog.append(noticeGroupId, {
              kind: 'system',
              at: now,
              event: 'member-released-out-of-turn-cap',
              chatId,
              authorName,
              hours,
            })
          } catch (error: unknown) {
            this.report(error)
          }
        }
        this.dirtyMcpChats.delete(chatId)
        void this.close(chatId).catch((error: unknown) => { this.report(error) })
        return
      }

      // Active background work: keep the process alive by resetting the idle timer.
      this.armIdle(chat)
    }

    let hasVisibleUpdate = false
    if (event.kind === 'text' && event.text !== '') {
      chat.outOfTurnTextBuf = ((chat.outOfTurnTextBuf ?? '') + event.text).slice(-4096)
      hasVisibleUpdate = true
    } else if (event.kind === 'tool_call' && typeof event.title === 'string' && event.title.trim() !== '') {
      chat.outOfTurnToolLabel = event.title.trim().slice(0, 120)
      hasVisibleUpdate = true
    }

    if (hasVisibleUpdate) {
      if (chat.outOfTurnFlushTimer !== undefined) {
        clearTimeout(chat.outOfTurnFlushTimer)
      }
      const flushMs = this.opts.outOfTurnFlushMs ?? DEFAULT_OUT_OF_TURN_FLUSH_MS
      chat.outOfTurnFlushTimer = setTimeout(() => {
        chat.outOfTurnFlushTimer = undefined
        this.flushOutOfTurnActivity(chatId, chat)
      }, flushMs)
      chat.outOfTurnFlushTimer.unref()
    }
  }

  /** Flush buffered out-of-turn text/tool activity into a 1-line secondary system notice in the group room (1.9.4 P0). */
  private flushOutOfTurnActivity(chatId: string, chat: LiveChat): void {
    if (chat.outOfTurnFlushTimer !== undefined) {
      clearTimeout(chat.outOfTurnFlushTimer)
      chat.outOfTurnFlushTimer = undefined
    }
    const rawText = (chat.outOfTurnTextBuf ?? '').trim()
    const toolLabel = (chat.outOfTurnToolLabel ?? '').trim()
    chat.outOfTurnTextBuf = undefined
    chat.outOfTurnToolLabel = undefined
    if (this.disposed || (rawText === '' && toolLabel === '')) return
    const noticeGroupId = this.registry.groupOfChat(chatId)?.id ?? chat.outOfTurnGroupId
    if (noticeGroupId === undefined || this.registry.getGroup(noticeGroupId) === undefined) return
    const normalized = (rawText !== '' ? rawText : toolLabel).replace(/\s+/g, ' ').trim()
    if (normalized === '') return
    const chars = Array.from(normalized)
    const summary = chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : normalized
    const nextCount = (chat.outOfTurnNoticeCount ?? 0) + 1
    chat.outOfTurnNoticeCount = nextCount
    const entry = this.registry.get(chatId)
    const authorName = entry !== undefined ? this.displayNameForMember(entry) : chatId
    try {
      this.groupLog.append(noticeGroupId, {
        kind: 'system',
        at: Date.now(),
        event: 'member-background-activity',
        chatId,
        authorName,
        summary,
        count: nextCount,
      })
    } catch (error: unknown) {
      this.report(error)
    }
  }

  /** True when `chatId` belongs to a Group Room where ANY member currently has an in-flight turn (1.9.4 keep-alive). */
  private hasGroupPeerInFlight(chatId: string): boolean {
    const group = this.registry.groupOfChat(chatId)
    if (group === undefined) return false
    for (const member of group.members) {
      const peer = this.live.get(member.chatId)
      if (peer !== undefined && peer.busy && peer.closing === undefined) return true
    }
    return false
  }

  /** Pause idle timers for every live member in `chatId`'s group while any peer is running (1.9.4 keep-alive). */
  private disarmGroupIdleTimers(chatId: string): void {
    const group = this.registry.groupOfChat(chatId)
    if (group === undefined) return
    for (const member of group.members) {
      const peer = this.live.get(member.chatId)
      if (peer !== undefined) this.clearIdleTimer(peer)
    }
  }

  /** Once the entire group is quiet, arm idle timers for all idle live members in `chatId`'s group (1.9.4 keep-alive). */
  private armGroupIdleTimersIfQuiet(chatId: string): void {
    if (this.disposed) return
    const group = this.registry.groupOfChat(chatId)
    if (group === undefined) return
    if (this.hasGroupPeerInFlight(chatId)) return
    for (const member of group.members) {
      if (member.chatId === chatId) continue
      const peer = this.live.get(member.chatId)
      if (peer !== undefined && !peer.busy && peer.closing === undefined && peer.idleTimer === undefined) {
        this.armIdle(peer)
      }
    }
  }

  private armIdle(chat: LiveChat): void {
    // A released (or replaced) chat object must not re-arm a timer.
    if (chat.busy || chat.closing !== undefined || this.live.get(chat.chatId) !== chat) return
    this.clearIdleTimer(chat)
    // 1.9.4 keep-alive: while ANY peer in this chat's group is running, defer idle eviction until the whole group is quiet.
    if (this.hasGroupPeerInFlight(chat.chatId)) return
    chat.idleTimer = setTimeout(() => {
      this.dirtyMcpChats.delete(chat.chatId)
      this.close(chat.chatId).catch((error: unknown) => { this.report(error) })
    }, this.opts.idleTimeoutMs)
    chat.idleTimer.unref()
  }

  private clearIdleTimer(chat: LiveChat): void {
    if (chat.idleTimer !== undefined) {
      clearTimeout(chat.idleTimer)
      chat.idleTimer = undefined
    }
  }
}
