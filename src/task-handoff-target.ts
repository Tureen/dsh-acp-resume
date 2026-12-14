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
