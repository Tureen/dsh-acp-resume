/**
 * One turn's structured blocks as an editor-style timeline (D58 Step 2): no
 * chat bubbles, one compact row per step in event order. Text renders as
 * Markdown; a thought is a disclosure row with a thin left rule (Zed's Auto:
 * a live thought stays open until a text block arrives after it, then folds;
 * the reader's own toggle wins from then on; history thoughts start folded);
 * a tool call is a one-line disclosure (kind icon, title, status, duration)
 * whose body shows `rawInput`, its `content`, and `rawOutput` only when
 * `content` is empty (Zed's rule). Content items use the official
 * primitives (D58 Step 3): a diff is a `DiffBlock`, inline terminal output a
 * `TerminalBlock`, a live image a thumbnail that opens `ImageLightbox`, a text
 * resource a `CodeBlock`, a resource link a `PathLabel`; what cannot be shown
 * gets a placeholder — logged images were never saved, so a `*-ref` only
 * states its size and loads nothing. Folded bodies are not mounted at all —
 * they are absent from the DOM, not hidden — so a long history costs one row
 * per step. Pure props; no timers, no polling; the only motion is the
 * official header shimmer on the live tail, gated by `active`.
 * @module dsh-acp-resume/client/turn-blocks
 */

import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { DetailMarkdown } from './detail-markdown.tsx'
import {
  CodeBlock,
  DEFAULT_DIFF_MAX_LINES,
  DEFAULT_TERMINAL_MAX_LINES,
  DiffBlock,
  DisclosureRow,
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
import type { PanelCopyKey, PanelTranslate } from './locales.ts'
import type { ToolBlock, ToolContent, ToolKindName, ToolStatus, TurnBlock, TurnContentBlock } from '../turn-events.ts'
import type { LoggedContentBlock } from '../turn-log.ts'

/** A content item as the viewer receives it: live (binary included) or logged (binary replaced by a reference). */
export type ViewContent = TurnContentBlock | LoggedContentBlock
/** A block as the viewer receives it. */
import { CompactionDivider } from './turn-status.tsx'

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

/**
 * Split a `diff --git a/x b/x` text into one {@link DiffHunk} per file, each with its own old/new text.
 * Codex's whole-turn diff arrives as one such text (D58 Step 5); the official DiffBlock renders hunks.
 * Lines without a `+`/`-`/space prefix (the `diff --git`, `index`, `+++`, `---` headers) are skipped.
 */
export function parseUnifiedDiff(text: string): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let path: string | undefined
  let oldLines: string[] = []
  let newLines: string[] = []
  const flush = (): void => {
    if (path !== undefined && (oldLines.length > 0 || newLines.length > 0)) {
      hunks.push({ path, oldText: oldLines.length === 0 ? null : oldLines.join('\n') + '\n', newText: newLines.join('\n') + (newLines.length > 0 ? '\n' : '') })
    }
    oldLines = []
    newLines = []
  }
  for (const line of text.split('\n')) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
    if (header) { flush(); path = header[2]; continue }
    if (path === undefined || line.startsWith('index ') || line.startsWith('@@') || line.startsWith('+++ ') || line.startsWith('--- ')) continue
    if (line.startsWith('+')) newLines.push(line.slice(1))
    else if (line.startsWith('-')) oldLines.push(line.slice(1))
    else if (line.startsWith(' ')) { oldLines.push(line.slice(1)); newLines.push(line.slice(1)) }
  }
  flush()
  return hunks
}

/** The language of a text resource: its path suffix, else a JSON MIME type. */
function resourceLanguage(uri: string, mimeType: string | undefined): string | undefined {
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

/** `rawInput` / `rawOutput`: objects and arrays in the official JsonTree, anything else as preformatted text. */
function RawValue({ value, labels, t }: { readonly value: unknown; readonly labels: JsonTreeLabels; readonly t: PanelTranslate }): ReactNode {
  if (typeof value === 'object' && value !== null) {
    return <JsonTree data={value} label={t('turnJsonRoot')} labels={labels} collapsedStringLines={3} />
  }
  return <pre style={styles.raw}>{typeof value === 'string' ? value : JSON.stringify(value)}</pre>
}

function Placeholder({ kind, children }: { readonly kind: string; readonly children: ReactNode }): ReactNode {
  return <p style={styles.placeholder} data-placeholder={kind}>{children}</p>
}

/** A content item through the official primitive for its type; a placeholder for what cannot be shown. */
function ContentItem({ block, t }: { readonly block: ViewContent; readonly t: PanelTranslate }): ReactNode {
  const markdown = useMarkdownLabels(t)
  const primitives = usePrimitiveLabels(t)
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
    case 'resource':
      if (block.text === undefined) return <Placeholder kind="resource-blob">{t('turnBinaryResource', { uri: block.uri })}</Placeholder>
      // Codex's whole-turn diff (Step 5) is a unified `diff --git` text: show it as diffs, not as a code fence.
      if (block.mimeType === 'text/x-diff') {
        const hunks = parseUnifiedDiff(block.text)
        if (hunks.length > 0) return <DiffBlock diffs={hunks} labels={primitives.diff} maxLines={DEFAULT_DIFF_MAX_LINES} />
      }
      return (
        <div data-resource={block.uri}>
          <PathLabel path={block.uri.replace(/^file:\/\//, '')} />
          <CodeBlock code={block.text} lang={resourceLanguage(block.uri, block.mimeType)} copyLabel={markdown.code.copyLabel}
            copiedLabel={markdown.code.copiedLabel} toolbarLabels={markdown.code.toolbarLabels} />
        </div>
      )
    case 'resource-ref': return <Placeholder kind="resource-ref">{t('turnResourceUnsaved', { uri: block.uri, size: byteSize(block.size) })}</Placeholder>
    case 'resource_link': return <div data-resource-link=""><PathLabel path={block.uri.replace(/^file:\/\//, '')} /></div>
    default: {
      // A record from a future writer: name the type, render nothing of it.
      const type = String((block as { type?: unknown }).type ?? '').slice(0, 32)
      return <Placeholder kind="unknown">{t('turnUnsupported', { type })}</Placeholder>
    }
  }
}

/** The command an execute call ran, from its `rawInput` (`command` as a string or an argv array). */
function commandOf(block: ViewTool): string {
  const input = block.rawInput
  const command = typeof input === 'object' && input !== null ? Reflect.get(input, 'command') : undefined
  if (typeof command === 'string') return command
  if (Array.isArray(command) && command.every(part => typeof part === 'string')) return command.join(' ')
  return block.title ?? ''
}

/** One item of a tool call's output. */
function ToolContentItem({ item, block, t }: { readonly item: ToolContent<ViewContent>; readonly block: ViewTool; readonly t: PanelTranslate }): ReactNode {
  const labels = usePrimitiveLabels(t)
  switch (item.type) {
    case 'content': return <ContentItem block={item.block} t={t} />
    case 'diff':
      return (
        <>
          {block.truncated === true && <p style={styles.note} data-diff-truncated="">{t('turnDiffTruncated')}</p>}
          <DiffBlock diffs={[{ path: item.path, oldText: item.oldText, newText: item.newText }]} labels={labels.diff} maxLines={DEFAULT_DIFF_MAX_LINES} />
        </>
      )
    case 'terminal':
      // ACP names a client-hosted terminal by id; this viewer hosts none, so only inline output can be shown.
      if (item.output === undefined) return <Placeholder kind="terminal">{t('turnRemoteTerminal', { id: item.terminalId })}</Placeholder>
      return (
        <TerminalBlock command={commandOf(block)} output={item.output} running={block.status === 'pending' || block.status === 'in_progress'}
          runStateDot={false} maxLines={DEFAULT_TERMINAL_MAX_LINES} labels={labels.terminal} />
      )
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
      {block.content?.map((item, index) => <div key={index} data-tool-content={item.type}><ToolContentItem item={item} block={block} t={t} /></div>)}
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
            return <CompactionDivider summary={block.summary} status={block.status} error={block.error} t={t} />
        }
      })}
    </div>
  )
}
