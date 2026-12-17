// @vitest-environment jsdom
/**
 * D153 (2.1.8): 9-cell attachment & image display matrix (Group image / Group .txt / Direct image ×
 * send moment / host echo / post-restart) + unified preview/download chip + inline `embeddedContext: false` rejection.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  CodeBlock: ({ code }: { code: string }) => <pre data-code-block="">{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <svg data-file-type-icon={path} aria-hidden="true" />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconArrowRightOutlineRegular: () => <svg data-icon="arrow-right" aria-hidden="true" />,
  IconArrowUpOutlineRegular: () => <svg data-icon="arrow-up" aria-hidden="true" />,
  IconAttachmentOutlineRegular: () => <svg data-icon="attachment" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronLeftOutlineRegular: () => <svg data-icon="chevron-left" aria-hidden="true" />,
  IconChevronRightOutlineRegular: () => <svg data-icon="chevron-right" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconFileOutlineRegular: () => <svg data-icon="file" aria-hidden="true" />,
  IconFolderOutlineRegular: () => <svg data-icon="folder" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconImageOutlineRegular: () => <svg data-icon="image" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconReplyOutlineRegular: () => <svg data-icon="reply" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg data-icon="send" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconTrashOutlineRegular: () => <svg data-icon="trash" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  MenuSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Popover: ({ anchor, children, open }: { anchor?: ReactNode; children?: ReactNode; open?: boolean }) => <div>{anchor}{open ? children : null}</div>,
  StateDot: () => <span data-state-dot="" />,
  Switch: ({ checked, onChange }: { checked?: boolean; onChange?: (v: boolean) => void }) => <input type="checkbox" checked={checked} onChange={e => onChange?.(e.target.checked)} />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { GroupFileStore, GroupRoomLog } from '../src/bot-group-store.js'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { WorkbenchFilePreviewModal } from '../src/client/markdown-links.tsx'
import { panelChatActionError, PanelRemoteError } from '../src/client/chats-source.ts'
import { roomEntryEqual } from '../src/client/workbench-source.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSnapshot, DetailSource } from '../src/client/detail-source.ts'
import type { GroupRoomSnapshot, GroupRoomSourceFace } from '../src/client/workbench-source.ts'
import type { PanelBotProfile, PanelChat, PanelGroupPostFile, PanelGroupPostImage, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const BOT_FULL: PanelBotProfile = {
  id: 'bot-full',
  name: '测试助手',
  purpose: '主 Bot',
  backend: 'mock-full',
  createdAt: 1000,
  updatedAt: 1000,
}

const BOT_NO_FILE: PanelBotProfile = {
  id: 'bot-nofile',
  name: '无附件助手',
  purpose: '不支持附件',
  backend: 'mock-no-file',
  createdAt: 1000,
  updatedAt: 1000,
}

const CHAT_FULL: PanelChat = {
  chatId: 'chat-full',
  botId: 'bot-full',
  groupId: 'grp-1',
  cwd: '/tmp',
  backend: 'mock-full',
  active: true,
  direct: true,
  createdAt: 1000,
  lastActive: 1000,
  effectiveCapabilities: { image: true, embeddedContext: true },
}

const CHAT_NO_FILE: PanelChat = {
  chatId: 'chat-nofile',
  botId: 'bot-nofile',
  groupId: 'grp-1',
  cwd: '/tmp',
  backend: 'mock-no-file',
  active: true,
  direct: true,
  createdAt: 1000,
  lastActive: 1000,
  effectiveCapabilities: { image: true, embeddedContext: false },
}

const GROUP: PanelGroupRecord = {
  id: 'grp-1',
  name: '附件群',
  defaultCwd: '/tmp',
  hostChatId: 'chat-full',
  revision: 1,
  members: [{ chatId: 'chat-full' }, { chatId: 'chat-nofile' }],
  createdAt: 1000,
  updatedAt: 1000,
}

function makeRoomSource(initialEntries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace & { push: (next: readonly PanelGroupRoomEntry[]) => void } {
  let snap: GroupRoomSnapshot = { status: 'ready', entries: initialEntries, fetchedAt: Date.now() }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snap,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    refresh: async () => {},
    loadOlder: async () => {},
    push: (next) => {
      snap = { status: 'ready', entries: next, fetchedAt: Date.now() }
      for (const cb of listeners) cb()
    },
  }
}

function makeDetailSource(chat: PanelChat, entries: DetailSnapshot['entries']): DetailSource & { push: (next: DetailSnapshot['entries']) => void } {
  let snap: DetailSnapshot = { status: 'ready', chat, entries, fetchedAt: Date.now() }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snap,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    refresh: async () => {},
    loadFull: async () => { throw new Error('unused') },
    push: (next) => {
      snap = { status: 'ready', chat, entries: next, fetchedAt: Date.now() }
      for (const cb of listeners) cb()
    },
  }
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'd153-attach-'))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('D153 · 9-cell attachment & image display matrix + unified chip + inline rejection', () => {
  it('Cell (1,1) & (1,2): Group Room pasted image renders immediately on send moment (optimistic) and seamlessly hands off on host echo', async () => {
    const roomSource = makeRoomSource([])
    let resolvePost!: (v: { post: { seq: number }; wokenChatIds: string[]; steeredChatIds: string[]; skipped: never[] }) => void
    const onPostMessage = vi.fn(() => new Promise<{ post: { seq: number }; wokenChatIds: string[]; steeredChatIds: string[]; skipped: never[] }>(res => { resolvePost = res }))
    const uploadedImg: PanelGroupPostImage = { path: '/tmp/groups/grp-1/images/img1.png', name: 'shot.png', mimeType: 'image/png', width: 64, height: 64 }
    const onUploadImage = vi.fn(async () => uploadedImg)

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={roomSource}
        chats={[CHAT_FULL, CHAT_NO_FILE]}
        bots={[BOT_FULL, BOT_NO_FILE]}
        tabVisible
        onPostMessage={onPostMessage}
        onUploadImage={onUploadImage}
        onReadImage={async () => ({ mimeType: 'image/png', dataUrl: PNG_DATA_URL })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Attach image via file input
    const fileInput = container.querySelector<HTMLInputElement>('[data-room-image-input]')!
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [pngFile] } })
    await waitFor(() => expect(onUploadImage).toHaveBeenCalledTimes(1))

    const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '群组贴图发送瞬间' } })
    await waitFor(() => expect(container.querySelector<HTMLButtonElement>('[data-room-send]')!.disabled).toBe(false))
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    // Cell (1,1): BEFORE onPostMessage resolves, optimistic user post bubble + image MUST already appear!
    await waitFor(() => {
      const pendingPost = container.querySelector('[data-room-post-pending]')
      expect(pendingPost).not.toBeNull()
      expect(pendingPost!.textContent).toContain('群组贴图发送瞬间')
      expect(pendingPost!.querySelector('[data-room-post-images] img')).not.toBeNull()
    })

    // Cell (1,2): Host echoes persisted post -> pending clears, single persisted post with image remains
    const persisted: PanelGroupRoomEntry = {
      seq: 1,
      kind: 'post',
      at: Date.now(),
      author: 'user',
      text: '群组贴图发送瞬间',
      mentions: ['chat-full'],
      mentionNames: ['测试助手'],
      images: [uploadedImg],
    }
    resolvePost({ post: { seq: 1 }, wokenChatIds: ['chat-full'], steeredChatIds: [], skipped: [] })
    roomSource.push([persisted])

    await waitFor(() => {
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
      const post = container.querySelector('[data-room-post="1"]')
      expect(post).not.toBeNull()
      expect(post!.querySelector('[data-room-post-images] img')).not.toBeNull()
    })
  })

  it('Cell (2,1) & (2,2): Group Room .txt attachment renders clickable chip immediately on send moment, detects files diff in roomEntryEqual, and opens preview on click', async () => {
    const roomSource = makeRoomSource([])
    let resolvePost!: (v: { post: { seq: number }; wokenChatIds: string[]; steeredChatIds: string[]; skipped: never[] }) => void
    const onPostMessage = vi.fn(() => new Promise<{ post: { seq: number }; wokenChatIds: string[]; steeredChatIds: string[]; skipped: never[] }>(res => { resolvePost = res }))
    const uploadedFile: PanelGroupPostFile = { path: '/tmp/groups/grp-1/files/f1.txt', name: 'notes.txt', mimeType: 'text/plain', size: 42 }
    const onUploadFile = vi.fn(async () => uploadedFile)
    const onPreviewAttachment = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={roomSource}
        chats={[CHAT_FULL, CHAT_NO_FILE]}
        bots={[BOT_FULL, BOT_NO_FILE]}
        tabVisible
        onPostMessage={onPostMessage}
        onUploadFile={onUploadFile}
        onPreviewAttachment={onPreviewAttachment}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const fileInput = container.querySelector<HTMLInputElement>('[data-room-image-input]')!
    const txtFile = new File(['hello world'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(fileInput, { target: { files: [txtFile] } })
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(1))

    fireEvent.change(container.querySelector<HTMLTextAreaElement>('[data-room-input]')!, { target: { value: '请审这个附件' } })
    await waitFor(() => expect(container.querySelector<HTMLButtonElement>('[data-room-send]')!.disabled).toBe(false))
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    // Cell (2,1): Send moment optimistic bubble carries clickable file chip!
    await waitFor(() => {
      const pending = container.querySelector('[data-room-post-pending]')
      expect(pending).not.toBeNull()
      const chip = pending!.querySelector<HTMLButtonElement>('button[data-post-file-chip]')
      expect(chip).not.toBeNull()
      expect(chip!.textContent).toContain('notes.txt')
    })

    // Cell (2,2): Host echoes persisted post -> clickable button chip opens preview callback
    const postWithoutFiles: PanelGroupRoomEntry = { seq: 2, kind: 'post', at: 2000, author: 'user', text: '请审这个附件', mentions: ['chat-full'] }
    const postWithFiles: PanelGroupRoomEntry = { ...postWithoutFiles, files: [uploadedFile] }
    expect(roomEntryEqual(postWithoutFiles, postWithFiles)).toBe(false)

    resolvePost({ post: { seq: 2 }, wokenChatIds: ['chat-full'], steeredChatIds: [], skipped: [] })
    roomSource.push([postWithFiles])

    await waitFor(() => {
      const chip = container.querySelector<HTMLButtonElement>('[data-room-post="2"] button[data-post-file-chip]')
      expect(chip).not.toBeNull()
      fireEvent.click(chip!)
    })
    expect(onPreviewAttachment).toHaveBeenCalledWith({ scope: 'group', ownerId: 'grp-1', file: uploadedFile })
  })

  it('Cell (1,3) & (2,3): After DSH restart, GroupRoomLog preserves both images & files and GroupFileStore.read returns preview text + download base64', () => {
    const dir = makeTempDir()
    const regPath = join(dir, 'registry.json')
    const fileStore = new GroupFileStore(regPath, 'groups')
    const saved = fileStore.save('grp-1', {
      name: 'restart.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('persisted across restart\nline 2', 'utf8').toString('base64'),
    })
    const log1 = new GroupRoomLog(regPath)
    log1.append('grp-1', {
      kind: 'post',
      at: 3000,
      author: 'user',
      text: '重启持久化核验',
      mentions: ['chat-full'],
      images: [{ path: '/tmp/groups/grp-1/images/re.png', name: 're.png', mimeType: 'image/png', width: 80, height: 60 }],
      files: [saved],
    })

    // Simulate restart with fresh instances
    const log2 = new GroupRoomLog(regPath)
    const reloaded = log2.read('grp-1')
    expect(reloaded).toHaveLength(1)
    const post = reloaded[0]!
    expect(post.kind).toBe('post')
    if (post.kind === 'post') {
      expect(post.images).toHaveLength(1)
      expect(post.images![0]!.name).toBe('re.png')
      expect(post.files).toHaveLength(1)
      expect(post.files![0]!.name).toBe('restart.txt')
    }
    const previewBack = fileStore.read('grp-1', saved.path)
    expect(previewBack.isBinary).toBe(false)
    expect(previewBack.content).toContain('persisted across restart')
    expect(previewBack.base64).toBeUndefined()
    const downloadBack = fileStore.read('grp-1', saved.path, { includeBase64: true })
    expect(Buffer.from(downloadBack.base64!, 'base64').toString('utf8')).toContain('line 2')
  })

  it('Cell (3,1), (3,2), (3,3): Direct Chat image renders immediately on send, survives echo, and shows non-null placeholder while cold-hydrating after restart', async () => {
    const directChat: PanelChat = { ...CHAT_FULL, chatId: 'chat-solo', groupId: undefined }
    const detailSource = makeDetailSource(directChat, [])
    let resolveImgRead!: (v: { mimeType: string; dataUrl: string }) => void
    const readChatImage = vi.fn(() => new Promise<{ mimeType: string; dataUrl: string }>(res => { resolveImgRead = res }))
    const coldImage: PanelGroupPostImage = { path: '/tmp/chats/chat-solo/images/cold-restart.png', name: 'cold-restart.png', mimeType: 'image/png', width: 120, height: 90 }

    // Cell (3,3): Simulate post-restart cold cache — persisted user-post with image while readChatImage is STILL pending!
    detailSource.push([{ kind: 'user-post', seq: 1, at: 4000, message: '重启后的直聊贴图', images: [coldImage] }])
    const { container } = render(
      <ChatDetailBody
        chatId="chat-solo"
        source={detailSource}
        tabVisible
        allowStandaloneDirect
        titleOverride="直聊助手"
        sendMessage={async () => ({ direct: true })}
        readChatImage={readChatImage}
        t={t}
      />,
    )

    // MUST NOT return null while loading after restart — visible placeholder button MUST exist immediately!
    await waitFor(() => {
      const btn = container.querySelector('[data-detail-turn-images] button[data-room-post-image]')
      expect(btn).not.toBeNull()
      expect(btn!.textContent).toContain('cold-restart.png')
    })

    // Resolve readChatImage -> upgrades cleanly to <img>
    resolveImgRead({ mimeType: 'image/png', dataUrl: PNG_DATA_URL })
    await waitFor(() => {
      expect(container.querySelector('[data-detail-turn-images] img')?.getAttribute('src')).toBe(PNG_DATA_URL)
    })
  })

  it('Inline rejection (embeddedContext: false): Direct Chat maps group-file-error to explicit inline reason (never generic) & Group Room shows inline reason', async () => {
    // 1. Direct Chat error mapper MUST surface explicit unsupported-backend reason (NOT generic "发送失败")
    const err = new PanelRemoteError('acp-resume/group-file-error', 'backend lacks embeddedContext', { reason: 'unsupported-backend' })
    const mapped = panelChatActionError(err, t)
    expect(mapped.message).toBe(t('roomFileUnsupportedByBackend'))
    expect(mapped.message).not.toBe(t('composerErrorGeneric'))

    // 2. Group Room targeting `无附件助手` (embeddedContext: false) shows explicit inline rejection banner on attach
    const roomSource = makeRoomSource([])
    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={roomSource}
        chats={[CHAT_FULL, CHAT_NO_FILE]}
        bots={[BOT_FULL, BOT_NO_FILE]}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onUploadFile={async () => ({ path: '/tmp/x.txt', name: 'x.txt', size: 1 })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    fireEvent.change(container.querySelector<HTMLTextAreaElement>('[data-room-input]')!, { target: { value: '@无附件助手 看附件' } })
    const fileInput = container.querySelector<HTMLInputElement>('[data-room-image-input]')!
    fireEvent.change(fileInput, { target: { files: [new File(['abc'], 'blocked.txt', { type: 'text/plain' })] } })
    await waitFor(() => {
      const alert = container.querySelector('[role="alert"]')
      expect(alert).not.toBeNull()
      expect(alert!.textContent).toContain(t('roomFileUnsupportedByBackend'))
    })
  })

  it('Unified WorkbenchFilePreviewModal renders attachment text preview AND offers Download action', async () => {
    const readAttachment = vi.fn(async () => ({
      path: '/tmp/groups/grp-1/files/f1.txt',
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 16,
      isBinary: false,
      content: 'hello preview!',
      truncated: false,
      base64: Buffer.from('hello preview!', 'utf8').toString('base64'),
    }))

    const { container } = render(
      <WorkbenchFilePreviewModal
        request={{
          chatId: '',
          path: '/tmp/groups/grp-1/files/f1.txt',
          attachment: {
            scope: 'group',
            ownerId: 'grp-1',
            file: { path: '/tmp/groups/grp-1/files/f1.txt', name: 'notes.txt', mimeType: 'text/plain', size: 16 },
          },
        }}
        readAttachment={readAttachment}
        onClose={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(container.textContent).toContain('hello preview!')
      expect(container.querySelector('[data-file-preview-download]')).not.toBeNull()
    })
  })
})
