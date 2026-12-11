/** Read-only wire view of one live connection's reported session choices (D44). @module */
import type { EffortKind } from './settings-rules.js'

export interface Selection {
  readonly current?: string
  readonly options: readonly { value: string; name: string }[]
}

export interface SessionChoices {
  readonly model?: Selection
  readonly effort?: Selection | 'not-offered'
  readonly effortId?: string
}

export interface ChatOptions extends SessionChoices {
  readonly backend: string
  readonly supported: boolean
  readonly canChange: boolean
  /** True for a released chat whose backend has neither another live connection nor a cached catalog yet (D48). */
  readonly choicesUnknown?: true
  readonly reason?: 'released' | 'running' | 'changing' | 'codex session-level switch is not available yet'
}

/**
 * Read-only backend-level model & effort catalog + effective configured defaults
 * for Bot creation and Bot settings modals before a session exists (1.9.3).
 */
export interface BackendSelectableOptions {
  readonly backend: string
  readonly protocol: 'acp' | 'codex'
  readonly effortKind: EffortKind
  /** Effective configured backend default (`backendDefaults[id]` > static profile). */
  readonly defaultModel?: string
  readonly defaultEffort?: string
  /** Live or cached model options reported by this backend, if any session has connected. */
  readonly model?: Selection
  /** Live or cached effort options reported by this backend, or `'not-offered'`. */
  readonly effort?: Selection | 'not-offered'
  /** Known static effort levels for this backend family (`kiro` / `agy`); omitted for Codex free-form input. */
  readonly effortLevels?: readonly string[]
  /** True when live or cached session choices exist for this backend. */
  readonly catalogKnown: boolean
}
