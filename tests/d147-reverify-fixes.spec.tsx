// @vitest-environment jsdom
/**
 * D147 · 2.1.6 Kiro Reverify Security & Resource Fixes:
 *
 * Mutations:
 *  1. `restartBackendService` enforces `requireOwnerPrincipal()` — non-owner (`share-viewer`) AND
 *     invocation-less calls fail closed (`acp-resume/workbench-forbidden`) with ZERO spawn / restartService calls;
 *     authenticated `owner` succeeds.
 *  2. `backends()` & `checkBackends()` enforce `requireOwnerPrincipal()` — non-owner / invocation-less calls
 *     cannot read unredacted `serviceHome` paths; authenticated `owner` receives the full runnable `serviceHome`.
 *  3. `BackendReadinessService.restartService()` enforces per-backend single-flight serialization —
 *     3 concurrent calls for the same backend spawn EXACTLY 1 `lingee-cli service restart` child process
 *     (and share the resulting `ready` snapshot), then release the slot for subsequent calls.
 *  4. `GroupRoomLog` trims in batches (hysteresis) instead of running attachment GC on every append past 500;
 *     missing/expired draft attachments (`reason: 'not-found'`) display "请重新附加" guidance.
 *
 * @module dsh-acp-resume/tests/d147-reverify-fixes.spec
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => new Proxy({}, {
  get: (_target, prop) => {
    if (prop === 'then') return undefined
    if (prop === '__esModule') return true
    return () => null
  },
}))

import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import type { BackendStatusService, BackendStatusSnapshot } from '../src/backend-status.ts'
import { GROUP_LOG_MAX_ENTRIES, GroupRoomLog } from '../src/bot-group-store.ts'
import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.ts'
import type { AcpSessionPool } from '../src/pool.ts'
import { mapRoomPostError } from '../src/client/GroupRoomView.tsx'
import { en, zh } from '../src/client/locales.ts'

const req = createRequire(import.meta.url)
const { spawnSubprocess } = (await import(req.resolve('@deepseek-ai/dsh-subprocess-local/src/spawn.ts'))) as {
  spawnSubprocess: (spec: SubprocessSpawnSpec) => SubprocessHandle
}

const temps: string[] = []
function makeTempDir(prefix = 'dsh-d147-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

async function mountPanelWithPrincipal(
  backendStatus: BackendStatusService,
  getPrincipal: () => { readonly kind: string } | undefined,
): Promise<{ readonly dispose: () => Promise<void>; readonly panel: AcpResumePanelService }> {
  const ctx = new Context()
  Object.defineProperty(ctx, 'invocation', {
    get: () => {
      const principal = getPrincipal()
      return principal === undefined ? undefined : { peer: { principal } }
    },
    configurable: true,
  })
  const fakePool = {
    liveBackendReports: () => new Map(),
    listChats: () => [],
    knows: () => false,
  } as unknown as AcpSessionPool
  const fiber = await ctx.plugin({
    name: 'd147-panel-test',
    apply: (c: Context) => {
      new AcpResumePanelService(c, fakePool, undefined, backendStatus)
    },
  })
  return {
    dispose: async () => { await fiber.dispose() },
    panel: ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService,
  }
}

describe('D147 · 2.1.6 Kiro Reverify Fixes', () => {
  it('mutation ①: restartBackendService rejects non-owner & invocation-less calls with ZERO spawn; allows owner', async () => {
    let principal: { readonly kind: string } | undefined = { kind: 'share-viewer' }
    const restartSpy = vi.fn(async (): Promise<BackendStatusSnapshot> => ({
      backends: [{ id: 'lingee-biz', label: '灵基 CLI', configured: true, compatibility: 'supported', readiness: 'ready' }],
      defaultBackend: 'lingee-biz',
      checking: false,
      dispatchEnabled: true,
    }))
    const statusSvc: BackendStatusService = {
      snapshot: () => ({ backends: [], checking: false, dispatchEnabled: false }),
      check: async () => ({ backends: [], checking: false, dispatchEnabled: false }),
      restartService: restartSpy,
    }
    const { dispose, panel } = await mountPanelWithPrincipal(statusSvc, () => principal)

    try {
      // Non-owner peer rejected & ZERO restartService calls
      await expect(panel.restartBackendService('lingee-biz')).rejects.toSatisfy(
        (err: unknown) => err instanceof RemoteError && err.code === 'acp-resume/workbench-forbidden',
      )
      expect(restartSpy).toHaveBeenCalledTimes(0)

      // Missing invocation fails closed & ZERO restartService calls
      principal = undefined
      await expect(panel.restartBackendService('lingee-biz')).rejects.toSatisfy(
        (err: unknown) => err instanceof RemoteError && err.code === 'acp-resume/workbench-forbidden',
      )
      expect(restartSpy).toHaveBeenCalledTimes(0)

      // Authenticated owner succeeds
      principal = { kind: 'owner' }
      const snap = await panel.restartBackendService('lingee-biz')
      expect(restartSpy).toHaveBeenCalledTimes(1)
      expect(restartSpy).toHaveBeenCalledWith('lingee-biz')
      expect(snap.backends[0]?.readiness).toBe('ready')
    } finally {
      await dispose()
    }
  })

  it('mutation ②: backends() & checkBackends() enforce requireOwnerPrincipal and preserve full serviceHome for owner', async () => {
    let principal: { readonly kind: string } | undefined = { kind: 'share-viewer' }
    const snapshotWithHome: BackendStatusSnapshot = {
      backends: [{
        id: 'lingee-biz',
        label: '灵基 CLI (lingee-biz)',
        configured: true,
        compatibility: 'supported',
        readiness: 'unavailable',
        reason: 'service-version-mismatch',
        cliVersion: '0.2.7',
        serviceVersion: '0.2.7-rc.1',
        serviceHome: '/Users/kingdee/.lingee-biz',
        serviceRestartSupported: true,
      }],
      defaultBackend: 'lingee-biz',
      checking: false,
      dispatchEnabled: false,
    }
    const checkSpy = vi.fn(async () => snapshotWithHome)
    const statusSvc: BackendStatusService = {
      snapshot: () => snapshotWithHome,
      check: checkSpy,
    }
    const { dispose, panel } = await mountPanelWithPrincipal(statusSvc, () => principal)

    try {
      // Non-owner cannot read backends() or checkBackends()
      expect(() => panel.backends()).toThrow(RemoteError)
      try { panel.backends() } catch (e) {
        expect((e as RemoteError).code).toBe('acp-resume/workbench-forbidden')
      }
      await expect(panel.checkBackends()).rejects.toSatisfy(
        (err: unknown) => err instanceof RemoteError && err.code === 'acp-resume/workbench-forbidden',
      )
      expect(checkSpy).toHaveBeenCalledTimes(0)

      // Missing invocation fails closed
      principal = undefined
      expect(() => panel.backends()).toThrow(RemoteError)
      await expect(panel.checkBackends()).rejects.toThrow(RemoteError)
      expect(checkSpy).toHaveBeenCalledTimes(0)

      // Authenticated owner receives full runnable serviceHome path
      principal = { kind: 'owner' }
      expect(panel.backends().backends[0]?.serviceHome).toBe('/Users/kingdee/.lingee-biz')
      const checked = await panel.checkBackends()
      expect(checkSpy).toHaveBeenCalledTimes(1)
      expect(checked.backends[0]?.serviceHome).toBe('/Users/kingdee/.lingee-biz')
    } finally {
      await dispose()
    }
  })

  it('mutation ③: 3 concurrent restartService() calls for the same backend spawn EXACTLY 1 process (single-flight)', async () => {
    const dir = makeTempDir('d147-singleflight-')
    const spawnLog = join(dir, 'spawns.log')
    const cliPath = join(dir, 'lingee-cli')
    writeFileSync(cliPath, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('--version')) {
  process.stdout.write('lingee-cli 0.2.7\\n');
  process.exit(0);
}
if (process.argv[2] === 'service' && process.argv[3] === 'restart') {
  fs.appendFileSync(${JSON.stringify(spawnLog)}, Date.now() + '\\n', 'utf8');
  setTimeout(() => { process.stdout.write('restarted\\n'); process.exit(0); }, 250);
  return;
}
process.exit(0);
`, 'utf8')
    chmodSync(cliPath, 0o755)

    const candidate: BackendCandidate = {
      id: 'lingee-biz',
      label: '灵基 CLI (lingee-biz)',
      configuredLabel: '灵基 CLI (lingee-biz)',
      command: cliPath,
      args: ['acp'],
      env: { LINGEE_HOME: '/Users/kingdee/.lingee-biz' },
      kind: 'lingee',
      configured: true,
    }

    const svc = new BackendReadinessService({
      candidates: [candidate],
      host: { resolveExecutable: async () => cliPath, spawn: spawnSubprocess },
      verify: async () => ({ status: 'ready' }),
    })

    try {
      // Fire 3 concurrent restartService calls for the same backend
      const [r1, r2, r3] = await Promise.all([
        svc.restartService('lingee-biz'),
        svc.restartService('lingee-biz'),
        svc.restartService('lingee-biz'),
      ])
      expect(r1.backends[0]?.readiness).toBe('ready')
      expect(r2.backends[0]?.readiness).toBe('ready')
      expect(r3.backends[0]?.readiness).toBe('ready')

      const spawns = readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean)
      expect(spawns).toHaveLength(1)

      // Subsequent sequential call after completion runs a fresh restart
      await svc.restartService('lingee-biz')
      const spawnsAfter = readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean)
      expect(spawnsAfter).toHaveLength(2)
    } finally {
      svc.dispose()
    }
  }, 15_000)

  it('mutation ④: GroupRoomLog trims in batches (GC fires ONCE across 20 appends past 500, not 20 times) and expired-attachment copy guides re-attaching', () => {
    const dir = makeTempDir('d147-gc-batch-')
    const regPath = join(dir, 'registry.json')
    const onTrimmed = vi.fn()
    const log = new GroupRoomLog(regPath, undefined, onTrimmed)

    for (let i = 0; i < GROUP_LOG_MAX_ENTRIES + 20; i += 1) {
      log.append('grp-1', {
        kind: 'post',
        at: 1_000 + i,
        author: 'user',
        text: `message-${i}`,
        mentions: ['chat-1'],
      })
    }

    // Must trim & trigger attachment GC ONCE (batch hysteresis), NOT 20 times (once per message past 500)!
    expect(onTrimmed).toHaveBeenCalledTimes(1)
    const retained = log.read('grp-1')
    expect(retained.length).toBeLessThanOrEqual(GROUP_LOG_MAX_ENTRIES)
    expect(retained.at(-1)?.kind).toBe('post')

    // Expired/missing attachment errors map to clear re-attach guidance in both zh & en
    const tZh = (key: string) => (zh as Record<string, string>)[key] ?? key
    const tEn = (key: string) => (en as Record<string, string>)[key] ?? key
    expect(mapRoomPostError({ code: 'acp-resume/group-image-error', details: { reason: 'not-found' } }, tZh)).toContain('重新附加')
    expect(mapRoomPostError({ code: 'acp-resume/group-file-error', details: { reason: 'not-found' } }, tZh)).toContain('重新附加')
    expect(mapRoomPostError({ code: 'acp-resume/group-image-error', details: { reason: 'not-found' } }, tEn)).toMatch(/attach.*again/i)
    expect(mapRoomPostError({ code: 'acp-resume/group-file-error', details: { reason: 'not-found' } }, tEn)).toMatch(/attach.*again/i)
  })
})
