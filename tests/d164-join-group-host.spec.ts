/**
 * D164 Host Tests (real AcpSessionPool, Node env):
 *
 * Mutations:
 *   ① Idle ungrouped Bot joins group -> takes over SAME chatId, persists `joinedFromChatId === chatId` & `joinDisposition: 'taken-over'` across restart.
 *   ② Busy ungrouped Bot (in-flight direct turn) joins group -> STILL takes over SAME chatId (ZERO silent new session!),
 *      in-flight turn completes uninterrupted, `dirtyMcpChats` marks for graceful settle rotation, and `joinedFromChatId === chatId`.
 *   ③ Owner-bound companion direct chat is refused by `addGroupMember`; `addGroupBot` records `joinSkipReason` & `joinedFromChatId`
 *      for `no-existing-session`, `owner-bound`, and `forked-from-group` dispositions.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSessionPool } from '../src/pool.js'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makePool(dir: string, env: Record<string, string> = {}) {
  const registryPath = join(dir, 'registry.json')
  const specBase = {
    command: process.execPath,
    args: [mockServer],
    env: { MOCK_TEXT: '已完成本轮分析。', ...env },
    permission: 'allow' as const,
    disposeEofGraceMs: 250,
    disposeGraceMs: 250,
    spawn: nodeSpawn,
  }
  const pool = new AcpSessionPool({
    registryPath,
    idleTimeoutMs: 60_000,
    specBase,
    defaultBackend: 'default',
    backends: new Map([['default', { protocol: 'acp', specBase, rawArgs: [mockServer] }]]),
  })
  return { pool, registryPath }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D164 · Group join session takeover & provenance (Host)', () => {
  it('① Idle ungrouped direct chat joins group: takes over same chatId and persists joinedFromChatId across restart', async () => {
    const dir = makeTempDir('d164-idle-')
    const { pool, registryPath } = makePool(dir)
    try {
      const bot = pool.createBot({ name: '分析Bot', purpose: '分析', defaultCwd: dir })
      const started = await pool.startBotChat(bot.id)
      await pool.send(started.chatId, '入组前第 1 轮')
      const group = pool.createGroup({ name: '测试群', defaultCwd: dir, members: [] })

      const res = await pool.addGroupBot(group.id, bot.id)
      expect(res.chatId).toBe(started.chatId)
      expect(res.sessionDisposition).toBe('taken-over')
      expect(res.joinedFromChatId).toBe(started.chatId)
      expect(res.joinSkipReason).toBeUndefined()

      const member = res.group.members.find(m => m.chatId === started.chatId)
      expect(member?.joinedFromChatId).toBe(started.chatId)
      expect(member?.joinDisposition).toBe('taken-over')
      expect(pool.listChats().filter(c => c.botId === bot.id)).toHaveLength(1)

      // Persist check across restart
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'))
      const persistedGroup = raw.groups.find((g: { id: string }) => g.id === group.id)
      expect(persistedGroup.members[0].joinedFromChatId).toBe(started.chatId)
      expect(persistedGroup.members[0].joinDisposition).toBe('taken-over')
    } finally {
      await pool.disposeAll()
    }

    // Reload from disk in a fresh pool -> joinedFromChatId preserved!
    const { pool: reloaded } = makePool(dir)
    try {
      const g = reloaded.listGroups()[0]!
      expect(g.members[0]?.joinedFromChatId).toBe(g.members[0]?.chatId)
      expect(g.members[0]?.joinDisposition).toBe('taken-over')
    } finally {
      await reloaded.disposeAll()
    }
  })

  it('② Busy ungrouped direct chat joins group: takes over SAME chatId without silent new session, sends 0 session/cancel while held, keeps connection alive, completes uninterrupted, and keeps reply out of group room', async () => {
    const dir = makeTempDir('d164-busy-')
    const holdFile = join(dir, 'hold')
    const cancelFile = join(dir, 'cancel.log')
    writeFileSync(holdFile, '')
    const { pool } = makePool(dir, { MOCK_PROMPT_HOLD: holdFile, MOCK_CANCEL_FILE: cancelFile })
    try {
      const bot = pool.createBot({ name: '问题分析', purpose: '定位线上问题', defaultCwd: dir })
      const started = await pool.startBotChat(bot.id)
      const group = pool.createGroup({ name: '排查群', defaultCwd: dir, members: [] })

      // Start an in-flight direct turn so the Bot is genuinely busy and held open!
      const inFlightTurn = pool.send(started.chatId, '帮我查一下这个问题')
      await new Promise(r => setTimeout(r, 250))
      expect(pool.chatInfo(started.chatId)?.inFlight).toBeDefined()
      expect(pool.chatInfo(started.chatId)?.active).toBe(true)

      // Join group WHILE BUSY -> MUST take over `started.chatId` (ZERO silent new session!)
      const res = await pool.addGroupBot(group.id, bot.id)
      expect(res.chatId).toBe(started.chatId)
      expect(res.sessionDisposition).toBe('taken-over')
      expect(res.joinedFromChatId).toBe(started.chatId)
      expect(pool.listChats().filter(c => c.botId === bot.id)).toHaveLength(1)

      // D165 guard: KEEP the turn held for 450ms AFTER join so any premature `close()` / `session/cancel`
      // mutation MUST trigger and fail here (cannot slip past by releasing hold too early)!
      await new Promise(r => setTimeout(r, 450))
      expect(existsSync(cancelFile)).toBe(false)
      expect(pool.chatInfo(started.chatId)?.active).toBe(true)
      expect(pool.chatInfo(started.chatId)?.inFlight).toBeDefined()

      // Now release hold: in-flight direct turn completes normally and its reply does NOT leak into group room!
      if (existsSync(holdFile)) rmSync(holdFile)
      const turnRes = await inFlightTurn
      expect(turnRes.stopReason).toBe('completed')
      expect(turnRes.output).toContain('已完成本轮分析')
      expect(existsSync(cancelFile)).toBe(false)
      expect(pool.readGroupPosts(group.id).some(e => e.kind === 'reply')).toBe(false)
    } finally {
      if (existsSync(holdFile)) rmSync(holdFile)
      await pool.disposeAll()
    }
  })

  it('③ Owner-bound companion direct chat is refused; fresh/forked/owner-bound/non-direct joins record exact joinSkipReason & joinedFromChatId and survive restart', async () => {
    const dir = makeTempDir('d164-provenance-')
    const { pool } = makePool(dir)
    let groupAId = ''
    let groupBId = ''
    let ownerSkippedChatId = ''
    let nonDirectSkippedChatId = ''
    let forkSourceChatId = ''
    let ownerMemberChatId = ''
    let nonDirectMemberChatId = ''
    let forkMemberChatId = ''
    try {
      // Owner-bound companion direct chat MUST still be rejected by addGroupMember (D44/D96/D99 security boundary)
      const companion = await pool.start(dir, undefined, { ownerSessionId: 'owner-main-1', direct: true })
      const groupA = pool.createGroup({ name: 'A组', defaultCwd: dir, members: [] })
      groupAId = groupA.id
      expect(() => pool.addGroupMember(groupA.id, companion.chatId)).toThrow(/main session/)

      // 1) Bot with NO existing session -> created-fresh + joinSkipReason: 'no-existing-session'
      const freshBot = pool.createBot({ name: '空壳Bot', purpose: '无会话', defaultCwd: dir })
      const freshRes = await pool.addGroupBot(groupA.id, freshBot.id)
      forkSourceChatId = freshRes.chatId
      expect(freshRes.sessionDisposition).toBe('created-fresh')
      expect(freshRes.joinSkipReason).toBe('no-existing-session')
      expect(freshRes.joinedFromChatId).toBeUndefined()

      // 2) Bot whose only existing session is owner-bound -> created-fresh + joinSkipReason: 'owner-bound' + joinedFromChatId
      const ownerBot = pool.createBot({ name: '伴随源Bot', purpose: '测试owner跳过', defaultCwd: dir })
      const registry = (pool as unknown as { registry: { upsert: (r: Record<string, unknown>) => void } }).registry
      ownerSkippedChatId = 'chat-owner-skipped'
      registry.upsert({
        chatId: ownerSkippedChatId,
        remoteSessionId: 'rem-owner',
        cwd: dir,
        command: process.execPath,
        args: [mockServer],
        backend: 'default',
        botId: ownerBot.id,
        direct: true,
        ownerSessionId: 'owner-session-1',
        createdAt: Date.now() - 2000,
        lastActive: Date.now() - 1000,
      })
      const ownerRes = await pool.addGroupBot(groupA.id, ownerBot.id)
      ownerMemberChatId = ownerRes.chatId
      expect(ownerRes.chatId).not.toBe(ownerSkippedChatId)
      expect(ownerRes.sessionDisposition).toBe('created-fresh')
      expect(ownerRes.joinSkipReason).toBe('owner-bound')
      expect(ownerRes.joinedFromChatId).toBe(ownerSkippedChatId)

      // 3) Bot whose only existing session is non-direct (dispatched) -> created-fresh + joinSkipReason: 'non-direct' + joinedFromChatId
      const nonDirectBot = pool.createBot({ name: '派工源Bot', purpose: '测试non-direct跳过', defaultCwd: dir })
      nonDirectSkippedChatId = 'chat-nondirect-skipped'
      registry.upsert({
        chatId: nonDirectSkippedChatId,
        remoteSessionId: 'rem-nondirect',
        cwd: dir,
        command: process.execPath,
        args: [mockServer],
        backend: 'default',
        botId: nonDirectBot.id,
        direct: false,
        createdAt: Date.now() - 2000,
        lastActive: Date.now() - 1000,
      })
      const nonDirectRes = await pool.addGroupBot(groupA.id, nonDirectBot.id)
      nonDirectMemberChatId = nonDirectRes.chatId
      expect(nonDirectRes.chatId).not.toBe(nonDirectSkippedChatId)
      expect(nonDirectRes.sessionDisposition).toBe('created-fresh')
      expect(nonDirectRes.joinSkipReason).toBe('non-direct')
      expect(nonDirectRes.joinedFromChatId).toBe(nonDirectSkippedChatId)

      // 4) Bot already in Group A joins Group B -> forked + joinSkipReason: 'forked-from-group' + joinedFromChatId === groupA chatId
      const groupB = pool.createGroup({ name: 'B组', defaultCwd: dir, members: [] })
      groupBId = groupB.id
      const forkRes = await pool.addGroupBot(groupB.id, freshBot.id)
      forkMemberChatId = forkRes.chatId
      expect(forkRes.forkedBot).toBeDefined()
      expect(forkRes.sessionDisposition).toBe('forked')
      expect(forkRes.joinSkipReason).toBe('forked-from-group')
      expect(forkRes.joinedFromChatId).toBe(forkSourceChatId)
      const forkMember = forkRes.group.members.find(m => m.chatId === forkRes.chatId)
      expect(forkMember?.joinedFromChatId).toBe(forkSourceChatId)
      expect(forkMember?.joinSkipReason).toBe('forked-from-group')
    } finally {
      await pool.disposeAll()
    }

    // D165 guard: Reload from disk in a fresh pool -> EVERY `joinSkipReason` & `joinedFromChatId` MUST survive restart!
    const { pool: reloaded } = makePool(dir)
    try {
      const reloadedA = reloaded.listGroups().find(g => g.id === groupAId)!
      const reloadedB = reloaded.listGroups().find(g => g.id === groupBId)!
      const mOwner = reloadedA.members.find(m => m.chatId === ownerMemberChatId)
      const mNonDirect = reloadedA.members.find(m => m.chatId === nonDirectMemberChatId)
      const mFork = reloadedB.members.find(m => m.chatId === forkMemberChatId)
      expect(mOwner?.joinSkipReason).toBe('owner-bound')
      expect(mOwner?.joinedFromChatId).toBe(ownerSkippedChatId)
      expect(mNonDirect?.joinSkipReason).toBe('non-direct')
      expect(mNonDirect?.joinedFromChatId).toBe(nonDirectSkippedChatId)
      expect(mFork?.joinSkipReason).toBe('forked-from-group')
      expect(mFork?.joinedFromChatId).toBe(forkSourceChatId)
    } finally {
      await reloaded.disposeAll()
    }
  })
})
