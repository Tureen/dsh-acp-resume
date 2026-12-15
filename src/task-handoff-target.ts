/**
 * Shared pure task-handoff target resolution (D116 B1 fix).
 *
 * Used verbatim by BOTH host (`src/pool.ts`: live task creation/update + legacy 1.9.9 migration)
 * and client (`src/client/SharedDomainPanel.tsx`: decision center & Kanban card button gating)
 * so the UI NEVER renders a handoff button for a task the host cannot record/execute.
 *
 * Zero `node:*` imports.
 *
 * @module dsh-acp-resume/task-handoff-target
 */

export interface TaskHandoffPeerCandidate {
  readonly chatId: string
  readonly name: string
}

export interface TaskHandoffSubject {
  readonly status: string
  readonly blockedOn?: string
  readonly assigneeChatId?: string
  readonly updatedBy?: { readonly chatId?: string }
  readonly createdBy?: { readonly chatId?: string }
}

/** Minimal task shape required to classify prerequisite-blocked tasks (shared 1:1 by host and client). */
export interface PrerequisiteTaskLike {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly blockedOn?: string
  readonly deletedAt?: number
}

/**
 * Resolved prerequisite dependency for a `blocked` task whose `blockedOn` points to another task
 * (rather than the human user or a peer Bot).
 */
export type ResolvedTaskPrerequisite<T extends PrerequisiteTaskLike = PrerequisiteTaskLike> =
  | {
    readonly kind: 'task'
    readonly ref: string
    readonly prerequisite: T
    /** True once the prerequisite task is `done` or soft-deleted (display layer only; never auto-mutates state). */
    readonly satisfied: boolean
  }
  | {
    readonly kind: 'task-id'
    readonly ref: string
    readonly satisfied: false
  }

const TASK_ID_REF_RE = /^T-\d+$/i

/**
 * Resolve whether `task` is blocked waiting on another prerequisite task (`blockedOn` matches a task ID or title
 * in `allTasks`, or uses `T-<N>` task-ID syntax).
 *
 * Returns `undefined` when `task` is not `blocked`, has no `blockedOn`, or `blockedOn` points to the human user
 * (e.g. `"用户"` / `"user"`) or a peer Bot rather than a prerequisite task.
 */
export function resolveTaskPrerequisite<T extends PrerequisiteTaskLike>(
  task: Pick<PrerequisiteTaskLike, 'id' | 'status' | 'blockedOn'>,
  allTasks: readonly T[],
): ResolvedTaskPrerequisite<T> | undefined {
  if (task.status !== 'blocked') return undefined
  const raw = task.blockedOn?.trim()
  if (raw === undefined || raw === '') return undefined
  const lower = raw.toLowerCase()

  const byId = allTasks.find(t => t.id !== task.id && t.id.trim().toLowerCase() === lower)
  if (byId !== undefined) {
    return {
      kind: 'task',
      ref: raw,
      prerequisite: byId,
      satisfied: byId.status === 'done' || byId.deletedAt !== undefined,
    }
  }

  const byTitle = allTasks.find(t => t.id !== task.id && t.title.trim().toLowerCase() === lower)
  if (byTitle !== undefined) {
    return {
      kind: 'task',
      ref: raw,
      prerequisite: byTitle,
      satisfied: byTitle.status === 'done' || byTitle.deletedAt !== undefined,
    }
  }

  if (TASK_ID_REF_RE.test(raw)) {
    return { kind: 'task-id', ref: raw, satisfied: false }
  }

  return undefined
}

/** True when `task` is blocked on a prerequisite task (regardless of whether that prerequisite is done yet). */
export function isTaskBlockedOnPrerequisite<T extends PrerequisiteTaskLike>(
  task: Pick<PrerequisiteTaskLike, 'id' | 'status' | 'blockedOn'>,
  allTasks: readonly T[],
): boolean {
  return resolveTaskPrerequisite(task, allTasks) !== undefined
}

/**
 * Whether a `blocked` task belongs in "待你拍板" and counts toward `decisionCount` (D119 Phase 3.5).
 *
 * `decisionCount` counts ONLY:
 * 1. Pending handoff proposals (counted separately), and
 * 2. Blocked tasks that require human action (missing permission / info / decision, without a prerequisite task).
 *
 * Tasks blocked on a prerequisite task (`blockedOn` pointing to another task) are EXCLUDED because the user
 * should NOT act on or approve them — they belong in the Kanban "等待中" view until their prerequisite finishes.
 */
export function isTaskDecisionActionable<T extends PrerequisiteTaskLike>(
  task: Pick<PrerequisiteTaskLike, 'id' | 'status' | 'blockedOn'>,
  allTasks: readonly T[],
  linkedPendingTaskIds: ReadonlySet<string>,
): boolean {
  if (task.status !== 'blocked') return false
  if (linkedPendingTaskIds.has(task.id)) return false
  return !isTaskBlockedOnPrerequisite(task, allTasks)
}

/**
 * Resolve the peer member that a `todo` or `blocked` task should be handed off to, or `undefined`
 * if there is no actionable peer handoff target (including when a Bot blocked its own task waiting
 * on the human user or external input, or pointed `blockedOn` at itself).
 *
 * Priority:
 * 1. Explicit `blockedOn` matching a current group peer:
 *    - If it resolves to another peer (`!== effectiveActor`) -> return that peer.
 *    - If it resolves to `effectiveActor` itself -> return `undefined` (self-blocked, not a handoff).
 *    - If it does not match any peer (e.g. human/external blocker like `"等待用户提供日志路径"`):
 *      - Only fall back to `assigneeChatId` when `assigneeChatId` is a DIFFERENT peer than `effectiveActor`.
 * 2. Otherwise, `assigneeChatId` matching a peer strictly DIFFERENT from `effectiveActor` -> return that peer.
 * 3. Otherwise -> `undefined`.
 */
export function resolveTaskHandoffTarget<T extends TaskHandoffPeerCandidate>(
  task: TaskHandoffSubject,
  actorChatId: string | undefined,
  peers: readonly T[],
): T | undefined {
  if (task.status !== 'blocked' && task.status !== 'todo') return undefined
  if (peers.length === 0) return undefined

  const effectiveActor = actorChatId !== undefined && actorChatId !== ''
    ? actorChatId
    : (task.updatedBy?.chatId ?? task.createdBy?.chatId)

  const rawBlockedOn = task.blockedOn?.trim().replace(/^[@＠]+/, '').trim()
  if (rawBlockedOn !== undefined && rawBlockedOn !== '') {
    const lower = rawBlockedOn.toLowerCase()
    const byId = peers.find(p => p.chatId === rawBlockedOn)
    let matched = byId
    if (matched === undefined) {
      const byName = peers.filter(p => p.name.trim().toLowerCase() === lower)
      if (byName.length === 1) {
        matched = byName[0]
      } else if (byName.length > 1 && effectiveActor !== undefined) {
        const nonSelf = byName.filter(p => p.chatId !== effectiveActor)
        if (nonSelf.length === 1) matched = nonSelf[0]
      }
    }
    if (matched !== undefined) {
      return effectiveActor !== undefined && matched.chatId === effectiveActor
        ? undefined
        : matched
    }
  }

  if (task.assigneeChatId !== undefined && task.assigneeChatId !== '') {
    const assignee = peers.find(p => p.chatId === task.assigneeChatId)
    if (assignee !== undefined) {
      return effectiveActor !== undefined && assignee.chatId === effectiveActor
        ? undefined
        : assignee
    }
  }

  return undefined
}
