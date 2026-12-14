/**
 * D117 Phase 3b (1.9.4 P0 Revision) Mutation-Guard Suite:
 * Membership changes must not kill a quiet daemon whose out-of-turn window is still open and uncapped,
 * while idle eviction (`armIdle`), cap enforcement (`maxOutOfTurnExtendMs`), and user-triggered
 * fast-idle reconnect (`sendClaimed` line 1907) keep their exact original semantics.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSessionPool } from '../src/pool.ts'
import type { TurnEvent } from '../src/turn-events.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

interface FakeConnHandle {
  readonly sid: string
  readonly disposeCalls: Array<{ readonly eofGraceMs?: number } | undefined>
  emitOutOfTurn(ev: TurnEvent): void
  resolvePendingPrompt?: () => void
}

function makePoolWithControllableConns(
  dir: string,
  opts: {
    readonly idleTimeoutMs: number
    readonly maxOutOfTurnExtendMs: number
    readonly holdPromptForSid?: (sid: string) => boolean
  },
): {
  readonly pool: AcpSessionPool
  readonly connsBySid: Map<string, FakeConnHandle>
} {
  let seq = 0
  const connsBySid = new Map<string, FakeConnHandle>()
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-agy',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: opts.idleTimeoutMs,
    maxOutOfTurnExtendMs: opts.maxOutOfTurnExtendMs,
    outOfTurnFlushMs: 500,
    dirtyMcpSettleGraceMs: 40,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++seq}`
      let outOfTurnCb: ((ev: TurnEvent) => void) | undefined
      const disposeCalls: Array<{ readonly eofGraceMs?: number } | undefined> = []
      const handle: FakeConnHandle = {
        sid,
        disposeCalls,
        emitOutOfTurn: (ev) => { outOfTurnCb?.(ev) },
      }
      connsBySid.set(sid, handle)
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise<void>(() => {}),
        setOutOfTurnObserver: (cb: ((ev: TurnEvent) => void) | undefined) => {
          outOfTurnCb = cb
        },
        prompt: async () => {
          if (opts.holdPromptForSid?.(sid) === true) {
            await new Promise<void>(resolve => {
              handle.resolvePendingPrompt = resolve
            })
          }
          return {
            output: [{ type: 'text', text: `ok-${sid}` }],
            stopReason: 'completed',
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async (disposeOpts?: { readonly eofGraceMs?: number }) => {
          disposeCalls.push(disposeOpts)
        },
      }
    },
  )
  return { pool, connsBySid }
}

describe('D117 Phase 3b — 1.9.4 P0 Revision (hasOpenOutOfTurnWindow vs hasRecentOutOfTurnActivity)', () => {
  it('Mutation Guard #1: quiet daemon silent longer than idleTimeoutMs (kept alive by peer-in-flight) survives membership change instead of being killed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3b-m1-'))
    tempDirs.push(dir)

    // Hold Bot B's prompt so peer-in-flight disarms Bot A's idle timer while Bot A stays silent past idleTimeoutMs.
    let holdB = false
    const { pool, connsBySid } = makePoolWithControllableConns(dir, {
      idleTimeoutMs: 120,
      maxOutOfTurnExtendMs: 5_000,
      holdPromptForSid: (sid) => holdB && sid === 'rem-2',
    })
    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'B', defaultCwd: dir })
      const botC = pool.createBot({ name: '评审员', purpose: 'C', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId // rem-1
      const chatB = (await pool.startBotChat(botB.id)).chatId // rem-2
      await pool.startBotChat(botC.id) // rem-3
      const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }, { chatId: chatB }] })

      // Turn 1 on Bot A opens its group connection and finishes cleanly.
      const pA = pool.postToGroupRoom(group.id, '@架构师 启动后台巡检')
      await Promise.all(pA.wakes)
      const connA = connsBySid.get('rem-1')!

      // Bot A emits one out-of-turn work frame, opening its out-of-turn window.
      connA.emitOutOfTurn({ seq: 1, kind: 'text', text: 'daemon started quietly' })

      // Sibling Bot B starts a long turn -> disarms Bot A's idle timer (1.9.4 keep-alive).
      holdB = true
      const pB = pool.postToGroupRoom(group.id, '@构建师 跑长构建')
      await sleep(30)

      // Wait LONGER than idleTimeoutMs (120ms): Bot A's last out-of-turn update is now stale (> 120ms),
      // so narrow `hasRecentOutOfTurnActivity` is FALSE, while wide `hasOpenOutOfTurnWindow` is TRUE!
      await sleep(160)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(true)

      // Membership change: Bot C joins the group while Bot A is quiet past idleTimeoutMs!
      await pool.addGroupBot(group.id, botC.id)
      await sleep(30)

      // MUST NOT have killed Bot A!
      expect(connA.disposeCalls).toHaveLength(0)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(true)

      // Once Bot B finishes, Bot A's idle timer is re-armed and releases Bot A cleanly after idleTimeoutMs.
      connsBySid.get('rem-2')?.resolvePendingPrompt?.()
      await Promise.all(pB.wakes)
      await sleep(220)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)
    } finally {
      await pool.disposeAll()
    }
  })

  it('Mutation Guard #2: capped out-of-turn window (outOfTurnCapHit or elapsed >= maxOutOfTurnExtendMs) closes normally on membership change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3b-m2-'))
    tempDirs.push(dir)

    const { pool, connsBySid } = makePoolWithControllableConns(dir, {
      idleTimeoutMs: 2_000,
      maxOutOfTurnExtendMs: 100,
    })
    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审员', purpose: 'B', defaultCwd: dir })
      const botC = pool.createBot({ name: '测试员', purpose: 'C', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      await pool.startBotChat(botB.id)
      await pool.startBotChat(botC.id)
      const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }] })

      const pA = pool.postToGroupRoom(group.id, '@架构师 启动')
      await Promise.all(pA.wakes)
      const connA = connsBySid.get('rem-1')!

      // Open out-of-turn window, then wait past maxOutOfTurnExtendMs (100ms) WITHOUT any new event (wall-clock cap).
      connA.emitOutOfTurn({ seq: 1, kind: 'text', text: 'step 1' })
      await sleep(140)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(true)

      // Membership change after window elapsed past 2h cap -> MUST close immediately!
      await pool.addGroupBot(group.id, botB.id)
      await sleep(40)
      expect(connA.disposeCalls).toHaveLength(1)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)

      // Sub-case (b): explicit outOfTurnCapHit=true ALSO cancels hasBackgroundWorkFlag preservation!
      const pA2 = pool.postToGroupRoom(group.id, '@架构师 第二次启动')
      await Promise.all(pA2.wakes)
      const liveMap = (pool as unknown as { live: Map<string, { outOfTurnCapHit?: boolean; hasBackgroundWorkFlag?: boolean; outOfTurnWindowStart?: number }> }).live
      const liveA = liveMap.get(chatA)!
      liveA.outOfTurnWindowStart = Date.now()
      liveA.hasBackgroundWorkFlag = true
      liveA.outOfTurnCapHit = true

      await pool.addGroupBot(group.id, botC.id)
      await sleep(40)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)
    } finally {
      await pool.disposeAll()
    }
  })

  it('Mutation Guard #3: idle member with no out-of-turn window still closes immediately with fast 600ms EOF grace on membership change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3b-m3-'))
    tempDirs.push(dir)

    const { pool, connsBySid } = makePoolWithControllableConns(dir, {
      idleTimeoutMs: 2_000,
      maxOutOfTurnExtendMs: 5_000,
    })
    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审员', purpose: 'B', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      await pool.startBotChat(botB.id)
      const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }] })

      const pA = pool.postToGroupRoom(group.id, '@架构师 正常回复')
      await Promise.all(pA.wakes)
      const connA = connsBySid.get('rem-1')!
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(true)

      // Never had an out-of-turn window -> membership change closes immediately with fast 600ms grace.
      await pool.addGroupBot(group.id, botB.id)
      await sleep(40)
      expect(connA.disposeCalls).toHaveLength(1)
      expect(connA.disposeCalls[0]?.eofGraceMs).toBe(600)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)
    } finally {
      await pool.disposeAll()
    }
  })

  it('Mutation Guard #4: quiet daemon preserved across membership change still releases on its existing idle timer without hanging or resetting countdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3b-m4-'))
    tempDirs.push(dir)

    const { pool, connsBySid } = makePoolWithControllableConns(dir, {
      idleTimeoutMs: 180,
      maxOutOfTurnExtendMs: 5_000,
    })
    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审员', purpose: 'B', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      await pool.startBotChat(botB.id)
      const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }] })

      const pA = pool.postToGroupRoom(group.id, '@架构师 启动')
      await Promise.all(pA.wakes)
      const connA = connsBySid.get('rem-1')!

      // Emit one work update at t=0 -> arms 180ms idle timer.
      connA.emitOutOfTurn({ seq: 1, kind: 'text', text: 'daemon tick 1' })

      // At t=90ms (halfway through idle countdown), membership changes -> Bot A is preserved,
      // AND its existing idle timer is NOT reset back to +180ms!
      await sleep(90)
      await pool.addGroupBot(group.id, botB.id)
      expect(connA.disposeCalls).toHaveLength(0)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(true)

      // At t=220ms (~40ms past original 180ms deadline, well before 90+180=270ms reset deadline!),
      // Bot A MUST already be released by the original idle timer!
      await sleep(130)
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)
    } finally {
      await pool.disposeAll()
    }
  })

  it('Mutation Guard #5: metadata events never extend idle timer via wide predicate, and user send on quiet dirtyMcp chat keeps fast 600ms EOF grace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3b-m5-'))
    tempDirs.push(dir)

    let holdB = false
    const { pool, connsBySid } = makePoolWithControllableConns(dir, {
      idleTimeoutMs: 140,
      maxOutOfTurnExtendMs: 5_000,
      holdPromptForSid: (sid) => holdB && sid === 'rem-2',
    })
    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'B', defaultCwd: dir })
      const botC = pool.createBot({ name: '评审员', purpose: 'C', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      await pool.startBotChat(botC.id)
      const group = pool.createGroup({ name: 'G', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }, { chatId: chatB }] })

      // Part A: Non-work metadata events (`info`, `user_text`) arriving while window is open do NOT extend idle timer.
      const pA1 = pool.postToGroupRoom(group.id, '@架构师 第一轮')
      await Promise.all(pA1.wakes)
      const connA1 = connsBySid.get('rem-1')!
      connA1.emitOutOfTurn({ seq: 1, kind: 'text', text: 'initial work' })
      // Pump metadata chatter every 40ms across 200ms (> idleTimeoutMs 140ms)
      for (let i = 0; i < 5; i += 1) {
        await sleep(45)
        connA1.emitOutOfTurn({ seq: 10 + i, kind: 'info', title: `meta-${i}` })
        connA1.emitOutOfTurn({ seq: 20 + i, kind: 'user_text', text: 'echo' })
      }
      expect(pool.listChats().find(c => c.chatId === chatA)?.active).toBe(false)

      // Part B: Line 1907 fastIdle stays narrow — when Bot A is preserved past idleTimeoutMs by peer-in-flight +
      // membership change, a new user prompt on Bot A closes with fast 600ms EOF grace (not 3000ms).
      const pA2 = pool.postToGroupRoom(group.id, '@架构师 第二轮')
      await Promise.all(pA2.wakes)
      const connA2 = connsBySid.get('rem-1')!
      connA2.emitOutOfTurn({ seq: 1, kind: 'text', text: 'quiet daemon start' })

      holdB = true
      const pB = pool.postToGroupRoom(group.id, '@构建师 长任务')
      await sleep(30)
      await sleep(160) // now stale > idleTimeoutMs (140ms), yet window < maxOutOfTurnExtendMs (5000ms)
      await pool.addGroupBot(group.id, botC.id) // preserved in dirtyMcpChats!
      expect(connA2.disposeCalls).toHaveLength(0)

      // Now user sends a new prompt to Bot A -> line 1907 uses narrow hasRecentOutOfTurnActivity (false) -> fast 600ms grace!
      const pA3 = pool.postToGroupRoom(group.id, '@架构师 立刻汇报')
      await Promise.all(pA3.wakes)
      expect(connA2.disposeCalls).toHaveLength(1)
      expect(connA2.disposeCalls[0]?.eofGraceMs).toBe(600)

      connsBySid.get('rem-2')?.resolvePendingPrompt?.()
      await Promise.all(pB.wakes)
    } finally {
      await pool.disposeAll()
    }
  })
})
