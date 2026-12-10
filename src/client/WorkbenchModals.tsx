/**
 * Official DSH Modal dialogs for D100 Pure ACP workbench Bots & Groups:
 * - {@link CreateBotModal}
 * - {@link CreateGroupModal}
 * - {@link BotSettingsModal} (profile + host-managed `MEMORY.md` + cascade delete)
 * - {@link GroupSettingsModal} (name/defaultCwd + member management + dissolve)
 *
 * Strictly uses official `@deepseek-ai/dsh-client-ui-primitives` (`Modal`, `Input`,
 * `Button`, `Menu`, `MenuItemButton`, `Tag`, `Pill`), `data-modal-autofocus`
 * (never React `autoFocus`), DSH `--dsw-*` tokens, and `FONT_SIZE_*` tokens.
 *
 * @module dsh-acp-resume/client/WorkbenchModals
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { BackendStatus } from '../backend-status.ts'
import type {
  BackendStatusSourceFace,
  BackendStatusView,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
} from './face.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconChevronDownOutlineRegular,
  Input,
  META_DOT_COMPACT_STYLE,
  Menu,
  MenuItemButton,
  MetaDot,
  Modal,
  PanelCard,
  Tag,
} from './panel-chrome.tsx'
import { shortenDisplayPath } from './path-display.ts'

const MEMORY_MAX_BYTES = 8 * 1024
const NO_BACKENDS: Observable<BackendStatusView | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

function utf8ByteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).byteLength
  } catch {
    return text.length
  }
}

function formatByteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function isDuplicateBotError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes('already exists')
}

const styles = {
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    minWidth: 0,
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  labelRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  label: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
  },
  hint: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  error: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-state-error-primary)',
    overflowWrap: 'anywhere',
  },
  textarea: {
    width: '100%',
    minHeight: 72,
    boxSizing: 'border-box',
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: 1.45,
    resize: 'vertical',
  },
  memoryReadonlyBox: {
    width: '100%',
    minHeight: 84,
    maxHeight: 200,
    overflowY: 'auto',
    boxSizing: 'border-box',
    margin: 0,
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: 'var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  convertLinkRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 2,
  },
  cwdRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  cwdDisplay: {
    flex: 1,
    minWidth: 0,
    padding: '6px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  memberList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    maxHeight: 180,
    overflowY: 'auto',
    padding: 2,
  },
  memberRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 10px',
    minWidth: 0,
  },
  memberCheckLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flex: 1,
    cursor: 'pointer',
  },
  memberInfo: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    flex: 1,
    gap: 1,
  },
  memberName: {
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  memberCwd: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dangerZone: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 10,
    marginTop: 4,
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
  },
  backendTrigger: {
    width: '100%',
    justifyContent: 'space-between',
  },
} satisfies Record<string, CSSProperties>

function unreadyReasonText(row: BackendStatus, t: PanelTranslate): string {
  if (row.readiness === 'needs-login') return t('directChatBackendNeedsLogin', { name: row.label })
  if (row.readiness === 'needs-configuration') return t('directChatBackendNeedsConfig', { name: row.label })
  if (row.readiness === 'unverified') return t('directChatBackendUnverified', { name: row.label })
  return t('directChatBackendUnavailable', { name: row.label })
}

function BackendPicker({
  backendStatus,
  value,
  onChange,
  t,
}: {
  readonly backendStatus?: BackendStatusSourceFace
  readonly value: string | undefined
  readonly onChange: (next: string | undefined) => void
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const source = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  // R2-7: Read cached backend snapshot passively when closed (zero idle polling) so raw `default` displays its resolved CLI label (`kiro-cli`).
  const passiveRows = !open && backendStatus !== undefined ? (backendStatus.getSnapshot().data?.backends ?? []) : []
  const rows = open ? (view?.data?.backends ?? []) : passiveRows
  const currentLabel = useMemo(() => {
    if (value === undefined || value === '') return t('workbenchBotBackendDefault')
    const found = rows.find(r => r.id === value)
    return found?.label ?? value
  }, [rows, t, value])

  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      minWidthFromAnchor
      anchor={(
        <Button
          size="sm"
          variant="outline"
          style={styles.backendTrigger}
          data-bot-backend-picker=""
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => { setOpen(v => !v) }}
        >
          <span>{currentLabel}</span>
          <IconChevronDownOutlineRegular size={12} />
        </Button>
      )}
    >
      <MenuItemButton
        current={value === undefined || value === ''}
        onSelect={() => { onChange(undefined); setOpen(false) }}
      >
        {t('workbenchBotBackendDefault')}
      </MenuItemButton>
      {rows.map(row => {
        const ready = row.readiness === 'ready'
        return (
          <MenuItemButton
            key={row.id}
            current={value === row.id}
            disabled={!ready}
            disabledReason={ready ? undefined : unreadyReasonText(row, t)}
            onSelect={() => { onChange(row.id); setOpen(false) }}
          >
            {row.label}
          </MenuItemButton>
        )
      })}
    </Menu>
  )
}

/** Candidate member item shown in CreateGroupModal / GroupSettingsModal (Bots only, D101-B §5.3). */
export interface EligibleGroupCandidate {
  readonly chatId: string
  readonly name: string
  readonly cwd: string
  readonly backendDisplay?: string
  readonly botId: string
}

/** Non-zombie ungrouped standalone quick-direct chat offered as a "Convert to Bot & add" escape hatch (D101-B §5.3). */
export interface ConvertibleQuickDirect {
  readonly chatId: string
  readonly name: string
  readonly cwd: string
}

export interface CreateBotModalProps {
  readonly open: boolean
  readonly initialName?: string
  readonly initialCwd?: string
  readonly backendStatus?: BackendStatusSourceFace
  readonly pickDirectory?: () => Promise<string | null>
  readonly onCreate: (input: {
    readonly name: string
    readonly purpose: string
    readonly backend?: string
    readonly defaultCwd?: string
  }) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for creating a persistent D100 Bot. */
export function CreateBotModal({
  open,
  initialName,
  initialCwd,
  backendStatus,
  pickDirectory,
  onCreate,
  onClose,
  t,
}: CreateBotModalProps): ReactNode {
  const [name, setName] = useState(initialName ?? '')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [cwd, setCwd] = useState<string | undefined>(initialCwd)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setName(initialName ?? '')
    setPurpose('')
    setBackend(undefined)
    setCwd(initialCwd)
    setError(undefined)
    setSubmitting(false)
  }, [open, initialCwd, initialName])

  const handlePickCwd = useCallback(async () => {
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') {
      setCwd(picked.trim())
    }
  }, [pickDirectory])

  const submit = useCallback(async () => {
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    setSubmitting(true)
    setError(undefined)
    try {
      await onCreate({
        name: trimmed,
        purpose: purpose.trim(),
        ...(backend === undefined ? {} : { backend }),
        ...(cwd === undefined ? {} : { defaultCwd: cwd }),
      })
      onClose()
    } catch (err: unknown) {
      setError(isDuplicateBotError(err) ? t('workbenchBotDuplicateName') : t('workbenchActionFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [backend, cwd, name, onClose, onCreate, purpose, t])

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('workbenchCreateBotTitle')}
      closeLabel={t('dismiss')}
      footer={(
        <>
          <Button variant="outline" disabled={submitting} onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={submitting || name.trim() === ''}
            data-create-bot-submit=""
            onClick={() => { void submit() }}
          >
            {submitting ? t('workbenchGroupCreating') : t('workbenchCreateBotSubmit')}
          </Button>
        </>
      )}
    >
      <div style={styles.form} data-create-bot-modal="">
        {error !== undefined ? <p role="alert" style={styles.error}>{error}</p> : null}
        <div style={styles.field}>
          <label style={styles.label} htmlFor="acp-create-bot-name">{t('workbenchBotNameLabel')}</label>
          <Input
            id="acp-create-bot-name"
            data-modal-autofocus=""
            data-bot-name-input=""
            value={name}
            maxLength={64}
            placeholder={t('workbenchBotNamePlaceholder')}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
            onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !composingRef.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </div>
        <div style={styles.field}>
          <label style={styles.label} htmlFor="acp-create-bot-purpose">{t('workbenchBotPurposeLabel')}</label>
          <textarea
            id="acp-create-bot-purpose"
            style={styles.textarea}
            data-bot-purpose-input=""
            value={purpose}
            placeholder={t('workbenchBotPurposePlaceholder')}
            onChange={e => { setPurpose(e.target.value) }}
          />
        </div>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchBotBackendLabel')}</span>
          <BackendPicker backendStatus={backendStatus} value={backend} onChange={setBackend} t={t} />
        </div>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchBotCwdLabel')}</span>
          <div style={styles.cwdRow}>
            <span style={styles.cwdDisplay} title={cwd ?? t('workbenchWorkspaceDefault')}>
              {cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd)}
            </span>
            {pickDirectory !== undefined ? (
              <Button size="sm" variant="outline" onClick={() => { void handlePickCwd() }}>
                {t('workbenchBotCwdPick')}
              </Button>
            ) : null}
            {cwd !== undefined ? (
              <Button size="sm" variant="ghost" onClick={() => { setCwd(undefined) }}>
                {t('workbenchBotCwdClear')}
              </Button>
            ) : null}
          </div>
          <p style={styles.hint}>{t('workbenchBotCwdFixedHint')}</p>
        </div>
      </div>
    </Modal>
  )
}

export interface CreateGroupModalProps {
  readonly open: boolean
  readonly candidates: readonly EligibleGroupCandidate[]
  readonly convertibleQuickDirects?: readonly ConvertibleQuickDirect[]
  readonly onConvertQuickDirect?: (chat: ConvertibleQuickDirect) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly onCreate: (input: {
    readonly name: string
    readonly defaultCwd?: string
    readonly hostChatId?: string
    readonly memberChatIds: readonly string[]
  }) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

function ConvertQuickDirectLink({
  items,
  onConvert,
  t,
}: {
  readonly items: readonly ConvertibleQuickDirect[] | undefined
  readonly onConvert: ((chat: ConvertibleQuickDirect) => void) | undefined
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  if (items === undefined || items.length === 0 || onConvert === undefined) return null
  if (items.length === 1) {
    const only = items[0]!
    return (
      <div style={styles.convertLinkRow}>
        <Button
          size="sm"
          variant="ghost"
          style={GHOST_LINK_STYLE}
          data-convert-quick-direct=""
          onClick={() => { onConvert(only) }}
        >
          {t('workbenchConvertQuickDirect')}
        </Button>
      </div>
    )
  }
  return (
    <div style={styles.convertLinkRow}>
      <Menu
        open={menuOpen}
        onClose={() => { setMenuOpen(false) }}
        portal
        anchor={(
          <Button
            size="sm"
            variant="ghost"
            style={GHOST_LINK_STYLE}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            data-convert-quick-direct=""
            onClick={() => { setMenuOpen(v => !v) }}
          >
            {t('workbenchConvertQuickDirect')}
          </Button>
        )}
      >
        {items.map(item => (
          <MenuItemButton
            key={item.chatId}
            onSelect={() => { setMenuOpen(false); onConvert(item) }}
          >
            <span>{item.name}</span>
            <MetaDot style={META_DOT_COMPACT_STYLE} />
            <span>{shortenDisplayPath(item.cwd)}</span>
          </MenuItemButton>
        ))}
      </Menu>
    </div>
  )
}

/** Official Modal for creating a workbench Group with required Main Bot selection (D100 A1 + B3 + D101-B §5.3). */
export function CreateGroupModal({
  open,
  candidates,
  convertibleQuickDirects,
  onConvertQuickDirect,
  pickDirectory,
  onCreate,
  onClose,
  t,
}: CreateGroupModalProps): ReactNode {
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [hostChatId, setHostChatId] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setCwd(undefined)
    setSelected(new Set())
    setHostChatId(undefined)
    setError(undefined)
    setSubmitting(false)
  }, [open])

  const toggleMember = (chatId: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(chatId)) {
        next.delete(chatId)
        setHostChatId(current => (current === chatId ? [...next][0] : current))
      } else {
        next.add(chatId)
        setHostChatId(current => current ?? chatId)
      }
      return next
    })
    if (error !== undefined) setError(undefined)
  }

  const handlePickCwd = useCallback(async () => {
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') setCwd(picked.trim())
  }, [pickDirectory])

  const submit = useCallback(async () => {
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    const effectiveHost = hostChatId !== undefined && selected.has(hostChatId) ? hostChatId : undefined
    setSubmitting(true)
    setError(undefined)
    try {
      await onCreate({
        name: trimmed,
        ...(cwd === undefined ? {} : { defaultCwd: cwd }),
        ...(effectiveHost === undefined ? {} : { hostChatId: effectiveHost }),
        memberChatIds: [...selected],
      })
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [cwd, hostChatId, name, onClose, onCreate, selected, t])

  const canCreate = !submitting && name.trim() !== ''

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('workbenchCreateGroupTitle')}
      closeLabel={t('dismiss')}
      footer={(
        <>
          <Button variant="outline" disabled={submitting} onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={!canCreate}
            data-create-group-submit=""
            onClick={() => { void submit() }}
          >
            {submitting ? t('workbenchGroupCreating') : t('workbenchCreateGroupSubmit')}
          </Button>
        </>
      )}
    >
      <div style={styles.form} data-create-group-modal="">
        {error !== undefined ? <p role="alert" style={styles.error}>{error}</p> : null}
        <div style={styles.field}>
          <label style={styles.label} htmlFor="acp-create-group-name">{t('workbenchGroupNameLabel')}</label>
          <Input
            id="acp-create-group-name"
            data-modal-autofocus=""
            data-group-name-input=""
            value={name}
            maxLength={64}
            placeholder={t('workbenchGroupNamePlaceholder')}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
            onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !composingRef.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </div>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchGroupCwdLabel')}</span>
          <div style={styles.cwdRow}>
            <span style={styles.cwdDisplay} title={cwd ?? t('workbenchWorkspaceDefault')}>
              {cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd)}
            </span>
            {pickDirectory !== undefined ? (
              <Button size="sm" variant="outline" onClick={() => { void handlePickCwd() }}>
                {t('workbenchBotCwdPick')}
              </Button>
            ) : null}
            {cwd !== undefined ? (
              <Button size="sm" variant="ghost" onClick={() => { setCwd(undefined) }}>
                {t('workbenchBotCwdClear')}
              </Button>
            ) : null}
          </div>
          <p style={styles.hint}>{t('workbenchGroupCwdHint')}</p>
        </div>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchGroupMembersLabel')}</span>
          {candidates.length === 0 ? (
            <p style={styles.hint}>{t('workbenchGroupNoEligibleMembers')}</p>
          ) : (
            <div style={styles.memberList} data-group-candidates="">
              {candidates.map(candidate => {
                const isChecked = selected.has(candidate.chatId)
                const isHost = isChecked && hostChatId === candidate.chatId
                return (
                  <PanelCard key={candidate.chatId} style={styles.memberRow} data-group-candidate={candidate.chatId}>
                    <label style={styles.memberCheckLabel}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => { toggleMember(candidate.chatId) }}
                      />
                      <span style={styles.memberInfo}>
                        <span style={styles.memberName}>{candidate.name}</span>
                        <span style={styles.memberCwd} title={candidate.cwd}>
                          {shortenDisplayPath(candidate.cwd)}
                          {candidate.backendDisplay !== undefined ? (
                            <>
                              <MetaDot style={META_DOT_COMPACT_STYLE} />
                              {candidate.backendDisplay}
                            </>
                          ) : null}
                        </span>
                      </span>
                    </label>
                    {isChecked ? (
                      isHost ? (
                        <Tag tone="info">{t('workbenchGroupHostBadge')}</Tag>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-create-group-set-host={candidate.chatId}
                          onClick={() => { setHostChatId(candidate.chatId) }}
                        >
                          {t('workbenchGroupSetHost')}
                        </Button>
                      )
                    ) : null}
                  </PanelCard>
                )
              })}
            </div>
          )}
          <ConvertQuickDirectLink
            items={convertibleQuickDirects}
            onConvert={onConvertQuickDirect === undefined ? undefined : chat => { onClose(); onConvertQuickDirect(chat) }}
            t={t}
          />
          <p style={styles.hint} data-group-privacy-notice="">{t('workbenchGroupPrivacyNotice')}</p>
        </div>
      </div>
    </Modal>
  )
}

export interface BotSettingsModalProps {
  readonly open: boolean
  readonly bot: PanelBotProfile | undefined
  readonly backendStatus?: BackendStatusSourceFace
  readonly readMemory: (botId: string) => Promise<string>
  readonly onSave: (botId: string, patch: {
    readonly name: string
    readonly purpose: string
    readonly backend: string | null
  }) => Promise<void>
  readonly onDelete: (botId: string) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for editing a Bot's profile, long-term Memory, and deleting the Bot (workspace is read-only per D100 A5). */
export function BotSettingsModal({
  open,
  bot,
  backendStatus,
  readMemory,
  onSave,
  onDelete,
  onClose,
  t,
}: BotSettingsModalProps): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [memory, setMemory] = useState('')
  const [loadingMemory, setLoadingMemory] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open || bot === undefined) return
    setName(bot.name)
    setPurpose(bot.purpose)
    setBackend(bot.backend)
    setError(undefined)
    setConfirmDelete(false)
    setLoadingMemory(true)
    let alive = true
    readMemory(bot.id).then(
      content => { if (alive) { setMemory(content); setLoadingMemory(false) } },
      () => { if (alive) { setMemory(''); setLoadingMemory(false) } },
    )
    return () => { alive = false }
  }, [bot, open, readMemory])

  const memoryBytes = useMemo(() => utf8ByteLength(memory), [memory])

  const submit = useCallback(async () => {
    if (bot === undefined) return
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    setSaving(true)
    setError(undefined)
    try {
      await onSave(bot.id, {
        name: trimmed,
        purpose: purpose.trim(),
        backend: backend ?? null,
      })
      onClose()
    } catch (err: unknown) {
      setError(isDuplicateBotError(err) ? t('workbenchBotDuplicateName') : t('workbenchActionFailed'))
    } finally {
      setSaving(false)
    }
  }, [backend, bot, name, onClose, onSave, purpose, t])

  const handleDelete = useCallback(async () => {
    if (bot === undefined) return
    setSaving(true)
    setError(undefined)
    try {
      await onDelete(bot.id)
      setConfirmDelete(false)
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
      setConfirmDelete(false)
    } finally {
      setSaving(false)
    }
  }, [bot, onClose, onDelete, t])

  if (bot === undefined) return null

  return (
    <>
      <Modal
        open={open && !confirmDelete}
        onClose={onClose}
        title={t('workbenchBotSettings')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={saving || loadingMemory || name.trim() === ''}
              data-bot-settings-save=""
              onClick={() => { void submit() }}
            >
              {saving ? t('workbenchGroupSaving') : t('workbenchGroupSave')}
            </Button>
          </>
        )}
      >
        <div style={styles.form} data-bot-settings-modal="">
          {error !== undefined ? <p role="alert" style={styles.error}>{error}</p> : null}
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-edit-bot-name">{t('workbenchBotNameLabel')}</label>
            <Input
              id="acp-edit-bot-name"
              data-modal-autofocus=""
              value={name}
              maxLength={64}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !composingRef.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-edit-bot-purpose">{t('workbenchBotPurposeLabel')}</label>
            <textarea
              id="acp-edit-bot-purpose"
              style={styles.textarea}
              value={purpose}
              placeholder={t('workbenchBotPurposePlaceholder')}
              onChange={e => { setPurpose(e.target.value) }}
            />
          </div>
          <div style={styles.field}>
            <span style={styles.label}>{t('workbenchBotBackendLabel')}</span>
            <BackendPicker backendStatus={backendStatus} value={backend} onChange={setBackend} t={t} />
          </div>
          <div style={styles.field}>
            <span style={styles.label}>{t('workbenchBotCwdLabel')}</span>
            <div style={styles.cwdRow}>
              <span style={styles.cwdDisplay} data-bot-cwd-readonly="" title={bot.defaultCwd ?? t('workbenchWorkspaceDefault')}>
                {bot.defaultCwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(bot.defaultCwd)}
              </span>
            </div>
            <p style={styles.hint}>{t('workbenchBotCwdFixedHint')}</p>
          </div>
          <div style={styles.field}>
            <div style={styles.labelRow}>
              <span style={styles.label}>{t('workbenchBotMemoryLabel')}</span>
              <Tag tone={memoryBytes > MEMORY_MAX_BYTES ? 'warning' : 'neutral'}>
                {t('workbenchBotMemoryBytes', { used: formatByteCount(memoryBytes) })}
              </Tag>
            </div>
            <pre
              style={styles.memoryReadonlyBox}
              data-bot-memory-readonly=""
              aria-label={t('workbenchBotMemoryLabel')}
            >
              {loadingMemory ? t('loading') : memory.trim() === '' ? t('workbenchBotMemoryEmpty') : memory}
            </pre>
            <p style={styles.hint}>{t('workbenchBotMemoryHint')}</p>
          </div>
          <div style={styles.dangerZone}>
            <span style={styles.hint}>{t('workbenchBotDeleteHint')}</span>
            <Button
              size="sm"
              variant="outline"
              style={{ flex: 'none', whiteSpace: 'nowrap' }}
              disabled={saving}
              data-bot-delete-trigger=""
              onClick={() => { setConfirmDelete(true) }}
            >
              {t('workbenchBotDelete')}
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        open={open && confirmDelete}
        tone="warning"
        onClose={() => { setConfirmDelete(false) }}
        title={t('workbenchBotDeleteTitle', { name: bot.name })}
        description={t('workbenchBotDeleteBody')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus="" disabled={saving} onClick={() => { setConfirmDelete(false) }}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={saving} data-bot-delete-confirm="" onClick={() => { void handleDelete() }}>
              {t('delete')}
            </Button>
          </>
        )}
      />
    </>
  )
}

export interface GroupSettingsModalProps {
  readonly open: boolean
  readonly group: PanelGroupRecord | undefined
  readonly memberChats: readonly (PanelChat & { readonly displayName: string })[]
  readonly candidates: readonly EligibleGroupCandidate[]
  readonly convertibleQuickDirects?: readonly ConvertibleQuickDirect[]
  readonly onConvertQuickDirect?: (chat: ConvertibleQuickDirect, group: PanelGroupRecord) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly onUpdate: (groupId: string, patch: { readonly name: string; readonly defaultCwd: string | null; readonly hostChatId?: string }) => Promise<void>
  readonly onAddMember: (groupId: string, chatId: string) => Promise<void>
  readonly onRemoveMember: (groupId: string, chatId: string) => Promise<void>
  readonly onCreateBotInGroup?: (group: PanelGroupRecord) => void
  readonly onDelete: (groupId: string) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for editing a Group's settings, Main Bot, managing members, and dissolving the Group. */
export function GroupSettingsModal({
  open,
  group,
  memberChats,
  candidates,
  convertibleQuickDirects,
  onConvertQuickDirect,
  pickDirectory,
  onUpdate,
  onAddMember,
  onRemoveMember,
  onCreateBotInGroup,
  onDelete,
  onClose,
  t,
}: GroupSettingsModalProps): ReactNode {
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState<string | undefined>(undefined)
  const [hostChatId, setHostChatId] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open || group === undefined) return
    setName(group.name)
    setCwd(group.defaultCwd)
    setHostChatId(group.hostChatId)
    setError(undefined)
    setConfirmDelete(false)
    setBusy(false)
  }, [group, open])

  const handlePickCwd = useCallback(async () => {
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') setCwd(picked.trim())
  }, [pickDirectory])

  const save = useCallback(async () => {
    if (group === undefined) return
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const validHost = hostChatId !== undefined && memberChats.some(m => m.chatId === hostChatId) ? hostChatId : undefined
      await onUpdate(group.id, {
        name: trimmed,
        defaultCwd: cwd ?? null,
        ...(validHost === undefined ? {} : { hostChatId: validHost }),
      })
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
    } finally {
      setBusy(false)
    }
  }, [cwd, group, hostChatId, memberChats, name, onClose, onUpdate, t])

  const handleDelete = useCallback(async () => {
    if (group === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      await onDelete(group.id)
      setConfirmDelete(false)
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
      setConfirmDelete(false)
    } finally {
      setBusy(false)
    }
  }, [group, onClose, onDelete, t])

  if (group === undefined) return null

  return (
    <>
      <Modal
        open={open && !confirmDelete}
        onClose={onClose}
        title={t('workbenchGroupSettings')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={busy || name.trim() === ''}
              data-group-settings-save=""
              onClick={() => { void save() }}
            >
              {busy ? t('workbenchGroupSaving') : t('workbenchGroupSave')}
            </Button>
          </>
        )}
      >
        <div style={styles.form} data-group-settings-modal="">
          {error !== undefined ? <p role="alert" style={styles.error}>{error}</p> : null}
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-edit-group-name">{t('workbenchGroupNameLabel')}</label>
            <Input
              id="acp-edit-group-name"
              data-modal-autofocus=""
              value={name}
              maxLength={64}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !composingRef.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  void save()
                }
              }}
            />
          </div>
          <div style={styles.field}>
            <span style={styles.label}>{t('workbenchGroupCwdLabel')}</span>
            <div style={styles.cwdRow}>
              <span style={styles.cwdDisplay} title={cwd ?? t('workbenchWorkspaceDefault')}>
                {cwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(cwd)}
              </span>
              {pickDirectory !== undefined ? (
                <Button size="sm" variant="outline" onClick={() => { void handlePickCwd() }}>
                  {t('workbenchBotCwdPick')}
                </Button>
              ) : null}
              {cwd !== undefined ? (
                <Button size="sm" variant="ghost" onClick={() => { setCwd(undefined) }}>
                  {t('workbenchBotCwdClear')}
                </Button>
              ) : null}
            </div>
            <p style={styles.hint}>{t('workbenchGroupCwdHint')}</p>
          </div>
          <div style={styles.field}>
            <div style={styles.labelRow}>
              <span style={styles.label}>{t('roomHeaderMembers', { count: memberChats.length })}</span>
              {onCreateBotInGroup !== undefined ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { onClose(); onCreateBotInGroup(group) }}
                >
                  {t('workbenchGroupNewBotInGroup')}
                </Button>
              ) : null}
            </div>
            {memberChats.length === 0 ? (
              <p style={styles.hint}>{t('workbenchNoMembers')}</p>
            ) : (
              <div style={styles.memberList}>
                {memberChats.map(member => {
                  const isHost = hostChatId === member.chatId
                  return (
                    <PanelCard key={member.chatId} style={styles.memberRow}>
                      <span style={styles.memberInfo}>
                        <span style={styles.memberName}>{member.displayName}</span>
                        <span style={styles.memberCwd} title={member.cwd}>
                          {shortenDisplayPath(member.cwd)}
                          {member.backendDisplay !== undefined ? (
                            <>
                              <MetaDot style={META_DOT_COMPACT_STYLE} />
                              {member.backendDisplay}
                            </>
                          ) : null}
                        </span>
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' }}>
                        {isHost ? (
                          <Tag tone="info">{t('workbenchGroupHostBadge')}</Tag>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            data-group-set-host={member.chatId}
                            onClick={() => { setHostChatId(member.chatId) }}
                          >
                            {t('workbenchGroupSetHost')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          data-group-remove-member={member.chatId}
                          aria-label={t('workbenchGroupRemoveMemberAria', { name: member.displayName })}
                          onClick={() => {
                            setBusy(true)
                            setError(undefined)
                            onRemoveMember(group.id, member.chatId)
                              .catch(() => { setError(t('workbenchActionFailed')) })
                              .finally(() => { setBusy(false) })
                          }}
                        >
                          {t('workbenchGroupRemoveMember')}
                        </Button>
                      </span>
                    </PanelCard>
                  )
                })}
              </div>
            )}
          </div>
          {candidates.length > 0 || (convertibleQuickDirects !== undefined && convertibleQuickDirects.length > 0) ? (
            <div style={styles.field}>
              <span style={styles.label}>{t('workbenchGroupAddMember')}</span>
              {candidates.length > 0 ? (
                <>
                  <p style={styles.hint} data-group-privacy-notice="">{t('workbenchGroupPrivacyNotice')}</p>
                  <div style={styles.memberList} data-group-candidates="">
                    {candidates.map(candidate => (
                      <PanelCard key={candidate.chatId} style={styles.memberRow} data-group-candidate={candidate.chatId}>
                        <span style={styles.memberInfo}>
                          <span style={styles.memberName}>{candidate.name}</span>
                          <span style={styles.memberCwd} title={candidate.cwd}>{shortenDisplayPath(candidate.cwd)}</span>
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setBusy(true)
                            setError(undefined)
                            onAddMember(group.id, candidate.chatId)
                              .catch(() => { setError(t('workbenchActionFailed')) })
                              .finally(() => { setBusy(false) })
                          }}
                        >
                          {t('workbenchGroupAddMember')}
                        </Button>
                      </PanelCard>
                    ))}
                  </div>
                </>
              ) : (
                <p style={styles.hint}>{t('workbenchGroupNoEligibleMembers')}</p>
              )}
              <ConvertQuickDirectLink
                items={convertibleQuickDirects}
                onConvert={onConvertQuickDirect === undefined ? undefined : chat => { onClose(); onConvertQuickDirect(chat, group) }}
                t={t}
              />
            </div>
          ) : null}
          <div style={styles.dangerZone}>
            <span style={styles.hint}>{t('workbenchGroupDeleteHint')}</span>
            <Button size="sm" variant="outline" disabled={busy} data-group-delete-trigger="" onClick={() => { setConfirmDelete(true) }}>
              {t('workbenchGroupDelete')}
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        open={open && confirmDelete}
        tone="warning"
        onClose={() => { setConfirmDelete(false) }}
        title={t('workbenchGroupDeleteTitle', { name: group.name })}
        description={t('workbenchGroupDeleteBody')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus="" disabled={busy} onClick={() => { setConfirmDelete(false) }}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={busy} data-group-delete-confirm="" onClick={() => { void handleDelete() }}>
              {t('workbenchGroupDelete')}
            </Button>
          </>
        )}
      />
    </>
  )
}
