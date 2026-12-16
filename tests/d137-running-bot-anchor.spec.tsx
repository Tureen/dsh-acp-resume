// @vitest-environment jsdom
/**
 * D137 · Running Bot Global Anchor Pill (2.1.5):
 * 7 required mutations + fold (>10 -> 4) & keyboard navigation:
 * ① 0 running -> anchor pill NOT rendered at all (zero DOM, zero animations).
 * ② 1 running -> pill displays count `1`, popover renders 1 item with avatar/name/group/phase/elapsed.
 * ③ 3 running across 2 groups + ungrouped -> sorted: current group first -> other groups -> ungrouped direct,
 *    descending by `lastActivityAt` within each tier; >10 folds to 4 rows + "还有 N 个".
 * ④ Click running Bot in another group (even when its running card is unmounted in a 30-item virtual list)
 *    -> switches to that group (group room, NOT focus direct chat) AND calls `scrollToIndex(idx, { align: 'center' })`.
 * ⑤ Escape (returns focus to trigger) and outside pointerdown dismiss the popover; ArrowDown/ArrowUp/Enter navigate.
 * ⑥ `prefers-reduced-motion: reduce` -> zero border-glow WAAPI animations in `document.getAnimations()`.
 * ⑦ On-screen animation budget (`document.getAnimations()`): exactly 1 border-glow control host on screen
 *    (compositor-only `transform`), while running-card breathing dots remain <= 4 and unaffected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

const scrollToIndexCalls: { readonly index: number; readonly options: unknown }[] = []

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
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  ContextMeter: () => <span data-context-meter="" />,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? 'idle'} />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconArchiveOutlineRegular: () => <span />,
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
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => {
    // Only mount the LAST 6 items when count > 10 so earlier items (e.g. index 1) are genuinely unmounted!
    const startIdx = count > 10 ? count - 6 : 0
    let offset = 0
    const allItems = Array.from({ length: count }, (_, index) => {
      const size = estimateSize(index)
      const item = { index, start: offset, end: offset + size, size, key: index }
      offset += size
      return item
    })
    const mounted = allItems.slice(startIdx)
    return {
      getVirtualItems: () => mounted,
      getTotalSize: () => offset,
      scrollOffset: offset > 600 ? offset - 600 : 0,
      options: { count, estimateSize },
      measureElement: () => {},
      scrollToOffset: () => {},
      scrollToIndex: (index: number, options?: unknown) => {
        scrollToIndexCalls.push({ index, options })
      },
      measure: () => {},
    }
  },
}))

import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSourceFace,
  DetailSource,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

interface FakeAnimation {
  readonly effect: {
    readonly target: Element
    getKeyframes: () => Keyframe[]
    setKeyframes: (kf: Keyframe[]) => void
    updateTiming: (timing: EffectTiming) => void
  }
  currentTime: number
  playState: AnimationPlayState
  cancel: () => void
  pause: () => void
  play: () => void
}

let activeAnimations: FakeAnimation[] = []
let reducedMotionEnabled = false
const mediaListeners = new Set<(e: MediaQueryListEvent) => void>()

function installWaapiAndMediaMocks(): void {
  activeAnimations = []
  reducedMotionEnabled = false
  mediaListeners.clear()

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotionEnabled : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        if (query.includes('prefers-reduced-motion')) mediaListeners.add(cb)
      },
      removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        mediaListeners.delete(cb)
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }),
  })

  // Give glow elements a non-zero bounding box in jsdom so `buildGlowTrack` builds a real perimeter track.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-running-anchor-glow') || this.hasAttribute('data-running-anchor-trigger')) {
      return {
        x: 0, y: 0, left: 0, top: 0, right: 112, bottom: 32, width: 112, height: 32,
        toJSON: () => ({}),
      } as DOMRect
    }
    return {
      x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 120, width: 400, height: 120,
      toJSON: () => ({}),
    } as DOMRect
  })

  ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
  ) {
    let kf: Keyframe[] = Array.isArray(keyframes) ? [...keyframes] : []
    const anim: FakeAnimation = {
      effect: {
        target: this,
        getKeyframes: () => kf,
        setKeyframes: (next: Keyframe[]) => { kf = [...next] },
        updateTiming: () => {},
      },
      currentTime: 0,
      playState: 'running',
      cancel: () => {
        anim.playState = 'idle'
        activeAnimations = activeAnimations.filter(a => a !== anim)
      },
      pause: () => { anim.playState = 'paused' },
      play: () => { anim.playState = 'running' },
    }
    activeAnimations.push(anim)
    return anim
  }

  Object.defineProperty(document, 'getAnimations', {
    configurable: true,
    writable: true,
    value: () => [...activeAnimations],
  })
}

function makeRoomSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap = { status: 'ready' as const, group, entries, handoffs: [], hasMore: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
    dispose: () => {},
  }
}

function makeDetailSource(chatId: string): DetailSource {
  const snap = { status: 'ready' as const, chatId, items: [], hasMore: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
    dispose: () => {},
  }
}

function makeChatsSource(chats: readonly PanelChat[]): ChatsSourceFace {
  const snap = { status: 'ready' as const, chats, now: Date.now() }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    dispose: () => {},
  }
}

function makeWorkbenchSource(bots: readonly PanelBotProfile[], groups: readonly PanelGroupRecord[]): WorkbenchStateSourceFace {
  const snap = { status: 'ready' as const, bots, groups }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    dispose: () => {},
  }
}

function makeBot(id: string, name: string): PanelBotProfile {
  return { id, name, purpose: `${name} role`, createdAt: 1000, updatedAt: 1000 }
}

function makeChat(opts: {
  chatId: string
  botId: string
  groupId?: string
  groupName?: string
  running?: { startedAt: number; lastActivityAt?: number; phase?: 'tool' | 'thought' | 'reply'; inReplyToSeq?: number }
}): PanelChat {
  return {
    chatId: opts.chatId,
    remoteSessionId: `r-${opts.chatId}`,
    cwd: '/tmp/ws',
    active: opts.running !== undefined,
    lastActive: opts.running?.lastActivityAt ?? 1000,
    direct: true,
    botId: opts.botId,
    ...(opts.groupId !== undefined ? { groupId: opts.groupId } : {}),
    ...(opts.groupName !== undefined ? { groupName: opts.groupName } : {}),
    ...(opts.running !== undefined
      ? {
          inFlight: {
            chatId: opts.chatId,
            message: 'work',
            startedAt: opts.running.startedAt,
            ...(opts.running.lastActivityAt !== undefined ? { lastActivityAt: opts.running.lastActivityAt } : {}),
            ...(opts.running.phase !== undefined ? { phase: opts.running.phase } : {}),
            ...(opts.groupId !== undefined ? { groupId: opts.groupId } : {}),
            ...(opts.running.inReplyToSeq !== undefined ? { inReplyToSeq: opts.running.inReplyToSeq } : {}),
          },
        }
      : {}),
  }
}

function makeGroup(id: string, name: string, memberSpecs: readonly { chatId: string; botId: string; name: string }[]): PanelGroupRecord {
  return {
    id,
    name,
    hostChatId: memberSpecs[0]?.chatId ?? '',
    members: memberSpecs.map((m, i) => ({
      chatId: m.chatId,
      botId: m.botId,
      name: m.name,
      joinedAt: 1000 + i,
    })),
    createdAt: 1000,
    updatedAt: 1000,
    revision: 1,
  }
}

function renderWorkbench(opts: {
  bots: readonly PanelBotProfile[]
  groups: readonly PanelGroupRecord[]
  chats: readonly PanelChat[]
  entriesByGroup?: Readonly<Record<string, readonly PanelGroupRoomEntry[]>>
}) {
  const roomSources = new Map<string, GroupRoomSourceFace>()
  for (const g of opts.groups) {
    roomSources.set(g.id, makeRoomSource(g, opts.entriesByGroup?.[g.id] ?? []))
  }
  const chatsSnap = { status: 'ready' as const, chats: opts.chats, now: Date.now() }
  const featSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' } }
  return render(
    <MainMonitor
      features={{
        getSnapshot: () => featSnap,
        subscribe: () => () => {},
      }}
      useChats={sel => sel(chatsSnap)}
      sourceFor={makeDetailSource}
      workbenchState={makeWorkbenchSource(opts.bots, opts.groups)}
      groupRoomSourceFor={gid => roomSources.get(gid) ?? makeRoomSource(opts.groups[0]!, [])}
      workbench={{
        start: async () => ({ chatId: 'x', label: 'x', cwd: '/tmp', remoteSessionId: 'r', active: true, lastActive: 1 }),
        send: async () => ({}),
        steer: async () => ({ ok: true }),
        close: async () => {},
        purge: async () => {},
        postGroupMessage: async () => ({ post: { kind: 'post', seq: 1, at: 1, authorName: 'You', text: '', mentions: [] }, dispatched: [], revision: 1 }),
      }}
      t={t}
    />,
  )
}

beforeEach(() => {
  scrollToIndexCalls.length = 0
  installWaapiAndMediaMocks()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('D137 · Running Bot Global Anchor Pill', () => {
  it('mutation ①: 0 running Bots -> anchor pill is completely hidden with zero glow animations', () => {
    const bots = [makeBot('b1', '架构师'), makeBot('b2', '评审官')]
    const g1 = makeGroup('g1', '研发一组', [
      { chatId: 'c1', botId: 'b1', name: '架构师' },
      { chatId: 'c2', botId: 'b2', name: '评审官' },
    ])
    const chats = [
      makeChat({ chatId: 'c1', botId: 'b1', groupId: 'g1', groupName: '研发一组' }),
      makeChat({ chatId: 'c2', botId: 'b2', groupId: 'g1', groupName: '研发一组' }),
    ]
    const view = renderWorkbench({ bots, groups: [g1], chats })
    expect(view.container.querySelector('[data-running-anchor]')).toBeNull()
    expect(view.container.querySelector('[data-running-anchor-trigger]')).toBeNull()
    expect(document.getAnimations().length).toBe(0)
  })

  it('mutation ②: 1 running Bot -> pill shows count 1 and popover lists 1 item with avatar, name, group, phase, elapsed', () => {
    const now = Date.now()
    const bots = [makeBot('b1', '架构师')]
    const g1 = makeGroup('g1', '研发一组', [{ chatId: 'c1', botId: 'b1', name: '架构师' }])
    const chats = [
      makeChat({
        chatId: 'c1',
        botId: 'b1',
        groupId: 'g1',
        groupName: '研发一组',
        running: { startedAt: now - 15_000, lastActivityAt: now - 2_000, phase: 'tool' },
      }),
    ]
    const view = renderWorkbench({ bots, groups: [g1], chats })
    const trigger = view.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')
    expect(trigger).not.toBeNull()
    expect(trigger?.getAttribute('data-running-count')).toBe('1')
    expect(trigger?.textContent).toContain('1')

    fireEvent.click(trigger!)
    const popover = view.container.querySelector('[data-running-anchor-popover]')
    expect(popover).not.toBeNull()
    const rows = popover!.querySelectorAll('[data-running-anchor-row]')
    expect(rows.length).toBe(1)
    expect(rows[0]!.textContent).toContain('架构师')
    expect(rows[0]!.textContent).toContain('研发一组')
    expect(rows[0]!.textContent).toContain('执行工具')
    expect(rows[0]!.querySelector('[data-elapsed]')).not.toBeNull()
  })

  it('mutation ③: 3 running across 2 groups + ungrouped direct -> current group first, then other groups, then ungrouped direct (desc by lastActivityAt); >10 folds to 4 + "还有 N 个"', () => {
    const now = Date.now()
    const bots = [
      makeBot('b1', '当前群慢'),
      makeBot('b2', '当前群快'),
      makeBot('b3', '二组运行'),
      makeBot('b4', '未入组直聊'),
    ]
    const g1 = makeGroup('g1', '一组', [
      { chatId: 'c1', botId: 'b1', name: '当前群慢' },
      { chatId: 'c2', botId: 'b2', name: '当前群快' },
    ])
    const g2 = makeGroup('g2', '二组', [{ chatId: 'c3', botId: 'b3', name: '二组运行' }])
    const chats = [
      makeChat({ chatId: 'c1', botId: 'b1', groupId: 'g1', groupName: '一组', running: { startedAt: now - 30_000, lastActivityAt: now - 10_000, phase: 'thought' } }),
      makeChat({ chatId: 'c2', botId: 'b2', groupId: 'g1', groupName: '一组', running: { startedAt: now - 20_000, lastActivityAt: now - 1_000, phase: 'tool' } }),
      makeChat({ chatId: 'c3', botId: 'b3', groupId: 'g2', groupName: '二组', running: { startedAt: now - 5_000, lastActivityAt: now - 500, phase: 'reply' } }),
      makeChat({ chatId: 'c4', botId: 'b4', running: { startedAt: now - 2_000, lastActivityAt: now - 100 } }),
    ]
    const view = renderWorkbench({ bots, groups: [g1, g2], chats })
    // Default selected group is g1 ("一组").
    const trigger = view.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(trigger.getAttribute('data-running-count')).toBe('4')
    fireEvent.click(trigger)
    const rows = Array.from(view.container.querySelectorAll('[data-running-anchor-row]'))
    expect(rows.map(r => r.getAttribute('data-running-anchor-row'))).toEqual(['c2', 'c1', 'c3', 'c4'])
    expect(rows[3]!.textContent).toContain('直聊')

    cleanup()

    // >10 running Bots folds to 4 rows + "还有 7 个" expand button
    const manyBots = Array.from({ length: 11 }, (_, i) => makeBot(`mb${i}`, `Bot-${i}`))
    const bigGroup = makeGroup(
      'gbig',
      '大组',
      manyBots.map((b, i) => ({ chatId: `mc${i}`, botId: b.id, name: b.name })),
    )
    const manyChats = manyBots.map((b, i) =>
      makeChat({
        chatId: `mc${i}`,
        botId: b.id,
        groupId: 'gbig',
        groupName: '大组',
        running: { startedAt: now - 60_000 + i * 1000, lastActivityAt: now - 11_000 + i * 1000 },
      }),
    )
    const bigView = renderWorkbench({ bots: manyBots, groups: [bigGroup], chats: manyChats })
    fireEvent.click(bigView.container.querySelector('[data-running-anchor-trigger]')!)
    expect(bigView.container.querySelectorAll('[data-running-anchor-row]').length).toBe(4)
    const moreBtn = bigView.container.querySelector<HTMLButtonElement>('[data-running-anchor-more]')
    expect(moreBtn).not.toBeNull()
    expect(moreBtn?.textContent).toContain('7')
    fireEvent.click(moreBtn!)
    expect(bigView.container.querySelectorAll('[data-running-anchor-row]').length).toBe(11)
  })

  it('mutation ④: clicking a running Bot in another group switches to that group room (NOT focus direct) and calls scrollToIndex centered even when card is unmounted in virtual list', async () => {
    const now = Date.now()
    const bots = [makeBot('b1', '一组甲'), makeBot('b2', '二组乙'), makeBot('b3', '二组丙')]
    const g1 = makeGroup('g1', '一组', [{ chatId: 'c1', botId: 'b1', name: '一组甲' }])
    const g2 = makeGroup('g2', '二组', [
      { chatId: 'c2', botId: 'b2', name: '二组乙' },
      { chatId: 'c3', botId: 'b3', name: '二组丙' },
    ])
    // Group 2 has 26 historical entries: post seq=1 triggers running Bot c2 (placed at index 1 near top,
    // which is UNMOUNTED by our virtualizer mock since count > 10 only mounts last 6 items!), followed by
    // post seq=2 and 24 newer replies from c3.
    const g2Entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: now - 50_000, author: 'user', text: '@二组乙 查日志', mentions: ['c2'], mentionNames: ['二组乙'] },
      { kind: 'post', seq: 2, at: now - 45_000, author: 'user', text: '@二组丙 汇总', mentions: ['c3'], mentionNames: ['二组丙'] },
      ...Array.from({ length: 24 }, (_, idx): PanelGroupRoomEntry => ({
        kind: 'reply',
        seq: idx + 3,
        at: now - 40_000 + idx * 1000,
        chatId: 'c3',
        botId: 'b3',
        authorName: '二组丙',
        cwd: '/tmp/ws',
        turnSeq: idx + 1,
        inReplyToSeq: 2,
        output: `后续回复 #${idx + 1}`,
        stopReason: 'completed',
        durationMs: 100,
      })),
    ]
    const chats = [
      makeChat({ chatId: 'c1', botId: 'b1', groupId: 'g1', groupName: '一组', running: { startedAt: now - 10_000, lastActivityAt: now - 5_000 } }),
      makeChat({ chatId: 'c2', botId: 'b2', groupId: 'g2', groupName: '二组', running: { startedAt: now - 45_000, lastActivityAt: now - 2_000, inReplyToSeq: 1, phase: 'tool' } }),
      makeChat({ chatId: 'c3', botId: 'b3', groupId: 'g2', groupName: '二组' }),
    ]
    const view = renderWorkbench({ bots, groups: [g1, g2], chats, entriesByGroup: { g1: [], g2: g2Entries } })
    expect(view.container.querySelector('[data-group-room="g1"]')).not.toBeNull()

    fireEvent.click(view.container.querySelector('[data-running-anchor-trigger]')!)
    const g2Row = view.container.querySelector<HTMLButtonElement>('[data-running-anchor-row="c2"]')!
    fireEvent.click(g2Row)

    await waitFor(() => {
      // Switched to g2 group room (NOT focus direct chat!)
      expect(view.container.querySelector('[data-group-room="g2"]')).not.toBeNull()
      expect(view.container.querySelector('[data-room-focus-bot]')).toBeNull()
      // Popover dismissed after selecting
      expect(view.container.querySelector('[data-running-anchor-popover]')).toBeNull()
      // Virtualizer `scrollToIndex` called with `{ align: 'center' }` targeting c2's running card index
      expect(scrollToIndexCalls.length).toBeGreaterThanOrEqual(1)
      const lastCall = scrollToIndexCalls.at(-1)!
      expect(lastCall.index).toBe(1)
      expect(lastCall.options).toEqual({ align: 'center' })
    })
  })

  it('mutation ⑤: Escape closes popover and returns focus to pill; outside pointerdown closes; ArrowDown/Up/Enter navigates', () => {
    const now = Date.now()
    const bots = [makeBot('b1', '甲'), makeBot('b2', '乙')]
    const g1 = makeGroup('g1', '研发组', [
      { chatId: 'c1', botId: 'b1', name: '甲' },
      { chatId: 'c2', botId: 'b2', name: '乙' },
    ])
    const chats = [
      makeChat({ chatId: 'c1', botId: 'b1', groupId: 'g1', groupName: '研发组', running: { startedAt: now - 10_000, lastActivityAt: now - 1_000 } }),
      makeChat({ chatId: 'c2', botId: 'b2', groupId: 'g1', groupName: '研发组', running: { startedAt: now - 20_000, lastActivityAt: now - 5_000 } }),
    ]
    const view = renderWorkbench({ bots, groups: [g1], chats })
    const trigger = view.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!

    // Open -> Escape closes & restores focus
    fireEvent.click(trigger)
    expect(view.container.querySelector('[data-running-anchor-popover]')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.container.querySelector('[data-running-anchor-popover]')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Open -> outside pointerdown closes
    fireEvent.click(trigger)
    expect(view.container.querySelector('[data-running-anchor-popover]')).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(view.container.querySelector('[data-running-anchor-popover]')).toBeNull()

    // Keyboard ArrowDown + Enter selects 2nd row and jumps
    fireEvent.click(trigger)
    const popover = view.container.querySelector('[data-running-anchor-popover]')!
    fireEvent.keyDown(popover, { key: 'ArrowDown' })
    expect(popover.querySelectorAll('[data-running-anchor-row]')[1]!.getAttribute('data-active')).toBe('true')
    fireEvent.keyDown(popover, { key: 'Enter' })
    expect(view.container.querySelector('[data-running-anchor-popover]')).toBeNull()
  })

  it('mutation ⑥: prefers-reduced-motion: reduce -> zero border-glow WAAPI animations', () => {
    reducedMotionEnabled = true
    const now = Date.now()
    const bots = [makeBot('b1', '架构师')]
    const g1 = makeGroup('g1', '研发组', [{ chatId: 'c1', botId: 'b1', name: '架构师' }])
    const chats = [
      makeChat({ chatId: 'c1', botId: 'b1', groupId: 'g1', groupName: '研发组', running: { startedAt: now - 5_000 } }),
    ]
    const view = renderWorkbench({ bots, groups: [g1], chats })
    expect(view.container.querySelector('[data-running-anchor-trigger]')).not.toBeNull()
    expect(document.getAnimations().length).toBe(0)
    const track = view.container.querySelector('[data-running-anchor-track]')
    expect(track?.hasAttribute('data-active')).toBe(false)
  })

  it('mutation ⑦: document.getAnimations() confirms exactly 1 border-glow control (compositor transform-only) while running-card breathing dots stay <= 4 unaffected', () => {
    const now = Date.now()
    const bots = Array.from({ length: 5 }, (_, i) => makeBot(`b${i}`, `Bot-${i}`))
    const g1 = makeGroup(
      'g1',
      '压测组',
      bots.map((b, i) => ({ chatId: `c${i}`, botId: b.id, name: b.name })),
    )
    const chats = bots.map((b, i) =>
      makeChat({
        chatId: `c${i}`,
        botId: b.id,
        groupId: 'g1',
        groupName: '压测组',
        running: { startedAt: now - 10_000 + i * 1000, lastActivityAt: now - 5_000 + i * 1000, phase: 'tool' },
      }),
    )
    const view = renderWorkbench({ bots, groups: [g1], chats })

    // Running cards breathing cap (D112 ②: <= 4) is completely unaffected by the anchor.
    const breathingDots = view.container.querySelectorAll('[data-running-breathing-dot="active"]')
    expect(breathingDots.length).toBeLessThanOrEqual(4)

    // Exactly 1 glow control host exists on the whole page, driven by compositor-only transform WAAPI.
    const anims = document.getAnimations()
    expect(anims.length).toBeGreaterThan(0)
    const glowHosts = new Set<Element>()
    for (const anim of anims) {
      const eff = anim.effect as KeyframeEffect | null
      const target = eff?.target
      expect(target).not.toBeNull()
      const host = (target as Element).closest('[data-running-anchor-glow]')
      expect(host).not.toBeNull()
      glowHosts.add(host!)
      // Every keyframe only touches `transform` (+ `offset`), zero layout/paint properties.
      const kfs = eff?.getKeyframes() ?? []
      expect(kfs.length).toBeGreaterThanOrEqual(2)
      for (const kf of kfs) {
        const props = Object.keys(kf).filter(k => k !== 'offset' && k !== 'easing' && k !== 'composite')
        expect(props).toEqual(['transform'])
      }
    }
    expect(glowHosts.size).toBe(1)
  })
})
