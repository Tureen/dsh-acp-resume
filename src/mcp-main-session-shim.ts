/**
 * Zero-dependency stateless stdio MCP shim for D99 companion direct chats.
 *
 * Spawned by ACP backends via `McpServerStdio` with `ELECTRON_RUN_AS_NODE=1`;
 * reads `DSH_MAIN_CTX_URL` and `DSH_MAIN_CTX_TOKEN` exclusively from `process.env`
 * (never argv), forwards newline-delimited MCP JSON-RPC requests to the Host
 * loopback bridge, handles EPIPE cleanly, never echoes the token, and exits
 * immediately when `process.stdin` closes so no orphan process lingers.
 *
 * @module dsh-acp-resume/mcp-main-session-shim
 */
import { createInterface } from 'node:readline'

const SAFE_ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const rawTokenEnvName = process.argv[2]
const tokenEnvName = rawTokenEnvName !== undefined && SAFE_ENV_NAME_RE.test(rawTokenEnvName)
  ? rawTokenEnvName
  : 'DSH_MAIN_CTX_TOKEN'
const rawUrlEnvName = process.argv[3]
const urlEnvName = rawUrlEnvName !== undefined && SAFE_ENV_NAME_RE.test(rawUrlEnvName)
  ? rawUrlEnvName
  : 'DSH_MAIN_CTX_URL'

const url = process.env[urlEnvName]
const token = process.env[tokenEnvName]
const DEFAULT_FETCH_TIMEOUT_MS = 10_000
const rawTimeout = Number(process.env['DSH_MAIN_CTX_FETCH_TIMEOUT_MS'])
const fetchTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 50 && rawTimeout <= 60_000
  ? Math.floor(rawTimeout)
  : DEFAULT_FETCH_TIMEOUT_MS

// Handle broken stdout pipe (e.g. parent ACP process killed with SIGKILL) without crashing.
process.stdout.on('error', () => { process.exit(0) })

function writeLine(payload: unknown): void {
  try {
    process.stdout.write(`${JSON.stringify(payload)}\n`)
  } catch {
    process.exit(0)
  }
}

if (!url || !token) {
  process.exit(1)
}

const rl = createInterface({ input: process.stdin })

async function forward(line: string): Promise<void> {
  const trimmed = line.trim()
  if (trimmed === '') return
  let parsed: Record<string, unknown>
  try {
    const candidate: unknown = JSON.parse(trimmed)
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return
    parsed = candidate as Record<string, unknown>
  } catch {
    return
  }
  const id = parsed['id']
  try {
    const res = await fetch(url!, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: trimmed,
      signal: AbortSignal.timeout(fetchTimeoutMs),
    })
    if (res.status === 204 || id === undefined) return
    const text = await res.text()
    if (res.ok && text.trim() !== '') {
      process.stdout.write(`${text.trim()}\n`)
      return
    }
    const code = res.status === 401 ? -32001 : -32000
    const message = res.status === 401
      ? 'unauthorized or revoked context token'
      : `bridge returned HTTP ${res.status}`
    writeLine({ jsonrpc: '2.0', id, error: { code, message } })
  } catch {
    if (id !== undefined) {
      writeLine({ jsonrpc: '2.0', id, error: { code: -32000, message: 'main-session context bridge unavailable' } })
    }
  }
}

let queue: Promise<void> = Promise.resolve()
rl.on('line', (line) => {
  queue = queue.then(() => forward(line))
})

const exitClean = (): void => {
  void queue.finally(() => { process.exit(0) })
}
process.stdin.on('end', exitClean)
process.stdin.on('close', exitClean)
