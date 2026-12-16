/**
 * Evidence-bounded stable CLI releases for built-in backend discovery. This
 * module does not classify commands or wrappers, probe the protocol, or decide
 * whether a particular login, model, or command line works. See
 * `docs/backend-compatibility.md` for the bounds and known limitations.
 * @module dsh-acp-resume/backend-compatibility
 */

/**
 * Backend families whose upstream stable releases have a supported range.
 */
export type KnownBackendKind = 'kiro-v2' | 'kiro-v3' | 'codex' | 'agy' | 'lingee'

/**
 * Half-open version interval. `maxExclusive` is `undefined` for an open-ended
 * range: the CLI is admitted from `minInclusive` onward with no upper bound.
 * The bound is evidence about the *lower* end only — "verified from this
 * release" — never a claim that the next release breaks. A user who upgrades a
 * CLI must not be flagged unverified just because nobody re-ran the probe yet.
 */
type VersionInterval = readonly [minInclusive: string, maxExclusive?: string]

// V2 is a different engine line: it ends where 2.38 begins, and only the 2.36–2.38 window ever shipped it.
const KIRO_V2_2_X: VersionInterval = ['2.36.0', '2.38.0']
// Every other line is open-ended. Lower bounds are the releases actually verified:
// kiro-cli 3.6.0 (D34, 2026-11-25; 3.7.0 re-probed 2026-12-01 — handshake, configOptions, `_session/steer` unchanged),
// codex 0.154.0 (D25), agy 1.5.15 (1.9.4: fixes early session/prompt settlement on normal background tasks and session/load replay leaking into the next turn),
// lingee-cli 0.2.6 (D121, 2026-12-15: local 7/7 + edge 6/7 real-machine admission passed; edge rejects mcpServers & image honestly).
const RELEASES = {
  'kiro-v2': [KIRO_V2_2_X, ['3.0.0']],
  'kiro-v3': [KIRO_V2_2_X, ['3.0.0']],
  codex: [['0.154.0']],
  agy: [['1.5.15']],
  lingee: [['0.2.6']],
} as const satisfies Readonly<Record<KnownBackendKind, readonly VersionInterval[]>>

export const KNOWN_BACKEND_KINDS: readonly KnownBackendKind[] = Object.freeze(Object.keys(RELEASES) as KnownBackendKind[])

/** Keep the publisher's documented and the runtime's accepted bounds identical. */
export function backendSupportRange(kind: KnownBackendKind): string {
  return (RELEASES[kind] as readonly VersionInterval[]).map(([min, max]) => (max === undefined ? `>=${min}` : `>=${min} <${max}`)).join(' || ')
}

const NUMERIC = '(?:0|[1-9][0-9]*)'
const CORE = `${NUMERIC}\\.${NUMERIC}\\.${NUMERIC}`
const PRERELEASE_PART = `(?:${NUMERIC}|[0-9]*[a-z-][0-9a-z-]*)`
const BUILD_PART = '[0-9a-z-]+'
const PRERELEASE_GROUP = `${PRERELEASE_PART}(?:\\.${PRERELEASE_PART})*`
const BUILD_GROUP = `${BUILD_PART}(?:\\.${BUILD_PART})*`
const SEMVER = `${CORE}(?:-${PRERELEASE_GROUP})?(?:\\+${BUILD_GROUP})?`
const RELEASE_SEMVER = new RegExp(`^(?:v)?(${CORE})(?:-(${PRERELEASE_GROUP}))?(?:\\+(?:${BUILD_GROUP}))?$`, 'i')
const CORE_PREFIX = new RegExp(`^(?:v)?(${CORE})(?:[-+]|$)`, 'i')
/** Minimum agy CLI version that supports mid-turn steering via concurrent `session/prompt` (D51). */
export const AGY_STEER_MIN_VERSION = '1.5.0'
const VERSION_LINE = new RegExp(
  `^(?:(?:kiro-cli|codex(?:-cli)?|agy|antigravity(?: cli| acp server)?|lingee(?:-cli)?)[ \\t]+(?:version[ \\t]+)?)?v?(${SEMVER})$`,
  'i',
)
const CUSTOM_VERSION_LINE = new RegExp(
  `^(?:[a-z0-9][a-z0-9._-]*[ \\t]+(?:version[ \\t]+)?)?v?(${SEMVER})$`,
  'i',
)

function parseVersionWith(output: string, pattern: RegExp): string | undefined {
  let version: string | undefined
  for (const line of output.split(/\r?\n/)) {
    const match = pattern.exec(line.trim())?.[1]
    if (match === undefined) continue
    if (version !== undefined && version !== match) return undefined
    version = match
  }
  return version
}

/** Parse a complete CLI version line, not a version embedded in a diagnostic. */
export function parseBackendVersion(output: string): string | undefined {
  return parseVersionWith(output, VERSION_LINE)
}

/** Parse a custom CLI's single-token version line (e.g. `lingee-cli 0.1.7` or `v1.2.3`) (D52). */
export function parseCustomBackendVersion(output: string): string | undefined {
  return parseVersionWith(output, CUSTOM_VERSION_LINE)
}

function compareReleases(left: string, right: string): number {
  const rhs = right.split('.')
  for (const [index, part] of left.split('.').entries()) {
    const other = rhs[index]!
    if (part.length !== other.length) return part.length - other.length
    if (part !== other) return part < other ? -1 : 1
  }
  return 0
}

/** Check a release (including prereleases strictly above the verified lower bound, e.g. 0.2.7-rc.1 for >=0.2.6) against the documented half-open intervals. */
export function backendCompatibility(kind: KnownBackendKind, version: string): { readonly supported: boolean; readonly range: string } {
  const intervals: readonly VersionInterval[] = RELEASES[kind]
  const match = RELEASE_SEMVER.exec(version)
  const core = match?.[1]
  const hasPrerelease = match?.[2] !== undefined
  return {
    supported: core !== undefined && intervals.some(([min, max]) => {
      const cmpMin = compareReleases(core, min)
      const meetsMin = cmpMin > 0 || (cmpMin === 0 && !hasPrerelease)
      const meetsMax = max === undefined || compareReleases(core, max) < 0
      return meetsMin && meetsMax
    }),
    range: backendSupportRange(kind),
  }
}

/** Whether an agy CLI version meets the 1.5.0 threshold for concurrent-prompt steering (D51). */
export function agySupportsSteer(version: string): boolean {
  const release = CORE_PREFIX.exec(version.trim())?.[1]
  return release !== undefined && compareReleases(release, AGY_STEER_MIN_VERSION) >= 0
}

/**
 * Whether a probed CLI version satisfies a variant's optional `minVersion` gate (e.g. `0.2.7` for
 * lingee-cli 3-tier runtimes). Compares core `major.minor.patch` so `0.2.7-rc.3` satisfies `0.2.7`
 * while `0.2.6` triggers the upgrade hint; unreported versions never falsely warn.
 */
export function variantMeetsMinVersion(version: string | undefined, minVersion: string | undefined): boolean {
  if (minVersion === undefined || minVersion.trim() === '') return true
  if (version === undefined || version.trim() === '') return true
  const currentCore = CORE_PREFIX.exec(version.trim())?.[1]
  const requiredCore = CORE_PREFIX.exec(minVersion.trim())?.[1]
  if (currentCore === undefined || requiredCore === undefined) return true
  return compareReleases(currentCore, requiredCore) >= 0
}

/** Steer transports a backend may use; mirrors `AcpSteerMode` in connection.ts (kept here node-free). */
export type BackendSteerMode = 'ext' | 'prompt-handoff' | 'unsupported'

/**
 * Resolve a built-in CLI's steer transport (D51). `undefined` means nothing is known, so the list
 * can honestly say `steer unknown` instead of guessing.
 *
 * - kiro-cli: the private `_session/steer` request (`'ext'`, the default transport) across the whole
 *   supported range — no version gate, so the answer is the same before and after the CLI is probed.
 * - agy: `'prompt-handoff'` from 1.5.0 (concurrent `session/prompt`), `'unsupported'` below;
 *   `undefined` until the startup probe has read the version.
 * - codex / custom commands: `undefined` — not known to support either transport.
 *
 * @param commandKind - the CLI family, from the command's basename (`commandKind` in settings-rules.ts).
 * @param protocol - `codex` opts out even for a built-in name (a custom Codex gateway is not the CLI).
 */
export function backendSteerModeFor(
  commandKind: 'kiro-cli' | 'agy' | 'codex' | undefined,
  protocol: 'acp' | 'codex' | undefined,
): ((version: string | undefined) => BackendSteerMode | undefined) | undefined {
  if (protocol !== 'codex' && commandKind === 'kiro-cli') return () => 'ext'
  if (protocol === 'codex' || commandKind !== 'agy') return undefined
  return (version) => {
    if (version === undefined) return undefined
    return agySupportsSteer(version) ? 'prompt-handoff' : 'unsupported'
  }
}
