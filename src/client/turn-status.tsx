/**
 * Standalone turn-status widgets (D58 Step 4): `<PlanPanel>`, `<UsageBar>`, and
 * `<CompactionDivider>`. Kept independent from `turn-blocks.tsx` and
 * `ChatDetail.tsx` so they can be wired in cleanly after parallel branches merge.
 * Every status dot is wrapped in `data-dot-still` (D56 `animation: none`) and no
 * control defines CSS transitions or animations (D55).
 * @module dsh-acp-resume/client/turn-status
 */

import { useState, type CSSProperties, type ReactNode } from 'react'
import type { PlanEntry, PlanEntryPriority, PlanEntryStatus, TurnPlan, TurnUsage } from '../turn-events.ts'
import type { PanelTranslate } from './locales.ts'
import {
  CARD_BORDER,
  CARD_RADIUS,
  CARD_SURFACE,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  StateDot,
  Tag,
  type StateDotState,
} from './panel-chrome.tsx'

/** Props for {@link PlanPanel}. */
export interface PlanPanelProps {
  readonly plan: TurnPlan | undefined
  readonly t: PanelTranslate
}

/** Props for {@link UsageBar}. */
export interface UsageBarProps {
  readonly usage: TurnUsage | undefined
  readonly t: PanelTranslate
}

/** Props for {@link CompactionDivider}. */
export interface CompactionDividerProps {
  readonly summary: string
  readonly status?: string
  readonly error?: string
  readonly defaultOpen?: boolean
  readonly t: PanelTranslate
}

const PRIORITY_RANK: Readonly<Record<PlanEntryPriority, number>> = {
  high: 0,
  medium: 1,
  low: 2,
}

/** Stable sort of plan entries by priority (`high` → `medium` → `low` → unset). */
export function sortPlanEntries(entries: readonly PlanEntry[]): PlanEntry[] {
  return [...entries].sort((a, b) => {
    const ra = a.priority === undefined ? 3 : PRIORITY_RANK[a.priority]
    const rb = b.priority === undefined ? 3 : PRIORITY_RANK[b.priority]
    return ra - rb
  })
}

/** Map a plan entry status to an official {@link StateDot} state. */
export function planStatusDot(status: PlanEntryStatus | undefined): StateDotState {
  if (status === 'completed') return 'done'
  if (status === 'in_progress') return 'ongoing'
  return 'idle'
}

function priorityLabel(priority: PlanEntryPriority, t: PanelTranslate): string {
  if (priority === 'high') return t('turnPlanPriorityHigh')
  if (priority === 'medium') return t('turnPlanPriorityMedium')
  return t('turnPlanPriorityLow')
}

function formatRawCount(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

const styles = {
  planCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
  },
  planHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  planTitle: {
    margin: 0,
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
  },
  planCount: {
    fontSize: 11,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  planList: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  planRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    fontSize: 12,
    lineHeight: 1.45,
    color: 'var(--dsw-alias-label-primary)',
  },
  dotWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    height: 17,
    flex: 'none',
  },
  entryText: {
    flex: '1 1 auto',
    minWidth: 0,
    wordBreak: 'break-word',
  },
  entryDone: {
    flex: '1 1 auto',
    minWidth: 0,
    wordBreak: 'break-word',
    color: 'var(--dsw-alias-label-tertiary)',
    textDecoration: 'line-through',
  },
  planMarkdown: {
    margin: 0,
    fontSize: 12,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
  },
  planFile: {
    fontSize: 12,
    color: 'var(--dsw-alias-label-secondary)',
    wordBreak: 'break-all',
  },
  usageRow: {
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    padding: '3px 8px',
    borderRadius: 6,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    fontSize: 11,
    lineHeight: 1.4,
    color: 'var(--dsw-alias-label-secondary)',
    fontVariantNumeric: 'tabular-nums',
  },
  usageLabel: {
    fontWeight: 600,
    color: 'var(--dsw-alias-label-secondary)',
  },
  usageTrack: {
    width: 48,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    background: 'var(--dsw-alias-border-l2)',
    flex: 'none',
  },
  usageFillNormal: {
    height: '100%',
    background: 'var(--dsw-alias-label-tertiary)',
  },
  usageFillWarn: {
    height: '100%',
    background: 'var(--dsw-alias-state-warn-primary)',
  },
  usageMeta: {
    color: 'var(--dsw-alias-label-tertiary)',
  },
  compactionWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    margin: '4px 0',
  },
  compactionDividerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  compactionRule: {
    flex: '1 1 auto',
    height: 1,
    background: 'var(--dsw-alias-border-l2)',
  },
  compactionToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: 11,
    lineHeight: 1.4,
    cursor: 'pointer',
    flex: 'none',
  },
  compactionBody: {
    padding: '8px 10px',
    borderRadius: CARD_RADIUS,
    border: CARD_BORDER,
    background: CARD_SURFACE,
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  compactionError: {
    margin: 0,
    color: 'var(--dsw-alias-state-error-primary)',
  },
  compactionEmpty: {
    margin: 0,
    color: 'var(--dsw-alias-label-tertiary)',
  },
} satisfies Record<string, CSSProperties>

/**
 * Agent plan checklist (or markdown/file plan). Entries are sorted stably by
 * `priority` and rendered with static official {@link StateDot} indicators.
 * Renders nothing when absent, removed, or empty.
 */
export function PlanPanel({ plan, t }: PlanPanelProps): ReactNode {
  if (plan === undefined || plan.type === 'removed') return null
  if (plan.type === 'markdown') {
    if (plan.content.trim() === '') return null
    return (
      <section data-turn-plan="" data-plan-type="markdown" style={styles.planCard}>
        <div style={styles.planHeader}>
          <h4 style={styles.planTitle}>{t('turnPlanHeading')}</h4>
        </div>
        <pre style={styles.planMarkdown}>{plan.content}</pre>
      </section>
    )
  }
  if (plan.type === 'file') {
    if (plan.uri.trim() === '') return null
    return (
      <section data-turn-plan="" data-plan-type="file" style={styles.planCard}>
        <div style={styles.planHeader}>
          <h4 style={styles.planTitle}>{t('turnPlanHeading')}</h4>
        </div>
        <code style={styles.planFile}>{plan.uri}</code>
      </section>
    )
  }
  if (plan.entries.length === 0) return null
  const ordered = sortPlanEntries(plan.entries)
  const completedCount = ordered.filter(entry => entry.status === 'completed').length
  return (
    <section data-turn-plan="" data-plan-type="items" style={styles.planCard}>
      <div style={styles.planHeader}>
        <h4 style={styles.planTitle}>{t('turnPlanHeading')}</h4>
        <span style={styles.planCount} data-plan-progress="">{completedCount}/{ordered.length}</span>
      </div>
      <ul style={styles.planList}>
        {ordered.map((entry, index) => (
          <li
            key={`${index}:${entry.content}`}
            data-plan-entry=""
            data-status={entry.status ?? 'pending'}
            data-priority={entry.priority}
            style={styles.planRow}
          >
            <span data-dot-still="" style={styles.dotWrap}>
              <StateDot state={planStatusDot(entry.status)} />
            </span>
            <span style={entry.status === 'completed' ? styles.entryDone : styles.entryText}>
              {entry.content}
            </span>
            {entry.priority === undefined ? null : (
              <Tag tone={entry.priority === 'high' ? 'warning' : 'neutral'}>
                {priorityLabel(entry.priority, t)}
              </Tag>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Single-line context-window usage meter (`used / size` + remaining percentage).
 * Visually distinct from the D28 backend-quota text line: framed as a compact
 * context-window pill with a static fill bar and explicit context label.
 */
export function UsageBar({ usage, t }: UsageBarProps): ReactNode {
  if (usage === undefined || !Number.isFinite(usage.used) || !Number.isFinite(usage.size) || usage.size <= 0) {
    return null
  }
  const used = Math.max(0, usage.used)
  const size = usage.size
  const usedPercent = Math.min(100, Math.max(0, Math.round((used / size) * 100)))
  const remaining = usage.remaining !== undefined && Number.isFinite(usage.remaining)
    ? Math.max(0, usage.remaining)
    : Math.max(0, size - used)
  const remainingPercent = Math.min(100, Math.max(0, Math.round((remaining / size) * 100)))
  const highUsage = usedPercent >= 85
  const tooltip = usage.cost === undefined
    ? undefined
    : t('turnUsageCost', { amount: usage.cost.amount, currency: usage.cost.currency })

  return (
    <div
      data-turn-usage=""
      data-usage-warn={highUsage ? '' : undefined}
      title={tooltip}
      style={styles.usageRow}
    >
      <span style={styles.usageLabel}>{t('turnUsageLabel')}</span>
      <span style={styles.usageTrack} aria-hidden="true">
        <span
          data-usage-fill=""
          style={{
            display: 'block',
            width: `${usedPercent}%`,
            ...(highUsage ? styles.usageFillWarn : styles.usageFillNormal),
          }}
        />
      </span>
      <span data-usage-counts="">{formatRawCount(used)} / {formatRawCount(size)}</span>
      <span style={styles.usageMeta} data-usage-remaining="">
        {t('turnUsageRemaining', { percent: remainingPercent })}
      </span>
    </div>
  )
}

/**
 * Centered timeline divider for context compaction. Collapsed by default;
 * clicking toggles the compaction summary (or error message).
 */
export function CompactionDivider({ summary, status, error, defaultOpen = false, t }: CompactionDividerProps): ReactNode {
  const [open, setOpen] = useState(defaultOpen)
  const label = status === 'in_progress'
    ? t('turnCompactionInProgress')
    : status === 'failed'
      ? t('turnCompactionFailed')
      : t('turnCompactionTitle')
  const trimmed = summary.trim()

  return (
    <div data-turn-compaction="" data-open={open ? '' : undefined} data-status={status} style={styles.compactionWrap}>
      <div style={styles.compactionDividerRow}>
        <span style={styles.compactionRule} aria-hidden="true" />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(prev => !prev)}
          style={styles.compactionToggle}
        >
          <span>{label}</span>
          {open ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
        </button>
        <span style={styles.compactionRule} aria-hidden="true" />
      </div>
      {open ? (
        <div data-turn-compaction-body="" style={styles.compactionBody}>
          {error !== undefined && error !== '' ? <p style={styles.compactionError}>{error}</p> : null}
          {trimmed !== '' ? (
            <div>{summary}</div>
          ) : (error === undefined || error === '' ? <p style={styles.compactionEmpty}>{t('turnCompactionEmpty')}</p> : null)}
        </div>
      ) : null}
    </div>
  )
}
