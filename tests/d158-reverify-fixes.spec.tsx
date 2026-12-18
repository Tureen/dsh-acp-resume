// @vitest-environment jsdom
/**
 * D158 Reverify Fixes — Mutation-Guarded Regression Suite:
 * ① Legacy group watermark race: `group-seen-seq=18` + 甲 seq 20 off-screen -> group watermark MUST NOT race to 60 during `loading`; 甲 MUST light up green.
 * ② Unread member prevents group-seen advancement + left-rail green dot merges member unread.
 * ③ Full refresh consistency: leaving group & reloading MainMonitor keeps left-rail green dot in lockstep with member unread chip.
 * ④ 40% visibility threshold & exclusive DOM-rect priority: 39% visible = NOT seen (even if virtualizer estimate says visible), 40% visible = seen.
 * ⑤ RAF recheck after programmatic `scrollToIndex` + 300ms dwell threshold (fast scroll flick < 300ms stays unread; >= 300ms clears).
 * ⑥ Real child-process ACP wire-frame verification for D157 (`prompt-handoff` sends `[text, image, resource]` in one `session/prompt`; `_session/steer` fails closed with zero wire frame).
 * ⑦ Style & state guards: `成员 N ▾` green color/border, Focus Direct marks seen, running member never unread.
 * ⑧ Multi-mention partial attachment steer: `@AgyBot @KiroBot` with file -> `AgyBot` receives steer with file, `KiroBot` skipped with truthful notice instead of rejecting the entire post.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeSpawn } from './helpers/node-spawn.ts'

const scrollToIndexSpy = vi.fn()
const mockMeasurementsByIndex = new Map<number, { readonly index: number; readonly start: number; readonly size: number }>()
let mockDelayVirtualWindowUntilRaf = false
let mockVirtualWindowReady = true

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: {
    count: number
    estimateSize: (index: number) => number
    getItemKey?: (index: number) => string | number
  }) => {
    const buildItems = () => {
      const items = []
      let start = 0
      for (let i = 0; i < opts.count; i += 1) {
        const override = mockMeasurementsByIndex.get(i)
        const size = override ? override.size : opts.estimateSize(i)
        const itemStart = override ? override.start : start
        const key = opts.getItemKey ? opts.getItemKey(i) : i
        items.push({ index: i, key, start: itemStart, size, end: itemStart + size })
        start = itemStart + size
      }
      return items
    }
    const items = buildItems()
    const totalSize = items.length > 0 ? items[items.length - 1]!.end : 0
    return {
      getVirtualItems: () => (mockDelayVirtualWindowUntilRaf && !mockVirtualWindowReady ? items.slice(0, 1) : items),
      getTotalSize: () => totalSize,
      measureElement: () => {},
      scrollElement: {},
      measurementsCache: items,
      scrollToIndex: (index: number, options?: unknown) => {
        scrollToIndexSpy(index, options)
      },
    }
  },
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children }: { open: boolean; title: string; children?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@deepseek-ai/dsh-client-ui-session-panel/client', () => ({
  SessionPanelRunningOrb: () => <span data-running-orb="" />,
}))

import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import {
  GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY,
  GROUP_SEEN_SEQ_STORAGE_KEY,
  readGroupSeenSeqs,
} from '../src/client/group-seen-storage.ts'
import { openAcpConnection } from '../src/connection.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpContentBlock } from '../src/connection.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const BOTS: readonly PanelBotProfile[] = [
  { id: 'bot-a', name: '甲', purpose: '研发', backend: 'kiro', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
  { id: 'bot-b', name: '乙', purpose: '架构', backend: 'agy', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
  { id: 'bot-c', name: '丙', purpose: '验证', backend: 'kiro', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
]

function makeChat(chatId: string, botId: string, extra?: Partial<PanelChat>): PanelChat {
  return {
    chatId,
    botId,
    groupId: 'grp-1',
    cwd: '/tmp/ws',
    label: botId,
    backend: 'kiro',
    backendDisplay: 'Kiro CLI',
    active: true,
    turnCount: 1,
    createdAt: 1000,
    lastActive: 2000,
    direct: true,
    ...extra,
  }
}

const GROUP_1: PanelGroupRecord = {
  id: 'grp-1',
  name: '复验群',
  defaultCwd: '/tmp/ws',
  hostChatId: 'chat-a',
  members: [
    { chatId: 'chat-a', displayName: '甲' },
    { chatId: 'chat-b', displayName: '乙' },
    { chatId: 'chat-c', displayName: '丙' },
  ],
  latestReplySeq: 60,
  createdAt: 1000,
  updatedAt: 2000,
}

const GROUP_2: PanelGroupRecord = {
  id: 'grp-2',
  name: '旁观群',
  defaultCwd: '/tmp/ws',
  hostChatId: 'chat-d',
  members: [{ chatId: 'chat-d', displayName: '丁' }],
  latestReplySeq: 5,
  createdAt: 1000,
  updatedAt: 2000,
}

const idleDetailSnap: DetailSnapshot = {
  status: 'ready',
  entries: [],
  total: 0,
  hasMore: false,
  loadingMore: false,
  live: undefined,
}

const idleDetailSource: DetailSource = {
  subscribe: () => () => {},
  getSnapshot: () => idleDetailSnap,
  refresh: async () => {},
  loadMore: async () => {},
  loadEntry: () => new Promise(() => {}),
}

const readyFeatSnap = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: false, workflowEnabled: false, startToolName: 'acp_chat_start' },
}
const readyFeaturesSource = {
  subscribe: () => () => {},
  getSnapshot: () => readyFeatSnap,
}

function makeRoomSource(initial: GroupRoomSnapshot): {
  readonly source: GroupRoomSourceFace
  readonly setSnapshot: (next: GroupRoomSnapshot) => void
} {
  let snap: GroupRoomSnapshot = initial
  const listeners = new Set<() => void>()
  const source: GroupRoomSourceFace = {
    subscribe: fn => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    getSnapshot: () => snap,
    refresh: async () => {},
    loadOlder: async () => {},
    markRead: () => {},
  }
  return {
    source,
    setSnapshot: next => {
      snap = next
      for (const fn of listeners) fn()
    },
  }
}

function makeLegacyEntries(): readonly PanelGroupRoomEntry[] {
  const entries: PanelGroupRoomEntry[] = [
    { kind: 'post', seq: 10, at: 1000, author: 'user', text: '@乙 @甲 先做方案', mentions: ['chat-b', 'chat-a'], mentionNames: ['乙', '甲'] },
    {
      kind: 'reply', seq: 15, at: 1500, inReplyToSeq: 10, chatId: 'chat-b', botId: 'bot-b',
      authorName: '乙', cwd: '/tmp/ws', turnSeq: 1, output: '乙的历史回复（seq 15，<= 群级水位 18，必须继承已看）', stopReason: 'completed', durationMs: 200,
    },
    {
      kind: 'reply', seq: 20, at: 2000, inReplyToSeq: 10, chatId: 'chat-a', botId: 'bot-a',
      authorName: '甲', cwd: '/tmp/ws', turnSeq: 1, output: '甲的新方案已完成（seq 20）', stopReason: 'completed', durationMs: 200,
    },
  ]
  for (let i = 1; i <= 14; i += 1) {
    entries.push({
      kind: 'post', seq: 20 + i, at: 2000 + i * 100, author: 'user',
      text: `历史占位消息 #${i}`, mentions: ['chat-c'], mentionNames: ['丙'],
    })
  }
  entries.push({
    kind: 'reply', seq: 60, at: 5000, inReplyToSeq: 34, chatId: 'chat-c', botId: 'bot-c',
    authorName: '丙', cwd: '/tmp/ws', turnSeq: 1, output: '丙的底部回复（seq 60）', stopReason: 'completed', durationMs: 200,
  })
  return entries
}

function setScrollerLayout(
  container: HTMLElement,
  opts: { scrollTop: number; clientHeight: number; rectTop?: number },
): HTMLElement {
  const scroller = container.querySelector('[data-room-scroll]') as HTMLElement
  Object.defineProperty(scroller, 'clientHeight', { value: opts.clientHeight, configurable: true })
  Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true })
  Object.defineProperty(scroller, 'scrollTop', { value: opts.scrollTop, writable: true, configurable: true })
  const top = opts.rectTop ?? 0
  scroller.getBoundingClientRect = () => ({
    top,
    bottom: top + opts.clientHeight,
    left: 0,
    right: 800,
    width: 800,
    height: opts.clientHeight,
    x: 0,
    y: top,
    toJSON: () => ({}),
  })
  return scroller
}

function mockReplyRowRect(container: HTMLElement, replySeq: number, top: number, height: number): HTMLElement {
  const replyNode = container.querySelector<HTMLElement>(`[data-room-reply="${replySeq}"]`)
  const row = replyNode?.closest<HTMLElement>('[data-virtual-key]') ?? null
  if (row === null) throw new Error(`row for reply seq ${replySeq} not found`)
  row.getBoundingClientRect = () => ({
    top,
    bottom: top + height,
    left: 0,
    right: 760,
    width: 760,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  })
  return row
}

beforeEach(() => {
  localStorage.clear()
  scrollToIndexSpy.mockReset()
  mockMeasurementsByIndex.clear()
  mockDelayVirtualWindowUntilRaf = false
  mockVirtualWindowReady = true
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  localStorage.clear()
})

describe('D158 · Reverify Mutation-Guarded Fixes', () => {
  it('① Legacy group watermark race: loading -> ready MUST NOT jump group-seen-seq from 18 to 60; 甲(seq 20) MUST light up green', async () => {
    // Pre-seed legacy group watermark = 18 (NO member-seen watermark yet)
    localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': 18 }))

    const { source, setSnapshot } = makeRoomSource({
      status: 'loading',
      entries: [],
      hasOlder: false,
      loadingOlder: false,
    })
    const seenCalls: Array<{ groupId: string; seq: number }> = []

    const { container } = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[makeChat('chat-a', 'bot-a'), makeChat('chat-b', 'bot-b'), makeChat('chat-c', 'bot-c')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onSeenGroupReply={(groupId, seq) => {
          seenCalls.push({ groupId, seq })
          const prev = readGroupSeenSeqs()
          localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ ...prev, [groupId]: Math.max(prev[groupId] ?? 0, seq) }))
        }}
        t={t}
      />,
    )

    // During `loading`: group-seen-seq MUST NOT advance to 60!
    await act(async () => {
      await Promise.resolve()
    })
    expect(readGroupSeenSeqs()['grp-1']).toBe(18)
    expect(seenCalls).toHaveLength(0)

    // Now room data finishes loading (`ready`), user lands at bottom (scrollTop=700, clientHeight=700; 甲 at index 1 ~ y=64..188 is OFF-SCREEN!)
    setScrollerLayout(container, { scrollTop: 700, clientHeight: 700 })
    act(() => {
      setSnapshot({
        status: 'ready',
        entries: makeLegacyEntries(),
        hasOlder: false,
        loadingOlder: false,
      })
    })

    // 甲 (seq 20 > 18, off-screen) MUST light up green!
    // 乙 (seq 15 <= 18, off-screen) MUST inherit legacy watermark 18 and NOT light up green (D160 weakest #1)!
    // Group watermark MUST STAY 18 (NOT 60)!
    await waitFor(() => {
      expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()
    })
    expect(container.querySelector('[data-room-member-unread="chat-b"]')).toBeNull()
    expect(readGroupSeenSeqs()['grp-1']).toBe(18)
    expect(seenCalls).toHaveLength(0)

    // Also verify `成员 3 ▾` green styling (D158 weakest #3 style check)
    const menuTrigger = container.querySelector<HTMLElement>('[data-room-members-unread]')
    expect(menuTrigger).not.toBeNull()
    expect(Number(menuTrigger!.getAttribute('data-room-members-unread'))).toBeGreaterThanOrEqual(1)
    expect(menuTrigger!.style.color).toContain('--dsw-alias-state-success-primary')
    expect(menuTrigger!.style.border).toContain('--dsw-alias-state-success-primary')
  })

  it('②③ Unread member blocks group-seen advancement + full page refresh keeps left-rail green dot in lockstep with chip', async () => {
    localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': 30 }))
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10, 'chat-c': 60 } }))

    const chatsList: readonly PanelChat[] = [
      makeChat('chat-a', 'bot-a'),
      makeChat('chat-b', 'bot-b'),
      makeChat('chat-c', 'bot-c'),
      makeChat('chat-d', 'bot-d', { groupId: 'grp-2', label: '丁' }),
    ]
    const allBots: readonly PanelBotProfile[] = [
      ...BOTS,
      { id: 'bot-d', name: '丁', purpose: '旁观', backend: 'kiro', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]

    const chatsSnap = { status: 'ready' as const, chats: chatsList, error: undefined }
    const wbSnap = { status: 'ready' as const, bots: allBots, groups: [GROUP_1, GROUP_2], error: undefined }
    const wbActions = {
      start: vi.fn(),
      send: vi.fn(),
      steer: vi.fn(),
      close: vi.fn(),
      purge: vi.fn(),
      settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
      postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
    }

    const makeMainProps = (room1Initial: GroupRoomSnapshot) => {
      const room1 = makeRoomSource(room1Initial)
      const room2 = makeRoomSource({
        status: 'ready',
        entries: [
          { kind: 'post', seq: 1, at: 1000, author: 'user', text: 'hi', mentions: ['chat-d'], mentionNames: ['丁'] },
          { kind: 'reply', seq: 5, at: 2000, inReplyToSeq: 1, chatId: 'chat-d', botId: 'bot-d', authorName: '丁', cwd: '/tmp/ws', turnSeq: 1, output: 'ok', stopReason: 'completed', durationMs: 100 },
        ],
        hasOlder: false,
        loadingOlder: false,
      })
      const wbSource: WorkbenchStateSourceFace = {
        subscribe: () => () => {},
        getSnapshot: () => wbSnap,
        refresh: async () => {},
      }
      const groupRoomSourceFor = (id: string) => (id === 'grp-1' ? room1.source : room2.source)
      return { wbSource, groupRoomSourceFor, room1 }
    }

    // Mount 1: select grp-1 while loading -> ready
    localStorage.setItem('dsh-acp-resume:workbench-selection:v1', JSON.stringify({ kind: 'group', groupId: 'grp-1' }))
    const mount1 = makeMainProps({ status: 'loading', entries: [], hasOlder: false, loadingOlder: false })
    const r1 = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={mount1.wbSource}
        groupRoomSourceFor={mount1.groupRoomSourceFor}
        sourceFor={() => idleDetailSource}
        workbench={wbActions}
        tabVisible
        t={t}
      />,
    )

    // Group watermark stays 30 during loading
    await act(async () => { await Promise.resolve() })
    expect(readGroupSeenSeqs()['grp-1']).toBe(30)

    // Finish loading grp-1 with 甲(seq 20) off-screen
    const scroller1 = r1.container.querySelector('[data-room-scroll]') as HTMLElement
    expect(scroller1).not.toBeNull()
    setScrollerLayout(r1.container, { scrollTop: 700, clientHeight: 700 })
    act(() => {
      mount1.room1.setSnapshot({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })
    })

    // Both chip and left-rail green dot are LIT; group-seen-seq STILL 30 (did NOT jump to 60!)
    await waitFor(() => {
      expect(r1.container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()
      expect(r1.container.querySelector('[data-group-unread-dot="grp-1"]')).not.toBeNull()
    })
    expect(readGroupSeenSeqs()['grp-1']).toBe(30)

    // Switch to grp-2, then simulate FULL PAGE REFRESH (unmount & remount MainMonitor on grp-2!)
    fireEvent.click(r1.container.querySelector('[data-group-row="grp-2"]')!)
    await waitFor(() => {
      expect(r1.container.querySelector('[data-group-unread-dot="grp-1"]')).not.toBeNull()
    })
    r1.unmount()

    // Mount 2 (post-refresh, starting on grp-2; grp-1 NOT yet mounted!)
    const mount2 = makeMainProps({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })
    const r2 = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={mount2.wbSource}
        groupRoomSourceFor={mount2.groupRoomSourceFor}
        sourceFor={() => idleDetailSource}
        workbench={wbActions}
        tabVisible
        t={t}
      />,
    )

    // Left-rail green dot for grp-1 MUST STILL BE LIT after refresh!
    await waitFor(() => {
      expect(r2.container.querySelector('[data-group-unread-dot="grp-1"]')).not.toBeNull()
    })

    // Even if an older buggy build had already pushed group-seen-seq to 60, persisted unreadMembersByGroup keeps left-rail green dot in lockstep!
    r2.unmount()
    localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': 60 }))
    const mount3 = makeMainProps({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })
    const r3 = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={mount3.wbSource}
        groupRoomSourceFor={mount3.groupRoomSourceFor}
        sourceFor={() => idleDetailSource}
        workbench={wbActions}
        tabVisible
        t={t}
      />,
    )
    await waitFor(() => {
      expect(r3.container.querySelector('[data-group-unread-dot="grp-1"]')).not.toBeNull()
    })
  })

  it('④ 40% visibility threshold & exclusive DOM-rect priority: 39% visible stays unread even if measurementsCache says visible; 40% visible clears after dwell', async () => {
    vi.useFakeTimers()
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10, 'chat-c': 60 } }))

    // Virtualizer estimate CLAIMS index 1 (甲 reply:20) is at y=100..200 (100% visible at scrollTop=0)
    mockMeasurementsByIndex.set(1, { index: 1, start: 100, size: 100 })
    const { source } = makeRoomSource({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })

    const { container } = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[makeChat('chat-a', 'bot-a'), makeChat('chat-b', 'bot-b'), makeChat('chat-c', 'bot-c')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Real DOM layout: viewport height 500px; 甲 row height 100px positioned at top=-61px -> ONLY 39px (39%) visible!
    const scroller = setScrollerLayout(container, { scrollTop: 0, clientHeight: 500, rectTop: 0 })
    mockReplyRowRect(container, 20, -61, 100)

    act(() => {
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(600)
    })

    // 39% < 40%, AND DOM rect MUST override the optimistic virtualizer estimate -> STILL UNREAD!
    expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()

    // Move 1px down so top=-60px -> 40px visible = 40% >= 40%!
    mockReplyRowRect(container, 20, -60, 100)
    act(() => {
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(350)
    })

    // Now >= 40% and dwelled >= 300ms -> CLEARED!
    expect(container.querySelector('[data-room-member-unread="chat-a"]')).toBeNull()
  })

  it('⑤ RAF recheck after click-jump + 300ms dwell rejects fast scroll flicks (<300ms) and clears after >=300ms', async () => {
    vi.useFakeTimers()
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10, 'chat-c': 60 } }))

    const { source } = makeRoomSource({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })
    const { container } = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[makeChat('chat-a', 'bot-a'), makeChat('chat-b', 'bot-b'), makeChat('chat-c', 'bot-c')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const scroller = setScrollerLayout(container, { scrollTop: 800, clientHeight: 500, rectTop: 0 })
    mockReplyRowRect(container, 20, -400, 100) // off-screen above
    act(() => {
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(400)
    })
    expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()

    // Part A: Fast scroll flick — card enters viewport (100% visible) at t=0, leaves at t=120ms (<300ms) -> MUST STAY UNREAD!
    mockReplyRowRect(container, 20, 150, 100)
    act(() => {
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(120)
    })
    expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()
    mockReplyRowRect(container, 20, 700, 100) // flicked past bottom
    act(() => {
      fireEvent.scroll(scroller)
      vi.advanceTimersByTime(500)
    })
    expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()

    // Part B: Click unread chip when DOM row ONLY enters viewport on the RAF frame (NOT synchronously during scrollToIndex!)
    const rafQueue: FrameRequestCallback[] = []
    const origRaf = window.requestAnimationFrame
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    }) as typeof window.requestAnimationFrame

    try {
      scrollToIndexSpy.mockImplementationOnce(() => {
        // Synchronously card is STILL off-screen (virtualizer hasn't committed yet!)
        mockReplyRowRect(container, 20, -400, 100)
      })
      fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-member-pill="chat-a"]')!)
      expect(scrollToIndexSpy).toHaveBeenCalledWith(2, { align: 'center' })
      // Before RAF runs, card is still off-screen -> still unread
      expect(container.querySelector('[data-room-member-unread="chat-a"]')).not.toBeNull()

      // Now virtualizer commits on the RAF frame and moves row into center of viewport!
      mockReplyRowRect(container, 20, 200, 100)
      expect(rafQueue.length).toBeGreaterThan(0)
      act(() => {
        while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
      })
      // After RAF schedules dwell, advancing >=300ms MUST clear unread!
      act(() => {
        vi.advanceTimersByTime(350)
      })
      expect(container.querySelector('[data-room-member-unread="chat-a"]')).toBeNull()
    } finally {
      window.requestAnimationFrame = origRaf
    }
  })

  it('⑦ Running member never unread & Focus Direct marks focused member reply seen', async () => {
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10, 'chat-c': 60 } }))
    const { source } = makeRoomSource({ status: 'ready', entries: makeLegacyEntries(), hasOlder: false, loadingOlder: false })

    // Running chat-a MUST NOT be flagged unread even though seq 20 > 10
    const rRunning = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[
          makeChat('chat-a', 'bot-a', { inFlight: { message: 'busy', startedAt: 9000, groupId: 'grp-1' } }),
          makeChat('chat-b', 'bot-b'),
          makeChat('chat-c', 'bot-c'),
        ]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(rRunning.container.querySelector('[data-room-member-unread="chat-a"]')).toBeNull()
    rRunning.unmount()

    // Opening Focus Direct on chat-a marks chat-a's seq 20 as seen
    const rFocus = render(
      <GroupRoomView
        group={GROUP_1}
        focusChatId="chat-a"
        source={source}
        chats={[makeChat('chat-a', 'bot-a'), makeChat('chat-b', 'bot-b'), makeChat('chat-c', 'bot-c')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY) || '{}') as Record<string, Record<string, number>>
      expect(stored['grp-1']?.['chat-a']).toBe(20)
    })
    rFocus.unmount()
  })

  it('⑥ Real child-process ACP wire frames: prompt-handoff steer sends [text, image, resource] in one session/prompt; _session/steer fails closed with zero frame', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd158-wire-'))
    const serverScript = join(dir, 'mock-acp-wire.mjs')
    const logFile = join(dir, 'frames.jsonl')
    writeFileSync(serverScript, `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const logPath = ${JSON.stringify(logFile)}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = m => process.stdout.write(JSON.stringify(m) + '\\n')
let activeId = null
let activeSid = null
rl.on('line', line => {
  const t = line.trim()
  if (!t) return
  const msg = JSON.parse(t)
  const { id, method, params } = msg
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } } } })
    return
  }
  if (method === 'session/new') {
    send({ jsonrpc: '2.0', id, result: { sessionId: 'wire-sess-1' } })
    return
  }
  if (method === 'session/prompt') {
    appendFileSync(logPath, JSON.stringify({ method, id, prompt: params.prompt }) + '\\n')
    if (activeId !== null) {
      const prev = activeId
      activeId = null
      send({ jsonrpc: '2.0', id: prev, result: { stopReason: 'end_turn' } })
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'steered-ok' } } } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      return
    }
    activeId = id
    activeSid = params.sessionId
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'part1 ' } } } })
    return
  }
  if (method === '_session/steer') {
    appendFileSync(logPath, JSON.stringify({ method, id, params }) + '\\n')
    send({ jsonrpc: '2.0', id, result: { queued: true } })
    return
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
})
`, 'utf8')

    try {
      // 1) Real child process with `prompt-handoff`
      const connHandoff = await openAcpConnection({
        command: process.execPath,
        args: [serverScript],
        cwd: dir,
        env: {},
        permission: 'allow',
        spawn: nodeSpawn,
        disposeGraceMs: 500,
        disposeEofGraceMs: 250,
        steerMode: 'prompt-handoff',
      }, { mode: 'new' })
      const extraBlocks: AcpContentBlock[] = [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        { type: 'resource', resource: { uri: 'file:///tmp/design.md', mimeType: 'text/markdown', text: 'WIRE_TOKEN_158' } },
      ]
      let promptGotPart1: (() => void) | undefined
      const part1Ready = new Promise<void>(r => { promptGotPart1 = r })
      const turnPromise = connHandoff.prompt('initial task', new AbortController().signal, chunk => {
        if (chunk.includes('part1')) promptGotPart1?.()
      })
      await part1Ready

      await connHandoff.steer('附带图和文档', extraBlocks)
      const turnRes = await turnPromise
      const joined = turnRes.output.map(b => (b.type === 'text' ? b.text : '')).join('')
      expect(joined).toContain('steered-ok')
      await connHandoff.dispose()

      const frames = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { method: string; prompt?: Array<Record<string, unknown>> })
      expect(frames).toHaveLength(2)
      const steerFrame = frames[1]!
      expect(steerFrame.method).toBe('session/prompt')
      expect(steerFrame.prompt?.map(b => b.type)).toEqual(['text', 'image', 'resource'])
      expect((steerFrame.prompt?.[1] as { data?: string }).data).toBe('iVBORw0KGgo=')
      expect((steerFrame.prompt?.[2] as { resource?: { text?: string } }).resource?.text).toBe('WIRE_TOKEN_158')

      // 2) Real child process with `_session/steer` (`ext`) -> MUST fail closed and send ZERO `_session/steer` wire frame!
      const connExt = await openAcpConnection({
        command: process.execPath,
        args: [serverScript],
        cwd: dir,
        env: {},
        permission: 'allow',
        spawn: nodeSpawn,
        disposeGraceMs: 500,
        disposeEofGraceMs: 250,
        steerMode: 'ext',
      }, { mode: 'new' })
      let extReady: (() => void) | undefined
      const extPart1 = new Promise<void>(r => { extReady = r })
      const extTurn = connExt.prompt('hold', new AbortController().signal, chunk => {
        if (chunk.includes('part1')) extReady?.()
      })
      await extPart1
      await expect(connExt.steer('附带文档', [extraBlocks[1]!])).rejects.toThrow(/attachment/i)
      await connExt.dispose()
      await extTurn.catch(() => {})

      const allFrames = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { method: string })
      expect(allFrames.some(f => f.method === '_session/steer')).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('⑧ Low #1: Multi-mention `@AgyBot @KiroBot` with file when both running -> steers AgyBot with file and skips KiroBot cleanly instead of rejecting whole post', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd158-partial-'))
    const agySteerCalls: Array<{ message: string; blocks?: readonly AcpContentBlock[] }> = []
    const kiroSteerCalls: Array<{ message: string; blocks?: readonly AcpContentBlock[] }> = []
    const resolvers = new Map<string, () => void>()

    const agySpecBase = { command: 'agy', args: ['acp'] as const, env: {}, permission: 'allow' as const, spawn: nodeSpawn, disposeGraceMs: 500, disposeEofGraceMs: 250 }
    const kiroSpecBase = { command: 'kiro-cli', args: ['acp'] as const, env: {}, permission: 'allow' as const, spawn: nodeSpawn, disposeGraceMs: 500, disposeEofGraceMs: 250 }
    const pool = new AcpSessionPool({
      specBase: agySpecBase,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      backends: new Map<string, BackendSpec>([
        ['default', { name: 'default', displayLabel: 'Antigravity', description: 'Antigravity', specBase: agySpecBase, steerModeFor: () => 'prompt-handoff' }],
        ['agy', { name: 'agy', displayLabel: 'Antigravity', description: 'Antigravity', specBase: agySpecBase, steerModeFor: () => 'prompt-handoff' }],
        ['kiro', { name: 'kiro', displayLabel: 'Kiro CLI', description: 'Kiro CLI', specBase: kiroSpecBase, steerModeFor: () => 'ext' }],
      ]),
      defaultBackend: 'agy',
    })
    vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async (backend: unknown) => {
        const b = backend as BackendSpec
        const isAgy = b.name === 'agy' || b.name === 'default'
        return {
          id: isAgy ? 'conn-agy' : 'conn-kiro',
          remoteSessionId: isAgy ? 'rem-agy' : 'rem-kiro',
          processSettled: false,
          processDone: new Promise(() => {}),
          steerMode: isAgy ? 'prompt-handoff' : 'ext',
          capabilities: { promptCapabilities: { image: true, embeddedContext: true } },
          prompt: async () => new Promise(resolve => {
            resolvers.set(isAgy ? 'agy' : 'kiro', () => resolve({ stopReason: 'completed', output: [{ type: 'text', text: isAgy ? 'agy-done' : 'kiro-done' }] }))
          }),
          steer: async (message: string, extraBlocks?: readonly AcpContentBlock[]) => {
            if (isAgy) agySteerCalls.push({ message, blocks: extraBlocks })
            else kiroSteerCalls.push({ message, blocks: extraBlocks })
            return { queued: true }
          },
          cancel: async () => {},
          notifyCancel: () => {},
          dispose: async () => {},
        }
      },
    )

    try {
      const botAgy = pool.createBot({ name: 'AgyBot', purpose: '架构', backend: 'agy', defaultCwd: dir })
      const botKiro = pool.createBot({ name: 'KiroBot', purpose: '研发', backend: 'kiro', defaultCwd: dir })
      const chatAgy = await pool.startBotChat(botAgy.id)
      const chatKiro = await pool.startBotChat(botKiro.id)
      const grp = pool.createGroup({
        name: '混跑群',
        defaultCwd: dir,
        hostChatId: chatAgy.chatId,
        members: [{ chatId: chatAgy.chatId }, { chatId: chatKiro.chatId }],
      })
      const agyChatId = chatAgy.chatId
      const kiroChatId = chatKiro.chatId

      // Start both running
      await pool.postToGroupRoom(grp.id, '@AgyBot @KiroBot 开始长任务')
      await waitFor(() => {
        expect(resolvers.has('agy')).toBe(true)
        expect(resolvers.has('kiro')).toBe(true)
      })

      // Upload a file and post mentioning BOTH running Bots!
      const savedFile = pool.saveGroupFile(grp.id, {
        name: 'spec.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('PARTIAL_STEER_158', 'utf8').toString('base64'),
      })
      const res = await pool.postToGroupRoom(grp.id, '@AgyBot @KiroBot 看这份文档', {
        files: [savedFile],
      })

      // D168: AgyBot MUST be steered with the file block immediately; KiroBot MUST degrade into deferred queue (zero premature steer!)
      expect(res.steeredChatIds).toContain(agyChatId)
      expect(res.queuedChatIds).toContain(kiroChatId)
      expect(res.queued.some(q => q.chatId === kiroChatId && q.reason === 'attachment-steer-unsupported')).toBe(true)
      await waitFor(() => {
        expect(agySteerCalls).toHaveLength(1)
      })
      expect(agySteerCalls[0]!.blocks?.some(b => b.type === 'resource' && b.resource.text.includes('PARTIAL_STEER_158'))).toBe(true)
      expect(kiroSteerCalls).toHaveLength(0)
      for (const q of res.queued) pool.cancelQueuedSend(q.chatId, q.id)

      resolvers.get('agy')?.()
      resolvers.get('kiro')?.()
    } finally {
      await pool.disposeAll()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
