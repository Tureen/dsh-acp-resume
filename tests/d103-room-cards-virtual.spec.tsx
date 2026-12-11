// @vitest-environment jsdom
/**
 * D103 (1.9.3) Group Room Conclusion Cards, User Long-Post Fold, TanStack Virtualization,
 * Group-Session Open vs Private Chat Isolation, Deliverables Bar, and Node 15 Implicit Reply Target.
 *
 * Includes ALL 5 required mutation guards:
 * ① Summary takes first paragraph before blank line (not fixed char cut)
 * ② Expanding 2nd card automatically collapses 1st card (<= 1 expanded)
 * ③ 「打开完整会话 ↗」 opens chatId with `groupId === currentGroup.id` (never private chatId)
 * ④ Off-viewport rows are truly unmounted by `@tanstack/react-virtual`
 * ⑤ Long user post (>= 3 lines) folds to 1st line + 「查看指令」
 *
 * @module dsh-acp-resume/tests/d103-room-cards-virtual.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect, selectedId }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly text?: string; readonly label?: ReactNode; readonly disabled?: boolean; readonly submenu?: readonly { readonly id: string; readonly label?: ReactNode }[] }[]
    onSelect?: (id: string) => void
    selectedId?: string
  }) => (
    <div data-menu="" data-selected-id={selectedId ?? ''}>
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {items?.map(item => (
            item.type === 'label' ? <div key={item.id} data-menu-label="">{item.text}</div>
              : item.type === 'separator' ? <hr key={item.id} />
              : (
                <button key={item.id} type="button" role="menuitem" data-menu-item-id={item.id} disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>
                  {item.label}
                </button>
              )
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, onSelect, disabled }: { children?: ReactNode; onSelect?: () => void; disabled?: boolean }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }}>{children}</button>,
  MenuSurface: ({ children, compact: _c, phase: _p, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open?: boolean; title?: ReactNode; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog"><h2>{title}</h2>{children}{footer}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" {...rest} onClick={onClick}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? 'neutral'}>{children}</span>,
  TerminalBlock: ({ output }: { output?: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'markdown',
  useClipboardCopy: () => ({ copied: false, copy: () => {} }),
}))

import { extractReplyFileLinks, extractReplySummary } from '../src/client/room-reply-card.ts'
import { resolveImplicitGroupReplyTarget } from '../src/group-reply-target.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { MainMonitor, type MainMonitorWorkbenchActions } from '../src/client/MainMonitor.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  FeatureStore,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, vars?: Readonly<Record<string, string | number>>) => {
  let out: string = zh[key]
  if (vars !== undefined) {
    for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeDetailSource(chat: PanelChat, turnCount = 1): DetailSource {
  const entries = Array.from({ length: turnCount }, (_, idx) => ({
    kind: 'turn' as const,
    seq: idx + 1,
    message: `Turn ${idx + 1} prompt`,
    output: `Turn ${idx + 1} output body`,
    stopReason: 'completed' as const,
    startedAt: 1000 + idx * 1000,
    at: 1500 + idx * 1000,
    blockCount: 2,
  }))
  const snap: DetailSnapshot = { status: 'ready', chat, entries, total: turnCount, olderCount: 0, loadingOlder: false, fetchedAt: 90_000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async (seq) => ({
      ...entries[Math.max(0, seq - 1)]!,
      blocks: [
        { kind: 'thought', text: 'Thinking about architecture…' },
        { kind: 'tool', toolCallId: `tool-${seq}`, title: 'read_file src/pool.ts', status: 'completed', kindHint: 'read' },
      ],
    }),
  }
}

function makeRoomSource(group: PanelGroupRecord, entries: GroupRoomSnapshot['entries']): GroupRoomSourceFace {
  const snap: GroupRoomSnapshot = { status: 'ready', group, entries, fetchedAt: 90_000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

const readyFeaturesSnap = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, d100Enabled: true, startToolName: 'acp_chat_start' },
}
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesSnap,
  subscribe: () => () => {},
  refresh: async () => {},
}

afterEach(() => {
  cleanup()
})

describe('D103 Pure Helpers (Summary, Deliverables, Implicit Reply Target)', () => {
  it('Guard ①: extractReplySummary extracts ONLY the first paragraph before the first blank line (skips bare heading)', () => {
    const reply = '首段核心结论：三家竞品源码取证完成。\n\n## 详细分析\n\n第二段是不该出现在折叠摘要里的长文细节。'
    const res = extractReplySummary(reply)
    expect(res.summary).toBe('首段核心结论：三家竞品源码取证完成。')
    expect(res.summary).not.toContain('详细分析')
    expect(res.summary).not.toContain('第二段')
    expect(res.hasMore).toBe(true)

    // Bare heading first -> picks the following prose paragraph
    const withHeading = '## 结论\n\n已完成架构评审，确认采用虚拟流。\n\n### 细节\n更多说明。'
    const resHeading = extractReplySummary(withHeading)
    expect(resHeading.summary).toBe('已完成架构评审，确认采用虚拟流。')
    expect(resHeading.hasMore).toBe(true)

    // Short single paragraph -> hasMore is false
    const short = extractReplySummary('好的，收到。')
    expect(short.summary).toBe('好的，收到。')
    expect(short.hasMore).toBe(false)
  })

  it('extractReplyFileLinks deduplicates file:// and relative links outside fenced code blocks and ignores https://', () => {
    const md = [
      '报告见 [架构报告.md](file:///repo/docs/arch.md) 和 [pool.ts](./src/pool.ts#L10-L20)。',
      '外链 [Docs](https://example.com/a) 不计入，重复 [arch](file:///repo/docs/arch.md) 去重。',
      '```md',
      '[fenced.md](./ignored-in-fence.md)',
      '```',
    ].join('\n')
    const files = extractReplyFileLinks(md)
    expect(files.map(f => f.path)).toEqual(['/repo/docs/arch.md', './src/pool.ts'])
    expect(files.map(f => f.label)).toEqual(['架构报告.md', 'pool.ts'])
  })

  it('Node 15 / D105: resolveImplicitGroupReplyTarget routes to last completed replier, does NOT reset on unmentioned user post, and skips errors', () => {
    const members = new Set(['chat-a', 'chat-b', 'chat-c'])
    // Empty room -> host
    expect(resolveImplicitGroupReplyTarget([], members, 'chat-a')).toEqual({ chatId: 'chat-a', reason: 'host' })
    // D105 Rule 3: unmentioned follow-up user post after Bot B's completed reply keeps Bot B!
    expect(resolveImplicitGroupReplyTarget([
      { kind: 'reply', chatId: 'chat-b', stopReason: 'completed' },
      { kind: 'post' },
    ], members, 'chat-a')).toEqual({ chatId: 'chat-b', reason: 'last-replier' })
    // Bot B completed, then Bot C errored -> still Bot B!
    expect(resolveImplicitGroupReplyTarget([
      { kind: 'post' },
      { kind: 'reply', chatId: 'chat-b', stopReason: 'completed' },
      { kind: 'reply', chatId: 'chat-c', stopReason: 'error' },
    ], members, 'chat-a')).toEqual({ chatId: 'chat-b', reason: 'last-replier' })
    // Explicit `@C` post followed by C erroring -> skips failed C, falls back to host
    expect(resolveImplicitGroupReplyTarget([
      { kind: 'post', seq: 1, mentions: ['chat-c'] },
      { kind: 'reply', seq: 2, inReplyToSeq: 1, chatId: 'chat-c', stopReason: 'error' },
    ], members, 'chat-a')).toEqual({ chatId: 'chat-a', reason: 'host' })
  })
})

describe('D103 Group Room Conclusion Cards, Virtualization & User Long-Post Fold', () => {
  const bots: PanelBotProfile[] = [
    { id: 'bot-a', name: '主架构师', purpose: '架构', defaultCwd: '/repo/a', createdAt: 1, updatedAt: 1 },
    { id: 'bot-b', name: '竞品分析师', purpose: '竞品', defaultCwd: '/repo/b', createdAt: 1, updatedAt: 1 },
    { id: 'bot-c', name: '测试验收', purpose: '测试', defaultCwd: '/repo/c', createdAt: 1, updatedAt: 1 },
  ]
  const chats: PanelChat[] = [
    { chatId: 'chat-a', cwd: '/repo/a', active: true, lastActive: 5000, direct: true, botId: 'bot-a', groupId: 'grp-1', groupName: 'Toolhub' },
    { chatId: 'chat-b', cwd: '/repo/b', active: true, lastActive: 5000, direct: true, botId: 'bot-b', groupId: 'grp-1', groupName: 'Toolhub' },
    { chatId: 'chat-c', cwd: '/repo/c', active: true, lastActive: 5000, direct: true, botId: 'bot-c', groupId: 'grp-1', groupName: 'Toolhub' },
    { chatId: 'chat-b-private', cwd: '/repo/b', active: true, lastActive: 4000, direct: true, botId: 'bot-b' },
  ]
  const group: PanelGroupRecord = {
    id: 'grp-1',
    name: 'Toolhub',
    hostChatId: 'chat-a',
    members: [
      { chatId: 'chat-a', displayName: '主架构师' },
      { chatId: 'chat-b', displayName: '竞品分析师' },
      { chatId: 'chat-c', displayName: '测试验收' },
    ],
    createdAt: 1,
    updatedAt: 5000,
    revision: 1,
  }

  it('Guards ①, ②, ⑤ + Deliverables + Node 15 ReplyPicker: conclusion card hides body details, single expand <= 1, Esc collapses, long user post folds', async () => {
    const longUserPost = [
      '@主架构师 @竞品分析师',
      '第一条详细要求：整理竞品源码差异',
      '第二条详细要求：设计结论卡交互',
      '第三条详细要求：补充虚拟化方案',
    ].join('\n')
    const entries: GroupRoomSnapshot['entries'] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '短消息测试', mentions: ['chat-a'], mentionNames: ['主架构师'] },
      { kind: 'post', seq: 2, at: 2000, author: 'user', text: longUserPost, mentions: ['chat-a', 'chat-b'], mentionNames: ['主架构师', '竞品分析师'] },
      {
        kind: 'reply',
        seq: 3,
        at: 3000,
        inReplyToSeq: 2,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '主架构师',
        cwd: '/repo/a',
        turnSeq: 1,
        output: '主架构首段结论。\n\nDETAILED_ARCH_BODY_SHOULD_HIDE_WHEN_COLLAPSED\n见 [design.md](./docs/design.md)',
        stopReason: 'completed',
        durationMs: 12_000,
        changedFiles: [{ path: './docs/design.md', addedLines: 42, removedLines: 3 }],
      },
      {
        kind: 'reply',
        seq: 4,
        at: 4000,
        inReplyToSeq: 2,
        chatId: 'chat-b',
        botId: 'bot-b',
        authorName: '竞品分析师',
        cwd: '/repo/b',
        turnSeq: 1,
        output: '竞品首段结论。\n\nDETAILED_COMP_BODY_SHOULD_HIDE_WHEN_COLLAPSED\n见 [r1.md](./r1.md) 和 [r2.md](./r2.md)',
        stopReason: 'completed',
        durationMs: 18_000,
        changedFiles: [
          { path: './r1.md', addedLines: 12, removedLines: 0 },
          { path: './r2.md', addedLines: 8, removedLines: 4 },
        ],
      },
    ]

    const onPreviewFile = vi.fn()
    const detailSources = new Map(chats.map(c => [c.chatId, makeDetailSource(c)]))
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(group, entries)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={id => detailSources.get(id) ?? makeDetailSource(chats[0]!)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onPreviewFile={onPreviewFile}
        t={t}
      />,
    )

    // Guard ⑤: Short post (#1) NOT folded; long 4-line post (#2) IS folded with 「查看指令」
    const shortPost = container.querySelector('[data-room-post="1"]')!
    expect(shortPost.hasAttribute('data-user-prompt-folded')).toBe(false)
    const longPost = container.querySelector('[data-room-post="2"]')!
    expect(longPost.hasAttribute('data-user-prompt-folded')).toBe(true)
    expect(longPost.textContent).not.toContain('第三条详细要求')
    const foldToggle = longPost.querySelector('[data-user-prompt-toggle]') as HTMLButtonElement
    expect(foldToggle.textContent).toBe(zh.roomExpandPrompt)
    fireEvent.click(foldToggle)
    expect(longPost.textContent).toContain('第三条详细要求')

    // Guard ①: Collapsed conclusion cards show ONLY first paragraph (details hidden, 0 TurnBlocks)
    const cardA = container.querySelector('[data-room-reply="3"]')!
    const cardB = container.querySelector('[data-room-reply="4"]')!
    expect(cardA.querySelector('[data-room-reply-summary]')?.textContent).toBe('主架构首段结论。')
    expect(cardA.textContent).not.toContain('DETAILED_ARCH_BODY_SHOULD_HIDE_WHEN_COLLAPSED')
    expect(cardB.querySelector('[data-room-reply-summary]')?.textContent).toBe('竞品首段结论。')
    expect(cardB.textContent).not.toContain('DETAILED_COMP_BODY_SHOULD_HIDE_WHEN_COLLAPSED')
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)

    // Deliverables bar: cardA has 1 file button -> clicking invokes onPreviewFile with cwd-resolved path
    const singleFileBtn = cardA.querySelector('[data-room-deliverable-file]') as HTMLButtonElement
    expect(singleFileBtn).not.toBeNull()
    fireEvent.click(singleFileBtn)
    expect(onPreviewFile).toHaveBeenCalledWith({ chatId: 'chat-a', path: '/repo/a/docs/design.md' })
    // cardB has 2 files -> renders menu trigger
    expect(cardB.querySelector('[data-room-deliverable-menu="chat-b"]')).not.toBeNull()

    // Node 15: Last completed replier is Bot B (`chat-b`), so ReplyPicker shows 「将回复：竞品分析师」
    const picker = container.querySelector('[data-room-reply-picker]')!
    expect(picker.getAttribute('data-room-reply-reason')).toBe('last-replier')
    expect(picker.getAttribute('data-room-reply-target')).toBe('chat-b')
    expect(picker.textContent).toContain('竞品分析师')

    // Guard ②: Expand card A -> full body shown; then expand card B -> card A automatically collapses (<= 1 expanded)!
    fireEvent.click(cardA.querySelector('[data-room-reply-summary]')!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-room-reply-expanded]').length).toBe(1)
      expect(cardA.textContent).toContain('DETAILED_ARCH_BODY_SHOULD_HIDE_WHEN_COLLAPSED')
    })

    fireEvent.click(cardB.querySelector('[data-room-reply-summary]')!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-room-reply-expanded]').length).toBe(1)
      expect(cardB.hasAttribute('data-room-reply-expanded')).toBe(true)
      expect(cardA.hasAttribute('data-room-reply-expanded')).toBe(false)
      expect(cardA.textContent).not.toContain('DETAILED_ARCH_BODY_SHOULD_HIDE_WHEN_COLLAPSED')
      expect(cardB.textContent).toContain('DETAILED_COMP_BODY_SHOULD_HIDE_WHEN_COLLAPSED')
    })

    // Esc collapses expanded card B
    fireEvent.keyDown(cardB, { key: 'Escape' })
    expect(container.querySelectorAll('[data-room-reply-expanded]').length).toBe(0)
  })

  it('Guard ④: Virtualization unmounts off-viewport rows in BOTH GroupRoomView (40 entries) and ChatDetailBody (40 turns)', () => {
    const entries: GroupRoomSnapshot['entries'] = []
    let seq = 1
    for (let r = 1; r <= 10; r += 1) {
      entries.push({ kind: 'post', seq: seq++, at: r * 1000, author: 'user', text: `Round ${r}`, mentions: ['chat-a', 'chat-b', 'chat-c'] })
      for (const id of ['chat-a', 'chat-b', 'chat-c']) {
        entries.push({
          kind: 'reply',
          seq: seq++,
          at: r * 1000 + 100,
          inReplyToSeq: seq - 2,
          chatId: id,
          authorName: id,
          cwd: '/repo',
          turnSeq: r,
          output: `Round ${r} conclusion.\n\n${'Detail '.repeat(200)}`,
          stopReason: 'completed',
        })
      }
    }
    const detailSources = new Map(chats.map(c => [c.chatId, makeDetailSource(c, 40)]))
    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(group, entries)}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={id => detailSources.get(id) ?? makeDetailSource(chats[0]!)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const flow = container.querySelector('[data-virtual-flow]')!
    const total = Number(flow.getAttribute('data-virtual-total'))
    const mounted = Number(flow.getAttribute('data-virtual-mounted'))
    expect(total).toBe(40)
    // Off-viewport rows MUST be unmounted (strictly < 25 out of 40)
    expect(mounted).toBeGreaterThan(0)
    expect(mounted).toBeLessThan(25)
    expect(container.querySelectorAll('[data-virtual-row]').length).toBe(mounted)

    cleanup()

    const { container: detailContainer } = render(
      <ChatDetailBody
        chatId="chat-a"
        source={detailSources.get('chat-a')!}
        tabVisible
        t={t}
      />,
    )
    const detailFlow = detailContainer.querySelector('[data-virtual-flow]')!
    const detailTotal = Number(detailFlow.getAttribute('data-virtual-total'))
    const detailMounted = Number(detailFlow.getAttribute('data-virtual-mounted'))
    expect(detailTotal).toBe(40)
    expect(detailMounted).toBeGreaterThan(0)
    expect(detailMounted).toBeLessThan(25)
  })

  it('Guard ③: 「打开完整会话 ↗」 in MainMonitor opens the Bot group-dedicated session (groupId === currentGroup), NOT its private chat; explicit private switch opens private chat', async () => {
    const entries: GroupRoomSnapshot['entries'] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@竞品分析师 分析一下', mentions: ['chat-b'], mentionNames: ['竞品分析师'] },
      { kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-b', authorName: '竞品分析师', cwd: '/repo/b', turnSeq: 1, output: '首段结论。\n\n详情。', stopReason: 'completed' },
    ]
    // Deliberately put `chat-b-private` BEFORE `chat-b` in chats array to catch any naive `botList[0]` bug!
    const orderedChats: PanelChat[] = [chats[3]!, chats[0]!, chats[1]!, chats[2]!]
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: orderedChats, fetchedAt: 90_000 }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups: [group], fetchedAt: 90_000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSource = makeRoomSource(group, entries)
    const detailSources = new Map(orderedChats.map(c => [c.chatId, makeDetailSource(c)]))
    const workbench: MainMonitorWorkbenchActions = {
      start: async () => ({ chatId: 'chat-new', backend: 'default' }),
      send: async () => ({ direct: true }),
      steer: async () => ({ queued: true }),
      close: async () => {},
      purge: async () => ({}),
      settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
      createBot: async () => ({ bot: bots[0]! }),
      updateBot: async () => bots[0]!,
      deleteBot: async () => {},
      startBotChat: async () => ({ chatId: 'chat-b-private', backend: 'default' }),
      readBotMemory: async () => '',
      createGroup: async () => group,
      updateGroup: async () => group,
      addGroupMember: async () => group,
      addGroupBot: async () => ({ group, chatId: 'chat-new' }),
      removeGroupMember: async () => group,
      deleteGroup: async () => {},
      postGroupMessage: async () => ({ wokenChatIds: ['chat-b'], steeredChatIds: [], skipped: [] }),
    }

    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={sel => sel(chatsSnap)}
        sourceFor={id => detailSources.get(id) ?? makeDetailSource(orderedChats[0]!)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={workbench}
        t={t}
      />,
    )

    // Open reply overflow menu on Bot B's reply card and click 「打开完整会话 ↗」
    const moreBtn = container.querySelector('[data-room-reply-more="chat-b"]') as HTMLButtonElement
    fireEvent.click(moreBtn)
    const openFullItem = container.querySelector('[data-menu-item-id="open-chat"]') as HTMLButtonElement
    expect(openFullItem.textContent).toBe(zh.roomOpenFullChat)
    await act(async () => { fireEvent.click(openFullItem) })

    // MUST open `chat-b` (group-dedicated session, groupId === 'grp-1'), NEVER `chat-b-private`!
    const detailRoot = container.querySelector('[data-chat-id]')!
    expect(detailRoot.getAttribute('data-chat-id')).toBe('chat-b')
    expect(container.querySelector('[data-detail-scope]')?.getAttribute('data-detail-scope')).toBe('group-sync')
    expect(container.querySelector('[data-detail-composer]')?.getAttribute('data-composer-scope')).toBe('group-sync')
    expect(container.querySelector('[data-composer-hint]')?.textContent).toBe(zh.composerHintBotGroupSync)
    expect(container.querySelector('[data-detail-breadcrumb]')?.textContent).toContain(zh.workbenchBackToGroup)

    // Explicit switch via `⋯ → 与 竞品分析师 私聊` opens `chat-b-private` with private hint!
    const detailMore = container.querySelector('[data-detail-more-actions]') as HTMLButtonElement
    fireEvent.click(detailMore)
    const openPrivate = container.querySelector('[data-menu-item-id="bot:open-private"]') as HTMLButtonElement
    expect(openPrivate).not.toBeNull()
    await act(async () => { fireEvent.click(openPrivate) })

    expect(container.querySelector('[data-chat-id]')?.getAttribute('data-chat-id')).toBe('chat-b-private')
    expect(container.querySelector('[data-detail-scope]')?.getAttribute('data-detail-scope')).toBe('private')
    expect(container.querySelector('[data-detail-composer]')?.getAttribute('data-composer-scope')).toBe('private')
    expect(container.querySelector('[data-composer-hint]')?.textContent).toBe(zh.composerHintBotSolo)
  })

  it('D103 Running-status typography guard (1.9.2 regression fix): right-sidebar dispatched running row uses dedicated 13px/400 status row, never ConversationTurnHeader lead or >13px font', () => {
    const dispatchedChat: PanelChat = {
      chatId: 'chat-dispatch-1',
      cwd: '/repo/a',
      active: true,
      lastActive: 90_000,
      ownerSessionId: 'session-main-1',
      role: 'reviewer',
      inFlight: { chatId: 'chat-dispatch-1', message: '请核查这次发布回归', startedAt: 90_000 - 622_000 },
    }
    const runningSnap: DetailSnapshot = {
      status: 'ready',
      chat: dispatchedChat,
      entries: [
        { kind: 'running', message: '请核查这次发布回归', startedAt: 90_000 - 622_000 },
      ],
      total: 0,
      olderCount: 0,
      loadingOlder: false,
      fetchedAt: 90_000,
    }
    const runningSource: DetailSource = {
      getSnapshot: () => runningSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => { throw new Error('unused') },
    }
    const { container } = render(
      <ChatDetailBody
        chatId="chat-dispatch-1"
        source={runningSource}
        tabVisible
        currentSessionId="session-main-1"
        t={t}
      />,
    )
    const liveSection = container.querySelector('[data-live-section]')!
    // Must NOT put in-flight status into ConversationTurnHeader's heading `lead` slot!
    expect(liveSection.querySelector('[data-conversation-turn-header]')).toBeNull()
    const statusRow = liveSection.querySelector('[data-live-status-row]') as HTMLElement
    const statusText = liveSection.querySelector('[data-live-status-text]') as HTMLElement
    const elapsedEl = liveSection.querySelector('[data-live-elapsed]') as HTMLElement
    expect(statusRow).not.toBeNull()
    expect(statusText.textContent).toContain(zh.liveRunning)
    expect(elapsedEl.textContent).toContain('10')

    // Assert explicit secondary 13px token (<=13px, NEVER bare >13px, body 14px, heading 15px, or unset 16px fallback!)
    const parseDefaultPx = (fontSize: string): number => {
      const m = /,\s*(\d+(?:\.\d+)?)px\)|^(\d+(?:\.\d+)?)px$/.exec(fontSize.trim())
      return m ? Number(m[1] ?? m[2]) : Number.NaN
    }
    for (const el of [statusRow, statusText, elapsedEl]) {
      const px = parseDefaultPx(el.style.fontSize)
      expect(Number.isFinite(px)).toBe(true)
      expect(px).toBeLessThanOrEqual(13)
      expect(el.style.fontWeight).toBe('400')
    }
  })
})
