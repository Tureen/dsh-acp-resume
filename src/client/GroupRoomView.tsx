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

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { DetailMarkdown } from './detail-markdown.tsx'
import { AcpMarkdownLinks, resolveChatFilePath, type OpenWorkspacePathFn, type WorkbenchFilePreviewRequest } from './markdown-links.tsx'
import { RoomActivityChips, SharedDomainPanel, type SharedDomainHighlight } from './SharedDomainPanel.tsx'
import { chatDotState, ChatStateDot, LiveElapsed } from './ChatsPanel.tsx'
import {
  CONVERSATION_BODY_TYPOGRAPHY,
  ConversationTurnHeader,
  ConversationUserRow,
  JumpToBottomButton,
  READING_COLUMN_STYLE,
  useContinuousChatScroll,
  VirtualizedFlowList,
} from './conversation-flow.tsx'
import { extractReplyFileLinks, extractReplySummary, extractUserPostPreview, type ReplyDeliverableFile } from './room-reply-card.ts'
import { groupDraftKey, readComposerDraft, writeComposerDraft } from './draft-storage.ts'
import type { FollowTurn } from './live-source.ts'
import type { LiveFrame } from '../live-buffer.ts'
import { resolveImplicitGroupReplyTarget } from '../group-reply-target.ts'
import { parseRoomMentions } from '../room-mentions.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  FileTypeIcon,
  FONT_SIZE_BODY,
  FONT_SIZE_HEADING,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
  IconSettingsOutlineRegular,
  IconStopFillRegular,
  META_DOT_COMPACT_STYLE,
  META_DOT_INLINE_STYLE,
  MarkdownCompactStyle,
  Menu,
  MenuSurface,
  MetaDot,
  Pill,
  ReplyGlyph,
  SECONDARY_INLINE_TEXT_STYLE,
  Tag,
  TextShimmer,
  type MenuEntry,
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

const STOP_ICON = <IconStopFillRegular size={11} />
const REPLY_ICON = <ReplyGlyph size={12} />
const MORE_ICON = <IconEllipsisOutlineRegular size={13} />
const CHEVRON_DOWN_ICON = <IconChevronDownOutlineRegular size={11} />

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

const LIVE_MENTION_PREVIEW_MAX_CHARS = 4_000
const LIVE_MENTION_DEBOUNCE_THRESHOLD_CHARS = 256
const LIVE_MENTION_DEBOUNCE_MS = 150

/** Client-side pure mention preview sharing the exact backend masking & matching engine (`src/room-mentions.ts`). */
export function analyzeMentionPreview(
  text: string,
  members: readonly ResolvedRoomMember[],
): { readonly targets: readonly ResolvedRoomMember[]; readonly unknownLeadingMention?: string } {
  if (text === '' || members.length === 0) return { targets: [] }
  const parsed = parseRoomMentions(text, members.map(m => ({ chatId: m.chatId, name: m.name, ...(m.botId === undefined ? {} : { botId: m.botId }) })))
  const byId = new Map(members.map(m => [m.chatId, m]))
  const targets: ResolvedRoomMember[] = []
  for (const id of parsed.chatIds) {
    const member = byId.get(id)
    if (member !== undefined) targets.push(member)
  }
  return parsed.unknownLeadingMention === undefined
    ? { targets }
    : { targets, unknownLeadingMention: parsed.unknownLeadingMention }
}

/** Back-compat helper returning matched members only. */
export function detectMentionedMembers(text: string, members: readonly ResolvedRoomMember[]): readonly ResolvedRoomMember[] {
  return analyzeMentionPreview(text, members).targets
}

/**
 * Strip the trailing final answer `text` block(s) already rendered in the reply card body
 * so expanding "Show process" never duplicates the main reply (D100 UI review P0-1).
 */
export function extractProcessBlocks(blocks: readonly ViewBlock[], hasMainOutput: boolean): readonly ViewBlock[] {
  if (!hasMainOutput || blocks.length === 0) return blocks
  let end = blocks.length
  while (end > 0 && blocks[end - 1]?.kind === 'text') {
    end -= 1
  }
  return end === blocks.length ? blocks : blocks.slice(0, end)
}

/** Single-line live activity summary for a running Bot card in the room stream (D100 D). */
export function summarizeLiveActivity(blocks: readonly ViewBlock[] | undefined, t: PanelTranslate): string {
  if (blocks === undefined || blocks.length === 0) return t('roomRunningStatus')
  const firstLineOf = (text: string): string => {
    const line = text.split('\n').map(s => s.trim()).find(s => s !== '') ?? ''
    return line.length > 72 ? `${line.slice(0, 72)}…` : line
  }
  // Prefer an actively running tool, then latest tool/thought/text at the tail.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!
    if (block.kind === 'tool' && (block.status === 'in_progress' || block.status === 'pending')) {
      const title = block.title?.trim()
      if (title) return title.length > 72 ? `${title.slice(0, 72)}…` : title
      return t('roomRunningStatus')
    }
  }
  const tail = blocks[blocks.length - 1]!
  if (tail.kind === 'tool') {
    const title = tail.title?.trim()
    return title ? (title.length > 72 ? `${title.slice(0, 72)}…` : title) : t('roomRunningStatus')
  }
  if (tail.kind === 'thought') {
    const snippet = firstLineOf(tail.text)
    return snippet !== '' ? `${t('roomProcessThinking')} ${snippet}` : t('roomProcessThinking')
  }
  if (tail.kind === 'text') {
    const snippet = firstLineOf(tail.text)
    return snippet !== '' ? `${t('roomProcessReplying')} ${snippet}` : t('roomProcessReplying')
  }
  return t('roomRunningStatus')
}

/** Codepoint-safe display truncation for long Bot names inside compact badges, placeholders, and error banners (D100 #8). */
export function shortDisplayName(name: string, maxChars = 12): string {
  const chars = Array.from(name.trim())
  if (chars.length <= maxChars) return chars.join('')
  return `${chars.slice(0, maxChars).join('')}…`
}

/** Consistent short workspace basename shared across reply, running, connecting cards and header pills. */
function shortRepoName(cwd: string): string {
  return cwd.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || shortenDisplayPath(cwd)
}

/** D31-safe error copy mapping for Group Room posting/retry failures (preserves draft, never echoes raw errors). */
export function mapRoomPostError(error: unknown, t: PanelTranslate): string {
  if (typeof error === 'object' && error !== null) {
    const code = Reflect.get(error, 'code')
    if (code === 'acp-resume/post-too-long') return t('roomPostTooLong')
    if (code === 'acp-resume/chat-busy') return t('roomRetryBusy')
    const details = Reflect.get(error, 'details') as Record<string, unknown> | undefined
    if (code === 'acp-resume/unknown-mention') {
      const mention = typeof details?.['mention'] === 'string' && details['mention'] !== '' ? details['mention'] : ''
      return mention !== '' ? t('roomUnknownMentionError', { mention: shortDisplayName(mention, 24) }) : t('roomPostError')
    }
    if (code === 'acp-resume/group-revision-mismatch') {
      return t('roomRevisionMismatchError')
    }
    if (code === 'acp-resume/host-unavailable' && details !== undefined) {
      const reason = typeof details['reason'] === 'string' ? details['reason'] : ''
      const rawName = typeof details['hostName'] === 'string' && details['hostName'] !== '' ? details['hostName'] : 'Bot'
      const name = shortDisplayName(rawName, 12)
      switch (reason) {
        case 'missing': return t('roomHostMissing')
        case 'deleted': return t('roomHostDeleted')
        case 'removed': return t('roomHostRemoved', { name })
        case 'busy': return t('roomHostBusy', { name })
        case 'backend-missing': return t('roomHostBackendMissing', { name })
        case 'backend-login': return t('roomHostBackendLogin', { name })
        case 'backend-timeout': return t('roomHostBackendTimeout', { name })
        case 'backend-unready': return t('roomHostBackendUnready', { name })
        default: return t('roomPostError')
      }
    }
  }
  return t('roomPostError')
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
  roomBodySplit: {
    display: 'flex',
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
  },
  roomMainCol: {
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
  },
  headerBar: {
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '10px 16px 8px',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    minWidth: 0,
    boxSizing: 'border-box',
  },
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 28,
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
    fontSize: FONT_SIZE_HEADING,
    fontWeight: 600,
    lineHeight: '22px',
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
  memberChipGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    minWidth: 0,
    flexWrap: 'nowrap',
  },
  memberPillInner: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: 280,
    minWidth: 0,
  },
  memberPillElapsed: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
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
  memberStripMore: {
    flex: 'none',
    padding: '0 6px',
    height: 22,
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 999,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  scrollFrame: {
    position: 'relative',
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
  },
  scrollBody: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto',
    overflowX: 'clip',
    overscrollBehaviorY: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: '14px 16px 18px',
    boxSizing: 'border-box',
  },
  streamList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 20,
    minWidth: 0,
  },
  mentionChip: {
    display: 'inline',
    padding: '0 4px',
    borderRadius: 4,
    background: 'var(--dsw-alias-state-business-tertiary, var(--dsw-alias-interactive-bg-hover))',
    color: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-link, var(--dsw-alias-label-primary)))',
    fontWeight: 400,
  },
  replyRow: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '2px 2px 12px 10px',
    borderLeftWidth: 2,
    borderLeftStyle: 'solid',
    borderLeftColor: 'var(--dsw-alias-border-l2)',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    overflow: 'clip',
  },
  replyRowExpanded: {
    borderLeftColor: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-border-l3))',
  },
  replyRowError: {
    borderLeftColor: 'var(--dsw-alias-state-error-primary)',
  },
  replyStickyHeader: {
    display: 'block',
  },
  floatingCollapseBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 6,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 16px',
    background: 'var(--dsw-alias-bg-base)',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    boxShadow: 'var(--dsw-elevation-panel)',
    minWidth: 0,
  },
  floatingCollapseInner: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  floatingCollapseLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    overflow: 'hidden',
  },
  replySummary: {
    margin: 0,
    ...CONVERSATION_BODY_TYPOGRAPHY,
    lineHeight: 'calc(22px + var(--dsh-content-font-delta, 0px))',
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    overflowWrap: 'anywhere',
    cursor: 'pointer',
  },
  replySummaryStatic: {
    cursor: 'default',
  },
  deliverablesRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    minHeight: 22,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  deliverableTrigger: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 22,
    padding: '0 6px',
    border: 'none',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    font: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    cursor: 'pointer',
    maxWidth: 320,
    minWidth: 0,
  },
  deliverableLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  replyFooterBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
    minWidth: 0,
  },
  replyIconBtn: {
    height: 22,
    minWidth: 22,
    padding: '0 4px',
    flex: 'none',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  replyPickerTrigger: {
    maxWidth: 240,
    height: 24,
    padding: '0 8px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-secondary)',
    minWidth: 0,
  },
  replyPickerTriggerWarning: {
    color: 'var(--dsw-alias-state-error-primary)',
  },
  replyPickerLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  replyPickerItemRow: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
    maxWidth: 260,
    minWidth: 0,
  },
  replyPickerItemName: {
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  composerToolbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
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
    fontSize: FONT_SIZE_SMALL,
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
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  replyBody: {
    ...READING_COLUMN_STYLE,
    fontSize: FONT_SIZE_BODY,
    overflowWrap: 'anywhere',
  },
  replyBlocksBox: {
    ...READING_COLUMN_STYLE,
    paddingTop: 4,
    overflow: 'hidden',
  },
  liveSummaryRow: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-label-secondary)',
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
  },
  liveSummaryInner: {
    display: 'block',
    flex: '1 1 auto',
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  externalRunningBanner: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '8px 12px',
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1))',
    minWidth: 0,
  },
  externalRunningLead: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flex: '1 1 auto',
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-secondary)',
  },
  externalRunningText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  replyErrorRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    minWidth: 0,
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
    minHeight: 40,
    maxHeight: 176,
    overflowY: 'auto',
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
  statusNotice: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-secondary)',
    minWidth: 0,
  },
} satisfies Record<string, CSSProperties>

const GROUP_USER_FOLD_LINES = 3
const GROUP_USER_FOLD_CHARS = 160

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
  const recipients = useMemo<readonly string[]>(() => {
    if (entry.mentionNames !== undefined && entry.mentionNames.length > 0) return entry.mentionNames
    return entry.mentions
  }, [entry.mentionNames, entry.mentions])
  const isSteer = entry.steered === true
  const hasTags = recipients.length > 0 || isSteer || isMemo
  const firstLine = useMemo(
    () => extractUserPostPreview(entry.text, recipients),
    [entry.text, recipients],
  )
  return (
    <ConversationUserRow
      rawText={entry.text}
      collapsibleLongText
      collapseLines={GROUP_USER_FOLD_LINES}
      collapseChars={GROUP_USER_FOLD_CHARS}
      collapsedPreview={firstLine}
      alwaysShowFooter={hasTags}
      dataAttributes={{
        'data-room-post': String(entry.seq),
        'data-room-memo': isMemo ? '' : undefined,
        'data-room-steered': isSteer ? '' : undefined,
      }}
      footer={(
        <>
          {recipients.length > 0 ? (
            <Tag tone="info">
              <span
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                title={recipients.join(', ')}
                data-room-target-badge=""
                data-room-host-badge={entry.routedToHost === true ? '' : undefined}
                data-room-last-replier-badge={entry.routedToLastReplier === true ? '' : undefined}
              >
                <span>{'→ '}</span>
                {recipients.map((name, idx) => (
                  <span key={`${name}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {idx > 0 ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
                    <span>{shortDisplayName(name)}</span>
                  </span>
                ))}
              </span>
            </Tag>
          ) : isMemo ? (
            <Tag tone="neutral"><span data-room-memo-badge="">{t('roomMemoBadge')}</span></Tag>
          ) : null}
          {isSteer ? (
            <>
              {recipients.length > 0 || isMemo ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
              <Tag tone="info"><span data-room-steer-badge="">{t('roomSteerBadge')}</span></Tag>
            </>
          ) : null}
          {hasTags ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
          <span title={formatTurnTimeTitle(t, { at: entry.at }, now)}>
            {formatTurnTime(t, { at: entry.at }, now)}
          </span>
        </>
      )}
      t={t}
    >
      {entry.text}
    </ConversationUserRow>
  )
})

function failureTagFor(error: string | undefined, t: PanelTranslate): { readonly tone: 'warning' | 'danger'; readonly label: string } {
  if (error === 'auth-required') return { tone: 'warning', label: t('roomFailureAuth') }
  if (error === 'quota') return { tone: 'warning', label: t('roomFailureQuota') }
  if (error === 'upstream-unavailable') return { tone: 'warning', label: t('roomFailureUpstream') }
  return { tone: 'danger', label: t('roomFailureGeneric') }
}

function authGuideForBackend(backendDisplay: string | undefined, t: PanelTranslate): string {
  const name = backendDisplay?.trim() || 'CLI'
  const lower = name.toLowerCase()
  if (lower.includes('kiro')) return t('roomReplyAuthGuideKiro', { backend: name })
  if (lower.includes('agy') || lower.includes('antigravity')) return t('roomReplyAuthGuideAgy', { backend: name })
  return t('roomReplyAuthGuideGeneric', { backend: name })
}

function ReplyOverflowMenu({
  chatId,
  onOpenChat,
  t,
}: {
  readonly chatId: string
  readonly onOpenChat: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const items = useMemo<readonly MenuEntry[]>(
    () => [{ id: 'open-chat', label: t('roomOpenFullChat') }],
    [t],
  )
  const handleSelect = useCallback((id: string) => {
    setOpen(false)
    if (id === 'open-chat') onOpenChat()
  }, [onOpenChat])
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      portal
      autoFocus
      items={items}
      onSelect={handleSelect}
      anchor={(
        <Button
          size="sm"
          variant="ghost"
          tabIndex={-1}
          style={styles.replyIconBtn}
          aria-label={t('roomReplyMoreActionsAria')}
          title={t('roomReplyMoreActionsAria')}
          aria-haspopup="menu"
          aria-expanded={open}
          data-room-reply-more={chatId}
          onClick={() => { setOpen(v => !v) }}
        >
          {MORE_ICON}
        </Button>
      )}
    />
  )
}

function ReplyDeliverablesFiles({
  chatId,
  cwd,
  files,
  onPreviewFile,
  onOpenWorkspacePath,
  t,
}: {
  readonly chatId: string
  readonly cwd: string
  readonly files: readonly ReplyDeliverableFile[]
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const openFile = useCallback((file: ReplyDeliverableFile) => {
    const resolved = resolveChatFilePath(cwd, file.path)
    if (onPreviewFile !== undefined) {
      onPreviewFile({ chatId, path: resolved.absPath, ...(resolved.line === undefined ? {} : { line: resolved.line }) })
    } else if (onOpenWorkspacePath !== undefined) {
      void onOpenWorkspacePath({ path: resolved.absPath, action: 'reveal' })
    }
  }, [chatId, cwd, onOpenWorkspacePath, onPreviewFile])

  const menuItems = useMemo<readonly MenuEntry[]>(
    () => files.map((file, idx) => ({ id: `file:${idx}`, label: file.label })),
    [files],
  )
  const handleSelect = useCallback((id: string) => {
    setMenuOpen(false)
    if (!id.startsWith('file:')) return
    const idx = Number(id.slice('file:'.length))
    const chosen = files[idx]
    if (chosen !== undefined) openFile(chosen)
  }, [files, openFile])

  if (files.length === 0) return null
  const first = files[0]!
  if (files.length === 1) {
    return (
      <button
        type="button"
        style={styles.deliverableTrigger}
        title={first.path}
        data-room-deliverable-file={first.path}
        onClick={e => {
          e.stopPropagation()
          openFile(first)
        }}
      >
        <FileTypeIcon path={first.path} size={13} />
        <span style={styles.deliverableLabel}>{first.label}</span>
      </button>
    )
  }
  return (
    <Menu
      open={menuOpen}
      onClose={() => { setMenuOpen(false) }}
      portal
      autoFocus
      items={menuItems}
      onSelect={handleSelect}
      anchor={(
        <button
          type="button"
          style={styles.deliverableTrigger}
          aria-label={t('roomDeliverablesMenuAria')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={files.map(f => f.path).join('\n')}
          data-room-deliverable-menu={chatId}
          onClick={e => {
            e.stopPropagation()
            setMenuOpen(v => !v)
          }}
        >
          <FileTypeIcon path={first.path} size={13} />
          <span style={styles.deliverableLabel}>{first.label}</span>
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span>{t('roomDeliverableFilesCount', { count: files.length })}</span>
          {CHEVRON_DOWN_ICON}
        </button>
      )}
    />
  )
}

const GroupReplyCard = memo(function GroupReplyCard({
  entry,
  now,
  expanded,
  defaultExpandProcess = false,
  memberInFlight,
  authorDeleted,
  supersededByRetry,
  backendDisplay,
  onToggleExpand,
  onOpenChat,
  onQuickReply,
  onRetry,
  onSelectActivity,
  onPreviewFile,
  onOpenWorkspacePath,
  sourceFor,
  t,
}: {
  readonly entry: PanelGroupReplyPost
  readonly now: number
  readonly expanded: boolean
  readonly defaultExpandProcess?: boolean
  readonly memberInFlight: boolean
  readonly authorDeleted?: boolean
  readonly supersededByRetry?: boolean
  readonly backendDisplay?: string
  readonly onToggleExpand: (key: string, opts?: { readonly openProcess?: boolean }) => void
  readonly onOpenChat: (chatId: string) => void
  readonly onQuickReply: (botId: string | undefined, chatId: string, fallbackName: string) => void
  readonly onRetry?: (entry: PanelGroupReplyPost) => void
  readonly onSelectActivity?: (target: { readonly kind: 'task' | 'board'; readonly id: string }) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly sourceFor: (chatId: string) => DetailSource
  readonly t: PanelTranslate
}): ReactNode {
  const cardKey = `reply:${entry.seq}`
  const processTriggerRef = useRef<HTMLButtonElement>(null)
  const [fullState, setFullState] = useState<
    | { readonly status: 'idle' | 'loading' | 'error' }
    | { readonly status: 'ready'; readonly entry: FullEntry }
  >({ status: 'idle' })

  // Load full turn blocks ONLY when the user expands this specific reply card (D47/D58/D100/D103).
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

  // DESIGN-SYSTEM §八.2 + F12: completed turns & superseded retried errors stay quiet (no dot noise); only active error/aborted show a StateDot.
  const isSupersededError = entry.stopReason === 'error' && supersededByRetry === true
  const isActiveError = entry.stopReason === 'error' && !isSupersededError
  const dotState = isSupersededError ? undefined : entry.stopReason === 'error' ? 'error' : entry.stopReason === 'aborted' ? 'warning' : undefined
  const statusLabel = isSupersededError
    ? t('roomReplyRetried')
    : entry.stopReason === 'error'
      ? t('stopError')
      : entry.stopReason === 'aborted'
        ? t('stopAborted')
        : t('stopCompleted')

  const rawBlocks: readonly ViewBlock[] = fullState.status === 'ready' && fullState.entry.kind === 'turn' && fullState.entry.blocks !== undefined
    ? fullState.entry.blocks
    : []
  const hasMainOutput = entry.output.trim() !== ''
  const { summary, hasMore, totalChars } = useMemo(() => extractReplySummary(entry.output), [entry.output])
  const deliverableFiles = useMemo(() => extractReplyFileLinks(entry.output), [entry.output])
  const hasActivities = (entry.activities?.length ?? 0) > 0
  const hasDeliverablesBar = deliverableFiles.length > 0 || hasActivities
  // P0-1: Strip trailing final text block already displayed below so expanded process never duplicates the answer.
  const processBlocks = useMemo(
    () => extractProcessBlocks(rawBlocks, hasMainOutput),
    [hasMainOutput, rawBlocks],
  )

  const handleToggleProcess = useCallback(() => { onToggleExpand(cardKey, { openProcess: true }) }, [cardKey, onToggleExpand])
  const handleExpandFull = useCallback(() => { onToggleExpand(cardKey, { openProcess: false }) }, [cardKey, onToggleExpand])
  const handleSummaryClick = useCallback(() => {
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim() !== '') return
    onToggleExpand(cardKey, { openProcess: false })
  }, [cardKey, onToggleExpand])
  const handleProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !expanded) return
    e.preventDefault()
    e.stopPropagation()
    onToggleExpand(cardKey)
    requestAnimationFrame(() => {
      processTriggerRef.current?.focus()
    })
  }, [cardKey, expanded, onToggleExpand])
  const handleCollapseBtn = useCallback(() => {
    onToggleExpand(cardKey)
    requestAnimationFrame(() => {
      processTriggerRef.current?.focus()
    })
  }, [cardKey, onToggleExpand])
  const handleOpenChat = useCallback(() => { onOpenChat(entry.chatId) }, [entry.chatId, onOpenChat])
  const handleQuickReply = useCallback(() => {
    onQuickReply(entry.botId, entry.chatId, entry.authorName)
  }, [entry.authorName, entry.botId, entry.chatId, onQuickReply])
  const handleRetry = useCallback(() => { onRetry?.(entry) }, [entry, onRetry])

  const errTag = isActiveError ? failureTagFor(entry.error, t) : undefined
  const shortRepo = shortRepoName(entry.cwd)
  const turnTimeTooltip = entry.at !== undefined
    ? `${entry.turnSeq > 0 ? `#${entry.turnSeq} ` : ''}${formatTurnTimeTitle(t, { at: entry.at }, now)}`
    : (entry.turnSeq > 0 ? `#${entry.turnSeq}` : undefined)

  const processLabel = (
    <span style={styles.replyStatus} title={turnTimeTooltip}>
      {errTag !== undefined ? <Tag tone={errTag.tone}>{errTag.label}</Tag> : <span>{statusLabel}</span>}
      {entry.durationMs !== undefined ? (
        <>
          <MetaDot style={META_DOT_INLINE_STYLE} />
          <span>{formatPanelDuration(t, entry.durationMs)}</span>
        </>
      ) : null}
    </span>
  )

  const rowStyle: CSSProperties = {
    ...styles.replyRow,
    ...(expanded ? styles.replyRowExpanded : {}),
    ...(isActiveError ? styles.replyRowError : {}),
    ...(isSupersededError || authorDeleted ? { opacity: 0.65 } : {}),
  }

  const headerNode = (
    <ConversationTurnHeader
      dotState={dotState}
      stillDot
      alwaysShowActions={expanded}
      lead={(
        <>
          <span style={styles.replyAuthor} title={entry.authorName} data-room-reply-author="">{entry.authorName}</span>
          {authorDeleted ? <Tag tone="neutral">{t('roomAuthorDeleted')}</Tag> : null}
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span style={styles.replyCwd} title={entry.cwd} data-room-reply-cwd="">{shortRepo}</span>
        </>
      )}
      processLabel={processLabel}
      processExpanded={expanded}
      processTriggerRef={processTriggerRef}
      onToggleProcess={handleToggleProcess}
      onProcessKeyDown={handleProcessEsc}
      actions={(
        <>
          {expanded ? (
            <Button
              size="sm"
              variant="ghost"
              style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 6px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
              data-room-sticky-collapse=""
              onClick={handleCollapseBtn}
            >
              {t('roomCollapseFull')}
            </Button>
          ) : null}
          {!authorDeleted ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                tabIndex={-1}
                style={styles.replyIconBtn}
                aria-label={t('roomReplyMemberAria', { name: entry.authorName })}
                title={t('roomReplyMemberAria', { name: entry.authorName })}
                data-room-quick-reply={entry.chatId}
                onClick={handleQuickReply}
              >
                {REPLY_ICON}
              </Button>
              <ReplyOverflowMenu chatId={entry.chatId} onOpenChat={handleOpenChat} t={t} />
            </>
          ) : null}
        </>
      )}
      t={t}
    />
  )

  return (
    <article
      className="acp-turn-row"
      style={rowStyle}
      data-room-reply={entry.seq}
      data-room-reply-chat={entry.chatId}
      data-room-reply-turn={entry.turnSeq > 0 ? entry.turnSeq : undefined}
      data-room-reply-expanded={expanded ? '' : undefined}
      data-room-reply-superseded={isSupersededError ? '' : undefined}
      onKeyDown={expanded ? handleProcessEsc : undefined}
    >
      <div style={expanded ? styles.replyStickyHeader : undefined} data-room-sticky-header={expanded ? '' : undefined}>
        {headerNode}
      </div>
      {/* HARD RUBRIC INVARIANT: ZERO TurnBlocks / tool rows mounted while collapsed; at most 1 card expanded across the whole room (D100/D103). */}
      {expanded ? (
        <>
          <div style={styles.replyBlocksBox} data-room-expanded-process="" data-room-reading-col="" tabIndex={-1}>
            {fullState.status === 'loading' ? (
              <p style={styles.noticeText}>{t('loadingFull')}</p>
            ) : fullState.status === 'error' ? (
              <p role="alert" style={styles.errorText}>{t('roomLoadError')}</p>
            ) : processBlocks.length > 0 ? (
              <TurnBlocks
                blocks={processBlocks}
                live={false}
                cwd={entry.cwd}
                defaultExpandProcess={defaultExpandProcess}
                t={t}
              />
            ) : null}
          </div>
          <div style={styles.replyBody} data-room-reply-body="" data-room-reply-full="" data-room-reading-col="">
            {hasMainOutput ? (
              <AcpMarkdownLinks
                cwd={entry.cwd}
                chatId={entry.chatId}
                onPreviewFile={onPreviewFile}
                onOpenWorkspacePath={onOpenWorkspacePath}
                t={t}
              >
                <DetailMarkdown text={entry.output} variant="body" t={t} />
              </AcpMarkdownLinks>
            ) : entry.stopReason === 'completed' ? (
              <p style={styles.noticeText} data-room-empty-reply="">{t('roomReplyEmptyText')}</p>
            ) : entry.stopReason === 'aborted' ? (
              <p style={styles.noticeText} data-room-aborted-reply="">{t('roomReplyAborted')}</p>
            ) : null}
          </div>
        </>
      ) : (
        <div style={styles.replyBody} data-room-reply-body="" data-room-reading-col="">
          {hasMainOutput ? (
            <p
              style={hasMore ? styles.replySummary : { ...styles.replySummary, ...styles.replySummaryStatic }}
              data-room-reply-summary=""
              data-room-reply-has-more={hasMore ? '' : undefined}
              title={hasMore ? t('roomExpandFullWithChars', { count: totalChars }) : undefined}
              onClick={handleSummaryClick}
            >
              {summary}
            </p>
          ) : entry.stopReason === 'completed' ? (
            <p style={styles.noticeText} data-room-empty-reply="">{t('roomReplyEmptyText')}</p>
          ) : entry.stopReason === 'aborted' ? (
            <p style={styles.noticeText} data-room-aborted-reply="">{t('roomReplyAborted')}</p>
          ) : null}
        </div>
      )}
      {isActiveError ? (
        <div style={styles.replyErrorRow} role="alert" data-room-error-kind={entry.error ?? 'error'}>
          {!hasMainOutput ? (
            <p style={styles.errorText}>
              {entry.error === 'auth-required'
                ? authGuideForBackend(backendDisplay, t)
                : t('roomReplyError')}
            </p>
          ) : null}
          {onRetry !== undefined && !memberInFlight && !authorDeleted ? (
            <Button size="sm" variant="outline" data-room-retry-reply={entry.seq} onClick={handleRetry}>
              {t('roomRetrySend')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {hasDeliverablesBar || expanded || hasMore ? (
        <div style={styles.replyFooterBar} data-room-deliverables="">
          <div style={styles.deliverablesRow}>
            {deliverableFiles.length > 0 ? (
              <ReplyDeliverablesFiles
                chatId={entry.chatId}
                cwd={entry.cwd}
                files={deliverableFiles}
                onPreviewFile={onPreviewFile}
                onOpenWorkspacePath={onOpenWorkspacePath}
                t={t}
              />
            ) : null}
            {hasActivities && onSelectActivity !== undefined ? (
              <RoomActivityChips
                entry={entry}
                onSelectActivity={onSelectActivity}
                t={t}
              />
            ) : null}
          </div>
          {expanded ? (
            <Button
              size="sm"
              variant="ghost"
              style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 6px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
              data-room-collapse-btn=""
              onClick={handleCollapseBtn}
            >
              {t('roomCollapseFull')}
            </Button>
          ) : hasMore ? (
            <Button
              size="sm"
              variant="ghost"
              style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 6px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
              data-room-expand-btn={entry.seq}
              onClick={handleExpandFull}
            >
              {t('roomExpandFullWithChars', { count: totalChars })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  )
})

/**
 * Lightweight live running member row inside the Group Room (D100 D + D101-D + D101-E):
 * - Strictly 2 blocks when collapsed: 1-line status header (with inline elapsed toggle `▸`, Stop `■`, Reply `↩`, `⋯`) + 1-line shimmer summary.
 * - Expanding process hides `[data-room-live-summary]` (`!expanded` guard, D101-E) so trailing thought is never duplicated.
 */
const GroupRunningMemberCard = memo(function GroupRunningMemberCard({
  member,
  effectiveStartedAt,
  now,
  tabVisible,
  expanded,
  stopping,
  onToggleExpand,
  onOpenChat,
  onQuickReply,
  onStopMember,
  onLiveActivity,
  follow,
  t,
}: {
  readonly member: ResolvedRoomMember
  readonly effectiveStartedAt: number
  readonly now: number
  readonly tabVisible: boolean
  readonly expanded: boolean
  readonly stopping: boolean
  readonly onToggleExpand: (key: string, opts?: { readonly openProcess?: boolean }) => void
  readonly onOpenChat: (chatId: string) => void
  readonly onQuickReply: (botId: string | undefined, chatId: string, fallbackName: string) => void
  readonly onStopMember?: (chatId: string) => void
  readonly onLiveActivity?: () => void
  readonly follow?: FollowTurn
  readonly t: PanelTranslate
}): ReactNode {
  const inFlight = member.chat.inFlight
  const cardKey = `live:${member.chatId}`
  const processTriggerRef = useRef<HTMLButtonElement>(null)
  const [frame, setFrame] = useState<Extract<LiveFrame, { kind: 'snapshot' }> | undefined>(undefined)

  // Observe live stream while visible so the 1-line live summary tracks current action; stops immediately on leave (D46).
  useEffect(() => {
    if (!tabVisible || follow === undefined || inFlight === undefined) {
      setFrame(undefined)
      return
    }
    return follow(member.chatId, inFlight.startedAt, view => {
      if (view.kind === 'snapshot') {
        setFrame(view)
        onLiveActivity?.()
      }
    })
  }, [follow, inFlight, member.chatId, onLiveActivity, tabVisible])

  const handleToggle = useCallback(() => { onToggleExpand(cardKey, { openProcess: true }) }, [cardKey, onToggleExpand])
  const handleProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !expanded) return
    e.preventDefault()
    e.stopPropagation()
    onToggleExpand(cardKey)
    requestAnimationFrame(() => {
      processTriggerRef.current?.focus()
    })
  }, [cardKey, expanded, onToggleExpand])
  const handleOpenChat = useCallback(() => { onOpenChat(member.chatId) }, [member.chatId, onOpenChat])
  const handleQuickReply = useCallback(() => {
    onQuickReply(member.botId, member.chatId, member.name)
  }, [member.botId, member.chatId, member.name, onQuickReply])
  const handleStop = useCallback(() => { onStopMember?.(member.chatId) }, [member.chatId, onStopMember])
  const activitySummary = useMemo(
    () => summarizeLiveActivity(frame?.blocks, t),
    [frame?.blocks, t],
  )

  if (inFlight === undefined) return null

  const shortRepo = shortRepoName(member.cwd)
  const headerNode = (
    <ConversationTurnHeader
      dotState="ongoing"
      stillDot={!tabVisible}
      alwaysShowActions={expanded}
      lead={(
        <>
          <span style={styles.replyAuthor} title={member.name}>{member.name}</span>
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span style={styles.replyCwd} title={member.cwd} data-room-running-cwd="">{shortRepo}</span>
        </>
      )}
      processLabel={<span style={styles.replyStatus}><LiveElapsed startedAt={effectiveStartedAt} now={now} t={t} /></span>}
      processExpanded={expanded}
      processTriggerRef={processTriggerRef}
      onToggleProcess={handleToggle}
      onProcessKeyDown={handleProcessEsc}
      actions={(
        <>
          {expanded ? (
            <Button
              size="sm"
              variant="ghost"
              style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 6px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
              data-room-sticky-collapse=""
              onClick={handleToggle}
            >
              {t('roomCollapseFull')}
            </Button>
          ) : null}
          {onStopMember !== undefined ? (
            <Button
              size="sm"
              variant="ghost"
              style={styles.replyIconBtn}
              disabled={stopping}
              aria-label={t('roomStopMemberAria', { name: member.name })}
              title={t('roomStopMemberAria', { name: member.name })}
              data-room-stop-member={member.chatId}
              onClick={handleStop}
            >
              {STOP_ICON}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            style={styles.replyIconBtn}
            aria-label={t('roomReplyMemberAria', { name: member.name })}
            title={t('roomReplyMemberAria', { name: member.name })}
            data-room-quick-reply={member.chatId}
            onClick={handleQuickReply}
          >
            {REPLY_ICON}
          </Button>
          <ReplyOverflowMenu chatId={member.chatId} onOpenChat={handleOpenChat} t={t} />
        </>
      )}
      t={t}
    />
  )

  return (
    <article
      style={expanded ? { ...styles.replyRow, ...styles.replyRowExpanded } : styles.replyRow}
      data-room-running-card={member.chatId}
      data-room-running-expanded={expanded ? '' : undefined}
      data-detail-offscreen={!tabVisible ? '' : undefined}
      onKeyDown={expanded ? handleProcessEsc : undefined}
    >
      <div style={expanded ? styles.replyStickyHeader : undefined} data-room-sticky-header={expanded ? '' : undefined}>
        {headerNode}
      </div>
      {expanded ? (
        <div style={styles.replyBlocksBox} data-room-live-process="" data-room-reading-col="" tabIndex={-1} onKeyDown={handleProcessEsc}>
          {frame !== undefined && frame.blocks !== undefined && frame.blocks.length > 0 ? (
            <TurnBlocks blocks={frame.blocks} live active={tabVisible} cwd={member.cwd} defaultExpandProcess t={t} />
          ) : (
            <p style={styles.noticeText}>{t('liveRunning')}</p>
          )}
        </div>
      ) : (
        <div style={styles.liveSummaryRow} data-room-live-summary={member.chatId} data-room-reading-col="" title={activitySummary}>
          <span style={styles.liveSummaryInner}>
            <TextShimmer active={tabVisible}>{activitySummary}</TextShimmer>
          </span>
        </div>
      )}
    </article>
  )
})

export interface GroupRoomViewProps {
  readonly group: PanelGroupRecord
  readonly source: GroupRoomSourceFace
  readonly chats: readonly PanelChat[]
  readonly bots: readonly PanelBotProfile[]
  readonly tabVisible: boolean
  readonly sourceFor: (chatId: string) => DetailSource
  readonly followTurn?: FollowTurn
  readonly onPostMessage: (groupId: string, text: string, expectedRevision?: number) => Promise<{
    readonly wokenChatIds: readonly string[]
    readonly steeredChatIds?: readonly string[]
    readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[]
  }>
  /** Single-bot retry for a failed reply card without re-parsing `@` or duplicating the user post (D100 Round-2 P0 #1). */
  readonly onRetryReply?: (groupId: string, chatId: string, replySeq: number) => Promise<unknown>
  /** Stop ONLY one running member chat without disturbing sibling bots (D100 Round-3). */
  readonly onStopMember?: (chatId: string) => Promise<unknown>
  /** Switch the group's default Main Bot (`hostChatId`) directly from the composer reply picker (D100 Round-3). */
  readonly onUpdateGroupHost?: (groupId: string, hostChatId: string) => Promise<unknown>
  /** Refresh workbench state when optimistic `revision` detects a concurrent membership change (D100 Round-3). */
  readonly onRefreshGroup?: () => void
  readonly onOpenChat: (chatId: string) => void
  readonly onOpenGroupSettings: () => void
  readonly onCreateBotInGroup?: (group: PanelGroupRecord) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  /** F02: Reports optimistic cold-start connecting chatIds so the left rail shows running status immediately. */
  readonly onOptimisticRunningChange?: (chatIds: readonly string[]) => void
  readonly t: PanelTranslate
}

function isHostSettingsError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if (Reflect.get(error, 'code') !== 'acp-resume/host-unavailable') return false
  const details = Reflect.get(error, 'details') as Record<string, unknown> | undefined
  const reason = typeof details?.['reason'] === 'string' ? details['reason'] : ''
  return reason === 'missing' || reason === 'deleted' || reason === 'removed'
}

/** Single-stream Group Room view for a workbench Group (D100 + D101-D continuous flow). */
export function GroupRoomView({
  group,
  source,
  chats,
  bots,
  tabVisible,
  sourceFor,
  followTurn,
  onPostMessage,
  onRetryReply,
  onStopMember,
  onUpdateGroupHost,
  onRefreshGroup,
  onOpenChat,
  onOpenGroupSettings,
  onCreateBotInGroup,
  onPreviewFile,
  onOpenWorkspacePath,
  onOptimisticRunningChange,
  t,
}: GroupRoomViewProps): ReactNode {
  // Unsubscribe when hidden/leaving room so polling stops immediately (D46).
  const subscribe = tabVisible ? source.subscribe : NOOP_SUBSCRIBE
  const snapshot = useSyncExternalStore(subscribe, source.getSnapshot)
  const mentionListId = useId()

  // Single expanded process card across the entire room -> guarantees at most 1 mounted TurnBlocks!
  const [expandedState, setExpandedState] = useState<{ readonly key: string; readonly openProcess: boolean } | undefined>(undefined)
  const expandedKey = expandedState?.key
  const toggleExpanded = useCallback((key: string, opts?: { readonly openProcess?: boolean }) => {
    setExpandedState(prev => (prev?.key === key ? undefined : { key, openProcess: opts?.openProcess === true }))
  }, [])

  // Reset expanded card when switching groups.
  useEffect(() => {
    setExpandedState(undefined)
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
      // D100 Round-4 single source of truth: prefer host-projected `m.displayName` so client UI, `@` autocomplete,
      // and ReplyPicker match server-side `@` mention resolution 1:1 (including quick direct chats with live titles).
      const name = m.displayName ?? bot?.name ?? chat.label ?? chat.title ?? chat.chatId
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

  const hostMember = useMemo(
    () => (activeGroup.hostChatId === undefined ? undefined : members.find(m => m.chatId === activeGroup.hostChatId)),
    [activeGroup.hostChatId, members],
  )

  const allRunningMembers = useMemo(
    () => members.filter(m => m.chat.inFlight !== undefined),
    [members],
  )

  // D101-A + 1.9.3 double-card dedupe: ONLY render in-flight turns initiated by THIS Group Room that have not already
  // been superseded by a settled reply entry in the room log (prevents ghost running card alongside settled reply during poll lag).
  const latestReplyAtByChat = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of snapshot.entries) {
      if (item.kind === 'reply') {
        const prev = map.get(item.chatId)
        if (prev === undefined || item.at > prev) map.set(item.chatId, item.at)
      }
    }
    return map
  }, [snapshot.entries])

  const roomRunningMembers = useMemo(
    () => allRunningMembers.filter(m => {
      const inFlight = m.chat.inFlight
      if (inFlight?.groupId !== activeGroup.id) return false
      const settledAt = latestReplyAtByChat.get(m.chatId)
      if (settledAt !== undefined && settledAt >= inFlight.startedAt) return false
      return true
    }),
    [activeGroup.id, allRunningMembers, latestReplyAtByChat],
  )

  const externalRunningMembers = useMemo(
    () => allRunningMembers.filter(m => m.chat.inFlight?.groupId !== activeGroup.id),
    [activeGroup.id, allRunningMembers],
  )

  // F02: Optimistic "Connecting…" placeholder cards during 10-25s cold-start / reconnect / retry windows
  // before `chat.inFlight` arrives from the host pool. Clears as soon as real `inFlight` or a new reply lands.
  const [optimisticPending, setOptimisticPending] = useState<ReadonlyMap<string, { readonly startedAt: number; readonly baselineReplies: number }>>(() => new Map())
  const replyCountByChat = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of snapshot.entries) {
      if (item.kind === 'reply') counts.set(item.chatId, (counts.get(item.chatId) ?? 0) + 1)
    }
    return counts
  }, [snapshot.entries])

  useEffect(() => {
    setOptimisticPending(new Map())
  }, [group.id])

  useEffect(() => {
    if (optimisticPending.size === 0) return
    const nowTs = Date.now()
    let changed = false
    const next = new Map<string, { readonly startedAt: number; readonly baselineReplies: number }>()
    for (const [chatId, info] of optimisticPending) {
      const liveInFlight = chatsById.get(chatId)?.inFlight !== undefined
      const currentReplies = replyCountByChat.get(chatId) ?? 0
      const expired = nowTs - info.startedAt > 60_000
      if (liveInFlight || currentReplies > info.baselineReplies || expired) {
        changed = true
      } else {
        next.set(chatId, info)
      }
    }
    if (changed) setOptimisticPending(next)
  }, [chatsById, optimisticPending, replyCountByChat])

  const connectingMembers = useMemo(() => {
    if (optimisticPending.size === 0) return []
    const out: Array<{ readonly member: ResolvedRoomMember; readonly startedAt: number }> = []
    for (const m of members) {
      if (m.chat.inFlight !== undefined) continue
      const pending = optimisticPending.get(m.chatId)
      if (pending !== undefined) out.push({ member: m, startedAt: pending.startedAt })
    }
    return out
  }, [members, optimisticPending])

  useEffect(() => {
    if (onOptimisticRunningChange === undefined) return
    onOptimisticRunningChange(connectingMembers.map(c => c.member.chatId))
  }, [connectingMembers, onOptimisticRunningChange])

  useEffect(() => () => {
    onOptimisticRunningChange?.([])
  }, [onOptimisticRunningChange])

  // Monotonic elapsed-time cache across connecting -> inFlight transitions so timer never jumps backward (14s -> 8s).
  const runningStartCacheRef = useRef<Map<string, number>>(new Map())
  useEffect(() => {
    runningStartCacheRef.current.clear()
  }, [group.id])
  const effectiveStartByChat = useMemo(() => {
    const cache = runningStartCacheRef.current
    const activeIds = new Set<string>()
    for (const item of connectingMembers) {
      activeIds.add(item.member.chatId)
      const prev = cache.get(item.member.chatId)
      cache.set(item.member.chatId, prev === undefined ? item.startedAt : Math.min(prev, item.startedAt))
    }
    for (const m of roomRunningMembers) {
      const startedAt = m.chat.inFlight?.startedAt
      if (startedAt === undefined) continue
      activeIds.add(m.chatId)
      const prev = cache.get(m.chatId)
      cache.set(m.chatId, prev === undefined ? startedAt : Math.min(prev, startedAt))
    }
    for (const id of Array.from(cache.keys())) {
      if (!activeIds.has(id)) cache.delete(id)
    }
    return new Map(cache)
  }, [connectingMembers, roomRunningMembers])

  // B2-A: Auto-clear stale expandedKey when an expanded running card settles or an expanded reply disappears,
  // preventing permanent tail-follow deadlock!
  useEffect(() => {
    if (expandedKey === undefined) return
    if (expandedKey.startsWith('live:')) {
      const chatId = expandedKey.slice('live:'.length)
      if (!roomRunningMembers.some(m => m.chatId === chatId)) {
        setExpandedState(undefined)
      }
      return
    }
    if (expandedKey.startsWith('reply:')) {
      const seq = Number(expandedKey.slice('reply:'.length))
      if (!snapshot.entries.some(e => e.kind === 'reply' && e.seq === seq)) {
        setExpandedState(undefined)
      }
    }
  }, [expandedKey, roomRunningMembers, snapshot.entries])

  // B2-B: Track replies landing below while tail-following is frozen by an expanded card so `↓ N 条新回复` always appears.
  const latestReplySeq = useMemo(() => {
    let maxSeq = 0
    for (const e of snapshot.entries) {
      if (e.kind === 'reply' && e.seq > maxSeq) maxSeq = e.seq
    }
    return maxSeq
  }, [snapshot.entries])
  const frozenBaselineSeqRef = useRef<number | undefined>(undefined)
  const prevExpandedKeyRef = useRef<string | undefined>(undefined)
  if (expandedKey !== undefined && prevExpandedKeyRef.current === undefined) {
    frozenBaselineSeqRef.current = latestReplySeq
  } else if (expandedKey === undefined && prevExpandedKeyRef.current !== undefined) {
    frozenBaselineSeqRef.current = undefined
  }
  prevExpandedKeyRef.current = expandedKey
  const frozenNewReplies = useMemo(() => {
    if (expandedKey === undefined || frozenBaselineSeqRef.current === undefined) return 0
    const baseline = frozenBaselineSeqRef.current
    let count = 0
    for (const e of snapshot.entries) {
      if (e.kind === 'reply' && e.seq > baseline) count += 1
    }
    return count
  }, [expandedKey, snapshot.entries])

  // Global Esc collapses any expanded reply/running card regardless of where focus is (when no modal/menu/input is active).
  useEffect(() => {
    if (expandedKey === undefined || !tabVisible) return
    const handleGlobalEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const active = document.activeElement
      if (active instanceof HTMLElement && active.matches('input, textarea, select')) return
      if (document.querySelector('[role="dialog"], [role="menu"], [data-room-mention-popover]') !== null) return
      e.preventDefault()
      const closingKey = expandedKey
      setExpandedState(undefined)
      requestAnimationFrame(() => {
        const container = rootRef.current
        if (container === null) return
        const selector = closingKey.startsWith('reply:')
          ? `[data-room-reply="${closingKey.slice('reply:'.length)}"] [data-room-process-toggle]`
          : closingKey.startsWith('live:')
            ? `[data-room-running-card="${closingKey.slice('live:'.length)}"] [data-room-process-toggle]`
            : undefined
        if (selector !== undefined) {
          container.querySelector<HTMLElement>(selector)?.focus()
        }
      })
    }
    window.addEventListener('keydown', handleGlobalEsc)
    return () => { window.removeEventListener('keydown', handleGlobalEsc) }
  }, [expandedKey, tabVisible])

  const cwdByChatId = useMemo(
    () => new Map(members.map(m => [m.chatId, m.cwd])),
    [members],
  )

  // D101-A: Immediately refresh the room stream when any room-running member settles instead of waiting for next poll tick.
  const prevRoomRunningRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const next = new Set(roomRunningMembers.map(m => m.chatId))
    let settled = false
    for (const prevId of prevRoomRunningRef.current) {
      if (!next.has(prevId)) {
        settled = true
        break
      }
    }
    prevRoomRunningRef.current = next
    if (settled) {
      void source.refresh()
      void source.domain?.refresh()
    }
  }, [roomRunningMembers, source])

  // DESIGN-SYSTEM §七: Shared Domain is ALWAYS a fixed right column (zero toggle button, zero tab switch).
  // Compact width (248px) kicks in smoothly when the room container is narrower than 920px (e.g. 900px window).
  const rootRef = useRef<HTMLElement>(null)
  const [compactDomain, setCompactDomain] = useState(false)
  const [domainHighlight, setDomainHighlight] = useState<SharedDomainHighlight | undefined>(undefined)

  useEffect(() => {
    setDomainHighlight(undefined)
  }, [group.id])

  useEffect(() => {
    const el = rootRef.current
    if (el === null) return
    const update = (width: number): void => {
      if (width > 0) setCompactDomain(width < 920)
    }
    update(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) update(rect.width)
    })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])

  const handleSelectDomainActivity = useCallback((target: { readonly kind: 'task' | 'board'; readonly id: string }) => {
    setDomainHighlight({ kind: target.kind, id: target.id, nonce: Date.now() })
  }, [])

  // Composer + `@` autocomplete state (IME-safe, Enter picks without submitting, 0-match never submits).
  // D103: Draft persists per group across panel unmount/remount and clears on successful submit.
  const draftKey = groupDraftKey(group.id)
  const [draft, setDraftState] = useState<string>(() => readComposerDraft(draftKey))
  const [cursorPos, setCursorPos] = useState<number>(() => readComposerDraft(draftKey).length)
  const setDraft = useCallback((next: string) => {
    setDraftState(next)
    writeComposerDraft(draftKey, next)
  }, [draftKey])
  const prevDraftKeyRef = useRef(draftKey)
  useEffect(() => {
    if (prevDraftKeyRef.current === draftKey) return
    prevDraftKeyRef.current = draftKey
    const saved = readComposerDraft(draftKey)
    setDraftState(saved)
    setCursorPos(saved.length)
  }, [draftKey])
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [postError, setPostError] = useState<string | undefined>(undefined)
  const [postErrorNeedsSettings, setPostErrorNeedsSettings] = useState(false)
  const [statusNotice, setStatusNotice] = useState<string | undefined>(undefined)
  const [liveTick, setLiveTick] = useState(0)
  const bumpLiveTick = useCallback(() => { setLiveTick(v => v + 1) }, [])
  const submittingRef = useRef(false)
  const composingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerDockRef = useRef<HTMLDivElement>(null)

  const lastEntrySeq = snapshot.entries.at(-1)?.seq ?? 0
  const roomVirtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  const roomScroll = useContinuousChatScroll({
    resetKey: activeGroup.id,
    ready: snapshot.status !== 'loading',
    tailSignal: `${snapshot.entries.length}:${lastEntrySeq}:${roomRunningMembers.length}:${connectingMembers.length}:${liveTick}`,
    itemCount: snapshot.entries.length,
    freezeTail: expandedKey !== undefined,
    virtualized: true,
  })

  // F18: Focus the group composer on entering/switching groups unless user is inside a dialog or search input.
  useEffect(() => {
    if (!tabVisible) return
    const active = document.activeElement
    if (active instanceof HTMLElement && (active.closest('[role="dialog"]') !== null || active.matches('input, textarea'))) {
      return
    }
    requestAnimationFrame(() => {
      const cur = document.activeElement
      if (cur instanceof HTMLElement && (cur.closest('[role="dialog"]') !== null || cur.matches('input, textarea'))) return
      textareaRef.current?.focus({ preventScroll: true })
    })
  }, [activeGroup.id, tabVisible])

  type RoomFlowItem =
    | { readonly kind: 'post'; readonly entry: PanelGroupUserPost }
    | { readonly kind: 'reply'; readonly entry: PanelGroupReplyPost }
    | { readonly kind: 'connecting'; readonly member: ResolvedRoomMember; readonly startedAt: number }
    | { readonly kind: 'running'; readonly member: ResolvedRoomMember }

  const flowItems = useMemo<readonly RoomFlowItem[]>(() => {
    const out: RoomFlowItem[] = snapshot.entries.map(entry => (
      entry.kind === 'post' ? { kind: 'post', entry } : { kind: 'reply', entry }
    ))
    for (const item of connectingMembers) {
      out.push({ kind: 'connecting', member: item.member, startedAt: item.startedAt })
    }
    for (const member of roomRunningMembers) {
      out.push({ kind: 'running', member })
    }
    return out
  }, [connectingMembers, roomRunningMembers, snapshot.entries])

  // Track whether the expanded card's own header has scrolled above the top of scrollBody so we can pin a clean top collapse bar
  // inside `scrollFrame` (immune to VirtualizedFlowList's `transform: translateY` positioning!).
  const [expandedHeaderPinned, setExpandedHeaderPinned] = useState(false)
  const syncExpandedHeaderPinned = useCallback(() => {
    if (expandedKey === undefined) {
      setExpandedHeaderPinned(false)
      return
    }
    const sc = roomScroll.scrollRef.current
    if (sc === null) {
      setExpandedHeaderPinned(false)
      return
    }
    const headerSelector = expandedKey.startsWith('reply:')
      ? `[data-room-reply="${expandedKey.slice('reply:'.length)}"] [data-room-sticky-header]`
      : expandedKey.startsWith('live:')
        ? `[data-room-running-card="${expandedKey.slice('live:'.length)}"] [data-room-sticky-header]`
        : undefined
    const headerEl = headerSelector === undefined ? null : sc.querySelector<HTMLElement>(headerSelector)
    if (headerEl === null) {
      setExpandedHeaderPinned(sc.scrollTop > 40)
      return
    }
    const scRect = sc.getBoundingClientRect()
    const hRect = headerEl.getBoundingClientRect()
    setExpandedHeaderPinned(hRect.bottom < scRect.top + 4)
  }, [expandedKey, roomScroll.scrollRef])

  useEffect(() => {
    syncExpandedHeaderPinned()
  }, [syncExpandedHeaderPinned])

  const expandedCardMeta = useMemo(() => {
    if (expandedKey === undefined) return undefined
    if (expandedKey.startsWith('reply:')) {
      const seq = Number(expandedKey.slice('reply:'.length))
      const entry = snapshot.entries.find((e): e is PanelGroupReplyPost => e.kind === 'reply' && e.seq === seq)
      if (entry !== undefined) return { authorName: entry.authorName, cwd: entry.cwd }
    } else if (expandedKey.startsWith('live:')) {
      const chatId = expandedKey.slice('live:'.length)
      const member = roomRunningMembers.find(m => m.chatId === chatId)
      if (member !== undefined) return { authorName: member.name, cwd: member.cwd }
    }
    return undefined
  }, [expandedKey, roomRunningMembers, snapshot.entries])

  const handleRoomScroll = useCallback(() => {
    roomScroll.onScroll()
    syncExpandedHeaderPinned()
  }, [roomScroll, syncExpandedHeaderPinned])

  const scrollRoomToBottom = useCallback(() => {
    setExpandedState(undefined)
    roomScroll.scrollToBottom()
  }, [roomScroll])

  // Auto-grow group composer textarea up to ~8 lines (176px) while typing multi-line instructions.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (el === null) return
    el.style.height = 'auto'
    const nextH = Math.min(176, Math.max(40, el.scrollHeight))
    el.style.height = `${nextH}px`
  }, [draft])

  const handleJumpToPost = useCallback((seq: number) => {
    const idx = flowItems.findIndex(item => item.kind === 'post' && item.entry.seq === seq)
    if (idx >= 0) {
      roomVirtualizerRef.current?.scrollToIndex(idx, { align: 'center' })
      return
    }
    requestAnimationFrame(() => {
      const container = roomScroll.scrollRef.current
      const el = container?.querySelector<HTMLElement>(`[data-room-post="${seq}"]`)
      el?.scrollIntoView?.({ block: 'center' })
    })
  }, [flowItems, roomScroll.scrollRef])

  const activeQuery = useMemo(() => findActiveMentionQuery(draft, cursorPos), [cursorPos, draft])
  const rawMentionMatches = useMemo(() => {
    if (activeQuery === undefined || members.length === 0) return []
    const q = activeQuery.query.trim().toLowerCase()
    if (q === '') return members
    return members.filter(m => m.name.toLowerCase().includes(q))
  }, [activeQuery, members])
  // D100 R3-2: Dismiss `@` popover automatically once the query contains whitespace and matches 0 members
  // (e.g. `@Tpyo please check this`), so the VERY FIRST Enter submits and shows the unknown-mention error,
  // while keeping half-typed `@nonexistent` (no whitespace) and multi-word member names (`@Name With Space`) protected.
  const mentionOpen = activeQuery !== undefined
    && mentionDismissedAt !== activeQuery.start
    && members.length > 0
    && (rawMentionMatches.length > 0 || !/\s/.test(activeQuery.query))
  const filteredMembers = mentionOpen ? rawMentionMatches : []

  useEffect(() => {
    setActiveMentionIndex(0)
  }, [activeQuery?.query, mentionOpen])

  // Close `@` popover on outside pointerdown (P1-4).
  useEffect(() => {
    if (!mentionOpen || activeQuery === undefined) return
    const handlePointerDown = (event: PointerEvent) => {
      const dock = composerDockRef.current
      if (dock !== null && event.target instanceof Node && !dock.contains(event.target)) {
        setMentionDismissedAt(activeQuery.start)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => { document.removeEventListener('pointerdown', handlePointerDown) }
  }, [activeQuery, mentionOpen])

  // Keep active `@` option scrolled into view (P1-4).
  const activeOptionId = mentionOpen && filteredMembers[activeMentionIndex] !== undefined
    ? `${mentionListId}-opt-${filteredMembers[activeMentionIndex]!.chatId}`
    : undefined
  useEffect(() => {
    if (activeOptionId === undefined) return
    const el = document.getElementById(activeOptionId)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [activeOptionId])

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

  const [stoppingChats, setStoppingChats] = useState<ReadonlySet<string>>(() => new Set())
  const [replyPickerOpen, setReplyPickerOpen] = useState(false)

  // D100 Round-3 #1 / Round-4 #1: Quick reply (`↩`) prefers canonical server-projected member name (`currentMember.name`),
  // falling back to current Bot profile name (if removed from group) or historical `fallbackName`.
  const handleQuickReply = useCallback((botId: string | undefined, chatId: string, fallbackName: string) => {
    const currentMember = members.find(m => m.chatId === chatId)
    const currentBot = botId === undefined ? undefined : botsById.get(botId)
    const resolvedName = currentMember?.name ?? currentBot?.name ?? fallbackName
    if (resolvedName.trim() === '') return
    const mentionPrefix = `@${resolvedName} `
    const trimmed = draft.trimStart()
    const nextText = trimmed.toLowerCase().startsWith(mentionPrefix.toLowerCase())
      ? draft
      : `${mentionPrefix}${trimmed}`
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
  }, [botsById, draft, members])

  const handleStopMember = useCallback((chatId: string) => {
    if (onStopMember === undefined) return
    setStoppingChats(prev => new Set(prev).add(chatId))
    void onStopMember(chatId)
      .then(() => source.refresh())
      .catch((error: unknown) => { setPostError(mapRoomPostError(error, t)) })
      .finally(() => {
        setStoppingChats(prev => {
          if (!prev.has(chatId)) return prev
          const next = new Set(prev)
          next.delete(chatId)
          return next
        })
      })
  }, [onStopMember, source, t])

  // D100 Round-4 #7: Cap live preview parsing at 4,000 chars and debounce longer drafts (150ms) to keep typing responsive.
  const draftExceedsPreviewLimit = draft.length > LIVE_MENTION_PREVIEW_MAX_CHARS
  const [previewDraft, setPreviewDraft] = useState('')
  useEffect(() => {
    if (draft === '' || draft.length <= LIVE_MENTION_DEBOUNCE_THRESHOLD_CHARS) {
      setPreviewDraft(draft)
      return
    }
    if (draft.length > LIVE_MENTION_PREVIEW_MAX_CHARS) {
      setPreviewDraft('')
      return
    }
    const timer = setTimeout(() => { setPreviewDraft(draft) }, LIVE_MENTION_DEBOUNCE_MS)
    return () => { clearTimeout(timer) }
  }, [draft])

  const effectivePreviewText = draftExceedsPreviewLimit
    ? ''
    : draft.length <= LIVE_MENTION_DEBOUNCE_THRESHOLD_CHARS
      ? draft
      : previewDraft
  const mentionPreview = useMemo(() => analyzeMentionPreview(effectivePreviewText, members), [effectivePreviewText, members])
  const detectedMentions = mentionPreview.targets
  const wakeTargets = useMemo(() => detectedMentions.filter(m => m.chat.inFlight === undefined), [detectedMentions])
  const steerTargets = useMemo(() => detectedMentions.filter(m => m.chat.inFlight !== undefined), [detectedMentions])

  const memberIdSet = useMemo(() => new Set(members.map(m => m.chatId)), [members])
  // D103 Node 15: Exact same pure resolver as host `postToGroupRoom` (zero preview/delivery drift).
  const implicitTarget = useMemo(
    () => resolveImplicitGroupReplyTarget(snapshot.entries, memberIdSet, activeGroup.hostChatId),
    [activeGroup.hostChatId, memberIdSet, snapshot.entries],
  )
  const implicitMember = useMemo(
    () => (implicitTarget === undefined ? undefined : members.find(m => m.chatId === implicitTarget.chatId)),
    [implicitTarget, members],
  )

  const replyPickerInfo = useMemo(() => {
    if (draftExceedsPreviewLimit) {
      return {
        label: t('roomReplyPickerLargeDraft'),
        title: t('roomReplyPickerLargeDraft'),
        warning: false,
      }
    }
    if (mentionPreview.unknownLeadingMention !== undefined) {
      const unknown = mentionPreview.unknownLeadingMention
      return {
        label: t('roomReplyPickerUnknownMention', { mention: shortDisplayName(unknown) }),
        title: t('roomUnknownMentionError', { mention: unknown }),
        warning: true,
      }
    }
    if (detectedMentions.length === 1) {
      const target = detectedMentions[0]!
      const isSteer = target.chat.inFlight !== undefined
      return {
        label: t(isSteer ? 'roomReplyPickerSteer' : 'roomReplyPickerTarget', { target: target.name }),
        title: target.name,
        warning: false,
      }
    }
    if (detectedMentions.length > 1) {
      const allSteer = wakeTargets.length === 0 && steerTargets.length > 0
      const multi = t('roomReplyPickerMulti', { count: detectedMentions.length })
      return {
        label: t(allSteer ? 'roomReplyPickerSteer' : 'roomReplyPickerTarget', { target: multi }),
        title: detectedMentions.map(m => `@${m.name}`).join(', '),
        warning: false,
      }
    }
    if (implicitTarget?.reason === 'last-replier' && implicitMember !== undefined) {
      const isSteer = implicitMember.chat.inFlight !== undefined
      return {
        label: t(isSteer ? 'roomReplyPickerSteer' : 'roomReplyPickerFollowUp', isSteer ? { target: implicitMember.name } : { name: implicitMember.name }),
        title: t('roomReplyPickerFollowUpTitle', { name: implicitMember.name }),
        warning: false,
      }
    }
    if (hostMember !== undefined) {
      const isSteer = hostMember.chat.inFlight !== undefined
      return {
        label: t(isSteer ? 'roomReplyPickerSteer' : 'roomReplyPickerHost', isSteer ? { target: hostMember.name } : { name: hostMember.name }),
        title: t('roomReplyPickerHostTitle', { name: hostMember.name }),
        warning: false,
      }
    }
    return {
      label: t('roomReplyPickerNoHost'),
      title: t('roomReplyPickerNoHost'),
      warning: false,
    }
  }, [detectedMentions, draftExceedsPreviewLimit, hostMember, implicitMember, implicitTarget?.reason, mentionPreview.unknownLeadingMention, steerTargets.length, t, wakeTargets.length])

  const isFollowUpMode = implicitTarget?.reason === 'last-replier'
    && implicitTarget.chatId !== activeGroup.hostChatId
    && detectedMentions.length === 0
  const replyPickerSelectedId = isFollowUpMode
    ? `reply:${implicitTarget.chatId}`
    : (activeGroup.hostChatId !== undefined ? `host:${activeGroup.hostChatId}` : undefined)

  const replyPickerItems = useMemo<readonly MenuEntry[]>(() => {
    if (members.length === 0) return []
    if (isFollowUpMode) {
      const items: MenuEntry[] = [
        { type: 'label', id: 'heading', text: t('roomReplyPickerTargetHeading') },
        ...members.map(m => ({
          id: `reply:${m.chatId}`,
          label: (
            <span style={styles.replyPickerItemRow} title={m.name}>
              <span style={styles.replyPickerItemName}>{m.name}</span>
              {m.chatId === implicitTarget?.chatId ? (
                <Tag tone="info">{t('roomReplyPickerLastReplierBadge')}</Tag>
              ) : m.chatId === activeGroup.hostChatId ? (
                <Tag tone="neutral">{t('workbenchGroupHostBadge')}</Tag>
              ) : null}
            </span>
          ),
        })),
      ]
      if (onUpdateGroupHost !== undefined) {
        items.push({ type: 'separator', id: 'sep-host' })
        items.push({
          id: 'change-host',
          label: t('roomReplyPickerChangeHost'),
          submenu: members.map(m => ({
            id: `host:${m.chatId}`,
            label: (
              <span style={styles.replyPickerItemRow} title={m.name}>
                <span style={styles.replyPickerItemName}>{m.name}</span>
                {m.chatId === activeGroup.hostChatId ? (
                  <Tag tone="info">{t('workbenchGroupHostBadge')}</Tag>
                ) : null}
              </span>
            ),
          })),
        })
      }
      return items
    }
    return [
      { type: 'label', id: 'heading', text: t('roomReplyPickerMenuHeading') },
      ...members.map(m => ({
        id: `host:${m.chatId}`,
        label: (
          <span style={styles.replyPickerItemRow} title={m.name}>
            <span style={styles.replyPickerItemName}>{m.name}</span>
            {m.chatId === activeGroup.hostChatId ? (
              <Tag tone="info">{t('workbenchGroupHostBadge')}</Tag>
            ) : null}
          </span>
        ),
      })),
    ]
  }, [activeGroup.hostChatId, implicitTarget?.chatId, isFollowUpMode, members, onUpdateGroupHost, t])

  const handleReplyPickerSelect = useCallback((id: string) => {
    setReplyPickerOpen(false)
    if (id.startsWith('reply:')) {
      const targetId = id.slice('reply:'.length)
      if (targetId === implicitTarget?.chatId) return
      const target = members.find(m => m.chatId === targetId)
      if (target !== undefined) handleQuickReply(target.botId, target.chatId, target.name)
      return
    }
    if (!id.startsWith('host:') || onUpdateGroupHost === undefined) return
    const nextHost = id.slice('host:'.length)
    if (nextHost === activeGroup.hostChatId) return
    setPostError(undefined)
    void onUpdateGroupHost(activeGroup.id, nextHost)
      .then(() => {
        void source.refresh()
        onRefreshGroup?.()
      })
      .catch((error: unknown) => { setPostError(mapRoomPostError(error, t)) })
  }, [activeGroup.hostChatId, activeGroup.id, handleQuickReply, implicitTarget?.chatId, members, onRefreshGroup, onUpdateGroupHost, source, t])

  const submitPost = useCallback(async () => {
    if (submittingRef.current) return
    const trimmed = draft.trim()
    if (trimmed === '') return
    if (activeQuery !== undefined) setMentionDismissedAt(activeQuery.start)
    // D101 ② + D103 Node 15: When no explicit `@`, route to implicitTarget (last replier -> Main Bot); fail immediately only if none exists.
    const parsedCheck = analyzeMentionPreview(trimmed, members)
    if (parsedCheck.unknownLeadingMention === undefined && parsedCheck.targets.length === 0 && implicitTarget === undefined && activeGroup.hostChatId === undefined) {
      setPostError(t('roomHostMissing'))
      setPostErrorNeedsSettings(true)
      return
    }
    // F02: Immediately display "Connecting…" placeholder cards for expected woken targets during cold-start / reconnect.
    const fallbackMember = implicitMember ?? hostMember
    const predictedTargets = parsedCheck.targets.length > 0
      ? parsedCheck.targets.filter(m => m.chat.inFlight === undefined).map(m => m.chatId)
      : (fallbackMember !== undefined && fallbackMember.chat.inFlight === undefined ? [fallbackMember.chatId] : [])
    const sentAt = Date.now()
    if (predictedTargets.length > 0) {
      setOptimisticPending(prev => {
        const next = new Map(prev)
        for (const id of predictedTargets) {
          next.set(id, { startedAt: sentAt, baselineReplies: replyCountByChat.get(id) ?? 0 })
        }
        return next
      })
    }
    submittingRef.current = true
    setSubmitting(true)
    setPostError(undefined)
    setPostErrorNeedsSettings(false)
    setStatusNotice(undefined)
    try {
      const res = await onPostMessage(activeGroup.id, trimmed, activeGroup.revision)
      setDraft('')
      setCursorPos(0)
      setMentionDismissedAt(undefined)
      // Reconcile optimistic connecting cards against actual wokenChatIds returned by host.
      const wokenSet = new Set(res.wokenChatIds)
      setOptimisticPending(prev => {
        const next = new Map(prev)
        for (const id of predictedTargets) {
          if (!wokenSet.has(id)) next.delete(id)
        }
        for (const id of res.wokenChatIds) {
          if (!next.has(id)) next.set(id, { startedAt: sentAt, baselineReplies: replyCountByChat.get(id) ?? 0 })
        }
        return next
      })
      const notices: string[] = []
      const steeredIds = res.steeredChatIds ?? []
      if (steeredIds.length > 0) {
        const steeredNames = steeredIds
          .map(id => members.find(m => m.chatId === id)?.name ?? id)
          .join(', ')
        notices.push(t('roomSteerSent', { names: steeredNames }))
      }
      for (const skip of res.skipped) {
        const skipName = skip.name ?? members.find(m => m.chatId === skip.chatId)?.name ?? skip.chatId
        if (skip.reason === 'steer-unsupported') {
          notices.push(t('roomSteerUnsupported', { name: skipName }))
        } else {
          notices.push(t('roomSkippedBusy'))
        }
      }
      if (notices.length > 0) setStatusNotice(notices.join(t('roomNoticeJoiner')))
      await source.refresh()
      scrollRoomToBottom()
    } catch (error: unknown) {
      // Clear optimistic cards that never started when the post itself was rejected.
      if (predictedTargets.length > 0) {
        setOptimisticPending(prev => {
          const next = new Map(prev)
          for (const id of predictedTargets) next.delete(id)
          return next
        })
      }
      // D100 A2 + Round-3: preserve draft verbatim on failure; auto-refresh on revision mismatch.
      if (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'acp-resume/group-revision-mismatch') {
        void source.refresh()
        onRefreshGroup?.()
      }
      setPostError(mapRoomPostError(error, t))
      setPostErrorNeedsSettings(isHostSettingsError(error))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [activeGroup.hostChatId, activeGroup.id, activeGroup.revision, activeQuery, draft, hostMember, implicitMember, implicitTarget, members, onPostMessage, onRefreshGroup, replyCountByChat, scrollRoomToBottom, source, t])

  // D100 Round-2 P0 #1 + F02: Single-bot retry targeting ONLY `reply.chatId` via dedicated host RPC with immediate connecting feedback.
  const handleRetryReply = useCallback((reply: PanelGroupReplyPost) => {
    if (onRetryReply === undefined) return
    setPostError(undefined)
    setStatusNotice(undefined)
    const sentAt = Date.now()
    setOptimisticPending(prev => {
      const next = new Map(prev)
      next.set(reply.chatId, { startedAt: sentAt, baselineReplies: replyCountByChat.get(reply.chatId) ?? 0 })
      return next
    })
    void onRetryReply(activeGroup.id, reply.chatId, reply.seq)
      .then(() => source.refresh())
      .catch((error: unknown) => {
        setOptimisticPending(prev => {
          const next = new Map(prev)
          next.delete(reply.chatId)
          return next
        })
        setPostError(mapRoomPostError(error, t))
      })
  }, [activeGroup.id, onRetryReply, replyCountByChat, source, t])

  const now = snapshot.fetchedAt ?? Date.now()
  const succeededReplyKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const item of snapshot.entries) {
      if (item.kind === 'reply' && item.inReplyToSeq > 0 && item.stopReason === 'completed') {
        keys.add(`${item.inReplyToSeq}:${item.chatId}`)
      }
    }
    return keys
  }, [snapshot.entries])

  const estimateFlowItemSize = useCallback((index: number): number => {
    const item = flowItems[index]
    if (item === undefined) return 120
    if (item.kind === 'post') return 64
    if (item.kind === 'connecting') return 68
    if (item.kind === 'running') {
      return expandedKey === `live:${item.member.chatId}` ? 320 : 68
    }
    return expandedKey === `reply:${item.entry.seq}` ? 480 : 124
  }, [expandedKey, flowItems])

  const getFlowItemKey = useCallback((index: number): string => {
    const item = flowItems[index]
    if (item === undefined) return String(index)
    if (item.kind === 'post') return `post:${item.entry.seq}`
    if (item.kind === 'reply') return `reply:${item.entry.seq}`
    if (item.kind === 'connecting') return `connecting:${item.member.chatId}`
    return `live:${item.member.chatId}`
  }, [flowItems])

  const renderFlowItem = useCallback((index: number): ReactNode => {
    const item = flowItems[index]
    if (item === undefined) return null
    if (item.kind === 'post') {
      return <GroupUserPostCard entry={item.entry} now={now} t={t} />
    }
    if (item.kind === 'reply') {
      const entry = item.entry
      const isExpanded = expandedKey === `reply:${entry.seq}`
      return (
        <GroupReplyCard
          entry={entry}
          now={now}
          expanded={isExpanded}
          defaultExpandProcess={isExpanded && expandedState?.openProcess === true}
          memberInFlight={allRunningMembers.some(m => m.chatId === entry.chatId) || optimisticPending.has(entry.chatId)}
          authorDeleted={!chatsById.has(entry.chatId)}
          supersededByRetry={entry.stopReason === 'error' && entry.inReplyToSeq > 0 && succeededReplyKeys.has(`${entry.inReplyToSeq}:${entry.chatId}`)}
          backendDisplay={chatsById.get(entry.chatId)?.backendDisplay}
          onToggleExpand={toggleExpanded}
          onOpenChat={onOpenChat}
          onQuickReply={handleQuickReply}
          onRetry={
            onRetryReply === undefined || (entry.inReplyToSeq > 0 && succeededReplyKeys.has(`${entry.inReplyToSeq}:${entry.chatId}`))
              ? undefined
              : handleRetryReply
          }
          onSelectActivity={handleSelectDomainActivity}
          onPreviewFile={onPreviewFile}
          onOpenWorkspacePath={onOpenWorkspacePath}
          sourceFor={sourceFor}
          t={t}
        />
      )
    }
    if (item.kind === 'connecting') {
      const { member, startedAt } = item
      const monotonicStartedAt = effectiveStartByChat.get(member.chatId) ?? startedAt
      return (
        <article
          className="acp-turn-row"
          style={styles.replyRow}
          data-room-connecting={member.chatId}
        >
          <ConversationTurnHeader
            dotState="ongoing"
            stillDot={!tabVisible}
            alwaysShowActions={false}
            lead={(
              <>
                <span style={styles.replyAuthor} title={member.name}>{member.name}</span>
                <MetaDot style={META_DOT_COMPACT_STYLE} />
                <span style={styles.replyCwd} title={member.cwd}>
                  {shortRepoName(member.cwd)}
                </span>
              </>
            )}
            processLabel={(
              <span style={styles.replyStatus}>
                <LiveElapsed startedAt={monotonicStartedAt} now={now} t={t} />
                <MetaDot style={META_DOT_INLINE_STYLE} />
                <span>{t('roomConnecting')}</span>
              </span>
            )}
            processExpanded={false}
            t={t}
          />
          <div style={styles.liveSummaryRow} data-room-connecting-summary="" data-room-reading-col="">
            <span style={styles.liveSummaryInner}>
              <TextShimmer active={tabVisible}>{t('roomConnectingBody', { name: member.name })}</TextShimmer>
            </span>
          </div>
        </article>
      )
    }
    const { member } = item
    const monotonicStartedAt = effectiveStartByChat.get(member.chatId) ?? member.chat.inFlight?.startedAt ?? now
    return (
      <GroupRunningMemberCard
        member={member}
        effectiveStartedAt={monotonicStartedAt}
        now={now}
        tabVisible={tabVisible}
        expanded={expandedKey === `live:${member.chatId}`}
        stopping={stoppingChats.has(member.chatId)}
        onToggleExpand={toggleExpanded}
        onOpenChat={onOpenChat}
        onQuickReply={handleQuickReply}
        onStopMember={onStopMember === undefined ? undefined : handleStopMember}
        onLiveActivity={bumpLiveTick}
        follow={tabVisible ? followTurn : undefined}
        t={t}
      />
    )
  }, [allRunningMembers, bumpLiveTick, chatsById, effectiveStartByChat, expandedKey, expandedState?.openProcess, flowItems, followTurn, handleQuickReply, handleRetryReply, handleSelectDomainActivity, handleStopMember, now, onOpenChat, onOpenWorkspacePath, onPreviewFile, onRetryReply, onStopMember, optimisticPending, sourceFor, stoppingChats, succeededReplyKeys, t, tabVisible, toggleExpanded])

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

  const canSubmit = !submitting && draft.trim() !== ''
  const composerPlaceholder = t('roomComposerPlaceholder')
  const hasDomain = source.domain !== undefined

  return (
    <section
      ref={rootRef}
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
              icon={<IconSettingsOutlineRegular size={14} />}
              aria-label={t('workbenchGroupSettingsAria')}
              title={t('workbenchGroupSettings')}
              data-room-settings=""
              onClick={onOpenGroupSettings}
            >
              {t('workbenchGroupSettings')}
            </Button>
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
            {members.slice(0, 4).map(member => {
              const isHost = activeGroup.hostChatId === member.chatId
              const isRunning = member.chat.inFlight !== undefined || optimisticPending.has(member.chatId)
              return (
                <span key={member.chatId} style={styles.memberChipGroup} data-room-member-group={member.chatId}>
                  <Pill
                    onClick={() => { appendMentionChip(member) }}
                    title={t('roomMemberPillTitle', { name: member.name, cwd: shortenDisplayPath(member.cwd) })}
                    data-room-member-pill={member.chatId}
                  >
                    <span style={styles.memberPillInner}>
                      {/* P0-2 + F02: unified chatDotState matching left rail semantics + optimistic connecting dot + still per D56. */}
                      <ChatStateDot state={optimisticPending.has(member.chatId) ? 'ongoing' : chatDotState(member.chat)} still />
                      <span style={styles.memberPillName}>{member.name}</span>
                      {isHost ? <Tag tone="info">{t('workbenchGroupHostBadge')}</Tag> : null}
                      {isRunning ? (
                        <>
                          <MetaDot style={META_DOT_COMPACT_STYLE} />
                          <span style={styles.memberPillElapsed} data-room-member-running={member.chatId}>
                            {t('roomMemberRunningBadge')}
                          </span>
                        </>
                      ) : (
                        <>
                          <MetaDot style={META_DOT_COMPACT_STYLE} />
                          <span style={styles.memberPillCwd}>
                            {shortRepoName(member.cwd)}
                          </span>
                        </>
                      )}
                    </span>
                  </Pill>
                  {member.chat.groupContextUnavailable === true ? (
                    <Tag tone="warning">
                      <span title={t('roomCodexNoticeTitle')} data-room-codex-notice={member.chatId}>
                        {t('roomCodexNotice')}
                      </span>
                    </Tag>
                  ) : null}
                </span>
              )
            })}
            {members.length > 4 ? (
              <span
                style={styles.memberStripMore}
                data-room-members-more={members.length - 4}
                title={members.slice(4).map(m => `${m.name} (${shortRepoName(m.cwd)})`).join(', ')}
              >
                {t('roomMemberStripMore', { count: members.length - 4 })}
              </span>
            ) : null}
          </div>
        ) : null}
      </header>

      <div style={styles.roomBodySplit} data-room-body-split="">
          <div style={styles.roomMainCol} data-room-main-col="">
            <div style={styles.scrollFrame} data-chat-following-tail={roomScroll.followingTail ? '' : undefined}>
              {expandedHeaderPinned && expandedCardMeta !== undefined ? (
                <div style={styles.floatingCollapseBar} data-room-pinned-collapse-bar="">
                  <div style={styles.floatingCollapseInner}>
                    <span style={styles.floatingCollapseLead}>
                      <span style={styles.replyAuthor} title={expandedCardMeta.authorName}>{expandedCardMeta.authorName}</span>
                      <MetaDot style={META_DOT_COMPACT_STYLE} />
                      <span style={styles.replyCwd} title={expandedCardMeta.cwd}>{shortRepoName(expandedCardMeta.cwd)}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      style={{ ...GHOST_LINK_STYLE, height: 22, padding: '0 8px', fontSize: FONT_SIZE_MICRO, flex: 'none' }}
                      data-room-pinned-collapse-btn=""
                      onClick={() => { setExpandedState(undefined) }}
                    >
                      {t('roomCollapseFull')}
                    </Button>
                  </div>
                </div>
              ) : null}
              <div
                ref={roomScroll.scrollRef}
                style={{ ...styles.scrollBody, ...(roomScroll.followingTail ? { overflowAnchor: 'none' } : {}) }}
                data-room-scroll=""
                onScroll={handleRoomScroll}
              >
                {snapshot.status === 'error' ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }} role="alert" data-room-load-error="">
                    <p style={styles.errorText}>{t('roomLoadError')}</p>
                    <Button size="sm" variant="outline" onClick={() => { void source.refresh() }}>{t('directChatRetry')}</Button>
                  </div>
                ) : null}

          {externalRunningMembers.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-room-external-running-list="">
              {externalRunningMembers.map(member => (
                <div key={`ext:${member.chatId}`} style={styles.externalRunningBanner} data-room-external-running={member.chatId}>
                  <div style={styles.externalRunningLead}>
                    <ChatStateDot state="ongoing" still />
                    <span style={styles.externalRunningText} title={t('roomExternalRunningNotice', { name: member.name })}>
                      {t('roomExternalRunningNotice', { name: member.name })}
                    </span>
                    {member.chat.inFlight !== undefined ? (
                      <>
                        <MetaDot style={META_DOT_COMPACT_STYLE} />
                        <span style={styles.replyStatus}>
                          <LiveElapsed startedAt={member.chat.inFlight.startedAt} now={now} t={t} />
                        </span>
                      </>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    style={GHOST_LINK_STYLE}
                    data-room-external-open={member.chatId}
                    onClick={() => { onOpenChat(member.chatId) }}
                  >
                    {t('roomOpenFullChat')}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          {snapshot.status === 'loading' && snapshot.entries.length === 0 ? (
            <div style={styles.centered} data-room-loading="">
              <p style={styles.noticeText}>{t('loading')}</p>
            </div>
          ) : snapshot.entries.length === 0 && roomRunningMembers.length === 0 ? (
            <div style={styles.centered} data-room-empty="">
              <p style={styles.centeredTitle}>
                {members.length === 0 ? t('roomEmptyNoMembersTitle') : t('roomEmptyTitle')}
              </p>
              <p style={styles.centeredBody}>
                {members.length === 0 ? t('roomEmptyNoMembers') : t('roomEmptyBody')}
              </p>
              {members.length === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }} data-room-empty-actions="">
                  {onCreateBotInGroup !== undefined ? (
                    <Button size="sm" variant="primary" data-room-empty-new-bot="" onClick={() => { onCreateBotInGroup(activeGroup) }}>
                      {t('roomEmptyNewBot')}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="outline" data-room-empty-add-bot="" onClick={onOpenGroupSettings}>
                    {t('roomEmptyAddExistingBot')}
                  </Button>
                </div>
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
            <VirtualizedFlowList
              count={flowItems.length}
              scrollRef={roomScroll.scrollRef}
              estimateSize={estimateFlowItemSize}
              getItemKey={getFlowItemKey}
              renderItem={renderFlowItem}
              gap={20}
              overscan={5}
              paddingEnd={48}
              followBottom={roomScroll.followingTail && expandedKey === undefined}
              jumpNonce={roomScroll.jumpNonce}
              resetKey={activeGroup.id}
              tailSignal={`${flowItems.length}:${lastEntrySeq}:${liveTick}`}
              virtualizerRef={roomVirtualizerRef}
              dataAttributes={{ 'data-room-stream': '' }}
            />
          )}
              </div>
              <JumpToBottomButton
                visible={!roomScroll.followingTail || frozenNewReplies > 0}
                badge={frozenNewReplies > 0 ? t('roomNewRepliesBadge', { count: frozenNewReplies }) : undefined}
                onClick={scrollRoomToBottom}
                t={t}
              />
            </div>

      <div ref={composerDockRef} style={styles.composerDock} data-room-composer="">
        {mentionOpen ? (
          <MenuSurface
            compact
            id={mentionListId}
            role="listbox"
            aria-label={t('roomMentionListAria')}
            style={styles.mentionPopover}
            data-room-mention-popover=""
          >
            {filteredMembers.length === 0 ? (
              <p style={{ ...styles.noticeText, padding: '6px 10px' }} data-room-mention-empty="">{t('roomMentionNoMatch')}</p>
            ) : (
              filteredMembers.map((member, index) => {
                const isSelected = index === activeMentionIndex
                const optId = `${mentionListId}-opt-${member.chatId}`
                return (
                  <button
                    key={member.chatId}
                    id={optId}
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
          </MenuSurface>
        ) : null}

        {postError !== undefined ? (
          <div style={styles.replyErrorRow} role="alert" data-room-post-error-wrap="">
            <p style={styles.errorText} data-room-post-error="">{postError}</p>
            {postErrorNeedsSettings ? (
              <Button size="sm" variant="outline" data-room-error-open-settings="" onClick={onOpenGroupSettings}>
                {t('roomGoToSettings')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {statusNotice !== undefined ? <p role="status" style={styles.statusNotice} data-room-status-notice="">{statusNotice}</p> : null}

        <div style={styles.composerBox}>
          <textarea
            ref={textareaRef}
            style={styles.composerInput}
            rows={2}
            value={draft}
            disabled={submitting}
            placeholder={composerPlaceholder}
            aria-label={t('roomComposerAria')}
            aria-autocomplete="list"
            aria-expanded={mentionOpen}
            aria-controls={mentionOpen ? mentionListId : undefined}
            aria-activedescendant={activeOptionId}
            data-room-input=""
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
            onChange={e => {
              setDraft(e.target.value)
              setCursorPos(e.target.selectionStart ?? e.target.value.length)
              if (postError !== undefined) setPostError(undefined)
              if (statusNotice !== undefined) setStatusNotice(undefined)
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
              if (mentionOpen) {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  if (activeQuery !== undefined) setMentionDismissedAt(activeQuery.start)
                  return
                }
                if (filteredMembers.length > 0) {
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
                }
                // P1-4: NEVER submit a half-typed post while `@` popover is open — even with 0 matches!
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  if (filteredMembers.length > 0) {
                    const chosen = filteredMembers[activeMentionIndex] ?? filteredMembers[0]
                    if (chosen !== undefined) insertMention(chosen)
                  } else if (activeQuery !== undefined) {
                    setMentionDismissedAt(activeQuery.start)
                  }
                  return
                }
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

        {/* D100 R3-1/R3-3: Keep ReplyPicker visible even when postError shows (error sits above composer) so users can switch Main Bot immediately; wire official autoFocus & selectedId. */}
        <div style={styles.composerToolbar}>
          <Menu
            open={replyPickerOpen}
            onClose={() => { setReplyPickerOpen(false) }}
            portal
            autoFocus
            side="top"
            minWidthFromAnchor
            selectedId={replyPickerSelectedId}
            items={replyPickerItems}
            onSelect={handleReplyPickerSelect}
            anchor={(
              <Button
                size="sm"
                variant="ghost"
                style={replyPickerInfo.warning ? { ...styles.replyPickerTrigger, ...styles.replyPickerTriggerWarning } : styles.replyPickerTrigger}
                disabled={members.length === 0 || (!isFollowUpMode && onUpdateGroupHost === undefined)}
                title={replyPickerInfo.title}
                aria-label={t('roomReplyPickerAria')}
                aria-haspopup="menu"
                aria-expanded={replyPickerOpen}
                data-room-reply-picker=""
                data-room-reply-target={implicitTarget?.chatId}
                data-room-reply-reason={implicitTarget?.reason}
                data-room-reply-picker-warning={replyPickerInfo.warning ? '' : undefined}
                onClick={() => { setReplyPickerOpen(v => !v) }}
              >
                <span style={styles.replyPickerLabel} data-room-reply-picker-label="">{replyPickerInfo.label}</span>
                {members.length > 0 && (isFollowUpMode || onUpdateGroupHost !== undefined) ? CHEVRON_DOWN_ICON : null}
              </Button>
            )}
          />
        </div>
      </div>
          </div>
        {hasDomain && source.domain !== undefined ? (
          <SharedDomainPanel
            domain={source.domain}
            wide
            compact={compactDomain}
            cwdByChatId={cwdByChatId}
            highlighted={domainHighlight}
            onClearBoard={source.clearBoard}
            onPurgeTask={source.purgeTask}
            onJumpToPost={handleJumpToPost}
            onPreviewFile={onPreviewFile}
            onOpenWorkspacePath={onOpenWorkspacePath}
            t={t}
          />
        ) : null}
      </div>
    </section>
  )
}
