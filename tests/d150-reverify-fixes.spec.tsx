// @vitest-environment jsdom
/**
 * D150 2.1.7 Re-verification Fixes Mutations:
 * HIGH · Expired handoff self-resolution & UI fallback:
 *   ① Expired handoff + Kanban wake -> transitions to `superseded`, exits top section, amber decrements, trace line present.
 *   ② Expired handoff + direct `@target` -> transitions to `superseded`, exits top section, amber decrements, trace line present (pending stays pending).
 *   ③ Expired handoff + manual approve rejected (or task already `doing`) -> card grays out button & displays reason (never silent dead button).
 *   ④ Expired handoff + non-user task transition to `done` -> card STAYS in top section & amber count, manually approvable / ignorable.
 *   ⑤ Amber `decisionCount` strictly equals top-section card count, and Kanban hides `唤起` (shows `待拍板 ↗`) when an active expired card exists.
 * MEDIUM/LOW:
 *   ⑥ `panel.workbenchWakeTaskMember` RPC enforces owner principal, rejects `doing`/`done`, rejects active `pending` on pure wake, rejects `blockedOn`, and on reassign supersedes `pending` + writes `已由用户改派给` system record.
 *   ⑦ `availableCommands` caps at 200 items & 512-char descriptions, and malformed frames never wipe previously valid commands.
 *   ⑧ D148 group spent uses Codex cumulative `total.totalTokens` (not sum of `last`), accumulates Kiro credits across `freshSession` resets (`0.7 + 0.3 = 1.0`), and `panel.workbenchGroupQuota` enforces owner principal + current group members only.
 *   ⑨ `postToGroupRoom` / `diagnoseMemberSendability` admits `model-required` Codex ONLY when Bot carries an explicit `model`.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  Disclosure: ({ title, open, onToggle, children }: { title?: ReactNode; open?: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div data-disclosure=""><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  DisclosureRow: ({ title, open, onToggle, children }: { title?: ReactNode; open?: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div data-disclosure=""><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronRightOutlineRegular: () => <svg data-icon="chevron-right" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly label: string }[]
    onSelect?: (id: string) => void
  }) => (
    <div>
      {anchor}
      {open ? (
        <div role="menu">
          {(items ?? []).map(item => (
            <button key={item.id} type="button" role="menuitem" data-menu-item-id={item.id} onClick={() => onSelect?.(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={onSelect}>{children}</button>,
  Modal: ({ open, children, footer }: { open?: boolean; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog">{children}{footer}</div> : null,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
}))

import { parseAvailableCommands, validateSessionUpdate } from '../src/connection.ts'
import { codexTurnEvent } from '../src/connection-codex.ts'
import type { AcpConnection } from '../src/connection.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { AcpSessionPool, type BackendSpec, type GroupHandoffError } from '../src/pool.ts'
import type { BackendStatusSnapshot } from '../src/backend-status.ts'
import type { GroupDomainSourceFace, PanelGroupHandoff, PanelGroupTask } from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { SharedDomainPanel, type SharedDomainHandoffMember } from '../src/client/SharedDomainPanel.tsx'

const dirs: string[] = []
const pools: AcpSessionPool[] = []

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  while (pools.length > 0) await pools.pop()!.disposeAll().catch(() => {})
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeFakeConn(id: string): AcpConnection {
  let disposed = false
  return {
    sessionId: id,
    get processSettled() { return disposed },
    prompt: async () => ({ stopReason: 'completed', text: '收到，已处理完毕。' }),
    steer: async () => 'steered',
    cancel: async () => {},
    dispose: async () => { disposed = true },
  }
}

function makePool(): { pool: AcpSessionPool; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d150-'))
  dirs.push(dir)
  let seq = 0
  const pool = new AcpSessionPool({
    specBase: {
      command: 'kiro-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    backends: new Map<string, BackendSpec>([
      ['codex', {
        name: 'codex',
        protocol: 'codex',
        specBase: { command: 'codex', args: ['app-server'], permission: 'allow', spawn: () => { throw new Error('unused') } },
        codex: {},
      }],
      ['other-backend', {
        name: 'other-backend',
        protocol: 'acp',
        specBase: { command: 'agy', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
      }],
    ]),
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 600_000,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId !== undefined ? o.sessionId : `rem-${++seq}`
      return makeFakeConn(sid)
    },
  )
  pools.push(pool)
  return { pool, dir }
}

async function setupGroupWith3Bots(pool: AcpSessionPool, cwd: string) {
  const botA = pool.createBot({ name: '架构师', purpose: 'Arch', backend: 'default', defaultCwd: cwd })
  const botB = pool.createBot({ name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: cwd })
  const botC = pool.createBot({ name: '审查官', purpose: 'Review', backend: 'default', defaultCwd: cwd })
  const chatA = await pool.startBotChat(botA.id)
  const chatB = await pool.startBotChat(botB.id)
  const chatC = await pool.startBotChat(botC.id)
  const group = pool.createGroup({
    name: 'D150 测试群',
    defaultCwd: cwd,
    hostChatId: chatA.chatId,
    members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }, { chatId: chatC.chatId }],
  })
  return { botA, botB, botC, chatA, chatB, chatC, group }
}

function seedExpiredHandoff(pool: AcpSessionPool, groupId: string, opts: {
  readonly handoffId: string
  readonly taskId?: string
  readonly fromChatId: string
  readonly fromName: string
  readonly targetChatId: string
  readonly targetName: string
  readonly sourceReplySeq?: number
}) {
  const store = (pool as unknown as {
    groupLog: { append: (gid: string, entry: Record<string, unknown>) => { seq: number } }
  }).groupLog
  const now = Date.now()
  store.append(groupId, {
    kind: 'handoff',
    at: now - 3_600_000,
    handoffId: opts.handoffId,
    state: 'pending',
    ...(opts.sourceReplySeq === undefined ? {} : { sourceReplySeq: opts.sourceReplySeq }),
    ...(opts.taskId === undefined ? {} : { taskId: opts.taskId }),
    fromChatId: opts.fromChatId,
    fromName: opts.fromName,
    targetChatId: opts.targetChatId,
    targetName: opts.targetName,
    intent: '超时交接测试',
    summary: '超时交接测试',
    context: '超过 30 分钟未处理',
    origin: 'tool',
  })
  store.append(groupId, {
    kind: 'handoff',
    at: now - 1_800_000,
    handoffId: opts.handoffId,
    state: 'expired',
    reason: 'timeout-30m',
  })
}

function seedPendingHandoff(pool: AcpSessionPool, groupId: string, opts: {
  readonly handoffId: string
  readonly taskId?: string
  readonly fromChatId: string
  readonly fromName: string
  readonly targetChatId: string
  readonly targetName: string
}) {
  const store = (pool as unknown as {
    groupLog: { append: (gid: string, entry: Record<string, unknown>) => { seq: number } }
  }).groupLog
  store.append(groupId, {
    kind: 'handoff',
    at: Date.now() - 10_000,
    handoffId: opts.handoffId,
    state: 'pending',
    ...(opts.taskId === undefined ? {} : { taskId: opts.taskId }),
    fromChatId: opts.fromChatId,
    fromName: opts.fromName,
    targetChatId: opts.targetChatId,
    targetName: opts.targetName,
    intent: '待拍板交接',
    summary: '待拍板交接',
    context: '待确认',
    origin: 'tool',
  })
}

function createTask(pool: AcpSessionPool, groupId: string, chatId: string, name: string, input: {
  readonly title: string
  readonly status?: 'todo' | 'doing' | 'blocked' | 'done'
  readonly assignee?: string
  readonly blockedReason?: string
  readonly blockedOn?: string
}) {
  const tasks = (pool as unknown as {
    groupTasks: {
      createTask: (...args: unknown[]) => { task: { id: string; version: number; status: string } }
    }
  }).groupTasks
  const peers = (pool as unknown as {
    buildGroupPeers: (g: unknown) => unknown[]
  }).buildGroupPeers((pool as unknown as { registry: { getGroup: (id: string) => unknown } }).registry.getGroup(groupId))
  return tasks.createTask(groupId, { kind: 'bot', chatId, name }, input, peers).task
}

describe('D150 Re-verification Fixes (2.1.7)', () => {
  it('① & ② HIGH host: expired handoff is superseded by Kanban wake AND by direct @target (leaving trace & clearing amber); pending stays pending on direct @', async () => {
    const { pool, dir } = makePool()
    const { chatA, chatB, group } = await setupGroupWith3Bots(pool, dir)

    // Case ①: Expired handoff linked to T-1 -> Kanban wake supersedes expired handoff & clears amber!
    const t1 = createTask(pool, group.id, chatA.chatId, '架构师', {
      title: '过期任务一',
      status: 'blocked',
      assignee: chatB.chatId,
      blockedReason: '等构建师接手',
    })
    seedExpiredHandoff(pool, group.id, {
      handoffId: 'ho-exp-wake',
      taskId: t1.id,
      fromChatId: chatA.chatId,
      fromName: '架构师',
      targetChatId: chatB.chatId,
      targetName: '构建师',
    })
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount).toBe(1)

    const wakeRes = pool.wakeGroupTaskMember({ groupId: group.id, taskId: t1.id, targetChatId: chatB.chatId })
    await Promise.all(wakeRes.wakes)

    const domainAfterWake = pool.getGroupDomain(group.id)
    const expAfterWake = domainAfterWake.handoffs?.find(h => h.handoffId === 'ho-exp-wake')
    expect(expAfterWake?.state).toBe('superseded')
    expect(expAfterWake?.reason).toBe('user-woke')
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount ?? 0).toBe(0)

    // Case ②: Expired handoff targeting chatB + pending handoff targeting chatB -> user direct `@构建师` supersedes ONLY expired, keeps pending!
    seedExpiredHandoff(pool, group.id, {
      handoffId: 'ho-exp-mention',
      fromChatId: chatA.chatId,
      fromName: '架构师',
      targetChatId: chatB.chatId,
      targetName: '构建师',
    })
    seedPendingHandoff(pool, group.id, {
      handoffId: 'ho-pend-mention',
      fromChatId: chatA.chatId,
      fromName: '架构师',
      targetChatId: chatB.chatId,
      targetName: '构建师',
    })
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount).toBe(2)

    const postRes = pool.postToGroupRoom(group.id, '@构建师 直接聊点别的事', { explicitMentions: [chatB.chatId] })
    await Promise.all(postRes.wakes)

    const domainAfterMention = pool.getGroupDomain(group.id)
    expect(domainAfterMention.handoffs?.find(h => h.handoffId === 'ho-exp-mention')?.state).toBe('superseded')
    expect(domainAfterMention.handoffs?.find(h => h.handoffId === 'ho-exp-mention')?.reason).toBe('direct-mention')
    expect(domainAfterMention.handoffs?.find(h => h.handoffId === 'ho-pend-mention')?.state).toBe('pending')
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount).toBe(1)
  })

  it('③ & ④ & ⑤ HIGH UI + host: expired card grays out on rejection/doing, stays alive when non-user marks task done, amber matches cards, and Kanban hides 唤起 when expired card is active', async () => {
    const { pool, dir } = makePool()
    const { chatA, chatB, group } = await setupGroupWith3Bots(pool, dir)

    // ④ Host: Bot marks T-1 done (non-user action) -> expired handoff MUST STAY in decisionCount (NOT deleted/filtered out!)
    const t1 = createTask(pool, group.id, chatA.chatId, '架构师', {
      title: '已完成但曾过期',
      status: 'blocked',
      assignee: chatB.chatId,
      blockedReason: '待验证',
    })
    seedExpiredHandoff(pool, group.id, {
      handoffId: 'ho-exp-done',
      taskId: t1.id,
      fromChatId: chatA.chatId,
      fromName: '架构师',
      targetChatId: chatB.chatId,
      targetName: '构建师',
    })
    // Simulate non-user Bot marking T-1 done
    const tasks = (pool as unknown as {
      groupTasks: { updateTask: (...args: unknown[]) => unknown }
    }).groupTasks
    const peers = (pool as unknown as {
      buildGroupPeers: (g: unknown) => unknown[]
    }).buildGroupPeers((pool as unknown as { registry: { getGroup: (id: string) => unknown } }).registry.getGroup(group.id))
    tasks.updateTask(
      group.id,
      { kind: 'bot', chatId: chatA.chatId, name: '架构师' },
      { id: t1.id, status: 'done', outcome: '已完成', expectedVersion: t1.version },
      peers,
    )
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount).toBe(1)

    // UI ③ + ④ + ⑤:
    const now = Date.now()
    const taskDoing: PanelGroupTask = {
      id: 'T-DOING',
      title: '已在处理中的任务',
      status: 'doing',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-b', name: '构建师' },
      version: 2,
      createdAt: now - 10_000,
      updatedAt: now - 1_000,
    }
    const taskBlockedExp: PanelGroupTask = {
      id: 'T-EXP',
      title: '有过期顶区卡的任务',
      status: 'blocked',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      blockedReason: '待拍板',
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      version: 1,
      createdAt: now - 10_000,
      updatedAt: now - 1_000,
    }
    const taskDoneExp: PanelGroupTask = {
      id: 'T-DONE',
      title: '非用户标完的过期任务',
      status: 'done',
      assigneeChatId: 'chat-a',
      assigneeName: '架构师',
      outcome: '已完成',
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      version: 2,
      createdAt: now - 10_000,
      updatedAt: now - 1_000,
    }
    const handoffs: readonly PanelGroupHandoff[] = [
      {
        handoffId: 'ho-exp-doing',
        state: 'expired',
        taskId: 'T-DOING',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '任务已 doing 的过期卡',
        createdAt: now - 3_600_000,
        updatedAt: now - 1_800_000,
        reason: 'timeout-30m',
      },
      {
        handoffId: 'ho-exp-reject',
        state: 'expired',
        taskId: 'T-EXP',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '点手动允许被拒的过期卡',
        createdAt: now - 3_600_000,
        updatedAt: now - 1_800_000,
        reason: 'timeout-30m',
      },
      {
        handoffId: 'ho-exp-done-ui',
        state: 'expired',
        taskId: 'T-DONE',
        sourceReplySeq: 12,
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '任务变 done 的过期卡',
        createdAt: now - 3_600_000,
        updatedAt: now - 1_800_000,
        reason: 'timeout-30m',
      },
    ]
    const members: readonly SharedDomainHandoffMember[] = [
      { chatId: 'chat-a', name: '架构师' },
      { chatId: 'chat-b', name: '构建师' },
    ]
    const domainSnap = {
      status: 'ready' as const,
      fetchedAt: now,
      tasks: [taskDoing, taskBlockedExp, taskDoneExp],
      deletedTasks: [],
      boards: [],
      handoffs,
    }
    const domain: GroupDomainSourceFace = {
      groupId: 'grp-1',
      subscribe: () => () => {},
      getSnapshot: () => domainSnap,
      refresh: async () => {},
    }
    const onApprovePendingHandoff = vi.fn(async (h: PanelGroupHandoff) => {
      if (h.handoffId === 'ho-exp-reject') {
        const err = new Error('该工作事项当前状态无需交接。') as Error & { code: string }
        err.code = 'acp-resume/handoff-task-not-actionable'
        throw err
      }
    })
    const { container } = render(
      createElement(SharedDomainPanel, {
        domain,
        wide: true,
        handoffMembers: members,
        onApprovePendingHandoff,
        onIgnorePendingHandoff: async () => {},
        onWakeTaskMember: async () => {},
        t,
      }),
    )

    // ⑤ Amber count strictly equals top-section card count (3 expired cards, including done-task expired!)
    const cards = container.querySelectorAll('[data-decision-handoff]')
    expect(cards.length).toBe(3)
    expect(container.querySelector('[data-shared-domain-section="decisions"]')?.getAttribute('data-decision-count')).toBe('3')

    // ④ Done-task expired card STAYS rendered & manually approvable/ignorable
    expect(container.querySelector('[data-decision-expired="ho-exp-done-ui"]')).not.toBeNull()
    expect((container.querySelector('[data-decision-manual-approve="ho-exp-done-ui"]') as HTMLButtonElement).disabled).toBe(false)
    expect(container.querySelector('[data-decision-ignore="ho-exp-done-ui"]')).not.toBeNull()

    // ③ Proactive gray-out when task is already `doing`
    const doingApproveBtn = container.querySelector('[data-decision-manual-approve="ho-exp-doing"]') as HTMLButtonElement
    expect(doingApproveBtn.disabled).toBe(true)
    expect(container.querySelector('[data-decision-unactionable-reason="ho-exp-doing"]')?.textContent).toContain('构建师')

    // ③ Fallback gray-out + visible reason when manual approve is rejected by host
    const rejBtn = container.querySelector('[data-decision-manual-approve="ho-exp-reject"]') as HTMLButtonElement
    expect(rejBtn.disabled).toBe(false)
    fireEvent.click(rejBtn)
    await waitFor(() => {
      expect((container.querySelector('[data-decision-manual-approve="ho-exp-reject"]') as HTMLButtonElement).disabled).toBe(true)
      expect(container.querySelector('[data-decision-unactionable-reason="ho-exp-reject"]')?.textContent).toContain('无需交接')
    })

    // ⑤ Kanban card for T-EXP (which has an active expired card in top section) shows ONLY `待拍板 ↗`, NOT `唤起`!
    const tExpCard = container.querySelector('[data-domain-task="T-EXP"]')!
    expect(tExpCard.querySelector('[data-domain-task-pending-link="T-EXP"]')).not.toBeNull()
    expect(tExpCard.querySelector('[data-domain-task-wake="T-EXP"]')).toBeNull()
  })

  it('⑥ MEDIUM RPC workbenchWakeTaskMember: enforces owner principal, rejects doing/done, rejects pending on pure wake, rejects blockedOn, and on reassign supersedes pending + logs system record', async () => {
    const { pool, dir } = makePool()
    const { chatA, chatB, chatC, group } = await setupGroupWith3Bots(pool, dir)

    const ctx = new Context()
    const setPrincipal = (kind: 'owner' | 'share-viewer') => {
      Object.defineProperty(ctx, 'invocation', {
        value: { peer: { principal: { kind } } },
        configurable: true,
      })
    }
    setPrincipal('owner')
    const panel = new AcpResumePanelService(ctx, pool)

    const tDoing = createTask(pool, group.id, chatA.chatId, '架构师', { title: '进行中', status: 'doing', assignee: chatB.chatId })
    const tPrereq = createTask(pool, group.id, chatA.chatId, '架构师', { title: '前置未完', status: 'todo', assignee: chatA.chatId })
    const tWaiting = createTask(pool, group.id, chatA.chatId, '架构师', {
      title: '等前置',
      status: 'blocked',
      assignee: chatB.chatId,
      blockedReason: '等前置完成',
      blockedOn: tPrereq.id,
    })
    const tPending = createTask(pool, group.id, chatA.chatId, '架构师', {
      title: '有待拍板',
      status: 'blocked',
      assignee: chatB.chatId,
      blockedReason: '等确认',
    })
    seedPendingHandoff(pool, group.id, {
      handoffId: 'ho-p-rpc',
      taskId: tPending.id,
      fromChatId: chatA.chatId,
      fromName: '架构师',
      targetChatId: chatB.chatId,
      targetName: '构建师',
    })

    // Non-owner rejected with acp-resume/workbench-forbidden
    setPrincipal('share-viewer')
    expect(() => panel.workbenchWakeTaskMember(group.id, tPending.id, chatC.chatId)).toThrow(RemoteError)
    try {
      panel.workbenchWakeTaskMember(group.id, tPending.id, chatC.chatId)
    } catch (err) {
      expect((err as RemoteError).code).toBe('acp-resume/workbench-forbidden')
    }
    setPrincipal('owner')

    // Reject doing task
    expect(() => panel.workbenchWakeTaskMember(group.id, tDoing.id, chatB.chatId)).toThrow(/cannot be woken|not-actionable|无需/)

    // Reject blockedOn prerequisite task on host
    expect(() => panel.workbenchWakeTaskMember(group.id, tWaiting.id, chatB.chatId)).toThrow(/prerequisite|前置/)

    // Reject pure wake (same assignee) while active `pending` handoff exists on host!
    expect(() => panel.workbenchWakeTaskMember(group.id, tPending.id, chatB.chatId)).toThrow(/pending/)

    // Reassign to chatC -> succeeds, supersedes `ho-p-rpc`, and writes `已由用户改派给 审查官` system notice!
    const reassigned = panel.workbenchWakeTaskMember(group.id, tPending.id, chatC.chatId)
    expect(reassigned.task.assigneeChatId).toBe(chatC.chatId)
    const domain = pool.getGroupDomain(group.id)
    expect(domain.handoffs?.find(h => h.handoffId === 'ho-p-rpc')?.state).toBe('superseded')
    expect(domain.handoffs?.find(h => h.handoffId === 'ho-p-rpc')?.reason).toBe('task-reassigned')
    const posts = pool.readGroupPosts(group.id)
    const sys = posts.find(e => e.kind === 'system' && e.event === 'task-transferred' && e.taskId === tPending.id)
    expect(sys?.kind === 'system' && sys.summary).toContain('已由用户改派给 审查官')
  })

  it('⑦ MEDIUM availableCommands: caps at 200 items & 512-char descriptions, and malformed frames never clear existing commands', () => {
    const hugeList = Array.from({ length: 5000 }, (_, i) => ({
      name: `cmd-${i}`,
      description: 'D'.repeat(2048),
      input: { hint: 'H'.repeat(1000) },
    }))
    const parsed = parseAvailableCommands({ availableCommands: hugeList })
    expect(parsed).toBeDefined()
    expect(parsed!.length).toBe(200)
    expect(parsed![0]!.description.length).toBe(512)
    expect(parsed![0]!.inputHint!.length).toBe(256)

    // Malformed non-empty arrays (all invalid entries) return undefined so caller keeps prior commands!
    expect(parseAvailableCommands({ availableCommands: [null, 42, { name: '' }, { name: '   ' }] })).toBeUndefined()
    // Non-array values return undefined and are rejected by validateSessionUpdate
    expect(parseAvailableCommands({ availableCommands: 'bad' })).toBeUndefined()
    expect(validateSessionUpdate({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'available_commands_update', availableCommands: 'bad' } } })).toBeDefined()
    expect(validateSessionUpdate({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'available_commands_update', availableCommands: null } } })).toBeDefined()
    // Explicit empty array [] still parses cleanly as empty list
    expect(parseAvailableCommands({ availableCommands: [] })).toEqual([])
  })

  it('⑧ MEDIUM D148 spent accuracy & workbenchGroupQuota RPC: Codex uses total.totalTokens, Kiro accumulates across freshSession resets, RPC enforces owner + member-only scoping', async () => {
    // Codex thread/tokenUsage/updated preserves context `used = last` AND `cumulativeTokens = total`
    const ev = codexTurnEvent({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          modelContextWindow: 200_000,
          last: { totalTokens: 12_000 },
          total: { totalTokens: 50_000 },
        },
      },
    }, 1)
    expect(ev?.kind).toBe('usage')
    if (ev?.kind === 'usage' && ev.usage.kind === 'tokens') {
      expect(ev.usage.used).toBe(12_000)
      expect(ev.usage.cumulativeTokens).toBe(50_000)
    }

    const { pool, dir } = makePool()
    const botKiro = pool.createBot({ name: 'KiroBot', purpose: 'K', backend: 'default', defaultCwd: dir })
    const botCodex = pool.createBot({ name: 'CodexBot', purpose: 'C', backend: 'codex', model: 'gpt-5.4', defaultCwd: dir })
    const botOutside = pool.createBot({ name: 'OutsideBot', purpose: 'O', backend: 'other-backend', defaultCwd: dir })
    const chatK = await pool.startBotChat(botKiro.id)
    const chatC = await pool.startBotChat(botCodex.id)
    await pool.startBotChat(botOutside.id) // NOT in group!
    const group = pool.createGroup({
      name: 'Quota Group',
      defaultCwd: dir,
      hostChatId: chatK.chatId,
      members: [{ chatId: chatK.chatId }, { chatId: chatC.chatId }],
    })

    const store = (pool as unknown as {
      groupLog: { append: (gid: string, entry: Record<string, unknown>) => { seq: number } }
    }).groupLog
    // Kiro session 1: 0.7 credits, then freshSession reset -> session 2: 0.3 credits -> total MUST be 1.0 (not max 0.7)!
    store.append(group.id, {
      kind: 'reply', at: 1000, inReplyToSeq: 1, chatId: chatK.chatId, authorName: 'KiroBot', cwd: '/repo', turnSeq: 1,
      output: 'r1', stopReason: 'completed', durationMs: 100,
      usage: { kind: 'percent', usedPercent: 20, cost: { amount: 0.7, currency: 'credits' } },
    })
    store.append(group.id, {
      kind: 'reply', at: 2000, inReplyToSeq: 2, chatId: chatK.chatId, authorName: 'KiroBot', cwd: '/repo', turnSeq: 2,
      output: 'r2', stopReason: 'completed', durationMs: 100, freshSession: true,
      usage: { kind: 'percent', usedPercent: 10, cost: { amount: 0.3, currency: 'credits' } },
    })
    // Codex 2 turns: turn 1 last=10k total=25k, turn 2 last=15k total=50k -> total MUST be 50k (NOT 10k+15k=25k and NOT 25k+50k=75k)!
    store.append(group.id, {
      kind: 'reply', at: 3000, inReplyToSeq: 3, chatId: chatC.chatId, authorName: 'CodexBot', cwd: '/repo', turnSeq: 1,
      output: 'c1', stopReason: 'completed', durationMs: 100,
      usage: { kind: 'tokens', used: 10_000, size: 200_000, cumulativeTokens: 25_000 },
    })
    store.append(group.id, {
      kind: 'reply', at: 4000, inReplyToSeq: 4, chatId: chatC.chatId, authorName: 'CodexBot', cwd: '/repo', turnSeq: 2,
      output: 'c2', stopReason: 'completed', durationMs: 100,
      usage: { kind: 'tokens', used: 15_000, size: 200_000, cumulativeTokens: 50_000 },
    })

    const ctx = new Context()
    const setPrincipal = (kind: 'owner' | 'share-viewer') => {
      Object.defineProperty(ctx, 'invocation', {
        value: { peer: { principal: { kind } } },
        configurable: true,
      })
    }
    setPrincipal('share-viewer')
    const panel = new AcpResumePanelService(ctx, pool)

    // Non-owner rejected
    await expect(panel.workbenchGroupQuota(group.id)).rejects.toMatchObject({ code: 'acp-resume/workbench-forbidden' })

    setPrincipal('owner')
    const res = await panel.workbenchGroupQuota(group.id)
    const ids = res.backends.map(b => b.backend)
    expect(ids).toEqual(['default', 'codex'])
    expect(ids).not.toContain('other-backend')
    expect(res.backends.find(b => b.backend === 'default')?.spent.credits).toBe(1)
    expect(res.backends.find(b => b.backend === 'codex')?.spent.tokens).toBe(50_000)
  })

  it('⑨ MEDIUM group sendability admits model-required Codex ONLY when Bot has explicit model', async () => {
    const { pool, dir } = makePool()
    const botWithModel = pool.createBot({ name: 'CodexOK', purpose: 'ok', backend: 'codex', model: 'gpt-5.4', defaultCwd: dir })
    const botNoModel = pool.createBot({ name: 'CodexNoModel', purpose: 'no', backend: 'codex', defaultCwd: dir })
    const cOk = await pool.startBotChat(botWithModel.id)
    const cNo = await pool.startBotChat(botNoModel.id)
    const group = pool.createGroup({
      name: 'Codex Sendability',
      defaultCwd: dir,
      hostChatId: cOk.chatId,
      members: [{ chatId: cOk.chatId }, { chatId: cNo.chatId }],
    })
    const statusSnap: BackendStatusSnapshot = {
      checking: false,
      dispatchEnabled: true,
      backends: [{
        id: 'codex',
        label: 'Codex',
        kind: 'codex',
        protocol: 'codex',
        command: 'codex',
        configured: false,
        automatic: true,
        compatibility: 'supported',
        readiness: 'needs-configuration',
        reason: 'model-required',
        checkedAt: Date.now(),
      }],
    }
    const okRes = pool.postToGroupRoom(group.id, '@CodexOK 你好', { explicitMentions: [cOk.chatId], backendStatus: statusSnap })
    expect(okRes.wokenChatIds).toEqual([cOk.chatId])
    await Promise.all(okRes.wakes)

    const noRes = pool.postToGroupRoom(group.id, '@CodexNoModel 你好', { explicitMentions: [cNo.chatId], backendStatus: statusSnap })
    expect(noRes.wokenChatIds).toEqual([])
    expect(noRes.skipped.some(s => s.chatId === cNo.chatId && s.reason.startsWith('backend-unavailable:'))).toBe(true)
  })
})
