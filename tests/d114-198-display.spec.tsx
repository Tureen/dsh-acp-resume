// @vitest-environment jsdom
/**
 * D114 / 1.9.8 Display Fixes Behavioral & Mutation-Guard Suite:
 * 1. Mutation guard ①: `liveTailBox` & `liveExpandedBox` MUST be borderless & shell-free
 *    (`border: none`, `borderRadius: 0`, `background: transparent`) while preserving the 112px height floor.
 * 2. Mutation guard ②: Right-rail `BoardMarkdownBlock` MUST NOT use `overflowY: 'auto'` or `maxHeight`;
 *    long `current` (>6 lines / >240 chars) folds behind a 6-line clamp + expand/collapse toggle with `Escape` collapse;
 *    outer rail uses `overflowX: 'clip'` + `overscrollBehaviorY: 'none'`; expanded task/memory boxes chain vertically.
 * 3. Mutation guard ③: `MarkdownCompactStyle` enforces `pre-wrap`, 56px narrow table cells, resting `overflow-x: hidden`
 *    + hover-reveal `overflow-x: auto` with `overscroll-behavior-x: contain; overscroll-behavior-y: auto` on ALL right-rail
 *    `.tableScroll` wrappers, and `l2` elevated scrollbar tokens on `.acp-rail-elevated-scroll`.
 * 4. `FlowTurnRail` aligns with DSH 0.3.0 `TurnNavigator`: 2px-tall horizontal hairline ticks (NOT thick vertical blocks).
 */

import { createElement, forwardRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  const Button = forwardRef<HTMLButtonElement, { children?: ReactNode; onClick?: () => void; icon?: ReactNode; variant?: string; [k: string]: unknown }>(
    ({ children, onClick, icon, variant, ...rest }, ref) =>
      createElement('button', { ref, type: 'button', onClick, 'data-button-variant': variant ?? 'default', ...rest }, icon, children),
  )
  return {
    Button,
    DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) =>
      createElement('div', null, createElement('button', { type: 'button', onClick: onToggle }, title), open ? children : null),
    Tag: ({ children, tone, ...rest }: { children?: ReactNode; tone?: string; [k: string]: unknown }) =>
      createElement('span', { 'data-tag': tone, ...rest }, children),
    Pill: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state }),
    TextShimmer: ({ children }: { children?: ReactNode }) => createElement('span', { 'data-shimmer': '' }, children),
    Menu: ({ anchor, open, items, onSelect }: { anchor: ReactNode; open?: boolean; items?: readonly { id: string; label: string }[]; onSelect?: (id: string) => void }) =>
      createElement(
        'div',
        null,
        anchor,
        open && items ? createElement(
          'div',
          { 'data-menu-popup': '' },
          items.map(it => createElement('button', { key: it.id, type: 'button', 'data-menu-item-id': it.id, onClick: () => { onSelect?.(it.id) } }, it.label)),
        ) : null,
      ),
    MenuSurface: ({ children, compact: _compact, ...rest }: { children?: ReactNode; compact?: boolean; [k: string]: unknown }) => createElement('div', rest, children),
    MenuItemButton: ({ children, onSelect, ...rest }: { children?: ReactNode; onSelect?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick: onSelect, ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    Modal: ({ open, children, title }: { open?: boolean; children?: ReactNode; title?: string }) =>
      open ? createElement('div', { role: 'dialog', 'aria-label': title }, children) : null,
    MarkdownText: ({ text }: { text?: string }) => createElement('div', { className: 'acp-detail-md', 'data-md': '' }, text),
    CodeBlock: ({ code }: { code?: string }) => createElement('pre', null, code),
    TerminalBlock: ({ command }: { command?: string }) => createElement('pre', null, command),
    MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
    ImageLightbox: () => null,
    FileTypeIcon: () => createElement('span'),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    extractMarkdownPlainText: (md: string) => md,
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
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
    IconUndoOutlineRegular: mkIcon('undo'),
    IconCopyOutlineRegular: mkIcon('copy'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCrossOutlineRegular: mkIcon('cross'),
    IconAddOutlineRegular: mkIcon('add'),
    IconLinkOutlineRegular: mkIcon('link'),
    IconAttachmentOutlineRegular: mkIcon('attachment'),
    IconTrashOutlineRegular: mkIcon('trash'),
    IconArrowUpOutlineRegular: mkIcon('arrow-up'),
    IconArrowDownOutlineRegular: mkIcon('arrow-down'),
    IconArrowRightOutlineRegular: mkIcon('arrow-right'),
    IconArrowLeftOutlineRegular: mkIcon('arrow-left'),
    IconFileOutlineRegular: mkIcon('file'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconUsersOutlineRegular: mkIcon('users'),
    IconMessageOutlineRegular: mkIcon('message'),
    IconPinOutlineRegular: mkIcon('pin'),
    IconMoreOutlineRegular: mkIcon('more'),
    IconExternalLinkOutlineRegular: mkIcon('external-link'),
    IconInfoOutlineRegular: mkIcon('info'),
    IconCircleCheckOutlineRegular: mkIcon('circle-check'),
    IconCircleErrorOutlineRegular: mkIcon('circle-error'),
    IconClockOutlineRegular: mkIcon('clock'),
    IconDocumentOutlineRegular: mkIcon('document'),
    IconTerminalOutlineRegular: mkIcon('terminal'),
  }
})

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getTotalSize: () => opts.count * 120,
    getVirtualItems: () => Array.from({ length: opts.count }, (_, index) => ({
      index,
      key: index,
      start: index * 120,
      size: 120,
      end: (index + 1) * 120,
    })),
    measure: () => {},
    measureElement: () => {},
    scrollToIndex: () => {},
    measurementsCache: [],
  }),
}))

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { SharedDomainPanel, isLongBoardCurrent } from '../src/client/SharedDomainPanel.tsx'
import { FlowTurnRail, type FlowTurnRailItem } from '../src/client/conversation-flow.tsx'
import { COMPACT_STYLE_ATTR, MarkdownCompactStyle } from '../src/client/panel-chrome.tsx'
import type { GroupDomainSnapshot, GroupDomainSourceFace, GroupRoomSnapshot, GroupRoomSourceFace } from '../src/client/workbench-source.ts'
import type { DetailSnapshot, DetailSource, PanelBotProfile, PanelChat, PanelGroupRecord, PanelTranslate } from '../src/client/face.ts'
import type { LiveTurnSnapshot, LiveTurnSource } from '../src/client/live-source.ts'

const t: PanelTranslate = (key) => key

function makeLiveSource(blocks: LiveTurnSnapshot['blocks']): LiveTurnSource {
  const snap: LiveTurnSnapshot = { active: true, chatId: 'chat-a', seq: 1, text: 'streaming', blocks }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
  }
}

function makeDomainSource(snapshot: GroupDomainSnapshot): GroupDomainSourceFace {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

afterEach(() => {
  cleanup()
})

describe('D114 / 1.9.8 Display Fixes & Mutation Guards', () => {
  it('Mutation guard ①: running card liveTailBox and liveExpandedBox have NO rounded/bordered card shell while keeping 112px height floor', () => {
    const bots: readonly PanelBotProfile[] = [
      { id: 'bot-a', name: '问题分析师', purpose: '分析', backend: 'kiro-cli', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 },
    ]
    const chats: readonly PanelChat[] = [
      {
        chatId: 'chat-a',
        cwd: '/repo',
        label: '问题分析师',
        backend: 'kiro-cli',
        botId: 'bot-a',
        direct: true,
        live: true,
        busy: true,
        turnCount: 0,
        lastActive: 1000,
        inFlight: { chatId: 'chat-a', message: 'hi', startedAt: Date.now() - 2000, groupId: 'grp-1', inReplyToSeq: 1 },
      },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '运行卡验证组',
      defaultCwd: '/repo',
      hostChatId: 'chat-a',
      revision: 1,
      members: [{ chatId: 'chat-a', displayName: '问题分析师' }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 2000,
      entries: [
        { seq: 1, kind: 'post', at: 1000, author: 'user', text: '@问题分析师 开始分析', mentions: ['chat-a'], mentionNames: ['问题分析师'] },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 2000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const live = makeLiveSource([{ kind: 'text', text: '正在分析虚拟列表布局与滚动链路…' }])

    const { container } = render(
      createElement(GroupRoomView, {
        group,
        source: roomSource,
        chats,
        bots,
        tabVisible: true,
        sourceFor: () => detailSource,
        liveFor: () => live,
        onPostMessage: async () => ({ wokenChatIds: ['chat-a'], skipped: [] }),
        onOpenChat: () => {},
        onOpenGroupSettings: () => {},
        t,
      }),
    )

    const tail = container.querySelector('[data-room-live-tail="chat-a"]') as HTMLElement | null
    expect(tail).not.toBeNull()
    expect(tail!.style.height).toBe('')
    expect(tail!.style.minHeight).toBe('')
    expect(tail!.style.maxHeight).toBe('200px')
    expect(tail!.style.borderRadius).toBe('0px')
    expect(tail!.style.background).toBe('transparent')
    expect(tail!.style.border === '' || tail!.style.border === 'none' || tail!.style.borderStyle === 'none').toBe(true)

    // Expand running card -> liveExpandedBox must ALSO have zero shell (adaptive height, no forced 200px blank gap)!
    fireEvent.click(tail!)
    const expanded = container.querySelector('[data-room-live-process]') as HTMLElement | null
    expect(expanded).not.toBeNull()
    expect(expanded!.style.minHeight).toBe('')
    expect(expanded!.style.borderRadius).toBe('0px')
    expect(expanded!.style.background).toBe('transparent')
    expect(expanded!.style.border === '' || expanded!.style.border === 'none' || expanded!.style.borderStyle === 'none').toBe(true)
  })

  it('Mutation guard ②: board markdown has NO overflowY:auto; >6-line current folds & Esc collapses; outer rail clips X and elevated boxes chain Y', () => {
    const longCurrent = Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行：验证黑板近况超过六行门槛时默认折叠且无内层竖滚条。`).join('\n')
    const shortCurrent = '第 1 行：短近况直接完整显示。'
    expect(isLongBoardCurrent(longCurrent)).toBe(true)
    expect(isLongBoardCurrent(shortCurrent)).toBe(false)

    const domain = makeDomainSource({
      status: 'ready',
      groupId: 'grp-1',
      fetchedAt: 2000,
      tasks: [
        {
          id: 'T-1',
          title: '核验任务详情滚窗',
          status: 'blocked',
          assigneeChatId: 'chat-a',
          assigneeName: '问题分析师',
          blockedOn: '评审员',
          blockedReason: '等待核验',
          notes: '详细备注内容',
          version: 1,
          createdAt: 1000,
          updatedAt: 1000,
          createdBy: { kind: 'bot', chatId: 'chat-a', name: '问题分析师' },
          updatedBy: { kind: 'bot', chatId: 'chat-a', name: '问题分析师' },
        },
      ],
      deletedTasks: [],
      boards: [
        {
          chatId: 'chat-a',
          botId: 'bot-a',
          authorName: '问题分析师',
          content: longCurrent,
          bytes: 500,
          updatedAt: 2000,
          entries: [
            { id: 'e-cur', kind: 'current', text: longCurrent, at: 2000 },
            { id: 'e-done', kind: 'done', text: '已完成一条短事项', at: 1500 },
          ],
        },
        {
          chatId: 'chat-b',
          botId: 'bot-b',
          authorName: '评审员',
          content: shortCurrent,
          bytes: 40,
          updatedAt: 2000,
          entries: [
            { id: 'e-short', kind: 'current', text: shortCurrent, at: 2000 },
          ],
        },
      ],
    })

    const { container } = render(
      createElement(SharedDomainPanel, {
        domain,
        wide: true,
        focusBot: { chatId: 'chat-a', botId: 'bot-a', name: '问题分析师', memory: '长期记忆内容\n- 规则 1' },
        t,
      }),
    )

    // Outer scroll container: overflowX: clip, overscrollBehaviorY: none
    const outerScroll = container.querySelector('[data-shared-domain-scroll]') as HTMLElement | null
    expect(outerScroll).not.toBeNull()
    expect(outerScroll!.style.overflowX).toBe('clip')
    expect(outerScroll!.style.overscrollBehaviorY).toBe('none')

    // D211: Boards and Focus Bot memory start collapsed by default; expand both to assert display invariants.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    fireEvent.click(container.querySelector('[data-shared-domain-section="memory"] button')!)

    // Every [data-board-markdown] MUST NOT be overflowY:auto or maxHeight:320px!
    // Must use overflowX: 'clip' so CSS spec keeps overflowY: 'visible' (never auto-upgraded to 'auto').
    const boardMds = Array.from(container.querySelectorAll('[data-board-markdown]')) as HTMLElement[]
    expect(boardMds.length).toBeGreaterThanOrEqual(2)
    for (const el of boardMds) {
      expect(el.style.overflowY).not.toBe('auto')
      expect(el.style.overflowY).not.toBe('scroll')
      expect(el.style.overflowY).toBe('visible')
      expect(el.style.overflowX).toBe('clip')
      expect(el.style.maxHeight).toBe('')
    }

    // Long current (>6 lines) starts clamped (`overflow: clip` prevents scrollIntoView drift) with toggle; short current has no toggle
    const clampedEl = container.querySelector('[data-board-current-clamped="chat-a"]') as HTMLElement | null
    expect(clampedEl).not.toBeNull()
    expect(clampedEl!.style.overflow).toBe('clip')
    expect(container.querySelector('[data-board-current-clamped="chat-b"]')).toBeNull()
    const toggleBtn = container.querySelector('[data-board-current-toggle="chat-a"]') as HTMLButtonElement | null
    expect(toggleBtn).not.toBeNull()
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('false')

    // Click expand -> unclamped natural flow; press Escape -> collapses back!
    fireEvent.click(toggleBtn!)
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-board-current-clamped="chat-a"]')).toBeNull()

    const currentBlock = container.querySelector('[data-board-tier-current="chat-a"]') as HTMLElement
    fireEvent.keyDown(currentBlock, { key: 'Escape' })
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-board-current-clamped="chat-a"]')).not.toBeNull()

    // Memory box carries elevated scrollbar class + overflowX:hidden + overscrollBehaviorY:auto
    const memBox = container.querySelector('[data-focus-bot-memory-text]') as HTMLElement | null
    expect(memBox).not.toBeNull()
    expect(memBox!.className).toContain('acp-rail-elevated-scroll')
    expect(memBox!.style.overflowX).toBe('hidden')
    expect(memBox!.style.overscrollBehaviorY).toBe('auto')

    // Expand task card -> taskDetailExpandedBox carries elevated class + overflowX:hidden + overscrollBehaviorY:auto
    const taskToggle = container.querySelector('[data-domain-task-toggle="T-1"]') as HTMLElement | null
    expect(taskToggle).not.toBeNull()
    fireEvent.click(taskToggle!)
    const taskFull = container.querySelector('[data-domain-task-detail-full="T-1"]') as HTMLElement | null
    expect(taskFull).not.toBeNull()
    expect(taskFull!.className).toContain('acp-rail-elevated-scroll')
    expect(taskFull!.style.overflowX).toBe('hidden')
    expect(taskFull!.style.overscrollBehaviorY).toBe('auto')
  })

  it('Mutation guard ③: MarkdownCompactStyle hides resting right-rail .tableScroll bar, wraps pre, tightens table cells to 56px, and binds l2 scrollbar tokens', () => {
    render(createElement(MarkdownCompactStyle))
    const styleEl = document.head.querySelector(`style[${COMPACT_STYLE_ATTR}]`)
    expect(styleEl).not.toBeNull()
    const css = styleEl!.textContent ?? ''
    expect(css).toContain('.acp-board-tier-md .acp-detail-md pre { white-space: pre-wrap; overflow-wrap: anywhere;')
    expect(css).toContain('.acp-board-tier-md .acp-detail-md table th, .acp-board-tier-md .acp-detail-md table td { min-width: 56px;')
    expect(css).toContain('.acp-board-tier-md .acp-detail-md [class*="tableScroll"] { max-width: 100%; overscroll-behavior-x: contain; overscroll-behavior-y: auto; }')
    expect(css).toContain('@media (hover: hover) { .acp-board-tier-md .acp-detail-md [class*="tableScroll"] { overflow-x: hidden !important; padding-bottom: var(--dsh-scrollbar-width, 5px) !important; } .acp-board-tier-md .acp-detail-md [class*="tableScroll"]:hover, .acp-board-tier-md .acp-detail-md [class*="tableScroll"]:focus-visible { overflow-x: auto !important; padding-bottom: 0 !important; } }')
    expect(css).toContain('.acp-rail-elevated-scroll { --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); }')
  })

  it('FlowTurnRail aligns with DSH 0.3.0 TurnNavigator: 2px-tall delicate horizontal hairline ticks instead of thick vertical blocks', () => {
    const items: FlowTurnRailItem[] = [
      { key: 'p1', label: '你', preview: '问题一', tone: 'post', weight: 80 },
      { key: 'r1', label: '架构师', preview: '结论一', tone: 'reply', weight: 220 },
      { key: 'r2', label: '评审员', preview: '运行中', tone: 'running', weight: 160 },
    ]
    const scrollRef = { current: document.createElement('div') }
    const { container } = render(
      createElement(FlowTurnRail, { items, scrollRef, onNavigate: () => {}, t }),
    )
    const bars = Array.from(container.querySelectorAll('[data-turn-rail-segment] > span')) as HTMLElement[]
    expect(bars.length).toBe(3)
    for (const bar of bars) {
      expect(bar.style.height).toBe('2px')
      expect(bar.style.borderRadius).toBe('2px')
    }
    // Single focal tick (index 0 at scrollTop=0) is 18px hairline, inactive reply is 9px, running is 16px — NEVER thick vertical blocks!
    expect(bars[0]!.style.width).toBe('18px')
    expect(bars[1]!.style.width).toBe('9px')
    expect(bars[2]!.style.width).toBe('16px')
    expect(container.querySelectorAll('[data-turn-rail-focal]').length).toBe(1)
  })
})
