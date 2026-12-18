// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'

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
  GroupHandoffError,
  GroupUserAskError,
  QUEUED_SEND_MAX_PER_CHAT,
  QueuedSendLimitError,
  type BackendSpec,
} from '../src/pool.ts'
import { AcpSteerUnsupportedError, type AcpConnection, type ContentBlock, type PromptOutcome, type SteerResult } from '../src/connection.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupPostImage,
  PanelGroupRecord,
  PanelQueuedDropNotice,
  PanelQueuedSend,
} from '../src/client/face.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import {
  QUEUED_BACKUP_STORAGE_KEY,
  QUEUED_MERGE_SEPARATOR,
  readQueuedBackups,
} from '../src/client/queued-draft-backup.ts'
import { zh } from '../src/client/locales.ts'

const t = (key: string, params?: Record<string, string | number>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  if (params === undefined) return raw
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`))
}

const tempDirs: string[] = []
const contexts: Context[] = []

function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

function makePanelService(pool: AcpSessionPool): AcpResumePanelService {
  const ctx = new Context()
  ;(ctx as unknown as { invocation: unknown }).invocation = { peer: { principal: { kind: 'owner' } } }
  contexts.push(ctx)
  return new AcpResumePanelService(ctx, pool)
}

afterEach(async () => {
  cleanup()
  localStorage.clear()
  contexts.length = 0
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

type TestStopReason = 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal'

interface ControlledPrompt {
  readonly backend: string
  readonly text: string
  readonly extraBlocks?: readonly Record<string, unknown>[]
  resolve: (outcome?: { readonly output: readonly { readonly type: 'text'; readonly text: string }[]; readonly stopReason: TestStopReason }) => void
  reject: (err: unknown) => void
}

function makeControlledPool(options?: {
  readonly failLoadOnCall?: (backend: string, loadCount: number) => Error | undefined
}) {
  const dir = makeTempDir('d171-pool-')
  const cwd = makeTempDir('d171-cwd-')
  const makeSpecBase = (command: string): BackendSpec['specBase'] => ({
    command,
    args: ['acp'],
    permission: 'reject',
    env: {},
    disposeEofGraceMs: 50,
    disposeGraceMs: 50,
    spawn: (() => { throw new Error('unexpected real spawn') }) as never,
  })
  const backends = new Map<string, BackendSpec>([
    ['kiro', { name: 'kiro', description: 'Kiro CLI', steerMode: () => 'ext', specBase: makeSpecBase('kiro-cli') }],
    ['lingee', { name: 'lingee', description: 'Lingee CLI', steerMode: () => 'ext', specBase: makeSpecBase('lingee-cli') }],
    ['agy', { name: 'agy', description: 'Antigravity', steerMode: () => 'prompt-handoff', specBase: makeSpecBase('agy') }],
    ['custom-unknown', { name: 'custom-unknown', description: 'Custom ACP', specBase: makeSpecBase('custom-acp') }],
    ['codex', { name: 'codex', description: 'Codex', steerMode: () => 'unsupported', specBase: makeSpecBase('codex') }],
  ])

  const prompts: ControlledPrompt[] = []
  const steerCalls: Array<{ readonly backend: string; readonly message: string }> = []
  let seqConn = 0
  let loadCount = 0

  const pool = new AcpSessionPool({
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    specBase: makeSpecBase('kiro-cli'),
    defaultBackend: 'kiro',
    backends,
  })

  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (backendArg: unknown, _cwd: unknown, openArg: unknown) => {
      const b = backendArg as BackendSpec
      const o = openArg as { mode: string; sessionId?: string }
      if (o.mode === 'load') {
        loadCount += 1
        const err = options?.failLoadOnCall?.(b.name, loadCount)
        if (err !== undefined) throw err
      }
      seqConn += 1
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `${b.name}-sess-${seqConn}`
      const mode = b.name === 'agy'
        ? 'prompt-handoff'
        : b.name === 'kiro' || b.name === 'lingee'
          ? 'ext'
          : b.name === 'codex'
            ? 'unsupported'
            : 'unknown'
      let settled = false
      const conn = {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        steerMode: mode,
        get processSettled() { return settled },
        processDone: new Promise(() => {}),
        capabilities: {
          promptCapabilities: { image: true, embeddedContext: true },
          loadSession: true,
          mcpCapabilities: { http: true },
        },
        prompt: (
          blocks: readonly Record<string, unknown>[],
        ) => new Promise((resolve, reject) => {
          const text = blocks
            .filter(blk => blk['type'] === 'text' && typeof blk['text'] === 'string')
            .map(blk => String(blk['text']))
            .join('\n')
          prompts.push({
            backend: b.name,
            text,
            extraBlocks: blocks,
            resolve: (out) => resolve(out ?? { output: [{ type: 'text', text: `reply:${b.name}:${prompts.length}` }], stopReason: 'completed' }),
            reject,
          })
        }),
        steer: async (message: string) => {
          steerCalls.push({ backend: b.name, message })
          if (b.name === 'custom-unknown' || b.name === 'codex') {
            throw new AcpSteerUnsupportedError()
          }
          return { queued: true, messageId: `st-${steerCalls.length}` } satisfies SteerResult
        },
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => { settled = true },
      }
      return conn as unknown as AcpConnection
    },
  )

  return { pool, dir, cwd, prompts, steerCalls }
}

const sampleFileA: PanelGroupPostFile = { path: 'files/spec-a.md', name: 'spec-a.md', size: 1024 }
const sampleFileB: PanelGroupPostFile = { path: 'files/spec-b.md', name: 'spec-b.md', size: 2048 }
const sampleImageA: PanelGroupPostImage = { path: 'images/img-a.png', name: 'img-a.png', mimeType: 'image/png' }
const sampleImageB: PanelGroupPostImage = { path: 'images/img-b.png', name: 'img-b.png', mimeType: 'image/png' }

function makeGroupRoomHarness(initial?: {
  readonly queuedSends?: readonly PanelQueuedSend[]
  readonly queuedDrops?: readonly PanelQueuedDropNotice[]
  readonly entries?: GroupRoomSnapshot['entries']
  readonly kiroInFlight?: PanelChat['inFlight']
  readonly steer?: PanelChat['steer']
}) {
  const kiroChat: PanelChat = {
    chatId: 'chat-kiro',
    remoteSessionId: 'r-kiro',
    cwd: '/tmp',
    backend: 'kiro',
    backendDisplay: 'Kiro CLI',
    backendCount: 1,
    active: true,
    lastActive: 2000,
    steer: initial?.steer ?? 'supported',
    steerWithAttachments: false,
    ...(initial?.kiroInFlight === undefined ? {} : { inFlight: initial.kiroInFlight }),
  }
  const bots: readonly PanelBotProfile[] = [
    { id: 'bot-kiro', name: 'KiroBot', backend: 'kiro', defaultCwd: '/tmp', purpose: '', createdAt: 1, updatedAt: 1, chatId: 'chat-kiro' },
  ]
  const group: PanelGroupRecord = {
    id: 'grp-d169',
    name: 'D169组',
    defaultCwd: '/tmp',
    hostChatId: 'chat-kiro',
    members: [{ botId: 'bot-kiro', chatId: 'chat-kiro', joinedAt: 1 }],
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
  }
  let currentSnap: GroupRoomSnapshot = {
    status: 'ready',
    group,
    entries: initial?.entries ?? [],
    hasMore: false,
    ...(initial?.queuedSends === undefined ? {} : { queuedSends: initial.queuedSends }),
    ...(initial?.queuedDrops === undefined ? {} : { queuedDrops: initial.queuedDrops }),
  }
  const listeners = new Set<() => void>()
  const emit = (next: GroupRoomSnapshot) => {
    currentSnap = next
    for (const fn of listeners) fn()
  }
  const roomSource: GroupRoomSourceFace = {
    getSnapshot: () => currentSnap,
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
    loadOlder: async () => {},
    loadEntry: async () => undefined,
  }
  const detailSource: DetailSource = {
    getSnapshot: () => ({ status: 'ready', entries: [], total: 0 }),
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ seq: 1, kind: 'event' }),
  }
  return { kiroChat, bots, group, roomSource, detailSource, emit, getSnap: () => currentSnap }
}


import {
  classifyQueuedBackups,
  mergeQueuedItemsToDraft,
  toQueuedBackupEntry,
  upsertQueuedBackups,
  type QueuedBackupEntry,
} from '../src/client/queued-draft-backup.ts'
import { readRestoredAttachments, RESTORED_ATTACHMENTS_STORAGE_KEY } from '../src/client/restored-attachments.ts'
import { chatDraftKey, groupDraftKey, writeComposerDraft } from '../src/client/draft-storage.ts'

/**
 * D171 client guards: the weakest D169 guards plus the two lows.
 * - pendingSync: a queued reply the room snapshot has not caught up with is never "recovered" into the composer;
 * - observed: an item seen in the host queue that vanishes mid-turn (cancelled elsewhere) loses its backup at once;
 * - the room queue bar follows the room snapshot alone once it is ready;
 * - recovery merges deduplicate attachments by path;
 * - a direct chat restart recovery never overwrites what the user is typing;
 * - dispatched posts match their backup by queue id: an earlier same-text post or a same-text twin never counts;
 * - attachments put back by recovery survive a page refresh until sent or removed.
 */
describe('D171 · client guards for queued sends', () => {
  const noop = async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })

  function renderRoom(h: ReturnType<typeof makeGroupRoomHarness>, overrides: Record<string, unknown> = {}, chats?: readonly PanelChat[]) {
    return render(
      <GroupRoomView
        group={h.group}
        source={h.roomSource}
        chats={chats ?? [h.kiroChat]}
        bots={h.bots}
        tabVisible
        sourceFor={() => h.detailSource}
        onPostMessage={noop}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
        {...overrides}
      />,
    )
  }

  it('unknown capability: plain text is offered as a steer (one probe), attachments still queue', async () => {
    const h = makeGroupRoomHarness({ kiroInFlight: { startedAt: 1000 }, steer: 'unknown' })
    const room = renderRoom(h)
    fireEvent.change(room.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!, { target: { value: '@KiroBot 纯文字' } })
    await waitFor(() => { expect(room.container.querySelector('[data-room-queue-hint]')?.textContent).toContain('尚未确认能否插话') })
    room.unmount()

    const running: PanelChat = { ...soloChat, steer: 'unknown', inFlight: { startedAt: 1000 } }
    const steerTurn = vi.fn(async () => ({ queued: true }))
    const direct = render(
      <ChatDetailBody chatId={running.chatId} source={makeDirectSource(running)} tabVisible allowStandaloneDirect titleOverride="Custom"
        sendMessage={async () => ({ direct: true })} steerTurn={steerTurn} onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}} t={t} />,
    )
    fireEvent.change(direct.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!, { target: { value: '纯文字插话' } })
    expect(direct.container.querySelector('[data-composer-submit]')?.getAttribute('aria-label')).toBe(t('composerSteer'))
  })

  it('pendingSync: a just-queued reply survives a stale snapshot without refilling the composer', async () => {
    const h = makeGroupRoomHarness({ queuedSends: [] })
    const qItem: PanelQueuedSend = { id: 'q-race-1', chatId: 'chat-kiro', groupId: 'grp-d169', targetName: 'KiroBot', text: '@KiroBot 竞态那一帧', queuedAt: Date.now(), reason: 'steer-unsupported' }
    const view = renderRoom(h, {
      onPostMessage: async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: ['chat-kiro'], queued: [qItem], skipped: [] }),
    })
    const input = view.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '@KiroBot 竞态那一帧' } })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
    await waitFor(() => { expect(readQueuedBackups().map(b => b.id)).toEqual(['q-race-1']) })
    // The next poll is stale: no queue yet and the chat is not shown as running.
    h.emit({ ...h.getSnap(), entries: [...h.getSnap().entries] })
    await new Promise(r => setTimeout(r, 250))
    expect(input.value).toBe('')
    expect(view.container.querySelector('[data-room-post-error]')).toBeNull()
    expect(readQueuedBackups().map(b => b.id)).toEqual(['q-race-1'])
  })

  it('observed: an item that vanished from the host queue mid-turn without a drop loses its backup and is never restored', async () => {
    // D173: 9 s between the turn start and the enqueue, clear of any old dispatch skew, so only the observed guard can save it.
    const q: PanelQueuedSend = { id: 'q-gone-1', chatId: 'chat-kiro', groupId: 'grp-d169', targetName: 'KiroBot', text: '@KiroBot 别处取消', queuedAt: 10_000, reason: 'steer-unsupported' }
    const h = makeGroupRoomHarness({ kiroInFlight: { startedAt: 1000 }, queuedSends: [q] })
    const view = renderRoom(h)
    await waitFor(() => { expect(readQueuedBackups().map(b => b.id)).toEqual(['q-gone-1']) })
    h.emit({ ...h.getSnap(), queuedSends: [] })
    await waitFor(() => { expect(readQueuedBackups()).toHaveLength(0) })
    // The turn then ends: nothing comes back.
    view.rerender(
      <GroupRoomView group={h.group} source={h.roomSource} chats={[{ ...h.kiroChat, inFlight: undefined }]} bots={h.bots} tabVisible
        sourceFor={() => h.detailSource} onPostMessage={noop} onCancelQueued={async () => ({ cancelled: true })} onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}} onOpenGroupSettings={() => {}} t={t} />,
    )
    h.emit({ ...h.getSnap() })
    await new Promise(r => setTimeout(r, 150))
    expect(view.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!.value).toBe('')
    expect(view.container.querySelector('[data-room-post-error]')).toBeNull()
  })

  it('the queue bar follows the ready room snapshot alone; a stale chats row cannot resurrect a dispatched item', async () => {
    const stale: PanelQueuedSend = { id: 'q-stale-1', chatId: 'chat-kiro', groupId: 'grp-d169', targetName: 'KiroBot', text: '@KiroBot 已发出', queuedAt: 2000, reason: 'steer-unsupported' }
    const live: PanelQueuedSend = { id: 'q-live-1', chatId: 'chat-kiro', groupId: 'grp-d169', targetName: 'KiroBot', text: '@KiroBot 仍在排队', queuedAt: 2500, reason: 'steer-unsupported' }
    const h = makeGroupRoomHarness({ kiroInFlight: { startedAt: 1000 }, queuedSends: [live] })
    const view = renderRoom(h, {}, [{ ...h.kiroChat, queuedSends: [stale, live] }])
    await waitFor(() => { expect(view.container.querySelectorAll('[data-queue-item]').length).toBe(1) })
    expect(view.container.querySelector('[data-queue-item="q-stale-1"]')).toBeNull()
    expect(view.container.querySelector('[data-queue-item="q-live-1"]')).not.toBeNull()
  })

  it('recovery merges keep every attachment once, deduplicated by path', () => {
    const merged = mergeQueuedItemsToDraft([
      { text: 'A', images: [sampleImageA], files: [sampleFileA] },
      { text: 'B', images: [sampleImageA, sampleImageB], files: [sampleFileA, sampleFileB] },
    ])
    expect(merged.text).toBe(`A${QUEUED_MERGE_SEPARATOR}B`)
    expect(merged.images.map(i => i.path)).toEqual([sampleImageA.path, sampleImageB.path])
    expect(merged.files.map(f => f.path)).toEqual([sampleFileA.path, sampleFileB.path])
  })

  it('dispatch matching (low ②): queue id decides; an earlier same-text post and a same-text twin are not dispatches', () => {
    const now = 100_000
    const chat = { chatId: 'chat-kiro' } as PanelChat
    const base = { hostQueuedIds: new Set<string>(), hostDropChatIds: new Set<string>(), chatById: new Map([['chat-kiro', chat]]) }
    const item = (id: string, text: string, at = now): QueuedBackupEntry => ({ id, chatId: 'chat-kiro', groupId: 'grp-d169', text, enqueuedAt: at })
    const post = (seq: number, at: number, text: string, queueId?: string) => ({
      seq, kind: 'post' as const, at, author: 'user' as const, text, mentions: ['chat-kiro'], ...(queueId === undefined ? {} : { dispatchedFromQueueId: queueId }),
    })
    // Posted 1 s before the enqueue (the post that started the turn): not this item.
    expect(classifyQueuedBackups([item('q-a', '@KiroBot 继续')], { ...base, roomEntries: [post(1, now - 1000, '@KiroBot 继续')] }).orphaned.map(o => o.id)).toEqual(['q-a'])
    // Even a same-text post after the enqueue is not a dispatch without the queue id.
    expect(classifyQueuedBackups([item('q-a', '@KiroBot 继续')], { ...base, roomEntries: [post(1, now + 10, '@KiroBot 继续')] }).orphaned.map(o => o.id)).toEqual(['q-a'])
    // Twins: only the dispatched one is cleaned, the other is restored.
    const twins = classifyQueuedBackups([item('q-1', '@KiroBot 继续', now), item('q-2', '@KiroBot 继续', now + 5)], {
      ...base,
      roomEntries: [post(1, now + 50, '@KiroBot 继续', 'q-1')],
    })
    expect(twins.dispatchedIds).toEqual(['q-1'])
    expect(twins.orphaned.map(o => o.id)).toEqual(['q-2'])
    // Direct chat: a paired turn defers to its user-post id; an unpaired turn still matches by text after enqueue.
    const direct = classifyQueuedBackups([item('q-d1', '直聊继续', now), item('q-d2', '直聊继续', now + 5)], {
      ...base,
      chatEntries: [
        { seq: 3, kind: 'user-post', at: now + 50, message: '直聊继续', messageMore: false, dispatchedFromQueueId: 'q-d1' },
        { seq: 4, kind: 'turn', at: now + 900, startedAt: now + 60, message: '直聊继续', stopReason: 'completed', userPostSeq: 3 } as unknown as NonNullable<DetailSnapshot['entries']>[number],
      ],
    })
    expect(direct.dispatchedIds).toEqual(['q-d1'])
    expect(direct.orphaned.map(o => o.id)).toEqual(['q-d2'])
    const unpaired = classifyQueuedBackups([item('q-u', '直聊继续', now)], {
      ...base,
      chatEntries: [
        { seq: 5, kind: 'turn', at: now - 100, startedAt: now - 1500, message: '直聊继续', stopReason: 'completed' } as unknown as NonNullable<DetailSnapshot['entries']>[number],
      ],
    })
    expect(unpaired.orphaned.map(o => o.id)).toEqual(['q-u'])
  })

  function makeDirectSource(chat: PanelChat) {
    const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0 }
    const source: DetailSource = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'event' }),
    }
    return source
  }
  const soloChat: PanelChat = {
    chatId: 'chat-solo-171', remoteSessionId: 'r-solo', cwd: '/tmp', backend: 'codex', backendDisplay: 'Codex', backendCount: 1,
    active: true, lastActive: 2000, steer: 'unsupported', direct: true,
  }
  function renderDirect() {
    return render(
      <ChatDetailBody
        chatId={soloChat.chatId}
        source={makeDirectSource(soloChat)}
        tabVisible
        allowStandaloneDirect
        titleOverride="Codex"
        sendMessage={async () => ({ direct: true })}
        steerTurn={async () => ({ queued: true })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}}
        t={t}
      />,
    )
  }

  it('direct chat restart recovery never overwrites typed text: it waits in the recovery bar', async () => {
    writeComposerDraft(chatDraftKey(soloChat.chatId), '我正在写的内容')
    upsertQueuedBackups([{ id: 'q-solo-1', chatId: soloChat.chatId, text: '重启前排队', files: [sampleFileA], enqueuedAt: 1500 }])
    const view = renderDirect()
    await waitFor(() => { expect(view.container.querySelector('[data-queued-recovery-bar]')).not.toBeNull() })
    expect(view.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!.value).toBe('我正在写的内容')
    expect(view.container.querySelectorAll('[data-staged-file-chip]').length).toBe(0)
    expect(readQueuedBackups().map(b => b.id)).toEqual(['q-solo-1'])
  })

  it('low ①: attachments restored after a restart survive a refresh, follow removals, and clear on send (room and direct)', async () => {
    // Room: two orphaned items with files come back into an empty composer.
    upsertQueuedBackups([
      { id: 'q-r1', chatId: 'chat-kiro', groupId: 'grp-d169', text: '@KiroBot 一', files: [sampleFileA], enqueuedAt: 1500 },
      { id: 'q-r2', chatId: 'chat-kiro', groupId: 'grp-d169', text: '@KiroBot 二', files: [sampleFileB], enqueuedAt: 1600 },
    ])
    const h = makeGroupRoomHarness({ queuedSends: [] })
    const first = renderRoom(h)
    await waitFor(() => { expect(first.container.querySelectorAll('[data-staged-file-chip]').length).toBe(2) })
    expect(readQueuedBackups()).toHaveLength(0)
    expect(readRestoredAttachments(groupDraftKey('grp-d169'))?.files.map(f => f.path)).toEqual([sampleFileA.path, sampleFileB.path])
    first.unmount()

    // Refresh: text from the draft store, both files from the restored-attachment record.
    const second = renderRoom(h)
    await waitFor(() => { expect(second.container.querySelectorAll('[data-staged-file-chip]').length).toBe(2) })
    expect(second.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!.value).toBe(`@KiroBot 一${QUEUED_MERGE_SEPARATOR}@KiroBot 二`)
    // Removing one chip forgets it.
    const removeA = [...second.container.querySelectorAll<HTMLButtonElement>('[data-room-remove-staged-file]')]
      .find(b => b.closest('[data-staged-file-chip]')?.textContent?.includes(sampleFileA.name))!
    fireEvent.click(removeA)
    await waitFor(() => { expect(readRestoredAttachments(groupDraftKey('grp-d169'))?.files.map(f => f.path)).toEqual([sampleFileB.path]) })
    second.unmount()
    // D173: a failed send must keep the record (the optimistic clear is not a removal), so a refresh still has the file.
    const failing = renderRoom(h, {
      onPostMessage: async () => { throw Object.assign(new Error('host unavailable'), { code: 'acp-resume/host-unavailable', details: { reason: 'busy' } }) },
    })
    await waitFor(() => { expect(failing.container.querySelectorAll('[data-staged-file-chip]').length).toBe(1) })
    fireEvent.click(failing.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
    await waitFor(() => { expect(failing.container.querySelector('[data-room-post-error]')).not.toBeNull() })
    expect(readRestoredAttachments(groupDraftKey('grp-d169'))?.files.map(f => f.path)).toEqual([sampleFileB.path])
    failing.unmount()
    const third = renderRoom(h)
    await waitFor(() => { expect(third.container.querySelectorAll('[data-staged-file-chip]').length).toBe(1) })
    // A successful send clears the record.
    fireEvent.click(third.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
    await waitFor(() => { expect(localStorage.getItem(RESTORED_ATTACHMENTS_STORAGE_KEY)).toBeNull() })
    third.unmount()

    // Direct chat: same contract through ChatDetailBody.
    upsertQueuedBackups([toQueuedBackupEntry({ id: 'q-d1', chatId: soloChat.chatId, targetName: 'Codex', text: '直聊附件', files: [sampleFileA], queuedAt: 1500, reason: 'attachment-steer-unsupported' })])
    const d1 = renderDirect()
    await waitFor(() => { expect(d1.container.querySelectorAll('[data-staged-file-chip]').length).toBe(1) })
    d1.unmount()
    const d2 = renderDirect()
    await waitFor(() => { expect(d2.container.querySelectorAll('[data-staged-file-chip]').length).toBe(1) })
    expect(d2.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!.value).toBe('直聊附件')
  })
})
