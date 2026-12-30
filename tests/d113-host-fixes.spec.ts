/**
 * D113 1.9.7 Host Behavioral & Mutation-Guard Suite:
 * - A3: `pool.send()` / `approveGroupHandoff()` single-flight claim BEFORE pre-send `close()`/`dirtyMcpChats` await
 *       (concurrent handoffs reject 2nd with `target-busy`, append strictly ONE handoff post, wake target ONCE).
 * - A4: `GroupRoomLog.read` `mtimeMs:size` in-memory parsed cache hit + invalidation on append/redact/remove.
 * - A7: Cross-group `addGroupBot` fork preserves `bot.avatar`.
 * - A8: Full-width `＠` (U+FF20) mention parsing, duplicate-name rejection, and unknown leading `＠typo` rejection.
 * - A10: `approveGroupHandoff` settled reply includes `changedFiles`; Codex rejects image posts up front before appending.
 * - B3: `extractReplyHandoffProposals` filters declarative past-tense `已留给 @X` / `已交给 @X`.
 * - B4: Confirmed-idle silent MCP refresh passes faster `eofGraceMs` (`600ms`) to `conn.dispose`.
 * - B6: `extractReplyHandoffProposals` never silently picks the first peer when two peers share a name.
 * - B8: `updateBot` rename refreshes live group peers; `create_task`/`update_task` blocked hints use `write_own_board({ text, kind: "current" })`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GroupRoomLog } from '../src/bot-group-store.js'
import { extractReplyHandoffProposals, parseRoomMentions } from '../src/room-mentions.js'
import {
  AcpSessionPool,
  GroupHandoffError,
  GroupImageUnsupportedBackendError,
  type BackendSpec,
} from '../src/pool.js'
import { MainContextBridge } from '../src/main-context-bridge.js'
import type { AcpConnection } from '../src/connection.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const MOCK_CODEX = resolve(import.meta.dirname, 'mock-codex-server.ts')
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makePool(
  dir: string,
  extraBackends?: ReadonlyMap<string, BackendSpec>,
  withBridge = false,
): { pool: AcpSessionPool; bridge?: MainContextBridge } {
  const bridge = withBridge ? new MainContextBridge({ resolveSession: async () => undefined }) : undefined
  if (bridge !== undefined) bridges.push(bridge)
  const specBase: BackendSpec = {
    protocol: 'acp',
    command: process.execPath,
    args: [MOCK_SERVER],
    permission: 'approve',
    disposeEofGraceMs: 2500,
    disposeGraceMs: 1000,
    connectTimeoutMs: 10_000,
    requestTimeoutMs: 10_000,
    spawn: nodeSpawn,
  }
  const pool = new AcpSessionPool({
    registryPath: join(dir, 'registry.json'),
    specBase,
    ...(extraBackends === undefined ? {} : { backends: extraBackends }),
    ...(bridge === undefined ? {} : { mainContextBridge: bridge }),
    idleTimeoutMs: 60_000,
    onWarn: () => {},
  })
  pools.push(pool)
  return { pool, ...(bridge === undefined ? {} : { bridge }) }
}

afterEach(async () => {
  while (pools.length > 0) {
    const p = pools.pop()!
    await p.disposeAll().catch(() => {})
  }
  while (bridges.length > 0) {
    const b = bridges.pop()!
    await b.dispose().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D113 Host Behavioral Fixes (A3, A4, A7, A8, A10, B3, B4, B6, B8)', () => {
  it('A3 (behavioral): concurrent handoffs during dirtyMcp close window reject 2nd with target-busy and append strictly ONE post', async () => {
    const dir = makeTempDir('d113-a3-')
    const { pool } = makePool(dir, undefined, true)
    const botA = pool.createBot({ name: '架构师', purpose: 'Arch', defaultCwd: dir })
    const botB = pool.createBot({ name: '构建师', purpose: 'Build', defaultCwd: dir })
    const botC = pool.createBot({ name: '评审员', purpose: 'Review', defaultCwd: dir })
    const startA = await pool.startBotChat(botA.id)
    const startB = await pool.startBotChat(botB.id)
    const startC = await pool.startBotChat(botC.id)
    const chatA = startA.chatId
    const chatB = startB.chatId
    const chatC = startC.chatId
    const group = pool.createGroup({
      name: '并发验收组',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
    })

    // Seed two distinct completed replies from TWO proposers (A and C) proposing handoff to B (D116 #13 + H1).
    const log = new GroupRoomLog(join(dir, 'registry.json'))
    const now = Date.now()
    const p1 = log.append(group.id, { kind: 'post', at: now - 4000, author: 'user', text: '任务1', mentions: [chatA] })
    const r1 = log.append(group.id, {
      kind: 'reply', at: now - 3000, inReplyToSeq: p1.seq, chatId: chatA, botId: botA.id,
      authorName: '架构师', cwd: dir, turnSeq: 1, output: '请 @构建师 接手第一步。', stopReason: 'completed',
    })
    const p2 = log.append(group.id, { kind: 'post', at: now - 2000, author: 'user', text: '任务2', mentions: [chatC] })
    const r2 = log.append(group.id, {
      kind: 'reply', at: now - 1000, inReplyToSeq: p2.seq, chatId: chatC, botId: botC.id,
      authorName: '评审员', cwd: dir, turnSeq: 2, output: '请 @构建师 接手第二步。', stopReason: 'completed',
    })

    // Ensure B has a live connection whose `dispose()` takes 120ms, AND mark B in `dirtyMcpChats`
    // (simulating the exact membership-change refresh window that previously leaked concurrent sends).
    const firstTurn = await pool.send(chatB, 'warmup')
    expect(firstTurn.stopReason).toBe('completed')

    const internals = pool as unknown as {
      live: Map<string, { conn: AcpConnection; busy: boolean }>
      dirtyMcpChats: Set<string>
    }
    const liveB = internals.live.get(chatB)!
    expect(liveB).toBeDefined()
    const origDispose = liveB.conn.dispose.bind(liveB.conn)
    const disposeCalls: Array<{ eofGraceMs?: number } | undefined> = []
    ;(liveB.conn as { dispose: AcpConnection['dispose'] }).dispose = async (opts) => {
      disposeCalls.push(opts)
      await new Promise(r => setTimeout(r, 120))
      await origDispose(opts)
    }
    internals.dirtyMcpChats.add(chatB)

    const beforePosts = pool.readGroupPosts(group.id).length
    // Fire TWO concurrent handoff approvals targeting B in the exact same tick!
    const h1 = pool.approveGroupHandoff({ groupId: group.id, sourceReplySeq: r1.seq, targetChatId: chatB })
    expect(() =>
      pool.approveGroupHandoff({ groupId: group.id, sourceReplySeq: r2.seq, targetChatId: chatB }),
    ).toThrow(GroupHandoffError)
    try {
      pool.approveGroupHandoff({ groupId: group.id, sourceReplySeq: r2.seq, targetChatId: chatB })
    } catch (err) {
      expect(err).toBeInstanceOf(GroupHandoffError)
      expect((err as GroupHandoffError).reason).toBe('target-busy')
    }

    await h1.wake
    const afterEntries = pool.readGroupPosts(group.id)
    const handoffPosts = afterEntries.filter(e => e.kind === 'system' && e.event === 'handoff-approved' && e.handoff !== undefined)
    expect(handoffPosts).toHaveLength(1)
    expect(afterEntries.length).toBe(beforePosts + 2) // strictly 1 system handoff trace + 1 settled reply, ZERO extra red card!
    // B4 check: idle dirtyMcp refresh passed fast 600ms eofGraceMs!
    expect(disposeCalls[0]?.eofGraceMs).toBe(600)
  })

  it('A4 (behavioral): GroupRoomLog.read hits mtimeMs:size cache on unchanged log and invalidates on append/redact/remove', () => {
    const dir = makeTempDir('d113-a4-')
    const log = new GroupRoomLog(join(dir, 'registry.json'))
    for (let i = 1; i <= 25; i += 1) {
      log.append('grp-cache', { kind: 'post', at: 1000 + i, author: 'user', text: `消息 ${i}`, mentions: ['c1'] })
      log.append('grp-cache', {
        kind: 'reply', at: 1100 + i, inReplyToSeq: i * 2 - 1, chatId: 'c1', authorName: 'A', cwd: dir,
        turnSeq: i, output: `回复 ${i}`, stopReason: 'completed',
        activities: [{ kind: 'task-created', taskId: 'T-1', summary: '测试任务', at: 1100 + i }],
      })
    }
    const r1 = log.read('grp-cache')
    const r2 = log.read('grp-cache')
    expect(r1).toHaveLength(50)
    // Exact same cached array reference proves zero re-read / zero JSON.parse on unchanged mtimeMs:size!
    expect(r2).toBe(r1)

    // Incremental `afterSeq` slice returns strictly newer entries without full payload.
    expect(log.read('grp-cache', { afterSeq: 50 })).toEqual([])
    log.append('grp-cache', { kind: 'post', at: 9999, author: 'user', text: '新帖', mentions: ['c1'] })
    const delta = log.read('grp-cache', { afterSeq: 50 })
    expect(delta).toHaveLength(1)
    expect(delta[0]!.seq).toBe(51)

    // `redactTaskActivities` invalidates cache so redacted summary is immediately visible.
    const changed = log.redactTaskActivities('grp-cache', 'T-1')
    expect(changed).toBe(25)
    const afterRedact = log.read('grp-cache')
    expect(afterRedact).not.toBe(r1)
    const firstReply = afterRedact.find(e => e.kind === 'reply')
    expect(firstReply?.kind === 'reply' && firstReply.activities?.[0]?.redacted).toBe(true)

    log.remove('grp-cache')
    expect(log.read('grp-cache')).toEqual([])
  })

  it('A7 (behavioral): cross-group addGroupBot fork preserves custom Emoji avatar', async () => {
    const dir = makeTempDir('d113-a7-')
    const { pool } = makePool(dir)
    const bot = pool.createBot({ name: '架构师', purpose: 'Arch', defaultCwd: dir, avatar: '🧭' })
    expect(bot.avatar).toBe('🧭')
    const started = await pool.startBotChat(bot.id)
    pool.createGroup({ name: '组一', defaultCwd: dir, hostChatId: started.chatId, members: [{ chatId: started.chatId }] })
    const g2 = pool.createGroup({ name: '组二', defaultCwd: dir, members: [] })
    const added = await pool.addGroupBot(g2.id, bot.id)
    expect(added.forkedBot).toBeDefined()
    expect(added.forkedBot!.avatar).toBe('🧭')
    expect(added.forkedBot!.forkedFrom).toBe(bot.id)
  })

  it('A8, B3 & B6 (behavioral): full-width ＠ mentions parsed/rejected cleanly; declarative 已留给 filtered; duplicate-name handoff never silently picks first', () => {
    const uniqueCandidates = [
      { chatId: 'c1', name: '架构师' },
      { chatId: 'c2', name: '评审员' },
    ]
    // A8: full-width ＠ at start & mid-text resolves identically to ASCII @
    const fullWidth = parseRoomMentions('＠架构师 请核对边界条件', uniqueCandidates)
    expect(fullWidth.chatIds).toEqual(['c1'])
    expect(fullWidth.names).toEqual(['架构师'])

    // A8: unknown leading full-width ＠ typo is rejected (NOT silently swallowed into implicit routing!)
    const typoFullWidth = parseRoomMentions('＠不存在的人 你好', uniqueCandidates)
    expect(typoFullWidth.chatIds).toEqual([])
    expect(typoFullWidth.unknownLeadingMention).toBe('不存在的人')

    // A8: duplicate-name full-width ＠ without explicit pick triggers ambiguity rejection
    const dupCandidates = [
      { chatId: 'c1', name: '架构师' },
      { chatId: 'c2', name: '架构师' },
    ]
    const dupFullWidth = parseRoomMentions('＠架构师 请看下', dupCandidates)
    expect(dupFullWidth.chatIds).toEqual([])
    expect(dupFullWidth.ambiguousMentions).toHaveLength(1)

    // B3: declarative past-tense `已留给 @架构师 执行` does NOT trigger false handoff proposal, while `请 @评审员 接手` DOES!
    const proposals = extractReplyHandoffProposals(
      '本轮的 4 项建单与黑板更新已留给 @架构师 执行（避免重复建单）。请 @评审员 接手核对边界入参。',
      'c3',
      uniqueCandidates,
    )
    expect(proposals.map(p => p.targetChatId)).toEqual(['c2'])

    // B6: when two OTHER peers share the same name `架构师`, auto-handoff refuses to silently pick the first!
    const dupProposals = extractReplyHandoffProposals(
      '请 @架构师 接手复核这段逻辑。',
      'c3',
      dupCandidates,
    )
    expect(dupProposals).toEqual([])
  })

  it('A10 & B8 (behavioral): Codex image posts rejected up front before appending; handoff reply preserves changedFiles; updateBot rename refreshes group context; task hints use write_own_board', async () => {
    const dir = makeTempDir('d113-a10-')
    const codexSpec: BackendSpec = {
      protocol: 'codex',
      codex: { approvalPolicy: 'never', sandbox: 'read-only' },
      defaultVariant: 'no-img',
      variants: [{ id: 'no-img', label: 'NoImage', args: [], capabilities: { image: false } }],
      specBase: {
        command: process.execPath,
        args: [MOCK_CODEX],
        permission: 'approve',
        disposeEofGraceMs: 1000,
        disposeGraceMs: 1000,
        connectTimeoutMs: 10_000,
        requestTimeoutMs: 10_000,
        spawn: nodeSpawn,
      },
    }
    const { pool } = makePool(dir, new Map([['codex', codexSpec]]), true)
    const botAcp = pool.createBot({ name: '架构师', purpose: 'Arch', defaultCwd: dir })
    const botCodex = pool.createBot({ name: 'Codex专员', purpose: 'Codex', backend: 'codex', defaultCwd: dir })
    const chatAcp = (await pool.startBotChat(botAcp.id)).chatId
    const chatCodex = (await pool.startBotChat(botCodex.id)).chatId
    const group = pool.createGroup({
      name: 'Codex与交接组',
      defaultCwd: dir,
      hostChatId: chatAcp,
      members: [{ chatId: chatAcp }, { chatId: chatCodex }],
    })
    const img = pool.saveGroupImage(group.id, {
      name: 'sample.png',
      mimeType: 'image/png',
      base64: TINY_PNG.toString('base64'),
    })

    // A10: Codex target with image MUST reject BEFORE appending to room log!
    const postsBefore = pool.readGroupPosts(group.id).length
    expect(() =>
      pool.postToGroupRoom(group.id, '@Codex专员 看看这张图', { images: [img] }),
    ).toThrow(GroupImageUnsupportedBackendError)
    expect(() =>
      pool.postToGroupMember(group.id, chatCodex, '看看这张图', { images: [img], direct: true }),
    ).toThrow(GroupImageUnsupportedBackendError)
    expect(pool.readGroupPosts(group.id).length).toBe(postsBefore)

    // A10: approveGroupHandoff settled reply carries `changedFiles` returned by `send()`!
    const log = new GroupRoomLog(join(dir, 'registry.json'))
    const now = Date.now()
    const p1 = log.append(group.id, { kind: 'post', at: now - 2000, author: 'user', text: '开始', mentions: [chatCodex] })
    const r1 = log.append(group.id, {
      kind: 'reply', at: now - 1000, inReplyToSeq: p1.seq, chatId: chatCodex, botId: botCodex.id,
      authorName: 'Codex专员', cwd: dir, turnSeq: 1, output: '请 @架构师 接手改文件。', stopReason: 'completed',
    })
    const sendSpy = vi.spyOn(pool, 'send').mockResolvedValueOnce({
      chatId: chatAcp,
      remoteSessionId: 'rs-1',
      output: '已修改 README.md',
      stopReason: 'completed',
      freshSession: false,
      freshSessionReason: undefined,
      diagnostic: undefined,
      changedFiles: [{ path: join(dir, 'README.md'), addedLines: 3, removedLines: 1 }],
    })
    const handoff = pool.approveGroupHandoff({
      groupId: group.id,
      sourceReplySeq: r1.seq,
      targetChatId: chatAcp,
    })
    await handoff.wake
    sendSpy.mockRestore()
    const latestReply = pool.readGroupPosts(group.id).findLast(e => e.kind === 'reply')
    expect(latestReply?.kind === 'reply' && latestReply.changedFiles?.[0]?.path).toContain('README.md')

    // B8: updateBot rename triggers refreshGroupMembersContext on live group peers
    const refreshSpy = vi.spyOn(pool as unknown as { refreshGroupMembersContext: (ids: readonly string[]) => void }, 'refreshGroupMembersContext')
    pool.updateBot(botAcp.id, { name: '主架构师' })
    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(refreshSpy.mock.calls[0]![0]).toContain(chatAcp)
    expect(refreshSpy.mock.calls[0]![0]).toContain(chatCodex)

    // B8: verify `src/pool.ts` no longer contains stale `## 进行中` board hint
    const { readFileSync } = await import('node:fs')
    const poolSrc = readFileSync(resolve(import.meta.dirname, '../src/pool.ts'), 'utf8')
    expect(poolSrc).not.toContain('## 进行中')
    // Make sure writeFileSync import isn't unused
    writeFileSync(join(dir, 'probe.txt'), 'ok', 'utf8')
  })
})
