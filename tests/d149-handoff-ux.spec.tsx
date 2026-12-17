// @vitest-environment jsdom
/**
 * D149 Scheme A mutation tests: decoupling "待你拍板" handoff approvals from
 * persistent Kanban tasks & human-initiated task member wake/reassign.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {(items ?? []).map(item => item.type ? null : (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              data-menu-item-id={item.id}
              disabled={item.disabled}
              onClick={() => { onSelect?.(item.id) }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>,
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, children, footer }: { open?: boolean; children?: ReactNode; footer?: ReactNode }) => (
    open ? <div role="dialog" data-modal="">{children}{footer}</div> : null
  ),
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import type { AcpConnection } from '../src/connection.ts'
import type { GroupDomainSourceFace, PanelGroupHandoff, PanelGroupTask } from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { SharedDomainPanel, type SharedDomainHandoffMember } from '../src/client/SharedDomainPanel.tsx'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeFakeConnection(sessionId: string, onPrompt: (sid: string, text: string) => void): AcpConnection {
  let alive = true
  return {
    get sessionId() { return sessionId },
    get remoteSessionId() { return sessionId },
    get alive() { return alive },
    get agentCapabilities() { return undefined },
    get sessionTitle() { return undefined },
    get reportedSettings() { return undefined },
    async prompt(text: string) {
      onPrompt(sessionId, text)
      return { output: `ok:${text.slice(0, 20)}`, stopReason: 'completed' as const }
    },
    async steer() { return 'unsupported' as const },
    async cancel() {},
    async dispose() { alive = false },
  } as unknown as AcpConnection
}

describe('D149 Scheme A: Decoupled Handoff Decisions & Kanban Wake/Reassign', () => {
  const dirs: string[] = []
  const pools: AcpSessionPool[] = []

  beforeEach(() => { cleanup() })
  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    for (const p of pools.splice(0)) {
      await p.disposeAll()
    }
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('Host mutations ① ② ③ ⑥ ⑨: ignore clears decisionCount with ZERO wake; wakeGroupTaskMember works after ignore, on reassign, and on plain todo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd149-host-'))
    dirs.push(dir)
    const prompts: { readonly sessionId: string; readonly text: string }[] = []
    let seq = 0
    const pool = new AcpSessionPool({
      specBase: {
        command: 'mock-cli',
        args: ['acp'],
        permission: 'allow',
        spawn: () => { throw new Error('unused') },
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async (_backend: unknown, _cwd: unknown, open: unknown) => {
        const o = open as { mode: string; sessionId?: string }
        const sid = o.mode === 'load' && o.sessionId !== undefined ? o.sessionId : `rem-${++seq}`
        return makeFakeConnection(sid, (s, text) => { prompts.push({ sessionId: s, text }) })
      },
    )
    pools.push(pool)

    const botA = pool.createBot({ name: '架构师', backend: 'default', defaultCwd: dir })
    const botB = pool.createBot({ name: '构建师', backend: 'default', defaultCwd: dir })
    const botC = pool.createBot({ name: '评审官', backend: 'default', defaultCwd: dir })
    const startedA = await pool.startBotChat(botA.id, dir)
    const startedB = await pool.startBotChat(botB.id, dir)
    const startedC = await pool.startBotChat(botC.id, dir)
    const chatA = startedA.chatId
    const chatB = startedB.chatId
    const chatC = startedC.chatId
    const sidByChat = new Map<string, string>([
      [chatA, pool.listChats().find(c => c.chatId === chatA)!.remoteSessionId!],
      [chatB, pool.listChats().find(c => c.chatId === chatB)!.remoteSessionId!],
      [chatC, pool.listChats().find(c => c.chatId === chatC)!.remoteSessionId!],
    ])
    const group = pool.createGroup({
      name: 'D149 群',
      members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      hostChatId: chatA,
      defaultCwd: dir,
    })
    const peers = [
      { chatId: chatA, name: '架构师', cwd: dir, alive: true, busy: false },
      { chatId: chatB, name: '构建师', cwd: dir, alive: true, busy: false },
      { chatId: chatC, name: '评审官', cwd: dir, alive: true, busy: false },
    ]
    const groupTasks = (pool as unknown as { groupTasks: { createTask: (...a: unknown[]) => { task: { id: string } } } }).groupTasks

    // Create blocked task T-1 assigned to B + pending structured handoff A -> B
    const t1 = groupTasks.createTask(
      group.id,
      { kind: 'bot', chatId: chatA, name: '架构师' },
      { title: '补齐 CLI guide', status: 'blocked', assignee: '构建师', blockedReason: '等待构建师落盘' },
      peers,
    ).task
    const handoff = pool.proposeGroupHandoffByBot(group.id, chatA, {
      target: '构建师',
      summary: '请构建师补齐 CLI guide',
      context: '设计已确认',
      taskId: t1.id,
    }).handoff

    // Before ignore: decisionCount === 1
    expect(pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!).decisionCount).toBe(1)

    // Mutation ① + ⑨: Ignore handoff -> decisionCount drops to undefined (0), ZERO Bots woken, T-1 remains blocked
    prompts.length = 0
    const ignored = pool.ignoreGroupHandoff(group.id, handoff.handoffId)
    expect(ignored.state).toBe('ignored')
    expect(prompts).toHaveLength(0)
    const afterIgnoreGroup = pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!)
    expect(afterIgnoreGroup.decisionCount).toBeUndefined()

    // Mutation ②: Human explicitly wakes B from Kanban task card AFTER ignore -> succeeds, wakes B, keeps ignored handoff audit intact!
    const wakeB = pool.wakeGroupTaskMember({ groupId: group.id, taskId: t1.id, targetChatId: chatB })
    expect(wakeB.task.assigneeChatId).toBe(chatB)
    expect(wakeB.task.status).toBe('doing')
    await Promise.all(wakeB.wakes)
    expect(prompts.some(p => p.sessionId === sidByChat.get(chatB))).toBe(true)
    expect(prompts.some(p => p.sessionId === sidByChat.get(chatA) || p.sessionId === sidByChat.get(chatC))).toBe(false)
    // Prior ignored handoff audit record is untouched
    expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === handoff.handoffId)?.state).toBe('ignored')

    // Mutation ③: Reassign blocked task T-2 from B to C via wakeGroupTaskMember -> transfers to C & wakes ONLY C
    const t2 = groupTasks.createTask(
      group.id,
      { kind: 'bot', chatId: chatA, name: '架构师' },
      { title: '修复鉴权回归', status: 'blocked', assignee: '构建师', blockedReason: '需评审官先复核' },
      peers,
    ).task
    prompts.length = 0
    const wakeC = pool.wakeGroupTaskMember({ groupId: group.id, taskId: t2.id, targetChatId: chatC })
    expect(wakeC.task.assigneeChatId).toBe(chatC)
    expect(wakeC.previousAssigneeChatId).toBe(chatB)
    await Promise.all(wakeC.wakes)
    expect(prompts.some(p => p.sessionId === sidByChat.get(chatC))).toBe(true)
    expect(prompts.some(p => p.sessionId === sidByChat.get(chatB))).toBe(false)

    // Mutation ⑥: Plain `todo` task with NO handoff record -> wakeGroupTaskMember wakes assignee B
    const t3 = groupTasks.createTask(
      group.id,
      { kind: 'bot', chatId: chatA, name: '架构师' },
      { title: '补齐发布检查单', status: 'todo', assignee: '构建师' },
      peers,
    ).task
    prompts.length = 0
    const wakeTodo = pool.wakeGroupTaskMember({ groupId: group.id, taskId: t3.id, targetChatId: chatB })
    expect(wakeTodo.task.assigneeChatId).toBe(chatB)
    await Promise.all(wakeTodo.wakes)
    expect(prompts.some(p => p.sessionId === sidByChat.get(chatB))).toBe(true)
  })

  it('UI mutations ① ② ③ ④ ⑤ ⑥: pending shows link only; ignore leaves ZERO zombie + exposes wake/reassign; bot-declined single-place; expired actionable; todo wakeable', async () => {
    const now = Date.now()
    const members: readonly SharedDomainHandoffMember[] = [
      { chatId: 'chat-a', name: '架构师', busy: false },
      { chatId: 'chat-b', name: '构建师', busy: false },
      { chatId: 'chat-c', name: '评审官', busy: false },
    ]
    const taskPending: PanelGroupTask = {
      id: 'T-1',
      title: '补齐 CLI guide',
      status: 'blocked',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      blockedReason: '等待构建师落盘',
      version: 1,
      createdAt: now - 60_000,
      updatedAt: now - 10_000,
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
    }
    const taskIgnored: PanelGroupTask = {
      id: 'T-2',
      title: '已忽略交接的受阻任务',
      status: 'blocked',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      blockedReason: '等待处理',
      version: 1,
      createdAt: now - 120_000,
      updatedAt: now - 20_000,
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
    }
    const taskDeclined: PanelGroupTask = {
      id: 'T-3',
      title: '被 Bot 拒接的受阻任务',
      status: 'blocked',
      assigneeChatId: 'chat-c',
      assigneeName: '评审官',
      blockedReason: '等评审',
      version: 1,
      createdAt: now - 180_000,
      updatedAt: now - 30_000,
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
    }
    const taskExpired: PanelGroupTask = {
      id: 'T-4',
      title: '已过期交接的受阻任务',
      status: 'blocked',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      blockedReason: '30分钟未处理',
      version: 1,
      createdAt: now - 2_400_000,
      updatedAt: now - 2_000_000,
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
    }
    const taskTodo: PanelGroupTask = {
      id: 'T-5',
      title: '普通待办任务',
      status: 'todo',
      assigneeChatId: 'chat-b',
      assigneeName: '构建师',
      version: 1,
      createdAt: now - 50_000,
      updatedAt: now - 5_000,
      createdBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
      updatedBy: { kind: 'bot', chatId: 'chat-a', name: '架构师' },
    }
    const handoffs: readonly PanelGroupHandoff[] = [
      {
        handoffId: 'ho-pending',
        state: 'pending',
        taskId: 'T-1',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '请构建师补齐 CLI guide',
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      },
      {
        handoffId: 'ho-ignored',
        state: 'ignored',
        taskId: 'T-2',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '被用户忽略',
        createdAt: now - 20_000,
        updatedAt: now - 15_000,
        resolvedBy: 'user',
        reason: 'user-ignored',
      },
      {
        handoffId: 'ho-declined',
        state: 'bot-declined',
        taskId: 'T-3',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-c',
        targetName: '评审官',
        intent: '请评审官复核',
        declineReason: '前置文档未更新',
        createdAt: now - 30_000,
        updatedAt: now - 25_000,
        resolvedBy: 'target-bot',
        reason: 'bot-declined',
      },
      {
        handoffId: 'ho-expired',
        state: 'expired',
        taskId: 'T-4',
        fromChatId: 'chat-a',
        fromName: '架构师',
        targetChatId: 'chat-b',
        targetName: '构建师',
        intent: '超时未拍板',
        createdAt: now - 2_000_000,
        updatedAt: now - 100_000,
        reason: 'timeout-30m',
      },
    ]

    const domainSnap = {
      status: 'ready' as const,
      fetchedAt: now,
      tasks: [taskPending, taskIgnored, taskDeclined, taskExpired, taskTodo],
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

    const onWakeTaskMember = vi.fn(async () => {})
    const onApprovePendingHandoff = vi.fn(async () => {})
    const onIgnorePendingHandoff = vi.fn(async () => {})

    const { container } = render(
      createElement(SharedDomainPanel, {
        domain,
        wide: true,
        handoffMembers: members,
        onApprovePendingHandoff,
        onIgnorePendingHandoff,
        onWakeTaskMember,
        t,
      }),
    )

    // 1. Top "待你拍板" has EXACTLY 2 actionable handoffs (`ho-pending` + `ho-expired`) and ZERO zombie blocked-task cards!
    const decSection = container.querySelector('[data-shared-domain-section="decisions"]')
    expect(decSection).not.toBeNull()
    expect(decSection!.getAttribute('data-decision-count')).toBe('2')
    expect(container.querySelector('[data-decision-handoff="ho-pending"]')).not.toBeNull()
    expect(container.querySelector('[data-decision-handoff="ho-expired"]')).not.toBeNull()
    expect(container.querySelector('[data-decision-blocked-task]')).toBeNull()

    // 2. Expired handoff in "待你拍板" has BOTH manual-approve and ignore buttons (NOT a dead zombie card!)
    const expApprove = container.querySelector('[data-decision-manual-approve="ho-expired"]') as HTMLButtonElement
    const expIgnore = container.querySelector('[data-decision-ignore="ho-expired"]') as HTMLButtonElement
    expect(expApprove).not.toBeNull()
    expect(expIgnore).not.toBeNull()
    fireEvent.click(expApprove)
    expect(onApprovePendingHandoff).toHaveBeenCalledWith(handoffs[3], { manualOverride: true })

    // 3. Mutation ⑤: bot-declined appears ONLY in `bot-declined` section (not duplicated in decisions)
    expect(container.querySelector('[data-declined-handoff="ho-declined"]')).not.toBeNull()
    expect(container.querySelector('[data-decision-handoff="ho-declined"]')).toBeNull()

    // 4. Mutation ④: T-1 (with pending handoff) shows ONLY quiet "待拍板 ↗" link in Kanban, NO duplicate approve/wake button
    const t1Card = container.querySelector('[data-domain-task="T-1"]')!
    expect(t1Card.querySelector('[data-domain-task-pending-link="T-1"]')).not.toBeNull()
    expect(t1Card.querySelector('[data-domain-task-wake="T-1"]')).toBeNull()
    expect(t1Card.querySelector('[data-domain-task-handoff="T-1"]')).toBeNull()

    // 5. Mutation ① + ②: T-2 (after ignore) has ZERO card in decisions, AND exposes clickable "唤起 构建师" in Kanban!
    const t2Wake = container.querySelector('[data-domain-task-wake="T-2"]') as HTMLButtonElement
    expect(t2Wake).not.toBeNull()
    expect(t2Wake.textContent).toContain('构建师')
    fireEvent.click(t2Wake)
    await waitFor(() => {
      expect(onWakeTaskMember).toHaveBeenCalledWith(taskIgnored, 'chat-b')
    })

    // 6. Mutation ③: T-2 `⋯` menu offers "改派给 评审官" -> calls onWakeTaskMember(taskIgnored, 'chat-c')
    const t2MenuBtn = container.querySelector('[data-domain-task-menu="T-2"]') as HTMLButtonElement
    fireEvent.click(t2MenuBtn)
    const reassignC = container.querySelector('[data-menu-item-id="reassign:chat-c"]') as HTMLButtonElement
    expect(reassignC).not.toBeNull()
    fireEvent.click(reassignC)
    await waitFor(() => {
      expect(onWakeTaskMember).toHaveBeenCalledWith(taskIgnored, 'chat-c')
    })

    // 7. Mutation ⑥: Plain `todo` task T-5 (no handoff) exposes clickable "唤起 构建师" in Kanban!
    const t5Wake = container.querySelector('[data-domain-task-wake="T-5"]') as HTMLButtonElement
    expect(t5Wake).not.toBeNull()
    fireEvent.click(t5Wake)
    await waitFor(() => {
      expect(onWakeTaskMember).toHaveBeenCalledWith(taskTodo, 'chat-b')
    })
  })
})
