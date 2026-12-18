// @vitest-environment jsdom
/**
 * D123 H3 + H4:
 * - H3: `workbenchSteer` on a grouped Bot appends `{ kind: 'post', steered: true, direct: true, mentions: [chatId] }`
 *       to `groups/<groupId>.jsonl`, and `buildFocusedFlowItems` places the steer post bubble right above the running/settled reply.
 * - H4: `resetChatSession` writes `{ kind: 'system', event: 'session-rebuilt', chatId }`, and `buildFocusedFlowItems`
 *       preserves ONLY this Bot's `session-rebuilt` system divider in chronological position (filtering out other members' notices).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import type { AcpSessionSpec } from '../src/connection.ts'
import type { PanelChat, PanelGroupRoomEntry } from '../src/client/face.ts'
import { buildOrderedRoomFlowItems } from '../src/client/room-flow-order.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_SERVER = join(process.cwd(), 'tests', 'mock-acp-server.ts')

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-h3h4-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D123 H3 + H4: Focus Direct steer logging & session-rebuilt divider', () => {
  it('H3: workbenchSteer on a grouped Bot records a steered direct post in the group room log', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const holdFile = join(dir, 'hold')
    const readyFile = join(dir, 'ready')
    const steerFile = join(dir, 'steer.log')
    writeFileSync(holdFile, '1')

    const specBase: Omit<AcpSessionSpec, 'cwd'> = {
      spawn: nodeSpawn,
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      steerMode: 'ext',
      disposeGraceMs: 500,
      disposeEofGraceMs: 250,
      env: {
        ...process.env as Record<string, string>,
        MOCK_PROMPT_HOLD: holdFile,
        MOCK_READY_FILE: readyFile,
        MOCK_STEER_FILE: steerFile,
        MOCK_TEXT: 'done after steer',
      },
    }
    const pool = new AcpSessionPool({
      specBase,
      backends: new Map<string, BackendSpec>([['default', { name: 'default', description: 'mock', specBase }]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'Builder', purpose: 'Build', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'G', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', {
      value: { peer: { principal: { kind: 'owner' } } },
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    // Start an in-flight Focus Direct turn
    const { wake } = pool.postToGroupMember(group.id, chat.chatId, '开始跑任务', { direct: true })
    // Wait until prompt is actually held in flight
    const deadline = Date.now() + 5_000
    while (pool.chatInfo(chat.chatId)?.inFlight === undefined && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(pool.chatInfo(chat.chatId)?.inFlight).toBeDefined()

    // Steer via panel.workbenchSteer (Focus Direct View's steer path)
    const steerRes = await panel.workbenchSteer(chat.chatId, '补充一下：顺便核一下单测')
    expect(steerRes.queued).toBe(true)

    // Release turn and await settlement
    rmSync(holdFile, { force: true })
    await wake

    const roomEntries = pool.readGroupPosts(group.id)
    const steerPost = roomEntries.find(
      e => e.kind === 'post' && e.steered === true && e.direct === true && e.text.includes('补充一下：顺便核一下单测'),
    )
    expect(steerPost).toBeDefined()
    expect(steerPost?.kind === 'post' && steerPost.mentions).toEqual([chat.chatId])

    await ctx.fiber.dispose()
  })

  it('H3 + H4: buildOrderedRoomFlowItems in Focus Direct mode renders steered post above reply AND keeps only this Bot session-rebuilt divider', () => {
    const memberA = {
      chatId: 'chat-a',
      name: 'Builder',
      chat: {
        chatId: 'chat-a',
        remoteSessionId: 'rem-a',
        cwd: '/tmp/ws',
        backend: 'default',
        backendDisplay: 'kiro-cli',
        backendCount: 1,
        active: true,
        lastActive: 5000,
        steer: 'supported',
      } as PanelChat,
    }
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '任务一', mentions: ['chat-a'], mentionNames: ['Builder'], direct: true },
      { kind: 'post', seq: 2, at: 1500, author: 'user', text: '补充条件', mentions: ['chat-a'], mentionNames: ['Builder'], steered: true, direct: true },
      { kind: 'reply', seq: 3, at: 2000, inReplyToSeq: 1, chatId: 'chat-a', authorName: 'Builder', cwd: '/tmp/ws', turnSeq: 1, output: '已完成任务一', stopReason: 'completed', durationMs: 1000 },
      { kind: 'system', seq: 4, at: 2500, event: 'session-rebuilt', chatId: 'chat-a', authorName: 'Builder' },
      { kind: 'system', seq: 5, at: 2600, event: 'session-rebuilt', chatId: 'chat-other', authorName: 'Other' },
      { kind: 'system', seq: 6, at: 2700, event: 'member-joined', chatId: 'chat-a', authorName: 'Builder' },
      { kind: 'post', seq: 7, at: 3000, author: 'user', text: '任务二', mentions: ['chat-a'], mentionNames: ['Builder'], direct: true },
      { kind: 'reply', seq: 8, at: 3500, inReplyToSeq: 7, chatId: 'chat-a', authorName: 'Builder', cwd: '/tmp/ws', turnSeq: 2, output: '新会话回答', stopReason: 'completed', durationMs: 500 },
    ]

    const flow = buildOrderedRoomFlowItems({
      scopedEntries: entries,
      membersByChatId: new Map([[memberA.chatId, memberA]]),
      connectingMembers: [],
      roomRunningMembers: [],
      focusedMember: memberA,
    })

    // D130 D1 (revises D123 H3 hoisting): Steer Post 2 is NOT hoisted above Reply 3; it is attached
    // via `steeredPosts` on Reply 3 for inline single-turn segmentation, while System(session-rebuilt, seq 4) stays intact.
    expect(flow.map(i => `${i.kind}:${i.kind === 'post' || i.kind === 'reply' || i.kind === 'system' ? i.entry.seq : 'x'}`)).toEqual([
      'post:1',
      'reply:3',
      'system:4',
      'post:7',
      'reply:8',
    ])
    const reply3 = flow[1]
    expect(reply3?.kind === 'reply' && reply3.steeredPosts?.map(p => p.seq)).toEqual([2])
  })
})
