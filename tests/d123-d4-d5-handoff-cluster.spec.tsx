// @vitest-environment jsdom
/**
 * D123 Decision #4 + Decision #5:
 * - Decision #4: `postToGroupMember` (Focus Direct) no longer auto-resolves pending handoffs (`target-started`);
 *   instead it injects the fenced pending-handoffs block into the turn-header, keeping handoffs `pending` until
 *   the Bot claims/declines or the user manually acts.
 * - Decision #5: Clicking `[data-room-direct-cluster]` in Group Room expands/collapses those N direct turns
 *   IN-PLACE without jumping into Focus Direct View (`onFocusChat` / `onOpenChat` NOT called).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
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
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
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
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSourceFace, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'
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
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-d4d5-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  cleanup()
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D123 Decision #4 + #5: Focus Direct handoff loop & in-place direct-cluster expansion', () => {
  it('Decision #4: Focus Direct postToGroupMember keeps pending handoff pending and injects fenced pending-handoffs block into turn-header', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const blocksLog = join(dir, 'prompt-blocks.jsonl')

    const specBase: Omit<AcpSessionSpec, 'cwd'> = {
      spawn: nodeSpawn,
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      disposeGraceMs: 500,
      disposeEofGraceMs: 250,
      env: {
        ...process.env as Record<string, string>,
        MOCK_PROMPT_BLOCKS_FILE: blocksLog,
        MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { embeddedContext: true } }),
        MOCK_TEXT: '已完成设计，请 @Builder 接着实现',
      },
    }
    const pool = new AcpSessionPool({
      specBase,
      backends: new Map<string, BackendSpec>([['default', { name: 'default', description: 'mock', specBase }]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: 'Architect', purpose: 'Design', defaultCwd: cwd })
    const botB = pool.createBot({ name: 'Builder', purpose: 'Build', defaultCwd: cwd })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const group = pool.createGroup({
      name: 'G',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })

    // Bot A replies mentioning @Builder -> creates a pending handoff targeting chatB
    const r1 = pool.postToGroupRoom(group.id, '@Architect 出一下方案')
    await Promise.all(r1.wakes)
    const pendingBefore = pool.reconcileGroupHandoffs(group.id).filter(h => h.state === 'pending' && h.targetChatId === chatB.chatId)
    expect(pendingBefore).toHaveLength(1)
    const handoffId = pendingBefore[0]!.handoffId

    // User sends an unrelated Focus Direct message to Builder
    const rDirect = pool.postToGroupMember(group.id, chatB.chatId, '顺便查个问题', { direct: true })
    await rDirect.wake

    // Pending handoff MUST stay pending (NOT auto-dismissed via target-started)!
    const afterDirect = pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === handoffId)
    expect(afterDirect?.state).toBe('pending')

    // Builder's prompt blocks MUST contain the turn-header with handoffId AND fenced pending-handoffs resource!
    const allLines = readFileSync(blocksLog, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Array<{ type: string; resource?: { uri?: string; text?: string } }>)
    const directBlocks = allLines.at(-1)!
    const turnHeader = directBlocks.find(b => b.type === 'resource' && b.resource?.uri?.endsWith('/turn-header'))
    const pendingRes = directBlocks.find(b => b.type === 'resource' && b.resource?.uri?.endsWith('/pending-handoffs'))
    expect(turnHeader?.resource?.text).toContain(handoffId)
    expect(pendingRes?.resource?.text).toContain(handoffId)
  })

  it('Decision #5: clicking direct-cluster strip in Group Room expands & collapses those direct turns in-place without calling onFocusChat', () => {
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'DevGroup',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', joinedAt: 1000 }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      remoteSessionId: 'rem-a',
      cwd: '/tmp/ws',
      backend: 'default',
      backendDisplay: 'kiro-cli',
      backendCount: 1,
      active: true,
      lastActive: 5000,
      steer: 'supported',
      direct: true,
      groupId: 'grp-1',
    }
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '群里第一句', mentions: ['chat-a'], mentionNames: ['Builder'] },
      { kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'chat-a', authorName: 'Builder', cwd: '/tmp/ws', turnSeq: 1, output: '群里第一答', stopReason: 'completed', durationMs: 500 },
      { kind: 'post', seq: 3, at: 2000, author: 'user', text: '直聊第一问_SECRET', mentions: ['chat-a'], mentionNames: ['Builder'], direct: true },
      { kind: 'reply', seq: 4, at: 2500, inReplyToSeq: 3, chatId: 'chat-a', authorName: 'Builder', cwd: '/tmp/ws', turnSeq: 2, output: '直聊第一答_SECRET', stopReason: 'completed', durationMs: 500 },
      { kind: 'post', seq: 5, at: 3000, author: 'user', text: '直聊第二问_SECRET', mentions: ['chat-a'], mentionNames: ['Builder'], direct: true },
      { kind: 'reply', seq: 6, at: 3500, inReplyToSeq: 5, chatId: 'chat-a', authorName: 'Builder', cwd: '/tmp/ws', turnSeq: 3, output: '直聊第二答_SECRET', stopReason: 'completed', durationMs: 500 },
    ]
    const snap = { status: 'ready' as const, group, entries, handoffs: [], hasMore: false }
    const source: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
    }
    const detailSnap = { status: 'ready' as const, chat: chatA, entries: [], hasMore: false }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }
    const onFocusChat = vi.fn()
    const onOpenChat = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={group}
        source={source}
        chats={[chatA]}
        bots={[{ id: 'bot-a', name: 'Builder', purpose: 'Build', createdAt: 1000, updatedAt: 1000 }]}
        sourceFor={() => detailSource}
        onPostMessage={vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] }))}
        onFocusChat={onFocusChat}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={vi.fn()}
        t={t}
      />,
    )

    const cluster = container.querySelector('[data-room-direct-cluster="chat-a"]')!
    expect(cluster).toBeTruthy()
    expect(cluster.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('直聊第一问_SECRET')
    expect(container.textContent).not.toContain('直聊第二答_SECRET')

    // Click to expand IN-PLACE inside Group Room!
    fireEvent.click(cluster)
    expect(onFocusChat).not.toHaveBeenCalled()
    expect(onOpenChat).not.toHaveBeenCalled()
    expect(container.querySelector('[data-room-direct-cluster="chat-a"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('直聊第一问_SECRET')
    expect(container.textContent).toContain('直聊第一答_SECRET')
    expect(container.textContent).toContain('直聊第二问_SECRET')
    expect(container.textContent).toContain('直聊第二答_SECRET')

    // Click again to collapse back!
    fireEvent.click(container.querySelector('[data-room-direct-cluster="chat-a"]')!)
    expect(container.querySelector('[data-room-direct-cluster="chat-a"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('直聊第一问_SECRET')
  })
})
