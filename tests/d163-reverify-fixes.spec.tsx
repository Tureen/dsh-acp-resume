// @vitest-environment jsdom
/**
 * D163 Reverify Fixes (2.1.10):
 *
 * 1. D161-B zero effort borrowing (real pool, no mocked `probeChatOptions`):
 *    - Uncached model B returns `effort: undefined, effortKnownForModel: false` (strictly aligned with `backendOptions`),
 *      NEVER borrowing model A's options or `current: 'medium'`.
 *    - Rejects setting an unprobed model's effort (`max`); real `probeChatOptions` spawns probe and learns B's true levels (`[low, high]`).
 *    - UI `ChatSettings` shows explicit pending ("待探测") while probing, "无法探测" on failure/negative-cache,
 *      and triggers a second probe after switching to another uncached model.
 * 2. D161-C shared workspace state between top `+` and Quick Direct section `+`, busy guard, and join-group modal shell classes.
 * 3. D162 missing branches:
 *    - `ask_user` reply path immediate clear + failure rollback (text, replyingAsk quote bar, cursorPos).
 *    - Group Room failure rollback of `explicitMentionPicks`, staged images, and cursorPos.
 *    - Cross-group / focus-switch failure: notifies current view via `onCrossRoomSendFailed` ("发送失败，草稿已还原到…"),
 *      does NOT leak error onto the new view, preserves attachments across switch-back, and recovers when switching
 *      away & back BEFORE the rejection settles.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
    items?: readonly { readonly id?: string; readonly label?: string; readonly disabled?: boolean; readonly type?: string; readonly submenu?: readonly { readonly id: string; readonly label: string; readonly disabled?: boolean }[] }[]
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map((item, idx) => (
            item.type === 'separator' ? null : (
              <div key={item.id ?? idx}>
                {item.id !== undefined ? (
                  <button type="button" role="menuitem" data-menu-item={item.id} disabled={item.disabled} onClick={() => { if (!item.disabled) onSelect?.(item.id!) }}>
                    {item.label}
                  </button>
                ) : null}
                {item.submenu?.map(sub => (
                  <button key={sub.id} type="button" role="menuitem" data-menu-item={sub.id} disabled={sub.disabled} onClick={() => { if (!sub.disabled) onSelect?.(sub.id) }}>
                    {sub.label}
                  </button>
                ))}
              </div>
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
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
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

import type { ChatOptions } from '../src/chat-options.ts'
import { ChatSettingsForm } from '../src/client/ChatSettings.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { WORKBENCH_MODAL_CONTENT_CLASS, WORKBENCH_MODAL_DIALOG_CLASS } from '../src/client/panel-chrome.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  BackendStatusSnapshot,
  BackendStatusSourceFace,
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupPostImage,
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

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeObservable<T>(initial: T): Observable<T> & { set: (next: T) => void } {
  let snap = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snap,
    subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    set: next => { snap = next; for (const fn of listeners) fn() },
  }
}

function makeRoomSource(initial: GroupRoomSnapshot) {
  let snap = initial
  const listeners = new Set<() => void>()
  const source: GroupRoomSourceFace = {
    getSnapshot: () => snap,
    subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    refresh: async () => {},
    loadOlder: async () => {},
  }
  return {
    source,
    setSnapshot: (next: GroupRoomSnapshot) => {
      snap = next
      for (const fn of listeners) fn()
    },
  }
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

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('D163 · UI Reverify Fixes (D161-B pending/failed + D161-C shared cwd/guards + D162 ask/attachments/cross-room rollback)', () => {
  it('① UI ChatSettings D161-B: displays explicit pending state while probing, "无法探测" on failed probe, and re-probes on model switch', async () => {
    const chat: PanelChat = {
      chatId: 'chat-probe-ui', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: false, direct: true, lastActive: 1000,
    }
    const probe1 = deferred<ChatOptions>()
    const probe2 = deferred<ChatOptions>()
    let model = 'claude-haiku'
    const readCalls: { chatId: string; probe?: boolean }[] = []
    const actions = {
      read: vi.fn((chatId: string, opts?: { readonly probe?: boolean }): Promise<ChatOptions> => {
        readCalls.push({ chatId, probe: opts?.probe })
        if (opts?.probe) {
          return model === 'claude-haiku' ? probe1.promise : probe2.promise
        }
        return Promise.resolve({
          backend: 'kiro-cli',
          supported: true,
          canChange: true,
          reason: 'released',
          effortKnownForModel: false,
          model: {
            current: model,
            options: [
              { value: 'claude-haiku', name: 'claude-haiku' },
              { value: 'claude-sonnet', name: 'claude-sonnet' },
            ],
          },
        })
      }),
      change: vi.fn(async (_chatId: string, field: 'model' | 'effort', value: string) => {
        if (field === 'model') model = value
      }),
    }

    const { container } = render(<ChatSettingsForm chat={chat} actions={actions} t={t} />)

    // While first probe is in flight: explicit pending state, ZERO effort select!
    await waitFor(() => {
      expect(container.querySelector('[data-effort-probe-state="pending"]')).not.toBeNull()
    })
    expect(container.querySelectorAll('select').length).toBe(1) // only model select

    // First probe fails / returns still unknown -> explicit "无法探测" (failed), NOT stuck on borrowed options!
    await act(async () => {
      probe1.resolve({
        backend: 'kiro-cli',
        supported: true,
        canChange: true,
        reason: 'released',
        effortKnownForModel: false,
        model: {
          current: 'claude-haiku',
          options: [
            { value: 'claude-haiku', name: 'claude-haiku' },
            { value: 'claude-sonnet', name: 'claude-sonnet' },
          ],
        },
      })
      await Promise.resolve()
    })
    await waitFor(() => {
      const failed = container.querySelector('[data-effort-probe-state="failed"]')
      expect(failed).not.toBeNull()
      expect(failed!.textContent).toContain('无法探测')
    })

    // Switch model -> triggers second probe -> transitions pending -> real options [low, high]!
    fireEvent.change(container.querySelector('select')!, { target: { value: 'claude-sonnet' } })
    await waitFor(() => {
      expect(readCalls.filter(c => c.probe === true).length).toBe(2)
      expect(container.querySelector('[data-effort-probe-state="pending"]')).not.toBeNull()
    })
    await act(async () => {
      probe2.resolve({
        backend: 'kiro-cli',
        supported: true,
        canChange: true,
        reason: 'released',
        effortKnownForModel: true,
        model: {
          current: 'claude-sonnet',
          options: [
            { value: 'claude-haiku', name: 'claude-haiku' },
            { value: 'claude-sonnet', name: 'claude-sonnet' },
          ],
        },
        effort: {
          current: 'low',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
        },
      })
      await Promise.resolve()
    })
    await waitFor(() => {
      const selects = container.querySelectorAll('select')
      expect(selects.length).toBe(2)
      expect((selects[1] as HTMLSelectElement).value).toBe('low')
    })
  })

  it('③ D161-C shared cwd between top `+` and Quick Direct `+`, busy guard, and join-group modal shell classes', async () => {
    const botSolo: PanelBotProfile = { id: 'bot-solo', name: '独立Bot', purpose: '测试', createdAt: 1000, updatedAt: 1000 }
    const chatSolo: PanelChat = {
      chatId: 'chat-solo', botId: 'bot-solo', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 1000,
    }
    const group1: PanelGroupRecord = {
      id: 'grp-1', name: '研发组', members: [], createdAt: 1000, updatedAt: 1000, decisionCount: 0,
    }
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatSolo] }
    const wbSource = makeObservable<WorkbenchStateSnapshot>({ status: 'ready', bots: [botSolo], groups: [group1] })
    const backendSource: BackendStatusSourceFace = {
      ...makeObservable({
        status: 'ready' as const,
        data: {
          defaultBackend: 'kiro-cli',
          backends: [{ id: 'kiro-cli', displayName: 'Kiro CLI', readiness: 'ready', configured: true, protocol: 'acp' } as never],
        } as unknown as BackendStatusSnapshot,
      }),
      refresh: async () => {},
      refreshIfStale: async () => {},
    }
    const startGate = deferred<{ readonly chatId: string }>()
    const startMock = vi.fn(() => startGate.promise)
    const pickDirectory = vi.fn(async () => '/tmp/WS-SHARED')

    const featuresSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, workflowEnabled: false, rolesEnabled: true } }
    const featuresSource = {
      getSnapshot: () => featuresSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const { container } = render(
      <MainMonitor
        useChats={sel => sel(chatsSnap)}
        features={featuresSource}
        sourceFor={() => makeDetailSource({ status: 'ready', chat: chatSolo, entries: [], total: 0, fetchedAt: 1000 })}
        groupRoomSourceFor={() => makeRoomSource({ status: 'ready', group: group1, entries: [], handoffs: [], hasMore: false }).source}
        workbenchState={wbSource}
        backendStatus={backendSource}
        pickDirectory={pickDirectory}
        workbench={{
          start: startMock,
          send: async () => ({ direct: true }),
          createBot: async () => ({ bot: botSolo, chat: chatSolo }),
          createGroup: async () => group1,
          addGroupBot: async () => ({ group: group1, chatId: chatSolo.chatId }),
          addGroupMember: async () => group1,
          removeGroupMember: async () => group1,
          updateGroup: async () => group1,
          deleteGroup: async () => {},
        }}
        t={t}
      />,
    )

    // 1. Pick `/tmp/WS-SHARED` in top `+` menu
    fireEvent.click(container.querySelector('[data-workbench-new-trigger]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-menu-item="workbench:pick-cwd"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-menu-item="workbench:pick-cwd"]')!)
    await waitFor(() => {
      expect(pickDirectory).toHaveBeenCalledTimes(1)
    })

    // 2. Open Quick Direct section `+` WITHOUT refreshing -> MUST immediately show `WS-SHARED` and pass `{ cwd: '/tmp/WS-SHARED' }`!
    const sectionAdd = container.querySelector<HTMLButtonElement>('[data-quick-direct-new]')!
    fireEvent.click(sectionAdd)
    await waitFor(() => {
      const cwdItems = Array.from(container.querySelectorAll('[data-menu-item="workbench:pick-cwd"]'))
      expect(cwdItems.some(el => el.textContent?.includes('WS-SHARED'))).toBe(true)
    })
    const backendItem = container.querySelector('[data-workbench-section="quick-direct"] [data-menu-item^="backend:"], [data-workbench-section="quick-direct"] [data-menu-item="direct:default"]')!
    fireEvent.click(backendItem)

    await waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(1)
      expect(startMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/tmp/WS-SHARED' }))
      expect(sectionAdd.disabled).toBe(true)
    })
    await act(async () => {
      startGate.resolve({ chatId: 'chat-new-qd' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(sectionAdd.disabled).toBe(false)
    })

    // 3. Join-group confirmation modal MUST carry WORKBENCH_MODAL_DIALOG_CLASS + WORKBENCH_MODAL_CONTENT_CLASS
    fireEvent.click(container.querySelector('[data-bot-row="bot-solo"]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-bot-pending-join-trigger]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-bot-pending-join-trigger]')!)
    await waitFor(() => {
      expect(container.querySelector('[role="menuitem"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[role="menuitem"]')!)
    await waitFor(() => {
      const dialog = container.querySelector('[role="dialog"]')
      expect(dialog).not.toBeNull()
      expect(dialog!.className).toContain(WORKBENCH_MODAL_DIALOG_CLASS)
      expect(dialog!.querySelector(`.${WORKBENCH_MODAL_CONTENT_CLASS}`)).not.toBeNull()
    })
  })

  it('④ D162 ask_user reply path + Group Room full rollback (@ pick, image, cursorPos) + cross-room failure toast & switch-away/back recovery', async () => {
    const botA: PanelBotProfile = { id: 'bot-a', name: '评审官', purpose: '评审', createdAt: 1000, updatedAt: 1000 }
    const chatA: PanelChat = {
      chatId: 'chat-a', botId: 'bot-a', cwd: '/tmp', backend: 'kiro-cli', backendDisplay: 'Kiro CLI',
      active: true, direct: true, lastActive: 1000, effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const groupA: PanelGroupRecord = {
      id: 'grp-a', name: '复验群A', hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: '评审官' }],
      createdAt: 1000, updatedAt: 1000, decisionCount: 0,
    }
    const uploadedImage: PanelGroupPostImage = { path: '/tmp/shot.png', name: 'shot.png', mimeType: 'image/png', size: 128 }
    const uploadedFile: PanelGroupPostFile = { path: '/tmp/plan.md', name: 'plan.md', mimeType: 'text/markdown', size: 256 }

    // Part A: ask_user reply path immediate clear + failure rollback (text + replyingAsk banner + cursor)
    const askGate = deferred<void>()
    const onReplyUserAsk = vi.fn(() => askGate.promise)
    const roomA = makeRoomSource({
      status: 'ready',
      group: groupA,
      entries: [],
      handoffs: [],
      hasMore: false,
    })
    const detailA = makeDetailSource({ status: 'ready', chat: chatA, entries: [], total: 0, fetchedAt: 1000 })
    const domainA = makeObservable({
      status: 'ready' as const,
      groupId: groupA.id,
      tasksRevision: 1,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      userAsks: [{
        askId: 'ask-1',
        groupId: groupA.id,
        fromChatId: 'chat-a',
        fromName: '评审官',
        question: '是否合并 PR？',
        state: 'pending' as const,
        createdAt: 1000,
      }],
    })
    const roomSourceWithDomain: GroupRoomSourceFace = {
      ...roomA.source,
      domain: { ...domainA, refresh: async () => {} },
    }

    const { container, unmount } = render(
      <GroupRoomView
        group={groupA}
        source={roomSourceWithDomain}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => detailA}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onReplyUserAsk={onReplyUserAsk}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Click "回复" on pending ask card to populate replyingAsk banner
    await waitFor(() => {
      expect(container.querySelector('[data-user-ask-reply="ask-1"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-user-ask-reply="ask-1"]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-room-ask-quote="ask-1"]')).not.toBeNull()
    })
    const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '@评审官 可以合并' } })
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-room-send]')!)

    // Immediately clears BOTH text AND replyingAsk banner before RPC resolves!
    await waitFor(() => {
      expect(input.value).toBe('')
      expect(container.querySelector('[data-room-ask-quote="ask-1"]')).toBeNull()
      expect(container.querySelector('[data-room-post-pending]')).not.toBeNull()
    })

    // Failure restores text AND replyingAsk banner!
    await act(async () => {
      askGate.reject(new Error('ask reply failed'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(input.value).toBe('@评审官 可以合并')
      expect(container.querySelector('[data-room-ask-quote="ask-1"]')).not.toBeNull()
      expect(container.querySelector('[data-room-post-pending]')).toBeNull()
    })
    unmount()

    // Part B: Group Room @ pick + image + file rollback + cross-group failure notification & switch-away/back recovery!
    const failPostGate = deferred<{ readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
    const onPostMessage = vi.fn(() => failPostGate.promise)
    const onCrossRoomSendFailed = vi.fn()

    // Mock FileReader for image dataURL preview in jsdom
    const origFileReader = globalThis.FileReader
    class StubFileReader {
      result: string | null = 'data:image/png;base64,iVBORw0KGgo='
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      readAsDataURL() { queueMicrotask(() => { this.onload?.() }) }
    }
    vi.stubGlobal('FileReader', StubFileReader)
    try {
      const view1 = render(
        <GroupRoomView
          group={groupA}
          source={roomA.source}
          chats={[chatA]}
          bots={[botA]}
          tabVisible
          sourceFor={() => detailA}
          onPostMessage={onPostMessage}
          onUploadImage={async () => uploadedImage}
          onUploadFile={async () => uploadedFile}
          onCrossRoomSendFailed={onCrossRoomSendFailed}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      const fileInput = view1.container.querySelector<HTMLInputElement>('[data-room-image-input]')!
      fireEvent.change(fileInput, {
        target: {
          files: [
            new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' }),
            new File(['# plan'], 'plan.md', { type: 'text/markdown' }),
          ],
        },
      })
      await waitFor(() => {
        expect(view1.container.querySelector('[data-room-staged-image]')).not.toBeNull()
        expect(view1.container.querySelector('[data-staged-file-chip]')).not.toBeNull()
      })
      const ta1 = view1.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      // Pick @评审官 from autocomplete to record explicitMentionPicks
      fireEvent.change(ta1, { target: { value: '@评', selectionStart: 2 } })
      await waitFor(() => {
        expect(view1.container.querySelector('[data-mention-option]')).not.toBeNull()
      })
      fireEvent.mouseDown(view1.container.querySelector('[data-mention-option]')!)
      fireEvent.change(ta1, { target: { value: '@评审官 附带图和文档', selectionStart: 12 } })
      fireEvent.click(view1.container.querySelector<HTMLButtonElement>('[data-room-send]')!)

      await waitFor(() => {
        expect(ta1.value).toBe('')
        expect(view1.container.querySelector('[data-room-staged-image]')).toBeNull()
        expect(view1.container.querySelector('[data-staged-file-chip]')).toBeNull()
      })

      // Simulate user switching away to another group BEFORE rejection arrives -> unmount view1
      view1.unmount()

      // Now rejection settles while user is in another group -> notifies current view & persists draft + attachments!
      await act(async () => {
        failPostGate.reject(new Error('network drop'))
        await Promise.resolve()
      })
      expect(onCrossRoomSendFailed).toHaveBeenCalledWith('复验群A')

      // User switches back to Group A -> BOTH draft text AND image + file attachments are restored!
      const view2 = render(
        <GroupRoomView
          group={groupA}
          source={roomA.source}
          chats={[chatA]}
          bots={[botA]}
          tabVisible
          sourceFor={() => detailA}
          onPostMessage={onPostMessage}
          onUploadImage={async () => uploadedImage}
          onUploadFile={async () => uploadedFile}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      await waitFor(() => {
        const ta2 = view2.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
        expect(ta2.value).toBe('@评审官 附带图和文档')
        expect(view2.container.querySelector('[data-room-staged-image]')).not.toBeNull()
        expect(view2.container.querySelector('[data-staged-file-chip]')).not.toBeNull()
      })
      view2.unmount()

      // Part C: Race — user switches away AND switches back BEFORE rejection settles -> live input recovers immediately when rejection arrives!
      const raceGate = deferred<{ readonly wokenChatIds: readonly string[]; readonly skipped: readonly string[] }>()
      const onPostRace = vi.fn(() => raceGate.promise)
      const viewRace1 = render(
        <GroupRoomView
          group={groupA}
          source={roomA.source}
          chats={[chatA]}
          bots={[botA]}
          tabVisible
          sourceFor={() => detailA}
          onPostMessage={onPostRace}
          onUploadFile={async () => uploadedFile}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      fireEvent.change(viewRace1.container.querySelector<HTMLInputElement>('[data-room-image-input]')!, {
        target: { files: [new File(['# race'], 'plan.md', { type: 'text/markdown' })] },
      })
      await waitFor(() => {
        expect(viewRace1.container.querySelector('[data-staged-file-chip]')).not.toBeNull()
      })
      const taRace1 = viewRace1.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      fireEvent.change(taRace1, { target: { value: '切走又切回再失败的草稿' } })
      fireEvent.click(viewRace1.container.querySelector<HTMLButtonElement>('[data-room-send]')!)
      await waitFor(() => { expect(taRace1.value).toBe('') })

      // Switch away AND immediately switch back BEFORE raceGate rejects
      viewRace1.unmount()
      const viewRace2 = render(
        <GroupRoomView
          group={groupA}
          source={roomA.source}
          chats={[chatA]}
          bots={[botA]}
          tabVisible
          sourceFor={() => detailA}
          onPostMessage={onPostRace}
          onUploadFile={async () => uploadedFile}
          onOpenChat={() => {}}
          onOpenGroupSettings={() => {}}
          t={t}
        />,
      )
      const taRace2 = viewRace2.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      expect(taRace2.value).toBe('')

      // Now rejection settles while viewRace2 is mounted on the SAME draftKey -> recovers live immediately!
      await act(async () => {
        raceGate.reject(new Error('late timeout'))
        await Promise.resolve()
      })
      await waitFor(() => {
        expect(taRace2.value).toBe('切走又切回再失败的草稿')
        expect(viewRace2.container.querySelector('[data-staged-file-chip]')).not.toBeNull()
      })
      viewRace2.unmount()
    } finally {
      vi.stubGlobal('FileReader', origFileReader)
    }
  })
})
