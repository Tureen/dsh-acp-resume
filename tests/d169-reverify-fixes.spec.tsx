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
  const dir = makeTempDir('d169-pool-')
  const cwd = makeTempDir('d169-cwd-')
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

describe('D169 · 2.1.12 Reverify Fixes (High / Medium / Low + Weak-Test Guards)', () => {
  // ---------------------------------------------------------------------------
  // HIGH ①: 2 queued + stop -> BOTH items & attachments restored into draft
  // ---------------------------------------------------------------------------
  it('High ① (GroupRoomView & ChatDetailBody): 2 queued items + circuit-break merges BOTH texts and preserves ALL attachments', async () => {
    const h = makeGroupRoomHarness({
      kiroInFlight: { startedAt: 1000 },
    })
    const ackQueuedDrop = vi.fn(async () => {})
    const { container, unmount } = render(
      <GroupRoomView
        group={h.group}
        source={h.roomSource}
        chats={[h.kiroChat]}
        bots={h.bots}
        tabVisible
        sourceFor={() => h.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={ackQueuedDrop}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const dropNotice: PanelQueuedDropNotice = {
      id: 'drop-two',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      reason: 'turn-aborted',
      at: 5000,
      items: [
        {
          id: 'q-1',
          chatId: 'chat-kiro',
          targetName: 'KiroBot',
          groupId: 'grp-d169',
          text: '@KiroBot 第一条排队消息',
          files: [sampleFileA],
          queuedAt: 2000,
          reason: 'attachment-steer-unsupported',
        },
        {
          id: 'q-2',
          chatId: 'chat-kiro',
          targetName: 'KiroBot',
          groupId: 'grp-d169',
          text: '@KiroBot 第二条排队消息',
          files: [sampleFileB],
          images: [sampleImageA],
          queuedAt: 3000,
          reason: 'attachment-steer-unsupported',
        },
      ],
    }
    h.emit({ ...h.getSnap(), queuedDrops: [dropNotice] })

    await waitFor(() => {
      const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      expect(input.value).toBe(`@KiroBot 第一条排队消息${QUEUED_MERGE_SEPARATOR}@KiroBot 第二条排队消息`)
      expect(container.querySelectorAll('[data-staged-file-chip]').length).toBe(2)
      expect(container.querySelectorAll('[data-room-staged-image]').length).toBe(1)
      expect(ackQueuedDrop).toHaveBeenCalledWith('chat-kiro', 'drop-two')
    })
    unmount()

    // Also verify ChatDetailBody (Standalone Direct) merges BOTH items + attachments
    let chatState: PanelChat = {
      chatId: 'chat-solo-1',
      remoteSessionId: 'r-solo',
      cwd: '/tmp',
      backend: 'codex',
      backendDisplay: 'Codex',
      backendCount: 1,
      active: true,
      lastActive: 2000,
      steer: 'unsupported',
      direct: true,
      inFlight: { startedAt: 1000 },
    }
    let detailSnap: DetailSnapshot = { status: 'ready', chat: chatState, entries: [], total: 0 }
    const listeners = new Set<() => void>()
    const emitDetail = (next: PanelChat) => {
      chatState = next
      detailSnap = { status: 'ready', chat: chatState, entries: [], total: 0 }
      for (const fn of listeners) fn()
    }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'event' }),
    }
    const ackDirect = vi.fn(async () => {})
    const res2 = render(
      <ChatDetailBody
        chatId="chat-solo-1"
        source={detailSource}
        tabVisible
        allowStandaloneDirect
        titleOverride="Codex"
        sendMessage={async () => ({ direct: true })}
        steerTurn={async () => ({ queued: true })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={ackDirect}
        t={t}
      />,
    )
    emitDetail({
      ...chatState,
      inFlight: undefined,
      queuedDrop: {
        id: 'ddrop-two',
        chatId: 'chat-solo-1',
        targetName: 'Codex',
        reason: 'turn-aborted',
        at: 6000,
        items: [
          { id: 'dq-1', chatId: 'chat-solo-1', targetName: 'Codex', text: '直聊第一条', files: [sampleFileA], queuedAt: 2000, reason: 'steer-unsupported' },
          { id: 'dq-2', chatId: 'chat-solo-1', targetName: 'Codex', text: '直聊第二条', files: [sampleFileB], queuedAt: 3000, reason: 'steer-unsupported' },
        ],
      },
    })
    await waitFor(() => {
      const input = res2.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
      expect(input.value).toBe(`直聊第一条${QUEUED_MERGE_SEPARATOR}直聊第二条`)
      expect(res2.container.querySelectorAll('[data-staged-file-chip]').length).toBe(2)
      expect(ackDirect).toHaveBeenCalledWith('chat-solo-1', 'ddrop-two')
    })
  })

  // ---------------------------------------------------------------------------
  // HIGH ②: Non-empty composer + circuit-break -> zero overwrite, zero attachment mixing, Staged Recovery Bar
  // ---------------------------------------------------------------------------
  it('High ②: non-empty composer on circuit-break NEVER overwrites draft, NEVER mixes attachments, holds drop in recovery bar until Merge/Replace/Dismiss', async () => {
    const h = makeGroupRoomHarness({
      kiroInFlight: { startedAt: 1000 },
    })
    const ackQueuedDrop = vi.fn(async () => {})
    const { container } = render(
      <GroupRoomView
        group={h.group}
        source={h.roomSource}
        chats={[h.kiroChat]}
        bots={h.bots}
        tabVisible
        sourceFor={() => h.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={ackQueuedDrop}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // User already typed an unrelated message in composer
    const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '我正在写给别人的新消息' } })

    const dropNotice: PanelQueuedDropNotice = {
      id: 'drop-occ',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      reason: 'turn-error',
      at: 5000,
      items: [
        {
          id: 'q-occ-1',
          chatId: 'chat-kiro',
          targetName: 'KiroBot',
          groupId: 'grp-d169',
          text: '@KiroBot 被退回的旧消息',
          files: [sampleFileA],
          images: [sampleImageB],
          queuedAt: 2000,
          reason: 'attachment-steer-unsupported',
        },
      ],
    }
    h.emit({ ...h.getSnap(), queuedDrops: [dropNotice] })

    await waitFor(() => {
      // Recovery bar MUST appear
      const recBar = container.querySelector('[data-queued-recovery-bar]')
      expect(recBar).not.toBeNull()
      expect(recBar!.textContent).toContain('被退回的旧消息')
      expect(recBar!.textContent).toContain('输入框有未发内容')
    })

    // Strict assertions: composer text UNTOUCHED, ZERO attachments mixed in, drop NOT prematurely acked!
    expect(input.value).toBe('我正在写给别人的新消息')
    expect(container.querySelectorAll('[data-staged-file-chip]').length).toBe(0)
    expect(container.querySelectorAll('[data-room-staged-image]').length).toBe(0)
    expect(ackQueuedDrop).not.toHaveBeenCalled()

    // Click `[合并到输入框]` -> appends text cleanly, attaches files/images, closes bar, and acks drop!
    const mergeBtn = container.querySelector<HTMLButtonElement>('[data-queued-recovery-merge]')!
    fireEvent.click(mergeBtn)
    await waitFor(() => {
      expect(input.value).toBe(`我正在写给别人的新消息${QUEUED_MERGE_SEPARATOR}@KiroBot 被退回的旧消息`)
      expect(container.querySelectorAll('[data-staged-file-chip]').length).toBe(1)
      expect(container.querySelectorAll('[data-room-staged-image]').length).toBe(1)
      expect(container.querySelector('[data-queued-recovery-bar]')).toBeNull()
      expect(ackQueuedDrop).toHaveBeenCalledWith('chat-kiro', 'drop-occ')
    })
  })

  // ---------------------------------------------------------------------------
  // HIGH ③ ④ ⑤: localStorage backup across restart, dispatch cleanup, cancel cleanup
  // ---------------------------------------------------------------------------
  it('High ③ ④ ⑤: localStorage backup survives restart with notice, deletes cleanly on dispatch, and deletes cleanly on cancel', async () => {
    // 1. Enqueue 2 items while running -> localStorage persists BOTH backups
    const q1: PanelQueuedSend = {
      id: 'q-restart-1',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      text: '@KiroBot 重启恢复测试一',
      files: [sampleFileA],
      queuedAt: 2000,
      reason: 'attachment-steer-unsupported',
    }
    const q2: PanelQueuedSend = {
      id: 'q-restart-2',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      text: '@KiroBot 重启恢复测试二',
      files: [sampleFileB],
      queuedAt: 2500,
      reason: 'attachment-steer-unsupported',
    }
    const h1 = makeGroupRoomHarness({
      kiroInFlight: { startedAt: 1000 },
      queuedSends: [q1, q2],
    })
    const view1 = render(
      <GroupRoomView
        group={h1.group}
        source={h1.roomSource}
        chats={[h1.kiroChat]}
        bots={h1.bots}
        tabVisible
        sourceFor={() => h1.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(readQueuedBackups().map(b => b.id)).toEqual(['q-restart-1', 'q-restart-2'])
    })
    // Simulate DSH restart: unmount old client, boot fresh host with empty queue & no inFlight, same localStorage!
    view1.unmount()

    const hRestart = makeGroupRoomHarness({
      kiroInFlight: undefined,
      queuedSends: [],
      entries: [],
    })
    const viewRestart = render(
      <GroupRoomView
        group={hRestart.group}
        source={hRestart.roomSource}
        chats={[hRestart.kiroChat]}
        bots={hRestart.bots}
        tabVisible
        sourceFor={() => hRestart.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      const input = viewRestart.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      expect(input.value).toBe(`@KiroBot 重启恢复测试一${QUEUED_MERGE_SEPARATOR}@KiroBot 重启恢复测试二`)
      expect(viewRestart.container.querySelectorAll('[data-staged-file-chip]').length).toBe(2)
      const errBanner = viewRestart.container.querySelector('[data-room-post-error]')
      expect(errBanner?.textContent).toContain('上次有 2 条待发未送出，已退回草稿')
      // Backup deleted after recovery so a second refresh does not duplicate
      expect(readQueuedBackups()).toHaveLength(0)
    })
    viewRestart.unmount()
    localStorage.clear()

    // ④ Mutation: Dispatched -> backup deleted from localStorage (zero false recovery on subsequent remount)
    const qDispatched: PanelQueuedSend = {
      id: 'q-disp-1',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      text: '@KiroBot 已自动发出消息',
      files: [sampleFileA],
      queuedAt: 3000,
      reason: 'attachment-steer-unsupported',
    }
    const hDisp = makeGroupRoomHarness({
      kiroInFlight: { startedAt: 1000 },
      queuedSends: [qDispatched],
    })
    const viewDisp = render(
      <GroupRoomView
        group={hDisp.group}
        source={hDisp.roomSource}
        chats={[hDisp.kiroChat]}
        bots={hDisp.bots}
        tabVisible
        sourceFor={() => hDisp.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={async () => ({ cancelled: true })}
        onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(readQueuedBackups().map(b => b.id)).toEqual(['q-disp-1'])
    })
    // Host dispatches q-disp-1 into room log & clears queuedSends
    hDisp.emit({
      ...hDisp.getSnap(),
      queuedSends: [],
      entries: [{
        seq: 11,
        kind: 'post',
        at: 3500,
        author: 'user',
        text: '@KiroBot 已自动发出消息',
        mentions: ['chat-kiro'],
        files: [sampleFileA],
        // D171: the host stamps the queue item id on the post it dispatches.
        dispatchedFromQueueId: 'q-disp-1',
      }],
    })
    await waitFor(() => {
      expect(readQueuedBackups()).toHaveLength(0)
      expect(localStorage.getItem(QUEUED_BACKUP_STORAGE_KEY)).toBeNull()
    })
    // Composer stays clean (no false restart recovery)
    expect(viewDisp.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!.value).toBe('')
    viewDisp.unmount()

    // ⑤ Mutation: Cancelled -> backup deleted from localStorage
    const qCancel: PanelQueuedSend = {
      id: 'q-cancel-1',
      chatId: 'chat-kiro',
      groupId: 'grp-d169',
      targetName: 'KiroBot',
      text: '@KiroBot 取消后不应恢复',
      queuedAt: 4000,
      reason: 'steer-unsupported',
    }
    const hCancel = makeGroupRoomHarness({
      kiroInFlight: { startedAt: 1000 },
      queuedSends: [qCancel],
    })
    const cancelQueued = vi.fn(async (_chatId: string, queueId: string) => {
      hCancel.emit({ ...hCancel.getSnap(), queuedSends: (hCancel.getSnap().queuedSends ?? []).filter(q => q.id !== queueId) })
      return { cancelled: true, item: qCancel }
    })
    const viewCancel = render(
      <GroupRoomView
        group={hCancel.group}
        source={hCancel.roomSource}
        chats={[hCancel.kiroChat]}
        bots={hCancel.bots}
        tabVisible
        sourceFor={() => hCancel.detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], queuedChatIds: [], skipped: [] })}
        onCancelQueued={cancelQueued}
        onAckQueuedDrop={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(readQueuedBackups().map(b => b.id)).toEqual(['q-cancel-1'])
    })
    fireEvent.click(viewCancel.container.querySelector<HTMLButtonElement>('[data-queue-cancel="q-cancel-1"]')!)
    await waitFor(() => {
      expect(cancelQueued).toHaveBeenCalledWith('chat-kiro', 'q-cancel-1')
      expect(readQueuedBackups()).toHaveLength(0)
    })
  })

  // ---------------------------------------------------------------------------
  // MEDIUM ①: Unknown-capability custom ACP backend -> fail-closed queue, ZERO speculative steer, strictly 1 post!
  // ---------------------------------------------------------------------------
  it('Medium ① (host, D173 contract): unknown custom ACP gets the post first and one steer; -32601 re-routes that same post to the queue, later sends queue directly, strictly 1 post per message; lingee pure text keeps live steer', async () => {
    const { pool, cwd, prompts, steerCalls } = makeControlledPool()
    const customBot = pool.createBot({ name: 'CustomBot', purpose: 'custom', backend: 'custom-unknown', defaultCwd: cwd })
    const lingeeBot = pool.createBot({ name: 'LingeeBot', purpose: 'lingee', backend: 'lingee', defaultCwd: cwd })
    const group = pool.createGroup({ name: '未知能力组', defaultCwd: cwd })
    const customChat = await pool.addGroupBot(group.id, customBot.id)
    const lingeeChat = await pool.addGroupBot(group.id, lingeeBot.id)
    pool.updateGroup(group.id, { hostChatId: customChat.chatId })

    // Turn 1 starts on CustomBot
    const r0 = pool.postToGroupRoom(group.id, '@CustomBot 第一轮长任务')
    await waitFor(() => { expect(prompts.length).toBe(1) })

    // D173: the first message to the running unknown backend is posted, then steered once; -32601 re-routes it.
    const r1 = pool.postToGroupRoom(group.id, '@CustomBot 第二条未知能力测试')
    expect(r1.post?.steered).toBe(true)
    await Promise.all(r1.wakes)
    expect(steerCalls.filter(c => c.backend === 'custom-unknown')).toHaveLength(1)
    expect(pool.listGroupSteerStates(group.id).find(st => st.postSeq === r1.post!.seq)?.state).toBe('queued')
    // Learned for this chat: the next message queues directly, no post and no second attempt.
    const r2 = pool.postToGroupRoom(group.id, '@CustomBot 第三条未知能力测试')
    expect(r2.queuedChatIds).toEqual([customChat.chatId])
    expect(r2.post).toBeUndefined()
    expect(steerCalls.filter(c => c.backend === 'custom-unknown')).toHaveLength(1)
    expect(pool.readGroupPosts(group.id).filter(e => e.kind === 'post')).toHaveLength(2)

    // Settle turn 1 -> item #1 dispatches as a single post
    prompts[0]!.resolve()
    await r0.wake
    await waitFor(() => { expect(prompts.length).toBe(2) })
    prompts[1]!.resolve()
    await waitFor(() => { expect(prompts.length).toBe(3) })
    prompts[2]!.resolve()
    await waitFor(() => {
      expect(pool.readGroupPosts(group.id).filter(e => e.kind === 'reply')).toHaveLength(3)
    })

    // Strictly 3 user posts total: initial, r1 (re-delivered in place, no second post) and r2 (posted on dispatch).
    const userPosts = pool.readGroupPosts(group.id).filter(e => e.kind === 'post')
    expect(userPosts).toHaveLength(3)
    expect(userPosts.filter(p => p.steered === true).map(p => p.seq)).toEqual([r1.post!.seq])
    expect(pool.listGroupSteerStates(group.id).find(st => st.postSeq === r1.post!.seq)?.state).toBe('dispatched')

    // Meanwhile LingeeBot pure-text still true-steers (NOT queued)
    const lr0 = pool.postToGroupRoom(group.id, '@LingeeBot 灵基首轮')
    await waitFor(() => { expect(prompts.length).toBe(4) })
    const lr1 = pool.postToGroupRoom(group.id, '@LingeeBot 灵基纯文字插话')
    expect(lr1.steeredChatIds).toEqual([lingeeChat.chatId])
    expect(lr1.queuedChatIds ?? []).toHaveLength(0)
    await waitFor(() => { expect(steerCalls.some(c => c.backend === 'lingee')).toBe(true) })
    prompts[3]!.resolve()
    await lr0.wake
    await pool.disposeAll()
  })

  // ---------------------------------------------------------------------------
  // MEDIUM ②: Drain dispatch failure immediately clears remaining queued items
  // ---------------------------------------------------------------------------
  it('Medium ② (host): when queued item #1 fails asynchronously during drain reconnect/spawn, remaining item #2 is immediately circuit-broken into QueuedDropNotice', async () => {
    let failNextLoad = false
    const { pool, cwd, prompts } = makeControlledPool({
      failLoadOnCall: (_backend, _n) => (failNextLoad ? new Error('mock reconnect spawn failure') : undefined),
    })
    const codexBot = pool.createBot({ name: 'CodexBot', purpose: 'dev', backend: 'codex', defaultCwd: cwd })
    const group = pool.createGroup({ name: 'Drain故障组', defaultCwd: cwd })
    const codexChat = await pool.addGroupBot(group.id, codexBot.id)
    pool.updateGroup(group.id, { hostChatId: codexChat.chatId })

    // Turn 1 starts on CodexBot
    const r0 = pool.postToGroupRoom(group.id, '@CodexBot 初始任务')
    await waitFor(() => { expect(prompts.length).toBe(1) })

    // Queue 2 items while busy
    pool.postToGroupRoom(group.id, '@CodexBot 排队第一条')
    pool.postToGroupRoom(group.id, '@CodexBot 排队第二条')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(2)

    // Trigger dirtyMcpChats rotation so drain must close & reconnect before item #1, and fail that reconnect!
    const extraBot = pool.createBot({ name: 'ExtraBot', purpose: 'peer', backend: 'kiro', defaultCwd: cwd })
    await pool.addGroupBot(group.id, extraBot.id)
    failNextLoad = true

    prompts[0]!.resolve()
    await r0.wake

    // Remaining item #2 MUST be immediately circuit-broken (queue empty + drop notice recorded), NEVER stuck!
    await waitFor(() => {
      expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)
      const drops = pool.listGroupQueuedDrops(group.id)
      expect(drops.length).toBeGreaterThanOrEqual(1)
      expect(drops.some(d => d.items.some(i => i.text.includes('排队第二条')))).toBe(true)
    })

    // Next normal send after backend recovers MUST NOT fire old queued item #2 out-of-order!
    failNextLoad = false
    const rNext = pool.postToGroupRoom(group.id, '@CodexBot 恢复后新消息')
    await waitFor(() => { expect(prompts.length).toBe(2) })
    expect(prompts[1]!.text).toContain('恢复后新消息')
    prompts[1]!.resolve()
    await rNext.wake
    await pool.disposeAll()
  })

  // ---------------------------------------------------------------------------
  // MEDIUM ③: max-tokens & refusal continue draining; non-stop aborted circuit-breaks!
  // ---------------------------------------------------------------------------
  it('Medium ③ (host): max-tokens and refusal settlements continue draining queue, while prompt-level aborted circuit-breaks with turn-aborted', async () => {
    const { pool, cwd, prompts } = makeControlledPool()
    const codexBot = pool.createBot({ name: 'CodexBot', purpose: 'dev', backend: 'codex', defaultCwd: cwd })
    const group = pool.createGroup({ name: '结算原因组', defaultCwd: cwd })
    const codexChat = await pool.addGroupBot(group.id, codexBot.id)
    pool.updateGroup(group.id, { hostChatId: codexChat.chatId })

    // 1. max-tokens -> continues draining!
    const r1 = pool.postToGroupRoom(group.id, '@CodexBot 首轮超长')
    await waitFor(() => { expect(prompts.length).toBe(1) })
    pool.postToGroupRoom(group.id, '@CodexBot 超长后继续')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(1)
    prompts[0]!.resolve({ output: [{ type: 'text', text: 'partial' }], stopReason: 'max-tokens' })
    await r1.wake
    await waitFor(() => { expect(prompts.length).toBe(2) })
    expect(prompts[1]!.text).toContain('超长后继续')

    // 2. refusal -> continues draining!
    pool.postToGroupRoom(group.id, '@CodexBot 拒绝后继续')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(1)
    prompts[1]!.resolve({ output: [{ type: 'text', text: 'cannot do' }], stopReason: 'refusal' })
    await waitFor(() => { expect(prompts.length).toBe(3) })
    expect(prompts[2]!.text).toContain('拒绝后继续')

    // 3. Non-stop prompt-level `aborted` -> circuit-breaks with `turn-aborted`, zero dispatch!
    pool.postToGroupRoom(group.id, '@CodexBot 中止后必须退回')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(1)
    prompts[2]!.resolve({ output: [], stopReason: 'aborted' })
    await waitFor(() => {
      expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)
      const drops = pool.listGroupQueuedDrops(group.id)
      expect(drops.some(d => d.reason === 'turn-aborted' && d.items.some(i => i.text.includes('中止后必须退回')))).toBe(true)
    })
    expect(prompts.length).toBe(3)
    await pool.disposeAll()
  })

  // ---------------------------------------------------------------------------
  // LOW ①: replyGroupUserAsk & wakeGroupTaskMember NEVER enqueue (reject pre-send)
  // ---------------------------------------------------------------------------
  it('Low ① (host + panel): replyGroupUserAsk and wakeGroupTaskMember reject pre-send when target is busy & non-steerable, keeping ask pending & queue empty', async () => {
    const { pool, cwd, prompts } = makeControlledPool()
    const codexBot = pool.createBot({ name: 'CodexBot', purpose: 'dev', backend: 'codex', defaultCwd: cwd })
    const group = pool.createGroup({ name: '原子交办组', defaultCwd: cwd })
    const codexChat = await pool.addGroupBot(group.id, codexBot.id)
    pool.updateGroup(group.id, { hostChatId: codexChat.chatId })

    // Start a running turn on CodexBot (`steerSupport === 'unsupported'`) FIRST,
    // then CodexBot calls `ask_user` and `create_task` during its running turn (real lifecycle).
    const r0 = pool.postToGroupRoom(group.id, '@CodexBot 先跑一轮')
    await waitFor(() => { expect(prompts.length).toBe(1) })

    const provider = pool.createGroupContextProvider()
    provider.handleDomainTool!(codexChat.chatId, 'ask_user', {
      question: '需要确认方案 A 还是 B？',
      options: ['方案 A', '方案 B'],
    })
    provider.handleDomainTool!(codexChat.chatId, 'create_task', {
      title: '实现核心逻辑',
      assignee: 'CodexBot',
    })
    const asks = pool.reconcileGroupUserAsks(group.id)
    expect(asks).toHaveLength(1)
    const ask = asks[0]!
    const tasks = pool.getGroupDomain(group.id).tasks
    expect(tasks).toHaveLength(1)
    const task = tasks[0]!

    // 1. replyGroupUserAsk (group room) -> MUST throw GroupUserAskError('target-busy'), ask stays pending, queue stays empty!
    expect(() => pool.replyGroupUserAsk({
      groupId: group.id,
      askId: ask.askId,
      text: '选方案 A',
      chosenOption: '方案 A',
    })).toThrowError(GroupUserAskError)
    expect(pool.reconcileGroupUserAsks(group.id).find(a => a.askId === ask.askId)?.state).toBe('pending')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)

    // 2. replyGroupUserAsk (focus direct) -> MUST also throw GroupUserAskError('target-busy')!
    expect(() => pool.replyGroupUserAsk({
      groupId: group.id,
      askId: ask.askId,
      text: '直聊选 A',
      viaFocus: true,
    })).toThrowError(GroupUserAskError)
    expect(pool.reconcileGroupUserAsks(group.id).find(a => a.askId === ask.askId)?.state).toBe('pending')
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)

    // 3. Panel RPC workbenchReplyUserAsk maps it cleanly to `acp-resume/chat-busy`
    const panel = makePanelService(pool)
    let caughtRpc: unknown
    try {
      await panel.workbenchReplyUserAsk(group.id, ask.askId, '方案 A', '方案 A')
    } catch (err: unknown) {
      caughtRpc = err
    }
    expect(caughtRpc).toMatchObject({ code: 'acp-resume/chat-busy' })

    // 4. wakeGroupTaskMember -> MUST throw GroupHandoffError('target-busy'), queue stays empty!
    expect(() => pool.wakeGroupTaskMember({
      groupId: group.id,
      taskId: task.id,
      targetChatId: codexChat.chatId,
    })).toThrowError(GroupHandoffError)
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)

    prompts[0]!.resolve()
    await r0.wake
    await pool.disposeAll()
  })

  // ---------------------------------------------------------------------------
  // LOW ②: Weak-test guards — immediate remove/delete clear, multi-target cap atomicity, real workbenchSteer RPC
  // ---------------------------------------------------------------------------
  it('Low ② (host + panel): removeGroupMember & deleteGroup clear queue IMMEDIATELY in-flight, multi-target cap is atomic, and real workbenchSteer degrades standalone direct', async () => {
    const { pool, cwd, prompts, steerCalls } = makeControlledPool()
    const agyBot = pool.createBot({ name: 'AgyBot', purpose: 'dev', backend: 'agy', defaultCwd: cwd })
    const codexBot = pool.createBot({ name: 'CodexBot', purpose: 'dev', backend: 'codex', defaultCwd: cwd })
    const group = pool.createGroup({ name: '守卫组', defaultCwd: cwd })
    const agyChat = await pool.addGroupBot(group.id, agyBot.id)
    const codexChat = await pool.addGroupBot(group.id, codexBot.id)
    pool.updateGroup(group.id, { hostChatId: agyChat.chatId })

    // Start turns on BOTH AgyBot and CodexBot
    const rAgy = pool.postToGroupRoom(group.id, '@AgyBot 跑着')
    const rCodex = pool.postToGroupRoom(group.id, '@CodexBot 跑着')
    await waitFor(() => { expect(prompts.length).toBe(2) })

    // Fill CodexBot queue to cap (3/3)
    for (let i = 1; i <= QUEUED_SEND_MAX_PER_CHAT; i += 1) {
      pool.postToGroupRoom(group.id, `@CodexBot 占位 ${i}`)
    }
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(3)
    const postCountBeforeCap = pool.readGroupPosts(group.id).filter(e => e.kind === 'post').length
    const steerCountBeforeCap = steerCalls.length

    // Multi-target cap atomicity: `@AgyBot @CodexBot` MUST throw QueuedSendLimitError with ZERO post written & ZERO steer sent to AgyBot!
    expect(() => pool.postToGroupRoom(group.id, '@AgyBot @CodexBot 第4条触发上限')).toThrowError(QueuedSendLimitError)
    expect(pool.readGroupPosts(group.id).filter(e => e.kind === 'post')).toHaveLength(postCountBeforeCap)
    expect(steerCalls.length).toBe(steerCountBeforeCap)

    // Remove CodexBot WHILE its turn is STILL in-flight -> queue MUST clear IMMEDIATELY (BEFORE turn settles)!
    pool.removeGroupMember(group.id, codexChat.chatId)
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(0)
    expect(pool.listGroupQueuedDrops(group.id).some(d => d.reason === 'member-removed' && d.items.length === 3)).toBe(true)

    // Resolve CodexBot's turn -> ZERO queued messages dispatched!
    prompts[1]!.resolve()
    await rCodex.wake
    expect(prompts.length).toBe(2)

    // Now test deleteGroup while a member's turn is STILL in-flight
    const soloCodex2 = pool.createBot({ name: 'CodexBot2', purpose: 'dev', backend: 'codex', defaultCwd: cwd })
    const group2 = pool.createGroup({ name: '待删组', defaultCwd: cwd })
    const soloChat2 = await pool.addGroupBot(group2.id, soloCodex2.id)
    pool.updateGroup(group2.id, { hostChatId: soloChat2.chatId })
    const rDel = pool.postToGroupRoom(group2.id, '@CodexBot2 删群前运行')
    await waitFor(() => { expect(prompts.length).toBe(3) })
    pool.postToGroupRoom(group2.id, '@CodexBot2 删群前排队')
    expect(pool.queuedSendsFor(soloChat2.chatId)).toHaveLength(1)

    pool.deleteGroup(group2.id)
    // Queue cleared IMMEDIATELY while turn is still in-flight!
    expect(pool.queuedSendsFor(soloChat2.chatId)).toHaveLength(0)
    expect(pool.listChats().find(c => c.chatId === soloChat2.chatId)?.queuedDrop?.reason).toBe('group-deleted')
    prompts[2]!.resolve()
    await rDel.wake
    expect(prompts.length).toBe(3)

    // Real AcpResumePanelService.workbenchSteer on standalone direct chat with `unknown` steer capability
    const directBot = pool.createBot({ name: 'DirectCustom', purpose: 'solo', backend: 'custom-unknown', defaultCwd: cwd })
    const directChat = await pool.startBotChat(directBot.id)
    const directSend = pool.send(directChat.chatId, '直聊首轮')
    await waitFor(() => { expect(prompts.length).toBe(4) })

    const panel = makePanelService(pool)
    const steerRes = await panel.workbenchSteer(directChat.chatId, '直聊未知能力排队')
    expect(steerRes.queued).toBe(true)
    expect(steerRes.deferredQueue).toBe(true)
    expect(steerRes.queuedItem?.text).toBe('直聊未知能力排队')
    // D171: exactly one probing steer for the unknown backend; its rejection is remembered for this chat.
    expect(steerCalls.filter(c => c.backend === 'custom-unknown')).toHaveLength(1)
    expect(pool.chatInfo(directChat.chatId)?.steer).toBe('unsupported')
    expect(pool.queuedSendsFor(directChat.chatId)).toHaveLength(1)

    prompts[3]!.resolve()
    await directSend
    await waitFor(() => { expect(prompts.length).toBe(5) })
    expect(prompts[4]!.text).toContain('直聊未知能力排队')
    prompts[4]!.resolve()
    prompts[0]!.resolve()
    await rAgy.wake
    await pool.disposeAll()
  })
})
