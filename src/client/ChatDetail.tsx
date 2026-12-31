/** ACP resource detail tab: fixed header, isolated scrollport, live-to-log handoff and grouped Markdown history (D18/D30/D46/D47/D49).
 * A turn that carries structured blocks (D58) renders them as an editor-style timeline — live from the frame's `blocks`, settled
 * from the full log entry, fetched when its row opens — and falls back to plain text for older hosts and records.
 * @module dsh-acp-resume/client/ChatDetail
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { IconChevronDownOutlineRegular, Button, ImageLightbox, Menu, Modal, Tag, type MenuEntry, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DetailMarkdown } from './detail-markdown.tsx'
import { AcpMarkdownLinks, type OpenWorkspacePathFn, type WorkbenchAttachmentPreviewTarget, type WorkbenchFilePreviewRequest } from './markdown-links.tsx'
import { isAuthFailure, type FailureKind } from '../failure-class.ts'
import {
  ConversationTurnHeader,
  ConversationUserRow,
  FloatingViewportCorner,
  FlowTurnRail,
  JumpToBottomButton,
  LoadOlderBar,
  READING_COLUMN_STYLE,
  UserPostAttachmentFileChip,
  useContinuousChatScroll,
  VirtualizedFlowList,
  type FlowTurnRailItem,
} from './conversation-flow.tsx'
import { DisclosureRow, FONT_SIZE_HEADING, FONT_SIZE_MICRO, FONT_SIZE_SECONDARY, FONT_SIZE_SMALL, GHOST_LINK_STYLE, IconStopFillRegular, IconThinkOutlineRegular, META_DOT_COMPACT_STYLE, META_DOT_INLINE_STYLE, MetaDot, SECONDARY_INLINE_TEXT_STYLE, SECONDARY_ROW_TEXT_STYLE, TextShimmer, MarkdownCompactStyle, cleanPreview, shortOwner, useClipboardCopy } from './panel-chrome.tsx'
import { formatPanelDuration, formatTurnTime, formatTurnTimeTitle } from './panel-time.ts'
import { shortenDisplayPath } from './path-display.ts'
import type { FollowTurn } from './live-source.ts'
import type { LiveFrame } from '../live-buffer.ts'
import { panelActionError, panelChatActionError } from './chats-source.ts'
import { WorkbenchErrorBanner } from './workbench-error.tsx'
import { PromoteChatModal } from './WorkbenchModals.tsx'
import { PanelFeatureGate } from './PanelFeatureGate.tsx'
import { parseChatAddress } from './chat-address.ts'
import { chatDraftKey, readComposerDraft, writeComposerDraft } from './draft-storage.ts'
import { ChatStateDot, chatDotState, LiveElapsed, shortChatId } from './ChatsPanel.tsx'
import { ChatSettings, ChatSettingsForm } from './ChatSettings.tsx'
import { TurnBlocks, omittedNotice, type ViewBlock } from './turn-blocks.tsx'
import { PlanPanel, UsageBar, planVisible, usageVisible } from './turn-status.tsx'
import type { TurnUsage } from '../turn-events.ts'
import type { ChatDetailInjected, ChatSettingsActions, DetailSnapshot, DetailSource, EventItem, FullEntry, PanelChat, PanelGroupPostFile, PanelGroupPostImage, PanelQueuedSend, RunningItem, TabInfoHook, TurnItem, UserPostItem } from './face.ts'
import {
  classifyQueuedBackups,
  mergeQueuedItemsToDraft,
  QUEUED_MERGE_SEPARATOR,
  readQueuedBackups,
  removeQueuedBackupById,
  removeQueuedBackupsByIds,
  removeQueuedBackupsForChat,
  toQueuedBackupEntry,
  upsertQueuedBackups,
  type QueuedItemPayload,
} from './queued-draft-backup.ts'
import { clearRestoredAttachments, rememberRestoredAttachments, useRestoredAttachmentsDraft } from './restored-attachments.ts'
import type { PanelCopyKey, PanelTranslate } from './locales.ts'

/** The detail body's props: the injected face plus the framework's tab-info hook and the locale seat. */
export type ChatDetailProps = ChatDetailInjected & {
  readonly useTabInfo: TabInfoHook
  readonly t: PanelTranslate
}

const styles = {
  // D79: match DSH main chat & right-sidebar dockkit surface (`bg-base`) in both light and dark themes.
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-base)' },

  // Fixed header above the scrollport: avoids sticky + padding top bleed and scroll-layer compositing conflicts (D49).
  headerBar: { flex: 'none', padding: '8px 14px 6px', background: 'var(--dsw-alias-bg-base)', borderBottom: '0.5px solid var(--dsw-alias-border-l2)' },
  headerBarCompact: { flex: 'none', minHeight: 48, padding: '8px 16px', background: 'var(--dsw-alias-bg-base)', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexDirection: 'column', justifyContent: 'center', boxSizing: 'border-box' },
  compactSettingsTrigger: {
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
    maxWidth: 196,
    overflow: 'hidden',
  },
  compactSettingsPopover: {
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
    zIndex: 20,
  },
  header: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  headerActions: { display: 'flex', alignItems: 'center', gap: 4, flex: 'none' },
  stopArmed: { color: 'var(--dsw-alias-state-error-primary)', borderColor: 'var(--dsw-alias-state-error-primary)' },
  identity: { flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 },
  heading: { minWidth: 0, margin: 0, fontSize: FONT_SIZE_HEADING, fontWeight: 600, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  headingInstance: { fontWeight: 400, color: 'var(--dsw-alias-label-secondary)' },
  inlineMeta: { display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, fontSize: FONT_SIZE_SMALL, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  // D76: meta row shares the secondary 13px tier and 2x2 dot separator with ChatSettings and process rows.
  meta: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    rowGap: 2,
    margin: '2px 0 0',
    ...SECONDARY_INLINE_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  metaItem: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  liveHead: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    ...SECONDARY_INLINE_TEXT_STYLE,
    color: 'var(--dsw-alias-label-secondary)',
  },
  liveWaitingRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    height: 'calc(24px + var(--dsh-content-font-delta, 0px))',
    ...SECONDARY_ROW_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  liveStatusNote: {
    margin: 0,
    ...SECONDARY_INLINE_TEXT_STYLE,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  // D103 (1.9.3 fix): In-flight turn status row uses dedicated secondary 13px/400 muted typography
  // (matching `liveWaitingRow` & DSH `ReasoningRow`), NEVER `ConversationTurnHeader`'s heading `lead` slot.
  liveStatusRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 24,
    minWidth: 0,
    ...SECONDARY_ROW_TEXT_STYLE,
    fontWeight: 400,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  liveStatusLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  liveStatusText: {
    ...SECONDARY_ROW_TEXT_STYLE,
    fontWeight: 400,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  liveStatusElapsed: {
    flex: 'none',
    ...SECONDARY_ROW_TEXT_STYLE,
    fontWeight: 400,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },

  // Dedicated isolated scrollport below the header: single vertical scrollport matching DSH `ChatView` (D49 / D101-D).
  bodyWrap: { flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' },
  scrollBody: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'clip', overscrollBehaviorY: 'none', isolation: 'isolate', display: 'flex', flexDirection: 'column', gap: 16, padding: '12px 16px 20px', boxSizing: 'border-box' },
  flowColumn: { ...READING_COLUMN_STYLE, display: 'flex', flexDirection: 'column', gap: 24 },
  turnBlock: { ...READING_COLUMN_STYLE, display: 'flex', flexDirection: 'column', gap: 8 },
  turnProcessBox: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2, minWidth: 0 },
  turnReplyBody: { minWidth: 0, overflowWrap: 'anywhere' },
  turnReplyFoldedWrap: { minWidth: 0, paddingTop: 2 },
  liveSection: { ...READING_COLUMN_STYLE, contain: 'layout paint', display: 'flex', flexDirection: 'column', gap: 12 },
  livePlan: { marginBottom: 6 },
  readOnlyUsageDock: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: '6px 16px',
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
  },

  error: { margin: 0, fontSize: FONT_SIZE_SMALL, color: 'var(--dsw-alias-state-error-primary)' },
  notice: { margin: 0, fontSize: FONT_SIZE_SECONDARY, color: 'var(--dsw-alias-label-secondary)' },
  empty: { margin: 0, fontSize: FONT_SIZE_SECONDARY, color: 'var(--dsw-alias-label-tertiary)' },
  subheading: { margin: 0, fontSize: FONT_SIZE_SECONDARY, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
  sectionCount: { fontSize: FONT_SIZE_SMALL, fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' },

  list: { display: 'flex', flexDirection: 'column', gap: 0, margin: 0, padding: 0, listStyle: 'none' },
  // D79 / D84: de-boxed continuous flow directly on `bg-base` (matching DSH `ChatView`), zero 3px left status rail.
  liveBody: { display: 'flex', flexDirection: 'column', gap: 8, padding: '2px 0', background: 'transparent' },
  eventRow: { ...READING_COLUMN_STYLE, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 2px', borderBottom: '0.5px solid var(--dsw-alias-border-l1)', background: 'transparent' },
  // DSH-aligned process disclosure row (1.3.1): 24px single line above the final answer, zero card chrome.
  processWrap: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
  processToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    height: 'calc(24px + var(--dsh-content-font-delta, 0px))',
    padding: 0,
    border: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    fontFamily: 'inherit',
    ...SECONDARY_ROW_TEXT_STYLE,
    textAlign: 'left',
    cursor: 'pointer',
  },
  processIcon: { flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16 },
  processLabel: { display: 'inline-flex', alignItems: 'center', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  line: { display: 'flex', alignItems: 'flex-start', gap: 6, minWidth: 0 },
  aside: { flex: 'none', fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-tertiary)' },
  asideRow: { margin: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-tertiary)' },

  diag: { margin: 0, padding: 8, borderRadius: 6, fontSize: FONT_SIZE_MICRO, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent)', color: 'var(--dsw-alias-state-error-primary)' },
  // DSH MessageItem.module.css `.turnErrorRow` & AssistantMarkdown.module.css `.stopped` (1.4.0).
  turnErrorRow: {
    display: 'grid',
    gridTemplateColumns: '10px minmax(0, 1fr) auto',
    gap: 8,
    alignItems: 'start',
    padding: '2px 0',
    ...SECONDARY_INLINE_TEXT_STYLE,
  },
  turnErrorDot: { marginTop: 5, display: 'inline-flex' },
  turnErrorCopy: { minWidth: 0, overflowWrap: 'anywhere' },
  turnErrorTitle: { marginRight: 6, color: 'var(--dsw-alias-state-error-primary)', fontWeight: 600 },
  turnWarnTitle: { marginRight: 6, color: 'var(--dsw-alias-state-warn-primary)', fontWeight: 600 },
  turnErrorMessage: { color: 'var(--dsw-alias-label-secondary)' },
  turnErrorCode: { color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))', fontSize: FONT_SIZE_MICRO },
  stoppedTag: {
    alignSelf: 'flex-start',
    display: 'inline-block',
    padding: '0 6px',
    borderRadius: 4,
    background: 'var(--dsw-alias-interactive-bg-hover)',
    color: 'var(--dsw-alias-label-tertiary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
  },

  eventText: { flex: 1, minWidth: 0, margin: 0, fontSize: FONT_SIZE_SMALL, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' },

  loadMoreWrap: { display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' },
  centered: { display: 'flex', flexDirection: 'column', gap: 8, padding: '32px 8px', textAlign: 'center', alignItems: 'center' },
  // D85: fixed bottom dock outside the single vertical scrollport (D49 zero sticky, D79 semantic tokens).
  composerDock: {
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '10px 16px 12px',
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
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
  composerErrorRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  composerBox: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: 8,
    padding: '8px 8px 8px 12px',
    borderRadius: 'var(--dsw-radius-panel, 14px)',
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-specific-input-major, var(--dsw-alias-bg-base))',
    boxShadow: 'var(--dsw-elevation-soft)',
  },
  composerBoxDisabled: {
    opacity: 0.72,
  },
  // Aligned 1:1 with DSH ui-conversation InputBar `.primary` (figma 34:10465): round info-fill circle + white upward arrow.
  composerSubmit: {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 28,
    height: 28,
    padding: 0,
    border: 'none',
    borderRadius: 999,
    background: 'var(--dsw-alias-button-info-fill, #3964FE)',
    color: 'var(--dsw-alias-label-on-color, #ffffff)',
    cursor: 'pointer',
  },
  composerSubmitDisabled: {
    opacity: 0.4,
    cursor: 'default',
  },
  composerInput: {
    flex: 1,
    minWidth: 0,
    resize: 'none',
    border: 'none',
    outline: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: '20px',
    padding: 0,
    minHeight: 40,
    maxHeight: 176,
    overflowY: 'auto',
  },
  composerHint: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  composerFooterRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  composerSyncToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
    userSelect: 'none',
  },
  composerSyncToggleActive: {
    color: 'var(--dsw-alias-label-secondary)',
  },
  composerSyncCheckbox: {
    margin: 0,
    width: 13,
    height: 13,
    accentColor: 'var(--dsw-alias-button-info-fill, #3964FE)',
    cursor: 'pointer',
  },
  companionNotice: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
} satisfies Record<string, CSSProperties>

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Severity bucket for summary counts in EarlierHistory: error for generic failure, warn for quota/upstream/non-completed/fresh-session. */
function turnSeverity(item: TurnItem): 'error' | 'warn' | undefined {
  if (item.stopReason === 'error') {
    return item.failureKind === 'quota' || item.failureKind === 'upstream-unavailable' ? 'warn' : 'error'
  }
  if (item.stopReason !== 'completed' || item.freshSession) return 'warn'
  return undefined
}

/** Static dot state for a settled turn header (1.3.1: matches RunningWorkspace dot continuity). */
function turnDotState(item: TurnItem): 'done' | 'error' | 'warning' {
  if (item.stopReason === 'error') {
    return item.failureKind === 'quota' || item.failureKind === 'upstream-unavailable' ? 'warning' : 'error'
  }
  return item.stopReason === 'completed' ? 'done' : 'warning'
}

/** Last path segment of a cwd (`/a/b/repo` → `repo`); the root stays `/`. */
export function cwdName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(part => part !== '')
  return parts.at(-1) ?? cwd
}

/** The stop reason's localized label and tag tone, for a turn that did not end `completed`. */
function stopTag(stopReason: string, failureKind?: FailureKind): { key: PanelCopyKey; tone: TagTone } | undefined {
  if (stopReason === 'error' && failureKind === 'quota') return { key: 'stopQuota', tone: 'warning' }
  if (stopReason === 'error' && failureKind === 'upstream-unavailable') return { key: 'stopUpstream', tone: 'warning' }
  switch (stopReason) {
    case 'aborted': return { key: 'stopAborted', tone: 'neutral' }
    case 'error': return { key: 'stopError', tone: 'danger' }
    case 'max-tokens': return { key: 'stopMaxTokens', tone: 'warning' }
    case 'refusal': return { key: 'stopRefusal', tone: 'warning' }
    default: return undefined
  }
}

/** The chat's display name: label, else first-turn title, else short id (as the list row). */
function chatName(chat: PanelChat | undefined, chatId: string): string {
  return chat?.label ?? chat?.title ?? shortChatId(chatId)
}

/**
 * The name's hover text: full chat id, the opening session's short id (when
 * recorded; tells apart two sessions' same-named chats, D20), cwd, full remote
 * session id, and state.
 */
function identityHint(t: PanelTranslate, chat: PanelChat | undefined, chatId: string): string {
  if (chat === undefined) return chatId
  const owner = shortOwner(chat.ownerSessionId)
  return [
    chatId,
    ...(owner === undefined ? [] : [t('owner', { id: owner })]),
    t('cwd', { cwd: chat.cwd }),
    t('remote', { id: chat.remoteSessionId }),
    chat.active ? t('active') : t('released'),
  ].join('\n')
}

type FullState = { readonly status: 'loading' } | { readonly status: 'ready'; readonly entry: FullEntry } | { readonly status: 'error'; readonly message: string }
type TextFrame = Extract<LiveFrame, { kind: 'snapshot' }>

interface LiveHandoff {
  readonly startedAt: number
  readonly frame?: TextFrame
  /** Tool call ids the user explicitly expanded while the turn was running (1.3.1). */
  readonly expandedTools?: ReadonlySet<string>
}

type NarrativeSegment =
  | { readonly kind: 'process'; readonly blocks: readonly ViewBlock[] }
  | { readonly kind: 'reply'; readonly blocks: readonly ViewBlock[] }

/**
 * Partition settled turn blocks into alternating narrative segments (1.4.0, matching DSH
 * `TurnProcessNodeView` + `foldedReplies: 'all'`):
 * - Every `text` / `steer` block stays in a `reply` segment that remains visible.
 * - Contiguous non-text blocks (`thought` / `tool` / `compaction` / `content`) form `process`
 *   segments revealed on demand when the turn's inline process toggle is expanded.
 */
function partitionTurnTimeline(blocks: readonly ViewBlock[]): readonly NarrativeSegment[] {
  const segments: NarrativeSegment[] = []
  let current: { kind: 'process' | 'reply'; blocks: ViewBlock[] } | undefined
  for (const block of blocks) {
    const kind: 'process' | 'reply' = block.kind === 'text' || block.kind === 'steer' ? 'reply' : 'process'
    if (current !== undefined && current.kind === kind) {
      current.blocks.push(block)
    } else {
      current = { kind, blocks: [block] }
      segments.push(current)
    }
  }
  return segments
}

/**
 * DSH `TurnErrorItem` / `TurnMaxTokensItem`-aligned inline turn failure row (1.4.0):
 * static status dot (`data-dot-still`, D56) + colored title + human reason + mono code.
 */
function TurnErrorRow({ item, t }: { readonly item: TurnItem; readonly t: PanelTranslate }): ReactNode {
  if (item.stopReason !== 'error' && item.stopReason !== 'max-tokens' && item.stopReason !== 'refusal') return null
  const isWarn = item.stopReason === 'max-tokens'
    || item.stopReason === 'refusal'
    || item.failureKind === 'quota'
    || item.failureKind === 'upstream-unavailable'
  const titleKey: PanelCopyKey = item.stopReason === 'max-tokens'
    ? 'turnMaxTokensTitle'
    : item.stopReason === 'refusal'
      ? 'turnRefusalTitle'
      : item.failureKind === 'quota'
        ? 'stopQuota'
        : item.failureKind === 'upstream-unavailable'
          ? 'stopUpstream'
          : 'turnErrorTitle'
  const rawMessage = item.diagnostic !== undefined && item.diagnostic.trim() !== ''
    ? cleanPreview(item.diagnostic, { maxLines: 2, maxChars: 240 })
    : item.stopReason === 'max-tokens'
      ? t('turnMaxTokensHint')
      : undefined
  const code = item.failureKind ?? item.stopReason
  return (
    <div style={styles.turnErrorRow} role="status" data-turn-error-row="" data-error-tone={isWarn ? 'warning' : 'error'}>
      <span style={styles.turnErrorDot}><ChatStateDot state={isWarn ? 'warning' : 'error'} still /></span>
      <div style={styles.turnErrorCopy}>
        <span style={isWarn ? styles.turnWarnTitle : styles.turnErrorTitle} data-turn-error-title="">{t(titleKey)}</span>
        {rawMessage !== undefined && <span style={styles.turnErrorMessage} data-turn-error-message="">{rawMessage}</span>}
      </div>
      <code style={styles.turnErrorCode} data-turn-error-code="">{code}</code>
    </div>
  )
}

interface ContinuousTurnRowProps {
  readonly chatId: string
  readonly item: TurnItem
  readonly now: number
  readonly full: FullState | undefined
  readonly processExpanded: boolean
  /** D105 Bot Full Session process-first mode: ungrouped process timeline + folded final reply. */
  readonly processFirst?: boolean
  readonly flashHighlight?: boolean
  readonly isLastTurn?: boolean
  /** Suppress rendering the turn's embedded user row when a standalone `user-post` already represents it (D135 D). */
  readonly suppressUserRow?: boolean
  readonly fallbackFrame?: TextFrame
  readonly initialOpenTools?: ReadonlySet<string>
  readonly cwd?: string
  readonly readChatImage?: (chatId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenLightbox?: (src: string, alt: string) => void
  readonly onToggleProcess: (item: TurnItem) => void
  readonly onLoadFull: (item: TurnItem) => void
  readonly t: PanelTranslate
}

/**
 * One settled turn in the continuous chronological conversation flow (D101-D Supplement 3 + D105):
 * 1. User message rendered via shared {@link ConversationUserRow} (right-aligned, no "You" header).
 * 2. Assistant turn rendered via shared {@link ConversationTurnHeader} (single-line status + inline `▸` process toggle):
 *    - In Bot Full Session (`processFirst: true`), process renders ungrouped (thoughts expanded in bounded viewport,
 *      tools directly visible) and the final reply folds into `回复（N 字）▸` until clicked.
 *    - In right-sidebar dispatched sessions (`processFirst: false`), answer stays visible and process folds until clicked.
 */
const ContinuousTurnRow = memo(function ContinuousTurnRow({
  chatId,
  item,
  now,
  full,
  processExpanded,
  processFirst = false,
  flashHighlight = false,
  isLastTurn = false,
  suppressUserRow = false,
  fallbackFrame,
  initialOpenTools,
  cwd,
  readChatImage,
  onPreviewAttachment,
  onOpenLightbox,
  onToggleProcess,
  onLoadFull,
  t,
}: ContinuousTurnRowProps): ReactNode {
  const [diagOpen, setDiagOpen] = useState(false)
  const processTriggerRef = useRef<HTMLButtonElement>(null)
  const fullEntry = full?.status === 'ready' && full.entry.kind === 'turn' ? full.entry : undefined
  const message = fullEntry?.message ?? item.message
  const output = fullEntry?.output ?? item.output
  const useFallback = fullEntry === undefined && fallbackFrame !== undefined
  const rawBlocks = fullEntry?.blocks !== undefined && fullEntry.blocks.length > 0
    ? fullEntry.blocks
    : useFallback && fallbackFrame.blocks !== undefined && fallbackFrame.blocks.length > 0
      ? fallbackFrame.blocks
      : undefined
  const plan = fullEntry?.plan ?? (useFallback ? fallbackFrame.plan : undefined)
  const blocksTruncated = fullEntry?.blocksTruncated === true || (useFallback && fallbackFrame.blocksTruncated === true)
  const notice = omittedNotice(blocksTruncated, fullEntry !== undefined ? fullEntry.blocksOmitted : useFallback ? fallbackFrame.blocksOmitted : undefined, t)
  const fallbackText = useFallback && rawBlocks === undefined && fallbackFrame.text !== '' ? fallbackFrame.text : undefined
  const replyText = output || fallbackText || ''
  const replyCharCount = Array.from(replyText.trim()).length

  const segments = useMemo(
    () => (rawBlocks === undefined ? undefined : partitionTurnTimeline(rawBlocks)),
    [rawBlocks],
  )
  const processBlocks = useMemo(() => {
    if (segments === undefined) return []
    const out: ViewBlock[] = []
    for (const seg of segments) {
      if (seg.kind === 'process') out.push(...seg.blocks)
    }
    return out
  }, [segments])
  const hasProcess = (item.blockCount ?? 0) > 0 || processBlocks.length > 0 || (useFallback && rawBlocks !== undefined && rawBlocks.length > 0)
  const tag = item.stopReason === 'completed' ? undefined : stopTag(item.stopReason, item.failureKind)
  const statusLabel = item.stopReason === 'error'
    ? t('stopError')
    : item.stopReason === 'aborted'
      ? t('stopAborted')
      : t('stopCompleted')
  const replyCopy = useClipboardCopy(replyText)

  const handleToggleProcess = useCallback(() => { onToggleProcess(item) }, [item, onToggleProcess])
  const handleLoadFull = useCallback(() => { onLoadFull(item) }, [item, onLoadFull])
  const handleProcessEsc = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !processExpanded) return
    e.preventDefault()
    e.stopPropagation()
    onToggleProcess(item)
    requestAnimationFrame(() => { processTriggerRef.current?.focus() })
  }, [item, onToggleProcess, processExpanded])

  const isCompletedPlain = tag === undefined && item.stopReason === 'completed'
  const statusTooltip = formatTurnTimeTitle(t, item, now)
  const durationMs = item.startedAt !== undefined && item.at >= item.startedAt ? item.at - item.startedAt : undefined
  // Avoid duplicating status text when `lead` already displays an error/aborted/stopReason Tag!
  const hasLeadStatusTag = tag !== undefined || item.stopReason !== 'completed'
  const processLabel = (
    <span style={{ display: 'inline-flex', alignItems: 'center' }} title={statusTooltip}>
      {!hasLeadStatusTag ? <span>{statusLabel}</span> : null}
      {durationMs !== undefined ? (
        <>
          {!hasLeadStatusTag ? <MetaDot style={META_DOT_INLINE_STYLE} /> : null}
          <span>{formatPanelDuration(t, durationMs)}</span>
        </>
      ) : null}
    </span>
  )

  const replyBodyNode = (
    <div style={styles.turnReplyBody} data-full="output" data-turn-reply-body="">
      <DetailMarkdown text={replyText || t('noAnswer')} variant="body" t={t} />
      {fullEntry?.outputTruncated === true ? (
        <p style={styles.aside} data-tail-omitted="">{t('turnTailOmitted')}</p>
      ) : null}
      {item.outputMore && !fullEntry ? (
        <Button
          size="sm"
          variant="ghost"
          style={GHOST_LINK_STYLE}
          data-turn-load-full-output=""
          disabled={full?.status === 'loading'}
          onClick={handleLoadFull}
        >
          {t(full?.status === 'loading' ? 'loadingFull' : 'roomExpandPrompt')}
        </Button>
      ) : null}
      {!processExpanded && full?.status === 'error' ? (
        <p role="alert" style={styles.error}>{t('fullFailed', { message: full.message })}</p>
      ) : null}
    </div>
  )

  return (
    <div
      className={flashHighlight ? 'acp-turn-locate-flash' : undefined}
      style={styles.turnBlock}
      data-turn-row={item.seq}
      data-seq={item.seq}
      data-turn-flash-highlight={flashHighlight ? '' : undefined}
    >
      {!suppressUserRow && (message.trim() !== '' || (item.images !== undefined && item.images.length > 0) || (item.files !== undefined && item.files.length > 0)) ? (
        <ConversationUserRow
          rawText={message}
          collapsibleLongText
          truncatedOnDisk={item.messageMore && !fullEntry}
          onRequestFull={handleLoadFull}
          attachments={((item.images !== undefined && item.images.length > 0) || (item.files !== undefined && item.files.length > 0)) ? (
            <>
              {item.images !== undefined && item.images.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: message.trim() !== '' ? 6 : 0 }} data-detail-turn-images="">
                  {item.images.map(img => (
                    <DetailUserImageThumb
                      key={img.path}
                      chatId={chatId}
                      image={img}
                      readChatImage={readChatImage}
                      onOpenLightbox={onOpenLightbox}
                    />
                  ))}
                </div>
              ) : null}
              {item.files !== undefined && item.files.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: (message.trim() !== '' || (item.images?.length ?? 0) > 0) ? 6 : 0 }} data-detail-turn-files="">
                  {item.files.map(file => (
                    <UserPostAttachmentFileChip
                      key={file.path}
                      file={file}
                      onClick={onPreviewAttachment === undefined ? undefined : () => { onPreviewAttachment({ scope: 'chat', ownerId: chatId, file }) }}
                    />
                  ))}
                </div>
              ) : null}
            </>
          ) : undefined}
          footer={(
            <span title={formatTurnTimeTitle(t, item, now)}>
              {formatTurnTime(t, item, now)}
            </span>
          )}
          t={t}
        />
      ) : null}
      <article className="acp-turn-row" style={styles.turnBlock} data-turn-reply={item.seq}>
        <ConversationTurnHeader
          dotState={isCompletedPlain ? undefined : turnDotState(item)}
          stillDot
          alwaysShowActions={isLastTurn}
          lead={tag !== undefined || item.stopReason !== 'completed' || item.freshSession ? (
            <>
              {tag ? <Tag tone={tag.tone}>{t(tag.key)}</Tag> : item.stopReason !== 'completed' && <Tag tone="neutral">{item.stopReason}</Tag>}
              {item.freshSession && <Tag tone="info">{t('freshBadge')}</Tag>}
            </>
          ) : undefined}
          processLabel={processLabel}
          processExpanded={processExpanded}
          processDisabled={!hasProcess}
          processTriggerRef={processTriggerRef}
          onToggleProcess={hasProcess ? handleToggleProcess : undefined}
          onProcessKeyDown={handleProcessEsc}
          actions={(
            <Button variant="ghost" size="sm" disabled={item.outputMore && !fullEntry} onClick={replyCopy.onCopy}>
              {t(replyCopy.copied ? 'copiedText' : 'copyText')}
            </Button>
          )}
          t={t}
        />
        {processExpanded ? (
          <div style={styles.turnProcessBox} data-turn-process-body="" tabIndex={-1} onKeyDown={handleProcessEsc}>
            {notice !== undefined && <p style={styles.aside} data-blocks-truncated="" data-blocks-omitted="">{notice}</p>}
            <PlanPanel plan={plan} t={t} />
            {full?.status === 'loading' && !useFallback ? (
              <p style={styles.notice}>{t('loadingFull')}</p>
            ) : full?.status === 'error' ? (
              <p role="alert" style={styles.error}>{t('fullFailed', { message: full.message })}</p>
            ) : processBlocks.length > 0 ? (
              <TurnBlocks
                blocks={processBlocks}
                live={false}
                initialOpenTools={initialOpenTools}
                cwd={cwd}
                ungroupedProcess={processFirst}
                t={t}
              />
            ) : null}
          </div>
        ) : null}
        {replyBodyNode}
        {item.stopReason === 'aborted' && (output !== '' || fallbackText !== undefined) && (
          <span style={styles.stoppedTag} data-turn-stopped-tag="">{t('turnStoppedTag')}</span>
        )}
        <TurnErrorRow item={item} t={t} />
        {item.diagnostic !== undefined && (
          <DisclosureRow icon={<IconChevronDownOutlineRegular size={12} />} expandable expandOnRowClick open={diagOpen}
            title={t(diagOpen ? 'hideDiagnostic' : 'showDiagnostic')} onToggle={() => setDiagOpen(v => !v)}>
            <p style={styles.diag} data-diagnostic>{item.diagnostic}</p>
          </DisclosureRow>
        )}
      </article>
    </div>
  )
})

/** Stabilize small JSON-shaped live frame fields (`plan` / `usage`) across Gateway frames so memoized widgets skip unchanged ticks (D77). */
function useStableJsonValue<T>(value: T): T {
  const ref = useRef<{ readonly key: string | undefined; readonly value: T }>({ key: undefined, value })
  const key = value === undefined ? undefined : JSON.stringify(value)
  if (key === ref.current.key) return ref.current.value
  ref.current = { key, value }
  return value
}

function LiveViewport({ frame, settling, active, cwd, ungroupedProcess = false, onToolToggle, t }: {
  frame?: TextFrame
  settling: boolean
  active: boolean
  cwd?: string
  ungroupedProcess?: boolean
  onToolToggle?: (toolCallId: string, open: boolean) => void
  t: PanelTranslate
}) {
  // Hosts older than D58 send only `text`: keep the plain-text view for them.
  const blocks = frame?.blocks
  // D76: empty-window running state uses process-row secondary typography + thinking icon + active-gated shimmer (D55/D56).
  const waiting = !settling && (
    <div style={styles.liveWaitingRow} data-live-waiting="">
      <span style={styles.processIcon} aria-hidden="true"><IconThinkOutlineRegular size={14} /></span>
      <TextShimmer active={active}>{t('liveWaiting')}</TextShimmer>
    </div>
  )
  // Plan above the live output in normal document flow; UsageBar moved to composer dock per D105.
  const plan = useStableJsonValue(blocks === undefined ? undefined : frame?.plan)
  const notice = blocks === undefined ? undefined : omittedNotice(frame?.blocksTruncated === true, frame?.blocksOmitted, t)
  return <div>
    {/* D75: the turn-level notice heads the live turn, above the plan, not beside its first block. */}
    {notice !== undefined && <p style={styles.aside} data-blocks-truncated="" data-blocks-omitted="">{notice}</p>}
    {planVisible(plan) && <div style={styles.livePlan} data-live-plan=""><PlanPanel plan={plan} t={t} /></div>}
    {blocks === undefined && frame?.truncated && <p style={styles.asideRow} data-live-truncated=""><span>{t('liveOutput')}</span><MetaDot data-live-sep="" /><span>{t('liveTail')}</span></p>}
    <div data-live-output style={{ minHeight: 72, overflowWrap: 'anywhere' }}>
      {blocks !== undefined
        ? blocks.length > 0 ? <TurnBlocks blocks={blocks} live={!settling} active={active} cwd={cwd} ungroupedProcess={ungroupedProcess} onToolToggle={onToolToggle} t={t} /> : waiting
        : frame?.text ? <DetailMarkdown text={frame.text} streaming={!settling} t={t} /> : waiting}
    </div>
  </div>
}

function RunningWorkspace({ item, now, t, chatId, follow, signal, scrollRootRef, tabVisible, cwd, ungroupedProcess = false, flashHighlight = false, noLongerRunning, onHandoffState, onLiveUsage, onLiveActivity }: {
  item: RunningItem; now: number; t: PanelTranslate; chatId: string; follow?: FollowTurn; signal?: AbortSignal
  scrollRootRef: RefObject<HTMLDivElement | null>; tabVisible: boolean
  cwd?: string; ungroupedProcess?: boolean; flashHighlight?: boolean; noLongerRunning: boolean
  onHandoffState?: (state: LiveHandoff) => void
  onLiveUsage?: (usage: TurnUsage | undefined) => void
  onLiveActivity?: () => void
}) {
  const sectionRef = useRef<HTMLElement>(null)
  const [inView, setInView] = useState(true)
  const inViewRef = useRef(true)
  inViewRef.current = inView
  const [frame, setFrame] = useState<TextFrame>()
  const frameRef = useRef<TextFrame | undefined>(frame)
  const expandedToolsRef = useRef<Set<string>>(new Set())
  const onHandoffRef = useRef(onHandoffState)
  onHandoffRef.current = onHandoffState
  const onLiveUsageRef = useRef(onLiveUsage)
  onLiveUsageRef.current = onLiveUsage
  const publishHandoff = useCallback(() => {
    onHandoffRef.current?.({
      startedAt: item.startedAt,
      frame: frameRef.current,
      expandedTools: expandedToolsRef.current.size > 0 ? new Set(expandedToolsRef.current) : undefined,
    })
  }, [item.startedAt])
  const [stage, setStage] = useState<'watching' | 'settled' | 'error'>('watching')
  const [missing, setMissing] = useState(false)
  const settling = noLongerRunning || stage === 'settled'
  const liveVisible = tabVisible && inView
  const handleToolToggle = useCallback((toolCallId: string, open: boolean) => {
    if (open) expandedToolsRef.current.add(toolCallId)
    else expandedToolsRef.current.delete(toolCallId)
    publishHandoff()
  }, [publishHandoff])
  useEffect(() => { publishHandoff() }, [publishHandoff])
  useEffect(() => () => { onLiveUsageRef.current?.(undefined) }, [])
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const target = sectionRef.current
    if (!target) return
    const observer = new IntersectionObserver(
      entries => {
        const latest = entries.at(-1)
        if (!latest) return
        const wasVisible = inViewRef.current
        inViewRef.current = latest.isIntersecting
        setInView(latest.isIntersecting)
        if (!wasVisible && latest.isIntersecting) onLiveActivity?.()
      },
      { root: scrollRootRef.current },
    )
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [scrollRootRef, onLiveActivity])
  useEffect(() => {
    // D46 stream cancellation defenses: tab hidden, unmount, or abort signal all immediately unsubscribe.
    if (!tabVisible || !follow || settling || signal?.aborted) return
    let active = true
    const unsubscribe = follow(chatId, item.startedAt, next => {
      if (!active) return
      if (next.kind === 'snapshot') {
        frameRef.current = next
        publishHandoff()
        onLiveUsageRef.current?.(next.blocks === undefined ? undefined : next.usage)
        setFrame(next)
        setStage('watching')
        if (inViewRef.current) onLiveActivity?.()
      }
      else setStage(next.kind)
    })
    const stop = () => {
      if (!active) return
      active = false
      unsubscribe()
    }
    signal?.addEventListener('abort', stop, { once: true })
    return () => { signal?.removeEventListener('abort', stop); stop() }
  }, [tabVisible, follow, chatId, item.startedAt, signal, settling, publishHandoff, onLiveActivity])
  useEffect(() => {
    if (!settling) return
    const timer = setTimeout(() => setMissing(true), 3000)
    return () => clearTimeout(timer)
  }, [settling])
  return <section ref={sectionRef} className={flashHighlight ? 'acp-turn-locate-flash' : undefined} style={styles.liveSection} data-live-section="" data-running="" data-turn-flash-highlight={flashHighlight ? '' : undefined} data-detail-offscreen={!liveVisible ? '' : undefined} aria-label={t('liveOutput')}>
    {item.userPostSeq === undefined && item.message.trim() !== '' ? (
      <ConversationUserRow
        rawText={item.message}
        collapsibleLongText
        footer={<span title={formatTurnTimeTitle(t, item, now)}>{formatTurnTime(t, item, now)}</span>}
        t={t}
      />
    ) : null}
    <div style={styles.liveBody} data-live-body="">
      <div style={styles.liveStatusRow} data-live-status-row="">
        <span style={styles.liveStatusLead}>
          <ChatStateDot state="ongoing" still={!liveVisible || settling} />
          {missing
            ? <span role="status" style={styles.liveStatusNote} data-live-status-text="">{t('liveMissing')}</span>
            : <span style={styles.liveStatusText} data-live-status-text=""><TextShimmer active={liveVisible}>{t(settling ? 'liveSettling' : 'liveRunning')}</TextShimmer></span>}
        </span>
        {!settling ? (
          <span style={styles.liveStatusElapsed} data-live-elapsed="" title={formatTurnTimeTitle(t, item, now)}>
            <LiveElapsed startedAt={item.startedAt} now={now} t={t} />
          </span>
        ) : null}
      </div>
      {stage === 'error' && <p role="status" style={styles.liveStatusNote} data-live-error="">{t('liveError')}</p>}
      {(follow || settling) && (stage !== 'error' || frame) && <LiveViewport frame={frame} settling={settling} active={liveVisible} cwd={cwd} ungroupedProcess={ungroupedProcess} onToolToggle={handleToolToggle} t={t} />}
    </div>
  </section>
}

function authReconnectGuide(backendDisplay: string | undefined, t: PanelTranslate): string {
  const name = backendDisplay?.trim() || 'CLI'
  const lower = name.toLowerCase()
  if (lower.includes('kiro')) return t('roomReplyAuthGuideKiro', { backend: name })
  if (lower.includes('agy') || lower.includes('antigravity')) return t('roomReplyAuthGuideAgy', { backend: name })
  return t('roomReplyAuthGuideGeneric', { backend: name })
}

function EventRow({ item, now, backendDisplay, t }: { readonly item: EventItem; readonly now: number; readonly backendDisplay?: string; readonly t: PanelTranslate }): ReactNode {
  const isAuthFailureEvent = item.event === 'reconnect-failed' && isAuthFailure({ message: item.error })
  const content: ReactNode = item.event === 'session-lost'
    ? t('eventSessionLost')
    : item.event === 'session-reset-after-errors'
      ? t('eventSessionResetAfterErrors')
      : (
        <>
          <span>{isAuthFailureEvent ? authReconnectGuide(backendDisplay, t) : t('eventReconnectFailed', { error: item.error ?? '' })}</span>
          {item.message === undefined ? null : (
            <>
              <MetaDot style={META_DOT_INLINE_STYLE} data-event-sep="" />
              <span>{t('failedMessage', { message: cleanPreview(item.message, { maxLines: 2 }) })}</span>
            </>
          )}
        </>
      )
  return (
    <div data-seq={item.seq} data-event={item.event}>
      <div style={styles.eventRow} data-event-row="">
        <ChatStateDot state={item.event === 'reconnect-failed' ? 'error' : 'warning'} still />
        <p style={styles.eventText}>{content}</p>
        <span style={styles.aside} title={formatTurnTimeTitle(t, item, now)}>{formatTurnTime(t, item, now)}</span>
      </div>
    </div>
  )
}

/** How long the header's two-step stop button stays armed before resetting (matches official JobListAction). */
const STOP_ARM_MS = 3_000

/**
 * Two-step inline stop button in the detail header (D63-B, matching official JobListAction):
 * first press arms with a 3s timeout and inline confirm copy; second press stops directly without a modal.
 */
function StopTurnButton({ disabled, onStop, t }: {
  readonly disabled: boolean
  readonly onStop: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [armed, setArmed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current)
  }, [])
  const label = t(armed ? 'stopTurnConfirm' : 'stopTurn')
  const handleClick = (): void => {
    if (disabled) return
    if (!armed) {
      setArmed(true)
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined
        setArmed(false)
      }, STOP_ARM_MS)
      return
    }
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    setArmed(false)
    onStop()
  }
  return (
    <Button
      size="sm"
      variant={armed ? 'outline' : 'ghost'}
      style={armed ? styles.stopArmed : undefined}
      disabled={disabled}
      icon={<IconStopFillRegular size={10} />}
      data-stop-turn={armed ? 'armed' : 'idle'}
      aria-label={label}
      title={label}
      onClick={handleClick}
    >
      {label}
    </Button>
  )
}

/** The header's "⋯" menu: optional Bot/host extra actions, stop turn / release process, then delete. */
function ActionsMenu({ canRelease, inFlight, canDeleteRemote, disabled, extraEntries, onExtraSelect, onRelease, onDelete, onDeleteRemote, t }: {
  readonly canRelease: boolean
  /** A turn is currently running; switches the menu label from "Release process" to "Stop turn" (D63-B). */
  readonly inFlight: boolean
  /** The backend declared `session/delete` (D54); the item is hidden otherwise. */
  readonly canDeleteRemote: boolean
  readonly disabled: boolean
  readonly extraEntries?: readonly MenuEntry[]
  readonly onExtraSelect?: (id: string) => void
  readonly onRelease: () => void
  readonly onDelete: () => void
  readonly onDeleteRemote: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    ...(extraEntries !== undefined && extraEntries.length > 0
      ? [...extraEntries, { type: 'separator' as const, id: 'sep-extra' }]
      : []),
    { id: 'release', label: t(inFlight ? 'stopTurn' : 'releaseProcess'), disabled: !canRelease },
    { type: 'separator', id: 'sep' },
    { id: 'delete', label: t('deleteRecord'), danger: true },
    ...(canDeleteRemote ? [{ id: 'delete-remote', label: t('remoteDeleteMenu'), danger: true }] : []),
  ]
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} align="end" items={items}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'release') onRelease()
        else if (id === 'delete') onDelete()
        else if (id === 'delete-remote') onDeleteRemote()
        else onExtraSelect?.(id)
      }}
      anchor={(
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={t('moreActions')} aria-haspopup="menu" aria-expanded={open}
          data-detail-more-actions=""
          onClick={() => { setOpen(value => !value) }}>⋯</Button>
      )} />
  )
}

type HistoryItem = TurnItem | EventItem | UserPostItem

interface OptimisticUserPost {
  readonly localId: string
  readonly message: string
  readonly at: number
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
  readonly afterSeq: number
}

/** Standalone direct-chat user post row (persisted `kind: 'user-post'` or client optimistic pending bubble, D135 D). */
const DetailUserPostRow = memo(function DetailUserPostRow({
  chatId,
  seq,
  pending = false,
  at,
  message,
  messageMore = false,
  full,
  images,
  files,
  now,
  flashHighlight = false,
  readChatImage,
  onPreviewAttachment,
  onOpenLightbox,
  onLoadFull,
  t,
}: {
  readonly chatId: string
  readonly seq?: number
  readonly pending?: boolean
  readonly at: number
  readonly message: string
  readonly messageMore?: boolean
  readonly full?: FullState
  readonly images?: readonly PanelGroupPostImage[]
  readonly files?: readonly PanelGroupPostFile[]
  readonly now: number
  readonly flashHighlight?: boolean
  readonly readChatImage?: (chatId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenLightbox?: (src: string, alt: string) => void
  readonly onLoadFull?: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const fullEntry = full?.status === 'ready' && full.entry.kind === 'user-post' ? full.entry : undefined
  const resolvedMessage = fullEntry?.message ?? message
  const hasAttachments = (images !== undefined && images.length > 0) || (files !== undefined && files.length > 0)
  return (
    <div
      className={flashHighlight ? 'acp-turn-locate-flash' : undefined}
      style={styles.turnBlock}
      data-user-post-seq={seq}
      data-user-post-pending={pending ? '' : undefined}
      data-seq={seq}
      data-turn-flash-highlight={flashHighlight ? '' : undefined}
    >
      <ConversationUserRow
        rawText={resolvedMessage}
        collapsibleLongText
        truncatedOnDisk={messageMore && fullEntry === undefined}
        onRequestFull={onLoadFull}
        attachments={hasAttachments ? (
          <>
            {images !== undefined && images.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: resolvedMessage.trim() !== '' ? 6 : 0 }} data-detail-turn-images="">
                {images.map(img => (
                  <DetailUserImageThumb
                    key={img.path}
                    chatId={chatId}
                    image={img}
                    readChatImage={readChatImage}
                    onOpenLightbox={onOpenLightbox}
                  />
                ))}
              </div>
            ) : null}
            {files !== undefined && files.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: (resolvedMessage.trim() !== '' || (images?.length ?? 0) > 0) ? 6 : 0 }} data-detail-turn-files="">
                {files.map(file => (
                  <UserPostAttachmentFileChip
                    key={file.path}
                    file={file}
                    onClick={onPreviewAttachment === undefined ? undefined : () => { onPreviewAttachment({ scope: 'chat', ownerId: chatId, file }) }}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : undefined}
        footer={(
          <span title={formatTurnTimeTitle(t, { at }, now)}>
            {formatTurnTime(t, { at }, now)}
          </span>
        )}
        t={t}
      />
    </div>
  )
})

/** DSH InputBar upward send arrow (ui-conversation InputBar.tsx). */
const COMPOSER_SEND_ARROW = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor" />
  </svg>
)

type ComposerMode = 'send' | 'resume' | 'steer' | 'queue' | 'steer-unsupported'

const DETAIL_IMAGE_ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DETAIL_IMAGE_MAX_BYTES = 5 * 1024 * 1024
const DETAIL_IMAGE_MAX_COUNT = 4

interface StagedDetailImage {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly previewUrl: string
  readonly uploading: boolean
  readonly uploaded?: PanelGroupPostImage
}

interface StagedDetailFile {
  readonly id: string
  readonly name: string
  readonly size: number
  readonly uploading: boolean
  readonly uploaded?: PanelGroupPostFile
}

/**
 * D165: Module-level rollback store for standalone direct chats (`ChatDetail`), mirroring GroupRoomView
 * so switching away while a send is in flight restores draft, attachments & error on return and notifies
 * the current view instead of failing silently.
 */
interface PendingDetailRollback {
  readonly draft: string
  readonly images: readonly StagedDetailImage[]
  readonly files: readonly StagedDetailFile[]
  readonly error: { readonly message: string; readonly detail?: string; readonly showOpenOwner?: true }
}

const pendingDetailRollbackByDraftKey = new Map<string, PendingDetailRollback>()
const detailRollbackListenersByDraftKey = new Map<string, Set<() => void>>()
const latestDetailSendSeqByDraftKey = new Map<string, number>()

const DETAIL_FILE_MAX_BYTES = 10 * 1024 * 1024
const DETAIL_FILE_MAX_COUNT = 4

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const detailImageCache = new Map<string, string>()

function cacheDetailImageDataUrl(key: string, dataUrl: string): void {
  if (detailImageCache.size >= 48) {
    const first = detailImageCache.keys().next().value
    if (first !== undefined) detailImageCache.delete(first)
  }
  detailImageCache.set(key, dataUrl)
}

function readDetailFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('unexpected file reader result'))
    }
    reader.onerror = () => { reject(reader.error ?? new Error('could not read image')) }
    reader.readAsDataURL(file)
  })
}

const DetailUserImageThumb = memo(function DetailUserImageThumb({
  chatId,
  image,
  readChatImage,
  onOpenLightbox,
}: {
  readonly chatId: string
  readonly image: PanelGroupPostImage
  readonly readChatImage?: (chatId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  readonly onOpenLightbox?: (src: string, alt: string) => void
}): ReactNode {
  const cacheKey = `${chatId}:${image.path}`
  const [src, setSrc] = useState<string | undefined>(() => detailImageCache.get(cacheKey))
  useEffect(() => {
    const cached = detailImageCache.get(cacheKey)
    if (cached !== undefined) {
      setSrc(cached)
      return
    }
    if (readChatImage === undefined) return
    let alive = true
    void readChatImage(chatId, image.path).then(
      res => {
        cacheDetailImageDataUrl(cacheKey, res.dataUrl)
        if (alive) setSrc(res.dataUrl)
      },
      () => {},
    )
    return () => { alive = false }
  }, [cacheKey, chatId, image.path, readChatImage])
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
      onClick={() => { if (src !== undefined) onOpenLightbox?.(src, image.name) }}
      aria-label={image.name}
      title={image.name}
      style={{
        padding: 0,
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 8,
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-layer-1)',
        cursor: src !== undefined ? 'zoom-in' : 'default',
        width: reservedDims?.width,
        height: reservedDims?.height,
        maxWidth: 160,
        maxHeight: 160,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {src !== undefined ? (
        <img src={src} alt={image.name} style={{ maxWidth: 160, maxHeight: 160, objectFit: 'cover', display: 'block' }} />
      ) : (
        <span style={{ padding: '10px 12px', fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-secondary)' }}>
          {image.name}
        </span>
      )}
    </button>
  )
})

function DetailComposer({
  chatId,
  chat,
  botDisplayName,
  inFlight,
  allowQueuedFallback = false,
  entriesReady = false,
  historyEntries,
  usage,
  isLiveUsage = false,
  sendMessage,
  steerTurn,
  onCancelQueued,
  onAckQueuedDrop,
  uploadChatImage,
  uploadChatFile,
  openSession,
  onBeforeSend,
  onSendFailed,
  onCrossChatSendFailed,
  onSubmitted,
  t,
}: {
  readonly chatId: string
  readonly chat: PanelChat
  readonly botDisplayName?: string
  readonly inFlight: boolean
  readonly allowQueuedFallback?: boolean
  readonly entriesReady?: boolean
  readonly historyEntries?: DetailSnapshot['entries']
  readonly usage?: TurnUsage
  readonly isLiveUsage?: boolean
  readonly sendMessage?: (
    chatId: string,
    message: string,
    notifyOwner?: boolean,
    images?: readonly PanelGroupPostImage[],
    files?: readonly PanelGroupPostFile[],
  ) => Promise<{ readonly jobId?: string; readonly direct?: true }>
  readonly steerTurn?: (
    chatId: string,
    message: string,
    images?: readonly PanelGroupPostImage[],
    files?: readonly PanelGroupPostFile[],
  ) => Promise<{
    readonly queued: boolean
    readonly messageId?: string
    readonly deferredQueue?: true
    readonly queuedItem?: PanelQueuedSend
  }>
  readonly onCancelQueued?: (chatId: string, queueId: string) => Promise<{
    readonly cancelled: boolean
    readonly item?: PanelQueuedSend
  }>
  readonly onAckQueuedDrop?: (chatId: string, dropId: string) => Promise<void>
  readonly uploadChatImage?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string; readonly width?: number; readonly height?: number },
  ) => Promise<PanelGroupPostImage>
  readonly uploadChatFile?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string },
  ) => Promise<PanelGroupPostFile>
  readonly openSession?: (sessionId: string) => void
  readonly onBeforeSend?: (payload: {
    readonly message: string
    readonly images?: readonly PanelGroupPostImage[]
    readonly files?: readonly PanelGroupPostFile[]
  }) => void
  readonly onSendFailed?: () => void
  readonly onCrossChatSendFailed?: (originName: string) => void
  readonly onSubmitted: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const draftKey = chatDraftKey(chatId)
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
  }, [draftKey])
  const [syncOwner, setSyncOwner] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<{ readonly message: string; readonly detail?: string; readonly showOpenOwner?: true } | undefined>(undefined)
  const [stagedImages, setStagedImages] = useState<readonly StagedDetailImage[]>([])
  const [stagedFiles, setStagedFiles] = useState<readonly StagedDetailFile[]>([])
  const [draggingFiles, setDraggingFiles] = useState(false)
  const submittingRef = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const imageSeqRef = useRef(0)

  const consumePendingDetailRollback = useCallback((key: string, resetWhenEmpty: boolean) => {
    const pending = pendingDetailRollbackByDraftKey.get(key)
    if (pending === undefined) {
      if (resetWhenEmpty) {
        setStagedImages([])
        setStagedFiles([])
      }
      return
    }
    pendingDetailRollbackByDraftKey.delete(key)
    if (draftRef.current === '' && pending.draft !== '') {
      draftRef.current = pending.draft
      setDraftState(pending.draft)
      writeComposerDraft(key, pending.draft)
    }
    if (pending.images.length > 0) setStagedImages(prev => (prev.length === 0 ? pending.images : prev))
    else if (resetWhenEmpty) setStagedImages([])
    if (pending.files.length > 0) setStagedFiles(prev => (prev.length === 0 ? pending.files : prev))
    else if (resetWhenEmpty) setStagedFiles([])
    setError(pending.error)
  }, [])

  useEffect(() => {
    consumePendingDetailRollback(draftKey, true)
    setDraggingFiles(false)
    let set = detailRollbackListenersByDraftKey.get(draftKey)
    if (set === undefined) {
      set = new Set()
      detailRollbackListenersByDraftKey.set(draftKey, set)
    }
    const onLateRollback = () => { consumePendingDetailRollback(draftKey, false) }
    set.add(onLateRollback)
    return () => {
      set!.delete(onLateRollback)
      if (set!.size === 0) detailRollbackListenersByDraftKey.delete(draftKey)
    }
  }, [consumePendingDetailRollback, draftKey])

  useLayoutEffect(() => {
    const el = inputRef.current
    if (el === null) return
    el.style.height = 'auto'
    const nextH = Math.min(176, Math.max(40, el.scrollHeight))
    el.style.height = `${nextH}px`
  }, [draft])

  useEffect(() => {
    setSyncOwner(false)
    // F16 / F18: Focus composer when opening a Bot chat unless user is inside a dialog or search box.
    if (botDisplayName !== undefined) {
      const active = document.activeElement
      if (!(active instanceof HTMLElement && (active.closest('[role="dialog"]') !== null || active.matches('input, textarea')))) {
        requestAnimationFrame(() => {
          const cur = document.activeElement
          if (cur instanceof HTMLElement && (cur.closest('[role="dialog"]') !== null || cur.matches('input, textarea'))) return
          inputRef.current?.focus({ preventScroll: true })
        })
      }
    }
  }, [botDisplayName, chatId])

  const imageDisabledReason = useMemo<string | undefined>(() => {
    if (chat.effectiveCapabilities?.image === false) {
      return chat.variantLabel !== undefined && chat.variantLabel.trim() !== ''
        ? t('roomImageUnsupportedByMode', { mode: chat.variantLabel })
        : t('roomImageUnsupportedByBackend')
    }
    return undefined
  }, [chat.effectiveCapabilities?.image, chat.variantLabel, t])

  const fileDisabledReason = useMemo<string | undefined>(() => {
    if (chat.effectiveCapabilities?.embeddedContext === false) {
      return t('roomFileUnsupportedByBackend')
    }
    return undefined
  }, [chat.effectiveCapabilities?.embeddedContext, t])

  // D157: Proactive pre-send notice in standalone direct chat when attachments/images are staged while running
  // on a backend whose steer transport cannot carry content blocks.
  const steerAttachmentNotice = useMemo<string | undefined>(() => {
    if (chat.inFlight === undefined) return undefined
    if (chat.steerWithAttachments === true) return undefined
    const hasFiles = stagedFiles.length > 0
    const hasImages = stagedImages.length > 0
    if (!hasFiles && !hasImages) return undefined
    const backendLabel = (chat.backendDisplay ?? '').trim()
    if (hasFiles && hasImages) {
      return backendLabel !== ''
        ? t('roomMediaSteerUnsupportedByBackend', { backend: backendLabel })
        : t('roomFileSteerUnsupported')
    }
    if (hasFiles) {
      return backendLabel !== ''
        ? t('roomFileSteerUnsupportedByBackend', { backend: backendLabel })
        : t('roomFileSteerUnsupported')
    }
    return backendLabel !== ''
      ? t('roomImageSteerUnsupportedByBackend', { backend: backendLabel })
      : t('roomImageSteerUnsupported')
  }, [chat.backendDisplay, chat.inFlight, chat.steerWithAttachments, stagedFiles.length, stagedImages.length, t])

  const canAttachAnything = uploadChatImage !== undefined || uploadChatFile !== undefined
  const attachButtonDisabled = uploadChatFile !== undefined
    ? (imageDisabledReason !== undefined && fileDisabledReason !== undefined)
    : imageDisabledReason !== undefined

  const handleAttachFiles = useCallback(async (rawFiles: FileList | readonly File[]) => {
    if (!canAttachAnything) return
    const files = Array.from(rawFiles)
    if (files.length === 0) return
    setError(undefined)
    let remainingImageSlots = Math.max(0, DETAIL_IMAGE_MAX_COUNT - stagedImages.length)
    let remainingFileSlots = Math.max(0, DETAIL_FILE_MAX_COUNT - stagedFiles.length)
    for (const file of files) {
      const mime = file.type.trim().toLowerCase()
      const isImage = DETAIL_IMAGE_ALLOWED_MIMES.has(mime)
      if (isImage) {
        if (uploadChatImage === undefined) {
          setError({ message: t('roomImageUnsupportedType') })
          continue
        }
        if (imageDisabledReason !== undefined) {
          setError({ message: imageDisabledReason })
          continue
        }
        if (file.size > DETAIL_IMAGE_MAX_BYTES) {
          setError({ message: t('roomImageTooLarge', { name: file.name || 'image' }) })
          continue
        }
        if (remainingImageSlots <= 0) {
          setError({ message: t('roomImageTooMany') })
          continue
        }
        remainingImageSlots -= 1
        const id = `dimg-${Date.now()}-${imageSeqRef.current += 1}`
        let dataUrl: string
        try {
          dataUrl = await readDetailFileAsDataUrl(file)
        } catch {
          setError({ message: t('roomImageUploadFailed') })
          continue
        }
        const baseName = file.name && file.name.trim() !== '' ? file.name.trim() : `image.${mime.split('/')[1] ?? 'png'}`
        setStagedImages(prev => [
          ...prev,
          { id, name: baseName, mimeType: mime, previewUrl: dataUrl, uploading: true },
        ])
        const base64 = dataUrl.replace(/^data:[^;]+;base64,/i, '')
        void uploadChatImage(chatId, { name: baseName, mimeType: mime, base64 }).then(
          uploaded => {
            cacheDetailImageDataUrl(`${chatId}:${uploaded.path}`, dataUrl)
            setStagedImages(prev => prev.map(item => (item.id === id ? { ...item, uploaded, uploading: false } : item)))
          },
          (err: unknown) => {
            setStagedImages(prev => prev.filter(item => item.id !== id))
            setError(panelChatActionError(err, t))
          },
        )
        continue
      }
      if (uploadChatFile === undefined) {
        setError({ message: t('roomImageUnsupportedType') })
        continue
      }
      if (fileDisabledReason !== undefined) {
        setError({ message: fileDisabledReason })
        continue
      }
      if (file.size > DETAIL_FILE_MAX_BYTES) {
        setError({ message: t('roomFileTooLarge', { name: file.name || 'file' }) })
        continue
      }
      if (remainingFileSlots <= 0) {
        setError({ message: t('roomFileTooMany') })
        continue
      }
      remainingFileSlots -= 1
      const id = `dfile-${Date.now()}-${imageSeqRef.current += 1}`
      let dataUrl: string
      try {
        dataUrl = await readDetailFileAsDataUrl(file)
      } catch {
        setError({ message: t('roomFileUploadFailed') })
        continue
      }
      const baseName = file.name && file.name.trim() !== '' ? file.name.trim() : 'attachment'
      setStagedFiles(prev => [...prev, { id, name: baseName, size: file.size, uploading: true }])
      const base64 = dataUrl.replace(/^data:[^;]*;base64,/i, '')
      void uploadChatFile(chatId, { name: baseName, mimeType: mime, base64 }).then(
        uploaded => {
          setStagedFiles(prev => prev.map(item => (item.id === id ? { ...item, uploaded, uploading: false } : item)))
        },
        (err: unknown) => {
          setStagedFiles(prev => prev.filter(item => item.id !== id))
          setError(panelChatActionError(err, t))
        },
      )
    }
  }, [canAttachAnything, chatId, fileDisabledReason, imageDisabledReason, stagedFiles.length, stagedImages.length, t, uploadChatFile, uploadChatImage])

  const removeStagedImage = useCallback((id: string) => {
    setStagedImages(prev => prev.filter(item => item.id !== id))
  }, [])

  const removeStagedFile = useCallback((id: string) => {
    setStagedFiles(prev => prev.filter(item => item.id !== id))
  }, [])

  const [queueBusyIds, setQueueBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const handledQueuedDropIdsRef = useRef<Set<string>>(new Set())
  const handledOrphanIdsRef = useRef<Set<string>>(new Set())
  const stagedImagesRef = useRef(stagedImages)
  stagedImagesRef.current = stagedImages
  const stagedFilesRef = useRef(stagedFiles)
  stagedFilesRef.current = stagedFiles
  const isComposerEmpty = useCallback((): boolean => (
    draftRef.current.trim() === '' && stagedImagesRef.current.length === 0 && stagedFilesRef.current.length === 0
  ), [])

  const [pendingRecovery, setPendingRecovery] = useState<{
    readonly source: 'drop' | 'restart'
    readonly notice: string
    readonly items: readonly QueuedItemPayload[]
    readonly backupIds: readonly string[]
    readonly drops: readonly { readonly chatId: string; readonly dropId: string }[]
  } | undefined>(undefined)

  const observedHostQueuedIdsRef = useRef<Set<string>>(new Set())
  const pendingSyncQueuedIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    setPendingRecovery(undefined)
    handledQueuedDropIdsRef.current.clear()
    handledOrphanIdsRef.current.clear()
    observedHostQueuedIdsRef.current.clear()
    pendingSyncQueuedIdsRef.current.clear()
  }, [chatId])

  useEffect(() => {
    if (allowQueuedFallback && (chat.queuedSends?.length ?? 0) > 0) {
      for (const q of chat.queuedSends!) {
        observedHostQueuedIdsRef.current.add(q.id)
        pendingSyncQueuedIdsRef.current.delete(q.id)
      }
      upsertQueuedBackups(chat.queuedSends!.map(toQueuedBackupEntry))
    }
  }, [allowQueuedFallback, chat.queuedSends])

  const applyItemsToComposer = useCallback((
    items: readonly QueuedItemPayload[],
    applyMode: 'replace' | 'merge',
    attachmentsOnly = false,
  ) => {
    const merged = mergeQueuedItemsToDraft(items)
    // D171: restored attachments survive a refresh; text already does through the composer draft.
    rememberRestoredAttachments(draftKeyRef.current, merged, applyMode)
    if (!attachmentsOnly) {
      const nextText = applyMode === 'merge' && draftRef.current.trim() !== ''
        ? (merged.text !== '' ? `${draftRef.current.trimEnd()}${QUEUED_MERGE_SEPARATOR}${merged.text}` : draftRef.current)
        : merged.text
      setDraft(nextText)
      queueMicrotask(() => { inputRef.current?.focus() })
    }
    const toStagedImages = (imgs: readonly PanelGroupPostImage[]): StagedDetailImage[] =>
      imgs.map((img, idx) => ({
        id: `dqimg-${Date.now()}-${idx}-${imageSeqRef.current += 1}`,
        name: img.name,
        mimeType: img.mimeType ?? 'image/png',
        previewUrl: detailImageCache.get(`${chatId}:${img.path}`) ?? '',
        uploading: false,
        uploaded: img,
      }))
    const toStagedFiles = (files: readonly PanelGroupPostFile[]): StagedDetailFile[] =>
      files.map((file, idx) => ({
        id: `dqfile-${Date.now()}-${idx}-${imageSeqRef.current += 1}`,
        name: file.name,
        size: file.size,
        uploading: false,
        uploaded: file,
      }))
    if (applyMode === 'replace') {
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
  }, [chatId, setDraft])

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
    removeQueuedBackupsForChat(chatId)
    setPendingRecovery(undefined)
    setError(undefined)
    if (onAckQueuedDrop !== undefined && rec.drops.length > 0) {
      void Promise.allSettled(rec.drops.map(d => onAckQueuedDrop(d.chatId, d.dropId)))
        .then(() => { onSubmitted() })
    }
  }, [chatId, onAckQueuedDrop, onSubmitted])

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
      await onCancelQueued(chatId, item.id)
      removeQueuedBackupById(item.id)
      onSubmitted()
    } catch (err: unknown) {
      setError(panelChatActionError(err, t))
    } finally {
      setQueueBusyIds(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }, [chatId, onCancelQueued, onSubmitted, t])

  const handleEditQueued = useCallback(async (item: PanelQueuedSend) => {
    if (onCancelQueued === undefined) return
    setQueueBusyIds(prev => new Set(prev).add(item.id))
    try {
      const res = await onCancelQueued(chatId, item.id)
      if (res.cancelled) {
        removeQueuedBackupById(item.id)
        applyItemsToComposer([res.item ?? item], isComposerEmpty() ? 'replace' : 'merge')
        setError(undefined)
      }
      onSubmitted()
    } catch (err: unknown) {
      setError(panelChatActionError(err, t))
    } finally {
      setQueueBusyIds(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }, [applyItemsToComposer, chatId, onCancelQueued, onSubmitted, t])

  useEffect(() => {
    const drop = chat.queuedDrop
    if (!allowQueuedFallback || drop === undefined) return
    if (handledQueuedDropIdsRef.current.has(drop.id)) return
    handledQueuedDropIdsRef.current.add(drop.id)
    const targetName = drop.targetName ?? botDisplayName ?? chat.label ?? chat.title ?? shortChatId(chatId)
    if (isComposerEmpty() && pendingRecovery === undefined) {
      if (drop.items.length > 0) {
        applyItemsToComposer(drop.items, 'replace')
      }
      removeQueuedBackupsForChat(chatId)
      const message = drop.reason === 'turn-aborted'
        ? t('roomQueueDropAborted', { target: targetName })
        : drop.reason === 'member-removed' || drop.reason === 'group-deleted'
          ? t('roomQueueDropRemoved', { target: targetName })
          : t('roomQueueDropError', { target: targetName })
      setError({ message })
      if (onAckQueuedDrop !== undefined) {
        void onAckQueuedDrop(chatId, drop.id).then(() => { onSubmitted() }, () => {})
      }
      return
    }
    setPendingRecovery(prev => {
      const nextItems = [...(prev?.items ?? []), ...drop.items]
      return {
        source: 'drop',
        notice: t('roomQueueDropDraftOccupied', { target: targetName, count: nextItems.length }),
        items: nextItems,
        backupIds: prev?.backupIds ?? [],
        drops: [...(prev?.drops ?? []), { chatId, dropId: drop.id }],
      }
    })
  }, [allowQueuedFallback, applyItemsToComposer, botDisplayName, chat.label, chat.queuedDrop, chat.title, chatId, isComposerEmpty, onAckQueuedDrop, onSubmitted, pendingRecovery, t])

  useEffect(() => {
    if (!allowQueuedFallback || !entriesReady) return
    const scopedBackups = readQueuedBackups().filter(b => b.chatId === chatId)
    if (scopedBackups.length === 0) return
    const hostQueuedIds = new Set((chat.queuedSends ?? []).map(q => q.id))
    const hostDropChatIds = new Set(chat.queuedDrop !== undefined ? [chatId] : [])
    const { dispatchedIds, orphaned } = classifyQueuedBackups(scopedBackups, {
      hostQueuedIds,
      hostDropChatIds,
      observedHostQueuedIds: observedHostQueuedIdsRef.current,
      pendingSyncIds: pendingSyncQueuedIdsRef.current,
      chatById: new Map([[chatId, chat]]),
      ...(historyEntries === undefined ? {} : { chatEntries: historyEntries }),
    })
    if (dispatchedIds.length > 0) removeQueuedBackupsByIds(dispatchedIds)
    const freshOrphans = orphaned.filter(o => !handledOrphanIdsRef.current.has(o.id))
    if (freshOrphans.length === 0) return
    for (const o of freshOrphans) handledOrphanIdsRef.current.add(o.id)

    if (isComposerEmpty() && pendingRecovery === undefined) {
      applyItemsToComposer(freshOrphans, 'replace')
      removeQueuedBackupsByIds(freshOrphans.map(o => o.id))
      setError({ message: t('roomQueueRestartRestored', { count: freshOrphans.length }) })
      return
    }
    setPendingRecovery(prev => {
      const nextItems = [...(prev?.items ?? []), ...freshOrphans]
      return {
        source: prev?.source ?? 'restart',
        notice: t('roomQueueRestartDraftOccupied', { count: nextItems.length }),
        items: nextItems,
        backupIds: [...new Set([...(prev?.backupIds ?? []), ...freshOrphans.map(o => o.id)])],
        drops: prev?.drops ?? [],
      }
    })
  }, [allowQueuedFallback, applyItemsToComposer, chat, chatId, entriesReady, historyEntries, isComposerEmpty, pendingRecovery, t])

  const hasStagedAttachments = stagedImages.length > 0 || stagedFiles.length > 0
  const mode: ComposerMode = !inFlight
    ? (chat.active ? 'send' : 'resume')
    : steerTurn === undefined
      ? 'steer-unsupported'
      // D171: text to an unknown-capability backend is steered once; the host queues it if the backend refuses.
      : allowQueuedFallback && (chat.steer === 'unsupported' || (hasStagedAttachments && chat.steerWithAttachments !== true))
        ? 'queue'
        : chat.steer === 'unsupported'
          ? 'steer-unsupported'
          : 'steer'
  const actionAvailable = mode === 'steer' || mode === 'queue'
    ? steerTurn !== undefined
    : (mode === 'send' || mode === 'resume')
      ? sendMessage !== undefined
      : false
  const inputDisabled = submitting || mode === 'steer-unsupported' || !actionAvailable
  const hasUploadingAttachment = stagedImages.some(img => img.uploading) || stagedFiles.some(f => f.uploading)
  const hasReadyImage = stagedImages.some(img => img.uploaded !== undefined)
  const hasReadyFile = stagedFiles.some(f => f.uploaded !== undefined)
  const canSubmit = !inputDisabled && !hasUploadingAttachment && (draft.trim() !== '' || hasReadyImage || hasReadyFile)
  const showSyncToggle = chat.direct !== true && (mode === 'send' || mode === 'resume')

  const submit = useCallback(async () => {
    if (submittingRef.current || inputDisabled) return
    if (stagedImages.some(img => img.uploading) || stagedFiles.some(f => f.uploading)) return
    const text = draft.trim()
    const readyImages = stagedImages
      .map(img => img.uploaded)
      .filter((img): img is PanelGroupPostImage => img !== undefined)
    const readyFiles = stagedFiles
      .map(f => f.uploaded)
      .filter((f): f is PanelGroupPostFile => f !== undefined)
    if (text === '' && readyImages.length === 0 && readyFiles.length === 0) return
    if (readyImages.length > 0 && imageDisabledReason !== undefined) {
      setError({ message: imageDisabledReason })
      return
    }
    if (readyFiles.length > 0 && fileDisabledReason !== undefined) {
      setError({ message: fileDisabledReason })
      return
    }
    if (mode === 'steer' && steerAttachmentNotice !== undefined) {
      setError({ message: steerAttachmentNotice })
      return
    }
    const savedDraftKey = draftKey
    const savedOriginName = botDisplayName ?? chat.label ?? chat.title ?? shortChatId(chatId)
    const savedDraft = draft
    const savedImages = stagedImages
    const savedFiles = stagedFiles
    submittingRef.current = true
    setSubmitting(true)
    setError(undefined)
    let clearedOptimistically = false
    let sendSeq: number | undefined
    const clearComposerOptimistically = () => {
      clearedOptimistically = true
      sendSeq = (latestDetailSendSeqByDraftKey.get(savedDraftKey) ?? 0) + 1
      latestDetailSendSeqByDraftKey.set(savedDraftKey, sendSeq)
      pendingDetailRollbackByDraftKey.delete(savedDraftKey)
      setDraft('')
      setStagedImages([])
      setStagedFiles([])
    }
    try {
      if (mode === 'steer' || mode === 'queue') {
        if (steerTurn === undefined) return
        // D162: Clear draft & attachments immediately on send so the composer never double-displays while RPC is in flight.
        clearComposerOptimistically()
        const steerRes = await (readyFiles.length > 0 || readyImages.length > 0
          ? steerTurn(
              chatId,
              text,
              readyImages.length > 0 ? readyImages : undefined,
              readyFiles.length > 0 ? readyFiles : undefined,
            )
          : steerTurn(chatId, text))
        if (steerRes.deferredQueue === true && steerRes.queuedItem !== undefined) {
          pendingSyncQueuedIdsRef.current.add(steerRes.queuedItem.id)
          upsertQueuedBackups([toQueuedBackupEntry(steerRes.queuedItem)])
        }
      } else {
        if (sendMessage === undefined) return
        onBeforeSend?.({
          message: text,
          ...(readyImages.length > 0 ? { images: readyImages } : {}),
          ...(readyFiles.length > 0 ? { files: readyFiles } : {}),
        })
        // D162: Immediately clear draft & staged attachments alongside optimistic user post to eliminate double-display.
        clearComposerOptimistically()
        const shouldNotify = chat.direct !== true && syncOwner
        await (readyFiles.length > 0
          ? sendMessage(chatId, text, shouldNotify, readyImages.length > 0 ? readyImages : undefined, readyFiles)
          : readyImages.length > 0
            ? sendMessage(chatId, text, shouldNotify, readyImages)
            : sendMessage(chatId, text, shouldNotify))
        setSyncOwner(false)
      }
      // D173: restored attachments left with this send; a failed send keeps their record for the next refresh.
      clearRestoredAttachments(savedDraftKey)
      onSubmitted()
    } catch (err: unknown) {
      if (mode !== 'steer' && mode !== 'queue') onSendFailed?.()
      const errDisplay = panelChatActionError(err, t)
      if (clearedOptimistically) {
        if (sendSeq !== undefined && latestDetailSendSeqByDraftKey.get(savedDraftKey) !== sendSeq) return
        const stillOnOrigin = mountedRef.current && draftKeyRef.current === savedDraftKey
        if (stillOnOrigin) {
          if (draftRef.current === '') setDraft(savedDraft)
          if (savedImages.length > 0) setStagedImages(prev => (prev.length === 0 ? savedImages : prev))
          if (savedFiles.length > 0) setStagedFiles(prev => (prev.length === 0 ? savedFiles : prev))
          setError(errDisplay)
        } else {
          if (readComposerDraft(savedDraftKey) === '') {
            writeComposerDraft(savedDraftKey, savedDraft)
          }
          pendingDetailRollbackByDraftKey.set(savedDraftKey, {
            draft: savedDraft,
            images: savedImages,
            files: savedFiles,
            error: errDisplay,
          })
          const liveListeners = detailRollbackListenersByDraftKey.get(savedDraftKey)
          if (liveListeners !== undefined && liveListeners.size > 0) {
            for (const fn of [...liveListeners]) fn()
          } else {
            onCrossChatSendFailed?.(savedOriginName)
          }
        }
      } else if (mountedRef.current) {
        setError(errDisplay)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [botDisplayName, chat.direct, chat.label, chat.title, chatId, draft, draftKey, fileDisabledReason, imageDisabledReason, inputDisabled, mode, onBeforeSend, onCrossChatSendFailed, onSendFailed, onSubmitted, sendMessage, setDraft, stagedFiles, stagedImages, steerAttachmentNotice, steerTurn, syncOwner, t])

  const placeholder = mode === 'steer' || mode === 'steer-unsupported'
    ? t('composerPlaceholderSteer')
    : botDisplayName !== undefined
      ? (chat.groupId !== undefined
          ? t('composerPlaceholderBotGroup', { name: botDisplayName })
          : t('composerPlaceholderBotPrivate', { name: botDisplayName }))
      : mode === 'resume'
        ? t('composerPlaceholderReleased')
        : t('composerPlaceholderIdle')

  return (
    <div
      style={styles.composerDock}
      data-detail-composer=""
      data-composer-mode={mode}
      data-composer-scope={botDisplayName !== undefined ? (chat.groupId !== undefined ? 'group-sync' : 'private') : undefined}
      data-submitting={submitting ? '' : undefined}
    >
      {error !== undefined ? (
        <div style={styles.composerErrorRow} role="alert" data-composer-error="">
          <WorkbenchErrorBanner
            error={{ summary: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) }}
            inline
            action={error.showOpenOwner === true && openSession !== undefined && chat.ownerSessionId !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                style={{ height: 22, padding: '0 4px', fontSize: FONT_SIZE_SMALL, border: 'none', boxShadow: 'none', color: 'var(--dsw-alias-link, var(--dsw-alias-label-secondary))' }}
                data-composer-open-owner=""
                onClick={() => { openSession(chat.ownerSessionId!) }}
              >
                {t('monitorBackToSession')}
              </Button>
            ) : undefined}
            t={t}
          />
        </div>
      ) : null}
      {pendingRecovery !== undefined ? (
        <div style={styles.recoveryBar} role="alert" data-queued-recovery-bar="">
          <div style={styles.recoveryBarHead} data-queued-recovery-notice="">{pendingRecovery.notice}</div>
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
      {allowQueuedFallback && (chat.queuedSends?.length ?? 0) > 0 ? (
        <div style={styles.queueBar} data-detail-queue-bar="">
          <div style={styles.queueBarHead}>
            <span>{t('roomQueueBarLabel', { count: chat.queuedSends!.length })}</span>
          </div>
          {chat.queuedSends!.map(item => {
            const attachCount = (item.images?.length ?? 0) + (item.files?.length ?? 0)
            const cleanText = item.text.replace(/\s+/g, ' ').trim()
            const previewText = cleanText !== ''
              ? (attachCount > 0 ? `${cleanText} (${t('roomQueueItemWithAttachments', { count: attachCount })})` : cleanText)
              : t('roomQueueItemAttachmentOnly', { count: Math.max(1, attachCount) })
            const busy = queueBusyIds.has(item.id)
            return (
              <div key={item.id} style={styles.queueBarRow} data-queue-item={item.id}>
                <span style={styles.queueBarPreview} title={cleanText || previewText}>{previewText}</span>
                {onCancelQueued !== undefined ? (
                  <span style={styles.queueBarActions}>
                    <button
                      type="button"
                      disabled={busy}
                      style={styles.queueBarActionBtn}
                      data-queue-edit={item.id}
                      onClick={() => { void handleEditQueued(item) }}
                    >
                      {t('roomQueueEdit')}
                    </button>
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
          ...(inputDisabled ? styles.composerBoxDisabled : {}),
          ...(draggingFiles ? { borderColor: 'var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-bg-layer-2)' } : {}),
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 6,
        }}
        data-detail-composer-dropzone=""
        onDragOver={e => {
          if (canAttachAnything && e.dataTransfer.types.includes('Files')) {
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
          if (canAttachAnything && e.dataTransfer.files.length > 0) {
            e.preventDefault()
            void handleAttachFiles(e.dataTransfer.files)
          }
        }}
      >
        {stagedImages.length > 0 || stagedFiles.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 2, alignItems: 'center' }} data-detail-staged-images="">
            {stagedImages.map(img => (
              <div
                key={img.id}
                data-detail-staged-image={img.id}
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
                <img src={img.previewUrl} alt={img.name} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                <button
                  type="button"
                  aria-label={t('roomRemoveImageAria', { name: img.name })}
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
                <span style={{ color: 'var(--dsw-alias-label-tertiary)', flex: 'none' }}>{formatAttachmentBytes(file.size)}</span>
                <button
                  type="button"
                  aria-label={t('roomRemoveImageAria', { name: file.name })}
                  onClick={() => { removeStagedFile(file.id) }}
                  style={{ border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', padding: 0, fontSize: FONT_SIZE_MICRO, lineHeight: 1 }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, width: '100%', minWidth: 0 }}>
          <textarea
            ref={inputRef}
            style={styles.composerInput}
            data-composer-input=""
            aria-label={t('composerLabel')}
            rows={2}
            value={draft}
            disabled={inputDisabled}
            placeholder={placeholder}
            onPaste={e => {
              if (!canAttachAnything) return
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
            onChange={event => {
              setDraft(event.target.value)
              if (error !== undefined) setError(undefined)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          {canAttachAnything ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept={uploadChatFile !== undefined ? undefined : 'image/png,image/jpeg,image/webp,image/gif'}
                multiple
                style={{ display: 'none' }}
                data-detail-image-input=""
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
                disabled={inputDisabled || attachButtonDisabled}
                aria-label={attachButtonDisabled ? (imageDisabledReason ?? fileDisabledReason ?? t('roomFileAttachButtonLabel')) : (uploadChatFile !== undefined ? t('roomFileAttachButtonLabel') : t('roomAttachImageAria'))}
                title={attachButtonDisabled ? (imageDisabledReason ?? fileDisabledReason ?? t('roomFileAttachButtonLabel')) : (uploadChatFile !== undefined ? t('roomFileAttachButtonLabel') : t('roomAttachImageAria'))}
                data-detail-attach-image=""
                data-image-disabled-reason={imageDisabledReason}
                style={{ ...GHOST_LINK_STYLE, padding: '0 6px', height: 28, flex: 'none' }}
                onClick={() => {
                  if (attachButtonDisabled) {
                    setError({ message: imageDisabledReason ?? fileDisabledReason ?? t('roomFileUnsupportedByBackend') })
                    return
                  }
                  fileInputRef.current?.click()
                }}
              >
                📎
              </Button>
            </>
          ) : null}
          <button
            type="button"
            style={{ ...styles.composerSubmit, ...(!canSubmit ? styles.composerSubmitDisabled : {}) }}
            data-composer-submit=""
            aria-label={mode === 'queue' ? t('composerQueueSubmit') : (mode === 'steer' || mode === 'steer-unsupported' ? t('composerSteer') : t('composerSend'))}
            title={mode === 'queue' ? t('composerQueueSubmit') : (mode === 'steer' || mode === 'steer-unsupported' ? t('composerSteer') : t('composerSend'))}
            disabled={!canSubmit}
            onClick={() => { void submit() }}
          >
            {COMPOSER_SEND_ARROW}
          </button>
        </div>
      </div>
      <div
        style={styles.composerFooterRow}
        data-composer-dock=""
        data-live-usage={isLiveUsage && usageVisible(usage) ? '' : undefined}
      >
        {mode !== 'queue' && steerAttachmentNotice !== undefined && error === undefined ? (
          <p role="status" style={{ ...styles.composerHint, color: 'var(--dsw-alias-state-error-primary)' }} data-detail-steer-attachment-notice="">
            {steerAttachmentNotice}
          </p>
        ) : null}
        {uploadChatImage !== undefined && imageDisabledReason !== undefined ? (
          <p style={styles.composerHint} data-detail-image-disabled-hint="">{imageDisabledReason}</p>
        ) : mode === 'steer-unsupported' ? (
          <p style={styles.composerHint} data-composer-unsupported="">{t('composerSteerUnsupported')}</p>
        ) : (
          <p style={styles.composerHint} data-composer-hint="">
            {t(mode === 'queue'
              ? 'composerQueueHint'
              : mode === 'steer'
                ? 'composerHintSteer'
                : chat.direct === true && chat.ownerSessionId !== undefined
                  ? 'composerHintSendDirect'
                  : botDisplayName !== undefined
                    ? (chat.groupId !== undefined ? 'composerHintBotGroupSync' : 'composerHintBotSolo')
                    : syncOwner
                      ? 'composerHintSendSync'
                      : 'composerHintSend')}
          </p>
        )}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flex: 'none' }}>
          {showSyncToggle ? (
            <label
              style={{ ...styles.composerSyncToggle, ...(syncOwner ? styles.composerSyncToggleActive : {}) }}
              title={t('composerSyncOwnerTitle')}
              data-composer-sync-owner=""
              data-sync-checked={syncOwner ? '' : undefined}
            >
              <input
                type="checkbox"
                style={styles.composerSyncCheckbox}
                data-composer-sync-checkbox=""
                checked={syncOwner}
                disabled={submitting}
                onChange={event => {
                  setSyncOwner(event.target.checked)
                  if (error !== undefined) setError(undefined)
                }}
              />
              <span>{t('composerSyncOwnerLabel')}</span>
            </label>
          ) : null}
          {usageVisible(usage) ? <UsageBar usage={usage} compact t={t} /> : null}
        </div>
      </div>
    </div>
  )
}

export interface ChatDetailBodyProps {
  readonly tabSignal?: AbortSignal
  readonly tabVisible: boolean
  readonly follow?: FollowTurn
  readonly chatId: string
  readonly source: DetailSource
  /** Omit all write controls (`StopTurnButton`, `ActionsMenu`, confirmation modal, composer) for read-only hosts like `main` (D44/D65/D85). */
  readonly readOnly?: boolean
  /**
   * Permit the bottom composer for ownerless standalone workbench chats (`direct: true && !ownerSessionId`, D96).
   * Always `false` in the right sidebar, which requires `currentSessionId === chat.ownerSessionId`.
   */
  readonly allowStandaloneDirect?: boolean
  /** Optional display title overriding the chat's own label/chatId (D100 UI review #3: Bot detail shows Bot name, never `chat-...`). */
  readonly titleOverride?: string
  /** Optional Group display name when viewing a Bot's group-dedicated session (`<组名> · <Bot 名>`, D103). */
  readonly groupNameOverride?: string
  /** Optional navigation breadcrumb rendered at the top of the fixed header (D101-F: `<Group> › <Bot>`). */
  readonly breadcrumb?: ReactNode
  /** Optional header action rendered beside the title (e.g. "Back to session" in `MainMonitor`). */
  readonly headerAction?: ReactNode
  /** Enable macOS desktop `data-window-drag` on the top header when mounted as a full-height workbench pane (D195). */
  readonly windowDragHeader?: boolean
  /** Optional sub-bar rendered inside the fixed header below the meta row (e.g. D100 Bot session switcher & settings). */
  readonly headerSubbar?: ReactNode
  /** Optional extra entries placed at the top of the header `⋯` menu (D100 UI review #3: folds low-frequency Bot actions). */
  readonly extraMenuEntries?: readonly MenuEntry[]
  readonly onExtraMenuSelect?: (id: string) => void
  /** Per-chat model/effort selector actions (1.3.0: moved from list cards into detail header). */
  readonly settings?: ChatSettingsActions
  /** The right-sidebar seat's DSH session id (D44/D85); composer mounts only when equal to `chat.ownerSessionId`. */
  readonly currentSessionId?: string
  readonly sendMessage?: (
    chatId: string,
    message: string,
    notifyOwner?: boolean,
    images?: readonly PanelGroupPostImage[],
    files?: readonly PanelGroupPostFile[],
  ) => Promise<{ readonly jobId?: string; readonly direct?: true }>
  readonly steerTurn?: (
    chatId: string,
    message: string,
    images?: readonly PanelGroupPostImage[],
    files?: readonly PanelGroupPostFile[],
  ) => Promise<{
    readonly queued: boolean
    readonly messageId?: string
    readonly deferredQueue?: true
    readonly queuedItem?: PanelQueuedSend
  }>
  readonly onCancelQueued?: (chatId: string, queueId: string) => Promise<{
    readonly cancelled: boolean
    readonly item?: PanelQueuedSend
  }>
  readonly onAckQueuedDrop?: (chatId: string, dropId: string) => Promise<void>
  readonly uploadChatImage?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string; readonly width?: number; readonly height?: number },
  ) => Promise<PanelGroupPostImage>
  readonly uploadChatFile?: (
    chatId: string,
    input: { readonly name: string; readonly mimeType: string; readonly base64: string },
  ) => Promise<PanelGroupPostFile>
  readonly readChatImage?: (chatId: string, path: string) => Promise<{ readonly mimeType: string; readonly dataUrl: string }>
  readonly openSession?: (sessionId: string) => void
  readonly close?: (chatId: string) => Promise<void>
  readonly purge?: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  readonly closeTab?: () => void
  /** D101-G: Open a file path inside the right-sidebar file viewer (only in right-sidebar tab). */
  readonly onOpenSidebarFile?: (absolutePath: string) => void
  /** D101-G: Open the read-only workbench file preview modal (only in standalone workbench). */
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  /** D153: Open read-only preview & download modal for a user-attached non-image file. */
  readonly onPreviewAttachment?: (target: WorkbenchAttachmentPreviewTarget) => void
  /** D101-G: Reveal/open a file path on the host OS via `session/openWorkspacePath`. */
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  /** D137: Global running Bot anchor pill stacked above JumpToBottomButton in the scroll viewport corner. */
  readonly floatingRunningAnchor?: ReactNode
  /** D165: Notifies parent shell when a direct-chat send fails after the user already switched away. */
  readonly onCrossChatSendFailed?: (originName: string) => void
  readonly t: PanelTranslate
}

/**
 * Shared chat detail body (D18/D58/D65/D85): used by the right-sidebar detail tab
 * (with write actions and direct composer when `seat === ownerSessionId`) and the
 * `main` full-width monitor (`readOnly: true`, zero write controls).
 */
export function ChatDetailBody({
  chatId, source, readOnly = false, allowStandaloneDirect = false, titleOverride, groupNameOverride, breadcrumb, headerAction, windowDragHeader = false, headerSubbar, extraMenuEntries, onExtraMenuSelect, settings, currentSessionId, sendMessage, steerTurn, onCancelQueued, onAckQueuedDrop, uploadChatImage, uploadChatFile, readChatImage, openSession, close, purge, closeTab, onOpenSidebarFile, onPreviewFile, onPreviewAttachment, onOpenWorkspacePath, floatingRunningAnchor, onCrossChatSendFailed, follow, tabSignal, tabVisible, t,
}: ChatDetailBodyProps): ReactNode {
  const snapshot = useSyncExternalStore(source.subscribe, source.getSnapshot)
  // At most ONE turn's process timeline is expanded across the whole conversation (D62 / D77 / D101-D).
  const [expandedProcessSeq, setExpandedProcessSeq] = useState<number | undefined>(undefined)
  // D105 Bot Full Session process-first: latest settled turn starts expanded unless user explicitly collapsed it.
  const [collapsedLatestSeq, setCollapsedLatestSeq] = useState<number | undefined>(undefined)
  const [fulls, setFulls] = useState<Readonly<Record<number, FullState>>>({})
  const [liveUsage, setLiveUsageRaw] = useState<TurnUsage | undefined>(undefined)
  const setLiveUsage = useCallback((next: TurnUsage | undefined) => {
    setLiveUsageRaw(prev => {
      if (prev === next) return prev
      if (prev !== undefined && next !== undefined && JSON.stringify(prev) === JSON.stringify(next)) return prev
      return next
    })
  }, [])
  const [pending, setPending] = useState(false)
  const [confirming, setConfirming] = useState<'delete' | 'delete-remote' | 'release' | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [lightboxImage, setLightboxImage] = useState<{ readonly src: string; readonly alt: string } | undefined>(undefined)
  const openLightbox = useCallback((src: string, alt: string) => { setLightboxImage({ src, alt }) }, [])
  const [botSettingsPopoverOpen, setBotSettingsPopoverOpen] = useState(false)
  const botSettingsPopoverRef = useRef<HTMLDivElement>(null)
  const [optimisticPost, setOptimisticPost] = useState<OptimisticUserPost | undefined>(undefined)
  const optimisticSeqRef = useRef(0)
  useEffect(() => {
    setBotSettingsPopoverOpen(false)
    setOptimisticPost(undefined)
  }, [chatId])
  useEffect(() => {
    if (!botSettingsPopoverOpen) return
    const handleOutside = (e: PointerEvent) => {
      if (botSettingsPopoverRef.current !== null && e.target instanceof Node && !botSettingsPopoverRef.current.contains(e.target)) {
        setBotSettingsPopoverOpen(false)
      }
    }
    document.addEventListener('pointerdown', handleOutside)
    return () => { document.removeEventListener('pointerdown', handleOutside) }
  }, [botSettingsPopoverOpen])
  const [liveTick, setLiveTick] = useState(0)
  const bumpLiveTick = useCallback(() => { setLiveTick(v => v + 1) }, [])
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
  const short = shortChatId(chatId)
  const chat = snapshot.chat
  const isBotDetail = chat?.botId !== undefined

  // Running turns open by default on entry to the detail tab (D46 2026-12-04; live toggle removed in 1.2.2).
  const running = snapshot.entries.find((item): item is RunningItem => item.kind === 'running')
  const [viewed, setViewed] = useState<RunningItem | undefined>(() => running)
  const liveHandoffRef = useRef<LiveHandoff | undefined>(undefined)
  const [settledHandoff, setSettledHandoff] = useState<{ readonly seq: number; readonly frame?: TextFrame; readonly expandedTools?: ReadonlySet<string> } | undefined>(undefined)
  const handleHandoffState = useCallback((state: LiveHandoff) => { liveHandoffRef.current = state }, [])
  const requested = useRef(new Set<number>())
  const loadFull = useCallback((item: TurnItem | UserPostItem) => {
    if (item.kind === 'user-post') {
      if (requested.current.has(item.seq) || !item.messageMore) return
    } else if (requested.current.has(item.seq) || (!item.messageMore && !item.outputMore && (item.blockCount ?? 0) === 0 && item.hasMeta !== true)) {
      return
    }
    requested.current.add(item.seq)
    setFulls(current => ({ ...current, [item.seq]: { status: 'loading' } }))
    source.loadEntry(item.seq).then(
      entry => setFulls(current => ({ ...current, [item.seq]: { status: 'ready', entry } })),
      (error: unknown) => setFulls(current => ({ ...current, [item.seq]: { status: 'error', message: failure(error) } })),
    )
  }, [source])

  // Continuous chronological flow (D101-D Supplement 3): oldest -> newest, zero EarlierHistory/FocalTurn splitting.
  const historyItems = useMemo(
    () => snapshot.entries.filter((item): item is HistoryItem => item.kind !== 'running'),
    [snapshot.entries],
  )
  const persistedUserPostSeqs = useMemo(() => {
    const seqs = new Set<number>()
    for (const item of historyItems) {
      if (item.kind === 'user-post') seqs.add(item.seq)
    }
    return seqs
  }, [historyItems])
  const firstTurnTitle = useMemo(() => {
    const firstMsg = historyItems.find(
      (item): item is TurnItem | UserPostItem => (item.kind === 'user-post' || item.kind === 'turn') && item.message.trim() !== '',
    )
    if (firstMsg === undefined) return undefined
    const cleaned = cleanPreview(firstMsg.message, { maxLines: 1, maxChars: 42 }).trim()
    return cleaned === '' ? undefined : cleaned
  }, [historyItems])
  const latestTurn = useMemo(() => {
    for (let i = historyItems.length - 1; i >= 0; i -= 1) {
      const item = historyItems[i]
      if (item?.kind === 'turn') return item
    }
    return undefined
  }, [historyItems])
  const matched = viewed && historyItems.find((item): item is TurnItem => item.kind === 'turn' && item.startedAt === viewed.startedAt)
  const workspaces: RunningItem[] = []
  if (viewed && !matched && viewed.startedAt !== running?.startedAt) workspaces.push(viewed)
  if (running && running.startedAt !== matched?.startedAt) workspaces.push(running)

  const lastSeq = historyItems.at(-1)?.seq ?? 0
  // Reconcile optimistic pending user bubble synchronously so ZERO frames show both pending & persisted/running bubbles (D135 D).
  const isOptimisticSuperseded = optimisticPost !== undefined && (
    historyItems.some(item => (
      item.kind === 'user-post'
      || item.kind === 'turn'
      || (item.kind === 'event' && item.event === 'reconnect-failed')
    ) && item.seq > optimisticPost.afterSeq)
    || (running !== undefined && running.userPostSeq === undefined && running.startedAt >= optimisticPost.at - 5000)
  )
  useEffect(() => {
    if (isOptimisticSuperseded) setOptimisticPost(undefined)
  }, [isOptimisticSuperseded])
  const visibleOptimisticPost = isOptimisticSuperseded ? undefined : optimisticPost

  const chatVirtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  const chatScroll = useContinuousChatScroll({
    resetKey: chatId,
    ready: snapshot.status !== 'loading',
    tailSignal: `${historyItems.length}:${lastSeq}:${workspaces.length}:${liveTick}:${visibleOptimisticPost?.localId ?? ''}`,
    itemCount: historyItems.length + (visibleOptimisticPost === undefined ? 0 : 1),
    freezeTail: expandedProcessSeq !== undefined,
    virtualized: true,
  })

  type ChatFlowEntry =
    | { readonly kind: 'history'; readonly item: HistoryItem; readonly idx: number }
    | { readonly kind: 'optimistic-user-post'; readonly item: OptimisticUserPost }
    | { readonly kind: 'workspace'; readonly item: RunningItem }

  const chatFlowItems = useMemo<readonly ChatFlowEntry[]>(() => {
    const out: ChatFlowEntry[] = historyItems.map((item, idx) => ({ kind: 'history', item, idx }))
    if (visibleOptimisticPost !== undefined) {
      out.push({ kind: 'optimistic-user-post', item: visibleOptimisticPost })
    }
    for (const item of workspaces) out.push({ kind: 'workspace', item })
    return out
  }, [historyItems, visibleOptimisticPost, workspaces])

  // Auto-clear expandedProcessSeq if its turn disappears (e.g. session reset/reload).
  useEffect(() => {
    if (expandedProcessSeq === undefined) return
    if (!historyItems.some(item => item.kind === 'turn' && item.seq === expandedProcessSeq)) {
      setExpandedProcessSeq(undefined)
    }
  }, [expandedProcessSeq, historyItems])

  // Track unseen turns arriving while tail-follow is frozen by an expanded process row.
  const frozenBaselineSeqRef = useRef<number | undefined>(undefined)
  const prevExpandedSeqRef = useRef<number | undefined>(undefined)
  if (expandedProcessSeq !== undefined && prevExpandedSeqRef.current === undefined) {
    frozenBaselineSeqRef.current = lastSeq
  } else if (expandedProcessSeq === undefined && prevExpandedSeqRef.current !== undefined) {
    frozenBaselineSeqRef.current = undefined
  }
  prevExpandedSeqRef.current = expandedProcessSeq
  const frozenNewTurns = useMemo(() => {
    if (expandedProcessSeq === undefined || frozenBaselineSeqRef.current === undefined) return 0
    const baseline = frozenBaselineSeqRef.current
    let count = 0
    for (const item of historyItems) {
      if (item.kind === 'turn' && item.seq > baseline) count += 1
    }
    return count
  }, [expandedProcessSeq, historyItems])

  const scrollChatToBottom = useCallback(() => {
    setExpandedProcessSeq(undefined)
    chatScroll.scrollToBottom()
  }, [chatScroll])

  // Open newly observed running turns (after initial loading fetch or when a new turn begins).
  useLayoutEffect(() => {
    if (running === undefined || snapshot.status === 'gone') return
    if (viewed?.startedAt === running.startedAt) return
    if (viewed !== undefined && !matched) return
    setViewed(running)
  }, [running, viewed, matched, snapshot.status])
  // Hand off live workspace into its settled turn row seamlessly, preserving expanded tools & last frame (1.3.1).
  useLayoutEffect(() => {
    if (!matched || snapshot.status === 'gone') return
    const carried = liveHandoffRef.current?.startedAt === matched.startedAt ? liveHandoffRef.current : undefined
    setSettledHandoff({
      seq: matched.seq,
      frame: carried?.frame,
      expandedTools: carried?.expandedTools,
    })
    if (carried?.expandedTools !== undefined && carried.expandedTools.size > 0) {
      setExpandedProcessSeq(matched.seq)
    }
    setViewed(undefined)
    loadFull(matched)
  }, [matched, snapshot.status, loadFull])
  // Auto-load full output/meta/blocks for the latest settled turn when truncated on disk OR in Bot Full Session process-first mode (D105).
  useEffect(() => {
    if (latestTurn === undefined || snapshot.status === 'gone') return
    if (latestTurn.outputMore || latestTurn.hasMeta === true || (isBotDetail && (latestTurn.blockCount ?? 0) > 0)) {
      loadFull(latestTurn)
    }
  }, [isBotDetail, latestTurn, snapshot.status, loadFull])

  // Effective single expanded turn seq across the whole chat (at most 1 per D62/D77).
  const activeExpandedSeq = expandedProcessSeq !== undefined
    ? expandedProcessSeq
    : (isBotDetail && workspaces.length === 0 && latestTurn !== undefined && collapsedLatestSeq !== latestTurn.seq && (latestTurn.blockCount ?? 0) > 0)
      ? latestTurn.seq
      : undefined

  const expandedProcessSeqRef = useRef<number | undefined>(expandedProcessSeq)
  expandedProcessSeqRef.current = expandedProcessSeq
  const toggleProcess = useCallback((item: TurnItem) => {
    const isDefaultLatest = isBotDetail && workspaces.length === 0 && latestTurn?.seq === item.seq
    if (isDefaultLatest) {
      if (expandedProcessSeqRef.current !== undefined) {
        setExpandedProcessSeq(undefined)
        setCollapsedLatestSeq(undefined)
        loadFull(item)
        return
      }
      setCollapsedLatestSeq(prev => {
        const reopening = prev === item.seq
        if (reopening) loadFull(item)
        return reopening ? undefined : item.seq
      })
      return
    }
    setExpandedProcessSeq(prev => {
      const opening = prev !== item.seq
      if (opening) {
        loadFull(item)
        if (latestTurn !== undefined) setCollapsedLatestSeq(latestTurn.seq)
      }
      return opening ? item.seq : undefined
    })
  }, [isBotDetail, latestTurn, loadFull, workspaces.length])

  const now = snapshot.fetchedAt ?? 0

  // D105: Lift latest usage (live frame -> latest loaded full entry -> host-projected chat.latestUsage) into composer dock.
  const latestFullEntry = latestTurn !== undefined ? fulls[latestTurn.seq] : undefined
  const latestSettledUsage = latestFullEntry?.status === 'ready' && latestFullEntry.entry.kind === 'turn'
    ? latestFullEntry.entry.usage
    : settledHandoff?.seq === latestTurn?.seq
      ? settledHandoff?.frame?.usage
      : undefined
  const dockUsage = liveUsage ?? latestSettledUsage ?? chat?.latestUsage

  const estimateChatItemSize = useCallback((index: number): number => {
    const entry = chatFlowItems[index]
    if (entry === undefined) return 180
    if (entry.kind === 'workspace') return 220
    if (entry.kind === 'optimistic-user-post') return 72
    if (entry.item.kind === 'event') return 36
    if (entry.item.kind === 'user-post') return 72
    return activeExpandedSeq === entry.item.seq ? 420 : 200
  }, [activeExpandedSeq, chatFlowItems])

  const getChatItemKey = useCallback((index: number): string => {
    const entry = chatFlowItems[index]
    if (entry === undefined) return String(index)
    if (entry.kind === 'workspace') return `ws:${entry.item.startedAt}`
    if (entry.kind === 'optimistic-user-post') return `pending-user-post:${entry.item.localId}`
    if (entry.item.kind === 'event') return `event:${entry.item.seq}`
    if (entry.item.kind === 'user-post') return `user-post:${entry.item.seq}`
    return `turn:${entry.item.seq}`
  }, [chatFlowItems])

  const locateChatFlowIndex = useCallback((index: number) => {
    if (index < 0 || index >= chatFlowItems.length) return
    const key = getChatItemKey(index)
    chatVirtualizerRef.current?.scrollToIndex(index, { align: 'center' })
    triggerFlash(key)
  }, [chatFlowItems.length, getChatItemKey, triggerFlash])

  const chatRailItems = useMemo<readonly FlowTurnRailItem[]>(() => (
    chatFlowItems.map(entry => {
      if (entry.kind === 'workspace') {
        return {
          key: `ws:${entry.item.startedAt}`,
          label: t('dotTitleRunning'),
          preview: cleanPreview(entry.item.message, { maxLines: 2 }),
          tone: 'running',
          weight: 220,
        }
      }
      if (entry.kind === 'optimistic-user-post') {
        return {
          key: `pending-user-post:${entry.item.localId}`,
          label: t('composerSend'),
          preview: cleanPreview(entry.item.message, { maxLines: 2 }),
          tone: 'post',
          weight: 48,
        }
      }
      if (entry.item.kind === 'event') {
        return {
          key: `event:${entry.item.seq}`,
          label: entry.item.event === 'reconnect-failed' ? t('stopError') : t('eventSessionLost'),
          tone: entry.item.event === 'reconnect-failed' ? 'error' : 'warning',
          weight: 48,
        }
      }
      if (entry.item.kind === 'user-post') {
        return {
          key: `user-post:${entry.item.seq}`,
          label: `#${entry.item.seq}`,
          preview: cleanPreview(entry.item.message, { maxLines: 2 }),
          tone: 'post',
          weight: 48,
        }
      }
      const turn = entry.item
      const tone: FlowTurnRailItem['tone'] = turn.stopReason === 'error'
        ? 'error'
        : turn.stopReason === 'aborted'
          ? 'warning'
          : 'reply'
      return {
        key: `turn:${turn.seq}`,
        label: `#${turn.seq}`,
        preview: cleanPreview(turn.message || turn.output, { maxLines: 2 }),
        tone,
        weight: Math.min(360, Math.max(96, Math.round((turn.output.length + turn.message.length) / 6))),
      }
    })
  ), [chatFlowItems, t])

  const renderChatItem = useCallback((index: number): ReactNode => {
    const entry = chatFlowItems[index]
    if (entry === undefined) return null
    if (entry.kind === 'optimistic-user-post') {
      const pendingPost = entry.item
      return (
        <DetailUserPostRow
          chatId={chatId}
          pending
          at={pendingPost.at}
          message={pendingPost.message}
          images={pendingPost.images}
          files={pendingPost.files}
          now={now || pendingPost.at}
          readChatImage={readChatImage}
          onPreviewAttachment={onPreviewAttachment}
          onOpenLightbox={openLightbox}
          t={t}
        />
      )
    }
    if (entry.kind === 'workspace') {
      const item = entry.item
      const key = `ws:${item.startedAt}`
      return (
        <RunningWorkspace
          item={item}
          t={t}
          now={now}
          chatId={chatId}
          follow={follow}
          signal={tabSignal}
          scrollRootRef={chatScroll.scrollRef}
          tabVisible={tabVisible}
          noLongerRunning={item.startedAt !== running?.startedAt}
          cwd={chat?.cwd}
          ungroupedProcess={isBotDetail}
          flashHighlight={flashKey === key}
          onHandoffState={handleHandoffState}
          onLiveUsage={setLiveUsage}
          onLiveActivity={bumpLiveTick}
        />
      )
    }
    const { item, idx } = entry
    if (item.kind === 'event') {
      return <EventRow item={item} now={now} backendDisplay={chat?.backendDisplay ?? chat?.backend} t={t} />
    }
    if (item.kind === 'user-post') {
      const key = `user-post:${item.seq}`
      return (
        <DetailUserPostRow
          chatId={chatId}
          seq={item.seq}
          at={item.at}
          message={item.message}
          messageMore={item.messageMore}
          full={fulls[item.seq]}
          images={item.images}
          files={item.files}
          now={now}
          flashHighlight={flashKey === key}
          readChatImage={readChatImage}
          onPreviewAttachment={onPreviewAttachment}
          onOpenLightbox={openLightbox}
          onLoadFull={() => { loadFull(item) }}
          t={t}
        />
      )
    }
    const key = `turn:${item.seq}`
    const suppressUserRow = item.userPostSeq !== undefined && persistedUserPostSeqs.has(item.userPostSeq)
    return (
      <ContinuousTurnRow
        chatId={chatId}
        item={item}
        now={now}
        full={fulls[item.seq]}
        processExpanded={activeExpandedSeq === item.seq}
        processFirst={isBotDetail}
        flashHighlight={flashKey === key}
        isLastTurn={idx === historyItems.length - 1 && workspaces.length === 0}
        suppressUserRow={suppressUserRow}
        fallbackFrame={settledHandoff?.seq === item.seq
          ? settledHandoff.frame
          : liveHandoffRef.current !== undefined && liveHandoffRef.current.startedAt === item.startedAt
            ? liveHandoffRef.current.frame
            : undefined}
        initialOpenTools={settledHandoff?.seq === item.seq
          ? settledHandoff.expandedTools
          : liveHandoffRef.current !== undefined && liveHandoffRef.current.startedAt === item.startedAt
            ? liveHandoffRef.current.expandedTools
            : undefined}
        cwd={chat?.cwd}
        readChatImage={readChatImage}
        onOpenLightbox={openLightbox}
        onToggleProcess={toggleProcess}
        onLoadFull={loadFull}
        t={t}
      />
    )
  }, [activeExpandedSeq, bumpLiveTick, chat?.backend, chat?.backendDisplay, chat?.cwd, chatFlowItems, chatId, chatScroll.scrollRef, flashKey, follow, fulls, handleHandoffState, historyItems.length, isBotDetail, loadFull, now, openLightbox, persistedUserPostSeqs, readChatImage, running?.startedAt, settledHandoff, setLiveUsage, t, tabSignal, tabVisible, toggleProcess, workspaces.length])

  if (snapshot.status === 'gone') {
    return (
      <section style={styles.root} aria-label={short}>
        <div style={styles.scrollBody} data-detail-scroll="">
          <div style={styles.centered}>
            <p style={styles.subheading}>{t('goneTitle')}</p>
            <p style={styles.notice}>{t('goneBody')}</p>
            {closeTab !== undefined && <Button size="sm" variant="outline" onClick={closeTab}>{t('closeTab')}</Button>}
          </div>
        </div>
      </section>
    )
  }

  const run = (action: (id: string) => Promise<void>, afterwards?: () => void): void => {
    setPending(true)
    setActionError(undefined)
    action(chatId).then(
      () => { void source.refresh(); afterwards?.() },
      (error: unknown) => { setActionError(panelActionError(error, t)) },
    ).finally(() => { setPending(false) })
  }

  const unloaded = snapshot.total - historyItems.length
  const inFlightSince = running?.startedAt ?? chat?.inFlight?.startedAt
  const backend = chat !== undefined && (chat.backendCount ?? 1) > 1 && chat.backend !== undefined ? (chat.backendDisplay ?? chat.backend) : undefined
  const turns = chat?.turnCount === undefined ? t('noValue') : String(chat.turnCount)
  const cwdMeta: ReactNode = chat === undefined
    ? null
    : chat.direct === true
      ? <span key="cwd" data-detail-cwd="" title={chat.cwd}>{shortenDisplayPath(chat.cwd)}</span>
      : cwdName(chat.cwd)
  const metaItems: readonly ReactNode[] = chat === undefined
    ? []
    : inFlightSince === undefined
      ? [
        ...(backend === undefined ? [] : [backend]),
        t('turns', { count: turns }),
        formatTurnTime(t, { at: chat.lastActive }, now),
        cwdMeta,
      ]
      : [
        ...(backend === undefined ? [] : [backend]),
        <LiveElapsed key="elapsed" startedAt={inFlightSince} now={now} t={t} label="inFlightFor" />,
        cwdMeta,
      ]
  // DESIGN-SYSTEM §八.3 + S1 (D107) + R1 3C:
  // - Bot detail shows `<Group> · <Bot>` (or `<Bot>` while ungrouped; zero private-chat wording).
  // - Untitled chats with turns prefer the first turn's cleaned summary over raw `chat-*` IDs.
  const isCompactBotHeader = chat?.botId !== undefined && titleOverride !== undefined && titleOverride !== ''
  const activeGroupName = chat?.groupId !== undefined ? (groupNameOverride ?? chat.groupName) : undefined
  const resolvedFallbackName = chat?.role ?? chat?.label ?? chat?.title ?? firstTurnTitle ?? chatName(chat, chatId)
  const headingDisplay: ReactNode = isCompactBotHeader && titleOverride !== undefined
    ? activeGroupName !== undefined && activeGroupName !== ''
      ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0 }} data-detail-scope="group-sync">
            <span>{activeGroupName}</span>
            <MetaDot style={META_DOT_COMPACT_STYLE} />
            <span>{titleOverride}</span>
          </span>
        )
      : (
          <span data-detail-scope="ungrouped">{titleOverride}</span>
        )
    : titleOverride !== undefined && titleOverride !== ''
      ? titleOverride
      : chat?.role !== undefined && chat.role !== '' && chat.instance !== undefined && chat.instance !== ''
        ? (
            <>
              {chat.role}
              <MetaDot style={META_DOT_COMPACT_STYLE} data-detail-instance-sep="" />
              <span style={styles.headingInstance} data-detail-instance={chat.instance}>{chat.instance}</span>
            </>
          )
        : resolvedFallbackName
  return (
    <section style={styles.root} aria-label={t('viewDetail', { chatId: short })} data-chat-id={chatId}>
      <MarkdownCompactStyle />
      <header
        style={isCompactBotHeader ? styles.headerBarCompact : styles.headerBar}
        data-detail-offscreen={!tabVisible ? '' : undefined}
        data-window-drag={windowDragHeader ? '' : undefined}
      >
        {!isCompactBotHeader ? breadcrumb : null}
        <div style={styles.header}>
          <div style={styles.identity}>
            {isCompactBotHeader ? breadcrumb : null}
            {chat === undefined || (isCompactBotHeader && inFlightSince === undefined && chatDotState(chat, false) === 'done') ? null : (
              <ChatStateDot state={chatDotState(chat, running !== undefined)} still={!tabVisible} />
            )}
            <h2
              style={styles.heading}
              title={titleOverride ?? identityHint(t, chat, chatId)}
              data-detail-heading=""
              data-breadcrumb-current={isCompactBotHeader && breadcrumb !== undefined ? '' : undefined}
            >
              {headingDisplay}
            </h2>
            {isCompactBotHeader && chat !== undefined ? (
              <span style={styles.inlineMeta} title={chat.cwd} data-meta="">
                <MetaDot style={META_DOT_COMPACT_STYLE} data-meta-sep="" />
                <span data-detail-cwd="" data-meta-item="">{cwdName(chat.cwd)}</span>
              </span>
            ) : null}
            {chat?.direct === true && chat.botId === undefined ? (
              <Tag tone="neutral">
                <span data-direct-badge="" title={t(chat.ownerSessionId !== undefined ? 'companionDirectBadgeTitle' : 'directChatBadgeTitle')}>
                  {t('directChatBadge')}
                </span>
              </Tag>
            ) : null}
          </div>
          <div style={styles.headerActions}>
            {headerAction}
            {isCompactBotHeader && !readOnly && settings !== undefined && chat !== undefined ? (
              <div ref={botSettingsPopoverRef} style={{ position: 'relative', display: 'inline-flex' }} data-chat-settings="">
                <button
                  type="button"
                  style={styles.compactSettingsTrigger}
                  data-bot-settings-trigger=""
                  aria-label={t('sessionSettings')}
                  aria-expanded={botSettingsPopoverOpen}
                  aria-haspopup="dialog"
                  title={[chat.currentModel, chat.currentEffort].filter(Boolean).join(' / ') || t('sessionSettings')}
                  onClick={() => { setBotSettingsPopoverOpen(v => !v) }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                    {chat.currentModel ?? t('sessionSettings')}
                  </span>
                  {chat.currentEffort !== undefined && chat.currentEffort !== '' ? (
                    <>
                      <MetaDot style={META_DOT_COMPACT_STYLE} />
                      <span style={{ flex: 'none', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' }}>{chat.currentEffort}</span>
                    </>
                  ) : null}
                  <IconChevronDownOutlineRegular size={12} />
                </button>
                {botSettingsPopoverOpen ? (
                  <div style={styles.compactSettingsPopover} role="dialog" aria-label={t('sessionSettings')}>
                    <ChatSettingsForm key={chat.connectionId ?? 'released'} chat={chat} actions={settings} t={t} />
                  </div>
                ) : null}
              </div>
            ) : null}
            {!readOnly && close !== undefined && inFlightSince !== undefined && chat?.active === true ? (
              <StopTurnButton key={inFlightSince} disabled={pending} onStop={() => { run(close) }} t={t} />
            ) : null}
            {!readOnly && close !== undefined && purge !== undefined ? (
              <ActionsMenu t={t} disabled={pending || chat === undefined} canRelease={chat?.active === true} inFlight={inFlightSince !== undefined}
                extraEntries={extraMenuEntries}
                onExtraSelect={onExtraMenuSelect}
                onRelease={() => {
                  // Releasing cancels an in-flight turn: ask first. An idle chat releases at once.
                  if (inFlightSince === undefined) run(close)
                  else setConfirming('release')
                }}
                onDelete={() => { setConfirming('delete') }}
                canDeleteRemote={chat?.remoteDelete === 'supported'} onDeleteRemote={() => { setConfirming('delete-remote') }} />
            ) : null}
          </div>
        </div>
        {chat === undefined
          ? (snapshot.status === 'loading' ? <p style={styles.notice}>{t('loading')}</p> : null)
          : (
            <>
              {!isCompactBotHeader ? (
                <p style={styles.meta} title={formatTurnTimeTitle(t, inFlightSince === undefined ? { at: chat.lastActive } : { startedAt: inFlightSince }, now)} data-meta>
                  {metaItems.map((entry, idx) => (
                    <Fragment key={idx}>
                      {idx > 0 && <MetaDot data-meta-sep="" />}
                      <span style={styles.metaItem} data-meta-item="">{entry}</span>
                    </Fragment>
                  ))}
                </p>
              ) : null}
              {headerSubbar}
              {!isCompactBotHeader && !readOnly && settings !== undefined ? (
                <ChatSettings key={chat.connectionId ?? 'released'} chat={chat} actions={settings} t={t} />
              ) : null}
              {chat.direct === true && chat.ownerSessionId !== undefined && chat.mainContextUnavailable === true ? (
                <p style={styles.companionNotice} data-main-context-unavailable="">
                  {t('companionMainContextUnavailable')}
                </p>
              ) : null}
            </>
          )}
      </header>
      <div style={styles.bodyWrap} data-chat-following-tail={chatScroll.followingTail ? '' : undefined}>
        <div
          ref={chatScroll.scrollRef}
          className={chatRailItems.length >= 2 ? 'acp-flow-scroll-rail' : undefined}
          style={{ ...styles.scrollBody, ...(chatScroll.followingTail ? { overflowAnchor: 'none' } : {}) }}
          data-detail-scroll=""
          onScroll={chatScroll.onScroll}
        >
          {snapshot.status === 'error' && snapshot.error !== undefined
            ? <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error })}</p>
            : null}
          {actionError === undefined ? null : <p role="alert" style={styles.error}>{actionError}</p>}
          {unloaded > 0 ? (
            <LoadOlderBar
              label={t('roomLoadOlder')}
              onClick={() => {
                chatScroll.markPrepending()
                void source.loadMore()
              }}
            />
          ) : null}
          {historyItems.length === 0 && workspaces.length === 0 && visibleOptimisticPost === undefined && snapshot.status !== 'loading' ? (
            <p style={styles.empty}>{t('noTurns')}</p>
          ) : null}
          <AcpMarkdownLinks
            cwd={chat?.cwd ?? ''}
            chatId={chatId}
            onOpenSidebarFile={onOpenSidebarFile}
            onPreviewFile={onPreviewFile}
            onOpenWorkspacePath={onOpenWorkspacePath}
            t={t}
          >
            {chatFlowItems.length > 0 ? (
              <VirtualizedFlowList
                count={chatFlowItems.length}
                scrollRef={chatScroll.scrollRef}
                estimateSize={estimateChatItemSize}
                getItemKey={getChatItemKey}
                renderItem={renderChatItem}
                gap={20}
                overscan={5}
                paddingEnd={48}
                followBottom={chatScroll.followingTail && expandedProcessSeq === undefined}
                jumpNonce={chatScroll.jumpNonce}
                resetKey={chatId}
                tailSignal={`${chatFlowItems.length}:${lastSeq}:${liveTick}:${visibleOptimisticPost?.localId ?? ''}`}
                virtualizerRef={chatVirtualizerRef}
                dataAttributes={{ 'data-chat-flow': '' }}
              />
            ) : null}
          </AcpMarkdownLinks>
        </div>
        <FlowTurnRail
          items={chatRailItems}
          scrollRef={chatScroll.scrollRef}
          virtualizerRef={chatVirtualizerRef}
          onNavigate={locateChatFlowIndex}
          t={t}
        />
        <FloatingViewportCorner>
          {floatingRunningAnchor}
          <JumpToBottomButton
            stacked
            visible={!chatScroll.followingTail || frozenNewTurns > 0}
            badge={frozenNewTurns > 0 ? t('roomNewRepliesBadge', { count: frozenNewTurns }) : undefined}
            onClick={scrollChatToBottom}
            t={t}
          />
        </FloatingViewportCorner>
      </div>
      {!readOnly && chat !== undefined && (sendMessage !== undefined || steerTurn !== undefined) && (
        (currentSessionId !== undefined && chat.ownerSessionId === currentSessionId)
        || (allowStandaloneDirect && (
          (chat.direct === true && (chat.ownerSessionId === undefined || chat.ownerSessionId.trim() === ''))
          || (chat.botId !== undefined && chat.botId !== '')
        ))
      ) ? (
        <DetailComposer
          chatId={chatId}
          chat={chat}
          botDisplayName={isCompactBotHeader ? titleOverride : undefined}
          inFlight={inFlightSince !== undefined}
          allowQueuedFallback={allowStandaloneDirect}
          entriesReady={snapshot.status === 'ready'}
          historyEntries={snapshot.entries}
          usage={dockUsage}
          isLiveUsage={liveUsage !== undefined}
          sendMessage={sendMessage}
          steerTurn={steerTurn}
          onCancelQueued={onCancelQueued}
          onAckQueuedDrop={onAckQueuedDrop}
          uploadChatImage={uploadChatImage}
          uploadChatFile={uploadChatFile}
          openSession={openSession}
          onBeforeSend={({ message: nextMsg, images: nextImages, files: nextFiles }) => {
            optimisticSeqRef.current += 1
            setOptimisticPost({
              localId: `opt-${Date.now()}-${optimisticSeqRef.current}`,
              message: nextMsg,
              at: Date.now(),
              ...(nextImages !== undefined && nextImages.length > 0 ? { images: nextImages } : {}),
              ...(nextFiles !== undefined && nextFiles.length > 0 ? { files: nextFiles } : {}),
              afterSeq: lastSeq,
            })
            scrollChatToBottom()
          }}
          onSendFailed={() => {
            setOptimisticPost(undefined)
          }}
          onCrossChatSendFailed={onCrossChatSendFailed}
          onSubmitted={() => {
            scrollChatToBottom()
            void source.refresh()
          }}
          t={t}
        />
      ) : usageVisible(dockUsage) ? (
        <div
          style={styles.readOnlyUsageDock}
          data-composer-dock=""
          data-live-usage={liveUsage !== undefined ? '' : undefined}
        >
          <UsageBar usage={dockUsage} compact t={t} />
        </div>
      ) : null}
      {!readOnly && close !== undefined && purge !== undefined && (
        <Modal open={confirming !== undefined} onClose={() => { setConfirming(undefined) }} closeLabel={t('dismiss')}
          title={t(confirming === 'release' ? 'stopTurnConfirmTitle' : confirming === 'delete-remote' ? 'remoteDeleteTitle' : 'confirmTitle', { chatId: titleOverride ?? short, backend: chat?.backendDisplay ?? chat?.backend ?? '' })}
          description={t(confirming === 'release' ? 'releaseConfirmBody' : confirming === 'delete-remote' ? 'remoteDeleteBody' : 'confirmBody', { backend: chat?.backendDisplay ?? chat?.backend ?? '' })}
          footer={(
            <>
              <Button variant="outline" data-modal-autofocus onClick={() => { setConfirming(undefined) }}>{t('cancel')}</Button>
              <Button variant="primary" onClick={() => {
                const kind = confirming
                setConfirming(undefined)
                if (kind === 'release') run(close)
                else if (kind === 'delete-remote') run(async id => { await purge(id, true) }, closeTab)
                else run(async id => { await purge(id) }, closeTab)
              }}>{t(confirming === 'release' ? 'stopTurn' : confirming === 'delete-remote' ? 'remoteDeleteMenu' : 'delete')}</Button>
            </>
          )} />
      )}
      {lightboxImage !== undefined ? (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          labels={{ dialog: t('roomImageLightboxLabel'), close: t('dismiss') }}
          onClose={() => { setLightboxImage(undefined) }}
        />
      ) : null}
    </section>
  )
}

/**
 * Render the detail tab of the chat its address names.
 * @param props - the data-source factory, commands, the tab-info hook, and copy.
 * @returns the detail body.
 */
export function ChatDetail({ useTabInfo, features, sourceFor, settings, currentSessionId, sendMessage, steerTurn, openSession, close, purge, promoteChat, openWorkbenchBot, followTurn, t }: ChatDetailProps): ReactNode {
  const { tab } = useTabInfo()
  const chatId = parseChatAddress(tab.contentId)
  if (chatId === undefined) {
    return <section style={styles.root}><div style={styles.scrollBody} data-detail-scroll=""><p role="alert" style={styles.error}>{t('goneTitle')}</p></div></section>
  }
  const tabVisible = tab.visible !== false
  const openSidebarFile = typeof (tab.actions as { openResource?: (uri: string) => void }).openResource === 'function'
    ? (absPath: string) => {
        const encoded = absPath.startsWith('/') ? encodeURI(absPath) : `/${encodeURI(absPath)}`
        ;(tab.actions as { openResource: (uri: string) => void }).openResource(`file://${encoded}`)
      }
    : undefined
  return <PanelFeatureGate source={features} t={t}>{() =>
    <ChatDetailTabInner
      chatId={chatId}
      source={sourceFor(chatId)}
      tabSignal={tab.signal}
      tabVisible={tabVisible}
      follow={tabVisible ? followTurn : undefined}
      settings={settings}
      currentSessionId={currentSessionId}
      sendMessage={sendMessage}
      steerTurn={steerTurn}
      openSession={openSession}
      close={close}
      purge={purge}
      promoteChat={promoteChat}
      openWorkbenchBot={openWorkbenchBot}
      onOpenSidebarFile={openSidebarFile}
      closeTab={() => { tab.actions.close() }}
      t={t}
    />
  }</PanelFeatureGate>
}

function PromotedReadOnlyMenu({ onOpenWorkbench, t }: { readonly onOpenWorkbench: () => void; readonly t: PanelTranslate }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      align="end"
      items={[{ id: 'open-workbench', label: t('promoteChatGoWorkbench') }]}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'open-workbench') onOpenWorkbench()
      }}
      anchor={(
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('moreActions')}
          aria-haspopup="menu"
          aria-expanded={open}
          data-detail-more-actions=""
          data-promoted-detail-menu=""
          style={{ padding: '0 6px', minWidth: 26 }}
          onClick={() => { setOpen(v => !v) }}
        >
          ⋯
        </Button>
      )}
    />
  )
}

function ChatDetailTabInner({
  chatId,
  source,
  tabSignal,
  tabVisible,
  follow,
  settings,
  currentSessionId,
  sendMessage,
  steerTurn,
  openSession,
  close,
  purge,
  promoteChat,
  openWorkbenchBot,
  onOpenSidebarFile,
  closeTab,
  t,
}: {
  readonly chatId: string
  readonly source: DetailSource
  readonly tabSignal?: AbortSignal
  readonly tabVisible: boolean
  readonly follow?: FollowTurn
  readonly settings?: ChatSettingsActions
  readonly currentSessionId?: string
  readonly sendMessage?: ChatDetailInjected['sendMessage']
  readonly steerTurn?: ChatDetailInjected['steerTurn']
  readonly openSession?: ChatDetailInjected['openSession']
  readonly close: ChatDetailInjected['close']
  readonly purge: ChatDetailInjected['purge']
  readonly promoteChat?: ChatDetailInjected['promoteChat']
  readonly openWorkbenchBot?: ChatDetailInjected['openWorkbenchBot']
  readonly onOpenSidebarFile?: (absPath: string) => void
  readonly closeTab: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [promoteOpen, setPromoteOpen] = useState(false)
  const [promotedToast, setPromotedToast] = useState<{ readonly botId: string; readonly chatId: string; readonly name: string } | undefined>(undefined)
  const snap = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const chat = snap.chat
  // D178 / D179 (M1): Once promoted to a Bot, a 1.x detail tab becomes strictly read-only
  // (no composer, no Release/Delete/Settings) with a clear top banner & Workbench-only `⋯` menu.
  const promotedBotId = (chat?.botId !== undefined && chat.botId !== '' ? chat.botId : undefined) ?? promotedToast?.botId
  const isPromoted = promotedBotId !== undefined
  const canPromote = !isPromoted && promoteChat !== undefined && chat !== undefined
  const extraMenuEntries = useMemo<readonly MenuEntry[] | undefined>(() => (
    canPromote ? [{ id: 'promote-to-bot', label: t('promoteChatMenu') }] : undefined
  ), [canPromote, t])
  const handleExtraSelect = useCallback((id: string) => {
    if (id === 'promote-to-bot') setPromoteOpen(true)
  }, [])
  const promotedHeaderAction = isPromoted && openWorkbenchBot !== undefined ? (
    <PromotedReadOnlyMenu
      onOpenWorkbench={() => { openWorkbenchBot(promotedBotId, chatId) }}
      t={t}
    />
  ) : undefined
  const promotedBanner = isPromoted ? (
    <div
      role="status"
      data-promoted-bot-banner={promotedBotId}
      data-promote-success-banner={promotedToast !== undefined ? '' : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        flexWrap: 'wrap',
        marginTop: 6,
        padding: '6px 10px',
        borderRadius: 8,
        border: '0.5px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        fontSize: FONT_SIZE_SMALL,
        color: 'var(--dsw-alias-label-primary)',
      }}
    >
      <span>{promotedToast !== undefined ? t('promoteChatSuccessToast', { name: promotedToast.name }) : t('promoteChatReadOnlyBanner')}</span>
      {openWorkbenchBot !== undefined ? (
        <Button
          size="sm"
          variant="ghost"
          style={GHOST_LINK_STYLE}
          data-promote-open-workbench=""
          onClick={() => { openWorkbenchBot(promotedBotId, chatId) }}
        >
          {t('promoteChatGoWorkbench')}
        </Button>
      ) : null}
    </div>
  ) : undefined
  return (
    <>
      <ChatDetailBody
        key={chatId}
        readOnly={isPromoted}
        chatId={chatId}
        source={source}
        tabSignal={tabSignal}
        tabVisible={tabVisible}
        follow={follow}
        settings={isPromoted ? undefined : settings}
        currentSessionId={currentSessionId}
        sendMessage={isPromoted ? undefined : sendMessage}
        steerTurn={isPromoted ? undefined : steerTurn}
        openSession={openSession}
        close={isPromoted ? undefined : close}
        purge={isPromoted ? undefined : purge}
        headerAction={promotedHeaderAction}
        extraMenuEntries={isPromoted ? undefined : extraMenuEntries}
        onExtraMenuSelect={isPromoted ? undefined : handleExtraSelect}
        headerSubbar={promotedBanner}
        onOpenSidebarFile={onOpenSidebarFile}
        closeTab={closeTab}
        t={t}
      />
      {promoteChat !== undefined && !isPromoted ? (
        <PromoteChatModal
          open={promoteOpen}
          chat={chat}
          onPromote={async (targetId, input) => {
            const res = await promoteChat(targetId, input)
            setPromoteOpen(false)
            setPromotedToast({ botId: res.bot.id, chatId: res.chat.chatId, name: res.bot.name })
            void source.refresh()
          }}
          onClose={() => { setPromoteOpen(false) }}
          t={t}
        />
      ) : null}
    </>
  )
}

/** No-op subscription used by {@link ChatDetailTitleText} while its tab is hidden, avoiding background polling (D77). */
const NOOP_SUBSCRIBE = (): (() => void) => () => {}

/**
 * Chip title of a detail tab: the chat's label, else its short id.
 * @param props - the data-source factory and the tab-info hook.
 * @returns the title text.
 */
export function ChatDetailTitle({ useTabInfo, sourceFor, features }: Pick<ChatDetailProps, 'useTabInfo' | 'sourceFor' | 'features'>): ReactNode {
  const { tab } = useTabInfo()
  const chatId = parseChatAddress(tab.contentId)
  if (chatId === undefined) return tab.contentId
  const visible = tab.visible !== false
  return <PanelFeatureGate source={features} fallback={shortChatId(chatId)}>{() =>
    <ChatDetailTitleText chatId={chatId} source={sourceFor(chatId)} visible={visible} />
  }</PanelFeatureGate>
}

function ChatDetailTitleText({ chatId, source, visible }: { readonly chatId: string; readonly source: DetailSource; readonly visible: boolean }): ReactNode {
  const subscribe = visible ? source.subscribe : NOOP_SUBSCRIBE
  const label = useSyncExternalStore(subscribe, () => source.getSnapshot().chat?.label)
  return label ?? shortChatId(chatId)
}
