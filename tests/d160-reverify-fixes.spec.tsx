// @vitest-environment jsdom
/**
 * D160 · 2.1.9 Reverify Fixes (2 High + 4 Medium + 3 Weak-Test Guards):
 *
 * High ①:
 *   - Single-task `list_tasks({ id })` uses its own budget (`GROUP_TASK_SINGLE_RESPONSE_MAX_BYTES`,
 *     strictly < agy 10 KiB cliff), clips long `notes`/`outcome` field-by-field with `truncated_fields`
 *     when a dual-maxed task exceeds budget, and NEVER drops the task (`returned === 1`).
 *   - `formatTaskMutation` (`create_task` / `update_task` / `delete_task`) and `formatTaskConflict`
 *     return lean receipts (id/title/status/version/has_notes/has_outcome) WITHOUT echoing `notes`/`outcome`.
 * High ②:
 *   - `formatReadBoard` enforces `GROUP_BOARD_RESPONSE_MAX_BYTES` (8 KiB), removes duplicate `content`,
 *     always preserves `current`, trims oldest `done` then oldest `pitfalls`, and marks `meta.truncated`.
 * Medium ①:
 *   - `list_tasks` supports `offset` / `limit` pagination with `total` / `offset` / `returned` / `next_offset`
 *     so 37-task groups with realistic 45-char Chinese titles can be paged completely inside 8 KiB.
 * Medium ②:
 *   - `formatReadPeerTurns` fallback shrinks `tool_summary` and `changed_files` progressively so a heavy
 *     newest turn (dense Chinese + 24 tools + 32 files) STILL returns `returned === 1` inside 8 KiB.
 * Medium ③:
 *   - Client partial attachment steer (`@kiroRunning @agyIdle` + staged file): renders non-blocking
 *     `[data-room-steer-attachment-notice]`, keeps Send button enabled, and invokes `onPost`.
 * Medium ④ + Weak-Test Guard ③:
 *   - `list_tasks` tool description matches 160/120 code constants & documents pagination;
 *   - `has_notes`, `has_outcome`, `detail_hint`, and `id` lookup for soft-deleted tasks are asserted;
 *   - Non-echo of raw secret text is verified on `update_task.outcome` and `write_own_board.text`.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => {
    let offset = 0
    const items = Array.from({ length: count }, (_, index) => {
      const size = estimateSize(index)
      const item = { index, start: offset, size, key: index }
      offset += size
      return item
    })
    return {
      getVirtualItems: () => items,
      getTotalSize: () => offset,
      measureElement: () => {},
      scrollToIndex: () => {},
      measure: () => {},
    }
  },
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSendOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children }: { open: boolean; title: string; children?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@deepseek-ai/dsh-client-ui-session-panel/client', () => ({
  SessionPanelRunningOrb: () => <span data-running-orb="" />,
}))

import {
  formatReadPeerTurns,
  GROUP_CONTEXT_MAX_BYTES,
  type GroupPeerTurnSnapshot,
} from '../src/bot-group-store.ts'
import {
  formatReadBoard,
  GROUP_BOARD_RESPONSE_MAX_BYTES,
  GroupBoardStore,
  parseWriteOwnBoardArgs,
} from '../src/group-boards.ts'
import {
  formatListTasks,
  formatTaskConflict,
  formatTaskMutation,
  GROUP_TASK_NOTES_MAX_CHARS,
  GROUP_TASK_OUTCOME_MAX_CHARS,
  GROUP_TASKS_RESPONSE_MAX_BYTES,
  GroupTaskConflictError,
  GroupTaskStore,
  parseListTasksArgs,
  parseUpdateTaskArgs,
} from '../src/group-tasks.ts'
import { GROUP_CONTEXT_MCP_TOOLS } from '../src/main-context-bridge.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupPostFile,
  PanelGroupRecord,
} from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix = 'd160-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function extractFencedJson<T>(text: string): T {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error(`No JSON object found in:\n${text}`)
  return JSON.parse(text.slice(start, end + 1)) as T
}

function repeatToChars(seed: string, target: number): string {
  const unit = Array.from(seed)
  const out: string[] = []
  while (out.length < target) {
    for (const ch of unit) {
      if (out.length >= target) break
      out.push(ch)
    }
  }
  return out.join('')
}

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

afterEach(() => {
  cleanup()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

describe('D160 · 2.1.9 Reverify Fixes', () => {
  it('① High 1: dual-maxed task (2000 notes + 1000 outcome) returns 1 task via list_tasks({ id }) with truncated_fields, and write/conflict receipts stay lean without echoing notes/outcome', () => {
    const dir = makeTempDir('d160-task-')
    const store = new GroupTaskStore(join(dir, 'registry.json'))
    const actor = { kind: 'bot' as const, chatId: 'chat-a', name: '主设计架构' }
    const fullNotes = repeatToChars('【满额背景】端到端协议兼容性与回放校验细节说明，覆盖跨进程重连与共享域约束。', GROUP_TASK_NOTES_MAX_CHARS)
    const fullOutcome = repeatToChars('【满额结论】全量测试与真机验收全部通过，附改动清单与回归验证记录。', GROUP_TASK_OUTCOME_MAX_CHARS)

    const peers = [{ chatId: 'chat-a', name: '主设计架构', cwd: '/tmp/ws' }]
    const created = store.createTask('grp-1', actor, {
      title: '满额读写预算配平验证事项（2000 字背景 + 1000 字结论）',
      status: 'done',
      assignee: '主设计架构',
      notes: fullNotes,
      outcome: fullOutcome,
    }, peers)

    // Single-task `list_tasks({ id })` MUST return 1 task (NEVER 0!), stay under agy's 10 KiB cliff,
    // and report `truncated_fields` when dual-maxed content exceeds the single-task budget.
    const singleOut = formatListTasks(
      { groupId: 'grp-1', groupName: '测试群' },
      store.snapshot('grp-1'),
      parseListTasksArgs({ id: created.task.id }),
    )
    expect(Buffer.byteLength(singleOut, 'utf8')).toBeLessThan(10 * 1024)
    const singleJson = extractFencedJson<{
      meta: { returned: number; truncated: boolean }
      tasks: Array<{ id: string; notes?: string; outcome?: string; truncated_fields?: string[] }>
    }>(singleOut)
    expect(singleJson.meta.returned).toBe(1)
    expect(singleJson.tasks).toHaveLength(1)
    expect(singleJson.tasks[0]!.id).toBe(created.task.id)
    expect((singleJson.tasks[0]!.notes ?? '').length).toBeGreaterThan(500)
    expect((singleJson.tasks[0]!.outcome ?? '').length).toBeGreaterThan(200)
    expect(singleJson.tasks[0]!.truncated_fields).toBeDefined()
    expect(singleJson.tasks[0]!.truncated_fields!.length).toBeGreaterThan(0)
    expect(singleJson.meta.truncated).toBe(true)

    // Single-field maxed task (2000-char notes, no outcome) fits cleanly without truncation!
    const notesOnly = store.createTask('grp-1', actor, {
      title: '单字段满额 2000 字任务',
      status: 'doing',
      assignee: '主设计架构',
      notes: fullNotes,
    }, peers)
    const notesOnlyOut = formatListTasks(
      { groupId: 'grp-1', groupName: '测试群' },
      store.snapshot('grp-1'),
      parseListTasksArgs({ id: notesOnly.task.id }),
    )
    expect(Buffer.byteLength(notesOnlyOut, 'utf8')).toBeLessThan(10 * 1024)
    const notesOnlyJson = extractFencedJson<{
      meta: { returned: number; truncated: boolean }
      tasks: Array<{ notes?: string; truncated_fields?: string[] }>
    }>(notesOnlyOut)
    expect(notesOnlyJson.meta.returned).toBe(1)
    expect(notesOnlyJson.meta.truncated).toBe(false)
    expect(notesOnlyJson.tasks[0]!.truncated_fields).toBeUndefined()
    expect(Array.from(notesOnlyJson.tasks[0]!.notes ?? '').length).toBe(GROUP_TASK_NOTES_MAX_CHARS)

    // Create/Update receipts MUST NOT echo full notes/outcome (< 3 KiB, safe from 10 KiB cliff)
    const createReceipt = formatTaskMutation({ groupId: 'grp-1', groupName: '测试群' }, 'created', created.task, created.revision)
    expect(Buffer.byteLength(createReceipt, 'utf8')).toBeLessThan(3 * 1024)
    const createBody = extractFencedJson<{ task: Record<string, unknown> }>(createReceipt)
    expect(createBody.task['id']).toBe(created.task.id)
    expect(createBody.task['version']).toBe(1)
    expect(createBody.task['status']).toBe('done')
    expect(createBody.task['notes']).toBeUndefined()
    expect(createBody.task['outcome']).toBeUndefined()
    expect(createBody.task['has_notes']).toBe(true)
    expect(createBody.task['has_outcome']).toBe(true)

    // Conflict receipt MUST also stay lean without echoing notes/outcome
    const conflictOut = formatTaskConflict(
      { groupId: 'grp-1', groupName: '测试群' },
      new GroupTaskConflictError(created.task, 0),
    )
    expect(Buffer.byteLength(conflictOut, 'utf8')).toBeLessThan(3 * 1024)
    const conflictBody = extractFencedJson<{ conflict: boolean; actual_version: number; latest_task: Record<string, unknown> }>(conflictOut)
    expect(conflictBody.conflict).toBe(true)
    expect(conflictBody.actual_version).toBe(1)
    expect(conflictBody.latest_task['notes']).toBeUndefined()
    expect(conflictBody.latest_task['outcome']).toBeUndefined()
    expect(conflictBody.latest_task['has_notes']).toBe(true)
    expect(conflictBody.latest_task['has_outcome']).toBe(true)
  })

  it('② High 2: formatReadBoard enforces 8 KiB cap, drops duplicate content, preserves full current, trims oldest done/pitfalls, and sets meta.truncated', () => {
    const dir = makeTempDir('d160-board-')
    const store = new GroupBoardStore(join(dir, 'registry.json'))
    const gid = 'grp-board'
    const cid = 'chat-arch'

    // Write 11 currents (demoting 10 to `done`) + 10 heavy pitfalls -> raw board > 30 KB!
    for (let i = 1; i <= 11; i += 1) {
      store.writeOwn(gid, cid, '主设计架构', {
        kind: 'current',
        text: i === 11
          ? `【当前进展-必须完整保留】${repeatToChars('当前正在推进 2.1.9 复验修复与隔离真机端到端核验。', 600)}`
          : `第 ${i} 轮阶段结论：完成模块 #${i} 的接口重构与回归测试。`,
        previousSummary: i > 1 ? `第 ${i - 1} 轮已完成归档：${repeatToChars('包含回归验证与边界核对。', 95)}` : undefined,
      })
    }
    for (let p = 1; p <= 10; p += 1) {
      store.writeOwn(gid, cid, '主设计架构', {
        kind: 'pitfall',
        text: `【坑 #${p}】${repeatToChars('跨进程重连或客户端截断崖注意事项与规避手册说明。', 680)}`,
      })
    }

    const board = store.read(gid, cid, '主设计架构')
    expect(board.bytes).toBeGreaterThan(20 * 1024)

    const out = formatReadBoard({ groupId: gid, groupName: '研发大群' }, cid, board)
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(GROUP_BOARD_RESPONSE_MAX_BYTES)
    const parsed = extractFencedJson<{
      meta: { total_done: number; returned_done: number; total_pitfalls: number; returned_pitfalls: number; truncated: boolean }
      board: {
        current: { text: string } | null
        done: Array<{ text: string }>
        pitfalls: Array<{ text: string }>
        content?: unknown
      }
    }>(out)

    // Duplicate Markdown `content` MUST be omitted
    expect(parsed.board.content).toBeUndefined()
    // Full `current` MUST be preserved intact
    expect(parsed.board.current?.text).toContain('【当前进展-必须完整保留】')
    expect(Array.from(parsed.board.current?.text ?? '').length).toBeGreaterThan(600)
    // Truncated metadata accurate & newest pitfall retained over oldest
    expect(parsed.meta.truncated).toBe(true)
    expect(parsed.meta.total_done).toBe(10)
    expect(parsed.meta.total_pitfalls).toBe(10)
    expect(parsed.meta.returned_done + parsed.meta.returned_pitfalls).toBeLessThan(20)
    if (parsed.board.pitfalls.length > 0) {
      expect(parsed.board.pitfalls[0]!.text).toContain('【坑 #10】')
    }
  })

  it('③ Medium 1: list_tasks paginates 37 tasks with realistic 45-char titles via offset/limit & next_offset inside 8 KiB', () => {
    const dir = makeTempDir('d160-page-')
    const store = new GroupTaskStore(join(dir, 'registry.json'))
    const actor = { kind: 'bot' as const, chatId: 'chat-a', name: '主设计架构' }

    const peers = [{ chatId: 'chat-a', name: '主设计架构', cwd: '/tmp/ws' }]
    for (let i = 1; i <= 34; i += 1) {
      store.createTask('grp-37', actor, {
        title: `真实里程碑工作事项 #${String(i).padStart(2, '0')}：多后端会话池重连与共享域协议对齐检查验收`,
        status: 'done',
        assignee: '主设计架构',
        notes: `事项 #${i} 详细背景说明`,
        outcome: `事项 #${i} 已完成交付并通过全量回归验收`,
      }, peers)
    }
    store.createTask('grp-37', actor, {
      title: '受阻事项：等待外部环境开通云端服务并核对签名版本一致性的端到端验证',
      status: 'blocked',
      assignee: '主设计架构',
      blockedReason: '等待远端服务升级到 0.2.8',
      notes: repeatToChars('受阻排查记录与日志路径说明。', 400),
    }, peers)
    store.createTask('grp-37', actor, {
      title: '进行中事项一：补齐群组 MCP 单条读预算与看板 8 KiB 硬上限回归用例',
      status: 'doing',
      assignee: '主设计架构',
      notes: repeatToChars('进行中进展与改造方案摘要。', 400),
    }, peers)
    store.createTask('grp-37', actor, {
      title: '进行中事项二：隔离 0.3.0 真机端到端翻页与满额任务读取截图核验',
      status: 'doing',
      assignee: '主设计架构',
      notes: '准备两张隔离真机截图',
    }, peers)

    const snap = store.snapshot('grp-37')
    const seenIds = new Set<string>()
    let offset = 0
    let pages = 0
    while (true) {
      pages += 1
      const pageOut = formatListTasks(
        { groupId: 'grp-37', groupName: '真实大群' },
        snap,
        parseListTasksArgs(offset === 0 ? {} : { offset }),
      )
      expect(Buffer.byteLength(pageOut, 'utf8')).toBeLessThanOrEqual(GROUP_TASKS_RESPONSE_MAX_BYTES)
      const json = extractFencedJson<{
        meta: { total: number; offset: number; returned: number; next_offset?: number; truncated: boolean; detail_hint?: string }
        tasks: Array<{ id: string }>
      }>(pageOut)
      expect(json.meta.total).toBe(37)
      expect(json.meta.offset).toBe(offset)
      expect(json.meta.returned).toBeGreaterThan(0)
      expect(json.meta.detail_hint).toBeTruthy()
      for (const item of json.tasks) seenIds.add(item.id)
      if (json.meta.next_offset === undefined) break
      offset = json.meta.next_offset
      if (pages > 10) throw new Error('Pagination loop did not terminate')
    }

    expect(pages).toBeGreaterThanOrEqual(2)
    expect(seenIds.size).toBe(37)

    // Explicit offset + limit works accurately
    const sliceOut = formatListTasks(
      { groupId: 'grp-37', groupName: '真实大群' },
      snap,
      parseListTasksArgs({ offset: 5, limit: 4 }),
    )
    const sliceJson = extractFencedJson<{ meta: { total: number; offset: number; returned: number; next_offset?: number }; tasks: Array<{ id: string }> }>(sliceOut)
    expect(sliceJson.meta.total).toBe(37)
    expect(sliceJson.meta.offset).toBe(5)
    expect(sliceJson.meta.returned).toBe(4)
    expect(sliceJson.meta.next_offset).toBe(9)
    expect(sliceJson.tasks).toHaveLength(4)
  })

  it('④ Medium 2 + Weak-Test Guard ②: read_peer_turns fallback shrinks tool_summary & changed_files so a heavy turn (24 tools + 32 files + dense CJK) STILL returns 1 turn inside 8 KiB', () => {
    const heavyTurn: GroupPeerTurnSnapshot = {
      seq: 99,
      at: Date.now(),
      message: repeatToChars('请完整核对仓库所有子模块的协议适配、兼容表与端到端回归结果。', 950),
      output: repeatToChars('已完成全量代码审计与回归测试，以下是关键修改点与风险核对结论。', 1500),
      stopReason: 'completed',
      durationMs: 42_000,
      toolSummary: Array.from({ length: 24 }, (_, idx) => ({
        kind: 'execute',
        title: `执行步骤 #${idx + 1}：运行子模块端到端验证与协议帧抓取脚本 verify-module-${idx + 1}.mjs`,
        status: 'completed',
      })),
      changedFiles: Array.from({ length: 32 }, (_, idx) =>
        `src/modules/subagent-acp/adapters/backend-handler-implementation-part-${String(idx + 1).padStart(2, '0')}.ts`,
      ),
    }

    const out = formatReadPeerTurns(
      { groupId: 'grp-heavy', groupName: '研发群' },
      { chatId: 'chat-a', name: '构建师', cwd: '/tmp/repo' },
      [heavyTurn],
    )
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(GROUP_CONTEXT_MAX_BYTES)
    const parsed = extractFencedJson<{
      meta: { returned: number; truncated: boolean }
      turns: Array<{ seq: number; tool_summary?: unknown[]; changed_files?: unknown[] }>
    }>(out)

    // MUST guarantee returned === 1 (NOT 0!) and trimmed tool_summary / changed_files
    expect(parsed.meta.returned).toBe(1)
    expect(parsed.meta.truncated).toBe(true)
    expect(parsed.turns).toHaveLength(1)
    expect(parsed.turns[0]!.seq).toBe(99)
    expect((parsed.turns[0]!.tool_summary ?? []).length).toBeLessThan(24)
    expect((parsed.turns[0]!.changed_files ?? []).length).toBeLessThan(32)
  })

  it('⑤ Medium 3: client partial attachment steer (@kiroRunning @agyIdle + staged file) renders non-blocking notice, keeps Send enabled, and invokes onPostMessage', async () => {
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: ['chat-agy'], steeredChatIds: [], skipped: ['chat-kiro'] }))
    const uploadedFile: PanelGroupPostFile = { path: '/tmp/spec.md', name: 'spec.md', mimeType: 'text/markdown', size: 256 }
    const onUploadFile = vi.fn(async () => uploadedFile)

    const bots: PanelBotProfile[] = [
      { id: 'bot-kiro', name: '甲Kiro', purpose: '研发', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-agy', name: '乙Agy', purpose: '架构', createdAt: 1000, updatedAt: 1000 },
    ]
    const kiroChat: PanelChat = {
      chatId: 'chat-kiro', botId: 'bot-kiro', remoteSessionId: 'r-k', cwd: '/tmp/ws',
      backend: 'kiro', backendDisplay: 'Kiro CLI', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported', direct: true, groupId: 'grp-partial',
      inFlight: { startedAt: 3000, groupId: 'grp-partial' },
      effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const agyChat = {
      chatId: 'chat-agy', botId: 'bot-agy', remoteSessionId: 'r-a', cwd: '/tmp/ws',
      backend: 'agy', backendDisplay: 'Antigravity', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported' as const, steerWithAttachments: true, direct: true as const, groupId: 'grp-partial',
      effectiveCapabilities: { image: true, embeddedContext: true },
    } as PanelChat
    const group: PanelGroupRecord = {
      id: 'grp-partial', name: '混合后端群', hostChatId: 'chat-agy',
      members: [{ chatId: 'chat-kiro', displayName: '甲Kiro' }, { chatId: 'chat-agy', displayName: '乙Agy' }],
      createdAt: 1000, updatedAt: 2000, decisionCount: 0,
    }
    const snap: GroupRoomSnapshot = { status: 'ready', group, entries: [], handoffs: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: kiroChat, entries: [], hasMore: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }

    const view = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[kiroChat, agyChat]}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onUploadFile={onUploadFile}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Stage a file attachment
    const fileInput = view.container.querySelector<HTMLInputElement>('[data-room-image-input]')!
    const mdFile = new File(['# Design Spec'], 'spec.md', { type: 'text/markdown' })
    fireEvent.change(fileInput, { target: { files: [mdFile] } })
    await waitFor(() => expect(onUploadFile).toHaveBeenCalledTimes(1))

    // Mention BOTH running kiro (unsupported) AND idle agy (deliverable)
    const textarea = view.container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(textarea, { target: { value: '@甲Kiro @乙Agy 请看这份设计稿' } })

    // D168: Non-blocking split queue hint MUST appear, naming both queued (甲Kiro) and immediate (乙Agy) bots
    await waitFor(() => {
      const notice = view.container.querySelector('[data-room-queue-hint]')
      expect(notice).not.toBeNull()
      expect(notice!.textContent).toContain('甲Kiro')
      expect(notice!.textContent).toContain('乙Agy')
    })

    // Send button MUST stay enabled (NOT blocked!) and clicking it MUST call onPostMessage
    const sendBtn = view.container.querySelector<HTMLButtonElement>('[data-room-send]')!
    expect(sendBtn.disabled).toBe(false)
    fireEvent.click(sendBtn)
    await waitFor(() => expect(onPostMessage).toHaveBeenCalledTimes(1))
  })

  it('⑥ Weak-Test Guard ③ + Medium 4: Bot signals (has_notes, has_outcome, detail_hint, id on soft-deleted task), schema/description 160/120 + pagination alignment, and non-echo on update_task.outcome & write_own_board.text', () => {
    const dir = makeTempDir('d160-signals-')
    const store = new GroupTaskStore(join(dir, 'registry.json'))
    const actor = { kind: 'bot' as const, chatId: 'chat-a', name: '主设计架构' }

    const peers = [{ chatId: 'chat-a', name: '主设计架构', cwd: '/tmp/ws' }]
    const doneTask = store.createTask('grp-sig', actor, {
      title: '已完成带备注与结论任务',
      status: 'done',
      assignee: '主设计架构',
      notes: '这是用于验证 has_notes 信号的背景说明',
      outcome: '这是用于验证 has_outcome 信号的结论',
    }, peers)
    const deletedTask = store.createTask('grp-sig', actor, {
      title: '已软删待审计任务',
      status: 'todo',
      notes: '软删后仍可通过 id 查回全文',
    }, peers)
    store.deleteTask('grp-sig', actor, { id: deletedTask.task.id, expectedVersion: 1, reason: '重复建单' })

    // Unfiltered compact list MUST emit detail_hint + has_notes + has_outcome on done task
    const listOut = formatListTasks({ groupId: 'grp-sig', groupName: '信号群' }, store.snapshot('grp-sig'), {})
    const listJson = extractFencedJson<{
      meta: { detail_hint?: string }
      tasks: Array<{ id: string; has_notes?: boolean; has_outcome?: boolean }>
    }>(listOut)
    expect(listJson.meta.detail_hint).toContain('id')
    const listedDone = listJson.tasks.find(item => item.id === doneTask.task.id)!
    expect(listedDone.has_notes).toBe(true)
    expect(listedDone.has_outcome).toBe(true)

    // `list_tasks({ id })` MUST still return a soft-deleted task even without `includeDeleted: true`
    const deletedLookupOut = formatListTasks(
      { groupId: 'grp-sig', groupName: '信号群' },
      store.snapshot('grp-sig'),
      parseListTasksArgs({ id: deletedTask.task.id }),
    )
    const deletedLookupJson = extractFencedJson<{ tasks: Array<{ id: string; notes?: string; deleted_at?: number }> }>(deletedLookupOut)
    expect(deletedLookupJson.tasks).toHaveLength(1)
    expect(deletedLookupJson.tasks[0]!.id).toBe(deletedTask.task.id)
    expect(deletedLookupJson.tasks[0]!.notes).toContain('软删后仍可通过 id 查回全文')
    expect(deletedLookupJson.tasks[0]!.deleted_at).toBeTypeOf('number')

    // Tool description MUST align with code constants (160 / 120) and document offset / limit
    const listTool = GROUP_CONTEXT_MCP_TOOLS.find(tool => tool.name === 'list_tasks')!
    expect(listTool.description).toContain('160')
    expect(listTool.description).toContain('120')
    expect(listTool.description).not.toContain('200-char')
    expect(listTool.description).not.toContain('160-char outcome')
    const props = listTool.inputSchema.properties as Record<string, unknown>
    expect(props['offset']).toBeDefined()
    expect(props['limit']).toBeDefined()

    // Non-echo check on update_task.outcome and write_own_board.text
    const outcomeSecret = 'SECRET_OUTCOME_MARKER_99182'
    try {
      parseUpdateTaskArgs({ id: 'T-1', expectedVersion: 1, outcome: `${outcomeSecret}${'x'.repeat(1100)}` })
      expect.unreachable('should reject oversized outcome')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toContain('1000')
      expect(msg).not.toContain(outcomeSecret)
    }

    const boardSecret = 'SECRET_BOARD_MARKER_77341'
    try {
      parseWriteOwnBoardArgs({ kind: 'current', text: `${boardSecret}${'y'.repeat(900)}` })
      expect.unreachable('should reject oversized board text')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toContain('800')
      expect(msg).not.toContain(boardSecret)
    }
  })
})
