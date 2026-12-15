/**
 * D119 Phase 2 (Items 1–4): Bot-level launch variants, unified `resolveSpawnSpec`,
 * `assertSameAgent` mismatch guidance, and `resetChatSession` args refresh.
 * @module
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { BackendVariantSpec } from '../src/backend-status.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const dirs: string[] = []
const pools: AcpSessionPool[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const LINGEE_LIKE_VARIANTS: readonly BackendVariantSpec[] = [
  { id: 'local', label: '本地（默认）', args: [], capabilities: { image: true, systemPrompt: true, mcpHttp: true }, default: true },
  { id: 'edge', label: '云端（edge）', args: ['--runtime', 'edge'], capabilities: { image: false, systemPrompt: false, mcpHttp: false } },
]

function makePool(dir: string, options: {
  readonly variants?: readonly BackendVariantSpec[]
  readonly modelSelect?: 'flag' | 'session'
  readonly spawnedArgvs?: string[][]
} = {}): AcpSessionPool {
  const storePath = join(dir, 'mock-sessions.json')
  const registryPath = join(dir, 'registry.json')
  const spawn = (spec: Parameters<typeof nodeSpawn>[0]) => {
    options.spawnedArgvs?.push([...spec.argv])
    // Strip unknown CLI flags like `--runtime edge` or `--model fast` before forwarding to Node's mock server.
    const serverIdx = spec.argv.indexOf(mockServer)
    const cleanArgv = serverIdx >= 0 ? spec.argv.slice(0, serverIdx + 1) : [...spec.argv]
    return nodeSpawn({ ...spec, argv: cleanArgv })
  }
  const specBase = {
    command: process.execPath,
    args: [mockServer],
    permission: 'reject' as const,
    env: { MOCK_SESSION_STORE: storePath },
    disposeEofGraceMs: 250,
    disposeGraceMs: 250,
    spawn,
  }
  const backendSpec: BackendSpec = {
    name: 'default',
    description: 'mock',
    specBase,
    rawArgs: [mockServer],
    agentEngine: 'none',
    modelSelect: options.modelSelect ?? 'flag',
    ...(options.variants === undefined ? {} : { variants: options.variants }),
  }
  const pool = new AcpSessionPool({
    specBase,
    backends: new Map([['default', backendSpec]]),
    registryPath,
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  return pool
}

afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.disposeAll()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('D119 Phase 2 (1–4): Bot variants, resolveSpawnSpec, assertSameAgent, resetChatSession', () => {
  it('mutation #1: preserves legacy 2.0.0 BotProfile JSON byte-for-byte (no variant key synthesized) and keeps behavior identical', async () => {
    const dir = tempDir('d119-p2-legacy-')
    const registryPath = join(dir, 'registry.json')
    const legacyBot = {
      id: 'bot-legacy1',
      name: '旧架构师',
      purpose: '2.0.0 存量档案',
      backend: 'default',
      defaultCwd: dir,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    }
    const legacyChat = {
      chatId: 'chat-legacy1',
      remoteSessionId: 'remote-legacy1',
      cwd: dir,
      backend: 'default',
      direct: true,
      botId: 'bot-legacy1',
      command: process.execPath,
      args: [mockServer],
      lastActive: 1700000000000,
      sessionStartedAt: 1700000000000,
    }
    writeFileSync(registryPath, JSON.stringify({
      version: 1,
      sessions: [legacyChat],
      bots: [legacyBot],
    }, null, 2))

    // Without variants configured: exact key equality, no `variant` property injected.
    const pool = makePool(dir)
    const loaded = pool.getBot('bot-legacy1')
    expect(loaded).toEqual(legacyBot)
    expect('variant' in (loaded ?? {})).toBe(false)
    expect(pool.resolveSpawnSpec({ backend: 'default', botId: 'bot-legacy1' }).args).toEqual([mockServer])
  })

  it('mutation #2: edge appends --runtime edge (and flag --model), while local/unset omits --runtime for legacy session compatibility', async () => {
    const dir = tempDir('d119-p2-variants-')
    const spawnedArgvs: string[][] = []
    const pool = makePool(dir, { variants: LINGEE_LIKE_VARIANTS, modelSelect: 'flag', spawnedArgvs })

    const botUnset = pool.createBot({ name: '默认本地', purpose: '测试', backend: 'default', defaultCwd: dir })
    const botLocal = pool.createBot({ name: '显式本地', purpose: '测试', backend: 'default', variant: 'local', defaultCwd: dir })
    const botEdge = pool.createBot({ name: '云端边缘', purpose: '测试', backend: 'default', variant: 'edge', model: 'fast', defaultCwd: dir })

    // Unset and local both resolve to `local` (args: []) -> NO `--runtime` flag -> compatible with legacy 5 sessions.
    const unsetSpec = pool.resolveSpawnSpec({ backend: 'default', botId: botUnset.id })
    expect(unsetSpec.variant?.id).toBe('local')
    expect(unsetSpec.args).toEqual([mockServer])
    expect(unsetSpec.args).not.toContain('--runtime')

    const localSpec = pool.resolveSpawnSpec({ backend: 'default', botId: botLocal.id })
    expect(localSpec.variant?.id).toBe('local')
    expect(localSpec.args).toEqual([mockServer])
    expect(localSpec.args).not.toContain('--runtime')

    // Edge appends `--runtime edge` plus flag-mode `--model fast`.
    const edgeSpec = pool.resolveSpawnSpec({ backend: 'default', botId: botEdge.id })
    expect(edgeSpec.variant?.id).toBe('edge')
    expect(edgeSpec.args).toEqual([mockServer, '--runtime', 'edge', '--model', 'fast'])

    // Actually starting a chat for `botEdge` passes the resolved args to spawn AND persists them in registry.json.
    const started = await pool.startBotChat(botEdge.id)
    expect(spawnedArgvs.at(-1)).toEqual([process.execPath, mockServer, '--runtime', 'edge', '--model', 'fast'])
    const persisted = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as { sessions: Array<{ chatId: string; args: string[] }> }
    expect(persisted.sessions.find(c => c.chatId === started.chatId)?.args).toEqual([mockServer, '--runtime', 'edge', '--model', 'fast'])

    // Rejects unknown variant on createBot / updateBot.
    expect(() => pool.createBot({ name: '错变体', backend: 'default', variant: 'cloud' })).toThrow(/unknown variant cloud/)
    expect(() => pool.updateBot(botLocal.id, { variant: 'cloud' })).toThrow(/unknown variant cloud/)
  })

  it('mutation #3: switching variant without reset refuses send (warm & cold) with readable guidance; resetChatSession refreshes args and unblocks send', async () => {
    const dir = tempDir('d119-p2-reset-')
    const spawnedArgvs: string[][] = []
    const pool = makePool(dir, { variants: LINGEE_LIKE_VARIANTS, modelSelect: 'flag', spawnedArgvs })

    const bot = pool.createBot({ name: '灵基助手', purpose: '验收', backend: 'default', variant: 'local', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    expect(spawnedArgvs.at(-1)).toEqual([process.execPath, mockServer])

    // Change variant from local -> edge without resetting session.
    pool.updateBot(bot.id, { variant: 'edge' })

    // Even while the old local process is warm, send refuses cleanly rather than silently running on the wrong runtime.
    await expect(pool.send(started.chatId, 'ping warm')).rejects.toThrow(/运行模式或启动参数已变更.*换新会话/)
    // After closing (cold reconnect path), assertSameAgent also rejects with readable guidance + legacy English phrase.
    await pool.close(started.chatId)
    await expect(pool.send(started.chatId, 'ping cold')).rejects.toThrow(/运行模式或启动参数已变更.*换新会话.*belongs to another agent/)

    // `resetChatSession` MUST succeed even while assertSameAgent is mismatched, and refresh persisted `entry.args`.
    const reset = await pool.resetChatSession(started.chatId)
    expect(reset.remoteSessionId).toBe('')
    const afterReset = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as { sessions: Array<{ chatId: string; args: string[]; remoteSessionId: string }> }
    const rec = afterReset.sessions.find(c => c.chatId === started.chatId)
    expect(rec?.remoteSessionId).toBe('')
    expect(rec?.args).toEqual([mockServer, '--runtime', 'edge'])

    // Next send opens a fresh session with `--runtime edge` and succeeds!
    const countBefore = spawnedArgvs.length
    const reply = await pool.send(started.chatId, 'ping after reset')
    expect(reply.stopReason).toBe('completed')
    expect(spawnedArgvs.length).toBe(countBefore + 1)
    expect(spawnedArgvs.at(-1)).toEqual([process.execPath, mockServer, '--runtime', 'edge'])
  })

  it('D122 H2: external command-changed does NOT permanently mark pending handoff target-unavailable; after resetChatSession, handoff & next post both succeed', async () => {
    const dir = tempDir('d122-h2-handoff-')
    const spawnedArgvs: string[][] = []
    const pool = makePool(dir, { variants: LINGEE_LIKE_VARIANTS, modelSelect: 'flag', spawnedArgvs })

    const botA = pool.createBot({ name: '架构师', purpose: 'A', backend: 'default', variant: 'local', defaultCwd: dir })
    const botB = pool.createBot({ name: '构建师', purpose: 'B', backend: 'default', variant: 'local', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: 'H2测试组',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })

    const p1 = pool.postToGroupRoom(group.id, '@架构师 先跑一轮')
    await Promise.all(p1.wakes)
    await pool.close(chatB)

    // Seed a pending handoff from A -> B in room log
    const logPath = join(dir, 'groups', `${group.id}.jsonl`)
    const existing = readFileSync(logPath, 'utf8')
    const seq = existing.trim().split('\n').length + 1
    const handoffId = 'ho-h2test123456'
    writeFileSync(logPath, existing + JSON.stringify({
      kind: 'reply',
      seq,
      at: Date.now(),
      inReplyToSeq: 1,
      chatId: chatA,
      botId: botA.id,
      authorName: '架构师',
      cwd: dir,
      turnSeq: 1,
      output: '请 @构建师 接手检查构建。',
      stopReason: 'completed',
      durationMs: 10,
    }) + '\n' + JSON.stringify({
      kind: 'handoff',
      seq: seq + 1,
      at: Date.now(),
      handoffId,
      state: 'pending',
      sourceReplySeq: seq,
      fromChatId: chatA,
      fromName: '架构师',
      targetChatId: chatB,
      targetName: '构建师',
      intent: '检查构建',
    }) + '\n')

    // Mutate B's variant without resetting -> approveGroupHandoff rejects with command-changed,
    // but MUST leave the handoff `pending` (NOT permanently `target-unavailable`)!
    pool.updateBot(botB.id, { variant: 'edge' })
    expect(() => pool.approveGroupHandoff({ groupId: group.id, targetChatId: chatB, handoffId })).toThrow(/command-changed/)
    expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === handoffId)?.state).toBe('pending')

    // After resetChatSession ("保存并重开" path): handoff approval & next post both succeed!
    await pool.resetChatSession(chatB)
    const approved = pool.approveGroupHandoff({ groupId: group.id, targetChatId: chatB, handoffId })
    expect(approved.noOp).not.toBe(true)
    if (approved.wake !== undefined) await approved.wake
    expect(pool.reconcileGroupHandoffs(group.id).find(h => h.handoffId === handoffId)?.state).toBe('approved')

    const postAfter = pool.postToGroupRoom(group.id, '@构建师 确认新模式能正常发帖')
    expect(postAfter.wokenChatIds).toContain(chatB)
    expect(postAfter.skipped).toHaveLength(0)
    await Promise.all(postAfter.wakes)
  })

  it('D122 H2 re-verify: resetChatSession -> (no post yet) -> updateBot(variant) -> next post succeeds with new args (prompt +1)', async () => {
    const dir = tempDir('d122-h2-post-reset-')
    const spawnedArgvs: string[][] = []
    const pool = makePool(dir, { variants: LINGEE_LIKE_VARIANTS, modelSelect: 'flag', spawnedArgvs })

    const bot = pool.createBot({ name: '灵基助手', purpose: '验收', backend: 'default', variant: 'local', defaultCwd: dir })
    const started = await pool.startBotChat(bot.id)
    // User clicks "换新会话" first (clears remoteSessionId to ''), without sending any post yet
    const reset1 = await pool.resetChatSession(started.chatId)
    expect(reset1.remoteSessionId).toBe('')

    // Then user switches mode from local -> edge (even without a second reset, there is NO remote session to protect!)
    pool.updateBot(bot.id, { variant: 'edge' })
    const spawnsBefore = spawnedArgvs.length
    const sent = await pool.send(started.chatId, 'ping after reset+mode-change')
    expect(sent.stopReason).toBe('completed')
    expect(spawnedArgvs.length).toBe(spawnsBefore + 1)
    expect(spawnedArgvs.at(-1)).toEqual([process.execPath, mockServer, '--runtime', 'edge'])
  })
})
