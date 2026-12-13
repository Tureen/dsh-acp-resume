/**
 * Browser-safe `localStorage` persistence helpers for Bot Groups / Monitor view
 * selection and composer drafts (D103).
 *
 * - Survives panel unmount/remount (switching away from Bot Groups and returning).
 * - Zero `node:*` imports; all storage operations are `try/catch`-guarded so quota
 *   limits or restricted storage never throw.
 * - Composer drafts are LRU-capped (32 entries, 32 KiB per entry) and cleared
 *   immediately when emptied or sent.
 *
 * @module dsh-acp-resume/client/draft-storage
 */

/** Persisted selection key for D100 Bot Groups workbench mode. */
export const WORKBENCH_SELECTION_STORAGE_KEY = 'dsh-acp-resume:workbench-selection:v1'
/** Persisted selection key for legacy non-D100 monitor mode. */
export const MONITOR_SELECTION_STORAGE_KEY = 'dsh-acp-resume:monitor-selection:v1'
/** Persisted LRU map of unsent composer drafts keyed by `group:<id>` / `chat:<id>`. */
export const COMPOSER_DRAFTS_STORAGE_KEY = 'dsh-acp-resume:composer-drafts:v1'

const MAX_DRAFT_ENTRIES = 32
const MAX_DRAFT_CHARS = 32_000

/** Runtime selection union mirrored by `MainMonitor`. */
export type PersistedMainSelection =
  | { readonly kind: 'group'; readonly groupId: string; readonly focusChatId?: string }
  | { readonly kind: 'bot'; readonly botId: string; readonly chatId?: string; readonly fromGroupId?: string }
  | { readonly kind: 'chat'; readonly chatId: string; readonly fromGroupId?: string }

interface StoredSelectionPayload {
  readonly view: 'group' | 'bot' | 'quick'
  readonly id: string
  readonly chatId?: string
  readonly focusChatId?: string
  readonly fromGroupId?: string
}

interface StoredDraftEntry {
  readonly k: string
  readonly v: string
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Read previously persisted workbench/monitor selection from `localStorage`. */
export function readSavedMainSelection(storageKey: string): PersistedMainSelection | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey)
    if (typeof raw !== 'string' || raw.trim() === '') return undefined
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const view = parsed['view']
    const id = nonEmptyString(parsed['id'])
    if (id === undefined) return undefined
    const fromGroupId = nonEmptyString(parsed['fromGroupId'])
    if (view === 'group') {
      const focusChatId = nonEmptyString(parsed['focusChatId'])
      return focusChatId === undefined
        ? { kind: 'group', groupId: id }
        : { kind: 'group', groupId: id, focusChatId }
    }
    if (view === 'bot') {
      const chatId = nonEmptyString(parsed['chatId'])
      return {
        kind: 'bot',
        botId: id,
        ...(chatId === undefined ? {} : { chatId }),
        ...(fromGroupId === undefined ? {} : { fromGroupId }),
      }
    }
    if (view === 'quick') {
      return {
        kind: 'chat',
        chatId: id,
        ...(fromGroupId === undefined ? {} : { fromGroupId }),
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

/** Persist (or clear) the active workbench/monitor selection in `localStorage`. */
export function saveMainSelection(storageKey: string, selection: PersistedMainSelection | undefined): void {
  try {
    if (selection === undefined) {
      globalThis.localStorage?.removeItem(storageKey)
      return
    }
    const payload: StoredSelectionPayload = selection.kind === 'group'
      ? {
          view: 'group',
          id: selection.groupId,
          ...(selection.focusChatId === undefined ? {} : { focusChatId: selection.focusChatId }),
        }
      : selection.kind === 'bot'
        ? {
            view: 'bot',
            id: selection.botId,
            ...(selection.chatId === undefined ? {} : { chatId: selection.chatId }),
            ...(selection.fromGroupId === undefined ? {} : { fromGroupId: selection.fromGroupId }),
          }
        : {
            view: 'quick',
            id: selection.chatId,
            ...(selection.fromGroupId === undefined ? {} : { fromGroupId: selection.fromGroupId }),
          }
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(payload))
  } catch {
    // ignore storage errors
  }
}

/** Stable draft key for a Group Room composer. */
export function groupDraftKey(groupId: string): string {
  return `group:${groupId}`
}

/** Stable draft key for a Focus Direct View composer inside a Group (D113 A6). */
export function groupFocusDraftKey(groupId: string, chatId: string): string {
  return `group:${groupId}:focus:${chatId}`
}

/** Stable draft key for a Chat / Bot detail composer. */
export function chatDraftKey(chatId: string): string {
  return `chat:${chatId}`
}

function readDraftEntries(): StoredDraftEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(COMPOSER_DRAFTS_STORAGE_KEY)
    if (typeof raw !== 'string' || raw.trim() === '') return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: StoredDraftEntry[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const k = (item as Record<string, unknown>)['k']
      const v = (item as Record<string, unknown>)['v']
      if (typeof k === 'string' && k !== '' && typeof v === 'string' && v !== '') {
        out.push({ k, v: v.length > MAX_DRAFT_CHARS ? v.slice(0, MAX_DRAFT_CHARS) : v })
      }
    }
    return out.slice(-MAX_DRAFT_ENTRIES)
  } catch {
    return []
  }
}

function writeDraftEntries(entries: readonly StoredDraftEntry[]): void {
  try {
    if (entries.length === 0) {
      globalThis.localStorage?.removeItem(COMPOSER_DRAFTS_STORAGE_KEY)
    } else {
      globalThis.localStorage?.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_DRAFT_ENTRIES)))
    }
  } catch {
    // ignore storage errors
  }
}

/** Read the saved unsent composer draft for `key`, or `''` if none exists. */
export function readComposerDraft(key: string): string {
  if (key === '') return ''
  const entries = readDraftEntries()
  const found = entries.find(entry => entry.k === key)
  return found?.v ?? ''
}

/** Persist an unsent composer draft under `key` (empty string removes it). */
export function writeComposerDraft(key: string, value: string): void {
  if (key === '') return
  const entries = readDraftEntries().filter(entry => entry.k !== key)
  if (value !== '') {
    entries.push({ k: key, v: value.length > MAX_DRAFT_CHARS ? value.slice(0, MAX_DRAFT_CHARS) : value })
  }
  writeDraftEntries(entries)
}

/** Remove any saved composer draft for `key` (called after successful send). */
export function clearComposerDraft(key: string): void {
  writeComposerDraft(key, '')
}
