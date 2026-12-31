// @vitest-environment jsdom
/**
 * D189 · Shared Domain Evolution (2.3.4):
 *
 * ① Group Agreements (`groupRules`, human-authored, read-only to Bots, <= 2 KiB UTF-8):
 *    - `pinGroupRule` strips `↩ 回复你的提问: …` prefix, deduplicates idempotently, enforces 2 KiB cap, NEVER wakes Bots.
 *    - Injects `dsh://group/<id>/agreements` (distinct from `dsh://group/<id>/rules`) on 1st turn, re-injects on update
 *      and on clear (explicit cleared notice), skips when unchanged, persists across pool restart.
 *    - Strictly read-only for Bots: zero new MCP tools (still 16 group tools); `write_own_board` rejects `groupRules`.
 * ② Task Single-Prerequisite Cycle Guard & Deliverable Clickable Links (zero new schema fields):
 *    - `create_task` / `update_task` MCP schemas document prerequisite task ID `"T-1"` in `blockedOn`.
 *    - Self-dependency (`T-1 -> T-1`), 2-hop cycle (`T-1 <-> T-2`), and 3-hop cycle (`T-1 -> T-3 -> T-2 -> T-1`) rejected.
 * ③ Board MCP Freshness (`list_boards` & `read_board`):
 *    - Exposes `room_latest_seq`, `source_post_seq`, and `user_posts_since_update` counting ONLY human `kind: 'post'` entries
 *      (bot replies & system traces never inflate it); stays strictly <= 8 KiB even on maxed boards.
 * ④ UI `GroupSettingsModal` & `groupEqual`:
 *    - Edits `groupRules` with live UTF-8 byte counter, blocks save > 2 KiB, persists update/clear, `groupEqual` detects changes.
 * ⑤ UI `SharedDomainPanel` (D101-B read-only invariant preserved):
 *    - Zero `<input>`/`<textarea>`; collapsible read-only `群约定（N 条）` strip at top of Boards (collapsed by default, unmounted body,
 *      `⋯ → 去群设置编辑` triggers `onOpenGroupSettings`);
 *    - Expanded `TaskItemCard` renders `outcome` & `notes` via `<BoardMarkdownBlock>` so file links trigger `onPreviewFile`;
 *    - `BoardMemberCard` header adds zero new badges and enriches relative-time `title` with `源自第 N 条消息`.
 * ⑥ UI `GroupRoomView` 「钉入约定」 action on human posts (present on human posts, absent on handoff posts, handles >2 KiB error).
 *
 * @module dsh-acp-resume/tests/d189-shared-domain-evolution.spec
 */
import { createContext, useContext, type ReactNode } from 'react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

const MockDelegateCtx = createContext<{
  readonly openFile?: (href: string) => void
}>({})

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-row="" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ openFile, children }: {
    openFile?: (href: string) => void
    children?: ReactNode
  }) => <MockDelegateCtx.Provider value={{ openFile }}>{children}</MockDelegateCtx.Provider>,
  MarkdownText: ({ text }: { text: string }) => {
    const delegate = useContext(MockDelegateCtx)
    const linkMatch = /\[([^\]]+)\]\(([^)]+)\)/.exec(text)
    if (linkMatch !== null) {
      return (
        <div data-md="">
          <a
            href={linkMatch[2]}
            data-md-link={linkMatch[2]}
            onClick={(e) => { e.preventDefault(); delegate.openFile?.(linkMatch[2]!) }}
          >
            {linkMatch[1]}
          </a>
        </div>
      )
    }
    return <div data-md="">{text}</div>
  },
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {(items ?? []).map(item => item.type ? null : (
            <button key={item.id} type="button" role="menuitem" data-menu-item-id={item.id} disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { Context } from '@deepseek-ai/cordis'
import { AcpSessionPool } from '../src/pool.ts'
import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { formatReadBoard, GROUP_BOARD_RESPONSE_MAX_BYTES, type GroupBoardRecord } from '../src/group-boards.ts'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { groupEqual } from '../src/client/workbench-source.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupTask,
} from '../src/client/face.ts'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const tZh: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

async function mcpRpc(
  url: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return await res.json() as Record<string, unknown>
}

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ readonly isError: boolean; readonly text: string; readonly rpcError?: string }> {
  const json = await mcpRpc(url, token, 'tools/call', { name, arguments: args })
  const err = json['error'] as { message?: string } | undefined
  if (err !== undefined) {
    return { isError: true, text: '', rpcError: err.message ?? JSON.stringify(err) }
  }
  const result = json['result'] as { isError?: boolean; content?: { text?: string }[] } | undefined
  return {
    isError: result?.isError === true,
    text: result?.content?.[0]?.text ?? '',
  }
}

function parseFencedJson(text: string): Record<string, unknown> {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (remoteSessionId: string, blocks: readonly AcpContentBlock[]) => Promise<{ output: string; stopReason: 'completed' | 'aborted' | 'error' }>,
) {
  let nextRemote = 0
  const capturedBlocksBySession = new Map<string, (readonly AcpContentBlock[])[]>()
  const wakesBySession = new Map<string, number>()

  const bridge = new MainContextBridge({ readSessionEvents: async () => [] })
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++nextRemote}`
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly AcpContentBlock[]) => {
          const blocks: AcpContentBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : [...input]
          const list = capturedBlocksBySession.get(sid) ?? []
          list.push(blocks)
          capturedBlocksBySession.set(sid, list)
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const res = await onPrompt(sid, blocks)
          return { output: res.output ? [{ type: 'text', text: res.output }] : [], stopReason: res.stopReason }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge, capturedBlocksBySession, wakesBySession }
}

function extractResourceByUri(blocks: readonly AcpContentBlock[], uri: string): string | undefined {
  for (const b of blocks) {
    if (b.type === 'resource' && 'uri' in b.resource && b.resource.uri === uri && 'text' in b.resource) {
      return b.resource.text
    }
  }
  return undefined
}

describe('D189 · Shared Domain Evolution (2.3.4)', () => {
  it('① Group agreements (`groupRules`): pin strips ask quote, deduplicates, enforces 2 KiB, never wakes Bots, injects read-only `dsh://group/<id>/agreements` on 1st turn/update/clear, persists across restart, zero new MCP tools', async () => {
    const dir = makeTempDir('d189-rules-')
    const { pool, bridge, capturedBlocksBySession, wakesBySession } = makePoolWithBridge(dir, async () => ({
      output: '收到并执行',
      stopReason: 'completed',
    }))

    try {
      const botA = pool.createBot({ name: '设计官', purpose: '设计', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const group = pool.createGroup({
        name: '约定测试群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }],
      })

      // Pin from an ask_user reply -> strips quote prefix, idempotent on duplicate, NEVER wakes Bot A
      const pinned1 = pool.pinGroupRule(group.id, '↩ 回复你的提问: 是否直接合 main？\n默认不合 main，改动先补回归测试')
      expect(pinned1.groupRules).toBe('- 默认不合 main，改动先补回归测试')
      expect(wakesBySession.get(stA.remoteSessionId)).toBeUndefined()

      const pinnedDup = pool.pinGroupRule(group.id, '默认不合 main，改动先补回归测试')
      expect(pinnedDup.groupRules).toBe('- 默认不合 main，改动先补回归测试')

      // Over 2 KiB rejected without mutating existing rules
      expect(() => pool.pinGroupRule(group.id, '超长规则'.repeat(300))).toThrow(/2048/)
      expect(pool.listGroups().find(g => g.id === group.id)?.groupRules).toBe('- 默认不合 main，改动先补回归测试')

      const agreementsUri = `dsh://group/${group.id}/agreements`

      // Turn 1: injects `dsh://group/<id>/agreements`
      await Promise.all(pool.postToGroupRoom(group.id, '@设计官 第一轮').wakes)
      const t1Blocks = capturedBlocksBySession.get(stA.remoteSessionId)![0]!
      const t1Agreements = extractResourceByUri(t1Blocks, agreementsUri)
      expect(t1Agreements).toContain('read-only to all members')
      expect(t1Agreements).toContain('- 默认不合 main，改动先补回归测试')

      // Turn 2 (rules unchanged): does NOT re-inject agreements
      await Promise.all(pool.postToGroupRoom(group.id, '@设计官 第二轮').wakes)
      const t2Blocks = capturedBlocksBySession.get(stA.remoteSessionId)![1]!
      expect(extractResourceByUri(t2Blocks, agreementsUri)).toBeUndefined()

      // Update rules -> Turn 3 re-injects updated agreements
      pool.updateGroup(group.id, { groupRules: '- 仅改 d230 分支\n- 不发版' })
      await Promise.all(pool.postToGroupRoom(group.id, '@设计官 第三轮').wakes)
      const t3Blocks = capturedBlocksBySession.get(stA.remoteSessionId)![2]!
      expect(extractResourceByUri(t3Blocks, agreementsUri)).toContain('- 仅改 d230 分支')

      // Clear rules -> Turn 4 injects cleared notice, Turn 5 injects nothing
      pool.updateGroup(group.id, { groupRules: null })
      await Promise.all(pool.postToGroupRoom(group.id, '@设计官 第四轮').wakes)
      const t4Blocks = capturedBlocksBySession.get(stA.remoteSessionId)![3]!
      expect(extractResourceByUri(t4Blocks, agreementsUri)).toContain('cleared by the user')

      await Promise.all(pool.postToGroupRoom(group.id, '@设计官 第五轮').wakes)
      const t5Blocks = capturedBlocksBySession.get(stA.remoteSessionId)![4]!
      expect(extractResourceByUri(t5Blocks, agreementsUri)).toBeUndefined()

      // Zero new MCP tools (strictly 16 group tools) & Bot cannot write groupRules via board tool
      const grantA = await bridge.issueGroup(stA.chatId)
      const listRes = await mcpRpc(grantA.url, grantA.token, 'tools/list')
      const tools = (listRes['result'] as { tools: { name: string }[] }).tools
      expect(tools).toHaveLength(16)
      expect(tools.some(t => t.name.includes('rule') || t.name.includes('decision') || t.name.includes('agreement'))).toBe(false)

      const writeAttempt = await mcpCall(grantA.url, grantA.token, 'write_own_board', {
        text: 'try override',
        groupRules: 'hacked',
      })
      expect(writeAttempt.isError).toBe(true)

      // Persist across restart
      pool.updateGroup(group.id, { groupRules: '- 重启后仍在' })
      await pool.disposeAll()

      const reloaded = new AcpSessionPool({
        specBase: {
          command: 'fake-cli',
          args: ['acp'],
          permission: 'allow',
          spawn: () => { throw new Error('unused') },
        },
        registryPath: join(dir, 'registry.json'),
        idleTimeoutMs: 60_000,
      })
      try {
        const g = reloaded.listGroups().find(x => x.id === group.id)
        expect(g?.groupRules).toBe('- 重启后仍在')
        expect(g?.groupRulesUpdatedAt).toBeGreaterThan(0)
      } finally {
        await reloaded.disposeAll()
      }
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('② Task single-prerequisite `blockedOn`: MCP schemas document `"T-1"` & store rejects self-dependency, 2-hop, and 3-hop cycles while keeping valid chains working', async () => {
    const dir = makeTempDir('d189-task-cycle-')
    const { pool, bridge } = makePoolWithBridge(dir, async () => ({ output: 'ok', stopReason: 'completed' }))
    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const group = pool.createGroup({ name: '依赖测试群', defaultCwd: dir, hostChatId: stA.chatId, members: [{ chatId: stA.chatId }] })
      const grantA = await bridge.issueGroup(stA.chatId)

      // Verify MCP tool schemas advertise prerequisite task id `"T-1"` in `blockedOn`
      const listRes = await mcpRpc(grantA.url, grantA.token, 'tools/list')
      const tools = (listRes['result'] as { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] }).tools
      const createTool = tools.find(t => t.name === 'create_task')!
      const updateTool = tools.find(t => t.name === 'update_task')!
      expect(createTool.inputSchema.properties['blockedOn']?.description).toContain('T-1')
      expect(updateTool.inputSchema.properties['blockedOn']?.description).toContain('T-1')

      // Self-dependency on create (`T-1` blockedOn `T-1`) -> rejected!
      const selfCreate = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '自依赖任务',
        status: 'blocked',
        blockedReason: '等自己',
        blockedOn: 'T-1',
      })
      expect(selfCreate.isError).toBe(true)
      expect(selfCreate.rpcError ?? selfCreate.text).toMatch(/depend on itself/i)

      // Create valid linear chain: T-1 (doing) <- T-2 (blockedOn T-1) <- T-3 (blockedOn T-2)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '任务一',
        status: 'doing',
        assignee: stA.chatId,
      })).isError).toBe(false)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '任务二',
        status: 'blocked',
        blockedReason: '等任务一完成',
        blockedOn: 'T-1',
      })).isError).toBe(false)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '任务三',
        status: 'blocked',
        blockedReason: '等任务二完成',
        blockedOn: 'T-2',
      })).isError).toBe(false)

      // Self-dependency on update (T-1 -> T-1) -> rejected!
      const selfUpdate = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        status: 'blocked',
        blockedReason: '自环',
        blockedOn: 'T-1',
        expectedVersion: 1,
      })
      expect(selfUpdate.isError).toBe(true)
      expect(selfUpdate.rpcError ?? selfUpdate.text).toMatch(/depend on itself/i)

      // 2-hop cycle (T-1 -> T-2 -> T-1) -> rejected!
      const twoHop = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        status: 'blocked',
        blockedReason: '互等',
        blockedOn: 'T-2',
        expectedVersion: 1,
      })
      expect(twoHop.isError).toBe(true)
      expect(twoHop.rpcError ?? twoHop.text).toMatch(/circular task prerequisite/i)

      // 3-hop cycle (T-1 -> T-3 -> T-2 -> T-1) -> rejected!
      const threeHop = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        status: 'blocked',
        blockedReason: '三任务成环',
        blockedOn: 'T-3',
        expectedVersion: 1,
      })
      expect(threeHop.isError).toBe(true)
      expect(threeHop.rpcError ?? threeHop.text).toMatch(/circular task prerequisite/i)

      // Non-task `blockedOn: "user"` remains valid
      const userBlock = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        status: 'blocked',
        blockedReason: '等用户确认',
        blockedOn: 'user',
        expectedVersion: 1,
      })
      expect(userBlock.isError).toBe(false)
      expect(pool.getGroupDomain(group.id).tasks.find(t => t.id === 'T-1')?.blockedOn).toBe('user')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('③ Board MCP freshness (`list_boards` & `read_board`): reports `room_latest_seq`, `source_post_seq`, and `user_posts_since_update` counting ONLY human posts, strictly <= 8 KiB', async () => {
    const dir = makeTempDir('d189-board-freshness-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA && grantA !== undefined) {
        const res = await mcpCall(grantA.url, grantA.token, 'write_own_board', {
          text: '已完成阶段一设计并落盘。',
          kind: 'current',
        })
        expect(res.isError).toBe(false)
      }
      return { output: '收到', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      const group = pool.createGroup({
        name: '新鲜度测试群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      const grantB = await bridge.issueGroup(stB.chatId)

      // Post #1 wakes BotA -> BotA writes board anchored at post #1 and replies (seq #2)
      const post1 = pool.postToGroupRoom(group.id, '@BotA 写一条近况')
      await Promise.all(post1.wakes)
      const post1Seq = post1.post.seq

      // Immediately after post #1 + BotA reply: `room_latest_seq` > post1Seq, but `user_posts_since_update` MUST be 0!
      const list1 = parseFencedJson((await mcpCall(grantB.url, grantB.token, 'list_boards')).text)
      expect(list1['room_latest_seq']).toBeGreaterThan(post1Seq)
      const boards1 = list1['boards'] as Array<Record<string, unknown>>
      const boardA1 = boards1.find(b => b['owner'] === 'BotA')!
      expect(boardA1['source_post_seq']).toBe(post1Seq)
      expect(boardA1['user_posts_since_update']).toBe(0)

      // Two more human posts arrive targeting BotB (BotA board NOT updated)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotB 新讨论一').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotB 新讨论二').wakes)

      const list2 = parseFencedJson((await mcpCall(grantB.url, grantB.token, 'list_boards')).text)
      const boardA2 = (list2['boards'] as Array<Record<string, unknown>>).find(b => b['owner'] === 'BotA')!
      expect(boardA2['source_post_seq']).toBe(post1Seq)
      expect(boardA2['user_posts_since_update']).toBe(2)

      const read2 = parseFencedJson((await mcpCall(grantB.url, grantB.token, 'read_board', { bot: 'BotA' })).text)
      const meta2 = read2['meta'] as Record<string, unknown>
      const b2 = read2['board'] as Record<string, unknown>
      const cur2 = b2['current'] as Record<string, unknown>
      expect(meta2['room_latest_seq']).toBe(list2['room_latest_seq'])
      expect(b2['source_post_seq']).toBe(post1Seq)
      expect(b2['user_posts_since_update']).toBe(2)
      expect(cur2['source_post_seq']).toBe(post1Seq)
      expect(cur2['user_posts_since_update']).toBe(2)

      // 8 KiB hard ceiling still holds with freshness fields on a maxed board
      const hugeBoard: GroupBoardRecord = {
        chatId: stA.chatId,
        authorName: 'BotA',
        content: '',
        bytes: 7000,
        updatedAt: Date.now(),
        sourcePostSeq: 1,
        entries: [
          { id: 'c1', at: Date.now(), kind: 'current', text: 'A'.repeat(800), sourcePostSeq: 1 },
          ...Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, at: Date.now(), kind: 'done' as const, text: 'D'.repeat(120) })),
          ...Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, at: Date.now(), kind: 'pitfall' as const, text: 'P'.repeat(700) })),
        ],
      }
      const wire = formatReadBoard(
        { groupId: group.id, groupName: group.name },
        stB.chatId,
        hugeBoard,
        { roomLatestSeq: 99, userPostSeqs: [1, 10, 20, 30] },
      )
      expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(GROUP_BOARD_RESPONSE_MAX_BYTES)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('④ UI `GroupSettingsModal` edits/validates `groupRules` (<= 2 KiB) & `groupEqual` detects changes', async () => {
    const baseGroup: PanelGroupRecord = {
      id: 'grp-1',
      name: '开发群',
      hostChatId: 'chat-a',
      groupRules: '- 不合 main',
      groupRulesUpdatedAt: 1000,
      members: [{ chatId: 'chat-a' }],
      createdAt: 1,
      updatedAt: 1000,
    }
    expect(groupEqual(baseGroup, { ...baseGroup })).toBe(true)
    expect(groupEqual(baseGroup, { ...baseGroup, groupRules: '- 改了' })).toBe(false)
    expect(groupEqual(baseGroup, { ...baseGroup, groupRulesUpdatedAt: 2000 })).toBe(false)

    const onUpdate = vi.fn(async () => {})
    const onClose = vi.fn()
    const memberChats: Array<PanelChat & { displayName: string }> = [{
      chatId: 'chat-a',
      botId: 'bot-a',
      displayName: '主设计',
      backend: 'stub',
      cwd: '/repo',
      busy: false,
      live: true,
      createdAt: 1,
      lastActive: 1,
    }]

    const view = render(
      <GroupSettingsModal
        open
        group={baseGroup}
        memberChats={memberChats}
        candidates={[]}
        onUpdate={onUpdate}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={onClose}
        t={tZh}
      />,
    )

    const textarea = view.container.querySelector<HTMLTextAreaElement>('[data-group-rules-input]')!
    expect(textarea).not.toBeNull()
    expect(textarea.value).toBe('- 不合 main')

    // Over 2 KiB blocked locally without calling onUpdate
    fireEvent.change(textarea, { target: { value: '超长'.repeat(600) } })
    fireEvent.click(view.container.querySelector('[data-group-settings-save]')!)
    expect(onUpdate).not.toHaveBeenCalled()
    expect(view.container.textContent).toContain('超出 2 KB 上限')

    // Valid edit saves `groupRules`
    fireEvent.change(textarea, { target: { value: '- 不合 main\n- 先跑测试' } })
    fireEvent.click(view.container.querySelector('[data-group-settings-save]')!)
    await waitFor(() => { expect(onUpdate).toHaveBeenCalledTimes(1) })
    expect(onUpdate.mock.calls[0]![1]).toMatchObject({
      groupRules: '- 不合 main\n- 先跑测试',
    })

    // Clearing rules sends `groupRules: null`
    onUpdate.mockClear()
    fireEvent.change(textarea, { target: { value: '   ' } })
    fireEvent.click(view.container.querySelector('[data-group-settings-save]')!)
    await waitFor(() => { expect(onUpdate).toHaveBeenCalledTimes(1) })
    expect(onUpdate.mock.calls[0]![1]).toMatchObject({ groupRules: null })
  })

  it('⑤ UI `SharedDomainPanel`: zero inputs (D101-B), collapsible read-only `groupRules`, clickable deliverable links in expanded `TaskItemCard`, and board source-seq tooltip with zero extra badges', () => {
    const now = Date.now()
    const tasks: PanelGroupTask[] = [
      {
        id: 'T-1',
        title: '完成设计文档',
        status: 'done',
        assigneeChatId: 'chat-a',
        assigneeName: '主设计',
        outcome: '详见 [D186.md](docs/design/D186.md)',
        createdBy: { kind: 'bot', chatId: 'chat-a', name: '主设计' },
        updatedBy: { kind: 'bot', chatId: 'chat-a', name: '主设计' },
        version: 2,
        createdAt: now - 5_000,
        updatedAt: now - 1_000,
      },
      {
        id: 'T-2',
        title: '补齐池层防环',
        status: 'doing',
        assigneeChatId: 'chat-a',
        assigneeName: '主设计',
        notes: '改动位置 [pool.ts](src/pool.ts)',
        createdBy: { kind: 'bot', chatId: 'chat-a', name: '主设计' },
        updatedBy: { kind: 'bot', chatId: 'chat-a', name: '主设计' },
        version: 1,
        createdAt: now - 3_000,
        updatedAt: now - 500,
      },
    ]
    const snap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 2,
      tasks,
      deletedTasks: [],
      boards: [{
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: '主设计',
        entries: [{ id: 'be-1', at: now - 60_000, kind: 'current', text: '正在推进 2.3.4', sourcePostSeq: 42 }],
        content: '正在推进 2.3.4',
        bytes: 20,
        updatedAt: now - 60_000,
        sourcePostSeq: 42,
      }],
    }
    const domain: GroupDomainSourceFace = {
      subscribe: () => () => {},
      getSnapshot: () => snap,
      refresh: async () => {},
    }
    const onPreviewFile = vi.fn()
    const onOpenGroupSettings = vi.fn()

    const view = render(
      <SharedDomainPanel
        domain={domain}
        wide
        cwdByChatId={new Map([['chat-a', '/repo']])}
        groupRules={'- 不合 main\n- 零新 MCP 工具'}
        groupDefaultCwd="/repo"
        onOpenGroupSettings={onOpenGroupSettings}
        onPreviewFile={onPreviewFile}
        t={tZh}
      />,
    )

    // D101-B hard invariant: ZERO inputs / textareas inside SharedDomainPanel!
    expect(view.container.querySelectorAll('input, textarea, [contenteditable="true"]')).toHaveLength(0)

    // Group rules card starts collapsed (body unmounted), expands on click, `⋯` opens Group Settings
    const rulesCard = view.container.querySelector('[data-shared-domain-group-rules]')!
    expect(rulesCard).not.toBeNull()
    expect(rulesCard.textContent).toContain('群约定（2 条）')
    expect(view.container.querySelector('[data-shared-domain-group-rules-body]')).toBeNull()

    fireEvent.click(rulesCard.querySelector('[data-disclosure-toggle]')!)
    const rulesBody = view.container.querySelector('[data-shared-domain-group-rules-body]')!
    expect(rulesBody).not.toBeNull()
    expect(rulesBody.textContent).toContain('不合 main')

    fireEvent.click(view.container.querySelector('[data-group-rules-menu]')!)
    fireEvent.click(view.container.querySelector('[data-menu-item-id="edit-rules"]')!)
    expect(onOpenGroupSettings).toHaveBeenCalledTimes(1)

    // Task T-1 (done): expand -> clickable deliverable link invokes `onPreviewFile` resolved against member cwd
    fireEvent.click(view.container.querySelector('[data-domain-task-toggle="T-1"]')!)
    const t1Link = view.container.querySelector('[data-domain-task-outcome="T-1"] a[data-md-link="docs/design/D186.md"]')!
    expect(t1Link).not.toBeNull()
    fireEvent.click(t1Link)
    expect(onPreviewFile).toHaveBeenCalledWith({ chatId: 'chat-a', path: '/repo/docs/design/D186.md' })

    // Task T-2 (doing): expand -> clickable notes link invokes `onPreviewFile` resolved against member cwd
    fireEvent.click(view.container.querySelector('[data-domain-task-toggle="T-2"]')!)
    const t2Link = view.container.querySelector('[data-domain-task-notes="T-2"] a[data-md-link="src/pool.ts"]')!
    expect(t2Link).not.toBeNull()
    fireEvent.click(t2Link)
    expect(onPreviewFile).toHaveBeenCalledWith({ chatId: 'chat-a', path: '/repo/src/pool.ts' })

    // D211: Boards start collapsed by default; expand to verify board relative-time source-seq tooltip.
    fireEvent.click(view.container.querySelector('[data-shared-domain-section="boards"] button')!)
    // Board card header: relative-time tooltip includes source message #42, ZERO extra stale badge
    const timeEl = view.container.querySelector<HTMLElement>('[data-board-updated-time="chat-a"]')!
    expect(timeEl.title).toContain('源自第 42 条消息')
    expect(view.container.querySelector('[data-domain-board="chat-a"]')?.textContent).not.toMatch(/落后/)
  })

  it('⑥ UI `GroupRoomView`: human post shows 「钉入约定」 (absent on handoff posts), calls `onPinGroupRule`, and shows 2 KiB overflow error', async () => {
    const now = Date.now()
    const group: PanelGroupRecord = {
      id: 'grp-ui',
      name: '协作群',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: '主设计' }],
      createdAt: now - 10_000,
      updatedAt: now,
    }
    const botA: PanelBotProfile = {
      id: 'bot-a',
      name: '主设计',
      backend: 'stub',
      defaultCwd: '/repo',
      createdAt: now - 10_000,
      updatedAt: now,
    }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: group.id,
      groupName: group.name,
      backend: 'stub',
      cwd: '/repo',
      busy: false,
      live: true,
      createdAt: now - 10_000,
      lastActive: now,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      entries: [
        {
          seq: 10,
          kind: 'post',
          at: now - 2_000,
          text: '@主设计 以后先跑全量测试再交接',
          mentions: ['chat-a'],
          mentionNames: ['主设计'],
        },
        {
          seq: 11,
          kind: 'post',
          at: now - 1_000,
          text: '→ 已交接给 主设计',
          mentions: ['chat-a'],
          mentionNames: ['主设计'],
          handoff: {
            handoffId: 'ho-1',
            fromChatId: 'chat-b',
            fromName: '调研员',
            targetChatId: 'chat-a',
            approvedAt: now - 1_000,
            by: 'user',
          },
        },
      ],
    }
    const roomSource: GroupRoomSourceFace = {
      subscribe: () => () => {},
      getSnapshot: () => snap,
      refresh: async () => {},
    }
    const detailSource: DetailSource = {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', entries: [], truncated: false }),
      refresh: async () => {},
    }

    const onPinGroupRule = vi.fn(async () => {})
    const view = render(
      <GroupRoomView
        group={group}
        bots={[botA]}
        chats={[chatA]}
        source={roomSource}
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onPinGroupRule={onPinGroupRule}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={tZh}
      />,
    )

    // Present on human post seq=10, ABSENT on handoff post seq=11
    const pinBtn = view.container.querySelector<HTMLButtonElement>('[data-room-post-pin-rule="10"]')!
    expect(pinBtn).not.toBeNull()
    expect(view.container.querySelector('[data-room-post-pin-rule="11"]')).toBeNull()

    fireEvent.click(pinBtn)
    await waitFor(() => { expect(onPinGroupRule).toHaveBeenCalledTimes(1) })
    expect(onPinGroupRule).toHaveBeenCalledWith('grp-ui', '以后先跑全量测试再交接')
    expect(pinBtn.textContent).toBe('已钉入')

    // Rejecting with 2048-byte error surfaces localized inline alert
    onPinGroupRule.mockRejectedValueOnce(new Error('acp-resume: group rules (2100 bytes) exceed the 2048-byte limit'))
    fireEvent.click(pinBtn)
    await waitFor(() => {
      expect(view.container.querySelector('[data-room-post-pin-error="10"]')?.textContent).toContain('超出 2 KB 上限')
    })
  })

  it('⑦ D190 M1 (G2/G3/G4 + failed-turn redelivery): takeover after standalone chat, resetChatSession (agreements + profile), restart, and failed turn all deliver group agreements reliably', async () => {
    const dir = makeTempDir('d189-d190-m1-')
    let failNextTurn = false
    const { pool, bridge, capturedBlocksBySession } = makePoolWithBridge(dir, async () => {
      if (failNextTurn) {
        failNextTurn = false
        return { output: '上游失败', stopReason: 'error' }
      }
      return { output: '收到', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', purpose: '设计', defaultCwd: dir })
      const botX = pool.createBot({ name: 'BotX', purpose: '外援', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stX = await pool.startBotChat(botX.id)
      const group = pool.createGroup({
        name: 'M1 回归群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }],
      })
      const agreementsUri = `dsh://group/${group.id}/agreements`
      const profileUriA = `dsh://bot/${botA.id}/profile`

      // G2: Group already has agreements BEFORE BotX chats standalone; then BotX joins via takeover.
      pool.updateGroup(group.id, { groupRules: '- 必须走 d230 分支' })
      await new Promise(r => setTimeout(r, 5))
      await pool.send(stX.chatId, '入群前的单聊一句')
      const joined = await pool.addGroupBot(group.id, botX.id)
      expect(joined.chatId).toBe(stX.chatId)

      await Promise.all(pool.postToGroupRoom(group.id, '@BotX 入群首轮').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotX 入群次轮').wakes)
      const xTurns = capturedBlocksBySession.get(stX.remoteSessionId)!
      expect(extractResourceByUri(xTurns[1]!, agreementsUri)).toContain('- 必须走 d230 分支')
      expect(extractResourceByUri(xTurns[2]!, agreementsUri)).toBeUndefined()

      // Failed turn must NOT mark agreements as delivered -> next turn MUST redeliver!
      failNextTurn = true
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 首轮失败').wakes)
      const aFailedBlocks = capturedBlocksBySession.get(stA.remoteSessionId)![0]!
      expect(extractResourceByUri(aFailedBlocks, agreementsUri)).toContain('- 必须走 d230 分支')

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 失败后重试').wakes)
      const aRetryBlocks = capturedBlocksBySession.get(stA.remoteSessionId)![1]!
      expect(extractResourceByUri(aRetryBlocks, agreementsUri)).toContain('- 必须走 d230 分支')

      // Third turn after success skips re-injection
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 成功后次轮').wakes)
      const aAfterOkBlocks = capturedBlocksBySession.get(stA.remoteSessionId)![2]!
      expect(extractResourceByUri(aAfterOkBlocks, agreementsUri)).toBeUndefined()

      // G3: resetChatSession creates a brand-new remote session -> 1st turn MUST re-deliver agreements AND Bot profile!
      await pool.resetChatSession(stA.chatId)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 重置后首轮').wakes)
      const newSidA = pool.chatInfo(stA.chatId)!.remoteSessionId
      expect(newSidA).not.toBe(stA.remoteSessionId)
      const afterResetBlocks = capturedBlocksBySession.get(newSidA)![0]!
      expect(extractResourceByUri(afterResetBlocks, agreementsUri)).toContain('- 必须走 d230 分支')
      expect(extractResourceByUri(afterResetBlocks, profileUriA)).toBeDefined()

      // 2nd turn on the reset session skips re-injection
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 重置后次轮').wakes)
      expect(extractResourceByUri(capturedBlocksBySession.get(newSidA)![1]!, agreementsUri)).toBeUndefined()

      // G4: Restart pool over same registry -> 1st turn after restart delivers once (no memory record), 2nd turn skips
      await pool.disposeAll()
      await bridge.dispose()

      const reloaded = makePoolWithBridge(dir, async () => ({ output: '重启后收到', stopReason: 'completed' }))
      try {
        await Promise.all(reloaded.pool.postToGroupRoom(group.id, '@BotA 重启后首轮').wakes)
        await Promise.all(reloaded.pool.postToGroupRoom(group.id, '@BotA 重启后次轮').wakes)
        const postRestartTurns = reloaded.capturedBlocksBySession.get(newSidA)!
        expect(extractResourceByUri(postRestartTurns[0]!, agreementsUri)).toContain('- 必须走 d230 分支')
        expect(extractResourceByUri(postRestartTurns[1]!, agreementsUri)).toBeUndefined()
      } finally {
        await reloaded.pool.disposeAll()
        await reloaded.bridge.dispose()
      }
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑧ D190 mutation killers: updateGroup 2 KiB cap & unchanged version stability, workbenchPinGroupRule owner guard, title-based cycle + peer-name disambiguation, and pitfall-after-current freshness', async () => {
    const dir = makeTempDir('d189-d190-mutants-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let aStep = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA && grantA !== undefined) {
        aStep += 1
        if (aStep === 1) {
          expect((await mcpCall(grantA.url, grantA.token, 'write_own_board', {
            text: '第一轮近况',
            kind: 'current',
          })).isError).toBe(false)
        } else if (aStep === 2) {
          expect((await mcpCall(grantA.url, grantA.token, 'write_own_board', {
            text: '新增一条避坑记录',
            kind: 'pitfall',
          })).isError).toBe(false)
        }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      const group = pool.createGroup({
        name: '变异守卫群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      const grantB = await bridge.issueGroup(stB.chatId)

      // 1) updateGroup 2 KiB cap (2048 ok, 2049 rejected) + unchanged content keeps groupRulesUpdatedAt stable
      const ok2048 = pool.updateGroup(group.id, { groupRules: 'a'.repeat(2048) })
      expect(ok2048.groupRules?.length).toBe(2048)
      const verAfterSet = ok2048.groupRulesUpdatedAt
      expect(() => pool.updateGroup(group.id, { groupRules: 'a'.repeat(2049) })).toThrow(/2048/)
      const renamedSameRules = pool.updateGroup(group.id, { name: '改名不动约定', groupRules: 'a'.repeat(2048) })
      expect(renamedSameRules.groupRulesUpdatedAt).toBe(verAfterSet)
      // Renaming group refreshes member MCP context (revoking prior tokens); re-issue fresh grants.
      grantA = await bridge.issueGroup(stA.chatId)
      const grantB2 = await bridge.issueGroup(stB.chatId)

      // 2) panel.workbenchPinGroupRule enforces owner-only principal check via real Cordis Context
      let currentPrincipalKind: 'owner' | 'guest' = 'guest'
      const ctx = new Context()
      Object.defineProperty(ctx, 'invocation', {
        get: () => ({ peer: { principal: { kind: currentPrincipalKind } } }),
        configurable: true,
      })
      const panelFiber = await ctx.plugin({
        name: 'd189-panel-auth-test',
        apply: (c: Context) => { new AcpResumePanelService(c, pool) },
      })
      try {
        const panel = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
        expect(() => panel.workbenchPinGroupRule(group.id, '越权钉入')).toThrow(/owner|forbidden|denied/i)
        currentPrincipalKind = 'owner'
        pool.updateGroup(group.id, { groupRules: null })
        const pinnedByOwner = panel.workbenchPinGroupRule(group.id, '主人合法钉入')
        expect(pinnedByOwner.groupRules).toBe('- 主人合法钉入')
      } finally {
        await panelFiber.dispose()
      }

      // 3) Task prerequisite cycle by title & self-by-title, PLUS peer-name disambiguation when task title === peer name!
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '设计稿',
        status: 'doing',
        assignee: stA.chatId,
      })).isError).toBe(false)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '实现稿',
        status: 'blocked',
        blockedReason: '等设计稿',
        blockedOn: '设计稿',
      })).isError).toBe(false)
      // Updating T-1 to depend on T-2 by title -> circular!
      const titleCycle = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        status: 'blocked',
        blockedReason: '等实现稿',
        blockedOn: '实现稿',
        expectedVersion: 1,
      })
      expect(titleCycle.isError).toBe(true)
      expect(titleCycle.rpcError ?? titleCycle.text).toMatch(/circular task prerequisite/i)
      // Self-dependency by non-peer title -> rejected!
      const selfByTitle = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '独立任务标题',
        status: 'blocked',
        blockedReason: '等自己',
        blockedOn: '独立任务标题',
      })
      expect(selfByTitle.isError).toBe(true)
      expect(selfByTitle.rpcError ?? selfByTitle.text).toMatch(/depend on itself/i)
      // Task whose title happens to match peer name `BotB` with `blockedOn: 'BotB'` MUST succeed (blocking on peer, not self)!
      const peerNamedTask = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: 'BotB',
        status: 'blocked',
        blockedReason: '等 BotB 回复',
        blockedOn: 'BotB',
      })
      expect(peerNamedTask.isError).toBe(false)

      // 4) Board freshness: after writing `current` on post 1, then writing ONLY a `pitfall` on post 2,
      //    `current.source_post_seq` and `current.user_posts_since_update` MUST stay anchored to post 1 (not overwritten by board-level post 2)!
      const p1 = pool.postToGroupRoom(group.id, '@BotA 写近况')
      await Promise.all(p1.wakes)
      const p2 = pool.postToGroupRoom(group.id, '@BotA 补一条坑')
      await Promise.all(p2.wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotB 第三条人类消息').wakes)

      const readA = parseFencedJson((await mcpCall(grantB2.url, grantB2.token, 'read_board', { bot: 'BotA' })).text)
      const bA = readA['board'] as Record<string, unknown>
      const curA = bA['current'] as Record<string, unknown>
      expect(bA['source_post_seq']).toBe(p2.post.seq)
      expect(bA['user_posts_since_update']).toBe(1)
      expect(curA['source_post_seq']).toBe(p1.post.seq)
      expect(curA['user_posts_since_update']).toBe(2)

      const listB = parseFencedJson((await mcpCall(grantB2.url, grantB2.token, 'list_boards')).text)
      const listBoardA = (listB['boards'] as Array<Record<string, unknown>>).find(b => b['owner'] === 'BotA')!
      expect(listBoardA['source_post_seq']).toBe(p1.post.seq)
      expect(listBoardA['user_posts_since_update']).toBe(2)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
