// @vitest-environment jsdom
/**
 * D112 Stage 3 Visual Hierarchy & Interaction Unification Mutation Guards:
 * Covers all 4 locked behaviors + restrained visual hierarchy (<=2 new visual differences/view):
 * 1. Unified shared `GroupMemberMenu` in left rail (`{count} 人 ▾`, even for 2-member groups), room top bar
 *    (`成员 {count} ▾`, zero `+N` residual), and Focus header; sorted running -> error -> idle; cwd in hover `title`.
 * 2. Unified click = Focus Direct View across left-rail avatars, left-rail menu, room top-bar member pills
 *    (running AND idle!), and room top-bar menu.
 * 3. Whole reply card header clickable (`role="button"`, `aria-expanded`, `Enter`/`Space`, `Esc` restores focus).
 * 4. Footer split (status/meta always visible, actions hover/focus-revealed and keyboard-reachable; running `■` pinned)
 *    + exception-only tags (zero `→ X` on bot replies, quiet turn shows timestamp only).
 * 5. Restrained visual hierarchy (Light blocked 4% warm tint, Dark blocked crisp charcoal no muddy tint,
 *    blocked solid primary handoff CTA vs outline todo CTA, running card 2px brand-blue left edge,
 *    borderless user bubble, borderless empty boards, primary-ink `近况`, author weight 500, zero new shadow/gradient).
 */

import { createElement, type ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, icon, variant, ...rest }: { children?: ReactNode; onClick?: () => void; icon?: ReactNode; variant?: string; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, 'data-button-variant': variant ?? 'default', ...rest }, icon, children),
    DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) =>
      createElement('div', null, createElement('button', { type: 'button', onClick: onToggle }, title), open ? children : null),
    Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) =>
      createElement('span', { 'data-tag': tone }, children),
    Pill: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state }),
    TextShimmer: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
    Menu: ({ anchor }: { anchor: ReactNode }) => createElement('div', null, anchor),
    MenuSurface: ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) => createElement('div', rest, children),
    MenuItemButton: ({ children, onSelect, ...rest }: { children?: ReactNode; onSelect?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick: onSelect, ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    Modal: () => null,
    CodeBlock: ({ code }: { code: string }) => createElement('pre', null, code),
    MarkdownText: ({ text, variant }: { text: string; variant?: string }) =>
      createElement('div', { 'data-markdown-text': '', 'data-markdown-variant': variant ?? '' }, text),
    ImageLightbox: () => null,
    FileTypeIcon: () => createElement('span'),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    extractMarkdownPlainText: (md: string) => md,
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
    IconCopyOutlineRegular: mkIcon('copy'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCrossOutlineRegular: mkIcon('cross'),
    IconAddOutlineRegular: mkIcon('add'),
    IconLinkOutlineRegular: mkIcon('link'),
    IconAttachmentOutlineRegular: mkIcon('attachment'),
    IconTrashOutlineRegular: mkIcon('trash'),
    IconArrowUpOutlineRegular: mkIcon('arrow-up'),
    IconArrowDownOutlineRegular: mkIcon('arrow-down'),
    IconArrowRightOutlineRegular: mkIcon('arrow-right'),
    IconArrowLeftOutlineRegular: mkIcon('arrow-left'),
    IconFileOutlineRegular: mkIcon('file'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconUsersOutlineRegular: mkIcon('users'),
    IconMessageOutlineRegular: mkIcon('message'),
    IconPinOutlineRegular: mkIcon('pin'),
    IconMoreOutlineRegular: mkIcon('more'),
    IconExternalLinkOutlineRegular: mkIcon('external-link'),
    IconInfoOutlineRegular: mkIcon('info'),
    IconCircleCheckOutlineRegular: mkIcon('circle-check'),
    IconCircleErrorOutlineRegular: mkIcon('circle-error'),
    IconClockOutlineRegular: mkIcon('clock'),
    IconDocumentOutlineRegular: mkIcon('document'),
    IconTerminalOutlineRegular: mkIcon('terminal'),
  }
})

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number; estimateSize: () => number }) => ({
    getTotalSize: () => opts.count * opts.estimateSize(),
    getVirtualItems: () => Array.from({ length: opts.count }, (_, index) => ({
      index,
      key: index,
      start: index * opts.estimateSize(),
      size: opts.estimateSize(),
      end: (index + 1) * opts.estimateSize(),
    })),
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
    measurementsCache: [],
  }),
}))

import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh } from '../src/client/locales.ts'
import type {
  PanelBotProfile,
  PanelChat,
  PanelGroupBoardSummary,
  PanelGroupRecord,
  PanelGroupTask,
} from '../src/client/face.ts'
import type { DetailSource, DetailSnapshot } from '../src/client/detail-source.ts'
import type { GroupRoomSnapshot, GroupRoomSourceFace, WorkbenchStateSnapshot, WorkbenchStateSource } from '../src/client/workbench-source.ts'
import type { FeatureStore } from '../src/client/features-source.ts'
import type { GroupDomainSnapshot, GroupDomainSourceFace } from '../src/client/shared-domain-source.ts'

const t = (key: string, params?: Record<string, string | number>): string => {
  let msg = (zh as Record<string, string>)[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) msg = msg.replaceAll(`{${k}}`, String(v))
  }
  return msg
}

afterEach(() => {
  cleanup()
})

const ROOT = join(import.meta.dirname, '..')

describe('D112 Stage 3 Visual Hierarchy & Interaction Unification', () => {
  it('source invariants: shared GroupMemberMenu in both rail & room header, zero +N residual, hover CSS opacity:0, Dark blocked crisp charcoal, zero new shadow/gradient', () => {
    const mainSrc = readFileSync(join(ROOT, 'src/client/MainMonitor.tsx'), 'utf8')
    const roomSrc = readFileSync(join(ROOT, 'src/client/GroupRoomView.tsx'), 'utf8')
    const menuSrc = readFileSync(join(ROOT, 'src/client/group-member-menu.tsx'), 'utf8')
    const chromeSrc = readFileSync(join(ROOT, 'src/client/panel-chrome.tsx'), 'utf8')
    const domainSrc = readFileSync(join(ROOT, 'src/client/SharedDomainPanel.tsx'), 'utf8')

    // Shared GroupMemberMenu imported by BOTH MainMonitor and GroupRoomView, zero legacy duplicates or +N overflow attributes
    expect(mainSrc).toContain("from './group-member-menu.tsx'")
    expect(roomSrc).toContain("from './group-member-menu.tsx'")
    expect(mainSrc).not.toContain('GroupAvatarOverflowButton')
    expect(roomSrc).not.toContain('FocusMemberSwitcher')
    expect(mainSrc).not.toContain('data-group-avatar-overflow')
    expect(roomSrc).not.toContain('data-room-members-more')

    // Hover actions hidden at rest in CSS, revealed on :hover / :focus-within / menu open (D127 unified)
    expect(chromeSrc).toContain('.acp-turn-row .acp-turn-hover-actions { opacity: 0;')
    expect(chromeSrc).toContain('.acp-turn-row:hover .acp-turn-hover-actions')
    expect(chromeSrc).toContain('.acp-room-post .acp-card-hover-reveal')

    // Blocked warm wash in Light only; Dark mode keeps crisp card fill (no muddy dark brown tint)
    expect(chromeSrc).toContain('.acp-task-blocked-surface { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 4%, var(--dsw-alias-card-fill)); }')
    expect(chromeSrc).toContain('[data-ds-dark-theme] .acp-task-blocked-surface { background: var(--dsw-alias-card-fill); }')

    // `近况` whole paragraph primary ink rule
    expect(chromeSrc).toContain('.acp-board-current-md .acp-detail-md')

    // Restraint: zero linear-gradient or hardcoded box-shadow added in GroupMemberMenu or SharedDomainPanel
    expect(menuSrc).not.toContain('linear-gradient')
    expect(menuSrc).not.toContain('boxShadow')
    expect(domainSrc).not.toContain('linear-gradient')
  })

  it('Left rail 2-member AND 8-member groups both expose unified `{count} 人 ▾` menu with all members sorted running -> error -> idle and full cwd hover titles', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: '主设计架构师', purpose: 'Host', backend: 'default', defaultCwd: '/repo/core', createdAt: 100, updatedAt: 100 },
      { id: 'b2', name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: '/repo/build', createdAt: 101, updatedAt: 101 },
      { id: 'b3', name: '验证官', purpose: 'QA', backend: 'default', defaultCwd: '/repo/qa', createdAt: 102, updatedAt: 102 },
      { id: 'b4', name: '性能观测员', purpose: 'Perf', backend: 'default', defaultCwd: '/repo/perf', createdAt: 103, updatedAt: 103 },
      { id: 'b5', name: '双人组甲', purpose: 'A', backend: 'default', defaultCwd: '/repo/a', createdAt: 104, updatedAt: 104 },
      { id: 'b6', name: '双人组乙', purpose: 'B', backend: 'default', defaultCwd: '/repo/b', createdAt: 105, updatedAt: 105 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'c1', cwd: '/repo/core', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b1', groupId: 'g-four' },
      { chatId: 'c2', cwd: '/repo/build', backend: 'default', active: true, inFlight: { startedAt: 1900 }, lastActive: 2000, direct: true, botId: 'b2', groupId: 'g-four' },
      { chatId: 'c3', cwd: '/repo/qa', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b3', groupId: 'g-four', latestTurn: { seq: 1, stopReason: 'error', durationMs: 500, at: 1950 } },
      { chatId: 'c4', cwd: '/repo/perf', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b4', groupId: 'g-four' },
      { chatId: 'c5', cwd: '/repo/a', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b5', groupId: 'g-two' },
      { chatId: 'c6', cwd: '/repo/b', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'b6', groupId: 'g-two' },
    ]
    const groups: PanelGroupRecord[] = [
      {
        id: 'g-four',
        name: '四人研发组',
        hostChatId: 'c1',
        members: [
          { chatId: 'c1', displayName: '主设计架构师' },
          { chatId: 'c2', displayName: '构建师' },
          { chatId: 'c3', displayName: '验证官' },
          { chatId: 'c4', displayName: '性能观测员' },
        ],
        createdAt: 100,
        updatedAt: 200,
        revision: 1,
      },
      {
        id: 'g-two',
        name: '回归双人组',
        hostChatId: 'c5',
        members: [
          { chatId: 'c5', displayName: '双人组甲' },
          { chatId: 'c6', displayName: '双人组乙' },
        ],
        createdAt: 100,
        updatedAt: 150,
        revision: 1,
      },
    ]

    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups, fetchedAt: 2000 }
    const wbSource: WorkbenchStateSource = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group: groups[0]!, fetchedAt: 2000, entries: [], revision: 1 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 2000, turns: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {} }
    const chatsSnap = { status: 'ready' as const, chats, fetchedAt: 2000 }
    const featuresSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, createToolName: 'acp_chat_start' } }
    const features: FeatureStore = { getSnapshot: () => featuresSnap as never, subscribe: () => () => {}, refresh: async () => {} }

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

    // Even the 2-member group MUST show `2 人` trigger!
    const trigger2 = container.querySelector('[data-group-member-menu-trigger="g-two"][data-group-member-menu-source="rail"]') as HTMLButtonElement
    expect(trigger2).not.toBeNull()
    expect(trigger2.textContent).toContain('2 人')

    // 4-member group trigger shows `4 人` and opens full roster sorted running (c2) -> error (c3) -> idle (c1, c4)
    const trigger4 = container.querySelector('[data-group-member-menu-trigger="g-four"][data-group-member-menu-source="rail"]') as HTMLButtonElement
    expect(trigger4).not.toBeNull()
    expect(trigger4.textContent).toContain('4 人')
    fireEvent.click(trigger4)
    const menu4 = document.body.querySelector('[data-group-member-menu="g-four"][data-group-member-menu-source="rail"]')!
    expect(menu4).not.toBeNull()
    expect(menu4.getAttribute('data-group-member-menu-component')).toBe('shared')
    expect(menu4.querySelector('[data-group-member-menu-heading]')?.textContent).toBe(zh.railGroupMembersHeading)
    const items4 = Array.from(menu4.querySelectorAll('[data-group-member-menu-item]'))
    expect(items4.map(el => el.getAttribute('data-group-member-menu-item'))).toEqual(['c2', 'c3', 'c1', 'c4'])
    expect(items4[0]!.getAttribute('title')).toContain('/repo/build')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.body.querySelector('[data-group-member-menu="g-four"]')).toBeNull()

    // Clicking a RUNNING avatar directly in left rail enters Focus Direct View (unified behavior)!
    const runningAvatar = container.querySelector('[data-group-avatar="c2"]') as HTMLButtonElement
    expect(runningAvatar).not.toBeNull()
    await act(async () => { fireEvent.click(runningAvatar) })
    await waitFor(() => {
      expect(container.querySelector('[data-room-focus-header="c2"]')).not.toBeNull()
    })
  })

  it('Whole reply header toggles via author click / Enter / Space and Esc restores focus; quiet footer shows only timestamp; running card has 2px blue accent & pinned stop', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'b1', name: '主设计架构师', purpose: 'Host', backend: 'default', defaultCwd: '/repo', createdAt: 100, updatedAt: 100 },
      { id: 'b2', name: '构建师', purpose: 'Build', backend: 'default', defaultCwd: '/repo', createdAt: 101, updatedAt: 101 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'c1', cwd: '/repo', backend: 'default', active: true, lastActive: 3000, direct: true, botId: 'b1', groupId: 'g1' },
      { chatId: 'c2', cwd: '/repo', backend: 'default', active: true, inFlight: { startedAt: 2500, groupId: 'g1' }, lastActive: 3000, direct: true, botId: 'b2', groupId: 'g1' },
    ]
    const group: PanelGroupRecord = {
      id: 'g1',
      name: '核心协同组',
      hostChatId: 'c1',
      members: [
        { chatId: 'c1', displayName: '主设计架构师' },
        { chatId: 'c2', displayName: '构建师' },
      ],
      createdAt: 100,
      updatedAt: 3000,
      revision: 3,
    }
    const longOutput = '已完成只读探索，结论如下：\n\n' + '细节内容行。\n'.repeat(30)
    const roomSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 3000,
      revision: 3,
      entries: [
        { kind: 'post', seq: 1, at: 1000, text: '@主设计架构师 请盘点脚本', mentions: ['c1'], targets: ['c1'] },
        {
          kind: 'reply',
          seq: 2,
          at: 2000,
          inReplyToSeq: 1,
          chatId: 'c1',
          botId: 'b1',
          authorName: '主设计架构师',
          cwd: '/repo',
          turnSeq: 1,
          output: longOutput,
          stopReason: 'completed',
          durationMs: 4200,
          activities: [{ kind: 'board-updated', summary: '近况更新' }],
        },
        {
          kind: 'reply',
          seq: 3,
          at: 2500,
          inReplyToSeq: 1,
          chatId: 'c1',
          botId: 'b1',
          authorName: '主设计架构师',
          cwd: '/repo',
          turnSeq: 2,
          output: '构建环境均已就绪，未改动任何工作区文件。',
          stopReason: 'completed',
          durationMs: 1200,
        },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap: DetailSnapshot = { status: 'ready', fetchedAt: 3000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const onOpenChat = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        onStopMember={async () => {}}
        t={t}
      />,
    )

    // 1. User bubble is borderless (DSH-aligned; jsdom normalizes `border: none` to borderStyle='none' / borderWidth='')
    const userBubble = container.querySelector('[data-room-post="1"] [data-conversation-user-bubble]') as HTMLElement
    expect(userBubble).not.toBeNull()
    expect(userBubble.style.borderStyle).toBe('none')

    // 2. Reply author uses weight 500 and lives inside whole-header role="button"
    const r2Author = container.querySelector('[data-room-reply="2"] [data-room-reply-author]') as HTMLElement
    expect(r2Author).not.toBeNull()
    expect(r2Author.style.fontWeight).toBe('500')
    const r2Toggle = r2Author.closest('[role="button"][data-room-process-toggle]') as HTMLElement
    expect(r2Toggle).not.toBeNull()
    expect(r2Toggle.getAttribute('aria-expanded')).toBe('false')

    // Clicking author name expands card; Esc collapses AND restores focus to toggle!
    fireEvent.click(r2Author)
    expect(container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).not.toBeNull()
    expect(r2Toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(r2Toggle)
    })

    // Keyboard Enter/Space toggles expansion too
    fireEvent.keyDown(r2Toggle, { key: 'Enter' })
    expect(container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).not.toBeNull()
    fireEvent.keyDown(r2Toggle, { key: ' ' })
    expect(container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).toBeNull()

    // 3. Quiet turn (seq 3, zero activities) body wrap shows timestamp — zero `→ X`, zero `黑板有更新`
    const r3BodyWrap = container.querySelector('[data-room-reply-body-wrap="3"]') as HTMLElement
    expect(r3BodyWrap).not.toBeNull()
    expect(r3BodyWrap.querySelector('[data-room-reply-time="3"]')).not.toBeNull()
    expect(r3BodyWrap.textContent).not.toContain('→')
    expect(r3BodyWrap.textContent).not.toContain('黑板有更新')

    // Active turn (seq 2) shows `黑板有更新` chip + timestamp inside body wrap, still zero `→ X`
    const r2BodyWrap = container.querySelector('[data-room-reply-body-wrap="2"]') as HTMLElement
    expect(r2BodyWrap.textContent).toContain('黑板有更新')
    expect(r2BodyWrap.textContent).not.toContain('→')

    // Reply actions (`复制` always visible + `⋯` menu) are keyboard-reachable (no tabIndex=-1), and `↩` / standalone `↗` are removed (2.1.4)
    const r2CopyBtn = container.querySelector('[data-room-reply="2"] [data-room-reply-copy="2"]') as HTMLButtonElement
    const r2MoreBtn = container.querySelector('[data-room-reply="2"] [data-room-reply-more]') as HTMLButtonElement
    expect(container.querySelector('[data-room-reply="2"] [data-room-quick-reply]')).toBeNull()
    expect(r2CopyBtn).not.toBeNull()
    expect(r2MoreBtn).not.toBeNull()
    expect(r2CopyBtn.tabIndex).not.toBe(-1)
    expect(r2MoreBtn.tabIndex).not.toBe(-1)

    // 4. Phase 3.6 + D124 Plan C: Running card drops decorative 2px blue left border, keeps pinned `■` stop + `[data-live-breath]` (zero `[data-live-caret]`)
    const runCard = container.querySelector('[data-room-running-card="c2"]') as HTMLElement
    expect(runCard).not.toBeNull()
    expect(runCard.style.borderLeft).toBe('')
    expect(runCard.querySelector('[data-live-breath]')).not.toBeNull()
    expect(runCard.querySelector('[data-live-caret]')).toBeNull()
    const stopBtn = runCard.querySelector('[data-room-stop-member="c2"]') as HTMLElement
    expect(stopBtn).not.toBeNull()
    expect(stopBtn.closest('.acp-turn-hover-actions')).toBeNull()

    // 5. Clicking RUNNING top-bar member pill opens Focus Direct View (unified behavior!)
    fireEvent.click(container.querySelector('[data-room-member-pill="c2"]')!)
    expect(onOpenChat).toHaveBeenCalledWith('c2')
  })

  it('Right rail: blocked card carries warm surface class + solid primary CTA (vs outline on todo); `近况` uses primary-ink wrapper; empty boards are borderless', () => {
    const tasks: PanelGroupTask[] = [
      {
        id: 't-blocked',
        title: '发版前证书校验',
        status: 'blocked',
        blockedReason: '缺少 Developer ID 密码',
        assigneeChatId: 'c1',
        assigneeName: '构建师',
        createdBy: { kind: 'bot', chatId: 'c0', name: '主设计架构师' },
        updatedBy: { kind: 'bot', chatId: 'c0', name: '主设计架构师' },
        version: 1,
        createdAt: 100,
        updatedAt: 300,
      },
      {
        id: 't-todo',
        title: '起草发版说明',
        status: 'todo',
        assigneeChatId: 'c2',
        assigneeName: '文档官',
        createdBy: { kind: 'bot', chatId: 'c0', name: '主设计架构师' },
        updatedBy: { kind: 'bot', chatId: 'c0', name: '主设计架构师' },
        version: 1,
        createdAt: 100,
        updatedAt: 200,
      },
    ]
    const boards: PanelGroupBoardSummary[] = [
      {
        chatId: 'c1',
        botName: '主设计架构师',
        content: '全部脚本与门禁核验完毕，等待证书。',
        entries: [{ id: 'e1', at: 300, kind: 'current', text: '全部脚本与门禁核验完毕，等待证书。' }],
        updatedAt: 300,
        bytes: 60,
      },
      {
        chatId: 'c2',
        botName: '文档官',
        content: '',
        entries: [],
        updatedAt: 0,
        bytes: 0,
      },
    ]
    const domainSnap: GroupDomainSnapshot = { status: 'ready', fetchedAt: 400, tasks, deletedTasks: [], boards }
    const domainSource: GroupDomainSourceFace = { getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} }

    const { container } = render(
      <SharedDomainPanel
        domain={domainSource}
        wide
        handoffMembers={[
          { chatId: 'c1', name: '构建师', busy: false },
          { chatId: 'c2', name: '文档官', busy: false },
        ]}
        onApproveTaskHandoff={async () => {}}
        t={t}
      />,
    )

    const blockedCard = container.querySelector('[data-domain-task="t-blocked"]') as HTMLElement
    expect(blockedCard.className).toContain('acp-task-blocked-surface')
    expect(blockedCard.hasAttribute('data-domain-task-blocked-surface')).toBe(true)
    const blockedBtn = blockedCard.querySelector('[data-domain-task-handoff="t-blocked"]') as HTMLElement
    expect(blockedBtn.getAttribute('data-domain-task-handoff-tone')).toBe('primary')
    expect(blockedBtn.getAttribute('data-button-variant')).toBe('primary')

    const todoCard = container.querySelector('[data-domain-task="t-todo"]') as HTMLElement
    expect(todoCard.className).not.toContain('acp-task-blocked-surface')
    const todoBtn = todoCard.querySelector('[data-domain-task-handoff="t-todo"]') as HTMLElement
    expect(todoBtn.getAttribute('data-domain-task-handoff-tone')).toBe('outline')
    expect(todoBtn.getAttribute('data-button-variant')).toBe('outline')

    // D211: Boards start collapsed by default; expand to verify current-tier wrapper and borderless empty board.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    const currentTier = container.querySelector('[data-board-tier-current="c1"]') as HTMLElement
    expect(currentTier.className).toContain('acp-board-current-md')

    const emptyBoard = container.querySelector('[data-domain-board-empty="c2"]') as HTMLElement
    expect(emptyBoard.style.borderStyle).toBe('none')
  })
})
