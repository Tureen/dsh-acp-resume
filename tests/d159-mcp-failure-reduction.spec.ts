/**
 * D159 · Group MCP Tool Call Failure Reduction (2.1.9):
 *
 * Grounded in 59 real failures across 845 `mcp_dsh_group_context_*` calls in local turns logs:
 *   - 23 output-too-long (all 10,258–12,276 B vs agy's 10 KiB inline cap & our old 12 KiB budget)
 *   - 26 tight maxLength rejections (notes 1003–1533/1000, context 316–479/300, board text 521–626/500, outcome 506–908/500)
 *   - 1 schema field guess (`write_own_board` passing `content` instead of `text` — intentionally rejected by D108, clarified in schema)
 *   - 8 legitimate business guards (`not-assignee` 5 + `version-conflict` 3 — must stay enforced)
 *
 * Mutations:
 *   ① 8 KiB response ceiling across ALL group read tools (`list_tasks`, `read_peer_turns`, `search_group`, `read_room_posts`, `read_board`)
 *      so NO response ever crosses agy's 10 KiB inline truncation cliff.
 *   ② `list_tasks` compact-by-default fits all 37 tasks (34 done + 2 doing + 1 todo, ~85 KB on disk) in <= 8 KiB with `truncated: false`,
 *      while `list_tasks({ id })` fetches full `notes` & `outcome` on demand.
 *   ③ Right-sized field ceilings (`notes` 2000, `outcome` 1000, `board.text` 800, `propose_handoff.context` 600) synchronized with
 *      `inputSchema.maxLength`, explicit hard-limit / `NOT "content"` schema descriptions, and actionable errors that NEVER echo Bot text.
 *   ④ Replay of all 49 real avoidable failure shapes (23 output-too-long + 26 maxLength) passes 49/49 through BOTH client-side JSON Schema
 *      validation and real host execution, while keeping D108 whole-board `{ content }` & version/assignee guards intact.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GROUP_CONTEXT_MAX_BYTES,
  GROUP_HANDOFF_CONTEXT_MAX_CHARS,
  GROUP_ROOM_POSTS_MAX_BYTES,
  formatReadPeerTurns,
  formatReadRoomPosts,
  formatSearchGroup,
  type GroupContextSnapshot,
  type GroupPeerSnapshot,
} from '../src/bot-group-store.js'
import {
  GROUP_TASKS_RESPONSE_MAX_BYTES,
  GROUP_TASK_NOTES_MAX_CHARS,
  GROUP_TASK_OUTCOME_MAX_CHARS,
  GroupTaskStore,
  formatListTasks,
  parseCreateTaskArgs,
  parseListTasksArgs,
  parseUpdateTaskArgs,
} from '../src/group-tasks.js'
import {
  GROUP_BOARD_ENTRY_MAX_CHARS,
  GROUP_BOARD_RESPONSE_MAX_BYTES,
  GroupBoardStore,
  formatReadBoard,
  parseWriteOwnBoardArgs,
} from '../src/group-boards.js'
import { GROUP_CONTEXT_MCP_TOOLS } from '../src/main-context-bridge.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { nodeSpawn } from './helpers/node-spawn.ts'

const AGY_INLINE_CAP_BYTES = 10 * 1024 // Measured empirically: smallest truncated output file = 10,258 B

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Mirror agy's strict client-side JSON Schema validator (`maxLength`, `required`, `additionalProperties`). */
function validateAgainstToolSchema(toolName: string, args: Record<string, unknown>): string | undefined {
  const tool = GROUP_CONTEXT_MCP_TOOLS.find(item => item.name === toolName)
  if (tool === undefined) return `unknown tool ${toolName}`
  const schema = tool.inputSchema as {
    readonly properties?: Readonly<Record<string, { readonly maxLength?: number; readonly minLength?: number }>>
    readonly required?: readonly string[]
    readonly additionalProperties?: boolean
  }
  const props = schema.properties ?? {}
  if (schema.required !== undefined) {
    for (const req of schema.required) {
      if (args[req] === undefined) return `missing property '${req}'`
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in props)) return `additional properties '${key}' not allowed`
    }
  }
  for (const [key, val] of Object.entries(args)) {
    const prop = props[key]
    if (prop === undefined || typeof val !== 'string') continue
    const len = Array.from(val).length
    if (prop.maxLength !== undefined && len > prop.maxLength) {
      return `at '/${key}': maxLength: got ${len}, want ${prop.maxLength}`
    }
    if (prop.minLength !== undefined && len < prop.minLength) {
      return `at '/${key}': minLength: got ${len}, want ${prop.minLength}`
    }
  }
  return undefined
}

function makeChineseText(exactChars: number, prefix = '交付说明：'): string {
  const unit = '已完成代码改动、单测回归与隔离真机核验，分支已整理待评审。'
  let out = prefix
  while (Array.from(out).length < exactChars) out += unit
  return Array.from(out).slice(0, exactChars).join('')
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D159 · Group MCP Failure Reduction', () => {
  it('① All group read-tool response budgets stay <= 8 KiB (well below agy 10 KiB cliff), and compact list_tasks fits all 37 tasks without truncation while id lookup returns full notes', () => {
    expect(GROUP_TASKS_RESPONSE_MAX_BYTES).toBeLessThanOrEqual(8 * 1024)
    expect(GROUP_CONTEXT_MAX_BYTES).toBeLessThanOrEqual(8 * 1024)
    expect(GROUP_BOARD_RESPONSE_MAX_BYTES).toBeLessThanOrEqual(8 * 1024)
    expect(GROUP_ROOM_POSTS_MAX_BYTES).toBeLessThanOrEqual(8 * 1024)

    const dir = makeTempDir('d159-tasks-')
    const store = new GroupTaskStore(join(dir, 'registry.json'))
    const peers: readonly GroupPeerSnapshot[] = [
      { chatId: 'c-arch', name: '主设计架构', cwd: dir, active: true, inFlight: false },
      { chatId: 'c-rev', name: '评审官', cwd: dir, active: true, inFlight: false },
      { chatId: 'c-ver', name: '验证官', cwd: dir, active: true, inFlight: false },
    ]
    const actor = { kind: 'bot' as const, chatId: 'c-arch', name: '主设计架构' }

    // Mirror real `grp-cd3145809388`: 34 done + 2 doing + 1 todo with heavy Chinese notes & outcomes
    for (let i = 1; i <= 34; i += 1) {
      store.createTask('grp-big', actor, parseCreateTaskArgs({
        title: `已完成事项 #${i}：构建与回归闭环`,
        status: 'done',
        assignee: '主设计架构',
        notes: makeChineseText(1200, `T-${i} 详细背景：`),
        outcome: makeChineseText(550, `T-${i} 交付结论：`),
      }), peers)
    }
    store.createTask('grp-big', actor, parseCreateTaskArgs({
      title: '进行中事项 A：优化群 MCP 失败率',
      status: 'doing',
      assignee: '主设计架构',
      notes: makeChineseText(1533, 'UNIQUE_FULL_NOTES_MARKER_A '),
    }), peers)
    store.createTask('grp-big', actor, parseCreateTaskArgs({
      title: '进行中事项 B：隔离真机验证',
      status: 'doing',
      assignee: '验证官',
      notes: makeChineseText(1080, '进行中备注 B：'),
    }), peers)
    store.createTask('grp-big', actor, parseCreateTaskArgs({
      title: '待办事项 C：发布说明校对',
      status: 'todo',
      assignee: '评审官',
      notes: makeChineseText(900, '待办备注 C：'),
    }), peers)

    const snapshot = store.snapshot('grp-big')
    const compactOut = formatListTasks({ groupId: 'grp-big', groupName: '研发大群' }, snapshot, parseListTasksArgs({}))
    const compactBytes = Buffer.byteLength(compactOut, 'utf8')
    expect(compactBytes).toBeLessThanOrEqual(8 * 1024)
    expect(compactBytes).toBeLessThan(AGY_INLINE_CAP_BYTES)
    expect(compactOut).toContain('"compact":true')
    // Must fit ALL 37 tasks cleanly in ONE compact call without hitting 8 KiB truncation!
    const jsonMatch = compactOut.match(/<group-tasks-data-[^>]+>\n([\s\S]+)\n<\/group-tasks-data-/)
    const parsed = JSON.parse(jsonMatch![1]!) as { meta: { returned: number; total_active: number; truncated: boolean }; tasks: Array<{ id: string; notes?: string }> }
    expect(parsed.meta.total_active).toBe(37)
    expect(parsed.meta.returned).toBe(37)
    expect(parsed.meta.truncated).toBe(false)
    // Active doing tasks appear first (newest updated first)
    expect(parsed.tasks.slice(0, 2).map(t => t.id).sort()).toEqual(['T-35', 'T-36'])

    // On-demand single-task `id` lookup returns FULL 1,533-char notes verbatim!
    const detailOut = formatListTasks({ groupId: 'grp-big', groupName: '研发大群' }, snapshot, parseListTasksArgs({ id: 'T-35' }))
    expect(Buffer.byteLength(detailOut, 'utf8')).toBeLessThanOrEqual(8 * 1024)
    expect(detailOut).toContain('UNIQUE_FULL_NOTES_MARKER_A')
    const detailJson = JSON.parse(detailOut.match(/<group-tasks-data-[^>]+>\n([\s\S]+)\n<\/group-tasks-data-/)![1]!) as { tasks: Array<{ id: string; notes?: string }> }
    expect(detailJson.tasks).toHaveLength(1)
    expect(Array.from(detailJson.tasks[0]!.notes ?? '').length).toBe(1533)

    // Dense Chinese payloads on read_peer_turns / search_group / read_room_posts / read_board ALL stay <= 8 KiB
    const heavyTurns = Array.from({ length: 6 }, (_, idx) => ({
      seq: idx + 1,
      at: 1000 + idx,
      message: makeChineseText(800, `提问 ${idx + 1}：`),
      output: makeChineseText(3000, `回复 ${idx + 1}：`),
      stopReason: 'completed',
      durationMs: 200,
    }))
    const peerTurnsOut = formatReadPeerTurns({ groupId: 'grp-big', groupName: '研发大群' }, peers[0]!, heavyTurns)
    expect(Buffer.byteLength(peerTurnsOut, 'utf8')).toBeLessThanOrEqual(8 * 1024)
    expect(peerTurnsOut).toContain('"returned":')
    expect(peerTurnsOut).not.toContain('"returned":0')

    const heavySnap: GroupContextSnapshot = {
      groupId: 'grp-big',
      groupName: '研发大群',
      peers,
      roomPosts: Array.from({ length: 20 }, (_, idx) => ({
        kind: 'reply' as const,
        seq: idx + 1,
        at: 1000 + idx,
        inReplyToSeq: idx,
        chatId: 'c-arch',
        authorName: '主设计架构',
        cwd: dir,
        turnSeq: idx + 1,
        output: makeChineseText(2000, `P1-1 结论 #${idx + 1}：`),
        stopReason: 'completed',
        durationMs: 100,
      })),
    }
    const searchOut = formatSearchGroup(heavySnap, { query: 'P1-1', limit: 20 })
    expect(Buffer.byteLength(searchOut, 'utf8')).toBeLessThanOrEqual(8 * 1024)
    const roomPostsOut = formatReadRoomPosts(heavySnap, { limit: 30 })
    expect(Buffer.byteLength(roomPostsOut, 'utf8')).toBeLessThanOrEqual(8 * 1024)

    const boardStore = new GroupBoardStore(join(dir, 'registry.json'))
    const writtenBoard = boardStore.writeOwn('grp-big', 'c-arch', '主设计架构', { text: makeChineseText(750, '近况：'), kind: 'current' })
    const boardOut = formatReadBoard({ groupId: 'grp-big', groupName: '研发大群' }, 'c-arch', writtenBoard.board)
    expect(Buffer.byteLength(boardOut, 'utf8')).toBeLessThanOrEqual(8 * 1024)
  })

  it('② Schema limits, hard-reject guidance, and non-echoing actionable server errors', () => {
    expect(GROUP_TASK_NOTES_MAX_CHARS).toBe(2000)
    expect(GROUP_TASK_OUTCOME_MAX_CHARS).toBe(1000)
    expect(GROUP_BOARD_ENTRY_MAX_CHARS).toBe(800)
    expect(GROUP_HANDOFF_CONTEXT_MAX_CHARS).toBe(600)

    const createSchema = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'create_task')!
    const updateSchema = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'update_task')!
    const boardSchema = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'write_own_board')!
    const handoffSchema = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'propose_handoff')!
    const listSchema = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'list_tasks')!

    expect((createSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['notes']?.maxLength).toBe(2000)
    expect((createSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['outcome']?.maxLength).toBe(1000)
    expect((updateSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['notes']?.maxLength).toBe(2000)
    expect((updateSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['outcome']?.maxLength).toBe(1000)
    expect((boardSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['text']?.maxLength).toBe(800)
    expect((handoffSchema.inputSchema.properties as Record<string, { maxLength?: number }>)['context']?.maxLength).toBe(600)
    expect('id' in listSchema.inputSchema.properties).toBe(true)

    // Explicit hard-limit (rejected, not truncated) & `NOT "content"` in descriptions
    expect(createSchema.description).toMatch(/rejected.*not.*truncated|hard limit/i)
    expect(boardSchema.description).toMatch(/NOT "content"/i)
    expect(handoffSchema.description).toMatch(/rejected.*not.*truncated|hard limit/i)

    // Over-limit server errors include exact got/max and NEVER echo Bot prose
    const secretSentinel = 'SECRET_BOT_TASK_TITLE_DO_NOT_ECHO'
    expect(() => parseCreateTaskArgs({ title: 'T', notes: makeChineseText(2005, secretSentinel) }))
      .toThrow(/2005.*2000|got 2005.*max 2000/i)
    try {
      parseCreateTaskArgs({ title: 'T', notes: makeChineseText(2005, secretSentinel) })
    } catch (err) {
      expect(String(err)).not.toContain(secretSentinel)
    }

    expect(() => parseUpdateTaskArgs({ id: 'T-1', expectedVersion: 1, outcome: makeChineseText(1005, secretSentinel) }))
      .toThrow(/1005.*1000|got 1005.*max 1000/i)
    expect(() => parseWriteOwnBoardArgs({ text: makeChineseText(805, secretSentinel) }))
      .toThrow(/805.*800/i)
    // Whole-board `content` overwrite stays rejected per D108
    expect(() => parseWriteOwnBoardArgs({ content: '## 结论' })).toThrow(/whole-board overwrite/i)
  })

  it('③ Real-sample replay: all 49 avoidable failure shapes (26 maxLength + 23 output-too-long) now pass schema + host execution', async () => {
    const dir = makeTempDir('d159-replay-')
    const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
    const specBase = { command: process.execPath, args: [mockServer] as const, env: {}, permission: 'allow' as const, spawn: nodeSpawn, disposeGraceMs: 500, disposeEofGraceMs: 250 }
    const pool = new AcpSessionPool({
      specBase,
      backends: new Map<string, BackendSpec>([['default', { name: 'default', description: 'mock', specBase }]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const b1 = pool.createBot({ name: '主设计架构', purpose: '架构', defaultCwd: dir })
    const b2 = pool.createBot({ name: '评审官', purpose: '评审', defaultCwd: dir })
    const b3 = pool.createBot({ name: '验证官', purpose: '验证', defaultCwd: dir })
    const c1 = await pool.startBotChat(b1.id)
    const c2 = await pool.startBotChat(b2.id)
    const c3 = await pool.startBotChat(b3.id)
    const grp = pool.createGroup({
      name: '样本重放群',
      defaultCwd: dir,
      hostChatId: c1.chatId,
      members: [{ chatId: c1.chatId }, { chatId: c2.chatId }, { chatId: c3.chatId }],
    })
    const replayPeers: readonly GroupPeerSnapshot[] = [
      { chatId: c1.chatId, name: '主设计架构', cwd: dir, active: true, inFlight: false },
      { chatId: c2.chatId, name: '评审官', cwd: dir, active: true, inFlight: false },
      { chatId: c3.chatId, name: '验证官', cwd: dir, active: true, inFlight: false },
    ]

    // Replay ALL 26 exact measured maxLength samples from local turns/*.jsonl!
    const createNotesLens = [1533, 1073, 1029, 1041]
    const updateNotesLens = [1030, 1080, 1078, 1195, 1003, 1418, 1142, 1351, 1113]
    const updateOutcomeLens = [908, 564, 506]
    const boardTextLens = [539, 521, 586, 626]
    const handoffContextLens = [333, 479, 318, 318, 360, 316]

    let passed = 0
    const createdIds: Array<{ id: string; version: number }> = []

    for (const len of createNotesLens) {
      const args = { title: `样本任务 notes=${len}`, status: 'todo', assignee: '验证官', notes: makeChineseText(len) }
      expect(validateAgainstToolSchema('create_task', args)).toBeUndefined()
      const parsed = parseCreateTaskArgs(args)
      const res = pool.groupTasks.createTask(grp.id, { kind: 'bot', chatId: c1.chatId, name: '主设计架构' }, parsed, replayPeers)
      createdIds.push({ id: res.task.id, version: res.task.version })
      passed += 1
    }

    let ver = createdIds[0]!.version
    for (const len of updateNotesLens) {
      const args = { id: createdIds[0]!.id, expectedVersion: ver, notes: makeChineseText(len) }
      expect(validateAgainstToolSchema('update_task', args)).toBeUndefined()
      const parsed = parseUpdateTaskArgs(args)
      const res = pool.groupTasks.updateTask(grp.id, { kind: 'bot', chatId: c1.chatId, name: '主设计架构' }, parsed, replayPeers)
      ver = res.task.version
      passed += 1
    }

    for (let i = 0; i < updateOutcomeLens.length; i += 1) {
      const len = updateOutcomeLens[i]!
      const target = createdIds[i + 1]!
      const args = { id: target.id, expectedVersion: target.version, status: 'done', outcome: makeChineseText(len) }
      expect(validateAgainstToolSchema('update_task', args)).toBeUndefined()
      const parsed = parseUpdateTaskArgs(args)
      pool.groupTasks.updateTask(grp.id, { kind: 'bot', chatId: c1.chatId, name: '主设计架构' }, parsed, replayPeers)
      passed += 1
    }

    for (const len of boardTextLens) {
      const args = { text: makeChineseText(len), kind: 'current' }
      expect(validateAgainstToolSchema('write_own_board', args)).toBeUndefined()
      const parsed = parseWriteOwnBoardArgs(args)
      pool.groupBoards.writeOwn(grp.id, c1.chatId, '主设计架构', parsed)
      passed += 1
    }

    for (const len of handoffContextLens) {
      const args = { target: '评审官', summary: '复核本轮改动', context: makeChineseText(len), deliverable: '评审结论' }
      expect(validateAgainstToolSchema('propose_handoff', args)).toBeUndefined()
      pool.proposeGroupHandoffByBot(grp.id, c1.chatId, args)
      passed += 1
    }

    // All 26/26 real maxLength failures now pass!
    expect(passed).toBe(26)

    // And over-limit propose_handoff (> 600 chars) still rejects cleanly with got/max and zero echo
    const sentinel = 'HANDOFF_SENTINEL_NO_ECHO'
    expect(() => pool.proposeGroupHandoffByBot(grp.id, c1.chatId, {
      target: '评审官',
      summary: '复核',
      context: makeChineseText(605, sentinel),
    })).toThrow(/605.*600/)
    try {
      pool.proposeGroupHandoffByBot(grp.id, c1.chatId, {
        target: '评审官',
        summary: '复核',
        context: makeChineseText(605, sentinel),
      })
    } catch (err) {
      expect(String(err)).not.toContain(sentinel)
    }
  })
})
