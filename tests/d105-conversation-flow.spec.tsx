// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import React, { type ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) => React.createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, icon, ...rest }: Record<string, unknown>) =>
      React.createElement('button', { type: 'button', onClick, ...rest }, icon as ReactNode, children as ReactNode),
    DisclosureRow: ({ title, open, onToggle, children, ...rest }: Record<string, unknown>) =>
      React.createElement(
        'div',
        { 'data-disclosure-row': '', 'data-open': open ? '' : undefined, ...rest },
        React.createElement('button', { type: 'button', 'data-disclosure-toggle': '', onClick: onToggle }, title as ReactNode),
        open ? React.createElement('div', { 'data-disclosure-content': '' }, children as ReactNode) : null,
      ),
    FileTypeIcon: ({ path }: { path: string }) => React.createElement('span', { 'data-file-icon': path }),
    IconChevronDownOutlineRegular: mkIcon('chevron-down'),
    IconChevronRightOutlineRegular: mkIcon('chevron-right'),
    IconChevronUpOutlineRegular: mkIcon('chevron-up'),
    IconEllipsisOutlineRegular: mkIcon('ellipsis'),
    IconRefreshOutlineRegular: mkIcon('refresh'),
    IconSearchOutlineRegular: mkIcon('search'),
    IconSettingsOutlineRegular: mkIcon('settings'),
    IconSparkleRegular: mkIcon('sparkle'),
    IconStopFillRegular: mkIcon('stop'),
    IconThinkOutlineRegular: mkIcon('think'),
    IconEditOutlineRegular: mkIcon('edit'),
    IconBrowseOutlineRegular: mkIcon('browse'),
    IconApiOutlineRegular: mkIcon('api'),
    IconArchiveOutlineRegular: mkIcon('archive'),
    IconGlobeOutlineRegular: mkIcon('globe'),
    IconSlidersTwoOutlineRegular: mkIcon('sliders'),
    IconWarningOutlineRegular: mkIcon('warning'),
    Input: (props: Record<string, unknown>) => React.createElement('input', props),
    MarkdownText: ({ text, children }: { text?: string; children?: ReactNode }) =>
      React.createElement('div', { 'data-markdown': '' }, text ?? children),
    Menu: ({ anchor, open, items, onSelect }: {
      anchor: ReactNode
      open: boolean
      items: readonly { id: string; label?: ReactNode; type?: string }[]
      onSelect?: (id: string) => void
    }) =>
      React.createElement(
        'div',
        { 'data-menu-wrap': '' },
        anchor,
        open
          ? React.createElement(
              'div',
              { role: 'menu' },
              items
                .filter(i => i.type !== 'label' && i.type !== 'separator')
                .map(i =>
                  React.createElement(
                    'button',
                    { key: i.id, type: 'button', role: 'menuitem', 'data-menu-item-id': i.id, onClick: () => { onSelect?.(i.id) } },
                    i.label,
                  ),
                ),
            )
          : null,
      ),
    MenuSurface: ({ children, ...rest }: Record<string, unknown>) => React.createElement('div', rest, children as ReactNode),
    Modal: ({ open, title, children, footer }: { open: boolean; title?: string; children?: ReactNode; footer?: ReactNode }) =>
      open
        ? React.createElement('div', { role: 'dialog', 'data-modal': '' }, React.createElement('h3', null, title), children, footer)
        : null,
    Pill: ({ children, onClick, ...rest }: Record<string, unknown>) =>
      React.createElement('button', { type: 'button', 'data-pill': '', onClick, ...rest }, children as ReactNode),
    StateDot: ({ state }: { state: string }) => React.createElement('span', { 'data-state-dot': state }),
    Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) =>
      React.createElement('span', { 'data-tag': tone ?? 'neutral' }, children),
    TextShimmer: ({ children }: { children?: ReactNode }) => React.createElement('span', { 'data-shimmer': '' }, children),
    CodeBlock: ({ code }: { code: string }) => React.createElement('pre', null, code),
    CommandText: ({ command }: { command: string }) => React.createElement('code', null, command),
    DiffBlock: () => React.createElement('div', { 'data-diff': '' }),
    ImageLightbox: () => null,
    JsonTree: ({ value }: { value: unknown }) => React.createElement('pre', null, JSON.stringify(value)),
    PathLabel: ({ path }: { path: string }) => React.createElement('span', null, path),
    Switch: () => null,
    TerminalBlock: ({ output }: { output?: string }) => React.createElement('pre', null, output),
    UserMessageBubble: ({ children }: { children?: ReactNode }) => React.createElement('div', null, children),
    DEFAULT_DIFF_MAX_LINES: 400,
    DEFAULT_TERMINAL_MAX_LINES: 200,
    extractMarkdownPlainText: (s: string) => s,
    languageForPath: () => 'text',
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  }
})

import { extractChangedFilesFromBlocks } from '../src/turn-deliverables.ts'
import { resolveImplicitGroupReplyTarget } from '../src/group-reply-target.ts'
import { stripLeadingRoutingMentions } from '../src/client/room-reply-card.ts'
import { extractLiveTailLines, extractProcessBlocks, GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  FullEntry,
  GroupDomainSnapshot,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupTask,
} from '../src/client/face.ts'
import type { TurnBlock } from '../src/turn-events.ts'
import type { FollowTurn } from '../src/client/live-source.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

afterEach(() => {
  cleanup()
})

describe('D105 Conversation Flow Stance, Element Subtraction, Deliverables, Running Tail, TurnRail & Kanban', () => {
  it('extractChangedFilesFromBlocks collects ONLY file-mutating tool calls (kiro/agy/codex), merges diff stats, sorts by mtime, and ignores bash/read/failed', () => {
    const blocks: readonly TurnBlock[] = [
      // Read and execute must NEVER be counted as deliverables
      { kind: 'tool', toolCallId: 'r1', toolKind: 'read', title: 'Read README.md', status: 'completed', locations: [{ path: '/repo/README.md' }], startedAt: 100, endedAt: 110 },
      { kind: 'tool', toolCallId: 'e1', toolKind: 'execute', title: 'Run shell', status: 'completed', rawInput: { command: 'echo hi > /repo/fake.txt' }, startedAt: 120, endedAt: 130 },
      // Failed edit must NOT be counted
      { kind: 'tool', toolCallId: 'f1', toolKind: 'edit', title: 'Write File', status: 'failed', locations: [{ path: '/repo/failed.ts' }], startedAt: 140, endedAt: 150 },
      // Kiro Replace in File (modified earlier)
      {
        kind: 'tool', toolCallId: 'k1', toolKind: 'edit', title: 'Replace in File', status: 'completed',
        rawInput: { path: '/repo/src/alpha.ts', oldStr: 'const a = 1\nconst b = 2', newStr: 'const a = 1\nconst b = 3\nconst c = 4' },
        locations: [{ path: '/repo/src/alpha.ts' }],
        startedAt: 200, endedAt: 250,
      },
      // Agy edit_file on same file (merges stats + updates mtime)
      {
        kind: 'tool', toolCallId: 'a1', toolKind: 'edit', title: 'File src/alpha.ts', status: 'completed',
        rawInput: { Path: '/repo/src/alpha.ts', Target: 'oldLine', Replacement: 'newLine1\nnewLine2' },
        locations: [{ path: '/repo/src/alpha.ts' }],
        startedAt: 300, endedAt: 350,
      },
      // Codex structured diff content on newer file
      {
        kind: 'tool', toolCallId: 'c1', toolKind: 'edit', title: 'Apply patch', status: 'completed',
        content: [{ type: 'diff', path: 'src/beta.ts', oldText: 'x\ny\n', newText: 'x\nz\nw\n' }],
        startedAt: 400, endedAt: 450,
      },
    ]

    const files = extractChangedFilesFromBlocks(blocks, '/repo')
    // Sorted newest modified first: beta.ts (450) -> alpha.ts (350)
    expect(files.map(f => f.path)).toEqual(['/repo/src/beta.ts', '/repo/src/alpha.ts'])
    expect(files[0]).toEqual({ path: '/repo/src/beta.ts', addedLines: 2, removedLines: 1 })
    // alpha.ts merged: (2 added, 1 removed) + (2 added, 1 removed) = (+4, -2)
    expect(files[1]).toEqual({ path: '/repo/src/alpha.ts', addedLines: 4, removedLines: 2 })
  })

  it('Group Room: strips SteerRow, zero left bar, 4 collapse paths, tool-only deliverables, multi-line running tail, header locate/open & FlowTurnRail', async () => {
    const chatA: PanelChat = {
      chatId: 'chat-a', cwd: '/repo/alpha', backend: 'default', backendDisplay: 'kiro-cli',
      active: true, lastActive: 5000, direct: true, botId: 'bot-a', groupId: 'grp-1',
      latestUsage: { kind: 'percent', usedPercent: 42, threshold: 80 },
    }
    const chatB: PanelChat = {
      chatId: 'chat-b', cwd: '/repo/beta', backend: 'agy', backendDisplay: 'agy',
      active: true, lastActive: 5500, direct: true, botId: 'bot-b', groupId: 'grp-1',
      latestUsage: { kind: 'tokens', used: 260_000, size: 1_000_000 },
      inFlight: { chatId: 'chat-b', message: 'build canary', startedAt: 4000, groupId: 'grp-1' },
    }
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'Architect', purpose: '', backend: 'default', createdAt: 1, updatedAt: 1 },
      { id: 'bot-b', name: 'Builder', purpose: '', backend: 'agy', createdAt: 1, updatedAt: 1 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1', name: 'Release', hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: 'Architect' },
        { chatId: 'chat-b', displayName: 'Builder' },
      ],
      createdAt: 1, updatedAt: 2, revision: 1,
    }
    const roomSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 9000,
      entries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@Architect inspect docs', mentions: ['chat-a'], mentionNames: ['Architect'] },
        {
          kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a',
          authorName: 'Architect', cwd: '/repo/alpha', turnSeq: 1,
          // Mentions 5 prose links, yet ONLY 2 files were actually modified by tools!
          output: '首段结论：已完成文档核验。\n\n引用 [a.md](./a.md) [b.md](./b.md) [c.md](./c.md) [d.md](./d.md) [e.md](./e.md)\n' + '详细说明。'.repeat(40),
          stopReason: 'completed', durationMs: 3000,
          changedFiles: [
            { path: '/repo/alpha/src/out1.ts', addedLines: 15, removedLines: 2 },
            { path: '/repo/alpha/src/out2.ts', addedLines: 6, removedLines: 0 },
          ],
        },
        {
          kind: 'reply', seq: 3, at: 2500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a',
          authorName: 'Architect', cwd: '/repo/alpha', turnSeq: 2,
          // Prose mentions a link, but ZERO changedFiles -> deliverables bar MUST NOT render file button!
          output: '纯只读巡检，参考 [old.md](./old.md)。',
          stopReason: 'completed', durationMs: 1000,
        },
      ],
    }

    const detailWithSteer: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA, entries: [], total: 0 }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({
        kind: 'turn', seq: 1, message: 'inspect', output: roomSnap.entries[1]!.kind === 'reply' ? roomSnap.entries[1]!.output : '',
        blocks: [
          { kind: 'tool', toolCallId: 't1', title: 'Read src/a.ts', status: 'completed' },
          { kind: 'steer', message: '@Architect also check b.ts', at: 1500 },
          { kind: 'tool', toolCallId: 't2', title: 'Read src/b.ts', status: 'completed' },
          { kind: 'text', text: 'final answer' },
        ],
      }),
    }

    // Pure extractProcessBlocks strips steer + trailing text
    const stripped = extractProcessBlocks([
      { kind: 'tool', toolCallId: 't1', title: 'Read a', status: 'completed' },
      { kind: 'steer', message: 'mid-turn steer', at: 1 },
      { kind: 'tool', toolCallId: 't2', title: 'Read b', status: 'completed' },
      { kind: 'text', text: 'final' },
    ], true)
    expect(stripped.some(b => b.kind === 'steer')).toBe(false)
    expect(stripped).toHaveLength(2)

    // Pure extractLiveTailLines yields multi-line steps with zero noise prefixes
    const liveBlocks: readonly TurnBlock[] = [
      { kind: 'tool', toolCallId: 'l1', title: 'Read package.json', status: 'completed' },
      { kind: 'tool', toolCallId: 'l2', title: 'Run pnpm build', status: 'completed' },
      { kind: 'steer', message: 'should be stripped', at: 1 },
      { kind: 'thought', text: 'Checking bundle size deltas' },
      { kind: 'tool', toolCallId: 'l3', title: 'Run vitest suite', status: 'completed' },
      { kind: 'text', text: 'All 1230 tests passed cleanly.' },
    ]
    const tail = extractLiveTailLines(liveBlocks, t)
    expect(tail.length).toBeGreaterThanOrEqual(5)
    expect(tail.some(l => l.text.includes('正在回复') || l.text.includes('思考中'))).toBe(false)
    expect(tail.some(l => l.text.includes('should be stripped'))).toBe(false)

    const followTurn: FollowTurn = (_id, _startedAt, onFrame) => {
      onFrame({ kind: 'snapshot', text: '', blocks: liveBlocks })
      return () => {}
    }

    const onOpenChat = vi.fn()
    const { container } = render(
      <GroupRoomView
        group={group}
        source={{ getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }}
        chats={[chatA, chatB]}
        bots={bots}
        tabVisible
        sourceFor={() => detailWithSteer}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // 1. Deliverables: reply #2 shows 「本轮改动 2 个文件」 (NOT 5 prose links); reply #3 has ZERO deliverable buttons!
    const card2 = container.querySelector('[data-room-reply="2"]') as HTMLElement
    const card3 = container.querySelector('[data-room-reply="3"]') as HTMLElement
    const delivMenu = card2.querySelector('[data-room-deliverable-menu="chat-a"]')!
    expect(delivMenu.textContent).toContain('本轮改动 2 个文件')
    expect(delivMenu.getAttribute('title')).toContain('+15 -2')
    expect(card3.querySelector('[data-room-deliverable-file]')).toBeNull()
    expect(card3.querySelector('[data-room-deliverable-menu]')).toBeNull()

    // 2. Zero left vertical border on reply card (collapsed AND expanded)
    expect(card2.style.borderLeftWidth).toBe('')
    await act(async () => {
      fireEvent.click(card2.querySelector('[data-room-process-toggle]')!)
    })
    await waitFor(() => {
      expect(card2.hasAttribute('data-room-reply-expanded')).toBe(true)
      expect(card2.querySelectorAll('[data-block="tool"]').length).toBe(2)
    })
    expect(card2.style.borderLeftWidth).toBe('')
    // ZERO SteerRow redrawn inside Group Room process + merged into 1 ProcessGroupRow!
    expect(card2.querySelector('[data-block="steer"]')).toBeNull()
    expect(card2.querySelectorAll('[data-process-group]').length).toBe(1)
    // ZERO duplicate `收起` buttons in header/footer
    expect(card2.querySelector('[data-room-sticky-collapse]')).toBeNull()
    expect(card2.querySelector('[data-room-collapse-btn]')).toBeNull()

    // Collapse Path ①: clicking same card's expanded header collapses it!
    fireEvent.click(card2.querySelector('[data-room-sticky-header]')!)
    expect(card2.hasAttribute('data-room-reply-expanded')).toBe(false)

    // Re-expand and verify Collapse Path ③: clicking blank space inside [data-room-scroll] collapses it!
    fireEvent.click(card2.querySelector('[data-room-process-toggle]')!)
    expect(card2.hasAttribute('data-room-reply-expanded')).toBe(true)
    fireEvent.mouseDown(container.querySelector('[data-room-scroll]')!)
    expect(card2.hasAttribute('data-room-reply-expanded')).toBe(false)

    // 3. Running card shows adaptive (maxHeight 200px, D124 Plan C) multi-line tail window (>= 5 lines, NOT 1 line!)
    const tailBox = container.querySelector('[data-room-live-tail="chat-b"]') as HTMLElement
    expect(tailBox).not.toBeNull()
    expect(tailBox.style.maxHeight).toBe('200px')
    expect(tailBox.querySelectorAll('[data-room-live-tail-line]').length).toBeGreaterThanOrEqual(5)
    expect(tailBox.querySelector('[data-room-live-tail-latest]')?.textContent).toContain('All 1230 tests passed')

    // 4. Header member strip: exception-only cwd (same as group default hidden), soft 默认接话 on host, ZERO idle dot;
    //    unified click behavior (D112): clicking BOTH running Builder AND idle Architect calls onOpenChat (never inserts @ into composer)!
    const pillA = container.querySelector('[data-room-member-pill="chat-a"]')!
    const pillB = container.querySelector('[data-room-member-pill="chat-b"]')!
    expect(pillA.querySelector('[data-room-member-cwd-diff]')).toBeNull()
    // 2.1.2 B: Top member strip omits redundant `默认接话` badge
    expect(pillA.querySelector('[data-room-member-host="chat-a"]')).toBeNull()
    expect(pillA.querySelector('[data-bot-avatar-badge]')).toBeNull()
    // D144 (2.1.6): Top-bar individual member chips drop static blue running dots; aggregate `成员 N ▾` shows running state.
    expect(pillB.querySelector('[data-bot-avatar-badge="running"]')).toBeNull()
    expect(container.querySelector('[data-room-members-running="1"]')).not.toBeNull()
    expect(pillB.getAttribute('data-room-member-action')).toBe('open')

    const composerInput = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.click(pillB)
    expect(onOpenChat).toHaveBeenCalledWith('chat-b')
    expect(composerInput.value).toBe('')

    fireEvent.click(pillA)
    expect(onOpenChat).toHaveBeenCalledWith('chat-a')
    expect(composerInput.value).toBe('')

    // 5. FlowTurnRail: segment count strictly equals flow items (1 post + 2 replies + 1 running = 4) + running tone colored + click flashes item!
    const segments = container.querySelectorAll('[data-turn-rail-segment]')
    expect(segments).toHaveLength(4)
    expect(segments[3]?.getAttribute('data-turn-rail-tone')).toBe('running')
    fireEvent.click(segments[1]!)
    expect(container.querySelector('[data-room-reply="2"][data-room-flash-highlight]')).not.toBeNull()

    // 6. Compact Context Usage ring renders in [data-composer-dock], NOT in any reply card!
    expect(container.querySelector('[data-composer-dock] [data-usage-compact]')).not.toBeNull()
    expect(card2.querySelector('[data-turn-usage]')).toBeNull()
  })

  it('Kanban Right Rail: fluid width, progress bar 2/5, 4 visible groups (doing/blocked/todo/done), always-visible ⋯, 200ms done transition, zero T-N text', () => {
    const mkTask = (id: string, title: string, status: PanelGroupTask['status'], updatedAt: number): PanelGroupTask => ({
      id, title, status,
      assigneeChatId: 'c1', assigneeName: 'Arch',
      ...(status === 'blocked' ? { blockedReason: 'Waiting on API key' } : {}),
      ...(status === 'done' ? { outcome: 'Verified cleanly' } : {}),
      createdBy: { kind: 'bot', chatId: 'c1', name: 'Arch' },
      updatedBy: { kind: 'bot', chatId: 'c1', name: 'Arch' },
      version: 1, createdAt: 100, updatedAt,
    })

    let snap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [
        mkTask('T-1', 'Draft architecture', 'todo', 100),
        mkTask('T-2', 'Ship build script', 'doing', 300),
        mkTask('T-3', 'Unblock signing cert', 'blocked', 200),
        mkTask('T-4', 'Audit dependencies', 'done', 400),
        mkTask('T-5', 'Verify changelog', 'done', 350),
      ],
      deletedTasks: [],
      boards: [],
    }
    const listeners = new Set<() => void>()
    const domain = {
      groupId: 'grp-k',
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
    }

    const { container } = render(<SharedDomainPanel domain={domain} wide onPurgeTask={async () => {}} t={t} />)
    const panel = container.querySelector('[data-shared-domain-panel]') as HTMLElement
    // Fluid width formula on wide mode (NOT fixed 288px!)
    expect(panel.style.width).toBe('clamp(288px, 22vw, 400px)')

    // Progress bar shows 2/5 (40%)
    expect(container.querySelector('[data-domain-tasks-progress-count]')?.textContent).toBe('2/5')
    expect((container.querySelector('[data-domain-tasks-progress-fill]') as HTMLElement).style.width).toBe('40%')

    // All 4 groups visible in attention order: doing -> blocked -> todo -> done!
    const groups = [...container.querySelectorAll('[data-domain-task-group]')].map(el => el.getAttribute('data-domain-task-group'))
    expect(groups).toEqual(['doing', 'blocked', 'todo', 'done'])
    // Done cards are NOT hidden behind a fold; both done cards render as compact 1-line cards!
    expect(container.querySelectorAll('[data-domain-task-compact]')).toHaveLength(2)
    // Always-visible `⋯` buttons on EVERY card (never hover-hidden)
    expect(container.querySelectorAll('[data-kanban-more-visible]')).toHaveLength(5)
    // Zero internal `T-N` IDs rendered as text
    expect(container.textContent).not.toMatch(/\bT-\d+\b/)

    // Transition T-2 from doing -> done: progress jumps to 3/5 and T-2 plays 200ms settle transition!
    snap = {
      ...snap,
      tasksRevision: 2,
      tasks: snap.tasks.map(item => item.id === 'T-2' ? { ...item, status: 'done', outcome: 'Shipped', updatedAt: 500 } : item),
    }
    act(() => { for (const fn of listeners) fn() })
    expect(container.querySelector('[data-domain-tasks-progress-count]')?.textContent).toBe('3/5')
    expect(container.querySelector('[data-domain-task="T-2"][data-domain-task-settled]')).not.toBeNull()
  })

  it('Bot Full Session vs Dispatched Session stance + unified 736px reading column + composer dock usage', async () => {
    const fullTurn: FullEntry = {
      kind: 'turn', seq: 1, message: 'Analyze router', output: '已完成路由分析并给出最终建议。',
      blocks: [
        { kind: 'thought', text: 'Inspecting router entry points and middleware stack.' },
        { kind: 'tool', toolCallId: 't1', title: 'Read src/router.ts', status: 'completed' },
        { kind: 'text', text: '已完成路由分析并给出最终建议。' },
      ],
      usage: { kind: 'tokens', used: 250_000, size: 1_000_000 },
    }
    const makeDetail = (botId?: string): DetailSource => {
      const snap: DetailSnapshot = {
        status: 'ready',
        fetchedAt: 5000,
        total: 1,
        chat: {
          chatId: 'c-bot', cwd: '/repo', backend: 'default', backendDisplay: 'kiro-cli',
          active: true, lastActive: 5000, direct: true, ...(botId === undefined ? {} : { botId }),
        },
        entries: [
          {
            kind: 'turn', seq: 1, startedAt: 1000, at: 4000,
            message: 'Analyze router', output: '已完成路由分析并给出最终建议。',
            messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false,
            blockCount: 3, hasMeta: true,
          },
        ],
      }
      return {
        getSnapshot: () => snap,
        subscribe: () => () => {},
        refresh: async () => {},
        loadMore: async () => {},
        loadEntry: async () => fullTurn,
      }
    }

    // 1. Bot Full Session (`botId` present): process expanded UNGROUPED by default, thought open, reply folded!
    const botView = render(
      <ChatDetailBody
        chatId="c-bot"
        source={makeDetail('bot-1')}
        tabVisible
        allowStandaloneDirect
        titleOverride="Architect"
        sendMessage={async () => ({ direct: true })}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(botView.container.querySelector('[data-turn-process-body]')).not.toBeNull()
      expect(botView.container.querySelector('[data-block="tool"]')).not.toBeNull()
    })
    // ZERO ProcessGroupRow wrapper in Bot Full Session!
    expect(botView.container.querySelector('[data-process-group]')).toBeNull()
    // D154 (revises D105): Settled thoughts start folded to 1 line (no current live step); clicking opens full body.
    expect(botView.container.querySelector('[data-block="thought"]')).not.toBeNull()
    expect(botView.container.querySelector('[data-block="thought"][data-open]')).toBeNull()
    // D123 Decision #2 (revises D105/D107): Final reply is ALWAYS visible directly (no reply-fold control)!
    expect(botView.container.querySelector('[data-bot-detail-reply-fold="1"]')).toBeNull()
    expect(botView.container.querySelector('[data-turn-reply-body]')?.textContent).toContain('已完成路由分析')
    // Unified 736px reading column on settled turn row!
    const turnRow = botView.container.querySelector('[data-turn-row="1"]') as HTMLElement
    expect(turnRow.style.maxWidth).toContain('736px')
    // UsageBar lives in [data-composer-dock], NOT inside [data-turn-reply]!
    expect(botView.container.querySelector('[data-composer-dock] [data-usage-compact]')).not.toBeNull()
    expect(botView.container.querySelector('[data-turn-reply="1"] [data-turn-usage]')).toBeNull()

    botView.unmount()

    // 2. Right-sidebar dispatched session (no `botId`): ops stance preserved (answer visible, process collapsed)!
    const opsView = render(
      <ChatDetailBody
        chatId="c-bot"
        source={makeDetail(undefined)}
        tabVisible
        currentSessionId="sess-1"
        t={t}
      />,
    )
    await waitFor(() => {
      expect(opsView.container.querySelector('[data-composer-dock] [data-usage-compact]')).not.toBeNull()
    })
    expect(opsView.container.querySelector('[data-turn-process-body]')).toBeNull()
    expect(opsView.container.querySelector('[data-bot-detail-reply-fold]')).toBeNull()
    expect(opsView.container.querySelector('[data-turn-reply-body]')?.textContent).toContain('已完成路由分析')
  })

  it('D105 ReplyPicker 4-tier priority, group-switch isolation & zero redundant steer-sent notice above composer', async () => {
    const members = new Set(['chat-host', 'chat-verif', 'chat-other'])

    // Rule 1: Tail is explicit `@Verifier` user post -> resolves to Verifier (NOT host!)
    expect(resolveImplicitGroupReplyTarget(
      [{ kind: 'post', seq: 1, mentions: ['chat-verif'] }],
      members,
      'chat-host',
    )).toEqual({ chatId: 'chat-verif', reason: 'last-replier' })

    // Rule 1 multi-mention: picks LAST mentioned member
    expect(resolveImplicitGroupReplyTarget(
      [{ kind: 'post', seq: 1, mentions: ['chat-host', 'chat-verif'] }],
      members,
      'chat-host',
    )).toEqual({ chatId: 'chat-verif', reason: 'last-replier' })

    // Rule 2: In-flight member with latest startedAt wins even after an unmentioned post
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-host'], routedToHost: true },
      ],
      members,
      'chat-host',
      [
        { chatId: 'chat-host', startedAt: 100 },
        { chatId: 'chat-verif', startedAt: 200 },
      ],
    )).toEqual({ chatId: 'chat-verif', reason: 'last-replier' })

    // Rule 3: Unmentioned post after Verifier's completed reply does NOT stop the scan -> still Verifier!
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-verif'] },
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-verif', stopReason: 'completed' },
        { kind: 'post', seq: 3, mentions: ['chat-verif'], routedToLastReplier: true },
      ],
      members,
      'chat-host',
    )).toEqual({ chatId: 'chat-verif', reason: 'last-replier' })

    // Rule 1->4 error skip: if explicit `@Verifier` errored, falls back to host
    expect(resolveImplicitGroupReplyTarget(
      [
        { kind: 'post', seq: 1, mentions: ['chat-verif'] },
        { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-verif', stopReason: 'error' },
      ],
      members,
      'chat-host',
    )).toEqual({ chatId: 'chat-host', reason: 'host' })

    // UI guard: switching groups never leaks Group A's target into Group B, and steering NEVER renders `roomSteerSent`!
    const chatA1: PanelChat = { chatId: 'a-host', cwd: '/a', backend: 'default', active: true, lastActive: 1000, direct: true, botId: 'ba1', groupId: 'grp-a' }
    const chatA2: PanelChat = {
      chatId: 'a-verif', cwd: '/a', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'ba2', groupId: 'grp-a',
      inFlight: { chatId: 'a-verif', message: 'check', startedAt: 1500, groupId: 'grp-a' },
    }
    const chatB1: PanelChat = { chatId: 'b-host', cwd: '/b', backend: 'default', active: true, lastActive: 1000, direct: true, botId: 'bb1', groupId: 'grp-b' }
    const bots: PanelBotProfile[] = [
      { id: 'ba1', name: 'HostA', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'ba2', name: 'VerifierA', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'bb1', name: 'HostB', purpose: '', createdAt: 1, updatedAt: 1 },
    ]
    const groupA: PanelGroupRecord = {
      id: 'grp-a', name: 'GroupA', hostChatId: 'a-host',
      members: [{ chatId: 'a-host', displayName: 'HostA' }, { chatId: 'a-verif', displayName: 'VerifierA' }],
      createdAt: 1, updatedAt: 1, revision: 1,
    }
    const groupB: PanelGroupRecord = {
      id: 'grp-b', name: 'GroupB', hostChatId: 'b-host',
      members: [{ chatId: 'b-host', displayName: 'HostB' }],
      createdAt: 1, updatedAt: 1, revision: 1,
    }
    const snapA: GroupRoomSnapshot = {
      status: 'ready', group: groupA, fetchedAt: 2000,
      entries: [{ kind: 'post', seq: 1, at: 1500, author: 'user', text: '@VerifierA start', mentions: ['a-verif'], mentionNames: ['VerifierA'] }],
    }
    const sourceA: GroupRoomSourceFace = { getSnapshot: () => snapA, subscribe: () => () => {}, refresh: async () => {} }
    const emptyDetail: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA1, entries: [], total: 0 }),
      subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {},
      loadEntry: async () => ({ kind: 'turn', seq: 1, message: '', output: '' }),
    }
    const { container, rerender } = render(
      <GroupRoomView
        group={groupA}
        source={sourceA}
        chats={[chatA1, chatA2, chatB1]}
        bots={bots}
        tabVisible
        sourceFor={() => emptyDetail}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: ['a-verif'], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    // In Group A: tail is `@VerifierA` + VerifierA is running -> ReplyPicker shows 「插话：VerifierA」!
    expect(container.querySelector('[data-room-reply-picker-label]')?.textContent).toContain('插话：VerifierA')

    // Sending a steer MUST NOT render 「已向运行中的 VerifierA 补充消息」 above composer!
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '顺便核对日志' } })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-room-send]')!)
    })
    expect(container.querySelector('[data-room-status-notice]')).toBeNull()
    expect(container.textContent).not.toContain('已向运行中的')

    // Switch to Group B while source still briefly holds snapA -> MUST NOT leak VerifierA; immediately resolves HostB!
    rerender(
      <GroupRoomView
        group={groupB}
        source={sourceA}
        chats={[chatA1, chatA2, chatB1]}
        bots={bots}
        tabVisible
        sourceFor={() => emptyDetail}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelector('[data-room-reply-picker-label]')?.textContent).toContain('HostB')
    expect(container.querySelector('[data-room-reply-picker-label]')?.textContent).not.toContain('VerifierA')
  })

  it('D105 strips ONLY leading routing @mentions in user bubbles while preserving mid-text @, @types/react, inline code, and tag-only mention posts', () => {
    // Mutation ①: leading routing @ MUST be stripped
    expect(stripLeadingRoutingMentions('@验证官 我帮你登录了生产环境。', ['验证官'])).toBe('我帮你登录了生产环境。')
    expect(stripLeadingRoutingMentions('  @Arch @Builder 一起看一下', ['Arch', 'Builder'])).toBe('一起看一下')
    // Mutation ②: mid-text @ MUST be preserved
    expect(stripLeadingRoutingMentions('让 @构建师 看一下构建脚本', ['构建师'])).toBe('让 @构建师 看一下构建脚本')
    expect(stripLeadingRoutingMentions('@验证官 让 @构建师 看一下', ['验证官', '构建师'])).toBe('让 @构建师 看一下')
    // Mutation ③: non-member @types/react, email, and inline code MUST be preserved
    expect(stripLeadingRoutingMentions('@types/react 升级到 18.3', ['验证官'])).toBe('@types/react 升级到 18.3')
    expect(stripLeadingRoutingMentions('`@验证官` 请核对', ['验证官'])).toBe('`@验证官` 请核对')
    // Mention-only post returns empty string
    expect(stripLeadingRoutingMentions('@验证官', ['验证官'])).toBe('')

    // UI render check: 3 posts side by side (leading @, mid-text @, mention-only @)
    const chatA: PanelChat = { chatId: 'c-v', cwd: '/repo', backend: 'default', active: true, lastActive: 1000, direct: true, botId: 'b-v', groupId: 'grp-m' }
    const botA: PanelBotProfile = { id: 'b-v', name: '验证官', purpose: '', createdAt: 1, updatedAt: 1 }
    const grp: PanelGroupRecord = { id: 'grp-m', name: 'MentionTest', hostChatId: 'c-v', members: [{ chatId: 'c-v', displayName: '验证官' }], createdAt: 1, updatedAt: 1, revision: 1 }
    const snap: GroupRoomSnapshot = {
      status: 'ready', group: grp, fetchedAt: 5000,
      entries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@验证官 我帮你登录了生产环境。', mentions: ['c-v'], mentionNames: ['验证官'] },
        { kind: 'post', seq: 2, at: 2000, author: 'user', text: '让 @验证官 看一下 @types/react 升级', mentions: ['c-v'], mentionNames: ['验证官'] },
        { kind: 'post', seq: 3, at: 3000, author: 'user', text: '@验证官', mentions: ['c-v'], mentionNames: ['验证官'] },
      ],
    }
    const emptyDetail: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA, entries: [], total: 0 }),
      subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {},
      loadEntry: async () => ({ kind: 'turn', seq: 1, message: '', output: '' }),
    }
    const { container } = render(
      <GroupRoomView
        group={grp}
        source={{ getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => emptyDetail}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const p1 = container.querySelector('[data-room-post="1"]')!
    expect(p1.querySelector('[data-conversation-user-text]')?.textContent).toBe('我帮你登录了生产环境。')
    expect(p1.querySelector('[data-room-target-badge]')?.textContent).toContain('验证官')

    const p2 = container.querySelector('[data-room-post="2"]')!
    expect(p2.querySelector('[data-conversation-user-text]')?.textContent).toBe('让 @验证官 看一下 @types/react 升级')

    const p3 = container.querySelector('[data-room-post="3"]')!
    expect(p3.hasAttribute('data-room-post-mention-only')).toBe(true)
    expect(p3.querySelector('[data-conversation-user-bubble]')).toBeNull()
    expect(p3.querySelector('[data-room-target-badge]')?.textContent).toContain('验证官')
  })
})
