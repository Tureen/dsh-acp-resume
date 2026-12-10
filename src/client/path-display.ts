/**
 * Pure, zero-dependency path display shortening shared by tool rows, workbench
 * list cards, detail headers, and workspace menu entries (D84/D98).
 * Kept free of `@deepseek-ai/dsh-client-ui-primitives` imports so every test
 * suite can load it regardless of primitive mock coverage.
 * @module dsh-acp-resume/client/path-display
 */

/**
 * Shorten absolute paths for display: strip the active workspace `cwd` prefix
 * to a relative path when given, then abbreviate `/Users/<name>` and
 * `/home/<name>` to `~` (full path stays in native `title`).
 */
export function shortenDisplayPath(text: string, cwd?: string): string {
  let out = text
  if (cwd !== undefined && cwd !== '') {
    const base = cwd.replace(/\/+$/, '')
    if (base !== '' && base !== '/') {
      const prefix = `${base}/`
      if (out.includes(prefix)) out = out.split(prefix).join('')
    }
  }
  return out.replace(/\/(?:Users|home)\/[^/\s"'`]+(?=\/|$)/g, '~')
}
