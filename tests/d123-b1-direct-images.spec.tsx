// @vitest-environment jsdom
/**
 * D123 B1: Standalone / ungrouped Bot direct chat image attachments (host + client).
 *
 * Mutations verified:
 * 1. Ungrouped Bot direct chat uploads PNG + calls `workbenchSend(chatId, text, [img])` ->
 *    host validates via `supportsImagesFor`, forwards ACP `image` ContentBlock to backend,
 *    and persists `images` metadata on the turn log / `turns` projection.
 * 2. Ungrouped Bot on backend with `promptCapabilities.image === false` ->
 *    host rejects `workbenchSend` with `images` BEFORE calling backend `prompt`.
 * 3. Client `ChatDetailBody` (ungrouped Bot direct chat):
 *    - Renders attach button, accepts PNG file, uploads via `uploadChatImage`, and passes `images` to `sendMessage`.
 *    - When `chat.effectiveCapabilities.image === false`, disables attach button and shows hint.
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  extractMarkdownPlainText: (text: string) => text,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => <div data-menu="">{anchor}{open ? children : null}</div>,
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>,
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: () => null,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}))

import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import type { DetailSource } from '../src/client/detail-source.ts'
import type { PanelChat, PanelGroupPostImage } from '../src/client/face.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = join(process.cwd(), 'tests', 'mock-acp-server.ts')

const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const t: PanelTranslate = (key, params) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-b1-'))
  tempDirs.push(dir)
  return dir
}

function makePool(dir: string, envExtra: Record<string, string>): { pool: AcpSessionPool; logFile: string } {
  const logFile = join(dir, 'prompt-log.jsonl')
  const specBase = {
    command: process.execPath,
    args: [mockServer],
    permission: 'reject' as const,
    env: {
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
      MOCK_PROMPT_BLOCKS_FILE: logFile,
      ...envExtra,
    },
    disposeEofGraceMs: 250,
    disposeGraceMs: 250,
    spawn: nodeSpawn,
  }
  const backends = new Map<string, BackendSpec>([
    ['default', { name: 'default', description: 'mock-acp', specBase, rawArgs: [mockServer], agentEngine: 'none' }],
  ])
  return {
    pool: new AcpSessionPool({
      specBase,
      backends,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    }),
    logFile,
  }
}

async function makePanel(pool: AcpSessionPool, homeDir: string): Promise<{ host: AcpResumePanelService; dispose: () => Promise<void> }> {
  const ctx = new Context()
  const fiber = await ctx.plugin({
    name: 'd123-b1-panel',
    apply: (c: Context) => {
      c.provide('invocation' as never, { peer: { principal: { kind: 'owner' } } } as never)
      new AcpResumePanelService(c, pool, undefined, undefined, undefined, undefined, { homeDir })
    },
  })
  const host = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
  return { host, dispose: async () => { await fiber.dispose() } }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap = { status: 'ready' as const, chat, entries: [], total: 0, fetchedAt: Date.now() }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ seq: 1, kind: 'turn', startedAt: 0, at: 0, message: '', output: '', stopReason: 'completed', freshSession: false }),
    dispose: () => {},
  } as unknown as DetailSource
}

function makeChat(overrides: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId: 'chat-solo-1',
    cwd: '/tmp/ws',
    backend: 'kiro-cli',
    backendDisplay: 'kiro-cli',
    direct: true,
    botId: 'bot-solo-1',
    active: true,
    turnCount: 0,
    lastActive: Date.now(),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('D123 B1: ungrouped Bot direct chat image attachments', () => {
  it('host uploads PNG for ungrouped Bot chat, forwards ACP image block, and persists turn images', async () => {
    const dir = makeTempDir()
    const { pool, logFile } = makePool(dir, {
      MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: true } }),
    })
    const { host, dispose } = await makePanel(pool, dir)
    try {
      const created = await host.workbenchCreateBot({ name: 'SoloBot', cwd: dir, startSession: true })
      const chatId = created.chat!.chatId
      const uploaded = host.workbenchUploadChatImage(chatId, 'pixel.png', 'image/png', VALID_PNG_BASE64)
      expect(uploaded.path).toMatch(/\.png$/)

      const readBack = host.workbenchReadChatImage(chatId, uploaded.path)
      expect(readBack.mimeType).toBe('image/png')
      expect(readBack.dataUrl).toContain(VALID_PNG_BASE64)

      await host.workbenchSend(chatId, 'what color?', [uploaded])
      await vi.waitFor(() => {
        const turns = host.turns(chatId)
        expect(turns.entries.some(e => e.kind === 'turn')).toBe(true)
      }, { timeout: 5000 })
      const settled = host.turns(chatId).entries.find(e => e.kind === 'turn')
      expect(settled).toMatchObject({ kind: 'turn', stopReason: 'completed' })

      const promptLines = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as readonly { type?: string; mimeType?: string; data?: string }[])
      const imgBlock = promptLines[0]?.find(b => b.type === 'image')
      expect(imgBlock).toEqual({
        type: 'image',
        mimeType: 'image/png',
        data: VALID_PNG_BASE64,
      })

      const turn = host.turns(chatId).entries[0] as { images?: readonly PanelGroupPostImage[] }
      expect(turn.images?.[0]?.path).toBe(uploaded.path)
    } finally {
      await dispose()
      await pool.disposeAll()
    }
  })

  it('host rejects ungrouped Bot direct chat image when backend effectiveCapabilities.image === false', async () => {
    const dir = makeTempDir()
    const { pool, logFile } = makePool(dir, {
      MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: false } }),
    })
    const { host, dispose } = await makePanel(pool, dir)
    try {
      const created = await host.workbenchCreateBot({ name: 'NoImgBot', cwd: dir, startSession: true })
      const chatId = created.chat!.chatId
      const uploaded = host.workbenchUploadChatImage(chatId, 'pixel.png', 'image/png', VALID_PNG_BASE64)

      await expect(host.workbenchSend(chatId, 'see this?', [uploaded])).rejects.toThrow(/image|图片/i)
      const promptSent = (() => {
        try { return readFileSync(logFile, 'utf8').trim().length > 0 } catch { return false }
      })()
      expect(promptSent).toBe(false)
    } finally {
      await dispose()
      await pool.disposeAll()
    }
  })

  it('client ChatDetailBody attaches PNG and passes images to sendMessage, and disables when image === false', async () => {
    const uploadedImg: PanelGroupPostImage = { path: 'abc.png', name: 'pixel.png', mimeType: 'image/png' }
    const uploadChatImage = vi.fn(async () => uploadedImg)
    const sendMessage = vi.fn(async () => ({ direct: true as const }))
    const chat = makeChat()
    const { container, rerender } = render(
      <ChatDetailBody
        readOnly={false}
        allowStandaloneDirect
        tabVisible
        chatId={chat.chatId}
        titleOverride="SoloBot"
        source={makeDetailSource(chat)}
        sendMessage={sendMessage}
        uploadChatImage={uploadChatImage}
        t={t}
      />,
    )

    const attachBtn = container.querySelector<HTMLButtonElement>('[data-detail-attach-image]')
    expect(attachBtn).not.toBeNull()
    expect(attachBtn!.disabled).toBe(false)

    const fileInput = container.querySelector<HTMLInputElement>('[data-detail-image-input]')
    expect(fileInput).not.toBeNull()
    const bytes = Uint8Array.from(atob(VALID_PNG_BASE64), c => c.charCodeAt(0))
    const pngFile = new File([bytes], 'pixel.png', { type: 'image/png' })
    fireEvent.change(fileInput!, { target: { files: [pngFile] } })

    await waitFor(() => {
      expect(uploadChatImage).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-detail-staged-image]')).not.toBeNull()
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(textarea, { target: { value: 'describe image' } })
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-composer-submit]')!
    fireEvent.click(submitBtn)

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledTimes(1)
    })
    expect(sendMessage).toHaveBeenCalledWith(chat.chatId, 'describe image', false, [uploadedImg])

    const disabledChat = makeChat({
      variantLabel: '端云模式',
      effectiveCapabilities: { image: false },
    })
    rerender(
      <ChatDetailBody
        readOnly={false}
        allowStandaloneDirect
        tabVisible
        chatId={disabledChat.chatId}
        titleOverride="SoloBot"
        source={makeDetailSource(disabledChat)}
        sendMessage={sendMessage}
        uploadChatImage={uploadChatImage}
        t={t}
      />,
    )
    const disabledBtn = container.querySelector<HTMLButtonElement>('[data-detail-attach-image]')!
    expect(disabledBtn.disabled).toBe(true)
    const hint = container.querySelector('[data-detail-image-disabled-hint]')
    expect(hint?.textContent).toContain('端云模式')
  })
})
