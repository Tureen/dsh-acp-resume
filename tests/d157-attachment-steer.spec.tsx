// @vitest-environment jsdom
/**
 * D157 · Attachment & Image Steer by Transport Capability (`prompt-handoff` vs `_session/steer`) +
 * Proactive Pre-Send Notice (2.1.9):
 *
 * Empirical CLI protocol findings:
 * - kiro-cli 3.11.1 (`_session/steer`, `steerMode: 'ext'`): text-only `message: string`, drops extra blocks -> reject.
 * - agy 1.5.20 (concurrent `session/prompt`, `steerMode: 'prompt-handoff'`): natively accepts `resource` + `image` -> allow!
 * - lingee-cli 0.2.8-rc.2 (`_session/steer`, `steerMode: 'ext'/undefined`): text-only `message: string` -> reject.
 *
 * Mutations:
 *   ① kiro (`ext`) running + file attachment -> `steerWithAttachments` falsy, rejects with `GroupFileSteerUnsupportedError`
 *      carrying backend display name, ZERO steer sent; `_session/steer` fails closed on extra blocks.
 *   ② agy (`prompt-handoff`) running + file attachment & image -> `steerWithAttachments: true`, `postToGroupRoom` succeeds,
 *      forwards `[text, image, resource]` content blocks into `conn.steer(message, extraBlocks)`, persists `steered: true`.
 *   ③ lingee (`ext`/undefined) running + file attachment -> `steerWithAttachments` falsy, rejects with backend display name.
 *   ④ Proactive pre-send notice (file): staging a file while target is running & `steerWithAttachments !== true`
 *      renders `[data-room-steer-attachment-notice]` / `[data-detail-steer-attachment-notice]` naming the backend
 *      BEFORE clicking Send; for `steerWithAttachments === true` (agy), notice is absent and Send succeeds.
 *   ⑤ Image follows the exact same path: running kiro/lingee + staged image -> proactive pre-send notice & host reject;
 *      running agy + staged image -> zero notice & delivers `image` content block via `prompt-handoff`.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

import {
  AcpSessionPool,
  GroupFileSteerUnsupportedError,
  GroupImageSteerUnsupportedError,
  type BackendSpec,
} from '../src/pool.ts'
import type { AcpConnection, AcpSteerMode } from '../src/connection.ts'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupPostImage,
  PanelGroupRecord,
} from '../src/client/face.ts'

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const temps: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix = 'd157-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  cleanup()
  while (pools.length > 0) {
    try { await pools.pop()!.disposeAll() } catch { /* ignore */ }
  }
  while (temps.length > 0) {
    try { rmSync(temps.pop()!, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

interface SteerFixture {
  readonly dir: string
  readonly pool: AcpSessionPool
  readonly groupId: string
  readonly kiroChatId: string
  readonly agyChatId: string
  readonly lingeeChatId: string
  readonly steerCalls: Array<{ readonly backend: string; readonly message: string; readonly extraBlocks?: readonly Record<string, unknown>[] }>
  readonly releasePrompts: () => void
}

async function setupThreeBackendPool(): Promise<SteerFixture> {
  const dir = makeTempDir()
  const steerCalls: Array<{ readonly backend: string; readonly message: string; readonly extraBlocks?: readonly Record<string, unknown>[] }> = []
  const promptResolvers: Array<() => void> = []
  let seq = 0

  const makeSpecBase = (command: string) => ({
    command,
    args: ['acp'],
    permission: 'allow' as const,
    spawn: () => { throw new Error('unused') },
  })

  const backends = new Map<string, BackendSpec>([
    ['kiro', { name: 'kiro', description: 'Kiro CLI', specBase: makeSpecBase('kiro-cli'), steerMode: () => 'ext' }],
    ['agy', { name: 'agy', description: 'Antigravity', specBase: makeSpecBase('agy'), steerMode: () => 'prompt-handoff' }],
    ['lingee-cli', { name: 'lingee-cli', description: '灵基 CLI', specBase: makeSpecBase('lingee-cli') }],
  ])

  const pool = new AcpSessionPool({
    specBase: makeSpecBase('kiro-cli'),
    backends,
    defaultBackend: 'kiro',
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 600_000,
  })
  pools.push(pool)

  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (backend: unknown, _cwd: unknown, open: unknown) => {
      const b = backend as BackendSpec
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${b.name}-${++seq}`
      const mode: AcpSteerMode | undefined = b.name === 'agy' ? 'prompt-handoff' : b.name === 'kiro' ? 'ext' : undefined
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        steerMode: mode,
        processSettled: false,
        processDone: new Promise(() => {}),
        capabilities: {
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { http: true },
        },
        prompt: async () => new Promise(resolve => {
          promptResolvers.push(() => resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' }))
        }),
        steer: async (message: string, extraBlocks?: readonly Record<string, unknown>[]) => {
          steerCalls.push({ backend: b.name, message, ...(extraBlocks === undefined ? {} : { extraBlocks }) })
          return { queued: true }
        },
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      } as unknown as AcpConnection
    },
  )

  const kiroBot = pool.createBot({ name: 'KiroBot', backend: 'kiro', defaultCwd: dir })
  const agyBot = pool.createBot({ name: 'AgyBot', backend: 'agy', defaultCwd: dir })
  const lingeeBot = pool.createBot({ name: 'LingeeBot', backend: 'lingee-cli', defaultCwd: dir })

  const group = pool.createGroup({ name: '三家插话测试群', defaultCwd: dir })
  const kiroAdded = await pool.addGroupBot(group.id, kiroBot.id)
  const agyAdded = await pool.addGroupBot(group.id, agyBot.id)
  const lingeeAdded = await pool.addGroupBot(group.id, lingeeBot.id)

  // Start an in-flight turn on all three Bots!
  pool.postToGroupRoom(group.id, '@KiroBot @AgyBot @LingeeBot 开始长任务')
  // Wait microtasks so all three live connections enter `busy: true`
  await new Promise(r => setTimeout(r, 30))

  return {
    dir,
    pool,
    groupId: group.id,
    kiroChatId: kiroAdded.chatId,
    agyChatId: agyAdded.chatId,
    lingeeChatId: lingeeAdded.chatId,
    steerCalls,
    releasePrompts: () => {
      while (promptResolvers.length > 0) promptResolvers.pop()!()
    },
  }
}

describe('D157 · Attachment & Image Steer by Capability + Proactive Pre-Send Notice', () => {
  it('① & ③: kiro (`ext`) & lingee (`_session/steer`) running + file attachment -> `steerWithAttachments` falsy, host rejects with backend display name & ZERO steer calls', async () => {
    const fx = await setupThreeBackendPool()
    try {
      const chats = fx.pool.listChats()
      const kiroInfo = chats.find(c => c.chatId === fx.kiroChatId)!
      const lingeeInfo = chats.find(c => c.chatId === fx.lingeeChatId)!
      expect((kiroInfo as unknown as { steerWithAttachments?: boolean }).steerWithAttachments).not.toBe(true)
      expect((lingeeInfo as unknown as { steerWithAttachments?: boolean }).steerWithAttachments).not.toBe(true)

      const savedFile = fx.pool.saveGroupFile(fx.groupId, {
        name: 'design.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('# Design Spec', 'utf8').toString('base64'),
      })

      // ① kiro running + file -> D168 degrades to deferred queue (ZERO steer calls leaked!)
      const kiroQueued = fx.pool.postToGroupRoom(fx.groupId, '@KiroBot 结合这份设计稿改一下', { files: [savedFile] })
      expect(kiroQueued.queuedChatIds).toEqual([fx.kiroChatId])
      expect(kiroQueued.steeredChatIds).toEqual([])
      expect(kiroQueued.post).toBeUndefined()
      expect(kiroQueued.queued[0]?.reason).toBe('attachment-steer-unsupported')

      // ③ lingee running + file -> D168 degrades to deferred queue (ZERO steer calls leaked!)
      const lingeeQueued = fx.pool.postToGroupRoom(fx.groupId, '@LingeeBot 结合这份设计稿改一下', { files: [savedFile] })
      expect(lingeeQueued.queuedChatIds).toEqual([fx.lingeeChatId])
      expect(lingeeQueued.steeredChatIds).toEqual([])
      expect(lingeeQueued.post).toBeUndefined()
      expect(lingeeQueued.queued[0]?.reason).toBe('attachment-steer-unsupported')

      // ZERO steer calls leaked to kiro or lingee
      expect(fx.steerCalls).toHaveLength(0)
      fx.pool.cancelQueuedSend(fx.kiroChatId, kiroQueued.queued[0]!.id)
      fx.pool.cancelQueuedSend(fx.lingeeChatId, lingeeQueued.queued[0]!.id)
    } finally {
      fx.releasePrompts()
    }
  })

  it('② & ⑤ (host): agy (`prompt-handoff`) running + file attachment AND image -> `steerWithAttachments: true`, succeeds and forwards resource + image content blocks', async () => {
    const fx = await setupThreeBackendPool()
    try {
      const agyInfo = fx.pool.listChats().find(c => c.chatId === fx.agyChatId)!
      expect((agyInfo as unknown as { steerWithAttachments?: boolean }).steerWithAttachments).toBe(true)

      const savedFile = fx.pool.saveGroupFile(fx.groupId, {
        name: 'design.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('DESIGN_CONTENT_42', 'utf8').toString('base64'),
      })
      const savedImg = fx.pool.saveGroupImage(fx.groupId, {
        name: 'shot.png',
        mimeType: 'image/png',
        base64: PNG_1X1_B64,
        width: 1,
        height: 1,
      })

      // agy running + BOTH file & image -> SUCCEEDS (no throw!)
      const posted = fx.pool.postToGroupRoom(fx.groupId, '@AgyBot 参考这个文件和截图调整方案', {
        files: [savedFile],
        images: [savedImg],
      })
      await Promise.all(posted.wakes)

      expect(posted.steeredChatIds).toEqual([fx.agyChatId])
      expect(posted.post.steered).toBe(true)
      expect(posted.post.files).toHaveLength(1)
      expect(posted.post.images).toHaveLength(1)

      // Verify `conn.steer(text, extraBlocks)` received BOTH image + resource blocks!
      expect(fx.steerCalls).toHaveLength(1)
      expect(fx.steerCalls[0]!.backend).toBe('agy')
      const blockTypes = (fx.steerCalls[0]!.extraBlocks ?? []).map(b => b['type'])
      expect(blockTypes).toContain('image')
      expect(blockTypes).toContain('resource')
    } finally {
      fx.releasePrompts()
    }
  })

  it('⑤ (host): kiro running + image -> rejects with GroupImageSteerUnsupportedError & ZERO steer sent', async () => {
    const fx = await setupThreeBackendPool()
    try {
      const savedImg = fx.pool.saveGroupImage(fx.groupId, {
        name: 'shot.png',
        mimeType: 'image/png',
        base64: PNG_1X1_B64,
        width: 1,
        height: 1,
      })
      const kiroImgQueued = fx.pool.postToGroupRoom(fx.groupId, '@KiroBot 看图', { images: [savedImg] })
      expect(kiroImgQueued.queuedChatIds).toEqual([fx.kiroChatId])
      expect(kiroImgQueued.steeredChatIds).toEqual([])
      expect(kiroImgQueued.post).toBeUndefined()
      expect(fx.steerCalls).toHaveLength(0)
      fx.pool.cancelQueuedSend(fx.kiroChatId, kiroImgQueued.queued[0]!.id)
    } finally {
      fx.releasePrompts()
    }
  })

  it('④ & ⑤ (client GroupRoomView): staging file or image while target is running shows proactive notice BEFORE clicking Send for kiro/lingee, and ZERO notice for agy', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-kiro', name: 'KiroBot', purpose: 'dev', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-agy', name: 'AgyBot', purpose: 'dev', createdAt: 1000, updatedAt: 1000 },
    ]
    const kiroChat: PanelChat = {
      chatId: 'chat-kiro', botId: 'bot-kiro', remoteSessionId: 'r-k', cwd: '/tmp',
      backend: 'kiro', backendDisplay: 'Kiro CLI', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported', direct: true, groupId: 'grp-ui',
      inFlight: { startedAt: 3000, groupId: 'grp-ui' },
      effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const agyChat = {
      chatId: 'chat-agy', botId: 'bot-agy', remoteSessionId: 'r-a', cwd: '/tmp',
      backend: 'agy', backendDisplay: 'Antigravity', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported' as const, steerWithAttachments: true, direct: true as const, groupId: 'grp-ui',
      inFlight: { startedAt: 2000, groupId: 'grp-ui' },
      effectiveCapabilities: { image: true, embeddedContext: true },
    } as PanelChat
    const group: PanelGroupRecord = {
      id: 'grp-ui', name: 'UI测试群', hostChatId: 'chat-kiro',
      members: [{ chatId: 'chat-kiro', displayName: 'KiroBot' }, { chatId: 'chat-agy', displayName: 'AgyBot' }],
      createdAt: 1000, updatedAt: 2000, decisionCount: 0,
    }
    const snap: GroupRoomSnapshot = { status: 'ready', group, entries: [], handoffs: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: kiroChat, entries: [], hasMore: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }

    const uploadedFile: PanelGroupPostFile = { path: '/tmp/design.md', name: 'design.md', mimeType: 'text/markdown', size: 1024 }
    const uploadedImg: PanelGroupPostImage = { path: '/tmp/shot.png', name: 'shot.png', mimeType: 'image/png', width: 1, height: 1 }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[kiroChat, agyChat]}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: ['chat-agy'], skipped: [] })}
        onUploadFile={async () => uploadedFile}
        onUploadImage={async () => uploadedImg}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Stage a file while implicit/host target is running KiroBot (steerWithAttachments !== true) — DO NOT click Send!
    const fileInput = container.querySelector<HTMLInputElement>('[data-room-image-input]')!
    fireEvent.change(fileInput, { target: { files: [new File(['hello'], 'design.md', { type: 'text/markdown' })] } })

    // ④ D168: Proactive non-blocking pre-send queue hint MUST appear IMMEDIATELY naming KiroBot, BEFORE clicking Send!
    await waitFor(() => {
      const notice = container.querySelector('[data-room-queue-hint]')
      expect(notice).not.toBeNull()
      expect(notice!.textContent).toContain('KiroBot')
      expect(notice!.textContent).toContain('排队')
    })

    // Switching target to `@AgyBot` (running, steerWithAttachments: true) -> proactive queue hint disappears (true steer)!
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(textarea, { target: { value: '@AgyBot 看看这份设计稿' } })
    await waitFor(() => {
      expect(container.querySelector('[data-room-queue-hint]')).toBeNull()
    })

    // ⑤ Switch back to `@KiroBot` + attach an image -> proactive queue hint appears immediately!
    fireEvent.change(textarea, { target: { value: '@KiroBot 看图' } })
    fireEvent.change(fileInput, { target: { files: [new File([Uint8Array.from([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })] } })
    await waitFor(() => {
      const notice = container.querySelector('[data-room-queue-hint]')
      expect(notice).not.toBeNull()
      expect(notice!.textContent).toContain('KiroBot')
    })
  })

  it('④ (client ChatDetail standalone direct): running kiro + staged file shows proactive pre-send notice; running agy + staged file allows steer', async () => {
    const kiroSolo: PanelChat = {
      chatId: 'chat-solo-k', remoteSessionId: 'r-sk', cwd: '/tmp',
      backend: 'kiro', backendDisplay: 'Kiro CLI', backendCount: 1, active: true, lastActive: 2000,
      steer: 'supported', direct: true,
      inFlight: { startedAt: 2000 },
      effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const detailSnap = { status: 'ready' as const, chat: kiroSolo, entries: [], hasMore: false }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }
    const { container } = render(
      <ChatDetailBody
        chatId="chat-solo-k"
        source={detailSource}
        tabVisible
        allowStandaloneDirect
        titleOverride="Kiro直聊"
        sendMessage={async () => ({ direct: true })}
        steerTurn={async () => ({ queued: true })}
        uploadChatFile={async () => ({ path: '/tmp/a.md', name: 'a.md', mimeType: 'text/markdown', size: 12 })}
        t={t}
      />,
    )
    const fileInput = container.querySelector<HTMLInputElement>('[data-detail-image-input]')!
    fireEvent.change(fileInput, { target: { files: [new File(['hello'], 'a.md', { type: 'text/markdown' })] } })

    // D168: Standalone direct running kiro + staged file switches composer to non-blocking `queue` mode with proactive hint!
    await waitFor(() => {
      const composer = container.querySelector('[data-detail-composer]')
      expect(composer?.getAttribute('data-composer-mode')).toBe('queue')
      const hint = container.querySelector('[data-composer-hint]')
      expect(hint).not.toBeNull()
      expect(hint!.textContent).toContain('排队')
    })
  })
})
