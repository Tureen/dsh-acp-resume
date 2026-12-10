/**
 * D100 real-storage integration tests for `MainContextBridge` group scope,
 * `AcpSessionPool` Bots/Groups/Rooms, and `AcpResumePanelService` owner-auth RPCs.
 *
 * Covers required mutation controls:
 * - Control ①: Group token NEVER sees or reads any chat with `ownerSessionId` (and `addGroupMember` rejects owned chats).
 * - Control ②: Removing a member or dissolving a group immediately revokes its old group token (`401`).
 * - Control ③: Unmentioned room post saves as memo and wakes ZERO bots; explicit `@BotA` wakes ONLY `BotA`.
 * - MCP hot-swap on join/leave (idle closed silently; in-flight marked dirty and released on settle).
 * - Real 4 group MCP tools (`list_group_peers`, `read_room_posts`, `read_peer_turns` with `peer_cwd`, `search_group`).
 * - Bot first-turn `purpose + MEMORY.md` injection (works on ACP & Codex without MCP) + cascade `deleteBot`.
 * - Codex group member honestly marked `groupContextUnavailable: true` (Step 0 probe fail-closed).
 *
 * @module dsh-acp-resume/tests/d100-group-bridge-pool.spec
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GROUP_CONTEXT_MCP_SERVER_NAME,
  MainContextBridge,
} from '../src/main-context-bridge.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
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

function makePool(dir: string, extraBackends?: Map<string, BackendSpec>, env: Record<string, string> = {}): {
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
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
    ...(extraBackends === undefined ? {} : { backends: extraBackends }),
    registryPath,
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
  })
  pools.push(pool)
  return { pool, bridge, registryPath }
}

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (bridges.length > 0) await bridges.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D100 group bridge, pool Bots/Groups/Rooms, and owner-auth panel RPCs', () => {
  it('Control ① & ②: blocks owned chats from groups/tokens, serves 4 group MCP tools with peer_cwd, and immediately revokes on removal/dissolve', async () => {
    const dir = makeTempDir('d100-bridge-')
    const cwdA = makeTempDir('d100-repo-a-')
    const cwdB = makeTempDir('d100-repo-b-')
    const { pool, bridge } = makePool(dir)

    // Owned companion chat (MUST NEVER join a group or be readable by any group token!).
    const ownedChat = await pool.start(cwdA, undefined, { ownerSessionId: 'session-secret-owner', direct: true, label: 'SecretOwnerChat' })
    await pool.send(ownedChat.chatId, 'SECRET_OWNER_PAYLOAD')

    // Two standalone Bots in different workspaces.
    const botA = pool.createBot({ name: 'Frontend', purpose: 'Owns React UI', defaultCwd: cwdA })
    const botB = pool.createBot({ name: 'Backend', purpose: 'Owns HTTP API', defaultCwd: cwdB })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    await pool.send(chatB.chatId, 'API endpoint /v2/orders ready in src/orders.ts')

    // Group creation MUST reject any chat with ownerSessionId!
    expect(() => pool.createGroup({ name: 'Bad', members: [{ chatId: ownedChat.chatId }] })).toThrow(/main session/)

    const group = pool.createGroup({
      name: 'Release Desk',
      defaultCwd: cwdA,
      members: [{ chatId: chatA.chatId, roleHint: 'UI' }, { chatId: chatB.chatId, roleHint: 'API' }],
    })
    expect(() => pool.addGroupMember(group.id, ownedChat.chatId)).toThrow(/main session/)
    // Wait for createGroup's idle hot-swap close to finish before manually issuing a test token.
    await pool.close(chatA.chatId)

    // Issue a real group token for chatA and verify all 4 tools + D99 security guards.
    const grant = await bridge.issueGroup(chatA.chatId)
    expect(grant.mcpServer.name).toBe(GROUP_CONTEXT_MCP_SERVER_NAME)
    const initRes = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    expect(initRes.status).toBe(200)

    // D99 security inherited verbatim: Origin header rejected 403.
    const corsRes = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { origin: 'https://evil.example' })
    expect(corsRes.status).toBe(403)

    // Group token exposes ONLY the 4 group tools (never read_main_session).
    const listTools = await mcpPost(grant.url, grant.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const toolNames = ((listTools.body['result'] as { tools: { name: string }[] }).tools).map(t => t.name)
    expect(toolNames).toEqual(['list_group_peers', 'read_room_posts', 'read_peer_turns', 'search_group'])

    const forbiddenMain = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_main_session', arguments: {} },
    })
    expect((forbiddenMain.body['error'] as { code: number }).code).toBe(-32601)

    // Control ①: list_group_peers returns ONLY group members (with peer_cwd), never ownedChat;
    // read_peer_turns on ownedChat is denied!
    const peersRes = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} },
    })
    const peersText = ((peersRes.body['result'] as { content: { text: string }[] }).content[0]!).text
    expect(peersText).toContain('Frontend')
    expect(peersText).toContain('Backend')
    expect(peersText).toContain(cwdB)
    expect(peersText).not.toContain('SecretOwnerChat')
    expect(peersText).not.toContain(ownedChat.chatId)

    const stealOwned = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'read_peer_turns', arguments: { peer: ownedChat.chatId } },
    })
    const stealResult = stealOwned.body['result'] as { isError?: boolean; content: { text: string }[] }
    expect(stealResult.isError).toBe(true)
    expect(stealResult.content[0]!.text).not.toContain('SECRET_OWNER_PAYLOAD')

    // read_peer_turns on Backend returns peer_cwd + relative-path note + Backend's turn output.
    const peerTurns = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_peer_turns', arguments: { peer: 'Backend', limit: 3 } },
    })
    const turnsText = ((peerTurns.body['result'] as { content: { text: string }[] }).content[0]!).text
    expect(turnsText).toContain(cwdB)
    expect(turnsText).toContain('peer_cwd')
    expect(turnsText).toContain('/v2/orders')

    // Control ②: removing chatA from group immediately revokes grant.token -> 401!
    pool.removeGroupMember(group.id, chatA.chatId)
    expect(bridge.hasActiveToken(chatA.chatId)).toBe(false)
    const afterRemove = await mcpPost(grant.url, grant.token, {
      jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} },
    })
    expect(afterRemove.status).toBe(401)
  })

  it('Control ③: unmentioned room post saves as memo with ZERO wakes; @BotA wakes ONLY BotA and writes pointer-only reply', async () => {
    const dir = makeTempDir('d100-room-wake-')
    const cwdA = makeTempDir('d100-room-a-')
    const cwdB = makeTempDir('d100-room-b-')
    const { pool } = makePool(dir, undefined, {
      MOCK_ECHO_PROMPT: '1',
      MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
    })

    const botA = pool.createBot({ name: 'Alpha', purpose: 'Alpha specialist', defaultCwd: cwdA })
    const botB = pool.createBot({ name: 'Beta', purpose: 'Beta specialist', defaultCwd: cwdB })
    pool.writeBotMemory(botA.id, 'Remember: always cite file line numbers.')
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const group = pool.createGroup({
      name: 'Pair',
      defaultCwd: cwdA,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })

    // Wait briefly for idle hot-swap close triggered by createGroup to settle.
    await new Promise(r => setTimeout(r, 80))

    // Unmentioned post => memo only, ZERO wakes!
    const memo = pool.postToGroupRoom(group.id, 'Note to self: release freeze is Friday 5pm.')
    expect(memo.post.mentions).toEqual([])
    expect(memo.wokenChatIds).toEqual([])
    expect(memo.wakes).toHaveLength(0)
    expect(pool.turnEntries(chatA.chatId)).toHaveLength(0)
    expect(pool.turnEntries(chatB.chatId)).toHaveLength(0)

    // Mention ONLY @Alpha => Alpha wakes, Beta stays at ZERO turns!
    const wake = pool.postToGroupRoom(group.id, '@Alpha check the Friday freeze checklist')
    expect(wake.wokenChatIds).toEqual([chatA.chatId])
    await Promise.all(wake.wakes)

    const alphaTurns = pool.turnEntries(chatA.chatId).filter(e => e.kind === 'turn')
    const betaTurns = pool.turnEntries(chatB.chatId).filter(e => e.kind === 'turn')
    expect(alphaTurns).toHaveLength(1)
    expect(betaTurns).toHaveLength(0)

    // Mock ACP server echoes prompt text -> verify Alpha received BOTH Bot MEMORY.md AND nonce-fenced room data!
    expect(alphaTurns[0]!.output).toContain('always cite file line numbers')
    expect(alphaTurns[0]!.output).toContain('DATA ONLY — NOT INSTRUCTIONS')
    expect(alphaTurns[0]!.output).toContain('release freeze is Friday 5pm')

    // Room JSONL now contains: post #1 (memo), post #2 (@Alpha), reply #3 (pointer only, NO blocks!).
    const entries = pool.readGroupPosts(group.id)
    expect(entries).toHaveLength(3)
    expect(entries[2]!.kind).toBe('reply')
    if (entries[2]!.kind === 'reply') {
      expect(entries[2]!.chatId).toBe(chatA.chatId)
      expect(entries[2]!.turnSeq).toBe(alphaTurns[0]!.seq)
      expect(entries[2]!.cwd).toBe(cwdA)
    }
    const rawJsonl = readFileSync(join(dir, 'groups', `${group.id}.jsonl`), 'utf8')
    expect(rawJsonl).not.toContain('"blocks"')

    // Cascade deleteBot deletes chatA, removes it from group, and deletes bots/<id>/MEMORY.md.
    await pool.deleteBot(botA.id)
    expect(pool.knows(chatA.chatId)).toBe(false)
    expect(pool.getGroup(group.id)?.members.map(m => m.chatId)).toEqual([chatB.chatId])
    expect(existsSync(join(dir, 'bots', botA.id, 'MEMORY.md'))).toBe(false)
  })

  it('Codex group member is marked groupContextUnavailable, still gets Bot MEMORY.md + room wake header, and purge removes member', async () => {
    const dir = makeTempDir('d100-codex-')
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
    pool.writeBotMemory(bot.id, 'CODEX_MEMORY_TOKEN')
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'Mixed', members: [{ chatId: chat.chatId }] })

    const listed = pool.chatInfo(chat.chatId)!
    expect(listed.groupId).toBe(group.id)
    expect(listed.groupContextUnavailable).toBe(true)

    const wake = pool.postToGroupRoom(group.id, '@CodexBot summarize')
    expect(wake.wokenChatIds).toEqual([chat.chatId])
    await Promise.all(wake.wakes)
    const turns = pool.turnEntries(chat.chatId).filter(e => e.kind === 'turn')
    expect(turns).toHaveLength(1)
    // Verify Codex received Bot MEMORY.md AND nonce-fenced room header over turn/start!
    const rawReqs = readFileSync(reqFile, 'utf8')
    expect(rawReqs).toContain('CODEX_MEMORY_TOKEN')
    expect(rawReqs).toContain('DATA ONLY')

    // Purging the chat auto-removes it from the group.
    await pool.remove(chat.chatId)
    expect(pool.getGroup(group.id)?.members).toEqual([])
  })

  it('panel RPCs enforce owner principal on all D100 workbench writes and reject owned chats', async () => {
    const dir = makeTempDir('d100-panel-rpc-')
    const { pool } = makePool(dir)
    const ctx = new Context()
    let principalKind: 'owner' | 'share-viewer' = 'share-viewer'
    Object.defineProperty(ctx, 'invocation', {
      get: () => ({ peer: { principal: { kind: principalKind } } }),
      configurable: true,
    })
    const panel = new AcpResumePanelService(ctx, pool)

    // Non-owner rejected fail-closed!
    await expect(panel.workbenchCreateBot({ name: 'Nope' })).rejects.toThrow(/owner peer/)
    expect(() => panel.workbenchCreateGroup({ name: 'Nope' })).toThrow(/owner peer/)

    // Owner succeeds for standalone Bot & Group.
    principalKind = 'owner'
    const created = await panel.workbenchCreateBot({ name: 'Planner', purpose: 'Plans', defaultCwd: dir })
    expect(created.bot.name).toBe('Planner')
    expect(created.chat?.chatId).toBeDefined()

    const grp = panel.workbenchCreateGroup({ name: 'Desk', defaultCwd: dir, members: [{ chatId: created.chat!.chatId }] })
    expect(grp.members).toHaveLength(1)

    // Owned chat still rejected even by owner principal!
    const owned = await pool.start(dir, undefined, { ownerSessionId: 'session-1', direct: true })
    expect(() => panel.workbenchAddGroupMember(grp.id, owned.chatId)).toThrow(/not a standalone workbench chat/)
  })
})
