// @vitest-environment jsdom
/**
 * 2.1.2 D — `@` Autocomplete 3-Layer Pinyin Filtering (mutation tests):
 * ① `@架构` -> 主设计架构 matches (substring)
 * ② `@jiagou` / `@sheji` -> 主设计架构 matches (full pinyin)
 * ③ `@zsjg` -> 主设计架构 matches (pinyin initials)
 * ④ `@sj` -> 主设计架构 AND other s/j initial members match, ranked AFTER exact prefix & substring hits, preserving join order per tier
 * ⑤ `@Ling` -> Lingee-CLI matches (ASCII case-insensitive substring)
 * ⑥ No match -> 0 options (and with whitespace, popover hides)
 * ⑦ ArrowDown / ArrowUp / Enter / Tab / Escape keyboard navigation preserved
 * ⑧ Lazy initialization (zero work before first `@` pinyin query) & compact < 5 KB table (fits single-bundle tsdown without 35 KB GB2312 bloat)
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import React, { type ReactNode } from 'react'
import { render, fireEvent, cleanup } from '@testing-library/react'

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
  MenuSurface: ({ children, compact: _c, ...rest }: Record<string, unknown> & { children?: ReactNode; compact?: boolean }) => (
    <div data-menu-surface="" {...rest}>{children}</div>
  ),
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
    }
  },
}))

import { GroupRoomView } from '../src/client/GroupRoomView'
import { zh, type PanelTranslate } from '../src/client/locales'
import type { PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/panel'
import type { ChatDetailSource, GroupRoomSource } from '../src/client/workbench-source'
import {
  __resetMentionPinyinForTest,
  filterMentionCandidates,
  isMentionPinyinInitialized,
  MENTION_PINYIN_RAW_BYTES,
} from '../src/client/mention-pinyin'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeChat(id: string, botId: string): PanelChat {
  return {
    chatId: id,
    remoteSessionId: `remote-${id}`,
    cwd: '/repo/project',
    active: false,
    lastActive: 1000,
    direct: true,
    botId,
    groupId: 'grp-py',
  }
}

function makeRoomSource(group: PanelGroupRecord): GroupRoomSource {
  const snapshot = {
    group,
    entries: [],
    hasMoreBefore: false,
    latestSeq: 0,
    loading: false,
    error: undefined,
  }
  const domainSnapshot = {
    groupId: group.id,
    tasks: [],
    deletedTasks: [],
    tasksVersion: 0,
    boards: [],
    handoffs: [],
    loading: false,
    error: undefined,
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
    dispose: () => {},
    domain: {
      getSnapshot: () => domainSnapshot,
      subscribe: () => () => {},
      refresh: async () => {},
      dispose: () => {},
    },
  } as unknown as GroupRoomSource
}

function makeDetailSource(chat: PanelChat): ChatDetailSource {
  const snapshot = { chat, turns: [], live: undefined, loading: false, error: undefined }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    dispose: () => {},
  } as unknown as ChatDetailSource
}

function setupRoom() {
  const bots: PanelBotProfile[] = [
    { id: 'b-arch', name: '主设计架构', purpose: '架构', defaultCwd: '/repo/project', createdAt: 1, updatedAt: 1 },
    { id: 'b-vis', name: '视觉测试', purpose: '视觉', defaultCwd: '/repo/project', createdAt: 2, updatedAt: 2 },
    { id: 'b-mid', name: '前端SJ', purpose: '前端', defaultCwd: '/repo/project', createdAt: 3, updatedAt: 3 },
    { id: 'b-pre', name: 'SJ助手', purpose: '助手', defaultCwd: '/repo/project', createdAt: 4, updatedAt: 4 },
    { id: 'b-lin', name: 'Lingee-CLI', purpose: '灵基', defaultCwd: '/repo/project', createdAt: 5, updatedAt: 5 },
    { id: 'b-ver', name: '验证官', purpose: '验证', defaultCwd: '/repo/project', createdAt: 6, updatedAt: 6 },
  ]
  const chats = bots.map(b => makeChat(`c-${b.id}`, b.id))
  const group: PanelGroupRecord = {
    id: 'grp-py',
    name: '拼音筛选验证群',
    cwd: '/repo/project',
    hostChatId: 'c-b-arch',
    members: bots.map(b => ({ botId: b.id, chatId: `c-${b.id}`, displayName: b.name })),
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
  }
  const onPostMessage = vi.fn(async () => ({}))
  const rendered = render(
    <GroupRoomView
      group={group}
      source={makeRoomSource(group)}
      chats={chats}
      bots={bots}
      tabVisible
      sourceFor={id => makeDetailSource(chats.find(c => c.chatId === id) ?? chats[0]!)}
      onPostMessage={onPostMessage}
      onOpenChat={() => {}}
      onOpenGroupSettings={() => {}}
      t={t}
    />,
  )
  return { ...rendered, bots, chats, onPostMessage }
}

afterEach(() => {
  cleanup()
  __resetMentionPinyinForTest()
})

describe('2.1.2 D · @ Autocomplete 3-Layer Pinyin Filtering', () => {
  it('mutation ⑧: lazy initialization (zero work before first pinyin query) and compact < 5 KB boundary table', () => {
    __resetMentionPinyinForTest()
    expect(isMentionPinyinInitialized()).toBe(false)
    expect(MENTION_PINYIN_RAW_BYTES).toBeGreaterThan(1_000)
    expect(MENTION_PINYIN_RAW_BYTES).toBeLessThan(5_000)

    // Empty query or Chinese-only substring match does NOT force pinyin table initialization
    const items = [{ name: '主设计架构' }, { name: 'Lingee-CLI' }]
    expect(filterMentionCandidates(items, '', x => x.name).map(x => x.name)).toEqual(['主设计架构', 'Lingee-CLI'])
    expect(filterMentionCandidates(items, '架构', x => x.name).map(x => x.name)).toEqual(['主设计架构'])
    expect(isMentionPinyinInitialized()).toBe(false)

    // First ASCII pinyin query lazily initializes the table
    expect(filterMentionCandidates(items, 'zsjg', x => x.name).map(x => x.name)).toEqual(['主设计架构'])
    expect(isMentionPinyinInitialized()).toBe(true)
  })

  it('mutations ① ② ③ ④ ⑤: 3-layer match & strict tier ordering (prefix > substring > full pinyin > initials, join order preserved)', () => {
    const members = [
      { id: 'arch', name: '主设计架构' },
      { id: 'vis', name: '视觉测试' },
      { id: 'mid', name: '前端SJ' },
      { id: 'pre', name: 'SJ助手' },
      { id: 'lin', name: 'Lingee-CLI' },
      { id: 'ver', name: '验证官' },
    ]
    // ① Chinese substring
    expect(filterMentionCandidates(members, '架构', m => m.name).map(m => m.id)).toEqual(['arch'])
    // ② Full pinyin
    expect(filterMentionCandidates(members, 'jiagou', m => m.name).map(m => m.id)).toEqual(['arch'])
    expect(filterMentionCandidates(members, 'sheji', m => m.name).map(m => m.id)).toEqual(['arch'])
    expect(filterMentionCandidates(members, 'yanzheng', m => m.name).map(m => m.id)).toEqual(['ver'])
    // ③ Pinyin initials
    expect(filterMentionCandidates(members, 'zsjg', m => m.name).map(m => m.id)).toEqual(['arch'])
    expect(filterMentionCandidates(members, 'yzg', m => m.name).map(m => m.id)).toEqual(['ver'])
    // ④ `@sj`: prefix (`SJ助手`) > substring (`前端SJ`) > initials in join order (`主设计架构`, `视觉测试`)
    expect(filterMentionCandidates(members, 'sj', m => m.name).map(m => m.id)).toEqual(['pre', 'mid', 'arch', 'vis'])
    // ⑤ Mixed ASCII case-insensitive prefix/substring AND hyphen-stripped full-pinyin token match (`lingeecli` -> `Lingee-CLI`)
    //    (Removing `.toLowerCase()` on ASCII runs fails `lingeecli` RED!)
    expect(filterMentionCandidates(members, 'Ling', m => m.name).map(m => m.id)).toEqual(['lin'])
    expect(filterMentionCandidates(members, 'cli', m => m.name).map(m => m.id)).toEqual(['lin'])
    expect(filterMentionCandidates(members, 'lingeecli', m => m.name).map(m => m.id)).toEqual(['lin'])

    // Strong tier-order mutation guard: full pinyin MUST strictly outrank initials even when the initials member joined FIRST!
    // Query `he`: `海尔` (`haier`, initials `he`) joined first, `核心架构` (`hexinjiagou`, full pinyin `he`) joined second.
    // Swapping initials tier ahead of full-pinyin tier flips the result -> RED!
    const tierProbe = [
      { id: 'init-first', name: '海尔' },
      { id: 'full-second', name: '核心架构' },
    ]
    expect(filterMentionCandidates(tierProbe, 'he', m => m.name).map(m => m.id)).toEqual(['full-second', 'init-first'])
  })

  it('mutations ① ② ③ ④ ⑤ ⑥ ⑦ in GroupRoomView: popover filtering, no-match dismissal, and Arrow/Enter/Tab/Esc keyboard navigation', () => {
    const { container, onPostMessage } = setupRoom()
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    const optionIds = () => Array.from(container.querySelectorAll('[data-mention-option]')).map(el => el.getAttribute('data-mention-option'))

    // ① `@架构`
    fireEvent.change(input, { target: { value: '@架构', selectionStart: 3 } })
    expect(optionIds()).toEqual(['c-b-arch'])

    // ② `@jiagou`
    fireEvent.change(input, { target: { value: '@jiagou', selectionStart: 7 } })
    expect(optionIds()).toEqual(['c-b-arch'])

    // ③ `@zsjg`
    fireEvent.change(input, { target: { value: '@zsjg', selectionStart: 5 } })
    expect(optionIds()).toEqual(['c-b-arch'])

    // ④ `@sj` -> ranked prefix > substring > initials in join order
    fireEvent.change(input, { target: { value: '@sj', selectionStart: 3 } })
    expect(optionIds()).toEqual(['c-b-pre', 'c-b-mid', 'c-b-arch', 'c-b-vis'])

    // ⑦ Keyboard nav: ArrowDown x2 -> focuses `主设计架构` (index 2), ArrowUp -> `前端SJ` (index 1), ArrowDown -> `主设计架构`, Enter inserts `@主设计架构 `
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('@主设计架构 ')
    expect(onPostMessage).not.toHaveBeenCalled()

    // ⑤ `@Ling` + Tab selects `Lingee-CLI`
    fireEvent.change(input, { target: { value: '@Ling', selectionStart: 5 } })
    expect(optionIds()).toEqual(['c-b-lin'])
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('@Lingee-CLI ')

    // ⑦ Escape dismisses popover
    fireEvent.change(input, { target: { value: '@yzg', selectionStart: 4 } })
    expect(optionIds()).toEqual(['c-b-ver'])
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(container.querySelector('[data-room-mention-popover]')).toBeNull()

    // ⑥ No match: zero options for `@zzzz`, and popover hidden once whitespace follows (`@zzzz hi`)
    fireEvent.change(input, { target: { value: '@zzzz', selectionStart: 5 } })
    expect(optionIds()).toEqual([])
    fireEvent.change(input, { target: { value: '@zzzz hi', selectionStart: 8 } })
    expect(container.querySelector('[data-room-mention-popover]')).toBeNull()
  })
})
