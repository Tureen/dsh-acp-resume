// @vitest-environment jsdom
/**
 * D174 · Handoff Approval Policy (`auto-when-viewing`, 2.2.0):
 *
 * Covers all 13 required mutations end-to-end across `AcpSessionPool` + `MainContextBridge` +
 * `SharedDomainPanel` + `GroupSettingsModal` + `GroupRoomView`:
 * ① Configured A→B + viewing → auto-approved (`by: 'policy'`, `policyId`, `hops: 1`), zero amber badge,
 *    room stream trace + 「需要你知道」 `auto-handoff` (left-rail `attentionCount === 0`).
 * ② Switched away (`viewing: false`) → stays `pending` in 「待你拍板」.
 * ③ Typing (`viewing: true, composerHasDraft: true`) → deferred as `pending`.
 * ④ Clearing draft while still viewing → immediately auto-approved (`autoApprovedCount: 1`).
 * ⑤ 3rd hop (`A→B→C→D` with default `maxAutoHops: 2`) → hops 1 & 2 auto-approved, hop 3 (`hopCount: 2`) asks.
 * ⑥ High-risk context (`rm -rf`) → `riskFlag: true` → MUST ask even with active policy + viewing.
 * ⑦ Cycle (`A→B→A`) → `loop-detected` → MUST ask even when `hopCount < maxAutoHops`.
 * ⑧ Unconfigured pair (e.g. B→A when only A→B configured) → MUST ask.
 * ⑨ Auto-approve wake failure (both sync `target-busy` AND async `prompt` rejection) → falls back to `pending`
 *    + 「需要你知道」 surfaces `auto-handoff-failed`.
 * ⑩ UI (`SharedDomainPanel`): manual 「允许」 → inline upgrade prompt appears → click `[升级]` → persists policy.
 * ⑪ UI (`SharedDomainPanel`): 「需要你知道」 auto-handoff row → click `[关闭免批]` → removes policy.
 * ⑫ `maxAutoHops` boundaries `1` and `3` (host chain + `GroupSettingsModal` slider/add/delete).
 * ⑬ Presence heartbeat stale (>= 10s TTL) → treated as not viewing → stays `pending`; plus `GroupRoomView`
 *    presence 5s heartbeat, `blur`/`focus`, and draft-change reporting.
 *
 * @module dsh-acp-resume/tests/d174-handoff-approval-policy.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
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
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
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

import { AcpSessionPool, GROUP_PRESENCE_TTL_MS } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import type { GroupHandoffPolicy, GroupSystemNotice } from '../src/bot-group-store.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupAttentionNotice,
  PanelGroupHandoff,
  PanelGroupHandoffPolicy,
  PanelGroupRecord,
} from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { code?: number; message?: string }
  }
  if (json.error !== undefined) {
    return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  }
  return {
    isError: json.result?.isError === true,
    text: json.result?.content?.[0]?.text ?? '',
  }
}

async function flushAsync(ms = 40): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly Record<string, unknown>[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()

  const bridge = new MainContextBridge({
    readSessionEvents: async () => [],
  })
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
        prompt: async (input: string | readonly Record<string, unknown>[]) => {
          const blocks = typeof input === 'string' ? [{ type: 'text', text: input }] : input
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const r = await onPrompt(sid, blocks)
          return {
            output: r.output ? [{ type: 'text', text: r.output }] : [],
            stopReason: r.stopReason,
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge, wakesBySession }
}

function makeDomainSource(
  handoffs: readonly PanelGroupHandoff[],
  attentionNotices?: readonly PanelGroupAttentionNotice[],
): GroupDomainSourceFace {
  const snap: GroupDomainSnapshot = {
    status: 'ready',
    tasksRevision: 1,
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs,
    ...(attentionNotices === undefined ? {} : { attentionNotices }),
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
  }
}

describe('D174 · Handoff Approval Policy (2.2.0)', () => {
  it('Mutations ①②③④⑧: viewing auto-approves with trace; not viewing stays pending; typing defers & clearing draft auto-approves; unconfigured pair asks', async () => {
    const dir = makeTempDir('d174-m12348-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let mode: 'a-to-b' | 'b-to-a' = 'a-to-b'
    let callCounter = 0

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1' && mode === 'a-to-b') {
        callCounter += 1
        const r = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          summary: `实现模块 #${callCounter}`,
          context: `方案 #${callCounter} 已定稿，请按接口实现。`,
        })
        expect(r.isError).toBe(false)
        return { output: `方案 #${callCounter} 完成`, stopReason: 'completed' }
      }
      if (sid === 'rem-2' && mode === 'b-to-a') {
        const r = await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
          target: '架构师',
          summary: '请复核逆向变更',
          context: 'B→A 未配置自动策略，应询问用户。',
        })
        expect(r.isError).toBe(false)
        return { output: '等待复核', stopReason: 'completed' }
      }
      return { output: '收到并完成', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '架构师', purpose: '设计', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: '实现', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: '策略群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      const policy: GroupHandoffPolicy = {
        id: 'hp-a-b',
        fromBotId: botA.id,
        toBotId: botB.id,
        mode: 'auto-when-viewing',
        maxAutoHops: 2,
        enabled: true,
      }
      pool.updateGroup(group.id, { handoffPolicies: [policy] })

      grantA = await bridge.issueGroup(chatA)
      grantB = await bridge.issueGroup(chatB)

      // Mutation ①: viewing + empty draft → auto-approved immediately on settle!
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@架构师 出一版方案')
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBe(1)
      const proj1 = pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!)
      expect(proj1.decisionCount).toBe(0)
      // Informational auto-handoff must NOT flash left-rail error dot!
      expect(proj1.attentionCount ?? 0).toBe(0)
      const entries1 = pool.readGroupPosts(group.id)
      const sysTrace1 = entries1.find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      expect(sysTrace1).toBeDefined()
      expect(sysTrace1!.summary).toContain('已按策略自动交接')
      expect(sysTrace1!.summary).toContain('第 1/2 跳')
      expect(sysTrace1!.handoff?.by).toBe('policy')
      expect(sysTrace1!.handoff?.policyId).toBe('hp-a-b')
      expect(sysTrace1!.handoff?.hops).toBe(1)
      const domain1 = pool.getGroupDomain(group.id)
      expect(domain1.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      expect(domain1.handoffs[0]!.approvalMode).toBe('auto-policy')
      expect(domain1.handoffs[0]!.resolvedBy).toBe('policy')
      const autoNotice1 = domain1.attentionNotices.find(n => n.kind === 'auto-handoff')
      expect(autoNotice1).toBeDefined()
      expect(autoNotice1!.policyId).toBe('hp-a-b')

      // Mutation ②: switched away (`viewing: false`) → stays `pending`!
      pool.reportGroupPresence(group.id, { viewing: false, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@架构师 再出第二版')
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBe(1)
      expect(pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!).decisionCount).toBe(1)
      const pending2 = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pending2).toHaveLength(1)
      // Clean up pending2 by ignoring so next assertions stay isolated
      pool.ignoreGroupHandoff(group.id, pending2[0]!.handoffId)

      // Mutation ③ & ④: typing (`composerHasDraft: true`) defers as `pending`; clearing draft immediately auto-approves!
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 第三版方案')
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBe(1)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)

      const cleared = pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      expect(cleared.autoApprovedCount).toBe(1)
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBe(2)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      const aggregatedNotice = pool.getGroupDomain(group.id).attentionNotices.find(n => n.kind === 'auto-handoff')
      expect(aggregatedNotice?.count).toBe(2)

      // Mutation ⑧: unconfigured reverse pair B→A MUST ask even while viewing!
      mode = 'b-to-a'
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@构建师 发起反向交接')
      await flushAsync(80)

      expect(wakesBySession.get('rem-1')).toBe(3) // no extra wake for A
      const pendingRev = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingRev).toHaveLength(1)
      expect(pendingRev[0]!.targetChatId).toBe(chatA)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutations ⑤⑥⑦⑫: 3rd hop blocked at maxAutoHops=2; high-risk rm -rf blocked; A→B→A cycle blocked; maxAutoHops=1 & 3 boundaries', async () => {
    const dir = makeTempDir('d174-m56712-')
    const grants = new Map<string, { url: string; token: string }>()
    let scenario: 'chain-4' | 'risk' | 'cycle' = 'chain-4'

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (scenario === 'chain-4') {
        if (sid === 'rem-1') {
          await mcpCall(grants.get('A')!.url, grants.get('A')!.token, 'propose_handoff', {
            target: 'BotB',
            summary: '第1跳 A→B',
            context: 'A 交接给 B',
          })
          return { output: 'A 完成', stopReason: 'completed' }
        }
        if (sid === 'rem-2') {
          await mcpCall(grants.get('B')!.url, grants.get('B')!.token, 'propose_handoff', {
            target: 'BotC',
            summary: '第2跳 B→C',
            context: 'B 交接给 C',
          })
          return { output: 'B 完成', stopReason: 'completed' }
        }
        if (sid === 'rem-3') {
          await mcpCall(grants.get('C')!.url, grants.get('C')!.token, 'propose_handoff', {
            target: 'BotD',
            summary: '第3跳 C→D',
            context: 'C 交接给 D',
          })
          return { output: 'C 完成', stopReason: 'completed' }
        }
        if (sid === 'rem-4') {
          await mcpCall(grants.get('D')!.url, grants.get('D')!.token, 'propose_handoff', {
            target: 'BotE',
            summary: '第4跳 D→E',
            context: 'D 交接给 E',
          })
          return { output: 'D 完成', stopReason: 'completed' }
        }
      } else if (scenario === 'risk') {
        if (sid === 'rem-1') {
          await mcpCall(grants.get('A')!.url, grants.get('A')!.token, 'propose_handoff', {
            target: 'BotB',
            summary: '清理构建目录',
            context: '请直接执行 rm -rf /var/app/dist 再重启',
          })
          return { output: '已提交清理建议', stopReason: 'completed' }
        }
      } else if (scenario === 'cycle') {
        if (sid === 'rem-1') {
          await mcpCall(grants.get('A')!.url, grants.get('A')!.token, 'propose_handoff', {
            target: 'BotB',
            summary: 'A→B 初审',
            context: '请 B 检查',
          })
          return { output: 'A 完成初审', stopReason: 'completed' }
        }
        if (sid === 'rem-2') {
          await mcpCall(grants.get('B')!.url, grants.get('B')!.token, 'propose_handoff', {
            target: 'BotA',
            summary: 'B→A 退回',
            context: '形成环路 A→B→A',
          })
          return { output: 'B 退回给 A', stopReason: 'completed' }
        }
      }
      return { output: '完成', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const botD = pool.createBot({ name: 'BotD', defaultCwd: dir })
      const botE = pool.createBot({ name: 'BotE', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const chatC = (await pool.startBotChat(botC.id)).chatId
      const chatD = (await pool.startBotChat(botD.id)).chatId
      const chatE = (await pool.startBotChat(botE.id)).chatId

      const group = pool.createGroup({
        name: '链式测试群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }, { chatId: chatD }, { chatId: chatE }],
      })

      const setPolicies = (maxAutoHops: number) => {
        pool.updateGroup(group.id, {
          handoffPolicies: [
            { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops, enabled: true },
            { id: 'p-bc', fromBotId: botB.id, toBotId: botC.id, mode: 'auto-when-viewing', maxAutoHops, enabled: true },
            { id: 'p-cd', fromBotId: botC.id, toBotId: botD.id, mode: 'auto-when-viewing', maxAutoHops, enabled: true },
            { id: 'p-de', fromBotId: botD.id, toBotId: botE.id, mode: 'auto-when-viewing', maxAutoHops, enabled: true },
            { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', maxAutoHops, enabled: true },
          ],
        })
      }

      grants.set('A', await bridge.issueGroup(chatA))
      grants.set('B', await bridge.issueGroup(chatB))
      grants.set('C', await bridge.issueGroup(chatC))
      grants.set('D', await bridge.issueGroup(chatD))
      grants.set('E', await bridge.issueGroup(chatE))

      // Mutation ⑤: maxAutoHops = 2 → A→B (hop 1) & B→C (hop 2) auto-approved; C→D (hop 3, hopCount=2) MUST ask!
      scenario = 'chain-4'
      setPolicies(2)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 开始链式协作')
      await flushAsync(140)

      expect(wakesBySession.get('rem-2')).toBe(1) // B woken
      expect(wakesBySession.get('rem-3')).toBe(1) // C woken
      expect(wakesBySession.get('rem-4')).toBeUndefined() // D NOT woken!
      const pendingHop3 = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingHop3).toHaveLength(1)
      expect(pendingHop3[0]!.targetChatId).toBe(chatD)
      expect(pendingHop3[0]!.hopCount).toBe(2)
      pool.ignoreGroupHandoff(group.id, pendingHop3[0]!.handoffId)

      // Mutation ⑫a: maxAutoHops = 1 → ONLY hop 1 (A→B) auto-approved; hop 2 (B→C) asks!
      setPolicies(1)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 测 1 跳上限')
      await flushAsync(140)

      expect(wakesBySession.get('rem-2')).toBe(2) // B woken
      expect(wakesBySession.get('rem-3')).toBe(1) // C NOT woken again!
      const pendingHop2 = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingHop2).toHaveLength(1)
      expect(pendingHop2[0]!.targetChatId).toBe(chatC)
      expect(pendingHop2[0]!.hopCount).toBe(1)
      pool.ignoreGroupHandoff(group.id, pendingHop2[0]!.handoffId)

      // Mutation ⑫b: maxAutoHops = 3 → hops 1, 2, 3 (A→B→C→D) auto-approved; hop 4 (D→E) asks!
      setPolicies(3)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 测 3 跳上限')
      await flushAsync(180)

      expect(wakesBySession.get('rem-2')).toBe(3)
      expect(wakesBySession.get('rem-3')).toBe(2)
      expect(wakesBySession.get('rem-4')).toBe(1) // D woken!
      expect(wakesBySession.get('rem-5')).toBeUndefined() // E NOT woken!
      const pendingHop4 = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingHop4).toHaveLength(1)
      expect(pendingHop4[0]!.targetChatId).toBe(chatE)
      expect(pendingHop4[0]!.hopCount).toBe(3)
      pool.ignoreGroupHandoff(group.id, pendingHop4[0]!.handoffId)

      // Mutation ⑥: High-risk context (`rm -rf`) → MUST ask (`riskFlag: true`) even with policy + viewing!
      scenario = 'risk'
      setPolicies(2)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 触发高危交接')
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBe(3) // B NOT woken!
      const pendingRisk = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingRisk).toHaveLength(1)
      expect(pendingRisk[0]!.riskFlag).toBe(true)
      pool.ignoreGroupHandoff(group.id, pendingRisk[0]!.handoffId)

      // Mutation ⑦: Cycle A→B→A → A→B auto-approved (hop 1), B→A blocked by cycle detection even though hopCount=1 < maxAutoHops(3)!
      scenario = 'cycle'
      setPolicies(3)
      const aWakesBeforeCycle = wakesBySession.get('rem-1') ?? 0
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 触发环路测试')
      await flushAsync(140)

      expect(wakesBySession.get('rem-2')).toBe(4) // B woken once
      expect(wakesBySession.get('rem-1')).toBe(aWakesBeforeCycle + 1) // A NOT woken a second time!
      const pendingCycle = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingCycle).toHaveLength(1)
      expect(pendingCycle[0]!.targetChatId).toBe(chatA)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutations ⑨ & ⑬: auto-approve wake failure (sync target-busy & async reject) falls back to pending + attention notice; stale heartbeat >= 10s treated as not viewing', async () => {
    const dir = makeTempDir('d174-m913-')
    let grantA: { url: string; token: string } | undefined
    let failBAsync = false
    let holdB: (() => void) | undefined

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '执行者',
          summary: '交给执行者处理',
          context: '自动交接测试上下文',
        })
        return { output: 'A 已提案', stopReason: 'completed' }
      }
      if (sid === 'rem-2') {
        if (failBAsync) {
          throw new Error('simulated remote wake disconnect')
        }
        if (holdB !== undefined) {
          await new Promise<void>(resolve => {
            const prev = holdB
            holdB = () => {
              prev?.()
              resolve()
            }
          })
        }
        return { output: 'B 完成', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '策划', defaultCwd: dir })
      const botB = pool.createBot({ name: '执行者', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: '失败与过期群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [{
          id: 'hp-ab',
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'auto-when-viewing',
          maxAutoHops: 2,
          enabled: true,
        }],
      })
      grantA = await bridge.issueGroup(chatA)

      // Mutation ⑬: presence heartbeat older than GROUP_PRESENCE_TTL_MS (10s) → treated as NOT viewing → stays `pending`!
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false }, Date.now() - GROUP_PRESENCE_TTL_MS - 1_000)
      await pool.postToGroupRoom(group.id, '@策划 心跳过期测试')
      await flushAsync(80)

      expect(wakesBySession.get('rem-2')).toBeUndefined()
      const stalePending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(stalePending).toHaveLength(1)
      pool.ignoreGroupHandoff(group.id, stalePending[0]!.handoffId)

      // Mutation ⑨a: Sync failure (target B is currently busy) → stays `pending` + `auto-handoff-failed` notice!
      holdB = () => {}
      await pool.postToGroupRoom(group.id, '@执行者 先占住会话')
      await flushAsync(20)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@策划 趁执行者忙碌发起交接')
      await flushAsync(80)

      const busyDomain = pool.getGroupDomain(group.id)
      const busyPending = busyDomain.handoffs.filter(h => h.state === 'pending')
      expect(busyPending).toHaveLength(1)
      expect(busyDomain.attentionNotices.some(n => n.kind === 'auto-handoff-failed')).toBe(true)
      pool.ignoreGroupHandoff(group.id, busyPending[0]!.handoffId)
      // Release B
      const releaseB = holdB
      holdB = undefined
      releaseB?.()
      await flushAsync(60)

      // Mutation ⑨b: Async wake rejection → rolls handoff back to `pending` + `auto-handoff-failed` notice!
      failBAsync = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@策划 触发异步唤醒失败')
      await flushAsync(100)

      const failDomain = pool.getGroupDomain(group.id)
      const rolledBack = failDomain.handoffs.filter(h => h.state === 'pending')
      expect(rolledBack).toHaveLength(1)
      expect(rolledBack[0]!.approvalMode).toBe('manual')
      expect(failDomain.attentionNotices.some(
        n => n.kind === 'auto-handoff-failed' && n.handoffId === rolledBack[0]!.handoffId,
      )).toBe(true)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutations ⑩⑪⑫(UI): manual allow shows inline upgrade prompt & persists policy; one-click disable removes policy; GroupSettingsModal manages pairs & maxAutoHops 1..3', async () => {
    const onApprovePendingHandoff = vi.fn(async () => {})
    const onUpdateGroupPolicies = vi.fn(async (_policies: readonly PanelGroupHandoffPolicy[]) => {})
    const memberBotIdByChatId = new Map<string, string>([
      ['chat-a', 'bot-a'],
      ['chat-b', 'bot-b'],
    ])
    const pendingHandoff: PanelGroupHandoff = {
      handoffId: 'ho-1',
      state: 'pending',
      fromChatId: 'chat-a',
      fromName: '架构师',
      targetChatId: 'chat-b',
      targetName: '构建师',
      intent: '实现新模块',
      summary: '实现新模块',
      context: '设计稿已定',
      origin: 'tool',
      approvalMode: 'manual',
      hopCount: 0,
      createdAt: 1_000,
      updatedAt: 1_000,
    }

    // Mutation ⑩: Click 「允许」 → `[data-handoff-upgrade-prompt]` appears → click `[升级]` → persists policy!
    const domain10 = makeDomainSource([pendingHandoff])
    const view10 = render(
      <SharedDomainPanel
        domain={domain10}
        wide
        handoffMembers={[
          { chatId: 'chat-a', name: '架构师', busy: false },
          { chatId: 'chat-b', name: '构建师', busy: false },
        ]}
        groupPolicies={[]}
        memberBotIdByChatId={memberBotIdByChatId}
        onApprovePendingHandoff={onApprovePendingHandoff}
        onUpdateGroupPolicies={onUpdateGroupPolicies}
        t={t}
      />,
    )
    // D101-B invariant: ZERO form controls in SharedDomainPanel!
    expect(view10.container.querySelectorAll('input, select, textarea, form')).toHaveLength(0)

    const approveBtn = view10.container.querySelector<HTMLButtonElement>('[data-decision-approve="ho-1"]')!
    fireEvent.click(approveBtn)
    await waitFor(() => {
      expect(view10.container.querySelector('[data-handoff-upgrade-prompt]')).not.toBeNull()
    })
    expect(view10.container.querySelector('[data-handoff-upgrade-prompt]')!.textContent).toContain('以后 架构师 → 构建师 在场自动')

    const confirmUpgradeBtn = view10.container.querySelector<HTMLButtonElement>('[data-handoff-upgrade-confirm]')!
    fireEvent.click(confirmUpgradeBtn)
    await waitFor(() => {
      expect(onUpdateGroupPolicies).toHaveBeenCalledTimes(1)
    })
    expect(onUpdateGroupPolicies.mock.calls[0]![0]).toEqual([
      {
        id: 'hp-bot-a-bot-b',
        fromBotId: 'bot-a',
        toBotId: 'bot-b',
        mode: 'auto-when-viewing',
        maxAutoHops: 2,
        enabled: true,
      },
    ])
    view10.unmount()

    // Mutation ⑪: 「需要你知道」 auto-handoff row → click `[关闭免批]` → removes policy!
    const onDisablePolicies = vi.fn(async (_policies: readonly PanelGroupHandoffPolicy[]) => {})
    const activePolicy: PanelGroupHandoffPolicy = {
      id: 'hp-bot-a-bot-b',
      fromBotId: 'bot-a',
      toBotId: 'bot-b',
      mode: 'auto-when-viewing',
      maxAutoHops: 2,
      enabled: true,
    }
    const domain11 = makeDomainSource([], [{
      id: 'auto-handoff:hp-bot-a-bot-b',
      kind: 'auto-handoff',
      at: 2_000,
      chatId: 'chat-b',
      authorName: '架构师 → 构建师',
      summary: '实现新模块',
      postSeq: 12,
      policyId: 'hp-bot-a-bot-b',
      fromBotId: 'bot-a',
      toBotId: 'bot-b',
      count: 1,
    }])
    const view11 = render(
      <SharedDomainPanel
        domain={domain11}
        wide
        groupPolicies={[activePolicy]}
        memberBotIdByChatId={memberBotIdByChatId}
        onUpdateGroupPolicies={onDisablePolicies}
        t={t}
      />,
    )
    expect(view11.container.querySelectorAll('input, select, textarea, form')).toHaveLength(0)
    const disableBtn = view11.container.querySelector<HTMLButtonElement>('[data-attention-disable-policy="hp-bot-a-bot-b"]')!
    expect(disableBtn).not.toBeNull()
    expect(disableBtn.textContent).toBe('关闭免批')
    fireEvent.click(disableBtn)
    await waitFor(() => {
      expect(onDisablePolicies).toHaveBeenCalledTimes(1)
    })
    expect(onDisablePolicies.mock.calls[0]![0]).toEqual([])
    view11.unmount()

    // Mutation ⑫ (UI): GroupSettingsModal policy section adds pair with maxAutoHops=3 & deletes pair!
    const onUpdateGroup = vi.fn(async () => {})
    const groupRecord: PanelGroupRecord = {
      id: 'grp-ui',
      name: '策略配置群',
      defaultCwd: '/tmp',
      hostChatId: 'chat-a',
      revision: 1,
      members: [{ chatId: 'chat-a', joinedAt: 1 }, { chatId: 'chat-b', joinedAt: 2 }],
      handoffPolicies: [],
      createdAt: 1,
      updatedAt: 1,
    }
    const modalView = render(
      <GroupSettingsModal
        open
        group={groupRecord}
        memberChats={[
          { chatId: 'chat-a', botId: 'bot-a', name: '架构师', cwd: '/tmp', active: true },
          { chatId: 'chat-b', botId: 'bot-b', name: '构建师', cwd: '/tmp', active: true },
        ]}
        candidates={[]}
        onUpdate={onUpdateGroup}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const hopsSlider = modalView.container.querySelector<HTMLInputElement>('[data-group-policy-max-hops]')!
    expect(hopsSlider.min).toBe('1')
    expect(hopsSlider.max).toBe('3')
    fireEvent.change(hopsSlider, { target: { value: '3' } })
    const addBtn = modalView.container.querySelector<HTMLButtonElement>('[data-group-policy-add]')!
    fireEvent.click(addBtn)
    expect(modalView.container.querySelectorAll('[data-group-policy-row]')).toHaveLength(1)
    expect(modalView.container.querySelector('[data-group-policy-row]')!.textContent).toContain('最多 3 跳')
    const saveBtn = Array.from(modalView.container.querySelectorAll('button')).find(b => b.textContent === zh.workbenchGroupSave)!
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(onUpdateGroup).toHaveBeenCalledTimes(1)
    })
    expect(onUpdateGroup.mock.calls[0]![1]).toMatchObject({
      handoffPolicies: [
        expect.objectContaining({
          fromBotId: 'bot-a',
          toBotId: 'bot-b',
          mode: 'auto-when-viewing',
          maxAutoHops: 3,
          enabled: true,
        }),
      ],
    })
    // Also verify deleting a policy row removes it cleanly
    const delBtn = modalView.container.querySelector<HTMLButtonElement>('[data-group-policy-delete]')!
    fireEvent.click(delBtn)
    expect(modalView.container.querySelectorAll('[data-group-policy-row]')).toHaveLength(0)
    modalView.unmount()
  })

  it('Mutation ⑬(UI): GroupRoomView reports viewing + composerHasDraft on mount, draft change, 5s heartbeat, blur, and unmount', async () => {
    vi.useFakeTimers()
    const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const reportPresence = vi.fn(async () => ({ autoApprovedCount: 0 }))
    const group: PanelGroupRecord = {
      id: 'grp-pres',
      name: '在场群',
      defaultCwd: '/tmp',
      hostChatId: 'chat-a',
      revision: 1,
      members: [{ chatId: 'chat-a', joinedAt: 1 }],
      createdAt: 1,
      updatedAt: 1,
    }
    const bot: PanelBotProfile = {
      id: 'bot-a',
      name: '架构师',
      purpose: '设计',
      createdAt: 1,
      updatedAt: 1,
    }
    const chat: PanelChat = {
      chatId: 'chat-a',
      botId: 'bot-a',
      groupId: 'grp-pres',
      backend: 'kiro',
      cwd: '/tmp',
      active: true,
      direct: true,
      createdAt: 1,
      lastUsedAt: 1,
    }
    const roomSnap: GroupRoomSnapshot = {
      status: 'ready',
      groupId: 'grp-pres',
      entries: [],
      lastSeq: 0,
      fetchedAt: 1_000,
    }
    const roomSource: GroupRoomSourceFace = {
      subscribe: () => () => {},
      getSnapshot: () => roomSnap,
      refresh: async () => {},
      domain: makeDomainSource([]),
    }
    const detailSnap: DetailSnapshot = { status: 'ready', turns: [], total: 0, fetchedAt: 1_000 }
    const detailSource: DetailSource = {
      subscribe: () => () => {},
      getSnapshot: () => detailSnap,
      refresh: async () => {},
      loadMore: async () => {},
      readTurn: async () => null,
    }

    const view = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onReportPresence={reportPresence}
        t={t}
      />,
    )

    // Initial mount reports viewing=true, composerHasDraft=false
    expect(reportPresence).toHaveBeenCalledWith('grp-pres', { viewing: true, composerHasDraft: false })

    // 5s heartbeat fires
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(reportPresence).toHaveBeenCalledTimes(2)
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: true, composerHasDraft: false })

    // Typing updates composerHasDraft=true without sending viewing=false
    const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!
    fireEvent.change(textarea, { target: { value: '我在打字' } })
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: true, composerHasDraft: true })

    // Clearing draft reports composerHasDraft=false immediately
    fireEvent.change(textarea, { target: { value: '' } })
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: true, composerHasDraft: false })

    // Window blur switches viewing=false
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: false, composerHasDraft: false })

    // Window focus restores viewing=true
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: true, composerHasDraft: false })

    // Unmount clears viewing=false
    view.unmount()
    expect(reportPresence).toHaveBeenLastCalledWith('grp-pres', { viewing: false, composerHasDraft: false })
    focusSpy.mockRestore()
  })
})
