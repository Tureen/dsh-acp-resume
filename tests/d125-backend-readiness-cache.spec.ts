/**
 * 2.1.1 Cache-first + on-demand backend readiness (ZERO timers / ZERO polling / ZERO retry loops):
 * - Mutation ①: Probe timeout WITH valid cache -> retains cached `ready` + `stale: true` + `checkedAt` (NOT gray).
 * - Mutation ②: Probe timeout WITHOUT cache -> `readiness: 'unverified'`, `reason: 'probe-timeout'`.
 * - Mutation ③: On-demand `check({ onlyStale: true })` probes once and throttles repeat calls within 10s.
 * - Mutation ④: `src/backend-readiness.ts` contains ZERO `setInterval` and ZERO `setTimeout` polling loops.
 * - Mutation ⑤: Disk cache persists across service restarts and serves `ready` immediately on boot.
 * - Mutation ⑥: Cache key includes `command + args + env` — changing `LINGEE_HOME` misses the old cache.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_CACHE_TTL_MS,
  BACKEND_PROBE_THROTTLE_MS,
  BackendReadinessService,
  backendCandidateConfigHash,
  type BackendCandidate,
} from '../src/backend-readiness.ts'

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'dsh-d125-cache-'))
  dirs.push(d)
  return d
}

function makeCandidate(overrides: Partial<BackendCandidate> = {}): BackendCandidate {
  return {
    id: 'lingee-cli',
    label: '灵基 CLI',
    configuredLabel: '灵基 CLI',
    command: '/usr/local/bin/lingee-cli',
    args: ['acp'],
    env: { LINGEE_HOME: '/tmp/lingee/biz' },
    kind: undefined,
    configured: true,
    ...overrides,
  }
}

function makeHost() {
  return {
    resolveExecutable: vi.fn(async (cmd: string) => cmd),
    spawn: vi.fn(() => {
      throw new Error('spawn should not be needed for custom version mock')
    }),
  }
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('2.1.1 Cache-first + on-demand backend readiness', () => {
  it('mutation ④: src/backend-readiness.ts has ZERO setInterval and ZERO setTimeout polling loops', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'backend-readiness.ts'), 'utf8')
    expect(src).not.toMatch(/\bsetInterval\s*\(/)
    expect(src).not.toMatch(/\bsetTimeout\s*\(/)
    expect(BACKEND_CACHE_TTL_MS).toBe(10 * 60_000)
    expect(BACKEND_PROBE_THROTTLE_MS).toBe(10_000)
  })

  it('mutation ⑥: backendCandidateConfigHash changes when args or LINGEE_HOME env changes', () => {
    const base = makeCandidate()
    const sameOrderDiff = makeCandidate({ env: { A: '1', LINGEE_HOME: '/tmp/lingee/biz' } })
    const sameOrderDiff2 = makeCandidate({ env: { LINGEE_HOME: '/tmp/lingee/biz', A: '1' } })
    const diffEnv = makeCandidate({ env: { LINGEE_HOME: '/tmp/lingee/prod' } })
    const diffArgs = makeCandidate({ args: ['acp', '--runtime', 'edge'] })

    expect(backendCandidateConfigHash(sameOrderDiff)).toBe(backendCandidateConfigHash(sameOrderDiff2))
    expect(backendCandidateConfigHash(base)).not.toBe(backendCandidateConfigHash(diffEnv))
    expect(backendCandidateConfigHash(base)).not.toBe(backendCandidateConfigHash(diffArgs))
  })

  it('mutations ① ② ⑤ ⑥: persists ready cache to disk, boots immediately ready, keeps cached ready on timeout (not gray), misses cache when LINGEE_HOME changes, and reports probe-timeout when uncached', async () => {
    const dir = tempDir()
    const cachePath = join(dir, 'backend-readiness-cache.json')
    const candidate = makeCandidate()
    const host = makeHost()

    // First boot: verify succeeds -> ready + cached to disk
    const svc1 = new BackendReadinessService({
      candidates: [candidate],
      host,
      cachePath,
      verify: async () => ({ status: 'ready', agentInfo: { name: 'lingee-cli', title: 'Lingee CLI', version: '0.2.6' } }),
    })
    const snap1 = await svc1.check()
    expect(snap1.backends[0]?.readiness).toBe('ready')
    expect(snap1.backends[0]?.stale).toBeUndefined()
    expect(typeof snap1.backends[0]?.checkedAt).toBe('number')
    const savedCheckedAt = snap1.backends[0]!.checkedAt!
    svc1.dispose()

    // Second boot (Mutation ⑤): fresh service restores cached `ready` IMMEDIATELY before `check()` runs!
    const svc2 = new BackendReadinessService({
      candidates: [candidate],
      host,
      cachePath,
      timeoutMs: 40,
      verify: async (_c, _exe, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    })
    const bootSnap = svc2.snapshot()
    expect(bootSnap.backends[0]?.readiness).toBe('ready')
    expect(bootSnap.backends[0]?.stale).toBe(true)
    expect(bootSnap.backends[0]?.checkedAt).toBe(savedCheckedAt)
    expect(bootSnap.dispatchEnabled).toBe(true)

    // Mutation ①: Startup probe times out -> MUST keep cached `ready` + `stale: true` + `checkedAt` (NOT gray!)
    const afterTimeout = await svc2.check()
    expect(afterTimeout.backends[0]?.readiness).toBe('ready')
    expect(afterTimeout.backends[0]?.stale).toBe(true)
    expect(afterTimeout.backends[0]?.checkedAt).toBe(savedCheckedAt)
    expect(afterTimeout.backends[0]?.reason).toBeUndefined()
    svc2.dispose()

    // Mutation ⑥ + ②: Changing LINGEE_HOME misses cache -> starts unverified and timeout reports `probe-timeout`!
    const prodCandidate = makeCandidate({ env: { LINGEE_HOME: '/tmp/lingee/prod' } })
    const svc3 = new BackendReadinessService({
      candidates: [prodCandidate],
      host,
      cachePath,
      timeoutMs: 40,
      verify: async (_c, _exe, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    })
    expect(svc3.snapshot().backends[0]?.readiness).toBe('unverified')
    const prodTimeout = await svc3.check()
    expect(prodTimeout.backends[0]?.readiness).toBe('unverified')
    expect(prodTimeout.backends[0]?.reason).toBe('probe-timeout')
    svc3.dispose()
  })

  it('mutation ③: on-demand onlyStale check probes unverified/stale rows once and throttles repeat calls within 10s', async () => {
    const candidate = makeCandidate()
    const host = makeHost()
    let calls = 0
    const svc = new BackendReadinessService({
      candidates: [candidate],
      host,
      verify: async () => {
        calls += 1
        return { status: 'handshake-failed' }
      },
    })

    const t0 = 1_000_000
    // Initially `backend-unready` (unverified) -> onlyStale triggers 1 probe
    await svc.check({ onlyStale: true, now: t0 })
    expect(calls).toBe(1)

    // Within 10s -> throttled, 0 additional probes!
    await svc.check({ onlyStale: true, now: t0 + 5_000 })
    expect(calls).toBe(1)

    // After 10s cooldown -> if still stale/timeout/unverified, allowed again; here handshake-failed is definitive non-timeout/non-unverified,
    // so test with a probe-timeout row explicitly:
    let timeoutCalls = 0
    const svcTimeout = new BackendReadinessService({
      candidates: [candidate],
      host,
      timeoutMs: 30,
      verify: async (_c, _exe, signal) => {
        timeoutCalls += 1
        if (timeoutCalls === 1) {
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
        }
        return { status: 'ready' }
      },
    })
    await svcTimeout.check({ onlyStale: true, now: t0 })
    expect(timeoutCalls).toBe(1)
    expect(svcTimeout.snapshot().backends[0]?.reason).toBe('probe-timeout')

    // Reopen dropdown 4s later -> throttled!
    await svcTimeout.check({ onlyStale: true, now: t0 + 4_000 })
    expect(timeoutCalls).toBe(1)

    // Reopen dropdown 11s later -> probes again and recovers to `ready`!
    await svcTimeout.check({ onlyStale: true, now: t0 + 11_000 })
    expect(timeoutCalls).toBe(2)
    expect(svcTimeout.snapshot().backends[0]?.readiness).toBe('ready')
    svc.dispose()
    svcTimeout.dispose()
  })
})
