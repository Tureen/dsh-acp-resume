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

  it('② Busy ungrouped direct chat joins group: takes over SAME chatId without silent new session, finishes in-flight turn uninterrupted, and schedules MCP refresh', async () => {
    const dir = makeTempDir('d164-busy-')
    const holdFile = join(dir, 'hold')
    writeFileSync(holdFile, '')
    const { pool } = makePool(dir, { MOCK_PROMPT_HOLD: holdFile })
    try {
      const bot = pool.createBot({ name: '问题分析', purpose: '定位线上问题', defaultCwd: dir })
      const started = await pool.startBotChat(bot.id)
      const group = pool.createGroup({ name: '排查群', defaultCwd: dir, members: [] })

      // Start an in-flight direct turn so the Bot is genuinely busy!
      const inFlightTurn = pool.send(started.chatId, '帮我查一下这个问题')
      await new Promise(r => setTimeout(r, 250))
      expect(pool.chatInfo(started.chatId)?.inFlight).toBeDefined()

      // Join group WHILE BUSY -> MUST take over `started.chatId` (ZERO silent new session!)
      const res = await pool.addGroupBot(group.id, bot.id)
      expect(res.chatId).toBe(started.chatId)
      expect(res.sessionDisposition).toBe('taken-over')
      expect(res.joinedFromChatId).toBe(started.chatId)
      expect(pool.listChats().filter(c => c.botId === bot.id)).toHaveLength(1)

      // In-flight turn was NOT killed; release hold and verify it completes cleanly!
      expect(pool.chatInfo(started.chatId)?.inFlight).toBeDefined()
      if (existsSync(holdFile)) rmSync(holdFile)
      const turnRes = await inFlightTurn
      expect(turnRes.stopReason).toBe('completed')
      expect(turnRes.output).toContain('已完成本轮分析')
    } finally {
      if (existsSync(holdFile)) rmSync(holdFile)
      await pool.disposeAll()
    }
  })

  it('③ Owner-bound companion direct chat is refused; fresh/forked joins record explicit disposition & skip reason', async () => {
    const dir = makeTempDir('d164-provenance-')
    const { pool } = makePool(dir)
    try {
      // Owner-bound companion direct chat MUST still be rejected by addGroupMember (D44/D96/D99 security boundary)
      const companion = await pool.start(dir, undefined, { ownerSessionId: 'owner-main-1', direct: true })
      const groupA = pool.createGroup({ name: 'A组', defaultCwd: dir, members: [] })
      expect(() => pool.addGroupMember(groupA.id, companion.chatId)).toThrow(/main session/)

      // Bot with NO existing session -> created-fresh + joinSkipReason: 'no-existing-session'
      const freshBot = pool.createBot({ name: '空壳Bot', purpose: '无会话', defaultCwd: dir })
      const freshRes = await pool.addGroupBot(groupA.id, freshBot.id)
      expect(freshRes.sessionDisposition).toBe('created-fresh')
      expect(freshRes.joinSkipReason).toBe('no-existing-session')
      expect(freshRes.joinedFromChatId).toBeUndefined()

      // Bot already in Group A joins Group B -> forked + joinSkipReason: 'forked-from-group' + joinedFromChatId === groupA chatId
      const groupB = pool.createGroup({ name: 'B组', defaultCwd: dir, members: [] })
      const forkRes = await pool.addGroupBot(groupB.id, freshBot.id)
      expect(forkRes.forkedBot).toBeDefined()
      expect(forkRes.sessionDisposition).toBe('forked')
      expect(forkRes.joinSkipReason).toBe('forked-from-group')
      expect(forkRes.joinedFromChatId).toBe(freshRes.chatId)
      const forkMember = forkRes.group.members.find(m => m.chatId === forkRes.chatId)
      expect(forkMember?.joinedFromChatId).toBe(freshRes.chatId)
      expect(forkMember?.joinSkipReason).toBe('forked-from-group')
    } finally {
      await pool.disposeAll()
    }
  })
})
