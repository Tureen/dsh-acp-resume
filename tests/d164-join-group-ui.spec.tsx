// @vitest-environment jsdom
/**
 * D164 UI Tests:
 *
 * Mutations:
 *   ④ Join-group confirmation modal explicitly states session disposition:
 *      - Idle ungrouped Bot -> `takeover` (will take over existing session, history readable by teammates)
 *      - Busy ungrouped Bot -> `takeover-busy` (explains Bot is currently running, will still take over SAME session without creating a blank one, current turn finishes then group context attaches)
 *      - Ungrouped Bot with no session yet -> `fresh` (explains a fresh group session will be created)
 *      - Quick direct chat "Convert to Bot & add" -> `CreateBotModal` shows `[data-convert-quick-direct-notice]` explaining new Bot & fresh session while keeping original quick-direct history intact.
 *   ⑤ Legacy orphaned pre-group session (`groupId === undefined`, untouched) AND `joinedFromChatId` source session are both visible in Focus Direct `⋯` menu ("查看入组前的对话（只读）") and open read-only history modal.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect, children }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id?: string; readonly label?: string; readonly disabled?: boolean; readonly type?: string }[]
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map((item, idx) => (
            item.type === 'separator' || item.id === undefined ? null : (
              <button key={item.id ?? idx} type="button" role="menuitem" data-menu-item={item.id} disabled={item.disabled} onClick={() => { if (!item.disabled) onSelect?.(item.id!) }}>
                {item.label}
              </button>
            )
          ))}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, description, footer, className, contentClassName, children }: {
    open: boolean; title: string; description?: ReactNode; footer?: ReactNode; className?: string; contentClassName?: string; children?: ReactNode
  }) => open ? (
    <div role="dialog" aria-label={title} className={className}>
      <div className={contentClassName}>
        <h2>{title}</h2>
        {description ? <p data-modal-desc="">{description}</p> : null}
        {children}
      </div>
      {footer ? <div data-modal-footer="">{footer}</div> : null}
    </div>
  ) : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: () => null,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@deepseek-ai/dsh-client-ui-session-panel/client', () => ({
  SessionPanelRunningOrb: () => <span data-running-orb="" />,
}))

import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { CreateBotModal, GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  WorkbenchStateSnapshot,
} from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function makeObservable<T>(initial: T): Observable<T> {
  return { getSnapshot: () => initial, subscribe: () => () => {} }
}

function makeDetailSource(initial: DetailSnapshot): DetailSource {
  return {
    getSnapshot: () => initial,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => undefined,
  }
}

function makeRoomSource(initial: GroupRoomSnapshot): GroupRoomSourceFace {
  return {
    getSnapshot: () => initial,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
  }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('D164 · Join-group modal clarity & legacy pre-group history visibility (UI)', () => {
  it('④ MainMonitor & GroupSettingsModal join confirmation dialogs clearly disclose session disposition for idle, busy, fresh, and quick-direct conversion', async () => {
    const botBusy: PanelBotProfile = { id: 'bot-busy', name: '问题分析', purpose: '分析问题', createdAt: 1000, updatedAt: 1000 }
    const chatBusy: PanelChat = {
      chatId: 'chat-4f2c', botId: 'bot-busy', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 2000, turnCount: 20, inFlight: { startedAt: 1900 },
    }
    const group: PanelGroupRecord = { id: 'grp-1', name: '排障群', members: [], createdAt: 1000, updatedAt: 1000, decisionCount: 0 }
    const featuresSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, workflowEnabled: false, rolesEnabled: true } }
    const featuresSource = { getSnapshot: () => featuresSnap, subscribe: () => () => {}, refresh: async () => {} }
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatBusy] }
    const wbSource = makeObservable<WorkbenchStateSnapshot>({ status: 'ready', bots: [botBusy], groups: [group] })

    const view1 = render(
      <MainMonitor
        useChats={sel => sel(chatsSnap)}
        features={featuresSource}
        sourceFor={() => makeDetailSource({ status: 'ready', chat: chatBusy, entries: [], total: 0, fetchedAt: 2000 })}
        groupRoomSourceFor={() => makeRoomSource({ status: 'ready', group, entries: [], handoffs: [], hasMore: false })}
        workbenchState={wbSource}
        workbench={{
          start: async () => ({ chatId: 'x' }),
          send: async () => ({ direct: true }),
          createBot: async () => ({ bot: botBusy, chat: chatBusy }),
          createGroup: async () => group,
          addGroupBot: async () => ({ group, chatId: chatBusy.chatId }),
          addGroupMember: async () => group,
          removeGroupMember: async () => group,
          updateGroup: async () => group,
          deleteGroup: async () => {},
        }}
        t={t}
      />,
    )

    fireEvent.click(view1.container.querySelector('[data-bot-row="bot-busy"]')!)
    await waitFor(() => { expect(view1.container.querySelector('[data-bot-pending-join-trigger]')).not.toBeNull() })
    fireEvent.click(view1.container.querySelector('[data-bot-pending-join-trigger]')!)
    await waitFor(() => { expect(view1.container.querySelector('[role="menuitem"]')).not.toBeNull() })
    fireEvent.click(view1.container.querySelector('[role="menuitem"]')!)

    await waitFor(() => {
      expect(view1.container.querySelector('[data-join-session-mode="takeover-busy"]')).not.toBeNull()
      const desc = view1.container.querySelector('[data-modal-desc]')
      expect(desc).not.toBeNull()
      expect(desc!.textContent).toContain('正在运行')
      expect(desc!.textContent).toContain('直接接管现有会话')
      expect(desc!.textContent).toContain('不会新建空白会话')
    })
    view1.unmount()

    // D165 guard: MainMonitor checks running state of the SELECTED chat (`pendingJoinGroup.chatId`), not merely the first chat of the Bot!
    // Bot has a busy chat (`chat-busy-first`, sorted first by `chatsByBotId`) AND an idle chat (`chat-idle-selected`).
    const chatBusyFirst: PanelChat = {
      chatId: 'chat-busy-first', botId: 'bot-busy', cwd: '/tmp/busy-first', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 1500, turnCount: 2, inFlight: { startedAt: 1400 },
    }
    const chatIdleSelected: PanelChat = {
      chatId: 'chat-idle-selected', botId: 'bot-busy', cwd: '/tmp/idle-selected', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 3000, turnCount: 5,
    }
    const chatsSnapTwo: ChatsSnapshot = { status: 'ready', chats: [chatBusyFirst, chatIdleSelected] }
    const viewSelected = render(
      <MainMonitor
        useChats={sel => sel(chatsSnapTwo)}
        features={featuresSource}
        sourceFor={id => makeDetailSource({ status: 'ready', chat: id === 'chat-idle-selected' ? chatIdleSelected : chatBusyFirst, entries: [], total: 0, fetchedAt: 3000 })}
        groupRoomSourceFor={() => makeRoomSource({ status: 'ready', group, entries: [], handoffs: [], hasMore: false })}
        workbenchState={wbSource}
        workbench={{
          start: async () => ({ chatId: 'x' }),
          send: async () => ({ direct: true }),
          createBot: async () => ({ bot: botBusy, chat: chatIdleSelected }),
          createGroup: async () => group,
          addGroupBot: async () => ({ group, chatId: chatIdleSelected.chatId }),
          addGroupMember: async () => group,
          removeGroupMember: async () => group,
          updateGroup: async () => group,
          deleteGroup: async () => {},
        }}
        t={t}
      />,
    )
    fireEvent.click(viewSelected.container.querySelector('[data-bot-row="bot-busy"]')!)
    await waitFor(() => { expect(viewSelected.container.querySelector('[data-bot-history-trigger]')).not.toBeNull() })
    // Switch selected chat from `chat-busy-first` (busy, first in `chatsByBotId`) to `chat-idle-selected` (idle).
    fireEvent.click(viewSelected.container.querySelector('[data-bot-history-trigger]')!)
    await waitFor(() => {
      const items = Array.from(viewSelected.container.querySelectorAll('[role="menuitem"]'))
      expect(items.some(el => (el.textContent ?? '').includes('idle-selected'))).toBe(true)
    })
    const idleItem = Array.from(viewSelected.container.querySelectorAll('[role="menuitem"]'))
      .find(el => (el.textContent ?? '').includes('idle-selected'))!
    fireEvent.click(idleItem)
    await waitFor(() => { expect(viewSelected.container.querySelector('[data-bot-pending-join-trigger]')).not.toBeNull() })
    fireEvent.click(viewSelected.container.querySelector('[data-bot-pending-join-trigger]')!)
    await waitFor(() => {
      const items = Array.from(viewSelected.container.querySelectorAll('[role="menuitem"]'))
      expect(items.some(el => (el.textContent ?? '').includes('排障群'))).toBe(true)
    })
    const groupItem = Array.from(viewSelected.container.querySelectorAll('[role="menuitem"]'))
      .find(el => (el.textContent ?? '').includes('排障群'))!
    fireEvent.click(groupItem)
    await waitFor(() => {
      // Because selected chat `chat-idle-selected` is idle, mode MUST be `takeover` (NOT `takeover-busy` from `chat-busy-first`)!
      expect(viewSelected.container.querySelector('[data-join-session-mode="takeover"]')).not.toBeNull()
    })
    viewSelected.unmount()

    // GroupSettingsModal: idle takeover vs no-session fresh vs BUSY takeover (D165 guard)
    const view2 = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={[]}
        candidates={[
          { chatId: 'chat-idle', botId: 'bot-idle', name: '空闲Bot', cwd: '/tmp', hasExistingSession: true, running: false },
          { chatId: 'chat-empty', botId: 'bot-empty', name: '无会话Bot', cwd: '/tmp', hasExistingSession: false, running: false },
          { chatId: 'chat-busy-cand', botId: 'bot-busy-cand', name: '忙碌Bot', cwd: '/tmp', hasExistingSession: true, running: true },
        ]}
        onUpdate={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const addBtns = view2.container.querySelectorAll<HTMLButtonElement>('[data-group-candidate-add]')
    fireEvent.click(addBtns[0]!)
    await waitFor(() => {
      expect(view2.container.querySelector('[data-join-session-mode="takeover"]')).not.toBeNull()
      const desc = view2.container.querySelector('[data-modal-desc]')
      expect(desc!.textContent).toContain('直接接管')
    })
    const innerCancel = Array.from(view2.container.querySelectorAll('[role="dialog"]')).at(-1)!.querySelector('[data-modal-autofocus]')!
    fireEvent.click(innerCancel)
    await waitFor(() => {
      expect(view2.container.querySelector('[data-group-candidate-add="bot-empty"]')).not.toBeNull()
    })
    fireEvent.click(view2.container.querySelector('[data-group-candidate-add="bot-empty"]')!)
    await waitFor(() => {
      expect(view2.container.querySelector('[data-join-session-mode="fresh"]')).not.toBeNull()
      const desc = view2.container.querySelector('[data-modal-desc]')
      expect(desc!.textContent).toContain('新建群组专属会话')
    })
    const innerCancel2 = Array.from(view2.container.querySelectorAll('[role="dialog"]')).at(-1)!.querySelector('[data-modal-autofocus]')!
    fireEvent.click(innerCancel2)
    await waitFor(() => {
      expect(view2.container.querySelector('[data-group-candidate-add="bot-busy-cand"]')).not.toBeNull()
    })
    fireEvent.click(view2.container.querySelector('[data-group-candidate-add="bot-busy-cand"]')!)
    await waitFor(() => {
      expect(view2.container.querySelector('[data-join-session-mode="takeover-busy"]')).not.toBeNull()
      const desc = view2.container.querySelector('[data-modal-desc]')
      expect(desc!.textContent).toContain('正在运行')
      expect(desc!.textContent).toContain('不会新建空白会话')
    })
    view2.unmount()

    // Quick direct chat "Convert to Bot & add" -> CreateBotModal MUST explicitly disclose fresh session & untouched quick-direct history
    const view3 = render(
      <CreateBotModal
        open
        initialName="临时排查对话"
        initialCwd="/tmp"
        convertingQuickDirectName="临时排查对话"
        onCreate={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const notice = view3.container.querySelector('[data-convert-quick-direct-notice]')
    expect(notice).not.toBeNull()
    expect(notice!.textContent).toContain('新建')
    expect(notice!.textContent).toContain('原快速直聊')
    view3.unmount()
  })

  it('⑤ Pre-existing orphaned pre-group session (`chat-4f2c`) is visible in Focus Direct `⋯` menu and opens read-only history modal', async () => {
    const bot: PanelBotProfile = { id: 'bot-ana', name: '问题分析', purpose: '定位线上问题', createdAt: 1000, updatedAt: 1000 }
    const legacyChat: PanelChat = {
      chatId: 'chat-4f2c', botId: 'bot-ana', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: false, direct: true, lastActive: 1500, turnCount: 20,
    }
    const groupChat: PanelChat = {
      chatId: 'chat-82cf', botId: 'bot-ana', groupId: 'grp-1', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 3000, turnCount: 3,
    }
    const group: PanelGroupRecord = {
      id: 'grp-1', name: '排障群', hostChatId: 'chat-82cf',
      members: [{ chatId: 'chat-82cf', displayName: '问题分析' }],
      createdAt: 2000, updatedAt: 3000, decisionCount: 0,
    }
    const legacyDetail = makeDetailSource({
      status: 'ready',
      chat: legacyChat,
      entries: [{
        seq: 1, kind: 'turn', startedAt: 1400, at: 1500,
        message: '入组前的第 20 轮排查记录', output: '已定位到根因在连接池超时。',
        stopReason: 'completed', freshSession: false, messageMore: false, outputMore: false,
      }],
      total: 1,
      fetchedAt: 3000,
    })
    const emptyDetail = makeDetailSource({ status: 'ready', chat: groupChat, entries: [], total: 0, fetchedAt: 3000 })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource({ status: 'ready', group, entries: [], handoffs: [], hasMore: false })}
        chats={[legacyChat, groupChat]}
        bots={[bot]}
        focusChatId="chat-82cf"
        tabVisible
        sourceFor={id => (id === 'chat-4f2c' ? legacyDetail : emptyDetail)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    fireEvent.click(container.querySelector('[data-focus-bot-more]')!)
    await waitFor(() => {
      const legacyItem = container.querySelector('[data-menu-item="legacy:chat-4f2c"]')
      expect(legacyItem).not.toBeNull()
      expect(legacyItem!.textContent).toContain('查看入组前的对话')
    })
    fireEvent.click(container.querySelector('[data-menu-item="legacy:chat-4f2c"]')!)
    await waitFor(() => {
      const dlg = container.querySelector('[role="dialog"]')
      expect(dlg).not.toBeNull()
      expect(dlg!.textContent).toContain('入组前的第 20 轮排查记录')
      expect(dlg!.textContent).toContain('已定位到根因在连接池超时')
    })
  })

  it('⑤-b Focus Direct `⋯` menu also resolves pre-group chat strictly via `member.joinedFromChatId` even when source chat has no matching botId (D165 guard)', async () => {
    const bot: PanelBotProfile = { id: 'bot-new', name: '新成员Bot', purpose: '分析', createdAt: 1000, updatedAt: 1000 }
    // Notice `sourceChat` has NO `botId` (cannot match by botId; MUST match via `member.joinedFromChatId`!)
    const sourceChat: PanelChat = {
      chatId: 'chat-source-only', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: false, direct: true, lastActive: 1200, turnCount: 4,
    }
    const groupChat: PanelChat = {
      chatId: 'chat-grp-new', botId: 'bot-new', groupId: 'grp-2', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 3000, turnCount: 1,
    }
    const group: PanelGroupRecord = {
      id: 'grp-2', name: '溯源群', hostChatId: 'chat-grp-new',
      members: [{ chatId: 'chat-grp-new', displayName: '新成员Bot', joinedFromChatId: 'chat-source-only', joinDisposition: 'created-fresh', joinSkipReason: 'non-direct' }],
      createdAt: 2000, updatedAt: 3000, decisionCount: 0,
    }
    const srcDetail = makeDetailSource({
      status: 'ready',
      chat: sourceChat,
      entries: [{
        seq: 1, kind: 'turn', startedAt: 1100, at: 1200,
        message: '来自 joinedFromChatId 的历史记录', output: '这是通过来源字段关联的旧会话。',
        stopReason: 'completed', freshSession: false, messageMore: false, outputMore: false,
      }],
      total: 1,
      fetchedAt: 3000,
    })
    const emptyDetail = makeDetailSource({ status: 'ready', chat: groupChat, entries: [], total: 0, fetchedAt: 3000 })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={makeRoomSource({ status: 'ready', group, entries: [], handoffs: [], hasMore: false })}
        chats={[sourceChat, groupChat]}
        bots={[bot]}
        focusChatId="chat-grp-new"
        tabVisible
        sourceFor={id => (id === 'chat-source-only' ? srcDetail : emptyDetail)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    fireEvent.click(container.querySelector('[data-focus-bot-more]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-menu-item="legacy:chat-source-only"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-menu-item="legacy:chat-source-only"]')!)
    await waitFor(() => {
      const dlg = container.querySelector('[role="dialog"]')
      expect(dlg).not.toBeNull()
      expect(dlg!.textContent).toContain('来自 joinedFromChatId 的历史记录')
    })
  })
})
