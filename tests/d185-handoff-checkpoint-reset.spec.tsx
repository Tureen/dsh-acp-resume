// @vitest-environment jsdom
/**
 * D185 · Human Checkpoint Reset for Auto-Handoff Hops & Cycle Window (2.3.3):
 *
 * ① Ping-pong iteration (`A ↔ B`, with `taskId`):
 *    - `A → B` auto #1 (`第 1/2 跳`) → `B → A` stops (`loop-detected`).
 *    - Human clicks Allow (`by: 'user'`) → `A` wakes with full historical `handoffChain` context,
 *      `by: 'user'` omits `hops`, and checkpoint resets `autoHops = 0`, `visited = { A }`.
 *    - `A → B` resumes AUTO #1 (`第 1/2 跳`, NOT `loop-detected` / NOT `max-hops`).
 *    - Subsequent `B → A` stops AGAIN (`loop-detected`) — zero unsupervised ping-pong!
 * ② Long linear chain (`A → B → C → D → E → F → G`, `maxAutoHops: 2`):
 *    - Stops at `C → D` (`max-hops`, `hopCount: 2`).
 *    - Human clicks Allow on `C → D` → `D → E` auto 1/2 → `E → F` auto 2/2 → `F → G` stops (`max-hops`)!
 *    - Full `handoffChain` context across the human checkpoint is preserved on `F`'s wake.
 * ③ Concurrent tasks isolation (`T-1` vs `T-2`):
 *    - Manually approving `T-2` (`C → D`) does NOT reset `T-1`'s task cycle window (`B → A` on `T-1` still hits `loop-detected`).
 * ④ Backward compatibility with legacy 2.2/2.3 logs (`by: 'user'` carrying legacy `hops: 3` & `handoffChain`)
 *    + busy-target queued handoff delivery after checkpoint (`hops: 1`).
 * ⑤ `retryGroupReply` on a failed policy hop-2 reply does NOT reset `autoHops` to 0
 *    + UI copy renders updated checkpoint-aware wording (`最多连续自动` / `允许` / `连续第 3 跳，上限 2`).
 *
 * @module dsh-acp-resume/tests/d185-handoff-checkpoint-reset.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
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
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { GroupRoomLog, type GroupSystemNotice } from '../src/bot-group-store.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { en, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { GroupDomainSnapshot, GroupDomainSourceFace, PanelGroupHandoff } from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

const tZh: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const tEn: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = en[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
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
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { code?: number; message?: string }
  }
  if (json.error !== undefined) {
    return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

function blocksToText(blocks: readonly AcpContentBlock[]): string {
  return blocks
    .map(b => {
      if (b.type === 'text') return b.text
      if (b.type === 'resource' && 'text' in b.resource && typeof b.resource.text === 'string') return b.resource.text
      return ''
    })
    .join('\n')
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly AcpContentBlock[],
    signal: AbortSignal,
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()
  const capturedBlocksBySession = new Map<string, AcpContentBlock[][]>()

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
      let cancelActive: (() => void) | undefined
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly AcpContentBlock[], signal: AbortSignal) => {
          const blocks: AcpContentBlock[] = typeof input === 'string'
            ? [{ type: 'text', text: input }]
            : [...input]
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const prev = capturedBlocksBySession.get(sid) ?? []
          prev.push(blocks)
          capturedBlocksBySession.set(sid, prev)
          const ac = new AbortController()
          const onOuterAbort = () => { ac.abort() }
          if (signal.aborted) ac.abort()
          else signal.addEventListener('abort', onOuterAbort, { once: true })
          cancelActive = () => { ac.abort() }
          try {
            const r = await onPrompt(sid, blocks, ac.signal)
            return {
              output: r.output ? [{ type: 'text', text: r.output }] : [],
              stopReason: r.stopReason,
            }
          } finally {
            signal.removeEventListener('abort', onOuterAbort)
            cancelActive = undefined
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => { cancelActive?.() },
        notifyCancel: () => { cancelActive?.() },
        dispose: async () => { cancelActive?.() },
      }
    },
  )
  return { pool, bridge, wakesBySession, capturedBlocksBySession }
}

async function flushAsync(ms = 60): Promise<void> {
  await new Promise(r => setTimeout(r, ms))
}

describe('D185 · Human Checkpoint Reset for Auto-Handoff Hops & Cycle Window', () => {
  it('① Ping-pong iteration (A ↔ B with taskId): auto 1/2 → loop stops → human Allow resets → A → B auto 1/2 again → B → A still stops (loop) & full handoffChain context kept', async () => {
    const dir = makeTempDir('d185-pingpong-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let aRound = 0
    let bRound = 0
    let taskId = ''

    const { pool, bridge, capturedBlocksBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        aRound += 1
        if (aRound === 1) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            summary: '请审初版设计',
            context: 'A 已完成初版设计',
            taskId,
          })).isError).toBe(false)
          return { output: 'A 初版设计完成，交 B 评审', stopReason: 'completed' }
        }
        if (aRound === 2) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            summary: '请复审修改版设计',
            context: 'A 已按 B 的意见修改完成',
            taskId,
          })).isError).toBe(false)
          return { output: 'A 已按意见修改，再次交 B 复审', stopReason: 'completed' }
        }
        return { output: 'A 完成', stopReason: 'completed' }
      }
      if (sid === sidB) {
        bRound += 1
        if (bRound === 1) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            summary: '第一轮评审退回修改',
            context: '发现边界问题，请 A 修改',
            taskId,
          })).isError).toBe(false)
          return { output: 'B 第一轮评审退回 A', stopReason: 'completed' }
        }
        if (bRound === 2) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            summary: '第二轮评审再次退回',
            context: '还有一处边界需再修',
            taskId,
          })).isError).toBe(false)
          return { output: 'B 第二轮评审再次退回 A', stopReason: 'completed' }
        }
        return { output: 'B 完成', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', purpose: '设计', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', purpose: '评审', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      const chatA = stA.chatId
      const chatB = stB.chatId
      const group = pool.createGroup({ name: 'D185 往返测试', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }, { chatId: chatB }] })
      pool.updateGroup(group.id, {
        maxAutoHops: 2,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(chatA)
      grantB = await bridge.issueGroup(chatB)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '设计方案评审', status: 'doing', assignee: chatA, notes: '初版方案' })).isError).toBe(false)
      taskId = pool.getGroupDomain(group.id).tasks[0]!.id

      // Round 1: User posts -> A→B auto #1 (1/2) -> B→A (unidirectional, no B→A rule) stops with `no-policy` (D187 L2)!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 开始方案迭代').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.fromChatId).toBe(chatB)
        expect(pending[0]!.targetChatId).toBe(chatA)
        expect(pending[0]!.autoReason).toBe('no-policy')
      }, { timeout: 3_000 })
      expect(aRound).toBe(1)
      expect(bRound).toBe(1)

      // Human clicks Allow on B→A (`by: 'user'` checkpoint)!
      const pendingBA1 = pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!
      await pool.approveGroupHandoff({
        groupId: group.id,
        targetChatId: chatA,
        handoffId: pendingBA1.handoffId,
      }).wake

      // A round 2 -> A→B AUTO-APPROVES (1/2!) -> B round 2 -> B→A #2 still stops with `no-policy`!
      await waitFor(() => {
        expect(aRound).toBe(2)
        expect(bRound).toBe(2)
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.summary).toBe('第二轮评审再次退回')
        expect(pending[0]!.autoReason).toBe('no-policy')
      }, { timeout: 3_000 })

      const entries = pool.readGroupPosts(group.id)
      const manualSys = entries.find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved' && e.handoff?.handoffId === pendingBA1.handoffId,
      )
      expect(manualSys?.handoff?.by).toBe('user')
      expect(manualSys?.handoff?.hops).toBeUndefined()

      const secondAutoSys = entries.find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved' && e.summary.includes('请复审修改版设计'),
      )
      expect(secondAutoSys?.handoff?.by).toBe('policy')
      expect(secondAutoSys?.handoff?.hops).toBe(1)
      expect(secondAutoSys?.summary).toContain('第 1/2 跳')

      // Full historical `handoffChain` context preserved across human checkpoint!
      expect(blocksToText(capturedBlocksBySession.get(sidA)![1]!)).toContain('Handoff chain: BotA -> BotB -> BotA')
      expect(blocksToText(capturedBlocksBySession.get(sidB)![1]!)).toContain('Handoff chain: BotA -> BotB -> BotA -> BotB')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('② Long linear chain (A→B→C→D→E→F→G, cap 2): stops at C→D → human Allow resets → D→E (1/2) & E→F (2/2) auto-approve → F→G stops at max-hops again', async () => {
    const dir = makeTempDir('d185-longchain-')
    const grantsBySid = new Map<string, { url: string; token: string }>()
    const nextTargetBySid = new Map<string, string>()

    const { pool, bridge, wakesBySession, capturedBlocksBySession } = makePoolWithBridge(dir, async (sid) => {
      const grant = grantsBySid.get(sid)
      const nextTarget = nextTargetBySid.get(sid)
      if (grant !== undefined && nextTarget !== undefined) {
        expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
          target: nextTarget,
          summary: `交接给 ${nextTarget}`,
          context: `${sid} 完成，交由 ${nextTarget} 继续`,
        })).isError).toBe(false)
      }
      return { output: `${sid} 完成`, stopReason: 'completed' }
    })

    try {
      const names = ['BotA', 'BotB', 'BotC', 'BotD', 'BotE', 'BotF', 'BotG'] as const
      const bots = names.map(name => pool.createBot({ name, purpose: name, defaultCwd: dir }))
      const started = []
      for (const b of bots) started.push(await pool.startBotChat(b.id))
      const chats = started.map(s => s.chatId)
      const sids = started.map(s => s.remoteSessionId)
      const group = pool.createGroup({
        name: 'D185 长链测试',
        defaultCwd: dir,
        hostChatId: chats[0]!,
        members: chats.map(chatId => ({ chatId })),
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 2,
        handoffPolicies: [
          { id: 'p-1', fromBotId: bots[0]!.id, toBotId: bots[1]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-2', fromBotId: bots[1]!.id, toBotId: bots[2]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-3', fromBotId: bots[2]!.id, toBotId: bots[3]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-4', fromBotId: bots[3]!.id, toBotId: bots[4]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-5', fromBotId: bots[4]!.id, toBotId: bots[5]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-6', fromBotId: bots[5]!.id, toBotId: bots[6]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      for (let i = 0; i < chats.length; i += 1) {
        grantsBySid.set(sids[i]!, await bridge.issueGroup(chats[i]!))
        if (i + 1 < names.length) nextTargetBySid.set(sids[i]!, names[i + 1]!)
      }

      // First segment: A→B (1/2) → B→C (2/2) → stops at C→D (max-hops, hopCount=2)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 启动七步链').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.targetChatId).toBe(chats[3])
        expect(pending[0]!.autoReason).toBe('max-hops')
        expect(pending[0]!.hopCount).toBe(2)
      }, { timeout: 3_000 })
      expect(wakesBySession.get(sids[3]!)).toBeUndefined()

      // Human manually approves C→D -> resets counter!
      // Next segment MUST auto-run D→E (1/2) and E→F (2/2), then stop at F→G (max-hops, hopCount=2)!
      const pendingCD = pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: chats[3]!, handoffId: pendingCD.handoffId }).wake

      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.targetChatId).toBe(chats[6])
        expect(pending[0]!.autoReason).toBe('max-hops')
        expect(pending[0]!.hopCount).toBe(2)
      }, { timeout: 4_000 })

      expect(wakesBySession.get(sids[4]!)).toBe(1)
      expect(wakesBySession.get(sids[5]!)).toBe(1)
      expect(wakesBySession.get(sids[6]!)).toBeUndefined()
      expect(blocksToText(capturedBlocksBySession.get(sids[5]!)![0]!)).toContain('Handoff chain: BotA -> BotB -> BotC -> BotD -> BotE -> BotF')

      const sysApproved = pool.readGroupPosts(group.id).filter(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      const deSys = sysApproved.find(e => e.summary.includes('交接给 BotE'))
      const efSys = sysApproved.find(e => e.summary.includes('交接给 BotF'))
      expect(deSys?.handoff?.hops).toBe(1)
      expect(deSys?.summary).toContain('第 1/2 跳')
      expect(efSys?.handoff?.hops).toBe(2)
      expect(efSys?.summary).toContain('第 2/2 跳')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('③ Concurrent tasks isolation: manually approving T-2 (D→E) NEVER resets T-1 cycle window (4th A→B on T-1 still blocked as loop-detected)', async () => {
    const dir = makeTempDir('d185-concurrent-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let grantD: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let sidD = ''
    let aRound = 0
    let releaseA4: (() => void) | undefined
    let t1Id = ''
    let t2Id = ''

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        aRound += 1
        if (aRound === 4) {
          await new Promise<void>(resolve => { releaseA4 = resolve })
        }
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: 'BotB',
          summary: `T1 A→B 第${aRound}次`,
          context: `T1 round ${aRound}`,
          taskId: t1Id,
        })).isError).toBe(false)
        return { output: `A 提交 T1 第${aRound}轮`, stopReason: 'completed' }
      }
      if (sid === sidB) {
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', { target: 'BotC', summary: 'T1 B→C', context: 'T1', taskId: t1Id })).isError).toBe(false)
        return { output: 'B 转交 T1 给 C', stopReason: 'completed' }
      }
      if (sid === sidC) {
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', { target: 'BotA', summary: 'T1 C→A', context: 'T1 返工退回', taskId: t1Id })).isError).toBe(false)
        return { output: 'C 退回 T1 给 A', stopReason: 'completed' }
      }
      if (sid === sidD) {
        expect((await mcpCall(grantD!.url, grantD!.token, 'propose_handoff', { target: 'BotE', summary: 'T2 D→E', context: 'T2', taskId: t2Id })).isError).toBe(false)
        return { output: 'D 提交 T2', stopReason: 'completed' }
      }
      return { output: `${sid} 完成`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const botD = pool.createBot({ name: 'BotD', defaultCwd: dir })
      const botE = pool.createBot({ name: 'BotE', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      const stD = await pool.startBotChat(botD.id)
      const stE = await pool.startBotChat(botE.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      sidD = stD.remoteSessionId
      const group = pool.createGroup({
        name: 'D185 并发任务',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [
          { chatId: stA.chatId },
          { chatId: stB.chatId },
          { chatId: stC.chatId },
          { chatId: stD.chatId },
          { chatId: stE.chatId },
        ],
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 0,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-bc', fromBotId: botB.id, toBotId: botC.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ca', fromBotId: botC.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)
      grantC = await bridge.issueGroup(stC.chatId)
      grantD = await bridge.issueGroup(stD.chatId)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '任务T1', status: 'doing', assignee: stA.chatId, notes: 'T1' })).isError).toBe(false)
      expect((await mcpCall(grantD.url, grantD.token, 'create_task', { title: '任务T2', status: 'doing', assignee: stD.chatId, notes: 'T2' })).isError).toBe(false)
      const tasks = pool.getGroupDomain(group.id).tasks
      t1Id = tasks.find(t => t.title === '任务T1')!.id
      t2Id = tasks.find(t => t.title === '任务T2')!.id

      // Single user post wakes both BotA (T-1: runs 3 rounds A→B→C→A and pauses before 4th A→B) and BotD (T-2: D→E)
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 做任务1；@BotD 做任务2').wakes)
      await waitFor(() => {
        expect(releaseA4).toBeDefined()
        expect(pool.getGroupDomain(group.id).handoffs.some(h => h.state === 'pending' && h.summary === 'T2 D→E')).toBe(true)
      }, { timeout: 4_000 })

      // Human manually approves T-2 (D→E)
      const pendingT2 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T2 D→E')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: stE.chatId, handoffId: pendingT2.handoffId }).wake

      // Release BotA on T-1 -> proposes 4th A→B on T-1 (even though p-ab is auto!) -> MUST STILL STOP as loop-detected!
      releaseA4!()
      await waitFor(() => {
        const pendingT1 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T1 A→B 第4次')
        expect(pendingT1).toBeDefined()
        expect(pendingT1!.state).toBe('pending')
        expect(pendingT1!.autoReason).toBe('loop-detected')
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('④ Legacy 2.2/2.3 log compat (`by: "user"` with legacy `hops: 3` & `handoffChain`) + queued busy-target delivery gets `hops: 1`', async () => {
    const dir = makeTempDir('d185-legacy-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let holdB: (() => void) | undefined

    const { pool, bridge } = makePoolWithBridge(dir, async (sid, blocks) => {
      const txt = blocksToText(blocks)
      if (sid === sidB && txt.includes('占线')) {
        await new Promise<void>(resolve => { holdB = resolve })
        return { output: 'B 占线完成', stopReason: 'completed' }
      }
      if (sid === sidA && txt.includes('旧日志后继续')) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: 'BotB',
          summary: '旧日志兼容后交给 B',
          context: '从旧手动批准轮继续',
        })).isError).toBe(false)
        return { output: 'A 发起交接给 B', stopReason: 'completed' }
      }
      return { output: `${sid} 完成`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      const chatA = stA.chatId
      const chatB = stB.chatId
      const group = pool.createGroup({ name: 'D185 兼容测试', defaultCwd: dir, hostChatId: chatA, members: [{ chatId: chatA }, { chatId: chatB }] })
      // Intentionally omit group-level `maxAutoHops` to verify legacy group upgrades to default 3 hops (M1)
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(chatA)

      // Seed legacy 2.3.x `by: 'user'` handoff-approved entry WITH legacy `hops: 3` & `handoffChain: [chatA, chatB, chatA]`
      const roomLog = new GroupRoomLog(dir)
      const legacyManualEntry = roomLog.append(group.id, {
        kind: 'system',
        at: Date.now() - 5_000,
        event: 'handoff-approved',
        chatId: chatA,
        authorName: 'BotA',
        summary: '→ 已交接给 BotA：旧版人工审批',
        handoff: {
          handoffId: 'ho-legacy-user',
          fromChatId: chatB,
          fromName: 'BotB',
          targetChatId: chatA,
          approvedAt: Date.now() - 5_000,
          by: 'user',
          hops: 3,
        },
        handoffChain: [chatA, chatB, chatA],
      })
      const legacyReply = roomLog.append(group.id, {
        kind: 'reply',
        at: Date.now() - 4_000,
        inReplyToSeq: legacyManualEntry.seq,
        chatId: chatA,
        authorName: 'BotA',
        turnSeq: 1,
        stopReason: 'completed',
        output: 'A 在旧手动批准后完成修改',
        handoff: {
          handoffId: 'ho-legacy-user',
          fromChatId: chatB,
          fromName: 'BotB',
          targetChatId: chatA,
          approvedAt: Date.now() - 5_000,
          by: 'user',
          hops: 3,
        },
        handoffChain: [chatA, chatB, chatA],
      })
      const ctx = (pool as unknown as {
        computeTurnHandoffChainContext: (g: string, c: string, t?: string, r?: unknown) => { hopCount: number; visitedChatIds: ReadonlySet<string> }
      }).computeTurnHandoffChainContext(group.id, chatA, undefined, legacyReply)
      expect(ctx.hopCount).toBe(0)
      expect(ctx.visitedChatIds.has(chatB)).toBe(false)
      expect(ctx.visitedChatIds.has(chatA)).toBe(true)

      // Busy-target queued delivery after human checkpoint records `hops: 1` (`第 1/2 跳`)
      const bBusy = pool.postToGroupRoom(group.id, '@BotB 占线')
      await waitFor(() => { expect(holdB).toBeDefined() }, { timeout: 2_000 })
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 旧日志后继续').wakes)
      await waitFor(() => {
        expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends).toHaveLength(1)
      }, { timeout: 2_000 })

      holdB!()
      await Promise.all(bBusy.wakes)
      await waitFor(() => {
        const sys = pool.readGroupPosts(group.id).find(
          (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved' && e.summary.includes('旧日志兼容后交给 B'),
        )
        expect(sys).toBeDefined()
        expect(sys!.handoff?.by).toBe('policy')
        expect(sys!.handoff?.hops).toBe(1)
        expect(sys!.handoff?.maxAutoHops).toBe(0)
        expect(sys!.summary).toContain('第 1 跳')
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑤ retryGroupReply on a failed policy hop-2 reply does NOT reset autoHops + updated zh/en checkpoint copy', async () => {
    const dir = makeTempDir('d185-retry-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let cAttempt = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', { target: 'BotB', summary: 'A→B', context: '1' })).isError).toBe(false)
        return { output: 'A 完成', stopReason: 'completed' }
      }
      if (sid === sidB) {
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', { target: 'BotC', summary: 'B→C', context: '2' })).isError).toBe(false)
        return { output: 'B 完成', stopReason: 'completed' }
      }
      if (sid === sidC) {
        cAttempt += 1
        if (cAttempt === 1) return { output: '临时失败', stopReason: 'error' }
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', { target: 'BotD', summary: 'C→D 重试后', context: '3' })).isError).toBe(false)
        return { output: 'C 重试成功并提议 D', stopReason: 'completed' }
      }
      return { output: 'D 完成', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const botD = pool.createBot({ name: 'BotD', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      const stD = await pool.startBotChat(botD.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D185 重试守卫',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }, { chatId: stD.chatId }],
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 2,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-bc', fromBotId: botB.id, toBotId: botC.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-cd', fromBotId: botC.id, toBotId: botD.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)
      grantC = await bridge.issueGroup(stC.chatId)

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 触发重试测试').wakes)
      let failedCReplySeq = 0
      await waitFor(() => {
        const failed = pool.readGroupPosts(group.id).find(e => e.kind === 'reply' && e.chatId === stC.chatId && e.stopReason === 'error')
        expect(failed).toBeDefined()
        failedCReplySeq = failed!.seq
      }, { timeout: 3_000 })

      // Error turn disposes connection & revokes old MCP token (D100); issue fresh token as real reconnect does.
      grantC = await bridge.issueGroup(stC.chatId)
      // Retry C's failed hop-2 reply -> MUST NOT reset autoHops -> C→D MUST still stop at max-hops!
      await pool.retryGroupReply(group.id, stC.chatId, failedCReplySeq).wake
      await flushAsync(80)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'C→D 重试后')
        expect(pending).toBeDefined()
        expect(pending!.state).toBe('pending')
        expect(pending!.autoReason).toBe('max-hops')
        expect(pending!.hopCount).toBe(2)
      }, { timeout: 3_000 })

      // UI copy assertions (zh & en)
      expect(tZh('groupPolicyMaxHopsLabel', { count: 2 })).toBe('本群最多连续自动：2 跳')
      expect(tZh('groupPolicySectionHint')).toContain('允许')
      expect(tEn('groupPolicyMaxHopsLabel', { count: 2 })).toBe('Group max consecutive auto hops: 2')
      expect(tEn('groupPolicySectionHint')).toContain('Allow')

      const fakeHandoff: PanelGroupHandoff = {
        handoffId: 'ho-hops-ui',
        state: 'pending',
        fromChatId: stC.chatId,
        fromName: 'BotC',
        targetChatId: stD.chatId,
        targetName: 'BotD',
        intent: '继续',
        summary: 'C→D',
        context: '上限验证',
        origin: 'tool',
        hopCount: 2,
        autoReason: 'max-hops',
        autoMaxHops: 2,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const snap: GroupDomainSnapshot = {
        status: 'ready',
        tasks: [],
        deletedTasks: [],
        boards: [],
        handoffs: [fakeHandoff],
        userAsks: [],
        attentionNotices: [],
      }
      const domSource: GroupDomainSourceFace = {
        getSnapshot: () => snap,
        subscribe: () => () => {},
        refresh: () => {},
      }
      const ui = render(<SharedDomainPanel domain={domSource} wide onApprovePendingHandoff={async () => {}} t={tZh} />)
      expect(ui.container.querySelector('[data-decision-auto-reason-id="ho-hops-ui"]')?.textContent).toContain('连续第 3 跳，上限 2')
      ui.unmount()
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
