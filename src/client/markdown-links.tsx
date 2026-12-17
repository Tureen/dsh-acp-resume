/**
 * D101-G Markdown link & context menu bridge (`AcpMarkdownLinks`) plus read-only
 * workbench file preview modal (`WorkbenchFilePreviewModal`).
 *
 * Security & host boundaries:
 * - Left-clicking a file link is strictly READ-ONLY (preview in workbench or DSH sidebar
 *   preview); "Open with default app" is ONLY exposed in the right-click context menu.
 * - External links allow ONLY `http:` / `https:` schemes and open with `noopener,noreferrer`.
 * - Resolves official `MarkdownDelegateProvider` lazily from `@deepseek-ai/dsh-client-ui-primitives`
 *   so unit-test mocks that omit it degrade gracefully (Lesson 14).
 *
 * @module dsh-acp-resume/client/markdown-links
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import * as UiPrimitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PanelTranslate } from './locales.ts'
import {
  Button,
  CARD_BORDER,
  CodeBlock,
  FONT_SIZE_MICRO,
  FONT_SIZE_SECONDARY,
  FONT_SIZE_SMALL,
  FileTypeIcon,
  MarkdownText,
  MenuSurface,
  MenuItemButton,
  Modal,
  PathLabel,
  Tag,
  languageForPath,
  useClipboardCopy,
  useMarkdownLabels,
} from './panel-chrome.tsx'

export interface WorkbenchReadFileResult {
  readonly path: string
  readonly relativePath: string
  readonly content: string
  readonly bytes: number
  readonly truncated: boolean
}

export type WorkbenchFilePreviewData = WorkbenchReadFileResult

export interface WorkbenchAttachmentPreviewTarget {
  readonly scope: 'group' | 'chat'
  readonly ownerId: string
  readonly file: import('./face.ts').PanelGroupPostFile
}

export interface WorkbenchReadAttachmentResult {
  readonly path: string
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly isBinary: boolean
  readonly content?: string
  readonly truncated?: boolean
  /** Full base64 payload — present only when `forDownload: true` is requested on demand (D155). */
  readonly base64?: string
}

export interface WorkbenchFilePreviewRequest {
  readonly chatId: string
  readonly path: string
  readonly line?: number
  readonly attachment?: WorkbenchAttachmentPreviewTarget
}

export type OpenWorkspacePathFn = (args: {
  readonly path: string
  readonly action: 'reveal' | 'open'
  readonly chatId?: string
}) => Promise<unknown> | unknown

/** Normalize a relative or absolute path against an ACP chat's own `cwd` (browser-safe, zero `node:path`). */
export function resolveChatFilePath(cwd: string, rawPath: string): { readonly absPath: string; readonly line?: number } {
  let clean = rawPath.trim()
  let line: number | undefined
  const hashLine = /#L(\d+)(?:-L?\d+)?$/i.exec(clean)
  if (hashLine !== null) {
    line = Number(hashLine[1])
    clean = clean.slice(0, hashLine.index)
  } else {
    const colonLine = /:(\d+)(?::\d+)?$/.exec(clean)
    if (colonLine !== null) {
      line = Number(colonLine[1])
      clean = clean.slice(0, colonLine.index)
    }
  }
  try {
    clean = decodeURIComponent(clean)
  } catch { /* keep raw */ }

  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(clean)
  const isPosixAbs = clean.startsWith('/')
  const joined = isPosixAbs || isWinAbs
    ? clean
    : `${cwd.replace(/[/\\]+$/, '')}/${clean}`

  const normalized = normalizePosixPath(joined)
  return { absPath: normalized, ...(line !== undefined && Number.isFinite(line) && line > 0 ? { line } : {}) }
}

function normalizePosixPath(input: string): string {
  const posix = input.replaceAll('\\', '/')
  const leadingSlash = posix.startsWith('/')
  const parts: string[] = []
  for (const seg of posix.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!leadingSlash) parts.push('..')
    } else {
      parts.push(seg)
    }
  }
  return `${leadingSlash ? '/' : ''}${parts.join('/')}`
}

function isSafeHttpUrl(href: string): boolean {
  try {
    const parsed = new URL(href)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

interface FloatingContextMenuState {
  readonly x: number
  readonly y: number
  readonly kind: 'file' | 'url'
  readonly path?: string
  readonly line?: number
  readonly url?: string
}

export interface AcpMarkdownLinksProps {
  /** Working directory of the ACP chat whose output is rendered inside `children`. */
  readonly cwd: string
  /** Chat id owning this Markdown block (used for workbench `workbenchReadFile`). */
  readonly chatId?: string
  /** Workbench mode: left-click opens read-only file preview modal. */
  readonly onPreviewFile?: (req: WorkbenchFilePreviewRequest) => void
  /** Workbench mode: optional DSH `remote.session.openWorkspacePath` for Finder reveal / default app. */
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  /** Right-sidebar mode: open file preview resource in the owning session's right sidebar. */
  readonly onOpenSidebarFile?: (absPath: string, line?: number) => void
  /** Right-sidebar mode: DSH native `useContextMenu().getTriggerProps` adapter. */
  readonly sidebarContextMenu?: (target: { readonly kind: 'file'; readonly path: string; readonly line?: number } | { readonly kind: 'url'; readonly url: string }) => Record<string, unknown>
  readonly t: PanelTranslate
  readonly children: ReactNode
}

type OfficialDelegateProvider = (props: {
  readonly openFile?: (path: string, options?: { readonly line?: number }) => void
  readonly openExternalLink?: (href: string) => void
  readonly getTriggerProps?: (target: unknown) => Record<string, unknown>
  readonly renderCode?: (fence: { readonly lang: string; readonly code: string; readonly streaming: boolean; readonly meta?: string }) => ReactNode
  readonly children: ReactNode
}) => ReactNode

type OfficialFenceMathBlock = (props: { readonly code: string }) => ReactNode

function mapOpenPathError(error: unknown, t: PanelTranslate): string {
  if (typeof error === 'object' && error !== null) {
    const details = Reflect.get(error, 'details')
    if (typeof details === 'object' && details !== null) {
      const reason = Reflect.get(details, 'reason')
      if (reason === 'outside-home') return t('linkOpenPathOutsideHome')
      if (reason === 'sensitive') return t('linkOpenPathSensitive')
      if (reason === 'not-found') return t('linkOpenPathNotFound')
    }
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
    if (msg.includes('outside user home') || msg.includes('outside home')) return t('linkOpenPathOutsideHome')
    if (msg.includes('sensitive')) return t('linkOpenPathSensitive')
    if (msg.includes('not found') || msg.includes('enoent')) return t('linkOpenPathNotFound')
  }
  return t('linkOpenPathFailed')
}

const menuOverlayStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 9999,
  minWidth: 168,
}

/**
 * Wraps `MarkdownText` subtrees with DSH `MarkdownDelegateProvider` so local file links
 * (including rewritten `file://` links) and HTTP links become clickable with native/workbench
 * context menus (D101-G).
 */
export function AcpMarkdownLinks({
  cwd,
  chatId,
  onPreviewFile,
  onOpenWorkspacePath,
  onOpenSidebarFile,
  sidebarContextMenu,
  t,
  children,
}: AcpMarkdownLinksProps): ReactNode {
  const [ctxMenu, setCtxMenu] = useState<FloatingContextMenuState | undefined>(undefined)
  const [openPathError, setOpenPathError] = useState<string | undefined>(undefined)
  const mdLabels = useMarkdownLabels(t)

  useEffect(() => {
    if (openPathError === undefined) return
    const timer = window.setTimeout(() => { setOpenPathError(undefined) }, 5000)
    return () => { window.clearTimeout(timer) }
  }, [openPathError])

  useEffect(() => {
    if (ctxMenu === undefined) return
    const close = () => { setCtxMenu(undefined) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(undefined) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
    }
  }, [ctxMenu])

  const invokeOpenPath = useCallback((targetPath: string, action: 'reveal' | 'open') => {
    if (onOpenWorkspacePath === undefined) {
      setOpenPathError(t('linkMenuHostUnsupported'))
      return
    }
    setOpenPathError(undefined)
    Promise.resolve(
      onOpenWorkspacePath({ path: targetPath, action, ...(chatId === undefined ? {} : { chatId }) }),
    ).catch((err: unknown) => {
      setOpenPathError(mapOpenPathError(err, t))
    })
  }, [chatId, onOpenWorkspacePath, t])

  // Preserve the fence's own language tag (e.g. `mermaid`, `flowchart`) on unknown languages
  // instead of collapsing to generic "代码", while keeping DSH's official CodeBlock shell (1.9.4).
  const renderCode = useCallback((fence: { readonly lang: string; readonly code: string; readonly streaming: boolean }) => {
    let MathBlock: OfficialFenceMathBlock | undefined
    if (!fence.streaming && fence.lang === 'math') {
      try {
        const candidate = (UiPrimitives as { readonly FenceMathBlock?: OfficialFenceMathBlock }).FenceMathBlock
        if (typeof candidate === 'function') MathBlock = candidate
      } catch {
        MathBlock = undefined
      }
    }
    if (MathBlock !== undefined) return <MathBlock code={fence.code} />
    const baseToolbar = mdLabels.code.toolbarLabels
    const toolbarLabels = baseToolbar === undefined
      ? undefined
      : { ...baseToolbar, codeLabel: fence.lang || baseToolbar.codeLabel }
    return (
      <CodeBlock
        code={`${fence.code}\n`}
        lang={fence.lang}
        streaming={fence.streaming}
        copyLabel={mdLabels.code.copyLabel}
        copiedLabel={mdLabels.code.copiedLabel}
        toolbarLabels={toolbarLabels}
      />
    )
  }, [mdLabels])

  const openFile = useCallback((rawPath: string, options?: { readonly line?: number }) => {
    const resolved = resolveChatFilePath(cwd, rawPath)
    const line = options?.line ?? resolved.line
    if (onOpenSidebarFile !== undefined) {
      onOpenSidebarFile(resolved.absPath, line)
      return
    }
    if (onPreviewFile !== undefined && chatId !== undefined) {
      onPreviewFile({ chatId, path: resolved.absPath, ...(line === undefined ? {} : { line }) })
    }
  }, [chatId, cwd, onOpenSidebarFile, onPreviewFile])

  const openExternalLink = useCallback((href: string) => {
    if (!isSafeHttpUrl(href)) return
    window.open(href, '_blank', 'noopener,noreferrer')
  }, [])

  const getTriggerProps = useCallback((rawTarget: unknown): Record<string, unknown> => {
    if (rawTarget === null || typeof rawTarget !== 'object') return {}
    const kind = Reflect.get(rawTarget, 'kind')
    if (kind === 'file') {
      const pathVal = Reflect.get(rawTarget, 'path')
      if (typeof pathVal !== 'string' || pathVal.trim() === '') return {}
      const lineVal = Reflect.get(rawTarget, 'line')
      const resolved = resolveChatFilePath(cwd, pathVal)
      const line = typeof lineVal === 'number' ? lineVal : resolved.line
      if (sidebarContextMenu !== undefined) {
        return sidebarContextMenu({ kind: 'file', path: resolved.absPath, ...(line === undefined ? {} : { line }) })
      }
      return {
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault()
          e.stopPropagation()
          setCtxMenu({ x: e.clientX, y: e.clientY, kind: 'file', path: resolved.absPath, ...(line === undefined ? {} : { line }) })
        },
      }
    }
    if (kind === 'url') {
      const urlVal = Reflect.get(rawTarget, 'url')
      if (typeof urlVal !== 'string' || !isSafeHttpUrl(urlVal)) return {}
      if (sidebarContextMenu !== undefined) {
        return sidebarContextMenu({ kind: 'url', url: urlVal })
      }
      return {
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault()
          e.stopPropagation()
          setCtxMenu({ x: e.clientX, y: e.clientY, kind: 'url', url: urlVal })
        },
      }
    }
    return {}
  }, [cwd, sidebarContextMenu])

  const copyText = useCallback((value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => undefined)
  }, [])

  let OfficialProvider: OfficialDelegateProvider | undefined
  try {
    const candidate = (UiPrimitives as { readonly MarkdownDelegateProvider?: OfficialDelegateProvider }).MarkdownDelegateProvider
    if (typeof candidate === 'function') OfficialProvider = candidate
  } catch {
    OfficialProvider = undefined
  }
  const body = OfficialProvider !== undefined ? (
    <OfficialProvider
      openFile={onOpenSidebarFile !== undefined || (onPreviewFile !== undefined && chatId !== undefined) ? openFile : undefined}
      openExternalLink={openExternalLink}
      getTriggerProps={getTriggerProps}
      renderCode={renderCode}
    >
      {children}
    </OfficialProvider>
  ) : children

  const ctxMenuNode = ctxMenu !== undefined ? (
    <div
      style={{ ...menuOverlayStyle, left: Math.min(ctxMenu.x, window.innerWidth - 188), top: Math.min(ctxMenu.y, window.innerHeight - 160) }}
      data-acp-link-context-menu={ctxMenu.kind}
      onPointerDown={e => { e.stopPropagation() }}
    >
      <MenuSurface compact>
        {ctxMenu.kind === 'file' && ctxMenu.path !== undefined ? (
          <>
            {onPreviewFile !== undefined && chatId !== undefined ? (
              <MenuItemButton onSelect={() => {
                const p = ctxMenu.path!
                const l = ctxMenu.line
                setCtxMenu(undefined)
                onPreviewFile({ chatId, path: p, ...(l === undefined ? {} : { line: l }) })
              }}>
                {t('linkMenuPreview')}
              </MenuItemButton>
            ) : null}
            <MenuItemButton
              disabled={onOpenWorkspacePath === undefined}
              disabledReason={onOpenWorkspacePath === undefined ? t('linkMenuHostUnsupported') : undefined}
              onSelect={() => {
                const p = ctxMenu.path!
                setCtxMenu(undefined)
                invokeOpenPath(p, 'reveal')
              }}
            >
              {t('linkMenuReveal')}
            </MenuItemButton>
            <MenuItemButton
              disabled={onOpenWorkspacePath === undefined}
              disabledReason={onOpenWorkspacePath === undefined ? t('linkMenuHostUnsupported') : undefined}
              onSelect={() => {
                const p = ctxMenu.path!
                setCtxMenu(undefined)
                invokeOpenPath(p, 'open')
              }}
            >
              {t('linkMenuOpenDefault')}
            </MenuItemButton>
            <MenuItemButton onSelect={() => {
              const p = ctxMenu.path!
              setCtxMenu(undefined)
              copyText(p)
            }}>
              {t('linkMenuCopyPath')}
            </MenuItemButton>
          </>
        ) : ctxMenu.kind === 'url' && ctxMenu.url !== undefined ? (
          <>
            <MenuItemButton onSelect={() => {
              const u = ctxMenu.url!
              setCtxMenu(undefined)
              openExternalLink(u)
            }}>
              {t('linkMenuOpenBrowser')}
            </MenuItemButton>
            <MenuItemButton onSelect={() => {
              const u = ctxMenu.url!
              setCtxMenu(undefined)
              copyText(u)
            }}>
              {t('linkMenuCopyUrl')}
            </MenuItemButton>
          </>
        ) : null}
      </MenuSurface>
    </div>
  ) : null

  return (
    <>
      {body}
      {openPathError !== undefined ? (
        <p role="alert" style={previewStyles.errorText} data-open-path-error="">
          {openPathError}
        </p>
      ) : null}
      {ctxMenuNode !== null && typeof document !== 'undefined' ? createPortal(ctxMenuNode, document.body) : ctxMenuNode}
    </>
  )
}

const previewStyles = {
  headerMeta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingBottom: 8,
    marginBottom: 8,
    borderBottom: CARD_BORDER,
    minWidth: 0,
  },
  pathWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flex: 1,
    fontSize: FONT_SIZE_SMALL,
    color: 'var(--dsw-alias-label-secondary)',
  },
  actions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    flex: 'none',
  },
  body: {
    maxHeight: '62vh',
    overflowY: 'auto',
    minWidth: 0,
  },
  statusText: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-label-secondary)',
  },
  errorText: {
    margin: 0,
    fontSize: FONT_SIZE_SECONDARY,
    color: 'var(--dsw-alias-state-error-primary)',
  },
  truncNotice: {
    margin: '0 0 8px',
    fontSize: FONT_SIZE_MICRO,
    color: 'var(--dsw-alias-label-tertiary)',
  },
} satisfies Record<string, CSSProperties>

type FilePreviewErrorReason = 'not-found' | 'outside-home' | 'sensitive' | 'not-text' | 'generic'

function parseFilePreviewError(error: unknown, fallbackPath: string): { readonly reason: FilePreviewErrorReason; readonly path: string } {
  if (typeof error === 'object' && error !== null) {
    const details = Reflect.get(error, 'details')
    if (typeof details === 'object' && details !== null) {
      const r = Reflect.get(details, 'reason')
      const p = Reflect.get(details, 'path')
      const resolvedPath = typeof p === 'string' && p.trim() !== '' ? p : fallbackPath
      if (r === 'not-found' || r === 'outside-home' || r === 'sensitive' || r === 'not-text') {
        return { reason: r, path: resolvedPath }
      }
    }
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
    if (msg.includes('outside user home') || msg.includes('outside home')) return { reason: 'outside-home', path: fallbackPath }
    if (msg.includes('sensitive') || msg.includes('not readable for preview')) return { reason: 'sensitive', path: fallbackPath }
    if (msg.includes('not found') || msg.includes('enoent')) return { reason: 'not-found', path: fallbackPath }
    if (msg.includes('binary') || msg.includes('not a regular file')) return { reason: 'not-text', path: fallbackPath }
  }
  return { reason: 'generic', path: fallbackPath }
}

/** Read-only inline file preview Modal for workbench links (D101-G). */
function formatPreviewBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function triggerBase64Download(fileName: string, mimeType: string, base64: string): void {
  try {
    const bin = atob(base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
  } catch { /* ignore in restricted environments */ }
}

export function WorkbenchFilePreviewModal({
  request,
  readFile,
  readAttachment,
  onOpenWorkspacePath,
  onClose,
  t,
}: {
  readonly request: WorkbenchFilePreviewRequest | undefined
  readonly readFile?: (chatId: string, path: string) => Promise<WorkbenchReadFileResult>
  readonly readAttachment?: (
    target: WorkbenchAttachmentPreviewTarget,
    options?: { readonly forDownload?: boolean },
  ) => Promise<WorkbenchReadAttachmentResult>
  readonly onOpenWorkspacePath?: OpenWorkspacePathFn
  readonly onClose: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [state, setState] = useState<
    | { readonly status: 'idle' }
    | { readonly status: 'loading' }
    | { readonly status: 'ready'; readonly file: WorkbenchReadFileResult; readonly download?: { readonly fileName: string; readonly mimeType: string; readonly base64?: string }; readonly binarySize?: number }
    | { readonly status: 'error'; readonly reason: FilePreviewErrorReason; readonly path: string }
  >({ status: 'idle' })

  const [openError, setOpenError] = useState<string | undefined>(undefined)
  const [downloading, setDownloading] = useState(false)

  const copyPath = useClipboardCopy(request?.path ?? '')
  const mdLabels = useMarkdownLabels(t)

  useEffect(() => {
    setOpenError(undefined)
    setDownloading(false)
    if (request === undefined) {
      setState({ status: 'idle' })
      return
    }
    if (request.attachment !== undefined) {
      if (readAttachment === undefined) {
        setState({ status: 'idle' })
        return
      }
      const target = request.attachment
      let alive = true
      setState({ status: 'loading' })
      readAttachment(target, { forDownload: false }).then(
        res => {
          if (!alive) return
          const displayName = target.file.name || res.name
          setState({
            status: 'ready',
            file: {
              path: res.path,
              relativePath: displayName,
              content: res.content ?? '',
              bytes: res.size,
              truncated: res.truncated === true,
            },
            download: {
              fileName: displayName,
              mimeType: target.file.mimeType ?? res.mimeType,
              ...(res.base64 === undefined ? {} : { base64: res.base64 }),
            },
            ...(res.isBinary ? { binarySize: res.size } : {}),
          })
        },
        (err: unknown) => {
          if (!alive) return
          const parsed = parseFilePreviewError(err, target.file.name || request.path)
          setState({ status: 'error', reason: parsed.reason, path: parsed.path })
        },
      )
      return () => { alive = false }
    }
    if (readFile === undefined) {
      setState({ status: 'idle' })
      return
    }
    let alive = true
    setState({ status: 'loading' })
    readFile(request.chatId, request.path).then(
      file => { if (alive) setState({ status: 'ready', file }) },
      (err: unknown) => {
        if (!alive) return
        const parsed = parseFilePreviewError(err, request.path)
        setState({ status: 'error', reason: parsed.reason, path: parsed.path })
      },
    )
    return () => { alive = false }
  }, [readAttachment, readFile, request])

  const filePath = state.status === 'ready' ? state.file.path : (request?.path ?? '')
  const fileName = useMemo(
    () => request?.attachment?.file.name || filePath.split(/[/\\]/).pop() || t('linkPreviewTitle'),
    [filePath, request?.attachment?.file.name, t],
  )
  const isMarkdown = /\.(md|mdx|markdown)$/i.test(fileName)
  const lang = useMemo(() => languageForPath(fileName), [fileName])
  const errorText = state.status !== 'error'
    ? undefined
    : state.reason === 'not-found'
      ? t('linkPreviewErrorNotFound', { path: state.path })
      : state.reason === 'outside-home'
        ? t('linkPreviewErrorOutsideHome')
        : state.reason === 'sensitive'
          ? t('linkPreviewErrorSensitive')
          : state.reason === 'not-text'
            ? t('linkPreviewErrorNotText')
            : t('linkPreviewError')

  return (
    <Modal
      open={request !== undefined}
      onClose={onClose}
      title={fileName}
      closeLabel={t('dismiss')}
      className="acp-file-preview-modal"
      data-workbench-file-preview=""
    >
      <div style={previewStyles.headerMeta}>
        <span style={previewStyles.pathWrap} title={filePath}>
          <FileTypeIcon path={fileName} size={14} />
          <PathLabel path={state.status === 'ready' ? state.file.relativePath : fileName} />
          {request?.line !== undefined ? <Tag tone="neutral">{t('linkPreviewLine', { line: request.line })}</Tag> : null}
        </span>
        <span style={previewStyles.actions}>
          {state.status === 'ready' && state.download !== undefined ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={downloading}
              data-file-preview-download=""
              onClick={() => {
                const dl = state.download!
                if (dl.base64 !== undefined) {
                  triggerBase64Download(dl.fileName, dl.mimeType, dl.base64)
                  return
                }
                if (request?.attachment === undefined || readAttachment === undefined) return
                setOpenError(undefined)
                setDownloading(true)
                readAttachment(request.attachment, { forDownload: true }).then(
                  res => {
                    setDownloading(false)
                    if (res.base64 !== undefined) {
                      triggerBase64Download(dl.fileName, dl.mimeType, res.base64)
                      setState(prev => (prev.status === 'ready' && prev.download !== undefined
                        ? { ...prev, download: { ...prev.download, base64: res.base64 } }
                        : prev))
                    }
                  },
                  (err: unknown) => {
                    setDownloading(false)
                    setOpenError(mapOpenPathError(err, t))
                  },
                )
              }}
            >
              {t('linkPreviewDownload')}
            </Button>
          ) : null}
          {request?.attachment === undefined ? (
            <>
              <Button size="sm" variant="ghost" onClick={copyPath.onCopy}>
                {t(copyPath.copied ? 'linkPreviewCopied' : 'linkPreviewCopyPath')}
              </Button>
              {filePath !== '' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={onOpenWorkspacePath === undefined}
                  title={onOpenWorkspacePath === undefined ? t('linkMenuHostUnsupported') : t('linkPreviewReveal')}
                  data-file-preview-reveal=""
                  onClick={() => {
                    if (onOpenWorkspacePath === undefined) return
                    setOpenError(undefined)
                    Promise.resolve(
                      onOpenWorkspacePath({ path: filePath, action: 'reveal', ...(request?.chatId === undefined ? {} : { chatId: request.chatId }) }),
                    ).catch((err: unknown) => {
                      setOpenError(mapOpenPathError(err, t))
                    })
                  }}
                >
                  {t('linkPreviewReveal')}
                </Button>
              ) : null}
            </>
          ) : null}
        </span>
      </div>
      {openError !== undefined ? (
        <p role="alert" style={{ ...previewStyles.errorText, marginBottom: 8 }} data-file-preview-open-error="">
          {openError}
        </p>
      ) : null}
      <div style={previewStyles.body} data-workbench-file-preview-body="">
        {state.status === 'loading' ? (
          <p style={previewStyles.statusText}>{t('linkPreviewLoading')}</p>
        ) : state.status === 'error' ? (
          <p role="alert" style={previewStyles.errorText} data-file-preview-error={state.reason}>{errorText}</p>
        ) : state.status === 'ready' ? (
          state.binarySize !== undefined ? (
            <p style={previewStyles.statusText} data-file-preview-binary="">
              {t('linkPreviewBinaryAttachment', { size: formatPreviewBytes(state.binarySize) })}
            </p>
          ) : (
            <>
              {state.file.truncated ? <p style={previewStyles.truncNotice}>{t('linkPreviewTruncated')}</p> : null}
              {isMarkdown ? (
                <MarkdownText text={state.file.content} variant="body" omitHtml labels={mdLabels} />
              ) : (
                <CodeBlock code={state.file.content} lang={lang} copyLabel={t('copyText')} copiedLabel={t('copiedText')} />
              )}
            </>
          )
        ) : null}
      </div>
    </Modal>
  )
}
