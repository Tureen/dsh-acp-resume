// @vitest-environment jsdom
/**
 * D146 Scenario 2 · `propose_handoff` vs `update_task` conflict guards & done-task assist fallback (2.1.6):
 *
 * Mutations:
 *  ① `propose_handoff` with a `done` taskId -> returns `isError: true` guiding Bot to omit taskId or create a new task;
 *     creates ZERO pending handoff cards.
 *  ② While a task has an active `pending` handoff -> `update_task` changing `status` or `assignee` returns `isError: true`
 *     mentioning `decline_handoff`; `update_task` updating ONLY `notes` still succeeds.
 *  ③ Rejected `update_task(status:'done')` during `pending` leaves the task `blocked` and the handoff `pending` (not superseded).
 *  ④ Right-rail UI for a pre-existing `pending` handoff whose linked task is `done` -> primary `允许` is disabled with
 *     operator attribution (`updatedBy.name`) AND secondary button `按协助交接仍允许` approves via `assistOnly: true`,
 *     waking target Bot while keeping the `done` task untouched.
 *  ⑤ After target Bot calls `decline_handoff`, `update_task(status:'done')` is unblocked and succeeds.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  DisclosureRow: ({ title, open, onToggle, children }: { title?: ReactNode; open?: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div>{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (text: string) => text,
}))

import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { GROUP_SHARED_DOMAIN_TRUSTED_RULES } from '../src/group-boards.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { PanelGroupHandoff, PanelGroupTask } from '../src/client/face.ts'
import type { GroupDomainSnapshot, GroupDomainSourceFace } from '../src/client/workbench-source.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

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
    error?: { message?: string }
  }
  if (json.error !== undefined) return { isError: true, text: String(json.error.message ?? 'error') }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (sessionId: string) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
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
        prompt: async () => {
          const r = await onPrompt(sid)
          return { output: r.output ? [{ type: 'text', text: r.output }] : [], stopReason: r.stopReason }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge }
}

function makeDomainSource(snap: GroupDomainSnapshot): GroupDomainSourceFace {
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

describe('D146 Scenario 2 · propose_handoff vs update_task conflict guards & done-task assist fallback', () => {
  it('Mutations ①②③⑤: done task rejected on propose_handoff; pending handoff blocks status/assignee update_task (notes allowed) without superseding; decline_handoff unblocks update_task', async () => {
    const dir = makeTempDir('d146-s2-host-')
    const { pool, bridge } = makePoolWithBridge(dir, async () => ({ output: 'ok', stopReason: 'completed' }))

    try {
      const botA = pool.createBot({ name: '验证官', purpose: 'verify', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'LingCLI 专题',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      const grantA = await bridge.issueGroup(chatA)
      const grantB = await bridge.issueGroup(chatB)

      // === Mutation ①: propose_handoff on an already-done task returns isError and creates ZERO pending handoff ===
      await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '0.2.8-rc.1 真机闭环验证',
        status: 'done',
        outcome: '三轮全绿放行',
      })
      const pDone = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        taskId: 'T-1',
        summary: '请推进升版 MR',
        context: '验证已全绿',
      })
      expect(pDone.isError).toBe(true)
      expect(pDone.text).toMatch(/done|omit taskId/i)
      expect(pool.reconcileGroupHandoffs(group.id).filter(h => h.state === 'pending')).toHaveLength(0)

      // === Mutation ② & ③: pending handoff rejects status/assignee update_task, allows notes-only, keeps handoff pending ===
      await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '修复参数解析缺陷',
        status: 'doing',
        assignee: '验证官',
      })
      const p2 = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        taskId: 'T-2',
        summary: '请修复 --by auto 解析',
        context: '裸仓库下退出码 1',
      })
      expect(p2.isError).toBe(false)
      const ho2Id = (JSON.parse(p2.text) as { handoffId: string }).handoffId

      const blockedDone = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-2',
        expectedVersion: 1,
        status: 'done',
        outcome: '误标完成',
      })
      expect(blockedDone.isError).toBe(true)
      expect(blockedDone.text).toContain('主设计架构')
      expect(blockedDone.text).toContain('decline_handoff')

      const blockedDoing = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-2',
        expectedVersion: 1,
        status: 'doing',
      })
      expect(blockedDoing.isError).toBe(true)

      const blockedAssignee = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-2',
        expectedVersion: 1,
        assignee: '验证官',
      })
      expect(blockedAssignee.isError).toBe(true)

      // Mutation ③: task stays blocked and handoff stays pending (NEVER superseded!)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-2')?.status).toBe('blocked')
      expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === ho2Id)?.state).toBe('pending')

      // Notes-only update_task is still allowed during pending handoff
      const notesOnly = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-2',
        expectedVersion: 1,
        notes: '补充复现日志路径 /tmp/repro.log',
      })
      expect(notesOnly.isError).toBe(false)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-2')?.notes).toContain('/tmp/repro.log')
      expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === ho2Id)?.state).toBe('pending')

      // === Mutation ⑤: After target Bot calls decline_handoff, update_task(status:'done') succeeds ===
      const declined = await mcpCall(grantB.url, grantB.token, 'decline_handoff', {
        handoffId: ho2Id,
        reason: '已在另一分支修复',
      })
      expect(declined.isError).toBe(false)

      const t2Ver = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-2')!.version
      const afterDecline = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-2',
        expectedVersion: t2Ver,
        status: 'done',
        outcome: '确认已闭环',
      })
      expect(afterDecline.isError).toBe(false)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-2')?.status).toBe('done')

      // Rules text explicitly forbids calling update_task after propose_handoff and passing done taskId
      const rulesText = GROUP_SHARED_DOMAIN_TRUSTED_RULES.join('\n')
      expect(rulesText).toMatch(/propose_handoff/)
      expect(rulesText).toMatch(/update_task/)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutation ④: done-task legacy handoff card disables primary Approve with operator attribution and offers secondary "按协助交接仍允许" which wakes target in assist mode without mutating done task', async () => {
    const dir = makeTempDir('d146-s2-assist-')
    let archWakes = 0
    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-2') archWakes += 1
      return { output: '收到协助交接，推进升版 MR。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '验证官', purpose: 'verify', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'LingCLI 专题',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      const grantA = await bridge.issueGroup(chatA)

      // Simulate a pre-existing legacy pending handoff linked to a task that later became `done`
      await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '0.2.8-rc.1 构建前源码真机闭环验证',
        status: 'done',
        outcome: '三轮全绿放行',
      })
      // Directly append a pre-2.1.6 legacy pending handoff referencing T-1
      ;(pool as unknown as {
        groupLog: { append: (gid: string, entry: Record<string, unknown>) => unknown }
      }).groupLog.append(group.id, {
        kind: 'handoff',
        at: Date.now(),
        handoffId: 'ho-legacy-done',
        state: 'pending',
        origin: 'tool',
        approvalMode: 'manual',
        hopCount: 0,
        fromChatId: chatA,
        fromName: '验证官',
        targetChatId: chatB,
        targetName: '主设计架构',
        taskId: 'T-1',
        summary: '请推进 0.2.8-rc.1 升版 MR',
        context: '三轮真机验证全部闭环放行',
      })

      const doneTask = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')!
      const legacyHandoff = pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === 'ho-legacy-done')!

      const snapDone: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 2,
        tasks: [doneTask as unknown as PanelGroupTask],
        deletedTasks: [],
        boards: [],
        handoffs: [legacyHandoff as unknown as PanelGroupHandoff],
        attentionNotices: [],
        fetchedAt: Date.now(),
      }

      const approveCalls: Array<{ handoffId: string; assistOnly?: boolean }> = []
      const onApprove = async (
        h: PanelGroupHandoff,
        opts?: { readonly manualOverride?: boolean; readonly assistOnly?: boolean },
      ) => {
        approveCalls.push({ handoffId: h.handoffId, assistOnly: opts?.assistOnly })
        const res = pool.approveGroupHandoff({
          groupId: group.id,
          targetChatId: h.targetChatId,
          handoffId: h.handoffId,
          ...(opts?.assistOnly === true ? { assistOnly: true } : {}),
        })
        await res.wake
      }

      const { container } = render(
        <SharedDomainPanel
          domain={makeDomainSource(snapDone)}
          wide
          handoffMembers={[
            { chatId: chatA, name: '验证官', busy: false },
            { chatId: chatB, name: '主设计架构', busy: false },
          ]}
          onApprovePendingHandoff={onApprove}
          t={t}
        />,
      )

      // Primary `允许` button is disabled & reason attributes the operator (`验证官`)
      const primaryBtn = container.querySelector('[data-decision-approve="ho-legacy-done"]') as HTMLButtonElement
      expect(primaryBtn).not.toBeNull()
      expect(primaryBtn.disabled).toBe(true)
      const reasonEl = container.querySelector('[data-decision-unactionable-reason="ho-legacy-done"]')
      expect(reasonEl?.textContent).toContain('验证官')

      // Secondary button `按协助交接仍允许` is enabled and wakes target Bot in assist mode
      const assistBtn = container.querySelector('[data-decision-approve-assist="ho-legacy-done"]') as HTMLButtonElement
      expect(assistBtn).not.toBeNull()
      expect(assistBtn.disabled).toBe(false)
      expect(assistBtn.textContent).toContain('按协助交接仍允许')

      await act(async () => {
        fireEvent.click(assistBtn)
      })
      await waitFor(() => {
        expect(archWakes).toBe(1)
      })
      expect(approveCalls).toEqual([{ handoffId: 'ho-legacy-done', assistOnly: true }])
      // Task remains untouched (`done`)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')?.status).toBe('done')
      expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === 'ho-legacy-done')?.state).toBe('approved')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
