// @vitest-environment jsdom
/**
 * D144 · Running-state visual consistency (2.1.6 Option D, user-revised):
 * - Top-bar individual member chips carry ZERO running dot and ZERO animation (avatar is just an avatar),
 *   while preserving running-first ordering.
 * - Top-bar aggregate `成员 N ▾` trigger turns static brand-blue when ANY group member is running
 *   (including members collapsed into the dropdown), with zero animation; stays neutral when 0 running.
 * - Page-wide border glow remains strictly single-control (bottom-right pill); card-header breathing dots unchanged.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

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
  IconPaperclipOutlineRegular: () => <span />,
  IconSendOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  IconCornerUpLeftOutlineRegular: () => <span />,
  IconArrowDownOutlineRegular: () => <span />,
  IconDocumentOutlineRegular: () => <span />,
  IconLinkOutlineRegular: () => <span />,
  IconMoreVerticalOutlineRegular: () => <span />,
  IconOpenInNewOutlineRegular: () => <span />,
  IconTrashOutlineRegular: () => <span />,
  IconTerminalOutlineRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconToolOutlineRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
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

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  RoomSnapshot,
} from '../src/client/face.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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

function makeRoomSource(entries: readonly PanelGroupRoomEntry[] = []): GroupRoomSourceFace {
  const snap: RoomSnapshot = { status: 'ready', entries, fetchedAt: Date.now() }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    reset: () => {},
  }
}

function makeFixture(runningIndices: ReadonlySet<number>) {
  const now = Date.now()
  const chats: PanelChat[] = []
  const bots: PanelBotProfile[] = []
  const members: { readonly chatId: string }[] = []
  for (let i = 1; i <= 7; i += 1) {
    const chatId = `chat-${i}`
    const botId = `bot-${i}`
    const running = runningIndices.has(i)
    chats.push({
      chatId,
      remoteSessionId: `remote-${i}`,
      cwd: '/repo/demo',
      active: true,
      busy: running,
      inFlight: running ? { message: 'work', startedAt: now - 5_000 } : undefined,
      lastActive: now,
      direct: true,
      botId,
      groupId: 'grp-1',
    })
    bots.push({
      id: botId,
      name: `成员${i}`,
      purpose: 'test',
      defaultCwd: '/repo/demo',
      createdAt: 1,
      updatedAt: now,
    })
    members.push({ chatId })
  }
  const group: PanelGroupRecord = {
    id: 'grp-1',
    name: '测试群',
    defaultCwd: '/repo/demo',
    hostChatId: 'chat-1',
    members,
    createdAt: 1,
    updatedAt: now,
  }
  return { chats, bots, group }
}

describe('D144 running-state visual consistency', () => {
  it('mutations ① ④: 2 running members (1 collapsed via narrow width) -> chips have ZERO running dots/animations, running sorts first, 成员 7 ▾ turns static brand-blue', () => {
    const callbacks = new Map<Element, () => void>()
    const origRO = globalThis.ResizeObserver
    class MockRO {
      private readonly cb: () => void
      constructor(cb: () => void) { this.cb = cb }
      observe(el: Element) { callbacks.set(el, this.cb) }
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', MockRO)

    try {
      const { chats, bots, group } = makeFixture(new Set([4, 6]))
      const roomSource = makeRoomSource()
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
      expect(strip).not.toBeNull()

      // Running members still sort first before narrowing
      const initialPills = [...strip.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
      expect(initialPills.map(p => p.getAttribute('data-room-member-pill')).slice(0, 2)).toEqual(['chat-4', 'chat-6'])

      // Narrow the strip so only 1 running chip fits and the 2nd running member (`chat-6`) is collapsed into `成员 7 ▾`
      Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 185 })
      act(() => { callbacks.get(strip)?.() })

      const visiblePills = [...strip.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
      expect(visiblePills.length).toBeLessThan(7)
      // First visible chip is still the running member `chat-4`
      expect(visiblePills[0]?.getAttribute('data-room-member-pill')).toBe('chat-4')

      // Mutation ①: Top-bar individual chips have ZERO running dot & ZERO breathing animation
      const chipGroups = [...strip.querySelectorAll<HTMLElement>('[data-room-member-group]')]
      expect(chipGroups.length).toBeGreaterThan(0)
      for (const grp of chipGroups) {
        expect(grp.querySelector('[data-room-member-running-dot]')).toBeNull()
        expect(grp.querySelector('[data-room-member-running]')).toBeNull()
        expect(grp.querySelector('[data-bot-avatar-badge="running"]')).toBeNull()
        expect(grp.querySelector('[data-live-breath]')).toBeNull()
      }

      // Mutation ①: `成员 7 ▾` trigger turns static brand-blue (including collapsed running member)
      const menuTrigger = strip.querySelector('[data-group-member-menu-trigger="grp-1"]') as HTMLElement
      expect(menuTrigger).not.toBeNull()
      expect(menuTrigger.getAttribute('data-room-members-running')).toBe('2')
      expect(menuTrigger.style.color).toContain('--dsw-alias-state-business-primary')
      expect(menuTrigger.style.border).toContain('--dsw-alias-state-business-primary')
      expect(menuTrigger.style.animation).toBe('')
      expect(menuTrigger.style.transition).toBe('')

      // Zero top-bar animations
      if (typeof document.getAnimations === 'function') {
        const headerAnims = document.getAnimations().filter(a => {
          const target = (a.effect as KeyframeEffect | null)?.target
          return target instanceof Node && strip.contains(target)
        })
        expect(headerAnims).toHaveLength(0)
      }
    } finally {
      vi.stubGlobal('ResizeObserver', origRO)
    }
  })

  it('mutation ②: 0 running members -> 成员 7 ▾ keeps neutral default chrome', () => {
    const { chats, bots, group } = makeFixture(new Set())
    const roomSource = makeRoomSource()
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
    const menuTrigger = strip.querySelector('[data-group-member-menu-trigger="grp-1"]') as HTMLElement
    expect(menuTrigger).not.toBeNull()
    expect(menuTrigger.getAttribute('data-room-members-running')).toBeNull()
    expect(menuTrigger.style.color).toContain('--dsw-alias-label-secondary')
    expect(menuTrigger.style.border).toContain('--dsw-alias-border-l2')
  })

  it('mutation ③: source grep guarantees zero animation/transition on top-bar member chip & trigger styles', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/client/GroupRoomView.tsx'), 'utf8')
    const triggerBlock = /const ROOM_HEADER_MEMBER_MENU_TRIGGER[\s\S]*?const FOCUS_SWITCHER_TRIGGER_DATA/.exec(src)?.[0] ?? ''
    expect(triggerBlock.length).toBeGreaterThan(0)
    expect(triggerBlock).not.toMatch(/\banimation\b|\btransition\b/)

    const chipStyleBlock = /memberChipGroup:\s*\{[\s\S]*?memberStripMore:/.exec(src)?.[0] ?? ''
    expect(chipStyleBlock.length).toBeGreaterThan(0)
    expect(chipStyleBlock).not.toMatch(/\banimation\b|\btransition\b/)
  })
})
