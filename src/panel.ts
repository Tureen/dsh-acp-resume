/**
 * Host half of the persistent-chat side panel (D15, PANEL-DESIGN §3.6.1). A
 * Cordis service under key `acpResume` exposes Remote methods over the
 * official Typert Gateway's source-mode discovery, so no generated artifact is
 * needed: `acpResume/list`, `acpResume/close`, and `acpResume/purge` (wire
 * name `purge`, not `remove`, which collides with the Client namespace
 * service; §3.6.0 #2), plus the detail page's reads (D18): `acpResume/turns`
 * (one chat's registry row and its newest turn-log entries as previews) and
 * `acpResume/turn` (one entry in full), `acpResume/usage` (D28: every
 * backend's quota through the shared cache), and `acpResume/workflows` (D29:
 * one session's running and recent workflow runs). Backend readiness has a
 * side-effect-free `acpResume/backends` snapshot and an explicit bounded
 * `acpResume/checkBackends` action. The panel owns no state. Source-mode
 * parameters accept a missing field as `undefined`, so
 * every method validates its own arguments.
 * @module dsh-acp-resume/panel
 */

import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { BackendStatusService, BackendStatusSnapshot } from './backend-status.js'
import { AcpConnectionError, AcpSteerUnsupportedError } from './connection.js'
import { classifyStartErrorDetails, sanitizeStartErrorDetail, type StartErrorDetails } from './start-error.js'
import { classifyFailure, isAuthFailure, type FailureKind } from './failure-class.js'
import { openOrRevealHostPath, readWorkbenchFile, resolveWorkbenchPath, WorkbenchFileReadError, type WorkbenchFileErrorCode, type WorkbenchFilePreviewResult, type WorkbenchPathShell } from './workbench-file-reader.js'
import type { LiveFrame } from './live-buffer.js'
import type { BackendSelectableOptions, ChatOptions } from './chat-options.js'
import type { PermissionRequestResolver } from './permission-request.js'
import { GroupAmbiguousMentionError, GroupBotDuplicateError, GroupFileSteerUnsupportedError, GroupFileUnsupportedBackendError, GroupHandoffError, GroupHostUnavailableError, GroupImageSteerUnsupportedError, GroupImageUnsupportedBackendError, GroupRevisionMismatchError, GroupUnknownMentionError, GroupUserAskError, PromoteChatError, QueuedSendLimitError, type AcpSessionPool, type CreateBotInput, type CreateGroupInput, type GroupHandoffErrorReason, type GroupHostUnavailableReason, type GroupMemberAvailability, type PooledChatInfo, type PromoteChatErrorReason, type PromoteChatToBotInput, type PromoteChatToBotResult, type QueuedDropNotice, type QueuedSendReason, type QueuedSendSummary, type SessionWorkflows, type UpdateBotInput, type UpdateGroupInput } from './pool.js'
import type { PostSteerStatus } from './group-steer-states.js'
import { GroupFileError, GroupImageError, parseBotMemory, type BotMemoryExcerptMeta, type BotMemorySections, type BotProfile, type GroupAttentionNotice, type GroupPostFile, type GroupPostImage, type GroupRecord, type GroupRoomEntry, type GroupSystemNotice, type GroupUserPost, type ProjectedGroupHandoff, type ProjectedGroupUserAsk } from './bot-group-store.js'
import type { PanelFeatures } from './panel-features.js'
import { readSessionPresetFallback, restoreSessionDispatcherPreset, type SessionPresetFallback } from './preset-fallback.js'
import { entryTeam } from './roster.js'
import { readWorkspaceTeams } from './team-config.js'
import { definedRoleNames } from './team-view.js'
import { jobLabel, runTurnAsJob, type ChatJobsFace } from './tools.js'
import type { LogEntry } from './turn-log.js'
import type { BackendUsage, UsageService } from './usage.js'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The chatId names no chat in the registry (already purged, or never existed). */
    'acp-resume/unknown-chat': { readonly chatId: string }
    /** The chat exists but its turn log holds no entry with this seq (never written, or trimmed away). */
    'acp-resume/unknown-turn': { readonly chatId: string; readonly seq: number }
    /** The owning DSH session has no live Agent, so a background job cannot be mounted on it (D85). */
    'acp-resume/owner-not-live': { readonly chatId: string; readonly ownerSessionId: string }
    /** Background jobs service or controller is unavailable for the owning session (D85). */
    'acp-resume/job-unavailable': Record<string, never>
    /** The owning session has reached its concurrent background job limit (D85). */
    'acp-resume/job-limit': Record<string, never>
    /** A turn is already in flight on this chat, or a role is already provisioning (D6/D85/D89). */
    'acp-resume/chat-busy': { readonly chatId?: string } & Partial<StartErrorDetails>
    /** The chat's backend does not support mid-turn steering (D85). */
    'acp-resume/steer-unsupported': { readonly chatId: string }
    /** No turn is currently in flight on this chat; send a new message instead (D85). */
    'acp-resume/no-in-flight': { readonly chatId: string }
    /** Direct chat start requested a backend that is not configured (D89/D139). */
    'acp-resume/unknown-backend': Partial<StartErrorDetails>
    /** Direct chat start failed because the backend CLI requires sign-in (D89/D139). */
    'acp-resume/login-required': Partial<StartErrorDetails>
    /** Direct chat start failed because the backend executable is unavailable (D89/D139). */
    'acp-resume/backend-unavailable': Partial<StartErrorDetails>
    /** Workbench file preview failed with a structured D101-G reason (1.9.3). */
    'acp-resume/file-preview-error': { readonly reason: WorkbenchFileErrorCode; readonly path?: string }
    /** Workbench reveal/open path failed with a structured reason (1.9.4). */
    'acp-resume/open-path-error': { readonly reason: WorkbenchFileErrorCode | 'failed' | 'invalid-action'; readonly path?: string }
    /** Group post with images cannot steer an in-flight member (1.9.4). */
    'acp-resume/image-steer-unsupported': { readonly chatId?: string; readonly name?: string }
    /** Group image upload failed validation (size/type, 1.9.4). */
    'acp-resume/group-image-error': { readonly reason: 'too-large' | 'unsupported-type' | 'invalid-data' | 'not-found' | 'unsupported-backend' }
    /** Direct role start requires a session workspace directory (D89). */
    'acp-resume/workspace-required': Record<string, never>
    /** Direct chat start failed with structured reason and sanitized detail (D31/D89/D139). */
    'acp-resume/start-failed': Partial<StartErrorDetails>
    /** Workbench write rejected because caller is not an authenticated owner peer or target is not a standalone workbench chat (D96). */
    'acp-resume/workbench-forbidden': { readonly chatId?: string; readonly reason: 'owner-required' | 'not-workbench-chat' }
    /** In-place ACP chat promotion to persistent Bot rejected (D178). */
    'acp-resume/promote-failed': { readonly chatId: string; readonly reason: PromoteChatErrorReason }
    /** 1.x panel write/settings RPC rejected because the chat was promoted in place to a persistent Bot (D178 / D179). */
    'acp-resume/promoted-to-bot': { readonly chatId: string; readonly botId: string }
    /** Unmentioned group post refused because the group's Main Bot is unavailable/busy/deleted/removed (D100 A2, D31 safe). */
    'acp-resume/host-unavailable': { readonly reason: GroupHostUnavailableReason; readonly hostName?: string }
    /** Group post rejected because it exceeds GROUP_POST_MAX_CHARS (D100). */
    'acp-resume/post-too-long': Record<string, never>
    /** Group post rejected because it began with an unrecognized `@mention` typo (D100 Round-3). */
    'acp-resume/unknown-mention': { readonly mention: string }
    /** Group post rejected because an `@mention` matched multiple same-name Bots without autocomplete disambiguation (D106). */
    'acp-resume/ambiguous-mention': { readonly mention: string; readonly count: number }
    /** Group post rejected because membership or Main Bot changed since the client loaded the group (D100 Round-3). */
    'acp-resume/group-revision-mismatch': { readonly expectedRevision: number; readonly currentRevision: number }
    /** Human-approved handoff rejected with a structured D104 / D116 reason. */
    'acp-resume/handoff-rejected': { readonly reason: GroupHandoffErrorReason; readonly targetName?: string; readonly detail?: string }
    /** File attachment upload/send failed or was rejected by backend capabilities (D123 Decision #3). */
    'acp-resume/group-file-error': { readonly reason: string }
    /** Posts carrying file attachments cannot steer an in-flight member (D123 Decision #3). */
    'acp-resume/file-steer-unsupported': { readonly chatId: string; readonly name?: string }
    /** Explicit backend service restart failed, timed out, or is unsupported for this backend (D146). */
    'acp-resume/service-restart-failed': { readonly backend: string; readonly reason: 'unsupported' | 'timeout' | 'failed'; readonly detail?: string }
    /** Explicit deferred queued send cap reached for a single chat (D168). */
    'acp-resume/queue-limit': { readonly chatId: string; readonly max: number; readonly name?: string }
  }
}

/** Read-only snapshot of workbench Bots & Groups (D100). */
export interface PanelWorkbenchState {
  readonly bots: readonly BotProfile[]
  readonly groups: readonly GroupRecord[]
}

/** Read-only snapshot of a Group Room's pointer-only log + authoritative projected handoffs, user asks & deferred queue (D100 / D116 / D151 / D168). */
export interface PanelGroupPostsResult {
  readonly group: GroupRecord
  readonly entries: readonly GroupRoomEntry[]
  /** Authoritative host-projected handoff entities for this group (D116). */
  readonly handoffs?: readonly ProjectedGroupHandoff[]
  /** Authoritative host-projected `ask_user` prompts for this group (D151). */
  readonly userAsks?: readonly ProjectedGroupUserAsk[]
  /** Explicit deferred queued human sends waiting for busy members in this group (D168). */
  readonly queuedSends?: readonly QueuedSendSummary[]
  /** Unacknowledged circuit-breaker drop notices for this group (D168). */
  readonly queuedDrops?: readonly QueuedDropNotice[]
  /** Per-target mid-turn steer outcomes of this group's posts, sent whole on every poll (D173). */
  readonly steerStates?: readonly PostSteerStatus[]
}

/** Result of posting a message to a Group Room over RPC (D100 / D168). */
export interface PanelGroupPostResult {
  readonly post?: GroupUserPost
  readonly wokenChatIds: readonly string[]
  readonly steeredChatIds: readonly string[]
  readonly queuedChatIds?: readonly string[]
  readonly queued?: readonly QueuedSendSummary[]
  readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[]
}

import type { GroupBoardRecord } from './group-boards.js'
import type { GroupTaskRecord } from './group-tasks.js'

/** Result of approving a peer or task handoff in a Group Room over RPC (D104 / D116 / D134). */
export interface PanelGroupHandoffResult {
  readonly post?: GroupSystemNotice | GroupUserPost
  readonly handoff?: ProjectedGroupHandoff
  readonly alreadyApproved: boolean
  readonly noOp?: boolean
}

/** Result of human-initiated Kanban task wake / reassign over RPC (D149 Scheme A). */
export interface PanelWakeTaskMemberResult {
  readonly post: GroupUserPost
  readonly task: GroupTaskRecord
  readonly previousAssigneeChatId?: string
  readonly previousAssigneeName?: string
}

/** One backend block in the D148 group context popover quota view. */
export interface PanelGroupBackendQuota {
  readonly backend: string
  readonly label: string
  readonly kind: 'codex' | 'kiro' | 'lingee' | 'agy' | 'custom'
  readonly memberNames: readonly string[]
  readonly usage: BackendUsage
  readonly spent: {
    readonly turns: number
    readonly tokens?: number
    readonly credits?: number
  }
}

/** Response of {@link AcpResumePanel.workbenchGroupQuota} (D148). */
export interface PanelGroupQuotaResponse {
  readonly groupId: string
  readonly fetchedAt: number
  readonly backends: readonly PanelGroupBackendQuota[]
}

/** Snapshot of one group's shared work items, per-member boards, handoffs, and member availability over RPC (D101-B / D101-C / D116). */
export interface PanelGroupDomainResponse {
  readonly groupId: string
  readonly tasksRevision: number
  readonly tasks: readonly GroupTaskRecord[]
  readonly deletedTasks: readonly GroupTaskRecord[]
  readonly boards: readonly GroupBoardRecord[]
  readonly handoffs?: readonly ProjectedGroupHandoff[]
  readonly userAsks?: readonly ProjectedGroupUserAsk[]
  readonly memberAvailability?: Readonly<Record<string, GroupMemberAvailability>>
  readonly attentionNotices?: readonly GroupAttentionNotice[]
}

/** Result of retrying one failed Bot reply in a Group Room over RPC (D100 Round-2 P0 #1). */
export interface PanelGroupRetryResult {
  readonly retriedChatId: string
  readonly inReplyToSeq: number
}

/** Cordis service key and wire namespace of the panel Remote methods. */
export const PANEL_SERVICE_KEY = 'acpResume'

/** Characters of a message or answer carried in a preview (D47: raised from 120 to 320). */
export const PREVIEW_CHARS = 320
/** Entries `turns` returns when `limit` is omitted. */
export const DEFAULT_TURNS_LIMIT = 50
/** Largest `limit` `turns` accepts. */
export const MAX_TURNS_LIMIT = 200

/** One turn as the detail list shows it: previews, with flags telling whether the full text is longer. */
export interface TurnSummary {
  readonly seq: number
  readonly kind: 'turn'
  readonly startedAt: number
  readonly at: number
  readonly message: string
  readonly output: string
  /** The full message is longer than the preview. */
  readonly messageMore: boolean
  readonly outputMore: boolean
  /** Non-empty line count of the full answer text in the turn log (D47, optional for older hosts). */
  readonly outputLines?: number
  readonly stopReason: string
  readonly freshSession: boolean
  readonly diagnostic?: string
  /** Host-classified failure reason for an `error` turn (D50); absent otherwise. */
  readonly failureKind?: FailureKind
  /**
   * Structured blocks the full entry carries (D58); absent when the record has
   * none (older records and text-only turns). The blocks themselves come only
   * with `turn(chatId, seq)`, so the polled list stays small.
   */
  readonly blockCount?: number
  /**
   * The full entry carries a plan, a usage report, or `blocksTruncated` (D58 review #6): text-only
   * turns store no blocks, so without this flag their plan and usage would never be fetched.
   */
  readonly hasMeta?: true
  /** User-attached images saved under `chats/<chatId>/images/` for standalone direct turns (D123 B1). */
  readonly images?: readonly GroupPostImage[]
  /** User-attached non-image files saved under `chats/<chatId>/files/` for standalone direct turns (D123 Decision #3). */
  readonly files?: readonly GroupPostFile[]
  /** Standalone `user-post` turn-log `seq` persisted at direct-send time (D135 D). */
  readonly userPostSeq?: number
}

/** A standalone direct-chat user message persisted immediately on send (D135 D). */
export interface UserPostSummary {
  readonly seq: number
  readonly kind: 'user-post'
  readonly at: number
  readonly message: string
  readonly messageMore: boolean
  readonly images?: readonly GroupPostImage[]
  readonly files?: readonly GroupPostFile[]
  readonly dispatchedFromQueueId?: string
}

/** A reconnect event as the detail list shows it. */
export interface EventSummary {
  readonly seq: number
  readonly kind: 'event'
  readonly event: 'session-lost' | 'session-reset-after-errors' | 'reconnect-failed'
  readonly at: number
  readonly message?: string
  readonly error?: string
}

export interface RunningSummary {
  readonly kind: 'running'
  /** Full user message, held only in memory; the client owns presentation truncation. */
  readonly message: string
  readonly startedAt: number
  /** Standalone `user-post` turn-log `seq` already written for this running turn (D135 D). */
  readonly userPostSeq?: number
}

/** One valid workspace team shown in the sidebar switcher (D57). */
export interface PanelTeamOption {
  readonly id: string
  readonly label?: string
  readonly roleCount: number
  /** Roster-bound chats of the viewing session in this team. */
  readonly provisionedCount: number
  /** Currently running roster-bound chats of the viewing session in this team. */
  readonly runningCount: number
}

/** Session-scoped workspace team view returned by `acpResume/teamState` and `acpResume/setTeam` (D57). */
export interface SessionTeamState {
  /** Active team id for this session; absent when no usable team exists or multiple named teams have no default. */
  readonly activeTeam?: string
  /** Valid teams in the workspace (`default` first when present). */
  readonly teams: readonly PanelTeamOption[]
  /** Defined role names of `activeTeam` in configuration order. */
  readonly definedRoles: readonly string[]
  /** Invalid team files in the same workspace root (id + error summary only). */
  readonly errors?: readonly { readonly id: string; readonly error: string }[]
}

/** What `acpResume/turns` returns. */
export interface ChatTurns {
  /** The chat's registry row (liveness, label, counts), so the page needs no second call. */
  readonly chat: PooledChatInfo
  /** Newest retained log entries, oldest first, with a volatile running entry first when present. */
  readonly entries: readonly (RunningSummary | TurnSummary | EventSummary | UserPostSummary)[]
  /** Retained log entries only; the synthetic running item is not counted. */
  readonly total: number
}

function preview(text: string): { text: string; more: boolean } {
  const trimmed = text.trim()
  const chars = Array.from(trimmed)
  return chars.length > PREVIEW_CHARS
    ? { text: chars.slice(0, PREVIEW_CHARS).join(''), more: true }
    : { text: trimmed, more: false }
}

/** Characters of a chat title the panel shows: the registry's first-turn title cap, applied to agent-reported titles too (D58 review #16). */
export const PANEL_TITLE_MAX_CHARS = 40
/** Maximum code points of the user's sidebar prompt kept in the leading job output notice (D85/D94). */
export const PANEL_SEND_EXCERPT_MAX = 200

/** Dedicated job kind for user-initiated sidebar sends synced to the owning session (D94). */
export const PANEL_SYNC_JOB_KIND = 'acp-user-chat' as const

/** Job label prefix surfacing user-initiated sync semantics even when output is not inlined (D94). */
export const PANEL_SYNC_LABEL_PREFIX = '[用户主动对话·仅同步]'

/**
 * Leading context notice written into the background job output when the user
 * explicitly opts in to syncing a sidebar turn to the owning main session (D85/D94).
 * States clearly that this was a user-initiated conversation synced for context
 * rather than a model-dispatched task to continue scheduling.
 */
export function formatPanelSendNotice(message: string): string {
  const collapsed = message.trim().replace(/\s+/g, ' ')
  const chars = Array.from(collapsed)
  const excerpt = chars.length > PANEL_SEND_EXCERPT_MAX
    ? `${chars.slice(0, PANEL_SEND_EXCERPT_MAX).join('')}…`
    : collapsed
  return `[用户从右侧栏主动发起对话，非你的派工任务；仅同步结果作背景参考，除非用户在指令中明确要求，否则不要自行继续派工或展开下一步调度]\n指令：${excerpt}\n`
}

/** Optional host dependencies enabling sidebar direct send / steer (D85/D89). */
export interface PanelChatDeps {
  /** Live getter for `ctx.jobs` so service reloads take effect without recreating the panel service. */
  readonly jobs?: () => ChatJobsFace | undefined
  /** Resolve a `permission: ask` bridge for the owning DSH session's live Agent. */
  readonly permissionResolverFor?: (ownerSessionId: string) => PermissionRequestResolver | undefined
  /** Optional shell capability for `workbenchOpenPath` reveal/open (defaults to shell-free OS command). */
  readonly pathShell?: WorkbenchPathShell
  /** Optional home directory boundary override for `workbenchReadFile` / `workbenchOpenPath` (tests). */
  readonly homeDir?: string
}

/** Options for opening a direct ACP chat from the right sidebar (D89). */
export interface PanelStartOptions {
  readonly backend?: string
  readonly role?: string
}

/** Options for opening an ownerless standalone ACP chat from the full-width workbench (D96/D98). */
export interface PanelWorkbenchStartOptions {
  readonly backend?: string
  readonly cwd?: string
}

/** Validate optional `images` array passed to `workbenchPostGroupMessage` / `workbenchSend` (1.9.4). */
function validateGroupPostImagesArg(raw: unknown): readonly GroupPostImage[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: images must be an array', {})
  }
  const out: GroupPostImage[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: each image entry must be an object', {})
    }
    const obj = item as Record<string, unknown>
    const path = obj['path']
    const name = obj['name']
    if (typeof path !== 'string' || path.trim() === '' || typeof name !== 'string' || name.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: image entry requires non-empty path and name', {})
    }
    const mimeType = typeof obj['mimeType'] === 'string' && obj['mimeType'].trim() !== '' ? obj['mimeType'].trim() : undefined
    const width = typeof obj['width'] === 'number' && Number.isFinite(obj['width']) && obj['width'] > 0 ? Math.round(obj['width']) : undefined
    const height = typeof obj['height'] === 'number' && Number.isFinite(obj['height']) && obj['height'] > 0 ? Math.round(obj['height']) : undefined
    out.push({
      path: path.trim(),
      name: name.trim(),
      ...(mimeType === undefined ? {} : { mimeType }),
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    })
  }
  return out
}

/** Validate optional `files` array passed to `workbenchPostGroupMessage` / `workbenchSend` (D123 Decision #3). */
function validateGroupPostFilesArg(raw: unknown): readonly GroupPostFile[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: files must be an array', {})
  }
  const out: GroupPostFile[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: each file entry must be an object', {})
    }
    const obj = item as Record<string, unknown>
    const path = obj['path']
    const name = obj['name']
    if (typeof path !== 'string' || path.trim() === '' || typeof name !== 'string' || name.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: file entry requires non-empty path and name', {})
    }
    const mimeType = typeof obj['mimeType'] === 'string' && obj['mimeType'].trim() !== '' ? obj['mimeType'].trim() : undefined
    const size = typeof obj['size'] === 'number' && Number.isFinite(obj['size']) && obj['size'] >= 0 ? Math.round(obj['size']) : 0
    out.push({
      path: path.trim(),
      name: name.trim(),
      ...(mimeType === undefined ? {} : { mimeType }),
      size,
    })
  }
  return out
}

/**
 * Validate an explicit workspace directory passed to `acpResume/workbenchStart` (D98):
 * must be an absolute path with no `..` traversal before or after `path.resolve`,
 * pointing to an existing directory with `X_OK` permission. Rejects with `gateway/bad-request`.
 */
export function validateWorkbenchCwd(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0') || !isAbsolute(raw)) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must be an absolute directory path', {})
  }
  if (raw.split(/[/\\]/).includes('..')) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must not contain parent directory traversal', {})
  }
  const resolved = resolve(raw)
  if (!isAbsolute(resolved) || resolved.split(/[/\\]/).includes('..')) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must be an absolute directory path', {})
  }
  try {
    if (!statSync(resolved).isDirectory()) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must be an existing directory', {})
    }
    accessSync(resolved, fsConstants.X_OK)
  } catch (error: unknown) {
    if (error instanceof RemoteError) throw error
    throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must be an accessible directory', {})
  }
  return resolved
}

/** Result returned by `acpResume/start` (D89). */
export interface PanelStartResult {
  readonly chatId: string
  readonly backend: string
  readonly backendDisplay: string
  readonly role?: string
  readonly fallbackNotice?: string
}

/** Result returned by `acpResume/send` (D85/D89). */
export interface PanelSendResult {
  readonly jobId?: string
  readonly direct?: true
}

/** The row with its title cut to {@link PANEL_TITLE_MAX_CHARS} code points; the same object when it already fits. */
function shownTitle(chat: PooledChatInfo): PooledChatInfo {
  if (chat.title === undefined) return chat
  const chars = Array.from(chat.title)
  return chars.length <= PANEL_TITLE_MAX_CHARS ? chat : { ...chat, title: chars.slice(0, PANEL_TITLE_MAX_CHARS).join('') }
}

function countNonEmptyLines(text: string): number {
  return text.split('\n').filter(line => line.trim() !== '').length
}

function summarize(entry: LogEntry): TurnSummary | EventSummary | UserPostSummary {
  if (entry.kind === 'event') {
    return {
      seq: entry.seq, kind: 'event', event: entry.event, at: entry.at,
      ...(entry.message === undefined ? {} : { message: preview(entry.message).text }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    }
  }
  if (entry.kind === 'user-post') {
    const message = preview(entry.message)
    return {
      seq: entry.seq,
      kind: 'user-post',
      at: entry.at,
      message: message.text,
      messageMore: message.more || entry.messageTruncated === true,
      ...(entry.images === undefined || entry.images.length === 0 ? {} : { images: entry.images }),
      ...(entry.files === undefined || entry.files.length === 0 ? {} : { files: entry.files }),
      ...(entry.dispatchedFromQueueId === undefined ? {} : { dispatchedFromQueueId: entry.dispatchedFromQueueId }),
    }
  }
  const message = preview(entry.message)
  const output = preview(entry.output)
  return {
    seq: entry.seq, kind: 'turn', startedAt: entry.startedAt, at: entry.at,
    message: message.text, output: output.text,
    messageMore: message.more || entry.messageTruncated === true,
    outputMore: output.more || entry.outputTruncated === true,
    outputLines: countNonEmptyLines(entry.output),
    stopReason: entry.stopReason, freshSession: entry.freshSession,
    ...(entry.diagnostic === undefined ? {} : { diagnostic: entry.diagnostic }),
    ...(entry.failureKind === undefined ? {} : { failureKind: entry.failureKind }),
    ...(entry.blocks === undefined || entry.blocks.length === 0 ? {} : { blockCount: entry.blocks.length }),
    ...(entry.plan !== undefined || entry.usage !== undefined || entry.blocksTruncated === true ? { hasMeta: true as const } : {}),
    ...(entry.images === undefined || entry.images.length === 0 ? {} : { images: entry.images }),
    ...(entry.files === undefined || entry.files.length === 0 ? {} : { files: entry.files }),
    ...(entry.userPostSeq === undefined ? {} : { userPostSeq: entry.userPostSeq }),
  }
}

/** Configuration-only Remote available for the entire host plugin lifetime (D35). */
export class AcpResumeInfoService extends TypertRemoteService {
  constructor(ctx: Context, private readonly panelFeatures: PanelFeatures) {
    super(ctx, 'acpResumeInfo')
  }

  /** Read effective feature switches without allocating a pool or probing a backend. */
  @Remote
  features(): PanelFeatures {
    return { ...this.panelFeatures }
  }
}

/** Panel Remote surface over one session pool. */
export class AcpResumePanelService extends TypertRemoteService {
  /** Abort controllers for in-flight direct turns so service teardown cancels cleanly. */
  private readonly directControllers = new Set<AbortController>()

  /**
   * Register under {@link PANEL_SERVICE_KEY}; the registration follows `ctx`'s fiber.
   * @param ctx - owning Cordis context.
   * @param pool - the plugin's session pool, the single source of truth.
   * @param usageService - optional quota data owner.
   * @param backendStatus - optional readiness data owner and bounded checker.
   */
  constructor(
    ctx: Context,
    private readonly pool: AcpSessionPool,
    private readonly usageService?: UsageService,
    private readonly backendStatus?: BackendStatusService,
    private readonly workspaceDirFor?: (sessionId: string) => Promise<string | undefined> | string | undefined,
    private readonly rolesEnabled: () => boolean = () => true,
    private readonly presetFallback: {
      read(sessionId: string): Promise<SessionPresetFallback>
      restore(sessionId: string): Promise<SessionPresetFallback>
    } = {
      read: sessionId => readSessionPresetFallback(ctx, sessionId),
      restore: sessionId => restoreSessionDispatcherPreset(ctx, sessionId),
    },
    private readonly panelChat?: PanelChatDeps,
  ) {
    super(ctx, PANEL_SERVICE_KEY)
    ctx.effect(() => () => {
      for (const controller of this.directControllers) controller.abort(new Error('acp-resume: panel service disposed'))
      this.directControllers.clear()
    }, 'dsh-acp-resume.panel-direct-turns')
  }

  /** The panel row; `direct` comes from the registry through the pool (D93). */
  private projectChat(chat: PooledChatInfo): PooledChatInfo {
    return shownTitle(chat)
  }

  /** Read the current readiness snapshot without starting discovery or any process (owner-only: carries runnable `serviceHome`). */
  @Remote
  backends(): BackendStatusSnapshot {
    this.requireOwnerPrincipal()
    return this.withLiveReports(this.backendStatus?.snapshot() ?? { backends: [], checking: false, dispatchEnabled: false })
  }

  /** An explicit user action or on-demand stale refresh; the readiness service owns the probe limits and cleanup (owner-only). */
  @Remote
  async checkBackends(options?: { readonly onlyStale?: boolean }): Promise<BackendStatusSnapshot> {
    this.requireOwnerPrincipal()
    if (!this.backendStatus) return this.backends()
    const onlyStale = options?.onlyStale === true
    return this.withLiveReports(await this.backendStatus.check(onlyStale ? { onlyStale: true } : { refreshCatalog: true }))
  }

  /** Explicitly restart a Lingee backend's per-`LINGEE_HOME` background service and re-probe it (owner-only, D146). */
  @Remote
  async restartBackendService(backendId: string): Promise<BackendStatusSnapshot> {
    this.requireOwnerPrincipal()
    if (typeof backendId !== 'string' || backendId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: backendId must be a non-empty string', {})
    }
    const id = backendId.trim()
    if (this.backendStatus?.restartService === undefined) {
      throw new RemoteError('acp-resume/service-restart-failed', 'backend service restart is unavailable', {
        backend: id,
        reason: 'unsupported',
      })
    }
    try {
      return this.withLiveReports(await this.backendStatus.restartService(id))
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      const msg = error instanceof Error ? error.message : String(error)
      const reason = /does not support service restart|unknown backend/i.test(msg)
        ? 'unsupported'
        : /timed?\s*out/i.test(msg)
          ? 'timeout'
          : 'failed'
      const detail = sanitizeStartErrorDetail(msg)
      throw new RemoteError('acp-resume/service-restart-failed', `backend service restart ${reason}`, {
        backend: id,
        reason,
        ...(detail === '' ? {} : { detail }),
      })
    }
  }

  private withLiveReports(snapshot: BackendStatusSnapshot): BackendStatusSnapshot {
    const live = this.pool.liveBackendReports()
    if (!live.size) return snapshot
    return { ...snapshot, backends: snapshot.backends.map(row => {
      const report = live.get(row.id)
      return report ? { ...row, report } : row
    }) }
  }

  /**
   * One session's workflows (D29): running in this pool instance, and the newest finished ones.
   * @param ownerSessionId - the DSH session the panel shows.
   */
  @Remote
  workflows(ownerSessionId: string): SessionWorkflows {
    if (typeof ownerSessionId !== 'string' || ownerSessionId === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: ownerSessionId must be a non-empty string', {})
    }
    return this.pool.listWorkflows(ownerSessionId)
  }

  /**
   * Every backend's quota (D28), through the shared usage cache.
   * @param refresh - skip the cache; omitted means use it.
   */
  @Remote
  async usage(refresh: boolean): Promise<readonly BackendUsage[]> {
    if (refresh !== undefined && typeof refresh !== 'boolean') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: refresh must be a boolean', {})
    }
    if (this.usageService === undefined) return []
    return this.usageService.read(refresh === true ? { refresh: true } : {})
  }

  /** Every durable chat, live or released, as the pool reports it. */
  @Remote
  list(): readonly PooledChatInfo[] {
    return this.pool.listChats().map(chat => this.projectChat(chat))
  }

  /**
   * Open a new direct ACP chat from the right sidebar without going through the main model (D89).
   * Enforces D44 `requireSessionId`, resolves the owning session's workspace directory, starts either
   * a standalone backend chat or an unbound team role, and records new chats as direct in the
   * registry (D93) so sidebar sends default to `notifyOwner: false` (no main-session background
   * job) across restarts. Without a known workspace the chat opens in the user's home directory,
   * never the host process directory (the DSH profile directory in the desktop app).
   */
  @Remote
  async start(sessionId?: string, options?: PanelStartOptions): Promise<PanelStartResult> {
    this.assertNotNonOwnerPeer()
    const owner = this.requireSessionId(sessionId)
    if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: start options must be an object', {})
    }
    const rawBackend = options?.backend
    const rawRole = options?.role
    if (rawBackend !== undefined && typeof rawBackend !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: backend must be a string', {})
    }
    if (rawRole !== undefined && typeof rawRole !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: role must be a string', {})
    }
    const backend = rawBackend?.trim() || undefined
    const role = rawRole?.trim() || undefined
    if (backend !== undefined && role !== undefined) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: specify either backend or role, not both', {})
    }
    const dir = await this.workspaceDir(owner)
    try {
      if (role !== undefined) {
        if (!this.rolesEnabled()) {
          throw new RemoteError('gateway/bad-request', 'acp-resume: roles feature is disabled', {})
        }
        if (dir === undefined) {
          throw new RemoteError('acp-resume/workspace-required', 'workspace directory is unavailable for this session', {})
        }
        const route = this.pool.roleRoute(role, { ownerSessionId: owner, workspaceDir: dir })
        const alreadyBound = route.chatId !== undefined
        const permissionResolver = this.panelChat?.permissionResolverFor?.(owner)
        const chat = await this.pool.startForRole(
          role,
          { ownerSessionId: owner, workspaceDir: dir },
          undefined,
          permissionResolver,
          undefined,
          undefined,
          alreadyBound ? undefined : true,
        )
        if (!alreadyBound) this.pool.markDirect(chat.chatId)
        return {
          chatId: chat.chatId,
          backend: chat.backend,
          backendDisplay: chat.backendDisplay,
          role: chat.role ?? role,
          ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
        }
      }
      // D93: the host process directory is the DSH profile directory in the desktop app; never start an agent there.
      const cwd = dir ?? homedir()
      const chat = await this.pool.start(cwd, undefined, {
        ownerSessionId: owner,
        ...(backend === undefined ? {} : { backend }),
        direct: true,
      })
      return {
        chatId: chat.chatId,
        backend: chat.backend,
        backendDisplay: chat.backendDisplay,
        ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
      }
    } catch (error: unknown) {
      throw this.mapStartError(error)
    }
  }

  /**
   * Defined workspace role names for the viewing DSH session's active team
   * (D47 2026-11-27; D57 keeps this Remote signature for older clients).
   * @param sessionId - the DSH session viewing the panel.
   */
  @Remote
  async teamRoles(sessionId: string): Promise<readonly string[]> {
    const state = await this.buildTeamState(this.requireSessionId(sessionId))
    return state.definedRoles
  }

  /**
   * Full workspace team state for the viewing DSH session (D57, read-only):
   * valid teams with per-session provisioned/running counts, resolved active
   * team, its defined roles, and any invalid team file summaries.
   */
  @Remote
  async teamState(sessionId: string): Promise<SessionTeamState> {
    return this.buildTeamState(this.requireSessionId(sessionId))
  }

  /**
   * Switch the viewing DSH session's in-memory active team (D57). Validates
   * `sessionId` at D44 tier A and requires `teamId` to name a valid team in
   * this session's workspace.
   */
  @Remote
  async setTeam(sessionId: string, teamId: string): Promise<SessionTeamState> {
    const owner = this.requireSessionId(sessionId)
    if (typeof teamId !== 'string' || !teamId.trim()) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: teamId must be a non-empty string', {})
    }
    if (!this.rolesEnabled()) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: roles feature is disabled', {})
    }
    const dir = await this.workspaceDir(owner)
    if (dir === undefined) {
      throw new RemoteError('gateway/bad-request', `acp-resume: unknown team ${teamId}`, {})
    }
    const workspace = readWorkspaceTeams(dir)
    if (!workspace.teams.some(team => team.id === teamId)) {
      throw new RemoteError('gateway/bad-request', `acp-resume: unknown team ${teamId}`, {})
    }
    this.pool.setActiveTeam(owner, teamId)
    return this.buildTeamStateFrom(owner, workspace)
  }

  private async workspaceDir(owner: string): Promise<string | undefined> {
    let dir: string | undefined
    try {
      dir = await this.workspaceDirFor?.(owner)
    } catch {
      return undefined
    }
    return typeof dir === 'string' && dir.trim() !== '' ? dir : undefined
  }

  private async buildTeamState(owner: string): Promise<SessionTeamState> {
    if (!this.rolesEnabled()) return { teams: [], definedRoles: [] }
    const dir = await this.workspaceDir(owner)
    if (dir === undefined) return { teams: [], definedRoles: [] }
    return this.buildTeamStateFrom(owner, readWorkspaceTeams(dir))
  }

  private buildTeamStateFrom(owner: string, workspace: ReturnType<typeof readWorkspaceTeams>): SessionTeamState {
    const roster = this.pool.listRoster(owner)
    const chatsById = new Map(this.pool.listChats().map(c => [c.chatId, c]))
    const provisioned = new Map<string, number>()
    const running = new Map<string, number>()
    for (const entry of roster) {
      const teamId = entryTeam(entry)
      provisioned.set(teamId, (provisioned.get(teamId) ?? 0) + 1)
      if (chatsById.get(entry.chatId)?.inFlight !== undefined) {
        running.set(teamId, (running.get(teamId) ?? 0) + 1)
      }
    }
    const teams: PanelTeamOption[] = workspace.teams.map(team => ({
      id: team.id,
      ...(team.label === undefined ? {} : { label: team.label }),
      roleCount: team.roles.length,
      provisionedCount: provisioned.get(team.id) ?? 0,
      runningCount: running.get(team.id) ?? 0,
    }))
    const activeTeam = this.pool.resolveActiveTeam(owner, workspace)
    const active = activeTeam === undefined ? undefined : workspace.teams.find(t => t.id === activeTeam)
    const definedRoles = definedRoleNames(active?.roles)
    const errors = workspace.errors.length === 0 ? undefined : workspace.errors.map(e => ({ id: e.id, error: e.error }))
    return {
      ...(activeTeam === undefined ? {} : { activeTeam }),
      teams,
      definedRoles,
      ...(errors === undefined ? {} : { errors }),
    }
  }

  /** Report whether the viewing session fell back from `acp-dispatcher` during startup (D60). */
  @Remote
  async presetStatus(sessionId: string): Promise<SessionPresetFallback> {
    return await this.presetFallback.read(this.requireSessionId(sessionId))
  }

  /** Switch a fallen-back blank session back to `acp-dispatcher` via DSH's `agentPresets.select` (D60). */
  @Remote
  async restoreDispatcher(sessionId: string): Promise<SessionPresetFallback> {
    return await this.presetFallback.restore(this.requireSessionId(sessionId))
  }

  /** Release the chat's process; its record stays and the next send reconnects. */
  @Remote
  async close(chatId: string, sessionId?: string): Promise<null> {
    await this.pool.close(this.ownedChat(chatId, sessionId))
    return null
  }

  /**
   * Release the chat's process and delete its record; it cannot reconnect afterwards.
   * With `remote` (D54) the remote session is deleted too; a failure there keeps every local record.
   * Older callers omit the third argument and get the original behaviour.
   */
  @Remote
  async purge(chatId: string, sessionId?: string, remote?: boolean): Promise<{ readonly remote?: 'deleted' | 'already-gone' }> {
    const id = this.ownedChat(chatId, sessionId)
    return await this.pool.remove(id, remote === true ? { remote: true } : {})
  }

  /**
   * One chat's registry row plus its newest turn-log entries as previews.
   * @param chatId - a known chat.
   * @param limit - how many newest entries to return (integer 1–{@link MAX_TURNS_LIMIT}); omitted means {@link DEFAULT_TURNS_LIMIT}.
   */
  @Remote
  turns(chatId: string, limit: number): ChatTurns {
    const id = this.knownChat(chatId)
    const count = limit === undefined ? DEFAULT_TURNS_LIMIT : limit
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > MAX_TURNS_LIMIT) {
      throw new RemoteError('gateway/bad-request', `acp-resume: limit must be an integer from 1 to ${MAX_TURNS_LIMIT}`, {})
    }
    const all = this.pool.turnEntries(id)
    const chat = this.projectChat(this.pool.chatInfo(id) as PooledChatInfo)
    return {
      chat,
      entries: [
        ...(chat.inFlight === undefined ? [] : [{
          kind: 'running' as const,
          message: chat.inFlight.message,
          startedAt: chat.inFlight.startedAt,
          ...(chat.inFlight.userPostSeq === undefined ? {} : { userPostSeq: chat.inFlight.userPostSeq }),
        }]),
        ...all.slice(-count).map(summarize),
      ],
      total: all.length,
    }
  }

  /**
   * One turn-log entry in full (message and answer untruncated up to the log's caps).
   * @param chatId - a known chat.
   * @param seq - the entry's seq from a `turns` answer.
   */
  @Remote
  turn(chatId: string, seq: number): LogEntry {
    const id = this.knownChat(chatId)
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: seq must be an integer', {})
    }
    const entry = this.pool.turnEntries(id).find(candidate => candidate.seq === seq)
    if (entry === undefined) {
      throw new RemoteError('acp-resume/unknown-turn', `acp-resume: chat ${id} has no log entry ${seq}`, { chatId: id, seq })
    }
    return entry
  }

  /** Read-only like turns/turn. Keep sessionId in the SRC wire signature for existing viewers. */
  // A bare @Remote is unary under SRC reflection; watch requires the stream carrier.
  @Remote({ mode: 'stream' })
  async *watch(chatId: string, sessionId: string, signal: AbortSignal): AsyncIterable<LiveFrame> {
    const id = this.knownChat(chatId)
    if (signal.aborted) return
    const live = this.pool.subscribeLive(id)
    signal.addEventListener('abort', live.close, { once: true })
    try { yield* live.frames } finally {
      signal.removeEventListener('abort', live.close)
      live.close()
    }
  }

  /** Read the reported options available to this seat (with optional on-demand `probe` for released chats, D161). */
  @Remote
  chatOptions(chatId: string, sessionId?: string, probe?: boolean): ChatOptions | Promise<ChatOptions> {
    const id = this.ownedChat(chatId, sessionId)
    return probe === true ? this.pool.probeChatOptions(id) : this.pool.chatOptions(id)
  }

  /** Change the model on the existing idle connection and wait for backend confirmation. */
  @Remote
  async setChatModel(chatId: string, model: string, sessionId?: string): Promise<null> {
    const id = this.ownedChat(chatId, sessionId)
    return this.settingResult(this.pool.setChatModel(id, model))
  }

  /** Change effort within the catalog offered for the current model. */
  @Remote
  async setChatEffort(chatId: string, effort: string, sessionId?: string): Promise<null> {
    const id = this.ownedChat(chatId, sessionId)
    return this.settingResult(this.pool.setChatEffort(id, effort))
  }

  /**
   * Send a new message to an idle or released chat directly from the right sidebar (D85/D89/D94).
   * Enforces D44 seat ownership and D6 single-flight.
   * - Default (`notifyOwner` omitted or `false`, D94): run `pool.send` directly without mounting a
   *   host job so both dispatched and direct chats stay quiet on idle/cold main sessions without
   *   waking the main model. `permission: ask` bridges when the owning Agent is live and fails closed when cold.
   * - Explicit opt-in (`notifyOwner: true`): mount an `acp-user-chat` sync job on the owning DSH
   *   session with explicit non-dispatch label/notice semantics; cold owners are rejected honestly
   *   with `acp-resume/owner-not-live` without silently degrading.
   */
  @Remote
  async send(chatId: string, message: string, sessionId?: string, notifyOwner?: boolean): Promise<PanelSendResult> {
    const id = this.ownedChat(chatId, sessionId)
    const owner = this.requireSessionId(sessionId)
    if (typeof message !== 'string' || message.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: message must be a non-empty string', {})
    }
    if (notifyOwner !== undefined && typeof notifyOwner !== 'boolean') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: notifyOwner must be a boolean', {})
    }
    const shouldNotify = notifyOwner === true
    if (shouldNotify) {
      const jobs = this.panelChat?.jobs?.()
      if (jobs === undefined) {
        throw new RemoteError('acp-resume/job-unavailable', 'background jobs are unavailable for this session', {})
      }
      try {
        this.pool.assertSendable(id)
      } catch (error: unknown) {
        if (this.pool.chatInfo(id)?.inFlight !== undefined
          || (error instanceof Error && error.message.includes('already has a prompt in flight'))) {
          throw new RemoteError('acp-resume/chat-busy', 'chat already has a turn in flight', { chatId: id })
        }
        throw new RemoteError('gateway/bad-request', 'chat cannot accept a new message right now', {})
      }
      const info = this.pool.chatInfo(id)
      const chatDisplay = info?.role ?? info?.label ?? id
      const label = jobLabel(`${PANEL_SYNC_LABEL_PREFIX} ${chatDisplay}`, message)
      const leadingNotice = formatPanelSendNotice(message)
      const permissionResolver = this.panelChat?.permissionResolverFor?.(owner)
      const controller = new AbortController()
      const ownerId = owner as NonNullable<Parameters<ChatJobsFace['start']>[0]['owner']>
      try {
        const jobId = jobs.start({
          kind: PANEL_SYNC_JOB_KIND,
          label,
          owner: ownerId,
          run: job => ({
            done: runTurnAsJob(
              hooks => this.pool.send(id, message, controller.signal, hooks),
              controller.signal,
              job,
              permissionResolver,
              leadingNotice,
            ),
            cancel: (reason) => { controller.abort(new Error(reason ?? 'acp-resume: chat job killed')) },
          }),
        })
        return { jobId }
      } catch (error: unknown) {
        const code = error !== null && typeof error === 'object' ? Reflect.get(error, 'code') : undefined
        if (code === 'JOB_OWNER_NOT_LIVE') {
          throw new RemoteError('acp-resume/owner-not-live', 'owner session is not live', { chatId: id, ownerSessionId: owner })
        }
        if (code === 'JOB_CONTROLLER_UNAVAILABLE' || code === 'JOB_OWNER_REGISTRY_UNAVAILABLE') {
          throw new RemoteError('acp-resume/job-unavailable', 'background jobs are unavailable for this session', {})
        }
        if (code === 'JOB_LIMIT_REACHED') {
          throw new RemoteError('acp-resume/job-limit', 'background job limit reached for this session', {})
        }
        throw new RemoteError('gateway/bad-request', 'could not start background turn', {})
      }
    }

    // D89/D94 quiet direct send path: single-flight guard + direct pool.send without mounting a host job.
    const permissionResolver = this.panelChat?.permissionResolverFor?.(owner)
    return this.runDirectSend(id, message, permissionResolver)
  }

  /**
   * Queue a mid-turn steering instruction into a running chat from the right sidebar (D85).
   * Enforces D44 seat ownership, bypasses the main model, and reuses the running turn's job.
   */
  @Remote
  async steer(chatId: string, message: string, sessionId?: string): Promise<{ readonly queued: boolean; readonly messageId?: string }> {
    const id = this.ownedChat(chatId, sessionId)
    return await this.runSteer(id, message)
  }

  /**
   * Open a standalone, ownerless direct ACP chat from the full-width `main` workbench (D96).
   * Requires a Gateway-authenticated local owner peer (`this.ctx.invocation.peer.principal.kind === 'owner'`)
   * and creates an isolated `{ direct: true, ownerSessionId: undefined }` chat without touching or
   * depending on any DSH main conversation or team roster.
   */
  @Remote
  async workbenchStart(options?: PanelWorkbenchStartOptions): Promise<PanelStartResult> {
    this.requireOwnerPrincipal()
    if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: start options must be an object', {})
    }
    if (options !== undefined && Object.hasOwn(options, 'role') && Reflect.get(options, 'role') !== undefined) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: standalone workbench chats do not bind team roles', {})
    }
    const rawBackend = options?.backend
    if (rawBackend !== undefined && typeof rawBackend !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: backend must be a string', {})
    }
    const backend = rawBackend?.trim() || undefined
    const cwd = options?.cwd === undefined ? homedir() : validateWorkbenchCwd(options.cwd)
    try {
      const chat = await this.pool.start(cwd, undefined, {
        ...(backend === undefined ? {} : { backend }),
        direct: true,
      })
      return {
        chatId: chat.chatId,
        backend: chat.backend,
        backendDisplay: chat.backendDisplay,
        ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
      }
    } catch (error: unknown) {
      throw this.mapStartError(error)
    }
  }

  /** Send a quiet direct message to an isolated standalone workbench chat (D96); group-dedicated sessions sync to their Group Room (D103). */
  @Remote
  async workbenchSend(chatId: string, message: string, images?: readonly GroupPostImage[], files?: readonly GroupPostFile[]): Promise<PanelSendResult> {
    const id = this.workbenchChat(chatId)
    const validatedImages = validateGroupPostImagesArg(images)
    const validatedFiles = validateGroupPostFilesArg(files)
    if (
      typeof message !== 'string'
      || (message.trim() === ''
        && (validatedImages === undefined || validatedImages.length === 0)
        && (validatedFiles === undefined || validatedFiles.length === 0))
    ) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: message must be a non-empty string', {})
    }
    const group = this.pool.groupOfChat?.(id)
    if (group !== undefined) {
      return this.runGroupMemberSend(group.id, id, message, validatedImages, validatedFiles)
    }
    // Standalone workbench chats have no owning DSH session Agent: no job, fail-closed permission resolver.
    return this.runDirectSend(id, message, undefined, validatedImages, validatedFiles)
  }

  /** Steer an in-flight turn of an isolated standalone workbench chat (D96/D157); degrades to explicit deferred queue when steer is unsupported (D168). */
  @Remote
  async workbenchSteer(
    chatId: string,
    message: string,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
  ): Promise<{ readonly queued: boolean; readonly messageId?: string; readonly deferredQueue?: true; readonly queuedItem?: QueuedSendSummary }> {
    const id = this.workbenchChat(chatId)
    const validatedImages = validateGroupPostImagesArg(images)
    const validatedFiles = validateGroupPostFilesArg(files)
    const group = this.pool.groupOfChat?.(id)
    const info = this.pool.chatInfo(id)
    // D171 / D173: queue up front only when steering is known to fail. Otherwise steer (bounded); a rejection is
    // remembered for this chat by the pool and lands in the catch, which queues the message.
    if (info?.inFlight !== undefined && info.steer === 'unsupported') {
      try {
        const queuedItem = this.pool.enqueueQueuedSend(id, message, {
          ...(group === undefined ? {} : { groupId: group.id, viaFocus: true as const }),
          ...(validatedImages === undefined || validatedImages.length === 0 ? {} : { images: validatedImages }),
          ...(validatedFiles === undefined || validatedFiles.length === 0 ? {} : { files: validatedFiles }),
          reason: 'steer-unsupported',
        })
        return { queued: true, deferredQueue: true as const, queuedItem }
      } catch (queueErr: unknown) {
        if (queueErr instanceof QueuedSendLimitError) {
          throw new RemoteError('acp-resume/queue-limit', queueErr.message, {
            chatId: queueErr.chatId,
            max: queueErr.max,
            ...(queueErr.memberName === undefined ? {} : { name: queueErr.memberName }),
          })
        }
        throw queueErr
      }
    }
    try {
      // D173: group members get the post first (outcome recorded on it); standalone chats get a bounded steer.
      return await this.runSteer(id, message, validatedImages, validatedFiles, 'workbench')
    } catch (error: unknown) {
      const code = error instanceof RemoteError ? error.code : undefined
      if (
        code === 'acp-resume/steer-unsupported'
        || code === 'acp-resume/image-steer-unsupported'
        || code === 'acp-resume/file-steer-unsupported'
      ) {
        const reason: QueuedSendReason = code === 'acp-resume/steer-unsupported'
          ? 'steer-unsupported'
          : 'attachment-steer-unsupported'
        try {
          const queuedItem = this.pool.enqueueQueuedSend(id, message, {
            ...(group === undefined ? {} : { groupId: group.id, viaFocus: true as const }),
            ...(validatedImages === undefined || validatedImages.length === 0 ? {} : { images: validatedImages }),
            ...(validatedFiles === undefined || validatedFiles.length === 0 ? {} : { files: validatedFiles }),
            reason,
          })
          return { queued: true, deferredQueue: true as const, queuedItem }
        } catch (queueErr: unknown) {
          if (queueErr instanceof QueuedSendLimitError) {
            throw new RemoteError('acp-resume/queue-limit', queueErr.message, {
              chatId: queueErr.chatId,
              max: queueErr.max,
              ...(queueErr.memberName === undefined ? {} : { name: queueErr.memberName }),
            })
          }
          throw queueErr
        }
      }
      throw error
    }
  }

  /** Cancel one explicit deferred queued send and return its payload so UI `[编辑]` can restore draft & attachments (D168). */
  @Remote
  workbenchCancelQueued(chatId: string, queueId: string): { readonly cancelled: boolean; readonly item?: QueuedSendSummary } {
    const id = this.workbenchChat(chatId)
    if (typeof queueId !== 'string' || queueId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: queueId must be a non-empty string', {})
    }
    const item = this.pool.cancelQueuedSend(id, queueId.trim())
    return item === undefined ? { cancelled: false } : { cancelled: true, item }
  }

  /** Acknowledge and clear a circuit-breaker drop notice once the client has restored draft & shown notice (D168). */
  @Remote
  workbenchAckQueuedDrop(chatId: string, dropId: string): { readonly acknowledged: boolean } {
    const id = this.workbenchChat(chatId)
    if (typeof dropId !== 'string' || dropId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: dropId must be a non-empty string', {})
    }
    return { acknowledged: this.pool.acknowledgeQueuedDrop(id, dropId.trim()) }
  }

  /** Release the live process of an isolated standalone workbench chat (D96). */
  @Remote
  async workbenchClose(chatId: string): Promise<null> {
    await this.pool.close(this.workbenchChat(chatId))
    return null
  }

  /** Delete an isolated standalone workbench chat locally and optionally remotely (D96/D54). */
  @Remote
  async workbenchPurge(chatId: string, remote?: boolean): Promise<{ readonly remote?: 'deleted' | 'already-gone' }> {
    const id = this.workbenchChat(chatId)
    return await this.pool.remove(id, remote === true ? { remote: true } : {})
  }

  /** Read available model/effort options for an isolated standalone workbench chat (with optional on-demand `probe`, D96/D161). */
  @Remote
  workbenchChatOptions(chatId: string, probe?: boolean): ChatOptions | Promise<ChatOptions> {
    const id = this.workbenchChat(chatId)
    return probe === true ? this.pool.probeChatOptions(id) : this.pool.chatOptions(id)
  }

  /** Read backend-level model/effort catalog (scoped to optional `model`, with optional on-demand `probe`, 1.9.3 / D135, owner-only). */
  @Remote
  workbenchBackendOptions(
    backend?: string,
    model?: string,
    probe?: boolean,
    cwd?: string,
  ): BackendSelectableOptions | Promise<BackendSelectableOptions> {
    this.requireOwnerPrincipal()
    if (backend !== undefined && typeof backend !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: backend must be a string', {})
    }
    if (model !== undefined && typeof model !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: model must be a string', {})
    }
    if (probe !== undefined && typeof probe !== 'boolean') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: probe must be a boolean', {})
    }
    if (cwd !== undefined && typeof cwd !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: cwd must be a string', {})
    }
    try {
      if (probe === true) {
        return this.pool.probeBackendModelOptions(backend, model, cwd)
      }
      return this.pool.backendOptions(backend, model)
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'unknown backend', {})
    }
  }

  /** Change the model of an isolated standalone workbench chat (D96). */
  @Remote
  async workbenchSetChatModel(chatId: string, model: string): Promise<null> {
    const id = this.workbenchChat(chatId)
    return this.settingResult(this.pool.setChatModel(id, model))
  }

  /** Change the reasoning effort of an isolated standalone workbench chat (D96). */
  @Remote
  async workbenchSetChatEffort(chatId: string, effort: string): Promise<null> {
    const id = this.workbenchChat(chatId)
    return this.settingResult(this.pool.setChatEffort(id, effort))
  }

  // ---- D100 Pure ACP Bots, Groups & Group Rooms -------------------------

  /** Read-only snapshot of persistent workbench Bots and Groups (D100). */
  @Remote
  workbenchState(): PanelWorkbenchState {
    this.requireOwnerPrincipal()
    return {
      bots: this.pool.listBots(),
      groups: this.pool.listGroups().map(group => this.pool.projectGroup(group)),
    }
  }

  /** Read pointer-only entries of one Group Room (D100). */
  @Remote
  workbenchGroupPosts(groupId: string, afterSeq?: number, limit?: number): PanelGroupPostsResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    const group = this.pool.getGroup(groupId)
    if (group === undefined) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: unknown group', {})
    }
    if (afterSeq !== undefined && (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: afterSeq must be a non-negative integer', {})
    }
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TURNS_LIMIT)) {
      throw new RemoteError('gateway/bad-request', `acp-resume: limit must be an integer from 1 to ${MAX_TURNS_LIMIT}`, {})
    }
    const handoffs = this.pool.reconcileGroupHandoffs(groupId)
    const userAsks = this.pool.reconcileGroupUserAsks(groupId)
    const rawEntries = this.pool.readGroupPosts(groupId, {
      ...(afterSeq === undefined ? {} : { afterSeq }),
      ...(limit === undefined ? {} : { limit }),
    }).filter(entry => entry.kind !== 'handoff' && entry.kind !== 'handoff-migrated' && entry.kind !== 'user-ask' && entry.kind !== 'attention-dismissed')
    // F01: Classify generic `turn-failed` / `error` replies when the underlying backend or recent reconnect-failed event
    // proves authentication is required (or quota / upstream-unavailable) without echoing raw backend text (D31).
    let chatsById: Map<string, PooledChatInfo> | undefined
    const backendSnapshot = this.backendStatus?.snapshot()
    const entries = rawEntries.map((entry): GroupRoomEntry => {
      if (entry.kind !== 'reply' || entry.stopReason !== 'error') return entry
      if (entry.error !== undefined && entry.error !== 'turn-failed' && entry.error !== 'error') return entry
      if (chatsById === undefined) {
        chatsById = new Map(this.pool.listChats().map(c => [c.chatId, c]))
      }
      const chat = chatsById.get(entry.chatId)
      let classified: FailureKind | 'auth-required' | undefined
      if (chat !== undefined && backendSnapshot !== undefined) {
        const status = backendSnapshot.backends.find(b => b.id === chat.backend)
        if (status !== undefined && (status.readiness === 'needs-login' || status.reason === 'login-required')) {
          classified = 'auth-required'
        }
      }
      if (classified === undefined && chat !== undefined) {
        const recent = this.pool.turnEntries(entry.chatId)
        for (let i = recent.length - 1; i >= 0; i -= 1) {
          const ev = recent[i]!
          if (ev.kind === 'event' && ev.event === 'reconnect-failed' && Math.abs(ev.at - entry.at) <= 15_000) {
            if (isAuthFailure({ message: ev.error })) {
              classified = 'auth-required'
              break
            }
            classified = classifyFailure({ message: ev.error })
            if (classified !== undefined) break
          }
        }
      }
      return classified === undefined ? entry : { ...entry, error: classified }
    })
    const queuedSends = this.pool.listGroupQueuedSends?.(groupId) ?? []
    const queuedDrops = this.pool.listGroupQueuedDrops?.(groupId) ?? []
    const steerStates = this.pool.listGroupSteerStates?.(groupId) ?? []
    return {
      group: this.pool.projectGroup(group),
      entries,
      handoffs,
      userAsks,
      ...(queuedSends.length > 0 ? { queuedSends } : {}),
      ...(queuedDrops.length > 0 ? { queuedDrops } : {}),
      ...(steerStates.length > 0 ? { steerStates } : {}),
    }
  }

  /** Create a persistent workbench Bot and optionally open its first chat session (D100). */
  @Remote
  async workbenchCreateBot(input: CreateBotInput & { readonly startChat?: boolean }): Promise<{ readonly bot: BotProfile; readonly chat?: PanelStartResult }> {
    this.requireOwnerPrincipal()
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: bot input must be an object', {})
    }
    const defaultCwd = input.defaultCwd === undefined || input.defaultCwd.trim() === ''
      ? undefined
      : validateWorkbenchCwd(input.defaultCwd)
    let bot: BotProfile
    try {
      bot = this.pool.createBot({
        name: typeof input.name === 'string' ? input.name : '',
        ...(typeof input.purpose === 'string' ? { purpose: input.purpose } : {}),
        ...(typeof input.backend === 'string' && input.backend.trim() !== '' ? { backend: input.backend } : {}),
        ...(typeof input.variant === 'string' && input.variant.trim() !== '' ? { variant: input.variant } : {}),
        ...(typeof input.model === 'string' && input.model.trim() !== '' ? { model: input.model } : {}),
        ...(typeof input.effort === 'string' && input.effort.trim() !== '' ? { effort: input.effort } : {}),
        ...(typeof input.avatar === 'string' && input.avatar.trim() !== '' ? { avatar: input.avatar } : {}),
        ...(defaultCwd === undefined ? {} : { defaultCwd }),
      })
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not create bot', {})
    }
    if (input.startChat === false) return { bot }
    try {
      const chat = await this.pool.startBotChat(bot.id, { ...(defaultCwd === undefined ? {} : { cwd: defaultCwd }) })
      return {
        bot,
        chat: {
          chatId: chat.chatId,
          backend: chat.backend,
          backendDisplay: chat.backendDisplay,
          ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
        },
      }
    } catch (error: unknown) {
      throw this.mapStartError(error)
    }
  }

  /** Update a persistent Bot profile and/or its `MEMORY.md` (D100). */
  @Remote
  workbenchUpdateBot(botId: string, patch: UpdateBotInput): BotProfile {
    this.requireOwnerPrincipal()
    if (typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: botId must be a non-empty string', {})
    }
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: bot update must be an object', {})
    }
    const defaultCwd = patch.defaultCwd === undefined || patch.defaultCwd === null || patch.defaultCwd === ''
      ? patch.defaultCwd
      : validateWorkbenchCwd(patch.defaultCwd)
    try {
      return this.pool.updateBot(botId, { ...patch, ...(defaultCwd === undefined ? {} : { defaultCwd }) })
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not update bot', {})
    }
  }

  /** Read a Bot's host-managed `MEMORY.md` (D100). */
  @Remote
  workbenchReadBotMemory(botId: string): { readonly content: string; readonly sections: BotMemorySections } {
    this.requireOwnerPrincipal()
    if (typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: botId must be a non-empty string', {})
    }
    try {
      // `sections` (D101-B fix) lets the settings view label who wrote what: user notes, the Bot's own section, saved excerpts.
      const content = this.pool.readBotMemory(botId)
      return { content, sections: parseBotMemory(content) }
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'unknown bot', {})
    }
  }

  /** Append one provenance-tagged bot reply excerpt to a Bot's host-managed `MEMORY.md` without evicting user rules (D100 B2). */
  @Remote
  workbenchAppendBotMemory(
    botId: string,
    note: string,
    meta?: BotMemoryExcerptMeta,
  ): { readonly content: string; readonly truncated: boolean; readonly droppedExcerpts: number } {
    this.requireOwnerPrincipal()
    if (typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: botId must be a non-empty string', {})
    }
    if (typeof note !== 'string' || note.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: memory note must be a non-empty string', {})
    }
    const cleanMeta: BotMemoryExcerptMeta | undefined = meta !== undefined && typeof meta === 'object' && meta !== null && !Array.isArray(meta)
      ? {
          ...(typeof meta.authorName === 'string' ? { authorName: meta.authorName } : {}),
          ...(typeof meta.chatId === 'string' ? { chatId: meta.chatId } : {}),
          ...(typeof meta.turnSeq === 'number' && Number.isFinite(meta.turnSeq) ? { turnSeq: meta.turnSeq } : {}),
          ...(typeof meta.at === 'number' && Number.isFinite(meta.at) ? { at: meta.at } : {}),
        }
      : undefined
    try {
      return this.pool.appendBotMemory(botId, note, cleanMeta)
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not save memory note', {})
    }
  }

  /** Open a new standalone chat session owned by an existing Bot (D100). */
  @Remote
  async workbenchStartBotChat(botId: string, options?: { readonly cwd?: string }): Promise<PanelStartResult> {
    this.requireOwnerPrincipal()
    if (typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: botId must be a non-empty string', {})
    }
    const cwd = options?.cwd === undefined || options.cwd.trim() === ''
      ? undefined
      : validateWorkbenchCwd(options.cwd)
    try {
      const chat = await this.pool.startBotChat(botId, { ...(cwd === undefined ? {} : { cwd }) })
      return {
        chatId: chat.chatId,
        backend: chat.backend,
        backendDisplay: chat.backendDisplay,
        ...(chat.fallbackNotice === undefined ? {} : { fallbackNotice: chat.fallbackNotice }),
      }
    } catch (error: unknown) {
      throw this.mapStartError(error)
    }
  }

  /** Delete a persistent Bot and cascade-delete all of its chats and `MEMORY.md` (D100). */
  @Remote
  async workbenchDeleteBot(botId: string): Promise<null> {
    this.requireOwnerPrincipal()
    if (typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: botId must be a non-empty string', {})
    }
    try {
      await this.pool.deleteBot(botId)
      return null
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not delete bot', {})
    }
  }

  /**
   * Promote an existing 1.x ACP chat IN PLACE to a persistent Bot (D178).
   * Preserves `chatId`, `remoteSessionId`, `cwd`, `turns/<chatId>.jsonl`, and `ownerSessionId`.
   */
  @Remote
  promoteChatToBot(chatId: string, input: PromoteChatToBotInput): PromoteChatToBotResult {
    this.requireOwnerPrincipal()
    if (typeof chatId !== 'string' || chatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: chatId must be a non-empty string', {})
    }
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: promote input must be an object', {})
    }
    try {
      return this.pool.promoteChatToBot(chatId.trim(), {
        name: input.name,
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
      })
    } catch (error: unknown) {
      if (error instanceof PromoteChatError) {
        throw new RemoteError('acp-resume/promote-failed', error.message, {
          chatId: chatId.trim(),
          reason: error.reason,
        })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not promote chat to bot', {})
    }
  }

  /** Create a workbench Group (ownerless direct members only, D100). */
  @Remote
  workbenchCreateGroup(input: CreateGroupInput): GroupRecord {
    this.requireOwnerPrincipal()
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: group input must be an object', {})
    }
    const defaultCwd = input.defaultCwd === undefined || input.defaultCwd.trim() === ''
      ? undefined
      : validateWorkbenchCwd(input.defaultCwd)
    for (const member of input.members ?? []) {
      // Reuse strict D96 ownerless direct-chat gate before hitting the pool.
      this.workbenchChat(member.chatId)
    }
    try {
      return this.pool.projectGroup(this.pool.createGroup({
        name: typeof input.name === 'string' ? input.name : '',
        ...(defaultCwd === undefined ? {} : { defaultCwd }),
        ...(typeof input.hostChatId === 'string' && input.hostChatId.trim() !== '' ? { hostChatId: input.hostChatId.trim() } : {}),
        ...(input.members === undefined ? {} : { members: input.members }),
      }))
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not create group', {})
    }
  }

  /** Update a Group's name or defaultCwd (D100). */
  @Remote
  workbenchUpdateGroup(groupId: string, patch: UpdateGroupInput): GroupRecord {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: group update must be an object', {})
    }
    if (patch.hostChatId !== undefined && typeof patch.hostChatId !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: group main bot (hostChatId) must be a string', {})
    }
    if (patch.handoffDefaultMode !== undefined && patch.handoffDefaultMode !== 'manual' && patch.handoffDefaultMode !== 'auto') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: handoffDefaultMode must be manual or auto', {})
    }
    if (patch.handoffPolicies !== undefined && !Array.isArray(patch.handoffPolicies)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: handoffPolicies must be an array', {})
    }
    if (patch.maxAutoHops !== undefined && typeof patch.maxAutoHops !== 'number') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: maxAutoHops must be 0 (unlimited) or an integer between 1 and 20', {})
    }
    if (patch.groupRules !== undefined && patch.groupRules !== null && typeof patch.groupRules !== 'string') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupRules must be a string or null', {})
    }
    const defaultCwd = patch.defaultCwd === undefined || patch.defaultCwd === null || patch.defaultCwd === ''
      ? patch.defaultCwd
      : validateWorkbenchCwd(patch.defaultCwd)
    try {
      return this.pool.projectGroup(this.pool.updateGroup(groupId, { ...patch, ...(defaultCwd === undefined ? {} : { defaultCwd }) }))
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not update group', {})
    }
  }

  /** Append one human decision/message to a Group's read-only agreements (`groupRules`, D189). */
  @Remote
  workbenchPinGroupRule(groupId: string, text: string): GroupRecord {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof text !== 'string' || text.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: pinned group rule text must be a non-empty string', {})
    }
    try {
      return this.pool.projectGroup(this.pool.pinGroupRule(groupId, text))
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not pin group rule', {})
    }
  }

  /** Add an ownerless standalone direct chat to a Group (D100). */
  @Remote
  workbenchAddGroupMember(groupId: string, chatId: string, roleHint?: string): GroupRecord {
    const id = this.workbenchChat(chatId)
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    try {
      return this.pool.projectGroup(this.pool.addGroupMember(groupId, id, typeof roleHint === 'string' ? roleHint : undefined))
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not add member to group', {})
    }
  }

  /** Remove a member from a Group and immediately revoke its group MCP token (D100). */
  @Remote
  workbenchRemoveGroupMember(groupId: string, chatId: string): GroupRecord {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof chatId !== 'string' || chatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and chatId must be non-empty strings', {})
    }
    try {
      return this.pool.projectGroup(this.pool.removeGroupMember(groupId, chatId))
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not remove member from group', {})
    }
  }

  /** Dissolve a Group, remove its room log, and revoke every former member's group MCP token (D100). */
  @Remote
  workbenchDeleteGroup(groupId: string): null {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    try {
      this.pool.deleteGroup(groupId)
      return null
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not delete group', {})
    }
  }

  /**
   * Post one human message to a Group Room (D100 calibrated):
   * - Explicit `@name` mentions address ONLY those members (idle/released -> wake; in-flight -> the post is written, then
   *   steered with a timeout, per-target outcome on the post; known-unsupported -> the D168 deferred queue).
   * - Zero explicit `@` mentions -> route to the group's Main Bot (`hostChatId`); refuses with D31 `host-unavailable` when offline/busy/deleted/removed.
   */
  @Remote
  workbenchPostGroupMessage(
    groupId: string,
    text: string,
    expectedRevision?: number,
    explicitMentions?: readonly string[],
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
    replyToAskId?: string,
  ): PanelGroupPostResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    const validatedImages = validateGroupPostImagesArg(images)
    const validatedFiles = validateGroupPostFilesArg(files)
    if (
      typeof text !== 'string'
      || (text.trim() === ''
        && (validatedImages === undefined || validatedImages.length === 0)
        && (validatedFiles === undefined || validatedFiles.length === 0))
    ) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: message must be a non-empty string', {})
    }
    if (expectedRevision !== undefined && (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: expectedRevision must be a non-negative integer', {})
    }
    let validatedExplicitMentions: readonly string[] | undefined
    if (explicitMentions !== undefined) {
      if (!Array.isArray(explicitMentions) || explicitMentions.some(id => typeof id !== 'string' || id.trim() === '')) {
        throw new RemoteError('gateway/bad-request', 'acp-resume: explicitMentions must be an array of non-empty strings', {})
      }
      validatedExplicitMentions = explicitMentions.map(id => id.trim())
    }
    const cleanReplyToAskId = typeof replyToAskId === 'string' && replyToAskId.trim() !== '' ? replyToAskId.trim() : undefined
    try {
      // D173: the post is written first and returned at once; busy targets are steered after it (bounded) and their
      // per-target outcome arrives with the room snapshot (`steerStates`).
      const result = this.pool.postToGroupRoom(groupId, text, {
        ...(this.backendStatus === undefined ? {} : { backendStatus: this.backendStatus.snapshot() }),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        ...(validatedExplicitMentions === undefined ? {} : { explicitMentions: validatedExplicitMentions }),
        ...(validatedImages === undefined ? {} : { images: validatedImages }),
        ...(validatedFiles === undefined ? {} : { files: validatedFiles }),
        ...(cleanReplyToAskId === undefined ? {} : { replyToAskId: cleanReplyToAskId }),
      })
      return {
        ...(result.post === undefined ? {} : { post: result.post }),
        wokenChatIds: result.wokenChatIds,
        steeredChatIds: result.steeredChatIds,
        ...(result.queuedChatIds.length > 0 ? { queuedChatIds: result.queuedChatIds } : {}),
        ...(result.queued.length > 0 ? { queued: result.queued } : {}),
        skipped: result.skipped,
      }
    } catch (error: unknown) {
      if (error instanceof QueuedSendLimitError) {
        throw new RemoteError('acp-resume/queue-limit', error.message, {
          chatId: error.chatId,
          max: error.max,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
        })
      }
      if (error instanceof GroupImageSteerUnsupportedError) {
        throw new RemoteError('acp-resume/image-steer-unsupported', error.message, {
          chatId: error.chatId,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
          ...(error.backendDisplay === undefined ? {} : { backend: error.backendDisplay }),
        })
      }
      if (error instanceof GroupFileSteerUnsupportedError) {
        throw new RemoteError('acp-resume/file-steer-unsupported', error.message, {
          chatId: error.chatId,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
          ...(error.backendDisplay === undefined ? {} : { backend: error.backendDisplay }),
        })
      }
      if (error instanceof GroupImageUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof GroupFileUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      if (error instanceof GroupHostUnavailableError) {
        throw new RemoteError('acp-resume/host-unavailable', 'group main bot is unavailable', {
          reason: error.reason,
          ...(error.hostName === undefined ? {} : { hostName: error.hostName }),
        })
      }
      if (error instanceof GroupUnknownMentionError) {
        throw new RemoteError('acp-resume/unknown-mention', 'unknown group member mention', {
          mention: error.mention,
        })
      }
      if (error instanceof GroupAmbiguousMentionError) {
        throw new RemoteError('acp-resume/ambiguous-mention', 'ambiguous group member mention', {
          mention: error.mention,
          count: error.count,
        })
      }
      if (error instanceof GroupRevisionMismatchError) {
        throw new RemoteError('acp-resume/group-revision-mismatch', 'group membership or main bot changed before send', {
          expectedRevision: error.expectedRevision,
          currentRevision: error.currentRevision,
        })
      }
      if (error instanceof Error && error.message.includes('exceeds maximum length')) {
        throw new RemoteError('acp-resume/post-too-long', 'group post exceeds maximum length', {})
      }
      throw this.mapStartError(error)
    }
  }

  /**
   * Approve a human-confirmed peer or shared-task handoff inside a Group Room (D104):
   * wakes ONLY the requested member `targetChatId` with a nonce-fenced untrusted resource block,
   * never modifies trusted instructions, and deduplicates repeat/same-turn approvals idempotently.
   */
  @Remote
  workbenchApproveHandoff(
    groupId: string,
    targetChatId: string,
    sourceReplySeq?: number,
    taskId?: string,
    handoffId?: string,
    manualOverride?: boolean,
    assistOnly?: boolean,
  ): PanelGroupHandoffResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof targetChatId !== 'string' || targetChatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: targetChatId must be a non-empty string', {})
    }
    if (sourceReplySeq !== undefined && (typeof sourceReplySeq !== 'number' || !Number.isSafeInteger(sourceReplySeq) || sourceReplySeq < 1)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: sourceReplySeq must be a positive integer', {})
    }
    if (taskId !== undefined && (typeof taskId !== 'string' || taskId.trim() === '')) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: taskId must be a non-empty string', {})
    }
    if (handoffId !== undefined && (typeof handoffId !== 'string' || handoffId.trim() === '')) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: handoffId must be a non-empty string', {})
    }
    try {
      const result = this.pool.approveGroupHandoff({
        groupId: groupId.trim(),
        targetChatId: targetChatId.trim(),
        ...(sourceReplySeq === undefined ? {} : { sourceReplySeq }),
        ...(taskId === undefined ? {} : { taskId: taskId.trim() }),
        ...(handoffId === undefined ? {} : { handoffId: handoffId.trim() }),
        ...(manualOverride === true ? { manualOverride: true } : {}),
        ...(assistOnly === true ? { assistOnly: true } : {}),
        ...(this.backendStatus === undefined ? {} : { backendStatus: this.backendStatus.snapshot() }),
      })
      return {
        ...(result.post === undefined ? {} : { post: result.post }),
        ...(result.handoff === undefined ? {} : { handoff: result.handoff }),
        alreadyApproved: result.alreadyApproved,
        ...(result.noOp === true ? { noOp: true } : {}),
      }
    } catch (error: unknown) {
      if (error instanceof GroupHandoffError) {
        throw new RemoteError('acp-resume/handoff-rejected', error.message, {
          reason: error.reason,
          ...(error.targetName === undefined ? {} : { targetName: error.targetName }),
          ...(error.detail === undefined ? {} : { detail: error.detail }),
        })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not approve handoff', {})
    }
  }

  /** Persist an `ignored` decision for one pending handoff (survives group switch, refresh, and restart, D116). */
  @Remote
  workbenchIgnoreHandoff(
    groupId: string,
    handoffId: string,
  ): { readonly handoff: ProjectedGroupHandoff } {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof handoffId !== 'string' || handoffId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: handoffId must be a non-empty string', {})
    }
    try {
      const handoff = this.pool.ignoreGroupHandoff(groupId.trim(), handoffId.trim())
      return { handoff }
    } catch (error: unknown) {
      if (error instanceof GroupHandoffError) {
        throw new RemoteError('acp-resume/handoff-rejected', error.message, {
          reason: error.reason,
          ...(error.targetName === undefined ? {} : { targetName: error.targetName }),
          ...(error.detail === undefined ? {} : { detail: error.detail }),
        })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not ignore handoff', {})
    }
  }

  /** Persist human acknowledgment ("知道了" / "全部知道了") for Tier-2 group attention notices (owner-only, D204). */
  @Remote
  workbenchDismissGroupAttention(
    groupId: string,
    noticeIds?: readonly string[],
  ): { readonly dismissedIds: readonly string[] } {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (noticeIds !== undefined && (!Array.isArray(noticeIds) || noticeIds.some(id => typeof id !== 'string'))) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: noticeIds must be an array of strings', {})
    }
    try {
      return this.pool.dismissGroupAttention(groupId.trim(), noticeIds)
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not dismiss attention notice', {})
    }
  }

  /** Human reply (option click or custom reply) to a pending `ask_user` prompt (owner-only, D151). */
  @Remote
  workbenchReplyUserAsk(
    groupId: string,
    askId: string,
    text: string,
    chosenOption?: string,
    viaFocus?: boolean,
  ): { readonly ask: ProjectedGroupUserAsk; readonly post?: GroupUserPost } {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof askId !== 'string' || askId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: askId must be a non-empty string', {})
    }
    if (typeof text !== 'string' || text.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: reply text must be a non-empty string', {})
    }
    try {
      const result = this.pool.replyGroupUserAsk({
        groupId: groupId.trim(),
        askId: askId.trim(),
        text: text.trim(),
        ...(typeof chosenOption === 'string' && chosenOption.trim() !== '' ? { chosenOption: chosenOption.trim() } : {}),
        ...(viaFocus === true ? { viaFocus: true } : {}),
        ...(this.backendStatus === undefined ? {} : { backendStatus: this.backendStatus.snapshot() }),
      })
      return { ask: result.ask, post: result.post }
    } catch (error: unknown) {
      if (error instanceof GroupUserAskError) {
        if (error.reason === 'target-busy') {
          throw new RemoteError('acp-resume/chat-busy', error.message, {})
        }
        throw new RemoteError('gateway/bad-request', error.message, {})
      }
      if (error instanceof AcpSteerUnsupportedError) {
        throw new RemoteError('acp-resume/steer-unsupported', error.message, { chatId: '' })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not reply to user ask', {})
    }
  }

  /** Human dismissal of a pending `ask_user` prompt (owner-only, zero wakes, D151). */
  @Remote
  workbenchDismissUserAsk(
    groupId: string,
    askId: string,
  ): { readonly ask: ProjectedGroupUserAsk } {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof askId !== 'string' || askId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: askId must be a non-empty string', {})
    }
    try {
      const ask = this.pool.dismissGroupUserAsk(groupId.trim(), askId.trim())
      return { ask }
    } catch (error: unknown) {
      if (error instanceof GroupUserAskError) {
        throw new RemoteError('gateway/bad-request', error.message, {})
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not dismiss user ask', {})
    }
  }

  /** Human-initiated Kanban task member wake or reassignment (D149 Scheme A; zero auto-wake, decoupled from pending handoffs). */
  @Remote
  workbenchWakeTaskMember(
    groupId: string,
    taskId: string,
    targetChatId: string,
  ): PanelWakeTaskMemberResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof taskId !== 'string' || taskId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: taskId must be a non-empty string', {})
    }
    if (typeof targetChatId !== 'string' || targetChatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: targetChatId must be a non-empty string', {})
    }
    try {
      const result = this.pool.wakeGroupTaskMember({
        groupId: groupId.trim(),
        taskId: taskId.trim(),
        targetChatId: targetChatId.trim(),
        ...(this.backendStatus === undefined ? {} : { backendStatus: this.backendStatus.snapshot() }),
      })
      return {
        post: result.post,
        task: result.task,
        ...(result.previousAssigneeChatId === undefined ? {} : { previousAssigneeChatId: result.previousAssigneeChatId }),
        ...(result.previousAssigneeName === undefined ? {} : { previousAssigneeName: result.previousAssigneeName }),
      }
    } catch (error: unknown) {
      if (error instanceof GroupHandoffError) {
        throw new RemoteError('acp-resume/handoff-rejected', error.message, {
          reason: error.reason,
          ...(error.targetName === undefined ? {} : { targetName: error.targetName }),
          ...(error.detail === undefined ? {} : { detail: error.detail }),
        })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not wake task member', {})
    }
  }

  /** Read per-backend quota + group-local cumulative spent for ONLY backends used by this group (D148; active click only). */
  @Remote
  async workbenchGroupQuota(groupId: string, refresh?: boolean): Promise<PanelGroupQuotaResponse> {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (refresh !== undefined && typeof refresh !== 'boolean') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: refresh must be a boolean', {})
    }
    const cleanId = groupId.trim()
    let entries
    try {
      entries = this.pool.groupQuotaBackends(cleanId)
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'unknown group', {})
    }
    const now = Date.now()
    const backends = await Promise.all(entries.map(async (entry): Promise<PanelGroupBackendQuota> => {
      let usage: BackendUsage
      if (entry.protocol === 'codex' && this.usageService !== undefined) {
        try {
          const rows = await this.usageService.read({ backend: entry.backend, ...(refresh === true ? { refresh: true } : {}) })
          usage = rows[0] ?? { backend: entry.backend, protocol: 'codex', status: 'error', fetchedAt: now, error: 'no quota data returned' }
        } catch (error: unknown) {
          usage = {
            backend: entry.backend,
            protocol: 'codex',
            status: 'error',
            fetchedAt: now,
            error: error instanceof Error ? error.message : String(error),
          }
        }
      } else {
        usage = { backend: entry.backend, protocol: entry.protocol, status: 'unsupported', fetchedAt: now }
      }
      const statusLabel = this.backendStatus?.snapshot().backends.find(r => r.id === entry.backend)?.label
      return {
        backend: entry.backend,
        label: statusLabel !== undefined && statusLabel.trim() !== '' ? statusLabel.trim() : entry.label,
        kind: entry.kind,
        memberNames: entry.memberNames,
        usage,
        spent: entry.spent,
      }
    }))
    return { groupId: cleanId, fetchedAt: now, backends }
  }

  /** Stop ONLY one in-flight standalone workbench / group member chat without disturbing sibling bots (D100 Round-3). */
  @Remote
  async workbenchStopChat(chatId: string): Promise<{ readonly stopped: boolean }> {
    const id = this.workbenchChat(chatId)
    return await this.pool.stopTurn(id)
  }

  /** Close live process and clear `remoteSessionId` so the next turn opens a brand-new remote session (D117 Phase 3a). */
  @Remote
  async workbenchResetChatSession(chatId: string): Promise<{ readonly chatId: string; readonly remoteSessionId: string; readonly sessionStartedAt: number }> {
    const id = this.workbenchChat(chatId)
    return await this.pool.resetChatSession(id)
  }

  /** Add a persistent Bot to a Group; forks into a new independent Bot when already belonging to another Group (D106). */
  @Remote
  async workbenchAddGroupBot(
    groupId: string,
    botId: string,
    roleHint?: string,
  ): Promise<{
    readonly group: GroupRecord
    readonly chatId: string
    readonly forkedBot?: BotProfile
    readonly sessionDisposition: 'taken-over' | 'created-fresh' | 'forked'
    readonly joinedFromChatId?: string
    readonly joinSkipReason?: 'forked-from-group' | 'no-existing-session' | 'owner-bound' | 'non-direct'
  }> {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof botId !== 'string' || botId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and botId must be non-empty strings', {})
    }
    try {
      const res = await this.pool.addGroupBot(groupId, botId, {
        ...(typeof roleHint === 'string' && roleHint.trim() !== '' ? { roleHint } : {}),
      })
      return {
        group: this.pool.projectGroup(res.group),
        chatId: res.chatId,
        ...(res.forkedBot === undefined ? {} : { forkedBot: res.forkedBot }),
        sessionDisposition: res.sessionDisposition,
        ...(res.joinedFromChatId === undefined ? {} : { joinedFromChatId: res.joinedFromChatId }),
        ...(res.joinSkipReason === undefined ? {} : { joinSkipReason: res.joinSkipReason }),
      }
    } catch (error: unknown) {
      if (error instanceof GroupBotDuplicateError) throw new RemoteError('gateway/bad-request', error.message, {})
      throw this.mapStartError(error)
    }
  }

  /** Read one group's shared work items and per-member boards (read-only panel feed, D101-B / D101-C). */
  @Remote
  workbenchGroupDomain(groupId: string): PanelGroupDomainResponse {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    try {
      return this.pool.getGroupDomain(groupId, this.backendStatus?.snapshot())
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'unknown group', {})
    }
  }

  /** Human safety escape hatch: clear one member's board from disk (D101-C). */
  @Remote
  workbenchClearGroupBoard(groupId: string, chatId: string): null {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof chatId !== 'string' || chatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and chatId must be non-empty strings', {})
    }
    try {
      this.pool.clearGroupBoard(groupId, chatId)
      return null
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not clear board', {})
    }
  }

  /** Human safety escape hatch: physically purge a toxic/corrupt task from disk (D101-C). */
  @Remote
  workbenchPurgeGroupTask(groupId: string, taskId: string): null {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof taskId !== 'string' || taskId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and taskId must be non-empty strings', {})
    }
    try {
      this.pool.purgeGroupTask(groupId, taskId)
      return null
    } catch (error: unknown) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not purge task', {})
    }
  }

  /** Read-only home-contained, non-sensitive text file preview for workbench Markdown links (D101-G 1.9.3, owner-only). */
  @Remote
  workbenchReadFile(
    chatId: string,
    path: string,
  ): WorkbenchFilePreviewResult {
    const id = this.workbenchChat(chatId)
    if (typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: file path must be a non-empty string', {})
    }
    const chat = this.pool.listChats().find(c => c.chatId === id)
    if (chat === undefined) {
      throw new RemoteError('acp-resume/unknown-chat', `acp-resume: unknown chat ${id}`, { chatId: id })
    }
    const bot = chat.botId !== undefined ? this.pool.getBot(chat.botId) : undefined
    const fallbackCwds = bot?.defaultCwd !== undefined && bot.defaultCwd !== chat.cwd ? [bot.defaultCwd] : undefined
    try {
      return readWorkbenchFile(chat.cwd, path, {
        ...(fallbackCwds === undefined ? {} : { fallbackCwds }),
        ...(this.panelChat?.homeDir === undefined ? {} : { homeDir: this.panelChat.homeDir }),
      })
    } catch (error: unknown) {
      if (error instanceof WorkbenchFileReadError) {
        throw new RemoteError('acp-resume/file-preview-error', error.message, {
          reason: error.code,
          ...(error.targetPath === undefined ? {} : { path: error.targetPath }),
        })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not read file', {})
    }
  }

  /**
   * Reveal a home-contained, non-sensitive path in Finder/Explorer or open it with the OS default app (1.9.4, owner-only).
   * Enforces the same `realpathSync` + home-directory + sensitive-path boundary as `workbenchReadFile`.
   */
  @Remote
  async workbenchOpenPath(
    path: string,
    action: 'reveal' | 'open',
    chatId?: string,
    signal?: AbortSignal,
  ): Promise<{ readonly ok: true; readonly path: string }> {
    this.requireOwnerPrincipal()
    if (typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('acp-resume/open-path-error', 'acp-resume: file path must be a non-empty string', { reason: 'empty-path' })
    }
    if (action !== 'reveal' && action !== 'open') {
      throw new RemoteError('acp-resume/open-path-error', 'acp-resume: action must be reveal or open', { reason: 'invalid-action', path })
    }
    let workspaceCwd = ''
    let fallbackCwds: readonly string[] | undefined
    if (typeof chatId === 'string' && chatId.trim() !== '') {
      const id = this.workbenchChat(chatId)
      const chat = this.pool.listChats().find(c => c.chatId === id)
      if (chat === undefined) {
        throw new RemoteError('acp-resume/unknown-chat', `acp-resume: unknown chat ${id}`, { chatId: id })
      }
      workspaceCwd = chat.cwd
      const bot = chat.botId !== undefined ? this.pool.getBot(chat.botId) : undefined
      if (bot?.defaultCwd !== undefined && bot.defaultCwd !== chat.cwd) {
        fallbackCwds = [bot.defaultCwd]
      }
    }
    let resolvedPath: string
    try {
      const resolved = resolveWorkbenchPath(workspaceCwd, path, {
        ...(fallbackCwds === undefined ? {} : { fallbackCwds }),
        ...(this.panelChat?.homeDir === undefined ? {} : { homeDir: this.panelChat.homeDir }),
      })
      resolvedPath = resolved.realTarget
    } catch (error: unknown) {
      if (error instanceof WorkbenchFileReadError) {
        throw new RemoteError('acp-resume/open-path-error', error.message, {
          reason: error.code,
          ...(error.targetPath === undefined ? {} : { path: error.targetPath }),
        })
      }
      throw new RemoteError('acp-resume/open-path-error', error instanceof Error ? error.message : 'could not resolve path', { reason: 'failed', path })
    }
    try {
      await openOrRevealHostPath(resolvedPath, action, {
        signal,
        ...(this.panelChat?.pathShell === undefined ? {} : { shell: this.panelChat.pathShell }),
      })
      return { ok: true, path: resolvedPath }
    } catch (error: unknown) {
      throw new RemoteError(
        'acp-resume/open-path-error',
        error instanceof Error ? error.message : 'could not open path',
        { reason: 'failed', path: resolvedPath },
      )
    }
  }

  /** Save a pasted/dropped/picked image under `groups/<groupId>/images/<uuid>.<ext>` (1.9.4, owner-only). */
  @Remote
  workbenchUploadGroupImage(
    groupId: string,
    name: string,
    mimeType: string,
    base64: string,
    width?: number,
    height?: number,
  ): GroupPostImage {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    try {
      return this.pool.saveGroupImage(groupId, {
        name: typeof name === 'string' ? name : 'image',
        mimeType: typeof mimeType === 'string' ? mimeType : '',
        base64: typeof base64 === 'string' ? base64 : '',
        ...(typeof width === 'number' && Number.isFinite(width) && width > 0 ? { width } : {}),
        ...(typeof height === 'number' && Number.isFinite(height) && height > 0 ? { height } : {}),
      })
    } catch (error: unknown) {
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not save group image', {})
    }
  }

  /** Read a saved group image as a `data:` URL for thumbnail/lightbox rendering (1.9.4, owner-only). */
  @Remote
  workbenchReadGroupImage(
    groupId: string,
    path: string,
  ): { readonly mimeType: string; readonly dataUrl: string } {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and path must be non-empty strings', {})
    }
    try {
      const { mimeType, data } = this.pool.readGroupImage(groupId, path)
      return { mimeType, dataUrl: `data:${mimeType};base64,${data}` }
    } catch (error: unknown) {
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not read group image', {})
    }
  }

  /** Save a pasted/dropped/picked image for a standalone/ungrouped direct chat (`chats/<chatId>/images/`, D123 B1, owner-only). */
  @Remote
  workbenchUploadChatImage(
    chatId: string,
    name: string,
    mimeType: string,
    base64: string,
    width?: number,
    height?: number,
  ): GroupPostImage {
    const id = this.workbenchChat(chatId)
    try {
      return this.pool.saveChatImage(id, {
        name: typeof name === 'string' ? name : 'image',
        mimeType: typeof mimeType === 'string' ? mimeType : '',
        base64: typeof base64 === 'string' ? base64 : '',
        ...(typeof width === 'number' && Number.isFinite(width) && width > 0 ? { width } : {}),
        ...(typeof height === 'number' && Number.isFinite(height) && height > 0 ? { height } : {}),
      })
    } catch (error: unknown) {
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not save chat image', {})
    }
  }

  /** Save a pasted/dropped/picked non-image file under `groups/<groupId>/files/` (D123 Decision #3, owner-only). */
  @Remote
  workbenchUploadGroupFile(
    groupId: string,
    name: string,
    mimeType: string,
    base64: string,
  ): GroupPostFile {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    try {
      return this.pool.saveGroupFile(groupId, {
        name: typeof name === 'string' ? name : 'attachment',
        mimeType: typeof mimeType === 'string' ? mimeType : '',
        base64: typeof base64 === 'string' ? base64 : '',
      })
    } catch (error: unknown) {
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not save group file', {})
    }
  }

  /** Save a pasted/dropped/picked non-image file for a standalone direct chat (`chats/<chatId>/files/`, D123 Decision #3, owner-only). */
  @Remote
  workbenchUploadChatFile(
    chatId: string,
    name: string,
    mimeType: string,
    base64: string,
  ): GroupPostFile {
    const id = this.workbenchChat(chatId)
    try {
      return this.pool.saveChatFile(id, {
        name: typeof name === 'string' ? name : 'attachment',
        mimeType: typeof mimeType === 'string' ? mimeType : '',
        base64: typeof base64 === 'string' ? base64 : '',
      })
    } catch (error: unknown) {
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not save chat file', {})
    }
  }

  /** Read a saved standalone direct-chat image as a `data:` URL (D123 B1, owner-only). */
  @Remote
  workbenchReadChatImage(
    chatId: string,
    path: string,
  ): { readonly mimeType: string; readonly dataUrl: string } {
    const id = this.workbenchChat(chatId)
    if (typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: path must be a non-empty string', {})
    }
    try {
      const { mimeType, data } = this.pool.readChatImage(id, path)
      return { mimeType, dataUrl: `data:${mimeType};base64,${data}` }
    } catch (error: unknown) {
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not read chat image', {})
    }
  }

  /** Read a saved group non-image file attachment for preview & on-demand download (D153 / D155, owner-only). */
  @Remote
  workbenchReadGroupFile(
    groupId: string,
    path: string,
    forDownload?: boolean,
  ): import('./bot-group-store.js').GroupFileReadResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '' || typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId and path must be non-empty strings', {})
    }
    try {
      return this.pool.readGroupFile(groupId, path, { includeBase64: forDownload === true })
    } catch (error: unknown) {
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not read group file', {})
    }
  }

  /** Read a saved standalone direct-chat non-image file attachment for preview & on-demand download (D153 / D155, owner-only). */
  @Remote
  workbenchReadChatFile(
    chatId: string,
    path: string,
    forDownload?: boolean,
  ): import('./bot-group-store.js').GroupFileReadResult {
    const id = this.workbenchChat(chatId)
    if (typeof path !== 'string' || path.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: path must be a non-empty string', {})
    }
    try {
      return this.pool.readChatFile(id, path, { includeBase64: forDownload === true })
    } catch (error: unknown) {
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not read chat file', {})
    }
  }

  /** Retry ONE failed Bot reply in a Group Room without re-parsing `@` or adding a duplicate user post (D100 Round-2 P0 #1). */
  @Remote
  workbenchRetryGroupReply(groupId: string, chatId: string, replySeq: number): PanelGroupRetryResult {
    this.requireOwnerPrincipal()
    if (typeof groupId !== 'string' || groupId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: groupId must be a non-empty string', {})
    }
    if (typeof chatId !== 'string' || chatId.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: chatId must be a non-empty string', {})
    }
    if (typeof replySeq !== 'number' || !Number.isSafeInteger(replySeq) || replySeq < 1) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: replySeq must be a positive integer', {})
    }
    try {
      const result = this.pool.retryGroupReply(groupId, chatId, replySeq)
      return { retriedChatId: result.retriedChatId, inReplyToSeq: result.inReplyToSeq }
    } catch (error: unknown) {
      if (this.pool.chatInfo(chatId)?.inFlight !== undefined
        || (error instanceof Error && error.message.includes('already has a prompt in flight'))) {
        throw new RemoteError('acp-resume/chat-busy', 'chat already has a turn in flight', { chatId })
      }
      throw this.mapStartError(error)
    }
  }

  private async runDirectSend(
    id: string,
    message: string,
    permissionResolver: PermissionRequestResolver | undefined,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
  ): Promise<PanelSendResult> {
    try {
      this.pool.assertSendable(id)
    } catch (error: unknown) {
      if (this.pool.chatInfo(id)?.inFlight !== undefined
        || (error instanceof Error && error.message.includes('already has a prompt in flight'))) {
        throw new RemoteError('acp-resume/chat-busy', 'chat already has a turn in flight', { chatId: id })
      }
      if (error instanceof Error && error.message.includes('changing session settings')) {
        throw new RemoteError('gateway/bad-request', 'chat cannot accept a new message right now', {})
      }
      throw this.mapStartError(error)
    }
    let preparedImages: readonly GroupPostImage[] = []
    let imageBlocks: ReturnType<AcpSessionPool['prepareDirectImageSend']>['blocks'] = []
    if (images !== undefined && images.length > 0) {
      try {
        const prepared = this.pool.prepareDirectImageSend(id, images)
        preparedImages = prepared.images
        imageBlocks = prepared.blocks
      } catch (error: unknown) {
        if (error instanceof GroupImageUnsupportedBackendError) {
          throw new RemoteError('acp-resume/group-image-error', error.message, { reason: 'unsupported-backend' })
        }
        if (error instanceof GroupImageError) {
          throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
        }
        throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not attach images', {})
      }
    }
    let preparedFiles: readonly GroupPostFile[] = []
    let fileBlocks: ReturnType<AcpSessionPool['prepareDirectFileSend']>['blocks'] = []
    if (files !== undefined && files.length > 0) {
      try {
        const prepared = this.pool.prepareDirectFileSend(id, files)
        preparedFiles = prepared.files
        fileBlocks = prepared.blocks
      } catch (error: unknown) {
        if (error instanceof GroupFileUnsupportedBackendError) {
          throw new RemoteError('acp-resume/group-file-error', error.message, { reason: 'unsupported-backend' })
        }
        if (error instanceof GroupFileError) {
          throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
        }
        throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not attach files', {})
      }
    }
    const isCold = this.pool.chatInfo(id)?.active !== true
    const controller = new AbortController()
    this.directControllers.add(controller)
    // D135 D: Persist standalone user-post immediately on send (diagnostic mirror, never throws)
    // so ChatDetail shows the user bubble right away even while cold-reconnecting or mid-turn.
    const userPostSeq = this.pool.recordDirectUserPost?.(
      id,
      message,
      preparedImages.length > 0 ? preparedImages : undefined,
      preparedFiles.length > 0 ? preparedFiles : undefined,
    )
    let resolveStarted!: () => void
    let rejectStarted!: (error: unknown) => void
    let startedSettled = false
    const started = new Promise<void>((resolve, reject) => {
      resolveStarted = () => {
        if (startedSettled) return
        startedSettled = true
        resolve()
      }
      rejectStarted = (error: unknown) => {
        if (startedSettled) return
        startedSettled = true
        reject(error)
      }
    })
    const pending = this.pool.send(id, message, controller.signal, {
      permissionResolver,
      onTurnStarted: () => { resolveStarted() },
      ...(userPostSeq === undefined ? {} : { userPostSeq }),
      ...(imageBlocks.length > 0 ? { imageBlocks } : {}),
      ...(preparedImages.length > 0 ? { images: preparedImages } : {}),
      ...(fileBlocks.length > 0 ? { fileBlocks } : {}),
      ...(preparedFiles.length > 0 ? { files: preparedFiles } : {}),
    })
    void pending
      .then(() => { resolveStarted() }, (error: unknown) => { rejectStarted(error) })
      .finally(() => {
        this.directControllers.delete(controller)
      })
    if (isCold) {
      try {
        await started
      } catch (error: unknown) {
        if (error instanceof GroupImageUnsupportedBackendError) {
          throw new RemoteError('acp-resume/group-image-error', error.message, { reason: 'unsupported-backend' })
        }
        if (error instanceof GroupImageError) {
          throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
        }
        if (error instanceof GroupFileUnsupportedBackendError) {
          throw new RemoteError('acp-resume/group-file-error', error.message, { reason: 'unsupported-backend' })
        }
        if (error instanceof GroupFileError) {
          throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
        }
        throw this.mapStartError(error)
      }
    } else {
      void started.catch(() => undefined)
    }
    return { direct: true }
  }

  private async runGroupMemberSend(
    groupId: string,
    id: string,
    message: string,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
  ): Promise<PanelSendResult> {
    try {
      this.pool.assertSendable(id)
    } catch (error: unknown) {
      if (this.pool.chatInfo(id)?.inFlight !== undefined
        || (error instanceof Error && error.message.includes('already has a prompt in flight'))) {
        throw new RemoteError('acp-resume/chat-busy', 'chat already has a turn in flight', { chatId: id })
      }
      if (error instanceof Error && error.message.includes('changing session settings')) {
        throw new RemoteError('gateway/bad-request', 'chat cannot accept a new message right now', {})
      }
      throw this.mapStartError(error)
    }
    const isCold = this.pool.chatInfo(id)?.active !== true
    const controller = new AbortController()
    this.directControllers.add(controller)
    let resolveStarted!: () => void
    let rejectStarted!: (error: unknown) => void
    let startedSettled = false
    const started = new Promise<void>((resolve, reject) => {
      resolveStarted = () => {
        if (startedSettled) return
        startedSettled = true
        resolve()
      }
      rejectStarted = (error: unknown) => {
        if (startedSettled) return
        startedSettled = true
        reject(error)
      }
    })
    try {
      const { wake } = this.pool.postToGroupMember(groupId, id, message, {
        signal: controller.signal,
        direct: true,
        onTurnStarted: () => { resolveStarted() },
        onWakeError: (error: unknown) => { rejectStarted(error) },
        ...(images === undefined ? {} : { images }),
        ...(files === undefined ? {} : { files }),
      })
      void wake
        .then(() => { resolveStarted() }, (error: unknown) => { rejectStarted(error) })
        .finally(() => {
          this.directControllers.delete(controller)
        })
      if (isCold) {
        await started
      } else {
        void started.catch(() => undefined)
      }
      return { direct: true }
    } catch (error: unknown) {
      this.directControllers.delete(controller)
      if (error instanceof GroupImageUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof GroupImageError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: error.reason })
      }
      if (error instanceof GroupFileUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof GroupFileError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: error.code })
      }
      if (error instanceof Error && error.message.includes('exceeds maximum length')) {
        throw new RemoteError('acp-resume/post-too-long', 'group post exceeds maximum length', {})
      }
      throw this.mapStartError(error)
    }
  }

  /**
   * Validate and run one mid-turn steer, mapping failures to stable Remote codes. `workbench` (D173): a group member gets
   * the post first and a bounded steer after it (outcome on the post); a standalone chat gets one bounded steer that
   * queues the message itself when the backend does not answer in time.
   */
  private async runSteer(
    id: string,
    message: string,
    images?: readonly GroupPostImage[],
    files?: readonly GroupPostFile[],
    mode: 'plain' | 'workbench' = 'plain',
  ): Promise<{ readonly queued: boolean; readonly messageId?: string; readonly deferredQueue?: true; readonly queuedItem?: QueuedSendSummary }> {
    const hasAttachments = (images !== undefined && images.length > 0) || (files !== undefined && files.length > 0)
    if (typeof message !== 'string' || (message.trim() === '' && !hasAttachments)) {
      throw new RemoteError('gateway/bad-request', 'acp-resume: message must be a non-empty string', {})
    }
    if (this.pool.chatInfo(id)?.inFlight === undefined) {
      throw new RemoteError('acp-resume/no-in-flight', 'chat has no turn in flight', { chatId: id })
    }
    const attachments = {
      ...(images !== undefined && images.length > 0 ? { images } : {}),
      ...(files !== undefined && files.length > 0 ? { files } : {}),
    }
    try {
      if (mode === 'workbench') {
        const group = this.pool.groupOfChat?.(id)
        if (group !== undefined && this.pool.steerFocusDirect !== undefined) {
          this.pool.steerFocusDirect(group.id, id, message, attachments)
          return { queued: true }
        }
        if (group === undefined && this.pool.steerDirectBounded !== undefined) {
          const outcome = await this.pool.steerDirectBounded(id, message, attachments)
          if (outcome.kind === 'queued') return { queued: true, deferredQueue: true as const, queuedItem: outcome.item }
          return { queued: outcome.result.queued, ...(outcome.result.messageId === undefined ? {} : { messageId: outcome.result.messageId }) }
        }
      }
      const result = hasAttachments
        ? await this.pool.steer(id, message, attachments)
        : await this.pool.steer(id, message)
      return { queued: result.queued, ...(result.messageId === undefined ? {} : { messageId: result.messageId }) }
    } catch (error: unknown) {
      if (error instanceof QueuedSendLimitError) {
        throw new RemoteError('acp-resume/queue-limit', error.message, {
          chatId: error.chatId,
          max: error.max,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
        })
      }
      if (error instanceof GroupImageSteerUnsupportedError) {
        throw new RemoteError('acp-resume/image-steer-unsupported', error.message, {
          chatId: error.chatId,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
          ...(error.backendDisplay === undefined ? {} : { backend: error.backendDisplay }),
        })
      }
      if (error instanceof GroupFileSteerUnsupportedError) {
        throw new RemoteError('acp-resume/file-steer-unsupported', error.message, {
          chatId: error.chatId,
          ...(error.memberName === undefined ? {} : { name: error.memberName }),
          ...(error.backendDisplay === undefined ? {} : { backend: error.backendDisplay }),
        })
      }
      if (error instanceof GroupImageUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-image-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof GroupFileUnsupportedBackendError) {
        throw new RemoteError('acp-resume/group-file-error', error.message, { reason: 'unsupported-backend' })
      }
      if (error instanceof AcpSteerUnsupportedError) {
        throw new RemoteError('acp-resume/steer-unsupported', 'backend does not support mid-turn steering', { chatId: id })
      }
      if (error instanceof Error && error.message.includes('has no turn in flight')) {
        throw new RemoteError('acp-resume/no-in-flight', 'chat has no turn in flight', { chatId: id })
      }
      throw new RemoteError('gateway/bad-request', 'could not steer running turn', {})
    }
  }

  private mapStartError(error: unknown): RemoteError {
    return mapStartError(error)
  }

  private async settingResult(operation: Promise<void>): Promise<null> {
    try { await operation; return null } catch (error) {
      throw new RemoteError('gateway/bad-request', error instanceof Error ? error.message : 'could not change the session setting', {})
    }
  }

  private requireSessionId(sessionId: unknown): string {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new RemoteError('gateway/bad-request', 'current DSH sessionId is required; upgrade the ACP Resume plugin and reopen the panel', {})
    }
    return sessionId
  }

  /**
   * Require a Gateway-authenticated local owner peer (`this.ctx.invocation.peer.principal.kind === 'owner'`, D96).
   * Fails closed for non-owner principals and for calls lacking a Gateway invocation.
   */
  private requireOwnerPrincipal(): void {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('acp-resume/workbench-forbidden', 'acp-resume: workbench action requires an authenticated owner peer', {
        reason: 'owner-required',
      })
    }
  }

  /** Reject any Gateway-authenticated non-owner peer (e.g. `share-viewer`) before starting a companion chat (D99). */
  private assertNotNonOwnerPeer(): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('acp-resume/workbench-forbidden', 'acp-resume: companion chat start requires an authenticated owner peer', {
        reason: 'owner-required',
      })
    }
  }

  /**
   * Authorize a write or settings read in the workbench direct-chat scope (D96 / D178):
   * requires a Gateway-certified owner peer AND either:
   * - a durable standalone workbench chat (`!ownerSessionId && direct`), OR
   * - an explicitly promoted persistent Bot chat (`botId` set, even when `ownerSessionId` is kept per D178).
   * Un-promoted session-owned chats and legacy unowned non-direct chats remain rejected fail-closed.
   */
  private workbenchChat(chatId: unknown): string {
    this.requireOwnerPrincipal()
    const id = this.knownChat(chatId)
    const isStandaloneWorkbench = this.pool.chatOwner(id) === undefined && this.pool.isDirect(id)
    const isPromotedBot = !isStandaloneWorkbench
      && typeof (this.pool as { chatBotId?: (chatId: string) => string | undefined }).chatBotId === 'function'
      && this.pool.chatBotId(id) !== undefined
    if (!isStandaloneWorkbench && !isPromotedBot) {
      throw new RemoteError('acp-resume/workbench-forbidden', `acp-resume: chat ${id} is not a standalone workbench chat`, {
        chatId: id,
        reason: 'not-workbench-chat',
      })
    }
    return id
  }

  private ownedChat(chatId: unknown, sessionId: unknown): string {
    const id = this.knownChat(chatId)
    const owner = this.requireSessionId(sessionId)
    if (this.pool.chatOwner(id) !== owner) throw new RemoteError('gateway/bad-request', `chat ${id} belongs to another DSH session`, {})
    const botId = typeof (this.pool as { chatBotId?: (chatId: string) => string | undefined }).chatBotId === 'function'
      ? this.pool.chatBotId(id)
      : undefined
    if (botId !== undefined) {
      throw new RemoteError('acp-resume/promoted-to-bot', `chat ${id} 已是 Bot，请在「Bot 群组」工作台操作`, {
        chatId: id,
        botId,
      })
    }
    return id
  }

  private knownChat(chatId: unknown): string {
    if (typeof chatId !== 'string' || chatId === '') {
      throw new RemoteError('gateway/bad-request', 'acp-resume: chatId must be a non-empty string', {})
    }
    if (!this.pool.knows(chatId)) {
      throw new RemoteError('acp-resume/unknown-chat', `acp-resume: unknown chat ${chatId}`, { chatId })
    }
    return chatId
  }
}

/**
 * Map a host chat/Bot start or send error into a structured `RemoteError` with `reason` classification
 * and a sanitized `detail` (single source of truth via `classifyStartErrorDetails`, D139 / D142).
 */
export function mapStartError(error: unknown): RemoteError {
  if (error instanceof RemoteError) return error
  const cause = error instanceof Error ? error.cause : undefined
  const connErr = error instanceof AcpConnectionError
    ? error
    : (cause instanceof AcpConnectionError ? cause : undefined)
  const details = classifyStartErrorDetails(error, connErr?.stage)
  switch (details.reason) {
    case 'unknown-backend':
      return new RemoteError('acp-resume/unknown-backend', 'requested backend is not configured', details)
    case 'login-required':
      return new RemoteError('acp-resume/login-required', 'backend requires login before opening a chat', details)
    case 'backend-unavailable':
      return new RemoteError('acp-resume/backend-unavailable', 'backend executable is unavailable', details)
    case 'chat-busy':
      return new RemoteError('acp-resume/chat-busy', 'role is already starting a chat', details)
    case 'cloud-session-failed':
      return new RemoteError('acp-resume/start-failed', 'could not open cloud/edge session', details)
    case 'cloud-timeout':
      return new RemoteError('acp-resume/start-failed', 'cloud/edge handshake timed out', details)
    case 'cloud-handshake-failed':
      return new RemoteError('acp-resume/start-failed', 'cloud/edge handshake failed', details)
    case 'version-min-not-met':
      return new RemoteError('acp-resume/start-failed', 'backend version does not meet variant requirement', details)
    case 'service-version-mismatch':
      return new RemoteError('acp-resume/start-failed', 'backend background service version differs from CLI', details)
    case 'spawn-exit':
      return new RemoteError('acp-resume/start-failed', `backend exited with code ${details.exitCode ?? 1}`, details)
    case 'handshake-failed':
      return new RemoteError('acp-resume/start-failed', 'backend handshake failed', details)
    case 'session-open-failed':
      return new RemoteError('acp-resume/start-failed', 'backend rejected session/new', details)
    case 'invalid-config':
      return new RemoteError('acp-resume/start-failed', 'invalid backend or workspace configuration', details)
    default:
      return new RemoteError('acp-resume/start-failed', 'could not start direct ACP chat', details)
  }
}
