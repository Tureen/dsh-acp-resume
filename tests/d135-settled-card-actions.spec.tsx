// @vitest-environment jsdom
/**
 * D135 B-followup + User Card Action Cleanup (2.1.4):
 *
 * Mutations covered:
 *   1. Settled reply cards (collapsed, expanded, focusMode) have ZERO standalone `[data-room-reply-footer]` row;
 *      actions embed inside `[data-room-reply-body-wrap]` bottom-right corner with reserved padding.
 *   2. Settled card Copy button (`[data-room-reply-copy]`) and collapsed Expand Full button (`[data-room-expand-btn]`)
 *      are ALWAYS visible (NOT inside `.acp-card-hover-reveal`) and clickable.
 *   3. Running cards have NO Copy button (`[data-room-reply-copy]`) and NO standalone `↗` (`[data-room-open-full-chat]`);
 *      their tail-window bottom-right holds ONLY `⋯` (`[data-room-reply-more]`), whose menu contains "展开完整对话"
 *      and invokes `onOpenChat(chatId)`.
 *   4. Settled card `⋯` menu contains "展开完整对话" (and "重新发送" only on error/aborted), NEVER "换新会话".
 *      Standalone `↗` (`[data-room-open-full-chat]`) is absent from both settled & running card surfaces.
 *   5. Activity chips (`RoomActivityChips`) stay on the left of the same inline bottom band inside `[data-room-reply-body-wrap]`
 *      with reserved `paddingRight` so they never collide with right-side actions.
 *   6. `BotSettingsModal` keeps "换新会话" (`[data-bot-settings-reset-session]`) WITH a two-step confirmation modal:
 *      cancel does NOT call `onResetSession`; confirm calls `onResetSession(chatId)`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
            <button key={it.id} type="button" role="menuitem" data-menu-item={it.id} onClick={() => onSelect?.(it.id)}>{it.label}</button>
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
  Modal: ({ open, title, description, children, footer }: {
    open?: boolean
    title?: string
    description?: string
    children?: ReactNode
    footer?: ReactNode
  }) => open ? (
    <div role="dialog" aria-label={title}>
      {title ? <h2>{title}</h2> : null}
      {description ? <p data-modal-desc="">{description}</p> : null}
      {children}
      {footer}
    </div>
  ) : null,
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
  IconEllipsisOutlineRegular: () => <span data-icon="ellipsis" />,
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
import { BotSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { CARD_HOVER_FOOTER_CLASS } from '../src/client/panel-chrome.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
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

describe('D135 B-followup + Card Action Cleanup (2.1.4)', () => {
  it('settled cards embed actions inside body wrap (zero standalone footer row), copy + expand always visible, ↗ moves into ⋯ menu, zero 换新会话 in card ⋯, activity chips reserve right padding', () => {
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计架构', purpose: '架构', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 }
    const botB: PanelBotProfile = { id: 'bot-b', name: '构建师', purpose: '实现', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 }
    const chatA: PanelChat = { chatId: 'chat-a', cwd: '/repo', label: '主设计架构', backend: 'default', botId: 'bot-a', direct: true, active: true, turnCount: 1, lastActive: 2_000, remoteSessionId: 'remote-a' }
    const chatB: PanelChat = {
      chatId: 'chat-b',
      cwd: '/repo',
      label: '构建师',
      backend: 'default',
      botId: 'bot-b',
      direct: true,
      active: true,
      turnCount: 0,
      lastActive: 3_000,
      remoteSessionId: 'remote-b',
      inFlight: { chatId: 'chat-b', message: '构建中', startedAt: 2_500, groupId: 'grp-1', inReplyToSeq: 1 },
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '发版群',
      defaultCwd: '/repo',
      hostChatId: 'chat-a',
      revision: 1,
      members: [
        { chatId: 'chat-a', displayName: '主设计架构' },
        { chatId: 'chat-b', displayName: '构建师' },
      ],
      createdAt: 1_000,
      updatedAt: 3_000,
    }
    const longOutput = '已提交 0.2.7 正式号 6 份 package.json 升版并推送分支。\n\n' + '详细核验清单与回归说明。'.repeat(80)
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, at: 1_000, kind: 'post', author: 'user', text: '@主设计架构 @构建师 推进发版', mentions: ['chat-a', 'chat-b'], mentionNames: ['主设计架构', '构建师'] },
      {
        seq: 2,
        at: 2_000,
        kind: 'reply',
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '主设计架构',
        cwd: '/repo',
        inReplyToSeq: 1,
        turnSeq: 1,
        output: longOutput,
        stopReason: 'completed',
        durationMs: 120_000,
        activities: [
          { kind: 'task-updated', taskId: 't-14', summary: '0.2.7 正式号发布' },
          { kind: 'board-updated', summary: '黑板已更新' },
        ],
      },
    ]
    const roomSnap = { status: 'ready' as const, group, fetchedAt: 3_000, entries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const onOpenChat = vi.fn()
    const onResetSession = vi.fn(async () => {})
    const onSelectActivity = vi.fn()

    const { container, rerender } = render(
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
        onSelectActivity={onSelectActivity}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const settledCard = container.querySelector('[data-room-reply="2"]') as HTMLElement
    expect(settledCard).not.toBeNull()

    // Mutation ①: ZERO standalone `[data-room-reply-footer]` row; body wrap embeds everything
    expect(settledCard.querySelector('[data-room-reply-footer]')).toBeNull()
    const bodyWrap = settledCard.querySelector('[data-room-reply-body-wrap="2"]') as HTMLElement
    expect(bodyWrap).not.toBeNull()
    expect(bodyWrap.style.position).toBe('relative')

    // Mutation ②: Expand Full & Copy are ALWAYS visible (NOT inside `.acp-card-hover-reveal`)
    const expandBtn = bodyWrap.querySelector('[data-room-expand-btn="2"]') as HTMLButtonElement
    const copyBtn = bodyWrap.querySelector('[data-room-reply-copy="2"]') as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    expect(copyBtn).not.toBeNull()
    expect(expandBtn.closest(`.${CARD_HOVER_FOOTER_CLASS}`)).toBeNull()
    expect(copyBtn.closest(`.${CARD_HOVER_FOOTER_CLASS}`)).toBeNull()

    // Mutation ③ & ④: NO standalone `↗` on settled or running cards; `⋯` menu has "展开完整对话" and NEVER "换新会话"
    expect(container.querySelector('[data-room-open-full-chat]')).toBeNull()
    const settledMoreBtn = bodyWrap.querySelector('[data-room-reply-more="chat-a"]') as HTMLButtonElement
    expect(settledMoreBtn).not.toBeNull()
    fireEvent.click(settledMoreBtn)
    const settledMenuItems = Array.from(settledCard.querySelectorAll('[role="menuitem"]')).map(el => el.textContent?.trim())
    expect(settledMenuItems).toContain('展开完整对话')
    expect(settledMenuItems).not.toContain('换新会话')
    fireEvent.click(settledCard.querySelector('[data-menu-item="open-full-chat"]')!)
    expect(onOpenChat).toHaveBeenCalledWith('chat-a')

    // Mutation ⑤ (chips): activity chips live inside bodyWrap with reserved right padding
    const inlineMeta = bodyWrap.querySelector('[data-room-reply-meta="2"]') as HTMLElement
    expect(inlineMeta).not.toBeNull()
    expect(inlineMeta.textContent).toContain('黑板有更新')
    expect(parseInt(inlineMeta.style.paddingRight || '0', 10)).toBeGreaterThanOrEqual(120)

    // Running card: NO copy button, NO standalone `↗`, ONLY `⋯` inside liveBodyWrap -> menu has "展开完整对话"
    const runCard = container.querySelector('[data-room-running-card="chat-b"]') as HTMLElement
    expect(runCard).not.toBeNull()
    expect(runCard.querySelector('[data-room-reply-copy]')).toBeNull()
    expect(runCard.querySelector('[data-room-open-full-chat]')).toBeNull()
    const runMoreBtn = runCard.querySelector('[data-room-live-body-wrap="chat-b"] [data-room-reply-more="chat-b"]') as HTMLButtonElement
    expect(runMoreBtn).not.toBeNull()
    fireEvent.click(runMoreBtn)
    const runMenuItems = Array.from(runCard.querySelectorAll('[role="menuitem"]')).map(el => el.textContent?.trim())
    expect(runMenuItems).toEqual(['展开完整对话'])
    fireEvent.click(runCard.querySelector('[data-menu-item="open-full-chat"]')!)
    expect(onOpenChat).toHaveBeenCalledWith('chat-b')

    // Expanded state: still zero `[data-room-reply-footer]`, copy remains always visible inside body wrap
    fireEvent.click(expandBtn)
    expect(settledCard.hasAttribute('data-room-reply-expanded')).toBe(true)
    expect(settledCard.querySelector('[data-room-reply-footer]')).toBeNull()
    const expandedCopy = settledCard.querySelector('[data-room-reply-body-wrap="2"] [data-room-reply-copy="2"]') as HTMLButtonElement
    expect(expandedCopy).not.toBeNull()
    expect(expandedCopy.closest(`.${CARD_HOVER_FOOTER_CLASS}`)).toBeNull()

    // Focus Direct mode: zero `[data-room-reply-footer]`, copy always visible inside body wrap
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={[botA, botB]}
        focusChatId="chat-a"
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onResetSession={onResetSession}
        onSelectActivity={onSelectActivity}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = container.querySelector('[data-room-reply="2"]') as HTMLElement
    expect(focusCard.querySelector('[data-room-reply-footer]')).toBeNull()
    const focusCopy = focusCard.querySelector('[data-room-reply-body-wrap="2"] [data-room-reply-copy="2"]') as HTMLButtonElement
    expect(focusCopy).not.toBeNull()
    expect(focusCopy.closest(`.${CARD_HOVER_FOOTER_CLASS}`)).toBeNull()
  })

  it('BotSettingsModal keeps 换新会话 with two-step confirmation: cancel aborts, confirm invokes onResetSession', async () => {
    const bot: PanelBotProfile = { id: 'bot-a', name: '主设计架构', purpose: '架构', backend: 'default', defaultCwd: '/repo', createdAt: 1_000, updatedAt: 1_000 }
    const chat: PanelChat = { chatId: 'chat-a', cwd: '/repo', label: '主设计架构', backend: 'default', botId: 'bot-a', direct: true, active: true, turnCount: 2, lastActive: 2_000, remoteSessionId: 'remote-session-123' }
    const onResetSession = vi.fn(async () => {})

    const { container } = render(
      <BotSettingsModal
        open
        bot={bot}
        chat={chat}
        readMemory={async () => ''}
        onResetSession={onResetSession}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    // Clicking "换新会话" opens confirmation dialog and does NOT call onResetSession immediately
    const resetTrigger = container.querySelector('[data-bot-settings-reset-session]') as HTMLButtonElement
    expect(resetTrigger).not.toBeNull()
    fireEvent.click(resetTrigger)
    expect(onResetSession).not.toHaveBeenCalled()

    const cancelBtn = container.querySelector('[data-bot-reset-session-cancel]') as HTMLButtonElement
    const confirmBtn = container.querySelector('[data-bot-reset-session-confirm]') as HTMLButtonElement
    expect(cancelBtn).not.toBeNull()
    expect(confirmBtn).not.toBeNull()

    // Canceling closes confirmation without calling onResetSession
    fireEvent.click(cancelBtn)
    expect(onResetSession).not.toHaveBeenCalled()
    expect(container.querySelector('[data-bot-reset-session-confirm]')).toBeNull()

    // Re-open & confirm -> invokes onResetSession(chat.chatId)
    fireEvent.click(container.querySelector('[data-bot-settings-reset-session]') as HTMLButtonElement)
    fireEvent.click(container.querySelector('[data-bot-reset-session-confirm]') as HTMLButtonElement)
    await waitFor(() => {
      expect(onResetSession).toHaveBeenCalledWith('chat-a')
    })
  })
})
