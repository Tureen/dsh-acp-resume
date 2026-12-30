/**
 * D206: Codex group & companion loopback MCP integration (structured auto-handoff)
 * and native `turn/steer` live steering tests.
 *
 * Covers:
 * 1. `buildCodexMcpSpawnConfig` pure unit + security (single bridge, dual-bridge env scoping,
 *    zero secret on argv, fail-closed name validation, non-stdio skip).
 * 2. Real compiled `lib/mcp-main-session-shim.js` subprocess E2E with custom token/URL env var names
 *    (`argv[2]` / `argv[3]`) and immediate -32001 revocation fail-closed.
 * 3. Codex group Bot E2E: mounts `-c mcp_servers.dsh_group_context.*`, invokes real `propose_handoff`
 *    through `MainContextBridge`, auto-approves under group auto policy (`origin: 'tool'`,
 *    `approvedBy: 'policy'`), revokes + recycles on `removeGroupMember`, and re-mounts on re-join.
 * 4. Codex owner-bound Bot in group (dual-bridge `dsh_main_session` + `dsh_group_context`) with
 *    distinct env vars and zero token leakage on argv.
 * 5. Codex native `turn/steer` hardening: `turnIdReady` startup-window wait, server `-32600`
 *    "no active turn to steer" normalization + `turn-ended` queue fallback, Focus Direct &
 *    `replyGroupUserAsk` live steer, and attachment queue fallback.
 *
 * @module dsh-acp-resume/tests/d206-codex-mcp-and-steer.spec
 */
import { spawn as childSpawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCodexMcpSpawnConfig,
  openCodexConnection,
  type CodexConnectionSpec,
} from '../src/connection-codex.js'
import {
  GROUP_CONTEXT_MCP_SERVER_NAME,
  MAIN_SESSION_MCP_SERVER_NAME,
  MainContextBridge,
} from '../src/main-context-bridge.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const MOCK_CODEX = resolve(import.meta.dirname, 'mock-codex-server.ts')
const COMPILED_SHIM = resolve(import.meta.dirname, '../lib/mcp-main-session-shim.js')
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
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        try {
          resolveReq({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> })
        } catch {
          resolveReq({ status: res.statusCode ?? 0, body: { raw: text } })
        }
      })
    })
    req.on('error', reject)
    req.end(raw)
  })
}

async function waitUntil(pred: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error('waitUntil timed out')
}

interface CapturedSpawn {
  command: string
  args: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}

function makeCapturingSpawn(captures: CapturedSpawn[]): typeof nodeSpawn {
  return (spec) => {
    const argv = Array.isArray(spec.argv) ? spec.argv : []
    captures.push({ command: argv[0] ?? '', args: argv.slice(1), env: { ...(spec.env ?? {}) } })
    return nodeSpawn(spec)
  }
}

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (bridges.length > 0) await bridges.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D206: Codex group & companion MCP + native turn/steer', () => {
  it('buildCodexMcpSpawnConfig maps stdio servers to -c overrides, scopes dual-bridge env vars, and never leaks tokens into argv', () => {
    const companionToken = 'SECRET_COMPANION_TOKEN_99887766'
    const groupToken = 'SECRET_GROUP_TOKEN_11223344'
    const baseEnv: Record<string, string | undefined> = { PATH: '/usr/bin' }

    // 1. Single group bridge
    const single = buildCodexMcpSpawnConfig([
      {
        name: GROUP_CONTEXT_MCP_SERVER_NAME,
        command: '/usr/local/bin/node',
        args: ['/pkg/lib/mcp-main-session-shim.js'],
        env: [
          { name: 'DSH_MAIN_CTX_URL', value: 'http://127.0.0.1:41001/mcp' },
          { name: 'DSH_MAIN_CTX_TOKEN', value: groupToken },
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        ],
      },
    ], baseEnv)

    const joinedSingleArgs = single.args.join(' ')
    expect(joinedSingleArgs).not.toContain(groupToken)
    expect(joinedSingleArgs).toContain('mcp_servers.dsh_group_context.command="/usr/local/bin/node"')
    expect(joinedSingleArgs).toContain('mcp_servers.dsh_group_context.args=["/pkg/lib/mcp-main-session-shim.js"]')
    expect(joinedSingleArgs).toContain('mcp_servers.dsh_group_context.env_vars=["DSH_MAIN_CTX_URL","DSH_MAIN_CTX_TOKEN","ELECTRON_RUN_AS_NODE"]')
    expect(single.env?.['DSH_MAIN_CTX_TOKEN']).toBe(groupToken)
    expect(single.env?.['DSH_MAIN_CTX_URL']).toBe('http://127.0.0.1:41001/mcp')

    // 2. Dual bridge (companion + group) — auto-scopes colliding token/url env vars without touching argv secrets
    const dual = buildCodexMcpSpawnConfig([
      {
        name: MAIN_SESSION_MCP_SERVER_NAME,
        command: '/usr/local/bin/node',
        args: ['/pkg/lib/mcp-main-session-shim.js'],
        env: [
          { name: 'DSH_MAIN_CTX_URL', value: 'http://127.0.0.1:41001/mcp' },
          { name: 'DSH_MAIN_CTX_TOKEN', value: companionToken },
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        ],
      },
      {
        name: GROUP_CONTEXT_MCP_SERVER_NAME,
        command: '/usr/local/bin/node',
        args: ['/pkg/lib/mcp-main-session-shim.js'],
        env: [
          { name: 'DSH_MAIN_CTX_URL', value: 'http://127.0.0.1:41002/mcp' },
          { name: 'DSH_MAIN_CTX_TOKEN', value: groupToken },
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        ],
      },
      // Non-stdio server must be skipped safely
      { type: 'http', name: 'remote_http', url: 'https://example.com/mcp', headers: [] },
    ], baseEnv)

    const joinedDualArgs = dual.args.join(' ')
    expect(joinedDualArgs).not.toContain(companionToken)
    expect(joinedDualArgs).not.toContain(groupToken)
    expect(joinedDualArgs).not.toContain('remote_http')
    expect(joinedDualArgs).toContain('mcp_servers.dsh_main_session.env_vars=["DSH_MAIN_CTX_URL","DSH_MAIN_CTX_TOKEN","ELECTRON_RUN_AS_NODE"]')
    expect(joinedDualArgs).toContain('mcp_servers.dsh_group_context.args=["/pkg/lib/mcp-main-session-shim.js","DSH_CTX_TOKEN_DSH_GROUP_CONTEXT","DSH_CTX_URL_DSH_GROUP_CONTEXT"]')
    expect(joinedDualArgs).toContain('mcp_servers.dsh_group_context.env_vars=["DSH_CTX_URL_DSH_GROUP_CONTEXT","DSH_CTX_TOKEN_DSH_GROUP_CONTEXT","ELECTRON_RUN_AS_NODE"]')
    expect(dual.env?.['DSH_MAIN_CTX_TOKEN']).toBe(companionToken)
    expect(dual.env?.['DSH_CTX_TOKEN_DSH_GROUP_CONTEXT']).toBe(groupToken)
    expect(dual.env?.['DSH_CTX_URL_DSH_GROUP_CONTEXT']).toBe('http://127.0.0.1:41002/mcp')

    // 3. Invalid server name skipped fail-closed (never injected into -c args)
    const invalid = buildCodexMcpSpawnConfig([
      { name: 'bad.name;rm', command: '/usr/bin/true', args: [], env: [] },
    ], baseEnv)
    expect(invalid.args).toEqual([])
  })

  it('real compiled mcp-main-session-shim.js reads custom token/URL env var names (argv[2]/argv[3]) and fails closed after revocation', async () => {
    const dir = makeTempDir('d206-shim-')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)
    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: 'CodexShim', defaultCwd: dir })
    const botB = pool.createBot({ name: 'Reviewer', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    pool.createGroup({
      name: 'ShimGroup',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    const grant = await bridge.issueGroup(chatA.chatId, { toolNaming: 'bare' })
    expect(existsSync(COMPILED_SHIM)).toBe(true)

    // Spawn the real compiled JS shim with custom token/URL env var names (default DSH_MAIN_CTX_TOKEN intentionally unset!)
    const child = childSpawn(
      process.execPath,
      [COMPILED_SHIM, 'DSH_CTX_TOKEN_DSH_GROUP_CONTEXT', 'DSH_CTX_URL_DSH_GROUP_CONTEXT'],
      {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env['PATH'],
          ELECTRON_RUN_AS_NODE: '1',
          DSH_CTX_TOKEN_DSH_GROUP_CONTEXT: grant.token,
          DSH_CTX_URL_DSH_GROUP_CONTEXT: grant.url,
        },
      },
    )

    const lines = createInterface({ input: child.stdout! })
    const nextLine = (): Promise<Record<string, unknown>> => new Promise((res, rej) => {
      const onLine = (l: string): void => {
        lines.off('close', onClose)
        res(JSON.parse(l) as Record<string, unknown>)
      }
      const onClose = (): void => { rej(new Error('shim closed early')) }
      lines.once('line', onLine)
      lines.once('close', onClose)
    })

    try {
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`)
      const initReply = await nextLine()
      expect(initReply['id']).toBe(1)
      expect((initReply['result'] as Record<string, unknown>)['protocolVersion']).toBeTruthy()

      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })}\n`)
      const callReply = await nextLine()
      expect(callReply['id']).toBe(2)
      expect(JSON.stringify(callReply['result'])).toContain('Reviewer')

      // Revoke the grant -> next call MUST return JSON-RPC -32001 error (fail-closed)
      bridge.revoke(chatA.chatId)
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_group_peers', arguments: {} } })}\n`)
      const revokedReply = await nextLine()
      expect(revokedReply['id']).toBe(3)
      expect((revokedReply['error'] as Record<string, unknown>)['code']).toBe(-32001)
    } finally {
      child.stdin!.end()
      await new Promise<void>(r => { child.once('exit', () => r()) })
    }
  })

  it('Codex group Bot mounts group MCP, proposes structured handoff that auto-approves under group policy, and revokes/recycles on membership changes', async () => {
    const dir = makeTempDir('d206-codex-group-')
    const codexCaptures: CapturedSpawn[] = []
    const codexHold = join(dir, 'codex-hold.flag')
    const codexReady = join(dir, 'codex-ready.flag')
    const codexReqFile = join(dir, 'codex-reqs.log')

    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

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
          MOCK_REQUEST_FILE: codexReqFile,
          MOCK_SESSION_STORE: join(dir, 'codex-threads.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: makeCapturingSpawn(codexCaptures),
      },
    }

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_TEXT: 'reviewer ack', MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', codexBackend]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botCodex = pool.createBot({ name: 'CodexDev', purpose: 'Implements features', backend: 'codex', defaultCwd: dir })
    const botReviewer = pool.createBot({ name: 'Reviewer', purpose: 'Reviews code', defaultCwd: dir })
    const chatCodex = await pool.startBotChat(botCodex.id)
    const chatReviewer = await pool.startBotChat(botReviewer.id)

    // Standalone spawn had NO group MCP override
    expect(codexCaptures).toHaveLength(1)
    expect(codexCaptures[0]!.args.join(' ')).not.toContain('mcp_servers.dsh_group_context')

    const group = pool.createGroup({
      name: 'AutoShip',
      hostChatId: chatCodex.chatId,
      members: [{ chatId: chatCodex.chatId }, { chatId: chatReviewer.chatId }],
    })
    // Enable default auto-all policy (D199) so structured tool handoffs auto-approve!
    pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
    await new Promise(r => setTimeout(r, 80))

    // Wake CodexDev while holding the turn open so we can invoke propose_handoff via its live MCP token
    writeFileSync(codexHold, 'hold')
    const wake = pool.postToGroupRoom(group.id, '@CodexDev finish work and hand off to Reviewer')
    await waitUntil(() => existsSync(codexReady) && pool.chatInfo(chatCodex.chatId)?.inFlight !== undefined)

    // Second spawn (after join recycle) MUST mount dsh_group_context with token strictly in env, ZERO in argv!
    expect(codexCaptures).toHaveLength(2)
    const groupSpawn = codexCaptures[1]!
    const groupToken = groupSpawn.env['DSH_MAIN_CTX_TOKEN']
    const groupUrl = groupSpawn.env['DSH_MAIN_CTX_URL']
    expect(groupToken).toBeTruthy()
    expect(groupUrl).toBeTruthy()
    expect(groupSpawn.args.join(' ')).toContain('mcp_servers.dsh_group_context.command=')
    expect(groupSpawn.args.join(' ')).not.toContain(groupToken!)
    expect(pool.chatInfo(chatCodex.chatId)?.groupContextUnavailable).toBeFalsy()

    // Developer instructions MUST be carried directly on the `thread/resume` JSON payload (kills D207 M4 mutation)
    const resumeLine = readFileSync(codexReqFile, 'utf8')
      .split('\n')
      .find(l => l.startsWith('thread/resume '))
    expect(resumeLine).toBeTruthy()
    const resumeParams = JSON.parse(resumeLine!.slice('thread/resume '.length)) as { developerInstructions?: string }
    expect(typeof resumeParams.developerInstructions).toBe('string')
    expect(resumeParams.developerInstructions).toContain('propose_handoff')
    expect(resumeParams.developerInstructions).not.toContain('Group MCP tools are NOT attached')

    // Simulate Codex calling propose_handoff over the real loopback MCP bridge during its turn
    const handoffRes = await mcpPost(groupUrl!, groupToken!, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'propose_handoff',
        arguments: {
          target: 'Reviewer',
          summary: 'Review Codex changes',
          context: 'Implemented D206 cleanly.',
        },
      },
    })
    expect(handoffRes.status).toBe(200)
    expect(JSON.stringify(handoffRes.body)).not.toContain('"isError":true')

    // Release CodexDev's turn -> settlement MUST auto-approve the structured handoff and wake Reviewer!
    unlinkSync(codexHold)
    await Promise.all(wake.wakes)

    await waitUntil(() => {
      const posts = pool.readGroupPosts(group.id)
      return posts.some(e => e.kind === 'reply' && e.chatId === chatReviewer.chatId && e.stopReason === 'completed')
    })

    const handoffs = pool.reconcileGroupHandoffs(group.id)
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0]!.origin).toBe('tool')
    expect(handoffs[0]!.state).toBe('approved')
    expect(handoffs[0]!.approvalMode).toBe('auto-policy')

    // Remove CodexDev from group -> token immediately revoked (401) AND next standalone turn has ZERO group MCP!
    pool.removeGroupMember(group.id, chatCodex.chatId)
    const afterRemove = await mcpPost(groupUrl!, groupToken!, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'list_group_peers', arguments: {} },
    })
    expect(afterRemove.status).toBe(401)

    await new Promise(r => setTimeout(r, 80))
    await pool.send(chatCodex.chatId, 'standalone after removal')
    expect(codexCaptures).toHaveLength(3)
    expect(codexCaptures[2]!.args.join(' ')).not.toContain('mcp_servers.dsh_group_context')
    expect(codexCaptures[2]!.env['DSH_MAIN_CTX_TOKEN']).toBeUndefined()
  })

  it('owner-bound Codex Bot in a group mounts BOTH dsh_main_session and dsh_group_context with scoped env vars and zero argv secret', async () => {
    const dir = makeTempDir('d206-dual-bridge-')
    const codexCaptures: CapturedSpawn[] = []

    const bridge = new MainContextBridge(
      () => [{ role: 'user', seq: 1, text: 'main session hello' }],
      { preCleaned: true },
    )
    bridges.push(bridge)

    const codexBackend: BackendSpec = {
      name: 'codex',
      description: 'Mock Codex',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'codex-threads.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: makeCapturingSpawn(codexCaptures),
      },
    }

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', codexBackend]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    // Start companion direct Codex chat (owner-bound), promote to Bot, then add to a group
    const companion = await pool.start(dir, undefined, { backend: 'codex', ownerSessionId: 'main-sess-1', direct: true })
    expect(codexCaptures).toHaveLength(1)
    expect(codexCaptures[0]!.args.join(' ')).toContain('mcp_servers.dsh_main_session.command=')
    expect(codexCaptures[0]!.args.join(' ')).not.toContain('mcp_servers.dsh_group_context')

    const promoted = pool.promoteChatToBot(companion.chatId, { name: 'OwnerCodex', purpose: 'Dual bridge bot' })
    expect(promoted.chat.chatId).toBe(companion.chatId)

    const group = pool.createGroup({
      name: 'DualGroup',
      hostChatId: companion.chatId,
      members: [{ chatId: companion.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    const wake = pool.postToGroupRoom(group.id, '@OwnerCodex check dual bridge')
    await Promise.all(wake.wakes)

    expect(codexCaptures).toHaveLength(2)
    const dualSpawn = codexCaptures[1]!
    const companionToken = dualSpawn.env['DSH_MAIN_CTX_TOKEN']
    const groupToken = dualSpawn.env['DSH_CTX_TOKEN_DSH_GROUP_CONTEXT']
    const url = dualSpawn.env['DSH_MAIN_CTX_URL']
    expect(companionToken).toBeTruthy()
    expect(groupToken).toBeTruthy()
    expect(companionToken).not.toBe(groupToken)
    expect(dualSpawn.args.join(' ')).toContain('mcp_servers.dsh_main_session.command=')
    expect(dualSpawn.args.join(' ')).toContain('mcp_servers.dsh_group_context.command=')
    expect(dualSpawn.args.join(' ')).toContain('DSH_CTX_TOKEN_DSH_GROUP_CONTEXT')
    expect(dualSpawn.args.join(' ')).not.toContain(companionToken!)
    expect(dualSpawn.args.join(' ')).not.toContain(groupToken!)

    // Both tokens work independently on MainContextBridge
    const mainRead = await mcpPost(url!, companionToken!, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'read_main_session', arguments: {} },
    })
    expect(mainRead.status).toBe(200)
    expect(JSON.stringify(mainRead.body)).toContain('main session hello')

    const groupRead = await mcpPost(url!, groupToken!, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_group_peers', arguments: {} },
    })
    expect(groupRead.status).toBe(200)
    expect(JSON.stringify(groupRead.body)).toContain('OwnerCodex')
  })

  it('connection-codex steer awaits turnIdReady during turn/start startup window and maps server -32600 turn-ended to { queued: false }', async () => {
    const dir = makeTempDir('d206-codex-steer-edge-')
    const holdFile = join(dir, 'hold.flag')
    const steerFile = join(dir, 'steers.log')

    // Subcase A: delayed turn/start reply (150ms) -> steer issued 25ms into prompt() awaits turnIdReady and succeeds!
    const specDelay: CodexConnectionSpec = {
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: {
        MOCK_PROMPT_HOLD: holdFile,
        MOCK_STEER_FILE: steerFile,
        MOCK_CODEX_START_REPLY_DELAY_MS: '150',
      },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    }
    const connDelay = await openCodexConnection(specDelay, { mode: 'new' })
    try {
      expect(connDelay.steerMode).toBe('ext')
      writeFileSync(holdFile, 'hold')
      const ac = new AbortController()
      const turnPromise = connDelay.prompt([{ type: 'text', text: 'first turn' }], ac.signal)
      await new Promise(r => setTimeout(r, 25))
      const steerRes = await connDelay.steer('early startup steer')
      expect(steerRes.queued).toBe(true)
      expect(steerRes.messageId).toBeTruthy()
      expect(readFileSync(steerFile, 'utf8')).toContain('early startup steer')
      unlinkSync(holdFile)
      const turnRes = await turnPromise
      expect(turnRes.stopReason).toBe('completed')
    } finally {
      await connDelay.dispose()
    }

    // Subcase B: server returns -32600 "no active turn to steer" -> steer returns { queued: false } (no unhandled rejection)
    const holdFile2 = join(dir, 'hold2.flag')
    const readyFile2 = join(dir, 'ready2.flag')
    const specEnded: CodexConnectionSpec = {
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: {
        MOCK_PROMPT_HOLD: holdFile2,
        MOCK_READY_FILE: readyFile2,
        MOCK_CODEX_STEER_TURN_ENDED: '1',
      },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    }
    const connEnded = await openCodexConnection(specEnded, { mode: 'new' })
    try {
      writeFileSync(holdFile2, 'hold')
      const ac = new AbortController()
      const turnPromise = connEnded.prompt([{ type: 'text', text: 'ending turn' }], ac.signal)
      await waitUntil(() => existsSync(readyFile2))
      const steerRes = await connEnded.steer('late steer')
      expect(steerRes).toEqual({ queued: false })
      unlinkSync(holdFile2)
      await turnPromise
    } finally {
      await connEnded.dispose()
    }
  })

  it('Codex supports Focus Direct live steer, replyGroupUserAsk live steer, -32600 queue fallback, and attachment queue fallback', async () => {
    const dir = makeTempDir('d206-pool-steer-')
    const holdFile = join(dir, 'hold.flag')
    const readyFile = join(dir, 'ready.flag')
    const steerFile = join(dir, 'steers.log')
    const endedHold = join(dir, 'ended-hold.flag')
    const endedReady = join(dir, 'ended-ready.flag')
    const codexCaptures: CapturedSpawn[] = []

    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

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
          MOCK_PROMPT_HOLD: holdFile,
          MOCK_READY_FILE: readyFile,
          MOCK_STEER_FILE: steerFile,
          MOCK_SESSION_STORE: join(dir, 'codex-threads.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: makeCapturingSpawn(codexCaptures),
      },
    }
    const codexRaceBackend: BackendSpec = {
      name: 'codex-race',
      description: 'Mock Codex simulating -32600 no active turn to steer',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: {
          MOCK_PROMPT_HOLD: endedHold,
          MOCK_READY_FILE: endedReady,
          MOCK_CODEX_STEER_TURN_ENDED: '1',
          MOCK_SESSION_STORE: join(dir, 'codex-race-threads.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', codexBackend], ['codex-race', codexRaceBackend]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botCodex = pool.createBot({ name: 'CodexLive', backend: 'codex', defaultCwd: dir })
    const botRace = pool.createBot({ name: 'CodexRace', backend: 'codex-race', defaultCwd: dir })
    const chatCodex = await pool.startBotChat(botCodex.id)
    const chatRace = await pool.startBotChat(botRace.id)
    const group = pool.createGroup({
      name: 'SteerOps',
      hostChatId: chatCodex.chatId,
      members: [{ chatId: chatCodex.chatId }, { chatId: chatRace.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // 1. Focus Direct live steer on running Codex Bot
    writeFileSync(holdFile, 'hold')
    const directTurn = pool.send(chatCodex.chatId, 'long focus direct turn')
    await waitUntil(() => existsSync(readyFile) && pool.chatInfo(chatCodex.chatId)?.inFlight !== undefined)
    const focusSteer = pool.steerFocusDirect(group.id, chatCodex.chatId, 'focus direct live steer')
    expect(focusSteer.post.steered).toBe(true)
    await focusSteer.wake
    expect(readFileSync(steerFile, 'utf8')).toContain('focus direct live steer')

    // 2. D209: File attachments are now natively accepted and forwarded over Codex `turn/steer`!
    const savedFile = pool.saveGroupFile(group.id, {
      name: 'note.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('attachment body').toString('base64'),
    })
    const fileSteer = pool.postToGroupRoom(group.id, '@CodexLive with file', {
      files: [savedFile],
    })
    expect(fileSteer.steeredChatIds).toContain(chatCodex.chatId)
    await Promise.all(fileSteer.wakes)
    expect(readFileSync(steerFile, 'utf8')).toContain('attachment body')

    // 3. `replyGroupUserAsk` on busy Codex Bot natively steers via `turn/steer`!
    const lastSpawn = codexCaptures.at(-1)!
    const askRes = await mcpPost(lastSpawn.env['DSH_MAIN_CTX_URL']!, lastSpawn.env['DSH_MAIN_CTX_TOKEN']!, {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'ask_user',
        arguments: { question: 'Proceed with option A?', options: ['Option A', 'Option B'] },
      },
    })
    expect(askRes.status).toBe(200)
    const askEntry = pool.readGroupPosts(group.id).find(e => e.kind === 'user-ask' && e.state === 'pending')
    expect(askEntry?.kind === 'user-ask').toBe(true)
    const replyAsk = pool.replyGroupUserAsk({
      groupId: group.id,
      askId: askEntry!.kind === 'user-ask' ? askEntry!.askId : '',
      text: 'Option A',
    })
    expect(replyAsk.post?.steered).toBe(true)
    await Promise.all(replyAsk.wakes)
    expect(readFileSync(steerFile, 'utf8')).toContain('Option A')

    unlinkSync(holdFile)
    await directTurn

    // 4. Server -32600 "no active turn to steer" on @CodexRace -> transitions cleanly to queued delivery (not failed!)
    writeFileSync(endedHold, 'hold')
    const raceTurn = pool.postToGroupRoom(group.id, '@CodexRace start race turn')
    await waitUntil(() => existsSync(endedReady) && pool.chatInfo(chatRace.chatId)?.inFlight !== undefined)
    const raceSteer = pool.postToGroupRoom(group.id, '@CodexRace steer hits turn-ended')
    expect(raceSteer.steeredChatIds).toEqual([chatRace.chatId])
    await Promise.all(raceSteer.wakes)
    // Because mock returned -32600, runPostSteer converted it into a queued send to drain after the turn completes!
    expect(pool.queuedSendsFor(chatRace.chatId).length).toBe(1)
    unlinkSync(endedHold)
    await Promise.all(raceTurn.wakes)
    // Wait for queued follow-up turn to drain and complete
    await waitUntil(() => pool.queuedSendsFor(chatRace.chatId).length === 0 && pool.chatInfo(chatRace.chatId)?.inFlight === undefined)
    expect(pool.turnEntries(chatRace.chatId).filter(e => e.kind === 'turn')).toHaveLength(2)
  })

  it('D207 M1: standalone Codex direct steerDirectBounded queues on -32600 declined and drains automatically (both while busy and when already idle)', async () => {
    const dir = makeTempDir('d207-m1-direct-declined-')
    const holdFile = join(dir, 'hold.flag')
    const readyFile = join(dir, 'ready.flag')

    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    const codexRaceBackend: BackendSpec = {
      name: 'codex-race',
      description: 'Mock Codex simulating -32600 no active turn to steer',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: {
          MOCK_PROMPT_HOLD: holdFile,
          MOCK_READY_FILE: readyFile,
          MOCK_CODEX_STEER_TURN_ENDED: '1',
          MOCK_SESSION_STORE: join(dir, 'codex-direct-race.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex-race', codexRaceBackend]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    // Standalone (ungrouped) Codex Bot direct chat
    const bot = pool.createBot({ name: 'StandaloneCodex', backend: 'codex-race', defaultCwd: dir })
    const chat = await pool.startBotChat(bot.id)

    // Case A: Turn is busy when steerDirectBounded receives -32600 declined -> MUST return { kind: 'queued', item } with reason 'turn-ended' (never silently drop!)
    writeFileSync(holdFile, 'hold')
    const turn1 = pool.send(chat.chatId, 'first standalone turn')
    await waitUntil(() => existsSync(readyFile) && pool.chatInfo(chat.chatId)?.inFlight !== undefined)

    const steered = await pool.steerDirectBounded(chat.chatId, 'direct follow-up after -32600')
    expect(steered.kind).toBe('queued')
    if (steered.kind === 'queued') {
      expect(steered.item.reason).toBe('turn-ended')
      expect(steered.item.text).toBe('direct follow-up after -32600')
    }
    expect(pool.queuedSendsFor(chat.chatId)).toHaveLength(1)

    // Releasing turn 1 automatically drains the queued follow-up into turn 2 (with D135 user-post recorded)!
    unlinkSync(holdFile)
    await turn1
    await waitUntil(() => pool.queuedSendsFor(chat.chatId).length === 0 && pool.chatInfo(chat.chatId)?.inFlight === undefined && pool.turnEntries(chat.chatId).filter(e => e.kind === 'turn').length === 2)
    const entriesAfterA = pool.turnEntries(chat.chatId)
    expect(entriesAfterA.filter(e => e.kind === 'turn')).toHaveLength(2)
    expect(entriesAfterA.some(e => e.kind === 'user-post' && e.message === 'direct follow-up after -32600')).toBe(true)

    // Case B: Turn ALREADY settled right as steerDirectBounded runs -> turn-ended error still enqueues (allowIdle) and drains via microtask!
    const lateSteer = await pool.steerDirectBounded(chat.chatId, 'already-idle race follow-up')
    expect(lateSteer.kind).toBe('queued')
    if (lateSteer.kind === 'queued') {
      expect(lateSteer.item.reason).toBe('turn-ended')
    }
    await waitUntil(() => pool.turnEntries(chat.chatId).filter(e => e.kind === 'turn').length === 3 && pool.chatInfo(chat.chatId)?.inFlight === undefined)
    const entriesAfterB = pool.turnEntries(chat.chatId)
    expect(entriesAfterB.filter(e => e.kind === 'turn')).toHaveLength(3)
    expect(entriesAfterB.some(e => e.kind === 'user-post' && e.message === 'already-idle race follow-up')).toBe(true)
  })

  it('D207 L3-M3: openCodexConnection in probe and usage modes NEVER mounts mcpServers overrides or leaks tokens', async () => {
    const dir = makeTempDir('d207-m3-probe-no-mcp-')
    const captures: CapturedSpawn[] = []
    const secret = 'SECRET_SHOULD_NOT_APPEAR_IN_PROBE_OR_USAGE'
    const specWithMcp: CodexConnectionSpec = {
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: { PATH: process.env['PATH'] },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: makeCapturingSpawn(captures),
      mcpServers: [
        {
          name: GROUP_CONTEXT_MCP_SERVER_NAME,
          command: '/usr/local/bin/node',
          args: [COMPILED_SHIM],
          env: [
            { name: 'DSH_MAIN_CTX_URL', value: 'http://127.0.0.1:41001/mcp' },
            { name: 'DSH_MAIN_CTX_TOKEN', value: secret },
          ],
        },
      ],
    }

    const probeConn = await openCodexConnection(specWithMcp, { mode: 'probe' })
    await probeConn.dispose()
    const usageConn = await openCodexConnection(specWithMcp, { mode: 'usage' })
    await usageConn.dispose()

    expect(captures).toHaveLength(2)
    for (const c of captures) {
      expect(c.args.join(' ')).not.toContain('mcp_servers')
      expect(c.args.join(' ')).not.toContain(secret)
      expect(c.env['DSH_MAIN_CTX_TOKEN']).toBeUndefined()
      expect(c.env['DSH_MAIN_CTX_URL']).toBeUndefined()
    }
  })

  it('D207 L2 & L3-M8: Codex startup failure and dual-bridge partial issueGroup failure revoke all issued MCP tokens', async () => {
    const dir = makeTempDir('d207-l2-m8-revoke-')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    // Subcase A (L3-M8): openCodexConnection fails during initialize -> issued companion token MUST be revoked!
    const crashCodexBackend: BackendSpec = {
      name: 'codex-crash',
      description: 'Mock Codex crashing on initialize',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: { MOCK_CRASH_ON_INITIALIZE: '1' },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const okCodexBackend: BackendSpec = {
      name: 'codex',
      description: 'Mock Codex',
      protocol: 'codex',
      codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'codex-ok.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    }
    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex-crash', crashCodexBackend], ['codex', okCodexBackend]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    await expect(
      pool.start(dir, undefined, { backend: 'codex-crash', ownerSessionId: 'owner-crash', direct: true }),
    ).rejects.toThrow()
    expect(bridge.activeTokenCount).toBe(0)

    // Subcase B (L2): Dual-bridge (`mcpScope.kind === 'both'`) where `issueGroup` throws AFTER `issue` succeeded -> companion token MUST be revoked!
    const companion = await pool.start(dir, undefined, { backend: 'codex', ownerSessionId: 'owner-dual', direct: true })
    pool.promoteChatToBot(companion.chatId, { name: 'DualFailCodex' })
    const group = pool.createGroup({
      name: 'DualFailGroup',
      hostChatId: companion.chatId,
      members: [{ chatId: companion.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))
    expect(bridge.activeTokenCount).toBe(0)

    const origIssueGroup = bridge.issueGroup.bind(bridge)
    bridge.issueGroup = async () => { throw new Error('simulated issueGroup failure') }
    try {
      await expect(pool.send(companion.chatId, 'trigger dual connect')).rejects.toThrow(/simulated issueGroup failure/)
      // Companion token issued just before `issueGroup` threw MUST have been revoked by the try/catch!
      expect(bridge.hasActiveToken(companion.chatId)).toBe(false)
      expect(bridge.activeTokenCount).toBe(0)
    } finally {
      bridge.issueGroup = origIssueGroup
    }
    expect(group.id).toBeTruthy()
  })
})
