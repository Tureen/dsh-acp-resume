// @vitest-environment jsdom
/**
 * 2.1.2 B · Adaptive Top Member Strip (all visible when space allows, running-first sort, drop 默认接话, static blue running dot):
 * - Mutation ①: 7 members with sufficient width -> ALL 7 pills rendered (no hardcoded slice(0, 4)).
 * - Mutation ②: Running members sorted to the front, preserving original join order within running & idle buckets.
 * - Mutation ③: Narrow width -> folded members are strictly non-running; running members stay visible.
 * - Mutation ④: Running member chip shows static brand-blue dot (honoring D112 ②: 0 breathing animations in top bar,
 *   keeping the single breathing dot on the running card) and disappears once settled; zero unread green dot in top bar.
 * - Mutation ⑤: Top member strip contains ZERO `默认接话` text (`[data-room-member-host]` absent).
 * - Mutation ⑥: Clicking `@` on a folded member in the overflow member menu inserts `@<name> ` into the composer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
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
  IconFullscreenOutlineRegular: () => <span />,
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
  computeVisibleMemberCount,
  orderRoomHeaderMembers,
} from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeDetailSource(): DetailSource {
  const snap = { status: 'ready' as const, fetchedAt: 2_000, total: 0, entries: [] }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => null,
  }
}

function make7MemberFixture(runningIndices: readonly number[]) {
  const names = ['主设计架构', '构建师', '验证官', '问题分析师', '宣发员', '专利审核', '文档整理']
  const runningSet = new Set(runningIndices)
  const bots: PanelBotProfile[] = []
  const chats: PanelChat[] = []
  const members: { chatId: string; displayName: string }[] = []

  for (let i = 0; i < names.length; i += 1) {
    const id = `chat-${i + 1}`
    const botId = `bot-${i + 1}`
    const isRun = runningSet.has(i)
    bots.push({ id: botId, name: names[i]!, purpose: 'Role', backend: 'default', defaultCwd: '/repo', createdAt: 1_000 + i, updatedAt: 1_000 + i })
    chats.push({
      chatId: id,
      cwd: '/repo',
      label: names[i]!,
      backend: 'default',
      botId,
      direct: true,
      live: true,
      busy: isRun,
      turnCount: 1,
      lastActive: 2_000 + i,
      ...(isRun ? { inFlight: { chatId: id, message: 'work', startedAt: 2_000 + i * 10, groupId: 'grp-b', inReplyToSeq: 1 } } : {}),
    })
    members.push({ chatId: id, displayName: names[i]! })
  }

  const group: PanelGroupRecord = {
    id: 'grp-b',
    name: '七人协作群',
    defaultCwd: '/repo',
    hostChatId: 'chat-1',
    revision: 1,
    members,
    createdAt: 1_000,
    updatedAt: 2_000,
  }
  const snap = {
    status: 'ready' as const,
    group,
    fetchedAt: 2_000,
    entries: [{ seq: 1, at: 1_000, kind: 'post' as const, author: 'user' as const, text: '分工', mentions: [] }],
  }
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

describe('2.1.2 B · Adaptive Top Member Strip', () => {
  it('pure helpers: orderRoomHeaderMembers puts running first (preserving join order) & computeVisibleMemberCount packs adaptively', () => {
    const list = [
      { id: 'm1', run: false },
      { id: 'm2', run: false },
      { id: 'm3', run: true },
      { id: 'm4', run: false },
      { id: 'm5', run: true },
    ]
    expect(orderRoomHeaderMembers(list, x => x.run).map(x => x.id)).toEqual(['m3', 'm5', 'm1', 'm2', 'm4'])

    // All 7 fit in 800px
    expect(computeVisibleMemberCount(800, [90, 90, 90, 90, 90, 90, 90], 78, 6)).toBe(7)
    // Narrow 320px reserves 78 + 6 = 84px -> leaves 236px -> fits 2 chips of 96px (96 + 6 + 96 = 198 <= 236; +102 = 300 > 236)
    expect(computeVisibleMemberCount(320, [96, 96, 96, 96, 96, 96, 96], 78, 6)).toBe(2)
    // Layout-less container (0px) shows all
    expect(computeVisibleMemberCount(0, [96, 96, 96, 96, 96, 96, 96], 78, 6)).toBe(7)
  })

  it('mutations ① ② ④ ⑤: 7 members all visible when space allows, running sorted first, static blue dot disappears on settle, ZERO 默认接话 text', () => {
    // Members #4 (index 3, 问题分析师) and #6 (index 5, 专利审核) are running!
    const { bots, chats, group, roomSource } = make7MemberFixture([3, 5])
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

    const strip = container.querySelector('[data-room-members]') as HTMLElement
    expect(strip).not.toBeNull()

    // Mutation ①: ALL 7 members rendered (no slice(0, 4)!)
    const pills = [...strip.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
    expect(pills).toHaveLength(7)

    // Mutation ②: Running members (`chat-4`, `chat-6`) appear FIRST in join order, followed by idle `chat-1, chat-2, chat-3, chat-5, chat-7`
    expect(pills.map(p => p.getAttribute('data-room-member-pill'))).toEqual([
      'chat-4', 'chat-6', 'chat-1', 'chat-2', 'chat-3', 'chat-5', 'chat-7',
    ])

    // Mutation ⑤: ZERO `默认接话` badge or text in the top member strip!
    expect(strip.querySelector('[data-room-member-host]')).toBeNull()
    expect(strip.textContent).not.toContain(zh.workbenchGroupHostBadge)

    // Mutation ④ (revised by D144): Individual top-bar chips carry ZERO running dot/animation;
    // running state is conveyed by running-first order + brand-blue static aggregate `成员 7 ▾` trigger!
    expect(strip.querySelectorAll('[data-room-member-running]')).toHaveLength(0)
    expect(strip.querySelectorAll('[data-bot-avatar-badge="running"]')).toHaveLength(0)
    expect(strip.querySelectorAll('[data-live-breath]')).toHaveLength(0)
    expect(strip.querySelector('[data-group-unread-dot]')).toBeNull()
    expect(strip.querySelector('[data-room-members-running="2"]')).not.toBeNull()

    // Settle all members -> aggregate `成员 7 ▾` running state clears cleanly!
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
    expect(strip.querySelector('[data-room-members-running]')).toBeNull()
  })

  it('mutations ③ ⑥: narrow width folds ONLY non-running members, and clicking @ in overflow menu inserts @<name> into composer', () => {
    const callbacks = new Map<Element, () => void>()
    const origRO = globalThis.ResizeObserver
    class MockRO {
      private readonly cb: () => void
      constructor(cb: () => void) { this.cb = cb }
      observe(el: Element) { callbacks.set(el, this.cb) }
      unobserve(el: Element) { callbacks.delete(el) }
      disconnect() { callbacks.clear() }
    }
    vi.stubGlobal('ResizeObserver', MockRO)
    try {
      const { bots, chats, group, roomSource } = make7MemberFixture([3, 5])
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
      const strip = container.querySelector('[data-room-members]') as HTMLElement
      // Simulate narrow strip width (340px) where only ~3 chips + menu trigger fit
      Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 340 })
      const cb = callbacks.get(strip)
      expect(cb).toBeDefined()
      act(() => { cb!() })

      const visiblePills = [...strip.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
      const visibleIds = visiblePills.map(p => p.getAttribute('data-room-member-pill'))
      expect(visibleIds.length).toBeLessThan(7)
      expect(visibleIds.length).toBeGreaterThanOrEqual(2)
      // Mutation ③: BOTH running members (`chat-4`, `chat-6`) MUST stay visible; folded ones are strictly non-running!
      expect(visibleIds).toContain('chat-4')
      expect(visibleIds).toContain('chat-6')
      const foldedIds = ['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5', 'chat-6', 'chat-7'].filter(id => !visibleIds.includes(id))
      expect(foldedIds).not.toContain('chat-4')
      expect(foldedIds).not.toContain('chat-6')

      // Mutation ⑥: Open overflow member menu and click `@` on folded member `chat-7` (文档整理) -> inserts `@文档整理 ` into composer
      const trigger = strip.querySelector('[data-group-member-menu-trigger]') as HTMLButtonElement
      expect(trigger).not.toBeNull()
      fireEvent.click(trigger)
      const mentionBtn = document.body.querySelector('[data-group-member-menu-mention="chat-7"]') as HTMLButtonElement
      expect(mentionBtn).not.toBeNull()
      fireEvent.click(mentionBtn)
      const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
      expect(input.value).toBe('@文档整理 ')
    } finally {
      if (origRO === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
      else vi.stubGlobal('ResizeObserver', origRO)
    }
  })
})
