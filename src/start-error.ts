/**
 * Structured start / Bot-creation & send error classification, detail sanitization,
 * and best-effort Lingee cloud/edge diagnostic error wrapper (D139 / D142).
 *
 * Pure module (zero `node:*` imports) so host and client share identical
 * reason tags and detail shapes without bundling host code.
 *
 * @module dsh-acp-resume/start-error
 */

import { AUTH_REQUIRED_MESSAGE_PATTERN, isAuthFailure } from './failure-class.js'

export type StartErrorReason =
  | 'unknown-backend'
  | 'login-required'
  | 'backend-unavailable'
  | 'chat-busy'
  | 'version-min-not-met'
  | 'service-version-mismatch'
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

export interface StartErrorDetails {
  readonly reason: StartErrorReason
  readonly detail?: string
  readonly exitCode?: number
  readonly requiredVersion?: string
  readonly currentVersion?: string
  readonly cliVersion?: string
  readonly serviceVersion?: string
  /** Full configured `LINGEE_HOME` path for copyable per-environment restart guidance (D146). */
  readonly serviceHome?: string
  readonly variant?: string
  readonly backend?: string
  readonly cloudSummary?: string
}

/** Parsed CLI vs running background service version mismatch details (D146). */
export interface ServiceVersionMismatchInfo {
  readonly cliVersion?: string
  readonly serviceVersion?: string
}

const SAFE_SHELL_VALUE = /^[A-Za-z0-9_./:@%+=,-]+$/

/**
 * Build a copyable shell command to restart the Lingee background service for the given `LINGEE_HOME`.
 * Keeps the full path unredacted so the user can copy and run it directly in a terminal (D146).
 */
export function formatServiceRestartCommand(serviceHome?: string): string {
  const home = serviceHome?.trim()
  if (home === undefined || home === '') return 'lingee-cli service restart'
  const rendered = SAFE_SHELL_VALUE.test(home) ? home : `'${home.replace(/'/g, `'\\''`)}'`
  return `LINGEE_HOME=${rendered} lingee-cli service restart`
}

/** Walk an error and its `.cause` chain (depth ≤ 6) looking for an attached `serviceHome` string. */
function extractServiceHome(error: unknown): string | undefined {
  const seen = new Set<object>()
  let cur: unknown = error
  for (let depth = 0; depth < 6 && cur !== undefined && cur !== null; depth += 1) {
    if (typeof cur !== 'object') break
    if (seen.has(cur)) break
    seen.add(cur)
    const raw: unknown = Reflect.get(cur, 'serviceHome')
    if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
    cur = Reflect.get(cur, 'cause')
  }
  return undefined
}

const SERVICE_VERSION_MISMATCH_PATTERN = /running service version differs(?:\s+from\s+this\s+CLI)?/i
const SERVICE_MISMATCH_CLI_VERSION = /\bCLI\s+version\s*["':=]?\s*v?([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?)/i
const SERVICE_MISMATCH_RUNNING_VERSION = /\b(?:running\s+)?service\s+version\s*["':=]?\s*v?([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?)/i

/**
 * Detect a CLI vs running background service version mismatch from an error object or message string (D146).
 * Message-based and backend-agnostic so any ACP CLI reporting this mismatch classifies identically.
 */
export function parseServiceVersionMismatch(errorOrText: unknown): ServiceVersionMismatchInfo | undefined {
  const texts = typeof errorOrText === 'string'
    ? [errorOrText]
    : extractErrorMessages(errorOrText)
  let matched = false
  let cliVersion: string | undefined
  let serviceVersion: string | undefined
  for (const text of texts) {
    if (!SERVICE_VERSION_MISMATCH_PATTERN.test(text)) continue
    matched = true
    if (cliVersion === undefined) cliVersion = SERVICE_MISMATCH_CLI_VERSION.exec(text)?.[1]
    if (serviceVersion === undefined) serviceVersion = SERVICE_MISMATCH_RUNNING_VERSION.exec(text)?.[1]
    if (cliVersion !== undefined && serviceVersion !== undefined) break
  }
  if (!matched) return undefined
  return {
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(serviceVersion === undefined ? {} : { serviceVersion }),
  }
}

const MAX_DETAIL_CHARS = 480
const OUTER_WRAPPER_PATTERN = /^(?:acp-resume:\s*)?Subagent failure\b/i

/**
 * Redact home-directory usernames and secret tokens from raw host error text
 * while preserving exit codes, JSON-RPC error codes, version numbers, and key phrases.
 */
export function sanitizeStartErrorDetail(raw: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  let out = raw
    // Redact macOS / Linux / Windows usernames inside file paths, with OR without trailing slash (D142).
    .replace(/\/Users\/[^/\s:'",;)}\]]+(?=\/|[\s:'",;)}\]]|$)/g, '/~')
    .replace(/\/home\/[^/\s:'",;)}\]]+(?=\/|[\s:'",;)}\]]|$)/g, '/~')
    .replace(/([A-Za-z]:\\)Users\\[^\\\s:'",;)}\]]+(?=\\|[\s:'",;)}\]]|$)/g, '$1~')
    .replace(/([A-Za-z]:\/)Users\/[^/\s:'",;)}\]]+(?=\/|[\s:'",;)}\]]|$)/g, '$1~')
    // Redact Authorization: Bearer / Basic headers and standalone Bearer / Basic tokens first so
    // the base64/JWT payload after `Basic ` is never left behind (D142).
    .replace(/\b(Authorization\s*[:=]\s*)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1$2 [REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    // Redact env vars (`LINGEE_TOKEN=...`, `OPENAI_API_KEY=...`), JSON (`"token":"..."`, `"api_key": "..."`),
    // and plain key=value / key: value pairs without touching guidance prose (`set LINGEE_TOKEN for ...`).
    .replace(
      /(["']?)((?:[A-Za-z0-9_]+_)?(?:token|api[_-]?key|access[_-]?token|secret|password|authorization|cookie))\1(\s*[:=]\s*)(?!(?:Bearer|Basic)\s+\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s"',;}{]+)/gi,
      (_match, quote: string, key: string, sep: string) => `${quote}${key}${quote}${sep}${quote === '"' ? '"[REDACTED]"' : '[REDACTED]'}`,
    )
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

/** Walk an error and its `.cause` chain (cycle-safe, depth ≤ 6) collecting non-empty messages. */
export function extractErrorMessages(error: unknown): readonly string[] {
  const out: string[] = []
  const seen = new Set<object>()
  let cur: unknown = error
  for (let depth = 0; depth < 6 && cur !== undefined && cur !== null; depth += 1) {
    if (typeof cur === 'string') {
      const trimmed = cur.trim()
      if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed)
      break
    }
    if (typeof cur !== 'object') break
    if (seen.has(cur)) break
    seen.add(cur)
    const msg: unknown = Reflect.get(cur, 'message')
    if (typeof msg === 'string') {
      const trimmed = msg.trim()
      if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed)
    }
    const data: unknown = Reflect.get(cur, 'data')
    if (typeof data === 'string') {
      const trimmed = data.trim()
      if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed)
    } else if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
      const dataMsg: unknown = Reflect.get(data, 'message')
      if (typeof dataMsg === 'string') {
        const trimmed = dataMsg.trim()
        if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed)
      }
    }
    cur = Reflect.get(cur, 'cause')
  }
  return out
}

/**
 * Build a deep sanitized error detail string that penetrates outer `Subagent failure (...)` wrappers
 * so the real inner CLI / JSON-RPC message appears first (D142).
 */
export function extractDeepErrorDetail(error: unknown): string {
  const messages = extractErrorMessages(error)
  if (messages.length === 0) return ''
  const inner = messages.filter(m => !OUTER_WRAPPER_PATTERN.test(m))
  const ordered = inner.length > 0
    ? [...inner, ...messages.filter(m => OUTER_WRAPPER_PATTERN.test(m))]
    : messages
  return sanitizeStartErrorDetail(ordered.join('\n'))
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
 * Typed error raised by `AcpSessionPool.startBotChat` / `sendClaimed` when best-effort active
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

/** Compact single-line summary extracted from a sanitized cloud/edge session error (D139 / D142). */
export function summarizeCloudError(detail: string): string {
  const lines = detail
    .split('\n')
    .map(l => l.trim())
    .filter(l => l !== '')
  const meaningful = lines.find(l => !OUTER_WRAPPER_PATTERN.test(l)) ?? lines[0] ?? ''
  const cleaned = meaningful
    .replace(/^acp-resume:\s*/i, '')
    .replace(/^new-session failed:\s*/i, '')
    .replace(/^session\/new failed:\s*/i, '')
    .trim()
  const chars = Array.from(cleaned)
  return chars.length <= 120 ? cleaned : `${chars.slice(0, 119).join('')}…`
}

/**
 * Pure structured classification + detail sanitization shared by `mapStartError` (panel RPC)
 * and `pool.ts` (`postToGroupRoom` / `postToGroupMember` / `approveGroupHandoff` / steer failure cards, D139 / D142).
 */
export function classifyStartErrorDetails(
  error: unknown,
  stage?: string,
  context?: { readonly serviceHome?: string },
): StartErrorDetails {
  // D146: Check CLI vs running background service version mismatch FIRST (before cloud diagnostic wrapper
  // and before `login-required`) so version mismatch errors never get misclassified as cloud-permission or auth failures.
  const serviceMismatch = parseServiceVersionMismatch(error)
    ?? (error instanceof StartBotDiagnosticError ? parseServiceVersionMismatch(error.originalDetail) : undefined)
  if (serviceMismatch !== undefined) {
    const penetrated = error instanceof StartBotDiagnosticError
      ? (extractDeepErrorDetail(error.cause) || error.originalDetail)
      : extractDeepErrorDetail(error)
    const detailOpt = penetrated === '' ? {} : { detail: penetrated }
    const serviceHome = context?.serviceHome?.trim() || extractServiceHome(error)
    return {
      reason: 'service-version-mismatch',
      ...(serviceMismatch.cliVersion === undefined ? {} : { cliVersion: serviceMismatch.cliVersion }),
      ...(serviceMismatch.serviceVersion === undefined ? {} : { serviceVersion: serviceMismatch.serviceVersion }),
      ...(serviceHome === undefined || serviceHome === '' ? {} : { serviceHome }),
      ...detailOpt,
    }
  }

  if (error instanceof StartBotDiagnosticError) {
    const penetrated = extractDeepErrorDetail(error.cause)
    const effectiveDetail = penetrated !== '' && (!error.originalDetail || OUTER_WRAPPER_PATTERN.test(error.originalDetail))
      ? penetrated
      : error.originalDetail
    if (error.reason === 'cloud-session-failed') {
      const cloudSummary = summarizeCloudError(effectiveDetail)
      return {
        reason: 'cloud-session-failed',
        variant: error.variant,
        backend: error.backend,
        detail: effectiveDetail,
        ...(cloudSummary === '' ? {} : { cloudSummary }),
      }
    }
    if (error.reason === 'cloud-timeout') {
      return {
        reason: 'cloud-timeout',
        variant: error.variant,
        backend: error.backend,
        detail: effectiveDetail,
      }
    }
    const combinedDetail = error.probeDetail !== undefined
      && error.probeDetail !== ''
      && !effectiveDetail.includes(error.probeDetail)
      ? `${error.probeDetail}\n${effectiveDetail}`
      : effectiveDetail
    return {
      reason: 'cloud-handshake-failed',
      variant: error.variant,
      backend: error.backend,
      ...(error.exitCode === undefined ? {} : { exitCode: error.exitCode }),
      detail: combinedDetail,
    }
  }

  const messages = extractErrorMessages(error)
  const rawText = messages[0] ?? ''
  const allText = messages.join('\n')
  const detail = extractDeepErrorDetail(error)
  const detailOpt = detail === '' ? {} : { detail }

  if (rawText.includes('unknown backend') || allText.includes('unknown backend')) {
    return { reason: 'unknown-backend', ...detailOpt }
  }
  // D142: Inspect the error OBJECT (not string!) so structured `jsonRpcCode === -32000` & nested `cause`
  // from real `AcpConnectionError` / `RequestError` classify as `login-required` at ANY stage.
  if (
    isAuthFailure(error)
    || allText.includes('Sign in')
    || allText.includes('login-required')
    || allText.includes('-32000')
    || AUTH_REQUIRED_MESSAGE_PATTERN.test(allText)
  ) {
    return { reason: 'login-required', ...detailOpt }
  }
  if (
    allText.includes('ENOENT')
    || (/\bnot found\b/i.test(rawText) && !/\b(?:session|model|bot|task|group)\b/i.test(rawText))
  ) {
    return { reason: 'backend-unavailable', ...detailOpt }
  }
  if (rawText.includes('in flight') || rawText.includes('already being provisioned')) {
    return { reason: 'chat-busy', ...detailOpt }
  }

  const verMatch = /需\s+.+?\s+≥\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/.exec(allText)
  if (verMatch !== null) {
    const curMatch = /当前\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/.exec(allText)
    return {
      reason: 'version-min-not-met',
      requiredVersion: verMatch[1]!,
      ...(curMatch !== null ? { currentVersion: curMatch[1]! } : {}),
      ...detailOpt,
    }
  }

  const exitCode = extractExitCode(allText)
  if (exitCode !== undefined) {
    return { reason: 'spawn-exit', exitCode, ...detailOpt }
  }

  if (stage === 'initialize' || /stage:\s*initialize|initialize.*failed|handshake/i.test(allText)) {
    return { reason: 'handshake-failed', ...detailOpt }
  }
  if (stage === 'new-session' || /stage:\s*new-session|stage:\s*session\/new|session\/new/i.test(allText)) {
    return { reason: 'session-open-failed', ...detailOpt }
  }
  if (/invalid|must be|workspace is fixed|unknown bot|not a directory|does not exist|outside the bound project/i.test(allText)) {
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
    cliVersion?: string
    serviceVersion?: string
    serviceHome?: string
    variant?: string
    backend?: string
    cloudSummary?: string
  } = { reason: obj['reason'] as StartErrorReason }
  if (typeof obj['detail'] === 'string' && obj['detail'] !== '') out.detail = obj['detail']
  if (typeof obj['exitCode'] === 'number' && Number.isSafeInteger(obj['exitCode'])) out.exitCode = obj['exitCode']
  if (typeof obj['requiredVersion'] === 'string' && obj['requiredVersion'] !== '') out.requiredVersion = obj['requiredVersion']
  if (typeof obj['currentVersion'] === 'string' && obj['currentVersion'] !== '') out.currentVersion = obj['currentVersion']
  if (typeof obj['cliVersion'] === 'string' && obj['cliVersion'] !== '') out.cliVersion = obj['cliVersion']
  if (typeof obj['serviceVersion'] === 'string' && obj['serviceVersion'] !== '') out.serviceVersion = obj['serviceVersion']
  if (typeof obj['serviceHome'] === 'string' && obj['serviceHome'] !== '') out.serviceHome = obj['serviceHome']
  if (typeof obj['variant'] === 'string' && obj['variant'] !== '') out.variant = obj['variant']
  if (typeof obj['backend'] === 'string' && obj['backend'] !== '') out.backend = obj['backend']
  if (typeof obj['cloudSummary'] === 'string' && obj['cloudSummary'] !== '') out.cloudSummary = obj['cloudSummary']
  return out
}
