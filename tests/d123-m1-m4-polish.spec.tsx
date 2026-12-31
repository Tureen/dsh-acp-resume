// @vitest-environment jsdom
/**
 * D123 M1–M4 Focus Direct Polish:
 * - M1: Focused Bot's board in SharedDomainPanel is NOT bordered/highlighted unless explicitly `highlighted`.
 * - M2: Focus Direct model trigger + popover align inside the breadcrumb column (left: 0, never covering right rail),
 *       and `<ChatSettingsForm>` remounts when `remoteSessionId` / `active` changes so reconnecting refreshes options.
 * - M3: Focus Direct back button displays the group name (`← <群名>`), and Focus Direct user bubbles omit redundant `→ <Bot>`.
 * - M4: Switching `focusChatId` clears staged attachments, updates VirtualizedFlowList `resetKey`, and focuses `[data-room-input]`.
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
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => undefined,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconArchiveOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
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
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatSettingsActions,
  DetailSource,
  GroupDomainSourceFace,
  GroupRoomSourceFace,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeChat(chatId: string, name: string, overrides: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId,
    remoteSessionId: `rem-${chatId}`,
    cwd: '/tmp/ws',
    backend: 'default',
    backendLabel: 'Default',
    createdAt: 1_000,
    lastActiveAt: 2_000,
    active: true,
    sessionModel: 'auto',
    turnCount: 1,
    direct: true,
    botId: `bot-${chatId}`,
    botName: name,
    ...overrides,
  }
}

function makeGroup(): PanelGroupRecord {
  return {
    id: 'grp-core',
    name: '核心研发组',
    hostChatId: 'chat-a',
    members: [
      { chatId: 'chat-a', botId: 'bot-chat-a', name: '架构师', joinedAt: 1_000 },
      { chatId: 'chat-b', botId: 'bot-chat-b', name: '构建师', joinedAt: 1_000 },
    ],
    createdAt: 1_000,
    updatedAt: 2_000,
  }
}

function makeRoomSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap = { status: 'ready' as const, group, entries }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    post: async () => ({ entry: { seq: 99, at: Date.now(), kind: 'post', author: 'user', text: 'x', mentions: [] }, targets: [] }),
    postToMember: async () => ({ entry: { seq: 99, at: Date.now(), kind: 'post', author: 'user', text: 'x', mentions: ['chat-a'], direct: true }, targetChatId: 'chat-a', mode: 'send' }),
    stopMember: async () => ({ stopped: false }),
    retryReply: async () => ({ retried: true }),
    uploadImage: async () => ({ path: 'img/a.png', name: 'a.png', mimeType: 'image/png', size: 12 }),
    uploadFile: async () => ({ path: 'files/note.txt', name: 'note.txt', mimeType: 'text/plain', size: 16 }),
    readImage: async () => ({ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }),
  }
}

function makeDetailSource(chatId: string): DetailSource {
  const snap = { status: 'ready' as const, turns: [] }
  return {
    chatId,
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async seq => ({
      kind: 'turn' as const,
      seq,
      at: 2_000,
      prompt: '请核对配置',
      output: '已核对完成。',
      stopReason: 'completed' as const,
      blocks: [],
    }),
  }
}

afterEach(() => {
  cleanup()
})

describe('D123 M1–M4 Focus Direct Polish', () => {
  it('M1: focused Bot board in SharedDomainPanel is NOT bordered/highlighted unless explicitly highlighted', () => {
    const domainSnap = {
      status: 'ready' as const,
      groupId: 'grp-core',
      tasks: [],
      deletedTasks: [],
      handoffs: [],
      pendingHandoffs: [],
      notices: [],
      boards: [
        {
          chatId: 'chat-a',
          botId: 'bot-chat-a',
          authorName: '架构师',
          content: '近况：正在收口 2.1.1',
          entries: [{ id: 'b1', at: 1_000, kind: 'current' as const, text: '正在收口 2.1.1' }],
          updatedAt: 1_000,
          bytes: 32,
        },
      ],
      version: 1,
    }
    const domain: GroupDomainSourceFace = {
      groupId: 'grp-core',
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container, rerender } = render(
      <SharedDomainPanel
        domain={domain}
        focusBot={{ chatId: 'chat-a', botId: 'bot-chat-a', name: '架构师', memory: '', memoryLoading: false }}
        t={t}
      />,
    )

    // D211: Boards start collapsed by default; expand to verify non-highlighted board card has no border.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    const boardCard = container.querySelector('[data-domain-board="chat-a"]') as HTMLElement
    expect(boardCard).not.toBeNull()
    expect(boardCard.getAttribute('data-board-highlighted')).toBeNull()
    expect(boardCard.style.outline).toBe('')

    // Explicit highlight still highlights the board when jumped to
    rerender(
      <SharedDomainPanel
        domain={domain}
        focusBot={{ chatId: 'chat-a', botId: 'bot-chat-a', name: '架构师', memory: '', memoryLoading: false }}
        highlighted={{ kind: 'board', id: 'chat-a', nonce: 1 }}
        t={t}
      />,
    )
    const highlightedCard = container.querySelector('[data-domain-board="chat-a"]') as HTMLElement
    expect(highlightedCard.getAttribute('data-board-highlighted')).toBe('true')
    expect(highlightedCard.style.outline).toContain('1.5px')
  })

  it('M2 + M3 + M4: left-anchored model popover remounts on session change, back button shows group name, user bubble omits redundant target tag, and switching focusChatId clears attachments + resets virtual key + focuses composer', async () => {
    const group = makeGroup()
    const entries: PanelGroupRoomEntry[] = [
      {
        seq: 1,
        at: 1_000,
        kind: 'post',
        author: 'user',
        text: '请核对配置',
        mentions: ['chat-a'],
        mentionNames: ['架构师'],
        direct: true,
      },
      {
        seq: 2,
        at: 2_000,
        kind: 'reply',
        chatId: 'chat-a',
        botId: 'bot-chat-a',
        authorName: '架构师',
        cwd: '/tmp/ws',
        inReplyToSeq: 1,
        turnSeq: 1,
        output: '已核对完成。',
        stopReason: 'completed',
      },
      {
        seq: 3,
        at: 3_000,
        kind: 'post',
        author: 'user',
        text: '构建师状态如何',
        mentions: ['chat-b'],
        mentionNames: ['构建师'],
        direct: true,
      },
    ]
    const source = makeRoomSource(group, entries)
    const readOptions = vi.fn(async () => ({
      active: true,
      model: { state: 'available' as const, current: 'auto', options: [{ value: 'auto', label: 'Auto' }] },
      effort: { state: 'unsupported' as const },
    }))
    const settings: ChatSettingsActions = {
      read: readOptions,
      change: vi.fn(async () => {}),
    }
    const detailA = makeDetailSource('chat-a')
    const detailB = makeDetailSource('chat-b')
    const chatA1 = makeChat('chat-a', '架构师', { remoteSessionId: 'rem-1' })
    const chatB = makeChat('chat-b', '构建师', { remoteSessionId: 'rem-b' })

    const onUploadFile = vi.fn(async () => ({
      path: 'files/note.txt',
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 5,
    }))
    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        bots={[]}
        chats={[chatA1, chatB]}
        source={source}
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        focusChatId="chat-a"
        tabVisible
        settings={settings}
        onUploadFile={onUploadFile}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onFocusChat={() => {}}
        t={t}
      />,
    )

    // M3a: Focus Direct back button displays the group name
    const backBtn = container.querySelector('[data-focus-back-to-group]') as HTMLElement
    expect(backBtn).not.toBeNull()
    expect(backBtn.textContent).toContain('核心研发组')

    // M3b: Focus Direct user bubble omits redundant `→ 架构师` target tag
    const postRow = container.querySelector('[data-room-post="1"]') as HTMLElement
    expect(postRow).not.toBeNull()
    expect(postRow.querySelector('[data-room-target-badge]')).toBeNull()

    // M2a: Focus model trigger sits inside the left breadcrumb (not right-edge over right rail) and popover aligns left: 0
    const focusHeader = container.querySelector('[data-room-focus-header="chat-a"]') as HTMLElement
    const modelTrigger = focusHeader.querySelector('[data-focus-model-trigger]') as HTMLButtonElement
    expect(modelTrigger).not.toBeNull()
    fireEvent.click(modelTrigger)
    const popover = container.querySelector('[data-focus-settings-popover]') as HTMLElement
    expect(popover).not.toBeNull()
    expect(popover.style.right).toBe('0px')
    await waitFor(() => { expect(readOptions).toHaveBeenCalledTimes(1) })

    // M2b: Changing remoteSessionId remounts ChatSettingsForm and reloads options
    const chatA2 = makeChat('chat-a', '架构师', { remoteSessionId: 'rem-2' })
    rerender(
      <GroupRoomView
        group={group}
        bots={[]}
        chats={[chatA2, chatB]}
        source={source}
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        focusChatId="chat-a"
        tabVisible
        settings={settings}
        onUploadFile={onUploadFile}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onFocusChat={() => {}}
        t={t}
      />,
    )
    await waitFor(() => { expect(readOptions).toHaveBeenCalledTimes(2) })

    // M4a: Stage a file while on chat-a, then switch focusChatId -> staged file clears, resetKey changes, textarea focuses
    const fileInput = container.querySelector('[data-room-image-input]') as HTMLInputElement
    const txt = new File(['hello'], 'note.txt', { type: 'text/plain' })
    fireEvent.change(fileInput, { target: { files: [txt] } })
    await waitFor(() => {
      expect(container.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })

    const streamBefore = container.querySelector('[data-room-stream]') as HTMLElement
    expect(streamBefore.getAttribute('data-virtual-reset-key')).toBe('grp-core:chat-a')

    // Blur textarea first so we can verify switching focusChatId actively focuses it
    const textarea = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    textarea.blur()
    expect(document.activeElement).not.toBe(textarea)

    rerender(
      <GroupRoomView
        group={group}
        bots={[]}
        chats={[chatA2, chatB]}
        source={source}
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        focusChatId="chat-b"
        tabVisible
        settings={settings}
        onUploadFile={onUploadFile}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onFocusChat={() => {}}
        t={t}
      />,
    )

    // Staged files cleared
    expect(container.querySelector('[data-staged-file-chip]')).toBeNull()
    // Virtual list resetKey updated to chat-b
    const streamAfter = container.querySelector('[data-room-stream]') as HTMLElement
    expect(streamAfter.getAttribute('data-virtual-reset-key')).toBe('grp-core:chat-b')
    // Wait for rAF composer auto-focus
    await waitFor(() => {
      const nextInput = container.querySelector('[data-room-input]')
      expect(document.activeElement).toBe(nextInput)
    })
  })
})
