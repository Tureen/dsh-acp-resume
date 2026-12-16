// @vitest-environment jsdom
/**
 * D130 D1 · Focus Direct Single-Turn Segmented Steer Rendering (2.1.3):
 * 1. Live running turn in Focus Direct: pre-steer blocks stay ABOVE the steer bubble;
 *    post-steer thoughts/tools/replies grow BELOW the steer bubble.
 * 2. In-progress tool block present when steer arrives remains in Segment 0 ABOVE the steer
 *    bubble (never cut or duplicated), while new steps append BELOW the steer bubble.
 * 3. After settling, Focus Direct keeps segmented presentation aligned with DSH
 *    `hasInterleavedInput` (Segment 0 process fold + optional stage text -> Steer bubble ->
 *    Segment 1 process fold + final body always expanded), with ZERO hoisted duplicate steer post.
 * 4. Historical review (fresh mount in Focus Direct) loads `TurnLogEntry.blocks` and preserves
 *    the exact segmented layout.
 * 5. Pure `buildOrderedRoomFlowItems` in Focus Direct attaches `steeredPosts` to the turn item
 *    without hoisting them above the turn; protocol/pool/turn-log stay 100% untouched.
 * 6. Row keys (`${postSeq}:${chatId}`) remain stable across running -> steered -> settled.
 */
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
  Menu: ({ anchor }: { anchor?: ReactNode }) => <div>{anchor}</div>,
  MenuItemButton: ({ children, onSelect }: { children?: ReactNode; onSelect: () => void }) => (
    <button type="button" onClick={onSelect}>{children}</button>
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
  languageForPath: () => undefined,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconFullscreenOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconTerminalOutlineRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconToolOutlineRegular: () => <span />,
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

import { buildOrderedRoomFlowItems, type FlowMemberLike } from '../src/client/room-flow-order.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  TurnLogEntry,
} from '../src/client/face.ts'
import type { FollowTurn, LiveView } from '../src/client/live-source.ts'

afterEach(() => {
  cleanup()
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeBaseFixture(inFlight?: PanelChat['inFlight']) {
  const bot: PanelBotProfile = {
    id: 'bot-a',
    name: '架构师',
    purpose: '架构设计',
    backend: 'default',
    defaultCwd: '/repo',
    createdAt: 100,
    updatedAt: 100,
  }
  const chat: PanelChat = {
    chatId: 'chat-a',
    botId: 'bot-a',
    cwd: '/repo',
    label: '架构师',
    backend: 'default',
    direct: true,
    live: true,
    busy: inFlight !== undefined,
    turnCount: 1,
    lastActive: 500,
    ...(inFlight === undefined ? {} : { inFlight }),
  }
  const group: PanelGroupRecord = {
    id: 'g-focus',
    name: '研发组',
    defaultCwd: '/repo',
    createdAt: 100,
    updatedAt: 500,
    revision: 1,
    hostChatId: 'chat-a',
    members: [{ chatId: 'chat-a', displayName: '架构师' }],
  }
  return { bot, chat, group }
}

describe('D130 D1 · Focus Direct single-turn steer segmentation', () => {
  it('mutations ⑤ & ⑥: buildOrderedRoomFlowItems in Focus Direct attaches steeredPosts to the turn item without hoisting and keeps stable row keys across running -> steered -> settled', () => {
    const mRunning: FlowMemberLike = {
      chatId: 'chat-a',
      botId: 'bot-a',
      name: '架构师',
      chat: makeBaseFixture({ startedAt: 100, inReplyToSeq: 1, groupId: 'g-focus' }).chat,
    }
    const mSettled: FlowMemberLike = {
      chatId: 'chat-a',
      botId: 'bot-a',
      name: '架构师',
      chat: makeBaseFixture().chat,
    }
    const post1: PanelGroupRoomEntry = {
      kind: 'post', seq: 1, at: 100, author: 'user', text: '分析方案 A', mentions: ['chat-a'], direct: true,
    }
    const steer2: PanelGroupRoomEntry = {
      kind: 'post', seq: 2, at: 200, author: 'user', text: '改用方案 B', mentions: ['chat-a'], steered: true, direct: true,
    }
    const reply3: PanelGroupRoomEntry = {
      kind: 'reply', seq: 3, at: 400, inReplyToSeq: 1, chatId: 'chat-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '方案 B 已完成。', stopReason: 'completed',
    }

    const beforeSteer = buildOrderedRoomFlowItems({
      scopedEntries: [post1],
      membersByChatId: new Map([['chat-a', mRunning]]),
      connectingMembers: [],
      roomRunningMembers: [mRunning],
      focusedMember: mRunning,
    })
    expect(beforeSteer.map(i => `${i.kind}:${i.key}`)).toEqual(['post:post:1', 'running:1:chat-a'])

    // Steered while running: NO separate hoisted `post:2` above `running:1:chat-a`; same row key `1:chat-a` carries `steeredPosts`!
    const whileSteered = buildOrderedRoomFlowItems({
      scopedEntries: [post1, steer2],
      membersByChatId: new Map([['chat-a', mRunning]]),
      connectingMembers: [],
      roomRunningMembers: [mRunning],
      focusedMember: mRunning,
    })
    expect(whileSteered.map(i => `${i.kind}:${i.key}`)).toEqual(['post:post:1', 'running:1:chat-a'])
    const runningItem = whileSteered[1]
    expect(runningItem?.kind === 'running' && runningItem.steeredPosts?.map(p => p.seq)).toEqual([2])

    // Settled: STILL no hoisted `post:2` above `reply:1:chat-a`; exact same row key `1:chat-a` carries `steeredPosts`!
    const afterSettle = buildOrderedRoomFlowItems({
      scopedEntries: [post1, steer2, reply3],
      membersByChatId: new Map([['chat-a', mSettled]]),
      connectingMembers: [],
      roomRunningMembers: [],
      focusedMember: mSettled,
    })
    expect(afterSettle.map(i => `${i.kind}:${i.key}`)).toEqual(['post:post:1', 'reply:1:chat-a'])
    const replyItem = afterSettle[1]
    expect(replyItem?.kind === 'reply' && replyItem.steeredPosts?.map(p => p.seq)).toEqual([2])
  })

  it('mutations ① & ②: live Focus Direct running turn renders in-progress tool in Segment 0 ABOVE steer bubble (not cut/duplicated) and grows new thoughts/replies BELOW steer bubble', () => {
    const steerText = '改用方案 B 继续'
    const { bot, chat, group } = makeBaseFixture({ startedAt: 100, inReplyToSeq: 1, groupId: 'g-focus' })
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '先跑全量分析', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
      { kind: 'post', seq: 2, at: 200, author: 'user', text: steerText, mentions: ['chat-a'], mentionNames: ['架构师'], steered: true, direct: true },
    ]
    let emitFrame: ((f: LiveView) => void) | undefined
    const followTurn: FollowTurn = (_chatId, _startedAt, onFrame) => {
      emitFrame = onFrame
      onFrame({
        kind: 'snapshot',
        text: '已收到插话，开始按方案 B 输出',
        blocks: [
          { kind: 'thought', text: 'PRE_STEER_THOUGHT_SEG0', startedAt: 110, finishedAt: 140 },
          // Mutation ②: tool still in_progress when steer arrived -> stays intact in Segment 0!
          { kind: 'tool', id: 'tool-seg0', title: 'IN_PROGRESS_TOOL_SEG0', status: 'in_progress', startedAt: 150 },
          { kind: 'steer', text: steerText, at: 200 },
          { kind: 'thought', text: 'POST_STEER_THOUGHT_SEG1', startedAt: 220 },
          { kind: 'text', text: 'POST_STEER_REPLY_SEG1' },
        ],
        truncated: false,
      })
      return () => {}
    }
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 0, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }
    const roomSnap = { status: 'ready' as const, fetchedAt: 500, entries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        focusChatId="chat-a"
        source={roomSource}
        sourceFor={() => detailSource}
        followTurn={followTurn}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Steer bubble rendered ONCE inline inside Focus Direct (NOT hoisted as a separate post:2 above the card!)
    expect(container.querySelectorAll('[data-room-post="2"]')).toHaveLength(0)
    const steerBubbles = container.querySelectorAll('[data-focus-steer-bubble]')
    expect(steerBubbles).toHaveLength(1)
    expect(steerBubbles[0]!.textContent).toContain(steerText)

    // Segment 0 contains the in-progress tool (once, not cut or duplicated) and appears BEFORE steer bubble;
    // Segment 1 contains post-steer thought & text and appears AFTER steer bubble!
    const seg0 = container.querySelector('[data-focus-segment="0"]')
    const seg1 = container.querySelector('[data-focus-segment="1"]')
    expect(seg0).not.toBeNull()
    expect(seg1).not.toBeNull()
    expect(seg0!.textContent).toContain('IN_PROGRESS_TOOL_SEG0')
    expect(seg1!.textContent).toContain('POST_STEER_REPLY_SEG1')
    expect(seg1!.textContent).not.toContain('IN_PROGRESS_TOOL_SEG0')
    expect((container.textContent ?? '').split('IN_PROGRESS_TOOL_SEG0').length - 1).toBe(1)

    // DOM document order: seg0 < steerBubble < seg1
    expect(seg0!.compareDocumentPosition(steerBubbles[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(steerBubbles[0]!.compareDocumentPosition(seg1!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)

    // When the in-progress tool completes in-place and new post-steer tool arrives, seg0 updates in-place & seg1 grows below!
    act(() => {
      emitFrame?.({
        kind: 'snapshot',
        text: 'POST_STEER_REPLY_SEG1 补充验证通过',
        blocks: [
          { kind: 'thought', text: 'PRE_STEER_THOUGHT_SEG0', startedAt: 110, finishedAt: 140 },
          { kind: 'tool', id: 'tool-seg0', title: 'IN_PROGRESS_TOOL_SEG0', status: 'completed', startedAt: 150, finishedAt: 260 },
          { kind: 'steer', text: steerText, at: 200 },
          { kind: 'thought', text: 'POST_STEER_THOUGHT_SEG1', startedAt: 220, finishedAt: 280 },
          { kind: 'tool', id: 'tool-seg1', title: 'POST_STEER_TOOL_SEG1', status: 'completed', startedAt: 290, finishedAt: 320 },
          { kind: 'text', text: 'POST_STEER_REPLY_SEG1 补充验证通过' },
        ],
        truncated: false,
      })
    })
    expect(container.querySelector('[data-focus-segment="0"]')!.textContent).toContain('IN_PROGRESS_TOOL_SEG0')
    expect(container.querySelector('[data-focus-segment="1"]')!.textContent).toContain('POST_STEER_TOOL_SEG1')
    expect((container.textContent ?? '').split('IN_PROGRESS_TOOL_SEG0').length - 1).toBe(1)
  })

  it('mutations ③ & ④: settled & historical review in Focus Direct preserves segmented presentation with independently collapsible process per segment and body always expanded', async () => {
    const steerText = '请直接输出迁移清单'
    const { bot, chat, group } = makeBaseFixture()
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '检查旧接口', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
      { kind: 'post', seq: 2, at: 200, author: 'user', text: steerText, mentions: ['chat-a'], mentionNames: ['架构师'], steered: true, direct: true },
      { kind: 'reply', seq: 3, at: 400, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '阶段一已扫完。迁移清单如下：1. 改接口 A。', stopReason: 'completed' },
    ]
    const persistedTurn: TurnLogEntry = {
      kind: 'turn',
      seq: 1,
      startedAt: 100,
      finishedAt: 400,
      stopReason: 'completed',
      input: '检查旧接口',
      output: '阶段一已扫完。迁移清单如下：1. 改接口 A。',
      blocks: [
        { kind: 'thought', text: 'SEG0_THOUGHT', startedAt: 110, finishedAt: 130 },
        { kind: 'tool', id: 't0', title: 'SEG0_SCAN_TOOL', status: 'completed', startedAt: 140, finishedAt: 180 },
        { kind: 'text', text: '阶段一已扫完。' },
        { kind: 'steer', text: steerText, at: 200 },
        { kind: 'tool', id: 't1', title: 'SEG1_LIST_TOOL', status: 'completed', startedAt: 220, finishedAt: 300 },
        { kind: 'text', text: '迁移清单如下：1. 改接口 A。' },
      ],
    }
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 1, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => persistedTurn,
    }
    const roomSnap = { status: 'ready' as const, fetchedAt: 500, entries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    // Historical review: fresh mount in Focus Direct loads TurnLogEntry.blocks automatically
    const { container } = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        focusChatId="chat-a"
        source={roomSource}
        sourceFor={() => detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-focus-segmented]')).not.toBeNull()
    })

    // Zero hoisted steer post above the reply card; exactly ONE inline steer bubble between Segment 0 and Segment 1
    expect(container.querySelectorAll('[data-room-post="2"]')).toHaveLength(0)
    const steerBubbles = container.querySelectorAll('[data-focus-steer-bubble]')
    expect(steerBubbles).toHaveLength(1)
    expect(steerBubbles[0]!.textContent).toContain(steerText)

    const seg0 = container.querySelector('[data-focus-segment="0"]')!
    const seg1 = container.querySelector('[data-focus-segment="1"]')!
    expect(seg0).not.toBeNull()
    expect(seg1).not.toBeNull()

    // Strict DOM order: Segment 0 -> Steer Bubble -> Segment 1
    expect(seg0.compareDocumentPosition(steerBubbles[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(steerBubbles[0]!.compareDocumentPosition(seg1) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)

    // Stage body in Segment 0 and final body in Segment 1 are BOTH expanded by default (no duplication!)
    expect(seg0.textContent).toContain('阶段一已扫完。')
    expect(seg1.textContent).toContain('迁移清单如下：1. 改接口 A。')
    expect((container.textContent ?? '').split('阶段一已扫完。').length - 1).toBe(1)

    // Each segment's process area starts folded to 1 line and toggles independently!
    expect(seg0.textContent).not.toContain('SEG0_SCAN_TOOL')
    expect(seg1.textContent).not.toContain('SEG1_LIST_TOOL')
    const seg0Toggle = seg0.querySelector<HTMLButtonElement>('[data-focus-segment-process-toggle="0"]')!
    const seg1Toggle = seg1.querySelector<HTMLButtonElement>('[data-focus-segment-process-toggle="1"]')!
    expect(seg0Toggle).not.toBeNull()
    expect(seg1Toggle).not.toBeNull()

    fireEvent.click(seg0Toggle)
    expect(seg0.textContent).toContain('SEG0_SCAN_TOOL')
    expect(seg1.textContent).not.toContain('SEG1_LIST_TOOL')

    fireEvent.click(seg1Toggle)
    expect(seg1.textContent).toContain('SEG1_LIST_TOOL')
  })
})
