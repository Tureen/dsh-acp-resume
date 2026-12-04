/**
 * One turn's structured blocks as an editor-style timeline (D58 Step 2): no
 * chat bubbles, one compact row per step in event order. Text renders as
 * Markdown; a thought is a disclosure row with a thin left rule (Zed's Auto:
 * a live thought stays open until a text block arrives after it, then folds;
 * the reader's own toggle wins from then on; history thoughts start folded);
 * a tool call is a one-line disclosure (kind icon, title, status, duration)
 * whose body shows `rawInput`, its `content`, and `rawOutput` only when
 * `content` is empty (Zed's rule). Folded bodies are not mounted at all —
 * they are absent from the DOM, not hidden — so a long history costs one row
 * per step. Pure props; no timers, no polling; the only motion is the
 * official header shimmer on the live tail, gated by `active`.
 * @module dsh-acp-resume/client/turn-blocks
 */

import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { DetailMarkdown } from './detail-markdown.tsx'
import {
  DisclosureRow,
  IconApiOutlineRegular,
  IconBrowseOutlineRegular,
  IconEditOutlineRegular,
  IconGlobeOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconThinkOutlineRegular,
  JsonTree,
  Tag,
  cleanPreview,
  type JsonTreeLabels,
  type TagTone,
} from './panel-chrome.tsx'
import { formatSettledDuration } from './panel-time.ts'
import type { PanelCopyKey, PanelTranslate } from './locales.ts'
import type { ToolBlock, ToolContent, ToolKindName, ToolStatus, TurnBlock, TurnContentBlock } from '../turn-events.ts'
import type { LoggedContentBlock } from '../turn-log.ts'

/** A content item as the viewer receives it: live (binary included) or logged (binary replaced by a reference). */
export type ViewContent = TurnContentBlock | LoggedContentBlock
/** A block as the viewer receives it. */
export type ViewBlock = TurnBlock<ViewContent>
type ViewTool = ToolBlock<ViewContent>

const styles = {
  root: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
  summary: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-tertiary)', marginLeft: 6 },
  aside: { display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 6, flex: 'none' },
  duration: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' },
  // Zed's thought body: indented under the title behind a thin left rule, in secondary text.
  thoughtBody: { margin: '2px 0 4px 7px', padding: '2px 0 2px 12px', borderLeft: '2px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-secondary)', minWidth: 0 },
  toolBody: { display: 'flex', flexDirection: 'column', gap: 6, margin: '2px 0 6px 7px', padding: '4px 0 4px 12px', borderLeft: '2px solid var(--dsw-alias-border-l2)', minWidth: 0 },
  section: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
  label: { margin: 0, fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-tertiary)' },
  note: { margin: 0, fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
  placeholder: { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', overflowWrap: 'anywhere' },
  raw: { margin: 0, maxHeight: 240, overflow: 'auto', padding: 6, borderRadius: 6, fontSize: 12, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)', background: 'var(--dsw-alias-card-fill)' },
} satisfies Record<string, CSSProperties>

const STATUS: Readonly<Record<ToolStatus, { readonly key: PanelCopyKey; readonly tone: TagTone }>> = {
  pending: { key: 'turnToolPending', tone: 'neutral' },
  in_progress: { key: 'turnToolRunning', tone: 'info' },
  completed: { key: 'turnToolCompleted', tone: 'success' },
  failed: { key: 'turnToolFailed', tone: 'danger' },
}

/** The leading icon per tool kind (the official tool rows' glyphs, at their 14px size). */
function toolIcon(kind: ToolKindName | undefined): ReactNode {
  switch (kind) {
    case 'read': return <IconBrowseOutlineRegular size={14} />
    case 'search': return <IconSearchOutlineRegular size={14} />
    case 'edit':
    case 'delete':
    case 'move': return <IconEditOutlineRegular size={14} />
    case 'execute': return <IconApiOutlineRegular size={14} />
    case 'fetch': return <IconGlobeOutlineRegular size={14} />
    case 'think': return <IconThinkOutlineRegular size={14} />
    default: return <IconSparkleRegular size={14} />
  }
}

/** Localized labels for the official JsonTree, stable per locale. */
function useJsonLabels(t: PanelTranslate): JsonTreeLabels {
  return useMemo(() => ({
    copyValue: t('turnJsonCopyValue'),
    copyJson: t('turnJsonCopyJson'),
    copyPath: t('turnJsonCopyPath'),
    copyPrettyJson: t('turnJsonCopyPretty'),
    copyCompactJson: t('turnJsonCopyCompact'),
    copied: t('copiedText'),
    copyFailed: t('turnJsonCopyFailed'),
    collapseNode: t('turnJsonCollapse'),
    expandNode: t('turnJsonExpand'),
    copyButtonTitle: (action: string) => t('turnJsonCopyTitle', { action }),
  }), [t])
}

/** `rawInput` / `rawOutput`: objects and arrays in the official JsonTree, anything else as preformatted text. */
function RawValue({ value, labels, t }: { readonly value: unknown; readonly labels: JsonTreeLabels; readonly t: PanelTranslate }): ReactNode {
  if (typeof value === 'object' && value !== null) {
    return <JsonTree data={value} label={t('turnJsonRoot')} labels={labels} collapsedStringLines={3} />
  }
  return <pre style={styles.raw}>{typeof value === 'string' ? value : JSON.stringify(value)}</pre>
}

/** A content item: text as Markdown, everything else a placeholder until Step 3. */
function ContentItem({ block, t }: { readonly block: ViewContent; readonly t: PanelTranslate }): ReactNode {
  switch (block.type) {
    case 'text': return <DetailMarkdown text={block.text} t={t} />
    case 'image':
    case 'image-ref': return <p style={styles.placeholder} data-placeholder="image">{t('turnPlaceholderImage')}</p>
    default: return <p style={styles.placeholder} data-placeholder={block.type}>{t('turnPlaceholderResource')}</p>
  }
}

/** One item of a tool call's output. */
function ToolContentItem({ item, t }: { readonly item: ToolContent<ViewContent>; readonly t: PanelTranslate }): ReactNode {
  switch (item.type) {
    case 'content': return <ContentItem block={item.block} t={t} />
    case 'diff': return <p style={styles.placeholder} data-placeholder="diff">{t('turnPlaceholderDiff', { path: item.path })}</p>
    case 'terminal': return <p style={styles.placeholder} data-placeholder="terminal">{t('turnPlaceholderTerminal', { id: item.terminalId })}</p>
  }
}

function TextView({ text, truncated, streaming, t }: { readonly text: string; readonly truncated: boolean; readonly streaming: boolean; readonly t: PanelTranslate }): ReactNode {
  return (
    <div data-block="text">
      {truncated && <p style={styles.note} data-head-omitted="">{t('turnHeadOmitted')}</p>}
      <DetailMarkdown text={text} streaming={streaming} t={t} />
    </div>
  )
}

/**
 * A thought. `autoOpen` follows Zed's Auto rule; once the reader toggles, their choice stands.
 * The body mounts only while open.
 */
function ThoughtView({ text, truncated, autoOpen, running, t }: {
  readonly text: string
  readonly truncated: boolean
  readonly autoOpen: boolean
  readonly running: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const [chosen, setChosen] = useState<boolean | undefined>(undefined)
  const open = chosen ?? autoOpen
  const toggle = useCallback(() => { setChosen(!open) }, [open])
  const summary = useMemo(() => open ? '' : cleanPreview(text, { maxLines: 1, maxChars: 80 }), [open, text])
  return (
    <div data-block="thought" data-open={open || undefined}>
      <DisclosureRow
        icon={<IconThinkOutlineRegular size={14} />}
        title={t(running ? 'turnThinking' : 'turnThought')}
        open={open}
        expandable
        expandOnRowClick
        running={running}
        onToggle={toggle}
        collapsedContent={summary === '' ? undefined : <span style={styles.summary} data-thought-summary="">{summary}</span>}
      />
      {open && (
        <div style={styles.thoughtBody} data-thought-body="">
          {truncated && <p style={styles.note} data-head-omitted="">{t('turnHeadOmitted')}</p>}
          <DetailMarkdown text={text} streaming={running} t={t} />
        </div>
      )}
    </div>
  )
}

/** The expanded tool body: input, output items, and the raw output when there are none. */
function ToolBody({ block, showRawOutput, t }: { readonly block: ViewTool; readonly showRawOutput: boolean; readonly t: PanelTranslate }): ReactNode {
  const labels = useJsonLabels(t)
  return (
    <div style={styles.toolBody} data-tool-body="">
      {block.truncated === true && <p style={styles.note} data-tool-truncated="">{t('turnToolTruncated')}</p>}
      {block.rawInput !== undefined && (
        <section style={styles.section} data-tool-input="">
          <p style={styles.label}>{t('turnToolInput')}</p>
          <RawValue value={block.rawInput} labels={labels} t={t} />
        </section>
      )}
      {block.content?.map((item, index) => <div key={index} data-tool-content={item.type}><ToolContentItem item={item} t={t} /></div>)}
      {showRawOutput && (
        <section style={styles.section} data-tool-output="">
          <p style={styles.label}>{t('turnToolOutput')}</p>
          <RawValue value={block.rawOutput} labels={labels} t={t} />
        </section>
      )}
    </div>
  )
}

/** A tool call: one folded line by default; the body mounts only while open. */
function ToolCard({ block, running, t }: { readonly block: ViewTool; readonly running: boolean; readonly t: PanelTranslate }): ReactNode {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const hasContent = (block.content?.length ?? 0) > 0
  // Zed: the raw output is only a fallback for a call that reported no content.
  const showRawOutput = !hasContent && block.rawOutput !== undefined
  const expandable = block.rawInput !== undefined || hasContent || showRawOutput || block.truncated === true
  const shown = open && expandable
  const status = STATUS[block.status] ?? STATUS.pending
  const duration = block.endedAt !== undefined && Number.isFinite(block.startedAt) ? formatSettledDuration(t, block.endedAt - block.startedAt) : undefined
  return (
    <div data-block="tool" data-tool-id={block.toolCallId} data-tool-status={block.status} data-open={shown || undefined}>
      <DisclosureRow
        icon={toolIcon(block.toolKind)}
        title={block.title ?? block.name ?? block.toolCallId.slice(0, 8)}
        open={shown}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        running={running}
        onToggle={toggle}
        collapsedContent={(
          <span style={styles.aside}>
            <Tag tone={status.tone}>{t(status.key)}</Tag>
            {duration === undefined ? null : <span style={styles.duration} data-tool-duration="">{duration}</span>}
          </span>
        )}
      />
      {shown && <ToolBody block={block} showRawOutput={showRawOutput} t={t} />}
    </div>
  )
}

/**
 * Render a turn's blocks in order.
 * @param props.blocks - the live frame's or the logged record's blocks.
 * @param props.live - the turn is still running: thoughts follow the Auto rule and the tail streams.
 * @param props.active - the live view is visible; header shimmer runs only then (defaults to `live`).
 * @param props.t - panel copy.
 */
export function TurnBlocks({ blocks, live = false, active = live, t }: {
  readonly blocks: readonly ViewBlock[]
  readonly live?: boolean
  readonly active?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const lastText = blocks.findLastIndex(block => block.kind === 'text')
  // Keys survive the timeline's drops: only tool and content blocks are ever dropped, so text and thought ordinals are stable.
  const ordinals = { text: 0, thought: 0, content: 0 }
  return (
    <div style={styles.root} data-turn-blocks="">
      {blocks.map((block, index) => {
        const tail = index === blocks.length - 1
        switch (block.kind) {
          case 'text':
            return <TextView key={`text-${ordinals.text++}`} text={block.text} truncated={block.truncated === true} streaming={live && tail} t={t} />
          case 'thought':
            return (
              <ThoughtView key={`thought-${ordinals.thought++}`} text={block.text} truncated={block.truncated === true}
                autoOpen={live && index > lastText} running={live && active && tail} t={t} />
            )
          case 'content':
            return <div key={`content-${ordinals.content++}`} data-block="content" data-source={block.source}><ContentItem block={block.block} t={t} /></div>
          case 'tool':
            return <ToolCard key={`tool-${block.toolCallId}`} block={block} running={live && active && (block.status === 'pending' || block.status === 'in_progress')} t={t} />
          // Compaction rows are Step 4.
          case 'compaction':
            return null
        }
      })}
    </div>
  )
}
