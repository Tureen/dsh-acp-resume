/**
 * D141 · ACP readiness `needs-login` detection via the existing 2.1.1 temporary `session/new` probe:
 * - Mutation ①: Unauthenticated ACP backend declaring `session/delete` (`-32000` / "No login" / "Sign in")
 *   -> `readiness: 'needs-login'`, `reason: 'login-required'` (NOT `ready`), with sanitized `loginCommand` + `loginEnvHint`.
 * - Mutation ②: Authenticated backend -> `readiness: 'ready'` and captures `configOptions`.
 * - Mutation ③: Reuses the single 2.1.1 temp session (`session/new` count === 1, reads `configOptions`, deletes immediately via `session/delete`).
 * - Mutation ⑤: Backend without `session/delete` does NOT open a temp session (`session/new` count === 0) and keeps handshake verdict.
 * - Mutation ⑥: Disk cache (`backend-readiness-cache.json`) caches `needs-login`; after signing in, stays `needs-login` within TTL
 *   without Recheck (0 extra probes on `onlyStale`), and flips to `ready` immediately on Recheck (`refreshCatalog: true`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodeSpawn } from './helpers/node-spawn.ts'
import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import { isBackendSelectableInPicker } from '../src/backend-status.ts'
import { verifyBackend } from '../src/backend-verification.ts'
import type { BackendSpec } from '../src/pool.ts'

const MOCK_SERVER = resolve(process.cwd(), 'tests/mock-acp-server.ts')
const MOCK_ARGS = [MOCK_SERVER]

const LINGEE_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model level',
    category: 'model',
    type: 'select',
    currentValue: 'expert',
    options: [
      { value: 'auto', name: 'Auto' },
      { value: 'expert', name: 'Expert' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thought level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  },
]

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d141-login-'))
  tempDirs.push(dir)
  return dir
}

function makeMockSpec(name: string, env: Record<string, string>): BackendSpec {
  return {
    name,
    protocol: 'acp',
    specBase: {
      command: process.execPath,
      args: MOCK_ARGS,
      env: { ...process.env, ...env },
      permission: 'reject',
      spawn: nodeSpawn,
    },
  }
}

function makeCandidate(overrides: Partial<BackendCandidate> = {}): BackendCandidate {
  return {
    id: 'lingee-prod',
    label: '灵基 CLI (lingee-prod)',
    configuredLabel: '灵基 CLI (lingee-prod)',
    command: 'lingee-cli',
    args: ['acp'],
    env: { LINGEE_HOME: '/Users/alice/.lingee-prod' },
    kind: undefined,
    configured: true,
    effortKind: 'other',
    ...overrides,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D141 · Readiness needs-login detection via existing 2.1.1 temp session/new probe', () => {
  it('mutations ① ② ③: unauthenticated ACP backend -> needs-login with sanitized login hint; authenticated -> ready in exactly 1 session/new + 1 session/delete', async () => {
    const dir = makeTempDir()
    const mcpLog = join(dir, 'mcp.log')
    const deleteLog = join(dir, 'delete.log')

    // Mutation ①a: JSON-RPC -32000 from session/new (exact lingee-cli empty LINGEE_HOME behavior)
    const unauthedSpec = makeMockSpec('lingee-prod', {
      MOCK_AUTH_REQUIRED: '1',
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
    })
    const vUnauthed = await verifyBackend(unauthedSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(vUnauthed).toEqual({ status: 'login-required' })

    // Mutation ①b: Plain "No login" / "Sign in" rejection without -32000 code
    const noLoginTextSpec = makeMockSpec('lingee-text-auth', {
      MOCK_AUTH_REQUIRED: 'no-login-text',
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
    })
    const vNoLoginText = await verifyBackend(noLoginTextSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(vNoLoginText).toEqual({ status: 'login-required' })

    // Through BackendReadinessService: produces `needs-login` + sanitized `loginCommand` + `loginEnvHint`
    const svc1 = new BackendReadinessService({
      candidates: [makeCandidate()],
      host: {
        resolveExecutable: async () => '/usr/local/bin/lingee-cli',
        spawn: (() => { throw new Error('version spawn mocked out') }) as any,
      },
      verify: async (_c, _exe, signal, opts) => verifyBackend(unauthedSpec, signal, undefined, { probeCatalog: opts?.probeCatalog === true }),
    })
    const snap1 = await svc1.check()
    expect(snap1.backends[0]).toMatchObject({
      id: 'lingee-prod',
      readiness: 'needs-login',
      reason: 'login-required',
      loginCommand: 'lingee-cli login',
      loginEnvHint: 'LINGEE_HOME=~/.lingee-prod',
    })
    expect(isBackendSelectableInPicker(snap1.backends[0]!)).toBe(false)
    svc1.dispose()

    // Mutation ② + ③: Authenticated -> ready, captures configOptions, and opens EXACTLY ONE session/new then deletes it.
    const authedSpec = makeMockSpec('lingee-biz', {
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
      MOCK_CAPTURE_MCP_FILE: mcpLog,
      MOCK_DELETE_FILE: deleteLog,
    })
    const vAuthed = await verifyBackend(authedSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(vAuthed.status).toBe('ready')
    if (vAuthed.status === 'ready') {
      expect(vAuthed.choices?.model?.options.map(o => o.value)).toEqual(['auto', 'expert'])
    }
    const newCalls = readFileSync(mcpLog, 'utf8').trim().split('\n').filter(Boolean)
    const deleteCalls = readFileSync(deleteLog, 'utf8').trim().split('\n').filter(Boolean)
    expect(newCalls).toHaveLength(1)
    expect(deleteCalls).toHaveLength(1)
  }, 15_000)

  it('mutation ⑤: backend without session/delete NEVER runs temp session/new and keeps handshake verdict', async () => {
    const dir = makeTempDir()
    const mcpLog = join(dir, 'no-delete-mcp.log')
    const noDeleteUnauthed = makeMockSpec('kiro-no-delete', {
      MOCK_NO_SESSION_DELETE: '1',
      MOCK_AUTH_REQUIRED: '1',
      MOCK_CAPTURE_MCP_FILE: mcpLog,
    })
    const res = await verifyBackend(noDeleteUnauthed, new AbortController().signal, undefined, { probeCatalog: true })
    expect(res.status).toBe('ready')
    expect(existsSync(mcpLog)).toBe(false)
  }, 15_000)

  it('mutation ⑥: disk cache persists needs-login; after signing in, stays needs-login within TTL until Recheck flips it to ready', async () => {
    const dir = makeTempDir()
    const cachePath = join(dir, 'backend-readiness-cache.json')
    const authStateFile = join(dir, 'auth-state.txt')
    writeFileSync(authStateFile, 'signed-out', 'utf8')

    const candidate = makeCandidate()
    let verifyCalls = 0

    const makeService = () => new BackendReadinessService({
      candidates: [candidate],
      cachePath,
      host: {
        resolveExecutable: async () => '/usr/local/bin/lingee-cli',
        spawn: (() => { throw new Error('version spawn mocked out') }) as any,
      },
      verify: async (_c, _exe, signal, opts) => {
        verifyCalls += 1
        const signedOut = readFileSync(authStateFile, 'utf8').trim() === 'signed-out'
        const spec = makeMockSpec('lingee-prod', {
          ...(signedOut ? { MOCK_AUTH_REQUIRED: '1' } : {}),
          MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
        })
        return verifyBackend(spec, signal, undefined, { probeCatalog: opts?.probeCatalog === true })
      },
    })

    const t0 = 2_000_000
    const svc = makeService()
    const s1 = await svc.check({ now: t0 })
    expect(verifyCalls).toBe(1)
    expect(s1.backends[0]?.readiness).toBe('needs-login')
    expect(s1.backends[0]?.reason).toBe('login-required')

    // Confirm needs-login is persisted to disk cache
    const persisted = JSON.parse(readFileSync(cachePath, 'utf8'))
    expect(persisted.entries['lingee-prod']?.readiness).toBe('needs-login')
    expect(persisted.entries['lingee-prod']?.reason).toBe('login-required')

    // User signs in via terminal
    writeFileSync(authStateFile, 'signed-in', 'utf8')

    // Without clicking Recheck (within 10-min TTL): snapshot AND on-demand onlyStale keep cached needs-login (0 extra probes)
    const sWithinTtl = await svc.check({ onlyStale: true, now: t0 + 60_000 })
    expect(verifyCalls).toBe(1)
    expect(sWithinTtl.backends[0]?.readiness).toBe('needs-login')

    // Fresh service boot restores cached needs-login immediately before any probe
    const svcBoot = makeService()
    expect(svcBoot.snapshot().backends[0]).toMatchObject({
      readiness: 'needs-login',
      reason: 'login-required',
      loginCommand: 'lingee-cli login',
      loginEnvHint: 'LINGEE_HOME=~/.lingee-prod',
    })
    svcBoot.dispose()

    // User clicks Recheck (`refreshCatalog: true`) -> probes once and flips to ready!
    const sRecheck = await svc.check({ refreshCatalog: true, now: t0 + 61_000 })
    expect(verifyCalls).toBe(2)
    expect(sRecheck.backends[0]?.readiness).toBe('ready')
    expect(sRecheck.backends[0]?.reason).toBeUndefined()

    const persistedAfter = JSON.parse(readFileSync(cachePath, 'utf8'))
    expect(persistedAfter.entries['lingee-prod']?.readiness).toBe('ready')
    svc.dispose()
  }, 15_000)
})
