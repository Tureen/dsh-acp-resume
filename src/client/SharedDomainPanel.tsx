/**
 * Read-only Group Shared Domain right panel (`SharedDomainPanel`) and lightweight
 * reply-footer activity chips (`RoomActivityChips`) for D101-B / D101-C.
 *
 * Hard invariants:
 * - Strictly read-only for humans: ZERO text inputs, ZERO create/edit forms.
 * - Safety escape hatch ONLY: `⋯` Menu -> `Modal(tone="warning")` to clear a board or
 *   permanently purge a toxic/corrupt task (zero editing).
 * - Performance (D62 / D77): folded sections & collapsed boards UNMOUNT children
 *   (never `display: none`); static `StateDot` (`still`, D56); lazy icon construction
 *   (Lesson 14 — never read primitive icons at module top level).
 * - Typography & lint (D88): zero bare font sizes, zero literal middle-dot characters.
 *
 * @module dsh-acp-resume/client/SharedDomainPanel
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { BotAvatar, type BotAvatarBadgeKind } from './bot-avatar.tsx'
import { DetailMarkdown } from './detail-markdown.tsx'
import { AcpMarkdownLinks, type OpenWorkspacePathFn, type WorkbenchFilePreviewRequest } from './markdown-links.tsx'
import {
  resolveTaskHandoffTarget,
  resolveTaskPrerequisite,
} from '../task-handoff-target.ts'
import type {
  GroupDomainSourceFace,
  PanelGroupBoard,
  PanelGroupBoardEntry,
  PanelGroupHandoff,
  PanelGroupHandoffPolicy,
  PanelGroupRelayChain,
  PanelGroupRelayNode,
  PanelGroupReplyPost,
  PanelGroupTask,
  PanelGroupTurnActivity,
  PanelGroupUserAsk,
} from './face.ts'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  CARD_BORDER,
  CARD_RADIUS,
  CARD_SURFACE,
  DISCLOSURE_TITLE_CLASS,
  DisclosureRow,
  FONT_SIZE_BODY,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
  IconSparkleRegular,
  META_DOT_INLINE_STYLE,
  Menu,
  MetaDot,
  Modal,
  StateDot,
  Tag,
  cleanPreview,
  type MenuEntry,
  type StateDotState,
} from './panel-chrome.tsx'
import { formatPanelDuration, formatTurnTime, formatTurnTimeTitle } from './panel-time.ts'

export interface SharedDomainHighlight {
  readonly kind: 'task' | 'board' | 'handoff'
  readonly id: string
  readonly nonce: number
}

function formatBackendUnavailableDetail(detail: string | undefined, t: PanelTranslate): string {
  if (detail === 'auth-required') return t('roomHandoffErrorBackendAuth')
  if (detail === 'command-changed') return t('roomHandoffErrorBackendCommandChanged')
  if (detail === 'not-installed') return t('roomHandoffErrorBackendNotInstalled')
  return t('roomHandoffErrorBackendUnready')
}

// Lesson 14: build official icon nodes lazily inside render, never at module top level.
let cachedIcons: { readonly sparkle: ReactNode; readonly more: ReactNode; readonly chevronDown: ReactNode } | undefined
function domainIcons(): { readonly sparkle: ReactNode; readonly more: ReactNode; readonly chevronDown: ReactNode } {
  if (cachedIcons === undefined) {
    cachedIcons = {
      sparkle: <IconSparkleRegular size={13} />,
      more: <IconEllipsisOutlineRegular size={13} />,
      chevronDown: <IconChevronDownOutlineRegular size={13} />,
    }
  }
  return cachedIcons
}

const styles = {
  panel: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    minWidth: 0,
    background: 'var(--dsw-alias-bg-base)',
    boxSizing: 'border-box',
    overflow: 'hidden',
  },
  panelWide: {
    width: 'clamp(288px, 22vw, 400px)',
    flex: 'none',
    borderLeft: CARD_BORDER,
  },
  panelCompact: {
    width: 248,
    flex: 'none',
    borderLeft: CARD_BORDER,
  },
  panelFull: {
    flex: 1,
    width: '100%',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 48,
    padding: '0 12px',
    borderBottom: CARD_BORDER,
    flex: 'none',
    minWidth: 0,
    boxSizing: 'border-box',
  },
  headerTitles: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  heading: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  subHint: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    overflowX: 'clip',
    overscrollBehaviorY: 'none',
    padding: '8px 10px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    boxSizing: 'border-box',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    minWidth: 0,
  },
  sectionBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    paddingLeft: 2,
    minWidth: 0,
  },
  sectionSubtitle: {
    margin: '0 0 2px 2px',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  emptyText: {
    margin: '2px 4px',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-tertiary)',
  },
  errorRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '6px 8px',
    borderRadius: 8,
    border: CARD_BORDER,
    background: CARD_SURFACE,
  },
  errorText: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-state-error-primary)',
  },
  itemCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    minWidth: 0,
    boxSizing: 'border-box',
  },
  taskAccentDoing: {
    borderLeftWidth: 2,
    borderLeftStyle: 'solid',
    borderLeftColor: 'var(--dsw-alias-state-business-primary)',
  },
  taskAccentBlocked: {
    borderLeftWidth: 2,
    borderLeftStyle: 'solid',
    borderLeftColor: 'var(--dsw-alias-state-warn-primary)',
    background: undefined,
  },
  taskAccentTodo: {
    border: 'none',
    borderBottom: CARD_BORDER,
    borderRadius: 0,
    background: 'transparent',
    padding: '6px 4px',
  },
  taskAccentDone: {
    border: 'none',
    borderBottom: CARD_BORDER,
    borderRadius: 0,
    background: 'transparent',
  },
  boardTierBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    minWidth: 0,
  },
  boardTierLabel: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '15px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  boardTierLabelPitfall: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '15px',
    color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary))',
  },
  boardCurrentText: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-primary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  boardTierList: {
    margin: 0,
    paddingLeft: 14,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
  },
  boardDoneItem: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-tertiary)',
    overflowWrap: 'anywhere',
  },
  boardPitfallItem: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-secondary)',
    overflowWrap: 'anywhere',
  },
  memoryBox: {
    margin: 0,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-secondary)',
    overflowWrap: 'anywhere',
    maxHeight: 220,
    overflowY: 'auto',
    overflowX: 'hidden',
    overscrollBehaviorY: 'auto',
    fontFamily: 'inherit',
  },
  taskDoneCompactCard: {
    padding: '5px 8px 5px 9px',
    gap: 3,
  },
  taskDoneCompactRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  taskDoneCheck: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--dsw-alias-state-success-primary, var(--dsw-alias-state-business-primary))',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 700,
    lineHeight: '16px',
  },
  taskDoneTitleSingle: {
    flex: 1,
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 400,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  kanbanProgressRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '2px 2px 4px',
    minWidth: 0,
  },
  kanbanProgressTrack: {
    flex: 1,
    minWidth: 0,
    height: 4,
    borderRadius: 999,
    background: 'var(--dsw-alias-border-l2)',
    overflow: 'hidden',
  },
  kanbanProgressFill: {
    height: '100%',
    borderRadius: 999,
    background: 'var(--dsw-alias-state-success-primary, var(--dsw-alias-state-business-primary))',
    transition: 'width 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
  },
  kanbanProgressCount: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
  },
  kanbanGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    minWidth: 0,
  },
  kanbanGroupHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '2px 2px 0',
    minWidth: 0,
  },
  kanbanGroupLabel: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-tertiary)',
    letterSpacing: '0.01em',
  },
  kanbanGroupCount: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
  },
  itemCardBlocked: {
    borderColor: 'var(--dsw-alias-state-warn-primary, var(--dsw-alias-border-l2))',
  },
  itemCardHighlighted: {
    outline: '1.5px solid var(--dsw-alias-brand-primary, var(--dsw-alias-link))',
    outlineOffset: 1,
  },
  itemHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    minWidth: 0,
  },
  taskDotWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 17,
    flex: 'none',
  },
  taskToggleBtn: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 3,
    padding: 0,
    border: 'none',
    background: 'transparent',
    textAlign: 'left',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    cursor: 'pointer',
    color: 'inherit',
  },
  taskTitleRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 5,
    minWidth: 0,
  },
  taskTitleClamped: {
    flex: 1,
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-primary)',
    overflowWrap: 'anywhere',
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
  },
  taskTitleExpanded: {
    flex: 1,
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-primary)',
    overflowWrap: 'anywhere',
  },
  taskDetailClamped: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-label-secondary)',
    overflowWrap: 'anywhere',
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 1,
  },
  taskBlockedDetailClamped: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary))',
    overflowWrap: 'anywhere',
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 1,
  },
  taskDetailExpandedBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    maxHeight: 240,
    overflowY: 'auto',
    overflowX: 'hidden',
    overscrollBehaviorY: 'auto',
    minWidth: 0,
  },
  taskDetail: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  taskBlockedDetail: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary))',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  metaLine: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'nowrap',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
    overflow: 'hidden',
  },
  metaName: {
    flex: '0 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  metaExtra: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
  },
  iconBtn: {
    height: 22,
    minWidth: 22,
    padding: '0 4px',
    flex: 'none',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  boardTitleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    flex: 1,
    minWidth: 0,
  },
  boardOwner: {
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  boardTime: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
  },
  emptyBoardRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 4px',
    borderRadius: 0,
    border: 'none',
    background: 'transparent',
    minWidth: 0,
    boxSizing: 'border-box',
  },
  emptyBoardOwner: {
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  emptyBoardLabel: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    whiteSpace: 'nowrap',
  },
  boardLinkBtn: {
    ...GHOST_LINK_STYLE,
    padding: 0,
  },
  boardPreview: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-line',
    overflowWrap: 'anywhere',
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 4,
  },
  // D114 D1: Natural flow with zero nested vertical/horizontal scrollbars on board markdown blocks.
  // Use `overflowX: 'clip'` (not `'hidden'`) so CSS Overflow spec keeps `overflowY: 'visible'` without upgrading it to `'auto'`.
  boardBody: {
    minWidth: 0,
    overflowX: 'clip',
    overflowY: 'visible',
    fontSize: FONT_SIZE_BODY,
  },
  // D114 D1: 6-line (~108px) collapsed viewport for long board `current` status (`clip` prevents programmatic scrollIntoView drift).
  boardCurrentClamped: {
    minWidth: 0,
    maxHeight: 112,
    overflow: 'clip',
  },
  // D116 §2: Permanent right-rail top decision center ("待你拍板 (N)") — merges pending handoffs + blocked tasks.
  decisionSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minWidth: 0,
  },
  decisionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  decisionTitle: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
  },
  decisionCount: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    color: 'var(--dsw-alias-state-warn-label)',
    fontVariantNumeric: 'tabular-nums',
  },
  decisionCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    borderLeft: '2px solid var(--dsw-alias-state-warn-primary)',
    minWidth: 0,
    boxSizing: 'border-box',
  },
  decisionCardHighlighted: {
    borderColor: 'var(--dsw-alias-state-business-primary)',
    borderLeftColor: 'var(--dsw-alias-state-warn-primary)',
  },
  decisionTopRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    minWidth: 0,
  },
  decisionRoute: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: 1,
  },
  decisionKindPrefixAsk: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    padding: '0 5px',
    borderRadius: 4,
    color: 'var(--dsw-alias-state-warn-label)',
    background: 'var(--dsw-alias-state-warn-background-muted, rgba(245, 158, 11, 0.14))',
  },
  decisionKindPrefixHandoff: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    padding: '0 5px',
    borderRadius: 4,
    color: 'var(--dsw-alias-label-secondary)',
    background: 'var(--dsw-alias-fill-secondary)',
  },
  userAskOptionsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 5,
    minWidth: 0,
  },
  userAskOptionBtn: {
    maxWidth: '100%',
    height: 'auto',
    minHeight: 24,
    padding: '3px 8px',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    whiteSpace: 'normal',
    textAlign: 'left',
  },
  decisionTime: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  decisionIntentRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    minWidth: 0,
  },
  decisionIntent: {
    margin: 0,
    flex: 1,
    minWidth: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  decisionStructuredBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    minWidth: 0,
  },
  decisionSummaryLine: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
    overflowWrap: 'anywhere',
  },
  decisionContextLine: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
    overflowWrap: 'anywhere',
  },
  decisionDeliverableLine: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
    overflowWrap: 'anywhere',
  },
  decisionBoardCurrentLine: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    overflowWrap: 'anywhere',
  },
  decisionTagRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
  },
  decisionActionsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  decisionStatusNote: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    flex: '1 1 120px',
    minWidth: 0,
  },
  decisionUnavailableNote: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-state-error-primary)',
    flex: '1 1 120px',
    minWidth: 0,
  },
  decisionMetaNote: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  decisionSectionHighlighted: {
    outline: '1px solid var(--dsw-alias-state-warn-primary)',
    outlineOffset: 3,
    borderRadius: 10,
  },
  // D116 Block C: Tier-2 persistent attention notices (member error/abort, 2h cap, ignored handoffs) — calm, zero modals/flashing.
  attentionSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    paddingBottom: 12,
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
    minWidth: 0,
  },
  attentionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  attentionTitle: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 600,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-secondary)',
  },
  attentionCount: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-state-error-primary)',
  },
  attentionCountCalm: {
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  attentionCard: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    padding: '7px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    borderLeft: '2px solid var(--dsw-alias-state-error-primary)',
    background: 'transparent',
    minWidth: 0,
  },
  attentionCardCalm: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    padding: '7px 10px',
    borderRadius: 8,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    borderLeft: '2px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    background: 'transparent',
    minWidth: 0,
  },
  attentionTrailing: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 4,
    flex: 'none',
  },
  attentionDisableBtn: {
    ...GHOST_LINK_STYLE,
    padding: '0 4px',
    fontSize: FONT_SIZE_MICRO,
    height: 20,
    color: 'var(--dsw-alias-label-secondary)',
  },
  attentionDismissAllBtn: {
    ...GHOST_LINK_STYLE,
    marginLeft: 'auto',
    padding: '0 4px',
    fontSize: FONT_SIZE_MICRO,
    height: 20,
    color: 'var(--dsw-alias-label-secondary)',
  },
  upgradePromptCard: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    padding: '7px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    minWidth: 0,
    boxSizing: 'border-box',
  },
  upgradePromptText: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-secondary)',
    flex: '1 1 130px',
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  upgradePromptActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    flex: 'none',
  },
  attentionTextWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    flex: 1,
  },
  attentionLead: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  attentionSummary: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  attentionJumpBtn: {
    border: 'none',
    background: 'transparent',
    padding: 0,
    margin: 0,
    textAlign: 'left',
    cursor: 'pointer',
    color: 'inherit',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    flex: 1,
  },
  subFoldWrap: {
    marginTop: 2,
    minWidth: 0,
  },
  modalBody: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-secondary)',
  },
  modalFooter: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 14,
  },
  chipsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
    marginBottom: 4,
    minWidth: 0,
  },
  chipBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    height: 22,
    padding: '0 6px',
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    border: 'none',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    cursor: 'pointer',
    textAlign: 'left',
    transition: 'background var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, ease), color var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, ease)',
  },
  chipBtnBlocked: {
    background: 'var(--dsw-alias-state-warn-tertiary)',
    color: 'var(--dsw-alias-state-warn-label)',
    fontWeight: 500,
  },
  chipText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  taskHandoffRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginTop: 4,
    paddingTop: 4,
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    minWidth: 0,
  },
  taskHandoffApproved: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    lineHeight: '18px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  taskHandoffBtn: {
    height: 22,
    padding: '0 8px',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    flex: 'none',
  },
  taskHandoffErr: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-state-error-label)',
  },
  relaySection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    paddingBottom: 10,
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
  },
  relayHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  relayTitle: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  relayCount: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
  },
  relayCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    minWidth: 0,
  },
  relayCardActive: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: '0.5px solid var(--dsw-alias-state-info-secondary, var(--dsw-alias-border-l2))',
    background: CARD_SURFACE,
    minWidth: 0,
  },
  relayCardTop: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  relayCardTitle: {
    margin: 0,
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: 1,
  },
  relayCardMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    flexWrap: 'wrap',
  },
  relayNodesRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
    minWidth: 0,
  },
  relayNodeArrow: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-quaternary, var(--dsw-alias-label-tertiary))',
    userSelect: 'none',
    flex: 'none',
  },
  relayNodePill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    padding: '2px 6px',
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    minWidth: 0,
  },
  relayNodePillRunning: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    padding: '2px 6px',
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    border: '0.5px solid var(--dsw-alias-state-info-secondary, var(--dsw-alias-border-l2))',
    background: 'var(--dsw-alias-state-info-tertiary, var(--dsw-alias-bg-base))',
    color: 'var(--dsw-alias-label-primary)',
    fontWeight: 500,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    minWidth: 0,
  },
  relayNodePillWaiting: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    padding: '2px 6px',
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    border: '0.5px solid var(--dsw-alias-state-warn-secondary, var(--dsw-alias-border-l2))',
    background: 'var(--dsw-alias-state-warn-tertiary, var(--dsw-alias-bg-base))',
    color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary))',
    fontWeight: 500,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    minWidth: 0,
  },
  relayNodeBtn: {
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  relayNodeName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  relayNodeSuffix: {
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
    flex: 'none',
  },
  relayFoldBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 6px',
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    border: '0.5px dashed var(--dsw-alias-border-l2)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    cursor: 'pointer',
    flex: 'none',
  },
  relaySummary: {
    margin: 0,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
} satisfies Record<string, CSSProperties>

const RELAY_COMPLETED_TTL_MS = 5 * 60 * 1000
const RELAY_COLLAPSE_THRESHOLD = 5

/** Compact 6px static semantic dot for relay header & node pills (D56 / D211 M3: matches green/amber dot balance without 14px grey spinner ring). */
function RelayStatusDot({ state }: { readonly state: StateDotState }): ReactNode {
  const color = state === 'ongoing'
    ? 'var(--dsw-alias-state-business-primary)'
    : state === 'done'
      ? 'var(--dsw-alias-state-success-primary)'
      : state === 'warning'
        ? 'var(--dsw-alias-state-warn-primary)'
        : state === 'error'
          ? 'var(--dsw-alias-state-error-primary)'
          : 'var(--dsw-alias-label-quaternary, var(--dsw-alias-label-tertiary))'
  return (
    <span
      aria-hidden="true"
      data-relay-dot={state}
      style={{
        width: 6,
        height: 6,
        borderRadius: '50%',
        background: color,
        flex: 'none',
        display: 'inline-block',
      }}
    />
  )
}

function relayNodeDotState(state: PanelGroupRelayNode['state']): StateDotState {
  switch (state) {
    case 'running': return 'ongoing'
    case 'queued':
    case 'awaiting-approval': return 'warning'
    case 'error':
    case 'aborted': return 'error'
    case 'completed': return 'done'
  }
}

function relayChainTagTone(state: PanelGroupRelayChain['state']): 'warning' | 'neutral' {
  return state === 'queued' || state === 'awaiting-approval' ? 'warning' : 'neutral'
}

function relayChainStateLabel(state: PanelGroupRelayChain['state'], t: PanelTranslate): string {
  switch (state) {
    case 'running': return t('relayStateRunning')
    case 'queued': return t('relayStateQueued')
    case 'awaiting-approval': return t('relayStateAwaitingApproval')
    case 'completed': return t('relayStateCompleted')
  }
}

function taskDotState(status: PanelGroupTask['status']): StateDotState {
  switch (status) {
    case 'blocked': return 'warning'
    case 'doing': return 'ongoing'
    case 'done': return 'done'
    case 'todo': return 'idle'
  }
}

function taskStatusLabel(status: PanelGroupTask['status'], t: PanelTranslate): string {
  switch (status) {
    case 'blocked': return t('taskStatusBlocked')
    case 'doing': return t('taskStatusDoing')
    case 'done': return t('taskStatusDone')
    case 'todo': return t('taskStatusTodo')
  }
}

/**
 * Strip a redundant bare leading heading line (e.g. `## 结论` / `### Summary`) from
 * a collapsed 3-line board preview so all 3 lines carry actual substance instead of
 * spending line 1 on a section title; expanded Markdown keeps original content verbatim.
 */
function boardPreviewContent(content: string): string {
  const stripped = content.replace(/^\s*#{1,6}\s*(?:结论|核心结论|摘要|总结|Conclusion|Summary)\s*(?:\r?\n)+/i, '')
  return cleanPreview(stripped, { maxLines: 4, maxChars: 240 }) || cleanPreview(content, { maxLines: 4, maxChars: 240 }) || content
}

const BOARD_ENTRY_PREVIEW_CHARS = 120
const BOARD_CURRENT_FOLD_LINES = 6
const BOARD_CURRENT_FOLD_CHARS = 240

function isLongBoardEntry(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.includes('\n') || Array.from(trimmed).length > BOARD_ENTRY_PREVIEW_CHARS
}

/** D114 D1: Fold `current` when it exceeds the 6-line (~108px) one-screen scan budget. */
export function isLongBoardCurrent(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '') return false
  const lines = trimmed.split(/\r?\n/)
  return lines.length > BOARD_CURRENT_FOLD_LINES || Array.from(trimmed).length > BOARD_CURRENT_FOLD_CHARS
}

function BoardMarkdownBlock({
  text,
  cwd,
  chatId,
  onPreviewFile,
  onOpenWorkspacePath,
  t,
}: {
  readonly text: string
  readonly cwd: string
  readonly chatId: string
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  return (
    <div className="acp-board-tier-md" style={styles.boardBody} data-board-markdown="">
      <AcpMarkdownLinks
        cwd={cwd}
        chatId={chatId}
        onPreviewFile={onPreviewFile}
        onOpenWorkspacePath={onOpenWorkspacePath}
        t={t}
      >
        <DetailMarkdown text={text} variant="compact" t={t} />
      </AcpMarkdownLinks>
    </div>
  )
}

function BoardTierEntryItem({
  item,
  tier,
  cwd,
  chatId,
  expanded,
  onToggle,
  onPreviewFile,
  onOpenWorkspacePath,
  t,
}: {
  readonly item: PanelGroupBoardEntry
  readonly tier: 'done' | 'pitfall'
  readonly cwd: string
  readonly chatId: string
  readonly expanded: boolean
  readonly onToggle: (entryId: string) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  const long = isLongBoardEntry(item.text)
  const itemStyle = tier === 'pitfall' ? styles.boardPitfallItem : styles.boardDoneItem
  const dataAttr = tier === 'pitfall'
    ? { 'data-board-pitfall-entry': item.id }
    : { 'data-board-done-entry': item.id }

  if (!long || expanded) {
    return (
      <li style={itemStyle} {...dataAttr}>
        <BoardMarkdownBlock
          text={item.text}
          cwd={cwd}
          chatId={chatId}
          onPreviewFile={onPreviewFile}
          onOpenWorkspacePath={onOpenWorkspacePath}
          t={t}
        />
        {long ? (
          <div style={{ display: 'flex', justifyContent: 'flex-start', marginTop: 2 }}>
            <Button
              size="sm"
              variant="ghost"
              style={styles.boardLinkBtn}
              data-board-entry-toggle={item.id}
              onClick={() => { onToggle(item.id) }}
            >
              {t('boardCollapse')}
            </Button>
          </div>
        ) : null}
      </li>
    )
  }

  return (
    <li style={itemStyle} {...dataAttr}>
      <span style={styles.boardPreview} data-board-entry-preview={item.id}>
        {cleanPreview(item.text, { maxLines: 2, maxChars: BOARD_ENTRY_PREVIEW_CHARS }) || item.text}
      </span>
      <div style={{ display: 'flex', justifyContent: 'flex-start', marginTop: 2 }}>
        <Button
          size="sm"
          variant="ghost"
          style={styles.boardLinkBtn}
          data-board-entry-toggle={item.id}
          onClick={() => { onToggle(item.id) }}
        >
          {t('boardExpand')}
        </Button>
      </div>
    </li>
  )
}

const DONE_VISIBLE_LIMIT = 5

function taskAccentStyle(status: PanelGroupTask['status'], deleted: boolean): CSSProperties {
  if (deleted) return styles.taskAccentTodo
  switch (status) {
    case 'doing': return styles.taskAccentDoing
    case 'blocked': return styles.taskAccentBlocked
    case 'done': return styles.taskAccentDone
    case 'todo': return styles.taskAccentTodo
  }
}

const TaskItemCard = memo(function TaskItemCard({
  task,
  deleted,
  highlighted,
  justSettled = false,
  prerequisite,
  now,
  canPurge,
  handoffTarget,
  handoffApproved = false,
  handoffApproving = false,
  handoffError,
  onApproveHandoff,
  pendingDecisionHandoffId,
  onJumpToDecision,
  wakeTarget,
  wakeTargetUnavailableReason,
  reassignMembers,
  wakingTask = false,
  onWakeMember,
  onRequestPurge,
  onJumpToPost,
  cwd,
  chatId,
  onPreviewFile,
  onOpenWorkspacePath,
  t,
}: {
  readonly task: PanelGroupTask
  readonly deleted: boolean
  readonly highlighted: boolean
  readonly justSettled?: boolean
  /** Resolved prerequisite task info when `blockedOn` points to another task (D119 Phase 3.5). */
  readonly prerequisite?: { readonly title: string; readonly satisfied: boolean }
  readonly now: number
  readonly canPurge: boolean
  readonly handoffTarget?: { readonly chatId: string; readonly name: string; readonly busy: boolean }
  readonly handoffApproved?: boolean
  readonly handoffApproving?: boolean
  readonly handoffError?: string
  readonly onApproveHandoff?: (task: PanelGroupTask, targetChatId: string) => void
  /** D149 Scheme A: Linked active pending handoff id; renders a quiet "待拍板 ↗" link instead of a duplicate button. */
  readonly pendingDecisionHandoffId?: string
  readonly onJumpToDecision?: (handoffId: string) => void
  /** D149 Scheme A: Primary member to wake from Kanban (decoupled from pending handoffs). */
  readonly wakeTarget?: SharedDomainHandoffMember
  readonly wakeTargetUnavailableReason?: string
  /** D149 Scheme A: Other group members offered under `⋯` "改派给…" for todo/blocked tasks. */
  readonly reassignMembers?: readonly SharedDomainHandoffMember[]
  readonly wakingTask?: boolean
  readonly onWakeMember?: (task: PanelGroupTask, targetChatId: string) => void
  readonly onRequestPurge: (task: PanelGroupTask) => void
  readonly onJumpToPost?: (seq: number) => void
  readonly cwd?: string
  readonly chatId?: string
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const icons = domainIcons()
  const isWaitingPrerequisite = !deleted && prerequisite !== undefined && !prerequisite.satisfied
  const isSatisfiedPrerequisite = !deleted && prerequisite !== undefined && prerequisite.satisfied
  const statusLabel = isWaitingPrerequisite
    ? t('taskStatusWaiting')
    : isSatisfiedPrerequisite
      ? t('taskStatusTodo')
      : taskStatusLabel(task.status, t)
  const hasJump = task.sourcePostSeq !== undefined && onJumpToPost !== undefined
  const isDoneCompact = !deleted && task.status === 'done'

  const waitingLine = isWaitingPrerequisite
    ? t('taskWaitingOnLabel', { title: prerequisite.title })
    : isSatisfiedPrerequisite
      ? t('taskPrerequisiteDoneLabel', { title: prerequisite.title })
      : undefined
  const blockedLine = !deleted && task.status === 'blocked' && prerequisite === undefined && task.blockedReason !== undefined
    ? `${task.blockedReason}${task.blockedOn !== undefined ? ` (${t('taskBlockedOnLabel', { target: task.blockedOn })})` : ''}`
    : undefined
  const outcomeLine = !deleted && task.status === 'done' && task.outcome !== undefined
    ? t('taskOutcomeLabel', { text: task.outcome })
    : undefined
  const notesLine = !deleted && task.notes !== undefined && task.status !== 'done'
    ? task.notes
    : undefined
  const deletedLine = deleted
    ? `${t('taskDeletedByLabel', { name: task.deletedBy?.name ?? task.updatedBy.name })}${task.deleteReason !== undefined ? ` — ${task.deleteReason}` : ''}`
    : undefined

  // Collapsed overview shows at most 1 summary line (priority: deleted > waiting > blocked > outcome > notes).
  const collapsedSummary = deletedLine ?? waitingLine ?? blockedLine ?? outcomeLine ?? notesLine
  const collapsedSummaryPreview = collapsedSummary === undefined
    ? undefined
    : (cleanPreview(collapsedSummary, { maxLines: 1, maxChars: 140 }) || collapsedSummary)
  const collapsedIsBlocked = !deleted && blockedLine !== undefined
  const canExpand = (collapsedSummary !== undefined && collapsedSummary.length > 0) || task.title.length > 24

  const menuItems = useMemo<readonly MenuEntry[]>(() => {
    const out: MenuEntry[] = []
    if (canExpand) out.push({ id: 'toggle-detail', label: t(expanded ? 'taskCollapseDetail' : 'taskExpandDetail') })
    if (hasJump) out.push({ id: 'jump-post', label: t('sharedDomainJumpToPost') })
    const canOfferReassign = !deleted
      && (task.status === 'todo' || task.status === 'blocked')
      && !isWaitingPrerequisite
      && pendingDecisionHandoffId === undefined
      && onWakeMember !== undefined
      && reassignMembers !== undefined
      && reassignMembers.length > 0
    if (canOfferReassign) {
      if (out.length > 0) out.push({ type: 'separator', id: 'reassign-sep' })
      out.push({ type: 'label', id: 'reassign-label', text: t('taskReassignGroupLabel') })
      for (const member of reassignMembers) {
        out.push({
          id: `reassign:${member.chatId}`,
          label: t('taskReassignToAction', { name: member.name }),
          disabled: member.busy || wakingTask,
        })
      }
    }
    if (canPurge) {
      if (canOfferReassign) out.push({ type: 'separator', id: 'purge-sep' })
      out.push({ id: 'purge', label: t('taskPurgeAction'), danger: true })
    }
    return out
  }, [canExpand, canPurge, deleted, expanded, hasJump, isWaitingPrerequisite, onWakeMember, pendingDecisionHandoffId, reassignMembers, t, task.status, wakingTask])

  const visualStatus = prerequisite !== undefined ? 'todo' : task.status
  const cardStyle: CSSProperties = {
    ...styles.itemCard,
    ...taskAccentStyle(visualStatus, deleted),
    ...(isDoneCompact ? styles.taskDoneCompactCard : {}),
    ...(highlighted ? styles.itemCardHighlighted : {}),
  }

  const primaryName = !deleted && task.assigneeName !== undefined ? task.assigneeName : task.updatedBy.name
  const hasExtraActor = !deleted && task.assigneeName !== undefined && task.updatedBy.name !== task.assigneeName
  const actorTitle = hasExtraActor
    ? t('taskMetaParticipantsTitle', { assignee: task.assigneeName!, updater: task.updatedBy.name })
    : (!deleted && task.assigneeName !== undefined ? t('taskAssigneeLabel', { name: task.assigneeName }) : primaryName)

  const menuNode = menuItems.length > 0 ? (
    <Menu
      open={menuOpen}
      onClose={() => { setMenuOpen(false) }}
      portal
      autoFocus
      align="end"
      items={menuItems}
      onSelect={(id) => {
        setMenuOpen(false)
        if (id === 'toggle-detail') setExpanded(v => !v)
        else if (id === 'jump-post' && task.sourcePostSeq !== undefined) onJumpToPost?.(task.sourcePostSeq)
        else if (id.startsWith('reassign:')) onWakeMember?.(task, id.slice('reassign:'.length))
        else if (id === 'purge') onRequestPurge(task)
      }}
      anchor={(
        <Button
          size="sm"
          variant="ghost"
          className="acp-kanban-more-btn"
          style={styles.iconBtn}
          aria-label={t('sharedDomainMoreActionsAria')}
          data-domain-task-menu={task.id}
          data-kanban-more-visible=""
          onClick={() => { setMenuOpen(v => !v) }}
        >
          {icons.more}
        </Button>
      )}
    />
  ) : null

  if (isDoneCompact) {
    return (
      <div
        className={justSettled ? 'acp-kanban-settled' : undefined}
        style={cardStyle}
        data-domain-task={task.id}
        data-domain-task-status="done"
        data-domain-task-compact=""
        data-domain-task-settled={justSettled ? '' : undefined}
        data-domain-task-expanded={expanded ? task.id : undefined}
      >
        <div style={styles.taskDoneCompactRow}>
          <button
            type="button"
            style={{ ...styles.taskToggleBtn, flexDirection: 'row', alignItems: 'center', gap: 6 }}
            aria-expanded={canExpand ? expanded : undefined}
            data-domain-task-toggle={task.id}
            onClick={() => { if (canExpand) setExpanded(v => !v) }}
          >
            <span style={styles.taskDoneCheck} aria-label={statusLabel} title={statusLabel}>✓</span>
            <span
              style={expanded ? styles.taskTitleExpanded : styles.taskDoneTitleSingle}
              title={task.title}
              data-domain-task-title={task.id}
            >
              {task.title}
            </span>
          </button>
          <span
            style={styles.boardTime}
            title={formatTurnTimeTitle(t, { at: task.updatedAt }, now)}
          >
            {formatTurnTime(t, { at: task.updatedAt }, now)}
          </span>
          {menuNode}
        </div>
        {expanded ? (
          <div className="acp-rail-elevated-scroll" style={styles.taskDetailExpandedBox} data-domain-task-detail-full={task.id}>
            {outcomeLine !== undefined ? (
              <div style={styles.taskDetail} data-domain-task-outcome={task.id}>
                <BoardMarkdownBlock
                  text={outcomeLine}
                  cwd={cwd ?? '/'}
                  chatId={chatId ?? ''}
                  onPreviewFile={onPreviewFile}
                  onOpenWorkspacePath={onOpenWorkspacePath}
                  t={t}
                />
              </div>
            ) : null}
            <div style={styles.metaLine} data-domain-task-meta={task.id}>
              <span style={styles.metaName} title={actorTitle}>{primaryName}</span>
              {task.updatedBy.kind === 'bot' ? <Tag tone="neutral">{t('sharedDomainAiBadge')}</Tag> : null}
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  const isBlockedActive = !deleted && task.status === 'blocked' && prerequisite === undefined
  return (
    <div
      className={isBlockedActive ? 'acp-task-blocked-surface' : undefined}
      style={cardStyle}
      data-domain-task={task.id}
      data-domain-task-status={deleted ? 'deleted' : isWaitingPrerequisite ? 'waiting' : task.status}
      data-task-waiting-on={isWaitingPrerequisite ? (task.blockedOn ?? '') : undefined}
      data-domain-task-blocked-surface={isBlockedActive ? '' : undefined}
      data-domain-task-expanded={expanded ? task.id : undefined}
    >
      <div style={styles.itemHeader}>
        <button
          type="button"
          style={styles.taskToggleBtn}
          aria-expanded={canExpand ? expanded : undefined}
          data-domain-task-toggle={task.id}
          onClick={() => { if (canExpand) setExpanded(v => !v) }}
        >
          <div style={styles.taskTitleRow}>
            <span
              style={expanded ? styles.taskTitleExpanded : styles.taskTitleClamped}
              title={`${statusLabel} — ${task.title}`}
              data-domain-task-title={task.id}
            >
              {task.title}
            </span>
          </div>

          {!expanded && collapsedSummaryPreview !== undefined ? (
            <p
              style={collapsedIsBlocked ? styles.taskBlockedDetailClamped : styles.taskDetailClamped}
              data-domain-task-summary={task.id}
              data-domain-task-blocked-reason={collapsedIsBlocked ? task.id : undefined}
              data-domain-task-outcome={!deleted && outcomeLine !== undefined ? task.id : undefined}
            >
              {collapsedSummaryPreview}
            </p>
          ) : null}
        </button>

        {menuNode}
      </div>

      {/* D62 / D77: full task details mount ONLY while expanded (bounded scroll box). */}
      {expanded ? (
        <div className="acp-rail-elevated-scroll" style={styles.taskDetailExpandedBox} data-domain-task-detail-full={task.id}>
          {blockedLine !== undefined ? (
            <p style={styles.taskBlockedDetail} data-domain-task-blocked-reason={task.id}>{blockedLine}</p>
          ) : null}
          {outcomeLine !== undefined ? (
            <div style={styles.taskDetail} data-domain-task-outcome={task.id}>
              <BoardMarkdownBlock
                text={outcomeLine}
                cwd={cwd ?? '/'}
                chatId={chatId ?? ''}
                onPreviewFile={onPreviewFile}
                onOpenWorkspacePath={onOpenWorkspacePath}
                t={t}
              />
            </div>
          ) : null}
          {notesLine !== undefined ? (
            <div style={styles.taskDetail} data-domain-task-notes={task.id}>
              <BoardMarkdownBlock
                text={notesLine}
                cwd={cwd ?? '/'}
                chatId={chatId ?? ''}
                onPreviewFile={onPreviewFile}
                onOpenWorkspacePath={onOpenWorkspacePath}
                t={t}
              />
            </div>
          ) : null}
          {deletedLine !== undefined ? (
            <p style={styles.taskDetail}>{deletedLine}</p>
          ) : null}
        </div>
      ) : null}

      <div style={styles.metaLine} data-domain-task-meta={task.id}>
        <span style={styles.metaName} title={actorTitle}>{primaryName}</span>
        {hasExtraActor ? <span style={styles.metaExtra} title={actorTitle}>+1</span> : null}
        {task.updatedBy.kind === 'bot' ? <Tag tone="neutral">{t('sharedDomainAiBadge')}</Tag> : null}
        <MetaDot style={META_DOT_INLINE_STYLE} />
        <span
          style={styles.boardTime}
          title={formatTurnTimeTitle(t, { at: deleted ? (task.deletedAt ?? task.updatedAt) : task.updatedAt }, now)}
        >
          {formatTurnTime(t, { at: deleted ? (task.deletedAt ?? task.updatedAt) : task.updatedAt }, now)}
        </span>
      </div>

      {/* D149 Scheme A: Pending handoff shows a quiet jump link to top "待你拍板" (no duplicate button);
          non-pending todo/blocked tasks expose decoupled human-initiated "唤起 <负责人>" button;
          pre-D116 fallback remains when `onWakeMember` is absent and `handoffTarget` is supplied. */}
      {!deleted && (task.status === 'todo' || task.status === 'blocked') && !isWaitingPrerequisite ? (
        pendingDecisionHandoffId !== undefined ? (
          <div style={styles.taskHandoffRow} data-domain-task-handoff-row={task.id}>
            <Button
              size="sm"
              variant="ghost"
              style={styles.boardLinkBtn}
              data-domain-task-pending-link={task.id}
              onClick={() => { onJumpToDecision?.(pendingDecisionHandoffId) }}
            >
              {t('taskPendingDecisionLink')}
            </Button>
          </div>
        ) : onWakeMember !== undefined && wakeTarget !== undefined ? (
          <div style={styles.taskHandoffRow} data-domain-task-handoff-row={task.id}>
            <Button
              size="sm"
              variant={task.status === 'blocked' ? 'primary' : 'outline'}
              style={styles.taskHandoffBtn}
              disabled={wakeTarget.busy || wakeTargetUnavailableReason !== undefined || wakingTask}
              data-domain-task-wake={task.id}
              data-domain-task-wake-target={wakeTarget.chatId}
              data-domain-task-handoff-tone={task.status === 'blocked' ? 'primary' : 'outline'}
              onClick={() => { onWakeMember(task, wakeTarget.chatId) }}
            >
              {wakingTask
                ? t('taskWakingButton')
                : t('taskWakeButton', { name: wakeTarget.name })}
            </Button>
            {wakeTarget.busy ? (
              <p style={styles.decisionStatusNote} data-domain-task-wake-busy={task.id}>
                {t('roomHandoffErrorBusy', { name: wakeTarget.name })}
              </p>
            ) : wakeTargetUnavailableReason !== undefined ? (
              <p style={styles.decisionUnavailableNote} data-domain-task-wake-unavailable={task.id}>
                {t('roomHandoffErrorBackendUnavailable', {
                  name: wakeTarget.name,
                  detail: formatBackendUnavailableDetail(wakeTargetUnavailableReason, t),
                })}
              </p>
            ) : null}
          </div>
        ) : handoffTarget !== undefined && (handoffApproved || (!handoffTarget.busy && onApproveHandoff !== undefined)) ? (
          <div style={styles.taskHandoffRow} data-domain-task-handoff-row={task.id}>
            {handoffApproved ? (
              <span style={styles.taskHandoffApproved} data-domain-task-handoff-approved={task.id}>
                {t('roomHandoffApproved', { name: handoffTarget.name })}
              </span>
            ) : (
              <Button
                size="sm"
                variant={task.status === 'blocked' ? 'primary' : 'outline'}
                style={styles.taskHandoffBtn}
                disabled={handoffApproving}
                data-domain-task-handoff={task.id}
                data-domain-task-handoff-tone={task.status === 'blocked' ? 'primary' : 'outline'}
                onClick={() => { onApproveHandoff?.(task, handoffTarget.chatId) }}
              >
                {handoffApproving
                  ? t('roomHandoffApproving')
                  : t('roomHandoffTaskButton', { name: handoffTarget.name })}
              </Button>
            )}
          </div>
        ) : null
      ) : null}
      {handoffError !== undefined ? (
        <p style={styles.taskHandoffErr} role="alert" data-domain-task-handoff-error={task.id}>
          {handoffError}
        </p>
      ) : null}
    </div>
  )
})

const BOARD_DONE_VISIBLE_LIMIT = 3
const BOARD_PITFALL_VISIBLE_LIMIT = 2

const BoardMemberCard = memo(function BoardMemberCard({
  board,
  avatar,
  avatarBadge,
  cwd,
  expanded,
  highlighted,
  now,
  canClear,
  onToggleExpand,
  onRequestClear,
  onJumpToPost,
  onPreviewFile,
  onOpenWorkspacePath,
  t,
}: {
  readonly board: PanelGroupBoard
  readonly avatar?: string
  readonly avatarBadge?: BotAvatarBadgeKind
  readonly cwd?: string
  readonly expanded: boolean
  readonly highlighted: boolean
  readonly now: number
  readonly canClear: boolean
  readonly onToggleExpand: (chatId: string) => void
  readonly onRequestClear: (board: PanelGroupBoard) => void
  readonly onJumpToPost?: (seq: number) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly t: PanelTranslate
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const [currentExpanded, setCurrentExpanded] = useState(false)
  const currentToggleRef = useRef<HTMLButtonElement | null>(null)
  const [showAllDone, setShowAllDone] = useState(false)
  const [showAllPitfalls, setShowAllPitfalls] = useState(false)
  const [expandedEntryIds, setExpandedEntryIds] = useState<ReadonlySet<string>>(() => new Set())
  const handleCurrentEsc = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !currentExpanded) return
    event.stopPropagation()
    setCurrentExpanded(false)
    requestAnimationFrame(() => { currentToggleRef.current?.focus() })
  }, [currentExpanded])
  const toggleEntryExpanded = useCallback((entryId: string) => {
    setExpandedEntryIds(prev => {
      const next = new Set(prev)
      if (next.has(entryId)) next.delete(entryId)
      else next.add(entryId)
      return next
    })
  }, [])
  const icons = domainIcons()
  const entries: readonly PanelGroupBoardEntry[] = board.entries ?? []
  const hasTiered = entries.length > 0
  const isEmpty = !hasTiered && board.content.trim() === ''
  const hasJump = !isEmpty && board.sourcePostSeq !== undefined && onJumpToPost !== undefined
  const menuItems = useMemo<readonly MenuEntry[]>(() => {
    const out: MenuEntry[] = []
    if (hasJump) out.push({ id: 'jump-post', label: t('sharedDomainJumpToPost') })
    if (canClear && !isEmpty) out.push({ id: 'clear', label: t('boardClearAction'), danger: true })
    return out
  }, [canClear, hasJump, isEmpty, t])

  const tiered = useMemo(() => {
    let current: PanelGroupBoardEntry | undefined
    const done: PanelGroupBoardEntry[] = []
    const pitfalls: PanelGroupBoardEntry[] = []
    for (const e of entries) {
      if (e.kind === 'current' && current === undefined) current = e
      else if (e.kind === 'done') done.push(e)
      else if (e.kind === 'pitfall') pitfalls.push(e)
    }
    return { current, done, pitfalls }
  }, [entries])

  // D103 information density: empty boards collapse to a single quiet line instead of occupying a full card.
  if (isEmpty) {
    return (
      <div
        style={{ ...styles.emptyBoardRow, ...(highlighted ? styles.itemCardHighlighted : {}) }}
        title={t('boardOwnerWritable')}
        data-domain-board={board.chatId}
        data-domain-board-empty={board.chatId}
        data-board-highlighted={highlighted ? 'true' : undefined}
      >
        <BotAvatar botId={board.botId} chatId={board.chatId} name={board.authorName} avatar={avatar} size={16} badge={avatarBadge} still />
        <span style={styles.emptyBoardOwner} title={board.authorName}>{board.authorName}</span>
        <MetaDot style={META_DOT_INLINE_STYLE} />
        <span style={styles.emptyBoardLabel}>{t('boardEmpty')}</span>
      </div>
    )
  }

  const cardStyle: CSSProperties = {
    ...styles.itemCard,
    ...(highlighted ? styles.itemCardHighlighted : {}),
  }

  const visibleDone = showAllDone ? tiered.done : tiered.done.slice(0, BOARD_DONE_VISIBLE_LIMIT)
  const hiddenDoneCount = Math.max(0, tiered.done.length - visibleDone.length)
  const visiblePitfalls = showAllPitfalls ? tiered.pitfalls : tiered.pitfalls.slice(0, BOARD_PITFALL_VISIBLE_LIMIT)
  const hiddenPitfallCount = Math.max(0, tiered.pitfalls.length - visiblePitfalls.length)

  return (
    <div style={cardStyle} data-domain-board={board.chatId} data-board-highlighted={highlighted ? 'true' : undefined}>
      <div style={{ ...styles.itemHeader, alignItems: 'center' }} title={t('boardOwnerWritable')}>
        <div style={styles.boardTitleGroup}>
          <BotAvatar botId={board.botId} chatId={board.chatId} name={board.authorName} avatar={avatar} size={18} badge={avatarBadge} still />
          <span style={styles.boardOwner} title={board.authorName}>{board.authorName}</span>
          {board.updatedAt !== undefined ? (
            <>
              <MetaDot style={META_DOT_INLINE_STYLE} />
              <span
                style={styles.boardTime}
                data-board-updated-time={board.chatId}
                title={board.sourcePostSeq !== undefined
                  ? t('boardTimeWithSourceSeqTitle', {
                      time: formatTurnTimeTitle(t, { at: board.updatedAt }, now),
                      seq: board.sourcePostSeq,
                    })
                  : formatTurnTimeTitle(t, { at: board.updatedAt }, now)}
              >
                {formatTurnTime(t, { at: board.updatedAt }, now)}
              </span>
            </>
          ) : null}
        </div>
        {menuItems.length > 0 ? (
          <Menu
            open={menuOpen}
            onClose={() => { setMenuOpen(false) }}
            portal
            autoFocus
            align="end"
            items={menuItems}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'jump-post' && board.sourcePostSeq !== undefined) onJumpToPost?.(board.sourcePostSeq)
              else if (id === 'clear') onRequestClear(board)
            }}
            anchor={(
              <Button
                size="sm"
                variant="ghost"
                className="acp-kanban-more-btn"
                style={styles.iconBtn}
                aria-label={t('sharedDomainMoreActionsAria')}
                data-domain-board-menu={board.chatId}
                data-kanban-more-visible=""
                onClick={() => { setMenuOpen(v => !v) }}
              >
                {icons.more}
              </Button>
            )}
          />
        ) : null}
      </div>

      {hasTiered ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-domain-board-tiered={board.chatId}>
          {tiered.current !== undefined ? (() => {
            const longCurrent = isLongBoardCurrent(tiered.current.text)
            const clamped = longCurrent && !currentExpanded
            return (
              <div
                style={styles.boardTierBlock}
                className="acp-board-current-md"
                data-board-tier-current={board.chatId}
                data-board-current-expanded={longCurrent ? (currentExpanded ? 'true' : 'false') : undefined}
                onKeyDown={longCurrent && currentExpanded ? handleCurrentEsc : undefined}
              >
                <span style={styles.boardTierLabel}>{t('boardTierCurrent')}</span>
                <div
                  className={clamped ? 'acp-board-current-clamped' : undefined}
                  style={clamped ? styles.boardCurrentClamped : undefined}
                  data-board-current-clamped={clamped ? board.chatId : undefined}
                >
                  <BoardMarkdownBlock
                    text={tiered.current.text}
                    cwd={cwd ?? '/'}
                    chatId={board.chatId}
                    onPreviewFile={onPreviewFile}
                    onOpenWorkspacePath={onOpenWorkspacePath}
                    t={t}
                  />
                </div>
                {longCurrent ? (
                  <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                    <Button
                      ref={currentToggleRef}
                      size="sm"
                      variant="ghost"
                      style={styles.boardLinkBtn}
                      aria-expanded={currentExpanded}
                      data-board-current-toggle={board.chatId}
                      onClick={() => { setCurrentExpanded(v => !v) }}
                    >
                      {currentExpanded ? t('boardCollapse') : t('boardExpand')}
                    </Button>
                  </div>
                ) : null}
              </div>
            )
          })() : null}
          {tiered.done.length > 0 ? (
            <div style={styles.boardTierBlock} data-board-tier-done={board.chatId}>
              <span style={styles.boardTierLabel}>{`${t('boardTierDone')} (${tiered.done.length})`}</span>
              <ul style={styles.boardTierList}>
                {visibleDone.map(item => (
                  <BoardTierEntryItem
                    key={item.id}
                    item={item}
                    tier="done"
                    cwd={cwd ?? '/'}
                    chatId={board.chatId}
                    expanded={expandedEntryIds.has(item.id)}
                    onToggle={toggleEntryExpanded}
                    onPreviewFile={onPreviewFile}
                    onOpenWorkspacePath={onOpenWorkspacePath}
                    t={t}
                  />
                ))}
              </ul>
              {tiered.done.length > BOARD_DONE_VISIBLE_LIMIT ? (
                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <Button
                    size="sm"
                    variant="ghost"
                    style={styles.boardLinkBtn}
                    data-board-done-toggle={board.chatId}
                    onClick={() => { setShowAllDone(v => !v) }}
                  >
                    {showAllDone ? t('boardCollapse') : t('boardDoneShowMore', { count: hiddenDoneCount })}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {tiered.pitfalls.length > 0 ? (
            <div style={styles.boardTierBlock} data-board-tier-pitfall={board.chatId}>
              <span style={styles.boardTierLabelPitfall}>{`${t('boardTierPitfall')} (${tiered.pitfalls.length})`}</span>
              <ul style={styles.boardTierList}>
                {visiblePitfalls.map(item => (
                  <BoardTierEntryItem
                    key={item.id}
                    item={item}
                    tier="pitfall"
                    cwd={cwd ?? '/'}
                    chatId={board.chatId}
                    expanded={expandedEntryIds.has(item.id)}
                    onToggle={toggleEntryExpanded}
                    onPreviewFile={onPreviewFile}
                    onOpenWorkspacePath={onOpenWorkspacePath}
                    t={t}
                  />
                ))}
              </ul>
              {tiered.pitfalls.length > BOARD_PITFALL_VISIBLE_LIMIT ? (
                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <Button
                    size="sm"
                    variant="ghost"
                    style={styles.boardLinkBtn}
                    data-board-pitfall-toggle={board.chatId}
                    onClick={() => { setShowAllPitfalls(v => !v) }}
                  >
                    {showAllPitfalls ? t('boardCollapse') : t('boardPitfallShowMore', { count: hiddenPitfallCount })}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : expanded ? (
        <>
          {/* Legacy markdown fallback (D62 / D77): full Markdown mounts ONLY while expanded. */}
          <div style={styles.boardBody} data-domain-board-full={board.chatId}>
            <AcpMarkdownLinks
              cwd={cwd ?? '/'}
              chatId={board.chatId}
              onPreviewFile={onPreviewFile}
              onOpenWorkspacePath={onOpenWorkspacePath}
              t={t}
            >
              <DetailMarkdown text={board.content} variant="compact" t={t} />
            </AcpMarkdownLinks>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <Button
              size="sm"
              variant="ghost"
              style={styles.boardLinkBtn}
              data-domain-board-toggle={board.chatId}
              onClick={() => { onToggleExpand(board.chatId) }}
            >
              {t('boardCollapse')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p style={styles.boardPreview} data-domain-board-preview={board.chatId}>
            {boardPreviewContent(board.content)}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <Button
              size="sm"
              variant="ghost"
              style={styles.boardLinkBtn}
              data-domain-board-toggle={board.chatId}
              onClick={() => { onToggleExpand(board.chatId) }}
            >
              {t('boardExpand')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
})

export interface SharedDomainHandoffMember {
  readonly chatId: string
  readonly name: string
  readonly busy: boolean
}

export interface SharedDomainFocusBotInfo {
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly memory?: string
  readonly memoryLoading?: boolean
}

export interface SharedDomainPanelProps {
  readonly domain: GroupDomainSourceFace
  readonly wide: boolean
  readonly compact?: boolean
  /** Optional explicit width in px from the workbench three-column resizer (D195). */
  readonly width?: number
  readonly cwdByChatId?: ReadonlyMap<string, string>
  readonly memberAvatars?: ReadonlyMap<string, { readonly avatar?: string; readonly badge?: BotAvatarBadgeKind }>
  readonly focusBot?: SharedDomainFocusBotInfo
  readonly highlighted?: SharedDomainHighlight
  /** Monotonic nonce bumped when switching to a group with pending decisions (D116 Block C: scrolls/highlights without stealing focus). */
  readonly decisionFocusNonce?: number
  readonly handoffMembers?: readonly SharedDomainHandoffMember[]
  readonly isTaskHandoffApproved?: (task: PanelGroupTask) => boolean
  readonly onApproveTaskHandoff?: (task: PanelGroupTask, targetChatId: string) => Promise<void>
  /** Approve a persisted D116 pending handoff from the top "待你拍板" decision center (or manual override on bot-declined/expired, D120; or assist-only fallback when linked task is done, D146). */
  readonly onApprovePendingHandoff?: (handoff: PanelGroupHandoff, options?: { readonly manualOverride?: boolean; readonly assistOnly?: boolean }) => Promise<void>
  /** Persist an `ignored` decision for a pending handoff (D116 #18). */
  readonly onIgnorePendingHandoff?: (handoffId: string) => Promise<void>
  /** Dismiss Tier-2 alert notices in "需要你知道" and clear acknowledged error dots (D204). */
  readonly onDismissAttention?: (noticeIds?: readonly string[]) => Promise<void>
  /** Quick option click reply to a pending `ask_user` prompt (D151). */
  readonly onReplyUserAsk?: (askId: string, text: string, chosenOption?: string) => Promise<void>
  /** Focus the composer targeting the asking Bot with a quoted ask banner (D151). */
  readonly onFocusReplyUserAsk?: (ask: PanelGroupUserAsk) => void
  /** Dismiss a pending `ask_user` prompt (`resolvedBy: 'user'`, zero wakes, D151). */
  readonly onDismissUserAsk?: (askId: string) => Promise<void>
  /** Human-initiated Kanban task wake / reassign (D149 Scheme A: decoupled from pending handoffs). */
  readonly onWakeTaskMember?: (task: PanelGroupTask, targetChatId: string) => Promise<void>
  /** Group-level default handoff approval mode (`'manual'` vs `'auto'` auto-all, D199). */
  readonly groupDefaultMode?: import('./face.ts').PanelGroupHandoffDefaultMode
  /** Group handoff approval policies (D174) for post-allow upgrade prompt & one-click disable. */
  readonly groupPolicies?: readonly PanelGroupHandoffPolicy[]
  /** Human-authored group agreements / pinned decisions (strictly read-only display, D189). */
  readonly groupRules?: string
  /** Group default workspace fallback for task deliverable link resolution (D189). */
  readonly groupDefaultCwd?: string
  /** Open Group Settings modal (used by read-only group agreements `⋯` menu, D189). */
  readonly onOpenGroupSettings?: () => void
  /** Chat ID -> Bot ID lookup for group members (D174). */
  readonly memberBotIdByChatId?: ReadonlyMap<string, string>
  /** Persist updated group handoff approval policies (D174). */
  readonly onUpdateGroupPolicies?: (policies: readonly PanelGroupHandoffPolicy[]) => Promise<void>
  readonly onClearBoard?: (chatId: string) => Promise<void>
  readonly onPurgeTask?: (taskId: string) => Promise<void>
  readonly onJumpToPost?: (seq: number) => void
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly onCloseNarrow?: () => void
  readonly t: PanelTranslate
}

/**
 * Read-only right panel for one Group's Shared Domain (Work Items + Per-Bot Boards + Focus Bot Memory).
 * Contains ZERO editing controls for humans; exposes only warning-confirmed safety escape hatches.
 */
export const SharedDomainPanel = memo(function SharedDomainPanel({
  domain,
  wide,
  compact = false,
  width,
  cwdByChatId,
  memberAvatars,
  focusBot,
  highlighted,
  decisionFocusNonce,
  handoffMembers,
  isTaskHandoffApproved,
  onApproveTaskHandoff,
  onApprovePendingHandoff,
  onIgnorePendingHandoff,
  onDismissAttention,
  onReplyUserAsk,
  onFocusReplyUserAsk,
  onDismissUserAsk,
  onWakeTaskMember,
  groupDefaultMode,
  groupPolicies,
  groupRules,
  groupDefaultCwd,
  onOpenGroupSettings,
  memberBotIdByChatId,
  onUpdateGroupPolicies,
  onClearBoard,
  onPurgeTask,
  onJumpToPost,
  onPreviewFile,
  onOpenWorkspacePath,
  onCloseNarrow,
  t,
}: SharedDomainPanelProps): ReactNode {
  const snap = useSyncExternalStore(domain.subscribe, domain.getSnapshot)
  const scrollRef = useRef<HTMLDivElement>(null)
  const icons = domainIcons()

  const [tasksOpen, setTasksOpen] = useState(true)
  const [doneShowAll, setDoneShowAll] = useState(false)
  const [deletedOpen, setDeletedOpen] = useState(false)
  // D211: Member boards & focus Bot memory are Bot-facing working context — default collapsed
  // so the right pane stays dedicated to human-facing sections (decisions, relays, alerts, tasks).
  const [boardsOpen, setBoardsOpen] = useState(false)
  const [groupRulesOpen, setGroupRulesOpen] = useState(false)
  const [groupRulesMenuOpen, setGroupRulesMenuOpen] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [expandedBoards, setExpandedBoards] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingClearBoard, setPendingClearBoard] = useState<PanelGroupBoard | undefined>(undefined)
  const [pendingPurgeTask, setPendingPurgeTask] = useState<PanelGroupTask | undefined>(undefined)
  const [actionBusy, setActionBusy] = useState(false)
  const [approvingTasks, setApprovingTasks] = useState<ReadonlySet<string>>(() => new Set())
  const [wakingTasks, setWakingTasks] = useState<ReadonlySet<string>>(() => new Set())
  const [taskHandoffErrors, setTaskHandoffErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [localHighlightedHandoffId, setLocalHighlightedHandoffId] = useState<string | undefined>(undefined)
  const [approvingHandoffs, setApprovingHandoffs] = useState<ReadonlySet<string>>(() => new Set())
  const [ignoringHandoffs, setIgnoringHandoffs] = useState<ReadonlySet<string>>(() => new Set())
  const [handoffErrors, setHandoffErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [busyUserAsks, setBusyUserAsks] = useState<ReadonlySet<string>>(() => new Set())
  const [userAskErrors, setUserAskErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  /** D174: Lightweight inline upgrade prompt offered after manually approving a structured handoff. */
  const [pendingUpgrade, setPendingUpgrade] = useState<{
    readonly fromBotId: string
    readonly toBotId: string
    readonly fromName: string
    readonly toName: string
  } | undefined>(undefined)
  const [upgradingPolicy, setUpgradingPolicy] = useState(false)
  const [disablingPolicies, setDisablingPolicies] = useState<ReadonlySet<string>>(() => new Set())
  const [dismissingNotices, setDismissingNotices] = useState<ReadonlySet<string>>(() => new Set())
  const [expandedRelayChains, setExpandedRelayChains] = useState<ReadonlySet<string>>(() => new Set())
  const [policyActionError, setPolicyActionError] = useState<string | undefined>(undefined)
  useEffect(() => {
    setPendingUpgrade(undefined)
    setPolicyActionError(undefined)
    setDismissingNotices(new Set())
    setExpandedRelayChains(new Set())
  }, [domain])
  /** D138: Non-transient approve rejections latch the button disabled with reason until task/handoff state changes. */
  const [rejectedHandoffs, setRejectedHandoffs] = useState<ReadonlyMap<string, {
    readonly reason: string
    readonly handoffState: PanelGroupHandoff['state']
    readonly taskStatus?: PanelGroupTask['status']
  }>>(() => new Map())

  const handoffMemberById = useMemo(
    () => new Map((handoffMembers ?? []).map(m => [m.chatId, m])),
    [handoffMembers],
  )

  const handleApprovePendingHandoff = useCallback((
    handoff: PanelGroupHandoff,
    manualOverride?: boolean,
    linkedTaskStatus?: PanelGroupTask['status'],
    assistOnly?: boolean,
  ) => {
    if (onApprovePendingHandoff === undefined || approvingHandoffs.has(handoff.handoffId) || ignoringHandoffs.has(handoff.handoffId)) return
    setApprovingHandoffs(prev => new Set(prev).add(handoff.handoffId))
    setHandoffErrors(prev => {
      if (!prev.has(handoff.handoffId)) return prev
      const next = new Map(prev)
      next.delete(handoff.handoffId)
      return next
    })
    const opts = manualOverride === true || assistOnly === true
      ? {
          ...(manualOverride === true ? { manualOverride: true } : {}),
          ...(assistOnly === true ? { assistOnly: true } : {}),
        }
      : undefined
    void onApprovePendingHandoff(handoff, opts)
      .then(() => {
        if (groupDefaultMode === 'auto' || onUpdateGroupPolicies === undefined || handoff.origin === 'text-fallback') return
        const fromBotId = memberBotIdByChatId?.get(handoff.fromChatId)
        const toBotId = memberBotIdByChatId?.get(handoff.targetChatId)
        if (fromBotId === undefined || toBotId === undefined || fromBotId === toBotId) return
        const alreadyAuto = (groupPolicies ?? []).some(
          p => p.enabled !== false && p.mode === 'auto-when-viewing' && p.fromBotId === fromBotId && p.toBotId === toBotId,
        )
        if (alreadyAuto) return
        setPolicyActionError(undefined)
        setPendingUpgrade({
          fromBotId,
          toBotId,
          fromName: handoff.fromName,
          toName: handoff.targetName,
        })
      })
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        const busyMsg = t('roomHandoffErrorBusy', { name: handoff.targetName })
        if (msg !== busyMsg) {
          setRejectedHandoffs(prev => new Map(prev).set(handoff.handoffId, {
            reason: msg,
            handoffState: handoff.state,
            ...(linkedTaskStatus === undefined ? {} : { taskStatus: linkedTaskStatus }),
          }))
        } else {
          setHandoffErrors(prev => new Map(prev).set(handoff.handoffId, msg))
        }
      })
      .finally(() => {
        setApprovingHandoffs(prev => {
          if (!prev.has(handoff.handoffId)) return prev
          const next = new Set(prev)
          next.delete(handoff.handoffId)
          return next
        })
      })
  }, [approvingHandoffs, groupPolicies, ignoringHandoffs, memberBotIdByChatId, onApprovePendingHandoff, onUpdateGroupPolicies, t])

  const handleEnableAutoPolicyForPair = useCallback((fromBotId: string, toBotId: string) => {
    if (onUpdateGroupPolicies === undefined || upgradingPolicy) return
    setUpgradingPolicy(true)
    setPolicyActionError(undefined)
    const existing = (groupPolicies ?? []).filter(
      p => !(p.fromBotId === fromBotId && p.toBotId === toBotId),
    )
    const nextPolicy: PanelGroupHandoffPolicy = {
      id: `hp-${fromBotId}-${toBotId}`,
      fromBotId,
      toBotId,
      mode: 'auto-when-viewing',
      enabled: true,
    }
    void onUpdateGroupPolicies([...existing, nextPolicy])
      .then(() => {
        setPendingUpgrade(prev => (
          prev !== undefined && prev.fromBotId === fromBotId && prev.toBotId === toBotId ? undefined : prev
        ))
      })
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setPolicyActionError(msg)
      })
      .finally(() => {
        setUpgradingPolicy(false)
      })
  }, [groupPolicies, onUpdateGroupPolicies, t, upgradingPolicy])

  const handleConfirmUpgrade = useCallback(() => {
    if (pendingUpgrade === undefined) return
    handleEnableAutoPolicyForPair(pendingUpgrade.fromBotId, pendingUpgrade.toBotId)
  }, [handleEnableAutoPolicyForPair, pendingUpgrade])

  const handleDisableAutoPolicy = useCallback((policyId: string) => {
    if (onUpdateGroupPolicies === undefined || disablingPolicies.has(policyId)) return
    setDisablingPolicies(prev => new Set(prev).add(policyId))
    setPolicyActionError(undefined)
    const next = (groupPolicies ?? []).filter(p => p.id !== policyId)
    void onUpdateGroupPolicies(next)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setPolicyActionError(msg)
      })
      .finally(() => {
        setDisablingPolicies(prev => {
          if (!prev.has(policyId)) return prev
          const nextSet = new Set(prev)
          nextSet.delete(policyId)
          return nextSet
        })
      })
  }, [disablingPolicies, groupPolicies, onUpdateGroupPolicies, t])

  const handleLockPairRequireApproval = useCallback((fromBotId: string, toBotId: string) => {
    const lockKey = `lock:${fromBotId}->${toBotId}`
    if (onUpdateGroupPolicies === undefined || disablingPolicies.has(lockKey)) return
    setDisablingPolicies(prev => new Set(prev).add(lockKey))
    setPolicyActionError(undefined)
    const existing = (groupPolicies ?? []).filter(
      p => !(p.fromBotId === fromBotId && p.toBotId === toBotId),
    )
    const nextPolicy: PanelGroupHandoffPolicy = {
      id: `pol-req-${fromBotId}-${toBotId}`,
      fromBotId,
      toBotId,
      mode: 'require-approval',
      enabled: true,
    }
    void onUpdateGroupPolicies([...existing, nextPolicy])
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setPolicyActionError(msg)
      })
      .finally(() => {
        setDisablingPolicies(prev => {
          if (!prev.has(lockKey)) return prev
          const nextSet = new Set(prev)
          nextSet.delete(lockKey)
          return nextSet
        })
      })
  }, [disablingPolicies, groupPolicies, onUpdateGroupPolicies, t])

  const handleDismissAttention = useCallback((noticeId: string | undefined) => {
    const key = noticeId ?? '__all__'
    if (onDismissAttention === undefined || dismissingNotices.has(key) || dismissingNotices.has('__all__')) return
    setDismissingNotices(prev => new Set(prev).add(key))
    setPolicyActionError(undefined)
    void onDismissAttention(noticeId === undefined ? undefined : [noticeId])
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setPolicyActionError(msg)
      })
      .finally(() => {
        setDismissingNotices(prev => {
          if (!prev.has(key)) return prev
          const nextSet = new Set(prev)
          nextSet.delete(key)
          return nextSet
        })
      })
  }, [dismissingNotices, onDismissAttention, t])

  const handleIgnorePendingHandoff = useCallback((handoffId: string) => {
    if (onIgnorePendingHandoff === undefined || ignoringHandoffs.has(handoffId) || approvingHandoffs.has(handoffId)) return
    setIgnoringHandoffs(prev => new Set(prev).add(handoffId))
    setHandoffErrors(prev => {
      if (!prev.has(handoffId)) return prev
      const next = new Map(prev)
      next.delete(handoffId)
      return next
    })
    void onIgnorePendingHandoff(handoffId)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setHandoffErrors(prev => new Map(prev).set(handoffId, msg))
      })
      .finally(() => {
        setIgnoringHandoffs(prev => {
          if (!prev.has(handoffId)) return prev
          const next = new Set(prev)
          next.delete(handoffId)
          return next
        })
      })
  }, [approvingHandoffs, ignoringHandoffs, onIgnorePendingHandoff, t])

  const handleApproveTaskHandoff = useCallback((task: PanelGroupTask, targetChatId: string) => {
    if (onApproveTaskHandoff === undefined || approvingTasks.has(task.id)) return
    setApprovingTasks(prev => new Set(prev).add(task.id))
    setTaskHandoffErrors(prev => {
      if (!prev.has(task.id)) return prev
      const next = new Map(prev)
      next.delete(task.id)
      return next
    })
    void onApproveTaskHandoff(task, targetChatId)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setTaskHandoffErrors(prev => new Map(prev).set(task.id, msg))
      })
      .finally(() => {
        setApprovingTasks(prev => {
          if (!prev.has(task.id)) return prev
          const next = new Set(prev)
          next.delete(task.id)
          return next
        })
      })
  }, [approvingTasks, onApproveTaskHandoff, t])

  const handleWakeTaskMember = useCallback((task: PanelGroupTask, targetChatId: string) => {
    if (onWakeTaskMember === undefined || wakingTasks.has(task.id)) return
    setWakingTasks(prev => new Set(prev).add(task.id))
    setTaskHandoffErrors(prev => {
      if (!prev.has(task.id)) return prev
      const next = new Map(prev)
      next.delete(task.id)
      return next
    })
    void onWakeTaskMember(task, targetChatId)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('roomHandoffErrorGeneric')
        setTaskHandoffErrors(prev => new Map(prev).set(task.id, msg))
      })
      .finally(() => {
        setWakingTasks(prev => {
          if (!prev.has(task.id)) return prev
          const next = new Set(prev)
          next.delete(task.id)
          return next
        })
      })
  }, [onWakeTaskMember, t, wakingTasks])

  const handleJumpToDecision = useCallback((handoffId: string) => {
    setLocalHighlightedHandoffId(handoffId)
    const root = scrollRef.current
    if (root !== null) {
      const el = root.querySelector<HTMLElement>(`[data-decision-handoff="${handoffId}"]`)
      el?.scrollIntoView?.({ block: 'nearest' })
    }
    setTimeout(() => {
      setLocalHighlightedHandoffId(curr => (curr === handoffId ? undefined : curr))
    }, 1_800)
  }, [])

  // Track non-done -> done transitions to play a 200ms Kanban settle animation (reduced-motion safe via CSS).
  const prevStatusByIdRef = useRef<Map<string, PanelGroupTask['status']>>(new Map())
  const [recentlySettledIds, setRecentlySettledIds] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    const prev = prevStatusByIdRef.current
    const newlyDone: string[] = []
    for (const item of snap.tasks) {
      const oldStatus = prev.get(item.id)
      if (oldStatus !== undefined && oldStatus !== 'done' && item.status === 'done') {
        newlyDone.push(item.id)
      }
    }
    const nextMap = new Map<string, PanelGroupTask['status']>()
    for (const item of snap.tasks) nextMap.set(item.id, item.status)
    prevStatusByIdRef.current = nextMap
    if (newlyDone.length === 0) return
    setRecentlySettledIds(curr => {
      const next = new Set(curr)
      for (const id of newlyDone) next.add(id)
      return next
    })
    const timer = setTimeout(() => {
      setRecentlySettledIds(curr => {
        const next = new Set(curr)
        for (const id of newlyDone) next.delete(id)
        return next
      })
    }, 260)
    return () => { clearTimeout(timer) }
  }, [snap.tasks])

  const allTasks = useMemo(
    () => [...snap.tasks, ...snap.deletedTasks],
    [snap.deletedTasks, snap.tasks],
  )
  const prerequisiteByTaskId = useMemo(() => {
    const map = new Map<string, { readonly title: string; readonly satisfied: boolean }>()
    for (const item of snap.tasks) {
      const resolved = resolveTaskPrerequisite(item, allTasks)
      if (resolved === undefined) continue
      map.set(item.id, {
        title: resolved.kind === 'task' ? resolved.prerequisite.title : resolved.ref,
        satisfied: resolved.satisfied,
      })
    }
    return map
  }, [allTasks, snap.tasks])

  const kanbanGroups = useMemo(() => {
    const sortDesc = (list: readonly PanelGroupTask[]): readonly PanelGroupTask[] =>
      list.slice().sort((a, b) => b.updatedAt - a.updatedAt)
    const doing = sortDesc(snap.tasks.filter(item => item.status === 'doing'))
    // D119 Phase 3.5: split blocked tasks by blocker kind.
    // - Prerequisite-blocked (`blockedOn` points to another task) -> Kanban "等待中" while unfinished;
    //   once prerequisite becomes `done`, leaves "等待中" in display layer only (shown under "待办", never auto-mutating state).
    // - Human/peer-blocked (no prerequisite task) -> stays in "受阻" and eligible for "待你拍板".
    const blocked = sortDesc(snap.tasks.filter(item => item.status === 'blocked' && !prerequisiteByTaskId.has(item.id)))
    const waiting = sortDesc(snap.tasks.filter(item => {
      if (item.status !== 'blocked') return false
      const prereq = prerequisiteByTaskId.get(item.id)
      return prereq !== undefined && !prereq.satisfied
    }))
    const todo = sortDesc(snap.tasks.filter(item => {
      if (item.status === 'todo') return true
      if (item.status !== 'blocked') return false
      const prereq = prerequisiteByTaskId.get(item.id)
      return prereq !== undefined && prereq.satisfied
    }))
    const done = sortDesc(snap.tasks.filter(item => item.status === 'done'))
    return { doing, blocked, waiting, todo, done }
  }, [prerequisiteByTaskId, snap.tasks])
  const doneTasks = kanbanGroups.done
  const totalTasksCount = snap.tasks.length
  const progressPct = totalTasksCount > 0 ? Math.round((doneTasks.length / totalTasksCount) * 100) : 0

  // D211: Reset secondary Bot-facing sections (boards & focus memory) to collapsed when switching group/focus Bot.
  useEffect(() => {
    setBoardsOpen(false)
    setMemoryOpen(false)
  }, [domain, focusBot?.chatId])

  // Auto-open section & scroll to highlighted handoff/task/board when user clicks a room trace or activity chip.
  useEffect(() => {
    if (highlighted === undefined) return
    if (highlighted.kind === 'task') {
      setTasksOpen(true)
      const doneIdx = doneTasks.findIndex(item => item.id === highlighted.id)
      if (doneIdx >= DONE_VISIBLE_LIMIT) setDoneShowAll(true)
      if (snap.deletedTasks.some(item => item.id === highlighted.id)) setDeletedOpen(true)
    } else if (highlighted.kind === 'board') {
      setBoardsOpen(true)
      setExpandedBoards(prev => new Set(prev).add(highlighted.id))
    }
    requestAnimationFrame(() => {
      const root = scrollRef.current
      if (root === null) return
      const selector = highlighted.kind === 'handoff'
        ? `[data-decision-handoff="${highlighted.id}"]`
        : highlighted.kind === 'task'
          ? `[data-domain-task="${highlighted.id}"]`
          : `[data-domain-board="${highlighted.id}"]`
      const el = root.querySelector<HTMLElement>(selector)
      el?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [doneTasks, highlighted, snap.deletedTasks])

  const toggleBoard = useCallback((chatId: string) => {
    setExpandedBoards(prev => {
      const next = new Set(prev)
      if (next.has(chatId)) next.delete(chatId)
      else next.add(chatId)
      return next
    })
  }, [])

  const confirmClearBoard = useCallback(async () => {
    if (pendingClearBoard === undefined || onClearBoard === undefined || actionBusy) return
    setActionBusy(true)
    try {
      await onClearBoard(pendingClearBoard.chatId)
      setPendingClearBoard(undefined)
    } finally {
      setActionBusy(false)
    }
  }, [actionBusy, onClearBoard, pendingClearBoard])

  const confirmPurgeTask = useCallback(async () => {
    if (pendingPurgeTask === undefined || onPurgeTask === undefined || actionBusy) return
    setActionBusy(true)
    try {
      await onPurgeTask(pendingPurgeTask.id)
      setPendingPurgeTask(undefined)
    } finally {
      setActionBusy(false)
    }
  }, [actionBusy, onPurgeTask, pendingPurgeTask])

  const [relayTick, setRelayTick] = useState<{
    readonly domain: GroupDomainSourceFace
    readonly fetchedAt: number | undefined
    readonly offsetMs: number
  }>({ domain, fetchedAt: snap.fetchedAt, offsetMs: 0 })
  const relayTickOffsetMs = relayTick.domain === domain && relayTick.fetchedAt === snap.fetchedAt
    ? relayTick.offsetMs
    : 0
  const now = snap.fetchedAt ?? Date.now()
  const relayNow = snap.fetchedAt !== undefined ? snap.fetchedAt + relayTickOffsetMs : Date.now()
  const visibleRelayChains = useMemo(() => {
    const raw = snap.relayChains ?? []
    if (raw.length === 0) return []
    return raw.filter(c => c.state !== 'completed' || (relayNow - (c.completedAt ?? c.updatedAt)) <= RELAY_COMPLETED_TTL_MS)
  }, [relayNow, snap.relayChains])
  const hasVisibleRelays = visibleRelayChains.length > 0
  const hasActiveVisibleRelay = visibleRelayChains.some(c => c.state !== 'completed')
  // D210 M1: Keep running elapsed duration and 5-min completed TTL fresh locally while
  // `GroupDomainSource` reuses the same snapshot reference across unchanged polls (zero timers when empty).
  useEffect(() => {
    if (!hasVisibleRelays) return
    const fetchedAt = snap.fetchedAt
    const startedAt = Date.now()
    const intervalMs = hasActiveVisibleRelay ? 1_000 : 15_000
    const id = setInterval(() => {
      setRelayTick({ domain, fetchedAt, offsetMs: Math.max(0, Date.now() - startedAt) })
    }, intervalMs)
    return () => { clearInterval(id) }
  }, [domain, snap.fetchedAt, snap.relayChains, hasVisibleRelays, hasActiveVisibleRelay])
  const toggleRelayChain = useCallback((chainId: string) => {
    setExpandedRelayChains(prev => {
      const next = new Set(prev)
      if (next.has(chainId)) next.delete(chainId)
      else next.add(chainId)
      return next
    })
  }, [])
  const nonEmptyBoardsCount = useMemo(
    () => snap.boards.filter(b => (b.entries?.length ?? 0) > 0 || b.content.trim() !== '').length,
    [snap.boards],
  )
  const orderedBoards = useMemo(() => {
    if (focusBot === undefined) return snap.boards
    const focused = snap.boards.filter(b => b.chatId === focusBot.chatId)
    const rest = snap.boards.filter(b => b.chatId !== focusBot.chatId)
    return [...focused, ...rest]
  }, [focusBot, snap.boards])

  const pendingHandoffs = useMemo(
    () => (snap.handoffs ?? []).filter(h => h.state === 'pending'),
    [snap.handoffs],
  )
  const pendingUserAsks = useMemo(
    () => (snap.userAsks ?? []).filter(a => a.state === 'pending'),
    [snap.userAsks],
  )
  const deletedTaskIds = useMemo(
    () => new Set(allTasks.filter(item => item.deletedAt !== undefined).map(item => item.id)),
    [allTasks],
  )
  // D149 Scheme A + D150 + D151: Top "待你拍板" holds actionable handoff proposals (`pending` + non-deleted `expired`)
  // AND pending Bot `ask_user` prompts ("等你回复"). Non-user task completion (`done`) keeps expired cards visible so
  // they are never silently dropped before review; user wake / reassign / direct @ transitions expired cards to
  // `superseded` on the host. Ignored / bot-declined / static blocked tasks NEVER resurrect here.
  const expiredHandoffs = useMemo(
    () => (snap.handoffs ?? []).filter(
      h => h.state === 'expired' && (h.taskId === undefined || h.taskId === '' || !deletedTaskIds.has(h.taskId)),
    ),
    [deletedTaskIds, snap.handoffs],
  )
  const botDeclinedHandoffs = useMemo(
    () => (snap.handoffs ?? []).filter(h => h.state === 'bot-declined').slice(-3).reverse(),
    [snap.handoffs],
  )
  // D150: Any task with an active top-section decision card (`pending` OR `expired`) shows quiet "待拍板 ↗"
  // in Kanban instead of a duplicate "唤起" button.
  const pendingHandoffByTaskId = useMemo(() => {
    const map = new Map<string, PanelGroupHandoff>()
    for (const h of expiredHandoffs) {
      if (h.taskId !== undefined && h.taskId !== '') map.set(h.taskId, h)
    }
    for (const h of pendingHandoffs) {
      if (h.taskId !== undefined && h.taskId !== '') map.set(h.taskId, h)
    }
    return map
  }, [expiredHandoffs, pendingHandoffs])
  const decisionCount = pendingUserAsks.length + pendingHandoffs.length + expiredHandoffs.length

  const handleReplyUserAskOption = useCallback((askId: string, optionText: string) => {
    if (onReplyUserAsk === undefined || busyUserAsks.has(askId)) return
    setBusyUserAsks(prev => new Set(prev).add(askId))
    setUserAskErrors(prev => {
      if (!prev.has(askId)) return prev
      const next = new Map(prev)
      next.delete(askId)
      return next
    })
    void onReplyUserAsk(askId, optionText, optionText)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('userAskReplyFailed')
        setUserAskErrors(prev => new Map(prev).set(askId, msg))
      })
      .finally(() => {
        setBusyUserAsks(prev => {
          if (!prev.has(askId)) return prev
          const next = new Set(prev)
          next.delete(askId)
          return next
        })
      })
  }, [busyUserAsks, onReplyUserAsk, t])

  const handleDismissUserAsk = useCallback((askId: string) => {
    if (onDismissUserAsk === undefined || busyUserAsks.has(askId)) return
    setBusyUserAsks(prev => new Set(prev).add(askId))
    setUserAskErrors(prev => {
      if (!prev.has(askId)) return prev
      const next = new Map(prev)
      next.delete(askId)
      return next
    })
    void onDismissUserAsk(askId)
      .catch((error: unknown) => {
        const msg = error instanceof Error && error.message.trim() !== ''
          ? error.message
          : t('userAskReplyFailed')
        setUserAskErrors(prev => new Map(prev).set(askId, msg))
      })
      .finally(() => {
        setBusyUserAsks(prev => {
          if (!prev.has(askId)) return prev
          const next = new Set(prev)
          next.delete(askId)
          return next
        })
      })
  }, [busyUserAsks, onDismissUserAsk, t])
  const attentionNotices = snap.attentionNotices ?? []

  // D116 Block C: When switching into a group with pending decisions, calmly scroll to & highlight
  // the top "待你拍板" section without ever stealing keyboard focus or auto-approving.
  const [decisionSectionHighlighted, setDecisionSectionHighlighted] = useState(false)
  // 1.9.10: start from `0` (never from the incoming nonce). The room view for a group mounts in the SAME render
  // in which `MainMonitor` bumps the nonce for switching into it; initialising the ref from the prop would make
  // `nonce === lastFocusNonceRef.current` true on that first run and swallow the highlight exactly when it is
  // needed (first entry into a group that has pending decisions).
  const lastFocusNonceRef = useRef(0)
  useEffect(() => {
    const nonce = decisionFocusNonce ?? 0
    if (nonce <= 0 || nonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = nonce
    if (decisionCount <= 0) return
    setDecisionSectionHighlighted(true)
    const root = scrollRef.current
    if (root !== null) {
      root.scrollTop = 0
      const el = root.querySelector<HTMLElement>('[data-shared-domain-section="decisions"]')
      el?.scrollIntoView?.({ block: 'nearest' })
    }
    const timer = setTimeout(() => { setDecisionSectionHighlighted(false) }, 1_800)
    return () => { clearTimeout(timer) }
  }, [decisionCount, decisionFocusNonce])

  const resolveTaskWakeTarget = useCallback((task: PanelGroupTask): SharedDomainHandoffMember | undefined => {
    const members = handoffMembers ?? []
    if (members.length === 0) return undefined
    if (task.assigneeChatId !== undefined) {
      const assigned = members.find(m => m.chatId === task.assigneeChatId)
      if (assigned !== undefined) return assigned
    }
    const rawBlockedOn = task.blockedOn?.trim().replace(/^[@＠]+/, '').trim()
    if (rawBlockedOn !== undefined && rawBlockedOn !== '') {
      const byId = members.find(m => m.chatId === rawBlockedOn)
      if (byId !== undefined) return byId
      const lower = rawBlockedOn.toLowerCase()
      const byName = members.filter(m => m.name.trim().toLowerCase() === lower)
      if (byName.length === 1) return byName[0]
    }
    const updaterId = task.updatedBy.chatId ?? task.createdBy.chatId
    if (updaterId !== undefined) {
      const byUpdater = members.find(m => m.chatId === updaterId)
      if (byUpdater !== undefined) return byUpdater
    }
    return undefined
  }, [handoffMembers])

  return (
    <aside
      style={{
        ...styles.panel,
        ...(wide
          ? (width !== undefined
              ? { width, flex: 'none', borderLeft: CARD_BORDER }
              : compact
                ? styles.panelCompact
                : styles.panelWide)
          : styles.panelFull),
      }}
      aria-label={t('sharedDomainHeading')}
      data-shared-domain-panel=""
      data-shared-domain-mode={wide ? 'side' : 'tab'}
      data-dot-still=""
      onKeyDown={(e) => {
        if (!wide && e.key === 'Escape' && pendingClearBoard === undefined && pendingPurgeTask === undefined) {
          onCloseNarrow?.()
        }
      }}
    >
      <div style={styles.header}>
        <div style={styles.headerTitles}>
          <h3 style={styles.heading}>{t('sharedDomainHeading')}</h3>
          <span style={styles.subHint} title={t('sharedDomainReadOnlyHint')}>{t('sharedDomainReadOnlyHint')}</span>
        </div>
      </div>

      <div ref={scrollRef} style={styles.scroll} data-shared-domain-scroll="">
        {snap.status === 'error' ? (
          <div style={styles.errorRow} role="alert" data-shared-domain-error="">
            <p style={styles.errorText}>{t('sharedDomainLoadError')}</p>
            <Button size="sm" variant="outline" onClick={() => { void domain.refresh() }}>
              {t('directChatRetry')}
            </Button>
          </div>
        ) : null}

        {/* D116 §2: Permanent top "待你拍板 (N)" decision center merging pending handoffs + blocked tasks. */}
        {decisionCount > 0 ? (
          <section
            style={{ ...styles.decisionSection, ...(decisionSectionHighlighted ? styles.decisionSectionHighlighted : {}) }}
            data-shared-domain-section="decisions"
            data-decision-count={decisionCount}
            data-decision-section-highlighted={decisionSectionHighlighted ? 'true' : undefined}
          >
            <div style={styles.decisionHeader}>
              <StateDot state="warning" />
              <span style={styles.decisionTitle}>{t('decisionSectionHeading')}</span>
              <span style={styles.decisionCount} data-decision-badge="">({decisionCount})</span>
            </div>
            {pendingUserAsks.map((ask) => {
              const busy = busyUserAsks.has(ask.askId)
              const errMsg = userAskErrors.get(ask.askId)
              return (
                <div
                  key={ask.askId}
                  className="acp-task-blocked-surface"
                  style={styles.decisionCard}
                  data-decision-user-ask={ask.askId}
                  data-decision-from={ask.fromChatId}
                >
                  <div style={styles.decisionTopRow}>
                    <span style={styles.decisionRoute} title={`${t('decisionUserAskBadge')} ${ask.fromName}`}>
                      <span style={styles.decisionKindPrefixAsk} data-decision-kind-prefix="user-ask">
                        {t('decisionUserAskBadge')}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ask.fromName}
                      </span>
                    </span>
                    <span style={styles.decisionTime} title={formatTurnTimeTitle(t, { at: ask.createdAt }, now)}>
                      {formatTurnTime(t, { at: ask.createdAt }, now)}
                    </span>
                  </div>
                  <div style={styles.decisionStructuredBody}>
                    <p style={styles.decisionSummaryLine} data-user-ask-question={ask.askId} title={ask.question}>
                      {ask.question}
                    </p>
                    {ask.context !== undefined && ask.context.trim() !== '' ? (
                      <p style={styles.decisionContextLine} data-user-ask-context={ask.askId} title={ask.context}>
                        {ask.context}
                      </p>
                    ) : null}
                  </div>
                  {ask.options !== undefined && ask.options.length > 0 ? (
                    <div style={styles.userAskOptionsRow} data-user-ask-options={ask.askId}>
                      {ask.options.map((opt, idx) => (
                        <Button
                          key={`${ask.askId}:opt:${idx}`}
                          size="sm"
                          variant="outline"
                          disabled={busy || onReplyUserAsk === undefined}
                          style={styles.userAskOptionBtn}
                          data-user-ask-option={idx}
                          onClick={() => { handleReplyUserAskOption(ask.askId, opt) }}
                        >
                          {opt}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  {errMsg !== undefined ? (
                    <p style={styles.errorText} role="alert">{errMsg}</p>
                  ) : null}
                  <div style={styles.decisionActionsRow}>
                    {onFocusReplyUserAsk !== undefined ? (
                      <Button
                        size="sm"
                        variant={ask.options !== undefined && ask.options.length > 0 ? 'outline' : 'primary'}
                        disabled={busy}
                        data-user-ask-reply={ask.askId}
                        onClick={() => { onFocusReplyUserAsk(ask) }}
                      >
                        {busy ? t('userAskReplyingAction') : t('userAskReplyAction')}
                      </Button>
                    ) : null}
                    {onDismissUserAsk !== undefined ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        style={GHOST_LINK_STYLE}
                        data-user-ask-dismiss={ask.askId}
                        onClick={() => { handleDismissUserAsk(ask.askId) }}
                      >
                        {t('userAskDismissAction')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              )
            })}
            {pendingHandoffs.map((h) => {
              const member = handoffMemberById.get(h.targetChatId)
              const avail = snap.memberAvailability?.[h.targetChatId]
              const targetBusy = member?.busy === true || avail?.busy === true
              const unavailableReason = avail?.unavailableReason
              const linkedTask = h.taskId !== undefined ? allTasks.find(item => item.id === h.taskId) : undefined
              const isDoneLinkedTask = linkedTask !== undefined && linkedTask.deletedAt === undefined && linkedTask.status === 'done'
              const proactiveUnactionableReason = handoffMembers !== undefined && member === undefined
                ? t('roomHandoffErrorNotMember')
                : linkedTask !== undefined && linkedTask.deletedAt !== undefined
                  ? t('roomHandoffErrorNotFound')
                  : isDoneLinkedTask
                    ? t('decisionDoneTaskUnactionable', { actor: linkedTask.updatedBy.name })
                    : linkedTask !== undefined && h.sourceReplySeq === undefined && linkedTask.status !== 'todo' && linkedTask.status !== 'blocked'
                      ? t('roomHandoffErrorNotActionable')
                      : undefined
              const rejectedEntry = rejectedHandoffs.get(h.handoffId)
              const rejectedReason = rejectedEntry !== undefined
                && rejectedEntry.handoffState === h.state
                && rejectedEntry.taskStatus === linkedTask?.status
                ? rejectedEntry.reason
                : undefined
              const unactionableReason = proactiveUnactionableReason ?? rejectedReason
              const approving = approvingHandoffs.has(h.handoffId)
              const ignoring = ignoringHandoffs.has(h.handoffId)
              const errMsg = handoffErrors.get(h.handoffId)
              const isHighlighted = (highlighted?.kind === 'handoff' && highlighted.id === h.handoffId)
                || localHighlightedHandoffId === h.handoffId
              const hasStructured = (h.summary !== undefined && h.summary.trim() !== '') || (h.context !== undefined && h.context.trim() !== '')
              const proposerBoard = h.fromChatId !== '' ? snap.boards.find(b => b.chatId === h.fromChatId) : undefined
              const proposerBoardCurrentRaw = proposerBoard?.entries?.find(e => e.kind === 'current' && e.text.trim() !== '')?.text.trim()
                ?? (proposerBoard?.content !== undefined && proposerBoard.content.trim() !== '' ? proposerBoard.content.trim() : undefined)
              const proposerBoardCurrent = proposerBoardCurrentRaw !== undefined
                ? (proposerBoardCurrentRaw.length > 140 ? `${proposerBoardCurrentRaw.slice(0, 140)}…` : proposerBoardCurrentRaw)
                : undefined
              return (
                <div
                  key={h.handoffId}
                  className="acp-task-blocked-surface"
                  style={{ ...styles.decisionCard, ...(isHighlighted ? styles.decisionCardHighlighted : {}) }}
                  data-decision-handoff={h.handoffId}
                  data-decision-target={h.targetChatId}
                  data-decision-origin={h.origin}
                >
                  <div style={styles.decisionTopRow}>
                    <span style={styles.decisionRoute} title={`${h.fromName} → ${h.targetName}`}>
                      <span style={styles.decisionKindPrefixHandoff} data-decision-kind-prefix="handoff">
                        {t('decisionHandoffBadge')}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {h.fromName} → {h.targetName}
                      </span>
                    </span>
                    <span style={styles.decisionTime} title={formatTurnTimeTitle(t, { at: h.createdAt }, now)}>
                      {formatTurnTime(t, { at: h.createdAt }, now)}
                    </span>
                  </div>
                  {h.fromLeftGroup === true ? (
                    <p style={styles.decisionMetaNote} data-decision-from-left={h.handoffId}>
                      {t('decisionFromLeftGroup')}
                    </p>
                  ) : null}
                  {h.origin === 'text-fallback' || h.riskFlag === true ? (
                    <div style={styles.decisionTagRow}>
                      {h.origin === 'text-fallback' ? (
                        <Tag tone="neutral">
                          <span data-decision-fallback-tag={h.handoffId}>{t('decisionTextFallbackTag')}</span>
                        </Tag>
                      ) : null}
                      {h.riskFlag === true ? (
                        <Tag tone="warning">
                          <span data-decision-risk-tag={h.handoffId}>{t('decisionRiskTag')}</span>
                        </Tag>
                      ) : null}
                    </div>
                  ) : null}
                  {hasStructured ? (
                    <div style={styles.decisionStructuredBody} data-decision-structured={h.handoffId}>
                      {h.summary !== undefined && h.summary.trim() !== '' ? (
                        <p style={styles.decisionSummaryLine} data-decision-summary={h.handoffId} title={h.summary}>
                          {h.summary}
                        </p>
                      ) : null}
                      {h.context !== undefined && h.context.trim() !== '' ? (
                        <p style={styles.decisionContextLine} data-decision-context={h.handoffId} title={h.context}>
                          {t('decisionContextPrefix')}{h.context}
                        </p>
                      ) : null}
                      {h.deliverable !== undefined && h.deliverable.trim() !== '' ? (
                        <p style={styles.decisionDeliverableLine} data-decision-deliverable={h.handoffId} title={h.deliverable}>
                          {t('decisionDeliverablePrefix')}{h.deliverable}
                        </p>
                      ) : null}
                    </div>
                  ) : h.intent !== '' ? (
                    <div style={styles.decisionIntentRow}>
                      <p style={styles.decisionIntent} title={h.intent}>{h.intent}</p>
                    </div>
                  ) : null}
                  {proposerBoardCurrent !== undefined ? (
                    <p style={styles.decisionBoardCurrentLine} data-decision-board-current={h.handoffId} title={proposerBoardCurrent}>
                      {t('decisionBoardCurrentPrefix')}{proposerBoardCurrent}
                    </p>
                  ) : null}
                  {(() => {
                    const effectiveAutoReason = h.autoReason
                      ?? (h.riskFlag === true ? 'risk-flagged' : (h.origin === 'text-fallback' ? 'not-tool' : undefined))
                    if (effectiveAutoReason === undefined || effectiveAutoReason === 'not-pending') return null
                    const reasonText = effectiveAutoReason === 'risk-flagged'
                      ? t('decisionAutoReasonRisk')
                      : effectiveAutoReason === 'loop-detected'
                        ? (h.autoLoopPath !== undefined && h.autoLoopPath.length >= 2
                            ? t('decisionAutoReasonLoopPath', { path: h.autoLoopPath.join(' → ') })
                            : t('decisionAutoReasonLoop', { from: h.fromName, to: h.targetName }))
                        : effectiveAutoReason === 'max-hops'
                          ? t('decisionAutoReasonMaxHops', { hop: (h.hopCount ?? 0) + 1, max: h.autoMaxHops ?? 2 })
                          : effectiveAutoReason === 'no-policy'
                            ? t('decisionAutoReasonNoPolicy')
                            : effectiveAutoReason === 'require-approval'
                              ? t('decisionAutoReasonRequireApproval')
                              : effectiveAutoReason === 'target-stopped'
                                ? t('decisionAutoReasonTargetStopped')
                                : effectiveAutoReason === 'target-errored'
                                  ? t('decisionAutoReasonTargetErrored')
                                  : effectiveAutoReason === 'backend-unavailable'
                                    ? t('decisionAutoReasonBackendUnavailable')
                                    : t('decisionAutoReasonNotTool')
                    const fromBotId = memberBotIdByChatId?.get(h.fromChatId)
                    const toBotId = memberBotIdByChatId?.get(h.targetChatId)
                    const pairAlreadyAuto = fromBotId !== undefined && toBotId !== undefined && (groupPolicies ?? []).some(
                      p => p.enabled !== false && p.mode !== 'require-approval' && p.fromBotId === fromBotId && p.toBotId === toBotId,
                    )
                    const showQuickEnable = effectiveAutoReason === 'no-policy'
                      && onUpdateGroupPolicies !== undefined
                      && fromBotId !== undefined
                      && toBotId !== undefined
                      && fromBotId !== toBotId
                      && !pairAlreadyAuto
                    return (
                      <div
                        style={{ ...styles.decisionTagRow, justifyContent: 'space-between', gap: 6 }}
                        data-decision-auto-reason={effectiveAutoReason}
                        data-decision-auto-reason-id={h.handoffId}
                      >
                        <span style={styles.decisionMetaNote}>
                          {t('decisionAutoReasonPrefix')}{reasonText}
                        </span>
                        {showQuickEnable ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={upgradingPolicy}
                            style={GHOST_LINK_STYLE}
                            data-decision-enable-auto={h.handoffId}
                            onClick={() => { handleEnableAutoPolicyForPair(fromBotId, toBotId) }}
                          >
                            {t('decisionAutoReasonEnablePair')}
                          </Button>
                        ) : null}
                      </div>
                    )
                  })()}
                  <div style={styles.decisionActionsRow}>
                    {onApprovePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={targetBusy || unavailableReason !== undefined || unactionableReason !== undefined || approving || ignoring}
                        data-decision-approve={h.handoffId}
                        onClick={() => { handleApprovePendingHandoff(h, undefined, linkedTask?.status) }}
                      >
                        {approving ? t('roomHandoffApproving') : t('roomHandoffApprove')}
                      </Button>
                    ) : null}
                    {onApprovePendingHandoff !== undefined && isDoneLinkedTask && !(handoffMembers !== undefined && member === undefined) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={targetBusy || unavailableReason !== undefined || approving || ignoring}
                        data-decision-approve-assist={h.handoffId}
                        onClick={() => { handleApprovePendingHandoff(h, undefined, linkedTask?.status, true) }}
                      >
                        {approving ? t('roomHandoffApproving') : t('decisionApproveAsAssist')}
                      </Button>
                    ) : null}
                    {onIgnorePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={approving || ignoring}
                        data-decision-ignore={h.handoffId}
                        onClick={() => { handleIgnorePendingHandoff(h.handoffId) }}
                      >
                        {ignoring ? t('decisionIgnoring') : t('roomHandoffDismiss')}
                      </Button>
                    ) : null}
                    {targetBusy ? (
                      <p style={styles.decisionStatusNote} data-decision-busy-reason={h.handoffId}>
                        {t('roomHandoffErrorBusy', { name: h.targetName })}
                      </p>
                    ) : unavailableReason !== undefined ? (
                      <p style={styles.decisionUnavailableNote} data-decision-unavailable-reason={h.handoffId}>
                        {t('roomHandoffErrorBackendUnavailable', {
                          name: h.targetName,
                          detail: formatBackendUnavailableDetail(unavailableReason, t),
                        })}
                      </p>
                    ) : unactionableReason !== undefined ? (
                      <p style={styles.decisionUnavailableNote} data-decision-unactionable-reason={h.handoffId}>
                        {unactionableReason}
                      </p>
                    ) : null}
                  </div>
                  {errMsg !== undefined && unactionableReason === undefined ? (
                    <p style={styles.errorText} role="alert" data-decision-error={h.handoffId}>{errMsg}</p>
                  ) : null}
                </div>
              )
            })}
            {expiredHandoffs.map((h) => {
              const member = handoffMemberById.get(h.targetChatId)
              const avail = snap.memberAvailability?.[h.targetChatId]
              const targetBusy = member?.busy === true || avail?.busy === true
              const unavailableReason = avail?.unavailableReason
              const memberLeft = handoffMembers !== undefined && member === undefined
              const linkedTask = h.taskId !== undefined ? allTasks.find(item => item.id === h.taskId) : undefined
              const isDoneLinkedTask = linkedTask !== undefined && linkedTask.deletedAt === undefined && linkedTask.status === 'done'
              const isTaskOnly = h.sourceReplySeq === undefined
              const proactiveUnactionableReason = memberLeft
                ? t('roomHandoffErrorNotMember')
                : linkedTask !== undefined && linkedTask.deletedAt !== undefined
                  ? t('roomHandoffErrorNotFound')
                  : isTaskOnly && linkedTask !== undefined && linkedTask.status === 'doing'
                    ? t('decisionTaskHandledBy', { actor: linkedTask.assigneeName ?? linkedTask.updatedBy.name })
                    : isTaskOnly && isDoneLinkedTask
                      ? t('decisionDoneTaskUnactionable', { actor: linkedTask.updatedBy.name })
                      : undefined
              const rejectedEntry = rejectedHandoffs.get(h.handoffId)
              const rejectedReason = rejectedEntry !== undefined
                && rejectedEntry.handoffState === h.state
                && rejectedEntry.taskStatus === linkedTask?.status
                ? rejectedEntry.reason
                : undefined
              const unactionableReason = proactiveUnactionableReason ?? rejectedReason
              const approving = approvingHandoffs.has(h.handoffId)
              const ignoring = ignoringHandoffs.has(h.handoffId)
              const errMsg = handoffErrors.get(h.handoffId)
              const isHighlighted = (highlighted?.kind === 'handoff' && highlighted.id === h.handoffId)
                || localHighlightedHandoffId === h.handoffId
              const hasStructured = (h.summary !== undefined && h.summary.trim() !== '') || (h.context !== undefined && h.context.trim() !== '')
              return (
                <div
                  key={h.handoffId}
                  className="acp-task-blocked-surface"
                  style={{ ...styles.decisionCard, ...(isHighlighted ? styles.decisionCardHighlighted : {}) }}
                  data-decision-handoff={h.handoffId}
                  data-decision-expired={h.handoffId}
                  data-decision-target={h.targetChatId}
                >
                  <div style={styles.decisionTopRow}>
                    <span style={styles.decisionRoute} title={`${h.fromName} → ${h.targetName}`}>
                      <span style={styles.decisionKindPrefixHandoff} data-decision-kind-prefix="handoff">
                        {t('decisionHandoffBadge')}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {h.fromName} → {h.targetName}
                      </span>
                    </span>
                    <span style={styles.decisionTime} title={formatTurnTimeTitle(t, { at: h.createdAt }, now)}>
                      {formatTurnTime(t, { at: h.createdAt }, now)}
                    </span>
                  </div>
                  <div style={styles.decisionTagRow}>
                    <Tag tone="neutral">
                      <span data-decision-expired-tag={h.handoffId}>{t('decisionExpiredTag')}</span>
                    </Tag>
                  </div>
                  {hasStructured ? (
                    <div style={styles.decisionStructuredBody} data-decision-structured={h.handoffId}>
                      {h.summary !== undefined && h.summary.trim() !== '' ? (
                        <p style={styles.decisionSummaryLine} title={h.summary}>{h.summary}</p>
                      ) : null}
                      {h.context !== undefined && h.context.trim() !== '' ? (
                        <p style={styles.decisionContextLine} title={h.context}>
                          {t('decisionContextPrefix')}{h.context}
                        </p>
                      ) : null}
                    </div>
                  ) : h.intent !== '' ? (
                    <div style={styles.decisionIntentRow}>
                      <p style={styles.decisionIntent} title={h.intent}>{h.intent}</p>
                    </div>
                  ) : null}
                  <div style={styles.decisionActionsRow}>
                    {onApprovePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={targetBusy || unavailableReason !== undefined || unactionableReason !== undefined || approving || ignoring}
                        data-decision-manual-approve={h.handoffId}
                        onClick={() => { handleApprovePendingHandoff(h, true, linkedTask?.status) }}
                      >
                        {approving ? t('roomHandoffApproving') : t('roomHandoffManualApprove')}
                      </Button>
                    ) : null}
                    {onApprovePendingHandoff !== undefined && isTaskOnly && isDoneLinkedTask && !memberLeft ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={targetBusy || unavailableReason !== undefined || approving || ignoring}
                        data-decision-approve-assist={h.handoffId}
                        onClick={() => { handleApprovePendingHandoff(h, true, linkedTask?.status, true) }}
                      >
                        {approving ? t('roomHandoffApproving') : t('decisionApproveAsAssist')}
                      </Button>
                    ) : null}
                    {onIgnorePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={approving || ignoring}
                        data-decision-ignore={h.handoffId}
                        onClick={() => { handleIgnorePendingHandoff(h.handoffId) }}
                      >
                        {ignoring ? t('decisionIgnoring') : t('roomHandoffDismiss')}
                      </Button>
                    ) : null}
                    {targetBusy ? (
                      <p style={styles.decisionStatusNote} data-decision-busy-reason={h.handoffId}>
                        {t('roomHandoffErrorBusy', { name: h.targetName })}
                      </p>
                    ) : unavailableReason !== undefined ? (
                      <p style={styles.decisionUnavailableNote} data-decision-unavailable-reason={h.handoffId}>
                        {t('roomHandoffErrorBackendUnavailable', {
                          name: h.targetName,
                          detail: formatBackendUnavailableDetail(unavailableReason, t),
                        })}
                      </p>
                    ) : unactionableReason !== undefined ? (
                      <p style={styles.decisionUnavailableNote} data-decision-unactionable-reason={h.handoffId}>
                        {unactionableReason}
                      </p>
                    ) : null}
                  </div>
                  {errMsg !== undefined && unactionableReason === undefined ? (
                    <p style={styles.errorText} role="alert" data-decision-error={h.handoffId}>{errMsg}</p>
                  ) : null}
                </div>
              )
            })}
          </section>
        ) : null}

        {/* D174: Lightweight inline upgrade prompt after manual allow — stays visible even if decisionCount drops to 0. */}
        {pendingUpgrade !== undefined ? (
          <div
            style={styles.upgradePromptCard}
            data-handoff-upgrade-prompt=""
            data-handoff-upgrade-from={pendingUpgrade.fromBotId}
            data-handoff-upgrade-to={pendingUpgrade.toBotId}
          >
            <p style={styles.upgradePromptText}>
              {t('handoffUpgradePrompt', { from: pendingUpgrade.fromName, to: pendingUpgrade.toName })}
            </p>
            <div style={styles.upgradePromptActions}>
              <Button
                size="sm"
                variant="outline"
                disabled={upgradingPolicy}
                data-handoff-upgrade-confirm=""
                onClick={handleConfirmUpgrade}
              >
                {t('handoffUpgradeConfirm')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={upgradingPolicy}
                data-handoff-upgrade-dismiss=""
                onClick={() => { setPendingUpgrade(undefined); setPolicyActionError(undefined) }}
              >
                {t('handoffUpgradeDismiss')}
              </Button>
            </div>
            {policyActionError !== undefined ? (
              <p style={{ ...styles.errorText, flexBasis: '100%' }} role="alert">{policyActionError}</p>
            ) : null}
          </div>
        ) : null}

        {/* D120: Compact "Bot 没接" section below "待你拍板" (<= 3 rows, hidden when empty, NOT counted in decisionCount / no amber dot). */}
        {botDeclinedHandoffs.length > 0 ? (
          <section
            style={styles.attentionSection}
            data-shared-domain-section="bot-declined"
            data-bot-declined-count={botDeclinedHandoffs.length}
          >
            <div style={styles.attentionHeader}>
              <span style={styles.attentionTitle}>{t('declinedSectionHeading')}</span>
              <span style={styles.attentionCount}>({botDeclinedHandoffs.length})</span>
            </div>
            {botDeclinedHandoffs.map((h) => {
              const member = handoffMemberById.get(h.targetChatId)
              const avail = snap.memberAvailability?.[h.targetChatId]
              const targetBusy = member?.busy === true || avail?.busy === true
              const unavailableReason = avail?.unavailableReason
              const approving = approvingHandoffs.has(h.handoffId)
              const ignoring = ignoringHandoffs.has(h.handoffId)
              const errMsg = handoffErrors.get(h.handoffId)
              const reasonText = (h.declineReason ?? h.intent).trim()
              const label = t('declinedRowLabel', { target: h.targetName, reason: reasonText })
              return (
                <div
                  key={h.handoffId}
                  style={styles.decisionCard}
                  data-declined-handoff={h.handoffId}
                  data-declined-target={h.targetChatId}
                >
                  <div style={styles.decisionTopRow}>
                    <span style={styles.decisionIntent} title={label}>{label}</span>
                    <span style={styles.decisionTime} title={formatTurnTimeTitle(t, { at: h.updatedAt }, now)}>
                      {formatTurnTime(t, { at: h.updatedAt }, now)}
                    </span>
                  </div>
                  <div style={styles.decisionActionsRow}>
                    {onApprovePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={targetBusy || unavailableReason !== undefined || approving || ignoring}
                        data-declined-manual-approve={h.handoffId}
                        onClick={() => { handleApprovePendingHandoff(h, true) }}
                      >
                        {approving ? t('roomHandoffApproving') : t('roomHandoffManualApprove')}
                      </Button>
                    ) : null}
                    {onIgnorePendingHandoff !== undefined ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={approving || ignoring}
                        data-declined-ignore={h.handoffId}
                        onClick={() => { handleIgnorePendingHandoff(h.handoffId) }}
                      >
                        {ignoring ? t('decisionIgnoring') : t('roomHandoffDismiss')}
                      </Button>
                    ) : null}
                  </div>
                  {errMsg !== undefined ? (
                    <p style={styles.errorText} role="alert" data-declined-error={h.handoffId}>{errMsg}</p>
                  ) : null}
                </div>
              )
            })}
          </section>
        ) : null}

        {/* D210: Active & recently completed (5 min) multi-Bot relay chains — pure derived live workflow view. */}
        {visibleRelayChains.length > 0 ? (() => {
          const hasRunningRelay = visibleRelayChains.some(c => c.state === 'running')
          const hasActiveRelay = visibleRelayChains.some(c => c.state !== 'completed')
          const sectionDot: StateDotState = hasRunningRelay ? 'ongoing' : hasActiveRelay ? 'warning' : 'done'
          const renderRelayNode = (chainId: string, node: PanelGroupRelayNode): ReactNode => {
            const pillStyle = node.state === 'running'
              ? styles.relayNodePillRunning
              : (node.state === 'queued' || node.state === 'awaiting-approval')
                  ? styles.relayNodePillWaiting
                  : styles.relayNodePill
            const suffix = node.state === 'queued'
              ? t('relayNodeQueuedSuffix')
              : node.state === 'awaiting-approval'
                  ? t('relayNodeApprovalSuffix')
                  : undefined
            const canJumpNode = node.jumpSeq !== undefined && onJumpToPost !== undefined
            const inner = (
              <>
                <RelayStatusDot state={relayNodeDotState(node.state)} />
                <span style={styles.relayNodeName}>{node.name}</span>
                {suffix !== undefined ? <span style={styles.relayNodeSuffix}>{suffix}</span> : null}
              </>
            )
            if (canJumpNode) {
              return (
                <button
                  key={`${chainId}:${node.step}`}
                  type="button"
                  style={{ ...pillStyle, ...styles.relayNodeBtn }}
                  title={t('relayNodeJumpTitle', { name: node.name })}
                  data-relay-node={`${chainId}:${node.step}`}
                  data-relay-node-state={node.state}
                  onClick={() => { onJumpToPost(node.jumpSeq!) }}
                >
                  {inner}
                </button>
              )
            }
            return (
              <span
                key={`${chainId}:${node.step}`}
                style={pillStyle}
                data-relay-node={`${chainId}:${node.step}`}
                data-relay-node-state={node.state}
              >
                {inner}
              </span>
            )
          }
          return (
            <section
              style={styles.relaySection}
              data-shared-domain-section="relay-chains"
              data-relay-chain-count={visibleRelayChains.length}
            >
              <div style={styles.relayHeader}>
                <RelayStatusDot state={sectionDot} />
                <span style={styles.relayTitle}>
                  {hasActiveRelay ? t('relaySectionActiveHeading') : t('relaySectionRecentHeading')}
                </span>
                <span style={styles.relayCount} data-relay-chain-badge="">
                  ({visibleRelayChains.length})
                </span>
              </div>
              {visibleRelayChains.map((chain) => {
                const isLong = chain.nodes.length > RELAY_COLLAPSE_THRESHOLD
                const isExpanded = expandedRelayChains.has(chain.id)
                const hiddenCount = isLong && !isExpanded ? chain.nodes.length - 3 : 0
                const shownNodes: readonly (PanelGroupRelayNode | 'fold')[] = hiddenCount > 0
                  ? [chain.nodes[0]!, 'fold', chain.nodes[chain.nodes.length - 2]!, chain.nodes[chain.nodes.length - 1]!]
                  : chain.nodes
                const elapsedMs = Math.max(0, (chain.completedAt ?? relayNow) - chain.startedAt)
                const showSummary = chain.summary !== undefined && chain.summary.trim() !== '' && chain.summary.trim() !== chain.title.trim()
                return (
                  <div
                    key={chain.id}
                    style={chain.state === 'running' ? styles.relayCardActive : styles.relayCard}
                    data-relay-chain={chain.id}
                    data-relay-state={chain.state}
                  >
                    <div style={styles.relayCardTop}>
                      <p style={styles.relayCardTitle} title={chain.title}>{chain.title}</p>
                      <Tag tone={relayChainTagTone(chain.state)}>
                        {relayChainStateLabel(chain.state, t)}
                      </Tag>
                    </div>
                    <div style={styles.relayCardMeta}>
                      <span>{t('relayHopCount', { count: chain.hopCount })}</span>
                      <MetaDot style={META_DOT_INLINE_STYLE} />
                      <span data-relay-elapsed={chain.id}>{formatPanelDuration(t, elapsedMs)}</span>
                      {chain.state === 'completed' ? (
                        <>
                          <MetaDot style={META_DOT_INLINE_STYLE} />
                          <span title={formatTurnTimeTitle(t, { at: chain.completedAt ?? chain.updatedAt }, relayNow)}>
                            {formatTurnTime(t, { at: chain.completedAt ?? chain.updatedAt }, relayNow)}
                          </span>
                        </>
                      ) : null}
                    </div>
                    <div style={styles.relayNodesRow} data-relay-nodes={chain.id}>
                      {shownNodes.map((item, idx) => (
                        <span key={item === 'fold' ? `${chain.id}:fold` : `${chain.id}:slot:${item.step}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}>
                          {idx > 0 ? <span style={styles.relayNodeArrow} aria-hidden="true">→</span> : null}
                          {item === 'fold' ? (
                            <button
                              type="button"
                              style={styles.relayFoldBtn}
                              data-relay-expand={chain.id}
                              onClick={() => { toggleRelayChain(chain.id) }}
                            >
                              {t('relayHiddenSteps', { count: hiddenCount })}
                            </button>
                          ) : renderRelayNode(chain.id, item)}
                        </span>
                      ))}
                      {isLong && isExpanded ? (
                        <button
                          type="button"
                          style={styles.relayFoldBtn}
                          data-relay-collapse={chain.id}
                          onClick={() => { toggleRelayChain(chain.id) }}
                        >
                          {t('boardCollapse')}
                        </button>
                      ) : null}
                    </div>
                    {showSummary ? (
                      <p style={styles.relaySummary} title={chain.summary}>{chain.summary}</p>
                    ) : null}
                  </div>
                )
              })}
            </section>
          )
        })() : null}

        {/* D116 Block C / D174 / D204 / D210: Tier-2 persistent attention notices (member error/abort, 2h cap, ignored handoffs, auto-handoff failure) — never steals focus or pops modals. */}
        {attentionNotices.length > 0 ? (() => {
          const alertNotices = attentionNotices.filter(n => n.kind !== 'auto-handoff')
          const hasAlertNotice = alertNotices.length > 0
          const formatMemberErrorLead = (authorName: string, rawReason: string): string => {
            const normalized = rawReason.trim().toLowerCase()
            if (normalized === 'quota') return t('attentionMemberErrorQuota', { name: authorName })
            if (normalized === 'auth-required' || normalized === 'login-required') {
              return t('attentionMemberErrorAuth', { name: authorName })
            }
            if (normalized === 'upstream-unavailable') {
              return t('attentionMemberErrorUpstream', { name: authorName })
            }
            if (normalized === 'service-version-mismatch') {
              return t('attentionMemberErrorVersion', { name: authorName })
            }
            if (normalized === 'file-unsupported-backend' || normalized === 'image-unsupported-backend') {
              return t('attentionMemberErrorAttachment', { name: authorName })
            }
            return t('attentionMemberError', { name: authorName })
          }
          return (
            <section
              style={styles.attentionSection}
              data-shared-domain-section="attention"
              data-attention-count={attentionNotices.length}
            >
              <div style={styles.attentionHeader}>
                <StateDot state={hasAlertNotice ? 'error' : 'idle'} />
                <span style={styles.attentionTitle}>{t('attentionSectionHeading')}</span>
                <span style={hasAlertNotice ? styles.attentionCount : styles.attentionCountCalm} data-attention-badge="">
                  ({attentionNotices.length})
                </span>
                {alertNotices.length > 1 && onDismissAttention !== undefined ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={dismissingNotices.has('__all__')}
                    style={styles.attentionDismissAllBtn}
                    data-attention-dismiss-all=""
                    onClick={() => { handleDismissAttention(undefined) }}
                  >
                    {t('attentionDismissAllBtn')}
                  </Button>
                ) : null}
              </div>
              {attentionNotices.map((notice) => {
                const isAutoHandoff = notice.kind === 'auto-handoff'
                const lead = notice.kind === 'member-error'
                  ? formatMemberErrorLead(notice.authorName, notice.summary)
                  : notice.kind === 'member-aborted'
                    ? t('attentionMemberAborted', { name: notice.authorName })
                    : notice.kind === 'out-of-turn-cap'
                      ? t('attentionOutOfTurnCap', { name: notice.authorName, hours: notice.summary })
                      : isAutoHandoff
                        ? (notice.count !== undefined && notice.count > 1
                            ? t('attentionAutoHandoffCount', { route: notice.authorName, count: notice.count })
                            : t('attentionAutoHandoff', { route: notice.authorName }))
                        : notice.kind === 'auto-handoff-failed'
                          ? t('attentionAutoHandoffFailed', { route: notice.authorName })
                          : t('attentionHandoffIgnored', { route: notice.authorName })
                const showSummary = (notice.kind === 'handoff-ignored' || isAutoHandoff || notice.kind === 'auto-handoff-failed')
                  && notice.summary.trim() !== ''
                const canJump = notice.postSeq !== undefined && onJumpToPost !== undefined
                const matchingPolicy = isAutoHandoff && onUpdateGroupPolicies !== undefined
                  ? (groupPolicies ?? []).find(p =>
                      p.enabled !== false
                      && ((notice.policyId !== undefined && p.id === notice.policyId)
                        || (notice.fromBotId !== undefined && notice.toBotId !== undefined
                          && p.fromBotId === notice.fromBotId && p.toBotId === notice.toBotId)),
                    )
                  : undefined
                const body = (
                  <>
                    <p style={styles.attentionLead} title={lead}>{lead}</p>
                    {showSummary ? (
                      <p style={styles.attentionSummary} title={notice.summary}>{notice.summary}</p>
                    ) : null}
                  </>
                )
                return (
                  <div
                    key={notice.id}
                    style={isAutoHandoff ? styles.attentionCardCalm : styles.attentionCard}
                    data-attention-notice={notice.id}
                    data-attention-kind={notice.kind}
                  >
                    {canJump ? (
                      <button
                        type="button"
                        style={styles.attentionJumpBtn}
                        onClick={() => { onJumpToPost(notice.postSeq!) }}
                      >
                        {body}
                      </button>
                    ) : (
                      <div style={styles.attentionTextWrap}>{body}</div>
                    )}
                    <div style={styles.attentionTrailing}>
                      <span style={styles.decisionTime} title={formatTurnTimeTitle(t, { at: notice.at }, now)}>
                        {formatTurnTime(t, { at: notice.at }, now)}
                      </span>
                      {!isAutoHandoff && onDismissAttention !== undefined ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={dismissingNotices.has(notice.id) || dismissingNotices.has('__all__')}
                          style={styles.attentionDisableBtn}
                          data-attention-dismiss={notice.id}
                          onClick={() => { handleDismissAttention(notice.id) }}
                        >
                          {t('attentionDismissBtn')}
                        </Button>
                      ) : null}
                      {matchingPolicy !== undefined ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={disablingPolicies.has(matchingPolicy.id)}
                          style={styles.attentionDisableBtn}
                          data-attention-disable-policy={matchingPolicy.id}
                          onClick={() => { handleDisableAutoPolicy(matchingPolicy.id) }}
                        >
                          {t('attentionDisablePolicy')}
                        </Button>
                      ) : isAutoHandoff
                        && notice.policyId === 'group-default-auto'
                        && onUpdateGroupPolicies !== undefined
                        && notice.fromBotId !== undefined
                        && notice.toBotId !== undefined ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={disablingPolicies.has(`lock:${notice.fromBotId}->${notice.toBotId}`)}
                          style={styles.attentionDisableBtn}
                          data-attention-lock-pair={`${notice.fromBotId}->${notice.toBotId}`}
                          onClick={() => { handleLockPairRequireApproval(notice.fromBotId!, notice.toBotId!) }}
                        >
                          {t('attentionLockPair')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
              {pendingUpgrade === undefined && policyActionError !== undefined ? (
                <p style={styles.errorText} role="alert">{policyActionError}</p>
              ) : null}
            </section>
          )
        })() : null}

        {/* S1 (D107): Read-only Memory section for the focused Bot in Focus Direct View. */}
        {focusBot !== undefined ? (
          <section style={styles.section} data-shared-domain-section="memory" data-focus-bot-memory={focusBot.chatId}>
            <DisclosureRow
              icon={icons.sparkle}
              title={t('sharedDomainMemoryHeading', { name: focusBot.name })}
              titleClassName={DISCLOSURE_TITLE_CLASS}
              open={memoryOpen}
              expandable
              expandOnRowClick
              onToggle={() => { setMemoryOpen(v => !v) }}
            />
            {memoryOpen ? (
              <div style={styles.sectionBody} data-shared-domain-memory-body="">
                {focusBot.memoryLoading === true ? (
                  <p style={styles.emptyText}>{t('loading')}</p>
                ) : focusBot.memory !== undefined && focusBot.memory.trim() !== '' ? (
                  <div
                    style={styles.memoryBox}
                    className="acp-board-tier-md acp-rail-elevated-scroll"
                    data-focus-bot-memory-text=""
                  >
                    <AcpMarkdownLinks
                      cwd={cwdByChatId?.get(focusBot.chatId) ?? ''}
                      chatId={focusBot.chatId}
                      onPreviewFile={onPreviewFile}
                      onOpenWorkspacePath={onOpenWorkspacePath}
                      t={t}
                    >
                      <DetailMarkdown
                        text={focusBot.memory.replace(/^\s*<!--\s*dsh-bot-(?:excerpts|self)\s*-->\s*$/gm, '').trim()}
                        variant="compact"
                        t={t}
                      />
                    </AcpMarkdownLinks>
                  </div>
                ) : (
                  <p style={styles.emptyText} data-focus-bot-memory-empty="">{t('sharedDomainMemoryEmpty')}</p>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Section 1: Group Work Items */}
        <section style={styles.section} data-shared-domain-section="tasks">
          <DisclosureRow
            icon={icons.sparkle}
            title={`${t('sharedDomainTasksHeading')} (${snap.tasks.length})`}
            titleClassName={DISCLOSURE_TITLE_CLASS}
            open={tasksOpen}
            expandable
            expandOnRowClick
            onToggle={() => { setTasksOpen(v => !v) }}
          />
          {tasksOpen ? (
            <div style={styles.sectionBody} data-shared-domain-tasks-body="">
              {totalTasksCount > 0 ? (
                <div
                  style={styles.kanbanProgressRow}
                  data-domain-tasks-progress=""
                  aria-label={t('kanbanProgressCount', { done: doneTasks.length, total: totalTasksCount })}
                >
                  <div style={styles.kanbanProgressTrack}>
                    <div
                      style={{ ...styles.kanbanProgressFill, width: `${progressPct}%` }}
                      data-domain-tasks-progress-fill=""
                    />
                  </div>
                  <span style={styles.kanbanProgressCount} data-domain-tasks-progress-count="">
                    {t('kanbanProgressCount', { done: doneTasks.length, total: totalTasksCount })}
                  </span>
                </div>
              ) : null}
              {totalTasksCount === 0 && snap.deletedTasks.length === 0 ? (
                <p style={styles.emptyText} data-shared-domain-tasks-empty="">{t('sharedDomainTasksEmpty')}</p>
              ) : null}
              {(
                [
                  { key: 'doing', label: t('taskStatusDoing'), items: kanbanGroups.doing },
                  { key: 'blocked', label: t('taskStatusBlocked'), items: kanbanGroups.blocked },
                  { key: 'waiting', label: t('taskStatusWaiting'), items: kanbanGroups.waiting },
                  { key: 'todo', label: t('taskStatusTodo'), items: kanbanGroups.todo },
                  { key: 'done', label: t('taskStatusDone'), items: kanbanGroups.done },
                ] as const
              ).map(group => {
                if (group.items.length === 0) return null
                const visibleItems = group.key === 'done' && !doneShowAll
                  ? group.items.slice(0, DONE_VISIBLE_LIMIT)
                  : group.items
                const hiddenDone = group.key === 'done' ? Math.max(0, group.items.length - visibleItems.length) : 0
                return (
                  <div key={group.key} style={styles.kanbanGroup} data-domain-task-group={group.key}>
                    <div style={styles.kanbanGroupHeader} data-domain-task-group-header={group.key}>
                      <span style={styles.kanbanGroupLabel}>{group.label}</span>
                      <span style={styles.kanbanGroupCount}>{group.items.length}</span>
                    </div>
                    {visibleItems.map(task => {
                      const prerequisite = prerequisiteByTaskId.get(task.id)
                      const pendingDecision = pendingHandoffByTaskId.get(task.id)
                      // D149 Scheme A: Kanban `todo`/`blocked` cards decouple from `pending` handoffs:
                      // - When a `pending` handoff exists -> quiet "待拍板 ↗" link only (no duplicate button).
                      // - Otherwise (incl. after ignore/expire, bot-declined, self-blocked, plain todo) ->
                      //   human-initiated "唤起 <负责人>" + `⋯` "改派给…" for other members.
                      const wakeTarget = prerequisite === undefined && pendingDecision === undefined
                        ? resolveTaskWakeTarget(task)
                        : undefined
                      const wakeTargetUnavailableReason = wakeTarget !== undefined
                        ? snap.memberAvailability?.[wakeTarget.chatId]?.unavailableReason
                        : undefined
                      const reassignMembers = prerequisite === undefined && pendingDecision === undefined
                        ? (handoffMembers ?? []).filter(m => m.chatId !== wakeTarget?.chatId)
                        : undefined
                      // Legacy pre-D116 fallback when `snap.handoffs === undefined` and `onWakeTaskMember === undefined`.
                      const resolvedTarget = prerequisite === undefined && snap.handoffs === undefined && onWakeTaskMember === undefined
                        ? resolveTaskHandoffTarget(
                            task,
                            task.updatedBy.chatId ?? task.createdBy.chatId,
                            handoffMembers ?? [],
                          )
                        : undefined
                      const handoffApproved = isTaskHandoffApproved?.(task) === true
                      const handoffTarget = resolvedTarget
                      return (
                        <TaskItemCard
                          key={task.id}
                          task={task}
                          deleted={false}
                          highlighted={highlighted?.kind === 'task' && highlighted.id === task.id}
                          justSettled={recentlySettledIds.has(task.id)}
                          prerequisite={prerequisite}
                          now={now}
                          canPurge={onPurgeTask !== undefined}
                          handoffTarget={handoffTarget}
                          handoffApproved={handoffApproved}
                          handoffApproving={approvingTasks.has(task.id)}
                          handoffError={taskHandoffErrors.get(task.id)}
                          onApproveHandoff={onApproveTaskHandoff === undefined ? undefined : handleApproveTaskHandoff}
                          pendingDecisionHandoffId={pendingDecision?.handoffId}
                          onJumpToDecision={handleJumpToDecision}
                          wakeTarget={wakeTarget}
                          wakeTargetUnavailableReason={wakeTargetUnavailableReason}
                          reassignMembers={reassignMembers}
                          wakingTask={wakingTasks.has(task.id)}
                          onWakeMember={onWakeTaskMember === undefined ? undefined : handleWakeTaskMember}
                          onRequestPurge={setPendingPurgeTask}
                          onJumpToPost={onJumpToPost}
                          cwd={cwdByChatId?.get(task.assigneeChatId ?? task.updatedBy.chatId ?? '') ?? groupDefaultCwd}
                          chatId={task.assigneeChatId ?? task.updatedBy.chatId}
                          onPreviewFile={onPreviewFile}
                          onOpenWorkspacePath={onOpenWorkspacePath}
                          t={t}
                        />
                      )
                    })}
                    {group.key === 'done' && group.items.length > DONE_VISIBLE_LIMIT ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        style={styles.boardLinkBtn}
                        data-domain-done-show-more=""
                        onClick={() => { setDoneShowAll(v => !v) }}
                      >
                        {doneShowAll
                          ? t('kanbanDoneCollapse')
                          : t('kanbanDoneShowMore', { count: hiddenDone })}
                      </Button>
                    ) : null}
                  </div>
                )
              })}
              {snap.deletedTasks.length > 0 ? (
                <div style={styles.subFoldWrap} data-shared-domain-deleted-fold="">
                  <DisclosureRow
                    icon={icons.chevronDown}
                    previewChevron={false}
                    title={t('sharedDomainTasksDeletedFold', { count: snap.deletedTasks.length })}
                    titleClassName={DISCLOSURE_TITLE_CLASS}
                    open={deletedOpen}
                    expandable
                    expandOnRowClick
                    onToggle={() => { setDeletedOpen(v => !v) }}
                  />
                  {deletedOpen ? (
                    <div style={{ ...styles.sectionBody, marginTop: 6 }}>
                      {snap.deletedTasks.map(task => (
                        <TaskItemCard
                          key={task.id}
                          task={task}
                          deleted
                          highlighted={highlighted?.kind === 'task' && highlighted.id === task.id}
                          now={now}
                          canPurge={onPurgeTask !== undefined}
                          onRequestPurge={setPendingPurgeTask}
                          onJumpToPost={onJumpToPost}
                          cwd={cwdByChatId?.get(task.assigneeChatId ?? task.updatedBy.chatId ?? '') ?? groupDefaultCwd}
                          chatId={task.assigneeChatId ?? task.updatedBy.chatId}
                          onPreviewFile={onPreviewFile}
                          onOpenWorkspacePath={onOpenWorkspacePath}
                          t={t}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Optional Group Rules (D189): stays compact & folded by default above Member Boards when configured */}
        {(() => {
          const trimmedRules = groupRules?.trim() ?? ''
          if (trimmedRules === '') return null
          const ruleCount = trimmedRules.split('\n').map(l => l.trim()).filter(l => l !== '').length
          return (
            <section style={styles.section} data-shared-domain-group-rules="">
              <div style={styles.itemCard}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, minWidth: 0 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <DisclosureRow
                      icon={icons.chevronDown}
                      previewChevron={false}
                      title={t('sharedDomainGroupRulesHeading', { count: ruleCount })}
                      titleClassName={DISCLOSURE_TITLE_CLASS}
                      open={groupRulesOpen}
                      expandable
                      expandOnRowClick
                      onToggle={() => { setGroupRulesOpen(v => !v) }}
                    />
                  </div>
                  {onOpenGroupSettings !== undefined ? (
                    <Menu
                      open={groupRulesMenuOpen}
                      onClose={() => { setGroupRulesMenuOpen(false) }}
                      portal
                      autoFocus
                      align="end"
                      items={[{ id: 'edit-rules', label: t('sharedDomainGroupRulesEditAction') }]}
                      onSelect={(id) => {
                        setGroupRulesMenuOpen(false)
                        if (id === 'edit-rules') onOpenGroupSettings()
                      }}
                      anchor={(
                        <Button
                          size="sm"
                          variant="ghost"
                          className="acp-kanban-more-btn"
                          style={styles.iconBtn}
                          aria-label={t('sharedDomainMoreActionsAria')}
                          data-group-rules-menu=""
                          data-kanban-more-visible=""
                          onClick={() => { setGroupRulesMenuOpen(v => !v) }}
                        >
                          {icons.more}
                        </Button>
                      )}
                    />
                  ) : null}
                </div>
                {groupRulesOpen ? (
                  <div
                    className="acp-rail-elevated-scroll"
                    style={{ maxHeight: 160, overflowY: 'auto', overflowX: 'hidden', paddingTop: 2 }}
                    data-shared-domain-group-rules-body=""
                  >
                    <BoardMarkdownBlock
                      text={trimmedRules}
                      cwd={groupDefaultCwd ?? '/'}
                      chatId=""
                      onPreviewFile={onPreviewFile}
                      onOpenWorkspacePath={onOpenWorkspacePath}
                      t={t}
                    />
                  </div>
                ) : null}
              </div>
            </section>
          )
        })()}

        {/* Section 2: Per-Bot Boards (D211: folded by default; unmounts children when closed) */}
        <section style={styles.section} data-shared-domain-section="boards">
          <DisclosureRow
            icon={icons.sparkle}
            title={`${t('sharedDomainBoardsHeading')} (${nonEmptyBoardsCount}/${snap.boards.length})`}
            titleClassName={DISCLOSURE_TITLE_CLASS}
            open={boardsOpen}
            expandable
            expandOnRowClick
            onToggle={() => { setBoardsOpen(v => !v) }}
          />
          {boardsOpen ? (
            <div style={styles.sectionBody} data-shared-domain-boards-body="">
              {orderedBoards.length === 0 ? (
                <p style={styles.emptyText}>{t('sharedDomainBoardsEmpty')}</p>
              ) : (
                orderedBoards.map(board => {
                  const avatarInfo = memberAvatars?.get(board.chatId)
                  return (
                    <BoardMemberCard
                      key={board.chatId}
                      board={board}
                      avatar={avatarInfo?.avatar}
                      avatarBadge={avatarInfo?.badge}
                      cwd={cwdByChatId?.get(board.chatId)}
                      expanded={expandedBoards.has(board.chatId)}
                      highlighted={highlighted?.kind === 'board' && highlighted.id === board.chatId}
                      now={now}
                      canClear={onClearBoard !== undefined}
                      onToggleExpand={toggleBoard}
                      onRequestClear={setPendingClearBoard}
                      onJumpToPost={onJumpToPost}
                      onPreviewFile={onPreviewFile}
                      onOpenWorkspacePath={onOpenWorkspacePath}
                      t={t}
                    />
                  )
                })
              )}
            </div>
          ) : null}
        </section>
      </div>

      {/* Safety escape hatch Modal: Clear Board (no text inputs — strictly clear only) */}
      <Modal
        open={pendingClearBoard !== undefined}
        onClose={() => { if (!actionBusy) setPendingClearBoard(undefined) }}
        tone="warning"
        closeLabel={t('cancel')}
        title={pendingClearBoard === undefined ? '' : t('boardClearTitle', { name: pendingClearBoard.authorName })}
      >
        <p style={styles.modalBody}>{t('boardClearBody')}</p>
        <div style={styles.modalFooter}>
          <Button
            size="sm"
            variant="outline"
            disabled={actionBusy}
            data-modal-autofocus=""
            onClick={() => { setPendingClearBoard(undefined) }}
          >
            {t('cancel')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            style={{ color: 'var(--dsw-alias-state-error-primary)' }}
            disabled={actionBusy}
            data-domain-confirm-clear-board=""
            onClick={() => { void confirmClearBoard() }}
          >
            {t('boardClearConfirm')}
          </Button>
        </div>
      </Modal>

      {/* Safety escape hatch Modal: Permanently Purge Task (no text inputs — strictly purge only) */}
      <Modal
        open={pendingPurgeTask !== undefined}
        onClose={() => { if (!actionBusy) setPendingPurgeTask(undefined) }}
        tone="warning"
        closeLabel={t('cancel')}
        title={pendingPurgeTask === undefined ? '' : t('taskPurgeTitle', { title: pendingPurgeTask.title })}
      >
        <p style={styles.modalBody}>{t('taskPurgeBody')}</p>
        <div style={styles.modalFooter}>
          <Button
            size="sm"
            variant="outline"
            disabled={actionBusy}
            data-modal-autofocus=""
            onClick={() => { setPendingPurgeTask(undefined) }}
          >
            {t('cancel')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            style={{ color: 'var(--dsw-alias-state-error-primary)' }}
            disabled={actionBusy}
            data-domain-confirm-purge-task=""
            onClick={() => { void confirmPurgeTask() }}
          >
            {t('taskPurgeConfirm')}
          </Button>
        </div>
      </Modal>
    </aside>
  )
})

/** Strip legacy internal `T-N` prefix from activity summaries so internal IDs never surface in human UI (D105). */
function sanitizeActivitySummary(summary: string): string {
  const cleaned = summary.replace(/^T-\d+\s*(?:[:：\-—·]\s*)?/, '').trim()
  return cleaned !== '' ? cleaned : summary.trim()
}

function clipActivityTitle(text: string, maxChars = 20): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars) return chars.join('')
  return `${chars.slice(0, maxChars).join('')}…`
}

function compactActivityLabel(activity: PanelGroupTurnActivity, t: PanelTranslate): string {
  const short = clipActivityTitle(sanitizeActivitySummary(activity.summary), 20)
  switch (activity.kind) {
    case 'task-created': return t('taskActivityCreated', { summary: short })
    case 'task-updated': return t('taskActivityUpdated', { summary: short })
    case 'task-blocked': return t('taskActivityBlocked', { summary: short })
    case 'task-done': return t('taskActivityDone', { summary: short })
    case 'task-deleted': return t('taskActivityDeleted', { summary: short })
    case 'board-updated': return t('boardActivityUpdated')
    case 'memory-updated': return t('boardActivityMemoryUpdated')
  }
}

function activityChipTitle(activity: PanelGroupTurnActivity, t: PanelTranslate): string {
  const clean = sanitizeActivitySummary(activity.summary)
  switch (activity.kind) {
    case 'task-created': return t('taskActivityCreated', { summary: clean })
    case 'task-updated': return t('taskActivityUpdated', { summary: clean })
    case 'task-blocked': return t('taskActivityBlocked', { summary: clean })
    case 'task-done': return t('taskActivityDone', { summary: clean })
    case 'task-deleted': return t('taskActivityDeleted', { summary: clean })
    case 'board-updated': return t('boardActivityUpdated')
    case 'memory-updated': return t('boardActivityMemoryUpdated')
  }
}

/**
 * Whisper-quiet inline activity references rendered strictly BELOW a `GroupReplyCard`
 * so users can jump straight to mutated tasks/boards in the fixed right panel without
 * duplicating the Bot's reply text (DESIGN-SYSTEM §八.4).
 */
export const RoomActivityChips = memo(function RoomActivityChips({
  entry,
  onSelectActivity,
  t,
}: {
  readonly entry: PanelGroupReplyPost
  readonly onSelectActivity: (target: { readonly kind: 'task' | 'board'; readonly id: string }) => void
  readonly t: PanelTranslate
}): ReactNode {
  const activities = entry.activities
  if (activities === undefined || activities.length === 0) return null
  // D113 B3: Deduplicate repeated `board-updated`, `memory-updated`, and identical `(kind, taskId)` chips in one turn
  // (keeping the latest occurrence so two `write_own_board` calls never render side-by-side duplicate chips).
  const deduped: PanelGroupTurnActivity[] = []
  const seenKeys = new Set<string>()
  for (let i = activities.length - 1; i >= 0; i -= 1) {
    const act = activities[i]!
    const key = act.kind === 'board-updated' || act.kind === 'memory-updated'
      ? act.kind
      : act.taskId !== undefined
        ? `${act.kind}:${act.taskId}`
        : `${act.kind}:${i}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    deduped.push(act)
  }
  deduped.reverse()
  return (
    <div style={styles.chipsRow} data-room-activity-chips={entry.seq}>
      {deduped.map((activity, idx) => {
        const isBlocked = activity.kind === 'task-blocked'
        const label = compactActivityLabel(activity, t)
        const fullTitle = activityChipTitle(activity, t)
        const target: { readonly kind: 'task' | 'board'; readonly id: string } | undefined =
          activity.taskId !== undefined
            ? { kind: 'task', id: activity.taskId }
            : activity.kind === 'board-updated'
              ? { kind: 'board', id: entry.chatId }
              : undefined
        return (
          <button
            key={`${activity.kind}:${activity.taskId ?? idx}:${activity.at}`}
            type="button"
            className="acp-room-activity-link"
            style={{ ...styles.chipBtn, ...(isBlocked ? styles.chipBtnBlocked : {}) }}
            data-room-activity-chip={activity.kind}
            disabled={target === undefined}
            title={fullTitle}
            onClick={() => { if (target !== undefined) onSelectActivity(target) }}
          >
            {isBlocked ? <StateDot state="warning" /> : null}
            <span style={styles.chipText}>{label}{target !== undefined ? ' ↗' : ''}</span>
          </button>
        )
      })}
    </div>
  )
})
