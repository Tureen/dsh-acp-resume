/**
 * Out-of-process ACP subagent backend. Each child has its own process, session, model, and
 * tools, so it shares no Cordis context and advertises no parent-enforced start capabilities;
 * the subagent service supplies the captured child working directory. This plugin uses
 * named exports only; a default would hide its
 * loader metadata (see `docs/postmortem/0001-acp-default-export-drops-inject.md`).
 * When `enableChatTools` is on, the persistent-chat tools register while a `tools`
 * service is present (revoked when it leaves); their session pool lives on the
 * plugin fiber and is drained on plugin teardown. The side-panel Remote service
 * (`acpResume/list|close|purge`, see `./panel.ts`) registers alongside the tools.
 * The send tool follows the job registry (D17): the job-backed variant is
 * registered while `ctx.jobs` is present, the inline variant otherwise (and
 * again when the registry leaves while the tools stay).
 * @module dsh-acp-resume
 */

import type { Context, FiberState } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserQuestionService } from '@deepseek-ai/dsh-user-questions'
import z from '@deepseek-ai/schemastery'
import type {
  ResolvedSubagentStartRequest,
  SubagentCapabilities,
  SubagentProvider,
} from '@deepseek-ai/dsh-subagent'
import { assertUsableCwd } from '@deepseek-ai/dsh-subagent'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { dirname, isAbsolute, join } from 'node:path'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { acpConfigurationFailure, type AcpRunSpec, DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS, type PermissionPolicy, startAcpRun } from './run.js'
import { AcpSessionPool, DEFAULT_BACKEND, type BackendSpec } from './pool.js'
import { backendStatusTool, chatSendTool, chatStaticTools, chatUsageTool, chatWorkflowTool, teamListName, teamListTool, type ChatJobsFace, type RoleSupport } from './tools.js'
import { UsageService } from './usage.js'
import { registerTeamPrompt } from './team-prompt.js'
import { AcpResumeInfoService, AcpResumePanelService } from './panel.js'
import type { AcpSessionSpec, AcpSteerMode } from './connection.js'
import { type AgentEngineSetting, buildChildArgs, type ModelSelect } from './engine.js'
import { decideJobWait } from './job-wait-gate.js'
import { MainContextBridge } from './main-context-bridge.js'
import { createDshSessionItemsReader } from './main-context-reader.js'
import { userQuestionPermissionResolver, type PermissionRequestResolver } from './permission-request.js'
import { BackendReadinessService, backendPathEnv, type BackendCandidate } from './backend-readiness.js'
import { defaultAgentEngineFor, presetFor, presetIdFor, resolveBackendDisplayLabel, resolveBackendSteerModeFor } from './backend-presets.js'
import { isBackendEligibleForUsage, resolveBackendVariant, type BackendVariantSpec } from './backend-status.js'
import { WORKFLOW_REQUIRES_ROLES, AGY_EFFORT_LEVELS, KIRO_EFFORT_LEVELS, commandKind, effortKindFor, resolveEffectiveBackendDefault, validateBackendDefaultEffort, type BackendDefault, type EffortKind } from './settings-rules.js'
import { verifyBackend } from './backend-verification.js'

// Cordis exposes an ambient const enum; pin its active value at compile time.
const FIBER_ACTIVE = 2 satisfies FiberState.ACTIVE

export const name = 'acp-resume'

/**
 * Default ACP levels for session effort (Kiro). agy has a narrower option below:
 * kiro v3's `effortLevel` set (probe 2026-11-25). The agent accepts any value
 * without an error and keeps the old one, so the plugin rejects others at load.
 * Codex `effort` has its own set and is not checked against this one.
 */
export const SESSION_EFFORT_LEVELS = KIRO_EFFORT_LEVELS
export const inject = ['subagents', 'subprocess']

/** Per-chat ACP backend settings added by D24. */
export interface BackendConfig {
  command: string
  args: string[]
  agentEngine?: AgentEngineSetting
  model?: string
  /** `'session'`: switch model via `session/set_model` (agy), falling back to `session/set_config_option` (kiro v3); no `--model` flag. Default `'flag'`. */
  modelSelect?: ModelSelect
  /**
   * ACP with `modelSelect: 'flag'`: `--effort` flag. ACP with `'session'`:
   * set the backend's effort option after open (agy: thought_level; Kiro: effortLevel). Codex: `effort` of every `turn/start`.
   */
  effort?: string
  permission: PermissionPolicy
  env: Record<string, string>
  /** Wire protocol of the child: `acp` (default) or Codex `app-server`. A known Codex CLI can use its own default model. */
  protocol?: 'acp' | 'codex'
  /** Codex only: `read-only` (default) | `workspace-write` | `danger-full-access`. */
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Codex only: `never` (default) | `untrusted` | `on-request` | `on-failure`. */
  approvalPolicy?: 'never' | 'untrusted' | 'on-request' | 'on-failure'
  /** Neutral user-facing description; omitted falls back to name and command basename. */
  description?: string
  /** Display name for pickers (D119); falls back to the handshake's `agentInfo.title`, then the id. */
  label?: string
  /** Per-Bot launch variants (D119); declared data, never branched on by backend id. */
  variants?: BackendVariantConfig[]
  /**
   * Explicit mid-turn steer transport (D171): `ext` (`_session/steer`), `prompt-handoff` (concurrent `session/prompt`)
   * or `unsupported`. Wins over command-name and version detection; ignored for `protocol: 'codex'`.
   */
  steerMode?: AcpSteerMode
}

/** One launch variant a user may pick per Bot (D119). `capabilities` is advisory copy shown before creation. */
export interface BackendVariantConfig {
  id: string
  label: string
  args?: string[]
  capabilities?: { image?: boolean; systemPrompt?: boolean; mcpHttp?: boolean; mcp?: boolean; localWorkspace?: boolean }
  default?: boolean
  minVersion?: string
}

/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `acp-resume`). */
  providerName: string
  /** Display name for the default backend in pickers (D119); falls back to the handshake's `agentInfo.title`. */
  label?: string
  /** Per-Bot launch variants for the default backend (D119). Declared data only. */
  variants?: BackendVariantConfig[]
  /** Explicit mid-turn steer transport for the default backend (D171); same values and precedence as {@link BackendConfig.steerMode}. */
  steerMode?: AcpSteerMode
  /** The executable to spawn for each run (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * Agent engine the child is started with: `--agent-engine <engine>` is
   * appended to {@link args} (default `v3`, kiro-cli's KAS engine, which also
   * supports mid-turn steering). If {@link args} already contains
   * `--agent-engine`, that explicit choice wins and nothing is appended.
   * Set `'none'` to never append the flag, for ACP agents that do not know it
   * (an agent that rejects unknown flags would otherwise fail to start).
   * Reconnecting a saved chat ignores the engine (sessions load across
   * engines); if the new engine cannot load it, the chat degrades to a fresh
   * session as usual (D19). Applies to both the one-shot provider and the chats.
   */
  agentEngine?: AgentEngineSetting
  /**
   * Model id the child's sessions are pinned to, appended as `--model <id>`
   * (e.g. `claude-opus-5.5`, `glm-5`). Left unset by default so the server
   * keeps its `auto` routing (it picks a model per task, and `effort` is not
   * under our control). Set it to pin one model. If {@link args} already
   * contains `--model`, that explicit choice wins and nothing is appended.
   * Spawn-level: a chat already running keeps its model; a pinned model takes
   * effect on the NEXT reconnect (a new process), not on the live one.
   */
  model?: string
  /**
   * How {@link model} and {@link effort} are applied. `'flag'` (default)
   * appends `--model <id>` / `--effort <level>`; `'session'` appends neither
   * and, right after `session/new` / `session/load`, calls `session/set_model`
   * (for agents such as agy that reject `--model`; on `-32601` or `-32603` it
   * falls back to `session/set_config_option`, kiro v3) and then
   * the backend's effort option via `session/set_config_option`. A failure is logged and does
   * not block the chat.
   */
  modelSelect?: ModelSelect
  /**
   * Reasoning effort the child's sessions are pinned to. With
   * `modelSelect: 'flag'` it is appended as `--effort <level>` (the accepted
   * set depends on the agent and model; if {@link args} already contains
   * `--effort`, that explicit choice wins). With `modelSelect: 'session'` it is
   * set per session (Kiro: effortLevel, agy: thought_level). Configuration
   * validation admits low/medium/high/xhigh for agy and also max for Kiro. Left unset by default (the model's own default).
   * Applied on the next reconnect, not on a live process.
   */
  effort?: string
  /**
   * How to answer the child's `session/request_permission` prompts: `reject`
   * (default), `allow` (select the first allow-shaped option), or `ask`
   * (forward each request to the host user's confirmation UI). `ask` fails
   * closed when the host has no user-questions service or no answerer.
   */
  permission: PermissionPolicy
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number
  /** Idle window (ms) after a settled chat turn before the chat's process is released. */
  idleTimeoutMs?: number
  /** Silence window (ms) after the last turn activity before `listChats()` flags `inFlight.stuck = true` (default 8 minutes, 0 disables; 2.3.2 / D183). */
  stuckTurnMs?: number
  /** Optional live detection budget in milliseconds, shared by all backends when set. */
  probeTimeoutMs?: number
  /** Registry file for durable chats; defaults to $DSH_HOME/storages/acp-resume/registry.json. */
  registryPath?: string
  /** Optional named ACP backends; top-level settings remain the default backend. */
  backends?: Record<string, BackendConfig>
  /** Preferred backend for new persistent chats; does not change existing bindings or one-shot. */
  defaultBackend?: string
  /** Discover known CLI versions and add Codex and Antigravity backends unless explicitly configured (default true). */
  discoverBackends?: boolean
  /** Allow explicitly selecting an auto-discovered CLI outside the verified range (default false). */
  allowUnverifiedBackends?: boolean
  /** Name prefix for the six persistent-chat tools (default `acp_chat_`). */
  toolPrefix?: string
  /** Register the persistent-chat tools alongside the one-shot provider (default true). */
  enableChatTools?: boolean
  /**
   * Allow `job_output` with `wait: true` on a still-running `acp-chat` job
   * (default false, D22). By default such a call is refused with guidance:
   * a chat turn can run for minutes, and its completion notice already wakes
   * the model. This setting does not affect the host's inbox wait tool.
   */
  allowChatJobWait?: boolean
  /**
   * Workspace roles (D27, D32; split out by D33). On by default: the chat
   * tools accept a `role` from the workspace `.agents/acp-team.yml` instead of
   * a chatId, a role's chat is set up on first reference with the team context
   * in front of its seeding, `<prefix>team_list` is registered, and
   * `<prefix>list` ends with the workspace roles. With `roles: false` and
   * `workflow: false` every tool definition is exactly as before D27.
   */
  roles?: boolean
  /**
   * Workflow templates (D27, D33). Off by default; set true to register
   * `acp_workflow` and list the workspace templates in `<prefix>list`.
   * Requires `roles: true`: the workflow engine dispatches to roles.
   */
  workflow?: boolean
  /**
   * Live per-backend default model and reasoning effort overrides (D48).
   * Keyed by backend id (`default`, named backend, or auto-discovered `agy`/`codex`/`kiro`).
   * Takes precedence over static `model`/`effort` and `backends.<id>.model`/`effort`
   * for new chats and subsequent reconnects without remounting the pool.
   */
  backendDefaults?: Record<string, BackendDefault>
}

type LiveField = 'idleTimeoutMs' | 'stuckTurnMs' | 'probeTimeoutMs' | 'defaultBackend' | 'allowUnverifiedBackends' | 'allowChatJobWait' | 'roles' | 'workflow' | 'backendDefaults'
type LiveConfig = Omit<Config, LiveField> & {
  [K in LiveField]-?: { get(): K extends 'stuckTurnMs' | 'probeTimeoutMs' | 'defaultBackend' ? Config[K] : NonNullable<Config[K]> }
}

/** Default idle timeout before releasing an inactive ACP process (30 minutes; 1.9.4, up from 10 minutes). */
export const DEFAULT_IDLE_TIMEOUT_MS = 1_800_000

export const Config: z<Config, LiveConfig> = z.object({
  providerName: z.string().default('acp-resume'),
  /** Display name for the default backend in pickers (D119). */
  label: z.string(),
  // Wrap in `z.union([…, z.const(undefined)])`: schemastery's bare `z.array` fills `[]` on an old config, which
  // would add a key that was never there (D119 mutation ①: an old config must parse byte-for-byte as before).
  // `.default(undefined)` behaves the same at runtime but is rejected by the type of `.default`.
  variants: z.union([z.array(z.object({
    id: z.string().required(),
    label: z.string().required(),
    args: z.array(z.string()).default([]),
    capabilities: z.object({ image: z.boolean(), systemPrompt: z.boolean(), mcpHttp: z.boolean(), mcp: z.boolean(), localWorkspace: z.boolean() }),
    default: z.boolean(),
    minVersion: z.string(),
  })), z.const(undefined)]),
  command: z.string().required(),
  args: z.array(z.string()).default([]),
  agentEngine: z.union(['v1', 'v2', 'v3', 'none'] as const),
  steerMode: z.union(['ext', 'prompt-handoff', 'unsupported'] as const),
  // Optional: no .required()/.default() ⇒ absent when unset (schemastery 3.18.5),
  // so the flag is only appended when the user pins a model/effort.
  model: z.string(),
  modelSelect: z.union(['flag', 'session'] as const).default('flag'),
  effort: z.string(),
  permission: z.union(['allow', 'reject', 'ask'] as const).default('reject'),
  env: z.dict(z.string()).default({}),
  disposeEofGraceMs: z.number().default(DEFAULT_DISPOSE_EOF_GRACE_MS),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
  idleTimeoutMs: z.number().max(MAX_TIMER_DELAY_MS).default(DEFAULT_IDLE_TIMEOUT_MS).volatile(),
  stuckTurnMs: z.number().min(0).max(MAX_TIMER_DELAY_MS).step(1).volatile(),
  probeTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).step(1).volatile(),
  registryPath: z.string().default(''),
  backends: z.dict(z.object({
    command: z.string().required(),
    args: z.array(z.string()).default([]),
    /** Display name for this backend in every picker (D119). Falls back to the handshake's `agentInfo.title`, then the id. */
    label: z.string(),
    /**
     * Launch variants the user may pick per Bot (D119), e.g. lingee-cli's `--runtime local|edge`. Declared data
     * only — the plugin never branches on a backend id. `capabilities` is advisory copy shown BEFORE a Bot is
     * created; what a Bot can actually do is always what the handshake reports.
     */
    variants: z.union([z.array(z.object({   // same schemastery pitfall as the top-level field
      id: z.string().required(),
      label: z.string().required(),
      args: z.array(z.string()).default([]),
      capabilities: z.object({
        image: z.boolean(),
        systemPrompt: z.boolean(),
        mcpHttp: z.boolean(),
        mcp: z.boolean(),
        localWorkspace: z.boolean(),
      }),
      default: z.boolean(),
      minVersion: z.string(),
    })), z.const(undefined)]),
    agentEngine: z.union(['v1', 'v2', 'v3', 'none'] as const),
    steerMode: z.union(['ext', 'prompt-handoff', 'unsupported'] as const),
    model: z.string(), effort: z.string(),
    modelSelect: z.union(['flag', 'session'] as const).default('flag'),
    permission: z.union(['allow', 'reject', 'ask'] as const).default('reject'),
    env: z.dict(z.string()).default({}),
    protocol: z.union(['acp', 'codex'] as const).default('acp'),
    sandbox: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const),
    approvalPolicy: z.union(['never', 'untrusted', 'on-request', 'on-failure'] as const),
    description: z.string(),
  })),
  defaultBackend: z.string().volatile(),
  discoverBackends: z.boolean().default(true),
  allowUnverifiedBackends: z.boolean().default(false).volatile(),
  toolPrefix: z.string().default('acp_chat_'),
  enableChatTools: z.boolean().default(true),
  allowChatJobWait: z.boolean().default(false).volatile(),
  roles: z.boolean().default(true).volatile(),
  workflow: z.boolean().default(false).volatile(),
  backendDefaults: z.dict(z.object({ model: z.string(), effort: z.string() })).default({}).volatile(),
})

/** A process grace must fit every Node timer that observes or terminates the child. */
function assertPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-acp: ${name} must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
}

type ResolvedConfig = Required<Omit<Config, LiveField>> & Pick<LiveConfig, LiveField>

/**
 * The ACP provider. Advertises NO start-time capabilities: an out-of-process
 * child cannot honor `agentOptions`/`agentPreset`/`outputSchema`/`maxDepth`.
 * The service rejects a request needing any before execution starts.
 */
class AcpProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  }
  // Context contract: an out-of-process ACP child starts fresh — no parent conversation crosses the process boundary.
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly permissionResolverFor: (agent: Agent | undefined) => PermissionRequestResolver | undefined,
  ) {}

  start(request: ResolvedSubagentStartRequest) {
    if (request.signal.aborted) {
      throw new Error('subagent request was aborted before the ACP child started')
    }
    let cwd: string
    try {
      cwd = assertUsableCwd('subagent-acp', 'child cwd', request.cwd)
    } catch (error: unknown) {
      const failure = acpConfigurationFailure(error)
      this.ctx.logger.warn(`subagent-acp "${this.name}": child start failed: %o`, error)
      throw failure
    }
    const permissionResolver = this.permissionResolverFor(request.parent)
    const spec: AcpRunSpec = {
      command: this.config.command,
      args: buildChildArgs(this.config.args, {
        engine: resolveTopLevelEngine(this.config),
        ...(this.config.model === undefined ? {} : { model: this.config.model }),
        ...(this.config.modelSelect === undefined ? {} : { modelSelect: this.config.modelSelect }),
        ...(this.config.effort === undefined ? {} : { effort: this.config.effort }),
      }),
      cwd,
      permission: this.config.permission,
      ...(permissionResolver === undefined ? {} : { permissionResolver }),
      env: this.config.env,
      disposeEofGraceMs: this.config.disposeEofGraceMs,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spec => this.ctx.subprocess.spawn(spec),
      onError: (error, stopReason) => {
        // The seam forbids `result` rejecting, so a child-level failure is
        // flattened to a stop reason — preserve it here rather than losing it.
        this.ctx.logger.warn(`subagent-acp "${this.name}": child run failed (${stopReason}): ${error.message}`)
      },
    }
    return startAcpRun(request, spec)
  }
}

function normalizeBackendVariants(name: string, raw: readonly BackendVariantConfig[] | undefined): readonly BackendVariantSpec[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined
  const seen = new Set<string>()
  const out: BackendVariantSpec[] = []
  for (const item of raw) {
    const id = item.id.trim()
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
      throw new Error(`acp-resume: variant id ${JSON.stringify(item.id)} on backend ${name} must match [A-Za-z0-9_-]{1,32}`)
    }
    if (seen.has(id)) {
      throw new Error(`acp-resume: duplicate variant id ${JSON.stringify(id)} on backend ${name}`)
    }
    seen.add(id)
    const label = item.label.trim()
    if (label === '') {
      throw new Error(`acp-resume: variant ${JSON.stringify(id)} on backend ${name} must have a non-empty label`)
    }
    out.push({
      id,
      label,
      ...(item.args !== undefined && item.args.length > 0 ? { args: [...item.args] } : {}),
      ...(item.capabilities === undefined ? {} : { capabilities: { ...item.capabilities } }),
      ...(item.default === true ? { default: true } : {}),
    })
  }
  return out
}

function resolveTopLevelEngine(config: Pick<Config, 'command' | 'args' | 'agentEngine'>): AgentEngineSetting {
  if (config.agentEngine !== undefined) return config.agentEngine
  const pid = presetIdFor(DEFAULT_BACKEND, config.command, config.args)
  if (pid === 'lingee-cli' || pid === 'agy' || pid === 'codex') {
    return defaultAgentEngineFor(DEFAULT_BACKEND, config.command, config.args)
  }
  return 'v3'
}

function resolveBackendEngine(name: string, backend: BackendConfig): AgentEngineSetting {
  return backend.agentEngine ?? defaultAgentEngineFor(name, backend.command, backend.args, backend.protocol)
}

function backendSpecs(ctx: Context, config: ResolvedConfig): ReadonlyMap<string, BackendSpec> {
  const base = (backend: BackendConfig, name: string = DEFAULT_BACKEND): Omit<AcpSessionSpec, 'cwd'> => {
    const engine = resolveBackendEngine(name, backend)
    return {
      command: backend.command,
      // Codex has no ACP engine/model/effort flags: its args are exactly the user's (default `app-server`).
      args: backend.protocol === 'codex' ? (backend.args.length === 0 ? ['app-server'] : backend.args) : buildChildArgs(backend.args, { engine, ...(backend.model === undefined ? {} : { model: backend.model }), ...(backend.modelSelect === undefined ? {} : { modelSelect: backend.modelSelect }), ...(backend.effort === undefined ? {} : { effort: backend.effort }) }),
      ...(backend.modelSelect === 'session' && backend.model !== undefined && backend.model !== '' ? { sessionModel: backend.model } : {}),
      ...sessionEffortSettings(name, backend),
      // D173: a declared steerMode travels as the spec's own mode, so the pool can rank it above runtime learning.
      ...(backend.protocol !== 'codex' && backend.steerMode !== undefined ? { steerMode: backend.steerMode } : {}),
      permission: backend.permission, env: { ...config.env, ...backend.env }, disposeEofGraceMs: config.disposeEofGraceMs, disposeGraceMs: config.disposeGraceMs,
      spawn: spec => ctx.subprocess.spawn(spec),
      onError: (error, stopReason) => { ctx.logger.warn(`acp-resume chat child failed (${stopReason}): ${error.message}`) },
    }
  }
  const defaultBackend: BackendConfig = {
    command: config.command,
    args: config.args,
    agentEngine: resolveTopLevelEngine(config),
    permission: config.permission,
    env: {},
    ...(config.model === undefined ? {} : { model: config.model }),
    ...(config.modelSelect === undefined ? {} : { modelSelect: config.modelSelect }),
    ...(config.effort === undefined ? {} : { effort: config.effort }),
    ...(config.variants === undefined ? {} : { variants: config.variants }),
    ...(config.steerMode === undefined ? {} : { steerMode: config.steerMode }),
  }
  const named = Object.entries(config.backends ?? {})
  if (named.some(([name]) => !/^[A-Za-z0-9_-]{1,32}$/.test(name) || name === DEFAULT_BACKEND)) throw new Error(`acp-resume: backend names must match [A-Za-z0-9_-]{1,32} and cannot be ${DEFAULT_BACKEND}`)
  const staticMeta = (name: string, backend: BackendConfig) => {
    // D119 Phase 2.5: User-configured `variants` override the factory preset completely (override, never merge).
    const preset = presetFor(name, backend.command, backend.args)
    const variants = backend.variants !== undefined
      ? normalizeBackendVariants(name, backend.variants)
      : preset.variants
    const engine = resolveBackendEngine(name, backend)
    return {
      rawArgs: backend.args,
      agentEngine: engine,
      modelSelect: backend.modelSelect ?? 'flag' as const,
      ...(backend.model === undefined ? {} : { staticModel: backend.model }),
      ...(backend.effort === undefined ? {} : { staticEffort: backend.effort }),
      ...(variants === undefined ? {} : { variants }),
      ...(() => {
        const steerModeFor = resolveBackendSteerModeFor(name, backend)
        return steerModeFor === undefined ? {} : { steerModeFor }
      })(),
    }
  }
  const entries: [string, BackendSpec][] = named.map(([name, value]) => [
    name,
    {
      name, description: value.description ?? `${name} (${value.command.split('/').at(-1) ?? value.command})`, specBase: base(value, name),
      ...staticMeta(name, value),
      ...(value.protocol === 'codex' ? { protocol: 'codex' as const, codex: {
        ...(value.model?.trim() ? { model: value.model.trim() } : {}),
        ...(value.sandbox === undefined ? {} : { sandbox: value.sandbox }),
        ...(value.approvalPolicy === undefined ? {} : { approvalPolicy: value.approvalPolicy }),
        ...(value.effort === undefined ? {} : { effort: value.effort }),
      } } : {}),
    },
  ])
  entries.push([DEFAULT_BACKEND, { name: DEFAULT_BACKEND, description: defaultBackend.command.split('/').at(-1) ?? defaultBackend.command, specBase: base(defaultBackend), ...staticMeta(DEFAULT_BACKEND, defaultBackend) }])
  if (config.discoverBackends && !entries.some(([name, backend]) => name === 'codex' || backend.protocol === 'codex' || commandKind(backend.specBase.command) === 'codex')) {
    const auto: BackendConfig = {
      command: 'codex', args: ['app-server'], protocol: 'codex', agentEngine: 'none', permission: 'reject', env: {},
    }
    // Discovery is not consent to reuse another backend's credentials or elevate permissions.
    entries.push(['codex', { name: 'codex', description: 'Codex (auto-discovered, read-only, approvalPolicy: never; Computer Use / MCP approval requires a named Codex backend with approvalPolicy: on-request and permission: ask)', automatic: true,
      ...staticMeta('codex', auto),
      specBase: { ...base(auto), env: backendPathEnv(config.env) }, protocol: 'codex',
      codex: { sandbox: 'read-only', approvalPolicy: 'never' },
    }])
  }
  if (config.discoverBackends && !entries.some(([name, backend]) => name === 'agy' || commandKind(backend.specBase.command) === 'agy')) {
    const auto: BackendConfig = {
      command: 'agy', args: ['acp'], agentEngine: 'none', modelSelect: 'session', permission: 'reject', env: {},
    }
    entries.push(['agy', { name: 'agy', description: 'Antigravity CLI (auto-discovered)', automatic: true,
      ...staticMeta('agy', auto),
      specBase: { ...base(auto), env: backendPathEnv(config.env) },
    }])
  }
  if (config.discoverBackends && !entries.some(([name, backend]) => name === 'kiro' || commandKind(backend.specBase.command) === 'kiro-cli')) {
    const auto: BackendConfig = {
      command: 'kiro-cli', args: ['acp'], agentEngine: 'v3', modelSelect: 'session', permission: 'reject', env: {},
    }
    entries.push(['kiro', { name: 'kiro', description: 'Kiro CLI (auto-discovered)', automatic: true,
      ...staticMeta('kiro', auto),
      specBase: { ...base(auto), env: backendPathEnv(config.env) },
    }])
  }
  return new Map(entries)
}

/** Validate only ACP session-mode effort and carry its wire option id to the pool. */
function sessionEffortSettings(name: string, backend: BackendConfig): Pick<AcpSessionSpec, 'sessionEffort' | 'effortOptionId'> {
  if (backend.protocol === 'codex' || backend.modelSelect !== 'session' || !backend.effort) return {}
  const kind = effortKindFor({ protocol: backend.protocol, command: backend.command, args: backend.args })
  // Lingee's `thought_level` varies dynamically by model (e.g. default/high/low/medium/xhigh/max); defer to handshake (D135).
  if (kind === 'lingee') {
    return { sessionEffort: backend.effort, effortOptionId: 'thought_level' }
  }
  const levels: readonly string[] = kind === 'agy' ? AGY_EFFORT_LEVELS : SESSION_EFFORT_LEVELS
  if (!levels.includes(backend.effort)) {
    const where = name === DEFAULT_BACKEND ? 'effort' : `backends.${name}.effort`
    const suffix = kind === 'agy' ? ' for agy' : ''
    throw new Error(`acp-resume: ${where} ${JSON.stringify(backend.effort)} is not a session effort level${suffix}; with modelSelect: session it must be one of ${levels.join(', ')}`)
  }
  return { sessionEffort: backend.effort, effortOptionId: kind === 'agy' ? 'thought_level' : 'effortLevel' }
}

function validateBackendDefaults(candidate: ResolvedConfig, choices: ReadonlyMap<string, BackendSpec>): void {
  const defaults = candidate.backendDefaults.get()
  for (const [id, entry] of Object.entries(defaults)) {
    const spec = choices.get(id)
    const kind: EffortKind = spec !== undefined
      ? effortKindFor({ protocol: spec.protocol, command: spec.specBase.command, args: spec.rawArgs })
      : id === 'codex' ? 'codex' : id === 'agy' ? 'agy' : id === 'kiro' ? 'kiro' : id.startsWith('lingee') ? 'lingee' : 'other'
    const error = validateBackendDefaultEffort(id, entry?.effort, kind)
    if (error !== undefined) throw new Error(error)
  }
}

function readinessCandidates(backends: ReadonlyMap<string, BackendSpec>, config: ResolvedConfig): BackendCandidate[] {
  const candidates = [...backends.values()].map((backend): BackendCandidate => {
    const spec = backend.specBase
    const cli = commandKind(spec.command)
    const configured = backend.name === DEFAULT_BACKEND ? config : config.backends?.[backend.name]
    const base = { id: backend.name, protocol: backend.protocol,
      ...(configured?.model && { configuredModel: configured.model }),
      ...(configured?.effort && { configuredEffort: configured.effort }),
      effortKind: effortKindFor({ protocol: backend.protocol, command: spec.command, args: backend.rawArgs }),
      ...(backend.protocol !== 'codex' && { sessionReporting: true as const }),
      // D119 Phase 2.5 + 2.1.1: `configured.label ?? disambiguated preset/built-in label ?? handshake agentInfo.title ?? 'Custom ACP'`.
      // Passing `configuredLabel` when either user or preset/built-in supplied a label prevents the handshake title from overwriting it.
      ...(() => {
        const resolvedLabel = resolveBackendDisplayLabel({
          id: backend.name,
          command: spec.command,
          args: backend.rawArgs,
          configuredLabel: configured?.label,
        })
        return {
          label: resolvedLabel ?? 'Custom ACP',
          ...(resolvedLabel === undefined ? {} : { configuredLabel: resolvedLabel }),
        }
      })(),
      ...(backend.variants !== undefined && backend.variants.length > 0 ? { variants: backend.variants } : {}),
      command: spec.command,
      ...(() => {
        const defaultVariantArgs = resolveBackendVariant(backend.variants, undefined)?.args ?? []
        const probeArgs = defaultVariantArgs.length === 0 ? spec.args : [...spec.args, ...defaultVariantArgs]
        return probeArgs.length > 0 ? { args: probeArgs } : {}
      })(),
      env: spec.env ?? {}, configured: backend.automatic !== true, ...(backend.automatic === true ? { automatic: true as const } : {}),
    }
    const args = spec.args
    const has = (flag: string): boolean => args.some(arg => arg === flag || arg.startsWith(`${flag}=`))
    if (cli === 'kiro-cli') {
      const index = args.findIndex(arg => arg === '--agent-engine' || arg.startsWith('--agent-engine='))
      const engine = index < 0 ? undefined : args[index]?.split('=')[1] ?? args[index + 1]
      const kind = engine === 'v2' ? 'kiro-v2' : engine === 'v3' ? 'kiro-v3' : null
      const invalid = backend.protocol === 'codex' || !args.includes('acp') || (engine === 'v3' && (has('--model') || has('--effort')))
      return { ...base, kind, ...(invalid ? { configurationIssue: 'unsupported-mode' as const } : {}) }
    }
    if (cli === 'agy') {
      const invalid = backend.protocol === 'codex' || !args.includes('acp') || has('--agent-engine') || has('--model') || has('--effort')
      return { ...base, kind: 'agy', ...(invalid ? { configurationIssue: 'unsupported-mode' as const } : {}) }
    }
    if (cli === 'codex') {
      const invalid = backend.protocol !== 'codex' || !args.includes('app-server')
      return { ...base, kind: 'codex', ...(invalid ? { configurationIssue: 'unsupported-mode' as const } : {}) }
    }
    if (backend.protocol !== 'codex' && presetIdFor('', spec.command, backend.rawArgs) === 'lingee-cli') {
      const invalid = !args.includes('acp')
      return { ...base, kind: 'lingee', ...(invalid ? { configurationIssue: 'unsupported-mode' as const } : {}) }
    }
    return { ...base, label: backend.protocol === 'codex' ? 'Custom Codex' : base.label, kind: undefined,
      ...(backend.protocol === 'codex' && backend.codex?.model === undefined ? { configurationIssue: 'model-required' as const } : {}) }
  })
  if (!config.discoverBackends) return candidates
  const seen = new Set(candidates.map(candidate => commandKind(candidate.command)))
  const seenPresets = new Set(
    candidates
      .map(candidate => presetIdFor(candidate.id, candidate.command, candidate.args))
      .filter((key): key is string => key !== undefined),
  )
  const used = new Set(candidates.map(candidate => candidate.id))
  for (const [id, command, kind] of [['kiro', 'kiro-cli', 'kiro-v3'], ['agy', 'agy', 'agy']] as const) {
    if (seen.has(command)) continue
    const autoPreset = presetIdFor(id, command)
    if (autoPreset !== undefined && seenPresets.has(autoPreset)) continue
    let key: string = id
    while (used.has(key)) key = `detected-${key}`
    used.add(key)
    candidates.push({
      id: key,
      label: resolveBackendDisplayLabel({ id, command }) ?? command,
      command,
      kind,
      configured: false,
      env: config.env,
    })
  }
  return candidates
}

/** Minimal face of the host `workingDirectory` service (optional; not injected). */
interface WorkingDirectoryFace { get(session: Agent['session']): string }
/** Minimal face of the host `sessions` store (optional; not injected). */
interface SessionStoreFace { get(id: string): Agent['session'] | undefined }
/** Minimal face of the host `sessionQuery` service (optional; not injected; DSH 0.3.0 `observeSession`). */
interface SessionObservationFace {
  readonly header?: { readonly cwd?: string }
  readonly projections?: { readonly values: Readonly<Record<string, unknown>> }
  [Symbol.dispose]?(): void
}
interface SessionQueryFace {
  observeSession(sessionId: string): Promise<SessionObservationFace>
}

/** The session's current working directory: the host service when composed, else the session header's cwd, else the host process cwd. */
function sessionWorkingDirectory(ctx: Context, agent: Agent): string {
  const service = ctx.get('workingDirectory') as WorkingDirectoryFace | undefined
  try {
    if (service !== undefined) return service.get(agent.session)
  } catch { /* fall back to the header */ }
  return agent.session?.header?.cwd ?? process.cwd()
}

/**
 * Read-only workspace directory lookup for one DSH session id (D47 / D117).
 * Prefers live `ctx.sessions`, falls back to cold `ctx.sessionQuery.observeSession`
 * (`projections.values['workingDirectory']`, then `header.cwd`), and returns
 * `undefined` when the session is unknown (never falling back to `process.cwd()`,
 * which could leak another workspace's `.agents/acp-team.yml`).
 */
async function sessionWorkingDirectoryById(ctx: Context, sessionId: string): Promise<string | undefined> {
  const wd = ctx.get('workingDirectory') as WorkingDirectoryFace | undefined
  const dirOf = (session: Agent['session']): string | undefined => {
    try {
      if (wd !== undefined) return wd.get(session)
    } catch { /* fall back to the header */ }
    return session?.header?.cwd
  }
  const sessions = ctx.get('sessions') as SessionStoreFace | undefined
  const live = sessions?.get(sessionId)
  if (live !== undefined) return dirOf(live)
  const query = ctx.get('sessionQuery') as SessionQueryFace | undefined
  if (query !== undefined) {
    try {
      const observation = await query.observeSession(sessionId)
      try {
        const projected = observation.projections?.values['workingDirectory']
        if (typeof projected === 'string' && projected !== '') return projected
        return observation.header?.cwd
      } finally {
        observation[Symbol.dispose]?.()
      }
    } catch { /* unknown or unreadable cold session */ }
  }
  return undefined
}

/** Test-only entrypoints for D140 probe-vs-spawn argv consistency verification. */
export function buildBackendSpecsForTest(ctx: Context, config: Config): ReadonlyMap<string, BackendSpec> {
  return backendSpecs(ctx, config as unknown as ResolvedConfig)
}

export function buildReadinessCandidatesForTest(backends: ReadonlyMap<string, BackendSpec>, config: Config): BackendCandidate[] {
  return readinessCandidates(backends, config as unknown as ResolvedConfig)
}

export function apply(ctx: Context, config: LiveConfig): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as ResolvedConfig
  assertPositiveFinite('disposeEofGraceMs', resolved.disposeEofGraceMs)
  assertPositiveFinite('disposeGraceMs', resolved.disposeGraceMs)
  assertPositiveFinite('idleTimeoutMs', resolved.idleTimeoutMs.get())
  const stuckBudget = config.stuckTurnMs.get()
  if (stuckBudget !== undefined && (!Number.isFinite(stuckBudget) || !Number.isInteger(stuckBudget) || stuckBudget < 0 || stuckBudget > MAX_TIMER_DELAY_MS)) {
    throw new Error(`acp-resume: stuckTurnMs must be an integer between 0 and ${MAX_TIMER_DELAY_MS}, got ${stuckBudget}`)
  }
  const budget = config.probeTimeoutMs.get()
  if (budget !== undefined) assertPositiveFinite('probeTimeoutMs', budget)
  if (resolved.registryPath !== '' && !isAbsolute(resolved.registryPath)) {
    throw new Error(`acp-resume: registryPath must be an absolute path, got ${JSON.stringify(resolved.registryPath)}`)
  }
  // D33: the workflow engine sends to roles; without roles it has nothing to run on.
  if (resolved.workflow.get() && !resolved.roles.get()) {
    throw new Error(WORKFLOW_REQUIRES_ROLES)
  }
  // The connection applies each selected backend's policy. Always supplying the
  // bridge lets a named `permission: ask` backend ask while the default rejects.
  const permissionResolverFor = (agent: Agent | undefined): PermissionRequestResolver | undefined =>
    userQuestionPermissionResolver(ctx.get('userQuestions') as UserQuestionService | undefined, agent)
  const backends = backendSpecs(ctx, resolved)
  function validateDefault(candidate: ResolvedConfig, choices: ReadonlyMap<string, BackendSpec>) {
    const selected = candidate.defaultBackend.get()
    if (candidate.enableChatTools && selected !== undefined && !choices.has(selected)) {
      throw new Error('acp-resume: defaultBackend must name an available backend definition or default')
    }
  }
  validateDefault(resolved, backends)
  validateBackendDefaults(resolved, backends)
  // ConfigEditor validates before persisting. Ordinary edits can change the candidate backend set too.
  ctx.on('internal/config', (fiber, next) => {
    const candidate = next()
    if (fiber === ctx.fiber) {
      const live = candidate as ResolvedConfig
      assertPositiveFinite('idleTimeoutMs', live.idleTimeoutMs.get())
      const liveStuck = live.stuckTurnMs.get()
      if (liveStuck !== undefined && (!Number.isFinite(liveStuck) || !Number.isInteger(liveStuck) || liveStuck < 0 || liveStuck > MAX_TIMER_DELAY_MS)) {
        throw new Error(`acp-resume: stuckTurnMs must be an integer between 0 and ${MAX_TIMER_DELAY_MS}, got ${liveStuck}`)
      }
      if (live.workflow.get() && !live.roles.get()) throw new Error(WORKFLOW_REQUIRES_ROLES)
      const nextBackends = backendSpecs(ctx, live)
      validateDefault(live, nextBackends)
      validateBackendDefaults(live, nextBackends)
    }
    return candidate
  }, { prepend: true })
  ctx.subagents.registerProvider(new AcpProvider(resolved.providerName, ctx, resolved, permissionResolverFor))
  new AcpResumeInfoService(ctx, {
    chatToolsEnabled: resolved.enableChatTools,
    get rolesEnabled() { return resolved.roles.get() },
    get workflowEnabled() { return resolved.workflow.get() },
    startToolName: `${resolved.toolPrefix}start`,
  })
  if (!resolved.enableChatTools) return

  const registryPath = resolved.registryPath === ''
    ? dshHomePath('storages', 'acp-resume', 'registry.json')
    : resolved.registryPath
  // The pool lives on the plugin fiber, not the tools scope: a tools-service
  // reload re-registers the tools without killing chat processes. It is built
  // on the first tools arrival, so a host without a tools service touches no registry file.
  let pool: AcpSessionPool | undefined
  let usage: UsageService | undefined
  // A configured Kiro command remains the default unless DSH cannot resolve it.
  const allowMissingKiroFallback = resolved.discoverBackends && commandKind(resolved.command) === 'kiro-cli'
  const preferred = () => resolved.defaultBackend.get() ?? (allowMissingKiroFallback ? undefined : DEFAULT_BACKEND)
  // Plugin-fiber teardown awaits this promise: in-flight turns are cancelled
  // and every live chat process released; the registry file survives (D14).
  ctx.effect(() => () => pool?.disposeAll())
  let refreshTools: (() => Promise<void>) | undefined
  ctx.on('loader/volatile-update', paths => {
    if (paths.some(([field]) => ['roles', 'workflow', 'allowChatJobWait', 'defaultBackend'].includes(field))) {
      void refreshTools?.().catch(error => ctx.logger.warn('ACP tool registration failed: %o', error))
    }
  })
  ctx.inject(['subprocess'], diagnostics => {
    const readiness = new BackendReadinessService({
      candidates: readinessCandidates(backends, resolved), get preferred() { return preferred() },
      get allowUnverifiedBackends() { return resolved.allowUnverifiedBackends.get() }, host: diagnostics.subprocess,
      get timeoutMs() { return config.probeTimeoutMs.get() },
      backendDefaults: () => resolved.backendDefaults.get(),
      cachePath: join(dirname(registryPath), 'backend-readiness-cache.json'),
      onWarn: message => { ctx.logger.warn(message) },
      hasCachedChoices: id => pool?.hasCachedBackendChoices(id) ?? false,
      onChoicesObserved: (id, choices) => { pool?.seedBackendChoices(id, choices) },
      verify: (candidate, executable, signal, probeOptions) => {
        const spec = backends.get(candidate.id)!
        const codex = spec.protocol === 'codex' && spec.codex !== undefined
          ? { ...spec.codex, ...resolveEffectiveBackendDefault(resolved.backendDefaults.get()[candidate.id], spec.codex.model, spec.codex.effort) }
          : spec.codex
        const defaultVariantArgs = resolveBackendVariant(spec.variants, undefined)?.args ?? []
        const probeArgs = defaultVariantArgs.length === 0 ? spec.specBase.args : [...spec.specBase.args, ...defaultVariantArgs]
        return verifyBackend(
          { ...spec, ...(codex === undefined ? {} : { codex }), specBase: { ...spec.specBase, command: executable, args: probeArgs } },
          signal,
          (stage, category) => { ctx.logger.warn(`acp-resume: backend ${candidate.id} check failed (${stage}, ${category})`) },
          { probeCatalog: probeOptions?.probeCatalog === true },
        )
      },
    })
    let checkedAtStartup = false
    diagnostics.effect(() => () => readiness.dispose())
    diagnostics.inject(['tools'], (scope) => {
      const mainContextReader = createDshSessionItemsReader(ctx)
      pool ??= new AcpSessionPool({
        specBase: backends.get(DEFAULT_BACKEND)!.specBase,
        backends,
        registryPath,
        get idleTimeoutMs() { return resolved.idleTimeoutMs.get() },
        get stuckTurnMs() { return resolved.stuckTurnMs.get() },
        backendDefaults: () => resolved.backendDefaults.get(),
        onWarn: message => { ctx.logger.warn(message) },
        dispatch: readiness,
        backendStatus: () => readiness.snapshot(),
        mainContextBridge: new MainContextBridge(mainContextReader.readItems, {
          preCleaned: true,
          onDispose: mainContextReader.clearCache,
        }),
      })
      // Registered in the tools scope: the tools are revoked when the service goes away.
      const chatPool = pool
      usage ??= new UsageService(chatPool, undefined, undefined, () => new Set(readiness.snapshot().backends.filter(isBackendEligibleForUsage).map(row => row.id)))
      if (Object.values(resolved.backends ?? {}).some(backend => backend.protocol === 'codex')) {
        const usageTool = chatUsageTool(usage)
        scope.effect(() => scope.tools.register(usageTool))
      }
      const toolsFiber = scope.plugin((toolScope: Context) => {
        // D33: `roles` decides role support; `workflow` only adds templates (acp_workflow) on top of it.
        const roles: RoleSupport | undefined = resolved.roles.get()
          ? { workspaceDirFor: agent => sessionWorkingDirectory(ctx, agent), onWarn: (message) => { ctx.logger.warn(message) }, templates: resolved.workflow.get() }
          : undefined
        const backendChoices = [...backends.values()].map(backend => ({ name: backend.name, description: backend.description }))
        const [start, list, close, steer, stop] = chatStaticTools(chatPool, resolved.toolPrefix, backendChoices, roles,
          false, preferred(), allowMissingKiroFallback && preferred() === undefined)
        // D32/D33: the team list exists with roles; with roles and workflow off the tool surface is unchanged.
        for (const tool of [start, list, close, steer, stop, backendStatusTool(readiness, resolved.toolPrefix), ...(roles === undefined ? [] : [teamListTool(chatPool, roles, resolved.toolPrefix)])]) {
          toolScope.effect(() => toolScope.tools.register(tool))
        }
        if (roles !== undefined) {
          toolScope.inject(['systemPrompt', 'agentPresets'], promptScope => registerTeamPrompt(promptScope, teamListName(resolved.toolPrefix)))
        }
        // Only changes to the jobs service affect send/workflow registration, never readiness.
        let unregister: (() => void) | undefined
        let registeredJobs: ChatJobsFace | undefined
        const registerSend = (jobs?: ChatJobsFace): void => {
          if (unregister !== undefined && registeredJobs === jobs) return
          unregister?.()
          registeredJobs = jobs
          const definitions = [chatSendTool(chatPool, resolved.toolPrefix, jobs, permissionResolverFor, roles, resolved.allowChatJobWait.get()),
            ...(roles === undefined || !resolved.workflow.get() ? [] : [chatWorkflowTool(chatPool, roles, jobs, permissionResolverFor)])]
          const revokers = definitions.map(tool => toolScope.tools.register(tool))
          unregister = () => { for (const revoke of revokers) revoke() }
        }
        toolScope.effect(() => { registerSend(toolScope.get('jobs') as ChatJobsFace | undefined); return () => unregister?.() })
        toolScope.inject(['jobs'], (jobsScope) => {
          registerSend(jobsScope.jobs)
          if (!resolved.allowChatJobWait.get()) {
            jobsScope.on('tools/pre-execute', async (exec, next) => decideJobWait(jobsScope.jobs, exec) ?? next())
          }
          jobsScope.effect(() => () => { if (toolScope.fiber.state === FIBER_ACTIVE) registerSend() })
        })
      })
      scope.effect(() => {
        refreshTools = () => toolsFiber.restart()
        return () => { refreshTools = undefined }
      })
      new AcpResumePanelService(
        scope,
        pool,
        usage,
        readiness,
        sessionId => sessionWorkingDirectoryById(ctx, sessionId),
        () => resolved.roles.get(),
        undefined,
        {
          jobs: () => scope.get('jobs') as ChatJobsFace | undefined,
          permissionResolverFor: owner => permissionResolverFor(
            (ctx.get('agents') as { get(id: string): Agent | undefined } | undefined)?.get(owner),
          ),
        },
      )
      if (!checkedAtStartup) {
        checkedAtStartup = true
        void readiness.check().catch(() => { ctx.logger.warn('acp-resume: backend detection did not complete') })
      }
    })
  })
}
