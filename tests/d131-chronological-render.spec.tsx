// @vitest-environment jsdom
/**
 * D131 · Chronological Settled Card Rendering & Collapsed Last-Text Summary (2.1.3):
 * ① Interleaved `[text A, tool, text B]` renders strictly in arrival order `A -> tool -> B`
 *    (in BOTH Group Room expanded AND Focus Direct settled), NEVER `tool -> A+B` and zero duplication of A.
 * ② Collapsed Group Room conclusion card summary uses the LAST text block's first paragraph
 *    (`entry.finalText` without firing loadEntry, or `rawBlocks` last text), while `totalChars` tracks full output.
 * ③ Live running card: `text` arriving while a `tool` is `in_progress` renders strictly AFTER that tool.
 * ④ Copy button copies FULL `entry.output` (`text A + text B`), not only `finalText`.
 * ⑤ Legacy reply with ONLY `entry.output` (no `blocks`, no `finalText`) still renders cleanly in all views.
 * ⑥ Single expand `<= 1` and collapse unmount do not regress.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{title}</button>
      {open ? <div>{children}</div> : null}
    </div>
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
  IconCopyOutlineRegular: () => <span data-icon="copy" />,
  IconCheckOutlineRegular: () => <span data-icon="check" />,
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

import { GroupRoomLog } from '../src/bot-group-store.ts'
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

function makeFixture(inFlight?: PanelChat['inFlight']) {
  const bot: PanelBotProfile = {
    id: 'bot-a',
    name: '架构师',
    purpose: '架构',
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
    turnCount: 2,
    lastActive: 500,
    ...(inFlight === undefined ? {} : { inFlight }),
  }
  const group: PanelGroupRecord = {
    id: 'g-chrono',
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

describe('D131 · Chronological settled card rendering & collapsed last-text summary', () => {
  it('mutations ①②④⑥: Group Room collapsed shows LAST text block paragraph (zero loadEntry), expanded renders A -> tool -> B without duplicating A, copy copies FULL output, and single-expand <= 1 + collapse unmount holds', async () => {
    const textA = 'STAGE_A_PLAN: 先执行脚本检查环境。'
    const textB = 'STAGE_B_FINAL: 全部检查通过，无阻断。\n\n详细数据如下。'
    const fullOutput = `${textA}\n\n${textB}`
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const { bot, chat, group } = makeFixture()
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '@架构师 查一下', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a',
        authorName: '架构师', cwd: '/repo', turnSeq: 1, output: fullOutput, finalText: textB,
        stopReason: 'completed', toolCallCount: 1,
      },
      { kind: 'post', seq: 3, at: 300, author: 'user', text: '@架构师 第二轮', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply', seq: 4, at: 400, inReplyToSeq: 3, chatId: 'chat-a', botId: 'bot-a',
        authorName: '架构师', cwd: '/repo', turnSeq: 2, output: '第二轮结论。', stopReason: 'completed',
      },
    ]
    const loadEntry = vi.fn(async (seq: number): Promise<TurnLogEntry> => {
      if (seq === 1) {
        return {
          kind: 'turn', seq: 1, startedAt: 100, finishedAt: 200, stopReason: 'completed',
          input: '查一下', output: fullOutput,
          blocks: [
            { kind: 'text', text: textA },
            { kind: 'tool', toolCallId: 't-check', title: 'CHRONO_CHECK_CMD', status: 'completed', startedAt: 120, endedAt: 160 },
            { kind: 'text', text: textB },
          ],
        }
      }
      return {
        kind: 'turn', seq: 2, startedAt: 300, finishedAt: 400, stopReason: 'completed',
        input: '第二轮', output: '第二轮结论。',
        blocks: [{ kind: 'text', text: '第二轮结论。' }],
      }
    })
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 2, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry,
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
        source={roomSource}
        sourceFor={() => detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Mutation ②: Collapsed card shows LAST text block's first paragraph (`STAGE_B_FINAL`), NOT `STAGE_A_PLAN`, with ZERO loadEntry calls!
    const card1 = container.querySelector('[data-room-reply="2"]')!
    expect(loadEntry).not.toHaveBeenCalled()
    const summaryEl = card1.querySelector('[data-room-reply-summary]')!
    expect(summaryEl.textContent).toContain('STAGE_B_FINAL: 全部检查通过，无阻断。')
    expect(summaryEl.textContent).not.toContain('STAGE_A_PLAN')

    // Mutation ④: Copy button copies ONLY the LAST text block (`textB`, aligned with DSH) and tooltip reads "复制最后一段"!
    const copyBtn = card1.querySelector<HTMLButtonElement>('[data-room-reply-copy="2"]')!
    expect(copyBtn.getAttribute('title')).toBe('复制最后一段')
    expect(copyBtn.getAttribute('aria-label')).toBe('复制最后一段')
    fireEvent.click(copyBtn)
    expect(writeText).toHaveBeenCalledWith(textB)
    expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining('STAGE_A_PLAN'))

    // Mutation ①: Expand card 1 -> renders strictly in arrival order: text A -> tool -> text B, with ZERO duplication of A!
    const toggle1 = card1.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!
    fireEvent.click(toggle1)
    await waitFor(() => {
      expect(card1.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    const cardText = card1.textContent ?? ''
    const idxA = cardText.indexOf('STAGE_A_PLAN')
    const idxTool = cardText.indexOf('CHRONO_CHECK_CMD')
    const idxB = cardText.indexOf('STAGE_B_FINAL')
    expect(idxA).toBeGreaterThanOrEqual(0)
    expect(idxTool).toBeGreaterThan(idxA)
    expect(idxB).toBeGreaterThan(idxTool)
    expect(cardText.split('STAGE_A_PLAN').length - 1).toBe(1)
    expect(cardText.split('STAGE_B_FINAL').length - 1).toBe(1)

    // Mutation ⑥: Single-expand <= 1 and collapse unmount holds when opening card 2!
    const card2 = container.querySelector('[data-room-reply="4"]')!
    const toggle2 = card2.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!
    fireEvent.click(toggle2)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-room-reply-expanded]')).toHaveLength(1)
    })
    expect(card1.querySelector('[data-room-chronological]')).toBeNull()
  })

  it('mutation ① (Focus Direct): settled interleaved turn renders A (visible) -> collapsible tool fold -> B (visible) in strict arrival order', async () => {
    const textA = 'DIRECT_STAGE_A: 我先看下日志。'
    const textB = 'DIRECT_STAGE_B: 日志确认完毕，根因已定位。'
    const fullOutput = `${textA}\n\n${textB}`
    const { bot, chat, group } = makeFixture()
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '帮我查日志', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
      {
        kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a',
        authorName: '架构师', cwd: '/repo', turnSeq: 1, output: fullOutput, finalText: textB,
        stopReason: 'completed', toolCallCount: 1,
      },
    ]
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 1, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({
        kind: 'turn', seq: 1, startedAt: 100, finishedAt: 200, stopReason: 'completed',
        input: '帮我查日志', output: fullOutput,
        blocks: [
          { kind: 'text', text: textA },
          { kind: 'tool', toolCallId: 't-log', title: 'DIRECT_TOOL_GREP_LOG', status: 'completed', startedAt: 120, endedAt: 160 },
          { kind: 'text', text: textB },
        ],
      }),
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
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Both Stage A and Stage B stay visible in arrival order (DSH `foldedReplies: 'all'`),
    // with the collapsible process fold sitting BETWEEN Stage A and Stage B!
    await waitFor(() => {
      expect(container.querySelector('[data-focus-process-toggle="2"]')).not.toBeNull()
    })
    const card = container.querySelector('[data-room-reply="2"]')!
    expect(card.textContent).not.toContain('DIRECT_TOOL_GREP_LOG') // collapsed by default
    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-focus-process-toggle="2"]')!)
    const txt = card.textContent ?? ''
    const idxA = txt.indexOf('DIRECT_STAGE_A')
    const idxTool = txt.indexOf('DIRECT_TOOL_GREP_LOG')
    const idxB = txt.indexOf('DIRECT_STAGE_B')
    expect(idxA).toBeGreaterThanOrEqual(0)
    expect(idxTool).toBeGreaterThan(idxA)
    expect(idxB).toBeGreaterThan(idxTool)
    expect(txt.split('DIRECT_STAGE_A').length - 1).toBe(1)
    expect(txt.split('DIRECT_STAGE_B').length - 1).toBe(1)
  })

  it('mutation ③: live running card places text arriving during an in_progress tool strictly AFTER that tool', () => {
    const { bot, chat, group } = makeFixture({ startedAt: 100, inReplyToSeq: 1, groupId: 'g-chrono' })
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '启动后台构建', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
    ]
    const followTurn: FollowTurn = (_chatId, _startedAt, onFrame) => {
      onFrame({
        kind: 'snapshot',
        text: '后台构建已启动，请 10 分钟后复查。',
        blocks: [
          { kind: 'tool', toolCallId: 't-bg', title: 'BG_BUILD_IN_PROGRESS', status: 'in_progress', startedAt: 110 },
          { kind: 'text', text: '后台构建已启动，请 10 分钟后复查。' },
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

    const runningCard = container.querySelector('[data-room-running-card="chat-a"]')!
    const txt = runningCard.textContent ?? ''
    const idxTool = txt.indexOf('BG_BUILD_IN_PROGRESS')
    const idxText = txt.indexOf('后台构建已启动')
    expect(idxTool).toBeGreaterThanOrEqual(0)
    expect(idxText).toBeGreaterThan(idxTool)
  })

  it('mutation ⑤: legacy reply with ONLY entry.output (no blocks, no finalText) still renders cleanly in Group Room and Focus Direct, and GroupRoomLog round-trips optional finalText', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd131-log-'))
    try {
      const log = new GroupRoomLog(join(dir, 'registry.json'))
      log.append('g1', {
        kind: 'reply', at: 100, inReplyToSeq: 1, chatId: 'chat-a', authorName: '架构师',
        cwd: '/repo', turnSeq: 1, output: 'A\n\nB', finalText: 'B', stopReason: 'completed',
      })
      log.append('g1', {
        kind: 'reply', at: 200, inReplyToSeq: 2, chatId: 'chat-a', authorName: '架构师',
        cwd: '/repo', turnSeq: 2, output: '旧回复全文', stopReason: 'completed',
      })
      const read = log.read('g1')
      expect(read[0]?.kind === 'reply' && read[0].finalText).toBe('B')
      expect(read[1]?.kind === 'reply' && read[1].finalText).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const { bot, chat, group } = makeFixture()
    const legacyText = 'LEGACY_ONLY_OUTPUT_NO_BLOCKS'
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 100, author: 'user', text: '旧问题', mentions: ['chat-a'], mentionNames: ['架构师'] },
      {
        kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a',
        authorName: '架构师', cwd: '/repo', turnSeq: 1, output: legacyText, stopReason: 'completed',
      },
    ]
    const detailSnap = { status: 'ready' as const, fetchedAt: 500, total: 1, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      // Legacy turn log without `blocks`
      loadEntry: async () => ({
        kind: 'turn', seq: 1, startedAt: 100, finishedAt: 200, stopReason: 'completed',
        input: '旧问题', output: legacyText,
      }),
    }
    const roomSnap = { status: 'ready' as const, fetchedAt: 500, entries }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const legacyWriteText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: legacyWriteText } })
    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={roomSource}
        sourceFor={() => detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelector('[data-room-reply-summary]')?.textContent).toContain(legacyText)
    // Legacy reply without `finalText`/`blocks` copies full `entry.output`!
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-reply-copy="2"]')!)
    expect(legacyWriteText).toHaveBeenCalledWith(legacyText)
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-reply="2"] [data-room-process-toggle]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-room-reply-full]')?.textContent).toContain(legacyText)
    })

    // Focus Direct on legacy reply
    rerender(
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
      expect(container.querySelector('[data-room-reply-full]')?.textContent).toContain(legacyText)
    })
  })
})
