/**
 * D173 · one path for every mid-turn steer from the human panel: post first, then a bounded steer, outcome per target.
 *
 * Fixes the two D172 「中」 findings and the D172 ordering / double-post points:
 * - ① a backend that never answers `_session/steer` no longer hangs the room call: it returns at once, the post shows
 *   `pending`, and after the timeout the target is `queued` (learned unsupported for that chat);
 * - ② a failed post write happens before any steer, so nothing reaches the Bot;
 * - ③ after `-32601` the same chat queues directly; ④ a Config `steerMode: ext` still tries every time;
 * - ⑤ one multi-target post carries per-target outcomes, and the queued target is re-delivered from that same post;
 * - ⑥ a real steer error is `failed` and not queued; a late acceptance after the timeout withdraws the queued copy;
 * - M2: attachments of queued messages survive room-log trimming (D145 GC);
 * - standalone direct drain: a real reconnect failure (no live process, `session/load` refused) circuit-breaks the rest.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveBackendSteerModeFor } from '../src/backend-presets.ts'
import { AcpSteerUnsupportedError, type AcpConnection } from '../src/connection.ts'
import { GroupSteerStateStore } from '../src/group-steer-states.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const dirs: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) { if (predicate()) return; await sleep(20) }
  throw new Error(`timed out waiting for ${label}`)
}
const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [])
function wrapper(dir: string, name: string, version: string): string {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nexec ${process.execPath} ${mockServer} "$@"\n`)
  chmodSync(path, 0o755)
  return path
}

type Def = { command: string; args: string[]; env?: Record<string, string>; steerMode?: 'ext' | 'prompt-handoff' | 'unsupported' }
function makePool(dir: string, defs: Record<string, Def>, steerTimeoutMs = 400) {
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
      // As index.ts: a declared steerMode travels on the spec.
      ...(d.steerMode === undefined ? {} : { steerMode: d.steerMode }),
    }
    const steerModeFor = resolveBackendSteerModeFor(name, { command: d.command, args: d.args, ...(d.steerMode === undefined ? {} : { steerMode: d.steerMode }) })
    backends.set(name, { name, description: name, protocol: 'acp', specBase, rawArgs: d.args, ...(steerModeFor === undefined ? {} : { steerModeFor }) } as BackendSpec)
  }
  const first = [...backends.values()][0]!
  const pool = new AcpSessionPool({ registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, specBase: first.specBase, defaultBackend: first.name, backends, steerTimeoutMs })
  cleanups.push(() => pool.disposeAll())
  return pool
}
const bot = async (pool: AcpSessionPool, name: string, backend: string, cwd: string) =>
  (await pool.startBotChat(pool.createBot({ name, purpose: 'p', backend, defaultCwd: cwd }).id)).chatId
const postsWith = (pool: AcpSessionPool, groupId: string, mark: string) =>
  pool.readGroupPosts(groupId).filter(e => e.kind === 'post' && e.text.includes(mark))
const stateOf = (pool: AcpSessionPool, groupId: string, postSeq: number, chatId: string) =>
  pool.listGroupSteerStates(groupId).find(st => st.postSeq === postSeq && st.chatId === chatId)
function ownerPanel(pool: AcpSessionPool): AcpResumePanelService {
  const ctx = new Context()
  Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }), configurable: true })
  return new AcpResumePanelService(ctx, pool)
}
function holdFile(dir: string, name = 'hold'): string {
  const f = join(dir, name)
  writeFileSync(f, '')
  cleanups.push(() => { if (existsSync(f)) rmSync(f) })
  return f
}

describe('D173 post first, then a bounded steer', () => {
  it('① a backend that never answers: the room call returns at once, the post goes pending → queued(timeout); ③ the next send queues directly; the copy is re-delivered from the same post', async () => {
    const dir = tempDir('d173-hang-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      mine: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_HANG: '1' } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const mine = await bot(pool, 'Mine', 'mine', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: mine }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Mine 开始')
    await until(() => pool.chatInfo(mine)?.inFlight !== undefined, 'in flight')

    const panel = ownerPanel(pool)
    const t0 = Date.now()
    const res = panel.workbenchPostGroupMessage(group.id, '@Mine HANG-ONE')
    expect(Date.now() - t0).toBeLessThan(200)
    expect(res.post?.steered).toBe(true)
    expect(res.post?.steerTargets).toEqual([mine])
    expect(stateOf(pool, group.id, res.post!.seq, mine)?.state).toBe('pending')
    await until(() => stateOf(pool, group.id, res.post!.seq, mine)?.state === 'queued', 'queued after timeout', 3_000)
    expect(stateOf(pool, group.id, res.post!.seq, mine)).toMatchObject({ reason: 'timeout' })
    expect(pool.queuedSendsFor(mine).map(i => i.fromPostSeq)).toEqual([res.post!.seq])
    expect(pool.chatInfo(mine)?.steer).toBe('unsupported')

    const steerSpy = vi.spyOn(pool, 'steer')
    const second = pool.postToGroupRoom(group.id, '@Mine HANG-TWO')
    expect(second.post).toBeUndefined()
    expect(second.queuedChatIds).toEqual([mine])
    expect(steerSpy).not.toHaveBeenCalled()

    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await until(() => stateOf(pool, group.id, res.post!.seq, mine)?.state === 'dispatched' && postsWith(pool, group.id, 'HANG-TWO').length === 1, 'both dispatched', 15_000)
    expect(postsWith(pool, group.id, 'HANG-ONE')).toHaveLength(1)
    const replies = pool.readGroupPosts(group.id).filter(e => e.kind === 'reply' && e.chatId === mine)
    await until(() => pool.readGroupPosts(group.id).some(e => e.kind === 'reply' && e.inReplyToSeq === res.post!.seq), 'reply to the reused post', 10_000)
    expect(replies.length).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('⑥ a steer accepted after the timeout withdraws its queued copy and ends steered', async () => {
    const dir = tempDir('d173-late-')
    const hold = join(dir, 'hold')
    const steerLog = join(dir, 'steer.log')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      slow: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_DELAY_MS: '900', MOCK_STEER_FILE: steerLog } },
    }, 300)
    const host = await bot(pool, '主', 'host', dir)
    const slow = await bot(pool, 'Slow', 'slow', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: slow }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Slow 开始')
    await until(() => pool.chatInfo(slow)?.inFlight !== undefined, 'in flight')
    const res = pool.postToGroupRoom(group.id, '@Slow LATE')
    await until(() => stateOf(pool, group.id, res.post!.seq, slow)?.state === 'queued', 'queued', 3_000)
    await until(() => stateOf(pool, group.id, res.post!.seq, slow)?.state === 'steered', 'late steered', 5_000)
    expect(pool.queuedSendsFor(slow)).toHaveLength(0)
    expect(lines(steerLog).filter(l => l.endsWith('LATE'))).toHaveLength(1)
    expect(pool.chatInfo(slow)?.steer).toBe('supported')
    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await sleep(300)
    expect(postsWith(pool, group.id, 'LATE')).toHaveLength(1)
  }, 60_000)

  it('② the post is written before any steer: a failed write reaches no Bot', async () => {
    const dir = tempDir('d173-disk-')
    const hold = join(dir, 'hold')
    const steerLog = join(dir, 'steer.log')
    const env = { MOCK_PROMPT_HOLD: hold, MOCK_STEER_FILE: steerLog }
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      mine: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env },
      kiro: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env },
    })
    const host = await bot(pool, '主', 'host', dir)
    const mine = await bot(pool, 'Mine', 'mine', dir)
    const kiro = await bot(pool, 'K', 'kiro', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [host, mine, kiro].map(chatId => ({ chatId })) })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Mine @K 开始')
    await until(() => [mine, kiro].every(c => pool.chatInfo(c)?.inFlight !== undefined), 'in flight')
    const log = (pool as unknown as { groupLog: { append: (...a: unknown[]) => unknown } }).groupLog
    const original = log.append
    log.append = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) }
    expect(() => pool.postToGroupRoom(group.id, '@Mine @K DISK-FULL')).toThrow(/ENOSPC/)
    log.append = original
    await sleep(500)
    expect(lines(steerLog).filter(l => l.endsWith('DISK-FULL'))).toHaveLength(0)
    rmSync(hold)
    await Promise.allSettled(first.wakes)
  }, 60_000)

  it('④ a declared steerMode ext keeps trying after -32601 (config beats learning), with no double post', async () => {
    const dir = tempDir('d173-config-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      declared: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_NO_STEER: '1' }, steerMode: 'ext' },
    })
    const host = await bot(pool, '主', 'host', dir)
    const declared = await bot(pool, 'D', 'declared', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: declared }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@D 开始')
    await until(() => pool.chatInfo(declared)?.inFlight !== undefined, 'in flight')
    const steerSpy = vi.spyOn(pool, 'steer')
    const a = pool.postToGroupRoom(group.id, '@D CFG-A')
    await Promise.all(a.wakes)
    expect(stateOf(pool, group.id, a.post!.seq, declared)).toMatchObject({ state: 'queued', reason: 'unsupported' })
    expect(pool.chatInfo(declared)?.steer).toBe('supported')
    const b = pool.postToGroupRoom(group.id, '@D CFG-B')
    expect(b.post?.steered).toBe(true)
    await Promise.all(b.wakes)
    expect(steerSpy).toHaveBeenCalledTimes(2)
    expect(stateOf(pool, group.id, b.post!.seq, declared)?.state).toBe('queued')
    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await until(() => stateOf(pool, group.id, b.post!.seq, declared)?.state === 'dispatched', 'both re-delivered', 15_000)
    expect(postsWith(pool, group.id, 'CFG-A')).toHaveLength(1)
    expect(postsWith(pool, group.id, 'CFG-B')).toHaveLength(1)
  }, 60_000)

  it('⑤ one post to A (steers) and B (-32601): per-target outcomes on the same post, B answers that post after its turn', async () => {
    const dir = tempDir('d173-multi-')
    const holdA = join(dir, 'hold-a')
    const holdB = join(dir, 'hold-b')
    const steerLog = join(dir, 'steer.log')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      a: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: holdA, MOCK_STEER_FILE: steerLog } },
      b: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: holdB, MOCK_NO_STEER: '1' } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const a = await bot(pool, 'A', 'a', dir)
    const b = await bot(pool, 'B', 'b', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [host, a, b].map(chatId => ({ chatId })) })
    holdFile(dir, 'hold-a')
    holdFile(dir, 'hold-b')
    const first = pool.postToGroupRoom(group.id, '@A @B 开始')
    await until(() => [a, b].every(c => pool.chatInfo(c)?.inFlight !== undefined), 'in flight')
    const res = pool.postToGroupRoom(group.id, '@A @B MULTI')
    expect(res.post?.steerTargets).toEqual([a, b])
    await Promise.all(res.wakes)
    expect(stateOf(pool, group.id, res.post!.seq, a)?.state).toBe('steered')
    expect(stateOf(pool, group.id, res.post!.seq, b)?.state).toBe('queued')
    expect(lines(steerLog).filter(l => l.endsWith('MULTI'))).toHaveLength(1)
    rmSync(holdB)
    await until(() => stateOf(pool, group.id, res.post!.seq, b)?.state === 'dispatched', 'B dispatched', 10_000)
    await until(() => pool.readGroupPosts(group.id).some(e => e.kind === 'reply' && e.chatId === b && e.inReplyToSeq === res.post!.seq), 'B replies to the same post', 10_000)
    expect(postsWith(pool, group.id, 'MULTI')).toHaveLength(1)
    rmSync(holdA)
    await Promise.allSettled(first.wakes)
  }, 60_000)

  it('⑥ a real steer error is failed with its message and not queued', async () => {
    const dir = tempDir('d173-err-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      bad: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_EXT_ERROR: 'steer rejected: session busy' } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const badChat = await bot(pool, 'Bad', 'bad', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: badChat }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Bad 开始')
    await until(() => pool.chatInfo(badChat)?.inFlight !== undefined, 'in flight')
    const res = pool.postToGroupRoom(group.id, '@Bad ERR')
    await Promise.all(res.wakes)
    expect(stateOf(pool, group.id, res.post!.seq, badChat)).toMatchObject({ state: 'failed', reason: 'error' })
    expect(stateOf(pool, group.id, res.post!.seq, badChat)?.error).toContain('steer rejected')
    expect(pool.queuedSendsFor(badChat)).toHaveLength(0)
    expect(pool.chatInfo(badChat)?.steer).toBe('supported')
    rmSync(hold)
    await Promise.allSettled(first.wakes)
  }, 60_000)

  it('⑦ a turn that ended before the steer arrived: the post is queued (not failed) and dispatched once the chat is idle', async () => {
    // The backend answers "no turn in flight" because the turn settled between the post and the steer. The user
    // still wants the message delivered, so it takes the queue's path and drains as soon as the chat is idle
    // (D173, revised 2026-12-18: this used to be `failed: turn-ended`).
    const dir = tempDir('d173-ended-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      bad: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_EXT_ERROR: 'acp-resume: chat x has no turn in flight, so there is nothing to steer; use send instead' } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const badChat = await bot(pool, 'Bad', 'bad', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: badChat }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Bad 开始')
    await until(() => pool.chatInfo(badChat)?.inFlight !== undefined, 'in flight')
    const res = pool.postToGroupRoom(group.id, '@Bad 轮刚结束')
    await Promise.all(res.wakes)
    expect(stateOf(pool, group.id, res.post!.seq, badChat)).toMatchObject({ state: 'queued', reason: 'turn-ended' })
    expect(pool.queuedSendsFor(badChat)).toHaveLength(1)
    // Release the turn: the settle-time drain sends the queued copy from the original post, no second post.
    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await until(() => (pool.queuedSendsFor(badChat) ?? []).length === 0, 'queue drained')
    const posts = pool.readGroupPosts(group.id).filter(e => e.kind === 'post' && e.text.includes('轮刚结束'))
    expect(posts).toHaveLength(1)
    // Reused the original post (reusePostSeq): the post is marked dispatched, no second post is written.
    expect(stateOf(pool, group.id, res.post!.seq, badChat)).toMatchObject({ state: 'dispatched' })
  }, 60_000)

  it('Focus Direct: the direct post is written first and re-delivered in place; standalone direct: a hanging steer queues after the timeout', async () => {
    const dir = tempDir('d173-focus-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      mine: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_NO_STEER: '1' } },
      solo: { command: wrapper(dir, 'solo-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: hold, MOCK_STEER_HANG: '1' } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const mine = await bot(pool, 'Mine', 'mine', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: mine }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@Mine 开始')
    await until(() => pool.chatInfo(mine)?.inFlight !== undefined, 'in flight')
    const panel = ownerPanel(pool)
    const focus = await panel.workbenchSteer(mine, 'FOCUS-STEER')
    expect(focus).toEqual({ queued: true })
    const [post] = postsWith(pool, group.id, 'FOCUS-STEER')
    expect(post?.kind === 'post' && post.direct).toBe(true)
    await until(() => stateOf(pool, group.id, post!.seq, mine)?.state === 'queued', 'focus queued')

    const solo = await pool.start(dir, undefined, { backend: 'solo', direct: true })
    const soloTurn = pool.send(solo.chatId, '直聊第一轮')
    await until(() => pool.chatInfo(solo.chatId)?.inFlight !== undefined, 'solo in flight')
    const t0 = Date.now()
    const soloRes = await panel.workbenchSteer(solo.chatId, 'SOLO-HANG')
    expect(Date.now() - t0).toBeLessThan(2_000)
    expect(soloRes.deferredQueue).toBe(true)
    expect(pool.queuedSendsFor(solo.chatId).map(i => i.text)).toEqual(['SOLO-HANG'])

    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await soloTurn.catch(() => undefined)
    await until(() => stateOf(pool, group.id, post!.seq, mine)?.state === 'dispatched', 'focus dispatched', 10_000)
    expect(postsWith(pool, group.id, 'FOCUS-STEER')).toHaveLength(1)
  }, 60_000)

  it('M2: a queued attachment older than the GC grace survives a room-log trim and is dispatched', async () => {
    const dir = tempDir('d173-gc-')
    const hold = join(dir, 'hold')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      k: { command: wrapper(dir, 'kiro', '3.8.0'), args: ['acp'], env: { MOCK_PROMPT_HOLD: hold } },
    })
    const host = await bot(pool, '主', 'host', dir)
    const k = await bot(pool, 'K', 'k', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [{ chatId: host }, { chatId: k }] })
    holdFile(dir)
    const first = pool.postToGroupRoom(group.id, '@K 开始')
    await until(() => pool.chatInfo(k)?.inFlight !== undefined, 'in flight')
    const file = pool.saveGroupFile(group.id, { base64: Buffer.from('QUEUED-PAYLOAD').toString('base64'), mimeType: 'text/plain', name: 'q.txt' })
    const queued = pool.postToGroupRoom(group.id, '@K 带附件 Q-GC', { files: [file] })
    expect(queued.queuedChatIds).toEqual([k])
    const old = (Date.now() - 11 * 60 * 1000) / 1000
    utimesSync(file.path, old, old)
    const logFile = join(dir, 'groups', `${group.id}.jsonl`)
    const seqBase = Math.max(...lines(logFile).map(l => JSON.parse(l).seq as number)) + 1
    for (let i = 0; i < 520; i += 1) {
      appendFileSync(logFile, `${JSON.stringify({ kind: 'post', seq: seqBase + i, at: Date.now() - 100_000 + i, author: 'user', text: `旧帖 ${i}`, mentions: [host] })}\n`)
    }
    const trigger = pool.postToGroupRoom(group.id, '@主 触发裁剪')
    await Promise.allSettled(trigger.wakes)
    expect(lines(logFile).length).toBeLessThan(500)
    expect(existsSync(file.path)).toBe(true)
    rmSync(hold)
    await Promise.allSettled(first.wakes)
    await until(() => postsWith(pool, group.id, 'Q-GC').length === 1, 'dispatched', 10_000)
    expect(pool.chatInfo(k)?.queuedDrop).toBeUndefined()
    expect(existsSync(file.path)).toBe(true)
  }, 60_000)

  it('a turn that ends while the steer is still waiting: the timed-out copy is drained anyway; a stopped turn marks queued copies dropped', async () => {
    const dir = tempDir('d173-race-')
    const holdH = join(dir, 'hold-h')
    const holdN = join(dir, 'hold-n')
    const pool = makePool(dir, {
      host: { command: process.execPath, args: [mockServer] },
      hang: { command: wrapper(dir, 'my-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: holdH, MOCK_STEER_HANG: '1' } },
      nos: { command: wrapper(dir, 'other-agent', '1.0.0'), args: [], env: { MOCK_PROMPT_HOLD: holdN, MOCK_NO_STEER: '1' } },
    }, 600)
    const host = await bot(pool, '主', 'host', dir)
    const hang = await bot(pool, 'H', 'hang', dir)
    const nos = await bot(pool, 'N', 'nos', dir)
    const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: host, members: [host, hang, nos].map(chatId => ({ chatId })) })
    holdFile(dir, 'hold-h')
    holdFile(dir, 'hold-n')
    const first = pool.postToGroupRoom(group.id, '@H @N 开始')
    await until(() => [hang, nos].every(c => pool.chatInfo(c)?.inFlight !== undefined), 'in flight')

    // H: the steer hangs, and its turn ends before the timeout fires.
    const res = pool.postToGroupRoom(group.id, '@H RACE')
    rmSync(holdH)
    await until(() => pool.chatInfo(hang)?.inFlight === undefined, 'H turn ended')
    await until(() => stateOf(pool, group.id, res.post!.seq, hang)?.state === 'dispatched', 'drained after the late queueing', 10_000)
    expect(postsWith(pool, group.id, 'RACE')).toHaveLength(1)

    // N: -32601 re-routes the post; stopping the turn drops that copy and the post says so.
    const n = pool.postToGroupRoom(group.id, '@N STOPPED')
    await Promise.all(n.wakes)
    expect(stateOf(pool, group.id, n.post!.seq, nos)?.state).toBe('queued')
    await pool.stopTurn(nos)
    expect(stateOf(pool, group.id, n.post!.seq, nos)).toMatchObject({ state: 'dropped', reason: 'turn-aborted' })
    await Promise.allSettled(first.wakes)
  }, 60_000)

  it('steer states survive a restart honestly: in-flight becomes failed, queued becomes dropped', () => {
    const dir = tempDir('d173-store-')
    const registryPath = join(dir, 'registry.json')
    const a = new GroupSteerStateStore(registryPath)
    a.set('grp-store0001', { postSeq: 3, chatId: 'c1', state: 'pending' })
    a.set('grp-store0001', { postSeq: 3, chatId: 'c2', state: 'queued', reason: 'timeout', queueId: 'q-1' })
    a.set('grp-store0001', { postSeq: 4, chatId: 'c1', state: 'steered' })
    const b = new GroupSteerStateStore(registryPath)
    const list = b.list('grp-store0001')
    expect(list.find(s => s.postSeq === 3 && s.chatId === 'c1')).toMatchObject({ state: 'failed', reason: 'restart' })
    expect(list.find(s => s.postSeq === 3 && s.chatId === 'c2')).toMatchObject({ state: 'dropped', reason: 'restart', queueId: 'q-1' })
    expect(list.find(s => s.postSeq === 4)?.state).toBe('steered')
  })
})

describe('D173 standalone direct drain: a real reconnect failure', () => {
  it('the process is gone when the queue drains and session/load is refused: the rest is circuit-broken', async () => {
    const dir = tempDir('d173-reconnect-')
    const specBase = { command: 'custom-acp', args: [], permission: 'reject' as const, env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('unexpected spawn') }) as never, steerMode: 'unsupported' as const }
    const pool = new AcpSessionPool({ registryPath: join(dir, 'registry.json'), idleTimeoutMs: 60_000, specBase, defaultBackend: 'default' })
    cleanups.push(() => pool.disposeAll())
    let resolveTurn: (() => void) | undefined
    let loads = 0
    // Transport stub only: the pool's own reconnect path runs for real (dead process → close → session/load).
    vi.spyOn(pool as unknown as { connect: (...a: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(async (_b: unknown, _cwd: unknown, open: unknown) => {
      if ((open as { mode: string }).mode === 'load') {
        loads += 1
        throw new Error('session/load refused: backend unavailable')
      }
      let settled = false
      return {
        id: 'conn-1', remoteSessionId: 'sess-1', steerMode: 'unsupported',
        get processSettled() { return settled },
        processDone: new Promise(() => {}),
        capabilities: { promptCapabilities: { image: false, embeddedContext: false }, loadSession: true },
        prompt: () => new Promise((resolve) => {
          resolveTurn = () => { settled = true; resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }) }
        }),
        steer: async () => { throw new AcpSteerUnsupportedError() },
        cancel: async () => {}, notifyCancel: () => {}, dispose: async () => { settled = true },
      } as unknown as AcpConnection
    })
    const chat = await pool.start(dir, undefined, { direct: true })
    const turn = pool.send(chat.chatId, '第一轮')
    await until(() => resolveTurn !== undefined, 'turn started')
    pool.enqueueQueuedSend(chat.chatId, '排队甲')
    pool.enqueueQueuedSend(chat.chatId, '排队乙')
    resolveTurn!()
    await turn
    await until(() => pool.chatInfo(chat.chatId)?.queuedDrop !== undefined, 'drop notice')
    expect(loads).toBe(1)
    expect(pool.queuedSendsFor(chat.chatId)).toHaveLength(0)
    expect(pool.chatInfo(chat.chatId)!.queuedDrop).toMatchObject({ reason: 'turn-error' })
    expect(pool.chatInfo(chat.chatId)!.queuedDrop!.items.map(i => i.text)).toEqual(['排队乙'])
  }, 30_000)
})
