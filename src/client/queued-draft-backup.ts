/**
 * Browser-local backup & recovery helpers for D168/D169 deferred queued sends.
 *
 * Guarantees zero silent content loss across:
 * 1. Multi-item circuit-break drops (merges ALL dropped items & attachments, never only items[0]).
 * 2. Non-empty composer conflicts (holds dropped/recovered items in an explicit recovery bar
 *    without overwriting user text or mixing attachments into an unrelated draft).
 * 3. Host restarts / plugin reloads (persists a local replica per queued item in `localStorage`
 *    upon enqueue, removes it upon confirmed dispatch or explicit cancel/edit, and restores any
 *    orphaned items when a fresh host boots with an empty in-memory queue).
 *
 * Zero `node:*` imports — safe for both browser bundle and jsdom tests.
 *
 * @module dsh-acp-resume/client/queued-draft-backup
 */
import type {
  DetailSnapshot,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupPostImage,
  PanelGroupRoomEntry,
  PanelPostSteerStatus,
  PanelQueuedSend,
} from './face.ts'

export const QUEUED_BACKUP_STORAGE_KEY = 'dsh-acp-resume:queued-backup:v1'
export const QUEUED_MERGE_SEPARATOR = '\n\n---\n\n'

export interface QueuedItemPayload {
  readonly text: string
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
}

export interface QueuedBackupEntry extends QueuedItemPayload {
  readonly id: string
  readonly chatId: string
  readonly groupId?: string
  readonly targetName?: string
  readonly enqueuedAt: number
}

function getStorage(): Storage | undefined {
  try {
    return typeof globalThis.localStorage === 'object' && globalThis.localStorage !== null
      ? globalThis.localStorage
      : undefined
  } catch {
    return undefined
  }
}

function isValidImage(v: unknown): v is PanelGroupPostImage {
  return typeof v === 'object' && v !== null
    && typeof Reflect.get(v, 'path') === 'string'
    && typeof Reflect.get(v, 'name') === 'string'
}

function isValidFile(v: unknown): v is PanelGroupPostFile {
  return typeof v === 'object' && v !== null
    && typeof Reflect.get(v, 'path') === 'string'
    && typeof Reflect.get(v, 'name') === 'string'
    && typeof Reflect.get(v, 'size') === 'number'
}

function parseEntry(raw: unknown): QueuedBackupEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const id = Reflect.get(raw, 'id')
  const chatId = Reflect.get(raw, 'chatId')
  const text = Reflect.get(raw, 'text')
  const enqueuedAt = Reflect.get(raw, 'enqueuedAt')
  if (typeof id !== 'string' || id === '' || typeof chatId !== 'string' || chatId === '') return undefined
  if (typeof text !== 'string' || typeof enqueuedAt !== 'number' || !Number.isFinite(enqueuedAt)) return undefined
  const groupId = Reflect.get(raw, 'groupId')
  const targetName = Reflect.get(raw, 'targetName')
  const rawImages = Reflect.get(raw, 'images')
  const rawFiles = Reflect.get(raw, 'files')
  const images = Array.isArray(rawImages) ? rawImages.filter(isValidImage) : []
  const files = Array.isArray(rawFiles) ? rawFiles.filter(isValidFile) : []
  return {
    id,
    chatId,
    ...(typeof groupId === 'string' && groupId !== '' ? { groupId } : {}),
    ...(typeof targetName === 'string' && targetName !== '' ? { targetName } : {}),
    text,
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
    enqueuedAt,
  }
}

export function readQueuedBackups(): readonly QueuedBackupEntry[] {
  const storage = getStorage()
  if (storage === undefined) return []
  try {
    const raw = storage.getItem(QUEUED_BACKUP_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: QueuedBackupEntry[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      const entry = parseEntry(item)
      if (entry !== undefined && !seen.has(entry.id)) {
        seen.add(entry.id)
        out.push(entry)
      }
    }
    return out
  } catch {
    return []
  }
}

function writeQueuedBackups(entries: readonly QueuedBackupEntry[]): void {
  const storage = getStorage()
  if (storage === undefined) return
  try {
    if (entries.length === 0) {
      storage.removeItem(QUEUED_BACKUP_STORAGE_KEY)
    } else {
      storage.setItem(QUEUED_BACKUP_STORAGE_KEY, JSON.stringify(entries))
    }
  } catch {
    /* ignore storage quota / private mode failures */
  }
}

export function toQueuedBackupEntry(item: PanelQueuedSend): QueuedBackupEntry {
  return {
    id: item.id,
    chatId: item.chatId,
    ...(item.groupId === undefined ? {} : { groupId: item.groupId }),
    ...(item.targetName === undefined ? {} : { targetName: item.targetName }),
    text: item.text,
    ...(item.images === undefined || item.images.length === 0 ? {} : { images: item.images }),
    ...(item.files === undefined || item.files.length === 0 ? {} : { files: item.files }),
    enqueuedAt: item.queuedAt,
  }
}

export function upsertQueuedBackups(items: readonly QueuedBackupEntry[]): void {
  if (items.length === 0) return
  const existing = readQueuedBackups()
  const byId = new Map<string, QueuedBackupEntry>()
  for (const e of existing) byId.set(e.id, e)
  for (const item of items) byId.set(item.id, item)
  const sorted = [...byId.values()].sort((a, b) => a.enqueuedAt - b.enqueuedAt)
  writeQueuedBackups(sorted)
}

export function removeQueuedBackupById(queueId: string): void {
  if (queueId === '') return
  const existing = readQueuedBackups()
  const next = existing.filter(e => e.id !== queueId)
  if (next.length !== existing.length) writeQueuedBackups(next)
}

export function removeQueuedBackupsByIds(queueIds: readonly string[]): void {
  if (queueIds.length === 0) return
  const dropSet = new Set(queueIds)
  const existing = readQueuedBackups()
  const next = existing.filter(e => !dropSet.has(e.id))
  if (next.length !== existing.length) writeQueuedBackups(next)
}

export function removeQueuedBackupsForChat(chatId: string): void {
  if (chatId === '') return
  const existing = readQueuedBackups()
  const next = existing.filter(e => e.chatId !== chatId)
  if (next.length !== existing.length) writeQueuedBackups(next)
}

/**
 * Merge ALL dropped/recovered queued items into a single draft payload (D169):
 * - Joins every non-empty text in chronological order with `\n\n---\n\n`.
 * - Preserves ALL unique images and files (deduped by `path`), never discarding items[1..N].
 */
export function mergeQueuedItemsToDraft(
  items: readonly QueuedItemPayload[],
): {
  readonly text: string
  readonly images: readonly PanelGroupPostImage[]
  readonly files: readonly PanelGroupPostFile[]
} {
  const texts: string[] = []
  const images: PanelGroupPostImage[] = []
  const files: PanelGroupPostFile[] = []
  const seenImages = new Set<string>()
  const seenFiles = new Set<string>()
  for (const item of items) {
    const trimmed = item.text.trim()
    if (trimmed !== '') texts.push(trimmed)
    for (const img of item.images ?? []) {
      if (!seenImages.has(img.path)) {
        seenImages.add(img.path)
        images.push(img)
      }
    }
    for (const file of item.files ?? []) {
      if (!seenFiles.has(file.path)) {
        seenFiles.add(file.path)
        files.push(file)
      }
    }
  }
  return {
    text: texts.join(QUEUED_MERGE_SEPARATOR),
    images,
    files,
  }
}

function textMatchesQueued(queuedText: string, dispatchedText: string): boolean {
  const a = queuedText.trim()
  const b = dispatchedText.trim()
  if (a === b) return true
  if (a === '' || b === '') return false
  // GroupRoom posts may preserve or strip leading `@Bot ` prefix depending on route.
  const stripLead = (s: string) => s.replace(/^[@＠﹫][^\s]+\s+/, '').trim()
  return stripLead(a) === stripLead(b)
}

/**
 * Determine whether a local backup item was already dispatched to the host room/chat log
 * (distinguishing normal auto-dispatch from a DSH restart that wiped the in-memory queue).
 *
 * D171: the host stamps every dispatched post and direct `user-post` with `dispatchedFromQueueId`, so those
 * entries match by id only: an earlier post with the same text and target, or a twin item with the same text,
 * never counts. Text matching remains only for the running turn and settled `turn` entries, and only from the
 * enqueue instant on (`enqueuedAt` and these timestamps all come from the host clock, so no skew allowance).
 */
export function wasQueuedBackupDispatched(
  item: QueuedBackupEntry,
  ctx: {
    readonly roomEntries?: readonly PanelGroupRoomEntry[]
    readonly chatEntries?: DetailSnapshot['entries']
    readonly chat?: PanelChat
  },
): boolean {
  const floorAt = item.enqueuedAt
  if (ctx.chat?.inFlight !== undefined && ctx.chat.inFlight.startedAt >= floorAt) {
    if (ctx.chat.inFlight.message === undefined || textMatchesQueued(item.text, ctx.chat.inFlight.message)) {
      return true
    }
  }
  if (ctx.roomEntries !== undefined) {
    for (let i = ctx.roomEntries.length - 1; i >= 0; i -= 1) {
      const entry = ctx.roomEntries[i]
      if (entry === undefined || entry.kind !== 'post') continue
      if (entry.at < floorAt) break
      if (entry.dispatchedFromQueueId === item.id) return true
    }
  }
  if (ctx.chatEntries !== undefined) {
    for (let i = ctx.chatEntries.length - 1; i >= 0; i -= 1) {
      const entry = ctx.chatEntries[i]
      if (entry === undefined) continue
      if (entry.kind === 'user-post') {
        if (entry.dispatchedFromQueueId === item.id) return true
      } else if (entry.kind === 'turn') {
        // A turn paired with a `user-post` is decided by that post's queue id above.
        if (entry.userPostSeq !== undefined) continue
        const refAt = entry.startedAt ?? entry.at
        if (refAt < floorAt) continue
        if (item.text.trim() !== '' && textMatchesQueued(item.text, entry.message)) {
          return true
        }
      }
    }
  }
  return false
}

/** Queue ids settled on an existing post per the room's steer outcomes (D173), for {@link classifyQueuedBackups}. */
export function resolvedQueueIdsFrom(states: readonly PanelPostSteerStatus[] | undefined): ReadonlySet<string> {
  const out = new Set<string>()
  for (const st of states ?? []) {
    if (st.queueId !== undefined && (st.state === 'dispatched' || st.state === 'steered' || st.state === 'cancelled')) out.add(st.queueId)
  }
  return out
}

export function classifyQueuedBackups(
  backups: readonly QueuedBackupEntry[],
  ctx: {
    readonly hostQueuedIds: ReadonlySet<string>
    readonly hostDropChatIds: ReadonlySet<string>
    readonly observedHostQueuedIds?: ReadonlySet<string>
    readonly pendingSyncIds?: ReadonlySet<string>
    /**
     * Queue ids the host reports as finished on an existing post (D173): `dispatched` re-deliveries, late `steered`
     * acceptances and `cancelled` copies. These never get a post of their own, so ids are the only evidence.
     */
    readonly resolvedQueueIds?: ReadonlySet<string>
    readonly chatById: ReadonlyMap<string, PanelChat>
    readonly roomEntries?: readonly PanelGroupRoomEntry[]
    readonly chatEntries?: DetailSnapshot['entries']
  },
): {
  readonly dispatchedIds: readonly string[]
  readonly orphaned: readonly QueuedBackupEntry[]
} {
  const dispatchedIds: string[] = []
  const orphaned: QueuedBackupEntry[] = []
  for (const item of backups) {
    if (ctx.hostQueuedIds.has(item.id)) continue
    if (ctx.pendingSyncIds?.has(item.id) === true) continue
    if (ctx.hostDropChatIds.has(item.chatId)) continue
    if (ctx.resolvedQueueIds?.has(item.id) === true) {
      dispatchedIds.push(item.id)
      continue
    }
    const chat = ctx.chatById.get(item.chatId)
    if (wasQueuedBackupDispatched(item, {
      ...(ctx.roomEntries === undefined ? {} : { roomEntries: ctx.roomEntries }),
      ...(ctx.chatEntries === undefined ? {} : { chatEntries: ctx.chatEntries }),
      ...(chat === undefined ? {} : { chat }),
    })) {
      dispatchedIds.push(item.id)
      continue
    }
    // If the chat is STILL running the exact earlier turn (`startedAt <= enqueuedAt`):
    // - If we previously observed `item.id` in hostQueuedIds and it vanished without a drop notice,
    //   it was cancelled elsewhere -> clean backup.
    // - Otherwise, host snapshot may just be stale right after enqueue -> keep backup untouched.
    if (chat?.inFlight !== undefined && chat.inFlight.startedAt <= item.enqueuedAt) {
      if (ctx.observedHostQueuedIds?.has(item.id) === true) {
        dispatchedIds.push(item.id)
      }
      continue
    }
    orphaned.push(item)
  }
  return { dispatchedIds, orphaned }
}
