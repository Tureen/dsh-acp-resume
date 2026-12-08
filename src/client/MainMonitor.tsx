/**
 * Full-width read-only ACP monitor hosted in DSH's `main` slot (D65-A), paired
 * with a left-sidebar entry in `sidebar.panellist`.
 *
 * Shows every owner's ACP chats in one cross-session list (running first,
 * static dots per D55/D56, no team config / backend diagnostics / write
 * actions) beside a full-width read-only {@link ChatDetailBody} reusing the
 * existing `ChatsSource`, `ChatDetailSource`, `LiveSource`, `TurnBlocks`, and
 * `turn-status` widgets. Live streams pass `chat.ownerSessionId` so they share
 * one subscription with the right sidebar and abort immediately on leaving
 * `main` (D46). Write actions stay absent (D44: `main` has no Session binding);
 * the header offers a single jump back to the owning conversation via
 * `uiWorkspace.openSession(ownerSessionId)`.
 * @module dsh-acp-resume/client/MainMonitor
 */

import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ChatDetailBody } from './ChatDetail.tsx'
import { ChatStateDot, chatDotState, shortChatId } from './ChatsPanel.tsx'
import { openPluginBundleSettings } from './ProfileSettings.tsx'
import { PanelFeatureGate } from './PanelFeatureGate.tsx'
import type { LiveView } from './live-source.ts'
import { PANEL_LOCALE, type PanelTranslate } from './locales.ts'
import { Button, DisclosureRow, IconArchiveOutlineRegular, MarkdownCompactStyle, Tag, shortOwner } from './panel-chrome.tsx'
import { formatHybridTime } from './panel-time.ts'
import type { ChatsSnapshot, DetailSource, FeatureStore, Observable, PanelChat, SelectorHook } from './face.ts'

/** Key shared by `sidebar.panellist` (`id`) and `main` (`key`) per rc.5 `ui-sidebar` / `ui-layout`. */
export const MONITOR_PANEL_ID = 'acp-monitor'
/** Sits cleanly after Plugins (0) and Schedules (10) in the left sidebar panel list. */
export const MONITOR_PANEL_ORDER = 20

/** Follow callback taking explicit `ownerSessionId` so `LiveSource` shares the stream with the right sidebar (D46/D65). */
export type MonitorFollowTurn = (
  chatId: string,
  ownerSessionId: string | undefined,
  startedAt: number,
  listener: (view: LiveView) => void,
) => () => void

/** Injected face registered on the `main` slot entry. */
export interface MainMonitorInjected {
  readonly hooks: { readonly chats: Observable<ChatsSnapshot> }
  readonly features: FeatureStore
  readonly sourceFor: (chatId: string) => DetailSource
  readonly followTurn?: MonitorFollowTurn
  /** Jump to the owning DSH conversation via `uiWorkspace.openSession(sessionId)`. */
  readonly openSession?: (sessionId: string) => void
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
    fontSize: 14,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  railSummary: {
    margin: 0,
    fontSize: 12,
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
  releasedWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingTop: 4,
    borderTop: '1px solid var(--dsw-alias-border-l2)',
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
    fontSize: 13,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  rowMetaText: {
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
    fontSize: 13,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  notice: {
    margin: '12px 14px',
    fontSize: 12,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  error: {
    margin: '12px 14px',
    fontSize: 12,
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

function MainMonitorView({ useChats, usePanelInfo, sourceFor, followTurn, openSession, openSettings, t }: Omit<MainMonitorProps, 'features'>): ReactNode {
  const snapshot = useChats(s => s)
  const panelActive = usePanelInfo ? usePanelInfo(info => info.activePanelId === MONITOR_PANEL_ID) : true
  const ordered = useMemo(() => sortMonitorChats(snapshot.chats), [snapshot.chats])
  const liveChats = useMemo(() => ordered.filter(chat => chat.inFlight !== undefined || chat.active), [ordered])
  const releasedChats = useMemo(() => ordered.filter(chat => chat.inFlight === undefined && !chat.active), [ordered])
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [releasedOpen, setReleasedOpen] = useState(false)
  const toggleReleased = useCallback(() => { setReleasedOpen(open => !open) }, [])
  const selected = ordered.find(chat => chat.chatId === selectedId) ?? ordered[0]
  const runningCount = ordered.filter(chat => chat.inFlight !== undefined).length
  const now = snapshot.fetchedAt ?? 0

  const renderRow = (chat: PanelChat): ReactNode => {
    const isSelected = selected?.chatId === chat.chatId
    const owner = shortOwner(chat.ownerSessionId)
    const teamLabel = chat.team !== undefined && chat.team !== 'default' ? chat.team : undefined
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
            <span style={styles.rowName} data-monitor-name="">{monitorChatName(chat)}</span>
            {teamLabel !== undefined ? <Tag tone="neutral">{teamLabel}</Tag> : null}
          </div>
          <div style={styles.rowMeta}>
            <span style={styles.rowMetaText}>{monitorChatStatus(chat, now, t)}</span>
            {owner !== undefined ? <span style={styles.rowMetaText}>{t('owner', { id: owner })}</span> : null}
          </div>
        </button>
      </li>
    )
  }

  const selectedOwner = selected?.ownerSessionId
  const follow = useCallback((chatId: string, startedAt: number, listener: (view: LiveView) => void) => {
    if (!followTurn || selectedOwner === undefined) return () => {}
    return followTurn(chatId, selectedOwner, startedAt, listener)
  }, [followTurn, selectedOwner])

  const liveFollow = panelActive && followTurn !== undefined && selectedOwner !== undefined ? follow : undefined
  const headerAction = selectedOwner !== undefined && openSession !== undefined ? (
    <Button
      size="sm"
      variant="outline"
      data-open-owner-session=""
      onClick={() => { openSession(selectedOwner) }}
    >
      {t('monitorBackToSession')}
    </Button>
  ) : null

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
                data-open-plugin-settings=""
                onClick={() => { openSettings() }}
              >
                {t('monitorPluginSettings')}
              </Button>
            )}
          </div>
          <p style={styles.railSummary} data-monitor-summary="">
            {t('monitorSummary', { running: runningCount, total: ordered.length })}
          </p>
        </div>
        {snapshot.status === 'loading' && ordered.length === 0 ? (
          <p style={styles.notice}>{t('loading')}</p>
        ) : snapshot.status === 'error' && ordered.length === 0 ? (
          <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error ?? '' })}</p>
        ) : ordered.length === 0 ? (
          <p style={styles.notice}>{t('monitorEmpty')}</p>
        ) : (
          <div style={styles.listScroll}>
            {liveChats.length > 0 ? <ul style={styles.list}>{liveChats.map(renderRow)}</ul> : null}
            {releasedChats.length > 0 ? (
              <div style={styles.releasedWrap} data-monitor-released="">
                <DisclosureRow
                  icon={<IconArchiveOutlineRegular size={14} />}
                  title={t('releasedGroup', { count: releasedChats.length })}
                  open={releasedOpen}
                  expandable
                  expandOnRowClick
                  onToggle={toggleReleased}
                >
                  {releasedOpen ? <ul style={styles.list}>{releasedChats.map(renderRow)}</ul> : null}
                </DisclosureRow>
              </div>
            ) : null}
          </div>
        )}
      </aside>
      <div style={styles.detailPane} data-monitor-detail="">
        {selected === undefined ? (
          <div style={styles.empty}>{t(ordered.length === 0 ? 'monitorEmpty' : 'monitorSelectHint')}</div>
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
      openSession: openOwnerSession(scope),
      openSettings: openPluginBundleSettings(scope),
    }),
  }, MainMonitor))
  return () => {
    disposeMain()
    disposeIcon()
  }
}
