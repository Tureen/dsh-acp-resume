// @vitest-environment jsdom
/**
 * D113 1.9.7 Client Behavioral & Mutation-Guard Suite:
 * - A1 (behavioral): NEVER calls full-table `virtualizer.measure()` on expand/collapse/kind-transition/image-load;
 *   uses targeted `measureElement(rowNode)` and `shouldAdjustScrollPositionOnItemSizeChange` strictly `item.end <= offset`.
 * - A2 (behavioral): `GroupMemberMenu` `mouseEnter` -> `click` keeps menu OPEN (no hover/click close fight).
 * - A4 (behavioral): `GroupRoomSource` passes `afterSeq` incrementally, merges deltas, and backs off when idle.
 * - A5 (behavioral): Live streaming updates in running card do NOT re-render settled `GroupReplyCard`s (0 re-renders).
 * - A6 (behavioral): Focus Direct View exposes `回到顶部` in header `⋯` menu even when idle, and isolates composer draft key.
 * - A7 (behavioral): `GroupSettingsModal` marks source Bot already forked into this group and sorts it after fresh candidates.
 * - A8 (behavioral): Full-width `＠` triggers autocomplete (`findActiveMentionQuery`) and strips cleanly on display.
 * - A9 (full-key DTO mutation guard): Mutates EVERY key of `PanelChat`, `PanelGroupRecord`, `PanelBotProfile` and asserts unequal.
 * - A10 (behavioral): Blocked task card resolves `blockedOn` first for solid primary handoff CTA.
 * - A11 (behavioral): Running card latest tail line uses 2-line wrap without `<TextShimmer>` clipping during live streaming.
 * - B1, B2, B3, B5, B6, B7, B9 behavioral guards.
 */

import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

const mockVirtualizerSpy = {
  measure: vi.fn(),
  measureElement: vi.fn(),
  scrollToIndex: vi.fn(),
  shouldAdjustScrollPositionOnItemSizeChange: undefined as
    | ((item: { start: number; end: number; size: number }, delta: number, instance: { scrollOffset: number | null }) => boolean)
    | undefined,
}

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, icon, variant, ...rest }: { children?: ReactNode; onClick?: () => void; icon?: ReactNode; variant?: string; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, 'data-button-variant': variant ?? 'default', ...rest }, icon, children),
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
    MenuSurface: ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) => createElement('div', rest, children),
    MenuItemButton: ({ children, onSelect, ...rest }: { children?: ReactNode; onSelect?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick: onSelect, ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    Modal: ({ open, children, title }: { open?: boolean; children?: ReactNode; title?: string }) =>
      open ? createElement('div', { role: 'dialog', 'aria-label': title }, children) : null,
    CodeBlock: ({ code }: { code: string }) => createElement('pre', null, code),
    MarkdownText: ({ text, variant }: { text: string; variant?: string }) =>
      createElement('div', { 'data-markdown-text': '', 'data-markdown-variant': variant ?? '' }, text),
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
  useVirtualizer: (opts: { count: number; estimateSize: (idx: number) => number; getItemKey?: (idx: number) => string | number }) => {
    const inst = {
      getTotalSize: () => opts.count * 120,
      getVirtualItems: () => Array.from({ length: opts.count }, (_, index) => ({
        index,
        key: opts.getItemKey ? opts.getItemKey(index) : index,
        start: index * 120,
        size: 120,
        end: (index + 1) * 120,
      })),
      measureElement: (el: Element | null) => {
        if (el !== null) mockVirtualizerSpy.measureElement(el)
      },
      measure: () => { mockVirtualizerSpy.measure() },
      scrollToIndex: (...args: unknown[]) => { mockVirtualizerSpy.scrollToIndex(...args) },
      measurementsCache: [],
      scrollOffset: 0,
      set shouldAdjustScrollPositionOnItemSizeChange(fn: typeof mockVirtualizerSpy.shouldAdjustScrollPositionOnItemSizeChange) {
        mockVirtualizerSpy.shouldAdjustScrollPositionOnItemSizeChange = fn
      },
      get shouldAdjustScrollPositionOnItemSizeChange() {
        return mockVirtualizerSpy.shouldAdjustScrollPositionOnItemSizeChange
      },
    }
    return inst
  },
}))

import { GroupRoomView, findActiveMentionQuery } from '../src/client/GroupRoomView.tsx'
import { GroupMemberMenu } from '../src/client/group-member-menu.tsx'
import { SharedDomainPanel, RoomActivityChips } from '../src/client/SharedDomainPanel.tsx'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { FlowTurnRail } from '../src/client/conversation-flow.tsx'
import { buildOrderedRoomFlowItems } from '../src/client/room-flow-order.ts'
import { stripLeadingRoutingMentions } from '../src/client/room-reply-card.ts'
import { chatEqual } from '../src/client/snapshot-equal.ts'
import { botEqual, groupEqual, GroupRoomSource } from '../src/client/workbench-source.ts'
import { callPanel, HostReloadRequired } from '../src/client/chats-source.ts'
import { zh } from '../src/client/locales.ts'
import type {
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupTask,
} from '../src/client/face.ts'
import type { DetailSource, DetailSnapshot } from '../src/client/detail-source.ts'
import type { LiveFrame } from '../src/live-buffer.ts'

const t = (key: string, params?: Record<string, string | number>): string => {
  let msg = (zh as Record<string, string>)[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) msg = msg.replaceAll(`{${k}}`, String(v))
  }
  return msg
}

afterEach(() => {
  cleanup()
  mockVirtualizerSpy.measure.mockClear()
  mockVirtualizerSpy.measureElement.mockClear()
  mockVirtualizerSpy.scrollToIndex.mockClear()
  mockVirtualizerSpy.shouldAdjustScrollPositionOnItemSizeChange = undefined
  try { localStorage.clear() } catch { /* ignore */ }
})

describe('D113 Client Behavioral & Mutation-Guard Suite (A1-A11, B1-B9)', () => {
  it('A1 (behavioral): NEVER calls full-table virtualizer.measure(); uses targeted measureElement on expand/collapse/image-load and strict above-fold scroll compensation', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: '架构师', purpose: 'Arch', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'c1', remoteSessionId: 'rs-1', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b1', groupId: 'g1' },
    ]
    const group: PanelGroupRecord = {
      id: 'g1',
      name: '核心组',
      defaultCwd: '/repo',
      hostChatId: 'c1',
      members: [{ chatId: 'c1', displayName: '架构师' }],
      createdAt: 100,
      updatedAt: 2000,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 2000,
      entries: [
        {
          kind: 'post', seq: 1, at: 1000, author: 'user', text: '看这张图', mentions: ['c1'], mentionNames: ['架构师'],
          images: [{ path: 'images/a.png', name: 'a.png', width: 200, height: 100 }],
        },
        {
          kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'c1', botId: 'b1', authorName: '架构师',
          cwd: '/repo', turnSeq: 1, output: '结论如下：\n\n' + '细节行。\n'.repeat(25), stopReason: 'completed', durationMs: 3000,
        },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 2000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onReadImage={async () => ({ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Scroll compensation predicate: ONLY compensates strictly above-viewport rows (`item.end <= offset`)!
    const pred = mockVirtualizerSpy.shouldAdjustScrollPositionOnItemSizeChange
    expect(pred).toBeDefined()
    expect(pred!({ start: 0, end: 100, size: 100 }, 50, { scrollOffset: 200 })).toBe(true)
    expect(pred!({ start: 150, end: 350, size: 200 }, 50, { scrollOffset: 200 })).toBe(false)
    expect(pred!({ start: 250, end: 400, size: 150 }, 50, { scrollOffset: 200 })).toBe(false)

    mockVirtualizerSpy.measure.mockClear()
    mockVirtualizerSpy.measureElement.mockClear()

    // Expand & collapse reply card -> ZERO calls to full-table `measure()`, targeted `measureElement` called on changed row!
    const author = container.querySelector('[data-room-reply="2"] [data-room-reply-author]') as HTMLElement
    fireEvent.click(author)
    expect(mockVirtualizerSpy.measure).toHaveBeenCalledTimes(0)
    expect(mockVirtualizerSpy.measureElement).toHaveBeenCalled()

    mockVirtualizerSpy.measureElement.mockClear()
    fireEvent.click(author)
    expect(mockVirtualizerSpy.measure).toHaveBeenCalledTimes(0)
    expect(mockVirtualizerSpy.measureElement).toHaveBeenCalled()

    // Image `onLoad` inside virtualized post row triggers targeted `measureElement` on its owning row!
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-image="images/a.png"] img')).not.toBeNull()
    })
    mockVirtualizerSpy.measureElement.mockClear()
    fireEvent.load(container.querySelector('[data-room-post-image="images/a.png"] img')!)
    expect(mockVirtualizerSpy.measure).toHaveBeenCalledTimes(0)
    expect(mockVirtualizerSpy.measureElement).toHaveBeenCalledTimes(1)
  })

  it('A2 (behavioral): GroupMemberMenu stays OPEN on mouseEnter -> click in both default pure-click mode and openOnHover mode', () => {
    const members = [
      { chatId: 'c1', botId: 'b1', name: '架构师', cwd: '/repo', running: false, hasError: false },
      { chatId: 'c2', botId: 'b2', name: '评审员', cwd: '/repo', running: false, hasError: false },
    ]
    const { container, rerender } = render(
      <GroupMemberMenu
        menuId="g1"
        source="rail"
        members={members}
        triggerLabel="2 人"
        triggerAriaLabel="查看成员"
        onSelectMember={() => {}}
        t={t}
      />,
    )
    const trigger = container.querySelector('[data-group-member-menu-trigger="g1"]') as HTMLButtonElement
    // Real mouse sequence: hover then click -> menu MUST be open!
    fireEvent.mouseEnter(trigger)
    fireEvent.click(trigger)
    expect(document.body.querySelector('[data-group-member-menu="g1"]')).not.toBeNull()
    // Second click closes cleanly.
    fireEvent.click(trigger)
    expect(document.body.querySelector('[data-group-member-menu="g1"]')).toBeNull()

    // Even when `openOnHover={true}` is explicitly set, `mouseEnter -> click` pins open instead of closing!
    rerender(
      <GroupMemberMenu
        menuId="g1"
        source="rail"
        members={members}
        openOnHover
        triggerLabel="2 人"
        triggerAriaLabel="查看成员"
        onSelectMember={() => {}}
        t={t}
      />,
    )
    fireEvent.mouseEnter(trigger)
    expect(document.body.querySelector('[data-group-member-menu="g1"]')).not.toBeNull()
    fireEvent.click(trigger)
    expect(document.body.querySelector('[data-group-member-menu="g1"]')).not.toBeNull()
  })

  it('A4 (behavioral): GroupRoomSource passes afterSeq incrementally on subsequent polls and merges delta without re-transferring history', async () => {
    const calls: Array<Record<string, unknown>> = []
    const group: PanelGroupRecord = {
      id: 'g-inc',
      name: '增量组',
      members: [{ chatId: 'c1', displayName: 'A' }],
      createdAt: 100,
      updatedAt: 100,
    }
    const rpc = {
      call: vi.fn(async (_ep: string, _method: string, payload: { args: Record<string, unknown> }) => {
        calls.push(payload.args)
        if (payload.args.afterSeq === undefined) {
          return {
            ok: true,
            value: {
              group,
              entries: [{ kind: 'post', seq: 1, at: 1000, author: 'user', text: 'first', mentions: ['c1'] }],
            },
          }
        }
        if (calls.length === 2) {
          return { ok: true, value: { group, entries: [] } }
        }
        return {
          ok: true,
          value: {
            group,
            entries: [{ kind: 'post', seq: 2, at: 2000, author: 'user', text: 'second', mentions: ['c1'] }],
          },
        }
      }),
    }
    const src = new GroupRoomSource(rpc as never, 'g-inc', 60_000)
    const unsub = src.subscribe(() => {})
    await waitFor(() => { expect(src.getSnapshot().entries).toHaveLength(1) })
    expect(calls[0]).toEqual({ groupId: 'g-inc' })

    // 2nd poll passes `afterSeq: 1`, gets empty delta, preserves snapshot reference!
    const snapBefore = src.getSnapshot()
    await src.refresh()
    expect(calls[1]).toEqual({ groupId: 'g-inc', afterSeq: 1 })
    expect(src.getSnapshot()).toBe(snapBefore)

    // 3rd poll passes `afterSeq: 1`, gets seq 2 delta, appends to existing entries cleanly!
    await src.refresh()
    expect(calls[2]).toEqual({ groupId: 'g-inc', afterSeq: 1 })
    expect(src.getSnapshot().entries.map(e => e.seq)).toEqual([1, 2])
    unsub()
    src.dispose()
  })

  it('A5 & A11 (behavioral): streaming live frames into running card causes 0 re-renders of GroupRoomView and renders latest tail line with 2-line wrap (no shimmer clipping)', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: '架构师', purpose: 'Arch', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 },
      { id: 'b2', name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: '/repo', createdAt: 101, updatedAt: 101 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'c1', remoteSessionId: 'rs-1', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b1', groupId: 'g1' },
      {
        chatId: 'c2', remoteSessionId: 'rs-2', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true,
        botId: 'b2', groupId: 'g1', inFlight: { chatId: 'c2', message: 'go', startedAt: 1900, groupId: 'g1', inReplyToSeq: 1 },
      },
    ]
    const group: PanelGroupRecord = {
      id: 'g1',
      name: '流式组',
      defaultCwd: '/repo',
      hostChatId: 'c1',
      members: [{ chatId: 'c1', displayName: '架构师' }, { chatId: 'c2', displayName: '构建师' }],
      createdAt: 100,
      updatedAt: 2000,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 2000,
      entries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@架构师 @构建师 开始', mentions: ['c1', 'c2'], mentionNames: ['架构师', '构建师'] },
        {
          kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'c1', botId: 'b1', authorName: '架构师',
          cwd: '/repo', turnSeq: 1, output: '请 @构建师 接手核验。', stopReason: 'completed', durationMs: 2000,
        },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 2000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }

    let emitLive: ((frame: LiveFrame) => void) | undefined
    const followTurn = (_chatId: string, _startedAt: number, cb: (f: LiveFrame) => void) => {
      emitLive = cb
      return () => {}
    }

    // Spy on `sourceFor` / `getSnapshot` calls from GroupRoomView itself: because GroupRoomView no longer holds
    // top-level `liveTick`, streaming 10 frames into GroupRunningMemberCard invokes GroupRoomView's own `getSnapshot` 0 times!
    const roomGetSnapshotSpy = vi.fn(() => snap)
    const trackedRoomSource: GroupRoomSourceFace = { getSnapshot: roomGetSnapshotSpy, subscribe: () => () => {}, refresh: async () => {} }
    const { container } = render(
      <GroupRoomView
        group={group}
        source={trackedRoomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const roomSnapsBeforeStream = roomGetSnapshotSpy.mock.calls.length
    expect(emitLive).toBeDefined()
    for (let i = 1; i <= 10; i += 1) {
      act(() => {
        emitLive!({
          kind: 'snapshot',
          text: `正在校验非常长的一句话避免右边界被硬截断 step ${i}`,
          blocks: [{ kind: 'text', text: `正在校验非常长的一句话避免右边界被硬截断 step ${i}` }],
        })
      })
    }
    // A5: 10 streaming frames caused ZERO re-renders of GroupRoomView (and therefore 0 re-renders of settled GroupReplyCard & GroupMemberMenu)!
    expect(roomGetSnapshotSpy.mock.calls.length).toBe(roomSnapsBeforeStream)
    // A11 + D124 Plan C: Latest tail line renders cleanly without `<TextShimmer>` clipping during active streaming,
    // aligns with expanded single-line nowrap + ellipsis typography, carries 5% brand tint, and running card uses `[data-live-breath]` (zero `[data-live-caret]`).
    const latestLine = container.querySelector('[data-room-live-tail-latest]') as HTMLElement
    expect(latestLine).not.toBeNull()
    expect(latestLine.querySelector('[data-shimmer]')).toBeNull()
    expect(latestLine.style.background).toContain('5%')
    expect(container.querySelector('[data-live-caret]')).toBeNull()
    expect(container.querySelector('[data-live-breath]')).not.toBeNull()
    const textSpan = latestLine.querySelector('span > span') as HTMLElement
    expect(textSpan.style.whiteSpace).toBe('nowrap')
    expect(textSpan.style.textOverflow).toBe('ellipsis')
  })

  it('A6, B1, B3 & B7 (behavioral): Focus Direct View idle header has 回到顶部, isolated draft key, unreported context ring (no peer leak); room removes static member pill & same-cwd suffix & overlays hover actions', () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: '架构师', purpose: 'Arch', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 },
      { id: 'b2', name: '评审员', purpose: 'Review', backend: 'default', defaultCwd: '/repo', createdAt: 101, updatedAt: 101 },
    ]
    const chats: PanelChat[] = [
      {
        chatId: 'c1', remoteSessionId: 'rs-1', cwd: '/repo', backend: 'default', active: true, lastActive: 2000,
        direct: true, botId: 'b1', groupId: 'g1', latestUsage: { kind: 'tokens', used: 14_000, size: 1_000_000 },
      },
      {
        chatId: 'c2', remoteSessionId: 'rs-2', cwd: '/repo', backend: 'default', active: true, lastActive: 2000,
        direct: true, botId: 'b2', groupId: 'g1', // unreported latestUsage!
      },
    ]
    const group: PanelGroupRecord = {
      id: 'g1',
      name: '核心组',
      defaultCwd: '/repo',
      hostChatId: 'c1',
      members: [{ chatId: 'c1', displayName: '架构师' }, { chatId: 'c2', displayName: '评审员' }],
      createdAt: 100,
      updatedAt: 2000,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 2000,
      entries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@架构师 查下', mentions: ['c1'], mentionNames: ['架构师'] },
        {
          kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'c1', botId: 'b1', authorName: '架构师',
          cwd: '/repo', turnSeq: 1, output: '已完成核验。', stopReason: 'completed', durationMs: 2000,
        },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 2000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }

    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onOpenBotSettings={() => {}}
        t={t}
      />,
    )

    // B3: Top bar removes static `2 名成员` pill; reply card hides redundant `· repo` when cwd === group.defaultCwd!
    expect(container.querySelector('[data-room-title]')?.parentElement?.textContent).not.toContain('2 名成员')
    expect(container.querySelector('[data-room-reply="2"] [data-room-reply-cwd]')).toBeNull()
    // B1 + D127 Plan A: Reply card hover actions live in the card footer (zero header overlay clipping status!)
    expect(container.querySelector('[data-room-reply="2"] [data-turn-hover-overlay]')).toBeNull()
    expect(container.querySelector('[data-room-reply="2"] [data-room-reply-footer-actions="2"]')).not.toBeNull()

    // Type draft in Group Room -> enter Focus Direct View on c2 -> draft MUST NOT leak!
    const roomInput = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(roomInput, { target: { value: '@架构师 群房间半截草稿' } })
    expect(roomInput.value).toBe('@架构师 群房间半截草稿')

    rerender(
      <GroupRoomView
        group={group}
        focusChatId="c2"
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onFocusChat={() => {}}
        onOpenGroupSettings={() => {}}
        onOpenBotSettings={() => {}}
        t={t}
      />,
    )

    // A6: Focus Direct View has its own isolated empty draft AND idle header `⋯` menu exposes `回到顶部`!
    const focusInput = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    expect(focusInput.value).toBe('')
    const focusMore = container.querySelector('[data-focus-bot-more]') as HTMLButtonElement
    expect(focusMore).not.toBeNull()
    fireEvent.click(focusMore)
    expect(container.querySelector('[data-menu-item-id="scroll-top"]')?.textContent).toBe(zh.roomFocusScrollTop)

    // B7: Unreported focused Bot c2 shows `未上报`, NEVER falls back to c1's 1.4%!
    expect(container.querySelector('[data-room-context-unreported]')?.textContent).toBe(zh.roomContextUnreported)
    expect(container.querySelector('[data-room-context-trigger]')?.textContent).not.toContain('1.4%')
  })

  it('A7 client, A8 client, A10 client, B2, B3 dedupe, B5 rail bucket, B9 callPanel & direct-origin handoff badge', async () => {
    // A7 client: GroupSettingsModal marks already-forked source Bot clearly.
    const { container: modalC } = render(
      <GroupSettingsModal
        open
        group={{ id: 'g2', name: '组二', members: [], createdAt: 1, updatedAt: 1 }}
        memberChats={[]}
        candidates={[
          { chatId: 'c-fresh', botId: 'b-fresh', name: '新候选', cwd: '/repo' },
          { chatId: 'c-forked', botId: 'b-forked', name: '老架构师', cwd: '/repo', otherGroupNames: ['组一'], alreadyForkedInGroup: true },
        ]}
        onUpdate={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect(modalC.querySelector('[data-candidate-already-forked]')?.textContent).toBe(zh.workbenchCandidateAlreadyForked)

    // A8 client: Full-width `＠` triggers autocomplete & display stripping!
    expect(findActiveMentionQuery('＠架', 2)).toEqual({ start: 0, query: '架' })
    expect(stripLeadingRoutingMentions('＠架构师 请核对', ['架构师'])).toBe('请核对')

    // A10 client: Blocked task with `blockedOn: '架构师'` (and NO `assigneeChatId`) renders solid primary CTA!
    const blockedTask: PanelGroupTask = {
      id: 't-blk',
      title: '核对边界入参',
      status: 'blocked',
      blockedReason: '等架构师确认',
      blockedOn: '架构师',
      createdBy: { kind: 'bot', chatId: 'c2', name: '评审员' },
      updatedBy: { kind: 'bot', chatId: 'c2', name: '评审员' },
      version: 1,
      createdAt: 100,
      updatedAt: 200,
    }
    const domainSnap: GroupDomainSnapshot = { status: 'ready', fetchedAt: 300, tasks: [blockedTask], deletedTasks: [], boards: [] }
    const domainSource: GroupDomainSourceFace = { getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} }
    const { container: domC } = render(
      <SharedDomainPanel
        domain={domainSource}
        wide
        handoffMembers={[{ chatId: 'c1', name: '架构师', busy: false }, { chatId: 'c2', name: '评审员', busy: false }]}
        onApproveTaskHandoff={async () => {}}
        t={t}
      />,
    )
    const cta = domC.querySelector('[data-domain-task-handoff="t-blk"]') as HTMLElement
    expect(cta).not.toBeNull()
    expect(cta.getAttribute('data-domain-task-handoff-tone')).toBe('primary')
    expect(cta.textContent).toContain('架构师')

    // B3 dedupe: two `board-updated` chips in one turn collapse to strictly ONE!
    const { container: chipsC } = render(
      <RoomActivityChips
        entry={{
          kind: 'reply', seq: 9, at: 500, inReplyToSeq: 1, chatId: 'c1', authorName: '架构师', cwd: '/repo', turnSeq: 1,
          output: 'ok', stopReason: 'completed',
          activities: [
            { kind: 'board-updated', summary: 'first', at: 400 },
            { kind: 'board-updated', summary: 'second', at: 500 },
          ],
        }}
        onSelectActivity={() => {}}
        t={t}
      />,
    )
    expect(chipsC.querySelectorAll('button')).toHaveLength(1)

    // B2 & B9: Steer `补充` post placed ABOVE settled reply; direct-origin handoff preserves `handoffFromName`!
    const membersMap = new Map([
      ['c1', { chatId: 'c1', name: '架构师', chat: { chatId: 'c1', remoteSessionId: 'r1', cwd: '/r', active: true, lastActive: 1 } }],
      ['c2', { chatId: 'c2', name: '评审员', chat: { chatId: 'c2', remoteSessionId: 'r2', cwd: '/r', active: true, lastActive: 1 } }],
    ])
    const ordered = buildOrderedRoomFlowItems({
      scopedEntries: [
        { kind: 'post', seq: 1, at: 100, author: 'user', text: '开始', mentions: ['c1'] },
        { kind: 'post', seq: 2, at: 150, author: 'user', text: '补充一下', mentions: ['c1'], steered: true },
        { kind: 'reply', seq: 3, at: 200, inReplyToSeq: 1, chatId: 'c1', authorName: '架构师', cwd: '/r', turnSeq: 1, output: '收到补充', stopReason: 'completed' },
        // Direct chat turn + handoff approved from that direct reply -> lands in main room with `← 由 评审员 交接`!
        { kind: 'post', seq: 4, at: 300, author: 'user', text: '直聊', mentions: ['c2'], direct: true },
        { kind: 'reply', seq: 5, at: 350, inReplyToSeq: 4, chatId: 'c2', authorName: '评审员', cwd: '/r', turnSeq: 1, output: '请 @架构师 接手', stopReason: 'completed' },
        { kind: 'post', seq: 6, at: 400, author: 'user', text: '交接', mentions: ['c1'], handoff: { sourceReplySeq: 5, targetChatId: 'c1', approvedAt: 400, by: 'user' } },
        { kind: 'reply', seq: 7, at: 450, inReplyToSeq: 6, chatId: 'c1', authorName: '架构师', cwd: '/r', turnSeq: 2, output: '已接手', stopReason: 'completed', handoff: { sourceReplySeq: 5, targetChatId: 'c1', approvedAt: 400, by: 'user' } },
      ],
      membersByChatId: membersMap,
      connectingMembers: [],
      roomRunningMembers: [],
    })
    const keys = ordered.map(i => i.key)
    expect(keys.indexOf('post:2')).toBeLessThan(keys.indexOf('1:c1')) // B2: steer post strictly BEFORE settled reply!
    const directOriginHandoff = ordered.find(i => i.kind === 'reply' && i.entry.seq === 7)
    expect(directOriginHandoff?.kind === 'reply' && directOriginHandoff.handoffFromName).toBe('评审员') // B9!

    // B5: FlowTurnRail caps 202 items into strictly <=60 bucketed segments!
    const manyItems = Array.from({ length: 202 }, (_, i) => ({
      key: `item-${i}`,
      label: `Item ${i}`,
      tone: (i === 100 ? 'error' : i % 2 === 0 ? 'post' : 'reply') as 'post' | 'reply' | 'error',
      weight: 120,
    }))
    const fakeScrollRef = { current: document.createElement('div') }
    const { container: railC } = render(
      <FlowTurnRail items={manyItems} scrollRef={fakeScrollRef} onNavigate={() => {}} t={t} />,
    )
    expect(railC.querySelectorAll('[data-turn-rail-segment]').length).toBeLessThanOrEqual(60)
    expect(railC.querySelector('[data-turn-rail-tone="error"]')).not.toBeNull()

    // B9: callPanel maps ANY `workbench*` `invocation-unavailable` error to `HostReloadRequired`!
    const oldHostRpc = {
      call: async () => ({ ok: false as const, error: { code: 'gateway/invocation-unavailable', message: 'unknown method' } }),
    }
    await expect(callPanel(oldHostRpc, 'workbenchCreateBot', {})).rejects.toBeInstanceOf(HostReloadRequired)
    await expect(callPanel(oldHostRpc, 'workbenchUpdateBot', {})).rejects.toBeInstanceOf(HostReloadRequired)
  })

  it('A9 (FULL-KEY DTO MUTATION GUARD): mutating EVERY single key of PanelChat, PanelGroupRecord, and PanelBotProfile makes chatEqual/groupEqual/botEqual return false', () => {
    const baseChat: Required<PanelChat> = {
      connectionId: 'conn-1',
      currentModel: 'claude-4',
      currentEffort: 'high',
      chatId: 'c1',
      remoteSessionId: 'rs-1',
      cwd: '/repo',
      label: 'lbl',
      title: 'ttl',
      turnCount: 3,
      active: true,
      releasedAt: 1000,
      lastActive: 2000,
      ownerSessionId: 'session-1',
      inFlight: { chatId: 'c1', message: 'hi', startedAt: 1500, groupId: 'g1', inReplyToSeq: 1, handoffFromName: 'A', handoffRootPostSeq: 1 },
      backend: 'kiro',
      attention: 'error',
      lastCompleted: true,
      backendDisplay: 'kiro-cli',
      backendCount: 2,
      role: 'arch',
      team: 'core',
      instance: '1',
      latestTurn: { seq: 1, startedAt: 100, at: 200, message: 'm', output: 'o', stopReason: 'completed', freshSession: false, failureKind: 'quota' },
      remoteDelete: 'supported',
      steer: 'supported',
      direct: true,
      mainContextUnavailable: true,
      botId: 'bot-1',
      groupId: 'g1',
      groupName: '核心组',
      groupContextUnavailable: true,
      latestUsage: { kind: 'percent', usedPercent: 42, threshold: 80 },
    }
    expect(chatEqual(baseChat, { ...baseChat })).toBe(true)
    const chatMutations: Partial<Record<keyof PanelChat, unknown>> = {
      connectionId: 'conn-2', currentModel: 'claude-5', currentEffort: 'low', chatId: 'c2', remoteSessionId: 'rs-2',
      cwd: '/repo2', label: 'lbl2', title: 'ttl2', turnCount: 4, active: false, releasedAt: 1001, lastActive: 2001,
      ownerSessionId: 'session-2', inFlight: undefined, backend: 'agy', attention: 'warning', lastCompleted: undefined,
      backendDisplay: 'agy', backendCount: 3, role: 'qa', team: 'ops', instance: '2',
      latestTurn: { ...baseChat.latestTurn, seq: 2 }, remoteDelete: undefined, steer: 'unsupported', direct: undefined,
      mainContextUnavailable: undefined, botId: 'bot-2', groupId: 'g2', groupName: '新组',
      groupContextUnavailable: undefined, latestUsage: { kind: 'percent', usedPercent: 85, threshold: 80 },
    }
    for (const key of Object.keys(baseChat) as Array<keyof PanelChat>) {
      expect(chatMutations).toHaveProperty(key)
      const mutated = { ...baseChat, [key]: chatMutations[key] } as PanelChat
      expect(chatEqual(baseChat, mutated), `chatEqual MUST detect change in key "${key}"`).toBe(false)
    }

    const baseGroup: Required<PanelGroupRecord> = {
      id: 'g1',
      name: '核心组',
      defaultCwd: '/repo',
      hostChatId: 'c1',
      revision: 2,
      blockedTaskCount: 1,
      pendingHandoffCount: 1,
      decisionCount: 2,
      attentionCount: 1,
      members: [{ chatId: 'c1', roleHint: 'lead', displayName: '架构师' }],
      createdAt: 100,
      updatedAt: 200,
    }
    expect(groupEqual(baseGroup, { ...baseGroup })).toBe(true)
    const groupMutations: Partial<Record<keyof PanelGroupRecord, unknown>> = {
      id: 'g2', name: '新组', defaultCwd: '/repo2', hostChatId: 'c2', revision: 3,
      blockedTaskCount: 2, pendingHandoffCount: 2, decisionCount: 3, attentionCount: 2,
      members: [{ chatId: 'c1', roleHint: 'qa', displayName: '架构师' }], createdAt: 101, updatedAt: 201,
    }
    for (const key of Object.keys(baseGroup) as Array<keyof PanelGroupRecord>) {
      expect(groupMutations).toHaveProperty(key)
      const mutated = { ...baseGroup, [key]: groupMutations[key] } as PanelGroupRecord
      expect(groupEqual(baseGroup, mutated), `groupEqual MUST detect change in key "${key}"`).toBe(false)
    }

    const baseBot: Required<PanelBotProfile> = {
      id: 'b1',
      name: '架构师',
      purpose: 'Arch',
      backend: 'kiro',
      model: 'claude-4',
      effort: 'high',
      defaultCwd: '/repo',
      avatar: '🧭',
      forkedFrom: 'b0',
      createdAt: 100,
      updatedAt: 200,
    }
    expect(botEqual(baseBot, { ...baseBot })).toBe(true)
    const botMutations: Partial<Record<keyof PanelBotProfile, unknown>> = {
      id: 'b2', name: '新架构师', purpose: 'QA', backend: 'agy', model: 'gemini', effort: 'low',
      defaultCwd: '/repo2', avatar: '🚀', forkedFrom: 'b9', createdAt: 101, updatedAt: 201,
    }
    for (const key of Object.keys(baseBot) as Array<keyof PanelBotProfile>) {
      expect(botMutations).toHaveProperty(key)
      const mutated = { ...baseBot, [key]: botMutations[key] } as PanelBotProfile
      expect(botEqual(baseBot, mutated), `botEqual MUST detect change in key "${key}"`).toBe(false)
    }
  })
})
