/**
 * Pure implicit reply-target resolution for Group Room posts without explicit `@mentions` (D103 Node 15 + D105).
 * Shared verbatim by host (`src/pool.ts`) and client (`src/client/GroupRoomView.tsx`) so composer preview
 * and actual delivery can NEVER drift. Zero `node:*` imports.
 *
 * Priority rules (D105):
 * 1. Tail is a user `post` with explicit `@` mention(s) -> pick its LAST mentioned current member
 *    (when running, UI shows「将插话」; when idle,「将回复」; skip if that member errored on this post).
 * 2. Any current member is currently `inFlight` in this group (latest `startedAt` wins) -> steer it.
 * 3. Scan backwards through `entries`:
 *    - Most recent `stopReason === 'completed'` reply by a current member wins.
 *    - Do NOT stop on unmentioned / implicitly-routed user posts (skip and keep scanning).
 *    - If hitting an explicit `@` user post whose target did NOT error on that post, pick its last target.
 * 4. Otherwise fall back to `hostChatId` when present and still in the group (`reason: 'host'`).
 *
 * @module dsh-acp-resume/group-reply-target
 */

export interface ImplicitGroupReplyEntry {
  readonly kind: 'post' | 'reply' | 'system' | 'handoff' | 'handoff-migrated'
  readonly seq?: number
  readonly inReplyToSeq?: number
  readonly chatId?: string
  readonly stopReason?: string
  readonly mentions?: readonly string[]
  readonly routedToHost?: true
  readonly routedToLastReplier?: true
}

export interface ImplicitGroupInFlightMember {
  readonly chatId: string
  readonly startedAt: number
}

export interface ImplicitGroupReplyTarget {
  readonly chatId: string
  readonly reason: 'last-replier' | 'host'
}

function isExplicitMentionPost(item: ImplicitGroupReplyEntry): boolean {
  return (
    item.kind === 'post'
    && Array.isArray(item.mentions)
    && item.mentions.length > 0
    && item.routedToHost !== true
    && item.routedToLastReplier !== true
  )
}

function pickLastExplicitTarget(
  post: ImplicitGroupReplyEntry,
  memberChatIds: ReadonlySet<string>,
  failedKeys: ReadonlySet<string>,
): string | undefined {
  const mentions = post.mentions
  if (mentions === undefined || mentions.length === 0) return undefined
  for (let j = mentions.length - 1; j >= 0; j -= 1) {
    const id = mentions[j]!
    if (!memberChatIds.has(id)) continue
    if (post.seq !== undefined && failedKeys.has(`${post.seq}:${id}`)) continue
    return id
  }
  return undefined
}

export function resolveImplicitGroupReplyTarget(
  entries: readonly ImplicitGroupReplyEntry[],
  memberChatIds: ReadonlySet<string>,
  hostChatId: string | undefined,
  inFlightMembers?: readonly ImplicitGroupInFlightMember[],
): ImplicitGroupReplyTarget | undefined {
  const failedKeys = new Set<string>()
  for (const item of entries) {
    if (
      item.kind === 'reply'
      && item.stopReason !== 'completed'
      && item.inReplyToSeq !== undefined
      && item.chatId !== undefined
    ) {
      failedKeys.add(`${item.inReplyToSeq}:${item.chatId}`)
    }
  }

  // Rule 1: Tail non-system/non-handoff entry is an explicit `@` user post -> target its last mentioned member.
  let tail: ImplicitGroupReplyEntry | undefined
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]!.kind === 'post' || entries[i]!.kind === 'reply') {
      tail = entries[i]
      break
    }
  }
  if (tail !== undefined && isExplicitMentionPost(tail)) {
    const explicit = pickLastExplicitTarget(tail, memberChatIds, failedKeys)
    if (explicit !== undefined) return { chatId: explicit, reason: 'last-replier' }
  }

  // Rule 2: Any member currently running in this group -> latest startedAt wins (steer).
  if (inFlightMembers !== undefined && inFlightMembers.length > 0) {
    let newest: ImplicitGroupInFlightMember | undefined
    for (const m of inFlightMembers) {
      if (!memberChatIds.has(m.chatId)) continue
      if (newest === undefined || m.startedAt >= newest.startedAt) newest = m
    }
    if (newest !== undefined) return { chatId: newest.chatId, reason: 'last-replier' }
  }

  // Rule 3: Scan backwards for latest completed reply OR explicit `@` post (do NOT stop on unmentioned posts).
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!
    if (
      item.kind === 'reply'
      && item.stopReason === 'completed'
      && item.chatId !== undefined
      && memberChatIds.has(item.chatId)
    ) {
      return { chatId: item.chatId, reason: 'last-replier' }
    }
    if (isExplicitMentionPost(item)) {
      const explicit = pickLastExplicitTarget(item, memberChatIds, failedKeys)
      if (explicit !== undefined) return { chatId: explicit, reason: 'last-replier' }
    }
  }

  // Rule 4: Fallback to group's Main Bot (`hostChatId`).
  if (hostChatId !== undefined && hostChatId.trim() !== '' && memberChatIds.has(hostChatId)) {
    return { chatId: hostChatId, reason: 'host' }
  }
  return undefined
}
