// @vitest-environment jsdom
/**
 * D130 Appendix · Focus Direct Streaming Steer Alignment with DSH 0.3.0 (2.1.3, 6th commit):
 * - #3 Zero Remount on 0->1 Steer: Focus Direct running card ALWAYS mounts inside `[data-focus-segmented]`
 *      (0 steers = 1 segment), so the first steer NEVER remounts Segment 0 (`isSameNode === true`) and
 *      preserves any expanded tool disclosure inside Segment 0.
 * - #4 Instant Follow on Steer + Scroll-Up Unfollow: submitting a steer in Focus Direct triggers an
 *      instant jump to bottom (`scrollTop`, ZERO `behavior: 'smooth'`); once the user scrolls up
 *      (`followingTail === false`), subsequent post-steer streaming growth NEVER hijacks `scrollTop`.
 * - #2 Upper Segment Close: once a steer splits the turn and Segment 0 has no active `in_progress` tool,
 *      Segment 0 is marked closed (stops shimmer) and offers a 1-line fold toggle.
 * - #6 Segment Boundary Spacing: the first steer bubble following content carries `data-focus-steer-batch="start"`
 *      with generous top breathing room (>= 24px, aligned with DSH `batchStart`, zero divider/new color),
 *      while consecutive back-to-back steers stay tightly spaced (<= 10px).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div data-disclosure-row="" data-open={open ? 'true' : 'false'}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{title}</button>
      {open ? <div data-disclosure-body="">{children}</div> : null}
    </div>
  ),
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  TerminalBlock: ({ content }: { content: string }) => <pre data-terminal="">{content}</pre>,
  CodeBlock: ({ code }: { code: string }) => <pre data-code="">{code}</pre>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json="">{JSON.stringify(data)}</pre>,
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
  TextShimmer: ({ children, active }: { children?: ReactNode; active?: boolean }) => (
    <span data-shimmer={active === false ? 'off' : 'on'}>{children}</span>
  ),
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
      scrollToOffset: () => {},
      measure: () => {},
    }
  },
}))

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  FollowTurn,
  LiveFrame,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
} from '../src/client/face.ts'
import type { GroupRoomSourceFace } from '../src/client/workbench-source.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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

function makeRoomSource(entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap = { status: 'ready' as const, entries, latestSeq: entries.at(-1)?.seq ?? 0 }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
    loadEarlier: async () => {},
  }
}

function makeDetailSource(): DetailSource {
  const snap = { status: 'ready' as const, data: { chatId: 'chat-a', turns: [] } }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
    loadTurn: async () => undefined,
  } as unknown as DetailSource
}

function makeGroupAndMember(inFlight: PanelChat['inFlight']): {
  group: PanelGroupRecord
  bots: readonly PanelBotProfile[]
  chats: readonly PanelChat[]
} {
  const bot: PanelBotProfile = {
    id: 'bot-a',
    name: '构建师',
    purpose: '实现',
    defaultCwd: '/repo',
    createdAt: 1000,
    updatedAt: 1000,
  }
  const chat: PanelChat = {
    chatId: 'chat-a',
    remoteSessionId: 'rem-a',
    cwd: '/repo',
    active: true,
    lastActive: 2000,
    direct: true,
    botId: 'bot-a',
    groupId: 'grp-1',
    inFlight,
  }
  const group: PanelGroupRecord = {
    id: 'grp-1',
    name: '直聊流式组',
    defaultCwd: '/repo',
    hostChatId: 'chat-a',
    revision: 1,
    members: [{ chatId: 'chat-a' }],
    createdAt: 1000,
    updatedAt: 2000,
  }
  return { group, bots: [bot], chats: [chat] }
}

describe('D130 Appendix · Focus Direct Streaming Steer Alignment with DSH 0.3.0 (#3, #4, #2, #6)', () => {
  it('Mutations #3, #2, #6: 0->1 steer NEVER remounts Segment 0 (isSameNode + tool stays expanded); closed upper segment stops shimmer & folds; batchStart spacing applies', async () => {
    let emitFrame: ((view: LiveFrame) => void) | undefined
    const follow: FollowTurn = (_chatId, _startedAt, onView) => {
      emitFrame = onView
      return () => {}
    }

    const { group, bots, chats } = makeGroupAndMember({
      startedAt: 2000,
      prompt: '检查配置',
      inReplyToSeq: 1,
      groupId: 'grp-1',
    })
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 2000, author: 'user', text: '检查配置', mentions: ['chat-a'], direct: true },
    ]

    const { container } = render(
      <GroupRoomView
        group={group}
        bots={bots}
        chats={chats}
        source={makeRoomSource(entries)}
        sourceFor={() => makeDetailSource()}
        followTurn={follow}
        tabVisible
        focusChatId="chat-a"
        onPostMessage={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Emit initial live frame with 0 steers and 1 completed tool block
    act(() => {
      emitFrame?.({
        kind: 'snapshot',
        text: '',
        blocks: [
          {
            kind: 'tool',
            toolCallId: 'tool-1',
            startedAt: 2000,
            endedAt: 2100,
            title: '读取 package.json',
            toolKind: 'read',
            status: 'completed',
            content: [{ type: 'content', block: { type: 'text', text: 'UNIQUE_TOOL_PAYLOAD_KEEP_OPEN' } }],
          },
        ],
      })
    })

    // #3: Even with 0 steers, Focus Direct running card ALREADY renders inside `[data-focus-segmented]`!
    expect(container.querySelector('[data-focus-segmented]')).not.toBeNull()
    const seg0Before = container.querySelector('[data-focus-segment="0"]')
    expect(seg0Before).not.toBeNull()

    // Expand the tool row inside Segment 0 and verify its content is visible
    const toggleBtn = seg0Before!.querySelector<HTMLButtonElement>('[data-disclosure-toggle]')
    expect(toggleBtn).not.toBeNull()
    fireEvent.click(toggleBtn!)
    expect(seg0Before!.textContent).toContain('UNIQUE_TOOL_PAYLOAD_KEEP_OPEN')
    const toolToggleElBefore = toggleBtn!

    // Now emit 1st steer + post-steer thought (and a 2nd consecutive steer to test #6!)
    act(() => {
      emitFrame?.({
        kind: 'snapshot',
        text: '',
        blocks: [
          {
            kind: 'tool',
            toolCallId: 'tool-1',
            startedAt: 2000,
            endedAt: 2100,
            title: '读取 package.json',
            toolKind: 'read',
            status: 'completed',
            content: [{ type: 'content', block: { type: 'text', text: 'UNIQUE_TOOL_PAYLOAD_KEEP_OPEN' } }],
          },
          { kind: 'steer', text: '顺便查一下 tsconfig', at: 2500 },
          { kind: 'steer', text: '再核对一下构建脚本', at: 2600 },
          { kind: 'thought', text: '好的，接下来一起核对 tsconfig 与构建脚本' },
        ],
      })
    })

    // #3 Assertion: Segment 0 AND the tool toggle DOM node are IDENTICAL (`isSameNode === true`) and still expanded!
    const seg0After = container.querySelector('[data-focus-segment="0"]')
    expect(seg0After).not.toBeNull()
    expect(seg0Before!.isSameNode(seg0After!)).toBe(true)
    const toolToggleElAfter = seg0After!.querySelector<HTMLButtonElement>('[data-disclosure-toggle]')
    expect(toolToggleElAfter).not.toBeNull()
    expect(toolToggleElBefore.isSameNode(toolToggleElAfter!)).toBe(true)
    expect(seg0After!.textContent).toContain('UNIQUE_TOOL_PAYLOAD_KEEP_OPEN')

    // #2 Assertion: Segment 0 has no active tool -> marked closed (shimmer off) and has a 1-line fold toggle
    expect(seg0After!.hasAttribute('data-focus-segment-closed')).toBe(true)
    expect(seg0After!.querySelector('[data-shimmer="on"]')).toBeNull()
    const foldBtn = container.querySelector<HTMLButtonElement>('[data-focus-segment-fold="0"]')
    expect(foldBtn).not.toBeNull()
    fireEvent.click(foldBtn!)
    expect(seg0After!.hasAttribute('hidden')).toBe(true)
    // Re-expand preserves the same expanded tool node
    fireEvent.click(foldBtn!)
    expect(seg0After!.hasAttribute('hidden')).toBe(false)
    expect(seg0After!.textContent).toContain('UNIQUE_TOOL_PAYLOAD_KEEP_OPEN')

    // #6 Assertion: First steer bubble after content has `batch="start"` & top margin >= 24px;
    // second consecutive back-to-back steer has tight top margin <= 10px
    const steerWraps = Array.from(container.querySelectorAll<HTMLElement>('[data-focus-steer-wrap]'))
    expect(steerWraps).toHaveLength(2)
    expect(steerWraps[0]!.getAttribute('data-focus-steer-batch')).toBe('start')
    expect(Number.parseInt(steerWraps[0]!.style.marginTop, 10)).toBeGreaterThanOrEqual(24)
    expect(steerWraps[1]!.getAttribute('data-focus-steer-batch')).toBeNull()
    expect(Number.parseInt(steerWraps[1]!.style.marginTop, 10)).toBeLessThanOrEqual(10)
  })

  it('Mutation #4: submitting a steer in Focus Direct jumps scrollTop to bottom immediately (instant, zero smooth); scrolling up unfollows subsequent streaming growth', async () => {
    let emitFrame: ((view: LiveFrame) => void) | undefined
    const follow: FollowTurn = (_chatId, _startedAt, onView) => {
      emitFrame = onView
      return () => {}
    }
    const onSteerMember = vi.fn(async () => ({ steered: true }))
    const { group, bots, chats } = makeGroupAndMember({
      startedAt: 2000,
      prompt: '长任务',
      inReplyToSeq: 1,
      groupId: 'grp-1',
    })
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 2000, author: 'user', text: '长任务', mentions: ['chat-a'], direct: true },
    ]

    const { container } = render(
      <GroupRoomView
        group={group}
        bots={bots}
        chats={chats}
        source={makeRoomSource(entries)}
        sourceFor={() => makeDetailSource()}
        followTurn={follow}
        tabVisible
        focusChatId="chat-a"
        onSteerMember={onSteerMember}
        onPostMessage={async () => {}}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const scroller = container.querySelector<HTMLDivElement>('[data-room-stream]')?.parentElement as HTMLDivElement | null
    expect(scroller).not.toBeNull()

    let mockScrollHeight = 1400
    Object.defineProperty(scroller!, 'clientHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(scroller!, 'scrollHeight', { configurable: true, get: () => mockScrollHeight })
    const scrollToSpy = vi.fn()
    scroller!.scrollTo = scrollToSpy as unknown as typeof scroller.scrollTo

    // Start away from bottom (user was mid-scroll at 300)
    scroller!.scrollTop = 300
    fireEvent.scroll(scroller!)

    // Submit steer in Focus Direct composer
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    fireEvent.change(textarea, { target: { value: '顺便看下测试覆盖' } })
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Enter' })
    })
    expect(onSteerMember).toHaveBeenCalledWith('chat-a', '顺便看下测试覆盖')

    // #4 Part 1: Scroll jumped immediately to flush bottom (instant, ZERO `behavior: 'smooth'`)
    await waitFor(() => {
      expect(scroller!.scrollTop).toBeGreaterThanOrEqual(mockScrollHeight - 400 - 2)
    })
    for (const call of scrollToSpy.mock.calls) {
      const arg = call[0] as { behavior?: string } | undefined
      expect(arg?.behavior).not.toBe('smooth')
    }

    // While still following, post-steer live growth also keeps bottom flush
    mockScrollHeight = 1800
    act(() => {
      emitFrame?.({
        kind: 'snapshot',
        text: '继续输出中',
        blocks: [
          { kind: 'thought', text: '上段思考' },
          { kind: 'steer', text: '顺便看下测试覆盖', at: 2500 },
          { kind: 'text', text: '继续输出中' },
        ],
      })
    })
    await waitFor(() => {
      expect(scroller!.scrollTop).toBeGreaterThanOrEqual(mockScrollHeight - 400 - 2)
    })

    // #4 Part 2: User scrolls UP (`followingTail === false`) -> subsequent streaming growth MUST NOT hijack scrollTop!
    scroller!.scrollTop = 120
    fireEvent.scroll(scroller!)

    mockScrollHeight = 2400
    act(() => {
      emitFrame?.({
        kind: 'snapshot',
        text: '继续输出中，更多内容',
        blocks: [
          { kind: 'thought', text: '上段思考' },
          { kind: 'steer', text: '顺便看下测试覆盖', at: 2500 },
          { kind: 'text', text: '继续输出中，更多内容' },
        ],
      })
    })
    expect(scroller!.scrollTop).toBe(120)
  })
})
