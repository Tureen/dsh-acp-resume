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
import { GroupRoomView, hydrateChronologicalBlocks, resolveAuthoritativeFinalReply, splitChronologicalRuns } from '../src/client/GroupRoomView.tsx'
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
  it('mutation ① (12K reply across all 3 views): 12.4K reply after bulky tool outputs keeps ALL tools listed per D75 (within 128 KiB) and renders full text to the very end in Group Room, Focus Direct, and 1.x ChatDetail with ZERO "后文已省略"', async () => {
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
    const storedTools = (stored.blocks ?? []).filter(b => b.kind === 'tool')
    expect(storedTools).toHaveLength(bulkyTools.length)
    expect(stored.blocksOmitted?.dropped ?? 0).toBe(0)
    expect(stored.output).toBe(reply12k)
    expect(stored.outputTruncated).toBeUndefined()

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = {
      kind: 'reply', seq: 2, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 1,
      output: stored.output, stopReason: 'completed', toolCallCount: bulkyTools.length,
    }
    const fullTurn: FullEntry = {
      seq: 1, kind: 'turn', message: stored.message, output: stored.output,
      blocks: stored.blocks, blocksTruncated: stored.blocksTruncated, blocksOmitted: stored.blocksOmitted,
    }
    const { roomSource, detailSource } = makeSources(replyEntry, fullTurn)

    // 1) Group Room expanded
    const viewGroup = render(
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
    const card = viewGroup.container.querySelector('[data-room-reply="2"]')!
    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => {
      expect(card.querySelector('[data-room-chronological]')).not.toBeNull()
    })
    expect(card.textContent).toContain('END_MARKER_12456_COMPLETE')
    expect(card.querySelector('[data-tail-omitted]')).toBeNull()
    expect(card.textContent).not.toContain('后文已省略')
    viewGroup.unmount()

    // 2) Focus Direct
    const sourcesFocus = makeSources(replyEntry, fullTurn)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesFocus.roomSource}
        sourceFor={() => sourcesFocus.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="2"]')!
    await waitFor(() => { expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(focusCard.textContent).toContain('END_MARKER_12456_COMPLETE')
    expect(focusCard.querySelector('[data-tail-omitted]')).toBeNull()
    expect(focusCard.textContent).not.toContain('后文已省略')
    viewFocus.unmount()

    // 3) 1.x ChatDetail
    const detailSnap12k: DetailSnapshot = {
      status: 'ready', fetchedAt: 500, total: 1,
      entries: [{
        seq: 1, kind: 'turn', startedAt: 100, at: 200,
        message: stored.message, output: stored.output.slice(0, 400),
        messageMore: false, outputMore: true, outputLines: 20,
        stopReason: 'completed', freshSession: false, blockCount: stored.blocks?.length ?? 0,
      }],
    }
    const viewDetail = render(
      <ChatDetailBody
        chatId={chat.chatId}
        chat={chat}
        source={{
          getSnapshot: () => detailSnap12k,
          subscribe: () => () => {},
          refresh: async () => {},
          loadMore: async () => {},
          loadEntry: async () => fullTurn,
        }}
        tabVisible
        t={t}
      />,
    )
    const detailRow = viewDetail.container.querySelector('[data-turn-row="1"]')!
    await waitFor(() => { expect(detailRow.textContent).toContain('END_MARKER_12456_COMPLETE') })
    expect(detailRow.querySelector('[data-tail-omitted]')).toBeNull()
    expect(detailRow.textContent).not.toContain('后文已省略')
    viewDetail.unmount()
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
    const roomLog = new GroupRoomLog(join(dir, 'registry.json'))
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
    const reloaded = new GroupRoomLog(join(dir, 'registry.json')).read('grp-toolhub').find(e => e.kind === 'reply')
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

  it('D167 cliff guard ① (MUST fail RED with 48 KiB reserve): 27K pure CJK reply + 3 intermediate prose blocks + 25 tools preserves ALL 25 tools & ALL 3 intermediate prose blocks on disk and renders full text to the end in Group Room & Focus Direct', async () => {
    const dir = makeTmpDir('d167-cliff-27k-')
    const turnLog = new TurnLog(dir)
    const roomLog = new GroupRoomLog(join(dir, 'registry.json'))

    // 3 intermediate CJK prose blocks (~1,500 chars each = 4,500 CJK chars) + 23,000 CJK final text = ~27,500 pure CJK chars (> 80 KiB UTF-8!)
    const mid1 = `中间正文一：${'甲'.repeat(1_490)}结束一`
    const mid2 = `中间正文二：${'乙'.repeat(1_490)}结束二`
    const mid3 = `中间正文三：${'丙'.repeat(1_490)}结束三`
    const final22k = `最终方案结论：首期沿用现有架构。\n\n${'丁'.repeat(23_000)}CLIFF_27K_CJK_END`
    const fullOutput = `${mid1}\n\n${mid2}\n\n${mid3}\n\n${final22k}`
    expect(Buffer.byteLength(fullOutput, 'utf8')).toBeGreaterThan(80 * 1024)

    const tools: TurnBlock[] = Array.from({ length: 25 }, (_, i) => ({
      kind: 'tool',
      toolCallId: `cliff-tool-${i}`,
      status: 'completed',
      startedAt: 100 + i * 10,
      endedAt: 105 + i * 10,
      title: `Read cliff-file-${i}.go`,
      rawOutput: 'r'.repeat(4 * 1024),
    }))
    const blocks: TurnBlock[] = [
      { kind: 'text', text: mid1 },
      ...tools.slice(0, 8),
      { kind: 'text', text: mid2 },
      ...tools.slice(8, 17),
      { kind: 'text', text: mid3 },
      ...tools.slice(17),
      { kind: 'text', text: final22k },
    ]

    const seq = turnLog.append('chat-arch', {
      kind: 'turn',
      startedAt: 100,
      at: 500,
      message: '请输出 27K 字纯中文详设',
      output: fullOutput,
      stopReason: 'completed',
      freshSession: false,
      blocks,
    })
    expect(seq).toBe(1)
    const rawLine = readFileSync(join(dir, 'chat-arch.jsonl'), 'utf8').trimEnd()
    expect(Buffer.byteLength(rawLine)).toBeLessThanOrEqual(RECORD_MAX_BYTES)
    const stored = turnLog.read('chat-arch')[0] as TurnRecord
    const storedTools = (stored.blocks ?? []).filter(b => b.kind === 'tool')
    const storedTexts = (stored.blocks ?? []).filter((b): b is Extract<TurnBlock, { kind: 'text' }> => b.kind === 'text')

    // D75 invariant: ALL 25 tools listed (outputs elided as needed, ZERO dropped!) & ALL 3 intermediate texts preserved!
    expect(storedTools).toHaveLength(25)
    expect(stored.blocksOmitted?.dropped ?? 0).toBe(0)
    expect(storedTexts).toHaveLength(4)
    expect(storedTexts[0]!.text).toContain('中间正文一')
    expect(storedTexts[1]!.text).toContain('中间正文二')
    expect(storedTexts[2]!.text).toContain('中间正文三')

    const persistedReply = roomLog.append('grp-toolhub', {
      kind: 'reply',
      at: 500,
      inReplyToSeq: 1,
      chatId: 'chat-arch',
      botId: 'bot-arch',
      authorName: '主设计架构师',
      cwd: '/repo',
      turnSeq: 1,
      output: fullOutput,
      finalText: final22k,
      stopReason: 'completed',
      toolCallCount: 25,
    }) as PanelGroupReplyPost
    expect(persistedReply.outputTruncated).toBeUndefined()

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = { ...persistedReply, seq: 2 }
    const fullTurn: FullEntry = {
      seq: 1, kind: 'turn', message: stored.message, output: stored.output,
      blocks: stored.blocks, blocksTruncated: stored.blocksTruncated, blocksOmitted: stored.blocksOmitted,
    }

    // Group Room expanded: intermediate prose + tools + hydrated full 22.5K final text (ZERO "后文已省略")!
    const sourcesGroup = makeSources(replyEntry, fullTurn)
    const viewGroup = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesGroup.roomSource}
        sourceFor={() => sourcesGroup.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const groupCard = viewGroup.container.querySelector('[data-room-reply="2"]')!
    fireEvent.click(groupCard.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => { expect(groupCard.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(groupCard.textContent).toContain('中间正文一')
    expect(groupCard.textContent).toContain('中间正文二')
    expect(groupCard.textContent).toContain('中间正文三')
    expect(groupCard.textContent).toContain('CLIFF_27K_CJK_END')
    expect(groupCard.querySelector('[data-tail-omitted]')).toBeNull()
    viewGroup.unmount()

    // Focus Direct: intermediate prose + 3 foldable process runs covering all 25 tools + hydrated full final text!
    const sourcesFocus = makeSources(replyEntry, fullTurn)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesFocus.roomSource}
        sourceFor={() => sourcesFocus.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="2"]')!
    await waitFor(() => { expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(focusCard.textContent).toContain('中间正文一')
    expect(focusCard.textContent).toContain('中间正文二')
    expect(focusCard.textContent).toContain('中间正文三')
    expect(focusCard.textContent).toContain('CLIFF_27K_CJK_END')
    expect(focusCard.querySelectorAll('[data-focus-run-toggle]')).toHaveLength(3)
    expect(focusCard.querySelector('[data-tail-omitted]')).toBeNull()
    viewFocus.unmount()
  })

  it('D167 mutation ③: 40K pure CJK reply + 15 tools clips to 32,768 with "后文已省略" while ALL 15 tool calls remain listed per D75', async () => {
    const dir = makeTmpDir('d167-40k-tools-')
    const turnLog = new TurnLog(dir)
    const roomLog = new GroupRoomLog(join(dir, 'registry.json'))
    const hugeCjk = `首段结论：超长中文详设。\n\n${'汉'.repeat(40_000)}BEYOND_40K`
    const tools: TurnBlock[] = Array.from({ length: 15 }, (_, i) => ({
      kind: 'tool',
      toolCallId: `t40k-${i}`,
      status: 'completed',
      startedAt: 100 + i,
      endedAt: 105 + i,
      title: `Read cjk-${i}.md`,
      rawOutput: 'r'.repeat(4 * 1024),
    }))
    turnLog.append('chat-arch', {
      kind: 'turn',
      startedAt: 100,
      at: 300,
      message: '输出 40K 纯中文',
      output: hugeCjk,
      stopReason: 'completed',
      freshSession: false,
      blocks: [...tools, { kind: 'text', text: hugeCjk }],
    })
    const stored = turnLog.read('chat-arch')[0] as TurnRecord
    expect(stored.outputTruncated).toBe(true)
    expect(Array.from(stored.output)).toHaveLength(OUTPUT_MAX_CHARS)
    const storedTools = (stored.blocks ?? []).filter(b => b.kind === 'tool')
    expect(storedTools).toHaveLength(15)
    expect(stored.blocksOmitted?.dropped ?? 0).toBe(0)

    const persistedReply = roomLog.append('grp-toolhub', {
      kind: 'reply',
      at: 300,
      inReplyToSeq: 1,
      chatId: 'chat-arch',
      botId: 'bot-arch',
      authorName: '主设计架构师',
      cwd: '/repo',
      turnSeq: 1,
      output: hugeCjk,
      finalText: hugeCjk,
      stopReason: 'completed',
      toolCallCount: 15,
    }) as PanelGroupReplyPost
    expect(persistedReply.outputTruncated).toBe(true)
    expect(persistedReply.finalTextTruncated).toBe(true)

    const { bot, chat, group } = makeFixture()
    const replyEntry: PanelGroupReplyPost = { ...persistedReply, seq: 2 }
    const fullTurn: FullEntry = {
      seq: 1, kind: 'turn', message: stored.message, output: stored.output, outputTruncated: true,
      blocks: stored.blocks, blocksTruncated: stored.blocksTruncated, blocksOmitted: stored.blocksOmitted,
    }
    const sourcesGroup = makeSources(replyEntry, fullTurn)
    const viewGroup = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesGroup.roomSource}
        sourceFor={() => sourcesGroup.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const card = viewGroup.container.querySelector('[data-room-reply="2"]')!
    fireEvent.click(card.querySelector<HTMLButtonElement>('[data-room-process-toggle]')!)
    await waitFor(() => { expect(card.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(card.querySelector('[data-tail-omitted]')?.textContent).toBe('后文已省略')
    viewGroup.unmount()
  })

  it('D167 weak-area ② (legacy fallback branches): infers truncation on flagless 32K finalText AND slices multi-block final text from output when finalText is absent', () => {
    // Branch A: Legacy record with `outputTruncated: true`, NO `finalTextTruncated`, and 32,768-char `finalText`
    const legacy32kFinal = '旧'.repeat(GROUP_REPLY_OUTPUT_MAX_CHARS)
    const inferred = resolveAuthoritativeFinalReply({
      rawBlocks: [{ kind: 'text', text: legacy32kFinal.slice(0, 8_000), truncated: 'head' }],
      finalText: legacy32kFinal,
      output: legacy32kFinal,
      outputTruncated: true,
    })
    expect(inferred.text).toBe(legacy32kFinal)
    expect(inferred.truncated).toBe(true)

    // Contrast: If `outputTruncated: true` was caused by a huge earlier text block while `finalText` itself is short (500 chars),
    // do NOT falsely mark `finalText` as truncated!
    const shortFinal = '短结论'.repeat(100)
    const notTruncatedFinal = resolveAuthoritativeFinalReply({
      rawBlocks: [
        { kind: 'text', text: '前'.repeat(32_600) },
        { kind: 'tool', toolCallId: 't1', status: 'completed', title: 'Run' },
        { kind: 'text', text: shortFinal.slice(0, 100), truncated: 'head' },
      ],
      finalText: shortFinal,
      output: `${'前'.repeat(32_600)}\n\n${shortFinal}`,
      outputTruncated: true,
    })
    expect(notTruncatedFinal.text).toBe(shortFinal)
    expect(notTruncatedFinal.truncated).toBe(false)

    // Branch B: Legacy multi-text-block record WITHOUT `finalText` -> slices exact full last text block from `output` via `lastIndexOf` (never duplicating text1!)
    const text1 = 'FIRST_STAGE_PLAN_UNIQUE_PREFIX'
    const fullText2 = `SECOND_STAGE_FINAL_${'详'.repeat(10_000)}_LEGACY_TAIL_END`
    const cutText2 = fullText2.slice(0, 6_000)
    const legacyMulti = resolveAuthoritativeFinalReply({
      rawBlocks: [
        { kind: 'text', text: text1 },
        { kind: 'tool', toolCallId: 't-legacy', status: 'completed', title: 'Read' },
        { kind: 'text', text: cutText2, truncated: 'head' },
      ],
      output: `${text1}\n\n${fullText2}`,
      outputTruncated: false,
    })
    expect(legacyMulti.text).toBe(fullText2)
    expect(legacyMulti.text).not.toContain('FIRST_STAGE_PLAN_UNIQUE_PREFIX')
    expect(legacyMulti.truncated).toBe(false)
  })

  it('D167 weak-area ③ (tail-kept `tail`/legacy `true` + adjacent merge + collapsed `hasMore` on truncated short reply)', async () => {
    // 1) Legacy boolean `truncated: true` maps to `'tail'` (NOT `'head'`) in both `hydrateChronologicalBlocks` and `splitChronologicalRuns`!
    const rawTailBlocks = [
      { kind: 'text' as const, text: 'TAIL_ONLY_BODY', truncated: true as const },
    ]
    const resolvedTail = resolveAuthoritativeFinalReply({
      rawBlocks: rawTailBlocks,
      output: 'TAIL_ONLY_BODY',
    })
    expect(resolvedTail.truncated).toBe(true)
    const hydratedTail = hydrateChronologicalBlocks(rawTailBlocks, resolvedTail)
    expect(hydratedTail[0]?.kind === 'text' && hydratedTail[0].truncated).toBe('tail')

    // 2) `splitChronologicalRuns` preserves `truncated` when merging adjacent text blocks (both orderings!)
    const mergedHead = splitChronologicalRuns([
      { kind: 'text', text: 'PartA ' },
      { kind: 'text', text: 'PartB', truncated: 'head' },
    ])
    expect(mergedHead).toEqual([{ kind: 'text', text: 'PartA PartB', truncated: 'head' }])
    const mergedTail = splitChronologicalRuns([
      { kind: 'text', text: 'PartA ', truncated: true },
      { kind: 'text', text: 'PartB' },
    ])
    expect(mergedTail).toEqual([{ kind: 'text', text: 'PartA PartB', truncated: 'tail' }])

    // 3) Focus Direct renders `[data-head-omitted]` ("前文已省略", NOT "后文已省略") for `'tail'` / legacy `true`!
    const { bot, chat, group } = makeFixture()
    const replyTail: PanelGroupReplyPost = {
      kind: 'reply', seq: 9, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 9,
      output: 'TAIL_ONLY_BODY', stopReason: 'completed',
    }
    const turnTail: FullEntry = {
      seq: 9, kind: 'turn', message: '保尾测试', output: 'TAIL_ONLY_BODY', blocksTruncated: true,
      blocks: rawTailBlocks,
    }
    const sourcesFocus = makeSources(replyTail, turnTail)
    const viewFocus = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesFocus.roomSource}
        sourceFor={() => sourcesFocus.detailSource}
        focusChatId="chat-arch"
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const focusCard = viewFocus.container.querySelector('[data-room-reply="9"]')!
    await waitFor(() => { expect(focusCard.querySelector('[data-room-chronological]')).not.toBeNull() })
    expect(focusCard.querySelector('[data-head-omitted]')?.textContent).toBe('前文已省略')
    expect(focusCard.querySelector('[data-tail-omitted]')).toBeNull()
    viewFocus.unmount()

    // 4) Collapsed card with short single-paragraph reply that has `outputTruncated: true` MUST still expose `hasMore` (`data-room-reply-has-more`)!
    const shortTruncatedReply: PanelGroupReplyPost = {
      kind: 'reply', seq: 10, at: 200, inReplyToSeq: 1, chatId: 'chat-arch', botId: 'bot-arch',
      authorName: '主设计架构师', cwd: '/repo', turnSeq: 10,
      output: '单段简短回复被截断。', outputTruncated: true, stopReason: 'completed',
    }
    const sourcesCollapsed = makeSources(shortTruncatedReply, {
      seq: 10, kind: 'turn', message: '简短截断', output: '单段简短回复被截断。', outputTruncated: true,
    })
    const viewCollapsed = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={sourcesCollapsed.roomSource}
        sourceFor={() => sourcesCollapsed.detailSource}
        tabVisible
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const collapsedCard = viewCollapsed.container.querySelector('[data-room-reply="10"]')!
    expect(collapsedCard.querySelector('[data-room-reply-summary]')?.hasAttribute('data-room-reply-has-more')).toBe(true)
    expect(collapsedCard.querySelector('[data-room-expand-btn="10"]')).not.toBeNull()
    viewCollapsed.unmount()
  })
})
