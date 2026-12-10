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

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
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
  return `${(bytes / 1024).toFixed(1)} KiB`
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
  memoryTextarea: {
    width: '100%',
    minHeight: 140,
    boxSizing: 'border-box',
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    resize: 'vertical',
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
  const rows = view?.data?.backends ?? []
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

/** Candidate member item shown in CreateGroupModal / GroupSettingsModal. */
export interface EligibleGroupCandidate {
  readonly chatId: string
  readonly name: string
  readonly cwd: string
  readonly backendDisplay?: string
  readonly botId?: string
}

export interface CreateBotModalProps {
  readonly open: boolean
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
  initialCwd,
  backendStatus,
  pickDirectory,
  onCreate,
  onClose,
  t,
}: CreateBotModalProps): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [cwd, setCwd] = useState<string | undefined>(initialCwd)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!open) return
    setName('')
    setPurpose('')
    setBackend(undefined)
    setCwd(initialCwd)
    setError(undefined)
    setSubmitting(false)
  }, [open, initialCwd])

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
    } catch {
      setError(t('workbenchActionFailed'))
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
            onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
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
        </div>
      </div>
    </Modal>
  )
}

export interface CreateGroupModalProps {
  readonly open: boolean
  readonly candidates: readonly EligibleGroupCandidate[]
  readonly pickDirectory?: () => Promise<string | null>
  readonly onCreate: (input: {
    readonly name: string
    readonly defaultCwd?: string
    readonly memberChatIds: readonly string[]
  }) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for creating a workbench Group. */
export function CreateGroupModal({
  open,
  candidates,
  pickDirectory,
  onCreate,
  onClose,
  t,
}: CreateGroupModalProps): ReactNode {
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!open) return
    setName('')
    setCwd(undefined)
    setSelected(new Set())
    setError(undefined)
    setSubmitting(false)
  }, [open])

  const toggleMember = (chatId: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(chatId)) next.delete(chatId)
      else next.add(chatId)
      return next
    })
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
    setSubmitting(true)
    setError(undefined)
    try {
      await onCreate({
        name: trimmed,
        ...(cwd === undefined ? {} : { defaultCwd: cwd }),
        memberChatIds: [...selected],
      })
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [cwd, name, onClose, onCreate, selected, t])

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
            disabled={submitting || name.trim() === ''}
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
            onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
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
            <div style={styles.memberList}>
              {candidates.map(candidate => (
                <PanelCard key={candidate.chatId} style={styles.memberRow}>
                  <label style={styles.memberCheckLabel}>
                    <input
                      type="checkbox"
                      checked={selected.has(candidate.chatId)}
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
                </PanelCard>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

export interface BotSettingsModalProps {
  readonly open: boolean
  readonly bot: PanelBotProfile | undefined
  readonly backendStatus?: BackendStatusSourceFace
  readonly pickDirectory?: () => Promise<string | null>
  readonly readMemory: (botId: string) => Promise<string>
  readonly onSave: (botId: string, patch: {
    readonly name: string
    readonly purpose: string
    readonly backend: string | null
    readonly defaultCwd: string | null
    readonly memory: string
  }) => Promise<void>
  readonly onDelete: (botId: string) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for editing a Bot's profile, `MEMORY.md`, and deleting the Bot. */
export function BotSettingsModal({
  open,
  bot,
  backendStatus,
  pickDirectory,
  readMemory,
  onSave,
  onDelete,
  onClose,
  t,
}: BotSettingsModalProps): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [cwd, setCwd] = useState<string | undefined>(undefined)
  const [memory, setMemory] = useState('')
  const [loadingMemory, setLoadingMemory] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!open || bot === undefined) return
    setName(bot.name)
    setPurpose(bot.purpose)
    setBackend(bot.backend)
    setCwd(bot.defaultCwd)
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

  const handlePickCwd = useCallback(async () => {
    if (!pickDirectory) return
    const picked = await pickDirectory().catch(() => null)
    if (typeof picked === 'string' && picked.trim() !== '') setCwd(picked.trim())
  }, [pickDirectory])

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
        defaultCwd: cwd ?? null,
        memory,
      })
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
    } finally {
      setSaving(false)
    }
  }, [backend, bot, cwd, memory, name, onClose, onSave, purpose, t])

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
              onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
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
          </div>
          <div style={styles.field}>
            <div style={styles.labelRow}>
              <label style={styles.label} htmlFor="acp-edit-bot-memory">{t('workbenchBotMemoryLabel')}</label>
              <Tag tone={memoryBytes > MEMORY_MAX_BYTES ? 'warning' : 'neutral'}>
                {t('workbenchBotMemoryBytes', { used: formatByteCount(memoryBytes) })}
              </Tag>
            </div>
            <textarea
              id="acp-edit-bot-memory"
              style={styles.memoryTextarea}
              data-bot-memory-input=""
              disabled={loadingMemory}
              value={loadingMemory ? t('loading') : memory}
              onChange={e => { setMemory(e.target.value) }}
            />
            <p style={styles.hint}>{t('workbenchBotMemoryHint')}</p>
          </div>
          <div style={styles.dangerZone}>
            <span style={styles.hint}>{t('workbenchBotDelete')}</span>
            <Button size="sm" variant="outline" disabled={saving} data-bot-delete-trigger="" onClick={() => { setConfirmDelete(true) }}>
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
  readonly pickDirectory?: () => Promise<string | null>
  readonly onUpdate: (groupId: string, patch: { readonly name: string; readonly defaultCwd: string | null }) => Promise<void>
  readonly onAddMember: (groupId: string, chatId: string) => Promise<void>
  readonly onRemoveMember: (groupId: string, chatId: string) => Promise<void>
  readonly onCreateBotInGroup?: (group: PanelGroupRecord) => void
  readonly onDelete: (groupId: string) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for editing a Group's settings, managing members, and dissolving the Group. */
export function GroupSettingsModal({
  open,
  group,
  memberChats,
  candidates,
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
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!open || group === undefined) return
    setName(group.name)
    setCwd(group.defaultCwd)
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
      await onUpdate(group.id, { name: trimmed, defaultCwd: cwd ?? null })
      onClose()
    } catch {
      setError(t('workbenchActionFailed'))
    } finally {
      setBusy(false)
    }
  }, [cwd, group, name, onClose, onUpdate, t])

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
              onChange={e => { setName(e.target.value); if (error !== undefined) setError(undefined) }}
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
                {memberChats.map(member => (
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
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={t('workbenchGroupRemoveMemberAria', { name: member.displayName })}
                      onClick={() => {
                        setBusy(true)
                        setError(undefined)
                        onRemoveMember(group.id, member.chatId)
                          .catch(() => { setError(t('workbenchActionFailed')) })
                          .finally(() => { setBusy(false) })
                      }}
                    >
                      {t('delete')}
                    </Button>
                  </PanelCard>
                ))}
              </div>
            )}
          </div>
          {candidates.length > 0 ? (
            <div style={styles.field}>
              <span style={styles.label}>{t('workbenchGroupAddMember')}</span>
              <div style={styles.memberList}>
                {candidates.map(candidate => (
                  <PanelCard key={candidate.chatId} style={styles.memberRow}>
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
            </div>
          ) : null}
          <div style={styles.dangerZone}>
            <span style={styles.hint}>{t('workbenchGroupDelete')}</span>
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
