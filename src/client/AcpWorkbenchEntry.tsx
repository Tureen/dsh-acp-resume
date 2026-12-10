/**
 * Faster ways into the ACP workbench (D97), beside the existing left-sidebar
 * panel row (`acp-monitor`, D65-A / D96), which stays as it is:
 * 1. `AcpWorkbenchSessionAction` — an occupant of rc.5 `sidebar.session.action`,
 *    the HOC layer around the New-session row. It returns the shell's New-session
 *    content unchanged, then one compact button: icon + label in the wide
 *    sidebar, icon only in the 56px rail (the shell stacks occupant controls
 *    under the New-session icon there).
 * 2. A keyboard command (`ctx.shortcuts.register`) that toggles the workbench:
 *    from any other main panel it selects `acp-monitor`, from the workbench it
 *    returns to the Conversation. Desktop macOS / Windows default to ⌘⌥A /
 *    Ctrl+Alt+A (⌘⇧A is rc.5 `session.archive`); desktop Linux and the Web shell
 *    get no default (rc.5 reserves Ctrl+A combinations without Shift on Linux),
 *    and the user may bind one. The rc.5 registry rejects whichever command registers second with an
 *    overlapping default, and that rejection fails the registrant's plugin, so
 *    the entry registers only after `ui-workspace` (the owner of most shipped
 *    defaults) and catches its own rejection: warned once, rest of the plugin loaded.
 * Both need rc.5 `ctx.layout`; the client entry registers them only inside a
 * scope that injected `layout` (and `shortcuts` for the command), so an older
 * host without those services gets neither and no error.
 *
 * @module dsh-acp-resume/client/AcpWorkbenchEntry
 */
import { useLayoutEffect, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PanelTranslate } from './locales.ts'
import { MONITOR_PANEL_ID } from './MainMonitor.tsx'

/** Layer id of the `sidebar.session.action` occupant; rc.5 requires one per hoc layer. */
export const WORKBENCH_ENTRY_LAYER_ID = 'dsh-acp-resume/workbench'

/** Keyboard command id (rc.5 pattern `a.b`); also its key in the user's shortcut preferences. */
export const WORKBENCH_SHORTCUT_ID = 'acpResume.workbench.toggle'

/**
 * Desktop default: ⌘⌥A on macOS, Ctrl+Alt+A on Windows (`primary` maps per platform).
 * Not ⌘⇧A: rc.5 `ui-workspace` ships that as `session.archive` (desktop, every platform).
 * No Linux default: rc.5 `bindingIssue` reserves Ctrl+A without Shift there, and the registry
 * rejects the whole command for one reserved default.
 * ⌘⌥<letter> is the shell's own family for view commands (⌘⌥B right sidebar, ⌘⌥O open in app).
 */
export const WORKBENCH_SHORTCUT_BINDING = { code: 'KeyA', modifiers: ['primary', 'alt'] } as const

/** The slice of rc.5 `ctx.layout` (`ui-layout` `ILayout`) the entry uses. */
export interface WorkbenchLayoutFace {
  readonly panelInfo: { getSnapshot(): { readonly activePanelId: string | null } }
  /** Throws when the main key is not registered; the current selection is kept. */
  selectPanel(panelId: string | null): void
}

/** One row of rc.5 `ctx.shortcuts.catalog`, as far as the tooltip reads it. */
export interface WorkbenchShortcutRow {
  readonly id: string
  readonly keys: readonly string[]
}

/** The slice of rc.5 `ctx.shortcuts` the entry uses. */
export interface WorkbenchShortcutsFace {
  /** Throws on a duplicate id or a default overlapping another command's. */
  register(command: object): () => void
  readonly catalog?: {
    getSnapshot(): readonly WorkbenchShortcutRow[]
    subscribe(listener: () => void): () => void
  }
}

type Warn = (message: string) => void
const consoleWarn: Warn = (message) => { console.warn(message) }

function selectSafely(layout: WorkbenchLayoutFace, panelId: string | null, warn: Warn): void {
  try {
    layout.selectPanel(panelId)
  } catch (error: unknown) {
    warn(`dsh-acp-resume: could not switch to the ACP workbench: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Show the workbench; a no-op while it is already shown. */
export function openWorkbench(layout: WorkbenchLayoutFace, warn: Warn = consoleWarn): void {
  if (layout.panelInfo.getSnapshot().activePanelId === MONITOR_PANEL_ID) return
  selectSafely(layout, MONITOR_PANEL_ID, warn)
}

/** From the workbench back to the Conversation; from anywhere else, to the workbench. */
export function toggleWorkbench(layout: WorkbenchLayoutFace, warn: Warn = consoleWarn): void {
  const shown = layout.panelInfo.getSnapshot().activePanelId === MONITOR_PANEL_ID
  selectSafely(layout, shown ? null : MONITOR_PANEL_ID, warn)
}

/**
 * Register the toggle command. Never throws: a rejected registration is warned
 * once and returns a no-op disposer, so the rest of the plugin stays loaded.
 * @param deps - shortcut registry, layout face, localized label, warning sink.
 * @returns the registry's disposer, or a no-op when registration was rejected.
 */
export function registerWorkbenchShortcut(deps: {
  readonly shortcuts: WorkbenchShortcutsFace
  readonly layout: WorkbenchLayoutFace
  readonly label: () => string
  readonly warn?: Warn
}): () => void {
  const warn = deps.warn ?? consoleWarn
  try {
    return deps.shortcuts.register({
      id: WORKBENCH_SHORTCUT_ID,
      label: deps.label,
      aliases: ['bot 群组', 'bot groups', 'Bot 群组', 'bot', 'acp', 'acp workbench', 'ACP 工作台'],
      defaults: {
        'desktop:macos': WORKBENCH_SHORTCUT_BINDING,
        'desktop:windows': WORKBENCH_SHORTCUT_BINDING,
      },
      regions: ['page', 'editable'],
      modals: ['sidebar'],
      // Same input ownership as rc.5 `sidebar.left.toggle`: another open modal keeps the key.
      resolve: ({ modal }: { readonly modal: string | null }) => modal !== null && modal !== 'sidebar'
        ? { status: 'pass' }
        : { status: 'handled', run: () => { toggleWorkbench(deps.layout, warn) } },
    })
  } catch (error: unknown) {
    warn(`dsh-acp-resume: the ACP workbench shortcut was not registered: ${error instanceof Error ? error.message : String(error)}`)
    return () => {}
  }
}

/** Registrant-private inject face of the `sidebar.session.action` occupant. */
export interface AcpWorkbenchEntryInjected {
  readonly open: () => void
  /** Bound by the slot renderer to `useShortcuts`. */
  readonly hooks?: { readonly shortcuts: NonNullable<WorkbenchShortcutsFace['catalog']> }
}

/**
 * Build the occupant's inject face.
 * @param layout - rc.5 `ctx.layout`.
 * @param shortcuts - rc.5 `ctx.shortcuts` when present, for the tooltip's key caps.
 */
export function workbenchEntryInjected(layout: WorkbenchLayoutFace, shortcuts: WorkbenchShortcutsFace | undefined): AcpWorkbenchEntryInjected {
  return {
    open: () => { openWorkbench(layout) },
    ...(shortcuts?.catalog === undefined ? {} : { hooks: { shortcuts: shortcuts.catalog } }),
  }
}

type SelectorHook<S> = <R>(selector: (snapshot: S) => R) => R

export type AcpWorkbenchSessionActionProps = Omit<AcpWorkbenchEntryInjected, 'hooks'> & {
  /** Owner share: false is the 56px rail. */
  readonly wide: boolean
  /** The shell's New-session content (Tooltip + button), returned unchanged. */
  readonly children?: ReactNode
  readonly t: PanelTranslate
  /** rc.5 standard prop; absent on a host without `ui-layout`. */
  readonly usePanelInfo?: SelectorHook<{ readonly activePanelId: string | null }>
  readonly useShortcuts?: SelectorHook<readonly WorkbenchShortcutRow[]>
}

const NO_PANEL: { readonly activePanelId: string | null } = { activePanelId: null }
const NO_ROWS: readonly WorkbenchShortcutRow[] = []
const noPanelInfo: SelectorHook<{ readonly activePanelId: string | null }> = selector => selector(NO_PANEL)
const noShortcuts: SelectorHook<readonly WorkbenchShortcutRow[]> = selector => selector(NO_ROWS)

/** Class of the workbench button; its sheet is {@link ENTRY_CSS}. */
export const WORKBENCH_ENTRY_CLASS = 'acp-workbench-entry'

/**
 * Geometry and tokens of rc.5's own New-session row occupant (`deepseek-chat-import`
 * `.trigger`): a twin of the 38px New-session bar in the wide column (here with a
 * label, so not square), the rail's transparent 36px icon control when collapsed.
 */
const ENTRY_CSS = `
.${WORKBENCH_ENTRY_CLASS} { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 36px; height: 36px; padding: 0; margin: 0; box-sizing: border-box; border: 0.5px solid transparent; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.${WORKBENCH_ENTRY_CLASS}[data-acp-workbench-entry='wide'] { width: auto; min-width: 38px; height: 38px; padding: 0 12px; border-color: var(--dsw-alias-border-l3); background: var(--dsw-alias-button-elevated-fill); font-size: var(--dsh-content-font-size, 14px); font-weight: 500; line-height: 22px; white-space: nowrap; }
@media (hover: hover) {
  .${WORKBENCH_ENTRY_CLASS}:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .${WORKBENCH_ENTRY_CLASS}[data-acp-workbench-entry='wide']:hover { background: var(--dsw-alias-button-floating-hover); }
}
.${WORKBENCH_ENTRY_CLASS}:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }
`

let entryStyleUsers = 0
let entryStyleNode: HTMLStyleElement | undefined

/** One shared `<style>` for every mounted button (the sidebar renders one; a drawer may add a second). */
function useEntryStyle(): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    entryStyleUsers += 1
    if (entryStyleNode === undefined || !entryStyleNode.isConnected) {
      const style = document.createElement('style')
      style.setAttribute('data-acp-workbench-entry-style', '')
      style.textContent = ENTRY_CSS
      document.head.appendChild(style)
      entryStyleNode = style
    }
    return () => {
      entryStyleUsers = Math.max(0, entryStyleUsers - 1)
      if (entryStyleUsers === 0) {
        entryStyleNode?.remove()
        entryStyleNode = undefined
      }
    }
  }, [])
}

/** Speech bubble with a CLI prompt: the external agent the workbench talks to (stroke language of `DirectChatGlyph`). */
function WorkbenchGlyph({ size }: { readonly size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" data-acp-workbench-glyph="">
      <path
        d="M5 4.5H19C20.1046 4.5 21 5.39543 21 6.5V15C21 16.1046 20.1046 17 19 17H10.4L6.5 20V17H5C3.89543 17 3 16.1046 3 15V6.5C3 5.39543 3.89543 4.5 5 4.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M7.5 8.5L10 10.75L7.5 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 13H16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/**
 * `sidebar.session.action` occupant: the New-session content first, unchanged,
 * then the workbench button.
 */
export function AcpWorkbenchSessionAction({ wide, children, open, t, usePanelInfo, useShortcuts }: AcpWorkbenchSessionActionProps): ReactNode {
  useEntryStyle()
  const shown = (usePanelInfo ?? noPanelInfo)(info => info.activePanelId === MONITOR_PANEL_ID)
  const keys = (useShortcuts ?? noShortcuts)(rows => rows.find(row => row.id === WORKBENCH_SHORTCUT_ID)?.keys)
  const title = t('workbenchEntryTitle')
  return (
    <>
      {children}
      <Tooltip label={title} shortcutKeys={keys} delayMs={500} side={wide ? 'bottom' : 'right'}>
        <button
          type="button"
          className={WORKBENCH_ENTRY_CLASS}
          aria-label={title}
          aria-current={shown ? 'page' : undefined}
          data-acp-workbench-entry={wide ? 'wide' : 'rail'}
          onClick={() => { open() }}
        >
          <WorkbenchGlyph size={wide ? 14 : 18} />
          {wide ? <span>{t('workbenchEntryLabel')}</span> : null}
        </button>
      </Tooltip>
    </>
  )
}
