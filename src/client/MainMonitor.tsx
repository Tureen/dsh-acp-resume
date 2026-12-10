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

import { Fragment, useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ChatDetailBody } from './ChatDetail.tsx'
import { ChatStateDot, chatDotState, shortChatId } from './ChatsPanel.tsx'
import { WorkbenchDirectChatButton } from './DirectChatLauncher.tsx'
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
  META_DOT_COMPACT_STYLE,
  MarkdownCompactStyle,
  MetaDot,
  SECONDARY_INLINE_TEXT_STYLE,
  SECONDARY_ROW_TEXT_STYLE,
  Tag,
  shortOwner,
} from './panel-chrome.tsx'
import { formatHybridTime } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import type {
  BackendStatusSourceFace,
  ChatSettingsActions,
  ChatsSnapshot,
  DetailSource,
  FeatureStore,
  Observable,
  PanelChat,
  SelectorHook,
  StartChatResult,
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

/** Owner-authenticated Host workbench actions for isolated standalone direct chats only (D96/D98). */
export interface MainMonitorWorkbenchActions {
  readonly start: (options?: { readonly backend?: string; readonly cwd?: string }) => Promise<StartChatResult>
  readonly send: (chatId: string, message: string) => Promise<{ readonly direct: true }>
  readonly steer: (chatId: string, message: string) => Promise<{ readonly queued: boolean; readonly messageId?: string }>
  readonly close: (chatId: string) => Promise<void>
  readonly purge: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  readonly settings: ChatSettingsActions
}

/** Injected face registered on the `main` slot entry. */
export interface MainMonitorInjected {
  readonly hooks: { readonly chats: Observable<ChatsSnapshot> }
  readonly features: FeatureStore
  readonly sourceFor: (chatId: string) => DetailSource
  readonly followTurn?: MonitorFollowTurn
  /** Profile-wide backend readiness source used on demand while the workbench launcher menu is open (D93/D96). */
  readonly backendStatus?: BackendStatusSourceFace
  /** Isolated standalone workbench direct-chat actions (D96); never used for session-owned chats. */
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
} satisfies Record<string, CSSProperties>

function monitorChatName(chat: PanelChat): string {
  return chat.role ?? chat.label ?? chat.title ?? shortChatId(chat.chatId)
}

function monitorChatStatus(chat: PanelChat, now: number, t: PanelTranslate): string {
  if (chat.inFlight !== undefined) return t('running')
  if (!chat.active) return t('released')
  return now > 0 ? formatHybridTime(t, chat.lastActive, now) : t('active')
}

function MainMonitorView({
  useChats, usePanelInfo, sourceFor, followTurn, backendStatus, workbench, pickDirectory, openSession, readSessionTitle, openSettings, t,
}: Omit<MainMonitorProps, 'features'>): ReactNode {
  const snapshot = useChats(s => s)
  const panelActive = usePanelInfo ? usePanelInfo(info => info.activePanelId === MONITOR_PANEL_ID) : true
  const ordered = useMemo(() => sortMonitorChats(snapshot.chats), [snapshot.chats])
  const ownerGroups = useMemo(() => groupMonitorChats(snapshot.chats), [snapshot.chats])
  const releasedChats = useMemo(() => ordered.filter(chat => chat.inFlight === undefined && !chat.active), [ordered])
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [releasedOpen, setReleasedOpen] = useState(false)
  const [groupOpenOverrides, setGroupOpenOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const toggleReleased = useCallback(() => { setReleasedOpen(open => !open) }, [])
  const toggleGroup = useCallback((key: string, currentOpen: boolean) => {
    setGroupOpenOverrides((prev) => {
      const next = new Map(prev)
      next.set(key, !currentOpen)
      return next
    })
  }, [])
  const handleWorkbenchOpened = useCallback((chatId: string) => {
    setSelectedId(chatId)
    setGroupOpenOverrides((prev) => {
      if (prev.get('workbench') === true || !prev.has('workbench')) return prev
      const next = new Map(prev)
      next.set('workbench', true)
      return next
    })
  }, [])
  const clearSelected = useCallback(() => { setSelectedId(undefined) }, [])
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

  const defaultSelected = ownerGroups[0]?.chats[0] ?? releasedChats[0]
  const selected = ordered.find(chat => chat.chatId === selectedId) ?? defaultSelected
  const runningCount = ordered.filter(chat => chat.inFlight !== undefined).length
  const now = snapshot.fetchedAt ?? 0

  const renderRow = (chat: PanelChat, showOwner: boolean): ReactNode => {
    const isSelected = selected?.chatId === chat.chatId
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
          onClick={() => { setSelectedId(chat.chatId) }}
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
  const watchScope = selectedIsWorkbench ? WORKBENCH_WATCH_SCOPE : selectedOwner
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

  return (
    <section style={styles.root} aria-label={t('monitorTitle')} data-acp-main-monitor="">
      <MarkdownCompactStyle />
      <aside style={styles.rail} aria-label={t('monitorTitle')} data-monitor-list="">
        <div style={styles.railHeader}>
          <div style={styles.railTitleRow}>
            <h1 style={styles.railTitle}>{t('monitorTitle')}</h1>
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
            <WorkbenchDirectChatButton
              backendStatus={backendStatus}
              startChat={workbench.start}
              pickDirectory={pickDirectory}
              onOpened={handleWorkbenchOpened}
              t={t}
            />
          ) : null}
        </div>
        {snapshot.status === 'loading' && ordered.length === 0 ? (
          <p style={styles.notice}>{t('loading')}</p>
        ) : snapshot.status === 'error' && ordered.length === 0 ? (
          <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error ?? '' })}</p>
        ) : ordered.length === 0 ? (
          <p style={styles.notice}>{t('monitorEmpty')}</p>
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
        {selected === undefined ? (
          <div style={styles.empty}>{t(ordered.length === 0 ? 'monitorEmpty' : 'monitorSelectHint')}</div>
        ) : selectedIsWorkbench ? (
          <ChatDetailBody
            key={selected.chatId}
            readOnly={false}
            allowStandaloneDirect
            chatId={selected.chatId}
            source={sourceFor(selected.chatId)}
            tabVisible={panelActive}
            follow={liveFollow}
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
