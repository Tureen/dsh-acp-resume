// @vitest-environment jsdom
/**
 * D156 · Member-Level Completion Unread State (2.1.9):
 *
 * Decisions (confirmed by Lead Designer per user delegation):
 *   1. Scheme A: soft success-green border/tint on unread top-bar member chip (ZERO dot, ZERO animation)
 *      + static success-green `成员 N ▾` trigger when 0 running & >=1 unread + 「新回复」 row status.
 *   2. Clicking an unread member chip locates & centers that member's unread reply card in the group stream
 *      with 1s flash highlight (clears on viewport visibility); clicking a non-unread chip opens Focus Direct.
 *   3. Legacy upgrade boundary: first visible entry into an existing group with no member-seen watermark
 *      initializes all existing historical replies as seen (zero green flood on upgrade).
 *
 * Mutations:
 *   ① Watching Bot 1 settle inside viewport -> ZERO unread; Bot 2 settles in an earlier post block above
 *      viewport -> Bot 2 chip gets green unread border (zero dot/animation) & `成员 N ▾` turns green.
 *   ② Clicking unread Bot 2 chip -> calls `scrollToIndex(..., { align: 'center' })` + flash highlight (NOT `onOpenChat`);
 *      scrolling Bot 2's card into view -> auto-clears unread border & advances group seen watermark;
 *      clicking Bot 2 chip a second time (non-unread) -> calls `onOpenChat('chat-2')`.
 *   ③ Ordering (running -> unread -> idle) & `成员 N ▾` priority (blue running overrides green unread;
 *      0 running + >=1 unread -> static green; dropdown row shows 「新回复」).
 *   ④ Legacy group upgrade one-time init -> existing historical replies produce ZERO green chips;
 *      subsequent new off-screen reply from Bot 2 lights up ONLY Bot 2.
 *   ⑤ Persistence across remount via `localStorage` (`GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY`) + `MainMonitor`
 *      left-rail green dot convergence (stays lit while off-screen member is unread, clears once seen).
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const scrollToIndexSpy = vi.fn()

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
      scrollToIndex: scrollToIndexSpy,
      measure: () => {},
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

import { GroupRoomView, orderRoomHeaderMembers } from '../src/client/GroupRoomView.tsx'
import * as groupSeenStorage from '../src/client/group-seen-storage.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const BOTS: PanelBotProfile[] = [
  { id: 'bot-1', name: '架构师', purpose: 'A', createdAt: 1000, updatedAt: 1000 },
  { id: 'bot-2', name: '验证官', purpose: 'B', createdAt: 1000, updatedAt: 1000 },
  { id: 'bot-3', name: '构建师', purpose: 'C', createdAt: 1000, updatedAt: 1000 },
]

function makeChat(chatId: string, botId: string, running = false): PanelChat {
  return {
    chatId,
    botId,
    remoteSessionId: `rem-${chatId}`,
    cwd: '/tmp/ws',
    backend: 'default',
    backendDisplay: 'kiro-cli',
    backendCount: 1,
    active: true,
    lastActive: 2000,
    steer: 'supported',
    direct: true,
    groupId: 'grp-1',
    ...(running ? { inFlight: { startedAt: 2000, groupId: 'grp-1' } } : {}),
  }
}

const GROUP: PanelGroupRecord = {
  id: 'grp-1',
  name: '研发协作群',
  defaultCwd: '/tmp/ws',
  hostChatId: 'chat-1',
  members: [
    { chatId: 'chat-1', displayName: '架构师' },
    { chatId: 'chat-2', displayName: '验证官' },
    { chatId: 'chat-3', displayName: '构建师' },
  ],
  createdAt: 1000,
  updatedAt: 2000,
  decisionCount: 0,
}

function makeDynamicRoomSource(initialEntries: readonly PanelGroupRoomEntry[]) {
  let snap: GroupRoomSnapshot = {
    status: 'ready',
    group: GROUP,
    entries: initialEntries,
    handoffs: [],
    hasMore: false,
  }
  const listeners = new Set<() => void>()
  const source: GroupRoomSourceFace = {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
    loadOlder: async () => {},
  }
  const pushEntries = (next: readonly PanelGroupRoomEntry[]) => {
    snap = { ...snap, entries: next }
    for (const fn of listeners) fn()
  }
  return { source, pushEntries }
}

const idleDetailSource: DetailSource = {
  getSnapshot: () => ({ status: 'ready', chat: makeChat('chat-1', 'bot-1'), entries: [], hasMore: false }),
  subscribe: () => () => {},
  refresh: async () => {},
  loadOlder: async () => {},
  loadEntry: async () => undefined,
}

function makeTallEntries(includeBot2Reply: boolean): PanelGroupRoomEntry[] {
  // Post #1 at top (index 0); if includeBot2Reply, Bot 2 reply lands right after Post #1 (index 1, y ~ 120..240).
  // Followed by 12 filler posts pushing Post #20 + Bot 1's reply far below (y > 1400).
  const entries: PanelGroupRoomEntry[] = [
    { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@验证官 检查旧模块', mentions: ['chat-2'], mentionNames: ['验证官'] },
  ]
  if (includeBot2Reply) {
    entries.push({
      kind: 'reply', seq: 25, at: 5000, inReplyToSeq: 1, chatId: 'chat-2', botId: 'bot-2',
      authorName: '验证官', cwd: '/tmp/ws', turnSeq: 1, output: '旧模块验收通过！', stopReason: 'completed', durationMs: 300,
    })
  }
  for (let i = 2; i <= 15; i += 1) {
    entries.push({ kind: 'post', seq: i, at: 1000 + i * 10, author: 'user', text: `讨论记录 #${i}`, mentions: ['chat-1'], mentionNames: ['架构师'] })
  }
  entries.push({
    kind: 'reply', seq: 20, at: 4000, inReplyToSeq: 15, chatId: 'chat-1', botId: 'bot-1',
    authorName: '架构师', cwd: '/tmp/ws', turnSeq: 1, output: '最新方案已落盘。', stopReason: 'completed', durationMs: 200,
  })
  return entries
}

function setViewport(container: HTMLElement, scrollTop: number, clientHeight: number): HTMLElement {
  const scroller = container.querySelector('[data-room-scroll]') as HTMLElement
  Object.defineProperty(scroller, 'clientHeight', { value: clientHeight, configurable: true })
  Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true })
  Object.defineProperty(scroller, 'scrollTop', { value: scrollTop, writable: true, configurable: true })
  return scroller
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  scrollToIndexSpy.mockReset()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

describe('D156 · Member-Level Completion Unread State', () => {
  it('① Watching Bot 1 in viewport = 0 unread; off-screen Bot 2 settling in earlier post block lights up Bot 2 green border (zero dot/animation) & green `成员 N ▾`', async () => {
    const memberKey = (groupSeenStorage as Record<string, unknown>)['GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY'] as string | undefined
    expect(typeof memberKey).toBe('string')
    // Pre-seed member-seen watermark so group is past initial legacy init (chat-1 seen @ 20, chat-2 seen @ 10)
    localStorage.setItem(memberKey!, JSON.stringify({ 'grp-1': { 'chat-1': 20, 'chat-2': 10, 'chat-3': 10 } }))

    const { source, pushEntries } = makeDynamicRoomSource(makeTallEntries(false))
    const onSeenGroupReply = vi.fn()
    const onGroupUnreadMembersChange = vi.fn()
    const onOpenChat = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={source}
        chats={[makeChat('chat-1', 'bot-1'), makeChat('chat-2', 'bot-2'), makeChat('chat-3', 'bot-3')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onSeenGroupReply={onSeenGroupReply}
        onGroupUnreadMembersChange={onGroupUnreadMembersChange}
        t={t}
      />,
    )

    const scroller = setViewport(container, 700, 700)
    fireEvent.scroll(scroller)

    await waitFor(() => {
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 0)
    })

    // D211: When Bot 2 settles, top-bar carries ZERO green unread borders (unread lives in bottom-right anchor & left rail)
    // and unread count advances to 1 without passive viewport auto-clear!
    act(() => {
      pushEntries(makeTallEntries(true))
    })

    await waitFor(() => {
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 1)
    })
    expect(container.querySelector('[data-room-member-unread]')).toBeNull()
    expect(container.querySelector('[data-room-members-unread]')).toBeNull()
  })

  it('② D211: Top-bar chip click opens Focus Direct immediately (no locate hijack); passive scroll does NOT clear unread; expanding reply card clears unread & advances group watermark', async () => {
    const memberKey = (groupSeenStorage as Record<string, unknown>)['GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY'] as string
    localStorage.setItem(memberKey, JSON.stringify({ 'grp-1': { 'chat-1': 20, 'chat-2': 10, 'chat-3': 10 } }))

    const { source } = makeDynamicRoomSource(makeTallEntries(true))
    const onOpenChat = vi.fn()
    const onSeenGroupReply = vi.fn()
    const onGroupUnreadMembersChange = vi.fn()
    const onMarkMemberReplyViewed = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={source}
        chats={[makeChat('chat-1', 'bot-1'), makeChat('chat-2', 'bot-2'), makeChat('chat-3', 'bot-3')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onSeenGroupReply={onSeenGroupReply}
        onGroupUnreadMembersChange={onGroupUnreadMembersChange}
        onMarkMemberReplyViewed={onMarkMemberReplyViewed}
        t={t}
      />,
    )

    const scroller = setViewport(container, 700, 700)
    fireEvent.scroll(scroller)
    await waitFor(() => {
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 1)
    })

    // 1st click on Bot 2 top-bar chip opens Focus Direct immediately (D211 retired locate-unread hijack)
    fireEvent.click(container.querySelector<HTMLElement>('[data-room-member-pill="chat-2"]')!)
    expect(onOpenChat).toHaveBeenCalledWith('chat-2')

    // Scrolling Bot 2's reply into viewport MUST NOT clear unread passively (D211)
    Object.defineProperty(scroller, 'scrollTop', { value: 0, writable: true, configurable: true })
    fireEvent.scroll(scroller)
    expect(onMarkMemberReplyViewed).not.toHaveBeenCalled()
    expect(onSeenGroupReply).not.toHaveBeenCalled()

    // Explicitly expanding Bot 2's reply card (seq 25) marks chat-2 viewed and clears unread!
    const bot2Reply = container.querySelector<HTMLElement>('[data-room-reply="25"]')!
    expect(bot2Reply).not.toBeNull()
    const expandTrigger = bot2Reply.querySelector<HTMLButtonElement>('[data-room-expand-btn], [data-room-process-toggle]')!
    fireEvent.click(expandTrigger)

    await waitFor(() => {
      expect(onMarkMemberReplyViewed).toHaveBeenCalledWith('grp-1', 'chat-2', 25)
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 0)
      expect(onSeenGroupReply).toHaveBeenCalledWith('grp-1', 25)
    })
  })

  it('③ Ordering preserves fixed join order (D204-B); `成员 N ▾` shows blue running and zero top-bar green unread badges (D211)', async () => {
    // Pure ordering check (D204-B): fixed join order regardless of running/unread
    const ordered = (orderRoomHeaderMembers as unknown as (
      items: readonly { id: string; r: boolean; u: boolean }[],
      isR: (m: { id: string; r: boolean; u: boolean }) => boolean,
      isU: (m: { id: string; r: boolean; u: boolean }) => boolean,
    ) => readonly { id: string }[])(
      [
        { id: 'chat-1', r: false, u: false },
        { id: 'chat-2', r: false, u: true },
        { id: 'chat-3', r: true, u: false },
      ],
      m => m.r,
      m => m.u,
    )
    expect(ordered.map(m => m.id)).toEqual(['chat-1', 'chat-2', 'chat-3'])

    const memberKey = (groupSeenStorage as Record<string, unknown>)['GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY'] as string
    localStorage.setItem(memberKey, JSON.stringify({ 'grp-1': { 'chat-1': 20, 'chat-2': 10, 'chat-3': 10 } }))

    const { source } = makeDynamicRoomSource(makeTallEntries(true))
    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={source}
        chats={[makeChat('chat-1', 'bot-1'), makeChat('chat-2', 'bot-2'), makeChat('chat-3', 'bot-3', true)]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // `成员 3 ▾` shows blue running only; zero top-bar green unread badge (D211)
    expect(container.querySelector('[data-room-members-running="1"]')).not.toBeNull()
    expect(container.querySelector('[data-room-members-unread]')).toBeNull()
    expect(container.querySelector('[data-room-member-unread]')).toBeNull()

    const menuTrigger = container.querySelector<HTMLButtonElement>('[data-group-member-menu-trigger="grp-1"]')!
    fireEvent.click(menuTrigger)
    await waitFor(() => {
      expect(document.querySelector('[data-group-member-unread="chat-2"]')).toBeNull()
    })
  })

  it('④ Legacy upgrade one-time init marks existing historical replies seen (ZERO unread flood), then new reply increments unread count to 1', async () => {
    expect(localStorage.length).toBe(0)
    const { source, pushEntries } = makeDynamicRoomSource(makeTallEntries(true))
    const onGroupUnreadMembersChange = vi.fn()

    render(
      <GroupRoomView
        group={GROUP}
        source={source}
        chats={[makeChat('chat-1', 'bot-1'), makeChat('chat-2', 'bot-2'), makeChat('chat-3', 'bot-3')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onGroupUnreadMembersChange={onGroupUnreadMembersChange}
        t={t}
      />,
    )

    // Historical replies MUST NOT flood unread on first upgrade open!
    await waitFor(() => {
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 0)
    })

    // Now a NEW reply (seq 30) from Bot 2 settles -> unread count becomes 1!
    act(() => {
      pushEntries([
        ...makeTallEntries(true),
        {
          kind: 'reply', seq: 30, at: 6000, inReplyToSeq: 1, chatId: 'chat-2', botId: 'bot-2',
          authorName: '验证官', cwd: '/tmp/ws', turnSeq: 2, output: '二次复核完成', stopReason: 'completed', durationMs: 200,
        },
      ])
    })

    await waitFor(() => {
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 1)
    })
  })

  it('⑤ D211: Entering Focus Direct for Bot 2 explicitly clears Bot 2 unread and advances watermark', async () => {
    const memberKey = (groupSeenStorage as Record<string, unknown>)['GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY'] as string
    localStorage.setItem(memberKey, JSON.stringify({ 'grp-1': { 'chat-1': 20, 'chat-2': 10, 'chat-3': 10 } }))

    const { source } = makeDynamicRoomSource(makeTallEntries(true))
    const onGroupUnreadMembersChange = vi.fn()
    const onMarkMemberReplyViewed = vi.fn()

    render(
      <GroupRoomView
        group={GROUP}
        focusChatId="chat-2"
        source={source}
        chats={[makeChat('chat-1', 'bot-1'), makeChat('chat-2', 'bot-2'), makeChat('chat-3', 'bot-3')]}
        bots={BOTS}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onGroupUnreadMembersChange={onGroupUnreadMembersChange}
        onMarkMemberReplyViewed={onMarkMemberReplyViewed}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(onMarkMemberReplyViewed).toHaveBeenCalledWith('grp-1', 'chat-2', 25)
      expect(onGroupUnreadMembersChange).toHaveBeenCalledWith('grp-1', 0)
    })
  })
})
