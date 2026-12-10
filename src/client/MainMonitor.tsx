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

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ChatDetailBody } from './ChatDetail.tsx'
import { ChatStateDot, chatDotState, shortChatId } from './ChatsPanel.tsx'
import {
  buildDirectChatMenuEntries,
  parseDirectChatMenuChoice,
  WorkbenchDirectChatButton,
  WORKBENCH_CWD_STORAGE_KEY,
} from './DirectChatLauncher.tsx'
import { GroupRoomView } from './GroupRoomView.tsx'
import {
  BotSettingsModal,
  CreateBotModal,
  CreateGroupModal,
  GroupSettingsModal,
  MemoryPreviewModal,
  type EligibleGroupCandidate,
  type MemoryPreviewPayload,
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
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconArchiveOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconPlusOutlineRegular,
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
  shortOwner,
  type MenuEntry,
} from './panel-chrome.tsx'
import { formatHybridTime } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import type {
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
  readonly send: (chatId: string, message: string) => Promise<{ readonly direct: true }>
  readonly steer: (chatId: string, message: string) => Promise<{ readonly queued: boolean; readonly messageId?: string }>
  /** Stop ONLY one in-flight standalone workbench / group member chat without disturbing sibling bots (D100 Round-3). */
  readonly stopChat?: (chatId: string) => Promise<{ readonly stopped: boolean }>
  readonly close: (chatId: string) => Promise<void>
  readonly purge: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  readonly settings: ChatSettingsActions
  /** D100 Bot & Group actions (optional for backward compatibility with D96-only fixtures). */
  readonly createBot?: (input: { readonly name: string; readonly purpose?: string; readonly backend?: string; readonly defaultCwd?: string; readonly startChat?: boolean }) => Promise<{ readonly bot: PanelBotProfile; readonly chat?: StartChatResult }>
  readonly updateBot?: (botId: string, patch: { readonly name?: string; readonly purpose?: string; readonly backend?: string | null; readonly defaultCwd?: string | null; readonly memory?: string }) => Promise<PanelBotProfile>
  readonly readBotMemory?: (botId: string) => Promise<string>
  readonly appendBotMemory?: (botId: string, note: string, meta?: PanelMemoryExcerptMeta) => Promise<{ readonly content: string; readonly truncated: boolean; readonly droppedExcerpts?: number }>
  readonly startBotChat?: (botId: string, options?: { readonly cwd?: string }) => Promise<StartChatResult>
  readonly deleteBot?: (botId: string) => Promise<void>
  readonly createGroup?: (input: { readonly name: string; readonly defaultCwd?: string; readonly hostChatId?: string; readonly members?: readonly { readonly chatId: string; readonly roleHint?: string }[] }) => Promise<PanelGroupRecord>
  readonly updateGroup?: (groupId: string, patch: { readonly name?: string; readonly defaultCwd?: string | null; readonly hostChatId?: string }) => Promise<PanelGroupRecord>
  readonly addGroupMember?: (groupId: string, chatId: string, roleHint?: string) => Promise<PanelGroupRecord>
  readonly removeGroupMember?: (groupId: string, chatId: string) => Promise<PanelGroupRecord>
  readonly deleteGroup?: (groupId: string) => Promise<void>
  readonly postGroupMessage?: (groupId: string, text: string, expectedRevision?: number) => Promise<{ readonly wokenChatIds: readonly string[]; readonly steeredChatIds?: readonly string[]; readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[] }>
  /** Retry ONE failed Bot reply in a Group Room without re-parsing `@` or duplicating the user post (D100 Round-2 P0 #1). */
  readonly retryGroupReply?: (groupId: string, chatId: string, replySeq: number) => Promise<{ readonly retriedChatId: string; readonly inReplyToSeq: number }>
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
const RELEASED_ICON = <IconArchiveOutlineRegular size={14} />

const styles = {
  root: {
    display: 'flex',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    // D79: align with DSH main chat / right sidebar `bg-base` in both light and dark themes.
    background: 'var(--dsw-alias-bg-base)',
  },
  rail: {
    width: 264,
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    borderRight: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
  },
  railHeader: {
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    paddingTop: 14,
    paddingRight: 12,
    paddingBottom: 10,
    // Respect macOS traffic lights / leading shell controls when the left sidebar is collapsed (rc.5 ui-layout).
    paddingLeft: 'calc(var(--dsh-frame-leading-clearance, 0px) + 14px)',
    borderBottom: '1px solid var(--dsw-alias-border-l2)',
  },
  railTitleRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  railTitle: {
    margin: 0,
    fontSize: FONT_SIZE_BODY,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  // D86: flat borderless ghost text link matching DSH top-bar actions (shared with ChatsPanel footer link).
  headerLink: GHOST_LINK_STYLE,
  // D88: secondary tier summary separated by shared 2x2 circular dot (matches ChatsPanel header stats).
  railSummary: {
    margin: 0,
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    ...SECONDARY_INLINE_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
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
    font: 'inherit',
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
    font: 'inherit',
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
    font: 'inherit',
  },
  rowSelected: {
    background: 'var(--dsw-alias-card-fill)',
    borderColor: 'var(--dsw-alias-border-l2)',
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
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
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
    padding: '2px 4px',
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

const NO_BACKENDS_STORE: Observable<BackendStatusView | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

const NEW_MENU_NEW_BOT_ID = 'workbench:new-bot'
const NEW_MENU_NEW_GROUP_ID = 'workbench:new-group'
const NEW_MENU_PICK_CWD_ID = 'workbench:pick-cwd'
const NEW_MENU_QUICK_DIRECT_ID = 'workbench:quick-direct'

/**
 * Unified `+` menu at the top of the D100 workbench left rail (D100 + UI review P1-6 & P2):
 * - Uses official `IconPlusOutlineRegular` and `Menu` `items` with backend `submenu` under Quick Direct Chat.
 * - Picking workspace updates the remembered directory without auto-launching a chat.
 */
function WorkbenchNewMenu({
  backendStatus,
  onNewBot,
  onNewGroup,
  onQuickDirect,
  pickDirectory,
  busy,
  error,
  t,
}: {
  readonly backendStatus?: BackendStatusSourceFace
  readonly onNewBot: () => void
  readonly onNewGroup: () => void
  readonly onQuickDirect: (options?: { readonly backend?: string; readonly cwd?: string }) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly busy: boolean
  readonly error?: string
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [cwd, setCwd] = useState<string | undefined>(() => readSavedCwd())

  // Subscribe to backend status ONLY while menu is open (zero idle polling per D93).
  const backendStore = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS_STORE
  const backendView = useSyncExternalStore(backendStore.subscribe, backendStore.getSnapshot)

  const handlePickCwd = useCallback(async () => {
    setOpen(false)
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') {
      const next = picked.trim()
      setCwd(next)
      saveCwd(next)
      setOpen(true)
    }
  }, [pickDirectory])

  const items = useMemo((): readonly MenuEntry[] => {
    const backendEntries = buildDirectChatMenuEntries({ backendView, unprovisionedRoles: [], t })
    const quickEntry: MenuEntry = backendEntries.length > 0
      ? { id: NEW_MENU_QUICK_DIRECT_ID, label: t('workbenchQuickDirect'), submenu: backendEntries }
      : { id: NEW_MENU_QUICK_DIRECT_ID, label: t('workbenchQuickDirect') }
    return [
      { id: NEW_MENU_NEW_BOT_ID, label: t('workbenchNewBot') },
      { id: NEW_MENU_NEW_GROUP_ID, label: t('workbenchNewGroup') },
      { type: 'separator', id: 'sep-quick' },
      quickEntry,
      ...(pickDirectory !== undefined
        ? [{
            id: NEW_MENU_PICK_CWD_ID,
            label: t('workbenchWorkspaceMenuItem', {
              path: cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd),
            }),
          }]
        : []),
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
    <div style={styles.newMenuWrap} data-workbench-new-menu="">
      <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        portal
        autoFocus
        minWidthFromAnchor
        items={items}
        onSelect={handleSelect}
        anchor={(
          <Button
            size="sm"
            variant="outline"
            style={styles.newMenuTrigger}
            disabled={busy}
            data-workbench-new-trigger=""
            aria-label={t('workbenchNewMenuAria')}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => { setOpen(v => !v) }}
          >
            <span style={styles.newMenuLabel}>
              <IconPlusOutlineRegular size={13} />
              <span>{busy ? t('directChatStarting') : t('workbenchNewMenu')}</span>
            </span>
            <IconChevronDownOutlineRegular size={12} />
          </Button>
        )}
      />
      {error !== undefined ? <p role="alert" style={styles.error}>{error}</p> : null}
    </div>
  )
}

/**
 * Compact Bot header sub-bar (D100 UI review P1-3):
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
  t,
}: {
  readonly bot: PanelBotProfile
  readonly currentChat: PanelChat
  readonly botChats: readonly PanelChat[]
  readonly groups: readonly PanelGroupRecord[]
  readonly now: number
  readonly onSelectChat: (chatId: string) => void
  readonly onOpenGroup: (groupId: string) => void
  readonly t: PanelTranslate
}): ReactNode {
  const [historyOpen, setHistoryOpen] = useState(false)
  const currentGroup = currentChat.groupId !== undefined
    ? groups.find(g => g.id === currentChat.groupId)
    : undefined

  if (botChats.length <= 1 && currentGroup === undefined) return null

  return (
    <div style={styles.botSubbar} data-bot-header-bar={bot.id}>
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
          {botChats.map(chat => (
            <MenuItemButton
              key={chat.chatId}
              current={chat.chatId === currentChat.chatId}
              onSelect={() => { setHistoryOpen(false); onSelectChat(chat.chatId) }}
            >
              <span>{shortenDisplayPath(chat.cwd)}</span>
              <MetaDot style={META_DOT_COMPACT_STYLE} />
              <span>{now > 0 ? formatHybridTime(t, chat.lastActive, now) : shortChatId(chat.chatId)}</span>
            </MenuItemButton>
          ))}
        </Menu>
      ) : null}
      {currentGroup !== undefined ? (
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

type MainSelection =
  | { readonly kind: 'chat'; readonly chatId: string }
  | { readonly kind: 'bot'; readonly botId: string; readonly chatId?: string }
  | { readonly kind: 'group'; readonly groupId: string }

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

  const ordered = useMemo(() => sortMonitorChats(snapshot.chats), [snapshot.chats])
  const ownerGroups = useMemo(() => groupMonitorChats(snapshot.chats), [snapshot.chats])
  const chatsById = useMemo(() => new Map(ordered.map(c => [c.chatId, c])), [ordered])
  const botsById = useMemo(() => new Map(bots.map(b => [b.id, b])), [bots])
  const chatsByBotId = useMemo(() => {
    const map = new Map<string, PanelChat[]>()
    for (const chat of ordered) {
      if (chat.botId === undefined) continue
      const list = map.get(chat.botId)
      if (list === undefined) map.set(chat.botId, [chat])
      else list.push(chat)
    }
    return map
  }, [ordered])

  // D100 three rail sections (when D100 mode is active):
  // 1. Groups (`groups`), 2. Bots (`bots`, strictly 1 row each), 3. Quick Direct (`quickDirectChats` = active ownerless direct chats without `botId`).
  const quickDirectChats = useMemo(
    () => ordered.filter(chat => isWorkbenchChat(chat) && chat.botId === undefined && (chat.inFlight !== undefined || chat.active)),
    [ordered],
  )
  const nonWorkbenchOwnerGroups = useMemo(
    () => (d100Enabled ? ownerGroups.filter(g => g.kind !== 'workbench') : ownerGroups),
    [d100Enabled, ownerGroups],
  )
  const releasedChats = useMemo(
    () => ordered.filter(chat => chat.inFlight === undefined && !chat.active && (!d100Enabled || chat.botId === undefined)),
    [d100Enabled, ordered],
  )

  const [selection, setSelection] = useState<MainSelection | undefined>(undefined)
  const [releasedOpen, setReleasedOpen] = useState(false)
  const [groupOpenOverrides, setGroupOpenOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [quickStarting, setQuickStarting] = useState(false)
  const [quickStartError, setQuickStartError] = useState<string | undefined>(undefined)
  const [botStarting, setBotStarting] = useState(false)

  // Modal states & trigger focus restoration (Rubric H + D100 B2 Memory Preview + Round-2 #4/#6/#9).
  const [createBotModal, setCreateBotModal] = useState<{ readonly open: boolean; readonly forGroup?: PanelGroupRecord }>({ open: false })
  const [createGroupOpen, setCreateGroupOpen] = useState(false)
  const [settingsBotId, setSettingsBotId] = useState<string | undefined>(undefined)
  const [settingsGroupId, setSettingsGroupId] = useState<string | undefined>(undefined)
  const [memoryPreview, setMemoryPreview] = useState<MemoryPreviewPayload | undefined>(undefined)
  const [pendingJoinGroup, setPendingJoinGroup] = useState<{
    readonly groupId: string
    readonly groupName: string
    readonly botName: string
    readonly chatId: string
  } | undefined>(undefined)
  const [joiningGroup, setJoiningGroup] = useState(false)
  const [memoryNotice, setMemoryNotice] = useState<string | undefined>(undefined)
  const memoryNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const modalTriggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => () => {
    if (memoryNoticeTimerRef.current !== undefined) clearTimeout(memoryNoticeTimerRef.current)
  }, [])

  const showMemoryNotice = useCallback((text: string) => {
    setMemoryNotice(text)
    if (memoryNoticeTimerRef.current !== undefined) clearTimeout(memoryNoticeTimerRef.current)
    memoryNoticeTimerRef.current = setTimeout(() => {
      setMemoryNotice(undefined)
      memoryNoticeTimerRef.current = undefined
    }, 5_000)
  }, [])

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
  const toggleGroup = useCallback((key: string, currentOpen: boolean) => {
    setGroupOpenOverrides((prev) => {
      const next = new Map(prev)
      next.set(key, !currentOpen)
      return next
    })
  }, [])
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
  // On-demand, per-owner cached session title lookup (D81): never re-queries on selection clicks or live frames.
  const titleCacheRef = useRef<{ reader: typeof readSessionTitle; map: Map<string, string | undefined> }>({
    reader: readSessionTitle,
    map: new Map(),
  })
  const ownerTitles = useMemo(() => {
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
  }, [ownerGroups, readSessionTitle])

  // Eligible standalone ownerless chats that are not yet in a group (deduplicated per Bot per P1-5).
  const eligibleGroupCandidates = useMemo<readonly EligibleGroupCandidate[]>(() => {
    const takenChats = new Set<string>()
    const takenBotIds = new Set<string>()
    for (const g of groups) {
      for (const m of g.members) {
        takenChats.add(m.chatId)
        const chat = chatsById.get(m.chatId)
        if (chat?.botId !== undefined) takenBotIds.add(chat.botId)
      }
    }
    const seenBotIds = new Set<string>()
    const result: EligibleGroupCandidate[] = []
    for (const chat of ordered) {
      if (!isWorkbenchChat(chat) || takenChats.has(chat.chatId)) continue
      if (chat.botId !== undefined) {
        if (takenBotIds.has(chat.botId) || seenBotIds.has(chat.botId)) continue
        seenBotIds.add(chat.botId)
      }
      const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
      result.push({
        chatId: chat.chatId,
        name: bot?.name ?? monitorChatName(chat),
        cwd: chat.cwd,
        ...(chat.backendDisplay === undefined ? {} : { backendDisplay: chat.backendDisplay }),
        ...(chat.botId === undefined ? {} : { botId: chat.botId }),
      })
    }
    return result
  }, [botsById, chatsById, groups, ordered])

  // Resolve effective active selection (Group > Bot > Chat fallback).
  const activeSelection = useMemo<MainSelection | undefined>(() => {
    if (selection?.kind === 'group') {
      if (groups.some(g => g.id === selection.groupId)) return selection
    } else if (selection?.kind === 'bot') {
      if (botsById.has(selection.botId)) {
        const botList = chatsByBotId.get(selection.botId) ?? []
        const chatId = selection.chatId !== undefined && botList.some(c => c.chatId === selection.chatId)
          ? selection.chatId
          : botList[0]?.chatId
        return { kind: 'bot', botId: selection.botId, ...(chatId === undefined ? {} : { chatId }) }
      }
    } else if (selection?.kind === 'chat') {
      const chat = chatsById.get(selection.chatId)
      if (chat !== undefined) {
        if (d100Enabled && chat.botId !== undefined && botsById.has(chat.botId)) {
          return { kind: 'bot', botId: chat.botId, chatId: chat.chatId }
        }
        return selection
      }
    }
    if (d100Enabled) {
      if (groups[0] !== undefined) return { kind: 'group', groupId: groups[0].id }
      if (bots[0] !== undefined) {
        const firstChat = chatsByBotId.get(bots[0].id)?.[0]
        return { kind: 'bot', botId: bots[0].id, ...(firstChat === undefined ? {} : { chatId: firstChat.chatId }) }
      }
      if (quickDirectChats[0] !== undefined) return { kind: 'chat', chatId: quickDirectChats[0].chatId }
    }
    const defaultChat = nonWorkbenchOwnerGroups[0]?.chats[0] ?? releasedChats[0]
    return defaultChat === undefined ? undefined : { kind: 'chat', chatId: defaultChat.chatId }
  }, [bots, botsById, chatsByBotId, chatsById, d100Enabled, groups, nonWorkbenchOwnerGroups, quickDirectChats, releasedChats, selection])

  const selectedGroup = activeSelection?.kind === 'group' ? groups.find(g => g.id === activeSelection.groupId) : undefined
  const selectedBot = activeSelection?.kind === 'bot' ? botsById.get(activeSelection.botId) : undefined
  const selectedChatId = activeSelection?.kind === 'chat'
    ? activeSelection.chatId
    : activeSelection?.kind === 'bot'
      ? activeSelection.chatId
      : undefined
  const selected = selectedChatId !== undefined ? chatsById.get(selectedChatId) : undefined
  const runningCount = ordered.filter(chat => chat.inFlight !== undefined).length
  const now = snapshot.fetchedAt ?? 0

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

  const renderGroupRow = (group: PanelGroupRecord): ReactNode => {
    const isSelected = selectedGroup?.id === group.id
    const memberChats = group.members.map(m => chatsById.get(m.chatId)).filter((c): c is PanelChat => c !== undefined)
    const anyRunning = memberChats.some(c => c.inFlight !== undefined)
    const anyError = memberChats.some(c => isErrorChat(c))
    const dotState = anyRunning ? 'ongoing' : anyError ? 'error' : memberChats.some(c => c.active) ? 'done' : 'idle'
    return (
      <li key={group.id}>
        <button
          type="button"
          data-group-row={group.id}
          aria-current={isSelected ? 'true' : undefined}
          style={{ ...styles.rowButton, ...(isSelected ? styles.rowSelected : {}) }}
          onClick={() => { setSelection({ kind: 'group', groupId: group.id }) }}
        >
          <div style={styles.rowTop}>
            <ChatStateDot state={dotState} still />
            <span style={styles.rowName} title={group.name} data-group-row-name="">{group.name}</span>
          </div>
          <div style={styles.rowMeta}>
            <span style={styles.rowMetaStatus}>{t('workbenchMemberCount', { count: memberChats.length })}</span>
            {group.defaultCwd !== undefined ? (
              <>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span style={styles.rowMetaText} title={group.defaultCwd}>{shortenDisplayPath(group.defaultCwd)}</span>
              </>
            ) : null}
          </div>
        </button>
      </li>
    )
  }

  const renderBotRow = (bot: PanelBotProfile): ReactNode => {
    const isSelected = selectedBot?.id === bot.id
    const botChats = chatsByBotId.get(bot.id) ?? []
    const primary = botChats[0]
    const dotState = primary === undefined ? 'idle' : chatDotState(primary)
    const cwd = primary?.cwd ?? bot.defaultCwd
    const secondaryText = bot.purpose.trim() !== ''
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
            <ChatStateDot state={dotState} still />
            <span style={styles.rowName} title={bot.name} data-bot-row-name="">{bot.name}</span>
          </div>
          <div style={styles.rowMeta}>
            <span style={styles.rowMetaText} title={secondaryText}>{secondaryText}</span>
          </div>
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
  const selectedIsWorkbench = isWorkbenchChat(selected) && workbench !== undefined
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
    (chatId: string, message: string) => workbench!.send(chatId, message),
    [workbench],
  )

  const handleQuickDirect = useCallback(async (options?: { readonly backend?: string; readonly cwd?: string }) => {
    if (workbench === undefined) return
    setQuickStarting(true)
    setQuickStartError(undefined)
    try {
      const started = await workbench.start(options)
      setSelection({ kind: 'chat', chatId: started.chatId })
    } catch {
      setQuickStartError(t('directChatErrorGeneric'))
    } finally {
      setQuickStarting(false)
    }
  }, [t, workbench])

  const handleCreateBot = useCallback(async (input: { readonly name: string; readonly purpose: string; readonly backend?: string; readonly defaultCwd?: string }) => {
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
    const created = await workbench.createGroup({
      name: input.name,
      ...(input.defaultCwd === undefined ? {} : { defaultCwd: input.defaultCwd }),
      ...(input.hostChatId === undefined ? {} : { hostChatId: input.hostChatId }),
      ...(input.memberChatIds.length > 0 ? { members: input.memberChatIds.map(chatId => ({ chatId })) } : {}),
    })
    setSelection({ kind: 'group', groupId: created.id })
    void workbenchState?.refresh()
  }, [workbench, workbenchState])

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

  const hasAnyRailItem = groups.length > 0 || bots.length > 0 || quickDirectChats.length > 0 || nonWorkbenchOwnerGroups.length > 0 || releasedChats.length > 0

  const selectedBotChats = selectedBot !== undefined ? (chatsByBotId.get(selectedBot.id) ?? []) : []
  const botHeaderSubbar = selectedBot !== undefined && selected !== undefined && workbench !== undefined ? (
    <BotDetailSubbar
      bot={selectedBot}
      currentChat={selected}
      botChats={selectedBotChats}
      groups={groups}
      now={now}
      onSelectChat={chatId => { setSelection({ kind: 'bot', botId: selectedBot.id, chatId }) }}
      onOpenGroup={groupId => { setSelection({ kind: 'group', groupId }) }}
      t={t}
    />
  ) : undefined

  // P1-3: Fold low-frequency Bot actions into `ChatDetailBody`'s top-right `⋯` menu.
  const botExtraMenuEntries = useMemo<readonly MenuEntry[] | undefined>(() => {
    if (selectedBot === undefined || selected === undefined || workbench === undefined) return undefined
    const inGroup = selected.groupId !== undefined
    const joinSubmenu: MenuEntry[] = groups.length === 0
      ? [{ id: 'bot:join-none', label: t('workbenchBotNoGroups'), disabled: true }]
      : groups.map(g => ({ id: `bot:join:${g.id}`, label: g.name }))
    return [
      { id: 'bot:new-session', label: t('workbenchBotNewSession'), disabled: botStarting },
      ...(!inGroup ? [{ id: 'bot:join-group', label: t('workbenchBotJoinGroup'), submenu: joinSubmenu }] : []),
      { id: 'bot:settings', label: t('workbenchBotSettings') },
    ]
  }, [botStarting, groups, selected, selectedBot, t, workbench])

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
    if (id.startsWith('bot:join:') && workbench.addGroupMember !== undefined) {
      // R2-2 (#4): ALWAYS require explicit privacy disclosure confirmation before joining a group from `⋯` menu.
      const groupId = id.slice('bot:join:'.length)
      const targetGroup = groups.find(g => g.id === groupId)
      if (targetGroup === undefined) return
      captureFocusTrigger(moreBtn)
      setPendingJoinGroup({
        groupId: targetGroup.id,
        groupName: targetGroup.name,
        botName: selectedBot.name,
        chatId: selected.chatId,
      })
    }
  }, [captureFocusTrigger, groups, handleStartBotNewSession, selected, selectedBot, workbench])

  const handleConfirmJoinGroup = useCallback(async () => {
    if (pendingJoinGroup === undefined || workbench?.addGroupMember === undefined) return
    setJoiningGroup(true)
    try {
      await workbench.addGroupMember(pendingJoinGroup.groupId, pendingJoinGroup.chatId)
      const targetGroupId = pendingJoinGroup.groupId
      setPendingJoinGroup(undefined)
      void workbenchState?.refresh()
      setSelection({ kind: 'group', groupId: targetGroupId })
    } finally {
      setJoiningGroup(false)
    }
  }, [pendingJoinGroup, workbench, workbenchState])

  const requestSaveMemoryForSelectedBot = useCallback((text: string, meta?: { readonly turnSeq?: number; readonly at?: number }) => {
    if (selectedBot === undefined || selected === undefined) return
    captureFocusTrigger()
    setMemoryPreview({
      botId: selectedBot.id,
      text,
      meta: {
        authorName: selectedBot.name,
        chatId: selected.chatId,
        ...(meta?.turnSeq === undefined ? {} : { turnSeq: meta.turnSeq }),
        ...(meta?.at === undefined ? {} : { at: meta.at }),
      },
    })
  }, [captureFocusTrigger, selected, selectedBot])

  const panelTitle = t(d100Enabled ? 'workbenchTitle' : 'monitorTitle')

  return (
    <section style={styles.root} aria-label={panelTitle} data-acp-main-monitor="">
      <MarkdownCompactStyle />
      <aside style={styles.rail} aria-label={panelTitle} data-monitor-list="">
        <div style={styles.railHeader}>
          <div style={styles.railTitleRow}>
            <h1 style={styles.railTitle}>{panelTitle}</h1>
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
            <span data-monitor-summary-part="">{t('monitorTotal', { total: ordered.length })}</span>
          </p>
          {workbench !== undefined ? (
            d100Enabled && workbench.createBot !== undefined && workbench.createGroup !== undefined ? (
              <WorkbenchNewMenu
                backendStatus={backendStatus}
                busy={quickStarting}
                error={quickStartError}
                pickDirectory={pickDirectory}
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
            ) : (
              <WorkbenchDirectChatButton
                backendStatus={backendStatus}
                startChat={workbench.start}
                pickDirectory={pickDirectory}
                onOpened={handleWorkbenchOpened}
                t={t}
              />
            )
          ) : null}
        </div>
        {snapshot.status === 'loading' && !hasAnyRailItem ? (
          <p style={styles.notice}>{t('loading')}</p>
        ) : snapshot.status === 'error' && !hasAnyRailItem ? (
          <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error ?? '' })}</p>
        ) : !hasAnyRailItem ? (
          <p style={styles.notice} data-workbench-empty="">{t(d100Enabled ? 'workbenchEmptyRailHint' : 'monitorEmpty')}</p>
        ) : (
          <div style={styles.listScroll}>
            {d100Enabled && groups.length > 0 ? (
              <section style={styles.workbenchSection} data-workbench-section="groups">
                <div style={styles.workbenchSectionHead}>
                  <SectionHeading title={t('workbenchSectionGroups')} aside={groups.length} />
                </div>
                <ul style={styles.list}>{groups.map(renderGroupRow)}</ul>
              </section>
            ) : null}
            {d100Enabled && bots.length > 0 ? (
              <section style={styles.workbenchSection} data-workbench-section="bots">
                <div style={styles.workbenchSectionHead}>
                  <SectionHeading title={t('workbenchSectionBots')} aside={bots.length} />
                </div>
                <ul style={styles.list}>{bots.map(renderBotRow)}</ul>
              </section>
            ) : null}
            {d100Enabled && quickDirectChats.length > 0 ? (
              <section style={styles.workbenchSection} data-workbench-section="quick-direct">
                <div style={styles.workbenchSectionHead}>
                  <SectionHeading title={t('workbenchSectionQuickDirect')} aside={quickDirectChats.length} />
                </div>
                <ul style={styles.list}>{quickDirectChats.map(chat => renderRow(chat, false))}</ul>
              </section>
            ) : null}
            {nonWorkbenchOwnerGroups.map(renderOwnerGroup)}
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
        {selectedGroup !== undefined && groupRoomSourceFor !== undefined && workbench?.postGroupMessage !== undefined ? (
          <GroupRoomView
            key={selectedGroup.id}
            group={selectedGroup}
            source={groupRoomSourceFor(selectedGroup.id)}
            chats={ordered}
            bots={bots}
            tabVisible={panelActive}
            sourceFor={sourceFor}
            followTurn={liveFollow}
            onPostMessage={(groupId, text, expectedRevision) => workbench.postGroupMessage!(groupId, text, expectedRevision)}
            onRetryReply={workbench.retryGroupReply === undefined
              ? undefined
              : (groupId, chatId, replySeq) => workbench.retryGroupReply!(groupId, chatId, replySeq)}
            onStopMember={workbench.stopChat === undefined
              ? undefined
              : chatId => workbench.stopChat!(chatId)}
            onUpdateGroupHost={workbench.updateGroup === undefined
              ? undefined
              : async (groupId, hostChatId) => {
                  await workbench.updateGroup!(groupId, { hostChatId })
                  void workbenchState?.refresh()
                }}
            onRefreshGroup={() => { void workbenchState?.refresh() }}
            onOpenChat={chatId => {
              const target = chatsById.get(chatId)
              if (target?.botId !== undefined) setSelection({ kind: 'bot', botId: target.botId, chatId })
              else setSelection({ kind: 'chat', chatId })
            }}
            onOpenGroupSettings={() => { captureFocusTrigger(); setSettingsGroupId(selectedGroup.id) }}
            onRequestSaveMemory={workbench.appendBotMemory === undefined ? undefined : (payload) => {
              captureFocusTrigger()
              setMemoryPreview(payload)
            }}
            memoryNotice={memoryNotice}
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
          ) : (
            <div style={styles.empty} data-monitor-detail-empty="">{t(!hasAnyRailItem ? (d100Enabled ? 'workbenchEmptyGuide' : 'monitorEmpty') : 'monitorSelectHint')}</div>
          )
        ) : selectedIsWorkbench ? (
          <ChatDetailBody
            key={selected.chatId}
            readOnly={false}
            allowStandaloneDirect
            chatId={selected.chatId}
            titleOverride={selectedBot?.name}
            source={sourceFor(selected.chatId)}
            tabVisible={panelActive}
            follow={liveFollow}
            headerSubbar={(
              <>
                {botHeaderSubbar}
                {memoryNotice !== undefined ? (
                  <p role="status" style={styles.notice} data-memory-saved-notice="">{memoryNotice}</p>
                ) : null}
              </>
            )}
            extraMenuEntries={botExtraMenuEntries}
            onExtraMenuSelect={handleBotExtraMenuSelect}
            onSaveToMemory={selectedBot !== undefined && workbench.appendBotMemory !== undefined ? requestSaveMemoryForSelectedBot : undefined}
            settings={workbench.settings}
            sendMessage={workbenchSend}
            steerTurn={workbench.steer}
            close={workbench.close}
            purge={workbench.purge}
            closeTab={clearSelected}
            t={t}
          />
        ) : (
          <ChatDetailBody
            key={selected.chatId}
            readOnly
            chatId={selected.chatId}
            source={sourceFor(selected.chatId)}
            tabVisible={panelActive}
            follow={liveFollow}
            headerAction={headerAction}
            t={t}
          />
        )}
      </div>
      {d100Enabled && workbench !== undefined ? (
        <>
          <CreateBotModal
            open={createBotModal.open}
            initialCwd={createBotModal.forGroup?.defaultCwd}
            backendStatus={backendStatus}
            pickDirectory={pickDirectory}
            onCreate={handleCreateBot}
            onClose={() => { setCreateBotModal({ open: false }); restoreFocusTrigger() }}
            t={t}
          />
          <CreateGroupModal
            open={createGroupOpen}
            candidates={eligibleGroupCandidates}
            pickDirectory={pickDirectory}
            onCreate={handleCreateGroup}
            onClose={() => { setCreateGroupOpen(false); restoreFocusTrigger() }}
            t={t}
          />
          {workbench.readBotMemory !== undefined && workbench.updateBot !== undefined && workbench.deleteBot !== undefined ? (
            <BotSettingsModal
              open={settingsBot !== undefined}
              bot={settingsBot}
              backendStatus={backendStatus}
              readMemory={workbench.readBotMemory}
              onSave={async (botId, patch) => {
                await workbench.updateBot!(botId, patch)
                void workbenchState?.refresh()
              }}
              onDelete={async (botId) => {
                await workbench.deleteBot!(botId)
                setSelection(undefined)
                void workbenchState?.refresh()
              }}
              onClose={() => { setSettingsBotId(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
          {workbench.appendBotMemory !== undefined ? (
            <MemoryPreviewModal
              payload={memoryPreview}
              onConfirm={async (botId, text, meta) => {
                const res = await workbench.appendBotMemory!(botId, text, meta)
                showMemoryNotice(res?.truncated === true ? t('workbenchBotMemoryTruncated') : t('workbenchBotSavedMemory'))
              }}
              onClose={() => { setMemoryPreview(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
          <Modal
            open={pendingJoinGroup !== undefined}
            tone="warning"
            onClose={() => {
              if (!joiningGroup) {
                setPendingJoinGroup(undefined)
                restoreFocusTrigger()
              }
            }}
            title={pendingJoinGroup === undefined ? '' : t('workbenchJoinGroupConfirmTitle', {
              bot: pendingJoinGroup.botName,
              group: pendingJoinGroup.groupName,
            })}
            description={t('workbenchGroupPrivacyNotice')}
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
                  onClick={() => { void handleConfirmJoinGroup() }}
                >
                  {t('workbenchJoinGroupConfirmSubmit')}
                </Button>
              </>
            )}
          />
          {workbench.updateGroup !== undefined && workbench.addGroupMember !== undefined && workbench.removeGroupMember !== undefined && workbench.deleteGroup !== undefined ? (
            <GroupSettingsModal
              open={settingsGroup !== undefined}
              group={settingsGroup}
              memberChats={settingsGroupMemberChats}
              candidates={eligibleGroupCandidates}
              pickDirectory={pickDirectory}
              onUpdate={async (groupId, patch) => {
                await workbench.updateGroup!(groupId, patch)
                void workbenchState?.refresh()
                void groupRoomSourceFor?.(groupId).refresh()
              }}
              onAddMember={async (groupId, chatId) => {
                await workbench.addGroupMember!(groupId, chatId)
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
                await workbench.deleteGroup!(groupId)
                setSelection(undefined)
                void workbenchState?.refresh()
              }}
              onClose={() => { setSettingsGroupId(undefined); restoreFocusTrigger() }}
              t={t}
            />
          ) : null}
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
