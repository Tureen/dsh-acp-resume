// @vitest-environment jsdom
/**
 * D138 · Structured `propose_handoff(taskId)` Mid-Turn Task Blocking & Right-Rail Unactionable Fallback (2.1.5):
 *
 * Mutations:
 *  1. Bot calls `propose_handoff(taskId)` while still running -> linked `doing` task immediately transitions to
 *     `blocked` (`blockedReason` = summary, `updatedBy` = proposing Bot) and pending right-rail card appears.
 *  2. Clicking Approve while proposing Bot is still running -> SUCCEEDS (no `task-not-actionable`), transfers
 *     task to target Bot, and wakes target Bot; proposer finishing later creates zero duplicate handoffs.
 *  3. `propose_handoff` WITHOUT `taskId` -> existing `doing` tasks remain untouched.
 *  4. Prose `@Peer` fallback (no `propose_handoff`) -> unchanged (still created on settle as `text-fallback`).
 *  5. Task already `done` or purged (or approve rejected with non-busy error) -> host rejects AND right-rail
 *     Approve button is disabled with explicit reason (never clickable-then-error loop).
 *  6. Optimistic lock: same-turn `update_task` + `propose_handoff` in BOTH orders -> zero `GroupTaskConflictError`,
 *     and `update_task(blocked)` followed by `propose_handoff` yields strictly 1 pending handoff (no double card).
 *
 * @module dsh-acp-resume/tests/d138-handoff-proposal-timing.spec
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
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open?: boolean; title?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool, GroupHandoffError } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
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

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly Record<string, unknown>[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()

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
        prompt: async (input: string | readonly Record<string, unknown>[]) => {
          const blocks = typeof input === 'string' ? [{ type: 'text', text: input }] : input
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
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

  return { pool, bridge, wakesBySession }
}

function makeDomainSource(snap: GroupDomainSnapshot): GroupDomainSourceFace {
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

describe('D138 · Mid-turn propose_handoff(taskId) task blocking & right-rail unactionable fallback', () => {
  it('Mutations ①②: propose_handoff(taskId) while Bot is still running marks task blocked immediately and Approve succeeds mid-turn without waking duplicates on settle', async () => {
    const dir = makeTempDir('d138-midturn-')
    let releaseReviewerTurn!: () => void
    const reviewerDone = new Promise<void>(resolve => { releaseReviewerTurn = resolve })
    let reviewerStarted!: () => void
    const reviewerRunning = new Promise<void>(resolve => { reviewerStarted = resolve })
    const wokenSessions: string[] = []

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      wokenSessions.push(sid)
      if (sid === 'rem-1') {
        reviewerStarted()
        await reviewerDone
        return { output: '已完成一审，@主设计架构 请按 4 项 P1 修订。', stopReason: 'completed' }
      }
      return { output: '已接手并开始修订 D076 设计文档。', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '评审官', purpose: 'review', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'LingCLI 专题',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })

      // Start Reviewer turn (keeps Reviewer running in-flight)
      pool.postToGroupRoom(group.id, '@评审官 开始一审 D076')
      await reviewerRunning

      const grantA = await bridge.issueGroup(chatA)
      const created = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '[0.2.8] 云侧个人技能管理设计',
        status: 'doing',
        assignee: '评审官',
      })
      expect(created.isError).toBe(false)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')?.status).toBe('doing')

      // Mutation ①: Mid-turn `propose_handoff` with `taskId: 'T-1'` immediately marks T-1 `blocked`
      const proposed = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '修订 D076 设计文档，闭环一审 4 项 P1 缺口',
        context: '已完成只读评审，结论为退回修改',
        deliverable: '修订后的 D076-cloud-skill-management.md',
        taskId: 'T-1',
      })
      expect(proposed.isError).toBe(false)
      const parsedProposal = JSON.parse(proposed.text) as { ok: boolean; handoffId: string }
      expect(parsedProposal.ok).toBe(true)

      const taskMid = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')
      expect(taskMid?.status).toBe('blocked')
      expect(taskMid?.blockedReason).toBe('修订 D076 设计文档，闭环一审 4 项 P1 缺口')
      expect(taskMid?.updatedBy.chatId).toBe(chatA)
      const pendingMid = pool.reconcileGroupHandoffs(group.id).filter(h => h.state === 'pending')
      expect(pendingMid).toHaveLength(1)
      expect(pendingMid[0]?.handoffId).toBe(parsedProposal.handoffId)
      expect(pendingMid[0]?.sourceReplySeq).toBeUndefined()

      // Mutation ②: Clicking Approve while Reviewer is STILL running SUCCEEDS (no `task-not-actionable`)
      const approved = pool.approveGroupHandoff({
        groupId: group.id,
        handoffId: parsedProposal.handoffId,
        targetChatId: chatB,
      })
      expect(approved.alreadyApproved).toBe(false)
      expect(approved.noOp).not.toBe(true)
      await waitFor(() => {
        expect(wokenSessions).toContain('rem-2')
      })

      // Task transferred cleanly to 主设计架构 (`doing`)
      const afterApproveTask = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')
      expect(afterApproveTask?.status).toBe('doing')
      expect(afterApproveTask?.assigneeChatId).toBe(chatB)

      // Now let Reviewer finish its turn (which also mentions @主设计架构) -> zero duplicate pending handoff!
      releaseReviewerTurn()
      await waitFor(() => {
        const entries = pool.readGroupPosts(group.id)
        expect(entries.some(e => e.kind === 'reply' && e.chatId === chatA)).toBe(true)
      })
      const finalPending = pool.reconcileGroupHandoffs(group.id).filter(h => h.state === 'pending')
      expect(finalPending).toHaveLength(0)
    } finally {
      releaseReviewerTurn()
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutations ③④: taskless propose_handoff leaves tasks untouched; prose @Peer fallback remains settle-time text-fallback', async () => {
    const dir = makeTempDir('d138-taskless-fallback-')
    const { pool, bridge } = makePoolWithBridge(dir, async () => ({
      output: '@主设计架构 请顺手看一下这个配置',
      stopReason: 'completed',
    }))

    try {
      const botA = pool.createBot({ name: '评审官', purpose: 'review', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'G2',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })

      const grantA = await bridge.issueGroup(chatA)
      await mcpCall(grantA.url, grantA.token, 'create_task', { title: '独立任务', status: 'doing', assignee: '评审官' })
      const beforeTask = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')!

      // Mutation ③: propose_handoff WITHOUT taskId leaves T-1 completely untouched
      const res = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '口头协助排查一个问题',
        context: '与当前任务无关的临时核对',
      })
      expect(res.isError).toBe(false)
      const afterTask = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')!
      expect(afterTask.status).toBe('doing')
      expect(afterTask.updatedAt).toBe(beforeTask.updatedAt)

      const propId = (JSON.parse(res.text) as { handoffId: string }).handoffId
      pool.ignoreGroupHandoff(group.id, propId)

      // Mutation ④: Prose `@主设计架构` without calling `propose_handoff` still creates `text-fallback` on settle
      pool.postToGroupRoom(group.id, '@评审官 检查配置')
      await waitFor(() => {
        const handoffs = pool.reconcileGroupHandoffs(group.id)
        expect(handoffs.some(h => h.state === 'pending' && h.targetChatId === chatB && h.origin === 'text-fallback')).toBe(true)
      })
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')?.status).toBe('doing')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutation ⑥: optimistic lock — same-turn update_task + propose_handoff in BOTH orders has ZERO conflict and ZERO duplicate pending handoff', async () => {
    const dir = makeTempDir('d138-optlock-')
    const { pool, bridge } = makePoolWithBridge(dir, async () => ({ output: 'ok', stopReason: 'completed' }))

    try {
      const botA = pool.createBot({ name: '评审官', purpose: 'review', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'G3',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })

      const grantA = await bridge.issueGroup(chatA)

      // Order 1: `update_task` FIRST (v1 -> v2), then `propose_handoff(T-1)`
      await mcpCall(grantA.url, grantA.token, 'create_task', { title: '顺序一任务', status: 'doing', assignee: '评审官' })
      const u1 = await mcpCall(grantA.url, grantA.token, 'update_task', { id: 'T-1', notes: '已核对 4 项 P1', expectedVersion: 1 })
      expect(u1.isError).toBe(false)
      const p1 = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '请修订 4 项 P1',
        context: '一审退回',
        taskId: 'T-1',
      })
      expect(p1.isError).toBe(false)
      const t1 = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')!
      expect(t1.status).toBe('blocked')
      expect(t1.notes).toBe('已核对 4 项 P1')

      // Order 2: `propose_handoff(T-2)` FIRST, then Bot's own `update_task(T-2, expectedVersion: 1)` in same turn -> NO conflict!
      await mcpCall(grantA.url, grantA.token, 'create_task', { title: '顺序二任务', status: 'doing', assignee: '评审官' })
      const p2 = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '交回架构修订',
        context: '同步补录 notes',
        taskId: 'T-2',
      })
      expect(p2.isError).toBe(false)
      const u2 = await mcpCall(grantA.url, grantA.token, 'update_task', { id: 'T-2', notes: '后补评审细节', expectedVersion: 1 })
      expect(u2.isError).toBe(false)
      const t2 = pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-2')!
      expect(t2.status).toBe('blocked')
      expect(t2.notes).toBe('后补评审细节')

      // Order 3: `update_task(T-3, status: blocked)` then `propose_handoff(T-3)` -> strictly 1 pending handoff (structured replaces bare task-only)
      await mcpCall(grantA.url, grantA.token, 'create_task', { title: '防双卡任务', status: 'doing', assignee: '评审官' })
      const u3 = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-3',
        status: 'blocked',
        assignee: '主设计架构',
        blockedReason: '需要架构师处理',
        expectedVersion: 1,
      })
      expect(u3.isError).toBe(false)
      const p3 = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '结构化交接替代裸阻塞',
        context: '详情已整理',
        taskId: 'T-3',
      })
      expect(p3.isError).toBe(false)
      const pendingT3 = pool.reconcileGroupHandoffs(group.id).filter(h => h.state === 'pending' && h.taskId === 'T-3')
      expect(pendingT3).toHaveLength(1)
      expect(pendingT3[0]?.origin).toBe('tool')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutation ⑤: task already done/purged -> host rejects AND right-rail Approve button is disabled with explicit reason (both proactive & post-reject)', async () => {
    const dir = makeTempDir('d138-done-fallback-')
    const { pool, bridge } = makePoolWithBridge(dir, async () => ({ output: 'ok', stopReason: 'completed' }))

    try {
      const botA = pool.createBot({ name: '评审官', purpose: 'review', defaultCwd: dir })
      const botB = pool.createBot({ name: '主设计架构', purpose: 'design', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'G5',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })

      const grantA = await bridge.issueGroup(chatA)

      // Host check (updated by D146 Scenario 2): proposing on an already-`done` task is rejected at MCP layer (`isError: true`);
      // a pre-existing legacy pending handoff linked to a `done` task still throws `GroupHandoffError` on regular approve.
      await mcpCall(grantA.url, grantA.token, 'create_task', { title: '已完成任务', status: 'done', outcome: '已完结' })
      const pDone = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '主设计架构',
        summary: '尝试交接已完成任务',
        context: '边界测试',
        taskId: 'T-1',
      })
      expect(pDone.isError).toBe(true)
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === 'T-1')?.status).toBe('done')
      ;(pool as unknown as {
        groupLog: { append: (gid: string, entry: Record<string, unknown>) => unknown }
      }).groupLog.append(group.id, {
        kind: 'handoff',
        at: Date.now(),
        handoffId: 'ho-d138-done-legacy',
        state: 'pending',
        origin: 'tool',
        fromChatId: chatA,
        fromName: '评审官',
        targetChatId: chatB,
        targetName: '主设计架构',
        taskId: 'T-1',
        summary: '尝试交接已完成任务',
        context: '边界测试',
      })
      expect(() => pool.approveGroupHandoff({ groupId: group.id, handoffId: 'ho-d138-done-legacy', targetChatId: chatB })).toThrow(GroupHandoffError)

      // UI check 5a (proactive): snapshot shows linked task is `done` -> Approve button disabled + reason visible before click
      const doneTask: PanelGroupTask = {
        id: 'T-1',
        title: '已完成任务',
        status: 'done',
        outcome: '已完结',
        createdBy: { kind: 'bot', chatId: chatA, name: '评审官' },
        updatedBy: { kind: 'user', name: '用户' },
        version: 2,
        createdAt: 1000,
        updatedAt: 2000,
      }
      const handoffDone: PanelGroupHandoff = {
        handoffId: 'ho-done',
        taskId: 'T-1',
        fromChatId: chatA,
        fromName: '评审官',
        targetChatId: chatB,
        targetName: '主设计架构',
        intent: '修订设计',
        summary: '修订设计',
        context: '测试',
        origin: 'tool',
        approvalMode: 'manual',
        hopCount: 0,
        state: 'pending',
        createdAt: 1500,
        updatedAt: 1500,
      }
      const snapDone: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 3,
        tasks: [doneTask],
        deletedTasks: [],
        boards: [],
        handoffs: [handoffDone],
        attentionNotices: [],
        fetchedAt: 3000,
      }
      const onApproveSpy = vi.fn(async () => {})
      const { container, rerender } = render(
        <SharedDomainPanel
          domain={makeDomainSource(snapDone)}
          wide
          handoffMembers={[
            { chatId: chatA, name: '评审官', busy: false },
            { chatId: chatB, name: '主设计架构', busy: false },
          ]}
          onApprovePendingHandoff={onApproveSpy}
          t={t}
        />,
      )
      const btnDone = container.querySelector('[data-decision-approve="ho-done"]') as HTMLButtonElement
      expect(btnDone).not.toBeNull()
      expect(btnDone.disabled).toBe(true)
      expect(container.querySelector('[data-decision-unactionable-reason="ho-done"]')?.textContent).toContain('标为完成')

      // UI check 5b (post-reject fallback): stale snapshot looks actionable, approve rejects with non-busy error -> button turns disabled + reason visible
      const handoffStale: PanelGroupHandoff = {
        ...handoffDone,
        handoffId: 'ho-stale',
        taskId: 'T-2',
      }
      const blockedTask: PanelGroupTask = {
        ...doneTask,
        id: 'T-2',
        status: 'blocked',
        blockedReason: '待交接',
      }
      const snapStale: GroupDomainSnapshot = {
        ...snapDone,
        tasks: [blockedTask],
        handoffs: [handoffStale],
      }
      const rejectApprove = vi.fn(async () => {
        throw new Error('该工作事项当前状态无需交接。')
      })
      rerender(
        <SharedDomainPanel
          domain={makeDomainSource(snapStale)}
          wide
          handoffMembers={[
            { chatId: chatA, name: '评审官', busy: false },
            { chatId: chatB, name: '主设计架构', busy: false },
          ]}
          onApprovePendingHandoff={rejectApprove}
          t={t}
        />,
      )
      const btnStale = container.querySelector('[data-decision-approve="ho-stale"]') as HTMLButtonElement
      expect(btnStale.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(btnStale)
      })
      await waitFor(() => {
        const updatedBtn = container.querySelector('[data-decision-approve="ho-stale"]') as HTMLButtonElement
        expect(updatedBtn.disabled).toBe(true)
        expect(container.querySelector('[data-decision-unactionable-reason="ho-stale"]')?.textContent).toContain('无需交接')
      })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
