// @vitest-environment jsdom
/**
 * Comprehensive verification suite for 1.9.2-A pure-frontend changes:
 * - Items 1–9: Bot Groups rename, D101-F left rail tree/search/purification/narrow rail,
 *   D101-B bot-only group candidates + convert quick direct + Memory read-only & preview removal,
 *   D101-D message styles + 736px reading column + 2-block collapsed cards,
 *   D101-E `!expanded` guard on live summary + `invoke_subagent` role title.
 * - Added ①: DSH-aligned continuous chronological conversation flow in ChatDetail & GroupRoomView
 *   (no EarlierHistory/focal split, initial bottom scroll, 24px follow/unfollow, JumpToBottom, 50-turn budget).
 * - Added ②: Empty group creation with optional Main Bot, 2-button empty room guide, and missing-host error + settings CTA.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, onClick, disabled, style, ...rest }: Record<string, unknown>) => (
    <button type="button" disabled={disabled as boolean | undefined} style={style as never} onClick={onClick as never} {...rest}>
      {children as ReactNode}
    </button>
  ),
  CodeBlock: ({ code }: { readonly code: string }) => <pre>{code}</pre>,
  CommandText: ({ command }: { readonly command: string }) => <code>{command}</code>,
  DEFAULT_DIFF_MAX_LINES: 500,
  DEFAULT_TERMINAL_MAX_LINES: 200,
  DiffBlock: () => <div data-diff-block="" />,
  DisclosureRow: ({ title, children, open, onToggle, collapsedContent, ...rest }: Record<string, unknown>) => (
    <div data-disclosure-row="" data-open={open ? '' : undefined} {...rest}>
      <button type="button" onClick={onToggle as never}>
        <span data-disclosure-title="">{title as ReactNode}</span>
        {collapsedContent as ReactNode}
      </button>
      {children as ReactNode}
    </div>
  ),
  FileTypeIcon: () => <span />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronRightOutlineRegular: () => <svg data-icon="chevron-right" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => <div />,
  Input: ({ value, onChange, onKeyDown, placeholder, ...rest }: Record<string, unknown>) => (
    <input
      value={value as string}
      placeholder={placeholder as string | undefined}
      onChange={onChange as never}
      onKeyDown={onKeyDown as never}
      {...rest}
    />
  ),
  JsonTree: ({ value }: { readonly value: unknown }) => <pre>{JSON.stringify(value)}</pre>,
  MarkdownText: ({ text, variant }: { readonly text: string; readonly variant?: string }) => (
    <div data-markdown-text="" data-variant={variant ?? 'body'}>{text}</div>
  ),
  Menu: ({ open, anchor, children, items, onSelect }: Record<string, unknown>) => (
    <div data-menu="">
      {anchor as ReactNode}
      {open ? (
        <div role="menu">
          {Array.isArray(items)
            ? items.map((item: Record<string, unknown>) => {
                if (item['type'] === 'separator') return <hr key={String(item['id'])} />
                if (item['type'] === 'label') return <div key={String(item['id'])}>{item['text'] as ReactNode}</div>
                return (
                  <button
                    key={String(item['id'])}
                    type="button"
                    role="menuitem"
                    disabled={item['disabled'] === true}
                    data-menu-id={String(item['id'])}
                    onClick={() => { (onSelect as ((id: string) => void) | undefined)?.(String(item['id'])) }}
                  >
                    {item['label'] as ReactNode}
                  </button>
                )
              })
            : (children as ReactNode)}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, onSelect, disabled }: Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled as boolean | undefined} onClick={onSelect as never}>
      {children as ReactNode}
    </button>
  ),
  MenuSurface: ({ children, ...rest }: Record<string, unknown>) => <div {...rest}>{children as ReactNode}</div>,
  Modal: ({ open, title, description, children, footer }: Record<string, unknown>) => (
    open ? (
      <div role="dialog" aria-label={title as string}>
        <h2>{title as ReactNode}</h2>
        {description ? <p>{description as ReactNode}</p> : null}
        {children as ReactNode}
        <div>{footer as ReactNode}</div>
      </div>
    ) : null
  ),
  PathLabel: ({ path }: { readonly path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown>) => (
    <button type="button" onClick={onClick as never} {...rest}>{children as ReactNode}</button>
  ),
  StateDot: ({ state }: { readonly state: string }) => <span data-state-dot={state} />,
  Switch: ({ checked, onChange }: Record<string, unknown>) => (
    <input type="checkbox" checked={checked as boolean} onChange={onChange as never} />
  ),
  Tag: ({ children, tone }: { readonly children: ReactNode; readonly tone?: string }) => (
    <span data-tag={tone ?? 'neutral'}>{children}</span>
  ),
  TerminalBlock: ({ command, output }: { readonly command?: string; readonly output?: string }) => (
    <pre>{command}{output}</pre>
  ),
  TextShimmer: ({ children }: { readonly children: ReactNode }) => <span data-shimmer="">{children}</span>,
  Tooltip: ({ children, label }: { readonly children: ReactNode; readonly label?: string }) => (
    <span data-tooltip={label}>{children}</span>
  ),
  UserMessageBubble: ({ children }: { readonly children: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { en, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { registerWorkbenchShortcut, WORKBENCH_SHORTCUT_ID } from '../src/client/AcpWorkbenchEntry.tsx'
import { GROUP_RAIL_OPEN_STORAGE_KEY, isZombieQuickDirect, MainMonitor, MONITOR_PANEL_ID } from '../src/client/MainMonitor.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { BotSettingsModal, CreateGroupModal, GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { formatToolRowTitle, TurnBlocks } from '../src/client/turn-blocks.tsx'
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
  TurnItem,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

afterEach(() => {
  cleanup()
  globalThis.localStorage?.clear()
})

const makeT = (dict: Record<PanelCopyKey, string> = zh): PanelTranslate => (key, params) => {
  let out = dict[key] ?? String(key)
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const FEATURES_SNAP = { status: 'ready' as const, features: { chatToolsEnabled: true, roles: true, workflow: false, createTool: 'acp_chat_start' } }
const FEATURES_ON: FeatureStore = {
  getSnapshot: () => FEATURES_SNAP,
  subscribe: () => () => {},
}

function makeChat(overrides: Partial<PanelChat> & { readonly chatId: string }): PanelChat {
  return {
    chatId: overrides.chatId,
    backend: 'agy',
    backendDisplay: 'Antigravity',
    cwd: '/Users/dev/project-a',
    remoteSessionId: `remote-${overrides.chatId}`,
    active: true,
    createdAt: 1_700_000_000_000,
    lastActive: 1_700_000_010_000,
    turnCount: 2,
    direct: true,
    ...overrides,
  }
}

function makeDetailSource(snap: DetailSnapshot, overrides?: Partial<DetailSource>): DetailSource {
  let current = snap
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh: async () => {},
    loadMore: overrides?.loadMore ?? (async () => {}),
    loadEntry: overrides?.loadEntry ?? (async (seq) => ({
      kind: 'turn',
      seq,
      at: 1_700_000_000_000 + seq * 1000,
      message: `User prompt #${seq}`,
      output: `Full reply #${seq}`,
      stopReason: 'completed',
      durationMs: 1200,
      blocks: [
        { kind: 'thought', text: `Thought for turn ${seq}` },
        { kind: 'tool', toolCallId: `tc-${seq}`, name: 'read', title: 'Read file', status: 'completed' },
        { kind: 'text', text: `Full reply #${seq}` },
      ],
    })),
    ...(overrides ? {
      __set: (next: DetailSnapshot) => {
        current = next
        for (const fn of listeners) fn()
      },
    } : {}),
  } as DetailSource
}

function makeRoomSource(snap: GroupRoomSnapshot): GroupRoomSourceFace {
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

function makeWbSource(snap: WorkbenchStateSnapshot): WorkbenchStateSourceFace {
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

function makeWorkbenchActions() {
  return {
    start: vi.fn(async () => ({ chatId: 'chat-new' })),
    send: vi.fn(async () => ({ direct: true as const })),
    steer: vi.fn(async () => ({ queued: true })),
    close: vi.fn(async () => {}),
    purge: vi.fn(async () => ({})),
    settings: {
      read: vi.fn(async () => ({ models: [], efforts: [], source: 'unreported' as const })),
      setModel: vi.fn(async () => {}),
      setEffort: vi.fn(async () => {}),
    },
    createBot: vi.fn(async (input: { readonly name: string; readonly purpose?: string; readonly defaultCwd?: string }) => ({
      bot: { id: 'bot-created', name: input.name, purpose: input.purpose ?? '', defaultCwd: input.defaultCwd, createdAt: 1, updatedAt: 1 },
      chat: { chatId: 'chat-created' },
    })),
    updateBot: vi.fn(async () => ({ id: 'bot-1', name: 'Bot 1', purpose: '', createdAt: 1, updatedAt: 1 })),
    readBotMemory: vi.fn(async () => '# Remembered facts\n- Read-only note'),
    startBotChat: vi.fn(async () => ({ chatId: 'chat-bot-new' })),
    deleteBot: vi.fn(async () => {}),
    createGroup: vi.fn(async (input: { readonly name: string; readonly hostChatId?: string; readonly members?: readonly { readonly chatId: string }[] }) => ({
      id: 'grp-new',
      name: input.name,
      ...(input.hostChatId === undefined ? {} : { hostChatId: input.hostChatId }),
      members: input.members ?? [],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    })),
    updateGroup: vi.fn(async () => ({ id: 'grp-1', name: 'G1', members: [], createdAt: 1, updatedAt: 1, revision: 2 })),
    addGroupMember: vi.fn(async () => ({ id: 'grp-1', name: 'G1', members: [], createdAt: 1, updatedAt: 1, revision: 2 })),
    removeGroupMember: vi.fn(async () => ({ id: 'grp-1', name: 'G1', members: [], createdAt: 1, updatedAt: 1, revision: 2 })),
    deleteGroup: vi.fn(async () => {}),
    postGroupMessage: vi.fn(async () => ({ wokenChatIds: ['chat-a'], skipped: [] })),
    retryGroupReply: vi.fn(async () => ({ retriedChatId: 'chat-a', inReplyToSeq: 1 })),
    stopChat: vi.fn(async () => ({ stopped: true })),
  }
}

describe('1.9.2-A Item 1: Bot Groups rename & shortcut aliases', () => {
  it('renames zh/en titles & shortcut labels while keeping MONITOR_PANEL_ID and ⌘⌥A unchanged', () => {
    expect(MONITOR_PANEL_ID).toBe('acp-monitor')
    expect(WORKBENCH_SHORTCUT_ID).toBe('acpResume.workbench.toggle')
    expect(zh.monitorPanelLabel).toBe('Bot 群组')
    expect(zh.workbenchEntryLabel).toBe('Bot 群组')
    expect(zh.workbenchTitle).toBe('Bot 群组')
    expect(zh.monitorTitle).toBe('Bot 群组')
    expect(zh.workbenchShortcutLabel).toBe('打开或关闭 Bot 群组')
    expect(en.monitorPanelLabel).toBe('Bot Groups')
    expect(en.workbenchEntryLabel).toBe('Bot Groups')
    expect(en.workbenchTitle).toBe('Bot Groups')
    expect(en.monitorTitle).toBe('Bot Groups')

    const registered: Record<string, unknown>[] = []
    registerWorkbenchShortcut({
      shortcuts: { register: (cmd) => { registered.push(cmd as Record<string, unknown>); return () => {} } },
      layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) }, selectPanel: () => {} },
      label: () => zh.workbenchShortcutLabel,
    })
    expect(registered).toHaveLength(1)
    expect(registered[0]?.['aliases']).toEqual(expect.arrayContaining(['bot 群组', 'bot groups', 'acp', 'ACP 工作台']))
  })
})

describe('1.9.2-A Items 2, 3, 4, 6: Left rail purification, tree fold/search, breadcrumb, narrow rail & Bot-only candidates', () => {
  it('purifies owned chats, folds zombies into Other, nests members under groups (unmounted when collapsed), supports search & breadcrumb, and widens rail with frame-leading-clearance', () => {
    const t = makeT(zh)
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计架构师', purpose: '负责系统架构', defaultCwd: '/Users/dev/kwork', createdAt: 1, updatedAt: 1 }
    const botB: PanelBotProfile = { id: 'bot-b', name: '竞品分析架构师', purpose: '源码取证', defaultCwd: '/Users/dev/open', createdAt: 1, updatedAt: 1 }
    const botIdle: PanelBotProfile = { id: 'bot-idle', name: '未入组审查员', purpose: '代码评审', defaultCwd: '/Users/dev/review', createdAt: 1, updatedAt: 1 }
    const botGroup2: PanelBotProfile = { id: 'bot-g2', name: '订单迁移助手', purpose: '迁移脚本', defaultCwd: '/Users/dev/orders', createdAt: 1, updatedAt: 1 }

    const chatA = makeChat({ chatId: 'chat-a', botId: 'bot-a', groupId: 'grp-1', cwd: '/Users/dev/kwork', inFlight: { message: 'hi', startedAt: 1000, groupId: 'grp-1' } })
    const chatB = makeChat({ chatId: 'chat-b', botId: 'bot-b', groupId: 'grp-1', cwd: '/Users/dev/open' })
    const chatIdle = makeChat({ chatId: 'chat-idle', botId: 'bot-idle', cwd: '/Users/dev/review' })
    const chatG2 = makeChat({ chatId: 'chat-g2', botId: 'bot-g2', groupId: 'grp-2', cwd: '/Users/dev/orders', active: false })
    const chatQuick = makeChat({ chatId: 'chat-quick', label: '临时调试', cwd: '/Users/dev/tmp', turnCount: 3 })
    const chatZombie = makeChat({ chatId: 'chat-zombie', active: false, turnCount: 0, label: undefined, cwd: '/Users/dev/z' })
    // Session-owned chats that MUST NEVER appear in d100Enabled left rail!
    const ownedActive = makeChat({ chatId: 'chat-owned-1', ownerSessionId: 'session-12345678', direct: false, role: 'reviewer' })
    const ownedReleased = makeChat({ chatId: 'chat-owned-2', ownerSessionId: 'session-87654321', active: false, direct: false })

    expect(isZombieQuickDirect(chatZombie)).toBe(true)
    expect(isZombieQuickDirect(chatQuick)).toBe(false)

    const group1: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Toolhub 专题',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '主设计架构师' },
        { chatId: 'chat-b', displayName: '竞品分析架构师' },
      ],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }
    const group2: PanelGroupRecord = {
      id: 'grp-2',
      name: '订单迁移',
      hostChatId: 'chat-g2',
      members: [{ chatId: 'chat-g2', displayName: '订单迁移助手' }],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }

    const chatsSnap: ChatsSnapshot = {
      status: 'ready',
      chats: [chatA, chatB, chatIdle, chatG2, chatQuick, chatZombie, ownedActive, ownedReleased],
      fetchedAt: 1_700_000_020_000,
    }
    const readSessionTitle = vi.fn(() => 'Should never be called in D100 mode')
    const wbActions = makeWorkbenchActions()

    const { container } = render(
      <MainMonitor
        features={FEATURES_ON}
        useChats={sel => sel(chatsSnap)}
        sourceFor={chatId => makeDetailSource({ status: 'ready', chat: chatsSnap.chats.find(c => c.chatId === chatId), entries: [], total: 0, fetchedAt: 1_700_000_020_000 })}
        workbenchState={makeWbSource({ status: 'ready', bots: [botA, botB, botIdle, botGroup2], groups: [group1, group2] })}
        groupRoomSourceFor={gid => makeRoomSource({ status: 'ready', group: gid === 'grp-1' ? group1 : group2, entries: [], fetchedAt: 1_700_000_020_000 })}
        workbench={wbActions}
        readSessionTitle={readSessionTitle}
        t={t}
      />,
    )

    const rail = container.querySelector('[data-monitor-list]') as HTMLElement
    const railHeader = container.querySelector('[data-monitor-rail-header]') as HTMLElement
    const railTitle = container.querySelector('[data-monitor-rail-title]') as HTMLElement
    const railSummary = container.querySelector('[data-monitor-summary]') as HTMLElement

    // Item 6 + DESIGN-SYSTEM §七: Narrow rail width (244px) includes `--dsh-frame-leading-clearance`; header paddingLeft is fixed 14px; title/summary nowrap.
    expect(rail.style.width).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')
    expect(railHeader.style.paddingLeft).toBe('14px')
    expect(railTitle.style.whiteSpace).toBe('nowrap')
    expect(railSummary.style.whiteSpace).toBe('nowrap')
    expect(railTitle.textContent).toBe('Bot 群组')

    // Item 2: ZERO owned chats rendered in left rail & readSessionTitle skipped!
    expect(rail.querySelector('[data-monitor-chat="chat-owned-1"]')).toBeNull()
    expect(rail.querySelector('[data-monitor-chat="chat-owned-2"]')).toBeNull()
    expect(rail.querySelector('[data-monitor-released]')).toBeNull()
    expect(readSessionTitle).not.toHaveBeenCalled()

    // Group 1 (selected & running) is expanded by default; Group 2 (all-idle non-selected) is collapsed & UNMOUNTED (D62/D77)!
    expect(rail.querySelector('[data-group-member-list="grp-1"]')).not.toBeNull()
    expect(rail.querySelector('[data-group-member-row="chat-a"]')).not.toBeNull()
    expect(rail.querySelector('[data-group-member-list="grp-2"]')).toBeNull()
    expect(rail.querySelector('[data-group-member-row="chat-g2"]')).toBeNull()

    // Manual toggle persists to localStorage.
    fireEvent.click(rail.querySelector('[data-group-toggle="grp-2"]')!)
    expect(rail.querySelector('[data-group-member-list="grp-2"]')).not.toBeNull()
    expect(JSON.parse(globalThis.localStorage.getItem(GROUP_RAIL_OPEN_STORAGE_KEY) ?? '{}')['grp-2']).toBe(true)

    // Ungrouped bot section shows ONLY ungrouped bots; zombie quick direct folds into collapsed "Other".
    expect(rail.querySelector('[data-workbench-section="ungrouped-bots"] [data-bot-row="bot-idle"]')).not.toBeNull()
    expect(rail.querySelector('[data-workbench-section="ungrouped-bots"] [data-bot-row="bot-a"]')).toBeNull()
    expect(rail.querySelector('[data-workbench-section="quick-direct"] [data-monitor-chat="chat-quick"]')).not.toBeNull()
    expect(rail.querySelector('[data-workbench-section="quick-direct"] [data-monitor-chat="chat-zombie"]')).toBeNull()
    expect(rail.querySelector('[data-workbench-section="other"]')).not.toBeNull()
    expect(rail.querySelector('[data-workbench-section="other"] [data-monitor-chat="chat-zombie"]')).toBeNull()

    // Search via `/` shortcut temporarily expands matching group and filters members; Esc clears.
    const root = container.querySelector('[data-acp-main-monitor]') as HTMLElement
    fireEvent.keyDown(root, { key: '/' })
    const searchInput = rail.querySelector('[data-workbench-search]') as HTMLInputElement
    expect(document.activeElement).toBe(searchInput)
    fireEvent.change(searchInput, { target: { value: '源码取证' } })
    expect(rail.querySelector('[data-group-member-row="chat-b"]')).not.toBeNull()
    expect(rail.querySelector('[data-group-member-row="chat-a"]')).toBeNull()
    expect(rail.querySelector('[data-group-tree="grp-2"]')).toBeNull()
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    expect(searchInput.value).toBe('')

    // Clicking a member row under a group opens Bot group session with `← 回到组` breadcrumb & `<Group> · <Bot>` heading; clicking returns to room!
    fireEvent.click(rail.querySelector('[data-group-member-row="chat-b"]')!)
    const breadcrumb = container.querySelector('[data-detail-breadcrumb]') as HTMLElement
    expect(breadcrumb).not.toBeNull()
    expect(breadcrumb.textContent).toContain(zh.workbenchBackToGroup)
    expect(container.querySelector('[data-breadcrumb-current]')?.textContent).toContain('Toolhub 专题')
    expect(container.querySelector('[data-breadcrumb-current]')?.textContent).toContain('竞品分析架构师')
    fireEvent.click(container.querySelector('[data-breadcrumb-group="grp-1"]')!)
    expect(container.querySelector('[data-group-room="grp-1"]')).not.toBeNull()

    // Item 4: Group settings candidates contain ONLY ungrouped Bots (ZERO bare quick-direct `chat-quick`!), plus "Convert quick direct" link.
    fireEvent.click(container.querySelector('[data-room-settings]')!)
    const candidatesBox = container.querySelector('[data-group-candidates]') as HTMLElement
    expect(candidatesBox.querySelector('[data-group-candidate="chat-idle"]')).not.toBeNull()
    expect(candidatesBox.querySelector('[data-group-candidate="chat-quick"]')).toBeNull()
    expect(candidatesBox.querySelector('[data-group-candidate="chat-zombie"]')).toBeNull()
    const convertBtn = container.querySelector('[data-convert-quick-direct]') as HTMLButtonElement
    expect(convertBtn).not.toBeNull()
    fireEvent.click(convertBtn)
    // Opens CreateBotModal pre-filled with quick direct's name!
    const botNameInput = container.querySelector('[data-bot-name-input]') as HTMLInputElement
    expect(botNameInput.value).toBe('临时调试')
  })
})

describe('1.9.2-A Items 5, 7, 8, 9 & Added ②: Message style, Memory read-only, no duplicate live thought, invoke_subagent title, and empty group', () => {
  it('removes "你" row, sets 400 weight on user text & @mentions, enforces 736px reading column, 2-block collapsed cards, and hides live summary when expanded', () => {
    const t = makeT(zh)
    const botA: PanelBotProfile = { id: 'bot-a', name: '架构师', purpose: '', defaultCwd: '/Users/dev/app', createdAt: 1, updatedAt: 1 }
    const chatA = makeChat({
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      cwd: '/Users/dev/app',
      inFlight: { message: 'check', startedAt: 1_700_000_000_000, groupId: 'grp-1' },
    })
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '设计组',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: '架构师' }],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 1_700_000_010_000,
      entries: [
        { kind: 'post', seq: 1, at: 1_700_000_001_000, text: '@架构师 请核对样式', mentions: ['chat-a'], mentionNames: ['架构师'] },
        {
          kind: 'reply',
          seq: 2,
          at: 1_700_000_005_000,
          inReplyToSeq: 1,
          chatId: 'chat-a',
          botId: 'bot-a',
          authorName: '架构师',
          cwd: '/Users/dev/app',
          turnSeq: 1,
          output: '正文已对齐。',
          stopReason: 'completed',
          durationMs: 4000,
        },
      ],
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource(snap)}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => makeDetailSource({ status: 'ready', chat: chatA, entries: [], total: 0 })}
        followTurn={(_id, _at, listener) => {
          listener({
            kind: 'snapshot',
            text: '',
            truncated: false,
            blocks: [
              { kind: 'thought', text: 'Subagent evidence retrieved with precise file locations.' },
            ],
          })
          return () => {}
        }}
        onPostMessage={async () => ({ wokenChatIds: ['chat-a'], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Item 5: No "你" author header; user text & @mention both fontWeight 400; 736px reading column; zero save-memory button.
    const postRow = container.querySelector('[data-room-post="1"]') as HTMLElement
    expect(postRow.textContent).not.toContain('你')
    const userText = postRow.querySelector('[data-conversation-user-text]') as HTMLElement
    expect(userText.style.fontWeight).toBe('400')
    expect(userText.style.fontFamily).toBe('var(--dsw-font-family)')
    // 1.9.3: Bubble contains pure user text (ZERO `@` capsules inside bubble); target moves to outside footer tag.
    expect(postRow.querySelector('[data-room-mention]')).toBeNull()
    expect(postRow.querySelector('[data-room-target-badge]')?.textContent).toContain('架构师')
    expect(postRow.style.maxWidth).toBe('var(--dsh-chat-content-width, 736px)')

    // Settled reply card: collapsed has strictly 2 direct children (header + body), zero save-memory button!
    const replyCard = container.querySelector('[data-room-reply="2"]') as HTMLElement
    expect(replyCard.children.length).toBe(2)
    expect(replyCard.querySelector('[data-room-save-memory]')).toBeNull()
    const replyBody = replyCard.querySelector('[data-room-reply-body]') as HTMLElement
    expect(replyBody.style.maxWidth).toBe('var(--dsh-chat-content-width, 736px)')

    // Item 8: Running card collapsed shows live summary (no live process); expanded shows live process and HIDES live summary!
    const runningCard = container.querySelector('[data-room-running-card="chat-a"]') as HTMLElement
    expect(runningCard.querySelector('[data-room-live-summary="chat-a"]')).not.toBeNull()
    expect(runningCard.querySelector('[data-room-live-process]')).toBeNull()
    fireEvent.click(runningCard.querySelector('[data-room-process-toggle]')!)
    expect(runningCard.querySelector('[data-room-live-process]')).not.toBeNull()
    expect(runningCard.querySelector('[data-room-live-summary="chat-a"]')).toBeNull()
  })

  it('Item 7: BotSettingsModal renders MEMORY.md read-only and omits memory from onSave patch', async () => {
    const t = makeT(zh)
    const onSave = vi.fn(async () => {})
    const bot: PanelBotProfile = { id: 'bot-1', name: '架构师', purpose: '设计', defaultCwd: '/Users/dev/app', createdAt: 1, updatedAt: 1 }
    const { container } = render(
      <BotSettingsModal
        open
        bot={bot}
        readMemory={async () => 'Bot-maintained conclusions'}
        onSave={onSave}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(container.querySelector('[data-bot-memory-readonly]')?.textContent).toContain('Bot-maintained conclusions')
    })
    expect(container.querySelector('[data-bot-memory-input]')).toBeNull()
    fireEvent.click(container.querySelector('[data-bot-settings-save]')!)
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave).toHaveBeenCalledWith('bot-1', { name: '架构师', purpose: '设计', backend: null, model: null, effort: null })
    expect(Object.keys((onSave.mock.calls[0] as unknown[])[1] as Record<string, unknown>)).not.toContain('memory')
  })

  it('Item 9: formats invoke_subagent with rawInput.Role as "派发子 agent · <Role>" and keeps original when Role is absent', () => {
    const t = makeT(zh)
    expect(formatToolRowTitle({
      kind: 'tool',
      toolCallId: 'c1',
      name: 'invoke_subagent',
      title: 'Run invoke_subagent',
      status: 'completed',
      rawInput: { Role: 'Package Version Reader', TypeName: 'research' },
    }, '', t)).toBe('派发子 agent · Package Version Reader')

    expect(formatToolRowTitle({
      kind: 'tool',
      toolCallId: 'c2',
      name: 'invoke_subagent',
      title: 'Run invoke_subagent',
      status: 'completed',
      rawInput: { TypeName: 'research' },
    }, '', t)).toBe('Run invoke_subagent')

    const { container } = render(
      <TurnBlocks
        blocks={[{
          kind: 'tool',
          toolCallId: 'c1',
          name: 'invoke_subagent',
          title: 'Run invoke_subagent',
          status: 'completed',
          rawInput: { Role: '源码取证专员' },
        }]}
        t={t}
      />,
    )
    expect(container.textContent).toContain('派发子 agent · 源码取证专员')
  })

  it('Added ②: allows creating an empty group without Main Bot, shows 2-button empty room guide, and blocks unmentioned posts without Main Bot with Settings CTA', async () => {
    const t = makeT(zh)
    const onCreate = vi.fn(async () => {})
    const { container: modalDom } = render(
      <CreateGroupModal open candidates={[]} onCreate={onCreate} onClose={() => {}} t={t} />,
    )
    fireEvent.change(modalDom.querySelector('[data-group-name-input]')!, { target: { value: '空协作组' } })
    const submitBtn = modalDom.querySelector('[data-create-group-submit]') as HTMLButtonElement
    expect(submitBtn.disabled).toBe(false)
    fireEvent.click(submitBtn)
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
    expect(onCreate).toHaveBeenCalledWith({ name: '空协作组', memberChatIds: [] })

    cleanup()

    const emptyGroup: PanelGroupRecord = { id: 'grp-empty', name: '空协作组', members: [], createdAt: 1, updatedAt: 1, revision: 1 }
    const onCreateBotInGroup = vi.fn()
    const onOpenGroupSettings = vi.fn()
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: [], skipped: [] }))
    const { container: roomDom } = render(
      <GroupRoomView
        group={emptyGroup}
        source={makeRoomSource({ status: 'ready', group: emptyGroup, entries: [], fetchedAt: 1000 })}
        chats={[]}
        bots={[]}
        tabVisible
        sourceFor={() => makeDetailSource({ status: 'ready', entries: [], total: 0 })}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={onOpenGroupSettings}
        onCreateBotInGroup={onCreateBotInGroup}
        t={t}
      />,
    )
    expect(roomDom.querySelector('[data-room-empty]')?.textContent).toContain('这个组还没有成员')
    fireEvent.click(roomDom.querySelector('[data-room-empty-new-bot]')!)
    expect(onCreateBotInGroup).toHaveBeenCalledWith(emptyGroup)
    fireEvent.click(roomDom.querySelector('[data-room-empty-add-bot]')!)
    expect(onOpenGroupSettings).toHaveBeenCalledTimes(1)

    // Posting without @ when hostChatId is missing rejects with error + "去设置" button and keeps draft!
    const input = roomDom.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '没人承接的问题' } })
    fireEvent.click(roomDom.querySelector('[data-room-send]')!)
    expect(onPostMessage).not.toHaveBeenCalled()
    expect(input.value).toBe('没人承接的问题')
    expect(roomDom.querySelector('[data-room-post-error]')?.textContent).toContain('默认接话')
    fireEvent.click(roomDom.querySelector('[data-room-error-open-settings]')!)
    expect(onOpenGroupSettings).toHaveBeenCalledTimes(2)
  })
})

describe('1.9.2-A Added ①: Continuous chronological conversation flow in ChatDetail (DSH alignment)', () => {
  it('renders 3+ turns chronologically without EarlierHistory/FocalTurn folding, lands at bottom, stops following on scroll-up with JumpToBottom, and enforces single expanded process', async () => {
    const t = makeT(zh)
    const chat = makeChat({ chatId: 'chat-multi', turnCount: 3 })
    const turns: TurnItem[] = [1, 2, 3].map(seq => ({
      kind: 'turn',
      seq,
      at: 1_700_000_000_000 + seq * 1000,
      message: `问题 ${seq}`,
      output: `完整回复正文 ${seq}`,
      stopReason: 'completed',
      durationMs: 1500,
      blockCount: 2,
      messageMore: false,
      outputMore: false,
    }))
    const source = makeDetailSource({ status: 'ready', chat, entries: turns, total: 3, fetchedAt: 1_700_000_010_000 })
    const { container } = render(
      <ChatDetailBody
        chatId="chat-multi"
        source={source}
        tabVisible
        t={t}
      />,
    )

    // ZERO EarlierHistory or focal-turn splitting; all 3 turns' replies are visible in chronological order!
    expect(container.querySelector('[data-earlier]')).toBeNull()
    expect(container.querySelector('[data-focal-turn]')).toBeNull()
    const rows = [...container.querySelectorAll('[data-turn-row]')]
    expect(rows.map(r => r.getAttribute('data-turn-row'))).toEqual(['1', '2', '3'])
    expect(container.textContent).toContain('完整回复正文 1')
    expect(container.textContent).toContain('完整回复正文 2')
    expect(container.textContent).toContain('完整回复正文 3')

    // Process blocks start unmounted across ALL turns; expanding one keeps at most 1 mounted!
    expect(container.querySelectorAll('[data-turn-process-body]').length).toBe(0)
    fireEvent.click(rows[0]!.querySelector('[data-room-process-toggle]')!)
    await waitFor(() => expect(container.querySelectorAll('[data-turn-process-body]').length).toBe(1))
    fireEvent.click(rows[2]!.querySelector('[data-room-process-toggle]')!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-process-body]').length).toBe(1)
      expect(rows[0]!.querySelector('[data-turn-process-body]')).toBeNull()
      expect(rows[2]!.querySelector('[data-turn-process-body]')).not.toBeNull()
    })

    // Verify initial bottom landing AND in-flight follow/unfollow/re-follow using a fresh running chat with real scrollHeight!
    let mockScrollHeight = 2000
    let scrollTopValue = 0
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => mockScrollHeight })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set: (v: number) => { scrollTopValue = v },
    })
    try {
      const runningChat = makeChat({ chatId: 'chat-scroll-live', turnCount: 2, inFlight: { message: '流式任务', startedAt: 1_700_000_020_000 } })
      const runningEntries = [
        ...turns.slice(0, 2),
        { kind: 'running' as const, startedAt: 1_700_000_020_000, message: '流式任务' },
      ]
      let pushFrame!: (frame: { kind: 'snapshot'; seq: number; text: string; truncated: boolean; blocks: readonly { kind: 'text'; text: string }[] }) => void
      const followTurn = (_id: string, _at: number, listener: typeof pushFrame) => {
        pushFrame = listener
        return () => {}
      }
      const liveSrc = makeDetailSource({ status: 'ready', chat: runningChat, entries: runningEntries, total: 2, fetchedAt: 1_700_000_021_000 })
      const { container: liveDom } = render(
        <ChatDetailBody
          chatId="chat-scroll-live"
          source={liveSrc}
          follow={followTurn}
          tabVisible
          t={t}
        />,
      )
      // Initial open MUST land in the reading zone (NOT stuck at 0, and NOT slammed flush to scrollHeight)!
      expect(scrollTopValue).toBeGreaterThan(0)
      expect(scrollTopValue).toBeLessThan(mockScrollHeight)
      const initialLandingTop = scrollTopValue

      // Live frame growing past the 78% reading limit gently tracks downward while following tail.
      mockScrollHeight = 2600
      act(() => {
        pushFrame({ kind: 'snapshot', seq: 1, text: '第一段流式输出', truncated: false, blocks: [{ kind: 'text', text: '第一段流式输出' }] })
      })
      expect(scrollTopValue).toBeGreaterThan(initialLandingTop)

      // User scrolls up to read turn 1 (contentEnd well below viewport bottom).
      const scroller = liveDom.querySelector('[data-detail-scroll]') as HTMLDivElement
      scrollTopValue = 100
      fireEvent.scroll(scroller)
      expect(liveDom.querySelector('[data-jump-to-bottom]')).not.toBeNull()

      // Subsequent live frame MUST NOT force scroll back to bottom while user is reading history!
      mockScrollHeight = 2900
      act(() => {
        pushFrame({ kind: 'snapshot', seq: 2, text: '第二段流式输出', truncated: false, blocks: [{ kind: 'text', text: '第二段流式输出' }] })
      })
      expect(scrollTopValue).toBe(100)
      expect(liveDom.querySelector('[data-jump-to-bottom]')).not.toBeNull()

      // Clicking JumpToBottom returns to the reading zone, hides the floating button, and re-enables tail following.
      fireEvent.click(liveDom.querySelector('[data-jump-to-bottom]')!)
      expect(scrollTopValue).toBeGreaterThan(100)
      expect(liveDom.querySelector('[data-jump-to-bottom]')).toBeNull()
      const afterJumpTop = scrollTopValue
      mockScrollHeight = 3400
      act(() => {
        pushFrame({ kind: 'snapshot', seq: 3, text: '第三段流式输出', truncated: false, blocks: [{ kind: 'text', text: '第三段流式输出' }] })
      })
      expect(scrollTopValue).toBeGreaterThan(afterJumpTop)
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight)
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight)
      if (origScrollTop) Object.defineProperty(HTMLElement.prototype, 'scrollTop', origScrollTop)
    }
  })

  it('handles 50 turns smoothly with zero TurnBlocks mounted by default and top LoadOlder pagination', () => {
    const t = makeT(zh)
    const chat = makeChat({ chatId: 'chat-50', turnCount: 70 })
    const turns: TurnItem[] = Array.from({ length: 50 }, (_, idx) => ({
      kind: 'turn',
      seq: idx + 21,
      at: 1_700_000_000_000 + idx * 1000,
      message: `Prompt ${idx + 21}`,
      output: `Reply ${idx + 21}`,
      stopReason: 'completed',
      blockCount: 4,
      messageMore: false,
      outputMore: false,
    }))
    const loadMore = vi.fn(async () => {})
    const source = makeDetailSource({ status: 'ready', chat, entries: turns, total: 70, fetchedAt: 1_700_000_100_000 }, { loadMore })
    const { container } = render(
      <ChatDetailBody chatId="chat-50" source={source} tabVisible t={t} />,
    )
    // D103 virtualization: total=50 turns tracked, off-viewport turns unmounted (< 25 mounted in DOM) with zero TurnBlocks mounted!
    const vFlow = container.querySelector('[data-virtual-flow]')!
    expect(Number(vFlow.getAttribute('data-virtual-total'))).toBe(50)
    const mountedTurns = container.querySelectorAll('[data-turn-row]').length
    expect(mountedTurns).toBeGreaterThan(0)
    expect(mountedTurns).toBeLessThan(25)
    expect(container.querySelectorAll('[data-turn-process-body]').length).toBe(0)
    const olderBtn = container.querySelector('[data-chat-load-older] button') as HTMLButtonElement
    expect(olderBtn).not.toBeNull()
    fireEvent.click(olderBtn)
    expect(loadMore).toHaveBeenCalledTimes(1)
  })
})
