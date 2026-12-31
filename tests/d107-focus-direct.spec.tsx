// @vitest-environment jsdom
/**
 * D107 (S1 Focus Direct View) + S3 (Bot Avatar & Cutout Status Badge) + R1 (Hierarchy) + Markdown Cleanup suite:
 *
 * 1. S1 Focus Direct View:
 *    - Focus Direct View renders single-row header (`← 回到群 ›` + BotAvatar + Bot name + `[model · effort ▾]` trigger),
 *      locks composer target to the focused Bot, preserves the right SharedDomainPanel AND mounts the read-only Memory section.
 *    - Returning to Group Room folds consecutive `direct: true` turns (e.g. 10 turns) into ONE compact 1-line strip
 *      (`与 <Bot> 直聊了 10 轮`) instead of replaying every turn card; clicking the strip focuses back into that Bot.
 *    - Zero `'私聊，群里看不到'` copy remains in zh/en locales or rendered UI.
 *    - Amendment ①: `GroupSettingsModal` requires explicit privacy confirmation ("加入后，这个 Bot 之前的对话记录将对同组成员可读。")
 *      before adding an ungrouped Bot for the first time.
 *
 * 2. S3 Bot Avatar & Cutout Status Badge:
 *    - Deterministic `botIdenticonSpec`: two distinct `botId`s produce distinct SVG cell signatures (even with identical names);
 *      forking a Bot changes its `botId` and produces a distinct identicon.
 *    - Idle BotAvatar renders ZERO `[data-bot-avatar-badge]` DOM nodes; running / error / needs-you render cutout badges.
 *    - Optional emoji override renders emoji instead of SVG; clearing falls back to identicon.
 *
 * 3. R1 & S2 UI:
 *    - `SharedDomainPanel` counts non-empty tiered boards accurately (`黑板 (1/2)`, fixing `0/3` bug) and renders 3 tiers (`近况` / `已完成` / `坑`).
 *    - `extractReplySummary` strips bold `**` (including multiline & stray `**`), inline code, and Markdown links cleanly.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, title, style, icon, ...rest }: Record<string, unknown>) => (
    <button
      type="button"
      disabled={Boolean(disabled)}
      title={typeof title === 'string' ? title : undefined}
      style={style as React.CSSProperties | undefined}
      onClick={onClick as React.MouseEventHandler<HTMLButtonElement> | undefined}
      {...rest}
    >
      {icon as ReactNode}
      {children as ReactNode}
    </button>
  ),
  DisclosureRow: ({ title, children, open, onToggle, collapsedContent }: Record<string, unknown>) => (
    <div data-disclosure-row="">
      <button type="button" onClick={onToggle as React.MouseEventHandler<HTMLButtonElement> | undefined}>
        {title as ReactNode}
        {collapsedContent as ReactNode}
      </button>
      {open ? <div>{children as ReactNode}</div> : null}
    </div>
  ),
  Input: ({ value, onChange, onKeyDown, ...rest }: Record<string, unknown>) => (
    <input
      value={typeof value === 'string' ? value : ''}
      onChange={onChange as React.ChangeEventHandler<HTMLInputElement> | undefined}
      onKeyDown={onKeyDown as React.KeyboardEventHandler<HTMLInputElement> | undefined}
      {...rest}
    />
  ),
  Menu: ({ open, anchor, children, items, onSelect }: Record<string, unknown>) => (
    <div>
      {anchor as ReactNode}
      {open ? (
        <div role="menu">
          {children as ReactNode}
          {Array.isArray(items)
            ? items.map((item: { id: string; label?: ReactNode; type?: string }) =>
                item.type === 'label' || item.type === 'separator' ? null : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => { (onSelect as ((id: string) => void) | undefined)?.(item.id) }}
                  >
                    {item.label}
                  </button>
                ),
              )
            : null}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, onSelect }: Record<string, unknown>) => (
    <button type="button" role="menuitem" onClick={onSelect as React.MouseEventHandler<HTMLButtonElement> | undefined}>
      {children as ReactNode}
    </button>
  ),
  MenuSurface: ({ children, style, ...rest }: Record<string, unknown>) => (
    <div style={style as React.CSSProperties | undefined} {...rest}>{children as ReactNode}</div>
  ),
  Modal: ({ open, title, description, children, footer }: Record<string, unknown>) =>
    open ? (
      <div role="dialog" aria-label={typeof title === 'string' ? title : 'dialog'}>
        {title ? <h2>{title as ReactNode}</h2> : null}
        {description ? <p data-modal-description="">{description as ReactNode}</p> : null}
        <div>{children as ReactNode}</div>
        <div>{footer as ReactNode}</div>
      </div>
    ) : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown>) => (
    <button type="button" onClick={onClick as React.MouseEventHandler<HTMLButtonElement> | undefined} {...rest}>
      {children as ReactNode}
    </button>
  ),
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? 'idle'} />,
  Tag: ({ children, tone, ...rest }: Record<string, unknown>) => (
    <span data-tag="" data-tone={tone as string | undefined} {...rest}>{children as ReactNode}</span>
  ),
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  MarkdownText: ({ text }: { text?: string }) => <div data-md-text="">{text}</div>,
  extractMarkdownPlainText: (s: string) => s,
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
  IconSlidersTwoOutlineRegular: () => <span data-icon="sliders" />,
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

import { BotAvatar, botIdenticonSpec } from '../src/client/bot-avatar.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { extractReplySummary } from '../src/client/room-reply-card.ts'
import { en, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupDomainSnapshot,
  GroupRoomEntry,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

afterEach(() => {
  cleanup()
})

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap = { status: 'ready' as const, chat, entries: [], total: 0, fetchedAt: 2_000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async (seq: number) => ({
      kind: 'turn',
      seq,
      at: 2_000,
      message: 'step',
      output: 'done',
      stopReason: 'completed',
      blocks: [
        { kind: 'thought', text: 'Inspecting workspace diff carefully.' },
        { kind: 'tool', toolCallId: 't1', title: 'Read src/pool.ts', status: 'completed' },
      ],
    }),
  }
}

describe('D107 S1 Focus Direct View + S3 BotAvatar + S2 Tiered Board UI + Markdown', () => {
  it('S3: produces distinct deterministic identicons per botId, hides badge on idle, draws cutout badge on running/error/needs-you', () => {
    const specA = botIdenticonSpec('bot-alpha-1')
    const specB = botIdenticonSpec('bot-fork-2')
    expect(specA.signature).not.toBe(specB.signature)
    expect(specA.cells.length).toBeGreaterThanOrEqual(6)
    expect(specB.cells.length).toBeGreaterThanOrEqual(6)

    // Idle renders ZERO status badge DOM nodes!
    const idleView = render(<BotAvatar botId="bot-alpha-1" name="Reviewer" size={18} badge="idle" still />)
    expect(idleView.container.querySelector('[data-bot-avatar-svg]')).not.toBeNull()
    expect(idleView.container.querySelector('[data-bot-avatar-badge]')).toBeNull()
    idleView.unmount()

    // Running, error, and needs-you each render cutout badges
    for (const badge of ['running', 'error', 'needs-you'] as const) {
      const v = render(<BotAvatar botId="bot-alpha-1" name="Reviewer" size={20} badge={badge} still />)
      expect(v.container.querySelector(`[data-bot-avatar-badge="${badge}"]`)).not.toBeNull()
      v.unmount()
    }

    // Optional emoji override replaces SVG
    const emojiView = render(<BotAvatar botId="bot-alpha-1" name="Reviewer" avatar="🦉" size={20} badge="idle" still />)
    expect(emojiView.container.querySelector('[data-bot-avatar-emoji]')?.textContent).toBe('🦉')
    expect(emojiView.container.querySelector('[data-bot-avatar-svg]')).toBeNull()
  })

  it('S1: Focus Direct View keeps SharedDomainPanel + read-only Memory; Group Room folds 10 direct turns into 1 compact strip; zero private-chat copy', async () => {
    // Locale invariant: zero '私聊，群里看不到' anywhere in zh or en
    expect(Object.values(zh).join('\n')).not.toContain('私聊，群里看不到')
    expect(Object.values(en).join('\n')).not.toContain('hidden from groups')

    const botA: PanelBotProfile = { id: 'bot-a', name: '主架构师', purpose: '设计', model: 'claude-sonnet-4.5', effort: 'high', createdAt: 1, updatedAt: 1 }
    const botB: PanelBotProfile = { id: 'bot-b', name: '构建师', purpose: '构建', avatar: '🛠️', createdAt: 1, updatedAt: 1 }
    const chatA: PanelChat = { chatId: 'chat-a', botId: 'bot-a', groupId: 'grp-1', cwd: '/repo', active: true, lastActive: 5_000, direct: true, currentModel: 'claude-sonnet-4.5', currentEffort: 'high' }
    const chatB: PanelChat = { chatId: 'chat-b', botId: 'bot-b', groupId: 'grp-1', cwd: '/repo', active: true, lastActive: 5_000, direct: true }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '发版专题',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '主架构师' },
        { chatId: 'chat-b', displayName: '构建师' },
      ],
      createdAt: 1,
      updatedAt: 1,
    }

    // Build 1 group turn + 10 consecutive direct turns with chat-a
    const entries: GroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1_000, author: 'user', text: '@主架构师 开工检查', mentions: ['chat-a'], mentionNames: ['主架构师'] },
      { seq: 2, kind: 'reply', at: 1_500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '主架构师', cwd: '/repo', turnSeq: 1, output: '已完成初始排查。', stopReason: 'completed' },
    ]
    let seq = 3
    for (let i = 1; i <= 10; i += 1) {
      const postSeq = seq++
      entries.push({ seq: postSeq, kind: 'post', at: 2_000 + i * 100, author: 'user', text: `直聊第 ${i} 轮问题`, mentions: ['chat-a'], mentionNames: ['主架构师'], direct: true })
      entries.push({ seq: seq++, kind: 'reply', at: 2_050 + i * 100, inReplyToSeq: postSeq, chatId: 'chat-a', botId: 'bot-a', authorName: '主架构师', cwd: '/repo', turnSeq: i + 1, output: `直聊第 ${i} 轮结论。`, stopReason: 'completed' })
    }

    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      groupId: 'grp-1',
      tasks: [{
        id: 'T-1',
        title: '核验发版脚本',
        status: 'doing',
        version: 1,
        createdAt: 1_000,
        updatedAt: 2_000,
        createdBy: { chatId: 'chat-a', name: '主架构师' },
        updatedBy: { chatId: 'chat-a', name: '主架构师' },
      }],
      deletedTasks: [],
      boards: [
        {
          chatId: 'chat-a',
          authorName: '主架构师',
          botId: 'bot-a',
          content: '',
          bytes: 0,
          entries: [
            { id: 'be-1', at: 4_000, kind: 'current', text: '正在核验 macOS 公证脚本' },
            { id: 'be-2', at: 3_000, kind: 'done', text: '已完成依赖审计' },
            { id: 'be-3', at: 2_500, kind: 'pitfall', text: '不要并发运行两个 agy 进程' },
          ],
          updatedAt: 4_000,
        },
        { chatId: 'chat-b', authorName: '构建师', botId: 'bot-b', content: '', bytes: 0, entries: [] },
      ],
      fetchedAt: 5_000,
    }

    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries, revision: 22, fetchedAt: 5_000 }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      domain: { getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} },
    }

    const onFocusChat = vi.fn()
    const onSendDirectMessage = vi.fn(async () => ({ direct: true as const }))
    const readBotMemory = vi.fn(async () => '用户偏好：先跑单测再提交。\n\n<!-- dsh-bot-self -->\n## 偏好\n- 简洁结论先行')

    // 1. Group Room view: 10 direct turns MUST fold into ONE single compact strip, never replaying 10 reply cards!
    const roomView = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={[botA, botB]}
        tabVisible
        sourceFor={id => makeDetailSource(id === 'chat-a' ? chatA : chatB)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onFocusChat={onFocusChat}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const cluster = roomView.container.querySelector('[data-room-direct-cluster="chat-a"]')
    expect(cluster).not.toBeNull()
    expect(cluster?.getAttribute('data-direct-turn-count')).toBe('10')
    expect(cluster?.textContent).toContain('主架构师')
    expect(cluster?.textContent).toContain('10')
    // Only the 1 normal group reply (#2) renders as a reply card in the group stream!
    expect(roomView.container.querySelectorAll('[data-room-reply]')).toHaveLength(1)
    // SharedDomainPanel counts tiered boards accurately: 1/2 (NOT 0/2!)
    expect(roomView.container.querySelector('[data-shared-domain-section="boards"]')?.textContent).toContain('1/2')

    // D123 Decision #5: Clicking direct-cluster expands those direct turns in-place without switching to Focus Direct View!
    fireEvent.click(cluster!)
    expect(onFocusChat).not.toHaveBeenCalled()
    expect(roomView.container.querySelector('[data-room-direct-cluster="chat-a"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(roomView.container.querySelectorAll('[data-room-reply]').length).toBeGreaterThan(1)
    roomView.unmount()

    // 2. Focus Direct View: keeps SharedDomainPanel + mounts read-only Memory + locks target to chat-a + single-row header!
    const focusView = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={[botA, botB]}
        tabVisible
        focusChatId="chat-a"
        onFocusChat={onFocusChat}
        onSendDirectMessage={onSendDirectMessage}
        readBotMemory={readBotMemory}
        settings={{
          read: async () => ({ backend: 'kiro', supported: true, canChange: true }),
          change: async () => {},
        }}
        sourceFor={id => makeDetailSource(id === 'chat-a' ? chatA : chatB)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(focusView.container.querySelector('[data-room-focus-header="chat-a"]')).not.toBeNull()
    expect(focusView.container.querySelector('[data-focus-back-to-group]')).not.toBeNull()
    expect(focusView.container.querySelector('[data-focus-model-trigger]')?.textContent).toContain('claude-sonnet-4.5')
    expect(focusView.container.querySelector('[data-shared-domain-panel]')).not.toBeNull()
    expect(focusView.container.querySelector('[data-shared-domain-section="memory"]')).not.toBeNull()
    // D211: Focus Bot memory starts collapsed by default; expand to inspect read-only memory text.
    fireEvent.click(focusView.container.querySelector('[data-shared-domain-section="memory"] button')!)
    await waitFor(() => {
      expect(focusView.container.querySelector('[data-focus-bot-memory-text]')?.textContent).toContain('先跑单测再提交')
    })
    // In Focus Direct View, all 11 replies of chat-a are visible & reply bodies render directly without fold control (D123 Decision #2)
    expect(focusView.container.querySelectorAll('[data-room-reply]').length).toBe(11)
    expect(focusView.container.querySelector('[data-focus-reply-toggle]')).toBeNull()
    expect(focusView.container.querySelector('[data-room-reply-full]')).not.toBeNull()

    // Sending a message in Focus Direct View calls `onSendDirectMessage` directly (never group post!)
    const input = focusView.container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '检查公证日志' } })
    fireEvent.click(focusView.container.querySelector('[data-room-send]')!)
    await waitFor(() => {
      expect(onSendDirectMessage).toHaveBeenCalledWith('chat-a', '检查公证日志')
    })
  })

  it('Amendment ①: GroupSettingsModal shows history-visibility confirmation before first-time group join', async () => {
    const onAddMember = vi.fn(async () => {})
    const group: PanelGroupRecord = { id: 'g1', name: 'Core', hostChatId: 'c0', members: [{ chatId: 'c0' }], createdAt: 1, updatedAt: 1 }
    const candidates = [{ chatId: 'c-new', name: 'NewBot', cwd: '/repo', botId: 'bot-new' }]
    const view = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={[{ chatId: 'c0', cwd: '/repo', active: true, lastActive: 1_000, direct: true, displayName: 'Host' }]}
        candidates={candidates}
        onUpdate={async () => {}}
        onAddMember={onAddMember}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    fireEvent.click(view.container.querySelector('[data-group-candidate="c-new"] button')!)
    // Must NOT add immediately — must open Amendment ① warning confirmation dialog!
    expect(onAddMember).not.toHaveBeenCalled()
    const desc = view.container.querySelector('[data-modal-description]')?.textContent ?? ''
    expect(desc).toContain('加入后，这个 Bot 之前的对话记录将对同组成员可读。')

    fireEvent.click(view.container.querySelector('[data-group-join-history-confirm]')!)
    await waitFor(() => {
      expect(onAddMember).toHaveBeenCalledWith('g1', 'c-new', candidates[0])
    })
  })

  it('S2 SharedDomainPanel renders 3-tier board (`近况`/`已完成`/`坑`) and accurate non-empty count', () => {
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      groupId: 'grp-1',
      tasks: [],
      deletedTasks: [],
      boards: [
        {
          chatId: 'chat-a',
          authorName: 'Architect',
          botId: 'bot-a',
          content: '',
          bytes: 0,
          entries: [
            { id: 'e1', at: 3_000, kind: 'current', text: 'Current API verified.' },
            { id: 'e2', at: 2_000, kind: 'done', text: 'Finished schema review.' },
            { id: 'e3', at: 1_500, kind: 'pitfall', text: 'Avoid parallel agy runs.' },
          ],
          updatedAt: 3_000,
        },
        { chatId: 'chat-b', authorName: 'Tester', botId: 'bot-b', content: '', bytes: 0, entries: [] },
      ],
      fetchedAt: 3_000,
    }
    const { container } = render(
      <SharedDomainPanel
        domain={{ getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} }}
        wide
        t={t}
      />,
    )
    expect(container.querySelector('[data-shared-domain-section="boards"]')?.textContent).toContain('1/2')
    // D211: Boards start collapsed by default; expand to inspect 3-tier board sections.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    expect(container.querySelector('[data-board-tier-current="chat-a"]')?.textContent).toContain('Current API verified.')
    expect(container.querySelector('[data-board-tier-done="chat-a"]')?.textContent).toContain('Finished schema review.')
    expect(container.querySelector('[data-board-tier-pitfall="chat-a"]')?.textContent).toContain('Avoid parallel agy runs.')
  })

  it('Markdown cleanup: extractReplySummary strips bold/multiline bold/stray **, inline code & links cleanly', () => {
    const raw = `**核心结论**：已修复 \`write_own_board\` 的 [Schema 文档](docs/design/D109.md)，且**跨行\n加粗**与残留 ** 均不外露。\n\n详细步骤见下文。`
    const res = extractReplySummary(raw)
    expect(res.summary).not.toContain('**')
    expect(res.summary).not.toContain('`')
    expect(res.summary).not.toContain('](docs/')
    expect(res.summary).toContain('核心结论')
    expect(res.summary).toContain('Schema 文档')
    expect(res.hasMore).toBe(true)
  })
})
