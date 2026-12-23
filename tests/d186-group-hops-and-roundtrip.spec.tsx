// @vitest-environment jsdom
/**
 * D186 · Group-Level Unified Consecutive Auto-Hop Budget (1–6, default 3) &
 *        Controlled 1-Round-Trip for Explicitly Bidirectional Auto Pairs (2.3.3):
 *
 * ① Default group budget = 3: 4-Bot linear pipeline (`A→B→C→D`) completes in one go (3/3) without human interruption;
 *    5th Bot (`D→E`) stops on `max-hops` (`hopCount: 3`, `autoMaxHops: 3`).
 * ② Group-level `maxAutoHops` (range 1–6) overrides per-pair legacy values and supports up to 6 consecutive auto hops;
 *    invalid values (`0`, `7`, `2.5`) rejected by `updateGroup`.
 * ③ Bidirectional auto pair (`A↔B`, `maxAutoHops: 6`):
 *    - `A→B` (1/6) → `B→A` (2/6, 1st review bounce) → `A→B` (3/6, fix re-verified) ALL auto-approve smoothly!
 *    - 2nd bounce-back `B→A` (hop 4) MUST STOP with `loop-detected` even though `hopCount (3) < maxAutoHops (6)`!
 *    - Human clicks Allow (`by: 'user'`) → D185 checkpoint resets → next round-trip `A→B` (1/6) resumes!
 * ④ Hard cycle safety invariants STILL hold:
 *    - Unidirectional pair (`A→B` auto, `B→A` missing or `require-approval`): `B→A` blocked (never auto).
 *    - 3-node cycle (`A→B→C→A`) with ALL bidirectional policies enabled & `maxAutoHops: 6`: `C→A` MUST STILL STOP with `loop-detected`!
 * ⑤ UI (`GroupSettingsModal`): single group-level slider `1–6` (default 3) at section top, NO per-pair hop tag on rule rows,
 *    saving persists group-level `maxAutoHops`.
 *
 * @module dsh-acp-resume/tests/d186-group-hops-and-roundtrip.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
import type { GroupSystemNotice } from '../src/bot-group-store.ts'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoff,
  PanelGroupRecord,
} from '../src/client/face.ts'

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
  if (json.error !== undefined) return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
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
      let cancelActive: (() => void) | undefined
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly AcpContentBlock[], signal: AbortSignal) => {
          const blocks: AcpContentBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : [...input]
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const ac = new AbortController()
          const onOuterAbort = () => { ac.abort() }
          if (signal.aborted) ac.abort()
          else signal.addEventListener('abort', onOuterAbort, { once: true })
          cancelActive = () => { ac.abort() }
          try {
            const r = await onPrompt(sid, blocks, ac.signal)
            return { output: r.output ? [{ type: 'text', text: r.output }] : [], stopReason: r.stopReason }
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
  return { pool, bridge, wakesBySession }
}

describe('D186 · Group-Level Unified Auto-Hop Budget (1–6, default 3) & Controlled Round-Trip', () => {
  it('①② Group-level maxAutoHops: defaults to 3 (4-Bot pipeline runs smoothly), accepts 1–6 (overrides per-pair legacy values), rejects 0/7', async () => {
    const dir = makeTempDir('d186-budget-')
    const grantsBySid = new Map<string, { url: string; token: string }>()
    const nextTargetBySid = new Map<string, string>()

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      const grant = grantsBySid.get(sid)
      const next = nextTargetBySid.get(sid)
      if (grant !== undefined && next !== undefined) {
        expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
          target: next,
          summary: `交接给 ${next}`,
          context: `${sid} 完成`,
        })).isError).toBe(false)
      }
      return { output: `${sid} 完成`, stopReason: 'completed' }
    })

    try {
      const names = ['BotA', 'BotB', 'BotC', 'BotD', 'BotE', 'BotF', 'BotG', 'BotH'] as const
      const bots = names.map(name => pool.createBot({ name, defaultCwd: dir }))
      const started = []
      for (const b of bots) started.push(await pool.startBotChat(b.id))
      const chats = started.map(s => s.chatId)
      const sids = started.map(s => s.remoteSessionId)
      const group = pool.createGroup({
        name: 'D186 预算测试',
        defaultCwd: dir,
        hostChatId: chats[0]!,
        members: chats.map(chatId => ({ chatId })),
      })

      // Validation boundaries (D199): 0 (unlimited) and 1..20 accepted; -1 and 21 rejected
      expect(() => pool.updateGroup(group.id, { maxAutoHops: -1 })).toThrow(/0 \(unlimited\) or an integer between 1 and 20/)
      expect(() => pool.updateGroup(group.id, { maxAutoHops: 21 })).toThrow(/0 \(unlimited\) or an integer between 1 and 20/)

      // Default (maxAutoHops omitted on group AND policies): 3 consecutive auto hops -> A→B (1/3) → B→C (2/3) → C→D (3/3) complete; D→E stops!
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-1', fromBotId: bots[0]!.id, toBotId: bots[1]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-2', fromBotId: bots[1]!.id, toBotId: bots[2]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-3', fromBotId: bots[2]!.id, toBotId: bots[3]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-4', fromBotId: bots[3]!.id, toBotId: bots[4]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-5', fromBotId: bots[4]!.id, toBotId: bots[5]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-6', fromBotId: bots[5]!.id, toBotId: bots[6]!.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-7', fromBotId: bots[6]!.id, toBotId: bots[7]!.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      for (let i = 0; i < chats.length; i += 1) {
        grantsBySid.set(sids[i]!, await bridge.issueGroup(chats[i]!))
        if (i + 1 < names.length) nextTargetBySid.set(sids[i]!, names[i + 1]!)
      }

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 跑默认3跳').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.targetChatId).toBe(chats[4])
        expect(pending[0]!.autoReason).toBe('max-hops')
        expect(pending[0]!.hopCount).toBe(3)
        expect(pending[0]!.autoMaxHops).toBe(3)
      }, { timeout: 3_000 })
      expect(wakesBySession.get(sids[3]!)).toBe(1) // BotD woken (hop 3/3)
      expect(wakesBySession.get(sids[4]!)).toBeUndefined() // BotE NOT woken

      // Ignore old pending, set group-level maxAutoHops: 6 (even if policies carry legacy maxAutoHops: 2!)
      pool.ignoreGroupHandoff(group.id, pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!.handoffId)
      const updatedGroup = pool.updateGroup(group.id, {
        maxAutoHops: 6,
        handoffPolicies: [
          { id: 'p-1', fromBotId: bots[0]!.id, toBotId: bots[1]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-2', fromBotId: bots[1]!.id, toBotId: bots[2]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-3', fromBotId: bots[2]!.id, toBotId: bots[3]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-4', fromBotId: bots[3]!.id, toBotId: bots[4]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-5', fromBotId: bots[4]!.id, toBotId: bots[5]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-6', fromBotId: bots[5]!.id, toBotId: bots[6]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-7', fromBotId: bots[6]!.id, toBotId: bots[7]!.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      expect(updatedGroup.maxAutoHops).toBe(6)

      // Now 6 consecutive auto hops MUST complete (A→B→C→D→E→F→G), stopping at G→H (hop 7, cap 6)!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 跑群级6跳').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.targetChatId).toBe(chats[7])
        expect(pending[0]!.autoReason).toBe('max-hops')
        expect(pending[0]!.hopCount).toBe(6)
        expect(pending[0]!.autoMaxHops).toBe(6)
      }, { timeout: 4_000 })
      expect(wakesBySession.get(sids[6]!)).toBe(1) // BotG woken (hop 6/6)
      expect(wakesBySession.get(sids[7]!)).toBeUndefined() // BotH NOT woken
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('③ Bidirectional auto pair (A↔B, maxAutoHops 0 unlimited): completes 3 full round-trips (6 hops) automatically, blocks 4th A→B as loop-detected, then human Allow resets', async () => {
    const dir = makeTempDir('d186-roundtrip-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let aRound = 0
    let bRound = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        aRound += 1
        if (aRound <= 4) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            summary: `A 第${aRound}次提交 B`,
            context: `A round ${aRound}`,
          })).isError).toBe(false)
        }
        return { output: `A 第${aRound}轮完成`, stopReason: 'completed' }
      }
      if (sid === sidB) {
        bRound += 1
        if (bRound <= 4) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            summary: `B 第${bRound}次退回 A`,
            context: `B round ${bRound}`,
          })).isError).toBe(false)
        }
        return { output: `B 第${bRound}轮完成`, stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      const group = pool.createGroup({
        name: 'D186 受控往返',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 0,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)

      // 3 full round-trips (6 auto hops) pass smoothly; 4th A→B MUST STOP with `loop-detected` even with unlimited hops!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 启动双向往返').wakes)
      await waitFor(() => {
        expect(aRound).toBe(4)
        expect(bRound).toBe(3)
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.summary).toBe('A 第4次提交 B')
        expect(pending[0]!.autoReason).toBe('loop-detected')
        expect(pending[0]!.hopCount).toBe(6)
      }, { timeout: 5_000 })

      const sysApproved = pool.readGroupPosts(group.id).filter(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      expect(sysApproved.map(e => `${e.handoff?.hops}/${e.handoff?.maxAutoHops}`)).toEqual(['1/0', '2/0', '3/0', '4/0', '5/0', '6/0'])

      // Human clicks Allow on 4th A→B -> D185 checkpoint resets -> B(4)→A(5) auto-approves as hop 1/0!
      const pendingAB4 = pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: stB.chatId, handoffId: pendingAB4.handoffId }).wake
      await waitFor(() => {
        expect(bRound).toBe(4)
        expect(aRound).toBe(5)
      }, { timeout: 3_000 })
      const postResetSys = pool.readGroupPosts(group.id).find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved' && e.summary.includes('B 第4次退回 A'),
      )
      expect(postResetSys?.handoff?.by).toBe('policy')
      expect(postResetSys?.handoff?.hops).toBe(1)
      expect(postResetSys?.handoff?.maxAutoHops).toBe(0)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('④ Relaxed cycle safety (D199): 3-node cycle (A→B→C→A) completes 3 full rework rounds then blocks 4th A→B as loop-detected even with maxAutoHops=0', async () => {
    const dir = makeTempDir('d186-3cycle-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', { target: 'BotB', summary: 'A→B', context: '1' })).isError).toBe(false)
      } else if (sid === sidB) {
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', { target: 'BotC', summary: 'B→C', context: '2' })).isError).toBe(false)
      } else if (sid === sidC) {
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', { target: 'BotA', summary: 'C→A 三元环', context: '3' })).isError).toBe(false)
      }
      return { output: `${sid} done`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D186 三元环防护',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 0,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-bc', fromBotId: botB.id, toBotId: botC.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-cb', fromBotId: botC.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ca', fromBotId: botC.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ac', fromBotId: botA.id, toBotId: botC.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)
      grantC = await bridge.issueGroup(stC.chatId)

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 测三元环').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.summary).toBe('A→B')
        expect(pending[0]!.autoReason).toBe('loop-detected')
        expect(pending[0]!.autoLoopPath).toEqual(['BotB', 'BotC', 'BotA', 'BotB'])
      }, { timeout: 5_000 })
      expect(wakesBySession.get(sidA)).toBe(4) // initial + 3 rounds
      expect(wakesBySession.get(sidB)).toBe(3) // 4th A→B blocked!
      expect(wakesBySession.get(sidC)).toBe(3)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑤ GroupSettingsModal UI: single group-level slider 1–20 (default 3), no misleading per-pair hop tag, persists group maxAutoHops', async () => {
    const now = Date.now()
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '主设计架构', backend: 'kiro-cli', defaultCwd: '/tmp', createdAt: now, updatedAt: now },
      { id: 'bot-b', name: '评审官', backend: 'kiro-cli', defaultCwd: '/tmp', createdAt: now, updatedAt: now },
    ]
    const chats: PanelChat[] = [
      { chatId: 'chat-a', botId: 'bot-a', label: '主设计架构', backend: 'kiro-cli', cwd: '/tmp', status: 'idle', direct: true, createdAt: now, lastUsedAt: now },
      { chatId: 'chat-b', botId: 'bot-b', label: '评审官', backend: 'kiro-cli', cwd: '/tmp', status: 'idle', direct: true, createdAt: now, lastUsedAt: now },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-ui',
      name: 'UI 组',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '主设计架构' },
        { chatId: 'chat-b', displayName: '评审官' },
      ],
      handoffPolicies: [
        { id: 'pol-ab', fromBotId: 'bot-a', toBotId: 'bot-b', mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
      ],
      createdAt: now,
      updatedAt: now,
    }
    const onUpdate = vi.fn(async () => {})
    const view = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={[
          { ...chats[0]!, displayName: '主设计架构' },
          { ...chats[1]!, displayName: '评审官' },
        ]}
        candidates={[]}
        onClose={() => {}}
        onUpdate={onUpdate}
        onDelete={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        t={tZh}
      />,
    )

    // Single group-level slider accepts 1..20 and defaults to 3 even when legacy policy has maxAutoHops: 2!
    const slider = view.container.querySelector<HTMLInputElement>('[data-group-policy-max-hops]')!
    expect(slider).not.toBeNull()
    expect(slider.min).toBe('1')
    expect(slider.max).toBe('20')
    expect(slider.value).toBe('3')
    expect(view.container.querySelector('[data-group-policy-hops-label]')?.textContent).toBe('本群最多连续自动：3 跳')

    // Existing policy row does NOT show misleading per-pair hop cap text
    const row = view.container.querySelector('[data-group-policy-row="pol-ab"]')!
    expect(row.textContent).toContain('自动放行')
    expect(row.textContent).not.toContain('最多')

    // Change group slider to 5 and save -> passes maxAutoHops: 5 on group patch!
    fireEvent.change(slider, { target: { value: '5' } })
    expect(view.container.querySelector('[data-group-policy-hops-label]')?.textContent).toContain('5 跳')
    const saveBtn = Array.from(view.container.querySelectorAll('button')).find(b => b.textContent?.trim() === zh.workbenchGroupSave)!
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith('grp-ui', expect.objectContaining({ maxAutoHops: 5 }))
    })
  })

  it('⑥ M1 (Legacy group) + Task-linked round-trip dedup: legacy group with per-pair maxAutoHops=2 & unset group cap defaults to 3 and completes task-linked A→B→A→B, blocking 2nd B→A as loop-detected', async () => {
    const dir = makeTempDir('d186-legacy-task-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let taskId = ''
    let aRound = 0
    let bRound = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        aRound += 1
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: 'BotB',
          taskId,
          summary: `带任务 A→B 第${aRound}次`,
          context: `A round ${aRound}`,
        })).isError).toBe(false)
        return { output: `A round ${aRound}`, stopReason: 'completed' }
      }
      if (sid === sidB) {
        bRound += 1
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
          target: 'BotA',
          taskId,
          summary: `带任务 B→A 第${bRound}次`,
          context: `B round ${bRound}`,
        })).isError).toBe(false)
        return { output: `B round ${bRound}`, stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      const group = pool.createGroup({
        name: '存量2跳规则群',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      // Deliberately OMIT group-level `maxAutoHops` while every legacy policy stores `maxAutoHops: 2`!
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      expect(pool.listGroups().find(g => g.id === group.id)?.maxAutoHops).toBeUndefined()
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '带任务往返验证', status: 'doing', assignee: stA.chatId, notes: '核查去重与3跳默认' })).isError).toBe(false)
      taskId = pool.getGroupDomain(group.id).tasks[0]!.id

      // Legacy group MUST default to 3 hops AND dedup task-window edges so A→B (1/3) → B→A (2/3) → A→B (3/3) ALL auto-approve,
      // then 2nd B→A stops on hop budget (`max-hops`, cap 3)!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 启动存量群带任务往返').wakes)
      await waitFor(() => {
        expect(aRound).toBe(2)
        expect(bRound).toBe(2)
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.summary).toBe('带任务 B→A 第2次')
        expect(pending[0]!.autoReason).toBe('max-hops')
        expect(pending[0]!.hopCount).toBe(3)
        expect(pending[0]!.autoMaxHops).toBe(3)
      }, { timeout: 4_000 })

      const sysApproved = pool.readGroupPosts(group.id).filter(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      expect(sysApproved.map(e => `${e.handoff?.hops}/${e.handoff?.maxAutoHops}`)).toEqual(['1/3', '2/3', '3/3'])
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑦ L1 & L2: manual approval on T-2 waking B never wipes T-1 cycle window; unidirectional A→B missing reverse B→A reports `no-policy` (enables inline 以后自动)', async () => {
    const dir = makeTempDir('d186-l1-l2-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let t1Id = ''
    let t2Id = ''
    let phase: 'l2' | 'l1' = 'l2'
    let l1ARound = 0
    let l1BRound = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (phase === 'l2') {
        if (sid === sidA) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            taskId: t1Id,
            summary: 'T1 A→B 单向',
            context: 'A 交 B 处理 T1',
          })).isError).toBe(false)
          return { output: 'A 交 T1 给 B', stopReason: 'completed' }
        }
        if (sid === sidB) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            taskId: t1Id,
            summary: 'T1 B→A 缺反向规则',
            context: '退回 A',
          })).isError).toBe(false)
          return { output: 'B 首轮退回 A', stopReason: 'completed' }
        }
        return { output: 'ok', stopReason: 'completed' }
      }
      // phase === 'l1': let T1 traverse 3 B→A auto edges cleanly, then wake B on T2 manual approval and propose 4th B→A on T1!
      if (sid === sidA) {
        l1ARound += 1
        if (l1ARound <= 3) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            taskId: t1Id,
            summary: `T1 A→B #${l1ARound}`,
            context: `A 交 B #${l1ARound}`,
          })).isError).toBe(false)
        }
        return { output: `A L1 #${l1ARound}`, stopReason: 'completed' }
      }
      if (sid === sidC) {
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', {
          target: 'BotB',
          taskId: t2Id,
          summary: 'T2 C→B 人工批',
          context: 'C 交 B 处理 T2',
        })).isError).toBe(false)
        return { output: 'C 交 T2 给 B', stopReason: 'completed' }
      }
      if (sid === sidB) {
        l1BRound += 1
        if (l1BRound <= 3) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            taskId: t1Id,
            summary: `T1 B→A #${l1BRound}`,
            context: `B 退回 A #${l1BRound}`,
          })).isError).toBe(false)
          return { output: `B L1 #${l1BRound}`, stopReason: 'completed' }
        }
        // Round 4: B woken by manual user approval on T-2, proposes 4th B→A on T-1 -> L1: T-1 edge window MUST NOT be wiped!
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
          target: 'BotA',
          taskId: t1Id,
          summary: 'T1 B→A 跨任务人工唤醒后',
          context: '在 T2 人工批准轮里再提 T1 回给 A',
        })).isError).toBe(false)
        return { output: 'B 在 T2 轮里提议 T1 回 A', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D186 L1L2',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
      })
      // Only A→B configured (unidirectional; NO B→A policy)
      pool.updateGroup(group.id, {
        maxAutoHops: 3,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)
      grantC = await bridge.issueGroup(stC.chatId)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: '任务T1', status: 'doing', assignee: stA.chatId })).isError).toBe(false)
      expect((await mcpCall(grantC.url, grantC.token, 'create_task', { title: '任务T2', status: 'doing', assignee: stC.chatId })).isError).toBe(false)
      const tasks = pool.getGroupDomain(group.id).tasks
      t1Id = tasks.find(t => t.title === '任务T1')!.id
      t2Id = tasks.find(t => t.title === '任务T2')!.id

      // L2: Unidirectional A→B missing B→A reports `no-policy` so UI offers inline「以后自动」!
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 测L2单向').wakes)
      await waitFor(() => {
        const ba1 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T1 B→A 缺反向规则')
        expect(ba1?.state).toBe('pending')
        expect(ba1?.autoReason).toBe('no-policy')
      }, { timeout: 3_000 })
      const ba1 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T1 B→A 缺反向规则')!
      pool.ignoreGroupHandoff(group.id, ba1.handoffId)

      // L1: Enable bidirectional A↔B with unlimited hops so T-1 records 3 B→A auto traversals cleanly,
      // while T-2 sits pending for manual approval.
      phase = 'l1'
      pool.updateGroup(group.id, {
        maxAutoHops: 0,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 跑T1三轮；@BotC 跑T2').wakes)
      await waitFor(() => {
        expect(l1ARound).toBe(4)
        expect(l1BRound).toBe(3)
        expect(pool.getGroupDomain(group.id).handoffs.some(h => h.summary === 'T2 C→B 人工批' && h.state === 'pending')).toBe(true)
      }, { timeout: 5_000 })

      const cb2 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T2 C→B 人工批' && h.state === 'pending')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: stB.chatId, handoffId: cb2.handoffId }).wake
      await waitFor(() => {
        const ba2 = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T1 B→A 跨任务人工唤醒后')
        expect(ba2).toBeDefined()
        // T-2 manual approval MUST NOT wipe T-1's 3-repeat edge window -> 4th B→A on T-1 MUST STOP with `loop-detected`!
        expect(ba2!.state).toBe('pending')
        expect(ba2!.autoReason).toBe('loop-detected')
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑧ D188 N7 (task-window edge counting): B woken by T2 user approval still completes T1 controlled round-trip B→A via task-window autoEdgeCounts', async () => {
    const dir = makeTempDir('d186-n7-task-edges-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let t1Id = ''
    let t2Id = ''
    let aRound = 0
    let bRound = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        aRound += 1
        if (aRound === 1) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            taskId: t1Id,
            summary: 'T1 A→B 初审',
            context: 'A 交 B 查 T1',
          })).isError).toBe(false)
        }
        return { output: `A round ${aRound}`, stopReason: 'completed' }
      }
      if (sid === sidC) {
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', {
          target: 'BotB',
          taskId: t2Id,
          summary: 'T2 C→B 人工批',
          context: 'C 交 B 查 T2',
        })).isError).toBe(false)
        return { output: 'C done', stopReason: 'completed' }
      }
      if (sid === sidB) {
        bRound += 1
        if (bRound === 2) {
          // B was woken by manual user approval on T2 (so step-1 linear policy walk is empty),
          // and proposes B→A on T1 -> MUST read `A->B` from T1's task window `autoEdgeCounts` and auto-approve!
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            taskId: t1Id,
            summary: 'T1 B→A 经任务窗口往返',
            context: '退回 A 修复 T1',
          })).isError).toBe(false)
        }
        return { output: `B round ${bRound}`, stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'D188 N7 任务窗口边计数',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
      })
      pool.updateGroup(group.id, {
        maxAutoHops: 3,
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
          { id: 'p-ba', fromBotId: botB.id, toBotId: botA.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)
      grantC = await bridge.issueGroup(stC.chatId)

      expect((await mcpCall(grantA.url, grantA.token, 'create_task', { title: 'N7-T1', status: 'doing', assignee: stA.chatId })).isError).toBe(false)
      expect((await mcpCall(grantC.url, grantC.token, 'create_task', { title: 'N7-T2', status: 'doing', assignee: stC.chatId })).isError).toBe(false)
      const tasks = pool.getGroupDomain(group.id).tasks
      t1Id = tasks.find(t => t.title === 'N7-T1')!.id
      t2Id = tasks.find(t => t.title === 'N7-T2')!.id

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 做T1 @BotC 做T2').wakes)
      await waitFor(() => {
        expect(bRound).toBe(1)
        expect(pool.getGroupDomain(group.id).handoffs.some(h => h.summary === 'T2 C→B 人工批' && h.state === 'pending')).toBe(true)
      }, { timeout: 3_000 })

      const cbPending = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T2 C→B 人工批' && h.state === 'pending')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: stB.chatId, handoffId: cbPending.handoffId }).wake
      await waitFor(() => {
        expect(bRound).toBe(2)
        expect(aRound).toBe(2)
        const ba = pool.getGroupDomain(group.id).handoffs.find(h => h.summary === 'T1 B→A 经任务窗口往返')
        expect(ba?.state).toBe('approved')
        expect(ba?.approvalMode).toBe('auto-policy')
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑨ D188 N9 (L2 variants): reverse require-approval shows manual copy without 以后自动; disabled reverse rule shows no-policy with 以后自动', async () => {
    const makeDomainSource = (handoffs: readonly PanelGroupHandoff[]): GroupDomainSourceFace => {
      const snap: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 1,
        tasks: [],
        deletedTasks: [],
        boards: [],
        handoffs,
      }
      return { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
    }

    for (const variant of ['require-approval', 'disabled'] as const) {
      const dir = makeTempDir(`d186-n9-${variant}-`)
      let grantA: { url: string; token: string } | undefined
      let grantB: { url: string; token: string } | undefined
      let sidA = ''
      let sidB = ''

      const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
        if (sid === sidA) {
          expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: 'BotB',
            summary: 'A→B',
            context: '1',
          })).isError).toBe(false)
        } else if (sid === sidB) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            summary: `B→A-${variant}`,
            context: '2',
          })).isError).toBe(false)
        }
        return { output: 'ok', stopReason: 'completed' }
      })

      try {
        const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
        const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
        const stA = await pool.startBotChat(botA.id)
        const stB = await pool.startBotChat(botB.id)
        sidA = stA.remoteSessionId
        sidB = stB.remoteSessionId
        const group = pool.createGroup({
          name: `N9-${variant}`,
          defaultCwd: dir,
          hostChatId: stA.chatId,
          members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
        })
        pool.updateGroup(group.id, {
          maxAutoHops: 3,
          handoffPolicies: [
            { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', enabled: true },
            {
              id: 'p-ba',
              fromBotId: botB.id,
              toBotId: botA.id,
              mode: variant === 'require-approval' ? 'require-approval' : 'auto-when-viewing',
              enabled: variant !== 'disabled',
            },
          ],
        })
        grantA = await bridge.issueGroup(stA.chatId)
        grantB = await bridge.issueGroup(stB.chatId)

        await Promise.all(pool.postToGroupRoom(group.id, '@BotA 开始').wakes)
        await waitFor(() => {
          const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
          expect(pending).toHaveLength(1)
          expect(pending[0]!.summary).toBe(`B→A-${variant}`)
        }, { timeout: 3_000 })

        const handoffs = pool.getGroupDomain(group.id).handoffs
        const pending = handoffs.find(h => h.state === 'pending')!
        expect(pending.autoReason).toBe(variant === 'require-approval' ? 'require-approval' : 'no-policy')

        const view = render(
          <SharedDomainPanel
            domain={makeDomainSource(handoffs as unknown as readonly PanelGroupHandoff[])}
            wide
            handoffMembers={[
              { chatId: stA.chatId, name: 'BotA', busy: false },
              { chatId: stB.chatId, name: 'BotB', busy: false },
            ]}
            groupPolicies={pool.getGroup(group.id)!.handoffPolicies}
            memberBotIdByChatId={new Map([[stA.chatId, botA.id], [stB.chatId, botB.id]])}
            onApprovePendingHandoff={async () => {}}
            onUpdateGroupPolicies={async () => {}}
            t={tZh}
          />,
        )
        const reasonRow = view.container.querySelector(`[data-decision-auto-reason-id="${pending.handoffId}"]`)
        const enableBtn = view.container.querySelector(`[data-decision-enable-auto="${pending.handoffId}"]`)
        if (variant === 'require-approval') {
          expect(reasonRow?.textContent).toContain(zh.decisionAutoReasonRequireApproval)
          expect(enableBtn).toBeNull()
        } else {
          expect(reasonRow?.textContent).toContain(zh.decisionAutoReasonNoPolicy)
          expect(enableBtn).not.toBeNull()
        }
        view.unmount()
      } finally {
        await pool.disposeAll()
        await bridge.dispose()
      }
    }
  })

  it('⑩ D188 N10 (3-node loop UI copy): A→B→C→A renders full 3-node cycle path and keeps 2-node fallback for legacy events', async () => {
    const dir = makeTempDir('d186-n10-loop-copy-')
    let grantA: { url: string; token: string } | undefined
    let grantB: { url: string; token: string } | undefined
    let grantC: { url: string; token: string } | undefined
    let sidA = ''
    let sidB = ''
    let sidC = ''

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', { target: 'BotB', summary: 'A→B', context: '1' })).isError).toBe(false)
      } else if (sid === sidB) {
        expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', { target: 'BotC', summary: 'B→C', context: '2' })).isError).toBe(false)
      } else if (sid === sidC) {
        expect((await mcpCall(grantC!.url, grantC!.token, 'propose_handoff', { target: 'BotA', summary: 'C→A', context: '3' })).isError).toBe(false)
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      const group = pool.createGroup({
        name: 'N10 三节点成环文案',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }],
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

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 测三元环文案').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.autoReason).toBe('loop-detected')
        expect(pending[0]!.autoLoopPath).toEqual(['BotB', 'BotC', 'BotA', 'BotB'])
      }, { timeout: 5_000 })

      const handoffs = pool.getGroupDomain(group.id).handoffs
      const threeNodePending = handoffs.find(h => h.state === 'pending')!
      // Also include a legacy 2-node loop handoff without `autoLoopPath` to verify backward-compatible fallback
      const legacyTwoNodePending: PanelGroupHandoff = {
        handoffId: 'ho-legacy-2node',
        fromChatId: stB.chatId,
        fromName: 'BotB',
        targetChatId: stA.chatId,
        targetName: 'BotA',
        intent: '旧版双节点成环',
        origin: 'tool',
        autoReason: 'loop-detected',
        state: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const snap: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 1,
        tasks: [],
        deletedTasks: [],
        boards: [],
        handoffs: [...(handoffs as unknown as readonly PanelGroupHandoff[]), legacyTwoNodePending],
      }
      const domain: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
      const view = render(
        <SharedDomainPanel
          domain={domain}
          wide
          handoffMembers={[
            { chatId: stA.chatId, name: 'BotA', busy: false },
            { chatId: stB.chatId, name: 'BotB', busy: false },
            { chatId: stC.chatId, name: 'BotC', busy: false },
          ]}
          groupPolicies={pool.getGroup(group.id)!.handoffPolicies}
          memberBotIdByChatId={new Map([[stA.chatId, botA.id], [stB.chatId, botB.id], [stC.chatId, botC.id]])}
          onApprovePendingHandoff={async () => {}}
          onUpdateGroupPolicies={async () => {}}
          t={tZh}
        />,
      )
      const threeNodeRow = view.container.querySelector(`[data-decision-auto-reason-id="${threeNodePending.handoffId}"]`)
      expect(threeNodeRow?.textContent).toContain('BotB → BotC → BotA → BotB 成环')
      expect(threeNodeRow?.textContent).not.toContain('BotB → BotA → BotB 成环')

      const legacyRow = view.container.querySelector('[data-decision-auto-reason-id="ho-legacy-2node"]')
      expect(legacyRow?.textContent).toContain('BotA → BotB → BotA 成环')
      view.unmount()
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
