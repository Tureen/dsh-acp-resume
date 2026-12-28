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
import { createPortal } from 'react-dom'
import type { Virtualizer } from '@tanstack/react-virtual'
import { BotAvatar, type BotAvatarBadgeKind } from './bot-avatar.tsx'
import { ChatSettingsForm } from './ChatSettings.tsx'
import { DetailMarkdown } from './detail-markdown.tsx'
import { GroupMemberMenu, type GroupMemberMenuItem } from './group-member-menu.tsx'
import {
  PaneResizeHandle,
  RIGHT_PANE_DEFAULT_COMPACT_WIDTH,
  RIGHT_PANE_MAX,
  RIGHT_PANE_MIN,
} from './workbench-panes.tsx'
import { AcpMarkdownLinks, resolveChatFilePath, type OpenWorkspacePathFn, type WorkbenchAttachmentPreviewTarget, type WorkbenchFilePreviewRequest } from './markdown-links.tsx'
import { RoomActivityChips, SharedDomainPanel, type SharedDomainFocusBotInfo, type SharedDomainHandoffMember, type SharedDomainHighlight } from './SharedDomainPanel.tsx'
import { chatDotState, ChatStateDot, LiveElapsed } from './ChatsPanel.tsx'
import {
  CONVERSATION_BODY_TYPOGRAPHY,
  ConversationTurnHeader,
  ConversationUserRow,
  FloatingViewportCorner,
  FlowTurnRail,
  JumpToBottomButton,
  READING_COLUMN_STYLE,
  UserPostAttachmentFileChip,
  useContinuousChatScroll,
  VirtualizedFlowList,
  type FlowTurnRailItem,
} from './conversation-flow.tsx'
import { extractReplySummary, extractUserPostPreview, stripLeadingRoutingMentions } from './room-reply-card.ts'
import { filterMentionCandidates } from './mention-pinyin.ts'
import { isBackendFaultReply } from './backend-fault-reply.ts'
import { buildOrderedRoomFlowItems, isPostSteeredFor, type OrderedRoomFlowItem } from './room-flow-order.ts'
import { ContextRingIcon, formatUsedPercent, UsageBar, usagePercentOf, usageVisible } from './turn-status.tsx'
import { formatWorkbenchActionError, hasStructuredStartError, WorkbenchErrorBanner, type WorkbenchErrorDisplay } from './workbench-error.tsx'
import { groupDraftKey, groupFocusDraftKey, readComposerDraft, writeComposerDraft } from './draft-storage.ts'
import type { FollowTurn } from './live-source.ts'
import type { LiveFrame } from '../live-buffer.ts'
import { isContextCompactedDrop, type ToolKindName, type TurnUsage } from '../turn-events.ts'
import { resolveImplicitGroupReplyTarget } from '../group-reply-target.ts'
import { extractReplyHandoffProposals, parseRoomMentions, stripRoutableAtSigns, type AmbiguousMention, type MentionCandidate } from '../room-mentions.ts'
import {
  GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY,
  MEMBER_REPLY_SEEN_DWELL_MS,
  isMemberReplyCardVisible,
  parseGroupMemberSeenSeqs,
  readGroupMemberSeenSeqs,
  readGroupSeenSeqs,
  writeGroupMemberSeenSeqs,
  type GroupMemberSeenSeqs,
} from './group-seen-storage.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  CARD_HOVER_FOOTER_CLASS,
  CARD_HOVER_FOOTER_STYLE,
  FileTypeIcon,
  FONT_SIZE_BODY,
  FONT_SIZE_HEADING,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCopyOutlineRegular,
  IconEllipsisOutlineRegular,
  IconSettingsOutlineRegular,
  IconSparkleRegular,
  IconStopFillRegular,
  IconThinkOutlineRegular,
  ImageLightbox,
  META_DOT_COMPACT_STYLE,
  META_DOT_INLINE_STYLE,
  MarkdownCompactStyle,
  Menu,
  MenuSurface,
  MetaDot,
  Modal,
  Pill,
  SECONDARY_INLINE_TEXT_STYLE,
  SECONDARY_ROW_TEXT_STYLE,
  Tag,
  TextShimmer,
  useInView,
  type MenuEntry,
} from './panel-chrome.tsx'
import { formatHybridTime, formatPanelDuration, formatSettledDuration, formatTurnTime, formatTurnTimeTitle } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import {
  classifyQueuedBackups,
  mergeQueuedItemsToDraft,
  QUEUED_MERGE_SEPARATOR,
  readQueuedBackups,
  removeQueuedBackupById,
  removeQueuedBackupsByIds,
  removeQueuedBackupsForChat,
  resolvedQueueIdsFrom,
  toQueuedBackupEntry,
  upsertQueuedBackups,
  type QueuedItemPayload,
} from './queued-draft-backup.ts'
import { clearRestoredAttachments, rememberRestoredAttachments, useRestoredAttachmentsDraft } from './restored-attachments.ts'
import { toolIcon, TurnBlocks, type ViewBlock } from './turn-blocks.tsx'
import type {
  ChatSettingsActions,
  DetailSource,
  FullEntry,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupChangedFile,
  PanelGroupHandoff,
  PanelGroupHandoffPolicy,
  PanelGroupRecord,
  PanelGroupReplyPost,
  PanelGroupRoomEntry,
  PanelGroupUserAsk,
  PanelGroupUserPost,
  PanelQueuedDropNotice,
  PanelQueuedSend,
} from './face.ts'

const STOP_ICON = <IconStopFillRegular size={11} />
const MORE_ICON = <IconEllipsisOutlineRegular size={13} />
const COPY_ICON = <IconCopyOutlineRegular size={13} />
const CHECK_ICON = <IconCheckOutlineRegular size={13} />
const CHEVRON_DOWN_ICON = <IconChevronDownOutlineRegular size={11} />

const ROOM_HEADER_MEMBER_MENU_TRIGGER_STYLE: CSSProperties = {
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 3,
  height: 24,
  padding: '0 8px',
  borderRadius: 999,
  border: '0.5px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'inherit',
  fontSize: FONT_SIZE_MICRO,
  fontWeight: 500,
  lineHeight: '18px',
  fontVariantNumeric: 'tabular-nums',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}
const ROOM_HEADER_MEMBER_MENU_TRIGGER_RUNNING_STYLE: CSSProperties = {
  ...ROOM_HEADER_MEMBER_MENU_TRIGGER_STYLE,
  border: '0.5px solid var(--dsw-alias-state-business-primary)',
  color: 'var(--dsw-alias-state-business-primary)',
}
const ROOM_HEADER_MEMBER_MENU_TRIGGER_UNREAD_STYLE: CSSProperties = {
  ...ROOM_HEADER_MEMBER_MENU_TRIGGER_STYLE,
  border: '0.5px solid var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-state-success-primary)',
}
const ROOM_HEADER_MEMBER_PILL_UNREAD_STYLE: CSSProperties = {
  border: '1px solid var(--dsw-alias-state-success-primary)',
  background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)',
}
const FOCUS_SWITCHER_TRIGGER_DATA: Readonly<Record<string, string>> = { 'data-focus-member-switcher': '' }
const FOCUS_SWITCHER_MENU_DATA: Readonly<Record<string, string>> = { 'data-focus-member-switcher-menu': '' }

/**
 * Preserve fixed Group Room member join order in the top bar (D204-B, 2.4.2):
 * clicking an unread green chip or completing a turn never teleports chips under the cursor;
 * running / unread states remain visible via chip border/styling and the `成员 N ▾` aggregate trigger.
 */
export function orderRoomHeaderMembers<T>(
  members: readonly T[],
  _isRunning?: (member: T) => boolean,
  _isUnread?: (member: T) => boolean,
): readonly T[] {
  return [...members]
}

/**
 * Compute how many member chips fit inside `containerWidth` (single row, 2.1.2 B):
 * - Layout-less container (`<= 0`, e.g. jsdom) or all chips fit -> returns `chipWidths.length`.
 * - Otherwise reserves `overflowTriggerWidth + gap` on the right and greedily packs from index 0
 *   (which is running-first), so folded members are strictly non-running whenever running chips fit.
 */
export function computeVisibleMemberCount(
  containerWidth: number,
  chipWidths: readonly number[],
  overflowTriggerWidth: number,
  gap = 6,
): number {
  const n = chipWidths.length
  if (n === 0 || containerWidth <= 0) return n
  const reservedWithMenu = overflowTriggerWidth > 0 ? overflowTriggerWidth + gap : 0
  let totalAll = 0
  for (let i = 0; i < n; i += 1) {
    totalAll += (i > 0 ? gap : 0) + Math.max(0, chipWidths[i]!)
  }
  if (totalAll + reservedWithMenu <= containerWidth) return n

  const budget = Math.max(0, containerWidth - reservedWithMenu)
  let used = 0
  let count = 0
  for (let i = 0; i < n; i += 1) {
    const nextW = (count > 0 ? gap : 0) + Math.max(0, chipWidths[i]!)
    if (used + nextW <= budget) {
      used += nextW
      count += 1
    } else {
      break
    }
  }
  return Math.max(1, count)
}

function estimateMemberChipWidth(name: string, hasCwdDiff: boolean): number {
  let textW = 0
  for (const ch of name) {
    textW += ch.charCodeAt(0) > 127 ? 12 : 7
  }
  return Math.min(220, 44 + Math.min(148, textW) + (hasCwdDiff ? 58 : 0))
}

/** Format a Group Room 1-line system notice cleanly across all three D110 events. */
function formatRoomSystemNoticeText(
  t: PanelTranslate,
  entry: Extract<PanelGroupRoomEntry, { readonly kind: 'system' }>,
): string {
  if (entry.event === 'handoff-approved' || entry.event === 'handoff-queued' || entry.event === 'handoff-cancelled') {
    return entry.summary ?? t('roomHandoffApproved', { name: entry.authorName })
  }
  if (entry.event === 'session-rebuilt') {
    return t('roomSystemSessionRebuilt', { name: entry.authorName })
  }
  if (entry.event === 'task-transferred') {
    return t('roomSystemTaskTransferred', { summary: entry.summary ?? `${entry.taskId ?? ''} → ${entry.authorName}` })
  }
  if (entry.event === 'member-closed-bg-work') {
    return t('roomSystemMemberClosedBgWork', { name: entry.authorName })
  }
  if (entry.event === 'member-released-out-of-turn-cap') {
    const hours = entry.hours ?? Math.max(1, Math.round((entry.minutes ?? 60) / 60))
    return t('roomSystemOutOfTurnCap', { name: entry.authorName, hours })
  }
  if (entry.count !== undefined && entry.count > 1) {
    return t('roomSystemBgActivityCount', { name: entry.authorName, count: entry.count, summary: entry.summary ?? '' })
  }
  return t('roomSystemBgActivity', { name: entry.authorName, summary: entry.summary ?? '' })
}

/**
 * Read-only modal displaying a 1.9.3 legacy pre-group chat belonging to a grouped Bot (D109 §1 / D110 review).
 * Subscribes to `source` only while mounted so closed modals have zero background polling cost.
 */
function LegacyPreGroupHistoryModal({
  open,
  botName,
  chatId,
  source,
  onClose,
  t,
}: {
  readonly open: boolean
  readonly botName: string
  readonly chatId: string
  readonly source: DetailSource
  readonly onClose: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const subscribe = open ? source.subscribe : NOOP_SUBSCRIBE
  const snap = useSyncExternalStore(subscribe, source.getSnapshot)
  const turns = useMemo(
    () => snap.entries.filter((e): e is Extract<typeof snap.entries[number], { readonly kind: 'turn' }> => e.kind === 'turn'),
    [snap.entries],
  )
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('roomFocusLegacyHistoryTitle', { name: botName })}
      closeLabel={t('dismiss')}
    >
      <div
        data-focus-legacy-history-modal={chatId}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          maxHeight: '65vh',
          overflowY: 'auto',
          padding: '4px 2px',
        }}
      >
        {snap.status === 'loading' && turns.length === 0 ? (
          <p style={{ margin: 0, fontSize: FONT_SIZE_SECONDARY, color: 'var(--dsw-alias-label-tertiary)' }}>
            {t('loading')}
          </p>
        ) : turns.length === 0 ? (
          <p style={{ margin: 0, fontSize: FONT_SIZE_SECONDARY, color: 'var(--dsw-alias-label-tertiary)' }}>
            {t('roomFocusLegacyHistoryEmpty')}
          </p>
        ) : (
          turns.map(turn => (
            <div
              key={turn.seq}
              data-legacy-turn={turn.seq}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingBottom: 12,
                borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
              }}
            >
              <div style={{ fontSize: FONT_SIZE_SMALL, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' }}>
                {turn.message}
              </div>
              {turn.output !== '' ? (
                <DetailMarkdown text={turn.output} t={t} />
              ) : (
                <p style={{ margin: 0, fontSize: FONT_SIZE_SECONDARY, color: 'var(--dsw-alias-label-tertiary)' }}>
                  {t('roomReplyEmptyText')}
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </Modal>
  )
}

/** Resolved group member combining `GroupMember`, `PanelChat`, and optional `PanelBotProfile`. */
export interface ResolvedRoomMember {
  readonly chatId: string
  readonly name: string
  readonly botId?: string
  readonly avatar?: string
  readonly model?: string
  readonly effort?: string
  readonly cwd: string
  readonly roleHint?: string
  readonly backendDisplay?: string
  readonly errorAcknowledged?: true
  readonly chat: PanelChat
}

function avatarBadgeForMember(
  chat: PanelChat,
  optimisticPending: boolean,
  errorAcknowledged?: boolean,
): BotAvatarBadgeKind {
  if (chat.inFlight !== undefined || optimisticPending) return 'running'
  if (errorAcknowledged === true) return 'idle'
  const dot = chatDotState(chat)
  if (dot === 'error') return 'error'
  if (dot === 'warning') return 'needs-you'
  return 'idle'
}

/** Detect an active `@query` or full-width `＠query` mention token ending at `cursor` in `text` (D113 A8). */
export function findActiveMentionQuery(text: string, cursor: number): { readonly start: number; readonly query: string } | undefined {
  const before = text.slice(0, cursor)
  const atIndex = Math.max(before.lastIndexOf('@'), before.lastIndexOf('＠'))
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
  explicitTargetChatIds?: readonly string[],
): {
  readonly targets: readonly ResolvedRoomMember[]
  readonly unknownLeadingMention?: string
  readonly ambiguousMentions: readonly AmbiguousMention[]
} {
  if (text === '' || members.length === 0) return { targets: [], ambiguousMentions: [] }
  const parsed = parseRoomMentions(
    text,
    members.map(m => ({ chatId: m.chatId, name: m.name, ...(m.botId === undefined ? {} : { botId: m.botId }) })),
    explicitTargetChatIds,
  )
  const byId = new Map(members.map(m => [m.chatId, m]))
  const targets: ResolvedRoomMember[] = []
  for (const id of parsed.chatIds) {
    const member = byId.get(id)
    if (member !== undefined) targets.push(member)
  }
  return {
    targets,
    ...(parsed.unknownLeadingMention === undefined ? {} : { unknownLeadingMention: parsed.unknownLeadingMention }),
    ambiguousMentions: parsed.ambiguousMentions ?? [],
  }
}

/**
 * Dynamic, honest connecting-card copy based on process state and idle release time (1.9.4):
 * - First-ever turn on a non-live chat: "首次连接 <名>…"
 * - Released after idle with known `releasedAt`: "唤醒 <名>（空闲了 N 分钟）…"
 * - Released without `releasedAt` (e.g. after DSH restart): "重新连接 <名>…"
 * - Warm live process: "正在唤醒 <名>…"
 */
export function formatConnectingCopy(member: ResolvedRoomMember, now: number, t: PanelTranslate): string {
  if (!member.chat.active) {
    if ((member.chat.turnCount ?? 0) === 0) {
      return t('roomConnectingFirstTime', { name: member.name })
    }
    if (member.chat.releasedAt !== undefined && Number.isFinite(member.chat.releasedAt) && now >= member.chat.releasedAt) {
      const minutes = Math.max(1, Math.round((now - member.chat.releasedAt) / 60_000))
      return t('roomConnectingIdleMinutes', { name: member.name, minutes })
    }
    return t('roomConnectingReconnect', { name: member.name })
  }
  return t('roomConnectingWarm', { name: member.name })
}

/** Back-compat helper returning matched members only. */
export function detectMentionedMembers(text: string, members: readonly ResolvedRoomMember[]): readonly ResolvedRoomMember[] {
  return analyzeMentionPreview(text, members).targets
}

/**
 * Strip `steer` blocks (already rendered verbatim as user post bubbles above in the room stream, D105)
 * AND strip trailing final answer `text` block(s) already rendered in the reply card body (D100 P0-1)
 * so expanding "Show process" never duplicates either the user's steer or the Bot's final answer.
 */
export function extractProcessBlocks(blocks: readonly ViewBlock[], hasMainOutput: boolean): readonly ViewBlock[] {
  const withoutSteer = blocks.filter(b => b.kind !== 'steer')
  if (!hasMainOutput || withoutSteer.length === 0) return withoutSteer
  let end = withoutSteer.length
  while (end > 0 && withoutSteer[end - 1]?.kind === 'text') {
    end -= 1
  }
  return end === withoutSteer.length ? withoutSteer : withoutSteer.slice(0, end)
}

/** Authoritative final reply section and true-truncation flag shared across Group Room, Focus Direct, and Copy (D166). */
export interface ResolvedFinalReply {
  readonly text: string
  readonly truncated: boolean
}

const REPLY_DISK_CAP_CHARS = 32_768

/**
 * Resolve the single authoritative final text section for a settled reply (D166):
 * - When `rawBlocks`'s last non-empty `text` block was NOT truncated, use it as-is.
 * - When it WAS truncated (e.g. `fitTextHead` inside `turn-log.ts`'s 128 KiB record cap on older or bulky-tool turns),
 *   hydrate from the fuller complete source (`entry.finalText` -> `fullTurnOutput`/`entry.output`), clearing the false
 *   "后文已省略" notice unless the authoritative source itself was truly clipped (`outputTruncated` / `finalTextTruncated`).
 */
export function resolveAuthoritativeFinalReply(params: {
  readonly rawBlocks: readonly ViewBlock[]
  readonly finalText?: string
  readonly finalTextTruncated?: boolean
  readonly output: string
  readonly fullTurnOutput?: string
  readonly outputTruncated?: boolean
}): ResolvedFinalReply {
  const { rawBlocks, finalText, finalTextTruncated, output, fullTurnOutput, outputTruncated } = params
  let lastBlock: Extract<ViewBlock, { kind: 'text' }> | undefined
  let textBlockCount = 0
  for (let i = 0; i < rawBlocks.length; i += 1) {
    const b = rawBlocks[i]
    if (b !== undefined && b.kind === 'text' && b.text.trim() !== '') {
      textBlockCount += 1
      lastBlock = b
    }
  }
  const fullOutput = fullTurnOutput !== undefined && fullTurnOutput.length > output.length ? fullTurnOutput : output
  const hasFinalText = typeof finalText === 'string' && finalText.trim() !== ''
  const finalSourceTruncated = hasFinalText
    ? (finalTextTruncated === true || (outputTruncated === true && Array.from(finalText).length >= REPLY_DISK_CAP_CHARS))
    : outputTruncated === true

  let candidateFinal: string
  if (hasFinalText) {
    candidateFinal = finalText
  } else if (lastBlock === undefined || textBlockCount <= 1) {
    candidateFinal = fullOutput
  } else if (lastBlock.truncated === 'head' && lastBlock.text !== '') {
    const idx = fullOutput.lastIndexOf(lastBlock.text)
    candidateFinal = idx >= 0 ? fullOutput.slice(idx) : lastBlock.text
  } else {
    candidateFinal = lastBlock.text
  }

  if (lastBlock === undefined) {
    return { text: candidateFinal, truncated: finalSourceTruncated }
  }
  if (lastBlock.truncated === undefined) {
    const stillTruncated = finalSourceTruncated && lastBlock.text.length <= candidateFinal.length
    return { text: lastBlock.text, truncated: stillTruncated }
  }
  if (candidateFinal.trim() !== '' && candidateFinal.length > lastBlock.text.length) {
    return { text: candidateFinal, truncated: finalSourceTruncated }
  }
  return { text: lastBlock.text, truncated: true }
}

/**
 * Hydrate the last non-empty `text` block in `rawBlocks` with {@link ResolvedFinalReply} so Group Room expanded
 * (`<TurnBlocks>`) and Focus Direct (`splitChronologicalRuns`) always display identical full text and show
 * "后文已省略" ONLY on genuine truncation (D166). Returns `rawBlocks` unchanged by reference when no edit is needed.
 */
export function hydrateChronologicalBlocks(
  rawBlocks: readonly ViewBlock[],
  resolvedFinal: ResolvedFinalReply,
): readonly ViewBlock[] {
  let lastTextIdx = -1
  for (let i = rawBlocks.length - 1; i >= 0; i -= 1) {
    const b = rawBlocks[i]
    if (b !== undefined && b.kind === 'text' && b.text.trim() !== '') {
      lastTextIdx = i
      break
    }
  }
  if (lastTextIdx < 0) return rawBlocks
  const lastBlock = rawBlocks[lastTextIdx] as Extract<ViewBlock, { kind: 'text' }>
  const nextTruncated: 'head' | 'tail' | undefined = resolvedFinal.truncated
    ? (lastBlock.truncated === true ? 'tail' : (lastBlock.truncated ?? 'head'))
    : undefined
  const nextText = resolvedFinal.text.trim() !== '' && resolvedFinal.text.length >= lastBlock.text.length
    ? resolvedFinal.text
    : lastBlock.text
  if (nextText === lastBlock.text && nextTruncated === lastBlock.truncated) {
    return rawBlocks
  }
  const hydrated: ViewBlock[] = rawBlocks.slice()
  hydrated[lastTextIdx] = nextTruncated === undefined
    ? { kind: 'text', text: nextText }
    : { kind: 'text', text: nextText, truncated: nextTruncated }
  return hydrated
}

/** One chronological run inside a Focus Direct segment: either a contiguous process run or visible prose text (D131 / D166). */
export type FocusChronologicalRun =
  | { readonly kind: 'process'; readonly blocks: readonly ViewBlock[] }
  | { readonly kind: 'text'; readonly text: string; readonly truncated?: 'head' | 'tail' }

/**
 * Partition non-steer blocks strictly in arrival order into alternating process runs (collapsible 1-line
 * fold) and visible text runs (DSH `foldedReplies: 'all'`). Never moves earlier text below later tools.
 */
export function splitChronologicalRuns(blocks: readonly ViewBlock[]): readonly FocusChronologicalRun[] {
  const runs: Array<{ kind: 'process'; blocks: ViewBlock[] } | { kind: 'text'; text: string; truncated?: 'head' | 'tail' }> = []
  for (const b of blocks) {
    if (b.kind === 'steer') continue
    if (b.kind === 'text') {
      if (b.text.trim() === '') continue
      const part: 'head' | 'tail' | undefined = b.truncated === 'head' ? 'head' : (b.truncated === true || b.truncated === 'tail' ? 'tail' : undefined)
      const prev = runs.at(-1)
      if (prev?.kind === 'text') {
        prev.text += b.text
        if (part !== undefined) prev.truncated = part
      } else {
        runs.push(part === undefined ? { kind: 'text', text: b.text } : { kind: 'text', text: b.text, truncated: part })
      }
    } else {
      const prev = runs.at(-1)
      if (prev?.kind === 'process') prev.blocks.push(b)
      else runs.push({ kind: 'process', blocks: [b] })
    }
  }
  return runs
}

/** One chronological segment of a Focus Direct turn split on `{ kind: 'steer' }` blocks (D130 D1). */
export interface FocusTurnSegment {
  readonly index: number
  readonly steer?: Extract<ViewBlock, { readonly kind: 'steer' }>
  readonly blocks: readonly ViewBlock[]
  readonly processBlocks: readonly ViewBlock[]
  readonly trailingText: string
}

/**
 * Split a single turn's `TurnTimeline` / `TurnLogEntry` blocks on `{ kind: 'steer' }` boundaries
 * for Focus Direct segmented rendering (D130 D1, aligned with DSH `hasInterleavedInput`).
 * Preserves exact chronological order so in-progress tools remain in the upper segment above the
 * steer bubble while post-steer thoughts/tools/replies grow below.
 */
export function splitFocusTurnSegments(blocks: readonly ViewBlock[]): readonly FocusTurnSegment[] {
  const rawSegments: Array<{
    readonly steer?: Extract<ViewBlock, { readonly kind: 'steer' }>
    readonly blocks: ViewBlock[]
  }> = [{ blocks: [] }]
  for (const block of blocks) {
    if (block.kind === 'steer') {
      rawSegments.push({ steer: block, blocks: [] })
    } else {
      rawSegments[rawSegments.length - 1]!.blocks.push(block)
    }
  }
  return rawSegments.map((seg, index) => {
    let textStart = seg.blocks.length
    while (textStart > 0 && seg.blocks[textStart - 1]?.kind === 'text') {
      textStart -= 1
    }
    const processBlocks = textStart === seg.blocks.length ? seg.blocks : seg.blocks.slice(0, textStart)
    const trailingText = seg.blocks
      .slice(textStart)
      .map(b => (b.kind === 'text' ? b.text : ''))
      .join('')
    return {
      index,
      ...(seg.steer === undefined ? {} : { steer: seg.steer }),
      blocks: seg.blocks,
      processBlocks,
      trailingText,
    }
  })
}

/** One compact step line shown inside the fixed-height running tail window (D105). */
/** Phase 3.6: Collapsed running tail window metrics derived directly from expanded TurnBlocks rows (6 visible rows). */
export const LIVE_TAIL_ROW_HEIGHT = 28
export const LIVE_TAIL_ROW_GAP = 4
export const LIVE_TAIL_VISIBLE_ROWS = 6
export const LIVE_TAIL_PADDING_Y = 12
/** Exact formula: 6 * 28 + 5 * 4 + 12 = 200px (D124 Plan C: adaptive maxHeight cap). */
export const LIVE_TAIL_WINDOW_HEIGHT =
  LIVE_TAIL_VISIBLE_ROWS * LIVE_TAIL_ROW_HEIGHT
  + (LIVE_TAIL_VISIBLE_ROWS - 1) * LIVE_TAIL_ROW_GAP
  + LIVE_TAIL_PADDING_Y

/** D112 condition ② (2.1.1 revision) + D124 Plan C: At most 4 visible running cards breathe simultaneously. */
export const MAX_BREATHING_RUNNING_CARDS = 4

/**
 * D124 Plan C: Derive human-readable running phase label key from the active TurnTimeline blocks.
 * Active in-progress tool takes precedence; otherwise inspect the latest non-steer block.
 */
export function runningPhaseLabelKey(
  blocks: readonly ViewBlock[] | undefined,
): 'roomRunningPhaseTool' | 'roomRunningPhaseThought' | 'roomRunningPhaseReply' | 'dotTitleRunning' {
  if (blocks === undefined || blocks.length === 0) return 'dotTitleRunning'
  let latest: ViewBlock | undefined
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i]!
    if (b.kind === 'steer') continue
    if (b.kind === 'tool' && (b.status === 'in_progress' || b.status === 'pending')) {
      return 'roomRunningPhaseTool'
    }
    if (latest === undefined) latest = b
  }
  if (latest === undefined) return 'dotTitleRunning'
  if (latest.kind === 'tool') return 'roomRunningPhaseTool'
  if (latest.kind === 'thought') return 'roomRunningPhaseThought'
  if (latest.kind === 'text' && latest.text.trim() !== '') return 'roomRunningPhaseReply'
  return 'dotTitleRunning'
}

export interface LiveTailLine {
  readonly key: string
  readonly kind: 'tool' | 'thought' | 'text' | 'waiting'
  readonly text: string
  readonly toolKind?: ToolKindName
  readonly durationMs?: number
  readonly running: boolean
  readonly failed: boolean
}

function cleanLiveStepLine(raw: string): string {
  return raw
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Build chronological multi-line process steps for a running Group Room Bot card (D105 + Phase 3.6):
 * - Strips `steer` blocks and noise prefixes (`正在回复…` / `思考中…`), keeping full text (horizontal width ellipsis only).
 * - Preserves `toolKind` and settled duration so collapsed rows share the exact icon/typography/duration grammar of expanded `TurnBlocks`.
 */
export function extractLiveTailLines(
  blocks: readonly ViewBlock[] | undefined,
  t: PanelTranslate,
  maxLines = 18,
): readonly LiveTailLine[] {
  if (blocks === undefined || blocks.length === 0) {
    return [{ key: 'waiting', kind: 'waiting', text: t('liveWaiting'), running: true, failed: false }]
  }
  const out: LiveTailLine[] = []
  const pushLine = (item: LiveTailLine): void => {
    if (item.text === '') return
    const prev = out.at(-1)
    if (prev !== undefined && prev.text === item.text && prev.kind === item.kind) {
      out[out.length - 1] = item
      return
    }
    out.push(item)
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!
    if (block.kind === 'steer') continue
    if (block.kind === 'tool') {
      const title = cleanLiveStepLine(block.title?.trim() || '') || t('roomRunningStatus')
      const running = block.status === 'in_progress' || block.status === 'pending'
      const durationMs = !running && block.startedAt !== undefined && block.endedAt !== undefined && block.endedAt >= block.startedAt
        ? block.endedAt - block.startedAt
        : undefined
      pushLine({
        key: `tool:${block.toolCallId}:${i}`,
        kind: 'tool',
        text: title,
        ...(block.toolKind === undefined ? {} : { toolKind: block.toolKind }),
        ...(durationMs === undefined ? {} : { durationMs }),
        running,
        failed: block.status === 'failed',
      })
      continue
    }
    if (block.kind === 'thought') {
      const lines = block.text.split('\n').map(l => cleanLiveStepLine(l)).filter(Boolean)
      if (lines.length > 0) {
        const durationMs = block.startedAt !== undefined && block.endedAt !== undefined && block.endedAt >= block.startedAt
          ? block.endedAt - block.startedAt
          : undefined
        pushLine({
          key: `thought:${i}`,
          kind: 'thought',
          text: lines[lines.length - 1]!,
          ...(durationMs === undefined ? {} : { durationMs }),
          running: false,
          failed: false,
        })
      }
      continue
    }
    if (block.kind === 'text') {
      const lines = block.text.split('\n').map(l => cleanLiveStepLine(l)).filter(Boolean)
      const tailSlice = lines.slice(-2)
      for (let j = 0; j < tailSlice.length; j += 1) {
        pushLine({
          key: `text:${i}:${j}`,
          kind: 'text',
          text: tailSlice[j]!,
          running: false,
          failed: false,
        })
      }
    }
  }
  if (out.length === 0) {
    return [{ key: 'waiting', kind: 'waiting', text: t('liveWaiting'), running: true, failed: false }]
  }
  return out.length > maxLines ? out.slice(-maxLines) : out
}

/** Single-line live activity summary helper (retains compat with existing unit callers). */
export function summarizeLiveActivity(blocks: readonly ViewBlock[] | undefined, t: PanelTranslate): string {
  const lines = extractLiveTailLines(blocks, t)
  const active = [...lines].reverse().find(l => l.running)
  return active?.text ?? lines.at(-1)?.text ?? t('roomRunningStatus')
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
    if (code === 'acp-resume/queue-limit') {
      const max = typeof details?.['max'] === 'number' && Number.isFinite(details['max']) ? details['max'] : 3
      const rawName = typeof details?.['name'] === 'string' && details['name'].trim() !== '' ? details['name'].trim() : 'Bot'
      return t('roomQueueLimitError', { target: rawName, max })
    }
    const backendName = typeof details?.['backend'] === 'string' && details['backend'].trim() !== '' ? details['backend'].trim() : undefined
    if (code === 'acp-resume/image-steer-unsupported') {
      return backendName !== undefined ? t('roomImageSteerUnsupportedByBackend', { backend: backendName }) : t('roomImageSteerUnsupported')
    }
    if (code === 'acp-resume/file-steer-unsupported') {
      return backendName !== undefined ? t('roomFileSteerUnsupportedByBackend', { backend: backendName }) : t('roomFileSteerUnsupported')
    }
    if (code === 'acp-resume/group-image-error') {
      const reason = typeof details?.['reason'] === 'string' ? details['reason'] : ''
      if (reason === 'too-large') return t('roomImageTooLarge', { name: '' })
      if (reason === 'unsupported-type') return t('roomImageUnsupportedType')
      if (reason === 'unsupported-backend') return t('roomImageUnsupportedByBackend')
      if (reason === 'not-found') return t('roomImageExpiredError')
      return t('roomImageUploadFailed')
    }
    if (code === 'acp-resume/group-file-error') {
      const reason = typeof details?.['reason'] === 'string' ? details['reason'] : ''
      if (reason === 'too-large') return t('roomFileTooLarge', { name: '' })
      if (reason === 'unsupported-backend') return t('roomFileUnsupportedByBackend')
      if (reason === 'not-found') return t('roomFileExpiredError')
      return t('roomFileUploadFailed')
    }
    if (code === 'acp-resume/unknown-mention') {
      const mention = typeof details?.['mention'] === 'string' && details['mention'] !== '' ? details['mention'] : ''
      return mention !== '' ? t('roomUnknownMentionError', { mention: shortDisplayName(mention, 24) }) : t('roomPostError')
    }
    if (code === 'acp-resume/ambiguous-mention') {
      const mention = typeof details?.['mention'] === 'string' && details['mention'] !== '' ? details['mention'] : ''
      const count = typeof details?.['count'] === 'number' && Number.isFinite(details['count']) ? details['count'] : 2
      return mention !== '' ? t('roomAmbiguousMentionError', { mention: shortDisplayName(mention, 24), count }) : t('roomPostError')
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
  if (hasStructuredStartError(error)) {
    return formatWorkbenchActionError(error, t).summary
  }
  return t('roomPostError')
}

function mapRoomPostErrorDisplay(error: unknown, t: PanelTranslate): WorkbenchErrorDisplay {
  const mapped = mapRoomPostError(error, t)
  if (hasStructuredStartError(error)) {
    const formatted = formatWorkbenchActionError(error, t)
    return formatted
  }
  return { summary: mapped }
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
    flexWrap: 'nowrap',
    gap: 6,
    minWidth: 0,
    overflow: 'hidden',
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
  replyRow: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '2px 2px 12px 0',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    overflow: 'clip',
  },
  // 1.9.4.1 Bug ④: Identical padding in collapsed & expanded states so avatar/name never shift horizontally or vertically.
  replyStickyHeader: {
    display: 'block',
    borderRadius: 6,
    padding: '4px 8px',
  },
  replyHeaderExpanded: {
    display: 'block',
    background: 'var(--dsw-alias-bg-layer-1)',
    borderRadius: 6,
    padding: '4px 8px',
    cursor: 'pointer',
  },
  // D114/1.9.8 + D124 Plan C: Expanded running process box stays borderless & transparent,
  // growing naturally with content instead of forcing an empty 200px gap.
  liveExpandedBox: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '4px 28px 4px 0',
    borderRadius: 0,
    background: 'transparent',
    border: 'none',
    boxSizing: 'border-box',
  },
  focusMemberSwitcherBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    padding: '0 8px 0 4px',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    cursor: 'pointer',
    minWidth: 0,
    maxWidth: '100%',
  },
  focusMemberSwitcherMenu: {
    minWidth: 216,
    maxWidth: 280,
    maxHeight: 280,
    overflowY: 'auto',
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  focusMemberSwitcherItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
    padding: '5px 8px',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    textAlign: 'left',
    cursor: 'pointer',
    minWidth: 0,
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
    flex: '1 1 auto',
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
    maxWidth: 'min(320px, 100%)',
    minWidth: 0,
  },
  deliverableCountLabel: {
    whiteSpace: 'nowrap',
    flexShrink: 0,
    fontSize: FONT_SIZE_MICRO,
  },
  deliverableLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: '0 1 auto',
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
    fontWeight: 500,
    color: 'var(--dsw-alias-label-primary)',
    minWidth: 40,
    flex: '0 1 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Phase 3.6 (D112 revision): Running card carries NO decorative 2px blue left border;
  // activity is signaled by live tail scrolling + header status + stop button + 1 terminal caret.
  runningCardRow: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '2px 2px 12px 2px',
    borderBottom: '0.5px solid var(--dsw-alias-border-l1)',
  },
  // D135 B-followup: Settled reply card embeds inline chips + bottom-right actions inside card body wrap (ZERO standalone footer row).
  replyBodyWrap: {
    ...READING_COLUMN_STYLE,
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    minWidth: 0,
  },
  replyInlineMetaRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    minWidth: 0,
    minHeight: 22,
  },
  replyCornerActions: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    zIndex: 2,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    pointerEvents: 'none',
  },
  replyCornerAlways: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    background: 'var(--dsw-alias-bg-base)',
    borderRadius: 6,
    padding: '1px 2px',
    pointerEvents: 'auto',
  },
  replyCornerHover: {
    ...CARD_HOVER_FOOTER_STYLE,
    background: 'var(--dsw-alias-bg-base)',
    borderRadius: 6,
    padding: '1px 4px',
    pointerEvents: 'auto',
  },
  replyFooterTime: {
    flex: 'none',
    marginLeft: 'auto',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  replyCwd: {
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
    flex: '0 2 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  replyHandoffFromTag: {
    display: 'inline-block',
    maxWidth: 128,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    verticalAlign: 'bottom',
  },
  replyStatus: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  // D124 Plan C: Running card header status uses brand blue for instant visual separation from settled gray cards.
  replyStatusRunning: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    color: 'var(--dsw-alias-state-business-primary)',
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
  // D124 Plan C: Adaptive collapsed tail window — fits content when short (zero blank void),
  // caps at 200px (6 rows) with `overflowY: 'hidden'` and auto tail-follow when long.
  liveBodyWrap: {
    ...READING_COLUMN_STYLE,
    position: 'relative',
    minWidth: 0,
  },
  liveHoverActions: {
    ...CARD_HOVER_FOOTER_STYLE,
    position: 'absolute',
    right: 0,
    bottom: 2,
    zIndex: 2,
    background: 'var(--dsw-alias-bg-base)',
    borderRadius: 6,
    padding: '1px 2px',
  },
  liveTailBox: {
    width: '100%',
    maxHeight: LIVE_TAIL_WINDOW_HEIGHT,
    flex: 'none',
    overflowY: 'hidden',
    overflowX: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    gap: LIVE_TAIL_ROW_GAP,
    padding: '6px 28px 6px 0',
    borderRadius: 0,
    background: 'transparent',
    border: 'none',
    boxSizing: 'border-box',
    cursor: 'pointer',
  },
  contextTriggerBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 22,
    padding: '0 6px',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'inherit',
    fontFamily: 'inherit',
    cursor: 'pointer',
    flex: 'none',
  },
  contextNearFullBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '0 5px',
    height: 16,
    borderRadius: 999,
    background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #D97706) 14%, transparent)',
    color: 'var(--dsw-alias-state-warn-primary, #D97706)',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    flex: 'none',
  },
  contextNearFullDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: 'var(--dsw-alias-state-warn-primary, #D97706)',
    flex: 'none',
  },
  contextPopover: {
    minWidth: 256,
    maxWidth: 340,
    maxHeight: 360,
    overflowY: 'auto',
    padding: '6px 4px',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  contextPopoverHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '2px 8px 6px',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
  },
  contextPopoverTitle: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  contextPopoverActionBtn: {
    border: 'none',
    background: 'transparent',
    padding: '1px 4px',
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  quotaBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: '7px 8px',
    borderRadius: 6,
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
  },
  quotaBlockHead: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  quotaBlockLabel: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  quotaBlockMembers: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: 150,
  },
  quotaPrimaryLine: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-primary)',
    fontVariantNumeric: 'tabular-nums',
  },
  quotaMetaLine: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
    fontVariantNumeric: 'tabular-nums',
  },
  quotaHintLine: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  quotaStatusText: {
    margin: 0,
    padding: '10px 8px',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  quotaErrorText: {
    margin: 0,
    padding: '8px 8px',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-state-error-primary)',
  },
  contextPopoverRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '5px 8px',
    borderRadius: 6,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    minWidth: 0,
  },
  contextPopoverLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flex: '1 1 auto',
    overflow: 'hidden',
  },
  contextPopoverName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--dsw-alias-label-primary)',
    minWidth: 0,
  },
  contextPopoverMeter: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  liveTailLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minHeight: LIVE_TAIL_ROW_HEIGHT,
    padding: '2px 6px',
    borderRadius: 6,
    boxSizing: 'border-box',
    flex: 'none',
    ...SECONDARY_ROW_TEXT_STYLE,
    minWidth: 0,
    overflow: 'hidden',
  },
  liveTailIcon: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--dsw-alias-label-secondary)',
  },
  liveTailTextWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
  },
  liveTailText: {
    flex: '0 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  liveTailDuration: {
    flex: 'none',
    marginLeft: 8,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  liveTailOld: {
    color: 'var(--dsw-alias-label-tertiary)',
  },
  liveTailRecent: {
    color: 'var(--dsw-alias-label-secondary)',
  },
  // D124 Plan C: Latest running step carries a quiet 5% brand tint (static, zero blink).
  liveTailLatest: {
    color: 'var(--dsw-alias-label-primary)',
    fontWeight: 500,
    background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 5%, transparent)',
  },
  liveTailFailed: {
    color: 'var(--dsw-alias-state-error-primary)',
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
    padding: '6px 16px 12px',
    borderTop: 'none',
    background: 'var(--dsw-alias-bg-base)',
    minWidth: 0,
  },
  queueBar: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: '6px 10px',
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    minWidth: 0,
  },
  queueBarHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
  },
  queueBarRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
  },
  queueBarTarget: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    padding: '1px 6px',
    borderRadius: 999,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  queueBarPreview: {
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--dsw-alias-label-primary)',
    fontSize: FONT_SIZE_SMALL,
  },
  queueBarActions: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
  },
  queueBarActionBtn: {
    border: 'none',
    background: 'transparent',
    padding: '1px 5px',
    borderRadius: 4,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  recoveryBar: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '8px 10px',
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-state-warn-primary)',
    background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.08))',
    minWidth: 0,
  },
  recoveryBarHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
  },
  recoveryBarPreview: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  recoveryBarActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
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
    padding: '8px 12px',
    borderRadius: 'var(--dsw-radius-xl, 16px)',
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
  handoffList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    marginTop: 4,
    minWidth: 0,
  },
  handoffTraceLine: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
  },
  handoffTraceBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: 0,
    border: 'none',
    background: 'transparent',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
    textAlign: 'left',
    minWidth: 0,
  },
  handoffTracePendingBtn: {
    color: 'var(--dsw-alias-state-warn-label)',
  },
  handoffTraceFailed: {
    color: 'var(--dsw-alias-state-error-primary)',
  },
  handoffRunningHint: {
    margin: '4px 0 0',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  compactedTagBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '0 2px',
    border: 'none',
    background: 'transparent',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  compactedDetailLine: {
    margin: '2px 0 0',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  memberPillHostTag: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    flex: 'none',
    marginLeft: 2,
  },
  memberPillCwd: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    maxWidth: 112,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  directClusterRow: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
    padding: '7px 12px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '20px',
    cursor: 'pointer',
    textAlign: 'left',
    boxSizing: 'border-box',
  },
  directClusterLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flex: 1,
    overflow: 'hidden',
  },
  directClusterText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  directClusterTail: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  directClusterMeta: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  directClusterChevron: {
    flex: 'none',
    marginLeft: 'auto',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  focusHeaderBreadcrumb: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flex: 1,
    overflow: 'visible',
  },
  focusHeaderSep: {
    color: 'var(--dsw-alias-label-tertiary)',
    fontSize: FONT_SIZE_SMALL,
    userSelect: 'none',
  },
  focusModelTrigger: {
    ...GHOST_LINK_STYLE,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 24,
    padding: '0 8px',
    borderRadius: 6,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-secondary)',
    maxWidth: 200,
    overflow: 'hidden',
  },
  focusModelTriggerText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  focusModelTriggerEffort: {
    flex: 'none',
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  focusSegmentFoldBtn: {
    ...GHOST_LINK_STYLE,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 0',
    marginBottom: 4,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  focusSettingsPopover: {
    position: 'absolute',
    top: 'calc(100% + 4px)',
    right: 0,
    width: 280,
    maxWidth: 'calc(100vw - 32px)',
    padding: '8px 10px',
    borderRadius: 10,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-1)',
    boxShadow: 'var(--dsw-alias-elevation-2, var(--dsw-shadow-md, none))',
    zIndex: 30,
  },
  focusReplyFoldBtn: {
    ...GHOST_LINK_STYLE,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 0',
    height: 24,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-secondary)',
  },
} satisfies Record<string, CSSProperties>

const GROUP_USER_FOLD_LINES = 3
const GROUP_USER_FOLD_CHARS = 160
const ROOM_IMAGE_MAX_BYTES = 5 * 1024 * 1024
const ROOM_IMAGE_MAX_COUNT = 6
const ROOM_IMAGE_ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

interface StagedRoomImage {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly previewUrl: string
  readonly uploaded?: import('./face.ts').PanelGroupPostImage
  readonly uploading: boolean
}

interface StagedRoomFile {
  readonly id: string
  readonly name: string
  readonly size: number
  readonly uploaded?: import('./face.ts').PanelGroupPostFile
  readonly uploading: boolean
}

/**
 * D163 / D162: Module-level rollback store keyed by `draftKey` so failed sends after switching groups
 * or switching away-and-back before rejection preserve attachments, `@` picks, ask quote, cursor, and
 * notify live re-mounted instances immediately without leaking errors onto another view.
 */
interface PendingRoomRollback {
  readonly draft: string
  readonly cursorPos: number
  readonly images: readonly StagedRoomImage[]
  readonly files: readonly StagedRoomFile[]
  readonly replyingAsk?: PanelGroupUserAsk
  readonly explicitMentionPicks: readonly { readonly chatId: string; readonly name: string }[]
  readonly errorDisplay?: WorkbenchErrorDisplay | string
  readonly errorNeedsSettings?: boolean
}

const pendingRollbackByDraftKey = new Map<string, PendingRoomRollback>()
const rollbackListenersByDraftKey = new Map<string, Set<() => void>>()
/** D165: Monotonic per-draftKey send sequence so an older overlapping failure NEVER clobbers a newer send's rollback. */
const latestSendSeqByDraftKey = new Map<string, number>()

const ROOM_FILE_MAX_BYTES = 10 * 1024 * 1024
const ROOM_FILE_MAX_COUNT = 4

function formatRoomAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const roomImageDataUrlCache = new Map<string, string>()

function cacheRoomImageDataUrl(key: string, dataUrl: string): void {
  if (roomImageDataUrlCache.size >= 64) {
    const oldest = roomImageDataUrlCache.keys().next().value
    if (oldest !== undefined) roomImageDataUrlCache.delete(oldest)
  }
  roomImageDataUrlCache.set(key, dataUrl)
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolvePromise(reader.result)
      else rejectPromise(new Error('Could not read image file'))
    }
    reader.onerror = () => { rejectPromise(reader.error ?? new Error('Could not read image file')) }
    reader.readAsDataURL(file)
  })
}

const GroupPostImageThumb = memo(function GroupPostImageThumb({
  groupId,
  image,
  onReadImage,
  onOpenLightbox,
}: {
  readonly groupId: string
  readonly image: import('./face.ts').PanelGroupPostImage
  readonly onReadImage?: (groupId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly onOpenLightbox: (src: string, alt: string) => void
}): ReactNode {
  const cacheKey = `${groupId}:${image.path}`
  const [src, setSrc] = useState<string | undefined>(() => roomImageDataUrlCache.get(cacheKey))

  useEffect(() => {
    if (src !== undefined || onReadImage === undefined) return
    let alive = true
    void onReadImage(groupId, image.path).then(
      res => {
        if (!alive) return
        cacheRoomImageDataUrl(cacheKey, res.dataUrl)
        setSrc(res.dataUrl)
      },
      () => undefined,
    )
    return () => { alive = false }
  }, [cacheKey, groupId, image.path, onReadImage, src])

  // D113 A1: Reserve aspect-clamped thumbnail dimensions when image metadata is available
  // so async data-URL hydration causes zero layout shift; `VirtualizedFlowList` onLoadCapture
  // also re-measures the owning row on decode.
  const reservedDims = useMemo(() => {
    const w = image.width
    const h = image.height
    if (typeof w !== 'number' || typeof h !== 'number' || w <= 0 || h <= 0) return undefined
    const scale = Math.min(1, 160 / w, 160 / h)
    return { width: Math.max(24, Math.round(w * scale)), height: Math.max(24, Math.round(h * scale)) }
  }, [image.height, image.width])

  return (
    <button
      type="button"
      data-room-post-image={image.path}
      title={image.name}
      style={{
        padding: 0,
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 8,
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-layer-1)',
        cursor: src !== undefined ? 'zoom-in' : 'default',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: reservedDims?.width,
        height: reservedDims?.height,
        maxWidth: 160,
        maxHeight: 160,
      }}
      onClick={() => { if (src !== undefined) onOpenLightbox(src, image.name) }}
    >
      {src !== undefined ? (
        <img
          src={src}
          alt={image.name}
          style={{ display: 'block', maxWidth: 160, maxHeight: 160, objectFit: 'cover' }}
        />
      ) : (
        <span style={{ padding: '10px 12px', fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-secondary)' }}>
          {image.name}
        </span>
      )}
    </button>
  )
})

/**
 * Per-target notes for a steered post whose target did not simply take the steer (D173): pending, re-routed to the
 * deferred queue, dispatched later, dropped, cancelled or failed. A plain accepted steer gets no note.
 */
function describeSteerOutcomes(
  entry: PanelGroupUserPost,
  t: PanelTranslate,
): readonly { readonly chatId: string; readonly state: string; readonly text: string; readonly warn: boolean }[] {
  if (entry.steerTargets === undefined || entry.steerTargets.length === 0) return []
  const out: { chatId: string; state: string; text: string; warn: boolean }[] = []
  for (const chatId of entry.steerTargets) {
    const status = entry.steerStates?.[chatId]
    if (status === undefined || status.state === 'steered') continue
    const idx = entry.mentions.indexOf(chatId)
    const name = (idx >= 0 ? entry.mentionNames?.[idx] : undefined) ?? chatId
    let text: string
    let warn = true
    switch (status.state) {
      case 'pending': text = t('roomSteerStatePending', { name }); warn = false; break
      case 'queued': text = t('roomSteerStateQueued', { name }); break
      case 'dispatched': text = t('roomSteerStateDispatched', { name }); warn = false; break
      case 'dropped': text = t('roomSteerStateDropped', { name }); break
      case 'cancelled': text = t('roomSteerStateCancelled', { name }); warn = false; break
      default:
        text = status.reason === 'turn-ended'
          ? t('roomSteerStateFailedTurnEnded', { name })
          : status.reason === 'queue-limit'
            ? t('roomSteerStateFailedQueueFull', { name })
            : status.reason === 'unsupported' || status.reason === 'timeout'
              ? t('roomSteerStateFailedUnsupported', { name })
              : t('roomSteerStateFailed', { name, error: status.error ?? '' })
    }
    out.push({ chatId, state: status.state, text, warn })
  }
  return out
}

const GroupUserPostCard = memo(function GroupUserPostCard({
  groupId,
  entry,
  now,
  focusMode = false,
  justSent = false,
  pending = false,
  onPinGroupRule,
  onReadImage,
  onPreviewAttachment,
  onOpenLightbox,
  t,
}: {
  readonly groupId: string
  readonly entry: PanelGroupUserPost
  readonly now: number
  readonly focusMode?: boolean
  /** Keep the user-post footer visible for 2s immediately after local send (2.1.2). */
  readonly justSent?: boolean
  /** True while the post is an optimistic local bubble awaiting host echo (D153). */
  readonly pending?: boolean
  /** Append this human message / ask_user answer into the group's read-only `groupRules` (D189). */
  readonly onPinGroupRule?: (groupId: string, text: string) => Promise<unknown>
  readonly onReadImage?: (groupId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenLightbox: (src: string, alt: string) => void
  readonly t: PanelTranslate
}): ReactNode {
  const isMemo = !focusMode && entry.mentions.length === 0
  const recipients = useMemo<readonly string[]>(() => {
    if (entry.mentionNames !== undefined && entry.mentionNames.length > 0) return entry.mentionNames
    return entry.mentions
  }, [entry.mentionNames, entry.mentions])
  // D123 M3: Focus Direct is 1:1 with the focused Bot; omit redundant `→ <Bot>` target pill on user bubbles.
  const showRecipients = !focusMode && recipients.length > 0
  // D173: the 插话 badge stays only while some target actually took (or is taking) the steer.
  const isSteer = entry.steered === true && (
    entry.steerTargets === undefined
    || entry.steerTargets.length === 0
    || entry.steerTargets.some(id => isPostSteeredFor(entry, id))
  )
  const steerNotes = useMemo(() => describeSteerOutcomes(entry, t), [entry, t])
  const isHandoff = entry.handoff !== undefined
  const hasTags = showRecipients || isSteer || isHandoff || isMemo
  const images = entry.images ?? []
  const files = entry.files ?? []
  const [copiedPost, setCopiedPost] = useState(false)
  const [pinState, setPinState] = useState<'idle' | 'pinning' | 'pinned'>('idle')
  const [pinError, setPinError] = useState<string | undefined>(undefined)
  // D105: Strip leading routing `@member` tokens already shown in the `→ <recipients>` tag outside the bubble.
  const displayText = useMemo(
    () => stripLeadingRoutingMentions(entry.text, recipients),
    [entry.text, recipients],
  )
  const handleCopyPost = useCallback(() => {
    if (displayText === '') return
    try { void navigator.clipboard?.writeText(displayText) } catch { /* ignore */ }
    setCopiedPost(true)
    setTimeout(() => { setCopiedPost(false) }, 1500)
  }, [displayText])
  const handlePinRule = useCallback(async () => {
    if (onPinGroupRule === undefined || displayText === '' || pinState === 'pinning') return
    setPinState('pinning')
    setPinError(undefined)
    try {
      await onPinGroupRule(groupId, displayText)
      setPinState('pinned')
      setTimeout(() => { setPinState('idle') }, 2000)
    } catch (err: unknown) {
      setPinState('idle')
      const msg = err instanceof Error ? err.message : String(err)
      setPinError(msg.includes('2048') ? t('workbenchGroupRulesTooLong') : t('roomPinGroupRuleFailed', { reason: msg }))
    }
  }, [displayText, groupId, onPinGroupRule, pinState, t])
  const firstLine = useMemo(
    () => extractUserPostPreview(entry.text, recipients),
    [entry.text, recipients],
  )
  const imagesNode = images.length > 0 ? (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: displayText !== '' ? 6 : 0 }} data-room-post-images="">
      {images.map((img, idx) => (
        <GroupPostImageThumb
          key={`${img.path}:${idx}`}
          groupId={groupId}
          image={img}
          onReadImage={onReadImage}
          onOpenLightbox={onOpenLightbox}
        />
      ))}
    </div>
  ) : null
  const filesNode = files.length > 0 ? (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: (displayText !== '' || images.length > 0) ? 6 : 0 }} data-room-post-files="">
      {files.map((file, idx) => (
        <UserPostAttachmentFileChip
          key={`${file.path}:${idx}`}
          file={file}
          onClick={onPreviewAttachment === undefined ? undefined : () => { onPreviewAttachment({ scope: 'group', ownerId: groupId, file }) }}
        />
      ))}
    </div>
  ) : null
  const footerNode = (
    <>
      {showRecipients ? (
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
          {showRecipients || isMemo ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
          <Tag tone="info"><span data-room-steer-badge="">{t('roomSteerBadge')}</span></Tag>
        </>
      ) : null}
      {isHandoff ? (
        <>
          {showRecipients || isMemo || isSteer ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
          <Tag tone="info"><span data-room-handoff-badge="">{t('roomHandoffBadge')}</span></Tag>
        </>
      ) : null}
      {steerNotes.map(note => (
        <span key={note.chatId} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {showRecipients || isMemo || isSteer || isHandoff ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
          <Tag tone={note.warn ? 'warning' : 'neutral'}>
            <span data-post-steer-state={note.chatId} data-state={note.state} title={note.text}>{note.text}</span>
          </Tag>
        </span>
      ))}
      {hasTags ? <MetaDot style={META_DOT_COMPACT_STYLE} /> : null}
      <span title={formatTurnTimeTitle(t, { at: entry.at }, now)}>
        {formatTurnTime(t, { at: entry.at }, now)}
      </span>
      {displayText !== '' ? (
        <Button
          size="sm"
          variant="ghost"
          style={{ ...GHOST_LINK_STYLE, height: 18, padding: '0 4px', fontSize: FONT_SIZE_MICRO }}
          aria-label={t(copiedPost ? 'roomCopiedPrompt' : 'roomCopyPrompt')}
          data-room-post-copy={entry.seq}
          onClick={handleCopyPost}
        >
          {t(copiedPost ? 'roomCopiedPrompt' : 'roomCopyPrompt')}
        </Button>
      ) : null}
      {onPinGroupRule !== undefined && !pending && !isHandoff && displayText !== '' ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={pinState === 'pinning'}
          style={{ ...GHOST_LINK_STYLE, height: 18, padding: '0 4px', fontSize: FONT_SIZE_MICRO }}
          aria-label={t(pinState === 'pinned' ? 'roomPinnedGroupRule' : 'roomPinGroupRule')}
          data-room-post-pin-rule={entry.seq}
          onClick={() => { void handlePinRule() }}
        >
          {t(pinState === 'pinned' ? 'roomPinnedGroupRule' : 'roomPinGroupRule')}
        </Button>
      ) : null}
      {pinError !== undefined ? (
        <span
          role="alert"
          style={{ fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-state-error-primary)' }}
          data-room-post-pin-error={entry.seq}
        >
          {pinError}
        </span>
      ) : null}
    </>
  )

  // D105: Mention-only post (e.g. `@验证官` with no prose and no attachments) renders ONLY the right-aligned tag row, zero empty bubble.
  if (displayText === '' && images.length === 0 && files.length === 0) {
    return (
      <div
        className="acp-room-post"
        style={{
          ...READING_COLUMN_STYLE,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: 4,
        }}
        data-room-post={String(entry.seq)}
        data-room-post-mention-only=""
        data-room-memo={isMemo ? '' : undefined}
        data-room-steered={isSteer ? '' : undefined}
        data-room-reading-col=""
      >
        <div
          className={`acp-room-post-foot ${CARD_HOVER_FOOTER_CLASS}`}
          data-always-visible=""
          style={CARD_HOVER_FOOTER_STYLE}
        >
          {footerNode}
        </div>
      </div>
    )
  }

  const attachmentsNode = imagesNode !== null || filesNode !== null ? (
    <>
      {imagesNode}
      {filesNode}
    </>
  ) : undefined

  return (
    <ConversationUserRow
      rawText={displayText}
      collapsibleLongText={displayText !== ''}
      collapseLines={GROUP_USER_FOLD_LINES}
      collapseChars={GROUP_USER_FOLD_CHARS}
      collapsedPreview={firstLine}
      attachments={attachmentsNode}
      alwaysShowFooter={justSent || pending || steerNotes.length > 0 || pinState === 'pinned' || pinError !== undefined}
      dataAttributes={{
        'data-room-post': pending ? undefined : String(entry.seq),
        'data-room-post-pending': pending ? '' : undefined,
        'data-room-memo': isMemo ? '' : undefined,
        'data-room-steered': isSteer ? '' : undefined,
      }}
      footer={footerNode}
      t={t}
    />
  )
})

/** Inline user steer bubble rendered between Focus Direct segments (D130 D1 + Appendix #6). */
const FocusSteerBubble = memo(function FocusSteerBubble({
  text,
  at,
  batchStart = true,
  now,
  t,
}: {
  readonly text: string
  readonly at?: number
  /** True for the first steer bubble following segment content (aligned with DSH `batchStart` top breathing gap; false for consecutive back-to-back steers). */
  readonly batchStart?: boolean
  readonly now: number
  readonly t: PanelTranslate
}): ReactNode {
  const trimmed = text.trim()
  const firstLine = (trimmed.split('\n')[0] ?? '').slice(0, 88)
  const footerNode = (
    <>
      <Tag tone="info"><span data-room-steer-badge="">{t('roomSteerBadge')}</span></Tag>
      {at !== undefined && at > 0 ? (
        <>
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span title={formatTurnTimeTitle(t, { at }, now)}>{formatTurnTime(t, { at }, now)}</span>
        </>
      ) : null}
    </>
  )
  return (
    <div
      style={{ marginTop: batchStart ? 28 : 6, marginBottom: 10 }}
      data-focus-steer-wrap=""
      data-focus-steer-batch={batchStart ? 'start' : undefined}
    >
      <ConversationUserRow
        rawText={trimmed}
        collapsibleLongText
        collapseLines={GROUP_USER_FOLD_LINES}
        collapseChars={GROUP_USER_FOLD_CHARS}
        collapsedPreview={firstLine}
        dataAttributes={{
          'data-focus-steer-bubble': '',
          'data-room-steered': '',
        }}
        footer={footerNode}
        t={t}
      >
        <span>{trimmed}</span>
      </ConversationUserRow>
    </div>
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
  focusMode = false,
  onOpenChat,
  onRetry,
  onScrollToTop,
  t,
}: {
  readonly chatId: string
  readonly focusMode?: boolean
  readonly onOpenChat?: () => void
  readonly onRetry?: () => void
  readonly onScrollToTop?: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const items = useMemo<readonly MenuEntry[]>(() => {
    if (focusMode) {
      return onScrollToTop !== undefined ? [{ id: 'scroll-top', label: t('roomFocusScrollTop') }] : []
    }
    const list: MenuEntry[] = []
    if (onOpenChat !== undefined) list.push({ id: 'open-full-chat', label: t('roomOpenFullConversation') })
    if (onRetry !== undefined) list.push({ id: 'retry', label: t('roomRetrySend') })
    return list
  }, [focusMode, onOpenChat, onRetry, onScrollToTop, t])
  const handleSelect = useCallback((id: string) => {
    setOpen(false)
    if (id === 'open-full-chat') onOpenChat?.()
    else if (id === 'retry') onRetry?.()
    else if (id === 'scroll-top') onScrollToTop?.()
  }, [onOpenChat, onRetry, onScrollToTop])
  if (items.length === 0) return null
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center' }} data-menu-open={open ? 'true' : undefined}>
      <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        portal
        align="end"
        autoFocus
        items={items}
        onSelect={handleSelect}
        anchor={(
          <Button
            size="sm"
            variant="ghost"
            style={styles.replyIconBtn}
            aria-label={t('roomReplyMoreActionsAria')}
            title={t('roomReplyMoreActionsAria')}
            aria-haspopup="menu"
            aria-expanded={open}
            data-room-reply-more={chatId}
            onClick={(e) => {
              e.stopPropagation()
              setOpen(v => !v)
            }}
          >
            {MORE_ICON}
          </Button>
        )}
      />
    </span>
  )
}

const CONTEXT_NEAR_FULL_PERCENT = 80

/**
 * Clickable context-usage meter in the Group Room composer dock (1.9.4.1 / Bug ③):
 * - Keeps the ring bound to the active composer target (`UsageBar compact`, preserving `title`).
 * - Shows a compact amber dot + count next to the ring whenever any member exceeds 80% context.
 * - Clicking opens a body-portaled `MenuSurface` listing all group members sorted descending by usage.
 */
function formatExactTokenCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('en-US')
}

function formatContextRingTitle(
  name: string,
  usage: TurnUsage | undefined,
  percent: number | undefined,
  compactedAt: number | undefined,
  now: number,
  t: PanelTranslate,
): string {
  const current = usage === undefined || percent === undefined
    ? t('roomContextUnreported')
    : usage.kind === 'percent'
      ? `${formatUsedPercent(percent)}%`
      : `${formatUsedPercent(percent)}% (${formatExactTokenCount(usage.used)})`
  const limit = usage === undefined
    ? '—'
    : usage.kind === 'percent'
      ? '100%'
      : formatExactTokenCount(usage.size)
  const compacted = compactedAt !== undefined
    ? formatTurnTimeTitle(t, { at: compactedAt }, now)
    : t('roomContextCompactedNever')
  return t('roomContextTitleDetail', { name, current, limit, compacted })
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`
  return String(Math.round(tokens))
}

function formatQuotaWindow(t: PanelTranslate, mins: number): string {
  if (mins === 10_080) return t('usageWeek')
  return mins % 60 === 0 ? t('usageHours', { hours: mins / 60 }) : t('usageMinutes', { minutes: mins })
}

function GroupContextUsageControl({
  groupId,
  members,
  activeTargetMember,
  focusedChatId,
  fallbackUsageByChat,
  lastCompactedAtByChat,
  onReadGroupQuota,
  now,
  t,
}: {
  readonly groupId: string
  readonly members: readonly ResolvedRoomMember[]
  readonly activeTargetMember: ResolvedRoomMember | undefined
  readonly focusedChatId?: string
  readonly fallbackUsageByChat?: ReadonlyMap<string, TurnUsage>
  readonly lastCompactedAtByChat?: ReadonlyMap<string, number>
  readonly onReadGroupQuota?: (groupId: string, refresh?: boolean) => Promise<import('./face.ts').PanelGroupQuotaResponse>
  readonly now: number
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'context' | 'quota'>('context')
  const [quotaLoading, setQuotaLoading] = useState(false)
  const [quotaError, setQuotaError] = useState<string | undefined>(undefined)
  const [quotaData, setQuotaData] = useState<import('./face.ts').PanelGroupQuotaResponse | undefined>(undefined)
  const [coords, setCoords] = useState<{ readonly bottom: number; readonly right: number }>({ bottom: 0, right: 0 })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const quotaReqSeqRef = useRef(0)

  // Reset popover view & cached quota snapshot when switching groups or closing (zero background polling).
  useEffect(() => {
    setView('context')
    setQuotaData(undefined)
    setQuotaError(undefined)
    setQuotaLoading(false)
    quotaReqSeqRef.current += 1
  }, [groupId])

  useEffect(() => {
    if (!open) setView('context')
  }, [open])

  const loadQuota = useCallback((refresh: boolean) => {
    if (onReadGroupQuota === undefined) return
    const reqSeq = ++quotaReqSeqRef.current
    setQuotaLoading(true)
    setQuotaError(undefined)
    void onReadGroupQuota(groupId, refresh)
      .then((res) => {
        if (quotaReqSeqRef.current !== reqSeq) return
        setQuotaData(res)
      })
      .catch((error: unknown) => {
        if (quotaReqSeqRef.current !== reqSeq) return
        setQuotaError(error instanceof Error && error.message.trim() !== '' ? error.message : t('roomQuotaLoadError'))
      })
      .finally(() => {
        if (quotaReqSeqRef.current !== reqSeq) return
        setQuotaLoading(false)
      })
  }, [groupId, onReadGroupQuota, t])

  const rows = useMemo(() => {
    const list = members.map((member) => {
      const usage = member.chat.latestUsage ?? fallbackUsageByChat?.get(member.chatId)
      const percent = usagePercentOf(usage)
      const nearFull = percent !== undefined && percent > CONTEXT_NEAR_FULL_PERCENT
      return { member, usage, percent, nearFull }
    })
    list.sort((a, b) => {
      const pa = a.percent ?? -1
      const pb = b.percent ?? -1
      if (pb !== pa) return pb - pa
      return a.member.name.localeCompare(b.member.name)
    })
    return list
  }, [fallbackUsageByChat, members])

  const nearFullRows = useMemo(() => rows.filter(r => r.nearFull), [rows])
  const activeUsage = activeTargetMember === undefined
    ? undefined
    : (activeTargetMember.chat.latestUsage ?? fallbackUsageByChat?.get(activeTargetMember.chatId))
  // D113 B7: In Focus Direct View, strictly bind the primary context meter to the focused Bot
  // (never silently fall back to a different member's percentage when the focused Bot is unreported).
  const displayRow = focusedChatId !== undefined
    ? (usageVisible(activeUsage) && activeTargetMember !== undefined
      ? { member: activeTargetMember, usage: activeUsage, percent: usagePercentOf(activeUsage) }
      : undefined)
    : (usageVisible(activeUsage) && activeTargetMember !== undefined
      ? { member: activeTargetMember, usage: activeUsage, percent: usagePercentOf(activeUsage) }
      : rows.find(r => usageVisible(r.usage)))
  const displayUsage = displayRow?.usage
  const triggerTitle = displayRow !== undefined
    ? formatContextRingTitle(
      displayRow.member.name,
      displayRow.usage,
      displayRow.percent,
      lastCompactedAtByChat?.get(displayRow.member.chatId) ?? displayRow.member.chat.lastCompactedAt,
      now,
      t,
    )
    : activeTargetMember !== undefined
      ? formatContextRingTitle(
        activeTargetMember.name,
        undefined,
        undefined,
        lastCompactedAtByChat?.get(activeTargetMember.chatId) ?? activeTargetMember.chat.lastCompactedAt,
        now,
        t,
      )
      : undefined

  const updateCoords = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect === undefined) return
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const right = Math.max(8, vw - rect.right)
    const bottom = Math.max(8, vh - rect.top + 6)
    setCoords({ bottom, right })
  }, [])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target
      if (target instanceof Node) {
        if (triggerRef.current?.contains(target) === true) return
        if (popoverRef.current?.contains(target) === true) return
      }
      setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        requestAnimationFrame(() => { triggerRef.current?.focus() })
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  const hasAnyMemberUsage = rows.some(r => usageVisible(r.usage))
  const canCheckQuota = onReadGroupQuota !== undefined && members.length > 0
  if (!usageVisible(displayUsage) && !(focusedChatId !== undefined && hasAnyMemberUsage) && !canCheckQuota) return null

  const popoverEl = open ? (
    <div
      ref={popoverRef}
      style={{ position: 'fixed', zIndex: 1200, bottom: coords.bottom, right: coords.right }}
    >
      <MenuSurface
        compact
        role="dialog"
        aria-label={view === 'quota' ? t('roomQuotaViewTitle') : t('roomContextPopoverTitle')}
        style={styles.contextPopover}
        data-room-context-popover=""
        data-room-context-view={view}
      >
        {view === 'context' ? (
          <>
            <div style={styles.contextPopoverHeader}>
              <p style={styles.contextPopoverTitle}>{t('roomContextPopoverTitle')}</p>
              {canCheckQuota ? (
                <button
                  type="button"
                  style={styles.contextPopoverActionBtn}
                  data-room-quota-open=""
                  onClick={() => {
                    setView('quota')
                    loadQuota(false)
                  }}
                >
                  {t('roomQuotaCheckBtn')}
                </button>
              ) : null}
            </div>
            {rows.map((row) => {
              const isCurrentTarget = activeTargetMember?.chatId === row.member.chatId
              const percentText = row.percent === undefined ? t('roomContextUnreported') : `${formatUsedPercent(row.percent)}%`
              const warnColor = 'var(--dsw-alias-state-warn-primary, #D97706)'
              const rowTitle = formatContextRingTitle(
                row.member.name,
                row.usage,
                row.percent,
                lastCompactedAtByChat?.get(row.member.chatId) ?? row.member.chat.lastCompactedAt,
                now,
                t,
              )
              return (
                <div
                  key={row.member.chatId}
                  style={{
                    ...styles.contextPopoverRow,
                    ...(isCurrentTarget ? { background: 'var(--dsw-alias-bg-layer-1)' } : {}),
                  }}
                  data-room-context-member={row.member.chatId}
                  data-room-context-percent={row.percent === undefined ? '' : String(Math.round(row.percent))}
                  data-room-context-warn={row.nearFull ? '' : undefined}
                  title={rowTitle}
                >
                  <span style={styles.contextPopoverLead}>
                    <BotAvatar
                      botId={row.member.botId}
                      chatId={row.member.chatId}
                      name={row.member.name}
                      avatar={row.member.avatar}
                      size={18}
                      still
                    />
                    <span style={{ ...styles.contextPopoverName, ...(isCurrentTarget ? { fontWeight: 600 } : {}) }}>
                      {row.member.name}
                    </span>
                  </span>
                  <span
                    style={{
                      ...styles.contextPopoverMeter,
                      color: row.nearFull ? warnColor : 'var(--dsw-alias-label-tertiary)',
                      fontWeight: row.nearFull ? 600 : 400,
                    }}
                  >
                    {row.percent !== undefined ? <ContextRingIcon percent={row.percent} warn={row.nearFull} /> : null}
                    <span>{percentText}</span>
                  </span>
                </div>
              )
            })}
          </>
        ) : (
          <>
            <div style={styles.contextPopoverHeader}>
              <button
                type="button"
                style={styles.contextPopoverActionBtn}
                data-room-quota-back=""
                onClick={() => { setView('context') }}
              >
                {t('roomQuotaBackBtn')}
              </button>
              <p style={styles.contextPopoverTitle}>{t('roomQuotaViewTitle')}</p>
              <button
                type="button"
                style={styles.contextPopoverActionBtn}
                disabled={quotaLoading}
                data-room-quota-refresh=""
                onClick={() => { loadQuota(true) }}
              >
                {t('roomQuotaRefreshBtn')}
              </button>
            </div>
            {quotaLoading && quotaData === undefined ? (
              <p style={styles.quotaStatusText} data-room-quota-loading="">{t('roomQuotaLoading')}</p>
            ) : quotaError !== undefined && quotaData === undefined ? (
              <p style={styles.quotaErrorText} role="alert" data-room-quota-error="">{quotaError}</p>
            ) : quotaData === undefined || quotaData.backends.length === 0 ? (
              <p style={styles.quotaStatusText} data-room-quota-empty="">{t('roomQuotaEmpty')}</p>
            ) : (
              quotaData.backends.map((item) => {
                const u = item.usage
                const remaining = u.usedPercent === undefined
                  ? undefined
                  : (u.remainingPercent ?? Math.max(0, Math.round(100 - u.usedPercent)))
                const spentParts: string[] = []
                if (item.spent.turns > 0) spentParts.push(t('roomQuotaSpentTurns', { count: item.spent.turns }))
                if (item.spent.tokens !== undefined && item.spent.tokens > 0) {
                  spentParts.push(t('roomQuotaSpentTokens', { tokens: formatCompactTokens(item.spent.tokens) }))
                }
                if (item.spent.credits !== undefined && item.spent.credits > 0) {
                  spentParts.push(t('roomQuotaSpentCredits', { credits: item.spent.credits }))
                }
                const whereHint = item.kind === 'kiro'
                  ? t('roomQuotaHintKiro')
                  : item.kind === 'lingee'
                    ? t('roomQuotaHintLingee')
                    : t('roomQuotaHintGeneric')
                return (
                  <div
                    key={item.backend}
                    style={styles.quotaBlock}
                    data-room-quota-backend={item.backend}
                    data-room-quota-status={u.status}
                  >
                    <div style={styles.quotaBlockHead}>
                      <span style={styles.quotaBlockLabel} title={item.label}>{item.label}</span>
                      <span style={styles.quotaBlockMembers} title={item.memberNames.join('、')}>
                        {item.memberNames.join('、')}
                      </span>
                    </div>
                    {u.status === 'ok' ? (
                      <>
                        <p style={styles.quotaPrimaryLine}>
                          {u.plan !== undefined ? <span>{u.plan}</span> : null}
                          {u.plan !== undefined && remaining !== undefined ? <MetaDot style={META_DOT_INLINE_STYLE} /> : null}
                          {remaining !== undefined ? <span>{t('usageRemaining', { percent: remaining })}</span> : null}
                        </p>
                        {(u.usedPercent !== undefined && u.windowMins !== undefined) || u.resetsAt !== undefined ? (
                          <p style={styles.quotaMetaLine}>
                            {u.usedPercent !== undefined && u.windowMins !== undefined ? (
                              <span>{t('usageWindow', { window: formatQuotaWindow(t, u.windowMins), percent: Math.round(u.usedPercent) })}</span>
                            ) : null}
                            {u.usedPercent !== undefined && u.windowMins !== undefined && u.resetsAt !== undefined ? (
                              <MetaDot style={META_DOT_INLINE_STYLE} />
                            ) : null}
                            {u.resetsAt !== undefined ? (
                              <span>{t('usageResets', { time: formatHybridTime(t, u.resetsAt * 1000, now) })}</span>
                            ) : null}
                          </p>
                        ) : null}
                      </>
                    ) : u.status === 'error' ? (
                      <p style={styles.quotaErrorText}>{u.error ?? t('roomQuotaLoadError')}</p>
                    ) : (
                      <>
                        <p style={styles.quotaPrimaryLine}>{t('roomQuotaUnsupported')}</p>
                        <p style={styles.quotaMetaLine}>
                          {t('roomQuotaSpentLabel')}
                          {'：'}
                          {spentParts.length > 0 ? spentParts.join(' / ') : t('roomQuotaSpentNone')}
                        </p>
                        <p style={styles.quotaHintLine}>{whereHint}</p>
                      </>
                    )}
                  </div>
                )
              })
            )}
          </>
        )}
      </MenuSurface>
    </div>
  ) : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="acp-context-trigger"
        style={styles.contextTriggerBtn}
        data-room-context-trigger=""
        title={triggerTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('roomContextPopoverAria')}
        onClick={() => {
          if (open) {
            setOpen(false)
          } else {
            updateCoords()
            setOpen(true)
          }
        }}
      >
        {displayUsage !== undefined ? (
          <UsageBar usage={displayUsage} compact title={triggerTitle} t={t} />
        ) : (focusedChatId !== undefined || canCheckQuota) ? (
          <span
            style={{ fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' }}
            data-room-context-unreported=""
          >
            {t('roomContextUnreported')}
          </span>
        ) : null}
        {nearFullRows.length > 0 ? (
          <span
            style={styles.contextNearFullBadge}
            data-room-context-near-full={nearFullRows.length}
            title={t('roomContextNearFullTitle', { count: nearFullRows.length })}
          >
            <span style={styles.contextNearFullDot} aria-hidden="true" />
            <span>{nearFullRows.length}</span>
          </span>
        ) : null}
      </button>
      {popoverEl !== null && typeof document !== 'undefined' ? createPortal(popoverEl, document.body) : popoverEl}
    </>
  )
}

function formatFileDiffStats(file: PanelGroupChangedFile): string | undefined {
  if (file.addedLines === undefined && file.removedLines === undefined) return undefined
  return `+${file.addedLines ?? 0} -${file.removedLines ?? 0}`
}

function shortChangedFileLabel(filePath: string): string {
  const clean = filePath.replace(/[/\\]+$/, '')
  return clean.split(/[/\\]/).pop() || clean
}

function ReplyDeliverablesFiles({
  chatId,
  cwd,
  files,
  onPreviewFile,
  onPreviewAttachment,
  onOpenWorkspacePath,
  t,
}: {
  readonly chatId: string
  readonly cwd: string
  readonly files: readonly PanelGroupChangedFile[]
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  /** D153: Open read-only preview & download modal for a user-attached non-image file. */
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const openFile = useCallback((file: PanelGroupChangedFile) => {
    const resolved = resolveChatFilePath(cwd, file.path)
    if (onPreviewFile !== undefined) {
      onPreviewFile({ chatId, path: resolved.absPath, ...(resolved.line === undefined ? {} : { line: resolved.line }) })
    } else if (onOpenWorkspacePath !== undefined) {
      void Promise.resolve(onOpenWorkspacePath({ path: resolved.absPath, action: 'reveal', chatId })).catch(() => undefined)
    }
  }, [chatId, cwd, onOpenWorkspacePath, onPreviewFile])

  const menuItems = useMemo<readonly MenuEntry[]>(
    () => files.map((file, idx) => {
      const label = shortChangedFileLabel(file.path)
      const diff = formatFileDiffStats(file)
      return {
        id: `file:${idx}`,
        label: diff !== undefined ? `${label} (${diff})` : label,
      }
    }),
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
  const firstDiff = formatFileDiffStats(first)
  if (files.length === 1) {
    const title = firstDiff !== undefined ? `${first.path} (${firstDiff})` : first.path
    return (
      <button
        type="button"
        style={styles.deliverableTrigger}
        title={title}
        data-room-deliverable-file={first.path}
        onClick={e => {
          e.stopPropagation()
          openFile(first)
        }}
      >
        <FileTypeIcon path={first.path} size={13} />
        <span style={styles.deliverableCountLabel} data-deliverable-count-label="">{t('roomDeliverableModifiedSingle')}</span>
        <MetaDot style={{ ...META_DOT_COMPACT_STYLE, flexShrink: 0 }} />
        <span style={styles.deliverableLabel} data-deliverable-file-label="">{shortChangedFileLabel(first.path)}</span>
      </button>
    )
  }
  const multiTitle = files.map(f => {
    const diff = formatFileDiffStats(f)
    return diff !== undefined ? `${f.path} (${diff})` : f.path
  }).join('\n')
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
          title={multiTitle}
          data-room-deliverable-menu={chatId}
          onClick={e => {
            e.stopPropagation()
            setMenuOpen(v => !v)
          }}
        >
          <FileTypeIcon path={first.path} size={13} />
          <span style={styles.deliverableCountLabel} data-deliverable-count-label="">{t('roomDeliverableModifiedFiles', { count: files.length })}</span>
          {CHEVRON_DOWN_ICON}
        </button>
      )}
    />
  )
}

function formatHandoffTraceLabel(h: PanelGroupHandoff, t: PanelTranslate): string {
  switch (h.state) {
    case 'pending':
      return t('roomHandoffTracePending', { name: h.targetName })
    case 'approved':
      if (h.outcome === 'failed') return t('roomHandoffTraceFailed', { name: h.targetName })
      if (h.resolvedBy === 'target-bot' || h.reason === 'bot-claimed') {
        return t('roomHandoffTraceBotClaimed', { target: h.targetName, from: h.fromName })
      }
      if (h.resolvedBy === 'policy' || h.approvalMode === 'auto-policy' || h.reason === 'policy-approved') {
        return t('roomHandoffTracePolicyApproved', { name: h.targetName })
      }
      if (h.reason === 'user-manual-approved') {
        return t('roomHandoffTraceManualApproved')
      }
      return t('roomHandoffTraceApproved', { name: h.targetName })
    case 'bot-declined':
      return t('roomHandoffTraceBotDeclined', { target: h.targetName, reason: (h.declineReason ?? h.intent).trim() })
    case 'ignored':
      return t('roomHandoffTraceIgnored', { name: h.targetName })
    case 'cancelled':
      return t('roomHandoffTraceCancelled', { name: h.targetName })
    case 'handled-directly':
      return t('roomHandoffTraceHandledDirectly')
    case 'superseded':
      if (h.reason === 'direct-mention' || h.reason === 'user-woke') return t('roomHandoffTraceHandledDirectly')
      if (h.reason === 'replaced-by-newer') return t('roomHandoffTraceSupersededNewer')
      if (h.reason === 'author-completed') return t('roomHandoffTraceSupersededAuthorContinued', { name: h.resolvedByName ?? h.fromName })
      if (h.reason === 'task-reassigned') return t('roomHandoffTraceSupersededReassigned')
      if (h.reason === 'task-deleted') {
        return h.resolvedByName !== undefined && h.resolvedByName !== ''
          ? t('roomHandoffTraceSupersededDeletedBy', { name: h.resolvedByName })
          : t('roomHandoffTraceSupersededDeleted')
      }
      return h.resolvedByName !== undefined && h.resolvedByName !== ''
        ? t('roomHandoffTraceSupersededDoneBy', { name: h.resolvedByName })
        : t('roomHandoffTraceSupersededDone')
    case 'target-unavailable':
      return h.reason === 'backend-unavailable'
        ? t('roomHandoffTraceBackendUnavailable', { name: h.targetName })
        : t('roomHandoffTraceTargetLeft', { name: h.targetName })
    case 'expired':
      return t('roomHandoffTraceExpired')
  }
}

const GroupReplyCard = memo(function GroupReplyCard({
  cardKey: explicitCardKey,
  handoffFromName,
  steeredPosts,
  entry,
  groupDefaultCwd,
  now,
  expanded,
  focusMode = false,
  avatar,
  flashHighlight = false,
  defaultExpandProcess = false,
  memberInFlight,
  authorDeleted,
  supersededByRetry,
  compacted = false,
  showFreshSessionTrace = false,
  mentionCandidates,
  resettingSession = false,
  onResetSession,
  backendDisplay,
  handoffTraces,
  busyChatIds,
  onSelectHandoffTrace,
  onManualApproveHandoff,
  onIgnoreHandoffTrace,
  onToggleExpand,
  onOpenChat,
  onQuickReply,
  onRetry,
  onSelectActivity,
  onPreviewFile,
  onPreviewAttachment,
  onOpenWorkspacePath,
  sourceFor,
  t,
}: {
  readonly cardKey?: string
  readonly handoffFromName?: string
  readonly steeredPosts?: readonly PanelGroupUserPost[]
  readonly entry: PanelGroupReplyPost
  readonly groupDefaultCwd?: string
  readonly now: number
  readonly expanded: boolean
  readonly focusMode?: boolean
  readonly avatar?: string
  readonly flashHighlight?: boolean
  readonly defaultExpandProcess?: boolean
  readonly memberInFlight: boolean
  readonly authorDeleted?: boolean
  readonly supersededByRetry?: boolean
  /** True when context dropped >= 15 percentage points or compacted on this turn (D117 Phase 3a). */
  readonly compacted?: boolean
  /** True when this reply ran on a fresh session and no adjacent `session-rebuilt` system notice already explains it. */
  readonly showFreshSessionTrace?: boolean
  readonly mentionCandidates?: readonly MentionCandidate[]
  readonly resettingSession?: boolean
  readonly onResetSession?: (chatId: string) => void
  readonly backendDisplay?: string
  /** Host-projected event-sourced handoff traces linked to this reply (D116 §2 + D120 expired manual override). */
  readonly handoffTraces?: readonly PanelGroupHandoff[]
  readonly busyChatIds?: ReadonlySet<string>
  readonly onSelectHandoffTrace?: (handoff: PanelGroupHandoff) => void
  readonly onManualApproveHandoff?: (handoff: PanelGroupHandoff) => void
  readonly onIgnoreHandoffTrace?: (handoffId: string) => void
  readonly onToggleExpand: (key: string, opts?: { readonly openProcess?: boolean }) => void
  readonly onOpenChat: (chatId: string) => void
  readonly onQuickReply: (botId: string | undefined, chatId: string, fallbackName: string) => void
  readonly onRetry?: (entry: PanelGroupReplyPost) => void
  readonly onSelectActivity?: (target: { readonly kind: 'task' | 'board'; readonly id: string }) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  /** D153: Open read-only preview & download modal for a user-attached non-image file. */
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly sourceFor: (chatId: string) => DetailSource
  readonly t: PanelTranslate
}): ReactNode {
  const cardKey = explicitCardKey ?? `${entry.inReplyToSeq > 0 ? entry.inReplyToSeq : entry.seq}:${entry.chatId}`
  const processTriggerRef = useRef<HTMLButtonElement>(null)
  const [focusProcessOpen, setFocusProcessOpen] = useState(false)
  const [openFocusRuns, setOpenFocusRuns] = useState<ReadonlySet<string>>(() => new Set())
  const [copiedReply, setCopiedReply] = useState(false)
  const [compactedDetailOpen, setCompactedDetailOpen] = useState(false)
  const [fullState, setFullState] = useState<
    | { readonly status: 'idle' | 'loading' | 'error' }
    | { readonly status: 'ready'; readonly entry: FullEntry }
  >({ status: 'idle' })

  // Load full turn blocks when expanded in Group Room OR in Focus Direct View (to know step count & expand process on demand, D107 / D123).
  useEffect(() => {
    if ((!expanded && !focusMode) || entry.turnSeq <= 0 || fullState.status === 'ready') return
    let alive = true
    setFullState({ status: 'loading' })
    sourceFor(entry.chatId).loadEntry(entry.turnSeq).then(
      loaded => { if (alive) setFullState({ status: 'ready', entry: loaded }) },
      () => { if (alive) setFullState({ status: 'error' }) },
    )
    return () => { alive = false }
  }, [entry.chatId, entry.turnSeq, expanded, focusMode, fullState.status, sourceFor])

  const fullTurnEntry = fullState.status === 'ready' && fullState.entry.kind === 'turn'
    ? fullState.entry
    : undefined
  const rawBlocks: readonly ViewBlock[] = fullTurnEntry?.blocks !== undefined
    ? fullTurnEntry.blocks
    : []

  // D117 Phase 3a: Classify settled `completed` backend fault phrases (0 tool calls, exact literal phrase match) as failure cards client-side.
  const matchedBackendFault = isBackendFaultReply(entry, rawBlocks)
  const isSupersededError = (entry.stopReason === 'error' || matchedBackendFault) && supersededByRetry === true
  const isActiveError = entry.stopReason === 'error' && !isSupersededError
  const isBackendFault = matchedBackendFault && !isSupersededError
  const statusLabel = isSupersededError
    ? t('roomReplyRetried')
    : entry.stopReason === 'error'
      ? t('stopError')
      : entry.stopReason === 'aborted'
        ? t('stopAborted')
        : t('stopCompleted')

  const hasMainOutput = entry.output.trim() !== ''
  // D131 + D166: Single authoritative final reply source shared across collapsed summary, copy button,
  // Group Room expanded `<TurnBlocks>`, and Focus Direct chronological runs. Never prefers a disk-truncated
  // `rawBlocks` text block when complete `entry.finalText` / `entry.output` exists; shows "后文已省略" ONLY on genuine truncation.
  const resolvedFinal = useMemo(
    () => resolveAuthoritativeFinalReply({
      rawBlocks,
      finalText: entry.finalText,
      finalTextTruncated: entry.finalTextTruncated,
      output: entry.output,
      fullTurnOutput: fullTurnEntry?.output,
      outputTruncated: entry.outputTruncated === true || fullTurnEntry?.outputTruncated === true,
    }),
    [entry.finalText, entry.finalTextTruncated, entry.output, entry.outputTruncated, fullTurnEntry?.output, fullTurnEntry?.outputTruncated, rawBlocks],
  )
  const finalSectionText = resolvedFinal.text
  const hydratedBlocks = useMemo(
    () => hydrateChronologicalBlocks(rawBlocks, resolvedFinal),
    [rawBlocks, resolvedFinal],
  )
  const { summary, hasMore, totalChars } = useMemo(() => {
    const base = extractReplySummary(finalSectionText)
    const fullChars = hasMainOutput ? Array.from(entry.output.trim()).length : base.totalChars
    const more = base.hasMore || resolvedFinal.truncated || (hasMainOutput && finalSectionText.trim() !== entry.output.trim())
    return { summary: base.summary, hasMore: more, totalChars: fullChars }
  }, [entry.output, finalSectionText, hasMainOutput, resolvedFinal.truncated])
  // D105: Deliverables come strictly from tool-modified files (`entry.changedFiles`), NEVER from prose Markdown links!
  const deliverableFiles = entry.changedFiles ?? []
  const hasActivities = (entry.activities?.length ?? 0) > 0
  const hasDeliverablesBar = deliverableFiles.length > 0 || hasActivities
  // D131 + D166: Chronological block list (hydrated full final text, steer stripped for Group Room) & legacy processBlocks fallback.
  const chronologicalBlocks = useMemo(
    () => hydratedBlocks.filter(b => b.kind !== 'steer'),
    [hydratedBlocks],
  )
  const hasChronologicalText = useMemo(
    () => chronologicalBlocks.some(b => b.kind === 'text' && b.text.trim() !== ''),
    [chronologicalBlocks],
  )
  const processBlocks = useMemo(
    () => extractProcessBlocks(hydratedBlocks, hasMainOutput),
    [hasMainOutput, hydratedBlocks],
  )
  // D117 Phase 3a (L1): Stopped turn that mentioned a peer (`@X`) never produces a handoff; tell the user quietly.
  const abortedWithoutHandoff = useMemo(() => {
    if (entry.stopReason !== 'aborted' || (handoffTraces?.length ?? 0) > 0) return false
    if (mentionCandidates === undefined || mentionCandidates.length === 0) return false
    return extractReplyHandoffProposals(entry.output, entry.chatId, mentionCandidates).length > 0
  }, [entry.chatId, entry.output, entry.stopReason, handoffTraces?.length, mentionCandidates])

  // D130 D1 + D131 + D166: Split Focus Direct settled/historical turns on `{ kind: 'steer' }` blocks
  // using the same `hydratedBlocks` as Group Room expanded so both views render identical full prose & truncation state.
  const focusSegments = useMemo(
    () => (focusMode ? splitFocusTurnSegments(hydratedBlocks) : []),
    [focusMode, hydratedBlocks],
  )
  const focusSegmentRuns = useMemo(
    () => focusSegments.map(seg => ({ seg, runs: splitChronologicalRuns(seg.blocks) })),
    [focusSegments],
  )
  const hasSteerSegments = focusMode && focusSegments.length > 1
  const useChronologicalFocus = focusMode && fullState.status === 'ready' && (hasSteerSegments || hasChronologicalText)
  const allFocusProcessRunKeys = useMemo(() => {
    const keys: string[] = []
    for (const { seg, runs } of focusSegmentRuns) {
      runs.forEach((run, runIdx) => {
        if (run.kind === 'process') keys.push(`${seg.index}:${runIdx}`)
      })
    }
    return keys
  }, [focusSegmentRuns])
  const focusStepCount = processBlocks.length > 0 ? processBlocks.length : (entry.toolCallCount ?? 0)
  const hasFocusProcess = useChronologicalFocus
    ? allFocusProcessRunKeys.length > 0
    : focusStepCount > 0
  const allFocusRunsOpen = useChronologicalFocus
    && allFocusProcessRunKeys.length > 0
    && allFocusProcessRunKeys.every(k => openFocusRuns.has(k))
  const handleToggleFocusProcess = useCallback(() => {
    if (useChronologicalFocus) {
      setOpenFocusRuns(prev => {
        const allOpen = allFocusProcessRunKeys.every(k => prev.has(k))
        return allOpen ? new Set() : new Set(allFocusProcessRunKeys)
      })
      return
    }
    setFocusProcessOpen(v => !v)
  }, [allFocusProcessRunKeys, useChronologicalFocus])
  const handleToggleFocusRun = useCallback((runKey: string) => {
    setOpenFocusRuns(prev => {
      const next = new Set(prev)
      if (next.has(runKey)) next.delete(runKey)
      else next.add(runKey)
      return next
    })
  }, [])
  const handleFocusProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    if (useChronologicalFocus) {
      if (openFocusRuns.size === 0) return
      e.preventDefault()
      e.stopPropagation()
      setOpenFocusRuns(new Set())
      requestAnimationFrame(() => { processTriggerRef.current?.focus() })
      return
    }
    if (!focusProcessOpen) return
    e.preventDefault()
    e.stopPropagation()
    setFocusProcessOpen(false)
    requestAnimationFrame(() => { processTriggerRef.current?.focus() })
  }, [focusProcessOpen, openFocusRuns.size, useChronologicalFocus])
  const handleCopyReply = useCallback(() => {
    if (!hasMainOutput) return
    const copyText = finalSectionText.trim() !== '' ? finalSectionText : entry.output
    try { void navigator.clipboard?.writeText(copyText) } catch { /* ignore */ }
    setCopiedReply(true)
    setTimeout(() => { setCopiedReply(false) }, 1400)
  }, [entry.output, finalSectionText, hasMainOutput])
  const handleToggleProcess = useCallback(() => { onToggleExpand(cardKey, { openProcess: true }) }, [cardKey, onToggleExpand])
  const handleExpandFull = useCallback(() => { onToggleExpand(cardKey, { openProcess: false }) }, [cardKey, onToggleExpand])
  const handleSummaryClick = useCallback(() => {
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim() !== '') return
    onToggleExpand(cardKey, { openProcess: false })
  }, [cardKey, onToggleExpand])
  const handleExpandedHeaderClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!expanded) return
    const target = e.target
    if (target instanceof HTMLElement && target.closest('button, a, [role="button"], [role="menuitem"]') !== null) return
    onToggleExpand(cardKey)
  }, [cardKey, expanded, onToggleExpand])
  const handleProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !expanded) return
    e.preventDefault()
    e.stopPropagation()
    onToggleExpand(cardKey)
    requestAnimationFrame(() => {
      processTriggerRef.current?.focus()
    })
  }, [cardKey, expanded, onToggleExpand])
  const handleOpenChat = useCallback(() => { onOpenChat(entry.chatId) }, [entry.chatId, onOpenChat])
  const handleQuickReply = useCallback(() => {
    onQuickReply(entry.botId, entry.chatId, entry.authorName)
  }, [entry.authorName, entry.botId, entry.chatId, onQuickReply])
  const handleRetry = useCallback(() => { onRetry?.(entry) }, [entry, onRetry])
  const handleResetSession = useCallback(() => { onResetSession?.(entry.chatId) }, [entry.chatId, onResetSession])

  const errTag = isActiveError
    ? failureTagFor(entry.error, t)
    : isBackendFault
      ? { tone: 'danger' as const, label: t('roomReplyBackendFaultTitle') }
      : undefined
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
    ...(isSupersededError || authorDeleted ? { opacity: 0.65 } : {}),
  }

  const replyAvatarBadge: BotAvatarBadgeKind = (isActiveError || isBackendFault) ? 'error' : entry.stopReason === 'aborted' ? 'needs-you' : 'idle'

  const headerNode = (
    <ConversationTurnHeader
      dotState={undefined}
      stillDot
      alwaysShowActions={false}
      lead={(
        <>
          <BotAvatar botId={entry.botId} chatId={entry.chatId} name={entry.authorName} avatar={avatar} size={18} badge={replyAvatarBadge} still />
          <span style={styles.replyAuthor} title={entry.authorName} data-room-reply-author="">{entry.authorName}</span>
          {authorDeleted ? <Tag tone="neutral">{t('roomAuthorDeleted')}</Tag> : null}
          {handoffFromName !== undefined ? (
            <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden' }} title={t('roomHandoffFromBadge', { name: handoffFromName })}>
              <Tag tone="info">
                <span style={styles.replyHandoffFromTag} data-room-handoff-from={handoffFromName}>
                  {t('roomHandoffFromBadge', { name: handoffFromName })}
                </span>
              </Tag>
            </span>
          ) : null}
          {groupDefaultCwd === undefined
            || entry.cwd.trim().replace(/\/+$/, '') !== groupDefaultCwd.trim().replace(/\/+$/, '') ? (
            <>
              <MetaDot style={META_DOT_COMPACT_STYLE} />
              <span style={styles.replyCwd} title={entry.cwd} data-room-reply-cwd="">{shortRepo}</span>
            </>
          ) : null}
        </>
      )}
      processLabel={processLabel}
      processExpanded={focusMode ? (useChronologicalFocus ? allFocusRunsOpen : focusProcessOpen) : expanded}
      processTriggerRef={processTriggerRef}
      onToggleProcess={focusMode ? (hasFocusProcess ? handleToggleFocusProcess : undefined) : handleToggleProcess}
      onProcessKeyDown={focusMode ? (hasFocusProcess ? handleFocusProcessEsc : undefined) : handleProcessEsc}
      t={t}
    />
  )

  const focusAllEmptyBody = useChronologicalFocus
    && focusSegmentRuns.every(({ runs }) => runs.every(r => r.kind !== 'text'))

  const hasExpandBtn = !focusMode && !expanded && hasMore
  const hasInlineMeta = (hasActivities && onSelectActivity !== undefined) || compacted
  const cornerPadRight = hasExpandBtn ? 196 : (focusMode ? 72 : 96)
  const bodyDirectPadRight = !hasInlineMeta && deliverableFiles.length === 0 ? cornerPadRight : 0

  return (
    <article
      className={flashHighlight ? 'acp-turn-row acp-turn-locate-flash' : 'acp-turn-row'}
      style={rowStyle}
      data-room-card-key={cardKey}
      data-room-reply={entry.seq}
      data-room-reply-chat={entry.chatId}
      data-room-reply-turn={entry.turnSeq > 0 ? entry.turnSeq : undefined}
      data-room-reply-expanded={!focusMode && expanded ? '' : undefined}
      data-room-reply-focus-mode={focusMode ? '' : undefined}
      data-room-reply-superseded={isSupersededError ? '' : undefined}
      data-room-flash-highlight={flashHighlight ? '' : undefined}
      onKeyDown={!focusMode && expanded ? handleProcessEsc : undefined}
    >
      <div
        style={!focusMode && expanded ? styles.replyHeaderExpanded : styles.replyStickyHeader}
        data-room-sticky-header={!focusMode && expanded ? '' : undefined}
        onClick={!focusMode && expanded ? handleExpandedHeaderClick : undefined}
      >
        {headerNode}
      </div>
      <div
        style={styles.replyBodyWrap}
        data-room-reply-body-wrap={entry.seq}
        data-room-reading-col=""
      >
      {/* D123 H1 + Decision #2 + D130 D1 + D131: In Focus Direct View, render blocks strictly in arrival order
          (DSH `foldedReplies: 'all'`: every prose text run visible in place; each contiguous process run folds
          independently to 1 line; steer boundaries keep inline user bubbles). Legacy replies without blocks fall back to `entry.output`. */}
      {focusMode ? (
        useChronologicalFocus ? (
          <div data-focus-segmented={hasSteerSegments ? '' : undefined} data-room-chronological="">
            {(() => {
              let firstProcessMarked = false
              return focusSegmentRuns.map(({ seg, runs }, segIdx) => {
                const isLastSegment = seg.index === focusSegmentRuns.length - 1
                const prevSegHadContent = segIdx > 0 && (focusSegmentRuns[segIdx - 1]?.seg.blocks.length ?? 0) > 0
                let segFirstProcessMarked = false
                return (
                  <div key={seg.index}>
                    {seg.steer !== undefined ? (
                      <FocusSteerBubble text={seg.steer.text} at={seg.steer.at} batchStart={prevSegHadContent} now={now} t={t} />
                    ) : null}
                    <div data-focus-segment={hasSteerSegments ? seg.index : undefined}>
                      {runs.map((run, runIdx) => {
                        if (run.kind === 'process') {
                          const runKey = `${seg.index}:${runIdx}`
                          const isOpen = openFocusRuns.has(runKey)
                          const isFirstOverall = !firstProcessMarked
                          firstProcessMarked = true
                          const isFirstInSeg = !segFirstProcessMarked
                          segFirstProcessMarked = true
                          return (
                            <div key={runKey} style={styles.replyBody} data-room-reading-col="">
                              <Button
                                size="sm"
                                variant="ghost"
                                style={styles.focusReplyFoldBtn}
                                data-focus-process-toggle={isFirstOverall ? entry.seq : undefined}
                                data-focus-segment-process-toggle={hasSteerSegments && isFirstInSeg ? seg.index : undefined}
                                data-focus-run-toggle={runKey}
                                aria-expanded={isOpen}
                                onClick={() => { handleToggleFocusRun(runKey) }}
                              >
                                <span>{isOpen ? '▾' : '▸'}</span>
                                <span>{t('focusProcessFold', { count: run.blocks.length })}</span>
                              </Button>
                              {isOpen ? (
                                <div style={styles.replyBlocksBox} data-room-focus-process="" tabIndex={-1} onKeyDown={handleFocusProcessEsc}>
                                  <TurnBlocks
                                    blocks={run.blocks}
                                    live={false}
                                    cwd={entry.cwd}
                                    defaultExpandProcess
                                    ungroupedProcess
                                    t={t}
                                  />
                                </div>
                              ) : null}
                            </div>
                          )
                        }
                        return (
                          <div
                            key={`${seg.index}:${runIdx}`}
                            style={styles.replyBody}
                            data-room-reply-body=""
                            data-focus-segment-body={hasSteerSegments ? seg.index : undefined}
                            data-room-reading-col=""
                          >
                            <div data-room-reply-full="">
                              {run.truncated === 'tail' ? (
                                <p style={styles.noticeText} data-head-omitted="">{t('turnHeadOmitted')}</p>
                              ) : null}
                              <AcpMarkdownLinks
                                cwd={entry.cwd}
                                chatId={entry.chatId}
                                onPreviewFile={onPreviewFile}
                                onOpenWorkspacePath={onOpenWorkspacePath}
                                t={t}
                              >
                                <DetailMarkdown text={run.text} variant="body" t={t} />
                              </AcpMarkdownLinks>
                              {run.truncated === 'head' ? (
                                <p style={styles.noticeText} data-tail-omitted="">{t('turnTailOmitted')}</p>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                      {isLastSegment && focusAllEmptyBody && hasMainOutput ? (
                        <div style={styles.replyBody} data-room-reply-body="" data-room-reading-col="">
                          <div data-room-reply-full="">
                            <AcpMarkdownLinks
                              cwd={entry.cwd}
                              chatId={entry.chatId}
                              onPreviewFile={onPreviewFile}
                              onOpenWorkspacePath={onOpenWorkspacePath}
                              t={t}
                            >
                              <DetailMarkdown text={entry.output} variant="body" t={t} />
                            </AcpMarkdownLinks>
                            {resolvedFinal.truncated ? (
                              <p style={styles.noticeText} data-tail-omitted="">{t('turnTailOmitted')}</p>
                            ) : null}
                          </div>
                        </div>
                      ) : isLastSegment && !hasMainOutput ? (
                        <div style={styles.replyBody} data-room-reply-body="" data-room-reading-col="">
                          {entry.stopReason === 'completed' ? (
                            <p style={styles.noticeText} data-room-empty-reply="">{t('roomReplyEmptyText')}</p>
                          ) : entry.stopReason === 'aborted' ? (
                            <p style={styles.noticeText} data-room-aborted-reply="">{t('roomReplyAborted')}</p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )
              })
            })()}
          </div>
        ) : (
          <>
            {hasFocusProcess ? (
              <div style={styles.replyBody} data-room-reading-col="">
                <Button
                  size="sm"
                  variant="ghost"
                  style={styles.focusReplyFoldBtn}
                  data-focus-process-toggle={entry.seq}
                  aria-expanded={focusProcessOpen}
                  onClick={handleToggleFocusProcess}
                >
                  <span>{focusProcessOpen ? '▾' : '▸'}</span>
                  <span>
                    {focusStepCount > 0
                      ? t('focusProcessFold', { count: focusStepCount })
                      : t('focusProcessFoldGeneric')}
                  </span>
                </Button>
                {focusProcessOpen ? (
                  <div style={styles.replyBlocksBox} data-room-focus-process="" tabIndex={-1} onKeyDown={handleFocusProcessEsc}>
                    {fullState.status === 'loading' ? (
                      <p style={styles.noticeText}>{t('loadingFull')}</p>
                    ) : fullState.status === 'error' ? (
                      <p role="alert" style={styles.errorText}>{t('roomLoadError')}</p>
                    ) : processBlocks.length > 0 ? (
                      <TurnBlocks
                        blocks={processBlocks}
                        live={false}
                        cwd={entry.cwd}
                        defaultExpandProcess
                        ungroupedProcess
                        t={t}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* Fallback while TurnLogEntry.blocks loads or if extreme truncation dropped steer blocks */}
            {steeredPosts !== undefined && steeredPosts.length > 0 ? (
              steeredPosts.map(sp => (
                <FocusSteerBubble key={sp.seq} text={sp.text} at={sp.at} now={now} t={t} />
              ))
            ) : null}
            <div style={styles.replyBody} data-room-reply-body="" data-room-reading-col="">
              {hasMainOutput ? (
                <div data-room-reply-full="">
                  <AcpMarkdownLinks
                    cwd={entry.cwd}
                    chatId={entry.chatId}
                    onPreviewFile={onPreviewFile}
                    onOpenWorkspacePath={onOpenWorkspacePath}
                    t={t}
                  >
                    <DetailMarkdown text={entry.output} variant="body" t={t} />
                  </AcpMarkdownLinks>
                  {resolvedFinal.truncated ? (
                    <p style={styles.noticeText} data-tail-omitted="">{t('turnTailOmitted')}</p>
                  ) : null}
                </div>
              ) : entry.stopReason === 'completed' ? (
                <p style={styles.noticeText} data-room-empty-reply="">{t('roomReplyEmptyText')}</p>
              ) : entry.stopReason === 'aborted' ? (
                <p style={styles.noticeText} data-room-aborted-reply="">{t('roomReplyAborted')}</p>
              ) : null}
            </div>
          </>
        )
      ) : expanded ? (
        fullState.status === 'ready' && hasChronologicalText ? (
          <div style={styles.replyBody} data-room-reply-body="" data-room-reply-full="" data-room-chronological="" data-room-expanded-process="" data-room-reading-col="" tabIndex={-1}>
            <AcpMarkdownLinks
              cwd={entry.cwd}
              chatId={entry.chatId}
              onPreviewFile={onPreviewFile}
              onOpenWorkspacePath={onOpenWorkspacePath}
              t={t}
            >
              <TurnBlocks
                blocks={chronologicalBlocks}
                live={false}
                cwd={entry.cwd}
                defaultExpandProcess={defaultExpandProcess}
                t={t}
              />
            </AcpMarkdownLinks>
          </div>
        ) : (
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
                <>
                  <AcpMarkdownLinks
                    cwd={entry.cwd}
                    chatId={entry.chatId}
                    onPreviewFile={onPreviewFile}
                    onOpenWorkspacePath={onOpenWorkspacePath}
                    t={t}
                  >
                    <DetailMarkdown text={entry.output} variant="body" t={t} />
                  </AcpMarkdownLinks>
                  {resolvedFinal.truncated ? (
                    <p style={styles.noticeText} data-tail-omitted="">{t('turnTailOmitted')}</p>
                  ) : null}
                </>
              ) : entry.stopReason === 'completed' ? (
                <p style={styles.noticeText} data-room-empty-reply="">{t('roomReplyEmptyText')}</p>
              ) : entry.stopReason === 'aborted' ? (
                <p style={styles.noticeText} data-room-aborted-reply="">{t('roomReplyAborted')}</p>
              ) : null}
            </div>
          </>
        )
      ) : (
        <div
          style={bodyDirectPadRight > 0 ? { ...styles.replyBody, paddingRight: bodyDirectPadRight } : styles.replyBody}
          data-room-reply-body=""
          data-room-reading-col=""
        >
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
            entry.error === 'auth-required' ? (
              <p style={styles.errorText}>{authGuideForBackend(backendDisplay, t)}</p>
            ) : entry.error === 'file-unsupported-backend' ? (
              <p style={styles.errorText}>{t('roomFileUnsupportedByBackend')}</p>
            ) : entry.error === 'image-unsupported-backend' ? (
              <p style={styles.errorText}>{t('roomImageUnsupportedByBackend')}</p>
            ) : entry.errorDetails !== undefined ? (
              <WorkbenchErrorBanner
                error={formatWorkbenchActionError({ code: 'acp-resume/start-failed', details: entry.errorDetails }, t)}
                inline
                t={t}
              />
            ) : (
              <p style={styles.errorText}>{t('roomReplyError')}</p>
            )
          ) : null}
          {onRetry !== undefined && !memberInFlight && !authorDeleted && entry.error !== 'file-unsupported-backend' && entry.error !== 'image-unsupported-backend' ? (
            <Button size="sm" variant="outline" data-room-retry-reply={entry.seq} onClick={handleRetry}>
              {t('roomRetrySend')}
            </Button>
          ) : null}
        </div>
      ) : isBackendFault ? (
        <div
          style={styles.replyErrorRow}
          role="alert"
          data-room-error-kind="backend-fault"
          data-room-backend-fault={entry.seq}
          data-room-reading-col=""
        >
          <p style={styles.errorText}>{t('roomReplyBackendFaultHint')}</p>
          {onResetSession !== undefined && !memberInFlight && !authorDeleted ? (
            <Button
              size="sm"
              variant="primary"
              disabled={resettingSession}
              data-room-reset-session={entry.chatId}
              onClick={handleResetSession}
            >
              {resettingSession ? t('roomReplyResettingSession') : t('roomReplyResetSession')}
            </Button>
          ) : null}
          {onRetry !== undefined && !memberInFlight && !authorDeleted ? (
            <Button
              size="sm"
              variant="outline"
              disabled={resettingSession}
              data-room-retry-reply={entry.seq}
              onClick={handleRetry}
            >
              {t('roomRetrySend')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {deliverableFiles.length > 0 ? (
        <div
          style={!hasInlineMeta ? { ...styles.replyFooterBar, paddingRight: cornerPadRight } : styles.replyFooterBar}
          data-room-deliverables=""
        >
          <div style={styles.deliverablesRow}>
            <ReplyDeliverablesFiles
              chatId={entry.chatId}
              cwd={entry.cwd}
              files={deliverableFiles}
              onPreviewFile={onPreviewFile}
              onOpenWorkspacePath={onOpenWorkspacePath}
              t={t}
            />
          </div>
        </div>
      ) : null}
      {hasInlineMeta ? (
        <div
          style={{ ...styles.replyInlineMetaRow, paddingRight: cornerPadRight }}
          data-room-reply-meta={entry.seq}
        >
          {hasActivities && onSelectActivity !== undefined ? (
            <RoomActivityChips
              entry={entry}
              onSelectActivity={onSelectActivity}
              t={t}
            />
          ) : null}
          {compacted ? (
            <button
              type="button"
              style={styles.compactedTagBtn}
              data-room-reply-compacted={entry.seq}
              aria-expanded={compactedDetailOpen}
              onClick={() => { setCompactedDetailOpen(v => !v) }}
            >
              {t('roomReplyCompactedTag')}
            </button>
          ) : null}
        </div>
      ) : null}
      <div style={styles.replyCornerActions} data-room-reply-corner={entry.seq}>
        {hasExpandBtn || hasMainOutput ? (
          <div style={styles.replyCornerAlways}>
            {hasExpandBtn ? (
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
            {hasMainOutput ? (
              <Button
                size="sm"
                variant="ghost"
                style={styles.replyIconBtn}
                aria-label={t(copiedReply ? 'roomCopiedPrompt' : 'roomCopyReplyAria')}
                title={t(copiedReply ? 'roomCopiedPrompt' : 'roomCopyReplyAria')}
                data-room-reply-copy={entry.seq}
                data-focus-copy-reply={focusMode ? entry.seq : undefined}
                data-copied={copiedReply ? '' : undefined}
                onClick={handleCopyReply}
              >
                {copiedReply ? CHECK_ICON : COPY_ICON}
              </Button>
            ) : null}
          </div>
        ) : null}
        <div
          className={CARD_HOVER_FOOTER_CLASS}
          style={styles.replyCornerHover}
          data-room-reply-footer-actions={entry.seq}
        >
          {!focusMode && !authorDeleted ? (
            <ReplyOverflowMenu
              chatId={entry.chatId}
              onOpenChat={handleOpenChat}
              onRetry={onRetry !== undefined && !memberInFlight && (isActiveError || isBackendFault || entry.stopReason === 'aborted') ? handleRetry : undefined}
              t={t}
            />
          ) : null}
          <span
            style={styles.replyFooterTime}
            data-room-reply-time={entry.seq}
            title={formatTurnTimeTitle(t, { at: entry.at }, now)}
          >
            {formatTurnTime(t, { at: entry.at }, now)}
          </span>
        </div>
      </div>
      </div>
      {compacted && compactedDetailOpen ? (
        <p style={styles.compactedDetailLine} data-room-reply-compacted-detail={entry.seq} data-room-reading-col="">
          {t('roomReplyCompactedDetail')}
        </p>
      ) : null}
      {showFreshSessionTrace ? (
        <div style={styles.handoffTraceLine} data-room-session-rebuilt={entry.seq} data-room-reading-col="">
          {t('roomSystemSessionRebuilt', { name: entry.authorName })}
        </div>
      ) : null}
      {abortedWithoutHandoff ? (
        <div style={styles.handoffTraceLine} data-room-aborted-no-handoff={entry.seq} data-room-reading-col="">
          {t('roomHandoffAbortedNone')}
        </div>
      ) : null}
      {/* D116 §2: Room stream shows ONLY whisper-quiet trace lines; approval actions live in right-rail "待你拍板". */}
      {handoffTraces !== undefined && handoffTraces.length > 0 ? (
        <div style={styles.handoffList} data-room-handoff-list={entry.seq} data-room-reading-col="">
          {handoffTraces.map((h) => {
            const label = formatHandoffTraceLabel(h, t)
            const clickable = onSelectHandoffTrace !== undefined && (h.state === 'pending' || h.state === 'approved')
            const isFailed = h.state === 'approved' && h.outcome === 'failed'
            const isPending = h.state === 'pending'
            const toneStyle = isFailed
              ? styles.handoffTraceFailed
              : isPending
                ? styles.handoffTracePendingBtn
                : undefined
            if (clickable) {
              return (
                <button
                  key={h.handoffId}
                  type="button"
                  style={{ ...styles.handoffTraceBtn, ...toneStyle }}
                  data-room-handoff-trace={h.handoffId}
                  data-room-handoff-state={h.state}
                  data-room-handoff-outcome={h.outcome}
                  onClick={() => { onSelectHandoffTrace(h) }}
                >
                  <span>{label}</span>
                  {h.fromLeftGroup === true ? (
                    <>
                      <MetaDot style={META_DOT_COMPACT_STYLE} />
                      <span>{t('decisionFromLeftGroup')}</span>
                    </>
                  ) : null}
                  <span aria-hidden="true">›</span>
                </button>
              )
            }
            return (
              <div
                key={h.handoffId}
                style={{ ...styles.handoffTraceLine, ...toneStyle }}
                data-room-handoff-trace={h.handoffId}
                data-room-handoff-state={h.state}
                data-room-handoff-outcome={h.outcome}
              >
                <span>{label}</span>
                {h.fromLeftGroup === true ? (
                  <>
                    <MetaDot style={META_DOT_COMPACT_STYLE} />
                    <span>{t('decisionFromLeftGroup')}</span>
                  </>
                ) : null}
                {h.state === 'expired' && onManualApproveHandoff !== undefined ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyChatIds?.has(h.targetChatId) === true}
                    style={{ ...GHOST_LINK_STYLE, height: 20, fontSize: FONT_SIZE_MICRO, padding: '0 4px' }}
                    data-room-handoff-manual-approve={h.handoffId}
                    onClick={() => { onManualApproveHandoff(h) }}
                  >
                    {t('roomHandoffManualApprove')}
                  </Button>
                ) : null}
                {h.state === 'expired' && onIgnoreHandoffTrace !== undefined ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    style={{ ...GHOST_LINK_STYLE, height: 20, fontSize: FONT_SIZE_MICRO, padding: '0 4px' }}
                    data-room-handoff-ignore={h.handoffId}
                    onClick={() => { onIgnoreHandoffTrace(h.handoffId) }}
                  >
                    {t('roomHandoffDismiss')}
                  </Button>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </article>
  )
})

/**
 * Live running member card inside the Group Room (D100 D + D105 balance):
 * - Collapsed: 1-line status header (phase + elapsed, Stop `■`) + adaptive tail window capped at
 *   `LIVE_TAIL_WINDOW_HEIGHT` showing recent tool/thought steps; card actions (展开完整对话 / `⋯`) live in the hover footer (2.1.2).
 * - Expanded: full `TurnBlocks` process view (with `steer` blocks stripped) and neutral header tint.
 */
const GroupRunningMemberCard = memo(function GroupRunningMemberCard({
  cardKey: explicitCardKey,
  handoffFromName,
  steeredPosts,
  member,
  groupDefaultCwd,
  effectiveStartedAt,
  now,
  tabVisible,
  expanded,
  allowBreath = true,
  focusMode = false,
  flashHighlight = false,
  stopping,
  onToggleExpand,
  onOpenChat,
  onScrollToTop,
  onQuickReply,
  onStopMember,
  onLiveActivity,
  onRunningInViewChange,
  mentionCandidates,
  follow,
  t,
}: {
  readonly cardKey?: string
  readonly handoffFromName?: string
  readonly steeredPosts?: readonly PanelGroupUserPost[]
  readonly member: ResolvedRoomMember
  readonly groupDefaultCwd?: string
  readonly effectiveStartedAt: number
  readonly now: number
  readonly tabVisible: boolean
  readonly expanded: boolean
  /** D124 Plan C + D112 condition ②: Allow pure-opacity 2s in-phase breathing on the avatar dot (capped ≤4 visible cards). */
  readonly allowBreath?: boolean
  readonly focusMode?: boolean
  readonly flashHighlight?: boolean
  readonly stopping: boolean
  readonly onToggleExpand: (key: string, opts?: { readonly openProcess?: boolean }) => void
  readonly onOpenChat: (chatId: string) => void
  readonly onScrollToTop?: () => void
  readonly onQuickReply: (botId: string | undefined, chatId: string, fallbackName: string) => void
  readonly onStopMember?: (chatId: string) => void
  readonly onLiveActivity?: (chatId: string) => void
  readonly onRunningInViewChange?: (chatId: string, inView: boolean) => void
  readonly mentionCandidates?: readonly MentionCandidate[]
  readonly follow?: FollowTurn
  readonly t: PanelTranslate
}): ReactNode {
  const inFlight = member.chat.inFlight
  const cardKey = explicitCardKey ?? `${inFlight?.handoffRootPostSeq ?? inFlight?.inReplyToSeq ?? 0}:${member.chatId}`
  const [cardRef, cardInView] = useInView<HTMLElement>()
  const processTriggerRef = useRef<HTMLButtonElement>(null)
  const tailScrollRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<Extract<LiveFrame, { kind: 'snapshot' }> | undefined>(undefined)
  // D123 Decision #2: In Focus Direct View, running process starts expanded by default (user may still collapse it).
  const [focusRunningCollapsed, setFocusRunningCollapsed] = useState(false)
  // D130 Appendix #2: Closed upper segments (before a steer, with no active in_progress tool) may be folded to 1 line without remounting.
  const [foldedLiveSegments, setFoldedLiveSegments] = useState<ReadonlySet<number>>(() => new Set())
  useEffect(() => {
    setFoldedLiveSegments(new Set())
  }, [cardKey])
  const toggleFoldedLiveSegment = useCallback((segIndex: number) => {
    setFoldedLiveSegments(prev => {
      const next = new Set(prev)
      if (next.has(segIndex)) next.delete(segIndex)
      else next.add(segIndex)
      return next
    })
  }, [])
  const effectiveExpanded = focusMode ? !focusRunningCollapsed : expanded

  // D124 Plan C: Notify parent only on viewport enter/leave transitions (0 calls during streaming frames).
  useEffect(() => {
    if (onRunningInViewChange === undefined) return
    onRunningInViewChange(member.chatId, cardInView)
    return () => { onRunningInViewChange(member.chatId, true) }
  }, [cardInView, member.chatId, onRunningInViewChange])

  // Observe live stream while visible so the tail window tracks current actions; stops immediately on leave (D46).
  useEffect(() => {
    if (!tabVisible || follow === undefined || inFlight === undefined) {
      setFrame(undefined)
      return
    }
    return follow(member.chatId, inFlight.startedAt, view => {
      if (view.kind === 'snapshot') {
        setFrame(view)
        onLiveActivity?.(member.chatId)
      }
    })
  }, [follow, inFlight, member.chatId, onLiveActivity, tabVisible])

  const liveBlocks = useMemo(
    () => (frame?.blocks === undefined ? undefined : frame.blocks.filter(b => b.kind !== 'steer')),
    [frame?.blocks],
  )
  // D130 D1 + Appendix #3: Always use the segmented container in Focus Direct (0 steers = 1 segment)
  // so the 0->1 steer transition NEVER remounts Segment 0 or resets expanded tool disclosures inside it.
  const focusLiveSegments = useMemo(
    () => (focusMode && frame?.blocks !== undefined ? splitFocusTurnSegments(frame.blocks) : []),
    [focusMode, frame?.blocks],
  )
  const useFocusSegmentedContainer = focusMode === true
    && (focusLiveSegments.length > 0 || (steeredPosts?.length ?? 0) > 0 || (liveBlocks !== undefined && liveBlocks.length > 0))
  // D116 #19: If the running Bot already wrote `@Peer` handoff text mid-turn, show a quiet 1-line note
  // explaining that the proposal will appear in "待你拍板" once this turn settles.
  const pendingLiveHandoffTarget = useMemo(() => {
    if (mentionCandidates === undefined || mentionCandidates.length <= 1) return undefined
    const liveText = frame?.text ?? ''
    if (liveText === '' || (!liveText.includes('@') && !liveText.includes('＠'))) return undefined
    return extractReplyHandoffProposals(liveText, member.chatId, mentionCandidates)[0]?.targetName
  }, [frame?.text, member.chatId, mentionCandidates])
  const tailLines = useMemo(
    () => extractLiveTailLines(liveBlocks, t),
    [liveBlocks, t],
  )

  // Phase 3.6: Auto-scroll the fixed-height clipped (`overflowY: 'hidden'`) tail window to the latest step on every update.
  useLayoutEffect(() => {
    if (effectiveExpanded) return
    const el = tailScrollRef.current
    if (el !== null) el.scrollTop = el.scrollHeight
  }, [effectiveExpanded, tailLines])

  const handleToggle = useCallback(() => {
    if (focusMode) setFocusRunningCollapsed(v => !v)
    else onToggleExpand(cardKey, { openProcess: true })
  }, [cardKey, focusMode, onToggleExpand])
  const handleExpandedHeaderClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!effectiveExpanded) return
    const target = e.target
    if (target instanceof HTMLElement && target.closest('button, a, [role="button"], [role="menuitem"]') !== null) return
    if (focusMode) setFocusRunningCollapsed(true)
    else onToggleExpand(cardKey)
  }, [cardKey, effectiveExpanded, focusMode, onToggleExpand])
  const handleTailClick = useCallback(() => {
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim() !== '') return
    if (focusMode) setFocusRunningCollapsed(false)
    else onToggleExpand(cardKey, { openProcess: true })
  }, [cardKey, focusMode, onToggleExpand])
  const handleProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !effectiveExpanded) return
    e.preventDefault()
    e.stopPropagation()
    if (focusMode) setFocusRunningCollapsed(true)
    else onToggleExpand(cardKey)
    requestAnimationFrame(() => {
      processTriggerRef.current?.focus()
    })
  }, [cardKey, effectiveExpanded, focusMode, onToggleExpand])
  const handleOpenChat = useCallback(() => { onOpenChat(member.chatId) }, [member.chatId, onOpenChat])
  const handleQuickReply = useCallback(() => {
    onQuickReply(member.botId, member.chatId, member.name)
  }, [member.botId, member.chatId, member.name, onQuickReply])
  const handleStop = useCallback(() => { onStopMember?.(member.chatId) }, [member.chatId, onStopMember])

  if (inFlight === undefined) return null

  const shortRepo = shortRepoName(member.cwd)
  const phaseKey = runningPhaseLabelKey(liveBlocks)
  const isStuck = inFlight.stuck === true
  const stuckSilentMins = isStuck
    ? Math.max(1, Math.floor(Math.max(0, now - (inFlight.lastActivityAt ?? inFlight.startedAt)) / 60_000))
    : 0
  const breatheActive = allowBreath && tabVisible && cardInView && !isStuck
  const headerNode = (
    <ConversationTurnHeader
      dotState={undefined}
      stillDot={!tabVisible || !cardInView || isStuck}
      alwaysShowActions={isStuck}
      lead={(
        <>
          <BotAvatar
            botId={member.botId}
            chatId={member.chatId}
            name={member.name}
            avatar={member.avatar}
            size={18}
            badge={isStuck ? 'error' : 'running'}
            still={!breatheActive}
            breathe={breatheActive}
          />
          <span style={styles.replyAuthor} title={member.name}>{member.name}</span>
          {handoffFromName !== undefined ? (
            <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden' }} title={t('roomHandoffFromBadge', { name: handoffFromName })}>
              <Tag tone="info">
                <span style={styles.replyHandoffFromTag} data-room-handoff-from={handoffFromName}>
                  {t('roomHandoffFromBadge', { name: handoffFromName })}
                </span>
              </Tag>
            </span>
          ) : null}
          {groupDefaultCwd === undefined
            || member.cwd.trim().replace(/\/+$/, '') !== groupDefaultCwd.trim().replace(/\/+$/, '') ? (
            <>
              <MetaDot style={META_DOT_COMPACT_STYLE} />
              <span style={styles.replyCwd} title={member.cwd} data-room-running-cwd="">{shortRepo}</span>
            </>
          ) : null}
        </>
      )}
      processLabel={isStuck ? (
        <span
          style={{
            ...styles.replyStatusRunning,
            color: 'var(--dsw-alias-state-warn-primary)',
            fontWeight: 500,
          }}
          data-room-running-status=""
          data-room-running-stuck={member.chatId}
          title={t('roomMemberStuckTitle', { name: member.name, mins: stuckSilentMins })}
        >
          <span>{t('roomMemberStuckLabel')}</span>
          <MetaDot style={META_DOT_INLINE_STYLE} />
          <span>{t('roomMemberStuckSilentMins', { mins: stuckSilentMins })}</span>
        </span>
      ) : (
        <span style={styles.replyStatusRunning} data-room-running-status="">
          <span>{t(phaseKey)}</span>
          <MetaDot style={META_DOT_INLINE_STYLE} />
          <LiveElapsed startedAt={effectiveStartedAt} now={now} t={t} label="bare" style={{ color: 'inherit' }} />
        </span>
      )}
      processExpanded={effectiveExpanded}
      processTriggerRef={processTriggerRef}
      onToggleProcess={handleToggle}
      onProcessKeyDown={handleProcessEsc}
      pinnedActions={onStopMember !== undefined ? (
        <Button
          size="sm"
          variant={isStuck ? 'outline' : 'ghost'}
          style={isStuck ? {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 22,
            padding: '0 8px',
            borderRadius: 6,
            fontSize: FONT_SIZE_MICRO,
            fontWeight: 600,
            color: 'var(--dsw-alias-state-warn-primary)',
            background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.14))',
            border: '1px solid var(--dsw-alias-state-warn-primary)',
          } : styles.replyIconBtn}
          disabled={stopping}
          aria-label={t('roomStopMemberAria', { name: member.name })}
          title={isStuck ? t('roomMemberStuckTitle', { name: member.name, mins: stuckSilentMins }) : t('roomStopMemberAria', { name: member.name })}
          data-room-stop-member={member.chatId}
          data-room-stop-highlighted={isStuck ? 'true' : undefined}
          onClick={handleStop}
        >
          {STOP_ICON}
          {isStuck ? <span>{t('roomMemberStuckStopAction')}</span> : null}
        </Button>
      ) : undefined}
      t={t}
    />
  )

  return (
    <article
      ref={cardRef}
      className={flashHighlight ? 'acp-turn-row acp-turn-locate-flash' : 'acp-turn-row'}
      style={styles.runningCardRow}
      data-room-card-key={cardKey}
      data-room-running-card={member.chatId}
      data-room-running-expanded={effectiveExpanded ? '' : undefined}
      data-room-flash-highlight={flashHighlight ? '' : undefined}
      data-detail-offscreen={(!tabVisible || !cardInView) ? '' : undefined}
      onKeyDown={effectiveExpanded ? handleProcessEsc : undefined}
    >
      <div
        style={effectiveExpanded ? styles.replyHeaderExpanded : styles.replyStickyHeader}
        data-room-sticky-header={effectiveExpanded ? '' : undefined}
        onClick={effectiveExpanded ? handleExpandedHeaderClick : undefined}
      >
        {headerNode}
      </div>
      <div style={styles.liveBodyWrap} data-room-live-body-wrap={member.chatId} data-room-reading-col="">
        {effectiveExpanded ? (
          <div style={styles.liveExpandedBox} data-room-live-process="" tabIndex={-1} onKeyDown={handleProcessEsc}>
          {useFocusSegmentedContainer ? (
            <div data-focus-segmented="">
              {(() => {
                const segs = focusLiveSegments.length > 0
                  ? focusLiveSegments
                  : [{ index: 0, blocks: liveBlocks ?? [], processBlocks: [], trailingText: '' }]
                const extraSteers = (steeredPosts ?? []).slice(Math.max(0, segs.length - 1))
                return (
                  <>
                    {segs.map((seg, idx, arr) => {
                      const isLast = idx === arr.length - 1 && extraSteers.length === 0
                      const segHasActiveTool = seg.blocks.some(b => b.kind === 'tool' && (b.status === 'in_progress' || b.status === 'pending'))
                      const segClosed = !isLast && !segHasActiveTool
                      const segProcessCount = seg.blocks.filter(b => b.kind !== 'text').length
                      const segFolded = segClosed && foldedLiveSegments.has(seg.index)
                      const prevSegHadContent = idx > 0 && (arr[idx - 1]?.blocks.length ?? 0) > 0
                      return (
                        <div key={seg.index}>
                          {seg.steer !== undefined ? (
                            <FocusSteerBubble
                              text={seg.steer.text}
                              at={seg.steer.at}
                              batchStart={prevSegHadContent}
                              now={now}
                              t={t}
                            />
                          ) : null}
                          {segClosed && segProcessCount > 0 ? (
                            <button
                              type="button"
                              style={styles.focusSegmentFoldBtn}
                              data-focus-segment-fold={seg.index}
                              aria-expanded={!segFolded}
                              onClick={() => { toggleFoldedLiveSegment(seg.index) }}
                            >
                              <span style={{ display: 'inline-flex', transform: segFolded ? 'rotate(-90deg)' : undefined }}>
                                <IconChevronDownOutlineRegular size={12} />
                              </span>
                              <span>{segFolded ? t('focusSegmentExpand', { count: segProcessCount }) : t('focusSegmentCollapse')}</span>
                            </button>
                          ) : null}
                          <div
                            data-focus-segment={seg.index}
                            data-focus-segment-closed={segClosed ? '' : undefined}
                            hidden={segFolded || undefined}
                          >
                            {seg.blocks.length > 0 ? (
                              <TurnBlocks
                                blocks={seg.blocks}
                                live={isLast || segHasActiveTool}
                                active={tabVisible && (isLast || segHasActiveTool)}
                                cwd={member.cwd}
                                defaultExpandProcess
                                ungroupedProcess
                                t={t}
                              />
                            ) : null}
                          </div>
                        </div>
                      )
                    })}
                    {/* Any steer post just submitted before the next 150ms LiveFrame echoes `{ kind: 'steer' }` lands below the last segment. */}
                    {extraSteers.map((sp, extraIdx) => (
                      <FocusSteerBubble
                        key={sp.seq}
                        text={sp.text}
                        at={sp.at}
                        batchStart={extraIdx === 0 && (segs.at(-1)?.blocks.length ?? 0) > 0}
                        now={now}
                        t={t}
                      />
                    ))}
                  </>
                )
              })()}
            </div>
          ) : liveBlocks !== undefined && liveBlocks.length > 0 ? (
            <TurnBlocks blocks={liveBlocks} live active={tabVisible} cwd={member.cwd} defaultExpandProcess ungroupedProcess={focusMode} t={t} />
          ) : (
            <>
              {tailLines.map((line, idx) => (
                <div
                  key={line.key}
                  style={{ ...styles.liveTailLine, ...(idx === tailLines.length - 1 ? styles.liveTailLatest : styles.liveTailRecent) }}
                >
                  <span style={styles.liveTailIcon} aria-hidden="true">
                    {line.kind === 'tool'
                      ? toolIcon(line.toolKind)
                      : line.kind === 'thought'
                        ? <IconThinkOutlineRegular size={14} />
                        : <IconSparkleRegular size={14} />}
                  </span>
                  <span style={styles.liveTailTextWrap}>
                    <span style={styles.liveTailText}>{line.text}</span>
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      ) : (
        <div
          ref={tailScrollRef}
          style={styles.liveTailBox}
          data-room-live-tail={member.chatId}
          data-room-live-summary={member.chatId}
          onClick={handleTailClick}
        >
          {tailLines.map((line, idx) => {
            const isLatest = idx === tailLines.length - 1
            const isRecent = idx >= tailLines.length - 3 && !isLatest
            const toneStyle = line.failed
              ? styles.liveTailFailed
              : isLatest
                ? styles.liveTailLatest
                : isRecent
                  ? styles.liveTailRecent
                  : styles.liveTailOld
            const rowIcon = line.kind === 'tool'
              ? toolIcon(line.toolKind)
              : line.kind === 'thought'
                ? <IconThinkOutlineRegular size={14} />
                : <IconSparkleRegular size={14} />
            return (
              <div
                key={line.key}
                style={{ ...styles.liveTailLine, ...toneStyle }}
                data-room-live-tail-line={idx}
                data-room-live-tail-latest={isLatest ? '' : undefined}
                title={line.text}
              >
                <span style={styles.liveTailIcon} aria-hidden="true">{rowIcon}</span>
                <span style={styles.liveTailTextWrap}>
                  <span style={styles.liveTailText}>{line.text}</span>
                </span>
                {line.durationMs !== undefined ? (
                  <span style={styles.liveTailDuration}>{formatSettledDuration(t, line.durationMs)}</span>
                ) : null}
              </div>
            )
          })}
        </div>
        )}
        <div
          className={CARD_HOVER_FOOTER_CLASS}
          style={styles.liveHoverActions}
          data-room-running-footer-actions={member.chatId}
          onClick={(e) => { e.stopPropagation() }}
        >
          <ReplyOverflowMenu
            chatId={member.chatId}
            focusMode={focusMode}
            onOpenChat={!focusMode ? handleOpenChat : undefined}
            onScrollToTop={focusMode ? onScrollToTop : undefined}
            t={t}
          />
        </div>
      </div>
      {pendingLiveHandoffTarget !== undefined ? (
        <p style={styles.handoffRunningHint} data-room-running-handoff-hint={member.chatId} data-room-reading-col="">
          {t('roomRunningHandoffPendingHint', { name: pendingLiveHandoffTarget })}
        </p>
      ) : null}
    </article>
  )
})

export interface GroupRoomViewProps {
  readonly group: PanelGroupRecord
  readonly source: GroupRoomSourceFace
  /** Monotonic nonce bumped when switching to a group with pending decisions (D116 Block C: highlights right-rail without stealing focus). */
  readonly decisionFocusNonce?: number
  readonly chats: readonly PanelChat[]
  readonly bots: readonly PanelBotProfile[]
  readonly tabVisible: boolean
  readonly sourceFor: (chatId: string) => DetailSource
  readonly followTurn?: FollowTurn
  readonly onPostMessage: (
    groupId: string,
    text: string,
    expectedRevision?: number,
    explicitMentions?: readonly string[],
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
    replyToAskId?: string,
  ) => Promise<{
    readonly post?: { readonly seq: number }
    readonly wokenChatIds: readonly string[]
    readonly steeredChatIds?: readonly string[]
    readonly queuedChatIds?: readonly string[]
    readonly queued?: readonly PanelQueuedSend[]
    readonly skipped: readonly { readonly chatId: string; readonly name?: string; readonly reason: string }[]
  }>
  /** Single-bot retry for a failed reply card without re-parsing `@` or duplicating the user post (D100 Round-2 P0 #1). */
  readonly onRetryReply?: (groupId: string, chatId: string, replySeq: number) => Promise<unknown>
  /** Close live process and clear `remoteSessionId` so the next prompt starts a fresh session (D117 Phase 3a). */
  readonly onResetSession?: (chatId: string) => Promise<unknown>
  /** Human-approved peer or shared-task handoff inside this group (D104 / D116). */
  readonly onApproveHandoff?: (groupId: string, input: {
    readonly targetChatId: string
    readonly sourceReplySeq?: number
    readonly taskId?: string
    readonly handoffId?: string
    readonly manualOverride?: boolean
    readonly assistOnly?: boolean
  }) => Promise<{ readonly alreadyApproved: boolean; readonly noOp?: boolean }>
  /** Persist an `ignored` decision for a pending handoff (D116 #18). */
  readonly onIgnoreHandoff?: (groupId: string, handoffId: string) => Promise<void>
  /** Dismiss Tier-2 alert notices in "需要你知道" and clear acknowledged error dots (D204). */
  readonly onDismissAttention?: (groupId: string, noticeIds?: readonly string[]) => Promise<void>
  /** D151: Reply to a pending `ask_user` prompt via quick option button or quoted reply. */
  readonly onReplyUserAsk?: (
    askId: string,
    text: string,
    chosenOption?: string,
    viaFocus?: boolean,
  ) => Promise<void>
  /** D151: Dismiss a pending `ask_user` prompt (`resolvedBy: 'user'`, zero wakes). */
  readonly onDismissUserAsk?: (askId: string) => Promise<void>
  readonly onWakeTaskMember?: (groupId: string, taskId: string, targetChatId: string) => Promise<void>
  readonly onReadGroupQuota?: (groupId: string, refresh?: boolean) => Promise<import('./face.ts').PanelGroupQuotaResponse>
  /** Optional external locate request when the user clicks a running Bot's mini avatar in the left rail (D105 §0). */
  readonly locateRunningChat?: { readonly chatId: string; readonly nonce: number }
  /** Stop ONLY one running member chat without disturbing sibling bots (D100 Round-3). */
  readonly onStopMember?: (chatId: string) => Promise<unknown>
  /** Switch the group's default Main Bot (`hostChatId`) directly from the composer reply picker (D100 Round-3). */
  readonly onUpdateGroupHost?: (groupId: string, hostChatId: string) => Promise<unknown>
  /** Persist updated group handoff approval policies (D174 / 2.3.2). */
  readonly onUpdateGroupPolicies?: (groupId: string, policies: readonly PanelGroupHandoffPolicy[]) => Promise<unknown>
  /** Append one human post / ask_user answer into the group's read-only agreements (`groupRules`, D189). */
  readonly onPinGroupRule?: (groupId: string, text: string) => Promise<unknown>
  /** Refresh workbench state when optimistic `revision` detects a concurrent membership change (D100 Round-3). */
  readonly onRefreshGroup?: () => void
  readonly onOpenChat: (chatId: string) => void
  readonly onOpenGroupSettings: () => void
  readonly onCreateBotInGroup?: (group: PanelGroupRecord) => void
  /** S1 (D107): Focused Bot `chatId` for Focus Direct View inside the SAME `GroupRoomView` (undefined = group room stream). */
  readonly focusChatId?: string
  /** S1 (D107): Switch between group room (`undefined`) and Focus Direct View (`chatId`). */
  readonly onFocusChat?: (chatId: string | undefined) => void
  /** S1 (D107): Post directly to the focused Bot (`postToGroupMember` with `direct: true`). */
  readonly onSendDirectMessage?: (
    chatId: string,
    text: string,
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
  ) => Promise<unknown>
  /** S1 (D107/D157/D168): Mid-turn steer (or deferred queue fallback) for the focused Bot when running in Focus Direct View. */
  readonly onSteerMember?: (
    chatId: string,
    text: string,
    images?: readonly import('./face.ts').PanelGroupPostImage[],
    files?: readonly import('./face.ts').PanelGroupPostFile[],
  ) => Promise<unknown>
  /** D168: Cancel one pending deferred queued message for a running member. */
  readonly onCancelQueued?: (chatId: string, queueId: string) => Promise<{
    readonly cancelled: boolean
    readonly item?: PanelQueuedSend
  }>
  /** D168: Acknowledge a circuit-breaker queue drop notice after restoring draft. */
  readonly onAckQueuedDrop?: (chatId: string, dropId: string) => Promise<void>
  /** S1 (D107): Load read-only `MEMORY.md` for the focused Bot in the Shared Domain right rail. */
  readonly readBotMemory?: (botId: string) => Promise<string>
  /** S1 + R1 2A: Compact single-row model/effort settings popover in Focus Direct View header. */
  readonly settings?: ChatSettingsActions
  /** S1: Open Bot Settings modal from Focus Direct View header. */
  readonly onOpenBotSettings?: (botId: string) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  /** D153: Open read-only preview & download modal for a user-attached non-image file. */
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  /** 1.9.4: Save a pasted/dropped/picked image under `groups/<groupId>/images/<uuid>.<ext>`. */
  readonly onUploadImage?: (
    groupId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string; readonly width?: number; readonly height?: number },
  ) => Promise<import('./face.ts').PanelGroupPostImage>
  /** D123 Decision #3: Save a picked/dropped non-image file under `groups/<groupId>/files/`. */
  readonly onUploadFile?: (
    groupId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string },
  ) => Promise<import('./face.ts').PanelGroupPostFile>
  /** 1.9.4: Load a saved group image as a `data:` URL for thumbnail/lightbox rendering. */
  readonly onReadImage?: (groupId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  /** F02: Reports optimistic cold-start connecting chatIds so the left rail shows running status immediately. */
  readonly onOptimisticRunningChange?: (chatIds: readonly string[]) => void
  /** D123: Reports the highest Bot reply seq actually seen by the user (room open + at bottom + page visible). */
  readonly onSeenGroupReply?: (groupId: string, seq: number) => void
  /** D156: Reports current unread member count in this group so left-rail green dot converges. */
  readonly onGroupUnreadMembersChange?: (groupId: string, unreadCount: number) => void
  /** D137: Global running Bot anchor pill stacked above JumpToBottomButton in the scroll viewport corner. */
  readonly floatingRunningAnchor?: ReactNode
  /** D163 / D162: Notifies parent shell when a send fails after the user already switched away to another group/view. */
  readonly onCrossRoomSendFailed?: (originName: string) => void
  /** D195: Explicit right-pane width from the workbench three-column resizer (`undefined` uses responsive default). */
  readonly rightPaneWidth?: number
  /** D195: Compact-density override derived from the resolved right-pane width (`< 280px`). */
  readonly rightPaneCompact?: boolean
  /** D195: Current dynamic maximum right-pane width in px for ARIA & clamping. */
  readonly rightPaneMaxWidth?: number
  /** D195: Live right-pane drag move callback `(startWidth, dx)`. */
  readonly onRightPaneResizeMove?: (startWidth: number, dx: number) => void
  /** D195: Final right-pane drag end callback `(startWidth, dx)` for persistence. */
  readonly onRightPaneResizeEnd?: (startWidth: number, dx: number) => void
  /** D195: Keyboard step adjustment callback for right-pane splitter (`deltaPx > 0` widens right pane). */
  readonly onRightPaneResizeStep?: (startWidth: number, deltaPx: number) => void
  /** D195: Double-click / Home reset callback restoring default responsive right-pane width. */
  readonly onRightPaneResizeReset?: () => void
  readonly t: PanelTranslate
}

function isHostSettingsError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if (Reflect.get(error, 'code') !== 'acp-resume/host-unavailable') return false
  const details = Reflect.get(error, 'details') as Record<string, unknown> | undefined
  const reason = typeof details?.['reason'] === 'string' ? details['reason'] : ''
  return reason === 'missing' || reason === 'deleted' || reason === 'removed'
}

function mapHandoffError(error: unknown, fallbackTargetName: string | undefined, t: PanelTranslate): string {
  if (typeof error === 'object' && error !== null) {
    const code = Reflect.get(error, 'code')
    const details = Reflect.get(error, 'details') as Record<string, unknown> | undefined
    if (code === 'acp-resume/handoff-rejected') {
      const reason = typeof details?.['reason'] === 'string' ? details['reason'] : ''
      const targetName = typeof details?.['targetName'] === 'string' ? details['targetName'] : (fallbackTargetName ?? '')
      if (reason === 'target-busy') return t('roomHandoffErrorBusy', { name: targetName })
      if (reason === 'backend-unavailable') {
        const rawDetail = typeof details?.['detail'] === 'string' ? details['detail'] : undefined
        const detail = rawDetail === 'auth-required'
          ? t('roomHandoffErrorBackendAuth')
          : rawDetail === 'command-changed'
            ? t('roomHandoffErrorBackendCommandChanged')
            : rawDetail === 'not-installed'
              ? t('roomHandoffErrorBackendNotInstalled')
              : t('roomHandoffErrorBackendUnready')
        return t('roomHandoffErrorBackendUnavailable', { name: targetName, detail })
      }
      if (reason === 'invalid-target' || reason === 'invalid-group') return t('roomHandoffErrorNotMember')
      if (reason === 'source-not-found') {
        const rawDetail = typeof details?.['detail'] === 'string' ? details['detail'] : undefined
        if (rawDetail === 'no-pending-handoff' || (error instanceof Error && error.message.includes('没有待处理的交接'))) {
          return t('roomHandoffErrorNoPendingTaskHandoff')
        }
        return t('roomHandoffErrorNotFound')
      }
      if (reason === 'task-not-actionable') return t('roomHandoffErrorNotActionable')
    }
  }
  return t('roomHandoffErrorGeneric')
}

const EMPTY_DOMAIN_SNAP = { status: 'loading' as const, tasksRevision: 0, tasks: [], deletedTasks: [], boards: [] }
const EMPTY_DOMAIN_GET = () => EMPTY_DOMAIN_SNAP

function formatClientAskQuotePrefix(question: string): string {
  // D155: Reuse shared `stripRoutableAtSigns` so quote lines contain ZERO routable `@`/`＠`/`﹫`.
  const singleLine = stripRoutableAtSigns(question)
  const clipped = singleLine.length > 80 ? `${singleLine.slice(0, 79)}…` : singleLine
  return `↩ 回复你的提问: ${clipped}`
}

/** Strip a leading `@<askerName> ` prefix from a custom ask reply so `replyGroupUserAsk` does not duplicate `@Name` (D155). */
function stripLeadingAskTargetMention(text: string, askerName: string): string {
  const escaped = askerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^[@＠﹫]${escaped}(?:\\s+|$)`, 'i')
  const stripped = text.replace(re, '').trim()
  return stripped !== '' ? stripped : text
}

function attachAskQuoteToOutgoingText(text: string, ask: PanelGroupUserAsk, focusMode: boolean): string {
  const quoteLine = formatClientAskQuotePrefix(ask.question)
  if (text.includes(quoteLine)) return text
  if (!focusMode) {
    const leadingMention = /^(@[^\s]+(?:\s+|$))/.exec(text)
    if (leadingMention !== null) {
      const prefix = leadingMention[1]!
      const rest = text.slice(prefix.length).trimStart()
      return `${prefix.trimEnd()} ${quoteLine}\n${rest}`
    }
  }
  return `${quoteLine}\n${text}`
}

/** Single-stream Group Room view for a workbench Group (D100 + D101-D continuous flow). */
export function GroupRoomView({
  group,
  source,
  decisionFocusNonce,
  chats,
  bots,
  tabVisible,
  sourceFor,
  followTurn,
  onPostMessage,
  onRetryReply,
  onResetSession,
  onApproveHandoff,
  onIgnoreHandoff,
  onDismissAttention,
  onReplyUserAsk,
  onDismissUserAsk,
  onWakeTaskMember,
  onReadGroupQuota,
  locateRunningChat,
  onStopMember,
  onUpdateGroupHost,
  onUpdateGroupPolicies,
  onPinGroupRule,
  onRefreshGroup,
  onOpenChat,
  onOpenGroupSettings,
  onCreateBotInGroup,
  focusChatId,
  onFocusChat,
  onSendDirectMessage,
  onSteerMember,
  onCancelQueued,
  onAckQueuedDrop,
  readBotMemory,
  settings,
  onOpenBotSettings,
  onPreviewFile,
  onPreviewAttachment,
  onOpenWorkspacePath,
  onUploadImage,
  onUploadFile,
  onReadImage,
  onOptimisticRunningChange,
  onSeenGroupReply,
  onGroupUnreadMembersChange,
  floatingRunningAnchor,
  onCrossRoomSendFailed,
  rightPaneWidth,
  rightPaneCompact,
  rightPaneMaxWidth,
  onRightPaneResizeMove,
  onRightPaneResizeEnd,
  onRightPaneResizeStep,
  onRightPaneResizeReset,
  t,
}: GroupRoomViewProps): ReactNode {
  // Unsubscribe when hidden/leaving room so polling stops immediately (D46).
  const subscribe = tabVisible ? source.subscribe : NOOP_SUBSCRIBE
  const snapshot = useSyncExternalStore(subscribe, source.getSnapshot)
  const mentionListId = useId()

  // Single expanded process card across the entire room -> guarantees at most 1 mounted TurnBlocks!
  const [expandedState, setExpandedState] = useState<{
    readonly key: string
    readonly openProcess: boolean
    readonly itemKind?: 'running' | 'reply'
  } | undefined>(undefined)
  // 1.9.4.1 Bug ④-2: Collapsing a card is a reading action — keep tail-following paused so shrinking
  // content does not yank `scrollTop` down by 124px; resume only on explicit `↓`, send, or group switch.
  const [collapsePausedFollow, setCollapsePausedFollow] = useState(false)
  // D137: Pause auto-bottom anchoring when explicitly locating a non-tail running card so VirtualizedFlowList never overrides scrollToIndex.
  const [locatePausedFollow, setLocatePausedFollow] = useState(false)
  const handledLocateNonceRef = useRef<number | undefined>(undefined)
  const pendingLocate = locateRunningChat !== undefined && handledLocateNonceRef.current !== locateRunningChat.nonce
  const expandedKey = expandedState?.key
  const flowItemsRef = useRef<readonly OrderedRoomFlowItem<ResolvedRoomMember>[]>([])
  const toggleExpanded = useCallback((key: string, opts?: { readonly openProcess?: boolean }) => {
    const matched = flowItemsRef.current.find(item => item.key === key)
    const itemKind = matched?.kind === 'running' ? 'running' : matched?.kind === 'reply' ? 'reply' : undefined
    setExpandedState(prev => {
      if (prev?.key === key) {
        setCollapsePausedFollow(true)
        return undefined
      }
      return { key, openProcess: opts?.openProcess === true, itemKind }
    })
  }, [])

  // D153: Local optimistic user post shown immediately on send (including pasted images & file chips)
  // before `onPostMessage`/`onSendDirectMessage` + `source.refresh()` echoes the persisted post.
  const [optimisticPost, setOptimisticPost] = useState<{
    readonly entry: PanelGroupUserPost
    readonly baselineSeq: number
    readonly serverSeq?: number
  } | undefined>(undefined)

  // D151: Pending `ask_user` quote currently attached to composer via clicking "回复".
  const [replyingAsk, setReplyingAsk] = useState<PanelGroupUserAsk | undefined>(undefined)
  const [focusAskBusy, setFocusAskBusy] = useState<ReadonlySet<string>>(() => new Set())

  // Reset expanded card, optimistic post, and ask quote when switching groups or toggling Focus Direct View (S1).
  useEffect(() => {
    setExpandedState(undefined)
    setCollapsePausedFollow(false)
    setOptimisticPost(undefined)
    setReplyingAsk(undefined)
  }, [focusChatId, group.id])

  const botsById = useMemo(() => new Map(bots.map(b => [b.id, b])), [bots])
  const chatsById = useMemo(() => new Map(chats.map(c => [c.chatId, c])), [chats])
  // D105: Guard against stale cross-group snapshot while async room fetch is in flight after switching groups.
  const activeGroup = snapshot.group?.id === group.id ? snapshot.group : group
  const rawScopedEntries = useMemo(
    () => (snapshot.group !== undefined && snapshot.group.id !== group.id ? [] : snapshot.entries),
    [group.id, snapshot.entries, snapshot.group],
  )
  const visibleOptimisticPost = useMemo(() => {
    if (optimisticPost === undefined) return undefined
    const echoed = rawScopedEntries.some(e =>
      e.kind === 'post' && (
        (optimisticPost.serverSeq !== undefined && e.seq === optimisticPost.serverSeq)
        || (optimisticPost.serverSeq === undefined && e.seq > optimisticPost.baselineSeq)
      ),
    )
    return echoed ? undefined : optimisticPost.entry
  }, [optimisticPost, rawScopedEntries])
  useEffect(() => {
    if (optimisticPost !== undefined && visibleOptimisticPost === undefined) {
      setOptimisticPost(undefined)
    }
  }, [optimisticPost, visibleOptimisticPost])
  const staleQueuedHandoffIds = useMemo(() => {
    const stale = new Set<string>()
    const handoffs = snapshot.handoffs ?? []
    if (handoffs.length === 0) return stale
    const activeQueued = new Set<string>()
    for (const q of snapshot.queuedSends ?? []) {
      if (q.fromHandoffId !== undefined) activeQueued.add(q.fromHandoffId)
    }
    for (const h of handoffs) {
      if (h.state !== 'approved') {
        stale.add(h.handoffId)
      } else if (h.approvedPostSeq === undefined && snapshot.queuedSends !== undefined && !activeQueued.has(h.handoffId)) {
        stale.add(h.handoffId)
      }
    }
    return stale
  }, [snapshot.handoffs, snapshot.queuedSends])
  const scopedEntries = useMemo(() => {
    const base = staleQueuedHandoffIds.size === 0
      ? rawScopedEntries
      : rawScopedEntries.filter(e => !(e.kind === 'system' && e.event === 'handoff-queued' && e.handoffId !== undefined && staleQueuedHandoffIds.has(e.handoffId)))
    return visibleOptimisticPost === undefined ? base : [...base, visibleOptimisticPost]
  }, [rawScopedEntries, staleQueuedHandoffIds, visibleOptimisticPost])

  const members = useMemo<readonly ResolvedRoomMember[]>(() => {
    const list: ResolvedRoomMember[] = []
    for (const m of activeGroup.members) {
      const chat = chatsById.get(m.chatId)
      if (chat === undefined) continue
      const bot = chat.botId !== undefined ? botsById.get(chat.botId) : undefined
      // D100 Round-4 single source of truth: prefer host-projected `m.displayName` so client UI, `@` autocomplete,
      // and ReplyPicker match server-side `@` mention resolution 1:1 (including quick direct chats with live titles).
      const name = m.displayName ?? bot?.name ?? chat.label ?? chat.title ?? chat.chatId
      const resolvedModel = chat.currentModel ?? bot?.model
      const resolvedEffort = chat.currentEffort ?? bot?.effort
      list.push({
        chatId: chat.chatId,
        name,
        ...(chat.botId === undefined ? {} : { botId: chat.botId }),
        ...(bot?.avatar === undefined ? {} : { avatar: bot.avatar }),
        ...(resolvedModel === undefined ? {} : { model: resolvedModel }),
        ...(resolvedEffort === undefined ? {} : { effort: resolvedEffort }),
        cwd: chat.cwd,
        ...(m.roleHint === undefined ? {} : { roleHint: m.roleHint }),
        ...(chat.backendDisplay === undefined ? {} : { backendDisplay: chat.backendDisplay }),
        ...(m.errorAcknowledged === true ? { errorAcknowledged: true as const } : {}),
        chat,
      })
    }
    return list
  }, [activeGroup.members, botsById, chatsById])

  const focusedMember = useMemo<ResolvedRoomMember | undefined>(() => {
    if (focusChatId === undefined) return undefined
    const matched = members.find(m => m.chatId === focusChatId)
    if (matched !== undefined) return matched
    const fallbackChat = chatsById.get(focusChatId)
    if (fallbackChat === undefined) return undefined
    const bot = fallbackChat.botId !== undefined ? botsById.get(fallbackChat.botId) : undefined
    const name = bot?.name ?? fallbackChat.label ?? fallbackChat.title ?? fallbackChat.chatId
    const resolvedModel = fallbackChat.currentModel ?? bot?.model
    const resolvedEffort = fallbackChat.currentEffort ?? bot?.effort
    return {
      chatId: fallbackChat.chatId,
      name,
      ...(fallbackChat.botId === undefined ? {} : { botId: fallbackChat.botId }),
      ...(bot?.avatar === undefined ? {} : { avatar: bot.avatar }),
      ...(resolvedModel === undefined ? {} : { model: resolvedModel }),
      ...(resolvedEffort === undefined ? {} : { effort: resolvedEffort }),
      cwd: fallbackChat.cwd,
      ...(fallbackChat.backendDisplay === undefined ? {} : { backendDisplay: fallbackChat.backendDisplay }),
      chat: fallbackChat,
    }
  }, [botsById, chatsById, focusChatId, members])
  const membersByChatId = useMemo(
    () => new Map(members.map(m => [m.chatId, m])),
    [members],
  )
  const [focusSettingsOpen, setFocusSettingsOpen] = useState(false)
  const [focusMoreOpen, setFocusMoreOpen] = useState(false)
  const [legacyHistoryChatId, setLegacyHistoryChatId] = useState<string | undefined>(undefined)
  const focusSettingsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setFocusSettingsOpen(false)
    setFocusMoreOpen(false)
    setLegacyHistoryChatId(undefined)
  }, [activeGroup.id, focusChatId])
  const legacyBotChats = useMemo(() => {
    if (focusedMember === undefined) return []
    const memberRecord = activeGroup.members.find(m => m.chatId === focusedMember.chatId)
    const joinedFromId = memberRecord?.joinedFromChatId !== undefined && memberRecord.joinedFromChatId !== focusedMember.chatId
      ? memberRecord.joinedFromChatId
      : undefined
    const seen = new Set<string>()
    const out: PanelChat[] = []
    for (const c of chats) {
      if (c.chatId === focusedMember.chatId || seen.has(c.chatId)) continue
      const isLegacyPreGroup = focusedMember.botId !== undefined && c.botId === focusedMember.botId && c.groupId === undefined
      const isJoinedSource = joinedFromId !== undefined && c.chatId === joinedFromId && c.groupId === undefined
      if (isLegacyPreGroup || isJoinedSource) {
        seen.add(c.chatId)
        out.push(c)
      }
    }
    return out
  }, [activeGroup.members, chats, focusedMember])
  useEffect(() => {
    if (!focusSettingsOpen) return
    const handleOutside = (e: PointerEvent) => {
      if (focusSettingsRef.current !== null && e.target instanceof Node && !focusSettingsRef.current.contains(e.target)) {
        setFocusSettingsOpen(false)
      }
    }
    document.addEventListener('pointerdown', handleOutside)
    return () => { document.removeEventListener('pointerdown', handleOutside) }
  }, [focusSettingsOpen])

  const [focusMemoryState, setFocusMemoryState] = useState<{ readonly botId?: string; readonly content: string; readonly loading: boolean }>({
    content: '',
    loading: false,
  })
  useEffect(() => {
    const botId = focusedMember?.botId
    if (botId === undefined || readBotMemory === undefined) {
      setFocusMemoryState({ content: '', loading: false })
      return
    }
    let alive = true
    setFocusMemoryState(prev => ({ botId, content: prev.botId === botId ? prev.content : '', loading: true }))
    void readBotMemory(botId).then(
      content => { if (alive) setFocusMemoryState({ botId, content, loading: false }) },
      () => { if (alive) setFocusMemoryState({ botId, content: '', loading: false }) },
    )
    return () => { alive = false }
  }, [focusedMember?.botId, readBotMemory, snapshot.entries.length])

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

  // 2.1.2: Keep the user-post footer (target / time / copy) visible for 2s right after local send
  // as send feedback, then let it recede to hover/focus like Bot reply footers (one-shot timer, zero polling).
  const [justSentPostSeq, setJustSentPostSeq] = useState<number | undefined>(undefined)
  const justSentTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const markJustSentPost = useCallback((seq: number | undefined) => {
    if (justSentTimerRef.current !== undefined) {
      clearTimeout(justSentTimerRef.current)
      justSentTimerRef.current = undefined
    }
    setJustSentPostSeq(seq)
    if (seq !== undefined) {
      justSentTimerRef.current = setTimeout(() => {
        justSentTimerRef.current = undefined
        setJustSentPostSeq(prev => (prev === seq ? undefined : prev))
      }, 2000)
    }
  }, [])
  useEffect(() => () => {
    if (justSentTimerRef.current !== undefined) {
      clearTimeout(justSentTimerRef.current)
      justSentTimerRef.current = undefined
    }
  }, [])

  // F02 + 1.9.4: Optimistic "Connecting…" placeholder cards during cold-start / reconnect / retry windows
  // carry optional `postSeq` / handoff metadata so they attach under their owning post block immediately.
  type OptimisticPendingEntry = {
    readonly startedAt: number
    readonly baselineReplies: number
    readonly postSeq?: number
    readonly handoffFromName?: string
    readonly handoffRootPostSeq?: number
  }
  const [optimisticPending, setOptimisticPending] = useState<ReadonlyMap<string, OptimisticPendingEntry>>(() => new Map())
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
    const next = new Map<string, OptimisticPendingEntry>()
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
    const out: Array<{
      readonly member: ResolvedRoomMember
      readonly startedAt: number
      readonly postSeq?: number
      readonly handoffFromName?: string
      readonly handoffRootPostSeq?: number
    }> = []
    for (const m of members) {
      if (m.chat.inFlight !== undefined) continue
      const pending = optimisticPending.get(m.chatId)
      if (pending !== undefined) {
        out.push({
          member: m,
          startedAt: pending.startedAt,
          ...(pending.postSeq === undefined ? {} : { postSeq: pending.postSeq }),
          ...(pending.handoffFromName === undefined ? {} : { handoffFromName: pending.handoffFromName }),
          ...(pending.handoffRootPostSeq === undefined ? {} : { handoffRootPostSeq: pending.handoffRootPostSeq }),
        })
      }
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

  // B2-A auto-unfreeze effect runs below once `flowItems` is built with stable `postSeq:chatId` keys.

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
      setCollapsePausedFollow(true)
      setExpandedState(undefined)
      requestAnimationFrame(() => {
        const container = rootRef.current
        if (container === null) return
        // 1.9.4.1: Keys are unified `postSeq:chatId` (`data-room-card-key`), no longer `reply:` / `live:`.
        const escapedKey = closingKey.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
        const toggleBtn = container.querySelector<HTMLElement>(`[data-room-card-key="${escapedKey}"] [data-room-process-toggle]`)
        toggleBtn?.focus()
      })
    }
    window.addEventListener('keydown', handleGlobalEsc)
    return () => { window.removeEventListener('keydown', handleGlobalEsc) }
  }, [expandedKey, tabVisible])

  // D105 Path ③: Clicking blank space outside an expanded card inside the room stream collapses it cleanly.
  useEffect(() => {
    if (expandedKey === undefined || !tabVisible) return
    const handlePointerDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = e.target
      if (!(target instanceof HTMLElement)) return
      if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim() !== '') return
      if (target.closest('[data-room-scroll]') === null) return
      if (target.closest(
        '[data-room-reply-expanded], [data-room-running-expanded], [data-room-pinned-collapse-bar], [data-room-composer], [role="dialog"], [role="menu"], [data-room-expand-btn], [data-room-process-toggle], [data-room-reply-summary], [data-room-live-tail], button, a',
      ) !== null) {
        return
      }
      setCollapsePausedFollow(true)
      setExpandedState(undefined)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => { document.removeEventListener('mousedown', handlePointerDown) }
  }, [expandedKey, tabVisible])

  // D105: Transient 1-second highlight when jumping to a card via top-bar running pill or TurnRail.
  const [flashKey, setFlashKey] = useState<string | undefined>(undefined)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (flashTimerRef.current !== undefined) clearTimeout(flashTimerRef.current)
  }, [])
  const triggerFlash = useCallback((key: string) => {
    setFlashKey(key)
    if (flashTimerRef.current !== undefined) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = undefined
      setFlashKey(undefined)
    }, 1050)
  }, [])

  const cwdByChatId = useMemo(
    () => new Map(members.map(m => [m.chatId, m.cwd])),
    [members],
  )
  const memberBotIdByChatId = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of members) {
      if (m.botId !== undefined) map.set(m.chatId, m.botId)
    }
    return map
  }, [members])
  const memberAvatars = useMemo(
    () => new Map(members.map(m => [
      m.chatId,
      {
        ...(m.avatar === undefined ? {} : { avatar: m.avatar }),
        badge: avatarBadgeForMember(m.chat, optimisticPending.has(m.chatId), m.errorAcknowledged),
      },
    ])),
    [members, optimisticPending],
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
  // D103 + D113 A6: Draft persists per group AND separately per Focus Direct View (`focusChatId`) so drafts never leak.
  const draftKey = focusChatId !== undefined ? groupFocusDraftKey(group.id, focusChatId) : groupDraftKey(group.id)
  const [draft, setDraftState] = useState<string>(() => readComposerDraft(draftKey))
  const draftRef = useRef(draft)
  draftRef.current = draft
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [cursorPos, setCursorPos] = useState<number>(() => readComposerDraft(draftKey).length)
  const setDraft = useCallback((next: string) => {
    draftRef.current = next
    setDraftState(next)
    writeComposerDraft(draftKey, next)
  }, [draftKey])
  const prevDraftKeyRef = useRef(draftKey)
  useEffect(() => {
    if (prevDraftKeyRef.current === draftKey) return
    prevDraftKeyRef.current = draftKey
    const saved = readComposerDraft(draftKey)
    draftRef.current = saved
    setDraftState(saved)
    setCursorPos(saved.length)
  }, [draftKey])
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | undefined>(undefined)
  // D106: Track chatIds explicitly picked via `@` autocomplete or quick-reply so duplicate-name Bots disambiguate cleanly.
  const [explicitMentionPicks, setExplicitMentionPicks] = useState<readonly { readonly chatId: string; readonly name: string }[]>([])
  useEffect(() => {
    setExplicitMentionPicks([])
  }, [group.id])
  useEffect(() => {
    if (draft.trim() === '') setExplicitMentionPicks([])
  }, [draft])
  const recordExplicitMentionPick = useCallback((chatId: string, name: string) => {
    setExplicitMentionPicks(prev => {
      if (prev.some(p => p.chatId === chatId)) return prev
      return [...prev, { chatId, name }]
    })
  }, [])
  const [submitting, setSubmitting] = useState(false)
  const [postError, setPostError] = useState<WorkbenchErrorDisplay | string | undefined>(undefined)
  const [postErrorNeedsSettings, setPostErrorNeedsSettings] = useState(false)
  const [statusNotice, setStatusNotice] = useState<string | undefined>(undefined)
  const submittingRef = useRef(false)
  const composingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerDockRef = useRef<HTMLDivElement>(null)

  const lastEntrySeq = snapshot.entries.at(-1)?.seq ?? 0
  const roomVirtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  const roomScroll = useContinuousChatScroll({
    resetKey: `${activeGroup.id}:${focusChatId ?? ''}`,
    ready: snapshot.status !== 'loading',
    tailSignal: `${snapshot.entries.length}:${lastEntrySeq}:${roomRunningMembers.length}:${connectingMembers.length}:${focusChatId ?? ''}`,
    itemCount: snapshot.entries.length,
    freezeTail: expandedKey !== undefined,
    virtualized: true,
  })
  // D130 Appendix #4: Track Focus Direct live-frame growth ONLY while `followingTail === true` so post-steer
  // streaming inside the running card keeps scrollTop pinned to bottom (instant, zero smooth), while
  // user scroll-up (`followingTail === false`) immediately stops following with zero extra re-renders.
  const [focusLiveTick, setFocusLiveTick] = useState(0)
  const roomScrollFollowingRef = useRef(roomScroll.followingTail)
  roomScrollFollowingRef.current = roomScroll.followingTail
  const handleFocusLiveActivity = useCallback(() => {
    if (!roomScrollFollowingRef.current) return
    setFocusLiveTick(n => n + 1)
  }, [])

  // F18 + D123 M4: Focus the composer on entering/switching groups OR switching Focus Direct target
  // unless user is inside a dialog or search input.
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
  }, [activeGroup.id, focusChatId, tabVisible])

  // D123 Decision #5: In-place expansion state for collapsed direct-chat strips inside Group Room.
  const [expandedDirectClusters, setExpandedDirectClusters] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    setExpandedDirectClusters(new Set())
  }, [group.id])

  const flowItems = useMemo<readonly OrderedRoomFlowItem<ResolvedRoomMember>[]>(
    () => buildOrderedRoomFlowItems({
      scopedEntries,
      membersByChatId,
      connectingMembers,
      roomRunningMembers,
      focusedMember,
      expandedDirectClusters,
    }),
    [connectingMembers, expandedDirectClusters, focusedMember, membersByChatId, roomRunningMembers, scopedEntries],
  )
  flowItemsRef.current = flowItems

  // D124 Plan C + D112 condition ②: Track offscreen running cards and cap simultaneous
  // pure-opacity breathing dots to at most `MAX_BREATHING_RUNNING_CARDS` (4) visible running cards.
  // Visibility callbacks only fire on scroll enter/leave — zero GroupRoomView re-renders during streaming (D113 A5).
  const [offscreenRunningChats, setOffscreenRunningChats] = useState<ReadonlySet<string>>(() => new Set())
  const handleRunningInViewChange = useCallback((chatId: string, inView: boolean) => {
    setOffscreenRunningChats(prev => {
      const has = prev.has(chatId)
      if (inView && !has) return prev
      if (!inView && has) return prev
      const next = new Set(prev)
      if (inView) next.delete(chatId)
      else next.add(chatId)
      return next
    })
  }, [])
  const breathingRunningChatIds = useMemo<ReadonlySet<string>>(() => {
    const out = new Set<string>()
    if (!tabVisible) return out
    for (let i = 0; i < flowItems.length && out.size < MAX_BREATHING_RUNNING_CARDS; i += 1) {
      const item = flowItems[i]!
      if (item.kind === 'running' && !offscreenRunningChats.has(item.member.chatId)) {
        out.add(item.member.chatId)
      }
    }
    return out
  }, [flowItems, offscreenRunningChats, tabVisible])

  // B2-A: Auto-clear stale expandedState when an expanded running card settles into a reply (same stable `postSeq:chatId` key!)
  // or when the expanded item disappears, preventing permanent tail-follow deadlock!
  useEffect(() => {
    if (expandedState === undefined) return
    const current = flowItems.find(item => item.key === expandedState.key)
    if (current === undefined) {
      setExpandedState(undefined)
      return
    }
    if (expandedState.itemKind !== undefined && current.kind !== expandedState.itemKind) {
      setExpandedState(undefined)
    }
  }, [expandedState, flowItems])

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
    const escapedKey = expandedKey.replaceAll('"', '\\"')
    const headerEl = sc.querySelector<HTMLElement>(`[data-room-card-key="${escapedKey}"] [data-room-sticky-header]`)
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

  // D123 + D156: Per-member viewport-visible seen reply watermarks (`localStorage`) converged with group-level green dot.
  const [docVisible, setDocVisible] = useState<boolean>(() => (
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  ))
  useEffect(() => {
    if (typeof document === 'undefined') return
    const syncVis = (): void => { setDocVisible(document.visibilityState !== 'hidden') }
    syncVis()
    document.addEventListener('visibilitychange', syncVis)
    return () => {
      document.removeEventListener('visibilitychange', syncVis)
    }
  }, [])
  const [memberSeenStore, setMemberSeenStore] = useState<GroupMemberSeenSeqs>(() => readGroupMemberSeenSeqs())
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onStorage = (e: StorageEvent): void => {
      if (e.key !== GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY) return
      setMemberSeenStore(parseGroupMemberSeenSeqs(e.newValue))
    }
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener('storage', onStorage) }
  }, [])

  const latestReplyByMember = useMemo(() => {
    const map = new Map<string, { readonly seq: number; readonly flowIndex: number; readonly flowKey: string }>()
    for (let i = 0; i < flowItems.length; i += 1) {
      const item = flowItems[i]!
      if (item.kind !== 'reply') continue
      const prev = map.get(item.entry.chatId)
      if (prev === undefined || item.entry.seq > prev.seq) {
        map.set(item.entry.chatId, { seq: item.entry.seq, flowIndex: i, flowKey: item.key })
      }
    }
    return map
  }, [flowItems])

  const memberSeenForGroup = memberSeenStore[activeGroup.id]

  // D158: Capture the pre-existing group-level seen watermark synchronously on mount / group switch
  // BEFORE any effect can run, so legacy member-level initialization ALWAYS inherits the exact prior watermark.
  const initialGroupSeenByGroupRef = useRef<Map<string, number>>(new Map())
  if (!initialGroupSeenByGroupRef.current.has(activeGroup.id)) {
    initialGroupSeenByGroupRef.current.set(activeGroup.id, readGroupSeenSeqs()[activeGroup.id] ?? 0)
  }

  // D156 Decision #3 + D158: Legacy upgrade one-time init — when first opening a group visibly with no member watermark,
  // wait for `snapshot.status === 'ready'` and inherit the captured pre-mount `groupSeenSeq` (>0 marks only <= groupSeenSeq
  // as seen so newer replies stay unread; 0 marks all historical replies as seen to prevent green flood on upgrade).
  useEffect(() => {
    if (tabVisible === false || !docVisible) return
    if (snapshot.status !== 'ready') return
    if (memberSeenForGroup !== undefined) return
    const groupSeenSeq = initialGroupSeenByGroupRef.current.get(activeGroup.id) ?? readGroupSeenSeqs()[activeGroup.id] ?? 0
    const initial: Record<string, number> = {}
    if (groupSeenSeq > 0) {
      for (const [chatId, info] of latestReplyByMember) {
        if (info.seq <= groupSeenSeq) initial[chatId] = groupSeenSeq
      }
    } else {
      for (const [chatId, info] of latestReplyByMember) {
        initial[chatId] = info.seq
      }
    }
    setMemberSeenStore(writeGroupMemberSeenSeqs(activeGroup.id, initial))
  }, [activeGroup.id, docVisible, latestReplyByMember, memberSeenForGroup, snapshot.status, tabVisible])

  const visibleSinceRef = useRef<Map<string, { readonly seq: number; readonly since: number }>>(new Map())
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastScrollAtRef = useRef<number>(0)

  useEffect(() => {
    visibleSinceRef.current.clear()
    if (dwellTimerRef.current !== undefined) {
      clearTimeout(dwellTimerRef.current)
      dwellTimerRef.current = undefined
    }
  }, [activeGroup.id, focusChatId])

  const syncVisibleMemberReplies = useCallback((reason: 'settle' | 'scroll' | 'dwell' = 'settle') => {
    if (tabVisible === false || !docVisible) return
    if (snapshot.status !== 'ready') return
    const currentGroupMap = readGroupMemberSeenSeqs()[activeGroup.id]
    if (currentGroupMap === undefined) return
    const updates: Record<string, number> = {}
    if (focusedMember !== undefined) {
      const latest = latestReplyByMember.get(focusedMember.chatId)
      if (latest !== undefined && latest.seq > (currentGroupMap[focusedMember.chatId] ?? 0)) {
        updates[focusedMember.chatId] = latest.seq
      }
    } else {
      const virt = roomVirtualizerRef.current
      const sc = roomScroll.scrollRef.current
      if (virt === null || sc === null) return
      const now = Date.now()
      const scrollTop = sc.scrollTop
      const viewportHeight = sc.clientHeight
      const scRect = sc.getBoundingClientRect()
      const virtualItems = virt.getVirtualItems()
      const measurements = virt.measurementsCache
      const visibleNow = new Map<string, number>()

      for (const [chatId, info] of latestReplyByMember) {
        if (info.seq <= (currentGroupMap[chatId] ?? 0)) continue
        let visible = false
        let measuredFromDom = false
        if (scRect.height > 0) {
          const escaped = info.flowKey.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
          const rowEl = sc.querySelector<HTMLElement>(`[data-virtual-key="${escaped}"]`)
          if (rowEl !== null) {
            const rowRect = rowEl.getBoundingClientRect()
            if (rowRect.height > 0) {
              measuredFromDom = true
              visible = isMemberReplyCardVisible(
                { start: rowRect.top - scRect.top, size: rowRect.height },
                0,
                scRect.height,
              )
            }
          }
        }
        // D158: When real DOM layout measured the mounted row, trust it exclusively (do NOT let
        // virtualizer estimates override a 39% DOM rect into visible). Fall back only when unmeasured.
        if (!measuredFromDom) {
          const matched = measurements?.[info.flowIndex] ?? virtualItems.find(vi => vi.index === info.flowIndex)
          if (matched !== undefined) {
            visible = isMemberReplyCardVisible(
              { start: matched.start, size: matched.size },
              scrollTop,
              viewportHeight,
            )
          }
        }
        if (visible) {
          visibleNow.set(chatId, info.seq)
        }
      }

      // Cancel dwell tracking for any member whose card left the >=40% viewport window (fast scroll flick).
      for (const [chatId, tracked] of visibleSinceRef.current) {
        if (visibleNow.get(chatId) !== tracked.seq) {
          visibleSinceRef.current.delete(chatId)
        }
      }

      // Stationary in-viewport settlement (`reason === 'settle'` with no recent scroll) clears immediately
      // so watching a Bot finish live never flashes a 300ms green border; scrolled/jumped cards require >=300ms dwell.
      const requireDwell = reason !== 'settle' || (now - lastScrollAtRef.current < MEMBER_REPLY_SEEN_DWELL_MS)
      let minRemaining = Number.POSITIVE_INFINITY
      for (const [chatId, seq] of visibleNow) {
        const tracked = visibleSinceRef.current.get(chatId)
        if (!requireDwell && tracked === undefined) {
          updates[chatId] = seq
          continue
        }
        const since = tracked !== undefined && tracked.seq === seq ? tracked.since : now
        if (tracked === undefined || tracked.seq !== seq) {
          visibleSinceRef.current.set(chatId, { seq, since })
        }
        const elapsed = now - since
        if (elapsed >= MEMBER_REPLY_SEEN_DWELL_MS) {
          updates[chatId] = seq
          visibleSinceRef.current.delete(chatId)
        } else {
          minRemaining = Math.min(minRemaining, MEMBER_REPLY_SEEN_DWELL_MS - elapsed)
        }
      }

      if (dwellTimerRef.current !== undefined) {
        clearTimeout(dwellTimerRef.current)
        dwellTimerRef.current = undefined
      }
      if (minRemaining < Number.POSITIVE_INFINITY) {
        dwellTimerRef.current = setTimeout(() => {
          dwellTimerRef.current = undefined
          syncVisibleMemberRepliesRef.current('dwell')
        }, Math.max(1, minRemaining))
      }
    }
    if (Object.keys(updates).length > 0) {
      setMemberSeenStore(writeGroupMemberSeenSeqs(activeGroup.id, updates))
    }
  }, [activeGroup.id, docVisible, focusedMember, latestReplyByMember, roomScroll.scrollRef, snapshot.status, tabVisible])

  const syncVisibleMemberRafRef = useRef<number | undefined>(undefined)
  const syncVisibleMemberRepliesRef = useRef(syncVisibleMemberReplies)
  syncVisibleMemberRepliesRef.current = syncVisibleMemberReplies
  const scheduleVisibleMemberSync = useCallback((reason: 'scroll' | 'settle' = 'scroll') => {
    if (reason === 'scroll') {
      lastScrollAtRef.current = Date.now()
    }
    syncVisibleMemberRepliesRef.current(reason)
    if (typeof requestAnimationFrame !== 'function') return
    if (syncVisibleMemberRafRef.current !== undefined) {
      cancelAnimationFrame(syncVisibleMemberRafRef.current)
    }
    syncVisibleMemberRafRef.current = requestAnimationFrame(() => {
      syncVisibleMemberRafRef.current = undefined
      syncVisibleMemberRepliesRef.current(reason)
    })
  }, [])
  useEffect(() => () => {
    if (syncVisibleMemberRafRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(syncVisibleMemberRafRef.current)
    }
    if (dwellTimerRef.current !== undefined) {
      clearTimeout(dwellTimerRef.current)
      dwellTimerRef.current = undefined
    }
  }, [])

  useEffect(() => {
    syncVisibleMemberReplies('settle')
  }, [syncVisibleMemberReplies, memberSeenForGroup])

  const unreadMemberChatIds = useMemo(() => {
    const unread = new Set<string>()
    const groupSeenFallback = memberSeenForGroup === undefined
      ? (initialGroupSeenByGroupRef.current.get(activeGroup.id) ?? readGroupSeenSeqs()[activeGroup.id] ?? 0)
      : 0
    for (const m of members) {
      if (m.chat.inFlight !== undefined || optimisticPending.has(m.chatId)) continue
      const latest = latestReplyByMember.get(m.chatId)
      if (latest === undefined) continue
      const seenSeq = memberSeenForGroup !== undefined
        ? (memberSeenForGroup[m.chatId] ?? 0)
        : (groupSeenFallback > 0 ? groupSeenFallback : latest.seq)
      if (latest.seq > seenSeq) {
        unread.add(m.chatId)
      }
    }
    return unread
  }, [activeGroup.id, latestReplyByMember, memberSeenForGroup, members, optimisticPending])

  // D158: Only report member unread counts once room data is ready & member watermark initialized,
  // so `loading` frames NEVER overwrite persisted left-rail unread counts with 0.
  useEffect(() => {
    if (snapshot.status !== 'ready') return
    if (memberSeenForGroup === undefined) return
    onGroupUnreadMembersChange?.(activeGroup.id, unreadMemberChatIds.size)
  }, [activeGroup.id, memberSeenForGroup, onGroupUnreadMembersChange, snapshot.status, unreadMemberChatIds.size])

  const maxVisibleReplySeq = useMemo(() => {
    let maxSeq = activeGroup.latestReplySeq ?? 0
    for (const entry of scopedEntries) {
      if (entry.kind === 'reply' && entry.seq > maxSeq) maxSeq = entry.seq
    }
    return maxSeq
  }, [activeGroup.latestReplySeq, scopedEntries])
  const maxMemberSeenSeq = useMemo(() => {
    if (memberSeenForGroup === undefined) return 0
    let max = 0
    for (const seq of Object.values(memberSeenForGroup)) {
      if (seq > max) max = seq
    }
    return max
  }, [memberSeenForGroup])
  useEffect(() => {
    if (onSeenGroupReply === undefined) return
    if (tabVisible === false || !docVisible) return
    // D158: NEVER advance group-level watermark before room data is ready and member watermarks exist,
    // or while ANY member still has an unread reply ("group green dot = at least one member still unread").
    if (snapshot.status !== 'ready') return
    if (memberSeenForGroup === undefined) return
    if (unreadMemberChatIds.size > 0) return
    if (maxVisibleReplySeq <= 0) return
    if (!roomScroll.followingTail && maxMemberSeenSeq < maxVisibleReplySeq) return
    onSeenGroupReply(activeGroup.id, maxVisibleReplySeq)
  }, [activeGroup.id, docVisible, maxMemberSeenSeq, maxVisibleReplySeq, memberSeenForGroup, onSeenGroupReply, roomScroll.followingTail, snapshot.status, tabVisible, unreadMemberChatIds.size])

  // D113 A1: NEVER call full-table `virtualizer.measure()` (it clears all 200+ cached row heights,
  // collapsing mounted rows back to `estimateSize`, overlapping text by ~170px and jumping scrollTop by >4000px).
  // Instead, synchronously re-measure ONLY the specific mounted row(s) whose expanded state or slot kind changed,
  // preserving every other row's measured height intact.
  const prevMeasuredExpandedKeyRef = useRef<string | undefined>(undefined)
  const prevKindByKeyRef = useRef<Map<string, OrderedRoomFlowItem['kind']>>(new Map())
  useLayoutEffect(() => {
    if (expandedKey === undefined) setExpandedHeaderPinned(false)
    const affectedKeys = new Set<string>()
    if (prevMeasuredExpandedKeyRef.current !== expandedKey) {
      if (prevMeasuredExpandedKeyRef.current !== undefined) affectedKeys.add(prevMeasuredExpandedKeyRef.current)
      if (expandedKey !== undefined) affectedKeys.add(expandedKey)
      prevMeasuredExpandedKeyRef.current = expandedKey
    }
    const prevKinds = prevKindByKeyRef.current
    const nextKinds = new Map<string, OrderedRoomFlowItem['kind']>()
    for (const item of flowItems) {
      nextKinds.set(item.key, item.kind)
      const prevKind = prevKinds.get(item.key)
      if (prevKind !== undefined && prevKind !== item.kind) {
        affectedKeys.add(item.key)
      }
    }
    prevKindByKeyRef.current = nextKinds
    if (affectedKeys.size === 0) return
    const sc = roomScroll.scrollRef.current
    const virt = roomVirtualizerRef.current
    if (sc === null || virt === null) return
    for (const key of affectedKeys) {
      const escaped = key.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
      const row = sc.querySelector<HTMLElement>(`[data-virtual-key="${escaped}"]`)
      if (row !== null) virt.measureElement(row)
    }
  }, [expandedKey, flowItems, roomScroll.scrollRef])

  const expandedCardMeta = useMemo(() => {
    if (expandedKey === undefined) return undefined
    const matched = flowItems.find(item => item.key === expandedKey)
    if (matched === undefined) return undefined
    if (matched.kind === 'reply') return { authorName: matched.entry.authorName, cwd: matched.entry.cwd }
    if (matched.kind === 'running' || matched.kind === 'connecting') return { authorName: matched.member.name, cwd: matched.member.cwd }
    return undefined
  }, [expandedKey, flowItems])

  const handleRoomScroll = useCallback(() => {
    roomScroll.onScroll()
    syncExpandedHeaderPinned()
    scheduleVisibleMemberSync()
  }, [roomScroll, scheduleVisibleMemberSync, syncExpandedHeaderPinned])

  const scrollRoomToBottom = useCallback(() => {
    setCollapsePausedFollow(false)
    setLocatePausedFollow(false)
    setExpandedState(undefined)
    roomScroll.scrollToBottom()
  }, [roomScroll])

  const scrollFocusToTop = useCallback(() => {
    setCollapsePausedFollow(true)
    const sc = roomScroll.scrollRef.current
    if (sc !== null) {
      sc.scrollTop = 0
    }
    roomVirtualizerRef.current?.scrollToIndex(0, { align: 'start' })
  }, [roomScroll.scrollRef])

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
    return filterMentionCandidates(members, activeQuery.query, m => m.name)
  }, [activeQuery, members])
  // D100 R3-2: Dismiss `@` popover automatically once the query contains whitespace and matches 0 members
  // (e.g. `@Tpyo please check this`), so the VERY FIRST Enter submits and shows the unknown-mention error,
  // while keeping half-typed `@nonexistent` (no whitespace) and multi-word member names (`@Name With Space`) protected.
  // S1 (D107): Suppress `@` popover in Focus Direct View since all messages address only the focused Bot.
  const mentionOpen = focusedMember === undefined
    && activeQuery !== undefined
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
    recordExplicitMentionPick(member.chatId, member.name)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextCursor, nextCursor)
      }
    })
  }, [activeQuery, cursorPos, draft, recordExplicitMentionPick, setDraft])

  const appendMentionChip = useCallback((member: ResolvedRoomMember) => {
    const prefix = draft === '' || /\s$/.test(draft) ? '' : ' '
    const nextText = `${draft}${prefix}@${member.name} `
    setDraft(nextText)
    setCursorPos(nextText.length)
    setMentionDismissedAt(undefined)
    recordExplicitMentionPick(member.chatId, member.name)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextText.length, nextText.length)
      }
    })
  }, [draft, recordExplicitMentionPick, setDraft])

  const [stoppingChats, setStoppingChats] = useState<ReadonlySet<string>>(() => new Set())
  const [resettingChats, setResettingChats] = useState<ReadonlySet<string>>(() => new Set())
  const [replyPickerOpen, setReplyPickerOpen] = useState(false)

  // D100 Round-3 #1 / Round-4 #1: Insert an `@` mention for a member (header overflow menu / host picker; the card `↩`
  // button was removed in 2.1.2). Prefers the canonical server-projected member name (`currentMember.name`),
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
    if (currentMember !== undefined) recordExplicitMentionPick(currentMember.chatId, currentMember.name)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextText.length, nextText.length)
      }
    })
  }, [botsById, draft, members, recordExplicitMentionPick, setDraft])

  const handleStopMember = useCallback((chatId: string) => {
    if (onStopMember === undefined) return
    setStoppingChats(prev => new Set(prev).add(chatId))
    void onStopMember(chatId)
      .then(() => source.refresh())
      .catch((error: unknown) => { setPostError(mapRoomPostErrorDisplay(error, t)) })
      .finally(() => {
        setStoppingChats(prev => {
          if (!prev.has(chatId)) return prev
          const next = new Set(prev)
          next.delete(chatId)
          return next
        })
      })
  }, [onStopMember, source, t])

  const handleResetSession = useCallback((chatId: string) => {
    if (onResetSession === undefined) return
    setPostError(undefined)
    setStatusNotice(undefined)
    setResettingChats(prev => new Set(prev).add(chatId))
    void onResetSession(chatId)
      .then(() => Promise.all([source.refresh(), source.domain?.refresh()]))
      .then(() => { onRefreshGroup?.() })
      .catch((error: unknown) => { setPostError(mapRoomPostErrorDisplay(error, t)) })
      .finally(() => {
        setResettingChats(prev => {
          if (!prev.has(chatId)) return prev
          const next = new Set(prev)
          next.delete(chatId)
          return next
        })
      })
  }, [onRefreshGroup, onResetSession, source, t])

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

  // D113 B6: Prune `explicitMentionPicks` whenever a picked `@name`/`＠name` occurrence is removed from `draft`
  // so deleting and hand-retyping a duplicate-name mention cannot silently reuse an old explicit pick.
  useEffect(() => {
    if (explicitMentionPicks.length === 0) return
    const lowerDraft = draft.toLowerCase()
    const countOccurrences = (needle: string): number => {
      let count = 0
      let pos = 0
      while (pos < lowerDraft.length) {
        const atAscii = lowerDraft.indexOf(`@${needle}`, pos)
        const atFull = lowerDraft.indexOf(`＠${needle}`, pos)
        const hit = atAscii === -1 ? atFull : atFull === -1 ? atAscii : Math.min(atAscii, atFull)
        if (hit === -1) break
        count += 1
        pos = hit + 1 + needle.length
      }
      return count
    }
    const remainingByName = new Map<string, number>()
    const nextPicks: { readonly chatId: string; readonly name: string }[] = []
    for (const pick of explicitMentionPicks) {
      const key = pick.name.toLowerCase()
      const left = remainingByName.get(key) ?? countOccurrences(key)
      if (left > 0) {
        remainingByName.set(key, left - 1)
        nextPicks.push(pick)
      }
    }
    if (nextPicks.length !== explicitMentionPicks.length) {
      setExplicitMentionPicks(nextPicks)
    }
  }, [draft, explicitMentionPicks])

  const activeExplicitMentionIds = useMemo<readonly string[]>(() => {
    if (explicitMentionPicks.length === 0 || draft.trim() === '') return []
    const lowerDraft = draft.toLowerCase()
    const memberSet = new Set(members.map(m => m.chatId))
    const ids: string[] = []
    for (const pick of explicitMentionPicks) {
      if (!memberSet.has(pick.chatId)) continue
      const lowerName = pick.name.toLowerCase()
      if (lowerDraft.includes(`@${lowerName}`) || lowerDraft.includes(`＠${lowerName}`)) {
        ids.push(pick.chatId)
      }
    }
    return ids
  }, [draft, explicitMentionPicks, members])

  const effectivePreviewText = draftExceedsPreviewLimit
    ? ''
    : draft.length <= LIVE_MENTION_DEBOUNCE_THRESHOLD_CHARS
      ? draft
      : previewDraft
  const mentionPreview = useMemo(
    () => analyzeMentionPreview(effectivePreviewText, members, activeExplicitMentionIds),
    [activeExplicitMentionIds, effectivePreviewText, members],
  )
  const detectedMentions = mentionPreview.targets
  const wakeTargets = useMemo(() => detectedMentions.filter(m => m.chat.inFlight === undefined), [detectedMentions])
  const steerTargets = useMemo(() => detectedMentions.filter(m => m.chat.inFlight !== undefined), [detectedMentions])

  const memberIdSet = useMemo(() => new Set(members.map(m => m.chatId)), [members])
  const activeInFlightTargets = useMemo(() => {
    const out: { readonly chatId: string; readonly startedAt: number; readonly inReplyToSeq?: number }[] = []
    for (const item of connectingMembers) {
      out.push({
        chatId: item.member.chatId,
        startedAt: item.startedAt,
        ...(item.postSeq === undefined ? {} : { inReplyToSeq: item.postSeq }),
      })
    }
    for (const m of roomRunningMembers) {
      const startedAt = effectiveStartByChat.get(m.chatId) ?? m.chat.inFlight?.startedAt ?? 0
      const inReplyToSeq = m.chat.inFlight?.inReplyToSeq
      out.push({
        chatId: m.chatId,
        startedAt,
        ...(inReplyToSeq === undefined ? {} : { inReplyToSeq }),
      })
    }
    return out
  }, [connectingMembers, effectiveStartByChat, roomRunningMembers])
  // D103 Node 15 + D105: Exact same pure 4-tier resolver as host `postToGroupRoom` (zero preview/delivery drift).
  const implicitTarget = useMemo(
    () => resolveImplicitGroupReplyTarget(scopedEntries, memberIdSet, activeGroup.hostChatId, activeInFlightTargets),
    [activeGroup.hostChatId, activeGroup.id, activeInFlightTargets, memberIdSet, scopedEntries],
  )
  const implicitMember = useMemo(
    () => (implicitTarget === undefined ? undefined : members.find(m => m.chatId === implicitTarget.chatId)),
    [implicitTarget, members],
  )

  const replyPickerInfo = useMemo(() => {
    if (focusedMember !== undefined) {
      const isSteer = focusedMember.chat.inFlight !== undefined
      const label = t(isSteer ? 'roomFocusDirectSteerTarget' : 'roomFocusDirectFixedTarget', { name: focusedMember.name })
      return { label, title: label, warning: false }
    }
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
    if (mentionPreview.ambiguousMentions.length > 0) {
      const first = mentionPreview.ambiguousMentions[0]!
      return {
        label: t('roomReplyPickerAmbiguousMention', { mention: shortDisplayName(first.name) }),
        title: t('roomAmbiguousMentionError', { mention: first.name, count: first.count }),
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
  }, [detectedMentions, draftExceedsPreviewLimit, focusedMember, hostMember, implicitMember, implicitTarget?.reason, mentionPreview.ambiguousMentions, mentionPreview.unknownLeadingMention, steerTargets.length, t, wakeTargets.length])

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
      .catch((error: unknown) => { setPostError(mapRoomPostErrorDisplay(error, t)) })
  }, [activeGroup.hostChatId, activeGroup.id, handleQuickReply, implicitTarget?.chatId, members, onRefreshGroup, onUpdateGroupHost, source, t])

  // 1.9.4 + D123 Decision #3: Image & file paste / drag-and-drop / picker state & Lightbox viewer (shared by Group Room + Focus Direct View).
  const [stagedImages, setStagedImages] = useState<readonly StagedRoomImage[]>([])
  const [stagedFiles, setStagedFiles] = useState<readonly StagedRoomFile[]>([])

  const handleUpdateGroupPolicies = useCallback(async (policies: readonly PanelGroupHandoffPolicy[]) => {
    if (onUpdateGroupPolicies === undefined) return
    await onUpdateGroupPolicies(activeGroup.id, policies)
    void source.domain?.refresh()
    onRefreshGroup?.()
  }, [activeGroup.id, onRefreshGroup, onUpdateGroupPolicies, source])
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<{ readonly src: string; readonly alt: string } | undefined>(undefined)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const imageSeqRef = useRef(0)

  const consumePendingRollbackForKey = useCallback((key: string, resetAttachmentsWhenEmpty: boolean) => {
    const pending = pendingRollbackByDraftKey.get(key)
    if (pending === undefined) {
      if (resetAttachmentsWhenEmpty) {
        setStagedImages([])
        setStagedFiles([])
      }
      return
    }
    pendingRollbackByDraftKey.delete(key)
    if (draftRef.current === '' && pending.draft !== '') {
      draftRef.current = pending.draft
      setDraftState(pending.draft)
      writeComposerDraft(key, pending.draft)
    }
    if (pending.draft !== '' && draftRef.current === pending.draft) {
      setCursorPos(pending.cursorPos)
      queueMicrotask(() => {
        const el = textareaRef.current
        if (el !== null && el.value === pending.draft) {
          try { el.setSelectionRange(pending.cursorPos, pending.cursorPos) } catch { /* ignore */ }
        }
      })
    }
    if (pending.images.length > 0) setStagedImages(prev => (prev.length === 0 ? pending.images : prev))
    else if (resetAttachmentsWhenEmpty) setStagedImages([])
    if (pending.files.length > 0) setStagedFiles(prev => (prev.length === 0 ? pending.files : prev))
    else if (resetAttachmentsWhenEmpty) setStagedFiles([])
    if (pending.replyingAsk !== undefined) setReplyingAsk(prev => prev ?? pending.replyingAsk)
    if (pending.explicitMentionPicks.length > 0) {
      setExplicitMentionPicks(prev => (prev.length === 0 ? pending.explicitMentionPicks : prev))
    }
    if (pending.errorDisplay !== undefined) setPostError(pending.errorDisplay)
    if (pending.errorNeedsSettings === true) setPostErrorNeedsSettings(true)
  }, [])

  useEffect(() => {
    consumePendingRollbackForKey(draftKey, true)
    setDraggingFiles(false)
    setLightboxImage(undefined)
    let set = rollbackListenersByDraftKey.get(draftKey)
    if (set === undefined) {
      set = new Set()
      rollbackListenersByDraftKey.set(draftKey, set)
    }
    const onLateRollback = () => {
      consumePendingRollbackForKey(draftKey, false)
    }
    set.add(onLateRollback)
    return () => {
      set!.delete(onLateRollback)
      if (set!.size === 0) rollbackListenersByDraftKey.delete(draftKey)
    }
  }, [consumePendingRollbackForKey, draftKey])

  const openLightbox = useCallback((src: string, alt: string) => {
    setLightboxImage({ src, alt })
  }, [])

  const removeStagedImage = useCallback((id: string) => {
    setStagedImages(prev => prev.filter(item => item.id !== id))
  }, [])

  const removeStagedFile = useCallback((id: string) => {
    setStagedFiles(prev => prev.filter(item => item.id !== id))
  }, [])

  // D119 Phase 3 + D123 Decision #3: attachment gates strictly from host-projected `effectiveCapabilities`
  // (unreported/undefined never disables; UI never checks backend IDs directly).
  const imageTargetMembers = useMemo<readonly ResolvedRoomMember[]>(() => {
    if (focusedMember !== undefined) return [focusedMember]
    if (detectedMentions.length > 0) return detectedMentions
    const fallback = implicitMember ?? hostMember
    return fallback !== undefined ? [fallback] : []
  }, [detectedMentions, focusedMember, hostMember, implicitMember])

  const imageDisabledReason = useMemo<string | undefined>(() => {
    for (const member of imageTargetMembers) {
      if (member.chat.effectiveCapabilities?.image === false) {
        return member.chat.variantLabel !== undefined && member.chat.variantLabel.trim() !== ''
          ? t('roomImageUnsupportedByMode', { mode: member.chat.variantLabel })
          : t('roomImageUnsupportedByBackend')
      }
    }
    return undefined
  }, [imageTargetMembers, t])

  const fileDisabledReason = useMemo<string | undefined>(() => {
    for (const member of imageTargetMembers) {
      if (member.chat.effectiveCapabilities?.embeddedContext === false) {
        return t('roomFileUnsupportedByBackend')
      }
    }
    return undefined
  }, [imageTargetMembers, t])

  // D168 / D171: Proactive non-blocking pre-send notice whenever an active running target cannot accept a live steer
  // (staged attachments on `_session/steer` backends, or `steer === 'unsupported'`) and will degrade to the explicit
  // deferred send queue instead of rejecting. Text to an unknown-capability target is steered once first (D171).
  // Ask replies never enqueue.
  const queuePreSendNotice = useMemo<string | undefined>(() => {
    if (replyingAsk !== undefined) return undefined
    const hasFiles = stagedFiles.length > 0
    const hasImages = stagedImages.length > 0
    const hasAttachments = hasFiles || hasImages
    const willQueue: ResolvedRoomMember[] = []
    const willQueueByAttachment: ResolvedRoomMember[] = []
    const willProbe: ResolvedRoomMember[] = []
    const deliverable: ResolvedRoomMember[] = []
    for (const member of imageTargetMembers) {
      const running = member.chat.inFlight !== undefined || optimisticPending.has(member.chatId)
      if (!running) {
        deliverable.push(member)
        continue
      }
      const attachmentNeedsQueue = hasAttachments && member.chat.steerWithAttachments !== true
      const steerUnsupported = member.chat.steer === 'unsupported'
      if (attachmentNeedsQueue || steerUnsupported) {
        willQueue.push(member)
        if (attachmentNeedsQueue) willQueueByAttachment.push(member)
      } else {
        if (member.chat.steer === 'unknown') willProbe.push(member)
        deliverable.push(member)
      }
    }
    if (willQueue.length === 0) {
      return willProbe.length > 0 ? t('roomQueueHintProbe', { targets: willProbe.map(m => m.name).join('、') }) : undefined
    }
    const queuedNames = willQueue.map(m => m.name).join('、')
    if (deliverable.length > 0) {
      return t('roomQueueHintMixed', {
        steered: deliverable.map(m => m.name).join('、'),
        queued: queuedNames,
      })
    }
    if (willQueueByAttachment.length > 0) {
      return t('roomQueueHintAttachment', { targets: queuedNames })
    }
    return t('roomQueueHintUnsupported', { targets: queuedNames })
  }, [imageTargetMembers, optimisticPending, replyingAsk, stagedFiles.length, stagedImages.length, t])

  // D168 / D169: Collect pending deferred queued sends for the current room (or focused Bot in Focus Direct View).
  // When `snapshot` (`workbenchGroupPosts`) is ready for this group, treat `snapshot.queuedSends` as authoritative so
  // slower-polling `chats` snapshots never resurrect already-dispatched items in the queue bar.
  const visibleQueuedSends = useMemo<readonly PanelQueuedSend[]>(() => {
    const seen = new Set<string>()
    const out: PanelQueuedSend[] = []
    const add = (item: PanelQueuedSend): void => {
      if (seen.has(item.id)) return
      if (focusedMember !== undefined && item.chatId !== focusedMember.chatId) return
      seen.add(item.id)
      out.push(item)
    }
    const snapshotAuthoritative = snapshot.status === 'ready' && (snapshot.group === undefined || snapshot.group.id === group.id)
    if (snapshotAuthoritative) {
      for (const item of snapshot.queuedSends ?? []) add(item)
      return out
    }
    if (focusedMember !== undefined) {
      for (const item of focusedMember.chat.queuedSends ?? []) add(item)
    } else {
      for (const m of members) {
        for (const item of m.chat.queuedSends ?? []) add(item)
      }
    }
    return out
  }, [focusedMember, group.id, members, snapshot.group, snapshot.queuedSends, snapshot.status])

  // Clear transient "已加入待发队列" status notice once all queued sends finish dispatching.
  const prevVisibleQueuedCountRef = useRef(0)
  useEffect(() => {
    if (prevVisibleQueuedCountRef.current > 0 && visibleQueuedSends.length === 0) {
      setStatusNotice(undefined)
    }
    prevVisibleQueuedCountRef.current = visibleQueuedSends.length
  }, [visibleQueuedSends.length])

  // D169: Mirror live host queued items into localStorage backup so DSH restart/reload can recover unsent items.
  const observedHostQueuedIdsRef = useRef<Set<string>>(new Set())
  const pendingSyncQueuedIdsRef = useRef<Set<string>>(new Set())
  // D171: reset per room BEFORE the mirror below repopulates (effects run in declaration order). Clearing after it
  // wiped items already queued at mount, so one cancelled elsewhere was later "recovered" into the composer.
  useEffect(() => {
    observedHostQueuedIdsRef.current.clear()
    pendingSyncQueuedIdsRef.current.clear()
  }, [focusChatId, group.id])
  useEffect(() => {
    const userQueued = visibleQueuedSends.filter(q => q.reason !== 'handoff-target-busy')
    if (userQueued.length > 0) {
      for (const q of userQueued) {
        observedHostQueuedIdsRef.current.add(q.id)
        pendingSyncQueuedIdsRef.current.delete(q.id)
      }
      upsertQueuedBackups(userQueued.map(toQueuedBackupEntry))
    }
  }, [visibleQueuedSends])

  const stagedImagesRef = useRef(stagedImages)
  stagedImagesRef.current = stagedImages
  const stagedFilesRef = useRef(stagedFiles)
  stagedFilesRef.current = stagedFiles
  const isComposerEmpty = useCallback((): boolean => (
    draftRef.current.trim() === '' && stagedImagesRef.current.length === 0 && stagedFilesRef.current.length === 0
  ), [])

  const [queueBusyIds, setQueueBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const prevQueuedCountRef = useRef(0)
  useEffect(() => {
    if (prevQueuedCountRef.current > 0 && visibleQueuedSends.length === 0) {
      setStatusNotice(undefined)
    }
    prevQueuedCountRef.current = visibleQueuedSends.length
  }, [visibleQueuedSends.length])

  const [pendingRecovery, setPendingRecovery] = useState<{
    readonly source: 'drop' | 'restart'
    readonly notice: string
    readonly items: readonly QueuedItemPayload[]
    readonly backupIds: readonly string[]
    readonly backupChatIds: readonly string[]
    readonly drops: readonly { readonly chatId: string; readonly dropId: string }[]
  } | undefined>(undefined)

  const applyItemsToComposer = useCallback((
    items: readonly QueuedItemPayload[],
    mode: 'replace' | 'merge',
    attachmentsOnly = false,
  ) => {
    const merged = mergeQueuedItemsToDraft(items)
    // D171: restored attachments survive a refresh; text already does through the composer draft.
    rememberRestoredAttachments(draftKeyRef.current, merged, mode)
    if (!attachmentsOnly) {
      const nextText = mode === 'merge' && draftRef.current.trim() !== ''
        ? (merged.text !== '' ? `${draftRef.current.trimEnd()}${QUEUED_MERGE_SEPARATOR}${merged.text}` : draftRef.current)
        : merged.text
      setDraft(nextText)
      setCursorPos(nextText.length)
      queueMicrotask(() => {
        const el = textareaRef.current
        if (el !== null) {
          el.focus()
          try { el.setSelectionRange(nextText.length, nextText.length) } catch { /* ignore */ }
        }
      })
    }
    const toStagedImages = (imgs: readonly import('./face.ts').PanelGroupPostImage[]): StagedRoomImage[] =>
      imgs.map((img, idx) => ({
        id: `qimg-${Date.now()}-${idx}-${imageSeqRef.current += 1}`,
        name: img.name,
        mimeType: img.mimeType ?? 'image/png',
        previewUrl: roomImageDataUrlCache.get(`${activeGroup.id}:${img.path}`) ?? '',
        uploading: false,
        uploaded: img,
      }))
    const toStagedFiles = (files: readonly import('./face.ts').PanelGroupPostFile[]): StagedRoomFile[] =>
      files.map((file, idx) => ({
        id: `qfile-${Date.now()}-${idx}-${imageSeqRef.current += 1}`,
        name: file.name,
        size: file.size,
        uploading: false,
        uploaded: file,
      }))
    if (mode === 'replace') {
      setStagedImages(toStagedImages(merged.images))
      setStagedFiles(toStagedFiles(merged.files))
    } else {
      if (merged.images.length > 0) {
        setStagedImages(prev => {
          const existingPaths = new Set(prev.map(i => i.uploaded?.path).filter((p): p is string => p !== undefined))
          const additions = merged.images.filter(img => !existingPaths.has(img.path))
          return additions.length === 0 ? prev : [...prev, ...toStagedImages(additions)]
        })
      }
      if (merged.files.length > 0) {
        setStagedFiles(prev => {
          const existingPaths = new Set(prev.map(f => f.uploaded?.path).filter((p): p is string => p !== undefined))
          const additions = merged.files.filter(file => !existingPaths.has(file.path))
          return additions.length === 0 ? prev : [...prev, ...toStagedFiles(additions)]
        })
      }
    }
  }, [activeGroup.id, setDraft])

  // D171: runs after the draft-key reset effect above, so restored attachments come back on remount.
  useRestoredAttachmentsDraft({
    draftKey,
    stagedPaths: [
      ...stagedImages.map(i => i.uploaded?.path),
      ...stagedFiles.map(f => f.uploaded?.path),
    ].filter((p): p is string => p !== undefined),
    restage: (attachments) => { applyItemsToComposer([{ text: '', ...attachments }], 'merge', true) },
    suspended: submitting,
  })

  const finalizeRecovery = useCallback((rec: NonNullable<typeof pendingRecovery>) => {
    if (rec.backupIds.length > 0) removeQueuedBackupsByIds(rec.backupIds)
    for (const cid of rec.backupChatIds) removeQueuedBackupsForChat(cid)
    setPendingRecovery(undefined)
    setPostError(undefined)
    if (onAckQueuedDrop !== undefined && rec.drops.length > 0) {
      void Promise.allSettled(rec.drops.map(d => onAckQueuedDrop(d.chatId, d.dropId)))
        .then(() => { void source.refresh() })
    }
  }, [onAckQueuedDrop, source])

  const handleMergeRecovery = useCallback(() => {
    if (pendingRecovery === undefined) return
    const rec = pendingRecovery
    applyItemsToComposer(rec.items, 'merge')
    finalizeRecovery(rec)
  }, [applyItemsToComposer, finalizeRecovery, pendingRecovery])

  const handleReplaceRecovery = useCallback(() => {
    if (pendingRecovery === undefined) return
    const rec = pendingRecovery
    applyItemsToComposer(rec.items, 'replace')
    finalizeRecovery(rec)
  }, [applyItemsToComposer, finalizeRecovery, pendingRecovery])

  const handleDismissRecovery = useCallback(() => {
    if (pendingRecovery === undefined) return
    finalizeRecovery(pendingRecovery)
  }, [finalizeRecovery, pendingRecovery])

  const handleCancelQueued = useCallback(async (item: PanelQueuedSend) => {
    if (onCancelQueued === undefined) return
    setQueueBusyIds(prev => new Set(prev).add(item.id))
    try {
      await onCancelQueued(item.chatId, item.id)
      removeQueuedBackupById(item.id)
      await source.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      setPostError(mapRoomPostErrorDisplay(error, t))
    } finally {
      setQueueBusyIds(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }, [onCancelQueued, onRefreshGroup, source, t])

  const handleEditQueued = useCallback(async (item: PanelQueuedSend) => {
    if (onCancelQueued === undefined) return
    setQueueBusyIds(prev => new Set(prev).add(item.id))
    try {
      const res = await onCancelQueued(item.chatId, item.id)
      if (res.cancelled) {
        removeQueuedBackupById(item.id)
        applyItemsToComposer([res.item ?? item], isComposerEmpty() ? 'replace' : 'merge')
        setPostError(undefined)
        setStatusNotice(undefined)
      }
      await source.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      setPostError(mapRoomPostErrorDisplay(error, t))
    } finally {
      setQueueBusyIds(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }, [applyItemsToComposer, onCancelQueued, onRefreshGroup, source, t])

  // D168 / D169: Circuit-breaker drop recovery — merges ALL dropped items; when composer is non-empty,
  // stages them in `[data-queued-recovery-bar]` WITHOUT overwriting text, mixing attachments, or prematurely acking.
  const handledQueuedDropIdsRef = useRef<Set<string>>(new Set())
  const handledOrphanIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    setPendingRecovery(undefined)
    handledQueuedDropIdsRef.current.clear()
    handledOrphanIdsRef.current.clear()
  }, [focusChatId, group.id])

  const visibleQueuedDrops = useMemo<readonly PanelQueuedDropNotice[]>(() => {
    const seen = new Set<string>()
    const out: PanelQueuedDropNotice[] = []
    const add = (drop: PanelQueuedDropNotice): void => {
      if (seen.has(drop.id)) return
      if (focusedMember !== undefined && drop.chatId !== focusedMember.chatId) return
      seen.add(drop.id)
      out.push(drop)
    }
    const snapshotAuthoritative = snapshot.status === 'ready' && (snapshot.group === undefined || snapshot.group.id === group.id)
    if (snapshotAuthoritative) {
      for (const d of snapshot.queuedDrops ?? []) add(d)
      return out
    }
    if (focusedMember !== undefined && focusedMember.chat.queuedDrop !== undefined) {
      add(focusedMember.chat.queuedDrop)
    } else {
      for (const m of members) {
        if (m.chat.queuedDrop !== undefined) add(m.chat.queuedDrop)
      }
    }
    return out
  }, [focusedMember, group.id, members, snapshot.group, snapshot.queuedDrops, snapshot.status])

  useEffect(() => {
    if (visibleQueuedDrops.length === 0) return
    const unseen = visibleQueuedDrops.filter(d => !handledQueuedDropIdsRef.current.has(d.id))
    if (unseen.length === 0) return
    for (const d of unseen) handledQueuedDropIdsRef.current.add(d.id)

    const allItems: QueuedItemPayload[] = []
    for (const d of unseen) allItems.push(...d.items)
    const targetNames = [...new Set(unseen.map(d => d.targetName ?? membersByChatId.get(d.chatId)?.name ?? 'Bot'))].join('、')
    const primaryReason = unseen[0]!.reason

    if (isComposerEmpty() && pendingRecovery === undefined) {
      if (allItems.length > 0) {
        applyItemsToComposer(allItems, 'replace')
      }
      for (const d of unseen) removeQueuedBackupsForChat(d.chatId)
      const summary = primaryReason === 'turn-aborted'
        ? t('roomQueueDropAborted', { target: targetNames })
        : primaryReason === 'member-removed' || primaryReason === 'group-deleted'
          ? t('roomQueueDropRemoved', { target: targetNames })
          : t('roomQueueDropError', { target: targetNames })
      setPostError({ summary })
      setStatusNotice(undefined)
      if (onAckQueuedDrop !== undefined) {
        void Promise.allSettled(unseen.map(d => onAckQueuedDrop(d.chatId, d.id)))
          .then(() => { void source.refresh() })
      }
      return
    }

    // Composer already has unsent content: hold ALL dropped items in Staged Recovery Bar without overwriting
    // composer text, mixing attachments, or acking the drop prematurely.
    setPendingRecovery(prev => {
      const nextItems = [...(prev?.items ?? []), ...allItems]
      const nextDrops = [
        ...(prev?.drops ?? []),
        ...unseen.map(d => ({ chatId: d.chatId, dropId: d.id })),
      ]
      const nextChatIds = [...new Set([...(prev?.backupChatIds ?? []), ...unseen.map(d => d.chatId)])]
      return {
        source: 'drop',
        notice: t('roomQueueDropDraftOccupied', { target: targetNames, count: nextItems.length }),
        items: nextItems,
        backupIds: prev?.backupIds ?? [],
        backupChatIds: nextChatIds,
        drops: nextDrops,
      }
    })
    setStatusNotice(undefined)
  }, [applyItemsToComposer, isComposerEmpty, membersByChatId, onAckQueuedDrop, pendingRecovery, source, t, visibleQueuedDrops])

  // D169: Reconcile localStorage queued backups once room snapshot is ready — clean dispatched items
  // and recover any items orphaned by a DSH restart/plugin reload.
  useEffect(() => {
    if (snapshot.status !== 'ready') return
    if (snapshot.group !== undefined && snapshot.group.id !== group.id) return
    const allBackups = readQueuedBackups()
    const scopedBackups = allBackups.filter(b => (
      focusedMember !== undefined
        ? b.chatId === focusedMember.chatId
        : (b.groupId === activeGroup.id || membersByChatId.has(b.chatId))
    ))
    if (scopedBackups.length === 0) return

    const hostQueuedIds = new Set(visibleQueuedSends.map(q => q.id))
    const hostDropChatIds = new Set(visibleQueuedDrops.map(d => d.chatId))
    const { dispatchedIds, orphaned } = classifyQueuedBackups(scopedBackups, {
      hostQueuedIds,
      hostDropChatIds,
      observedHostQueuedIds: observedHostQueuedIdsRef.current,
      pendingSyncIds: pendingSyncQueuedIdsRef.current,
      resolvedQueueIds: resolvedQueueIdsFrom(snapshot.steerStates),
      chatById: chatsById,
      roomEntries: rawScopedEntries,
    })
    if (dispatchedIds.length > 0) {
      removeQueuedBackupsByIds(dispatchedIds)
    }
    const freshOrphans = orphaned.filter(o => !handledOrphanIdsRef.current.has(o.id))
    if (freshOrphans.length === 0) return
    for (const o of freshOrphans) handledOrphanIdsRef.current.add(o.id)

    if (isComposerEmpty() && pendingRecovery === undefined) {
      applyItemsToComposer(freshOrphans, 'replace')
      removeQueuedBackupsByIds(freshOrphans.map(o => o.id))
      setPostError({ summary: t('roomQueueRestartRestored', { count: freshOrphans.length }) })
      setStatusNotice(undefined)
      return
    }
    setPendingRecovery(prev => {
      const nextItems = [...(prev?.items ?? []), ...freshOrphans]
      const nextBackupIds = [...new Set([...(prev?.backupIds ?? []), ...freshOrphans.map(o => o.id)])]
      return {
        source: prev?.source ?? 'restart',
        notice: t('roomQueueRestartDraftOccupied', { count: nextItems.length }),
        items: nextItems,
        backupIds: nextBackupIds,
        backupChatIds: prev?.backupChatIds ?? [],
        drops: prev?.drops ?? [],
      }
    })
    setStatusNotice(undefined)
  }, [activeGroup.id, applyItemsToComposer, chatsById, focusedMember, group.id, isComposerEmpty, membersByChatId, pendingRecovery, rawScopedEntries, snapshot.group, snapshot.status, snapshot.steerStates, t, visibleQueuedDrops, visibleQueuedSends])

  const attachButtonDisabled = onUploadFile !== undefined
    ? (imageDisabledReason !== undefined && fileDisabledReason !== undefined)
    : imageDisabledReason !== undefined

  const handleAttachFiles = useCallback(async (rawFiles: FileList | readonly File[]) => {
    const files = Array.from(rawFiles)
    if (files.length === 0) return
    setPostError(undefined)
    let remainingImageSlots = Math.max(0, ROOM_IMAGE_MAX_COUNT - stagedImages.length)
    let remainingFileSlots = Math.max(0, ROOM_FILE_MAX_COUNT - stagedFiles.length)
    for (const file of files) {
      const mime = file.type.trim().toLowerCase()
      const isImage = ROOM_IMAGE_ALLOWED_MIMES.has(mime)
      if (isImage) {
        if (imageDisabledReason !== undefined) {
          setPostError(imageDisabledReason)
          continue
        }
        if (file.size > ROOM_IMAGE_MAX_BYTES) {
          setPostError(t('roomImageTooLarge', { name: file.name || 'image' }))
          continue
        }
        if (remainingImageSlots <= 0) {
          setPostError(t('roomImageTooMany'))
          continue
        }
        remainingImageSlots -= 1
        const id = `img-${Date.now()}-${imageSeqRef.current += 1}`
        let dataUrl: string
        try {
          dataUrl = await readFileAsDataUrl(file)
        } catch {
          setPostError(t('roomImageUploadFailed'))
          continue
        }
        const baseName = file.name && file.name.trim() !== '' ? file.name.trim() : `image.${mime.split('/')[1] ?? 'png'}`
        setStagedImages(prev => [
          ...prev,
          { id, name: baseName, mimeType: mime, previewUrl: dataUrl, uploading: onUploadImage !== undefined },
        ])
        if (onUploadImage === undefined) continue
        const base64 = dataUrl.replace(/^data:[^;]+;base64,/i, '')
        void onUploadImage(activeGroup.id, { name: baseName, mimeType: mime, base64 }).then(
          uploaded => {
            cacheRoomImageDataUrl(`${activeGroup.id}:${uploaded.path}`, dataUrl)
            setStagedImages(prev => prev.map(item => (item.id === id ? { ...item, uploaded, uploading: false } : item)))
          },
          (err: unknown) => {
            setStagedImages(prev => prev.filter(item => item.id !== id))
            setPostError(mapRoomPostError(err, t))
          },
        )
        continue
      }
      if (onUploadFile === undefined) {
        setPostError(imageDisabledReason ?? t('roomImageUnsupportedType'))
        continue
      }
      if (fileDisabledReason !== undefined) {
        setPostError(fileDisabledReason)
        continue
      }
      if (file.size > ROOM_FILE_MAX_BYTES) {
        setPostError(t('roomFileTooLarge', { name: file.name || 'file' }))
        continue
      }
      if (remainingFileSlots <= 0) {
        setPostError(t('roomFileTooMany'))
        continue
      }
      remainingFileSlots -= 1
      const id = `rfile-${Date.now()}-${imageSeqRef.current += 1}`
      let dataUrl: string
      try {
        dataUrl = await readFileAsDataUrl(file)
      } catch {
        setPostError(t('roomFileUploadFailed'))
        continue
      }
      const baseName = file.name && file.name.trim() !== '' ? file.name.trim() : 'attachment'
      setStagedFiles(prev => [...prev, { id, name: baseName, size: file.size, uploading: true }])
      const base64 = dataUrl.replace(/^data:[^;]*;base64,/i, '')
      void onUploadFile(activeGroup.id, { name: baseName, mimeType: mime, base64 }).then(
        uploaded => {
          setStagedFiles(prev => prev.map(item => (item.id === id ? { ...item, uploaded, uploading: false } : item)))
        },
        (err: unknown) => {
          setStagedFiles(prev => prev.filter(item => item.id !== id))
          setPostError(mapRoomPostError(err, t))
        },
      )
    }
  }, [activeGroup.id, fileDisabledReason, imageDisabledReason, onUploadFile, onUploadImage, stagedFiles.length, stagedImages.length, t])

  const submitPost = useCallback(async () => {
    if (submittingRef.current) return
    const trimmed = draft.trim()
    const uploadingAny = stagedImages.some(img => img.uploading) || stagedFiles.some(f => f.uploading)
    if (uploadingAny) return
    const readyImages = stagedImages
      .map(img => img.uploaded)
      .filter((img): img is import('./face.ts').PanelGroupPostImage => img !== undefined)
    const readyFiles = stagedFiles
      .map(f => f.uploaded)
      .filter((f): f is import('./face.ts').PanelGroupPostFile => f !== undefined)
    if (trimmed === '' && readyImages.length === 0 && readyFiles.length === 0) return
    if (readyImages.length > 0 && imageDisabledReason !== undefined) {
      setPostError(imageDisabledReason)
      return
    }
    if (readyFiles.length > 0 && fileDisabledReason !== undefined) {
      setPostError(fileDisabledReason)
      return
    }
    if (activeQuery !== undefined) setMentionDismissedAt(activeQuery.start)

    // D162 / D163: Snapshot composer state before optimistic clear so any failed RPC rolls back cleanly
    // (including across group/view switches and switch-away-then-back races).
    const savedDraftKey = draftKey
    const savedOriginName = focusedMember !== undefined
      ? `${activeGroup.name} › ${focusedMember.name}`
      : activeGroup.name
    const savedDraft = draft
    const savedCursorPos = cursorPos
    const savedReplyingAsk = replyingAsk
    const savedImages = stagedImages
    const savedFiles = stagedFiles
    const savedExplicitPicks = explicitMentionPicks
    let sendSeq: number | undefined
    const clearComposerOptimistically = () => {
      sendSeq = (latestSendSeqByDraftKey.get(savedDraftKey) ?? 0) + 1
      latestSendSeqByDraftKey.set(savedDraftKey, sendSeq)
      pendingRollbackByDraftKey.delete(savedDraftKey)
      setDraft('')
      setReplyingAsk(undefined)
      setStagedImages([])
      setStagedFiles([])
      setCursorPos(0)
      setMentionDismissedAt(undefined)
      setExplicitMentionPicks([])
    }
    const restoreComposerOnFailure = (errorDisplay: WorkbenchErrorDisplay | string, needsSettings = false) => {
      // D165: If a newer send was issued on the same draftKey, drop this stale failure so it NEVER clobbers the newer send's rollback.
      if (sendSeq !== undefined && latestSendSeqByDraftKey.get(savedDraftKey) !== sendSeq) return
      const stillOnOrigin = mountedRef.current && draftKeyRef.current === savedDraftKey
      if (stillOnOrigin) {
        if (draftRef.current === '') {
          setDraft(savedDraft)
          setCursorPos(savedCursorPos)
          queueMicrotask(() => {
            const el = textareaRef.current
            if (el !== null && el.value === savedDraft) {
              try { el.setSelectionRange(savedCursorPos, savedCursorPos) } catch { /* ignore */ }
            }
          })
        }
        if (savedReplyingAsk !== undefined) setReplyingAsk(prev => prev ?? savedReplyingAsk)
        if (savedImages.length > 0) setStagedImages(prev => (prev.length === 0 ? savedImages : prev))
        if (savedFiles.length > 0) setStagedFiles(prev => (prev.length === 0 ? savedFiles : prev))
        if (savedExplicitPicks.length > 0) setExplicitMentionPicks(prev => (prev.length === 0 ? savedExplicitPicks : prev))
        setPostError(errorDisplay)
        if (needsSettings) setPostErrorNeedsSettings(true)
        return
      }
      if (readComposerDraft(savedDraftKey) === '') {
        writeComposerDraft(savedDraftKey, savedDraft)
      }
      pendingRollbackByDraftKey.set(savedDraftKey, {
        draft: savedDraft,
        cursorPos: savedCursorPos,
        images: savedImages,
        files: savedFiles,
        ...(savedReplyingAsk === undefined ? {} : { replyingAsk: savedReplyingAsk }),
        explicitMentionPicks: savedExplicitPicks,
        errorDisplay,
        ...(needsSettings ? { errorNeedsSettings: true } : {}),
      })
      const liveListeners = rollbackListenersByDraftKey.get(savedDraftKey)
      if (liveListeners !== undefined && liveListeners.size > 0) {
        // User switched away and returned to the original view BEFORE rejection settled: recover live immediately!
        for (const fn of [...liveListeners]) fn()
      } else {
        // User is currently in a different group or view: notify current view without leaking postError into it.
        onCrossRoomSendFailed?.(savedOriginName)
      }
    }

    // S1 (D107/D168): In Focus Direct View, ALWAYS address ONLY `focusedMember` via `onSendDirectMessage` (tags `direct: true`)
    // or steer it if currently running (falling back to deferred queue when steer/attachments are unsupported).
    if (focusedMember !== undefined) {
      const targetId = focusedMember.chatId
      const isRunning = focusedMember.chat.inFlight !== undefined
      const outgoingDirect = replyingAsk !== undefined && replyingAsk.fromChatId === targetId
        ? attachAskQuoteToOutgoingText(trimmed, replyingAsk, true)
        : trimmed
      const sentAt = Date.now()
      const baselineSeq = rawScopedEntries.length > 0 ? rawScopedEntries[rawScopedEntries.length - 1]!.seq : 0
      if (!isRunning) {
        setOptimisticPost({
          baselineSeq,
          entry: {
            seq: -sentAt,
            kind: 'post',
            at: sentAt,
            author: 'user',
            text: outgoingDirect,
            mentions: [targetId],
            mentionNames: [focusedMember.name],
            direct: true,
            ...(readyImages.length > 0 ? { images: readyImages } : {}),
            ...(readyFiles.length > 0 ? { files: readyFiles } : {}),
          },
        })
        setOptimisticPending(prev => {
          const next = new Map(prev)
          next.set(targetId, { startedAt: sentAt, baselineReplies: replyCountByChat.get(targetId) ?? 0 })
          return next
        })
      }
      submittingRef.current = true
      setSubmitting(true)
      setPostError(undefined)
      setPostErrorNeedsSettings(false)
      setStatusNotice(undefined)
      clearComposerOptimistically()
      scrollRoomToBottom()
      try {
        if (isRunning && onSteerMember !== undefined) {
          const steerRes = await (readyFiles.length > 0 || readyImages.length > 0
            ? onSteerMember(
                targetId,
                outgoingDirect,
                readyImages.length > 0 ? readyImages : undefined,
                readyFiles.length > 0 ? readyFiles : undefined,
              )
            : onSteerMember(targetId, outgoingDirect))
          if (typeof steerRes === 'object' && steerRes !== null && Reflect.get(steerRes, 'deferredQueue') === true) {
            const qItem = Reflect.get(steerRes, 'queuedItem') as PanelQueuedSend | undefined
            if (qItem !== undefined) {
              pendingSyncQueuedIdsRef.current.add(qItem.id)
              upsertQueuedBackups([toQueuedBackupEntry(qItem)])
            }
            setStatusNotice(t('roomQueueEnqueuedNotice', { targets: focusedMember.name }))
          }
        } else if (
          replyingAsk !== undefined
          && replyingAsk.fromChatId === targetId
          && readyImages.length === 0
          && readyFiles.length === 0
          && onReplyUserAsk !== undefined
        ) {
          // D155: Route Focus Direct ask reply through `onReplyUserAsk` so ONLY `replyingAsk.askId` resolves.
          await onReplyUserAsk(replyingAsk.askId, trimmed, undefined, true)
        } else if (onSendDirectMessage !== undefined) {
          await (readyFiles.length > 0
            ? onSendDirectMessage(targetId, outgoingDirect, readyImages.length > 0 ? readyImages : undefined, readyFiles)
            : readyImages.length > 0
              ? onSendDirectMessage(targetId, outgoingDirect, readyImages)
              : onSendDirectMessage(targetId, outgoingDirect))
        } else {
          await (readyFiles.length > 0
            ? onPostMessage(activeGroup.id, `@${focusedMember.name} ${outgoingDirect}`, activeGroup.revision, [targetId], readyImages.length > 0 ? readyImages : undefined, readyFiles)
            : readyImages.length > 0
              ? onPostMessage(activeGroup.id, `@${focusedMember.name} ${outgoingDirect}`, activeGroup.revision, [targetId], readyImages)
              : onPostMessage(activeGroup.id, `@${focusedMember.name} ${outgoingDirect}`, activeGroup.revision, [targetId]))
        }
        // D173: restored attachments left with this send; a failed send keeps their record for the next refresh.
        clearRestoredAttachments(savedDraftKey)
        await source.refresh()
        void source.domain?.refresh()
        onRefreshGroup?.()
        scrollRoomToBottom()
      } catch (error: unknown) {
        setOptimisticPost(undefined)
        if (!isRunning) {
          setOptimisticPending(prev => {
            const next = new Map(prev)
            next.delete(targetId)
            return next
          })
        }
        restoreComposerOnFailure(mapRoomPostErrorDisplay(error, t))
      } finally {
        submittingRef.current = false
        setSubmitting(false)
      }
      return
    }

    // D155: When replying to a pending `ask_user` prompt in Group Room without attachments,
    // route strictly via `onReplyUserAsk` (`workbenchReplyUserAsk` -> `explicitMentions: [ask.fromChatId]` + `skipProseMentions: true`)
    // so neither Bot-written `@` in the question NOR manually typed `@Peer` in the answer can wake unrelated Bots,
    // and ONLY `replyingAsk.askId` resolves.
    if (replyingAsk !== undefined && readyImages.length === 0 && readyFiles.length === 0 && onReplyUserAsk !== undefined) {
      const targetId = replyingAsk.fromChatId
      const targetMember = members.find(m => m.chatId === targetId)
      const cleanAnswer = stripLeadingAskTargetMention(trimmed, targetMember?.name ?? replyingAsk.fromName)
      const outgoingText = attachAskQuoteToOutgoingText(trimmed, replyingAsk, false)
      const sentAt = Date.now()
      const baselineSeq = rawScopedEntries.length > 0 ? rawScopedEntries[rawScopedEntries.length - 1]!.seq : 0
      setOptimisticPost({
        baselineSeq,
        entry: {
          seq: -sentAt,
          kind: 'post',
          at: sentAt,
          author: 'user',
          text: outgoingText,
          mentions: [targetId],
          mentionNames: [targetMember?.name ?? replyingAsk.fromName],
        },
      })
      if (targetMember !== undefined && targetMember.chat.inFlight === undefined) {
        setOptimisticPending(prev => {
          const next = new Map(prev)
          next.set(targetId, { startedAt: sentAt, baselineReplies: replyCountByChat.get(targetId) ?? 0 })
          return next
        })
      }
      submittingRef.current = true
      setSubmitting(true)
      setPostError(undefined)
      setPostErrorNeedsSettings(false)
      setStatusNotice(undefined)
      clearComposerOptimistically()
      scrollRoomToBottom()
      try {
        await onReplyUserAsk(replyingAsk.askId, cleanAnswer, undefined, false)
        await source.refresh()
        void source.domain?.refresh()
        onRefreshGroup?.()
        scrollRoomToBottom()
      } catch (error: unknown) {
        setOptimisticPost(undefined)
        setOptimisticPending(prev => {
          const next = new Map(prev)
          next.delete(targetId)
          return next
        })
        restoreComposerOnFailure(mapRoomPostErrorDisplay(error, t))
      } finally {
        submittingRef.current = false
        setSubmitting(false)
      }
      return
    }

    // D101 ② + D103 Node 15 + D106: When no explicit `@`, route to implicitTarget (last replier -> Main Bot); fail immediately only if none exists.
    const parsedCheck = analyzeMentionPreview(trimmed, members, activeExplicitMentionIds)
    if (replyingAsk === undefined && parsedCheck.ambiguousMentions.length > 0) {
      const first = parsedCheck.ambiguousMentions[0]!
      setPostError(t('roomAmbiguousMentionError', { mention: shortDisplayName(first.name, 24), count: first.count }))
      return
    }
    if (replyingAsk === undefined && parsedCheck.unknownLeadingMention === undefined && parsedCheck.targets.length === 0 && implicitTarget === undefined && activeGroup.hostChatId === undefined) {
      setPostError(t('roomHostMissing'))
      setPostErrorNeedsSettings(true)
      return
    }
    // F02: Immediately display "Connecting…" placeholder cards for expected woken targets during cold-start / reconnect.
    const fallbackMember = implicitMember ?? hostMember
    const askTargetMember = replyingAsk === undefined ? undefined : members.find(m => m.chatId === replyingAsk.fromChatId)
    const predictedTargets = replyingAsk !== undefined
      ? (askTargetMember !== undefined && askTargetMember.chat.inFlight === undefined ? [replyingAsk.fromChatId] : [])
      : parsedCheck.targets.length > 0
        ? parsedCheck.targets.filter(m => m.chat.inFlight === undefined).map(m => m.chatId)
        : (fallbackMember !== undefined && fallbackMember.chat.inFlight === undefined ? [fallbackMember.chatId] : [])
    const outgoingText = replyingAsk !== undefined
      ? attachAskQuoteToOutgoingText(trimmed, replyingAsk, false)
      : trimmed
    const sentAt = Date.now()
    const baselineSeq = rawScopedEntries.length > 0 ? rawScopedEntries[rawScopedEntries.length - 1]!.seq : 0
    const optMentions = replyingAsk !== undefined
      ? [replyingAsk.fromChatId]
      : parsedCheck.targets.length > 0
        ? parsedCheck.targets.map(m => m.chatId)
        : (fallbackMember !== undefined ? [fallbackMember.chatId] : [])
    const optMentionNames = replyingAsk !== undefined
      ? [askTargetMember?.name ?? replyingAsk.fromName]
      : parsedCheck.targets.length > 0
        ? parsedCheck.targets.map(m => m.name)
        : (fallbackMember !== undefined ? [fallbackMember.name] : [])
    // D168: When ALL targeted members are running and will degrade to the deferred queue,
    // skip the optimistic stream post so the message lands in the queue bar without a ghost stream bubble.
    const predictedTargetMembers = replyingAsk !== undefined
      ? (askTargetMember !== undefined ? [askTargetMember] : [])
      : parsedCheck.targets.length > 0
        ? parsedCheck.targets
        : (fallbackMember !== undefined ? [fallbackMember] : [])
    const hasOutgoingAttachments = readyImages.length > 0 || readyFiles.length > 0
    const predictedAllQueued = replyingAsk === undefined && predictedTargetMembers.length > 0 && predictedTargetMembers.every(m => (
      m.chat.inFlight !== undefined
      && (m.chat.steer === 'unsupported' || (hasOutgoingAttachments && m.chat.steerWithAttachments !== true))
    ))
    if (!predictedAllQueued) {
      setOptimisticPost({
        baselineSeq,
        entry: {
          seq: -sentAt,
          kind: 'post',
          at: sentAt,
          author: 'user',
          text: outgoingText,
          mentions: optMentions,
          ...(optMentionNames.length > 0 ? { mentionNames: optMentionNames } : {}),
          ...(readyImages.length > 0 ? { images: readyImages } : {}),
          ...(readyFiles.length > 0 ? { files: readyFiles } : {}),
        },
      })
    }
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
    clearComposerOptimistically()
    scrollRoomToBottom()
    try {
      const effectiveExplicitMentions = replyingAsk !== undefined
        ? [replyingAsk.fromChatId]
        : (activeExplicitMentionIds.length > 0 ? activeExplicitMentionIds : undefined)
      const replyAskId = replyingAsk?.askId
      const res = replyAskId !== undefined
        ? await onPostMessage(
            activeGroup.id,
            outgoingText,
            activeGroup.revision,
            effectiveExplicitMentions,
            readyImages.length > 0 ? readyImages : undefined,
            readyFiles.length > 0 ? readyFiles : undefined,
            replyAskId,
          )
        : readyFiles.length > 0
          ? await onPostMessage(
              activeGroup.id,
              outgoingText,
              activeGroup.revision,
              effectiveExplicitMentions,
              readyImages.length > 0 ? readyImages : undefined,
              readyFiles,
            )
          : readyImages.length > 0
            ? await onPostMessage(
                activeGroup.id,
                outgoingText,
                activeGroup.revision,
                effectiveExplicitMentions,
                readyImages,
              )
            : effectiveExplicitMentions !== undefined
              ? await onPostMessage(activeGroup.id, outgoingText, activeGroup.revision, effectiveExplicitMentions)
              : await onPostMessage(activeGroup.id, outgoingText, activeGroup.revision)
      // D173: restored attachments left with this send; a failed send keeps their record for the next refresh.
      clearRestoredAttachments(savedDraftKey)
      void source.domain?.refresh()
      onRefreshGroup?.()
      // Reconcile optimistic connecting cards against actual wokenChatIds & post.seq returned by host.
      const wokenSet = new Set(res.wokenChatIds)
      const createdPostSeq = res.post?.seq
      if (createdPostSeq !== undefined) {
        markJustSentPost(createdPostSeq)
        setOptimisticPost(prev => (prev === undefined ? undefined : { ...prev, serverSeq: createdPostSeq }))
      } else {
        setOptimisticPost(undefined)
      }
      setOptimisticPending(prev => {
        const next = new Map(prev)
        for (const id of predictedTargets) {
          if (!wokenSet.has(id)) next.delete(id)
        }
        for (const id of res.wokenChatIds) {
          const cur = next.get(id)
          next.set(id, {
            startedAt: cur?.startedAt ?? sentAt,
            baselineReplies: cur?.baselineReplies ?? (replyCountByChat.get(id) ?? 0),
            ...(createdPostSeq === undefined ? {} : { postSeq: createdPostSeq }),
          })
        }
        return next
      })
      const notices: string[] = []
      const queuedIds = res.queuedChatIds ?? []
      if (res.queued !== undefined && res.queued.length > 0) {
        for (const q of res.queued) pendingSyncQueuedIdsRef.current.add(q.id)
        upsertQueuedBackups(res.queued.map(toQueuedBackupEntry))
      }
      if (queuedIds.length > 0) {
        const queuedNames = (res.queued !== undefined && res.queued.length > 0
          ? res.queued.map(q => q.targetName ?? membersByChatId.get(q.chatId)?.name ?? q.chatId)
          : queuedIds.map(id => membersByChatId.get(id)?.name ?? id)
        ).join('、')
        const immediateIds = [...res.wokenChatIds, ...(res.steeredChatIds ?? [])]
        if (immediateIds.length > 0) {
          const immediateNames = immediateIds.map(id => membersByChatId.get(id)?.name ?? id).join('、')
          notices.push(t('roomQueueSplitNotice', { steered: immediateNames, queued: queuedNames }))
        } else {
          notices.push(t('roomQueueEnqueuedNotice', { targets: queuedNames }))
        }
      }
      const backendSkipReasons: string[] = []
      for (const skip of res.skipped) {
        const skipName = skip.name ?? members.find(m => m.chatId === skip.chatId)?.name ?? skip.chatId
        if (skip.reason === 'steer-unsupported') {
          notices.push(t('roomSteerUnsupported', { name: skipName }))
        } else if (skip.reason.startsWith('file-steer-unsupported')) {
          notices.push(t('roomSkippedFileSteerUnsupported', { name: skipName }))
        } else if (skip.reason.startsWith('image-steer-unsupported')) {
          notices.push(t('roomSkippedImageSteerUnsupported', { name: skipName }))
        } else if (skip.reason.startsWith('media-steer-unsupported')) {
          notices.push(t('roomSkippedMediaSteerUnsupported', { name: skipName }))
        } else if (skip.reason === 'backend-unavailable:command-changed') {
          notices.push(t('roomSkippedCommandChanged', { name: skipName }))
        } else if (skip.reason === 'backend-unavailable:auth-required') {
          backendSkipReasons.push(t('roomHostBackendLogin', { name: skipName }))
        } else if (skip.reason === 'backend-unavailable:not-installed') {
          backendSkipReasons.push(t('roomHostBackendMissing', { name: skipName }))
        } else if (skip.reason.startsWith('backend-unavailable:')) {
          const rawReason = skip.reason.slice('backend-unavailable:'.length).trim()
          backendSkipReasons.push(rawReason !== '' ? t('workbenchActionFailedReason', { reason: rawReason }) : t('roomHostBackendUnready', { name: skipName }))
        } else {
          notices.push(t('roomSkippedBusy'))
        }
      }
      if (backendSkipReasons.length > 0 && res.wokenChatIds.length === 0 && (res.steeredChatIds?.length ?? 0) === 0 && queuedIds.length === 0) {
        const combined = backendSkipReasons.join(t('roomNoticeJoiner'))
        setPostError({ summary: combined, detail: combined })
      } else {
        if (backendSkipReasons.length > 0) notices.push(...backendSkipReasons)
      }
      if (notices.length > 0) setStatusNotice(notices.join(t('roomNoticeJoiner')))
      await source.refresh()
      scrollRoomToBottom()
    } catch (error: unknown) {
      setOptimisticPost(undefined)
      // Clear optimistic cards that never started when the post itself was rejected.
      if (predictedTargets.length > 0) {
        setOptimisticPending(prev => {
          const next = new Map(prev)
          for (const id of predictedTargets) next.delete(id)
          return next
        })
      }
      // D100 A2 + Round-3 + D162/D163: restore draft & attachments verbatim on failure; auto-refresh on revision mismatch.
      if (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'acp-resume/group-revision-mismatch') {
        void source.refresh()
        onRefreshGroup?.()
      }
      restoreComposerOnFailure(mapRoomPostErrorDisplay(error, t), isHostSettingsError(error))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [activeExplicitMentionIds, activeGroup.hostChatId, activeGroup.id, activeGroup.name, activeGroup.revision, activeQuery, cursorPos, draft, draftKey, explicitMentionPicks, fileDisabledReason, focusedMember, hostMember, imageDisabledReason, implicitMember, implicitTarget, markJustSentPost, members, membersByChatId, onCrossRoomSendFailed, onPostMessage, onRefreshGroup, onReplyUserAsk, onSendDirectMessage, onSteerMember, rawScopedEntries, replyCountByChat, replyingAsk, scrollRoomToBottom, setDraft, source, stagedFiles, stagedImages, t])

  // D100 Round-2 P0 #1 + F02: Single-bot retry targeting ONLY `reply.chatId` via dedicated host RPC with immediate connecting feedback.
  const handleRetryReply = useCallback((reply: PanelGroupReplyPost) => {
    if (onRetryReply === undefined) return
    setPostError(undefined)
    setStatusNotice(undefined)
    const sentAt = Date.now()
    setOptimisticPending(prev => {
      const next = new Map(prev)
      next.set(reply.chatId, {
        startedAt: sentAt,
        baselineReplies: replyCountByChat.get(reply.chatId) ?? 0,
        ...(reply.inReplyToSeq > 0 ? { postSeq: reply.inReplyToSeq } : {}),
      })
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
        setPostError(mapRoomPostErrorDisplay(error, t))
      })
  }, [activeGroup.id, onRetryReply, replyCountByChat, source, t])

  const now = snapshot.fetchedAt ?? Date.now()
  const succeededReplyKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const item of snapshot.entries) {
      if (item.kind === 'reply' && item.inReplyToSeq > 0 && item.stopReason === 'completed' && !isBackendFaultReply(item)) {
        keys.add(`${item.inReplyToSeq}:${item.chatId}`)
      }
    }
    return keys
  }, [snapshot.entries])

  // D117 Phase 3a: Track context compaction (>=15pp usage drop or host-flagged `compacted`) and session-rebuilt traces.
  const { compactedReplySeqs, freshTraceReplySeqs, lastCompactedAtByChat, latestReplyUsageByChat } = useMemo(() => {
    const compactedSeqs = new Set<number>()
    const freshTraceSeqs = new Set<number>()
    const compactedAt = new Map<string, number>()
    const prevUsageByChat = new Map<string, TurnUsage>()
    const recentSystemRebuiltByChat = new Set<string>()
    for (const item of snapshot.entries) {
      if (item.kind === 'system' && item.event === 'session-rebuilt') {
        prevUsageByChat.delete(item.chatId)
        recentSystemRebuiltByChat.add(item.chatId)
        continue
      }
      if (item.kind !== 'reply') continue
      if (item.freshSession === true) {
        prevUsageByChat.delete(item.chatId)
        if (!recentSystemRebuiltByChat.has(item.chatId)) {
          freshTraceSeqs.add(item.seq)
        }
      }
      recentSystemRebuiltByChat.delete(item.chatId)
      const prevUsage = prevUsageByChat.get(item.chatId)
      if (item.compacted === true || isContextCompactedDrop(prevUsage, item.usage)) {
        compactedSeqs.add(item.seq)
        const existingAt = compactedAt.get(item.chatId)
        if (existingAt === undefined || item.at > existingAt) {
          compactedAt.set(item.chatId, item.at)
        }
      }
      if (item.usage !== undefined) {
        prevUsageByChat.set(item.chatId, item.usage)
      }
    }
    for (const chat of chats) {
      if (chat.lastCompactedAt !== undefined) {
        const existingAt = compactedAt.get(chat.chatId)
        if (existingAt === undefined || chat.lastCompactedAt > existingAt) {
          compactedAt.set(chat.chatId, chat.lastCompactedAt)
        }
      }
    }
    return {
      compactedReplySeqs: compactedSeqs,
      freshTraceReplySeqs: freshTraceSeqs,
      lastCompactedAtByChat: compactedAt,
      latestReplyUsageByChat: prevUsageByChat,
    }
  }, [chats, snapshot.entries])

  const estimateFlowItemSize = useCallback((index: number): number => {
    const item = flowItems[index]
    if (item === undefined) return 120
    if (item.kind === 'post') return (item.entry.images?.length ?? 0) > 0 ? 180 : 64
    if (item.kind === 'system') return 32
    if (item.kind === 'direct-cluster') return 42
    if (item.kind === 'connecting') return 68
    if (item.kind === 'running') {
      return expandedKey === item.key ? 320 : 152
    }
    return focusedMember !== undefined ? 260 : (expandedKey === item.key ? 480 : 124)
  }, [expandedKey, flowItems, focusedMember])

  const getFlowItemKey = useCallback((index: number): string => {
    const item = flowItems[index]
    return item === undefined ? String(index) : item.key
  }, [flowItems])

  const locateFlowIndex = useCallback((index: number) => {
    if (index < 0 || index >= flowItems.length) return
    const key = getFlowItemKey(index)
    roomVirtualizerRef.current?.scrollToIndex(index, { align: 'center' })
    triggerFlash(key)
  }, [flowItems.length, getFlowItemKey, triggerFlash])

  const locateMemberCard = useCallback((chatId: string): number => {
    for (let i = flowItems.length - 1; i >= 0; i -= 1) {
      const item = flowItems[i]!
      if ((item.kind === 'running' || item.kind === 'connecting') && item.member.chatId === chatId) {
        locateFlowIndex(i)
        return i
      }
    }
    for (let i = flowItems.length - 1; i >= 0; i -= 1) {
      const item = flowItems[i]!
      if (item.kind === 'reply' && item.entry.chatId === chatId) {
        locateFlowIndex(i)
        return i
      }
    }
    return -1
  }, [flowItems, locateFlowIndex])

  useEffect(() => {
    if (locateRunningChat === undefined) return
    if (handledLocateNonceRef.current === locateRunningChat.nonce) return
    if (snapshot.status === 'loading') return
    const virtualizer = roomVirtualizerRef.current
    // Wait until TanStack Virtual has attached `scrollElement` (React runs child layout effects
    // before parent host refs attach on initial mount; `roomScroll.jumpNonce` bumps right after).
    if (virtualizer === null || virtualizer.scrollElement === null) return
    const idx = locateMemberCard(locateRunningChat.chatId)
    handledLocateNonceRef.current = locateRunningChat.nonce
    if (idx >= 0 && idx < flowItems.length - 1) {
      setLocatePausedFollow(true)
    }
    if (idx >= 0 && typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(() => {
        roomVirtualizerRef.current?.scrollToIndex(idx, { align: 'center' })
      })
      return () => { cancelAnimationFrame(raf) }
    }
  }, [flowItems.length, locateMemberCard, locateRunningChat, roomScroll.jumpNonce, snapshot.status])

  const railItems = useMemo<readonly FlowTurnRailItem[]>(() => (
    flowItems.map(item => {
      if (item.kind === 'post') {
        const recipients = item.entry.mentionNames ?? []
        const label = recipients.length > 0 ? `→ ${recipients.map(n => shortDisplayName(n)).join(', ')}` : t('roomMemoBadge')
        return {
          key: `post:${item.entry.seq}`,
          label,
          preview: extractUserPostPreview(item.entry.text, recipients),
          tone: 'post',
          weight: Math.min(180, Math.max(56, Math.round(item.entry.text.length / 4))),
        }
      }
      if (item.kind === 'system') {
        const noticeText = formatRoomSystemNoticeText(t, item.entry)
        return {
          key: item.key,
          label: item.entry.authorName,
          preview: noticeText,
          tone: item.entry.event === 'member-background-activity' || item.entry.event === 'session-rebuilt' || item.entry.event === 'handoff-approved' || item.entry.event === 'handoff-queued' || item.entry.event === 'handoff-cancelled' ? 'reply' : 'warning',
          weight: 32,
        }
      }
      if (item.kind === 'direct-cluster') {
        return {
          key: item.key,
          label: item.name,
          preview: t('roomDirectClusterText', { name: item.name, count: item.turnCount }),
          tone: item.running ? 'running' : 'reply',
          weight: 44,
        }
      }
      if (item.kind === 'connecting') {
        return {
          key: item.key,
          label: `${item.member.name} (${t('roomConnectingShort')})`,
          preview: formatConnectingCopy(item.member, now, t),
          tone: 'running',
          weight: 72,
        }
      }
      if (item.kind === 'running') {
        return {
          key: item.key,
          label: `${item.member.name} (${t('dotTitleRunning')})`,
          tone: 'running',
          weight: 152,
        }
      }
      const isSuperseded = item.entry.stopReason === 'error'
        && item.entry.inReplyToSeq > 0
        && succeededReplyKeys.has(`${item.entry.inReplyToSeq}:${item.entry.chatId}`)
      const tone: FlowTurnRailItem['tone'] = !isSuperseded && item.entry.stopReason === 'error'
        ? 'error'
        : item.entry.stopReason === 'aborted'
          ? 'warning'
          : 'reply'
      const { summary } = extractReplySummary(item.entry.output)
      return {
        key: item.key,
        label: item.entry.authorName,
        preview: summary,
        tone,
        weight: Math.min(360, Math.max(84, Math.round(item.entry.output.length / 8))),
      }
    })
  ), [flowItems, now, succeededReplyKeys, t])

  const domainSubscribe = tabVisible && source.domain !== undefined ? source.domain.subscribe : NOOP_SUBSCRIBE
  const domainGetSnapshot = source.domain !== undefined ? source.domain.getSnapshot : EMPTY_DOMAIN_GET
  const domainSnapshot = useSyncExternalStore(domainSubscribe, domainGetSnapshot)

  // D116: Authoritative host-projected handoffs (zero render-time regex re-derivation).
  const [localApprovedTaskKeys, setLocalApprovedTaskKeys] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    setLocalApprovedTaskKeys(new Set())
  }, [group.id])

  const projectedHandoffs = useMemo<readonly PanelGroupHandoff[]>(
    () => snapshot.handoffs ?? domainSnapshot.handoffs ?? [],
    [domainSnapshot.handoffs, snapshot.handoffs],
  )

  const approvedTaskKeys = useMemo(() => {
    const activePendingTaskKeys = new Set<string>()
    for (const h of projectedHandoffs) {
      if (h.state === 'pending' && h.taskId !== undefined) {
        activePendingTaskKeys.add(`${h.taskId}:${h.targetChatId}`)
      }
    }
    const taskKeys = new Set<string>()
    for (const key of localApprovedTaskKeys) {
      if (!activePendingTaskKeys.has(key)) taskKeys.add(key)
    }
    for (const h of projectedHandoffs) {
      if (h.state === 'approved' && h.taskId !== undefined) {
        const key = `${h.taskId}:${h.targetChatId}`
        if (!activePendingTaskKeys.has(key)) taskKeys.add(key)
      }
    }
    for (const e of scopedEntries) {
      if ((e.kind === 'post' || (e.kind === 'system' && e.event === 'handoff-approved')) && e.handoff?.taskId !== undefined) {
        const key = `${e.handoff.taskId}:${e.handoff.targetChatId}`
        if (!activePendingTaskKeys.has(key)) taskKeys.add(key)
      }
    }
    return taskKeys
  }, [localApprovedTaskKeys, projectedHandoffs, scopedEntries])

  const mentionCandidates = useMemo(
    () => members.map(m => ({ chatId: m.chatId, name: m.name })),
    [members],
  )
  const handoffMembers = useMemo<readonly SharedDomainHandoffMember[]>(
    () => members.map(m => ({
      chatId: m.chatId,
      name: m.name,
      busy: m.chat.inFlight !== undefined || optimisticPending.has(m.chatId),
    })),
    [members, optimisticPending],
  )
  const busyChatIds = useMemo(() => {
    const set = new Set<string>()
    for (const m of allRunningMembers) set.add(m.chatId)
    for (const chatId of optimisticPending.keys()) set.add(chatId)
    return set
  }, [allRunningMembers, optimisticPending])

  const handleApprovePendingHandoff = useCallback(async (
    handoff: PanelGroupHandoff,
    options?: { readonly manualOverride?: boolean; readonly assistOnly?: boolean },
  ) => {
    if (onApproveHandoff === undefined) return
    const targetName = members.find(m => m.chatId === handoff.targetChatId)?.name ?? handoff.targetName
    try {
      const res = await onApproveHandoff(activeGroup.id, {
        handoffId: handoff.handoffId,
        targetChatId: handoff.targetChatId,
        ...(handoff.sourceReplySeq === undefined ? {} : { sourceReplySeq: handoff.sourceReplySeq }),
        ...(options?.assistOnly === true || handoff.taskId === undefined ? {} : { taskId: handoff.taskId }),
        ...(options?.manualOverride === true ? { manualOverride: true } : {}),
        ...(options?.assistOnly === true ? { assistOnly: true } : {}),
      })
      if (res.noOp !== true && !res.alreadyApproved) {
        setOptimisticPending(prev => {
          const next = new Map(prev)
          next.set(handoff.targetChatId, {
            startedAt: Date.now(),
            baselineReplies: replyCountByChat.get(handoff.targetChatId) ?? 0,
            handoffFromName: handoff.fromName,
          })
          return next
        })
      }
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      throw new Error(mapHandoffError(error, targetName, t))
    }
  }, [activeGroup.id, members, onApproveHandoff, onRefreshGroup, replyCountByChat, source, t])

  const handleIgnorePendingHandoff = useCallback(async (handoffId: string) => {
    if (onIgnoreHandoff === undefined) return
    try {
      await onIgnoreHandoff(activeGroup.id, handoffId)
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      throw new Error(mapHandoffError(error, undefined, t))
    }
  }, [activeGroup.id, onIgnoreHandoff, onRefreshGroup, source, t])

  const handleDismissAttention = useCallback(async (noticeIds?: readonly string[]) => {
    if (onDismissAttention === undefined) return
    await onDismissAttention(activeGroup.id, noticeIds)
    void source.refresh()
    void source.domain?.refresh()
    onRefreshGroup?.()
  }, [activeGroup.id, onDismissAttention, onRefreshGroup, source])

  const pendingUserAsks = useMemo(
    () => (domainSnapshot.userAsks ?? snapshot.userAsks ?? []).filter(a => a.state === 'pending'),
    [domainSnapshot.userAsks, snapshot.userAsks],
  )
  const focusedPendingAsks = useMemo(
    () => (focusedMember === undefined ? [] : pendingUserAsks.filter(a => a.fromChatId === focusedMember.chatId)),
    [focusedMember, pendingUserAsks],
  )
  const handleFocusReplyUserAsk = useCallback((ask: PanelGroupUserAsk) => {
    setReplyingAsk(ask)
    if (focusedMember === undefined) {
      const m = members.find(item => item.chatId === ask.fromChatId)
      handleQuickReply(m?.botId, ask.fromChatId, ask.fromName)
      return
    }
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }, [focusedMember, handleQuickReply, members])
  const handleReplyUserAsk = useCallback(async (
    askId: string,
    text: string,
    chosenOption?: string,
    viaFocus?: boolean,
  ) => {
    if (onReplyUserAsk === undefined) return
    setFocusAskBusy(prev => new Set(prev).add(askId))
    try {
      await onReplyUserAsk(askId, text, chosenOption, viaFocus)
      setReplyingAsk(prev => (prev?.askId === askId ? undefined : prev))
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } finally {
      setFocusAskBusy(prev => {
        if (!prev.has(askId)) return prev
        const next = new Set(prev)
        next.delete(askId)
        return next
      })
    }
  }, [onRefreshGroup, onReplyUserAsk, source])
  const handleDismissUserAsk = useCallback(async (askId: string) => {
    if (onDismissUserAsk === undefined) return
    setFocusAskBusy(prev => new Set(prev).add(askId))
    try {
      await onDismissUserAsk(askId)
      setReplyingAsk(prev => (prev?.askId === askId ? undefined : prev))
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } finally {
      setFocusAskBusy(prev => {
        if (!prev.has(askId)) return prev
        const next = new Set(prev)
        next.delete(askId)
        return next
      })
    }
  }, [onDismissUserAsk, onRefreshGroup, source])

  const handleWakeTaskMember = useCallback(async (task: import('./face.ts').PanelGroupTask, targetChatId: string) => {
    if (onWakeTaskMember === undefined) return
    const targetName = members.find(m => m.chatId === targetChatId)?.name
    try {
      await onWakeTaskMember(activeGroup.id, task.id, targetChatId)
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      throw new Error(mapHandoffError(error, targetName, t))
    }
  }, [activeGroup.id, members, onRefreshGroup, onWakeTaskMember, source, t])

  const handlePurgeTask = useMemo(() => {
    const purge = source.purgeTask
    if (purge === undefined) return undefined
    return async (taskId: string) => {
      await purge(taskId)
      onRefreshGroup?.()
    }
  }, [onRefreshGroup, source.purgeTask])

  const handleApproveTaskHandoff = useCallback(async (task: import('./face.ts').PanelGroupTask, targetChatId: string) => {
    if (onApproveHandoff === undefined) return
    const targetName = members.find(m => m.chatId === targetChatId)?.name
    try {
      await onApproveHandoff(activeGroup.id, { targetChatId, taskId: task.id })
      setLocalApprovedTaskKeys(prev => new Set(prev).add(`${task.id}:${targetChatId}`))
      setOptimisticPending(prev => {
        const next = new Map(prev)
        next.set(targetChatId, {
          startedAt: Date.now(),
          baselineReplies: replyCountByChat.get(targetChatId) ?? 0,
          handoffFromName: task.updatedBy.name,
        })
        return next
      })
      void source.refresh()
      void source.domain?.refresh()
      onRefreshGroup?.()
    } catch (error: unknown) {
      throw new Error(mapHandoffError(error, targetName, t))
    }
  }, [activeGroup.id, members, onApproveHandoff, onRefreshGroup, replyCountByChat, source, t])

  const isTaskHandoffApproved = useCallback((task: import('./face.ts').PanelGroupTask): boolean => {
    if (task.assigneeChatId === undefined) return false
    return approvedTaskKeys.has(`${task.id}:${task.assigneeChatId}`)
  }, [approvedTaskKeys])

  // D116 + D113 A5: Group authoritative host-projected handoffs by `sourceReplySeq` (zero regex per render!).
  const handoffTracesByReplySeq = useMemo<ReadonlyMap<number, readonly PanelGroupHandoff[]>>(() => {
    const map = new Map<number, PanelGroupHandoff[]>()
    for (const h of projectedHandoffs) {
      if (h.sourceReplySeq === undefined) continue
      const list = map.get(h.sourceReplySeq)
      if (list === undefined) map.set(h.sourceReplySeq, [h])
      else list.push(h)
    }
    return map
  }, [projectedHandoffs])

  const handleSelectHandoffTrace = useCallback((handoff: PanelGroupHandoff) => {
    if (handoff.state === 'pending') {
      setDomainHighlight({ kind: 'handoff', id: handoff.handoffId, nonce: Date.now() })
      return
    }
    if (handoff.state === 'approved') {
      if (handoff.outcomeReplySeq !== undefined) {
        const idx = flowItems.findIndex(item => item.kind === 'reply' && item.entry.seq === handoff.outcomeReplySeq)
        if (idx >= 0) {
          roomVirtualizerRef.current?.scrollToIndex(idx, { align: 'center' })
          const targetKey = flowItems[idx]?.key
          if (targetKey !== undefined) setFlashKey(targetKey)
          return
        }
      }
      if (onFocusChat !== undefined) onFocusChat(handoff.targetChatId)
      else onOpenChat(handoff.targetChatId)
    }
  }, [flowItems, onFocusChat, onOpenChat])

  const renderFlowItem = useCallback((index: number): ReactNode => {
    const item = flowItems[index]
    if (item === undefined) return null
    if (item.kind === 'post') {
      const key = item.key
      return (
        <div className={flashKey === key ? 'acp-turn-locate-flash' : undefined} data-room-flash-highlight={flashKey === key ? '' : undefined}>
          <GroupUserPostCard
            groupId={activeGroup.id}
            entry={item.entry}
            now={now}
            focusMode={focusedMember !== undefined}
            justSent={item.entry.seq === justSentPostSeq}
            pending={item.entry.seq < 0}
            onPinGroupRule={onPinGroupRule}
            onReadImage={onReadImage}
            onPreviewAttachment={onPreviewAttachment}
            onOpenLightbox={openLightbox}
            t={t}
          />
        </div>
      )
    }
    if (item.kind === 'system') {
      const noticeText = formatRoomSystemNoticeText(t, item.entry)
      return (
        <div
          style={{
            ...READING_COLUMN_STYLE,
            fontSize: FONT_SIZE_MICRO,
            lineHeight: '20px',
            color: 'var(--dsw-alias-label-tertiary)',
            textAlign: 'center',
            padding: '2px 8px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={noticeText}
          data-room-system-notice={item.entry.event}
          data-room-system-chat={item.entry.chatId}
        >
          {noticeText}
        </div>
      )
    }
    if (item.kind === 'direct-cluster') {
      const timePart = item.running
        ? t('roomDirectClusterRunning')
        : t('roomDirectClusterLastAt', { time: formatTurnTime(t, { at: item.lastAt }, now) })
      return (
        <button
          type="button"
          style={styles.directClusterRow}
          data-room-direct-cluster={item.chatId}
          data-direct-turn-count={item.turnCount}
          aria-expanded={item.expanded === true ? 'true' : 'false'}
          title={t('roomDirectClusterOpenTitle', { name: item.name })}
          onClick={() => {
            setExpandedDirectClusters(prev => {
              const next = new Set(prev)
              if (next.has(item.key)) next.delete(item.key)
              else next.add(item.key)
              return next
            })
          }}
        >
          <BotAvatar
            botId={item.botId}
            chatId={item.chatId}
            name={item.name}
            avatar={item.avatar}
            size={18}
            badge={item.running ? 'running' : 'idle'}
            still
          />
          <span style={styles.directClusterText}>
            {t('roomDirectClusterText', { name: item.name, count: item.turnCount })}
          </span>
          <MetaDot style={META_DOT_COMPACT_STYLE} />
          <span style={styles.directClusterMeta}>{timePart}</span>
          <span style={styles.directClusterChevron} aria-hidden="true">{item.expanded === true ? '▾' : '▸'}</span>
        </button>
      )
    }
    if (item.kind === 'reply') {
      const entry = item.entry
      const key = item.key
      const isExpanded = expandedKey === key
      const member = membersByChatId.get(entry.chatId)
      const handoffTraces = handoffTracesByReplySeq.get(entry.seq)
      return (
        <GroupReplyCard
          cardKey={key}
          handoffFromName={item.handoffFromName}
          steeredPosts={item.steeredPosts}
          entry={entry}
          groupDefaultCwd={activeGroup.defaultCwd}
          avatar={member?.avatar}
          focusMode={focusedMember !== undefined}
          now={now}
          expanded={isExpanded}
          flashHighlight={flashKey === key}
          defaultExpandProcess={isExpanded && expandedState?.openProcess === true}
          memberInFlight={busyChatIds.has(entry.chatId)}
          authorDeleted={!chatsById.has(entry.chatId)}
          supersededByRetry={(entry.stopReason === 'error' || isBackendFaultReply(entry)) && entry.inReplyToSeq > 0 && succeededReplyKeys.has(`${entry.inReplyToSeq}:${entry.chatId}`)}
          compacted={compactedReplySeqs.has(entry.seq)}
          showFreshSessionTrace={freshTraceReplySeqs.has(entry.seq)}
          mentionCandidates={mentionCandidates}
          resettingSession={resettingChats.has(entry.chatId)}
          onResetSession={onResetSession === undefined ? undefined : handleResetSession}
          backendDisplay={chatsById.get(entry.chatId)?.backendDisplay}
          handoffTraces={handoffTraces}
          busyChatIds={busyChatIds}
          onSelectHandoffTrace={handleSelectHandoffTrace}
          onManualApproveHandoff={onApproveHandoff === undefined ? undefined : h => { void handleApprovePendingHandoff(h, { manualOverride: true }).catch(err => { setPostError(err instanceof Error ? err.message : t('roomHandoffErrorGeneric')) }) }}
          onIgnoreHandoffTrace={onIgnoreHandoff === undefined ? undefined : id => { void handleIgnorePendingHandoff(id).catch(err => { setPostError(err instanceof Error ? err.message : t('roomHandoffErrorGeneric')) }) }}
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
      const key = item.key
      const monotonicStartedAt = effectiveStartByChat.get(member.chatId) ?? startedAt
      return (
        <article
          className={flashKey === key ? 'acp-turn-row acp-turn-locate-flash' : 'acp-turn-row'}
          style={styles.replyRow}
          data-room-card-key={key}
          data-room-connecting={member.chatId}
          data-room-flash-highlight={flashKey === key ? '' : undefined}
        >
          <ConversationTurnHeader
            alwaysShowActions={false}
            lead={(
              <>
                <BotAvatar
                  botId={member.botId}
                  chatId={member.chatId}
                  name={member.name}
                  avatar={member.avatar}
                  size={20}
                  badge="running"
                  still={!tabVisible}
                />
                <span style={styles.replyAuthor} title={member.name}>{member.name}</span>
                {item.handoffFromName !== undefined ? (
                  <Tag tone="info"><span data-room-handoff-from={item.handoffFromName}>{t('roomHandoffFromBadge', { name: item.handoffFromName })}</span></Tag>
                ) : null}
                {activeGroup.defaultCwd === undefined
                  || member.cwd.trim().replace(/\/+$/, '') !== activeGroup.defaultCwd.trim().replace(/\/+$/, '') ? (
                  <>
                    <MetaDot style={META_DOT_COMPACT_STYLE} />
                    <span style={styles.replyCwd} title={member.cwd}>
                      {shortRepoName(member.cwd)}
                    </span>
                  </>
                ) : null}
              </>
            )}
            processLabel={(
              <span style={styles.replyStatus}>
                <span>{t('roomConnectingShort')}</span>
                <MetaDot style={META_DOT_INLINE_STYLE} />
                <LiveElapsed startedAt={monotonicStartedAt} now={now} t={t} label="bare" />
              </span>
            )}
            processExpanded={false}
            t={t}
          />
          <div style={styles.liveSummaryRow} data-room-connecting-summary="" data-room-reading-col="">
            <span style={styles.liveSummaryInner}>
              <TextShimmer active={tabVisible}>{formatConnectingCopy(member, now, t)}</TextShimmer>
            </span>
          </div>
        </article>
      )
    }
    const { member } = item
    const key = item.key
    const monotonicStartedAt = effectiveStartByChat.get(member.chatId) ?? member.chat.inFlight?.startedAt ?? now
    return (
      <GroupRunningMemberCard
        cardKey={key}
        handoffFromName={item.handoffFromName}
        steeredPosts={item.steeredPosts}
        member={member}
        groupDefaultCwd={activeGroup.defaultCwd}
        effectiveStartedAt={monotonicStartedAt}
        now={now}
        tabVisible={tabVisible}
        expanded={expandedKey === key}
        allowBreath={breathingRunningChatIds.has(member.chatId)}
        focusMode={focusedMember !== undefined}
        flashHighlight={flashKey === key}
        stopping={stoppingChats.has(member.chatId)}
        onToggleExpand={toggleExpanded}
        onOpenChat={onOpenChat}
        onScrollToTop={scrollFocusToTop}
        onQuickReply={handleQuickReply}
        onStopMember={onStopMember === undefined ? undefined : handleStopMember}
        onLiveActivity={focusedMember !== undefined ? handleFocusLiveActivity : undefined}
        onRunningInViewChange={handleRunningInViewChange}
        mentionCandidates={mentionCandidates}
        follow={tabVisible ? followTurn : undefined}
        t={t}
      />
    )
  }, [activeGroup.defaultCwd, activeGroup.id, breathingRunningChatIds, busyChatIds, chatsById, compactedReplySeqs, effectiveStartByChat, expandedKey, expandedState?.openProcess, flashKey, flowItems, focusedMember, followTurn, freshTraceReplySeqs, handleApprovePendingHandoff, handleFocusLiveActivity, handleIgnorePendingHandoff, handleQuickReply, handleResetSession, handleRetryReply, handleRunningInViewChange, handleSelectDomainActivity, handleSelectHandoffTrace, handleStopMember, handoffTracesByReplySeq, justSentPostSeq, membersByChatId, mentionCandidates, now, onApproveHandoff, onFocusChat, onIgnoreHandoff, onOpenChat, onOpenWorkspacePath, onPinGroupRule, onPreviewFile, onReadImage, onResetSession, onRetryReply, onStopMember, openLightbox, resettingChats, scrollFocusToTop, sourceFor, stoppingChats, succeededReplyKeys, t, tabVisible, toggleExpanded])

  const effectiveCompactDomain = rightPaneCompact ?? compactDomain
  const measureRightPaneWidth = useCallback((): number => {
    // D196 L1: Use resolved explicit width directly when already set; only measure rendered box for responsive CSS defaults.
    if (rightPaneWidth !== undefined) return rightPaneWidth
    const panelEl = rootRef.current?.querySelector<HTMLElement>('[data-shared-domain-panel]')
    const measured = panelEl?.getBoundingClientRect().width ?? 0
    if (measured > 0) return Math.round(measured)
    return effectiveCompactDomain ? RIGHT_PANE_DEFAULT_COMPACT_WIDTH : 320
  }, [effectiveCompactDomain, rightPaneWidth])

  if (snapshot.status === 'gone') {
    return (
      <section style={{ ...styles.root, position: 'relative' }} aria-label={group.name} data-group-room={group.id} data-group-room-gone="">
        <div
          style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 44 }}
          data-window-drag=""
          aria-hidden="true"
        />
        <div style={styles.centered}>
          <p style={styles.centeredTitle}>{t('roomGoneTitle')}</p>
          <p style={styles.centeredBody}>{t('roomGoneBody')}</p>
        </div>
      </section>
    )
  }

  const hasUploadingAttachment = stagedImages.some(img => img.uploading) || stagedFiles.some(f => f.uploading)
  const hasReadyImage = stagedImages.some(img => img.uploaded !== undefined)
  const hasReadyFile = stagedFiles.some(f => f.uploaded !== undefined)
  const canSubmit = !submitting && !hasUploadingAttachment && (draft.trim() !== '' || hasReadyImage || hasReadyFile)
  const composerPlaceholder = focusedMember !== undefined
    ? t('roomFocusDirectPlaceholder', { name: focusedMember.name })
    : t('roomComposerPlaceholder')
  const hasDomain = source.domain !== undefined
  const activeTargetMember = focusedMember ?? detectedMentions[0] ?? implicitMember ?? hostMember
  const focusModelSummary = focusedMember === undefined
    ? ''
    : [focusedMember.model, focusedMember.effort].filter((v): v is string => v !== undefined && v.trim() !== '').join(' / ')
  const focusBotInfo = useMemo<SharedDomainFocusBotInfo | undefined>(() => {
    if (focusedMember === undefined) return undefined
    return {
      chatId: focusedMember.chatId,
      ...(focusedMember.botId === undefined ? {} : { botId: focusedMember.botId }),
      name: focusedMember.name,
      ...(focusedMember.avatar === undefined ? {} : { avatar: focusedMember.avatar }),
      memory: focusMemoryState.content,
      memoryLoading: focusMemoryState.loading,
    }
  }, [focusMemoryState.content, focusMemoryState.loading, focusedMember])

  const locateUnreadMemberReply = useCallback((chatId: string): boolean => {
    const info = latestReplyByMember.get(chatId)
    if (info === undefined) return false
    setLocatePausedFollow(true)
    locateFlowIndex(info.flowIndex)
    scheduleVisibleMemberSync()
    return true
  }, [latestReplyByMember, locateFlowIndex, scheduleVisibleMemberSync])

  const handleSelectRoomMenuMember = useCallback(
    (picked: GroupMemberMenuItem) => {
      if (picked.hasUnread === true && locateUnreadMemberReply(picked.chatId)) return
      onOpenChat(picked.chatId)
    },
    [locateUnreadMemberReply, onOpenChat],
  )
  const handleMentionRoomMenuMember = useCallback(
    (picked: GroupMemberMenuItem) => { handleQuickReply(picked.botId, picked.chatId, picked.name) },
    [handleQuickReply],
  )
  const memberStripRef = useRef<HTMLDivElement>(null)
  const [memberStripWidth, setMemberStripWidth] = useState(0)
  const memberChipWidthsRef = useRef<Map<string, number>>(new Map())

  useLayoutEffect(() => {
    const el = memberStripRef.current
    if (el === null) return
    const measure = () => {
      const w = el.clientWidth || Math.round(el.getBoundingClientRect().width)
      setMemberStripWidth(prev => (prev === w ? prev : w))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [activeGroup.id, focusedMember?.chatId, members.length])

  const orderedHeaderMembers = useMemo(
    () => orderRoomHeaderMembers(
      members,
      m => m.chat.inFlight !== undefined || optimisticPending.has(m.chatId),
      m => unreadMemberChatIds.has(m.chatId),
    ),
    [members, optimisticPending, unreadMemberChatIds],
  )
  const visibleHeaderMemberCount = useMemo(() => {
    const normalizeDir = (p: string | undefined): string => (p ?? '').trim().replace(/\/+$/, '')
    const groupDir = normalizeDir(activeGroup.defaultCwd)
    const widths = orderedHeaderMembers.map(m => {
      const cached = memberChipWidthsRef.current.get(m.chatId)
      if (cached !== undefined && cached > 0) return cached
      const hasDiff = groupDir !== '' && normalizeDir(m.cwd) !== groupDir
      return estimateMemberChipWidth(m.name, hasDiff)
    })
    return computeVisibleMemberCount(memberStripWidth, widths, 78, 6)
  }, [activeGroup.defaultCwd, memberStripWidth, orderedHeaderMembers])
  const visibleHeaderMembers = useMemo(
    () => orderedHeaderMembers.slice(0, visibleHeaderMemberCount),
    [orderedHeaderMembers, visibleHeaderMemberCount],
  )
  const overflowHeaderCount = Math.max(0, orderedHeaderMembers.length - visibleHeaderMembers.length)
  const handleSelectFocusMenuMember = useCallback(
    (picked: GroupMemberMenuItem) => {
      if (picked.chatId === focusedMember?.chatId) return
      if (onFocusChat !== undefined) onFocusChat(picked.chatId)
      else onOpenChat(picked.chatId)
    },
    [focusedMember?.chatId, onFocusChat, onOpenChat],
  )

  const roomMenuItems = useMemo<readonly GroupMemberMenuItem[]>(
    () => members.map(m => {
      const isRunning = m.chat.inFlight !== undefined || optimisticPending.has(m.chatId)
      const badge = avatarBadgeForMember(m.chat, optimisticPending.has(m.chatId), m.errorAcknowledged)
      return {
        chatId: m.chatId,
        botId: m.botId,
        name: m.name,
        avatar: m.avatar,
        cwd: m.cwd,
        running: isRunning,
        hasError: badge === 'error',
        hasUnread: !isRunning && unreadMemberChatIds.has(m.chatId),
        isHost: m.chatId === activeGroup.hostChatId,
      }
    }),
    [activeGroup.hostChatId, members, optimisticPending, unreadMemberChatIds],
  )
  const roomDuplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const m of members) {
      const key = m.name.trim().toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [k, n] of counts) if (n > 1) dups.add(k)
    return dups
  }, [members])

  return (
    <section
      ref={rootRef}
      style={styles.root}
      aria-label={focusedMember !== undefined ? `${activeGroup.name} / ${focusedMember.name}` : activeGroup.name}
      data-group-room={activeGroup.id}
      data-room-focus-bot={focusedMember?.chatId}
      data-detail-offscreen={!tabVisible ? '' : undefined}
    >
      <MarkdownCompactStyle />
      {focusedMember !== undefined ? (
        <header style={styles.headerBar} data-room-focus-header={focusedMember.chatId} data-window-drag="">
          <div style={styles.headerRow}>
            <div style={styles.focusHeaderBreadcrumb}>
              <Button
                size="sm"
                variant="ghost"
                style={{ ...GHOST_LINK_STYLE, padding: '0 6px', height: 26, flex: 'none' }}
                aria-label={t('roomFocusBackToGroup')}
                title={activeGroup.name}
                data-focus-back-to-group=""
                onClick={() => { onFocusChat?.(undefined) }}
              >
                {`← ${shortDisplayName(activeGroup.name)}`}
              </Button>
              <span style={styles.focusHeaderSep} aria-hidden="true">›</span>
              {members.length > 1 ? (
                <GroupMemberMenu
                  menuId={activeGroup.id}
                  source="focus-header"
                  members={roomMenuItems}
                  selectedChatId={focusedMember.chatId}
                  duplicateBotNames={roomDuplicateNames}
                  openOnHover={false}
                  triggerAriaLabel={t('roomFocusSwitchMemberAria')}
                  triggerTitle={focusedMember.name}
                  triggerStyle={styles.focusMemberSwitcherBtn}
                  triggerDataAttrs={FOCUS_SWITCHER_TRIGGER_DATA}
                  menuDataAttrs={FOCUS_SWITCHER_MENU_DATA}
                  triggerContent={(
                    <>
                      <BotAvatar
                        botId={focusedMember.botId}
                        chatId={focusedMember.chatId}
                        name={focusedMember.name}
                        avatar={focusedMember.avatar}
                        size={20}
                        badge={avatarBadgeForMember(focusedMember.chat, optimisticPending.has(focusedMember.chatId), focusedMember.errorAcknowledged)}
                        still
                      />
                      <h2 style={styles.heading} data-room-title="">{focusedMember.name}</h2>
                      {CHEVRON_DOWN_ICON}
                    </>
                  )}
                  onSelectMember={handleSelectFocusMenuMember}
                  t={t}
                />
              ) : (
                <>
                  <BotAvatar
                    botId={focusedMember.botId}
                    chatId={focusedMember.chatId}
                    name={focusedMember.name}
                    avatar={focusedMember.avatar}
                    size={20}
                    badge={avatarBadgeForMember(focusedMember.chat, optimisticPending.has(focusedMember.chatId), focusedMember.errorAcknowledged)}
                    still
                  />
                  <h2 style={styles.heading} title={focusedMember.name} data-room-title="">{focusedMember.name}</h2>
                </>
              )}
              {focusedPendingAsks.length > 0 ? (
                <span
                  data-focus-waiting-badge=""
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '1px 7px',
                    borderRadius: 999,
                    fontSize: FONT_SIZE_MICRO,
                    fontWeight: 600,
                    lineHeight: '16px',
                    color: 'var(--dsw-alias-state-warn-label)',
                    background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.14))',
                    flex: 'none',
                  }}
                >
                  {t('decisionUserAskBadge')}
                </span>
              ) : null}
              {settings !== undefined ? (
                <div ref={focusSettingsRef} style={{ position: 'relative', display: 'inline-flex', marginLeft: 4 }}>
                  <button
                    type="button"
                    style={styles.focusModelTrigger}
                    data-focus-model-trigger=""
                    aria-expanded={focusSettingsOpen}
                    aria-haspopup="dialog"
                    title={focusModelSummary || t('sessionSettings')}
                    onClick={() => { setFocusSettingsOpen(v => !v) }}
                  >
                    <span style={styles.focusModelTriggerText}>
                      {focusedMember.model ?? t('sessionSettings')}
                    </span>
                    {focusedMember.effort !== undefined && focusedMember.effort.trim() !== '' ? (
                      <>
                        <MetaDot style={META_DOT_COMPACT_STYLE} />
                        <span style={styles.focusModelTriggerEffort}>{focusedMember.effort}</span>
                      </>
                    ) : null}
                    {CHEVRON_DOWN_ICON}
                  </button>
                  {focusSettingsOpen ? (
                    <div style={styles.focusSettingsPopover} role="dialog" aria-label={t('sessionSettings')} data-focus-settings-popover="">
                      <ChatSettingsForm
                        key={`${focusedMember.chat.chatId}:${focusedMember.chat.active ? 'live' : 'released'}:${focusedMember.chat.remoteSessionId ?? ''}`}
                        chat={focusedMember.chat}
                        actions={settings}
                        t={t}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div style={styles.headerActions}>
              {/* D113 A6: Always render Focus header `⋯` menu so「回到顶部」is reachable even when idle. */}
              <Menu
                open={focusMoreOpen}
                onClose={() => { setFocusMoreOpen(false) }}
                align="end"
                items={[
                  { id: 'scroll-top', label: t('roomFocusScrollTop') },
                  ...(focusedMember.botId !== undefined && onOpenBotSettings !== undefined
                    ? [{ id: 'bot-settings', label: t('workbenchBotSettings') }]
                    : []),
                  ...legacyBotChats.map((legacy, idx) => ({
                    id: `legacy:${legacy.chatId}`,
                    label: legacyBotChats.length === 1
                      ? t('roomFocusLegacyHistoryMenu')
                      : `${t('roomFocusLegacyHistoryMenu')} #${idx + 1}`,
                  })),
                ]}
                onSelect={id => {
                  setFocusMoreOpen(false)
                  if (id === 'scroll-top') {
                    scrollFocusToTop()
                  } else if (id === 'bot-settings' && focusedMember.botId !== undefined) {
                    onOpenBotSettings?.(focusedMember.botId)
                  } else if (id.startsWith('legacy:')) {
                    setLegacyHistoryChatId(id.slice('legacy:'.length))
                  }
                }}
                anchor={(
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<IconEllipsisOutlineRegular size={14} />}
                    aria-label={t('workbenchBotSettings')}
                    title={t('workbenchBotSettings')}
                    data-focus-bot-more=""
                    onClick={() => { setFocusMoreOpen(v => !v) }}
                  />
                )}
              />
            </div>
          </div>
        </header>
      ) : (
      <header style={styles.headerBar} data-window-drag="">
        <div style={styles.headerRow}>
          <div style={styles.titleGroup}>
            <h2 style={styles.heading} title={activeGroup.name} data-room-title="">{activeGroup.name}</h2>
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
          <div
            ref={memberStripRef}
            style={styles.memberStrip}
            data-room-members=""
            data-window-drag-exclude=""
            data-room-members-overflow-count={overflowHeaderCount > 0 ? String(overflowHeaderCount) : undefined}
          >
            {visibleHeaderMembers.map(member => {
              const memberBadge = avatarBadgeForMember(member.chat, optimisticPending.has(member.chatId), member.errorAcknowledged)
              // D144: Individual top-bar member chips carry ZERO running dot/animation; avatar is just an avatar.
              const chipBadge = memberBadge === 'running' ? 'idle' : memberBadge
              const shortCwd = shortenDisplayPath(member.cwd)
              const normalizeDir = (p: string | undefined): string => (p ?? '').trim().replace(/\/+$/, '')
              const differsFromGroupCwd = activeGroup.defaultCwd !== undefined
                && normalizeDir(activeGroup.defaultCwd) !== ''
                && normalizeDir(member.cwd) !== normalizeDir(activeGroup.defaultCwd)
              const isUnreadMember = unreadMemberChatIds.has(member.chatId)
              const pillTitle = isUnreadMember
                ? t('roomMemberUnreadChipTitle', { name: member.name })
                : t('roomMemberOpenChatTitle', { name: member.name, cwd: shortCwd })
              return (
                <span
                  key={member.chatId}
                  ref={node => {
                    if (node !== null) {
                      const w = node.offsetWidth || Math.round(node.getBoundingClientRect().width)
                      if (w > 0) memberChipWidthsRef.current.set(member.chatId, w)
                    }
                  }}
                  style={styles.memberChipGroup}
                  data-room-member-group={member.chatId}
                >
                  <Pill
                    onClick={() => {
                      if (isUnreadMember && locateUnreadMemberReply(member.chatId)) return
                      onOpenChat(member.chatId)
                    }}
                    style={isUnreadMember ? ROOM_HEADER_MEMBER_PILL_UNREAD_STYLE : undefined}
                    title={pillTitle}
                    data-room-member-pill={member.chatId}
                    data-room-member-unread={isUnreadMember ? member.chatId : undefined}
                    data-room-member-action={isUnreadMember ? 'locate-unread' : 'open'}
                  >
                    <span style={styles.memberPillInner}>
                      <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                        <BotAvatar
                          botId={member.botId}
                          chatId={member.chatId}
                          name={member.name}
                          avatar={member.avatar}
                          size={18}
                          badge={chipBadge}
                          still
                        />
                      </span>
                      <span style={styles.memberPillName}>{member.name}</span>
                      {differsFromGroupCwd ? (
                        <>
                          <MetaDot style={META_DOT_COMPACT_STYLE} />
                          <span style={styles.memberPillCwd} data-room-member-cwd-diff={member.chatId}>
                            {shortRepoName(member.cwd)}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </Pill>
                  {member.chat.inFlight?.stuck === true ? (() => {
                    const silentMins = Math.max(
                      1,
                      Math.floor(Math.max(0, now - (member.chat.inFlight.lastActivityAt ?? member.chat.inFlight.startedAt)) / 60_000),
                    )
                    const stuckTitle = t('roomMemberStuckTitle', { name: member.name, mins: silentMins })
                    return (
                      <span
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        data-member-stuck={member.chatId}
                        title={stuckTitle}
                      >
                        <Tag tone="warning">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <span>{t('roomMemberStuckLabel')}</span>
                            <MetaDot style={META_DOT_COMPACT_STYLE} />
                            <span>{t('roomMemberStuckSilentMins', { mins: silentMins })}</span>
                          </span>
                        </Tag>
                        {onStopMember !== undefined ? (
                          <Button
                            size="sm"
                            variant="outline"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              height: 20,
                              padding: '0 6px',
                              borderRadius: 6,
                              fontSize: FONT_SIZE_MICRO,
                              fontWeight: 600,
                              color: 'var(--dsw-alias-state-warn-primary)',
                              background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.14))',
                              border: '1px solid var(--dsw-alias-state-warn-primary)',
                            }}
                            disabled={stoppingChats.has(member.chatId)}
                            aria-label={t('roomStopMemberAria', { name: member.name })}
                            title={stuckTitle}
                            data-member-stuck-stop={member.chatId}
                            data-room-stop-highlighted="true"
                            onClick={() => { handleStopMember(member.chatId) }}
                          >
                            {STOP_ICON}
                            <span>{t('roomMemberStuckStopAction')}</span>
                          </Button>
                        ) : null}
                      </span>
                    )
                  })() : null}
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
            {(() => {
              const runningMemberCount = roomMenuItems.reduce((acc, m) => acc + (m.running ? 1 : 0), 0)
              const unreadMemberCount = unreadMemberChatIds.size
              const triggerStyle = runningMemberCount > 0
                ? ROOM_HEADER_MEMBER_MENU_TRIGGER_RUNNING_STYLE
                : unreadMemberCount > 0
                  ? ROOM_HEADER_MEMBER_MENU_TRIGGER_UNREAD_STYLE
                  : ROOM_HEADER_MEMBER_MENU_TRIGGER_STYLE
              const triggerDataAttrs = runningMemberCount > 0
                ? { 'data-room-members-running': String(runningMemberCount) }
                : unreadMemberCount > 0
                  ? { 'data-room-members-unread': String(unreadMemberCount) }
                  : undefined
              return (
                <GroupMemberMenu
                  menuId={activeGroup.id}
                  source="room-header"
                  members={roomMenuItems}
                  duplicateBotNames={roomDuplicateNames}
                  triggerLabel={t('roomMemberStripMenuLabel', { count: members.length })}
                  triggerAriaLabel={t('railGroupMembersAria', { count: members.length })}
                  triggerTitle={t('railGroupMembersTitle', {
                    count: members.length,
                    names: members.map(m => m.name).join('、'),
                  })}
                  triggerStyle={triggerStyle}
                  triggerDataAttrs={triggerDataAttrs}
                  onSelectMember={handleSelectRoomMenuMember}
                  onMentionMember={handleMentionRoomMenuMember}
                  t={t}
                />
              )
            })()}
          </div>
        ) : null}
      </header>
      )}

      <div style={styles.roomBodySplit} data-room-body-split="">
          <div style={styles.roomMainCol} data-room-main-col="">
            {focusedMember !== undefined && focusedPendingAsks.length > 0 ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 16px',
                  borderBottom: '1px solid var(--dsw-alias-border-l4)',
                  background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.08))',
                  flex: 'none',
                }}
                data-focus-user-ask-list=""
              >
                {focusedPendingAsks.map(ask => {
                  const busy = focusAskBusy.has(ask.askId)
                  return (
                    <div
                      key={ask.askId}
                      data-focus-user-ask-banner={ask.askId}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--dsw-alias-border-l3)',
                        borderLeft: '2px solid var(--dsw-alias-state-warn-primary)',
                        background: 'var(--dsw-alias-surface-primary)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            flex: 'none',
                            fontSize: FONT_SIZE_MICRO,
                            fontWeight: 600,
                            lineHeight: '16px',
                            padding: '0 5px',
                            borderRadius: 4,
                            color: 'var(--dsw-alias-state-warn-label)',
                            background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.14))',
                          }}
                        >
                          {t('decisionUserAskBadge')}
                        </span>
                        <span style={{ fontSize: FONT_SIZE_SMALL, fontWeight: 500, color: 'var(--dsw-alias-label-primary)', minWidth: 0, flex: 1 }}>
                          {ask.question}
                        </span>
                      </div>
                      {ask.context !== undefined && ask.context.trim() !== '' ? (
                        <p style={{ margin: 0, fontSize: FONT_SIZE_MICRO, lineHeight: '16px', color: 'var(--dsw-alias-label-secondary)' }}>
                          {ask.context}
                        </p>
                      ) : null}
                      {ask.options !== undefined && ask.options.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {ask.options.map((opt, idx) => (
                            <Button
                              key={`${ask.askId}:focus-opt:${idx}`}
                              size="sm"
                              variant="outline"
                              disabled={busy || onReplyUserAsk === undefined}
                              data-user-ask-option={idx}
                              onClick={() => { void handleReplyUserAsk(ask.askId, opt, opt, true) }}
                            >
                              {opt}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Button
                          size="sm"
                          variant={ask.options !== undefined && ask.options.length > 0 ? 'outline' : 'primary'}
                          disabled={busy}
                          data-user-ask-reply={ask.askId}
                          onClick={() => { handleFocusReplyUserAsk(ask) }}
                        >
                          {busy ? t('userAskReplyingAction') : t('userAskReplyAction')}
                        </Button>
                        {onDismissUserAsk !== undefined ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            style={GHOST_LINK_STYLE}
                            data-user-ask-dismiss={ask.askId}
                            onClick={() => { void handleDismissUserAsk(ask.askId) }}
                          >
                            {t('userAskDismissAction')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : null}
            <div style={styles.scrollFrame} data-chat-following-tail={roomScroll.followingTail ? '' : undefined}>
              {expandedKey !== undefined && expandedHeaderPinned && expandedCardMeta !== undefined ? (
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
                      onClick={() => {
                        setCollapsePausedFollow(true)
                        setExpandedHeaderPinned(false)
                        setExpandedState(undefined)
                      }}
                    >
                      {t('roomCollapseFull')}
                    </Button>
                  </div>
                </div>
              ) : null}
              <div
                ref={roomScroll.scrollRef}
                className={railItems.length >= 2 ? 'acp-flow-scroll-rail' : undefined}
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
          ) : flowItems.length === 0 ? (
            focusedMember !== undefined ? (
              <div style={styles.centered} data-room-focus-empty="">
                <p style={styles.centeredBody}>{t('roomFocusDirectEmpty', { name: focusedMember.name })}</p>
              </div>
            ) : (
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
            )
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
              followBottom={roomScroll.followingTail && expandedKey === undefined && !collapsePausedFollow && !locatePausedFollow && !pendingLocate}
              jumpNonce={roomScroll.jumpNonce}
              resetKey={`${activeGroup.id}:${focusChatId ?? ''}`}
              tailSignal={`${flowItems.length}:${lastEntrySeq}:${focusedMember !== undefined ? focusLiveTick : 0}`}
              virtualizerRef={roomVirtualizerRef}
              dataAttributes={{ 'data-room-stream': '' }}
            />
          )}
              </div>
              <FlowTurnRail
                items={railItems}
                scrollRef={roomScroll.scrollRef}
                virtualizerRef={roomVirtualizerRef}
                onNavigate={locateFlowIndex}
                t={t}
              />
              <FloatingViewportCorner>
                {floatingRunningAnchor}
                <JumpToBottomButton
                  stacked
                  visible={!roomScroll.followingTail || locatePausedFollow || frozenNewReplies > 0}
                  badge={frozenNewReplies > 0 ? t('roomNewRepliesBadge', { count: frozenNewReplies }) : undefined}
                  onClick={scrollRoomToBottom}
                  t={t}
                />
              </FloatingViewportCorner>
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
                    title={member.backendDisplay !== undefined ? `${member.name} (${member.cwd}, ${member.backendDisplay})` : `${member.name} (${member.cwd})`}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                      <BotAvatar
                        botId={member.botId}
                        chatId={member.chatId}
                        name={member.name}
                        avatar={member.avatar}
                        size={18}
                        badge={avatarBadgeForMember(member.chat, optimisticPending.has(member.chatId), member.errorAcknowledged)}
                        still
                      />
                      <span style={styles.mentionOptionName}>@{member.name}</span>
                    </span>
                    <span style={styles.mentionOptionCwd} data-mention-option-cwd="">{shortenDisplayPath(member.cwd)}</span>
                  </button>
                )
              })
            )}
          </MenuSurface>
        ) : null}

        {postError !== undefined ? (
          <div style={styles.replyErrorRow} role="alert" data-room-post-error-wrap="">
            <WorkbenchErrorBanner
              error={postError}
              summaryDataAttr="data-room-post-error"
              inline
              action={postErrorNeedsSettings ? (
                <Button size="sm" variant="outline" data-room-error-open-settings="" onClick={onOpenGroupSettings}>
                  {t('roomGoToSettings')}
                </Button>
              ) : undefined}
              t={t}
            />
          </div>
        ) : null}
        {pendingRecovery !== undefined ? (
          <div style={styles.recoveryBar} role="alert" data-queued-recovery-bar="">
            <div style={styles.recoveryBarHead}>
              <span data-queued-recovery-notice="">{pendingRecovery.notice}</span>
            </div>
            {(() => {
              const merged = mergeQueuedItemsToDraft(pendingRecovery.items)
              const attachCount = merged.images.length + merged.files.length
              const previewText = merged.text.replace(/\s+/g, ' ').trim()
              const summary = previewText !== ''
                ? (attachCount > 0 ? `${previewText} (${t('roomQueueItemWithAttachments', { count: attachCount })})` : previewText)
                : t('roomQueueItemAttachmentOnly', { count: Math.max(1, attachCount) })
              return <p style={styles.recoveryBarPreview} title={merged.text}>{summary}</p>
            })()}
            <div style={styles.recoveryBarActions}>
              <Button size="sm" variant="primary" data-queued-recovery-merge="" onClick={handleMergeRecovery}>
                {t('roomQueueRecoveryMerge')}
              </Button>
              <Button size="sm" variant="outline" data-queued-recovery-replace="" onClick={handleReplaceRecovery}>
                {t('roomQueueRecoveryReplace')}
              </Button>
              <Button size="sm" variant="ghost" style={GHOST_LINK_STYLE} data-queued-recovery-dismiss="" onClick={handleDismissRecovery}>
                {t('roomQueueRecoveryDismiss')}
              </Button>
            </div>
          </div>
        ) : null}
        {statusNotice !== undefined ? <p role="status" style={styles.statusNotice} data-room-status-notice="">{statusNotice}</p> : null}
        {queuePreSendNotice !== undefined && postError === undefined ? (
          <p role="status" style={styles.statusNotice} data-room-queue-hint="">
            {queuePreSendNotice}
          </p>
        ) : null}
        {visibleQueuedSends.length > 0 ? (
          <div style={styles.queueBar} data-room-queue-bar="">
            <div style={styles.queueBarHead}>
              <span>{t('roomQueueBarLabel', { count: visibleQueuedSends.length })}</span>
            </div>
            {visibleQueuedSends.map(item => {
              const targetName = item.targetName ?? membersByChatId.get(item.chatId)?.name ?? 'Bot'
              const attachCount = (item.images?.length ?? 0) + (item.files?.length ?? 0)
              const cleanText = item.text.replace(/\s+/g, ' ').trim()
              const previewText = cleanText !== ''
                ? (attachCount > 0 ? `${cleanText} (${t('roomQueueItemWithAttachments', { count: attachCount })})` : cleanText)
                : t('roomQueueItemAttachmentOnly', { count: Math.max(1, attachCount) })
              const busy = queueBusyIds.has(item.id)
              const isQueuedHandoff = item.reason === 'handoff-target-busy' || item.fromHandoffId !== undefined
              return (
                <div
                  key={item.id}
                  style={styles.queueBarRow}
                  data-queue-item={item.id}
                  data-queue-chat-id={item.chatId}
                  data-queue-handoff={item.fromHandoffId}
                >
                  <span style={styles.queueBarTarget} data-queue-item-target={item.chatId}>
                    {t('roomQueueItemPending', { target: targetName })}
                  </span>
                  <span style={styles.queueBarPreview} title={cleanText || previewText}>
                    {previewText}
                  </span>
                  {onCancelQueued !== undefined ? (
                    <span style={styles.queueBarActions}>
                      {!isQueuedHandoff ? (
                        <button
                          type="button"
                          disabled={busy}
                          style={styles.queueBarActionBtn}
                          data-queue-edit={item.id}
                          onClick={() => { void handleEditQueued(item) }}
                        >
                          {t('roomQueueEdit')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy}
                        style={styles.queueBarActionBtn}
                        data-queue-cancel={item.id}
                        onClick={() => { void handleCancelQueued(item) }}
                      >
                        {t('roomQueueCancel')}
                      </button>
                    </span>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}

        <div
          style={{
            ...styles.composerBox,
            ...(draggingFiles ? { borderColor: 'var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-bg-layer-2)' } : {}),
            flexDirection: 'column',
            alignItems: 'stretch',
            gap: 6,
          }}
          data-room-composer-dropzone=""
          data-dragging={draggingFiles ? '' : undefined}
          onDragOver={e => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault()
              if (!attachButtonDisabled) setDraggingFiles(true)
            }
          }}
          onDragLeave={e => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
            setDraggingFiles(false)
          }}
          onDrop={e => {
            setDraggingFiles(false)
            if (e.dataTransfer.files.length > 0) {
              e.preventDefault()
              void handleAttachFiles(e.dataTransfer.files)
            }
          }}
        >
          {stagedImages.length > 0 || stagedFiles.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 2, alignItems: 'center' }} data-room-staged-images="">
              {stagedImages.map(img => (
                <div
                  key={img.id}
                  data-room-staged-image={img.id}
                  style={{
                    position: 'relative',
                    width: 48,
                    height: 48,
                    borderRadius: 6,
                    overflow: 'hidden',
                    border: '0.5px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    opacity: img.uploading ? 0.6 : 1,
                  }}
                >
                  {img.previewUrl !== '' ? (
                    <img
                      src={img.previewUrl}
                      alt={img.name}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : (
                    <span
                      title={img.name}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '100%',
                        height: '100%',
                        fontSize: FONT_SIZE_MICRO,
                        color: 'var(--dsw-alias-label-secondary)',
                        padding: '0 4px',
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {img.name}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={t('roomRemoveImageAria', { name: img.name })}
                    data-room-remove-staged-image={img.id}
                    onClick={() => { removeStagedImage(img.id) }}
                    style={{
                      position: 'absolute',
                      top: 2,
                      right: 2,
                      width: 16,
                      height: 16,
                      borderRadius: '50%',
                      border: 'none',
                      background: 'rgba(0, 0, 0, 0.65)',
                      color: '#fff',
                      fontSize: FONT_SIZE_MICRO,
                      lineHeight: '14px',
                      padding: 0,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
              {stagedFiles.map(file => (
                <div
                  key={file.id}
                  data-staged-file-chip={file.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: '0.5px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    fontSize: FONT_SIZE_MICRO,
                    color: 'var(--dsw-alias-label-primary)',
                    opacity: file.uploading ? 0.6 : 1,
                    maxWidth: 220,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={file.name}>{file.name}</span>
                  <span style={{ color: 'var(--dsw-alias-label-tertiary)', flex: 'none' }}>{formatRoomAttachmentBytes(file.size)}</span>
                  <button
                    type="button"
                    aria-label={t('roomRemoveImageAria', { name: file.name })}
                    data-room-remove-staged-file={file.id}
                    onClick={() => { removeStagedFile(file.id) }}
                    style={{ border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', padding: 0, fontSize: FONT_SIZE_MICRO, lineHeight: 1 }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {replyingAsk !== undefined ? (
            <div
              data-room-ask-quote={replyingAsk.askId}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '4px 8px',
                borderRadius: 6,
                borderLeft: '2px solid var(--dsw-alias-state-warn-primary)',
                background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.10))',
                fontSize: FONT_SIZE_MICRO,
                lineHeight: '16px',
                color: 'var(--dsw-alias-label-secondary)',
                marginBottom: 4,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>
                {t('userAskQuoteBanner', { name: replyingAsk.fromName, question: replyingAsk.question })}
              </span>
              <button
                type="button"
                aria-label={t('userAskQuoteDismissAria')}
                data-room-ask-quote-dismiss=""
                onClick={() => { setReplyingAsk(undefined) }}
                style={{ border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', padding: 0, fontSize: FONT_SIZE_MICRO, lineHeight: 1, flex: 'none' }}
              >
                ×
              </button>
            </div>
          ) : null}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, width: '100%', minWidth: 0 }}>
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
            onPaste={e => {
              const items = e.clipboardData?.items
              const imageFiles: File[] = []
              if (items !== undefined) {
                for (let i = 0; i < items.length; i += 1) {
                  const item = items[i]
                  if (item !== undefined && item.kind === 'file') {
                    const f = item.getAsFile()
                    if (f !== null) imageFiles.push(f)
                  }
                }
              }
              if (imageFiles.length === 0 && e.clipboardData?.files && e.clipboardData.files.length > 0) {
                imageFiles.push(...Array.from(e.clipboardData.files))
              }
              if (imageFiles.length > 0) {
                e.preventDefault()
                void handleAttachFiles(imageFiles)
              }
            }}
            onChange={e => {
              const nextVal = e.target.value
              const nextPos = e.target.selectionStart ?? nextVal.length
              setDraft(nextVal)
              setCursorPos(nextPos)
              if (mentionDismissedAt !== undefined) setMentionDismissedAt(undefined)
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
          <input
            ref={fileInputRef}
            type="file"
            accept={onUploadFile !== undefined ? undefined : 'image/png,image/jpeg,image/webp,image/gif'}
            multiple
            style={{ display: 'none' }}
            data-room-image-input=""
            onChange={e => {
              if (e.currentTarget.files !== null && e.currentTarget.files.length > 0) {
                void handleAttachFiles(e.currentTarget.files)
              }
              e.currentTarget.value = ''
            }}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={submitting || attachButtonDisabled}
            aria-label={attachButtonDisabled ? (imageDisabledReason ?? fileDisabledReason ?? t('roomAttachImageAria')) : (onUploadFile !== undefined ? t('roomFileAttachButtonLabel') : t('roomAttachImageAria'))}
            title={attachButtonDisabled ? (imageDisabledReason ?? fileDisabledReason ?? t('roomAttachImageAria')) : (onUploadFile !== undefined ? t('roomFileAttachButtonLabel') : t('roomAttachImageAria'))}
            data-room-attach-image=""
            data-image-disabled-reason={imageDisabledReason}
            style={{ ...GHOST_LINK_STYLE, padding: '0 6px', height: 28, flex: 'none' }}
            onClick={() => {
              if (attachButtonDisabled) {
                setPostError(imageDisabledReason ?? fileDisabledReason ?? t('roomFileUnsupportedByBackend'))
                return
              }
              fileInputRef.current?.click()
            }}
          >
            📎
          </Button>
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
        </div>

        {/* D100 R3-1/R3-3 + D105: Composer dock holds ReplyPicker + compact ContextMeter ring (DSH InputBar aligned). */}
        <div style={styles.composerToolbar} data-composer-dock="">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
          {focusedMember !== undefined ? (
            <span
              style={{ ...styles.replyPickerTrigger, cursor: 'default', opacity: 0.9 }}
              title={replyPickerInfo.title}
              data-room-reply-picker=""
              data-room-reply-target={focusedMember.chatId}
              data-room-reply-reason="focus-direct"
            >
              <span style={styles.replyPickerLabel} data-room-reply-picker-label="">{replyPickerInfo.label}</span>
            </span>
          ) : (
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
          )}
          {imageDisabledReason !== undefined ? (
            <span
              style={{
                fontSize: FONT_SIZE_MICRO,
                color: 'var(--dsw-alias-text-tertiary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              title={imageDisabledReason}
              data-room-image-disabled-hint=""
            >
              {imageDisabledReason}
            </span>
          ) : null}
          </div>
          <GroupContextUsageControl
            groupId={activeGroup.id}
            members={members}
            activeTargetMember={activeTargetMember}
            focusedChatId={focusedMember?.chatId}
            fallbackUsageByChat={latestReplyUsageByChat}
            lastCompactedAtByChat={lastCompactedAtByChat}
            onReadGroupQuota={onReadGroupQuota}
            now={now}
            t={t}
          />
        </div>
      </div>
          </div>
        {hasDomain && source.domain !== undefined ? (
          <>
            {onRightPaneResizeMove !== undefined && onRightPaneResizeEnd !== undefined && onRightPaneResizeStep !== undefined && onRightPaneResizeReset !== undefined ? (
              <PaneResizeHandle
                side="right"
                label={t('paneResizeRightLabel')}
                valueNow={rightPaneWidth}
                valueMin={RIGHT_PANE_MIN}
                valueMax={rightPaneMaxWidth ?? RIGHT_PANE_MAX}
                onDragStart={measureRightPaneWidth}
                onDragMove={onRightPaneResizeMove}
                onDragEnd={onRightPaneResizeEnd}
                onStep={deltaPx => { onRightPaneResizeStep(measureRightPaneWidth(), deltaPx) }}
                onReset={onRightPaneResizeReset}
              />
            ) : null}
            <SharedDomainPanel
              domain={source.domain}
              wide
              compact={effectiveCompactDomain}
              width={rightPaneWidth}
            cwdByChatId={cwdByChatId}
            memberAvatars={memberAvatars}
            focusBot={focusBotInfo}
            highlighted={domainHighlight}
            decisionFocusNonce={decisionFocusNonce}
            handoffMembers={handoffMembers}
            isTaskHandoffApproved={isTaskHandoffApproved}
            onApproveTaskHandoff={onApproveHandoff === undefined ? undefined : handleApproveTaskHandoff}
            onApprovePendingHandoff={onApproveHandoff === undefined ? undefined : handleApprovePendingHandoff}
            onIgnorePendingHandoff={onIgnoreHandoff === undefined ? undefined : handleIgnorePendingHandoff}
            onDismissAttention={onDismissAttention === undefined ? undefined : handleDismissAttention}
            onReplyUserAsk={onReplyUserAsk === undefined ? undefined : (askId, text, chosenOption) => handleReplyUserAsk(askId, text, chosenOption, focusedMember !== undefined)}
            onFocusReplyUserAsk={handleFocusReplyUserAsk}
            onDismissUserAsk={onDismissUserAsk === undefined ? undefined : handleDismissUserAsk}
            onWakeTaskMember={onWakeTaskMember === undefined ? undefined : handleWakeTaskMember}
            groupDefaultMode={activeGroup.handoffDefaultMode}
            groupPolicies={activeGroup.handoffPolicies}
            groupRules={activeGroup.groupRules}
            groupDefaultCwd={activeGroup.defaultCwd}
            onOpenGroupSettings={onOpenGroupSettings}
            memberBotIdByChatId={memberBotIdByChatId}
            onUpdateGroupPolicies={onUpdateGroupPolicies === undefined ? undefined : handleUpdateGroupPolicies}
            onClearBoard={source.clearBoard}
            onPurgeTask={handlePurgeTask}
            onJumpToPost={handleJumpToPost}
            onPreviewFile={onPreviewFile}
            onOpenWorkspacePath={onOpenWorkspacePath}
            t={t}
          />
          </>
        ) : null}
      </div>
      {lightboxImage !== undefined ? (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          labels={{ dialog: t('roomImageLightboxLabel'), close: t('dismiss') }}
          onClose={() => { setLightboxImage(undefined) }}
        />
      ) : null}
      {legacyHistoryChatId !== undefined && focusedMember !== undefined ? (
        <LegacyPreGroupHistoryModal
          open
          botName={focusedMember.name}
          chatId={legacyHistoryChatId}
          source={sourceFor(legacyHistoryChatId)}
          onClose={() => { setLegacyHistoryChatId(undefined) }}
          t={t}
        />
      ) : null}
    </section>
  )
}
