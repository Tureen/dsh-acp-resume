/**
 * D137 · Global Running Bot Anchor Pill & Jump-to-Card Popover (2.1.5).
 *
 * - Positioned in the bottom-right floating corner of the conversation scroll
 *   viewport, stacked vertically above `JumpToBottomButton` (Position A).
 * - Completely hidden (`null`, zero DOM, zero animations) when 0 Bots run.
 * - Single-control D112 border-glow exemption: reuses DSH's 1px masked border
 *   ring + compositor-only WAAPI bead track (`running-anchor-glow.ts`),
 *   automatically cancelling on `prefers-reduced-motion: reduce` or hidden tab.
 * - Popover sorts: current group first -> other groups -> ungrouped direct chats,
 *   descending by latest activity within each tier; >10 total folds to 4 rows +
 *   "还有 N 个" expand button; supports Escape/outside dismiss & ↑/↓/Enter keys.
 * @module dsh-acp-resume/client/RunningBotAnchor
 */

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { BotAvatar } from './bot-avatar.tsx'
import type { PanelTranslate } from './locales.ts'
import { FONT_SIZE_MICRO, FONT_SIZE_SECONDARY, FONT_SIZE_SMALL, MetaDot } from './panel-chrome.tsx'
import { formatPanelDuration } from './panel-time.ts'
import { createBorderGlowController, prefersReducedMotion, type BorderGlowController } from './running-anchor-glow.ts'

/** Fold threshold matching DSH `dsh-client-ui-session-panel` (`ACTIVITY_PANEL_FOLD_THRESHOLD`). */
export const RUNNING_ANCHOR_FOLD_THRESHOLD = 10

/** Active rows shown before folding when total exceeds {@link RUNNING_ANCHOR_FOLD_THRESHOLD}. */
export const RUNNING_ANCHOR_FOLD_LIMIT = 4

export interface RunningBotAnchorItem {
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly groupId?: string
  readonly groupName?: string
  readonly phase?: 'tool' | 'thought' | 'reply'
  readonly startedAt: number
  readonly lastActivityAt: number
}

export interface RunningBotAnchorProps {
  readonly items: readonly RunningBotAnchorItem[]
  readonly currentGroupId?: string
  /** Optional deterministic baseline clock (tests only); omit in live UI to use real `Date.now()`. */
  readonly now?: number
  readonly tabVisible?: boolean
  readonly onSelect: (item: RunningBotAnchorItem) => void
  readonly t: PanelTranslate
}

function tierFor(item: RunningBotAnchorItem, currentGroupId: string | undefined): 0 | 1 | 2 {
  if (item.groupId !== undefined && currentGroupId !== undefined && item.groupId === currentGroupId) return 0
  if (item.groupId !== undefined) return 1
  return 2
}

/** Pure deterministic sort: current group -> other groups -> ungrouped direct, desc by lastActivityAt. */
export function sortRunningBotAnchorItems(
  items: readonly RunningBotAnchorItem[],
  currentGroupId: string | undefined,
): readonly RunningBotAnchorItem[] {
  return [...items].sort((a, b) => {
    const tierDiff = tierFor(a, currentGroupId) - tierFor(b, currentGroupId)
    if (tierDiff !== 0) return tierDiff
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt
    return a.chatId.localeCompare(b.chatId)
  })
}

function phaseLabelFor(phase: RunningBotAnchorItem['phase'], t: PanelTranslate): string {
  if (phase === 'tool') return t('roomRunningPhaseTool')
  if (phase === 'thought') return t('roomRunningPhaseThought')
  if (phase === 'reply') return t('roomRunningPhaseReply')
  return t('dotTitleRunning')
}

const RUNNING_ANCHOR_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none' }}>
    <circle cx="8" cy="8" r="5.5" strokeOpacity="0.35" />
    <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" />
    <circle cx="8" cy="8" r="1.75" fill="currentColor" stroke="none" />
  </svg>
)

const GLOW_BEAD_CLASSES = {
  head: 'acp-running-anchor-bead-head',
  tail: 'acp-running-anchor-bead-tail',
} as const

export const RunningBotAnchor = memo(function RunningBotAnchor({
  items,
  currentGroupId,
  now,
  tabVisible = true,
  onSelect,
  t,
}: RunningBotAnchorProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion())
  // Shared 1s clock while popover is open (D142 Med B): always measures real elapsed time from `startedAt`
  // regardless of when the popover opened or how long `snapshot.fetchedAt` has been quiet.
  const [elapsedTick, setElapsedTick] = useState(0)

  useEffect(() => {
    if (!open) {
      setElapsedTick(0)
      return
    }
    const openedAt = Date.now()
    setElapsedTick(0)
    const timer = setInterval(() => {
      setElapsedTick(Date.now() - openedAt)
    }, 1000)
    return () => { clearInterval(timer) }
  }, [open, now])

  const effectiveNow = now !== undefined ? now + elapsedTick : Date.now()

  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const glowRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  const glowControllerRef = useRef<BorderGlowController | null>(null)
  const menuId = useId()

  const sorted = useMemo(
    () => sortRunningBotAnchorItems(items, currentGroupId),
    [currentGroupId, items],
  )
  const count = sorted.length
  const shouldFold = count > RUNNING_ANCHOR_FOLD_THRESHOLD && !showAll
  const visibleItems = shouldFold ? sorted.slice(0, RUNNING_ANCHOR_FOLD_LIMIT) : sorted
  const hiddenCount = Math.max(0, count - visibleItems.length)
  const focusableCount = visibleItems.length + (hiddenCount > 0 ? 1 : 0)

  // Track `prefers-reduced-motion: reduce` live changes.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReducedMotion(mq.matches)
    const onChange = (event: MediaQueryListEvent): void => {
      setReducedMotion(event.matches)
    }
    mq.addEventListener?.('change', onChange)
    return () => {
      mq.removeEventListener?.('change', onChange)
    }
  }, [])

  // Auto-close popover if running count drops to 0.
  useEffect(() => {
    if (count === 0 && open) {
      setOpen(false)
      setShowAll(false)
    }
  }, [count, open])

  // Clamp active keyboard index when visible items shrink.
  useEffect(() => {
    if (activeIndex >= focusableCount) {
      setActiveIndex(Math.max(0, focusableCount - 1))
    }
  }, [activeIndex, focusableCount])

  // Manage DSH compositor-only WAAPI border glow lifecycle.
  useEffect(() => {
    const glow = glowRef.current
    const track = trackRef.current
    if (count === 0 || glow === null || track === null) {
      glowControllerRef.current?.dispose()
      glowControllerRef.current = null
      return
    }
    if (glowControllerRef.current === null) {
      glowControllerRef.current = createBorderGlowController(glow, track, GLOW_BEAD_CLASSES)
    }
    const shouldAnimate = count > 0 && tabVisible && !reducedMotion
    glowControllerRef.current.setActive(shouldAnimate, reducedMotion || !tabVisible)
  }, [count, reducedMotion, tabVisible])

  useEffect(() => () => {
    glowControllerRef.current?.dispose()
    glowControllerRef.current = null
  }, [])

  const closePopover = useCallback((returnFocus: boolean) => {
    setOpen(false)
    setShowAll(false)
    if (returnFocus) {
      triggerRef.current?.focus()
    }
  }, [])

  // Outside pointerdown & document Escape dismissal while open.
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent): void => {
      const root = rootRef.current
      if (root !== null && event.target instanceof Node && !root.contains(event.target)) {
        closePopover(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePopover(true)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [closePopover, open])

  // Focus the popover container when opened so ↑/↓/Enter work immediately.
  useEffect(() => {
    if (open) {
      setActiveIndex(0)
      popoverRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  const handleSelectItem = useCallback((item: RunningBotAnchorItem) => {
    setOpen(false)
    setShowAll(false)
    onSelect(item)
  }, [onSelect])

  const handlePopoverKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (focusableCount === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex(prev => (prev + 1) % focusableCount)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex(prev => (prev - 1 + focusableCount) % focusableCount)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (activeIndex < visibleItems.length) {
        const picked = visibleItems[activeIndex]
        if (picked !== undefined) handleSelectItem(picked)
      } else if (hiddenCount > 0) {
        setShowAll(true)
      }
    }
  }, [activeIndex, focusableCount, handleSelectItem, hiddenCount, visibleItems])

  // D137 #2: 0 running -> completely hidden (zero DOM, zero listeners, zero animations).
  if (count === 0) return null

  return (
    <div ref={rootRef} style={styles.root} data-running-anchor="">
      {open ? (
        <div
          ref={popoverRef}
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label={t('runningAnchorTitle')}
          style={styles.popover}
          data-running-anchor-popover=""
          onKeyDown={handlePopoverKeyDown}
        >
          <div style={styles.popoverHeader}>
            <span style={styles.popoverTitle}>{t('runningAnchorTitle')}</span>
            <span style={styles.popoverCount}>{count}</span>
          </div>
          <div style={styles.list}>
            {(() => {
              const sectionDefs: readonly { readonly tier: 0 | 1 | 2; readonly key: 'current' | 'other' | 'direct'; readonly label: string }[] = [
                { tier: 0, key: 'current', label: t('runningAnchorSectionCurrent') },
                { tier: 1, key: 'other', label: t('runningAnchorSectionOther') },
                { tier: 2, key: 'direct', label: t('runningAnchorSectionDirect') },
              ]
              const indexed = visibleItems.map((item, index) => ({
                item,
                index,
                tier: tierFor(item, currentGroupId),
              }))
              const nonEmptySections = sectionDefs
                .map(def => ({ ...def, rows: indexed.filter(entry => entry.tier === def.tier) }))
                .filter(sec => sec.rows.length > 0)
              return nonEmptySections.map((section, secIdx) => (
                <div
                  key={section.key}
                  style={secIdx > 0 ? styles.sectionWithDivider : styles.section}
                >
                  <div
                    style={styles.sectionHeader}
                    data-running-anchor-section={section.key}
                    aria-hidden="true"
                  >
                    {section.label}
                  </div>
                  {section.rows.map(({ item, index, tier }) => {
                    const isActive = index === activeIndex
                    const groupLabel = item.groupName ?? t('runningAnchorDirectLabel')
                    const phaseLabel = phaseLabelFor(item.phase, t)
                    const hoverTitle = tier === 0
                      ? t('runningAnchorHoverCurrent', { name: item.name })
                      : tier === 1
                        ? t('runningAnchorHoverOther', { group: groupLabel, name: item.name })
                        : t('runningAnchorHoverDirect', { name: item.name })
                    return (
                      <button
                        key={item.chatId}
                        type="button"
                        role="menuitem"
                        className="acp-running-anchor-row"
                        style={styles.row}
                        title={hoverTitle}
                        data-running-anchor-row={item.chatId}
                        data-running-anchor-group={item.groupId ?? ''}
                        data-active={isActive ? 'true' : undefined}
                        onMouseEnter={() => { setActiveIndex(index) }}
                        onClick={() => { handleSelectItem(item) }}
                      >
                        <BotAvatar
                          botId={item.botId}
                          chatId={item.chatId}
                          name={item.name}
                          avatar={item.avatar}
                          size={22}
                          still
                        />
                        <span style={styles.rowBody}>
                          <span style={styles.rowTop}>
                            <span style={styles.rowName}>{item.name}</span>
                            <span style={styles.rowElapsed} data-elapsed="">
                              {formatPanelDuration(t, Math.max(0, effectiveNow - item.startedAt))}
                            </span>
                          </span>
                          <span style={styles.rowSub}>
                            <span style={styles.rowGroup}>{groupLabel}</span>
                            <MetaDot />
                            <span style={styles.rowPhase}>{phaseLabel}</span>
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            })()}
            {hiddenCount > 0 ? (
              <button
                type="button"
                role="menuitem"
                className="acp-running-anchor-more"
                style={styles.moreBtn}
                data-running-anchor-more=""
                data-active={activeIndex === visibleItems.length ? 'true' : undefined}
                onMouseEnter={() => { setActiveIndex(visibleItems.length) }}
                onClick={() => { setShowAll(true) }}
              >
                {t('runningAnchorMore', { count: hiddenCount })}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        style={styles.pill}
        aria-label={t('runningAnchorAria', { count })}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        data-running-anchor-trigger=""
        data-running-count={String(count)}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <span ref={glowRef} className="acp-running-anchor-glow" data-running-anchor-glow="" aria-hidden="true">
          <span ref={trackRef} className="acp-running-anchor-track" data-running-anchor-track="" />
        </span>
        <span style={styles.pillContent}>
          <span style={styles.pillIcon}>{RUNNING_ANCHOR_ICON}</span>
          <span style={styles.pillLabel}>{t('runningAnchorLabel')}</span>
          <span key={count} className="acp-running-anchor-count-pop" style={styles.pillCount}>{count}</span>
        </span>
      </button>
    </div>
  )
})

const styles = {
  root: {
    position: 'relative',
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    pointerEvents: 'auto',
  },
  pill: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 32,
    padding: '0 11px',
    border: '0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    borderRadius: 100,
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    outline: 'none',
  },
  pillContent: {
    position: 'relative',
    zIndex: 1,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    lineHeight: '16px',
  },
  pillIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    color: 'var(--dsw-alias-state-business-primary)',
  },
  pillLabel: {
    color: 'var(--dsw-alias-label-primary)',
  },
  pillCount: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-label-primary)',
  },
  popover: {
    position: 'absolute',
    right: 0,
    bottom: 'calc(100% + 8px)',
    width: 288,
    maxWidth: 'min(288px, calc(100vw - 40px))',
    maxHeight: 320,
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 12,
    border: '0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    background: 'var(--dsw-alias-bg-layer-1)',
    overflow: 'hidden',
    outline: 'none',
    zIndex: 20,
  },
  popoverHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '8px 12px 6px',
    borderBottom: '0.5px solid var(--dsw-alias-border-l1)',
  },
  popoverTitle: {
    fontSize: FONT_SIZE_SMALL,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
  },
  popoverCount: {
    fontSize: FONT_SIZE_MICRO,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    padding: 4,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    gap: 2,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  sectionWithDivider: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    marginTop: 4,
    paddingTop: 4,
    borderTop: '0.5px solid var(--dsw-alias-border-l1)',
  },
  sectionHeader: {
    padding: '2px 8px 1px',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    userSelect: 'none',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    padding: '7px 8px',
    border: 'none',
    borderRadius: 8,
    background: 'transparent',
    textAlign: 'left',
    cursor: 'pointer',
    color: 'var(--dsw-alias-label-primary)',
    outline: 'none',
  },
  rowBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    flex: 1,
  },
  rowTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  rowName: {
    fontSize: FONT_SIZE_SECONDARY,
    fontWeight: 500,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  rowElapsed: {
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    fontVariantNumeric: 'tabular-nums',
    flex: 'none',
  },
  rowSub: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-tertiary)',
    minWidth: 0,
    overflow: 'hidden',
  },
  rowGroup: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  rowPhase: {
    color: 'var(--dsw-alias-state-business-primary)',
    fontWeight: 500,
    flex: 'none',
    whiteSpace: 'nowrap',
  },
  moreBtn: {
    width: '100%',
    padding: '6px 8px',
    border: 'none',
    borderRadius: 8,
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    textAlign: 'center',
    cursor: 'pointer',
    outline: 'none',
  },
} satisfies Record<string, CSSProperties>
