// @vitest-environment jsdom
/**
 * D130 G1 · Group Room Steer-Tail Placement & Card Migration (2.1.3):
 * 1. Steer post (`steered: true`) lands chronologically at stream tail (never hoisted to old post);
 *    ONLY the steered running card moves directly below the steer post with its stable turn key.
 * 2. Settled sibling B's card stays under its original post untouched.
 * 3. Other unsteered running card C stays under its own post untouched.
 * 4. When steered Bot A settles, its final reply card STAYS directly below the steer post
 *    (same stable key `1:chat-a`, never jumping back to original post #1).
 * 5. Zero placeholder is left under original post #1 where A moved away from.
 * 6. Stream steer bubble and running/expanded card content NEVER duplicate the steer message.
 * 7. Handoff-woken Bot steered mid-turn moves under steer post, preserves `handoffFromName`,
 *    and keeps the synthetic handoff post suppressed (no leftover placeholder bubble).
 * 8. Multiple consecutive steers place the Bot under the LATEST steer post.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
import type { FollowTurn } from '../src/client/live-source.ts'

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

function mkMember(chatId: string, name: string, inFlight?: PanelChat['inFlight']): FlowMemberLike {
  return {
    chatId,
    botId: `bot-${chatId}`,
    name,
    chat: {
      chatId,
      cwd: '/repo',
      label: name,
      backend: 'default',
      botId: `bot-${chatId}`,
      direct: true,
      live: true,
      busy: inFlight !== undefined,
      turnCount: 1,
      lastActive: 1000,
      ...(inFlight === undefined ? {} : { inFlight }),
    },
  }
}

describe('D130 G1 · Group Room steer-tail placement & selective card migration', () => {
  it('mutations ①②③④⑤: moves ONLY steered running card A under tail steer post, keeps settled B & unsteered running C in place, stays under steer post after A settles, and leaves zero placeholder under original post', () => {
    const mARunning = mkMember('chat-a', '架构师', { startedAt: 100, inReplyToSeq: 1 })
    const mBSettled = mkMember('chat-b', '评审员')
    const mCRunning = mkMember('chat-c', '测试员', { startedAt: 200, inReplyToSeq: 3 })
    const membersMap = new Map<string, FlowMemberLike>([
      ['chat-a', mARunning],
      ['chat-b', mBSettled],
      ['chat-c', mCRunning],
    ])

    // Before steer: Post #1 (@A @B) -> B settled, A running; Post #3 (@C) -> C running
    const beforeEntries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '@架构师 @评审员 启动评审', mentions: ['chat-a', 'chat-b'], mentionNames: ['架构师', '评审员'] },
      { kind: 'reply', seq: 2, at: 150, inReplyToSeq: 1, chatId: 'chat-b', authorName: '评审员', cwd: '/repo', turnSeq: 1, output: 'B 已完成评审。', stopReason: 'completed' },
      { kind: 'post', seq: 3, at: 200, author: 'user', text: '@测试员 跑回归', mentions: ['chat-c'], mentionNames: ['测试员'] },
    ]
    const before = buildOrderedRoomFlowItems({
      scopedEntries: beforeEntries,
      membersByChatId: membersMap,
      connectingMembers: [],
      roomRunningMembers: [mARunning, mCRunning],
    })
    expect(before.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'running:1:chat-a',
      'reply:1:chat-b',
      'post:post:3',
      'running:3:chat-c',
    ])

    // Mutations ①②③⑤: User steers A at Post #4 -> Post #4 lands at stream tail; ONLY A moves below Post #4;
    // B remains directly under Post #1, C remains directly under Post #3, zero placeholder under Post #1.
    const steeredEntries: PanelGroupRoomEntry[] = [
      ...beforeEntries,
      { kind: 'post', seq: 4, at: 300, author: 'user', text: '@架构师 改成方案 B', mentions: ['chat-a'], mentionNames: ['架构师'], steered: true },
    ]
    const afterSteer = buildOrderedRoomFlowItems({
      scopedEntries: steeredEntries,
      membersByChatId: membersMap,
      connectingMembers: [],
      roomRunningMembers: [mARunning, mCRunning],
    })
    expect(afterSteer.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'reply:1:chat-b',   // ② B untouched under Post #1, ⑤ zero placeholder for A
      'post:post:3',
      'running:3:chat-c', // ③ C untouched under Post #3
      'post:post:4',      // ① Steer post at stream tail
      'running:1:chat-a', // ① ONLY A moved below steer post, keeping stable key `1:chat-a`
    ])

    // Mutation ④: A settles (`seq: 5, inReplyToSeq: 1`) -> final reply STAYS below steer post #4
    // with the EXACT SAME stable key `1:chat-a` (never jumps back to Post #1!).
    const mASettled = mkMember('chat-a', '架构师')
    const settledMap = new Map<string, FlowMemberLike>([
      ['chat-a', mASettled],
      ['chat-b', mBSettled],
      ['chat-c', mCRunning],
    ])
    const settledEntries: PanelGroupRoomEntry[] = [
      ...steeredEntries,
      { kind: 'reply', seq: 5, at: 400, inReplyToSeq: 1, chatId: 'chat-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '已按方案 B 完成。', stopReason: 'completed' },
    ]
    const afterSettle = buildOrderedRoomFlowItems({
      scopedEntries: settledEntries,
      membersByChatId: settledMap,
      connectingMembers: [],
      roomRunningMembers: [mCRunning],
    })
    expect(afterSettle.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'reply:1:chat-b',   // ② B still untouched
      'post:post:3',
      'running:3:chat-c', // ③ C still untouched
      'post:post:4',      // Steer post stays in place
      'reply:1:chat-a',   // ④ A's settled reply stays below steer post with identical stable key `1:chat-a`
    ])
  })

  it('multiple steers with intervening posts move running and settled card under the LATEST steer post without hoisting earlier steers', () => {
    const mA = mkMember('chat-a', '架构师', { startedAt: 100, inReplyToSeq: 1 })
    const mC = mkMember('chat-c', '测试员')
    const membersMap = new Map<string, FlowMemberLike>([
      ['chat-a', mA],
      ['chat-c', mC],
    ])
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '@架构师 初始任务', mentions: ['chat-a'] },
      { kind: 'post', seq: 2, at: 150, author: 'user', text: '@测试员 顺手查一下', mentions: ['chat-c'] },
      { kind: 'reply', seq: 3, at: 180, inReplyToSeq: 2, chatId: 'chat-c', authorName: '测试员', cwd: '/repo', turnSeq: 1, output: 'C 查完了', stopReason: 'completed' },
      { kind: 'post', seq: 4, at: 200, author: 'user', text: '@架构师 第一次插话', mentions: ['chat-a'], steered: true },
      { kind: 'post', seq: 5, at: 300, author: 'user', text: '@架构师 第二次插话', mentions: ['chat-a'], steered: true },
    ]
    const running = buildOrderedRoomFlowItems({
      scopedEntries: entries,
      membersByChatId: membersMap,
      connectingMembers: [],
      roomRunningMembers: [mA],
    })
    expect(running.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'post:post:2',
      'reply:2:chat-c',
      'post:post:4',
      'post:post:5',
      'running:1:chat-a',
    ])

    const settled = buildOrderedRoomFlowItems({
      scopedEntries: [
        ...entries,
        { kind: 'reply', seq: 6, at: 400, inReplyToSeq: 1, chatId: 'chat-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '融合两次插话完成。', stopReason: 'completed' },
      ],
      membersByChatId: new Map([['chat-a', mkMember('chat-a', '架构师')], ['chat-c', mC]]),
      connectingMembers: [],
      roomRunningMembers: [],
    })
    expect(settled.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'post:post:2',
      'reply:2:chat-c',
      'post:post:4',
      'post:post:5',
      'reply:1:chat-a',
    ])
  })

  it('handoff + steer combo with intervening post: moves B under tail steer post, preserves handoffFromName, and keeps synthetic handoff post suppressed', () => {
    const mA = mkMember('chat-a', '架构师')
    const mBRunning = mkMember('chat-b', '构建师', { startedAt: 300, inReplyToSeq: 3, handoffFromName: '架构师' })
    const mC = mkMember('chat-c', '测试员')
    const membersMap = new Map<string, FlowMemberLike>([
      ['chat-a', mA],
      ['chat-b', mBRunning],
      ['chat-c', mC],
    ])
    const baseEntries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '@架构师 出方案', mentions: ['chat-a'] },
      { kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '请 @构建师 接手', stopReason: 'completed' },
      { kind: 'post', seq: 3, at: 300, author: 'user', text: '交接给构建师', mentions: ['chat-b'], handoff: { sourceReplySeq: 2, targetChatId: 'chat-b', approvedAt: 300, by: 'user', fromName: '架构师' } },
      { kind: 'post', seq: 4, at: 320, author: 'user', text: '@测试员 准备环境', mentions: ['chat-c'] },
      { kind: 'reply', seq: 5, at: 340, inReplyToSeq: 4, chatId: 'chat-c', authorName: '测试员', cwd: '/repo', turnSeq: 1, output: '环境就绪', stopReason: 'completed' },
      { kind: 'post', seq: 6, at: 350, author: 'user', text: '@构建师 补一个边界用例', mentions: ['chat-b'], steered: true },
    ]
    const whileRunning = buildOrderedRoomFlowItems({
      scopedEntries: baseEntries,
      membersByChatId: membersMap,
      connectingMembers: [],
      roomRunningMembers: [mBRunning],
    })
    // Synthetic handoff post:3 stays suppressed; steer post:6 is at tail; running B sits under post:6 with handoffFromName='架构师'.
    expect(whileRunning.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'reply:1:chat-a',
      'post:post:4',
      'reply:4:chat-c',
      'post:post:6',
      'running:3:chat-b',
    ])
    const runningB = whileRunning.find(i => i.kind === 'running')
    expect(runningB?.kind === 'running' && runningB.handoffFromName).toBe('架构师')

    const settled = buildOrderedRoomFlowItems({
      scopedEntries: [
        ...baseEntries,
        { kind: 'reply', seq: 7, at: 450, inReplyToSeq: 3, chatId: 'chat-b', authorName: '构建师', cwd: '/repo', turnSeq: 1, output: '边界用例已补。', stopReason: 'completed', handoff: { sourceReplySeq: 2, targetChatId: 'chat-b', approvedAt: 300, by: 'user', fromName: '架构师' } },
      ],
      membersByChatId: new Map([['chat-a', mA], ['chat-b', mkMember('chat-b', '构建师')], ['chat-c', mC]]),
      connectingMembers: [],
      roomRunningMembers: [],
    })
    expect(settled.map(i => `${i.kind}:${i.key}`)).toEqual([
      'post:post:1',
      'reply:1:chat-a',
      'post:post:4',
      'reply:4:chat-c',
      'post:post:6',
      'reply:3:chat-b',
    ])
    const settledB = settled.find(i => i.kind === 'reply' && i.entry.seq === 7)
    expect(settledB?.kind === 'reply' && settledB.handoffFromName).toBe('架构师')
  })

  it('mutation ⑥: rendered GroupRoomView places steer bubble at tail, moves steered card below it, and NEVER duplicates SteerRow inside running or expanded settled cards', async () => {
    const steerText = 'UNIQUE_STEER_PROMPT_G1_7741'
    const botA: PanelBotProfile = { id: 'bot-a', name: '架构师', purpose: '架构', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 }
    const botB: PanelBotProfile = { id: 'bot-b', name: '评审员', purpose: '评审', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 }
    const chatARunning: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      cwd: '/repo',
      label: '架构师',
      backend: 'default',
      direct: true,
      live: true,
      busy: true,
      turnCount: 1,
      lastActive: 500,
      inFlight: { startedAt: 100, inReplyToSeq: 1, groupId: 'g1' },
    }
    const chatBSettled: PanelChat = {
      chatId: 'chat-b',
      botId: 'bot-b',
      cwd: '/repo',
      label: '评审员',
      backend: 'default',
      direct: true,
      live: true,
      busy: false,
      turnCount: 1,
      lastActive: 200,
    }
    const group: PanelGroupRecord = {
      id: 'g1',
      name: '研发组',
      defaultCwd: '/repo',
      createdAt: 100,
      updatedAt: 500,
      revision: 1,
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '架构师' },
        { chatId: 'chat-b', displayName: '评审员' },
      ],
    }
    const runningEntries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '初始问题', mentions: ['chat-a', 'chat-b'], mentionNames: ['架构师', '评审员'] },
      { kind: 'reply', seq: 2, at: 150, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-b', authorName: '评审员', cwd: '/repo', turnSeq: 1, output: 'B 已回完', stopReason: 'completed' },
      { kind: 'post', seq: 3, at: 200, author: 'user', text: steerText, mentions: ['chat-a'], mentionNames: ['架构师'], steered: true },
    ]
    const followTurn: FollowTurn = (_chatId, _startedAt, onFrame) => {
      onFrame({
        kind: 'snapshot',
        text: '正在按插话方向推进',
        blocks: [
          { kind: 'thought', text: '先查一下', startedAt: 110, finishedAt: 150 },
          { kind: 'steer', text: steerText, at: 200 },
          { kind: 'thought', text: '收到插话后调整方向', startedAt: 210 },
        ],
        truncated: false,
      })
      return () => {}
    }
    const turnLogEntry: TurnLogEntry = {
      kind: 'turn',
      seq: 1,
      startedAt: 100,
      finishedAt: 400,
      stopReason: 'completed',
      input: '初始问题',
      output: '最终结论',
      blocks: [
        { kind: 'thought', text: '先查一下', startedAt: 110, finishedAt: 150 },
        { kind: 'steer', text: steerText, at: 200 },
        { kind: 'tool', id: 't-post-steer', title: '核对插话改动', status: 'completed', startedAt: 210, finishedAt: 350 },
        { kind: 'text', text: '最终结论' },
      ],
    }
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 1, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => turnLogEntry,
    }
    const runningSnap = { status: 'ready' as const, fetchedAt: 500, entries: runningEntries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => runningSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        chats={[chatARunning, chatBSettled]}
        bots={[botA, botB]}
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

    // Verify rendered DOM order: Post #1 -> Reply B -> Steer Post #3 -> Running A
    const orderedNodes = Array.from(container.querySelectorAll('[data-room-post], [data-room-card-key]')).map(el =>
      el.getAttribute('data-room-post') !== null
        ? `post:${el.getAttribute('data-room-post')}`
        : `card:${el.getAttribute('data-room-card-key')}`,
    )
    expect(orderedNodes).toEqual([
      'post:1',
      'card:1:chat-b',
      'post:3',
      'card:1:chat-a',
    ])

    // While running in Group Room: steer text appears ONCE (user post bubble) and NO data-block="steer" inside card
    expect(container.querySelectorAll('[data-block="steer"]')).toHaveLength(0)
    expect((container.textContent ?? '').split(steerText).length - 1).toBe(1)

    // After settling & expanding the settled reply card in Group Room: STILL below Post #3 & appears ONCE!
    const settledEntries: PanelGroupRoomEntry[] = [
      ...runningEntries,
      { kind: 'reply', seq: 4, at: 400, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '最终结论', stopReason: 'completed' },
    ]
    const settledSnap = { status: 'ready' as const, fetchedAt: 600, entries: settledEntries }
    const settledSource: GroupRoomSourceFace = {
      getSnapshot: () => settledSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    rerender(
      <GroupRoomView
        group={group}
        chats={[{ ...chatARunning, busy: false, inFlight: undefined }, chatBSettled]}
        bots={[botA, botB]}
        source={settledSource}
        sourceFor={() => detailSource}
        followTurn={followTurn}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const settledNodes = Array.from(container.querySelectorAll('[data-room-post], [data-room-card-key]')).map(el =>
      el.getAttribute('data-room-post') !== null
        ? `post:${el.getAttribute('data-room-post')}`
        : `card:${el.getAttribute('data-room-card-key')}`,
    )
    expect(settledNodes).toEqual([
      'post:1',
      'card:1:chat-b',
      'post:3',
      'card:1:chat-a',
    ])

    const replyCard = container.querySelector('[data-room-card-key="1:chat-a"]')
    expect(replyCard).not.toBeNull()
    const expandBtn = replyCard!.querySelector<HTMLButtonElement>('[data-room-process-toggle]')
    expect(expandBtn).not.toBeNull()
    fireEvent.click(expandBtn!)
    await waitFor(() => {
      expect(container.textContent).toContain('核对插话改动')
    })
    expect(container.querySelectorAll('[data-block="steer"]')).toHaveLength(0)
    expect((container.textContent ?? '').split(steerText).length - 1).toBe(1)
  })
})
