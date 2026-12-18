/**
 * D163 Real Pool D161-B Reverify Fix (Node environment, real child process, ZERO mocks on probeChatOptions):
 *
 * - Observing model A (claude-opus-5.5, 5 levels, current: medium) MUST NOT lend model A's options or current value
 *   to uncached model B (claude-haiku, real levels: [low, high]).
 * - `chatOptions(chatId)` and `backendOptions('kiro-cli', 'claude-haiku')` are strictly aligned: BOTH return
 *   `effort: undefined, effortKnownForModel: false`.
 * - `setChatEffort(chatId, 'max')` is rejected before probing B.
 * - Real `pool.probeChatOptions(chatId)` spawns the real probe, discovers B's `[low, high]`, and afterwards
 *   `setChatEffort(chatId, 'high')` succeeds while `setChatEffort(chatId, 'max')` is still rejected.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSessionPool } from '../src/pool.js'
import { nodeSpawn } from './helpers/node-spawn.ts'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D163 · Real pool D161-B zero effort borrowing + real probeChatOptions', () => {
  it('never borrows model A effort/current onto uncached model B, aligns with backendOptions, and real probeChatOptions discovers B true levels', async () => {
    const dir = makeTempDir('d163-real-probe-')
    const mockAgent = join(dir, 'mock-kiro-per-model.mjs')
    writeFileSync(mockAgent, `#!${process.execPath}
import { createInterface } from 'node:readline'
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = m => process.stdout.write(JSON.stringify(m) + '\\n')
let seq = 0
const modelBySess = new Map()
const MODELS = [
  { value: 'claude-opus-5.5', name: 'claude-opus-5.5' },
  { value: 'claude-haiku', name: 'claude-haiku' },
]
function configFor(model) {
  const effortOptions = model === 'claude-haiku'
    ? [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
    : [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'xHigh' },
        { value: 'max', name: 'Max' },
      ]
  const currentEffort = model === 'claude-haiku' ? 'low' : 'medium'
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: MODELS },
    { id: 'effortLevel', name: 'Effort', category: 'thought_level', type: 'select', currentValue: currentEffort, options: effortOptions },
  ]
}
rl.on('line', line => {
  const s = line.trim(); if (!s) return
  const msg = JSON.parse(s)
  const { id, method, params } = msg
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {} } } } })
    return
  }
  if (method === 'session/new') {
    seq += 1
    const sid = 'sess-' + seq
    modelBySess.set(sid, 'claude-opus-5.5')
    send({ jsonrpc: '2.0', id, result: { sessionId: sid, configOptions: configFor('claude-opus-5.5') } })
    return
  }
  if (method === 'session/set_config_option') {
    const sid = params.sessionId
    if (params.configId === 'model') modelBySess.set(sid, params.value)
    send({ jsonrpc: '2.0', id, result: { configOptions: configFor(modelBySess.get(sid) || 'claude-opus-5.5') } })
    return
  }
  if (method === 'session/set_model') {
    const sid = params.sessionId
    modelBySess.set(sid, params.modelId)
    send({ jsonrpc: '2.0', id, result: { configOptions: configFor(params.modelId) } })
    return
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
})
`, { mode: 0o755 })

    const kiroSpecBase = {
      command: process.execPath,
      args: [mockAgent],
      permission: 'allow' as const,
      spawn: nodeSpawn,
    }
    const pool = new AcpSessionPool({
      specBase: kiroSpecBase,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      defaultBackend: 'kiro-cli',
      backends: new Map([['kiro-cli', { protocol: 'acp', specBase: kiroSpecBase, rawArgs: [mockAgent] }]]),
    })
    try {
      // Observe ONLY model A (claude-opus-5.5, 5 levels, current: medium)
      const started = await pool.start(dir, undefined, { backend: 'kiro-cli', direct: true })
      await pool.close(started.chatId)

      // D165 guard: Set effort='max' on model A before switching to uncached model B;
      // switching to B MUST clear the incompatible 'max' override instead of retaining it!
      await pool.setChatEffort(started.chatId, 'max')
      expect(pool.chatOptions(started.chatId).effort).toMatchObject({ current: 'max' })

      // Switch released chat to uncached model B (claude-haiku)
      await pool.setChatModel(started.chatId, 'claude-haiku')

      // Strictly aligned with backendOptions: BOTH return effort: undefined + effortKnownForModel: false (ZERO borrowing of A!)
      const chatOpts = pool.chatOptions(started.chatId)
      const backendOpts = pool.backendOptions('kiro-cli', 'claude-haiku')
      expect(backendOpts.effort).toBeUndefined()
      expect(backendOpts.effortKnownForModel).toBe(false)
      expect(chatOpts.effort).toBeUndefined()
      expect(chatOpts.effortKnownForModel).toBe(false)

      // Must reject setting model A's `max` onto unprobed model B!
      await expect(pool.setChatEffort(started.chatId, 'max')).rejects.toThrow()

      // Real pool on-demand probe (NO mock!) discovers B's real levels: [low, high], and stale 'max' was cleared!
      const probed = await pool.probeChatOptions(started.chatId)
      expect(probed.effortKnownForModel).toBe(true)
      expect(probed.effort).not.toBe('not-offered')
      expect(probed.effort && probed.effort !== 'not-offered' ? probed.effort.options.map(o => o.value) : []).toEqual(['low', 'high'])
      expect(probed.effort && probed.effort !== 'not-offered' ? probed.effort.current : undefined).toBe('low')
      expect((pool as unknown as { reconnectOverrides: Map<string, { effort?: string }> }).reconnectOverrides.get(started.chatId)?.effort).toBeUndefined()

      // Now `high` succeeds while `max` is still rejected!
      await pool.setChatEffort(started.chatId, 'high')
      await expect(pool.setChatEffort(started.chatId, 'max')).rejects.toThrow()
    } finally {
      await pool.disposeAll()
    }
  })
})
