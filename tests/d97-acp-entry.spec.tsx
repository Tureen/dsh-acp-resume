// @vitest-environment jsdom
/**
 * D97: quicker ways into the ACP workbench.
 * - The client entry registers a `sidebar.session.action` occupant (button beside
 *   New session) only inside a scope that injected rc.5 `layout`, and the
 *   `acpResume.workbench.toggle` shortcut (desktop ⌘⌥A) only once `shortcuts` and
 *   `uiWorkspace` are also present, so DSH's own defaults register first.
 * - The defaults (macOS / Windows desktop) overlap no rc.5 desktop default (⌘⇧A
 *   is `session.archive`) and pass rc.5's reservation rule (Linux reserves Ctrl+A
 *   combinations without Shift, so Linux gets none).
 * - A rejected shortcut registration is warned once; the plugin, the button and
 *   the existing panel row still load.
 * - Without `layout` neither registers; nothing throws.
 * - The occupant returns the shell's New-session content first and unchanged.
 *
 * @module dsh-acp-resume/tests/d97-acp-entry.spec
 */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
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
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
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
    items?: readonly { readonly id: string; readonly type?: string; readonly text?: string; readonly label?: string; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {(items ?? []).map((item) => {
            if (item.type === 'separator') return <hr key={item.id} />
            if (item.type === 'label') return <div key={item.id} data-menu-label="">{item.text}</div>
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-menu-item={item.id}
                disabled={item.disabled === true}
                onClick={() => { if (!item.disabled) onSelect?.(item.id) }}
              >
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
  Tooltip: ({ children, label, shortcutKeys }: { children?: ReactNode; label: string; shortcutKeys?: readonly string[] }) =>
    <span data-tooltip={label} data-keys={(shortcutKeys ?? []).join('+')} style={{ display: 'contents' }}>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import * as client from '../src/client/index.ts'
import {
  AcpWorkbenchSessionAction,
  WORKBENCH_ENTRY_LAYER_ID,
  WORKBENCH_SHORTCUT_BINDING,
  WORKBENCH_SHORTCUT_ID,
  registerWorkbenchShortcut,
  toggleWorkbench,
  type AcpWorkbenchEntryInjected,
  type WorkbenchShortcutRow,
} from '../src/client/AcpWorkbenchEntry.tsx'
import { MONITOR_PANEL_ID } from '../src/client/MainMonitor.tsx'
import { PANEL_LOCALE, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: PanelTranslate = (key: PanelCopyKey) => zh[key]

interface Registered { readonly options: Record<string, unknown>; readonly component: unknown }
interface Command {
  readonly id: string
  readonly label: () => string
  readonly defaults: Record<string, unknown>
  resolve(context: { readonly modal: string | null }): { status: string; run?: () => void }
}

/** rc.5 `ctx.layout` stand-in: `selectPanel` records and applies the selection. */
function fakeLayout(active: string | null = null) {
  let activePanelId = active
  return {
    panelInfo: { getSnapshot: () => ({ activePanelId }) },
    selectPanel: vi.fn((id: string | null) => { activePanelId = id }),
  }
}

/** rc.5 `ctx.shortcuts` stand-in; `fail` makes `register` throw like the real registry on a conflict. */
function fakeShortcuts(fail?: string) {
  const commands: Command[] = []
  const disposed: string[] = []
  const rows: readonly WorkbenchShortcutRow[] = [{ id: WORKBENCH_SHORTCUT_ID, keys: ['⌘', '⇧', 'A'] }]
  return {
    commands,
    disposed,
    catalog: { getSnapshot: () => rows, subscribe: () => () => {} },
    register: vi.fn((command: object) => {
      if (fail !== undefined) throw new Error(fail)
      commands.push(command as Command)
      return () => { disposed.push((command as Command).id) }
    }),
  }
}

async function mount(services: { readonly layout?: ReturnType<typeof fakeLayout>; readonly shortcuts?: ReturnType<typeof fakeShortcuts>; readonly workspace?: boolean }) {
  const registered: Registered[] = []
  const ctx = new Context()
  // Cordis swallows an error thrown in an inject callback or effect: the fiber turns failed (state 3) silently.
  const failed: string[] = []
  ctx.on('internal/status', (fiber) => {
    const seen = fiber as unknown as { readonly state: number; readonly _error?: unknown }
    if (seen.state === 3) failed.push(String(seen._error))
  })
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: object, component: unknown) => {
      const entry = { options: options as Record<string, unknown>, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    },
  })
  ctx.provide('locale', { register: () => () => {}, bind: () => t })
  ctx.provide('sidebarRightTabs', { register: () => () => {} })
  ctx.provide('remote', { $mount: async () => () => {} } as never)
  ctx.provide('connection', { rpc: { call: async () => ({ ok: true, value: [] }) } })
  if (services.layout !== undefined) ctx.provide('layout', services.layout)
  if (services.shortcuts !== undefined) ctx.provide('shortcuts', services.shortcuts)
  if (services.workspace !== false) ctx.provide('uiWorkspace' as never, { openSession: () => {} } as never)
  const fiber = await ctx.plugin(client)
  await vi.waitFor(() => { expect(registered.some(entry => entry.options.name === 'main')).toBe(true) })
  return { registered, fiber, failed, named: (name: string) => registered.filter(entry => entry.options.name === name) }
}

/**
 * rc.5 `bindingIssue` (packages/client/shortcuts/src/configuration.ts), reduced to the rules a
 * single-step binding can hit, after rc.5 `normalizeBinding` maps `primary` to meta on macOS and
 * control elsewhere. The registry throws `Reserved shortcut default` when this is non-null.
 */
function rc5BindingIssue(binding: { code: string; modifiers: readonly string[] }, runtime: 'desktop' | 'web', platform: 'macos' | 'windows' | 'linux'): string | null {
  const modifiers = binding.modifiers.map(modifier => modifier === 'primary' ? (platform === 'macos' ? 'meta' : 'control') : modifier)
  const { code } = binding
  if (runtime === 'desktop' && (platform === 'windows' || platform === 'macos')) return null
  if (modifiers.length === 0 || modifiers.every(modifier => modifier === 'shift')) return 'modifier-required'
  if ((platform === 'windows' || platform === 'macos') && modifiers.length >= 3) return null
  const primary = modifiers.includes(platform === 'macos' ? 'meta' : 'control')
  if (['Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)
    || (code === 'Enter' && !modifiers.includes('alt'))
    || (primary && ['KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyY', 'KeyQ', 'KeyH'].includes(code))
    || (primary && code === 'KeyA' && !modifiers.includes('shift'))
    || (platform !== 'macos' && (modifiers.includes('meta') || (modifiers.includes('alt') && ['F4', 'F2'].includes(code))))
    || (platform === 'macos' && modifiers.includes('control') && modifiers.includes('meta'))
    || (platform === 'macos' && modifiers.includes('alt') && !primary)) return 'reserved'
  return runtime === 'web' ? 'web-not-checked-here' : null
}

/** The plugin's own warnings about the workbench entry. */
function entryWarnings(warn: ReturnType<typeof vi.spyOn>): string[] {
  return warn.mock.calls.map(call => String(call[0])).filter(text => text.includes('ACP workbench'))
}

describe('D97 ACP workbench entry: client registration', () => {
  it('registers the New-session row button and a ⌘⌥A toggle next to the unchanged panel row; the toggle goes both ways', async () => {
    const layout = fakeLayout()
    const shortcuts = fakeShortcuts()
    const { fiber, named, registered } = await mount({ layout, shortcuts })

    expect(named('sidebar.panellist').map(entry => entry.options.id)).toEqual([MONITOR_PANEL_ID])
    expect(named('main').map(entry => entry.options.key)).toEqual([MONITOR_PANEL_ID])
    const action = named('sidebar.session.action')
    expect(action).toHaveLength(1)
    expect(action[0]!.component).toBe(AcpWorkbenchSessionAction)
    expect(action[0]!.options.locale).toBe(PANEL_LOCALE)
    // rc.5 requires an id per hoc layer; without one the layer silently never renders (found on a real DSH web boot).
    expect(action[0]!.options.id).toBe(WORKBENCH_ENTRY_LAYER_ID)
    const injected = (action[0]!.options.inject as () => AcpWorkbenchEntryInjected)()
    expect(injected.hooks?.shortcuts).toBe(shortcuts.catalog)
    injected.open()
    expect(layout.selectPanel).toHaveBeenLastCalledWith(MONITOR_PANEL_ID)
    injected.open() // already shown: no second selection
    expect(layout.selectPanel).toHaveBeenCalledTimes(1)
    layout.selectPanel(null)
    layout.selectPanel.mockClear()

    expect(shortcuts.commands).toHaveLength(1)
    const command = shortcuts.commands[0]!
    expect(command.id).toBe(WORKBENCH_SHORTCUT_ID)
    expect(command.label()).toBe(zh.workbenchShortcutLabel)
    // macOS / Windows desktop only; desktop Linux and the Web shell get no default.
    expect(command.defaults).toEqual({
      'desktop:macos': WORKBENCH_SHORTCUT_BINDING,
      'desktop:windows': WORKBENCH_SHORTCUT_BINDING,
    })
    expect(WORKBENCH_SHORTCUT_BINDING).toEqual({ code: 'KeyA', modifiers: ['primary', 'alt'] })
    const press = (modal: string | null) => command.resolve({ modal })
    expect(press('settings')).toEqual({ status: 'pass' })
    press(null).run!()
    expect(layout.selectPanel).toHaveBeenLastCalledWith(MONITOR_PANEL_ID)
    press('sidebar').run!()
    expect(layout.selectPanel).toHaveBeenLastCalledWith(null)

    await fiber.dispose()
    expect(registered).toHaveLength(0)
    expect(shortcuts.disposed).toEqual([WORKBENCH_SHORTCUT_ID])
  })

  it('a rejected shortcut registration is warned once and the plugin still loads, button included', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const layout = fakeLayout()
    const shortcuts = fakeShortcuts(`Conflicting shortcut defaults: ${WORKBENCH_SHORTCUT_ID} and other.plugin.command (desktop:macos)`)
    const { named, failed } = await mount({ layout, shortcuts })

    expect(failed).toEqual([])
    expect(shortcuts.register).toHaveBeenCalledTimes(1)
    expect(named('main')).toHaveLength(1)
    expect(named('sidebar.panellist')).toHaveLength(1)
    expect(named('sidebar.session.action')).toHaveLength(1)
    expect(named('sidebar.right.pane.tab').length).toBeGreaterThan(0)
    expect(entryWarnings(warn)).toEqual([
      `dsh-acp-resume: the ACP workbench shortcut was not registered: Conflicting shortcut defaults: ${WORKBENCH_SHORTCUT_ID} and other.plugin.command (desktop:macos)`,
    ])
  })

  it('without ctx.layout neither the button nor the shortcut registers, and nothing throws or warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const shortcuts = fakeShortcuts()
    const { named, failed } = await mount({ shortcuts })

    expect(failed).toEqual([])
    expect(named('main')).toHaveLength(1)
    expect(named('sidebar.panellist')).toHaveLength(1)
    expect(named('sidebar.session.action')).toHaveLength(0)
    expect(shortcuts.register).not.toHaveBeenCalled()
    expect(entryWarnings(warn)).toEqual([])
  })

  it('without uiWorkspace the button registers but the shortcut waits, so DSH workspace defaults always register first', async () => {
    const shortcuts = fakeShortcuts()
    const { named } = await mount({ layout: fakeLayout(), shortcuts, workspace: false })
    expect(named('sidebar.session.action')).toHaveLength(1)
    expect(shortcuts.register).not.toHaveBeenCalled()
  })

  it('every declared default passes rc.5 reservation and overlaps no rc.5 desktop default (either would fail a registration)', () => {
    const shortcuts = fakeShortcuts()
    registerWorkbenchShortcut({ shortcuts, layout: fakeLayout(), label: () => '' })
    const defaults = shortcuts.commands[0]!.defaults as Record<string, { code: string; modifiers: readonly string[] }>
    for (const [profile, binding] of Object.entries(defaults)) {
      const [runtime, platform] = profile.split(':') as ['desktop' | 'web', 'macos' | 'windows' | 'linux']
      expect(rc5BindingIssue(binding, runtime, platform), profile).toBeNull()
    }
  })

  it('the default overlaps no rc.5 desktop default (the registry would fail the later registrant)', () => {
    // Every desktop default shipped in dsh-v0.2.2-rc.5 (packages/client/*/src/client), as `modifiers+code`.
    const shipped = [
      'primary+KeyB', 'primary+alt+KeyB', 'primary+alt+KeyO', 'primary+Comma', 'primary+Slash', 'primary+KeyT', 'primary+KeyP',
      'control+Backquote', 'primary+KeyN', 'primary+KeyK', 'primary+KeyO', 'primary+alt+KeyG', 'primary+alt+KeyF',
      'primary+shift+KeyA', // ui-workspace session.archive
      'primary+Backslash', 'primary+alt+Enter', 'primary+KeyW', 'primary+KeyR',
    ]
    const ours = [...WORKBENCH_SHORTCUT_BINDING.modifiers].sort().join('+') + '+' + WORKBENCH_SHORTCUT_BINDING.code
    expect(shipped.map(key => key.split('+')).map(parts => [...parts.slice(0, -1)].sort().join('+') + '+' + parts.at(-1))).not.toContain(ours)
  })

  it('a missing workbench main key is warned instead of thrown', () => {
    const warn = vi.fn()
    const layout = fakeLayout()
    layout.selectPanel.mockImplementation(() => { throw new Error('layout.selectPanel: main panel "acp-monitor" is not registered') })
    expect(() => { toggleWorkbench(layout, warn) }).not.toThrow()
    expect(warn).toHaveBeenCalledWith('dsh-acp-resume: could not switch to the ACP workbench: layout.selectPanel: main panel "acp-monitor" is not registered')
  })
})

describe('D97 ACP workbench entry: New-session row occupant', () => {
  const shell = <button type="button" data-shell-new-session="">新会话</button>
  const keys = <R,>(selector: (rows: readonly WorkbenchShortcutRow[]) => R): R => selector([{ id: WORKBENCH_SHORTCUT_ID, keys: ['⌘', '⇧', 'A'] }])

  it('wide: keeps the shell content first and unchanged, then an icon + label button with the shortcut in its tooltip', () => {
    const open = vi.fn()
    const { container } = render(<AcpWorkbenchSessionAction wide open={open} t={t} useShortcuts={keys}>{shell}</AcpWorkbenchSessionAction>)
    const children = [...container.children]
    expect(children[0]!.matches('[data-shell-new-session]')).toBe(true)
    const entry = container.querySelector('[data-acp-workbench-entry]') as HTMLButtonElement
    expect(entry.dataset.acpWorkbenchEntry).toBe('wide')
    expect(entry.textContent).toBe(zh.workbenchEntryLabel)
    expect(entry.getAttribute('aria-label')).toBe(zh.workbenchEntryTitle)
    expect(entry.querySelector('[data-acp-workbench-glyph]')?.getAttribute('width')).toBe('14')
    expect(entry.closest('[data-tooltip]')?.getAttribute('data-keys')).toBe('⌘+⇧+A')
    expect(entry.getAttribute('aria-current')).toBeNull()
    fireEvent.click(entry)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('rail: icon only, and marked current while the workbench is shown', () => {
    const shown = <R,>(selector: (info: { readonly activePanelId: string | null }) => R): R => selector({ activePanelId: MONITOR_PANEL_ID })
    const { container } = render(<AcpWorkbenchSessionAction wide={false} open={() => {}} t={t} usePanelInfo={shown}>{shell}</AcpWorkbenchSessionAction>)
    const entry = container.querySelector('[data-acp-workbench-entry]') as HTMLButtonElement
    expect(entry.dataset.acpWorkbenchEntry).toBe('rail')
    expect(entry.textContent).toBe('')
    expect(entry.getAttribute('aria-label')).toBe(zh.workbenchEntryTitle)
    expect(entry.querySelector('[data-acp-workbench-glyph]')?.getAttribute('width')).toBe('18')
    expect(entry.getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('[data-shell-new-session]')).not.toBeNull()
  })
})
