/**
 * Direct ACP chat launcher (D89): shared backend/role menu builder plus two
 * native entry surfaces:
 * 1. `DirectChatGuideEntry` — right-sidebar `+` guide card registered under
 *    `sidebar.right.tab.guide.entry`, matching DSH's official `TerminalGuide`
 *    pattern (primary click starts the default backend; trailing `▾` menu picks
 *    a ready backend or an unbound workspace role and replaces the guide tab).
 * 2. `DirectChatTopbarButton` — compact `+` menu button placed beside Refresh
 *    in `ChatsPanel`'s header, reusing the exact same menu entries and start
 *    action.
 * 3. `DirectChatTabStarter` — fallback body for `sidebar.right.pane.tab` if
 *    opened via Guide's More menu or `openTab('acp-resume.direct')`.
 *
 * D93: the guide card reads chats and backend readiness only while its menu is
 * open (a closed card polls nothing, as the official `TerminalGuide` loads only
 * on open), and a starter tab starts at most one chat per tab record even when
 * its body unmounts and remounts mid-start.
 *
 * @module dsh-acp-resume/client/DirectChatLauncher
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { BackendStatus } from '../backend-status.ts'
import { chatAddress } from './chat-address.ts'
import { panelStartActionError } from './chats-source.ts'
import type {
  BackendStatusSourceFace,
  BackendStatusView,
  ChatsSnapshot,
  FeatureStore,
  Observable,
  StartChatOptions,
  StartChatResult,
  TabInfoHook,
} from './face.ts'
import type { PanelTranslate } from './locales.ts'
import { FONT_SIZE_BODY, FONT_SIZE_MICRO, FONT_SIZE_SECONDARY, FONT_SIZE_SMALL } from './panel-chrome.tsx'

/** Stable id prefix for backend menu rows. */
const BACKEND_PREFIX = 'backend:'
/** Stable id prefix for unbound workspace role menu rows. */
const ROLE_PREFIX = 'role:'

const NO_CHATS_SNAPSHOT: ChatsSnapshot = { status: 'loading', chats: [] }
const NO_CHATS: Observable<ChatsSnapshot> = { getSnapshot: () => NO_CHATS_SNAPSHOT, subscribe: () => () => {} }
const NO_BACKENDS: Observable<BackendStatusView | undefined> = { getSnapshot: () => undefined, subscribe: () => () => {} }

const styles = {
  // Mirrors official `TerminalGuide.module.css` using DSH semantic tokens (zero bare numeric fontSize per D88).
  guideEntry: {
    position: 'relative',
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 14,
    width: '100%',
    minHeight: 56,
    padding: '14px 20px',
    overflow: 'hidden',
    border: '0.5px solid var(--dsw-alias-border-l3)',
    borderRadius: 'var(--dsl-guide-entry-radius, 12px)',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  guideMain: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    borderRadius: 0,
  },
  guideIcon: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: 26,
    height: 26,
    color: 'var(--dsw-alias-label-secondary)',
    pointerEvents: 'none',
  },
  guideText: {
    position: 'relative',
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    minWidth: 0,
    pointerEvents: 'none',
  },
  guideTitleRow: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    gap: 4,
  },
  guideTitle: {
    overflow: 'hidden',
    color: 'var(--dsw-alias-label-primary)',
    fontSize: FONT_SIZE_BODY,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
  },
  guideDescription: {
    overflow: 'hidden',
    color: 'var(--dsw-alias-label-tertiary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
  },
  guideError: {
    margin: 0,
    color: 'var(--dsw-alias-state-error-primary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    overflowWrap: 'anywhere',
  },
  guideTrigger: {
    flex: 'none',
    minWidth: 20,
    height: 20,
    width: 20,
    padding: 0,
    borderRadius: 4,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  guideMenuWrap: {
    display: 'flex',
    flex: 'none',
    pointerEvents: 'auto',
  },
  starterRoot: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    height: '100%',
    padding: 24,
    boxSizing: 'border-box',
    background: 'var(--dsw-alias-bg-base)',
    textAlign: 'center',
  },
  starterText: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-label-secondary)',
  },
  starterError: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-state-error-primary)',
  },
} satisfies Record<string, CSSProperties>

/** Clean 14px `+` glyph matching DSH topbar icon buttons without adding mock-fragile icon imports. */
function PlusGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3.25V12.75M3.25 8H12.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** Clean chat-plus glyph matching DSH guide card proportions (22px bare / 26px described). */
function DirectChatGlyph({ size }: { readonly size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5.5 5.5H14.5M18.5 11.5V15C18.5 16.3807 17.3807 17.5 16 17.5H9.4L5.5 20.5V17.5H5C3.89543 17.5 3 16.6046 3 15.5V8C3 6.61929 4.11929 5.5 5.5 5.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M18.5 3.5V8.5M16 6H21" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Derive defined-but-unprovisioned role names for the current session's active
 * team (pure, zero extra IO). Mirrors `TeamSection`'s active-team binding rule.
 */
export function unprovisionedRolesOf(
  snapshot: ChatsSnapshot | undefined,
  currentSessionId: string | undefined,
  rolesEnabled = true,
): readonly string[] {
  if (!rolesEnabled || snapshot === undefined || currentSessionId === undefined || currentSessionId === '') return []
  const defined = snapshot.teamState?.definedRoles ?? snapshot.teamRoles ?? []
  if (defined.length === 0) return []
  const activeTeam = snapshot.teamState?.activeTeam ?? 'default'
  const bound = new Set<string>()
  for (const chat of snapshot.chats) {
    if (chat.ownerSessionId !== currentSessionId) continue
    const role = chat.role?.trim()
    if (role === undefined || role === '') continue
    if ((chat.team ?? 'default') !== activeTeam) continue
    bound.add(role)
  }
  const seen = new Set<string>()
  const idle: string[] = []
  for (const raw of defined) {
    const role = raw.trim()
    if (role === '' || bound.has(role) || seen.has(role)) continue
    seen.add(role)
    idle.push(role)
  }
  return idle
}

/** Parse a menu item id built by {@link buildDirectChatMenuEntries} back into {@link StartChatOptions}. */
export function parseDirectChatMenuChoice(id: string): StartChatOptions | undefined {
  if (id.startsWith(BACKEND_PREFIX)) {
    const backend = id.slice(BACKEND_PREFIX.length)
    return backend === '' ? undefined : { backend }
  }
  if (id.startsWith(ROLE_PREFIX)) {
    const role = id.slice(ROLE_PREFIX.length)
    return role === '' ? undefined : { role }
  }
  return undefined
}

/**
 * Build the shared launcher menu items from live backend readiness and unbound
 * workspace roles. Ready backends come first (default backend pinned at top),
 * followed by an optional Idle roles section when the active team has unbound roles.
 */
export function buildDirectChatMenuEntries({
  backendView,
  unprovisionedRoles,
  t,
}: {
  readonly backendView: BackendStatusView | undefined
  readonly unprovisionedRoles: readonly string[]
  readonly t: PanelTranslate
}): readonly MenuEntry[] {
  const entries: MenuEntry[] = []
  const loading = backendView === undefined || (backendView.status === 'loading' && backendView.data === undefined)
  const snapshot = backendView?.data
  const defaultId = snapshot?.defaultBackend
  const readyBackends: readonly BackendStatus[] = snapshot === undefined
    ? []
    : [...snapshot.backends]
      .filter(row => row.readiness === 'ready')
      .sort((a, b) => {
        const aDef = a.id === defaultId ? 0 : 1
        const bDef = b.id === defaultId ? 0 : 1
        return aDef - bDef
      })

  entries.push({ type: 'label', id: 'label-backends', text: t('directChatBackendsHeading') })
  if (loading) {
    entries.push({ id: 'loading', label: t('directChatLoadingBackends'), disabled: true })
  } else if (readyBackends.length === 0) {
    entries.push({ id: 'empty', label: t('directChatNoReadyBackend'), disabled: true })
  } else {
    for (const row of readyBackends) {
      const label = row.id === defaultId
        ? t('directChatDefaultOption', { name: row.label })
        : row.label
      entries.push({ id: `${BACKEND_PREFIX}${row.id}`, label })
    }
  }

  if (unprovisionedRoles.length > 0) {
    entries.push({ type: 'separator', id: 'sep-roles' })
    entries.push({ type: 'label', id: 'label-roles', text: t('directChatRolesHeading') })
    for (const role of unprovisionedRoles) {
      entries.push({ id: `${ROLE_PREFIX}${role}`, label: role })
    }
  }

  return entries
}

export interface DirectChatTopbarButtonProps {
  readonly backendView: BackendStatusView | undefined
  readonly unprovisionedRoles: readonly string[]
  readonly startChat: (options?: StartChatOptions) => Promise<StartChatResult>
  readonly onOpened: (chatId: string) => void
  readonly onError: (message: string) => void
  readonly t: PanelTranslate
}

/** Compact `+` launcher button rendered beside Refresh in `ChatsPanel`'s header (D89). */
export function DirectChatTopbarButton({
  backendView,
  unprovisionedRoles,
  startChat,
  onOpened,
  onError,
  t,
}: DirectChatTopbarButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)

  const items = useMemo(
    () => buildDirectChatMenuEntries({ backendView, unprovisionedRoles, t }),
    [backendView, unprovisionedRoles, t],
  )

  const handleSelect = useCallback((id: string) => {
    const choice = parseDirectChatMenuChoice(id)
    if (choice === undefined || startingRef.current) return
    setOpen(false)
    startingRef.current = true
    setStarting(true)
    startChat(choice).then(
      (res) => { onOpened(res.chatId) },
      (err: unknown) => { onError(panelStartActionError(err, t)) },
    ).finally(() => {
      startingRef.current = false
      setStarting(false)
    })
  }, [onError, onOpened, startChat, t])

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
          icon={<PlusGlyph />}
          disabled={starting}
          aria-label={t('newDirectChatTitle')}
          aria-haspopup="menu"
          aria-expanded={open}
          title={t('newDirectChatTitle')}
          data-new-direct-chat=""
          onClick={() => { setOpen(value => !value) }}
        />
      )}
    />
  )
}

/** Injected face for `sidebar.right.tab.guide.entry` and fallback `sidebar.right.pane.tab` (D89). */
export interface DirectChatGuideInjected {
  readonly features: FeatureStore
  readonly chats?: Observable<ChatsSnapshot>
  readonly backendStatus?: BackendStatusSourceFace
  readonly currentSessionId: string | undefined
  readonly startChat: (options?: StartChatOptions) => Promise<StartChatResult>
}

export type DirectChatGuideEntryProps = DirectChatGuideInjected & {
  readonly entryId?: string
  readonly kind: string
  readonly title: string
  readonly description?: string
  readonly useTabInfo: TabInfoHook
  readonly t: PanelTranslate
}

/**
 * Right-sidebar `+` guide entry card (D89): mirrors DSH's `TerminalGuide` —
 * clicking the card opens a direct ACP chat with the default backend and replaces
 * the guide tab; clicking `▾` opens the backend/role picker menu.
 */
export function DirectChatGuideEntry({
  features,
  chats,
  backendStatus,
  currentSessionId,
  startChat,
  kind,
  title,
  description,
  useTabInfo,
  t,
}: DirectChatGuideEntryProps): ReactNode {
  const { tab } = useTabInfo()
  const featureView = useSyncExternalStore(features.subscribe, features.getSnapshot)
  const [open, setOpen] = useState(false)
  // D93: both sources poll while subscribed, and the guide body stays mounted with the sidebar collapsed; read them only for the open menu.
  const chatsStore = open && chats !== undefined ? chats : NO_CHATS
  const backendStore = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS
  const chatsSnapshot = useSyncExternalStore(chatsStore.subscribe, chatsStore.getSnapshot)
  const backendView = useSyncExternalStore(backendStore.subscribe, backendStore.getSnapshot)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const startingRef = useRef(false)

  const rolesEnabled = featureView.status !== 'ready' || featureView.features.rolesEnabled
  const unprovisionedRoles = useMemo(
    () => unprovisionedRolesOf(chatsSnapshot, currentSessionId, rolesEnabled),
    [chatsSnapshot, currentSessionId, rolesEnabled],
  )
  const items = useMemo(
    () => buildDirectChatMenuEntries({ backendView, unprovisionedRoles, t }),
    [backendView, unprovisionedRoles, t],
  )

  const launch = useCallback((options?: StartChatOptions) => {
    if (startingRef.current) return
    setOpen(false)
    startingRef.current = true
    setStarting(true)
    setError(undefined)
    startChat(options).then(
      (res) => {
        tab.actions.openResource(chatAddress(res.chatId), { replaceTab: true })
      },
      (err: unknown) => {
        setError(panelStartActionError(err, t))
      },
    ).finally(() => {
      startingRef.current = false
      setStarting(false)
    })
  }, [startChat, t, tab.actions])

  const handleSelect = useCallback((id: string) => {
    const choice = parseDirectChatMenuChoice(id)
    if (choice !== undefined) launch(choice)
  }, [launch])

  const disabled = starting || (featureView.status === 'ready' && !featureView.features.chatToolsEnabled)
  const iconSize = description === undefined ? 22 : 26

  return (
    <div style={styles.guideEntry} data-sidebar-right-guide-entry={kind} data-direct-chat-guide="">
      <Button
        variant="ghost"
        style={styles.guideMain}
        disabled={disabled}
        aria-label={description === undefined ? title : `${title} ${description}`}
        data-direct-chat-launch=""
        onClick={() => { launch() }}
      />
      <span style={styles.guideIcon} aria-hidden="true">
        <DirectChatGlyph size={iconSize} />
      </span>
      <span style={styles.guideText}>
        <span style={styles.guideTitleRow}>
          <span style={styles.guideTitle} aria-hidden="true">{starting ? t('directChatStarting') : title}</span>
          <span style={styles.guideMenuWrap}>
            <Menu
              open={open}
              portal
              autoFocus
              align="end"
              items={items}
              onClose={() => { setOpen(false) }}
              onSelect={handleSelect}
              anchor={(
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<IconChevronDownOutlineRegular size={14} />}
                  style={styles.guideTrigger}
                  disabled={disabled}
                  aria-label={t('newDirectChatSelectAria')}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  data-direct-chat-menu-trigger=""
                  onClick={() => { setOpen(value => !value) }}
                />
              )}
            />
          </span>
        </span>
        {description !== undefined && error === undefined ? (
          <span style={styles.guideDescription} aria-hidden="true">{description}</span>
        ) : null}
        {error !== undefined ? (
          <p style={styles.guideError} role="alert" data-direct-chat-error="">{error}</p>
        ) : null}
      </span>
    </div>
  )
}

export type DirectChatTabStarterProps = DirectChatGuideInjected & {
  readonly useTabInfo: TabInfoHook
  readonly t: PanelTranslate
}

/**
 * Starts by tab record (D93). The key is the tab's record-lifetime signal, stable
 * across body remounts (session switch) and released with the record. A success
 * stays until a mounted body opens it; a failure is dropped so Retry or the next
 * mount starts again.
 */
const starterStarts = new WeakMap<AbortSignal, Promise<StartChatResult>>()

/**
 * Fallback tab body when `acp-resume.direct` is opened via Guide's More menu or
 * `openTab`: starts a default direct chat on mount and replaces itself with the
 * opened detail resource tab.
 */
export function DirectChatTabStarter({ startChat, useTabInfo, t }: DirectChatTabStarterProps): ReactNode {
  const { tab } = useTabInfo()
  const [error, setError] = useState<string | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  const latest = useRef({ startChat, t, actions: tab.actions })
  latest.current = { startChat, t, actions: tab.actions }
  const record = tab.signal

  useEffect(() => {
    let cancelled = false
    setError(undefined)
    let pending = record === undefined ? undefined : starterStarts.get(record)
    if (pending === undefined) {
      pending = latest.current.startChat()
      if (record !== undefined) starterStarts.set(record, pending)
    }
    const mine = pending
    mine.then(
      (res) => {
        if (cancelled) return
        if (record !== undefined && starterStarts.get(record) === mine) starterStarts.delete(record)
        latest.current.actions.openResource(chatAddress(res.chatId), { replaceTab: true })
      },
      (err: unknown) => {
        if (record !== undefined && starterStarts.get(record) === mine) starterStarts.delete(record)
        if (!cancelled) setError(panelStartActionError(err, latest.current.t))
      },
    )
    return () => { cancelled = true }
  }, [attempt, record])

  return (
    <section style={styles.starterRoot} data-direct-chat-starter="">
      {error === undefined ? (
        <p style={styles.starterText}>{t('directChatStarting')}</p>
      ) : (
        <>
          <p style={styles.starterError} role="alert">{error}</p>
          <Button size="sm" variant="outline" onClick={() => { setAttempt(n => n + 1) }}>
            {t('directChatRetry')}
          </Button>
        </>
      )}
    </section>
  )
}
