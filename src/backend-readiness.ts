/** Host-owned CLI compatibility and readiness, shared by dispatch admission, panel and model. @module acp-resume/backend-readiness */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { backendCompatibility, backendSupportRange, parseBackendVersion, parseCustomBackendVersion, type KnownBackendKind } from './backend-compatibility.js'
import { presetIdFor } from './backend-presets.js'
import { resolveEffectiveBackendDefault, type BackendDefault, type EffortKind } from './settings-rules.js'
import { sanitizeStartErrorDetail } from './start-error.js'

import type { BackendCheckOptions, BackendCompatibility, BackendReadiness, BackendReport, ReportedSettings, BackendStatus, BackendStatusReason, BackendStatusService, BackendStatusSnapshot, BackendVariantSpec } from './backend-status.js'
import type { SessionChoices } from './chat-options.js'
import type { AcpAgentCapabilities, AcpAgentInfo } from './connection.js'

export type { BackendCheckOptions, BackendStatus, BackendStatusReason, BackendStatusService, BackendStatusSnapshot } from './backend-status.js'

/** Cache freshness window (10 minutes): expiry triggers an on-demand reprobe next time a picker opens, never grays out a ready backend. */
export const BACKEND_CACHE_TTL_MS = 10 * 60_000
/** Minimum interval between on-demand stale probes for the same backend (10 seconds). */
export const BACKEND_PROBE_THROTTLE_MS = 10_000
/** Timeout for explicit user-triggered `lingee-cli service restart` (20 seconds, D146). */
export const SERVICE_RESTART_TIMEOUT_MS = 20_000
/** Post-restart re-probe retries when the restarted background service is still binding (D147). */
const POST_RESTART_PROBE_RETRIES = 2
/** Delay between post-restart re-probe retries (500 ms, D147). */
const POST_RESTART_RETRY_DELAY_MS = 500

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve()
  const merged = AbortSignal.any([signal, AbortSignal.timeout(ms)])
  return new Promise<void>(resolve => {
    if (merged.aborted) { resolve(); return }
    merged.addEventListener('abort', () => resolve(), { once: true })
  })
}

/**
 * Compute a stable SHA-256 fingerprint over a candidate's executable, launch arguments, and environment.
 * Changing `LINGEE_HOME` or launch flags changes the hash so stale cache from another environment is never reused.
 */
export function backendCandidateConfigHash(
  candidate: Pick<BackendCandidate, 'command' | 'args' | 'env'>,
): string {
  const sortedEnv = Object.entries(candidate.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const payload = JSON.stringify({
    command: candidate.command,
    args: candidate.args ?? [],
    env: sortedEnv,
  })
  return createHash('sha256').update(payload).digest('hex')
}

interface CachedBackendEntry {
  readonly configHash: string
  readonly checkedAt: number
  readonly readiness: BackendReadiness
  readonly reason?: BackendStatusReason
  readonly compatibility: BackendCompatibility
  readonly version?: string
  readonly range?: string
  readonly label?: string
  readonly report?: BackendReport
  readonly executable?: string
  readonly model?: string
  readonly cliVersion?: string
  readonly serviceVersion?: string
}

interface PersistedReadinessCache {
  readonly version: 1
  readonly entries: Record<string, CachedBackendEntry>
}

export interface BackendCandidate {
  readonly id: string
  readonly label: string
  /** User-authored `label` from the profile (D119); when set it is never replaced by a handshake title. */
  readonly configuredLabel?: string
  readonly command: string
  /** Configured launch arguments, used to preserve wrapper scripts when probing `--version` (D52). */
  readonly args?: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** Undefined is a custom executable; null is a known CLI with an unsupported launch mode. */
  readonly kind: KnownBackendKind | null | undefined
  readonly protocol?: 'acp' | 'codex'
  readonly configured: boolean
  readonly automatic?: true
  readonly configuredModel?: string
  readonly configuredEffort?: string
  readonly effortKind?: EffortKind
  readonly sessionReporting?: true
  readonly configurationIssue?: 'model-required' | 'unsupported-mode'
  /** Effective launch variants (configured or factory preset) projected onto `BackendStatus` (D119). */
  readonly variants?: readonly BackendVariantSpec[]
}

/** A new chat's backend, and the backend it replaced when the configured default's executable was not found. */
export interface DispatchRoute {
  readonly backend: string
  readonly fallbackFrom?: string
}

export type Verification = (
  | {
      readonly status: 'ready'
      readonly model?: string
      readonly agentInfo?: AcpAgentInfo
      readonly agentCapabilities?: AcpAgentCapabilities
      readonly choices?: SessionChoices
    }
  | {
      readonly status: 'service-version-mismatch'
      readonly cliVersion?: string
      readonly serviceVersion?: string
    }
  | {
      readonly status: 'login-required' | 'handshake-failed' | 'model-required' | 'model-override-unavailable'
      readonly choices?: SessionChoices
    }
) & { readonly reported?: ReportedSettings }

interface ProbeHost {
  resolveExecutable(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
  spawn(spec: SubprocessSpawnSpec): SubprocessHandle
}

export interface BackendReadinessOptions {
  readonly candidates: readonly BackendCandidate[]
  /** Pinned default; when omitted, fall back to Codex or agy only if configured Kiro is missing. */
  readonly preferred?: string
  /** Permit explicit attempts on detected, out-of-range CLI versions, never automatic fallback. */
  readonly allowUnverifiedBackends?: boolean
  readonly onWarn?: (message: string) => void
  readonly host: ProbeHost
  readonly verify: (backend: BackendCandidate, executable: string, signal: AbortSignal, options?: { readonly probeCatalog?: boolean }) => Promise<Verification>
  readonly timeoutMs?: number
  /** Live per-backend default overrides read dynamically for snapshot display (D48). */
  readonly backendDefaults?: () => Readonly<Record<string, BackendDefault>>
  /** Returns true if a backend already has persisted `configOptions` cached on disk (D123). */
  readonly hasCachedChoices?: (backendId: string) => boolean
  /** Callback when readiness verification observes `configOptions` for a configured backend (D123). */
  readonly onChoicesObserved?: (backendId: string, choices: SessionChoices) => void
  /** Optional absolute path for persisting backend probe results across restarts (cache-first boot). */
  readonly cachePath?: string
  /** Optional override for `restartService` timeout (defaults to 20s; tests only). */
  readonly serviceRestartTimeoutMs?: number
}

const reasons: Readonly<Record<BackendStatusReason, string>> = {
  'missing-executable': 'executable not found in the DSH runtime; install it or configure its absolute path',
  'version-unreadable': 'could not read the CLI version; check the executable and run backend detection again',
  'unsupported-version': 'CLI version is outside the verified range; configure it explicitly or allow unverified backends to opt in',
  'unsupported-mode': 'configured CLI launch mode or flags are not supported; check the backend configuration',
  'not-configured': 'CLI detected but not configured as a dispatch backend',
  'model-required': 'Codex did not advertise a usable default model; choose one in Codex or explicitly configure an available model',
  'model-override-unavailable': 'the explicitly configured Codex model is unavailable; update or remove the plugin model override and recheck',
  'custom-unverified': 'custom ACP executable has no published compatibility range; explicit configuration can still be used',
  'login-required': 'sign in to the CLI, then run backend detection again',
  'service-version-mismatch': 'background service version differs from CLI; run lingee-cli service restart, then run backend detection again',
  'probe-timeout': 'backend detection timed out; use Recheck backends to retry',
  'handshake-failed': 'the backend did not pass the connection check; check its configuration or CLI diagnostics and retry',
  'backend-unready': 'waiting for the automatic backend check',
}

export function describeBackendStatus(row: BackendStatus): string {
  const version = row.version === undefined ? '' : ` ${row.version}`
  const range = row.range === undefined ? '' : ` (supported range: ${row.range})`
  const action = row.reason === 'probe-timeout' && row.configured ? reasons['probe-timeout'] + '; this configured backend can still be used for dispatch'
    : row.reason === 'unsupported-version' && row.configured ? 'version is outside the verified range; the configured backend can still be tried'
    : row.reason === 'unsupported-version' && row.readiness === 'ready' ? 'available by explicit selection only, not by automatic priority'
      : row.reason === undefined ? undefined : reasons[row.reason]
  return `${row.id} — ${row.label}${version}: ${row.compatibility}, ${row.readiness}${range}`
    + (action === undefined ? '' : `; ${action}`)
}

export function describeBackendSnapshot(status: BackendStatusSnapshot): string {
  const header = status.checking ? 'Backend detection is running.' : status.dispatchEnabled
    ? (status.defaultBackend === undefined ? 'Select a ready backend explicitly.' : `Default for new chats: ${status.defaultBackend}.`)
    : status.backends.some(row => row.reason === 'probe-timeout') ? 'No backend verified ready yet. Use Recheck backends to retry.'
    : 'No dispatch backend is ready. Install, upgrade, or configure a supported CLI, then check its connection.'
  return [header, ...status.backends.map(describeBackendStatus)].join('\n')
}

/** Derive safe, sanitized CLI login instructions for a `needs-login` backend row (D141). */
function backendLoginHint(candidate: BackendCandidate): { readonly loginCommand?: string; readonly loginEnvHint?: string } {
  const base = candidate.command.replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '')
  const loginCommand = candidate.kind === 'lingee' || base === 'lingee-cli' ? 'lingee-cli login'
    : candidate.kind === 'kiro-v2' || candidate.kind === 'kiro-v3' || base === 'kiro-cli' ? 'kiro-cli login'
    : candidate.kind === 'codex' || base === 'codex' ? 'codex login'
    : candidate.kind === 'agy' || base === 'agy' ? 'agy login'
    : undefined
  const rawHome = candidate.env['LINGEE_HOME']?.trim()
  let loginEnvHint: string | undefined
  if ((candidate.kind === 'lingee' || base === 'lingee-cli') && rawHome !== undefined && rawHome !== '') {
    const collapsed = rawHome
      .replace(/^\/Users\/[^/\s:'"]+(?=\/|$)/, '~')
      .replace(/^\/home\/[^/\s:'"]+(?=\/|$)/, '~')
    const sanitized = sanitizeStartErrorDetail(collapsed)
    if (sanitized !== '') loginEnvHint = `LINGEE_HOME=${sanitized}`
  }
  return {
    ...(loginCommand === undefined ? {} : { loginCommand }),
    ...(loginEnvHint === undefined ? {} : { loginEnvHint }),
  }
}

/**
 * Derive per-environment restart metadata for a `service-version-mismatch` row (D146):
 * - `serviceHome`: full unredacted `env.LINGEE_HOME` path so the user can copy-run the exact command.
 * - `serviceRestartSupported`: true ONLY when the backend matches the `lingee-cli` preset.
 */
function backendServiceRestartHint(candidate: BackendCandidate): {
  readonly serviceHome?: string
  readonly serviceRestartSupported?: true
} {
  const rawHome = candidate.env['LINGEE_HOME']?.trim()
  const isLingee = presetIdFor(candidate.id, candidate.command, candidate.args) === 'lingee-cli'
  return {
    ...(rawHome !== undefined && rawHome !== '' ? { serviceHome: rawHome } : {}),
    ...(isLingee ? { serviceRestartSupported: true as const } : {}),
  }
}

function initialRow(candidate: BackendCandidate): BackendStatus {
  return { id: candidate.id, label: candidate.label, configured: candidate.configured,
    ...(candidate.configuredModel && { configuredModel: candidate.configuredModel, staticModel: candidate.configuredModel }),
    ...(candidate.configuredEffort && { configuredEffort: candidate.configuredEffort, staticEffort: candidate.configuredEffort }),
    ...(candidate.effortKind && { effortKind: candidate.effortKind }),
    ...(candidate.sessionReporting && { sessionReporting: true }),
    ...(candidate.automatic === true ? { automatic: true } : {}),
    ...(candidate.variants !== undefined && candidate.variants.length > 0 ? { variants: candidate.variants } : {}),
    ...(candidate.kind == null ? {} : { range: backendSupportRange(candidate.kind) }), compatibility: 'unknown', readiness: 'unverified', reason: 'backend-unready' }
}

function isExecutableMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = Reflect.get(error, 'code')
  return code === 'ENOENT' || code === 'SUBPROCESS_EXECUTABLE_NOT_FOUND'
}

export function resultWithin<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort)).catch(() => {})
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/** Only executable search paths may be inherited from plugin configuration by auto-discovery. */
export function backendPathEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => /^(?:path|pathext)$/i.test(key)))
}

const SCRIPT_INTERPRETERS = new Set([
  'node', 'bun', 'deno', 'tsx', 'ts-node', 'python', 'python3', 'ruby', 'bash', 'sh', 'zsh',
])
const INLINE_EXEC_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '-m'])
const VALUE_INTERPRETER_FLAGS = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '-C',
  '--env-file', '--env-file-if-exists', '--max-old-space-size', '--inspect', '--inspect-brk',
  '-I', '-W', '-X',
])
const SCRIPT_PATH_HINT = /[\\/]|(?:\.(?:[cm]?[jt]s|py|rb|sh))$/i

/**
 * Build the `--version` argv for a backend executable. For script interpreters
 * (such as `node /path/to/cli.js acp`), skip interpreter flags and probe
 * `[interpreter, script, '--version']` instead of `[interpreter, '--version']`
 * so the interpreter's own version (e.g. Node v24.18.0) is never misreported as
 * the CLI version; returns `undefined` when an interpreter has no script target (D52).
 */
export function versionProbeArgv(executable: string, args: readonly string[] = []): string[] | undefined {
  const base = executable.replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '')
  if (!SCRIPT_INTERPRETERS.has(base) && !/^python3\.\d+$/.test(base)) {
    return [executable, '--version']
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--') {
      const next = args[i + 1]
      return next !== undefined && SCRIPT_PATH_HINT.test(next) ? [executable, next, '--version'] : undefined
    }
    if (INLINE_EXEC_FLAGS.has(arg) || [...INLINE_EXEC_FLAGS].some(flag => flag.startsWith('--') && arg.startsWith(`${flag}=`))) {
      return undefined
    }
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && VALUE_INTERPRETER_FLAGS.has(arg)) i += 1
      continue
    }
    if ((base === 'bun' || base === 'deno') && arg === 'run') continue
    return SCRIPT_PATH_HINT.test(arg) ? [executable, arg, '--version'] : undefined
  }
  return undefined
}

/**
 * Build the `service restart` argv for a Lingee backend executable, supporting both direct binaries
 * (`[executable, 'service', 'restart']`) and script-interpreter wrappers (`[node, script, 'service', 'restart']`, D146).
 */
export function serviceRestartArgv(executable: string, args: readonly string[] = []): string[] | undefined {
  const probe = versionProbeArgv(executable, args)
  if (probe === undefined || probe.length < 2) return undefined
  return [...probe.slice(0, -1), 'service', 'restart']
}

/** Fixed argv, credential-scrubbed subprocess provider, no shell or raw output in diagnostics. */
async function versionFrom(host: ProbeHost, executable: string, candidate: BackendCandidate, signal: AbortSignal): Promise<string | undefined> {
  const argv = versionProbeArgv(executable, candidate.args)
  if (argv === undefined) return undefined
  const child = host.spawn({
    argv, cwd: homedir(), signal, graceMs: 250,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
    env: backendPathEnv(candidate.env),
  })
  const parse = candidate.kind === undefined ? parseCustomBackendVersion : parseBackendVersion
  try {
    const outcome = await resultWithin(child.done, signal)
    if (outcome.exitCode !== 0) return undefined
    const stdout = child.collected.stdout?.readFrom(0)
    const stderr = child.collected.stderr?.readFrom(0)
    return (stdout?.lossy === false ? parse(stdout.text) : undefined)
      ?? (stderr?.lossy === false ? parse(stderr.text) : undefined)
  } finally {
    child.terminate()
    await child.waitForExit(AbortSignal.timeout(750)).catch(() => {})
  }
}

/**
 * D31 fallback order when no `defaultBackend` is pinned and DSH cannot find the
 * configured Kiro: ready Codex first, then Antigravity. The start tool's
 * `backend` description is built from this list (D95), so the two cannot drift.
 */
export const MISSING_KIRO_FALLBACK_ORDER = [
  { kind: 'codex', label: 'Codex' },
  { kind: 'agy', label: 'Antigravity' },
] as const

/** In-memory + disk-cached readiness state. Zero timers or background polling: probes run strictly on demand. */
export class BackendReadinessService implements BackendStatusService {
  private readonly life = new AbortController()
  private rows: readonly BackendStatus[]
  private executables: Map<string, string> = new Map()
  private models: Map<string, string> = new Map()
  private readonly cache = new Map<string, CachedBackendEntry>()
  private readonly lastAttemptAt = new Map<string, number>()
  private active: Promise<BackendStatusSnapshot> | undefined
  private readonly restartInFlight = new Map<string, Promise<BackendStatusSnapshot>>()
  private checkedAt: number | undefined
  private readonly listeners = new Set<() => void>()

  constructor(private readonly options: BackendReadinessOptions) {
    this.loadCacheFromDisk()
    this.rows = options.candidates.map(candidate => this.seedInitialRow(candidate))
  }

  private loadCacheFromDisk(): void {
    const path = this.options.cachePath
    if (path === undefined || path === '') return
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersistedReadinessCache>
      if (parsed?.version !== 1 || parsed.entries === undefined || typeof parsed.entries !== 'object') return
      for (const [id, entry] of Object.entries(parsed.entries)) {
        if (entry === null || typeof entry !== 'object') continue
        if (typeof entry.configHash !== 'string' || typeof entry.checkedAt !== 'number' || !Number.isFinite(entry.checkedAt)) continue
        if (typeof entry.readiness !== 'string' || typeof entry.compatibility !== 'string') continue
        this.cache.set(id, entry)
      }
    } catch { /* missing or corrupt cache file is non-fatal */ }
  }

  private persistCacheToDisk(): void {
    const path = this.options.cachePath
    if (path === undefined || path === '') return
    try {
      mkdirSync(dirname(path), { recursive: true })
      const entries: Record<string, CachedBackendEntry> = {}
      for (const [id, entry] of this.cache) entries[id] = entry
      const tmp = `${path}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, JSON.stringify({ version: 1, entries } satisfies PersistedReadinessCache, null, 2), 'utf8')
      renameSync(tmp, path)
    } catch { /* best-effort cache persistence */ }
  }

  private matchingCache(candidate: BackendCandidate): CachedBackendEntry | undefined {
    const cached = this.cache.get(candidate.id)
    if (cached === undefined) return undefined
    if (cached.configHash !== backendCandidateConfigHash(candidate)) return undefined
    if (cached.reason === 'probe-timeout' || cached.reason === 'backend-unready') return undefined
    return cached
  }

  private materializeCachedRow(candidate: BackendCandidate, cached: CachedBackendEntry): BackendStatus {
    const { reason: _initialReason, ...base } = initialRow(candidate)
    if (cached.executable !== undefined) this.executables.set(candidate.id, cached.executable)
    if (cached.model !== undefined) this.models.set(candidate.id, cached.model)
    return {
      ...base,
      ...(candidate.configuredLabel === undefined && cached.label !== undefined ? { label: cached.label } : {}),
      ...(cached.version === undefined ? {} : { version: cached.version }),
      ...(cached.range === undefined ? {} : { range: cached.range }),
      ...(cached.report === undefined ? {} : { report: cached.report }),
      compatibility: cached.compatibility,
      readiness: cached.readiness,
      ...(cached.reason === undefined ? {} : { reason: cached.reason }),
      ...(cached.readiness === 'needs-login' ? backendLoginHint(candidate) : {}),
      ...(cached.reason === 'service-version-mismatch' ? backendServiceRestartHint(candidate) : {}),
      ...(cached.reason === 'service-version-mismatch' && cached.cliVersion !== undefined ? { cliVersion: cached.cliVersion } : {}),
      ...(cached.reason === 'service-version-mismatch' && cached.serviceVersion !== undefined ? { serviceVersion: cached.serviceVersion } : {}),
      checkedAt: cached.checkedAt,
      stale: true,
    }
  }

  private seedInitialRow(candidate: BackendCandidate): BackendStatus {
    const cached = this.matchingCache(candidate)
    return cached !== undefined ? this.materializeCachedRow(candidate, cached) : initialRow(candidate)
  }

  snapshot(): BackendStatusSnapshot {
    // Missing discovered CLIs still explain what is supported and how to prepare it.
    const backends = this.rows.map(row => this.admittedRow(row))
    const defaultBackend = this.options.preferred ?? this.automaticDefault()
    const dispatchEnabled = backends.some(row => row.readiness === 'ready' || this.canStart(row))
    return { backends, ...(defaultBackend === undefined ? {} : { defaultBackend }), checking: this.active !== undefined, dispatchEnabled }
  }

  /** Revoking the opt-in also gates cached successful out-of-range probes; overlay live backendDefaults (D48). */
  private admittedRow(row: BackendStatus): BackendStatus {
    const gated = row.automatic && row.compatibility === 'unverified-version' && row.readiness === 'ready' && !this.options.allowUnverifiedBackends
      ? { ...row, readiness: 'unverified' as const, reason: 'unsupported-version' as const }
      : row
    const live = this.options.backendDefaults?.()[gated.id]
    if (!live) return gated
    const { model, effort } = resolveEffectiveBackendDefault(live, gated.staticModel ?? gated.configuredModel, gated.staticEffort ?? gated.configuredEffort)
    return {
      ...gated,
      ...(model === undefined ? {} : { configuredModel: model }),
      ...(effort === undefined ? {} : { configuredEffort: effort }),
    }
  }

  private needsStaleProbe(candidate: BackendCandidate, now: number): boolean {
    const last = this.lastAttemptAt.get(candidate.id)
    if (last !== undefined && (now - last) < BACKEND_PROBE_THROTTLE_MS) return false
    const row = this.rows.find(r => r.id === candidate.id)
    if (row === undefined) return true
    if (row.reason === 'probe-timeout' || row.readiness === 'unverified' || row.stale === true) return true
    if (row.checkedAt === undefined) return true
    return (now - row.checkedAt) >= BACKEND_CACHE_TTL_MS
  }

  check(options?: BackendCheckOptions): Promise<BackendStatusSnapshot> {
    if (this.active !== undefined) return this.active
    const now = options?.now ?? Date.now()
    const refreshCatalog = options?.refreshCatalog === true
    const onlyStale = options?.onlyStale === true
    const targetFilter = options?.targetIds !== undefined ? new Set(options.targetIds) : undefined

    const selected = this.options.candidates.filter(candidate => {
      // Never race a generic check against an in-flight service restart for the same backend (D147).
      if (this.restartInFlight.has(candidate.id)) return false
      if (targetFilter !== undefined && !targetFilter.has(candidate.id)) return false
      return onlyStale ? this.needsStaleProbe(candidate, now) : true
    })
    if (selected.length === 0) return Promise.resolve(this.snapshot())

    for (const candidate of selected) this.lastAttemptAt.set(candidate.id, now)
    this.active = this.run(selected, refreshCatalog, now)
      .finally(() => {
        this.active = undefined
        this.checkedAt = Date.now()
        this.changed()
      })
      .then(() => this.snapshot())
    this.changed()
    return this.active
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  dispose(): void { this.life.abort(); this.restartInFlight.clear(); this.listeners.clear() }

  /**
   * Explicitly restart a Lingee backend's per-`LINGEE_HOME` background service (20s timeout),
   * then re-probe that backend to refresh readiness (D146).
   * Guarded strictly by `presetId === 'lingee-cli'` and single-flight per `backendId` (D147):
   * concurrent requests for the same backend share one child process and its resulting snapshot.
   * On failure or timeout, throws with a safe reason and leaves the backend's current readiness row untouched.
   */
  restartService(backendId: string, signal?: AbortSignal): Promise<BackendStatusSnapshot> {
    if (this.life.signal.aborted) return Promise.reject(new Error('acp-resume: backend detection is disposed'))
    const candidate = this.options.candidates.find(c => c.id === backendId)
    if (candidate === undefined) {
      return Promise.reject(new Error(`acp-resume: unknown backend: ${backendId}`))
    }
    if (presetIdFor(candidate.id, candidate.command, candidate.args) !== 'lingee-cli') {
      return Promise.reject(new Error(`acp-resume: backend ${backendId} does not support service restart`))
    }
    const existing = this.restartInFlight.get(backendId)
    if (existing !== undefined) return existing
    const run = this.runRestartService(candidate, signal).finally(() => {
      if (this.restartInFlight.get(backendId) === run) {
        this.restartInFlight.delete(backendId)
      }
    })
    this.restartInFlight.set(backendId, run)
    return run
  }

  private async runRestartService(candidate: BackendCandidate, signal?: AbortSignal): Promise<BackendStatusSnapshot> {
    const backendId = candidate.id
    const timeoutMs = this.options.serviceRestartTimeoutMs ?? SERVICE_RESTART_TIMEOUT_MS
    const deadline = AbortSignal.timeout(timeoutMs)
    const merged = signal === undefined
      ? AbortSignal.any([this.life.signal, deadline])
      : AbortSignal.any([this.life.signal, deadline, signal])
    const timedOut = (): boolean => deadline.aborted && merged.reason === deadline.reason

    let executable: string
    try {
      executable = await resultWithin(
        this.options.host.resolveExecutable(candidate.command, candidate.env, merged),
        merged,
      )
    } catch (error) {
      if (timedOut()) {
        throw new Error(`acp-resume: service restart timed out after ${Math.round(timeoutMs / 1000)}s`)
      }
      throw new Error(`acp-resume: service restart failed: executable not found for ${backendId}`, { cause: error })
    }

    const argv = serviceRestartArgv(executable, candidate.args)
    if (argv === undefined) {
      throw new Error(`acp-resume: cannot determine service restart command for ${backendId}`)
    }

    const child = this.options.host.spawn({
      argv,
      cwd: homedir(),
      signal: merged,
      graceMs: 1_000,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
      env: { ...candidate.env },
    })
    try {
      const outcome = await resultWithin(child.done, merged)
      if (outcome.exitCode !== 0) {
        const stderr = child.collected?.stderr?.readFrom(0)?.text?.trim() ?? ''
        const stdout = child.collected?.stdout?.readFrom(0)?.text?.trim() ?? ''
        const detail = sanitizeStartErrorDetail(stderr || stdout)
        const suffix = detail === '' ? '' : `: ${detail}`
        throw new Error(`acp-resume: service restart failed (exit code ${outcome.exitCode ?? 1})${suffix}`)
      }
    } catch (error) {
      if (timedOut()) {
        throw new Error(`acp-resume: service restart timed out after ${Math.round(timeoutMs / 1000)}s`)
      }
      throw error
    } finally {
      child.terminate()
      await child.waitForExit(AbortSignal.timeout(750)).catch(() => {})
    }

    // Drain any in-flight generic check, then synchronously claim `this.active` (zero await gap)
    // so concurrent `check()` calls join our authoritative post-restart probe instead of racing (D147).
    while (this.active !== undefined) {
      await this.active.catch(() => {})
    }
    if (this.life.signal.aborted) {
      return this.snapshot()
    }
    const reprobe = this.probeAfterRestart(candidate)
      .finally(() => {
        if (this.active === reprobe) {
          this.active = undefined
        }
        this.checkedAt = Date.now()
        this.changed()
      })
      .then(() => this.snapshot())
    this.active = reprobe
    this.changed()
    return await reprobe
  }

  /**
   * Dedicated post-restart probe for a single backend (D147):
   * - Calls `probe()` directly (bypassing generic `check()` and raw-timeout cache masking).
   * - Retries up to 2 times (500 ms interval) when the restarted daemon transiently times out.
   * - Atomically updates ONLY `candidate.id`'s row; if all attempts still time out, preserves
   *   an existing `service-version-mismatch` row instead of downgrading it to `probe-timeout`.
   */
  private async probeAfterRestart(candidate: BackendCandidate): Promise<void> {
    const budget = this.options.timeoutMs
    const executables = new Map<string, string>(this.executables)
    const models = new Map<string, string>(this.models)
    let result: BackendStatus | undefined
    for (let attempt = 0; attempt <= POST_RESTART_PROBE_RETRIES; attempt += 1) {
      if (this.life.signal.aborted) return
      const now = Date.now()
      this.lastAttemptAt.set(candidate.id, now)
      result = await this.probe(candidate, executables, models, budget, true, now, false)
      if (result.reason !== 'probe-timeout') break
      if (attempt < POST_RESTART_PROBE_RETRIES) {
        await sleepAbortable(POST_RESTART_RETRY_DELAY_MS, this.life.signal)
      }
    }
    if (this.life.signal.aborted || result === undefined) return
    const priorRow = this.rows.find(r => r.id === candidate.id)
    if (result.reason === 'probe-timeout' && priorRow?.reason === 'service-version-mismatch') {
      return
    }
    this.rows = this.options.candidates.map(item =>
      item.id === candidate.id
        ? result!
        : (this.rows.find(r => r.id === item.id) ?? this.seedInitialRow(item)),
    )
    const exe = executables.get(candidate.id)
    if (exe !== undefined) this.executables.set(candidate.id, exe)
    const mdl = models.get(candidate.id)
    if (mdl !== undefined) this.models.set(candidate.id, mdl)
    if (result.stale !== true && result.reason !== 'probe-timeout' && result.reason !== 'backend-unready' && result.checkedAt !== undefined) {
      this.cache.set(candidate.id, {
        configHash: backendCandidateConfigHash(candidate),
        checkedAt: result.checkedAt,
        readiness: result.readiness,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
        compatibility: result.compatibility,
        ...(result.version === undefined ? {} : { version: result.version }),
        ...(result.range === undefined ? {} : { range: result.range }),
        ...(candidate.configuredLabel === undefined ? { label: result.label } : {}),
        ...(result.report === undefined ? {} : { report: result.report }),
        ...(exe === undefined ? {} : { executable: exe }),
        ...(mdl === undefined ? {} : { model: mdl }),
        ...(result.cliVersion === undefined ? {} : { cliVersion: result.cliVersion }),
        ...(result.serviceVersion === undefined ? {} : { serviceVersion: result.serviceVersion }),
      })
      this.persistCacheToDisk()
    }
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  /**
   * The backend a new chat that names none goes to right now (D95): the pinned
   * `defaultBackend`, else the automatic default (`default`, or the D31 fallback
   * when the last check found the configured Kiro missing). Read-only; starts nothing.
   */
  newChatDefault(): string | undefined {
    return this.options.preferred ?? this.automaticDefault()
  }

  private automaticDefault(): string | undefined {
    const primary = this.rows.find(row => row.id === 'default')
    if (primary?.reason !== 'missing-executable') return primary?.id
    return this.missingKiroFallback() ?? primary.id
  }

  private missingKiroFallback(): string | undefined {
    for (const { kind } of MISSING_KIRO_FALLBACK_ORDER) {
      const candidates = this.options.candidates.filter(candidate => candidate.kind === kind)
      const isVerified = ({ id }: BackendCandidate): boolean => this.rows.some(row => row.id === id && row.readiness === 'ready' && row.compatibility === 'supported')
      const selected = candidates.find(candidate => candidate.configured && isVerified(candidate)) ?? candidates.find(isVerified)
      if (selected !== undefined) return selected.id
    }
    return undefined
  }

  private async selectUnspecified(signal?: AbortSignal): Promise<string> {
    return (await this.routeUnspecified(signal)).backend
  }

  /**
   * Route a new chat that named no backend. `fallbackFrom` is set exactly
   * when the configured default's executable was not found and another
   * backend was substituted; every other outcome keeps the default.
   */
  private async routeUnspecified(signal?: AbortSignal): Promise<DispatchRoute> {
    const resolved = await this.resolveUnspecified(signal)
    return resolved.substituted ? { backend: resolved.backend, fallbackFrom: 'default' } : { backend: resolved.backend }
  }

  private async resolveUnspecified(signal?: AbortSignal): Promise<{ backend: string; substituted: boolean }> {
    const keep = (backend: string): { backend: string; substituted: boolean } => ({ backend, substituted: false })
    const primary = this.options.candidates.find(candidate => candidate.id === 'default' && candidate.configured)
    if (primary === undefined) throw new Error('acp-resume: configured default backend is missing')
    const lifetime = signal === undefined ? this.life.signal : AbortSignal.any([this.life.signal, signal])
    const resolution = AbortSignal.any([lifetime, AbortSignal.timeout(3_000)])
    try {
      await resultWithin(this.options.host.resolveExecutable(primary.command, primary.env, resolution), resolution)
      return keep(primary.id)
    } catch (error) {
      signal?.throwIfAborted()
      this.life.signal.throwIfAborted()
      // Only a not-found result counts as absence; timeouts and other resolver errors keep the default.
      // Note that the host (dsh-subprocess-local resolveExecutable) reports a file without execute
      // permission, a directory of that name, and an unreadable PATH directory all as
      // SUBPROCESS_EXECUTABLE_NOT_FOUND, so those cases DO fall back: the error class is flattened
      // before it reaches us. An unexecutable kiro-cli could not start anyway.
      if (!isExecutableMissing(error)) return keep(primary.id)
    }
    const fallback = this.missingKiroFallback()
    if (fallback !== undefined) return { backend: fallback, substituted: true }
    if (this.shouldCheck()) {
      await resultWithin(this.check(), lifetime)
      const after = this.automaticDefault() ?? primary.id
      return { backend: after, substituted: after !== primary.id }
    }
    // Without a substitute, let start report the normal actionable executable error.
    return keep(primary.id)
  }

  private shouldCheck(): boolean {
    return this.active !== undefined || this.checkedAt === undefined || Date.now() - this.checkedAt >= 1_000
  }

  private canStart(row: BackendStatus): boolean {
    return row.configured && row.readiness !== 'ready' && row.compatibility !== 'not-found'
      && row.reason !== 'backend-unready' && row.reason !== 'model-required'
      && row.reason !== 'service-version-mismatch'
  }

  /**
   * Select for a new chat and say whether the configured default was
   * replaced because its executable was not found (D31, 2026-11-25). An
   * explicit `backend` or a pinned `defaultBackend` is never a fallback.
   */
  route(requested?: string, signal?: AbortSignal, options?: { readonly explicitModel?: string }): DispatchRoute | Promise<DispatchRoute> {
    const explicit = requested ?? this.options.preferred
    if (explicit === undefined) {
      signal?.throwIfAborted()
      if (this.life.signal.aborted) throw new Error('acp-resume: backend detection is disposed')
      return this.routeUnspecified(signal)
    }
    const selected = this.select(requested, signal, options)
    return typeof selected === 'string' ? { backend: selected } : selected.then(backend => ({ backend }))
  }

  /** Select for a new chat only. Explicit configurations may try the real connection without waiting on diagnostics. */
  select(requested?: string, signal?: AbortSignal, options?: { readonly explicitModel?: string }): string | Promise<string> {
    signal?.throwIfAborted()
    if (this.life.signal.aborted) throw new Error('acp-resume: backend detection is disposed')
    const explicit = requested ?? this.options.preferred
    if (explicit === undefined) return this.selectUnspecified(signal)
    const candidate = this.options.candidates.find(row => row.id === explicit)
    if (candidate === undefined) throw new Error(`acp-resume: selected backend is not available: ${explicit}`)
    if (candidate.configured) return candidate.id
    const hasExplicitModel = options?.explicitModel !== undefined && options.explicitModel.trim() !== ''
    const pick = (): string => {
      const row = this.admittedRow(this.rows.find(item => item.id === explicit)!)
      if (row.readiness === 'ready' || (hasExplicitModel && row.reason === 'model-required')) return row.id
      throw new Error(`acp-resume: cannot dispatch: ${describeBackendStatus(row)}`)
    }
    const ready = this.rows.some(row => row.id === explicit && (row.readiness === 'ready' || (hasExplicitModel && row.reason === 'model-required')))
    // Retries are bounded and single-flight; the explicit choice is never silently replaced.
    if (!ready && this.shouldCheck()) {
      const check = this.check()
      return (signal === undefined ? check : resultWithin(check, signal)).then(pick)
    }
    return pick()
  }

  /** Use a checked executable when available; a configured start may go through normal resolution. */
  executable(backend: string): string | undefined { return this.executables.get(backend) }

  /** Model selected by the Codex daemon, never exposed through the status DTO. */
  model(backend: string): string | undefined { return this.models.get(backend) }

  /** CLI version observed by startup detection, when available (D51). */
  version(backend: string): string | undefined { return this.rows.find(row => row.id === backend)?.version }

  failure(backend: string, reason: 'login-required'): void {
    if (this.life.signal.aborted) return
    const candidate = this.options.candidates.find(c => c.id === backend)
    const hint = candidate === undefined ? {} : backendLoginHint(candidate)
    this.rows = this.rows.map(row => row.id === backend
      ? { ...row, readiness: 'needs-login', reason, ...hint } : row)
    this.changed()
  }

  private async run(candidates: readonly BackendCandidate[], refreshCatalog: boolean, now: number): Promise<void> {
    if (this.life.signal.aborted) return
    // Fixed-size batches avoid an unbounded process burst from named configuration.
    const budget = this.options.timeoutMs
    const probedById = new Map<string, BackendStatus>()
    const executables = new Map<string, string>(this.executables)
    const models = new Map<string, string>(this.models)
    for (let i = 0; i < candidates.length && !this.life.signal.aborted; i += 4) {
      const batch = candidates.slice(i, i + 4)
      const results = await Promise.all(batch.map(item => this.probe(item, executables, models, budget, refreshCatalog, now)))
      for (const result of results) probedById.set(result.id, result)
    }
    if (!this.life.signal.aborted) {
      let cacheDirty = false
      this.rows = this.options.candidates.map(candidate => {
        const existing = this.rows.find(r => r.id === candidate.id)
        if (this.restartInFlight.has(candidate.id)) {
          return existing ?? this.seedInitialRow(candidate)
        }
        const updated = probedById.get(candidate.id)
        if (updated === undefined) {
          return existing ?? this.seedInitialRow(candidate)
        }
        if (updated.reason === 'probe-timeout' && existing?.reason === 'service-version-mismatch') {
          return existing
        }
        // Cache definitive (non-timeout, non-stale) probe outcomes to disk keyed by config hash.
        if (updated.stale !== true && updated.reason !== 'probe-timeout' && updated.reason !== 'backend-unready' && updated.checkedAt !== undefined) {
          const exe = executables.get(candidate.id)
          const mdl = models.get(candidate.id)
          this.cache.set(candidate.id, {
            configHash: backendCandidateConfigHash(candidate),
            checkedAt: updated.checkedAt,
            readiness: updated.readiness,
            ...(updated.reason === undefined ? {} : { reason: updated.reason }),
            compatibility: updated.compatibility,
            ...(updated.version === undefined ? {} : { version: updated.version }),
            ...(updated.range === undefined ? {} : { range: updated.range }),
            ...(candidate.configuredLabel === undefined ? { label: updated.label } : {}),
            ...(updated.report === undefined ? {} : { report: updated.report }),
            ...(exe === undefined ? {} : { executable: exe }),
            ...(mdl === undefined ? {} : { model: mdl }),
            ...(updated.cliVersion === undefined ? {} : { cliVersion: updated.cliVersion }),
            ...(updated.serviceVersion === undefined ? {} : { serviceVersion: updated.serviceVersion }),
          })
          cacheDirty = true
        }
        return updated
      })
      this.executables = executables
      this.models = models
      if (cacheDirty) this.persistCacheToDisk()
    }
  }

  private timeoutFallback(candidate: BackendCandidate, base: BackendStatus, now: number, allowCacheFallback = true): BackendStatus {
    if (allowCacheFallback) {
      const cached = this.matchingCache(candidate)
      if (cached !== undefined) {
        return this.materializeCachedRow(candidate, cached)
      }
      const prior = this.rows.find(r => r.id === candidate.id)
      if (prior?.reason === 'service-version-mismatch') {
        return prior
      }
    }
    return { ...base, readiness: 'unverified', reason: 'probe-timeout', checkedAt: now }
  }

  private async probe(candidate: BackendCandidate, executables: Map<string, string>, models: Map<string, string>, budget: number | undefined, refreshCatalog: boolean, now: number, allowCacheFallback = true): Promise<BackendStatus> {
    const row = initialRow(candidate)
    // Codex makes several RPCs: 15 s is about 3× the observed 4.9 s. ACP's shorter handshake stays 5 s
    // (cache-first + on-demand refresh handles busy-startup timeouts without holding up boot).
    const deadline = AbortSignal.timeout(budget ?? (candidate.protocol === 'codex' || candidate.kind === 'codex' ? 15_000 : 5_000))
    const signal = AbortSignal.any([this.life.signal, deadline])
    const timedOut = () => deadline.aborted && signal.reason === deadline.reason
    let executable: string
    try {
      executable = await resultWithin(this.options.host.resolveExecutable(candidate.command, candidate.env, signal), signal)
    } catch (error) {
      if (timedOut()) return this.timeoutFallback(candidate, row, now, allowCacheFallback)
      const missing = isExecutableMissing(error)
      return { ...row, compatibility: missing ? 'not-found' : 'unknown', readiness: 'unavailable', reason: missing ? 'missing-executable' : 'version-unreadable', checkedAt: now }
    }
    if (candidate.kind === undefined) {
      if (candidate.configurationIssue === 'model-required') return { ...row, compatibility: 'custom', readiness: 'needs-configuration', reason: 'model-required', checkedAt: now }
      let version: string | undefined
      try {
        const versionSignal = AbortSignal.any([signal, AbortSignal.timeout(1_500)])
        version = await versionFrom(this.options.host, executable, candidate, versionSignal)
      } catch { /* custom backend version probing is best-effort */ }
      // Strip the progress placeholder the row starts with (same as the built-in branch below), so a ready
      // custom backend never carries a stale `reason`.
      const { reason: _progress, ...identity } = row
      const custom = { ...identity, ...(version === undefined ? {} : { version }), compatibility: 'custom' } as const
      if (!candidate.configured) return { ...custom, readiness: 'unverified', reason: 'custom-unverified', checkedAt: now }
      const priorRow = this.rows.find(r => r.id === candidate.id)
      const priorNeedsProbe = priorRow?.readiness === 'needs-login' || priorRow?.reason === 'service-version-mismatch'
      const probeCatalog = refreshCatalog || priorNeedsProbe || !(this.options.hasCachedChoices?.(candidate.id) ?? false)
      let result: Verification
      try { result = await this.options.verify(candidate, executable, signal, { probeCatalog }) } catch { result = { status: 'handshake-failed' } }
      if (timedOut()) return this.timeoutFallback(candidate, custom, now, allowCacheFallback)
      const titled = result.status === 'ready' && candidate.configuredLabel === undefined && result.agentInfo?.title !== undefined
        ? { ...custom, label: result.agentInfo.title }
        : custom
      const observed = result.reported ? { ...titled, report: { ...result.reported, source: 'probe' as const } } : titled
      if (result.status === 'ready') {
        executables.set(row.id, executable)
        if (result.model !== undefined) models.set(row.id, result.model)
        if (result.choices !== undefined) this.options.onChoicesObserved?.(row.id, result.choices)
        return { ...observed, readiness: 'ready', checkedAt: now }
      }
      return {
        ...observed,
        readiness: result.status === 'login-required' ? 'needs-login' : (result.status === 'model-required' || result.status === 'model-override-unavailable') ? 'needs-configuration' : 'unavailable',
        reason: result.status,
        ...(result.status === 'login-required' ? backendLoginHint(candidate) : {}),
        ...(result.status === 'service-version-mismatch' ? backendServiceRestartHint(candidate) : {}),
        ...(result.status === 'service-version-mismatch' && result.cliVersion !== undefined ? { cliVersion: result.cliVersion } : {}),
        ...(result.status === 'service-version-mismatch' && result.serviceVersion !== undefined ? { serviceVersion: result.serviceVersion } : {}),
        checkedAt: now,
      }
    }
    if (candidate.kind === null) return { ...row, compatibility: 'unsupported', readiness: 'unavailable', reason: 'unsupported-mode', checkedAt: now }
    let version: string | undefined
    try { version = await versionFrom(this.options.host, executable, candidate, signal) } catch { /* do not expose raw errors */ }
    if (timedOut()) return this.timeoutFallback(candidate, row, now, allowCacheFallback)
    if (version === undefined) return { ...row, readiness: 'unavailable', reason: 'version-unreadable', checkedAt: now }
    const { supported, range } = backendCompatibility(candidate.kind, version)
    const { reason: _progress, ...identity } = row
    const compatibility = supported ? 'supported' : 'unverified-version'
    const known = { ...identity, version, range, compatibility } as const
    if (!supported) {
      if (candidate.configured) this.options.onWarn?.(`acp-resume: configured backend ${row.id} version ${version} is outside verified range ${range}; explicit dispatch remains enabled`)
      if (candidate.configured || candidate.automatic !== true || !this.options.allowUnverifiedBackends) {
        return { ...known, readiness: 'unverified', reason: 'unsupported-version', checkedAt: now }
      }
    }
    if (candidate.configurationIssue === 'unsupported-mode') return { ...known, readiness: 'needs-configuration', reason: 'unsupported-mode', checkedAt: now }
    if (candidate.configurationIssue === 'model-required') return { ...known, readiness: 'needs-configuration', reason: 'model-required', checkedAt: now }
    if (!candidate.configured && candidate.automatic !== true) return { ...known, readiness: 'needs-configuration', reason: 'not-configured', checkedAt: now }
    const priorRow = this.rows.find(r => r.id === candidate.id)
    const priorNeedsProbe = priorRow?.readiness === 'needs-login' || priorRow?.reason === 'service-version-mismatch'
    const probeCatalog = (candidate.configured || candidate.protocol === 'codex')
      && (refreshCatalog || priorNeedsProbe || !(this.options.hasCachedChoices?.(candidate.id) ?? false))
    let result: Verification
    try { result = await this.options.verify(candidate, executable, signal, { probeCatalog }) } catch { result = { status: 'handshake-failed' } }
    if (timedOut()) return this.timeoutFallback(candidate, known, now, allowCacheFallback)
    const observed = result.reported ? { ...known, report: { ...result.reported, source: 'probe' as const } } : known
    if (result.status === 'ready') {
      executables.set(row.id, executable)
      if (result.model !== undefined) models.set(row.id, result.model)
      if (result.choices !== undefined) this.options.onChoicesObserved?.(row.id, result.choices)
      return { ...observed, readiness: 'ready', ...(supported ? {} : { reason: 'unsupported-version' as const }), checkedAt: now }
    }
    if (result.status === 'model-required') {
      executables.set(row.id, executable)
      if (result.choices !== undefined) this.options.onChoicesObserved?.(row.id, result.choices)
    }
    return {
      ...observed,
      readiness: result.status === 'login-required' ? 'needs-login' : (result.status === 'model-required' || result.status === 'model-override-unavailable') ? 'needs-configuration' : 'unavailable',
      reason: result.status,
      ...(result.status === 'login-required' ? backendLoginHint(candidate) : {}),
      ...(result.status === 'service-version-mismatch' ? backendServiceRestartHint(candidate) : {}),
      ...(result.status === 'service-version-mismatch' && result.cliVersion !== undefined ? { cliVersion: result.cliVersion } : {}),
      ...(result.status === 'service-version-mismatch' && result.serviceVersion !== undefined ? { serviceVersion: result.serviceVersion } : {}),
      checkedAt: now,
    }
  }
}
