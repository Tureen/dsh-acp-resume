/** Validation messages and backend default rules shared by the Host and the settings editor (D45 / D48). @module */
export const WORKFLOW_REQUIRES_ROLES = 'acp-resume: workflow: true requires roles: true; the workflow engine dispatches to roles. Set roles: true, or set workflow: false'
export const OVERRIDE_REQUIRES_RULES = 'dispatcherPrompt.overrideRules requires nonempty extraRules to replace the built-in dispatch rules'

/** Default ACP session effort levels (Kiro and other ACP backends, D34). */
export const KIRO_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
/** Antigravity CLI session effort levels (D40). */
export const AGY_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const
/** Lingee CLI (`--effort` / `thought_level`) effort levels (0.2.7-rc.3+, D133). */
export const LINGEE_EFFORT_LEVELS = ['low', 'medium', 'high', 'default'] as const

/** Backend effort family used to determine valid effort values (D40 / D48 / D123 / D133). */
export type EffortKind = 'kiro' | 'agy' | 'lingee' | 'codex' | 'other'

const EFFORT_SCRIPT_RUNNERS = new Set(['node', 'bun', 'deno', 'tsx', 'ts-node', 'python', 'python3'])

function effortCommandStem(raw: string | undefined): string {
  if (raw === undefined) return ''
  const base = raw.trim().split(/[\\/]/).at(-1) ?? ''
  return base.toLowerCase().replace(/\.(?:m?js|cjs|exe|cmd|bat|com|sh)$/i, '')
}

function isLingeeCommand(command: string | undefined, args?: readonly string[]): boolean {
  const stem = effortCommandStem(command)
  if (stem === 'lingee-cli' || stem === 'lingee') return true
  if (EFFORT_SCRIPT_RUNNERS.has(stem) && args !== undefined) {
    for (const arg of args) {
      if (arg.startsWith('-')) continue
      const scriptStem = effortCommandStem(arg)
      return scriptStem === 'lingee-cli' || scriptStem === 'lingee'
    }
  }
  return false
}

/** Live per-backend default override entry stored under `backendDefaults.<id>` (D48). */
export interface BackendDefault {
  readonly model?: string
  readonly effort?: string
}

/** Identify a built-in CLI from its command string or path (stripping Windows executable extensions). */
export function commandKind(command: string): 'kiro-cli' | 'agy' | 'codex' | undefined {
  const base = command.split(/[\\/]/).at(-1)?.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '')
  return base === 'kiro-cli' || base === 'agy' || base === 'codex' ? base : undefined
}

/** Resolve the effort family for a backend by protocol, command, and optional wrapper args (D40 / D48 / D123 / D133). */
export function effortKindFor(backend: { readonly protocol?: 'acp' | 'codex'; readonly command?: string; readonly args?: readonly string[] }): EffortKind {
  if (backend.protocol === 'codex') return 'codex'
  const cli = backend.command === undefined ? undefined : commandKind(backend.command)
  if (cli === 'codex') return 'codex'
  if (cli === 'agy') return 'agy'
  if (cli === 'kiro-cli') return 'kiro'
  if (isLingeeCommand(backend.command, backend.args)) return 'lingee'
  return 'other'
}

/** Allowed effort dropdown options for a backend family, or undefined for Codex free-form input. */
export function effortLevelsFor(kind: EffortKind): readonly string[] | undefined {
  if (kind === 'codex') return undefined
  if (kind === 'agy') return AGY_EFFORT_LEVELS
  if (kind === 'lingee') return LINGEE_EFFORT_LEVELS
  if (kind === 'kiro') return KIRO_EFFORT_LEVELS
  return []
}

/** Resolve effective backend defaults: live `backendDefaults[id]` takes precedence over static profile values (D48). */
export function resolveEffectiveBackendDefault(
  live: BackendDefault | undefined,
  staticModel: string | undefined,
  staticEffort: string | undefined,
): { readonly model?: string; readonly effort?: string } {
  const model = (live?.model?.trim() || undefined) ?? staticModel
  const effort = (live?.effort?.trim() || undefined) ?? staticEffort
  return { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }
}

/** Validate `backendDefaults.<id>.effort` before persisting or applying; returns an error message or undefined. */
export function validateBackendDefaultEffort(backendId: string, effort: string | undefined, kind: EffortKind): string | undefined {
  if (effort === undefined || effort === '') return undefined
  const levels = effortLevelsFor(kind)
  if (levels === undefined || levels.length === 0) return undefined
  if (levels.includes(effort)) return undefined
  return `acp-resume: backendDefaults.${backendId}.effort ${JSON.stringify(effort)} is not a valid effort level${kind === 'agy' ? ' for agy' : ''}; it must be one of ${levels.join(', ')}`
}
