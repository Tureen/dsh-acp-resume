/**
 * Out-of-the-box factory presets for officially admitted ACP CLIs (D119 Phase 2.5).
 * Pure data + zero `node:*` imports so both Host and Client can share it.
 *
 * Precedence rule: user-authored `label` / `variants` ALWAYS override the preset
 * completely (override, never merge). Advisory `capabilities` are shown before
 * Bot creation; runtime truth still comes from the `initialize` handshake.
 *
 * @module acp-resume/backend-presets
 */
import { backendSteerModeFor, type BackendSteerMode } from './backend-compatibility.js'
import type { BackendVariantSpec } from './backend-status.js'
import type { AgentEngineSetting } from './engine.js'
import { commandKind } from './settings-rules.js'

export interface BackendPreset {
  readonly label: string
  readonly variants: readonly BackendVariantSpec[]
  /** Default `--agent-engine` flag policy when user omits `agentEngine` (D140). */
  readonly defaultAgentEngine?: AgentEngineSetting
}

export interface ResolvedBackendPreset {
  readonly label?: string
  readonly variants?: readonly BackendVariantSpec[]
  readonly defaultAgentEngine?: AgentEngineSetting
}

export const BACKEND_PRESETS: Readonly<Record<string, BackendPreset>> = Object.freeze({
  'lingee-cli': {
    label: '灵基 CLI',
    defaultAgentEngine: 'none',
    variants: [
      {
        id: 'local',
        label: '本地模式',
        args: [],
        default: true,
        capabilities: { image: true, systemPrompt: true, mcpHttp: true, mcp: true, localWorkspace: true },
      },
      {
        id: 'edge',
        label: '端云模式',
        args: ['--runtime', 'edge'],
        // D121 0.2.7-rc.3 实测：edge 已支持 stdio mcpServers 与图片；0.2.6 亦可启动（拒绝 MCP 时自动退回，图片由握手 image:false 拦截）
        capabilities: { systemPrompt: false, mcpHttp: true, mcp: true, localWorkspace: true },
      },
      {
        id: 'cloud',
        label: '云端模式',
        args: ['--runtime', 'cloud'],
        minVersion: '0.2.7',
        // D121 0.2.7-rc.3 实测：cloud 在云端沙箱运行，无本地工作区/本地技能，拒 mcpServers（-32602）；图片直传云端
        capabilities: { systemPrompt: false, mcpHttp: false, mcp: false, localWorkspace: false },
      },
    ],
  },
})

const SCRIPT_RUNNERS = new Set(['node', 'bun', 'deno', 'tsx', 'ts-node', 'python', 'python3'])

/** Extract the normalized stem from an executable or script path without `node:path`. */
function commandStem(raw: string | undefined): string {
  if (raw === undefined) return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const base = trimmed.split(/[/\\]/).pop() ?? trimmed
  return base.replace(/\.(?:m?js|cjs|cmd|exe|bat|sh)$/i, '').toLowerCase()
}

/**
 * Look up the factory preset key for a backend:
 * 1. Exact backend id in profile (e.g. `lingee-cli`).
 * 2. Normalized basename stem of `command` (e.g. `.../lingee-cli.js` -> `lingee-cli`).
 * 3. When `command` is a script interpreter (`node`, `bun`, ...), normalized basename stem
 *    of the first non-flag script argument in `args` (e.g. `node .../lingee-cli.js acp`).
 */
export function presetIdFor(
  backendId: string,
  command: string,
  args?: readonly string[],
): string | undefined {
  const idKey = backendId.trim().toLowerCase()
  if (idKey !== '' && Object.hasOwn(BACKEND_PRESETS, idKey)) return idKey
  const cmdKey = commandStem(command)
  if (cmdKey !== '' && Object.hasOwn(BACKEND_PRESETS, cmdKey)) return cmdKey
  if (SCRIPT_RUNNERS.has(cmdKey) && args !== undefined) {
    for (const arg of args) {
      if (arg.startsWith('-')) continue
      const scriptKey = commandStem(arg)
      if (scriptKey !== '' && Object.hasOwn(BACKEND_PRESETS, scriptKey)) return scriptKey
      break
    }
  }
  return undefined
}

/** Kiro command stems that implement `_session/steer` without a version gate: `kiro`, `kiro-cli`, `kiro-cli-*` (D171). */
function isKiroSteerStem(stem: string): boolean {
  return stem === 'kiro' || stem === 'kiro-cli' || stem.startsWith('kiro-cli-')
}

/** True when `command` (or the first script after a runner such as `node`) is a Kiro CLI alias (D171). */
function isKiroSteerCommand(command: string, args?: readonly string[]): boolean {
  const stem = commandStem(command)
  if (isKiroSteerStem(stem)) return true
  if (SCRIPT_RUNNERS.has(stem) && args !== undefined) {
    for (const arg of args) {
      if (arg.startsWith('-')) continue
      return isKiroSteerStem(commandStem(arg))
    }
  }
  return false
}

/**
 * Resolve a backend's mid-turn steer transport from its configuration (D51 / D169 / D171). Pure; `index.ts`
 * feeds every configured backend through it, so tests can exercise the exact config path.
 *
 * 1. An explicit `steerMode` in the backend config wins over every detection rule.
 * 2. Built-in CLI families by command name: `kiro-cli` -> `'ext'`; `agy` -> `'prompt-handoff'` from 1.5.0,
 *    `'unsupported'` below, `undefined` until the version is known.
 * 3. Kiro aliases (`kiro`, `kiro-cli-*`, or a `node kiro-cli.js` style wrapper) and the `lingee-cli` preset
 *    (by id, command or wrapped script) -> `'ext'`, decided by name and never by a version probe.
 * 4. Anything else, and every `protocol: 'codex'` backend, -> `undefined`: genuinely unknown. The pool then
 *    tries one text-only steer and remembers a rejection for that chat.
 */
export function resolveBackendSteerModeFor(
  backendId: string,
  backend: {
    readonly command: string
    readonly args?: readonly string[]
    readonly protocol?: 'acp' | 'codex'
    readonly steerMode?: BackendSteerMode
  },
): ((version: string | undefined) => BackendSteerMode | undefined) | undefined {
  if (backend.protocol === 'codex') return undefined
  const explicit = backend.steerMode
  if (explicit !== undefined) return () => explicit
  const builtIn = backendSteerModeFor(commandKind(backend.command), backend.protocol)
  if (builtIn !== undefined) return builtIn
  if (isKiroSteerCommand(backend.command, backend.args)) return () => 'ext'
  if (presetIdFor(backendId, backend.command, backend.args) === 'lingee-cli') return () => 'ext'
  return undefined
}

/** Look up the factory preset (`label` + `variants`) for a backend, or `{}` if none matches. */
export function presetFor(
  backendId: string,
  command: string,
  args?: readonly string[],
): ResolvedBackendPreset {
  const key = presetIdFor(backendId, command, args)
  if (key === undefined) return {}
  const preset = BACKEND_PRESETS[key]!
  return {
    label: preset.label,
    variants: preset.variants,
    ...(preset.defaultAgentEngine === undefined ? {} : { defaultAgentEngine: preset.defaultAgentEngine }),
  }
}

/**
 * Default `agentEngine` when a named backend omits `agentEngine` (D140):
 * - Only `kiro-cli` defaults to `'v3'` (`--agent-engine` is a Kiro-only KAS flag).
 * - Lingee, agy, Codex, and all custom ACP CLIs default to `'none'`.
 * User-supplied `agentEngine` ALWAYS takes precedence over this default.
 */
export function defaultAgentEngineFor(
  backendId: string,
  command: string,
  args?: readonly string[],
  protocol?: 'acp' | 'codex',
): AgentEngineSetting {
  if (protocol === 'codex') return 'none'
  const presetKey = presetIdFor(backendId, command, args)
  if (presetKey !== undefined) {
    const presetDefault = BACKEND_PRESETS[presetKey]?.defaultAgentEngine
    if (presetDefault !== undefined) return presetDefault
  }
  const cmdKey = commandStem(command)
  if (cmdKey === 'kiro-cli') return 'v3'
  if (SCRIPT_RUNNERS.has(cmdKey) && args !== undefined) {
    for (const arg of args) {
      if (arg.startsWith('-')) continue
      if (commandStem(arg) === 'kiro-cli') return 'v3'
      break
    }
  }
  return 'none'
}

/**
 * Canonical display labels & canonical backend ids for built-in CLI families.
 * Used generically by `resolveBackendDisplayLabel` so any aliased instance of a preset
 * or built-in CLI (e.g. `lingee-prod`, `kiro-work`, `agy-alt`) automatically renders as
 * `{baseLabel} ({id})` without colliding in pickers.
 */
const BUILTIN_CLI_DISPLAY: Readonly<Record<string, {
  readonly label: string
  readonly canonicalIds: readonly string[]
}>> = Object.freeze({
  'kiro-cli': { label: 'Kiro CLI', canonicalIds: ['default', 'kiro', 'kiro-cli'] },
  agy: { label: 'Antigravity CLI (agy)', canonicalIds: ['default', 'agy'] },
  codex: { label: 'Codex', canonicalIds: ['default', 'codex'] },
})

function builtInFamilyFor(
  backendId: string,
  command: string,
  args?: readonly string[],
): string | undefined {
  const cmdKey = commandStem(command)
  if (cmdKey !== '' && Object.hasOwn(BUILTIN_CLI_DISPLAY, cmdKey)) return cmdKey
  if (SCRIPT_RUNNERS.has(cmdKey) && args !== undefined) {
    for (const arg of args) {
      if (arg.startsWith('-')) continue
      const scriptKey = commandStem(arg)
      if (scriptKey !== '' && Object.hasOwn(BUILTIN_CLI_DISPLAY, scriptKey)) return scriptKey
      break
    }
  }
  const idKey = backendId.trim().toLowerCase()
  if (idKey === 'kiro') return 'kiro-cli'
  if (idKey !== '' && Object.hasOwn(BUILTIN_CLI_DISPLAY, idKey)) return idKey
  return undefined
}

/**
 * Resolve the display label for a backend before handshake `agentInfo.title` / `'Custom ACP'` fallback:
 * 1. Explicit user-authored `configuredLabel` always wins untouched.
 * 2. Factory preset (`BACKEND_PRESETS`) or built-in CLI display label:
 *    - If `id` matches a canonical id for that CLI (`lingee-cli`, `kiro`/`default`, `agy`, `codex`) -> `baseLabel`.
 *    - Otherwise (aliased / multi-instance config, e.g. `lingee-prod`, `kiro-work`) -> `${baseLabel} (${id})`.
 * 3. Unknown custom CLI -> `undefined` (caller falls back to handshake `agentInfo.title` or `'Custom ACP'`).
 */
export function resolveBackendDisplayLabel(input: {
  readonly id: string
  readonly command: string
  readonly args?: readonly string[]
  readonly configuredLabel?: string
}): string | undefined {
  const custom = input.configuredLabel?.trim()
  if (custom !== undefined && custom !== '') return custom

  const idTrimmed = input.id.trim()
  const idLower = idTrimmed.toLowerCase()

  const presetKey = presetIdFor(idTrimmed, input.command, input.args)
  if (presetKey !== undefined) {
    const baseLabel = BACKEND_PRESETS[presetKey]!.label
    return idLower === presetKey || idLower === 'default'
      ? baseLabel
      : `${baseLabel} (${idTrimmed})`
  }

  const builtInKey = builtInFamilyFor(idTrimmed, input.command, input.args)
  if (builtInKey !== undefined) {
    const entry = BUILTIN_CLI_DISPLAY[builtInKey]!
    return entry.canonicalIds.includes(idLower)
      ? entry.label
      : `${entry.label} (${idTrimmed})`
  }

  return undefined
}
