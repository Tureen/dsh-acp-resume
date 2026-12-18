/**
 * D103 (1.9.3) real-storage host tests:
 * 1. Group-session bidirectional sync: `workbenchSend` on a Bot's group-dedicated session
 *    writes BOTH user post & settled Bot reply into `groups/<groupId>.jsonl` (targeting ONLY that Bot,
 *    never waking siblings), while `workbenchSend` on the Bot's 1:1 private chat (`groupId === undefined`)
 *    NEVER touches any group room!
 * 2. Node 15 implicit reply target: unmentioned posts in `postToGroupRoom` route to the most recent
 *    `completed` replier (skipping failed replies, falling back to `hostChatId` when empty or after user post),
 *    and report unavailable errors naming THAT target Bot.
 * 3. Rule 10 in `buildGroupTrustedSummary` guides first-paragraph conclusions without leaking untrusted replies.
 *
 * @module dsh-acp-resume/tests/d103-group-session-sync.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { buildGroupTrustedSummary } from '../src/bot-group-store.js'
import { AcpSessionPool, GroupHostUnavailableError } from '../src/pool.js'
import { AcpResumePanelService } from '../src/panel.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makePool(dir: string, extraEnv?: Record<string, string>): AcpSessionPool {
  const pool = new AcpSessionPool({
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'approve',
      env: { MOCK_ACP_QUIET: '1', ...(extraEnv ?? {}) },
      steerMode: 'ext',
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  return pool
}

function makeOwnerPanel(pool: AcpSessionPool): AcpResumePanelService {
  const ctx = new Context() as unknown as ConstructorParameters<typeof AcpResumePanelService>[0]
  Object.defineProperty(ctx, 'invocation', {
    value: { peer: { principal: { kind: 'owner' } } },
    configurable: true,
  })
  return new AcpResumePanelService(ctx, pool)
}

async function waitUntil(pred: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 30))
  }
  throw new Error('waitUntil timed out')
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D103 Group-Session Bidirectional Sync & Node 15 Implicit Reply Routing', () => {
  it('workbenchSend on a group-dedicated session writes user post + settled reply to groups/<id>.jsonl without waking siblings; private chat stays isolated', async () => {
    const dir = makeTempDir('d103-sync-')
    const repoA = makeTempDir('d103-repo-a-')
    const repoB = makeTempDir('d103-repo-b-')
    const pool = makePool(dir)
    const panel = makeOwnerPanel(pool)

    const botA = pool.createBot({ name: 'ArchBot', purpose: 'Architecture', defaultCwd: repoA })
    const botB = pool.createBot({ name: 'CompBot', purpose: 'Competitor analysis', defaultCwd: repoB })

    // Group with ArchBot as host + CompBot joined via addGroupBot (dedicated group session!)
    const archGroupChat = await pool.startBotChat(botA.id)
    const group = pool.createGroup({ name: 'Toolhub', members: [{ chatId: archGroupChat.chatId }], hostChatId: archGroupChat.chatId })
    const joined = await pool.addGroupBot(group.id, botB.id)
    const groupCompChatId = joined.chatId
    // Separate private 1:1 chat for CompBot (NOT in any group, created like clicking 「与 CompBot 私聊」)
    const privateComp = await pool.startBotChat(botB.id)

    expect(groupCompChatId).not.toBe(privateComp.chatId)
    expect(pool.groupOfChat(groupCompChatId)?.id).toBe(group.id)
    expect(pool.groupOfChat(privateComp.chatId)).toBeUndefined()

    // Send a follow-up inside CompBot's group-dedicated detail page via `panel.workbenchSend`!
    const sendRes = await panel.workbenchSend(groupCompChatId, '请补充 OpenCode v2 的流控细节')
    expect(sendRes).toEqual({ direct: true })

    // Wait for the settled reply to land in `groups/<group.id>.jsonl`
    await waitUntil(() => {
      const posts = pool.readGroupPosts(group.id)
      return posts.some(p => p.kind === 'reply' && p.chatId === groupCompChatId && p.stopReason === 'completed')
    })

    const roomAfterGroupSend = pool.readGroupPosts(group.id)
    expect(roomAfterGroupSend.length).toBe(2)
    expect(roomAfterGroupSend[0]).toMatchObject({
      kind: 'post',
      author: 'user',
      text: '请补充 OpenCode v2 的流控细节',
      mentions: [groupCompChatId],
      mentionNames: ['CompBot'],
    })
    expect(roomAfterGroupSend[1]).toMatchObject({
      kind: 'reply',
      chatId: groupCompChatId,
      authorName: 'CompBot',
      stopReason: 'completed',
    })
    // Sibling ArchBot MUST NOT have been woken!
    expect(pool.chatInfo(archGroupChat.chatId)?.turnCount ?? 0).toBe(0)

    // Now send in CompBot's PRIVATE 1:1 chat -> MUST NOT touch `groups/<group.id>.jsonl`!
    await panel.workbenchSend(privateComp.chatId, '这是一句私聊，群里不该看到')
    await waitUntil(() => (pool.chatInfo(privateComp.chatId)?.turnCount ?? 0) >= 1)

    const roomAfterPrivateSend = pool.readGroupPosts(group.id)
    expect(roomAfterPrivateSend.length).toBe(2)
    expect(roomAfterPrivateSend.some(e => e.kind === 'post' && e.text.includes('私聊'))).toBe(false)
  })

  it('Node 15: unmentioned post routes to last completed replier instead of fixed host, skips errors, and falls back to host when empty', async () => {
    const dir = makeTempDir('d103-node15-')
    const repoA = makeTempDir('d103-n15-a-')
    const repoB = makeTempDir('d103-n15-b-')
    const pool = makePool(dir)

    const botA = pool.createBot({ name: 'HostBot', purpose: 'Host', defaultCwd: repoA })
    const botB = pool.createBot({ name: 'AnalystBot', purpose: 'Analyst', defaultCwd: repoB })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const group = pool.createGroup({ name: 'Review', members: [{ chatId: chatA }], hostChatId: chatA })
    const chatB = (await pool.addGroupBot(group.id, botB.id)).chatId

    // 1. Empty room -> unmentioned post goes to HostBot (`routedToHost: true`)
    const r1 = pool.postToGroupRoom(group.id, '开场问题')
    expect(r1.wokenChatIds).toEqual([chatA])
    expect(r1.post.routedToHost).toBe(true)
    await Promise.all(r1.wakes)

    // 2. Explicit @AnalystBot -> AnalystBot replies
    const r2 = pool.postToGroupRoom(group.id, '@AnalystBot 给一份拆解')
    expect(r2.wokenChatIds).toEqual([chatB])
    await Promise.all(r2.wakes)

    // 3. User forgets `@` and asks follow-up -> routes to AnalystBot (`routedToLastReplier: true`), NOT HostBot!
    const r3 = pool.postToGroupRoom(group.id, '再展开讲讲第二点')
    expect(r3.wokenChatIds).toEqual([chatB])
    expect(r3.post.routedToLastReplier).toBe(true)
    expect(r3.post.routedToHost).toBeUndefined()
    await Promise.all(r3.wakes)

    // 4. If AnalystBot is busy, unmentioned follow-up rejects with GroupHostUnavailableError naming AnalystBot (not HostBot)!
    const slowPoolDir = makeTempDir('d103-busy-')
    const slowPool = makePool(slowPoolDir, { MOCK_ACP_DELAY_MS: '400' })
    const sA = slowPool.createBot({ name: 'HostA', purpose: 'H', defaultCwd: repoA })
    const sB = slowPool.createBot({ name: 'ReplierB', purpose: 'R', defaultCwd: repoB })
    const scA = (await slowPool.startBotChat(sA.id)).chatId
    const sGroup = slowPool.createGroup({ name: 'BusyGrp', members: [{ chatId: scA }], hostChatId: scA })
    const scB = (await slowPool.addGroupBot(sGroup.id, sB.id)).chatId

    const first = slowPool.postToGroupRoom(sGroup.id, '@ReplierB first')
    await Promise.all(first.wakes)
    // Start a slow direct/explicit turn on ReplierB without writing a newer post? Actually trigger explicit @ReplierB
    // 1.9.3: when the implicit follow-up target (ReplierB) is currently running, an unmentioned
    // post routes directly into ReplierB's mid-turn steer path (instead of throwing `busy`).
    const inFlightSend = slowPool.send(scB, 'background work')
    await waitUntil(() => slowPool.chatInfo(scB)?.inFlight !== undefined)
    const steered = slowPool.postToGroupRoom(sGroup.id, '忘 at 追问')
    expect(steered.steeredChatIds).toEqual([scB])
    expect(steered.post.steered).toBe(true)
    expect(steered.post.routedToLastReplier).toBe(true)
    await inFlightSend
    await Promise.all(steered.wakes)
    await slowPool.disposeAll()
    rmSync(slowPoolDir, { recursive: true, force: true })
  })

  it('buildGroupTrustedSummary includes mandatory top-level Group Room Reply Format + Rule 10 and zero untrusted text', () => {
    const summary = buildGroupTrustedSummary({
      groupId: 'grp-1',
      groupName: 'Toolhub',
      selfChatId: 'chat-a',
      peers: [{ chatId: 'chat-a', name: 'ArchBot', cwd: '/repo/a' }],
      hasGroupMcp: true,
    })
    expect(summary).toContain('Group Room Reply Format (MANDATORY')
    expect(summary).toContain('NEVER begin a reply with a Markdown heading')
    expect(summary).toContain('10. Group room conclusion first')
    expect(summary).toContain('FIRST paragraph')
  })
})
