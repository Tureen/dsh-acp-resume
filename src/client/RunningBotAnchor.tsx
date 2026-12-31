/**
 * D137 / D211 · Global Running & Unread-Completed Bot Anchor Pill & Popover (2.1.5 / 2.7.0).
 *
 * - Positioned in the bottom-right floating corner of the conversation scroll
 *   viewport, stacked vertically above `JumpToBottomButton` (Position A).
 * - Completely hidden (`null`, zero DOM, zero animations) when 0 Bots are running AND 0 completed Bots await review.
 * - Single-control D112 border-glow exemption: runs ONLY when `runningCount > 0`
 *   (pure completed-only state renders a calm static green-dot pill with ZERO glow animation).
 * - Popover shows two sections:
 *   1. Running Bots (D137 / D152): current group -> other groups -> ungrouped direct, desc by lastActivityAt.
 *   2. Completed · Unread Bots (D211): current group -> other groups -> ungrouped direct, desc by completedAt;
 *      clicking a row opens that Bot's direct chat (Focus Direct for group members) and marks it viewed;
 *      includes per-row mark-viewed (`✓`) and section-level "全部已读".
 * @module dsh-acp-resume/client/RunningBotAnchor
 */

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { BotAvatar } from './bot-avatar.tsx'
import type { PanelTranslate } from './locales.ts'
import { FONT_SIZE_MICRO, FONT_SIZE_SECONDARY, FONT_SIZE_SMALL, MetaDot } from './panel-chrome.tsx'
import { formatPanelDuration, formatTurnTime } from './panel-time.ts'
import { createBorderGlowController, prefersReducedMotion, type BorderGlowController } from './running-anchor-glow.ts'

/** Fold threshold matching DSH `dsh-client-ui-session-panel` (`ACTIVITY_PANEL_FOLD_THRESHOLD`). */
export const RUNNING_ANCHOR_FOLD_THRESHOLD = 10

/** Active rows shown before folding when total exceeds {@link RUNNING_ANCHOR_FOLD_THRESHOLD}. */
export const RUNNING_ANCHOR_FOLD_LIMIT = 4

/** Completed rows shown before folding when completed total exceeds {@link RUNNING_ANCHOR_FOLD_THRESHOLD}. */
export const COMPLETED_ANCHOR_FOLD_LIMIT = 6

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

/** One completed Bot turn awaiting explicit human review in the bottom-right anchor (D211). */
export interface CompletedBotAnchorItem {
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly groupId?: string
  readonly groupName?: string
  /** Persisted group reply seq (present for group members). */
  readonly completedSeq?: number
  /** Persisted turn count (present for ungrouped direct Bots). */
  readonly completedTurnCount?: number
  readonly completedAt: number
}

export interface RunningBotAnchorProps {
  readonly items: readonly RunningBotAnchorItem[]
  /** Unread completed Bots awaiting explicit open (D211). */
  readonly completedItems?: readonly CompletedBotAnchorItem[]
  readonly currentGroupId?: string
  /** Optional deterministic baseline clock (tests only); omit in live UI to use real `Date.now()`. */
  readonly now?: number
  readonly tabVisible?: boolean
  readonly onSelect: (item: RunningBotAnchorItem) => void
  /** Clicking a completed Bot opens its direct chat (Focus Direct in group) and marks it viewed (D211). */
  readonly onSelectCompleted?: (item: CompletedBotAnchorItem) => void
  /** Quick-dismiss a single completed Bot without navigating (D211). */
  readonly onDismissCompleted?: (item: CompletedBotAnchorItem) => void
  /** Mark all currently listed completed Bots as viewed without navigating (D211). */
  readonly onDismissAllCompleted?: () => void
  readonly t: PanelTranslate
}

function tierFor(item: { readonly groupId?: string }, currentGroupId: string | undefined): 0 | 1 | 2 {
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

/** Pure deterministic sort for completed items: current group -> other groups -> ungrouped direct, desc by completedAt (D211). */
export function sortCompletedBotAnchorItems(
  items: readonly CompletedBotAnchorItem[],
  currentGroupId: string | undefined,
): readonly CompletedBotAnchorItem[] {
  return [...items].sort((a, b) => {
    const tierDiff = tierFor(a, currentGroupId) - tierFor(b, currentGroupId)
    if (tierDiff !== 0) return tierDiff
    if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt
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

const COMPLETED_DOT_ICON = (
  <span
    aria-hidden="true"
    style={{
      width: 7,
      height: 7,
      borderRadius: '50%',
      background: 'var(--dsw-alias-state-success-primary)',
      flex: 'none',
      display: 'inline-block',
    }}
  />
)

const DISMISS_CHECK_ICON = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
  </svg>
)

const GLOW_BEAD_CLASSES = {
  head: 'acp-running-anchor-bead-head',
  tail: 'acp-running-anchor-bead-tail',
} as const

type FocusableAction =
  | { readonly kind: 'running'; readonly item: RunningBotAnchorItem }
  | { readonly kind: 'running-more' }
  | { readonly kind: 'completed'; readonly item: CompletedBotAnchorItem }
  | { readonly kind: 'completed-more' }

const EMPTY_COMPLETED: readonly CompletedBotAnchorItem[] = []

export const RunningBotAnchor = memo(function RunningBotAnchor({
  items,
  completedItems = EMPTY_COMPLETED,
  currentGroupId,
  now,
  tabVisible = true,
  onSelect,
  onSelectCompleted,
  onDismissCompleted,
  onDismissAllCompleted,
  t,
}: RunningBotAnchorProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [showAllRunning, setShowAllRunning] = useState(false)
  const [showAllCompleted, setShowAllCompleted] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion())
  // Shared clock while popover is open (D142 Med B): 1s when running items exist, 15s when completed-only.
  const [elapsedTick, setElapsedTick] = useState(0)

  const sortedRunning = useMemo(
    () => sortRunningBotAnchorItems(items, currentGroupId),
    [currentGroupId, items],
  )
  const sortedCompleted = useMemo(
    () => sortCompletedBotAnchorItems(completedItems, currentGroupId),
    [completedItems, currentGroupId],
  )
  const runningCount = sortedRunning.length
  const completedCount = sortedCompleted.length
  const totalCount = runningCount + completedCount

  useEffect(() => {
    if (!open || totalCount === 0) {
      setElapsedTick(0)
      return
    }
    const openedAt = Date.now()
    setElapsedTick(0)
    const intervalMs = runningCount > 0 ? 1000 : 15_000
    const timer = setInterval(() => {
      setElapsedTick(Date.now() - openedAt)
    }, intervalMs)
    return () => { clearInterval(timer) }
  }, [open, now, runningCount, totalCount])

  const effectiveNow = now !== undefined ? now + elapsedTick : Date.now()

  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const glowRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  const glowControllerRef = useRef<BorderGlowController | null>(null)
  const menuId = useId()

  const shouldFoldRunning = runningCount > RUNNING_ANCHOR_FOLD_THRESHOLD && !showAllRunning
  const visibleRunning = shouldFoldRunning ? sortedRunning.slice(0, RUNNING_ANCHOR_FOLD_LIMIT) : sortedRunning
  const hiddenRunningCount = Math.max(0, runningCount - visibleRunning.length)

  const shouldFoldCompleted = completedCount > RUNNING_ANCHOR_FOLD_THRESHOLD && !showAllCompleted
  const visibleCompleted = shouldFoldCompleted ? sortedCompleted.slice(0, COMPLETED_ANCHOR_FOLD_LIMIT) : sortedCompleted
  const hiddenCompletedCount = Math.max(0, completedCount - visibleCompleted.length)

  const focusableActions = useMemo<readonly FocusableAction[]>(() => {
    const out: FocusableAction[] = []
    for (const item of visibleRunning) out.push({ kind: 'running', item })
    if (hiddenRunningCount > 0) out.push({ kind: 'running-more' })
    for (const item of visibleCompleted) out.push({ kind: 'completed', item })
    if (hiddenCompletedCount > 0) out.push({ kind: 'completed-more' })
    return out
  }, [hiddenCompletedCount, hiddenRunningCount, visibleCompleted, visibleRunning])
  const focusableCount = focusableActions.length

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

  // Auto-close popover if both running and completed counts drop to 0.
  useEffect(() => {
    if (totalCount === 0 && open) {
      setOpen(false)
      setShowAllRunning(false)
      setShowAllCompleted(false)
    }
  }, [open, totalCount])

  // Clamp active keyboard index when visible items shrink.
  useEffect(() => {
    if (activeIndex >= focusableCount) {
      setActiveIndex(Math.max(0, focusableCount - 1))
    }
  }, [activeIndex, focusableCount])

  // Manage DSH compositor-only WAAPI border glow lifecycle — strictly runningCount > 0 only (D112 / D211).
  useEffect(() => {
    const glow = glowRef.current
    const track = trackRef.current
    if (runningCount === 0 || glow === null || track === null) {
      glowControllerRef.current?.dispose()
      glowControllerRef.current = null
      return
    }
    if (glowControllerRef.current === null) {
      glowControllerRef.current = createBorderGlowController(glow, track, GLOW_BEAD_CLASSES)
    }
    const shouldAnimate = runningCount > 0 && tabVisible && !reducedMotion
    glowControllerRef.current.setActive(shouldAnimate, reducedMotion || !tabVisible)
  }, [reducedMotion, runningCount, tabVisible])

  useEffect(() => () => {
    glowControllerRef.current?.dispose()
    glowControllerRef.current = null
  }, [])

  const closePopover = useCallback((returnFocus: boolean) => {
    setOpen(false)
    setShowAllRunning(false)
    setShowAllCompleted(false)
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

  const handleSelectRunningItem = useCallback((item: RunningBotAnchorItem) => {
    setOpen(false)
    setShowAllRunning(false)
    setShowAllCompleted(false)
    onSelect(item)
  }, [onSelect])

  const handleSelectCompletedItem = useCallback((item: CompletedBotAnchorItem) => {
    setOpen(false)
    setShowAllRunning(false)
    setShowAllCompleted(false)
    onSelectCompleted?.(item)
  }, [onSelectCompleted])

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
      const action = focusableActions[activeIndex]
      if (action === undefined) return
      if (action.kind === 'running') handleSelectRunningItem(action.item)
      else if (action.kind === 'running-more') setShowAllRunning(true)
      else if (action.kind === 'completed') handleSelectCompletedItem(action.item)
      else if (action.kind === 'completed-more') setShowAllCompleted(true)
    }
  }, [activeIndex, focusableActions, focusableCount, handleSelectCompletedItem, handleSelectRunningItem])

  // D137 #2 / D211: 0 running AND 0 unread-completed -> completely hidden (zero DOM, zero listeners, zero animations).
  if (totalCount === 0) return null

  const completedBaseOffset = visibleRunning.length + (hiddenRunningCount > 0 ? 1 : 0)
  const triggerAriaLabel = runningCount > 0 && completedCount > 0
    ? t('runningAndCompletedAnchorAria', { running: runningCount, completed: completedCount })
    : runningCount > 0
      ? t('runningAnchorAria', { count: runningCount })
      : t('completedAnchorAria', { count: completedCount })

  const sectionDefs: readonly { readonly tier: 0 | 1 | 2; readonly key: 'current' | 'other' | 'direct'; readonly label: string }[] = [
    { tier: 0, key: 'current', label: t('runningAnchorSectionCurrent') },
    { tier: 1, key: 'other', label: t('runningAnchorSectionOther') },
    { tier: 2, key: 'direct', label: t('runningAnchorSectionDirect') },
  ]

  return (
    <div ref={rootRef} style={styles.root} data-running-anchor="">
      {open ? (
        <div
          ref={popoverRef}
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label={runningCount > 0 ? t('runningAnchorTitle') : t('completedAnchorTitle')}
          style={styles.popover}
          data-running-anchor-popover=""
          onKeyDown={handlePopoverKeyDown}
        >
          {runningCount > 0 ? (
            <div style={styles.popoverHeader}>
              <span style={styles.popoverTitle}>{t('runningAnchorTitle')}</span>
              <span style={styles.popoverCount}>{runningCount}</span>
            </div>
          ) : (
            <div style={styles.popoverHeader} data-completed-anchor-section="">
              <span style={styles.popoverHeaderLeft}>
                {COMPLETED_DOT_ICON}
                <span style={styles.popoverTitle}>{t('completedAnchorTitle')}</span>
                <span style={styles.popoverCount}>{completedCount}</span>
              </span>
              {onDismissAllCompleted !== undefined ? (
                <button
                  type="button"
                  className="acp-completed-anchor-dismiss-all"
                  style={styles.dismissAllBtn}
                  data-completed-anchor-dismiss-all=""
                  onClick={() => { onDismissAllCompleted() }}
                >
                  {t('completedAnchorDismissAll')}
                </button>
              ) : null}
            </div>
          )}

          <div style={styles.list}>
            {runningCount > 0 ? (() => {
              const indexed = visibleRunning.map((item, index) => ({
                item,
                index,
                tier: tierFor(item, currentGroupId),
              }))
              const nonEmptySections = sectionDefs
                .map(def => ({ ...def, rows: indexed.filter(entry => entry.tier === def.tier) }))
                .filter(sec => sec.rows.length > 0)
              return (
                <>
                  {nonEmptySections.map((section, secIdx) => (
                    <div
                      key={`run-${section.key}`}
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
                            onClick={() => { handleSelectRunningItem(item) }}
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
                  ))}
                  {hiddenRunningCount > 0 ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="acp-running-anchor-more"
                      style={styles.moreBtn}
                      data-running-anchor-more=""
                      data-active={activeIndex === visibleRunning.length ? 'true' : undefined}
                      onMouseEnter={() => { setActiveIndex(visibleRunning.length) }}
                      onClick={() => { setShowAllRunning(true) }}
                    >
                      {t('runningAnchorMore', { count: hiddenRunningCount })}
                    </button>
                  ) : null}
                </>
              )
            })() : null}

            {completedCount > 0 ? (() => {
              const indexed = visibleCompleted.map((item, idx) => ({
                item,
                index: completedBaseOffset + idx,
                tier: tierFor(item, currentGroupId),
              }))
              const nonEmptySections = sectionDefs
                .map(def => ({ ...def, rows: indexed.filter(entry => entry.tier === def.tier) }))
                .filter(sec => sec.rows.length > 0)
              return (
                <>
                  {runningCount > 0 ? (
                    <div style={styles.completedSubHeader} data-completed-anchor-section="">
                      <span style={styles.popoverHeaderLeft}>
                        {COMPLETED_DOT_ICON}
                        <span style={styles.popoverTitle}>{t('completedAnchorTitle')}</span>
                        <span style={styles.popoverCount}>{completedCount}</span>
                      </span>
                      {onDismissAllCompleted !== undefined ? (
                        <button
                          type="button"
                          className="acp-completed-anchor-dismiss-all"
                          style={styles.dismissAllBtn}
                          data-completed-anchor-dismiss-all=""
                          onClick={() => { onDismissAllCompleted() }}
                        >
                          {t('completedAnchorDismissAll')}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {nonEmptySections.map((section, secIdx) => (
                    <div
                      key={`done-${section.key}`}
                      style={secIdx > 0 ? styles.sectionWithDivider : styles.section}
                    >
                      <div
                        style={styles.sectionHeader}
                        data-completed-anchor-tier={section.key}
                        aria-hidden="true"
                      >
                        {section.label}
                      </div>
                      {section.rows.map(({ item, index, tier }) => {
                        const isActive = index === activeIndex
                        const groupLabel = item.groupName ?? t('runningAnchorDirectLabel')
                        const hoverTitle = tier === 2
                          ? t('completedAnchorHoverDirect', { name: item.name })
                          : t('completedAnchorHoverGroup', { group: groupLabel, name: item.name })
                        return (
                          <div
                            key={item.chatId}
                            className="acp-running-anchor-row"
                            style={styles.completedRowWrap}
                            data-active={isActive ? 'true' : undefined}
                            onMouseEnter={() => { setActiveIndex(index) }}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              style={styles.completedRowMain}
                              title={hoverTitle}
                              data-completed-anchor-row={item.chatId}
                              data-completed-anchor-group={item.groupId ?? ''}
                              onClick={() => { handleSelectCompletedItem(item) }}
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
                                  <span style={styles.rowElapsed} data-completed-at="">
                                    {formatTurnTime(t, { at: item.completedAt }, effectiveNow)}
                                  </span>
                                </span>
                                <span style={styles.rowSub}>
                                  <span style={styles.rowGroup}>{groupLabel}</span>
                                  <MetaDot />
                                  <span style={styles.rowCompletedPhase}>{t('completedAnchorStatusLabel')}</span>
                                </span>
                              </span>
                            </button>
                            {onDismissCompleted !== undefined ? (
                              <button
                                type="button"
                                className="acp-completed-anchor-dismiss"
                                style={styles.dismissBtn}
                                aria-label={t('completedAnchorDismissAria', { name: item.name })}
                                title={t('completedAnchorDismissAria', { name: item.name })}
                                data-completed-anchor-dismiss={item.chatId}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  onDismissCompleted(item)
                                }}
                              >
                                {DISMISS_CHECK_ICON}
                              </button>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                  {hiddenCompletedCount > 0 ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="acp-running-anchor-more"
                      style={styles.moreBtn}
                      data-completed-anchor-more=""
                      data-active={activeIndex === completedBaseOffset + visibleCompleted.length ? 'true' : undefined}
                      onMouseEnter={() => { setActiveIndex(completedBaseOffset + visibleCompleted.length) }}
                      onClick={() => { setShowAllCompleted(true) }}
                    >
                      {t('runningAnchorMore', { count: hiddenCompletedCount })}
                    </button>
                  ) : null}
                </>
              )
            })() : null}
          </div>
        </div>
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        style={styles.pill}
        aria-label={triggerAriaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        data-running-anchor-trigger=""
        data-running-count={String(runningCount)}
        data-completed-count={completedCount > 0 ? String(completedCount) : undefined}
        onClick={() => { setOpen(prev => !prev) }}
      >
        {runningCount > 0 ? (
          <span ref={glowRef} className="acp-running-anchor-glow" data-running-anchor-glow="" aria-hidden="true">
            <span ref={trackRef} className="acp-running-anchor-track" data-running-anchor-track="" />
          </span>
        ) : null}
        <span style={styles.pillContent}>
          {runningCount > 0 ? (
            <>
              <span style={styles.pillIcon}>{RUNNING_ANCHOR_ICON}</span>
              <span style={styles.pillLabel}>{t('runningAnchorLabel')}</span>
              <span key={`r-${runningCount}`} className="acp-running-anchor-count-pop" style={styles.pillCount}>{runningCount}</span>
            </>
          ) : null}
          {runningCount > 0 && completedCount > 0 ? <MetaDot /> : null}
          {completedCount > 0 ? (
            <>
              <span style={styles.pillCompletedIcon}>{COMPLETED_DOT_ICON}</span>
              <span style={styles.pillLabel}>{t('completedAnchorLabel')}</span>
              <span key={`c-${completedCount}`} style={styles.pillCount}>{completedCount}</span>
            </>
          ) : null}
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
    boxShadow: 'var(--dsw-elevation-panel)',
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
  pillCompletedIcon: {
    display: 'inline-flex',
    alignItems: 'center',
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
    width: 300,
    maxWidth: 'min(300px, calc(100vw - 40px))',
    maxHeight: 'min(480px, calc(100vh - 180px))',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 12,
    border: '0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
    background: 'var(--dsw-alias-bg-layer-1)',
    boxShadow: 'var(--dsw-elevation-prominent, var(--dsw-elevation-panel))',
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
  popoverHeaderLeft: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  completedSubHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 6,
    padding: '7px 8px 4px',
    borderTop: '0.5px solid var(--dsw-alias-border-l1)',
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
  dismissAllBtn: {
    padding: '2px 6px',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: 'none',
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
  completedRowWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    width: '100%',
    borderRadius: 8,
    paddingRight: 4,
  },
  completedRowMain: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
    padding: '7px 4px 7px 8px',
    border: 'none',
    borderRadius: 8,
    background: 'transparent',
    textAlign: 'left',
    cursor: 'pointer',
    color: 'var(--dsw-alias-label-primary)',
    outline: 'none',
  },
  dismissBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 24,
    padding: 0,
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    cursor: 'pointer',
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
  rowCompletedPhase: {
    color: 'var(--dsw-alias-state-success-primary)',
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
