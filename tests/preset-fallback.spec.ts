/**
 * Startup-window Dispatcher preset fallback detection & one-click recovery (D60):
 * - pure classification over recorded/log preset vs live composed preset;
 * - real rc.5 AgentPresetRegistry + AcpResumePanelService integration
 *   (`presetStatus` detects fallback, `restoreDispatcher` invokes DSH's own
 *   `agentPresets.select(agent, 'acp-dispatcher')` and clears the warning);
 * - browser `ChatsSource` piggybacking `acpResume/presetStatus` and calling
 *   `acpResume/restoreDispatcher` without extra timers.
 * @module dsh-acp-resume/tests/preset-fallback.spec
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { EntryTree, Group } from '@deepseek-ai/cordis-plugin-loader'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import * as Persona from '@deepseek-ai/dsh-persona'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as dispatcher from '../src/dispatcher-preset.ts'
import {
  DISPATCHER_PRESET_ID,
  detectPresetFallback,
  readSessionPresetFallback,
  restoreSessionDispatcherPreset,
} from '../src/preset-fallback.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { ChatsSource, IDLE_POLL_INTERVAL_MS, POLL_INTERVAL_MS, type PanelRpc, type PanelRpcResult } from '../src/client/chats-source.ts'
import { presetFallbackEqual } from '../src/client/snapshot-equal.ts'
import type { AcpSessionPool } from '../src/pool.ts'

describe('detectPresetFallback (D60 pure rules)', () => {
  it('flags diverged recorded=acp-dispatcher vs actual=standard as fallenBack and switchable when blank', () => {
    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: [],
      projectedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    })).toEqual({
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: true,
      canSwitch: true,
    })
  })

  it('flags restoreBlank -> reuseSetup fallback where Host appended agent-preset/selected for the default preset', () => {
    // Header was acp-dispatcher, restoreBlank fell back to standard -> reuseSetup logged selected=standard.
    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: ['standard'],
      projectedPreset: 'standard',
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    })).toEqual({
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: true,
      canSwitch: true,
    })
    // Blank started as standard, user chose acp-dispatcher, then restoreBlank fell back to standard.
    expect(detectPresetFallback({
      headerPreset: 'standard',
      selectedPresets: [DISPATCHER_PRESET_ID, 'standard'],
      projectedPreset: 'standard',
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    }).fallenBack).toBe(true)
  })

  it('does NOT flag when actual preset matches acp-dispatcher, when never Dispatcher, or when intentionally switched to a non-default preset', () => {
    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: [],
      projectedPreset: DISPATCHER_PRESET_ID,
      actualPreset: DISPATCHER_PRESET_ID,
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    })).toEqual({
      fallenBack: false,
      actualPreset: DISPATCHER_PRESET_ID,
      dispatcherAvailable: true,
      canSwitch: false,
    })

    expect(detectPresetFallback({
      headerPreset: undefined,
      selectedPresets: [],
      projectedPreset: undefined,
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    }).fallenBack).toBe(false)

    expect(detectPresetFallback({
      headerPreset: 'standard',
      selectedPresets: [],
      projectedPreset: 'standard',
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    }).fallenBack).toBe(false)

    // User deliberately switched blank Dispatcher session to another named preset (not default).
    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: ['cordis'],
      projectedPreset: 'cordis',
      actualPreset: 'cordis',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: true,
    }).fallenBack).toBe(false)
  })

  it('reports canSwitch=false when the session already started turns or when acp-dispatcher is unavailable', () => {
    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: ['standard'],
      projectedPreset: 'standard',
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: true,
      blank: false,
    })).toMatchObject({ fallenBack: true, canSwitch: false })

    expect(detectPresetFallback({
      headerPreset: DISPATCHER_PRESET_ID,
      selectedPresets: ['standard'],
      projectedPreset: 'standard',
      actualPreset: 'standard',
      defaultPreset: 'standard',
      dispatcherAvailable: false,
      blank: true,
    })).toMatchObject({ fallenBack: true, dispatcherAvailable: false, canSwitch: false })
  })
})

describe('real rc.5 AgentPresetRegistry + AcpResumePanelService fallback recovery (D60)', () => {
  const cleanups: Array<() => Promise<void> | void> = []
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  it('detects startup fallback on a real rc.5 session and switches back via DSH agentPresets.select', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-d60-'))
    const ctx = new Context()
    const origImport = EntryTree.prototype.import
    EntryTree.prototype.import = function (name, stack) {
      if (name === '@deepseek-ai/dsh-persona') return Persona
      if (name.startsWith('@deepseek-ai/dsh-')) return { apply() {} }
      return origImport.call(this, name, stack)
    }
    cleanups.push(async () => {
      EntryTree.prototype.import = origImport
      try { await ctx.fiber.dispose() } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    ctx.baseUrl = pathToFileURL(dir + '/').href
    await ctx.plugin(Loader)
    ctx.loader.builtins.group = Group
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await mountAgentLoopTestHarness(ctx)
    await ctx.plugin(AgentPresetRegistry, { default: 'standard' })
    await ctx.plugin(AgentPreset, { id: 'standard', name: 'Standard', plugins: [] })

    // Simulate startup window: session recorded acp-dispatcher, restoreBlank fell back to standard.
    const sessionId = SessionId('d60-blank-session')
    const { agent } = await ctx.agents.create({
      sessionId,
      meta: { cwd: dir, agentPreset: DISPATCHER_PRESET_ID },
      setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, 'standard') },
    })
    agent.session.append('agent-preset/selected', { agentPreset: 'standard' })

    // Before dispatcher plugin finishes registering: detected as fallen back, cannot switch yet.
    expect(await readSessionPresetFallback(ctx, sessionId)).toEqual({
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: false,
      canSwitch: false,
    })

    // Plugin finishes registering acp-dispatcher.
    await ctx.plugin(dispatcher, {})

    const dummyPool = { listChats: () => [] } as unknown as AcpSessionPool
    const panel = new AcpResumePanelService(ctx, dummyPool)

    // Panel Remote reports fallenBack + canSwitch: true.
    expect(await panel.presetStatus(sessionId)).toEqual({
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: true,
      canSwitch: true,
    })

    // One-click switch invokes DSH's own agentPresets.select(agent, 'acp-dispatcher').
    const selectSpy = vi.spyOn(ctx.agentPresets, 'select')
    const after = await panel.restoreDispatcher(sessionId)
    expect(selectSpy).toHaveBeenCalledExactlyOnceWith(agent, DISPATCHER_PRESET_ID)
    expect(after).toEqual({
      fallenBack: false,
      actualPreset: DISPATCHER_PRESET_ID,
      dispatcherAvailable: true,
      canSwitch: false,
    })
    expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe(DISPATCHER_PRESET_ID)
    expect(ctx.agentPresets.presetForSession(agent.session)).toBe(DISPATCHER_PRESET_ID)
    expect(await restoreSessionDispatcherPreset(ctx, sessionId)).toMatchObject({ fallenBack: false })
  })
})

describe('ChatsSource preset fallback RPC wiring (D60)', () => {
  afterEach(() => { vi.useRealTimers() })

  it('fetches presetStatus on session poll, clears warning immediately after restoreDispatcher, and degrades silently on legacy hosts', async () => {
    vi.useFakeTimers()
    let status = {
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: true,
      canSwitch: true,
    }
    const calls: string[] = []
    const rpc: PanelRpc = {
      call: vi.fn(async (_ch, endpoint): Promise<PanelRpcResult> => {
        calls.push(endpoint)
        if (endpoint === 'acpResume/list' || endpoint === 'acpResume/usage') return { ok: true, value: [] }
        if (endpoint === 'acpResume/teamState') return { ok: true, value: { teams: [], definedRoles: [] } }
        if (endpoint === 'acpResume/presetStatus') return { ok: true, value: status }
        if (endpoint === 'acpResume/restoreDispatcher') {
          status = { ...status, fallenBack: false, actualPreset: DISPATCHER_PRESET_ID, canSwitch: false }
          return { ok: true, value: status }
        }
        return { ok: true, value: null }
      }),
    }
    const source = new ChatsSource(rpc, () => 1_000, POLL_INTERVAL_MS, IDLE_POLL_INTERVAL_MS)
    const view = source.forSession('sess-1')
    const stop = view.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(view.getSnapshot().presetFallback).toEqual({
      fallenBack: true,
      recordedPreset: DISPATCHER_PRESET_ID,
      actualPreset: 'standard',
      dispatcherAvailable: true,
      canSwitch: true,
    })

    await source.restoreDispatcher('sess-1')
    expect(calls).toContain('acpResume/restoreDispatcher')
    expect(view.getSnapshot().presetFallback?.fallenBack).toBe(false)
    expect(presetFallbackEqual(view.getSnapshot().presetFallback, { ...status })).toBe(true)
    stop()
    source.dispose()

    // Legacy host without presetStatus stops probing after first invocation-unavailable.
    const legacyCalls: string[] = []
    const legacyRpc: PanelRpc = {
      call: vi.fn(async (_ch, endpoint): Promise<PanelRpcResult> => {
        legacyCalls.push(endpoint)
        if (endpoint === 'acpResume/presetStatus') {
          return { ok: false, error: { code: 'gateway/invocation-unavailable', message: 'missing' } }
        }
        if (endpoint === 'acpResume/teamState') return { ok: true, value: { teams: [], definedRoles: [] } }
        return { ok: true, value: [] }
      }),
    }
    const legacySource = new ChatsSource(legacyRpc, () => 1_000, POLL_INTERVAL_MS, IDLE_POLL_INTERVAL_MS)
    const legacyView = legacySource.forSession('sess-old')
    const stopLegacy = legacyView.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(legacyCalls.filter(c => c === 'acpResume/presetStatus')).toHaveLength(1)
    expect(legacyView.getSnapshot().presetFallback).toBeUndefined()
    stopLegacy()
    legacySource.dispose()
  })
})
