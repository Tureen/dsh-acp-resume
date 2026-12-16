/**
 * Shared D139 workbench error formatter & expandable sanitized detail banner.
 * Used across Bot/Group creation modals (`WorkbenchModals.tsx`), Group Room send
 * & failed reply cards (`GroupRoomView.tsx`), and Direct Chat composer (`ChatDetail.tsx`).
 * @module dsh-acp-resume/client/workbench-error
 */

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { sanitizeStartErrorDetail, type StartErrorDetails } from '../start-error.ts'
import type { PanelTranslate } from './locales.ts'
import { FONT_SIZE_MICRO, FONT_SIZE_SMALL, GHOST_LINK_STYLE } from './panel-chrome.tsx'

export interface WorkbenchErrorDisplay {
  readonly summary: string
  readonly detail?: string
}

export function isDuplicateBotError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes('already exists')
}

export function readStartErrorDetails(error: unknown): Partial<StartErrorDetails> | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const raw = Reflect.get(error, 'details') ?? Reflect.get(error, 'data')
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  return raw as Partial<StartErrorDetails>
}

/** Whether an error carries D139 structured start/send failure metadata worth rendering via {@link formatWorkbenchActionError}. */
export function hasStructuredStartError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = Reflect.get(error, 'code')
  if (
    code === 'acp-resume/start-failed'
    || code === 'acp-resume/login-required'
    || code === 'acp-resume/backend-unavailable'
    || code === 'acp-resume/unknown-backend'
  ) {
    return true
  }
  const details = readStartErrorDetails(error)
  return typeof details?.reason === 'string' && String(details.reason) !== ''
}

/**
 * Format a workbench RPC/start/send failure into a user-readable reason plus an optional
 * expandable sanitized technical detail block (D139). Preserves existing login & duplicate-name copy.
 */
export function formatWorkbenchActionError(error: unknown, t: PanelTranslate): WorkbenchErrorDisplay {
  if (isDuplicateBotError(error)) {
    return { summary: t('workbenchBotDuplicateName') }
  }
  const code = typeof error === 'object' && error !== null && typeof Reflect.get(error, 'code') === 'string'
    ? Reflect.get(error, 'code') as string
    : undefined
  const details = readStartErrorDetails(error)
  const reason = details?.reason
  const rawDetail = typeof details?.detail === 'string' && details.detail.trim() !== ''
    ? details.detail.trim()
    : (error instanceof Error && error.message.trim() !== ''
        ? sanitizeStartErrorDetail(error.message.replace(/^[a-z0-9-]+\/[a-z0-9-]+:\s*/i, ''))
        : undefined)
  const detailOpt = rawDetail !== undefined && rawDetail !== '' ? { detail: rawDetail } : {}

  // Preserve exact existing login copy (D89 / D139 Mutation ③).
  if (code === 'acp-resume/login-required' || reason === 'login-required') {
    return { summary: t('directChatErrorLoginRequired'), ...detailOpt }
  }

  const modeLabel = details?.variant === 'edge' ? t('workbenchStartModeEdge') : t('workbenchStartModeCloud')

  if (reason === 'cloud-session-failed') {
    const cloudDetail = typeof details?.cloudSummary === 'string' && details.cloudSummary.trim() !== ''
      ? details.cloudSummary.trim()
      : (rawDetail?.split('\n')[0]?.trim() || 'session/new rejected')
    return {
      summary: t('workbenchActionFailedReason', {
        reason: t('workbenchStartErrCloudSession', { mode: modeLabel, detail: cloudDetail }),
      }),
      ...detailOpt,
    }
  }
  if (reason === 'cloud-handshake-failed') {
    const reasonText = typeof details?.exitCode === 'number'
      ? t('workbenchStartErrCloudHandshakeCode', { mode: modeLabel, code: details.exitCode })
      : t('workbenchStartErrCloudHandshake', { mode: modeLabel })
    return { summary: t('workbenchActionFailedReason', { reason: reasonText }), ...detailOpt }
  }
  if (reason === 'cloud-timeout') {
    return {
      summary: t('workbenchActionFailedReason', {
        reason: t('workbenchStartErrCloudTimeout', { mode: modeLabel }),
      }),
      ...detailOpt,
    }
  }
  if (reason === 'spawn-exit' && typeof details?.exitCode === 'number') {
    return {
      summary: t('workbenchActionFailedReason', {
        reason: t('workbenchStartErrSpawnExit', { code: details.exitCode }),
      }),
      ...detailOpt,
    }
  }
  if (reason === 'version-min-not-met') {
    const reasonText = rawDetail !== undefined && rawDetail.includes('≥')
      ? rawDetail.replace(/^acp-resume:\s*/i, '')
      : t('workbenchStartErrVersionGate', { version: details?.requiredVersion ?? '' })
    return { summary: t('workbenchActionFailedReason', { reason: reasonText }), ...detailOpt }
  }
  if (code === 'acp-resume/backend-unavailable' || reason === 'backend-unavailable') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrUnavailable') }), ...detailOpt }
  }
  if (code === 'acp-resume/unknown-backend' || reason === 'unknown-backend') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrUnknownBackend') }), ...detailOpt }
  }
  if (code === 'acp-resume/chat-busy' || reason === 'chat-busy') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrBusy') }), ...detailOpt }
  }
  if (reason === 'handshake-failed') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrHandshake') }), ...detailOpt }
  }
  if (reason === 'session-open-failed') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrSessionOpen') }), ...detailOpt }
  }
  if (reason === 'invalid-config') {
    return { summary: t('workbenchActionFailedReason', { reason: t('workbenchStartErrInvalidConfig') }), ...detailOpt }
  }

  if (rawDetail !== undefined && rawDetail !== '') {
    const firstLine = rawDetail.split('\n')[0]?.trim() ?? rawDetail
    const shortReason = Array.from(firstLine).length <= 120 ? firstLine : `${Array.from(firstLine).slice(0, 119).join('')}…`
    return {
      summary: t('workbenchActionFailedReason', { reason: shortReason }),
      detail: rawDetail,
    }
  }
  return { summary: t('workbenchActionFailed') }
}

/** Shared inline error alert with optional expandable sanitized technical detail and trailing action slot (D139). */
export function WorkbenchErrorBanner({
  error,
  action,
  summaryDataAttr,
  wrapRole = 'alert',
  t,
}: {
  readonly error: WorkbenchErrorDisplay | string | undefined
  readonly action?: ReactNode
  readonly summaryDataAttr?: string
  readonly wrapRole?: 'alert' | undefined
  readonly t: PanelTranslate
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const normalized: WorkbenchErrorDisplay | undefined = typeof error === 'string'
    ? { summary: error }
    : error

  useEffect(() => {
    setExpanded(false)
  }, [normalized?.summary, normalized?.detail])

  if (normalized === undefined) return null
  const hasDetail = normalized.detail !== undefined && normalized.detail.trim() !== ''
  const summaryAttrs = summaryDataAttr !== undefined
    ? { [summaryDataAttr]: '', 'data-workbench-error-summary': '' }
    : { 'data-workbench-error-summary': '' }
  return (
    <div role={wrapRole} style={styles.errorBox}>
      <div style={styles.errorSummaryRow}>
        <span style={styles.error} {...summaryAttrs}>{normalized.summary}</span>
        {hasDetail ? (
          <button
            type="button"
            style={styles.errorDetailToggle}
            data-workbench-error-detail-toggle=""
            aria-expanded={expanded}
            onClick={() => { setExpanded(v => !v) }}
          >
            {expanded ? t('workbenchErrorHideDetail') : t('workbenchErrorShowDetail')}
          </button>
        ) : null}
        {action}
      </div>
      {expanded && hasDetail ? (
        <pre style={styles.errorDetailBox} data-workbench-error-detail="">{normalized.detail}</pre>
      ) : null}
    </div>
  )
}

const styles = {
  errorBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
    flex: 1,
  },
  errorSummaryRow: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 8,
    flexWrap: 'wrap',
    minWidth: 0,
  },
  error: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-state-error-primary)',
    overflowWrap: 'anywhere',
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
