/**
 * Full-width ACP workbench & cross-session monitor hosted in DSH's `main` slot
 * (D65-A / D81 / D96), paired with a left-sidebar entry in `sidebar.panellist`.
 *
 * Isolation contract (D44 / D65-A / D96):
 * - Standalone workbench direct chats (`direct: true` with NO DSH `ownerSessionId`)
 *   are created and operated exclusively through the Gateway owner-authenticated
 *   `acpResume/workbench*` endpoints. They pin at the top in the 「直聊」 group and
 *   open in {@link ChatDetailBody} with full composer, streaming, steer, settings,
 *   and release/delete controls.
 * - Every session-owned chat (dispatched OR right-sidebar direct with an
 *   `ownerSessionId`) and every legacy unowned non-direct chat remains strictly
 *   read-only in `main` (zero write controls, 「回所属对话 ↗」 jump for owned chats).
 *   `main` never forges a `sessionId` or lifts `chat.ownerSessionId` for authorization.
 * - Live streams abort immediately on leaving `main` (D46); list dots stay static
 *   (D55/D56).
 * @module dsh-acp-resume/client/MainMonitor
 */

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { BotAvatar } from './bot-avatar.tsx'
import { ChatDetailBody, cwdName } from './ChatDetail.tsx'
import { ChatStateDot, chatDotState, shortChatId } from './ChatsPanel.tsx'
import {
  buildDirectChatMenuEntries,
  parseDirectChatMenuChoice,
  WorkbenchDirectChatButton,
  WORKBENCH_CWD_STORAGE_KEY,
} from './DirectChatLauncher.tsx'
import {
  MONITOR_SELECTION_STORAGE_KEY,
  WORKBENCH_SELECTION_STORAGE_KEY,
  readSavedMainSelection,
  saveMainSelection,
  type PersistedMainSelection,
} from './draft-storage.ts'
import { GroupMemberMenu, type GroupMemberMenuItem } from './group-member-menu.tsx'
import { GroupRoomView } from './GroupRoomView.tsx'
import { RunningBotAnchor, type CompletedBotAnchorItem, type RunningBotAnchorItem } from './RunningBotAnchor.tsx'
import {
  LEFT_PANE_MIN,
  LEFT_PANE_MAX,
  LEFT_PANE_STORAGE_KEY,
  PaneResizeHandle,
  RIGHT_PANE_DEFAULT_COMPACT_WIDTH,
  RIGHT_PANE_MAX,
  RIGHT_PANE_MIN,
  RIGHT_PANE_STORAGE_KEY,
  clampPaneWidth,
  maxLeftPaneWidthForViewport,
  maxRightPaneWidthForViewport,
  readStoredPaneWidth,
  resolveWorkbenchPanes,
  writeStoredPaneWidth,
} from './workbench-panes.tsx'
import {
  DIRECT_BOT_SEEN_TURN_STORAGE_KEY,
  GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY,
  GROUP_SEEN_SEQ_STORAGE_KEY,
  GROUP_UNREAD_MEMBERS_STORAGE_KEY,
  parseDirectBotSeenTurns,
  parseGroupMemberSeenSeqs,
  parseGroupSeenSeqs,
  parseGroupUnreadMemberCounts,
  readDirectBotSeenTurns,
  readGroupMemberSeenSeqs,
  readGroupSeenSeqs,
  readGroupUnreadMemberCounts,
  subscribeDirectBotSeenTurns,
  subscribeGroupMemberSeenSeqs,
  writeDirectBotSeenTurns,
  writeGroupMemberSeenSeqs,
  writeGroupMemberSeenSeqsBatch,
  writeGroupSeenSeq,
  writeGroupUnreadMemberCount,
  type GroupMemberSeenSeqs,
} from './group-seen-storage.ts'
import {
  WorkbenchFilePreviewModal,
  type OpenWorkspacePathFn,
  type WorkbenchAttachmentPreviewTarget,
  type WorkbenchFilePreviewData,
  type WorkbenchFilePreviewRequest,
  type WorkbenchReadAttachmentResult,
} from './markdown-links.tsx'
import {
  BotSettingsModal,
  CreateBotModal,
  CreateGroupModal,
  GroupSettingsModal,
  PromoteChatModal,
  type ConvertibleQuickDirect,
  type EligibleGroupCandidate,
} from './WorkbenchModals.tsx'
import { openPluginBundleSettings } from './ProfileSettings.tsx'
import { PanelFeatureGate } from './PanelFeatureGate.tsx'
import type { LiveView } from './live-source.ts'
import { PANEL_LOCALE, type PanelTranslate } from './locales.ts'
import {
  Button,
  DISCLOSURE_TITLE_CLASS,
  DisclosureRow,
  FONT_SIZE_BODY,
  FONT_SIZE_HEADING,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconArchiveOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  META_DOT_COMPACT_STYLE,
  MarkdownCompactStyle,
  Menu,
  MenuItemButton,
  MetaDot,
  Modal,
  SECONDARY_INLINE_TEXT_STYLE,
  SECONDARY_ROW_TEXT_STYLE,
  SectionHeading,
  Tag,
  WORKBENCH_MODAL_CONTENT_CLASS,
  WORKBENCH_MODAL_DIALOG_CLASS,
  shortOwner,
  type MenuEntry,
} from './panel-chrome.tsx'
import { formatHybridTime, formatTurnTimeTitle } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import type {
  BackendSelectableOptions,
  BackendStatusSourceFace,
  BackendStatusView,
  ChatSettingsActions,
  ChatsSnapshot,
  DetailSource,
  FeatureStore,
  GroupRoomSourceFace,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoffPolicy,
  PanelGroupRecord,
  PanelMemoryExcerptMeta,
  SelectorHook,
  StartChatResult,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from './face.ts'

/** Key shared by `sidebar.panellist` (`id`) and `main` (`key`) per rc.5 `ui-sidebar` / `ui-layout`. */
export const MONITOR_PANEL_ID = 'acp-monitor'
/** Sits cleanly after Plugins (0) and Schedules (10) in the left sidebar panel list. */
export const MONITOR_PANEL_ORDER = 20
/** Stream viewer scope key for ownerless standalone workbench chats (read-only `watch` endpoint only; never an auth token). */
export const WORKBENCH_WATCH_SCOPE = 'acp-workbench'

/** True only for isolated standalone workbench direct chats (`direct: true` and NO DSH owner, D96). */
export function isWorkbenchChat(chat: PanelChat | undefined): boolean {
  return chat !== undefined && chat.direct === true && (chat.ownerSessionId === undefined || chat.ownerSessionId.trim() === '')
}

/** True for an empty released standalone quick-direct shell that should fold into "Other" (D101-B §5.2 / D101-F). */
export function isZombieQuickDirect(chat: PanelChat): boolean {
  return isWorkbenchChat(chat)
    && chat.botId === undefined
    && chat.groupId === undefined
    && chat.inFlight === undefined
    && !chat.active
    && (chat.turnCount ?? 0) === 0
    && (chat.label === undefined || chat.label.trim() === '')
}

/** Persistent per-group manual expand/collapse state in the D101-F left rail. */
export const GROUP_RAIL_OPEN_STORAGE_KEY = 'dsh-acp-resume:group-rail-open'

/** Follow callback taking explicit `ownerSessionId` (or {@link WORKBENCH_WATCH_SCOPE}) so `LiveSource` shares the stream and aborts on leave (D46/D65/D96). */
export type MonitorFollowTurn = (
  chatId: string,
  ownerSessionId: string | undefined,
  startedAt: number,
  listener: (view: LiveView) => void,
) => () => void

/** Owner-authenticated Host workbench actions for isolated standalone direct chats, Bots, and Groups (D96/D98/D100). */
export interface MainMonitorWorkbenchActions {
  readonly start: (options?: { readonly backend?: string; readonly cwd?: string }) => Promise<StartChatResult>
  readonly send: (
    chatId: string,
    message: string,
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
  ) => Promise<{ readonly direct: true }>
  readonly steer: (
    chatId: string,
    message: string,
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
  ) => Promise<{
    readonly queued: boolean
    readonly messageId?: string
    readonly deferredQueue?: true
    readonly queuedItem?: import('./face.ts').PanelQueuedSend
  }>
  /** Cancel one pending deferred queued message for a workbench/group chat (D168). */
  readonly cancelQueued?: (chatId: string, queueId: string) => Promise<{
    readonly cancelled: boolean
    readonly item?: import('./face.ts').PanelQueuedSend
  }>
  /** Acknowledge a circuit-breaker queue drop notice after restoring draft (D168). */
  readonly ackQueuedDrop?: (chatId: string, dropId: string) => Promise<void>
  /** Stop ONLY one in-flight standalone workbench / group member chat without disturbing sibling bots (D100 Round-3). */
  readonly stopChat?: (chatId: string) => Promise<{ readonly stopped: boolean }>
  /** Close live process and clear `remoteSessionId` so the next prompt starts a fresh remote session (D117 Phase 3a). */
  readonly resetChatSession?: (chatId: string) => Promise<{ readonly chatId: string; readonly remoteSessionId: string; readonly sessionStartedAt: number }>
  readonly close: (chatId: string) => Promise<void>
  readonly purge: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  readonly settings: ChatSettingsActions
  /** D100 Bot & Group actions (optional for backward compatibility with D96-only fixtures). */
  readonly createBot?: (input: { readonly name: string; readonly purpose?: string; readonly avatar?: string; readonly backend?: string; readonly variant?: string; readonly model?: string; readonly effort?: string; readonly defaultCwd?: string; readonly startChat?: boolean }) => Promise<{ readonly bot: PanelBotProfile; readonly chat?: StartChatResult }>
  readonly updateBot?: (botId: string, patch: { readonly name?: string; readonly purpose?: string; readonly avatar?: string | null; readonly backend?: string | null; readonly variant?: string | null; readonly model?: string | null; readonly effort?: string | null; readonly defaultCwd?: string | null; readonly memory?: string }) => Promise<PanelBotProfile>
  readonly readBackendOptions?: (
    backend?: string,
    model?: string,
    options?: { readonly probe?: boolean; readonly cwd?: string },
  ) => Promise<BackendSelectableOptions>
  readonly readBotMemory?: (botId: string) => Promise<string>
  readonly appendBotMemory?: (botId: string, note: string, meta?: PanelMemoryExcerptMeta) => Promise<{ readonly content: string; readonly truncated: boolean; readonly droppedExcerpts?: number }>
  readonly startBotChat?: (botId: string, options?: { readonly cwd?: string }) => Promise<StartChatResult>
  readonly deleteBot?: (botId: string) => Promise<void>
  /** Promote an existing 1.x / quick-direct chat IN PLACE to a persistent Bot (D178 / D164 revision). */
  readonly promoteChat?: (chatId: string, input: import('./face.ts').PanelPromoteChatInput) => Promise<import('./face.ts').PanelPromoteChatResult>
  readonly createGroup?: (input: { readonly name: string; readonly defaultCwd?: string; readonly hostChatId?: string; readonly members?: readonly { readonly chatId: string; readonly roleHint?: string }[] }) => Promise<PanelGroupRecord>
  readonly updateGroup?: (groupId: string, patch: { readonly name?: string; readonly defaultCwd?: string | null; readonly hostChatId?: string; readonly handoffDefaultMode?: import('./face.ts').PanelGroupHandoffDefaultMode; readonly maxAutoHops?: number; readonly handoffPolicies?: readonly PanelGroupHandoffPolicy[]; readonly groupRules?: string | null }) => Promise<PanelGroupRecord>
  readonly pinGroupRule?: (groupId: string, text: string) => Promise<PanelGroupRecord>
  readonly addGroupMember?: (groupId: string, chatId: string, roleHint?: string) => Promise<PanelGroupRecord>
  /** Multi-group Bot enrollment — forks into a new independent Bot when already in another group (D106). */
  readonly addGroupBot?: (groupId: string, botId: string, roleHint?: string) => Promise<{ readonly group: PanelGroupRecord; readonly chatId: string; readonly forkedBot?: PanelBotProfile }>
  readonly removeGroupMember?: (groupId: string, chatId: string) => Promise<PanelGroupRecord>
  readonly deleteGroup?: (groupId: string) => Promise<void>
  readonly postGroupMessage?: (
    groupId: string,
    text: string,
    expectedRevision?: number,
    explicitMentions?: readonly string[],
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
    replyToAskId?: string,
  ) => Promise<{
    readonly post?: { readonly seq: number }
    readonly wokenChatIds: readonly string[]
    readonly steeredChatIds?: readonly string[]
    readonly queuedChatIds?: readonly string[]
    readonly queued?: readonly import('./face.ts').PanelQueuedSend[]
    readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[]
  }>
  /** Save a pasted/dropped/picked image under `groups/<groupId>/images/<uuid>.<ext>` (1.9.4). */
  readonly uploadGroupImage?: (
    groupId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string; readonly width?: number; readonly height?: number },
  ) => Promise<import('./face.ts').PanelGroupPostImage>
  /** Save a picked/dropped non-image file under `groups/<groupId>/files/` (D123 Decision #3). */
  readonly uploadGroupFile?: (
    groupId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string },
  ) => Promise<import('./face.ts').PanelGroupPostFile>
  /** Read a saved group image as a `data:` URL for thumbnail/lightbox rendering (1.9.4). */
  readonly readGroupImage?: (groupId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  /** Save a pasted/dropped/picked image for a standalone/ungrouped direct chat (`chats/<chatId>/images/`, D123 B1). */
  readonly uploadChatImage?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string; readonly width?: number; readonly height?: number },
  ) => Promise<import('./face.ts').PanelGroupPostImage>
  /** Save a picked/dropped non-image file for a standalone/ungrouped direct chat (`chats/<chatId>/files/`, D123 Decision #3). */
  readonly uploadChatFile?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string },
  ) => Promise<import('./face.ts').PanelGroupPostFile>
  /** Read a saved standalone direct-chat image as a `data:` URL (D123 B1). */
  readonly readChatImage?: (chatId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  /** Read a saved group non-image attachment for preview/on-demand download (D153 / D155). */
  readonly readGroupFile?: (groupId: string, path: string, forDownload?: boolean) => Promise<WorkbenchReadAttachmentResult>
  /** Read a saved standalone direct-chat non-image attachment for preview/on-demand download (D153 / D155). */
  readonly readChatFile?: (chatId: string, path: string, forDownload?: boolean) => Promise<WorkbenchReadAttachmentResult>
  /** Retry ONE failed Bot reply in a Group Room without re-parsing `@` or duplicating the user post (D100 Round-2 P0 #1). */
  readonly retryGroupReply?: (groupId: string, chatId: string, replySeq: number) => Promise<{ readonly retriedChatId: string; readonly inReplyToSeq: number }>
  /** Human-approved peer or shared-task handoff inside a Group Room (D104 / D116). */
  readonly approveGroupHandoff?: (groupId: string, input: {
    readonly targetChatId: string
    readonly sourceReplySeq?: number
    readonly taskId?: string
    readonly handoffId?: string
    readonly manualOverride?: boolean
    readonly assistOnly?: boolean
  }) => Promise<{ readonly alreadyApproved: boolean; readonly noOp?: boolean }>
  /** Persist an `ignored` decision for a pending handoff (D116 #18). */
  readonly ignoreGroupHandoff?: (groupId: string, handoffId: string) => Promise<void>
  /** Dismiss Tier-2 alert notices in "需要你知道" and clear acknowledged error dots (D204). */
  readonly dismissGroupAttention?: (groupId: string, noticeIds?: readonly string[]) => Promise<void>
  readonly replyGroupUserAsk?: (
    groupId: string,
    askId: string,
    text: string,
    chosenOption?: string,
    viaFocus?: boolean,
  ) => Promise<void>
  readonly dismissGroupUserAsk?: (groupId: string, askId: string) => Promise<void>
  readonly wakeGroupTaskMember?: (groupId: string, taskId: string, targetChatId: string) => Promise<void>
  readonly readGroupQuota?: (groupId: string, refresh?: boolean) => Promise<import('./face.ts').PanelGroupQuotaResponse>
  /** D101-G: Read-only workspace-contained text file preview for standalone workbench Markdown links. */
  readonly readFile?: (chatId: string, path: string) => Promise<WorkbenchFilePreviewData>
  /** D101-G: Reveal or open a file path on the host OS via `session/openWorkspacePath`. */
  readonly openWorkspacePath?: OpenWorkspacePathFn
}

/** Injected face registered on the `main` slot entry. */
export interface MainMonitorInjected {
  readonly hooks: { readonly chats: Observable<ChatsSnapshot> }
  readonly features: FeatureStore
  readonly sourceFor: (chatId: string) => DetailSource
  /** D100 observable workbench state (`bots` & `groups`); optional for legacy/D96-only callers. */
  readonly workbenchState?: WorkbenchStateSourceFace
  /** D100 per-group Group Room stream source factory; optional for legacy/D96-only callers. */
  readonly groupRoomSourceFor?: (groupId: string) => GroupRoomSourceFace
  readonly followTurn?: MonitorFollowTurn
  /** Profile-wide backend readiness source used on demand while the workbench launcher menu is open (D93/D96). */
  readonly backendStatus?: BackendStatusSourceFace
  /** Isolated standalone workbench direct-chat actions (D96/D100); never used for session-owned chats. */
  readonly workbench?: MainMonitorWorkbenchActions
  /** Native directory picker (`uiWorkspace.pickDirectory`) for standalone workbench direct chats (D98). */
  readonly pickDirectory?: () => Promise<string | null>
  /** Jump to the owning DSH conversation via `uiWorkspace.openSession(sessionId)`. */
  readonly openSession?: (sessionId: string) => void
  /** Read a DSH session's display title on demand via optional client `sessions` service (D81). */
  readonly readSessionTitle?: (sessionId: string) => string | undefined
  /** Jump directly to this plugin's bundle settings page via `pluginNavigation.openBundle('dsh-acp-resume')` (1.2.2). */
  readonly openSettings?: () => void
}

/** Props supplied by DSH's `main` slot (`usePanelInfo` optional for standalone rendering). */
export type MainMonitorProps = Omit<MainMonitorInjected, 'hooks'> & {
  readonly useChats: SelectorHook<ChatsSnapshot>
  readonly usePanelInfo?: SelectorHook<{ readonly activePanelId: string | null }>
  readonly t: PanelTranslate
}

/**
 * Direct icon glyph for `sidebar.panellist` (rc.5 `TaskManagerIcon` rule: return
 * the icon directly with no inline wrapper so baseline aligns with the label).
 */
export function AcpMonitorIcon({ size }: { readonly size: number; readonly active?: boolean }): ReactNode {
  return <IconLayersOutlineRegular size={size} />
}

/**
 * Cross-session sort order for the monitor list: running first (newest startedAt
 * first), then active/idle (newest lastActive first), then released (newest first).
 */
export function sortMonitorChats(chats: readonly PanelChat[]): readonly PanelChat[] {
  const rank = (chat: PanelChat): number => (chat.inFlight !== undefined ? 0 : chat.active ? 1 : 2)
  const stamp = (chat: PanelChat): number => chat.inFlight?.startedAt ?? chat.lastActive
  return [...chats].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    const timeDiff = stamp(b) - stamp(a)
    return timeDiff !== 0 ? timeDiff : a.chatId.localeCompare(b.chatId)
  })
}

/** One active group in the monitor left rail (D81/D96). */
export interface MonitorOwnerGroup {
  /** Group classification: pinned standalone workbench direct chats, owned session group, or trailing legacy unowned group. */
  readonly kind: 'workbench' | 'owner' | 'unowned'
  /** Owning DSH session id, or `undefined` for workbench direct / legacy unowned chats. */
  readonly ownerSessionId: string | undefined
  /** Stable React key (`'workbench'`, `owner:<id>`, or `'unowned'`). */
  readonly key: string
  /** Active / running chats in this group, ordered running > error > active idle. */
  readonly chats: readonly PanelChat[]
  readonly runningCount: number
  readonly errorCount: number
  readonly idleCount: number
  /** Most recent activity timestamp across the group's chats. */
  readonly latestAt: number
  /** Expanded by default for the pinned workbench direct group, groups with running/error chats, or when no group has running/error chats. */
  readonly defaultOpen: boolean
}

function isErrorChat(chat: PanelChat): boolean {
  return chat.attention === 'error' || chat.latestTurn?.stopReason === 'error'
}

function liveChatRank(chat: PanelChat): number {
  if (chat.inFlight !== undefined) return 0
  if (isErrorChat(chat)) return 1
  return 2
}

function liveChatStamp(chat: PanelChat): number {
  return chat.inFlight?.startedAt ?? chat.lastActive
}

/**
 * Group active/running chats for the workbench rail (D81/D96):
 * - Pure released chats are excluded so historical owners never create empty groups.
 * - Group order:
 *   1. Standalone workbench direct chats (`direct: true && !ownerSessionId`) pinned first (`'workbench'`), default open.
 *   2. Owned groups (`running > error > idle`, newest activity descending).
 *   3. Legacy unowned non-direct chats always trail in one final `'unowned'` group.
 * - In-group order: `running > error > active idle`, newest activity descending.
 */
export function groupMonitorChats(chats: readonly PanelChat[]): readonly MonitorOwnerGroup[] {
  const buckets = new Map<string, { kind: MonitorOwnerGroup['kind']; ownerSessionId: string | undefined; chats: PanelChat[] }>()
  for (const chat of chats) {
    if (chat.inFlight === undefined && !chat.active) continue
    const rawOwner = chat.ownerSessionId?.trim()
    const ownerSessionId = rawOwner === undefined || rawOwner === '' ? undefined : rawOwner
    const kind: MonitorOwnerGroup['kind'] = ownerSessionId !== undefined
      ? 'owner'
      : chat.direct === true
        ? 'workbench'
        : 'unowned'
    const key = kind === 'owner' ? `owner:${ownerSessionId}` : kind
    let bucket = buckets.get(key)
    if (bucket === undefined) {
      bucket = { kind, ownerSessionId, chats: [] }
      buckets.set(key, bucket)
    }
    bucket.chats.push(chat)
  }

  const rawGroups = [...buckets.entries()].map(([key, bucket]) => {
    const sorted = [...bucket.chats].sort((a, b) => {
      const diff = liveChatRank(a) - liveChatRank(b)
      if (diff !== 0) return diff
      const timeDiff = liveChatStamp(b) - liveChatStamp(a)
      return timeDiff !== 0 ? timeDiff : a.chatId.localeCompare(b.chatId)
    })
    let runningCount = 0
    let errorCount = 0
    let idleCount = 0
    let latestAt = 0
    for (const chat of sorted) {
      if (chat.inFlight !== undefined) runningCount += 1
      else if (isErrorChat(chat)) errorCount += 1
      else idleCount += 1
      const stamp = liveChatStamp(chat)
      if (stamp > latestAt) latestAt = stamp
    }
    return { kind: bucket.kind, ownerSessionId: bucket.ownerSessionId, key, chats: sorted, runningCount, errorCount, idleCount, latestAt }
  })

  const kindOrder = (kind: MonitorOwnerGroup['kind']): number => (kind === 'workbench' ? 0 : kind === 'owner' ? 1 : 2)
  const groupRank = (g: { readonly runningCount: number; readonly errorCount: number }): number =>
    g.runningCount > 0 ? 0 : g.errorCount > 0 ? 1 : 2

  rawGroups.sort((a, b) => {
    const kDiff = kindOrder(a.kind) - kindOrder(b.kind)
    if (kDiff !== 0) return kDiff
    const rankDiff = groupRank(a) - groupRank(b)
    if (rankDiff !== 0) return rankDiff
    const timeDiff = b.latestAt - a.latestAt
    if (timeDiff !== 0) return timeDiff
    return (a.ownerSessionId ?? '').localeCompare(b.ownerSessionId ?? '')
  })

  const hasAnyUrgent = rawGroups.some(g => g.runningCount > 0 || g.errorCount > 0)
  return rawGroups.map(g => ({
    ...g,
    defaultOpen: g.kind === 'workbench' || g.runningCount > 0 || g.errorCount > 0 || !hasAnyUrgent,
  }))
}

/** Max cached owner-session title lookups per monitor mount (D81). */
const SESSION_TITLE_CACHE_MAX = 256

const CHEVRON_OPEN = <IconChevronUpOutlineRegular size={12} />
const CHEVRON_CLOSED = <IconChevronDownOutlineRegular size={12} />
const TREE_EXPANDED = <IconChevronDownOutlineRegular size={11} />
const TREE_COLLAPSED = <IconChevronRightOutlineRegular size={11} />
const RELEASED_ICON = <IconArchiveOutlineRegular size={14} />
const SEARCH_ICON = <IconSearchOutlineRegular size={13} />
const CLEAR_ICON = <IconCloseOutlineRegular size={11} />

const styles = {
  root: {
    position: 'relative',
    display: 'flex',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    // D79: align with DSH main chat / right sidebar `bg-base` in both light and dark themes.
    background: 'var(--dsw-alias-bg-base)',
  },
  rail: {
    // DESIGN-SYSTEM §七: 244px left rail on `--dsw-specific-sidebar-fill` with `--dsh-frame-leading-clearance`.
    width: 'calc(244px + var(--dsh-frame-leading-clearance, 0px))',
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    boxSizing: 'border-box',
    borderRight: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base))',
  },
  railHeader: {
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    paddingTop: 12,
    paddingRight: 12,
    paddingBottom: 10,
    paddingLeft: 14,
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
  },
  railTitleRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
    // F25: Reserve leading space ONLY on the title row for DSH's collapsed-sidebar button / macOS traffic lights.
    paddingLeft: 'var(--dsh-frame-leading-clearance, 0px)',
    boxSizing: 'border-box',
  },
  railTitle: {
    margin: 0,
    minWidth: 0,
    fontSize: FONT_SIZE_HEADING,
    fontWeight: 600,
    lineHeight: '22px',
    color: 'var(--dsw-alias-label-primary)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  // D86: flat borderless ghost text link matching DSH top-bar actions (shared with ChatsPanel footer link).
  headerLink: GHOST_LINK_STYLE,
  // D88 + D101-F: single-line secondary tier summary separated by shared 2x2 circular dot (never wraps into vertical columns).
  railSummary: {
    margin: 0,
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    ...SECONDARY_INLINE_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  railToolsRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
    minWidth: 0,
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    padding: '0 8px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    boxSizing: 'border-box',
  },
  searchIcon: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    border: 'none',
    outline: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '20px',
    padding: 0,
  },
  searchClearBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    height: 18,
    padding: 0,
    border: 'none',
    borderRadius: 4,
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
  },
  newCompactBtn: {
    flex: 'none',
    width: 28,
    minWidth: 28,
    height: 28,
    padding: 0,
    justifyContent: 'center',
  },
  groupTreeRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    padding: '7px 8px',
    minWidth: 0,
    boxSizing: 'border-box',
    cursor: 'pointer',
  },
  groupPrimaryLine: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    minWidth: 0,
    width: '100%',
  },
  groupSelectBtn: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    border: 'none',
    background: 'transparent',
    padding: 0,
    textAlign: 'left',
    cursor: 'pointer',
    color: 'inherit',
  },
  groupRowSignals: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    flex: 'none',
  },
  groupDecisionPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '1px 6px',
    borderRadius: 999,
    background: 'var(--dsw-alias-state-warn-tertiary)',
    color: 'var(--dsw-alias-state-warn-label)',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    flex: 'none',
  },
  groupDecisionDot: {
    display: 'inline-block',
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: 'var(--dsw-alias-state-warn-primary)',
    flex: 'none',
  },
  groupAttentionDot: {
    display: 'inline-block',
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: 'var(--dsw-alias-state-error-primary)',
    flex: 'none',
  },
  groupAvatarRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    paddingLeft: 1,
  },
  groupAvatarBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    padding: 0,
    borderRadius: 6,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    boxSizing: 'border-box',
  },
  groupAvatarSelected: {
    outline: '1.5px solid var(--dsw-alias-label-primary)',
    outlineOffset: 1,
  },
  groupMemberList: {
    listStyle: 'none',
    margin: '2px 0 0',
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  groupMemberBtn: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 8px 5px 18px',
    borderRadius: 7,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    background: 'transparent',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'border-box',
    minWidth: 0,
  },
  groupMemberName: {
    flex: '1 1 auto',
    minWidth: 0,
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  groupMemberCwd: {
    flex: '0 1 auto',
    maxWidth: 68,
    minWidth: 0,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    textAlign: 'right',
  },
  groupEmptyGuide: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 8px',
    borderRadius: 8,
    border: '0.5px dashed var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-card-fill)',
  },
  breadcrumbNav: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    marginBottom: 2,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  breadcrumbSep: {
    flex: 'none',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  breadcrumbCurrent: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--dsw-alias-label-secondary)',
    fontWeight: 500,
  },
  listScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: 8,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  ownerGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  groupHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    padding: '2px 4px',
  },
  groupToggle: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    padding: '2px 0',
    border: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    textAlign: 'left',
    cursor: 'pointer',
  },
  groupChevron: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  groupTitle: {
    flex: '1 1 auto',
    minWidth: 0,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  groupCounts: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  groupJump: {
    flex: 'none',
    border: 'none',
    padding: '0 4px',
    background: 'transparent',
    color: 'var(--dsw-alias-link, var(--dsw-alias-label-tertiary))',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    cursor: 'pointer',
  },
  releasedWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingTop: 4,
    borderTop: '1px solid var(--dsw-alias-border-l2)',
  },
  releasedHint: {
    flex: 'none',
    ...SECONDARY_ROW_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  rowButton: {
    width: '100%',
    textAlign: 'left',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: '8px 10px',
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    background: 'transparent',
    cursor: 'pointer',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
  },
  rowSelected: {
    background: 'var(--dsw-alias-interactive-bg-selected, var(--dsw-alias-card-fill))',
    borderColor: 'transparent',
  },
  rowTop: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  rowName: {
    flex: 1,
    minWidth: 0,
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowInstance: {
    fontWeight: 400,
    color: 'var(--dsw-alias-label-secondary)',
  },
  rowMeta: {
    display: 'flex',
    alignItems: 'center',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  rowMetaStatus: {
    flex: 'none',
    whiteSpace: 'nowrap',
  },
  rowMetaText: {
    flex: '1 1 0',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  detailPane: {
    position: 'relative',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  detailEmptyDragBand: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 44,
    zIndex: 1,
  },
  detailFallbackAnchor: {
    position: 'absolute',
    right: 28,
    bottom: 16,
    zIndex: 10,
    pointerEvents: 'none',
  },
  empty: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  notice: {
    margin: '12px 14px',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  error: {
    margin: '12px 14px',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-state-error-primary)',
  },
  workbenchSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  workbenchSectionHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    padding: '2px 4px',
  },
  sectionAddBtn: {
    width: 22,
    height: 22,
    minWidth: 22,
    padding: 0,
    flex: 'none',
    color: 'var(--dsw-alias-label-secondary)',
  },
  newMenuWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    marginTop: 6,
  },
  newMenuTrigger: {
    width: '100%',
    justifyContent: 'space-between',
    gap: 6,
    fontSize: FONT_SIZE_SMALL,
    whiteSpace: 'nowrap',
  },
  newMenuLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  botSubbar: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
    paddingTop: 6,
    borderTop: '0.5px solid var(--dsw-alias-border-l1)',
  },
  botEmptyRoot: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 24,
    textAlign: 'center',
  },
  botEmptyTitle: {
    margin: 0,
    fontSize: FONT_SIZE_BODY,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  botEmptyPurpose: {
    margin: 0,
    maxWidth: 440,
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  botEmptyActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
} satisfies Record<string, CSSProperties>

const NO_WORKBENCH_STATE: WorkbenchStateSnapshot = { status: 'ready', bots: [], groups: [] }
const NO_WORKBENCH_SOURCE: Observable<WorkbenchStateSnapshot> = {
  getSnapshot: () => NO_WORKBENCH_STATE,
  subscribe: () => () => {},
}

function readSavedCwd(): string | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(WORKBENCH_CWD_STORAGE_KEY)
    if (typeof raw !== 'string') return undefined
    const trimmed = raw.trim()
    return trimmed !== '' && (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) ? trimmed : undefined
  } catch {
    return undefined
  }
}

function saveCwd(cwd: string | undefined): void {
  try {
    if (cwd === undefined) globalThis.localStorage?.removeItem(WORKBENCH_CWD_STORAGE_KEY)
    else globalThis.localStorage?.setItem(WORKBENCH_CWD_STORAGE_KEY, cwd)
  } catch {
    // ignore storage errors
  }
}

function readSavedGroupRailOpen(): ReadonlyMap<string, boolean> {
  try {
    const raw = globalThis.localStorage?.getItem(GROUP_RAIL_OPEN_STORAGE_KEY)
    if (typeof raw !== 'string' || raw.trim() === '') return new Map()
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return new Map()
    const out = new Map<string, boolean>()
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'boolean') out.set(k, v)
    }
    return out
  } catch {
    return new Map()
  }
}

function saveGroupRailOpen(map: ReadonlyMap<string, boolean>): void {
  try {
    const obj: Record<string, boolean> = {}
    let count = 0
    for (const [k, v] of map.entries()) {
      obj[k] = v
      count += 1
      if (count >= 256) break
    }
    globalThis.localStorage?.setItem(GROUP_RAIL_OPEN_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // ignore storage errors
  }
}

function includesFold(haystack: string | undefined, needleLower: string): boolean {
  if (haystack === undefined || haystack === '') return false
  return haystack.toLowerCase().includes(needleLower)
}

interface ResolvedTreeMember {
  readonly chatId: string
  readonly botId?: string
  readonly avatar?: string
  readonly displayName: string
  readonly cwd: string
  readonly purpose: string
  readonly model?: string
  readonly effort?: string
  readonly isHost: boolean
  readonly dotState: ReturnType<typeof chatDotState>
  readonly running: boolean
  readonly stuck: boolean
  readonly hasError: boolean
}

/**
 * Unified left-rail status indicator (1.9.3, Orca + DSH aligned):
 * - Quiet/healthy rows (`idle` / `done` / `released`) stay completely unmarked (zero circles).
 * - Only 3 actionable signals appear at the trailing edge of a row (≤2 symbols/row):
 *   1. `ongoing` -> crisp static brand-blue dot (D56/D77 zero rail CSS animations, legible in both light/dark)
 *   2. `error`   -> red StateDot
 *   3. `warning` -> amber StateDot ("needs you": blocked group tasks or attention)
 */
function RailStatusSignal({
  state,
  title,
  dataAttr,
}: {
  readonly state: ReturnType<typeof chatDotState>
  readonly title?: string
  readonly dataAttr?: string
}): ReactNode {
  if (state !== 'ongoing' && state !== 'error' && state !== 'warning') return null
  if (state === 'ongoing') {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 12,
          height: 12,
          flex: 'none',
        }}
        title={title}
        data-rail-signal="ongoing"
        {...(dataAttr === undefined ? {} : { 'data-group-blocked-signal': dataAttr })}
      >
        <span
          data-state-dot="ongoing"
          style={{
            display: 'inline-block',
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: 'var(--dsw-alias-state-business-primary)',
          }}
        />
      </span>
    )
  }
  if (state === 'warning') {
    return (
      <span
        role="img"
        aria-label={title ?? 'blocked'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 12,
          height: 12,
          flex: 'none',
        }}
        title={title}
        data-rail-signal="warning"
        {...(dataAttr === undefined ? {} : { 'data-group-blocked-signal': dataAttr })}
      >
        <span
          data-state-dot="warning"
          style={{
            display: 'inline-block',
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: 'var(--dsw-alias-state-warn-primary)',
          }}
        />
      </span>
    )
  }
  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 12, height: 12, flex: 'none' }}
      title={title}
      data-rail-signal={state}
      {...(dataAttr === undefined ? {} : { 'data-group-blocked-signal': dataAttr })}
    >
      <ChatStateDot state={state} still />
    </span>
  )
}

const GroupMemberRow = memo(function GroupMemberRow({
  groupId,
  member,
  selected,
  onSelect,
  t,
}: {
  readonly groupId: string
  readonly member: ResolvedTreeMember
  readonly selected: boolean
  readonly onSelect: (groupId: string, member: ResolvedTreeMember) => void
  readonly t: PanelTranslate
}): ReactNode {
  const handleClick = useCallback(() => { onSelect(groupId, member) }, [groupId, member, onSelect])
  const hasModelOrEffort = (member.model !== undefined && member.model !== '') || (member.effort !== undefined && member.effort !== '')
  const modelEffortTitle = [member.model, member.effort].filter((v): v is string => v !== undefined && v !== '').join(' · ') // lint-allow: plain-text-dot (native HTML title tooltip)
  // D105: Workspace is a Bot attribute, not row identity — show only name + status signal in rail, full path in hover title.
  const memberTitle = member.cwd !== ''
    ? `${member.displayName} · ${member.cwd}` // lint-allow: plain-text-dot (native HTML title tooltip)
    : member.displayName
  return (
    <li key={member.chatId}>
      <button
        type="button"
        title={memberTitle}
        data-group-member-row={member.chatId}
        data-group-member-group={groupId}
        data-bot-row={member.botId}
        data-running={member.running ? '' : undefined}
        aria-current={selected ? 'true' : undefined}
        style={{
          ...styles.groupMemberBtn,
          ...(hasModelOrEffort ? { flexDirection: 'column', alignItems: 'stretch', gap: 2 } : {}),
          ...(selected ? styles.rowSelected : {}),
        }}
        onClick={handleClick}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, width: '100%' }}>
          <span style={styles.groupMemberName} title={memberTitle} data-group-member-name="">
            {member.displayName}
          </span>
          <RailStatusSignal state={member.dotState} />
        </div>
        {hasModelOrEffort ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: FONT_SIZE_MICRO,
              color: 'var(--dsw-alias-label-tertiary)',
              minWidth: 0,
              overflow: 'hidden',
            }}
            title={modelEffortTitle}
            data-bot-rail-model-effort=""
          >
            {member.model ? (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                {member.model}
              </span>
            ) : null}
            {member.model && member.effort ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
            {member.effort ? <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>{member.effort}</span> : null}
          </div>
        ) : null}
      </button>
    </li>
  )
})

/**
 * D105 §0 + S3 + D112 Primary-vs-Secondary Group Row (`BotGroupFaces`):
 * - Line 1 (Primary): Full-width group name + trailing actionable status dot (running blue / error red / blocked amber).
 * - Line 2 (Secondary · 缩略): 18px deterministic identicon/emoji avatars with cutout corner status badges (≤4 shown; >4 shows 3)
 *   paired with the shared `GroupMemberMenu` (`{count} 人 ▾`) ALWAYS present so every group (including 2-member groups) exposes a full member roster.
 * - Clicking any avatar or menu item enters Focus Direct View inside that group (unified 1-control-1-behavior, 1.9.6).
 */
const MAX_VISIBLE_AVATARS = 4

const GroupTreeRow = memo(function GroupTreeRow({
  group,
  members,
  runningCount,
  dotState,
  unreadReply,
  selected,
  selectedMemberChatId,
  duplicateBotNames,
  onSelectGroup,
  onClickAvatar,
  t,
}: {
  readonly group: PanelGroupRecord
  readonly members: readonly ResolvedTreeMember[]
  readonly totalMemberCount: number
  readonly runningCount: number
  readonly dotState: ReturnType<typeof chatDotState>
  readonly unreadReply?: boolean
  readonly expanded: boolean
  readonly selected: boolean
  readonly selectedMemberChatId: string | undefined
  readonly duplicateBotNames?: ReadonlySet<string>
  readonly onToggle: (groupId: string, nextOpen: boolean) => void
  readonly onSelectGroup: (groupId: string) => void
  readonly onClickAvatar: (groupId: string, member: ResolvedTreeMember) => void
  readonly t: PanelTranslate
}): ReactNode {
  const handleSelect = useCallback(() => { onSelectGroup(group.id) }, [group.id, onSelectGroup])
  // Prioritize running & error members so active bots are always visible in the avatar strip.
  const orderedMembers = useMemo(() => {
    if (members.length <= MAX_VISIBLE_AVATARS) return members
    return [...members].sort((a, b) => {
      const rank = (m: ResolvedTreeMember): number => (m.running ? 0 : m.hasError ? 1 : m.isHost ? 2 : 3)
      return rank(a) - rank(b)
    })
  }, [members])
  const visibleAvatars = orderedMembers.length > MAX_VISIBLE_AVATARS
    ? orderedMembers.slice(0, MAX_VISIBLE_AVATARS - 1)
    : orderedMembers
  const menuItems = useMemo<readonly GroupMemberMenuItem[]>(
    () => members.map(m => ({
      chatId: m.chatId,
      botId: m.botId,
      name: m.displayName,
      avatar: m.avatar,
      cwd: m.cwd,
      running: m.running,
      hasError: m.hasError,
      isHost: m.isHost,
    })),
    [members],
  )
  const memberByChatId = useMemo(
    () => new Map(members.map(m => [m.chatId, m])),
    [members],
  )
  const handlePickMenuMember = useCallback((picked: GroupMemberMenuItem) => {
    const resolved = memberByChatId.get(picked.chatId)
    if (resolved !== undefined) onClickAvatar(group.id, resolved)
  }, [group.id, memberByChatId, onClickAvatar])

  return (
    <li data-group-tree={group.id}>
      <div
        style={{ ...styles.groupTreeRow, ...(selected ? styles.rowSelected : {}) }}
        data-group-card={group.id}
        onClick={handleSelect}
      >
        <div style={styles.groupPrimaryLine}>
          <button
            type="button"
            style={styles.groupSelectBtn}
            data-group-row={group.id}
            aria-current={selected ? 'true' : undefined}
            onClick={(e) => {
              e.stopPropagation()
              handleSelect()
            }}
          >
            <span style={styles.rowName} title={group.name} data-group-row-name="">{group.name}</span>
            {(() => {
              const decisionCount = group.decisionCount ?? ((group.pendingHandoffCount ?? 0) + (group.blockedTaskCount ?? 0))
              const attentionCount = group.attentionCount ?? 0
              const hasMemberError = members.some(m => m.hasError)
              const stuckCount = members.reduce((acc, m) => acc + (m.stuck ? 1 : 0), 0)
              const hasMemberStuck = stuckCount > 0
              // 2.3.2: Single-priority group-row badge: Red (error/attention/stuck) > Amber (decision count) > Blue (running) > Green (unread).
              const hasRed = dotState === 'error' || attentionCount > 0 || hasMemberError || hasMemberStuck
              const hasAmber = !hasRed && decisionCount > 0
              const hasBlue = !hasRed && !hasAmber && dotState === 'ongoing'
              const hasGreen = !hasRed && !hasAmber && !hasBlue && unreadReply === true
              if (!hasRed && !hasAmber && !hasBlue && !hasGreen) return null
              const redBaseTitle = hasMemberStuck
                ? t('workbenchGroupStuckTitle', { count: stuckCount })
                : attentionCount > 0
                  ? t('workbenchGroupAttentionTitle', { count: attentionCount })
                  : hasRed
                    ? t('workbenchGroupErrorTitle')
                    : undefined
              const redTitle = redBaseTitle !== undefined && decisionCount > 0
                ? `${redBaseTitle}${t('workbenchGroupRedExtraDecisions', { count: decisionCount })}`
                : redBaseTitle
              return (
                <span style={styles.groupRowSignals} data-group-signal-slot={group.id}>
                  {hasRed ? (
                    <span
                      style={{ display: 'inline-flex', alignItems: 'center' }}
                      {...(attentionCount > 0 || hasMemberError ? { 'data-group-attention-dot': group.id } : {})}
                      {...(hasMemberStuck ? { 'data-group-stuck-dot': group.id } : {})}
                    >
                      <RailStatusSignal
                        state="error"
                        title={redTitle}
                      />
                    </span>
                  ) : hasAmber ? (
                    <span
                      style={styles.groupDecisionPill}
                      data-group-decision-badge={group.id}
                      data-group-decision-count={decisionCount}
                      {...((group.blockedTaskCount ?? 0) > 0 ? { 'data-group-blocked-signal': group.id } : {})}
                      title={t('workbenchGroupDecisionsTitle', { count: decisionCount })}
                    >
                      <span style={styles.groupDecisionDot} aria-hidden="true" />
                      <span>{decisionCount}</span>
                    </span>
                  ) : hasBlue ? (
                    <RailStatusSignal
                      state="ongoing"
                      title={t('workbenchGroupRunningCount', { count: runningCount })}
                    />
                  ) : (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 12,
                        height: 12,
                        flex: 'none',
                      }}
                      title={t('workbenchGroupUnreadTitle')}
                    >
                      <span
                        data-group-unread-dot={group.id}
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: 'var(--dsw-alias-state-success-primary)',
                        }}
                      />
                    </span>
                  )}
                </span>
              )
            })()}
          </button>
        </div>
        {members.length > 0 ? (
          <div style={styles.groupAvatarRow} data-group-avatars={group.id}>
            {visibleAvatars.map((member) => {
              const avatarState = member.running ? 'running' : member.hasError ? 'error' : 'idle'
              const isSelectedAvatar = selectedMemberChatId === member.chatId
              const isDupName = duplicateBotNames?.has(member.displayName.trim().toLowerCase()) === true
              const nameWithContext = isDupName && member.cwd !== ''
                ? `${member.displayName} (${shortenDisplayPath(member.cwd)})`
                : member.displayName
              const title = member.running
                ? t('railAvatarRunningTitle', { name: nameWithContext })
                : member.hasError
                  ? t('railAvatarErrorTitle', { name: nameWithContext })
                  : t('railAvatarIdleTitle', { name: nameWithContext })
              return (
                <button
                  key={member.chatId}
                  type="button"
                  style={{
                    ...styles.groupAvatarBtn,
                    ...(isSelectedAvatar ? styles.groupAvatarSelected : {}),
                  }}
                  title={title}
                  aria-label={title}
                  data-group-avatar={member.chatId}
                  data-group-avatar-group={group.id}
                  data-group-avatar-state={avatarState}
                  data-bot-avatar={member.botId}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClickAvatar(group.id, member)
                  }}
                >
                  <BotAvatar
                    botId={member.botId}
                    chatId={member.chatId}
                    name={member.displayName}
                    avatar={member.avatar}
                    size={18}
                    badge={avatarState}
                    still
                  />
                </button>
              )
            })}
            <GroupMemberMenu
              menuId={group.id}
              source="rail"
              members={menuItems}
              selectedChatId={selectedMemberChatId}
              duplicateBotNames={duplicateBotNames}
              triggerLabel={t('railMembersCount', { count: members.length })}
              triggerAriaLabel={t('railGroupMembersAria', { count: members.length })}
              triggerTitle={t('railGroupMembersTitle', {
                count: members.length,
                names: members.map(m => m.displayName).join('、'),
              })}
              triggerStyle={{ marginLeft: 4, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 2, height: 18, padding: '0 6px', borderRadius: 999, border: '0.5px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)', fontFamily: 'inherit', fontSize: FONT_SIZE_MICRO, fontWeight: 500, lineHeight: '16px', fontVariantNumeric: 'tabular-nums', cursor: 'pointer', whiteSpace: 'nowrap' }}
              onSelectMember={handlePickMenuMember}
              t={t}
            />
          </div>
        ) : null}
      </div>
    </li>
  )
})

const NO_BACKENDS_STORE: Observable<BackendStatusView | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

const NEW_MENU_NEW_BOT_ID = 'workbench:new-bot'
const NEW_MENU_NEW_GROUP_ID = 'workbench:new-group'
const NEW_MENU_PICK_CWD_ID = 'workbench:pick-cwd'
const NEW_MENU_QUICK_DIRECT_ID = 'workbench:quick-direct'

/**
 * Unified `+` menu at the top of the D100 workbench left rail (D100 + UI review P1-6 & P2 + D101-F compact mode):
 * - Uses official `IconPlusOutlineRegular` and `Menu` `items` with backend `submenu` under Quick Direct Chat.
 * - Picking workspace updates the remembered directory without auto-launching a chat.
 */
function WorkbenchNewMenu({
  backendStatus,
  cwd,
  onCwdChange,
  onNewBot,
  onNewGroup,
  onQuickDirect,
  pickDirectory,
  busy,
  compact = false,
  t,
}: {
  readonly backendStatus?: BackendStatusSourceFace
  readonly cwd: string | undefined
  readonly onCwdChange: (next: string | undefined) => void
  readonly onNewBot: () => void
  readonly onNewGroup: () => void
  readonly onQuickDirect: (options?: { readonly backend?: string; readonly cwd?: string }) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly busy: boolean
  readonly compact?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)

  // Subscribe to backend status ONLY while menu is open (zero idle polling per D93).
  const backendStore = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS_STORE
  const backendView = useSyncExternalStore(backendStore.subscribe, backendStore.getSnapshot)

  const handlePickCwd = useCallback(async () => {
    setOpen(false)
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') {
      const next = picked.trim()
      onCwdChange(next)
      setOpen(true)
    }
  }, [onCwdChange, pickDirectory])

  const items = useMemo((): readonly MenuEntry[] => {
    const backendEntries = buildDirectChatMenuEntries({ backendView, unprovisionedRoles: [], t })
    // F13: Keep workspace picker inside the Quick Direct submenu so it never looks like it applies to New Bot.
    const cwdEntry: readonly MenuEntry[] = pickDirectory !== undefined
      ? [
          ...(backendEntries.length > 0 ? [{ type: 'separator' as const, id: 'sep-quick-cwd' }] : []),
          {
            id: NEW_MENU_PICK_CWD_ID,
            label: t('workbenchWorkspaceMenuItem', {
              path: cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd),
            }),
          },
        ]
      : []
    const quickSubmenu: readonly MenuEntry[] = [...backendEntries, ...cwdEntry]
    const quickEntry: MenuEntry = quickSubmenu.length > 0
      ? { id: NEW_MENU_QUICK_DIRECT_ID, label: t('workbenchQuickDirect'), submenu: quickSubmenu }
      : { id: NEW_MENU_QUICK_DIRECT_ID, label: t('workbenchQuickDirect') }
    return [
      { id: NEW_MENU_NEW_BOT_ID, label: t('workbenchNewBot') },
      { id: NEW_MENU_NEW_GROUP_ID, label: t('workbenchNewGroup') },
      { type: 'separator', id: 'sep-quick' },
      quickEntry,
    ]
  }, [backendView, cwd, pickDirectory, t])

  const handleSelect = useCallback((id: string) => {
    if (id === NEW_MENU_NEW_BOT_ID) {
      setOpen(false)
      onNewBot()
      return
    }
    if (id === NEW_MENU_NEW_GROUP_ID) {
      setOpen(false)
      onNewGroup()
      return
    }
    if (id === NEW_MENU_PICK_CWD_ID) {
      void handlePickCwd()
      return
    }
    if (id === NEW_MENU_QUICK_DIRECT_ID) {
      setOpen(false)
      onQuickDirect(cwd === undefined ? undefined : { cwd })
      return
    }
    const choice = parseDirectChatMenuChoice(id)
    if (choice !== undefined && choice.role === undefined) {
      setOpen(false)
      const opts = {
        ...(choice.backend === undefined ? {} : { backend: choice.backend }),
        ...(cwd === undefined ? {} : { cwd }),
      }
      onQuickDirect(Object.keys(opts).length === 0 ? undefined : opts)
    }
  }, [cwd, handlePickCwd, onNewBot, onNewGroup, onQuickDirect])

  return (
    <div style={compact ? { flex: 'none' } : styles.newMenuWrap} data-workbench-new-menu="">
      <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        portal
        autoFocus
        minWidthFromAnchor={!compact}
        items={items}
        onSelect={handleSelect}
        anchor={(
          <Button
            size="sm"
            variant="outline"
            style={compact ? styles.newCompactBtn : styles.newMenuTrigger}
            disabled={busy}
            data-workbench-new-trigger=""
            aria-label={t('workbenchNewMenuAria')}
            title={t('workbenchNewMenuAria')}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => {
              setOpen(v => {
                const next = !v
                if (next) void backendStatus?.refreshIfStale?.()
                return next
              })
            }}
          >
            {compact ? (
              <IconPlusOutlineRegular size={14} />
            ) : (
              <>
                <span style={styles.newMenuLabel}>
                  <IconPlusOutlineRegular size={13} />
                  <span>{busy ? t('directChatStarting') : t('workbenchNewMenu')}</span>
                </span>
                <IconChevronDownOutlineRegular size={12} />
              </>
            )}
          </Button>
        )}
      />
    </div>
  )
}

/**
 * Inline `+` menu button placed directly on the left-rail "Quick direct chats" section header (D161):
 * reuses the exact same backend + workspace menu as `WorkbenchNewMenu`'s Quick Direct submenu so
 * users looking at the Quick Direct section can start a new direct chat in one click.
 */
function QuickDirectSectionNewButton({
  backendStatus,
  cwd,
  onCwdChange,
  onQuickDirect,
  pickDirectory,
  busy,
  t,
}: {
  readonly backendStatus?: BackendStatusSourceFace
  readonly cwd: string | undefined
  readonly onCwdChange: (next: string | undefined) => void
  readonly onQuickDirect: (options?: { readonly backend?: string; readonly cwd?: string }) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly busy: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)

  const backendStore = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS_STORE
  const backendView = useSyncExternalStore(backendStore.subscribe, backendStore.getSnapshot)

  const handlePickCwd = useCallback(async () => {
    setOpen(false)
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') {
      const next = picked.trim()
      onCwdChange(next)
      setOpen(true)
    }
  }, [onCwdChange, pickDirectory])

  const items = useMemo((): readonly MenuEntry[] => {
    const backendEntries = buildDirectChatMenuEntries({ backendView, unprovisionedRoles: [], t })
    const cwdEntry: readonly MenuEntry[] = pickDirectory !== undefined
      ? [
          ...(backendEntries.length > 0 ? [{ type: 'separator' as const, id: 'sep-qd-cwd' }] : []),
          {
            id: NEW_MENU_PICK_CWD_ID,
            label: t('workbenchWorkspaceMenuItem', {
              path: cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd),
            }),
          },
        ]
      : []
    return [...backendEntries, ...cwdEntry]
  }, [backendView, cwd, pickDirectory, t])

  const handleSelect = useCallback((id: string) => {
    if (id === NEW_MENU_PICK_CWD_ID) {
      void handlePickCwd()
      return
    }
    const choice = parseDirectChatMenuChoice(id)
    if (choice !== undefined && choice.role === undefined) {
      setOpen(false)
      const opts = {
        ...(choice.backend === undefined ? {} : { backend: choice.backend }),
        ...(cwd === undefined ? {} : { cwd }),
      }
      onQuickDirect(Object.keys(opts).length === 0 ? undefined : opts)
    }
  }, [cwd, handlePickCwd, onQuickDirect])

  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      autoFocus
      align="end"
      items={items}
      onSelect={handleSelect}
      anchor={(
        <Button
          size="sm"
          variant="ghost"
          style={styles.sectionAddBtn}
          disabled={busy}
          data-quick-direct-new=""
          aria-label={t('workbenchQuickDirectNew')}
          title={t('workbenchQuickDirectNew')}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setOpen(v => {
              const next = !v
              if (next) void backendStatus?.refreshIfStale?.()
              return next
            })
          }}
        >
          <IconPlusOutlineRegular size={13} />
        </Button>
      )}
    />
  )
}

/**
 * Compact Bot header sub-bar (D100 UI review P1-3 + D101-F group label in session switcher):
 * Keeps ONLY high-frequency session switcher and group link; low-frequency Bot actions
 * (New session / Add to group / Bot settings) live in `ChatDetailBody`'s `⋯` menu.
 */
function BotDetailSubbar({
  bot,
  currentChat,
  botChats,
  groups,
  now,
  onSelectChat,
  onOpenGroup,
  onRequestJoinGroup,
  hideGroupButton = false,
  t,
}: {
  readonly bot: PanelBotProfile
  readonly currentChat: PanelChat
  readonly botChats: readonly PanelChat[]
  readonly groups: readonly PanelGroupRecord[]
  readonly now: number
  readonly onSelectChat: (chatId: string) => void
  readonly onOpenGroup: (groupId: string) => void
  readonly onRequestJoinGroup?: (group: PanelGroupRecord) => void
  readonly hideGroupButton?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const [historyOpen, setHistoryOpen] = useState(false)
  const [joinOpen, setJoinOpen] = useState(false)
  const currentGroup = currentChat.groupId !== undefined
    ? groups.find(g => g.id === currentChat.groupId)
    : undefined
  const isUngrouped = currentGroup === undefined && !groups.some(g => g.members.some(m => m.chatId === currentChat.chatId))
  const promotedFrom = bot.promotedFrom

  if (!isUngrouped && promotedFrom === undefined && botChats.length <= 1 && (currentGroup === undefined || hideGroupButton)) return null

  return (
    <div style={styles.botSubbar} data-bot-header-bar={bot.id}>
      {promotedFrom !== undefined ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            fontSize: FONT_SIZE_SMALL,
            color: 'var(--dsw-alias-label-secondary)',
          }}
          data-bot-promoted-origin={bot.id}
        >
          <span>
            {promotedFrom.label !== undefined && promotedFrom.label.trim() !== ''
              ? t('botPromotedFromLabel', { name: promotedFrom.label })
              : t('botPromotedFromUnnamed')}
          </span>
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span title={formatTurnTimeTitle(t, { at: promotedFrom.at }, now || Date.now())}>
            {formatHybridTime(t, promotedFrom.at, now || Date.now())}
          </span>
        </div>
      ) : null}
      {isUngrouped ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: FONT_SIZE_SMALL,
            color: 'var(--dsw-alias-label-secondary)',
          }}
          data-bot-pending-group-banner={bot.id}
        >
          <span>{t('workbenchBotPendingGroupBanner')}</span>
          {groups.length > 0 && onRequestJoinGroup !== undefined ? (
            <Menu
              open={joinOpen}
              onClose={() => { setJoinOpen(false) }}
              portal
              anchor={(
                <Button
                  size="sm"
                  variant="outline"
                  style={{ height: 22, padding: '0 8px', fontSize: FONT_SIZE_MICRO }}
                  data-bot-pending-join-trigger=""
                  onClick={() => { setJoinOpen(v => !v) }}
                >
                  {t('workbenchBotJoinGroupNow')}
                </Button>
              )}
            >
              {groups.map(g => (
                <MenuItemButton
                  key={g.id}
                  onSelect={() => {
                    setJoinOpen(false)
                    onRequestJoinGroup(g)
                  }}
                >
                  {g.name}
                </MenuItemButton>
              ))}
            </Menu>
          ) : null}
        </div>
      ) : null}
      {botChats.length > 1 ? (
        <Menu
          open={historyOpen}
          onClose={() => { setHistoryOpen(false) }}
          portal
          anchor={(
            <Button
              size="sm"
              variant="ghost"
              style={GHOST_LINK_STYLE}
              aria-label={t('workbenchBotHistoryAria')}
              aria-haspopup="menu"
              aria-expanded={historyOpen}
              data-bot-history-trigger=""
              onClick={() => { setHistoryOpen(v => !v) }}
            >
              <span>{t('workbenchBotHistory', { count: botChats.length })}</span>
              <IconChevronDownOutlineRegular size={12} />
            </Button>
          )}
        >
          {botChats.map(chat => {
            const chatGroup = chat.groupId !== undefined ? groups.find(g => g.id === chat.groupId) : undefined
            const scopeLabel = chatGroup !== undefined ? chatGroup.name : t('workbenchBotHistoryStandalone')
            return (
              <MenuItemButton
                key={chat.chatId}
                current={chat.chatId === currentChat.chatId}
                onSelect={() => { setHistoryOpen(false); onSelectChat(chat.chatId) }}
              >
                <span>{scopeLabel}</span>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span>{shortenDisplayPath(chat.cwd)}</span>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span>{now > 0 ? formatHybridTime(t, chat.lastActive, now) : shortChatId(chat.chatId)}</span>
              </MenuItemButton>
            )
          })}
        </Menu>
      ) : null}
      {currentGroup !== undefined && !hideGroupButton ? (
        <Button
          size="sm"
          variant="ghost"
          style={GHOST_LINK_STYLE}
          data-bot-open-group={currentGroup.id}
          onClick={() => { onOpenGroup(currentGroup.id) }}
        >
          {t('workbenchBotInGroup', { name: currentGroup.name })}
        </Button>
      ) : null}
    </div>
  )
}

function monitorChatName(chat: PanelChat): string {
  return chat.role ?? chat.label ?? chat.title ?? shortChatId(chat.chatId)
}

function monitorChatStatus(chat: PanelChat, now: number, t: PanelTranslate): string {
  if (chat.inFlight !== undefined) return t('running')
  if (!chat.active) return t('released')
  return now > 0 ? formatHybridTime(t, chat.lastActive, now) : t('active')
}

type MainSelection = PersistedMainSelection

export { MONITOR_SELECTION_STORAGE_KEY, WORKBENCH_SELECTION_STORAGE_KEY }

/** Custom window event fired when an external 1.x surface jumps straight to a promoted Bot (D178). */
const WORKBENCH_SELECT_BOT_EVENT = 'dsh-acp-resume:select-bot'

/** Persist selection and notify any mounted MainMonitor to focus a specific Bot (D178). */
export function selectWorkbenchBot(botId: string, chatId: string): void {
  const next: MainSelection = { kind: 'bot', botId, chatId }
  saveMainSelection(WORKBENCH_SELECTION_STORAGE_KEY, next)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WORKBENCH_SELECT_BOT_EVENT, { detail: next }))
  }
}

const EMPTY_OWNER_GROUPS: readonly MonitorOwnerGroup[] = []
const EMPTY_OWNER_TITLES: ReadonlyMap<string, string | undefined> = new Map()

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function MainMonitorView({
  useChats, usePanelInfo, sourceFor, workbenchState, groupRoomSourceFor, followTurn, backendStatus, workbench, pickDirectory, openSession, readSessionTitle, openSettings, t,
}: Omit<MainMonitorProps, 'features'>): ReactNode {
  const snapshot = useChats(s => s)
  const panelActive = usePanelInfo ? usePanelInfo(info => info.activePanelId === MONITOR_PANEL_ID) : true
  const d100Enabled = workbenchState !== undefined || workbench?.createBot !== undefined
  const wbSource = panelActive && workbenchState !== undefined ? workbenchState : NO_WORKBENCH_SOURCE
  const wbSnap = useSyncExternalStore(wbSource.subscribe, wbSource.getSnapshot)
  const bots = wbSnap.bots
  const groups = wbSnap.groups
  const groupsRef = useRef<readonly PanelGroupRecord[]>(groups)
  groupsRef.current = groups

  const ordered = useMemo(() => sortMonitorChats(snapshot.chats), [snapshot.chats])
  // D101-F §5 performance & purification: skip owner-group bucketing & owner title lookups entirely in D100 Bot Groups mode.
  const ownerGroups = useMemo(
    () => (d100Enabled ? EMPTY_OWNER_GROUPS : groupMonitorChats(snapshot.chats)),
    [d100Enabled, snapshot.chats],
  )
  const ownerlessOrdered = useMemo(
    () => (d100Enabled ? ordered.filter(c => c.ownerSessionId === undefined || c.ownerSessionId.trim() === '') : ordered),
    [d100Enabled, ordered],
  )
  const chatsById = useMemo(() => new Map(ordered.map(c => [c.chatId, c])), [ordered])
  const botsById = useMemo(() => new Map(bots.map(b => [b.id, b])), [bots])
  // D178: Promoted Bots retain `ownerSessionId` while remaining Bots in the workbench; map ALL `botId`-bound
  // chats here so clicking an owner-bound promoted Bot opens its existing `chatId` (while un-promoted owned chats
  // remain 100% excluded by `ownerlessOrdered`).
  const chatsByBotId = useMemo(() => {
    const map = new Map<string, PanelChat[]>()
    for (const chat of ordered) {
      if (chat.botId === undefined || chat.botId === '') continue
      const list = map.get(chat.botId)
      if (list === undefined) map.set(chat.botId, [chat])
      else list.push(chat)
    }
    return map
  }, [ordered])

  const { groupMemberChatIds, groupedBotIds } = useMemo(() => {
    const chatIds = new Set<string>()
    const botIds = new Set<string>()
    for (const g of groups) {
      for (const m of g.members) {
        chatIds.add(m.chatId)
        const chat = chatsById.get(m.chatId)
        if (chat?.botId !== undefined) botIds.add(chat.botId)
      }
    }
    return { groupMemberChatIds: chatIds, groupedBotIds: botIds }
  }, [chatsById, groups])

  // D101-F purified sections (d100Enabled === true): ZERO chats with `ownerSessionId`!
  const ungroupedBots = useMemo(
    () => (d100Enabled ? bots.filter(b => !groupedBotIds.has(b.id)) : []),
    [bots, d100Enabled, groupedBotIds],
  )
  const quickDirectChats = useMemo(
    () => ownerlessOrdered.filter(chat =>
      isWorkbenchChat(chat)
      && chat.botId === undefined
      && !groupMemberChatIds.has(chat.chatId)
      && !isZombieQuickDirect(chat),
    ),
    [groupMemberChatIds, ownerlessOrdered],
  )
  const otherChats = useMemo(
    () => (d100Enabled
      ? ownerlessOrdered.filter(chat =>
          chat.botId === undefined
          && !groupMemberChatIds.has(chat.chatId)
          && (isZombieQuickDirect(chat) || chat.direct !== true),
        )
      : []),
    [d100Enabled, groupMemberChatIds, ownerlessOrdered],
  )
  const releasedChats = useMemo(
    () => (d100Enabled ? [] : ordered.filter(chat => chat.inFlight === undefined && !chat.active)),
    [d100Enabled, ordered],
  )

  const selectionStorageKey = d100Enabled ? WORKBENCH_SELECTION_STORAGE_KEY : MONITOR_SELECTION_STORAGE_KEY
  const [selection, setSelectionState] = useState<MainSelection | undefined>(() => readSavedMainSelection(selectionStorageKey))
  const setSelection = useCallback((next: MainSelection | undefined) => {
    setSelectionState(next)
    saveMainSelection(selectionStorageKey, next)
  }, [selectionStorageKey])
  useEffect(() => {
    if (typeof window === 'undefined' || !d100Enabled) return
    const onSelectBot = (event: Event): void => {
      const detail = (event as CustomEvent<MainSelection>).detail
      if (detail?.kind === 'bot' && typeof detail.botId === 'string') {
        setSelection(detail)
      }
    }
    window.addEventListener(WORKBENCH_SELECT_BOT_EVENT, onSelectBot)
    return () => { window.removeEventListener(WORKBENCH_SELECT_BOT_EVENT, onSelectBot) }
  }, [d100Enabled, setSelection])
  const [releasedOpen, setReleasedOpen] = useState(false)
  const [otherOpen, setOtherOpen] = useState(false)
  const [groupOpenOverrides, setGroupOpenOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [groupRailOverrides, setGroupRailOverrides] = useState<ReadonlyMap<string, boolean>>(() => readSavedGroupRailOpen())
  const [seenSeqByGroup, setSeenSeqByGroup] = useState<Readonly<Record<string, number>>>(() => readGroupSeenSeqs())
  const [unreadMembersByGroup, setUnreadMembersByGroup] = useState<Readonly<Record<string, number>>>(() => readGroupUnreadMemberCounts())
  const [memberSeenStore, setMemberSeenStore] = useState<GroupMemberSeenSeqs>(() => readGroupMemberSeenSeqs())
  const [directSeenStore, setDirectSeenStore] = useState<Readonly<Record<string, number>>>(() => readDirectBotSeenTurns())
  useEffect(() => subscribeGroupMemberSeenSeqs(setMemberSeenStore), [])
  useEffect(() => subscribeDirectBotSeenTurns(setDirectSeenStore), [])
  const [docVisible, setDocVisible] = useState<boolean>(() => (
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  ))
  useEffect(() => {
    if (typeof document === 'undefined') return
    const syncVis = (): void => { setDocVisible(document.visibilityState !== 'hidden') }
    syncVis()
    document.addEventListener('visibilitychange', syncVis)
    return () => { document.removeEventListener('visibilitychange', syncVis) }
  }, [])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onStorage = (e: StorageEvent): void => {
      if (e.key === GROUP_SEEN_SEQ_STORAGE_KEY) {
        setSeenSeqByGroup(parseGroupSeenSeqs(e.newValue))
      } else if (e.key === GROUP_UNREAD_MEMBERS_STORAGE_KEY) {
        setUnreadMembersByGroup(parseGroupUnreadMemberCounts(e.newValue))
      } else if (e.key === GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY) {
        setMemberSeenStore(parseGroupMemberSeenSeqs(e.newValue))
      } else if (e.key === DIRECT_BOT_SEEN_TURN_STORAGE_KEY) {
        setDirectSeenStore(parseDirectBotSeenTurns(e.newValue))
      }
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }, [])
  const handleSeenGroupReply = useCallback((groupId: string, seq: number) => {
    setSeenSeqByGroup(prev => {
      if ((prev[groupId] ?? 0) >= seq) return prev
      return writeGroupSeenSeq(groupId, seq)
    })
  }, [])
  const handleGroupUnreadMembersChange = useCallback((groupId: string, unreadCount: number) => {
    const normalized = Number.isSafeInteger(unreadCount) && unreadCount > 0 ? unreadCount : 0
    setUnreadMembersByGroup(prev => {
      if ((prev[groupId] ?? 0) === normalized) return prev
      return writeGroupUnreadMemberCount(groupId, normalized)
    })
  }, [])
  const [searchQuery, setSearchQuery] = useState('')
  const [searchActiveIndex, setSearchActiveIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [quickStarting, setQuickStarting] = useState(false)
  const [quickStartError, setQuickStartError] = useState<string | undefined>(undefined)
  const [botStarting, setBotStarting] = useState(false)

  // Modal states & trigger focus restoration (Rubric H + Round-2 #4/#9 + D178/D164 in-place quick-direct promotion).
  const [createBotModal, setCreateBotModal] = useState<{
    readonly open: boolean
    readonly forGroup?: PanelGroupRecord
    readonly initialName?: string
    readonly initialCwd?: string
  }>({ open: false })
  const [promotingQuickDirect, setPromotingQuickDirect] = useState<{
    readonly chat: PanelChat
    readonly forGroup?: PanelGroupRecord
  } | undefined>(undefined)
  const [createGroupOpen, setCreateGroupOpen] = useState(false)
  const [settingsBotId, setSettingsBotId] = useState<string | undefined>(undefined)
  const [settingsGroupId, setSettingsGroupId] = useState<string | undefined>(undefined)
  const [pendingJoinGroup, setPendingJoinGroup] = useState<{
    readonly groupId: string
    readonly groupName: string
    readonly botId: string
    readonly botName: string
    readonly chatId: string
  } | undefined>(undefined)
  const [joiningGroup, setJoiningGroup] = useState(false)
  const [previewFile, setPreviewFile] = useState<WorkbenchFilePreviewRequest | undefined>(undefined)
  const [optimisticRunningIds, setOptimisticRunningIds] = useState<readonly string[]>([])
  const [actionToast, setActionToast] = useState<string | undefined>(undefined)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showActionToast = useCallback((message: string) => {
    setActionToast(message)
    if (toastTimerRef.current !== undefined) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = undefined
      setActionToast(undefined)
    }, 4000)
  }, [])
  useEffect(() => () => {
    if (toastTimerRef.current !== undefined) clearTimeout(toastTimerRef.current)
  }, [])
  const modalTriggerRef = useRef<HTMLElement | null>(null)

  const captureFocusTrigger = useCallback((explicitTarget?: HTMLElement | null) => {
    if (explicitTarget !== undefined && explicitTarget !== null) {
      modalTriggerRef.current = explicitTarget
      return
    }
    const active = document.activeElement
    // R2-3 (#9): Portal menu items unmount before Modal closes — never store a doomed menuitem as focus target.
    if (active instanceof HTMLElement && active.closest('[role="menu"]') === null) {
      modalTriggerRef.current = active
      return
    }
    modalTriggerRef.current = document.querySelector<HTMLElement>('[data-workbench-new-trigger]')
  }, [])

  const restoreFocusTrigger = useCallback(() => {
    const target = modalTriggerRef.current
    modalTriggerRef.current = null
    if (target === null) return
    requestAnimationFrame(() => {
      if ((document.activeElement === null || document.activeElement === document.body) && document.contains(target)) {
        target.focus()
      }
    })
  }, [])

  const toggleReleased = useCallback(() => { setReleasedOpen(open => !open) }, [])
  const toggleOther = useCallback(() => { setOtherOpen(open => !open) }, [])
  const toggleGroup = useCallback((key: string, currentOpen: boolean) => {
    setGroupOpenOverrides((prev) => {
      const next = new Map(prev)
      next.set(key, !currentOpen)
      return next
    })
  }, [])
  const toggleGroupTree = useCallback((groupId: string, nextOpen: boolean) => {
    setGroupRailOverrides((prev) => {
      const next = new Map(prev)
      next.set(groupId, nextOpen)
      saveGroupRailOpen(next)
      return next
    })
  }, [])
  const [locateChatRequest, setLocateChatRequest] = useState<{ readonly groupId: string; readonly chatId: string; readonly nonce: number } | undefined>(undefined)
  const [decisionFocusNonce, setDecisionFocusNonce] = useState(0)
  const handleSelectGroup = useCallback((groupId: string) => {
    setSelection({ kind: 'group', groupId })
    const targetGroup = groupsRef.current.find(g => g.id === groupId)
    const pendingCount = targetGroup === undefined
      ? 0
      : (targetGroup.decisionCount ?? ((targetGroup.pendingHandoffCount ?? 0) + (targetGroup.blockedTaskCount ?? 0)))
    if (pendingCount > 0) {
      setDecisionFocusNonce(n => n + 1)
    }
  }, [])
  const handleSelectGroupMember = useCallback((groupId: string, member: ResolvedTreeMember) => {
    // S1 (D107): Focusing a member inside a Group opens Focus Direct View inside GroupRoomView
    // (keeping Shared Domain right rail + read-only Memory) instead of detaching into a separate private chat.
    if (groupRoomSourceFor !== undefined && workbench?.postGroupMessage !== undefined) {
      setSelection({ kind: 'group', groupId, focusChatId: member.chatId })
      return
    }
    if (member.botId !== undefined) {
      setSelection({ kind: 'bot', botId: member.botId, chatId: member.chatId, fromGroupId: groupId })
    } else {
      setSelection({ kind: 'chat', chatId: member.chatId, fromGroupId: groupId })
    }
  }, [groupRoomSourceFor, workbench?.postGroupMessage])
  const handleClickGroupAvatar = useCallback((groupId: string, member: ResolvedTreeMember) => {
    // 1.9.6 / D112: Unified 1-control-1-behavior — clicking any member (running, error, or idle) opens Focus Direct View.
    handleSelectGroupMember(groupId, member)
  }, [handleSelectGroupMember])
  const handleWorkbenchOpened = useCallback((chatId: string) => {
    setSelection({ kind: 'chat', chatId })
    setGroupOpenOverrides((prev) => {
      if (prev.get('workbench') === true || !prev.has('workbench')) return prev
      const next = new Map(prev)
      next.set('workbench', true)
      return next
    })
  }, [])
  const clearSelected = useCallback(() => { setSelection(undefined) }, [])

  // On-demand, per-owner cached session title lookup (D81): skipped entirely when d100Enabled === true (D101-F §5).
  const titleCacheRef = useRef<{ reader: typeof readSessionTitle; map: Map<string, string | undefined> }>({
    reader: readSessionTitle,
    map: new Map(),
  })
  const ownerTitles = useMemo(() => {
    if (d100Enabled) return EMPTY_OWNER_TITLES
    if (titleCacheRef.current.reader !== readSessionTitle) {
      titleCacheRef.current = { reader: readSessionTitle, map: new Map() }
    }
    const cache = titleCacheRef.current.map
    const resolved = new Map<string, string | undefined>()
    for (const group of ownerGroups) {
      const id = group.ownerSessionId
      if (id === undefined) continue
      if (cache.has(id)) {
        resolved.set(id, cache.get(id))
        continue
      }
      const title = readSessionTitle?.(id)
      if (cache.size >= SESSION_TITLE_CACHE_MAX) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(id, title)
      resolved.set(id, title)
    }
    return resolved
  }, [d100Enabled, ownerGroups, readSessionTitle])

  // D106: Detect duplicate Bot names so left rail surfaces short cwd ONLY when needed for disambiguation.
  const duplicateBotNames = useMemo<ReadonlySet<string>>(() => {
    const counts = new Map<string, number>()
    for (const bot of bots) {
      const key = bot.name.trim().toLowerCase()
      if (key === '') continue
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [key, count] of counts) {
      if (count > 1) dups.add(key)
    }
    return dups
  }, [bots])

  // Map each Bot to the groups it already belongs to (F04 / D106 single-group ownership + fork awareness).
  const groupsByBotId = useMemo(() => {
    const map = new Map<string, PanelGroupRecord[]>()
    for (const g of groups) {
      for (const m of g.members) {
        const chat = chatsById.get(m.chatId)
        if (chat?.botId === undefined) continue
        const list = map.get(chat.botId)
        if (list === undefined) map.set(chat.botId, [g])
        else if (!list.some(existing => existing.id === g.id)) list.push(g)
      }
    }
    return map
  }, [chatsById, groups])

  const resolveOwnerSessionLabel = useCallback((ownerSessionId: string): string => {
    const title = ownerTitles.get(ownerSessionId) ?? readSessionTitle?.(ownerSessionId)?.trim()
    if (title !== undefined && title !== '') return title
    return shortOwner(ownerSessionId) ?? ownerSessionId
  }, [ownerTitles, readSessionTitle])

  // D101-B §5.3 + F04 / D192B ② + 2.3.1: List ALL Bots (zero bare `chat-*` direct chats), including owner-bound promoted Bots.
  const eligibleGroupCandidates = useMemo<readonly EligibleGroupCandidate[]>(() => {
    const result: EligibleGroupCandidate[] = []
    for (const bot of bots) {
      const botChats = chatsByBotId.get(bot.id) ?? []
      const primary = botChats[0]
      if (primary === undefined) continue
      const isOwnerBound = primary.ownerSessionId !== undefined && primary.ownerSessionId !== ''
      if (!isOwnerBound && !isWorkbenchChat(primary)) continue
      const inGroups = groupsByBotId.get(bot.id) ?? []
      // When `addGroupBot` is unavailable (legacy mock fixtures), fall back to ungrouped-only.
      if (inGroups.length > 0 && workbench?.addGroupBot === undefined) continue
      const ungroupedChats = botChats.filter(c => c.groupId === undefined && (isWorkbenchChat(c) || c.botId !== undefined))
      const primaryUngrouped = ungroupedChats[0]
      const ownerId = primaryUngrouped?.ownerSessionId ?? primary.ownerSessionId
      const ownerSessionLabel = ownerId !== undefined && ownerId !== '' ? resolveOwnerSessionLabel(ownerId) : undefined
      result.push({
        chatId: primary.chatId,
        name: bot.name,
        cwd: primary.cwd,
        ...(primary.backendDisplay === undefined ? {} : { backendDisplay: primary.backendDisplay }),
        botId: bot.id,
        ...(inGroups.length > 0 ? { otherGroupNames: inGroups.map(g => g.name) } : {}),
        ...(inGroups.length === 0 ? {
          running: primaryUngrouped?.inFlight !== undefined,
          hasExistingSession: primaryUngrouped !== undefined,
          ...(ownerSessionLabel === undefined ? {} : { ownerSessionLabel }),
        } : {}),
      })
    }
    return result
  }, [bots, chatsByBotId, groupsByBotId, resolveOwnerSessionLabel, workbench?.addGroupBot])

  // D101-B §5.3: Non-zombie ungrouped quick-direct chats offered as "Convert to Bot & add".
  const convertibleQuickDirects = useMemo<readonly ConvertibleQuickDirect[]>(() => {
    const out: ConvertibleQuickDirect[] = []
    for (const chat of quickDirectChats) {
      const hasContent = (chat.turnCount ?? 0) > 0
        || (chat.label !== undefined && chat.label.trim() !== '')
        || (chat.title !== undefined && chat.title.trim() !== '')
      if (!hasContent) continue
      out.push({ chatId: chat.chatId, name: monitorChatName(chat), cwd: chat.cwd })
    }
    return out
  }, [quickDirectChats])

  // Resolve effective active selection (Group > Bot > Chat fallback; never auto-select owned chats in D100 mode).
  const activeSelection = useMemo<MainSelection | undefined>(() => {
    if (selection?.kind === 'group') {
      const matchedGroup = groups.find(g => g.id === selection.groupId)
      if (matchedGroup !== undefined) {
        if (
          selection.focusChatId !== undefined
          && !matchedGroup.members.some(m => m.chatId === selection.focusChatId)
          && chatsById.get(selection.focusChatId)?.groupId !== matchedGroup.id
        ) {
          return { kind: 'group', groupId: matchedGroup.id }
        }
        return selection
      }
    } else if (selection?.kind === 'bot') {
      if (botsById.has(selection.botId)) {
        const botList = chatsByBotId.get(selection.botId) ?? []
        const fromGroupId = selection.fromGroupId !== undefined && groups.some(g => g.id === selection.fromGroupId)
          ? selection.fromGroupId
          : undefined
        // D103 Node 11/12: Opening a Bot from a Group MUST resolve its group-dedicated session (`groupId === fromGroupId`);
        // opening a Bot outside a group prefers its private (`groupId === undefined`) session.
        const explicitChat = selection.chatId !== undefined ? botList.find(c => c.chatId === selection.chatId) : undefined
        const chatId = fromGroupId !== undefined
          ? (explicitChat?.groupId === fromGroupId
              ? explicitChat.chatId
              : (botList.find(c => c.groupId === fromGroupId)?.chatId ?? explicitChat?.chatId ?? botList[0]?.chatId))
          : (explicitChat?.chatId ?? botList.find(c => c.groupId === undefined)?.chatId ?? botList[0]?.chatId)
        return {
          kind: 'bot',
          botId: selection.botId,
          ...(chatId === undefined ? {} : { chatId }),
          ...(fromGroupId === undefined ? {} : { fromGroupId }),
        }
      }
    } else if (selection?.kind === 'chat') {
      const chat = chatsById.get(selection.chatId)
      const isKnownBotChat = chat !== undefined && chat.botId !== undefined && botsById.has(chat.botId)
      if (chat !== undefined && (!d100Enabled || isKnownBotChat || chat.ownerSessionId === undefined || chat.ownerSessionId.trim() === '')) {
        const fromGroupId = selection.fromGroupId !== undefined && groups.some(g => g.id === selection.fromGroupId)
          ? selection.fromGroupId
          : undefined
        if (d100Enabled && isKnownBotChat && chat.botId !== undefined) {
          return {
            kind: 'bot',
            botId: chat.botId,
            chatId: chat.chatId,
            ...(fromGroupId === undefined ? {} : { fromGroupId }),
          }
        }
        return fromGroupId === undefined ? { kind: 'chat', chatId: selection.chatId } : { kind: 'chat', chatId: selection.chatId, fromGroupId }
      }
    }
    if (d100Enabled) {
      if (groups[0] !== undefined) return { kind: 'group', groupId: groups[0].id }
      if (bots[0] !== undefined) {
        const firstChat = chatsByBotId.get(bots[0].id)?.[0]
        return { kind: 'bot', botId: bots[0].id, ...(firstChat === undefined ? {} : { chatId: firstChat.chatId }) }
      }
      if (quickDirectChats[0] !== undefined) return { kind: 'chat', chatId: quickDirectChats[0].chatId }
      if (otherChats[0] !== undefined) return { kind: 'chat', chatId: otherChats[0].chatId }
      return undefined
    }
    const defaultChat = ownerGroups[0]?.chats[0] ?? releasedChats[0]
    return defaultChat === undefined ? undefined : { kind: 'chat', chatId: defaultChat.chatId }
  }, [bots, botsById, chatsByBotId, chatsById, d100Enabled, groups, otherChats, ownerGroups, quickDirectChats, releasedChats, selection])

  const selectedGroup = activeSelection?.kind === 'group' ? groups.find(g => g.id === activeSelection.groupId) : undefined
  const selectedBot = activeSelection?.kind === 'bot' ? botsById.get(activeSelection.botId) : undefined
  const activeGroupRoomSource = selectedGroup !== undefined && groupRoomSourceFor !== undefined && workbench?.postGroupMessage !== undefined
    ? groupRoomSourceFor(selectedGroup.id)
    : undefined
  const hasRightPane = activeGroupRoomSource?.domain !== undefined

  // D195: Resizable three-column workbench layout (left rail | center conversation | right shared domain).
  const monitorRootRef = useRef<HTMLElement>(null)
  const [paneViewport, setPaneViewport] = useState<{ readonly width: number; readonly clearance: number }>({ width: 0, clearance: 0 })
  const [leftPanePref, setLeftPanePref] = useState<number | undefined>(() =>
    readStoredPaneWidth(LEFT_PANE_STORAGE_KEY, LEFT_PANE_MIN, LEFT_PANE_MAX),
  )
  const [rightPanePref, setRightPanePref] = useState<number | undefined>(() =>
    readStoredPaneWidth(RIGHT_PANE_STORAGE_KEY, RIGHT_PANE_MIN, RIGHT_PANE_MAX),
  )
  useEffect(() => {
    const el = monitorRootRef.current
    if (el === null) return
    let raf: number | null = null
    let disposed = false
    const measure = (): void => {
      const width = Math.round(el.getBoundingClientRect().width)
      let clearance = 0
      try {
        const raw = getComputedStyle(el).getPropertyValue('--dsh-frame-leading-clearance').trim()
        const parsed = Number.parseFloat(raw)
        if (Number.isFinite(parsed) && parsed > 0) clearance = Math.round(parsed)
      } catch {
        // Ignore unavailable computed style in synthetic test environments.
      }
      setPaneViewport(prev => (prev.width === width && prev.clearance === clearance ? prev : { width, clearance }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (disposed || raf !== null) return
      raf = requestAnimationFrame(() => {
        raf = null
        if (!disposed) measure()
      })
    })
    ro.observe(el)
    return () => {
      disposed = true
      ro.disconnect()
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [])

  const paneLayout = useMemo(() => resolveWorkbenchPanes({
    viewportWidth: paneViewport.width,
    leadingClearance: paneViewport.clearance,
    leftPref: leftPanePref,
    rightPref: rightPanePref,
    hasRightPane,
  }), [hasRightPane, leftPanePref, paneViewport.clearance, paneViewport.width, rightPanePref])

  const effectiveRightForLeftCeiling = paneLayout.rightWidth
    ?? (paneLayout.rightCompact ? RIGHT_PANE_DEFAULT_COMPACT_WIDTH : 288)
  const leftPaneMax = maxLeftPaneWidthForViewport(
    paneViewport.width,
    paneViewport.clearance,
    hasRightPane,
    effectiveRightForLeftCeiling,
  )
  const rightPaneMax = maxRightPaneWidthForViewport(
    paneViewport.width,
    paneViewport.clearance,
    paneLayout.leftBaseWidth,
  )

  // D196 L1: Start drag from the resolved `paneLayout.leftBaseWidth` (never outer `getBoundingClientRect`, which adds 0.5px border drift).
  const handleLeftPaneDragStart = useCallback((): number => paneLayout.leftBaseWidth, [paneLayout.leftBaseWidth])
  const handleLeftPaneDragMove = useCallback((startWidth: number, dx: number) => {
    setLeftPanePref(clampPaneWidth(startWidth + dx, LEFT_PANE_MIN, leftPaneMax))
  }, [leftPaneMax])
  const handleLeftPaneDragEnd = useCallback((startWidth: number, dx: number) => {
    const next = clampPaneWidth(startWidth + dx, LEFT_PANE_MIN, leftPaneMax)
    setLeftPanePref(next)
    writeStoredPaneWidth(LEFT_PANE_STORAGE_KEY, next)
  }, [leftPaneMax])
  const handleLeftPaneStep = useCallback((deltaPx: number) => {
    const next = clampPaneWidth(paneLayout.leftBaseWidth + deltaPx, LEFT_PANE_MIN, leftPaneMax)
    setLeftPanePref(next)
    writeStoredPaneWidth(LEFT_PANE_STORAGE_KEY, next)
  }, [leftPaneMax, paneLayout.leftBaseWidth])
  const handleLeftPaneReset = useCallback(() => {
    setLeftPanePref(undefined)
    writeStoredPaneWidth(LEFT_PANE_STORAGE_KEY, undefined)
  }, [])

  const handleRightPaneDragMove = useCallback((startWidth: number, dx: number) => {
    setRightPanePref(clampPaneWidth(startWidth - dx, RIGHT_PANE_MIN, rightPaneMax))
  }, [rightPaneMax])
  const handleRightPaneDragEnd = useCallback((startWidth: number, dx: number) => {
    const next = clampPaneWidth(startWidth - dx, RIGHT_PANE_MIN, rightPaneMax)
    setRightPanePref(next)
    writeStoredPaneWidth(RIGHT_PANE_STORAGE_KEY, next)
  }, [rightPaneMax])
  const handleRightPaneStep = useCallback((startWidth: number, deltaPx: number) => {
    const next = clampPaneWidth(startWidth + deltaPx, RIGHT_PANE_MIN, rightPaneMax)
    setRightPanePref(next)
    writeStoredPaneWidth(RIGHT_PANE_STORAGE_KEY, next)
  }, [rightPaneMax])
  const handleRightPaneReset = useCallback(() => {
    setRightPanePref(undefined)
    writeStoredPaneWidth(RIGHT_PANE_STORAGE_KEY, undefined)
  }, [])

  // Clean up a stale persisted selection only after both chats and workbench state finish loading,
  // so transient loading snapshots never wipe the user's remembered group/bot on remount.
  const dataReady = snapshot.status === 'ready' && (!d100Enabled || wbSnap.status === 'ready')
  useEffect(() => {
    if (!dataReady || selection === undefined) return
    const exists = selection.kind === 'group'
      ? groups.some(g => g.id === selection.groupId)
      : selection.kind === 'bot'
        ? botsById.has(selection.botId)
        : (() => {
            const chat = chatsById.get(selection.chatId)
            const isKnownBotChat = chat !== undefined && chat.botId !== undefined && botsById.has(chat.botId)
            return chat !== undefined && (!d100Enabled || isKnownBotChat || chat.ownerSessionId === undefined || chat.ownerSessionId.trim() === '')
          })()
    if (!exists) {
      saveMainSelection(selectionStorageKey, activeSelection)
    }
  }, [activeSelection, botsById, chatsById, d100Enabled, dataReady, groups, selection, selectionStorageKey])
  const selectedFromGroupId = activeSelection?.kind === 'bot' || activeSelection?.kind === 'chat'
    ? activeSelection.fromGroupId
    : undefined
  const selectedFromGroup = selectedFromGroupId !== undefined ? groups.find(g => g.id === selectedFromGroupId) : undefined
  const selectedChatId = activeSelection?.kind === 'chat'
    ? activeSelection.chatId
    : activeSelection?.kind === 'bot'
      ? activeSelection.chatId
      : undefined
  const selected = selectedChatId !== undefined ? chatsById.get(selectedChatId) : undefined
  // D178: Promoted owner-bound Bots belong to the workbench, so include `botId`-bound chats in running counts & anchor.
  const workbenchOrdered = useMemo(
    () => (d100Enabled
      ? ordered.filter(c => c.ownerSessionId === undefined || c.ownerSessionId.trim() === '' || (c.botId !== undefined && c.botId !== '' && botsById.has(c.botId)))
      : ordered),
    [botsById, d100Enabled, ordered],
  )
  const optimisticOnlyRunning = optimisticRunningIds.filter(id => chatsById.get(id)?.inFlight === undefined).length
  const runningCount = workbenchOrdered.filter(chat => chat.inFlight !== undefined).length + optimisticOnlyRunning
  const totalCount = d100Enabled ? bots.length : ownerlessOrdered.length
  const now = snapshot.fetchedAt ?? 0

  // D137: Global running Bot anchor items (current group -> other groups -> ungrouped direct).
  const runningAnchorItems = useMemo<readonly RunningBotAnchorItem[]>(() => {
    if (!d100Enabled) return []
    const groupByMemberChat = new Map<string, PanelGroupRecord>()
    const groupById = new Map<string, PanelGroupRecord>()
    for (const g of groups) {
      groupById.set(g.id, g)
      for (const m of g.members) {
        groupByMemberChat.set(m.chatId, g)
      }
    }
    const out: RunningBotAnchorItem[] = []
    for (const chat of workbenchOrdered) {
      const inf = chat.inFlight
      if (inf === undefined) continue
      const memberGroup = groupByMemberChat.get(chat.chatId)
      const resolvedGroupId = inf.groupId ?? chat.groupId ?? memberGroup?.id
      const resolvedGroupName = (resolvedGroupId !== undefined ? groupById.get(resolvedGroupId)?.name : undefined)
        ?? chat.groupName
        ?? memberGroup?.name
      const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
      const name = bot?.name ?? chat.label ?? shortChatId(chat.chatId)
      out.push({
        chatId: chat.chatId,
        ...(chat.botId !== undefined ? { botId: chat.botId } : {}),
        name,
        ...(bot?.avatar !== undefined ? { avatar: bot.avatar } : {}),
        ...(resolvedGroupId !== undefined ? { groupId: resolvedGroupId } : {}),
        ...(resolvedGroupName !== undefined ? { groupName: resolvedGroupName } : {}),
        ...(inf.phase !== undefined ? { phase: inf.phase } : {}),
        startedAt: inf.startedAt,
        lastActivityAt: inf.lastActivityAt ?? inf.startedAt,
      })
    }
    return out
  }, [botsById, d100Enabled, groups, workbenchOrdered])

  // D211: Clicking a running Bot in the bottom-right anchor enters its direct chat (Focus Direct in group)
  // directly, matching completed items so users can immediately inspect live progress or steer/stop in place.
  const handleSelectRunningAnchor = useCallback((item: RunningBotAnchorItem) => {
    if (item.groupId !== undefined && groupRoomSourceFor !== undefined && workbench?.postGroupMessage !== undefined) {
      setSelection({ kind: 'group', groupId: item.groupId, focusChatId: item.chatId })
      return
    }
    if (item.botId !== undefined) {
      setSelection({ kind: 'bot', botId: item.botId, chatId: item.chatId })
    } else {
      setSelection({ kind: 'chat', chatId: item.chatId })
    }
  }, [groupRoomSourceFor, workbench?.postGroupMessage])

  // D211: One-time legacy watermark init for groups (with host per-member projection or 0 replies)
  // and ungrouped direct Bots so upgrading never floods historical replies into the bottom-right anchor.
  useEffect(() => {
    if (!d100Enabled || !dataReady) return
    const groupUpdates: Record<string, Record<string, number>> = {}
    for (const g of groups) {
      if (memberSeenStore[g.id] !== undefined) continue
      const hasPerMemberProj = g.members.some(m => m.latestCompletedReplySeq !== undefined)
      if (!hasPerMemberProj && (g.latestReplySeq ?? 0) > 0) continue
      const groupSeen = seenSeqByGroup[g.id] ?? 0
      const init: Record<string, number> = {}
      if (groupSeen > 0) {
        for (const m of g.members) {
          if (m.latestCompletedReplySeq !== undefined && m.latestCompletedReplySeq <= groupSeen) {
            init[m.chatId] = groupSeen
          }
        }
      } else {
        for (const m of g.members) {
          if (m.latestCompletedReplySeq !== undefined && m.latestCompletedReplySeq > 0) {
            init[m.chatId] = m.latestCompletedReplySeq
          }
        }
      }
      groupUpdates[g.id] = init
    }
    if (Object.keys(groupUpdates).length > 0) {
      setMemberSeenStore(writeGroupMemberSeenSeqsBatch(groupUpdates))
    }

    const directUpdates: Record<string, number> = {}
    for (const chat of workbenchOrdered) {
      if (groupMemberChatIds.has(chat.chatId)) continue
      if (chat.botId === undefined && chat.direct !== true) continue
      if (directSeenStore[chat.chatId] !== undefined) continue
      directUpdates[chat.chatId] = chat.turnCount ?? 0
    }
    if (Object.keys(directUpdates).length > 0) {
      setDirectSeenStore(writeDirectBotSeenTurns(directUpdates))
    }
  }, [d100Enabled, dataReady, directSeenStore, groupMemberChatIds, groups, memberSeenStore, seenSeqByGroup, workbenchOrdered])

  const syncGroupUnreadAfterMemberSeen = useCallback((nextStore: GroupMemberSeenSeqs, affectedGroupIds: readonly string[]) => {
    for (const gid of affectedGroupIds) {
      const grp = groups.find(g => g.id === gid)
      if (grp === undefined) continue
      const hasPerMemberProj = grp.members.some(m => m.latestCompletedReplySeq !== undefined)
      if (!hasPerMemberProj) continue
      const gMap = nextStore[gid] ?? {}
      let remaining = 0
      for (const m of grp.members) {
        const seq = m.latestCompletedReplySeq ?? 0
        if (seq <= 0) continue
        if (chatsById.get(m.chatId)?.inFlight !== undefined) continue
        if (seq > (gMap[m.chatId] ?? 0)) remaining += 1
      }
      handleGroupUnreadMembersChange(gid, remaining)
      if (remaining === 0 && (grp.latestReplySeq ?? 0) > 0) {
        handleSeenGroupReply(gid, grp.latestReplySeq!)
      }
    }
  }, [chatsById, groups, handleGroupUnreadMembersChange, handleSeenGroupReply])

  const handleMarkMemberReplyViewed = useCallback((groupId: string, chatId: string, seq: number) => {
    if (!Number.isSafeInteger(seq) || seq <= 0) return
    const nextStore = writeGroupMemberSeenSeqs(groupId, { [chatId]: seq })
    setMemberSeenStore(nextStore)
    syncGroupUnreadAfterMemberSeen(nextStore, [groupId])
  }, [syncGroupUnreadAfterMemberSeen])

  const handleMarkDirectBotViewed = useCallback((chatId: string, turnCount: number) => {
    if (!Number.isSafeInteger(turnCount) || turnCount <= 0) return
    setDirectSeenStore(writeDirectBotSeenTurns({ [chatId]: turnCount }))
  }, [])

  // D211: Actively viewing a Bot's Focus Direct or standalone direct chat counts as explicitly viewed.
  useEffect(() => {
    if (!d100Enabled || !panelActive || !docVisible) return
    if (activeSelection?.kind === 'group' && activeSelection.focusChatId !== undefined && selectedGroup !== undefined) {
      const focused = selectedGroup.members.find(m => m.chatId === activeSelection.focusChatId)
      const seq = focused?.latestCompletedReplySeq ?? 0
      if (focused !== undefined && seq > (memberSeenStore[selectedGroup.id]?.[focused.chatId] ?? 0)) {
        handleMarkMemberReplyViewed(selectedGroup.id, focused.chatId, seq)
      }
      return
    }
    if ((activeSelection?.kind === 'bot' || activeSelection?.kind === 'chat') && selected !== undefined) {
      if (!groupMemberChatIds.has(selected.chatId)) {
        const turns = selected.turnCount ?? 0
        if (turns > 0 && turns > (directSeenStore[selected.chatId] ?? 0)) {
          handleMarkDirectBotViewed(selected.chatId, turns)
        }
      }
    }
  }, [activeSelection, d100Enabled, directSeenStore, docVisible, groupMemberChatIds, handleMarkDirectBotViewed, handleMarkMemberReplyViewed, memberSeenStore, panelActive, selected, selectedGroup])

  // D211: Global unread-completed Bots awaiting explicit review (group members + ungrouped direct Bots).
  const completedAnchorItems = useMemo<readonly CompletedBotAnchorItem[]>(() => {
    if (!d100Enabled) return []
    const optimisticSet = new Set(optimisticRunningIds)
    const out: CompletedBotAnchorItem[] = []
    for (const g of groups) {
      const gMap = memberSeenStore[g.id]
      const groupSeenFallback = seenSeqByGroup[g.id] ?? 0
      for (const m of g.members) {
        const seq = m.latestCompletedReplySeq ?? 0
        if (seq <= 0) continue
        const chat = chatsById.get(m.chatId)
        if (chat?.inFlight !== undefined || optimisticSet.has(m.chatId)) continue
        const seenSeq = gMap !== undefined
          ? (gMap[m.chatId] ?? 0)
          : (groupSeenFallback > 0 ? groupSeenFallback : seq)
        if (seq <= seenSeq) continue
        if (
          panelActive && docVisible
          && activeSelection?.kind === 'group'
          && activeSelection.groupId === g.id
          && activeSelection.focusChatId === m.chatId
        ) continue
        const bot = chat?.botId !== undefined ? botsById.get(chat.botId) : undefined
        const name = m.displayName ?? bot?.name ?? chat?.label ?? shortChatId(m.chatId)
        out.push({
          chatId: m.chatId,
          ...(chat?.botId !== undefined ? { botId: chat.botId } : {}),
          name,
          ...(bot?.avatar !== undefined ? { avatar: bot.avatar } : {}),
          groupId: g.id,
          groupName: g.name,
          completedSeq: seq,
          completedAt: m.latestCompletedReplyAt ?? chat?.lastActive ?? g.updatedAt,
        })
      }
    }
    for (const chat of workbenchOrdered) {
      if (groupMemberChatIds.has(chat.chatId)) continue
      if (chat.botId === undefined && chat.direct !== true) continue
      if (chat.inFlight !== undefined || optimisticSet.has(chat.chatId)) continue
      if (chat.attention === 'error') continue
      const turns = chat.turnCount ?? 0
      if (turns <= 0) continue
      const seenTurns = directSeenStore[chat.chatId] ?? turns
      if (turns <= seenTurns) continue
      if (
        panelActive && docVisible
        && (activeSelection?.kind === 'bot' || activeSelection?.kind === 'chat')
        && activeSelection.chatId === chat.chatId
      ) continue
      const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
      const name = bot?.name ?? chat.label ?? shortChatId(chat.chatId)
      out.push({
        chatId: chat.chatId,
        ...(chat.botId !== undefined ? { botId: chat.botId } : {}),
        name,
        ...(bot?.avatar !== undefined ? { avatar: bot.avatar } : {}),
        completedTurnCount: turns,
        completedAt: chat.lastActive,
      })
    }
    return out
  }, [activeSelection, botsById, chatsById, d100Enabled, directSeenStore, docVisible, groupMemberChatIds, groups, memberSeenStore, optimisticRunningIds, panelActive, seenSeqByGroup, workbenchOrdered])

  const unreadCompletedCountByGroup = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of completedAnchorItems) {
      if (item.groupId !== undefined) {
        counts.set(item.groupId, (counts.get(item.groupId) ?? 0) + 1)
      }
    }
    return counts
  }, [completedAnchorItems])

  // D211: Clicking a completed Bot in the bottom-right anchor enters its direct chat (Focus Direct in group) and marks it viewed.
  const handleSelectCompletedAnchor = useCallback((item: CompletedBotAnchorItem) => {
    if (item.groupId !== undefined && item.completedSeq !== undefined) {
      handleMarkMemberReplyViewed(item.groupId, item.chatId, item.completedSeq)
      setSelection({ kind: 'group', groupId: item.groupId, focusChatId: item.chatId })
      return
    }
    if (item.completedTurnCount !== undefined) {
      handleMarkDirectBotViewed(item.chatId, item.completedTurnCount)
    }
    if (item.botId !== undefined) {
      setSelection({ kind: 'bot', botId: item.botId, chatId: item.chatId })
    } else {
      setSelection({ kind: 'chat', chatId: item.chatId })
    }
  }, [handleMarkDirectBotViewed, handleMarkMemberReplyViewed, setSelection])

  const handleDismissCompletedAnchor = useCallback((item: CompletedBotAnchorItem) => {
    if (item.groupId !== undefined && item.completedSeq !== undefined) {
      handleMarkMemberReplyViewed(item.groupId, item.chatId, item.completedSeq)
    } else if (item.completedTurnCount !== undefined) {
      handleMarkDirectBotViewed(item.chatId, item.completedTurnCount)
    }
  }, [handleMarkDirectBotViewed, handleMarkMemberReplyViewed])

  const handleDismissAllCompletedAnchor = useCallback(() => {
    const groupBatch: Record<string, Record<string, number>> = {}
    const directBatch: Record<string, number> = {}
    for (const item of completedAnchorItems) {
      if (item.groupId !== undefined && item.completedSeq !== undefined) {
        const g = groupBatch[item.groupId] ?? (groupBatch[item.groupId] = {})
        g[item.chatId] = Math.max(g[item.chatId] ?? 0, item.completedSeq)
      } else if (item.completedTurnCount !== undefined) {
        directBatch[item.chatId] = Math.max(directBatch[item.chatId] ?? 0, item.completedTurnCount)
      }
    }
    const groupIds = Object.keys(groupBatch)
    if (groupIds.length > 0) {
      const nextStore = writeGroupMemberSeenSeqsBatch(groupBatch)
      setMemberSeenStore(nextStore)
      syncGroupUnreadAfterMemberSeen(nextStore, groupIds)
    }
    if (Object.keys(directBatch).length > 0) {
      setDirectSeenStore(writeDirectBotSeenTurns(directBatch))
    }
  }, [completedAnchorItems, syncGroupUnreadAfterMemberSeen])

  const runningAnchorNode = d100Enabled && (runningAnchorItems.length > 0 || completedAnchorItems.length > 0) ? (
    <RunningBotAnchor
      items={runningAnchorItems}
      completedItems={completedAnchorItems}
      currentGroupId={selectedGroup?.id}
      tabVisible={panelActive}
      onSelect={handleSelectRunningAnchor}
      onSelectCompleted={handleSelectCompletedAnchor}
      onDismissCompleted={handleDismissCompletedAnchor}
      onDismissAllCompleted={handleDismissAllCompletedAnchor}
      t={t}
    />
  ) : undefined

  // Resolve D101-F group tree rows with pure substring case-insensitive search (zero regex ReDoS).
  const queryLower = searchQuery.trim().toLowerCase()
  const searching = d100Enabled && queryLower !== ''

  const resolvedGroupTrees = useMemo(() => {
    if (!d100Enabled) return []
    const out: {
      readonly group: PanelGroupRecord
      readonly members: readonly ResolvedTreeMember[]
      readonly totalMemberCount: number
      readonly runningCount: number
      readonly dotState: ReturnType<typeof chatDotState>
      readonly expanded: boolean
    }[] = []
    for (const group of groups) {
      const allMembers: ResolvedTreeMember[] = []
      let gRunning = 0
      let gError = 0
      let gActive = 0
      for (const m of group.members) {
        const chat = chatsById.get(m.chatId)
        if (chat === undefined) continue
        const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
        const running = chat.inFlight !== undefined
        const stuck = chat.inFlight?.stuck === true
        const ackError = m.errorAcknowledged === true && !running && !stuck
        const hasError = !ackError && isErrorChat(chat)
        if (running) gRunning += 1
        else if (hasError) gError += 1
        if (chat.active) gActive += 1
        const memberModel = chat.currentModel ?? bot?.model
        const memberEffort = chat.currentEffort ?? bot?.effort
        allMembers.push({
          chatId: chat.chatId,
          ...(chat.botId === undefined ? {} : { botId: chat.botId }),
          ...(bot?.avatar === undefined ? {} : { avatar: bot.avatar }),
          displayName: m.displayName ?? bot?.name ?? monitorChatName(chat),
          cwd: chat.cwd,
          purpose: bot?.purpose ?? '',
          ...(memberModel === undefined ? {} : { model: memberModel }),
          ...(memberEffort === undefined ? {} : { effort: memberEffort }),
          isHost: group.hostChatId === chat.chatId,
          dotState: ackError ? (chat.active ? 'done' : 'idle') : chatDotState(chat),
          running,
          stuck,
          hasError,
        })
      }
      const groupMatches = !searching
        || includesFold(group.name, queryLower)
        || includesFold(group.defaultCwd, queryLower)
      const visibleMembers = groupMatches
        ? allMembers
        : allMembers.filter(m =>
            includesFold(m.displayName, queryLower)
            || includesFold(m.cwd, queryLower)
            || includesFold(m.purpose, queryLower),
          )
      if (searching && !groupMatches && visibleMembers.length === 0) continue

      const blockedTaskCount = group.blockedTaskCount ?? 0
      const decisionCount = group.decisionCount ?? ((group.pendingHandoffCount ?? 0) + blockedTaskCount)
      const attentionCount = group.attentionCount ?? 0
      // D116 Block C: Running blue & Tier-2 attention/error red live in `dotState`; Tier-1 amber lives in its own dedicated pill.
      const dotState: ReturnType<typeof chatDotState> = gRunning > 0
        ? 'ongoing'
        : (gError > 0 || attentionCount > 0)
          ? 'error'
          : gActive > 0
            ? 'done'
            : 'idle'

      // D101-F / D116 default expand rule: selected group, running/error/attention/decision group expands; all-idle collapses.
      const containsSelectedBot = selectedBot !== undefined && allMembers.some(m => m.botId === selectedBot.id)
      const defaultExpanded = selectedGroup?.id === group.id
        || selectedFromGroupId === group.id
        || containsSelectedBot
        || gRunning > 0
        || gError > 0
        || attentionCount > 0
        || decisionCount > 0
      const expanded = searching
        ? true
        : (groupRailOverrides.get(group.id) ?? defaultExpanded)

      out.push({
        group,
        members: visibleMembers,
        totalMemberCount: allMembers.length,
        runningCount: gRunning,
        dotState,
        expanded,
      })
    }
    return out
  }, [botsById, chatsById, d100Enabled, groupRailOverrides, groups, queryLower, searching, selectedFromGroupId, selectedGroup?.id])

  const filteredUngroupedBots = useMemo(() => {
    if (!searching) return ungroupedBots
    return ungroupedBots.filter(bot => {
      const primary = chatsByBotId.get(bot.id)?.[0]
      const cwd = primary?.cwd ?? bot.defaultCwd
      return includesFold(bot.name, queryLower) || includesFold(bot.purpose, queryLower) || includesFold(cwd, queryLower)
    })
  }, [chatsByBotId, queryLower, searching, ungroupedBots])

  const filteredQuickDirectChats = useMemo(() => {
    if (!searching) return quickDirectChats
    return quickDirectChats.filter(chat =>
      includesFold(monitorChatName(chat), queryLower) || includesFold(chat.cwd, queryLower),
    )
  }, [queryLower, quickDirectChats, searching])

  const filteredOtherChats = useMemo(() => {
    if (!searching) return otherChats
    return otherChats.filter(chat =>
      includesFold(monitorChatName(chat), queryLower) || includesFold(chat.cwd, queryLower),
    )
  }, [otherChats, queryLower, searching])

  // Flat list of search matches for ↑/↓ + Enter keyboard navigation from search bar (D101-F §3).
  const searchMatches = useMemo<readonly MainSelection[]>(() => {
    if (!searching) return []
    const hits: MainSelection[] = []
    for (const item of resolvedGroupTrees) {
      hits.push({ kind: 'group', groupId: item.group.id })
      for (const m of item.members) {
        if (groupRoomSourceFor !== undefined && workbench?.postGroupMessage !== undefined) {
          hits.push({ kind: 'group', groupId: item.group.id, focusChatId: m.chatId })
        } else if (m.botId !== undefined) {
          hits.push({ kind: 'bot', botId: m.botId, chatId: m.chatId, fromGroupId: item.group.id })
        } else {
          hits.push({ kind: 'chat', chatId: m.chatId, fromGroupId: item.group.id })
        }
      }
    }
    for (const bot of filteredUngroupedBots) {
      const primary = chatsByBotId.get(bot.id)?.[0]
      hits.push({ kind: 'bot', botId: bot.id, ...(primary === undefined ? {} : { chatId: primary.chatId }) })
    }
    for (const chat of filteredQuickDirectChats) hits.push({ kind: 'chat', chatId: chat.chatId })
    for (const chat of filteredOtherChats) hits.push({ kind: 'chat', chatId: chat.chatId })
    return hits
  }, [chatsByBotId, filteredOtherChats, filteredQuickDirectChats, filteredUngroupedBots, resolvedGroupTrees, searching])

  useEffect(() => { setSearchActiveIndex(0) }, [queryLower])

  const handleRootKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!d100Enabled) return
    const key = e.key
    const modK = (e.metaKey || e.ctrlKey) && key.toLowerCase() === 'k'
    if (modK || (key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditableElement(e.target))) {
      e.preventDefault()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
  }, [d100Enabled])

  const renderRow = (chat: PanelChat, showOwner: boolean): ReactNode => {
    const isSelected = selected?.chatId === chat.chatId && selectedGroup === undefined
    const owner = showOwner ? shortOwner(chat.ownerSessionId) : undefined
    const teamLabel = chat.team !== undefined && chat.team !== 'default' ? chat.team : undefined
    const directCwd = chat.direct === true && chat.cwd !== '' ? shortenDisplayPath(chat.cwd) : undefined
    return (
      <li key={chat.chatId}>
        <button
          type="button"
          data-monitor-chat={chat.chatId}
          data-running={chat.inFlight !== undefined ? '' : undefined}
          aria-current={isSelected ? 'true' : undefined}
          style={{ ...styles.rowButton, ...(isSelected ? styles.rowSelected : {}) }}
          onClick={() => { setSelection({ kind: 'chat', chatId: chat.chatId }) }}
        >
          <div style={styles.rowTop}>
            {/* Static dot in the list column (D55/D56): only the active detail stream animates. */}
            <ChatStateDot state={chatDotState(chat)} still />
            <span style={styles.rowName} data-monitor-name="">
              {chat.role !== undefined && chat.role !== '' && chat.instance !== undefined && chat.instance !== '' ? (
                <>
                  {chat.role}
                  <MetaDot style={META_DOT_COMPACT_STYLE} data-monitor-instance-sep="" />
                  <span style={styles.rowInstance} data-monitor-instance={chat.instance}>{chat.instance}</span>
                </>
              ) : monitorChatName(chat)}
            </span>
            {chat.direct === true ? <Tag tone="neutral"><span data-direct-badge="" title={t('directChatBadgeTitle')}>{t('directChatBadge')}</span></Tag> : null}
            {teamLabel !== undefined ? <Tag tone="neutral">{teamLabel}</Tag> : null}
          </div>
          <div style={styles.rowMeta}>
            <span style={styles.rowMetaStatus}>{monitorChatStatus(chat, now, t)}</span>
            {directCwd !== undefined ? (
              <>
                <MetaDot style={META_DOT_COMPACT_STYLE} data-monitor-cwd-sep="" />
                <span style={styles.rowMetaText} data-monitor-cwd="" title={chat.cwd}>{directCwd}</span>
              </>
            ) : null}
            {owner !== undefined ? (
              <>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span style={styles.rowMetaStatus}>{t('owner', { id: owner })}</span>
              </>
            ) : null}
          </div>
        </button>
      </li>
    )
  }

  const renderBotRow = (bot: PanelBotProfile): ReactNode => {
    const isSelected = selectedBot?.id === bot.id && selectedFromGroupId === undefined
    const botChats = chatsByBotId.get(bot.id) ?? []
    const primary = botChats[0]
    const botBadge = primary?.inFlight !== undefined
      ? 'running'
      : primary !== undefined && isErrorChat(primary)
        ? 'error'
        : 'idle'
    const cwd = primary?.cwd ?? bot.defaultCwd
    const isDupName = duplicateBotNames.has(bot.name.trim().toLowerCase())
    const botModel = primary?.currentModel ?? bot.model
    const botEffort = primary?.currentEffort ?? bot.effort
    const hasBotModelOrEffort = (botModel !== undefined && botModel !== '') || (botEffort !== undefined && botEffort !== '')
    const secondaryText = isDupName && cwd !== undefined
      ? shortenDisplayPath(cwd)
      : bot.purpose.trim() !== ''
        ? bot.purpose.trim()
        : cwd !== undefined
          ? shortenDisplayPath(cwd)
          : t('workbenchBotNoSessions')
    return (
      <li key={bot.id}>
        <button
          type="button"
          data-bot-row={bot.id}
          aria-current={isSelected ? 'true' : undefined}
          style={{ ...styles.rowButton, ...(isSelected ? styles.rowSelected : {}) }}
          onClick={() => {
            setSelection({ kind: 'bot', botId: bot.id, ...(primary === undefined ? {} : { chatId: primary.chatId }) })
          }}
        >
          <div style={styles.rowTop}>
            <BotAvatar
              botId={bot.id}
              chatId={primary?.chatId}
              name={bot.name}
              avatar={bot.avatar}
              size={18}
              badge={botBadge}
              still
            />
            <span style={styles.rowName} title={bot.name} data-bot-row-name="">{bot.name}</span>
          </div>
          {isDupName && cwd !== undefined ? (
            <div style={styles.rowMeta} data-bot-duplicate-cwd="">
              <span style={styles.rowMetaText} title={cwd}>{shortenDisplayPath(cwd)}</span>
              {botModel ? (
                <>
                  <MetaDot style={META_DOT_COMPACT_STYLE} />
                  <span style={{ flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={botModel}>{botModel}</span>
                </>
              ) : null}
            </div>
          ) : hasBotModelOrEffort ? (
            <div style={styles.rowMeta} data-bot-rail-model-effort="">
              {botModel ? <span style={styles.rowMetaText} title={botModel}>{botModel}</span> : null}
              {botModel && botEffort ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
              {botEffort ? <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>{botEffort}</span> : null}
            </div>
          ) : (
            <div style={styles.rowMeta}>
              <span style={styles.rowMetaText} title={secondaryText}>{secondaryText}</span>
            </div>
          )}
        </button>
      </li>
    )
  }

  const renderOwnerGroup = (group: MonitorOwnerGroup): ReactNode => {
    const isOpen = groupOpenOverrides.get(group.key) ?? group.defaultOpen
    const shortId = shortOwner(group.ownerSessionId)
    const fallbackName = group.kind === 'workbench'
      ? t('monitorDirectGroup')
      : group.ownerSessionId === undefined
        ? t('monitorUnownedGroup')
        : t('owner', { id: shortId ?? group.ownerSessionId })
    const resolvedTitle = group.ownerSessionId === undefined ? undefined : ownerTitles.get(group.ownerSessionId)
    const groupTitle = resolvedTitle ?? fallbackName
    const groupHint = resolvedTitle !== undefined && shortId !== undefined
      ? `${resolvedTitle} · ${t('owner', { id: shortId })}` // lint-allow: plain-text-dot (native HTML title tooltip)
      : groupTitle
    const countParts = [
      ...(group.runningCount > 0 ? [t('statRunning', { count: group.runningCount })] : []),
      ...(group.errorCount > 0 ? [t('detailErrors', { count: group.errorCount })] : []),
      ...(group.idleCount > 0 ? [t('statIdle', { count: group.idleCount })] : []),
    ]
    return (
      <section
        key={group.key}
        style={styles.ownerGroup}
        data-monitor-owner-group={group.ownerSessionId ?? group.kind}
        data-monitor-group-kind={group.kind}
        data-open={isOpen ? '' : undefined}
      >
        <div style={styles.groupHeaderRow} data-monitor-group-head="">
          <button
            type="button"
            style={styles.groupToggle}
            aria-expanded={isOpen}
            data-monitor-group-toggle=""
            title={groupHint}
            onClick={() => { toggleGroup(group.key, isOpen) }}
          >
            <span style={styles.groupChevron} aria-hidden="true">
              {isOpen ? CHEVRON_OPEN : CHEVRON_CLOSED}
            </span>
            <span style={styles.groupTitle} data-monitor-group-title="">{groupTitle}</span>
            {countParts.length > 0 ? (
              <span style={styles.groupCounts} data-monitor-group-counts="">
                {countParts.map((part, idx) => (
                  <Fragment key={idx}>
                    {idx > 0 && <MetaDot data-group-count-sep="" />}
                    <span data-group-count-part="">{part}</span>
                  </Fragment>
                ))}
              </span>
            ) : null}
          </button>
          {group.ownerSessionId !== undefined && openSession !== undefined ? (
            <button
              type="button"
              style={styles.groupJump}
              data-monitor-group-open={group.ownerSessionId}
              title={t('monitorBackToSession')}
              aria-label={`${groupTitle} · ${t('monitorBackToSession')}`} // lint-allow: plain-text-dot (aria-label string)
              onClick={() => { openSession(group.ownerSessionId!) }}
            >
              ↗
            </button>
          ) : null}
        </div>
        {isOpen ? <ul style={styles.list}>{group.chats.map(chat => renderRow(chat, false))}</ul> : null}
      </section>
    )
  }

  const selectedOwner = selected?.ownerSessionId
  const selectedIsPromotedBot = selected !== undefined && selected.botId !== undefined && selected.botId !== ''
  const selectedIsWorkbench = (isWorkbenchChat(selected) || selectedIsPromotedBot) && workbench !== undefined
  const watchScope = selectedIsWorkbench || selectedGroup !== undefined ? WORKBENCH_WATCH_SCOPE : selectedOwner
  const follow = useCallback((chatId: string, startedAt: number, listener: (view: LiveView) => void) => {
    if (!followTurn || watchScope === undefined) return () => {}
    return followTurn(chatId, watchScope, startedAt, listener)
  }, [followTurn, watchScope])

  const liveFollow = panelActive && followTurn !== undefined && watchScope !== undefined ? follow : undefined
  const headerAction = selectedOwner !== undefined && openSession !== undefined ? (
    <Button
      size="sm"
      variant="ghost"
      style={styles.headerLink}
      data-open-owner-session=""
      onClick={() => { openSession(selectedOwner) }}
    >
      {t('monitorBackToSession')}
    </Button>
  ) : null

  const workbenchSend = useCallback(
    (
      chatId: string,
      message: string,
      _notifyOwner?: boolean,
      images?: readonly import('./face.ts').PanelGroupPostImage[],
      files?: readonly import('./face.ts').PanelGroupPostFile[],
    ) => (
      files !== undefined && files.length > 0
        ? workbench!.send(chatId, message, images, files)
        : images !== undefined && images.length > 0
          ? workbench!.send(chatId, message, images)
          : workbench!.send(chatId, message)
    ),
    [workbench],
  )

  const [quickDirectCwd, setQuickDirectCwd] = useState<string | undefined>(() => readSavedCwd())
  const handleQuickDirectCwdChange = useCallback((next: string | undefined) => {
    setQuickDirectCwd(next)
    saveCwd(next)
  }, [])
  const quickStartingRef = useRef(false)
  const handleQuickDirect = useCallback(async (options?: { readonly backend?: string; readonly cwd?: string }) => {
    if (workbench === undefined || quickStartingRef.current) return
    quickStartingRef.current = true
    setQuickStarting(true)
    setQuickStartError(undefined)
    try {
      const started = await workbench.start(options)
      setSelection({ kind: 'chat', chatId: started.chatId })
    } catch {
      setQuickStartError(t('directChatErrorGeneric'))
    } finally {
      quickStartingRef.current = false
      setQuickStarting(false)
    }
  }, [t, workbench])

  const handleCreateBot = useCallback(async (input: { readonly name: string; readonly purpose: string; readonly avatar?: string; readonly backend?: string; readonly variant?: string; readonly model?: string; readonly effort?: string; readonly defaultCwd?: string }) => {
    if (workbench?.createBot === undefined) return
    const targetGroup = createBotModal.forGroup
    const created = await workbench.createBot({ ...input, startChat: true })
    if (targetGroup !== undefined && created.chat !== undefined && workbench.addGroupMember !== undefined) {
      await workbench.addGroupMember(targetGroup.id, created.chat.chatId)
      setSelection({ kind: 'group', groupId: targetGroup.id })
    } else {
      setSelection({ kind: 'bot', botId: created.bot.id, ...(created.chat === undefined ? {} : { chatId: created.chat.chatId }) })
    }
    void workbenchState?.refresh()
  }, [createBotModal.forGroup, workbench, workbenchState])

  const handleCreateGroup = useCallback(async (input: { readonly name: string; readonly defaultCwd?: string; readonly hostChatId?: string; readonly memberChatIds: readonly string[] }) => {
    if (workbench?.createGroup === undefined) return
    const candidatesByChat = new Map(eligibleGroupCandidates.map(c => [c.chatId, c]))
    const multiGroupBotChatIds: string[] = []
    const directMemberChatIds: string[] = []
    for (const chatId of input.memberChatIds) {
      const cand = candidatesByChat.get(chatId)
      // D192B ② + F04: Bots already in another group MUST join via `addGroupBot` so each group gets its own dedicated session.
      if (workbench.addGroupBot !== undefined && cand !== undefined && (cand.otherGroupNames?.length ?? 0) > 0) {
        multiGroupBotChatIds.push(chatId)
      } else {
        directMemberChatIds.push(chatId)
      }
    }
    const directHost = input.hostChatId !== undefined && directMemberChatIds.includes(input.hostChatId) ? input.hostChatId : undefined
    const created = await workbench.createGroup({
      name: input.name,
      ...(input.defaultCwd === undefined ? {} : { defaultCwd: input.defaultCwd }),
      ...(directHost === undefined ? {} : { hostChatId: directHost }),
      ...(directMemberChatIds.length > 0 ? { members: directMemberChatIds.map(chatId => ({ chatId })) } : {}),
    })
    let hostFromMulti: string | undefined
    if (workbench.addGroupBot !== undefined) {
      for (const chatId of multiGroupBotChatIds) {
        const cand = candidatesByChat.get(chatId)
        if (cand === undefined) continue
        const added = await workbench.addGroupBot(created.id, cand.botId)
        if (input.hostChatId === chatId) hostFromMulti = added.chatId
      }
      if (hostFromMulti !== undefined && workbench.updateGroup !== undefined) {
        await workbench.updateGroup(created.id, { hostChatId: hostFromMulti })
      }
    }
    setSelection({ kind: 'group', groupId: created.id })
    void workbenchState?.refresh()
  }, [eligibleGroupCandidates, workbench, workbenchState])

  const handleStartBotNewSession = useCallback(async (bot: PanelBotProfile) => {
    if (workbench?.startBotChat === undefined) return
    setBotStarting(true)
    try {
      const started = await workbench.startBotChat(bot.id)
      setSelection({ kind: 'bot', botId: bot.id, chatId: started.chatId })
      void workbenchState?.refresh()
    } finally {
      setBotStarting(false)
    }
  }, [workbench, workbenchState])

  const settingsBot = settingsBotId !== undefined ? botsById.get(settingsBotId) : undefined
  const settingsGroup = settingsGroupId !== undefined ? groups.find(g => g.id === settingsGroupId) : undefined
  const settingsGroupMemberChats = useMemo(() => {
    if (settingsGroup === undefined) return []
    const out: (PanelChat & { readonly displayName: string })[] = []
    for (const m of settingsGroup.members) {
      const c = chatsById.get(m.chatId)
      if (c === undefined) continue
      out.push({
        ...c,
        displayName: m.displayName ?? (c.botId !== undefined ? botsById.get(c.botId)?.name : undefined) ?? monitorChatName(c),
      })
    }
    return out
  }, [botsById, chatsById, settingsGroup])

  // D192B ② + F04: Exclude Bots already in THIS group (never allow duplicate Bot in same group),
  // while showing Bots from other groups tagged with `otherGroupNames`.
  const settingsGroupCandidates = useMemo<readonly EligibleGroupCandidate[]>(() => {
    if (settingsGroup === undefined) return eligibleGroupCandidates
    const alreadyInThisGroup = new Set<string>()
    const forkedSourcesInThisGroup = new Set<string>()
    for (const m of settingsGroup.members) {
      const chat = chatsById.get(m.chatId)
      if (chat?.botId !== undefined) {
        alreadyInThisGroup.add(chat.botId)
        const memberBot = botsById.get(chat.botId)
        if (memberBot?.forkedFrom !== undefined) forkedSourcesInThisGroup.add(memberBot.forkedFrom)
      }
    }
    const filtered = eligibleGroupCandidates
      .filter(c => !alreadyInThisGroup.has(c.botId))
      .map(c => (forkedSourcesInThisGroup.has(c.botId) ? { ...c, alreadyForkedInGroup: true as const } : c))
    // D113 A7: Sort source Bots already forked into this group to the bottom so fresh candidates appear first.
    filtered.sort((a, b) => Number(a.alreadyForkedInGroup === true) - Number(b.alreadyForkedInGroup === true))
    return filtered
  }, [botsById, chatsById, eligibleGroupCandidates, settingsGroup])

  const hasAnyRailItem = d100Enabled
    ? (groups.length > 0 || ungroupedBots.length > 0 || quickDirectChats.length > 0 || otherChats.length > 0)
    : (ownerGroups.length > 0 || releasedChats.length > 0)

  const selectedBotChats = selectedBot !== undefined ? (chatsByBotId.get(selectedBot.id) ?? []) : []
  const effectiveFromGroup = selected?.groupId !== undefined
    ? (groups.find(g => g.id === selected.groupId) ?? selectedFromGroup)
    : selectedFromGroup
  const botHeaderSubbar = selectedBot !== undefined && selected !== undefined && workbench !== undefined ? (
    <BotDetailSubbar
      bot={selectedBot}
      currentChat={selected}
      botChats={selectedBotChats}
      groups={groups}
      now={now}
      onSelectChat={chatId => {
        const chosen = chatsById.get(chatId)
        setSelection({
          kind: 'bot',
          botId: selectedBot.id,
          chatId,
          ...(chosen?.groupId !== undefined ? { fromGroupId: chosen.groupId } : {}),
        })
      }}
      onOpenGroup={groupId => { setSelection({ kind: 'group', groupId }) }}
      onRequestJoinGroup={targetGroup => {
        captureFocusTrigger()
        setPendingJoinGroup({
          groupId: targetGroup.id,
          groupName: targetGroup.name,
          botId: selectedBot.id,
          botName: selectedBot.name,
          chatId: selected.chatId,
        })
      }}
      hideGroupButton={effectiveFromGroup !== undefined}
      t={t}
    />
  ) : undefined

  // F08 + D103 Node 12: Clear "← Back to {group}" button whenever viewing a Bot's group-dedicated session
  // OR a standalone private chat of a Bot belonging to a group (so the user never feels lost in private chat).
  const returnGroup = effectiveFromGroup
    ?? (selectedBot !== undefined ? groups.find(g => g.members.some(m => chatsById.get(m.chatId)?.botId === selectedBot.id)) : undefined)
  const detailBreadcrumb = returnGroup !== undefined && selected !== undefined ? (
    <nav style={{ ...styles.breadcrumbNav, marginBottom: 0, flex: 'none' }} aria-label={t('workbenchBreadcrumbBackAria', { name: returnGroup.name })} data-detail-breadcrumb="">
      <Button
        size="sm"
        variant="ghost"
        style={GHOST_LINK_STYLE}
        data-breadcrumb-group={returnGroup.id}
        onClick={() => { setSelection({ kind: 'group', groupId: returnGroup.id }) }}
      >
        {t('workbenchBackToGroup', { name: returnGroup.name })}
      </Button>
      <span style={styles.breadcrumbSep} aria-hidden="true">›</span>
    </nav>
  ) : undefined

  // P1-3 + F04 + S1 (D107) + 2.3.1: Fold low-frequency Bot actions into `ChatDetailBody`'s top-right `⋯` menu.
  // Private-chat entry is removed (D107: Bots belong to their group; ungrouped Bots show "Join group").
  const botExtraMenuEntries = useMemo<readonly MenuEntry[] | undefined>(() => {
    if (selectedBot === undefined || selected === undefined || workbench === undefined) return undefined
    const joinedGroupIds = new Set((groupsByBotId.get(selectedBot.id) ?? []).map(g => g.id))
    const canJoinMore = workbench.addGroupBot !== undefined || joinedGroupIds.size === 0
    const joinableGroups = groups.filter(g => !joinedGroupIds.has(g.id))
    const joinSubmenu: MenuEntry[] = joinableGroups.length === 0
      ? [{ id: 'bot:join-none', label: t('workbenchBotNoGroups'), disabled: true }]
      : joinableGroups.map(g => ({ id: `bot:join:${g.id}`, label: g.name }))
    const joinEntry: MenuEntry | undefined = !canJoinMore
      ? undefined
      : { id: 'bot:join-group', label: t('workbenchBotJoinGroup'), submenu: joinSubmenu }
    return [
      { id: 'bot:new-session', label: t('workbenchBotNewSession'), disabled: botStarting },
      ...(joinEntry === undefined ? [] : [joinEntry]),
      { id: 'bot:settings', label: t('workbenchBotSettings') },
    ]
  }, [botStarting, groups, groupsByBotId, selected, selectedBot, t, workbench])

  const handleBotExtraMenuSelect = useCallback((id: string) => {
    if (selectedBot === undefined || selected === undefined || workbench === undefined) return
    const moreBtn = document.querySelector<HTMLElement>('[data-detail-more-actions]')
    if (id === 'bot:new-session') {
      void handleStartBotNewSession(selectedBot)
      return
    }
    if (id === 'bot:settings') {
      captureFocusTrigger(moreBtn)
      setSettingsBotId(selectedBot.id)
      return
    }
    if (id.startsWith('bot:join:') && (workbench.addGroupBot !== undefined || workbench.addGroupMember !== undefined)) {
      // R2-2 (#4): ALWAYS require explicit privacy disclosure confirmation before joining a group from `⋯` menu.
      const groupId = id.slice('bot:join:'.length)
      const targetGroup = groups.find(g => g.id === groupId)
      if (targetGroup === undefined) return
      captureFocusTrigger(moreBtn)
      setPendingJoinGroup({
        groupId: targetGroup.id,
        groupName: targetGroup.name,
        botId: selectedBot.id,
        botName: selectedBot.name,
        chatId: selected.chatId,
      })
    }
  }, [captureFocusTrigger, groups, handleStartBotNewSession, selected, selectedBot, workbench])

  const handleConfirmJoinGroup = useCallback(async () => {
    if (pendingJoinGroup === undefined || workbench === undefined) return
    setJoiningGroup(true)
    try {
      if (workbench.addGroupBot !== undefined) {
        await workbench.addGroupBot(pendingJoinGroup.groupId, pendingJoinGroup.botId)
      } else if (workbench.addGroupMember !== undefined) {
        await workbench.addGroupMember(pendingJoinGroup.groupId, pendingJoinGroup.chatId)
      } else {
        return
      }
      const targetGroupId = pendingJoinGroup.groupId
      setPendingJoinGroup(undefined)
      void workbenchState?.refresh()
      setSelection({ kind: 'group', groupId: targetGroupId })
    } finally {
      setJoiningGroup(false)
    }
  }, [pendingJoinGroup, workbench, workbenchState])

  const panelTitle = t(d100Enabled ? 'workbenchTitle' : 'monitorTitle')
  const showD100NewMenu = d100Enabled && workbench !== undefined && workbench.createBot !== undefined && workbench.createGroup !== undefined
  const otherExpanded = searching ? filteredOtherChats.length > 0 : otherOpen
  const hasSearchMatch = resolvedGroupTrees.length > 0
    || filteredUngroupedBots.length > 0
    || filteredQuickDirectChats.length > 0
    || filteredOtherChats.length > 0

  return (
    <section
      ref={monitorRootRef}
      style={styles.root}
      aria-label={panelTitle}
      data-acp-main-monitor=""
      onKeyDown={handleRootKeyDown}
    >
      <MarkdownCompactStyle />
      <aside
        style={{
          ...styles.rail,
          width: `calc(${paneLayout.leftBaseWidth}px + var(--dsh-frame-leading-clearance, 0px))`,
        }}
        aria-label={panelTitle}
        data-monitor-list=""
      >
        <div style={styles.railHeader} data-monitor-rail-header="" data-window-drag="">
          <div style={styles.railTitleRow}>
            <h1 style={styles.railTitle} data-monitor-rail-title="">{panelTitle}</h1>
            {openSettings === undefined ? null : (
              <Button
                size="sm"
                variant="ghost"
                style={styles.headerLink}
                data-open-plugin-settings=""
                onClick={() => { openSettings() }}
              >
                {t('monitorPluginSettings')}
              </Button>
            )}
          </div>
          <p style={styles.railSummary} data-monitor-summary="">
            <span data-monitor-summary-part="">{t('monitorRunning', { running: runningCount })}</span>
            <MetaDot data-monitor-summary-sep="" />
            <span data-monitor-summary-part="">{d100Enabled ? t('monitorBotTotal', { count: totalCount }) : t('monitorTotal', { total: totalCount })}</span>
          </p>
          {actionToast !== undefined ? (
            <p role="status" style={{ margin: 0, fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-state-business-primary)' }} data-workbench-action-toast="">
              {actionToast}
            </p>
          ) : null}
          {d100Enabled ? (
            <>
              <div style={styles.railToolsRow} data-workbench-rail-tools="" data-window-drag-exclude="">
                <div style={styles.searchBox}>
                  <span style={styles.searchIcon} aria-hidden="true">{SEARCH_ICON}</span>
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    placeholder={t('workbenchSearchPlaceholder')}
                    aria-label={t('workbenchSearchAria')}
                    style={styles.searchInput}
                    data-workbench-search=""
                    onChange={e => { setSearchQuery(e.target.value) }}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        if (searchQuery !== '') {
                          e.preventDefault()
                          setSearchQuery('')
                        } else {
                          e.currentTarget.blur()
                        }
                        return
                      }
                      if (searching && searchMatches.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          setSearchActiveIndex(idx => (idx + 1) % searchMatches.length)
                          return
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          setSearchActiveIndex(idx => (idx - 1 + searchMatches.length) % searchMatches.length)
                          return
                        }
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          const picked = searchMatches[searchActiveIndex] ?? searchMatches[0]
                          if (picked !== undefined) setSelection(picked)
                        }
                      }
                    }}
                  />
                  {searchQuery !== '' ? (
                    <button
                      type="button"
                      style={styles.searchClearBtn}
                      aria-label={t('workbenchSearchClear')}
                      data-workbench-search-clear=""
                      onClick={() => {
                        setSearchQuery('')
                        searchInputRef.current?.focus()
                      }}
                    >
                      {CLEAR_ICON}
                    </button>
                  ) : null}
                </div>
                {showD100NewMenu ? (
                  <WorkbenchNewMenu
                    backendStatus={backendStatus}
                    cwd={quickDirectCwd}
                    onCwdChange={handleQuickDirectCwdChange}
                    busy={quickStarting}
                    pickDirectory={pickDirectory}
                    compact
                    onNewBot={() => {
                      captureFocusTrigger(document.querySelector<HTMLElement>('[data-workbench-new-trigger]'))
                      setCreateBotModal({ open: true })
                    }}
                    onNewGroup={() => {
                      captureFocusTrigger(document.querySelector<HTMLElement>('[data-workbench-new-trigger]'))
                      setCreateGroupOpen(true)
                    }}
                    onQuickDirect={opts => { void handleQuickDirect(opts) }}
                    t={t}
                  />
                ) : null}
              </div>
              {quickStartError !== undefined ? <p role="alert" style={styles.error}>{quickStartError}</p> : null}
            </>
          ) : workbench !== undefined ? (
            <WorkbenchDirectChatButton
              backendStatus={backendStatus}
              startChat={workbench.start}
              pickDirectory={pickDirectory}
              onOpened={handleWorkbenchOpened}
              t={t}
            />
          ) : null}
        </div>
        {snapshot.status === 'loading' && !hasAnyRailItem ? (
          <p style={styles.notice}>{t('loading')}</p>
        ) : snapshot.status === 'error' && !hasAnyRailItem ? (
          <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error ?? '' })}</p>
        ) : !hasAnyRailItem && !(d100Enabled && showD100NewMenu) ? (
          <p style={styles.notice} data-workbench-empty="">{t(d100Enabled ? 'workbenchEmptyRailHint' : 'monitorEmpty')}</p>
        ) : d100Enabled ? (
          <div style={styles.listScroll}>
            {searching && !hasSearchMatch ? (
              <p style={styles.notice} data-workbench-search-empty="">{t('workbenchSearchEmpty')}</p>
            ) : (
              <>
                {!searching && groups.length === 0 && showD100NewMenu ? (
                  <div style={styles.groupEmptyGuide} data-workbench-empty-groups="">
                    <span style={styles.rowMetaText}>{t('workbenchSectionGroups')}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        captureFocusTrigger()
                        setCreateGroupOpen(true)
                      }}
                    >
                      {t('workbenchEmptyCreateFirstGroup')}
                    </Button>
                  </div>
                ) : null}
                {resolvedGroupTrees.length > 0 ? (
                  <section style={styles.workbenchSection} data-workbench-section="groups">
                    <div style={styles.workbenchSectionHead}>
                      <SectionHeading title={t('workbenchSectionGroups')} aside={resolvedGroupTrees.length} />
                    </div>
                    <ul style={styles.list}>
                      {resolvedGroupTrees.map(item => {
                        const hasPerMemberProj = item.group.members.some(m => m.latestCompletedReplySeq !== undefined)
                        const unreadReply = hasPerMemberProj
                          ? ((unreadCompletedCountByGroup.get(item.group.id) ?? 0) > 0 || (unreadMembersByGroup[item.group.id] ?? 0) > 0)
                          : (((item.group.latestReplySeq ?? 0) > (seenSeqByGroup[item.group.id] ?? 0)) || ((unreadMembersByGroup[item.group.id] ?? 0) > 0))
                        return (
                          <GroupTreeRow
                            key={item.group.id}
                            group={item.group}
                            members={item.members}
                            totalMemberCount={item.totalMemberCount}
                            runningCount={item.runningCount}
                            dotState={item.dotState}
                            unreadReply={unreadReply}
                            expanded={item.expanded}
                            selected={selectedGroup?.id === item.group.id}
                            selectedMemberChatId={
                              activeSelection?.kind === 'group' && activeSelection.groupId === item.group.id
                                ? activeSelection.focusChatId
                                : (selectedFromGroupId === item.group.id ? selected?.chatId : undefined)
                            }
                            duplicateBotNames={duplicateBotNames}
                            onToggle={toggleGroupTree}
                            onSelectGroup={handleSelectGroup}
                            onClickAvatar={handleClickGroupAvatar}
                            t={t}
                          />
                        )
                      })}
                    </ul>
                  </section>
                ) : null}
                {filteredUngroupedBots.length > 0 ? (
                  <section style={styles.workbenchSection} data-workbench-section="ungrouped-bots">
                    <div style={styles.workbenchSectionHead}>
                      <SectionHeading title={t('workbenchSectionUngroupedBots')} aside={filteredUngroupedBots.length} />
                    </div>
                    <ul style={styles.list}>{filteredUngroupedBots.map(renderBotRow)}</ul>
                  </section>
                ) : null}
                {filteredQuickDirectChats.length > 0 || (!searching && showD100NewMenu) ? (
                  <section style={styles.workbenchSection} data-workbench-section="quick-direct">
                    <div style={styles.workbenchSectionHead}>
                      <SectionHeading title={t('workbenchSectionQuickDirect')} aside={filteredQuickDirectChats.length} />
                      {showD100NewMenu ? (
                        <QuickDirectSectionNewButton
                          backendStatus={backendStatus}
                          cwd={quickDirectCwd}
                          onCwdChange={handleQuickDirectCwdChange}
                          onQuickDirect={handleQuickDirect}
                          pickDirectory={pickDirectory}
                          busy={quickStarting}
                          t={t}
                        />
                      ) : null}
                    </div>
                    {filteredQuickDirectChats.length > 0 ? (
                      <ul style={styles.list}>{filteredQuickDirectChats.map(chat => renderRow(chat, false))}</ul>
                    ) : null}
                  </section>
                ) : null}
                {filteredOtherChats.length > 0 ? (
                  <div style={styles.releasedWrap} data-workbench-section="other">
                    <DisclosureRow
                      icon={RELEASED_ICON}
                      title={t('workbenchSectionOther', { count: filteredOtherChats.length })}
                      titleClassName={DISCLOSURE_TITLE_CLASS}
                      open={otherExpanded}
                      expandable
                      expandOnRowClick
                      keepContentWhenOpen
                      onToggle={toggleOther}
                      collapsedContent={<>{' '}<MetaDot data-other-sep="" /><span style={styles.releasedHint}>{otherExpanded ? t('collapse') : t('expand')}</span></>}
                    >
                      {otherExpanded ? <ul style={styles.list}>{filteredOtherChats.map(chat => renderRow(chat, false))}</ul> : null}
                    </DisclosureRow>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <div style={styles.listScroll}>
            {ownerGroups.map(renderOwnerGroup)}
            {releasedChats.length > 0 ? (
              <div style={styles.releasedWrap} data-monitor-released="">
                <DisclosureRow
                  icon={RELEASED_ICON}
                  title={t('releasedGroup', { count: releasedChats.length })}
                  titleClassName={DISCLOSURE_TITLE_CLASS}
                  open={releasedOpen}
                  expandable
                  expandOnRowClick
                  keepContentWhenOpen
                  onToggle={toggleReleased}
                  collapsedContent={<>{' '}<MetaDot data-released-sep="" /><span style={styles.releasedHint}>{releasedOpen ? t('collapse') : t('expand')}</span></>}
                >
                  {releasedOpen ? <ul style={styles.list}>{releasedChats.map(chat => renderRow(chat, true))}</ul> : null}
                </DisclosureRow>
              </div>
            ) : null}
          </div>
        )}
      </aside>
      <div style={styles.detailPane} data-monitor-detail="">
        {selectedGroup === undefined && selected === undefined ? (
          <div style={styles.detailEmptyDragBand} data-window-drag="" data-monitor-empty-drag-band="" aria-hidden="true" />
        ) : null}
        {selectedGroup !== undefined && activeGroupRoomSource !== undefined && workbench?.postGroupMessage !== undefined ? (
          <GroupRoomView
            key={selectedGroup.id}
            group={selectedGroup}
            source={activeGroupRoomSource}
            decisionFocusNonce={decisionFocusNonce}
            chats={workbenchOrdered}
            bots={bots}
            tabVisible={panelActive}
            focusChatId={activeSelection?.kind === 'group' ? activeSelection.focusChatId : undefined}
            onFocusChat={chatId => {
              setSelection(chatId === undefined
                ? { kind: 'group', groupId: selectedGroup.id }
                : { kind: 'group', groupId: selectedGroup.id, focusChatId: chatId })
            }}
            sourceFor={sourceFor}
            followTurn={liveFollow}
            onPostMessage={(groupId, text, expectedRevision, explicitMentions, images, files) => (
              files !== undefined && files.length > 0
                ? workbench.postGroupMessage!(groupId, text, expectedRevision, explicitMentions, images, files)
                : workbench.postGroupMessage!(groupId, text, expectedRevision, explicitMentions, images)
            )}
            onSendDirectMessage={(chatId, message, images, files) => (
              files !== undefined && files.length > 0
                ? workbench.send(chatId, message, images, files)
                : images !== undefined && images.length > 0
                  ? workbench.send(chatId, message, images)
                  : workbench.send(chatId, message)
            )}
            onSteerMember={workbench.steer}
            onCancelQueued={workbench.cancelQueued}
            onAckQueuedDrop={workbench.ackQueuedDrop}
            readBotMemory={workbench.readBotMemory}
            settings={workbench.settings}
            onOpenBotSettings={botId => { captureFocusTrigger(); setSettingsBotId(botId) }}
            onRetryReply={workbench.retryGroupReply === undefined
              ? undefined
              : (groupId, chatId, replySeq) => workbench.retryGroupReply!(groupId, chatId, replySeq)}
            onApproveHandoff={workbench.approveGroupHandoff === undefined
              ? undefined
              : (groupId, input) => workbench.approveGroupHandoff!(groupId, input)}
            onIgnoreHandoff={workbench.ignoreGroupHandoff === undefined
              ? undefined
              : (groupId, handoffId) => workbench.ignoreGroupHandoff!(groupId, handoffId)}
            onDismissAttention={workbench.dismissGroupAttention === undefined
              ? undefined
              : (groupId, noticeIds) => workbench.dismissGroupAttention!(groupId, noticeIds)}
            onReplyUserAsk={workbench.replyGroupUserAsk === undefined
              ? undefined
              : (askId, text, chosenOption, viaFocus) => workbench.replyGroupUserAsk!(selectedGroup.id, askId, text, chosenOption, viaFocus)}
            onDismissUserAsk={workbench.dismissGroupUserAsk === undefined
              ? undefined
              : (askId) => workbench.dismissGroupUserAsk!(selectedGroup.id, askId)}
            onWakeTaskMember={workbench.wakeGroupTaskMember === undefined
              ? undefined
              : (groupId, taskId, targetChatId) => workbench.wakeGroupTaskMember!(groupId, taskId, targetChatId)}
            onReadGroupQuota={workbench.readGroupQuota === undefined
              ? undefined
              : (groupId, refresh) => workbench.readGroupQuota!(groupId, refresh)}
            locateRunningChat={locateChatRequest?.groupId === selectedGroup.id ? locateChatRequest : undefined}
            onStopMember={workbench.stopChat === undefined
              ? undefined
              : chatId => workbench.stopChat!(chatId)}
            onResetSession={workbench.resetChatSession === undefined
              ? undefined
              : chatId => workbench.resetChatSession!(chatId)}
            onUpdateGroupHost={workbench.updateGroup === undefined
              ? undefined
              : async (groupId, hostChatId) => {
                  await workbench.updateGroup!(groupId, { hostChatId })
                  void workbenchState?.refresh()
                }}
            onUpdateGroupPolicies={workbench.updateGroup === undefined
              ? undefined
              : async (groupId, handoffPolicies) => {
                  await workbench.updateGroup!(groupId, { handoffPolicies })
                  void workbenchState?.refresh()
                  void groupRoomSourceFor?.(groupId).domain?.refresh()
                }}
            onPinGroupRule={workbench.pinGroupRule === undefined
              ? undefined
              : async (groupId, text) => {
                  await workbench.pinGroupRule!(groupId, text)
                  void workbenchState?.refresh()
                  void groupRoomSourceFor?.(groupId).refresh()
                }}
            onRefreshGroup={() => { void workbenchState?.refresh() }}
            onOpenChat={chatId => {
              // S1 (D107 / 1.9.4.1 Bug ⑤): Opening a group member enters Focus Direct View inside the SAME group
              // (keeping right rail + Memory). Also recognize chats whose `groupId` matches `selectedGroup.id`
              // in case `selectedGroup.members` lags a freshly added member by one poll tick.
              const isGroupMember = selectedGroup.members.some(m => m.chatId === chatId)
                || chatsById.get(chatId)?.groupId === selectedGroup.id
              if (isGroupMember) {
                if (activeSelection?.kind === 'group' && activeSelection.groupId === selectedGroup.id && activeSelection.focusChatId === chatId) {
                  setLocateChatRequest({ groupId: selectedGroup.id, chatId, nonce: Date.now() })
                  return
                }
                setSelection({ kind: 'group', groupId: selectedGroup.id, focusChatId: chatId })
                return
              }
              const target = chatsById.get(chatId)
              if (target?.botId !== undefined) {
                const groupDedicated = chatsByBotId.get(target.botId)?.find(c => c.groupId === selectedGroup.id)
                if (groupDedicated !== undefined && selectedGroup.members.some(m => m.chatId === groupDedicated.chatId)) {
                  setSelection({ kind: 'group', groupId: selectedGroup.id, focusChatId: groupDedicated.chatId })
                  return
                }
                setSelection({
                  kind: 'bot',
                  botId: target.botId,
                  chatId: groupDedicated?.chatId ?? chatId,
                  fromGroupId: selectedGroup.id,
                })
              } else if (target !== undefined) {
                setSelection({ kind: 'chat', chatId, fromGroupId: selectedGroup.id })
              }
            }}
            onOpenGroupSettings={() => { captureFocusTrigger(); setSettingsGroupId(selectedGroup.id) }}
            onCreateBotInGroup={group => { captureFocusTrigger(); setCreateBotModal({ open: true, forGroup: group }) }}
            onPreviewFile={workbench.readFile === undefined ? undefined : setPreviewFile}
            onPreviewAttachment={workbench.readGroupFile === undefined ? undefined : (target: WorkbenchAttachmentPreviewTarget) => {
              setPreviewFile({ chatId: '', path: target.file.path, attachment: target })
            }}
            onOpenWorkspacePath={workbench.openWorkspacePath}
            onUploadImage={workbench.uploadGroupImage}
            onUploadFile={workbench.uploadGroupFile}
            onReadImage={workbench.readGroupImage}
            onOptimisticRunningChange={setOptimisticRunningIds}
            onCrossRoomSendFailed={targetName => {
              showActionToast(t('roomSendFailedDraftRestored', { target: targetName }))
            }}
            onSeenGroupReply={handleSeenGroupReply}
            onGroupUnreadMembersChange={handleGroupUnreadMembersChange}
            onMarkMemberReplyViewed={handleMarkMemberReplyViewed}
            floatingRunningAnchor={runningAnchorNode}
            rightPaneWidth={paneLayout.rightWidth}
            rightPaneCompact={paneViewport.width > 0 || paneLayout.rightWidth !== undefined ? paneLayout.rightCompact : undefined}
            rightPaneMaxWidth={rightPaneMax}
            onRightPaneResizeMove={handleRightPaneDragMove}
            onRightPaneResizeEnd={handleRightPaneDragEnd}
            onRightPaneResizeStep={handleRightPaneStep}
            onRightPaneResizeReset={handleRightPaneReset}
            t={t}
          />
        ) : selectedBot !== undefined && selected === undefined ? (
          <div style={styles.botEmptyRoot} data-bot-empty-state={selectedBot.id}>
            <h2 style={styles.botEmptyTitle}>{selectedBot.name}</h2>
            {selectedBot.purpose !== '' ? <p style={styles.botEmptyPurpose}>{selectedBot.purpose}</p> : null}
            <div style={styles.botEmptyActions}>
              <Button
                size="sm"
                variant="primary"
                disabled={botStarting}
                onClick={() => { void handleStartBotNewSession(selectedBot) }}
              >
                {t('workbenchBotNewSession')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => { captureFocusTrigger(); setSettingsBotId(selectedBot.id) }}
              >
                {t('workbenchBotSettings')}
              </Button>
            </div>
          </div>
        ) : selected === undefined ? (
          snapshot.status === 'loading' && !hasAnyRailItem ? (
            <div style={styles.empty} data-monitor-detail-loading="">{t('loading')}</div>
          ) : snapshot.status === 'error' && !hasAnyRailItem ? (
            <div style={styles.botEmptyRoot} role="alert" data-monitor-detail-error="">
              <p style={styles.error}>{t('loadFailed', { message: snapshot.error ?? '' })}</p>
              {workbenchState !== undefined ? (
                <Button size="sm" variant="outline" onClick={() => { void workbenchState.refresh() }}>
                  {t('directChatRetry')}
                </Button>
              ) : null}
            </div>
          ) : !hasAnyRailItem && d100Enabled && showD100NewMenu ? (
            <div style={styles.botEmptyRoot} data-monitor-detail-empty="">
              <h3 style={{ margin: 0, fontSize: FONT_SIZE_HEADING, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                {t('workbenchTitle')}
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: 400, marginTop: 4, textAlign: 'left' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, border: '0.5px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1))' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: FONT_SIZE_SECONDARY, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                      {t('workbenchOnboardStep1Title')}
                    </span>
                    <span style={{ fontSize: FONT_SIZE_SMALL, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' }}>
                      {t('workbenchOnboardStep1Desc')}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    style={{ flex: 'none' }}
                    data-empty-create-bot=""
                    onClick={() => { captureFocusTrigger(); setCreateBotModal({ open: true }) }}
                  >
                    {t('workbenchNewBot')}
                  </Button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, border: '0.5px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1))' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: FONT_SIZE_SECONDARY, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                      {t('workbenchOnboardStep2Title')}
                    </span>
                    <span style={{ fontSize: FONT_SIZE_SMALL, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' }}>
                      {t('workbenchOnboardStep2Desc')}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    style={{ flex: 'none' }}
                    data-empty-create-group=""
                    onClick={() => { captureFocusTrigger(); setCreateGroupOpen(true) }}
                  >
                    {t('workbenchNewGroup')}
                  </Button>
                </div>
                <p style={{ margin: '2px 0 0', fontSize: FONT_SIZE_SMALL, color: 'var(--dsw-alias-label-tertiary)', textAlign: 'center' }}>
                  {t('workbenchOnboardQuickHint')}
                </p>
              </div>
            </div>
          ) : (
            <div style={styles.empty} data-monitor-detail-empty="">{t(!hasAnyRailItem ? (d100Enabled ? 'workbenchEmptyGuide' : 'monitorEmpty') : 'monitorSelectHint')}</div>
          )
        ) : selectedIsWorkbench ? (
          <ChatDetailBody
            key={selected.chatId}
            readOnly={false}
            allowStandaloneDirect
            windowDragHeader
            chatId={selected.chatId}
            titleOverride={selectedBot?.name}
            groupNameOverride={selected.groupId !== undefined ? (effectiveFromGroup?.name ?? selected.groupName) : undefined}
            breadcrumb={detailBreadcrumb}
            source={sourceFor(selected.chatId)}
            tabVisible={panelActive}
            follow={liveFollow}
            headerSubbar={botHeaderSubbar}
            extraMenuEntries={botExtraMenuEntries}
            onExtraMenuSelect={handleBotExtraMenuSelect}
            settings={workbench.settings}
            sendMessage={workbenchSend}
            steerTurn={workbench.steer}
            onCancelQueued={workbench.cancelQueued}
            onAckQueuedDrop={workbench.ackQueuedDrop}
            uploadChatImage={workbench.uploadChatImage}
            uploadChatFile={workbench.uploadChatFile}
            readChatImage={workbench.readChatImage}
            close={workbench.close}
            purge={workbench.purge}
            onPreviewFile={workbench.readFile === undefined ? undefined : setPreviewFile}
            onPreviewAttachment={workbench.readChatFile === undefined ? undefined : (target: WorkbenchAttachmentPreviewTarget) => {
              setPreviewFile({ chatId: selected.chatId, path: target.file.path, attachment: target })
            }}
            onOpenWorkspacePath={workbench.openWorkspacePath}
            floatingRunningAnchor={runningAnchorNode}
            onCrossChatSendFailed={targetName => {
              showActionToast(t('roomSendFailedDraftRestored', { target: targetName }))
            }}
            closeTab={clearSelected}
            t={t}
          />
        ) : (
          <ChatDetailBody
            key={selected.chatId}
            readOnly
            windowDragHeader
            chatId={selected.chatId}
            source={sourceFor(selected.chatId)}
            tabVisible={panelActive}
            follow={liveFollow}
            headerAction={headerAction}
            floatingRunningAnchor={runningAnchorNode}
            t={t}
          />
        )}
        {selectedGroup === undefined && selected === undefined && runningAnchorNode !== undefined ? (
          <div style={styles.detailFallbackAnchor}>{runningAnchorNode}</div>
        ) : null}
      </div>
      {/* D196 L2: Mount left splitter AFTER `detailPane` in DOM order (matching DSH AppFrame) so its `data-window-drag-exclude` wins over both left & center top drag headers across the full 8px strip. */}
      <PaneResizeHandle
        side="left"
        label={t('paneResizeLeftLabel')}
        overlayLeft={`calc(${paneLayout.leftBaseWidth}px + var(--dsh-frame-leading-clearance, 0px))`}
        valueNow={paneLayout.leftBaseWidth}
        valueMin={LEFT_PANE_MIN}
        valueMax={leftPaneMax}
        onDragStart={handleLeftPaneDragStart}
        onDragMove={handleLeftPaneDragMove}
        onDragEnd={handleLeftPaneDragEnd}
        onStep={handleLeftPaneStep}
        onReset={handleLeftPaneReset}
      />
      {d100Enabled && workbench !== undefined ? (
        <>
          <CreateBotModal
            open={createBotModal.open}
            initialName={createBotModal.initialName}
            initialCwd={createBotModal.initialCwd ?? createBotModal.forGroup?.defaultCwd}
            backendStatus={backendStatus}
            readBackendOptions={workbench.readBackendOptions}
            pickDirectory={pickDirectory}
            onCreate={handleCreateBot}
            onClose={() => { setCreateBotModal({ open: false }); restoreFocusTrigger() }}
            t={t}
          />
          {workbench.promoteChat !== undefined ? (
            <PromoteChatModal
              open={promotingQuickDirect !== undefined}
              chat={promotingQuickDirect?.chat}
              onPromote={async (chatId, input) => {
                const res = await workbench.promoteChat!(chatId, input)
                const targetGroup = promotingQuickDirect?.forGroup
                setPromotingQuickDirect(undefined)
                if (targetGroup !== undefined && workbench.addGroupBot !== undefined) {
                  await workbench.addGroupBot(targetGroup.id, res.bot.id)
                  setSelection({ kind: 'group', groupId: targetGroup.id })
                } else {
                  setSelection({ kind: 'bot', botId: res.bot.id, chatId: res.chat.chatId })
                }
                void workbenchState?.refresh()
              }}
              onClose={() => { setPromotingQuickDirect(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
          <CreateGroupModal
            open={createGroupOpen}
            candidates={eligibleGroupCandidates}
            convertibleQuickDirects={convertibleQuickDirects}
            onConvertQuickDirect={chat => {
              const fullChat = chatsById.get(chat.chatId)
              if (fullChat !== undefined && workbench.promoteChat !== undefined) {
                setPromotingQuickDirect({ chat: fullChat })
              } else {
                setCreateBotModal({ open: true, initialName: chat.name, initialCwd: chat.cwd })
              }
            }}
            pickDirectory={pickDirectory}
            onCreate={handleCreateGroup}
            onClose={() => { setCreateGroupOpen(false); restoreFocusTrigger() }}
            t={t}
          />
          {workbench.readBotMemory !== undefined && workbench.updateBot !== undefined && workbench.deleteBot !== undefined ? (
            <BotSettingsModal
              open={settingsBot !== undefined}
              bot={settingsBot}
              chat={settingsBot === undefined
                ? undefined
                : (chatsByBotId.get(settingsBot.id)?.find(c => c.groupId !== undefined) ?? chatsByBotId.get(settingsBot.id)?.[0])}
              backendStatus={backendStatus}
              readBackendOptions={workbench.readBackendOptions}
              readMemory={workbench.readBotMemory}
              onResetSession={workbench.resetChatSession === undefined
                ? undefined
                : async (chatId) => {
                    // D122 H2: Reset every chat bound to this Bot (including already-reset chats with stale args) so no chat keeps old variant args.
                    const allIds = new Set<string>([chatId])
                    if (settingsBot !== undefined) {
                      for (const c of chatsByBotId.get(settingsBot.id) ?? []) {
                        allIds.add(c.chatId)
                      }
                    }
                    for (const id of allIds) {
                      await workbench.resetChatSession!(id)
                    }
                    void workbenchState?.refresh()
                  }}
              onSave={async (botId, patch) => {
                await workbench.updateBot!(botId, patch)
                void workbenchState?.refresh()
              }}
              onDeferredVariantNotice={() => { showActionToast(t('workbenchBotVariantDeferredNotice')) }}
              onDelete={async (botId) => {
                const deletedName = botsById.get(botId)?.name ?? botId
                await workbench.deleteBot!(botId)
                setSelection(undefined)
                showActionToast(t('workbenchDeletedNotice', { name: deletedName }))
                void workbenchState?.refresh()
              }}
              onClose={() => { setSettingsBotId(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
          {(() => {
            const existingGroups = pendingJoinGroup === undefined ? [] : (groupsByBotId.get(pendingJoinGroup.botId) ?? [])
            const willFork = existingGroups.length > 0
            const targetUngroupedChat = pendingJoinGroup === undefined
              ? undefined
              : ((chatsByBotId.get(pendingJoinGroup.botId) ?? []).find(c => c.chatId === pendingJoinGroup.chatId && c.groupId === undefined)
                ?? (chatsByBotId.get(pendingJoinGroup.botId) ?? []).find(c => c.groupId === undefined && (isWorkbenchChat(c) || c.botId !== undefined)))
            const isRunning = !willFork && targetUngroupedChat?.inFlight !== undefined
            const hasExistingSession = !willFork && targetUngroupedChat !== undefined
            const ownerSessionId = !willFork && targetUngroupedChat?.ownerSessionId !== undefined && targetUngroupedChat.ownerSessionId !== ''
              ? targetUngroupedChat.ownerSessionId
              : undefined
            const joinSessionMode = willFork
              ? 'fork'
              : !hasExistingSession
                ? 'fresh'
                : isRunning
                  ? 'takeover-busy'
                  : 'takeover'
            const joinBaseDescription = pendingJoinGroup === undefined ? undefined : (
              willFork
                ? t('workbenchForkConfirmBody', { sourceGroups: existingGroups.map(g => g.name).join(', ') })
                : !hasExistingSession
                  ? t('workbenchJoinGroupFreshSessionBody')
                  : isRunning
                    ? t('workbenchJoinGroupBusyTakeoverBody')
                    : t('workbenchJoinGroupHistoryBody')
            )
            const joinDescription = joinBaseDescription === undefined
              ? undefined
              : ownerSessionId !== undefined
                ? `${joinBaseDescription}\n${t('workbenchJoinGroupOwnerNotice', { owner: resolveOwnerSessionLabel(ownerSessionId) })}`
                : joinBaseDescription
            return (
              <Modal
                open={pendingJoinGroup !== undefined}
                tone="warning"
                className={WORKBENCH_MODAL_DIALOG_CLASS}
                contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
                onClose={() => {
                  if (!joiningGroup) {
                    setPendingJoinGroup(undefined)
                    restoreFocusTrigger()
                  }
                }}
                title={pendingJoinGroup === undefined ? '' : t(willFork ? 'workbenchForkConfirmTitle' : 'workbenchJoinGroupConfirmTitle', {
                  bot: pendingJoinGroup.botName,
                  group: pendingJoinGroup.groupName,
                })}
                description={joinDescription}
                closeLabel={t('dismiss')}
                footer={(
                  <>
                    <Button
                      variant="outline"
                      data-modal-autofocus=""
                      disabled={joiningGroup}
                      onClick={() => {
                        setPendingJoinGroup(undefined)
                        restoreFocusTrigger()
                      }}
                    >
                      {t('cancel')}
                    </Button>
                    <Button
                      variant="primary"
                      disabled={joiningGroup}
                      data-bot-join-confirm=""
                      data-join-session-mode={joinSessionMode}
                      onClick={() => { void handleConfirmJoinGroup() }}
                    >
                      {t(willFork ? 'workbenchForkConfirmSubmit' : 'workbenchJoinGroupConfirmSubmit')}
                    </Button>
                  </>
                )}
              />
            )
          })()}
          {workbench.updateGroup !== undefined && workbench.addGroupMember !== undefined && workbench.removeGroupMember !== undefined && workbench.deleteGroup !== undefined ? (
            <GroupSettingsModal
              open={settingsGroup !== undefined}
              group={settingsGroup}
              memberChats={settingsGroupMemberChats}
              candidates={settingsGroupCandidates}
              convertibleQuickDirects={convertibleQuickDirects}
              onConvertQuickDirect={(chat, group) => {
                setSettingsGroupId(undefined)
                const fullChat = chatsById.get(chat.chatId)
                if (fullChat !== undefined && workbench.promoteChat !== undefined) {
                  setPromotingQuickDirect({ chat: fullChat, forGroup: group })
                } else {
                  setCreateBotModal({ open: true, forGroup: group, initialName: chat.name, initialCwd: chat.cwd })
                }
              }}
              pickDirectory={pickDirectory}
              onUpdate={async (groupId, patch) => {
                await workbench.updateGroup!(groupId, patch)
                void workbenchState?.refresh()
                void groupRoomSourceFor?.(groupId).refresh()
                void groupRoomSourceFor?.(groupId).domain?.refresh()
              }}
              onAddMember={async (groupId, chatId, candidate) => {
                // D192B ② + F04: Use `addGroupBot` for Bots (creates group-dedicated session when already in another group).
                if (workbench.addGroupBot !== undefined && candidate !== undefined) {
                  await workbench.addGroupBot(groupId, candidate.botId)
                } else {
                  await workbench.addGroupMember!(groupId, chatId)
                }
                void workbenchState?.refresh()
                void groupRoomSourceFor?.(groupId).refresh()
              }}
              onRemoveMember={async (groupId, chatId) => {
                await workbench.removeGroupMember!(groupId, chatId)
                void workbenchState?.refresh()
                void groupRoomSourceFor?.(groupId).refresh()
              }}
              onCreateBotInGroup={group => {
                setSettingsGroupId(undefined)
                setCreateBotModal({ open: true, forGroup: group })
              }}
              onDelete={async (groupId) => {
                const dissolvedName = groups.find(g => g.id === groupId)?.name ?? groupId
                await workbench.deleteGroup!(groupId)
                setSelection(undefined)
                showActionToast(t('workbenchGroupDissolvedNotice', { name: dissolvedName }))
                void workbenchState?.refresh()
              }}
              onClose={() => { setSettingsGroupId(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
          <WorkbenchFilePreviewModal
            request={previewFile}
            readFile={workbench.readFile}
            readAttachment={workbench.readGroupFile !== undefined || workbench.readChatFile !== undefined
              ? (target, options) => {
                  const forDownload = options?.forDownload === true
                  if (target.scope === 'group' && workbench.readGroupFile !== undefined) {
                    return workbench.readGroupFile(target.ownerId, target.file.path, forDownload)
                  }
                  if (target.scope === 'chat' && workbench.readChatFile !== undefined) {
                    return workbench.readChatFile(target.ownerId, target.file.path, forDownload)
                  }
                  return Promise.reject(new Error('attachment reader unavailable'))
                }
              : undefined}
            onOpenWorkspacePath={workbench.openWorkspacePath}
            onClose={() => { setPreviewFile(undefined) }}
            t={t}
          />
        </>
      ) : null}
    </section>
  )
}

/**
 * Full-width read-only ACP monitor (`main` slot occupant, D65-A).
 * Respects D35 feature gating: subscribes to nothing while persistent chats are off.
 */
export function MainMonitor({ features, ...rest }: MainMonitorProps): ReactNode {
  return (
    <PanelFeatureGate source={features} t={rest.t}>
      {() => <MainMonitorView {...rest} />}
    </PanelFeatureGate>
  )
}

/** Minimal Cordis scope slice needed to register `sidebar.panellist` + `main` and jump to an owner session. */
export interface MainMonitorHostScope {
  get(name: string): unknown
  readonly locale: { bind(namespace: string): PanelTranslate }
  readonly slots: {
    inject(name: string, register: () => () => void): () => void
    register(options: object, component: unknown): () => void
  }
}

/** Resolve rc.5 `uiWorkspace.openSession` when present. */
export function openOwnerSession(scope: Pick<MainMonitorHostScope, 'get'>): ((sessionId: string) => void) | undefined {
  const workspace = scope.get('uiWorkspace') as { readonly openSession?: (sessionId: string) => void } | undefined
  if (typeof workspace?.openSession !== 'function') return undefined
  return (sessionId: string) => { workspace.openSession?.(sessionId) }
}

/** Resolve rc.5 `uiWorkspace.pickDirectory` when present (D98). */
export function pickWorkbenchDirectory(
  scope: Pick<MainMonitorHostScope, 'get'>,
): (() => Promise<string | null>) | undefined {
  const workspace = scope.get('uiWorkspace') as { readonly pickDirectory?: () => Promise<string | null> } | undefined
  if (typeof workspace?.pickDirectory !== 'function') return undefined
  return () => workspace.pickDirectory!()
}

/** Resolve DSH client `sessions` displayTitle lookup on demand when present (D81). */
export function ownerSessionTitleReader(
  scope: Pick<MainMonitorHostScope, 'get'>,
): ((sessionId: string) => string | undefined) | undefined {
  const sessions = scope.get('sessions') as {
    readonly list?: {
      readonly getSnapshot?: () => {
        readonly byId?: Readonly<Record<string, {
          readonly displayTitle?: string
          readonly title?: string
          readonly blank?: boolean
        } | undefined>>
      }
    }
  } | undefined
  if (typeof sessions?.list?.getSnapshot !== 'function') return undefined
  return (sessionId: string): string | undefined => {
    const summary = sessions.list?.getSnapshot?.()?.byId?.[sessionId]
    if (summary === undefined || summary.blank === true) return undefined
    const raw = (summary.displayTitle ?? summary.title ?? '').trim()
    if (raw === '' || raw === sessionId) return undefined
    return raw
  }
}

/**
 * Register both the left-sidebar panel launcher (`sidebar.panellist`) and the
 * central full-width monitor (`main`) under {@link MONITOR_PANEL_ID} (D65-A).
 */
export function registerMainMonitor(
  scope: MainMonitorHostScope,
  deps: {
    readonly source: Observable<ChatsSnapshot>
    readonly features: FeatureStore
    readonly sourceFor: (chatId: string) => DetailSource
    readonly workbenchState?: WorkbenchStateSourceFace
    readonly groupRoomSourceFor?: (groupId: string) => GroupRoomSourceFace
    readonly followTurn: MonitorFollowTurn
    readonly backendStatus?: BackendStatusSourceFace
    readonly workbench?: MainMonitorWorkbenchActions
  },
): () => void {
  const t = scope.locale.bind(PANEL_LOCALE)
  const disposeIcon = scope.slots.inject('sidebar.panellist', () => scope.slots.register({
    name: 'sidebar.panellist',
    id: MONITOR_PANEL_ID,
    order: MONITOR_PANEL_ORDER,
    locale: PANEL_LOCALE,
    label: () => t('monitorPanelLabel'),
  }, AcpMonitorIcon))
  const disposeMain = scope.slots.inject('main', () => scope.slots.register({
    name: 'main',
    key: MONITOR_PANEL_ID,
    locale: PANEL_LOCALE,
    inject: (): MainMonitorInjected => ({
      hooks: { chats: deps.source },
      features: deps.features,
      sourceFor: deps.sourceFor,
      ...(deps.workbenchState === undefined ? {} : { workbenchState: deps.workbenchState }),
      ...(deps.groupRoomSourceFor === undefined ? {} : { groupRoomSourceFor: deps.groupRoomSourceFor }),
      followTurn: deps.followTurn,
      ...(deps.backendStatus === undefined ? {} : { backendStatus: deps.backendStatus }),
      ...(deps.workbench === undefined ? {} : { workbench: deps.workbench }),
      pickDirectory: pickWorkbenchDirectory(scope),
      openSession: openOwnerSession(scope),
      readSessionTitle: ownerSessionTitleReader(scope),
      openSettings: openPluginBundleSettings(scope),
    }),
  }, MainMonitor))
  return () => {
    disposeMain()
    disposeIcon()
  }
}
