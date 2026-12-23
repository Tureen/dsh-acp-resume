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
import { isBackendSelectableInPicker, resolveBackendVariant, type BackendStatus, type BackendVariantSpec } from '../backend-status.ts'
import { variantMeetsMinVersion } from '../backend-compatibility.ts'
import { effortKindFor, effortLevelsFor } from '../settings-rules.ts'
import { formatServiceRestartCommand } from '../start-error.ts'
import {
  CopyCommandRow,
  formatWorkbenchActionError as formatWorkbenchError,
  WorkbenchErrorBanner,
  type WorkbenchErrorDisplay,
} from './workbench-error.tsx'
export { formatWorkbenchActionError, WorkbenchErrorBanner, type WorkbenchErrorDisplay } from './workbench-error.tsx'
import type {
  BackendSelectableOptions,
  BackendStatusSourceFace,
  BackendStatusView,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoffPolicy,
  PanelGroupRecord,
  PanelPromoteChatInput,
} from './face.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCopyOutlineRegular,
  Input,
  META_DOT_COMPACT_STYLE,
  MarkdownCompactStyle,
  Menu,
  MenuItemButton,
  MetaDot,
  Modal,
  PanelCard,
  Tag,
  WORKBENCH_MODAL_CONTENT_CLASS,
  WORKBENCH_MODAL_DIALOG_CLASS,
} from './panel-chrome.tsx'
import { BOT_AVATAR_EMOJI_PRESETS, BotAvatar } from './bot-avatar.tsx'
import { formatHybridTime, formatTurnTimeTitle } from './panel-time.ts'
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

/**
 * Middle-truncate long opaque identifiers (e.g. UUID remote session IDs) without losing prefix/suffix
 * recognition or overflowing narrow modal rows (2.1.7). Short IDs (<= `maxChars`) stay unchanged.
 */
export function formatMiddleEllipsis(value: string, maxChars = 24): string {
  const chars = Array.from(value)
  if (chars.length <= maxChars || maxChars < 5) return value
  const keep = maxChars - 1
  const head = Math.ceil(keep / 2)
  const tail = Math.floor(keep / 2)
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`
}

const MEMORY_PREVIEW_MAX_LINES = 3
const MEMORY_PREVIEW_MAX_CHARS = 160

function summarizeMemoryText(
  text: string,
  maxLines = MEMORY_PREVIEW_MAX_LINES,
  maxChars = MEMORY_PREVIEW_MAX_CHARS,
): { readonly preview: string; readonly charCount: number; readonly truncated: boolean } {
  const trimmed = text.trim()
  const totalChars = Array.from(trimmed).length
  if (trimmed === '') return { preview: '', charCount: 0, truncated: false }
  const rawLines = trimmed.split(/\r?\n/)
  let truncated = rawLines.length > maxLines
  const joined = rawLines.slice(0, maxLines).join('\n')
  const chars = Array.from(joined)
  if (chars.length > maxChars) {
    return {
      preview: `${chars.slice(0, maxChars).join('').trimEnd()}…`,
      charCount: totalChars,
      truncated: true,
    }
  }
  return {
    preview: truncated ? `${joined.trimEnd()}…` : joined,
    charCount: totalChars,
    truncated,
  }
}

const MONO_FONT = 'var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))'

const styles = {
  modalBody: {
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
    maxHeight: 140,
    overflowY: 'auto',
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
    minHeight: 40,
    maxHeight: 84,
    overflowY: 'auto',
    boxSizing: 'border-box',
    margin: 0,
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: MONO_FONT,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  memoryCollapsedBox: {
    width: '100%',
    minHeight: 40,
    maxHeight: 74,
    overflow: 'hidden',
    boxSizing: 'border-box',
    margin: 0,
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: MONO_FONT,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  memoryExpandedScroll: {
    width: '100%',
    maxHeight: 220,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    boxSizing: 'border-box',
    padding: '8px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  memorySectionPre: {
    margin: 0,
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: MONO_FONT,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  memoryToggleRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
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
  sessionIdDisplay: {
    flex: 1,
    minWidth: 0,
    padding: '6px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    fontFamily: MONO_FONT,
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
    maxHeight: 168,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    padding: 2,
  },
  candidateList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    maxHeight: 148,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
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
  twoColRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
    gap: 10,
    minWidth: 0,
  },
  pickerText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  errorBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  errorSummaryRow: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 8,
    flexWrap: 'wrap',
    minWidth: 0,
  },
  errorDetailToggle: {
    ...GHOST_LINK_STYLE,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-secondary)',
    textDecoration: 'underline',
    flexShrink: 0,
  },
  errorDetailBox: {
    margin: 0,
    padding: '6px 8px',
    borderRadius: 6,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-2, transparent)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    maxHeight: 140,
    overflowY: 'auto',
  },
} satisfies Record<string, CSSProperties>

function unreadyReasonText(row: BackendStatus, t: PanelTranslate): string {
  if (row.reason === 'service-version-mismatch') {
    const command = formatServiceRestartCommand(row.serviceHome)
    if (row.cliVersion !== undefined && row.serviceVersion !== undefined) {
      return t('backendServiceMismatchTitleWithVersions', {
        cliVersion: row.cliVersion,
        serviceVersion: row.serviceVersion,
        command,
      })
    }
    return t('backendServiceMismatchTitleGeneric', { command })
  }
  if (row.readiness === 'needs-login') {
    if (row.loginCommand !== undefined && row.loginEnvHint !== undefined) {
      return t('backendNeedsLoginTitleWithEnv', { command: row.loginCommand, env: row.loginEnvHint })
    }
    if (row.loginCommand !== undefined) {
      return t('backendNeedsLoginTitleWithCommand', { command: row.loginCommand })
    }
    return t('backendNeedsLoginTitleGeneric')
  }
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
  const [confirmRestartRow, setConfirmRestartRow] = useState<BackendStatus | undefined>(undefined)
  const [restarting, setRestarting] = useState(false)
  const [restartError, setRestartError] = useState<WorkbenchErrorDisplay | undefined>(undefined)
  const source = (open || restarting) && backendStatus !== undefined ? backendStatus : NO_BACKENDS
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  // R2-7: Read cached backend snapshot passively when closed (zero idle polling) so raw `default` displays its resolved CLI label (`kiro-cli`).
  const passiveRows = !(open || restarting) && backendStatus !== undefined ? (backendStatus.getSnapshot().data?.backends ?? []) : []
  const rows = (open || restarting) ? (view?.data?.backends ?? []) : passiveRows
  const defaultBackendRow = useMemo(() => {
    const defaultId = ((open || restarting) ? view?.data?.defaultBackend : backendStatus?.getSnapshot().data?.defaultBackend)
    if (defaultId !== undefined) {
      const found = rows.find(r => r.id === defaultId)
      if (found !== undefined) return found
    }
    return rows.find(r => r.id === 'default') ?? rows.find(r => r.readiness === 'ready')
  }, [backendStatus, open, restarting, rows, view?.data?.defaultBackend])
  const defaultOptionLabel = defaultBackendRow !== undefined
    ? t('workbenchBotBackendDefaultNamed', { name: defaultBackendRow.label })
    : t('workbenchBotBackendDefault')
  const currentLabel = useMemo(() => {
    if (value === undefined || value === '') return defaultOptionLabel
    const found = rows.find(r => r.id === value)
    return found?.label ?? value
  }, [defaultOptionLabel, rows, value])

  const handleConfirmRestart = async (): Promise<void> => {
    const target = confirmRestartRow
    if (target === undefined || backendStatus?.restartService === undefined || restarting) return
    setRestarting(true)
    setRestartError(undefined)
    try {
      await backendStatus.restartService(target.id)
      setConfirmRestartRow(undefined)
    } catch (error: unknown) {
      setConfirmRestartRow(undefined)
      const formatted = formatWorkbenchError(error, t)
      setRestartError({
        ...formatted,
        copyCommand: formatted.copyCommand ?? formatServiceRestartCommand(target.serviceHome),
      })
    } finally {
      setRestarting(false)
    }
  }

  return (
    <>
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
            onClick={() => {
              setOpen(v => {
                const next = !v
                if (next) void backendStatus?.refreshIfStale?.()
                return next
              })
            }}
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
          {defaultOptionLabel}
        </MenuItemButton>
        {rows.map(row => {
          const selectable = isBackendSelectableInPicker(row, { allowModelRequired: true })
          const modelRequiredSelectable = selectable && row.reason === 'model-required'
          const unverifiedSelectable = selectable && row.readiness !== 'ready' && !modelRequiredSelectable
          const unverifiedBadge = unverifiedSelectable ? t('backendUnverifiedGenericBadge') : undefined
          const unverifiedTitle = unverifiedSelectable
            ? (row.version !== undefined && row.range !== undefined
                ? t('backendUnverifiedVersionTitle', { version: row.version, range: row.range })
                : t('backendUnverifiedGenericBadge'))
            : undefined
          const canRestart = !selectable
            && row.reason === 'service-version-mismatch'
            && row.serviceRestartSupported === true
            && backendStatus?.restartService !== undefined
          const canRetry = !selectable
            && (row.reason === 'probe-timeout' || row.reason === 'service-version-mismatch' || row.readiness === 'unverified' || row.readiness === 'needs-login')
            && backendStatus !== undefined
          const disabledReason = selectable ? undefined : unreadyReasonText(row, t)
          return (
            <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                <MenuItemButton
                  current={value === row.id}
                  disabled={!selectable}
                  disabledReason={disabledReason}
                  onSelect={() => { onChange(row.id); setOpen(false) }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.label}</span>
                    {modelRequiredSelectable ? (
                      <span style={{ flexShrink: 0 }}>
                        <Tag tone="warning">
                          <span data-backend-model-required-badge={row.id} title={t('workbenchBotModelRequiredHint')}>
                            {t('backendModelRequiredBadge')}
                          </span>
                        </Tag>
                      </span>
                    ) : unverifiedBadge !== undefined ? (
                      <span style={{ flexShrink: 0 }}>
                        <Tag tone="warning">
                          <span data-backend-unverified-badge={row.id} title={unverifiedTitle}>{unverifiedBadge}</span>
                        </Tag>
                      </span>
                    ) : row.reason === 'service-version-mismatch' ? (
                      <span style={{ flexShrink: 0 }}>
                        <Tag tone="warning">
                          <span data-backend-service-mismatch-badge={row.id} title={disabledReason}>{t('backendServiceMismatchBadge')}</span>
                        </Tag>
                      </span>
                    ) : row.readiness === 'needs-login' ? (
                      <span style={{ flexShrink: 0 }}>
                        <Tag tone="warning">
                          <span data-backend-needs-login-badge={row.id} title={disabledReason}>{t('backendNeedsLoginBadge')}</span>
                        </Tag>
                      </span>
                    ) : null}
                  </span>
                </MenuItemButton>
              </div>
              {canRestart ? (
                <Button
                  size="sm"
                  variant="primary"
                  style={{ height: 22, padding: '0 8px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
                  data-backend-restart-service-btn={row.id}
                  disabled={restarting}
                  onClick={e => {
                    e.stopPropagation()
                    setOpen(false)
                    setRestartError(undefined)
                    setConfirmRestartRow(row)
                  }}
                >
                  {t('backendRestartService')}
                </Button>
              ) : null}
              {canRetry ? (
                <Button
                  size="sm"
                  variant="ghost"
                  style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 6px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
                  data-backend-retry-btn={row.id}
                  onClick={e => {
                    e.stopPropagation()
                    void backendStatus.check()
                  }}
                >
                  {t('backendRetryProbe')}
                </Button>
              ) : null}
            </div>
          )
        })}
      </Menu>
      {restartError !== undefined ? (
        <WorkbenchErrorBanner
          error={restartError}
          summaryDataAttr="data-backend-restart-error"
          t={t}
        />
      ) : null}
      <Modal
        open={confirmRestartRow !== undefined}
        onClose={() => { if (!restarting) setConfirmRestartRow(undefined) }}
        closeLabel={t('dismiss')}
        title={t('backendRestartConfirmTitle')}
        description={confirmRestartRow?.serviceHome !== undefined
          ? t('backendRestartConfirmBodyWithHome', { home: confirmRestartRow.serviceHome })
          : t('backendRestartConfirmBodyDefault')}
        footer={(
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              size="sm"
              variant="outline"
              data-backend-restart-cancel=""
              disabled={restarting}
              onClick={() => { setConfirmRestartRow(undefined) }}
            >
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-backend-restart-confirm=""
              disabled={restarting}
              onClick={() => { void handleConfirmRestart() }}
            >
              {restarting ? t('backendRestartingService') : t('backendRestartConfirmAction')}
            </Button>
          </div>
        )}
      >
        {confirmRestartRow !== undefined ? (
          <CopyCommandRow command={formatServiceRestartCommand(confirmRestartRow.serviceHome)} t={t} />
        ) : null}
      </Modal>
    </>
  )
}

function resolveBackendRowForSelection(
  backend: string | undefined,
  rows: readonly BackendStatus[],
  defaultId: string | undefined,
): BackendStatus | undefined {
  if (backend !== undefined && backend !== '') {
    return rows.find(r => r.id === backend)
  }
  if (defaultId !== undefined) {
    const found = rows.find(r => r.id === defaultId)
    if (found !== undefined) return found
  }
  return rows.find(r => r.id === 'default') ?? rows.find(r => r.readiness === 'ready')
}

function variantCapabilityHint(variant: BackendVariantSpec | undefined, t: PanelTranslate): string | undefined {
  const caps = variant?.capabilities
  if (caps === undefined) return undefined
  const parts: string[] = []
  if (caps.localWorkspace === false) parts.push(t('workbenchBotVariantCloudOnly'))
  if (caps.image === false) parts.push(t('workbenchBotVariantImageUnsupported'))
  if (caps.mcp === false) parts.push(t('workbenchBotVariantMcpUnsupported'))
  return parts.length > 0 ? parts.join(t('workbenchBotVariantHintJoin')) : undefined
}

/**
 * D119 Phase 3: Per-Bot runtime mode / variant selector driven strictly by host-projected
 * `BackendStatus.variants` (zero backend-id branching). Hidden when the selected backend
 * has no variants.
 */
function BotVariantField({
  open,
  backend,
  backendStatus,
  value,
  onChange,
  t,
}: {
  readonly open: boolean
  readonly backend: string | undefined
  readonly backendStatus?: BackendStatusSourceFace
  readonly value: string | undefined
  readonly onChange: (next: string | undefined) => void
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const source = open && backendStatus !== undefined ? backendStatus : NO_BACKENDS
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const passiveSnap = !open && backendStatus !== undefined ? backendStatus.getSnapshot().data : undefined
  const rows = open ? (view?.data?.backends ?? []) : (passiveSnap?.backends ?? [])
  const defaultId = open ? view?.data?.defaultBackend : passiveSnap?.defaultBackend
  const matchedRow = useMemo(
    () => resolveBackendRowForSelection(backend, rows, defaultId),
    [backend, defaultId, rows],
  )
  const variants = matchedRow?.variants
  if (variants === undefined || variants.length === 0) return null

  const active = resolveBackendVariant(variants, value)
  const activeHint = variantCapabilityHint(active, t)
  const versionMismatch = active?.minVersion !== undefined
    && matchedRow?.version !== undefined
    && !variantMeetsMinVersion(matchedRow.version, active.minVersion)
  const versionHint = versionMismatch
    ? t('workbenchBotVariantMinVersion', {
        backend: matchedRow.label || matchedRow.id,
        version: active.minVersion!,
        current: matchedRow.version!,
      })
    : undefined

  return (
    <div style={styles.field} data-bot-variant-field="">
      <span style={styles.label}>{t('workbenchBotVariantLabel')}</span>
      <Menu
        open={menuOpen}
        onClose={() => { setMenuOpen(false) }}
        portal
        minWidthFromAnchor
        anchor={(
          <Button
            size="sm"
            variant="outline"
            style={styles.backendTrigger}
            data-bot-variant-picker=""
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => { setMenuOpen(v => !v) }}
          >
            <span>{active?.label ?? value ?? ''}</span>
            <IconChevronDownOutlineRegular size={12} />
          </Button>
        )}
      >
        {variants.map(item => {
          const itemVersionMismatch = item.minVersion !== undefined
            && matchedRow?.version !== undefined
            && !variantMeetsMinVersion(matchedRow.version, item.minVersion)
          const itemVersionHint = itemVersionMismatch
            ? t('workbenchBotVariantMinVersionItem', {
                variant: item.label,
                backend: matchedRow.label || matchedRow.id,
                version: item.minVersion!,
                current: matchedRow.version!,
              })
            : undefined
          const itemHint = itemVersionHint ?? variantCapabilityHint(item, t)
          return (
            <MenuItemButton
              key={item.id}
              current={active?.id === item.id}
              disabled={itemVersionMismatch}
              data-variant-id={item.id}
              data-variant-disabled={itemVersionMismatch ? 'min-version' : undefined}
              onSelect={() => {
                if (itemVersionMismatch) return
                onChange(item.id)
                setMenuOpen(false)
              }}
            >
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
                <span>{item.label}</span>
                {itemHint !== undefined ? (
                  <span style={{
                    fontSize: FONT_SIZE_MICRO,
                    color: itemVersionMismatch ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-text-tertiary)',
                  }}>
                    {itemHint}
                  </span>
                ) : null}
              </span>
            </MenuItemButton>
          )
        })}
      </Menu>
      {activeHint !== undefined ? (
        <p style={styles.hint} data-bot-variant-hint="">{activeHint}</p>
      ) : null}
      {versionHint !== undefined ? (
        <p style={{ ...styles.hint, color: 'var(--dsw-alias-state-warn-primary)' }} data-bot-variant-version-hint="">
          {versionHint}
        </p>
      ) : null}
    </div>
  )
}

function fallbackBackendOptions(backend: string | undefined, backendStatus?: BackendStatusSourceFace): BackendSelectableOptions {
  const rows = backendStatus?.getSnapshot().data?.backends ?? []
  const targetId = backend ?? backendStatus?.getSnapshot().data?.defaultBackend ?? 'default'
  const matched = rows.find(r => r.id === targetId)
  const label = matched?.label ?? targetId
  const kind = matched?.effortKind ?? effortKindFor({ command: label })
  const levels = effortLevelsFor(kind)
  return {
    backend: targetId,
    protocol: kind === 'codex' ? 'codex' : 'acp',
    effortKind: kind,
    ...(levels === undefined ? {} : { effortLevels: levels }),
    catalogKnown: false,
  }
}

type ReadBackendOptionsFn = (
  backend?: string,
  model?: string,
  options?: { readonly probe?: boolean; readonly cwd?: string },
) => Promise<BackendSelectableOptions>

function BotModelEffortFields({
  open,
  backend,
  backendStatus,
  model,
  effort,
  cwd,
  onModelChange,
  onEffortChange,
  readBackendOptions,
  showNextTurnHint = false,
  t,
}: {
  readonly open: boolean
  readonly backend: string | undefined
  readonly backendStatus?: BackendStatusSourceFace
  readonly model: string | undefined
  readonly effort: string | undefined
  readonly cwd?: string
  readonly onModelChange: (next: string | undefined) => void
  readonly onEffortChange: (next: string | undefined) => void
  readonly readBackendOptions?: ReadBackendOptionsFn
  readonly showNextTurnHint?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const [opts, setOpts] = useState<BackendSelectableOptions>(() => fallbackBackendOptions(backend, backendStatus))
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [customModelMode, setCustomModelMode] = useState(false)
  // D136: Custom model input commits only on blur / Enter (zero probes per keystroke);
  // menu selection debounces on-demand probes by 300ms so rapid switching probes only the settled model.
  const [committedCustomModel, setCommittedCustomModel] = useState<string | undefined>(() => model?.trim() || undefined)
  const [probeImmediate, setProbeImmediate] = useState(false)
  const effortRef = useRef(effort)
  effortRef.current = effort
  const onEffortChangeRef = useRef(onEffortChange)
  onEffortChangeRef.current = onEffortChange

  useEffect(() => {
    if (!open) return
    setCustomModelMode(false)
    setCommittedCustomModel(model?.trim() || undefined)
    setProbeImmediate(false)
  }, [backend, open])

  const modelOptions = opts.model?.options ?? []
  const modelInList = model !== undefined && model !== '' && modelOptions.some(o => o.value === model)
  const showCustomModelInput = customModelMode || (model !== undefined && model !== '' && !modelInList)
  const effectiveModel = showCustomModelInput ? committedCustomModel : (model?.trim() || undefined)

  useEffect(() => {
    if (!open) return
    let alive = true
    let probeTimer: ReturnType<typeof setTimeout> | undefined
    const cleanModel = effectiveModel
    if (readBackendOptions === undefined) {
      setOpts(fallbackBackendOptions(backend, backendStatus))
      return
    }
    const reconcileLoaded = (loaded: BackendSelectableOptions): void => {
      setOpts(loaded)
      const currentEffort = effortRef.current
      if (currentEffort !== undefined && currentEffort.trim() !== '') {
        const validValues = loaded.effort && loaded.effort !== 'not-offered' && loaded.effort.options.length > 0
          ? loaded.effort.options.map(o => o.value)
          : loaded.effortLevels
        if (validValues !== undefined && !validValues.includes(currentEffort)) {
          onEffortChangeRef.current(undefined)
        }
      }
    }
    readBackendOptions(backend, cleanModel).then(
      loaded => {
        if (!alive) return
        reconcileLoaded(loaded)
        // D135 / D136 / 2.1.7: Trigger an on-demand catalog probe when:
        // - ACP selected model has no cached effort options yet, OR
        // - Codex backend has no cached `model/list` catalog yet (so `model-required` Codex shows selectable models).
        const needsAcpEffortProbe = loaded.effortKnownForModel === false && loaded.protocol === 'acp' && cleanModel !== undefined
        const needsCodexCatalogProbe = loaded.protocol === 'codex' && (loaded.model === undefined || loaded.model.options.length === 0) && loaded.catalogKnown !== true
        if (needsAcpEffortProbe || needsCodexCatalogProbe) {
          const runProbe = (): void => {
            if (!alive) return
            readBackendOptions(backend, cleanModel, { probe: true, ...(cwd === undefined ? {} : { cwd }) }).then(
              probed => {
                if (!alive) return
                reconcileLoaded(probed)
              },
              () => { /* keep default fallback */ },
            )
          }
          if (probeImmediate || needsCodexCatalogProbe) {
            runProbe()
          } else {
            probeTimer = setTimeout(runProbe, 300)
          }
        }
      },
      () => { if (alive) setOpts(fallbackBackendOptions(backend, backendStatus)) },
    )
    return () => {
      alive = false
      if (probeTimer !== undefined) clearTimeout(probeTimer)
    }
  }, [backend, backendStatus, cwd, effectiveModel, open, probeImmediate, readBackendOptions])

  const commitCustomModel = (rawValue: string): void => {
    const clean = rawValue.trim() || undefined
    setProbeImmediate(true)
    setCommittedCustomModel(clean)
  }
  const selectedBackendSnap = backendStatus?.getSnapshot().data
  const selectedBackendRow = resolveBackendRowForSelection(backend, selectedBackendSnap?.backends ?? [], selectedBackendSnap?.defaultBackend)
  const isModelRequiredBackend = selectedBackendRow?.reason === 'model-required'
  const modelDefaultLabel = isModelRequiredBackend
    ? t('workbenchBotModelSelectPlaceholder')
    : (opts.defaultModel !== undefined && opts.defaultModel !== ''
        ? t('workbenchBotFollowDefaultNamed', { value: opts.defaultModel })
        : t('workbenchBotFollowDefault'))
  const modelTriggerLabel = showCustomModelInput
    ? (model !== undefined && model.trim() !== '' ? model : t('workbenchBotCustomOption'))
    : modelInList
      ? (modelOptions.find(o => o.value === model)?.name ?? model!)
      : modelDefaultLabel

  const protocolEffort = opts.effort && opts.effort !== 'not-offered' && opts.effort.options.length > 0
    ? opts.effort.options
    : undefined
  const singleProtocolEffort = protocolEffort !== undefined && protocolEffort.length === 1
    ? protocolEffort[0]
    : undefined
  const effortSelection = protocolEffort
    ?? (opts.effortLevels !== undefined
      ? opts.effortLevels.map(level => ({ value: level, name: level }))
      : undefined)
  const effortDefaultLabel = opts.defaultEffort !== undefined && opts.defaultEffort !== ''
    ? t('workbenchBotFollowDefaultNamed', { value: opts.defaultEffort })
    : t('workbenchBotFollowDefault')
  const effortTriggerLabel = effort !== undefined && effort.trim() !== ''
    ? (effortSelection?.find(o => o.value === effort)?.name ?? effort)
    : singleProtocolEffort !== undefined
      ? singleProtocolEffort.name
      : effortDefaultLabel

  return (
    <div style={styles.field} data-bot-model-effort-fields="">
      <div style={styles.twoColRow}>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchBotModelLabel')}</span>
          <Menu
            open={modelOpen}
            onClose={() => { setModelOpen(false) }}
            portal
            minWidthFromAnchor
            anchor={(
              <Button
                size="sm"
                variant="outline"
                style={styles.backendTrigger}
                data-bot-model-picker=""
                aria-haspopup="menu"
                aria-expanded={modelOpen}
                onClick={() => { setModelOpen(v => !v) }}
              >
                <span style={styles.pickerText} title={modelTriggerLabel}>{modelTriggerLabel}</span>
                <IconChevronDownOutlineRegular size={12} />
              </Button>
            )}
          >
            <MenuItemButton
              current={!showCustomModelInput && (model === undefined || model === '')}
              onSelect={() => {
                setCustomModelMode(false)
                setProbeImmediate(false)
                onModelChange(undefined)
                setModelOpen(false)
              }}
            >
              {modelDefaultLabel}
            </MenuItemButton>
            {modelOptions.map(opt => (
              <MenuItemButton
                key={opt.value}
                current={!showCustomModelInput && model === opt.value}
                onSelect={() => {
                  setCustomModelMode(false)
                  setProbeImmediate(false)
                  onModelChange(opt.value)
                  setModelOpen(false)
                }}
              >
                {opt.name}
              </MenuItemButton>
            ))}
            <MenuItemButton
              current={showCustomModelInput}
              onSelect={() => {
                setCommittedCustomModel(model?.trim() || undefined)
                setProbeImmediate(false)
                setCustomModelMode(true)
                setModelOpen(false)
              }}
            >
              {t('workbenchBotCustomOption')}
            </MenuItemButton>
          </Menu>
        </div>

        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchBotEffortLabel')}</span>
          {effortSelection !== undefined ? (
            <Menu
              open={effortOpen}
              onClose={() => { setEffortOpen(false) }}
              portal
              minWidthFromAnchor
              anchor={(
                <Button
                  size="sm"
                  variant="outline"
                  style={styles.backendTrigger}
                  data-bot-effort-picker=""
                  aria-haspopup="menu"
                  aria-expanded={effortOpen}
                  onClick={() => { setEffortOpen(v => !v) }}
                >
                  <span style={styles.pickerText} title={effortTriggerLabel}>{effortTriggerLabel}</span>
                  <IconChevronDownOutlineRegular size={12} />
                </Button>
              )}
            >
              {singleProtocolEffort !== undefined ? (
                <MenuItemButton
                  key={singleProtocolEffort.value}
                  current
                  onSelect={() => {
                    onEffortChange(undefined)
                    setEffortOpen(false)
                  }}
                >
                  {singleProtocolEffort.name}
                </MenuItemButton>
              ) : (
                <>
                  <MenuItemButton
                    current={effort === undefined || effort === ''}
                    onSelect={() => {
                      onEffortChange(undefined)
                      setEffortOpen(false)
                    }}
                  >
                    {effortDefaultLabel}
                  </MenuItemButton>
                  {effortSelection.map(opt => (
                    <MenuItemButton
                      key={opt.value}
                      current={effort === opt.value}
                      onSelect={() => {
                        onEffortChange(opt.value)
                        setEffortOpen(false)
                      }}
                    >
                      {opt.name}
                    </MenuItemButton>
                  ))}
                </>
              )}
            </Menu>
          ) : (
            <Input
              data-bot-effort-custom-input=""
              value={effort ?? ''}
              maxLength={64}
              placeholder={opts.defaultEffort ? effortDefaultLabel : t('workbenchBotEffortCustomPlaceholder')}
              onChange={e => { onEffortChange(e.target.value.trim() === '' ? undefined : e.target.value) }}
            />
          )}
        </div>
      </div>

      {showCustomModelInput ? (
        <Input
          data-bot-model-custom-input=""
          value={model ?? ''}
          maxLength={128}
          placeholder={t('workbenchBotModelCustomPlaceholder')}
          onChange={e => { onModelChange(e.target.value) }}
          onBlur={e => { commitCustomModel(e.target.value) }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              commitCustomModel(e.currentTarget.value)
            }
          }}
        />
      ) : null}

      {!opts.catalogKnown ? (
        <p style={styles.hint} data-bot-model-no-catalog-hint="">{t('workbenchBotModelNoCatalogHint')}</p>
      ) : null}
      {effortSelection === undefined && opts.effort !== 'not-offered' ? (
        <p style={styles.hint}>{t('workbenchBotEffortCodexHint')}</p>
      ) : null}
      {showNextTurnHint ? (
        <p style={styles.hint} data-bot-settings-next-turn-hint="">{t('workbenchBotSettingsNextTurnHint')}</p>
      ) : null}
    </div>
  )
}

/** Candidate member item shown in CreateGroupModal / GroupSettingsModal (Bots only, D101-B §5.3 / F04 multi-group). */
export interface EligibleGroupCandidate {
  readonly chatId: string
  readonly name: string
  readonly cwd: string
  readonly backendDisplay?: string
  readonly botId: string
  readonly avatar?: string
  /** Names of other groups this Bot already belongs to (F04 / D106: triggers independent fork via `addGroupBot`). */
  readonly otherGroupNames?: readonly string[]
  /** True when the current group already contains a Bot forked from this source Bot (D113 A7). */
  readonly alreadyForkedInGroup?: true
  /** True when this ungrouped Bot currently has an active turn running (D164). */
  readonly running?: boolean
  /** True when this ungrouped Bot already has a session that will be taken over (D164). */
  readonly hasExistingSession?: boolean
  /** Display name (or short id) of the main session linked to this Bot's session, shown in the D100 join privacy modal (2.3.1). */
  readonly ownerSessionLabel?: string
  /** Optional non-empty reason disabling selection of this candidate. */
  readonly disabledReason?: string
}

function BotAvatarPicker({
  seed,
  name,
  value,
  onChange,
  t,
}: {
  readonly seed: string
  readonly name: string
  readonly value: string | undefined
  readonly onChange: (next: string | undefined) => void
  readonly t: PanelTranslate
}): ReactNode {
  return (
    <div style={styles.field} data-bot-avatar-picker="">
      <div style={styles.labelRow}>
        <span style={styles.label}>{t('workbenchBotAvatarLabel')}</span>
        {value !== undefined ? (
          <Button
            size="sm"
            variant="ghost"
            style={{ ...GHOST_LINK_STYLE, height: 20, fontSize: FONT_SIZE_MICRO }}
            data-bot-avatar-clear=""
            onClick={() => { onChange(undefined) }}
          >
            {t('workbenchBotAvatarAuto')}
          </Button>
        ) : null}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <BotAvatar botId={seed} name={name || 'Bot'} avatar={value} size={24} still />
        {BOT_AVATAR_EMOJI_PRESETS.map(emoji => {
          const active = value === emoji
          return (
            <button
              key={emoji}
              type="button"
              data-bot-avatar-option={emoji}
              aria-pressed={active}
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                border: active ? '1px solid var(--dsw-alias-state-business-primary)' : '0.5px solid var(--dsw-alias-border-l2)',
                background: active ? 'var(--dsw-alias-interactive-bg-selected, var(--dsw-alias-bg-layer-2))' : 'transparent',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                padding: 0,
                fontSize: FONT_SIZE_SECONDARY,
                lineHeight: 1,
              }}
              onClick={() => { onChange(active ? undefined : emoji) }}
            >
              {emoji}
            </button>
          )
        })}
      </div>
      <p style={styles.hint}>{t('workbenchBotAvatarHint')}</p>
    </div>
  )
}

const MEMORY_MARKER_RE = /^\s*<!--\s*dsh-bot-(?:excerpts|self)\s*-->\s*$/gm

/**
 * Split raw `MEMORY.md` into user-authored notes vs Bot-maintained notes/excerpts (F06 / D192B ③),
 * hiding raw HTML comment markers from the read-only display.
 */
function parseBotMemorySections(raw: string): { readonly userNotes: string; readonly botNotes: string; readonly hasSplit: boolean } {
  const idxSelf = raw.indexOf('<!-- dsh-bot-self -->')
  const idxExcerpts = raw.indexOf('<!-- dsh-bot-excerpts -->')
  const splitAt = idxSelf >= 0 && idxExcerpts >= 0
    ? Math.min(idxSelf, idxExcerpts)
    : idxSelf >= 0
      ? idxSelf
      : idxExcerpts
  if (splitAt < 0) {
    return { userNotes: '', botNotes: raw.trim(), hasSplit: false }
  }
  const userNotes = raw.slice(0, splitAt).trim()
  const botNotes = raw.slice(splitAt).replace(MEMORY_MARKER_RE, '').trim()
  return { userNotes, botNotes, hasSplit: true }
}

/** F10: One plain-language privacy sentence with an expandable details drawer for agy technical specifics. */
function GroupPrivacyNotice({ t }: { readonly t: PanelTranslate }): ReactNode {
  const [expanded, setExpanded] = useState(false)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-group-privacy-notice="">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <p style={styles.hint}>{t('workbenchGroupPrivacySummary')}</p>
        <Button
          size="sm"
          variant="ghost"
          style={{ ...GHOST_LINK_STYLE, flex: 'none', height: 20, fontSize: FONT_SIZE_MICRO }}
          data-group-privacy-toggle=""
          onClick={() => { setExpanded(v => !v) }}
        >
          {t(expanded ? 'workbenchGroupPrivacyHideDetails' : 'workbenchGroupPrivacyDetails')}
        </Button>
      </div>
      {expanded ? (
        <p style={styles.hint} data-group-privacy-details="">{t('workbenchGroupPrivacyNotice')}</p>
      ) : null}
    </div>
  )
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
  readonly readBackendOptions?: ReadBackendOptionsFn
  readonly pickDirectory?: () => Promise<string | null>
  readonly onCreate: (input: {
    readonly name: string
    readonly purpose: string
    readonly backend?: string
    readonly variant?: string
    readonly model?: string
    readonly effort?: string
    readonly avatar?: string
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
  readBackendOptions,
  pickDirectory,
  onCreate,
  onClose,
  t,
}: CreateBotModalProps): ReactNode {
  const [name, setName] = useState(initialName ?? '')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [variant, setVariant] = useState<string | undefined>(undefined)
  const [model, setModel] = useState<string | undefined>(undefined)
  const [effort, setEffort] = useState<string | undefined>(undefined)
  const [avatar, setAvatar] = useState<string | undefined>(undefined)
  const [cwd, setCwd] = useState<string | undefined>(initialCwd)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setName(initialName ?? '')
    setPurpose('')
    setBackend(undefined)
    setVariant(undefined)
    setModel(undefined)
    setEffort(undefined)
    setAvatar(undefined)
    setCwd(initialCwd)
    setError(undefined)
    setSubmitting(false)
  }, [open, initialCwd, initialName])

  const handleBackendChange = useCallback((next: string | undefined) => {
    setBackend(next)
    setVariant(undefined)
    setModel(undefined)
    setEffort(undefined)
  }, [])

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
    const cleanModel = model?.trim() || undefined
    const cleanEffort = effort?.trim() || undefined
    const snap = backendStatus?.getSnapshot().data
    const selectedRow = resolveBackendRowForSelection(backend, snap?.backends ?? [], snap?.defaultBackend)
    if (selectedRow?.reason === 'model-required' && cleanModel === undefined) {
      setError(t('workbenchBotModelRequiredHint'))
      return
    }
    const resolvedVariantObj = resolveBackendVariant(selectedRow?.variants, variant)
    const resolvedVariant = resolvedVariantObj?.id
    if (
      resolvedVariantObj?.minVersion !== undefined
      && selectedRow?.version !== undefined
      && !variantMeetsMinVersion(selectedRow.version, resolvedVariantObj.minVersion)
    ) {
      setError(t('workbenchBotVariantMinVersionItem', {
        variant: resolvedVariantObj.label,
        backend: selectedRow.label || selectedRow.id,
        version: resolvedVariantObj.minVersion,
        current: selectedRow.version,
      }))
      return
    }
    setSubmitting(true)
    setError(undefined)
    try {
      await onCreate({
        name: trimmed,
        purpose: purpose.trim(),
        ...(backend === undefined ? {} : { backend }),
        ...(resolvedVariant === undefined ? {} : { variant: resolvedVariant }),
        ...(cleanModel === undefined ? {} : { model: cleanModel }),
        ...(cleanEffort === undefined ? {} : { effort: cleanEffort }),
        ...(avatar === undefined ? {} : { avatar }),
        ...(cwd === undefined ? {} : { defaultCwd: cwd }),
      })
      onClose()
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
    } finally {
      setSubmitting(false)
    }
  }, [avatar, backend, backendStatus, cwd, effort, model, name, onClose, onCreate, purpose, t, variant])

  return (
    <>
      {open ? <MarkdownCompactStyle /> : null}
      <Modal
        open={open}
        onClose={onClose}
        title={t('workbenchCreateBotTitle')}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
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
        <div style={styles.modalBody} data-workbench-modal-body="" data-create-bot-modal="">
          <WorkbenchErrorBanner error={error} t={t} />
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
          <BotAvatarPicker seed={name || 'new-bot'} name={name} value={avatar} onChange={setAvatar} t={t} />
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-create-bot-purpose">{t('workbenchBotPurposeLabel')}</label>
            <textarea
              id="acp-create-bot-purpose"
              rows={3}
              style={styles.textarea}
              data-bot-purpose-input=""
              value={purpose}
              placeholder={t('workbenchBotPurposePlaceholder')}
              onChange={e => { setPurpose(e.target.value) }}
            />
          </div>
        <div style={styles.field}>
          <span style={styles.label}>{t('workbenchBotBackendLabel')}</span>
          <BackendPicker backendStatus={backendStatus} value={backend} onChange={handleBackendChange} t={t} />
        </div>
        <BotVariantField
          open={open}
          backend={backend}
          backendStatus={backendStatus}
          value={variant}
          onChange={setVariant}
          t={t}
        />
        <BotModelEffortFields
          open={open}
          backend={backend}
          backendStatus={backendStatus}
          model={model}
          effort={effort}
          cwd={cwd}
          onModelChange={setModel}
          onEffortChange={setEffort}
          readBackendOptions={readBackendOptions}
          t={t}
        />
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
    </>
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
  const [error, setError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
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
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
    } finally {
      setSubmitting(false)
    }
  }, [cwd, hostChatId, name, onClose, onCreate, selected, t])

  const canCreate = !submitting && name.trim() !== ''

  return (
    <>
      {open ? <MarkdownCompactStyle /> : null}
      <Modal
        open={open}
        onClose={onClose}
        title={t('workbenchCreateGroupTitle')}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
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
        <div style={styles.modalBody} data-workbench-modal-body="" data-create-group-modal="">
        <WorkbenchErrorBanner error={error} t={t} />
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
                const isDisabled = candidate.disabledReason !== undefined
                const isChecked = !isDisabled && selected.has(candidate.chatId)
                const isHost = isChecked && hostChatId === candidate.chatId
                return (
                  <PanelCard key={candidate.chatId} style={styles.memberRow} data-group-candidate={candidate.chatId}>
                    <label style={styles.memberCheckLabel}>
                      <input
                        type="checkbox"
                        aria-label={candidate.name}
                        disabled={isDisabled}
                        checked={isChecked}
                        onChange={() => { if (!isDisabled) toggleMember(candidate.chatId) }}
                      />
                      <span style={styles.memberInfo}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                          <span style={styles.memberName}>{candidate.name}</span>
                          {isDisabled ? (
                            <Tag tone="neutral" data-candidate-disabled-reason="">
                              {candidate.disabledReason}
                            </Tag>
                          ) : null}
                          {candidate.otherGroupNames !== undefined && candidate.otherGroupNames.length > 0 ? (
                            <Tag tone="neutral" data-candidate-other-groups="" data-group-candidate-fork="">
                              {t('workbenchCandidateInGroupFork', { groups: candidate.otherGroupNames.join(', ') })}
                            </Tag>
                          ) : null}
                        </span>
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
          <GroupPrivacyNotice t={t} />
          {(() => {
            const ownerCandidates = candidates.filter(c => selected.has(c.chatId) && c.ownerSessionLabel !== undefined && c.ownerSessionLabel !== '')
            if (ownerCandidates.length === 0) return null
            return (
              <div style={styles.hint} data-create-group-owner-notice="">
                {ownerCandidates.map(c => (
                  <div key={c.chatId}>
                    {t('workbenchJoinGroupOwnerNotice', { owner: c.ownerSessionLabel! })}
                  </div>
                ))}
              </div>
            )
          })()}
        </div>
      </div>
      </Modal>
    </>
  )
}

export interface BotSettingsModalProps {
  readonly open: boolean
  readonly bot: PanelBotProfile | undefined
  readonly chat?: PanelChat
  readonly backendStatus?: BackendStatusSourceFace
  readonly readBackendOptions?: ReadBackendOptionsFn
  readonly readMemory: (botId: string) => Promise<string>
  readonly onResetSession?: (chatId: string) => Promise<void>
  readonly onDeferredVariantNotice?: () => void
  readonly onSave: (botId: string, patch: {
    readonly name: string
    readonly purpose: string
    readonly backend: string | null
    readonly variant?: string | null
    readonly model: string | null
    readonly effort: string | null
    readonly avatar?: string | null
  }) => Promise<void>
  readonly onDelete: (botId: string) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/** Official Modal for editing a Bot's profile, model/effort, long-term Memory, and deleting the Bot (workspace is read-only per D100 A5). */
export function BotSettingsModal({
  open,
  bot,
  chat,
  backendStatus,
  readBackendOptions,
  readMemory,
  onResetSession,
  onDeferredVariantNotice,
  onSave,
  onDelete,
  onClose,
  t,
}: BotSettingsModalProps): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [backend, setBackend] = useState<string | undefined>(undefined)
  const [variant, setVariant] = useState<string | undefined>(undefined)
  const [model, setModel] = useState<string | undefined>(undefined)
  const [effort, setEffort] = useState<string | undefined>(undefined)
  const [avatar, setAvatar] = useState<string | undefined>(undefined)
  const [memory, setMemory] = useState('')
  const [loadingMemory, setLoadingMemory] = useState(false)
  const [memoryExpanded, setMemoryExpanded] = useState(false)
  const [copiedSessionId, setCopiedSessionId] = useState(false)
  const [saving, setSaving] = useState(false)
  const [resettingSession, setResettingSession] = useState(false)
  const [confirmResetSession, setConfirmResetSession] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmVariantReset, setConfirmVariantReset] = useState(false)
  const [error, setError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
  const composingRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!open || bot === undefined) return
    setName(bot.name)
    setPurpose(bot.purpose)
    setBackend(bot.backend)
    setVariant(bot.variant)
    setModel(bot.model)
    setEffort(bot.effort)
    setAvatar(bot.avatar)
    setError(undefined)
    setConfirmDelete(false)
    setConfirmVariantReset(false)
    setConfirmResetSession(false)
    setMemoryExpanded(false)
    setCopiedSessionId(false)
    if (copyTimerRef.current !== undefined) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = undefined
    }
    setLoadingMemory(true)
    let alive = true
    readMemory(bot.id).then(
      content => { if (alive) { setMemory(content); setLoadingMemory(false) } },
      () => { if (alive) { setMemory(''); setLoadingMemory(false) } },
    )
    return () => {
      alive = false
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = undefined
      }
    }
  }, [bot, open, readMemory])

  const handleCopySessionId = useCallback((remoteSessionId: string) => {
    if (remoteSessionId === '') return
    try {
      void navigator.clipboard?.writeText(remoteSessionId)
    } catch { /* ignore unavailable clipboard */ }
    setCopiedSessionId(true)
    if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedSessionId(false)
      copyTimerRef.current = undefined
    }, 1500)
  }, [])

  const handleBackendChange = useCallback((next: string | undefined) => {
    setBackend(next)
    setVariant(undefined)
    setModel(undefined)
    setEffort(undefined)
  }, [])

  const memoryBytes = useMemo(() => utf8ByteLength(memory), [memory])
  const parsedMemory = useMemo(() => parseBotMemorySections(memory), [memory])
  const memoryCombined = useMemo(() => {
    if (!parsedMemory.hasSplit) return parsedMemory.botNotes
    return [parsedMemory.userNotes, parsedMemory.botNotes].filter(s => s !== '').join('\n')
  }, [parsedMemory])
  const memorySummary = useMemo(() => summarizeMemoryText(memoryCombined), [memoryCombined])

  const resolveVariantChange = useCallback(() => {
    if (bot === undefined) return { variantChanged: false, backendChanged: false, effectiveNextVariant: undefined as string | undefined }
    const snap = backendStatus?.getSnapshot().data
    const backends = snap?.backends ?? []
    const initialBackendRow = resolveBackendRowForSelection(bot.backend, backends, snap?.defaultBackend)
    const selectedBackendRow = resolveBackendRowForSelection(backend, backends, snap?.defaultBackend)
    const initialVariantId = resolveBackendVariant(initialBackendRow?.variants, bot.variant)?.id ?? bot.variant
    const hasSelectedVariants = selectedBackendRow?.variants !== undefined && selectedBackendRow.variants.length > 0
    const effectiveNextVariant = hasSelectedVariants
      ? resolveBackendVariant(selectedBackendRow.variants, variant)?.id
      : (backend === bot.backend ? variant : undefined)
    const variantChanged = (effectiveNextVariant ?? undefined) !== (initialVariantId ?? undefined)
    const backendChanged = (backend ?? undefined) !== (bot.backend ?? undefined)
    return { variantChanged, backendChanged, effectiveNextVariant }
  }, [backend, backendStatus, bot, variant])

  const performSave = useCallback(async (mode: 'direct' | 'reset') => {
    if (bot === undefined) return
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    const cleanModel = model?.trim() || null
    const cleanEffort = effort?.trim() || null
    const snapForSave = backendStatus?.getSnapshot().data
    const selectedRowForSave = resolveBackendRowForSelection(backend, snapForSave?.backends ?? [], snapForSave?.defaultBackend)
    if (selectedRowForSave?.reason === 'model-required' && cleanModel === null) {
      setError(t('workbenchBotModelRequiredHint'))
      return
    }
    const avatarChanged = (avatar ?? undefined) !== (bot.avatar ?? undefined)
    const { variantChanged, backendChanged, effectiveNextVariant } = resolveVariantChange()
    setSaving(true)
    setError(undefined)
    try {
      await onSave(bot.id, {
        name: trimmed,
        purpose: purpose.trim(),
        backend: backend ?? null,
        ...(variantChanged || backendChanged ? { variant: effectiveNextVariant ?? null } : {}),
        model: cleanModel,
        effort: cleanEffort,
        ...(avatarChanged ? { avatar: avatar ?? null } : {}),
      })
      if (mode === 'reset' && chat !== undefined && onResetSession !== undefined) {
        await onResetSession(chat.chatId)
      }
      setConfirmVariantReset(false)
      onClose()
    } catch (err: unknown) {
      setConfirmVariantReset(false)
      setError(formatWorkbenchError(err, t))
    } finally {
      setSaving(false)
    }
  }, [avatar, backend, bot, chat, effort, model, name, onClose, onResetSession, onSave, purpose, resolveVariantChange, t])

  const submit = useCallback(async () => {
    if (bot === undefined) return
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    const { variantChanged } = resolveVariantChange()
    if (variantChanged && chat !== undefined) {
      setConfirmVariantReset(true)
      return
    }
    await performSave('direct')
  }, [bot, chat, name, performSave, resolveVariantChange, t])

  const handleDelete = useCallback(async () => {
    if (bot === undefined) return
    setSaving(true)
    setError(undefined)
    try {
      await onDelete(bot.id)
      setConfirmDelete(false)
      onClose()
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
      setConfirmDelete(false)
    } finally {
      setSaving(false)
    }
  }, [bot, onClose, onDelete, t])

  if (bot === undefined) return null

  return (
    <>
      {open ? <MarkdownCompactStyle /> : null}
      <Modal
        open={open && !confirmDelete && !confirmVariantReset && !confirmResetSession}
        onClose={onClose}
        title={t('workbenchBotSettings')}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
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
        <div style={styles.modalBody} data-workbench-modal-body="" data-bot-settings-modal="">
          <WorkbenchErrorBanner error={error} t={t} />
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
          <BotAvatarPicker seed={bot.id} name={name || bot.name} value={avatar} onChange={setAvatar} t={t} />
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-edit-bot-purpose">{t('workbenchBotPurposeLabel')}</label>
            <textarea
              id="acp-edit-bot-purpose"
              rows={3}
              style={styles.textarea}
              value={purpose}
              placeholder={t('workbenchBotPurposePlaceholder')}
              onChange={e => { setPurpose(e.target.value) }}
            />
          </div>
          <div style={styles.field}>
            <span style={styles.label}>{t('workbenchBotBackendLabel')}</span>
            <BackendPicker backendStatus={backendStatus} value={backend} onChange={handleBackendChange} t={t} />
          </div>
          <BotVariantField
            open={open && !confirmDelete && !confirmVariantReset && !confirmResetSession}
            backend={backend}
            backendStatus={backendStatus}
            value={variant}
            onChange={setVariant}
            t={t}
          />
          <BotModelEffortFields
            open={open && !confirmDelete && !confirmVariantReset}
            backend={backend}
            backendStatus={backendStatus}
            model={model}
            effort={effort}
            cwd={bot.defaultCwd}
            onModelChange={setModel}
            onEffortChange={setEffort}
            readBackendOptions={readBackendOptions}
            showNextTurnHint
            t={t}
          />
          <div style={styles.field}>
            <span style={styles.label}>{t('workbenchBotCwdLabel')}</span>
            <div style={styles.cwdRow}>
              <span style={styles.cwdDisplay} data-bot-cwd-readonly="" title={bot.defaultCwd ?? t('workbenchWorkspaceDefault')}>
                {bot.defaultCwd === undefined ? t('workbenchWorkspaceDefault') : shortenDisplayPath(bot.defaultCwd)}
              </span>
            </div>
            <p style={styles.hint}>{t('workbenchBotCwdFixedHint')}</p>
          </div>
          {bot.promotedFrom !== undefined ? (
            <div style={styles.field} data-bot-promoted-from={bot.promotedFrom.chatId}>
              <span style={styles.label}>{t('botSettingsOriginLabel')}</span>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  fontSize: FONT_SIZE_SMALL,
                  color: 'var(--dsw-alias-label-secondary)',
                }}
              >
                <span>
                  {bot.promotedFrom.label !== undefined && bot.promotedFrom.label.trim() !== ''
                    ? t('botPromotedFromLabel', { name: bot.promotedFrom.label })
                    : t('botPromotedFromUnnamed')}
                </span>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span title={formatTurnTimeTitle(t, { at: bot.promotedFrom.at }, Date.now())}>
                  {formatHybridTime(t, bot.promotedFrom.at, Date.now())}
                </span>
              </div>
            </div>
          ) : null}
          {chat !== undefined ? (
            <div style={styles.field} data-bot-session-identity="">
              <span style={styles.label}>{t('botSessionSectionLabel')}</span>
              <div style={styles.cwdRow}>
                <span
                  style={styles.sessionIdDisplay}
                  data-bot-remote-session-id=""
                  data-full-session-id={chat.remoteSessionId}
                  title={chat.remoteSessionId !== '' ? chat.remoteSessionId : t('botSessionPendingReset')}
                >
                  {chat.remoteSessionId !== '' ? formatMiddleEllipsis(chat.remoteSessionId) : t('botSessionPendingReset')}
                </span>
                {chat.remoteSessionId !== '' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    style={{ flex: 'none', padding: '0 6px' }}
                    data-bot-copy-session-id=""
                    aria-label={copiedSessionId ? t('copiedText') : t('botSessionCopyId')}
                    title={copiedSessionId ? t('copiedText') : t('botSessionCopyId')}
                    onClick={() => { handleCopySessionId(chat.remoteSessionId) }}
                  >
                    {copiedSessionId ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />}
                  </Button>
                ) : null}
                {onResetSession !== undefined && chat.inFlight === undefined ? (
                  <Button
                    size="sm"
                    variant="outline"
                    style={{ flex: 'none', whiteSpace: 'nowrap' }}
                    disabled={saving || resettingSession}
                    data-bot-settings-reset-session=""
                    onClick={() => {
                      setError(undefined)
                      setConfirmResetSession(true)
                    }}
                  >
                    {resettingSession ? t('roomReplyResettingSession') : t('roomReplyResetSession')}
                  </Button>
                ) : null}
              </div>
              <p style={styles.hint} data-bot-session-since="">
                {chat.remoteSessionId !== ''
                  ? t('botSessionUnchangedSince', {
                      time: formatTurnTimeTitle(t, { at: chat.sessionStartedAt ?? bot.createdAt }, Date.now()),
                    })
                  : t('botSessionPendingReset')}
              </p>
            </div>
          ) : null}
          <div style={styles.field}>
            <div style={styles.labelRow}>
              <span style={styles.label}>{t('workbenchBotMemoryOwnerLabel', { name: bot.name })}</span>
              <Tag tone={memoryBytes > MEMORY_MAX_BYTES ? 'warning' : 'neutral'}>
                {t('workbenchBotMemoryBytes', { used: formatByteCount(memoryBytes) })}
              </Tag>
            </div>
            {loadingMemory ? (
              <pre style={styles.memoryReadonlyBox} data-bot-memory-readonly="" aria-label={t('workbenchBotMemoryOwnerLabel', { name: bot.name })}>
                {t('loading')}
              </pre>
            ) : memory.trim() === '' ? (
              <pre style={styles.memoryReadonlyBox} data-bot-memory-readonly="" aria-label={t('workbenchBotMemoryOwnerLabel', { name: bot.name })}>
                {t('workbenchBotMemoryEmpty')}
              </pre>
            ) : memorySummary.truncated && !memoryExpanded ? (
              <>
                <pre
                  style={styles.memoryCollapsedBox}
                  data-bot-memory-readonly=""
                  aria-label={t('workbenchBotMemoryOwnerLabel', { name: bot.name })}
                >
                  {memorySummary.preview}
                </pre>
                <div style={styles.memoryToggleRow}>
                  <Button
                    size="sm"
                    variant="ghost"
                    style={{ ...GHOST_LINK_STYLE, height: 22, fontSize: FONT_SIZE_MICRO }}
                    data-bot-memory-toggle="collapsed"
                    onClick={() => { setMemoryExpanded(true) }}
                  >
                    {t('workbenchBotMemoryExpand', { count: memorySummary.charCount })}
                  </Button>
                </div>
              </>
            ) : memorySummary.truncated && memoryExpanded ? (
              <>
                <div
                  style={styles.memoryExpandedScroll}
                  data-bot-memory-readonly=""
                  data-bot-memory-scroll=""
                  aria-label={t('workbenchBotMemoryOwnerLabel', { name: bot.name })}
                >
                  {parsedMemory.hasSplit ? (
                    <>
                      {parsedMemory.userNotes !== '' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-bot-memory-user="">
                          <span style={styles.hint}>{t('workbenchBotMemoryUserSection')}</span>
                          <pre style={styles.memorySectionPre}>{parsedMemory.userNotes}</pre>
                        </div>
                      ) : null}
                      {parsedMemory.botNotes !== '' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-bot-memory-self="">
                          <span style={styles.hint}>{t('workbenchBotMemorySelfSection')}</span>
                          <pre style={styles.memorySectionPre}>{parsedMemory.botNotes}</pre>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <pre style={styles.memorySectionPre}>{parsedMemory.botNotes}</pre>
                  )}
                </div>
                <div style={styles.memoryToggleRow}>
                  <Button
                    size="sm"
                    variant="ghost"
                    style={{ ...GHOST_LINK_STYLE, height: 22, fontSize: FONT_SIZE_MICRO }}
                    data-bot-memory-toggle="expanded"
                    onClick={() => { setMemoryExpanded(false) }}
                  >
                    {t('workbenchBotMemoryCollapse')}
                  </Button>
                </div>
              </>
            ) : parsedMemory.hasSplit ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-bot-memory-readonly="">
                {parsedMemory.userNotes !== '' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-bot-memory-user="">
                    <span style={styles.hint}>{t('workbenchBotMemoryUserSection')}</span>
                    <pre style={styles.memoryReadonlyBox}>{parsedMemory.userNotes}</pre>
                  </div>
                ) : null}
                {parsedMemory.botNotes !== '' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-bot-memory-self="">
                    <span style={styles.hint}>{t('workbenchBotMemorySelfSection')}</span>
                    <pre style={styles.memoryReadonlyBox}>{parsedMemory.botNotes}</pre>
                  </div>
                ) : null}
              </div>
            ) : (
              <pre
                style={styles.memoryReadonlyBox}
                data-bot-memory-readonly=""
                aria-label={t('workbenchBotMemoryOwnerLabel', { name: bot.name })}
              >
                {parsedMemory.botNotes}
              </pre>
            )}
            <p style={styles.hint}>{t('workbenchBotMemoryOwnerHint', { name: bot.name })}</p>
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
        open={open && confirmResetSession && chat !== undefined && onResetSession !== undefined}
        tone="warning"
        onClose={() => { if (!resettingSession) setConfirmResetSession(false) }}
        title={t('botSessionResetConfirmTitle')}
        description={t('botSessionResetConfirmBody')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={resettingSession}
              data-bot-reset-session-cancel=""
              onClick={() => { setConfirmResetSession(false) }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              data-modal-autofocus=""
              disabled={resettingSession || chat?.inFlight !== undefined}
              data-bot-reset-session-confirm=""
              onClick={() => {
                if (chat === undefined || onResetSession === undefined) return
                setResettingSession(true)
                setError(undefined)
                void onResetSession(chat.chatId)
                  .then(() => { setConfirmResetSession(false) })
                  .catch((err: unknown) => {
                    setConfirmResetSession(false)
                    setError(formatWorkbenchError(err, t))
                  })
                  .finally(() => { setResettingSession(false) })
              }}
            >
              {resettingSession ? t('roomReplyResettingSession') : t('botSessionResetConfirmAction')}
            </Button>
          </>
        )}
      />
      <Modal
        open={open && confirmVariantReset}
        tone="warning"
        onClose={() => { if (!saving) setConfirmVariantReset(false) }}
        title={t('workbenchBotVariantResetTitle')}
        description={t('workbenchBotVariantResetBody')}
        closeLabel={t('dismiss')}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={saving}
              data-bot-variant-reset-cancel=""
              onClick={() => { setConfirmVariantReset(false) }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              data-modal-autofocus=""
              disabled={saving || chat?.inFlight !== undefined}
              data-bot-variant-reset-confirm=""
              onClick={() => { void performSave('reset') }}
            >
              {t('workbenchBotVariantResetConfirm')}
            </Button>
          </>
        )}
      />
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

const GROUP_RULES_MAX_BYTES_UI = 2 * 1024

function utf8ByteLengthUi(text: string): number {
  return new TextEncoder().encode(text).length
}

export interface GroupSettingsModalProps {
  readonly open: boolean
  readonly group: PanelGroupRecord | undefined
  readonly memberChats: readonly (PanelChat & { readonly displayName: string })[]
  readonly candidates: readonly EligibleGroupCandidate[]
  readonly convertibleQuickDirects?: readonly ConvertibleQuickDirect[]
  readonly onConvertQuickDirect?: (chat: ConvertibleQuickDirect, group: PanelGroupRecord) => void
  readonly pickDirectory?: () => Promise<string | null>
  readonly onUpdate: (groupId: string, patch: {
    readonly name: string
    readonly defaultCwd: string | null
    readonly hostChatId?: string
    readonly handoffDefaultMode?: import('./face.ts').PanelGroupHandoffDefaultMode
    readonly maxAutoHops?: number
    readonly handoffPolicies?: readonly PanelGroupHandoffPolicy[]
    readonly groupRules?: string | null
  }) => Promise<void>
  readonly onAddMember: (groupId: string, chatId: string, candidate?: EligibleGroupCandidate) => Promise<void>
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
  const [handoffDefaultMode, setHandoffDefaultMode] = useState<'manual' | 'auto'>('manual')
  const [policies, setPolicies] = useState<readonly PanelGroupHandoffPolicy[]>([])
  const [policyFromBotId, setPolicyFromBotId] = useState('')
  const [policyToBotId, setPolicyToBotId] = useState('')
  const [unlimitedHops, setUnlimitedHops] = useState(false)
  const [groupMaxHops, setGroupMaxHops] = useState(3)
  const [groupRules, setGroupRules] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [pendingForkCandidate, setPendingForkCandidate] = useState<EligibleGroupCandidate | undefined>(undefined)
  const [pendingJoinCandidate, setPendingJoinCandidate] = useState<EligibleGroupCandidate | undefined>(undefined)
  const [error, setError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
  const composingRef = useRef(false)

  const memberBots = useMemo(() => {
    const out: Array<{ readonly botId: string; readonly name: string }> = []
    const seen = new Set<string>()
    for (const m of memberChats) {
      if (m.botId === undefined || m.botId === '' || seen.has(m.botId)) continue
      seen.add(m.botId)
      out.push({ botId: m.botId, name: m.displayName })
    }
    return out
  }, [memberChats])

  const botNameById = useMemo(
    () => new Map(memberBots.map(b => [b.botId, b.name])),
    [memberBots],
  )

  useEffect(() => {
    if (!open || group === undefined) return
    setName(group.name)
    setCwd(group.defaultCwd)
    setHostChatId(group.hostChatId)
    const initialDefaultMode: 'manual' | 'auto' = group.handoffDefaultMode === 'auto' ? 'auto' : 'manual'
    setHandoffDefaultMode(initialDefaultMode)
    setPolicies((group.handoffPolicies ?? []).filter(p => p.enabled))
    const initialMaxHops = group.maxAutoHops ?? (initialDefaultMode === 'auto' ? 0 : 3)
    if (initialMaxHops === 0) {
      setUnlimitedHops(true)
      setGroupMaxHops(3)
    } else {
      setUnlimitedHops(false)
      setGroupMaxHops(Math.min(20, Math.max(1, Math.round(initialMaxHops))))
    }
    setGroupRules(group.groupRules ?? '')
    setError(undefined)
    setConfirmDelete(false)
    setPendingForkCandidate(undefined)
    setPendingJoinCandidate(undefined)
    setBusy(false)
  }, [group, open])

  useEffect(() => {
    if (!open) return
    if (memberBots.length < 2) {
      setPolicyFromBotId('')
      setPolicyToBotId('')
      return
    }
    setPolicyFromBotId(prev => {
      if (handoffDefaultMode === 'auto' && prev === '*') return '*'
      if (memberBots.some(b => b.botId === prev)) return prev
      return handoffDefaultMode === 'auto' ? '*' : memberBots[0]!.botId
    })
    setPolicyToBotId(prev => {
      const effectiveFrom = handoffDefaultMode === 'auto' && policyFromBotId === '*'
        ? '*'
        : memberBots.some(b => b.botId === policyFromBotId)
          ? policyFromBotId
          : (handoffDefaultMode === 'auto' ? '*' : memberBots[0]!.botId)
      if (prev !== '' && prev !== effectiveFrom && memberBots.some(b => b.botId === prev)) return prev
      return memberBots.find(b => b.botId !== effectiveFrom)?.botId ?? ''
    })
  }, [handoffDefaultMode, memberBots, open, policyFromBotId])

  const handleSwitchDefaultMode = useCallback((nextMode: 'manual' | 'auto') => {
    setHandoffDefaultMode(nextMode)
    if (nextMode === 'auto') {
      if (group?.maxAutoHops === undefined) setUnlimitedHops(true)
      setPolicyFromBotId('*')
    } else {
      if (group?.maxAutoHops === undefined) setUnlimitedHops(false)
      setPolicyFromBotId(prev => (prev === '*' ? (memberBots[0]?.botId ?? '') : prev))
    }
  }, [group?.maxAutoHops, memberBots])

  const handleAddPolicy = useCallback(() => {
    if (policyFromBotId === '' || policyToBotId === '' || policyFromBotId === policyToBotId) return
    const nextMode: PanelGroupHandoffPolicy['mode'] = handoffDefaultMode === 'auto' ? 'require-approval' : 'auto-when-viewing'
    const effectiveHops = unlimitedHops ? 0 : Math.min(20, Math.max(1, Math.round(groupMaxHops)))
    setPolicies(prev => {
      const nextItem: PanelGroupHandoffPolicy = {
        id: nextMode === 'require-approval'
          ? `pol-req-${policyFromBotId === '*' ? 'any' : policyFromBotId}-${policyToBotId}`
          : `pol-${policyFromBotId}-${policyToBotId}`,
        fromBotId: policyFromBotId,
        toBotId: policyToBotId,
        mode: nextMode,
        ...(nextMode === 'require-approval' ? {} : { maxAutoHops: effectiveHops }),
        enabled: true,
      }
      const idx = prev.findIndex(p => p.fromBotId === policyFromBotId && p.toBotId === policyToBotId)
      if (idx >= 0) {
        return prev.map((p, i) => (i === idx ? nextItem : p))
      }
      return [...prev, nextItem]
    })
  }, [groupMaxHops, handoffDefaultMode, policyFromBotId, policyToBotId, unlimitedHops])

  const handleDeletePolicy = useCallback((policyId: string) => {
    setPolicies(prev => prev.filter(p => p.id !== policyId))
  }, [])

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
    const trimmedRules = groupRules.replace(/\r\n/g, '\n').trim()
    if (trimmedRules !== '' && utf8ByteLengthUi(trimmedRules) > GROUP_RULES_MAX_BYTES_UI) {
      setError(t('workbenchGroupRulesTooLong'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const validHost = hostChatId !== undefined && memberChats.some(m => m.chatId === hostChatId) ? hostChatId : undefined
      const validBotIds = new Set(memberBots.map(b => b.botId))
      const effectiveGroupHops = unlimitedHops ? 0 : Math.min(20, Math.max(1, Math.round(groupMaxHops)))
      const validPolicies = policies
        .filter(p => (p.fromBotId === '*' || validBotIds.has(p.fromBotId)) && validBotIds.has(p.toBotId) && p.fromBotId !== p.toBotId)
        .map(p => (p.mode === 'require-approval' ? { ...p } : { ...p, maxAutoHops: effectiveGroupHops }))
      const prevPolicies = group.handoffPolicies ?? []
      const policiesChanged = validPolicies.length !== prevPolicies.length
        || validPolicies.some((p, i) => {
          const o = prevPolicies[i]
          return o === undefined || o.id !== p.id || o.fromBotId !== p.fromBotId || o.toBotId !== p.toBotId || o.mode !== p.mode || o.maxAutoHops !== p.maxAutoHops || o.enabled !== p.enabled
        })
      const prevDefaultMode: 'manual' | 'auto' = group.handoffDefaultMode === 'auto' ? 'auto' : 'manual'
      const defaultModeChanged = handoffDefaultMode !== prevDefaultMode
      const prevEffectiveHops = group.maxAutoHops ?? (prevDefaultMode === 'auto' ? 0 : 3)
      const maxHopsChanged = effectiveGroupHops !== prevEffectiveHops
      const prevRules = (group.groupRules ?? '').replace(/\r\n/g, '\n').trim()
      const rulesChanged = trimmedRules !== prevRules
      await onUpdate(group.id, {
        name: trimmed,
        defaultCwd: cwd ?? null,
        ...(validHost === undefined ? {} : { hostChatId: validHost }),
        ...(defaultModeChanged ? { handoffDefaultMode } : {}),
        ...(maxHopsChanged || policiesChanged || defaultModeChanged ? { maxAutoHops: effectiveGroupHops } : {}),
        ...(policiesChanged ? { handoffPolicies: validPolicies } : {}),
        ...(rulesChanged ? { groupRules: trimmedRules === '' ? null : trimmedRules } : {}),
      })
      onClose()
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
    } finally {
      setBusy(false)
    }
  }, [cwd, group, groupMaxHops, groupRules, handoffDefaultMode, hostChatId, memberBots, memberChats, name, onClose, onUpdate, policies, t, unlimitedHops])

  const handleDelete = useCallback(async () => {
    if (group === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      await onDelete(group.id)
      setConfirmDelete(false)
      onClose()
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
      setConfirmDelete(false)
    } finally {
      setBusy(false)
    }
  }, [group, onClose, onDelete, t])

  if (group === undefined) return null

  const runAddMember = (candidate: EligibleGroupCandidate) => {
    setBusy(true)
    setError(undefined)
    onAddMember(group.id, candidate.chatId, candidate)
      .then(() => {
        setPendingForkCandidate(undefined)
        setPendingJoinCandidate(undefined)
      })
      .catch((err: unknown) => {
        setPendingForkCandidate(undefined)
        setPendingJoinCandidate(undefined)
        setError(formatWorkbenchError(err, t))
      })
      .finally(() => { setBusy(false) })
  }

  return (
    <>
      {open ? <MarkdownCompactStyle /> : null}
      <Modal
        open={open && !confirmDelete && pendingForkCandidate === undefined && pendingJoinCandidate === undefined}
        onClose={onClose}
        title={t('workbenchGroupSettings')}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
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
        <div style={styles.modalBody} data-workbench-modal-body="" data-group-settings-modal="">
          <WorkbenchErrorBanner error={error} t={t} />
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
          {(() => {
            const rulesBytes = utf8ByteLengthUi(groupRules.replace(/\r\n/g, '\n').trim())
            const rulesOverLimit = rulesBytes > GROUP_RULES_MAX_BYTES_UI
            return (
              <div style={styles.field}>
                <div style={styles.labelRow}>
                  <label style={styles.label} htmlFor="acp-edit-group-rules">{t('workbenchGroupRulesLabel')}</label>
                  <span
                    style={{
                      fontSize: FONT_SIZE_MICRO,
                      color: rulesOverLimit ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-tertiary)',
                    }}
                    data-group-rules-bytes=""
                  >
                    {t('workbenchGroupRulesBytes', { bytes: rulesBytes, max: GROUP_RULES_MAX_BYTES_UI })}
                  </span>
                </div>
                <textarea
                  id="acp-edit-group-rules"
                  style={styles.textarea}
                  rows={3}
                  disabled={busy}
                  value={groupRules}
                  placeholder={t('workbenchGroupRulesPlaceholder')}
                  data-group-rules-input=""
                  onChange={e => { setGroupRules(e.target.value); if (error !== undefined) setError(undefined) }}
                />
                <p style={styles.hint}>{t('workbenchGroupRulesHint')}</p>
              </div>
            )
          })()}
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
              <div style={styles.memberList} data-group-members-list="">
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
                              .catch((err: unknown) => { setError(formatWorkbenchError(err, t)) })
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
                  <div style={styles.candidateList} data-group-candidates="">
                    {candidates.map(candidate => (
                      <PanelCard key={candidate.botId} style={styles.memberRow} data-group-candidate={candidate.chatId}>
                        <span style={styles.memberInfo}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                            <span style={styles.memberName}>{candidate.name}</span>
                            {candidate.disabledReason !== undefined ? (
                              <Tag tone="neutral" data-candidate-disabled-reason="">
                                {candidate.disabledReason}
                              </Tag>
                            ) : candidate.alreadyForkedInGroup === true ? (
                              <Tag tone="neutral" data-candidate-already-forked="">
                                {t('workbenchCandidateAlreadyForked')}
                              </Tag>
                            ) : candidate.otherGroupNames !== undefined && candidate.otherGroupNames.length > 0 ? (
                              <Tag tone="neutral" data-candidate-other-groups="" data-group-candidate-fork="">
                                {t('workbenchCandidateInGroupFork', { groups: candidate.otherGroupNames.join(', ') })}
                              </Tag>
                            ) : null}
                          </span>
                          <span style={styles.memberCwd} title={candidate.cwd}>{shortenDisplayPath(candidate.cwd)}</span>
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || candidate.disabledReason !== undefined}
                          title={candidate.disabledReason}
                          data-group-candidate-add={candidate.botId}
                          onClick={() => {
                            if (candidate.disabledReason !== undefined) return
                            if (candidate.otherGroupNames !== undefined && candidate.otherGroupNames.length > 0) {
                              setPendingForkCandidate(candidate)
                              return
                            }
                            setPendingJoinCandidate(candidate)
                          }}
                        >
                          {t('workbenchGroupAddMember')}
                        </Button>
                      </PanelCard>
                    ))}
                  </div>
                  <GroupPrivacyNotice t={t} />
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
          <div style={styles.field} data-group-policy-section="">
            <div style={styles.labelRow}>
              <span style={styles.label}>{t('groupPolicySectionHeading')}</span>
              <Tag tone={handoffDefaultMode === 'auto' ? 'info' : 'neutral'}>
                {t(handoffDefaultMode === 'auto' ? 'groupPolicyModeBadgeAutoAll' : 'groupPolicyModeBadge')}
              </Tag>
            </div>
            <div
              role="radiogroup"
              aria-label={t('groupPolicySectionHeading')}
              data-group-policy-default-mode-group=""
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
            >
              {(['manual', 'auto'] as const).map(modeOpt => {
                const active = handoffDefaultMode === modeOpt
                return (
                  <Button
                    key={modeOpt}
                    size="sm"
                    variant={active ? 'primary' : 'outline'}
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    data-group-policy-default-mode={modeOpt}
                    onClick={() => { handleSwitchDefaultMode(modeOpt) }}
                  >
                    {t(modeOpt === 'auto' ? 'groupPolicyDefaultModeAuto' : 'groupPolicyDefaultModeManual')}
                  </Button>
                )
              })}
            </div>
            <p style={styles.hint}>
              {t(handoffDefaultMode === 'auto' ? 'groupPolicySectionHintAutoAll' : 'groupPolicySectionHint')}
            </p>
            {memberBots.length >= 2 ? (
              <div
                data-group-policy-budget-row=""
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: '0.5px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                }}
              >
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', flex: 'none' }}>
                  <input
                    type="checkbox"
                    checked={unlimitedHops}
                    disabled={busy}
                    data-group-policy-unlimited=""
                    onChange={e => { setUnlimitedHops(e.target.checked) }}
                    style={{ margin: 0, accentColor: 'var(--dsw-alias-brand-primary)' }}
                  />
                  <span>{t('groupPolicyUnlimitedToggle')}</span>
                </label>
                {unlimitedHops ? (
                  <span data-group-policy-hops-label="" style={{ fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-secondary)' }}>
                    {t('groupPolicyUnlimitedLabel')}
                  </span>
                ) : (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-secondary)', flex: '1 1 auto', justifyContent: 'flex-end' }}>
                    <span data-group-policy-hops-label="">{t('groupPolicyMaxHopsLabel', { count: groupMaxHops })}</span>
                    <input
                      type="range"
                      min={1}
                      max={20}
                      step={1}
                      value={groupMaxHops}
                      disabled={busy}
                      data-group-policy-max-hops=""
                      onChange={e => { setGroupMaxHops(Number(e.target.value)) }}
                      style={{ flex: '0 1 116px', accentColor: 'var(--dsw-alias-brand-primary)' }}
                    />
                  </label>
                )}
              </div>
            ) : null}
            {policies.length === 0 ? (
              <p style={styles.hint} data-group-policy-empty="">
                {t(handoffDefaultMode === 'auto' ? 'groupPolicyEmptyAutoAll' : 'groupPolicyEmpty')}
              </p>
            ) : (
              <div style={styles.memberList} data-group-policy-list="">
                {policies.map(pol => (
                  <PanelCard key={pol.id} style={styles.memberRow} data-group-policy-row={pol.id}>
                    <span style={styles.memberInfo}>
                      <span style={styles.memberName}>
                        {pol.fromBotId === '*' ? t('groupPolicyAnyMember') : (botNameById.get(pol.fromBotId) ?? pol.fromBotId)} → {botNameById.get(pol.toBotId) ?? pol.toBotId}
                      </span>
                      <span style={styles.memberCwd}>
                        {t(pol.mode === 'require-approval' ? 'groupPolicyModeBadgeRequireApproval' : 'groupPolicyModeBadge')}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      data-group-policy-delete={pol.id}
                      onClick={() => { handleDeletePolicy(pol.id) }}
                    >
                      {t('groupPolicyDeleteBtn')}
                    </Button>
                  </PanelCard>
                ))}
              </div>
            )}
            {memberBots.length < 2 ? (
              <p style={styles.hint}>{t('groupPolicyNeedTwoMembers')}</p>
            ) : (
              <div
                data-group-policy-add-row=""
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '0.5px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                }}
              >
                <select
                  aria-label={t('groupPolicyFromLabel')}
                  data-group-policy-from=""
                  value={policyFromBotId}
                  disabled={busy}
                  onChange={e => {
                    const nextFrom = e.target.value
                    setPolicyFromBotId(nextFrom)
                    if (nextFrom === policyToBotId) {
                      const alt = memberBots.find(b => b.botId !== nextFrom)
                      setPolicyToBotId(alt?.botId ?? '')
                    }
                  }}
                  style={{
                    flex: '1 1 110px',
                    minWidth: 0,
                    height: 28,
                    borderRadius: 6,
                    border: '0.5px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-base)',
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: FONT_SIZE_SMALL,
                    padding: '0 8px',
                  }}
                >
                  {handoffDefaultMode === 'auto' ? (
                    <option value="*">{t('groupPolicyAnyMember')}</option>
                  ) : null}
                  {memberBots.map(b => (
                    <option key={b.botId} value={b.botId}>{b.name}</option>
                  ))}
                </select>
                <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: FONT_SIZE_SMALL }}>→</span>
                <select
                  aria-label={t('groupPolicyToLabel')}
                  data-group-policy-to=""
                  value={policyToBotId}
                  disabled={busy}
                  onChange={e => { setPolicyToBotId(e.target.value) }}
                  style={{
                    flex: '1 1 110px',
                    minWidth: 0,
                    height: 28,
                    borderRadius: 6,
                    border: '0.5px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-base)',
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: FONT_SIZE_SMALL,
                    padding: '0 8px',
                  }}
                >
                  {memberBots
                    .filter(b => b.botId !== policyFromBotId)
                    .map(b => (
                      <option key={b.botId} value={b.botId}>{b.name}</option>
                    ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || policyFromBotId === '' || policyToBotId === '' || policyFromBotId === policyToBotId}
                  data-group-policy-add=""
                  onClick={handleAddPolicy}
                >
                  {t(handoffDefaultMode === 'auto' ? 'groupPolicyAddBlockBtn' : 'groupPolicyAddBtn')}
                </Button>
              </div>
            )}
          </div>
          <div style={styles.dangerZone}>
            <span style={styles.hint}>{t('workbenchGroupDeleteHint')}</span>
            <Button size="sm" variant="outline" disabled={busy} data-group-delete-trigger="" onClick={() => { setConfirmDelete(true) }}>
              {t('workbenchGroupDelete')}
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        open={open && pendingJoinCandidate !== undefined}
        tone="warning"
        onClose={() => { if (!busy) setPendingJoinCandidate(undefined) }}
        title={pendingJoinCandidate === undefined ? '' : t('workbenchJoinGroupConfirmTitle', {
          bot: pendingJoinCandidate.name,
          group: group.name,
        })}
        description={pendingJoinCandidate === undefined ? undefined : (() => {
          const base = pendingJoinCandidate.hasExistingSession === false
            ? t('workbenchJoinGroupFreshSessionBody')
            : pendingJoinCandidate.running === true
              ? t('workbenchJoinGroupBusyTakeoverBody')
              : t('workbenchJoinGroupHistoryBody')
          return pendingJoinCandidate.ownerSessionLabel !== undefined && pendingJoinCandidate.ownerSessionLabel !== ''
            ? `${base}\n${t('workbenchJoinGroupOwnerNotice', { owner: pendingJoinCandidate.ownerSessionLabel })}`
            : base
        })()}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus="" disabled={busy} onClick={() => { setPendingJoinCandidate(undefined) }}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              data-group-join-history-confirm=""
              data-join-session-mode={pendingJoinCandidate?.hasExistingSession === false ? 'fresh' : pendingJoinCandidate?.running === true ? 'takeover-busy' : 'takeover'}
              onClick={() => {
                if (pendingJoinCandidate !== undefined) runAddMember(pendingJoinCandidate)
              }}
            >
              {t('workbenchJoinGroupConfirmSubmit')}
            </Button>
          </>
        )}
      />
      <Modal
        open={open && pendingForkCandidate !== undefined}
        onClose={() => { if (!busy) setPendingForkCandidate(undefined) }}
        title={pendingForkCandidate === undefined ? '' : t('workbenchForkConfirmTitle', {
          bot: pendingForkCandidate.name,
          group: group.name,
        })}
        description={pendingForkCandidate === undefined ? '' : t('workbenchForkConfirmBody', {
          sourceGroups: (pendingForkCandidate.otherGroupNames ?? []).join(', '),
        })}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus="" disabled={busy} onClick={() => { setPendingForkCandidate(undefined) }}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              data-group-fork-confirm=""
              onClick={() => {
                if (pendingForkCandidate !== undefined) runAddMember(pendingForkCandidate)
              }}
            >
              {t('workbenchForkConfirmSubmit')}
            </Button>
          </>
        )}
      />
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

/** Prefill default Bot name from a 1.x ACP chat (`role ?? label ?? title ?? shortChatId`, D178). */
export function defaultPromoteChatName(chat: Pick<PanelChat, 'chatId' | 'role' | 'label' | 'title'>): string {
  const short = chat.chatId.startsWith('chat-') ? `chat-${chat.chatId.slice(5, 13)}` : chat.chatId.slice(0, 8)
  const raw = (chat.role?.trim() || chat.label?.trim() || chat.title?.trim() || short).replace(/\//g, '-')
  return Array.from(raw).slice(0, 64).join('')
}

export interface PromoteChatModalProps {
  readonly open: boolean
  readonly chat: PanelChat | undefined
  readonly onPromote: (chatId: string, input: PanelPromoteChatInput) => Promise<void>
  readonly onClose: () => void
  readonly t: PanelTranslate
}

/**
 * Official Modal for promoting a 1.x ACP chat IN PLACE to a persistent Bot (D178).
 * Prefills name from `role ?? label ?? title`, shows finalized explanation & role/owner notes,
 * and preserves `chatId`, `remoteSessionId`, `cwd`, and full turn history.
 */
export function PromoteChatModal({
  open,
  chat,
  onPromote,
  onClose,
  t,
}: PromoteChatModalProps): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [avatar, setAvatar] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
  const composingRef = useRef(false)

  useEffect(() => {
    if (!open || chat === undefined) return
    setName(defaultPromoteChatName(chat))
    setPurpose('')
    setAvatar(undefined)
    setError(undefined)
    setSubmitting(false)
  }, [open, chat?.chatId])

  const submit = useCallback(async () => {
    if (chat === undefined || submitting) return
    const trimmed = name.trim()
    if (trimmed === '' || Array.from(trimmed).length > 64) {
      setError(t('workbenchInvalidName'))
      return
    }
    setSubmitting(true)
    setError(undefined)
    try {
      await onPromote(chat.chatId, {
        name: trimmed,
        ...(purpose.trim() === '' ? {} : { purpose: purpose.trim() }),
        ...(avatar === undefined ? {} : { avatar }),
      })
      onClose()
    } catch (err: unknown) {
      setError(formatWorkbenchError(err, t))
    } finally {
      setSubmitting(false)
    }
  }, [avatar, chat, name, onClose, onPromote, purpose, submitting, t])

  if (chat === undefined) return null
  const hasRole = chat.role !== undefined && chat.role.trim() !== ''
  const hasOwner = chat.ownerSessionId !== undefined && chat.ownerSessionId.trim() !== ''
  const turnsCount = chat.turnCount ?? 0

  return (
    <>
      {open ? <MarkdownCompactStyle /> : null}
      <Modal
        open={open}
        onClose={onClose}
        title={t('promoteChatModalTitle')}
        closeLabel={t('dismiss')}
        className={WORKBENCH_MODAL_DIALOG_CLASS}
        contentClassName={WORKBENCH_MODAL_CONTENT_CLASS}
        footer={(
          <>
            <Button variant="outline" disabled={submitting} onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={submitting || name.trim() === ''}
              data-promote-chat-submit=""
              onClick={() => { void submit() }}
            >
              {submitting ? t('promoteChatModalSubmitting') : t('promoteChatModalSubmit')}
            </Button>
          </>
        )}
      >
        <div style={styles.modalBody} data-workbench-modal-body="" data-promote-chat-modal={chat.chatId}>
          <WorkbenchErrorBanner error={error} t={t} />
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 11px',
              borderRadius: 8,
              border: '0.5px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-1)',
              fontSize: FONT_SIZE_SMALL,
              lineHeight: 1.5,
              color: 'var(--dsw-alias-label-secondary)',
            }}
            data-promote-chat-desc=""
          >
            <span>{t('promoteChatModalDesc')}</span>
            {hasRole ? (
              <span data-promote-chat-role-note="" style={{ color: 'var(--dsw-alias-label-primary)' }}>
                {t('promoteChatModalRoleNote', { role: chat.role! })}
              </span>
            ) : null}
            {hasOwner ? (
              <span data-promote-chat-owner-note="" style={{ color: 'var(--dsw-alias-state-warn-primary)' }}>
                {t('promoteChatModalOwnerNote')}
              </span>
            ) : null}
          </div>
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-promote-bot-name">{t('workbenchBotNameLabel')}</label>
            <Input
              id="acp-promote-bot-name"
              data-modal-autofocus=""
              data-promote-bot-name-input=""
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
          <BotAvatarPicker seed={chat.chatId} name={name || chat.chatId} value={avatar} onChange={setAvatar} t={t} />
          <div style={styles.field}>
            <label style={styles.label} htmlFor="acp-promote-bot-purpose">{t('workbenchBotPurposeLabel')}</label>
            <textarea
              id="acp-promote-bot-purpose"
              rows={3}
              style={styles.textarea}
              data-promote-bot-purpose-input=""
              value={purpose}
              placeholder={t('workbenchBotPurposePlaceholder')}
              onChange={e => { setPurpose(e.target.value) }}
            />
          </div>
          <div style={styles.field} data-promote-chat-preserved="">
            <span style={styles.label}>{t('promoteChatModalContextLabel')}</span>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                fontSize: FONT_SIZE_SMALL,
                color: 'var(--dsw-alias-label-secondary)',
              }}
            >
              <span title={chat.cwd}>{shortenDisplayPath(chat.cwd)}</span>
              {chat.backendDisplay !== undefined || chat.backend !== undefined ? (
                <>
                  <MetaDot style={META_DOT_COMPACT_STYLE} />
                  <span>{chat.backendDisplay ?? chat.backend}</span>
                </>
              ) : null}
              <MetaDot style={META_DOT_COMPACT_STYLE} />
              <span>{t('promoteChatModalTurns', { count: turnsCount })}</span>
            </div>
          </div>
        </div>
      </Modal>
    </>
  )
}
