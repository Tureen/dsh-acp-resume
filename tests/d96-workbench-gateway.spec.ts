/**
 * D96 real Gateway authorization & scope isolation tests:
 * Verifies the Host global UI write contract through the real rc.5
 * `@deepseek-ai/dsh-api-gateway` (`TypertGatewayService`) + real `AcpResumePanelService`.
 *
 * Covers both positive and negative paths:
 * 1. Authenticated `owner` peer can start and operate isolated standalone workbench direct chats
 *    (`direct: true, ownerSessionId: undefined`) without selecting or creating any DSH main session.
 * 2. Non-owner peer (e.g. `share-viewer`) is rejected by Gateway `remoteAccess` (`remote-access/denied`)
 *    AND fail-closed by `AcpResumePanelService.requireOwnerPrincipal` (`acp-resume/workbench-forbidden`)
 *    even if a permissive `remoteAccess` policy were present.
 * 3. Direct calls without a Gateway invocation (`ctx.invocation === undefined`) fail closed.
 * 4. `workbench*` methods reject EVERY non-workbench chat for an `owner` peer:
 *    - dispatched chat (`ownerSessionId` present, `direct: undefined`)
 *    - right-sidebar owned direct chat (`ownerSessionId` present, `direct: true`)
 *    - legacy unowned non-direct chat (`ownerSessionId: undefined, direct: undefined`)
 * 5. `workbenchStart` rejects team `role` binding (never fake-binds without an owner).
 * 6. Existing session-scoped endpoints (`start`/`send`/`steer`/`close`/`purge`/settings) preserve
 *    D44 seat enforcement: reject missing seat (`sessionId`), cross-owner / forged `sessionId`,
 *    and session-scoped writes targeting standalone workbench chats.
 *
 * @module dsh-acp-resume/tests/d96-workbench-gateway.spec
 */
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { RemoteError, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { AcpResumePanelService } from '../src/panel.ts'
import type { AcpSessionPool, PooledChatInfo } from '../src/pool.ts'

const OWNER_A = 'session-aaaa1111-1111-4111-8111-111111111111'
const OWNER_B = 'session-bbbb2222-2222-4222-8222-222222222222'

interface FakeChatRecord {
  readonly chatId: string
  readonly ownerSessionId?: string
  readonly direct?: true
  readonly cwd: string
  readonly backend: string
  active: boolean
  inFlight?: { readonly chatId: string; readonly message: string; readonly startedAt: number }
}

function makeFakePool(initial: FakeChatRecord[]) {
  const chats = new Map<string, FakeChatRecord>(initial.map(c => [c.chatId, { ...c }]))
  let seq = 1
  const calls = {
    start: vi.fn(),
    send: vi.fn(),
    steer: vi.fn(),
    close: vi.fn(),
    remove: vi.fn(),
    setChatModel: vi.fn(),
    setChatEffort: vi.fn(),
  }

  const infoOf = (c: FakeChatRecord): PooledChatInfo => ({
    chatId: c.chatId,
    remoteSessionId: `remote-${c.chatId}`,
    cwd: c.cwd,
    active: c.active,
    lastActive: 1_760_000_000_000,
    ...(c.ownerSessionId === undefined ? {} : { ownerSessionId: c.ownerSessionId }),
    backend: c.backend,
    backendDisplay: c.backend,
    backendCount: 2,
    steer: 'supported',
    ...(c.direct === true ? { direct: true as const } : {}),
    ...(c.inFlight === undefined ? {} : { inFlight: c.inFlight }),
  })

  const pool = {
    knows: (id: string) => chats.has(id),
    chatOwner: (id: string) => chats.get(id)?.ownerSessionId,
    isDirect: (id: string) => chats.get(id)?.direct === true,
    groupOfChat: () => undefined,
    chatInfo: (id: string) => {
      const c = chats.get(id)
      return c === undefined ? undefined : infoOf(c)
    },
    listChats: () => [...chats.values()].map(infoOf),
    start: async (cwd: string, _label?: string, options?: { ownerSessionId?: string; backend?: string; direct?: true }) => {
      calls.start(cwd, options)
      const chatId = `chat-wb-${seq++}`
      const rec: FakeChatRecord = {
        chatId,
        cwd,
        backend: options?.backend ?? 'agy',
        active: true,
        ...(options?.ownerSessionId === undefined ? {} : { ownerSessionId: options.ownerSessionId }),
        ...(options?.direct === true ? { direct: true as const } : {}),
      }
      chats.set(chatId, rec)
      return infoOf(rec)
    },
    assertSendable: (id: string) => {
      if (chats.get(id)?.inFlight !== undefined) throw new Error(`chat ${id} already has a prompt in flight`)
    },
    send: async (id: string, message: string) => {
      calls.send(id, message)
      return {
        chatId: id,
        remoteSessionId: `remote-${id}`,
        output: 'ok',
        stopReason: 'completed',
        freshSession: false,
        freshSessionReason: undefined,
        diagnostic: undefined,
      }
    },
    steer: async (id: string, message: string) => {
      calls.steer(id, message)
      return { queued: true, messageId: 'msg-1' }
    },
    close: async (id: string) => {
      calls.close(id)
      const c = chats.get(id)
      if (c) c.active = false
    },
    remove: async (id: string, opts?: { remote?: boolean }) => {
      calls.remove(id, opts)
      chats.delete(id)
      return opts?.remote === true ? { remote: 'deleted' as const } : {}
    },
    chatOptions: (id: string) => ({
      chatId: id,
      backend: chats.get(id)?.backend ?? 'agy',
      modelSelect: 'session' as const,
      currentModel: 'claude-sonnet',
      models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
      efforts: ['low', 'high'],
    }),
    setChatModel: async (id: string, model: string) => { calls.setChatModel(id, model) },
    setChatEffort: async (id: string, effort: string) => { calls.setChatEffort(id, effort) },
    listRoster: () => [],
  } as unknown as AcpSessionPool

  return { pool, chats, calls }
}

function makePeer(principal: Record<string, unknown>): PeerScope {
  return {
    id: `peer-${String(principal.kind)}` as PeerScope['id'],
    ctx: new Context(),
    principal: principal as PeerScope['principal'],
    interactions: 'answer',
    signal: new AbortController().signal,
    dispose: async () => {},
  }
}

async function withGateway(
  initialChats: FakeChatRecord[],
  options: { readonly remoteAccessDecision?: { readonly kind: 'allow' } | { readonly kind: 'deny'; readonly reason: string } } = {},
  run: (env: {
    readonly invoke: (method: string, args: Readonly<Record<string, unknown>>, peer: PeerScope) => Promise<unknown>
    readonly panel: AcpResumePanelService
    readonly calls: ReturnType<typeof makeFakePool>['calls']
    readonly chats: ReturnType<typeof makeFakePool>['chats']
    readonly ownerPeer: PeerScope
    readonly guestPeer: PeerScope
  }) => Promise<void>,
): Promise<void> {
  const host = new Context()
  const { pool, chats, calls } = makeFakePool(initialChats)
  const decision = options.remoteAccessDecision ?? { kind: 'deny' as const, reason: 'no-allow' }

  host.provide('typert', {
    local: { get: () => undefined, hasSeen: () => false },
    lookups: { definitions: () => [], get: () => undefined },
    contexts: { getHost: () => undefined },
    resources: { entries: () => [] },
  } as never)
  host.provide('remoteAccess', {
    decide: () => decision,
    allows: () => decision.kind === 'allow',
  } as never)

  const panel = new AcpResumePanelService(host, pool)
  await host.plugin(Gateway as never)

  const ownerPeer = makePeer({ kind: 'owner' })
  const guestPeer = makePeer({ kind: 'share-viewer', shareId: 'share-1', actor: 'guest-1' })

  const invoke = (method: string, args: Readonly<Record<string, unknown>>, peer: PeerScope) =>
    host.typertGateway.invoke({ namespace: 'acpResume', method, args, peer })

  try {
    await run({ invoke, panel, calls, chats, ownerPeer, guestPeer })
  } finally {
    await host.fiber.dispose()
  }
}

async function expectRemoteCode(promise: Promise<unknown>, code: string): Promise<RemoteError> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(RemoteError)
  expect((caught as RemoteError).code).toBe(code)
  return caught as RemoteError
}

describe('D96 real Gateway authorization & standalone workbench scope isolation', () => {
  it('allows authenticated owner peer to start and operate isolated ownerless direct chats without any DSH main session', async () => {
    await withGateway([], {}, async ({ invoke, calls, chats, ownerPeer }) => {
      // Create standalone workbench chat with NO sessionId and NO main session.
      const started = await invoke('workbenchStart', { options: { backend: 'agy' } }, ownerPeer) as { chatId: string; backend: string }
      expect(started.chatId).toMatch(/^chat-wb-/)
      expect(started.backend).toBe('agy')
      expect(calls.start).toHaveBeenCalledWith(homedir(), { backend: 'agy', direct: true })
      const created = chats.get(started.chatId)!
      expect(created.ownerSessionId).toBeUndefined()
      expect(created.direct).toBe(true)

      // Send, steer, read/change settings, close, and purge all succeed on the standalone workbench chat.
      const sent = await invoke('workbenchSend', { chatId: started.chatId, message: 'hello standalone' }, ownerPeer)
      expect(sent).toEqual({ direct: true })
      expect(calls.send).toHaveBeenCalledWith(started.chatId, 'hello standalone')

      created.inFlight = { chatId: started.chatId, message: 'hello standalone', startedAt: 1_760_000_000_000 }
      const steered = await invoke('workbenchSteer', { chatId: started.chatId, message: 'focus on tests' }, ownerPeer)
      expect(steered).toEqual({ queued: true, messageId: 'msg-1' })
      expect(calls.steer).toHaveBeenCalledWith(started.chatId, 'focus on tests')
      created.inFlight = undefined

      const opts = await invoke('workbenchChatOptions', { chatId: started.chatId }, ownerPeer) as { chatId: string }
      expect(opts.chatId).toBe(started.chatId)
      await invoke('workbenchSetChatModel', { chatId: started.chatId, model: 'claude-sonnet' }, ownerPeer)
      await invoke('workbenchSetChatEffort', { chatId: started.chatId, effort: 'high' }, ownerPeer)
      expect(calls.setChatModel).toHaveBeenCalledWith(started.chatId, 'claude-sonnet')
      expect(calls.setChatEffort).toHaveBeenCalledWith(started.chatId, 'high')

      await invoke('workbenchClose', { chatId: started.chatId }, ownerPeer)
      expect(calls.close).toHaveBeenCalledWith(started.chatId)

      const purged = await invoke('workbenchPurge', { chatId: started.chatId, remote: true }, ownerPeer)
      expect(purged).toEqual({ remote: 'deleted' })
      expect(chats.has(started.chatId)).toBe(false)
    })
  })

  it('rejects team role binding on workbenchStart (never fake-binds without an owner)', async () => {
    await withGateway([], {}, async ({ invoke, calls, ownerPeer }) => {
      await expectRemoteCode(
        invoke('workbenchStart', { options: { role: 'reviewer' } }, ownerPeer),
        'gateway/bad-request',
      )
      expect(calls.start).not.toHaveBeenCalled()
    })
  })

  it('denies non-owner peers at Gateway remoteAccess AND defense-in-depth requireOwnerPrincipal, and rejects direct unauthenticated calls', async () => {
    const wbChat: FakeChatRecord = { chatId: 'chat-wb-existing', cwd: '/tmp', backend: 'agy', active: true, direct: true }

    // 1. Default-deny Gateway remoteAccess rejects non-owner peer before method runs.
    await withGateway([wbChat], { remoteAccessDecision: { kind: 'deny', reason: 'no-allow' } }, async ({ invoke, calls, guestPeer }) => {
      await expectRemoteCode(invoke('workbenchStart', {}, guestPeer), 'remote-access/denied')
      await expectRemoteCode(invoke('workbenchSend', { chatId: wbChat.chatId, message: 'hi' }, guestPeer), 'remote-access/denied')
      await expectRemoteCode(invoke('workbenchClose', { chatId: wbChat.chatId }, guestPeer), 'remote-access/denied')
      await expectRemoteCode(invoke('workbenchPurge', { chatId: wbChat.chatId }, guestPeer), 'remote-access/denied')
      expect(calls.start).not.toHaveBeenCalled()
      expect(calls.send).not.toHaveBeenCalled()
    })

    // 2. Even if a permissive remoteAccess policy allowed non-owner, requireOwnerPrincipal still fails closed.
    await withGateway([wbChat], { remoteAccessDecision: { kind: 'allow' } }, async ({ invoke, panel, calls, guestPeer }) => {
      const startErr = await expectRemoteCode(invoke('workbenchStart', {}, guestPeer), 'acp-resume/workbench-forbidden')
      expect(startErr.details).toMatchObject({ reason: 'owner-required' })
      const sendErr = await expectRemoteCode(invoke('workbenchSend', { chatId: wbChat.chatId, message: 'hi' }, guestPeer), 'acp-resume/workbench-forbidden')
      expect(sendErr.details).toMatchObject({ reason: 'owner-required' })

      // 3. Direct in-process call without Gateway invocation (`ctx.invocation === undefined`) also fails closed.
      const directErr = await expectRemoteCode(panel.workbenchStart(), 'acp-resume/workbench-forbidden')
      expect(directErr.details).toMatchObject({ reason: 'owner-required' })
      expect(calls.start).not.toHaveBeenCalled()
      expect(calls.send).not.toHaveBeenCalled()
    })
  })

  it('rejects workbench* writes on dispatched chats, owned sidebar direct chats, and legacy unowned non-direct chats', async () => {
    const dispatched: FakeChatRecord = {
      chatId: 'chat-dispatched', ownerSessionId: OWNER_A, cwd: '/repo', backend: 'kiro', active: true,
      inFlight: { chatId: 'chat-dispatched', message: 'working', startedAt: 1_760_000_000_000 },
    }
    const ownedDirect: FakeChatRecord = {
      chatId: 'chat-owned-direct', ownerSessionId: OWNER_A, direct: true, cwd: '/repo', backend: 'agy', active: true,
      inFlight: { chatId: 'chat-owned-direct', message: 'chatting', startedAt: 1_760_000_000_000 },
    }
    const legacyUnowned: FakeChatRecord = {
      chatId: 'chat-legacy-unowned', cwd: '/repo', backend: 'kiro', active: true,
    }

    await withGateway([dispatched, ownedDirect, legacyUnowned], {}, async ({ invoke, calls, ownerPeer }) => {
      for (const target of [dispatched, ownedDirect, legacyUnowned]) {
        const sendErr = await expectRemoteCode(
          invoke('workbenchSend', { chatId: target.chatId, message: 'hijack' }, ownerPeer),
          'acp-resume/workbench-forbidden',
        )
        expect(sendErr.details).toMatchObject({ chatId: target.chatId, reason: 'not-workbench-chat' })
        await expectRemoteCode(invoke('workbenchSteer', { chatId: target.chatId, message: 'hijack' }, ownerPeer), 'acp-resume/workbench-forbidden')
        await expectRemoteCode(invoke('workbenchClose', { chatId: target.chatId }, ownerPeer), 'acp-resume/workbench-forbidden')
        await expectRemoteCode(invoke('workbenchPurge', { chatId: target.chatId }, ownerPeer), 'acp-resume/workbench-forbidden')
        await expectRemoteCode(invoke('workbenchChatOptions', { chatId: target.chatId }, ownerPeer), 'acp-resume/workbench-forbidden')
        await expectRemoteCode(invoke('workbenchSetChatModel', { chatId: target.chatId, model: 'm' }, ownerPeer), 'acp-resume/workbench-forbidden')
        await expectRemoteCode(invoke('workbenchSetChatEffort', { chatId: target.chatId, effort: 'high' }, ownerPeer), 'acp-resume/workbench-forbidden')
      }

      // Gateway also rejects forged extra arguments like `sessionId` on workbench endpoints.
      await expectRemoteCode(
        invoke('workbenchSend', { chatId: ownedDirect.chatId, message: 'hijack', sessionId: OWNER_A }, ownerPeer),
        'gateway/arguments-invalid',
      )

      expect(calls.send).not.toHaveBeenCalled()
      expect(calls.steer).not.toHaveBeenCalled()
      expect(calls.close).not.toHaveBeenCalled()
      expect(calls.remove).not.toHaveBeenCalled()
      expect(calls.setChatModel).not.toHaveBeenCalled()
      expect(calls.setChatEffort).not.toHaveBeenCalled()
    })
  })

  it('preserves D44 seat checks on session-scoped endpoints: rejects no-seat, forged/cross-owner, and workbench targets while allowing matching owner', async () => {
    const ownedA: FakeChatRecord = { chatId: 'chat-owner-a', ownerSessionId: OWNER_A, cwd: '/repo', backend: 'kiro', active: true }
    const ownedDirectA: FakeChatRecord = { chatId: 'chat-direct-a', ownerSessionId: OWNER_A, direct: true, cwd: '/repo', backend: 'agy', active: true }
    const workbenchChat: FakeChatRecord = { chatId: 'chat-wb-isolated', direct: true, cwd: '/tmp', backend: 'agy', active: true }

    await withGateway([ownedA, ownedDirectA, workbenchChat], {}, async ({ invoke, calls, ownerPeer }) => {
      // 1. Missing seat (no sessionId / blank sessionId) -> rejected.
      await expectRemoteCode(invoke('send', { chatId: ownedA.chatId, message: 'no seat' }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('send', { chatId: ownedA.chatId, message: 'blank', sessionId: '   ' }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('close', { chatId: ownedA.chatId }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('purge', { chatId: ownedDirectA.chatId }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('start', {}, ownerPeer), 'gateway/bad-request')

      // 2. Cross-owner / forged wrong owner -> rejected on both dispatched and owned-direct chats.
      await expectRemoteCode(invoke('send', { chatId: ownedA.chatId, message: 'cross', sessionId: OWNER_B }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('send', { chatId: ownedDirectA.chatId, message: 'cross', sessionId: OWNER_B }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('close', { chatId: ownedA.chatId, sessionId: OWNER_B }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('purge', { chatId: ownedDirectA.chatId, sessionId: OWNER_B }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('setChatModel', { chatId: ownedA.chatId, model: 'm', sessionId: OWNER_B }, ownerPeer), 'gateway/bad-request')

      // 3. Session-scoped endpoints cannot touch isolated standalone workbench chats either.
      await expectRemoteCode(invoke('send', { chatId: workbenchChat.chatId, message: 'via session', sessionId: OWNER_A }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('close', { chatId: workbenchChat.chatId, sessionId: OWNER_A }, ownerPeer), 'gateway/bad-request')
      await expectRemoteCode(invoke('purge', { chatId: workbenchChat.chatId, sessionId: OWNER_A }, ownerPeer), 'gateway/bad-request')

      expect(calls.send).not.toHaveBeenCalled()
      expect(calls.close).not.toHaveBeenCalled()
      expect(calls.remove).not.toHaveBeenCalled()

      // 4. Positive control: matching seat owner retains full right-sidebar access.
      expect(await invoke('send', { chatId: ownedA.chatId, message: 'legit', sessionId: OWNER_A }, ownerPeer)).toEqual({ direct: true })
      expect(await invoke('send', { chatId: ownedDirectA.chatId, message: 'legit direct', sessionId: OWNER_A }, ownerPeer)).toEqual({ direct: true })
      expect(calls.send).toHaveBeenCalledTimes(2)
    })
  })

  it('validates explicit cwd on workbenchStart (absolute, no .., existing dir with X_OK) and falls back to homedir when omitted (D98)', async () => {
    const base = mkdtempSync(join(tmpdir(), 'd98-wb-cwd-'))
    const validDir = join(base, 'workspace')
    const filePath = join(base, 'not-a-dir.txt')
    const noExecDir = join(base, 'no-exec')
    mkdirSync(validDir)
    writeFileSync(filePath, 'hi')
    mkdirSync(noExecDir)
    chmodSync(noExecDir, 0o644)

    try {
      await withGateway([], {}, async ({ invoke, calls, chats, ownerPeer, guestPeer }) => {
        // 1. Omitted cwd falls back to homedir() and keeps ownerless direct isolation.
        const defaultChat = await invoke('workbenchStart', { options: { backend: 'agy' } }, ownerPeer) as { chatId: string }
        expect(calls.start).toHaveBeenLastCalledWith(homedir(), { backend: 'agy', direct: true })
        expect(chats.get(defaultChat.chatId)?.ownerSessionId).toBeUndefined()

        // 2. Valid absolute directory succeeds and resolves cleanly.
        const pickedChat = await invoke('workbenchStart', { options: { backend: 'kiro', cwd: `${validDir}/` } }, ownerPeer) as { chatId: string }
        expect(calls.start).toHaveBeenLastCalledWith(resolve(validDir), { backend: 'kiro', direct: true })
        expect(chats.get(pickedChat.chatId)?.cwd).toBe(resolve(validDir))
        expect(chats.get(pickedChat.chatId)?.ownerSessionId).toBeUndefined()
        expect(chats.get(pickedChat.chatId)?.direct).toBe(true)

        // 3. Invalid cwd values are all rejected with gateway/bad-request before pool.start runs.
        const beforeInvalid = calls.start.mock.calls.length
        const invalidCwds: unknown[] = [
          'relative/path',
          './workspace',
          `${validDir}/../workspace`,
          join(base, 'does-not-exist'),
          filePath,
          '',
          '   ',
          123,
          `${validDir}\0bad`,
        ]
        // Non-root users also enforce X_OK on 0o644 directories.
        if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
          invalidCwds.push(noExecDir)
        }
        for (const badCwd of invalidCwds) {
          await expectRemoteCode(
            invoke('workbenchStart', { options: { cwd: badCwd } }, ownerPeer),
            'gateway/bad-request',
          )
        }
        expect(calls.start).toHaveBeenCalledTimes(beforeInvalid)

        // 4. Non-owner peer is still denied even with a valid cwd.
        await expectRemoteCode(
          invoke('workbenchStart', { options: { cwd: validDir } }, guestPeer),
          'remote-access/denied',
        )
        expect(calls.start).toHaveBeenCalledTimes(beforeInvalid)
      })
    } finally {
      try { chmodSync(noExecDir, 0o755) } catch {}
      rmSync(base, { recursive: true, force: true })
    }
  })
})
