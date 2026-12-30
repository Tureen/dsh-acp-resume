/**
 * D119 Phase 2 (Items 5–7): Conservative `effectiveCapabilities` merge, host image gate
 * (`supportsImagesFor`), and `dsh://group/<id>/rules` resource fallback when ACP lacks MCP.
 * @module
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectiveCapabilities, type BackendVariantSpec } from '../src/backend-status.ts'
import { buildGroupTrustedSummary } from '../src/bot-group-store.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { AcpSessionPool, GroupImageUnsupportedBackendError, type BackendSpec } from '../src/pool.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const mockCodex = fileURLToPath(new URL('./mock-codex-server.ts', import.meta.url))
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

const dirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makePool(dir: string, options: {
  readonly env?: Record<string, string>
  readonly variants?: readonly BackendVariantSpec[]
  readonly withBridge?: boolean
  readonly withCodex?: boolean
  readonly onWarn?: (msg: string) => void
} = {}) {
  const storePath = join(dir, 'mock-sessions.json')
  const blocksFile = join(dir, 'prompt-blocks.jsonl')
  const registryPath = join(dir, 'registry.json')
  const bridge = options.withBridge ? new MainContextBridge(() => []) : undefined
  if (bridge !== undefined) bridges.push(bridge)
  const specBase = {
    command: process.execPath,
    args: [mockServer],
    permission: 'reject' as const,
    env: {
      MOCK_SESSION_STORE: storePath,
      MOCK_PROMPT_BLOCKS_FILE: blocksFile,
      ...(options.env ?? {}),
    },
    disposeEofGraceMs: 250,
    disposeGraceMs: 250,
    spawn: nodeSpawn,
  }
  const backends = new Map<string, BackendSpec>([
    ['default', {
      name: 'default',
      description: 'mock-acp',
      specBase,
      rawArgs: [mockServer],
      agentEngine: 'none',
      ...(options.variants === undefined ? {} : { variants: options.variants }),
    }],
  ])
  if (options.withCodex) {
    backends.set('codex', {
      name: 'codex',
      description: 'mock-codex',
      protocol: 'codex',
      codex: { approvalPolicy: 'never', sandbox: 'read-only' },
      specBase: {
        command: process.execPath,
        args: [mockCodex],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'codex-sessions.json') },
        disposeEofGraceMs: 250,
        disposeGraceMs: 250,
        spawn: nodeSpawn,
      },
    })
  }
  const pool = new AcpSessionPool({
    specBase,
    backends,
    registryPath,
    idleTimeoutMs: 60_000,
    ...(bridge === undefined ? {} : { mainContextBridge: bridge }),
    ...(options.onWarn === undefined ? {} : { onWarn: options.onWarn }),
  })
  if (bridge !== undefined) {
    bridge.setGroupProvider(pool.createGroupContextProvider())
  }
  pools.push(pool)
  return { pool, blocksFile, bridge }
}

function readPromptTurns(blocksFile: string): Array<Array<Record<string, unknown>>> {
  return readFileSync(blocksFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Array<Record<string, unknown>>)
}

afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.disposeAll()
  for (const bridge of bridges.splice(0)) await bridge.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('D119 Phase 2 (5–7): effectiveCapabilities merge, image gate, and group rules resource fallback', () => {
  it('effectiveCapabilities merges conservatively: false wins, declared true vs handshake false warns, undefined stays undefined', () => {
    const warns: string[] = []
    // Declared true vs handshake false -> handshake wins (false) + warn.
    expect(effectiveCapabilities(
      { image: true, systemPrompt: true },
      { image: false, systemPrompt: false, mcpHttp: false },
      m => warns.push(m),
      'backend lingee variant local',
    )).toEqual({ image: false, systemPrompt: false, mcpHttp: false })
    expect(warns.length).toBe(2)
    expect(warns[0]).toContain('capabilities.image=true')
    expect(warns[1]).toContain('capabilities.systemPrompt=true')

    // Declared false vs unreported handshake -> false, no warn.
    const warns2: string[] = []
    expect(effectiveCapabilities({ image: false }, undefined, m => warns2.push(m))).toEqual({ image: false })
    expect(warns2).toEqual([])

    // Neither side reports -> empty object (all undefined, never disables anything).
    expect(effectiveCapabilities(undefined, undefined)).toEqual({})
    expect(effectiveCapabilities({}, {})).toEqual({})
  })

  it('mutation #4: ACP without MCP injects dsh://group/<id>/rules matching buildGroupTrustedSummary; ACP with active MCP does not duplicate (count = 1)', async () => {
    // (a) Edge-like ACP without MCP (`withBridge: false`, `embeddedContext: true`) -> rules delivered via `dsh://group/<id>/rules`.
    const dirNoMcp = tempDir('d119-p2-rules-nomcp-')
    const { pool: poolNoMcp, blocksFile: blocksNoMcp } = makePool(dirNoMcp, {
      withBridge: false,
      env: { MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: false, embeddedContext: true } }) },
    })
    const botA = poolNoMcp.createBot({ name: '边缘助手', purpose: '测试', defaultCwd: dirNoMcp })
    const chatA = (await poolNoMcp.startBotChat(botA.id)).chatId
    const groupA = poolNoMcp.createGroup({ name: '无MCP群', defaultCwd: dirNoMcp, hostChatId: chatA, members: [{ chatId: chatA }] })

    const postedA = poolNoMcp.postToGroupRoom(groupA.id, '@边缘助手 请复核')
    await Promise.all(postedA.wakes)
    const turnsA = readPromptTurns(blocksNoMcp)
    const rulesBlocksA = turnsA[0]!.filter(
      b => b['type'] === 'resource' && (b['resource'] as Record<string, unknown>)?.['uri'] === `dsh://group/${groupA.id}/rules`,
    )
    expect(rulesBlocksA).toHaveLength(1)
    const expectedSummary = buildGroupTrustedSummary({
      groupId: groupA.id,
      groupName: groupA.name,
      defaultCwd: dirNoMcp,
      selfChatId: chatA,
      peers: [{ chatId: chatA, botId: botA.id, name: botA.name, cwd: dirNoMcp }],
      hasGroupMcp: false,
      taskPulse: { blocked: 0, doing: 0, todo: 0, assignedDoing: 0 },
      toolNaming: 'bare',
    })
    expect((rulesBlocksA[0]!['resource'] as Record<string, unknown>)['text']).toBe(expectedSummary)

    // (b) ACP with active MCP (even if handshake reports `mcpCapabilities.http: false` — stdio shim still works!)
    const dirMcp = tempDir('d119-p2-rules-mcp-')
    const { pool: poolMcp, blocksFile: blocksMcp } = makePool(dirMcp, {
      withBridge: true,
      env: {
        MOCK_AGENT_CAPABILITIES: JSON.stringify({
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { http: false, sse: false },
        }),
      },
    })
    const botB = poolMcp.createBot({ name: '本地助手', purpose: '测试', defaultCwd: dirMcp })
    const chatB = (await poolMcp.startBotChat(botB.id)).chatId
    const groupB = poolMcp.createGroup({ name: '有MCP群', defaultCwd: dirMcp, hostChatId: chatB, members: [{ chatId: chatB }] })

    const postedB = poolMcp.postToGroupRoom(groupB.id, '@本地助手 请复核')
    await Promise.all(postedB.wakes)
    const turnsB = readPromptTurns(blocksMcp)
    const rulesBlocksB = turnsB[0]!.filter(
      b => b['type'] === 'resource' && (b['resource'] as Record<string, unknown>)?.['uri'] === `dsh://group/${groupB.id}/rules`,
    )
    // MCP is active -> rules are NOT duplicated into `contextResources` (and `mcpHttp: false` did NOT trigger fallback!).
    expect(rulesBlocksB).toHaveLength(0)
  })

  it('mutation #5: image gate rejects handshake image:false & Codex, permits unreported image, and warns when variant declared true contradicts handshake false', async () => {
    const warns: string[] = []
    const dirNoImg = tempDir('d119-p2-img-false-')
    const variants: readonly BackendVariantSpec[] = [
      { id: 'claim-true', label: '声称有图', args: [], capabilities: { image: true }, default: true },
    ]
    const { pool: poolNoImg } = makePool(dirNoImg, {
      variants,
      onWarn: m => warns.push(m),
      // mock-acp-server defaults to `promptCapabilities.image: false`
    })
    const botNoImg = poolNoImg.createBot({ name: '无图Bot', purpose: '测试', defaultCwd: dirNoImg })
    const chatNoImg = (await poolNoImg.startBotChat(botNoImg.id)).chatId
    const grpNoImg = poolNoImg.createGroup({ name: '无图群', defaultCwd: dirNoImg, hostChatId: chatNoImg, members: [{ chatId: chatNoImg }] })
    const imgNo = poolNoImg.saveGroupImage(grpNoImg.id, { name: 'a.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })

    expect(() => poolNoImg.postToGroupRoom(grpNoImg.id, '@无图Bot 看图', { images: [imgNo] }))
      .toThrow(GroupImageUnsupportedBackendError)
    // Contradiction between variant declared `image: true` and handshake `image: false` emitted a warning.
    expect(warns.some(w => w.includes('capabilities.image=true'))).toBe(true)

    // Handshake omits `promptCapabilities.image` (unreported) -> allowed (not rejected).
    const dirUnreported = tempDir('d119-p2-img-unreported-')
    const { pool: poolUnreported, blocksFile: blocksUnreported } = makePool(dirUnreported, {
      withCodex: true,
      env: { MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { embeddedContext: true } }) },
    })
    const botOk = poolUnreported.createBot({ name: '未声明图Bot', purpose: '测试', defaultCwd: dirUnreported })
    const chatOk = (await poolUnreported.startBotChat(botOk.id)).chatId
    const botCodex = poolUnreported.createBot({ name: 'CodexBot', purpose: '测试', backend: 'codex', defaultCwd: dirUnreported })
    const chatCodex = (await poolUnreported.startBotChat(botCodex.id)).chatId
    const grpMix = poolUnreported.createGroup({
      name: '混合群',
      defaultCwd: dirUnreported,
      hostChatId: chatOk,
      members: [{ chatId: chatOk }, { chatId: chatCodex }],
    })
    const imgMix = poolUnreported.saveGroupImage(grpMix.id, { name: 'b.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })

    const okRes = poolUnreported.postToGroupRoom(grpMix.id, '@未声明图Bot 看图', { images: [imgMix] })
    await Promise.all(okRes.wakes)
    const okTurns = readPromptTurns(blocksUnreported)
    expect(okTurns[0]!.some(b => b['type'] === 'image')).toBe(true)

    // D209: Codex with default capabilities now supports native `UserInput.image` (succeeds, no longer rejected).
    const codexRes = poolUnreported.postToGroupRoom(grpMix.id, '@CodexBot 看图', { images: [imgMix] })
    await Promise.all(codexRes.wakes)
    expect(codexRes.wokenChatIds).toContain(chatCodex)
  })

  it('D122 H1: silent-ignore MCP backend omits MCP tool names from turn-header & rules fallback and states shared domain unavailable', async () => {
    const dir = tempDir('d122-h1-silent-mcp-')
    const { pool, blocksFile } = makePool(dir, {
      withBridge: true,
      // mock-acp-server accepts `session/new` with `mcpServers` but NEVER connects to the shim (silent ignore!)
      env: { MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: false, embeddedContext: true } }) },
    })
    const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
    const botB = pool.createBot({ name: '静默端云Bot', purpose: 'B', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const grp = pool.createGroup({
      name: '静默MCP群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })

    // Turn 1 settles on chatB without ever initializing the MCP shim -> silent ignore is confirmed (`turnsOnConnection > 0 && !isInitialized`).
    const p1 = pool.postToGroupRoom(grp.id, '@静默端云Bot 第一轮握手检查')
    await Promise.all(p1.wakes)

    // Seed a pending handoff targeting chatB so turn-header also renders the handoff section.
    const logPath = join(dir, 'groups', `${grp.id}.jsonl`)
    const { readFileSync: readFs, writeFileSync: writeFs } = await import('node:fs')
    const existing = readFs(logPath, 'utf8')
    const seq = existing.trim().split('\n').length + 1
    writeFs(logPath, existing + JSON.stringify({
      kind: 'handoff',
      seq,
      at: Date.now(),
      handoffId: 'ho-h1silent1234',
      state: 'pending',
      fromChatId: chatA,
      fromName: '架构师',
      targetChatId: chatB,
      targetName: '静默端云Bot',
      intent: '复核构建',
    }) + '\n')

    // Turn 2 on chatB: silent-ignore MCP MUST NOT instruct Bot to call non-existent MCP tools!
    const p2 = pool.postToGroupRoom(grp.id, '@静默端云Bot 第二轮检查')
    await Promise.all(p2.wakes)

    const turns = readPromptTurns(blocksFile)
    const turn2 = turns[turns.length - 1]!
    const headerBlock = turn2.find(
      b => b['type'] === 'resource' && (b['resource'] as Record<string, unknown>)?.['uri'] === `dsh://group/${grp.id}/turn-header`,
    )
    expect(headerBlock).toBeDefined()
    const headerText = String((headerBlock!['resource'] as Record<string, unknown>)['text'] ?? '')
    expect(headerText).toContain('共享域不可用')
    expect(headerText).not.toContain('list_tasks')
    expect(headerText).not.toContain('write_own_board')
    expect(headerText).not.toContain('claim_handoff')
    expect(headerText).not.toContain('decline_handoff')

    // Fallback rules resource MUST be injected when MCP was silently ignored, and MUST NOT list MCP tools!
    const rulesBlock = turn2.find(
      b => b['type'] === 'resource' && (b['resource'] as Record<string, unknown>)?.['uri'] === `dsh://group/${grp.id}/rules`,
    )
    expect(rulesBlock).toBeDefined()
    const rulesText = String((rulesBlock!['resource'] as Record<string, unknown>)['text'] ?? '')
    expect(rulesText).not.toContain('list_tasks')
    expect(rulesText).not.toContain('write_own_board')

    // D122 re-verify: Approving the pending handoff on a silent-ignore MCP Bot MUST ALSO route through
    // `hasLiveGroupMcp` (injecting fallback `dsh://group/<id>/rules` without MCP tool names)!
    const replySeqForApprove = seq + 1
    const existingAfterP2 = readFs(logPath, 'utf8')
    const linesCount = existingAfterP2.trim().split('\n').length
    const approveHoId = 'ho-h1approve999'
    writeFs(logPath, existingAfterP2 + JSON.stringify({
      kind: 'reply',
      seq: linesCount + 1,
      at: Date.now(),
      inReplyToSeq: 1,
      chatId: chatA,
      botId: botA.id,
      authorName: '架构师',
      cwd: dir,
      turnSeq: 1,
      output: '请 @静默端云Bot 接手复核',
      stopReason: 'completed',
      durationMs: 10,
    }) + '\n' + JSON.stringify({
      kind: 'handoff',
      seq: linesCount + 2,
      at: Date.now(),
      handoffId: approveHoId,
      state: 'pending',
      sourceReplySeq: linesCount + 1,
      fromChatId: chatA,
      fromName: '架构师',
      targetChatId: chatB,
      targetName: '静默端云Bot',
      intent: '复核构建',
    }) + '\n')
    void replySeqForApprove
    const approved = pool.approveGroupHandoff({ groupId: grp.id, targetChatId: chatB, handoffId: approveHoId })
    if (approved.wake !== undefined) await approved.wake
    const turnsAfterApprove = readPromptTurns(blocksFile)
    const approveTurn = turnsAfterApprove[turnsAfterApprove.length - 1]!
    const approveRulesBlock = approveTurn.find(
      b => b['type'] === 'resource' && (b['resource'] as Record<string, unknown>)?.['uri'] === `dsh://group/${grp.id}/rules`,
    )
    expect(approveRulesBlock).toBeDefined()
    const approveRulesText = String((approveRulesBlock!['resource'] as Record<string, unknown>)['text'] ?? '')
    expect(approveRulesText).not.toContain('list_tasks')
    expect(approveRulesText).not.toContain('write_own_board')
  })
})
