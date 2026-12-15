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
import type { BackendVariantSpec } from './backend-status.js'

export interface BackendPreset {
  readonly label: string
  readonly variants: readonly BackendVariantSpec[]
}

export interface ResolvedBackendPreset {
  readonly label?: string
  readonly variants?: readonly BackendVariantSpec[]
}

export const BACKEND_PRESETS: Readonly<Record<string, BackendPreset>> = Object.freeze({
  'lingee-cli': {
    label: '灵基 CLI',
    variants: [
      {
        id: 'local',
        label: '本地模式',
        args: [],
        default: true,
        capabilities: { image: true, systemPrompt: true, mcpHttp: true, mcp: true },
      },
      // 云端模式（--runtime cloud）仅 lingee-cli run 开放，ACP 未开放；灵基支持后在 variants 加一行 { id: 'cloud', label: '云端模式', args: ['--runtime', 'cloud'] } 即可，不改代码
      {
        id: 'edge',
        label: '端云模式',
        args: ['--runtime', 'edge'],
        // D121 实测 lingee-cli 0.2.6 --runtime edge 拒绝 session/new mcpServers（-32602 runtime_option_conflict），故 mcp: false 在建 Bot 时即告知无群共享域
        capabilities: { image: false, systemPrompt: false, mcpHttp: false, mcp: false },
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

/** Look up the factory preset (`label` + `variants`) for a backend, or `{}` if none matches. */
export function presetFor(
  backendId: string,
  command: string,
  args?: readonly string[],
): ResolvedBackendPreset {
  const key = presetIdFor(backendId, command, args)
  if (key === undefined) return {}
  const preset = BACKEND_PRESETS[key]!
  return { label: preset.label, variants: preset.variants }
}
