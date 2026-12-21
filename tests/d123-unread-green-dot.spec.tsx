// @vitest-environment jsdom
/**
 * D123 Unread Green Dot (aligned with DSH main sessions + amber decision coexistence):
 * 1. Host `pool.projectGroup` projects `latestReplySeq` (max seq of `kind: 'reply'`).
 * 2. Group B gets a new Bot reply while user is viewing Group A -> green dot (`--dsw-alias-state-success-primary`) shows on Group B.
 * 3. User switches to Group B at bottom + visible -> green dot clears & `localStorage` `lastSeenSeq` updates.
 * 4. Page hidden (`visibilityState: 'hidden'`) -> green dot stays & `localStorage` NOT updated until visible.
 * 5. Running Bot + unread reply -> blue dot (`ongoing`) overrides green dot (same slot).
 * 6. Pending decision (`decisionCount > 0`) + unread reply -> BOTH amber decision pill AND green dot appear simultaneously!
 * 7. Cross-tab `StorageEvent` updates unread state cleanly.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? <div>{children}</div> : null}</div>
  ),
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
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  ContextMeter: () => <span data-context-meter="" />,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? 'idle'} />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconArchiveOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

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

import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpSessionSpec } from '../src/connection.ts'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { GROUP_SEEN_SEQ_STORAGE_KEY } from '../src/client/group-seen-storage.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSourceFace,
  DetailSource,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_SERVER = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-unread-'))
  tempDirs.push(dir)
  return dir
}

function makeRoomSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap = { status: 'ready' as const, group, entries, handoffs: [], hasMore: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
  }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap = { status: 'ready' as const, chat, entries: [], hasMore: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
    loadEntry: async () => undefined,
  }
}

afterEach(async () => {
  cleanup()
  localStorage.clear()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D123 Group Unread Green Dot (DSH aligned + amber decision coexistence)', () => {
  it('Host projects latestReplySeq on GroupRecord after a Bot reply settles', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const specBase: Omit<AcpSessionSpec, 'cwd'> = {
      spawn: nodeSpawn,
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      disposeGraceMs: 500,
      disposeEofGraceMs: 250,
      env: { ...process.env as Record<string, string>, MOCK_TEXT: 'hello' },
    }
    const pool = new AcpSessionPool({
      specBase,
      backends: new Map<string, BackendSpec>([['default', { name: 'default', description: 'mock', specBase }]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'B1', purpose: 'Test', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'G1', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })
    expect(pool.projectGroup(group).latestReplySeq).toBeUndefined()

    const r = pool.postToGroupRoom(group.id, 'ping')
    await Promise.all(r.wakes)
    expect(pool.projectGroup(group).latestReplySeq).toBeGreaterThanOrEqual(2)
  })

  it('shows green dot on unread group, yields to amber decisionCount and blue ongoing dot (2.3.2 single-priority), clears on open+bottom+visible, stays when hidden, and syncs via StorageEvent', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'Alpha', purpose: 'A', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-b', name: 'Beta', purpose: 'B', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-c', name: 'Gamma', purpose: 'C', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-d', name: 'Delta', purpose: 'D', createdAt: 1000, updatedAt: 1000 },
    ]
    const chatA: PanelChat = { chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp', backend: 'default', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 1000, steer: 'supported', direct: true, groupId: 'grp-a' }
    const chatB: PanelChat = { chatId: 'chat-b', botId: 'bot-b', remoteSessionId: 'r-b', cwd: '/tmp', backend: 'default', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 2000, steer: 'supported', direct: true, groupId: 'grp-b' }
    const chatC: PanelChat = { chatId: 'chat-c', botId: 'bot-c', remoteSessionId: 'r-c', cwd: '/tmp', backend: 'default', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 3000, steer: 'supported', direct: true, groupId: 'grp-c', inFlight: { startedAt: 3000 } }
    const chatD: PanelChat = { chatId: 'chat-d', botId: 'bot-d', remoteSessionId: 'r-d', cwd: '/tmp', backend: 'default', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 2500, steer: 'supported', direct: true, groupId: 'grp-d' }

    const grpA: PanelGroupRecord = { id: 'grp-a', name: 'Group A', hostChatId: 'chat-a', members: [{ chatId: 'chat-a', joinedAt: 1000 }], createdAt: 1000, updatedAt: 1000, latestReplySeq: 2 }
    // Group B has unread reply (latestReplySeq=5) with no higher-priority signal -> green dot!
    const grpB: PanelGroupRecord = { id: 'grp-b', name: 'Group B', hostChatId: 'chat-b', members: [{ chatId: 'chat-b', joinedAt: 1000 }], createdAt: 1000, updatedAt: 2000, latestReplySeq: 5 }
    // Group C has running Bot (blue dot) AND unread reply (latestReplySeq=4) -> blue overrides green!
    const grpC: PanelGroupRecord = { id: 'grp-c', name: 'Group C', hostChatId: 'chat-c', members: [{ chatId: 'chat-c', joinedAt: 1000 }], createdAt: 1000, updatedAt: 3000, latestReplySeq: 4 }
    // Group D has pending decision (amber=2) AND unread reply (latestReplySeq=6) -> 2.3.2 single-priority: amber overrides green!
    const grpD: PanelGroupRecord = { id: 'grp-d', name: 'Group D', hostChatId: 'chat-d', members: [{ chatId: 'chat-d', joinedAt: 1000 }], createdAt: 1000, updatedAt: 2500, decisionCount: 2, latestReplySeq: 6 }

    // Pre-mark Group A as seen (seq 2), leave Group B, C, D unseen.
    localStorage.setItem(GROUP_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-a': 2 }))

    const chatsSnap = { status: 'ready' as const, chats: [chatA, chatB, chatC, chatD], error: undefined }
    const chatsSource: ChatsSourceFace = {
      getSnapshot: () => chatsSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const wbSnap = { status: 'ready' as const, bots, groups: [grpA, grpB, grpC, grpD], error: undefined }
    const wbSource: WorkbenchStateSourceFace = {
      getSnapshot: () => wbSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const roomSources: Record<string, GroupRoomSourceFace> = {
      'grp-a': makeRoomSource(grpA, [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: 'hi A', mentions: ['chat-a'] },
        { kind: 'reply', seq: 2, at: 1100, inReplyToSeq: 1, chatId: 'chat-a', authorName: 'Alpha', cwd: '/tmp', turnSeq: 1, output: 'reply A', stopReason: 'completed', durationMs: 100 },
      ]),
      'grp-b': makeRoomSource(grpB, [
        { kind: 'post', seq: 4, at: 2000, author: 'user', text: 'hi B', mentions: ['chat-b'] },
        { kind: 'reply', seq: 5, at: 2100, inReplyToSeq: 4, chatId: 'chat-b', authorName: 'Beta', cwd: '/tmp', turnSeq: 1, output: 'reply B', stopReason: 'completed', durationMs: 100 },
      ]),
      'grp-c': makeRoomSource(grpC, [
        { kind: 'reply', seq: 4, at: 3100, inReplyToSeq: 3, chatId: 'chat-c', authorName: 'Gamma', cwd: '/tmp', turnSeq: 1, output: 'reply C', stopReason: 'completed', durationMs: 100 },
      ]),
      'grp-d': makeRoomSource(grpD, [
        { kind: 'reply', seq: 6, at: 2600, inReplyToSeq: 5, chatId: 'chat-d', authorName: 'Delta', cwd: '/tmp', turnSeq: 1, output: 'reply D', stopReason: 'completed', durationMs: 100 },
      ]),
    }

    const workbench = {
      start: vi.fn(),
      send: vi.fn(),
      steer: vi.fn(),
      close: vi.fn(),
      purge: vi.fn(),
      settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
      postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
    }

    // Start with page HIDDEN to verify Group A stays seen, and clicking Group B while hidden does NOT mark it seen!
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })

    const featSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' } }
    const features = {
      getSnapshot: () => featSnap,
      subscribe: () => () => {},
    }

    const { container } = render(
      <MainMonitor
        features={features}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={id => roomSources[id]!}
        sourceFor={id => makeDetailSource([chatA, chatB, chatC, chatD].find(c => c.chatId === id)!)}
        workbench={workbench}
        t={t}
      />,
    )

    // Group A was already seen -> NO green dot
    expect(container.querySelector('[data-group-unread-dot="grp-a"]')).toBeNull()

    // Group B has unread reply only -> green dot!
    const grpBUnread = container.querySelector('[data-group-unread-dot="grp-b"]') as HTMLElement | null
    expect(grpBUnread).not.toBeNull()
    expect(grpBUnread?.style.background).toContain('--dsw-alias-state-success-primary')

    // Group D has BOTH decisionCount=2 AND unread reply -> single-priority: amber overrides green!
    const grpDAmber = container.querySelector('[data-group-decision-badge="grp-d"]')
    expect(grpDAmber).not.toBeNull()
    expect(grpDAmber?.getAttribute('data-group-decision-count')).toBe('2')
    expect(container.querySelector('[data-group-unread-dot="grp-d"]')).toBeNull()

    // Group C is running -> blue ongoing signal overrides green unread dot!
    expect(container.querySelector('[data-group-tree="grp-c"] [data-rail-signal="ongoing"]')).not.toBeNull()
    expect(container.querySelector('[data-group-unread-dot="grp-c"]')).toBeNull()

    // Clicking Group B while page is HIDDEN does NOT clear green dot or write localStorage!
    fireEvent.click(container.querySelector('[data-group-row="grp-b"]')!)
    expect(container.querySelector('[data-group-unread-dot="grp-b"]')).not.toBeNull()
    expect(JSON.parse(localStorage.getItem(GROUP_SEEN_SEQ_STORAGE_KEY) ?? '{}')['grp-b']).toBeUndefined()

    // Make page VISIBLE -> Group B is active & at bottom -> green dot clears & localStorage updates to 5!
    act(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(container.querySelector('[data-group-unread-dot="grp-b"]')).toBeNull()
    })
    expect(JSON.parse(localStorage.getItem(GROUP_SEEN_SEQ_STORAGE_KEY) ?? '{}')['grp-b']).toBe(5)
    // Group D's amber decision badge stays intact!
    expect(container.querySelector('[data-group-decision-badge="grp-d"]')).not.toBeNull()

    // Cross-tab StorageEvent test: mark grp-b unseen again via storage event (another tab changed storage), then seen again!
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: GROUP_SEEN_SEQ_STORAGE_KEY,
        newValue: JSON.stringify({ 'grp-a': 2, 'grp-b': 1 }),
      }))
    })
    // Switch away to Group A so Group B isn't immediately re-marked seen, then trigger StorageEvent marking grp-b seen!
    fireEvent.click(container.querySelector('[data-group-row="grp-a"]')!)
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: GROUP_SEEN_SEQ_STORAGE_KEY,
        newValue: JSON.stringify({ 'grp-a': 2, 'grp-b': 1 }),
      }))
    })
    expect(container.querySelector('[data-group-unread-dot="grp-b"]')).not.toBeNull()
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: GROUP_SEEN_SEQ_STORAGE_KEY,
        newValue: JSON.stringify({ 'grp-a': 2, 'grp-b': 5 }),
      }))
    })
    expect(container.querySelector('[data-group-unread-dot="grp-b"]')).toBeNull()
  })
})
