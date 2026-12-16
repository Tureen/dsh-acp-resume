/**
 * Structured start / Bot-creation error classification, detail sanitization,
 * and best-effort Lingee cloud/edge diagnostic error wrapper (D139).
 *
 * Pure module (zero `node:*` imports) so host and client share identical
 * reason tags and detail shapes without bundling host code.
 *
 * @module dsh-acp-resume/start-error
 */

import { isAuthFailure } from './failure-class.js'

export type StartErrorReason =
  | 'unknown-backend'
  | 'login-required'
  | 'backend-unavailable'
  | 'chat-busy'
  | 'version-min-not-met'
  | 'spawn-exit'
  | 'handshake-failed'
  | 'session-open-failed'
  | 'invalid-config'
  | 'cloud-session-failed'
  | 'cloud-handshake-failed'
  | 'cloud-timeout'
  | 'start-failed'

const START_ERROR_REASONS: ReadonlySet<string> = new Set<StartErrorReason>([
  'unknown-backend',
  'login-required',
  'backend-unavailable',
  'chat-busy',
  'version-min-not-met',
  'spawn-exit',
  'handshake-failed',
  'session-open-failed',
  'invalid-config',
  'cloud-session-failed',
  'cloud-handshake-failed',
  'cloud-timeout',
  'start-failed',
])

export interface StartErrorDetails {
  readonly reason: StartErrorReason
  readonly detail?: string
  readonly exitCode?: number
  readonly requiredVersion?: string
  readonly currentVersion?: string
  readonly variant?: string
  readonly backend?: string
  readonly cloudSummary?: string
}

const MAX_DETAIL_CHARS = 480

/**
 * Redact home-directory usernames and secret tokens from raw host error text
 * while preserving exit codes, JSON-RPC error codes, version numbers, and key phrases.
 */
export function sanitizeStartErrorDetail(raw: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  let out = raw
    // Redact macOS / Linux / Windows usernames inside file paths (`/Users/alice/` -> `/~/`)
    .replace(/\/Users\/[^/\s:'"]+(?=\/|$)/g, '/~')
    .replace(/\/home\/[^/\s:'"]+(?=\/|$)/g, '/~')
    .replace(/([A-Za-z]:\\)Users\\[^\\\s:'"]+(?=\\|$)/g, '$1~')
    .replace(/([A-Za-z]:\/)Users\/[^/\s:'"]+(?=\/|$)/g, '$1~')
    // Redact Bearer / API / query tokens
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\b(token|api[_-]?key|access[_-]?token|secret|password|authorization|cookie)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}{]+)/gi, '$1$2[REDACTED]')
    .replace(/([?&](?:token|api_key|key|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const chars = Array.from(out)
  if (chars.length > MAX_DETAIL_CHARS) {
    out = `${chars.slice(0, MAX_DETAIL_CHARS - 1).join('')}…`
  }
  return out
}

/** Extract a numeric process exit code from a diagnostic message if present. */
export function extractExitCode(text: string): number | undefined {
  const m = /exit(?:ed with)?\s+code[:\s]+(-?\d+)/i.exec(text)
    ?? /\bcode[:\s]+(-?\d+)\b.*(?:exited|spawn)/i.exec(text)
  if (m === null) return undefined
  const n = Number.parseInt(m[1]!, 10)
  return Number.isSafeInteger(n) ? n : undefined
}

export interface StartBotDiagnosticInfo {
  readonly reason: 'cloud-session-failed' | 'cloud-handshake-failed' | 'cloud-timeout'
  readonly variant: 'cloud' | 'edge'
  readonly backend: string
  readonly exitCode?: number
  readonly probeDetail?: string
  readonly originalDetail: string
  readonly cause: unknown
}

/**
 * Typed error raised by `AcpSessionPool.startBotChat` when best-effort active
 * handshake probing for Lingee `cloud`/`edge` identifies the failure phase (D139).
 */
export class StartBotDiagnosticError extends Error {
  readonly reason: StartBotDiagnosticInfo['reason']
  readonly variant: 'cloud' | 'edge'
  readonly backend: string
  readonly exitCode?: number
  readonly probeDetail?: string
  readonly originalDetail: string

  constructor(info: StartBotDiagnosticInfo) {
    const summary = info.probeDetail
      ? `${info.reason} (${info.variant}): ${info.probeDetail}`
      : `${info.reason} (${info.variant}): ${info.originalDetail}`
    super(summary, { cause: info.cause })
    this.name = 'StartBotDiagnosticError'
    this.reason = info.reason
    this.variant = info.variant
    this.backend = info.backend
    if (info.exitCode !== undefined) this.exitCode = info.exitCode
    if (info.probeDetail !== undefined) this.probeDetail = info.probeDetail
    this.originalDetail = info.originalDetail
  }
}

/** Compact single-line summary extracted from a sanitized cloud/edge session error (D139). */
export function summarizeCloudError(detail: string): string {
  const cleaned = detail
    .replace(/^acp-resume:\s*/i, '')
    .replace(/^new-session failed:\s*/i, '')
    .replace(/^session\/new failed:\s*/i, '')
    .split('\n')[0]
    ?.trim() ?? ''
  const chars = Array.from(cleaned)
  return chars.length <= 120 ? cleaned : `${chars.slice(0, 119).join('')}…`
}

/**
 * Pure structured classification + detail sanitization shared by `mapStartError` (panel RPC)
 * and `pool.ts` (`postToGroupRoom` / `postToGroupMember` failure cards, D139).
 */
export function classifyStartErrorDetails(
  error: unknown,
  stage?: string,
): StartErrorDetails {
  if (error instanceof StartBotDiagnosticError) {
    if (error.reason === 'cloud-session-failed') {
      const cloudSummary = summarizeCloudError(error.originalDetail)
      return {
        reason: 'cloud-session-failed',
        variant: error.variant,
        backend: error.backend,
        detail: error.originalDetail,
        ...(cloudSummary === '' ? {} : { cloudSummary }),
      }
    }
    if (error.reason === 'cloud-timeout') {
      return {
        reason: 'cloud-timeout',
        variant: error.variant,
        backend: error.backend,
        detail: error.originalDetail,
      }
    }
    const combinedDetail = error.probeDetail !== undefined
      && error.probeDetail !== ''
      && !error.originalDetail.includes(error.probeDetail)
      ? `${error.probeDetail}\n${error.originalDetail}`
      : error.originalDetail
    return {
      reason: 'cloud-handshake-failed',
      variant: error.variant,
      backend: error.backend,
      ...(error.exitCode === undefined ? {} : { exitCode: error.exitCode }),
      detail: combinedDetail,
    }
  }

  const rawText = error instanceof Error ? error.message : (typeof error === 'string' ? error : '')
  const cause = error instanceof Error ? error.cause : undefined
  const causeText = cause instanceof Error && cause.message !== '' && !rawText.includes(cause.message)
    ? `${rawText}\n${cause.message}`
    : rawText
  const detail = sanitizeStartErrorDetail(causeText)
  const detailOpt = detail === '' ? {} : { detail }

  if (rawText.includes('unknown backend')) {
    return { reason: 'unknown-backend', ...detailOpt }
  }
  if (rawText.includes('Sign in') || rawText.includes('login-required') || rawText.includes('-32000') || isAuthFailure(rawText)) {
    return { reason: 'login-required', ...detailOpt }
  }
  if (
    rawText.includes('ENOENT')
    || (/\bnot found\b/i.test(rawText) && !/\b(?:session|model|bot|task|group)\b/i.test(rawText))
  ) {
    return { reason: 'backend-unavailable', ...detailOpt }
  }
  if (rawText.includes('in flight') || rawText.includes('already being provisioned')) {
    return { reason: 'chat-busy', ...detailOpt }
  }

  const verMatch = /需\s+.+?\s+≥\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/.exec(rawText)
  if (verMatch !== null) {
    const curMatch = /当前\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/.exec(rawText)
    return {
      reason: 'version-min-not-met',
      requiredVersion: verMatch[1]!,
      ...(curMatch !== null ? { currentVersion: curMatch[1]! } : {}),
      ...detailOpt,
    }
  }

  const exitCode = extractExitCode(causeText)
  if (exitCode !== undefined) {
    return { reason: 'spawn-exit', exitCode, ...detailOpt }
  }

  if (stage === 'initialize' || /stage:\s*initialize|initialize.*failed|handshake/i.test(causeText)) {
    return { reason: 'handshake-failed', ...detailOpt }
  }
  if (stage === 'new-session' || /stage:\s*new-session|stage:\s*session\/new|session\/new/i.test(causeText)) {
    return { reason: 'session-open-failed', ...detailOpt }
  }
  if (/invalid|must be|workspace is fixed|unknown bot|not a directory|does not exist|outside the bound project/i.test(rawText)) {
    return { reason: 'invalid-config', ...detailOpt }
  }
  return { reason: 'start-failed', ...detailOpt }
}

/** Validate a persisted `StartErrorDetails` JSON object from a group room log (D139). */
export function parseStartErrorDetails(raw: unknown): StartErrorDetails | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj['reason'] !== 'string' || !START_ERROR_REASONS.has(obj['reason'])) return undefined
  const out: {
    reason: StartErrorReason
    detail?: string
    exitCode?: number
    requiredVersion?: string
    currentVersion?: string
    variant?: string
    backend?: string
    cloudSummary?: string
  } = { reason: obj['reason'] as StartErrorReason }
  if (typeof obj['detail'] === 'string' && obj['detail'] !== '') out.detail = obj['detail']
  if (typeof obj['exitCode'] === 'number' && Number.isSafeInteger(obj['exitCode'])) out.exitCode = obj['exitCode']
  if (typeof obj['requiredVersion'] === 'string' && obj['requiredVersion'] !== '') out.requiredVersion = obj['requiredVersion']
  if (typeof obj['currentVersion'] === 'string' && obj['currentVersion'] !== '') out.currentVersion = obj['currentVersion']
  if (typeof obj['variant'] === 'string' && obj['variant'] !== '') out.variant = obj['variant']
  if (typeof obj['backend'] === 'string' && obj['backend'] !== '') out.backend = obj['backend']
  if (typeof obj['cloudSummary'] === 'string' && obj['cloudSummary'] !== '') out.cloudSummary = obj['cloudSummary']
  return out
}
