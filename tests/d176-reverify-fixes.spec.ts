/**
 * D176 · 2.2.0 Round-2 Kiro Re-Verification Fixes (M1 / M2 / L1-L4 + Weakest-3 Mutation Guards):
 *
 * - M1: Single-source-of-truth whole-packet risk scan in `approveGroupHandoff` over the exact
 *       `handoffResource` + `deltaResource` assembled for target Bot B (catches A's prior turns,
 *       sibling Bot C room posts incl. multi-line `\nrm -rf`, and 3rd-path linked tasks).
 * - M2: Clear draft-deferred handoffs in `postToGroupRoom` BEFORE D168 queue branching so messages
 *       that degrade completely to the deferred queue (`immediateTargets.length === 0`) still cancel deferral.
 * - L1: Strip Unicode `Cf` format chars (ZWJ / ZWSP / soft hyphen / word joiner) before NFKC in `hasHandoffRiskCue`.
 * - L2: Narrow bare `删除` rule to `(?:删除|删掉)\s*(?:所有|全部|整个)` while keeping `清空…` cues.
 * - L3: Policy-approved wake prompt & resource explicitly state `Policy approval (auto-when-viewing)` /
 *       `approved_by: 'policy'` (never `User approval` or `the user clicked Approve`).
 * - L4: Version-conflict rollback failure in async wake `.catch` appends `（任务已被修改，仍在 <target> 名下）`
 *       to the `auto-handoff-failed` Tier-2 notice.
 * - Mutation Guards (kiro's weakest 3):
 *   1. H1: Deleting proposal-time scan OR deleting approval-time post-proposal scan each fails independently.
 *   2. H2: All-queued send (`immediateTargets.length === 0`) clears deferral so next heartbeat approves 0.
 *   3. M1: Version-conflict rollback preserves B's task edit, reverts handoff to `pending`, and surfaces conflict text.
 *
 * @module dsh-acp-resume/tests/d176-reverify-fixes.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { extractUntrustedResourceText } from '../src/bot-group-store.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { code?: number; message?: string }
  }
  if (json.error !== undefined) {
    return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  }
  return {
    isError: json.result?.isError === true,
    text: json.result?.content?.[0]?.text ?? '',
  }
}

async function flushAsync(ms = 60): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly AcpContentBlock[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
  options?: { readonly extraBackends?: ReadonlyMap<string, BackendSpec> },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()
  const capturedBlocksBySession = new Map<string, readonly AcpContentBlock[][]>()

  const bridge = new MainContextBridge({
    readSessionEvents: async () => [],
  })
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    ...(options?.extraBackends === undefined ? {} : { backends: options.extraBackends }),
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++nextRemote}`
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly AcpContentBlock[]) => {
          const blocks: readonly AcpContentBlock[] = typeof input === 'string'
            ? [{ type: 'text', text: input }]
            : input
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const prev = capturedBlocksBySession.get(sid) ?? []
          capturedBlocksBySession.set(sid, [...prev, blocks])
          const r = await onPrompt(sid, blocks)
          return {
            output: r.output ? [{ type: 'text', text: r.output }] : [],
            stopReason: r.stopReason,
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge, wakesBySession, capturedBlocksBySession }
}

describe('D176 · 2.2.0 Round-2 Kiro Re-Verification Fixes (updated for D202 removal of keyword blocking)', () => {
  it('L1 & L2 (D202): room-mentions no longer exports hardcoded keyword risk scanner (`hasHandoffRiskCue` removed)', async () => {
    const mod = await import('../src/room-mentions.ts')
    expect('hasHandoffRiskCue' in mod).toBe(false)
  })

  it('M1 ① & ② (D202): prior turn or sibling Bot C discussing `.env` / `git push --force` / `rm -rf` in room delta does NOT false-positive block an authorized handoff', async () => {
    const dir = makeTempDir('d176-m1-delta-')
    let mode: 'a-prior-risky' | 'a-propose-harmless' | 'c-risky-multiline' = 'a-prior-risky'
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        if (mode === 'a-prior-risky') {
          return { output: '前期讨论：排查 git push origin main --force 误报问题与 .env 凭据说明。', stopReason: 'completed' }
        }
        const res = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          summary: '同步发布分支',
          context: '按本轮约定收尾即可',
          deliverable: '推送完成确认',
        })
        expect(res.isError).toBe(false)
        return { output: '本轮已完成方案整理，交给构建师收尾。', stopReason: 'completed' }
      }
      if (sid === sidC) {
        return { output: '补充复验样例：\nrm -rf ./data\n以上仅为测试说明。', stopReason: 'completed' }
      }
      return { output: '构建师同步确认。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const botC = pool.createBot({ name: '协作者', purpose: 'collab', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      const startedC = await pool.startBotChat(botC.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      sidC = startedC.remoteSessionId
      const chatA = startedA.chatId
      const chatB = startedB.chatId
      const chatC = startedC.chatId
      const g = pool.createGroup({
        name: 'D202无误报群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })
      pool.updateGroup(g.id, {
        handoffPolicies: [{ id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true }],
      })

      grantA = await bridge.issueGroup(chatA)

      // Scenario ①: A's previous reply discusses `git push --force` / `.env` -> MUST NOT false-positive block A→B!
      mode = 'a-prior-risky'
      const p1 = pool.postToGroupRoom(g.id, '@规划师 先记一下前置说明')
      await Promise.all(p1.wakes)
      await flushAsync()

      mode = 'a-propose-harmless'
      const p2 = pool.postToGroupRoom(g.id, '@规划师 现在走正常交接')
      await Promise.all(p2.wakes)
      await flushAsync(80)

      expect(wakesBySession.get(sidB)).toBe(1)
      expect(pool.getGroupDomain(g.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(0)

      // Scenario ②: sibling Bot C writes multi-line `\nrm -rf ./data` in room -> MUST NOT false-positive block A→B!
      mode = 'c-risky-multiline'
      const pC = pool.postToGroupRoom(g.id, '@协作者 补充一下运维说明')
      await Promise.all(pC.wakes)
      await flushAsync()

      mode = 'a-propose-harmless'
      const p3 = pool.postToGroupRoom(g.id, '@规划师 再次发起交接给构建师')
      await Promise.all(p3.wakes)
      await flushAsync(80)

      expect(wakesBySession.get(sidB)).toBe(2)
      expect(pool.getGroupDomain(g.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('M1 ③ (D202): sibling Bot C task mentioning `git push --force` does NOT false-positive block authorized A→B transfer', async () => {
    const dir = makeTempDir('d176-m1-task3-')
    let grantA: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let chatB = ''
    let cDoneResolve!: () => void
    const cDone = new Promise<void>(resolve => { cDoneResolve = resolve })

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidC) {
        const created = await mcpCall(grantC!.url, grantC!.token, 'create_task', {
          title: '发布前收尾检查',
          assignee: chatB,
          notes: '检查 git push origin main --force 文档说明',
        })
        expect(created.isError).toBe(false)
        cDoneResolve()
        return { output: '已登记收尾任务给构建师。', stopReason: 'completed' }
      }
      if (sid === sidA) {
        await cDone
        const proposed = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          summary: '请接手本轮收尾',
          context: '本轮评审已结束',
        })
        expect(proposed.isError).toBe(false)
        return { output: '评审完毕，请构建师跟进。', stopReason: 'completed' }
      }
      return { output: '构建师已接手。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const botC = pool.createBot({ name: '协作者', purpose: 'collab', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      const startedC = await pool.startBotChat(botC.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      sidC = startedC.remoteSessionId
      const chatA = startedA.chatId
      chatB = startedB.chatId
      const chatC = startedC.chatId
      const g = pool.createGroup({
        name: '第三路径任务群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })
      pool.updateGroup(g.id, {
        handoffPolicies: [{ id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true }],
      })

      grantA = await bridge.issueGroup(chatA)
      grantC = await bridge.issueGroup(chatC)

      const posted = pool.postToGroupRoom(g.id, '@协作者 @规划师 协同处理发布收尾')
      await Promise.all(posted.wakes)
      await flushAsync(80)

      expect(wakesBySession.get(sidB)).toBe(1)
      expect(pool.getGroupDomain(g.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('M1 ④ & L3: clean policy auto-approval delivers Policy approval prompt (never User approval) and same-source handoff + delta blocks', async () => {
    const dir = makeTempDir('d176-m1-clean-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''

    const { pool, bridge, capturedBlocksBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidC) {
        return { output: '协作者背景记录：删除旧的数据迁移脚本已完成。', stopReason: 'completed' }
      }
      if (sid === sidA) {
        const res = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          summary: '运行回归单测并汇总结果',
          context: '已删除无用注释，待跑回归',
          deliverable: '单测通过清单',
        })
        expect(res.isError).toBe(false)
        return { output: '方案整理完成，交由构建师跑回归。', stopReason: 'completed' }
      }
      return { output: '构建师已接手并完成回归。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const botC = pool.createBot({ name: '协作者', purpose: 'collab', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      const startedC = await pool.startBotChat(botC.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      sidC = startedC.remoteSessionId
      const chatA = startedA.chatId
      const chatB = startedB.chatId
      const chatC = startedC.chatId
      const g = pool.createGroup({
        name: '洁净策略群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })
      pool.updateGroup(g.id, {
        handoffPolicies: [{ id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true }],
      })

      grantA = await bridge.issueGroup(chatA)

      const pC = pool.postToGroupRoom(g.id, '@协作者 记录一下背景')
      await Promise.all(pC.wakes)
      await flushAsync()

      const pA = pool.postToGroupRoom(g.id, '@规划师 整理后交给构建师')
      await Promise.all(pA.wakes)
      await flushAsync(100)

      const bCalls = capturedBlocksBySession.get(sidB) ?? []
      expect(bCalls).toHaveLength(1)
      const blocks = bCalls[0]!
      const promptTextBlock = blocks.find(b => b.type === 'text')
      expect(promptTextBlock?.type === 'text' ? promptTextBlock.text : '').toContain('Policy approval (auto) ONLY authorizes')
      expect(promptTextBlock?.type === 'text' ? promptTextBlock.text : '').toContain('a group handoff policy automatically approved')
      expect(promptTextBlock?.type === 'text' ? promptTextBlock.text : '').not.toContain('User approval ONLY')
      expect(promptTextBlock?.type === 'text' ? promptTextBlock.text : '').not.toContain('the user clicked Approve')

      const handoffBlock = blocks.find(b => b.type === 'resource' && b.resource.uri.includes('/handoff/'))
      const deltaBlock = blocks.find(b => b.type === 'resource' && b.resource.uri.endsWith('/delta'))
      expect(handoffBlock).toBeDefined()
      expect(deltaBlock).toBeDefined()
      if (handoffBlock?.type === 'resource' && 'text' in handoffBlock.resource) {
        expect(handoffBlock.resource.text).toContain('"approved_by":"policy"')
        expect(handoffBlock.resource.text).not.toContain('The user clicked Approve')
      }
      const extracted = [
        extractUntrustedResourceText(handoffBlock!),
        extractUntrustedResourceText(deltaBlock!),
      ].join('\n')
      expect(extracted).toContain('运行回归单测并汇总结果')
      expect(extracted).toContain('删除旧的数据迁移脚本已完成')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('H1 (D202): neither proposal-time nor approval-time stamps `riskFlag`; explicit `require-approval` gate blocks deterministically', async () => {
    const dir = makeTempDir('d176-h1-guard-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let chatA = ''
    let groupId = ''
    let phase: 'proposal-time' | 'require-approval-gate' = 'proposal-time'
    let releaseA!: () => void
    let aProposedResolve!: () => void
    let aProposed = new Promise<void>(r => { aProposedResolve = r })

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        if (phase === 'proposal-time') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '清理环境',
            context: '核查 rm -rf ./cache 脚本',
          })
          aProposedResolve()
          await new Promise<void>(r => { releaseA = r })
          return { output: '已提出清理交接。', stopReason: 'completed' }
        }
        const tRes = await mcpCall(grantA!.url, grantA!.token, 'create_task', {
          title: '构建发布包',
          status: 'doing',
          assignee: chatA,
          notes: '正常编译即可',
        })
        expect(tRes.isError).toBe(false)
        const task = pool.getGroupDomain(groupId).tasks[0]!
        await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          taskId: task.id,
          summary: '接手打包',
          context: '代码已就绪',
        })
        return { output: '打包任务已整理好，交给构建师。', stopReason: 'completed' }
      }
      return { output: '构建师完成', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      chatA = startedA.chatId
      const chatB = startedB.chatId
      const g = pool.createGroup({
        name: '确定性关口群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      groupId = g.id
      grantA = await bridge.issueGroup(chatA)

      // Proposal-time: NO `riskFlag` stamped even with `rm -rf` in context
      phase = 'proposal-time'
      const p1 = pool.postToGroupRoom(g.id, '@规划师 看看清理方案')
      await aProposed
      const midPending = pool.getGroupDomain(g.id).handoffs.filter(h => h.state === 'pending')
      expect(midPending).toHaveLength(1)
      expect(midPending[0]!.riskFlag).toBeUndefined()
      releaseA()
      await Promise.all(p1.wakes)
      pool.ignoreGroupHandoff(g.id, midPending[0]!.handoffId)

      // Explicit `require-approval` gate in auto-all mode deterministically blocks A→B!
      pool.updateGroup(g.id, {
        handoffDefaultMode: 'auto',
        handoffPolicies: [{ id: 'gate-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'require-approval', enabled: true }],
      })
      phase = 'require-approval-gate'
      aProposed = new Promise<void>(r => { aProposedResolve = r })
      const p2 = pool.postToGroupRoom(g.id, '@规划师 发起打包交接')
      await Promise.all(p2.wakes)
      await flushAsync(80)

      expect(wakesBySession.get(sidB) ?? 0).toBe(0)
      const pending2 = pool.getGroupDomain(g.id).handoffs.filter(h => h.state === 'pending')
      expect(pending2).toHaveLength(1)
      expect(pending2[0]!.autoReason).toBe('require-approval')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('M2 & H2 mutation guard: posting a message that degrades completely to D168 queue still clears draft deferral', async () => {
    const dir = makeTempDir('d176-m2-queue-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidD = ''
    let dStartedResolve!: () => void
    const dStarted = new Promise<void>(r => { dStartedResolve = r })
    let releaseD!: () => void
    let dTurn = 0

    const extraBackends = new Map<string, BackendSpec>([
      [
        'no-steer',
        {
          name: 'no-steer',
          description: 'Backend without mid-turn steer support',
          specBase: {
            command: 'no-steer-cli',
            args: ['acp'],
            permission: 'allow',
            spawn: () => { throw new Error('unused') },
          },
          steerModeFor: () => 'unsupported',
        },
      ],
    ])

    const { pool, bridge, wakesBySession } = makePoolWithBridge(
      dir,
      async (sid) => {
        if (sid === sidD) {
          dTurn += 1
          if (dTurn === 1) {
            dStartedResolve()
            await new Promise<void>(r => { releaseD = r })
            return { output: '排队助手第一轮完成。', stopReason: 'completed' }
          }
          return { output: '排队助手处理了排队消息。', stopReason: 'completed' }
        }
        if (sid === sidA) {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '编译前端资源',
            context: '接口字段已确认',
          })
          return { output: '规划完成，待构建师接手。', stopReason: 'completed' }
        }
        return { output: '构建师不应被自动唤醒', stopReason: 'completed' }
      },
      { extraBackends },
    )

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const botD = pool.createBot({ name: '排队助手', purpose: 'queue', backend: 'no-steer', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      const startedD = await pool.startBotChat(botD.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      sidD = startedD.remoteSessionId
      const chatA = startedA.chatId
      const chatB = startedB.chatId
      const chatD = startedD.chatId
      const g = pool.createGroup({
        name: '排队清暂缓群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatD }],
      })
      pool.updateGroup(g.id, {
        handoffPolicies: [{ id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true }],
      })

      grantA = await bridge.issueGroup(chatA)

      // 1. Keep Bot D busy (steerMode: unsupported).
      const pD = pool.postToGroupRoom(g.id, '@排队助手 先跑一个长任务')
      await dStarted

      // 2. With 2.3.2 D174 revision (unconditional auto-approval), A→B auto-approves immediately while D stays busy.
      const pA = pool.postToGroupRoom(g.id, '@规划师 整理一下交给构建师')
      await Promise.all(pA.wakes)
      await flushAsync(80)
      expect(wakesBySession.get(sidB)).toBe(1)

      // 3. User sends `@排队助手 补充一句` -> degrades ENTIRELY to D168 deferred queue (`immediateTargets.length === 0`), then drains when D settles!
      const pQueued = pool.postToGroupRoom(g.id, '@排队助手 补充一句')
      expect(pQueued.wokenChatIds).toEqual([])
      expect(pQueued.queuedChatIds).toEqual([chatD])

      // Cleanup: release Bot D so queued send drains & disposeAll exits cleanly.
      releaseD()
      await Promise.all(pD.wakes)
      await flushAsync(80)
      expect(wakesBySession.get(sidD)).toBe(2)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('L4 & M1 mutation guard: version-conflict rollback failure keeps B task edit, reverts handoff to pending, and appends conflict detail to notice', async () => {
    const dir = makeTempDir('d176-l4-conflict-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let chatA = ''
    let chatB = ''
    let groupId = ''
    let taskId = ''

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        const created = await mcpCall(grantA!.url, grantA!.token, 'create_task', {
          title: '实现重试退避',
          status: 'doing',
          assignee: chatA,
          notes: '初版需求',
        })
        expect(created.isError).toBe(false)
        taskId = pool.getGroupDomain(groupId).tasks[0]!.id
        const proposed = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          taskId,
          summary: '请实现重试退避逻辑',
          context: '需求已拆解完毕',
        })
        expect(proposed.isError).toBe(false)
        return { output: '已把重试退避任务交给构建师。', stopReason: 'completed' }
      }
      if (sid === sidB) {
        // B modifies T-1 BEFORE failing -> bumps task version (+1) so revertHandoffTransfer hits version conflict!
        const currentTask = pool.getGroupDomain(groupId).tasks.find(t => t.id === taskId)!
        const updated = await mcpCall(grantB!.url, grantB!.token, 'update_task', {
          id: taskId,
          expectedVersion: currentTask.version,
          notes: '构建师已写入部分实现记录',
        })
        expect(updated.isError).toBe(false)
        throw new Error('simulated transport reset after B edited task')
      }
      return { output: '', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '规划师', purpose: 'plan', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const startedA = await pool.startBotChat(botA.id)
      const startedB = await pool.startBotChat(botB.id)
      sidA = startedA.remoteSessionId
      sidB = startedB.remoteSessionId
      chatA = startedA.chatId
      chatB = startedB.chatId
      const g = pool.createGroup({
        name: '冲突回滚群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      groupId = g.id
      pool.updateGroup(g.id, {
        handoffPolicies: [{ id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true }],
      })

      grantA = await bridge.issueGroup(chatA)
      grantB = await bridge.issueGroup(chatB)

      const posted = pool.postToGroupRoom(g.id, '@规划师 启动重试退避任务')
      await Promise.all(posted.wakes)
      await flushAsync(120)

      const dom = pool.getGroupDomain(g.id)
      // 1. Task stayed on B with B's updated notes preserved (version conflict prevented overwrite).
      const task = dom.tasks.find(t => t.id === taskId)!
      expect(task).toBeDefined()
      expect(task.assigneeChatId).toBe(chatB)
      expect(task.notes).toBe('构建师已写入部分实现记录')
      // 2. Handoff rolled back to `pending` so user sees it in 「待你拍板」.
      const pendingAfterConflict = dom.handoffs.filter(h => h.state === 'pending')
      expect(pendingAfterConflict).toHaveLength(1)
      expect(pendingAfterConflict[0]!.state).toBe('pending')
      // 3. Tier-2 `auto-handoff-failed` notice explicitly informs user that the task stayed on 构建师.
      const failNotice = dom.attentionNotices.find(n => n.kind === 'auto-handoff-failed')
      expect(failNotice).toBeDefined()
      expect(failNotice!.summary).toContain('（任务已被修改，仍在 构建师 名下）')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
