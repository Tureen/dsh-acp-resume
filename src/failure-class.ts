/**
 * Host-side failure classification (D50): inspects structured backend error
 * objects (`codexErrorInfo`, `code`, `message`, `data`, `details`) and maps
 * only high-confidence signals to fixed labels (`'quota'` or
 * `'upstream-unavailable'`). Raw backend text is never surfaced to the panel
 * or model tools (D31); this module is pure and node-free so its types can
 * also be imported by client code.
 *
 * Recognition table:
 * - `quota`:
 *   - Codex (verified against real app-server): `codexErrorInfo === 'usageLimitExceeded'`.
 *   - Generic JSON-RPC / HTTP (inferred regex — 待真实样本校准, no agy / kiro
 *     quota-exhausted samples yet): `message` / `data` / `details` string values
 *     matching {@link QUOTA_MESSAGE_PATTERN}. Prefer missing unknown wordings over
 *     misclassifying ordinary errors.
 * - `upstream-unavailable`:
 *   - lingee-cli (verified against 2 real incidents, 2026-11-26 & 2026-11-30):
 *     JSON-RPC `code === -32603` AND `message` starting with `start turn:`.
 *   - Reserved structured `data` path (预留 — not emitted by current lingee-cli;
 *     aligned with future structured error `data`): plain object `data` with
 *     `httpStatus === 503` or `retryable === true`.
 *   - No generic `/503|service unavailable/` free-text regex is used.
 * - Anything outside this table returns `undefined` (plain `error`).
 *
 * @module dsh-acp-resume/failure-class
 */

/** Recognized non-generic failure class carried in turn logs and panel DTOs. */
export type FailureKind = 'quota' | 'upstream-unavailable'

/** ACP JSON-RPC authentication required error code (F01 / D31). */
export const AUTH_REQUIRED_JSONRPC_CODE = -32000

/** Codex app-server `codexErrorInfo` variant verified on real quota exhaustion. */
export const CODEX_QUOTA_ERROR_INFO = 'usageLimitExceeded'

/** JSON-RPC internal error code used by lingee-cli when `OpenTurn` fails upstream (D50). */
export const UPSTREAM_INTERNAL_ERROR_CODE = -32603

/** Verified lingee-cli `OpenTurn` failure prefix indicating the turn never started (D50). */
export const UPSTREAM_START_TURN_PREFIX = 'start turn:'

/** High-confidence authentication-required error wording across ACP CLIs (kiro-cli, agy, lingee-cli, generic; F01 / D141). */
export const AUTH_REQUIRED_MESSAGE_PATTERN = /not logged in|no login|kiro-cli login|lingee-cli login|authentication required|auth(?:entication)?\s*required|login[-_ ]required|please sign in|\bsign in\b|unauthenticated|\(-32000\)|code:\s*-32000/i

/**
 * Inferred quota message pattern for generic JSON-RPC / HTTP backends.
 * 待真实样本校准: no real agy / kiro quota-exhausted error samples yet; prefer
 * false negatives over false positives.
 */
export const QUOTA_MESSAGE_PATTERN = /usage limit|rate limit exceeded|quota exceeded|insufficient_quota|overage.*limit|exceeded your usage/i

/** Fixed model-facing guidance prepended to tool errors when authentication is required (never echoes raw text). */
export const AUTH_REQUIRED_TOOL_GUIDANCE = 'backend is not signed in; run the CLI login command in a terminal and try again'

/** Fixed model-facing guidance prepended to tool errors when quota is exhausted (never echoes raw text). */
export const QUOTA_TOOL_GUIDANCE = 'backend quota exhausted; wait for the reset or switch backend'

/** Fixed model-facing guidance prepended to tool errors when the backend's upstream failed before the turn started (never echoes raw text). */
export const UPSTREAM_TOOL_GUIDANCE = "the backend's upstream was unavailable before the turn started; nothing ran — safe to send again, or switch backend"

/** Structural error-like input inspected by {@link classifyFailure}. */
export interface FailureErrorLike {
  readonly code?: unknown
  readonly message?: unknown
  readonly data?: unknown
  readonly details?: unknown
  readonly codexErrorInfo?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function codexErrorTag(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  const record = asRecord(value)
  if (record === undefined) return undefined
  const keys = Object.keys(record)
  return keys.length === 1 ? keys[0] : undefined
}

/** Collect string values from a detail field (`data` / `details`) without matching object keys. */
function collectStrings(value: unknown, out: string[], seen: Set<object>, depth: number): void {
  if (typeof value === 'string') {
    if (value !== '') out.push(value)
    return
  }
  if (depth <= 0 || typeof value !== 'object' || value === null) return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, seen, depth - 1)
    return
  }
  for (const field of Object.values(value)) {
    collectStrings(field, out, seen, depth - 1)
  }
}

/**
 * Classify a backend error into a fixed {@link FailureKind}, or `undefined`
 * when it does not match a high-confidence rule. Pure; never throws.
 * @param error - error instance or structured object carrying `code` / `message` / `data` / `details` / `codexErrorInfo`.
 */
export function classifyFailure(error: unknown): FailureKind | undefined {
  if (typeof error !== 'object' || error === null || Array.isArray(error)) return undefined
  if (codexErrorTag(Reflect.get(error, 'codexErrorInfo')) === CODEX_QUOTA_ERROR_INFO) {
    return 'quota'
  }
  const texts: string[] = []
  const message: unknown = Reflect.get(error, 'message')
  if (typeof message === 'string' && message !== '') texts.push(message)
  const seen = new Set<object>([error])
  for (const key of ['data', 'details'] as const) {
    const value: unknown = Reflect.get(error, key)
    if (value !== undefined) collectStrings(value, texts, seen, 4)
  }
  if (texts.some(text => QUOTA_MESSAGE_PATTERN.test(text))) {
    return 'quota'
  }
  const code: unknown = Reflect.get(error, 'code')
  if (code === UPSTREAM_INTERNAL_ERROR_CODE && typeof message === 'string' && message.trimStart().startsWith(UPSTREAM_START_TURN_PREFIX)) {
    return 'upstream-unavailable'
  }
  // Reserved structured JSON-RPC error `data` path (预留: not emitted by current lingee-cli).
  const data = asRecord(Reflect.get(error, 'data'))
  if (data !== undefined && (data.httpStatus === 503 || data.retryable === true)) {
    return 'upstream-unavailable'
  }
  return undefined
}

/**
 * Detect high-confidence CLI authentication-required failures (F01: ACP `-32000`, `Not logged in`, `kiro-cli login`, etc.).
 * Kept separate from D50 {@link classifyFailure} so existing quota/upstream-unavailable turn classification contracts stay untouched.
 */
export function isAuthFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || Array.isArray(error)) return false
  const code: unknown = Reflect.get(error, 'code')
  const jsonRpcCode: unknown = Reflect.get(error, 'jsonRpcCode')
  if (code === AUTH_REQUIRED_JSONRPC_CODE || jsonRpcCode === AUTH_REQUIRED_JSONRPC_CODE) {
    const data = asRecord(Reflect.get(error, 'data'))
    if (data !== undefined && (data.httpStatus === 503 || data.retryable === true)) return false
    return true
  }
  const texts: string[] = []
  const message: unknown = Reflect.get(error, 'message')
  if (typeof message === 'string' && message !== '') texts.push(message)
  const seen = new Set<object>([error])
  for (const key of ['data', 'details'] as const) {
    const value: unknown = Reflect.get(error, key)
    if (value !== undefined) collectStrings(value, texts, seen, 4)
  }
  if (texts.some(text => AUTH_REQUIRED_MESSAGE_PATTERN.test(text))) {
    return true
  }
  const cause: unknown = Reflect.get(error, 'cause')
  if (cause !== undefined && cause !== error) {
    return isAuthFailure(cause)
  }
  return false
}
