// D119 Phase 1 — a CONFIGURED custom ACP backend now gets the same `initialize` probe as a built-in one.
// This is the fix for lingee-cli showing up greyed-out in the "new Bot" menu: `backend-readiness.ts` used to
// return `unverified` for every custom backend without ever shaking hands, and the UI disables anything not `ready`.
import { describe, it, expect } from 'vitest'
import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'

const HOST = {
  resolveExecutable: async (command: string) => command,
  spawn: () => {
    // Version probe: answer with a plausible single line; the handshake itself is the injected `verify`.
    return {
      done: Promise.resolve({ exitCode: 0 }),
      terminate() {},
      waitForExit: async () => true,
      collected: { stdout: { readFrom: () => ({ text: 'lingee-cli 0.2.6\n', lossy: false }) } },
    } as never
  },
}

const custom = (over: Partial<BackendCandidate> = {}): BackendCandidate => ({
  id: 'lingee-cli', label: 'Custom ACP', command: '/usr/bin/lingee-cli', args: ['acp'], env: {},
  kind: undefined, protocol: 'acp', configured: true, ...over,
})

type Verify = ConstructorParameters<typeof BackendReadinessService>[0]['verify']

async function check(candidate: BackendCandidate, verify: Verify) {
  const service = new BackendReadinessService({ candidates: [candidate], verify, host: HOST })
  try { return (await service.check()).backends[0]! } finally { service.dispose() }
}

describe('D119 Phase 1 — configured custom ACP backend is probed, not assumed unverified', () => {
  it('handshake ok → ready (selectable), still compatibility:custom, and no stale reason', async () => {
    const row = await check(custom(), async () => ({ status: 'ready' }))
    expect(row).toMatchObject({ id: 'lingee-cli', compatibility: 'custom', readiness: 'ready', version: '0.2.6' })
    expect(row.reason).toBeUndefined()
  })

  it('the handshake title names an unlabeled backend with zero configuration', async () => {
    const row = await check(custom({ label: 'Custom ACP' }), async () => ({ status: 'ready', agentInfo: { title: 'Lingee CLI', version: '0.2.6' } }))
    expect(row.label).toBe('Lingee CLI')
  })

  it('a user-authored label always wins over the handshake title', async () => {
    const row = await check(custom({ label: '灵基（我的）', configuredLabel: '灵基（我的）' }), async () => ({ status: 'ready', agentInfo: { title: 'Lingee CLI' } }))
    expect(row.label).toBe('灵基（我的）')
  })

  it('handshake failure still reports the honest reason and does NOT become ready', async () => {
    const failed = await check(custom(), async () => ({ status: 'handshake-failed' }))
    expect(failed).toMatchObject({ compatibility: 'custom', readiness: 'unavailable', reason: 'handshake-failed' })
    const login = await check(custom(), async () => ({ status: 'login-required' }))
    expect(login).toMatchObject({ readiness: 'needs-login', reason: 'login-required' })
  })

  it('a thrown verify() is contained as handshake-failed (never a crash, never ready)', async () => {
    const row = await check(custom(), async () => { throw new Error('spawn EACCES') })
    expect(row).toMatchObject({ readiness: 'unavailable', reason: 'handshake-failed' })
  })

  it('an AUTO-DISCOVERED custom backend is not probed (no process the user did not ask for) and stays unverified', async () => {
    let verifyCalls = 0
    const row = await check(custom({ configured: false, automatic: true }), async () => { verifyCalls += 1; return { status: 'ready' } })
    expect(verifyCalls).toBe(0)
    expect(row).toMatchObject({ readiness: 'unverified', reason: 'custom-unverified' })
  })

  it('model-required is still reported as needs-configuration before any handshake', async () => {
    const row = await check(custom({ configurationIssue: 'model-required' }), async () => ({ status: 'ready' }))
    expect(row).toMatchObject({ readiness: 'needs-configuration', reason: 'model-required' })
  })
})
