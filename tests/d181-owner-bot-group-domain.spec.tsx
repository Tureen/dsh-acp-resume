// @vitest-environment jsdom
/**
 * D181 · 2.3.1 Kiro Reverify Fixes (H1 + M1 + L1 + L2 + Weakest-3 Real-Bridge Mutation Killers):
 *
 * ① H1 (All 12 shared-domain & collaboration MCP tools for owner-bound Bots):
 *   - Real `AcpSessionPool` + real `mock-acp-server.ts` subprocess + real `MainContextBridge` (ZERO fake `connect`).
 *   - Both companion-direct promoted Bot A (`direct: true + ownerSessionId`) and dispatched promoted Bot R
 *     (`direct: undefined + ownerSessionId`) join Group G (`taken-over`), invoke ALL 12 domain tools via real HTTP
 *     `POST /mcp` (`create_task`, `list_tasks`, `update_task`, `delete_task`, `list_boards`, `write_own_board`,
 *     `read_board`, `write_own_memory`, `propose_handoff`, `ask_user`, `claim_handoff`, `decline_handoff`) -> ALL
 *     succeed (HTTP 200, `isError !== true`, never "Group shared domain tools are unavailable right now.").
 *
 * ② Weakest #1 (Real `connect()` `mcpScope.kind === 'both'`):
 *   - Inspects real `MOCK_CAPTURE_MCP_FILE` written by `mock-acp-server.ts` during `session/load`:
 *     Bot A receives BOTH `dsh_main_session` AND `dsh_group_context`; Bot R receives `dsh_group_context`.
 *   - Both real bearer tokens work over HTTP simultaneously with strict tool isolation (companion cannot call group
 *     tools; group cannot call main-session tools).
 *
 * ③ Weakest #2 (In-flight `removeGroupMember` revokes ONLY group token, keeping companion bridge alive):
 *   - While Bot A is held mid-turn via `MOCK_PROMPT_HOLD`, `removeGroupMember` immediately returns HTTP 401 on
 *     Bot A's group token while Bot A's companion token STILL returns HTTP 200 (`read_main_session` succeeds).
 *
 * ④ L1 (`listChats` projects `groupId`/`groupName` for owner-bound group members) &
 *    L2 (Independent per-bridge `initialized` state):
 *   - `pool.listChats()` populates `groupId` & `groupName` on BOTH Bot A and Bot R.
 *   - Initializing ONLY companion leaves `isInitialized(chatA, 'group') === false`, `isInitialized(chatA) === false`,
 *     and `groupContextUnavailable === true`; initializing ONLY group leaves `isInitialized(chatA, 'companion') === false`
 *     and `mainContextUnavailable === true`; `revokeGroup` preserves `isInitialized(chatA, 'companion') === true`.
 *
 * ⑤ Weakest #3 + M1 (Client UI with real host projection + `GroupSettingsModal` owner notice):
 *   - `MainMonitor` fed real `pool.listChats()` renders BOTH grouped owner-bound Bots A & R in `[data-room-member-group]`
 *     (kills `chats={ownerlessOrdered}` mutation), shows only ungrouped U in 「未入组的 Bot」, and hides un-promoted S.
 *   - `GroupSettingsModal` add-member confirmation shows updated M1 notice
 *     「它关联主会话「X」：主会话发给它的消息和它的回复，群里其他 Bot 都能读到。」 for owner-bound candidate
 *     and omits it for ownerless candidate.
 *
 * @module dsh-acp-resume/tests/d181-owner-bot-group-domain.spec
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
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
      scrollToOffset: () => {},
      scrollOffset: 0,
      measure: () => {},
    }
  },
}))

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
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg data-icon="branch" aria-hidden="true" />,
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
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  languageForPath: () => 'text',
  Menu: ({ open, anchor, items, onSelect, children }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map(item => item.type === 'separator'
            ? <hr key={item.id} />
            : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-menu-item={item.id}
                disabled={item.disabled}
                onClick={() => { if (!item.disabled) onSelect?.(item.id) }}
              >
                {item.label}
              </button>
            ))}
          {children}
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
  Modal: ({ open, title, description, children, footer }: { open: boolean; title: string; description?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{description ? <p data-modal-description="">{description}</p> : null}{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import {
  GROUP_CONTEXT_MCP_SERVER_NAME,
  MAIN_SESSION_MCP_SERVER_NAME,
  MainContextBridge,
} from '../src/main-context-bridge.js'
import { AcpSessionPool } from '../src/pool.js'
import { MainMonitor } from '../src/client/MainMonitor.js'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.js'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.js'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  FeaturesSnapshot,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  Observable,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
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

async function callGroupTool(
  url: string,
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; isError: boolean; hasJsonRpcError: boolean; text: string }> {
  const res = await mcpPost(url, token, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  const result = res.body['result'] as { isError?: boolean; content?: readonly { text?: string }[] } | undefined
  const text = result?.content?.[0]?.text ?? JSON.stringify(res.body)
  return { status: res.status, isError: result?.isError === true, hasJsonRpcError: res.body['error'] !== undefined, text }
}

async function waitUntil(cond: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error('waitUntil timed out')
}

function makeRealPool(
  dir: string,
  envExtra: Record<string, string> = {},
  options?: { readonly mainContextInitGraceMs?: number },
): { pool: AcpSessionPool; bridge: MainContextBridge } {
  const bridge = new MainContextBridge(async (ownerSessionId) => [
    { seq: 1, role: 'user', text: `Main-session prompt for ${ownerSessionId}` },
    { seq: 2, role: 'assistant', text: `Main-session summary for ${ownerSessionId}` },
  ], { preCleaned: true })
  const pool = new AcpSessionPool({
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'allow',
      spawn: nodeSpawn,
      env: {
        MOCK_TEXT: 'Real mock reply',
        MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
        ...envExtra,
      },
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
    ...(options?.mainContextInitGraceMs === undefined ? {} : { mainContextInitGraceMs: options.mainContextInitGraceMs }),
  })
  pools.push(pool)
  bridges.push(bridge)
  return { pool, bridge }
}

afterEach(async () => {
  cleanup()
  localStorage.clear()
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (bridges.length > 0) {
    await bridges.pop()!.dispose().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D181 · Owner-bound Bot group collaboration, dual-bridge real connect & UI mutations', () => {
  it('① ② (H1 + Weakest #1 + L1): real connect() mounts BOTH bridges on companion-promoted A and group bridge on dispatched-promoted R; ALL 12 domain MCP tools succeed for both; listChats projects groupId/groupName', async () => {
    const dir = makeTempDir('d181-all-12-tools-')
    const mcpCaptureFile = join(dir, 'mcp-capture.jsonl')
    const { pool, bridge } = makeRealPool(dir, { MOCK_CAPTURE_MCP_FILE: mcpCaptureFile })

    // Companion-direct promoted Bot A (`direct: true + ownerSessionId`)
    const startedA = await pool.start(dir, undefined, { ownerSessionId: 'main-owner-A', direct: true, label: '伴随源' })
    await pool.send(startedA.chatId, '主会话A首轮诊断')
    const promoA = pool.promoteChatToBot(startedA.chatId, { name: '伴随顾问A', purpose: '架构分析' })

    // Role-dispatched promoted Bot R (`direct: undefined + ownerSessionId`)
    const startedR = await pool.start(dir, undefined, { ownerSessionId: 'main-owner-R', label: '派工源' })
    await pool.send(startedR.chatId, '主会话R派工指令')
    const promoR = pool.promoteChatToBot(startedR.chatId, { name: '派工研发R', purpose: '编码实现' })

    // Ownerless peer Bot P
    const botP = pool.createBot({ name: '无主测试P', purpose: '验收', defaultCwd: dir })
    const startedP = await pool.startBotChat(botP.id)

    // Create group with P, then add A and R (`taken-over` in place)
    const group = pool.createGroup({ name: '协同攻坚群', defaultCwd: dir, members: [{ chatId: startedP.chatId }] })
    const joinA = await pool.addGroupBot(group.id, promoA.bot.id)
    const joinR = await pool.addGroupBot(group.id, promoR.bot.id)
    expect(joinA.chatId).toBe(startedA.chatId)
    expect(joinA.sessionDisposition).toBe('taken-over')
    expect(joinR.chatId).toBe(startedR.chatId)
    expect(joinR.sessionDisposition).toBe('taken-over')

    // L1: `listChats()` MUST project `groupId` and `groupName` for BOTH owner-bound group members!
    const listed = pool.listChats()
    const infoA = listed.find(c => c.chatId === startedA.chatId)
    const infoR = listed.find(c => c.chatId === startedR.chatId)
    expect(infoA?.groupId).toBe(group.id)
    expect(infoA?.groupName).toBe('协同攻坚群')
    expect(infoR?.groupId).toBe(group.id)
    expect(infoR?.groupName).toBe('协同攻坚群')

    // Wake A and R in the group via REAL `reopen()` -> REAL `connect()` -> REAL `mock-acp-server.ts` subprocess!
    const posted = pool.postToGroupRoom(group.id, '@伴随顾问A @派工研发R 请进入协同模式')
    await Promise.all(posted.wakes)

    // Weakest #1: Inspect REAL `session/load` mcpServers captured inside `mock-acp-server.ts`!
    const captureLines = readFileSync(mcpCaptureFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as { op: string; mcpServers: readonly { name: string }[] })
    const loadCaptures = captureLines.filter(c => c.op === 'load')
    expect(loadCaptures.some(c =>
      c.mcpServers.some(s => s.name === MAIN_SESSION_MCP_SERVER_NAME)
      && c.mcpServers.some(s => s.name === GROUP_CONTEXT_MCP_SERVER_NAME),
    )).toBe(true)
    expect(loadCaptures.some(c =>
      !c.mcpServers.some(s => s.name === MAIN_SESSION_MCP_SERVER_NAME)
      && c.mcpServers.some(s => s.name === GROUP_CONTEXT_MCP_SERVER_NAME),
    )).toBe(true)

    // Grab REAL tokens issued by `connect()` on `MainContextBridge`
    const bridgeUrl = await bridge.ensureStarted()
    const compMap = (bridge as unknown as { companionTokenByChat: Map<string, string> }).companionTokenByChat
    const grpMap = (bridge as unknown as { groupTokenByChat: Map<string, string> }).groupTokenByChat
    const compTokenA = compMap.get(startedA.chatId)
    const grpTokenA = grpMap.get(startedA.chatId)
    const compTokenR = compMap.get(startedR.chatId)
    const grpTokenR = grpMap.get(startedR.chatId)
    expect(compTokenA).toBeTruthy()
    expect(grpTokenA).toBeTruthy()
    expect(compTokenR).toBeUndefined()
    expect(grpTokenR).toBeTruthy()

    // Strict token isolation on A: companion token reads main-owner-A (not group); group token reads group (not main)
    const compRead = await callGroupTool(bridgeUrl, compTokenA!, 100, 'read_main_session', {})
    expect(compRead.status).toBe(200)
    expect(compRead.isError).toBe(false)
    expect(compRead.text).toContain('main-owner-A')
    const compCrossGroup = await callGroupTool(bridgeUrl, compTokenA!, 101, 'list_tasks', {})
    expect(compCrossGroup.isError || compCrossGroup.hasJsonRpcError).toBe(true)
    const grpCrossMain = await callGroupTool(bridgeUrl, grpTokenA!, 102, 'read_main_session', {})
    expect(grpCrossMain.isError || grpCrossMain.hasJsonRpcError).toBe(true)

    // H1: Exercise ALL 12 shared-domain & collaboration tools on BOTH A and R!
    // 1. create_task (A creates T-1, R creates T-2, A creates T-3 for delete_task)
    const createA = await callGroupTool(bridgeUrl, grpTokenA!, 1, 'create_task', { title: '实现双桥验收', assignee: '伴随顾问A' })
    expect(createA.status).toBe(200)
    expect(createA.isError).toBe(false)
    expect(createA.text).not.toContain('unavailable')
    const createR = await callGroupTool(bridgeUrl, grpTokenR!, 2, 'create_task', { title: '补齐工具单测', assignee: '派工研发R' })
    expect(createR.status).toBe(200)
    expect(createR.isError).toBe(false)
    const createDel = await callGroupTool(bridgeUrl, grpTokenA!, 3, 'create_task', { title: '临时演练任务', assignee: '伴随顾问A' })
    expect(createDel.status).toBe(200)
    expect(createDel.isError).toBe(false)

    const tasksAfterCreate = pool.getGroupDomain(group.id).tasks
    const taskT1 = tasksAfterCreate.find(tk => tk.title === '实现双桥验收')!
    const taskT2 = tasksAfterCreate.find(tk => tk.title === '补齐工具单测')!
    const taskT3 = tasksAfterCreate.find(tk => tk.title === '临时演练任务')!
    expect(taskT1).toBeDefined()
    expect(taskT2).toBeDefined()
    expect(taskT3).toBeDefined()

    // 2. list_tasks (A & R)
    for (const [idx, tok] of [grpTokenA!, grpTokenR!].entries()) {
      const res = await callGroupTool(bridgeUrl, tok, 10 + idx, 'list_tasks', {})
      expect(res.status).toBe(200)
      expect(res.isError).toBe(false)
      expect(res.text).toContain('实现双桥验收')
    }

    // 3. update_task (A moves T-1 to doing, R moves T-2 to doing)
    const updA = await callGroupTool(bridgeUrl, grpTokenA!, 20, 'update_task', {
      id: taskT1.id, expectedVersion: taskT1.version, status: 'doing', notes: '开始分析',
    })
    expect(updA.status).toBe(200)
    expect(updA.isError).toBe(false)
    const updR = await callGroupTool(bridgeUrl, grpTokenR!, 21, 'update_task', {
      id: taskT2.id, expectedVersion: taskT2.version, status: 'doing', notes: '编写回归',
    })
    expect(updR.status).toBe(200)
    expect(updR.isError).toBe(false)

    // 4. write_own_board (A & R)
    const wbA = await callGroupTool(bridgeUrl, grpTokenA!, 30, 'write_own_board', { text: 'A 当前进展：完成设计核查' })
    expect(wbA.status).toBe(200)
    expect(wbA.isError).toBe(false)
    const wbR = await callGroupTool(bridgeUrl, grpTokenR!, 31, 'write_own_board', { text: 'R 当前进展：12 个工具联调中' })
    expect(wbR.status).toBe(200)
    expect(wbR.isError).toBe(false)

    // 5. list_boards (A & R)
    for (const [idx, tok] of [grpTokenA!, grpTokenR!].entries()) {
      const lb = await callGroupTool(bridgeUrl, tok, 40 + idx, 'list_boards', {})
      expect(lb.status).toBe(200)
      expect(lb.isError).toBe(false)
      expect(lb.text).toContain('伴随顾问A')
      expect(lb.text).toContain('派工研发R')
    }

    // 6. read_board (A reads R, R reads A)
    const rbA = await callGroupTool(bridgeUrl, grpTokenA!, 50, 'read_board', { bot: '派工研发R' })
    expect(rbA.status).toBe(200)
    expect(rbA.isError).toBe(false)
    expect(rbA.text).toContain('12 个工具联调中')
    const rbR = await callGroupTool(bridgeUrl, grpTokenR!, 51, 'read_board', { bot: '伴随顾问A' })
    expect(rbR.status).toBe(200)
    expect(rbR.isError).toBe(false)
    expect(rbR.text).toContain('完成设计核查')

    // 7. write_own_memory (A & R)
    const memA = await callGroupTool(bridgeUrl, grpTokenA!, 60, 'write_own_memory', { kind: 'conclusion', text: 'A 记下双桥规范' })
    expect(memA.status).toBe(200)
    expect(memA.isError).toBe(false)
    const memR = await callGroupTool(bridgeUrl, grpTokenR!, 61, 'write_own_memory', { kind: 'pitfall', text: 'R 记下 handleDomainTool 坑' })
    expect(memR.status).toBe(200)
    expect(memR.isError).toBe(false)

    // 8. propose_handoff (A -> R on T-1, R -> A on T-2)
    const propA = await callGroupTool(bridgeUrl, grpTokenA!, 70, 'propose_handoff', {
      target: '派工研发R',
      summary: '请接手实现双桥单测',
      context: '设计已确认，请按任务备注落地',
      taskId: taskT1.id,
    })
    expect(propA.status).toBe(200)
    expect(propA.isError).toBe(false)
    const propR = await callGroupTool(bridgeUrl, grpTokenR!, 71, 'propose_handoff', {
      target: '伴随顾问A',
      summary: '请复核边界条件',
      context: '单测草稿已就绪',
      taskId: taskT2.id,
    })
    expect(propR.status).toBe(200)
    expect(propR.isError).toBe(false)

    // 9. ask_user (A & R)
    const askA = await callGroupTool(bridgeUrl, grpTokenA!, 80, 'ask_user', {
      question: 'A 请问是否需要保留兼容旧接口？',
      options: ['保留', '移除'],
    })
    expect(askA.status).toBe(200)
    expect(askA.isError).toBe(false)
    const askR = await callGroupTool(bridgeUrl, grpTokenR!, 81, 'ask_user', {
      question: 'R 请问单测超时阈值设为多少？',
    })
    expect(askR.status).toBe(200)
    expect(askR.isError).toBe(false)
    expect(pool.getGroupDomain(group.id).userAsks).toHaveLength(2)

    // 10. claim_handoff (user approves A->R handoff, then R genuinely claims it!)
    const domainPending = pool.getGroupDomain(group.id)
    const handoffAtoR = domainPending.handoffs.find(h => h.fromChatId === startedA.chatId && h.targetChatId === startedR.chatId)!
    const handoffRtoA = domainPending.handoffs.find(h => h.fromChatId === startedR.chatId && h.targetChatId === startedA.chatId)!
    expect(handoffAtoR).toBeDefined()
    expect(handoffRtoA).toBeDefined()

    const approvedAtoR = pool.approveGroupHandoff({
      groupId: group.id,
      handoffId: handoffAtoR.handoffId,
      targetChatId: startedR.chatId,
    })
    await approvedAtoR.wake
    const liveGrpTokenR = grpMap.get(startedR.chatId)!
    const claimR = await callGroupTool(bridgeUrl, liveGrpTokenR, 90, 'claim_handoff', { handoffId: handoffAtoR.handoffId })
    expect(claimR.status).toBe(200)
    expect(claimR.isError).toBe(false)
    expect(claimR.text).not.toContain('unavailable')

    // 11. decline_handoff (user approves R->A handoff, then A cleanly declines it!)
    const approvedRtoA = pool.approveGroupHandoff({
      groupId: group.id,
      handoffId: handoffRtoA.handoffId,
      targetChatId: startedA.chatId,
    })
    await approvedRtoA.wake
    const liveGrpTokenA = grpMap.get(startedA.chatId)!
    const declineA = await callGroupTool(bridgeUrl, liveGrpTokenA, 91, 'decline_handoff', {
      handoffId: handoffRtoA.handoffId,
      reason: '需要 R 先补充性能数据',
    })
    expect(declineA.status).toBe(200)
    expect(declineA.isError).toBe(false)

    // 12. delete_task (A soft-deletes T-3)
    const delA = await callGroupTool(bridgeUrl, liveGrpTokenA, 92, 'delete_task', {
      id: taskT3.id,
      expectedVersion: taskT3.version,
      reason: '演练结束清理',
    })
    expect(delA.status).toBe(200)
    expect(delA.isError).toBe(false)
    expect(pool.getGroupDomain(group.id).deletedTasks.some(tk => tk.id === taskT3.id)).toBe(true)
  })

  it('③ (Weakest #2): in-flight removeGroupMember revokes ONLY group token (401) while keeping companion bridge token (200) alive', async () => {
    const dir = makeTempDir('d181-inflight-split-revoke-')
    const holdFile = join(dir, 'hold.flag')
    const { pool, bridge } = makeRealPool(dir, { MOCK_PROMPT_HOLD: holdFile })

    const startedA = await pool.start(dir, undefined, { ownerSessionId: 'main-owner-live', direct: true, label: '在途伴随Bot' })
    const promoA = pool.promoteChatToBot(startedA.chatId, { name: '在途伴随Bot', purpose: '测试单边吊销' })
    const peerBot = pool.createBot({ name: '留守队友', purpose: '留守', defaultCwd: dir })
    const peerChat = await pool.startBotChat(peerBot.id)
    const group = pool.createGroup({ name: '在途拆桥群', defaultCwd: dir, members: [{ chatId: peerChat.chatId }] })
    await pool.addGroupBot(group.id, promoA.bot.id)

    // Hold Bot A mid-turn inside the group
    writeFileSync(holdFile, 'hold')
    const posted = pool.postToGroupRoom(group.id, '@在途伴随Bot 正在执行长任务')
    await waitUntil(() => pool.chatInfo(startedA.chatId)?.inFlight !== undefined)

    const bridgeUrl = await bridge.ensureStarted()
    const compToken = (bridge as unknown as { companionTokenByChat: Map<string, string> }).companionTokenByChat.get(startedA.chatId)!
    const grpToken = (bridge as unknown as { groupTokenByChat: Map<string, string> }).groupTokenByChat.get(startedA.chatId)!
    expect(compToken).toBeTruthy()
    expect(grpToken).toBeTruthy()

    // Before removal: BOTH tokens return HTTP 200
    expect((await callGroupTool(bridgeUrl, grpToken, 1, 'list_group_peers', {})).status).toBe(200)
    expect((await callGroupTool(bridgeUrl, compToken, 2, 'read_main_session', {})).status).toBe(200)

    // Remove Bot A from group WHILE its turn is STILL in flight!
    pool.removeGroupMember(group.id, startedA.chatId)

    // IMMEDIATELY: group token MUST be 401, companion token MUST STILL be 200!
    const grpAfter = await callGroupTool(bridgeUrl, grpToken, 3, 'list_group_peers', {})
    expect(grpAfter.status).toBe(401)
    const compAfter = await callGroupTool(bridgeUrl, compToken, 4, 'read_main_session', {})
    expect(compAfter.status).toBe(200)
    expect(compAfter.isError).toBe(false)
    expect(compAfter.text).toContain('main-owner-live')

    if (existsSync(holdFile)) unlinkSync(holdFile)
    await Promise.all(posted.wakes)
  })

  it('④ (L2): MainContextBridge tracks companion & group MCP initialization independently so partial startup is honestly detected', async () => {
    const dir = makeTempDir('d181-independent-init-')
    const { pool, bridge } = makeRealPool(dir, {}, { mainContextInitGraceMs: 0 })

    const startedA = await pool.start(dir, undefined, { ownerSessionId: 'main-owner-init', direct: true, label: '双桥状态Bot' })
    const promoA = pool.promoteChatToBot(startedA.chatId, { name: '双桥状态Bot', purpose: '测试独立握手' })
    const peerBot = pool.createBot({ name: '队友', purpose: '队友', defaultCwd: dir })
    const peerChat = await pool.startBotChat(peerBot.id)
    const group = pool.createGroup({ name: '握手测试群', defaultCwd: dir, members: [{ chatId: peerChat.chatId }] })
    await pool.addGroupBot(group.id, promoA.bot.id)

    // Wake Bot A so live session has BOTH companion and group tokens
    const posted = pool.postToGroupRoom(group.id, '@双桥状态Bot 醒来')
    await Promise.all(posted.wakes)

    const bridgeUrl = await bridge.ensureStarted()
    const compToken = (bridge as unknown as { companionTokenByChat: Map<string, string> }).companionTokenByChat.get(startedA.chatId)!
    const grpToken = (bridge as unknown as { groupTokenByChat: Map<string, string> }).groupTokenByChat.get(startedA.chatId)!

    // Initially neither shim has handshook in mock-acp-server -> BOTH unavailable
    expect(bridge.isInitialized(startedA.chatId, 'companion')).toBe(false)
    expect(bridge.isInitialized(startedA.chatId, 'group')).toBe(false)
    expect(bridge.isInitialized(startedA.chatId)).toBe(false)
    let row = pool.listChats().find(c => c.chatId === startedA.chatId)!
    expect(row.mainContextUnavailable).toBe(true)
    expect(row.groupContextUnavailable).toBe(true)

    // Initialize ONLY companion shim -> companion available, group STILL unavailable!
    const initComp = await mcpPost(bridgeUrl, compToken, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
    expect(initComp.status).toBe(200)
    expect(bridge.isInitialized(startedA.chatId, 'companion')).toBe(true)
    expect(bridge.isInitialized(startedA.chatId, 'group')).toBe(false)
    expect(bridge.isInitialized(startedA.chatId)).toBe(false)
    row = pool.listChats().find(c => c.chatId === startedA.chatId)!
    expect(row.mainContextUnavailable).toBeUndefined()
    expect(row.groupContextUnavailable).toBe(true)

    // Initialize group shim too -> BOTH initialized & available!
    const initGrp = await mcpPost(bridgeUrl, grpToken, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
    expect(initGrp.status).toBe(200)
    expect(bridge.isInitialized(startedA.chatId, 'companion')).toBe(true)
    expect(bridge.isInitialized(startedA.chatId, 'group')).toBe(true)
    expect(bridge.isInitialized(startedA.chatId)).toBe(true)
    row = pool.listChats().find(c => c.chatId === startedA.chatId)!
    expect(row.mainContextUnavailable).toBeUndefined()
    expect(row.groupContextUnavailable).toBeUndefined()

    // Revoking ONLY group clears group init while preserving companion init!
    bridge.revokeGroup(startedA.chatId)
    expect(bridge.isInitialized(startedA.chatId, 'group')).toBe(false)
    expect(bridge.isInitialized(startedA.chatId, 'companion')).toBe(true)
    expect(bridge.isInitialized(startedA.chatId)).toBe(true)
  })

  it('⑤ (Weakest #3 + M1): MainMonitor renders grouped owner-bound Bots A & R in member strip (no dup, hides un-promoted S) and GroupSettingsModal shows updated M1 owner notice', async () => {
    const dir = makeTempDir('d181-client-real-host-')
    const { pool } = makeRealPool(dir)

    // Real host state: grouped owner-bound A & R, ungrouped owner-bound U, un-promoted owner-bound sibling S
    const sA = await pool.start(dir, undefined, { ownerSessionId: 'main-X', direct: true, label: '伴随A' })
    const pA = pool.promoteChatToBot(sA.chatId, { name: '伴随成员A', purpose: '伴随' })
    const sR = await pool.start(dir, undefined, { ownerSessionId: 'main-X', label: '派工R' })
    const pR = pool.promoteChatToBot(sR.chatId, { name: '派工成员R', purpose: '派工' })
    const sU = await pool.start(dir, undefined, { ownerSessionId: 'main-X', label: '未入群U' })
    const pU = pool.promoteChatToBot(sU.chatId, { name: '未入群BotU', purpose: '待入群' })
    await pool.start(dir, undefined, { ownerSessionId: 'main-X', label: '未升级兄弟S' })

    const group = pool.createGroup({ name: '真宿主群', defaultCwd: dir, members: [] })
    await pool.addGroupBot(group.id, pA.bot.id)
    const joinedR = await pool.addGroupBot(group.id, pR.bot.id)
    const liveGroup = joinedR.group as unknown as PanelGroupRecord
    const liveBots = pool.listBots() as unknown as PanelBotProfile[]
    const liveChats = pool.listChats() as unknown as PanelChat[]

    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: liveChats, fetchedAt: Date.now() }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots: liveBots, groups: [liveGroup], fetchedAt: Date.now() }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group: liveGroup, entries: [], fetchedAt: Date.now() }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const featuresSnap = {
      status: 'ready' as const,
      features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' },
    }
    const features = { getSnapshot: () => featuresSnap, subscribe: () => () => {}, refresh: async () => {} }
    const makeDetailSource = (chat: PanelChat): DetailSource => {
      const snap: DetailSnapshot = { status: 'ready', chat, entries: [], fetchedAt: Date.now() }
      return { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    }

    const view = render(
      <MainMonitor
        useChats={sel => sel(chatsSnap)}
        features={features}
        sourceFor={id => makeDetailSource(liveChats.find(c => c.chatId === id) ?? liveChats[0]!)}
        groupRoomSourceFor={() => roomSource}
        workbenchState={wbSource}
        readSessionTitle={id => (id === 'main-X' ? '主架构评审会话' : undefined)}
        workbench={{
          start: async () => ({ chatId: 'x', backend: 'default', backendDisplay: 'mock' }),
          send: async () => ({ direct: true }),
          close: async () => {},
          purge: async () => ({}),
          createBot: async () => ({ bot: liveBots[0]! }),
          createGroup: async () => liveGroup,
          addGroupBot: async () => ({ group: liveGroup, chatId: sU.chatId }),
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        t={t}
      />,
    )

    // Click into the group room -> BOTH owner-bound Bots A & R MUST appear in `[data-room-member-group]`!
    fireEvent.click(view.container.querySelector(`[data-group-row="${liveGroup.id}"]`)!)
    const memberStripText = [...view.container.querySelectorAll('[data-room-member-group]')]
      .map(el => el.textContent ?? '')
      .join(' ')
    expect(memberStripText).toContain('伴随成员A')
    expect(memberStripText).toContain('派工成员R')

    // Ungrouped Bots section has ONLY U (no dup for A/R), and un-promoted sibling S is hidden everywhere!
    expect(view.container.querySelector(`[data-bot-row="${pU.bot.id}"]`)).not.toBeNull()
    expect(view.container.querySelector(`[data-bot-row="${pA.bot.id}"]`)).toBeNull()
    expect(view.container.querySelector(`[data-bot-row="${pR.bot.id}"]`)).toBeNull()
    expect(view.container.textContent).not.toContain('未升级兄弟S')
    view.unmount()

    // GroupSettingsModal: owner-bound candidate MUST show M1 notice; ownerless candidate MUST NOT!
    const settingsView = render(
      <GroupSettingsModal
        open
        group={liveGroup}
        memberChats={[]}
        candidates={[
          { chatId: sU.chatId, botId: pU.bot.id, name: '未入群BotU', cwd: dir, busy: false, ownerSessionLabel: '主架构评审会话' },
          { chatId: 'chat-ownerless-cand', botId: 'bot-ownerless-cand', name: '无主候选Bot', cwd: dir, busy: false },
        ]}
        onUpdate={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const addButtons = [...settingsView.container.querySelectorAll<HTMLButtonElement>('[data-group-candidate-add]')]
    expect(addButtons.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(addButtons[0]!)
    const ownerConfirmDesc = settingsView.container.querySelector('[data-modal-description]')?.textContent ?? ''
    expect(ownerConfirmDesc).toContain('它关联主会话「主架构评审会话」：主会话发给它的消息和它的回复，群里其他 Bot 都能读到。')

    // Cancel and click ownerless candidate -> NO main-session disclosure!
    const cancelBtn = [...settingsView.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === zh.cancel)!
    fireEvent.click(cancelBtn)
    fireEvent.click(addButtons[1]!)
    const ownerlessConfirmDesc = settingsView.container.querySelector('[data-modal-description]')?.textContent ?? ''
    expect(ownerlessConfirmDesc).not.toContain('它关联主会话')
    settingsView.unmount()
  })
})
