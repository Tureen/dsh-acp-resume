/**
 * D85 host/pool/log tests:
 * - `acpResume/send` & `acpResume/steer` enforce D44 `ownedChat`, D6 single-flight, D31 safe error mapping
 * - `acpResume/send` mounts an `acp-chat` background job on the owning DSH session (auto-reconnecting released chats)
 *   and prepends `[用户从右侧栏直接发送] 指令：…` to the job output; cold owner (`JOB_OWNER_NOT_LIVE`) is rejected honestly
 * - Both panel `acpResume/steer` and tool `pool.steer` record `steer` blocks in `TurnTimeline` (live stream) and `turns/*.jsonl` (D18 2026-12-08)
 *
 * @module dsh-acp-resume/tests/d85-panel-chat.spec
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { JobHandle, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSessionPool } from '../src/pool.js'
import { AcpResumePanelService, PANEL_SEND_EXCERPT_MAX, formatPanelSendNotice } from '../src/panel.js'
import { STEER_TEXT_MAX, TurnTimeline } from '../src/turn-events.js'
import { TurnLog } from '../src/turn-log.js'
import type { ChatJobsFace } from '../src/tools.js'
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

function makePool(env: Record<string, string> = {}): { pool: AcpSessionPool; dir: string; registryPath: string } {
  const dir = makeTempDir('d85-pool-')
  const registryPath = join(dir, 'registry.json')
  const pool = new AcpSessionPool({
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      env,
      disposeEofGraceMs: 500,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
    registryPath,
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  return { pool, dir, registryPath }
}

interface RecordedJob {
  readonly id: string
  readonly spec: JobSpec
  readonly chunks: string[]
  readonly done: Promise<JobOutcome>
  readonly cancel: (reason?: string) => void
}

function makeJobsRegistry(overrides?: { failWithCode?: string; failWithError?: Error }): { jobs: ChatJobsFace; started: RecordedJob[] } {
  const started: RecordedJob[] = []
  let seq = 0
  const jobs: ChatJobsFace = {
    start(spec: JobSpec) {
      if (overrides?.failWithError) throw overrides.failWithError
      if (overrides?.failWithCode) {
        const err = Object.assign(new Error(`internal host failure ${overrides.failWithCode}`), { code: overrides.failWithCode })
        throw err
      }
      const id = `acp-chat-test${++seq}` as ReturnType<ChatJobsFace['start']>
      const chunks: string[] = []
      const handle: JobHandle = {
        id,
        append: text => { chunks.push(text) },
        updateProgress: () => {},
      }
      const hooks = spec.run(handle)
      started.push({ id, spec, chunks, done: hooks.done, cancel: hooks.cancel })
      return id
    },
  }
  return { jobs, started }
}

function makeService(pool: AcpSessionPool, jobs?: ChatJobsFace): AcpResumePanelService {
  const ctx = new Context()
  contexts.push(ctx)
  return new AcpResumePanelService(
    ctx,
    pool,
    undefined,
    undefined,
    undefined,
    () => true,
    undefined,
    jobs === undefined ? undefined : { jobs: () => jobs },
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

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D85 panel direct send & steer', () => {
  it('formats leading job output notice on a single line truncated at 200 code points', () => {
    expect(formatPanelSendNotice('  第一行\n\n  第二行  ')).toBe('[用户从右侧栏直接发送] 指令：第一行 第二行\n')
    const longMsg = '测'.repeat(PANEL_SEND_EXCERPT_MAX + 25)
    const formatted = formatPanelSendNotice(longMsg)
    expect(formatted).toBe(`[用户从右侧栏直接发送] 指令：${'测'.repeat(PANEL_SEND_EXCERPT_MAX)}…\n`)
  })

  it('send enforces D44 ownedChat (missing sessionId, foreign owner, unowned legacy chat)', async () => {
    const { pool } = makePool({ MOCK_TEXT: 'ok' })
    const { jobs, started } = makeJobsRegistry()
    const panel = makeService(pool, jobs)

    const owned = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A, label: 'Alpha' })
    const unowned = await pool.start(process.cwd(), undefined, { label: 'Legacy' })

    await expectRemoteCode(panel.send(owned.chatId, 'hello', undefined), 'gateway/bad-request')
    await expectRemoteCode(panel.send(owned.chatId, 'hello', OWNER_B), 'gateway/bad-request')
    await expectRemoteCode(panel.send(unowned.chatId, 'hello', OWNER_A), 'gateway/bad-request')
    await expectRemoteCode(panel.send(owned.chatId, '   ', OWNER_A), 'gateway/bad-request')
    expect(started).toHaveLength(0)
  })

  it('send works on both idle and released chats (auto-reconnects), mounts owner job with leading context line, and rejects D6 busy race', async () => {
    const holdDir = makeTempDir('d85-send-hold-')
    const holdFile = join(holdDir, 'hold')
    const { pool } = makePool({ MOCK_TEXT: 'panel reply', MOCK_PROMPT_HOLD: holdFile })
    const { jobs, started } = makeJobsRegistry()
    const panel = makeService(pool, jobs)

    const chat = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A, label: '研发' })
    // Release the chat first to prove released chats auto-reconnect via session/load on panel.send.
    await pool.close(chat.chatId)
    expect(pool.chatInfo(chat.chatId)?.active).toBe(false)

    writeFileSync(holdFile, 'hold')
    const res = await panel.send(chat.chatId, '请检查边界条件\n并补充单测', OWNER_A)
    expect(res).toEqual({ jobId: 'acp-chat-test1' })
    expect(started).toHaveLength(1)
    expect(started[0]!.spec.kind).toBe('acp-chat')
    expect(started[0]!.spec.owner).toBe(OWNER_A)
    expect(started[0]!.spec.label).toBe('[面板] 研发: 请检查边界条件')

    // D6 single-flight: another send while the turn is starting/running is refused with acp-resume/chat-busy.
    await expectRemoteCode(panel.send(chat.chatId, 'second send', OWNER_A), 'acp-resume/chat-busy')
    expect(started).toHaveLength(1)

    rmSync(holdFile, { force: true })
    const outcome = await started[0]!.done
    expect(outcome).toEqual({ status: 'completed' })
    expect(started[0]!.chunks[0]).toBe('[用户从右侧栏直接发送] 指令：请检查边界条件 并补充单测\n')
    expect(started[0]!.chunks.join('')).toContain('panel reply')
    expect(pool.chatInfo(chat.chatId)?.active).toBe(true)
  })

  it('send honestly rejects JOB_OWNER_NOT_LIVE / JOB_LIMIT_REACHED / missing jobs without falling back to pool.send or leaking raw errors (D31)', async () => {
    const { pool } = makePool({ MOCK_TEXT: 'must not run' })
    const chat = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A })
    const sendSpy = vi.spyOn(pool, 'send')

    const notLive = makeJobsRegistry({ failWithCode: 'JOB_OWNER_NOT_LIVE' })
    const err1 = await expectRemoteCode(makeService(pool, notLive.jobs).send(chat.chatId, 'ping', OWNER_A), 'acp-resume/owner-not-live')
    expect(err1.message).not.toContain('internal host failure')

    const limit = makeJobsRegistry({ failWithCode: 'JOB_LIMIT_REACHED' })
    const err2 = await expectRemoteCode(makeService(pool, limit.jobs).send(chat.chatId, 'ping', OWNER_A), 'acp-resume/job-limit')
    expect(err2.message).not.toContain('internal host failure')

    const noCtrl = makeJobsRegistry({ failWithCode: 'JOB_CONTROLLER_UNAVAILABLE' })
    await expectRemoteCode(makeService(pool, noCtrl.jobs).send(chat.chatId, 'ping', OWNER_A), 'acp-resume/job-unavailable')

    await expectRemoteCode(makeService(pool, undefined).send(chat.chatId, 'ping', OWNER_A), 'acp-resume/job-unavailable')

    const unknown = makeJobsRegistry({ failWithError: new Error('SECRET_INTERNAL_STACK_12345') })
    const err5 = await expectRemoteCode(makeService(pool, unknown.jobs).send(chat.chatId, 'ping', OWNER_A), 'gateway/bad-request')
    expect(err5.message).not.toContain('SECRET_INTERNAL_STACK_12345')

    // None of these failures ever silently degraded to calling pool.send!
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('steer enforces D44, streams steer block live, and persists it in turns log for both panel and tool paths without altering registry (D18/D6/D85)', async () => {
    const holdDir = makeTempDir('d85-steer-hold-')
    const holdFile = join(holdDir, 'hold')
    const steerFile = join(holdDir, 'steers')
    writeFileSync(holdFile, 'hold')

    const { pool, registryPath } = makePool({ MOCK_TEXT: 'steered answer', MOCK_PROMPT_HOLD: holdFile, MOCK_STEER_FILE: steerFile })
    const panel = makeService(pool)

    const chat = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A, label: 'Coder' })
    // Idle steer is refused cleanly.
    await expectRemoteCode(panel.steer(chat.chatId, 'too early', OWNER_A), 'acp-resume/no-in-flight')

    const sending = pool.send(chat.chatId, 'build feature')
    // Wait until the turn is in flight.
    await vi.waitFor(() => expect(pool.chatInfo(chat.chatId)?.inFlight).toBeDefined())

    // D44: foreign owner cannot steer.
    await expectRemoteCode(panel.steer(chat.chatId, 'hijack', OWNER_B), 'gateway/bad-request')

    // Subscribe to live stream before steering.
    const live = pool.subscribeLive(chat.chatId)
    const frames: Array<{ blocks?: readonly { kind: string; text?: string }[] }> = []
    const reader = (async () => {
      for await (const frame of live.frames) {
        if (frame.kind === 'snapshot') frames.push(frame as { blocks?: readonly { kind: string; text?: string }[] })
      }
    })()

    // Panel steer + tool-path pool.steer both record steer blocks.
    const panelRes = await panel.steer(chat.chatId, '先改单测别动生产代码', OWNER_A)
    expect(panelRes).toEqual({ queued: true, messageId: 'steer-test' })
    const toolRes = await pool.steer(chat.chatId, '再补一下边界用例')
    expect(toolRes).toEqual({ queued: true, messageId: 'steer-test' })

    await vi.waitFor(() => {
      const latest = frames.at(-1)
      const steers = (latest?.blocks ?? []).filter(b => b.kind === 'steer').map(b => b.text)
      expect(steers).toEqual(['先改单测别动生产代码', '再补一下边界用例'])
    })

    rmSync(holdFile, { force: true })
    const settled = await sending
    expect(settled.stopReason).toBe('completed')
    live.close()
    await reader

    // Persisted in turn log as narrative steer blocks inside the single turn record.
    const entries = pool.turnEntries(chat.chatId)
    expect(entries).toHaveLength(1)
    const turn = entries[0] as Extract<(typeof entries)[number], { kind: 'turn' }>
    const loggedSteers = (turn.blocks ?? []).filter(b => b.kind === 'steer')
    expect(loggedSteers.map(b => b.text)).toEqual(['先改单测别动生产代码', '再补一下边界用例'])

    // D6: registry file carries no steer block data.
    const rawRegistry = readFileSync(registryPath, 'utf8')
    expect(rawRegistry).not.toContain('先改单测别动生产代码')
    expect(rawRegistry).not.toContain('再补一下边界用例')
  })

  it('steer maps AcpSteerUnsupportedError to acp-resume/steer-unsupported without leaking raw text (D31)', async () => {
    const holdDir = makeTempDir('d85-nosteer-')
    const holdFile = join(holdDir, 'hold')
    writeFileSync(holdFile, 'hold')
    const { pool } = makePool({ MOCK_TEXT: 'done', MOCK_PROMPT_HOLD: holdFile, MOCK_NO_STEER: '1' })
    const panel = makeService(pool)
    const chat = await pool.start(process.cwd(), undefined, { ownerSessionId: OWNER_A })
    const sending = pool.send(chat.chatId, 'task')
    await vi.waitFor(() => expect(pool.chatInfo(chat.chatId)?.inFlight).toBeDefined())

    await expectRemoteCode(panel.steer(chat.chatId, 'nope', OWNER_A), 'acp-resume/steer-unsupported')

    rmSync(holdFile, { force: true })
    await sending
  })

  it('TurnTimeline.recordSteer ends open thought, caps long text, and survives TurnLog persistence', () => {
    let now = 1_000
    const timeline = new TurnTimeline(() => now)
    timeline.apply({ kind: 'thought', seq: 1, text: '思考中' })
    now = 2_500
    expect(timeline.recordSteer('  换个思路  ')).toBe(true)
    expect(timeline.recordSteer('   ')).toBe(false)
    now = 3_000
    expect(timeline.recordSteer('x'.repeat(STEER_TEXT_MAX + 50))).toBe(true)
    timeline.apply({ kind: 'text', seq: 2, text: '最终回答' })
    timeline.settle(4_000)

    const snap = timeline.snapshot()
    expect(snap.truncated).toBe(true)
    expect(snap.blocks[0]).toMatchObject({ kind: 'thought', startedAt: 1_000, endedAt: 2_500 })
    expect(snap.blocks[1]).toEqual({ kind: 'steer', text: '换个思路', at: 2_500 })
    expect(snap.blocks[2]).toMatchObject({ kind: 'steer', truncated: 'head', at: 3_000 })
    expect((snap.blocks[2] as Extract<(typeof snap.blocks)[number], { kind: 'steer' }>).text.length).toBe(STEER_TEXT_MAX)

    const logDir = makeTempDir('d85-turnlog-')
    const log = new TurnLog(logDir)
    log.append('chat-steer-1', {
      kind: 'turn',
      startedAt: 1_000,
      at: 4_000,
      message: 'prompt',
      output: '最终回答',
      stopReason: 'completed',
      freshSession: false,
      blocks: [
        { kind: 'steer', text: '中途纠偏', at: 2_500 },
        { kind: 'text', text: '最终回答' },
      ],
    })
    const read = log.read('chat-steer-1')
    expect(read).toHaveLength(1)
    const rec = read[0] as Extract<(typeof read)[number], { kind: 'turn' }>
    // Not stripped by redundantBlocks because a steer block is present.
    expect(rec.blocks).toEqual([
      { kind: 'steer', text: '中途纠偏', at: 2_500 },
      { kind: 'text', text: '最终回答' },
    ])
  })
})
