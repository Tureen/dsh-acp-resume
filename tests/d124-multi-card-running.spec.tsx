// @vitest-environment jsdom
/**
 * D124 Multi-Card Running State — Plan C (D112 condition ② revised in 2.1.1):
 * 1. Running card header status uses brand blue (`var(--dsw-alias-state-business-primary)`) + phase copy
 *    (`执行工具` / `思考中` / `回复中` / `运行中` from TurnTimeline blocks); settled card stays tertiary gray.
 * 2. Adaptive tail window (`maxHeight: 200px`, NO fixed `height`/`minHeight`) + static 5% brand tint on latest row.
 * 3. Each visible running card's avatar corner dot breathes in-phase (`acp-live-breath`, pure `opacity: 1 ↔ 0.35`, 2s),
 *    capped at `MAX_BREATHING_RUNNING_CARDS = 4`, disabled when offscreen or under `prefers-reduced-motion`,
 *    and unmounted on settlement. Zero `[data-live-caret]` remains anywhere.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? <div>{children}</div> : null}</div>
  ),
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  ContextMeter: () => <span data-context-meter="" />,
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => undefined,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconTerminalOutlineRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconToolOutlineRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => {
    let offset = 0
    const items = Array.from({ length: count }, (_, index) => {
      const size = estimateSize(index)
      const item = { index, start: offset, size, key: index }
      offset += size
      return item
    })
    return {
      getVirtualItems: () => items,
      getTotalSize: () => offset,
      measureElement: () => {},
      scrollToIndex: () => {},
      measure: () => {},
    }
  },
}))

import {
  GroupRoomView,
  LIVE_TAIL_WINDOW_HEIGHT,
  MAX_BREATHING_RUNNING_CARDS,
  runningPhaseLabelKey,
} from '../src/client/GroupRoomView.tsx'
import { BotAvatar } from '../src/client/bot-avatar.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, FollowTurn, GroupRoomSourceFace, LiveFrame, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'
import type { ViewBlock } from '../src/client/turn-blocks.tsx'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeDetailSource(chatId: string): DetailSource {
  const snap = { status: 'ready' as const, fetchedAt: 2_000, total: 0, entries: [] }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => null,
  }
}

function makeRunningFixture(runningCount: number, settledCount = 1) {
  const bots: PanelBotProfile[] = []
  const chats: PanelChat[] = []
  const members: { chatId: string; displayName: string }[] = []
  const entries: PanelGroupRoomEntry[] = [
    {
      seq: 1,
      at: 1_000,
      kind: 'post',
      author: 'user',
      text: '并行核查进度',
      mentions: [],
    },
  ]

  for (let i = 0; i < settledCount; i += 1) {
    const id = `chat-done-${i}`
    const botId = `bot-done-${i}`
    const name = `已完成成员${i + 1}`
    bots.push({ id: botId, name, purpose: 'Done', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 })
    chats.push({
      chatId: id,
      cwd: '/repo',
      label: name,
      backend: 'default',
      botId,
      direct: true,
      live: true,
      busy: false,
      turnCount: 1,
      lastActive: 1_500,
    })
    members.push({ chatId: id, displayName: name })
    entries.push({
      seq: 2 + i,
      at: 1_500 + i,
      kind: 'reply',
      chatId: id,
      botId,
      authorName: name,
      cwd: '/repo',
      inReplyToSeq: 1,
      turnSeq: 1,
      output: '核对完毕。',
      stopReason: 'completed',
      durationMs: 2_000,
    })
  }

  for (let i = 0; i < runningCount; i += 1) {
    const id = `chat-run-${i}`
    const botId = `bot-run-${i}`
    const name = `运行成员${i + 1}`
    bots.push({ id: botId, name, purpose: 'Run', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 })
    chats.push({
      chatId: id,
      cwd: '/repo',
      label: name,
      backend: 'default',
      botId,
      direct: true,
      live: true,
      busy: true,
      turnCount: 0,
      lastActive: 2_000 + i,
      inFlight: {
        chatId: id,
        message: '并行核查进度',
        startedAt: 2_000 + i * 100,
        groupId: 'grp-d124',
        inReplyToSeq: 1,
      },
    })
    members.push({ chatId: id, displayName: name })
  }

  const group: PanelGroupRecord = {
    id: 'grp-d124',
    name: '多卡运行核验组',
    defaultCwd: '/repo',
    hostChatId: members[0]!.chatId,
    revision: 1,
    members,
    createdAt: 1_000,
    updatedAt: 2_000,
  }
  const snap = { status: 'ready' as const, group, fetchedAt: 2_000, entries }
  const roomSource: GroupRoomSourceFace = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
  return { bots, chats, group, roomSource }
}

afterEach(() => {
  cleanup()
})

describe('D124 Multi-Card Running State — Plan C', () => {
  it('1. runningPhaseLabelKey maps TurnTimeline block kinds cleanly (tool/thought/text/empty)', () => {
    expect(runningPhaseLabelKey(undefined)).toBe('dotTitleRunning')
    expect(runningPhaseLabelKey([])).toBe('dotTitleRunning')
    expect(runningPhaseLabelKey([{ kind: 'tool', toolCallId: 't1', title: 'Read', status: 'in_progress' }])).toBe('roomRunningPhaseTool')
    expect(runningPhaseLabelKey([{ kind: 'thought', text: '分析中' }])).toBe('roomRunningPhaseThought')
    expect(runningPhaseLabelKey([{ kind: 'text', text: '结论如下' }])).toBe('roomRunningPhaseReply')
    // Active in-progress tool takes precedence even if earlier text exists
    expect(runningPhaseLabelKey([
      { kind: 'text', text: '先看下日志' },
      { kind: 'tool', toolCallId: 't2', title: 'Exec', status: 'in_progress' },
    ])).toBe('roomRunningPhaseTool')
  })

  it('2. Brand-blue running header + phase copy vs gray settled header + adaptive tail window + 5% latest tint + zero live caret', () => {
    const { bots, chats, group, roomSource } = makeRunningFixture(1, 1)
    const emitters = new Map<string, (frame: LiveFrame) => void>()
    const followTurn: FollowTurn = (chatId, _startedAt, onFrame) => {
      emitters.set(chatId, onFrame)
      return () => { emitters.delete(chatId) }
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Running status header uses brand blue; completed card stays gray
    const runStatus = container.querySelector('[data-room-running-card="chat-run-0"] [data-room-running-status]') as HTMLElement
    expect(runStatus).not.toBeNull()
    expect(runStatus.style.color).toContain('--dsw-alias-state-business-primary')
    expect(runStatus.textContent).toContain('运行中')

    const settledReply = container.querySelector('[data-room-reply="2"]') as HTMLElement
    expect(settledReply).not.toBeNull()
    expect(settledReply.querySelector('[data-room-running-status]')).toBeNull()

    // Adaptive tail window: NO fixed height / minHeight, ONLY maxHeight: 200px & overflowY: hidden
    const tailBox = container.querySelector('[data-room-live-tail="chat-run-0"]') as HTMLElement
    expect(tailBox).not.toBeNull()
    expect(tailBox.style.height).toBe('')
    expect(tailBox.style.minHeight).toBe('')
    expect(tailBox.style.maxHeight).toBe(`${LIVE_TAIL_WINDOW_HEIGHT}px`)
    expect(tailBox.style.overflowY).toBe('hidden')

    // Zero `[data-live-caret]` anywhere
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)

    // Emit tool → thought → text frames and assert live phase copy + latest row 5% brand tint
    const emit = emitters.get('chat-run-0')!
    expect(emit).toBeDefined()

    act(() => {
      emit({
        kind: 'snapshot',
        text: '',
        blocks: [{ kind: 'tool', toolCallId: 'tc1', toolKind: 'execute', title: '执行测试', status: 'in_progress' }],
      })
    })
    expect(runStatus.textContent).toContain('执行工具')

    act(() => {
      emit({
        kind: 'snapshot',
        text: '',
        blocks: [
          { kind: 'tool', toolCallId: 'tc1', toolKind: 'execute', title: '执行测试', status: 'completed' },
          { kind: 'thought', text: '整理排查结论' },
        ],
      })
    })
    expect(runStatus.textContent).toContain('思考中')

    act(() => {
      const manyBlocks: ViewBlock[] = Array.from({ length: 12 }, (_, idx) => ({
        kind: 'tool' as const,
        toolCallId: `tc-${idx}`,
        toolKind: 'read' as const,
        title: `读取文件 ${idx + 1}`,
        status: 'completed' as const,
      }))
      manyBlocks.push({ kind: 'text', text: '正在输出最终总结…' })
      emit({ kind: 'snapshot', text: '正在输出最终总结…', blocks: manyBlocks })
    })
    expect(runStatus.textContent).toContain('回复中')
    expect(tailBox.style.maxHeight).toBe(`${LIVE_TAIL_WINDOW_HEIGHT}px`)

    const latestRow = container.querySelector('[data-room-live-tail-latest]') as HTMLElement
    expect(latestRow).not.toBeNull()
    expect(latestRow.style.background).toContain('5%')
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)
  })

  it('3. Breathing blue dot on ≤ 4 visible running cards (in-phase CSS, 5th static, offscreen/reduced-motion/settled = 0)', () => {
    expect(MAX_BREATHING_RUNNING_CARDS).toBe(4)

    // 5 concurrent visible running cards -> exact 4 breathe, 5th is static!
    const { bots, chats, group, roomSource } = makeRunningFixture(5, 1)
    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const breathDots = [...container.querySelectorAll<HTMLElement>('[data-live-breath]')]
    expect(breathDots).toHaveLength(4)
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)

    // Settled card NEVER has a breathing dot
    expect(container.querySelector('[data-room-reply="2"] [data-live-breath]')).toBeNull()

    // Stylesheet enforces pure opacity 2s (0.5Hz), reduced-motion = none, offscreen = none, zero caret CSS
    const styleEl = [...document.head.querySelectorAll('style')].find(el => (el.textContent ?? '').includes('acp-live-breath'))
    expect(styleEl).toBeDefined()
    const css = styleEl!.textContent ?? ''
    expect(css).toContain('@keyframes acp-live-breath')
    expect(css).not.toContain('acp-live-caret')
    expect(css).toMatch(/\.acp-live-breath\s*\{[^}]*2s[^}]*infinite/)
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[^}]*\.acp-live-breath[^}]*animation:\s*none\s*!important/)
    expect(css).toMatch(/\[data-detail-offscreen\][^{]*\.acp-live-breath[^{]*\{[^}]*animation:\s*none\s*!important/)

    // Offscreen (`tabVisible={false}`) -> 0 breathing dots
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible={false}
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(0)

    // All settled -> 0 breathing dots
    const settledChats = chats.map(c => ({ ...c, busy: false, inFlight: undefined }))
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={settledChats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(0)
  })

  it('4. In-phase lock: staggered running BotAvatars receive negative animationDelay -(now % 2000)ms so all dots pulse strictly in-phase', () => {
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      nowSpy.mockReturnValue(10_200)
      const first = render(<BotAvatar botId="b1" name="架构师" size={18} badge="running" breathe />)
      const dot1 = first.container.querySelector<HTMLElement>('[data-live-breath]')
      expect(dot1).not.toBeNull()
      expect(dot1!.style.animationDelay).toBe('-200ms')

      nowSpy.mockReturnValue(10_950)
      const second = render(<BotAvatar botId="b2" name="构建师" size={18} badge="running" breathe />)
      const dot2 = second.container.querySelector<HTMLElement>('[data-live-breath]')
      expect(dot2).not.toBeNull()
      expect(dot2!.style.animationDelay).toBe('-950ms')

      // Removing negative delay breaks phase alignment: (mountTime + delay) % 2000 must equal 0 for both
      const parseDelay = (s: string) => Number(s.replace(/ms$/, ''))
      expect((10_200 + parseDelay(dot1!.style.animationDelay)) % 2000).toBe(0)
      expect((10_950 + parseDelay(dot2!.style.animationDelay)) % 2000).toBe(0)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('5. Per-card offscreen IntersectionObserver stops ONLY the scrolled-out card and promotes the 5th visible card within the 4-dot cap', () => {
    const observers = new Map<Element, (entries: Array<{ target: Element; isIntersecting: boolean }>) => void>()
    const origIO = globalThis.IntersectionObserver
    class MockIntersectionObserver {
      private readonly cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void
      constructor(cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        this.cb = cb
      }
      observe(el: Element) { observers.set(el, this.cb) }
      unobserve(el: Element) { observers.delete(el) }
      disconnect() {
        for (const [el, cb] of [...observers.entries()]) {
          if (cb === this.cb) observers.delete(el)
        }
      }
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    try {
      const { bots, chats, group, roomSource } = makeRunningFixture(5, 1)
      const { container } = render(
        <GroupRoomView
          group={group}
          source={roomSource}
          chats={chats}
          bots={bots}
          tabVisible
          sourceFor={makeDetailSource}
          onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )

      // Initially cards 0..3 breathe, card 4 is capped out
      expect(container.querySelector('[data-room-running-card="chat-run-0"] [data-live-breath]')).not.toBeNull()
      expect(container.querySelector('[data-room-running-card="chat-run-4"] [data-live-breath]')).toBeNull()
      expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(4)

      const cardEl = (chatId: string) => container.querySelector<HTMLElement>(`[data-room-running-card="${chatId}"]`)!
      const setVisible = (chatId: string, isIntersecting: boolean) => {
        const el = cardEl(chatId)
        const cb = observers.get(el)
        expect(cb).toBeDefined()
        act(() => {
          cb!([{ target: el, isIntersecting }])
        })
      }

      // Scroll ONLY card 0 offscreen -> card 0 stops breathing immediately, card 4 gets promoted (still 4 total)
      setVisible('chat-run-0', false)
      expect(container.querySelector('[data-room-running-card="chat-run-0"] [data-live-breath]')).toBeNull()
      expect(container.querySelector('[data-room-running-card="chat-run-1"] [data-live-breath]')).not.toBeNull()
      expect(container.querySelector('[data-room-running-card="chat-run-4"] [data-live-breath]')).not.toBeNull()
      expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(4)

      // Scroll all remaining cards offscreen while tabVisible is STILL true -> 0 breathing dots!
      for (const id of ['chat-run-1', 'chat-run-2', 'chat-run-3', 'chat-run-4']) {
        setVisible(id, false)
      }
      expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(0)

      // Scroll card 0 back onscreen -> only card 0 breathes
      setVisible('chat-run-0', true)
      expect(container.querySelector('[data-room-running-card="chat-run-0"] [data-live-breath]')).not.toBeNull()
      expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(1)
    } finally {
      if (origIO === undefined) {
        Reflect.deleteProperty(globalThis, 'IntersectionObserver')
      } else {
        vi.stubGlobal('IntersectionObserver', origIO)
      }
    }
  })
})
