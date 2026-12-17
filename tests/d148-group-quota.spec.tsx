// @vitest-environment jsdom
/**
 * D148 Group Context Popover Quota View mutation tests:
 * ① Codex group -> real UsageService data (plan / remaining / window / reset).
 * ② Kiro group -> "该后端无额度接口" + group spent ("已耗非剩余", TurnUsage + kiro session_usage credits) + where-to-check hint.
 * ③ Mixed group (2 kiro + 1 codex + 1 lingee) -> deduplicated by backend id with member names grouped.
 * ④ Active click only (opening context popover triggers 0 calls; clicking 查额度 triggers 1 read; clicking 刷新 triggers refresh=true).
 * ⑤ Configured backends NOT used by any member in the group NEVER appear.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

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
  IconArrowDownOutlineRegular: () => <svg data-icon="arrow-down" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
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
  Menu: ({ open, anchor, items, onSelect }: {
    open?: boolean; anchor?: ReactNode; items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]; onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? <div role="menu">{(items ?? []).map(i => i.type ? null : <button key={i.id} type="button" onClick={() => { onSelect?.(i.id) }}>{i.label}</button>)}</div> : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>,
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, children, footer }: { open?: boolean; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" data-modal="">{children}{footer}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { Context } from '@deepseek-ai/cordis'
import { AcpSessionPool } from '../src/pool.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { UsageService } from '../src/usage.ts'
import { GroupRoomLog } from '../src/bot-group-store.ts'
import { kiroSessionCredits } from '../src/connection.ts'
import type { AcpConnection } from '../src/connection.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import type {
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupQuotaResponse,
  PanelGroupRecord,
} from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeFakeConn(sessionId: string, opts: { readonly kiroCredits?: number } = {}): AcpConnection {
  let alive = true
  return {
    get sessionId() { return sessionId },
    get remoteSessionId() { return sessionId },
    get alive() { return alive },
    get kiroSessionCredits() { return opts.kiroCredits },
    async prompt() { return { output: 'ok', stopReason: 'completed' as const } },
    async steer() { return 'unsupported' as const },
    async cancel() {},
    async dispose() { alive = false },
  } as unknown as AcpConnection
}

describe('D148 Group Context Popover Quota View', () => {
  const dirs: string[] = []
  const pools: AcpSessionPool[] = []

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    for (const p of pools.splice(0)) await p.disposeAll()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('Host mutations ① ② ③ ⑤ + kiroSessionCredits: mixed group deduplicates backends, excludes unused backends, reads Codex via UsageService, accumulates spent + kiro credits', async () => {
    // kiro `_meta.kiro.session_usage` parser check
    expect(kiroSessionCredits({ kiro: { kind: 'session_usage', credits: 12.5 } })).toBe(12.5)
    expect(kiroSessionCredits({ kiro: { session_usage: { totalCredits: 4.25 } } })).toBe(4.25)
    expect(kiroSessionCredits({ kiro: { kind: 'context_usage', usagePercentage: 22 } })).toBeUndefined()

    const dir = mkdtempSync(join(tmpdir(), 'd148-host-'))
    dirs.push(dir)
    let nextSid = 0
    const pool = new AcpSessionPool({
      specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
      backends: new Map([
        ['kiro', { name: 'kiro', description: 'kiro-cli', protocol: 'acp', specBase: { command: 'kiro-cli', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } } }],
        ['codex', { name: 'codex', description: 'codex', protocol: 'codex', specBase: { command: 'codex', args: ['app-server'], permission: 'allow', spawn: () => { throw new Error('unused') } } }],
        ['lingee-cli', { name: 'lingee-cli', description: 'lingee-cli', protocol: 'acp', specBase: { command: 'lingee-cli', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } } }],
        ['agy', { name: 'agy', description: 'agy', protocol: 'acp', specBase: { command: 'agy', args: ['--experimental-acp'], permission: 'allow', spawn: () => { throw new Error('unused') } } }],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    vi.spyOn(pool as unknown as { connect: (...a: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async (backend: unknown) => {
        const sid = `rem-${++nextSid}`
        const name = typeof backend === 'string' ? backend : (backend as { name?: string })?.name
        return makeFakeConn(sid, { kiroCredits: name === 'kiro' ? 3.5 : undefined })
      },
    )

    const botK1 = pool.createBot({ name: '架构师', backend: 'kiro', defaultCwd: dir })
    const botK2 = pool.createBot({ name: '构建师', backend: 'kiro', defaultCwd: dir })
    const botCx = pool.createBot({ name: '审查官', backend: 'codex', defaultCwd: dir })
    const botLg = pool.createBot({ name: '灵基助手', backend: 'lingee-cli', defaultCwd: dir })
    const cK1 = (await pool.startBotChat(botK1.id, dir)).chatId
    const cK2 = (await pool.startBotChat(botK2.id, dir)).chatId
    const cCx = (await pool.startBotChat(botCx.id, dir)).chatId
    const cLg = (await pool.startBotChat(botLg.id, dir)).chatId

    const group = pool.createGroup({
      name: '混合群',
      members: [{ chatId: cK1 }, { chatId: cK2 }, { chatId: cCx }, { chatId: cLg }],
      hostChatId: cK1,
      defaultCwd: dir,
    })

    // Seed group log replies with TurnUsage tokens & kiro credits
    const roomLog = (pool as unknown as { groupLog: GroupRoomLog }).groupLog
    roomLog.append(group.id, {
      kind: 'reply',
      at: Date.now() - 10_000,
      inReplyToSeq: 1,
      chatId: cK1,
      authorName: '架构师',
      cwd: dir,
      turnSeq: 1,
      output: 'done 1',
      stopReason: 'completed',
      usage: { kind: 'percent', usedPercent: 25, cost: { amount: 2.0, currency: 'credits' } },
    })
    roomLog.append(group.id, {
      kind: 'reply',
      at: Date.now() - 5_000,
      inReplyToSeq: 1,
      chatId: cLg,
      authorName: '灵基助手',
      cwd: dir,
      turnSeq: 1,
      output: 'done 2',
      stopReason: 'completed',
      usage: { kind: 'tokens', used: 14_200, size: 128_000 },
    })

    // Fake Codex usage via UsageService
    const usageService = new UsageService(
      {
        backendList: () => pool.backendList(),
        withCodexUsage: async (_backend, read) => read({
          readAccount: async () => ({ account: { type: 'chatgpt', planType: 'pro' } }),
          readRateLimits: async () => ({
            rateLimits: {
              primary: { usedPercent: 32, windowDurationMins: 300, resetsAt: 1_800_000_000 },
            },
          }),
        } as unknown as AcpConnection),
      },
      () => 1_799_990_000_000,
    )
    const ctx = new Context()
    ;(ctx as unknown as { invocation: unknown }).invocation = { peer: { principal: { kind: 'owner' } } }
    const panel = new AcpResumePanelService(ctx, pool, usageService)
    const res = await panel.workbenchGroupQuota(group.id, false)

    // Mutation ③ + ⑤: 3 deduplicated backends (kiro, codex, lingee-cli); unused `agy` is EXCLUDED!
    expect(res.backends.map(b => b.backend)).toEqual(['kiro', 'codex', 'lingee-cli'])
    expect(res.backends.some(b => b.backend === 'agy')).toBe(false)

    // Mutation ②: kiro block groups both members, reports unsupported + live/logged credits (>= 7.0) + turns
    const kiroBlock = res.backends.find(b => b.backend === 'kiro')!
    expect(kiroBlock.memberNames).toEqual(['架构师', '构建师'])
    expect(kiroBlock.usage.status).toBe('unsupported')
    expect(kiroBlock.kind).toBe('kiro')
    expect(kiroBlock.spent.turns).toBe(1)
    expect(kiroBlock.spent.credits).toBeGreaterThanOrEqual(7.0)

    // Mutation ①: codex block returns real UsageService data
    const codexBlock = res.backends.find(b => b.backend === 'codex')!
    expect(codexBlock.usage.status).toBe('ok')
    expect(codexBlock.usage.plan).toBe('pro')
    expect(codexBlock.usage.remainingPercent).toBe(68)
    expect(codexBlock.usage.windowMins).toBe(300)

    // Lingee block reports token consumption
    const lingeeBlock = res.backends.find(b => b.backend === 'lingee-cli')!
    expect(lingeeBlock.kind).toBe('lingee')
    expect(lingeeBlock.spent.turns).toBe(1)
    expect(lingeeBlock.spent.tokens).toBe(14_200)
  })

  it('UI mutations ① ② ③ ④: active click only, view switch (← 返回 + 刷新), Codex data + non-API spent/hint', async () => {
    const now = Date.now()
    const quotaResponse: PanelGroupQuotaResponse = {
      groupId: 'grp-mix',
      fetchedAt: now,
      backends: [
        {
          backend: 'codex',
          label: 'Codex',
          kind: 'codex',
          memberNames: ['审查官'],
          usage: {
            backend: 'codex',
            protocol: 'codex',
            status: 'ok',
            plan: 'pro',
            usedPercent: 28,
            remainingPercent: 72,
            windowMins: 300,
            resetsAt: Math.floor((now + 3_600_000) / 1000),
            fetchedAt: now,
          },
          spent: { turns: 2, tokens: 18_500 },
        },
        {
          backend: 'kiro',
          label: 'Kiro CLI',
          kind: 'kiro',
          memberNames: ['架构师', '构建师'],
          usage: { backend: 'kiro', protocol: 'acp', status: 'unsupported', fetchedAt: now },
          spent: { turns: 5, credits: 12.5 },
        },
        {
          backend: 'lingee-cli',
          label: '灵基 CLI',
          kind: 'lingee',
          memberNames: ['灵基助手'],
          usage: { backend: 'lingee-cli', protocol: 'acp', status: 'unsupported', fetchedAt: now },
          spent: { turns: 3, tokens: 24_000 },
        },
      ],
    }
    const onReadGroupQuota = vi.fn(async (_groupId: string, _refresh?: boolean) => quotaResponse)

    const group: PanelGroupRecord = {
      id: 'grp-mix',
      name: '混合群',
      hostChatId: 'c1',
      members: [{ chatId: 'c1', joinedAt: 1 }, { chatId: 'c2', joinedAt: 2 }, { chatId: 'c3', joinedAt: 3 }],
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    }
    const bots: readonly PanelBotProfile[] = [
      { id: 'b1', name: '架构师', backend: 'kiro', defaultCwd: '/repo', createdAt: 1, updatedAt: 1 },
      { id: 'b2', name: '审查官', backend: 'codex', defaultCwd: '/repo', createdAt: 1, updatedAt: 1 },
      { id: 'b3', name: '灵基助手', backend: 'lingee-cli', defaultCwd: '/repo', createdAt: 1, updatedAt: 1 },
    ]
    const chats: readonly PanelChat[] = [
      { chatId: 'c1', botId: 'b1', backend: 'kiro', cwd: '/repo', createdAt: 1, lastUsedAt: 1, live: true, turnCount: 1, latestUsage: { kind: 'percent', usedPercent: 25 } },
      { chatId: 'c2', botId: 'b2', backend: 'codex', cwd: '/repo', createdAt: 1, lastUsedAt: 1, live: true, turnCount: 1, latestUsage: { kind: 'tokens', used: 10_000, size: 128_000 } },
      { chatId: 'c3', botId: 'b3', backend: 'lingee-cli', cwd: '/repo', createdAt: 1, lastUsedAt: 1, live: true, turnCount: 1, latestUsage: { kind: 'tokens', used: 8_000, size: 128_000 } },
    ]
    const roomSnap: GroupRoomSnapshot = { status: 'ready', entries: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      groupId: 'grp-mix',
      subscribe: () => () => {},
      getSnapshot: () => roomSnap,
      refresh: async () => {},
    }
    const detailSnap = { status: 'ready' as const, turns: [] }
    const detail: DetailSource = {
      chatId: 'c1',
      subscribe: () => () => {},
      getSnapshot: () => detailSnap,
      refresh: async () => {},
    }

    const { container } = render(
      createElement(GroupRoomView, {
        group,
        source: roomSource,
        chats,
        bots,
        tabVisible: true,
        sourceFor: () => detail,
        onPostMessage: async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] }),
        onReadGroupQuota,
        onOpenChat: () => {},
        onOpenGroupSettings: () => {},
        t,
      }),
    )

    // Opening context popover triggers ZERO quota calls (Mutation ④)
    const trigger = container.querySelector('[data-room-context-trigger]') as HTMLButtonElement
    expect(trigger).not.toBeNull()
    fireEvent.click(trigger)
    expect(onReadGroupQuota).not.toHaveBeenCalled()

    // Click right-top ghost button "查额度" -> switches to quota view and fetches ONCE (refresh=false)
    const openQuotaBtn = document.body.querySelector('[data-room-quota-open]') as HTMLButtonElement
    expect(openQuotaBtn).not.toBeNull()
    fireEvent.click(openQuotaBtn)
    await waitFor(() => {
      expect(onReadGroupQuota).toHaveBeenCalledTimes(1)
    })
    expect(onReadGroupQuota).toHaveBeenCalledWith('grp-mix', false)

    // Verify all 3 deduplicated backend blocks render with accurate content
    await waitFor(() => {
      expect(document.body.querySelector('[data-room-quota-backend="codex"]')).not.toBeNull()
    })
    const codexEl = document.body.querySelector('[data-room-quota-backend="codex"]')!
    expect(codexEl.textContent).toContain('pro')
    expect(codexEl.textContent).toContain('72%')

    const kiroEl = document.body.querySelector('[data-room-quota-backend="kiro"]')!
    expect(kiroEl.textContent).toContain('该后端无额度接口')
    expect(kiroEl.textContent).toContain('已耗非剩余')
    expect(kiroEl.textContent).toContain('12.5')
    expect(kiroEl.textContent).toContain('/usage')

    const lingeeEl = document.body.querySelector('[data-room-quota-backend="lingee-cli"]')!
    expect(lingeeEl.textContent).toContain('该后端无额度接口')
    expect(lingeeEl.textContent).toContain('灵基客户端')

    // Mutation ④: Click "刷新" -> invokes with refresh=true
    const refreshBtn = document.body.querySelector('[data-room-quota-refresh]') as HTMLButtonElement
    fireEvent.click(refreshBtn)
    await waitFor(() => {
      expect(onReadGroupQuota).toHaveBeenCalledTimes(2)
    })
    expect(onReadGroupQuota).toHaveBeenLastCalledWith('grp-mix', true)

    // Click "← 返回" -> returns to context list with ZERO extra calls
    const backBtn = document.body.querySelector('[data-room-quota-back]') as HTMLButtonElement
    fireEvent.click(backBtn)
    expect(document.body.querySelector('[data-room-context-member="c1"]')).not.toBeNull()
    expect(onReadGroupQuota).toHaveBeenCalledTimes(2)
  })
})
