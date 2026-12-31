// @vitest-environment jsdom
/**
 * D210 · Auto-handoff denoising & live multi-Bot relay chains ("进行中的接力") in SharedDomainPanel:
 * 1. Pure `projectGroupRelayChains`: single-Bot turns & single-hop unapproved pending proposals excluded;
 *    running / queued / multi-hop awaiting-approval / recently completed (5 min TTL) chains derived with
 *    ordered nodes, task titles (never `T-N`), round-trip cycles preserved by `reply.seq`, interior nodes
 *    never duplicated, and trimmed-log step-1 provenance fallback.
 * 2. Host `AcpSessionPool` live integration: running auto-handoff surfaces in `relayChains` (and transitions
 *    to `completed` on settle) while routine `auto-handoff` stays out of `attentionNotices`.
 * 3. Host `AcpSessionPool` queued busy-target handoff: surfaces `queued` -> `running` -> `completed`.
 * 4. Host `AcpSessionPool` failed auto-handoff: still alerts in `attentionNotices` (`auto-handoff-failed`)
 *    and never projects a false `completed` relay chain.
 * 5. `GroupDomainSource` referential stability for `relayChains` across polls.
 * 6. `SharedDomainPanel` UI: section heading switches active vs recent, node pills jump to post seq,
 *    >5-node chains collapse middle hops with expand/collapse toggle, >5-min completed chains hide,
 *    and strict D101-B read-only invariant (zero form controls).
 * 7. D210 M1 fake-timers regression: running relay elapsed timer advances & completed chains expire
 *    after 5 min even with a frozen snapshot (`fetchedAt` unchanged), and zero timers remain when empty.
 * 8. D210 M2 cold-start reconnect regression: sleeping target Bot blocked inside `session/load`
 *    (`this.starting`) still projects `state: 'running'` in `relayChains` instead of vanishing/flashing.
 *
 * @module dsh-acp-resume/tests/d210-relay-chains-and-auto-handoff-denoise
 */
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBranchOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg aria-hidden="true" />,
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
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TextArea: ({ value, onChange, ...rest }: Record<string, unknown>) => <textarea value={String(value ?? '')} onChange={onChange as never} {...rest} />,
  TerminalBlock: ({ text }: { text?: string }) => <pre>{text ?? ''}</pre>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
import {
  GROUP_RELAY_COMPLETED_TTL_MS,
  projectGroupRelayChains,
  type GroupRoomEntry,
  type ProjectedGroupHandoff,
} from '../src/bot-group-store.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupDomainSource } from '../src/client/workbench-source.ts'
import type { GroupDomainSnapshot, GroupDomainSourceFace, PanelGroupRelayChain } from '../src/client/face.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_ACP = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const tZh: PanelTranslate = (key, params) =>
  zh[key].replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? ''))

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function makeTempDir(prefix = 'dsh-d210-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function waitUntil(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error('waitUntil timed out')
}

async function mcpCall(url: string, token: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const json = await res.json() as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }
  return { status: res.status, isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

afterEach(async () => {
  cleanup()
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

describe('D210 · Auto-handoff denoising & live multi-Bot relay chains', () => {
  it('① Pure projectGroupRelayChains derives running/queued/paused/recent-completed chains, respects 5-min TTL, keeps round-trips, and filters solo noise', () => {
    const now = 1_800_000_000_000
    const peers = [
      { chatId: 'c-arch', name: '主设计架构', botId: 'b-arch' },
      { chatId: 'c-rev', name: '评审官', botId: 'b-rev' },
      { chatId: 'c-ver', name: '验证官', botId: 'b-ver' },
      { chatId: 'c-pub', name: '发布员', botId: 'b-pub' },
    ]
    const tasks = [
      { id: 'T-10', title: '语音链路修复与验证' },
      { id: 'T-11', title: '发布上线流程' },
    ]

    const entries: GroupRoomEntry[] = [
      // Solo ordinary turn (no handoff) -> MUST NOT produce any relay chain
      { seq: 1, kind: 'post', at: now - 600_000, author: 'user', text: '@主设计架构 查一下配置', mentions: ['c-arch'] },
      { seq: 2, kind: 'reply', at: now - 590_000, inReplyToSeq: 1, chatId: 'c-arch', authorName: '主设计架构', cwd: '/tmp', turnSeq: 1, output: '查完了', stopReason: 'completed', durationMs: 10_000 },

      // Chain A (running, 4-node round-trip: 主设计 -> 评审 -> 验证 -> 主设计 running)
      { seq: 10, kind: 'post', at: now - 200_000, author: 'user', text: '@主设计架构 启动语音修复', mentions: ['c-arch'] },
      { seq: 11, kind: 'reply', at: now - 180_000, inReplyToSeq: 10, chatId: 'c-arch', authorName: '主设计架构', cwd: '/tmp', turnSeq: 2, output: '设计完成', stopReason: 'completed', durationMs: 20_000 },
      {
        seq: 12, kind: 'system', event: 'handoff-approved', at: now - 179_000, chatId: 'c-rev', authorName: '评审官', taskId: 'T-10',
        handoff: { handoffId: 'ho-a1', sourceReplySeq: 11, fromChatId: 'c-arch', fromName: '主设计架构', targetChatId: 'c-rev', by: 'policy', hops: 1, taskId: 'T-10' },
      },
      {
        seq: 13, kind: 'reply', at: now - 140_000, inReplyToSeq: 12, chatId: 'c-rev', authorName: '评审官', cwd: '/tmp', turnSeq: 1, output: '评审通过', stopReason: 'completed', durationMs: 39_000,
        handoff: { handoffId: 'ho-a1', sourceReplySeq: 11, fromChatId: 'c-arch', fromName: '主设计架构', targetChatId: 'c-rev', by: 'policy', hops: 1, taskId: 'T-10' },
      },
      {
        seq: 14, kind: 'system', event: 'handoff-approved', at: now - 139_000, chatId: 'c-ver', authorName: '验证官', taskId: 'T-10',
        handoff: { handoffId: 'ho-a2', sourceReplySeq: 13, fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', by: 'policy', hops: 2, taskId: 'T-10' },
      },
      {
        seq: 15, kind: 'reply', at: now - 90_000, inReplyToSeq: 14, chatId: 'c-ver', authorName: '验证官', cwd: '/tmp', turnSeq: 1, output: '发现小问题退回', stopReason: 'completed', durationMs: 49_000,
        handoff: { handoffId: 'ho-a2', sourceReplySeq: 13, fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', by: 'policy', hops: 2, taskId: 'T-10' },
      },
      {
        seq: 16, kind: 'system', event: 'handoff-approved', at: now - 89_000, chatId: 'c-arch', authorName: '主设计架构', taskId: 'T-10',
        handoff: { handoffId: 'ho-a3', sourceReplySeq: 15, fromChatId: 'c-ver', fromName: '验证官', targetChatId: 'c-arch', by: 'policy', hops: 3, taskId: 'T-10' },
      },

      // Chain B (queued: 评审官 -> 验证官 waiting on busy target)
      { seq: 20, kind: 'post', at: now - 120_000, author: 'user', text: '@评审官 检查打包配置', mentions: ['c-rev'] },
      { seq: 21, kind: 'reply', at: now - 100_000, inReplyToSeq: 20, chatId: 'c-rev', authorName: '评审官', cwd: '/tmp', turnSeq: 2, output: '交给验证官', stopReason: 'completed', durationMs: 15_000 },

      // Chain C (multi-hop awaiting-approval: 主设计 -> 评审 -> 发布员 pending)
      { seq: 30, kind: 'post', at: now - 80_000, author: 'user', text: '@主设计架构 准备发版', mentions: ['c-arch'] },
      { seq: 31, kind: 'reply', at: now - 70_000, inReplyToSeq: 30, chatId: 'c-arch', authorName: '主设计架构', cwd: '/tmp', turnSeq: 3, output: '已提交', stopReason: 'completed', durationMs: 10_000 },
      {
        seq: 32, kind: 'system', event: 'handoff-approved', at: now - 69_000, chatId: 'c-rev', authorName: '评审官', taskId: 'T-11',
        handoff: { handoffId: 'ho-c1', sourceReplySeq: 31, fromChatId: 'c-arch', fromName: '主设计架构', targetChatId: 'c-rev', by: 'policy', hops: 1, taskId: 'T-11' },
      },
      {
        seq: 33, kind: 'reply', at: now - 40_000, inReplyToSeq: 32, chatId: 'c-rev', authorName: '评审官', cwd: '/tmp', turnSeq: 3, output: '复验通过交发布员', stopReason: 'completed', durationMs: 29_000,
        handoff: { handoffId: 'ho-c1', sourceReplySeq: 31, fromChatId: 'c-arch', fromName: '主设计架构', targetChatId: 'c-rev', by: 'policy', hops: 1, taskId: 'T-11' },
      },

      // Single-hop unapproved pending proposal (seq 40 -> 41, NO prior hop) -> MUST NOT duplicate "待你拍板"
      { seq: 40, kind: 'post', at: now - 35_000, author: 'user', text: '@主设计架构 评估下方案', mentions: ['c-arch'] },
      { seq: 41, kind: 'reply', at: now - 30_000, inReplyToSeq: 40, chatId: 'c-arch', authorName: '主设计架构', cwd: '/tmp', turnSeq: 4, output: '建议交给发布员', stopReason: 'completed', durationMs: 5_000 },

      // Chain D (recently completed within 5 min: 4m 59s ago -> included; trimmed step-1 provenance synthesized!)
      {
        seq: 50, kind: 'reply', at: now - (GROUP_RELAY_COMPLETED_TTL_MS - 1_000), inReplyToSeq: 49, chatId: 'c-ver', authorName: '验证官', cwd: '/tmp', turnSeq: 2, output: '回归完成', stopReason: 'completed', durationMs: 12_000,
        handoff: { handoffId: 'ho-d1', sourceReplySeq: 48, fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', by: 'policy', hops: 1 },
      },

      // Chain E (completed 5m 01s ago -> expired past TTL, MUST NOT be included!)
      {
        seq: 60, kind: 'reply', at: now - (GROUP_RELAY_COMPLETED_TTL_MS + 1_000), inReplyToSeq: 59, chatId: 'c-ver', authorName: '验证官', cwd: '/tmp', turnSeq: 3, output: '旧接力', stopReason: 'completed', durationMs: 8_000,
        handoff: { handoffId: 'ho-e1', sourceReplySeq: 58, fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', by: 'policy', hops: 1 },
      },
    ]

    const handoffs: ProjectedGroupHandoff[] = [
      { handoffId: 'ho-a3', state: 'approved', fromChatId: 'c-ver', fromName: '验证官', targetChatId: 'c-arch', targetName: '主设计架构', intent: '修补收口', summary: '修补发现的问题', sourceReplySeq: 15, taskId: 'T-10', origin: 'tool', approvalMode: 'auto-policy', resolvedBy: 'policy', createdAt: now - 89_000, updatedAt: now - 89_000 },
      { handoffId: 'ho-b1', state: 'approved', fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', targetName: '验证官', intent: '验包', summary: '验证打包配置', sourceReplySeq: 21, origin: 'tool', approvalMode: 'auto-policy', resolvedBy: 'policy', createdAt: now - 99_000, updatedAt: now - 99_000 },
      { handoffId: 'ho-c2', state: 'pending', fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-pub', targetName: '发布员', intent: '正式发布', summary: '放行发布 2.6.0', sourceReplySeq: 33, taskId: 'T-11', origin: 'tool', approvalMode: 'manual', createdAt: now - 39_000, updatedAt: now - 39_000 },
      { handoffId: 'ho-single', state: 'pending', fromChatId: 'c-arch', fromName: '主设计架构', targetChatId: 'c-pub', targetName: '发布员', intent: '单跳提案', summary: '首次单跳待批', sourceReplySeq: 41, origin: 'tool', approvalMode: 'manual', createdAt: now - 29_000, updatedAt: now - 29_000 },
      { handoffId: 'ho-d1', state: 'approved', fromChatId: 'c-rev', fromName: '评审官', targetChatId: 'c-ver', targetName: '验证官', intent: '核对回滚', summary: '核对回滚路径', sourceReplySeq: 48, origin: 'tool', approvalMode: 'auto-policy', resolvedBy: 'policy', createdAt: now - GROUP_RELAY_COMPLETED_TTL_MS, updatedAt: now - GROUP_RELAY_COMPLETED_TTL_MS },
    ]

    const chains = projectGroupRelayChains({
      entries,
      handoffs,
      tasks,
      peers,
      inFlightByChat: new Map([
        ['c-arch', { startedAt: now - 88_000, inReplyToSeq: 16 }],
        // Solo in-flight turn on plain user post seq 1 -> ignored
        ['c-pub', { startedAt: now - 5_000, inReplyToSeq: 1 }],
      ]),
      queuedHandoffs: [{ chatId: 'c-ver', handoffId: 'ho-b1', createdAt: now - 98_000 }],
      now,
    })

    // Exact 4 chains in priority order: running -> queued -> awaiting-approval -> completed (recent)
    expect(chains.map(c => c.state)).toEqual(['running', 'queued', 'awaiting-approval', 'completed'])

    // Chain A: 4-node round-trip preserves both visits to 主设计架构 (distinct seqs!) + linked task title (never T-10)
    const chainA = chains[0]!
    expect(chainA.title).toBe('语音链路修复与验证')
    expect(chainA.title).not.toContain('T-10')
    expect(chainA.hopCount).toBe(3)
    expect(chainA.nodes.map(n => `${n.step}:${n.name}:${n.state}`)).toEqual([
      '1:主设计架构:completed',
      '2:评审官:completed',
      '3:验证官:completed',
      '4:主设计架构:running',
    ])
    expect(chainA.nodes.map(n => n.jumpSeq)).toEqual([11, 13, 15, 16])

    // Chain B: queued handoff uses trigger post text (leading @mention stripped)
    const chainB = chains[1]!
    expect(chainB.title).toBe('检查打包配置')
    expect(chainB.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['评审官:completed', '验证官:queued'])

    // Chain C: multi-hop awaiting-approval paused at 发布员
    const chainC = chains[2]!
    expect(chainC.title).toBe('发布上线流程')
    expect(chainC.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['主设计架构:completed', '评审官:completed', '发布员:awaiting-approval'])

    // Chain D: trimmed-log completed relay synthesizes step 1 cleanly; Chain E (>5 min) is evicted
    const chainD = chains[3]!
    expect(chainD.title).toBe('核对回滚路径')
    expect(chainD.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['评审官:completed', '验证官:completed'])
  })

  it('② & ③ Host AcpSessionPool: auto-handoff surfaces queued -> running -> completed in relayChains with ZERO routine auto-handoff attention notices', async () => {
    const dir = makeTempDir('d210-pool-live-')
    const holdA = join(dir, 'hold-a')
    const holdB = join(dir, 'hold-b')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: `Mock ACP (${name})`,
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, `${name}-sessions.json`), ...env },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    })

    const pool = new AcpSessionPool({
      specBase: makeSpec('default', {}).specBase,
      backends: new Map([
        ['a', makeSpec('a', { MOCK_TEXT: 'A 已完成设计', MOCK_PROMPT_HOLD: holdA })],
        ['b', makeSpec('b', { MOCK_TEXT: 'B 已完成验证', MOCK_PROMPT_HOLD: holdB })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: '设计师', backend: 'a', defaultCwd: dir })
    const botB = pool.createBot({ name: '验证员', backend: 'b', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: '接力实测群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })
    pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })

    // Hold B busy on an unrelated turn first, so A -> B auto-handoff enters `queued` state!
    writeFileSync(holdB, 'hold')
    const priorB = pool.postToGroupRoom(group.id, '@验证员 先跑一个前置任务')
    await waitUntil(() => pool.chatInfo(chatB)?.inFlight !== undefined)

    // Hold A mid-turn so `propose_handoff` executes deterministically while A's turn is in flight!
    writeFileSync(holdA, 'hold')
    const wakeA = pool.postToGroupRoom(group.id, '@设计师 做完交给验证员')
    await waitUntil(() => pool.chatInfo(chatA)?.inFlight !== undefined)
    const grantA = await bridge.issueGroup(chatA)
    const propRes = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
      target: '验证员',
      summary: '请验证新功能',
      context: '设计师已完成，等待验证员核查',
    })
    expect(propRes.isError).toBe(false)
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)

    // While B is still busy on prior turn -> relayChains shows `queued`, attentionNotices has ZERO `auto-handoff`!
    await waitUntil(() => pool.getGroupDomain(group.id).relayChains.some(c => c.state === 'queued'))
    const domQueued = pool.getGroupDomain(group.id)
    expect(domQueued.attentionNotices.some(n => n.kind === 'auto-handoff')).toBe(false)
    expect(domQueued.relayChains).toHaveLength(1)
    expect(domQueued.relayChains[0]!.state).toBe('queued')
    expect(domQueued.relayChains[0]!.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['设计师:completed', '验证员:queued'])

    // Release B's prior turn -> queued handoff drains & settles `completed` (retained 5 min)!
    unlinkSync(holdB)
    await Promise.all(priorB.wakes)

    await waitUntil(() => pool.getGroupDomain(group.id).relayChains.some(c => c.state === 'completed'))
    const domDone = pool.getGroupDomain(group.id)
    expect(domDone.attentionNotices.some(n => n.kind === 'auto-handoff')).toBe(false)
    expect(domDone.relayChains).toHaveLength(1)
    expect(domDone.relayChains[0]!.state).toBe('completed')
    expect(domDone.relayChains[0]!.completedAt).toBeTypeOf('number')
    expect(domDone.relayChains[0]!.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['设计师:completed', '验证员:completed'])

    // Also verify live `running` state directly: hold B, run A -> B auto-handoff while B is idle -> B pauses in `running`!
    writeFileSync(holdA, 'hold')
    writeFileSync(holdB, 'hold')
    const wakeA2 = pool.postToGroupRoom(group.id, '@设计师 第二轮直接接力')
    await waitUntil(() => pool.chatInfo(chatA)?.inFlight !== undefined)
    const grantA2 = await bridge.issueGroup(chatA)
    const propRes2 = await mcpCall(grantA2.url, grantA2.token, 'propose_handoff', {
      target: '验证员',
      summary: '第二轮验证',
      context: '验证员空闲时直接进入 running 态',
    })
    expect(propRes2.isError).toBe(false)
    unlinkSync(holdA)
    await Promise.all(wakeA2.wakes)

    await waitUntil(() => pool.getGroupDomain(group.id).relayChains.some(c => c.state === 'running'))
    const domRunning = pool.getGroupDomain(group.id)
    expect(domRunning.relayChains[0]!.state).toBe('running')
    expect(domRunning.relayChains[0]!.nodes.map(n => `${n.name}:${n.state}`)).toEqual(['设计师:completed', '验证员:running'])
    expect(domRunning.attentionNotices.some(n => n.kind === 'auto-handoff')).toBe(false)
    unlinkSync(holdB)
    await waitUntil(() => !pool.getGroupDomain(group.id).relayChains.some(c => c.state === 'running'))
  })

  it('④ Host AcpSessionPool: failed auto-handoff still alerts via auto-handoff-failed and never emits a false completed relay', async () => {
    const dir = makeTempDir('d210-pool-err-')
    const holdA = join(dir, 'hold-a')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: `Mock ACP (${name})`,
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, `${name}-sessions.json`), ...env },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    })

    const pool = new AcpSessionPool({
      specBase: makeSpec('default', {}).specBase,
      backends: new Map([
        ['a', makeSpec('a', { MOCK_TEXT: 'A done', MOCK_PROMPT_HOLD: holdA })],
        ['b-err', makeSpec('b-err', { MOCK_PROMPT_ERROR: '1' })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: '设计师', backend: 'a', defaultCwd: dir })
    const botB = pool.createBot({ name: '报错员', backend: 'b-err', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: '报错接力群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })
    pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })

    writeFileSync(holdA, 'hold')
    const wakeA = pool.postToGroupRoom(group.id, '@设计师 交接给报错员')
    await waitUntil(() => pool.chatInfo(chatA)?.inFlight !== undefined)
    const grantA = await bridge.issueGroup(chatA)
    const propRes = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
      target: '报错员',
      summary: '执行核查',
      context: '测试目标执行报错',
    })
    expect(propRes.isError).toBe(false)
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)

    await waitUntil(() => pool.getGroupDomain(group.id).attentionNotices.some(n => n.kind === 'auto-handoff-failed'))
    const dom = pool.getGroupDomain(group.id)
    expect(dom.attentionNotices.some(n => n.kind === 'auto-handoff-failed')).toBe(true)
    expect(dom.attentionNotices.some(n => n.kind === 'auto-handoff')).toBe(false)
    expect(dom.relayChains).toHaveLength(0)
  })

  it('⑤ GroupDomainSource preserves referential equality for unchanged relayChains and emits when node state transitions', async () => {
    const baseChain: PanelGroupRelayChain = {
      id: 'relay:run:10:c2:12',
      state: 'running',
      title: '语音链路修复',
      hopCount: 1,
      startedAt: 1000,
      updatedAt: 2000,
      nodes: [
        { step: 1, chatId: 'c1', name: '主设计', state: 'completed', jumpSeq: 11, at: 1500 },
        { step: 2, chatId: 'c2', name: '评审官', state: 'running', jumpSeq: 12, at: 2000 },
      ],
    }
    let payload: Record<string, unknown> = {
      tasksRevision: 1,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      userAsks: [],
      attentionNotices: [],
      relayChains: [structuredClone(baseChain)],
    }
    const rpc = { call: vi.fn(async () => ({ ok: true as const, value: structuredClone(payload) })) }
    const src = new GroupDomainSource(rpc, 'grp-1', 60_000)
    const emits = vi.fn()
    const unsub = src.subscribe(emits)
    await waitFor(() => expect(src.getSnapshot().status).toBe('ready'))
    const firstSnap = src.getSnapshot()
    expect(firstSnap.relayChains).toHaveLength(1)

    // Poll #2 with structurally identical relayChains -> zero re-emit, identical reference!
    await src.refresh()
    expect(src.getSnapshot()).toBe(firstSnap)
    expect(emits).toHaveBeenCalledTimes(1)

    // Poll #3 transitions chain to `completed` -> emits updated snapshot!
    payload = {
      ...payload,
      relayChains: [{ ...structuredClone(baseChain), state: 'completed', completedAt: 3000, updatedAt: 3000 }],
    }
    await src.refresh()
    expect(src.getSnapshot()).not.toBe(firstSnap)
    expect(src.getSnapshot().relayChains?.[0]?.state).toBe('completed')
    expect(emits).toHaveBeenCalledTimes(2)
    unsub()
    src.dispose()
  })

  it('⑥ SharedDomainPanel UI: renders active/recent headings, node click jumps to seq, >5 nodes fold & expand, >5m completed hides, zero form controls', () => {
    const now = 1_800_000_000_000
    const longChain: PanelGroupRelayChain = {
      id: 'relay:run:10:c6:20',
      state: 'running',
      title: '长程 6 节点接力任务',
      hopCount: 5,
      startedAt: now - 135_000,
      updatedAt: now - 10_000,
      summary: '评审官退回主设计修复 P0',
      nodes: [
        { step: 1, chatId: 'c1', name: '主设计', state: 'completed', jumpSeq: 11, at: now - 120_000 },
        { step: 2, chatId: 'c2', name: '评审官', state: 'completed', jumpSeq: 13, at: now - 100_000 },
        { step: 3, chatId: 'c3', name: '验证官', state: 'completed', jumpSeq: 15, at: now - 80_000 },
        { step: 4, chatId: 'c1', name: '主设计', state: 'completed', jumpSeq: 17, at: now - 50_000 },
        { step: 5, chatId: 'c2', name: '评审官', state: 'completed', jumpSeq: 19, at: now - 20_000 },
        { step: 6, chatId: 'c1', name: '主设计', state: 'running', jumpSeq: 20, at: now - 10_000 },
      ],
    }
    const recentDone: PanelGroupRelayChain = {
      id: 'relay:done:30:c2:32',
      state: 'completed',
      title: '刚完成的 2 跳接力',
      hopCount: 1,
      startedAt: now - 90_000,
      updatedAt: now - 60_000,
      completedAt: now - 60_000,
      nodes: [
        { step: 1, chatId: 'c1', name: '主设计', state: 'completed', jumpSeq: 31, at: now - 75_000 },
        { step: 2, chatId: 'c2', name: '评审官', state: 'completed', jumpSeq: 32, at: now - 60_000 },
      ],
    }
    const staleDone: PanelGroupRelayChain = {
      id: 'relay:done:40:c2:42',
      state: 'completed',
      title: '超 5 分钟已过期接力',
      hopCount: 1,
      startedAt: now - 400_000,
      updatedAt: now - 310_000,
      completedAt: now - (GROUP_RELAY_COMPLETED_TTL_MS + 10_000),
      nodes: [
        { step: 1, chatId: 'c1', name: '主设计', state: 'completed', jumpSeq: 41, at: now - 350_000 },
        { step: 2, chatId: 'c2', name: '评审官', state: 'completed', jumpSeq: 42, at: now - 310_000 },
      ],
    }

    const onJumpToPost = vi.fn()
    const snap1: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      attentionNotices: [],
      relayChains: [longChain, recentDone, staleDone],
      fetchedAt: now,
    }
    const domain1: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap1, refresh: async () => {} }
    const view1 = render(<SharedDomainPanel domain={domain1} wide onJumpToPost={onJumpToPost} t={tZh} />)

    const section = view1.container.querySelector<HTMLElement>('[data-shared-domain-section="relay-chains"]')!
    expect(section).not.toBeNull()
    expect(section.textContent).toContain('进行中的接力')
    // Stale >5m completed chain is filtered out client-side; only 2 visible!
    expect(section.getAttribute('data-relay-chain-count')).toBe('2')
    expect(section.textContent).not.toContain('超 5 分钟已过期接力')
    // Strict D101-B read-only invariant: zero form controls
    expect(section.querySelectorAll('input, textarea, select')).toHaveLength(0)

    // 6-node chain folds middle 3 steps by default (`step 1`, fold `+3`, `step 5`, `step 6`)
    expect(section.querySelectorAll(`[data-relay-nodes="${longChain.id}"] [data-relay-node]`)).toHaveLength(3)
    const expandBtn = section.querySelector<HTMLButtonElement>(`[data-relay-expand="${longChain.id}"]`)!
    expect(expandBtn.textContent).toContain('+3')
    fireEvent.click(expandBtn)
    expect(section.querySelectorAll(`[data-relay-nodes="${longChain.id}"] [data-relay-node]`)).toHaveLength(6)

    // Clicking step 3 (`验证官`) jumps directly to reply seq 15
    fireEvent.click(section.querySelector<HTMLButtonElement>(`[data-relay-node="${longChain.id}:3"]`)!)
    expect(onJumpToPost).toHaveBeenCalledWith(15)

    // Collapse back restores 3 visible nodes
    fireEvent.click(section.querySelector<HTMLButtonElement>(`[data-relay-collapse="${longChain.id}"]`)!)
    expect(section.querySelectorAll(`[data-relay-nodes="${longChain.id}"] [data-relay-node]`)).toHaveLength(3)
    view1.unmount()

    // When ONLY recently-completed chains remain, heading switches cleanly to "最近接力"
    const snap2: GroupDomainSnapshot = { ...snap1, relayChains: [recentDone] }
    const domain2: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap2, refresh: async () => {} }
    const view2 = render(<SharedDomainPanel domain={domain2} wide onJumpToPost={onJumpToPost} t={tZh} />)
    expect(view2.container.querySelector('[data-shared-domain-section="relay-chains"]')?.textContent).toContain('最近接力')
    view2.unmount()
  })

  it('⑦ D210 M1: frozen snapshot still ticks running relay elapsed duration, expires completed chains past 5m TTL, and leaves zero timers when empty', () => {
    vi.useFakeTimers()
    try {
      const t0 = 1_800_000_000_000
      vi.setSystemTime(t0)

      const runningChain: PanelGroupRelayChain = {
        id: 'relay:run:10:c2:12',
        state: 'running',
        title: '长耗时进行中接力',
        hopCount: 1,
        startedAt: t0 - 10_000,
        updatedAt: t0 - 2_000,
        nodes: [
          { step: 1, chatId: 'c1', name: '设计师', state: 'completed', jumpSeq: 11, at: t0 - 8_000 },
          { step: 2, chatId: 'c2', name: '验证员', state: 'running', jumpSeq: 12, at: t0 - 2_000 },
        ],
      }
      const almostExpiredDone: PanelGroupRelayChain = {
        id: 'relay:done:20:c2:22',
        state: 'completed',
        title: '4分钟前刚完成的接力',
        hopCount: 1,
        startedAt: t0 - 270_000,
        updatedAt: t0 - 240_000,
        completedAt: t0 - 240_000,
        nodes: [
          { step: 1, chatId: 'c1', name: '设计师', state: 'completed', jumpSeq: 21, at: t0 - 255_000 },
          { step: 2, chatId: 'c2', name: '验证员', state: 'completed', jumpSeq: 22, at: t0 - 240_000 },
        ],
      }

      // Case A: frozen snapshot (`fetchedAt` never updates) with running + completed chains
      const frozenSnap: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 1,
        tasks: [],
        deletedTasks: [],
        boards: [],
        handoffs: [],
        attentionNotices: [],
        relayChains: [runningChain, almostExpiredDone],
        fetchedAt: t0,
      }
      const domain1: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => frozenSnap, refresh: async () => {} }
      const view1 = render(<SharedDomainPanel domain={domain1} wide t={tZh} />)
      expect(view1.container.querySelector(`[data-relay-elapsed="${runningChain.id}"]`)?.textContent).toBe('10秒')
      expect(view1.container.querySelector('[data-shared-domain-section="relay-chains"]')?.getAttribute('data-relay-chain-count')).toBe('2')

      // Advance 65s without emitting a new snapshot -> elapsed ticks 10秒 -> 1分15秒, and 4m-old completed chain auto-expires (>5m)!
      act(() => { vi.advanceTimersByTime(65_000) })
      expect(view1.container.querySelector(`[data-relay-elapsed="${runningChain.id}"]`)?.textContent).toBe('1分15秒')
      expect(view1.container.querySelector('[data-shared-domain-section="relay-chains"]')?.getAttribute('data-relay-chain-count')).toBe('1')
      expect(view1.container.textContent).not.toContain('4分钟前刚完成的接力')
      view1.unmount()

      // Case B: completed-only relay expires on 15s tick and tears down all intervals once empty
      vi.setSystemTime(t0)
      const doneOnlySnap: GroupDomainSnapshot = { ...frozenSnap, relayChains: [almostExpiredDone], fetchedAt: t0 }
      const domain2: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => doneOnlySnap, refresh: async () => {} }
      const view2 = render(<SharedDomainPanel domain={domain2} wide t={tZh} />)
      expect(view2.container.querySelector('[data-shared-domain-section="relay-chains"]')?.textContent).toContain('最近接力')
      expect(vi.getTimerCount()).toBe(1)

      act(() => { vi.advanceTimersByTime(75_000) })
      expect(view2.container.querySelector('[data-shared-domain-section="relay-chains"]')).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      view2.unmount()

      // Case C: empty relayChains registers ZERO timers
      const emptySnap: GroupDomainSnapshot = { ...frozenSnap, relayChains: [], fetchedAt: t0 }
      const domain3: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => emptySnap, refresh: async () => {} }
      const view3 = render(<SharedDomainPanel domain={domain3} wide t={tZh} />)
      expect(view3.container.querySelector('[data-shared-domain-section="relay-chains"]')).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      view3.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('⑧ D210 M2: sleeping handoff target reconnecting inside session/load (this.starting) stays running in relayChains without hiding or flashing', async () => {
    const dir = makeTempDir('d210-cold-reconnect-')
    const holdA = join(dir, 'hold-a')
    const loadReady = join(dir, 'load-ready')
    const loadGo = join(dir, 'load-go')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: `Mock ACP (${name})`,
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, `${name}-sessions.json`), ...env },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
    })

    const pool = new AcpSessionPool({
      specBase: makeSpec('default', {}).specBase,
      backends: new Map([
        ['a', makeSpec('a', { MOCK_TEXT: 'A 已交付设计', MOCK_PROMPT_HOLD: holdA })],
        ['b', makeSpec('b', { MOCK_TEXT: 'B 冷启恢复并完成验证', MOCK_LOAD_READY: loadReady, MOCK_LOAD_GO: loadGo })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: '设计师', backend: 'a', defaultCwd: dir })
    const botB = pool.createBot({ name: '冷启员', backend: 'b', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: '冷启重连验证群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })
    pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })

    // Release B so it has no live process (`this.live` empty) and must reconnect via `session/load`.
    await pool.close(chatB)
    expect(pool.chatInfo(chatB)?.active).toBe(false)

    // Hold A mid-turn to issue `propose_handoff` -> releasing A triggers auto-handoff to sleeping B.
    writeFileSync(holdA, 'hold')
    const wakeA = pool.postToGroupRoom(group.id, '@设计师 完成后自动交接给休眠的冷启员')
    await waitUntil(() => pool.chatInfo(chatA)?.inFlight !== undefined)
    const grantA = await bridge.issueGroup(chatA)
    const propRes = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
      target: '冷启员',
      summary: '冷启恢复核验',
      context: '请从休眠恢复并验收',
    })
    expect(propRes.isError).toBe(false)
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)

    // Wait until B is deterministically paused inside `session/load` (`this.starting` active, `this.live` empty).
    await waitUntil(() => existsSync(loadReady), 10_000)
    expect(pool.chatInfo(chatB)?.active).toBe(false)

    const domReconnecting = pool.getGroupDomain(group.id)
    expect(domReconnecting.relayChains).toHaveLength(1)
    expect(domReconnecting.relayChains[0]!.state).toBe('running')
    expect(domReconnecting.relayChains[0]!.nodes.map(n => `${n.name}:${n.state}`)).toEqual([
      '设计师:completed',
      '冷启员:running',
    ])

    // Release `session/load` -> B finishes its turn and transitions cleanly to `completed`.
    writeFileSync(loadGo, 'go')
    await waitUntil(() => pool.getGroupDomain(group.id).relayChains.some(c => c.state === 'completed'), 10_000)
    const domDone = pool.getGroupDomain(group.id)
    expect(domDone.relayChains).toHaveLength(1)
    expect(domDone.relayChains[0]!.state).toBe('completed')
    expect(domDone.relayChains[0]!.nodes.map(n => `${n.name}:${n.state}`)).toEqual([
      '设计师:completed',
      '冷启员:completed',
    ])
  })
})
