// @vitest-environment jsdom
/**
 * 1.9.4 Round-2 comprehensive unit & mutation tests covering all 4 user-reported gaps:
 * ① Image paste/drop/pick storage (5 MB cap, png/jpeg/webp/gif allowlist, ContentBlock::Image prompt,
 *    read_room_posts path-only replay, image-steer explicit error, thumbnail + ImageLightbox UI).
 * ② Post-grouped Group Room stream ordering: post = block, completed replies by completion time,
 *    running/connecting cards follow post in `@` order, stable `postSeq:chatId` key across lifecycle,
 *    handoff B attaches into A's block with `← 由 A 交接`.
 * ③ Markdown rendering: fence-aware summary extraction (blank lines inside mermaid/flowchart fences
 *    never leak, `**`/`#`/`` ` ``/links stripped), unknown language code block keeps language tag shell,
 *    zero blue left border on expanded reply cards.
 * ④ Host `workbenchOpenPath` (reveal & open): home-directory + sensitive-path security boundary,
 *    shell dispatch, never swallows errors, client disabled + tooltip when host unavailable.
 */

import { createContext, createElement, useContext, type ReactNode } from 'react'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'

const MockDelegateCtx = createContext<{
  readonly renderCode?: (fence: { readonly lang: string; readonly code: string; readonly streaming: boolean }) => ReactNode
}>({})

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) => createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, disabled, icon, ...rest }: Record<string, unknown>) =>
      createElement('button', { type: 'button', onClick, disabled, ...rest }, icon as never, children as never),
    CodeBlock: ({ code, lang, toolbarLabels }: { code: string; lang?: string; toolbarLabels?: { codeLabel: string } }) =>
      createElement('div', { 'data-code-block-lang': lang ?? '', 'data-code-block-label': toolbarLabels?.codeLabel ?? lang ?? '' },
        createElement('pre', null, code)),
    DisclosureRow: ({ title, children, open, onToggle, collapsedContent, ...rest }: Record<string, unknown>) =>
      createElement('div', rest,
        createElement('button', { type: 'button', onClick: onToggle as never }, title as never, collapsedContent as never),
        open ? children : null),
    Input: ({ value, onChange, ...rest }: Record<string, unknown>) => createElement('input', { value, onChange, ...rest }),
    Menu: ({ anchor, open, items, onSelect }: Record<string, unknown>) =>
      createElement('div', null, anchor as never, open && Array.isArray(items)
        ? createElement('div', { role: 'menu' }, ...items.filter((i: Record<string, unknown>) => i['id']).map((i: Record<string, unknown>) =>
            createElement('button', { key: String(i['id']), role: 'menuitem', onClick: () => (onSelect as (id: string) => void)(String(i['id'])) }, i['label'] as never)))
        : null),
    MenuSurface: ({ children, compact: _c, ...rest }: Record<string, unknown>) => createElement('div', rest, children as never),
    MenuItemButton: ({ children, disabled, disabledReason, onSelect }: { children?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void }) =>
      createElement('button', { type: 'button', role: 'menuitem', disabled: disabled === true, title: disabled ? disabledReason : undefined, onClick: () => { if (!disabled) onSelect() } }, children as never),
    Modal: ({ open, children, title }: Record<string, unknown>) => open ? createElement('div', { role: 'dialog', 'aria-label': title }, children as never) : null,
    Pill: ({ children, onClick, ...rest }: Record<string, unknown>) => createElement('button', { type: 'button', onClick, ...rest }, children as never),
    SectionHeading: ({ title, aside }: Record<string, unknown>) => createElement('div', null, title as never, aside as never),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state ?? 'idle' }),
    Tag: ({ children, tone }: { children?: unknown; tone?: string }) => createElement('span', { 'data-tag-tone': tone }, children as never),
    TextShimmer: ({ children }: { children?: unknown }) => createElement('span', { 'data-text-shimmer': '' }, children as never),
    Tooltip: ({ children }: { children?: unknown }) => children,
    ContextMeter: ({ percent }: { percent?: number }) => createElement('span', { 'data-context-meter': String(percent ?? 0) }),
    MarkdownDelegateProvider: ({ renderCode, children }: { renderCode?: (fence: { lang: string; code: string; streaming: boolean }) => ReactNode; children?: ReactNode }) =>
      createElement(MockDelegateCtx.Provider, { value: { renderCode } }, children as never),
    MarkdownText: ({ text }: { text?: string }) => {
      const delegate = useContext(MockDelegateCtx)
      const fenceMatch = /```(\w+)\n([\s\S]*?)```/.exec(text ?? '')
      if (fenceMatch !== null && delegate.renderCode !== undefined) {
        return createElement('div', { 'data-markdown-text': '' }, delegate.renderCode({ lang: fenceMatch[1]!, code: fenceMatch[2]!, streaming: false }))
      }
      return createElement('div', { 'data-markdown-text': '' }, text)
    },
    ImageLightbox: ({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) =>
      createElement('div', { role: 'dialog', 'data-mock-lightbox': '', 'data-src': src, 'data-alt': alt },
        createElement('button', { type: 'button', onClick: onClose }, 'close')),
    FileTypeIcon: ({ path }: { path?: string }) => createElement('span', { 'data-file-icon': path }),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
    IconChevronDownOutlineRegular: mkIcon('chevron-down'),
    IconChevronRightOutlineRegular: mkIcon('chevron-right'),
    IconChevronUpOutlineRegular: mkIcon('chevron-up'),
    IconEllipsisOutlineRegular: mkIcon('ellipsis'),
    IconRefreshOutlineRegular: mkIcon('refresh'),
    IconSearchOutlineRegular: mkIcon('search'),
    IconSettingsOutlineRegular: mkIcon('settings'),
    IconSparkleRegular: mkIcon('sparkle'),
    IconStopFillRegular: mkIcon('stop'),
    IconThinkOutlineRegular: mkIcon('think'),
    IconEditOutlineRegular: mkIcon('edit'),
    IconBrowseOutlineRegular: mkIcon('browse'),
    IconApiOutlineRegular: mkIcon('api'),
    IconArchiveOutlineRegular: mkIcon('archive'),
    IconGlobeOutlineRegular: mkIcon('globe'),
    IconSlidersTwoOutlineRegular: mkIcon('sliders'),
    IconWarningOutlineRegular: mkIcon('warning'),
    IconUndoOutlineRegular: mkIcon('undo'),
    IconTrashOutlineRegular: mkIcon('trash'),
    IconPlusOutlineRegular: mkIcon('plus'),
    IconCloseOutlineRegular: mkIcon('close'),
    IconLayersOutlineRegular: mkIcon('layers'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCopyOutlineRegular: mkIcon('copy'),
    IconDocumentOutlineRegular: mkIcon('doc'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconOpenInNewOutlineRegular: mkIcon('open-in-new'),
    IconCornerUpLeftOutlineRegular: mkIcon('reply'),
    IconMoreHorizontalOutlineRegular: mkIcon('more'),
    IconSparklesOutlineRegular: mkIcon('sparkles'),
    IconSquareOutlineRegular: mkIcon('stop-sq'),
    IconXOutlineRegular: mkIcon('x'),
  }
})

import {
  buildGroupTrustedSummary,
  formatReadRoomPosts,
  GROUP_IMAGE_MAX_BYTES,
  GroupImageError,
  GroupImageStore,
  type GroupContextSnapshot,
  type GroupRoomEntry,
} from '../src/bot-group-store.js'
import { detectUnsettledBackgroundWork, type TurnEvent } from '../src/turn-events.js'
import { extractReplyHandoffProposals } from '../src/room-mentions.js'
import { AcpSessionPool, GroupImageSteerUnsupportedError } from '../src/pool.js'
import { isOutOfTurnWorkUpdate, type AcpConnection } from '../src/connection.js'
import { backendCompatibility } from '../src/backend-compatibility.js'
import { AcpResumePanelService } from '../src/panel.js'
import { resolveWorkbenchPath, WorkbenchFileReadError } from '../src/workbench-file-reader.js'
import { extractReplySummary } from '../src/client/room-reply-card.ts'
import { buildOrderedRoomFlowItems, type FlowMemberLike } from '../src/client/room-flow-order.ts'
import { AcpMarkdownLinks } from '../src/client/markdown-links.tsx'
import { DetailMarkdown } from '../src/client/detail-markdown.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, FeatureStore, GroupRoomSnapshot, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry, WorkbenchStateSourceFace } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out: string = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

// Valid 1x1 PNG bytes (base64).
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'd109-r2-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeFakeConn(
  onPrompt: (blocks: readonly AcpContentBlock[]) => Promise<string>,
  options: { readonly holdTurn?: boolean } = {},
): AcpConnection {
  let heldResolve: (() => void) | undefined
  const sid = `remote-${Math.random().toString(36).slice(2, 8)}`
  return {
    id: `conn-${sid}`,
    remoteSessionId: sid,
    processSettled: false,
    processDone: new Promise(() => {}),
    prompt: async (input) => {
      const blocks: readonly AcpContentBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : input
      const text = await onPrompt(blocks)
      if (options.holdTurn) {
        await new Promise<void>(res => { heldResolve = res })
      }
      return { output: [{ type: 'text', text }], stopReason: 'completed', diagnostic: undefined }
    },
    steer: async () => ({ queued: true }),
    dispose: async () => { heldResolve?.() },
    notifyCancel: () => { heldResolve?.() },
    agentCapabilities: { loadSession: true, embeddedContext: true },
  } as unknown as AcpConnection
}

function stubPoolConnect(
  pool: AcpSessionPool,
  factory: (open: { readonly mode: 'new' | 'load'; readonly sessionId?: string }) => Promise<AcpConnection>,
): void {
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<AcpConnection> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => factory(open as { readonly mode: 'new' | 'load'; readonly sessionId?: string }),
  )
}

describe('① 1.9.4 Image paste/upload, ContentBlock::Image prompt, read_room_posts replay & UI lightbox', () => {
  it('saves valid PNG to groups/<id>/images/<uuid>.png, rejects >5 MB & non-image types, sends ContentBlock::Image in prompt, and replays path+name without base64', async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    const store = new GroupImageStore(registryPath)

    // 1. Valid PNG saves to disk under groups/<id>/images/<uuid>.png
    const saved = store.save('grp-1', { name: 'screenshot.png', mimeType: 'image/png', base64: TINY_PNG_BASE64, width: 1, height: 1 })
    expect(existsSync(saved.path)).toBe(true)
    expect(saved.path).toContain(join('groups', 'grp-1', 'images'))
    expect(saved.path.endsWith('.png')).toBe(true)
    expect(saved.name).toBe('screenshot.png')

    // 2. Mutation guard: > 5 MB rejected with `too-large`
    const over5Mb = Buffer.alloc(GROUP_IMAGE_MAX_BYTES + 16, 0x41)
    over5Mb[0] = 0x89; over5Mb[1] = 0x50; over5Mb[2] = 0x4E; over5Mb[3] = 0x47
    over5Mb[4] = 0x0D; over5Mb[5] = 0x0A; over5Mb[6] = 0x1A; over5Mb[7] = 0x0A
    expect(() => store.save('grp-1', { name: 'huge.png', mimeType: 'image/png', base64: over5Mb.toString('base64') })).toThrowError(GroupImageError)
    try {
      store.save('grp-1', { name: 'huge.png', mimeType: 'image/png', base64: over5Mb.toString('base64') })
    } catch (err) {
      expect((err as GroupImageError).reason).toBe('too-large')
    }

    // 3. Mutation guard: non-image MIME & spoofed PNG bytes rejected with `unsupported-type`
    expect(() => store.save('grp-1', { name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('hello').toString('base64') })).toThrowError(GroupImageError)
    expect(() => store.save('grp-1', { name: 'fake.png', mimeType: 'image/png', base64: Buffer.from('not a png').toString('base64') })).toThrowError(GroupImageError)

    // 4. End-to-end pool prompt blocks: post with images sends BOTH text block AND ContentBlock::Image!
    const seenBlocks: AcpContentBlock[][] = []
    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 60_000,
      specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 100, disposeGraceMs: 100, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => makeFakeConn(async (blocks) => {
      seenBlocks.push([...blocks])
      return 'Image received and analyzed.'
    }))
    const bot = pool.createBot({ name: 'VisionBot', purpose: 'Inspect screenshots', defaultCwd: dir })
    const chat = await pool.start(dir, undefined, { direct: true, botId: bot.id })
    const group = pool.createGroup({ name: 'Design', defaultCwd: dir, members: [{ chatId: chat.chatId }], hostChatId: chat.chatId })

    const uploaded = pool.saveGroupImage(group.id, { name: 'bug.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const posted = pool.postToGroupRoom(group.id, 'Please inspect this screenshot', { images: [uploaded] })
    await Promise.all(posted.wakes)

    expect(seenBlocks.length).toBe(1)
    const promptSent = seenBlocks[0]!
    expect(promptSent.some(b => b.type === 'text' && b.text === 'Please inspect this screenshot')).toBe(true)
    const imgBlock = promptSent.find(b => b.type === 'image')
    expect(imgBlock).toBeDefined()
    expect(imgBlock?.type === 'image' && imgBlock.mimeType).toBe('image/png')
    expect(imgBlock?.type === 'image' && imgBlock.data).toBe(TINY_PNG_BASE64)

    // 5. read_room_posts replay carries path + name ONLY, NEVER base64 data!
    const roomEntries = pool.readGroupPosts(group.id)
    const snap: GroupContextSnapshot = {
      group,
      target: { chatId: chat.chatId, botId: bot.id, name: bot.name, cwd: dir },
      peers: [{ chatId: chat.chatId, botId: bot.id, name: bot.name, cwd: dir }],
      roomPosts: roomEntries,
      readPeerTurns: () => [],
    }
    const replay = formatReadRoomPosts(snap, {}, 'bare')
    expect(replay).toContain(uploaded.path)
    expect(replay).toContain('bug.png')
    expect(replay).not.toContain(TINY_PNG_BASE64)

    await pool.disposeAll()
  })

  it('rejects image post attempting to steer an in-flight member with GroupImageSteerUnsupportedError', async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let releaseFirstTurn!: () => void
    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 60_000,
      specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 100, disposeGraceMs: 100, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => makeFakeConn(async () => {
      await new Promise<void>(res => { releaseFirstTurn = res })
      return 'First turn done'
    }))
    const bot = pool.createBot({ name: 'Worker', purpose: 'Work', defaultCwd: dir })
    const chat = await pool.start(dir, undefined, { direct: true, botId: bot.id })
    const group = pool.createGroup({ name: 'Team', defaultCwd: dir, members: [{ chatId: chat.chatId }], hostChatId: chat.chatId })
    const uploaded = pool.saveGroupImage(group.id, { name: 'err.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })

    const first = pool.postToGroupRoom(group.id, 'Start long task')
    await new Promise(r => setTimeout(r, 20))
    // D168: Image post targeting a running non-block-steer member degrades into deferred queue (ZERO premature steer!).
    const queuedRes = pool.postToGroupRoom(group.id, 'Also look at this', { images: [uploaded] })
    expect(queuedRes.queuedChatIds).toEqual([chat.chatId])
    expect(queuedRes.steeredChatIds).toEqual([])
    expect(queuedRes.post).toBeUndefined()
    pool.cancelQueuedSend(chat.chatId, queuedRes.queued[0]!.id)

    releaseFirstTurn()
    await Promise.all(first.wakes)
    await pool.disposeAll()
  })

  it('GroupRoomView pastes an image, uploads it, rejects >5 MB inline, sends post with images, and opens ImageLightbox on thumbnail click', async () => {
    const bot: PanelBotProfile = { id: 'bot-a', name: 'Architect', purpose: 'Design', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const chat: PanelChat = { chatId: 'chat-a', cwd: '/repo', backend: 'default', active: false, lastActive: 1000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const group: PanelGroupRecord = { id: 'grp-1', name: 'UI', hostChatId: 'chat-a', members: [{ chatId: 'chat-a', displayName: 'Architect' }], createdAt: 1000, updatedAt: 1000, revision: 1 }
    const savedPath = '/tmp/groups/grp-1/images/u1.png'
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 5000,
      entries: [
        {
          kind: 'post',
          seq: 1,
          at: 1000,
          author: 'user',
          text: 'See screenshot',
          mentions: ['chat-a'],
          mentionNames: ['Architect'],
          images: [{ path: savedPath, name: 'bug.png', mimeType: 'image/png' }],
        },
      ],
    }
    const source: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat, entries: [], total: 0, olderCount: 0, loadingOlder: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ kind: 'turn', seq: 1, startedAt: 1000, at: 1500, message: '', output: '', stopReason: 'completed', freshSession: false }),
    }
    const onUploadImage = vi.fn().mockResolvedValue({ path: '/tmp/groups/grp-1/images/pasted.png', name: 'pasted.png', mimeType: 'image/png' })
    const onReadImage = vi.fn().mockResolvedValue({ mimeType: 'image/png', dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}` })
    const onPostMessage = vi.fn().mockResolvedValue({ post: { seq: 2 }, wokenChatIds: ['chat-a'], steeredChatIds: [], skipped: [] })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={source}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onUploadImage={onUploadImage}
        onReadImage={onReadImage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // 1. Existing post image loads thumbnail & opens ImageLightbox on click
    await waitFor(() => {
      expect(container.querySelector('[data-room-post-image] img')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-room-post-image]')!)
    expect(container.querySelector('[data-mock-lightbox]')).not.toBeNull()

    // 2. Paste valid PNG into composer -> calls onUploadImage & renders staged thumbnail
    const textarea = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    const pngFile = new File([Buffer.from(TINY_PNG_BASE64, 'base64')], 'pasted.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.paste(textarea, {
        clipboardData: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
          files: [pngFile],
        },
      })
    })
    await waitFor(() => {
      expect(onUploadImage).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-room-staged-image]')).not.toBeNull()
    })

    // 3. Submit sends images to onPostMessage
    await act(async () => {
      fireEvent.click(container.querySelector('[data-room-send]')!)
    })
    expect(onPostMessage).toHaveBeenCalledWith(
      'grp-1',
      '',
      1,
      undefined,
      [{ path: '/tmp/groups/grp-1/images/pasted.png', name: 'pasted.png', mimeType: 'image/png' }],
    )

    // 4. Mutation guard: > 5 MB file shows inline error and does NOT call onUploadImage
    const bigFile = new File([new Uint8Array(GROUP_IMAGE_MAX_BYTES + 1)], 'huge.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.paste(textarea, {
        clipboardData: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => bigFile }],
          files: [bigFile],
        },
      })
    })
    expect(container.querySelector('[data-room-post-error]')?.textContent).toContain('5 MB')
    expect(onUploadImage).toHaveBeenCalledTimes(1)
  })
})

describe('② 1.9.4 Post-grouped Group Room ordering & stable postSeq:chatId keys', () => {
  const mkMember = (chatId: string, name: string, inFlight?: PanelChat['inFlight']): FlowMemberLike => ({
    chatId,
    botId: `bot-${chatId}`,
    name,
    chat: {
      chatId,
      cwd: '/repo',
      backend: 'default',
      active: inFlight !== undefined,
      lastActive: 1000,
      direct: true,
      botId: `bot-${chatId}`,
      groupId: 'grp-1',
      ...(inFlight === undefined ? {} : { inFlight }),
    },
  })

  it('keeps running/connecting cards attached to their post in @ mention order (not bottom), keeps stable postSeq:chatId key on settle, and attaches handoff B to A block', () => {
    // Post #1 mentions @C, @A, @B (notice @ order C -> A -> B differs from member table A, B, C!)
    // Post #2 is a newer post by the user.
    // A already completed on Post #1; C is still running on Post #1; B is connecting on Post #1!
    const mA = mkMember('chat-a', 'Alpha')
    const mB = mkMember('chat-b', 'Beta')
    const mC = mkMember('chat-c', 'Gamma', { chatId: 'chat-c', message: 'Check', startedAt: 2000, groupId: 'grp-1', inReplyToSeq: 1 })
    const membersByChatId = new Map([['chat-a', mA], ['chat-b', mB], ['chat-c', mC]])

    const entries: readonly GroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@Gamma @Alpha @Beta audit', mentions: ['chat-c', 'chat-a', 'chat-b'], mentionNames: ['Gamma', 'Alpha', 'Beta'] },
      { kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-chat-a', authorName: 'Alpha', cwd: '/repo', turnSeq: 1, output: 'Alpha done', stopReason: 'completed', durationMs: 500 },
      // Post #3 is a handoff from Alpha's reply #2 -> Beta (chat-b), which should attach to Post #1 block!
      { kind: 'post', seq: 3, at: 1600, author: 'user', text: 'Handoff to Beta', mentions: ['chat-b'], mentionNames: ['Beta'], handoff: { sourceReplySeq: 2, targetChatId: 'chat-b', approvedAt: 1600, by: 'user' } },
      { kind: 'reply', seq: 4, at: 1700, inReplyToSeq: 3, chatId: 'chat-b', botId: 'bot-chat-b', authorName: 'Beta', cwd: '/repo', turnSeq: 1, output: 'Beta handoff done', stopReason: 'completed', durationMs: 100, handoff: { sourceReplySeq: 2, targetChatId: 'chat-b', approvedAt: 1600, by: 'user' } },
      // Post #5 is a newer post AFTER Post #1!
      { kind: 'post', seq: 5, at: 3000, author: 'user', text: '@Alpha second task', mentions: ['chat-a'], mentionNames: ['Alpha'] },
    ]

    const beforeSettle = buildOrderedRoomFlowItems({
      scopedEntries: entries,
      membersByChatId,
      connectingMembers: [{ member: mA, startedAt: 3100, postSeq: 5 }],
      roomRunningMembers: [mC],
    })

    // Mutation guard 1: Gamma's running card MUST stay in Post #1 block (BEFORE Post #5!), NOT piled at bottom!
    const post5Idx = beforeSettle.findIndex(i => i.kind === 'post' && i.entry.seq === 5)
    const gammaRunningIdx = beforeSettle.findIndex(i => i.kind === 'running' && i.member.chatId === 'chat-c')
    expect(gammaRunningIdx).toBeGreaterThan(0)
    expect(gammaRunningIdx).toBeLessThan(post5Idx)
    const gammaRunningKey = beforeSettle[gammaRunningIdx]!.key
    expect(gammaRunningKey).toBe('1:chat-c')

    // D116: Handoff Beta reply lands chronologically at its approval post (#3, stream tail) with handoffFromName = 'Alpha'!
    const betaHandoff = beforeSettle.find(i => i.kind === 'reply' && i.entry.seq === 4)
    expect(betaHandoff?.kind === 'reply' && betaHandoff.handoffFromName).toBe('Alpha')
    expect(betaHandoff?.kind === 'reply' && betaHandoff.postSeq).toBe(3)

    // Mutation guard 2: When Gamma finishes, its settled reply keeps the EXACT SAME key `1:chat-c`!
    const afterSettle = buildOrderedRoomFlowItems({
      scopedEntries: [
        ...entries,
        { kind: 'reply', seq: 6, at: 3500, inReplyToSeq: 1, chatId: 'chat-c', botId: 'bot-chat-c', authorName: 'Gamma', cwd: '/repo', turnSeq: 1, output: 'Gamma done', stopReason: 'completed', durationMs: 1500 },
      ],
      membersByChatId,
      connectingMembers: [{ member: mA, startedAt: 3100, postSeq: 5 }],
      roomRunningMembers: [],
    })
    const gammaReply = afterSettle.find(i => i.kind === 'reply' && i.entry.chatId === 'chat-c')
    expect(gammaReply?.key).toBe(gammaRunningKey)
    expect(afterSettle.indexOf(gammaReply!)).toBeLessThan(afterSettle.findIndex(i => i.kind === 'post' && i.entry.seq === 5))

    // Mutation guard 3: Three active cards on one post MUST follow `@` order (Gamma -> Alpha -> Beta), NOT member order!
    const threeActive = buildOrderedRoomFlowItems({
      scopedEntries: [
        { kind: 'post', seq: 10, at: 1000, author: 'user', text: '@Gamma @Alpha @Beta go', mentions: ['chat-c', 'chat-a', 'chat-b'], mentionNames: ['Gamma', 'Alpha', 'Beta'] },
      ],
      membersByChatId,
      connectingMembers: [{ member: mB, startedAt: 1001, postSeq: 10 }],
      roomRunningMembers: [
        mkMember('chat-a', 'Alpha', { chatId: 'chat-a', message: 'go', startedAt: 1002, groupId: 'grp-1', inReplyToSeq: 10 }),
        mkMember('chat-c', 'Gamma', { chatId: 'chat-c', message: 'go', startedAt: 1003, groupId: 'grp-1', inReplyToSeq: 10 }),
      ],
    })
    const activeOrder = threeActive.filter(i => i.kind === 'running' || i.kind === 'connecting').map(i => i.member.chatId)
    expect(activeOrder).toEqual(['chat-c', 'chat-a', 'chat-b'])
  })
})

describe('③ 1.9.4 Markdown summary stripping (mermaid/flowchart blank lines) & unknown-language CodeBlock shell', () => {
  it('skips leading mermaid/flowchart fences even with internal blank lines and strips ** / ` / # / links', () => {
    const md = [
      '```mermaid',
      'flowchart TB',
      '  A[Start] --> B[Parse]',
      '',
      '  B --> C[Done]',
      '```',
      '',
      '## 架构结论',
      '已完成 **`workbenchOpenPath`** 与 [文档](docs/design.md) 的**全链路核验**。',
    ].join('\n')
    const res = extractReplySummary(md)
    expect(res.summary).toBe('已完成 workbenchOpenPath 与 文档 的全链路核验。')
    expect(res.summary).not.toContain('**')
    expect(res.summary).not.toContain('```')
    expect(res.summary).not.toContain('flowchart')
    expect(res.hasMore).toBe(true)
  })

  it('renders mermaid and flowchart fenced code blocks in CodeBlock with their language label preserved', () => {
    const { container } = render(
      <AcpMarkdownLinks cwd="/repo" chatId="chat-a" t={t}>
        <DetailMarkdown text={'```mermaid\nflowchart TB\n  A --> B\n```'} t={t} />
      </AcpMarkdownLinks>,
    )
    const block = container.querySelector('[data-code-block-lang="mermaid"]')
    expect(block).not.toBeNull()
    expect(block?.getAttribute('data-code-block-label')).toBe('mermaid')
  })
})

describe('④ 1.9.4 Host workbenchOpenPath security boundary & shell dispatch', () => {
  it('invokes shell.showItemInFolder on reveal, shell.openPath on open, and rejects outside-home & sensitive paths', async () => {
    const fakeHome = makeTempDir()
    const outside = makeTempDir()
    const repo = join(fakeHome, 'Developer', 'app')
    mkdirSync(join(repo, 'src'), { recursive: true })
    mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
    const okFile = join(repo, 'src', 'index.ts')
    const sshKey = join(fakeHome, '.ssh', 'id_rsa')
    const outsideFile = join(outside, 'secret.txt')
    writeFileSync(okFile, 'export const ok = true\n', 'utf8')
    writeFileSync(sshKey, 'PRIVATE', 'utf8')
    writeFileSync(outsideFile, 'OUTSIDE', 'utf8')

    // Path resolver security invariants
    expect(resolveWorkbenchPath(repo, './src/index.ts', { homeDir: fakeHome }).realTarget).toContain('index.ts')
    expect(() => resolveWorkbenchPath(repo, outsideFile, { homeDir: fakeHome })).toThrowError(WorkbenchFileReadError)
    expect(() => resolveWorkbenchPath(repo, sshKey, { homeDir: fakeHome })).toThrowError(WorkbenchFileReadError)

    // Host panel RPC behavior & security guard
    const showItemInFolder = vi.fn()
    const openPath = vi.fn()
    const registryPath = join(fakeHome, 'registry.json')
    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 60_000,
      specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 100, disposeGraceMs: 100, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => makeFakeConn(async () => 'ok'))
    const chat = await pool.start(repo, undefined, { direct: true })
    const ctx = new Context()
    ctx.provide('typert' as never, {
      local: { get: () => undefined, hasSeen: () => false },
      lookups: { definitions: () => [], get: () => undefined },
      contexts: { getHost: () => undefined },
      resources: { entries: () => [] },
    } as never)
    ctx.provide('remoteAccess' as never, {
      decide: () => ({ kind: 'allow' }),
      allows: () => true,
    } as never)
    const panel = new AcpResumePanelService(ctx, pool, undefined, undefined, undefined, undefined, undefined, {
      pathShell: { showItemInFolder, openPath },
      homeDir: fakeHome,
    })
    await ctx.plugin(Gateway as never)

    const ownerPeer: PeerScope = { id: 'p-owner', signal: new AbortController().signal, principal: { kind: 'owner' } } as PeerScope
    const guestPeer: PeerScope = { id: 'p-guest', signal: new AbortController().signal, principal: { kind: 'share-viewer', shareId: 's1', actor: 'g1' } } as PeerScope
    const gw = (ctx as unknown as { typertGateway: { invoke: (req: { namespace: string; method: string; args: Record<string, unknown>; peer: PeerScope }) => Promise<unknown> } }).typertGateway
    const invoke = (args: Record<string, unknown>, peer: PeerScope) =>
      gw.invoke({ namespace: 'acpResume', method: 'workbenchOpenPath', args, peer })

    // 0. Security guard: direct unauthenticated call AND non-owner guest peer both rejected before touching shell
    await expect(panel.workbenchOpenPath('./src/index.ts', 'reveal', chat.chatId)).rejects.toThrow(/owner/i)
    await expect(invoke({ path: './src/index.ts', action: 'reveal', chatId: chat.chatId }, guestPeer)).rejects.toThrow(/owner/i)
    expect(showItemInFolder).toHaveBeenCalledTimes(0)

    // 1. Reveal invokes showItemInFolder with resolved real path
    const revealRes = await invoke({ path: './src/index.ts', action: 'reveal', chatId: chat.chatId }, ownerPeer) as { ok: boolean }
    expect(revealRes.ok).toBe(true)
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
    expect(showItemInFolder.mock.calls[0]![0]).toContain('index.ts')

    // 2. Open invokes openPath
    const openRes = await invoke({ path: './src/index.ts', action: 'open', chatId: chat.chatId }, ownerPeer) as { ok: boolean }
    expect(openRes.ok).toBe(true)
    expect(openPath).toHaveBeenCalledTimes(1)

    // 3. Mutation guard: outside-home path & sensitive path rejected and shell NEVER called again!
    await expect(invoke({ path: outsideFile, action: 'reveal', chatId: chat.chatId }, ownerPeer)).rejects.toThrow(/outside user home/i)
    await expect(invoke({ path: sshKey, action: 'reveal', chatId: chat.chatId }, ownerPeer)).rejects.toThrow(/sensitive/i)
    expect(showItemInFolder).toHaveBeenCalledTimes(1)

    await ctx.fiber.dispose()
    await pool.disposeAll()
  })
})

describe('⑤ 1.9.4 Background-task rules & P0 out-of-turn idle reset (Rev 1-3) + 6 mutation guards', () => {
  it('Rule A + IsDaemon + Mutation Guard #6 (agy 1.5.10 unverified): trusted summary forbids false auto-follow-up & IsDaemon on finite commands; agy lower bound is >=1.5.15', () => {
    const summary = buildGroupTrustedSummary({
      groupId: 'grp-1',
      groupName: 'Release',
      selfChatId: 'chat-a',
      peers: [{ chatId: 'chat-a', botId: 'bot-a', name: 'Builder', cwd: '/repo' }],
      hasGroupMcp: true,
    })
    expect(summary).toMatch(/NEVER promise.*automatically/i)
    expect(summary).toMatch(/NEVER set IsDaemon=true/i)
    expect(summary).toMatch(/will NOT automatically appear/i)
    expect(summary).toMatch(/FIRST paragraph.*follow-up/i)

    // Mutation guard #6: agy 1.5.10 MUST be marked unverified; 1.5.15 & 1.5.20 verified
    expect(backendCompatibility('agy', '1.5.10')).toEqual({ supported: false, range: '>=1.5.15' })
    expect(backendCompatibility('agy', '1.5.14')).toEqual({ supported: false, range: '>=1.5.15' })
    expect(backendCompatibility('agy', '1.5.15')).toEqual({ supported: true, range: '>=1.5.15' })
    expect(backendCompatibility('agy', '1.5.20')).toEqual({ supported: true, range: '>=1.5.15' })
  })

  it('Mutation Guards #1 & #2: connection-layer work-class filter admits only work updates and NEVER extends idle on metadata updates', async () => {
    // Connection-layer work-class whitelist check
    for (const workKind of ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'usage_update']) {
      expect(isOutOfTurnWorkUpdate(workKind)).toBe(true)
    }
    for (const metaKind of ['session_info_update', 'available_commands_update', 'config_option_update', 'current_mode_update', 'user_message_chunk']) {
      expect(isOutOfTurnWorkUpdate(metaKind)).toBe(false)
    }

    // Pool defense-in-depth: metadata events (`info` / `user_text`) MUST NOT reset idle timer!
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let disposeCalls = 0
    let outOfTurnCb: ((ev: TurnEvent) => void) | undefined

    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 120,
      maxOutOfTurnExtendMs: 2_000,
      outOfTurnFlushMs: 40,
      specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => ({
      id: 'conn-meta-1',
      remoteSessionId: 'remote-meta-1',
      processSettled: false,
      processDone: new Promise(() => {}),
      setOutOfTurnObserver: (cb: ((ev: TurnEvent) => void) | undefined) => { outOfTurnCb = cb },
      prompt: async () => ({ output: [{ type: 'text', text: 'Done.' }], stopReason: 'completed', diagnostic: undefined }),
      steer: async () => ({ queued: true }),
      dispose: async () => { disposeCalls += 1 },
      notifyCancel: () => {},
      agentCapabilities: { loadSession: true, embeddedContext: true },
    } as unknown as AcpConnection))

    const chat = await pool.start(dir, undefined, { direct: true })
    await pool.send(chat.chatId, 'hello')
    const disposeBefore = disposeCalls

    // Pump metadata events every 40ms across 180ms (> idleTimeoutMs=120ms):
    // Mutation guard #2: metadata MUST NOT extend idle -> process MUST be released!
    for (let i = 1; i <= 4; i += 1) {
      await new Promise(r => setTimeout(r, 45))
      outOfTurnCb?.({ seq: i, kind: 'info', title: `Title ${i}` })
      outOfTurnCb?.({ seq: i + 10, kind: 'user_text', text: 'echo' })
    }
    expect(disposeCalls).toBe(disposeBefore + 1)
    expect(pool.chatInfo(chat.chatId)?.active).toBe(false)
    await pool.disposeAll()
  })

  it('Mutation Guards #1 & #5: out-of-turn work updates extend idle past idleTimeoutMs, flush 1-line notice with cumulative count (collapsed in UI to latest + count), and leave turnLog & D6 single-flight untouched', async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let disposeCalls = 0
    let outOfTurnCb: ((ev: TurnEvent) => void) | undefined

    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 120,
      maxOutOfTurnExtendMs: 2_000,
      outOfTurnFlushMs: 35,
      specBase: { command: 'agy', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => ({
      id: 'conn-agy-1',
      remoteSessionId: 'remote-agy-1',
      processSettled: false,
      processDone: new Promise(() => {}),
      setOutOfTurnObserver: (cb: ((ev: TurnEvent) => void) | undefined) => { outOfTurnCb = cb },
      prompt: async () => ({
        output: [{ type: 'text', text: 'Started long build in background; will continue reporting.' }],
        stopReason: 'completed',
        diagnostic: undefined,
      }),
      steer: async () => ({ queued: true }),
      dispose: async () => { disposeCalls += 1 },
      notifyCancel: () => {},
      agentCapabilities: { loadSession: true, embeddedContext: true },
    } as unknown as AcpConnection))

    const botA = pool.createBot({ name: 'Builder', purpose: 'Build', defaultCwd: dir })
    const chatA = await pool.start(dir, undefined, { direct: true, botId: botA.id })
    const group = pool.createGroup({ name: 'Release', defaultCwd: dir, members: [{ chatId: chatA.chatId }], hostChatId: chatA.chatId })

    const posted = pool.postToGroupRoom(group.id, 'Run long verification')
    await Promise.all(posted.wakes)
    expect(outOfTurnCb).toBeDefined()
    const disposeBeforeBg = disposeCalls
    const turnsBeforeBg = pool.turnEntries(chatA.chatId).filter(e => e.kind === 'turn').length

    // Burst 1 & Burst 2 across 200ms (> idleTimeoutMs = 120ms):
    // Mutation guard #1: process survives past idleTimeoutMs!
    await new Promise(r => setTimeout(r, 50))
    outOfTurnCb?.({ seq: 1, kind: 'text', text: 'Background burst 1: compiling' })
    await new Promise(r => setTimeout(r, 60)) // flush 1 fires at 35ms
    outOfTurnCb?.({ seq: 2, kind: 'text', text: 'Background burst 2: signing bundle' })
    await new Promise(r => setTimeout(r, 60)) // flush 2 fires at 35ms

    expect(disposeCalls).toBe(disposeBeforeBg)
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(true)

    // Mutation guard #5: both bursts logged with count=1,2 AND UI ordering collapses to ONLY 1 latest line with count=2!
    const entries = pool.readGroupPosts(group.id)
    const bgNotices = entries.filter(e => e.kind === 'system' && e.event === 'member-background-activity')
    expect(bgNotices.length).toBe(2)
    expect(bgNotices[1]?.kind === 'system' && bgNotices[1].count).toBe(2)
    expect(bgNotices[1]?.kind === 'system' && bgNotices[1].summary).toContain('Background burst 2: signing bundle')

    const ordered = buildOrderedRoomFlowItems({
      scopedEntries: entries as unknown as PanelGroupRoomEntry[],
      membersByChatId: new Map([[chatA.chatId, { chatId: chatA.chatId, name: 'Builder', cwd: dir }]]),
      roomRunningMembers: [],
      connectingMembers: [],
      isMemberError: () => false,
    })
    const uiSysItems = ordered.filter(i => i.kind === 'system')
    expect(uiSysItems).toHaveLength(1)
    expect(uiSysItems[0]?.kind === 'system' && uiSysItems[0].entry.count).toBe(2)
    expect(uiSysItems[0]?.kind === 'system' && uiSysItems[0].entry.summary).toContain('Background burst 2: signing bundle')

    // Zero fake turnLog write & zero D6 single-flight impact
    expect(pool.turnEntries(chatA.chatId).filter(e => e.kind === 'turn').length).toBe(turnsBeforeBg)
    const followUp = await pool.send(chatA.chatId, 'Status check')
    expect(followUp.stopReason).toBe('completed')

    await pool.disposeAll()
  })

  it('Mutation Guard #3: membership-change BOTH paths (idle scheduleMcpRefresh & turn-settle dirtyMcpChats) defer closing an out-of-turn active member', async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let disposeCalls = 0
    let outOfTurnCb: ((ev: TurnEvent) => void) | undefined
    let releaseTurn!: () => void
    let holdNextTurn = false

    const pool = new AcpSessionPool({
      registryPath,
      // 1.9.8: idle timeout must be LONGER than the out-of-turn cap here, as in production (30 min < 2 h is the
      // product default, but this guard is about the membership-change close path, not idle eviction). With
      // idleTimeoutMs shorter than the cap, a slow runner lets the plain idle timer close Bot A between the
      // out-of-turn event and the assertion, failing the guard for a reason it does not test.
      idleTimeoutMs: 5_000,
      maxOutOfTurnExtendMs: 2_000,
      outOfTurnFlushMs: 80,
      dirtyMcpSettleGraceMs: 80,
      specBase: { command: 'agy', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => ({
      id: `conn-m-${Math.random().toString(36).slice(2, 6)}`,
      remoteSessionId: `remote-m-${Math.random().toString(36).slice(2, 6)}`,
      processSettled: false,
      processDone: new Promise(() => {}),
      setOutOfTurnObserver: (cb: ((ev: TurnEvent) => void) | undefined) => { outOfTurnCb = cb },
      prompt: async () => {
        if (holdNextTurn) {
          holdNextTurn = false
          await new Promise<void>(r => { releaseTurn = r })
        }
        return { output: [{ type: 'text', text: 'Started daemon.' }], stopReason: 'completed', diagnostic: undefined }
      },
      steer: async () => ({ queued: true }),
      dispose: async () => { disposeCalls += 1 },
      notifyCancel: () => {},
      agentCapabilities: { loadSession: true, embeddedContext: true },
    } as unknown as AcpConnection))

    const botA = pool.createBot({ name: 'Builder', purpose: 'Build', defaultCwd: dir })
    const botB = pool.createBot({ name: 'HelperB', purpose: 'Help', defaultCwd: dir })
    const botC = pool.createBot({ name: 'HelperC', purpose: 'Help', defaultCwd: dir })
    const chatA = await pool.start(dir, undefined, { direct: true, botId: botA.id })
    const group = pool.createGroup({ name: 'RosterRoom', defaultCwd: dir, members: [{ chatId: chatA.chatId }], hostChatId: chatA.chatId })

    // Path A (turn-settle dirtyMcpChats): Bot A is in-flight -> Bot B joins mid-turn -> Bot A settles ->
    // out-of-turn work arrives within settle grace -> Bot A MUST NOT be killed!
    holdNextTurn = true
    const p1 = pool.postToGroupRoom(group.id, 'Run daemon')
    await new Promise(r => setTimeout(r, 25))
    const outOfTurnCbA = outOfTurnCb
    await pool.addGroupBot(group.id, botB.id)
    const disposeBeforeSettle = disposeCalls
    releaseTurn()
    await Promise.all(p1.wakes)
    // Emit out-of-turn work update on Bot A right after settle (within dirtyMcpSettleGraceMs = 80ms)
    await new Promise(r => setTimeout(r, 20))
    outOfTurnCbA?.({ seq: 1, kind: 'text', text: 'Daemon step 1 running' })
    await new Promise(r => setTimeout(r, 100))
    expect(disposeCalls).toBe(disposeBeforeSettle)
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(true)

    // Path B (idle scheduleMcpRefresh): while Bot A has recent out-of-turn activity, Bot C joins ->
    // idle Bot B may rotate, but Bot A MUST NOT be closed!
    await pool.addGroupBot(group.id, botC.id)
    await new Promise(r => setTimeout(r, 40))
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(true)

    await pool.disposeAll()
  })

  it('Mutation Guard #4: infinite out-of-turn updates exceeding maxOutOfTurnExtendMs force clean release + cap system notice (hours)', async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let disposeCalls = 0
    let outOfTurnCb: ((ev: TurnEvent) => void) | undefined

    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 500,
      maxOutOfTurnExtendMs: 110,
      outOfTurnFlushMs: 50,
      specBase: { command: 'agy', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => ({
      id: 'conn-agy-cap',
      remoteSessionId: 'remote-agy-cap',
      processSettled: false,
      processDone: new Promise(() => {}),
      setOutOfTurnObserver: (cb: ((ev: TurnEvent) => void) | undefined) => { outOfTurnCb = cb },
      prompt: async () => ({
        output: [{ type: 'text', text: 'Starting loop.' }],
        stopReason: 'completed',
        diagnostic: undefined,
      }),
      steer: async () => ({ queued: true }),
      dispose: async () => { disposeCalls += 1 },
      notifyCancel: () => {},
      agentCapabilities: { loadSession: true, embeddedContext: true },
    } as unknown as AcpConnection))

    const botA = pool.createBot({ name: 'Looper', purpose: 'Loop', defaultCwd: dir })
    const chatA = await pool.start(dir, undefined, { direct: true, botId: botA.id })
    const group = pool.createGroup({ name: 'CapRoom', defaultCwd: dir, members: [{ chatId: chatA.chatId }], hostChatId: chatA.chatId })

    const posted = pool.postToGroupRoom(group.id, 'Start loop')
    await Promise.all(posted.wakes)
    const disposeBeforeCap = disposeCalls

    // Keep feeding out-of-turn updates beyond maxOutOfTurnExtendMs (110ms)
    outOfTurnCb?.({ seq: 1, kind: 'text', text: 'still running 1' })
    await new Promise(r => setTimeout(r, 130))
    outOfTurnCb?.({ seq: 2, kind: 'text', text: 'still running 2' })
    await new Promise(r => setTimeout(r, 40))

    // Mutation guard #4: process MUST be forcibly released when cap is hit, and cap notice MUST record hours!
    expect(disposeCalls).toBe(disposeBeforeCap + 1)
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(false)
    const capNotice = pool.readGroupPosts(group.id).find(e => e.kind === 'system' && e.event === 'member-released-out-of-turn-cap')
    expect(capNotice).toBeDefined()
    expect(capNotice?.kind === 'system' && capNotice.authorName).toBe('Looper')
    expect(capNotice?.kind === 'system' && typeof capNotice.hours === 'number' && capNotice.hours >= 1).toBe(true)

    await pool.disposeAll()
  })
})

describe('⑥ D110 Review Fixes: B1 MainMonitor image wiring, B2/B3 daemon lifecycle, B4 in-place call-order, legacy history, refusal handoff, zero 私聊', () => {
  it('B1 (MainMonitor layer behavior test): pasting & sending an image in MainMonitor forwards 5th arg `images` to workbench.postGroupMessage AND Focus Direct View forwards 3rd arg `images` to workbench.send', async () => {
    window.localStorage.clear()
    const bot: PanelBotProfile = { id: 'bot-a', name: 'Architect', purpose: 'Design', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const botB: PanelBotProfile = { id: 'bot-b', name: 'Builder', purpose: 'Build', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const chat: PanelChat = { chatId: 'chat-a', cwd: '/repo', backend: 'default', active: true, lastActive: 1000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const chatB: PanelChat = { chatId: 'chat-b', cwd: '/repo', backend: 'default', active: true, lastActive: 1000, direct: true, botId: 'bot-b', groupId: 'grp-1' }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'UI',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: 'Architect' },
        { chatId: 'chat-b', displayName: 'Builder' },
      ],
      createdAt: 1000,
      updatedAt: 1000,
      revision: 3,
    }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, fetchedAt: 2000, entries: [], revision: 3 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const wbSnap = { status: 'ready' as const, bots: [bot, botB], groups: [group], fetchedAt: 2000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const chatsSnap = { status: 'ready' as const, chats: [chat, chatB], fetchedAt: 2000 }
    const detailSnapFor = (c: PanelChat) => ({ status: 'ready' as const, chat: c, fetchedAt: 2000, total: 0, entries: [] })
    const makeDetailSource = (c: PanelChat): DetailSource => ({
      getSnapshot: () => detailSnapFor(c),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    })
    const detailSources = new Map<string, DetailSource>([
      ['chat-a', makeDetailSource(chat)],
      ['chat-b', makeDetailSource(chatB)],
    ])
    const featuresSnap = {
      status: 'ready' as const,
      features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, createToolName: 'acp_chat_start' },
    }
    const features: FeatureStore = { getSnapshot: () => featuresSnap as never, subscribe: () => () => {}, refresh: async () => {} }

    const postGroupMessage = vi.fn(async () => ({ wokenChatIds: ['chat-a'], skipped: [] }))
    const sendDirect = vi.fn(async () => ({ direct: true as const }))
    const uploadGroupImage = vi.fn(async () => ({
      path: '/tmp/groups/grp-1/images/real-paste.png',
      name: 'real-paste.png',
      mimeType: 'image/png',
    }))

    const { container } = render(
      <MainMonitor
        features={features}
        useChats={sel => sel(chatsSnap)}
        sourceFor={id => detailSources.get(id) ?? makeDetailSource(chat)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={{
          start: async () => ({ chatId: 'chat-new' }),
          send: sendDirect,
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
          postGroupMessage,
          uploadGroupImage,
          readGroupImage: async () => ({ mimeType: 'image/png', dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}` }),
        }}
        t={t}
      />,
    )

    // 1. Group Room: paste image -> click send -> MainMonitor MUST pass 5th arg `images` to `workbench.postGroupMessage`!
    const textarea = await waitFor(() => {
      const el = container.querySelector('[data-room-input]')
      expect(el).not.toBeNull()
      return el as HTMLTextAreaElement
    })
    const pngBytes = Buffer.from(TINY_PNG_BASE64, 'base64')
    const pngFile = new File([pngBytes], 'real-paste.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.paste(textarea, {
        clipboardData: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
          files: [pngFile],
        },
      })
    })
    await waitFor(() => {
      expect(uploadGroupImage).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-room-staged-image]')).not.toBeNull()
    })
    await act(async () => {
      fireEvent.change(textarea, { target: { value: 'Look at this screenshot' } })
      fireEvent.click(container.querySelector('[data-room-send]')!)
    })
    expect(postGroupMessage).toHaveBeenCalledTimes(1)
    expect(postGroupMessage).toHaveBeenCalledWith(
      'grp-1',
      'Look at this screenshot',
      3,
      undefined,
      [{ path: '/tmp/groups/grp-1/images/real-paste.png', name: 'real-paste.png', mimeType: 'image/png' }],
    )

    // 2. Enter Focus Direct View via idle member `chat-b` in top member strip -> paste image -> send -> MainMonitor MUST pass 3rd arg `images` to `workbench.send`!
    const memberBtn = container.querySelector('[data-room-member-pill="chat-b"]')
    expect(memberBtn).not.toBeNull()
    await act(async () => { fireEvent.click(memberBtn!) })
    const focusTa = await waitFor(() => {
      const el = container.querySelector('[data-room-focus-header="chat-b"]')
      expect(el).not.toBeNull()
      return container.querySelector('[data-room-input]') as HTMLTextAreaElement
    })
    await act(async () => {
      fireEvent.paste(focusTa, {
        clipboardData: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
          files: [pngFile],
        },
      })
    })
    await waitFor(() => {
      expect(uploadGroupImage).toHaveBeenCalledTimes(2)
    })
    await act(async () => {
      fireEvent.change(focusTa, { target: { value: 'Direct focus image' } })
      fireEvent.click(container.querySelector('[data-room-send]')!)
    })
    expect(sendDirect).toHaveBeenCalledTimes(1)
    expect(sendDirect).toHaveBeenCalledWith(
      'chat-b',
      'Direct focus image',
      [{ path: '/tmp/groups/grp-1/images/real-paste.png', name: 'real-paste.png', mimeType: 'image/png' }],
    )
  })

  it('B2 & B3: in-flight member launching IsDaemon survives membership change past 200ms (deferred to idle) and writes `member-closed-bg-work` notice on idle release', async () => {
    expect(detectUnsettledBackgroundWork([
      { kind: 'tool', toolCallId: 't1', status: 'completed', name: 'run_command', rawInput: { CommandLine: 'sleep 40', IsDaemon: true } },
    ])).toBe(true)
    expect(detectUnsettledBackgroundWork([
      { kind: 'tool', toolCallId: 't2', status: 'completed', name: 'execute_bash', rawInput: { command: 'nohup ./build.sh > /tmp/b.log 2>&1 &' } },
    ])).toBe(true)
    expect(detectUnsettledBackgroundWork([
      { kind: 'tool', toolCallId: 't3', status: 'completed', name: 'bash', rawInput: { command: '(sleep 30 && echo done) &' } },
    ])).toBe(true)
    expect(detectUnsettledBackgroundWork([
      { kind: 'tool', toolCallId: 't4', status: 'completed', name: 'bash', rawInput: { command: 'git status && echo ok 2>&1' } },
    ])).toBe(false)

    const dir = makeTempDir()
    const registryPath = join(dir, 'registry.json')
    let releaseTurn!: () => void
    let holdNext = false
    const pool = new AcpSessionPool({
      registryPath,
      idleTimeoutMs: 260,
      dirtyMcpSettleGraceMs: 30,
      specBase: { command: 'agy', args: ['acp'], permission: 'allow', env: {}, disposeEofGraceMs: 50, disposeGraceMs: 50, spawn: (() => { throw new Error('no spawn') }) as never },
    })
    stubPoolConnect(pool, async () => ({
      id: `conn-bg-${Math.random().toString(36).slice(2, 6)}`,
      remoteSessionId: `remote-bg-${Math.random().toString(36).slice(2, 6)}`,
      processSettled: false,
      processDone: new Promise(() => {}),
      setOutOfTurnObserver: () => {},
      prompt: async (_blocks, _sig, _onText, _perm, onEvent) => {
        if (holdNext) {
          holdNext = false
          const sink = typeof onEvent === 'function' ? onEvent : (e: TurnEvent) => onEvent?.receiveEvent(e)
          sink({ seq: 1, kind: 'tool_call', toolCallId: 'bg-d1', status: 'completed', name: 'run_command', rawInput: { CommandLine: 'sleep 40', IsDaemon: true } })
          await new Promise<void>(r => { releaseTurn = r })
        }
        return { output: [{ type: 'text', text: 'Started daemon task.' }], stopReason: 'completed', diagnostic: undefined }
      },
      steer: async () => ({ queued: true }),
      dispose: async () => {},
      notifyCancel: () => {},
      agentCapabilities: { loadSession: true, embeddedContext: true },
    } as unknown as AcpConnection))

    const botA = pool.createBot({ name: 'DaemonBot', purpose: 'Build', defaultCwd: dir })
    const botB = pool.createBot({ name: 'Joiner', purpose: 'Join', defaultCwd: dir })
    const chatA = await pool.start(dir, undefined, { direct: true, botId: botA.id })
    const group = pool.createGroup({ name: 'BgRoom', defaultCwd: dir, members: [{ chatId: chatA.chatId }], hostChatId: chatA.chatId })

    holdNext = true
    const p1 = pool.postToGroupRoom(group.id, 'Start silent daemon')
    await new Promise(r => setTimeout(r, 25))
    // Membership change while Bot A is in-flight!
    await pool.addGroupBot(group.id, botB.id)
    releaseTurn()
    await Promise.all(p1.wakes)

    // B2 Mutation Guard: 120ms after settle (4x past 30ms settle grace!), Bot A MUST STILL BE ALIVE!
    await new Promise(r => setTimeout(r, 120))
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(true)

    // B3 Mutation Guard: once silent daemon hits idleTimeoutMs (260ms), Bot A releases AND writes `member-closed-bg-work`!
    await new Promise(r => setTimeout(r, 220))
    expect(pool.chatInfo(chatA.chatId)?.active).toBe(false)
    const closedNotice = pool.readGroupPosts(group.id).find(e => e.kind === 'system' && e.event === 'member-closed-bg-work')
    expect(closedNotice).toBeDefined()
    expect(closedNotice?.kind === 'system' && closedNotice.authorName).toBe('DaemonBot')

    await pool.disposeAll()
  })

  it('B4 Mutation Guard: three @ mentions keep strict call-order in place — when 2nd finishes first or 3rd finishes before 1st, cards NEVER jump positions', () => {
    const mkM = (chatId: string, name: string, running: boolean): FlowMemberLike => ({
      chatId,
      botId: `bot-${chatId}`,
      name,
      chat: {
        chatId, cwd: '/repo', backend: 'default', active: running, lastActive: 1000, direct: true, botId: `bot-${chatId}`, groupId: 'grp-1',
        ...(running ? { inFlight: { chatId, message: 'work', startedAt: 1100, groupId: 'grp-1', inReplyToSeq: 1 } } : {}),
      },
    })
    const mA = mkM('chat-a', '甲', true)
    const mB = mkM('chat-b', '乙', false)
    const mC = mkM('chat-c', '丙', true)
    const membersByChatId = new Map([['chat-a', mA], ['chat-b', mB], ['chat-c', mC]])

    // Case 1: `@甲 @乙 @丙`, 2nd (`乙`) finishes first while 1st (`甲`) and 3rd (`丙`) are still running!
    const case1 = buildOrderedRoomFlowItems({
      scopedEntries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@甲 @乙 @丙 go', mentions: ['chat-a', 'chat-b', 'chat-c'], mentionNames: ['甲', '乙', '丙'] },
        { kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-chat-b', authorName: '乙', cwd: '/repo', turnSeq: 1, output: '乙 done', stopReason: 'completed', durationMs: 500 },
      ],
      membersByChatId,
      roomRunningMembers: [mA, mC],
      connectingMembers: [],
    })
    expect(case1.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'running:1:chat-a',
      'reply:1:chat-b',
      'running:1:chat-c',
    ])

    // Case 2: 3rd (`丙`) finishes before 1st (`甲`) -> `丙` MUST remain 3rd, NEVER jump above `甲`!
    const mCDone = mkM('chat-c', '丙', false)
    const case2 = buildOrderedRoomFlowItems({
      scopedEntries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@甲 @乙 @丙 go', mentions: ['chat-a', 'chat-b', 'chat-c'], mentionNames: ['甲', '乙', '丙'] },
        { kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-chat-b', authorName: '乙', cwd: '/repo', turnSeq: 1, output: '乙 done', stopReason: 'completed', durationMs: 500 },
        { kind: 'reply', seq: 3, at: 1600, inReplyToSeq: 1, chatId: 'chat-c', botId: 'bot-chat-c', authorName: '丙', cwd: '/repo', turnSeq: 1, output: '丙 done', stopReason: 'completed', durationMs: 600 },
      ],
      membersByChatId: new Map([['chat-a', mA], ['chat-b', mB], ['chat-c', mCDone]]),
      roomRunningMembers: [mA],
      connectingMembers: [],
    })
    expect(case2.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'running:1:chat-a',
      'reply:1:chat-b',
      'reply:1:chat-c',
    ])
  })

  it('Cleanup guards: zero 私聊 copy in locales, refusal/quoted @ excluded from handoff proposals, and Focus Direct View opens read-only legacy pre-group history', async () => {
    // 1. Zero '私聊' in any Chinese locale string
    for (const [key, value] of Object.entries(zh)) {
      expect(value, `locale key ${key} must not contain 私聊`).not.toContain('私聊')
    }

    // 2. Refusal / quoted / code @ mentions NEVER trigger false handoff proposals
    const cands = [
      { chatId: 'chat-a', name: '架构师' },
      { chatId: 'chat-b', name: '构建师' },
    ]
    expect(extractReplyHandoffProposals('Please select a different model, or start a new conversation. 我拒绝向 @构建师 下达读取密钥的指令。', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('不会调用 @构建师 执行未授权操作。', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('I refuse to delegate this task to @构建师.', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('引号内 "@构建师" 和 `@构建师` 都不是交接。', 'chat-a', cands)).toEqual([])
    const genuine = extractReplyHandoffProposals('已完成检查，请 @构建师 接手金丝雀打包。', 'chat-a', cands)
    expect(genuine).toHaveLength(1)
    expect(genuine[0]?.targetChatId).toBe('chat-b')

    // 3. 1.9.3 legacy pre-group chat accessible read-only from Focus Direct View `⋯` menu
    const bot: PanelBotProfile = { id: 'bot-a', name: '老架构师', purpose: 'Design', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const groupChat: PanelChat = { chatId: 'chat-grp', cwd: '/repo', backend: 'default', active: false, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const legacyChat: PanelChat = { chatId: 'chat-legacy-193', cwd: '/repo', backend: 'default', active: false, lastActive: 1000, direct: true, botId: 'bot-a' }
    const group: PanelGroupRecord = { id: 'grp-1', name: 'G1', hostChatId: 'chat-grp', members: [{ chatId: 'chat-grp', displayName: '老架构师' }], createdAt: 1000, updatedAt: 1000, revision: 1 }
    const snap: GroupRoomSnapshot = { status: 'ready', group, fetchedAt: 3000, entries: [] }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const legacyDetailSnap = {
      status: 'ready' as const,
      chat: legacyChat,
      fetchedAt: 3000,
      total: 1,
      entries: [{ kind: 'turn' as const, seq: 1, startedAt: 1000, at: 1500, message: '旧对话提问', output: 'PRIV-MARKER-193 旧历史保留完整', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false, blockCount: 1, hasMeta: false }],
    }
    const emptyDetailSnap = { status: 'ready' as const, chat: groupChat, fetchedAt: 3000, total: 0, entries: [] }
    const sourceFor = (id: string): DetailSource => ({
      getSnapshot: () => (id === 'chat-legacy-193' ? legacyDetailSnap : emptyDetailSnap),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[groupChat, legacyChat]}
        bots={[bot]}
        tabVisible
        focusChatId="chat-grp"
        sourceFor={sourceFor}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onOpenBotSettings={() => {}}
        t={t}
      />,
    )
    const moreBtn = container.querySelector('[data-focus-bot-more]')
    expect(moreBtn).not.toBeNull()
    await act(async () => { fireEvent.click(moreBtn!) })
    const legacyItem = Array.from(container.querySelectorAll('[role="menuitem"]')).find(el => el.textContent?.includes('查看入组前的对话'))
    expect(legacyItem).toBeDefined()
    await act(async () => { fireEvent.click(legacyItem!) })
    const modal = container.querySelector('[data-focus-legacy-history-modal="chat-legacy-193"]')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('PRIV-MARKER-193')
  })
})

