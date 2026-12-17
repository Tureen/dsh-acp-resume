/**
 * Shared D139 workbench error expandable sanitized detail banner.
 * Re-exports pure formatters from {@link ./workbench-error-format.ts}.
 * @module dsh-acp-resume/client/workbench-error
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { PanelTranslate } from './locales.ts'
import { FONT_SIZE_MICRO, FONT_SIZE_SMALL, GHOST_LINK_STYLE } from './panel-chrome.tsx'
import type { WorkbenchErrorDisplay } from './workbench-error-format.ts'

export {
  formatWorkbenchActionError,
  hasStructuredStartError,
  isDuplicateBotError,
  readStartErrorDetails,
  type WorkbenchErrorDisplay,
} from './workbench-error-format.ts'

/** Compact copyable terminal command row (`<code>` + one-click copy button, D146). */
export function CopyCommandRow({
  command,
  t,
}: {
  readonly command: string
  readonly t: PanelTranslate
}): ReactNode {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current)
  }, [])

  const onCopy = useCallback(() => {
    try {
      void navigator.clipboard?.writeText(command)?.catch(() => undefined)
    } catch { /* clipboard unavailable */ }
    setCopied(true)
    if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { setCopied(false) }, 1_400)
  }, [command])

  return (
    <div style={styles.commandRow} data-workbench-error-command-row="">
      <code style={styles.commandCode} data-workbench-error-command="">{command}</code>
      <button
        type="button"
        style={styles.commandCopyBtn}
        data-workbench-error-copy-btn=""
        data-copied={copied ? '' : undefined}
        aria-label={t(copied ? 'workbenchErrorCopiedCommand' : 'workbenchErrorCopyCommand')}
        onClick={onCopy}
      >
        {t(copied ? 'workbenchErrorCopiedCommand' : 'workbenchErrorCopyCommand')}
      </button>
    </div>
  )
}

/** Shared inline error alert with optional expandable sanitized technical detail and trailing action slot (D139). */
export function WorkbenchErrorBanner({
  error,
  action,
  summaryDataAttr,
  inline = false,
  t,
}: {
  readonly error: WorkbenchErrorDisplay | string | undefined
  readonly action?: ReactNode
  readonly summaryDataAttr?: string
  /** Set `true` when already wrapped inside an outer `role="alert"` container to avoid nested alerts. */
  readonly inline?: boolean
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
    <div role={inline ? undefined : 'alert'} style={styles.errorBox}>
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
      {normalized.copyCommand !== undefined && normalized.copyCommand.trim() !== '' ? (
        <CopyCommandRow command={normalized.copyCommand} t={t} />
      ) : null}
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
  commandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '5px 8px',
    borderRadius: 6,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-2, transparent)',
    minWidth: 0,
  },
  commandCode: {
    flex: '1 1 auto',
    minWidth: 0,
    fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-label-primary)',
    overflowWrap: 'anywhere',
    userSelect: 'all',
  },
  commandCopyBtn: {
    ...GHOST_LINK_STYLE,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-secondary)',
    textDecoration: 'underline',
    flexShrink: 0,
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
