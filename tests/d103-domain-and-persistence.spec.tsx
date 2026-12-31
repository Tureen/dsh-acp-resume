// @vitest-environment jsdom
/**
 * D103 Final Additions:
 * 1. Shared Domain Right Panel information de-duplication & compact empty boards
 *    ("Rule stated once" principle, human read-only invariant preserved).
 * 2. Persistent selection & composer drafts across unmount/remount (`MainMonitor`,
 *    `GroupRoomView`, `ChatDetail` `DetailComposer`), including:
 *    - Mutation ①: unmount -> remount restores saved Group / Bot / legacy chat selection.
 *    - Mutation ②: deleted saved Group/Bot gracefully falls back (zero white screen) &
 *      transient `loading` state never clobbers saved selection.
 *    - Mutation ③: half-typed composer draft survives unmount/remount and clears on send.
 *
 * @module dsh-acp-resume/tests/d103-domain-and-persistence.spec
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
  IconChevronRightOutlineRegular: () => <svg data-icon="chevron-right" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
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
  Modal: ({ open, title, children, footer, onClose }: {
    open: boolean; title: string; children?: ReactNode; footer?: ReactNode; onClose: () => void
  }) => open ? (
    <div role="dialog" aria-label={title} data-modal="">
      <button type="button" onClick={onClose}>×</button>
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

import { MainMonitor, MONITOR_SELECTION_STORAGE_KEY, WORKBENCH_SELECTION_STORAGE_KEY } from '../src/client/MainMonitor.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { COMPOSER_DRAFTS_STORAGE_KEY, groupDraftKey, chatDraftKey, readComposerDraft, saveMainSelection } from '../src/client/draft-storage.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  FeatureStore,
  GroupDomainSnapshot,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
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

const readyFeaturesSnap = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true, d100Enabled: true, startToolName: 'acp_chat_start' },
}
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesSnap,
  subscribe: () => () => {},
  refresh: async () => {},
}

function makeFixtures() {
  const bots: PanelBotProfile[] = [
    { id: 'bot-a', name: 'Architect', defaultCwd: '/repo-a', createdAt: 1, updatedAt: 1 },
    { id: 'bot-b', name: 'Reviewer', defaultCwd: '/repo-b', createdAt: 2, updatedAt: 2 },
  ]
  const chats: PanelChat[] = [
    { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/repo-a', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1', groupName: 'Alpha', turnCount: 1 },
    { chatId: 'chat-b', remoteSessionId: 'r-b', cwd: '/repo-b', active: true, lastActive: 1000, direct: true, botId: 'bot-b', groupId: 'grp-2', groupName: 'Beta', turnCount: 1 },
  ]
  const groups: PanelGroupRecord[] = [
    { id: 'grp-1', name: 'Alpha', hostChatId: 'chat-a', members: [{ chatId: 'chat-a', displayName: 'Architect' }], createdAt: 1, updatedAt: 2, revision: 1 },
    { id: 'grp-2', name: 'Beta', hostChatId: 'chat-b', members: [{ chatId: 'chat-b', displayName: 'Reviewer' }], createdAt: 1, updatedAt: 3, revision: 1 },
  ]
  const makeRoom = (group: PanelGroupRecord): GroupRoomSourceFace => {
    const snap: GroupRoomSnapshot = { status: 'ready', group, entries: [] }
    const dom: GroupDomainSnapshot = { status: 'ready', tasksRevision: 1, tasks: [], deletedTasks: [], boards: [] }
    return {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      domain: { getSnapshot: () => dom, subscribe: () => () => {}, refresh: async () => {} },
      clearBoard: async () => {},
      purgeTask: async () => {},
    }
  }
  const makeDetail = (chat: PanelChat): DetailSource => {
    const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, olderCount: 0, loadingOlder: false }
    return {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }
  }
  const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups }
  const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
  const chatsSnap: ChatsSnapshot = { status: 'ready', chats, fetchedAt: 3000 }
  const rooms = new Map(groups.map(g => [g.id, makeRoom(g)]))
  const details = new Map(chats.map(c => [c.chatId, makeDetail(c)]))
  const workbench = {
    start: async () => ({ chatId: 'chat-a', backend: 'default' }),
    send: async () => ({ direct: true as const }),
    steer: async () => ({ queued: true }),
    close: async () => {},
    purge: async () => ({}),
    settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
    postGroupMessage: async () => ({ wokenChatIds: ['chat-a'], steeredChatIds: [], skipped: [] }),
  }
  return { bots, chats, groups, wbSource, chatsSnap, rooms, details, workbench }
}

afterEach(() => {
  cleanup()
  globalThis.localStorage?.clear()
})

describe('D103 SharedDomainPanel de-duplication & MainMonitor persistence', () => {
  it('SharedDomainPanel states permission rule once in header, omits repeated card permissions, and collapses empty boards', () => {
    const jumpToPost = vi.fn()
    const snap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 2,
      tasks: [],
      deletedTasks: [],
      boards: [
        { chatId: 'chat-a', botId: 'bot-a', authorName: 'Architect', content: '## 结论\nAPI frozen.', bytes: 24, updatedAt: 2000, sourcePostSeq: 5 },
        { chatId: 'chat-b', botId: 'bot-b', authorName: 'Reviewer', content: '', bytes: 0 },
      ],
    }
    const { container } = render(
      <SharedDomainPanel
        domain={{ getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }}
        wide
        t={t}
        onClearBoard={async () => {}}
        onJumpToPost={jumpToPost}
      />,
    )

    // Strictly human read-only (0 form controls).
    expect(container.querySelectorAll('input, textarea, select, [contenteditable="true"]')).toHaveLength(0)

    // Permission hint appears ONCE (in header), never repeated in subtitles or board cards.
    expect(container.textContent).toContain(zh.sharedDomainReadOnlyHint)
    expect(container.textContent).not.toContain('所有人可读写')
    expect(container.textContent).not.toContain(zh.boardOwnerWritable)
    expect(container.textContent).toContain(zh.sharedDomainTasksEmpty)

    // D211: Boards start collapsed by default; expand to inspect empty & populated board cards.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)

    // Empty board renders as a single compact row with title tooltip & zero AI badge or expand toggle.
    const emptyRow = container.querySelector('[data-domain-board-empty="chat-b"]')!
    expect(emptyRow).not.toBeNull()
    expect(emptyRow.getAttribute('title')).toBe(zh.boardOwnerWritable)
    expect(emptyRow.querySelector('[data-domain-board-toggle]')).toBeNull()

    // Populated board exposes「查看原帖」inside `⋯` menu (not inline).
    expect(container.querySelector('[data-domain-jump-post]')).toBeNull()
    fireEvent.click(container.querySelector('[data-domain-board-menu="chat-a"]')!)
    fireEvent.click(container.querySelector('[data-menu-item-id="jump-post"]')!)
    expect(jumpToPost).toHaveBeenCalledWith(5)
  })

  it('Mutation ① guard: selected Group and Bot survive unmount -> remount via localStorage', () => {
    const f = makeFixtures()
    const props = {
      features: readyFeatures,
      useChats: <T,>(sel: (s: ChatsSnapshot) => T) => sel(f.chatsSnap),
      sourceFor: (id: string) => f.details.get(id)!,
      workbenchState: f.wbSource,
      groupRoomSourceFor: (gid: string) => f.rooms.get(gid)!,
      workbench: f.workbench,
      t,
    }

    // Mount 1: defaults to Alpha (grp-1), user clicks Beta (grp-2)
    const first = render(<MainMonitor {...props} />)
    expect(first.container.querySelector('[data-group-room]')?.getAttribute('data-group-room')).toBe('grp-1')
    fireEvent.click(first.container.querySelector('[data-group-row="grp-2"]')!)
    expect(first.container.querySelector('[data-group-room]')?.getAttribute('data-group-room')).toBe('grp-2')
    first.unmount()

    // Mount 2: MUST restore Beta (grp-2), NOT reset to Alpha (grp-1)!
    const second = render(<MainMonitor {...props} />)
    expect(second.container.querySelector('[data-group-room]')?.getAttribute('data-group-room')).toBe('grp-2')

    // S1 (D107): Click Bot member avatar Reviewer inside Beta -> enters Focus Direct View -> unmount -> remount MUST restore Focus Direct View on Reviewer!
    fireEvent.click(second.container.querySelector('[data-group-avatar="chat-b"]')!)
    expect(second.container.querySelector('[data-group-room="grp-2"]')).not.toBeNull()
    expect(second.container.querySelector('[data-room-focus-header="chat-b"]')).not.toBeNull()
    expect(second.container.textContent).toContain('Reviewer')
    second.unmount()

    const third = render(<MainMonitor {...props} />)
    expect(third.container.querySelector('[data-group-room="grp-2"]')).not.toBeNull()
    expect(third.container.querySelector('[data-room-focus-header="chat-b"]')).not.toBeNull()
    expect(third.container.textContent).toContain('Reviewer')
    third.unmount()
  })

  it('Mutation ① (legacy monitor): non-D100 MainMonitor also persists selected chat across unmount -> remount', () => {
    const f = makeFixtures()
    const legacyChatsSnap: ChatsSnapshot = { status: 'ready', chats: f.chats, fetchedAt: 3000 }
    const legacyProps = {
      features: readyFeatures,
      useChats: <T,>(sel: (s: ChatsSnapshot) => T) => sel(legacyChatsSnap),
      sourceFor: (id: string) => f.details.get(id)!,
      t,
    }
    saveMainSelection(MONITOR_SELECTION_STORAGE_KEY, { kind: 'chat', chatId: 'chat-b' })
    const rendered = render(<MainMonitor {...legacyProps} />)
    expect(rendered.container.querySelector('[data-monitor-chat="chat-b"]')?.getAttribute('aria-current')).toBe('true')
    rendered.unmount()
  })

  it('Mutation ② guard: deleted saved group falls back cleanly without white screen, and loading snapshot does not clobber saved selection', () => {
    const f = makeFixtures()

    // Case A: Saved group 'grp-deleted' no longer exists -> must fall back to grp-1 (never blank/crash).
    saveMainSelection(WORKBENCH_SELECTION_STORAGE_KEY, { kind: 'group', groupId: 'grp-deleted' })
    const fallbackView = render(
      <MainMonitor
        features={readyFeatures}
        useChats={sel => sel(f.chatsSnap)}
        sourceFor={id => f.details.get(id)!}
        workbenchState={f.wbSource}
        groupRoomSourceFor={gid => f.rooms.get(gid)!}
        workbench={f.workbench}
        t={t}
      />,
    )
    expect(fallbackView.container.querySelector('[data-group-room]')?.getAttribute('data-group-room')).toBe('grp-1')
    fallbackView.unmount()

    // Case B: Saved group 'grp-2', first render has status === 'loading' with empty lists -> must NOT wipe localStorage!
    saveMainSelection(WORKBENCH_SELECTION_STORAGE_KEY, { kind: 'group', groupId: 'grp-2' })
    const loadingWb: WorkbenchStateSnapshot = { status: 'loading', bots: [], groups: [] }
    const loadingChats: ChatsSnapshot = { status: 'loading', chats: [] }
    const loadingView = render(
      <MainMonitor
        features={readyFeatures}
        useChats={sel => sel(loadingChats)}
        sourceFor={id => f.details.get(id)!}
        workbenchState={{ getSnapshot: () => loadingWb, subscribe: () => () => {}, refresh: async () => {} }}
        groupRoomSourceFor={gid => f.rooms.get(gid)!}
        workbench={f.workbench}
        t={t}
      />,
    )
    expect(globalThis.localStorage.getItem(WORKBENCH_SELECTION_STORAGE_KEY)).toContain('grp-2')
    loadingView.unmount()

    // Remounting once data is ready restores grp-2!
    const restoredView = render(
      <MainMonitor
        features={readyFeatures}
        useChats={sel => sel(f.chatsSnap)}
        sourceFor={id => f.details.get(id)!}
        workbenchState={f.wbSource}
        groupRoomSourceFor={gid => f.rooms.get(gid)!}
        workbench={f.workbench}
        t={t}
      />,
    )
    expect(restoredView.container.querySelector('[data-group-room]')?.getAttribute('data-group-room')).toBe('grp-2')
    restoredView.unmount()
  })

  it('Mutation ③ guard: GroupRoomView & DetailComposer preserve half-typed drafts across unmount -> remount and clear on send', async () => {
    const f = makeFixtures()
    const postGroupMessage = vi.fn(async () => ({ wokenChatIds: ['chat-a'], steeredChatIds: [], skipped: [] }))
    const workbenchProps = {
      features: readyFeatures,
      useChats: <T,>(sel: (s: ChatsSnapshot) => T) => sel(f.chatsSnap),
      sourceFor: (id: string) => f.details.get(id)!,
      workbenchState: f.wbSource,
      groupRoomSourceFor: (gid: string) => f.rooms.get(gid)!,
      workbench: {
        start: async () => ({ chatId: 'chat-a', backend: 'default' }),
        send: async () => ({ direct: true as const }),
        steer: async () => ({ queued: true }),
        close: async () => {},
        purge: async () => ({}),
        settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
        postGroupMessage,
      },
      t,
    }

    // GroupRoomView: type draft -> unmount -> remount -> draft MUST still be there!
    const g1 = render(<MainMonitor {...workbenchProps} />)
    const roomInput1 = g1.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(roomInput1, { target: { value: '半截群组草稿' } })
    expect(readComposerDraft(groupDraftKey('grp-1'))).toBe('半截群组草稿')
    g1.unmount()

    const g2 = render(<MainMonitor {...workbenchProps} />)
    const roomInput2 = g2.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    expect(roomInput2.value).toBe('半截群组草稿')

    // Sending clears persisted draft!
    await act(async () => {
      fireEvent.click(g2.container.querySelector('[data-room-send]')!)
    })
    expect(postGroupMessage).toHaveBeenCalledTimes(1)
    expect(roomInput2.value).toBe('')
    expect(readComposerDraft(groupDraftKey('grp-1'))).toBe('')
    g2.unmount()

    // DetailComposer: type draft -> unmount -> remount -> draft MUST still be there -> send clears it!
    const sendMessage = vi.fn(async () => ({ direct: true as const }))
    const chat = f.chats[0]!
    const d1 = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={f.details.get(chat.chatId)!}
        tabVisible
        allowStandaloneDirect
        sendMessage={sendMessage}
        t={t}
      />,
    )
    const detailInput1 = d1.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(detailInput1, { target: { value: '半截私聊草稿' } })
    expect(readComposerDraft(chatDraftKey(chat.chatId))).toBe('半截私聊草稿')
    d1.unmount()

    const d2 = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={f.details.get(chat.chatId)!}
        tabVisible
        allowStandaloneDirect
        sendMessage={sendMessage}
        t={t}
      />,
    )
    const detailInput2 = d2.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    expect(detailInput2.value).toBe('半截私聊草稿')

    await act(async () => {
      fireEvent.click(d2.container.querySelector('[data-composer-submit]')!)
    })
    expect(sendMessage).toHaveBeenCalledWith(chat.chatId, '半截私聊草稿', false)
    expect(readComposerDraft(chatDraftKey(chat.chatId))).toBe('')
    expect(globalThis.localStorage.getItem(COMPOSER_DRAFTS_STORAGE_KEY)).toBeNull()
    d2.unmount()
  })
})
