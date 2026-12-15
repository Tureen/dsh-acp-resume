// @vitest-environment jsdom
/**
 * 2.1.2 C · Drop `↩` quick-reply button & promote "展开完整对话" out of `⋯` menu:
 * - Mutation ①: Neither reply cards nor running cards render `↩` (`[data-room-quick-reply]`) in header or footer.
 * - Mutation ②: "展开完整对话" icon button (`[data-room-open-full-chat]`, title="展开完整对话") is directly visible
 *   in the footer action group on BOTH reply cards and running cards, and clicking it invokes `onOpenChat(chatId)`.
 * - Mutation ③: `⋯` overflow menu (`[data-room-reply-more]`) contains ONLY secondary actions (e.g. `换新会话` / `重新发送`),
 *   NEVER contains `展开完整对话` / `打开完整会话`, and omits itself when no secondary actions apply.
 * - Mutation ④: Existing card expand/collapse and implicit reply-to-member routing do not regress.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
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
  IconCopyOutlineRegular: () => <span data-icon="copy" />,
  IconCheckOutlineRegular: () => <span data-icon="check" />,
  IconFullscreenOutlineRegular: () => <span data-icon="fullscreen" />,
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

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'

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

afterEach(() => {
  cleanup()
})

describe('2.1.2 C · Drop ↩ & promote 展开完整对话 out of ⋯ menu', () => {
  it('mutations ① ② ③ ④: zero ↩ anywhere, direct 展开完整对话 button on reply & running cards, ⋯ only holds secondary actions, existing expand & implicit routing intact', () => {
    const botA: PanelBotProfile = { id: 'bot-a', name: '架构师', purpose: '设计', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 }
    const botB: PanelBotProfile = { id: 'bot-b', name: '构建师', purpose: '实现', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 }
    const chatA: PanelChat = { chatId: 'chat-a', cwd: '/repo', label: '架构师', backend: 'default', botId: 'bot-a', direct: true, live: true, busy: false, turnCount: 1, lastActive: 2_000 }
    const chatB: PanelChat = {
      chatId: 'chat-b',
      cwd: '/repo',
      label: '构建师',
      backend: 'default',
      botId: 'bot-b',
      direct: true,
      live: true,
      busy: true,
      turnCount: 0,
      lastActive: 3_000,
      inFlight: { chatId: 'chat-b', message: '构建', startedAt: 2_500, groupId: 'grp-c', inReplyToSeq: 1 },
    }
    const group: PanelGroupRecord = {
      id: 'grp-c',
      name: '开发群',
      defaultCwd: '/repo',
      hostChatId: 'chat-a',
      revision: 1,
      members: [
        { chatId: 'chat-a', displayName: '架构师' },
        { chatId: 'chat-b', displayName: '构建师' },
      ],
      createdAt: 1_000,
      updatedAt: 3_000,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, at: 1_000, kind: 'post', author: 'user', text: '@架构师 @构建师 请分工', mentions: ['chat-a', 'chat-b'], mentionNames: ['架构师', '构建师'] },
      { seq: 2, at: 2_000, kind: 'reply', chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/repo', inReplyToSeq: 1, turnSeq: 1, output: '架构结论如下。\n\n' + '细节。'.repeat(120), stopReason: 'completed', durationMs: 5_000 },
    ]
    const snap = { status: 'ready' as const, group, fetchedAt: 3_000, entries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const onOpenChat = vi.fn()
    const onResetSession = vi.fn(async () => {})

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={[botA, botB]}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onResetSession={onResetSession}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Mutation ①: ZERO `↩` (`data-room-quick-reply`) anywhere on reply card OR running card!
    expect(container.querySelectorAll('[data-room-quick-reply]')).toHaveLength(0)

    // Mutation ②: Direct "展开完整对话" button present on BOTH reply card and running card; clicking invokes onOpenChat
    const replyFullBtn = container.querySelector('[data-room-reply="2"] [data-room-open-full-chat="chat-a"]') as HTMLButtonElement
    expect(replyFullBtn).not.toBeNull()
    expect(replyFullBtn.getAttribute('title')).toBe('展开完整对话')
    expect(replyFullBtn.querySelector('[data-icon="fullscreen"]')).not.toBeNull()
    fireEvent.click(replyFullBtn)
    expect(onOpenChat).toHaveBeenCalledWith('chat-a')

    const runningFullBtn = container.querySelector('[data-room-running-card="chat-b"] [data-room-open-full-chat="chat-b"]') as HTMLButtonElement
    expect(runningFullBtn).not.toBeNull()
    expect(runningFullBtn.getAttribute('title')).toBe('展开完整对话')
    fireEvent.click(runningFullBtn)
    expect(onOpenChat).toHaveBeenCalledWith('chat-b')

    // Mutation ③: `⋯` overflow menu on reply card contains secondary actions (`换新会话`) and NEVER `展开完整对话` / `打开完整会话`
    const moreBtn = container.querySelector('[data-room-reply="2"] [data-room-reply-more="chat-a"]') as HTMLButtonElement
    expect(moreBtn).not.toBeNull()
    fireEvent.click(moreBtn)
    const menuItems = [...container.querySelectorAll('[role="menuitem"]')].map(el => (el.textContent ?? '').trim())
    expect(menuItems).not.toContain('展开完整对话')
    expect(menuItems.some(label => label.includes('打开完整会话'))).toBe(false)
    expect(menuItems.some(label => label.includes('换新会话'))).toBe(true)

    // Running card in group room has no secondary items when in-flight -> no empty `⋯` button
    expect(container.querySelector('[data-room-running-card="chat-b"] [data-room-reply-more]')).toBeNull()

    // Mutation ④: Card header click still expands reply card cleanly; footer implicit routing still targets bottom card
    const toggle = container.querySelector('[data-room-reply="2"] [data-room-process-toggle]') as HTMLElement
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toMatch(/(?:回复|插话)[：:]/)
  })
})
