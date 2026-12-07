// @vitest-environment jsdom
/**
 * Full-width read-only `main` ACP monitor tests (D65-A):
 * ① registers `sidebar.panellist` (`id: 'acp-monitor'`) + `main` (`key: 'acp-monitor'`)
 * ② renders cross-session chat list with running chats first and static dots (D55/D56)
 * ③ selects a chat -> renders TurnBlocks + PlanPanel + UsageBar and subscribes LiveSource with `ownerSessionId`
 * ④ unmounting or switching `usePanelInfo` away aborts `watch` immediately (D46)
 * ⑤ contains zero write controls (no 释放 / 删除 / 停止) (D44)
 * ⑥ clicking 「回所属对话 ↗」 calls `openSession(ownerSessionId)`
 *
 * @module dsh-acp-resume/tests/main-monitor.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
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
  Menu: () => null,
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

import * as client from '../src/client/index.ts'
import { LiveSource } from '../src/client/live-source.ts'
import type { LiveFrame } from '../src/live-buffer.ts'
import {
  AcpMonitorIcon,
  MONITOR_PANEL_ID,
  MONITOR_PANEL_ORDER,
  MainMonitor,
  openOwnerSession,
  registerMainMonitor,
  sortMonitorChats,
  type MainMonitorProps,
} from '../src/client/MainMonitor.tsx'
import { PANEL_LOCALE, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { ChatsSnapshot, DetailSnapshot, DetailSource, FeatureStore, PanelChat } from '../src/client/face.ts'

afterEach(() => { cleanup() })

const NOW = 1_760_000_000_000
const OWNER_A = 'session-aaaa1111-1111-4111-8111-111111111111'
const OWNER_B = 'session-bbbb2222-2222-4222-8222-222222222222'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let text = zh[key]
  if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

const readyFeaturesSnapshot = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true, startToolName: 'acp_chat_start' } }
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesSnapshot,
  subscribe: () => () => {},
}

function makeChat(over: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId: 'chat-11111111-1111-4111-8111-111111111111',
    backend: 'kiro',
    cwd: '/repo',
    active: true,
    lastActive: NOW - 10_000,
    ownerSessionId: OWNER_A,
    ...over,
  }
}

function detailSource(snapshot: DetailSnapshot): DetailSource {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async seq => ({ seq, kind: 'turn', message: 'm', output: 'o' }),
  }
}

function makeMonitorProps(
  chats: readonly PanelChat[],
  details: Readonly<Record<string, DetailSource>>,
  overrides: Partial<MainMonitorProps> = {},
): MainMonitorProps {
  const snapshot: ChatsSnapshot = { status: 'ready', chats, fetchedAt: NOW }
  return {
    useChats: select => select(snapshot),
    features: readyFeatures,
    sourceFor: chatId => details[chatId] ?? detailSource({ status: 'ready', chat: chats.find(c => c.chatId === chatId), entries: [], total: 0, fetchedAt: NOW }),
    t,
    ...overrides,
  }
}

describe('main full-width ACP monitor (D65-A)', () => {
  it('① registers sidebar.panellist + main under acp-monitor, wires openOwnerSession, and disposes cleanly', async () => {
    const registered: { options: Record<string, unknown>; component: unknown }[] = []
    const openSession = vi.fn()
    const ctx = new Context()
    ctx.provide('slots', {
      inject: (_name: string, register: () => () => void) => register(),
      register: (options: object, component: unknown) => {
        const entry = { options: options as Record<string, unknown>, component }
        registered.push(entry)
        return () => {
          const idx = registered.indexOf(entry)
          if (idx >= 0) registered.splice(idx, 1)
        }
      },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t })
    ctx.provide('sidebarRightTabs', { register: () => () => {} })
    ctx.provide('remote', { $mount: async () => () => {} } as never)
    ctx.provide('connection', { rpc: { call: async () => ({ ok: true, value: [] }) } })
    ctx.provide('uiWorkspace' as never, { openSession } as never)

    const fiber = await ctx.plugin(client)
    try {
      const iconEntry = registered.find(r => r.options.name === 'sidebar.panellist')
      const mainEntry = registered.find(r => r.options.name === 'main')
      expect(iconEntry?.options).toMatchObject({
        name: 'sidebar.panellist',
        id: MONITOR_PANEL_ID,
        order: MONITOR_PANEL_ORDER,
        locale: PANEL_LOCALE,
      })
      expect((iconEntry?.options.label as () => string)()).toBe(zh.monitorPanelLabel)
      expect(iconEntry?.component).toBe(AcpMonitorIcon)
      expect(mainEntry?.options).toMatchObject({ name: 'main', key: MONITOR_PANEL_ID, locale: PANEL_LOCALE })
      expect(mainEntry?.component).toBe(MainMonitor)

      // Direct icon child with no inline wrapper (rc.5 TaskManagerIcon contract).
      const iconView = render(<AcpMonitorIcon size={16} active />)
      expect(iconView.container.firstElementChild?.getAttribute('data-icon')).toBe('layers')
      expect(iconView.container.firstElementChild?.getAttribute('data-size')).toBe('16')
      iconView.unmount()

      const injected = (mainEntry?.options.inject as () => { openSession?: (id: string) => void })()
      injected.openSession?.(OWNER_B)
      expect(openSession).toHaveBeenCalledWith(OWNER_B)
      expect(openOwnerSession({ get: () => undefined })).toBeUndefined()
    } finally {
      await fiber.dispose()
    }
    expect(registered).toHaveLength(0)

    // Direct registerMainMonitor helper also registers both and disposes cleanly.
    const direct: string[] = []
    const dispose = registerMainMonitor({
      get: () => undefined,
      locale: { bind: () => t },
      slots: {
        inject: (_name, reg) => reg(),
        register: (opts) => {
          const name = (opts as { name: string }).name
          direct.push(name)
          return () => { direct.splice(direct.indexOf(name), 1) }
        },
      },
    }, {
      source: { getSnapshot: () => ({ status: 'ready', chats: [] }), subscribe: () => () => {} },
      features: readyFeatures,
      sourceFor: () => detailSource({ status: 'ready', entries: [], total: 0 }),
      followTurn: () => () => {},
    })
    expect(direct).toEqual(['sidebar.panellist', 'main'])
    dispose()
    expect(direct).toEqual([])
  })

  it('② renders cross-session chat list sorted running-first with static list dots and released folded at bottom (D55/D56/1.3.0)', () => {
    const released = makeChat({ chatId: 'chat-released', label: '已释放任务', active: false, lastActive: NOW - 1_000, ownerSessionId: OWNER_A })
    const idleNew = makeChat({ chatId: 'chat-idle-new', label: '空闲较新', active: true, lastActive: NOW - 2_000, ownerSessionId: OWNER_B })
    const runningOld = makeChat({
      chatId: 'chat-run-old', role: 'architect', active: true, lastActive: NOW - 20_000, ownerSessionId: OWNER_A,
      inFlight: { chatId: 'chat-run-old', message: '设计架构', startedAt: NOW - 10_000 },
    })
    const runningNew = makeChat({
      chatId: 'chat-run-new', role: 'reviewer', team: 'audit', active: true, lastActive: NOW - 30_000, ownerSessionId: OWNER_B,
      inFlight: { chatId: 'chat-run-new', message: '审查变更', startedAt: NOW - 3_000 },
    })

    const sorted = sortMonitorChats([released, idleNew, runningOld, runningNew])
    expect(sorted.map(c => c.chatId)).toEqual(['chat-run-new', 'chat-run-old', 'chat-idle-new', 'chat-released'])

    const { container } = render(<MainMonitor {...makeMonitorProps([released, idleNew, runningOld, runningNew], {})} />)
    const list = container.querySelector('[data-monitor-list]') as HTMLElement
    // Initially only live (running + active idle) rows mount; released sits folded in [data-monitor-released].
    const initialRows = [...list.querySelectorAll('[data-monitor-chat]')]
    expect(initialRows.map(r => r.getAttribute('data-monitor-chat'))).toEqual(['chat-run-new', 'chat-run-old', 'chat-idle-new'])
    expect(list.querySelector('[data-monitor-released]')).not.toBeNull()
    expect(list.querySelector('[data-monitor-released] [data-monitor-chat]')).toBeNull()
    // Expand released group and verify all 4 appear with static dots.
    fireEvent.click(within(list.querySelector('[data-monitor-released]') as HTMLElement).getByRole('button', { name: /已释放 \(1\)/ }))
    const rows = [...list.querySelectorAll('[data-monitor-chat]')]
    expect(rows.map(r => r.getAttribute('data-monitor-chat'))).toEqual(['chat-run-new', 'chat-run-old', 'chat-idle-new', 'chat-released'])
    // Both owners appear together (no single-session filtering).
    expect(list.textContent).toContain('aaaa1111')
    expect(list.textContent).toContain('bbbb2222')
    expect(list.querySelector('[data-monitor-summary]')?.textContent).toBe('2 运行中 · 共 4 个')
    // List dots are static (data-dot-still) per D55/D56.
    const listDots = [...list.querySelectorAll('[data-dot]')]
    expect(listDots).toHaveLength(4)
    expect(listDots.every(dot => dot.hasAttribute('data-dot-still'))).toBe(true)
  })

  it('③ selecting a chat renders TurnBlocks + PlanPanel + UsageBar and subscribes LiveSource with ownerSessionId', async () => {
    const chatA = makeChat({
      chatId: 'chat-run-a', role: 'reviewer', ownerSessionId: OWNER_A,
      inFlight: { chatId: 'chat-run-a', message: '检查改动', startedAt: NOW - 4_000 },
    })
    const chatB = makeChat({
      chatId: 'chat-run-b', role: 'architect', ownerSessionId: OWNER_B,
      inFlight: { chatId: 'chat-run-b', message: '画方案图', startedAt: NOW - 8_000 },
    })
    const opened: { chatId: string; owner: string; signal: AbortSignal }[] = []
    let pushFrame!: (frame: LiveFrame) => void
    const live = new LiveSource(async function* (chatId, owner, signal) {
      opened.push({ chatId, owner, signal })
      while (!signal.aborted) {
        const next = await new Promise<LiveFrame | undefined>((resolve) => {
          pushFrame = resolve
          signal.addEventListener('abort', () => resolve(undefined), { once: true })
        })
        if (next === undefined) return
        yield next
      }
    }, () => {})

    const details: Record<string, DetailSource> = {
      'chat-run-a': detailSource({ status: 'ready', chat: chatA, entries: [{ kind: 'running', message: '检查改动', startedAt: NOW - 4_000 }], total: 0, fetchedAt: NOW }),
      'chat-run-b': detailSource({ status: 'ready', chat: chatB, entries: [{ kind: 'running', message: '画方案图', startedAt: NOW - 8_000 }], total: 0, fetchedAt: NOW }),
    }
    const { container } = render(
      <MainMonitor
        {...makeMonitorProps([chatA, chatB], details, {
          followTurn: (chatId, owner, startedAt, listener) => live.subscribe(chatId, owner, startedAt, listener),
        })}
      />,
    )

    // Auto-selects the first running chat (chat-run-a) and subscribes with OWNER_A.
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ chatId: 'chat-run-a', owner: OWNER_A })
    expect(opened[0]!.signal.aborted).toBe(false)

    await act(async () => {
      pushFrame({
        kind: 'snapshot',
        seq: 1,
        text: '结论如下',
        truncated: false,
        blocks: [
          { kind: 'thought', text: '先看变更范围' },
          { kind: 'tool', toolCallId: 't1', status: 'completed', title: 'Read file', toolKind: 'read', startedAt: NOW - 3_000, endedAt: NOW - 2_000 },
          { kind: 'text', text: '结论如下' },
        ],
        plan: { type: 'entries', entries: [{ content: '检查边界', status: 'in_progress', priority: 'high' }] },
        usage: { used: 12_000, size: 100_000 },
      })
    })
    const detail = container.querySelector('[data-monitor-detail]') as HTMLElement
    expect(detail.querySelector('[data-turn-blocks]')).not.toBeNull()
    expect(detail.querySelector('[data-live-plan]')).not.toBeNull()
    expect(detail.querySelector('[data-live-usage]')).not.toBeNull()
    // 2 process steps before reply fold into one closed process group (`已读取文件`), expanding reveals `Read file`.
    expect(detail.querySelector('[data-process-group]')?.textContent).toContain(zh.turnGroupDoneRead)
    fireEvent.click(detail.querySelector('[data-process-group] [data-disclosure-row]') as HTMLElement)
    expect(detail.textContent).toContain('Read file')
    expect(detail.textContent).toContain('结论如下')

    // Selecting chat-run-b aborts chat-run-a's stream and subscribes chat-run-b with OWNER_B.
    fireEvent.click(container.querySelector('[data-monitor-chat="chat-run-b"]') as HTMLElement)
    expect(opened[0]!.signal.aborted).toBe(true)
    expect(opened).toHaveLength(2)
    expect(opened[1]).toMatchObject({ chatId: 'chat-run-b', owner: OWNER_B })
    expect(opened[1]!.signal.aborted).toBe(false)
    live.dispose()
  })

  it('④ aborts the live watch stream immediately on unmount and when leaving main via usePanelInfo (D46)', () => {
    const runningChat = makeChat({
      chatId: 'chat-abort', role: 'reviewer', ownerSessionId: OWNER_A,
      inFlight: { chatId: 'chat-abort', message: '运行中', startedAt: NOW - 2_000 },
    })
    const signals: AbortSignal[] = []
    const live = new LiveSource(async function* (_chatId, _owner, signal) {
      signals.push(signal)
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }) })
    }, () => {})
    const details = {
      'chat-abort': detailSource({ status: 'ready', chat: runningChat, entries: [{ kind: 'running', message: '运行中', startedAt: NOW - 2_000 }], total: 0, fetchedAt: NOW }),
    }

    // Leaving main via unmount aborts immediately.
    const view = render(
      <MainMonitor
        {...makeMonitorProps([runningChat], details, {
          followTurn: (chatId, owner, startedAt, listener) => live.subscribe(chatId, owner, startedAt, listener),
        })}
      />,
    )
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(false)
    view.unmount()
    expect(signals[0]!.aborted).toBe(true)

    // Leaving main via panelInfo switching away also aborts immediately.
    let activePanelId: string | null = MONITOR_PANEL_ID
    const panelView = render(
      <MainMonitor
        {...makeMonitorProps([runningChat], details, {
          usePanelInfo: select => select({ activePanelId }),
          followTurn: (chatId, owner, startedAt, listener) => live.subscribe(chatId, owner, startedAt, listener),
        })}
      />,
    )
    expect(signals).toHaveLength(2)
    expect(signals[1]!.aborted).toBe(false)
    activePanelId = null
    panelView.rerender(
      <MainMonitor
        {...makeMonitorProps([runningChat], details, {
          usePanelInfo: select => select({ activePanelId }),
          followTurn: (chatId, owner, startedAt, listener) => live.subscribe(chatId, owner, startedAt, listener),
        })}
      />,
    )
    expect(signals[1]!.aborted).toBe(true)
    live.dispose()
  })

  it('⑤ renders zero write controls anywhere in the main monitor (no 释放 / 删除 / 停止) (D44)', () => {
    const runningChat = makeChat({
      chatId: 'chat-ro-1', role: 'reviewer', ownerSessionId: OWNER_A, remoteDelete: 'supported',
      inFlight: { chatId: 'chat-ro-1', message: '运行任务', startedAt: NOW - 3_000 },
    })
    const idleChat = makeChat({ chatId: 'chat-ro-2', label: '空闲任务', active: true, ownerSessionId: OWNER_B })
    const details = {
      'chat-ro-1': detailSource({ status: 'ready', chat: runningChat, entries: [{ kind: 'running', message: '运行任务', startedAt: NOW - 3_000 }], total: 0, fetchedAt: NOW }),
    }
    const { container } = render(<MainMonitor {...makeMonitorProps([runningChat, idleChat], details, { openSession: vi.fn() })} />)
    const text = container.textContent ?? ''
    expect(text).not.toContain('释放')
    expect(text).not.toContain('删除')
    expect(text).not.toContain('停止')
    expect(container.querySelector('[data-stop-turn]')).toBeNull()
    expect(screen.queryByRole('button', { name: zh.moreActions })).toBeNull()
    expect(container.querySelector('[data-profile-settings]')).toBeNull()
  })

  it('⑥ clicking 「回所属对话 ↗」 calls openSession with the selected chat\'s ownerSessionId', () => {
    const chatA = makeChat({ chatId: 'chat-owner-a', role: 'reviewer', ownerSessionId: OWNER_A, lastActive: NOW - 1_000 })
    const chatB = makeChat({ chatId: 'chat-owner-b', role: 'architect', ownerSessionId: OWNER_B, lastActive: NOW - 5_000 })
    const openSession = vi.fn()
    const { container } = render(<MainMonitor {...makeMonitorProps([chatA, chatB], {}, { openSession })} />)

    const backBtn = () => within(container).getByRole('button', { name: zh.monitorBackToSession })
    fireEvent.click(backBtn())
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openSession).toHaveBeenLastCalledWith(OWNER_A)

    fireEvent.click(container.querySelector('[data-monitor-chat="chat-owner-b"]') as HTMLElement)
    fireEvent.click(backBtn())
    expect(openSession).toHaveBeenCalledTimes(2)
    expect(openSession).toHaveBeenLastCalledWith(OWNER_B)
  })

  it('⑦ folds prior history above RunningWorkspace in MainMonitor when viewing a running chat (1.2.1)', () => {
    const runningAt = NOW - 3_000
    const runningChat = makeChat({
      chatId: 'chat-mon-live', role: 'reviewer', ownerSessionId: OWNER_A,
      inFlight: { chatId: 'chat-mon-live', message: '监控在途轮', startedAt: runningAt },
    })
    const details = {
      'chat-mon-live': detailSource({
        status: 'ready',
        chat: runningChat,
        entries: [
          {
            seq: 1, kind: 'turn', startedAt: NOW - 20 * 60_000, at: NOW - 19 * 60_000,
            message: '历史一', output: '答复一', messageMore: false, outputMore: false,
            stopReason: 'completed', freshSession: false,
          },
          {
            seq: 2, kind: 'turn', startedAt: NOW - 10 * 60_000, at: NOW - 9 * 60_000,
            message: '历史二', output: '答复二', messageMore: false, outputMore: false,
            stopReason: 'completed', freshSession: false,
          },
          { kind: 'running', message: '监控在途轮', startedAt: runningAt },
        ],
        total: 2,
        fetchedAt: NOW,
      }),
    }
    const { container } = render(<MainMonitor {...makeMonitorProps([runningChat], details)} />)
    const detail = container.querySelector('[data-monitor-detail]') as HTMLElement
    expect(detail.querySelectorAll('li[data-seq]')).toHaveLength(0)

    const earlier = detail.querySelector('[data-earlier]') as HTMLElement
    const live = detail.querySelector('[data-live-section]') as HTMLElement
    expect(earlier).not.toBeNull()
    expect(live).not.toBeNull()
    expect(earlier.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(live.nextElementSibling).toBeNull()
  })

  it('⑧ renders 「插件设置 ↗」 in MainMonitor header and wires registerMainMonitor to pluginNavigation.openBundle("dsh-acp-resume") (1.2.2)', () => {
    const openBundle = vi.fn()
    const entries: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const scope = {
      get: (name: string) => name === 'pluginNavigation' ? { openBundle } : undefined,
      locale: { bind: () => t },
      slots: {
        inject: (_name: string, register: () => () => void) => register(),
        register: (options: object, component: unknown) => {
          entries.push({ options: options as Record<string, unknown>, component })
          return () => {}
        },
      },
    }
    registerMainMonitor(scope, {
      source: { getSnapshot: () => ({ status: 'ready', chats: [], fetchedAt: NOW }), subscribe: () => () => {} },
      features: readyFeatures,
      sourceFor: () => detailSource({ status: 'ready', entries: [], total: 0, fetchedAt: NOW }),
      followTurn: () => () => {},
    })
    const mainEntry = entries.find(e => e.options.name === 'main')!
    const injected = (mainEntry.options.inject as () => { openSettings?: () => void })()
    expect(typeof injected.openSettings).toBe('function')

    const { container } = render(<MainMonitor {...makeMonitorProps([], {}, { openSettings: injected.openSettings })} />)
    const link = container.querySelector('[data-open-plugin-settings]') as HTMLElement
    expect(link).not.toBeNull()
    expect(link.textContent).toBe(zh.monitorPluginSettings)
    fireEvent.click(link)
    expect(openBundle).toHaveBeenCalledTimes(1)
    expect(openBundle).toHaveBeenCalledWith('dsh-acp-resume')
  })

  it('⑨ keeps released chats folded at bottom of left rail and never mounts ChatSettings in read-only monitor (1.3.0)', () => {
    const running = makeChat({
      chatId: 'chat-live', role: 'coder', active: true, ownerSessionId: OWNER_A,
      inFlight: { chatId: 'chat-live', message: '执行中', startedAt: NOW - 5_000 },
    })
    const relA = makeChat({ chatId: 'chat-rel-a', label: '旧任务A', active: false, lastActive: NOW - 10_000, ownerSessionId: OWNER_A })
    const relB = makeChat({ chatId: 'chat-rel-b', role: 'reviewer', active: false, lastActive: NOW - 20_000, ownerSessionId: OWNER_B })
    const details = {
      'chat-live': detailSource({ status: 'ready', chat: running, entries: [], total: 0, fetchedAt: NOW }),
    }
    const { container } = render(<MainMonitor {...makeMonitorProps([running, relA, relB], details)} />)
    const list = container.querySelector('[data-monitor-list]') as HTMLElement
    // Zero released rows mounted before expansion; live chat stays visible at top.
    expect([...list.querySelectorAll('[data-monitor-chat]')].map(r => r.getAttribute('data-monitor-chat'))).toEqual(['chat-live'])
    const releasedBox = list.querySelector('[data-monitor-released]') as HTMLElement
    expect(releasedBox).not.toBeNull()
    expect(releasedBox.querySelectorAll('[data-monitor-chat]')).toHaveLength(0)
    // Expand released group: both released chats mount with static dots.
    fireEvent.click(within(releasedBox).getByRole('button', { name: /已释放 \(2\)/ }))
    expect([...releasedBox.querySelectorAll('[data-monitor-chat]')].map(r => r.getAttribute('data-monitor-chat'))).toEqual(['chat-rel-a', 'chat-rel-b'])
    expect([...releasedBox.querySelectorAll('[data-dot]')].every(d => d.hasAttribute('data-dot-still'))).toBe(true)
    // Read-only MainMonitor never mounts per-chat settings (D44).
    expect(container.querySelector('[data-chat-settings]')).toBeNull()
  })

  it('⑩ shares the 1.3.1 two-part focal turn layout and DSH process auto-fold inside MainMonitor', async () => {
    const settledChat = makeChat({ chatId: 'chat-settled', role: 'reviewer', active: true, ownerSessionId: OWNER_A })
    const loadEntry = vi.fn(async (seq: number) => ({
      seq,
      kind: 'turn' as const,
      message: '请检查改动',
      output: '全部检查通过',
      blocks: [
        { kind: 'thought' as const, text: '先看 diff', startedAt: 1, endedAt: 2 },
        { kind: 'tool' as const, toolCallId: 't-m1', status: 'completed' as const, toolKind: 'read' as const, title: 'Read', startedAt: 2, endedAt: 3 },
        { kind: 'text' as const, text: '全部检查通过' },
      ],
    }))
    const details = {
      'chat-settled': {
        ...detailSource({
          status: 'ready',
          chat: settledChat,
          entries: [
            { seq: 1, kind: 'turn', startedAt: NOW - 20 * 60_000, at: NOW - 19 * 60_000, message: '更早指令', output: '更早答复', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false },
            { seq: 2, kind: 'turn', startedAt: NOW - 5 * 60_000, at: NOW - 4 * 60_000, message: '请检查改动', output: '全部检查通过', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false, blockCount: 3 },
          ],
          total: 2,
          fetchedAt: NOW,
        }),
        loadEntry,
      },
    }
    const { container } = render(<MainMonitor {...makeMonitorProps([settledChat], details)} />)
    const detail = container.querySelector('[data-monitor-detail]') as HTMLElement
    // Earlier history sits at top collapsed; focal turn #2 sits below expanded with process folded above the visible answer.
    const earlier = detail.querySelector('[data-earlier]') as HTMLElement
    const focal = detail.querySelector('[data-focal-turn][data-seq="2"]') as HTMLElement
    expect(earlier).not.toBeNull()
    expect(focal).not.toBeNull()
    expect(earlier.compareDocumentPosition(focal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await vi.waitFor(() => expect(focal.querySelector('[data-turn-process-toggle]')).not.toBeNull())
    expect(focal.querySelector('[data-turn-process-toggle]')?.textContent).toContain(zh.turnProcessTools)
    expect(focal.querySelector('[data-block="tool"]')).toBeNull()
    expect(focal.textContent).toContain('全部检查通过')
    // Clicking whole-turn process fold reveals the secondary process group; opening that group reveals tool `t-m1`.
    fireEvent.click(focal.querySelector('[data-turn-process-toggle]') as HTMLElement)
    expect(focal.querySelector('[data-process-group]')).not.toBeNull()
    fireEvent.click(focal.querySelector('[data-process-group] [data-disclosure-row]') as HTMLElement)
    expect(focal.querySelector('[data-tool-id="t-m1"]')).not.toBeNull()
  })
})
