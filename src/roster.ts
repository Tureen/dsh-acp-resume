/**
 * Per-session role rosters (D27 / D57): which chat instantiates which workspace
 * role (within which team) for which DSH session. Rosters are keyed by
 * `ownerSessionId`, and within a session bindings are uniquely identified by
 * `(team, role)` so different teams may each define the same role name without
 * colliding. Legacy entries without `team` normalize to {@link DEFAULT_TEAM_ID}
 * (`'default'`), and default-team entries omit `team` when persisted so
 * single-team registries stay byte-identical to pre-D57 files. The table is
 * persisted through a {@link RosterStore} — the pool's registry file, as its
 * `rosters` section — so every change is one atomic registry write. A malformed
 * section reads as an empty table. Instances only: blueprints live in the
 * workspace team files.
 *
 * @module dsh-acp-resume/roster
 */

import { DEFAULT_TEAM_ID } from './team-config.js'

/** One instantiated role. */
export interface RosterEntry {
  readonly role: string
  readonly chatId: string
  readonly backend: string
  /** Team id this binding belongs to (D57); omitted for `'default'` on disk. */
  readonly team?: string
}

/** Resolved `(role, team)` identity of a roster-bound chat (D57). */
export interface RosterBinding {
  readonly role: string
  readonly team: string
}

/** Normalize a roster entry's team id: absent/blank means `'default'` (D57). */
export function entryTeam(entry: Pick<RosterEntry, 'team'>): string {
  const team = entry.team?.trim() ?? ''
  return team === '' ? DEFAULT_TEAM_ID : team
}

/** The persisted `rosters` section: owner session id → its entries. */
export type RosterTable = Readonly<Record<string, { readonly entries: readonly RosterEntry[] }>>

/** Where the table lives; `writeRosters` must persist before it returns, or throw. */
export interface RosterStore {
  readRosters(): unknown
  writeRosters(next: RosterTable): void
}

function normalizeEntry(raw: RosterEntry): RosterEntry {
  const team = typeof raw.team === 'string' ? raw.team.trim() : ''
  return team !== '' && team !== DEFAULT_TEAM_ID
    ? { role: raw.role, chatId: raw.chatId, backend: raw.backend, team }
    : { role: raw.role, chatId: raw.chatId, backend: raw.backend }
}

/** Normalize a stored section; anything malformed reads as empty (entries that are not well-formed are dropped). */
export function toRosterTable(value: unknown): RosterTable {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const table: Record<string, { entries: RosterEntry[] }> = {}
  for (const [owner, roster] of Object.entries(value)) {
    const entries: unknown = typeof roster === 'object' && roster !== null ? Reflect.get(roster, 'entries') : undefined
    if (!Array.isArray(entries)) continue
    const valid = entries.filter((e): e is RosterEntry => typeof e === 'object' && e !== null
      && typeof Reflect.get(e, 'role') === 'string' && typeof Reflect.get(e, 'chatId') === 'string' && typeof Reflect.get(e, 'backend') === 'string')
    table[owner] = { entries: valid.map(normalizeEntry) }
  }
  return table
}

export class Roster {
  constructor(private readonly store: RosterStore) {}

  private table(): RosterTable {
    return toRosterTable(this.store.readRosters())
  }

  /** The session's entries, in registration order (optionally narrowed to one team). */
  list(ownerSessionId: string, team?: string): readonly RosterEntry[] {
    const entries = this.table()[ownerSessionId]?.entries ?? []
    return team === undefined ? entries : entries.filter(entry => entryTeam(entry) === team)
  }

  /** The chat instantiating `role` in `team` for this session, if any. */
  resolve(role: string, ownerSessionId: string, team: string = DEFAULT_TEAM_ID): RosterEntry | undefined {
    return this.list(ownerSessionId).find(entry => entry.role === role && entryTeam(entry) === team)
  }

  /** The `(role, team)` binding a chat plays: in `ownerSessionId`'s roster, or in any roster when the owner is unknown. */
  bindingOf(chatId: string, ownerSessionId?: string): RosterBinding | undefined {
    const owners = ownerSessionId === undefined ? Object.values(this.table()) : [this.table()[ownerSessionId]]
    for (const roster of owners) {
      const entry = roster?.entries.find(e => e.chatId === chatId)
      if (entry !== undefined) return { role: entry.role, team: entryTeam(entry) }
    }
    return undefined
  }

  /** The role a chat plays: in `ownerSessionId`'s roster, or in any roster when the owner is unknown. */
  roleOf(chatId: string, ownerSessionId?: string): string | undefined {
    return this.bindingOf(chatId, ownerSessionId)?.role
  }

  /** Bind `(team, role)` to `chatId` in this session's roster, replacing any previous binding of the same `(team, role)`. */
  register(role: string, chatId: string, backend: string, ownerSessionId: string, team: string = DEFAULT_TEAM_ID): void {
    const entries = this.list(ownerSessionId).filter(entry => !(entry.role === role && entryTeam(entry) === team))
    const next: RosterEntry = team === DEFAULT_TEAM_ID
      ? { role, chatId, backend }
      : { role, chatId, backend, team }
    this.write(ownerSessionId, [...entries, next])
  }

  /** Unbind `(team, role)` in this session; true when a binding existed. */
  remove(role: string, ownerSessionId: string, team: string = DEFAULT_TEAM_ID): boolean {
    const entries = this.list(ownerSessionId)
    const next = entries.filter(entry => !(entry.role === role && entryTeam(entry) === team))
    if (next.length === entries.length) return false
    this.write(ownerSessionId, next)
    return true
  }

  /** Drop every binding to `chatId` in every session (the chat's record is gone). */
  removeChat(chatId: string): void {
    const table = this.table()
    if (!Object.values(table).some(r => r.entries.some(e => e.chatId === chatId))) return
    const next: Record<string, { entries: readonly RosterEntry[] }> = {}
    for (const [owner, roster] of Object.entries(table)) {
      const entries = roster.entries.filter(e => e.chatId !== chatId)
      if (entries.length > 0) next[owner] = { entries }
    }
    this.store.writeRosters(next)
  }

  private write(ownerSessionId: string, entries: readonly RosterEntry[]): void {
    const next: Record<string, { entries: readonly RosterEntry[] }> = { ...this.table() }
    if (entries.length === 0) delete next[ownerSessionId]
    else next[ownerSessionId] = { entries }
    this.store.writeRosters(next)
  }
}
