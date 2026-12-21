// @vitest-environment jsdom
/**
 * D182 (2.3.2) · Unconditional Auto-Handoff, Target-Busy D168 Queuing, Stuck-Turn Detection & Single-Priority Group Badge:
 *
 * Covers every 2.3.2 contract & mutation guard end-to-end:
 * 1. Unconditional auto-handoff (D174 revision) + `autoReason` persistence &「为什么问你」UI + legacy 2.2.x zero-migration load.
 * 2. Target-busy policy handoff queuing onto D168 queue (delayed task transfer on delivery, cancel -> `cancelled`, UI hides Edit & skips backup, real errors still fall back).
 * 3. Stuck-turn detection (`stuckTurnMs` silence window, activity refresh prevents false positive, Stop kills hung turn, UI running card + member strip + left-rail Red, `chatEqual` reactivity, `listChats` `busy !== true` guardrail).
 * 4. Left-rail group row single-priority badge (Red > Amber > Blue > Green).
 *
 * @module dsh-acp-resume/tests/d182-unconditional-auto-handoff.spec
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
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
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool, DEFAULT_STUCK_TURN_MS } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import type { GroupSystemNotice } from '../src/bot-group-store.ts'
import type { TurnEvent } from '../src/turn-events.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { chatEqual } from '../src/client/snapshot-equal.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoff,
  PanelGroupHandoffPolicy,
  PanelGroupRecord,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  localStorage.clear()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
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

async function flushAsync(ms = 60): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface MockPromptContext {
  readonly signal: AbortSignal
  readonly emitEvent: (event: TurnEvent) => void
  readonly emitText: (text: string) => void
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly Record<string, unknown>[],
    ctx: MockPromptContext,
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' },
  opts?: { readonly stuckTurnMs?: number; readonly registryPath?: string },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()
  const disposedSessions: string[] = []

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
    registryPath: opts?.registryPath ?? join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    ...(opts?.stuckTurnMs === undefined ? {} : { stuckTurnMs: opts.stuckTurnMs }),
    mainContextBridge: bridge,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++nextRemote}`
      let cancelActive: (() => void) | undefined
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (
          input: string | readonly Record<string, unknown>[],
          signal: AbortSignal,
          textSink?: { receiveText?(text: string): void },
          _perm?: unknown,
          eventSink?: { receiveEvent?(event: TurnEvent): void },
        ) => {
          const blocks = typeof input === 'string' ? [{ type: 'text', text: input }] : input
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const ac = new AbortController()
          const onOuterAbort = () => { ac.abort() }
          if (signal.aborted) ac.abort()
          else signal.addEventListener('abort', onOuterAbort, { once: true })
          cancelActive = () => { ac.abort() }
          try {
            const r = await onPrompt(sid, blocks, {
              signal: ac.signal,
              emitEvent: ev => { eventSink?.receiveEvent?.(ev) },
              emitText: txt => { textSink?.receiveText?.(txt) },
            })
            return {
              output: r.output ? [{ type: 'text', text: r.output }] : [],
              stopReason: r.stopReason,
            }
          } finally {
            signal.removeEventListener('abort', onOuterAbort)
            cancelActive = undefined
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => { cancelActive?.() },
        notifyCancel: () => { cancelActive?.() },
        dispose: async () => {
          cancelActive?.()
          disposedSessions.push(sid)
        },
      }
    },
  )
  return { pool, bridge, wakesBySession, disposedSessions }
}

function makeDomainSource(handoffs: readonly PanelGroupHandoff[]): GroupDomainSourceFace {
  const snap: GroupDomainSnapshot = {
    status: 'ready',
    tasksRevision: 1,
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs,
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
  }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, fetchedAt: 1_000 }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ kind: 'turn', seq: 1, message: '', output: '' }),
  }
}

describe('D182 (2.3.2) · Unconditional Auto-Handoff, Target-Busy Queue, Stuck Detection & Single-Priority Badge', () => {
  it('①⑦ Unconditional auto-handoff: legacy 2.2.x `auto-when-viewing` registry loads verbatim and auto-approves with zero presence', async () => {
    const dir = makeTempDir('d182-legacy-')
    const registryPath = join(dir, 'registry.json')

    // Write a realistic 2.2.x registry file directly on disk (mode: 'auto-when-viewing', zero migration needed)
    const legacyRegistry = {
      version: 1,
      sessions: [
        {
          chatId: 'chat-a',
          remoteSessionId: 'rem-a',
          cwd: dir,
          backend: 'default',
          direct: true,
          botId: 'bot-a',
          command: 'fake-cli',
          args: ['acp'],
          lastActive: 1_000,
        },
        {
          chatId: 'chat-b',
          remoteSessionId: 'rem-b',
          cwd: dir,
          backend: 'default',
          direct: true,
          botId: 'bot-b',
          command: 'fake-cli',
          args: ['acp'],
          lastActive: 1_000,
        },
      ],
      bots: [
        { id: 'bot-a', name: '主设计架构', purpose: '架构设计', defaultCwd: dir, createdAt: 1_000, updatedAt: 1_000 },
        { id: 'bot-b', name: '评审官', purpose: '代码评审', defaultCwd: dir, createdAt: 1_000, updatedAt: 1_000 },
      ],
      groups: [
        {
          id: 'grp-legacy',
          name: 'LingCLI 专题',
          defaultCwd: dir,
          hostChatId: 'chat-a',
          revision: 3,
          members: [{ chatId: 'chat-a' }, { chatId: 'chat-b' }],
          handoffPolicies: [
            {
              id: 'hp-legacy-ab',
              fromBotId: 'bot-a',
              toBotId: 'bot-b',
              mode: 'auto-when-viewing',
              maxAutoHops: 2,
              enabled: true,
            },
          ],
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
    }
    writeFileSync(registryPath, JSON.stringify(legacyRegistry, null, 2), 'utf8')

    let grantA: { url: string; token: string } | undefined
    const { pool, bridge, wakesBySession } = makePoolWithBridge(
      dir,
      async (sid) => {
        if (sid === 'rem-a') {
          const r = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '评审官',
            summary: '复核接口实现',
            context: '已完成本轮修改，请做静态复审',
          })
          expect(r.isError).toBe(false)
          return { output: '架构侧修改完成，请评审官检查。', stopReason: 'completed' }
        }
        return { output: '评审通过。', stopReason: 'completed' }
      },
      { registryPath },
    )

    try {
      // Confirm legacy `auto-when-viewing` policy loaded verbatim
      const loadedGroup = pool.listGroups().find(g => g.id === 'grp-legacy')!
      expect(loadedGroup.handoffPolicies).toHaveLength(1)
      expect(loadedGroup.handoffPolicies![0]!.mode).toBe('auto-when-viewing')
      // Confirm `reportGroupPresence` method is completely removed
      expect('reportGroupPresence' in pool).toBe(false)

      grantA = await bridge.issueGroup('chat-a')
      const posted = pool.postToGroupRoom('grp-legacy', '@主设计架构 提交复审')
      await Promise.all(posted.wakes)
      await flushAsync(100)

      // Zero presence ever reported -> STILL auto-approved immediately!
      expect(wakesBySession.get('rem-b')).toBe(1)
      const dom = pool.getGroupDomain('grp-legacy')
      expect(dom.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      expect(dom.handoffs[0]!.state).toBe('approved')
      expect(dom.handoffs[0]!.resolvedBy).toBe('policy')
      const sysTrace = pool.readGroupPosts('grp-legacy').find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      expect(sysTrace?.summary).toContain('已按策略自动交接')
      expect(sysTrace?.handoff?.by).toBe('policy')
      // Disk registry keeps `mode: 'auto-when-viewing'` intact (zero forced rewrite)
      const rawAfter = JSON.parse(readFileSync(registryPath, 'utf8')) as typeof legacyRegistry
      expect(rawAfter.groups[0]!.handoffPolicies[0]!.mode).toBe('auto-when-viewing')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('②③④⑤ (UI) SharedDomainPanel renders「为什么问你」for risk/loop/max-hops/no-policy and inline「以后自动」button on no-policy', async () => {
    const onUpdateGroupPolicies = vi.fn(async (_policies: readonly PanelGroupHandoffPolicy[]) => {})
    const memberBotIdByChatId = new Map<string, string>([
      ['chat-a', 'bot-a'],
      ['chat-b', 'bot-b'],
    ])
    const nowTs = Date.now()
    const handoffs: PanelGroupHandoff[] = [
      {
        handoffId: 'ho-risk',
        state: 'pending',
        fromChatId: 'chat-a',
        fromName: '主设计架构',
        targetChatId: 'chat-b',
        targetName: '评审官',
        intent: '清理目录',
        summary: '清理旧产物',
        context: 'rm -rf ./dist',
        origin: 'tool',
        riskFlag: true,
        autoReason: 'risk-flagged',
        createdAt: nowTs - 4_000,
        updatedAt: nowTs - 4_000,
      },
      {
        handoffId: 'ho-loop',
        state: 'pending',
        fromChatId: 'chat-b',
        fromName: '评审官',
        targetChatId: 'chat-a',
        targetName: '主设计架构',
        intent: '退回修改',
        summary: '退回给主设计',
        context: '成环退回',
        origin: 'tool',
        autoReason: 'loop-detected',
        createdAt: nowTs - 3_000,
        updatedAt: nowTs - 3_000,
      },
      {
        handoffId: 'ho-hops',
        state: 'pending',
        fromChatId: 'chat-a',
        fromName: '主设计架构',
        targetChatId: 'chat-b',
        targetName: '评审官',
        intent: '第3跳',
        summary: '继续流转',
        context: '超出自动跳数',
        origin: 'tool',
        hopCount: 2,
        autoReason: 'max-hops',
        autoMaxHops: 2,
        createdAt: nowTs - 2_000,
        updatedAt: nowTs - 2_000,
      },
      {
        handoffId: 'ho-nopol',
        state: 'pending',
        fromChatId: 'chat-a',
        fromName: '主设计架构',
        targetChatId: 'chat-b',
        targetName: '评审官',
        intent: '常规交接',
        summary: '无规则交接',
        context: '该对子未配置规则',
        origin: 'tool',
        autoReason: 'no-policy',
        createdAt: nowTs - 1_000,
        updatedAt: nowTs - 1_000,
      },
    ]

    const view = render(
      <SharedDomainPanel
        domain={makeDomainSource(handoffs)}
        wide
        handoffMembers={[
          { chatId: 'chat-a', name: '主设计架构', busy: false },
          { chatId: 'chat-b', name: '评审官', busy: false },
        ]}
        groupPolicies={[]}
        memberBotIdByChatId={memberBotIdByChatId}
        onApprovePendingHandoff={async () => {}}
        onUpdateGroupPolicies={onUpdateGroupPolicies}
        t={t}
      />,
    )

    expect(view.container.querySelector('[data-decision-auto-reason-id="ho-risk"]')?.textContent).toContain('为什么问你：含敏感操作')
    expect(view.container.querySelector('[data-decision-auto-reason-id="ho-loop"]')?.textContent).toContain('评审官 → 主设计架构 → 评审官 成环')
    expect(view.container.querySelector('[data-decision-auto-reason-id="ho-hops"]')?.textContent).toContain('第 3 跳，上限 2')
    const noPolRow = view.container.querySelector('[data-decision-auto-reason-id="ho-nopol"]')!
    expect(noPolRow.textContent).toContain('未配置该对子的自动规则')

    // Click inline 「以后自动」 on no-policy card -> persists policy for bot-a -> bot-b!
    const enableBtn = view.container.querySelector<HTMLButtonElement>('[data-decision-enable-auto="ho-nopol"]')!
    expect(enableBtn).not.toBeNull()
    expect(enableBtn.textContent).toBe('以后自动')
    fireEvent.click(enableBtn)
    await waitFor(() => {
      expect(onUpdateGroupPolicies).toHaveBeenCalledTimes(1)
    })
    expect(onUpdateGroupPolicies.mock.calls[0]![0]).toEqual([
      {
        id: 'hp-bot-a-bot-b',
        fromBotId: 'bot-a',
        toBotId: 'bot-b',
        mode: 'auto-when-viewing',
        maxAutoHops: 2,
        enabled: true,
      },
    ])
  })

  it('Target-busy auto-handoff queues onto D168 queue, delays task transfer until delivery, supports cancel -> cancelled, and hides Edit in queue bar', async () => {
    const dir = makeTempDir('d182-busy-queue-')
    let grantA: { url: string; token: string } | undefined
    let holdB: (() => void) | undefined
    let taskId1 = ''
    let taskId2 = ''
    let aRun = 0

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        aRun += 1
        const tid = aRun === 1 ? taskId1 : taskId2
        const res = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '评审官',
          taskId: tid,
          summary: `交接任务 #${aRun}`,
          context: `方案 #${aRun} 完成，请评审官接手`,
        })
        expect(res.isError).toBe(false)
        return { output: `主设计完成 #${aRun}`, stopReason: 'completed' }
      }
      if (sid === 'rem-2') {
        if (holdB !== undefined) {
          await new Promise<void>(resolve => {
            const prev = holdB
            holdB = () => {
              prev?.()
              resolve()
            }
          })
        }
        return { output: '评审官完成本轮', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '主设计架构', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审官', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: '忙时排队群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [{
          id: 'hp-ab',
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'auto-when-viewing',
          maxAutoHops: 2,
          enabled: true,
        }],
      })
      grantA = await bridge.issueGroup(chatA)

      // Create two tasks assigned to A
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '任务一', status: 'doing', assignee: chatA })).isError).toBe(false)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '任务二', status: 'doing', assignee: chatA })).isError).toBe(false)
      const tasks = pool.getGroupDomain(group.id).tasks
      taskId1 = tasks[0]!.id
      taskId2 = tasks[1]!.id

      // 1. Occupy B, then have A propose handoff for taskId1
      holdB = () => {}
      const busyTurn1 = pool.postToGroupRoom(group.id, '@评审官 先跑一个耗时检查')
      await flushAsync(25)

      const aTurn1 = pool.postToGroupRoom(group.id, '@主设计架构 交接任务一')
      await Promise.all(aTurn1.wakes)
      await flushAsync(80)

      // Assertions while B is STILL busy:
      // - NOT pending, ZERO `auto-handoff-failed` notice
      // - Queued on B with `reason: 'handoff-target-busy'` + `fromHandoffId`
      // - Stream has queued trace `已按策略交接给 评审官，等 评审官 本轮结束后送达`
      // - Task 1 is STILL owned by A (ownership transfers ONLY on delivery!)
      const domWhileBusy = pool.getGroupDomain(group.id)
      expect(domWhileBusy.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      expect(domWhileBusy.attentionNotices.some(n => n.kind === 'auto-handoff-failed')).toBe(false)
      const qWhileBusy = pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []
      expect(qWhileBusy).toHaveLength(1)
      expect(qWhileBusy[0]!.reason).toBe('handoff-target-busy')
      expect(qWhileBusy[0]!.fromHandoffId).toBeDefined()
      const traceQueued = pool.readGroupPosts(group.id).find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.summary.includes('等 评审官 本轮结束后送达'),
      )
      expect(traceQueued).toBeDefined()
      expect(domWhileBusy.tasks.find(item => item.id === taskId1)?.assigneeChatId).toBe(chatA)

      // Verify UI queue bar renders `[data-queue-handoff]` with Cancel but ZERO Edit button, and writes ZERO localStorage backup!
      const chatBPanel: PanelChat = {
        chatId: chatB,
        botId: botB.id,
        groupId: group.id,
        remoteSessionId: 'rem-2',
        cwd: dir,
        backend: 'default',
        active: true,
        direct: true,
        lastActive: 1_000,
        inFlight: { chatId: chatB, message: 'busy', startedAt: Date.now() - 10_000, groupId: group.id },
        queuedSends: qWhileBusy,
      }
      const uiRoomSnap: GroupRoomSnapshot = {
        status: 'ready',
        groupId: group.id,
        entries: [],
        lastSeq: 0,
        fetchedAt: 1_000,
        queuedSends: qWhileBusy,
      }
      const uiRoomSource: GroupRoomSourceFace = {
        subscribe: () => () => {},
        getSnapshot: () => uiRoomSnap,
        refresh: async () => {},
        domain: makeDomainSource([]),
      }
      const qView = render(
        <GroupRoomView
          group={{ ...group, members: [{ chatId: chatA }, { chatId: chatB }] }}
          source={uiRoomSource}
          chats={[chatBPanel]}
          bots={[botA, botB]}
          tabVisible
          sourceFor={() => makeDetailSource(chatBPanel)}
          onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
          onCancelQueued={async () => {}}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      expect(qView.container.querySelector('[data-room-queue-bar]')).not.toBeNull()
      expect(qView.container.querySelector(`[data-queue-handoff="${qWhileBusy[0]!.fromHandoffId}"]`)).not.toBeNull()
      expect(qView.container.querySelector(`[data-queue-cancel="${qWhileBusy[0]!.id}"]`)).not.toBeNull()
      expect(qView.container.querySelector(`[data-queue-edit="${qWhileBusy[0]!.id}"]`)).toBeNull()
      expect(localStorage.getItem('dsh:acp-resume:queued-backup:v1')).toBeNull()
      qView.unmount()

      // 2. Release B -> queued handoff auto-delivers & transfers taskId1 to B!
      const release1 = holdB
      holdB = undefined
      release1?.()
      await Promise.all(busyTurn1.wakes)
      await flushAsync(120)

      expect(wakesBySession.get('rem-2')).toBe(2)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []).toHaveLength(0)
      const task1After = pool.getGroupDomain(group.id).tasks.find(item => item.id === taskId1)!
      expect(task1After.assigneeChatId).toBe(chatB)
      expect(task1After.status).toBe('doing')

      // 3. Occupy B again, queue taskId2, then CANCEL from queue -> handoff becomes `cancelled`, task stays on A, B is NOT woken!
      holdB = () => {}
      const busyTurn2 = pool.postToGroupRoom(group.id, '@评审官 再跑一轮')
      await flushAsync(25)

      const aTurn2 = pool.postToGroupRoom(group.id, '@主设计架构 交接任务二')
      await Promise.all(aTurn2.wakes)
      await flushAsync(80)

      const q2 = pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []
      expect(q2).toHaveLength(1)
      const hoId2 = q2[0]!.fromHandoffId!
      const cancelled = pool.cancelQueuedSend(chatB, q2[0]!.id)
      expect(cancelled).toBeDefined()

      const release2 = holdB
      holdB = undefined
      release2?.()
      await Promise.all(busyTurn2.wakes)
      await flushAsync(100)

      // B ran only busyTurn2 (total 3 wakes), NOT taskId2 handoff!
      expect(wakesBySession.get('rem-2')).toBe(3)
      const ho2State = pool.getGroupDomain(group.id).handoffs.find(h => h.handoffId === hoId2)!
      expect(ho2State.state).toBe('cancelled')
      expect(ho2State.reason).toBe('user-cancelled')
      expect(pool.getGroupDomain(group.id).tasks.find(item => item.id === taskId2)?.assigneeChatId).toBe(chatA)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Stuck-turn detection (pool + UI + chatEqual + busy guardrail): silent turn flags stuck=true, live events prevent false positive, Stop kills hung turn', async () => {
    expect(DEFAULT_STUCK_TURN_MS).toBe(8 * 60_000)

    // 1. chatEqual detects `inFlight.stuck` flip so polling re-renders!
    const baseChat: PanelChat = {
      chatId: 'c1',
      remoteSessionId: 'r1',
      cwd: '/tmp',
      active: true,
      lastActive: 1_000,
      inFlight: { chatId: 'c1', message: 'hi', startedAt: 1_000, lastActivityAt: 1_000 },
    }
    expect(chatEqual(baseChat, { ...baseChat, inFlight: { ...baseChat.inFlight!, stuck: true } })).toBe(false)

    // 2. Real pool with short stuckTurnMs=80ms:
    const dir = makeTempDir('d182-stuck-')
    let mode: 'hang' | 'active-events' = 'hang'
    let releaseActive: (() => void) | undefined

    const { pool, bridge, disposedSessions } = makePoolWithBridge(
      dir,
      async (_sid, _blocks, ctx) => {
        if (mode === 'hang') {
          // Hang until aborted via `stopTurn` -> `close`
          await new Promise<void>(resolve => {
            if (ctx.signal.aborted) { resolve(); return }
            ctx.signal.addEventListener('abort', () => resolve(), { once: true })
          })
          return { output: '', stopReason: 'aborted' }
        }
        // Emit live events every 30ms for 160ms (> 80ms stuckTurnMs) -> must NEVER flag stuck!
        const timer = setInterval(() => {
          ctx.emitEvent({ kind: 'thought', text: 'still thinking...' })
        }, 30)
        try {
          await new Promise<void>(resolve => { releaseActive = resolve })
        } finally {
          clearInterval(timer)
        }
        return { output: 'active done', stopReason: 'completed' }
      },
      { stuckTurnMs: 80 },
    )

    try {
      const botA = pool.createBot({ name: '评审官', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const group = pool.createGroup({
        name: '卡住检测群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }],
      })

      // Scenario A: continuous events keep `stuck` undefined even past `stuckTurnMs`
      mode = 'active-events'
      const activeRun = pool.postToGroupRoom(group.id, '@评审官 长思考任务')
      await flushAsync(140)
      const activeProj = pool.listChats().find(c => c.chatId === chatA)!
      expect(activeProj.inFlight).toBeDefined()
      expect(activeProj.inFlight?.stuck).toBeUndefined()
      releaseActive?.()
      await Promise.all(activeRun.wakes)
      await flushAsync(30)

      // Scenario B: truly hung turn -> flags `inFlight.stuck = true`, never auto-kills, and `stopTurn` aborts & disposes child!
      mode = 'hang'
      const disposedBeforeHang = disposedSessions.length
      const hungRun = pool.postToGroupRoom(group.id, '@评审官 模拟挂死')
      await flushAsync(120)
      const stuckProj = pool.listChats().find(c => c.chatId === chatA)!
      expect(stuckProj.inFlight?.stuck).toBe(true)

      // Still alive (NO auto-kill!) until user explicitly clicks Stop
      expect(disposedSessions.length).toBe(disposedBeforeHang)

      // Render GroupRoomView with stuck chat -> shows amber stuck status + highlighted Stop on running card AND member strip!
      const onStopMember = vi.fn(async (cid: string) => { await pool.stopTurn(cid) })
      const stuckPanelChat: PanelChat = {
        ...stuckProj,
        inFlight: {
          ...stuckProj.inFlight!,
          startedAt: Date.now() - 10 * 60_000,
          lastActivityAt: Date.now() - 9 * 60_000,
          stuck: true,
        },
      }
      const roomSnap: GroupRoomSnapshot = { status: 'ready', groupId: group.id, entries: [], lastSeq: 0, fetchedAt: Date.now() }
      const roomSource: GroupRoomSourceFace = {
        subscribe: () => () => {},
        getSnapshot: () => roomSnap,
        refresh: async () => {},
        domain: makeDomainSource([]),
      }
      const uiView = render(
        <GroupRoomView
          group={{ ...group, members: [{ chatId: chatA }] }}
          source={roomSource}
          chats={[stuckPanelChat]}
          bots={[botA]}
          tabVisible
          sourceFor={() => makeDetailSource(stuckPanelChat)}
          onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
          onStopMember={onStopMember}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      expect(uiView.container.querySelector(`[data-member-stuck="${chatA}"]`)?.textContent).toContain('疑似卡住')
      expect(uiView.container.querySelector(`[data-room-running-stuck="${chatA}"]`)?.textContent).toContain('疑似卡住')
      const stopBtn = uiView.container.querySelector<HTMLButtonElement>(`[data-member-stuck-stop="${chatA}"]`)!
      expect(stopBtn).not.toBeNull()
      expect(stopBtn.getAttribute('data-room-stop-highlighted')).toBe('true')

      // Click Stop -> invokes stopTurn -> aborts & disposes hung child -> returns to idle!
      fireEvent.click(stopBtn)
      await Promise.all(hungRun.wakes)
      await flushAsync(40)

      expect(onStopMember).toHaveBeenCalledWith(chatA)
      expect(disposedSessions.length).toBeGreaterThan(disposedBeforeHang)
      expect(pool.listChats().find(c => c.chatId === chatA)?.inFlight).toBeUndefined()
      uiView.unmount()

      // Scenario C: `listChats` stale-`inFlight` guardrail (`busy !== true` suppresses stale `inFlight` + warns once)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const liveMap = (pool as unknown as {
        live: Map<string, { busy: boolean; conn: { processSettled: boolean }; inFlight?: { chatId: string; message: string; startedAt: number } }>
      }).live
      liveMap.set(chatA, {
        busy: false,
        conn: { processSettled: false },
        inFlight: { chatId: chatA, message: 'ghost', startedAt: 12345 },
      })
      expect(pool.listChats().find(c => c.chatId === chatA)?.inFlight).toBeUndefined()
      expect(pool.listChats().find(c => c.chatId === chatA)?.inFlight).toBeUndefined()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      liveMap.delete(chatA)
      warnSpy.mockRestore()
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Left-rail group row renders single-priority badge: Red (error/attention/stuck) > Amber (decision) > Blue (running) > Green (unread)', () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: 'B1', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'b2', name: 'B2', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'b3', name: 'B3', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'b4', name: 'B4', purpose: '', createdAt: 1, updatedAt: 1 },
    ]
    const chats: PanelChat[] = [
      // g1: stuck + decision + running + unread -> ONLY Red!
      {
        chatId: 'c1', botId: 'b1', groupId: 'g1', remoteSessionId: 'r1', cwd: '/tmp', backend: 'default', active: true, direct: true, lastActive: 100,
        inFlight: { chatId: 'c1', message: 'hung', startedAt: 10, lastActivityAt: 10, stuck: true },
      },
      // g2: decision + running + unread -> ONLY Amber!
      {
        chatId: 'c2', botId: 'b2', groupId: 'g2', remoteSessionId: 'r2', cwd: '/tmp', backend: 'default', active: true, direct: true, lastActive: 100,
        inFlight: { chatId: 'c2', message: 'run', startedAt: 10, lastActivityAt: Date.now() },
      },
      // g3: running + unread -> ONLY Blue!
      {
        chatId: 'c3', botId: 'b3', groupId: 'g3', remoteSessionId: 'r3', cwd: '/tmp', backend: 'default', active: true, direct: true, lastActive: 100,
        inFlight: { chatId: 'c3', message: 'run', startedAt: 10, lastActivityAt: Date.now() },
      },
      // g4: unread only -> ONLY Green!
      {
        chatId: 'c4', botId: 'b4', groupId: 'g4', remoteSessionId: 'r4', cwd: '/tmp', backend: 'default', active: true, direct: true, lastActive: 100,
      },
    ]
    const groups: PanelGroupRecord[] = [
      { id: 'g1', name: '红优先群', hostChatId: 'c1', members: [{ chatId: 'c1' }], decisionCount: 2, latestReplySeq: 5, createdAt: 1, updatedAt: 4 },
      { id: 'g2', name: '琥珀优先群', hostChatId: 'c2', members: [{ chatId: 'c2' }], decisionCount: 3, latestReplySeq: 5, createdAt: 1, updatedAt: 3 },
      { id: 'g3', name: '蓝优先群', hostChatId: 'c3', members: [{ chatId: 'c3' }], latestReplySeq: 5, createdAt: 1, updatedAt: 2 },
      { id: 'g4', name: '绿未读群', hostChatId: 'c4', members: [{ chatId: 'c4' }], latestReplySeq: 5, createdAt: 1, updatedAt: 1 },
    ]

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    const wbSnap = { status: 'ready' as const, bots, groups }
    const wbSource: WorkbenchStateSourceFace = {
      getSnapshot: () => wbSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const roomSources = new Map<string, GroupRoomSourceFace>(groups.map(g => {
      const snap: GroupRoomSnapshot = { status: 'ready', group: g, entries: [], handoffs: [] }
      return [g.id, {
        getSnapshot: () => snap,
        subscribe: () => () => {},
        refresh: async () => {},
        domain: makeDomainSource([]),
      }]
    }))
    const detailSources = new Map<string, DetailSource>(chats.map(c => [c.chatId, makeDetailSource(c)]))
    const chatsSnap = { status: 'ready' as const, chats }
    const featSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' } }

    const { container } = render(
      <MainMonitor
        features={{ getSnapshot: () => featSnap, subscribe: () => () => {} }}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={gid => roomSources.get(gid)!}
        sourceFor={cid => detailSources.get(cid)!}
        workbench={{
          start: vi.fn(),
          send: vi.fn(),
          steer: vi.fn(),
          close: vi.fn(),
          purge: vi.fn(),
          settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
          postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
        }}
        t={t}
      />,
    )

    // g1: stuck -> Red ONLY
    expect(container.querySelector('[data-group-stuck-dot="g1"]')).not.toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g1"] [data-rail-signal="error"]')).not.toBeNull()
    expect(container.querySelector('[data-group-decision-badge="g1"]')).toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g1"] [data-rail-signal="ongoing"]')).toBeNull()
    expect(container.querySelector('[data-group-unread-dot="g1"]')).toBeNull()

    // g2: decision + running -> Amber ONLY
    expect(container.querySelector('[data-group-decision-badge="g2"]')?.getAttribute('data-group-decision-count')).toBe('3')
    expect(container.querySelector('[data-group-signal-slot="g2"] [data-rail-signal="error"]')).toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g2"] [data-rail-signal="ongoing"]')).toBeNull()
    expect(container.querySelector('[data-group-unread-dot="g2"]')).toBeNull()

    // g3: running + unread -> Blue ONLY
    expect(container.querySelector('[data-group-signal-slot="g3"] [data-rail-signal="ongoing"]')).not.toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g3"] [data-rail-signal="error"]')).toBeNull()
    expect(container.querySelector('[data-group-decision-badge="g3"]')).toBeNull()
    expect(container.querySelector('[data-group-unread-dot="g3"]')).toBeNull()

    // g4: unread only -> Green ONLY
    expect(container.querySelector('[data-group-unread-dot="g4"]')).not.toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g4"] [data-rail-signal="error"]')).toBeNull()
    expect(container.querySelector('[data-group-decision-badge="g4"]')).toBeNull()
    expect(container.querySelector('[data-group-signal-slot="g4"] [data-rail-signal="ongoing"]')).toBeNull()
  })
})
