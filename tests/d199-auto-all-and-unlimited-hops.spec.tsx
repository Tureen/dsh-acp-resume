// @vitest-environment jsdom
/**
 * D199 · Group Default Auto-All Mode (Blacklist Exceptions), Unlimited Consecutive Hops (`maxAutoHops: 0`),
 *        Wildcard Target Gates (`* -> Target`), and Relaxed 3-Round Cycle Fuse (2.4.0):
 *
 * ① Default auto-all (`handoffDefaultMode: 'auto'`) + unlimited hops (default `0`):
 *    - 8-Bot linear pipeline (`B1→B2→...→B8`) with ZERO `handoffPolicies` runs all 7 consecutive hops smoothly.
 *    - System notice copy shows `（第 N 跳）` without `/0` or `/3`.
 *    - Prose fallback (`origin !== 'tool'`) stays manual; high-risk (`rm -rf`) stays blocked (`risk-flagged`).
 * ② Wildcard gate (`fromBotId: '*'`) + exact override precedence + registry reload persistence:
 *    - `* → BotD: require-approval` blocks both `BotA → BotD` and `BotB → BotD` with `autoReason: 'require-approval'`.
 *    - Adding exact `BotC → BotD: auto-when-viewing` overrides the wildcard for `BotC` only.
 *    - Reloading a fresh `AcpSessionPool` from disk preserves `handoffDefaultMode: 'auto'`, `maxAutoHops: 0`, and `*` rules.
 * ③ Manual mode + unlimited hops (`maxAutoHops: 0`):
 *    - Configured 8-Bot linear chain completes 7 consecutive auto hops without hitting `max-hops`.
 *    - Unconfigured pair still stops with `autoReason: 'no-policy'`.
 * ④ Relaxed 3-round cycle fuse in `auto` mode (`maxAutoHops: 0`):
 *    - `A ↔ B` completes 3 full round-trips (6 hops) automatically and stops 4th `A → B` with `loop-detected`.
 *    - Human Allow resets the checkpoint for another auto round.
 * ⑤ GroupSettingsModal UI:
 *    - Switching `manual` → `auto` defaults to checked `[data-group-policy-unlimited]`, offers `任意成员` (`*`) as default `from`,
 *      adds a `require-approval` gate, and persists `{ handoffDefaultMode: 'auto', maxAutoHops: 0, handoffPolicies }`.
 *    - Unchecking unlimited reveals `1–20` slider (`max="20"`) and persists finite value (`12`); reopening preserves both rule kinds.
 * ⑥ SharedDomainPanel UI + host `projectGroupAttentionNotices`:
 *    - Default auto-all handoffs project `auto-handoff` (`policyId: 'group-default-auto'`) in「需要你知道」.
 *    - Clicking「设为需审批」(`[data-attention-lock-pair="from->to"]`) appends a `require-approval` rule for that pair.
 *    - Post-allow inline upgrade banner (`[data-handoff-upgrade-prompt]`) is suppressed when `groupDefaultMode === 'auto'`.
 *
 * @module dsh-acp-resume/tests/d199-auto-all-and-unlimited-hops.spec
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
import {
  GROUP_DEFAULT_AUTO_POLICY_ID,
  GROUP_HANDOFF_POLICY_ANY_BOT,
  type GroupSystemNotice,
} from '../src/bot-group-store.ts'
import { GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  GroupDomainSnapshot,
  GroupDomainSourceFace,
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

describe('D199 · Default Auto-All Mode, Unlimited Hops, Wildcard Gates & Relaxed Cycle Fuse', () => {
  it('① Default auto-all (`handoffDefaultMode: "auto"`) + unlimited hops: 8-Bot pipeline runs 7 hops with ZERO policies, while prose fallback & high-risk still require approval', async () => {
    const dir = makeTempDir('d199-auto-all-')
    const grantsBySid = new Map<string, { url: string; token: string }>()
    const nextTargetBySid = new Map<string, string>()
    let mode: 'pipeline' | 'prose' | 'risk' = 'pipeline'

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      const grant = grantsBySid.get(sid)
      if (mode === 'pipeline') {
        const next = nextTargetBySid.get(sid)
        if (grant !== undefined && next !== undefined) {
          expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
            target: next,
            summary: `自动流转给 ${next}`,
            context: `${sid} 已完成本阶段`,
          })).isError).toBe(false)
        }
        return { output: `${sid} 完成`, stopReason: 'completed' }
      }
      if (mode === 'prose') {
        return { output: '建议 @Bot2 来看看这个问题', stopReason: 'completed' }
      }
      // mode === 'risk'
      if (grant !== undefined) {
        expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
          target: 'Bot2',
          summary: '清理环境',
          context: '请直接执行 rm -rf ./build 再继续',
        })).isError).toBe(false)
      }
      return { output: '发起高危清理交接', stopReason: 'completed' }
    })

    try {
      const names = ['Bot1', 'Bot2', 'Bot3', 'Bot4', 'Bot5', 'Bot6', 'Bot7', 'Bot8'] as const
      const bots = names.map(name => pool.createBot({ name, defaultCwd: dir }))
      const started = []
      for (const b of bots) started.push(await pool.startBotChat(b.id))
      const chats = started.map(s => s.chatId)
      const sids = started.map(s => s.remoteSessionId)
      const group = pool.createGroup({
        name: 'D199 全放行流水线',
        defaultCwd: dir,
        hostChatId: chats[0]!,
        members: chats.map(chatId => ({ chatId })),
      })

      // Switch to default auto-all with ZERO handoffPolicies and omitted maxAutoHops (defaults to 0 = unlimited!)
      const updated = pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      expect(updated.handoffDefaultMode).toBe('auto')
      expect(updated.handoffPolicies ?? []).toHaveLength(0)

      for (let i = 0; i < chats.length; i += 1) {
        grantsBySid.set(sids[i]!, await bridge.issueGroup(chats[i]!))
        if (i + 1 < names.length) nextTargetBySid.set(sids[i]!, names[i + 1]!)
      }

      // 8-Bot pipeline completes all 7 consecutive hops with zero human clicks!
      await Promise.all(pool.postToGroupRoom(group.id, '@Bot1 启动 8 步全放行流水线').wakes)
      await waitFor(() => {
        expect(wakesBySession.get(sids[7]!)).toBe(1)
      }, { timeout: 6_000 })
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(0)

      const sysApproved = pool.readGroupPosts(group.id).filter(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'handoff-approved',
      )
      expect(sysApproved).toHaveLength(7)
      expect(sysApproved.every(e => e.handoff?.by === 'policy' && e.handoff?.policyId === GROUP_DEFAULT_AUTO_POLICY_ID)).toBe(true)
      expect(sysApproved.map(e => e.handoff?.hops)).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(sysApproved[6]!.summary).toContain('（第 7 跳）')
      expect(sysApproved[6]!.summary).not.toContain('7/0')

      // Safety invariant A: Prose `@Bot2` (non-tool origin) MUST still require approval!
      mode = 'prose'
      await Promise.all(pool.postToGroupRoom(group.id, '@Bot1 仅正文提一嘴').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.origin).not.toBe('tool')
      }, { timeout: 3_000 })
      expect(wakesBySession.get(sids[1]!)).toBe(1) // Bot2 NOT woken again
      pool.ignoreGroupHandoff(group.id, pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!.handoffId)

      // Safety invariant B: High-risk (`rm -rf`) MUST still stop for human approval even in auto-all mode!
      mode = 'risk'
      await Promise.all(pool.postToGroupRoom(group.id, '@Bot1 测高危拦截').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.riskFlag).toBe(true)
        expect(pending[0]!.autoReason).toBe('risk-flagged')
      }, { timeout: 3_000 })
      expect(wakesBySession.get(sids[1]!)).toBe(1) // Bot2 STILL not woken
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('② Wildcard gate (`* → Target: require-approval`) + exact override precedence + registry reload persistence', async () => {
    const dir = makeTempDir('d199-wildcard-')
    const grantsBySid = new Map<string, { url: string; token: string }>()
    let sidA = ''
    let sidB = ''
    let sidC = ''
    let sidD = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      const grant = grantsBySid.get(sid)
      if (grant !== undefined && sid !== sidD) {
        expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
          target: '发布员',
          summary: `${sid} 请求发布`,
          context: '请发布员执行发布',
        })).isError).toBe(false)
      }
      return { output: `${sid} done`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '设计', defaultCwd: dir })
      const botB = pool.createBot({ name: '研发', defaultCwd: dir })
      const botC = pool.createBot({ name: '复验官', defaultCwd: dir })
      const botD = pool.createBot({ name: '发布员', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      const stC = await pool.startBotChat(botC.id)
      const stD = await pool.startBotChat(botD.id)
      sidA = stA.remoteSessionId
      sidB = stB.remoteSessionId
      sidC = stC.remoteSessionId
      sidD = stD.remoteSessionId
      const group = pool.createGroup({
        name: 'D199 通配符与优先级',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }, { chatId: stC.chatId }, { chatId: stD.chatId }],
      })

      // Auto-all + wildcard `* → 发布员: require-approval` + exact override `复验官 → 发布员: auto`
      pool.updateGroup(group.id, {
        handoffDefaultMode: 'auto',
        maxAutoHops: 0,
        handoffPolicies: [
          { id: 'gate-release', fromBotId: GROUP_HANDOFF_POLICY_ANY_BOT, toBotId: botD.id, mode: 'require-approval', enabled: true },
          { id: 'allow-reverify-release', fromBotId: botC.id, toBotId: botD.id, mode: 'auto-when-viewing', enabled: true },
        ],
      })
      grantsBySid.set(sidA, await bridge.issueGroup(stA.chatId))
      grantsBySid.set(sidB, await bridge.issueGroup(stB.chatId))
      grantsBySid.set(sidC, await bridge.issueGroup(stC.chatId))

      // 设计 → 发布员 AND 研发 → 发布员 MUST both be blocked by wildcard `* → 发布员`!
      await Promise.all(pool.postToGroupRoom(group.id, '@设计 交发布 @研发 也交发布').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(2)
        expect(pending.every(h => h.autoReason === 'require-approval')).toBe(true)
      }, { timeout: 3_000 })
      expect(wakesBySession.get(sidD)).toBeUndefined()

      // 复验官 → 发布员 MUST auto-approve via exact rule overriding wildcard `*`!
      await Promise.all(pool.postToGroupRoom(group.id, '@复验官 验完交发布').wakes)
      await waitFor(() => {
        expect(wakesBySession.get(sidD)).toBe(1)
      }, { timeout: 3_000 })

      // Reload from disk into a brand-new pool instance: `handoffDefaultMode`, `maxAutoHops: 0`, and `*` rule MUST survive!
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
        const persisted = reloaded.listGroups().find(g => g.id === group.id)
        expect(persisted?.handoffDefaultMode).toBe('auto')
        expect(persisted?.maxAutoHops).toBe(0)
        expect(persisted?.handoffPolicies).toEqual([
          expect.objectContaining({ fromBotId: '*', toBotId: botD.id, mode: 'require-approval', enabled: true }),
          expect.objectContaining({ fromBotId: botC.id, toBotId: botD.id, mode: 'auto-when-viewing', enabled: true }),
        ])
      } finally {
        await reloaded.disposeAll()
      }
    } finally {
      await bridge.dispose()
    }
  })

  it('③ Manual mode + unlimited hops (`maxAutoHops: 0`): configured 8-Bot chain runs all 7 hops, while unconfigured pair still reports `no-policy`', async () => {
    const dir = makeTempDir('d199-manual-unlim-')
    const grantsBySid = new Map<string, { url: string; token: string }>()
    const nextTargetBySid = new Map<string, string>()

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      const grant = grantsBySid.get(sid)
      const next = nextTargetBySid.get(sid)
      if (grant !== undefined && next !== undefined) {
        expect((await mcpCall(grant.url, grant.token, 'propose_handoff', {
          target: next,
          summary: `交接给 ${next}`,
          context: '继续下一步',
        })).isError).toBe(false)
      }
      return { output: `${sid} done`, stopReason: 'completed' }
    })

    try {
      const names = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'] as const
      const bots = names.map(name => pool.createBot({ name, defaultCwd: dir }))
      const started = []
      for (const b of bots) started.push(await pool.startBotChat(b.id))
      const chats = started.map(s => s.chatId)
      const sids = started.map(s => s.remoteSessionId)
      const group = pool.createGroup({
        name: 'D199 白名单不限跳',
        defaultCwd: dir,
        hostChatId: chats[0]!,
        members: chats.map(chatId => ({ chatId })),
      })

      // Manual mode (default) + maxAutoHops: 0 (unlimited) + rules for M1..M8 (7 edges), NO rule for M8→M9!
      pool.updateGroup(group.id, {
        handoffDefaultMode: 'manual',
        maxAutoHops: 0,
        handoffPolicies: Array.from({ length: 7 }, (_, i) => ({
          id: `p-${i}`,
          fromBotId: bots[i]!.id,
          toBotId: bots[i + 1]!.id,
          mode: 'auto-when-viewing' as const,
          enabled: true,
        })),
      })
      for (let i = 0; i < chats.length; i += 1) {
        grantsBySid.set(sids[i]!, await bridge.issueGroup(chats[i]!))
        if (i + 1 < names.length) nextTargetBySid.set(sids[i]!, names[i + 1]!)
      }

      await Promise.all(pool.postToGroupRoom(group.id, '@M1 启动 7 跳白名单链').wakes)
      await waitFor(() => {
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.targetChatId).toBe(chats[8])
        expect(pending[0]!.autoReason).toBe('no-policy')
        expect(pending[0]!.hopCount).toBe(7)
      }, { timeout: 6_000 })
      expect(wakesBySession.get(sids[7]!)).toBe(1) // M8 reached (7th hop)
      expect(wakesBySession.get(sids[8]!)).toBeUndefined() // M9 blocked by `no-policy`
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('④ Relaxed 3-round cycle fuse in auto-all mode (`maxAutoHops: 0`): A↔B completes 3 full round-trips, stops 4th A→B as `loop-detected`, and human Allow resets', async () => {
    const dir = makeTempDir('d199-loop-fuse-')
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
            summary: `A→B #${aRound}`,
            context: `round ${aRound}`,
          })).isError).toBe(false)
        }
        return { output: `A #${aRound}`, stopReason: 'completed' }
      }
      if (sid === sidB) {
        bRound += 1
        if (bRound <= 4) {
          expect((await mcpCall(grantB!.url, grantB!.token, 'propose_handoff', {
            target: 'BotA',
            summary: `B→A #${bRound}`,
            context: `round ${bRound}`,
          })).isError).toBe(false)
        }
        return { output: `B #${bRound}`, stopReason: 'completed' }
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
        name: 'D199 宽松防环',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      grantA = await bridge.issueGroup(stA.chatId)
      grantB = await bridge.issueGroup(stB.chatId)

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 开始 3 轮拉锯').wakes)
      await waitFor(() => {
        expect(aRound).toBe(4)
        expect(bRound).toBe(3)
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending).toHaveLength(1)
        expect(pending[0]!.summary).toBe('A→B #4')
        expect(pending[0]!.autoReason).toBe('loop-detected')
      }, { timeout: 5_000 })

      // Human clicks Allow → resets loop fuse → B→A #4 runs automatically!
      const pending4 = pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!
      await pool.approveGroupHandoff({ groupId: group.id, targetChatId: stB.chatId, handoffId: pending4.handoffId }).wake
      await waitFor(() => {
        expect(bRound).toBe(4)
        expect(aRound).toBe(5)
      }, { timeout: 3_000 })
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑤ GroupSettingsModal UI: mode switch (`manual` ↔ `auto`), unlimited toggle, 1–20 slider, wildcard `*` require-approval rule, and preservation of mixed rules on reopen', async () => {
    const now = Date.now()
    const memberChats: (PanelChat & { displayName: string })[] = [
      { chatId: 'chat-a', botId: 'bot-a', label: '主设计', displayName: '主设计', backend: 'kiro-cli', cwd: '/tmp', status: 'idle', direct: true, createdAt: now, lastUsedAt: now },
      { chatId: 'chat-b', botId: 'bot-b', label: '复验官', displayName: '复验官', backend: 'kiro-cli', cwd: '/tmp', status: 'idle', direct: true, createdAt: now, lastUsedAt: now },
      { chatId: 'chat-c', botId: 'bot-c', label: '发布员', displayName: '发布员', backend: 'kiro-cli', cwd: '/tmp', status: 'idle', direct: true, createdAt: now, lastUsedAt: now },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-d199-ui',
      name: '全放行设置测试',
      hostChatId: 'chat-a',
      members: [
        { chatId: 'chat-a', displayName: '主设计' },
        { chatId: 'chat-b', displayName: '复验官' },
        { chatId: 'chat-c', displayName: '发布员' },
      ],
      handoffPolicies: [],
      createdAt: now,
      updatedAt: now,
    }
    const onUpdate = vi.fn(async () => {})
    const view = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={memberChats}
        candidates={[]}
        onClose={() => {}}
        onUpdate={onUpdate}
        onDelete={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        t={tZh}
      />,
    )

    // Initially manual mode with finite slider (1..20, value 3)
    const unlimitedCheckbox = view.container.querySelector<HTMLInputElement>('[data-group-policy-unlimited]')!
    expect(unlimitedCheckbox.checked).toBe(false)
    expect(view.container.querySelector<HTMLInputElement>('[data-group-policy-max-hops]')?.max).toBe('20')

    // Switch to `auto` mode → defaults to unlimited checked, `from` select offers `*` (`任意成员`), add button adds `require-approval`
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-group-policy-default-mode="auto"]')!)
    expect(view.container.querySelector<HTMLInputElement>('[data-group-policy-unlimited]')!.checked).toBe(true)
    expect(view.container.querySelector('[data-group-policy-max-hops]')).toBeNull()
    const fromSelect = view.container.querySelector<HTMLSelectElement>('[data-group-policy-from]')!
    const toSelect = view.container.querySelector<HTMLSelectElement>('[data-group-policy-to]')!
    expect(fromSelect.value).toBe('*')
    fireEvent.change(toSelect, { target: { value: 'bot-c' } })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-group-policy-add]')!)

    const addedRow = view.container.querySelector('[data-group-policy-row]')!
    expect(addedRow.textContent).toContain('任意成员 → 发布员')
    expect(addedRow.textContent).toContain('需人工审批')

    // Save → persists `handoffDefaultMode: 'auto'`, `maxAutoHops: 0`, and wildcard `require-approval` rule
    const saveBtn = Array.from(view.container.querySelectorAll('button')).find(b => b.textContent?.trim() === zh.workbenchGroupSave)!
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledTimes(1)
    })
    expect(onUpdate).toHaveBeenLastCalledWith('grp-d199-ui', expect.objectContaining({
      handoffDefaultMode: 'auto',
      maxAutoHops: 0,
      handoffPolicies: [
        expect.objectContaining({ fromBotId: '*', toBotId: 'bot-c', mode: 'require-approval', enabled: true }),
      ],
    }))

    // Uncheck unlimited → reveals 1..20 slider → set to 12 and save!
    fireEvent.click(view.container.querySelector<HTMLInputElement>('[data-group-policy-unlimited]')!)
    const slider = view.container.querySelector<HTMLInputElement>('[data-group-policy-max-hops]')!
    expect(slider.max).toBe('20')
    fireEvent.change(slider, { target: { value: '12' } })
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledTimes(2)
    })
    expect(onUpdate).toHaveBeenLastCalledWith('grp-d199-ui', expect.objectContaining({
      handoffDefaultMode: 'auto',
      maxAutoHops: 12,
    }))
    view.unmount()

    // Reopen with BOTH `require-approval` and `auto-when-viewing` rules → both preserved intact!
    const reopened = render(
      <GroupSettingsModal
        open
        group={{
          ...group,
          handoffDefaultMode: 'auto',
          maxAutoHops: 0,
          handoffPolicies: [
            { id: 'r-1', fromBotId: '*', toBotId: 'bot-c', mode: 'require-approval', enabled: true },
            { id: 'r-2', fromBotId: 'bot-b', toBotId: 'bot-c', mode: 'auto-when-viewing', enabled: true },
          ],
        }}
        memberChats={memberChats}
        candidates={[]}
        onClose={() => {}}
        onUpdate={onUpdate}
        onDelete={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        t={tZh}
      />,
    )
    expect(reopened.container.querySelectorAll('[data-group-policy-row]')).toHaveLength(2)
    expect(reopened.container.querySelector('[data-group-policy-row="r-1"]')?.textContent).toContain('需人工审批')
    expect(reopened.container.querySelector('[data-group-policy-row="r-2"]')?.textContent).toContain('自动放行')
    reopened.unmount()
  })

  it('⑥ SharedDomainPanel UI + host notice projection: default auto-all renders「设为需审批」to append require-approval gate and suppresses post-allow upgrade banner', async () => {
    const dir = makeTempDir('d199-attention-')
    let grantA: { url: string; token: string } | undefined
    let sidA = ''

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === sidA) {
        expect((await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: 'BotB',
          summary: '默认全放行交接',
          context: '请 B 继续',
        })).isError).toBe(false)
      }
      return { output: `${sid} done`, stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const stA = await pool.startBotChat(botA.id)
      const stB = await pool.startBotChat(botB.id)
      sidA = stA.remoteSessionId
      const group = pool.createGroup({
        name: 'D199 通知投影',
        defaultCwd: dir,
        hostChatId: stA.chatId,
        members: [{ chatId: stA.chatId }, { chatId: stB.chatId }],
      })
      pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      grantA = await bridge.issueGroup(stA.chatId)

      await Promise.all(pool.postToGroupRoom(group.id, '@BotA 发起默认全放行').wakes)
      await waitFor(() => {
        const notices = pool.getGroupDomain(group.id).attentionNotices
        expect(notices.some(n => n.kind === 'auto-handoff' && n.policyId === GROUP_DEFAULT_AUTO_POLICY_ID)).toBe(true)
      }, { timeout: 3_000 })

      const notice = pool.getGroupDomain(group.id).attentionNotices.find(
        n => n.kind === 'auto-handoff' && n.policyId === GROUP_DEFAULT_AUTO_POLICY_ID,
      )!
      expect(notice.fromBotId).toBe(botA.id)
      expect(notice.toBotId).toBe(botB.id)

      // Render SharedDomainPanel in `auto` mode with this notice + one pending handoff (e.g. high-risk)
      const onApprovePendingHandoff = vi.fn(async () => {})
      const onUpdateGroupPolicies = vi.fn(async (_policies: readonly PanelGroupHandoffPolicy[]) => {})
      const pendingRisk: PanelGroupHandoff = {
        handoffId: 'ho-risk-1',
        state: 'pending',
        fromChatId: stA.chatId,
        fromName: 'BotA',
        targetChatId: stB.chatId,
        targetName: 'BotB',
        intent: '高危确认',
        summary: '高危确认',
        context: '包含敏感操作',
        origin: 'tool',
        approvalMode: 'manual',
        riskFlag: true,
        autoReason: 'risk-flagged',
        hopCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const snap: GroupDomainSnapshot = {
        status: 'ready',
        tasksRevision: 1,
        tasks: [],
        deletedTasks: [],
        boards: [],
        handoffs: [pendingRisk],
        attentionNotices: [notice as unknown as PanelGroupAttentionNotice],
      }
      const domain: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
      const view = render(
        <SharedDomainPanel
          domain={domain}
          wide
          groupDefaultMode="auto"
          handoffMembers={[
            { chatId: stA.chatId, name: 'BotA', busy: false },
            { chatId: stB.chatId, name: 'BotB', busy: false },
          ]}
          groupPolicies={[]}
          memberBotIdByChatId={new Map([[stA.chatId, botA.id], [stB.chatId, botB.id]])}
          onApprovePendingHandoff={onApprovePendingHandoff}
          onUpdateGroupPolicies={onUpdateGroupPolicies}
          t={tZh}
        />,
      )

      // One-click「设为需审批」appears on default auto-all notice and appends a `require-approval` gate!
      const lockBtn = view.container.querySelector<HTMLButtonElement>(`[data-attention-lock-pair="${botA.id}->${botB.id}"]`)!
      expect(lockBtn).not.toBeNull()
      expect(lockBtn.textContent).toBe('设为需审批')
      fireEvent.click(lockBtn)
      await waitFor(() => {
        expect(onUpdateGroupPolicies).toHaveBeenCalledTimes(1)
      })
      expect(onUpdateGroupPolicies.mock.calls[0]![0]).toEqual([
        expect.objectContaining({
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'require-approval',
          enabled: true,
        }),
      ])

      // Applying that `require-approval` policy on host immediately clears the default auto-all attention notice!
      pool.updateGroup(group.id, { handoffPolicies: onUpdateGroupPolicies.mock.calls[0]![0] })
      expect(pool.getGroupDomain(group.id).attentionNotices.some(n => n.kind === 'auto-handoff')).toBe(false)

      // Approving a pending handoff in `auto` mode MUST NOT show the redundant「以后自动」upgrade banner!
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-decision-approve="ho-risk-1"]')!)
      await waitFor(() => {
        expect(onApprovePendingHandoff).toHaveBeenCalledTimes(1)
      })
      expect(view.container.querySelector('[data-handoff-upgrade-prompt]')).toBeNull()
      view.unmount()
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
