/**
 * D171 · steer capability: configuration first, one probe for the truly unknown (host side, real mock children).
 *
 * D169 queued every busy target whose steer capability was not recognised. That also caught backends that
 * implement `_session/steer` under another name (`kiro`, a custom ACP command, `node lingee-cli.js`), so plain
 * text that used to steer was queued. These cases pin the corrected contract:
 * - ① a Kiro alias (`kiro`) steers plain text for real, decided by command name through the config path;
 * - ② a custom ACP backend declared `steerMode: 'ext'` steers for real;
 * - ③ an unknown backend (agy whose version is not read) gets exactly ONE steer; `-32601` is remembered for that
 *   chat, the message is queued with no post, and later sends queue without trying again;
 * - ④ attachments to a backend whose steer cannot carry them still queue, with zero steer frames;
 * - ⑤ `steerMode` in Config overrides command and version detection in both directions;
 * - the 灵基 `node lingee-cli.js` wrapper resolves to `ext` through the same config path `index.ts` uses.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveBackendSteerModeFor } from '../src/backend-presets.ts'
import * as acp from '../src/index.ts'
import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const dirs: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (predicate()) return
    await sleep(25)
  }
  throw new Error(`timed out waiting for ${label}`)
}
const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [])

/** An executable named `name` that runs the mock ACP server and answers `--version` itself. */
function wrapper(dir: string, name: string, version: string): string {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nexec ${process.execPath} ${mockServer} "$@"\n`)
  chmodSync(path, 0o755)
  return path
}

/** `node <dir>/lingee-cli.js acp`, the way 灵基 is usually installed. */
function lingeeScript(dir: string): string {
  const path = join(dir, 'lingee-cli.js')
  writeFileSync(path, `if (process.argv.includes('--version')) { console.log('lingee-cli 0.3.0'); process.exit(0) }\nawait import(${JSON.stringify(mockServer)})\n`)
  return path
}

describe('D171 resolveBackendSteerModeFor (the config path index.ts uses)', () => {
  const mode = (id: string, backend: Parameters<typeof resolveBackendSteerModeFor>[1], version?: string) =>
    resolveBackendSteerModeFor(id, backend)?.(version)

  it('decides Kiro aliases and 灵基 by name, agy by version, and leaves custom commands unknown', () => {
    expect(mode('default', { command: 'kiro-cli' })).toBe('ext')
    expect(mode('kirowrap', { command: '/opt/bin/kiro', args: ['acp'] })).toBe('ext')
    expect(mode('kirowrap', { command: 'C:\\tools\\kiro.exe' })).toBe('ext')
    expect(mode('kirochat', { command: '/opt/bin/kiro-cli-chat' })).toBe('ext')
    expect(mode('kironode', { command: 'node', args: ['--no-warnings', '/pkg/kiro-cli.js', 'acp'] })).toBe('ext')
    expect(mode('lingee-cli', { command: '/opt/x/anything' })).toBe('ext')
    expect(mode('lingee-prod', { command: '/usr/local/bin/lingee-cli', args: ['acp'] })).toBe('ext')
    expect(mode('lingee-biz', { command: 'node', args: ['/pkg/lingee-cli.js', 'acp'] })).toBe('ext')
    expect(mode('agy', { command: 'agy' }, '1.5.15')).toBe('prompt-handoff')
    expect(mode('agy', { command: 'agy' }, '1.4.0')).toBe('unsupported')
    expect(mode('agy', { command: 'agy' }, undefined)).toBeUndefined()
    expect(resolveBackendSteerModeFor('mine', { command: '/opt/bin/my-agent' })).toBeUndefined()
    expect(resolveBackendSteerModeFor('kirokit', { command: '/opt/bin/kirokit' })).toBeUndefined()
    expect(resolveBackendSteerModeFor('codex', { command: 'codex', protocol: 'codex' })).toBeUndefined()
  })

  it('⑤ an explicit steerMode wins over command and version detection; Codex ignores it', () => {
    expect(mode('mine', { command: '/opt/bin/my-agent', steerMode: 'ext' })).toBe('ext')
    expect(mode('kiro', { command: 'kiro-cli', steerMode: 'unsupported' })).toBe('unsupported')
    expect(mode('agy', { command: 'agy', steerMode: 'ext' }, '1.0.0')).toBe('ext')
    expect(mode('agy', { command: 'agy', steerMode: 'unsupported' }, '1.6.0')).toBe('unsupported')
    expect(mode('lingee-cli', { command: 'lingee-cli', steerMode: 'prompt-handoff' })).toBe('prompt-handoff')
    expect(resolveBackendSteerModeFor('codex', { command: 'codex', protocol: 'codex', steerMode: 'ext' })).toBeUndefined()
  })
})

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
  async resolveExecutable(cmd: string): Promise<string> { return cmd }
  spawn = nodeSpawn
}

describe('D171 Config → plugin → panel: plain text steers by name or declaration', () => {
  it('① kiro alias, ② custom steerMode ext, 灵基 node wrapper steer for real; ⑤ kiro-cli declared unsupported queues', async () => {
    const dir = tempDir('d171-plugin-')
    const hold = join(dir, 'hold')
    const steerLog = join(dir, 'steer.log')
    const env = { MOCK_PROMPT_HOLD: hold, MOCK_STEER_FILE: steerLog }
    const backend = (command: string, args: string[], extra: Record<string, unknown> = {}) => ({
      command, args, agentEngine: 'none', permission: 'allow', env: { ...env, MOCK_SESSION_STORE: join(dir, `store-${Math.random()}.json`) }, ...extra,
    })
    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }), configurable: true })
    await ctx.plugin(StubSubagents)
    await ctx.plugin(StubSubprocess)
    await ctx.plugin(StubTools)
    const fiber = await ctx.plugin(acp, {
      probeTimeoutMs: 3_000,
      command: process.execPath,
      args: [mockServer],
      agentEngine: 'none',
      allowUnverifiedBackends: true,
      registryPath: join(dir, 'registry.json'),
      backends: {
        kirowrap: backend(wrapper(dir, 'kiro', '3.8.0'), ['acp']),
        lingeenode: backend(process.execPath, [lingeeScript(dir), 'acp']),
        customext: backend(wrapper(dir, 'my-agent', '1.0.0'), [], { steerMode: 'ext' }),
        kirooff: backend(wrapper(dir, 'kiro-cli', 'kiro-cli 3.8.0'), ['acp'], { steerMode: 'unsupported' }),
      },
    })
    cleanups.push(() => fiber.dispose())
    await until(() => ctx.get(PANEL_SERVICE_KEY) !== undefined, 'panel registration')
    const panel = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
    await until(() => !panel.backends().checking, 'backend probe')

    writeFileSync(hold, '')
    cleanups.push(() => { if (existsSync(hold)) rmSync(hold) })
    const outcome: Record<string, { steer?: string; deferred: boolean; frames: number }> = {}
    for (const name of ['kirowrap', 'lingeenode', 'customext', 'kirooff']) {
      const { chatId } = await panel.workbenchStart({ backend: name, cwd: dir })
      await panel.workbenchSend(chatId, `start ${name}`)
      await until(() => panel.list().find(c => c.chatId === chatId)?.inFlight !== undefined, `${name} in flight`)
      const before = lines(steerLog).length
      const res = await panel.workbenchSteer(chatId, `TXT-${name}`)
      outcome[name] = {
        steer: panel.list().find(c => c.chatId === chatId)?.steer,
        deferred: res.deferredQueue === true,
        frames: lines(steerLog).slice(before).filter(l => l.endsWith(`TXT-${name}`)).length,
      }
    }
    expect(outcome).toEqual({
      kirowrap: { steer: 'supported', deferred: false, frames: 1 },
      lingeenode: { steer: 'supported', deferred: false, frames: 1 },
      customext: { steer: 'supported', deferred: false, frames: 1 },
      kirooff: { steer: 'unsupported', deferred: true, frames: 0 },
    })
  }, 60_000)
})

describe('D171 group room and direct chat: one probe for unknown capability', () => {
  function makePool(dir: string, defs: Record<string, { command: string; args: string[]; env?: Record<string, string>; steerMode?: 'ext' | 'prompt-handoff' | 'unsupported' }>) {
    const backends = new Map<string, BackendSpec>()
    for (const [name, d] of Object.entries(defs)) {
      const specBase = {
        command: d.command,
        args: d.args,
        env: {
          MOCK_TEXT: `${name} 回复。`,
          MOCK_SESSION_STORE: join(dir, `store-${name}.json`),
          MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: true, embeddedContext: true } }),
          ...(d.env ?? {}),
        },
        permission: 'allow' as const,
        spawn: nodeSpawn,
        disposeEofGraceMs: 150,
        disposeGraceMs: 150,
      }
      // Same derivation as index.ts backendSpecs (config path).
      const steerModeFor = resolveBackendSteerModeFor(name, { command: d.command, args: d.args, ...(d.steerMode === undefined ? {} : { steerMode: d.steerMode }) })
      backends.set(name, { name, description: name, protocol: 'acp', specBase, rawArgs: d.args, ...(steerModeFor === undefined ? {} : { steerModeFor }) } as BackendSpec)
    }
    const first = [...backends.values()][0]!
    const pool = new AcpSessionPool({ registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, specBase: first.specBase, defaultBackend: first.name, backends })
    cleanups.push(() => pool.disposeAll())
    return pool
  }
  async function bot(pool: AcpSessionPool, name: string, backend: string, cwd: string): Promise<string> {
    return (await pool.startBotChat(pool.createBot({ name, purpose: 'p', backend, defaultCwd: cwd }).id)).chatId
  }
  const postsWith = (pool: AcpSessionPool, groupId: string, mark: string) =>
    pool.readGroupPosts(groupId).filter(e => e.kind === 'post' && e.text.includes(mark))

  it('custom ACP without declaration: the room composer path probes once, the post is written once and marked steered', async () => {
    const dir = tempDir('d171-room-ok-')
    const hold = join(dir, 'hold')
    const steerLog = join(dir, 'steer.log')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      mine: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_FILE: steerLog } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const mine = await bot(pool, 'Mine', 'mine', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: mine }] })
    writeFileSync(hold, '')
    cleanups.push(() => { if (existsSync(hold)) rmSync(hold) })
    const first = pool.postToGroupRoom(group.id, '@Mine 开始')
    await until(() => pool.chatInfo(mine)?.inFlight !== undefined, 'mine in flight')
    expect(pool.chatInfo(mine)?.steer).toBe('unknown')

    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }), configurable: true })
    const panel = new AcpResumePanelService(ctx, pool)
    const res = await panel.workbenchPostGroupMessage(group.id, '@Mine PROBE-OK')
    expect(res.steeredChatIds).toEqual([mine])
    expect(res.queuedChatIds).toBeUndefined()
    expect(res.post?.kind === 'post' && res.post.steered).toBe(true)
    expect(lines(steerLog).filter(l => l.endsWith('PROBE-OK'))).toHaveLength(1)
    expect(pool.queuedSendsFor(mine)).toHaveLength(0)
    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await sleep(300)
    expect(postsWith(pool, group.id, 'PROBE-OK')).toHaveLength(1)
    // The pre-steered target is never steered a second time by the post itself.
    expect(lines(steerLog).filter(l => l.endsWith('PROBE-OK'))).toHaveLength(1)
  }, 60_000)

  it('③ agy with no version read: one steer, -32601 remembered per chat, queued with no post, no second try; ④ attachments queue with zero steer', async () => {
    const dir = tempDir('d171-room-probe-')
    const holdA = join(dir, 'hold-agy')
    const holdK = join(dir, 'hold-kiro')
    const steerLog = join(dir, 'steer.log')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      agynover: { command: wrapper(dir, 'agy', 'agy 1.6.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: holdA, MOCK_NO_STEER: '1' } },
      kirowrap: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: holdK, MOCK_STEER_FILE: steerLog } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const agy = await bot(pool, 'Agy', 'agynover', dir)
    // A second chat on the very same backend: the rejection must stay with the chat that saw it.
    const twin = await bot(pool, 'Twin', 'agynover', dir)
    const kiro = await bot(pool, 'Kiro', 'kirowrap', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [host, agy, twin, kiro].map(chatId => ({ chatId })) })
    writeFileSync(holdA, '')
    writeFileSync(holdK, '')
    cleanups.push(() => { for (const f of [holdA, holdK]) if (existsSync(f)) rmSync(f) })
    const first = pool.postToGroupRoom(group.id, '@Agy @Twin @Kiro 开始')
    await until(() => [agy, twin, kiro].every(c => pool.chatInfo(c)?.inFlight !== undefined), 'all in flight')
    expect(pool.chatInfo(agy)?.steer).toBe('unknown')

    const steerSpy = vi.spyOn(pool, 'steer')
    const q1 = await pool.postToGroupRoomWithSteerProbe(group.id, '@Agy Q-ONE')
    expect(steerSpy.mock.calls.filter(([id]) => id === agy)).toHaveLength(1)
    expect(q1.post).toBeUndefined()
    expect(q1.queuedChatIds).toEqual([agy])
    expect(pool.chatInfo(agy)?.steer).toBe('unsupported')
    // Session level: the twin chat on the same backend is still unknown.
    expect(pool.chatInfo(twin)?.steer).toBe('unknown')

    const q2 = await pool.postToGroupRoomWithSteerProbe(group.id, '@Agy Q-TWO')
    expect(steerSpy.mock.calls.filter(([id]) => id === agy)).toHaveLength(1)
    expect(q2.queuedChatIds).toEqual([agy])
    expect(postsWith(pool, group.id, 'Q-ONE')).toHaveLength(0)
    expect(postsWith(pool, group.id, 'Q-TWO')).toHaveLength(0)

    // ④ a file to a running `_session/steer` backend queues without any steer frame.
    const file = pool.saveGroupFile(group.id, { base64: Buffer.from('payload', 'utf8').toString('base64'), mimeType: 'text/plain', name: 'note.txt' })
    const beforeFrames = lines(steerLog).length
    const withFile = await pool.postToGroupRoomWithSteerProbe(group.id, '@Kiro 带附件 Q-FILE', { files: [file] })
    expect(withFile.queuedChatIds).toEqual([kiro])
    expect(withFile.post).toBeUndefined()
    expect(lines(steerLog).length).toBe(beforeFrames)
    // Plain text to the same `kiro` alias steers for real.
    const plain = await pool.postToGroupRoomWithSteerProbe(group.id, '@Kiro 纯文字 Q-PLAIN')
    expect(plain.steeredChatIds).toEqual([kiro])
    await Promise.allSettled(plain.wakes)
    expect(lines(steerLog).filter(l => l.endsWith('Q-PLAIN'))).toHaveLength(1)

    rmSync(holdA)
    rmSync(holdK)
    await Promise.allSettled(first.wakes)
    await until(() => postsWith(pool, group.id, 'Q-TWO').length === 1 && postsWith(pool, group.id, 'Q-FILE').length === 1, 'queued items dispatched', 15_000)
    await sleep(300)
    const [one] = postsWith(pool, group.id, 'Q-ONE')
    const [two] = postsWith(pool, group.id, 'Q-TWO')
    expect(postsWith(pool, group.id, 'Q-ONE')).toHaveLength(1)
    expect(postsWith(pool, group.id, 'Q-TWO')).toHaveLength(1)
    expect(one?.kind === 'post' && one.dispatchedFromQueueId).toBe(q1.queued[0]!.id)
    expect(two?.kind === 'post' && two.dispatchedFromQueueId).toBe(q2.queued[0]!.id)
    expect(one?.kind === 'post' && one.steered).toBeFalsy()
  }, 60_000)

  it('standalone direct chat: an asynchronous dispatch failure circuit-breaks the remaining items into a drop notice', async () => {
    const dir = tempDir('d171-direct-drain-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      solo: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold }, steerMode: 'unsupported' },
    })
    const chat = await pool.start(dir, undefined, { backend: 'solo', direct: true })
    writeFileSync(hold, '')
    cleanups.push(() => { if (existsSync(hold)) rmSync(hold) })
    const firstTurn = pool.send(chat.chatId, '第一轮')
    await until(() => pool.chatInfo(chat.chatId)?.inFlight !== undefined, 'direct in flight')
    pool.enqueueQueuedSend(chat.chatId, '排队甲')
    pool.enqueueQueuedSend(chat.chatId, '排队乙')
    // The dispatch of 排队甲 rejects asynchronously (as a failed reconnect would).
    vi.spyOn(pool, 'send').mockRejectedValueOnce(new Error('mock reconnect failure'))
    rmSync(hold)
    await firstTurn
    await until(() => pool.chatInfo(chat.chatId)?.queuedDrop !== undefined, 'drop notice')
    expect(pool.queuedSendsFor(chat.chatId)).toHaveLength(0)
    const drop = pool.chatInfo(chat.chatId)!.queuedDrop!
    expect(drop.reason).toBe('turn-error')
    expect(drop.items.map(i => i.text)).toEqual(['排队乙'])
  }, 60_000)

  it('an ask reply never queues: a busy target that cannot steer rejects it and the ask stays pending', async () => {
    const dir = tempDir('d171-ask-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      busy: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold }, steerMode: 'unsupported' },
    })
    const host = await bot(pool, '主', 'host', dir)
    const busy = await bot(pool, 'Busy', 'busy', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: busy }] })
    writeFileSync(hold, '')
    cleanups.push(() => { if (existsSync(hold)) rmSync(hold) })
    const first = pool.postToGroupRoom(group.id, '@Busy 开始')
    await until(() => pool.chatInfo(busy)?.inFlight !== undefined, 'busy in flight')
    const { ask } = pool.askUserByBot(group.id, busy, { question: '要继续吗?' })
    await expect(pool.postToGroupRoomWithSteerProbe(group.id, '继续', { replyToAskId: ask.askId })).rejects.toThrow()
    expect(pool.queuedSendsFor(busy)).toHaveLength(0)
    expect(pool.reconcileGroupUserAsks(group.id).find(a => a.askId === ask.askId)?.state).toBe('pending')
    rmSync(hold)
    await Promise.allSettled(first.wakes)
  }, 60_000)

  it('standalone direct chat: the queued message is stamped with its queue id on dispatch', async () => {
    const dir = tempDir('d171-direct-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      solo: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_NO_STEER: '1' } },
    })
    const chat = await pool.start(dir, undefined, { backend: 'solo', direct: true })
    writeFileSync(hold, '')
    cleanups.push(() => { if (existsSync(hold)) rmSync(hold) })
    const firstTurn = pool.send(chat.chatId, '第一轮')
    await until(() => pool.chatInfo(chat.chatId)?.inFlight !== undefined, 'direct in flight')
    await expect(pool.steer(chat.chatId, '试探')).rejects.toThrow()
    expect(pool.chatInfo(chat.chatId)?.steer).toBe('unsupported')
    const item = pool.enqueueQueuedSend(chat.chatId, '排队直聊')
    rmSync(hold)
    await firstTurn
    await until(() => pool.turnEntries(chat.chatId).some(e => e.kind === 'user-post' && e.message === '排队直聊'), 'direct dispatch')
    const userPost = pool.turnEntries(chat.chatId).find(e => e.kind === 'user-post' && e.message === '排队直聊')
    expect(userPost?.kind === 'user-post' && userPost.dispatchedFromQueueId).toBe(item.id)
    // Removing the chat forgets the remembered rejection along with everything else.
    await pool.remove(chat.chatId)
    expect(pool.chatInfo(chat.chatId)).toBeUndefined()
  }, 60_000)
})
