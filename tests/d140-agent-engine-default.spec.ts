/**
 * D140 · Backend-Aware `agentEngine` Default & Probe/Spawn Argv Consistency (2.1.5):
 *
 * Root cause of colleague's `lingee-biz` cloud Bot failure (`exit code: 2` / `Unknown argument`):
 * `Config.backends.<id>.agentEngine` defaulted to `'v3'` (Kiro-only), so omitting `agentEngine`
 * on Lingee / agy / custom ACP backends silently appended `--agent-engine v3`.
 *
 * Mutations:
 *  1. User block `lingee-biz` omits `agentEngine` + matches Lingee preset -> spawn argv has NO `--agent-engine` (local & cloud variants).
 *  2. User block `kiro-work` omits `agentEngine` + matches Kiro (`kiro-cli`) -> spawn argv HAS `--agent-engine v3`.
 *  3. User block `lingee-v3` explicitly sets `agentEngine: 'v3'` -> honors user choice (spawn argv HAS `--agent-engine v3`).
 *  4. User block `my-custom` (custom ACP CLI) omits `agentEngine` -> spawn argv has NO `--agent-engine`.
 *  5. Readiness probe argv (non-`--version` handshake args) strictly equals spawn argv for the default variant across all four cases.
 *
 * @module dsh-acp-resume/tests/d140-agent-engine-default.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as acp from '../src/index.ts'
import { defaultAgentEngineFor } from '../src/backend-presets.ts'
import { AcpSessionPool } from '../src/pool.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function makeResolved(backends: Record<string, Record<string, unknown>>): acp.Config {
  const raw = acp.Config({
    command: 'kiro-cli',
    args: ['acp'],
    permission: 'allow',
    discoverBackends: false,
    backends,
  } as unknown as Record<string, unknown>) as unknown as acp.Config
  return raw
}

function fakeCtx(): Context {
  return {
    subprocess: { spawn: () => { throw new Error('unused') } },
    logger: { warn: () => {}, info: () => {}, debug: () => {}, error: () => {} },
  } as unknown as Context
}

describe('D140 · Backend-aware agentEngine default & probe/spawn argv consistency', () => {
  it('Mutations ①②③④: defaultAgentEngineFor gives v3 ONLY to kiro-cli and none to lingee, agy, codex, and custom backends', () => {
    expect(defaultAgentEngineFor('lingee-biz', '/opt/bin/lingee-cli', ['acp'])).toBe('none')
    expect(defaultAgentEngineFor('lingee-wrap', 'node', ['/opt/lingee-cli.js', 'acp'])).toBe('none')
    expect(defaultAgentEngineFor('kiro-work', '/Users/u/.local/bin/kiro-cli', ['acp'])).toBe('v3')
    expect(defaultAgentEngineFor('agy-alt', '/usr/local/bin/agy', ['acp'])).toBe('none')
    expect(defaultAgentEngineFor('codex-alt', 'codex', ['app-server'], 'codex')).toBe('none')
    expect(defaultAgentEngineFor('my-custom', '/opt/bin/opencode', ['acp'])).toBe('none')
  })

  it('Mutations ①②③④⑤: Config + backendSpecs + resolveSpawnSpec + readinessCandidates match across Lingee, Kiro, explicit v3, and custom ACP', () => {
    const dir = mkdtempSync(join(tmpdir(), 'd140-engine-'))
    dirs.push(dir)

    const parsed = makeResolved({
      // ① Lingee block omitting agentEngine (aliased id `lingee-biz`, not canonical `lingee-cli`)
      'lingee-biz': {
        command: '/opt/bin/lingee-cli',
        args: ['acp'],
        permission: 'allow',
      },
      // ①b Lingee via node wrapper script omitting agentEngine
      'lingee-node': {
        command: 'node',
        args: ['/opt/lib/lingee-cli.js', 'acp'],
        permission: 'allow',
      },
      // ② Kiro block omitting agentEngine
      'kiro-work': {
        command: '/usr/local/bin/kiro-cli',
        args: ['acp'],
        permission: 'allow',
      },
      // ③ Lingee block explicitly setting agentEngine: 'v3' -> honored
      'lingee-explicit-v3': {
        command: '/opt/bin/lingee-cli',
        args: ['acp'],
        agentEngine: 'v3',
        permission: 'allow',
      },
      // ④ Custom ACP backend omitting agentEngine
      'my-custom': {
        command: '/opt/bin/opencode',
        args: ['acp'],
        permission: 'allow',
      },
    })

    // Schema must NOT stamp 'v3' onto omitted backends.<id>.agentEngine
    expect(parsed.backends?.['lingee-biz']?.agentEngine).toBeUndefined()
    expect(parsed.backends?.['kiro-work']?.agentEngine).toBeUndefined()
    expect(parsed.backends?.['lingee-explicit-v3']?.agentEngine).toBe('v3')
    expect(parsed.backends?.['my-custom']?.agentEngine).toBeUndefined()

    const specs = acp.buildBackendSpecsForTest(fakeCtx(), parsed)
    const candidates = acp.buildReadinessCandidatesForTest(specs, parsed)
    const pool = new AcpSessionPool({
      specBase: specs.get('default')!.specBase,
      backends: specs,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })

    // Create Bots (including a Lingee cloud variant Bot!) to verify `pool.resolveSpawnSpec` too
    const botLingeeLocal = pool.createBot({ name: 'L-Local', purpose: 'p', backend: 'lingee-biz', variant: 'local', defaultCwd: dir })
    const botLingeeCloud = pool.createBot({ name: 'L-Cloud', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
    const botLingeeNode = pool.createBot({ name: 'L-Node', purpose: 'p', backend: 'lingee-node', variant: 'cloud', defaultCwd: dir })
    const botKiro = pool.createBot({ name: 'K-Work', purpose: 'p', backend: 'kiro-work', defaultCwd: dir })
    const botLingeeV3 = pool.createBot({ name: 'L-V3', purpose: 'p', backend: 'lingee-explicit-v3', variant: 'cloud', defaultCwd: dir })
    const botCustom = pool.createBot({ name: 'Custom', purpose: 'p', backend: 'my-custom', defaultCwd: dir })

    // Mutation ①: Lingee omitting agentEngine -> NO `--agent-engine` on local OR cloud (direct & node wrapper)
    expect(pool.resolveSpawnSpec({ backend: 'lingee-biz', botId: botLingeeLocal.id }).args).toEqual(['acp'])
    expect(pool.resolveSpawnSpec({ backend: 'lingee-biz', botId: botLingeeCloud.id }).args).toEqual(['acp', '--runtime', 'cloud'])
    expect(pool.resolveSpawnSpec({ backend: 'lingee-node', botId: botLingeeNode.id }).args).toEqual(['/opt/lib/lingee-cli.js', 'acp', '--runtime', 'cloud'])

    // Mutation ②: Kiro omitting agentEngine -> HAS `--agent-engine v3`
    expect(pool.resolveSpawnSpec({ backend: 'kiro-work', botId: botKiro.id }).args).toEqual(['acp', '--agent-engine', 'v3'])

    // Mutation ③: Explicit `agentEngine: 'v3'` on Lingee -> honored!
    expect(pool.resolveSpawnSpec({ backend: 'lingee-explicit-v3', botId: botLingeeV3.id }).args).toEqual(['acp', '--runtime', 'cloud', '--agent-engine', 'v3'])

    // Mutation ④: Custom ACP omitting agentEngine -> NO `--agent-engine`
    expect(pool.resolveSpawnSpec({ backend: 'my-custom', botId: botCustom.id }).args).toEqual(['acp'])

    // Mutation ⑤: Readiness probe args strictly match spawn args for default variant on every backend
    for (const id of ['lingee-biz', 'lingee-node', 'kiro-work', 'lingee-explicit-v3', 'my-custom']) {
      const candidate = candidates.find(c => c.id === id)
      expect(candidate).toBeDefined()
      const spawnArgs = pool.resolveSpawnSpec({ backend: id }).args
      expect(candidate!.args ?? []).toEqual(spawnArgs)
    }
  })
})
