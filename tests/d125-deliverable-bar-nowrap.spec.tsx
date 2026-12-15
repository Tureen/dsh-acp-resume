// @vitest-environment jsdom
/**
 * 2.1.1 Deliverable bar nowrap fix (single-file + multi-file branches):
 * - Count label ("本轮改动 1 个文件" / "本轮改动 N 个文件") MUST carry `whiteSpace: 'nowrap'` and `flexShrink: 0`
 *   so narrow viewports (900px) ellipsize the filename instead of wrapping the count label across two lines.
 * - Filename span keeps `minWidth: 0`, `whiteSpace: 'nowrap'`, `overflow: 'hidden'`, `textOverflow: 'ellipsis'`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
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
  FileTypeIcon: () => <span data-file-type-icon="" />,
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
  IconEditOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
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

afterEach(() => {
  cleanup()
})

describe('2.1.1 Deliverable bar nowrap (single-file + multi-file)', () => {
  it('count label keeps whiteSpace: nowrap + flexShrink: 0 in both single-file and multi-file branches while filename ellipsizes', () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: '/repo', createdAt: 1, updatedAt: 1 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'chat-a', cwd: '/repo', label: '构建师', backend: 'default', botId: 'bot-a', direct: true, live: true, busy: false, turnCount: 2, lastActive: 2000 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-deliv',
      name: '交付物检验组',
      defaultCwd: '/repo',
      hostChatId: 'chat-a',
      revision: 1,
      members: [{ chatId: 'chat-a', displayName: '构建师' }],
      createdAt: 1,
      updatedAt: 2,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, at: 1000, kind: 'post', author: 'user', text: '改两个文件', mentions: ['chat-a'], mentionNames: ['构建师'] },
      {
        seq: 2,
        at: 1100,
        kind: 'reply',
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '构建师',
        cwd: '/repo',
        inReplyToSeq: 1,
        turnSeq: 1,
        output: '已完成第一处改动。',
        stopReason: 'completed',
        changedFiles: [
          { path: '/repo/src/client/very-long-component-filename-for-narrow-viewport-ellipsis-check.tsx', kind: 'edit' },
        ],
      },
      {
        seq: 3,
        at: 1200,
        kind: 'reply',
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '构建师',
        cwd: '/repo',
        inReplyToSeq: 1,
        turnSeq: 2,
        output: '已完成多文件改动。',
        stopReason: 'completed',
        changedFiles: [
          { path: '/repo/src/a.ts', kind: 'edit' },
          { path: '/repo/src/b.ts', kind: 'edit' },
        ],
      },
    ]
    const snap = { status: 'ready' as const, group, fetchedAt: 2000, entries }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap = { status: 'ready' as const, fetchedAt: 2000, total: 0, entries: [] }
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
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Single-file deliverable bar
    const singleBtn = container.querySelector('[data-room-deliverable-file]') as HTMLButtonElement
    expect(singleBtn).not.toBeNull()
    const singleCount = singleBtn.querySelector('[data-deliverable-count-label]') as HTMLElement
    expect(singleCount).not.toBeNull()
    expect(singleCount.style.whiteSpace).toBe('nowrap')
    expect(singleCount.style.flexShrink).toBe('0')

    const fileName = singleBtn.querySelector('[data-deliverable-file-label]') as HTMLElement
    expect(fileName).not.toBeNull()
    expect(fileName.style.minWidth).toBe('0px')
    expect(fileName.style.whiteSpace).toBe('nowrap')
    expect(fileName.style.overflow).toBe('hidden')
    expect(fileName.style.textOverflow).toBe('ellipsis')

    // Multi-file deliverable bar
    const multiBtn = container.querySelector('[data-room-deliverable-menu]') as HTMLButtonElement
    expect(multiBtn).not.toBeNull()
    const multiCount = multiBtn.querySelector('[data-deliverable-count-label]') as HTMLElement
    expect(multiCount).not.toBeNull()
    expect(multiCount.style.whiteSpace).toBe('nowrap')
    expect(multiCount.style.flexShrink).toBe('0')
  })
})
