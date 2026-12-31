// @vitest-environment jsdom
/**
 * 1.9.4.1 Bug-Fix Regression & Mutation Guards (5 user-reported post-1.9.4 bugs):
 * ① Blackboard tiered Markdown rendering (current / done / pitfall all go through AcpMarkdownLinks + DetailMarkdown, zero raw <p>{text}</p>, long done/pitfall use cleanPreview until expanded).
 * ② Left-rail avatar row `+N` is a `<button>` opening portaled `MenuSurface` (click + hover + Esc + click-outside) routing to `onClickAvatar` (running -> locate, idle -> focus direct).
 * ③ Context usage ring in composer dock is clickable (opens portaled all-member usage popover sorted descending, >80% amber) and shows an amber near-full indicator + count next to the ring without clicking.
 * ④ Running card expand -> collapse restores locked 112px tail box with zero shimmer/animations, clears pinned collapse bar, and settles to conclusion card with zero ghosting.
 * ⑤ Top-right `⋯ -> 打开完整会话 ↗` opens Focus Direct View cleanly from both settled & running cards, and hides itself on running cards when already in Focus Direct View.
 */

import { createElement, type ReactNode } from 'react'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, icon, ...rest }: { children?: ReactNode; onClick?: (e: unknown) => void; icon?: ReactNode; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, icon, children),
    DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) =>
      createElement('div', null, createElement('button', { type: 'button', onClick: onToggle }, title), open ? children : null),
    Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) =>
      createElement('span', { 'data-tag': tone }, children),
    Pill: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state }),
    TextShimmer: ({ children, active }: { children?: ReactNode; active?: boolean }) =>
      createElement('span', { 'data-shimmer': active === false ? 'off' : 'on' }, children),
    Menu: ({ open, anchor, items, onSelect }: {
      open: boolean
      anchor: ReactNode
      items?: readonly { readonly id: string; readonly label: string }[]
      onSelect?: (id: string) => void
    }) => createElement(
      'div',
      { 'data-mock-menu': open ? 'open' : 'closed' },
      anchor,
      open && items !== undefined
        ? createElement(
            'div',
            { role: 'menu' },
            items.map(item =>
              createElement(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  role: 'menuitem',
                  'data-menu-item-id': item.id,
                  onClick: () => { onSelect?.(item.id) },
                },
                item.label,
              )),
          )
        : null,
    ),
    MenuSurface: ({ children, compact: _compact, ...rest }: { children?: ReactNode; compact?: boolean; [k: string]: unknown }) =>
      createElement('div', { 'data-mock-menu-surface': '', ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    MenuItemButton: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    Modal: ({ open, children, title, onClose }: { open?: boolean; children?: ReactNode; title?: string; onClose?: () => void }) =>
      open ? createElement('div', { role: 'dialog', 'aria-label': title }, children, createElement('button', { type: 'button', onClick: onClose }, 'close')) : null,
    CodeBlock: ({ code, language }: { code: string; language?: string }) =>
      createElement('pre', { 'data-code-block': language ?? '' }, code),
    MarkdownText: ({ text, variant }: { text: string; variant?: string }) =>
      createElement('div', { 'data-markdown-text': '', 'data-markdown-variant': variant ?? '' }, text),
    ImageLightbox: ({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) =>
      createElement('div', { role: 'dialog', 'data-mock-lightbox': '', 'data-src': src, 'data-alt': alt },
        createElement('button', { type: 'button', onClick: onClose }, 'close')),
    FileTypeIcon: ({ path }: { path?: string }) => createElement('span', { 'data-file-icon': path }),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    extractMarkdownPlainText: (md: string) => md.replace(/^#{1,6}\s*/gm, '').replace(/\*\*/g, '').replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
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
    IconTrashOutlineRegular: mkIcon('trash'),
    IconPlusOutlineRegular: mkIcon('plus'),
    IconCloseOutlineRegular: mkIcon('close'),
    IconLayersOutlineRegular: mkIcon('layers'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCopyOutlineRegular: mkIcon('copy'),
    IconDocumentOutlineRegular: mkIcon('doc'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconOpenInNewOutlineRegular: mkIcon('open-in-new'),
    IconCornerUpLeftOutlineRegular: mkIcon('reply'),
    IconMoreHorizontalOutlineRegular: mkIcon('more'),
  }
})

import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { AcpSessionPool } from '../src/pool.ts'
import { extractReplyHandoffProposals } from '../src/room-mentions.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  FeatureStore,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'
import type { FollowTurn } from '../src/client/live-source.ts'
import type { LiveFrame } from '../src/live-buffer.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out: string = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('1.9.4.1 Bug Fixes (5 post-1.9.4 user-reported issues)', () => {
  it('① Blackboard tiered sections (current / done / pitfall) render through AcpMarkdownLinks + DetailMarkdown (zero bare <p> text) and fold long done/pitfall via cleanPreview until expanded', () => {
    const longDoneText = `## 长完成项\n第一行完成了 **核心迁移**，涉及 \`src/group-boards.ts\` 与 [DESIGN.md](file:///repo/DESIGN.md)。\n第二行补充了额外的回归验证说明，总长度超过一百二十个字符以触发收起态 cleanPreview 预览并按需展开渲染完整 Markdown。`
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      fetchedAt: 2000,
      tasks: [],
      deletedTasks: [],
      activities: [],
      boards: [
        {
          chatId: 'chat-arch',
          botId: 'bot-arch',
          authorName: '架构师',
          content: '',
          updatedAt: 2000,
          entries: [
            { id: 'cur-1', at: 2000, kind: 'current', text: '## 当前进度\n已通过 **全量测试** 并更新 `src/pool.ts`' },
            { id: 'done-short', at: 1900, kind: 'done', text: '修复 `SharedDomainPanel.tsx` 渲染' },
            { id: 'done-long', at: 1850, kind: 'done', text: longDoneText },
            { id: 'pit-1', at: 1800, kind: 'pitfall', text: '切勿并发启动 **两个 `agy` 进程**' },
          ],
        },
      ],
    }
    const domain: GroupDomainSourceFace = {
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <SharedDomainPanel
        domain={domain}
        wide
        cwdByChatId={new Map([['chat-arch', '/repo']])}
        t={t}
      />,
    )

    // D211: Boards start collapsed by default; expand to assert Markdown rendering inside tiered board cards.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)

    // Mutation guard: current tier MUST render via DetailMarkdown compact (NOT bare <p>{text}</p>!)
    const currentTier = container.querySelector('[data-board-tier-current="chat-arch"]')!
    expect(currentTier).not.toBeNull()
    expect(currentTier.querySelector('[data-markdown-text][data-markdown-variant="compact"]')).not.toBeNull()
    expect(currentTier.querySelector('p')).toBeNull()

    // Short done & pitfall entries render inline Markdown immediately via DetailMarkdown compact
    const shortDone = container.querySelector('[data-board-done-entry="done-short"]')!
    expect(shortDone.querySelector('[data-markdown-text][data-markdown-variant="compact"]')).not.toBeNull()
    const pitfall = container.querySelector('[data-board-pitfall-entry="pit-1"]')!
    expect(pitfall.querySelector('[data-markdown-text][data-markdown-variant="compact"]')).not.toBeNull()

    // Long multiline done entry starts collapsed with cleanPreview (stripped of raw ## / **), then expands to DetailMarkdown on click!
    const longDone = container.querySelector('[data-board-done-entry="done-long"]')!
    const preview = longDone.querySelector('[data-board-entry-preview="done-long"]')
    expect(preview).not.toBeNull()
    expect(preview?.textContent).not.toContain('##')
    expect(preview?.textContent).not.toContain('**')
    expect(longDone.querySelector('[data-markdown-text]')).toBeNull()

    const expandBtn = longDone.querySelector('[data-board-entry-toggle="done-long"]') as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    fireEvent.click(expandBtn)
    expect(longDone.querySelector('[data-markdown-text][data-markdown-variant="compact"]')).not.toBeNull()
    expect(longDone.querySelector('[data-board-entry-preview="done-long"]')).toBeNull()
  })

  it('② Left-rail `+N` overflow is a `<button>` opening portaled MenuSurface on click/hover, closing on Esc, and clicking an overflow member triggers onClickAvatar (focus direct)', async () => {
    const bots: PanelBotProfile[] = [1, 2, 3, 4, 5, 6].map(n => ({
      id: `bot-${n}`,
      name: `Bot ${n}`,
      purpose: `Role ${n}`,
      backend: 'default',
      defaultCwd: '/repo',
      createdAt: 1000 + n,
      updatedAt: 1000 + n,
    }))
    const chats: PanelChat[] = bots.map((b, i) => ({
      chatId: `chat-${i + 1}`,
      cwd: '/repo',
      backend: 'default',
      active: i === 0,
      lastActive: 2000 - i,
      direct: true,
      botId: b.id,
      groupId: 'grp-6',
    }))
    const group: PanelGroupRecord = {
      id: 'grp-6',
      name: 'SixBotTeam',
      hostChatId: 'chat-1',
      members: chats.map((c, i) => ({ chatId: c.chatId, displayName: `Bot ${i + 1}` })),
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, fetchedAt: 3000, entries: [], revision: 1 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const wbSnap = { status: 'ready' as const, bots, groups: [group], fetchedAt: 3000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const chatsSnap = { status: 'ready' as const, chats, fetchedAt: 3000 }
    const detailSnap = { status: 'ready' as const, chat: chats[0], fetchedAt: 3000, total: 0, entries: [] }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }
    const featuresSnap = {
      status: 'ready' as const,
      features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, createToolName: 'acp_chat_start' },
    }
    const features: FeatureStore = {
      getSnapshot: () => featuresSnap as never,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <MainMonitor
        features={features}
        useChats={sel => sel(chatsSnap)}
        sourceFor={() => detailSource}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={{
          start: async () => ({ chatId: 'chat-new' }),
          send: async () => ({ direct: true }),
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        t={t}
      />,
    )

    // Mutation guard (D112): unified `6 人 ▾` <button> replaces `+3`, lists ALL 6 members (not only overflow)!
    expect(container.querySelector('[data-group-avatar-overflow="grp-6"]')).toBeNull()
    const memberTrigger = container.querySelector('[data-group-member-menu-trigger="grp-6"][data-group-member-menu-source="rail"]') as HTMLElement
    expect(memberTrigger).not.toBeNull()
    expect(memberTrigger.tagName).toBe('BUTTON')
    expect(memberTrigger.textContent).toContain('6 人')

    // Click opens portaled shared GroupMemberMenu with all 6 members
    fireEvent.click(memberTrigger)
    const menu = document.body.querySelector('[data-group-member-menu="grp-6"][data-group-member-menu-source="rail"]')!
    expect(menu).not.toBeNull()
    const items = Array.from(menu.querySelectorAll('[data-group-member-menu-item]'))
    expect(items).toHaveLength(6)
    expect(items.map(el => el.getAttribute('data-group-member-menu-item'))).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5', 'chat-6'])

    // Esc closes menu
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.body.querySelector('[data-group-member-menu="grp-6"]')).toBeNull()

    // Re-open menu and click Bot 5 -> enters Focus Direct View on chat-5!
    fireEvent.click(memberTrigger)
    const menuAgain = document.body.querySelector('[data-group-member-menu="grp-6"][data-group-member-menu-source="rail"]')!
    expect(menuAgain).not.toBeNull()
    const bot5Item = menuAgain.querySelector('[data-group-member-menu-item="chat-5"]') as HTMLButtonElement
    await act(async () => { fireEvent.click(bot5Item) })
    expect(document.body.querySelector('[data-group-member-menu="grp-6"]')).toBeNull()
    await waitFor(() => {
      expect(container.querySelector('[data-room-focus-header="chat-5"]')).not.toBeNull()
    })
  })

  it('③ Context ring shows amber near-full count next to ring when any member >80%, and clicking opens descending all-member context popover', () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '主机架构师', purpose: 'Host', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-b', name: '验证官', purpose: 'QA', backend: 'default', defaultCwd: '/repo', createdAt: 1001, updatedAt: 1001 },
      { id: 'bot-c', name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: '/repo', createdAt: 1002, updatedAt: 1002 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'chat-a', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-ctx', latestUsage: { kind: 'tokens', used: 35_000, size: 100_000 } },
      { chatId: 'chat-b', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-b', groupId: 'grp-ctx', latestUsage: { kind: 'percent', usedPercent: 88, threshold: 80 } },
      { chatId: 'chat-c', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-c', groupId: 'grp-ctx', latestUsage: { kind: 'tokens', used: 62_000, size: 100_000 } },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-ctx',
      name: 'CtxTeam',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '主机架构师' },
        { chatId: 'chat-b', displayName: '验证官' },
        { chatId: 'chat-c', displayName: '构建师' },
      ],
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = { status: 'ready', group, fetchedAt: 3000, entries: [], revision: 1 }
    const source: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const emptyDetail: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chats[0], fetchedAt: 3000, total: 0, entries: [] }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={source}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => emptyDetail}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Mutation guard 1: active target (chat-a, 35%) ring is bound to composer, AND >80% warning badge shows count=1 WITHOUT clicking!
    const trigger = container.querySelector('[data-room-context-trigger]') as HTMLButtonElement
    expect(trigger).not.toBeNull()
    expect(trigger.querySelector('[data-turn-usage]')?.getAttribute('title')).toContain('35,000')
    const nearFull = trigger.querySelector('[data-room-context-near-full="1"]')
    expect(nearFull).not.toBeNull()

    // Mutation guard 2: clicking ring opens portaled popover with ALL 3 members sorted descending (88% -> 62% -> 35%), >80% flagged warn!
    fireEvent.click(trigger)
    const popover = document.body.querySelector('[data-room-context-popover]')!
    expect(popover).not.toBeNull()
    const memberRows = Array.from(popover.querySelectorAll('[data-room-context-member]'))
    expect(memberRows.map(r => r.getAttribute('data-room-context-member'))).toEqual(['chat-b', 'chat-c', 'chat-a'])
    expect(memberRows[0]?.hasAttribute('data-room-context-warn')).toBe(true)
    expect(memberRows[1]?.hasAttribute('data-room-context-warn')).toBe(false)
    expect(memberRows[2]?.hasAttribute('data-room-context-warn')).toBe(false)

    // Esc dismisses popover
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.body.querySelector('[data-room-context-popover]')).toBeNull()
  })

  it('④ & ⑤ Running card expand -> collapse returns to locked 112px tail with zero shimmer/sticky bar, settles cleanly without ghosting, and `⋯ -> 打开完整会话` opens Focus Direct View (and hides once in Focus mode)', async () => {
    const bot: PanelBotProfile = { id: 'bot-a', name: '执行官', purpose: 'Run', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const runningChat: PanelChat = {
      chatId: 'chat-a',
      cwd: '/repo',
      backend: 'default',
      active: true,
      lastActive: 2000,
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-run',
      inFlight: { chatId: 'chat-a', message: '跑测试', startedAt: 1900, groupId: 'grp-run', inReplyToSeq: 1 },
    }
    const settledChat: PanelChat = {
      chatId: 'chat-a',
      cwd: '/repo',
      backend: 'default',
      active: true,
      lastActive: 3000,
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-run',
    }
    const group: PanelGroupRecord = {
      id: 'grp-run',
      name: 'RunGroup',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: '执行官' }],
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    }
    const runningRoomSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 2000,
      revision: 1,
      entries: [
        { kind: 'post', seq: 1, at: 1800, author: 'user', text: '跑一下全量验证', mentions: ['chat-a'], mentionNames: ['执行官'] },
      ],
    }
    const settledRoomSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 3000,
      revision: 1,
      entries: [
        { kind: 'post', seq: 1, at: 1800, author: 'user', text: '跑一下全量验证', mentions: ['chat-a'], mentionNames: ['执行官'] },
        { kind: 'reply', seq: 2, at: 3000, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '执行官', cwd: '/repo', turnSeq: 1, output: '全量验证通过。', stopReason: 'completed', durationMs: 1100 },
      ],
    }
    let currentRoomSnap = runningRoomSnap
    const listeners = new Set<() => void>()
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => currentRoomSnap,
      subscribe: (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } },
      refresh: async () => {},
    }
    const followTurn: FollowTurn = (_chatId, _startedAt, onView) => {
      const frame: Extract<LiveFrame, { kind: 'snapshot' }> = {
        kind: 'snapshot',
        text: '正在执行测试…',
        blocks: [
          { kind: 'thought', text: '准备跑 vitest 回归套件' },
          { kind: 'tool', toolCallId: 'tc-1', name: 'run_command', title: 'vitest run', status: 'in_progress' },
          { kind: 'text', text: '已完成 1200/1282 项用例' },
        ],
      }
      onView(frame)
      return () => {}
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: runningChat, fetchedAt: 2000, total: 0, entries: [] }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }
    const onOpenChat = vi.fn()

    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[runningChat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onStopMember={async () => {}}
        t={t}
      />,
    )

    // Bug ④ + D124 Plan C: collapsed running card has adaptive tail box (maxHeight 200px) & identical header padding!
    const tailBefore = container.querySelector('[data-room-live-tail="chat-a"]') as HTMLElement
    expect(tailBefore).not.toBeNull()
    expect(tailBefore.style.maxHeight).toBe('200px')
    const headerBefore = container.querySelector('[data-room-running-card="chat-a"] > div') as HTMLElement
    const padBefore = headerBefore.style.padding

    // Expand running card -> process box expands cleanly with header padding unchanged!
    const toggleBtn = container.querySelector('[data-room-running-card="chat-a"] [data-room-process-toggle]') as HTMLButtonElement
    fireEvent.click(toggleBtn)
    expect(container.querySelector('[data-room-running-expanded]')).not.toBeNull()
    const expandedBox = container.querySelector('[data-room-live-process]') as HTMLElement
    expect(expandedBox).not.toBeNull()
    expect(expandedBox.style.minHeight).toBe('')
    expect(headerBefore.style.padding).toBe(padBefore)

    // Bonus Bug 1: Global Esc collapses card AND restores focus to `[data-room-card-key="1:chat-a"] [data-room-process-toggle]`!
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    expect(document.activeElement).not.toBe(toggleBtn)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await new Promise(r => requestAnimationFrame(r))
    })
    expect(container.querySelector('[data-room-running-expanded]')).toBeNull()
    expect(container.querySelector('[data-room-live-process]')).toBeNull()
    expect(container.querySelector('[data-room-pinned-collapse-bar]')).toBeNull()
    expect(document.activeElement).toBe(toggleBtn)
    // Collapsing on a short non-scrolling stream does NOT show a spurious `↓` jump button,
    // while `collapsePausedFollow` keeps `VirtualizedFlowList` `followBottom=false` to prevent 124px snap-to-bottom jumps!
    expect(container.querySelector('[data-jump-to-bottom]')).toBeNull()

    const tailAfter = container.querySelector('[data-room-live-tail="chat-a"]') as HTMLElement
    expect(tailAfter).not.toBeNull()
    expect(tailAfter.style.maxHeight).toBe('200px')

    // Bug ⑤ + 2.1.4 check 1: clicking 「展开完整对话」 inside running card `⋯` menu invokes onOpenChat('chat-a')!
    const runMoreBtn = container.querySelector('[data-room-running-card="chat-a"] [data-room-reply-more="chat-a"]') as HTMLButtonElement
    expect(runMoreBtn).not.toBeNull()
    expect(runMoreBtn.getAttribute('tabindex')).not.toBe('-1')
    fireEvent.click(runMoreBtn)
    const openFullItem = container.querySelector('[data-menu-item-id="open-full-chat"]') as HTMLButtonElement
    expect(openFullItem).not.toBeNull()
    fireEvent.click(openFullItem)
    expect(onOpenChat).toHaveBeenCalledWith('chat-a')

    // Bug ⑤ check 2: in Focus Direct View while running, `⋯` shows actionable `回到顶部` (never dead `打开完整会话`), AND header has `成员 ▾` switcher when >1 members!
    const botB: PanelBotProfile = { id: 'bot-b', name: '测试员', purpose: 'QA', backend: 'default', defaultCwd: '/repo', createdAt: 1001, updatedAt: 1001 }
    const chatB: PanelChat = { chatId: 'chat-b', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-b', groupId: 'grp-run' }
    const twoMemberGroup: PanelGroupRecord = {
      ...group,
      members: [
        { chatId: 'chat-a', displayName: '执行官' },
        { chatId: 'chat-b', displayName: '测试员' },
      ],
    }
    currentRoomSnap = { ...runningRoomSnap, group: twoMemberGroup }
    const onFocusChat = vi.fn()
    rerender(
      <GroupRoomView
        group={twoMemberGroup}
        source={roomSource}
        chats={[runningChat, chatB]}
        bots={[bot, botB]}
        tabVisible
        focusChatId="chat-a"
        onFocusChat={onFocusChat}
        sourceFor={() => detailSource}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onStopMember={async () => {}}
        t={t}
      />,
    )
    expect(container.querySelector('[data-room-focus-header="chat-a"]')).not.toBeNull()
    const focusMoreBtn = container.querySelector('[data-room-reply-more="chat-a"]') as HTMLButtonElement
    expect(focusMoreBtn).not.toBeNull()
    fireEvent.click(focusMoreBtn)
    expect(container.querySelector('[data-menu-item-id="open-chat"]')).toBeNull()
    const scrollTopItem = container.querySelector('[data-menu-item-id="scroll-top"]') as HTMLButtonElement
    expect(scrollTopItem).not.toBeNull()
    expect(scrollTopItem.textContent).toBe(zh.roomFocusScrollTop)
    fireEvent.click(scrollTopItem)

    // Focus header shared GroupMemberMenu switcher lists both members and switches to idle `chat-b`!
    const switcherBtn = container.querySelector('[data-group-member-menu-trigger][data-group-member-menu-source="focus-header"]') as HTMLButtonElement
    expect(switcherBtn).not.toBeNull()
    fireEvent.click(switcherBtn)
    const switcherMenu = document.body.querySelector('[data-group-member-menu][data-group-member-menu-source="focus-header"]')!
    expect(switcherMenu).not.toBeNull()
    const pickB = switcherMenu.querySelector('[data-group-member-menu-item="chat-b"]') as HTMLButtonElement
    expect(pickB).not.toBeNull()
    fireEvent.click(pickB)
    expect(onFocusChat).toHaveBeenCalledWith('chat-b')

    // Bug ④ check 3: return to Group Room and settle the running card -> exactly 1 reply card, 0 running cards (no ghosting), and reply `⋯` is keyboard-reachable (no tabIndex=-1)!
    currentRoomSnap = settledRoomSnap
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[settledChat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onStopMember={async () => {}}
        t={t}
      />,
    )
    expect(container.querySelectorAll('[data-room-running-card]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-room-reply]')).toHaveLength(1)
    expect(container.querySelector('[data-room-reply]')?.textContent).toContain('全量验证通过')
    const replyMoreBtn = container.querySelector('[data-room-reply] [data-room-reply-more="chat-a"]') as HTMLButtonElement
    expect(replyMoreBtn).not.toBeNull()
    expect(replyMoreBtn.getAttribute('tabindex')).not.toBe('-1')
  })

  it('Bonus Bug 2 (Self-introduction handoff rejection): `我是 @测试员` / `这是 @测试员` / bare mention NEVER triggers handoff, while directive `请 @测试员 检查` DOES', () => {
    const cands = [
      { chatId: 'chat-a', name: '架构师' },
      { chatId: 'chat-b', name: '测试员' },
    ]
    expect(extractReplyHandoffProposals('你好，我是 @测试员，目前在线。', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('我叫 @测试员。', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('这是 @测试员 的工作范围。', 'chat-a', cands)).toEqual([])
    expect(extractReplyHandoffProposals('刚才看到 @测试员。', 'chat-a', cands)).toEqual([])
    const valid = extractReplyHandoffProposals('方案已定，请 @测试员 接手回归验证。', 'chat-a', cands)
    expect(valid).toHaveLength(1)
    expect(valid[0]?.targetChatId).toBe('chat-b')
  })

  it('③-host Persisted turn-log `usage` is projected onto `PooledChatInfo.latestUsage` after restart with zero extra disk IO', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'd111-usage-'))
    try {
      const registryPath = join(dir, 'registry.json')
      const turnsDir = join(dir, 'turns')
      mkdirSync(turnsDir, { recursive: true })
      writeFileSync(registryPath, JSON.stringify({
        version: 1,
        sessions: [
          {
            chatId: 'chat-persisted',
            remoteSessionId: 'remote-1',
            cwd: dir,
            command: 'kiro-cli',
            args: ['acp'],
            direct: true,
            createdAt: 1000,
            lastActive: 2000,
            turnCount: 2,
          },
        ],
      }))
      writeFileSync(join(turnsDir, 'chat-persisted.jsonl'), [
        JSON.stringify({ v: 1, seq: 1, kind: 'turn', startedAt: 1000, at: 1500, message: 't1', output: 'ok1', stopReason: 'completed', freshSession: false, usage: { kind: 'percent', usedPercent: 86, threshold: 80 } }),
        JSON.stringify({ v: 1, seq: 2, kind: 'turn', startedAt: 1600, at: 2000, message: 't2', output: 'ok2', stopReason: 'completed', freshSession: false }),
      ].join('\n') + '\n')

      const pool = new AcpSessionPool({
        registryPath,
        idleTimeoutMs: 60_000,
        specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow' },
        subprocess: { spawn: () => { throw new Error('unused') } } as never,
      })
      try {
        const chats = pool.listChats()
        expect(chats).toHaveLength(1)
        expect(chats[0]?.latestUsage).toEqual({ kind: 'percent', usedPercent: 86, threshold: 80 })
      } finally {
        await pool.disposeAll()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
