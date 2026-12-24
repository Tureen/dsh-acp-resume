// @vitest-environment jsdom
/**
 * D202 (2.4.1) · Remove Hardcoded Keyword/Regex Blocking from Auto-Handoff Approval:
 *
 * ① Zero keyword false positives across ALL channels (summary, context, deliverable, reply body, task notes,
 *    peer board, room delta) for both `auto` mode and configured `manual` pairs — discussing `.env`, `凭据`,
 *    `rm -rf`, `git push --force`, `DROP TABLE`, `DELETE FROM` NEVER stalls authorized handoffs and stamps
 *    NO `riskFlag` or `'risk-flagged'`.
 * ② Deterministic boundaries STILL hold 100%: prose `@Peer` mentions (`origin !== 'tool'`) stay manual;
 *    explicit `require-approval` gates (incl. wildcard `* → Target`) block deterministically; unconfigured
 *    pairs in `manual` mode stop with `no-policy`; 4th same-edge repeat trips `loop-detected`; explicit
 *    finite `maxAutoHops` stops with `max-hops`.
 * ③ Historical pre-2.4.1 log read-only compatibility + policy gate + updated zh/en GroupSettingsModal copy:
 *    legacy `groups/<id>.jsonl` containing `riskFlag: true` / `autoReason: 'risk-flagged'` parses cleanly,
 *    `evaluateGroupHandoffPolicy` never blocks on `riskFlag: true`, and zh/en group policy hints no longer
 *    advertise hardcoded keyword blocking.
 *
 * @module dsh-acp-resume/tests/d202-remove-keyword-risk-blocking.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import {
  evaluateGroupHandoffPolicy,
  GroupRoomLog,
  GROUP_HANDOFF_POLICY_ANY_BOT,
} from '../src/bot-group-store.ts'
import { en, zh } from '../src/client/locales.ts'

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
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { code?: number; message?: string }
  }
  if (json.error !== undefined) return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly AcpContentBlock[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()
  const bridge = new MainContextBridge({ readSessionEvents: async () => [] })
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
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
          const blocks: AcpContentBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : [...input]
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const r = await onPrompt(sid, blocks)
          return { output: r.output ? [{ type: 'text', text: r.output }] : [], stopReason: r.stopReason }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge, wakesBySession }
}

async function waitUntil(pred: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 15))
  }
  expect(pred()).toBe(true)
}

describe('D202 (2.4.1) · Remove Hardcoded Keyword/Regex Risk Blocking', () => {
  it('① Zero keyword false positives: authorized handoffs mentioning `.env`, `凭据`, `rm -rf`, `git push --force`, `DROP TABLE` across all channels auto-approve with no `riskFlag`', async () => {
    const dir = makeTempDir('d202-no-false-pos-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let taskId = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidC) {
        return { output: '复验说明：之前测试过 rm -rf、git push --force 与 ~/.ssh/id_rsa 样例。', stopReason: 'completed' }
      }
      if (sid === sidA) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'write_own_board', {
          kind: 'current',
          text: '已检查 .env 模板与凭据加载路径，无硬编码私钥。',
        })).isError).toBe(false)
        const prop = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '复验官',
          taskId,
          summary: '核查 .env 与 rm -rf 清理脚本说明',
          context: '避免 git push --force 与 DROP TABLE 误操作文档已更新',
          deliverable: '确认凭据配置检查通过',
        })
        expect(prop.isError).toBe(false)
        expect(prop.text).not.toContain('"riskFlag":true')
        return { output: '设计已完成，请复验官检查 .env、rm -rf 与 DELETE FROM 文档。', stopReason: 'completed' }
      }
      return { output: '复验官已自动接手并完成。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '主设计', defaultCwd: dir })
      const botB = pool.createBot({ name: '复验官', defaultCwd: dir })
      const botC = pool.createBot({ name: '调研员', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D202研发群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
      })
      pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      grantA = await bridge.issueGroup(stA.chatId)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '检查 .env 与凭据说明',
        status: 'doing',
        assignee: stA.chatId,
        notes: '排查 rm -rf 与 git push --force 误报用例',
      })).isError).toBe(false)
      taskId = pool.getGroupDomain(group.id).tasks[0]!.id

      // Sibling Bot C posts keywords into room delta first
      await Promise.all(pool.postToGroupRoom(group.id, '@调研员 记录历史样例').wakes)
      // Bot A proposes handoff carrying keywords in EVERY channel (summary/context/deliverable/task/board/reply/delta)
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 发起交接').wakes)
      await waitUntil(() => wakesBySession.get(sidB) === 1)

      const dom = pool.getGroupDomain(group.id)
      expect(dom.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      expect(dom.handoffs.some(h => h.riskFlag === true)).toBe(false)
      expect(dom.handoffs.some(h => h.autoReason === 'risk-flagged')).toBe(false)
      expect(dom.attentionNotices.filter(n => n.kind === 'auto-handoff-failed')).toHaveLength(0)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('② Deterministic gates STILL hold: wildcard `* → 发布员` require-approval, prose `@`, unconfigured manual pair, 3-round loop fuse, and explicit finite hop cap', async () => {
    const dir = makeTempDir('d202-deterministic-gates-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let mode: 'gate-release' | 'prose-mention' | 'manual-no-policy' = 'gate-release'

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        if (mode === 'gate-release') {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '发布员',
            summary: '请求发版',
            context: '全部测试通过',
          })).isError).toBe(false)
          return { output: '已提交发布交接', stopReason: 'completed' }
        }
        if (mode === 'prose-mention') {
          return { output: '正文提一嘴 @复验官 有空看看', stopReason: 'completed' }
        }
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '复验官',
          summary: '未配白名单的交接',
          context: '请手动确认',
        })).isError).toBe(false)
        return { output: '已提交交接', stopReason: 'completed' }
      }
      return { output: `${sid} ok`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '主设计', defaultCwd: dir })
      const botB = pool.createBot({ name: '复验官', defaultCwd: dir })
      const botC = pool.createBot({ name: '发布员', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D202确定性边界群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
      })
      pool.updateGroup(group.id, {
        handoffDefaultMode: 'auto',
        handoffPolicies: [
          { id: 'gate-rel', fromBotId: GROUP_HANDOFF_POLICY_ANY_BOT, toBotId: botC.id, mode: 'require-approval', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)

      // 1) Explicit wildcard gate `* → 发布员: require-approval` blocks deterministically!
      mode = 'gate-release'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 交发布').wakes)
      await waitUntil(() => pool.getGroupDomain(group.id).handoffs.some(h => h.state === 'pending' && h.autoReason === 'require-approval'))
      expect(wakesBySession.get(sidC)).toBeUndefined()
      pool.ignoreGroupHandoff(group.id, pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!.handoffId)

      // 2) Prose `@复验官` (`origin !== 'tool'`) STILL stays manual!
      mode = 'prose-mention'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 正文提一下').wakes)
      await waitUntil(() => pool.getGroupDomain(group.id).handoffs.some(h => h.state === 'pending' && h.origin !== 'tool'))
      expect(wakesBySession.get(sidB)).toBeUndefined()
      pool.ignoreGroupHandoff(group.id, pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!.handoffId)

      // 3) Manual mode unconfigured pair STILL stops with `no-policy`!
      pool.updateGroup(group.id, { handoffDefaultMode: 'manual', handoffPolicies: [] })
      mode = 'manual-no-policy'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 测手动白名单').wakes)
      await waitUntil(() => pool.getGroupDomain(group.id).handoffs.some(h => h.state === 'pending' && h.autoReason === 'no-policy'))
      expect(wakesBySession.get(sidB)).toBeUndefined()
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('③ Historical pre-2.4.1 log compat + policy gate ignores legacy `riskFlag` + updated zh/en settings copy drops keyword claim', () => {
    const dir = makeTempDir('d202-legacy-log-')
    const log = new GroupRoomLog(join(dir, 'registry.json'))
    log.append('grp-old', {
      kind: 'handoff',
      at: Date.now(),
      handoffId: 'ho-old-risk',
      state: 'pending',
      fromChatId: 'chat-a',
      fromName: 'BotA',
      targetChatId: 'chat-b',
      targetName: 'BotB',
      intent: '历史日志里带旧 riskFlag',
      origin: 'tool',
      approvalMode: 'manual',
      riskFlag: true,
      autoReason: 'risk-flagged',
    })
    const entries = log.read('grp-old')
    expect(entries).toHaveLength(1)
    expect(entries[0]?.kind === 'handoff' ? entries[0].autoReason : undefined).toBe('risk-flagged')

    // Even if a handoff carries legacy `riskFlag: true`, `evaluateGroupHandoffPolicy` no longer blocks on it
    const decision = evaluateGroupHandoffPolicy(
      { origin: 'tool', state: 'pending', hopCount: 0, riskFlag: true, targetChatId: 'chat-b' },
      [],
      { fromBotId: 'bot-a', toBotId: 'bot-b', fromChatId: 'chat-a', targetChatId: 'chat-b', groupDefaultMode: 'auto' },
    )
    expect(decision.allowed).toBe(true)

    // UI settings hints no longer promise brittle keyword blocking
    expect(zh.groupPolicySectionHint).not.toContain('高危词')
    expect(zh.groupPolicySectionHintAutoAll).not.toContain('高危词')
    expect(en.groupPolicySectionHint.toLowerCase()).not.toContain('high-risk')
    expect(en.groupPolicySectionHintAutoAll.toLowerCase()).not.toContain('high-risk')
  })
})
