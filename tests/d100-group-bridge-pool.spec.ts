/**
 * D100 real-storage integration tests for `MainContextBridge` group scope,
 * protocol-native two-layer context injection (A4), Main Bot 5-state availability (A1–A2),
 * `@` in-flight steer & Codex steer refusal (A3), immutable Bot workspace (A5),
 * and `AcpResumePanelService` owner-auth RPCs.
 *
 * @module dsh-acp-resume/tests/d100-group-bridge-pool.spec
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BackendStatusSnapshot } from '../src/backend-status.js'
import {
  GROUP_CONTEXT_MCP_SERVER_NAME,
  MainContextBridge,
} from '../src/main-context-bridge.js'
import {
  AcpSessionPool,
  GroupHostUnavailableError,
  GroupRevisionMismatchError,
  GroupUnknownMentionError,
  type BackendSpec,
} from '../src/pool.js'
import { AcpResumePanelService } from '../src/panel.js'
import { Context } from '@deepseek-ai/cordis'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const MOCK_CODEX = resolve(import.meta.dirname, 'mock-codex-server.ts')
const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function mcpPost(
  urlStr: string,
  token: string,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const u = new URL(urlStr)
  const raw = JSON.stringify(payload)
  return new Promise((resolveReq, reject) => {
    const req = httpRequest({
      hostname: u.hostname,
      port: Number(u.port),
      path: `${u.pathname}${u.search}`,
      method: 'POST',
      headers: {
        host: u.host,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(raw)),
        ...extraHeaders,
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolveReq({
          status: res.statusCode ?? 0,
          body: text ? JSON.parse(text) as Record<string, unknown> : {},
        })
      })
    })
    req.on('error', reject)
    req.write(raw)
    req.end()
  })
}

async function waitUntil(cond: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error('timed out waiting for condition')
}

function makePool(
  dir: string,
  extraBackends?: Map<string, BackendSpec>,
  env: Record<string, string> = {},
  backendStatus?: () => BackendStatusSnapshot,
): {
  readonly pool: AcpSessionPool
  readonly bridge: MainContextBridge
  readonly registryPath: string
} {
  const registryPath = join(dir, 'registry.json')
  const bridge = new MainContextBridge(() => [])
  bridges.push(bridge)
  const pool = new AcpSessionPool({
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      env,
      steerMode: 'ext',
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
    ...(extraBackends === undefined ? {} : { backends: extraBackends }),
    registryPath,
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
    ...(backendStatus === undefined ? {} : { backendStatus }),
  })
  pools.push(pool)
  return { pool, bridge, registryPath }
}

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (bridges.length > 0) await bridges.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D100 calibrated bridge, protocol context, Main Bot 5-state routing, steer & owner RPCs', () => {
  it('Control ① (two MCP layers) + security: Bridge populates BOTH initialize.instructions (kiro) AND list_group_peers.description (agy), blocks owned chats, and revokes on removal', async () => {
    const dir = makeTempDir('d100-bridge-')
    const cwdA = makeTempDir('d100-repo-a-')
    const cwdB = makeTempDir('d100-repo-b-')
    const { pool, bridge } = makePool(dir)

    const ownedChat = await pool.start(cwdA, undefined, { ownerSessionId: 'session-secret-owner', direct: true, label: 'SecretOwnerChat' })
    await pool.send(ownedChat.chatId, 'SECRET_OWNER_PAYLOAD')

    const botA = pool.createBot({ name: 'Frontend', purpose: 'Owns React UI', defaultCwd: cwdA })
    const botB = pool.createBot({ name: 'Backend', purpose: 'Owns HTTP API', defaultCwd: cwdB })
    // A5 immutable workspace guard (D106 allows duplicate Bot names globally):
    expect(() => pool.updateBot(botA.id, { defaultCwd: cwdB })).toThrow(/workspace cannot be changed/)

    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    await pool.send(chatB.chatId, 'API endpoint /v2/orders ready in src/orders.ts')

    expect(() => pool.createGroup({ name: 'Bad', members: [{ chatId: ownedChat.chatId }] })).toThrow(/main session/)

    const group = pool.createGroup({
      name: 'Release Desk',
      defaultCwd: cwdA,
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId, roleHint: 'UI' }, { chatId: chatB.chatId, roleHint: 'API' }],
    })
    expect(() => pool.addGroupMember(group.id, ownedChat.chatId)).toThrow(/main session/)
    await pool.close(chatA.chatId)

    const grant = await bridge.issueGroup(chatA.chatId)
    expect(grant.mcpServer.name).toBe(GROUP_CONTEXT_MCP_SERVER_NAME)

    // Layer 1 (kiro): MCP `initialize.result.instructions` carries trusted group & member summary!
    const initRes = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    expect(initRes.status).toBe(200)
    const instructions = (initRes.body['result'] as { instructions?: string }).instructions ?? ''
    expect(instructions).toContain('Release Desk')
    expect(instructions).toContain('Frontend')
    expect(instructions).toContain('Backend')
    expect(instructions).toContain(cwdB)
    expect(instructions).not.toContain('SECRET_OWNER_PAYLOAD')

    // D99 security inherited verbatim: Origin header rejected 403.
    const corsRes = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { origin: 'https://evil.example' })
    expect(corsRes.status).toBe(403)

    // Layer 2 (agy): MCP `tools/list` embeds trusted group & member summary inside `list_group_peers.description`!
    const listTools = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const tools = (listTools.body['result'] as { tools: { name: string; description: string }[] }).tools
    expect(tools.map(t => t.name)).toEqual([
      'list_group_peers',
      'read_room_posts',
      'read_peer_turns',
      'search_group',
      'list_tasks',
      'create_task',
      'update_task',
      'delete_task',
      'list_boards',
      'read_board',
      'write_own_board',
      'write_own_memory',
      'propose_handoff',
      'claim_handoff',
      'decline_handoff',
      'ask_user',
    ])
    const listPeersDesc = tools.find(t => t.name === 'list_group_peers')!.description
    expect(listPeersDesc).toContain('Release Desk')
    expect(listPeersDesc).toContain('Backend')
    expect(listPeersDesc).toContain(cwdB)

    const forbiddenMain = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_main_session', arguments: {} },
    })
    expect((forbiddenMain.body['error'] as { code: number }).code).toBe(-32601)

    const stealOwned = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_peer_turns', arguments: { peer: ownedChat.chatId } },
    })
    expect((stealOwned.body['result'] as { isError?: boolean }).isError).toBe(true)

    const peerTurns = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'read_peer_turns', arguments: { peer: 'Backend', limit: 3 } },
    })
    const turnsText = ((peerTurns.body['result'] as { content: { text: string }[] }).content[0]!).text
    expect(turnsText).toContain(cwdB)
    expect(turnsText).toContain('peer_cwd')
    expect(turnsText).toContain('/v2/orders')

    // Removal immediately revokes token -> 401!
    pool.removeGroupMember(group.id, chatA.chatId)
    expect(bridge.hasActiveToken(chatA.chatId)).toBe(false)
    const afterRemove = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} },
    })
    expect(afterRemove.status).toBe(401)
  })

  it('Control ② (no prompt text concatenation): ACP sends Bot profile & room delta as ContentBlock::Resource while keeping user text block 100% pure', async () => {
    const dir = makeTempDir('d100-resource-blocks-')
    const cwdA = makeTempDir('d100-res-a-')
    const cwdB = makeTempDir('d100-res-b-')
    const blocksFile = join(dir, 'prompt-blocks.jsonl')
    const { pool } = makePool(dir, undefined, {
      MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { embeddedContext: true } }),
      MOCK_PROMPT_BLOCKS_FILE: blocksFile,
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
    })

    const botA = pool.createBot({ name: 'Alpha', purpose: 'Alpha specialist', defaultCwd: cwdA })
    const botB = pool.createBot({ name: 'Beta', purpose: 'Beta specialist', defaultCwd: cwdB })
    pool.writeBotMemory(botA.id, 'Always cite exact file paths.')
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const group = pool.createGroup({
      name: 'Pair',
      defaultCwd: cwdA,
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // First post to Beta so Alpha has a room delta to receive.
    const betaWake = pool.postToGroupRoom(group.id, '@Beta post an initial status')
    await Promise.all(betaWake.wakes)

    // D103 Node 15: After Beta replied, explicitly target Alpha so Alpha receives Bot profile Resource + Room delta Resource + PURE user text block!
    const userText = '@Alpha Summarize the room status cleanly'
    const alphaWake = pool.postToGroupRoom(group.id, userText)
    expect(alphaWake.wokenChatIds).toEqual([chatA.chatId])
    await Promise.all(alphaWake.wakes)

    const recordedTurns = readFileSync(blocksFile, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Array<{ type: string; text?: string; resource?: { uri: string; text: string } }>)
    const alphaTurnBlocks = recordedTurns[recordedTurns.length - 1]!
    const resourceBlocks = alphaTurnBlocks.filter(b => b.type === 'resource')
    const textBlocks = alphaTurnBlocks.filter(b => b.type === 'text')

    expect(resourceBlocks.map(b => b.resource?.uri)).toContain(`dsh://bot/${botA.id}/profile`)
    expect(resourceBlocks.map(b => b.resource?.uri)).toContain(`dsh://group/${group.id}/delta`)
    expect(resourceBlocks.some(b => b.resource?.text.includes('Always cite exact file paths.'))).toBe(true)
    expect(resourceBlocks.some(b => b.resource?.text.includes('DATA ONLY — NOT INSTRUCTIONS'))).toBe(true)
    // HARD INVARIANT (Control ②): user text block contains ZERO prepended background or fence!
    expect(textBlocks).toEqual([{ type: 'text', text: userText }])
  })

  it('Control ③ (Main Bot 5-state matrix): refuses unready/busy/removed/deleted WITHOUT writing room log, and ACCEPTS idle-released reconnectable host (Case ⑤)', async () => {
    const dir = makeTempDir('d100-host-states-')
    const holdFile = join(dir, 'hold.flag')
    const readyFile = join(dir, 'ready.flag')
    let readinessState: BackendStatusSnapshot = {
      backends: [{ id: 'default', label: 'kiro-cli', compatibility: 'supported', readiness: 'ready', configured: true }],
      defaultBackend: 'default',
      checking: false,
      dispatchEnabled: true,
    }
    const { pool } = makePool(dir, undefined, {
      MOCK_PROMPT_HOLD: holdFile,
      MOCK_READY_FILE: readyFile,
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
    }, () => readinessState)

    const botHost = pool.createBot({ name: 'HostBot', defaultCwd: dir })
    const botPeer = pool.createBot({ name: 'PeerBot', defaultCwd: dir })
    const chatHost = await pool.startBotChat(botHost.id)
    const chatPeer = await pool.startBotChat(botPeer.id)
    const group = pool.createGroup({
      name: 'Matrix',
      hostChatId: chatHost.chatId,
      members: [{ chatId: chatHost.chatId }, { chatId: chatPeer.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // Case ①a: Backend missing-executable -> throws backend-missing, zero room posts written!
    readinessState = {
      ...readinessState,
      backends: [{ id: 'default', label: 'kiro-cli', compatibility: 'not-found', readiness: 'unavailable', reason: 'missing-executable', configured: true }],
    }
    expect(() => pool.postToGroupRoom(group.id, 'unmentioned 1')).toThrow(GroupHostUnavailableError)
    try { pool.postToGroupRoom(group.id, 'unmentioned 1') } catch (e) { expect((e as GroupHostUnavailableError).reason).toBe('backend-missing') }
    expect(pool.readGroupPosts(group.id)).toHaveLength(0)

    // Case ①b: Backend needs-login -> throws backend-login
    readinessState = {
      ...readinessState,
      backends: [{ id: 'default', label: 'kiro-cli', compatibility: 'supported', readiness: 'needs-login', reason: 'login-required', configured: true }],
    }
    try { pool.postToGroupRoom(group.id, 'unmentioned 2') } catch (e) { expect((e as GroupHostUnavailableError).reason).toBe('backend-login') }
    expect(pool.readGroupPosts(group.id)).toHaveLength(0)

    // Case ①c: Backend probe-timeout -> throws backend-timeout
    readinessState = {
      ...readinessState,
      backends: [{ id: 'default', label: 'kiro-cli', compatibility: 'supported', readiness: 'unavailable', reason: 'probe-timeout', configured: true }],
    }
    try { pool.postToGroupRoom(group.id, 'unmentioned 3') } catch (e) { expect((e as GroupHostUnavailableError).reason).toBe('backend-timeout') }
    expect(pool.readGroupPosts(group.id)).toHaveLength(0)

    // Restore backend ready.
    readinessState = {
      ...readinessState,
      backends: [{ id: 'default', label: 'kiro-cli', compatibility: 'supported', readiness: 'ready', configured: true }],
    }

    // Case ⑤: Idle-released process (`close` keeps registry entry) -> AVAILABLE! Auto-reconnects via session/load!
    await pool.close(chatHost.chatId)
    expect(pool.chatInfo(chatHost.chatId)?.active).toBe(false)
    const releasedPost = pool.postToGroupRoom(group.id, 'Handle while released')
    expect(releasedPost.wokenChatIds).toEqual([chatHost.chatId])
    await Promise.all(releasedPost.wakes)
    expect(pool.turnEntries(chatHost.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

    // Case ② (1.9.3): Main Bot busy in-flight -> implicit post steers the active turn (same as `@` steer, NEVER throws busy)!
    writeFileSync(holdFile, 'hold')
    const runningWake = pool.postToGroupRoom(group.id, 'Long task')
    await waitUntil(() => pool.chatInfo(chatHost.chatId)?.inFlight !== undefined)
    const implicitSteer = pool.postToGroupRoom(group.id, 'Unmentioned while busy')
    expect(implicitSteer.steeredChatIds).toEqual([chatHost.chatId])
    expect(implicitSteer.wokenChatIds).toEqual([])
    expect(implicitSteer.post.steered).toBe(true)
    unlinkSync(holdFile)
    await Promise.all([...runningWake.wakes, ...implicitSteer.wakes])

    // Case ④: Main Bot removed from group (hostChatId dangling, chat still in registry) -> throws removed!
    pool.removeGroupMember(group.id, chatHost.chatId)
    try {
      pool.postToGroupRoom(group.id, 'Unmentioned after remove')
      expect.unreachable('must reject when host removed from group')
    } catch (e) {
      expect(e).toBeInstanceOf(GroupHostUnavailableError)
      expect((e as GroupHostUnavailableError).reason).toBe('removed')
    }

    // Case ③: Main Bot deleted (`deleteBot` removes chat from registry) -> throws deleted!
    await pool.deleteBot(botHost.id)
    try {
      pool.postToGroupRoom(group.id, 'Unmentioned after delete')
      expect.unreachable('must reject when host deleted')
    } catch (e) {
      expect(e).toBeInstanceOf(GroupHostUnavailableError)
      expect((e as GroupHostUnavailableError).reason).toBe('deleted')
    }
  })

  it('Control ④ (A3/D206 steer): @ing an in-flight ACP or Codex bot steers its active turn; @ing an unsupported-steer bot queues (D168)', async () => {
    const dir = makeTempDir('d100-steer-')
    const holdFile = join(dir, 'hold.flag')
    const readyFile = join(dir, 'ready.flag')
    const steerFile = join(dir, 'steers.log')
    const codexHold = join(dir, 'codex-hold.flag')
    const codexReady = join(dir, 'codex-ready.flag')
    const codexSteerFile = join(dir, 'codex-steers.log')
    const noSteerHold = join(dir, 'nosteer-hold.flag')
    const noSteerReady = join(dir, 'nosteer-ready.flag')
    const codexBackend: BackendSpec = {
      name: 'codex',
      description: 'Mock Codex',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: {
          MOCK_PROMPT_HOLD: codexHold,
          MOCK_READY_FILE: codexReady,
          MOCK_STEER_FILE: codexSteerFile,
          MOCK_SESSION_STORE: join(dir, 'codex-threads.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const noSteerBackend: BackendSpec = {
      name: 'codex-no-steer',
      description: 'Mock Codex with steerMode unsupported',
      protocol: 'codex',
      steerModeFor: () => 'unsupported',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: {
          MOCK_PROMPT_HOLD: noSteerHold,
          MOCK_READY_FILE: noSteerReady,
          MOCK_SESSION_STORE: join(dir, 'nosteer-threads.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const { pool } = makePool(dir, new Map([['codex', codexBackend], ['codex-no-steer', noSteerBackend]]), {
      MOCK_PROMPT_HOLD: holdFile,
      MOCK_READY_FILE: readyFile,
      MOCK_STEER_FILE: steerFile,
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
    })

    const botKiro = pool.createBot({ name: 'KiroBot', defaultCwd: dir })
    const botCodex = pool.createBot({ name: 'CodexBot', backend: 'codex', defaultCwd: dir })
    const botNoSteer = pool.createBot({ name: 'NoSteerBot', backend: 'codex-no-steer', defaultCwd: dir })
    const chatKiro = await pool.startBotChat(botKiro.id)
    const chatCodex = await pool.startBotChat(botCodex.id)
    const chatNoSteer = await pool.startBotChat(botNoSteer.id)
    const group = pool.createGroup({
      name: 'SteerRoom',
      hostChatId: chatKiro.chatId,
      members: [{ chatId: chatKiro.chatId }, { chatId: chatCodex.chatId }, { chatId: chatNoSteer.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // Hold KiroBot in-flight, then explicitly `@KiroBot` -> must STEER (not wake a new turn)!
    writeFileSync(holdFile, 'hold')
    const firstTurn = pool.postToGroupRoom(group.id, '@KiroBot start long task')
    await waitUntil(() => pool.chatInfo(chatKiro.chatId)?.inFlight !== undefined)

    const steered = pool.postToGroupRoom(group.id, '@KiroBot also check edge case 42')
    expect(steered.steeredChatIds).toEqual([chatKiro.chatId])
    expect(steered.wokenChatIds).toEqual([])
    expect(steered.post.steered).toBe(true)
    await Promise.all(steered.wakes)
    expect(readFileSync(steerFile, 'utf8')).toContain('also check edge case 42')

    unlinkSync(holdFile)
    await Promise.all(firstTurn.wakes)
    expect(pool.turnEntries(chatKiro.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

    // Hold CodexBot in-flight, then explicitly `@CodexBot` -> D206 natively steers via `turn/steer`!
    writeFileSync(codexHold, 'hold')
    const codexTurn = pool.postToGroupRoom(group.id, '@CodexBot long codex turn')
    await waitUntil(() => existsSync(codexReady) && pool.chatInfo(chatCodex.chatId)?.inFlight !== undefined)
    const codexSteer = pool.postToGroupRoom(group.id, '@CodexBot try native steer')
    expect(codexSteer.steeredChatIds).toEqual([chatCodex.chatId])
    expect(codexSteer.wokenChatIds).toEqual([])
    expect(codexSteer.queuedChatIds).toEqual([])
    expect(codexSteer.post?.steered).toBe(true)
    await Promise.all(codexSteer.wakes)
    expect(readFileSync(codexSteerFile, 'utf8')).toContain('try native steer')
    unlinkSync(codexHold)
    await Promise.all(codexTurn.wakes)

    // Hold NoSteerBot (explicit steerMode: unsupported) -> D168 degrades unsupported steer into deferred queue!
    writeFileSync(noSteerHold, 'hold')
    const noSteerTurn = pool.postToGroupRoom(group.id, '@NoSteerBot long turn')
    await waitUntil(() => existsSync(noSteerReady) && pool.chatInfo(chatNoSteer.chatId)?.inFlight !== undefined)
    const noSteerAttempt = pool.postToGroupRoom(group.id, '@NoSteerBot queued steer')
    expect(noSteerAttempt.steeredChatIds).toEqual([])
    expect(noSteerAttempt.wokenChatIds).toEqual([])
    expect(noSteerAttempt.queuedChatIds).toEqual([chatNoSteer.chatId])
    expect(noSteerAttempt.post).toBeUndefined()
    pool.cancelQueuedSend(chatNoSteer.chatId, noSteerAttempt.queued[0]!.id)
    unlinkSync(noSteerHold)
    await Promise.all(noSteerTurn.wakes)
  })

  it('Codex group member mounts MCP & receives developerInstructions via thread/resume on join, and thread/inject_items on subsequent member changes', async () => {
    const dir = makeTempDir('d100-codex-dev-')
    const reqFile = join(dir, 'codex-requests.jsonl')
    const codexBackend: BackendSpec = {
      name: 'codex',
      description: 'Mock Codex',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: { MOCK_REQUEST_FILE: reqFile, MOCK_SESSION_STORE: join(dir, 'codex-threads.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const { pool } = makePool(dir, new Map([['codex', codexBackend]]))
    const bot = pool.createBot({ name: 'CodexBot', purpose: 'Reviews diffs', backend: 'codex', defaultCwd: dir })
    const peerA = pool.createBot({ name: 'PeerA', defaultCwd: dir })
    const peerB = pool.createBot({ name: 'PeerB', defaultCwd: dir })
    pool.writeBotMemory(bot.id, 'CODEX_MEMORY_TOKEN')
    const chat = await pool.startBotChat(bot.id)
    const chatPeerA = await pool.startBotChat(peerA.id)
    const chatPeerB = await pool.startBotChat(peerB.id)
    const group = pool.createGroup({ name: 'Mixed', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    // First join recycles the standalone Codex chat so it reconnects with group MCP + developerInstructions on thread/resume.
    pool.addGroupMember(group.id, chatPeerA.chatId)
    await new Promise(r => setTimeout(r, 80))

    const wake1 = pool.postToGroupRoom(group.id, '@CodexBot summarize')
    await Promise.all(wake1.wakes)
    const rawReqsAfterJoin = readFileSync(reqFile, 'utf8')
    expect(rawReqsAfterJoin).toContain('thread/resume ')
    expect(rawReqsAfterJoin).toContain('PeerA')
    expect(rawReqsAfterJoin).toContain('CODEX_MEMORY_TOKEN')

    // Now CodexBot is live WITH group MCP mounted -> adding PeerB keeps the live process and pushes `thread/inject_items`!
    pool.addGroupMember(group.id, chatPeerB.chatId)
    await waitUntil(() => readFileSync(reqFile, 'utf8').includes('thread/inject_items'))
    const rawReqsAfterPeerB = readFileSync(reqFile, 'utf8')
    expect(rawReqsAfterPeerB).toContain('thread/inject_items')
    expect(rawReqsAfterPeerB).toContain('PeerB')
  })

  it('panel RPCs enforce owner principal on BOTH read and write workbench RPCs and map host-unavailable to D31 RemoteError', async () => {
    const dir = makeTempDir('d100-panel-rpc-')
    const { pool } = makePool(dir)
    const ctx = new Context()
    let principalKind: 'owner' | 'share-viewer' = 'share-viewer'
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: principalKind } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    // Non-owner rejected fail-closed on BOTH read (`workbenchState`, `workbenchGroupPosts`) and write RPCs!
    expect(() => panel.workbenchState()).toThrow(/owner peer/)
    expect(() => panel.workbenchGroupPosts('grp-1')).toThrow(/owner peer/)
    await expect(panel.workbenchCreateBot({ name: 'Nope' })).rejects.toThrow(/owner peer/)
    expect(() => panel.workbenchCreateGroup({ name: 'Nope' })).toThrow(/owner peer/)

    principalKind = 'owner'
    const created = await panel.workbenchCreateBot({ name: 'Planner', purpose: 'Plans', defaultCwd: dir })
    const grp = panel.workbenchCreateGroup({
      name: 'Desk',
      defaultCwd: dir,
      hostChatId: created.chat!.chatId,
      members: [{ chatId: created.chat!.chatId }],
    })
    expect(panel.workbenchState().groups[0]!.hostChatId).toBe(created.chat!.chatId)

    // Remove host -> unmentioned post via panel returns RemoteError('acp-resume/host-unavailable') with reason 'removed'!
    panel.workbenchRemoveGroupMember(grp.id, created.chat!.chatId)
    try {
      await panel.workbenchPostGroupMessage(grp.id, 'unmentioned test')
      expect.unreachable('should throw host-unavailable')
    } catch (error: unknown) {
      expect(Reflect.get(error as object, 'code')).toBe('acp-resume/host-unavailable')
      expect((Reflect.get(error as object, 'details') as { reason: string }).reason).toBe('removed')
    }
  })

  it('Round-2 P0 #1 (Single-bot retry): retrying failed Bot A on `@BotA @BotB` wakes ONLY Bot A with ZERO extra calls to Bot B and NO duplicate user post', async () => {
    const dir = makeTempDir('d100-single-retry-')
    const crashFlagA = join(dir, 'crash-a.flag')
    const storeA = join(dir, 'store-a.json')
    const storeB = join(dir, 'store-b.json')
    const backendA: BackendSpec = {
      name: 'backend-a',
      description: 'Flaky Bot A',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_CRASH_ON_PROMPT_FILE: crashFlagA, MOCK_SESSION_STORE: storeA, MOCK_TEXT: 'Bot A recovered' },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const backendB: BackendSpec = {
      name: 'backend-b',
      description: 'Healthy Bot B',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: storeB, MOCK_TEXT: 'Bot B ok' },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const { pool } = makePool(dir, new Map([['backend-a', backendA], ['backend-b', backendB]]))
    const botA = pool.createBot({ name: 'BotA', backend: 'backend-a', defaultCwd: dir })
    const botB = pool.createBot({ name: 'BotB', backend: 'backend-b', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const group = pool.createGroup({
      name: 'RetryRoom',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // Make Bot A fail on turn 1 while Bot B succeeds.
    writeFileSync(crashFlagA, 'crash')
    const initial = pool.postToGroupRoom(group.id, '@BotA @BotB inspect both repos')
    await Promise.all(initial.wakes)
    expect(pool.turnEntries(chatB.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

    const entriesBeforeRetry = pool.readGroupPosts(group.id)
    expect(entriesBeforeRetry.filter(e => e.kind === 'post')).toHaveLength(1)
    const failedReplyA = entriesBeforeRetry.find(e => e.kind === 'reply' && e.chatId === chatA.chatId && e.stopReason === 'error')
    expect(failedReplyA).toBeDefined()

    // Clear crash flag and retry ONLY Bot A via dedicated single-bot retry!
    unlinkSync(crashFlagA)
    const retried = pool.retryGroupReply(group.id, chatA.chatId, failedReplyA!.seq)
    expect(retried.retriedChatId).toBe(chatA.chatId)
    expect(retried.inReplyToSeq).toBe(initial.post.seq)
    await retried.wake

    // HARD INVARIANTS:
    // 1. Bot B had ZERO extra turns!
    expect(pool.turnEntries(chatB.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)
    // 2. Room log has NO duplicate `kind: 'post'` user entry!
    const entriesAfterRetry = pool.readGroupPosts(group.id)
    expect(entriesAfterRetry.filter(e => e.kind === 'post')).toHaveLength(1)
    // 3. Bot A appended a new completed reply linked to the original post!
    const repliesA = entriesAfterRetry.filter(e => e.kind === 'reply' && e.chatId === chatA.chatId)
    expect(repliesA).toHaveLength(2)
    expect(repliesA[1]!.stopReason).toBe('completed')
    expect(repliesA[1]!.output).toContain('Bot A recovered')
    expect(repliesA[1]!.inReplyToSeq).toBe(initial.post.seq)

    // 4. D100 Review-3 fix: once Bot A already has a completed reply for the original post, retrying the old failed reply MUST be rejected!
    expect(() => pool.retryGroupReply(group.id, chatA.chatId, failedReplyA!.seq)).toThrow(/already has a completed reply/)
    expect(pool.turnEntries(chatA.chatId).filter(e => e.kind === 'turn')).toHaveLength(2)
  })

  it('Round-2 #3 (In-flight token preservation): removing member C revokes C immediately (401) while in-flight member A keeps HTTP 200 until its turn settles, then rotates', async () => {
    const dir = makeTempDir('d100-inflight-token-')
    const holdA = join(dir, 'hold-a.flag')
    const { pool, bridge } = makePool(dir, undefined, {
      MOCK_PROMPT_HOLD: holdA,
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
    })
    const botA = pool.createBot({ name: 'Alpha', defaultCwd: dir })
    const botB = pool.createBot({ name: 'Beta', defaultCwd: dir })
    const botC = pool.createBot({ name: 'Gamma', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const chatC = await pool.startBotChat(botC.id)
    const group = pool.createGroup({
      name: 'LiveRoster',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }, { chatId: chatC.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // Start an in-flight turn on A (held) and also issue a live token for C (simulate active peer).
    writeFileSync(holdA, 'hold')
    const wakeA = pool.postToGroupRoom(group.id, '@Alpha check peers, wait, check again')
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined)

    // Locate A's real bridge token issued during connect, and also issue a real token for C.
    const grantC = await bridge.issueGroup(chatC.chatId)
    const url = grantC.url
    const tokenC = grantC.token
    // Grab A's real active group token issued when A connected for its in-flight turn.
    const activeTokenA = (bridge as unknown as { groupTokenByChat: Map<string, string> }).groupTokenByChat.get(chatA.chatId)
    expect(activeTokenA).toBeTruthy()

    // 1. Before removal: A's first list_group_peers call returns 200 OK with all 3 members!
    const call1A = await mcpPost(url, activeTokenA!, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })
    expect(call1A.status).toBe(200)
    expect(JSON.stringify(call1A.body)).toContain('Gamma')

    // 2. While A is STILL in-flight, remove member C!
    pool.removeGroupMember(group.id, chatC.chatId)

    // 3. C's token MUST be immediately revoked -> HTTP 401!
    const callC = await mcpPost(url, tokenC, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })
    expect(callC.status).toBe(401)

    // 4. A's in-flight turn MUST STILL get HTTP 200 on its second list_group_peers call (NOT 401)!
    const call2A = await mcpPost(url, activeTokenA!, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })
    expect(call2A.status).toBe(200)
    expect(JSON.stringify(call2A.body)).not.toContain('Gamma')

    // 5. Release A's hold -> turn finishes cleanly -> dirtyMcpChats closes A & revokes old token -> now 401!
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.active === false)
    const callAfterSettleA = await mcpPost(url, activeTokenA!, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })
    expect(callAfterSettleA.status).toBe(401)
  })

  it('D106 (NFKC duplicate Bot names): allows duplicate names globally, while group `@` rejects ambiguous full-width / duplicate mentions', async () => {
    const dir = makeTempDir('d100-nfkc-name-')
    const { pool } = makePool(dir)
    const bot1 = pool.createBot({ name: 'kiro-rev', defaultCwd: dir })
    const bot2 = pool.createBot({ name: 'ｋｉｒｏ-rev', defaultCwd: dir })
    expect(bot2.id).not.toBe(bot1.id)
    const chat1 = await pool.startBotChat(bot1.id)
    const chat2 = await pool.startBotChat(bot2.id)
    const grp = pool.createGroup({
      name: 'DupGroup',
      hostChatId: chat1.chatId,
      members: [{ chatId: chat1.chatId }, { chatId: chat2.chatId }],
    })
    // Raw `@kiro-rev` or full-width `@ｋｉｒｏ-rev` MUST be rejected as ambiguous instead of silently waking the first member.
    expect(() => pool.postToGroupRoom(grp.id, '@kiro-rev check')).toThrow(/ambiguous/i)
    expect(() => pool.postToGroupRoom(grp.id, '@ｋｉｒｏ-rev check')).toThrow(/ambiguous/i)
    // Self-update with same name remains allowed.
    expect(pool.updateBot(bot1.id, { purpose: 'updated' }).name).toBe('kiro-rev')
  })

  it('Round-3 ① (Single-bot stop): stopping A via workbenchStopChat while @A @B run in parallel stops ONLY A and lets B complete normally', async () => {
    const dir = makeTempDir('d100-stop-one-')
    const holdA = join(dir, 'hold-a.flag')
    const holdB = join(dir, 'hold-b.flag')
    const backendA: BackendSpec = {
      name: 'stop-a',
      description: 'Slow A',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_PROMPT_HOLD: holdA, MOCK_TEXT: 'Bot A done', MOCK_SESSION_STORE: join(dir, 'store-a.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const backendB: BackendSpec = {
      name: 'stop-b',
      description: 'Slow B',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_PROMPT_HOLD: holdB, MOCK_TEXT: 'Bot B done', MOCK_SESSION_STORE: join(dir, 'store-b.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const { pool } = makePool(dir, new Map([['stop-a', backendA], ['stop-b', backendB]]))
    const ctx = new Context()
    let principalKind: 'owner' | 'share-viewer' = 'owner'
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: principalKind } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    const botA = pool.createBot({ name: 'BotA', backend: 'stop-a', defaultCwd: dir })
    const botB = pool.createBot({ name: 'BotB', backend: 'stop-b', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const ownedChat = await pool.start(dir, undefined, { ownerSessionId: 'session-owner-1', direct: true })
    const group = pool.createGroup({
      name: 'ParallelStop',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // Non-owner and owned sessions MUST be rejected fail-closed.
    principalKind = 'share-viewer'
    await expect(panel.workbenchStopChat(chatA.chatId)).rejects.toThrow(/owner peer/)
    principalKind = 'owner'
    await expect(panel.workbenchStopChat(ownedChat.chatId)).rejects.toThrow()

    writeFileSync(holdA, 'hold')
    writeFileSync(holdB, 'hold')
    const res = pool.postToGroupRoom(group.id, '@BotA @BotB run in parallel')
    await waitUntil(() =>
      pool.chatInfo(chatA.chatId)?.inFlight !== undefined
      && pool.chatInfo(chatB.chatId)?.inFlight !== undefined,
    )

    // Stop ONLY A while B stays held!
    const stopRes = await panel.workbenchStopChat(chatA.chatId)
    expect(stopRes.stopped).toBe(true)
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight === undefined)
    // B MUST STILL be running undisturbed!
    expect(pool.chatInfo(chatB.chatId)?.inFlight).toBeDefined()

    // Release B -> B finishes cleanly!
    unlinkSync(holdB)
    await Promise.all(res.wakes)
    if (existsSync(holdA)) unlinkSync(holdA)

    const replies = pool.readGroupPosts(group.id).filter(e => e.kind === 'reply')
    const replyB = replies.find(r => r.chatId === chatB.chatId)
    expect(replyB).toBeDefined()
    expect(replyB!.stopReason).toBe('completed')
    expect(replyB!.output).toContain('Bot B done')
    const replyA = replies.find(r => r.chatId === chatA.chatId)
    expect(replyA?.stopReason).not.toBe('completed')
  })

  it('Round-3 ②③④ (Leading unknown @, masking, & revision lock): rejects leading @Tpyo, allows mid-body @types/react, masks quotes/>/@path, and enforces GroupRecord.revision via panel RPC', async () => {
    const dir = makeTempDir('d100-r3-guards-')
    const { pool } = makePool(dir)
    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: 'owner' } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    const botA = pool.createBot({ name: 'Alpha', defaultCwd: dir })
    const botB = pool.createBot({ name: 'Beta', defaultCwd: dir })
    const botC = pool.createBot({ name: 'Gamma', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const chatC = await pool.startBotChat(botC.id)

    const created = panel.workbenchCreateGroup({
      name: 'Guarded',
      hostChatId: chatB.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    expect(created.revision).toBe(1)

    // ② Leading unknown @Tpyo rejected via pool AND panel RemoteError('acp-resume/unknown-mention'), zero posts logged!
    expect(() => pool.postToGroupRoom(created.id, '@Tpyo fix this')).toThrow(GroupUnknownMentionError)
    try {
      await panel.workbenchPostGroupMessage(created.id, '@Tpyo fix this', 1)
      expect.unreachable('should reject leading unknown mention')
    } catch (error: unknown) {
      expect(Reflect.get(error as object, 'code')).toBe('acp-resume/unknown-mention')
      expect((Reflect.get(error as object, 'details') as { mention: string }).mention).toBe('Tpyo')
    }
    expect(pool.readGroupPosts(created.id)).toHaveLength(0)

    // ② + ③ Mid-body `@types/react` and masked `"@Alpha"`, `> @Alpha`, `@/path/to/Alpha`, fenced ```@Alpha``` do NOT reject and do NOT wake Alpha (only host Beta)!
    const maskedText = 'Install @types/react.\n```\n@Alpha\n```\n> @Alpha\n"@Alpha" and @/path/to/Alpha'
    const okPost = pool.postToGroupRoom(created.id, maskedText, { expectedRevision: 1 })
    expect(okPost.wokenChatIds).toEqual([chatB.chatId])
    expect(okPost.post.routedToHost).toBe(true)
    await Promise.all(okPost.wakes)
    expect(pool.turnEntries(chatA.chatId).filter(e => e.kind === 'turn')).toHaveLength(0)
    expect(pool.turnEntries(chatB.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

    // ④ Member add / host switch / member remove bump revision monotonically; stale expectedRevision rejected!
    const rev2 = panel.workbenchAddGroupMember(created.id, chatC.chatId)
    expect(rev2.revision).toBe(2)
    const rev3 = panel.workbenchUpdateGroup(created.id, { hostChatId: chatA.chatId })
    expect(rev3.revision).toBe(3)
    const rev4 = panel.workbenchRemoveGroupMember(created.id, chatC.chatId)
    expect(rev4.revision).toBe(4)

    const countBeforeStale = pool.readGroupPosts(created.id).length
    expect(() => pool.postToGroupRoom(created.id, 'stale post', { expectedRevision: 1 })).toThrow(GroupRevisionMismatchError)
    try {
      await panel.workbenchPostGroupMessage(created.id, 'stale post', 2)
      expect.unreachable('should reject stale revision')
    } catch (error: unknown) {
      expect(Reflect.get(error as object, 'code')).toBe('acp-resume/group-revision-mismatch')
    }
    expect(pool.readGroupPosts(created.id)).toHaveLength(countBeforeStale)

    // Posting with up-to-date revision 4 succeeds (D103 Node 15: Beta was the last completed replier so unmentioned follow-up targets Beta)!
    const fresh = pool.postToGroupRoom(created.id, 'fresh post', { expectedRevision: 4 })
    expect(fresh.wokenChatIds).toEqual([chatB.chatId])
    expect(fresh.post.routedToLastReplier).toBe(true)
    await Promise.all(fresh.wakes)
  })

  it('Round-4 #1 (Blocking fix) & #5c & hostChatId guard: quick direct chat with backend-reported sessionTitle projects displayName as single source of truth and wakes on @; Bot name rejects `/`; non-string hostChatId rejects cleanly', async () => {
    const dir = makeTempDir('d100-r4-name-ssot-')
    const BACKEND_TITLE = '在终端运行 Sleep 命令'
    const titledBackend: BackendSpec = {
      name: 'titled-quick',
      description: 'Reports live session_info_update title',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: {
          MOCK_SESSION_TITLE: BACKEND_TITLE,
          MOCK_TEXT: 'Quick chat reply OK',
          MOCK_SESSION_STORE: join(dir, 'titled-store.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const { pool, registryPath } = makePool(dir, new Map([['titled-quick', titledBackend]]))
    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: 'owner' } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    // #5c: Bot name containing `/` MUST be rejected on create AND rename!
    expect(() => pool.createBot({ name: 'web/api', defaultCwd: dir })).toThrow(/must not contain "\/"/)
    await expect(panel.workbenchCreateBot({ name: 'fe/be', defaultCwd: dir, startChat: false })).rejects.toThrow(/must not contain "\/"/)
    const hostBot = pool.createBot({ name: 'HostBot', defaultCwd: dir })
    expect(() => pool.updateBot(hostBot.id, { name: 'host/slash' })).toThrow(/must not contain "\/"/)

    // #1: Start quick direct chat Q (no label, no botId) and run 1 turn so backend reports `BACKEND_TITLE`,
    // while registry `entry.title` stores the first-turn prompt (`只回复 OK，不要调用工具。`).
    const hostChat = await pool.startBotChat(hostBot.id)
    const quickChat = await pool.start(dir, undefined, { backend: 'titled-quick', direct: true })
    await pool.send(quickChat.chatId, '只回复 OK，不要调用工具。')
    // Also create a labeled quick direct chat L whose label differs from backend title -> label wins!
    const labeledQuick = await pool.start(dir, undefined, { backend: 'titled-quick', direct: true, label: 'QuickLabel' })
    await pool.send(labeledQuick.chatId, 'initial prompt')

    const grp = panel.workbenchCreateGroup({
      name: 'DirectRoom',
      hostChatId: hostChat.chatId,
      members: [{ chatId: hostChat.chatId }, { chatId: quickChat.chatId }, { chatId: labeledQuick.chatId }],
    })

    // Server projects canonical `displayName` in BOTH workbenchState & workbenchGroupPosts, NEVER persisting it to registry.json!
    const stateGrp = panel.workbenchState().groups.find(g => g.id === grp.id)!
    const postsGrp = panel.workbenchGroupPosts(grp.id).group
    expect(stateGrp.members.find(m => m.chatId === quickChat.chatId)?.displayName).toBe(BACKEND_TITLE)
    expect(postsGrp.members.find(m => m.chatId === quickChat.chatId)?.displayName).toBe(BACKEND_TITLE)
    expect(postsGrp.members.find(m => m.chatId === labeledQuick.chatId)?.displayName).toBe('QuickLabel')
    expect(readFileSync(registryPath, 'utf8')).not.toContain('"displayName"')

    // Mid-body `@在终端运行 Sleep 命令` wakes quickChat (NOT HostBot!)
    const mid = pool.postToGroupRoom(grp.id, `请 @${BACKEND_TITLE} 只回复 OK`)
    expect(mid.wokenChatIds).toEqual([quickChat.chatId])
    expect(mid.post.routedToHost).toBeUndefined()
    await Promise.all(mid.wakes)

    // Leading `@在终端运行 Sleep 命令` wakes quickChat (NOT rejected as unknown!)
    const lead = pool.postToGroupRoom(grp.id, `@${BACKEND_TITLE} 句首直达测试`)
    expect(lead.wokenChatIds).toEqual([quickChat.chatId])
    await Promise.all(lead.wakes)

    // Labeled quick direct chat wakes by its label (`@QuickLabel`), NOT backend title!
    const lbl = pool.postToGroupRoom(grp.id, '@QuickLabel 核对标签优先')
    expect(lbl.wokenChatIds).toEqual([labeledQuick.chatId])
    await Promise.all(lbl.wakes)

    // Non-string hostChatId returns clean fixed error (never raw `patch.hostChatId.trim is not a function`)!
    expect(() => panel.workbenchUpdateGroup(grp.id, { hostChatId: 123 as unknown as string })).toThrow(/must be a string/)
    expect(() => panel.workbenchUpdateGroup(grp.id, { hostChatId: 123 as unknown as string })).not.toThrow(/trim is not a function/)
  })

  it('D101-A (1:1 vs Group Room turn attribution & long 22k reply persistence): 1:1 turn has inFlight.groupId === undefined even after joining a group; room turn tags inFlight.groupId and persists full 22k reply; room-steered 1:1 turn writes reply back to the room', async () => {
    const dir = makeTempDir('d101-a-room-reply-')
    const holdFile = join(dir, 'hold.flag')
    const LONG_22K = `调研结论头段：${'A'.repeat(21_990)}`
    const { pool } = makePool(dir, undefined, {
      MOCK_PROMPT_HOLD: holdFile,
      MOCK_TEXT: LONG_22K,
      MOCK_SESSION_STORE: join(dir, 'store.json'),
    })
    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: 'owner' } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    const botA = pool.createBot({ name: 'Toolhub 主设计架构师', defaultCwd: dir })
    const botB = pool.createBot({ name: 'Toolhub 竞品分析架构师', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)

    // 1. Reproduce exact user timeline: start a 1:1 Bot turn BEFORE creating the group!
    writeFileSync(holdFile, 'hold')
    const soloTurn = pool.send(chatA.chatId, '现在我们要做一个背景了解')
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined)

    // Create the group while Bot A's 1:1 turn is STILL running -> inFlight.groupId MUST stay undefined!
    const grp = panel.workbenchCreateGroup({
      name: 'Toolhub专题',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    expect(pool.chatInfo(chatA.chatId)?.inFlight?.groupId).toBeUndefined()

    // Release 1:1 turn -> persists in turns/<chatA>.jsonl (22k chars), does NOT leak into groups/<grp>.jsonl!
    unlinkSync(holdFile)
    const soloResult = await soloTurn
    expect(soloResult.output.length).toBe(LONG_22K.length)
    expect(panel.workbenchGroupPosts(grp.id).entries).toHaveLength(0)

    // 2. Now post INSIDE the Group Room -> inFlight.groupId === grp.id while running, and full 22k reply lands in groups/<grp>.jsonl!
    writeFileSync(holdFile, 'hold')
    const roomPost = pool.postToGroupRoom(grp.id, '在群里汇总调研结论')
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined)
    expect(pool.chatInfo(chatA.chatId)?.inFlight?.groupId).toBe(grp.id)
    unlinkSync(holdFile)
    await Promise.all(roomPost.wakes)

    const afterRoom = panel.workbenchGroupPosts(grp.id).entries
    expect(afterRoom).toHaveLength(2)
    expect(afterRoom[0]!.kind).toBe('post')
    expect(afterRoom[1]!.kind).toBe('reply')
    if (afterRoom[1]!.kind === 'reply') {
      expect(afterRoom[1]!.stopReason).toBe('completed')
      expect(afterRoom[1]!.output.length).toBe(LONG_22K.length)
      expect(afterRoom[1]!.output).toContain('调研结论头段：')
    }

    // 3. Room-steered 1:1 turn: start a 1:1 turn, then steer `@Toolhub 主设计架构师` from the Group Room ->
    // inFlight.groupId upgrades to grp.id AND the settled reply IS persisted into groups/<grp>.jsonl!
    writeFileSync(holdFile, 'hold')
    const soloSteered = pool.send(chatA.chatId, 'standalone task 2')
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined)
    expect(pool.chatInfo(chatA.chatId)?.inFlight?.groupId).toBeUndefined()

    const steerPost = pool.postToGroupRoom(grp.id, '@Toolhub 主设计架构师 请把结果同步发到群里')
    expect(steerPost.steeredChatIds).toEqual([chatA.chatId])
    expect(pool.chatInfo(chatA.chatId)?.inFlight?.groupId).toBe(grp.id)

    unlinkSync(holdFile)
    await soloSteered
    await Promise.all(steerPost.wakes)

    const afterSteer = panel.workbenchGroupPosts(grp.id).entries
    const steerReply = afterSteer.find(e => e.kind === 'reply' && e.inReplyToSeq === steerPost.post.seq)
    expect(steerReply).toBeDefined()
    if (steerReply?.kind === 'reply') {
      expect(steerReply.stopReason).toBe('completed')
      expect(steerReply.output).toContain('调研结论头段：')
    }
  })
})
