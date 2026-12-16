/**
 * D123 H2 + User Decision #1 (Host):
 * 1. Unknown/custom ACP backends map to `effortKind: 'other'` with `effortLevelsFor('other') === []` (never Kiro 5 levels).
 * 2. `readSessionChoices` / `readAcpSettings` match standard ACP `category: 'model'` and `category: 'thought_level'`.
 * 3. `verifyBackend(..., { probeCatalog: true })` opens a minimal temporary session (`mcpServers: []`), captures `configOptions`,
 *    and immediately calls `session/delete`.
 * 4. `AcpSessionPool` persists observed choices to `backend-choices.json` so a reconstructed pool (simulated restart) loads them immediately.
 * 5. `BackendReadinessService` skips temp-session probe on startup when already cached, refreshes on `check({ refreshCatalog: true })`,
 *    and never probes auto-discovered (`configured: false`) backends.
 * 6. Backends WITHOUT `session/delete` never open a temp session; failures during temp `session/new` degrade silently to `ready`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodeSpawn } from './helpers/node-spawn.ts'
import { effortKindFor, effortLevelsFor, KIRO_EFFORT_LEVELS, AGY_EFFORT_LEVELS, validateBackendDefaultEffort } from '../src/settings-rules.ts'
import { readSessionChoices, readAcpSettings } from '../src/acp-reported-settings.ts'
import { verifyBackend } from '../src/backend-verification.ts'
import { BackendReadinessService } from '../src/backend-readiness.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpSessionSpec } from '../src/connection.ts'

const MOCK_SERVER = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const MOCK_ARGS = [MOCK_SERVER]

const LINGEE_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model level',
    category: 'model',
    type: 'select',
    currentValue: 'expert',
    options: [
      { value: 'auto', name: 'Auto' },
      { value: 'fast', name: 'Fast' },
      { value: 'expert', name: 'Expert' },
      { value: 'ultra', name: 'Ultra' },
      { value: 'glm-5.2', name: 'GLM-5.2' },
      { value: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
      { value: 'qwen-3.5', name: 'Qwen 3.5' },
      { value: 'kimi-k2.5', name: 'Kimi K2.5' },
      { value: 'minimax-m2.5', name: 'MiniMax M2.5' },
      { value: 'doubao-seed', name: 'Doubao Seed' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thought level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  },
]

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-h2-'))
  tempDirs.push(dir)
  return dir
}

function mockSpec(name: string, env: Record<string, string> = {}): BackendSpec {
  const specBase: Omit<AcpSessionSpec, 'cwd'> = {
    spawn: nodeSpawn,
    command: process.execPath,
    args: MOCK_ARGS,
    permission: 'reject',
    disposeGraceMs: 500,
    disposeEofGraceMs: 250,
    env: { ...process.env as Record<string, string>, ...env },
  }
  return { name, description: name, specBase }
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D123 H2 + Decision #1 (Host): options catalog, temp-session probe & persistence', () => {
  it('maps unknown/custom ACP commands to effortKind "other" with empty effortLevels (never Kiro 5 levels)', () => {
    expect(effortKindFor({ command: 'kiro-cli' })).toBe('kiro')
    expect(effortLevelsFor('kiro')).toEqual(KIRO_EFFORT_LEVELS)

    expect(effortKindFor({ command: 'agy' })).toBe('agy')
    expect(effortLevelsFor('agy')).toEqual(AGY_EFFORT_LEVELS)

    expect(effortKindFor({ protocol: 'codex', command: 'codex' })).toBe('codex')
    expect(effortLevelsFor('codex')).toBeUndefined()

    expect(effortKindFor({ command: 'lingee-cli' })).toBe('lingee')
    expect(effortKindFor({ command: '/usr/local/bin/custom-acp' })).toBe('other')
    expect(effortLevelsFor('other')).toEqual([])
    // Unknown backend with protocol-supplied effort value (e.g. 'default') is not rejected by static validator.
    expect(validateBackendDefaultEffort('lingee', 'default', 'other')).toBeUndefined()
  })

  it('recognizes standard ACP category "model" and "thought_level" even with non-default ids', () => {
    const reply = {
      configOptions: [
        { id: 'llm_tier', category: 'model', currentValue: 'expert', options: [{ value: 'fast', name: 'Fast' }, { value: 'expert', name: 'Expert' }] },
        { id: 'reasoning_mode', category: 'thought_level', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
      ],
    }
    const choices = readSessionChoices(reply)
    expect(choices?.model?.current).toBe('expert')
    expect(choices?.model?.options).toHaveLength(2)
    expect(choices?.effortId).toBe('reasoning_mode')
    expect(choices?.effort).toEqual({ current: 'default', options: [{ value: 'default', name: 'Default' }] })

    const reported = readAcpSettings(reply)
    expect(reported).toEqual({ model: 'expert', modelName: 'Expert', effort: 'default' })
  })

  it('probes temp session for configured ACP backend with session/delete, deletes it, persists choices across restarts, and respects cache vs refresh', async () => {
    const dir = makeTempDir()
    const deleteLog = join(dir, 'deletes.log')
    const mcpLog = join(dir, 'mcp.log')
    const spec = mockSpec('lingee', {
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
      MOCK_DELETE_FILE: deleteLog,
      MOCK_CAPTURE_MCP_FILE: mcpLog,
    })

    // 1. Probe with probeCatalog: true -> minimal session/new (mcpServers: []), captures 10 models + 1 effort, deletes temp session.
    const verification = await verifyBackend(spec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(verification.status).toBe('ready')
    expect(verification.choices?.model?.options).toHaveLength(10)
    expect(verification.choices?.model?.current).toBe('expert')
    expect(verification.choices?.effort).toEqual({
      current: 'default',
      options: [{ value: 'default', name: 'Default' }],
    })
    expect(existsSync(deleteLog)).toBe(true)
    expect(readFileSync(deleteLog, 'utf8')).toMatch(/^delete /m)
    expect(readFileSync(mcpLog, 'utf8')).toContain('"mcpServers":[]')

    // 2. Seed into Pool #1 -> persisted to backend-choices.json; Pool #2 (simulated restart) loads immediately!
    const registryPath = join(dir, 'registry.json')
    const backends = new Map<string, BackendSpec>([['lingee', spec]])
    const pool1 = new AcpSessionPool({
      specBase: spec.specBase,
      backends,
      registryPath,
      idleTimeoutMs: 60_000,
    })
    pools.push(pool1)
    expect(pool1.hasCachedBackendChoices('lingee')).toBe(false)
    pool1.seedBackendChoices('lingee', verification.choices!)
    expect(pool1.hasCachedBackendChoices('lingee')).toBe(true)
    expect(existsSync(join(dir, 'backend-choices.json'))).toBe(true)

    const pool2 = new AcpSessionPool({
      specBase: spec.specBase,
      backends,
      registryPath,
      idleTimeoutMs: 60_000,
    })
    pools.push(pool2)
    expect(pool2.hasCachedBackendChoices('lingee')).toBe(true)
    const optsAfterRestart = pool2.backendOptions('lingee')
    expect(optsAfterRestart.catalogKnown).toBe(true)
    expect(optsAfterRestart.model?.options).toHaveLength(10)
    expect(optsAfterRestart.effort).toEqual({
      current: 'default',
      options: [{ value: 'default', name: 'Default' }],
    })
    expect(optsAfterRestart.effortKind).toBe('other')
    expect(optsAfterRestart.effortLevels).toEqual([])

    // 3. BackendReadinessService skips temp-session probe on normal check() when cached, refreshes on check({ refreshCatalog: true }).
    const probeCatalogCalls: boolean[] = []
    const readiness = new BackendReadinessService({
      candidates: [{
        id: 'lingee',
        label: '灵基 CLI',
        command: process.execPath,
        args: MOCK_ARGS,
        env: {},
        kind: undefined,
        configured: true,
        effortKind: 'other',
      }],
      host: {
        resolveExecutable: async () => process.execPath,
        spawn: nodeSpawn,
      },
      hasCachedChoices: id => pool2.hasCachedBackendChoices(id),
      onChoicesObserved: (id, choices) => { pool2.seedBackendChoices(id, choices) },
      verify: async (_candidate, _exec, signal, opts) => {
        probeCatalogCalls.push(opts?.probeCatalog === true)
        return verifyBackend(spec, signal, undefined, { probeCatalog: opts?.probeCatalog === true })
      },
    })
    await readiness.check()
    expect(probeCatalogCalls).toEqual([false])
    await readiness.check({ refreshCatalog: true })
    expect(probeCatalogCalls).toEqual([false, true])
    readiness.dispose()
  })

  it('never opens temp session when session/delete is absent, and degrades silently to ready if temp session/new fails', async () => {
    const dir = makeTempDir()
    const mcpLogNoDelete = join(dir, 'mcp-no-delete.log')
    const specNoDelete = mockSpec('agy-like', {
      MOCK_NO_SESSION_DELETE: '1',
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
      MOCK_CAPTURE_MCP_FILE: mcpLogNoDelete,
    })
    const v1 = await verifyBackend(specNoDelete, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v1.status).toBe('ready')
    expect(v1.choices).toBeUndefined()
    expect(existsSync(mcpLogNoDelete)).toBe(false)

    // D141: Auth failure (`-32000`) during temp `session/new` surfaces as `login-required`
    // (previously swallowed as `ready`, letting unauthenticated backends fail only on Bot creation).
    const specAuthFail = mockSpec('lingee-unauthed', {
      MOCK_AUTH_REQUIRED: '1',
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
    })
    const v2 = await verifyBackend(specAuthFail, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v2.status).toBe('login-required')

    // Non-auth catalog probe failure (e.g. missing sessionId) still degrades silently to `ready`.
    const specNonAuthFail = mockSpec('lingee-non-auth-fail', {
      MOCK_MISSING_SESSION_ID: '1',
    })
    const v3 = await verifyBackend(specNonAuthFail, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v3.status).toBe('ready')
    expect(v3.choices).toBeUndefined()
  })
})
