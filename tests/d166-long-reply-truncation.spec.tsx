// @vitest-environment jsdom
/**
 * D166 · Long Bot Reply Full-Text Fidelity & Honest Truncation (2.1.11):
 * ① 12K reply through real TurnLog (with bulky earlier tools) + GroupRoomLog -> full text to the very end, ZERO "后文已省略".
 * ② Legacy/crowded log where `rawBlocks` last text block is truncated (`truncated: 'head'` at ~8.2K) while `finalText`/`output`
 *    is complete (12.4K) -> Group Room expanded, Focus Direct, and Copy ALL render/copy full 12.4K to the end with ZERO "后文已省略".
 * ③ Reply truly exceeding 32K (`OUTPUT_MAX_CHARS` / `GROUP_REPLY_OUTPUT_MAX_CHARS`) -> renders 32,768 chars WITH "后文已省略"
 *    (`[data-tail-omitted]`), and collapsed card `hasMore` + `totalChars` are accurate.
 * ④ Group Room expanded and Focus Direct produce identical full text & identical truncation state.
 * ⑤ 1.x `ChatDetail` (`ContinuousTurnRow`) renders full 12K without "后文已省略", and shows "后文已省略" when `outputTruncated: true`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  useClipboardCopy: (text: string) => ({ copied: false, onCopy: () => { void navigator.clipboard?.writeText(text) } }),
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

import { GROUP_REPLY_OUTPUT_MAX_CHARS, GroupRoomLog } from '../src/bot-group-store.ts'
import { OUTPUT_MAX_CHARS, RECORD_MAX_BYTES, TurnLog, type TurnRecord } from '../src/turn-log.ts'
import type { TurnBlock } from '../src/turn-events.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  FullEntry,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  PanelGroupReplyPost,
} from '../src/client/face.ts'

const tmpDirs: string[] = []
function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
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

function makeFixture() {
  const bot: PanelBotProfile = {
    id: 'bot-arch',
    name: '主设计架构师',
    purpose: '架构设计',
    backend: 'default',
    defaultCwd: '/repo',
    createdAt: 100,
    updatedAt: 100,
  }
  const chat: PanelChat = {
    chatId: 'chat-arch',
    botId: 'bot-arch',
    cwd: '/repo',
    label: '主设计架构师',
    backend: 'default',
    direct: true,
    active: true,
    turnCount: 1,
    lastActive: 500,
  }
  const group: PanelGroupRecord = {
    id: 'grp-toolhub',
    name: 'Toolhub 专题',
    defaultCwd: '/repo',
    createdAt: 100,
    updatedAt: 500,
    revision: 1,
    hostChatId: 'chat-arch',
    members: [{ chatId: 'chat-arch' }],
  }
  return { bot, chat, group }
}

function makeLongReply(targetChars: number, tailMarker: string): string {
  const intro = '第一段核心结论：复用现有 ToolSearch + CallDynamicTool 双入口完成首期落地。\n\n'
  const mid = '## 详细方案\n\n- 入口 2：演进 CallDynamicTool，入口增加 **ToolHive 式三层隔离** 与按需加载。\n'
  const fillerUnit = '架构约束与接口细化说明-0123456789-abcdefghij-'
  const remaining = Math.max(0, targetChars - Array.from(intro).length - Array.from(mid).length - Array.from(tailMarker).length)
  const filler = fillerUnit.repeat(Math.ceil(remaining / fillerUnit.length)).slice(0, remaining)
  return `${intro}${mid}${filler}${tailMarker}`
}

function makeSources(reply: PanelGroupReplyPost, fullTurn: FullEntry) {
  const entries: PanelGroupRoomEntry[] = [
    { kind: 'post', seq: 1, at: 100, author: 'user', text: '@主设计架构师 输出完整详设', mentions: ['chat-arch'], mentionNames: ['主设计架构师'] },
    reply,
  ]
  const roomSnap = { status: 'ready' as const, fetchedAt: 500, entries, handoffs: [] }
  const roomSource: GroupRoomSourceFace = {
    getSnapshot: () => roomSnap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
  }
  const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 500, total: 1, entries: [] }
  const detailSource: DetailSource = {
    getSnapshot: () => detailSnap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => fullTurn,
  }
  return { roomSource, detailSource }
}

describe('D166 · Long Bot Reply Full-Text Fidelity & Honest Truncation', () => {
  it('mutation ① (storage + UI): 12.4K reply after bulky tool outputs stays UNTRUNCATED in TurnLog (within 128 KiB) and renders to the very end with ZERO "后文已省略"', async () => {
    const dir = makeTmpDir('d166-storage-')
    const turnLog = new TurnLog(dir)
    const tailMarker = '\n\nEND_MARKER_12456_COMPLETE'
    const reply12k = makeLongReply(12_456, tailMarker)
    const bulkyTools: TurnBlock[] = Array.from({ length: 8 }, (_, idx) => ({
      kind: 'tool',
      toolCallId: `tool-${idx}`,
      status: 'completed',
      startedAt: 10 + idx,
      endedAt: 20 + idx,
      title: `Read spec-${idx}.md`,
      rawOutput: 'r'.repeat(16 * 1024),
    }))
    const seq = turnLog.append('chat-arch', {
      kind: 'turn',
      startedAt: 100,
      at: 200,
      message: '输出完整详设',
      output: reply12k,
      stopReason: 'completed',
      freshSession: false,
      blocks: [...bulkyTools, { kind: 'text', text: reply12k }],
    })
    expect(seq).toBe(1)
    const rawLine = readFileSync(join(dir, 'chat-arch.jsonl'), 'utf8').trimEnd()
    expect(Buffer.byteLength(rawLine)).toBeLessThanOrEqual(RECORD_MAX_BYTES)
    const stored = turnLog.read('chat-arch')[0] as TurnRecord
    const lastBlock = stored.blocks?.at(-1)
    expect(lastBlock?.kind).toBe('text')
    if (lastBlock?.kind === 'text') {
      expect(lastBlock.truncated).toBeUndefined()
      expect(lastBlock.text).toBe(reply12k)
      expect(lastBlock.text).toContain('END_MARKER_12456_COMPLETE')
    }
    expect(stored.outputTruncated).toBeUndefined()

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = {
      kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 1,
      output: stored.output, stopReason: 'completed', toolCallCount: bulkyTools.length,
    }
    const { roomSource, detailSource } = makeSources(replyEntry, {
      seq: 1, kind: 'turn', message: stored.message, output: stored.output,
      blocks: stored.blocks, blocksTruncated: stored.blocksTruncated, blocksOmitted: stored.blocksOmitted,
    })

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
    const card = container.querySelector('[data-room-reply="2"]')!
    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => {
      expect(card.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    expect(card.textContent).toContain('END_MARKER_12456_COMPLETE')
    expect(card.querySelector('[data-tail-omitted]')).toBeNull()
    expect(card.textContent).not.toContain('后文已省略')
  })

  it('mutations ② & ④: legacy/crowded log with truncated last text block (8,262 chars) + complete finalText/output (12,456 chars) hydrates to IDENTICAL full text in Group Room expanded, Focus Direct, and Copy with ZERO "后文已省略"', async () => {
    const tailMarker = '\n\nHYDRATED_TAIL_TOOLHIVE_END'
    const introText = 'STAGE_A_INTERMEDIATE: 先读完竞品文档。'
    const fullFinalText = makeLongReply(12_456, tailMarker)
    const cutBlockText = Array.from(fullFinalText).slice(0, 8_262).join('')
    const fullOutput = `${introText}\n\n${fullFinalText}`

    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = {
      kind: 'reply', seq: 53, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 53,
      output: fullOutput,
      finalText: fullFinalText,
      stopReason: 'completed',
      toolCallCount: 1,
    }
    const truncatedTurnEntry: FullEntry = {
      seq: 53,
      kind: 'turn',
      message: '输出完整详设',
      output: fullOutput,
      blocksTruncated: true,
      blocks: [
        { kind: 'text', text: introText },
        { kind: 'tool', toolCallId: 't-1', status: 'completed', title: 'Read toolhive.md', startedAt: 110, endedAt: 120 },
        { kind: 'text', text: cutBlockText, truncated: 'head' },
      ],
    }

    // View A: Group Room expanded
    const sourcesA = makeSources(replyEntry, truncatedTurnEntry)
    const viewGroup = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesA.roomSource}
        sourceFor={() => sourcesA.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const groupCard = viewGroup.container.querySelector('[data-room-reply="53"]')!
    fireEvent.click(groupCard.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => {
      expect(groupCard.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    const groupMdNodes = Array.from(groupCard.querySelectorAll('[data-md]')).map(el => el.textContent ?? '')
    expect(groupMdNodes.at(-1)).toBe(fullFinalText)
    expect(groupCard.textContent).toContain('HYDRATED_TAIL_TOOLHIVE_END')
    expect(groupCard.querySelector('[data-tail-omitted]')).toBeNull()
    expect(groupCard.textContent).not.toContain('后文已省略')

    // Copy button MUST copy the full 12,456-char finalText, NOT the 8,262-char truncated block!
    fireEvent.click(groupCard.querySelector<HTMLButtonElement>('[data-room-reply-copy="53"]')!)
    expect(writeText).toHaveBeenCalledWith(fullFinalText)
    viewGroup.unmount()

    // View B: Focus Direct (must match Group Room expanded text 1:1!)
    const sourcesB = makeSources(replyEntry, truncatedTurnEntry)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesB.roomSource}
        sourceFor={() => sourcesB.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="53"]')!
    await waitFor(() => {
      expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    const focusMdNodes = Array.from(focusCard.querySelectorAll('[data-md]')).map(el => el.textContent ?? '')
    expect(focusMdNodes).toEqual(groupMdNodes)
    expect(focusCard.textContent).toContain('HYDRATED_TAIL_TOOLHIVE_END')
    expect(focusCard.querySelector('[data-tail-omitted]')).toBeNull()
    expect(focusCard.textContent).not.toContain('后文已省略')
    viewFocus.unmount()
  })

  it('mutation ③: reply truly exceeding 32K (`outputTruncated` + `finalTextTruncated`) shows "后文已省略" in BOTH Group Room & Focus Direct, with accurate `hasMore` & `totalChars`', async () => {
    const dir = makeTmpDir('d166-over32k-')
    const roomLog = new GroupRoomLog(dir)
    const hugeReply = makeLongReply(OUTPUT_MAX_CHARS + 3_500, '\n\nBEYOND_32K_CUT_OFF')
    const persisted = roomLog.append('grp-toolhub', {
      kind: 'reply',
      at: 200,
      inReplyToSeq: 1,
      chatId: 'chat-arch',
      botId: 'bot-arch',
      authorName: '主设计架构师',
      cwd: '/repo',
      turnSeq: 1,
      output: hugeReply,
      finalText: hugeReply,
      stopReason: 'completed',
      toolCallCount: 1,
    }) as PanelGroupReplyPost
    expect(persisted.outputTruncated).toBe(true)
    expect(persisted.finalTextTruncated).toBe(true)
    // `clipChars` keeps `GROUP_REPLY_OUTPUT_MAX_CHARS` code points plus trailing `…`.
    expect(persisted.output.endsWith('…')).toBe(true)
    expect(Array.from(persisted.output)).toHaveLength(GROUP_REPLY_OUTPUT_MAX_CHARS + 1)
    expect(Array.from(persisted.finalText!)).toHaveLength(GROUP_REPLY_OUTPUT_MAX_CHARS + 1)

    // Verify reload from disk preserves both truncation flags.
    const reloaded = new GroupRoomLog(dir).read('grp-toolhub').find(e => e.kind === 'reply')
    expect(reloaded?.kind === 'reply' && reloaded.outputTruncated).toBe(true)
    expect(reloaded?.kind === 'reply' && reloaded.finalTextTruncated).toBe(true)

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = {
      ...persisted,
      seq: 2,
    }
    const truncatedTurnEntry: FullEntry = {
      seq: 1,
      kind: 'turn',
      message: '超长回复',
      output: persisted.output,
      outputTruncated: true,
      blocksTruncated: true,
      blocks: [
        { kind: 'tool', toolCallId: 't-big', status: 'completed', title: 'Read huge.md', startedAt: 100, endedAt: 110 },
        { kind: 'text', text: Array.from(persisted.output).slice(0, 8_000).join(''), truncated: 'head' },
      ],
    }

    // Collapsed card checks `hasMore` & `totalChars` (32,768), then expanded checks full 32,768 + "后文已省略".
    const sourcesA = makeSources(replyEntry, truncatedTurnEntry)
    const viewGroup = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesA.roomSource}
        sourceFor={() => sourcesA.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const card = viewGroup.container.querySelector('[data-room-reply="2"]')!
    const expectedTotalChars = Array.from(persisted.output.trim()).length
    const summaryEl = card.querySelector('[data-room-reply-summary]')!
    expect(summaryEl.hasAttribute('data-room-reply-has-more')).toBe(true)
    expect(summaryEl.getAttribute('title')).toContain(String(expectedTotalChars))

    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => {
      expect(card.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    const groupFullMd = card.querySelector('[data-md]')!.textContent ?? ''
    expect(Array.from(groupFullMd)).toHaveLength(GROUP_REPLY_OUTPUT_MAX_CHARS + 1)
    expect(card.querySelector('[data-tail-omitted]')?.textContent).toBe('后文已省略')
    viewGroup.unmount()

    // Focus Direct must show identical 32,768 chars AND "后文已省略".
    const sourcesB = makeSources(replyEntry, truncatedTurnEntry)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesB.roomSource}
        sourceFor={() => sourcesB.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="2"]')!
    await waitFor(() => {
      expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    const focusFullMd = focusCard.querySelector('[data-md]')!.textContent ?? ''
    expect(focusFullMd).toBe(groupFullMd)
    expect(focusCard.querySelector('[data-tail-omitted]')?.textContent).toBe('后文已省略')
    viewFocus.unmount()
  })

  it('mutation ⑤: 1.x ChatDetail renders full 12K output with ZERO "后文已省略" even when blocks were truncated, and shows "后文已省略" when `outputTruncated: true`', async () => {
    const { chat } = makeFixture()
    const reply12k = makeLongReply(12_456, '\n\nCHAT_DETAIL_12K_END')
    const reply32k = makeLongReply(OUTPUT_MAX_CHARS, '\n\nCHAT_DETAIL_32K_CAP')

    const fullEntries: Record<number, FullEntry> = {
      1: {
        seq: 1,
        kind: 'turn',
        message: '长回复12K',
        output: reply12k,
        blocksTruncated: true,
        blocks: [
          { kind: 'tool', toolCallId: 't1', status: 'completed', title: 'Read a.ts', startedAt: 100, endedAt: 110 },
          { kind: 'text', text: Array.from(reply12k).slice(0, 8_200).join(''), truncated: 'head' },
        ],
      },
      2: {
        seq: 2,
        kind: 'turn',
        message: '超长回复32K',
        output: reply32k,
        outputTruncated: true,
        blocksTruncated: true,
        blocks: [
          { kind: 'tool', toolCallId: 't2', status: 'completed', title: 'Read b.ts', startedAt: 200, endedAt: 210 },
          { kind: 'text', text: Array.from(reply32k).slice(0, 8_200).join(''), truncated: 'head' },
        ],
      },
    }

    const detailSnap: DetailSnapshot = {
      status: 'ready',
      fetchedAt: 500,
      total: 2,
      entries: [
        {
          seq: 1, kind: 'turn', startedAt: 100, at: 150,
          message: '长回复12K', output: reply12k.slice(0, 400),
          messageMore: false, outputMore: true, outputLines: 20,
          stopReason: 'completed', freshSession: false, blockCount: 2,
        },
        {
          seq: 2, kind: 'turn', startedAt: 200, at: 250,
          message: '超长回复32K', output: reply32k.slice(0, 400),
          messageMore: false, outputMore: true, outputLines: 50,
          stopReason: 'completed', freshSession: false, blockCount: 2,
        },
      ],
    }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async (seq: number) => fullEntries[seq],
    }

    const { container } = render(
      <ChatDetailBody
        chatId={chat.chatId}
        chat={chat}
        source={detailSource}
        tabVisible
        t={t}
      />,
    )

    // Turn 1 (12K, NOT outputTruncated): click load-full -> full text to CHAT_DETAIL_12K_END, ZERO "后文已省略"!
    const row1 = container.querySelector('[data-turn-row="1"]')!
    const loadBtn1 = row1.querySelector<HTMLButtonElement>('[data-turn-load-full-output]')
    if (loadBtn1 !== null) fireEvent.click(loadBtn1)
    await waitFor(() => {
      expect(row1.textContent).toContain('CHAT_DETAIL_12K_END')
    })
    expect(row1.querySelector('[data-tail-omitted]')).toBeNull()
    expect(row1.textContent).not.toContain('后文已省略')

    // Turn 2 (>32K, outputTruncated: true): auto-loaded (latest turn) -> renders full 32K AND shows "后文已省略"!
    const row2 = container.querySelector('[data-turn-row="2"]')!
    await waitFor(() => {
      expect(row2.textContent).toContain('CHAT_DETAIL_32K_CAP')
      expect(row2.querySelector('[data-tail-omitted]')?.textContent).toBe('后文已省略')
    })
  })

  it('single-text-block reply without `entry.finalText` (pool.ts omits finalText when equal to output) still hydrates truncated 8.2K block to full 12.4K `entry.output` in BOTH Group Room & Focus Direct with ZERO "后文已省略"', async () => {
    const full12k = makeLongReply(12_456, '\n\nSINGLE_BLOCK_NO_FINALTEXT_END')
    const cut8k = Array.from(full12k).slice(0, 8_262).join('')
    const { bot, chat, group } = makeFixture()
    // Note: `finalText` intentionally omitted (matches `pool.ts:2854` when single text block === output)
    const replyEntry: PanelGroupReplyPost = {
      kind: 'reply', seq: 53, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 53,
      output: full12k, stopReason: 'completed', toolCallCount: 4,
    }
    const turnEntry: FullEntry = {
      seq: 53, kind: 'turn', message: '详设', output: full12k, blocksTruncated: true,
      blocks: [
        { kind: 'tool', toolCallId: 't-1', status: 'completed', title: 'Read toolhive.md', startedAt: 100, endedAt: 110 },
        { kind: 'text', text: cut8k, truncated: 'head' },
      ],
    }

    const sourcesA = makeSources(replyEntry, turnEntry)
    const viewGroup = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesA.roomSource}
        sourceFor={() => sourcesA.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const card = viewGroup.container.querySelector('[data-room-reply="53"]')!
    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => { expect(card.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(card.textContent).toContain('SINGLE_BLOCK_NO_FINALTEXT_END')
    expect(card.querySelector('[data-tail-omitted]')).toBeNull()
    const groupText = card.querySelector('[data-md]')!.textContent ?? ''
    viewGroup.unmount()

    const sourcesB = makeSources(replyEntry, turnEntry)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesB.roomSource}
        sourceFor={() => sourcesB.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="53"]')!
    await waitFor(() => { expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(focusCard.querySelector('[data-md]')!.textContent).toBe(groupText)
    expect(focusCard.querySelector('[data-tail-omitted]')).toBeNull()
    viewFocus.unmount()
  })
})
