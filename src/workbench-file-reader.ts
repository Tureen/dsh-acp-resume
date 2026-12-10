/**
 * Read-only bounded UTF-8 file reader for standalone workbench inline file preview (D101-G).
 *
 * Security invariants:
 * - Resolves symlinks (`realpathSync`) on BOTH `workspaceCwd` and `rawPath`.
 * - Fails closed if the resolved target escapes `workspaceCwd`, is not a regular file,
 *   does not exist, or contains NUL bytes (binary).
 * - Caps reads at 256 KiB UTF-8 so a large file cannot stall the host process.
 *
 * @module dsh-acp-resume/workbench-file-reader
 */

import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

/** Maximum UTF-8 bytes returned by {@link readWorkbenchFile} (256 KiB). */
export const WORKBENCH_FILE_PREVIEW_MAX_BYTES = 256 * 1024

export interface WorkbenchFilePreviewResult {
  readonly path: string
  readonly relativePath: string
  readonly content: string
  readonly bytes: number
  readonly truncated: boolean
}

/**
 * Read a workspace-contained UTF-8 text file for read-only workbench preview.
 * @param workspaceCwd - Trusted chat working directory from the pool registry.
 * @param rawPath - Absolute or workspace-relative path (optional `#L..` / `:line` suffix stripped).
 */
export function readWorkbenchFile(workspaceCwd: string, rawPath: string): WorkbenchFilePreviewResult {
  const cleaned = rawPath.trim().replace(/#.*$/, '').replace(/:(\d+)(?::\d+)?$/, '')
  if (cleaned === '') throw new Error('acp-resume: file path must not be empty')
  const candidate = isAbsolute(cleaned) ? resolve(cleaned) : resolve(workspaceCwd, cleaned)
  let realRoot: string
  let realTarget: string
  try {
    realRoot = realpathSync(workspaceCwd)
    realTarget = realpathSync(candidate)
  } catch {
    throw new Error('acp-resume: file not found')
  }
  const rel = relative(realRoot, realTarget)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('acp-resume: file path is outside chat workspace')
  }
  const stat = statSync(realTarget)
  if (!stat.isFile()) {
    throw new Error('acp-resume: target path is not a regular file')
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
      throw new Error('acp-resume: binary files cannot be previewed as text')
    }
  }
  const truncated = stat.size > WORKBENCH_FILE_PREVIEW_MAX_BYTES
  return {
    path: realTarget,
    relativePath: rel.split('\\').join('/'),
    content: slice.toString('utf8'),
    bytes: stat.size,
    truncated,
  }
}
