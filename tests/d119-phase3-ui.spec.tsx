// @vitest-environment jsdom
/**
 * D119 Phase 3 (G.3) client UI mutation tests:
 * 1. New Bot modal (`CreateBotModal`): backend with `variants` renders "运行模式" dropdown defaulting
 *    to `default: true`; backend without `variants` omits it.
 * 2. New Bot modal (`CreateBotModal`): choosing `edge` ("端云模式") shows capability hint "不支持图片"
 *    and submits `variant: 'edge'`.
 * 3. Group room image gate (`GroupRoomView`): targeting `edge` (`effectiveCapabilities.image === false`)
 *    disables attach button, shows `"端云模式不支持图片"`, and blocks paste/drop; targeting `local`
 *    or unreported (`effectiveCapabilities === undefined`) keeps attach/paste enabled.
 * 4. Bot settings modal (`BotSettingsModal`): changing mode on a Bot with an existing `remoteSessionId`
 *    opens confirm dialog ("保存并重开" saves + calls `onResetSession`; "稍后" saves + calls
 *    `onDeferredVariantNotice` without reset); without a `remoteSessionId`, saves directly with no dialog.
 * 5. Display-name sync across all 3 surfaces (`ChatsPanel`, `DirectChatLauncher`, `ProfileSettings`)
 *    showing custom `label: 'X'` instead of raw backend ID.
 *
 * @module dsh-acp-resume/tests/d119-phase3-ui.spec
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) =>
    <span><input {...rest} /></span>,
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
              ? <div key={item.id} data-menu-label="">{item.text}</div>
              : item.type === 'separator'
                ? <hr key={item.id} />
                : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    data-menu-item-id={item.id}
                    onClick={() => { if (!item.disabled) onSelect?.(item.id) }}
                  >
                    {item.label}
                  </button>
                ),
          )}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _current, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>
      {children}
    </button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, description, children, footer, tone }: {
    open: boolean; title: string; description?: string; children?: ReactNode; footer?: ReactNode; tone?: string
  }) => open ? (
    <div role="dialog" aria-modal="true" aria-label={title} data-tone={tone}>
      <h2>{title}</h2>
      {description !== undefined ? <p data-modal-description="">{description}</p> : null}
      {children}
      <div>{footer}</div>
    </div>
  ) : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />,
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

import type { BackendStatus, BackendStatusSnapshot, BackendVariantStatus } from '../src/backend-status.ts'
import type { BackendStatusSourceFace, BackendStatusView, ChatsSnapshot, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'
import { ChatsPanel } from '../src/client/ChatsPanel.tsx'
import { DirectChatTopbarButton } from '../src/client/DirectChatLauncher.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { ProfileSettings, type ProfileBackendInfo, type SettingsForm } from '../src/client/ProfileSettings.tsx'
import { BotSettingsModal, CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import type { GroupRoomSourceFace } from '../src/client/workbench-source.ts'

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

const LINGEE_VARIANTS: readonly BackendVariantStatus[] = [
  {
    id: 'local',
    label: '本地模式',
    default: true,
    capabilities: { image: true, systemPrompt: true, mcpHttp: true, mcp: true },
  },
  {
    id: 'edge',
    label: '端云模式',
    default: false,
    capabilities: { image: false, systemPrompt: false, mcpHttp: false, mcp: false },
  },
]

function makeBackendRow(overrides: Partial<BackendStatus> & { readonly id: string; readonly label: string }): BackendStatus {
  return {
    configured: true,
    readiness: 'ready',
    dispatchable: true,
    verified: true,
    probeSource: 'handshake',
    detectedVersion: '1.0.0',
    ...overrides,
  }
}

function makeBackendStatusSource(data: BackendStatusSnapshot): BackendStatusSourceFace {
  const snap: BackendStatusView = { status: 'ready', data, checking: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    check: () => Promise.resolve(),
  }
}

function makeChat(overrides: Partial<PanelChat> & { readonly chatId: string }): PanelChat {
  return {
    backend: 'lingee',
    backendDisplay: '灵基 CLI',
    cwd: '/tmp/ws',
    remoteSessionId: 'rem-1',
    createdAt: 1_700_000_000_000,
    lastUsedAt: 1_700_000_001_000,
    live: true,
    turnCount: 0,
    ...overrides,
  }
}

function makeBot(overrides: Partial<PanelBotProfile> & { readonly id: string; readonly name: string }): PanelBotProfile {
  return {
    purpose: '测试助手',
    backend: 'lingee',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_001_000,
    ...overrides,
  }
}

function makeGroupSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[] = []): GroupRoomSourceFace {
  const snap = {
    status: 'ready' as const,
    group,
    entries,
    hasMore: false,
    lastSeq: entries.length,
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
    loadMore: () => Promise.resolve(),
  }
}

describe('D119 Phase 3 — Client UI mutations', () => {
  it('1 & 2. CreateBotModal shows mode dropdown with default for variant backends, omits for non-variant backends, and displays capability hint', async () => {
    const view: BackendStatusSnapshot = {
      defaultBackend: 'kiro',
      backends: [
        makeBackendRow({ id: 'kiro', label: 'Kiro CLI' }),
        makeBackendRow({ id: 'lingee', label: '灵基 CLI', variants: LINGEE_VARIANTS }),
      ],
    }
    const onCreate = vi.fn(async () => {})
    const onClose = vi.fn()

    render(
      <CreateBotModal
        open
        backendStatus={makeBackendStatusSource(view)}
        onCreate={onCreate}
        onClose={onClose}
        t={t}
      />,
    )

    // Default backend is kiro (no variants) → mode dropdown MUST NOT appear
    expect(document.querySelector('[data-bot-variant-field=""]')).toBeNull()

    // Switch backend to lingee (has variants)
    fireEvent.click(document.querySelector('[data-bot-backend-picker=""]')!)
    const lingeeOption = screen.getAllByRole('menuitem').find(el => el.textContent?.includes('灵基 CLI'))
    expect(lingeeOption).toBeDefined()
    fireEvent.click(lingeeOption!)

    // Mode dropdown appears and defaults to `local` ("本地模式"), no image-unsupported hint yet
    const variantTrigger = document.querySelector('[data-bot-variant-picker=""]')
    expect(variantTrigger).not.toBeNull()
    expect(variantTrigger!.textContent).toContain('本地模式')
    expect(document.querySelector('[data-bot-variant-hint=""]')).toBeNull()

    // Open mode dropdown and verify edge option carries "不支持图片" & "不支持群共享域", then select edge
    fireEvent.click(variantTrigger!)
    const edgeOption = screen.getAllByRole('menuitem').find(el => el.textContent?.includes('端云模式'))
    expect(edgeOption).toBeDefined()
    expect(edgeOption!.textContent).toContain('端云模式')
    expect(edgeOption!.textContent).toContain('不支持图片')
    expect(edgeOption!.textContent).toContain('不支持群共享域')
    fireEvent.click(edgeOption!)

    // Selected trigger shows "端云模式" and hint underneath tells the user about both limits BEFORE creation (D121)
    expect(document.querySelector('[data-bot-variant-picker=""]')!.textContent).toContain('端云模式')
    const hintText = document.querySelector('[data-bot-variant-hint=""]')!.textContent ?? ''
    expect(hintText).toContain('不支持图片')
    expect(hintText).toContain('不支持群共享域')

    // Fill name & submit → onCreate receives `backend: 'lingee', variant: 'edge'`
    fireEvent.change(document.querySelector('[data-bot-name-input=""]')!, { target: { value: '灵基端云助手' } })
    fireEvent.click(document.querySelector('[data-create-bot-submit=""]')!)

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledTimes(1)
    })
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: '灵基端云助手',
      backend: 'lingee',
      variant: 'edge',
    }))

    // Switching back to kiro (no variants) removes mode dropdown again
    fireEvent.click(document.querySelector('[data-bot-backend-picker=""]')!)
    const kiroOption = screen.getAllByRole('menuitem').find(el => el.textContent?.includes('Kiro CLI'))
    expect(kiroOption).toBeDefined()
    fireEvent.click(kiroOption!)
    expect(document.querySelector('[data-bot-variant-field=""]')).toBeNull()
  })

  it('3. GroupRoomView disables attach/paste/drop when target effectiveCapabilities.image === false, and keeps enabled for local/unreported', async () => {
    const edgeChat = makeChat({
      chatId: 'chat-edge',
      botId: 'bot-edge',
      variant: 'edge',
      variantLabel: '端云模式',
      effectiveCapabilities: { image: false, systemPrompt: false, mcpHttp: false },
    })
    const localChat = makeChat({
      chatId: 'chat-local',
      botId: 'bot-local',
      variant: 'local',
      variantLabel: '本地模式',
      effectiveCapabilities: { image: true, systemPrompt: true, mcpHttp: true },
    })
    const unreportedChat = makeChat({
      chatId: 'chat-kiro',
      botId: 'bot-kiro',
      backend: 'kiro',
      backendDisplay: 'Kiro CLI',
      effectiveCapabilities: undefined,
    })
    const genericNoImgChat = makeChat({
      chatId: 'chat-noimg',
      botId: 'bot-noimg',
      backend: 'custom-x',
      backendDisplay: 'Custom X',
      variantLabel: undefined,
      effectiveCapabilities: { image: false },
    })
    const bots: readonly PanelBotProfile[] = [
      makeBot({ id: 'bot-edge', name: '端云机器人', variant: 'edge' }),
      makeBot({ id: 'bot-local', name: '本地机器人', variant: 'local' }),
      makeBot({ id: 'bot-kiro', name: '默认机器人', backend: 'kiro' }),
      makeBot({ id: 'bot-noimg', name: '无图后端', backend: 'custom-x' }),
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '能力测试组',
      hostChatId: 'chat-edge',
      members: [
        { chatId: 'chat-edge', joinedAt: 1_700_000_000_000 },
        { chatId: 'chat-local', joinedAt: 1_700_000_000_001 },
        { chatId: 'chat-kiro', joinedAt: 1_700_000_000_002 },
        { chatId: 'chat-noimg', joinedAt: 1_700_000_000_003 },
      ],
      revision: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    }
    const onUploadImage = vi.fn(async () => ({ path: 'images/a.png', name: 'a.png', mimeType: 'image/png' }))
    const idleLiveSnap = { status: 'idle' as const }
    const idleLiveSource = { getSnapshot: () => idleLiveSnap, subscribe: () => () => {} }
    const noopLive = () => idleLiveSource

    // Mock FileReader for positive paste assertion
    const OriginalFileReader = globalThis.FileReader
    class StubFileReader {
      result: string | null = 'data:image/png;base64,iVBORw0KGgo='
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      readAsDataURL(): void {
        this.onload?.()
      }
    }
    vi.stubGlobal('FileReader', StubFileReader)

    try {
      const source1 = makeGroupSource(group)
      const { rerender } = render(
        <GroupRoomView
          group={group}
          chats={[edgeChat, localChat, unreportedChat, genericNoImgChat]}
          bots={bots}
          source={source1}
          sourceFor={noopLive}
          onPostMessage={vi.fn(async () => ({ post: { kind: 'post', seq: 1, at: 1, text: '' }, delivered: [], steered: [], skipped: [] }))}
          onUploadImage={onUploadImage}
          onOpenChat={vi.fn()}
          onOpenGroupSettings={vi.fn()}
          t={t}
        />,
      )

      // Host is `chat-edge` → attach disabled + hint shows "端云模式不支持图片"
      const attachBtn = document.querySelector<HTMLButtonElement>('[data-room-attach-image=""]')!
      expect(attachBtn.disabled).toBe(true)
      expect(attachBtn.getAttribute('title')).toBe('端云模式不支持图片')
      expect(document.querySelector('[data-room-image-disabled-hint=""]')!.textContent).toBe('端云模式不支持图片')

      // Pasting an image file is blocked and shows error without calling onUploadImage
      const png = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })
      const textarea = document.querySelector<HTMLTextAreaElement>('[data-room-input=""]')!
      fireEvent.paste(textarea, { clipboardData: { files: [png] } })
      expect(onUploadImage).not.toHaveBeenCalled()
      expect(screen.getByRole('alert').textContent).toBe('端云模式不支持图片')

      // Dropping an image file is also blocked
      const dropzone = document.querySelector('[data-room-composer-dropzone=""]')!
      fireEvent.drop(dropzone, { dataTransfer: { files: [png], types: ['Files'] } })
      expect(onUploadImage).not.toHaveBeenCalled()

      // Addressing `@本地机器人` in the same room re-enables attach & paste!
      fireEvent.change(textarea, { target: { value: '@本地机器人 看看这张图' } })
      expect(document.querySelector<HTMLButtonElement>('[data-room-attach-image=""]')!.disabled).toBe(false)
      expect(document.querySelector('[data-room-image-disabled-hint=""]')).toBeNull()

      fireEvent.paste(textarea, { clipboardData: { files: [png] } })
      await waitFor(() => {
        expect(onUploadImage).toHaveBeenCalledTimes(1)
      })

      // Addressing unreported backend (`@默认机器人`, effectiveCapabilities: undefined) NEVER disables
      fireEvent.change(textarea, { target: { value: '@默认机器人 帮我看一下' } })
      expect(document.querySelector<HTMLButtonElement>('[data-room-attach-image=""]')!.disabled).toBe(false)
      expect(document.querySelector('[data-room-image-disabled-hint=""]')).toBeNull()

      // Backend with `image: false` and no `variantLabel` shows generic "当前后端不支持图片"
      const groupGenericHost: PanelGroupRecord = { ...group, hostChatId: 'chat-noimg' }
      const source2 = makeGroupSource(groupGenericHost)
      rerender(
        <GroupRoomView
          group={groupGenericHost}
          chats={[edgeChat, localChat, unreportedChat, genericNoImgChat]}
          bots={bots}
          source={source2}
          sourceFor={noopLive}
          onPostMessage={vi.fn(async () => ({ post: { kind: 'post', seq: 1, at: 1, text: '' }, delivered: [], steered: [], skipped: [] }))}
          onUploadImage={onUploadImage}
          onOpenChat={vi.fn()}
          onOpenGroupSettings={vi.fn()}
          t={t}
        />,
      )
      fireEvent.change(document.querySelector<HTMLTextAreaElement>('[data-room-input=""]')!, { target: { value: '' } })
      expect(document.querySelector<HTMLButtonElement>('[data-room-attach-image=""]')!.disabled).toBe(true)
      expect(document.querySelector('[data-room-image-disabled-hint=""]')!.textContent).toBe('当前后端不支持图片')
    } finally {
      vi.stubGlobal('FileReader', OriginalFileReader)
    }
  })

  it('4. BotSettingsModal prompts reopen confirm on mode change when remoteSessionId exists, and saves directly when absent', async () => {
    const view: BackendStatusSnapshot = {
      defaultBackend: 'lingee',
      backends: [makeBackendRow({ id: 'lingee', label: '灵基 CLI', variants: LINGEE_VARIANTS })],
    }
    const bot = makeBot({ id: 'bot-1', name: '端云助手', backend: 'lingee', variant: 'edge' })
    const activeChat = makeChat({ chatId: 'chat-1', botId: 'bot-1', remoteSessionId: 'rem-existing', variant: 'edge', variantLabel: '端云模式' })
    const readMemory = vi.fn(async () => '')

    // (a) With existing remoteSessionId + "保存并重开"
    const onSave1 = vi.fn(async () => {})
    const onReset1 = vi.fn(async () => {})
    const onDefer1 = vi.fn()
    const onClose1 = vi.fn()
    const first = render(
      <BotSettingsModal
        open
        bot={bot}
        chat={activeChat}
        backendStatus={makeBackendStatusSource(view)}
        readMemory={readMemory}
        onResetSession={onReset1}
        onDeferredVariantNotice={onDefer1}
        onSave={onSave1}
        onDelete={vi.fn(async () => {})}
        onClose={onClose1}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(document.querySelector<HTMLButtonElement>('[data-bot-settings-save=""]')!.disabled).toBe(false)
    })
    fireEvent.click(document.querySelector('[data-bot-variant-picker=""]')!)
    fireEvent.click(screen.getAllByRole('menuitem').find(el => el.textContent?.includes('本地模式'))!)
    fireEvent.click(document.querySelector('[data-bot-settings-save=""]')!)

    // Confirm modal opens; neither onSave nor onResetSession called yet
    expect(onSave1).not.toHaveBeenCalled()
    expect(onReset1).not.toHaveBeenCalled()
    expect(document.querySelector('[data-modal-description=""]')!.textContent).toContain('运行模式变更需要重开会话')

    fireEvent.click(document.querySelector('[data-bot-variant-reset-confirm=""]')!)
    await waitFor(() => {
      expect(onSave1).toHaveBeenCalledTimes(1)
      expect(onReset1).toHaveBeenCalledWith('chat-1')
    })
    expect(onSave1).toHaveBeenCalledWith('bot-1', expect.objectContaining({ variant: 'local' }))
    expect(onDefer1).not.toHaveBeenCalled()
    first.unmount()

    // (b) D122 H2: "稍后" trap button is GONE — confirm modal offers ONLY "取消" and "保存并重开"; clicking "取消" does NOT mutate variant!
    const onSave2 = vi.fn(async () => {})
    const onReset2 = vi.fn(async () => {})
    const second = render(
      <BotSettingsModal
        open
        bot={bot}
        chat={activeChat}
        backendStatus={makeBackendStatusSource(view)}
        readMemory={readMemory}
        onResetSession={onReset2}
        onSave={onSave2}
        onDelete={vi.fn(async () => {})}
        onClose={vi.fn()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(document.querySelector<HTMLButtonElement>('[data-bot-settings-save=""]')!.disabled).toBe(false)
    })
    fireEvent.click(document.querySelector('[data-bot-variant-picker=""]')!)
    fireEvent.click(screen.getAllByRole('menuitem').find(el => el.textContent?.includes('本地模式'))!)
    fireEvent.click(document.querySelector('[data-bot-settings-save=""]')!)

    // No "稍后" trap button; cancel leaves variant untouched so existing session keeps working!
    expect(document.querySelector('[data-bot-variant-reset-later=""]')).toBeNull()
    const cancelBtn = document.querySelector('[data-bot-variant-reset-cancel=""]')
    expect(cancelBtn).not.toBeNull()
    fireEvent.click(cancelBtn!)

    expect(onSave2).not.toHaveBeenCalled()
    expect(onReset2).not.toHaveBeenCalled()
    second.unmount()

    // (c) D122 H2 re-verify: Previously-reset chat (`remoteSessionId === ''`) STILL triggers confirm dialog on mode change,
    // and clicking "保存并重开" calls both `onSave` and `onResetSession('chat-cold')` so stale `entry.args` are refreshed!
    const onSave3 = vi.fn(async () => {})
    const onReset3 = vi.fn(async () => {})
    const coldChat = makeChat({ chatId: 'chat-cold', botId: 'bot-1', remoteSessionId: '', variant: 'edge' })
    const third = render(
      <BotSettingsModal
        open
        bot={bot}
        chat={coldChat}
        backendStatus={makeBackendStatusSource(view)}
        readMemory={readMemory}
        onResetSession={onReset3}
        onSave={onSave3}
        onDelete={vi.fn(async () => {})}
        onClose={vi.fn()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(document.querySelector<HTMLButtonElement>('[data-bot-settings-save=""]')!.disabled).toBe(false)
    })
    fireEvent.click(document.querySelector('[data-bot-variant-picker=""]')!)
    fireEvent.click(screen.getAllByRole('menuitem').find(el => el.textContent?.includes('本地模式'))!)
    fireEvent.click(document.querySelector('[data-bot-settings-save=""]')!)

    // Confirm modal MUST appear even when `remoteSessionId === ''`!
    const coldConfirm = document.querySelector('[data-bot-variant-reset-confirm=""]')
    expect(coldConfirm).not.toBeNull()
    expect(onSave3).not.toHaveBeenCalled()
    fireEvent.click(coldConfirm!)
    await waitFor(() => {
      expect(onSave3).toHaveBeenCalledTimes(1)
      expect(onReset3).toHaveBeenCalledWith('chat-cold')
    })
    third.unmount()

    // (d) Brand-new Bot with NO chat record (`chat === undefined`) → saves directly with NO confirm dialog
    const onSave4 = vi.fn(async () => {})
    const onReset4 = vi.fn(async () => {})
    render(
      <BotSettingsModal
        open
        bot={bot}
        chat={undefined}
        backendStatus={makeBackendStatusSource(view)}
        readMemory={readMemory}
        onResetSession={onReset4}
        onSave={onSave4}
        onDelete={vi.fn(async () => {})}
        onClose={vi.fn()}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(document.querySelector<HTMLButtonElement>('[data-bot-settings-save=""]')!.disabled).toBe(false)
    })
    fireEvent.click(document.querySelector('[data-bot-variant-picker=""]')!)
    fireEvent.click(screen.getAllByRole('menuitem').find(el => el.textContent?.includes('本地模式'))!)
    fireEvent.click(document.querySelector('[data-bot-settings-save=""]')!)
    await waitFor(() => {
      expect(onSave4).toHaveBeenCalledTimes(1)
    })
    expect(document.querySelector('[data-bot-variant-reset-confirm=""]')).toBeNull()
    expect(onReset4).not.toHaveBeenCalled()
  })

  it('5. ChatsPanel, DirectChatTopbarButton, and ProfileSettings all display custom backend label "My Custom CLI" instead of raw id', () => {
    const customRow = makeBackendRow({ id: 'custom-x', label: 'My Custom CLI' })
    const data: BackendStatusSnapshot = {
      defaultBackend: 'custom-x',
      backends: [customRow],
    }
    const statusView: BackendStatusView = { status: 'ready', data, checking: false }

    // (a) ChatsPanel backend status card
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [], team: undefined, workflows: [], usage: undefined }
    const featuresSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false } }
    const backendObservable = { getSnapshot: () => statusView, subscribe: () => () => {} }
    const r1 = render(
      <ChatsPanel
        useChats={selector => selector(chatsSnap)}
        useTabInfo={() => ({ tab: { visible: true, actions: { openResource: vi.fn() } } }) as never}
        currentSessionId="sess-1"
        features={{ getSnapshot: () => featuresSnap, subscribe: () => () => {} }}
        backendStatus={backendObservable}
        refresh={vi.fn()}
        close={vi.fn(async () => {})}
        purge={vi.fn(async () => {})}
        t={t}
      />,
    )
    // Expand backend status disclosure to inspect backend row label
    const backendToggle = r1.container.querySelector('[data-disclosure-toggle=""]')
    if (backendToggle !== null) fireEvent.click(backendToggle)
    expect(r1.container.textContent).toContain('My Custom CLI')
    r1.unmount()

    // (b) DirectChatLauncher (DirectChatTopbarButton) dropdown
    const r2 = render(
      <DirectChatTopbarButton
        backendView={statusView}
        unprovisionedRoles={[]}
        startChat={vi.fn(async () => ({ chatId: 'c1', created: true }))}
        onOpened={vi.fn()}
        onError={vi.fn()}
        t={t}
      />,
    )
    fireEvent.click(r2.container.querySelector('[data-new-direct-chat=""]')!)
    expect(r2.container.textContent).toContain('My Custom CLI')
    r2.unmount()

    // (c) ProfileSettings defaultBackend <select> and summary
    const mainSnap = { status: 'ready' as const, value: { defaultBackend: 'custom-x', roles: true, workflow: false }, writable: true, revision: 1 }
    const dispSnap = { status: 'ready' as const, value: {}, writable: true, revision: 1 }
    const mainForm: SettingsForm = {
      getSnapshot: () => mainSnap,
      subscribe: () => () => {},
      mutate: vi.fn(async () => true),
    }
    const dispatcherForm: SettingsForm = {
      getSnapshot: () => dispSnap,
      subscribe: () => () => {},
      mutate: vi.fn(async () => true),
    }
    const backendsInfo: readonly ProfileBackendInfo[] = [{ id: 'custom-x', label: 'My Custom CLI' }]
    const r3 = render(
      <ProfileSettings
        forms={{ main: mainForm, dispatcher: dispatcherForm }}
        backends={backendsInfo}
        defaultBackend="custom-x"
        t={t}
      />,
    )
    // Collapsed summary shows custom label
    expect(r3.container.textContent).toContain('My Custom CLI')
    // Expand form and check <select> option label
    fireEvent.click(r3.container.querySelector('[data-config-section="main"] [data-disclosure-toggle=""]')!)
    const option = r3.container.querySelector<HTMLOptionElement>('select option[value="custom-x"]')
    expect(option).not.toBeNull()
    expect(option!.textContent).toBe('My Custom CLI')
    r3.unmount()
  })
})
