// @vitest-environment jsdom
/**
 * D161 · 2.1.10 Colleague Feedback Fixes (A Modal height hardening / B Direct chat effort parity / C Quick direct creation entrypoint):
 *
 * Mutations:
 *   A1: Modal shell CSS caps height to `min(100%, 85vh, 760px)` (never exceeds root padding on short screens)
 *       and locks `.acp-workbench-modal-content > :not(:last-child)` with `flex-shrink: 0`.
 *   A2: BotSettingsModal with 7.9 KB memory uses `WORKBENCH_MODAL_DIALOG_CLASS` + `WORKBENCH_MODAL_CONTENT_CLASS`,
 *       starts collapsed, and caps expanded memory scroll container at `maxHeight: 220px`.
 *   B1: `pool.chatOptions` (released direct chat) resolves per-model `effortByModel[modelCurrent]` — a `glm-5`
 *       (`not-offered`) session on the same `kiro-cli` backend NEVER poisons `claude-opus-5.5`'s effort selector;
 *       `setChatEffort` succeeds for `claude-opus-5.5` and switches back to `not-offered` for `glm-5`.
 *   B2: When `effortByModel[modelCurrent]` is a cache miss (only `glm-5` was ever observed on `kiro-cli`),
 *       `pool.chatOptions` NEVER leaks `glm-5`'s `'not-offered'`: it sets `effortKnownForModel: false` and
 *       provides `kiro` fallback levels (`low..max`) so effort is selectable immediately.
 *   B3: `ChatSettingsForm` automatically calls `actions.read(chatId, { probe: true })` when `effortKnownForModel === false`
 *       and renders the probed effort options.
 *   C1: `MainMonitor` renders `[data-workbench-section="quick-direct"]` with `[data-quick-direct-new]` `+` button
 *       even when there are 0 quick direct chats.
 *   C2: Clicking `[data-quick-direct-new]` opens the backend menu, refreshes stale backend status, and invokes
 *       `workbench.start({ backend })` on selection.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect, children }: {
    open?: boolean
    anchor?: ReactNode
    items?: ReadonlyArray<{ id: string; label?: string; text?: string; disabled?: boolean; type?: string; submenu?: ReadonlyArray<{ id: string; label?: string; disabled?: boolean; type?: string }> }>
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map(item => {
            if (item.type === 'separator') return <hr key={item.id} />
            if (item.type === 'label') return <div key={item.id}>{item.text}</div>
            return (
              <div key={item.id}>
                <button type="button" role="menuitem" disabled={item.disabled} data-menu-item-id={item.id} onClick={() => { if (!item.disabled) onSelect?.(item.id) }}>
                  {item.label}
                </button>
                {item.submenu?.map(sub => sub.type === 'separator' || sub.type === 'label' ? null : (
                  <button key={sub.id} type="button" role="menuitem" disabled={sub.disabled} data-menu-item-id={sub.id} onClick={() => { if (!sub.disabled) onSelect?.(sub.id) }}>
                    {sub.label}
                  </button>
                ))}
              </div>
            )
          })}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, className, contentClassName, children, footer }: {
    open: boolean
    title: string
    className?: string
    contentClassName?: string
    children?: ReactNode
    footer?: ReactNode
  }) => open ? (
    <div role="dialog" aria-label={title} className={className}>
      <div className={contentClassName}>
        <div><h2>{title}</h2></div>
        <div>{children}</div>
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

import {
  COMPACT_STYLE_ATTR,
  MarkdownCompactStyle,
  WORKBENCH_MODAL_CONTENT_CLASS,
  WORKBENCH_MODAL_DIALOG_CLASS,
} from '../src/client/panel-chrome.tsx'
import { BotSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { ChatSettingsForm } from '../src/client/ChatSettings.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { ChatOptions } from '../src/chat-options.ts'
import type {
  BackendStatusSourceFace,
  BackendStatusView,
  ChatSettingsActions,
  ChatsSnapshot,
  ChatsSourceFace,
  DetailSource,
  PanelBotProfile,
  PanelChat,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const temps: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix = 'd161-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

afterEach(async () => {
  cleanup()
  while (pools.length > 0) {
    try { await pools.pop()!.disposeAll() } catch { /* ignore */ }
  }
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

describe('D161 · 2.1.10 Fixes (A Modal height / B Direct chat effort / C Quick direct creation)', () => {
  it('A1: Modal shell CSS caps height to min(100%, 85vh, 760px) and pins non-body children (header + description) via :not(:last-child)', () => {
    render(<MarkdownCompactStyle />)
    const style = document.head.querySelector(`style[${COMPACT_STYLE_ATTR}]`)
    expect(style).not.toBeNull()
    const css = style!.textContent ?? ''
    expect(css).toContain('max-height: min(100%, 85vh, 760px) !important')
    expect(css).toContain(`.${WORKBENCH_MODAL_CONTENT_CLASS} > :not(:last-child) { flex-shrink: 0; }`)
  })

  it('A2: BotSettingsModal with 7.9 KB memory uses workbench modal shell, collapses memory by default, and caps expanded scroll container at 220px', async () => {
    const bigMemory = Array.from({ length: 45 }, (_, i) => `- 2026-12-17 工程记录 #${i + 1}：接口路径 /Users/kingdee/vibecoding/spec-${i + 1}.md`).join('\n')
    const bot: PanelBotProfile = {
      id: 'bot-wuzx',
      name: 'wuzx 研发 bot',
      purpose: '负责功能开发与 bug 修复',
      backend: 'kiro-cli',
      model: 'claude-opus-5.5',
      effort: 'medium',
      defaultCwd: '/Users/kingdee/vibecoding',
      createdAt: 1000,
      updatedAt: 2000,
    }
    const { container } = render(
      <BotSettingsModal
        open
        bot={bot}
        readMemory={async () => bigMemory}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.className).toContain(WORKBENCH_MODAL_DIALOG_CLASS)
    expect(dialog.querySelector(`.${WORKBENCH_MODAL_CONTENT_CLASS}`)).not.toBeNull()

    await waitFor(() => {
      expect(container.querySelector('[data-bot-memory-toggle="collapsed"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-bot-memory-toggle="collapsed"]')!)
    await waitFor(() => {
      const scrollBox = container.querySelector<HTMLElement>('[data-bot-memory-scroll]')
      expect(scrollBox).not.toBeNull()
      expect(scrollBox!.style.maxHeight).toBe('220px')
      expect(scrollBox!.style.overflowY).toBe('auto')
    })
  })

  it('B1: pool.chatOptions on released kiro-cli direct chat resolves per-model effortByModel so glm-5 (not-offered) NEVER poisons claude-opus-5.5', async () => {
    const dir = makeTempDir('d161-b1-')
    const kiroSpecBase = { command: 'kiro-cli', args: ['acp'] }
    const kiroSpec: BackendSpec = {
      name: 'kiro-cli',
      displayLabel: 'Kiro CLI',
      description: 'Kiro CLI',
      specBase: kiroSpecBase,
      rawArgs: ['acp'],
      staticModel: 'claude-opus-5.5',
    }
    const pool = new AcpSessionPool({
      specBase: kiroSpecBase,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      backends: new Map([['kiro-cli', kiroSpec]]),
      defaultBackend: 'kiro-cli',
    })
    pools.push(pool)

    // Seed registry with one released quick direct chat on kiro-cli
    const registry = (pool as unknown as { registry: { upsert: (r: Record<string, unknown>) => void } }).registry
    registry.upsert({
      chatId: 'chat-quick-1',
      remoteSessionId: 'remote-1',
      cwd: dir,
      command: 'kiro-cli',
      args: ['acp'],
      backend: 'kiro-cli',
      direct: true,
      title: '？？ 停住了?',
      createdAt: 1000,
      lastActive: 2000,
    })

    // 1. First session on claude-opus-5.5 reports 5 effort levels
    pool.seedBackendChoices('kiro-cli', {
      model: {
        current: 'claude-opus-5.5',
        options: [
          { value: 'auto', name: 'auto' },
          { value: 'claude-opus-5.5', name: 'claude-opus-5.5' },
          { value: 'glm-5', name: 'glm-5' },
        ],
      },
      effortId: 'effortLevel',
      effort: {
        current: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'xHigh' },
          { value: 'max', name: 'Max' },
        ],
      },
      effortByModel: {
        'claude-opus-5.5': {
          current: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'xhigh', name: 'xHigh' },
            { value: 'max', name: 'Max' },
          ],
        },
      },
    })

    // 2. Another Bot (e.g. wuzx评审bot-glm) opens glm-5 -> global `effort` becomes `'not-offered'`!
    pool.seedBackendChoices('kiro-cli', {
      model: {
        current: 'glm-5',
        options: [
          { value: 'auto', name: 'auto' },
          { value: 'claude-opus-5.5', name: 'claude-opus-5.5' },
          { value: 'glm-5', name: 'glm-5' },
        ],
      },
      effort: 'not-offered',
      effortByModel: {
        'glm-5': 'not-offered',
      },
    })

    // Released direct chat on claude-opus-5.5 MUST still get claude-opus-5.5's 5 effort options, NOT glm-5's `'not-offered'`!
    const optsOpus = pool.chatOptions('chat-quick-1')
    expect(optsOpus.model?.current).toBe('claude-opus-5.5')
    expect(optsOpus.effort).not.toBe('not-offered')
    expect(optsOpus.effort && optsOpus.effort !== 'not-offered' ? optsOpus.effort.options.map(o => o.value) : []).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])

    // Setting effort while released MUST succeed and project `high`
    await pool.setChatEffort('chat-quick-1', 'high')
    const afterEffort = pool.chatOptions('chat-quick-1')
    expect(afterEffort.effort && afterEffort.effort !== 'not-offered' ? afterEffort.effort.current : undefined).toBe('high')

    // Switching released chat model to glm-5 MUST accurately report `'not-offered'`
    await pool.setChatModel('chat-quick-1', 'glm-5')
    const optsGlm = pool.chatOptions('chat-quick-1')
    expect(optsGlm.model?.current).toBe('glm-5')
    expect(optsGlm.effort).toBe('not-offered')
  })

  it('B2: When effortByModel[modelCurrent] is a cache miss (only glm-5 was observed), pool.chatOptions NEVER leaks glm-5 not-offered and falls back to kiro effort levels with effortKnownForModel=false', async () => {
    const dir = makeTempDir('d161-b2-')
    const kiroSpecBase = { command: 'kiro-cli', args: ['acp'] }
    const kiroSpec: BackendSpec = {
      name: 'kiro-cli',
      displayLabel: 'Kiro CLI',
      description: 'Kiro CLI',
      specBase: kiroSpecBase,
      rawArgs: ['acp'],
      staticModel: 'claude-opus-5.5',
    }
    const pool = new AcpSessionPool({
      specBase: kiroSpecBase,
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      backends: new Map([['kiro-cli', kiroSpec]]),
      defaultBackend: 'kiro-cli',
    })
    pools.push(pool)

    const registry = (pool as unknown as { registry: { upsert: (r: Record<string, unknown>) => void } }).registry
    registry.upsert({
      chatId: 'chat-quick-2',
      remoteSessionId: 'remote-2',
      cwd: dir,
      command: 'kiro-cli',
      args: ['acp'],
      backend: 'kiro-cli',
      direct: true,
      createdAt: 1000,
      lastActive: 2000,
    })

    // Only glm-5 (`not-offered`) was ever cached for kiro-cli
    pool.seedBackendChoices('kiro-cli', {
      model: {
        current: 'glm-5',
        options: [
          { value: 'claude-opus-5.5', name: 'claude-opus-5.5' },
          { value: 'glm-5', name: 'glm-5' },
        ],
      },
      effort: 'not-offered',
      effortByModel: { 'glm-5': 'not-offered' },
    })

    const opts = pool.chatOptions('chat-quick-2')
    const backendOpts = pool.backendOptions('kiro-cli', 'claude-opus-5.5')
    expect(opts.model?.current).toBe('claude-opus-5.5')
    expect(opts.effortKnownForModel).toBe(false)
    // D163: Strictly aligned with `backendOptions` — NEVER leaks glm-5 `not-offered` AND NEVER borrows static/other-model options before probe.
    expect(opts.effort).toBeUndefined()
    expect(backendOpts.effort).toBeUndefined()
    expect(backendOpts.effortKnownForModel).toBe(false)

    // Once `claude-opus-5.5` is observed/probed, setting `xhigh` on this released chat succeeds cleanly!
    pool.seedBackendChoices('kiro-cli', {
      model: {
        current: 'claude-opus-5.5',
        options: [
          { value: 'claude-opus-5.5', name: 'claude-opus-5.5' },
          { value: 'glm-5', name: 'glm-5' },
        ],
      },
      effort: {
        current: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'xHigh' },
          { value: 'max', name: 'Max' },
        ],
      },
    })
    await pool.setChatEffort('chat-quick-2', 'xhigh')
    const after = pool.chatOptions('chat-quick-2')
    expect(after.effort && after.effort !== 'not-offered' ? after.effort.current : undefined).toBe('xhigh')
  })

  it('B3: ChatSettingsForm automatically triggers read(chatId, { probe: true }) when effortKnownForModel === false and updates effort select', async () => {
    const readSpy = vi.fn(async (_chatId: string, opts?: { readonly probe?: boolean }): Promise<ChatOptions> => {
      if (opts?.probe === true) {
        return {
          backend: 'lingee',
          supported: true,
          canChange: true,
          reason: 'released',
          effortKnownForModel: true,
          model: { current: 'GLM-5.4', options: [{ value: 'GLM-5.4', name: 'GLM-5.4' }] },
          effort: { current: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'high', name: 'High' }] },
        }
      }
      return {
        backend: 'lingee',
        supported: true,
        canChange: true,
        reason: 'released',
        effortKnownForModel: false,
        model: { current: 'GLM-5.4', options: [{ value: 'GLM-5.4', name: 'GLM-5.4' }] },
      }
    })
    const actions: ChatSettingsActions = { read: readSpy, change: vi.fn(async () => {}) }
    const chat: PanelChat = {
      chatId: 'chat-probe-1',
      remoteSessionId: 'r-1',
      cwd: '/tmp',
      backend: 'lingee',
      backendDisplay: '灵基 CLI',
      backendCount: 1,
      active: false,
      lastActive: 1000,
      direct: true,
    }

    const { container } = render(<ChatSettingsForm chat={chat} actions={actions} t={t} />)

    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith('chat-probe-1', { probe: true })
    })
    await waitFor(() => {
      const selects = container.querySelectorAll('select')
      expect(selects.length).toBe(2)
      const effortValues = Array.from(selects[1]!.querySelectorAll('option')).map(o => o.value)
      expect(effortValues).toEqual(['default', 'high'])
    })
  })

  it('C1 & C2: Left rail quick-direct section stays visible with [data-quick-direct-new] even at 0 chats, refreshes stale backends, and starts a quick direct chat on selection', async () => {
    const startSpy = vi.fn(async () => ({ chatId: 'chat-new-1', backend: 'kiro-cli', backendDisplay: 'Kiro CLI' }))
    const refreshIfStale = vi.fn(async () => {})

    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [] }
    const chatsSource: ChatsSourceFace = {
      getSnapshot: () => chatsSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots: [], groups: [] }
    const wbSource: WorkbenchStateSourceFace = {
      getSnapshot: () => wbSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const backendView: BackendStatusView = {
      checking: false,
      checkCompleted: true,
      data: {
        defaultBackend: 'kiro-cli',
        backends: [
          { id: 'kiro-cli', label: 'Kiro CLI', readiness: 'ready', configured: true, isDefault: true, source: 'configured' },
          { id: 'agy', label: 'Antigravity', readiness: 'ready', configured: true, isDefault: false, source: 'configured' },
        ],
      },
    }
    const backendStatus: BackendStatusSourceFace = {
      getSnapshot: () => backendView,
      subscribe: () => () => {},
      check: async () => {},
      refreshIfStale,
    }
    const emptyDetail: DetailSource = {
      getSnapshot: () => ({ status: 'ready', entries: [], hasMore: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }

    const featuresSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, workflowEnabled: false, rolesEnabled: true } }
    const featuresSource = {
      getSnapshot: () => featuresSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <MainMonitor
        features={featuresSource}
        useChats={sel => sel(chatsSnap)}
        sourceFor={() => emptyDetail}
        backendStatus={backendStatus}
        workbenchState={wbSource}
        groupRoomSourceFor={() => ({ getSnapshot: () => ({ status: 'ready', entries: [], hasMore: false }), subscribe: () => () => {}, refresh: async () => {}, loadOlder: async () => {} })}
        workbench={{
          start: startSpy,
          send: async () => ({}),
          steer: async () => {},
          remove: async () => {},
          settings: { read: async () => ({ backend: 'kiro-cli', supported: true, canChange: true }), change: async () => {} },
          createBot: async () => ({ id: 'b1', name: 'B', purpose: '', createdAt: 1, updatedAt: 1 }),
          updateBot: async () => ({ id: 'b1', name: 'B', purpose: '', createdAt: 1, updatedAt: 1 }),
          deleteBot: async () => {},
          readBotMemory: async () => '',
          createGroup: async () => ({ id: 'g1', name: 'G', hostChatId: 'c1', members: [], createdAt: 1, updatedAt: 1, decisionCount: 0 }),
          updateGroup: async () => ({ id: 'g1', name: 'G', hostChatId: 'c1', members: [], createdAt: 1, updatedAt: 1, decisionCount: 0 }),
          deleteGroup: async () => {},
          addGroupBot: async () => ({ group: { id: 'g1', name: 'G', hostChatId: 'c1', members: [], createdAt: 1, updatedAt: 1, decisionCount: 0 }, chatId: 'c1', forked: false }),
          removeGroupMember: async () => ({ id: 'g1', name: 'G', hostChatId: 'c1', members: [], createdAt: 1, updatedAt: 1, decisionCount: 0 }),
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
          retryGroupReply: async () => {},
          stopGroupMember: async () => {},
        }}
        openSession={() => {}}
        t={t}
      />,
    )

    // C1: Section and `+` creation trigger MUST render even when quickDirectChats.length === 0!
    const section = container.querySelector('[data-workbench-section="quick-direct"]')
    expect(section).not.toBeNull()
    const newBtn = section!.querySelector<HTMLButtonElement>('[data-quick-direct-new]')
    expect(newBtn).not.toBeNull()

    // C2: Clicking `[data-quick-direct-new]` opens menu, triggers `refreshIfStale()`, and starts a quick direct chat
    fireEvent.click(newBtn!)
    expect(refreshIfStale).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(container.querySelector('[data-menu-item-id="backend:agy"]')).not.toBeNull()
    })
    fireEvent.click(container.querySelector('[data-menu-item-id="backend:agy"]')!)
    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith({ backend: 'agy' })
    })
  })
})
