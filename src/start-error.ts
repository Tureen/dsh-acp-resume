/**
 * Structured start / Bot-creation error classification, detail sanitization,
 * and best-effort Lingee cloud/edge diagnostic error wrapper (D139).
 *
 * Pure module (zero `node:*` imports) so host and client share identical
 * reason tags and detail shapes without bundling host code.
 *
 * @module dsh-acp-resume/start-error
 */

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
