// @vitest-environment jsdom
/**
 * D127 Plan A + User Post Footer Unification (2.1.2):
 * - Bug 1: Remove `turnHeaderHoverOverlay` from `ConversationTurnHeader` so card header status/duration/`›`
 *   is NEVER covered on hover; narrow `:has([aria-expanded="true"])` to `:has([data-menu-open="true"])` so
 *   expanding a reply card does NOT pin hover actions open.
 * - Bug 2: Bot reply copy icon button (`IconCopyOutlineRegular` -> `IconCheckOutlineRegular` 1.4s) placed
 *   first in `replyQuietFooter` right cluster (left of timestamp) in BOTH Group Room (collapsed & expanded)
 *   and Focus Direct, always copying full `entry.output`.
 * - User Post Footer Unification:
 *   ① User post footer (`→ target · time · copy`) hidden at rest (`opacity: 0`), revealed on hover/focus.
 *   ② Newly sent user post stays visible (`data-always-visible`) for 2000ms, then hides (fake timers).
 *   ③ Bot reply footer right cluster & user post footer share the exact same hover-reveal class and style contract.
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
import { CARD_HOVER_FOOTER_CLASS, CARD_HOVER_FOOTER_STYLE } from '../src/client/panel-chrome.tsx'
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

function makeFixture(extraEntries: readonly PanelGroupRoomEntry[] = []) {
  const bot: PanelBotProfile = {
    id: 'bot-a',
    name: '专利审核',
    purpose: '终核',
    backend: 'default',
    defaultCwd: '/repo',
    createdAt: 1_000,
    updatedAt: 1_000,
  }
  const chat: PanelChat = {
    chatId: 'chat-a',
    cwd: '/repo',
    label: '专利审核',
    backend: 'default',
    botId: 'bot-a',
    direct: true,
    live: true,
    busy: false,
    turnCount: 1,
    lastActive: 2_000,
  }
  const group: PanelGroupRecord = {
    id: 'grp-d127',
    name: '专利终核专题',
    defaultCwd: '/repo',
    hostChatId: 'chat-a',
    revision: 1,
    members: [{ chatId: 'chat-a', displayName: '专利审核' }],
    createdAt: 1_000,
    updatedAt: 2_000,
  }
  const fullMarkdown = [
    'T06 新版终核结论是局部修订后通过。',
    '',
    '### 详细清单',
    '1. 第 3.2 节图 2 标号对齐。',
    '2. 权利要求 5 补充触发条件。',
    '补充细节。'.repeat(120),
  ].join('\n')

  const entries: PanelGroupRoomEntry[] = [
    {
      seq: 1,
      at: 1_000,
      kind: 'post',
      author: 'user',
      text: '@专利审核 请核对终核结论',
      mentions: ['chat-a'],
      mentionNames: ['专利审核'],
    },
    {
      seq: 2,
      at: 2_000,
      kind: 'reply',
      chatId: 'chat-a',
      botId: 'bot-a',
      authorName: '专利审核',
      cwd: '/repo',
      inReplyToSeq: 1,
      turnSeq: 1,
      output: fullMarkdown,
      stopReason: 'completed',
      durationMs: 133_000,
    },
    ...extraEntries,
  ]
  const listeners = new Set<() => void>()
  let snap = { status: 'ready' as const, group, fetchedAt: 2_000, entries }
  const roomSource: GroupRoomSourceFace = {
    getSnapshot: () => snap,
    subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
  }
  const pushEntry = (entry: PanelGroupRoomEntry) => {
    snap = { ...snap, entries: [...snap.entries, entry] }
    for (const fn of listeners) fn()
  }
  return { bot, chat, group, fullMarkdown, roomSource, pushEntry }
}

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('D127 Plan A + User Post Footer Unification (2.1.2)', () => {
  it('1. Zero turnHeaderHoverOverlay; CSS uses [data-menu-open="true"] (NOT [aria-expanded="true"]); reply copy button lives in footer & copies full entry.output in collapsed/expanded/focus modes with 1.4s feedback', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const { bot, chat, group, fullMarkdown, roomSource } = makeFixture()
    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Bug 1: ZERO `[data-turn-hover-overlay]` anywhere; card header right side stays pure status + duration
    expect(container.querySelectorAll('[data-turn-hover-overlay]')).toHaveLength(0)
    const header = container.querySelector('[data-room-reply="2"] [data-conversation-turn-header]') as HTMLElement
    expect(header.textContent).toContain('已完成')
    expect(header.textContent).toContain('2分13秒')

    // CSS rules across the ENTIRE stylesheet must NOT use `aria-expanded` on any hover-reveal rule,
    // and ALL hover-reveal footer/action classes MUST gate menu-open visibility via `[data-menu-open="true"]`.
    const styleEl = [...document.head.querySelectorAll('style')].find(el => (el.textContent ?? '').includes(CARD_HOVER_FOOTER_CLASS))
    expect(styleEl).toBeDefined()
    const css = styleEl!.textContent ?? ''
    expect(css).not.toContain('aria-expanded')
    expect(css).toMatch(/\[data-menu-open="true"\][^{}]*\.acp-turn-hover-actions/)
    expect(css).toMatch(/\[data-menu-open="true"\][^{}]*\.acp-card-hover-reveal/)
    expect(css).toMatch(/\.acp-room-post:hover\s+\.acp-room-post-foot/)

    // Bug 2 + D135 B-followup (2.1.4): Copy icon button is ALWAYS visible inside embedded `[data-room-reply-body-wrap]` corner (NOT header, NOT standalone footer row)
    expect(header.querySelector('[data-room-reply-copy]')).toBeNull()
    expect(container.querySelector('[data-room-reply-footer="2"]')).toBeNull()
    const bodyWrap = container.querySelector('[data-room-reply="2"] [data-room-reply-body-wrap="2"]') as HTMLElement
    expect(bodyWrap).not.toBeNull()
    const copyBtn = bodyWrap.querySelector('[data-room-reply-copy="2"]') as HTMLButtonElement
    expect(copyBtn).not.toBeNull()
    expect(copyBtn.closest(`.${CARD_HOVER_FOOTER_CLASS}`)).toBeNull()
    expect(copyBtn.querySelector('[data-icon="copy"]')).not.toBeNull()

    // Clicking copy in COLLAPSED summary state copies FULL markdown `entry.output` + 1.4s check feedback
    fireEvent.click(copyBtn)
    expect(writeText).toHaveBeenCalledWith(fullMarkdown)
    expect(copyBtn.hasAttribute('data-copied')).toBe(true)
    expect(copyBtn.querySelector('[data-icon="check"]')).not.toBeNull()

    act(() => { vi.advanceTimersByTime(1500) })
    expect(copyBtn.hasAttribute('data-copied')).toBe(false)
    expect(copyBtn.querySelector('[data-icon="copy"]')).not.toBeNull()

    // Expanding card header does NOT set data-menu-open="true"
    fireEvent.click(header.querySelector('[data-room-process-toggle]') as HTMLElement)
    expect(container.querySelector('[data-room-reply="2"] [data-menu-open="true"]')).toBeNull()

    // Expanded state copy button still present & copies full output
    const expandedCopyBtn = container.querySelector('[data-room-reply-copy="2"]') as HTMLButtonElement
    expect(expandedCopyBtn).not.toBeNull()
    writeText.mockClear()
    fireEvent.click(expandedCopyBtn)
    expect(writeText).toHaveBeenCalledWith(fullMarkdown)

    // Focus Direct mode uses the SAME footer icon copy button (not header text button)
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        focusChatId="chat-a"
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusHeader = container.querySelector('[data-room-reply="2"] [data-conversation-turn-header]') as HTMLElement
    expect(focusHeader.querySelector('[data-focus-copy-reply]')).toBeNull()
    const focusCopyBtn = container.querySelector('[data-room-reply-body-wrap="2"] [data-room-reply-copy="2"]') as HTMLButtonElement
    expect(focusCopyBtn).not.toBeNull()
    expect(focusCopyBtn.getAttribute('data-focus-copy-reply')).toBe('2')
    writeText.mockClear()
    fireEvent.click(focusCopyBtn)
    expect(writeText).toHaveBeenCalledWith(fullMarkdown)
  })

  it('2. User post footer hidden by default (opacity:0 -> hover/focus opacity:1), visible for 2000ms right after send, and shares exact style/class contract with Bot reply footer', async () => {
    vi.useFakeTimers()
    const { bot, chat, group, roomSource, pushEntry } = makeFixture()

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async (_gid, text) => {
          const post: PanelGroupRoomEntry = {
            seq: 3,
            at: 3_000,
            kind: 'post',
            author: 'user',
            text,
            mentions: ['chat-a'],
            mentionNames: ['专利审核'],
            routedToHost: true,
          }
          pushEntry(post)
          return { post, wokenChatIds: ['chat-a'], skipped: [] }
        }}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // ① Existing user post footer is hidden by default (NO data-always-visible), has shared hover class
    const oldPostFoot = container.querySelector('[data-room-post="1"] [data-conversation-user-foot]') as HTMLElement
    expect(oldPostFoot).not.toBeNull()
    expect(oldPostFoot.hasAttribute('data-always-visible')).toBe(false)
    expect(oldPostFoot.classList.contains(CARD_HOVER_FOOTER_CLASS)).toBe(true)

    // ② CSS rule sets opacity: 0 at rest and opacity: 1 on :hover / :focus-within
    const styleEl = [...document.head.querySelectorAll('style')].find(el => (el.textContent ?? '').includes(CARD_HOVER_FOOTER_CLASS))
    const css = styleEl?.textContent ?? ''
    expect(css).toMatch(/\.acp-room-post\s+\.acp-card-hover-reveal[\s\S]*?opacity:\s*0/)
    expect(css).toMatch(/\.acp-room-post:hover\s+\.acp-card-hover-reveal[\s\S]*?opacity:\s*1/)

    // ④ Consistency assertion: Bot reply embedded hover cluster (`⋯` + time) & User post footer share exact CARD_HOVER_FOOTER_CLASS & CARD_HOVER_FOOTER_STYLE
    const botFooterActions = container.querySelector('[data-room-reply-body-wrap="2"] [data-room-reply-footer-actions="2"]') as HTMLElement
    expect(botFooterActions).not.toBeNull()
    expect(botFooterActions.classList.contains(CARD_HOVER_FOOTER_CLASS)).toBe(true)
    expect(oldPostFoot.style.display).toBe(CARD_HOVER_FOOTER_STYLE.display)
    expect(botFooterActions.style.display).toBe(CARD_HOVER_FOOTER_STYLE.display)
    expect(oldPostFoot.style.fontSize).toBe(botFooterActions.style.fontSize)
    expect(oldPostFoot.style.color).toBe(botFooterActions.style.color)
    expect(oldPostFoot.style.fontVariantNumeric).toBe(botFooterActions.style.fontVariantNumeric)

    // ③ Newly sent user post stays visible (`data-always-visible`) for 2000ms, then hides automatically
    const composer = container.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '刚发出的新消息' } })
    const sendBtn = container.querySelector('[data-room-send]') as HTMLButtonElement
    await act(async () => {
      fireEvent.click(sendBtn)
      await Promise.resolve()
      await Promise.resolve()
    })

    const newPostFoot = container.querySelector('[data-room-post="3"] [data-conversation-user-foot]') as HTMLElement
    expect(newPostFoot).not.toBeNull()
    expect(newPostFoot.hasAttribute('data-always-visible')).toBe(true)

    // Still visible at 1900ms
    act(() => { vi.advanceTimersByTime(1900) })
    expect(newPostFoot.hasAttribute('data-always-visible')).toBe(true)

    // Hidden after 2000ms total
    act(() => { vi.advanceTimersByTime(150) })
    expect(newPostFoot.hasAttribute('data-always-visible')).toBe(false)
  })
})
