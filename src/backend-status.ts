/** Transport-safe backend readiness DTOs shared by Host and Client. @module acp-resume/backend-status */
import type { EffortKind } from './settings-rules.js'

/** Advisory per-variant capability overrides declared in config (D119 / D121). */
export interface BackendVariantCapabilities {
  readonly image?: boolean
  readonly embeddedContext?: boolean
  readonly systemPrompt?: boolean
  readonly mcpHttp?: boolean
  /** Whether this variant accepts `mcpServers` (stdio shim) for group shared domain (tasks/boards/memory). */
  readonly mcp?: boolean
  /** Whether tools execute against the local workspace (`false` for cloud sandboxes such as lingee-cli `--runtime cloud`). */
  readonly localWorkspace?: boolean
}

/** One configured launch variant on a backend (D119; declared data, never branched by backend id). */
export interface BackendVariantSpec {
  readonly id: string
  readonly label: string
  readonly args?: readonly string[]
  readonly capabilities?: BackendVariantCapabilities
  readonly default?: boolean
  /** Optional minimum CLI semver required for full support of this variant (e.g. `'0.2.7'`). */
  readonly minVersion?: string
}

/**
 * Resolve the active variant for a Bot (D119):
 * - No `variants` configured -> `undefined` (behavior unchanged from 2.0.0).
 * - Explicit `variantId` matching a configured entry -> that entry.
 * - Unset `variantId` (including legacy Bots without `variant`) -> the variant marked `default: true`, else the first entry.
 */
export function resolveBackendVariant(
  variants: readonly BackendVariantSpec[] | undefined,
  variantId: string | undefined,
): BackendVariantSpec | undefined {
  if (variants === undefined || variants.length === 0) return undefined
  if (variantId !== undefined && variantId !== '') {
    const matched = variants.find(v => v.id === variantId)
    if (matched !== undefined) return matched
  }
  return variants.find(v => v.default === true) ?? variants[0]
}

/**
 * Conservative capability merge between a variant's declared capabilities and handshake-observed
 * `agentCapabilities` (D119):
 * - Either side reporting `false` wins (`false`).
 * - Declared `true` contradicted by handshake `false` trusts handshake (`false`) and calls `onWarn`.
 * - When neither side reports a capability, the field stays omitted (`undefined`) and never disables anything.
 * - `mcpHttp` is recorded only as metadata and NEVER disables group shared-domain MCP (which uses a stdio shim).
 */
export function effectiveCapabilities(
  declared: BackendVariantCapabilities | undefined,
  handshake: Pick<BackendVariantCapabilities, 'image' | 'embeddedContext' | 'systemPrompt' | 'mcpHttp'> | undefined,
  onWarn?: (message: string) => void,
  contextLabel?: string,
): BackendVariantCapabilities {
  const mergeBool = (
    name: 'image' | 'embeddedContext' | 'systemPrompt' | 'mcpHttp',
    decl: boolean | undefined,
    hs: boolean | undefined,
  ): boolean | undefined => {
    if (decl === true && hs === false) {
      const who = contextLabel ? `${contextLabel} ` : ''
      onWarn?.(`acp-resume: ${who}declared capabilities.${name}=true but agent handshake reported false; using handshake (false)`)
      return false
    }
    if (decl === false || hs === false) return false
    if (decl !== undefined) return decl
    return hs
  }
  const image = mergeBool('image', declared?.image, handshake?.image)
  const embeddedContext = mergeBool('embeddedContext', declared?.embeddedContext, handshake?.embeddedContext)
  const systemPrompt = mergeBool('systemPrompt', declared?.systemPrompt, handshake?.systemPrompt)
  const mcpHttp = mergeBool('mcpHttp', declared?.mcpHttp, handshake?.mcpHttp)
  const mcp = declared?.mcp
  const localWorkspace = declared?.localWorkspace
  return {
    ...(image === undefined ? {} : { image }),
    ...(embeddedContext === undefined ? {} : { embeddedContext }),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(mcpHttp === undefined ? {} : { mcpHttp }),
    ...(mcp === undefined ? {} : { mcp }),
    ...(localWorkspace === undefined ? {} : { localWorkspace }),
  }
}

export type BackendCompatibility = 'supported' | 'unverified-version' | 'unsupported' | 'unknown' | 'not-found' | 'custom'
export type BackendReadiness = 'ready' | 'needs-configuration' | 'needs-login' | 'unverified' | 'unavailable'
export type BackendStatusReason = 'missing-executable' | 'version-unreadable' | 'unsupported-version' | 'unsupported-mode'
  | 'not-configured' | 'model-required' | 'model-override-unavailable' | 'custom-unverified' | 'login-required'
  | 'service-version-mismatch' | 'handshake-failed' | 'probe-timeout' | 'backend-unready'

/** Values actually returned by a backend. Missing fields stay unknown. */
export interface ReportedSettings {
  readonly model?: string
  readonly modelName?: string
  readonly effort?: string
}

export type BackendReport = ReportedSettings & (
  | { readonly source: 'probe' }
  | { readonly source: 'session'; readonly chatId: string; readonly at: number }
)

export interface BackendStatus {
  /** Panel-only comparison and provenance; the D31 model tool retains its text contract. */
  readonly configuredModel?: string
  readonly configuredEffort?: string
  /** Static profile values (model / backends.<id>.model) for sidebar fallback display (D48). */
  readonly staticModel?: string
  readonly staticEffort?: string
  /** Effort value domain for the sidebar defaults editor (D48). */
  readonly effortKind?: EffortKind
  readonly sessionReporting?: true
  readonly report?: BackendReport
  readonly id: string
  readonly label: string
  readonly version?: string
  readonly range?: string
  readonly compatibility: BackendCompatibility
  readonly readiness: BackendReadiness
  readonly reason?: BackendStatusReason
  readonly configured: boolean
  /** A built-in backend synthesized from discovery, without user-authored settings. */
  readonly automatic?: true
  /** Effective launch variants (user-configured override or factory preset, D119 Phase 2.5). */
  readonly variants?: readonly BackendVariantSpec[]
  /** Unix ms when this backend was last definitively probed (live or restored from disk cache). */
  readonly checkedAt?: number
  /** True when serving a cached probe result (e.g. instant boot restore or startup probe timeout). */
  readonly stale?: true
  /** Safe, sanitized CLI login command (e.g. `lingee-cli login`) when `readiness === 'needs-login'` (D141). */
  readonly loginCommand?: string
  /** Optional sanitized environment hint for CLI login (e.g. `LINGEE_HOME=~/.lingee-biz`) (D141). Never carries secrets. */
  readonly loginEnvHint?: string
  /** CLI version reported when `reason === 'service-version-mismatch'` (D146). */
  readonly cliVersion?: string
  /** Running background service version reported when `reason === 'service-version-mismatch'` (D146). */
  readonly serviceVersion?: string
  /** Full configured `LINGEE_HOME` path when `reason === 'service-version-mismatch'` so the restart command is copyable (D146). */
  readonly serviceHome?: string
  /** True ONLY for backends whose preset supports one-click `service restart` (i.e. `lingee-cli`, D146). */
  readonly serviceRestartSupported?: true
}

export interface BackendStatusSnapshot {
  readonly backends: readonly BackendStatus[]
  readonly defaultBackend?: string
  readonly checking: boolean
  readonly dispatchEnabled: boolean
}

export interface BackendCheckOptions {
  readonly refreshCatalog?: boolean
  /** Probe only rows that are unverified, timed out, stale, or past the 10-minute cache TTL (throttled per-row to 10s). */
  readonly onlyStale?: boolean
  /** Optional explicit subset of backend ids to probe. */
  readonly targetIds?: readonly string[]
  /** Clock override for deterministic testing. */
  readonly now?: number
}

export interface BackendStatusService {
  snapshot(): BackendStatusSnapshot
  check(options?: BackendCheckOptions): Promise<BackendStatusSnapshot>
  /** Explicitly restart a Lingee backend's per-`LINGEE_HOME` background service and re-probe it (D146). */
  restartService?(backendId: string): Promise<BackendStatusSnapshot>
}

/**
 * Whether a backend row should be selectable in UI pickers (aligned with Host `select()` / `canStart`):
 * - Any `ready` backend is selectable.
 * - Any explicitly `configured` backend whose only caution is `unsupported-version` or `custom-unverified`
 *   remains selectable with an honest "unverified" badge.
 * - Genuine blockers (`missing-executable`, `version-unreadable`, `handshake-failed`, `needs-login`,
 *   `service-version-mismatch`, `needs-configuration`, uncached `probe-timeout`/`backend-unready`, or unconfigured
 *   auto-discovered out-of-range CLIs) stay disabled.
 */
export function isBackendSelectableInPicker(
  row: BackendStatus,
  options?: { readonly allowModelRequired?: boolean },
): boolean {
  if (row.readiness === 'ready') return true
  if (row.configured && (row.reason === 'unsupported-version' || row.reason === 'custom-unverified')) {
    return true
  }
  if (options?.allowModelRequired === true && row.reason === 'model-required') {
    return true
  }
  return false
}

/**
 * Whether a backend row can serve account/rate-limit usage reads (D148 + 2.1.7 Codex model-required):
 * `ready` backends, plus `needs-configuration / model-required` backends whose CLI handshake already
 * succeeded and only lack a default `model` (reading account rate limits does not require a model).
 */
export function isBackendEligibleForUsage(row: BackendStatus): boolean {
  return row.readiness === 'ready'
    || (row.readiness === 'needs-configuration' && row.reason === 'model-required')
}
