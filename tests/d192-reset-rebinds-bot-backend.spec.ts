/**
 * @module D192 — `resetChatSession` rebinds the fresh session to the Bot's *current* backend.
 *
 * Bug (2.3.3, found while onboarding the release-manager Bot): `resetChatSession` refreshed only
 * `command`/`args` from `resolveSpawnSpec(current)` — and `current` is the *session entry*, whose
 * `backend` is frozen at creation. Switching a Bot's backend in Bot Settings (e.g. `agy` →
 * `agy-release`, which carries `GITHUB_TOKEN` in its `env`) therefore never reached the process:
 * "换新会话" produced a new session on the *old* backend, and the Bot kept running without the
 * credential. D119's comment promised "switching a Bot's launch variant takes effect on the next
 * fresh session"; backend switches deserve the same.
 *
 * Fix: resolve the spawn spec against the Bot's backend when the chat belongs to a Bot, so the
 * fresh session is spawned (and persisted) with the new backend name and its `env`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const dirs: string[] = []
const pools: AcpSessionPool[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.disposeAll()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One mock-server backend block, distinguishable by an extra arg and (optionally) env. */
function backend(name: string, marker: string, spawn: Spawn, env?: Record<string, string>, storePath: string): BackendSpec {
  const args = [mockServer, `--from=${marker}`]
  return {
    name,
    description: marker,
    specBase: { command: process.execPath, args, permission: 'allow', env: { MOCK_SESSION_STORE: storePath, ...(env ?? {}) }, disposeEofGraceMs: 250, disposeGraceMs: 250, spawn },
    rawArgs: args,
    agentEngine: 'none',
    modelSelect: 'flag',
  }
}

type Spawn = (spec: Parameters<typeof nodeSpawn>[0]) => ReturnType<typeof nodeSpawn>

/** Strip `--from=…` so the Node mock server only sees its own argv. */
function recordingSpawn(seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }>): Spawn {
  return (spec) => {
    seen.push({ argv: [...spec.argv], env: { ...spec.env } })
    return nodeSpawn({ ...spec, argv: [spec.argv[0]!, mockServer] })
  }
}

describe('D192: resetChatSession rebinds to the Bot\'s current backend', () => {
  it('switching a Bot\'s backend in settings takes effect on 换新会话: fresh session spawns with the new backend + its env and persists it', async () => {
    const dir = tempDir('d192-rebind-')
    const seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
    const spawn = recordingSpawn(seen)
    const storePath = join(dir, 'mock-sessions.json')
    const backends = new Map<string, BackendSpec>([
      ['agy', backend('agy', 'agy', spawn, undefined, storePath)],
      ['agy-release', backend('agy-release', 'agy-release', spawn, { GITHUB_TOKEN: 'ghp_test_release' }, storePath)],
    ])
    const pool = new AcpSessionPool({
      specBase: backends.get('agy')!.specBase,
      backends,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      defaultBackend: 'agy',
    })
    pools.push(pool)

    const bot = pool.createBot({ name: '发布员', purpose: '发版', backend: 'agy', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    expect(seen.at(-1)?.argv).toContain('--from=agy')
    expect(seen.at(-1)?.env.GITHUB_TOKEN).toBeUndefined()

    // User switches the Bot's backend in Bot Settings (the only writable path today).
    pool.updateBot(bot.id, { backend: 'agy-release' })
    // The session entry still names the OLD backend — frozen at creation; that is what D192 fixes on reset.
    expect(pool.chatInfo(started.chatId)?.backend).toBe('agy')

    await pool.resetChatSession(started.chatId)

    const countBefore = seen.length
    const reply = await pool.send(started.chatId, 'ping after reset')
    expect(reply.stopReason).toBe('completed')
    expect(seen.length).toBe(countBefore + 1)
    expect(seen.at(-1)?.argv).toContain('--from=agy-release')
    expect(seen.at(-1)?.env.GITHUB_TOKEN).toBe('ghp_test_release')

    const persisted = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as { sessions: Array<{ chatId: string; backend?: string; args: string[] }> }
    const rec = persisted.sessions.find(c => c.chatId === started.chatId)
    expect(rec?.backend).toBe('agy-release')
    expect(rec?.args).toContain('--from=agy-release')
  }, 60_000)

  it('D193 H1: a Bot created WITHOUT an explicit backend keeps the routed backend across reset (never drifts to the `default` constant)', async () => {
    const dir = tempDir('d192-no-backend-')
    const seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
    const spawn = recordingSpawn(seen)
    const storePath = join(dir, 'mock-sessions.json')
    // Top-level block is `default`; new-chat routing sends new chats to `agy` (prod: defaultBackend:'agy',
    // or the Kiro-missing fallback). The UI creates Bots with backend === undefined (the common case).
    const backends = new Map<string, BackendSpec>([
      ['default', backend('default', 'top', spawn, undefined, storePath)],
      ['agy', backend('agy', 'agy', spawn, undefined, storePath)],
      ['agy-release', backend('agy-release', 'agy-release', spawn, { GITHUB_TOKEN: 'ghp_test_release' }, storePath)],
    ])
    // Production routes new chats through `dispatch.route` (defaultBackend / Kiro-missing fallback);
    // model that: an unset backend resolves to `agy`, never to the top-level `default` block.
    const dispatch = { route: (backend?: string) => ({ backend: backend ?? 'agy' }) }
    const pool = new AcpSessionPool({ specBase: backends.get('default')!.specBase, backends, registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, defaultBackend: 'agy', dispatch })
    pools.push(pool)
    const bot = pool.createBot({ name: '未选后端', purpose: 'x', defaultCwd: dir })
    expect(pool.getBot(bot.id)?.backend).toBeUndefined()
    const started = await pool.startBotChat(bot.id)
    expect(pool.chatInfo(started.chatId)?.backend).toBe('agy')
    expect(seen.at(-1)?.argv).toContain('--from=agy')

    await pool.resetChatSession(started.chatId)
    const reply = await pool.send(started.chatId, 'ping after reset')
    expect(reply.stopReason).toBe('completed')
    // Still on the routed backend — not `default`, not `defaultBackend` re-resolved, just unchanged.
    expect(pool.chatInfo(started.chatId)?.backend).toBe('agy')
    expect(seen.at(-1)?.argv).toContain('--from=agy')
    const persisted = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as { sessions: Array<{ chatId: string; backend?: string; args: string[] }> }
    const rec = persisted.sessions.find(c => c.chatId === started.chatId)
    expect(rec?.backend).toBe('agy')
    expect(rec?.args).toContain('--from=agy')
  }, 60_000)

  it('D193 M1: 「切回默认」(updateBot backend:null) is a real switch — pre-reset send is refused, post-reset runs on the new-chat default with NO leftover env', async () => {
    const dir = tempDir('d192-back-to-default-')
    const seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
    const spawn = recordingSpawn(seen)
    const storePath = join(dir, 'mock-sessions.json')
    const backends = new Map<string, BackendSpec>([
      ['default', backend('default', 'top', spawn, undefined, storePath)],
      ['agy-release', backend('agy-release', 'agy-release', spawn, { GITHUB_TOKEN: 'ghp_test_release' }, storePath)],
    ])
    const dispatch = { route: (backend?: string) => ({ backend: backend ?? 'default' }), newChatDefault: () => 'default' }
    const pool = new AcpSessionPool({ specBase: backends.get('default')!.specBase, backends, registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, defaultBackend: 'default', dispatch })
    pools.push(pool)
    const bot = pool.createBot({ name: '发布员', purpose: '发版', backend: 'agy-release', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    expect(seen.at(-1)?.env.GITHUB_TOKEN).toBe('ghp_test_release')

    // User picks 「默认」 in Bot Settings.
    pool.updateBot(bot.id, { backend: null })
    expect(pool.getBot(bot.id)?.backend).toBeUndefined()

    // The saved session still belongs to the credential-carrying block: refuse, never run it with the old env.
    await expect(pool.send(started.chatId, 'ping before reset')).rejects.toThrow(/换新会话/)
    expect(seen.filter(s => s.env.GITHUB_TOKEN === 'ghp_test_release')).toHaveLength(1)

    await pool.resetChatSession(started.chatId)
    const reply = await pool.send(started.chatId, 'ping after reset')
    expect(reply.stopReason).toBe('completed')
    expect(seen.at(-1)?.argv).toContain('--from=top')
    expect(seen.at(-1)?.env.GITHUB_TOKEN).toBeUndefined()
    expect(pool.chatInfo(started.chatId)?.backend).toBe('default')
  }, 60_000)

  it('a 1.x chat with no Bot keeps its own backend across reset (nothing to follow)', async () => {
    const dir = tempDir('d192-legacy-')
    const seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
    const spawn = recordingSpawn(seen)
    const storePath = join(dir, 'mock-sessions.json')
    const backends = new Map<string, BackendSpec>([
      ['agy', backend('agy', 'agy', spawn, undefined, storePath)],
      ['agy-release', backend('agy-release', 'agy-release', spawn, undefined, storePath)],
    ])
    const pool = new AcpSessionPool({ specBase: backends.get('agy')!.specBase, backends, registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, defaultBackend: 'agy' })
    pools.push(pool)
    const { chatId } = await pool.start(dir, undefined, { backend: 'agy' })
    await pool.send(chatId, 'warm')
    await pool.resetChatSession(chatId)
    await pool.send(chatId, 'after reset')
    expect(seen.at(-1)?.argv).toContain('--from=agy')
    const persisted = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as { sessions: Array<{ chatId: string; backend?: string }> }
    expect(persisted.sessions.find(c => c.chatId === chatId)?.backend).toBe('agy')
  }, 60_000)

  it('guard: the Bot-settings path can never point a Bot at a backend config does not define', () => {
    const dir = tempDir('d192-guard-')
    const spawn = recordingSpawn([])
    const storePath = join(dir, 'mock-sessions.json')
    const backends = new Map<string, BackendSpec>([['agy', backend('agy', 'agy', spawn, undefined, storePath)]])
    const pool = new AcpSessionPool({ specBase: backends.get('agy')!.specBase, backends, registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, defaultBackend: 'agy' })
    pools.push(pool)
    const bot = pool.createBot({ name: '孤儿', purpose: 'x', backend: 'agy', defaultCwd: dir })
    expect(() => pool.updateBot(bot.id, { backend: 'nope' })).toThrow(/unknown backend nope/)
    expect(pool.getBot(bot.id)?.backend).toBe('agy')
  })
  it('a backend switch that differs ONLY by env (same command/args — the real 发布员 agy → agy-release case) is still caught before reset and lands after', async () => {
    const dir = tempDir('d192-env-only-')
    const seen: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
    const spawn = recordingSpawn(seen)
    const storePath = join(dir, 'mock-sessions.json')
    // Identical command/args; only env differs. `assertSameAgent` compares command/args, so without D192
    // a post-switch send would quietly keep running the OLD session with the OLD environment.
    const backends = new Map<string, BackendSpec>([
      ['agy', backend('agy', 'same', spawn, undefined, storePath)],
      ['agy-release', backend('agy-release', 'same', spawn, { GITHUB_TOKEN: 'ghp_test_release' }, storePath)],
    ])
    const pool = new AcpSessionPool({ specBase: backends.get('agy')!.specBase, backends, registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, defaultBackend: 'agy' })
    pools.push(pool)
    const bot = pool.createBot({ name: '发布员', purpose: '发版', backend: 'agy', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    pool.updateBot(bot.id, { backend: 'agy-release' })

    // Warm: refused with the 换新会话 guidance, never silently old-env.
    await expect(pool.send(started.chatId, 'ping before reset')).rejects.toThrow(/换新会话/)
    // Cold: same.
    await pool.close(started.chatId)
    await expect(pool.send(started.chatId, 'ping cold')).rejects.toThrow(/换新会话/)

    await pool.resetChatSession(started.chatId)
    const reply = await pool.send(started.chatId, 'ping after reset')
    expect(reply.stopReason).toBe('completed')
    expect(seen.at(-1)?.env.GITHUB_TOKEN).toBe('ghp_test_release')
    expect(pool.chatInfo(started.chatId)?.backend).toBe('agy-release')
  }, 60_000)

  // A Bot whose backend block vanished from cordis.yml *after* a legitimate switch cannot be produced
  // through the public API (updateBot validates first) — it needs a registry rewrite + pool rebuild.
  // `resetChatSession` then throws `unavailable backend <name>` from resolveSpawnSpec *before* the upsert,
  // so the old entry survives; that path is covered by the isolated-DSH check, not here.
})
