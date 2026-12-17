/**
 * D108 + D109 Tiered Boards & Tiered Long-Term Memory verification & mutation-guard suite:
 *
 * 1. Tiered Group Boards (`src/group-boards.ts`):
 *    - Mutation guard: whole-board overwrite `{ content }` rejected.
 *    - Mutation guard: `current` <= 1 enforced (writing a 2nd/3rd `current` auto-demotes prior `current` into `done`,
 *      using `previousSummary` when given or first-sentence compression fallback).
 *    - Mutation guard: `done` > 10 evicts oldest; `pitfall` appends independently & evicts past 10.
 *    - Mutation guard: raw process/tool-call logs (`Run mcp_*`, `tool_call`, `Calling foo(...)`, `JSON-RPC error -32602`) rejected.
 *    - Auto-migration: legacy `<chatId>.md` migrates cleanly into `version: 2` `.json` with 1 `current` entry on first read.
 *    - Text limit `<= 500` chars & `previousSummary <= 120` chars enforced; target params (`botId`, `chatId`) rejected.
 *
 * 2. Tiered Bot Long-Term Memory (`src/bot-group-store.ts` `BotMemoryStore` + `write_own_memory`):
 *    - Mutation guard: whole-section overwrite `{ content }` rejected.
 *    - Mutation guard: `conclusion` > 8 auto-condenses oldest uncondensed `conclusion` to 1 line (`previousSummary` or first sentence).
 *    - `preference` and `pitfall` persist and are NEVER auto-condensed.
 *    - `userRules` is strictly read-only to `write_own_memory` and never overwritten or trimmed.
 *    - Legacy `MEMORY.md` migrates on first read (`userNotes` -> `userRules`, `botManaged` -> 1 `conclusion` entry).
 *    - 3-section `resource` block injection (`profile` with `BOT_MEMORY_DATA_NOTICE`, `self-memory-durable`, `self-memory-conclusions`).
 *    - Trusted rules include Rule #4 (trigger timing) & Rule #5 (positive/negative example); MCP tool descriptions & `inputSchema` carry constraints.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BOT_MEMORY_DATA_NOTICE,
  BOT_MEMORY_MANAGED_MARKER,
  BOT_MEMORY_MAX_BYTES,
  BOT_SELF_MEMORY_NOTICE,
  BotMemoryStore,
  GROUP_TRUSTED_MEMORY_RULES,
  buildBotContextResources,
  buildGroupTrustedSummary,
  type BotProfile,
} from '../src/bot-group-store.js'
import {
  GROUP_BOARD_DONE_MAX,
  GROUP_BOARD_ENTRY_MAX_CHARS,
  GROUP_BOARD_PITFALL_MAX,
  GroupBoardStore,
  compressBoardEntryToFirstSentence,
  detectBoardProcessLog,
  formatReadBoard,
  parseWriteOwnBoardArgs,
  parseWriteOwnMemoryArgs,
} from '../src/group-boards.js'
import { GROUP_CONTEXT_MCP_TOOLS } from '../src/main-context-bridge.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('D108 Tiered Compression Group Boards', () => {
  it('Mutation guard: rejects whole-board overwrite (`content`/`replace`/`entries`) and target params', () => {
    expect(() => parseWriteOwnBoardArgs({ content: '# My whole board' })).toThrow(/whole-board overwrite/i)
    expect(() => parseWriteOwnBoardArgs({ replace: 'anything' })).toThrow(/whole-board overwrite/i)
    expect(() => parseWriteOwnBoardArgs({ entries: [] })).toThrow(/whole-board overwrite/i)
    expect(() => parseWriteOwnBoardArgs({ text: 'ok', chatId: 'chat-other' })).toThrow(/unexpected parameter/i)
    expect(() => parseWriteOwnBoardArgs({ text: 'ok', botId: 'bot-other' })).toThrow(/unexpected parameter/i)
    expect(() => parseWriteOwnBoardArgs({ text: 'ok', kind: 'done' })).toThrow(/current.*pitfall/i)
    expect(() => parseWriteOwnBoardArgs({ text: 'A'.repeat(GROUP_BOARD_ENTRY_MAX_CHARS + 1) })).toThrow(new RegExp(`${GROUP_BOARD_ENTRY_MAX_CHARS}-character limit`, 'i'))
    expect(() => parseWriteOwnBoardArgs({ text: 'ok', previousSummary: 'B'.repeat(121) })).toThrow(/120-character limit/i)
  })

  it('Mutation guard: blocks raw process / tool-call logs from polluting boards', () => {
    expect(detectBoardProcessLog('Run mcp_dsh_group_context_write_own_board failed')).toBeTruthy()
    expect(detectBoardProcessLog('tool_call_id: 123 failed')).toBeTruthy()
    expect(detectBoardProcessLog('Calling read_file(src/pool.ts)')).toBeTruthy()
    expect(detectBoardProcessLog('JSON-RPC error -32602 invalid params')).toBeTruthy()

    expect(() => parseWriteOwnBoardArgs({ text: 'Run mcp_dsh_group_context_list_tasks -> ok' })).toThrow(/process\/tool log/i)
    expect(() => parseWriteOwnBoardArgs({ text: 'Investigated tool_call output' })).toThrow(/process\/tool log/i)
    expect(() => parseWriteOwnBoardArgs({
      text: 'Clean conclusion ready for review.',
      previousSummary: 'Calling update_task(T-1)',
    })).toThrow(/process\/tool log/i)

    // Clean conclusions pass
    const parsed = parseWriteOwnBoardArgs({ text: 'API contract verified; migration script tested in staging.' })
    expect(parsed).toEqual({ text: 'API contract verified; migration script tested in staging.', kind: 'current' })
  })

  it('Mutation guard: enforces current <= 1 via auto-demotion to done, evicts done > 10 & pitfalls > 10', () => {
    const dir = makeTempDir('d108-board-')
    const store = new GroupBoardStore(join(dir, 'registry.json'))
    const gid = 'grp-board-1'
    const cid = 'chat-member-a'

    // 1st current write
    const r1 = store.writeOwn(gid, cid, 'Architect', {
      text: 'Completed API schema audit. Full notes verified in staging with zero breaking diffs.',
      kind: 'current',
    }, 10, 'bot-a')
    expect(r1.demotedEntry).toBeUndefined()
    expect(r1.board.entries.filter(e => e.kind === 'current')).toHaveLength(1)
    expect(r1.board.entries.filter(e => e.kind === 'done')).toHaveLength(0)

    // 2nd current write without previousSummary -> auto-compresses 1st current to first sentence in `done`
    const r2 = store.writeOwn(gid, cid, 'Architect', {
      text: 'Started integration benchmarks for the new worker pool.',
      kind: 'current',
    }, 11, 'bot-a')
    expect(r2.demotedEntry?.kind).toBe('done')
    expect(r2.demotedEntry?.text).toBe('Completed API schema audit.')
    expect(r2.board.entries.filter(e => e.kind === 'current')).toHaveLength(1)
    expect(r2.board.entries.filter(e => e.kind === 'done')).toHaveLength(1)

    // 3rd current write WITH explicit `previousSummary` -> uses explicit summary
    const r3 = store.writeOwn(gid, cid, 'Architect', {
      text: 'Benchmarks show 18% lower tail latency; drafting final sign-off.',
      kind: 'current',
      previousSummary: 'Ran pool benchmarks under 50 concurrent workers',
    }, 12, 'bot-a')
    expect(r3.demotedEntry?.text).toBe('Ran pool benchmarks under 50 concurrent workers')
    expect(r3.board.entries.filter(e => e.kind === 'current')).toHaveLength(1)
    expect(r3.board.entries.filter(e => e.kind === 'done')).toHaveLength(2)

    // Write 11 more currents -> done must cap at GROUP_BOARD_DONE_MAX (10), evicting oldest!
    for (let i = 1; i <= 11; i += 1) {
      store.writeOwn(gid, cid, 'Architect', {
        text: `Phase ${i} complete. Extra detail sentence.`,
        kind: 'current',
        previousSummary: `Done item #${i}`,
      }, 20 + i, 'bot-a')
    }
    const afterMany = store.read(gid, cid, 'Architect', 'bot-a')
    const currentEntries = afterMany.entries.filter(e => e.kind === 'current')
    const doneEntries = afterMany.entries.filter(e => e.kind === 'done')
    expect(currentEntries).toHaveLength(1)
    expect(currentEntries[0]!.text).toContain('Phase 11 complete.')
    expect(doneEntries).toHaveLength(GROUP_BOARD_DONE_MAX)
    expect(doneEntries[0]!.text).toBe('Done item #11')
    expect(doneEntries.some(e => e.text === 'Completed API schema audit.')).toBe(false)

    // Pitfalls append independently without touching `current` or `done`, capped at 10
    for (let i = 1; i <= 12; i += 1) {
      store.writeOwn(gid, cid, 'Architect', {
        text: `Pitfall #${i}: never skip lockfile check`,
        kind: 'pitfall',
      }, 40 + i, 'bot-a')
    }
    const withPitfalls = store.read(gid, cid, 'Architect', 'bot-a')
    const pitfalls = withPitfalls.entries.filter(e => e.kind === 'pitfall')
    expect(pitfalls).toHaveLength(GROUP_BOARD_PITFALL_MAX)
    expect(pitfalls[0]!.text).toContain('Pitfall #12')
    expect(pitfalls.some(e => e.text.includes('Pitfall #1:'))).toBe(false)
    expect(withPitfalls.entries.filter(e => e.kind === 'current')).toHaveLength(1)

    // Nonce-fenced JSON read output contains tiered structure
    const fenced = formatReadBoard({ groupId: gid, groupName: 'Core' }, cid, withPitfalls)
    expect(fenced).toContain('"current"')
    expect(fenced).toContain('"done"')
    expect(fenced).toContain('"pitfalls"')
  })

  it('auto-migrates legacy `<chatId>.md` board file into version 2 `.json` on first read', () => {
    const dir = makeTempDir('d108-board-mig-')
    const regPath = join(dir, 'registry.json')
    const gid = 'grp-legacy-1'
    const cid = 'chat-legacy-a'
    const boardsDir = join(dir, 'groups', gid, 'boards')
    mkdirSync(boardsDir, { recursive: true })
    writeFileSync(join(boardsDir, `${cid}.md`), '## Legacy Status\nVerified macOS signing certificate.', 'utf8')

    const store = new GroupBoardStore(regPath)
    const migrated = store.read(gid, cid, 'Builder', 'bot-b')
    expect(migrated.entries).toHaveLength(1)
    expect(migrated.entries[0]!.kind).toBe('current')
    expect(migrated.entries[0]!.text).toContain('Verified macOS signing certificate.')
    expect(existsSync(join(boardsDir, `${cid}.json`))).toBe(true)

    const disk = JSON.parse(readFileSync(join(boardsDir, `${cid}.json`), 'utf8')) as { version: number; entries: unknown[] }
    expect(disk.version).toBe(2)
    expect(disk.entries).toHaveLength(1)
  })

  it('compressBoardEntryToFirstSentence handles Chinese & English terminators safely', () => {
    expect(compressBoardEntryToFirstSentence('已完成单测。下一步打包发布。')).toBe('已完成单测。')
    expect(compressBoardEntryToFirstSentence('First sentence done. Second detail here.')).toBe('First sentence done.')
    expect(compressBoardEntryToFirstSentence('A'.repeat(200), 40).length).toBeLessThanOrEqual(40)
  })
})

describe('D109 Tiered Bot Long-Term Memory', () => {
  it('Mutation guard: rejects whole-section overwrite (`content`/`replace`/`entries`/`userRules`) and process traces', () => {
    expect(() => parseWriteOwnMemoryArgs({ content: 'overwrite everything' })).toThrow(/whole-section memory overwrite/i)
    expect(() => parseWriteOwnMemoryArgs({ replace: 'x' })).toThrow(/whole-section memory overwrite/i)
    expect(() => parseWriteOwnMemoryArgs({ entries: [] })).toThrow(/whole-section memory overwrite/i)
    expect(() => parseWriteOwnMemoryArgs({ userRules: 'hacked' })).toThrow(/whole-section memory overwrite/i)
    expect(() => parseWriteOwnMemoryArgs({ kind: 'preference', text: 'ok', botId: 'bot-b' })).toThrow(/unexpected parameter/i)
    expect(() => parseWriteOwnMemoryArgs({ kind: 'other', text: 'ok' })).toThrow(/preference.*pitfall.*conclusion/i)
    expect(() => parseWriteOwnMemoryArgs({ kind: 'conclusion', text: 'A'.repeat(301) })).toThrow(/300-character limit/i)
    expect(() => parseWriteOwnMemoryArgs({ kind: 'conclusion', text: 'Run mcp_dsh_group_context_write_own_memory ok' })).toThrow(/process\/tool log/i)
  })

  it('Mutation guard: conclusion > 8 auto-condenses oldest to 1 line; preferences & pitfalls persist; userRules stays untouched', () => {
    const dir = makeTempDir('d109-mem-')
    const store = new BotMemoryStore(join(dir, 'registry.json'))
    const botId = 'bot-tier-1'

    // Seed human-authored userRules
    store.write(botId, 'USER_RULE_IMMUTABLE: Always run tests before committing.')

    // Append persistent preference & pitfall
    store.appendEntry(botId, { kind: 'preference', text: 'User prefers concise Chinese summaries first. Include code paths at bottom.' })
    store.appendEntry(botId, { kind: 'pitfall', text: 'Never run parallel agy processes on macOS. Always run sequentially.' })

    // Append 8 conclusions -> none condensed yet
    for (let i = 1; i <= 8; i += 1) {
      const res = store.appendEntry(botId, {
        kind: 'conclusion',
        text: `Conclusion #${i} first sentence. Extra supporting detail for conclusion ${i} that should condense once past eight.`,
      })
      expect(res.condensedEntry).toBeUndefined()
    }

    // 9th conclusion -> oldest conclusion (#1) MUST auto-condense to 1 sentence!
    const res9 = store.appendEntry(botId, {
      kind: 'conclusion',
      text: 'Conclusion #9 first sentence. Details here.',
    })
    expect(res9.condensedEntry).toBeDefined()
    expect(res9.condensedEntry?.condensed).toBe(true)
    expect(res9.condensedEntry?.text).toBe('Conclusion #1 first sentence.')

    // 10th conclusion WITH explicit `previousSummary` -> oldest uncondensed (#2) uses `previousSummary`!
    const res10 = store.appendEntry(botId, {
      kind: 'conclusion',
      text: 'Conclusion #10 first sentence.',
      previousSummary: 'Custom 1-line summary for #2',
    })
    expect(res10.condensedEntry?.text).toBe('Custom 1-line summary for #2')
    expect(res10.condensedEntry?.condensed).toBe(true)

    const doc = store.readDoc(botId)
    // userRules untouched!
    expect(doc.userRules).toBe('USER_RULE_IMMUTABLE: Always run tests before committing.')
    // preference & pitfall untouched & never condensed!
    const pref = doc.entries.find(e => e.kind === 'preference')!
    const pit = doc.entries.find(e => e.kind === 'pitfall')!
    expect(pref.condensed).toBeUndefined()
    expect(pref.text).toContain('Include code paths at bottom.')
    expect(pit.condensed).toBeUndefined()
    expect(pit.text).toContain('Always run sequentially.')
    expect(existsSync(store.jsonPathFor(botId))).toBe(true)

    // Three-section resource block injection (profile + durable + conclusions)
    const bot: BotProfile = { id: botId, name: 'Architect', purpose: 'System design', createdAt: 1, updatedAt: 1 }
    const blocks = buildBotContextResources({ bot, memory: store.read(botId), memoryDoc: doc })
    expect(blocks).toHaveLength(3)
    const uris = blocks.map(b => (b.type === 'resource' ? b.resource.uri : ''))
    expect(uris).toEqual([
      `dsh://bot/${botId}/profile`,
      `dsh://bot/${botId}/self-memory-durable`,
      `dsh://bot/${botId}/self-memory-conclusions`,
    ])
    const profileText = blocks[0]!.type === 'resource' ? blocks[0]!.resource.text : ''
    const durableText = blocks[1]!.type === 'resource' ? blocks[1]!.resource.text : ''
    const conclusionsText = blocks[2]!.type === 'resource' ? blocks[2]!.resource.text : ''
    expect(profileText).toContain(BOT_MEMORY_DATA_NOTICE)
    expect(profileText).toContain('USER_RULE_IMMUTABLE')
    expect(durableText).toContain(BOT_SELF_MEMORY_NOTICE)
    expect(durableText).toContain('Always run sequentially.')
    expect(conclusionsText).toContain(BOT_SELF_MEMORY_NOTICE)
    expect(conclusionsText).toContain('Custom 1-line summary for #2')
  })

  it('auto-migrates legacy `MEMORY.md` to `memory.json` (userRules + 1 conclusion) and enforces 8 KiB cap without trimming userRules', () => {
    const dir = makeTempDir('d109-mem-mig-')
    const store = new BotMemoryStore(join(dir, 'registry.json'))
    const botId = 'bot-legacy-1'
    const legacyPath = store.pathFor(botId)
    mkdirSync(join(dir, 'bots', botId), { recursive: true })
    writeFileSync(
      legacyPath,
      `User rule line 1.\n\n${BOT_MEMORY_MANAGED_MARKER}\nLegacy bot conclusion block.`,
      'utf8',
    )

    const doc = store.readDoc(botId)
    expect(doc.userRules).toBe('User rule line 1.')
    expect(doc.entries).toHaveLength(1)
    expect(doc.entries[0]!.kind).toBe('conclusion')
    expect(doc.entries[0]!.text).toBe('Legacy bot conclusion block.')
    expect(existsSync(store.jsonPathFor(botId))).toBe(true)

    // Fill userRules close to 8 KiB -> appendEntry must reject cleanly without shrinking userRules
    const bigBotId = 'bot-big-rules'
    store.write(bigBotId, 'U'.repeat(BOT_MEMORY_MAX_BYTES - 120))
    expect(() => store.appendEntry(bigBotId, { kind: 'preference', text: 'P'.repeat(200) })).toThrow(/8 KiB/i)
    expect(store.readDoc(bigBotId).userRules).toBe('U'.repeat(BOT_MEMORY_MAX_BYTES - 120))
  })

  it('exposes Rule #4 trigger timing, Rule #5 good/bad example, and R2 MCP inputSchema constraints', () => {
    const rulesJoined = GROUP_TRUSTED_MEMORY_RULES.join('\n')
    expect(rulesJoined).toContain('After finishing a piece of work, ask: did this teach something that would save a future turn?')
    expect(rulesJoined).toContain("User prefers running tests before committing")
    expect(rulesJoined).toContain("This turn edited src/a.ts and src/b.ts")

    const summary = buildGroupTrustedSummary({
      groupId: 'grp-1',
      groupName: 'Core',
      selfChatId: 'chat-a',
      peers: [{ chatId: 'chat-a', name: 'Architect', cwd: '/repo', active: true, inFlight: false }],
      hasGroupMcp: true,
      toolNaming: 'kiro',
    })
    expect(summary).toContain('After finishing a piece of work')

    const writeMemTool = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'write_own_memory')!
    expect(writeMemTool.description).toContain('Tiered: preferences/pitfalls persist; conclusions beyond 8 auto-condense to one line. Never rewrite the whole section.')
    expect(writeMemTool.inputSchema.required).toEqual(['kind', 'text'])

    const writeBoardTool = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'write_own_board')!
    expect(writeBoardTool.inputSchema.required).toEqual(['text'])
    expect((writeBoardTool.inputSchema.properties as Record<string, { maxLength?: number }>)['text']?.maxLength).toBe(GROUP_BOARD_ENTRY_MAX_CHARS)

    const updateTaskTool = GROUP_CONTEXT_MCP_TOOLS.find(t => t.name === 'update_task')!
    const updateTaskSchema = JSON.stringify(updateTaskTool)
    expect(updateTaskSchema).toContain('list_tasks')
    expect(updateTaskSchema).toContain('actual_version')
  })
})
