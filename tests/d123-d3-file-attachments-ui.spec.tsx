// @vitest-environment jsdom
/**
 * D123 Decision #3 (UI): Non-image file attachment staging & submission in ChatDetailBody.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <svg data-file-type-icon={path} aria-hidden="true" />,
  IconArrowRightOutlineRegular: () => <svg data-icon="arrow-right" aria-hidden="true" />,
  IconArrowUpOutlineRegular: () => <svg data-icon="arrow-up" aria-hidden="true" />,
  IconAttachmentOutlineRegular: () => <svg data-icon="attachment" aria-hidden="true" />,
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
  IconImageOutlineRegular: () => <svg data-icon="image" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconReplyOutlineRegular: () => <svg data-icon="reply" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg data-icon="send" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconTrashOutlineRegular: () => <svg data-icon="trash" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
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
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, PanelChat, TurnItem } from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeDetailSource(chat: PanelChat, entries: readonly TurnItem[]): DetailSource {
  const snap = {
    status: 'ready' as const,
    chat,
    entries,
    hasMore: false,
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
    loadEntry: async () => undefined,
  }
}

afterEach(() => {
  cleanup()
})

describe('D123 Decision #3 (UI): non-image file attachment staging in ChatDetailBody', () => {
  it('accepts .txt via attachment picker, stages file chip, and submits files array; refuses when embeddedContext is false', async () => {
    const chat: PanelChat = {
      chatId: 'chat-solo-1',
      remoteSessionId: 'rem-1',
      cwd: '/tmp/ws',
      backend: 'default',
      backendDisplay: 'kiro-cli',
      backendCount: 1,
      active: true,
      lastActive: Date.now(),
      steer: 'supported',
      direct: true,
      effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const turns: TurnItem[] = [{
      kind: 'turn',
      seq: 1,
      startedAt: Date.now() - 1000,
      at: Date.now(),
      stopReason: 'completed',
      freshSession: false,
      message: '看看这个文件',
      output: '好的',
      messageMore: false,
      outputMore: false,
      files: [{ path: '/tmp/chats/chat-solo-1/files/prev.txt', name: 'prev.txt', mimeType: 'text/plain', size: 42 }],
    }]
    const onUploadFile = vi.fn(async () => ({
      path: '/tmp/chats/chat-solo-1/files/u1.txt',
      name: 'spec.txt',
      mimeType: 'text/plain',
      size: 12,
    }))
    const onSend = vi.fn(async () => ({ direct: true as const }))

    const { container, rerender } = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={makeDetailSource(chat, turns)}
        readOnly={false}
        allowStandaloneDirect
        sendMessage={onSend}
        uploadChatImage={vi.fn()}
        uploadChatFile={onUploadFile}
        t={t}
      />,
    )

    // Rendered historical turn displays file chip
    expect(container.querySelector('[data-post-file-chip]')?.textContent).toContain('prev.txt')

    // File input must NOT lock accept to images-only
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement | null
    expect(fileInput).toBeTruthy()
    expect(fileInput!.accept).not.toBe('image/png,image/jpeg,image/webp,image/gif')

    const txtFile = new File(['hello world!'], 'spec.txt', { type: 'text/plain' })
    fireEvent.change(fileInput!, { target: { files: [txtFile] } })

    await waitFor(() => {
      expect(onUploadFile).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-staged-file-chip]')?.textContent).toContain('spec.txt')
    })

    // Send with staged file
    fireEvent.click(container.querySelector('[data-composer-submit]')!)
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1)
    })
    const sendCall = onSend.mock.calls[0] as unknown[]
    expect(sendCall[4]).toEqual([{ path: '/tmp/chats/chat-solo-1/files/u1.txt', name: 'spec.txt', mimeType: 'text/plain', size: 12 }])

    // Now rerender with embeddedContext: false -> picking .txt shows error and does NOT call onUploadFile
    onUploadFile.mockClear()
    const deniedChat: PanelChat = { ...chat, effectiveCapabilities: { image: true, embeddedContext: false } }
    rerender(
      <ChatDetailBody
        chatId={chat.chatId}
        source={makeDetailSource(deniedChat, [])}
        readOnly={false}
        allowStandaloneDirect
        sendMessage={onSend}
        uploadChatImage={vi.fn()}
        uploadChatFile={onUploadFile}
        t={t}
      />,
    )
    const fileInput2 = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput2, { target: { files: [new File(['x'], 'blocked.txt', { type: 'text/plain' })] } })
    await waitFor(() => {
      expect(container.textContent).toMatch(/附件|不支持/)
    })
    expect(onUploadFile).not.toHaveBeenCalled()
  })
})
