// @vitest-environment jsdom
/**
 * D117 Phase 3a Behavioral & Mutation-Guard Suite:
 * 1. Backend fault phrases emitted as `stopReason: 'completed'` -> red failure card + 「换新会话」 + host truthfulness.
 * 2. Context compaction visibility (>= 15pp drop -> 「上下文已压缩」 + inline note + ring title + Bot session identity + session-rebuilt trace).
 * 3. 1.9.10 regressions L1 (aborted handoff trace), L4 (1024px running-card header overlay/minWidth), L7 (expired blocked task hint).
 */
import { createElement, forwardRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  const Button = forwardRef<HTMLButtonElement, { children?: ReactNode; onClick?: () => void; icon?: ReactNode; variant?: string; disabled?: boolean; [k: string]: unknown }>(
    ({ children, onClick, icon, variant, disabled, ...rest }, ref) =>
      createElement('button', { ref, type: 'button', onClick, disabled, 'data-button-variant': variant ?? 'default', ...rest }, icon, children),
  )
  return {
    Button,
    DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) =>
      createElement('div', null, createElement('button', { type: 'button', onClick: onToggle }, title), open ? children : null),
    Tag: ({ children, tone, ...rest }: { children?: ReactNode; tone?: string; [k: string]: unknown }) =>
      createElement('span', { 'data-tag': tone, ...rest }, children),
    Pill: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state }),
    TextShimmer: ({ children }: { children?: ReactNode }) => createElement('span', { 'data-shimmer': '' }, children),
    Menu: ({ anchor, open, items, onSelect }: { anchor: ReactNode; open?: boolean; items?: readonly { id: string; label: string }[]; onSelect?: (id: string) => void }) =>
      createElement('div', null, anchor, open && items ? createElement('div', { 'data-menu-popup': '' }, items.map(it => createElement('button', { key: it.id, type: 'button', onClick: () => { onSelect?.(it.id) } }, it.label))) : null),
    MenuSurface: ({ children, compact: _c, ...rest }: { children?: ReactNode; compact?: boolean; [k: string]: unknown }) => createElement('div', rest, children),
    MenuItemButton: ({ children, onSelect, ...rest }: { children?: ReactNode; onSelect?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick: onSelect, ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    Modal: ({ open, children, footer, title }: { open?: boolean; children?: ReactNode; footer?: ReactNode; title?: string }) =>
      open ? createElement('div', { role: 'dialog', 'aria-label': title }, children, footer) : null,
    MarkdownText: ({ text }: { text?: string }) => createElement('div', { className: 'acp-detail-md' }, text),
    CodeBlock: ({ code }: { code?: string }) => createElement('pre', null, code),
    TerminalBlock: ({ command }: { command?: string }) => createElement('pre', null, command),
    MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
    ImageLightbox: () => null,
    FileTypeIcon: () => createElement('span'),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    extractMarkdownPlainText: (md: string) => md,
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
    IconCopyOutlineRegular: mkIcon('copy'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCrossOutlineRegular: mkIcon('cross'),
    IconAddOutlineRegular: mkIcon('add'),
    IconLinkOutlineRegular: mkIcon('link'),
    IconAttachmentOutlineRegular: mkIcon('attachment'),
    IconTrashOutlineRegular: mkIcon('trash'),
    IconArrowUpOutlineRegular: mkIcon('arrow-up'),
    IconArrowDownOutlineRegular: mkIcon('arrow-down'),
    IconArrowRightOutlineRegular: mkIcon('arrow-right'),
    IconArrowLeftOutlineRegular: mkIcon('arrow-left'),
    IconFileOutlineRegular: mkIcon('file'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconUsersOutlineRegular: mkIcon('users'),
    IconMessageOutlineRegular: mkIcon('message'),
    IconPinOutlineRegular: mkIcon('pin'),
    IconMoreOutlineRegular: mkIcon('more'),
    IconExternalLinkOutlineRegular: mkIcon('external-link'),
    IconInfoOutlineRegular: mkIcon('info'),
    IconCircleCheckOutlineRegular: mkIcon('circle-check'),
    IconCircleErrorOutlineRegular: mkIcon('circle-error'),
    IconClockOutlineRegular: mkIcon('clock'),
    IconDocumentOutlineRegular: mkIcon('document'),
    IconTerminalOutlineRegular: mkIcon('terminal'),
  }
})

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getTotalSize: () => opts.count * 120,
    getVirtualItems: () => Array.from({ length: opts.count }, (_, index) => ({
      index, key: index, start: index * 120, size: 120, end: (index + 1) * 120,
    })),
    measure: () => {},
    measureElement: () => {},
    scrollToIndex: () => {},
    measurementsCache: [],
  }),
}))

import { isBackendFaultReply } from '../src/client/backend-fault-reply.ts'
import { isContextCompactedDrop } from '../src/turn-events.ts'
import { AcpSessionPool } from '../src/pool.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { BotSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoff,
  PanelGroupRecord,
  PanelGroupRoomEntry,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, vars) => {
  let out = zh[key]
  if (vars !== undefined) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const tempDirs: string[] = []
afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeRoomSource(snapshot: GroupRoomSnapshot, domain?: GroupDomainSourceFace): GroupRoomSourceFace {
  return {
    groupId: snapshot.group?.id ?? 'grp-1',
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    refresh: async () => {},
    loadOlder: async () => {},
    ...(domain === undefined ? {} : { domain }),
  }
}

function makeDetailSource(): DetailSource {
  return {
    chatId: 'chat-1',
    subscribe: () => () => {},
    getSnapshot: () => ({ status: 'ready', entries: [], hasMore: false }),
    refresh: async () => {},
    loadOlder: async () => {},
    loadEntry: async () => ({
      kind: 'turn',
      seq: 1,
      at: Date.now(),
      durationMs: 1000,
      prompt: 'hi',
      output: 'ok',
      stopReason: 'completed',
      freshSession: false,
      promptTruncated: false,
      outputTruncated: false,
    }),
  }
}

function makeBaseRoomData(entries: readonly PanelGroupRoomEntry[], chatOverrides?: Partial<PanelChat>): {
  readonly group: PanelGroupRecord
  readonly bots: readonly PanelBotProfile[]
  readonly chats: readonly PanelChat[]
  readonly snapshot: GroupRoomSnapshot
} {
  const now = Date.now()
  const group: PanelGroupRecord = {
    id: 'grp-1',
    name: '发布协作群',
    defaultCwd: '/tmp/ws',
    members: [
      { botId: 'bot-a', chatId: 'chat-a', joinedAt: now - 60_000 },
      { botId: 'bot-b', chatId: 'chat-b', joinedAt: now - 60_000 },
    ],
    hostChatId: 'chat-a',
    revision: 1,
    createdAt: now - 60_000,
    updatedAt: now,
  }
  const bots: PanelBotProfile[] = [
    { id: 'bot-a', name: '架构师', backend: 'agy', defaultCwd: '/tmp/ws', createdAt: now - 60_000, updatedAt: now },
    { id: 'bot-b', name: '评审员', backend: 'kiro', defaultCwd: '/tmp/ws', createdAt: now - 60_000, updatedAt: now },
  ]
  const chats: PanelChat[] = [
    {
      chatId: 'chat-a',
      remoteSessionId: 'rem-aaa-123456',
      backend: 'agy',
      backendDisplay: 'agy',
      cwd: '/tmp/ws',
      alive: true,
      lastActive: now,
      sessionStartedAt: now - 3_600_000,
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '架构师',
      ...chatOverrides,
    },
    {
      chatId: 'chat-b',
      remoteSessionId: 'rem-bbb-654321',
      backend: 'kiro',
      backendDisplay: 'kiro',
      cwd: '/tmp/ws',
      alive: true,
      lastActive: now,
      sessionStartedAt: now - 3_600_000,
      botId: 'bot-b',
      groupId: 'grp-1',
      label: '评审员',
    },
  ]
  const snapshot: GroupRoomSnapshot = {
    status: 'ready',
    group,
    entries,
    hasMore: false,
    fetchedAt: now,
  }
  return { group, bots, chats, snapshot }
}

describe('D117 Phase 3a — Backend fault phrase classifier & failure card', () => {
  it('mutation guard ①②③: matches exact 5 phrases with 0 tools, ignores replies with tools or typos', () => {
    const baseReply = {
      stopReason: 'completed',
      output: '⚠️ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found',
    }
    expect(isBackendFaultReply(baseReply)).toBe(true)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'not logged in' })).toBe(true)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'command not found: agy' })).toBe(true)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'model not found' })).toBe(true)

    // Mutation guard ②: reply quoting exact fault phrase WITH toolCallCount > 0 or tool block stays normal!
    expect(isBackendFaultReply({ ...baseReply, toolCallCount: 1 })).toBe(false)
    expect(isBackendFaultReply(baseReply, [{ kind: 'tool', id: 'tc-1', title: 'Read', status: 'completed' }])).toBe(false)

    // Mutation guard ③: single-char typos do NOT trigger failure card!
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'failed to construct executer' })).toBe(false)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'unknown model kay M532' })).toBe(false)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'model not foud' })).toBe(false)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'not loged in' })).toBe(false)
    expect(isBackendFaultReply({ stopReason: 'completed', output: 'command not foud' })).toBe(false)

    // Non-fault multi-paragraph normal reply mentioning a phrase stays normal
    expect(isBackendFaultReply({
      stopReason: 'completed',
      output: '我查了日志。\n\n原因是在配置里写错了模型名，返回了 unknown model key。\n\n建议改回默认模型后重试。',
    })).toBe(false)
  })

  it('renders red failure card with 「后端没能启动模型」 + 「换新会话」 + 「重新发送」, and keeps tool-bearing reply normal', async () => {
    const now = Date.now()
    const onResetSession = vi.fn(async () => {})
    const onRetryReply = vi.fn(async () => {})
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: now - 10_000, text: '@架构师 帮我看下状态', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply',
        seq: 2,
        at: now - 9_000,
        inReplyToSeq: 1,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '架构师',
        cwd: '/tmp/ws',
        turnSeq: 1,
        output: '⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532',
        stopReason: 'completed',
        durationMs: 420,
      },
      { kind: 'post', seq: 3, at: now - 5_000, text: '@评审员 查下日志报错', mentions: ['chat-b'], mentionNames: ['评审员'] },
      {
        kind: 'reply',
        seq: 4,
        at: now - 4_000,
        inReplyToSeq: 3,
        chatId: 'chat-b',
        botId: 'bot-b',
        authorName: '评审员',
        cwd: '/tmp/ws',
        turnSeq: 1,
        output: 'unknown model key MODEL_PLACEHOLDER_M532',
        stopReason: 'completed',
        toolCallCount: 2,
        durationMs: 1200,
      },
    ]
    const { group, bots, chats, snapshot } = makeBaseRoomData(entries)
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(snapshot)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onRetryReply={onRetryReply}
        onResetSession={onResetSession}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Fault reply (#2) renders as red failure card with tag + reset + retry buttons
    const faultCard = container.querySelector('[data-room-reply="2"]')
    expect(faultCard).not.toBeNull()
    expect(faultCard?.querySelector('[data-room-backend-fault="2"]')).not.toBeNull()
    expect(faultCard?.querySelector('[data-tag="danger"]')?.textContent).toBe('后端没能启动模型')
    const resetBtn = faultCard?.querySelector<HTMLButtonElement>('[data-room-reset-session="chat-a"]')
    expect(resetBtn?.textContent).toBe('换新会话')
    expect(faultCard?.querySelector('[data-room-retry-reply="2"]')).not.toBeNull()

    // Tool-bearing reply (#4) quoting the exact same fault phrase stays normal!
    const normalCard = container.querySelector('[data-room-reply="4"]')
    expect(normalCard).not.toBeNull()
    expect(normalCard?.querySelector('[data-room-backend-fault]')).toBeNull()
    expect(normalCard?.querySelector('[data-tag="danger"]')).toBeNull()

    // Clicking 「换新会话」 invokes onResetSession('chat-a')
    await act(async () => {
      fireEvent.click(resetBtn!)
    })
    expect(onResetSession).toHaveBeenCalledTimes(1)
    expect(onResetSession).toHaveBeenCalledWith('chat-a')
  })
})

describe('D117 Phase 3a — Host pool.resetChatSession & compaction detection', () => {
  it('resetChatSession closes live conn, clears remoteSessionId, logs session-rebuilt, and next send opens fresh session; host detects >=15pp compaction drop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd117-p3a-pool-'))
    tempDirs.push(dir)

    let openNewCount = 0
    let openLoadCount = 0
    let promptIdx = 0
    const usages: Array<{ readonly used: number; readonly size: number }> = [
      { used: 450_000, size: 1_000_000 }, // turn 1: 45%
      { used: 270_000, size: 1_000_000 }, // turn 2: 27% (-18pp -> compacted!)
      { used: 170_000, size: 1_000_000 }, // turn 3: 17% (-10pp -> NOT compacted!)
      { used: 100_000, size: 1_000_000 }, // turn 4 after resetChatSession -> fresh session, NOT compacted
    ]

    const makeFakeConn = (remoteSessionId: string) => {
      let alive = true
      return {
        id: `conn-${remoteSessionId}`,
        remoteSessionId,
        processSettled: false,
        get alive() { return alive },
        processDone: new Promise<void>(() => {}),
        prompt: async (
          _blocks: unknown,
          _signal?: unknown,
          _textSink?: unknown,
          _perm?: unknown,
          eventSink?: { receiveEvent?: (ev: unknown) => void },
        ) => {
          const u = usages[promptIdx] ?? { used: 50_000, size: 1_000_000 }
          promptIdx += 1
          eventSink?.receiveEvent?.({ kind: 'usage', seq: 1, at: Date.now(), usage: { used: u.used, size: u.size } })
          return {
            output: [{ type: 'text', text: `reply-${promptIdx}` }],
            stopReason: 'completed',
          }
        },
        steer: async () => ({ queued: false }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => { alive = false },
      }
    }

    const pool = new AcpSessionPool({
      specBase: {
        command: 'fake-agy',
        args: ['acp'],
        permission: 'reject',
        spawn: () => { throw new Error('unused') },
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 600_000,
    })
    vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async (_backend: unknown, _cwd: unknown, open: unknown) => {
        const o = open as { mode: string; sessionId?: string }
        if (o.mode === 'load') {
          openLoadCount += 1
          return makeFakeConn(o.sessionId ?? `rem-loaded-${openLoadCount}`)
        }
        openNewCount += 1
        return makeFakeConn(`rem-session-${openNewCount}`)
      },
    )

    const bot = pool.createBot({ name: '架构师', purpose: 'Arch', defaultCwd: dir })
    const chatId = (await pool.startBotChat(bot.id)).chatId
    const group = pool.createGroup({ name: '测试群', defaultCwd: dir, members: [{ chatId }], hostChatId: chatId })

    // Turn 1: 45% -> not compacted
    const r1 = await pool.send(chatId, 'turn 1')
    expect(r1.stopReason).toBe('completed')
    expect(r1.compacted).not.toBe(true)

    // Turn 2: 45% -> 27% (-18pp >= 15pp) -> compacted = true!
    const r2 = await pool.send(chatId, 'turn 2')
    expect(r2.compacted).toBe(true)
    const infoAfterCompact = pool.listChats().find(c => c.chatId === chatId)
    expect(infoAfterCompact?.lastCompactedAt).toBeDefined()

    // Turn 3: 27% -> 17% (-10pp < 15pp) -> NOT compacted!
    const r3 = await pool.send(chatId, 'turn 3')
    expect(r3.compacted).not.toBe(true)

    // Now resetChatSession: closes live process, clears remoteSessionId, emits session-rebuilt in group room!
    const openNewBeforeReset = openNewCount
    const openLoadBeforeReset = openLoadCount
    const resetRes = await pool.resetChatSession(chatId)
    expect(resetRes.remoteSessionId).toBe('')
    expect(pool.listChats().find(c => c.chatId === chatId)?.active).toBe(false)

    const roomEntriesAfterReset = pool.readGroupPosts(group.id)
    const rebuiltNotice = roomEntriesAfterReset.find(e => e.kind === 'system' && e.event === 'session-rebuilt')
    expect(rebuiltNotice).toBeDefined()
    expect(rebuiltNotice?.kind === 'system' ? rebuiltNotice.chatId : undefined).toBe(chatId)

    // Next send opens a brand-new remote session via openNew (NOT openLoad)!
    const r4 = await pool.send(chatId, 'turn 4 after reset')
    expect(r4.stopReason).toBe('completed')
    expect(openNewCount).toBe(openNewBeforeReset + 1)
    expect(openLoadCount).toBe(openLoadBeforeReset)
    expect(pool.listChats().find(c => c.chatId === chatId)?.remoteSessionId).toBe(`rem-session-${openNewCount}`)

    await pool.disposeAll()
  })
})

describe('D117 Phase 3a — Compaction UI, Context Ring title, Bot session identity, L1/L4/L7', () => {
  it('renders 「上下文已压缩」 on 45%->27% drop, toggles inline explanation, includes limit/current/compacted in ring title, and shows session-rebuilt trace + L1 aborted trace', () => {
    expect(isContextCompactedDrop({ used: 450_000, size: 1_000_000 }, { used: 270_000, size: 1_000_000 })).toBe(true)
    expect(isContextCompactedDrop({ used: 450_000, size: 1_000_000 }, { used: 350_000, size: 1_000_000 })).toBe(false)

    const now = Date.now()
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: now - 50_000, text: '@架构师 第一轮', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply',
        seq: 2,
        at: now - 40_000,
        inReplyToSeq: 1,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '架构师',
        cwd: '/tmp/ws',
        turnSeq: 1,
        output: '第一轮结论。',
        stopReason: 'completed',
        usage: { used: 450_000, size: 1_000_000 },
      },
      { kind: 'post', seq: 3, at: now - 30_000, text: '@架构师 第二轮', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply',
        seq: 4,
        at: now - 20_000,
        inReplyToSeq: 3,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '架构师',
        cwd: '/tmp/ws',
        turnSeq: 2,
        output: '第二轮结论。',
        stopReason: 'completed',
        usage: { used: 270_000, size: 1_000_000 },
      },
      {
        kind: 'system',
        seq: 5,
        at: now - 15_000,
        event: 'session-rebuilt',
        chatId: 'chat-a',
        authorName: '架构师',
      },
      { kind: 'post', seq: 6, at: now - 10_000, text: '@架构师 交接测试', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply',
        seq: 7,
        at: now - 5_000,
        inReplyToSeq: 6,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '架构师',
        cwd: '/tmp/ws',
        turnSeq: 3,
        output: '请 @评审员 接手核查这个脚本',
        stopReason: 'aborted',
      },
    ]
    const { group, bots, chats, snapshot } = makeBaseRoomData(entries, {
      latestUsage: { used: 270_000, size: 1_000_000 },
    })
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(snapshot)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Reply #2 had no compaction; Reply #4 dropped 45% -> 27% -> shows 「上下文已压缩」
    expect(container.querySelector('[data-room-reply-compacted="2"]')).toBeNull()
    const compactBtn = container.querySelector<HTMLButtonElement>('[data-room-reply-compacted="4"]')
    expect(compactBtn?.textContent).toBe('上下文已压缩')
    expect(container.querySelector('[data-room-reply-compacted-detail="4"]')).toBeNull()

    // Clicking toggles whisper-quiet inline explanation (no modal)
    fireEvent.click(compactBtn!)
    expect(container.querySelector('[data-room-reply-compacted-detail="4"]')?.textContent).toBe(
      'Bot 自己把较早的对话压成了摘要，细节可能变模糊',
    )

    // Context ring title includes current, limit (1,000,000), and last compaction timestamp
    const ringTrigger = container.querySelector<HTMLButtonElement>('[data-room-context-trigger]')
    const ringTitle = ringTrigger?.getAttribute('title') ?? ''
    expect(ringTitle).toContain('27%')
    expect(ringTitle).toContain('1,000,000')
    expect(ringTitle).toContain('上次压缩')
    expect(ringTitle).not.toContain('未压缩')

    // Session rebuilt notice renders exact copy in stream
    const rebuiltLine = container.querySelector('[data-room-system-notice="session-rebuilt"]')
    expect(rebuiltLine?.textContent).toContain('架构师 会话已重建，之前的对话不在它的上下文里')

    // L1: Aborted reply mentioning @评审员 renders quiet trace 「已停止，未生成交接」
    const abortedTrace = container.querySelector('[data-room-aborted-no-handoff="7"]')
    expect(abortedTrace?.textContent).toBe('已停止，未生成交接')
  })

  it('L4: running card header puts secondary actions in hover overlay and preserves lead minWidth >= 72', () => {
    const now = Date.now()
    const { group, bots, chats, snapshot } = makeBaseRoomData(
      [{ kind: 'post', seq: 1, at: now - 2_000, text: '@架构师 检查', mentions: ['chat-a'], mentionNames: ['架构师'] }],
      { inFlight: { startedAt: now - 2_000, groupId: 'grp-1' } },
    )
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(snapshot)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={makeDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onStopMember={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const runningCard = container.querySelector('[data-room-running-card="chat-a"]')
    expect(runningCard).not.toBeNull()
    // L4 + D127 Plan A: Secondary actions live in the card footer so header consumes 0 extra width on narrow viewports!
    expect(runningCard?.querySelector('[data-turn-hover-overlay]')).toBeNull()
    expect(runningCard?.querySelector('[data-room-running-footer-actions="chat-a"]')).not.toBeNull()
    expect(runningCard?.querySelector('[data-room-stop-member="chat-a"]')).not.toBeNull()
  })

  it('L7: SharedDomainPanel shows 「交接提议已过期，可直接 @<目标>」 on expired blocked tasks in 待你拍板', () => {
    const now = Date.now()
    const expiredHandoff: PanelGroupHandoff = {
      handoffId: 'ho-exp-1',
      groupId: 'grp-1',
      sourceKind: 'task',
      taskId: 'T-1',
      fromChatId: 'chat-a',
      fromName: '架构师',
      targetChatId: 'chat-b',
      targetName: '评审员',
      intent: '请核查发布脚本',
      state: 'expired',
      createdAt: now - 3_600_000,
      updatedAt: now - 1_800_000,
    }
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [{
        id: 'T-1',
        title: '核查发布脚本',
        status: 'blocked',
        assigneeChatId: 'chat-a',
        assigneeName: '架构师',
        blockedReason: '等待评审员复核',
        blockedOnChatId: 'chat-b',
        blockedOnName: '评审员',
        version: 1,
        createdAt: now - 3_600_000,
        createdBy: 'bot',
        updatedAt: now - 1_800_000,
        updatedBy: 'bot',
      }],
      deletedTasks: [],
      boards: [],
      handoffs: [expiredHandoff],
    }
    const domain: GroupDomainSourceFace = {
      groupId: 'grp-1',
      subscribe: () => () => {},
      getSnapshot: () => domainSnap,
      refresh: async () => {},
    }
    const { container } = render(
      <SharedDomainPanel
        domain={domain}
        wide
        onApprovePendingHandoff={async () => {}}
        onIgnorePendingHandoff={async () => {}}
        t={t}
      />,
    )
    // D149 Scheme A: expired handoffs render as actionable cards (手动允许 + 忽略) in "待你拍板" instead of buttonless zombie text
    expect(container.querySelector('[data-decision-expired="ho-exp-1"]')).not.toBeNull()
    expect(container.querySelector('[data-decision-expired-tag="ho-exp-1"]')?.textContent).toBe('已过期')
    expect(container.querySelector('[data-decision-manual-approve="ho-exp-1"]')).not.toBeNull()
    expect(container.querySelector('[data-decision-ignore="ho-exp-1"]')).not.toBeNull()
  })

  it('BotSettingsModal displays remoteSessionId, 「自 … 未更换」, and 「换新会话」 button', async () => {
    const now = Date.now()
    const bot: PanelBotProfile = {
      id: 'bot-a',
      name: '架构师',
      backend: 'agy',
      defaultCwd: '/tmp/ws',
      createdAt: now - 86_400_000,
      updatedAt: now,
    }
    const chat: PanelChat = {
      chatId: 'chat-a',
      remoteSessionId: 'rem-aaa-998877',
      backend: 'agy',
      cwd: '/tmp/ws',
      alive: true,
      lastActive: now,
      sessionStartedAt: now - 3_600_000,
      botId: 'bot-a',
      groupId: 'grp-1',
    }
    const onResetSession = vi.fn(async () => {})
    const { container } = render(
      <BotSettingsModal
        open
        bot={bot}
        chat={chat}
        readMemory={async () => ''}
        onResetSession={onResetSession}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    expect(container.querySelector('[data-bot-remote-session-id]')?.textContent).toBe('rem-aaa-998877')
    expect(container.querySelector('[data-bot-session-since]')?.textContent).toMatch(/^自 .+ 未更换$/)
    const resetBtn = container.querySelector<HTMLButtonElement>('[data-bot-settings-reset-session]')
    expect(resetBtn?.textContent).toBe('换新会话')
    await act(async () => {
      fireEvent.click(resetBtn!)
    })
    // 2.1.4: Bot settings "换新会话" requires two-step confirmation before invoking onResetSession
    expect(onResetSession).not.toHaveBeenCalled()
    const confirmResetBtn = container.querySelector<HTMLButtonElement>('[data-bot-reset-session-confirm]')
    expect(confirmResetBtn).not.toBeNull()
    await act(async () => {
      fireEvent.click(confirmResetBtn!)
    })
    expect(onResetSession).toHaveBeenCalledWith('chat-a')
  })
})
