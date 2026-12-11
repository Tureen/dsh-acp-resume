/**
 * Pure implicit reply-target resolution for Group Room posts without explicit `@mentions` (D103 Node 15).
 * Shared verbatim by host (`src/pool.ts`) and client (`src/client/GroupRoomView.tsx`) so composer preview
 * and actual delivery can NEVER drift. Zero `node:*` imports.
 *
 * Rule:
 * - Scan backwards from the tail of `entries` until hitting a user `post` or finding a completed `reply`:
 *   - If the tail is already a user `post` (no Bot has replied since the user's last post), fall back to `hostChatId`.
 *   - Skip failed (`error`) or aborted (`aborted`) replies and replies from members who have left the group.
 *   - The most recent `stopReason === 'completed'` reply by a current group member wins (`reason: 'last-replier'`).
 * - Otherwise fall back to `hostChatId` when it is present and still in the group (`reason: 'host'`).
 *
 * @module dsh-acp-resume/group-reply-target
 */

export interface ImplicitGroupReplyEntry {
  readonly kind: 'post' | 'reply'
  readonly chatId?: string
  readonly stopReason?: string
}

export interface ImplicitGroupReplyTarget {
  readonly chatId: string
  readonly reason: 'last-replier' | 'host'
}

export function resolveImplicitGroupReplyTarget(
  entries: readonly ImplicitGroupReplyEntry[],
  memberChatIds: ReadonlySet<string>,
  hostChatId: string | undefined,
): ImplicitGroupReplyTarget | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!
    if (item.kind === 'post') break
    if (
      item.kind === 'reply'
      && item.stopReason === 'completed'
      && item.chatId !== undefined
      && memberChatIds.has(item.chatId)
    ) {
      return { chatId: item.chatId, reason: 'last-replier' }
    }
  }
  if (hostChatId !== undefined && hostChatId.trim() !== '' && memberChatIds.has(hostChatId)) {
    return { chatId: hostChatId, reason: 'host' }
  }
  return undefined
}
