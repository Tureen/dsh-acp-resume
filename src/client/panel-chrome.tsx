/**
 * Shared visual primitives for the right sidebar (D47): re-exports official
 * `@deepseek-ai/dsh-client-ui-primitives` controls and adds only what the
 * shell does not ship — the four-state 3px left status rail (D30 baseline),
 * the unified 10px card surface (`border-l2` + `--dsw-alias-card-fill`),
 * section heading, reference-stable {@link useMarkdownLabels}, plain-text
 * Markdown preview stripping via {@link extractMarkdownPlainText}, and the
 * hover's short owner id ({@link shortOwner}).
 * @module dsh-acp-resume/client/panel-chrome
 */

import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefCallback } from 'react'
import * as UiPrimitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  extractMarkdownPlainText,
  type MarkdownLabels,
  type MarkdownPlainTextMode,
  type MenuItemButtonProps,
  type MenuSurfaceProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PanelTranslate } from './locales.ts'
import { formatPanelDuration } from './panel-time.ts'

export {
  Button,
  CodeBlock,
  CommandText,
  DEFAULT_DIFF_MAX_LINES,
  DEFAULT_TERMINAL_MAX_LINES,
  DiffBlock,
  DisclosureRow,
  FileTypeIcon,
  IconApiOutlineRegular,
  IconArchiveOutlineRegular,
  IconBrowseOutlineRegular,
  IconEditOutlineRegular,
  IconGlobeOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconThinkOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconEllipsisOutlineRegular,
  IconRefreshOutlineRegular,
  IconSettingsOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconStopFillRegular,
  IconWarningOutlineRegular,
  Input,
  JsonTree,
  MarkdownText,
  Menu,
  Modal,
  PathLabel,
  Pill,
  StateDot,
  Switch,
  Tag,
  TerminalBlock,
  TextShimmer,
  UserMessageBubble,
  extractMarkdownPlainText,
  languageForPath,
  useClipboardCopy,
  type ButtonVariant,
  type CommandTextProps,
  type DiffBlockLabels,
  type DiffHunk,
  type DisclosureRowProps,
  type FileTypeIconProps,
  type ImageLightboxLabels,
  type JsonTreeLabels,
  type MarkdownLabels,
  type MarkdownPlainTextMode,
  type MenuEntry,
  type StateDotState,
  type TagTone,
  type TerminalBlockLabels,
  type UserMessageBubbleProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Shared card surface border token (`0.5px border-l2` aligns with DSH Deliverables/ChangedFiles on `bg-base`; D79). */
export const CARD_BORDER = '0.5px solid var(--dsw-alias-border-l2)'
/** Shared card fill token. */
export const CARD_SURFACE = 'var(--dsw-alias-card-fill)'
/** Shared card corner radius in pixels. */
export const CARD_RADIUS = 10

/** Shared DSH typography token ladder (D76 / D86 / D88 / DESIGN-SYSTEM): zero bare numeric font sizes across client views. */
/** Page / modal heading tier (DSH default 15px, tracks user font-size setting). */
export const FONT_SIZE_HEADING = 'calc(var(--dsh-content-font-size, 14px) + 1px)'
/** Body text tier (DSH default 14px, tracks user font-size setting). */
export const FONT_SIZE_BODY = 'var(--dsh-content-font-size, 14px)'
/** Secondary information tier (DSH default 13px, tracks user font-size setting). */
export const FONT_SIZE_SECONDARY = 'var(--dsh-content-font-size-secondary, 13px)'
/** Intentional small chrome tier (DSH official 12px markdown-small token; DSH defines no tertiary content token). */
export const FONT_SIZE_SMALL = 'var(--dsw-font-markdown-small-font-size, 12px)'
/** Compact micro caption / badge / code tier (11px default, scales with secondary tier; matches turn-blocks diffStat). */
export const FONT_SIZE_MICRO = 'calc(var(--dsh-content-font-size-secondary, 13px) - 2px)'

/** Shared `DisclosureRow` title class giving two-tier contrast against `label-tertiary` collapsed summaries (D86 / D88). */
export const DISCLOSURE_TITLE_CLASS = 'acp-config-title'

export { META_DOT_COMPACT_STYLE, META_DOT_INLINE_STYLE, META_DOT_STYLE, MetaDot } from './meta-dot.tsx'

/** Shared DSH secondary-tier row typography (13px / 24px DisclosureRow axis; D76 / D86 / D88). */
export const SECONDARY_ROW_TEXT_STYLE: CSSProperties = {
  fontSize: FONT_SIZE_SECONDARY,
  lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
}

/** Shared DSH secondary-tier compact inline typography (13px / 20px; aligns with MarkdownText compact; D88). */
export const SECONDARY_INLINE_TEXT_STYLE: CSSProperties = {
  fontSize: FONT_SIZE_SECONDARY,
  lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
}

/** Shared flat borderless ghost text-link style for header/footer navigation links (D86 / D88). */
export const GHOST_LINK_STYLE: CSSProperties = {
  height: 24,
  padding: '0 6px',
  fontSize: FONT_SIZE_SMALL,
  lineHeight: '18px',
  fontWeight: 400,
  color: 'var(--dsw-alias-label-secondary)',
  border: 'none',
  boxShadow: 'none',
  background: 'transparent',
}

/** Safely read an optional export from `@deepseek-ai/dsh-client-ui-primitives` without tripping Vitest's strict mock Proxy. */
function optionalPrimitive<T>(name: string): T | undefined {
  try {
    const val = (UiPrimitives as Record<string, unknown>)[name]
    return typeof val === 'function' ? (val as T) : undefined
  } catch {
    return undefined
  }
}

/**
 * Official `MenuItemButton` from `@deepseek-ai/dsh-client-ui-primitives` (supports `disabledReason`),
 * resolved lazily so older unit-test mocks that omit `MenuItemButton` do not crash on module load.
 */
export function MenuItemButton(props: MenuItemButtonProps): ReactNode {
  const Official = optionalPrimitive<(p: MenuItemButtonProps) => ReactNode>('MenuItemButton')
  if (Official !== undefined) return <Official {...props} />
  const { children, disabled, disabledReason, onSelect } = props
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled === true}
      title={disabled ? disabledReason : undefined}
      aria-description={disabled ? disabledReason : undefined}
      onClick={() => { if (!disabled) onSelect() }}
    >
      {children}
    </button>
  )
}

/**
 * Official `MenuSurface` from `@deepseek-ai/dsh-client-ui-primitives`, resolved lazily so
 * unit-test mocks that omit `MenuSurface` keep working cleanly (D100 UI review #4).
 */
export function MenuSurface(props: MenuSurfaceProps): ReactNode {
  const Official = optionalPrimitive<(p: MenuSurfaceProps) => ReactNode>('MenuSurface')
  if (Official !== undefined) return <Official {...props} />
  const { compact: _compact, phase: _phase, children, style, ...rest } = props
  return (
    <div
      {...rest}
      style={{
        borderRadius: 10,
        border: CARD_BORDER,
        background: 'var(--dsw-alias-bg-layer-1)',
        ...style,
      }}
    >
      {children}
    </div>
  )
}

/**
 * Official `ImageLightbox` from `@deepseek-ai/dsh-client-ui-primitives`, resolved lazily so
 * unit-test mocks that omit `ImageLightbox` still render a clean accessible dialog fallback (1.9.4).
 */
export function ImageLightbox(props: {
  readonly src: string
  readonly alt: string
  readonly labels: { readonly dialog: string; readonly close: string }
  readonly onClose: () => void
}): ReactNode {
  const Official = optionalPrimitive<(p: typeof props) => ReactNode>('ImageLightbox')
  if (Official !== undefined) return <Official {...props} />
  return (
    <div
      role="dialog"
      aria-label={props.labels.dialog}
      data-acp-image-lightbox=""
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.72)',
      }}
      onClick={props.onClose}
    >
      <img
        src={props.src}
        alt={props.alt}
        style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: 8 }}
        onClick={e => { e.stopPropagation() }}
      />
      <button
        type="button"
        aria-label={props.labels.close}
        onClick={props.onClose}
        style={{ position: 'fixed', top: 16, right: 16 }}
      >
        ×
      </button>
    </div>
  )
}

/**
 * Official `IconPlusOutlineRegular` from `@deepseek-ai/dsh-client-ui-primitives`, resolved lazily
 * so unit-test mocks without it do not fail on load (D100 UI review #7).
 */
export function IconPlusOutlineRegular({ size = 14 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconPlusOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return <span aria-hidden="true" style={{ fontSize: size, lineHeight: 1 }}>+</span>
}

/**
 * Official `IconChevronRightOutlineRegular` from `@deepseek-ai/dsh-client-ui-primitives`, resolved lazily
 * so older unit-test mocks without it do not fail on load (D101-D / D101-F).
 */
export function IconChevronRightOutlineRegular({ size = 12 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconChevronRightOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return <span aria-hidden="true" style={{ fontSize: size, lineHeight: 1 }}>▸</span>
}

/**
 * Official `IconCloseOutlineRegular` from `@deepseek-ai/dsh-client-ui-primitives`, resolved lazily
 * so older unit-test mocks without it do not fail on load (D101-F search clear).
 */
export function IconCloseOutlineRegular({ size = 12 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconCloseOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return <span aria-hidden="true" style={{ fontSize: size, lineHeight: 1 }}>×</span>
}

/** Official `IconCopyOutlineRegular` resolved lazily for safe jsdom test mocks (D127). */
export function IconCopyOutlineRegular({ size = 14 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconCopyOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

/** Official `IconCheckOutlineRegular` resolved lazily for copy feedback (D127). */
export function IconCheckOutlineRegular({ size = 14 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconCheckOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

/** Official `IconFullscreenOutlineRegular` resolved lazily for direct "Open full conversation" action (2.1.2). */
export function IconFullscreenOutlineRegular({ size = 14 }: { readonly size?: number }): ReactNode {
  const Official = optionalPrimitive<(p: { readonly size?: number }) => ReactNode>('IconFullscreenOutlineRegular')
  if (Official !== undefined) return <Official size={size} />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  )
}

/** Unified hover-reveal class shared by BOTH User Post footers and Bot Reply footers (D127 + 2.1.2). */
export const CARD_HOVER_FOOTER_CLASS = 'acp-card-hover-reveal'

/** Unified quiet footer style key shared by User Post footers and Bot Reply footers (D127 + 2.1.2). */
export const CARD_HOVER_FOOTER_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  fontSize: FONT_SIZE_MICRO,
  lineHeight: '16px',
  color: 'var(--dsw-alias-label-tertiary)',
  fontVariantNumeric: 'tabular-nums',
}

/** Crisp 24-grid stroke reply-arrow glyph matching DSH iconography (`currentColor`, zero hardcoded colors, D100 Round-3). */
export function ReplyGlyph({ size = 13 }: { readonly size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 14 4 9 9 4" />
      <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
    </svg>
  )
}

/** Props for {@link PanelCard}. */
export interface PanelCardProps extends HTMLAttributes<HTMLDivElement> {
  readonly children?: ReactNode
}

/**
 * Unified sidebar card shell: 10px radius, `0.5px solid var(--dsw-alias-border-l2)`
 * stroke, and `--dsw-alias-card-fill` fill (D79 / D84: status is shown by the leading
 * `StateDot` and tags, never a 3px colored left rail).
 */
export function PanelCard({ style, children, ...rest }: PanelCardProps): ReactNode {
  return (
    <div
      {...rest}
      data-panel-card=""
      style={{
        borderRadius: CARD_RADIUS,
        border: CARD_BORDER,
        background: CARD_SURFACE,
        ...style,
      }}
    >
      {children}
    </div>
  )
}

const sectionHeadingStyles = {
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { margin: 0, fontSize: FONT_SIZE_SMALL, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' },
  aside: { fontSize: FONT_SIZE_MICRO, color: 'var(--dsw-alias-label-tertiary)', flex: 'none' },
} satisfies Record<string, CSSProperties>

/** Unified 12px/600 sidebar section heading with optional right-aligned summary/count. */
export function SectionHeading({ title, aside }: { readonly title: string; readonly aside?: ReactNode }): ReactNode {
  return (
    <div style={sectionHeadingStyles.row}>
      <h3 style={sectionHeadingStyles.title}>{title}</h3>
      {aside === undefined ? null : <span style={sectionHeadingStyles.aside}>{aside}</span>}
    </div>
  )
}

/**
 * Reference-stable {@link MarkdownLabels} memoized on resolved localized strings,
 * so `MarkdownText` keeps its streaming block cache even if the caller's `t`
 * closure changes identity across renders.
 * @param t - panel copy translator.
 */
export function useMarkdownLabels(t: PanelTranslate): MarkdownLabels {
  const copyLabel = t('copyText')
  const copiedLabel = t('copiedText')
  const codeLabel = t('mdCodeFallback')
  const wrapLabel = t('mdCodeWrap')
  const unwrapLabel = t('mdCodeUnwrap')
  const footnotes = t('mdFootnotes')
  return useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel,
      copiedLabel,
      toolbarLabels: { codeLabel, wrapLabel, unwrapLabel },
    },
    footnotes,
  }), [copyLabel, copiedLabel, codeLabel, wrapLabel, unwrapLabel, footnotes])
}

/** Options for {@link cleanPreview} and {@link cleanPreviewResult}. */
export interface CleanPreviewOptions {
  /** Extraction boundary passed to `extractMarkdownPlainText`; defaults to `'all'`. */
  readonly mode?: MarkdownPlainTextMode
  /** Maximum visible non-empty lines; omitted keeps all extracted lines. */
  readonly maxLines?: number
  /** Maximum code points in the returned preview; defaults to 200. */
  readonly maxChars?: number
}

/** Default preview character limit (in Unicode code points). */
export const DEFAULT_PREVIEW_CHARS = 200

/** Bounded LRU cache for {@link cleanPreviewResult} so repeated card/row renders skip re-parsing Markdown (D77). */
const CLEAN_PREVIEW_CACHE_MAX = 512
const CLEAN_PREVIEW_MAX_INPUT = 8192
const cleanPreviewCache = new Map<string, { readonly text: string; readonly clipped: boolean }>()

/** Clear the {@link cleanPreviewResult} cache (tests only). */
export function clearCleanPreviewCache(): void {
  cleanPreviewCache.clear()
}

/**
 * Strip Markdown syntax via official {@link extractMarkdownPlainText}, normalize
 * table tabs and blank lines, and clamp to `maxLines` / `maxChars` code points.
 * Results are memoized in a bounded LRU cache keyed by `(mode, maxLines, maxChars, markdown)`.
 * @param markdown - raw Markdown or plain text.
 * @param options - extraction boundary and truncation limits.
 * @returns normalized plain-text preview and whether truncation occurred.
 */
export function cleanPreviewResult(markdown: string, options: CleanPreviewOptions = {}): { readonly text: string; readonly clipped: boolean } {
  if (markdown.trim() === '') return { text: '', clipped: false }
  const mode = options.mode ?? 'all'
  const maxChars = options.maxChars ?? DEFAULT_PREVIEW_CHARS
  const cacheable = markdown.length <= CLEAN_PREVIEW_MAX_INPUT
  const cacheKey = cacheable ? `${mode}\0${options.maxLines ?? ''}\0${maxChars}\0${markdown}` : ''
  if (cacheable) {
    const hit = cleanPreviewCache.get(cacheKey)
    if (hit !== undefined) {
      cleanPreviewCache.delete(cacheKey)
      cleanPreviewCache.set(cacheKey, hit)
      return hit
    }
  }
  const extracted = extractMarkdownPlainText(markdown, { mode })
  const lines = extracted
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(line => line !== '')
  let result: { readonly text: string; readonly clipped: boolean }
  if (lines.length === 0) {
    result = { text: '', clipped: false }
  } else {
    let clipped = false
    const limitedLines = options.maxLines !== undefined && lines.length > options.maxLines
      ? (clipped = true, lines.slice(0, options.maxLines))
      : lines
    const joined = limitedLines.join('\n')
    const chars = Array.from(joined)
    if (maxChars > 0 && chars.length > maxChars) {
      const cut = chars.slice(0, maxChars).join('').trimEnd()
      result = { text: `${cut}…`, clipped: true }
    } else {
      result = { text: clipped ? `${joined}…` : joined, clipped }
    }
  }
  if (cacheable) {
    if (cleanPreviewCache.size >= CLEAN_PREVIEW_CACHE_MAX) {
      const oldest = cleanPreviewCache.keys().next().value
      if (oldest !== undefined) cleanPreviewCache.delete(oldest)
    }
    cleanPreviewCache.set(cacheKey, result)
  }
  return result
}

/**
 * Plain-text preview string stripped of Markdown syntax and truncated safely by code point.
 * @param markdown - raw Markdown or plain text.
 * @param options - extraction boundary and truncation limits.
 */
export function cleanPreview(markdown: string, options: CleanPreviewOptions = {}): string {
  return cleanPreviewResult(markdown, options).text
}

/** Prefix the DSH host puts on every session id (`session-<uuid>`, or `session-<n>` from an in-memory store). */
const OWNER_PREFIX = 'session-'

/**
 * The opening DSH session's short id for hover text (D20 2026-12-02): the
 * first 8 characters after the `session-` prefix, so `session-4b73dbf3-…`
 * reads `4b73dbf3`. Every host id carries that prefix, so cutting before it
 * would show `session-` for every owner. An id without the prefix is cut as is.
 * @param owner - `PanelChat.ownerSessionId`; absent on chats recorded before owners were kept.
 * @returns the short id, or `undefined` when there is no owner to show.
 */
export function shortOwner(owner: string | undefined): string | undefined {
  if (owner === undefined || owner === '') return undefined
  const rest = owner.startsWith(OWNER_PREFIX) && owner.length > OWNER_PREFIX.length ? owner.slice(OWNER_PREFIX.length) : owner
  return rest.slice(0, 8)
}

/** Scoped class name for compact `MarkdownText variant="body"` rendering inside narrow sidebars. */
export const MARKDOWN_COMPACT_CLASS = 'acp-detail-md'

/** Scoped class name for neutral task-brief prompt rendering (strips heavy grey inline-code pills; 1.2.2). */
export const PROMPT_BRIEF_CLASS = 'acp-prompt-brief'

/** Shared dialog & content shell classes for all workbench Modals (2.1.7: viewport-capped height, scrollable body, pinned footer). */
export const WORKBENCH_MODAL_DIALOG_CLASS = 'acp-workbench-modal'
export const WORKBENCH_MODAL_CONTENT_CLASS = 'acp-workbench-modal-content'

/** Marker attribute on the single document-head `<style>` managed by {@link MarkdownCompactStyle} (D77). */
export const COMPACT_STYLE_ATTR = 'data-acp-compact-style'

const MARKDOWN_COMPACT_CSS = `
.${MARKDOWN_COMPACT_CLASS} > :first-child { margin-top: 0; }
.${MARKDOWN_COMPACT_CLASS} > :last-child { margin-bottom: 0; }
.${MARKDOWN_COMPACT_CLASS} .md-code-block > :has(> [data-code-block-banner]) { position: static; z-index: auto; }
.${PROMPT_BRIEF_CLASS} { font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-primary); white-space: normal; }
.${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} > * { color: var(--dsw-alias-label-primary); }
.${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} p, .${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} ul, .${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} ol { margin: 0.55em 0; }
.${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} h1, .${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} h2, .${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} h3 { font-size: var(--dsh-content-font-size-secondary, 13px); font-weight: 600; margin: 0.75em 0 0.35em; }
.${PROMPT_BRIEF_CLASS} .${MARKDOWN_COMPACT_CLASS} :not(pre) > code, .${PROMPT_BRIEF_CLASS} :not(pre) > code { display: inline !important; background: transparent !important; background-color: transparent !important; border: none !important; padding: 0 !important; border-radius: 0 !important; box-decoration-break: clone; font-family: var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)); font-size: 0.94em !important; color: var(--dsw-alias-label-secondary); }
.acp-tool-row:hover .acp-diff-added, .acp-tool-row[data-open] .acp-diff-added { color: var(--dsw-alias-state-success-primary); }
.acp-tool-row:hover .acp-diff-removed, .acp-tool-row[data-open] .acp-diff-removed { color: var(--dsw-alias-state-error-primary); }
.acp-io-section::-webkit-scrollbar-thumb { border: 2px solid transparent; background-clip: padding-box; border-radius: var(--dsw-radius-sm, 6px); }
.acp-io-section::-webkit-scrollbar-track { margin: 6px 0; }
.acp-terminal-body { --dsl-terminal-font: var(--dsw-font-markdown-code-block-small, 400 12px/18px var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))); --dsl-terminal-line-height: 18px; --dsl-terminal-output-max-height: 224px; --dsl-terminal-gutter: 14px; --dsl-terminal-command-whitespace: pre-wrap; --dsl-terminal-line-whitespace: pre-wrap; margin: 0; border: 0.5px solid var(--dsw-alias-border-l1); }
.acp-config-title { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.acp-room-post .acp-room-post-foot, .acp-room-post .acp-card-hover-reveal, .acp-turn-row .acp-card-hover-reveal, .acp-turn-row .acp-turn-hover-actions { opacity: 0; pointer-events: none; transition: opacity var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, ease); }
.acp-room-post:hover .acp-room-post-foot, .acp-room-post:focus-within .acp-room-post-foot, .acp-room-post .acp-room-post-foot[data-always-visible], .acp-room-post:hover .acp-card-hover-reveal, .acp-room-post:focus-within .acp-card-hover-reveal, .acp-room-post .acp-card-hover-reveal[data-always-visible], .acp-turn-row:hover .acp-card-hover-reveal, .acp-turn-row:focus-within .acp-card-hover-reveal, .acp-turn-row:has([data-menu-open="true"]) .acp-card-hover-reveal, .acp-turn-row .acp-card-hover-reveal[data-always-visible], .acp-turn-row:hover .acp-turn-hover-actions, .acp-turn-row:focus-within .acp-turn-hover-actions, .acp-turn-row:has([data-menu-open="true"]) .acp-turn-hover-actions, .acp-turn-row .acp-turn-hover-actions[data-always-visible] { opacity: 1; pointer-events: auto; }
.acp-room-header-toggle { transition: background-color var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, ease); }
.acp-room-header-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); }
.acp-room-header-toggle:focus-visible { outline: 1.5px solid var(--dsw-alias-state-business-primary); outline-offset: -1px; }
.acp-board-tier-md .acp-detail-md { font-size: var(--dsh-content-font-size-small, 12px); line-height: 18px; }
.acp-board-current-md .acp-detail-md, .acp-board-current-md .acp-detail-md p, .acp-board-current-md .acp-detail-md li { color: var(--dsw-alias-label-primary); }
.acp-task-blocked-surface { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 4%, var(--dsw-alias-card-fill)); }
[data-ds-dark-theme] .acp-task-blocked-surface { background: var(--dsw-alias-card-fill); }
.acp-board-tier-md .acp-detail-md > :first-child { margin-top: 0; }
.acp-board-tier-md .acp-detail-md > :last-child { margin-bottom: 0; }
.acp-board-tier-md .acp-detail-md p { margin: 2px 0; }
.acp-board-tier-md .acp-detail-md h1, .acp-board-tier-md .acp-detail-md h2, .acp-board-tier-md .acp-detail-md h3, .acp-board-tier-md .acp-detail-md h4 { font-size: var(--dsh-content-font-size-small, 12px); line-height: 18px; font-weight: 600; margin: 4px 0 2px; }
.acp-board-tier-md .acp-detail-md ul, .acp-board-tier-md .acp-detail-md ol { margin: 2px 0; padding-left: 16px; }
.acp-board-tier-md .acp-detail-md pre { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.acp-board-tier-md .acp-detail-md table th, .acp-board-tier-md .acp-detail-md table td { min-width: 56px; padding: 3px 6px; }
.acp-board-tier-md .acp-detail-md [class*="tableScroll"] { max-width: 100%; overscroll-behavior-x: contain; overscroll-behavior-y: auto; }
@media (hover: hover) { .acp-board-tier-md .acp-detail-md [class*="tableScroll"] { overflow-x: hidden !important; padding-bottom: var(--dsh-scrollbar-width, 5px) !important; } .acp-board-tier-md .acp-detail-md [class*="tableScroll"]:hover, .acp-board-tier-md .acp-detail-md [class*="tableScroll"]:focus-visible { overflow-x: auto !important; padding-bottom: 0 !important; } }
.acp-board-current-clamped { mask-image: linear-gradient(to bottom, #000 72%, transparent 100%); -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent 100%); }
.acp-rail-elevated-scroll { --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); }
.acp-context-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); }
.acp-overflow-member-btn:hover, .acp-overflow-member-btn:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }
.acp-sidebar-card .acp-card-hover-menu { opacity: 0; transition: opacity var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, ease); }
.acp-sidebar-card:hover .acp-card-hover-menu, .acp-sidebar-card:focus-within .acp-card-hover-menu, .acp-sidebar-card .acp-card-hover-menu[data-menu-open] { opacity: 1; }
.acp-room-process-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.acp-room-activity-link:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.acp-file-preview-modal { width: min(680px, 92vw) !important; max-width: min(680px, 92vw) !important; }
.${WORKBENCH_MODAL_DIALOG_CLASS} { width: min(440px, calc(100vw - 48px)) !important; max-height: min(100%, 85vh, 760px) !important; gap: 12px !important; padding: 0 0 18px !important; }
.${WORKBENCH_MODAL_CONTENT_CLASS} { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.${WORKBENCH_MODAL_CONTENT_CLASS} > :not(:last-child) { flex-shrink: 0; }
.${WORKBENCH_MODAL_CONTENT_CLASS} > :last-child { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding-bottom: 4px; }
.${WORKBENCH_MODAL_DIALOG_CLASS} > :last-child { flex-shrink: 0; padding-top: 12px !important; border-top: 0.5px solid var(--dsw-alias-border-l1); }
.acp-kanban-more-btn { opacity: 0.65; transition: opacity 120ms ease; }
.acp-kanban-more-btn:hover, .acp-kanban-more-btn:focus-visible { opacity: 1; }
@keyframes acp-kanban-settle { from { opacity: 0.35; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
.acp-kanban-settled { animation: acp-kanban-settle 200ms cubic-bezier(0.2, 0.8, 0.2, 1); }
.acp-flow-scroll-rail { scrollbar-width: none; }
.acp-flow-scroll-rail::-webkit-scrollbar { display: none; }
.acp-turn-rail-scroller { scrollbar-width: none; }
.acp-turn-rail-scroller::-webkit-scrollbar { display: none; }
.acp-turn-rail-seg:hover > span, .acp-turn-rail-seg:focus-visible > span { transform: scaleX(1.15); opacity: 1; }
@keyframes acp-turn-locate-flash { 0% { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent); } 100% { background: transparent; } }
.acp-turn-locate-flash { animation: acp-turn-locate-flash 1000ms ease-out; border-radius: 8px; }
@keyframes acp-live-breath { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.acp-live-breath { animation: acp-live-breath 2s ease-in-out infinite; }
@keyframes acp-anchor-count-emphasize { from { scale: 1.25; } }
.acp-running-anchor-count-pop { display: inline-block; animation: acp-anchor-count-emphasize 520ms cubic-bezier(0.3, 1.6, 0.5, 1); }
.acp-running-anchor-glow { position: absolute; inset: 0; overflow: clip; border-radius: inherit; color: var(--dsw-alias-label-secondary); box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3); pointer-events: none; }
.acp-running-anchor-track { --ring: 1px; display: none; box-sizing: border-box; position: absolute; inset: 0; padding: var(--ring); overflow: clip; border-radius: inherit; mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); -webkit-mask: linear-gradient(#000 0 0) content-box xor, linear-gradient(#000 0 0); opacity: 0.4; }
.acp-running-anchor-track[data-active] { display: block; }
.acp-running-anchor-bead-head, .acp-running-anchor-bead-tail { position: absolute; top: 0; left: 0; aspect-ratio: 1; border-radius: 50%; }
.acp-running-anchor-bead-head { background: currentColor; }
.acp-running-anchor-bead-tail { background: radial-gradient(closest-side, currentColor 0%, transparent 100%); }
.acp-running-anchor-row { background: transparent; transition: background 120ms ease; }
.acp-running-anchor-row:hover, .acp-running-anchor-row[data-active="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.acp-running-anchor-more { background: transparent; color: var(--dsw-alias-label-secondary); transition: background 120ms ease, color 120ms ease; }
.acp-running-anchor-more:hover, .acp-running-anchor-more[data-active="true"] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.acp-completed-anchor-dismiss { background: transparent; color: var(--dsw-alias-label-tertiary); transition: background 120ms ease, color 120ms ease; }
.acp-completed-anchor-dismiss:hover, .acp-completed-anchor-dismiss:focus-visible { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover)); color: var(--dsw-alias-label-primary); outline: none; }
.acp-completed-anchor-dismiss:focus-visible { box-shadow: inset 0 0 0 1.5px var(--dsw-alias-state-business-primary); }
.acp-completed-anchor-dismiss-all { background: transparent; color: var(--dsw-alias-label-secondary); transition: background 120ms ease, color 120ms ease; }
.acp-completed-anchor-dismiss-all:hover, .acp-completed-anchor-dismiss-all:focus-visible { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); outline: none; }
.acp-completed-anchor-dismiss-all:focus-visible { box-shadow: inset 0 0 0 1.5px var(--dsw-alias-state-business-primary); }
@media (prefers-reduced-motion: reduce) { .acp-kanban-settled, .acp-turn-locate-flash, .acp-live-breath, .acp-running-anchor-count-pop { animation: none !important; } .acp-running-anchor-track[data-active] { display: none; } }
[data-detail-offscreen] svg[data-state="ongoing"] > g, [data-detail-offscreen] svg[data-state="ongoing"] > g > circle, [data-detail-offscreen] [data-shimmer] > [inert] > span, [data-detail-offscreen] [data-shimmer] > [inert] > span > span { animation-play-state: paused !important; }
[data-detail-offscreen] .acp-live-breath { animation: none !important; }
[data-detail-offscreen] .acp-running-anchor-track[data-active] { display: none; }
[data-dot-still] svg[data-state="ongoing"] > g, [data-dot-still] svg[data-state="ongoing"] > g > circle { animation: none !important; }
`

let compactStyleUsers = 0
let compactStyleNode: HTMLStyleElement | undefined

/**
 * Reference-counted singleton `<style>` injector in `document.head` (D77):
 * multiple mounted sidebar/detail/monitor views share one stylesheet instead of
 * duplicating `<style>` blocks on every tab. Carries `.acp-detail-md`,
 * `.acp-prompt-brief`, targeted `[data-detail-offscreen]` pause rules (no `*`
 * universal matcher), and `[data-dot-still]` `animation: none` rules (D56).
 */
export function MarkdownCompactStyle(): ReactNode {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    compactStyleUsers += 1
    if (compactStyleNode === undefined || !compactStyleNode.isConnected) {
      const style = document.createElement('style')
      style.setAttribute(COMPACT_STYLE_ATTR, '')
      style.textContent = MARKDOWN_COMPACT_CSS
      document.head.appendChild(style)
      compactStyleNode = style
    }
    return () => {
      compactStyleUsers = Math.max(0, compactStyleUsers - 1)
      if (compactStyleUsers === 0) {
        compactStyleNode?.remove()
        compactStyleNode = undefined
      }
    }
  }, [])
  return null
}

/**
 * Whether an element intersects its clipping scrollports (D55). No root is
 * passed, so every scrolling ancestor (the panel body included) clips it and
 * one hook serves every list. Starts `true` and stays `true` where
 * `IntersectionObserver` is missing (jsdom). Callers mark the element
 * `data-detail-offscreen` when this or tab visibility is false.
 * @returns a callback ref for the observed element, and the latest intersection state.
 */
export function useInView<T extends Element>(): readonly [RefCallback<T>, boolean] {
  const [node, setNode] = useState<T | null>(null)
  const [inView, setInView] = useState(true)
  useEffect(() => {
    if (node === null || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1)
      if (latest) setInView(latest.isIntersecting)
    })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [node])
  return [setNode, inView]
}

const liveElapsedStyle: CSSProperties = {
  flex: 'none',
  fontSize: FONT_SIZE_SMALL,
  color: 'var(--dsw-alias-label-tertiary)',
  fontVariantNumeric: 'tabular-nums',
}

/**
 * A running turn's elapsed time, ticking once a second while mounted. Mounted
 * only for an in-flight turn or workflow, so no clock runs while idle (D21).
 */
export function LiveElapsed({ startedAt, now, t, label = 'runningFor', style }: {
  readonly startedAt: number
  readonly now: number
  readonly t: PanelTranslate
  /** Copy key taking `{duration}` (`runningFor` by default), or `'bare'` for plain duration matching settled headers (D105). */
  readonly label?: 'runningFor' | 'inFlightFor' | 'bare'
  readonly style?: CSSProperties
}): ReactNode {
  const [drift, setDrift] = useState(0)
  useEffect(() => {
    const base = Date.now()
    setDrift(0)
    const timer = setInterval(() => { setDrift(Date.now() - base) }, 1000)
    return () => { clearInterval(timer) }
  }, [now, startedAt])
  const duration = formatPanelDuration(t, now + drift - startedAt)
  return <span style={style === undefined ? liveElapsedStyle : { ...liveElapsedStyle, ...style }} data-elapsed>{label === 'bare' ? duration : t(label, { duration })}</span>
}
