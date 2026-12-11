/**
 * Read-only bounded UTF-8 file reader for standalone workbench inline file preview (D101-G, 1.9.3 revision).
 *
 * Security invariants:
 * - Scope: user home directory (`os.homedir()`, or explicit `options.homeDir` in tests).
 *   Resolves symlinks (`realpathSync`) on BOTH `homeDir` and the target path; fails closed
 *   if the resolved target escapes `homeDir` (`outside-home`, e.g. `/etc/hosts`, `/Applications`, `/tmp`).
 * - Sensitive path denylist (rejected even inside `homeDir`, including symlink targets, with `sensitive`):
 *   - Directories: `.ssh`, `.gnupg`, `.aws`, `.kube`, `.config/gcloud`
 *   - Files: `.docker/config.json`, `.netrc`, `.npmrc`, `.env*`
 *   - Any filename containing `credentials`, `secret`, `token`, or `id_rsa` (case-insensitive)
 * - Relative paths resolve against the chat's `cwd` first, then fall back to `options.fallbackCwds`
 *   (e.g. the Bot's `defaultCwd`) when not found in `cwd`.
 * - Rejects non-regular files and files containing NUL bytes (`not-text`).
 * - Caps reads at 256 KiB UTF-8 (`truncated: true`) so large text files cannot stall the host process.
 *
 * @module dsh-acp-resume/workbench-file-reader
 */

import { execFile } from 'node:child_process'
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Maximum UTF-8 bytes returned by {@link readWorkbenchFile} (256 KiB). */
export const WORKBENCH_FILE_PREVIEW_MAX_BYTES = 256 * 1024

/** Structured failure reason surfaced to the workbench preview modal (D101-G 1.9.3). */
export type WorkbenchFileErrorCode = 'not-found' | 'outside-home' | 'sensitive' | 'not-text' | 'empty-path'

/** Structured error thrown by {@link readWorkbenchFile}. */
export class WorkbenchFileReadError extends Error {
  readonly code: WorkbenchFileErrorCode
  readonly targetPath?: string

  constructor(code: WorkbenchFileErrorCode, message: string, targetPath?: string) {
    super(message)
    this.name = 'WorkbenchFileReadError'
    this.code = code
    if (targetPath !== undefined) this.targetPath = targetPath
  }
}

export interface WorkbenchFilePreviewResult {
  readonly path: string
  readonly relativePath: string
  readonly content: string
  readonly bytes: number
  readonly truncated: boolean
}

export interface ReadWorkbenchFileOptions {
  /** Override home directory boundary (defaults to `os.homedir()`; primarily for deterministic tests). */
  readonly homeDir?: string
  /** Fallback working directories tried for relative paths when missing under `workspaceCwd` (e.g. Bot `defaultCwd`). */
  readonly fallbackCwds?: readonly string[]
}

const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube'])
const SENSITIVE_EXACT_NAMES = new Set(['.netrc', '.npmrc'])
const SENSITIVE_FILENAME_KEYWORDS = ['credentials', 'secret', 'token', 'id_rsa'] as const

function isWithinDir(realRoot: string, realTarget: string): boolean {
  const rel = relative(realRoot, realTarget)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  return realTarget.startsWith(prefix)
}

/** True when a resolved path inside home matches any sensitive directory, dotfile, or credential filename pattern. */
export function isSensitiveWorkbenchPath(realHome: string, targetPath: string): boolean {
  const rel = relative(realHome, targetPath)
  const segments = rel.split(/[\\/]+/).filter(s => s !== '' && s !== '.')
  const lowerSegments = segments.map(s => s.toLowerCase())

  for (let i = 0; i < lowerSegments.length; i += 1) {
    const seg = lowerSegments[i]!
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true
    if (seg === '.config' && lowerSegments[i + 1] === 'gcloud') return true
    if (seg === '.docker' && lowerSegments[i + 1] === 'config.json') return true
  }

  const base = basename(targetPath).toLowerCase()
  if (SENSITIVE_EXACT_NAMES.has(base)) return true
  if (base.startsWith('.env')) return true
  for (const kw of SENSITIVE_FILENAME_KEYWORDS) {
    if (base.includes(kw)) return true
  }
  return false
}

function expandTilde(cleaned: string, homeDir: string): string {
  if (cleaned === '~') return homeDir
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    return resolve(homeDir, cleaned.slice(2))
  }
  return cleaned
}

function buildCandidates(workspaceCwd: string, rawCleaned: string, homeDir: string, fallbackCwds?: readonly string[]): readonly string[] {
  const expanded = expandTilde(rawCleaned, homeDir)
  const out: string[] = []
  const pushUnique = (p: string): void => {
    const resolved = resolve(p)
    if (!out.includes(resolved)) out.push(resolved)
  }

  if (isAbsolute(expanded)) {
    pushUnique(expanded)
    // If the client already resolved a relative link against `workspaceCwd`, also try the same relative tail under `fallbackCwds`.
    if (fallbackCwds !== undefined && fallbackCwds.length > 0 && workspaceCwd.trim() !== '') {
      const wsResolved = resolve(workspaceCwd)
      const relFromWs = relative(wsResolved, resolve(expanded))
      if (relFromWs !== '' && !relFromWs.startsWith('..') && !isAbsolute(relFromWs)) {
        for (const fb of fallbackCwds) {
          if (fb.trim() !== '') pushUnique(resolve(fb, relFromWs))
        }
      }
    }
  } else {
    if (workspaceCwd.trim() !== '') pushUnique(resolve(workspaceCwd, expanded))
    if (fallbackCwds !== undefined) {
      for (const fb of fallbackCwds) {
        if (fb.trim() !== '') pushUnique(resolve(fb, expanded))
      }
    }
  }
  return out
}

export interface ResolvedWorkbenchPath {
  readonly realTarget: string
  readonly realHome: string
  readonly relativePath: string
}

/** Optional host shell capability for revealing or opening paths (primarily injectable in tests or Electron hosts). */
export interface WorkbenchPathShell {
  readonly showItemInFolder?: (absPath: string) => void | Promise<void>
  readonly openPath?: (absPath: string) => string | void | Promise<string | void>
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { readonly timeout?: number; readonly signal?: AbortSignal; readonly windowsHide?: boolean },
  cb: (error: Error | null) => void,
) => void

export interface OpenHostPathOptions {
  readonly signal?: AbortSignal
  readonly platform?: NodeJS.Platform
  readonly shell?: WorkbenchPathShell
  readonly execFileFn?: ExecFileLike
}

/**
 * Validate and resolve a path within the user's home directory, enforcing the same
 * `realpathSync` + home-containment + sensitive-path denylist used by file preview (D101-G).
 * Unlike {@link readWorkbenchFile}, does not require a regular UTF-8 text file so it can
 * safely authorize `reveal` / `open` actions on binary files, images, and directories.
 */
export function resolveWorkbenchPath(
  workspaceCwd: string,
  rawPath: string,
  options: ReadWorkbenchFileOptions = {},
): ResolvedWorkbenchPath {
  const cleaned = rawPath.trim().replace(/#.*$/, '').replace(/:(\d+)(?::\d+)?$/, '')
  if (cleaned === '') {
    throw new WorkbenchFileReadError('empty-path', 'acp-resume: file path must not be empty')
  }

  const effectiveHome = options.homeDir ?? homedir()
  let realHome: string
  try {
    realHome = realpathSync(effectiveHome)
  } catch {
    throw new WorkbenchFileReadError('outside-home', 'acp-resume: home directory is unavailable', cleaned)
  }

  const candidates = buildCandidates(workspaceCwd, cleaned, realHome, options.fallbackCwds)
  let realTarget: string | undefined
  let lastPermissionError = false
  for (const candidate of candidates) {
    try {
      realTarget = realpathSync(candidate)
      break
    } catch (error: unknown) {
      const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined
      if (code === 'EACCES' || code === 'EPERM') lastPermissionError = true
    }
  }

  if (realTarget === undefined) {
    const primary = candidates[0] ?? cleaned
    if (isWithinDir(realHome, primary) && isSensitiveWorkbenchPath(realHome, primary)) {
      throw new WorkbenchFileReadError('sensitive', 'acp-resume: sensitive file cannot be previewed', cleaned)
    }
    if (lastPermissionError) {
      throw new WorkbenchFileReadError('sensitive', 'acp-resume: file is not readable for preview', cleaned)
    }
    throw new WorkbenchFileReadError('not-found', `acp-resume: file not found: ${cleaned}`, cleaned)
  }

  if (!isWithinDir(realHome, realTarget)) {
    throw new WorkbenchFileReadError('outside-home', 'acp-resume: file path is outside user home directory', realTarget)
  }

  if (isSensitiveWorkbenchPath(realHome, realTarget)) {
    throw new WorkbenchFileReadError('sensitive', 'acp-resume: sensitive file cannot be previewed', realTarget)
  }

  let displayRel: string
  try {
    const realWorkspace = workspaceCwd.trim() !== '' ? realpathSync(workspaceCwd) : undefined
    if (realWorkspace !== undefined && isWithinDir(realWorkspace, realTarget)) {
      displayRel = relative(realWorkspace, realTarget).split('\\').join('/')
    } else {
      displayRel = `~/${relative(realHome, realTarget).split('\\').join('/')}`
    }
  } catch {
    displayRel = `~/${relative(realHome, realTarget).split('\\').join('/')}`
  }

  return { realTarget, realHome, relativePath: displayRel }
}

/**
 * Reveal a validated home-contained path in the OS file manager (`reveal`) or open it with
 * the OS default application (`open`). Uses injected `shell` when provided; otherwise runs
 * shell-free OS commands (`open -R` / `open` on macOS, `explorer.exe` on Windows, `xdg-open`
 * on Linux) matching DSH's own `@deepseek-ai/dsh-native-command`.
 */
export async function openOrRevealHostPath(
  absPath: string,
  action: 'reveal' | 'open',
  options: OpenHostPathOptions = {},
): Promise<void> {
  if (options.signal?.aborted) {
    throw new Error('acp-resume: path open was aborted')
  }
  const { shell } = options
  if (action === 'reveal' && shell?.showItemInFolder !== undefined) {
    await shell.showItemInFolder(absPath)
    return
  }
  if (action === 'open' && shell?.openPath !== undefined) {
    const errText = await shell.openPath(absPath)
    if (typeof errText === 'string' && errText.trim() !== '') {
      throw new Error(errText.trim())
    }
    return
  }

  const platform = options.platform ?? process.platform
  const runExec: ExecFileLike = options.execFileFn ?? ((file, args, opts, cb) => {
    execFile(file, [...args], opts, (error) => { cb(error) })
  })

  const runCommand = (cmd: string, args: readonly string[], acceptExit1 = false): Promise<void> =>
    new Promise<void>((resolvePromise, rejectPromise) => {
      runExec(cmd, args, { timeout: 10_000, signal: options.signal, windowsHide: true }, (error) => {
        if (error === null) {
          resolvePromise()
          return
        }
        if (acceptExit1 && !options.signal?.aborted) {
          const code = Reflect.get(error, 'code')
          if (code === 1) {
            resolvePromise()
            return
          }
        }
        rejectPromise(error)
      })
    })

  if (platform === 'darwin') {
    await runCommand('open', action === 'reveal' ? ['-R', absPath] : [absPath])
    return
  }
  if (platform === 'win32') {
    await runCommand('explorer.exe', action === 'reveal' ? [`/select,${absPath}`] : [absPath], true)
    return
  }
  if (platform === 'linux') {
    await runCommand('xdg-open', [action === 'reveal' ? dirname(absPath) : absPath])
    return
  }
  throw new Error(`acp-resume: native path opener is unsupported on ${platform}`)
}

/**
 * Read a home-directory-contained, non-sensitive UTF-8 text file for read-only workbench preview.
 * @param workspaceCwd - Trusted chat working directory from the pool registry.
 * @param rawPath - Absolute, `~/`, or workspace-relative path (optional `#L..` / `:line` suffix stripped).
 * @param options - Optional home directory override and fallback working directories.
 */
export function readWorkbenchFile(
  workspaceCwd: string,
  rawPath: string,
  options: ReadWorkbenchFileOptions = {},
): WorkbenchFilePreviewResult {
  const { realTarget, relativePath: displayRel } = resolveWorkbenchPath(workspaceCwd, rawPath, options)

  const stat = statSync(realTarget)
  if (!stat.isFile()) {
    throw new WorkbenchFileReadError('not-text', 'acp-resume: target path is not a regular file', realTarget)
  }

  const toRead = Math.min(stat.size, WORKBENCH_FILE_PREVIEW_MAX_BYTES)
  const buf = Buffer.alloc(toRead)
  const fd = openSync(realTarget, 'r')
  let bytesRead = 0
  try {
    if (toRead > 0) bytesRead = readSync(fd, buf, 0, toRead, 0)
  } finally {
    closeSync(fd)
  }

  const slice = buf.subarray(0, bytesRead)
  const probeLen = Math.min(slice.length, 8192)
  for (let i = 0; i < probeLen; i += 1) {
    if (slice[i] === 0) {
      throw new WorkbenchFileReadError('not-text', 'acp-resume: binary files cannot be previewed as text', realTarget)
    }
  }

  const truncated = stat.size > WORKBENCH_FILE_PREVIEW_MAX_BYTES
  return {
    path: realTarget,
    relativePath: displayRel,
    content: slice.toString('utf8'),
    bytes: stat.size,
    truncated,
  }
}
