// @vitest-environment jsdom
/**
 * D162 · Immediate Draft Clear + Optimistic Post + Failure Rollback (Group Room, Focus Direct & Standalone Direct Chat):
 *
 * Eliminates the "double-display" window where the optimistic post appears in the stream while the
 * identical draft text / attachments remain stuck in the composer until host RPC resolves.
 *
 * Mutations:
 *   ① Direct chat (Focus Direct + Standalone `ChatDetailBody`) send -> draft immediately becomes `''`
 *      and optimistic post renders BEFORE `onSendDirectMessage` / `sendMessage` resolves.
 *   ② Receipt arrives -> optimistic post is replaced cleanly by echoed post, zero double rendering.
 *   ③ Receipt fails -> optimistic post is removed and original draft text is restored + error shown.
 *   ④ Group Room send -> same three guarantees (immediate clear + optimistic post -> reconcile -> failure rollback).
 *   ⑤ Staged file/image attachments -> immediately cleared from composer on send, stay cleared on success,
 *      and restored back to composer on failure (both Direct Chat and Group Room).
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children }: { open: boolean; title: string; children?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@deepseek-ai/dsh-client-ui-session-panel/client', () => ({
  SessionPanelRunningOrb: () => <span data-running-orb="" />,
}))

import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupRecord,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeRoomSource(initial: GroupRoomSnapshot) {
  let snap = initial
  const listeners = new Set<() => void>()
  const source: GroupRoomSourceFace = {
    getSnapshot: () => snap,
    subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
    loadOlder: async () => {},
  }
  return {
    source,
    setSnapshot: (next: GroupRoomSnapshot) => {
      snap = next
      for (const fn of listeners) fn()
    },
  }
}

function makeDetailSource(initial: DetailSnapshot) {
  let snap = initial
  const listeners = new Set<() => void>()
  const source: DetailSource = {
    getSnapshot: () => snap,
    subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => undefined,
  }
  return {
    source,
    setSnapshot: (next: DetailSnapshot) => {
      snap = next
      for (const fn of listeners) fn()
    },
  }
}

const BOT_A: PanelBotProfile = { id: 'bot-a', name: '待入组Bot', purpose: '测试', createdAt: 1000, updatedAt: 1000 }
const CHAT_A: PanelChat = {
  chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'rem-a', cwd: '/tmp',
  backend: 'kiro-cli', backendDisplay: 'Kiro CLI', backendCount: 1, active: true, lastActive: 1000,
  direct: true, effectiveCapabilities: { image: true, embeddedContext: true },
}
const GROUP_1: PanelGroupRecord = {
  id: 'grp-1', name: '测试群', hostChatId: 'chat-a',
  members: [{ chatId: 'chat-a', displayName: '待入组Bot' }],
  createdAt: 1000, updatedAt: 1000, decisionCount: 0,
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('D162 · Immediate Draft Clear + Optimistic Post + Failure Rollback', () => {
  it('① & ② Standalone Direct Chat (ChatDetailBody): clears draft IMMEDIATELY on send while RPC is pending, renders optimistic post, then replaces cleanly on receipt', async () => {
    const gate = deferred<{ readonly direct?: true }>()
    const sendMessage = vi.fn(() => gate.promise)
    const now = Date.now()
    const { source, setSnapshot } = makeDetailSource({ status: 'ready', chat: CHAT_A, entries: [], total: 0, fetchedAt: now })

    const { container } = render(
      <ChatDetailBody
        chatId={CHAT_A.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        titleOverride={BOT_A.name}
        sendMessage={sendMessage}
        t={t}
      />,
    )

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(textarea, { target: { value: '请检查这条待入组直聊消息' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-composer-submit]')!)

    // ① BEFORE sendMessage resolves: draft MUST already be empty AND optimistic post MUST be in stream (ZERO double display!)
    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-user-post-pending]')).not.toBeNull()
    })
    expect(container.querySelector('[data-user-post-pending]')!.textContent).toContain('请检查这条待入组直聊消息')

    // ② Receipt arrives + persisted user-post echoes -> optimistic post cleanly replaced, zero duplicates!
    await act(async () => {
      gate.resolve({ direct: true })
      await Promise.resolve()
      setSnapshot({
        status: 'ready',
        chat: CHAT_A,
        entries: [{ seq: 1, kind: 'user-post', at: now + 10, message: '请检查这条待入组直聊消息', messageMore: false }],
        total: 1,
        fetchedAt: now + 20,
      })
    })
    await waitFor(() => {
      expect(container.querySelector('[data-user-post-pending]')).toBeNull()
      expect(container.querySelectorAll('[data-user-post-seq="1"]').length).toBe(1)
    })
    expect(textarea.value).toBe('')
  })

  it('③ Standalone Direct Chat (ChatDetailBody) failure rollback: restores draft text and removes optimistic post when sendMessage rejects', async () => {
    const gate = deferred<{ readonly direct?: true }>()
    const sendMessage = vi.fn(() => gate.promise)
    const { source } = makeDetailSource({ status: 'ready', chat: CHAT_A, entries: [], total: 0, fetchedAt: Date.now() })

    const { container } = render(
      <ChatDetailBody
        chatId={CHAT_A.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        titleOverride={BOT_A.name}
        sendMessage={sendMessage}
        t={t}
      />,
    )

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(textarea, { target: { value: '发送失败后必须回到输入框' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-composer-submit]')!)

    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-user-post-pending]')).not.toBeNull()
    })

    await act(async () => {
      gate.reject(new Error('backend offline'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(container.querySelector('[data-user-post-pending]')).toBeNull()
      expect(textarea.value).toBe('发送失败后必须回到输入框')
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
    })
  })

  it('① & ② & ③ Focus Direct (GroupRoomView focusChatId): clears draft immediately with pending post, reconciles on resolve, and restores draft on reject', async () => {
    const gateOk = deferred<{ readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    const onSendDirectMessage = vi.fn(() => gateOk.promise)
    const { source, setSnapshot } = makeRoomSource({ status: 'ready', group: GROUP_1, entries: [], handoffs: [], hasMore: false })
    const { source: detailSource } = makeDetailSource({ status: 'ready', chat: CHAT_A, entries: [], hasMore: false })

    const { container } = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[CHAT_A]}
        bots={[BOT_A]}
        focusChatId={CHAT_A.chatId}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onSendDirectMessage={onSendDirectMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(textarea, { target: { value: '专注直聊第一条' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    // Immediate draft clear + optimistic post while RPC is pending
    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-room-post-pending]')).not.toBeNull()
    })
    expect(container.querySelector('[data-room-post-pending]')!.textContent).toContain('专注直聊第一条')

    // Receipt arrives -> optimistic post replaced cleanly
    await act(async () => {
      gateOk.resolve({ wokenChatIds: [CHAT_A.chatId], skipped: [] })
      await Promise.resolve()
      setSnapshot({
        status: 'ready',
        group: GROUP_1,
        entries: [{ kind: 'post', seq: 5, at: Date.now(), author: 'user', text: '专注直聊第一条', mentions: [CHAT_A.chatId], mentionNames: [BOT_A.name], direct: true }],
        handoffs: [],
        hasMore: false,
      })
    })
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
      expect(container.querySelector('[data-room-post="5"]')).not.toBeNull()
    })

    // Failure case -> draft restored + optimistic post removed
    const gateFail = deferred<{ readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    onSendDirectMessage.mockImplementationOnce(() => gateFail.promise)
    fireEvent.change(textarea, { target: { value: '专注直聊失败回滚' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-room-post-pending]')).not.toBeNull()
    })

    await act(async () => {
      gateFail.reject(new Error('network error'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
      expect(textarea.value).toBe('专注直聊失败回滚')
    })
  })

  it('④ Group Room send: immediately clears draft + renders optimistic post, reconciles on resolve, and rolls back draft + removes pending post on failure', async () => {
    const gateOk = deferred<{ readonly post?: { readonly seq: number }; readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    const onPostMessage = vi.fn(() => gateOk.promise)
    const { source, setSnapshot } = makeRoomSource({ status: 'ready', group: GROUP_1, entries: [], handoffs: [], hasMore: false })
    const { source: detailSource } = makeDetailSource({ status: 'ready', chat: CHAT_A, entries: [], hasMore: false })

    const { container } = render(
      <GroupRoomView
        group={GROUP_1}
        source={source}
        chats={[CHAT_A]}
        bots={[BOT_A]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(textarea, { target: { value: '群房间即时清空测试' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-room-post-pending]')).not.toBeNull()
    })

    await act(async () => {
      gateOk.resolve({ post: { seq: 9 }, wokenChatIds: [CHAT_A.chatId], skipped: [] })
      await Promise.resolve()
      setSnapshot({
        status: 'ready',
        group: GROUP_1,
        entries: [{ kind: 'post', seq: 9, at: Date.now(), author: 'user', text: '群房间即时清空测试', mentions: [CHAT_A.chatId], mentionNames: [BOT_A.name] }],
        handoffs: [],
        hasMore: false,
      })
    })
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
      expect(container.querySelector('[data-room-post="9"]')).not.toBeNull()
    })

    // Failure rollback in Group Room
    const gateFail = deferred<{ readonly post?: { readonly seq: number }; readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    onPostMessage.mockImplementationOnce(() => gateFail.promise)
    fireEvent.change(textarea, { target: { value: '群房间失败回滚草稿' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-room-post-pending]')).not.toBeNull()
    })
    await act(async () => {
      gateFail.reject(new Error('room post failed'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
      expect(textarea.value).toBe('群房间失败回滚草稿')
    })
  })

  it('⑤ Staged attachments clear immediately on send and restore on failure (Direct Chat + Group Room)', async () => {
    const gateFail = deferred<{ readonly direct?: true }>()
    const sendMessage = vi.fn(() => gateFail.promise)
    const uploadedFile: PanelGroupPostFile = { path: '/tmp/spec.md', name: 'spec.md', mimeType: 'text/markdown', size: 512 }
    const { source } = makeDetailSource({ status: 'ready', chat: CHAT_A, entries: [], total: 0, fetchedAt: Date.now() })

    const { container, unmount } = render(
      <ChatDetailBody
        chatId={CHAT_A.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        titleOverride={BOT_A.name}
        sendMessage={sendMessage}
        uploadChatFile={async () => uploadedFile}
        t={t}
      />,
    )

    const fileInput = container.querySelector<HTMLInputElement>('[data-detail-image-input]')!
    fireEvent.change(fileInput, { target: { files: [new File(['# spec'], 'spec.md', { type: 'text/markdown' })] } })
    await waitFor(() => {
      expect(container.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(textarea, { target: { value: '带附件发直聊' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-composer-submit]')!)

    // Immediately cleared from composer AND displayed on pending post while RPC is in flight
    await waitFor(() => {
      expect(textarea.value).toBe('')
      expect(container.querySelector('[data-staged-file-chip]')).toBeNull()
      expect(container.querySelector('[data-user-post-pending] [data-detail-turn-files]')).not.toBeNull()
    })

    // Failure restores BOTH draft AND staged file chip!
    await act(async () => {
      gateFail.reject(new Error('upload route failed'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(container.querySelector('[data-user-post-pending]')).toBeNull()
      expect(textarea.value).toBe('带附件发直聊')
      expect(container.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })
    unmount()

    // Group Room staged file: immediately clears on send and restores on failure
    const gateRoomFail = deferred<{ readonly post?: { readonly seq: number }; readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    const { source: roomSource } = makeRoomSource({ status: 'ready', group: GROUP_1, entries: [], handoffs: [], hasMore: false })
    const { container: roomContainer } = render(
      <GroupRoomView
        group={GROUP_1}
        source={roomSource}
        chats={[CHAT_A]}
        bots={[BOT_A]}
        tabVisible
        sourceFor={() => source}
        onPostMessage={() => gateRoomFail.promise}
        onUploadFile={async () => uploadedFile}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const roomFileInput = roomContainer.querySelector<HTMLInputElement>('[data-room-image-input]')!
    fireEvent.change(roomFileInput, { target: { files: [new File(['# spec'], 'spec.md', { type: 'text/markdown' })] } })
    await waitFor(() => {
      expect(roomContainer.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })
    const roomTextarea = roomContainer.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(roomTextarea, { target: { value: '群带附件失败回滚' } })
    fireEvent.click(roomContainer.querySelector<HTMLButtonElement>('[data-room-send]')!)

    await waitFor(() => {
      expect(roomTextarea.value).toBe('')
      expect(roomContainer.querySelector('[data-staged-file-chip]')).toBeNull()
      expect(roomContainer.querySelector('[data-room-post-pending] [data-room-post-files]')).not.toBeNull()
    })
    await act(async () => {
      gateRoomFail.reject(new Error('room upload route failed'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(roomContainer.querySelector('[data-room-post-pending]')).toBeNull()
      expect(roomTextarea.value).toBe('群带附件失败回滚')
      expect(roomContainer.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })
  })
})
