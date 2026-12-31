// @vitest-environment jsdom
/**
 * D101-B / D101-C Shared Domain Panel & GroupRoomView outer-shell jsdom tests:
 * - Mutation ⑤ guard: `SharedDomainPanel` is strictly read-only for humans (ZERO `<input>`, `<textarea>`, `contenteditable`, or edit buttons).
 * - Two `DisclosureRow`s («群组工作事项» + «黑板»): `blocked` pinned at top, `AI` tags, folded `已完成`/`已删除` and collapsed boards UNMOUNTED (D62/D77).
 * - Safety escape hatches (`清空此黑板` / `彻底清除`) behind `⋯` Menu -> warning `Modal` confirmation only.
 * - `RoomActivityChips` renders below `GroupReplyCard` with amber highlight on `task-blocked`, clicking highlights target in panel; `原帖` jumps to `[data-room-post]`.
 * - Wide layout (>= 820px) defaults expanded; narrow layout switches via top `对话 | 共享域` tabs.
 *
 * @module dsh-acp-resume/tests/d101-shared-domain-ui.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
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
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {(items ?? []).map(item => item.type ? null : (
            <button key={item.id} type="button" role="menuitem" data-menu-item-id={item.id} disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>,
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, title, description, tone, closeLabel, children, footer, onClose }: {
    open: boolean; title: string; description?: string; tone?: string; closeLabel: string; children?: ReactNode; footer?: ReactNode; onClose: () => void
  }) => open ? (
    <div role="dialog" aria-label={title} data-modal="" data-modal-tone={tone ?? ''} data-close-label={closeLabel}>
      <button type="button" aria-label={closeLabel} onClick={onClose}>×</button>
      {description ? <p data-modal-description="">{description}</p> : null}
      <div>{children}</div>
      <div>{footer}</div>
    </div>
  ) : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupDomainSnapshot,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupBoard,
  PanelGroupRecord,
  PanelGroupTask,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeSampleDomain(): GroupDomainSnapshot {
  const lead = { kind: 'bot' as const, chatId: 'chat-a', name: 'Lead' }
  const ops = { kind: 'bot' as const, chatId: 'chat-b', name: 'Ops' }
  const tasks: PanelGroupTask[] = [
    {
      id: 'T-1',
      title: 'Fix OAuth redirect loop',
      status: 'todo',
      createdBy: lead,
      updatedBy: lead,
      createdAt: 1000,
      updatedAt: 1000,
      version: 1,
    },
    {
      id: 'T-2',
      title: 'Deploy DB migration',
      status: 'blocked',
      assigneeChatId: 'chat-b',
      assigneeName: 'Ops',
      blockedReason: 'Waiting for staging credentials',
      blockedOn: 'Lead',
      createdBy: lead,
      updatedBy: ops,
      sourcePostSeq: 1,
      createdAt: 2000,
      updatedAt: 3000,
      version: 3,
    },
    {
      id: 'T-3',
      title: 'Implement health check',
      status: 'doing',
      assigneeChatId: 'chat-a',
      assigneeName: 'Lead',
      createdBy: lead,
      updatedBy: lead,
      createdAt: 2100,
      updatedAt: 2500,
      version: 2,
    },
    {
      id: 'T-4',
      title: 'Bootstrap repo',
      status: 'done',
      outcome: 'Merged PR #12',
      createdBy: lead,
      updatedBy: lead,
      createdAt: 500,
      updatedAt: 900,
      version: 2,
    },
  ]
  const deletedTasks: PanelGroupTask[] = [
    {
      id: 'T-5',
      title: 'Old spike',
      status: 'todo',
      createdBy: lead,
      updatedBy: lead,
      deletedAt: 4000,
      deletedBy: lead,
      deleteReason: 'Out of scope',
      createdAt: 400,
      updatedAt: 4000,
      version: 2,
    },
  ]
  const boards: PanelGroupBoard[] = [
    {
      chatId: 'chat-a',
      botId: 'bot-a',
      authorName: 'Lead',
      content: '## 结论\nAPI schema frozen.\n\n## 进行中\n- T-3 health check\n\n## 坑\n- Avoid legacy header',
      updatedAt: 3500,
      bytes: 88,
      sourcePostSeq: 1,
    },
    {
      chatId: 'chat-b',
      botId: 'bot-b',
      authorName: 'Ops',
      content: '',
      bytes: 0,
    },
  ]
  return { status: 'ready', tasksRevision: 5, tasks, deletedTasks, boards }
}

afterEach(() => {
  cleanup()
})

describe('D101-B / D101-C SharedDomainPanel & GroupRoomView outer shell', () => {
  it('Mutation ⑤ guard + D62/D77 unmount + blocked pinning + safety warning modals', async () => {
    const clearBoard = vi.fn(async () => {})
    const purgeTask = vi.fn(async () => {})
    const jumpToPost = vi.fn()
    const snap = makeSampleDomain()
    const domainSource = {
      groupId: 'grp-1',
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <SharedDomainPanel
        domain={domainSource}
        wide
        t={t}
        onClearBoard={clearBoard}
        onPurgeTask={purgeTask}
        onJumpToPost={jumpToPost}
      />,
    )

    // Mutation ⑤ HARD INVARIANT: ZERO editable form controls or contenteditable elements for humans!
    expect(container.querySelectorAll('input, textarea, select, [contenteditable="true"]')).toHaveLength(0)

    // D105 Kanban order: doing (T-3) -> blocked (T-2) -> todo (T-1) -> done (T-4 visible as compact row)!
    const renderedTaskIds = [...container.querySelectorAll('[data-domain-task]')].map(el => el.getAttribute('data-domain-task'))
    expect(renderedTaskIds).toEqual(['T-3', 'T-2', 'T-1', 'T-4'])

    // Done (T-4) is visible in compact 1-line Kanban row; Deleted (T-5) stays unmounted while folded!
    expect(container.querySelector('[data-domain-task="T-4"][data-domain-task-compact]')).not.toBeNull()
    expect(container.querySelector('[data-domain-task="T-5"]')).toBeNull()
    // Internal T-N IDs never surface as visible text in task cards (D105).
    expect(container.querySelector('[data-shared-domain-section="tasks"]')?.textContent).not.toMatch(/\bT-\d+\b/)

    // AI provenance badge (`AI`) present on tasks (R1 1C slimmed redundant tags on boards)
    const aiTags = [...container.querySelectorAll('[data-tag]')].filter(el => el.textContent === zh.sharedDomainAiBadge)
    expect(aiTags.length).toBeGreaterThanOrEqual(3)

    // D211: Boards section starts folded by default (unmounted); click disclosure to expand before inspecting board cards.
    expect(container.querySelector('[data-shared-domain-boards-body]')).toBeNull()
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)

    // Collapsed board MUST NOT mount full markdown body (D62/D77), expanding mounts it!
    expect(container.querySelector('[data-domain-board-full="chat-a"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-domain-board-toggle="chat-a"]')!)
    expect(container.querySelector('[data-domain-board-full="chat-a"]')?.textContent).toContain('API schema frozen')

    // D103 information density: permission rule stated ONCE in header only; zero repeated permission text in subtitles/cards.
    expect(container.textContent).toContain(zh.sharedDomainReadOnlyHint)
    expect(container.textContent).not.toContain('所有人可读写')
    expect(container.textContent).not.toContain(zh.boardOwnerWritable)
    expect(container.textContent).not.toContain('认领：')

    // Jump to source post moved into `⋯` menu (D103) and still calls onJumpToPost(1).
    fireEvent.click(container.querySelector('[data-domain-task-menu="T-2"]')!)
    fireEvent.click(container.querySelector('[data-menu-item-id="jump-post"]')!)
    expect(jumpToPost).toHaveBeenCalledWith(1)

    // Safety escape hatch: open `⋯` menu on Lead's board -> click「清空此黑板」-> opens warning Modal -> confirm triggers clearBoard
    fireEvent.click(container.querySelector('[data-domain-board-menu="chat-a"]')!)
    fireEvent.click(container.querySelector('[data-menu-item-id="clear"]')!)
    const boardModal = container.querySelector('[data-modal]')!
    expect(boardModal).not.toBeNull()
    expect(boardModal.getAttribute('data-modal-tone')).toBe('warning')
    expect(boardModal.querySelectorAll('input, textarea')).toHaveLength(0)
    expect(clearBoard).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(container.querySelector('[data-domain-confirm-clear-board]')!)
    })
    expect(clearBoard).toHaveBeenCalledWith('chat-a')

    // Safety escape hatch: open `⋯` menu on task T-2 -> click「彻底清除」-> warning Modal -> confirm triggers purgeTask
    fireEvent.click(container.querySelector('[data-domain-task-menu="T-2"]')!)
    fireEvent.click(container.querySelector('[data-menu-item-id="purge"]')!)
    expect(purgeTask).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(container.querySelector('[data-domain-confirm-purge-task]')!)
    })
    expect(purgeTask).toHaveBeenCalledWith('T-2')
  })

  it('GroupRoomView outer shell: wide layout expands SharedDomainPanel by default, renders amber RoomActivityChips below reply, and toggles cleanly', () => {
    const domainSnap = makeSampleDomain()
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/repo', active: true, lastActive: 1000, direct: true, botId: 'bot-a' }
    const botA: PanelBotProfile = { id: 'bot-a', name: 'Lead', defaultCwd: '/repo', createdAt: 1, updatedAt: 1 }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Release',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: 'Lead' }],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }
    const roomSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      entries: [
        { kind: 'post', seq: 1, text: 'Check DB migration status', mentions: ['chat-a'], mentionNames: ['Lead'], routedToHost: true, timestamp: 1000 },
        {
          kind: 'reply',
          seq: 2,
          inReplyToSeq: 1,
          chatId: 'chat-a',
          authorName: 'Lead',
          cwd: '/repo',
          turnSeq: 1,
          output: 'Migration is blocked on staging credentials.',
          stopReason: 'completed',
          timestamp: 2000,
          activities: [
            { kind: 'task-blocked', targetId: 'T-2', summary: 'T-2 Deploy DB migration' },
            { kind: 'board-updated', targetId: 'chat-a', summary: 'Lead' },
          ],
        },
      ],
    }

    const source: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      domain: {
        getSnapshot: () => domainSnap,
        subscribe: () => () => {},
        refresh: async () => {},
      },
      clearBoard: async () => {},
      purgeTask: async () => {},
    }

    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA, turns: [], hasMore: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      turnDetail: async () => null,
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={source}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({
          post: { kind: 'post', seq: 3, text: '', mentionedChatIds: [], timestamp: 3000 },
          wokenChatIds: [],
          steeredChatIds: [],
          skippedBusyChatIds: [],
        })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Wide layout (default in jsdom when no ResizeObserver shrinks it): SharedDomainPanel is mounted & expanded!
    expect(container.querySelector('[data-shared-domain-panel]')).not.toBeNull()

    // Activity chips render strictly BELOW reply with task-blocked chip showing clean title (zero T-N internal ID per D105)!
    const chips = container.querySelectorAll('[data-room-activity-chip]')
    expect(chips).toHaveLength(2)
    expect(chips[0]?.getAttribute('data-room-activity-chip')).toBe('task-blocked')
    expect(chips[0]?.textContent).toContain('Deploy DB migration')
    expect(chips[0]?.textContent).not.toMatch(/\bT-\d+\b/)

    // Clicking activity chip opens SharedDomainPanel (already open) & does not crash
    fireEvent.click(chips[0]!)
    expect(container.querySelector('[data-domain-task="T-2"]')).not.toBeNull()

    // DESIGN-SYSTEM §七: SharedDomainPanel is a permanent FIXED right column (ZERO toggle button, ZERO tab switch)!
    expect(container.querySelector('[data-room-domain-toggle]')).toBeNull()
    expect(container.querySelector('[data-room-tab-domain]')).toBeNull()
    expect(container.querySelector('[data-shared-domain-panel]')).not.toBeNull()
  })
})
