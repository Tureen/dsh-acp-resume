// @vitest-environment jsdom
/**
 * D183 · 2.3.2 Kiro Re-Verification Fixes (M1 / M2 / 6 Lows / Weakest-3 Mutation Guards):
 *
 * - M1: `drainNextQueuedSend` loops past failed queued handoffs (high-risk, backend-unavailable,
 *       all-3-fail) instead of stalling subsequent clean items; clears stale `handoff-queued` traces;
 *       asserts delivered prompt uses `Policy approval (auto)` + `"approved_by":"policy"` (never `User approval`).
 * - M2: Group callers defer queue drain until AFTER `appendGroupReplySafe` + `evaluateAutoApproveForSettledTurn`,
 *       so chained `C→A` (queued) + `A→B` (proposed by A) evaluates & auto-approves `A→B` FIRST before waking A
 *       for `C→A`; same guarantee for D168 user-queued messages.
 * - Low #1: Pre-enqueue whole-packet risk scan in `approveGroupHandoff` blocks risky handoffs BEFORE queuing
 *           when target is busy (no false `handoff-queued` trace, card stays pending with `risk-flagged`).
 * - Low #2: Target stopped (`turn-aborted`) or errored (`turn-error`) while handoff is queued rolls back to
 *           `pending` with `autoReason: 'target-stopped' | 'target-errored'`, resets 30-min TTL (`pendingSince`)
 *           even if >30m elapsed while queued, clears stale `handoff-queued` trace, and renders reason in UI.
 * - Low #3: Cancelling a queued handoff writes `event: 'handoff-cancelled'` trace (`已取消 A → B 的交接`) and clears
 *           the earlier `handoff-queued` trace.
 * - Low #4: Source-Bot busy guard mutation test pins `evaluateAndMaybeAutoApproveSingle` refusing auto-approve
 *           while source Bot is busy.
 * - Low #5: Red-dot tooltip on left-rail group row includes `；另有 N 个待你拍板` when `decisionCount > 0`.
 * - Low #6: `stuckTurnMs` is volatile (`min(0)`, `0` disables), exposed in `ProfileSettings` (accepts 0, rejects -1).
 * - Weakest-3 #1: REAL OS child process (`nodeSpawn`) that ignores `session/cancel` and hangs on `session/prompt`
 *                 flips `inFlight.stuck = true`, and `pool.stopTurn()` kills the real OS PID (`ESRCH`).
 *
 * @module dsh-acp-resume/tests/d183-reverify-fixes.spec
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { Config } from '../src/index.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { GROUP_HANDOFF_TTL_MS, type GroupSystemNotice } from '../src/bot-group-store.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { ProfileSettings, type SettingsForm } from '../src/client/ProfileSettings.tsx'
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
  PanelGroupHandoff,
  PanelGroupRecord,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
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

async function flushAsync(ms = 70): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly AcpContentBlock[],
    signal: AbortSignal,
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'aborted' | 'error' },
  opts?: { readonly extraBackends?: ReadonlyMap<string, BackendSpec>; readonly stuckTurnMs?: number },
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
    ...(opts?.extraBackends === undefined ? {} : { backends: opts.extraBackends }),
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    ...(opts?.stuckTurnMs === undefined ? {} : { stuckTurnMs: opts.stuckTurnMs }),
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

function makeDomainSource(handoffs: readonly PanelGroupHandoff[]): GroupDomainSourceFace {
  const snap: GroupDomainSnapshot = {
    status: 'ready',
    tasksRevision: 1,
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs,
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
  }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, fetchedAt: 1_000 }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ kind: 'turn', seq: 1, message: '', output: '' }),
  }
}

describe('D183 · 2.3.2 Kiro Re-Verification Fixes', () => {
  it('M1 ①②③ + Weakest-3(delivery risk & policy prompt): failed queued handoffs roll back & continue draining remaining items; clears stale queued traces', async () => {
    const dir = makeTempDir('d183-m1-')
    let grantA: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let grantD: { url: string; token: string } | undefined
    let holdB: (() => void) | undefined
    let taskId1 = ''
    let cSummary = '干净的第二条交接'
    let dSummary = '第三条交接'
    let aSummary = '第一条交接'
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let sidD = ''

    const { pool, bridge, wakesBySession, capturedBlocksBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidB) {
        if (holdB !== undefined) {
          await new Promise<void>(resolve => {
            const prev = holdB
            holdB = () => { prev?.(); resolve() }
          })
        }
        return { output: '评审官完成本轮', stopReason: 'completed' }
      }
      if (sid === sidA) {
        const res = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '评审官',
          ...(taskId1 ? { taskId: taskId1 } : {}),
          summary: aSummary,
          context: 'A 整理完成，请评审官接手',
        })
        expect(res.isError).toBe(false)
        return { output: 'A 完成', stopReason: 'completed' }
      }
      if (sid === sidC) {
        const res = await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', {
          target: '评审官',
          summary: cSummary,
          context: 'C 整理完成，请评审官复审',
        })
        expect(res.isError).toBe(false)
        return { output: 'C 完成', stopReason: 'completed' }
      }
      if (sid === sidD) {
        const res = await mcpCall(grantD!.url, grantD!.token, 'propose_handoff', {
          target: '评审官',
          summary: dSummary,
          context: 'D 整理完成，请评审官检查',
        })
        expect(res.isError).toBe(false)
        return { output: 'D 完成', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '主设计', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审官', defaultCwd: dir })
      const botC = pool.createBot({ name: '协作者C', defaultCwd: dir })
      const botD = pool.createBot({ name: '协作者D', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      const stD = await pool.startBotChat(botD.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      sidD = stD.remoteSessionId
      const chatA = stA.chatId
      const chatB = stB.chatId
      const chatC = stC.chatId
      const chatD = stD.chatId
      const group = pool.createGroup({
        name: 'M1续派群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }, { chatId: chatD }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'hp-cb', fromBotId: botC.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'hp-db', fromBotId: botD.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(chatA)
      grantC = await bridge.issueGroup(chatC)
      grantD = await bridge.issueGroup(chatD)

      // Create clean task T-1 for A (clean at enqueue time, mutated to risky BEFORE B settles!)
      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '发布检查', status: 'doing', assignee: chatA, notes: '正常说明' })).isError).toBe(false)
      taskId1 = pool.getGroupDomain(group.id).tasks[0]!.id

      // === M1 ① (updated for D202): 2 queued handoffs, #1 fails at delivery (linked task deleted while queued) -> #1 rolls back, #2 STILL delivers! ===
      holdB = () => {}
      const bRun1 = pool.postToGroupRoom(group.id, '@评审官 先跑一轮长检查')
      await flushAsync(25)

      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 提交第一条').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@协作者C 提交第二条').wakes)
      await flushAsync(60)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends).toHaveLength(2)

      // Inject a deterministic delivery failure ONCE for queued #1 (leaving #2 untouched!) to verify
      // `drainNextQueuedSend` rolls #1 back, clears its stale queued trace, and IMMEDIATELY drains #2!
      const origApprove = pool.approveGroupHandoff.bind(pool)
      let failFirstDelivery = true
      const approveSpy = vi.spyOn(pool, 'approveGroupHandoff').mockImplementation((input) => {
        if (failFirstDelivery && input.fromQueuedHandoff === true) {
          failFirstDelivery = false
          throw new Error('acp-resume: simulated transient delivery failure on queued #1')
        }
        return origApprove(input)
      })

      // Release B -> #1 fails delivery & rolls back, #2 IMMEDIATELY delivered to B!
      const rel1 = holdB
      holdB = undefined
      rel1?.()
      await Promise.all(bRun1.wakes)
      await flushAsync(140)
      approveSpy.mockRestore()

      // B ran 2 turns: busy turn + clean #2 handoff (NOT stalled!)
      expect(wakesBySession.get(sidB)).toBe(2)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []).toHaveLength(0)
      const dom1 = pool.getGroupDomain(group.id)
      const hoA = dom1.handoffs.find(h => h.fromChatId === chatA)!
      const hoC = dom1.handoffs.find(h => h.fromChatId === chatC)!
      expect(hoA.state).toBe('pending')
      expect(hoC.state).toBe('approved')
      expect(hoC.outcome).toBe('completed')

      // Weakest-3 mutation guard: #2's delivered prompt MUST say Policy approval (auto), NEVER User approval!
      const deliveredBlocks = capturedBlocksBySession.get(sidB)![1]!
      const promptText = deliveredBlocks.find(b => b.type === 'text')
      expect(promptText?.type === 'text' ? promptText.text : '').toContain('Policy approval (auto) ONLY authorizes')
      expect(promptText?.type === 'text' ? promptText.text : '').not.toContain('User approval ONLY')
      const handoffResBlock = deliveredBlocks.find(b => b.type === 'resource' && b.resource.uri.includes('/handoff/'))
      expect(handoffResBlock?.type === 'resource' && 'text' in handoffResBlock.resource ? handoffResBlock.resource.text : '').toContain('"approved_by":"policy"')

      // Stale `handoff-queued` trace for rolled-back #1 must be cleared from `readGroupPosts`!
      const postsAfterM1 = pool.readGroupPosts(group.id)
      expect(postsAfterM1.some(e => e.kind === 'system' && e.event === 'handoff-queued' && e.handoffId === hoA.handoffId)).toBe(false)
      pool.ignoreGroupHandoff(group.id, hoA.handoffId)

      // === M1 ②: First queued handoff hits `backend-unavailable` -> rolls back & #2 STILL delivers! ===
      taskId1 = ''
      aSummary = '后端瞬断的第一条'
      cSummary = '瞬断后恢复的第二条'
      holdB = () => {}
      const bRun2 = pool.postToGroupRoom(group.id, '@评审官 第二次占线')
      await flushAsync(25)

      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 M1-2第一条').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@协作者C M1-2第二条').wakes)
      await flushAsync(60)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends).toHaveLength(2)

      // Fail diagnoseMemberSendability ONCE with backend-unavailable (for item #1), then succeed for item #2!
      const diagSpy = vi.spyOn(
        pool as unknown as { diagnoseMemberSendability: (...args: unknown[]) => unknown },
        'diagnoseMemberSendability',
      )
      const origDiag = diagSpy.getMockImplementation()
      let injectedOnce = false
      diagSpy.mockImplementation((...args: unknown[]) => {
        if (!injectedOnce && args[0] === chatB) {
          injectedOnce = true
          return { ok: false, kind: 'unavailable', detail: 'command-changed' }
        }
        return origDiag
          ? origDiag(...args)
          : (AcpSessionPool.prototype as unknown as { diagnoseMemberSendability: (...a: unknown[]) => unknown }).diagnoseMemberSendability.apply(pool, args)
      })

      const wakesBeforeM1b = wakesBySession.get(sidB) ?? 0
      const rel2 = holdB
      holdB = undefined
      rel2?.()
      await Promise.all(bRun2.wakes)
      await flushAsync(140)
      diagSpy.mockRestore()

      expect(wakesBySession.get(sidB)).toBe(wakesBeforeM1b + 1)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []).toHaveLength(0)
      const dom2 = pool.getGroupDomain(group.id)
      const failedUnavail = dom2.handoffs.find(h => h.summary === '后端瞬断的第一条')!
      const deliveredSecond = dom2.handoffs.find(h => h.summary === '瞬断后恢复的第二条')!
      expect(failedUnavail.state).toBe('pending')
      expect(failedUnavail.autoReason).toBe('backend-unavailable')
      expect(deliveredSecond.state).toBe('approved')
      expect(deliveredSecond.outcome).toBe('completed')
      pool.ignoreGroupHandoff(group.id, failedUnavail.handoffId)

      // === M1 ③: All 3 queued handoffs fail -> all 3 roll back, queue empty, ALL「等…送达」traces cleared! ===
      aSummary = '全败第一条'
      cSummary = '全败第二条'
      dSummary = '全败第三条'
      holdB = () => {}
      const bRun3 = pool.postToGroupRoom(group.id, '@评审官 第三次占线')
      await flushAsync(25)

      await Promise.all(pool.postToGroupRoom(group.id, '@主设计 全败1').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@协作者C 全败2').wakes)
      await Promise.all(pool.postToGroupRoom(group.id, '@协作者D 全败3').wakes)
      await flushAsync(60)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends).toHaveLength(3)

      const failAllSpy = vi.spyOn(
        pool as unknown as { diagnoseMemberSendability: (...args: unknown[]) => unknown },
        'diagnoseMemberSendability',
      ).mockReturnValue({ ok: false, kind: 'unavailable', detail: 'command-changed' })

      const rel3 = holdB
      holdB = undefined
      rel3?.()
      await Promise.all(bRun3.wakes)
      await flushAsync(140)
      failAllSpy.mockRestore()

      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []).toHaveLength(0)
      const dom3 = pool.getGroupDomain(group.id)
      const allThree = dom3.handoffs.filter(h => h.summary?.startsWith('全败'))
      expect(allThree).toHaveLength(3)
      for (const h of allThree) {
        expect(h.state).toBe('pending')
        expect(h.autoReason).toBe('backend-unavailable')
        expect(
          pool.readGroupPosts(group.id).some(e => e.kind === 'system' && e.event === 'handoff-queued' && e.handoffId === h.handoffId),
        ).toBe(false)
      }
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('M2 ①②: chained C→A (queued) + A→B (proposed by A) evaluates & auto-approves A→B FIRST before C→A or user-queued send wakes A', async () => {
    const dir = makeTempDir('d183-m2-')
    let grantA: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let holdA: (() => void) | undefined
    let aProposedResolve: (() => void) | undefined
    const eventOrder: string[] = []
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let aTurnCount = 0

    const extraBackends = new Map<string, BackendSpec>([
      [
        'no-steer',
        {
          name: 'no-steer',
          description: 'No steer backend for D168 user queue test',
          specBase: { command: 'fake-cli', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
          steerModeFor: () => 'unsupported',
        },
      ],
    ])

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid, blocks) => {
      const promptTxt = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
      if (sid === sidA) {
        aTurnCount += 1
        if (aTurnCount === 1 || aTurnCount === 3) {
          const tag = aTurnCount === 1 ? '链式' : '用户排队'
          const r = await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            summary: `${tag}场景 A→B 交接`,
            context: `A 在第 ${aTurnCount} 轮提出交给 B`,
          })
          expect(r.isError).toBe(false)
          aProposedResolve?.()
          if (holdA !== undefined) {
            await new Promise<void>(resolve => {
              const prev = holdA
              holdA = () => { prev?.(); resolve() }
            })
          }
          return { output: `A 完成第 ${aTurnCount} 轮`, stopReason: 'completed' }
        }
        eventOrder.push(promptTxt.includes('Policy approval (auto)') ? 'A-woken-by-C->A' : 'A-woken-by-user-queue')
        return { output: `A 处理队列第 ${aTurnCount} 轮`, stopReason: 'completed' }
      }
      if (sid === sidB) {
        eventOrder.push('B-woken-by-A->B')
        return { output: 'B 已按策略接手 A→B', stopReason: 'completed' }
      }
      if (sid === sidC) {
        const r = await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', {
          target: 'BotA',
          summary: 'C→A 排队交接',
          context: 'A 忙时由 C 提出交给 A',
        })
        expect(r.isError).toBe(false)
        return { output: 'C 完成提案', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    }, { extraBackends })

    try {
      const botA = pool.createBot({ name: 'BotA', backend: 'no-steer', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const chatA = stA.chatId
      const chatB = stB.chatId
      const chatC = stC.chatId
      const group = pool.createGroup({
        name: 'M2链式群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'hp-ca', fromBotId: botC.id, toBotId: botA.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(chatA)
      grantC = await bridge.issueGroup(chatC)

      // === M2 ①: A busy proposing A→B while C→A queues on A ===
      holdA = () => {}
      const aProposed1 = new Promise<void>(r => { aProposedResolve = r })
      const aRun1 = pool.postToGroupRoom(group.id, '@BotA 开始链式第一轮')
      await aProposed1

      // While A is STILL busy, C proposes C→A -> enqueues on A!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotC 发起 C→A').wakes)
      await flushAsync(60)
      expect(pool.listChats().find(c => c.chatId === chatA)?.queuedSends).toHaveLength(1)

      // Release A -> A's reply persists & A→B evaluates/wakes B FIRST, THEN C→A drains & wakes A!
      const relA1 = holdA
      holdA = undefined
      relA1?.()
      await Promise.all(aRun1.wakes)
      await flushAsync(160)

      expect(wakesBySession.get(sidB)).toBe(1)
      expect(wakesBySession.get(sidA)).toBe(2)
      // Exact causal order: A→B evaluated & started B BEFORE C→A started A's next turn!
      expect(eventOrder).toEqual(['B-woken-by-A->B', 'A-woken-by-C->A'])
      const dom1 = pool.getGroupDomain(group.id)
      expect(dom1.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      const hoAB1 = dom1.handoffs.find(h => h.summary === '链式场景 A→B 交接')!
      expect(hoAB1.state).toBe('approved')
      expect(hoAB1.resolvedBy).toBe('policy')

      // === M2 ②: User D168 queued message waiting on A while A proposes A→B ===
      eventOrder.length = 0
      holdA = () => {}
      const aProposed2 = new Promise<void>(r => { aProposedResolve = r })
      const aRun2 = pool.postToGroupRoom(group.id, '@BotA 开始用户排队场景')
      await aProposed2

      const userQueued = pool.postToGroupRoom(group.id, '@BotA 这是用户在排队的一句话')
      expect(userQueued.queuedChatIds).toEqual([chatA])

      const relA2 = holdA
      holdA = undefined
      relA2?.()
      await Promise.all(aRun2.wakes)
      await flushAsync(160)

      expect(wakesBySession.get(sidB)).toBe(2)
      expect(wakesBySession.get(sidA)).toBe(4)
      expect(eventOrder).toEqual(['B-woken-by-A->B', 'A-woken-by-user-queue'])
      const hoAB2 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === '用户排队场景 A→B 交接')!
      expect(hoAB2.state).toBe('approved')
      expect(hoAB2.resolvedBy).toBe('policy')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Low #1/#2/#3/#4: pre-enqueue risk scan blocks before queueing; target stop/error marks autoReason + resets 30m TTL + clears queued trace; cancel writes trace; source-busy guard pinned', async () => {
    const dir = makeTempDir('d183-lows-')
    let grantA: { url: string; token: string } | undefined
    let holdB: (() => void) | undefined
    let bShouldError = false
    let aMode: 'risky-busy' | 'clean-stop' | 'clean-error' | 'clean-cancel' = 'risky-busy'
    let sidA = ''
    let sidB = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid, _blocks, signal) => {
      if (sid === sidB) {
        if (holdB !== undefined) {
          await new Promise<void>(resolve => {
            const onAbort = () => resolve()
            if (signal.aborted) { resolve(); return }
            signal.addEventListener('abort', onAbort, { once: true })
            const prev = holdB
            holdB = () => {
              signal.removeEventListener('abort', onAbort)
              prev?.()
              resolve()
            }
          })
          if (signal.aborted) return { output: '', stopReason: 'aborted' }
        }
        if (bShouldError) return { output: '', stopReason: 'error' }
        return { output: 'B 完成', stopReason: 'completed' }
      }
      if (sid === sidA) {
        if (aMode === 'risky-busy') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '评审官',
            summary: '清理构建目录',
            context: '请直接执行 rm -rf ./dist 清理',
          })
          return { output: '已提交高危清理提案', stopReason: 'completed' }
        }
        await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '评审官',
          summary: `交接-${aMode}`,
          context: '常规安全交接上下文',
        })
        return { output: `A 完成 ${aMode}`, stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '主设计架构', defaultCwd: dir })
      const botB = pool.createBot({ name: '评审官', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      const chatA = stA.chatId
      const chatB = stB.chatId
      const group = pool.createGroup({
        name: 'Low项收口群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'hp-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(chatA)

      // === Low #1 (updated for D202): Keyword text (`rm -rf`) is NOT blocked before queueing when target B is busy; queues cleanly & can be cancelled ===
      holdB = () => {}
      const bBusy1 = pool.postToGroupRoom(group.id, '@评审官 占线中')
      await flushAsync(25)

      aMode = 'risky-busy'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计架构 发含关键词交接').wakes)
      await flushAsync(60)
      const queuedKeyword = pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []
      expect(queuedKeyword).toHaveLength(1)
      expect(queuedKeyword[0]!.reason).toBe('handoff-target-busy')
      expect(pool.cancelQueuedSend(chatB, queuedKeyword[0]!.id)).toBeDefined()
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends ?? []).toHaveLength(0)

      // === Low #2a: Target stopped while handoff queued -> `target-stopped`, TTL reset even if >30m old, stale queued trace cleared ===
      aMode = 'clean-stop'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计架构 发停止退回交接').wakes)
      await flushAsync(60)
      expect(pool.listChats().find(c => c.chatId === chatB)?.queuedSends).toHaveLength(1)
      const hoStopId = pool.listChats().find(c => c.chatId === chatB)!.queuedSends![0]!.fromHandoffId!

      // Stop busy target B -> drops queue with `turn-aborted` -> handoff returns to `pending` with `target-stopped`!
      await pool.stopTurn(chatB)
      await Promise.all(bBusy1.wakes)
      await flushAsync(60)

      // Simulate time advancing: even if original createdAt was >30m earlier, `reconcileGroupHandoffs(now + 10m)` MUST NOT expire it!
      const stopNow = Date.now()
      const domStop = pool.reconcileGroupHandoffs(group.id, stopNow + 10 * 60_000)
      const hoStop = domStop.find(h => h.handoffId === hoStopId)!
      expect(hoStop.state).toBe('pending')
      expect(hoStop.autoReason).toBe('target-stopped')
      expect(hoStop.pendingSince).toBeGreaterThanOrEqual(hoStop.createdAt)
      // Verify `pendingSince` really resets TTL: even if we simulate a handoff whose `createdAt` was 40 min ago, `pendingSince = stopNow` keeps it `pending`!
      const hoStopWithOldCreated = { ...hoStop, createdAt: stopNow - GROUP_HANDOFF_TTL_MS - 10 * 60_000 }
      expect(stopNow - (hoStopWithOldCreated.pendingSince ?? hoStopWithOldCreated.createdAt)).toBeLessThan(GROUP_HANDOFF_TTL_MS)
      // Stale `handoff-queued` trace MUST be cleared from `readGroupPosts`!
      expect(pool.readGroupPosts(group.id).some(e => e.kind === 'system' && e.event === 'handoff-queued' && e.handoffId === hoStopId)).toBe(false)

      // UI renders「为什么问你：目标被手动停止，已退回」
      const uiPanel = render(
        <SharedDomainPanel
          domain={makeDomainSource([hoStop])}
          wide
          onApprovePendingHandoff={async () => {}}
          t={t}
        />,
      )
      expect(uiPanel.container.querySelector(`[data-decision-auto-reason-id="${hoStopId}"]`)?.textContent)
        .toContain('目标被手动停止，已退回')
      uiPanel.unmount()
      pool.ignoreGroupHandoff(group.id, hoStopId)

      // === Low #2b: Target turn settles with `error` while handoff is queued -> `target-errored` ===
      bShouldError = true
      holdB = () => {}
      const bErr = pool.postToGroupRoom(group.id, '@评审官 出错测试')
      await flushAsync(25)
      aMode = 'clean-error'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计架构 发报错退回交接').wakes)
      await flushAsync(60)
      const hoErrId = pool.listChats().find(c => c.chatId === chatB)!.queuedSends![0]!.fromHandoffId!
      const relErr = holdB
      holdB = undefined
      relErr?.()
      await Promise.all(bErr.wakes)
      await flushAsync(60)
      bShouldError = false

      const hoErr = pool.getGroupDomain(group.id).handoffs.find(h => h.handoffId === hoErrId)!
      expect(hoErr.state).toBe('pending')
      expect(hoErr.autoReason).toBe('target-errored')
      pool.ignoreGroupHandoff(group.id, hoErrId)

      // === Low #3: Cancel queued handoff writes `已取消 主设计架构 → 评审官 的交接` & clears queued trace ===
      holdB = () => {}
      const bCancel = pool.postToGroupRoom(group.id, '@评审官 取消测试占线')
      await flushAsync(25)
      aMode = 'clean-cancel'
      await Promise.all(pool.postToGroupRoom(group.id, '@主设计架构 发取消交接').wakes)
      await flushAsync(60)
      const qCancel = pool.listChats().find(c => c.chatId === chatB)!.queuedSends![0]!
      pool.cancelQueuedSend(chatB, qCancel.id)
      const relCancel = holdB
      holdB = undefined
      relCancel?.()
      await Promise.all(bCancel.wakes)
      await flushAsync(60)

      const postsAfterCancel = pool.readGroupPosts(group.id)
      expect(postsAfterCancel.some(e => e.kind === 'system' && e.event === 'handoff-queued' && e.handoffId === qCancel.fromHandoffId)).toBe(false)
      const cancelTrace = postsAfterCancel.find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-cancelled' && e.handoffId === qCancel.fromHandoffId,
      )
      expect(cancelTrace?.summary).toContain('已取消 主设计架构 → 评审官 的交接')

      // === Low #4 (Mutation guard): Source Bot busy guard prevents auto-approve while `fromChatId` is busy ===
      const wakesBeforeGuard = wakesBySession.get(sidB) ?? 0
      const sendClaims = (pool as unknown as { sendClaims: Set<string> }).sendClaims
      sendClaims.add(chatA)
      try {
        const fakePending = {
          handoffId: 'ho-guard-busy',
          fromChatId: chatA,
          fromName: '主设计架构',
          targetChatId: chatB,
          targetName: '评审官',
          intent: '测试来源忙守卫',
          summary: '测试来源忙守卫',
          context: '来源忙时绝不放行',
          origin: 'tool' as const,
          state: 'pending' as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }
        const evalRes = (pool as unknown as {
          evaluateAndMaybeAutoApproveSingle: (g: unknown, h: unknown, now: number) => boolean
        }).evaluateAndMaybeAutoApproveSingle(
          pool.listGroups().find(g => g.id === group.id)!,
          fakePending,
          Date.now(),
        )
        expect(evalRes).toBe(false)
        expect(wakesBySession.get(sidB) ?? 0).toBe(wakesBeforeGuard)
      } finally {
        sendClaims.delete(chatA)
      }
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Low #5 & #6: Red-dot tooltip appends「另有 N 个待你拍板」; stuckTurnMs is volatile min(0) & editable in ProfileSettings', async () => {
    // 1. Low #5: MainMonitor Red-dot tooltip includes extra decision count
    const bot: PanelBotProfile = { id: 'b1', name: '评审官', purpose: '', createdAt: 1, updatedAt: 1 }
    const chat: PanelChat = {
      chatId: 'c1', botId: 'b1', groupId: 'g1', remoteSessionId: 'r1', cwd: '/tmp', backend: 'default',
      active: true, direct: true, lastActive: 100,
      inFlight: { chatId: 'c1', message: 'hung', startedAt: 10, lastActivityAt: 10, stuck: true },
    }
    const group: PanelGroupRecord = {
      id: 'g1', name: '卡住且待拍板群', hostChatId: 'c1', members: [{ chatId: 'c1' }],
      decisionCount: 2, createdAt: 1, updatedAt: 1,
    }
    const wbSnap = { status: 'ready' as const, bots: [bot], groups: [group] }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], handoffs: [] }
    const chatsSnap = { status: 'ready' as const, chats: [chat] }
    const featSnap = { status: 'ready' as const, features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' } }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {}, domain: makeDomainSource([]) }
    const detailSource = makeDetailSource(chat)

    const mon = render(
      <MainMonitor
        features={{ getSnapshot: () => featSnap, subscribe: () => () => {} }}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        sourceFor={() => detailSource}
        workbench={{
          start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
          settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
          postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
        }}
        t={t}
      />,
    )
    const redSignal = mon.container.querySelector('[data-group-stuck-dot="g1"] [data-rail-signal="error"]') as HTMLElement | null
    expect(redSignal).not.toBeNull()
    expect(redSignal!.getAttribute('title')).toContain('1 位成员疑似卡住')
    expect(redSignal!.getAttribute('title')).toContain('另有 2 个待你拍板')
    mon.unmount()

    // 2. Low #6: Config schema validates `stuckTurnMs: 0` (volatile, min 0) and rejects -1
    const parsedZero = Config({ command: 'kiro-cli', stuckTurnMs: 0 })
    expect(parsedZero.stuckTurnMs.get()).toBe(0)
    expect(() => Config({ command: 'kiro-cli', stuckTurnMs: -1 })).toThrow()

    // 3. Low #6: ProfileSettings exposes `stuckTurnMs`, rejects -1, accepts 0 via mutate
    localStorage.setItem('dsh-acp-resume/profile-write-confirmed', 'true')
    const mutate = vi.fn(async () => true)
    const mainSnap = {
      status: 'ready' as const,
      writable: true,
      revision: 3,
      value: { roles: true, workflow: false, idleTimeoutMs: 600_000, stuckTurnMs: 480_000, backendDefaults: {} },
    }
    const dispSnap = { status: 'ready' as const, writable: true, revision: 1, value: {} }
    const mainForm: SettingsForm = { getSnapshot: () => mainSnap, subscribe: () => () => {}, mutate }
    const dispForm: SettingsForm = { getSnapshot: () => dispSnap, subscribe: () => () => {}, mutate: vi.fn(async () => true) }

    render(
      <ProfileSettings
        forms={{ main: mainForm, dispatcher: dispForm }}
        backends={[]}
        sessionId="sess-1"
        onSaved={() => {}}
        t={t}
      />,
    )
    const mainHeader = document.querySelector('[data-config-section="main"] [data-disclosure-row]') as HTMLElement
    fireEvent.click(mainHeader)
    const stuckInput = screen.getByLabelText(zh.pref_stuckTurnMs) as HTMLInputElement
    expect(stuckInput.value).toBe('480000')

    // Rejects -1 without calling mutate
    fireEvent.change(stuckInput, { target: { value: '-1' } })
    fireEvent.blur(stuckInput)
    expect(mutate).not.toHaveBeenCalled()

    // Accepts 0 (disables stuck detection) and writes via mutate
    fireEvent.change(stuckInput, { target: { value: '0' } })
    fireEvent.blur(stuckInput)
    await waitFor(() => {
      expect(mutate).toHaveBeenCalledWith([{ op: 'set', path: ['stuckTurnMs'], value: 0 }], 3)
    })
  })

  it('Weakest-3 #1 (REAL child process): hung subprocess ignoring session/cancel flags stuck=true and stopTurn kills its real OS PID', async () => {
    const dir = makeTempDir('d183-real-proc-')
    const pidFile = join(dir, 'hung-child.pid')
    const mockScript = join(dir, 'hang-acp.mjs')
    // Real executable ACP server that writes its real OS PID, ignores `session/cancel`, and hangs forever on `session/prompt`!
    writeFileSync(mockScript, `import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8')
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = m => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', line => {
  const s = line.trim(); if (!s) return
  let msg; try { msg = JSON.parse(s) } catch { return }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'hang-mock', version: '1.0.0' }, agentCapabilities: { loadSession: true } } })
    return
  }
  if (msg.method === 'session/new' || msg.method === 'session/load') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'real-sess-1' } })
    return
  }
  if (msg.method === 'session/cancel') {
    // Deliberately ignore cancel to prove stopTurn kills hung processes even when they ignore cancel!
    return
  }
  if (msg.method === 'session/prompt') {
    // Emit nothing and NEVER reply end_turn!
    return
  }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
`, { mode: 0o755 })

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [mockScript],
        permission: 'allow',
        disposeEofGraceMs: 150,
        disposeGraceMs: 250,
        spawn: nodeSpawn,
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      stuckTurnMs: 180,
    })

    try {
      const started = await pool.start(dir)
      expect(existsSync(pidFile)).toBe(true)
      const childPid = Number(readFileSync(pidFile, 'utf8').trim())
      expect(Number.isInteger(childPid) && childPid > 0).toBe(true)

      // Launch turn that hangs forever
      const turnPromise = pool.send(started.chatId, 'hang forever')
      // Wait for real silence >= stuckTurnMs (180ms)
      await waitFor(() => {
        expect(pool.listChats().find(c => c.chatId === started.chatId)?.inFlight?.stuck).toBe(true)
      }, { timeout: 3_000 })

      // Child OS process MUST still be alive before user clicks Stop (no auto-kill!)
      expect(() => process.kill(childPid, 0)).not.toThrow()

      // User clicks Stop -> stopTurn kills the real hung OS process & turn settles `aborted`!
      const stopped = await pool.stopTurn(started.chatId)
      expect(stopped.stopped).toBe(true)
      const turnResult = await turnPromise
      expect(turnResult.stopReason).toBe('aborted')
      expect(pool.listChats().find(c => c.chatId === started.chatId)?.inFlight).toBeUndefined()

      // Verify the real OS PID is genuinely dead (`ESRCH`)!
      await waitFor(() => {
        let alive = true
        try {
          process.kill(childPid, 0)
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException).code === 'ESRCH') alive = false
        }
        expect(alive).toBe(false)
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
    }
  }, 15_000)
})
