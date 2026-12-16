// @vitest-environment jsdom
/**
 * D135 B · Running Card Hover Actions Embedded Inside Tail Window (Zero Standalone Footer Row, 2.1.4):
 * ① Running card renders NO standalone `[data-room-running-footer]` row below `liveTailBox`;
 *    `[data-room-running-footer-actions]` is positioned `absolute` at bottom-right inside `[data-room-live-body-wrap]`
 *    with `CARD_HOVER_FOOTER_CLASS` (`acp-card-hover-reveal`) so it occupies 0px extra vertical height.
 * ② Focus Direct (`focusMode = true`) running card also embeds its overflow actions inside `[data-room-live-body-wrap]`
 *    with zero standalone footer row.
 * ③ Clicking `[data-room-open-full-chat]` invokes `onOpenChat` and stops propagation without toggling tail expansion.
 * ④ Settled reply cards retain their 2.1.2 `[data-room-reply-footer]` untouched.
 *
 * @module dsh-acp-resume/tests/d135-running-card-actions.spec
 */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: (e: React.MouseEvent) => void; icon?: ReactNode }) => (
    <button type="button" onClick={onClick} {...rest}>{icon}{children}</button>
  ),
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, children }: { title: string; children?: ReactNode }) => <div>{title}{children}</div>,
  FileTypeIcon: () => <span />,
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconArrowLeftOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconExpandOutlineRegular: () => <span data-icon="expand" />,
  IconFolderOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPaperclipOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSendOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <input {...rest} />,
  JsonTree: () => <div />,
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
  Menu: ({ open, anchor, children, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    children?: ReactNode
    items?: readonly { readonly id: string; readonly label: string }[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="" data-menu-open={open ? 'true' : undefined}>
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map(it => (
            <button key={it.id} type="button" role="menuitem" onClick={() => onSelect?.(it.id)}>{it.label}</button>
          ))}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, onSelect }: { children?: ReactNode; onSelect?: () => void }) => (
    <button type="button" role="menuitem" onClick={() => onSelect?.()}>{children}</button>
  ),
  MenuSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
  Pill: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  StateDot: () => <span />,
  Switch: () => <button type="button" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({
      index,
      key: index,
      start: index * 120,
      size: 120,
      end: (index + 1) * 120,
    })),
    getTotalSize: () => count * 120,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    scrollToOffset: () => {},
    measurementsCache: [],
  }),
}))

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { CARD_HOVER_FOOTER_CLASS } from '../src/client/panel-chrome.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSnapshot, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'
import type { GroupRoomSourceFace } from '../src/client/workbench-source.ts'

afterEach(() => {
  cleanup()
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
  const snap = { status: 'ready' as const, entries: [], truncated: false }
  return { getSnapshot: () => snap, subscribe: () => () => {}, refresh: () => {} }
}

function makeRoomSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap: GroupRoomSnapshot = { status: 'ready', group, entries, handoffs: [] }
  const domainSnap = {
    status: 'ready' as const,
    tasksRevision: 1,
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs: [],
    availability: {},
    fetchedAt: 1000,
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    domain: {
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    },
  }
}

describe('D135 B · Running card hover actions embedded inside tail box (zero standalone footer row)', () => {
  const group: PanelGroupRecord = {
    id: 'grp-b',
    name: '测试组',
    hostChatId: 'chat-a',
    members: [{ chatId: 'chat-a', botId: 'bot-a' }, { chatId: 'chat-b', botId: 'bot-b' }],
    createdAt: 1000,
    updatedAt: 1000,
  }
  const bots: readonly PanelBotProfile[] = [
    { id: 'bot-a', name: '架构师', purpose: 'A', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 },
    { id: 'bot-b', name: '构建师', purpose: 'B', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 },
  ]
  const chats: readonly PanelChat[] = [
    {
      chatId: 'chat-a', botId: 'bot-a', backend: 'mock', cwd: '/repo', title: '架构师', direct: true,
      createdAt: 1000, lastActive: 2000, turnCount: 1,
    },
    {
      chatId: 'chat-b', botId: 'bot-b', backend: 'mock', cwd: '/repo', title: '构建师', direct: true,
      createdAt: 1000, lastActive: 3000, turnCount: 0,
      inFlight: { startedAt: 2500, inReplyToSeq: 1, groupId: 'grp-b' },
    },
  ]
  const entries: readonly PanelGroupRoomEntry[] = [
    { seq: 1, kind: 'post', at: 1500, author: 'user', text: '@架构师 @构建师 检查进度', mentions: ['chat-a', 'chat-b'], mentionNames: ['架构师', '构建师'] },
    { seq: 2, kind: 'reply', at: 2000, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '架构部分已完成。', stopReason: 'completed' },
  ]

  it('Mutations ①③④: Group Room running card embeds hover actions inside live body wrapper (0px standalone footer), click opens chat without toggling expansion, and settled reply footer stays intact', () => {
    const onOpenChat = vi.fn()
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(group, entries)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ post: entries[0] as never, wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const runningCard = container.querySelector<HTMLElement>('[data-room-running-card="chat-b"]')!
    expect(runningCard).not.toBeNull()

    // ① Zero standalone footer row outside live body wrap
    expect(runningCard.querySelector('[data-room-running-footer="chat-b"]')).toBeNull()

    const bodyWrap = runningCard.querySelector<HTMLElement>('[data-room-live-body-wrap="chat-b"]')!
    expect(bodyWrap).not.toBeNull()
    expect(bodyWrap.style.position).toBe('relative')

    const actions = bodyWrap.querySelector<HTMLElement>('[data-room-running-footer-actions="chat-b"]')!
    expect(actions).not.toBeNull()
    expect(actions.classList.contains(CARD_HOVER_FOOTER_CLASS)).toBe(true)
    expect(actions.style.position).toBe('absolute')
    expect(actions.style.right).toBe('0px')

    // ③ Running card tail window holds ONLY `⋯` (NO copy, NO standalone `↗`); clicking `展开完整对话` inside `⋯` invokes onOpenChat and does NOT expand the running card
    expect(actions.querySelector('[data-room-open-full-chat]')).toBeNull()
    expect(actions.querySelector('[data-room-reply-copy]')).toBeNull()
    const moreBtn = actions.querySelector<HTMLButtonElement>('[data-room-reply-more="chat-b"]')!
    expect(moreBtn).not.toBeNull()
    fireEvent.click(moreBtn)
    const openItem = [...runningCard.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === '展开完整对话')!
    expect(openItem).not.toBeNull()
    fireEvent.click(openItem)
    expect(onOpenChat).toHaveBeenCalledWith('chat-b')
    expect(runningCard.querySelector('[data-room-live-expanded="chat-b"]')).toBeNull()

    // ④ Settled reply card ALSO embeds actions inside body wrap with ZERO standalone `[data-room-reply-footer]` row (D135 B-followup)
    const settledCard = container.querySelector<HTMLElement>('[data-room-reply="2"]')!
    expect(settledCard).not.toBeNull()
    expect(settledCard.querySelector('[data-room-reply-footer="2"]')).toBeNull()
    expect(settledCard.querySelector('[data-room-reply-body-wrap="2"] [data-room-reply-copy="2"]')).not.toBeNull()
  })

  it('Mutation ②: Focus Direct running card also embeds hover actions inside live body wrapper with zero standalone footer row', () => {
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(group, entries)}
        chats={chats}
        bots={bots}
        focusChatId="chat-b"
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ post: entries[0] as never, wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const runningCard = container.querySelector<HTMLElement>('[data-room-running-card="chat-b"]')!
    expect(runningCard).not.toBeNull()
    expect(runningCard.querySelector('[data-room-running-footer="chat-b"]')).toBeNull()

    const bodyWrap = runningCard.querySelector<HTMLElement>('[data-room-live-body-wrap="chat-b"]')!
    expect(bodyWrap).not.toBeNull()
    const actions = bodyWrap.querySelector<HTMLElement>('[data-room-running-footer-actions="chat-b"]')!
    expect(actions).not.toBeNull()
    expect(actions.style.position).toBe('absolute')
  })
})
