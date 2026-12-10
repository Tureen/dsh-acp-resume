// @vitest-environment jsdom
/**
 * D100 Workbench UI & Group Room jsdom tests covering Rubric Dimensions B, C, D, F, G, H:
 * - Left rail 3 sections (`组` / `Bots` / `快速直聊`), empty sections hidden, Bot strictly 1 row.
 * - Unified `+` menu (`新建 Bot` / `新建组` / `快速直聊`) & official `Modal` (`closeLabel`, `data-modal-autofocus`).
 * - Control ⑤: Collapsed reply cards mount ZERO `[data-turn-blocks]` / `[data-tool-row]`,
 *   and expanding a second card collapses the first so AT MOST ONE `TurnBlocks` is mounted in the room!
 * - `@` autocomplete: `ArrowDown` + `Enter` inserts `@name ` without submitting; IME composition
 *   (`compositionStart` / `isComposing`) does NOT submit or pick; unmentioned submit posts memo.
 * - Reference stability: `reconcileList` keeps unchanged room entry objects identical across polls (D62).
 * - Static list `StateDot` (`data-dot-still`, D56).
 *
 * @module dsh-acp-resume/tests/d100-workbench-ui.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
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
    open?: boolean; anchor?: ReactNode; items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]; children?: ReactNode; onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {(items ?? []).map(item => item.type ? null : (
            <button key={item.id} type="button" role="menuitem" disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>{item.label}</button>
          ))}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, disabledReason, onSelect }: { children?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} title={disabled ? disabledReason : undefined} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  Modal: ({ open, title, closeLabel, children, footer, onClose }: {
    open: boolean; title: string; closeLabel: string; children?: ReactNode; footer?: ReactNode; onClose: () => void
  }) => open ? (
    <div role="dialog" aria-label={title} data-modal="" data-close-label={closeLabel}>
      <button type="button" aria-label={closeLabel} onClick={onClose}>×</button>
      <div>{children}</div>
      <div>{footer}</div>
    </div>
  ) : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children }: { children?: ReactNode }) => <span data-tag="">{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { reconcileList, roomEntryEqual } from '../src/client/workbench-source.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  FeatureStore,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const readyFeaturesView = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' },
}
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesView,
  subscribe: () => () => {},
  refresh: async () => {},
}

function makeDetailSource(chat: PanelChat, blocksCount = 2): DetailSource {
  const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, fetchedAt: 10_000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async (seq: number) => ({
      seq,
      kind: 'turn',
      message: 'msg',
      output: 'done',
      blocks: Array.from({ length: blocksCount }, (_, idx) => ({
        kind: 'tool' as const,
        toolCallId: `tool-${seq}-${idx}`,
        title: `Run check ${seq}-${idx}`,
        status: 'completed' as const,
        kindName: 'execute',
      })),
    }),
  }
}

afterEach(() => {
  cleanup()
})

describe('D100 Workbench UI & Group Room', () => {
  it('Control ⑤: collapsed reply cards mount ZERO TurnBlocks/tool rows, and expanding a second reply keeps max 1 TurnBlocks in DOM', async () => {
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/Users/dev/frontend', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const chatB: PanelChat = { chatId: 'chat-b', remoteSessionId: 'r-b', cwd: '/Users/dev/backend', active: true, lastActive: 2000, direct: true, botId: 'bot-b', groupId: 'grp-1', groupContextUnavailable: true }
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'Frontend', purpose: 'UI', defaultCwd: '/Users/dev/frontend', createdAt: 1, updatedAt: 1 },
      { id: 'bot-b', name: 'Backend', purpose: 'API', defaultCwd: '/Users/dev/backend', createdAt: 1, updatedAt: 1 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Release Desk',
      defaultCwd: '/Users/dev/frontend',
      members: [{ chatId: 'chat-a' }, { chatId: 'chat-b' }],
      createdAt: 1,
      updatedAt: 1,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1000, author: 'user', text: '@Frontend @Backend review PR', mentions: ['chat-a', 'chat-b'], mentionNames: ['Frontend', 'Backend'] },
      { seq: 2, kind: 'reply', at: 1500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: 'Frontend', cwd: '/Users/dev/frontend', turnSeq: 1, output: 'UI looks clean', stopReason: 'completed', durationMs: 1200 },
      { seq: 3, kind: 'reply', at: 1800, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-b', authorName: 'Backend', cwd: '/Users/dev/backend', turnSeq: 1, output: 'API migration safe', stopReason: 'completed', durationMs: 900 },
    ]
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries, fetchedAt: 2000 }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const detailA = makeDetailSource(chatA)
    const detailB = makeDetailSource(chatB)

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={bots}
        tabVisible
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Collapsed state: ZERO TurnBlocks and ZERO tool rows mounted in DOM!
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)
    expect(container.querySelectorAll('[data-tool-row]').length).toBe(0)
    // Codex honest badge rendered without mentioning internal terms like `mcpServers`.
    expect(container.querySelector('[data-room-codex-notice="chat-b"]')).not.toBeNull()
    expect(container.textContent).not.toContain('mcpServers')

    // Expand reply #2 -> mounts exactly ONE TurnBlocks.
    const toggles = container.querySelectorAll('[data-disclosure-toggle]')
    expect(toggles.length).toBe(2)
    fireEvent.click(toggles[0]!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(1)
    })

    // Expand reply #3 -> auto-collapses reply #2, STILL at most ONE TurnBlocks in the entire room!
    fireEvent.click(toggles[1]!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(1)
    })
    const openDisclosures = container.querySelectorAll('[data-disclosure][data-open]')
    expect(openDisclosures.length).toBe(1)
  })

  it('@ autocomplete picks member on Enter without submitting, respects IME composition, and posts memo without @', async () => {
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/repo/a', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const chatB: PanelChat = { chatId: 'chat-b', remoteSessionId: 'r-b', cwd: '/repo/b', active: true, lastActive: 2000, direct: true, botId: 'bot-b', groupId: 'grp-1' }
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'Frontend', purpose: 'UI', createdAt: 1, updatedAt: 1 },
      { id: 'bot-b', name: 'Backend', purpose: 'API', createdAt: 1, updatedAt: 1 },
    ]
    const group: PanelGroupRecord = { id: 'grp-1', name: 'Desk', members: [{ chatId: 'chat-a' }, { chatId: 'chat-b' }], createdAt: 1, updatedAt: 1 }
    const emptyRoomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], fetchedAt: 2000 }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => emptyRoomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: [], skipped: [] }))

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(chatA)}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    // Type '@' -> popover opens with ONLY the 2 group members.
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } })
    expect(container.querySelector('[data-room-mention-popover]')).not.toBeNull()
    expect(container.querySelectorAll('[role="option"]').length).toBe(2)

    // ArrowDown -> select Backend -> Enter inserts `@Backend ` and does NOT submit!
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPostMessage).not.toHaveBeenCalled()
    expect(input.value).toBe('@Backend ')
    expect(container.querySelector('[data-room-mention-popover]')).toBeNull()

    // IME composition: Enter while composing must NOT submit!
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onPostMessage).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)

    // Unmentioned memo post submits cleanly.
    fireEvent.change(input, { target: { value: 'Plain room memo', selectionStart: 15 } })
    expect(container.querySelector('[data-room-wake-hint]')?.textContent).toContain('备忘')
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPostMessage).toHaveBeenCalledTimes(1)
    expect(onPostMessage).toHaveBeenCalledWith('grp-1', 'Plain room memo')
  })

  it('MainMonitor left rail renders 3 sections (empty hidden), strictly 1 row per Bot, unified + menu, and official Modal with closeLabel + data-modal-autofocus', async () => {
    const botChat1: PanelChat = { chatId: 'chat-b1', remoteSessionId: 'r1', cwd: '/repo/a', active: true, lastActive: 5000, direct: true, botId: 'bot-1' }
    const botChat2: PanelChat = { chatId: 'chat-b2', remoteSessionId: 'r2', cwd: '/repo/a', active: false, lastActive: 3000, direct: true, botId: 'bot-1' }
    const quickChat: PanelChat = { chatId: 'chat-q1', remoteSessionId: 'rq', cwd: '/repo/q', active: true, lastActive: 4000, direct: true, label: 'Quicky' }
    const bots: PanelBotProfile[] = [
      { id: 'bot-1', name: 'Architect', purpose: 'Designs systems', defaultCwd: '/repo/a', createdAt: 1, updatedAt: 5000 },
    ]
    const groups: PanelGroupRecord[] = [
      { id: 'grp-1', name: 'War Room', defaultCwd: '/repo/a', members: [{ chatId: 'chat-b1' }], createdAt: 1, updatedAt: 6000 },
    ]
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [botChat1, botChat2, quickChat], fetchedAt: 7000 }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups, fetchedAt: 7000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group: groups[0]!, entries: [], fetchedAt: 7000 }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={selector => selector(chatsSnap)}
        sourceFor={id => makeDetailSource(id === 'chat-q1' ? quickChat : botChat1)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={{
          start: async () => ({ chatId: 'chat-new', backend: 'default', backendDisplay: 'kiro' }),
          send: async () => ({ direct: true }),
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
          createBot: async () => ({ bot: bots[0]! }),
          createGroup: async () => groups[0]!,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        t={t}
      />,
    )

    // 3 sections visible when populated.
    expect(container.querySelector('[data-workbench-section="groups"]')).not.toBeNull()
    expect(container.querySelector('[data-workbench-section="bots"]')).not.toBeNull()
    expect(container.querySelector('[data-workbench-section="quick-direct"]')).not.toBeNull()

    // Bot occupies strictly ONE row in left rail (even though bot-1 has 2 sessions!).
    const botRows = container.querySelectorAll('[data-workbench-section="bots"] li')
    expect(botRows.length).toBe(1)

    // All dots in the left rail carry `data-dot-still` (D56 zero running animations in rail).
    const railDots = container.querySelectorAll('[data-monitor-list] [data-dot]')
    expect(railDots.length).toBeGreaterThan(0)
    for (const dot of railDots) {
      expect(dot.hasAttribute('data-dot-still')).toBe(true)
    }

    // Unified `+` menu opens Create Bot modal with `closeLabel` and `data-modal-autofocus`.
    fireEvent.click(container.querySelector('[data-workbench-new-trigger]')!)
    fireEvent.click(screen.getByText(zh.workbenchNewBot))
    const dialog = container.querySelector('[data-modal]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('data-close-label')).toBe(zh.dismiss)
    expect(dialog?.querySelector('[data-modal-autofocus]')).not.toBeNull()
  })

  it('reconcileList preserves unchanged room entry object references across JSON poll frames (D62)', () => {
    const first: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 100, author: 'user', text: '@A hi', mentions: ['c1'], mentionNames: ['A'] },
      { seq: 2, kind: 'reply', at: 200, inReplyToSeq: 1, chatId: 'c1', authorName: 'A', cwd: '/a', turnSeq: 1, output: 'ok', stopReason: 'completed' },
    ]
    const polledClone = JSON.parse(JSON.stringify(first)) as PanelGroupRoomEntry[]
    const same = reconcileList(first, polledClone, e => e.seq, roomEntryEqual)
    expect(same.changed).toBe(false)
    expect(same.items).toBe(first)

    const withNew = [...polledClone, { seq: 3, kind: 'post' as const, at: 300, author: 'user' as const, text: 'next', mentions: [] }]
    const updated = reconcileList(first, withNew, e => e.seq, roomEntryEqual)
    expect(updated.changed).toBe(true)
    expect(updated.items[0]).toBe(first[0])
    expect(updated.items[1]).toBe(first[1])
  })
})
