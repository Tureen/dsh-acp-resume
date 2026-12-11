/**
 * Keyboard toggle for the Bot Groups workbench (`acp-monitor`, D65-A / D96 / D97 / 1.9.3),
 * pairing with the sole left-sidebar panel row (`sidebar.panellist`).
 *
 * Registers `acpResume.workbench.toggle` via `ctx.shortcuts.register`:
 * - From any other main panel it selects `acp-monitor`; from the workbench it returns
 *   to the Conversation.
 * - Desktop macOS / Windows default to ⌘⌥A / Ctrl+Alt+A (⌘⇧A is rc.5 `session.archive`);
 *   desktop Linux and the Web shell get no default (rc.5 reserves Ctrl+A combinations
 *   without Shift on Linux), and the user may bind one.
 * - Registers only after `ui-workspace` (the owner of most shipped defaults) and catches
 *   its own rejection: warned once, rest of the plugin stays loaded.
 * - Note (1.9.3): the intrusive `sidebar.session.action` HOC button beside "New session"
 *   was intentionally removed; the left-sidebar panel entry + ⌘⌥A shortcut are the sole entry points.
 *
 * @module dsh-acp-resume/client/AcpWorkbenchEntry
 */
import { MONITOR_PANEL_ID } from './MainMonitor.tsx'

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

/** One row of rc.5 `ctx.shortcuts.catalog`. */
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
