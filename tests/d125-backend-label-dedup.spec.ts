/**
 * 2.1.1 Multi-instance CLI display-name disambiguation + auto-discovery deduplication (generic, zero CLI-specific UI hacks):
 * - Mutation ①: backend id === preset id (`lingee-cli`) -> `'灵基 CLI'` (no parenthesized id)
 * - Mutation ②: backend id !== preset id (`lingee-prod`) -> `'灵基 CLI (lingee-prod)'`
 * - Mutation ③: explicit user `label` always wins over preset / disambiguated label
 * - Mutation ④: same CLI explicitly configured + `discoverBackends: true` -> auto-discovered duplicate is skipped (only 1 candidate)
 * - Mutation ⑤: aliased `kiro-cli` (`kiro-work`) -> `'Kiro CLI (kiro-work)'` (proves generic rule across all preset/built-in CLIs)
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveBackendDisplayLabel } from '../src/backend-presets.ts'
import * as acp from '../src/index.ts'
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
    if (cmd.startsWith('/missing/') || cmd === 'codex' || cmd === 'agy' || cmd === 'kiro-cli') {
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

describe('2.1.1 Multi-instance CLI display-name disambiguation & auto-discovery dedup', () => {
  it('mutations ① ② ③ ⑤: resolveBackendDisplayLabel distinguishes aliases generically while honoring explicit label and canonical ids', () => {
    // ① id === preset id -> no parens
    expect(resolveBackendDisplayLabel({ id: 'lingee-cli', command: '/usr/local/bin/lingee-cli' })).toBe('灵基 CLI')
    expect(resolveBackendDisplayLabel({ id: 'lingee-cli', command: 'node', args: ['/pkg/lingee-cli.js', 'acp'] })).toBe('灵基 CLI')

    // ② id !== preset id -> `{preset label} ({id})`
    expect(resolveBackendDisplayLabel({ id: 'lingee-prod', command: '/usr/local/bin/lingee-cli' })).toBe('灵基 CLI (lingee-prod)')
    expect(resolveBackendDisplayLabel({ id: 'lingee-biz', command: 'node', args: ['/pkg/lingee-cli.js', 'acp'] })).toBe('灵基 CLI (lingee-biz)')

    // ③ explicit user label always wins
    expect(resolveBackendDisplayLabel({ id: 'lingee-prod', command: '/usr/local/bin/lingee-cli', configuredLabel: '生产环境灵基' })).toBe('生产环境灵基')
    expect(resolveBackendDisplayLabel({ id: 'kiro-work', command: 'kiro-cli', configuredLabel: '工作区 Kiro' })).toBe('工作区 Kiro')

    // ⑤ generic across ALL preset/built-in CLIs: kiro / agy / codex
    expect(resolveBackendDisplayLabel({ id: 'default', command: 'kiro-cli' })).toBe('Kiro CLI')
    expect(resolveBackendDisplayLabel({ id: 'kiro', command: 'kiro-cli' })).toBe('Kiro CLI')
    expect(resolveBackendDisplayLabel({ id: 'kiro-work', command: '/usr/local/bin/kiro-cli' })).toBe('Kiro CLI (kiro-work)')
    expect(resolveBackendDisplayLabel({ id: 'agy', command: 'agy' })).toBe('Antigravity CLI (agy)')
    expect(resolveBackendDisplayLabel({ id: 'agy-work', command: '/usr/local/bin/agy' })).toBe('Antigravity CLI (agy) (agy-work)')
    expect(resolveBackendDisplayLabel({ id: 'codex', command: 'codex' })).toBe('Codex')
    expect(resolveBackendDisplayLabel({ id: 'codex-prod', command: 'codex' })).toBe('Codex (codex-prod)')

    // Unknown custom CLI -> undefined (falls back to handshake title or Custom ACP)
    expect(resolveBackendDisplayLabel({ id: 'my-bot', command: '/opt/bin/my-agent' })).toBeUndefined()
  })

  it('mutations ①–⑤ (host integration): two lingee blocks + aliased kiro + discoverBackends=true produce distinct labels and zero auto-discovery duplicates', async () => {
    const dir = tempDir('d125-multi-cli-')
    const registryPath = join(dir, 'registry.json')
    const ctx = await makePluginHost()
    const fiber = await ctx.plugin(acp, {
      probeTimeoutMs: 2_000,
      command: process.execPath,
      args: [mockServer],
      agentEngine: 'none',
      discoverBackends: true,
      registryPath,
      backends: {
        'lingee-cli': {
          command: '/missing/lingee-cli',
          args: ['acp'],
          agentEngine: 'none',
          permission: 'reject',
        },
        'lingee-prod': {
          command: '/missing/lingee-cli',
          args: ['acp'],
          agentEngine: 'none',
          permission: 'reject',
        },
        'lingee-custom': {
          command: '/missing/lingee-cli',
          args: ['acp'],
          agentEngine: 'none',
          permission: 'reject',
          label: '自定灵基',
        },
        'kiro-work': {
          command: '/missing/kiro-cli',
          args: ['acp'],
          agentEngine: 'v3',
          permission: 'reject',
        },
      },
    })
    cleanups.push(() => fiber.dispose())
    await until(() => ctx.get(PANEL_SERVICE_KEY) !== undefined, 'panel registration')
    const panel = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
    await until(() => !panel.backends().checking, 'backend probe')

    const { backends } = panel.backends()
    expect(backends.find(b => b.id === 'lingee-cli')?.label).toBe('灵基 CLI')
    expect(backends.find(b => b.id === 'lingee-prod')?.label).toBe('灵基 CLI (lingee-prod)')
    expect(backends.find(b => b.id === 'lingee-custom')?.label).toBe('自定灵基')
    expect(backends.find(b => b.id === 'kiro-work')?.label).toBe('Kiro CLI (kiro-work)')

    // Mutation ④: Because `kiro-work` explicitly configured `kiro-cli`, auto-discovered `kiro` MUST NOT be added!
    const kiroRows = backends.filter(b => b.id === 'kiro' || b.id === 'detected-kiro' || b.id === 'kiro-work')
    expect(kiroRows.map(b => b.id)).toEqual(['kiro-work'])
  })
})
