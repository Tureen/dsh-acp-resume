// @vitest-environment jsdom
/**
 * D195 (2.3.5) · Bot Groups Window Drag Regions (`data-window-drag`) & Resizable Three-Column Workbench:
 *
 * 1. Pure three-column solver & persistence (`resolveWorkbenchPanes`, clamping, center >= 360px protection,
 *    narrow-viewport yield order right->left without losing stored prefs, leading clearance, compact threshold).
 * 2. Native DSH `data-window-drag` / `data-window-drag-exclude` coverage across ALL Bot Groups chrome headers
 *    (left rail header vs tools row, group room header vs member strip, focus direct header, empty state band,
 *    workbench ChatDetail header vs 1.x right-sidebar ChatDetail non-drag, and both resize handles excluded).
 * 3. Left & right `PaneResizeHandle` pointer drag, clamping, localStorage persistence across remount,
 *    double-click reset, and keyboard (`ArrowLeft`/`ArrowRight`/`Home`) adjustment.
 *
 * @module dsh-acp-resume/tests/d195-window-drag-and-resizable-panes.spec
 */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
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
      <button type="button" data-disclosure-row="" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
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
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import {
  CENTER_PANE_MIN,
  LEFT_PANE_DEFAULT,
  LEFT_PANE_MAX,
  LEFT_PANE_MIN,
  LEFT_PANE_STORAGE_KEY,
  RIGHT_PANE_MAX,
  RIGHT_PANE_MIN,
  RIGHT_PANE_STORAGE_KEY,
  maxLeftPaneWidthForViewport,
  maxRightPaneWidthForViewport,
  readStoredPaneWidth,
  resolveWorkbenchPanes,
  writeStoredPaneWidth,
} from '../src/client/workbench-panes.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  FeaturesSnapshot,
  FeaturesSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelSnapshot,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeFeaturesSource(): FeaturesSource {
  const snap: FeaturesSnapshot = {
    status: 'ready',
    features: { chatToolsEnabled: true, teamEnabled: true, workflowEnabled: false },
  }
  return { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
}

function makeUseChats(chats: readonly PanelChat[]) {
  const snap: PanelSnapshot = { status: 'ready', chats, fetchedAt: 1_000 }
  return <T,>(selector: (s: PanelSnapshot) => T): T => selector(snap)
}

function makeWorkbenchState(bots: readonly PanelBotProfile[], groups: readonly PanelGroupRecord[]): WorkbenchStateSourceFace {
  const snap: WorkbenchStateSnapshot = { status: 'ready', bots, groups, fetchedAt: 1_000 }
  return { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, fetchedAt: 1_000 }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ kind: 'turn', seq: 1, message: '', output: '' }),
  }
}

function makeGroupRoomSource(group: PanelGroupRecord): GroupRoomSourceFace {
  const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], handoffs: [], fetchedAt: 1_000 }
  const domainSnap: GroupDomainSnapshot = {
    status: 'ready',
    tasksRevision: 1,
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs: [],
  }
  const domain: GroupDomainSourceFace = {
    subscribe: () => () => {},
    getSnapshot: () => domainSnap,
    refresh: async () => {},
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => roomSnap,
    refresh: async () => {},
    domain,
  }
}

describe('D195 · Window Drag Regions & Resizable Three-Column Workbench', () => {
  it('① Three-column solver protects center >= 360px, yields right before left on narrow viewport, preserves stored prefs, and sanitizes localStorage', () => {
    // Wide viewport honors both stored preferences
    const wide = resolveWorkbenchPanes({
      viewportWidth: 1440,
      leadingClearance: 0,
      leftPref: 320,
      rightPref: 440,
      hasRightPane: true,
    })
    expect(wide.leftBaseWidth).toBe(320)
    expect(wide.rightWidth).toBe(440)
    expect(wide.rightCompact).toBe(false)
    expect(1440 - wide.leftBaseWidth - wide.rightWidth!).toBeGreaterThanOrEqual(CENTER_PANE_MIN)

    // Medium shrink: right pane yields first while left pane stays at user preference
    const medium = resolveWorkbenchPanes({
      viewportWidth: 1000,
      leadingClearance: 0,
      leftPref: 320,
      rightPref: 440,
      hasRightPane: true,
    })
    expect(medium.leftBaseWidth).toBe(320)
    expect(medium.rightWidth).toBe(320) // 1000 - 360 - 320 = 320
    expect(medium.rightCompact).toBe(false)

    // Tight shrink with macOS 72px leading clearance: right hits 240px floor, then left yields so center stays >= 360px
    const tight = resolveWorkbenchPanes({
      viewportWidth: 920,
      leadingClearance: 72,
      leftPref: 320,
      rightPref: 440,
      hasRightPane: true,
    })
    expect(tight.rightWidth).toBe(RIGHT_PANE_MIN)
    expect(tight.leftBaseWidth).toBe(248) // 920 - 72 - 360 - 240 = 248
    expect(tight.rightCompact).toBe(true)
    expect(920 - 72 - tight.leftBaseWidth - tight.rightWidth!).toBeGreaterThanOrEqual(CENTER_PANE_MIN)

    // Compact threshold (< 280px)
    const compact = resolveWorkbenchPanes({
      viewportWidth: 1440,
      leadingClearance: 0,
      leftPref: undefined,
      rightPref: 260,
      hasRightPane: true,
    })
    expect(compact.leftBaseWidth).toBe(LEFT_PANE_DEFAULT)
    expect(compact.rightWidth).toBe(260)
    expect(compact.rightCompact).toBe(true)

    // Dynamic drag ceilings never let user drag past center protection or 50% ratio
    expect(maxLeftPaneWidthForViewport(1000, 0, true, 360)).toBe(280)
    expect(maxRightPaneWidthForViewport(1000, 0, 244)).toBe(396) // min(560, 500, 1000-244-360)

    // localStorage guards: corrupt values ignored, out-of-range clamped, undefined removes key
    localStorage.setItem(LEFT_PANE_STORAGE_KEY, 'not-a-number')
    expect(readStoredPaneWidth(LEFT_PANE_STORAGE_KEY, LEFT_PANE_MIN, LEFT_PANE_MAX)).toBeUndefined()
    localStorage.setItem(LEFT_PANE_STORAGE_KEY, '999')
    expect(readStoredPaneWidth(LEFT_PANE_STORAGE_KEY, LEFT_PANE_MIN, LEFT_PANE_MAX)).toBe(LEFT_PANE_MAX)
    writeStoredPaneWidth(LEFT_PANE_STORAGE_KEY, 310)
    expect(readStoredPaneWidth(LEFT_PANE_STORAGE_KEY, LEFT_PANE_MIN, LEFT_PANE_MAX)).toBe(310)
    writeStoredPaneWidth(LEFT_PANE_STORAGE_KEY, undefined)
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBeNull()
  })

  it('② Window drag regions: all workbench top chrome rows declare data-window-drag while tools row, member strip, and resize splitters declare data-window-drag-exclude', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const view = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    // Left rail header is draggable, search/tools row is excluded
    const railHeader = view.container.querySelector('[data-monitor-rail-header]')!
    expect(railHeader.hasAttribute('data-window-drag')).toBe(true)
    const railTools = view.container.querySelector('[data-workbench-rail-tools]')!
    expect(railTools.hasAttribute('data-window-drag-exclude')).toBe(true)

    // Group room top header is draggable, member strip is excluded
    const roomHeader = view.container.querySelector('[data-group-room="grp-1"] > header')!
    expect(roomHeader.hasAttribute('data-window-drag')).toBe(true)
    const memberStrip = view.container.querySelector('[data-room-members]')!
    expect(memberStrip.hasAttribute('data-window-drag-exclude')).toBe(true)

    // Both left & right resize handles are excluded from window drag
    const leftHandle = view.container.querySelector('[data-pane-resize-handle="left"]')!
    const rightHandle = view.container.querySelector('[data-pane-resize-handle="right"]')!
    expect(leftHandle.hasAttribute('data-window-drag-exclude')).toBe(true)
    expect(rightHandle.hasAttribute('data-window-drag-exclude')).toBe(true)

    // Click member chip to enter Focus Direct View -> focus header ALSO carries data-window-drag
    const memberChip = view.container.querySelector('[data-room-member-pill="chat-a"]')!
    fireEvent.click(memberChip)
    const focusHeader = view.container.querySelector('[data-room-focus-header="chat-a"]')!
    expect(focusHeader.hasAttribute('data-window-drag')).toBe(true)
    view.unmount()

    // Empty workbench detail pane exposes top drag band
    const emptyView = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([])}
        workbenchState={makeWorkbenchState([], [])}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )
    const emptyBand = emptyView.container.querySelector('[data-monitor-empty-drag-band]')!
    expect(emptyBand.hasAttribute('data-window-drag')).toBe(true)
    emptyView.unmount()

    // ChatDetailBody: windowDragHeader=true (MainMonitor) sets data-window-drag; default (1.x sidebar) does NOT
    const wbDetail = render(<ChatDetailBody chatId={chatA.chatId} source={makeDetailSource(chatA)} tabVisible windowDragHeader t={t} />)
    expect(wbDetail.container.querySelector('header')?.hasAttribute('data-window-drag')).toBe(true)
    wbDetail.unmount()

    const sidebarDetail = render(<ChatDetailBody chatId={chatA.chatId} source={makeDetailSource(chatA)} tabVisible t={t} />)
    expect(sidebarDetail.container.querySelector('header')?.hasAttribute('data-window-drag')).toBe(false)
    sidebarDetail.unmount()
  })

  it('③ Left pane drag, clamping, localStorage persistence across remount, and double-click reset', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const renderMonitor = () => render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const view1 = renderMonitor()
    const rail = view1.container.querySelector('[data-monitor-list]') as HTMLElement
    const leftHandle = view1.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    expect(rail.style.width).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')

    // Drag left splitter +80px -> 324px & persisted
    fireEvent.pointerDown(leftHandle, { button: 0, pointerId: 1, clientX: 244 })
    expect(leftHandle.getAttribute('data-dragging')).toBe('true')
    fireEvent.pointerUp(leftHandle, { button: 0, pointerId: 1, clientX: 324 })
    expect(leftHandle.getAttribute('data-dragging')).toBeNull()
    expect(rail.style.width).toBe('calc(324px + var(--dsh-frame-leading-clearance, 0px))')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBe('324')

    // Drag far beyond max -> clamped to LEFT_PANE_MAX (380)
    fireEvent.pointerDown(leftHandle, { button: 0, pointerId: 2, clientX: 324 })
    fireEvent.pointerUp(leftHandle, { button: 0, pointerId: 2, clientX: 900 })
    expect(rail.style.width).toBe(`calc(${LEFT_PANE_MAX}px + var(--dsh-frame-leading-clearance, 0px))`)
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBe(String(LEFT_PANE_MAX))
    view1.unmount()

    // Remount restores persisted 380px width
    const view2 = renderMonitor()
    const rail2 = view2.container.querySelector('[data-monitor-list]') as HTMLElement
    const leftHandle2 = view2.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    expect(rail2.style.width).toBe(`calc(${LEFT_PANE_MAX}px + var(--dsh-frame-leading-clearance, 0px))`)

    // Double-click resets back to 244px and removes stored preference
    fireEvent.doubleClick(leftHandle2)
    expect(rail2.style.width).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBeNull()
    view2.unmount()
  })

  it('④ Right Shared Domain pane drag, clamping, localStorage persistence across remount, and double-click reset', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const renderMonitor = () => render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const view1 = renderMonitor()
    const panel = view1.container.querySelector('[data-shared-domain-panel]') as HTMLElement
    const rightHandle = view1.container.querySelector('[data-pane-resize-handle="right"]') as HTMLElement
    expect(panel.style.width).toBe('clamp(288px, 22vw, 400px)')

    // Drag right splitter LEFT by 100px (dx = -100) from fallback 320px -> 420px & persisted
    fireEvent.pointerDown(rightHandle, { button: 0, pointerId: 3, clientX: 800 })
    fireEvent.pointerUp(rightHandle, { button: 0, pointerId: 3, clientX: 700 })
    expect(panel.style.width).toBe('420px')
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBe('420')

    // Drag far RIGHT -> clamped to RIGHT_PANE_MIN (240px)
    fireEvent.pointerDown(rightHandle, { button: 0, pointerId: 4, clientX: 700 })
    fireEvent.pointerUp(rightHandle, { button: 0, pointerId: 4, clientX: 1200 })
    expect(panel.style.width).toBe(`${RIGHT_PANE_MIN}px`)
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBe(String(RIGHT_PANE_MIN))
    view1.unmount()

    // Remount restores 240px; double-click restores default responsive clamp()
    const view2 = renderMonitor()
    const panel2 = view2.container.querySelector('[data-shared-domain-panel]') as HTMLElement
    const rightHandle2 = view2.container.querySelector('[data-pane-resize-handle="right"]') as HTMLElement
    expect(panel2.style.width).toBe(`${RIGHT_PANE_MIN}px`)
    fireEvent.doubleClick(rightHandle2)
    expect(panel2.style.width).toBe('clamp(288px, 22vw, 400px)')
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBeNull()
    view2.unmount()
  })

  it('⑤ Keyboard resizing on both splitters (ArrowLeft / ArrowRight / Home) adjusts widths and persists', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const view = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const rail = view.container.querySelector('[data-monitor-list]') as HTMLElement
    const leftHandle = view.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    fireEvent.keyDown(leftHandle, { key: 'ArrowRight' })
    expect(rail.style.width).toBe('calc(260px + var(--dsh-frame-leading-clearance, 0px))')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBe('260')
    fireEvent.keyDown(leftHandle, { key: 'Home' })
    expect(rail.style.width).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBeNull()

    const panel = view.container.querySelector('[data-shared-domain-panel]') as HTMLElement
    const rightHandle = view.container.querySelector('[data-pane-resize-handle="right"]') as HTMLElement
    fireEvent.keyDown(rightHandle, { key: 'ArrowLeft' })
    expect(panel.style.width).toBe('336px') // 320 + 16
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBe('336')
    fireEvent.keyDown(rightHandle, { key: 'Home' })
    expect(panel.style.width).toBe('clamp(288px, 22vw, 400px)')
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBeNull()
    view.unmount()
  })

  it('⑥ D196 L1 regression: bare clicks on left/right splitters never drift width (+1px) or freeze adaptive defaults into localStorage', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const view = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const rail = view.container.querySelector('[data-monitor-list]') as HTMLElement
    const panel = view.container.querySelector('[data-shared-domain-panel]') as HTMLElement
    const leftHandle = view.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    const rightHandle = view.container.querySelector('[data-pane-resize-handle="right"]') as HTMLElement

    // Simulate the 0.5px border-box rounding trap (244.5px outer rect) that previously caused 244 -> 245 -> 246 -> 247.
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 244.5, height: 800, top: 0, left: 0, right: 244.5, bottom: 800, toJSON: () => ({}),
    })
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
      x: 900, y: 0, width: 248, height: 800, top: 0, left: 900, right: 1148, bottom: 800, toJSON: () => ({}),
    })

    // Repeated zero-movement clicks on BOTH splitters must be complete no-ops
    for (let i = 1; i <= 3; i += 1) {
      fireEvent.pointerDown(leftHandle, { button: 0, pointerId: i, clientX: 244 })
      fireEvent.pointerMove(leftHandle, { button: 0, pointerId: i, clientX: 244 })
      fireEvent.pointerUp(leftHandle, { button: 0, pointerId: i, clientX: 244 })
      fireEvent.pointerDown(rightHandle, { button: 0, pointerId: 10 + i, clientX: 900 })
      fireEvent.pointerMove(rightHandle, { button: 0, pointerId: 10 + i, clientX: 900 })
      fireEvent.pointerUp(rightHandle, { button: 0, pointerId: 10 + i, clientX: 900 })
    }
    expect(rail.style.width).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')
    expect(panel.style.width).toBe('clamp(288px, 22vw, 400px)')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(RIGHT_PANE_STORAGE_KEY)).toBeNull()

    // Real drag (+40px) starts from exact resolved width (244), producing 284px (NEVER 285px)
    fireEvent.pointerDown(leftHandle, { button: 0, pointerId: 20, clientX: 244 })
    fireEvent.pointerUp(leftHandle, { button: 0, pointerId: 20, clientX: 284 })
    expect(rail.style.width).toBe('calc(284px + var(--dsh-frame-leading-clearance, 0px))')
    expect(localStorage.getItem(LEFT_PANE_STORAGE_KEY)).toBe('284')
    view.unmount()
  })

  it('⑦ D196 L2 regression: left splitter follows detailPane & all top drag headers in DOM order (entire 8px strip stays no-drag)', () => {
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const roomSource = makeGroupRoomSource(group)
    const view = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const railHeader = view.container.querySelector('[data-monitor-rail-header]')!
    const roomHeader = view.container.querySelector('[data-group-room="grp-1"] > header')!
    const leftHandle = view.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    const rightHandle = view.container.querySelector('[data-pane-resize-handle="right"]') as HTMLElement

    // In Electron/DSH `window-drag/regions.ts`, the LAST box in DOM order wins at overlapping coordinates.
    // Left splitter MUST follow both railHeader and roomHeader in DOM order so its right 4px is NEVER overwritten by roomHeader!
    expect(railHeader.compareDocumentPosition(leftHandle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(roomHeader.compareDocumentPosition(leftHandle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(leftHandle.hasAttribute('data-window-drag-exclude')).toBe(true)
    expect(leftHandle.style.left).toBe('calc(244px + var(--dsh-frame-leading-clearance, 0px))')

    // Empty drag band must NOT mount while a group is selected; right splitter wrapper must not duplicate exclude mark
    expect(view.container.querySelector('[data-monitor-empty-drag-band]')).toBeNull()
    expect(rightHandle.parentElement?.hasAttribute('data-window-drag-exclude')).toBe(false)

    // Focus direct header is ALSO earlier in DOM order than leftHandle
    fireEvent.click(view.container.querySelector('[data-room-member-pill="chat-a"]')!)
    const focusHeader = view.container.querySelector('[data-room-focus-header="chat-a"]')!
    expect(focusHeader.compareDocumentPosition(leftHandle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    view.unmount()

    // Empty state drag band is ALSO earlier in DOM order than leftHandle
    const emptyView = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([])}
        workbenchState={makeWorkbenchState([], [])}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )
    const emptyBand = emptyView.container.querySelector('[data-monitor-empty-drag-band]')!
    const emptyLeftHandle = emptyView.container.querySelector('[data-pane-resize-handle="left"]')!
    expect(emptyBand.compareDocumentPosition(emptyLeftHandle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    emptyView.unmount()
  })

  it('⑧ D196 solver edges, dynamic viewport ceiling with macOS clearance, and body cursor/userSelect cleanup on pointerUp & lostPointerCapture', () => {
    // No right pane: left rail still clamped to preserve CENTER_PANE_MIN (360)
    const noRight = resolveWorkbenchPanes({
      viewportWidth: 640,
      leadingClearance: 0,
      leftPref: 380,
      rightPref: undefined,
      hasRightPane: false,
    })
    expect(noRight.leftBaseWidth).toBe(280) // 640 - 360
    expect(noRight.rightWidth).toBeUndefined()

    // Default (un-customized) right pane squeezes gracefully when room width is too tight for 248px + 360px
    const defaultSqueeze = resolveWorkbenchPanes({
      viewportWidth: 848,
      leadingClearance: 0,
      leftPref: undefined,
      rightPref: undefined,
      hasRightPane: true,
    })
    expect(defaultSqueeze.leftBaseWidth).toBe(244)
    expect(defaultSqueeze.rightWidth).toBe(244) // roomWidth=604, 604-248=356 < 360 -> squeezed to 604-360=244
    expect(defaultSqueeze.rightCompact).toBe(true)

    // Wide leftPref with default right pane yields so center + min right fit
    const wideLeftDefaultRight = resolveWorkbenchPanes({
      viewportWidth: 860,
      leadingClearance: 0,
      leftPref: 380,
      rightPref: undefined,
      hasRightPane: true,
    })
    expect(wideLeftDefaultRight.leftBaseWidth).toBe(260) // 860 - 360 - 240
    expect(wideLeftDefaultRight.rightWidth).toBe(240)

    // Mounted MainMonitor: viewport=960 + macOS clearance=72px dynamically caps left drag below 380px,
    // and body cursor/userSelect are set on pointerDown & cleanly restored on pointerUp AND lostPointerCapture.
    const now = Date.now()
    const botA: PanelBotProfile = { id: 'bot-a', name: '主设计师', backend: 'agy', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-1',
      label: '主设计师',
      backend: 'agy',
      cwd: '/tmp',
      status: 'idle',
      direct: true,
      createdAt: now,
      lastUsedAt: now,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: '测试群',
      hostChatId: 'chat-a',
      defaultCwd: '/tmp',
      members: [{ chatId: 'chat-a', displayName: '主设计师' }],
      createdAt: now,
      updatedAt: now,
    }
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-acp-main-monitor')) {
        return { x: 0, y: 0, width: 960, height: 800, top: 0, left: 0, right: 960, bottom: 800, toJSON: () => ({}) }
      }
      return origGetRect.call(this)
    })
    const origGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const style = origGetComputedStyle(el, pseudo)
      if (el instanceof HTMLElement && el.hasAttribute('data-acp-main-monitor')) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === 'getPropertyValue') {
              return (name: string) => (name === '--dsh-frame-leading-clearance' ? '72px' : target.getPropertyValue(name))
            }
            const val = Reflect.get(target, prop)
            return typeof val === 'function' ? val.bind(target) : val
          },
        })
      }
      return style
    })

    document.body.style.cursor = 'auto'
    document.body.style.userSelect = 'text'
    const roomSource = makeGroupRoomSource(group)
    const view = render(
      <MainMonitor
        features={makeFeaturesSource()}
        useChats={makeUseChats([chatA])}
        workbenchState={makeWorkbenchState([botA], [group])}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => makeDetailSource(chatA)}
        workbench={{
          send: async () => ({}),
          steer: async () => ({}),
          close: async () => {},
          purge: async () => {},
          createBot: async () => botA,
          createGroup: async () => group,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        panelActive
        t={t}
      />,
    )

    const rail = view.container.querySelector('[data-monitor-list]') as HTMLElement
    const leftHandle = view.container.querySelector('[data-pane-resize-handle="left"]') as HTMLElement
    // Available for left: 960 - 72 (clearance) - 360 (center) - 248 (compact right) = 280px (strictly below 380px!)
    fireEvent.pointerDown(leftHandle, { button: 0, pointerId: 30, clientX: 244 })
    expect(document.body.style.cursor).toBe('col-resize')
    expect(document.body.style.userSelect).toBe('none')
    fireEvent.pointerUp(leftHandle, { button: 0, pointerId: 30, clientX: 600 })
    expect(document.body.style.cursor).toBe('auto')
    expect(document.body.style.userSelect).toBe('text')
    expect(rail.style.width).toBe('calc(280px + var(--dsh-frame-leading-clearance, 0px))')

    // lostPointerCapture ends drag and restores body cursor/userSelect cleanly
    fireEvent.pointerDown(leftHandle, { button: 0, pointerId: 31, clientX: 280 })
    expect(leftHandle.getAttribute('data-dragging')).toBe('true')
    expect(document.body.style.cursor).toBe('col-resize')
    fireEvent(leftHandle, new Event('lostpointercapture', { bubbles: true }))
    // PointerEvent with matching pointerId triggers handlePointerCancel on lostPointerCapture
    const lostEv = new Event('lostpointercapture', { bubbles: true }) as Event & { pointerId: number }
    Object.defineProperty(lostEv, 'pointerId', { value: 31 })
    fireEvent(leftHandle, lostEv)
    expect(leftHandle.getAttribute('data-dragging')).toBeNull()
    expect(document.body.style.cursor).toBe('auto')
    expect(document.body.style.userSelect).toBe('text')
    view.unmount()
  })
})
