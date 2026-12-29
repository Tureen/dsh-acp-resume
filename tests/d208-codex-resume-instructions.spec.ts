/**
 * D208 (2.5.1): Codex legacy `thread/resume` instruction delivery & deferred tool namespace visibility.
 *
 * Covers the 3-layer defense verified against real `codex-cli 0.170.0`:
 * 1. `buildGroupTrustedSummary` line 1 advertises core MCP tools (`propose_handoff`, `ask_user`, tasks,
 *    boards, memory) and auto-approval handoff rules when `hasGroupMcp: true` (matching Codex's
 *    single-line deferred namespace summary in `<tools>`).
 * 2. `openCodexConnection` (`mode: 'load'`) sends `thread/inject_items(role: 'developer')` with an
 *    explicit `UPDATED GROUP CONTEXT` override immediately after `thread/resume` on first resume after
 *    restart/upgrade or summary change, dedupes identical-summary idle reconnects, and stays best-effort
 *    if a custom Codex server lacks `thread/inject_items`.
 * 3. `CODEX_GROUP_MCP_HANDOFF_REMINDER` is attached as a concise 1-line recency reminder on BOTH
 *    `turn-header` (`@` mention / Focus Direct / retry) AND `buildGroupHandoffPrompt` (handoff wakes)
 *    for Codex members with live group MCP, and omitted for ACP members or when group MCP is unavailable.
 *
 * @module dsh-acp-resume/tests/d208-codex-resume-instructions.spec
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CODEX_GROUP_MCP_HANDOFF_REMINDER,
  buildGroupHandoffPrompt,
  buildGroupTrustedSummary,
  buildGroupTurnHeaderResource,
} from '../src/bot-group-store.js'
import { openCodexConnection } from '../src/connection-codex.js'
import { MainContextBridge } from '../src/main-context-bridge.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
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

function mcpInitialize(urlStr: string, token: string): Promise<number> {
  const u = new URL(urlStr)
  const raw = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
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
      res.resume()
      res.on('end', () => resolveReq(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end(raw)
  })
}

function makeCodexBackend(
  dir: string,
  env: Record<string, string>,
  onSpawn?: (envMap: Readonly<Record<string, string | undefined>>) => void,
): BackendSpec {
  return {
    name: 'codex',
    description: 'Mock Codex',
    protocol: 'codex',
    codex: { model: 'gpt-5-codex', sandbox: 'read-only', approvalPolicy: 'never' },
    specBase: {
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: {
        MOCK_SESSION_STORE: join(dir, 'codex-threads.json'),
        ...env,
      },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: onSpawn === undefined
        ? nodeSpawn
        : (spec) => {
            onSpawn(spec.env ?? {})
            return nodeSpawn(spec)
          },
    },
  }
}

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (bridges.length > 0) await bridges.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D208: Codex legacy thread/resume developer injection & deferred namespace visibility', () => {
  it('Defense ①: buildGroupTrustedSummary line 1 exposes core MCP tools & propose_handoff rule when hasGroupMcp is true', () => {
    const peers = [
      { chatId: 'c1', name: 'Architect', cwd: '/repo' },
      { chatId: 'c2', name: 'CodexReviewer', cwd: '/repo' },
    ]
    const withMcp = buildGroupTrustedSummary({
      groupId: 'grp-1',
      groupName: 'Toolhub',
      selfChatId: 'c2',
      peers,
      hasGroupMcp: true,
      toolNaming: 'bare',
    })
    const firstLineWithMcp = withMcp.split('\n')[0]!
    expect(firstLineWithMcp).toContain('ACP Group Context: You are a member of group "Toolhub" (id: grp-1).')
    expect(firstLineWithMcp).toContain('`propose_handoff`')
    expect(firstLineWithMcp).toContain('`ask_user`')
    expect(firstLineWithMcp).toContain('`list_tasks`')
    expect(firstLineWithMcp).toContain('`write_own_board`')
    expect(firstLineWithMcp).toContain('auto-approval')

    const withoutMcp = buildGroupTrustedSummary({
      groupId: 'grp-1',
      groupName: 'Toolhub',
      selfChatId: 'c2',
      peers,
      hasGroupMcp: false,
      toolNaming: 'bare',
    })
    const firstLineWithoutMcp = withoutMcp.split('\n')[0]!
    expect(firstLineWithoutMcp).toBe('ACP Group Context: You are a member of group "Toolhub" (id: grp-1).')
    expect(firstLineWithoutMcp).not.toContain('propose_handoff')
  })

  it('Defense ②: pool injects UPDATED GROUP CONTEXT via thread/inject_items on first thread/resume after restart, dedupes idle reconnect, and re-injects after roster change', async () => {
    const dir = makeTempDir('d208-resume-inject-')
    const reqFile = join(dir, 'codex-reqs.log')
    const registryPath = join(dir, 'registry.json')

    // Session 1: Create Codex Bot in a group and run a turn (thread/start)
    const bridge1 = new MainContextBridge(() => [])
    bridges.push(bridge1)
    const pool1 = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', makeCodexBackend(dir, { MOCK_REQUEST_FILE: reqFile })]]),
      registryPath,
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge1,
    })
    pools.push(pool1)

    const botCodex = pool1.createBot({ name: 'CodexRev', backend: 'codex', defaultCwd: dir })
    const botArch = pool1.createBot({ name: 'Arch', defaultCwd: dir })
    const chatCodex = await pool1.startBotChat(botCodex.id)
    const chatArch = await pool1.startBotChat(botArch.id)
    const group = pool1.createGroup({
      name: 'UpgradeRoom',
      hostChatId: chatCodex.chatId,
      members: [{ chatId: chatCodex.chatId }, { chatId: chatArch.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))
    await Promise.all(pool1.postToGroupRoom(group.id, '@CodexRev initial turn').wakes)
    await pool1.disposeAll()

    // Session 2: Simulate DSH restart / upgrade (fresh pool with empty memory cache) -> first resume MUST call thread/inject_items BEFORE turn/start!
    const reqFile2 = join(dir, 'codex-reqs-after-restart.log')
    const bridge2 = new MainContextBridge(() => [])
    bridges.push(bridge2)
    const pool2 = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', makeCodexBackend(dir, { MOCK_REQUEST_FILE: reqFile2 })]]),
      registryPath,
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge2,
    })
    pools.push(pool2)

    await Promise.all(pool2.postToGroupRoom(group.id, '@CodexRev resumed after upgrade').wakes)
    const linesAfterRestart = readFileSync(reqFile2, 'utf8').trim().split('\n')
    const resumeIdx = linesAfterRestart.findIndex(l => l.startsWith('thread/resume '))
    const injectIdx = linesAfterRestart.findIndex(l => l.startsWith('thread/inject_items '))
    const turnIdx = linesAfterRestart.findIndex(l => l.startsWith('turn/start '))
    expect(resumeIdx).toBeGreaterThanOrEqual(0)
    expect(injectIdx).toBeGreaterThan(resumeIdx)
    expect(turnIdx).toBeGreaterThan(injectIdx)
    expect(linesAfterRestart[injectIdx]).toContain('UPDATED GROUP CONTEXT (supersedes any earlier')
    expect(linesAfterRestart[injectIdx]).toContain('propose_handoff')

    // Idle release + reconnect in the SAME pool with unchanged group summary -> MUST NOT bloat thread with duplicate thread/inject_items!
    await pool2.close(chatCodex.chatId)
    await Promise.all(pool2.postToGroupRoom(group.id, '@CodexRev idle reconnect same summary').wakes)
    const injectCountAfterIdle = readFileSync(reqFile2, 'utf8')
      .trim()
      .split('\n')
      .filter(l => l.startsWith('thread/inject_items '))
      .length
    expect(injectCountAfterIdle).toBe(1)

    // Remove & re-add a new peer while closed -> summary changed, so next thread/resume MUST re-inject updated summary!
    await pool2.close(chatCodex.chatId)
    const botExtra = pool2.createBot({ name: 'ExtraPeer', defaultCwd: dir })
    const chatExtra = await pool2.startBotChat(botExtra.id)
    pool2.addGroupMember(group.id, chatExtra.chatId)
    await Promise.all(pool2.postToGroupRoom(group.id, '@CodexRev resumed after peer added').wakes)
    const injectLinesAfterChange = readFileSync(reqFile2, 'utf8')
      .trim()
      .split('\n')
      .filter(l => l.startsWith('thread/inject_items '))
    expect(injectLinesAfterChange).toHaveLength(2)
    expect(injectLinesAfterChange[1]).toContain('ExtraPeer')
  })

  it('Defense ② resilience: openCodexConnection load succeeds even when server does not implement thread/inject_items', async () => {
    const dir = makeTempDir('d208-inject-best-effort-')
    const store = join(dir, 'codex-threads.json')
    const conn1 = await openCodexConnection({
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: { MOCK_SESSION_STORE: store },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    }, { mode: 'new' })
    const threadId = conn1.remoteSessionId
    await conn1.dispose()

    // Even if `injectDeveloperInstructionsOnResume: true` and server rejects `thread/inject_items`, load must succeed!
    const conn2 = await openCodexConnection({
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: { MOCK_SESSION_STORE: store, MOCK_CODEX_INJECT_UNSUPPORTED: '1' },
      developerInstructions: 'ACP Group Context test',
      injectDeveloperInstructionsOnResume: true,
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    }, { mode: 'load', sessionId: threadId })
    try {
      const ac = new AbortController()
      const res = await conn2.prompt([{ type: 'text', text: 'still works' }], ac.signal)
      expect(res.stopReason).toBe('completed')
    } finally {
      await conn2.dispose()
    }
  })

  it('Defense ③ unit: CODEX_GROUP_MCP_HANDOFF_REMINDER appears on turn-header & handoff prompt ONLY when enabled with live MCP', () => {
    const pulse = { blocked: 0, doing: 1, assignedDoing: 1, todo: 0 }
    const codexHeader = buildGroupTurnHeaderResource('grp-1', pulse, undefined, 'bare', undefined, true, true)
    const acpHeader = buildGroupTurnHeaderResource('grp-1', pulse, undefined, 'bare', undefined, true, false)
    const noMcpHeader = buildGroupTurnHeaderResource('grp-1', pulse, undefined, 'bare', undefined, false, true)

    expect(codexHeader.type === 'resource' && 'text' in codexHeader.resource && codexHeader.resource.text).toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)
    expect(acpHeader.type === 'resource' && 'text' in acpHeader.resource && acpHeader.resource.text).not.toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)
    expect(noMcpHeader.type === 'resource' && 'text' in noMcpHeader.resource && noMcpHeader.resource.text).not.toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)

    const codexHandoff = buildGroupHandoffPrompt({
      kind: 'reply',
      fromName: 'Arch',
      sourceReplySeq: 10,
      groupName: 'Toolhub',
      approvedBy: 'policy',
      taskPulse: pulse,
      codexGroupMcpReminder: true,
    })
    const acpHandoff = buildGroupHandoffPrompt({
      kind: 'reply',
      fromName: 'Arch',
      sourceReplySeq: 10,
      groupName: 'Toolhub',
      approvedBy: 'policy',
      taskPulse: pulse,
    })
    expect(codexHandoff).toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)
    expect(acpHandoff).not.toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)
  })

  it('Defense ③ integration: pool attaches CODEX_GROUP_MCP_HANDOFF_REMINDER on Codex room turns AND policy-approved handoff wakes, never on ACP turns', async () => {
    const dir = makeTempDir('d208-recency-integration-')
    const codexReqFile = join(dir, 'codex-reqs.log')
    const acpCaptureFile = join(dir, 'acp-prompts.jsonl')
    const codexEnvs: Array<Readonly<Record<string, string | undefined>>> = []
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)
    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_SERVER],
        permission: 'reject',
        env: {
          MOCK_TEXT: '@CodexRev please review this diff',
          MOCK_PROMPT_BLOCKS_FILE: acpCaptureFile,
          MOCK_SESSION_STORE: join(dir, 'acp-sessions.json'),
        },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', makeCodexBackend(dir, { MOCK_REQUEST_FILE: codexReqFile }, env => codexEnvs.push(env))]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botArch = pool.createBot({ name: 'Arch', defaultCwd: dir })
    const botCodex = pool.createBot({ name: 'CodexRev', backend: 'codex', defaultCwd: dir })
    const chatArch = await pool.startBotChat(botArch.id)
    const chatCodex = await pool.startBotChat(botCodex.id)
    const group = pool.createGroup({
      name: 'RecencyRoom',
      hostChatId: chatArch.chatId,
      members: [{ chatId: chatArch.chatId }, { chatId: chatCodex.chatId }],
    })
    await new Promise(r => setTimeout(r, 80))

    // 1. Direct @CodexRev turn includes CODEX_GROUP_MCP_HANDOFF_REMINDER
    await Promise.all(pool.postToGroupRoom(group.id, '@CodexRev review diff').wakes)
    const turnLines1 = readFileSync(codexReqFile, 'utf8').trim().split('\n').filter(l => l.startsWith('turn/start '))
    expect(turnLines1[0]).toContain('mcp__dsh_group_context')
    expect(turnLines1[0]).toContain('propose_handoff')

    // Simulate Codex's MCP shim completing `initialize` against MainContextBridge (so hasLiveGroupMcp stays true on Turn 2+)
    const groupEnv = codexEnvs.at(-1)!
    expect(await mcpInitialize(groupEnv['DSH_MAIN_CTX_URL']!, groupEnv['DSH_MAIN_CTX_TOKEN']!)).toBe(200)
    expect(bridge.isInitialized(chatCodex.chatId, 'group')).toBe(true)

    // 2. Handoff wake (approveGroupHandoff -> CodexRev) ALSO includes CODEX_GROUP_MCP_HANDOFF_REMINDER!
    await Promise.all(pool.postToGroupRoom(group.id, '@Arch prepare summary').wakes)
    const archReply = pool.readGroupPosts(group.id).find(e => e.kind === 'reply' && e.chatId === chatArch.chatId)!
    const approved = pool.approveGroupHandoff({
      groupId: group.id,
      sourceReplySeq: archReply.seq,
      targetChatId: chatCodex.chatId,
      approvedBy: 'policy',
    })
    await approved.wake
    const turnLines2 = readFileSync(codexReqFile, 'utf8').trim().split('\n').filter(l => l.startsWith('turn/start '))
    expect(turnLines2).toHaveLength(2)
    expect(turnLines2[1]).toContain('mcp__dsh_group_context')
    expect(turnLines2[1]).toContain('propose_handoff')

    // 3. ACP member (Arch) prompt does NOT carry the Codex-specific reminder
    const acpRaw = readFileSync(acpCaptureFile, 'utf8')
    expect(acpRaw).not.toContain(CODEX_GROUP_MCP_HANDOFF_REMINDER)
  })
})
