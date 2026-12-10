/**
 * D100 Single-stream Group Room view:
 * - Human-driven `@mention` collaboration in one stream (no bot-to-bot autonomous wakes).
 * - Unmentioned posts save as room memos with zero Bot wakes.
 * - Folded Bot reply cards: final answer (`DetailMarkdown variant="body"` 14px) + 1-line metadata
 *   (`StateDot`, Bot name, `shortenDisplayPath(cwd)`, status/duration) + `DisclosureRow` to expand
 *   the process on demand + 「打开完整会话 ↗」.
 * - Hard DOM & performance invariants (D46/D56/D62/D77/D100):
 *   1. Collapsed reply cards mount ZERO `[data-turn-blocks]` / `[data-tool-row]` nodes.
 *   2. At most ONE live or settled `TurnBlocks` is mounted in the entire room at any time.
 *   3. Leaving the room immediately stops polling and live streaming.
 *   4. Settled cards are `memo`-wrapped over reference-stable entries from `GroupRoomSource`.
 *   5. `@` autocomplete supports ↑/↓/Enter/Tab/Esc without accidentally submitting the form and
 *      ignores Enter during IME composition.
 *
 * @module dsh-acp-resume/client/GroupRoomView
 */

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { DetailMarkdown } from './detail-markdown.tsx'
import { ChatStateDot, LiveElapsed } from './ChatsPanel.tsx'
import type { FollowTurn } from './live-source.ts'
import type { LiveFrame } from '../live-buffer.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  DISCLOSURE_TITLE_CLASS,
  DisclosureRow,
  FONT_SIZE_BODY,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconChevronDownOutlineRegular,
  IconSettingsOutlineRegular,
  META_DOT_COMPACT_STYLE,
  META_DOT_INLINE_STYLE,
  MarkdownCompactStyle,
  MetaDot,
  PanelCard,
  Pill,
  SECONDARY_INLINE_TEXT_STYLE,
  Tag,
  TextShimmer,
} from './panel-chrome.tsx'
import { formatPanelDuration, formatTurnTime, formatTurnTimeTitle } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import { TurnBlocks, type ViewBlock } from './turn-blocks.tsx'
import type {
  DetailSource,
  FullEntry,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupReplyPost,
  PanelGroupUserPost,
} from './face.ts'

/** Resolved group member combining `GroupMember`, `PanelChat`, and optional `PanelBotProfile`. */
export interface ResolvedRoomMember {
  readonly chatId: string
  readonly name: string
  readonly botId?: string
  readonly cwd: string
  readonly roleHint?: string
  readonly backendDisplay?: string
  readonly chat: PanelChat
}

/** Detect an active `@query` mention token ending at `cursor` in `text`. */
export function findActiveMentionQuery(text: string, cursor: number): { readonly start: number; readonly query: string } | undefined {
  const before = text.slice(0, cursor)
  const atIndex = before.lastIndexOf('@')
  if (atIndex === -1) return undefined
  if (atIndex > 0) {
    const prev = before[atIndex - 1]!
    if (!/[\s,，;；:：(（\[【{「『"'\n\r\t]/.test(prev)) return undefined
  }
  const query = before.slice(atIndex + 1)
  if (/[\n\r]/.test(query) || /\s$/.test(query)) return undefined
  return { start: atIndex, query }
}

/** Client-side pure mention preview matching the backend's explicit `@name` rule. */
export function detectMentionedMembers(text: string, members: readonly ResolvedRoomMember[]): readonly ResolvedRoomMember[] {
  if (text === '' || members.length === 0) return []
  const sorted = [...members].sort((a, b) => b.name.length - a.name.length)
  const lower = text.toLowerCase()
  const out: ResolvedRoomMember[] = []
  const seen = new Set<string>()
  let i = 0
  while (i < text.length) {
    const at = text.indexOf('@', i)
    if (at === -1) break
    const prev = at > 0 ? text[at - 1] : undefined
    if (prev !== undefined && !/[\s,，;；:：(（\[【{「『"'\n\r\t]/.test(prev)) {
      i = at + 1
      continue
    }
    const afterAt = at + 1
    let found: ResolvedRoomMember | undefined
    for (const member of sorted) {
      if (lower.startsWith(member.name.toLowerCase(), afterAt)) {
        const next = text[afterAt + member.name.length]
        if (next === undefined || /[\s,，.。!！?？;；:：)）\]】}」』"'\n\r\t]/.test(next)) {
          found = member
          break
        }
      }
    }
    if (found !== undefined) {
      if (!seen.has(found.chatId)) {
        seen.add(found.chatId)
        out.push(found)
      }
      i = afterAt + found.name.length
    } else {
      i = afterAt
    }
  }
  return out
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {}

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    boxSizing: 'border-box',
    background: 'var(--dsw-alias-bg-base)',
  },
  headerBar: {
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '14px 16px 10px',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    minWidth: 0,
  },
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  titleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  heading: {
    margin: 0,
    minWidth: 0,
    fontSize: 'calc(var(--dsh-content-font-size, 14px) + 2px)',
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    flex: 'none',
  },
  metaRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  memberStrip: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    minWidth: 0,
  },
  memberPillInner: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: 280,
    minWidth: 0,
  },
  memberPillName: {
    flex: '0 1 auto',
    maxWidth: 148,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 500,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-primary)',
  },
  memberPillCwd: {
    flex: '1 1 0',
    minWidth: 36,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  scrollBody: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto',
    overflowX: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: '14px 16px 18px',
    boxSizing: 'border-box',
  },
  streamList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    minWidth: 0,
  },
  userPostWrap: {
    display: 'flex',
    justifyContent: 'flex-end',
    minWidth: 0,
  },
  userPostCard: {
    maxWidth: 'min(760px, 92%)',
    minWidth: 0,
    padding: '10px 12px',
    background: 'var(--dsw-alias-bg-layer-2)',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    boxSizing: 'border-box',
  },
  userPostMeta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  userPostAuthor: {
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
  },
  userPostText: {
    margin: 0,
    fontSize: FONT_SIZE_BODY,
    lineHeight: 1.55,
    color: 'var(--dsw-alias-label-primary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  mentionChip: {
    display: 'inline',
    padding: '0 4px',
    borderRadius: 4,
    background: 'var(--dsw-alias-interactive-bg-hover)',
    color: 'var(--dsw-alias-brand-primary, var(--dsw-alias-link, var(--dsw-alias-label-primary)))',
    fontWeight: 500,
  },
  replyCard: {
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    overflow: 'hidden',
  },
  replyHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flexWrap: 'nowrap',
  },
  replyAuthor: {
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
    minWidth: 0,
    flex: '0 1 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  replyCwd: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
    flex: '1 1 60px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  replyStatus: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  replyBody: {
    minWidth: 0,
    maxWidth: '100%',
    fontSize: FONT_SIZE_BODY,
    overflowWrap: 'anywhere',
  },
  replyFooter: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 4,
    borderTop: '0.5px solid var(--dsw-alias-border-l1)',
    minWidth: 0,
    flexWrap: 'wrap',
  },
  replyProcessWrap: {
    flex: '1 1 220px',
    minWidth: 0,
  },
  replyActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    flex: 'none',
  },
  replyBlocksBox: {
    paddingTop: 8,
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
  },
  errorText: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-state-error-primary)',
    overflowWrap: 'anywhere',
  },
  noticeText: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  centered: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: '32px 16px',
    textAlign: 'center',
  },
  centeredTitle: {
    margin: 0,
    fontSize: FONT_SIZE_BODY,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  centeredBody: {
    margin: 0,
    maxWidth: 460,
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  composerDock: {
    flex: 'none',
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '10px 16px 12px',
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    minWidth: 0,
  },
  mentionPopover: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 'calc(100% + 4px)',
    maxHeight: 210,
    overflowY: 'auto',
    padding: 4,
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    boxShadow: 'var(--dsw-alias-elevation-2, var(--dsw-shadow-md, none))',
    zIndex: 10,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  mentionOption: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 10px',
    borderRadius: 6,
    border: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SECONDARY,
    textAlign: 'left',
    cursor: 'pointer',
    minWidth: 0,
  },
  mentionOptionActive: {
    background: 'var(--dsw-alias-interactive-bg-hover)',
  },
  mentionOptionName: {
    fontWeight: 500,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  mentionOptionCwd: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: '0 1 auto',
  },
  composerBox: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: 8,
    padding: '8px 10px',
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    minWidth: 0,
  },
  composerInput: {
    flex: 1,
    minWidth: 0,
    border: 'none',
    outline: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    ...SECONDARY_INLINE_TEXT_STYLE,
    resize: 'none',
    padding: 0,
  },
  composerHintRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
    minWidth: 0,
  },
  composerHint: {
    margin: 0,
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
} satisfies Record<string, CSSProperties>

/** Render user post text with subtle semantic highlighting on matched `@name` mentions. */
function renderUserPostText(text: string, mentionNames: readonly string[] | undefined): ReactNode {
  if (mentionNames === undefined || mentionNames.length === 0) return text
  const sorted = [...mentionNames].filter(n => n.trim() !== '').sort((a, b) => b.length - a.length)
  if (sorted.length === 0) return text
  const parts: ReactNode[] = []
  const lower = text.toLowerCase()
  let cursor = 0
  let key = 0
  while (cursor < text.length) {
    const at = text.indexOf('@', cursor)
    if (at === -1) {
      parts.push(text.slice(cursor))
      break
    }
    const prev = at > 0 ? text[at - 1] : undefined
    let matchedName: string | undefined
    if (prev === undefined || /[\s,，;；:：(（\[【{「『"'\n\r\t]/.test(prev)) {
      for (const name of sorted) {
        if (lower.startsWith(name.toLowerCase(), at + 1)) {
          const next = text[at + 1 + name.length]
          if (next === undefined || /[\s,，.。!！?？;；:：)）\]】}」』"'\n\r\t]/.test(next)) {
            matchedName = text.slice(at, at + 1 + name.length)
            break
          }
        }
      }
    }
    if (matchedName !== undefined) {
      if (at > cursor) parts.push(text.slice(cursor, at))
      parts.push(<span key={key++} style={styles.mentionChip} data-room-mention="">{matchedName}</span>)
      cursor = at + matchedName.length
    } else {
      parts.push(text.slice(cursor, at + 1))
      cursor = at + 1
    }
  }
  return parts
}

const GroupUserPostCard = memo(function GroupUserPostCard({
  entry,
  now,
  t,
}: {
  readonly entry: PanelGroupUserPost
  readonly now: number
  readonly t: PanelTranslate
}): ReactNode {
  const isMemo = entry.mentions.length === 0
  return (
    <div style={styles.userPostWrap} data-room-post={entry.seq} data-room-memo={isMemo ? '' : undefined}>
      <PanelCard style={styles.userPostCard}>
        <div style={styles.userPostMeta}>
          <span style={styles.userPostAuthor}>{t('roomUserLabel')}</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {isMemo ? <Tag tone="neutral">{t('roomMemoBadge')}</Tag> : null}
            <span title={formatTurnTimeTitle(t, { at: entry.at }, now)}>
              {formatTurnTime(t, { at: entry.at }, now)}
            </span>
          </span>
        </div>
        <p style={styles.userPostText}>{renderUserPostText(entry.text, entry.mentionNames)}</p>
      </PanelCard>
    </div>
  )
})

const GroupReplyCard = memo(function GroupReplyCard({
  entry,
  now,
  expanded,
  onToggleExpand,
  onOpenChat,
  onSaveMemory,
  sourceFor,
  t,
}: {
  readonly entry: PanelGroupReplyPost
  readonly now: number
  readonly expanded: boolean
  readonly onToggleExpand: (key: string) => void
  readonly onOpenChat: (chatId: string) => void
  readonly onSaveMemory?: (botId: string, output: string) => Promise<void>
  readonly sourceFor: (chatId: string) => DetailSource
  readonly t: PanelTranslate
}): ReactNode {
  const cardKey = `reply:${entry.seq}`
  const [fullState, setFullState] = useState<
    | { readonly status: 'idle' | 'loading' | 'error' }
    | { readonly status: 'ready'; readonly entry: FullEntry }
  >({ status: 'idle' })
  const [memoryState, setMemoryState] = useState<'idle' | 'saving' | 'saved'>('idle')

  // Load full turn blocks ONLY when the user expands this specific reply card (D47/D58/D100).
  useEffect(() => {
    if (!expanded || entry.turnSeq <= 0 || fullState.status === 'ready') return
    let alive = true
    setFullState({ status: 'loading' })
    sourceFor(entry.chatId).loadEntry(entry.turnSeq).then(
      loaded => { if (alive) setFullState({ status: 'ready', entry: loaded }) },
      () => { if (alive) setFullState({ status: 'error' }) },
    )
    return () => { alive = false }
  }, [entry.chatId, entry.turnSeq, expanded, fullState.status, sourceFor])

  const dotState = entry.stopReason === 'error' ? 'error' : entry.stopReason === 'aborted' ? 'warning' : 'done'
  const statusLabel = entry.stopReason === 'error'
    ? t('stopError')
    : entry.stopReason === 'aborted'
      ? t('stopAborted')
      : t('stopCompleted')

  const blocks: readonly ViewBlock[] = fullState.status === 'ready' && fullState.entry.kind === 'turn' && fullState.entry.blocks !== undefined
    ? fullState.entry.blocks
    : []

  const handleSaveMemory = useCallback(() => {
    if (entry.botId === undefined || onSaveMemory === undefined || entry.output.trim() === '') return
    setMemoryState('saving')
    onSaveMemory(entry.botId, entry.output).then(
      () => { setMemoryState('saved') },
      () => { setMemoryState('idle') },
    )
  }, [entry.botId, entry.output, onSaveMemory])

  return (
    <PanelCard style={styles.replyCard} data-room-reply={entry.seq} data-room-reply-chat={entry.chatId}>
      <div style={styles.replyHeader}>
        <ChatStateDot state={dotState} still />
        <span style={styles.replyAuthor} title={entry.authorName} data-room-reply-author="">{entry.authorName}</span>
        <MetaDot style={META_DOT_COMPACT_STYLE} />
        <span style={styles.replyCwd} title={entry.cwd} data-room-reply-cwd="">{shortenDisplayPath(entry.cwd)}</span>
        <span style={styles.replyStatus}>
          <span>{statusLabel}</span>
          {entry.durationMs !== undefined ? (
            <>
              <MetaDot style={META_DOT_INLINE_STYLE} />
              <span>{formatPanelDuration(t, entry.durationMs)}</span>
            </>
          ) : null}
          <MetaDot style={META_DOT_INLINE_STYLE} />
          <span title={formatTurnTimeTitle(t, { at: entry.at }, now)}>{formatTurnTime(t, { at: entry.at }, now)}</span>
        </span>
      </div>
      <div style={styles.replyBody} data-room-reply-body="">
        {entry.stopReason === 'error' && entry.output.trim() === '' ? (
          <p role="alert" style={styles.errorText}>{t('roomReplyError')}</p>
        ) : (
          <DetailMarkdown text={entry.output} variant="body" t={t} />
        )}
      </div>
      <div style={styles.replyFooter}>
        <div style={styles.replyProcessWrap}>
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={12} />}
            title={t(expanded ? 'roomHideProcess' : 'roomToggleProcess')}
            titleClassName={DISCLOSURE_TITLE_CLASS}
            open={expanded}
            expandable
            expandOnRowClick
            onToggle={() => { onToggleExpand(cardKey) }}
          >
            {/* HARD RUBRIC INVARIANT: ZERO TurnBlocks / tool rows mounted while collapsed! */}
            {expanded ? (
              <div style={styles.replyBlocksBox} data-room-expanded-process="">
                {fullState.status === 'loading' ? (
                  <p style={styles.noticeText}>{t('loadingFull')}</p>
                ) : fullState.status === 'error' ? (
                  <p role="alert" style={styles.errorText}>{t('roomLoadError')}</p>
                ) : blocks.length > 0 ? (
                  <TurnBlocks blocks={blocks} live={false} cwd={entry.cwd} t={t} />
                ) : (
                  <p style={styles.noticeText}>{t('noTurns')}</p>
                )}
              </div>
            ) : null}
          </DisclosureRow>
        </div>
        <div style={styles.replyActions}>
          {entry.botId !== undefined && onSaveMemory !== undefined && entry.output.trim() !== '' ? (
            <Button
              size="sm"
              variant="ghost"
              style={GHOST_LINK_STYLE}
              disabled={memoryState === 'saving' || memoryState === 'saved'}
              data-room-save-memory=""
              onClick={handleSaveMemory}
            >
              {t(memoryState === 'saved' ? 'workbenchBotSavedMemory' : 'workbenchBotSaveMemory')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            style={GHOST_LINK_STYLE}
            data-room-open-chat={entry.chatId}
            onClick={() => { onOpenChat(entry.chatId) }}
          >
            {t('roomOpenFullChat')}
          </Button>
        </div>
      </div>
    </PanelCard>
  )
})

/** Live running member card inside the Group Room; mounts TurnBlocks ONLY when expanded (max 1 in room). */
function GroupRunningMemberCard({
  member,
  now,
  tabVisible,
  expanded,
  onToggleExpand,
  onOpenChat,
  follow,
  t,
}: {
  readonly member: ResolvedRoomMember
  readonly now: number
  readonly tabVisible: boolean
  readonly expanded: boolean
  readonly onToggleExpand: (key: string) => void
  readonly onOpenChat: (chatId: string) => void
  readonly follow?: FollowTurn
  readonly t: PanelTranslate
}): ReactNode {
  const inFlight = member.chat.inFlight
  const cardKey = `live:${member.chatId}`
  const [frame, setFrame] = useState<Extract<LiveFrame, { kind: 'snapshot' }> | undefined>(undefined)

  // Only open a live watch stream while this card is actively expanded AND visible (D46/D100).
  useEffect(() => {
    if (!expanded || !tabVisible || follow === undefined || inFlight === undefined) {
      setFrame(undefined)
      return
    }
    return follow(member.chatId, inFlight.startedAt, view => {
      if (view.kind === 'snapshot') setFrame(view)
    })
  }, [expanded, follow, inFlight, member.chatId, tabVisible])

  if (inFlight === undefined) return null

  return (
    <PanelCard
      style={styles.replyCard}
      data-room-running-card={member.chatId}
      data-detail-offscreen={!tabVisible ? '' : undefined}
    >
      <div style={styles.replyHeader}>
        <ChatStateDot state="ongoing" still={!tabVisible} />
        <span style={styles.replyAuthor} title={member.name}>{member.name}</span>
        <MetaDot style={META_DOT_COMPACT_STYLE} />
        <span style={styles.replyCwd} title={member.cwd}>{shortenDisplayPath(member.cwd)}</span>
        <span style={styles.replyStatus}>
          <TextShimmer active={tabVisible}>{t('roomRunningStatus')}</TextShimmer>
          <MetaDot style={META_DOT_INLINE_STYLE} />
          <LiveElapsed startedAt={inFlight.startedAt} now={now} t={t} />
        </span>
      </div>
      <div style={styles.replyFooter}>
        <div style={styles.replyProcessWrap}>
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={12} />}
            title={t(expanded ? 'roomHideProcess' : 'roomToggleProcess')}
            titleClassName={DISCLOSURE_TITLE_CLASS}
            open={expanded}
            expandable
            expandOnRowClick
            onToggle={() => { onToggleExpand(cardKey) }}
          >
            {expanded ? (
              <div style={styles.replyBlocksBox} data-room-live-process="">
                {frame !== undefined && frame.blocks !== undefined && frame.blocks.length > 0 ? (
                  <TurnBlocks blocks={frame.blocks} live active={tabVisible} cwd={member.cwd} t={t} />
                ) : (
                  <p style={styles.noticeText}>{t('liveRunning')}</p>
                )}
              </div>
            ) : null}
          </DisclosureRow>
        </div>
        <div style={styles.replyActions}>
          <Button
            size="sm"
            variant="ghost"
            style={GHOST_LINK_STYLE}
            onClick={() => { onOpenChat(member.chatId) }}
          >
            {t('roomOpenFullChat')}
          </Button>
        </div>
      </div>
    </PanelCard>
  )
}

export interface GroupRoomViewProps {
  readonly group: PanelGroupRecord
  readonly source: GroupRoomSourceFace
  readonly chats: readonly PanelChat[]
  readonly bots: readonly PanelBotProfile[]
  readonly tabVisible: boolean
  readonly sourceFor: (chatId: string) => DetailSource
  readonly followTurn?: FollowTurn
  readonly onPostMessage: (groupId: string, text: string) => Promise<{
    readonly wokenChatIds: readonly string[]
    readonly skipped: readonly { readonly chatId: string; readonly reason: string }[]
  }>
  readonly onOpenChat: (chatId: string) => void
  readonly onOpenGroupSettings: () => void
  readonly onSaveMemory?: (botId: string, note: string) => Promise<void>
  readonly t: PanelTranslate
}

/** Single-stream Group Room view for a workbench Group (D100). */
export function GroupRoomView({
  group,
  source,
  chats,
  bots,
  tabVisible,
  sourceFor,
  followTurn,
  onPostMessage,
  onOpenChat,
  onOpenGroupSettings,
  onSaveMemory,
  t,
}: GroupRoomViewProps): ReactNode {
  // Unsubscribe when hidden/leaving room so polling stops immediately (D46).
  const subscribe = tabVisible ? source.subscribe : NOOP_SUBSCRIBE
  const snapshot = useSyncExternalStore(subscribe, source.getSnapshot)

  // Single expanded process card across the entire room -> guarantees at most 1 mounted TurnBlocks!
  const [expandedKey, setExpandedKey] = useState<string | undefined>(undefined)
  const toggleExpanded = useCallback((key: string) => {
    setExpandedKey(prev => (prev === key ? undefined : key))
  }, [])

  // Reset expanded card when switching groups.
  useEffect(() => {
    setExpandedKey(undefined)
  }, [group.id])

  const botsById = useMemo(() => new Map(bots.map(b => [b.id, b])), [bots])
  const chatsById = useMemo(() => new Map(chats.map(c => [c.chatId, c])), [chats])
  const activeGroup = snapshot.group ?? group

  const members = useMemo<readonly ResolvedRoomMember[]>(() => {
    const list: ResolvedRoomMember[] = []
    for (const m of activeGroup.members) {
      const chat = chatsById.get(m.chatId)
      if (chat === undefined) continue
      const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
      const name = bot?.name ?? chat.label ?? chat.title ?? chat.chatId
      list.push({
        chatId: chat.chatId,
        name,
        ...(chat.botId === undefined ? {} : { botId: chat.botId }),
        cwd: chat.cwd,
        ...(m.roleHint === undefined ? {} : { roleHint: m.roleHint }),
        ...(chat.backendDisplay === undefined ? {} : { backendDisplay: chat.backendDisplay }),
        chat,
      })
    }
    return list
  }, [activeGroup.members, botsById, chatsById])

  const runningMembers = useMemo(
    () => members.filter(m => m.chat.inFlight !== undefined),
    [members],
  )

  // Composer + `@` autocomplete state (IME-safe, Enter picks without submitting).
  const [draft, setDraft] = useState('')
  const [cursorPos, setCursorPos] = useState(0)
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [postError, setPostError] = useState<string | undefined>(undefined)
  const [skippedNotice, setSkippedNotice] = useState(false)
  const submittingRef = useRef(false)
  const composingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const activeQuery = useMemo(() => findActiveMentionQuery(draft, cursorPos), [cursorPos, draft])
  const mentionOpen = activeQuery !== undefined && mentionDismissedAt !== activeQuery.start && members.length > 0
  const filteredMembers = useMemo(() => {
    if (!mentionOpen || activeQuery === undefined) return []
    const q = activeQuery.query.trim().toLowerCase()
    if (q === '') return members
    return members.filter(m => m.name.toLowerCase().includes(q))
  }, [activeQuery, members, mentionOpen])

  useEffect(() => {
    setActiveMentionIndex(0)
  }, [activeQuery?.query, mentionOpen])

  const insertMention = useCallback((member: ResolvedRoomMember) => {
    if (activeQuery === undefined) return
    const before = draft.slice(0, activeQuery.start)
    const after = draft.slice(cursorPos)
    const inserted = `@${member.name} `
    const nextText = `${before}${inserted}${after}`
    const nextCursor = before.length + inserted.length
    setDraft(nextText)
    setCursorPos(nextCursor)
    setMentionDismissedAt(activeQuery.start)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextCursor, nextCursor)
      }
    })
  }, [activeQuery, cursorPos, draft])

  const appendMentionChip = useCallback((member: ResolvedRoomMember) => {
    const prefix = draft === '' || /\s$/.test(draft) ? '' : ' '
    const nextText = `${draft}${prefix}@${member.name} `
    setDraft(nextText)
    setCursorPos(nextText.length)
    setMentionDismissedAt(undefined)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextText.length, nextText.length)
      }
    })
  }, [draft])

  const detectedMentions = useMemo(() => detectMentionedMembers(draft, members), [draft, members])

  const submitPost = useCallback(async () => {
    if (submittingRef.current) return
    const trimmed = draft.trim()
    if (trimmed === '') return
    submittingRef.current = true
    setSubmitting(true)
    setPostError(undefined)
    setSkippedNotice(false)
    try {
      const res = await onPostMessage(activeGroup.id, trimmed)
      setDraft('')
      setCursorPos(0)
      setMentionDismissedAt(undefined)
      if (res.skipped.length > 0) setSkippedNotice(true)
      await source.refresh()
      requestAnimationFrame(() => {
        const el = scrollRef.current
        if (el !== null) el.scrollTop = el.scrollHeight
      })
    } catch {
      setPostError(t('roomPostError'))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [activeGroup.id, draft, onPostMessage, source, t])

  if (snapshot.status === 'gone') {
    return (
      <section style={styles.root} aria-label={group.name} data-group-room={group.id} data-group-room-gone="">
        <div style={styles.centered}>
          <p style={styles.centeredTitle}>{t('roomGoneTitle')}</p>
          <p style={styles.centeredBody}>{t('roomGoneBody')}</p>
        </div>
      </section>
    )
  }

  const now = snapshot.fetchedAt ?? Date.now()
  const canSubmit = !submitting && draft.trim() !== ''

  return (
    <section
      style={styles.root}
      aria-label={activeGroup.name}
      data-group-room={activeGroup.id}
      data-detail-offscreen={!tabVisible ? '' : undefined}
    >
      <MarkdownCompactStyle />
      <header style={styles.headerBar}>
        <div style={styles.headerRow}>
          <div style={styles.titleGroup}>
            <h2 style={styles.heading} title={activeGroup.name} data-room-title="">{activeGroup.name}</h2>
            <Tag tone="neutral">{t('roomHeaderMembers', { count: members.length })}</Tag>
          </div>
          <div style={styles.headerActions}>
            <Button
              size="sm"
              variant="ghost"
              style={GHOST_LINK_STYLE}
              aria-label={t('workbenchGroupAddMemberAria')}
              data-room-add-member=""
              onClick={onOpenGroupSettings}
            >
              {t('workbenchGroupAddMember')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<IconSettingsOutlineRegular size={14} />}
              aria-label={t('workbenchGroupSettingsAria')}
              title={t('workbenchGroupSettings')}
              data-room-settings=""
              onClick={onOpenGroupSettings}
            />
          </div>
        </div>
        {activeGroup.defaultCwd !== undefined ? (
          <p style={styles.metaRow} title={activeGroup.defaultCwd}>
            <span>{t('workbenchWorkspaceHeading')}</span>
            <MetaDot style={META_DOT_INLINE_STYLE} />
            <span data-room-default-cwd="">{shortenDisplayPath(activeGroup.defaultCwd)}</span>
          </p>
        ) : null}
        {members.length > 0 ? (
          <div style={styles.memberStrip} data-room-members="">
            {members.map(member => (
              <Fragment key={member.chatId}>
                <Pill
                  onClick={() => { appendMentionChip(member) }}
                  title={`${member.name} (${member.cwd})`}
                  data-room-member-pill={member.chatId}
                >
                  <span style={styles.memberPillInner}>
                    <ChatStateDot state={member.chat.inFlight !== undefined ? 'ongoing' : member.chat.active ? 'done' : 'idle'} still />
                    <span style={styles.memberPillName}>{member.name}</span>
                    <MetaDot style={META_DOT_COMPACT_STYLE} />
                    <span style={styles.memberPillCwd}>{shortenDisplayPath(member.cwd)}</span>
                  </span>
                </Pill>
                {member.chat.groupContextUnavailable === true ? (
                  <Tag tone="warning">
                    <span title={t('roomCodexNoticeTitle')} data-room-codex-notice={member.chatId}>
                      {t('roomCodexNotice')}
                    </span>
                  </Tag>
                ) : null}
              </Fragment>
            ))}
          </div>
        ) : null}
      </header>

      <div ref={scrollRef} style={styles.scrollBody} data-room-scroll="">
        {snapshot.status === 'error' ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }} role="alert" data-room-load-error="">
            <p style={styles.errorText}>{t('roomLoadError')}</p>
            <Button size="sm" variant="outline" onClick={() => { void source.refresh() }}>{t('directChatRetry')}</Button>
          </div>
        ) : null}

        {snapshot.status === 'loading' && snapshot.entries.length === 0 ? (
          <div style={styles.centered} data-room-loading="">
            <p style={styles.noticeText}>{t('loading')}</p>
          </div>
        ) : snapshot.entries.length === 0 && runningMembers.length === 0 ? (
          <div style={styles.centered} data-room-empty="">
            <p style={styles.centeredTitle}>{t('roomEmptyTitle')}</p>
            <p style={styles.centeredBody}>
              {members.length === 0 ? t('roomEmptyNoMembers') : t('roomEmptyBody')}
            </p>
            {members.length === 0 ? (
              <Button size="sm" variant="outline" onClick={onOpenGroupSettings}>
                {t('workbenchGroupAddMember')}
              </Button>
            ) : (
              <div style={styles.memberStrip}>
                {members.map(member => (
                  <Pill key={member.chatId} onClick={() => { appendMentionChip(member) }}>
                    @{member.name}
                  </Pill>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div style={styles.streamList} data-room-stream="">
            {snapshot.entries.map(entry => (
              entry.kind === 'post' ? (
                <GroupUserPostCard key={`post:${entry.seq}`} entry={entry} now={now} t={t} />
              ) : (
                <GroupReplyCard
                  key={`reply:${entry.seq}`}
                  entry={entry}
                  now={now}
                  expanded={expandedKey === `reply:${entry.seq}`}
                  onToggleExpand={toggleExpanded}
                  onOpenChat={onOpenChat}
                  onSaveMemory={onSaveMemory}
                  sourceFor={sourceFor}
                  t={t}
                />
              )
            ))}
            {runningMembers.map(member => (
              <GroupRunningMemberCard
                key={`live:${member.chatId}`}
                member={member}
                now={now}
                tabVisible={tabVisible}
                expanded={expandedKey === `live:${member.chatId}`}
                onToggleExpand={toggleExpanded}
                onOpenChat={onOpenChat}
                follow={tabVisible ? followTurn : undefined}
                t={t}
              />
            ))}
          </div>
        )}
      </div>

      <div style={styles.composerDock} data-room-composer="">
        {mentionOpen ? (
          <div
            role="listbox"
            aria-label={t('roomMentionListAria')}
            style={styles.mentionPopover}
            data-room-mention-popover=""
          >
            {filteredMembers.length === 0 ? (
              <p style={{ ...styles.noticeText, padding: '6px 10px' }}>{t('roomMentionNoMatch')}</p>
            ) : (
              filteredMembers.map((member, index) => {
                const isSelected = index === activeMentionIndex
                return (
                  <button
                    key={member.chatId}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-mention-option={member.chatId}
                    style={{ ...styles.mentionOption, ...(isSelected ? styles.mentionOptionActive : {}) }}
                    onMouseDown={e => {
                      e.preventDefault()
                      insertMention(member)
                    }}
                  >
                    <span style={styles.mentionOptionName}>@{member.name}</span>
                    <span style={styles.mentionOptionCwd}>{shortenDisplayPath(member.cwd)}</span>
                  </button>
                )
              })
            )}
          </div>
        ) : null}

        {postError !== undefined ? <p role="alert" style={styles.errorText} data-room-post-error="">{postError}</p> : null}
        {skippedNotice ? <p role="status" style={styles.composerHint}>{t('roomSkippedBusy')}</p> : null}

        <div style={styles.composerBox}>
          <textarea
            ref={textareaRef}
            style={styles.composerInput}
            rows={2}
            value={draft}
            disabled={submitting}
            placeholder={t('roomComposerPlaceholder')}
            aria-label={t('roomComposerAria')}
            aria-autocomplete="list"
            aria-expanded={mentionOpen}
            data-room-input=""
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
            onChange={e => {
              setDraft(e.target.value)
              setCursorPos(e.target.selectionStart ?? e.target.value.length)
              if (postError !== undefined) setPostError(undefined)
              if (skippedNotice) setSkippedNotice(false)
            }}
            onClick={e => {
              setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)
            }}
            onKeyUp={e => {
              setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)
            }}
            onKeyDown={e => {
              const composing = composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229
              if (composing) return
              if (mentionOpen && filteredMembers.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setActiveMentionIndex(prev => (prev + 1) % filteredMembers.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setActiveMentionIndex(prev => (prev - 1 + filteredMembers.length) % filteredMembers.length)
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  const chosen = filteredMembers[activeMentionIndex] ?? filteredMembers[0]
                  if (chosen !== undefined) insertMention(chosen)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  if (activeQuery !== undefined) setMentionDismissedAt(activeQuery.start)
                  return
                }
              }
              if (e.key === 'Escape' && mentionOpen && activeQuery !== undefined) {
                e.preventDefault()
                setMentionDismissedAt(activeQuery.start)
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submitPost()
              }
            }}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!canSubmit}
            data-room-send=""
            onClick={() => { void submitPost() }}
          >
            {t('roomComposerSend')}
          </Button>
        </div>

        <div style={styles.composerHintRow}>
          <p style={styles.composerHint} data-room-wake-hint="">
            {detectedMentions.length > 0 ? (
              <>
                <span>{t('roomComposerWillWake', { names: '' })}</span>
                {detectedMentions.map((m, idx) => (
                  <Fragment key={m.chatId}>
                    {idx > 0 && <MetaDot style={META_DOT_INLINE_STYLE} />}
                    <span>@{m.name}</span>
                  </Fragment>
                ))}
              </>
            ) : (
              t('roomComposerMemoHint')
            )}
          </p>
        </div>
      </div>
    </section>
  )
}
