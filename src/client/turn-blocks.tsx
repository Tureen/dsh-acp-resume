/**
 * One turn's structured blocks as an editor-style timeline (D58 Step 2): no
 * chat bubbles, one compact row per step in event order. Text renders as
 * Markdown; a thought is a disclosure row with a thin left rule (Auto rule,
 * updated in 1.0.1: a live thought stays open only while it is the timeline's
 * tail and folds as soon as any subsequent block — tool, text, or another
 * thought — arrives; the reader's own toggle wins from then on; history
 * thoughts start folded);
 * a tool call is a one-line disclosure (kind icon, title, status, duration)
 * whose body shows `rawInput`, its `content`, and `rawOutput` only when
 * `content` is empty (Zed's rule). Content items use the official
 * primitives (D58 Step 3): a diff is a `DiffBlock`, inline terminal output a
 * `TerminalBlock`, a live image a thumbnail that opens `ImageLightbox`, a text
 * resource a `CodeBlock` (a `text/x-diff` one in the official diff mode, rows
 * verbatim — no parser of ours), a resource link a `PathLabel`; consecutive
 * diffs of one file share a `DiffBlock`, which draws `⋯` between hunks. A
 * settled view never claims a tool is still running: an unfinished call reads
 * 「未结束」 and its terminal is not in the running state. What cannot be shown
 * gets a placeholder — logged images were never saved, so a `*-ref` only
 * states its size and loads nothing. Folded bodies are not mounted at all —
 * they are absent from the DOM, not hidden — so a long history costs one row
 * per step. Pure props; no timers, no polling; the only motion is the
 * official header shimmer on the live tail, gated by `active`.
 * Live frames cross the Gateway as JSON, so every frame's blocks arrive as new
 * objects even where nothing changed (D62). `TurnBlocks` first hands each
 * block that equals the previous frame's block of the same key back as that
 * previous object, then the block views are `memo`ed with the default shallow
 * comparison: a frame that changes one block re-renders one block view.
 * @module dsh-acp-resume/client/turn-blocks
 */

import { memo, useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { DetailMarkdown } from './detail-markdown.tsx'
import {
  Button,
  CodeBlock,
  CommandText,
  DEFAULT_DIFF_MAX_LINES,
  DEFAULT_TERMINAL_MAX_LINES,
  DiffBlock,
  DisclosureRow,
  FileTypeIcon,
  IconApiOutlineRegular,
  IconBrowseOutlineRegular,
  IconEditOutlineRegular,
  IconGlobeOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconThinkOutlineRegular,
  ImageLightbox,
  JsonTree,
  PathLabel,
  Tag,
  TerminalBlock,
  cleanPreview,
  languageForPath,
  useMarkdownLabels,
  type DiffBlockLabels,
  type DiffHunk,
  type ImageLightboxLabels,
  type JsonTreeLabels,
  type TagTone,
  type TerminalBlockLabels,
} from './panel-chrome.tsx'
import { formatSettledDuration } from './panel-time.ts'
import { CompactionDivider } from './turn-status.tsx'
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
  thumb: { display: 'block', padding: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'transparent', cursor: 'zoom-in', maxWidth: '100%', alignSelf: 'flex-start' },
  thumbImage: { display: 'block', maxHeight: 160, maxWidth: '100%', borderRadius: 6 },
  // Single vertical scrollport (D58 1.0.1): long diffs and raw text fold head/tail instead of scrolling inside fixed boxes.
  diffResource: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
  rawWrap: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
  raw: { margin: 0, overflowX: 'auto', padding: 6, borderRadius: 6, fontSize: 12, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)', background: 'var(--dsw-alias-card-fill)' },
  foldToggle: { alignSelf: 'flex-start' },
  pathRow: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, maxWidth: '100%' },
  // Folded execute header preview: single-line tail ellipsis without any inline horizontal scrollbar (1.2.1).
  commandPreview: {
    minWidth: 0,
    flex: '0 1 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--dsw-alias-label-tertiary)',
    marginLeft: 6,
    fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
  },
} satisfies Record<string, CSSProperties>

/** Default head + tail line budget before folding long diff resources and raw text blocks (8 head + 8 tail, matching official blocks). */
export const DEFAULT_FOLD_MAX_LINES = 16

/**
 * Pure head/tail line-cap arithmetic matching `@deepseek-ai/dsh-client-ui-primitives` `head-tail-cap.ts`.
 * @param total - total line count.
 * @param maxLines - combined head + tail line cap when collapsed.
 * @param expanded - true disables capping.
 */
export function headTailCap(total: number, maxLines: number, expanded: boolean): {
  readonly hidden: number
  readonly capped: boolean
  readonly headLines: number
  readonly tailLines: number
} {
  const hidden = total - maxLines
  const headLines = Math.ceil(maxLines / 2)
  return { hidden, capped: hidden > 0 && !expanded, headLines, tailLines: maxLines - headLines }
}

function splitLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return lines
}

const STATUS: Readonly<Record<ToolStatus, { readonly key: PanelCopyKey; readonly tone: TagTone }>> = {
  pending: { key: 'turnToolPending', tone: 'neutral' },
  in_progress: { key: 'turnToolRunning', tone: 'info' },
  completed: { key: 'turnToolCompleted', tone: 'success' },
  failed: { key: 'turnToolFailed', tone: 'danger' },
}
/** A settled turn's call that never reported an end (cancelled or failed turn): render-only, the record keeps its status (D18). */
const UNFINISHED = { key: 'turnToolUnfinished', tone: 'neutral' } as const satisfies { readonly key: PanelCopyKey; readonly tone: TagTone }

const unfinished = (status: ToolStatus): boolean => status === 'pending' || status === 'in_progress'

/**
 * Which part of a cut text block survived. The live timeline keeps the tail
 * (`true` / `'tail'`: earlier text omitted); the log keeps the final answer's
 * head (`'head'`: later text omitted). Read loosely so records from either
 * writer render.
 */
export function keptPart(truncated: unknown): 'head' | 'tail' | undefined {
  if (truncated === 'head') return 'head'
  if (truncated === true || truncated === 'tail') return 'tail'
  return undefined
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

/** Localized labels for the official DiffBlock, TerminalBlock and ImageLightbox, stable per locale. */
function usePrimitiveLabels(t: PanelTranslate): { readonly diff: DiffBlockLabels; readonly terminal: TerminalBlockLabels; readonly lightbox: ImageLightboxLabels } {
  return useMemo(() => ({
    diff: {
      codeLabel: t('mdCodeFallback'), wrapLabel: t('mdCodeWrap'), unwrapLabel: t('mdCodeUnwrap'),
      copy: t('copyText'), copied: t('copiedText'), collapse: t('collapse'),
      collapseAria: t('turnDiffCollapseAria'),
      expandAria: (count: number) => t('turnDiffExpandAria', { count }),
      expand: (count: number) => t('turnDiffExpand', { count }),
    },
    terminal: {
      commandLine: (n: number) => t('turnTermCommandLine', { n }),
      signal: (signal: string) => t('turnTermSignal', { signal }),
      exitCode: (code: number) => t('turnTermExitCode', { code }),
      noExitCode: t('turnTermNoExitCode'),
      running: t('turnTermRunning'),
      failed: t('turnTermFailed'),
      done: t('turnTermDone'),
      copy: t('copyText'),
      copied: t('copiedText'),
      noOutput: t('turnTermNoOutput'),
      collapseAria: t('turnTermCollapseAria'),
      collapse: t('collapse'),
      expandAria: (n: number) => t('turnTermExpandAria', { n }),
      expand: (n: number) => t('turnTermExpand', { n }),
    },
    lightbox: { dialog: t('turnImageDialog'), close: t('turnImageClose') },
  }), [t])
}

/** `12 B`, `3 KB`, `1.4 MB`: a logged payload's decoded size. */
function byteSize(size: number): string {
  if (!Number.isFinite(size) || size < 1024) return `${Math.max(0, Math.round(size || 0))} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

/** A `data:` URL for an inline image, only for an `image/*` type and a base64 payload; anything else is not shown. */
function imageSource(mimeType: string, data: string): string | undefined {
  if (!/^image\/[a-z0-9.+-]+$/i.test(mimeType) || !/^[A-Za-z0-9+/=\s]*$/.test(data)) return undefined
  return `data:${mimeType};base64,${data}`
}

/** A unified-diff text resource (`text/x-diff`, `text/x-patch`). */
const isDiffMime = (mimeType: string | undefined): boolean => mimeType !== undefined && /^text\/x-(?:diff|patch)$/i.test(mimeType)

/** The language of a text resource: `diff` for a unified diff, else its path suffix, else a JSON MIME type. */
function resourceLanguage(uri: string, mimeType: string | undefined): string | undefined {
  if (isDiffMime(mimeType)) return 'diff'
  const path = uri.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[?#].*$/, '')
  return languageForPath(path) ?? (mimeType !== undefined && /json/i.test(mimeType) ? 'json' : undefined)
}

/** A live image: a 160px-high thumbnail that opens the official lightbox. */
function ImageThumb({ src, t }: { readonly src: string; readonly t: PanelTranslate }): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const { lightbox } = usePrimitiveLabels(t)
  return (
    <>
      <button type="button" style={styles.thumb} aria-label={t('turnImageOpen')} data-image-thumb="" onClick={() => { setOpen(true) }}>
        <img src={src} alt={t('turnImageAlt')} style={styles.thumbImage} />
      </button>
      {open && <ImageLightbox src={src} alt={t('turnImageAlt')} labels={lightbox} onClose={close} />}
    </>
  )
}

/** Raw text value with head/tail line folding instead of a fixed-height scrollbox (D58 1.0.1). */
function RawTextPre({ text, t }: { readonly text: string; readonly t: PanelTranslate }): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const lines = useMemo(() => splitLines(text), [text])
  const cap = headTailCap(lines.length, DEFAULT_FOLD_MAX_LINES, expanded)
  if (cap.capped) {
    return (
      <div style={styles.rawWrap} data-raw-folded="">
        <pre style={styles.raw} data-raw-head="">{lines.slice(0, cap.headLines).join('\n')}</pre>
        <Button variant="ghost" size="sm" style={styles.foldToggle} data-fold-toggle="" onClick={() => setExpanded(true)}>
          {t('turnLinesExpand', { count: cap.hidden })}
        </Button>
        <pre style={styles.raw} data-raw-tail="">{lines.slice(-cap.tailLines).join('\n')}</pre>
      </div>
    )
  }
  return (
    <div style={styles.rawWrap}>
      <pre style={styles.raw}>{text}</pre>
      {cap.hidden > 0 && (
        <Button variant="ghost" size="sm" style={styles.foldToggle} data-fold-toggle="" onClick={() => setExpanded(false)}>
          {t('turnLinesCollapse')}
        </Button>
      )}
    </div>
  )
}

/** `rawInput` / `rawOutput`: objects and arrays in the official JsonTree, anything else as head/tail-folded preformatted text. */
function RawValue({ value, labels, t }: { readonly value: unknown; readonly labels: JsonTreeLabels; readonly t: PanelTranslate }): ReactNode {
  if (typeof value === 'object' && value !== null) {
    return <JsonTree data={value} label={t('turnJsonRoot')} labels={labels} collapsedStringLines={3} />
  }
  return <RawTextPre text={typeof value === 'string' ? value : JSON.stringify(value)} t={t} />
}

/** Unified-diff text resource rendered in official `CodeBlock lang="diff"` with head/tail folding (D58 1.0.1). */
function DiffResourceView({ text, markdown, t }: {
  readonly text: string
  readonly markdown: ReturnType<typeof useMarkdownLabels>
  readonly t: PanelTranslate
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const lines = useMemo(() => splitLines(text), [text])
  const cap = headTailCap(lines.length, DEFAULT_FOLD_MAX_LINES, expanded)
  if (cap.capped) {
    return (
      <div style={styles.diffResource} data-diff-resource="" data-diff-folded="">
        <CodeBlock code={lines.slice(0, cap.headLines).join('\n')} lang="diff" copyLabel={markdown.code.copyLabel}
          copiedLabel={markdown.code.copiedLabel} toolbarLabels={markdown.code.toolbarLabels} />
        <Button variant="ghost" size="sm" style={styles.foldToggle} data-fold-toggle="" onClick={() => setExpanded(true)}>
          {t('turnLinesExpand', { count: cap.hidden })}
        </Button>
        <CodeBlock code={lines.slice(-cap.tailLines).join('\n')} lang="diff" copyLabel={markdown.code.copyLabel}
          copiedLabel={markdown.code.copiedLabel} toolbarLabels={markdown.code.toolbarLabels} />
      </div>
    )
  }
  return (
    <div style={styles.diffResource} data-diff-resource="">
      <CodeBlock code={text} lang="diff" copyLabel={markdown.code.copyLabel}
        copiedLabel={markdown.code.copiedLabel} toolbarLabels={markdown.code.toolbarLabels} />
      {cap.hidden > 0 && (
        <Button variant="ghost" size="sm" style={styles.foldToggle} data-fold-toggle="" onClick={() => setExpanded(false)}>
          {t('turnLinesCollapse')}
        </Button>
      )}
    </div>
  )
}

function Placeholder({ kind, children }: { readonly kind: string; readonly children: ReactNode }): ReactNode {
  return <p style={styles.placeholder} data-placeholder={kind}>{children}</p>
}

/** A content item through the official primitive for its type; a placeholder for what cannot be shown. */
const ContentItem = memo(function ContentItem({ block, t }: { readonly block: ViewContent; readonly t: PanelTranslate }): ReactNode {
  const markdown = useMarkdownLabels(t)
  switch (block.type) {
    case 'text': return <DetailMarkdown text={block.text} t={t} />
    case 'image': {
      const src = imageSource(block.mimeType, block.data)
      return src === undefined
        ? <Placeholder kind="image">{t('turnUnsupported', { type: block.mimeType })}</Placeholder>
        : <ImageThumb src={src} t={t} />
    }
    // Logged images were never written to disk: say so, load nothing.
    case 'image-ref': return <Placeholder kind="image-ref">{t('turnImageUnsaved', { size: byteSize(block.size) })}</Placeholder>
    case 'audio':
    case 'audio-ref': return <Placeholder kind={block.type}>{t('turnAudioUnsupported')}</Placeholder>
    case 'resource': {
      if (block.text === undefined) return <Placeholder kind="resource-blob">{t('turnBinaryResource', { uri: block.uri })}</Placeholder>
      const displayPath = block.uri.replace(/^file:\/\//, '')
      return (
        <div data-resource={block.uri}>
          <div style={styles.pathRow}>
            <FileTypeIcon path={displayPath} size={14} />
            <PathLabel path={displayPath} />
          </div>
          {/* A unified diff keeps every row as written (headers, binary notes, renames): the official diff mode colors rows, folded head/tail without a fixed-height scrollbox. */}
          {isDiffMime(block.mimeType)
            ? <DiffResourceView text={block.text} markdown={markdown} t={t} />
            : (
              <CodeBlock code={block.text} lang={resourceLanguage(block.uri, block.mimeType)} copyLabel={markdown.code.copyLabel}
                copiedLabel={markdown.code.copiedLabel} toolbarLabels={markdown.code.toolbarLabels} />
            )}
        </div>
      )
    }
    case 'resource-ref': return <Placeholder kind="resource-ref">{t('turnResourceUnsaved', { uri: block.uri, size: byteSize(block.size) })}</Placeholder>
    case 'resource_link': {
      const displayPath = block.uri.replace(/^file:\/\//, '')
      return (
        <div style={styles.pathRow} data-resource-link="">
          <FileTypeIcon path={displayPath} size={14} />
          <PathLabel path={displayPath} />
        </div>
      )
    }
    default: {
      // A record from a future writer: name the type, render nothing of it.
      const type = String((block as { type?: unknown }).type ?? '').slice(0, 32)
      return <Placeholder kind="unknown">{t('turnUnsupported', { type })}</Placeholder>
    }
  }
})

/** A string field of a tool's `rawInput` / `rawOutput` object, when present. */
function rawField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Reflect.get(value, key) : undefined
}

/** The command an execute call ran, from its `rawInput` (`command` as a string or an argv array). */
function commandOf(block: ViewTool): string {
  const command = rawField(block.rawInput, 'command')
  if (typeof command === 'string') return command
  if (Array.isArray(command) && command.every(part => typeof part === 'string')) return command.join(' ')
  return block.title ?? ''
}

/** The working directory and settled exit code a call reported (`rawInput.cwd`, `rawOutput.exitCode`), for the terminal prompt and status pill. */
function terminalFacts(block: ViewTool, inFlight: boolean): { cwd?: string; exitCode?: number } {
  const cwd = rawField(block.rawInput, 'cwd')
  const exitCode = rawField(block.rawOutput, 'exitCode') ?? rawField(block.rawOutput, 'exit_code')
  return {
    ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
    ...(!inFlight && typeof exitCode === 'number' && Number.isInteger(exitCode) ? { exitCode } : {}),
  }
}

/** Notes for a cut text block: which side was omitted. */
function OmittedNote({ part, t }: { readonly part: 'head' | 'tail' | undefined; readonly t: PanelTranslate }): ReactNode {
  if (part === 'tail') return <p style={styles.note} data-head-omitted="">{t('turnHeadOmitted')}</p>
  if (part === 'head') return <p style={styles.note} data-tail-omitted="">{t('turnTailOmitted')}</p>
  return null
}

/** One non-diff item of a tool call's output. */
function ToolContentItem({ item, block, inFlight, t }: {
  readonly item: Exclude<ToolContent<ViewContent>, { type: 'diff' }>
  readonly block: ViewTool
  /** The call is still running in a live turn; a settled view never shows a running terminal. */
  readonly inFlight: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const labels = usePrimitiveLabels(t)
  switch (item.type) {
    case 'content': return <ContentItem block={item.block} t={t} />
    case 'terminal':
      // ACP names a client-hosted terminal by id; this viewer hosts none, so only inline output can be shown.
      if (item.output === undefined) return <Placeholder kind="terminal">{t('turnRemoteTerminal', { id: item.terminalId })}</Placeholder>
      return (
        <TerminalBlock command={commandOf(block)} output={item.output} running={inFlight} {...terminalFacts(block, inFlight)}
          runStateDot={false} maxLines={DEFAULT_TERMINAL_MAX_LINES} labels={labels.terminal} />
      )
  }
}

/** A tool's content in render order: consecutive diffs of the same path become one group (one DiffBlock, `⋯` between hunks). */
type ContentGroup =
  | { readonly kind: 'diff'; readonly index: number; readonly hunks: DiffHunk[] }
  | { readonly kind: 'item'; readonly index: number; readonly item: Exclude<ToolContent<ViewContent>, { type: 'diff' }> }

function groupContent(items: readonly ToolContent<ViewContent>[]): ContentGroup[] {
  const groups: ContentGroup[] = []
  items.forEach((item, index) => {
    if (item.type !== 'diff') { groups.push({ kind: 'item', index, item }); return }
    const hunk: DiffHunk = { path: item.path, oldText: item.oldText, newText: item.newText }
    const last = groups.at(-1)
    if (last?.kind === 'diff' && last.hunks[0]?.path === item.path) last.hunks.push(hunk)
    else groups.push({ kind: 'diff', index, hunks: [hunk] })
  })
  return groups
}

const TextView = memo(function TextView({ text, part, streaming, t }: { readonly text: string; readonly part: 'head' | 'tail' | undefined; readonly streaming: boolean; readonly t: PanelTranslate }): ReactNode {
  return (
    <div data-block="text">
      {part === 'tail' && <OmittedNote part={part} t={t} />}
      <DetailMarkdown text={text} streaming={streaming} t={t} />
      {part === 'head' && <OmittedNote part={part} t={t} />}
    </div>
  )
})

/** One element for every thought row: `DisclosureRow` compares its `icon` by reference. */
const THOUGHT_ICON = <IconThinkOutlineRegular size={14} />

/**
 * A thought. `autoOpen` is true only while this live thought is the timeline tail;
 * once the reader toggles, their choice stands. The body mounts only while open.
 * The folded row ends with the thought's duration when both ends are recorded (D59).
 */
const ThoughtView = memo(function ThoughtView({ text, part, autoOpen, running, duration, t }: {
  readonly text: string
  readonly part: 'head' | 'tail' | undefined
  readonly autoOpen: boolean
  readonly running: boolean
  /** Settled duration text; absent for records before D59 and for a thought still running. */
  readonly duration: string | undefined
  readonly t: PanelTranslate
}): ReactNode {
  const [chosen, setChosen] = useState<boolean | undefined>(undefined)
  const open = chosen ?? autoOpen
  const toggle = useCallback(() => { setChosen(!open) }, [open])
  const summary = useMemo(() => open ? '' : cleanPreview(text, { maxLines: 1, maxChars: 80 }), [open, text])
  const folded = useMemo(() => summary === '' && duration === undefined ? undefined : (
    <>
      {summary === '' ? null : <span style={styles.summary} data-thought-summary="">{summary}</span>}
      {duration === undefined ? null : <span style={styles.aside}><span style={styles.duration} data-thought-duration="">{duration}</span></span>}
    </>
  ), [summary, duration])
  return (
    <div data-block="thought" data-open={open || undefined}>
      <DisclosureRow
        icon={THOUGHT_ICON}
        title={t(running ? 'turnThinking' : 'turnThought')}
        open={open}
        expandable
        expandOnRowClick
        running={running}
        onToggle={toggle}
        collapsedContent={folded}
      />
      {open && (
        <div style={styles.thoughtBody} data-thought-body="">
          {part === 'tail' && <OmittedNote part={part} t={t} />}
          <DetailMarkdown text={text} streaming={running} t={t} />
          {part === 'head' && <OmittedNote part={part} t={t} />}
        </div>
      )}
    </div>
  )
})

/** A thought's settled duration (D59); `undefined` unless both `startedAt` and `endedAt` are recorded. */
function thoughtDuration(block: Extract<ViewBlock, { kind: 'thought' }>, t: PanelTranslate): string | undefined {
  const { startedAt, endedAt } = block
  if (startedAt === undefined || endedAt === undefined || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return undefined
  return formatSettledDuration(t, endedAt - startedAt)
}

/** The expanded tool body: full command (if execute), input, output items, and the raw output when there are none. */
const ToolBody = memo(function ToolBody({ block, command, showRawOutput, inFlight, t }: {
  readonly block: ViewTool
  readonly command: string
  readonly showRawOutput: boolean
  readonly inFlight: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const labels = useJsonLabels(t)
  const primitives = usePrimitiveLabels(t)
  const groups = useMemo(() => groupContent(block.content ?? []), [block.content])
  const firstDiff = groups.find(group => group.kind === 'diff')
  return (
    <div style={styles.toolBody} data-tool-body="">
      {keptPart(block.truncated) !== undefined && <p style={styles.note} data-tool-truncated="">{t('turnToolTruncated')}</p>}
      {command !== '' && (
        <section style={styles.section} data-tool-command="">
          <p style={styles.label}>{t('turnCommandLabel')}</p>
          <CommandText text={command} label={t('turnCommandLabel')} />
        </section>
      )}
      {block.rawInput !== undefined && (
        <section style={styles.section} data-tool-input="">
          <p style={styles.label}>{t('turnToolInput')}</p>
          <RawValue value={block.rawInput} labels={labels} t={t} />
        </section>
      )}
      {groups.map(group => group.kind === 'diff'
        ? (
          <div key={group.index} data-tool-content="diff">
            {group.hunks[0]?.path !== undefined && (
              <div style={styles.pathRow} data-diff-path={group.hunks[0].path}>
                <FileTypeIcon path={group.hunks[0].path} size={14} />
                <PathLabel path={group.hunks[0].path} />
              </div>
            )}
            {/* One note per tool: a cut diff only shows the end of the file. */}
            {keptPart(block.truncated) !== undefined && group === firstDiff && <p style={styles.note} data-diff-truncated="">{t('turnDiffTruncated')}</p>}
            <DiffBlock diffs={group.hunks} labels={primitives.diff} maxLines={DEFAULT_DIFF_MAX_LINES} />
          </div>
        )
        : <div key={group.index} data-tool-content={group.item.type}><ToolContentItem item={group.item} block={block} inFlight={inFlight} t={t} /></div>)}
      {showRawOutput && (
        <section style={styles.section} data-tool-output="">
          <p style={styles.label}>{t('turnToolOutput')}</p>
          <RawValue value={block.rawOutput} labels={labels} t={t} />
        </section>
      )}
    </div>
  )
})

/**
 * A tool call: one folded line by default; the body mounts only while open.
 * `live` says the turn is still running; `active` that the live view is visible (shimmer only then).
 */
const ToolCard = memo(function ToolCard({ block, live, active, t }: { readonly block: ViewTool; readonly live: boolean; readonly active: boolean; readonly t: PanelTranslate }): ReactNode {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const hasContent = (block.content?.length ?? 0) > 0
  // Zed: the raw output is only a fallback for a call that reported no content.
  const showRawOutput = !hasContent && block.rawOutput !== undefined
  const command = block.toolKind === 'execute' ? commandOf(block) : ''
  const useCommandText = command !== ''
  const expandable = useCommandText || block.rawInput !== undefined || hasContent || showRawOutput || keptPart(block.truncated) !== undefined
  const shown = open && expandable
  const inFlight = live && unfinished(block.status)
  const running = inFlight && active
  // A settled turn's call that never reported an end is not "running" any more; the record keeps its status.
  const status = !live && unfinished(block.status) ? UNFINISHED : STATUS[block.status] ?? STATUS.pending
  const duration = block.endedAt !== undefined && Number.isFinite(block.startedAt) ? formatSettledDuration(t, block.endedAt - block.startedAt) : undefined
  const commandLine = useCommandText ? command.replace(/[\r\n]+/g, ' ').trim() : ''
  const rowTitle = useCommandText
    ? (block.title !== undefined && block.title !== command && !block.title.includes(command) ? block.title : t('turnCommandLabel'))
    : (block.title ?? block.name ?? block.toolCallId.slice(0, 8))
  // `DisclosureRow` compares its props shallowly: hand it the same nodes while their inputs are unchanged.
  const icon = useMemo(() => toolIcon(block.toolKind), [block.toolKind])
  const statusKey = status.key
  const statusTone = status.tone
  const collapsedContent = useMemo(() => (
    <>
      {useCommandText && <span style={styles.commandPreview} title={command} data-command-preview="">{commandLine}</span>}
      <span style={styles.aside}>
        <Tag tone={statusTone}>{t(statusKey)}</Tag>
        {duration === undefined ? null : <span style={styles.duration} data-tool-duration="">{duration}</span>}
      </span>
    </>
  ), [useCommandText, command, commandLine, statusKey, statusTone, duration, t])
  return (
    <div data-block="tool" data-tool-id={block.toolCallId} data-tool-status={block.status} data-open={shown || undefined}>
      <DisclosureRow
        icon={icon}
        title={rowTitle}
        open={shown}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        running={running}
        onToggle={toggle}
        collapsedContent={collapsedContent}
      />
      {shown && <ToolBody block={block} command={command} showRawOutput={showRawOutput} inFlight={inFlight} t={t} />}
    </div>
  )
})

/** Structural equality of two JSON-shaped values: what a frame that crossed the Gateway can hold. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameJson(item, b[index]))
  }
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => Object.hasOwn(b, key) && sameJson(Reflect.get(a, key), Reflect.get(b, key)))
}

/** The block's identity across frames: a tool or compaction by id, text, thought and content by their running ordinal (as the React keys). */
function blockKeys(blocks: readonly ViewBlock[]): string[] {
  const ordinals = { text: 0, thought: 0, content: 0 }
  return blocks.map(block => {
    switch (block.kind) {
      case 'tool': return `tool:${block.toolCallId}`
      case 'compaction': return `compaction:${block.compactionId}`
      default: return `${block.kind}:${ordinals[block.kind]++}`
    }
  })
}

/**
 * D62: give back last frame's object for every block whose content did not
 * change, so the memoized views below skip it. One structural comparison per
 * block per frame replaces a re-render of every block per frame. Writing the
 * ref during render is safe here: a discarded render only leaves equal-content
 * objects behind.
 */
function useStableBlocks(blocks: readonly ViewBlock[]): readonly ViewBlock[] {
  const previous = useRef<ReadonlyMap<string, ViewBlock>>(new Map())
  return useMemo(() => {
    const keys = blockKeys(blocks)
    const next = new Map<string, ViewBlock>()
    const stable = blocks.map((block, index) => {
      const key = keys[index]!
      const prior = previous.current.get(key)
      const kept = prior !== undefined && sameJson(prior, block) ? prior : block
      next.set(key, kept)
      return kept
    })
    previous.current = next
    return stable
  }, [blocks])
}

const Compaction = memo(CompactionDivider)

/**
 * Render a turn's blocks in order.
 * @param props.blocks - the live frame's or the logged record's blocks.
 * @param props.live - the turn is still running: thoughts follow the Auto rule and the tail streams.
 * @param props.active - the live view is visible; header shimmer runs only then (defaults to `live`).
 * @param props.t - panel copy.
 */
export const TurnBlocks = memo(function TurnBlocks({ blocks: incoming, live = false, active = live, t }: {
  readonly blocks: readonly ViewBlock[]
  readonly live?: boolean
  readonly active?: boolean
  readonly t: PanelTranslate
}): ReactNode {
  const blocks = useStableBlocks(incoming)
  // Keys survive the timeline's drops: only tool and content blocks are ever dropped, so text and thought ordinals are stable.
  const ordinals = { text: 0, thought: 0, content: 0 }
  return (
    <div style={styles.root} data-turn-blocks="">
      {blocks.map((block, index) => {
        const tail = index === blocks.length - 1
        switch (block.kind) {
          case 'text':
            return <TextView key={`text-${ordinals.text++}`} text={block.text} part={keptPart(block.truncated)} streaming={live && tail} t={t} />
          case 'thought':
            return (
              <ThoughtView key={`thought-${ordinals.thought++}`} text={block.text} part={keptPart(block.truncated)}
                autoOpen={live && tail} running={live && active && tail} duration={thoughtDuration(block, t)} t={t} />
            )
          case 'content':
            return <div key={`content-${ordinals.content++}`} data-block="content" data-source={block.source}><ContentItem block={block.block} t={t} /></div>
          case 'tool':
            return <ToolCard key={`tool-${block.toolCallId}`} block={block} live={live} active={active} t={t} />
          case 'compaction':
            return <Compaction key={`compaction-${block.compactionId}`} summary={block.summary} status={block.status} error={block.error} t={t} />
        }
      })}
    </div>
  )
})
