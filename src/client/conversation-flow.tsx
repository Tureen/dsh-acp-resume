/**
 * Unified continuous conversation flow primitives shared by both 1:1 `ChatDetail`
 * and multi-bot `GroupRoomView` (D101-D + D101-D Supplement 3):
 * - Mirrors DSH `dsh-client-ui-chat` (`ChatView.tsx`, `use-chat-scroll.ts`,
 *   `use-chat-reading.ts`, `MessageItem.tsx`, `TurnProcessNodeView.tsx`) using
 *   only public `@deepseek-ai/dsh-client-ui-primitives` and DSH `--dsw-*` tokens.
 * - Eliminates legacy "EarlierHistory / FocalTurn" splitting in favor of one
 *   chronological scroll stream centered at 736px (`--dsh-chat-content-width`),
 *   initial bottom landing, 24px tail-follow threshold, scroll-up unfollow with
 *   floating Jump-to-latest button, and inline single-line turn process disclosure.
 *
 * @module dsh-acp-resume/client/conversation-flow
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from 'react'
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  CARD_BORDER,
  CARD_HOVER_FOOTER_CLASS,
  CARD_HOVER_FOOTER_STYLE,
  CARD_SURFACE,
  FileTypeIcon,
  FONT_SIZE_BODY,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  GHOST_LINK_STYLE,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  StateDot,
  type StateDotState,
} from './panel-chrome.tsx'

/** Matches DSH `use-chat-reading.ts` `FOLLOW_THRESHOLD = 24`. */
export const FOLLOW_THRESHOLD_PX = 24

/**
 * Dynamic bottom reading space ratio (1.9.3, aligned with DSH `use-chat-viewport.ts`
 * `.turnSpacer`): reserves ~50% of viewport height below the final message so new
 * replies land in the upper-middle reading zone (~32%–42% from top) instead of
 * jamming against the composer's top edge.
 */
export const READING_SPACER_RATIO = 0.5

/** Target vertical landing ratio from top of scrollport when anchoring a long reply (~1/3). */
export const READING_ANCHOR_TOP_RATIO = 0.3

/**
 * Minimum latest-card height ratio (1/3 of viewport) to keep upper-1/3 landing (2.1.2 E).
 * Shorter/collapsed/running latest cards land flush at the bottom with no empty reading void.
 */
export const READING_ANCHOR_MIN_HEIGHT_RATIO = 1 / 3

/**
 * While a live reply grows inside the reading zone (`contentEnd - scrollTop <= 78%` of
 * viewport height), keep the viewport rock-still; only once content grows past this
 * threshold do we gently follow downward, keeping comfortable margin above the composer.
 */
export const READING_GROWTH_LIMIT_RATIO = 0.78

/** Pure reading-space scroll target calculator shared by `VirtualizedFlowList` and unit tests. */
export function computeReadingScrollTarget(args: {
  readonly mode: 'anchor' | 'grow'
  readonly viewportHeight: number
  readonly currentScrollTop: number
  readonly totalSize: number
  readonly readingSpacerPx: number
  readonly lastItemStart: number | undefined
  readonly lastItemSize: number | undefined
}): number | undefined {
  const { mode, viewportHeight, currentScrollTop, totalSize, readingSpacerPx, lastItemStart, lastItemSize } = args
  if (viewportHeight <= 0) return undefined
  const contentEnd = Math.max(0, totalSize - readingSpacerPx)
  const maxScroll = Math.max(0, totalSize - viewportHeight)
  const growthLimitPx = Math.round(viewportHeight * READING_GROWTH_LIMIT_RATIO)

  if (mode === 'anchor') {
    if (
      lastItemStart !== undefined
      && lastItemSize !== undefined
      && lastItemSize >= viewportHeight * READING_ANCHOR_MIN_HEIGHT_RATIO
    ) {
      const desired = Math.max(0, Math.round(lastItemStart - viewportHeight * READING_ANCHOR_TOP_RATIO))
      return Math.min(maxScroll, desired)
    }
    // 2.1.2 E: Short latest card (< 1/3 viewport) or unmeasured first frame -> land flush at bottom.
    const desired = Math.max(0, Math.round(contentEnd - viewportHeight))
    return Math.min(maxScroll, desired)
  }

  // `grow` mode: hold viewport completely still while streaming fits inside the reading zone.
  const contentBottomInViewport = contentEnd - currentScrollTop
  if (contentBottomInViewport <= growthLimitPx) return undefined
  const desired = Math.max(0, Math.round(contentEnd - growthLimitPx))
  return Math.min(maxScroll, desired)
}

/** Matches DSH `ConversationRoot` / Orca `46rem` centered reading column width. */
export const READING_COLUMN_STYLE: CSSProperties = {
  maxWidth: 'var(--dsh-chat-content-width, 736px)',
  width: '100%',
  marginInline: 'auto',
  minWidth: 0,
  boxSizing: 'border-box',
}

/** Shared body typography matching `DetailMarkdown variant="body"` 100% verbatim (D101-D). */
export const CONVERSATION_BODY_TYPOGRAPHY: CSSProperties = {
  fontFamily: 'var(--dsw-font-family)',
  fontSize: FONT_SIZE_BODY,
  fontWeight: 400,
  lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
  color: 'var(--dsw-alias-label-primary)',
}

const LONG_PROMPT_COLLAPSE_CHARS = 420
const LONG_PROMPT_COLLAPSE_LINES = 6

let cachedFlowIcons: { readonly chevronDown: ReactNode; readonly chevronRight: ReactNode } | undefined
function flowIcons() {
  if (cachedFlowIcons === undefined) {
    cachedFlowIcons = {
      chevronDown: <IconChevronDownOutlineRegular size={16} />,
      chevronRight: <IconChevronRightOutlineRegular size={12} />,
    }
  }
  return cachedFlowIcons
}

const styles = {
  userRowOuter: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 4,
  },
  userBubble: {
    maxWidth: 'min(720px, 82%)',
    minWidth: 0,
    padding: '10px 16px',
    borderRadius: 'var(--dsw-radius-xl, 16px)',
    background: 'var(--dsw-specific-bubble, var(--dsw-alias-bg-layer-2))',
    border: 'none',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  userText: {
    margin: 0,
    ...CONVERSATION_BODY_TYPOGRAPHY,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  userTextSingleLine: {
    margin: 0,
    ...CONVERSATION_BODY_TYPOGRAPHY,
    display: '-webkit-box',
    WebkitLineClamp: 1,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    overflowWrap: 'anywhere',
  },
  userBubbleCompactRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  userFoldAction: {
    alignSelf: 'flex-start',
    height: 22,
    padding: '0 4px',
    fontSize: FONT_SIZE_MICRO,
    flex: 'none',
  },
  userFoot: {
    ...CARD_HOVER_FOOTER_STYLE,
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    minHeight: 16,
  },
  turnHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minHeight: 24,
    minWidth: 0,
    flexWrap: 'nowrap',
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: '20px',
  },
  turnHeaderLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    flex: '1 1 auto',
    minWidth: 72,
    overflow: 'hidden',
    fontSize: FONT_SIZE_SECONDARY,
    lineHeight: '20px',
  },
  turnHeaderTrail: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    flex: 'none',
    minWidth: 0,
  },
  turnHeaderToggle: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: 24,
    padding: '1px 4px 1px 2px',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    cursor: 'pointer',
    userSelect: 'none',
  },
  turnHeaderStaticMain: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: 24,
  },
  processToggleBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 24,
    padding: '0 4px',
    border: 'none',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  processChevron: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    transition: 'transform 120ms ease',
    flex: 'none',
  },
  processChevronOpen: {
    transform: 'rotate(90deg)',
  },
  floatingCornerStack: {
    position: 'absolute',
    right: 28,
    bottom: 12,
    zIndex: 10,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 8,
    pointerEvents: 'none',
  },
  toBottomSlot: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    zIndex: 8,
    height: 0,
    display: 'flex',
    justifyContent: 'flex-end',
    pointerEvents: 'none',
  },
  toBottomSlotStacked: {
    position: 'static',
    height: 'auto',
    display: 'flex',
    justifyContent: 'flex-end',
    pointerEvents: 'none',
  },
  toBottomBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minWidth: 34,
    height: 34,
    marginTop: -34,
    padding: 0,
    border: '0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    borderRadius: 100,
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-1))',
    backdropFilter: 'blur(8px)',
    boxShadow: 'var(--dsw-elevation-panel)',
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    cursor: 'pointer',
    pointerEvents: 'auto',
  },
  toBottomBtnStacked: {
    marginTop: 0,
  },
  toBottomBtnWithBadge: {
    padding: '0 12px 0 10px',
  },
  userExpandedTopBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    paddingBottom: 4,
    borderBottom: CARD_BORDER,
  },
  userExpandedBody: {
    maxHeight: 'min(360px, 45vh)',
    overflowY: 'auto',
    overscrollBehaviorY: 'auto',
    minWidth: 0,
  },
  olderBar: {
    ...READING_COLUMN_STYLE,
    display: 'flex',
    justifyContent: 'center',
    paddingBottom: 4,
  },
  olderBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    lineHeight: '18px',
    whiteSpace: 'nowrap',
    border: 'none',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    padding: '4px 12px',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-secondary)',
    background: 'var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-hover))',
    cursor: 'pointer',
  },
} satisfies Record<string, CSSProperties>

export interface ContinuousChatScrollOptions {
  /** Identity of the active conversation (`chatId` or `groupId`); changing resets scroll state. */
  readonly resetKey: string
  /** True once initial entries are loaded so initial bottom landing can fire. */
  readonly ready: boolean
  /** Opaque value that changes whenever new tail content / streaming frames arrive. */
  readonly tailSignal: unknown
  /** Number of items currently rendered; used to detect top-prepend pagination and preserve anchor. */
  readonly itemCount?: number
  /** When true (e.g. a Conclusion Card or process panel is expanded), freeze automatic tail-following (D103 Node 5). */
  readonly freezeTail?: boolean
  /**
   * When true, delegate tail landing & growth following to `VirtualizedFlowList`'s
   * reading-space controller (dynamic bottom spacer + upper-third anchor + hold-still
   * while growing) instead of slamming `scrollTop = scrollHeight` on every tick.
   */
  readonly virtualized?: boolean
}

export interface ContinuousChatScrollState {
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly followingTail: boolean
  /** Monotonic counter incremented when caller requests an explicit jump to the reading tail. */
  readonly jumpNonce: number
  readonly onScroll: () => void
  readonly scrollToBottom: () => void
  /** Call right before triggering a top "Load earlier" prepend so scrollTop stays anchored. */
  readonly markPrepending: () => void
}

/**
 * Continuous chat scroll controller aligned with DSH `use-chat-scroll.ts` & `use-chat-reading.ts`:
 * - Lands at the reading tail on initial open.
 * - In `virtualized` mode, cooperates with `VirtualizedFlowList`'s dynamic bottom reading spacer
 *   (upper-third landing + hold-still while streaming fits in viewport).
 * - User scrolling up beyond `FOLLOW_THRESHOLD_PX` (24px) immediately stops auto-following.
 * - Preserves viewport anchor when older pages are prepended at the top.
 */
export function useContinuousChatScroll({
  resetKey,
  ready,
  tailSignal,
  itemCount = 0,
  freezeTail = false,
  virtualized = false,
}: ContinuousChatScrollOptions): ContinuousChatScrollState {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [followingTail, setFollowingTail] = useState(true)
  const [jumpNonce, setJumpNonce] = useState(0)
  const followingRef = useRef(true)
  const freezeTailRef = useRef(freezeTail)
  freezeTailRef.current = freezeTail
  const initializedKeyRef = useRef<string | undefined>(undefined)
  const prependTargetTopRef = useRef<number | undefined>(undefined)
  const prependAnchorRef = useRef<{ readonly scrollHeight: number; readonly scrollTop: number; readonly prevCount: number } | undefined>(undefined)

  const jumpNow = useCallback((el: HTMLDivElement) => {
    prependTargetTopRef.current = undefined
    el.scrollTop = el.scrollHeight
  }, [])

  // Reset state whenever switching chats/groups.
  useLayoutEffect(() => {
    if (initializedKeyRef.current !== resetKey) {
      followingRef.current = true
      setFollowingTail(true)
      prependAnchorRef.current = undefined
      prependTargetTopRef.current = undefined
    }
  }, [resetKey])

  // Compensate scrollTop when a top-prepend completes so the reader's current line never jumps.
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current
    const el = scrollRef.current
    if (anchor === undefined || el === null || itemCount <= anchor.prevCount) return
    prependAnchorRef.current = undefined
    const delta = el.scrollHeight - anchor.scrollHeight
    if (delta > 0) {
      const target = anchor.scrollTop + delta
      prependTargetTopRef.current = target
      el.scrollTop = target
    }
  }, [itemCount])

  // Initial open landing: jump immediately to the latest turn.
  // For virtualized callers, bump `jumpNonce` from this parent layout effect AFTER
  // `<div ref={scrollRef}>` is guaranteed attached (React 18 runs child layout effects
  // before parent host refs attach), waking up both `useVirtualizer` and upper-third landing!
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!ready || el === null) return
    if (initializedKeyRef.current !== resetKey) {
      initializedKeyRef.current = resetKey
      followingRef.current = true
      setFollowingTail(true)
      if (virtualized) setJumpNonce(n => n + 1)
      else jumpNow(el)
    }
  }, [jumpNow, ready, resetKey, virtualized])

  // Follow tail on streaming / new turn growth ONLY while `followingTail === true` and not frozen.
  useLayoutEffect(() => {
    if (virtualized) return
    const el = scrollRef.current
    if (el === null || !ready || initializedKeyRef.current !== resetKey) return
    if (!followingRef.current || freezeTailRef.current) return
    jumpNow(el)
  }, [jumpNow, ready, resetKey, tailSignal, virtualized])

  // Also keep scroll bottom synced on ResizeObserver growth inside non-virtualized columns.
  useEffect(() => {
    if (virtualized) return
    const el = scrollRef.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    const firstChild = el.firstElementChild
    if (firstChild === null) return
    const observer = new ResizeObserver(() => {
      if (followingRef.current && !freezeTailRef.current && prependAnchorRef.current === undefined) {
        jumpNow(el)
      }
    })
    observer.observe(firstChild)
    return () => { observer.disconnect() }
  }, [jumpNow, resetKey, virtualized])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    if (prependTargetTopRef.current !== undefined) {
      const expected = prependTargetTopRef.current
      prependTargetTopRef.current = undefined
      if (Math.abs(el.scrollTop - expected) < 2) return
    }
    if (el.dataset.acpProgrammaticTop !== undefined) {
      const expected = Number(el.dataset.acpProgrammaticTop)
      delete el.dataset.acpProgrammaticTop
      if (Number.isFinite(expected) && Math.abs(el.scrollTop - expected) < 2) return
    }
    const spacerAttr = virtualized
      ? el.querySelector<HTMLElement>('[data-reading-spacer]')?.getAttribute('data-reading-spacer')
      : null
    const rawSpacerPx = spacerAttr !== null && spacerAttr !== undefined ? (Number(spacerAttr) || 0) : 0
    // Cap reading spacer against actual `clientHeight` so a fallback spacer never exceeds the viewport.
    const readingSpacerPx = el.clientHeight > 0
      ? Math.min(rawSpacerPx, Math.round(el.clientHeight * READING_SPACER_RATIO))
      : rawSpacerPx
    const contentEnd = Math.max(0, el.scrollHeight - readingSpacerPx)
    const distance = contentEnd - el.scrollTop - el.clientHeight
    const anchoredTop = el.dataset.acpAnchoredTop !== undefined ? Number(el.dataset.acpAnchoredTop) : Number.NaN
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const scrolledUpFromAnchor = Number.isFinite(anchoredTop)
      && (anchoredTop - el.scrollTop) > FOLLOW_THRESHOLD_PX
      && el.scrollTop < (maxScroll - FOLLOW_THRESHOLD_PX)
    const nearBottom = distance <= FOLLOW_THRESHOLD_PX && !scrolledUpFromAnchor
    if (nearBottom !== followingRef.current) {
      followingRef.current = nearBottom
      setFollowingTail(nearBottom)
    }
  }, [virtualized])

  const scrollToBottom = useCallback(() => {
    followingRef.current = true
    setFollowingTail(true)
    const el = scrollRef.current
    if (virtualized) {
      if (el !== null) el.dataset.acpJumpKind = 'bottom'
      setJumpNonce(n => n + 1)
      return
    }
    if (el !== null) jumpNow(el)
  }, [jumpNow, virtualized])

  const markPrepending = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    prependAnchorRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      prevCount: itemCount,
    }
  }, [itemCount])

  return { scrollRef, followingTail, jumpNonce, onScroll, scrollToBottom, markPrepending }
}

/** Bottom-right floating stack inside a conversation scroll viewport (D137 Position A: running anchor above jump-to-latest). */
export const FloatingViewportCorner = memo(function FloatingViewportCorner({
  children,
}: {
  readonly children?: ReactNode
}): ReactNode {
  return (
    <div style={styles.floatingCornerStack} data-floating-viewport-corner="">
      {children}
    </div>
  )
})

/** Floating bottom-right "Jump to latest" control (with optional unseen-reply count badge during freeze, D103 B2). */
export const JumpToBottomButton = memo(function JumpToBottomButton({
  visible,
  badge,
  stacked = false,
  onClick,
  t,
}: {
  readonly visible: boolean
  readonly badge?: string
  readonly stacked?: boolean
  readonly onClick: () => void
  readonly t: PanelTranslate
}): ReactNode {
  if (!visible) return null
  const hasBadge = badge !== undefined && badge !== ''
  const btnStyle: CSSProperties = {
    ...styles.toBottomBtn,
    ...(stacked ? styles.toBottomBtnStacked : {}),
    ...(hasBadge ? styles.toBottomBtnWithBadge : {}),
  }
  return (
    <div style={stacked ? styles.toBottomSlotStacked : styles.toBottomSlot} data-jump-to-bottom-slot="">
      <button
        type="button"
        style={btnStyle}
        aria-label={t('roomToBottom')}
        title={hasBadge ? `${t('roomToBottom')} (${badge})` : t('roomToBottom')}
        data-jump-to-bottom=""
        data-jump-badge={hasBadge ? badge : undefined}
        onClick={onClick}
      >
        {flowIcons().chevronDown}
        {hasBadge ? <span>{badge}</span> : null}
      </button>
    </div>
  )
})

/** Top pagination button matching DSH `ChatView.tsx` `.older` control (not a collapsible history drawer). */
export const LoadOlderBar = memo(function LoadOlderBar({
  label,
  disabled = false,
  onClick,
}: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick: () => void
}): ReactNode {
  return (
    <div style={styles.olderBar} data-chat-load-older="">
      <button type="button" style={styles.olderBtn} disabled={disabled} onClick={onClick}>
        {label}
      </button>
    </div>
  )
})

function isLongPrompt(text: string, maxLines = LONG_PROMPT_COLLAPSE_LINES, maxChars = LONG_PROMPT_COLLAPSE_CHARS): boolean {
  if (Array.from(text).length > maxChars) return true
  let lines = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1
      if (lines >= maxLines) return true
    }
  }
  return false
}

function previewPromptText(text: string, maxLines = LONG_PROMPT_COLLAPSE_LINES, maxChars = LONG_PROMPT_COLLAPSE_CHARS): string {
  const lines = text.split('\n')
  const slice = lines.slice(0, maxLines).join('\n')
  const chars = Array.from(slice)
  if (chars.length > maxChars) {
    return `${chars.slice(0, maxChars).join('').trimEnd()}…`
  }
  return lines.length > maxLines ? `${slice.trimEnd()}…` : slice
}

/** Format attachment byte size consistently across Group Room & Direct Chat (D153). */
export function formatAttachmentFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Unified clickable file attachment chip shared by Group Room & Direct Chat user posts (D153).
 * Visually aligned with Bot reply deliverable chips (`FileTypeIcon` + filename ellipsis + muted byte size).
 */
export const UserPostAttachmentFileChip = memo(function UserPostAttachmentFileChip({
  file,
  onClick,
}: {
  readonly file: import('./face.ts').PanelGroupPostFile
  readonly onClick?: () => void
}): ReactNode {
  return (
    <button
      type="button"
      data-post-file-chip=""
      data-post-file-path={file.path}
      title={file.name}
      disabled={onClick === undefined}
      onClick={e => {
        if (onClick === undefined) return
        e.stopPropagation()
        onClick()
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        height: 24,
        padding: '0 8px',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        fontFamily: 'inherit',
        fontSize: FONT_SIZE_MICRO,
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: onClick === undefined ? 'default' : 'pointer',
        maxWidth: 'min(260px, 100%)',
        minWidth: 0,
      }}
    >
      {typeof FileTypeIcon === 'function' ? <FileTypeIcon path={file.name} size={13} /> : null}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: '0 1 auto' }}>
        {file.name}
      </span>
      <span style={{ color: 'var(--dsw-alias-label-tertiary)', flex: 'none', whiteSpace: 'nowrap' }}>
        {formatAttachmentFileSize(file.size)}
      </span>
    </button>
  )
})

/**
 * Unified right-aligned user message row shared by `GroupRoomView` and `ChatDetail` (D101-D / D103):
 * - Zero "你 / You" author top row.
 * - Neutral DSH surface (`--dsw-alias-card-fill` + `0.5px border-l2` + `--dsw-radius-md`).
 * - Body typography 100% identical to Bot reply (`--dsw-font-family`, 14px, 400, 24px line-height).
 * - Long prompts fold cleanly (Group Room: ≥3 lines or >160 chars -> 1st line + 「查看指令」; 1:1 ChatDetail: ≥6 lines or >420 chars).
 * - Optional `attachments` slot stays visible below text even when long text is folded (D153).
 */
export const ConversationUserRow = memo(function ConversationUserRow({
  children,
  attachments,
  collapsedPreview,
  rawText,
  collapsibleLongText = false,
  collapseLines = LONG_PROMPT_COLLAPSE_LINES,
  collapseChars = LONG_PROMPT_COLLAPSE_CHARS,
  truncatedOnDisk = false,
  onRequestFull,
  footer,
  alwaysShowFooter = false,
  dataAttributes,
  t,
}: {
  readonly children?: ReactNode
  /** Attachments (images / files) rendered inside the bubble below text; never hidden by long-text folding (D153). */
  readonly attachments?: ReactNode
  /** Optional formatted 1-line preview used when `children` is supplied and the prompt is folded (e.g. `@mention` chips). */
  readonly collapsedPreview?: ReactNode
  /** Plain text for long-prompt auto-folding (used by both `GroupRoomView` and `ChatDetail`). */
  readonly rawText?: string
  readonly collapsibleLongText?: boolean
  readonly collapseLines?: number
  readonly collapseChars?: number
  readonly truncatedOnDisk?: boolean
  readonly onRequestFull?: () => void
  readonly footer?: ReactNode
  readonly alwaysShowFooter?: boolean
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>
  readonly t: PanelTranslate
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const rawCharCount = rawText === undefined ? 0 : Array.from(rawText.trim()).length
  const long = collapsibleLongText && rawText !== undefined && (truncatedOnDisk || isLongPrompt(rawText, collapseLines, collapseChars))
  const compactSingleLine = long && !expanded && collapseLines <= 3
  const displayText = rawText === undefined
    ? undefined
    : long && !expanded
      ? previewPromptText(rawText, compactSingleLine ? 1 : collapseLines, collapseChars)
      : rawText

  const handleToggle = useCallback(() => {
    setExpanded(prev => {
      const next = !prev
      if (next && truncatedOnDisk) onRequestFull?.()
      return next
    })
  }, [onRequestFull, truncatedOnDisk])

  const handleCopy = useCallback(() => {
    if (rawText === undefined || rawText === '') return
    try { void navigator.clipboard?.writeText(rawText) } catch { /* ignore */ }
    setCopied(true)
    setTimeout(() => { setCopied(false) }, 1500)
  }, [rawText])

  const expandLabel = rawCharCount > 120
    ? t('roomExpandPromptWithChars', { count: rawCharCount })
    : t('roomExpandPrompt')

  return (
    <div
      className="acp-room-post"
      style={styles.userRowOuter}
      data-conversation-user-row=""
      data-user-prompt-folded={long && !expanded ? '' : undefined}
      data-room-reading-col=""
      {...dataAttributes}
    >
      <div style={styles.userBubble} data-conversation-user-bubble="">
        {compactSingleLine ? (
          <div style={styles.userBubbleCompactRow}>
            <p style={styles.userTextSingleLine} data-conversation-user-text="">
              {collapsedPreview ?? displayText}
            </p>
            <Button
              size="sm"
              variant="ghost"
              style={{ ...GHOST_LINK_STYLE, ...styles.userFoldAction }}
              aria-expanded={false}
              data-user-prompt-toggle=""
              onClick={handleToggle}
            >
              {expandLabel}
            </Button>
          </div>
        ) : long && expanded ? (
          <>
            <div style={styles.userExpandedTopBar} data-user-prompt-topbar="">
              <Button
                size="sm"
                variant="ghost"
                style={{ ...GHOST_LINK_STYLE, ...styles.userFoldAction }}
                data-user-prompt-copy=""
                onClick={handleCopy}
              >
                {t(copied ? 'roomCopiedPrompt' : 'roomCopyPrompt')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                style={{ ...GHOST_LINK_STYLE, ...styles.userFoldAction }}
                aria-expanded={true}
                data-user-prompt-toggle=""
                onClick={handleToggle}
              >
                {t('roomCollapsePrompt')}
              </Button>
            </div>
            <div style={styles.userExpandedBody} data-user-prompt-expanded-body="">
              <div style={styles.userText} data-conversation-user-text="">
                {children ?? displayText}
              </div>
            </div>
          </>
        ) : (
          <>
            {children !== undefined || (displayText !== undefined && displayText !== '') ? (
              <div style={styles.userText} data-conversation-user-text="">
                {children ?? displayText}
              </div>
            ) : null}
            {long ? (
              <Button
                size="sm"
                variant="ghost"
                style={{ ...GHOST_LINK_STYLE, ...styles.userFoldAction }}
                aria-expanded={expanded}
                data-user-prompt-toggle=""
                onClick={handleToggle}
              >
                {expandLabel}
              </Button>
            ) : null}
          </>
        )}
        {attachments !== undefined && attachments !== null ? attachments : null}
      </div>
      {footer !== undefined && footer !== null ? (
        <div
          className={`acp-room-post-foot ${CARD_HOVER_FOOTER_CLASS}`}
          style={styles.userFoot}
          data-always-visible={alwaysShowFooter ? '' : undefined}
          data-conversation-user-foot=""
        >
          {footer}
        </div>
      ) : null}
    </div>
  )
})

/**
 * Single-line Bot/Assistant turn header shared by `GroupRoomView` and `ChatDetail` (D101-D):
 * - Replaces the old 2-row `replyMetaBar` layout so collapsed cards strictly stay 2 blocks (Header + Body).
 * - Embeds the compact process disclosure button (`status · duration ▸`) inline right in the status header.
 */
export const ConversationTurnHeader = memo(function ConversationTurnHeader({
  dotState,
  stillDot = true,
  lead,
  processLabel,
  processExpanded,
  processDisabled = false,
  processTriggerRef,
  onToggleProcess,
  onProcessKeyDown,
  pinnedActions,
  actions,
  alwaysShowActions = true,
  t,
}: {
  readonly dotState?: StateDotState
  readonly stillDot?: boolean
  readonly lead?: ReactNode
  readonly processLabel?: ReactNode
  readonly processExpanded?: boolean
  readonly processDisabled?: boolean
  readonly processTriggerRef?: RefObject<HTMLElement | null>
  readonly onToggleProcess?: () => void
  readonly onProcessKeyDown?: (e: KeyboardEvent) => void
  /** Urgent actions that remain visible even when secondary actions are hover-revealed (e.g. Stop on running card). */
  readonly pinnedActions?: ReactNode
  readonly actions?: ReactNode
  readonly alwaysShowActions?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const icons = flowIcons()
  const isToggleable = onToggleProcess !== undefined && !processDisabled
  const processIndicator = processLabel !== undefined ? (
    <span style={styles.processToggleBtn}>
      {processLabel}
      {isToggleable ? (
        <span
          aria-hidden="true"
          style={processExpanded === true ? { ...styles.processChevron, ...styles.processChevronOpen } : styles.processChevron}
        >
          {icons.chevronRight}
        </span>
      ) : null}
    </span>
  ) : null

  const leadBlock = (
    <div style={styles.turnHeaderLead}>
      {dotState !== undefined ? (
        <span data-dot={dotState} data-dot-still={stillDot ? '' : undefined} style={{ display: 'inline-flex', flex: 'none' }}>
          <StateDot state={dotState} />
        </span>
      ) : null}
      {lead}
      {lead === undefined ? processIndicator : null}
    </div>
  )

  const handleHeaderKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onToggleProcess?.()
      return
    }
    onProcessKeyDown?.(e)
  }, [onProcessKeyDown, onToggleProcess])

  const hasActions = actions !== undefined && actions !== null
  const showTrail = (pinnedActions !== undefined && pinnedActions !== null) || hasActions

  return (
    <div style={styles.turnHeader} data-conversation-turn-header="" data-turn-head="">
      {isToggleable ? (
        <div
          ref={processTriggerRef as RefObject<HTMLDivElement>}
          role="button"
          tabIndex={0}
          className="acp-room-header-toggle"
          style={styles.turnHeaderToggle}
          aria-expanded={processExpanded === true}
          aria-label={t('roomProcessToggleAria')}
          data-room-process-toggle=""
          onClick={onToggleProcess}
          onKeyDown={handleHeaderKeyDown}
        >
          {leadBlock}
          {lead !== undefined ? processIndicator : null}
        </div>
      ) : (
        <div style={styles.turnHeaderStaticMain}>
          {leadBlock}
          {lead !== undefined ? processIndicator : null}
        </div>
      )}
      {showTrail ? (
        <div style={styles.turnHeaderTrail}>
          {hasActions ? (
            <span
              className={alwaysShowActions ? undefined : 'acp-turn-hover-actions'}
              data-always-visible={alwaysShowActions ? '' : undefined}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
            >
              {actions}
            </span>
          ) : null}
          {pinnedActions !== undefined && pinnedActions !== null ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              {pinnedActions}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

export interface VirtualizedFlowListProps {
  readonly count: number
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly estimateSize: (index: number) => number
  readonly getItemKey: (index: number) => string | number
  readonly renderItem: (index: number) => ReactNode
  readonly gap?: number
  readonly overscan?: number
  readonly paddingEnd?: number
  /** Reserve dynamic reading space (~50% of viewport height) below the last item (1.9.3). Default true. */
  readonly dynamicReadingSpacer?: boolean
  readonly followBottom?: boolean
  /** Monotonic counter from `useContinuousChatScroll.jumpNonce` to re-anchor at upper third on `↓` / send. */
  readonly jumpNonce?: number
  readonly resetKey?: string
  readonly tailSignal?: unknown
  readonly virtualizerRef?: RefObject<Virtualizer<HTMLDivElement, Element> | null>
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>
}

const DEFAULT_INITIAL_RECT = { width: 800, height: 600 }

/**
 * `@tanstack/react-virtual` vertical flow container shared by `GroupRoomView` and `ChatDetail` (D103 / 1.9.3).
 * - Unmounts off-viewport items so 10–50+ rounds of long multi-bot replies stay fast (~8–12 DOM rows mounted).
 * - Measures real heights via `ResizeObserver` in browsers and falls back to `estimateSize` in layout-less jsdom.
 * - Reserves dynamic bottom reading space (~50% of viewport height) so newly arrived replies land in the
 *   upper ~1/3 reading zone instead of pressing against the composer, and holds the viewport still while
 *   streaming growth stays comfortably within the reading zone (`<= 78%` of viewport height).
 */
export function VirtualizedFlowList({
  count,
  scrollRef,
  estimateSize,
  getItemKey,
  renderItem,
  gap = 20,
  overscan = 5,
  paddingEnd = 48,
  dynamicReadingSpacer = true,
  followBottom = false,
  jumpNonce = 0,
  resetKey,
  tailSignal,
  virtualizerRef,
  dataAttributes,
}: VirtualizedFlowListProps): ReactNode {
  const [viewportHeight, setViewportHeight] = useState(0)
  // 2.1.2 E: Only activate the ~50% bottom reading spacer when the latest card is tall (>= 1/3 viewport);
  // short/collapsed/running latest cards keep minimal `paddingEnd` so landing sits flush at the bottom.
  const [lastCardNeedsSpacer, setLastCardNeedsSpacer] = useState(false)
  const [lastMeasuredVersion, setLastMeasuredVersion] = useState(0)
  const countRef = useRef(count)
  countRef.current = count
  const resetKeyRef = useRef<string | undefined>(resetKey)
  resetKeyRef.current = resetKey
  const lastItemKey = count > 0 ? getItemKey(count - 1) : undefined
  const lastScopedKey = lastItemKey === undefined ? undefined : `${resetKey ?? ''}\0${String(lastItemKey)}`
  const lastScopedKeyRef = useRef<string | undefined>(lastScopedKey)
  lastScopedKeyRef.current = lastScopedKey
  const measuredLastRef = useRef<{ readonly scopedKey: string; readonly height: number } | undefined>(undefined)
  const postMeasurePendingKeyRef = useRef<string | undefined>(undefined)
  const flowRootRef = useRef<HTMLDivElement>(null)

  // Scope virtualizer's internal `itemSizeCache` keys by `resetKey` so switching views
  // (e.g. Focus Direct expanded card -> Group Room collapsed card with identical `postSeq:chatId` key)
  // NEVER reuses a stale height from the previous view, while keeping DOM `data-virtual-key` unchanged.
  const virtualGetItemKey = useCallback(
    (index: number) => {
      const raw = getItemKey(index)
      return resetKey === undefined ? raw : `${resetKey}\0${String(raw)}`
    },
    [getItemKey, resetKey],
  )

  const observeElementRect = useCallback(
    (instance: Virtualizer<HTMLDivElement, Element>, cb: (rect: { width: number; height: number }) => void) => {
      const el = instance.scrollElement
      if (el === null) return
      const emit = () => {
        const rect = el.getBoundingClientRect()
        const h = rect.height > 0 ? rect.height : el.clientHeight
        const w = rect.width > 0 ? rect.width : el.clientWidth
        if (h > 0) {
          setViewportHeight(prev => (Math.abs(prev - Math.round(h)) >= 2 ? Math.round(h) : prev))
          cb({ width: w || 800, height: h })
        }
      }
      emit()
      if (typeof ResizeObserver === 'undefined') return
      const observer = new ResizeObserver(emit)
      observer.observe(el)
      return () => { observer.disconnect() }
    },
    [],
  )

  const measureElement = useCallback(
    (el: Element, _entry: ResizeObserverEntry | undefined, instance: Virtualizer<HTMLDivElement, Element>): number => {
      const rectHeight = el.getBoundingClientRect().height
      const idx = Number(el.getAttribute('data-index'))
      const height = rectHeight > 0
        ? rectHeight
        : (Number.isFinite(idx) ? instance.options.estimateSize(idx) : 120)
      if (Number.isFinite(idx) && idx === countRef.current - 1 && lastScopedKeyRef.current !== undefined) {
        const scopedKey = lastScopedKeyRef.current
        const prev = measuredLastRef.current
        if (prev === undefined || prev.scopedKey !== scopedKey || Math.abs(prev.height - height) >= 2) {
          measuredLastRef.current = { scopedKey, height }
          if (postMeasurePendingKeyRef.current === scopedKey) {
            postMeasurePendingKeyRef.current = undefined
            pendingAnchorRef.current = true
            setLastMeasuredVersion(v => v + 1)
          }
        }
      }
      return height
    },
    [],
  )

  const activeReadingSpacerPx = dynamicReadingSpacer && lastCardNeedsSpacer
    ? Math.max(paddingEnd, viewportHeight > 0 ? Math.round(viewportHeight * READING_SPACER_RATIO) : 240)
    : 0
  const effectivePaddingEnd = activeReadingSpacerPx > 0 ? activeReadingSpacerPx : paddingEnd

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    getItemKey: virtualGetItemKey,
    gap,
    overscan,
    paddingEnd: effectivePaddingEnd,
    initialRect: DEFAULT_INITIAL_RECT,
    observeElementRect,
    measureElement,
    useFlushSync: false,
  })

  // D113 A1: Compensate scrollTop ONLY when a row strictly ABOVE the viewport changes height
  // (`item.end <= scrollOffset`), so expanding/collapsing or streaming a visible row NEVER jumps the viewport.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const offset = instance.scrollOffset
    return offset !== null && item.end <= offset
  }

  if (virtualizerRef !== undefined) {
    virtualizerRef.current = virtualizer
  }

  // D113 A1: Re-measure only the affected mounted row whenever any <img> inside it finishes decoding/loading
  // (never clear the whole itemSizeCache via virtualizer.measure()).
  const handleImageLoadCapture = useCallback((e: SyntheticEvent<HTMLDivElement>) => {
    const target = e.target
    if (!(target instanceof HTMLElement) || target.tagName !== 'IMG') return
    const row = target.closest<HTMLElement>('[data-virtual-row]')
    if (row !== null) virtualizer.measureElement(row)
  }, [virtualizer])

  const items = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()

  const prevStateRef = useRef<{
    resetKey?: string
    count: number
    lastItemKey?: string | number
    jumpNonce: number
  }>({ resetKey: undefined, count: 0, lastItemKey: undefined, jumpNonce: -1 })
  const pendingAnchorRef = useRef(false)
  const pendingJumpBottomRef = useRef(false)

  // Adaptive reading-space positioning (2.1.2 E):
  // - Initial open / group switch / new turn:
  //   - Latest card height >= 1/3 viewport -> keep D103 upper-1/3 landing with reading space.
  //   - Latest card height < 1/3 viewport (or unmeasured first frame) -> land flush bottom with zero empty void,
  //     then run ONE single correction once `measureElement` reports the real height.
  // - Explicit floating「回到最新 ↓」click (`el.dataset.acpJumpKind === 'bottom'`) -> jump to latest bottom (unchanged).
  // - Streaming growth within the same item -> hold viewport still until content exceeds 78% of viewport.
  useLayoutEffect(() => {
    if (!followBottom || count <= 0) return
    const el = scrollRef.current
    if (el === null) return

    const prev = prevStateRef.current
    const isResetSwitch = prev.resetKey !== resetKey
    const isExplicitJump = !isResetSwitch && el.dataset.acpJumpKind === 'bottom'
    if (el.dataset.acpJumpKind !== undefined) delete el.dataset.acpJumpKind
    if (isResetSwitch) {
      if (measuredLastRef.current?.scopedKey !== lastScopedKey) {
        measuredLastRef.current = undefined
      }
      pendingJumpBottomRef.current = false
    } else if (isExplicitJump) {
      pendingJumpBottomRef.current = true
    }
    const isAnchorTrigger = isResetSwitch
      || prev.jumpNonce !== jumpNonce
      || count > prev.count
      || prev.lastItemKey !== lastItemKey
    prevStateRef.current = { resetKey, count, lastItemKey, jumpNonce }

    if (isAnchorTrigger) {
      pendingAnchorRef.current = true
      if (!isExplicitJump && lastScopedKey !== undefined && measuredLastRef.current?.scopedKey !== lastScopedKey) {
        postMeasurePendingKeyRef.current = lastScopedKey
      }
    }

    const activeHeight = el.clientHeight > 0 ? el.clientHeight : (viewportHeight > 0 ? viewportHeight : DEFAULT_INITIAL_RECT.height)
    const lastVItem = items.find(v => v.index === count - 1)
    const measuredLastHeight = lastScopedKey !== undefined && measuredLastRef.current?.scopedKey === lastScopedKey
      ? measuredLastRef.current.height
      : undefined
    const effectiveLastSize = measuredLastHeight ?? lastVItem?.size

    if (pendingAnchorRef.current && !pendingJumpBottomRef.current) {
      // Sync spacer requirement before applying the final anchor position so short cards never carry a 50% void
      // and tall cards always get enough space to anchor cleanly at upper ~1/3.
      const wantsSpacer = dynamicReadingSpacer
        && effectiveLastSize !== undefined
        && activeHeight > 0
        && effectiveLastSize >= activeHeight * READING_ANCHOR_MIN_HEIGHT_RATIO
      if (wantsSpacer !== lastCardNeedsSpacer) {
        setLastCardNeedsSpacer(wantsSpacer)
        return
      }
    }

    const activeSpacerPx = activeReadingSpacerPx > 0
      ? Math.min(activeReadingSpacerPx, Math.round(activeHeight * READING_SPACER_RATIO))
      : 0
    const effectiveTotalSize = Math.max(totalSize, el.scrollHeight)

    if (pendingAnchorRef.current && lastVItem === undefined) {
      // Last item is currently unmounted: move virtualizer to the tail using its own scrollable
      // bound (`totalSize - activeHeight`) so TanStack Virtual never clamps backward past
      // `acpProgrammaticTop` and trips scroll-up unfollow.
      const wakeOffset = Math.max(0, totalSize - activeHeight)
      el.dataset.acpProgrammaticTop = String(wakeOffset)
      el.dataset.acpAnchoredTop = String(wakeOffset)
      virtualizer.scrollToOffset(wakeOffset)
      if (Math.abs(el.scrollTop - wakeOffset) >= 1) {
        el.scrollTop = wakeOffset
      }
      return
    }

    const mode: 'anchor' | 'grow' = pendingAnchorRef.current ? 'anchor' : 'grow'
    const forceFlushBottom = pendingJumpBottomRef.current
    const flowTopOffset = flowRootRef.current?.offsetTop ?? 0
    const target = forceFlushBottom
      ? Math.max(0, Math.round(effectiveTotalSize - activeSpacerPx - activeHeight))
      : computeReadingScrollTarget({
          mode,
          viewportHeight: activeHeight,
          currentScrollTop: el.scrollTop,
          totalSize: effectiveTotalSize,
          readingSpacerPx: activeSpacerPx,
          lastItemStart: lastVItem === undefined ? undefined : lastVItem.start + flowTopOffset,
          lastItemSize: effectiveLastSize,
        })

    if (pendingAnchorRef.current && lastVItem !== undefined) {
      pendingAnchorRef.current = false
      pendingJumpBottomRef.current = false
      if (measuredLastHeight !== undefined) {
        postMeasurePendingKeyRef.current = undefined
      }
    }

    if (target !== undefined && Math.abs(el.scrollTop - target) >= 1) {
      el.dataset.acpProgrammaticTop = String(target)
      el.dataset.acpAnchoredTop = String(target)
      el.scrollTop = target
    }
  }, [activeReadingSpacerPx, count, dynamicReadingSpacer, followBottom, items, jumpNonce, lastCardNeedsSpacer, lastItemKey, lastMeasuredVersion, lastScopedKey, resetKey, scrollRef, tailSignal, totalSize, viewportHeight, virtualizer])

  return (
    <div
      ref={flowRootRef}
      style={{
        position: 'relative',
        flex: 'none',
        width: '100%',
        height: totalSize,
        minWidth: 0,
      }}
      data-virtual-flow=""
      data-virtual-total={count}
      data-virtual-mounted={items.length}
      data-virtual-reset-key={resetKey}
      data-reading-spacer={activeReadingSpacerPx}
      onLoadCapture={handleImageLoadCapture}
      {...dataAttributes}
    >
      {items.map(vItem => (
        <div
          key={vItem.key}
          data-index={vItem.index}
          data-virtual-row={vItem.index}
          data-virtual-key={String(getItemKey(vItem.index))}
          ref={virtualizer.measureElement}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            transform: `translateY(${vItem.start}px)`,
            minWidth: 0,
            boxSizing: 'border-box',
          }}
        >
          {renderItem(vItem.index)}
        </div>
      ))}
    </div>
  )
}

/** One proportional segment in {@link FlowTurnRail} (D105, aligned with DSH `TurnNavigator`). */
export interface FlowTurnRailItem {
  readonly key: string
  readonly label: string
  readonly preview?: string
  readonly tone: 'post' | 'reply' | 'running' | 'error' | 'warning'
  /** Relative size hint (e.g. estimated px height) used before virtualizer measures the row. */
  readonly weight: number
}

export interface FlowTurnRailProps {
  readonly items: readonly FlowTurnRailItem[]
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly virtualizerRef?: RefObject<Virtualizer<HTMLDivElement, Element> | null>
  readonly onNavigate: (index: number) => void
  readonly t: PanelTranslate
}

function railSegmentColor(_tone: FlowTurnRailItem['tone'], focal: boolean, inView: boolean, previewed: boolean): string {
  // D149 (2.1.7): FlowTurnRail is pure position navigation (aligned with DSH) — no semantic tone coloring.
  // Status indicators live in right-rail amber badge, left-rail blue dot, and the running anchor pill.
  if (focal) return 'var(--dsw-alias-label-primary)'
  if (previewed || inView) return 'var(--dsw-alias-label-tertiary)'
  return 'var(--dsw-alias-border-l4, var(--dsw-alias-border-l3))'
}

/**
 * Compute proportional clickable segment heights (4–26px) for every item in a virtualized flow
 * using virtualizer measurements when available and `item.weight` as fallback.
 */
export function computeTurnRailHeights(
  items: readonly FlowTurnRailItem[],
  measuredSizes?: readonly number[],
): readonly number[] {
  if (items.length === 0) return []
  const raw = items.map((item, i) => {
    const m = measuredSizes?.[i]
    return m !== undefined && Number.isFinite(m) && m > 0 ? m : Math.max(40, item.weight)
  })
  const minVal = Math.min(...raw)
  const maxVal = Math.max(...raw)
  const span = Math.max(1, maxVal - minVal)
  return raw.map(val => {
    if (maxVal === minVal) return 10
    const norm = (val - minVal) / span
    return Math.round(5 + norm * 19)
  })
}

const railStyles = {
  frame: {
    position: 'absolute',
    top: '50%',
    right: 6,
    transform: 'translateY(-50%)',
    zIndex: 7,
    width: 20,
    maxHeight: 'min(calc(100% - 48px), 420px)',
    display: 'flex',
    flexDirection: 'column',
    pointerEvents: 'auto',
    contain: 'layout',
  },
  scroller: {
    position: 'relative',
    maxHeight: 'inherit',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: '4px 0',
    boxSizing: 'border-box',
  },
  segmentBtn: {
    position: 'relative',
    width: '100%',
    padding: '2px 2px 1px',
    border: 'none',
    background: 'transparent',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'flex-end',
    cursor: 'pointer',
    flex: 'none',
    boxSizing: 'border-box',
  },
  segmentBar: {
    display: 'block',
    height: 2,
    borderRadius: 2,
    transformOrigin: 'right center',
  },
  preview: {
    position: 'absolute',
    right: 'calc(100% + 8px)',
    top: '50%',
    transform: 'translateY(-50%)',
    width: 240,
    maxWidth: 'min(240px, 50vw)',
    padding: '8px 10px',
    borderRadius: 'var(--dsw-radius-lg, 10px)',
    background: 'var(--dsw-alias-bg-layer-1)',
    border: '0.5px solid var(--dsw-alias-border-l2)',
    boxShadow: 'var(--dsw-elevation-panel)',
    color: 'var(--dsw-alias-label-primary)',
    pointerEvents: 'none',
    zIndex: 8,
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
  },
  previewTitle: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    lineHeight: '17px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewBody: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
  },
} satisfies Record<string, CSSProperties>

/**
 * Shared DSH-aligned Turn Rail for Group Room and Bot Full Session (D105):
 * - Strictly 1 segment per flow item, proportional to virtualized row height.
 * - Status-colored segments (running blue / error red / warning amber) sync with header pills & cards.
 * - Active viewport range highlighted; hover shows compact preview; click jumps & flashes target row.
 * - Zero continuous CSS animations (D56/D62/D77 compliant).
 */
const TURN_RAIL_MAX_SEGMENTS = 60

const TURN_RAIL_TONE_PRIORITY: Readonly<Record<FlowTurnRailItem['tone'], number>> = {
  running: 4,
  error: 3,
  warning: 2,
  post: 1,
  reply: 0,
}

interface TurnRailBucket {
  readonly key: string
  readonly startIdx: number
  readonly endIdx: number
  readonly navIdx: number
  readonly label: string
  readonly preview?: string
  readonly tone: FlowTurnRailItem['tone']
  readonly weight: number
}

function buildTurnRailBuckets(items: readonly FlowTurnRailItem[]): readonly TurnRailBucket[] {
  if (items.length <= TURN_RAIL_MAX_SEGMENTS) {
    return items.map((item, idx) => ({
      key: item.key,
      startIdx: idx,
      endIdx: idx,
      navIdx: idx,
      label: item.label,
      ...(item.preview === undefined ? {} : { preview: item.preview }),
      tone: item.tone,
      weight: item.weight,
    }))
  }
  // D113 B5: Bucket >60 flow items into <=60 proportional segments so 50-100 turn sessions stay <=120 DOM nodes.
  const buckets: TurnRailBucket[] = []
  const count = items.length
  for (let b = 0; b < TURN_RAIL_MAX_SEGMENTS; b += 1) {
    const startIdx = Math.floor((b * count) / TURN_RAIL_MAX_SEGMENTS)
    const endIdx = Math.max(startIdx, Math.floor(((b + 1) * count) / TURN_RAIL_MAX_SEGMENTS) - 1)
    let bestTone: FlowTurnRailItem['tone'] = 'reply'
    let bestToneIdx = startIdx
    let totalWeight = 0
    for (let i = startIdx; i <= endIdx; i += 1) {
      const it = items[i]!
      totalWeight += Math.max(40, it.weight)
      if (TURN_RAIL_TONE_PRIORITY[it.tone] > TURN_RAIL_TONE_PRIORITY[bestTone]) {
        bestTone = it.tone
        bestToneIdx = i
      }
    }
    const rep = items[bestToneIdx] ?? items[startIdx]!
    buckets.push({
      key: `bucket:${startIdx}:${endIdx}:${rep.key}`,
      startIdx,
      endIdx,
      navIdx: bestToneIdx,
      label: rep.label,
      ...(rep.preview === undefined ? {} : { preview: rep.preview }),
      tone: bestTone,
      weight: totalWeight,
    })
  }
  return buckets
}

export const FlowTurnRail = memo(function FlowTurnRail({
  items,
  scrollRef,
  virtualizerRef,
  onNavigate,
  t,
}: FlowTurnRailProps): ReactNode {
  const [activeRange, setActiveRange] = useState<readonly [number, number]>(() => [
    Math.max(0, items.length - 1),
    Math.max(0, items.length - 1),
  ])
  const [previewIdx, setPreviewIdx] = useState<number | undefined>(undefined)

  const railScrollerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const sc = scrollRef.current
    if (sc === null || items.length < 2) return
    let rafId: number | undefined
    let rafPending = false
    const syncActive = (): void => {
      rafPending = false
      rafId = undefined
      const top = sc.scrollTop
      const viewH = sc.clientHeight > 0 ? sc.clientHeight : 600
      const bottom = top + viewH
      const cache = virtualizerRef?.current?.measurementsCache
      if (cache !== undefined && cache.length >= items.length) {
        let first = -1
        let last = -1
        for (let i = 0; i < items.length; i += 1) {
          const m = cache[i]
          if (m === undefined) continue
          const end = m.start + m.size
          if (end >= top + 8 && m.start <= bottom - 8) {
            if (first === -1) first = i
            last = i
          }
        }
        if (first !== -1) {
          setActiveRange(prev => (prev[0] === first && prev[1] === last ? prev : [first, last]))
          return
        }
      }
      const maxScroll = Math.max(1, sc.scrollHeight - viewH)
      const ratio = Math.min(1, Math.max(0, top / maxScroll))
      const approx = Math.min(items.length - 1, Math.round(ratio * (items.length - 1)))
      setActiveRange(prev => (prev[0] === approx && prev[1] === approx ? prev : [approx, approx]))
    }
    const onScroll = (): void => {
      if (rafPending) return
      rafPending = true
      rafId = requestAnimationFrame(syncActive)
    }
    syncActive()
    sc.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      sc.removeEventListener('scroll', onScroll)
      if (rafId !== undefined) cancelAnimationFrame(rafId)
    }
  }, [items.length, scrollRef, virtualizerRef])

  // D113 B5: Stable memoization (NEVER allocate `measurementsCache.map()` per render) + <=60 bucket cap.
  const buckets = useMemo(() => buildTurnRailBuckets(items), [items])
  const heights = useMemo(() => {
    const cache = virtualizerRef?.current?.measurementsCache
    const bucketSizes = cache !== undefined && cache.length >= items.length
      ? buckets.map(b => {
          let sum = 0
          for (let i = b.startIdx; i <= b.endIdx; i += 1) {
            sum += cache[i]?.size ?? items[i]?.weight ?? 100
          }
          return sum
        })
      : undefined
    return computeTurnRailHeights(buckets, bucketSizes)
  }, [buckets, items, virtualizerRef])

  // D135 C: Focal segment is strictly the turn aligned with the viewport top (`activeRange[0]`).
  const focalItemIdx = Math.min(Math.max(0, activeRange[0]), Math.max(0, items.length - 1))

  // Keep the focal segment visible inside the rail scroller when >40 turns overflow the rail height.
  useEffect(() => {
    const rail = railScrollerRef.current
    if (rail === null || rail.scrollHeight <= rail.clientHeight) return
    const activeEl = rail.querySelector<HTMLElement>('[data-turn-rail-active]')
    if (activeEl === null) return
    const top = activeEl.offsetTop
    const bottom = top + activeEl.offsetHeight
    if (top < rail.scrollTop) {
      rail.scrollTop = Math.max(0, top - 8)
    } else if (bottom > rail.scrollTop + rail.clientHeight) {
      rail.scrollTop = Math.max(0, bottom - rail.clientHeight + 8)
    }
  }, [focalItemIdx])

  if (items.length < 2) return null

  const previewBucket = previewIdx !== undefined ? buckets[previewIdx] : undefined

  return (
    <nav
      style={railStyles.frame}
      aria-label={t('turnRailAria')}
      data-turn-rail=""
      data-turn-rail-count={items.length}
      data-turn-rail-segments={buckets.length}
      onPointerLeave={() => { setPreviewIdx(undefined) }}
    >
      <div ref={railScrollerRef} className="acp-turn-rail-scroller" style={railStyles.scroller} data-turn-rail-scroller="">
        {buckets.map((bucket, idx) => {
          const inView = bucket.startIdx <= activeRange[1] && bucket.endIdx >= activeRange[0]
          const focal = bucket.startIdx <= focalItemIdx && bucket.endIdx >= focalItemIdx
          const previewed = previewIdx === idx
          const isStatusTone = bucket.tone === 'running' || bucket.tone === 'error' || bucket.tone === 'warning'
          const barHeight = heights[idx] ?? 10
          // DSH 0.3.0 TurnNavigator parity + D135 C: 2px-tall hairlines; ONLY the single focal tick takes 18px primary ink.
          const barWidth = focal ? 18 : previewed || isStatusTone ? 16 : inView ? 13 : bucket.tone === 'post' ? 11 : 9
          return (
            <button
              key={bucket.key}
              type="button"
              className="acp-turn-rail-seg"
              style={{ ...railStyles.segmentBtn, height: Math.max(8, barHeight) }}
              aria-label={t('turnRailJumpAria', { index: bucket.navIdx + 1, label: bucket.label })}
              aria-current={focal ? 'true' : undefined}
              data-turn-rail-segment={bucket.navIdx}
              data-turn-rail-tone={bucket.tone}
              data-turn-rail-active={focal ? '' : undefined}
              data-turn-rail-focal={focal ? '' : undefined}
              data-turn-rail-in-view={inView ? '' : undefined}
              onPointerEnter={() => { setPreviewIdx(idx) }}
              onFocus={() => { setPreviewIdx(idx) }}
              onBlur={() => { setPreviewIdx(prev => (prev === idx ? undefined : prev)) }}
              onClick={() => { onNavigate(bucket.navIdx) }}
            >
              <span
                style={{
                  ...railStyles.segmentBar,
                  width: barWidth,
                  background: railSegmentColor(bucket.tone, focal, inView, previewed),
                  opacity: focal || previewed || isStatusTone ? 1 : inView ? 0.55 : 0.65,
                }}
              />
            </button>
          )
        })}
      </div>
      {previewBucket !== undefined ? (
        <div role="tooltip" style={railStyles.preview} data-turn-rail-preview="">
          <span style={railStyles.previewTitle}>{previewBucket.label}</span>
          {previewBucket.preview !== undefined && previewBucket.preview !== '' ? (
            <span style={railStyles.previewBody}>{previewBucket.preview}</span>
          ) : null}
        </div>
      ) : null}
    </nav>
  )
})
