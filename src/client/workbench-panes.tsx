/**
 * Resizable three-column workbench layout solver, persistence helpers, and invisible 8px splitter handle (D195).
 *
 * Aligns with DSH native `AppFrame` (`packages/client/ui-layout`):
 * - Invisible 8px `col-resize` hit strip centered on the 0.5px column border (zero permanent pill/grip).
 * - Pointer capture + rAF-throttled drag starting from the actual rendered width (never jumps on grab).
 * - Protects center conversation column (`>= 360px`); on viewport shrink, right pane yields before left pane
 *   without clobbering stored user preferences so re-expanding restores preferred widths.
 * - Double-click (or keyboard `Home`) resets the owning pane to its default width.
 * - Marked `data-window-drag-exclude=""` so top-edge boundary drags never hijack macOS window dragging.
 *
 * @module dsh-acp-resume/client/workbench-panes
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

export const LEFT_PANE_DEFAULT = 244
export const LEFT_PANE_MIN = 200
export const LEFT_PANE_MAX = 380

export const CENTER_PANE_MIN = 360

export const RIGHT_PANE_MIN = 240
export const RIGHT_PANE_MAX = 560
export const RIGHT_PANE_MAX_RATIO = 0.5
export const RIGHT_PANE_COMPACT_THRESHOLD = 280
export const RIGHT_PANE_DEFAULT_COMPACT_WIDTH = 248
export const RIGHT_PANE_DEFAULT_COMPACT_BREAKPOINT = 920

export const LEFT_PANE_STORAGE_KEY = 'acp-resume:workbench:left-pane-width:v1'
export const RIGHT_PANE_STORAGE_KEY = 'acp-resume:workbench:right-pane-width:v1'

export function clampPaneWidth(px: number, min: number, max: number): number {
  const safeMax = Math.max(min, Math.round(max))
  return Math.min(safeMax, Math.max(min, Math.round(px)))
}

export function readStoredPaneWidth(key: string, min: number, max: number): number | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem(key)
    if (raw === null || raw.trim() === '') return undefined
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return undefined
    return clampPaneWidth(parsed, min, max)
  } catch {
    return undefined
  }
}

export function writeStoredPaneWidth(key: string, width: number | undefined): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (width === undefined) {
      localStorage.removeItem(key)
    } else if (Number.isFinite(width)) {
      localStorage.setItem(key, String(Math.round(width)))
    }
  } catch {
    // Best-effort persistence (ignore private mode / quota errors).
  }
}

export interface ResolveWorkbenchPanesInput {
  readonly viewportWidth: number
  readonly leadingClearance: number
  readonly leftPref: number | undefined
  readonly rightPref: number | undefined
  readonly hasRightPane: boolean
}

export interface WorkbenchPaneResolution {
  /** Left rail base width in px (before `--dsh-frame-leading-clearance`). */
  readonly leftBaseWidth: number
  /** Resolved right pane width in px when explicitly sized or squeezed; `undefined` preserves responsive CSS default. */
  readonly rightWidth: number | undefined
  /** Whether `SharedDomainPanel` should render in compact density (`< 280px` custom or `< 920px` default room). */
  readonly rightCompact: boolean
}

/**
 * Pure three-column solver: protects `CENTER_PANE_MIN` (360px) while honoring stored user preferences.
 * When the viewport shrinks, right pane yields first (down to 240px), then left pane (down to 200px).
 */
export function resolveWorkbenchPanes(input: ResolveWorkbenchPanesInput): WorkbenchPaneResolution {
  const clearance = Math.max(0, Number.isFinite(input.leadingClearance) ? Math.round(input.leadingClearance) : 0)
  const desiredLeft = input.leftPref === undefined
    ? LEFT_PANE_DEFAULT
    : clampPaneWidth(input.leftPref, LEFT_PANE_MIN, LEFT_PANE_MAX)

  if (!Number.isFinite(input.viewportWidth) || input.viewportWidth <= 0) {
    const rightWidth = input.hasRightPane && input.rightPref !== undefined
      ? clampPaneWidth(input.rightPref, RIGHT_PANE_MIN, RIGHT_PANE_MAX)
      : undefined
    return {
      leftBaseWidth: desiredLeft,
      rightWidth,
      rightCompact: rightWidth !== undefined && rightWidth < RIGHT_PANE_COMPACT_THRESHOLD,
    }
  }

  const viewport = Math.round(input.viewportWidth)
  const availForSides = Math.max(0, viewport - clearance - CENTER_PANE_MIN)

  if (!input.hasRightPane) {
    const maxLeft = Math.min(LEFT_PANE_MAX, Math.max(LEFT_PANE_MIN, availForSides))
    return {
      leftBaseWidth: Math.min(desiredLeft, maxLeft),
      rightWidth: undefined,
      rightCompact: false,
    }
  }

  if (input.rightPref !== undefined) {
    const rightCap = Math.max(RIGHT_PANE_MIN, Math.min(RIGHT_PANE_MAX, Math.floor(viewport * RIGHT_PANE_MAX_RATIO)))
    const desiredRight = clampPaneWidth(input.rightPref, RIGHT_PANE_MIN, rightCap)
    const availForRight = availForSides - desiredLeft
    if (availForRight >= desiredRight) {
      return {
        leftBaseWidth: desiredLeft,
        rightWidth: desiredRight,
        rightCompact: desiredRight < RIGHT_PANE_COMPACT_THRESHOLD,
      }
    }
    if (availForRight >= RIGHT_PANE_MIN) {
      return {
        leftBaseWidth: desiredLeft,
        rightWidth: availForRight,
        rightCompact: availForRight < RIGHT_PANE_COMPACT_THRESHOLD,
      }
    }
    const squeezedLeft = clampPaneWidth(availForSides - RIGHT_PANE_MIN, LEFT_PANE_MIN, desiredLeft)
    return {
      leftBaseWidth: squeezedLeft,
      rightWidth: RIGHT_PANE_MIN,
      rightCompact: true,
    }
  }

  // Default (un-customized) right pane: protect center when user drags left rail wide or window shrinks.
  const maxLeftWithRight = Math.min(LEFT_PANE_MAX, Math.max(LEFT_PANE_MIN, availForSides - RIGHT_PANE_MIN))
  const leftBase = Math.min(desiredLeft, maxLeftWithRight)
  const roomWidth = Math.max(0, viewport - clearance - leftBase)
  const defaultCompact = roomWidth < RIGHT_PANE_DEFAULT_COMPACT_BREAKPOINT
  const defaultRight = defaultCompact
    ? RIGHT_PANE_DEFAULT_COMPACT_WIDTH
    : clampPaneWidth(Math.round(viewport * 0.22), 288, 400)
  if (roomWidth - defaultRight < CENTER_PANE_MIN) {
    const squeezedRight = Math.max(RIGHT_PANE_MIN, roomWidth - CENTER_PANE_MIN)
    return {
      leftBaseWidth: leftBase,
      rightWidth: squeezedRight,
      rightCompact: squeezedRight < RIGHT_PANE_COMPACT_THRESHOLD,
    }
  }
  return {
    leftBaseWidth: leftBase,
    rightWidth: undefined,
    rightCompact: defaultCompact,
  }
}

/** Compute the dynamic drag ceiling for the left rail given current viewport and right pane width. */
export function maxLeftPaneWidthForViewport(
  viewportWidth: number,
  leadingClearance: number,
  hasRightPane: boolean,
  currentRightWidth: number,
): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return LEFT_PANE_MAX
  const clearance = Math.max(0, Number.isFinite(leadingClearance) ? Math.round(leadingClearance) : 0)
  const rightReserve = hasRightPane ? Math.max(RIGHT_PANE_MIN, Math.round(currentRightWidth)) : 0
  return Math.max(LEFT_PANE_MIN, Math.min(LEFT_PANE_MAX, Math.floor(viewportWidth - clearance - CENTER_PANE_MIN - rightReserve)))
}

/** Compute the dynamic drag ceiling for the right pane given current viewport and left rail width. */
export function maxRightPaneWidthForViewport(
  viewportWidth: number,
  leadingClearance: number,
  currentLeftBaseWidth: number,
): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return RIGHT_PANE_MAX
  const clearance = Math.max(0, Number.isFinite(leadingClearance) ? Math.round(leadingClearance) : 0)
  const maxByRatio = Math.floor(viewportWidth * RIGHT_PANE_MAX_RATIO)
  const maxByCenter = Math.floor(viewportWidth - clearance - Math.max(LEFT_PANE_MIN, Math.round(currentLeftBaseWidth)) - CENTER_PANE_MIN)
  return Math.max(RIGHT_PANE_MIN, Math.min(RIGHT_PANE_MAX, maxByRatio, maxByCenter))
}

export interface PaneResizeHandleProps {
  readonly side: 'left' | 'right'
  readonly label: string
  /** Optional CSS `left` offset when mounted as a post-column overlay inside a `position: relative` frame (ensures DOM order beats adjacent `data-window-drag` headers, D196 L2). */
  readonly overlayLeft?: string
  /** Current width in px reported for ARIA `aria-valuenow`. */
  readonly valueNow?: number
  readonly valueMin: number
  readonly valueMax: number
  /** Return the resolved width in px at drag start so grabbing a squeezed pane never jumps. */
  readonly onDragStart: () => number
  /** Called with `(startWidth, dx)` where `dx = clientX - startClientX`. */
  readonly onDragMove: (startWidth: number, dx: number) => void
  /** Called when a drag with non-zero movement completes with final `(startWidth, dx)` so callers can persist once. */
  readonly onDragEnd: (startWidth: number, dx: number) => void
  /** Called on ArrowLeft / ArrowRight step adjustment (`deltaPx` is positive when growing the owning pane). */
  readonly onStep: (deltaPx: number) => void
  /** Called on double-click or `Home` key to restore the pane's default width. */
  readonly onReset: () => void
}

const handleStyles = {
  anchor: {
    position: 'relative',
    width: 0,
    flex: 'none',
    alignSelf: 'stretch',
    zIndex: 12,
  },
  hitStrip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -4,
    width: 8,
    cursor: 'col-resize',
    touchAction: 'none',
    outline: 'none',
    background: 'transparent',
    display: 'flex',
    justifyContent: 'center',
  },
  overlayHitStrip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 8,
    marginLeft: -4,
    zIndex: 12,
    cursor: 'col-resize',
    touchAction: 'none',
    outline: 'none',
    background: 'transparent',
    display: 'flex',
    justifyContent: 'center',
  },
  guideLine: {
    width: 2,
    height: '100%',
    pointerEvents: 'none',
    transition: 'background-color 120ms ease',
  },
} satisfies Record<string, CSSProperties>

/**
 * Zero-footprint 8px `col-resize` splitter aligned on the column border.
 * Invisible at rest; shows a crisp 2px guide line on hover / active drag.
 */
export function PaneResizeHandle({
  side,
  label,
  overlayLeft,
  valueNow,
  valueMin,
  valueMax,
  onDragStart,
  onDragMove,
  onDragEnd,
  onStep,
  onReset,
}: PaneResizeHandleProps) {
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)
  const activeRef = useRef<{
    readonly element: HTMLDivElement
    readonly pointerId: number
    readonly originX: number
    readonly startWidth: number
    moved: boolean
  } | null>(null)
  const latestXRef = useRef(0)
  const rafRef = useRef<number | null>(null)
  const prevBodyStyleRef = useRef<{ readonly userSelect: string; readonly cursor: string } | null>(null)
  const callbacksRef = useRef({ onDragStart, onDragMove, onDragEnd, onStep, onReset })
  callbacksRef.current = { onDragStart, onDragMove, onDragEnd, onStep, onReset }

  const restoreBodyStyle = useCallback(() => {
    const prev = prevBodyStyleRef.current
    if (prev === null) return
    prevBodyStyleRef.current = null
    if (typeof document !== 'undefined' && document.body !== null) {
      document.body.style.userSelect = prev.userSelect
      document.body.style.cursor = prev.cursor
    }
  }, [])

  const finishDrag = useCallback((commit: boolean, finalClientX?: number) => {
    const active = activeRef.current
    if (active === null) return
    activeRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    try {
      if (typeof active.element.hasPointerCapture === 'function' && active.element.hasPointerCapture(active.pointerId)) {
        active.element.releasePointerCapture(active.pointerId)
      }
    } catch {
      // jsdom or detached element: ignore pointer capture release failure.
    }
    restoreBodyStyle()
    setDragging(false)
    if (commit) {
      const dx = (finalClientX ?? latestXRef.current) - active.originX
      // D196 L1: A bare click (zero horizontal displacement) must never alter pane width or freeze adaptive defaults.
      if (active.moved || dx !== 0) {
        callbacksRef.current.onDragEnd(active.startWidth, dx)
      }
    }
  }, [restoreBodyStyle])

  useEffect(() => () => { finishDrag(false) }, [finishDrag])

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || activeRef.current !== null) return
    e.preventDefault()
    e.stopPropagation()
    try {
      if (typeof e.currentTarget.setPointerCapture === 'function') {
        e.currentTarget.setPointerCapture(e.pointerId)
      }
    } catch {
      // jsdom does not always implement pointer capture; proceed cleanly.
    }
    const startWidth = callbacksRef.current.onDragStart()
    activeRef.current = {
      element: e.currentTarget,
      pointerId: e.pointerId,
      originX: e.clientX,
      startWidth,
      moved: false,
    }
    latestXRef.current = e.clientX
    if (typeof document !== 'undefined' && document.body !== null) {
      prevBodyStyleRef.current = {
        userSelect: document.body.style.userSelect,
        cursor: document.body.style.cursor,
      }
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'col-resize'
    }
    setDragging(true)
  }, [])

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const active = activeRef.current
    if (active === null || active.pointerId !== e.pointerId) return
    latestXRef.current = e.clientX
    if (e.clientX !== active.originX) {
      active.moved = true
    }
    if (!active.moved) return
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null
        const cur = activeRef.current
        if (cur === null) return
        callbacksRef.current.onDragMove(cur.startWidth, latestXRef.current - cur.originX)
      })
    }
  }, [])

  const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const active = activeRef.current
    if (active === null || active.pointerId !== e.pointerId) return
    const dx = e.clientX - active.originX
    if (dx !== 0) {
      active.moved = true
      callbacksRef.current.onDragMove(active.startWidth, dx)
    }
    finishDrag(true, e.clientX)
  }, [finishDrag])

  const handlePointerCancel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const active = activeRef.current
    if (active === null || active.pointerId !== e.pointerId) return
    finishDrag(true, latestXRef.current)
  }, [finishDrag])

  const handleKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      callbacksRef.current.onStep(side === 'left' ? -step : step)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      callbacksRef.current.onStep(side === 'left' ? step : -step)
    } else if (e.key === 'Home') {
      e.preventDefault()
      callbacksRef.current.onReset()
    }
  }, [side])

  const lineColor = dragging
    ? 'var(--dsw-alias-brand-primary, #3964FE)'
    : hovered
      ? 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.16))'
      : 'transparent'

  const strip = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={valueMin}
      aria-valuemax={valueMax}
      aria-valuenow={valueNow}
      tabIndex={0}
      title={label}
      style={overlayLeft !== undefined ? { ...handleStyles.overlayHitStrip, left: overlayLeft } : handleStyles.hitStrip}
      data-pane-resize-handle={side}
      data-dragging={dragging ? 'true' : undefined}
      data-window-drag-exclude=""
      onPointerEnter={() => { setHovered(true) }}
      onPointerLeave={() => { setHovered(false) }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onDoubleClick={e => {
        e.preventDefault()
        e.stopPropagation()
        callbacksRef.current.onReset()
      }}
      onKeyDown={handleKeyDown}
    >
      <div style={{ ...handleStyles.guideLine, backgroundColor: lineColor }} aria-hidden="true" />
    </div>
  )

  if (overlayLeft !== undefined) return strip
  return <div style={handleStyles.anchor}>{strip}</div>
}
