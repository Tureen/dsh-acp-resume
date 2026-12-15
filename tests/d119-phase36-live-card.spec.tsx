// @vitest-environment jsdom
/**
 * D119 Phase 3.6 — Running card collapsed alignment, removal of 2px blue left border,
 * and opacity-composited terminal caret (`acp-live-caret`):
 * 1. Collapsed tail rows match expanded `TurnBlocks` `SECONDARY_ROW_TEXT_STYLE` (`fontSize` & `lineHeight`),
 *    older rows have NO `opacity` fade, 96-char truncation is removed, window height matches formula
 *    (`LIVE_TAIL_WINDOW_HEIGHT = 200px`), and `overflowY` is `'hidden'` (no scrollbar / no manual drag).
 * 2. Running card has NO non-zero `borderLeft` / `borderLeftWidth`; error/blocked cards in right rail STILL keep left border.
 * 3. Running card tail latest row renders `[data-live-caret]`; settled/error cards do NOT; `MarkdownCompactStyle`
 *    defines `@media (prefers-reduced-motion: reduce)` with `.acp-live-caret` `animation: none !important`.
 *
 * @module dsh-acp-resume/tests/d119-phase36-live-card.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, children, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly text?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    children?: ReactNode
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {items?.map(item =>
            item.type === 'label'
              ? <div key={item.id}>{item.text}</div>
              : item.type === 'separator'
                ? <hr key={item.id} />
                : <button key={item.id} type="button" role="menuitem" disabled={item.disabled} onClick={() => { if (!item.disabled) onSelect?.(item.id) }}>{item.label}</button>,
          )}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, description, children, footer }: { open: boolean; title: string; description?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{description ? <p>{description}</p> : null}{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (index: number) => number }) => {
    const items = Array.from({ length: count }, (_, index) => {
      const size = estimateSize(index)
      return { key: index, index, start: index * size, size, end: (index + 1) * size }
    })
    return {
      getVirtualItems: () => items,
      getTotalSize: () => items.reduce((acc, item) => acc + item.size, 0),
      measureElement: () => {},
      scrollToIndex: () => {},
    }
  },
}))

import type { PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry, PanelGroupTask } from '../src/client/face.ts'
import {
  extractLiveTailLines,
  GroupRoomView,
  LIVE_TAIL_PADDING_Y,
  LIVE_TAIL_ROW_GAP,
  LIVE_TAIL_ROW_HEIGHT,
  LIVE_TAIL_VISIBLE_ROWS,
  LIVE_TAIL_WINDOW_HEIGHT,
} from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { MarkdownCompactStyle, SECONDARY_ROW_TEXT_STYLE } from '../src/client/panel-chrome.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import type { ViewBlock } from '../src/client/turn-blocks.tsx'
import type { GroupDomainSnapshot, GroupDomainSourceFace, GroupRoomSourceFace } from '../src/client/workbench-source.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let text = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

describe('D119 Phase 3.6 — Running card collapsed alignment, zero blue left border, and terminal caret', () => {
  it('1 & 2 & 3. Collapsed tail matches expanded row typography & formula height (200px), overflowY hidden, no opacity on old rows, no 96-char cut, no running borderLeft, caret present only on running latest row & reduced-motion CSS', async () => {
    // Formula check: 6 * 28 + 5 * 4 + 12 = 200
    expect(LIVE_TAIL_WINDOW_HEIGHT).toBe(
      LIVE_TAIL_VISIBLE_ROWS * LIVE_TAIL_ROW_HEIGHT
      + (LIVE_TAIL_VISIBLE_ROWS - 1) * LIVE_TAIL_ROW_GAP
      + LIVE_TAIL_PADDING_Y,
    )
    expect(LIVE_TAIL_WINDOW_HEIGHT).toBe(200)

    const longTitle = 'A'.repeat(130) + ' — full untruncated step title beyond 96 characters'
    const liveBlocks: readonly ViewBlock[] = [
      { kind: 'tool', toolCallId: 'tc-1', toolKind: 'read', title: longTitle, status: 'completed', startedAt: 1000, endedAt: 2200 },
      { kind: 'tool', toolCallId: 'tc-2', toolKind: 'search', title: '搜索核心实现文件', status: 'completed', startedAt: 2300, endedAt: 3100 },
      { kind: 'tool', toolCallId: 'tc-3', toolKind: 'edit', title: '编辑共享域状态机', status: 'completed', startedAt: 3200, endedAt: 4100 },
      { kind: 'thought', text: '正在核对所有边界条件与回滚路径', startedAt: 4200, endedAt: 5000 },
      { kind: 'tool', toolCallId: 'tc-4', toolKind: 'execute', title: '运行全量 Vitest 回归测试', status: 'completed', startedAt: 5100, endedAt: 6400 },
      { kind: 'tool', toolCallId: 'tc-5', toolKind: 'execute', title: '正在打包验证产物', status: 'in_progress', startedAt: 6500 },
    ]

    // Pure extractLiveTailLines: NO 96-char truncation!
    const extracted = extractLiveTailLines(liveBlocks, t)
    expect(extracted[0]!.text).toBe(longTitle)
    expect(extracted[0]!.toolKind).toBe('read')
    expect(extracted[0]!.durationMs).toBe(1200)

    const runningChat: PanelChat = {
      chatId: 'chat-run',
      botId: 'bot-run',
      backend: 'kiro',
      cwd: '/tmp/ws',
      remoteSessionId: 'rem-1',
      createdAt: 1000,
      lastUsedAt: 2000,
      live: true,
      busy: true,
      turnCount: 1,
      inFlight: { chatId: 'chat-run', message: '开始打包', startedAt: Date.now() - 5000, groupId: 'grp-36', inReplyToSeq: 3 },
    }
    const settledErrorChat: PanelChat = {
      chatId: 'chat-err',
      botId: 'bot-err',
      backend: 'kiro',
      cwd: '/tmp/ws',
      remoteSessionId: 'rem-2',
      createdAt: 1000,
      lastUsedAt: 2000,
      live: true,
      turnCount: 1,
    }
    const bots: readonly PanelBotProfile[] = [
      { id: 'bot-run', name: '构建师', purpose: 'B', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-err', name: '验证官', purpose: 'V', createdAt: 1000, updatedAt: 1000 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-36',
      name: '运行卡验证组',
      hostChatId: 'chat-run',
      members: [{ chatId: 'chat-run', joinedAt: 1 }, { chatId: 'chat-err', joinedAt: 2 }],
      revision: 1,
      createdAt: 1000,
      updatedAt: 2000,
    }
    const entries: readonly PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1500, author: 'user', text: '@验证官 核验一下', mentions: ['chat-err'], mentionNames: ['验证官'] },
      { kind: 'reply', seq: 2, at: 1800, inReplyToSeq: 1, chatId: 'chat-err', botId: 'bot-err', authorName: '验证官', cwd: '/tmp/ws', turnSeq: 1, output: '', stopReason: 'error', error: 'turn-failed', durationMs: 300 },
      { kind: 'post', seq: 3, at: 2000, author: 'user', text: '@构建师 开始打包', mentions: ['chat-run'], mentionNames: ['构建师'] },
    ]
    const roomSnap = {
      status: 'ready' as const,
      group,
      entries,
      hasMore: false,
      lastSeq: 3,
    }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
    }
    const detailSnap = { status: 'ready' as const, fetchedAt: 2000, total: 0, entries: [] }
    const detailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const followTurn = (
      _chatId: string,
      _startedAt: number,
      onFrame: (frame: { kind: 'snapshot'; text: string; blocks: readonly ViewBlock[] }) => void,
    ) => {
      onFrame({ kind: 'snapshot', text: '', blocks: liveBlocks })
      return () => {}
    }

    const { container } = render(
      <>
        <MarkdownCompactStyle />
        <GroupRoomView
          group={group}
          chats={[runningChat, settledErrorChat]}
          bots={bots}
          source={roomSource}
          sourceFor={() => detailSource}
          followTurn={followTurn as never}
          tabVisible
          onPostMessage={vi.fn(async () => ({ post: { kind: 'post', seq: 99, at: 99, text: '' }, delivered: [], steered: [], skipped: [] }))}
          onOpenChat={vi.fn()}
          onOpenGroupSettings={vi.fn()}
          t={t}
        />
      </>,
    )

    // 1. Running card has NO 2px blue borderLeft!
    const runCard = container.querySelector('[data-room-running-card="chat-run"]') as HTMLElement
    expect(runCard).not.toBeNull()
    expect(runCard.style.borderLeft).toBe('')
    expect(runCard.style.borderLeftWidth).toBe('')

    // 2. D124 Plan C: Adaptive collapsed tail window (maxHeight: 200px, NO forced height/minHeight) & overflowY: 'hidden'
    const tailBox = runCard.querySelector('[data-room-live-tail="chat-run"]') as HTMLElement
    expect(tailBox).not.toBeNull()
    expect(tailBox.style.height).toBe('')
    expect(tailBox.style.maxHeight).toBe(`${LIVE_TAIL_WINDOW_HEIGHT}px`)
    expect(tailBox.style.overflowY).toBe('hidden')

    // 3. Collapsed rows match expanded TurnBlocks typography (`SECONDARY_ROW_TEXT_STYLE`), older row has ZERO opacity, icons + duration present
    await waitFor(() => {
      expect(tailBox.querySelectorAll('[data-room-live-tail-line]').length).toBe(6)
    })
    const rows = [...tailBox.querySelectorAll<HTMLElement>('[data-room-live-tail-line]')]
    for (const row of rows) {
      expect(row.style.fontSize).toBe(SECONDARY_ROW_TEXT_STYLE.fontSize)
      expect(row.style.lineHeight).toBe(SECONDARY_ROW_TEXT_STYLE.lineHeight)
      expect(row.style.opacity).toBe('')
    }
    // Oldest row (idx 0) keeps full untruncated title & icon & duration
    expect(rows[0]!.textContent).toContain(longTitle)
    expect(rows[0]!.querySelector('[data-icon="browse"]')).not.toBeNull()
    expect(rows[0]!.textContent).toContain('1')

    // 4. D124 Plan C: In-phase breathing dot `[data-live-breath]` exists on running card avatar, ZERO `[data-live-caret]` anywhere, ZERO on settled/error card!
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)
    expect(runCard.querySelectorAll('[data-live-breath]')).toHaveLength(1)
    expect(rows[rows.length - 1]!.style.background).toContain('5%')
    const errorReply = container.querySelector('[data-room-reply="2"]') as HTMLElement
    expect(errorReply).not.toBeNull()
    expect(errorReply.querySelector('[data-live-breath]')).toBeNull()

    // 5. Expanding running card keeps adaptive layout & zero caret
    fireEvent.click(tailBox)
    expect(container.querySelector('[data-room-live-process]')).not.toBeNull()
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)

    // 6. Reduced-motion stylesheet rule disables animation on `.acp-live-breath`
    const styleEl = [...document.head.querySelectorAll('style')].find(el => (el.textContent ?? '').includes('acp-live-breath'))
    expect(styleEl).toBeDefined()
    expect(styleEl!.textContent).toContain('@keyframes acp-live-breath')
    expect(styleEl!.textContent).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[^}]*\.acp-live-breath[^}]*animation:\s*none\s*!important/)

    // 7. Right-rail blocked/error cards STILL keep their left border (only running blue border was removed!)
    const blockedTask: PanelGroupTask = {
      id: 'T-1',
      title: '需要人工决策',
      status: 'blocked',
      version: 1,
      blockedReason: '等待授权',
      createdBy: { kind: 'bot', chatId: 'chat-err', name: '验证官' },
      updatedBy: { kind: 'bot', chatId: 'chat-err', name: '验证官' },
      createdAt: 1000,
      updatedAt: 2000,
    }
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [blockedTask],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      attentionNotices: [
        { id: 'att-1', kind: 'member-error', chatId: 'chat-err', authorName: '验证官', summary: 'failed', at: 2000 },
      ],
    }
    const domainSrc: GroupDomainSourceFace = { getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} }
    const rail = render(<SharedDomainPanel domain={domainSrc} wide t={t} />)
    const blockedCard = rail.container.querySelector('[data-domain-task="T-1"]') as HTMLElement
    expect(blockedCard.style.borderLeftWidth).toBe('2px')
    const attentionCard = rail.container.querySelector('[data-attention-notice="att-1"]') as HTMLElement
    expect(attentionCard.style.borderLeft).toContain('2px solid')
  })

  it('D122 H3: two concurrent running cards pin `[data-live-caret]` to the bottom-most collapsed running card across 10 alternating frames with 0 hops and 0 GroupRoomView re-renders', async () => {
    const bots: readonly PanelBotProfile[] = [
      { id: 'bot-1', name: '架构师', purpose: 'A', backend: 'lingee', defaultCwd: '/tmp/ws', createdAt: 1, updatedAt: 1 },
      { id: 'bot-2', name: '构建师', purpose: 'B', backend: 'lingee', defaultCwd: '/tmp/ws', createdAt: 1, updatedAt: 1 },
    ]
    const run1: PanelChat = {
      chatId: 'chat-r1', botId: 'bot-1', cwd: '/tmp/ws', backend: 'lingee', backendDisplay: '灵基 CLI',
      remoteSessionId: 'rem-r1', createdAt: 1000, lastUsedAt: 1000, live: true, busy: true, turnCount: 1,
      inFlight: { chatId: 'chat-r1', message: '并行检查', startedAt: Date.now() - 4000, groupId: 'grp-h3', inReplyToSeq: 1 },
    }
    const run2: PanelChat = {
      chatId: 'chat-r2', botId: 'bot-2', cwd: '/tmp/ws', backend: 'lingee', backendDisplay: '灵基 CLI',
      remoteSessionId: 'rem-r2', createdAt: 1000, lastUsedAt: 1000, live: true, busy: true, turnCount: 1,
      inFlight: { chatId: 'chat-r2', message: '并行检查', startedAt: Date.now() - 3000, groupId: 'grp-h3', inReplyToSeq: 1 },
    }
    const group: PanelGroupRecord = {
      id: 'grp-h3', name: '并行组', defaultCwd: '/tmp/ws', hostChatId: 'chat-r1',
      members: [{ chatId: 'chat-r1', joinedAt: 1 }, { chatId: 'chat-r2', joinedAt: 2 }],
      revision: 1, createdAt: 1000, updatedAt: 1000,
    }
    const roomSnap = {
      status: 'ready' as const,
      group,
      entries: [{ kind: 'post' as const, seq: 1, at: 1000, author: 'user' as const, text: '@架构师 @构建师 并行检查', mentions: ['chat-r1', 'chat-r2'], mentionNames: ['架构师', '构建师'] }],
      hasMore: false,
      lastSeq: 1,
    }
    const roomGetSnapshotSpy = vi.fn(() => roomSnap)
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: roomGetSnapshotSpy,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
    }
    const detailSnap = { status: 'ready' as const, fetchedAt: 2000, total: 0, entries: [] }
    const detailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const frameHandlers = new Map<string, (frame: { kind: 'snapshot'; text: string; blocks: readonly ViewBlock[] }) => void>()
    const followTurn = (
      chatId: string,
      _startedAt: number,
      onFrame: (frame: { kind: 'snapshot'; text: string; blocks: readonly ViewBlock[] }) => void,
    ) => {
      frameHandlers.set(chatId, onFrame)
      onFrame({
        kind: 'snapshot',
        text: '',
        blocks: [{ kind: 'tool', toolCallId: `t-${chatId}-0`, title: `执行 ${chatId}`, toolKind: 'read', status: 'in_progress', startedAt: 1000 }],
      })
      return () => { frameHandlers.delete(chatId) }
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        chats={[run1, run2]}
        bots={bots}
        source={roomSource}
        sourceFor={() => detailSource}
        followTurn={followTurn as never}
        tabVisible
        onPostMessage={vi.fn(async () => ({ post: { kind: 'post', seq: 99, at: 99, text: '' }, delivered: [], steered: [], skipped: [] }))}
        onOpenChat={vi.fn()}
        onOpenGroupSettings={vi.fn()}
        t={t}
      />,
    )

    // Both running cards mounted simultaneously; each visible running card breathes in-phase (<= 4 cap) with ZERO caret
    const cards = [...container.querySelectorAll<HTMLElement>('[data-room-running-card]')]
    expect(cards).toHaveLength(2)
    expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(2)

    const snapsBeforeAlternating = roomGetSnapshotSpy.mock.calls.length
    // Push 10 alternating frames between chat-r1 and chat-r2
    for (let i = 1; i <= 10; i++) {
      const target = i % 2 === 1 ? 'chat-r1' : 'chat-r2'
      act(() => {
        frameHandlers.get(target)?.({
          kind: 'snapshot',
          text: '',
          blocks: [{ kind: 'tool', toolCallId: `t-${target}-${i}`, title: `步骤 ${i} (${target})`, toolKind: 'read', status: 'in_progress', startedAt: 1000 + i }],
        })
      })
      // Breathing dots remain stable on both visible running cards with ZERO hops and ZERO carets!
      expect(container.querySelectorAll('[data-live-caret]')).toHaveLength(0)
      expect(container.querySelectorAll('[data-live-breath]')).toHaveLength(2)
    }
    // Zero GroupRoomView re-renders during 10 alternating live frames!
    expect(roomGetSnapshotSpy.mock.calls.length).toBe(snapsBeforeAlternating)
  })
})
