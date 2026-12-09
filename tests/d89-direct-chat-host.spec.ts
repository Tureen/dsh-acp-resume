/**
 * D89 host tests (方案 C+):
 * - `acpResume/start(sessionId, { backend?, role? })` enforces D44 `requireSessionId`,
 *   resolves workspace cwd, supports backend & unbound role start, keeps `registry.json`
 *   format unchanged (D6), and projects memory-only `direct: true` on `list()` / `turns()`.
 * - `acpResume/send(chatId, message, sessionId, notifyOwner?)`:
 *   - Direct chats default `notifyOwner: false` -> runs `pool.send` directly without
 *     mounting a host background job, works even on blank/cold main sessions (no `jobs`
 *     or `JOB_OWNER_NOT_LIVE`), bridges `permission: ask` when live & fails closed when cold,
 *     and enforces D44 `ownedChat` + D6 single-flight.
 *   - Dispatched chats (D85) default `notifyOwner: true` -> MUST mount host background job
 *     and reject cold main sessions with `acp-resume/owner-not-live`.
 *
 * @module dsh-acp-resume/tests/d89-direct-chat-host.spec
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { JobHandle, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { AcpResumePanelService, type PanelChatDeps } from '../src/panel.js'
import type { ChatJobsFace } from '../src/tools.js'
import type { PermissionRequestResolver } from '../src/permission-request.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const OWNER_A = 'session-aaaa1111-1111-4111-8111-111111111111'
const OWNER_B = 'session-bbbb2222-2222-4222-8222-222222222222'

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const contexts: Context[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSpec(name: string, env: Record<string, string> = {}, permission: 'allow' | 'reject' | 'ask' = 'reject'): BackendSpec {
  return {
    name,
    description: name,
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission,
      env,
      disposeEofGraceMs: 500,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
  }
}

function makePool(
  env: Record<string, string> = {},
  extraBackends?: Readonly<Record<string, BackendSpec>>,
  permission: 'allow' | 'reject' | 'ask' = 'reject',
): { pool: AcpSessionPool; dir: string; registryPath: string } {
  const dir = makeTempDir('d89-pool-')
  const registryPath = join(dir, 'registry.json')
  const defaultSpec = makeSpec('default', env, permission)
  const backends = extraBackends === undefined ? undefined : new Map<string, BackendSpec>(Object.entries(extraBackends))
  const pool = new AcpSessionPool({
    specBase: defaultSpec.specBase,
    ...(backends === undefined ? {} : { backends }),
    registryPath,
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  return { pool, dir, registryPath }
}

interface RecordedJob {
  readonly id: string
  readonly spec: JobSpec
  readonly done: Promise<JobOutcome>
}

function makeJobsRegistry(failWithCode?: string): { jobs: ChatJobsFace; started: RecordedJob[] } {
  const started: RecordedJob[] = []
  let seq = 0
  const jobs: ChatJobsFace = {
    start(spec: JobSpec) {
      if (failWithCode !== undefined) {
        throw Object.assign(new Error(`host error ${failWithCode}`), { code: failWithCode })
      }
      const id = `acp-chat-d89-${++seq}` as ReturnType<ChatJobsFace['start']>
      const handle: JobHandle = { id, append: () => {}, updateProgress: () => {} }
      const hooks = spec.run(handle)
      started.push({ id, spec, done: hooks.done })
      return id
    },
  }
  return { jobs, started }
}

function makeService(
  pool: AcpSessionPool,
  opts: {
    workspaceDirFor?: (sessionId: string) => string | undefined
    rolesEnabled?: () => boolean
    panelChat?: PanelChatDeps
  } = {},
): AcpResumePanelService {
  const ctx = new Context()
  contexts.push(ctx)
  return new AcpResumePanelService(
    ctx,
    pool,
    undefined,
    undefined,
    opts.workspaceDirFor,
    opts.rolesEnabled ?? (() => true),
    undefined,
    opts.panelChat,
  )
}

async function expectRemoteCode(promise: Promise<unknown>, code: string): Promise<RemoteError> {
  try {
    await promise
    throw new Error(`expected RemoteError(${code}), but resolved`)
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(RemoteError)
    const remote = err as RemoteError
    expect(remote.code).toBe(code)
    return remote
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  expect(predicate()).toBe(true)
}

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D89 acpResume/start and direct chat send (C+)', () => {
  it('start enforces D44 requireSessionId and rejects invalid options without opening any chat', async () => {
    const { pool } = makePool({ MOCK_TEXT: 'ok' })
    const panel = makeService(pool)

    await expectRemoteCode(panel.start(undefined), 'gateway/bad-request')
    await expectRemoteCode(panel.start(''), 'gateway/bad-request')
    await expectRemoteCode(panel.start('   '), 'gateway/bad-request')
    await expectRemoteCode(panel.start(OWNER_A, { backend: 'default', role: 'reviewer' }), 'gateway/bad-request')
    await expectRemoteCode(panel.start(OWNER_A, [] as unknown as { backend?: string }), 'gateway/bad-request')
    await expectRemoteCode(panel.start(OWNER_A, { backend: 'missing-backend' }), 'acp-resume/unknown-backend')
    expect(pool.listChats()).toHaveLength(0)
  })

  it('start opens a backend direct chat in the session workspace, projects direct: true in memory only (D6 registry clean), and cleans up on purge', async () => {
    const ws = makeTempDir('d89-ws-')
    const { pool, registryPath } = makePool(
      { MOCK_TEXT: 'from default' },
      { alt: makeSpec('alt', { MOCK_TEXT: 'from alt' }) },
    )
    const panel = makeService(pool, { workspaceDirFor: id => (id === OWNER_A ? ws : undefined) })

    const started = await panel.start(OWNER_A, { backend: 'alt' })
    expect(started.chatId).toMatch(/^chat-/)
    expect(started.backend).toBe('alt')

    const listed = panel.list().find(c => c.chatId === started.chatId)
    expect(listed).toMatchObject({ chatId: started.chatId, ownerSessionId: OWNER_A, cwd: ws, backend: 'alt', direct: true })
    expect(panel.turns(started.chatId, 10).chat.direct).toBe(true)

    // D6 hard boundary: `direct` is memory-only and NEVER written to registry.json.
    const rawRegistry = JSON.parse(readFileSync(registryPath, 'utf8')) as { sessions: Record<string, unknown>[] }
    const savedRow = rawRegistry.sessions.find(s => s.chatId === started.chatId)
    expect(savedRow).toBeDefined()
    expect('direct' in savedRow!).toBe(false)

    await panel.purge(started.chatId, OWNER_A)
    expect(panel.list().find(c => c.chatId === started.chatId)).toBeUndefined()
  })

  it('direct chat send defaults notifyOwner to false: never mounts a job, succeeds on blank/cold main session, and enforces D44 + D6', async () => {
    const holdDir = makeTempDir('d89-hold-')
    const holdFile = join(holdDir, 'hold')
    const { pool } = makePool({ MOCK_TEXT: 'direct answer', MOCK_PROMPT_HOLD: holdFile })
    // Simulate a blank/cold main session where jobs.start WOULD fail with JOB_OWNER_NOT_LIVE if called!
    const { jobs, started: jobsStarted } = makeJobsRegistry('JOB_OWNER_NOT_LIVE')
    const jobsSpy = vi.spyOn(jobs, 'start')
    const panel = makeService(pool, { panelChat: { jobs: () => jobs } })

    const { chatId } = await panel.start(OWNER_A)

    // D44: foreign owner or missing sessionId is still rejected on direct chats.
    await expectRemoteCode(panel.send(chatId, 'hi', OWNER_B), 'gateway/bad-request')
    await expectRemoteCode(panel.send(chatId, 'hi', undefined), 'gateway/bad-request')

    // Send on direct chat (omitting notifyOwner): MUST NOT call jobs.start and MUST succeed on blank main session.
    writeFileSync(holdFile, 'hold')
    const res = await panel.send(chatId, '你好，直接帮我查一下')
      .catch(err => err) // missing sessionId rejected above; pass OWNER_A below
    expect(res).toBeInstanceOf(RemoteError)

    const directRes = await panel.send(chatId, '你好，直接帮我查一下', OWNER_A)
    expect(directRes).toEqual({ direct: true })
    expect(directRes.jobId).toBeUndefined()
    expect(jobsSpy).not.toHaveBeenCalled()
    expect(jobsStarted).toHaveLength(0)

    // D6 single-flight: concurrent send while direct turn is in flight rejects with chat-busy.
    await waitUntil(() => pool.chatInfo(chatId)?.inFlight !== undefined)
    await expectRemoteCode(panel.send(chatId, '并发第二条', OWNER_A), 'acp-resume/chat-busy')

    rmSync(holdFile, { force: true })
    await waitUntil(() => pool.turnEntries(chatId).length === 1)
    expect(pool.turnEntries(chatId)[0]).toMatchObject({
      kind: 'turn',
      message: '你好，直接帮我查一下',
      output: 'direct answer',
      stopReason: 'completed',
    })
    expect(jobsSpy).not.toHaveBeenCalled()
  })

  it('D85 dispatched chat send STILL defaults notifyOwner to true and mounts owner job (mutation guard)', async () => {
    const { pool } = makePool({ MOCK_TEXT: 'dispatched reply' })
    const { jobs, started } = makeJobsRegistry()
    const panel = makeService(pool, { panelChat: { jobs: () => jobs } })

    // Opened via pool.start (tool dispatch path), NOT panel.start -> NOT in directChats.
    const dispatched = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A, label: 'Dispatched' })
    expect(panel.list().find(c => c.chatId === dispatched.chatId)?.direct).toBeUndefined()

    const res = await panel.send(dispatched.chatId, '按 D85 走 job', OWNER_A)
    expect(res.jobId).toMatch(/^acp-chat-d89-/)
    expect(started).toHaveLength(1)
    expect(started[0]!.spec.owner).toBe(OWNER_A)
    await started[0]!.done

    // Cold main session on D85 dispatched chat still refuses honestly with owner-not-live.
    const { jobs: coldJobs } = makeJobsRegistry('JOB_OWNER_NOT_LIVE')
    const coldPanel = makeService(pool, { panelChat: { jobs: () => coldJobs } })
    await expectRemoteCode(coldPanel.send(dispatched.chatId, '冷会话拒绝', OWNER_A), 'acp-resume/owner-not-live')

    // Explicit notifyOwner: false bypasses job even when no jobs service is mounted.
    const directOverride = await coldPanel.send(dispatched.chatId, '显式直聊', OWNER_A, false)
    expect(directOverride).toEqual({ direct: true })
    await waitUntil(() => pool.turnEntries(dispatched.chatId).length === 2)
  })

  it('start with role provisions unbound workspace role as direct chat, while preserving D85 semantics for already-dispatched role', async () => {
    const ws = makeTempDir('d89-role-ws-')
    mkdirSync(join(ws, '.agents'), { recursive: true })
    writeFileSync(join(ws, '.agents', 'acp-team.yml'), 'version: 1\nroles:\n  - name: reviewer\n  - name: coder\n')

    const { pool } = makePool({ MOCK_TEXT: 'role reply' })
    const { jobs, started } = makeJobsRegistry()
    const panel = makeService(pool, {
      workspaceDirFor: id => (id === OWNER_A ? ws : undefined),
      panelChat: { jobs: () => jobs },
    })

    // Unbound role started via panel.start -> direct chat (no job on send).
    const directRole = await panel.start(OWNER_A, { role: 'reviewer' })
    expect(directRole.role).toBe('reviewer')
    expect(panel.list().find(c => c.chatId === directRole.chatId)?.direct).toBe(true)
    const directSend = await panel.send(directRole.chatId, '直接审一下', OWNER_A)
    expect(directSend).toEqual({ direct: true })
    expect(started).toHaveLength(0)
    await waitUntil(() => pool.turnEntries(directRole.chatId).length >= 1)

    // Already-dispatched role opened via pool.sendByRole stays D85 (not converted to direct).
    const dispatchedRole = await pool.sendByRole('coder', '初始派工', { ownerSessionId: OWNER_A, workspaceDir: ws })
    const reopened = await panel.start(OWNER_A, { role: 'coder' })
    expect(reopened.chatId).toBe(dispatchedRole.chatId)
    expect(panel.list().find(c => c.chatId === dispatchedRole.chatId)?.direct).toBeUndefined()
    const dispatchedSend = await panel.send(dispatchedRole.chatId, '继续追问', OWNER_A)
    expect(dispatchedSend.jobId).toBeDefined()
    expect(started).toHaveLength(1)
    await started[0]!.done

    // Session without workspace rejects role start cleanly.
    await expectRemoteCode(panel.start(OWNER_B, { role: 'reviewer' }), 'acp-resume/workspace-required')
  })

  it('direct chat bridges permission: ask on live owner session and fails closed on cold owner session', async () => {
    const { pool } = makePool({ MOCK_PERMISSION: '1', MOCK_TEXT: 'permitted' }, undefined, 'ask')
    let liveResolver: PermissionRequestResolver | undefined = vi.fn(async (req) => {
      const allow = req.options.find(opt => opt.kind === 'allow_once' || opt.kind === 'allow_always')
      return allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : { outcome: { outcome: 'cancelled' } }
    })
    const panel = makeService(pool, {
      panelChat: { permissionResolverFor: owner => (owner === OWNER_A ? liveResolver : undefined) },
    })

    const { chatId } = await panel.start(OWNER_A)

    // Live session: permission resolver bridges ask -> completed.
    await panel.send(chatId, 'run tool while live', OWNER_A)
    await waitUntil(() => pool.turnEntries(chatId).length === 1)
    expect(liveResolver).toHaveBeenCalledTimes(1)
    expect(pool.turnEntries(chatId)[0]).toMatchObject({ kind: 'turn', stopReason: 'completed', output: 'permitted' })

    // Cold session (no live agent resolver): permission: ask fails closed -> aborted.
    liveResolver = undefined
    await panel.send(chatId, 'run tool while cold', OWNER_A)
    await waitUntil(() => pool.turnEntries(chatId).length === 2)
    expect(pool.turnEntries(chatId)[1]).toMatchObject({ kind: 'turn', stopReason: 'aborted' })
  })
})
