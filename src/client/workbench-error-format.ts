/**
 * Pure React-free D139 workbench error formatter & structured start/send error classifier.
 * Safe to import from Node-environment tests and React-free data sources (`chats-source.ts`).
 * @module dsh-acp-resume/client/workbench-error-format
 */

import { AUTH_REQUIRED_MESSAGE_PATTERN, isAuthFailure } from '../failure-class.ts'
import { formatServiceRestartCommand, sanitizeStartErrorDetail, type StartErrorDetails, type StartErrorReason } from '../start-error.ts'
import type { PanelTranslate } from './locales.ts'

export interface WorkbenchErrorDisplay {
  readonly summary: string
  readonly detail?: string
  /** Optional runnable terminal command rendered as a copyable `<code>` row (D146). */
  readonly copyCommand?: string
}

const START_ERROR_REASON_SET: ReadonlySet<string> = new Set<StartErrorReason>([
  'unknown-backend',
  'login-required',
  'backend-unavailable',
  'chat-busy',
  'version-min-not-met',
  'service-version-mismatch',
  'spawn-exit',
  'handshake-failed',
  'session-open-failed',
  'invalid-config',
  'cloud-session-failed',
  'cloud-handshake-failed',
  'cloud-timeout',
  'start-failed',
])

const GROUP_SPECIFIC_CODES: ReadonlySet<string> = new Set([
  'acp-resume/host-unavailable',
  'acp-resume/group-image-error',
  'acp-resume/group-file-error',
  'acp-resume/unknown-mention',
  'acp-resume/ambiguous-mention',
  'acp-resume/group-revision-mismatch',
  'acp-resume/post-too-long',
  'acp-resume/image-steer-unsupported',
  'acp-resume/file-steer-unsupported',
])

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
  if (typeof code === 'string' && GROUP_SPECIFIC_CODES.has(code)) return false
  if (
    code === 'acp-resume/start-failed'
    || code === 'acp-resume/login-required'
    || code === 'acp-resume/backend-unavailable'
    || code === 'acp-resume/unknown-backend'
  ) {
    return true
  }
  const details = readStartErrorDetails(error)
  return typeof details?.reason === 'string' && START_ERROR_REASON_SET.has(details.reason)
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
  if (code === 'acp-resume/owner-bound-bot') {
    return { summary: t('botOwnerBoundNoGroup') }
  }
  if (code === 'acp-resume/promoted-to-bot') {
    return { summary: t('promoteChatReadOnlyBanner') }
  }
  if (code === 'acp-resume/promote-failed') {
    const rawReason: unknown = typeof details === 'object' && details !== null ? Reflect.get(details as object, 'reason') : undefined
    if (rawReason === 'workflow-running') return { summary: t('promoteChatWorkflowRunningError') }
    if (rawReason === 'already-bot') return { summary: t('promoteChatAlreadyBotError') }
  }
  const rawDetail = typeof details?.detail === 'string' && details.detail.trim() !== ''
    ? details.detail.trim()
    : (error instanceof Error && error.message.trim() !== ''
        ? sanitizeStartErrorDetail(error.message.replace(/^[a-z0-9-]+\/[a-z0-9-]+:\s*/i, ''))
        : undefined)
  const detailOpt = rawDetail !== undefined && rawDetail !== '' ? { detail: rawDetail } : {}

  // D146: Explicit backend service restart failure / timeout / unsupported RPC error.
  if (code === 'acp-resume/service-restart-failed') {
    const rawRestartReason: unknown = details === undefined ? undefined : Reflect.get(details, 'reason')
    const restartReason = typeof rawRestartReason === 'string' ? rawRestartReason : 'failed'
    const key = restartReason === 'timeout'
      ? 'backendRestartErrorTimeout'
      : restartReason === 'unsupported'
        ? 'backendRestartErrorUnsupported'
        : 'backendRestartErrorFailed'
    return { summary: t(key), ...detailOpt }
  }

  // D146: CLI vs running background service version mismatch takes precedence over login / cloud copy.
  if (reason === 'service-version-mismatch') {
    const cliVersion = typeof details?.cliVersion === 'string' && details.cliVersion.trim() !== '' ? details.cliVersion.trim() : undefined
    const serviceVersion = typeof details?.serviceVersion === 'string' && details.serviceVersion.trim() !== '' ? details.serviceVersion.trim() : undefined
    const serviceHome = typeof details?.serviceHome === 'string' && details.serviceHome.trim() !== '' ? details.serviceHome.trim() : undefined
    const command = formatServiceRestartCommand(serviceHome)
    const reasonText = cliVersion !== undefined && serviceVersion !== undefined
      ? t('workbenchStartErrServiceVersionMismatch', { cliVersion, serviceVersion, command })
      : t('workbenchStartErrServiceVersionMismatchGeneric', { command })
    return {
      summary: t('workbenchActionFailedReason', { reason: reasonText }),
      copyCommand: command,
      ...detailOpt,
    }
  }

  // Preserve exact existing login copy (D89 / D139 Mutation ③).
  if (code === 'acp-resume/login-required' || reason === 'login-required') {
    return { summary: t('directChatErrorLoginRequired'), ...detailOpt }
  }

  const modeLabel = details?.variant === 'edge' ? t('workbenchStartModeEdge') : t('workbenchStartModeCloud')

  if (reason === 'cloud-session-failed') {
    const cloudDetail = typeof details?.cloudSummary === 'string' && details.cloudSummary.trim() !== ''
      ? details.cloudSummary.trim()
      : (rawDetail?.split('\n')[0]?.trim() || 'session/new rejected')
    const authText = `${cloudDetail}\n${rawDetail ?? ''}`
    const isCloudAuth = isAuthFailure({ message: authText }) || AUTH_REQUIRED_MESSAGE_PATTERN.test(authText)
    return {
      summary: t('workbenchActionFailedReason', {
        reason: t(isCloudAuth ? 'workbenchStartErrCloudSessionAuth' : 'workbenchStartErrCloudSession', { mode: modeLabel, detail: cloudDetail }),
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
