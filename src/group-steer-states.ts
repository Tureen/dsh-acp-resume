/**
 * Per-target mid-turn steer outcomes of human group posts (D173).
 *
 * The room log stays append-only and unchanged: a post that steers busy members records them in
 * `steerTargets`, and this store keeps one small status per `(postSeq, chatId)` in
 * `groups/<groupId>/steer-states.json` (temp file + atomic rename, newest {@link MAX_RECORDS} kept).
 * States move `pending` → `steered` | `queued` | `failed`, and a queued one later moves to
 * `dispatched` | `dropped` | `cancelled` (or `steered` when a timed-out steer is accepted late).
 * The deferred queue and in-flight steers live in memory only, so the first read of a group in a
 * new process turns leftover `pending` into `failed` and `queued` into `dropped` (reason `restart`).
 * Write failures only warn; they never change delivery (D18 discipline).
 *
 * @module dsh-acp-resume/group-steer-states
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assertSafeEntityId } from './bot-group-store.js'

/** Lifecycle of one steer target of a group post (D173). */
export type PostSteerState = 'pending' | 'steered' | 'queued' | 'dispatched' | 'dropped' | 'cancelled' | 'failed'

/** Why a target did not take the steer, or why its queued copy ended (D173). */
export type PostSteerReason =
  | 'unsupported'
  | 'timeout'
  | 'queue-limit'
  | 'turn-ended'
  | 'error'
  | 'restart'
  | 'turn-error'
  | 'turn-aborted'
  | 'member-removed'
  | 'group-deleted'

/** Steer outcome of one target of one group post (D173). */
export interface PostSteerStatus {
  readonly postSeq: number
  readonly chatId: string
  readonly state: PostSteerState
  readonly reason?: PostSteerReason
  /** Clipped error text for `failed` with reason `error`. */
  readonly error?: string
  /** Deferred queue item carrying this message, once queued. */
  readonly queueId?: string
  readonly at: number
}

const MAX_RECORDS = 300
const STATES: ReadonlySet<string> = new Set(['pending', 'steered', 'queued', 'dispatched', 'dropped', 'cancelled', 'failed'])
const REASONS: ReadonlySet<string> = new Set([
  'unsupported', 'timeout', 'queue-limit', 'turn-ended', 'error', 'restart',
  'turn-error', 'turn-aborted', 'member-removed', 'group-deleted',
])

function parseStatus(raw: unknown): PostSteerStatus | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const postSeq = Reflect.get(raw, 'postSeq')
  const chatId = Reflect.get(raw, 'chatId')
  const state = Reflect.get(raw, 'state')
  const at = Reflect.get(raw, 'at')
  if (typeof postSeq !== 'number' || !Number.isSafeInteger(postSeq) || postSeq < 1) return undefined
  if (typeof chatId !== 'string' || chatId === '' || typeof state !== 'string' || !STATES.has(state)) return undefined
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined
  const reason = Reflect.get(raw, 'reason')
  const error = Reflect.get(raw, 'error')
  const queueId = Reflect.get(raw, 'queueId')
  return {
    postSeq,
    chatId,
    state: state as PostSteerState,
    ...(typeof reason === 'string' && REASONS.has(reason) ? { reason: reason as PostSteerReason } : {}),
    ...(typeof error === 'string' && error !== '' ? { error: error.slice(0, 160) } : {}),
    ...(typeof queueId === 'string' && queueId !== '' ? { queueId: queueId.slice(0, 128) } : {}),
    at,
  }
}

/** File-backed store of {@link PostSteerStatus} per group (D173). */
export class GroupSteerStateStore {
  private readonly dir: string
  private readonly cache = new Map<string, PostSteerStatus[]>()

  constructor(registryPath: string, private readonly onWarn?: (message: string) => void) {
    this.dir = join(dirname(registryPath), 'groups')
  }

  private pathFor(groupId: string): string {
    return join(this.dir, assertSafeEntityId(groupId, 'groupId'), 'steer-states.json')
  }

  private load(groupId: string): PostSteerStatus[] {
    const cached = this.cache.get(groupId)
    if (cached !== undefined) return cached
    const file = this.pathFor(groupId)
    let list: PostSteerStatus[] = []
    let settledLeftovers = false
    if (existsSync(file)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
        const raw = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'states') : undefined
        if (Array.isArray(raw)) {
          for (const item of raw) {
            const status = parseStatus(item)
            if (status === undefined) continue
            // Nothing in memory survives a restart: an in-flight steer has no known outcome, a queued copy is gone.
            if (status.state === 'pending') {
              list.push({ ...status, state: 'failed', reason: 'restart' })
              settledLeftovers = true
            } else if (status.state === 'queued') {
              list.push({ ...status, state: 'dropped', reason: 'restart' })
              settledLeftovers = true
            } else {
              list.push(status)
            }
          }
        }
      } catch {
        list = []
      }
    }
    this.cache.set(groupId, list)
    if (settledLeftovers) this.write(groupId, list)
    return list
  }

  private write(groupId: string, list: PostSteerStatus[]): void {
    try {
      const file = this.pathFor(groupId)
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, states: list }), 'utf8')
      renameSync(tmp, file)
    } catch (error: unknown) {
      this.onWarn?.(`acp-resume: could not persist steer states for ${groupId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** All recorded statuses of `groupId`, oldest first. */
  list(groupId: string): readonly PostSteerStatus[] {
    try {
      return this.load(groupId)
    } catch {
      return []
    }
  }

  /** Current status of one target of one post. */
  get(groupId: string, postSeq: number, chatId: string): PostSteerStatus | undefined {
    return this.list(groupId).find(s => s.postSeq === postSeq && s.chatId === chatId)
  }

  /** Record the latest status of one target of one post (replaces the previous one). */
  set(groupId: string, status: Omit<PostSteerStatus, 'at'> & { readonly at?: number }): PostSteerStatus {
    const next: PostSteerStatus = { ...status, at: status.at ?? Date.now() }
    let list: PostSteerStatus[]
    try {
      list = this.load(groupId).filter(s => !(s.postSeq === next.postSeq && s.chatId === next.chatId))
    } catch {
      return next
    }
    list.push(next)
    if (list.length > MAX_RECORDS) list = list.slice(list.length - MAX_RECORDS)
    this.cache.set(groupId, list)
    this.write(groupId, list)
    return next
  }

  /** Forget a deleted group's statuses (memory and file). */
  deleteGroup(groupId: string): void {
    this.cache.delete(groupId)
    try {
      rmSync(this.pathFor(groupId), { force: true })
    } catch {
      /* best-effort */
    }
  }
}
