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

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  CARD_BORDER,
  CARD_SURFACE,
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
    padding: '10px 14px',
    borderRadius: 'var(--dsw-radius-md, 12px)',
    background: CARD_SURFACE,
    border: CARD_BORDER,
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
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: 6,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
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
    minWidth: 0,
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
  processToggleBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 24,
    padding: '0 6px',
    border: 'none',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    font: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '18px',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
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
  toBottomSlot: {
    position: 'absolute',
    right: 0,
    bottom: 12,
    left: 0,
    zIndex: 8,
    height: 0,
    display: 'flex',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
  toBottomBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    marginTop: -34,
    padding: 0,
    border: '0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    borderRadius: 100,
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-1))',
    boxShadow: 'var(--dsw-elevation-panel)',
    cursor: 'pointer',
    pointerEvents: 'auto',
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
    font: 'inherit',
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
}

export interface ContinuousChatScrollState {
  readonly scrollRef: RefObject<HTMLDivElement>
  readonly followingTail: boolean
  readonly onScroll: () => void
  readonly scrollToBottom: () => void
  /** Call right before triggering a top "Load earlier" prepend so scrollTop stays anchored. */
  readonly markPrepending: () => void
}

/**
 * Continuous chat scroll controller aligned with DSH `use-chat-scroll.ts` & `use-chat-reading.ts`:
 * - Lands at the bottom on initial open.
 * - Auto-follows bottom on new content / streaming frames ONLY while `followingTail === true` and `!freezeTail`.
 * - User scrolling up beyond `FOLLOW_THRESHOLD_PX` (24px) immediately stops auto-following.
 * - Preserves viewport anchor when older pages are prepended at the top.
 */
export function useContinuousChatScroll({
  resetKey,
  ready,
  tailSignal,
  itemCount = 0,
  freezeTail = false,
}: ContinuousChatScrollOptions): ContinuousChatScrollState {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [followingTail, setFollowingTail] = useState(true)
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

  // Initial open landing: jump immediately to the latest turn at bottom.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!ready || el === null) return
    if (initializedKeyRef.current !== resetKey) {
      initializedKeyRef.current = resetKey
      followingRef.current = true
      setFollowingTail(true)
      jumpNow(el)
    }
  }, [jumpNow, ready, resetKey])

  // Follow tail on streaming / new turn growth ONLY while `followingTail === true` and not frozen.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el === null || !ready || initializedKeyRef.current !== resetKey) return
    if (!followingRef.current || freezeTailRef.current) return
    jumpNow(el)
  }, [jumpNow, ready, resetKey, tailSignal])

  // Also keep scroll bottom synced on ResizeObserver growth inside the column when following tail.
  useEffect(() => {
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
  }, [jumpNow, resetKey])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    if (prependTargetTopRef.current !== undefined) {
      const expected = prependTargetTopRef.current
      prependTargetTopRef.current = undefined
      if (Math.abs(el.scrollTop - expected) < 2) return
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distance <= FOLLOW_THRESHOLD_PX
    if (nearBottom !== followingRef.current) {
      followingRef.current = nearBottom
      setFollowingTail(nearBottom)
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    followingRef.current = true
    setFollowingTail(true)
    const el = scrollRef.current
    if (el !== null) jumpNow(el)
  }, [jumpNow])

  const markPrepending = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    prependAnchorRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      prevCount: itemCount,
    }
  }, [itemCount])

  return { scrollRef, followingTail, onScroll, scrollToBottom, markPrepending }
}

/** Floating 34×34 circular "Jump to latest" control matching DSH `ChatView.tsx:301-312`. */
export const JumpToBottomButton = memo(function JumpToBottomButton({
  visible,
  onClick,
  t,
}: {
  readonly visible: boolean
  readonly onClick: () => void
  readonly t: PanelTranslate
}): ReactNode {
  if (!visible) return null
  return (
    <div style={styles.toBottomSlot} data-jump-to-bottom-slot="">
      <button
        type="button"
        style={styles.toBottomBtn}
        aria-label={t('roomToBottom')}
        title={t('roomToBottom')}
        data-jump-to-bottom=""
        onClick={onClick}
      >
        {flowIcons().chevronDown}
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

/**
 * Unified right-aligned user message row shared by `GroupRoomView` and `ChatDetail` (D101-D / D103):
 * - Zero "你 / You" author top row.
 * - Neutral DSH surface (`--dsw-alias-card-fill` + `0.5px border-l2` + `--dsw-radius-md`).
 * - Body typography 100% identical to Bot reply (`--dsw-font-family`, 14px, 400, 24px line-height).
 * - Long prompts fold cleanly (Group Room: ≥3 lines or >160 chars -> 1st line + 「查看指令」; 1:1 ChatDetail: ≥6 lines or >420 chars).
 */
export const ConversationUserRow = memo(function ConversationUserRow({
  children,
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
              {t('roomExpandPrompt')}
            </Button>
          </div>
        ) : (
          <>
            <p style={styles.userText} data-conversation-user-text="">
              {children ?? displayText}
            </p>
            {long ? (
              <Button
                size="sm"
                variant="ghost"
                style={{ ...GHOST_LINK_STYLE, ...styles.userFoldAction }}
                aria-expanded={expanded}
                data-user-prompt-toggle=""
                onClick={handleToggle}
              >
                {t(expanded ? 'roomCollapsePrompt' : 'roomExpandPrompt')}
              </Button>
            ) : null}
          </>
        )}
      </div>
      {footer !== undefined && footer !== null ? (
        <div
          className="acp-room-post-foot"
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
  readonly processTriggerRef?: RefObject<HTMLButtonElement>
  readonly onToggleProcess?: () => void
  readonly onProcessKeyDown?: (e: KeyboardEvent) => void
  readonly actions?: ReactNode
  readonly alwaysShowActions?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const icons = flowIcons()
  const processNode = processLabel !== undefined ? (
    onToggleProcess !== undefined && !processDisabled ? (
      <button
        ref={processTriggerRef}
        type="button"
        className="acp-room-process-btn"
        style={styles.processToggleBtn}
        aria-expanded={processExpanded === true}
        aria-label={t('roomProcessToggleAria')}
        data-room-process-toggle=""
        onClick={onToggleProcess}
        onKeyDown={onProcessKeyDown}
      >
        {processLabel}
        <span
          aria-hidden="true"
          style={processExpanded === true ? { ...styles.processChevron, ...styles.processChevronOpen } : styles.processChevron}
        >
          {icons.chevronRight}
        </span>
      </button>
    ) : (
      <span style={{ ...styles.processToggleBtn, cursor: 'default' }}>{processLabel}</span>
    )
  ) : null

  return (
    <div style={styles.turnHeader} data-conversation-turn-header="" data-turn-head="">
      <div style={styles.turnHeaderLead}>
        {dotState !== undefined ? (
          <span data-dot={dotState} data-dot-still={stillDot ? '' : undefined} style={{ display: 'inline-flex', flex: 'none' }}>
            <StateDot state={dotState} />
          </span>
        ) : null}
        {lead}
        {lead === undefined ? processNode : null}
      </div>
      <div style={styles.turnHeaderTrail}>
        {lead !== undefined ? processNode : null}
        {actions !== undefined && actions !== null ? (
          <span
            className={alwaysShowActions ? undefined : 'acp-turn-hover-actions'}
            data-always-visible={alwaysShowActions ? '' : undefined}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
          >
            {actions}
          </span>
        ) : null}
      </div>
    </div>
  )
})

export interface VirtualizedFlowListProps {
  readonly count: number
  readonly scrollRef: RefObject<HTMLDivElement>
  readonly estimateSize: (index: number) => number
  readonly getItemKey: (index: number) => string | number
  readonly renderItem: (index: number) => ReactNode
  readonly gap?: number
  readonly overscan?: number
  readonly paddingEnd?: number
  readonly followBottom?: boolean
  readonly resetKey?: string
  readonly tailSignal?: unknown
  readonly virtualizerRef?: MutableRefObject<Virtualizer<HTMLDivElement, Element> | null>
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>
}

const DEFAULT_INITIAL_RECT = { width: 800, height: 600 }

/**
 * `@tanstack/react-virtual` vertical flow container shared by `GroupRoomView` and `ChatDetail` (D103).
 * - Unmounts off-viewport items so 10–50+ rounds of long multi-bot replies stay fast (~8–12 DOM rows mounted).
 * - Measures real heights via `ResizeObserver` in browsers and falls back to `estimateSize` in layout-less jsdom.
 * - Reserves `paddingEnd` (default 48px) so the centered floating `↓` button never overlaps the bottom item.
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
  followBottom = false,
  resetKey,
  tailSignal,
  virtualizerRef,
  dataAttributes,
}: VirtualizedFlowListProps): ReactNode {
  const observeElementRect = useCallback(
    (instance: Virtualizer<HTMLDivElement, Element>, cb: (rect: { width: number; height: number }) => void) => {
      const el = instance.scrollElement
      if (el === null) return
      const emit = () => {
        const rect = el.getBoundingClientRect()
        if (rect.height > 0) {
          cb({ width: rect.width || 800, height: rect.height })
        } else if (el.clientHeight > 0) {
          cb({ width: el.clientWidth || 800, height: el.clientHeight })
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
      const height = el.getBoundingClientRect().height
      if (height > 0) return height
      const idx = Number(el.getAttribute('data-index'))
      return Number.isFinite(idx) ? instance.options.estimateSize(idx) : 120
    },
    [],
  )

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    getItemKey,
    gap,
    overscan,
    paddingEnd,
    initialRect: DEFAULT_INITIAL_RECT,
    observeElementRect,
    measureElement,
    useFlushSync: false,
  })

  if (virtualizerRef !== undefined) {
    virtualizerRef.current = virtualizer
  }

  const items = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()

  // Keep virtualizer anchored at the bottom on initial open, dynamic measure growth (`totalSize`), and live tail updates.
  useLayoutEffect(() => {
    if (!followBottom || count <= 0) return
    virtualizer.scrollToIndex(count - 1, { align: 'end' })
    const el = scrollRef.current
    if (el !== null) {
      el.scrollTop = el.scrollHeight
    }
  }, [count, followBottom, resetKey, scrollRef, tailSignal, totalSize, virtualizer])

  return (
    <div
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
      {...dataAttributes}
    >
      {items.map(vItem => (
        <div
          key={vItem.key}
          data-index={vItem.index}
          data-virtual-row={vItem.index}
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
