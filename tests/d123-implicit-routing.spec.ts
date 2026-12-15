/**
 * D123 Implicit Routing Position Fix (User Decision A):
 * Implicit routing MUST follow the visually bottom-most member card in the Group Room stream —
 * an earlier Bot still running higher up in the stream MUST NEVER hijack routing from a Bot
 * that replied below it!
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveImplicitGroupReplyTarget } from '../src/group-reply-target.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpSessionSpec } from '../src/connection.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_SERVER = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-route-'))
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

describe('D123 Implicit Routing: bottom-most member card wins (upper in-flight cannot hijack)', () => {
  const members = new Set(['chat-arch', 'chat-builder', 'chat-verif'])

  it('1. Builder completed at bottom (post #4) while Architect is still running above (post #1) -> routes to Builder', () => {
    const entries = [
      { kind: 'post' as const, seq: 1, mentions: ['chat-arch'] },
      { kind: 'post' as const, seq: 4, mentions: ['chat-builder'] },
      { kind: 'reply' as const, seq: 5, inReplyToSeq: 4, chatId: 'chat-builder', stopReason: 'completed' },
    ]
    const inFlight = [
      { chatId: 'chat-arch', startedAt: 1000, inReplyToSeq: 1 },
    ]
    expect(resolveImplicitGroupReplyTarget(entries, members, 'chat-arch', inFlight)).toEqual({
      chatId: 'chat-builder',
      reason: 'last-replier',
    })
  })

  it('2. Bottom-most card is a running Bot (post #4) above an earlier completed reply (post #1) -> routes to running Bot', () => {
    const entries = [
      { kind: 'post' as const, seq: 1, mentions: ['chat-arch'] },
      { kind: 'reply' as const, seq: 2, inReplyToSeq: 1, chatId: 'chat-arch', stopReason: 'completed' },
      { kind: 'post' as const, seq: 4, mentions: ['chat-builder'], routedToLastReplier: true as const },
    ]
    const inFlight = [
      { chatId: 'chat-builder', startedAt: 2000, inReplyToSeq: 4 },
    ]
    expect(resolveImplicitGroupReplyTarget(entries, members, 'chat-arch', inFlight)).toEqual({
      chatId: 'chat-builder',
      reason: 'last-replier',
    })
  })

  it('3. Tail system notices, handoff events, or unmentioned posts skip upward to bottom-most member card (not upper running Bot)', () => {
    const entries = [
      { kind: 'post' as const, seq: 1, mentions: ['chat-arch'] },
      { kind: 'post' as const, seq: 4, mentions: ['chat-builder'] },
      { kind: 'reply' as const, seq: 5, inReplyToSeq: 4, chatId: 'chat-builder', stopReason: 'completed' },
      { kind: 'system' as const, seq: 6 },
      { kind: 'handoff' as const, seq: 7 },
      { kind: 'post' as const, seq: 8, mentions: ['chat-builder'], routedToLastReplier: true as const },
    ]
    const inFlight = [
      { chatId: 'chat-arch', startedAt: 1000, inReplyToSeq: 1 },
    ]
    expect(resolveImplicitGroupReplyTarget(entries, members, 'chat-arch', inFlight)).toEqual({
      chatId: 'chat-builder',
      reason: 'last-replier',
    })
  })

  it('4. Multi-mention same block respects call order: finished card below running card wins; running card below finished card wins', () => {
    // Post #2: `@Builder @Verif` -> Verif is at bottom (index 1) and already finished, Builder (index 0) still running -> Verif wins!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 2, mentions: ['chat-builder', 'chat-verif'] },
        { kind: 'reply', seq: 3, inReplyToSeq: 2, chatId: 'chat-verif', stopReason: 'completed' },
      ],
      members,
      'chat-arch',
      [{ chatId: 'chat-builder', startedAt: 1000, inReplyToSeq: 2 }],
    )).toEqual({ chatId: 'chat-verif', reason: 'last-replier' })

    // Post #2: `@Verif @Builder` -> Builder is at bottom (index 1) and still running, Verif (index 0) finished -> Builder wins!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 2, mentions: ['chat-verif', 'chat-builder'] },
        { kind: 'reply', seq: 3, inReplyToSeq: 2, chatId: 'chat-verif', stopReason: 'completed' },
      ],
      members,
      'chat-arch',
      [{ chatId: 'chat-builder', startedAt: 1000, inReplyToSeq: 2 }],
    )).toEqual({ chatId: 'chat-builder', reason: 'last-replier' })
  })

  it('5. Host postToGroupRoom end-to-end: unmentioned post routes to Builder at bottom instead of steering Architect running above', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const holdArch = join(dir, 'hold-arch')
    writeFileSync(holdArch, '1')

    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: name,
      specBase: {
        spawn: nodeSpawn,
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        disposeGraceMs: 500,
        disposeEofGraceMs: 250,
        env: { ...process.env as Record<string, string>, ...env },
      } as Omit<AcpSessionSpec, 'cwd'>,
    })
    const archSpec = makeSpec('arch-backend', { MOCK_PROMPT_HOLD: holdArch, MOCK_TEXT: 'arch done' })
    const builderSpec = makeSpec('builder-backend', { MOCK_TEXT: 'builder done' })

    const pool = new AcpSessionPool({
      specBase: archSpec.specBase,
      backends: new Map([['arch-backend', archSpec], ['builder-backend', builderSpec]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const botArch = pool.createBot({ name: 'Architect', purpose: 'Design', backend: 'arch-backend', defaultCwd: cwd })
    const botBuilder = pool.createBot({ name: 'Builder', purpose: 'Build', backend: 'builder-backend', defaultCwd: cwd })
    const chatArch = await pool.startBotChat(botArch.id)
    const chatBuilder = await pool.startBotChat(botBuilder.id)
    const group = pool.createGroup({
      name: 'G',
      hostChatId: chatArch.chatId,
      members: [{ chatId: chatArch.chatId }, { chatId: chatBuilder.chatId }],
    })

    // 1. Start Architect (held in flight on post #1)
    const r1 = pool.postToGroupRoom(group.id, '@Architect 跑长任务')
    const deadline = Date.now() + 5_000
    while (pool.chatInfo(chatArch.chatId)?.inFlight === undefined && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(pool.chatInfo(chatArch.chatId)?.inFlight).toBeDefined()

    // 2. Ask Builder and wait for Builder to finish at the bottom of the stream!
    const r2 = pool.postToGroupRoom(group.id, '@Builder 修这个按钮')
    await Promise.all(r2.wakes)

    // 3. Send unmentioned follow-up -> MUST wake Builder (NOT steer Architect)!
    const r3 = pool.postToGroupRoom(group.id, '再改下文案')
    expect(r3.wokenChatIds).toEqual([chatBuilder.chatId])
    expect(r3.steeredChatIds).toEqual([])
    await Promise.all(r3.wakes)

    rmSync(holdArch, { force: true })
    await Promise.all(r1.wakes)
  })

  it('6. Focus Direct turns (direct: true collapsed strip) NEVER hijack Group Room implicit routing', () => {
    // ① Architect replied in Group Room (seq 2), then Verif replied in Focus Direct (post seq 3 direct:true, reply seq 4)
    //    -> implicit routing MUST stay on Architect, NOT Verif!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-arch'] },
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-arch', stopReason: 'completed' },
        { kind: 'post', seq: 3, mentions: ['chat-verif'], direct: true },
        { kind: 'reply', seq: 4, inReplyToSeq: 3, chatId: 'chat-verif', stopReason: 'completed' },
      ],
      members,
      'chat-builder',
    )).toEqual({ chatId: 'chat-arch', reason: 'last-replier' })

    // Running Focus Direct turn below Architect's group reply -> Architect still wins!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-arch'] },
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-arch', stopReason: 'completed' },
        { kind: 'post', seq: 3, mentions: ['chat-verif'], direct: true },
      ],
      members,
      'chat-builder',
      [{ chatId: 'chat-verif', startedAt: 5000, inReplyToSeq: 3 }],
    )).toEqual({ chatId: 'chat-arch', reason: 'last-replier' })

    // ② ONLY Focus Direct replies exist (zero Group Room replies) -> fall back to hostChatId!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-verif'], direct: true },
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-verif', stopReason: 'completed' },
      ],
      members,
      'chat-arch',
    )).toEqual({ chatId: 'chat-arch', reason: 'host' })

    // ④ Reply itself stamped direct: true (without matching post) is also skipped
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-verif', stopReason: 'completed', direct: true },
      ],
      members,
      'chat-arch',
    )).toEqual({ chatId: 'chat-arch', reason: 'host' })
  })
})
