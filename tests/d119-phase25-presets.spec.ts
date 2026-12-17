/**
 * D119 Phase 2.5: Out-of-the-box factory presets (`src/backend-presets.ts`).
 * Verifies all 5 mutations: zero-config `lingee-cli`, basename / node-script fallback,
 * user-override (no merge), built-ins unaffected, and `local.args === []` legacy compatibility.
 * @module
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKEND_PRESETS, presetFor, presetIdFor } from '../src/backend-presets.ts'
import * as acp from '../src/index.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { PANEL_SERVICE_KEY, type AcpResumePanelService } from '../src/panel.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const dirs: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

class StubTools extends Service {
  constructor(ctx: Context) { super(ctx, 'tools') }
  register(): () => void { return () => {} }
}

class StubSubagents extends Service {
  constructor(ctx: Context) { super(ctx, 'subagents') }
  registerProvider(): () => void { return () => {} }
}

class StubSubprocess extends Service {
  constructor(ctx: Context) { super(ctx, 'subprocess') }
  async resolveExecutable(cmd: string): Promise<string> {
    if (cmd.startsWith('/opt/bin/')) {
      throw Object.assign(new Error(`ENOENT: ${cmd}`), { code: 'ENOENT' })
    }
    return cmd
  }
  spawn = nodeSpawn
}

async function makePluginHost(): Promise<Context> {
  const ctx = new Context()
  Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }), configurable: true })
  await ctx.plugin(StubSubagents)
  await ctx.plugin(StubSubprocess)
  await ctx.plugin(StubTools)
  return ctx
}

async function until(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (predicate()) return
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('D119 Phase 2.5: Factory backend presets (src/backend-presets.ts)', () => {
  it('mutations #1, #2, #4: resolves lingee-cli by id, command basename, or node script stem; returns {} for agy/kiro-cli/codex', () => {
    // #1: exact id `lingee-cli`
    const byId = presetFor('lingee-cli', '/usr/local/bin/something')
    expect(byId.label).toBe('灵基 CLI')
    expect(byId.variants?.map(v => ({ id: v.id, label: v.label, args: v.args, default: v.default }))).toEqual([
      { id: 'local', label: '本地模式', args: [], default: true },
      { id: 'edge', label: '端云模式', args: ['--runtime', 'edge'], default: undefined },
      { id: 'cloud', label: '云端模式', args: ['--runtime', 'cloud'], default: undefined },
    ])

    // #2a: custom id `lingee` with command ending in `lingee-cli.js`
    expect(presetIdFor('lingee', '/opt/pkg/bin/lingee-cli.js')).toBe('lingee-cli')
    expect(presetFor('lingee', '/opt/pkg/bin/lingee-cli.js').label).toBe('灵基 CLI')

    // #2b: custom id `lingee` launched via `node .../lingee-cli.js acp` (real user profile shape)
    expect(presetIdFor('lingee', '/mise/node/24.18.0/bin/node', ['/mise/lib/node_modules/@kwork/lingee-cli/bin/lingee-cli.js', 'acp'])).toBe('lingee-cli')
    expect(presetFor('lingee', '/mise/node/24.18.0/bin/node', ['/mise/lib/node_modules/@kwork/lingee-cli/bin/lingee-cli.js', 'acp']).variants).toHaveLength(3)

    // #4: built-ins & unknown custom backends get no preset
    expect(presetFor('agy', '/usr/local/bin/agy')).toEqual({})
    expect(presetFor('kiro', '/usr/local/bin/kiro-cli')).toEqual({})
    expect(presetFor('codex', 'codex')).toEqual({})
    expect(presetFor('custom-agent', '/opt/bin/my-agent')).toEqual({})
  })

  it('mutations #1 & #3: zero-config lingee-cli gets preset label + variants in panel.backends(); explicit user label/variants override completely (no merge)', async () => {
    const dir = tempDir('d119-p25-host-')
    const registryPath = join(dir, 'registry.json')
    const ctx = await makePluginHost()
    const fiber = await ctx.plugin(acp, {
      probeTimeoutMs: 2_000,
      command: process.execPath,
      args: [mockServer],
      agentEngine: 'none',
      discoverBackends: false,
      registryPath,
      backends: {
        // #1: Zero label, zero variants -> preset applies (`灵基 CLI` + `[local, edge]`), beating handshake title.
        'lingee-cli': {
          command: process.execPath,
          args: [mockServer],
          agentEngine: 'none',
          permission: 'reject',
          env: { MOCK_AGENT_INFO: JSON.stringify({ name: 'lingee-cli', title: 'Lingee CLI', version: '0.2.6' }) },
        },
        // #3: Explicit user label + variants -> completely overrides preset (no preset local/edge merged in).
        lingee_override: {
          command: '/opt/bin/lingee-cli.js',
          args: [mockServer],
          agentEngine: 'none',
          permission: 'reject',
          label: '我的灵基',
          variants: [
            { id: 'only-one', label: '单档', args: ['--custom'] },
          ],
        },
      },
    })
    cleanups.push(() => fiber.dispose())
    await until(() => ctx.get(PANEL_SERVICE_KEY) !== undefined, 'panel registration')
    const panel = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
    await until(() => !panel.backends().checking, 'backend probe')

    const snap = panel.backends()
    const presetRow = snap.backends.find(b => b.id === 'lingee-cli')
    expect(presetRow?.label).toBe('灵基 CLI')
    expect(presetRow?.readiness).toBe('ready')
    expect(presetRow?.variants?.map(v => v.id)).toEqual(['local', 'edge', 'cloud'])
    expect(presetRow?.variants?.[0]?.label).toBe('本地模式')
    expect(presetRow?.variants?.[1]?.label).toBe('端云模式')
    expect(presetRow?.variants?.[2]?.label).toBe('云端模式')

    const overrideRow = snap.backends.find(b => b.id === 'lingee_override')
    expect(overrideRow?.label).toBe('我的灵基')
    expect(overrideRow?.variants?.map(v => v.id)).toEqual(['only-one'])
  })

  it('mutation #5: preset local.args is empty [], so local Bot chats persist args without --runtime', async () => {
    const dir = tempDir('d119-p25-local-args-')
    const registryPath = join(dir, 'registry.json')
    const preset = BACKEND_PRESETS['lingee-cli']!
    expect(preset.variants[0]?.id).toBe('local')
    expect(preset.variants[0]?.args).toEqual([])

    const specBase = {
      command: process.execPath,
      args: [mockServer],
      permission: 'reject' as const,
      env: { MOCK_SESSION_STORE: join(dir, 'sessions.json') },
      disposeEofGraceMs: 250,
      disposeGraceMs: 250,
      spawn: nodeSpawn,
    }
    const spec: BackendSpec = {
      name: 'lingee-cli',
      description: 'lingee',
      specBase,
      rawArgs: [mockServer],
      agentEngine: 'none',
      variants: preset.variants,
    }
    const pool = new AcpSessionPool({
      specBase,
      backends: new Map([['lingee-cli', spec]]),
      registryPath,
      idleTimeoutMs: 60_000,
    })
    cleanups.push(() => pool.disposeAll())

    const bot = pool.createBot({ name: '灵基默认', purpose: '测试', backend: 'lingee-cli', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as { sessions: Array<{ chatId: string; args: string[] }> }
    const saved = persisted.sessions.find(s => s.chatId === started.chatId)
    expect(saved?.args).toEqual([mockServer])
    expect(saved?.args).not.toContain('--runtime')
  })
})
