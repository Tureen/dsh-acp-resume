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
  const dir = makeTempDir('d173-pool-')
  const cwd = makeTempDir('d173-cwd-')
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


import { classifyQueuedBackups, resolvedQueueIdsFrom } from '../src/client/queued-draft-backup.ts'
import { foldSteerStates, GroupRoomSource } from '../src/client/workbench-source.ts'
import { isPostSteeredFor } from '../src/client/room-flow-order.ts'
import type { PanelGroupUserPost, PanelPostSteerStatus } from '../src/client/face.ts'

/**
 * D173 client side of "post first, then steer":
 * - the room source folds the per-target outcomes into posts it already holds (posts are never re-sent);
 * - the bubble shows not-delivered / queued / dispatched per target and drops the 插话 badge when nobody took it;
 * - layout treats a post as steered only for targets that took it;
 * - backups of copies settled on an existing post are matched by queue id;
 * - an unknown-capability send keeps its bubble (no flash) and the composer is free right away.
 */
describe('D173 · client: per-target steer outcomes', () => {
  const st = (postSeq: number, chatId: string, state: PanelPostSteerStatus['state'], extra: Partial<PanelPostSteerStatus> = {}): PanelPostSteerStatus => ({ postSeq, chatId, state, at: 1, ...extra })
  const post = (seq: number, extra: Partial<PanelGroupUserPost> = {}): PanelGroupUserPost => ({
    seq, kind: 'post', at: 1000 + seq, author: 'user', text: `@KiroBot 帖${seq}`, mentions: ['chat-kiro'], mentionNames: ['KiroBot'], ...extra,
  })

  it('folds outcomes into held posts, keeps identity when nothing changed, and strips cleared ones', () => {
    const entries = [post(1), post(2, { steered: true, steerTargets: ['chat-kiro'] })]
    expect(foldSteerStates(entries, [])).toBe(entries)
    const queued = foldSteerStates(entries, [st(2, 'chat-kiro', 'queued')])
    expect(queued[0]).toBe(entries[0])
    expect((queued[1] as PanelGroupUserPost).steerStates?.['chat-kiro']?.state).toBe('queued')
    expect(foldSteerStates(queued, [st(2, 'chat-kiro', 'queued')])).toBe(queued)
    const dispatched = foldSteerStates(queued, [st(2, 'chat-kiro', 'dispatched', { at: 2 })])
    expect((dispatched[1] as PanelGroupUserPost).steerStates?.['chat-kiro']?.state).toBe('dispatched')
    expect((foldSteerStates(dispatched, [])[1] as PanelGroupUserPost).steerStates).toBeUndefined()
  })

  it('the room source updates an already-fetched post when only its outcome changes', async () => {
    let call = 0
    const group = { id: 'g-fold', name: 'G', defaultCwd: '/tmp', hostChatId: 'chat-kiro', members: [{ chatId: 'chat-kiro', joinedAt: 1 }], createdAt: 1, updatedAt: 1, revision: 1 }
    const rpc = {
      call: vi.fn(async () => {
        call += 1
        if (call === 1) return { ok: true, value: { group, entries: [post(5, { steered: true, steerTargets: ['chat-kiro'] })], steerStates: [st(5, 'chat-kiro', 'pending')] } }
        return { ok: true, value: { group, entries: [], steerStates: [st(5, 'chat-kiro', 'queued', { at: 2 })] } }
      }),
    }
    const src = new GroupRoomSource(rpc as never, 'g-fold', 60_000)
    const unsub = src.subscribe(() => {})
    await waitFor(() => { expect(src.getSnapshot().entries).toHaveLength(1) })
    expect((src.getSnapshot().entries[0] as PanelGroupUserPost).steerStates?.['chat-kiro']?.state).toBe('pending')
    await src.refresh()
    expect((src.getSnapshot().entries[0] as PanelGroupUserPost).steerStates?.['chat-kiro']?.state).toBe('queued')
    expect(src.getSnapshot().steerStates?.map(s => s.state)).toEqual(['queued'])
    unsub()
    src.dispose()
  })

  it('layout: steered only for targets that took it', () => {
    const p = post(7, { steered: true, steerTargets: ['a', 'b'], mentions: ['a', 'b', 'c'], steerStates: { a: st(7, 'a', 'steered'), b: st(7, 'b', 'queued') } })
    expect(isPostSteeredFor(p, 'a')).toBe(true)
    expect(isPostSteeredFor(p, 'b')).toBe(false)
    expect(isPostSteeredFor(p, 'c')).toBe(false)
    expect(isPostSteeredFor(post(8, { steered: true }), 'chat-kiro')).toBe(true)
    expect(isPostSteeredFor(post(9, { steered: true, steerTargets: ['a'] }), 'a')).toBe(true)
  })

  it('backups of copies settled on an existing post are matched by queue id; a dropped copy is restored', () => {
    const base = { hostQueuedIds: new Set<string>(), hostDropChatIds: new Set<string>(), chatById: new Map([['chat-kiro', { chatId: 'chat-kiro' } as PanelChat]]) }
    const items = ['q-d', 'q-s', 'q-c', 'q-x'].map(id => ({ id, chatId: 'chat-kiro', groupId: 'grp-d169', text: '@KiroBot 同一帖', enqueuedAt: 5000 }))
    const states = [
      st(3, 'chat-kiro', 'dispatched', { queueId: 'q-d' }),
      st(4, 'chat-kiro', 'steered', { queueId: 'q-s' }),
      st(5, 'chat-kiro', 'cancelled', { queueId: 'q-c' }),
      st(6, 'chat-kiro', 'dropped', { queueId: 'q-x', reason: 'restart' }),
    ]
    const r = classifyQueuedBackups(items, { ...base, resolvedQueueIds: resolvedQueueIdsFrom(states) })
    expect(r.dispatchedIds).toEqual(['q-d', 'q-s', 'q-c'])
    expect(r.orphaned.map(o => o.id)).toEqual(['q-x'])
  })

  function renderRoom(h: ReturnType<typeof makeGroupRoomHarness>, overrides: Record<string, unknown> = {}) {
    return render(
      <GroupRoomView group={h.group} source={h.roomSource} chats={[h.kiroChat]} bots={h.bots} tabVisible sourceFor={() => h.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })} onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}} onOpenGroupSettings={() => {}} t={t} {...overrides} />,
    )
  }

  it('the bubble shows per-target outcomes and drops the 插话 badge when the target did not take it', async () => {
    const steeredPost = post(12, { steered: true, steerTargets: ['chat-kiro'] })
    const withState = (state: PanelPostSteerStatus['state'], extra: Partial<PanelPostSteerStatus> = {}) => ({ ...steeredPost, steerStates: { 'chat-kiro': st(12, 'chat-kiro', state, extra) } })
    const h = makeGroupRoomHarness({ kiroInFlight: { startedAt: 1000 }, entries: [withState('pending')] })
    const view = renderRoom(h)
    const note = () => view.container.querySelector('[data-post-steer-state="chat-kiro"]')
    await waitFor(() => { expect(note()?.textContent).toBe('正在插话给 KiroBot…') })
    expect(view.container.querySelector('[data-room-steer-badge]')).not.toBeNull()
    h.emit({ ...h.getSnap(), entries: [withState('queued', { reason: 'timeout' })] })
    await waitFor(() => { expect(note()?.textContent).toBe('未送达 KiroBot，已转待发') })
    expect(view.container.querySelector('[data-room-steer-badge]')).toBeNull()
    h.emit({ ...h.getSnap(), entries: [withState('dispatched')] })
    await waitFor(() => { expect(note()?.textContent).toBe('已在 KiroBot 本轮结束后发出') })
    h.emit({ ...h.getSnap(), entries: [withState('failed', { reason: 'error', error: 'session busy' })] })
    await waitFor(() => { expect(note()?.textContent).toBe('未送达 KiroBot：session busy') })
    h.emit({ ...h.getSnap(), entries: [withState('steered')] })
    await waitFor(() => { expect(note()).toBeNull() })
    expect(view.container.querySelector('[data-room-steer-badge]')).not.toBeNull()
  })

  it('restored attachments are cleared for the room that sent them even if the user switched rooms before it succeeded', async () => {
    const { readRestoredAttachments, rememberRestoredAttachments } = await import('../src/client/restored-attachments.ts')
    const { groupDraftKey } = await import('../src/client/draft-storage.ts')
    rememberRestoredAttachments(groupDraftKey('grp-d169'), { images: [], files: [sampleFileA] }, 'replace')
    const h = makeGroupRoomHarness({ queuedSends: [] })
    let finish!: (v: unknown) => void
    const onPostMessage = vi.fn(() => new Promise(r => { finish = r }))
    const view = renderRoom(h, { onPostMessage })
    await waitFor(() => { expect(view.container.querySelectorAll('[data-staged-file-chip]').length).toBe(1) })
    fireEvent.change(view.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!, { target: { value: '@KiroBot 带着退回的附件' } })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
    await waitFor(() => { expect(onPostMessage).toHaveBeenCalled() })
    const other = { ...h.group, id: 'grp-other', name: '别的组' }
    view.rerender(
      <GroupRoomView group={other} source={h.roomSource} chats={[h.kiroChat]} bots={h.bots} tabVisible sourceFor={() => h.detailSource}
        onPostMessage={onPostMessage} onCancelQueued={async () => ({ cancelled: true })} onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}} onOpenGroupSettings={() => {}} t={t} />,
    )
    finish({ wokenChatIds: [], steeredChatIds: [], skipped: [] })
    await waitFor(() => { expect(readRestoredAttachments(groupDraftKey('grp-d169'))).toBeUndefined() })
  })

  it('⑦ an unknown-capability send frees the composer at once and its bubble never flashes away', async () => {
    const h = makeGroupRoomHarness({ kiroInFlight: { startedAt: 1000 }, steer: 'unknown' })
    const written = post(20, { text: '@KiroBot 未知后端纯文字', steered: true, steerTargets: ['chat-kiro'] })
    const onPostMessage = vi.fn(async () => {
      h.emit({ ...h.getSnap(), entries: [{ ...written, steerStates: { 'chat-kiro': st(20, 'chat-kiro', 'pending') } }] })
      return { post: written, wokenChatIds: [], steeredChatIds: ['chat-kiro'], skipped: [] }
    })
    const view = renderRoom(h, { onPostMessage })
    const input = view.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '@KiroBot 未知后端纯文字' } })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
    const bubbleText = () => (view.container.textContent ?? '').includes('未知后端纯文字')
    expect(bubbleText()).toBe(true)
    await waitFor(() => { expect(onPostMessage).toHaveBeenCalled() })
    expect(bubbleText()).toBe(true)
    await waitFor(() => { expect(view.container.querySelector('[data-post-steer-state="chat-kiro"]')?.textContent).toBe('正在插话给 KiroBot…') })
    expect(bubbleText()).toBe(true)
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: '@KiroBot 下一条' } })
    expect(view.container.querySelector<HTMLButtonElement>('[data-room-send]')!.disabled).toBe(false)
  })
})
