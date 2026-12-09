// @vitest-environment jsdom
/**
 * D89 client tests (方案 C+):
 * - Right-sidebar `+` guide entry (`DirectChatGuideEntry`): default click opens direct chat
 *   with `{ replaceTab: true }`; `▾` dropdown lists ready backends (default first) + unbound
 *   workspace roles and launches the picked choice.
 * - `ChatsPanel` topbar `[+]` launcher (`DirectChatTopbarButton`): reuses same menu & opens tab.
 * - `DirectChatTabStarter` fallback tab body auto-starts and replaces itself.
 * - `ChatDetailBody` / `ChatsPanel` / `MainMonitor`: show optional「直聊」badge, render
 *   direct-chat composer hint (zero `·`), pass `notifyOwner: false` for direct chats while
 *   keeping D85's 2-argument call for dispatched chats.
 * - `callPanel` enforces `sessionId` on `start`, omits `notifyOwner` when undefined, and maps
 *   legacy host errors to restart notice.
 * - D88 zero-`·` check across all new D89 zh/en locale keys.
 *
 * @module dsh-acp-resume/tests/d89-direct-chat-client.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, variant: _variant, size: _size, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg data-icon="branch" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: ({ size }: { size?: number }) => <svg data-icon="layers" data-size={size} aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg data-icon="send" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _icon, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly ({ id: string; type?: 'separator' | 'label'; label?: ReactNode; text?: string; disabled?: boolean })[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu-wrap="">
      {anchor}
      {open ? (
        <div role="menu">
          {(items ?? []).map(item => {
            if (item.type === 'separator') return <hr key={item.id} />
            if (item.type === 'label') return <div key={item.id} data-menu-label="">{item.text}</div>
            return (
              <button key={item.id} type="button" role="menuitem" disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>
                {item.label}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  ),
  Modal: () => null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children }: { children?: ReactNode }) => <span data-tag="">{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { ChatsPanel } from '../src/client/ChatsPanel.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { DirectChatGuideEntry, DirectChatTabStarter, unprovisionedRolesOf } from '../src/client/DirectChatLauncher.tsx'
import { chatAddress } from '../src/client/chat-address.ts'
import { callPanel, PanelRemoteError, panelStartActionError } from '../src/client/chats-source.ts'
import { chatEqual } from '../src/client/snapshot-equal.ts'
import { en, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { BackendStatusSourceFace, BackendStatusView, ChatsSnapshot, DetailSnapshot, DetailSource, FeatureStore, Observable, PanelChat, TabInfoHook } from '../src/client/face.ts'

afterEach(() => { cleanup() })

const NOW = 1_760_000_000_000
const OWNER_A = 'session-aaaa1111-1111-4111-8111-111111111111'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let text = zh[key]
  if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

const readyFeaturesSnapshot = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true, startToolName: 'acp_chat_start' } }
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesSnapshot,
  subscribe: () => () => {},
  refresh: async () => {},
}

const backendViewReady: BackendStatusView = {
  status: 'ready',
  checking: false,
  data: {
    checking: false,
    dispatchEnabled: true,
    defaultBackend: 'kiro',
    backends: [
      { id: 'agy', label: 'Agy', configured: true, compatibility: 'supported', readiness: 'ready' },
      { id: 'kiro', label: 'Kiro', configured: true, compatibility: 'supported', readiness: 'ready' },
      { id: 'codex', label: 'Codex', configured: true, compatibility: 'supported', readiness: 'needs-login', reason: 'login-required' },
    ],
  },
}

function makeBackendStore(view: BackendStatusView = backendViewReady): BackendStatusSourceFace {
  return { getSnapshot: () => view, subscribe: () => () => {}, check: async () => {} }
}

function makeChatsStore(snapshot: ChatsSnapshot): Observable<ChatsSnapshot> {
  return { getSnapshot: () => snapshot, subscribe: () => () => {} }
}

function makeChat(over: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId: 'chat-11111111-1111-4111-8111-111111111111',
    remoteSessionId: 'remote-1',
    cwd: '/repo',
    active: true,
    lastActive: NOW - 5_000,
    ownerSessionId: OWNER_A,
    backend: 'kiro',
    backendDisplay: 'kiro-cli',
    steer: 'supported',
    ...over,
  }
}

function makeDetailSource(snapshot: DetailSnapshot): DetailSource {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: vi.fn(async () => {}),
    loadMore: async () => {},
    loadEntry: async seq => ({ seq, kind: 'turn', message: 'm', output: 'o' }),
  }
}

describe('D89 direct chat guide card, topbar launcher, and direct composer', () => {
  it('DirectChatGuideEntry launches default backend on primary click and lists ready backends (default first) + unbound roles in dropdown', async () => {
    const openResource = vi.fn()
    const useTabInfo: TabInfoHook = () => ({
      tab: { contentId: 'sidebar://guide', visible: true, actions: { openResource, close: vi.fn() } },
    })
    const startChat = vi.fn(async (opts?: { backend?: string; role?: string }) => ({
      chatId: opts?.role ? 'chat-role-1' : opts?.backend ? `chat-${opts.backend}` : 'chat-default-1',
      backend: opts?.backend ?? 'kiro',
      backendDisplay: opts?.backend ?? 'kiro-cli',
      ...(opts?.role ? { role: opts.role } : {}),
    }))
    const chatsSnapshot: ChatsSnapshot = {
      status: 'ready',
      fetchedAt: NOW,
      chats: [makeChat({ role: 'coder', team: 'default' })],
      teamState: {
        activeTeam: 'default',
        teams: [{ id: 'default', roleCount: 2, provisionedCount: 1, runningCount: 0 }],
        definedRoles: ['coder', 'reviewer'],
      },
    }
    const { container } = render(
      <DirectChatGuideEntry
        features={readyFeatures}
        chats={makeChatsStore(chatsSnapshot)}
        backendStatus={makeBackendStore()}
        currentSessionId={OWNER_A}
        startChat={startChat}
        kind="acp-resume.direct"
        title={zh.newDirectChatTitle}
        description={zh.newDirectChatDescription}
        useTabInfo={useTabInfo}
        t={t}
      />,
    )

    // 1. Primary click opens default backend and replaces the guide tab.
    await act(async () => {
      fireEvent.click(container.querySelector('[data-direct-chat-launch]') as HTMLButtonElement)
    })
    expect(startChat).toHaveBeenCalledWith(undefined)
    expect(openResource).toHaveBeenCalledWith(chatAddress('chat-default-1'), { replaceTab: true })

    // 2. Dropdown lists only ready backends (default pinned first, needs-login excluded) + unbound roles (coder already bound -> excluded).
    fireEvent.click(container.querySelector('[data-direct-chat-menu-trigger]') as HTMLButtonElement)
    const menu = container.querySelector('[role="menu"]') as HTMLElement
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map(el => el.textContent)).toEqual(['Kiro（默认）', 'Agy', 'reviewer'])

    // 3. Selecting a backend launches it with `{ backend }` and replaces the guide tab.
    await act(async () => { fireEvent.click(items[1]!) })
    expect(startChat).toHaveBeenLastCalledWith({ backend: 'agy' })
    expect(openResource).toHaveBeenLastCalledWith(chatAddress('chat-agy'), { replaceTab: true })

    // 4. Selecting an unbound role launches it with `{ role }` and replaces the guide tab.
    fireEvent.click(container.querySelector('[data-direct-chat-menu-trigger]') as HTMLButtonElement)
    const roleItem = within(container.querySelector('[role="menu"]') as HTMLElement).getByRole('menuitem', { name: 'reviewer' })
    await act(async () => { fireEvent.click(roleItem) })
    expect(startChat).toHaveBeenLastCalledWith({ role: 'reviewer' })
    expect(openResource).toHaveBeenLastCalledWith(chatAddress('chat-role-1'), { replaceTab: true })
  })

  it('DirectChatTabStarter auto-starts default direct chat on mount and replaces tab', async () => {
    const openResource = vi.fn()
    const useTabInfo: TabInfoHook = () => ({
      tab: { contentId: 'sidebar://acp-resume.direct', visible: true, actions: { openResource, close: vi.fn() } },
    })
    const startChat = vi.fn(async () => ({ chatId: 'chat-starter-1', backend: 'kiro', backendDisplay: 'kiro-cli' }))
    await act(async () => {
      render(
        <DirectChatTabStarter
          features={readyFeatures}
          currentSessionId={OWNER_A}
          startChat={startChat}
          useTabInfo={useTabInfo}
          t={t}
        />,
      )
    })
    expect(startChat).toHaveBeenCalledTimes(1)
    expect(openResource).toHaveBeenCalledWith(chatAddress('chat-starter-1'), { replaceTab: true })
  })

  it('ChatsPanel topbar renders [+] launcher beside refresh, opens selected backend chat, and shows direct badge on direct cards', async () => {
    const openResource = vi.fn()
    const useTabInfo: TabInfoHook = () => ({
      tab: { contentId: 'sidebar://acp-resume.chats', visible: true, actions: { openResource, close: vi.fn() } },
    })
    const startChat = vi.fn(async () => ({ chatId: 'chat-topbar-1', backend: 'agy', backendDisplay: 'agy' }))
    const directChat = makeChat({ chatId: 'chat-direct-row', label: 'Agy', direct: true })
    const snapshot: ChatsSnapshot = { status: 'ready', fetchedAt: NOW, chats: [directChat] }

    const { container } = render(
      <ChatsPanel
        features={readyFeatures}
        useChats={selector => selector(snapshot)}
        backendStatus={makeBackendStore()}
        currentSessionId={OWNER_A}
        startChat={startChat}
        refresh={vi.fn()}
        close={vi.fn(async () => {})}
        purge={vi.fn(async () => ({}))}
        useTabInfo={useTabInfo}
        t={t}
      />,
    )

    expect(container.querySelector('[data-chat-id="chat-direct-row"] [data-direct-badge]')?.textContent).toBe('直聊')

    const plusBtn = container.querySelector('[data-new-direct-chat]') as HTMLButtonElement
    expect(plusBtn).not.toBeNull()
    fireEvent.click(plusBtn)
    const agyItem = within(container.querySelector('[role="menu"]') as HTMLElement).getByRole('menuitem', { name: 'Agy' })
    await act(async () => { fireEvent.click(agyItem) })
    expect(startChat).toHaveBeenCalledWith({ backend: 'agy' })
    expect(openResource).toHaveBeenCalledWith(chatAddress('chat-topbar-1'))
  })

  it('ChatDetailBody passes notifyOwner=false and renders direct badge/hint for direct chats, while keeping D85 2-arg call for dispatched chats', async () => {
    const sendMessage = vi.fn(async () => ({ direct: true as const }))
    const directChat = makeChat({ direct: true })
    const view = render(
      <ChatDetailBody
        chatId={directChat.chatId}
        source={makeDetailSource({ status: 'ready', chat: directChat, entries: [], total: 0, fetchedAt: NOW })}
        tabVisible
        currentSessionId={OWNER_A}
        sendMessage={sendMessage}
        t={t}
      />,
    )
    expect(view.container.querySelector('[data-direct-badge]')?.textContent).toBe('直聊')
    expect(view.container.querySelector('[data-detail-composer]')?.textContent).toContain(zh.composerHintSendDirect)

    const input = view.container.querySelector('[data-composer-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '直聊第一条' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter', shiftKey: false }) })
    expect(sendMessage).toHaveBeenCalledWith(directChat.chatId, '直聊第一条', false)

    // Dispatched chat (no direct flag): keeps exact 2-arg call & D85 hint, no direct badge.
    sendMessage.mockClear()
    const dispatched = makeChat({ direct: undefined })
    view.rerender(
      <ChatDetailBody
        chatId={dispatched.chatId}
        source={makeDetailSource({ status: 'ready', chat: dispatched, entries: [], total: 0, fetchedAt: NOW })}
        tabVisible
        currentSessionId={OWNER_A}
        sendMessage={sendMessage}
        t={t}
      />,
    )
    expect(view.container.querySelector('[data-direct-badge]')).toBeNull()
    expect(view.container.querySelector('[data-detail-composer]')?.textContent).toContain(zh.composerHintSend)
    fireEvent.change(view.container.querySelector('[data-composer-input]') as HTMLTextAreaElement, { target: { value: '派工追问' } })
    await act(async () => { fireEvent.keyDown(view.container.querySelector('[data-composer-input]') as HTMLTextAreaElement, { key: 'Enter', shiftKey: false }) })
    expect(sendMessage).toHaveBeenCalledWith(dispatched.chatId, '派工追问')
  })

  it('MainMonitor displays direct badge while keeping normal owner grouping, and chatEqual tracks direct flag', () => {
    const directChat = makeChat({ direct: true })
    const plainChat = makeChat({ direct: undefined })
    expect(chatEqual(directChat, plainChat)).toBe(false)
    expect(chatEqual(directChat, { ...directChat })).toBe(true)

    const snapshot: ChatsSnapshot = { status: 'ready', fetchedAt: NOW, chats: [directChat] }
    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={selector => selector(snapshot)}
        sourceFor={() => makeDetailSource({ status: 'ready', chat: directChat, entries: [], total: 0, fetchedAt: NOW })}
        t={t}
      />,
    )
    expect(container.querySelector(`[data-monitor-chat="${directChat.chatId}"] [data-direct-badge]`)?.textContent).toBe('直聊')
    expect(container.querySelector(`[data-monitor-owner-group="${OWNER_A}"]`)).not.toBeNull()
  })

  it('callPanel enforces sessionId on start, maps legacy errors to restart copy, and keeps all new D89 locale keys free of middle-dot (D88)', async () => {
    const rpc = { call: vi.fn(async () => ({ ok: false as const, error: { code: 'gateway/invocation-unavailable', message: 'unknown method start' } })) }
    await expect(callPanel(rpc, 'start', {})).rejects.toThrow('current DSH sessionId is required')
    expect(rpc.call).not.toHaveBeenCalled()

    await expect(callPanel(rpc, 'start', { sessionId: OWNER_A })).rejects.toThrow()
    const legacyErr = await callPanel(rpc, 'start', { sessionId: OWNER_A }).catch(err => err)
    expect(panelStartActionError(legacyErr, t)).toBe(zh.restartForChatActions)
    expect(panelStartActionError(new PanelRemoteError('acp-resume/login-required', 'raw'), t)).toBe(zh.directChatErrorLoginRequired)

    // unprovisionedRolesOf respects active team & rolesEnabled=false.
    const snap: ChatsSnapshot = {
      status: 'ready',
      chats: [makeChat({ role: 'scout', team: 'perf' })],
      teamState: { activeTeam: 'default', teams: [], definedRoles: ['scout', 'reviewer'] },
    }
    expect(unprovisionedRolesOf(snap, OWNER_A, true)).toEqual(['scout', 'reviewer'])
    expect(unprovisionedRolesOf(snap, OWNER_A, false)).toEqual([])

    // D88 zero `·` guard on all new D89 zh & en keys.
    const d89Keys: readonly PanelCopyKey[] = [
      'newDirectChatTitle', 'newDirectChatDescription', 'newDirectChatSelectAria',
      'directChatBadge', 'directChatDefaultOption', 'directChatBackendsHeading',
      'directChatRolesHeading', 'directChatLoadingBackends', 'directChatNoReadyBackend',
      'directChatStarting', 'directChatRetry', 'composerHintSendDirect',
      'directChatErrorUnknownBackend', 'directChatErrorLoginRequired', 'directChatErrorUnavailable',
      'directChatErrorWorkspaceRequired', 'directChatErrorBusy', 'directChatErrorGeneric',
    ]
    for (const key of d89Keys) {
      expect(zh[key]).not.toContain('·')
      expect(en[key]).not.toContain('·')
    }
  })
})
