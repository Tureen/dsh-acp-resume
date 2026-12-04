/**
 * Detect and recover from a startup-window Dispatcher preset fallback (D60).
 *
 * When DSH restarts after a plugin upgrade, `ui-workspace` may restore a blank
 * session before `dsh-acp-resume/dispatcher-preset` finishes registering
 * `acp-dispatcher`. `restoreBlank` catches `agent-preset/not-found` and reopens
 * the session under the Host default (`standard`), and Host `reuseSetup` then
 * appends `agent-preset/selected` for that default.
 *
 * This module reads the live Host session and preset registry to detect both:
 * 1. A diverged session whose recorded projection is `acp-dispatcher` while
 *    the live Agent runs another preset; and
 * 2. A session whose log history transitioned directly from `acp-dispatcher`
 *    (header or prior `agent-preset/selected`) to the Host default preset.
 *
 * Recovery delegates directly to DSH's own `agentPresets.select(agent, 'acp-dispatcher')`
 * (which only succeeds while the session is still blank) — never auto-switching.
 * @module dsh-acp-resume/preset-fallback
 */

import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/** Preset id published by `dsh-acp-resume/dispatcher-preset`. */
export const DISPATCHER_PRESET_ID = 'acp-dispatcher'

/** Wire DTO returned by `acpResume/presetStatus` and `acpResume/restoreDispatcher` (D60). */
export interface SessionPresetFallback {
  /** True when the session originally used `acp-dispatcher` but is currently running another preset. */
  readonly fallenBack: boolean
  /** The original/recorded preset id (`'acp-dispatcher'` when fallen back). */
  readonly recordedPreset?: string
  /** The preset the live Agent is currently composed with (e.g. `'standard'`). */
  readonly actualPreset?: string
  /** Whether `acp-dispatcher` is currently registered and healthy in the Host roster. */
  readonly dispatcherAvailable: boolean
  /** Whether the session is still blank and can be switched back in-place via `agentPresets.select`. */
  readonly canSwitch: boolean
}

/** Pure inputs for {@link detectPresetFallback}. */
export interface PresetFallbackInput {
  readonly headerPreset?: string
  readonly selectedPresets: readonly string[]
  readonly projectedPreset?: string
  readonly actualPreset?: string
  readonly defaultPreset?: string
  readonly dispatcherAvailable: boolean
  readonly blank: boolean
}

/**
 * Pure classification of whether a session fell back from `acp-dispatcher` to
 * another preset (typically the Host default during startup).
 */
export function detectPresetFallback(input: PresetFallbackInput): SessionPresetFallback {
  const { headerPreset, selectedPresets, projectedPreset, actualPreset, defaultPreset, dispatcherAvailable, blank } = input
  if (actualPreset === undefined || actualPreset === DISPATCHER_PRESET_ID) {
    return {
      fallenBack: false,
      ...(actualPreset === undefined ? {} : { actualPreset }),
      dispatcherAvailable,
      canSwitch: false,
    }
  }
  const canSwitch = blank && dispatcherAvailable
  // Case 1: projection still records acp-dispatcher, while the live Agent runs another preset.
  if (projectedPreset === DISPATCHER_PRESET_ID) {
    return {
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset,
      dispatcherAvailable,
      canSwitch,
    }
  }
  // Case 2: `restoreBlank` fell back to the Host default and `reuseSetup` appended `agent-preset/selected`
  // for that default right after a header or prior selection of `acp-dispatcher`.
  const history = [headerPreset, ...selectedPresets].filter((value): value is string => typeof value === 'string' && value !== '')
  const fellBackToDefault = (defaultPreset === undefined || actualPreset === defaultPreset)
    && history.length >= 2
    && history[history.length - 1] === actualPreset
    && history[history.length - 2] === DISPATCHER_PRESET_ID
  if (fellBackToDefault) {
    return {
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset,
      dispatcherAvailable,
      canSwitch,
    }
  }
  return {
    fallenBack: false,
    actualPreset,
    dispatcherAvailable,
    canSwitch: false,
  }
}

interface SessionEventLike {
  readonly type?: string
  readonly data?: { readonly agentPreset?: unknown }
}

interface LiveSessionLike {
  readonly header?: { readonly agentPreset?: string }
  snapshotEvents?(): readonly SessionEventLike[]
}

interface LiveAgentLike {
  readonly ctx: Context
  readonly session: LiveSessionLike
}

interface AgentsFace {
  get(sessionId: string): LiveAgentLike | undefined
  turnBoundaryOf?(session: LiveSessionLike): { readonly openTurnStartSeq: number | null; readonly lastTurn: number }
}

interface AgentPresetsFace {
  readonly defaultId?: string
  presetForSession(session: LiveSessionLike): string | null
  composedPreset(ctx: Context): string | undefined
  list(): Promise<readonly { readonly id: string; readonly broken?: string }[]>
  select(agent: LiveAgentLike, agentPreset: string): Promise<string>
}

function selectedPresetsOf(session: LiveSessionLike): string[] {
  const events = session.snapshotEvents?.()
  if (!Array.isArray(events)) return []
  const out: string[] = []
  for (const event of events) {
    if (event?.type === 'agent-preset/selected' && typeof event.data?.agentPreset === 'string') {
      out.push(event.data.agentPreset)
    }
  }
  return out
}

async function isDispatcherAvailable(presets: AgentPresetsFace): Promise<boolean> {
  try {
    const rows = await presets.list()
    return rows.some(row => row.id === DISPATCHER_PRESET_ID && row.broken === undefined)
  } catch {
    return false
  }
}

/**
 * Inspect one live DSH session for a startup-window Dispatcher fallback.
 * Returns `{ fallenBack: false, ... }` when the session is not live or preset
 * services are absent.
 */
export async function readSessionPresetFallback(ctx: Context, sessionId: string): Promise<SessionPresetFallback> {
  const agents = ctx.get('agents') as AgentsFace | undefined
  const presets = ctx.get('agentPresets') as AgentPresetsFace | undefined
  if (agents === undefined || presets === undefined) {
    return { fallenBack: false, dispatcherAvailable: false, canSwitch: false }
  }
  const agent = agents.get(sessionId)
  const dispatcherAvailable = await isDispatcherAvailable(presets)
  if (agent === undefined) {
    return { fallenBack: false, dispatcherAvailable, canSwitch: false }
  }
  const boundary = agents.turnBoundaryOf?.(agent.session)
  const blank = boundary === undefined ? false : boundary.openTurnStartSeq === null && boundary.lastTurn === 0
  return detectPresetFallback({
    headerPreset: agent.session.header?.agentPreset,
    selectedPresets: selectedPresetsOf(agent.session),
    projectedPreset: presets.presetForSession(agent.session) ?? undefined,
    actualPreset: presets.composedPreset(agent.ctx),
    defaultPreset: presets.defaultId,
    dispatcherAvailable,
    blank,
  })
}

/**
 * Switch a fallen-back blank session back to `acp-dispatcher` through DSH's own
 * `agentPresets.select(agent, 'acp-dispatcher')` API, then return the refreshed status.
 */
export async function restoreSessionDispatcherPreset(ctx: Context, sessionId: string): Promise<SessionPresetFallback> {
  const agents = ctx.get('agents') as AgentsFace | undefined
  const presets = ctx.get('agentPresets') as AgentPresetsFace | undefined
  if (agents === undefined || presets === undefined) {
    throw new RemoteError('gateway/bad-request', 'acp-resume: agent preset service is unavailable', {})
  }
  const agent = agents.get(sessionId)
  if (agent === undefined) {
    throw new RemoteError('gateway/bad-request', `acp-resume: session ${sessionId} is not active`, {})
  }
  try {
    await presets.select(agent, DISPATCHER_PRESET_ID)
  } catch (error: unknown) {
    throw new RemoteError(
      'gateway/bad-request',
      error instanceof Error ? error.message : 'could not switch back to ACP Dispatcher',
      {},
    )
  }
  return await readSessionPresetFallback(ctx, sessionId)
}
