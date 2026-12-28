// @vitest-environment jsdom
/**
 * D204 (2.4.2) · "需要你知道" 「知道了」同步消左列红点 + 细化报错原因 + 顶栏成员条固定入组顺序:
 *
 * 1. Host `dismissGroupAttention`: single/all dismissal persists `kind: 'attention-dismissed'`
 *    in `groups/<id>.jsonl`, survives restarts, stays invisible in room posts & MCP history,
 *    never removes `auto-handoff` records, and is idempotent.
 * 2. Host `errorAcknowledged` & re-alert: dismissing failure #1 clears `attentionCount` and
 *    marks `member.errorAcknowledged = true` while preserving the failed reply card; a NEW
 *    failure (#2) immediately resets `errorAcknowledged` and surfaces the new alert with
 *    its specific reason (`quota`, etc.).
 * 3. `SharedDomainPanel` UI: refined `member-error` copy (`额度不足` / `未登录` / `服务暂时不可用` /
 *    `服务版本不一致` / `不支持该附件` / fallback `执行出错`), ghost 「知道了」 on alert cards,
 *    header 「全部知道了」 only when > 1 alert, zero 「知道了」 on `auto-handoff`, zero form controls.
 * 4. `MainMonitor` left-rail red-dot sync & `stuck` safety: acknowledged error clears group row
 *    red dot (letting sibling running blue dot show through) and member mini-avatar red dot;
 *    live `stuck: true` is NEVER suppressed.
 * 5. `GroupRoomView` top-bar badge sync: acknowledged `quota`/`error` member clears yellow `?`
 *    / red badge on top-bar chip & dropdown item.
 * 6. D204-B stable header order: `orderRoomHeaderMembers` preserves exact join order regardless
 *    of running/unread; clicking a green unread chip clears unread in place without moving chips.
 *
 * @module dsh-acp-resume/tests/d204-dismiss-attention-and-stable-header.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const scrollToIndexSpy = vi.fn()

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
      scrollToIndex: scrollToIndexSpy,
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
  TextArea: ({ value, onChange, ...rest }: Record<string, unknown>) =>
    <textarea value={String(value ?? '')} onChange={onChange as never} {...rest} />,
  ToolBlock: ({ title, children }: { title?: ReactNode; children?: ReactNode }) => <div>{title}{children}</div>,
}))

import { Context } from '@deepseek-ai/cordis'
import {
  buildGroupRoomDeltaResource,
  formatReadRoomPosts,
  formatSearchGroup,
  GroupRoomLog,
} from '../src/bot-group-store.ts'
import type { BackendStatusSnapshot } from '../src/backend-status.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { AcpSessionPool } from '../src/pool.ts'
import type { TurnLog } from '../src/turn-log.ts'
import { GroupRoomView, orderRoomHeaderMembers } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { groupEqual } from '../src/client/workbench-source.ts'
import { zh } from '../src/client/locales.ts'
import type {
  DetailSource,
  FeatureStore,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupAttentionNotice,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  PanelTranslate,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'
import * as groupSeenStorage from '../src/client/group-seen-storage.ts'

const t: PanelTranslate = (key, params) => {
  let out = (zh as Record<string, string>)[key] ?? key
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  scrollToIndexSpy.mockReset()
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function makeFakePool(storageDir: string): AcpSessionPool {
  let nextRemote = 0
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'reject',
      spawn: () => { throw new Error('unused') },
    },
    registryPath: join(storageDir, 'registry.json'),
    idleTimeoutMs: 60_000,
  })
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_backend: unknown, _cwd: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `remote-${++nextRemote}`
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async () => ({ output: 'ok', stopReason: 'completed' as const }),
        steer: async () => ({ outcome: 'injected' as const }),
        cancel: async () => {},
        dispose: async () => {},
      }
    },
  )
  return pool
}

function makeDomainSource(notices: readonly PanelGroupAttentionNotice[]): GroupDomainSourceFace {
  const snap: GroupDomainSnapshot = {
    status: 'ready',
    tasks: [],
    deletedTasks: [],
    boards: [],
    handoffs: [],
    userAsks: [],
    attentionNotices: notices,
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

const IDLE_DETAIL_SNAP = { status: 'ready' as const, turns: [], total: 0, hasMore: false }
const idleDetailSource: DetailSource = {
  getSnapshot: () => IDLE_DETAIL_SNAP,
  subscribe: () => () => {},
  refresh: async () => {},
  loadOlder: async () => {},
  reset: () => {},
}

function makeChat(overrides: Partial<PanelChat> & { chatId: string; botId: string }): PanelChat {
  return {
    cwd: '/tmp/ws',
    direct: true,
    active: true,
    busy: false,
    lastActive: 1_700_000_000_000,
    ...overrides,
  }
}

describe('D204 · 「需要你知道」「知道了」同步消红点 + 细化报错原因 + 顶栏固定顺序', () => {
  it('① Host dismissGroupAttention: persists across restarts, filters alert notices, preserves auto-handoff, stays invisible to room posts & MCP', async () => {
    const dir = makeTempDir('d204-host-')
    const pool = makeFakePool(dir)
    try {
      const botA = pool.createBot({ name: '问题分析', purpose: '分析问题', defaultCwd: dir })
      const botB = pool.createBot({ name: '架构设计', purpose: '设计架构', defaultCwd: dir })
      const group = pool.createGroup({ name: '日常工作', defaultCwd: dir })
      pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      const memA = await pool.addGroupBot(group.id, botA.id)
      const memB = await pool.addGroupBot(group.id, botB.id)
      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog

      const now = Date.now()
      const post1 = log.append(group.id, { kind: 'post', author: 'user', at: now - 3000, text: '查一下这个问题', mentions: [memA.chatId] })
      const err1 = log.append(group.id, {
        kind: 'reply',
        at: now - 2000,
        inReplyToSeq: post1.seq,
        chatId: memA.chatId,
        authorName: '问题分析',
        cwd: dir,
        turnSeq: 1,
        stopReason: 'error',
        output: '',
        error: 'quota',
      })
      const abort1 = log.append(group.id, {
        kind: 'reply',
        at: now - 1000,
        inReplyToSeq: post1.seq,
        chatId: memB.chatId,
        authorName: '架构设计',
        cwd: dir,
        turnSeq: 1,
        stopReason: 'cancelled',
        output: '',
      })
      log.append(group.id, {
        kind: 'handoff',
        at: now - 600,
        handoffId: 'ho-auto-1',
        sourceReplySeq: abort1.seq,
        fromChatId: memB.chatId,
        fromName: '架构设计',
        targetChatId: memA.chatId,
        targetName: '问题分析',
        intent: 'handoff',
        summary: '交接复查',
        state: 'pending',
        origin: 'tool',
        approvalMode: 'manual',
        hopCount: 0,
      })
      log.append(group.id, {
        kind: 'handoff',
        at: now - 500,
        handoffId: 'ho-auto-1',
        sourceReplySeq: abort1.seq,
        fromChatId: memB.chatId,
        fromName: '架构设计',
        targetChatId: memA.chatId,
        targetName: '问题分析',
        intent: 'handoff',
        summary: '交接复查',
        state: 'approved',
        origin: 'tool',
        approvalMode: 'auto-policy',
        policyId: 'pol-1',
        hopCount: 0,
        resolvedBy: 'policy',
        resolvedAt: now - 500,
      })

      const project = (p: AcpSessionPool) => p.projectGroup(p.listGroups().find(g => g.id === group.id)!)
      const beforeDomain = pool.getGroupDomain(group.id)
      expect(beforeDomain.attentionNotices.map(n => n.id)).toContain(`err:${memA.chatId}:${err1.seq}`)
      expect(beforeDomain.attentionNotices.map(n => n.id)).toContain(`abort:${memB.chatId}:${abort1.seq}`)
      const errNotice = beforeDomain.attentionNotices.find(n => n.id === `err:${memA.chatId}:${err1.seq}`)
      expect(errNotice?.summary).toBe('quota')
      expect(project(pool).attentionCount).toBe(2)

      // Dismiss single quota error notice
      const res1 = pool.dismissGroupAttention(group.id, [`err:${memA.chatId}:${err1.seq}`])
      expect(res1.dismissedIds).toEqual([`err:${memA.chatId}:${err1.seq}`])

      // Idempotent repeat -> no-op
      const resRepeat = pool.dismissGroupAttention(group.id, [`err:${memA.chatId}:${err1.seq}`])
      expect(resRepeat.dismissedIds).toEqual([])

      // Group projection sets `errorAcknowledged: true` ONLY on memA
      const projected1 = project(pool)
      expect(projected1.attentionCount).toBe(1)
      expect(projected1.members.find(m => m.chatId === memA.chatId)?.errorAcknowledged).toBe(true)
      expect(projected1.members.find(m => m.chatId === memB.chatId)?.errorAcknowledged).toBeUndefined()

      // Dismiss all remaining alerts -> auto-handoff stays!
      const resAll = pool.dismissGroupAttention(group.id)
      expect(resAll.dismissedIds).toEqual([`abort:${memB.chatId}:${abort1.seq}`])
      const afterAll = pool.getGroupDomain(group.id)
      expect(afterAll.attentionNotices.every(n => n.kind === 'auto-handoff')).toBe(true)
      expect(afterAll.attentionNotices.length).toBe(1)
      expect(project(pool).attentionCount ?? 0).toBe(0)

      // `attention-dismissed` NEVER leaks into room posts or MCP helpers
      const roomEntries = pool.readGroupPosts(group.id)
      expect(roomEntries.some(e => e.kind === 'attention-dismissed')).toBe(false)
      expect(roomEntries.some(e => e.kind === 'reply' && e.seq === err1.seq)).toBe(true)
      const rawEntries = log.read(group.id)
      expect(rawEntries.some(e => e.kind === 'attention-dismissed')).toBe(true)
      const mcpSnap = {
        groupId: group.id,
        groupName: group.name,
        defaultCwd: dir,
        selfChatId: memA.chatId,
        selfName: '问题分析',
        selfCwd: dir,
        peers: [{ chatId: memA.chatId, name: '问题分析', cwd: dir }],
        roomPosts: rawEntries,
        readPeerTurns: () => [],
      }
      expect(formatReadRoomPosts(mcpSnap, { limit: 100 })).not.toContain('attention-dismissed')
      expect(formatSearchGroup(mcpSnap, { query: `err:${memA.chatId}`, limit: 20 })).not.toContain('attention-dismissed')
      const delta = buildGroupRoomDeltaResource({
        group: projected1,
        target: { name: '问题分析', chatId: memA.chatId, cwd: dir },
        peers: mcpSnap.peers,
        deltaPosts: rawEntries,
      })
      const deltaText = delta.type === 'resource' && 'text' in delta.resource ? delta.resource.text : ''
      expect(deltaText).not.toContain('attention-dismissed')

      // Cross-restart persistence: brand new pool instance reads persisted `attention-dismissed`
      const pool2 = makeFakePool(dir)
      try {
        const g2 = project(pool2)
        expect(g2.attentionCount ?? 0).toBe(0)
        expect(g2.members.find(m => m.chatId === memA.chatId)?.errorAcknowledged).toBe(true)
        const d2 = pool2.getGroupDomain(group.id)
        expect(d2.attentionNotices.every(n => n.kind === 'auto-handoff')).toBe(true)
      } finally {
        await pool2.disposeAll()
      }
    } finally {
      await pool.disposeAll()
    }
  })

  it('② Host re-alert: after dismissing failure #1, a NEW failure #2 immediately resets errorAcknowledged and re-lights attentionCount', async () => {
    const dir = makeTempDir('d204-realert-')
    const pool = makeFakePool(dir)
    try {
      const botA = pool.createBot({ name: '问题分析', purpose: '分析', defaultCwd: dir })
      const group = pool.createGroup({ name: '日常工作', defaultCwd: dir })
      pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })
      const memA = await pool.addGroupBot(group.id, botA.id)
      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog

      const post1 = log.append(group.id, { kind: 'post', author: 'user', at: 1000, text: '第一轮', mentions: [memA.chatId] })
      const err1 = log.append(group.id, {
        kind: 'reply',
        at: 2000,
        inReplyToSeq: post1.seq,
        chatId: memA.chatId,
        authorName: '问题分析',
        cwd: dir,
        turnSeq: 1,
        stopReason: 'error',
        output: '',
        error: 'quota',
      })

      const project = () => pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!)
      pool.dismissGroupAttention(group.id, [`err:${memA.chatId}:${err1.seq}`])
      expect(project().attentionCount ?? 0).toBe(0)
      expect(project().members[0]?.errorAcknowledged).toBe(true)

      // New failure on a subsequent turn (generic `turn-failed` + `errorDetails.reason: 'login-required'`)
      const post2 = log.append(group.id, { kind: 'post', author: 'user', at: 5000, text: '第二轮', mentions: [memA.chatId] })
      const err2 = log.append(group.id, {
        kind: 'reply',
        at: 6000,
        inReplyToSeq: post2.seq,
        chatId: memA.chatId,
        authorName: '问题分析',
        cwd: dir,
        turnSeq: 2,
        stopReason: 'error',
        output: '',
        error: 'turn-failed',
        errorDetails: { reason: 'login-required' },
      })

      const gAfter = project()
      expect(gAfter.attentionCount).toBe(1)
      expect(gAfter.members[0]?.errorAcknowledged).toBeUndefined()
      const domainAfter = pool.getGroupDomain(group.id)
      expect(domainAfter.attentionNotices.map(n => n.id)).toEqual([`err:${memA.chatId}:${err2.seq}`])
      expect(domainAfter.attentionNotices[0]?.summary).toBe('login-required')
    } finally {
      await pool.disposeAll()
    }
  })

  it('③ SharedDomainPanel UI: refined error reasons, per-item 「知道了」, header 「全部知道了」 (>1 alerts), untouched auto-handoff, zero form controls', async () => {
    const onDismiss = vi.fn(async () => {})
    const notices: PanelGroupAttentionNotice[] = [
      { id: 'err:c1:1', kind: 'member-error', at: 1000, chatId: 'c1', authorName: '问题分析', summary: 'quota', postSeq: 1 },
      { id: 'err:c2:2', kind: 'member-error', at: 2000, chatId: 'c2', authorName: '调研员', summary: 'auth-required', postSeq: 2 },
      { id: 'err:c3:3', kind: 'member-error', at: 3000, chatId: 'c3', authorName: '复验官', summary: 'upstream-unavailable', postSeq: 3 },
      { id: 'err:c4:4', kind: 'member-error', at: 4000, chatId: 'c4', authorName: '发布员', summary: 'service-version-mismatch', postSeq: 4 },
      { id: 'err:c5:5', kind: 'member-error', at: 5000, chatId: 'c5', authorName: '附件员', summary: 'file-unsupported-backend', postSeq: 5 },
      { id: 'err:c6:6', kind: 'member-error', at: 6000, chatId: 'c6', authorName: '兜底员', summary: 'unknown-boom', postSeq: 6 },
      { id: 'auto:1', kind: 'auto-handoff', at: 7000, authorName: '架构 → 调研', summary: '自动交接', postSeq: 7 },
    ]
    const { container, rerender } = render(
      <SharedDomainPanel
        domain={makeDomainSource(notices)}
        wide
        onDismissAttention={onDismiss}
        t={t}
      />,
    )

    // Refined error copy
    expect(container.querySelector('[data-attention-notice="err:c1:1"]')?.textContent).toContain('问题分析 额度不足')
    expect(container.querySelector('[data-attention-notice="err:c2:2"]')?.textContent).toContain('调研员 未登录')
    expect(container.querySelector('[data-attention-notice="err:c3:3"]')?.textContent).toContain('复验官 服务暂时不可用')
    expect(container.querySelector('[data-attention-notice="err:c4:4"]')?.textContent).toContain('发布员 服务版本不一致')
    expect(container.querySelector('[data-attention-notice="err:c5:5"]')?.textContent).toContain('附件员 不支持该附件')
    expect(container.querySelector('[data-attention-notice="err:c6:6"]')?.textContent).toContain('兜底员 执行出错')

    // D101-B read-only invariant: zero form controls inside SharedDomainPanel
    expect(container.querySelectorAll('input, textarea, select')).toHaveLength(0)

    // Alert notices have 「知道了」, auto-handoff does NOT
    expect(container.querySelector('[data-attention-dismiss="err:c1:1"]')?.textContent).toBe('知道了')
    expect(container.querySelector('[data-attention-dismiss="auto:1"]')).toBeNull()

    // >1 alerts -> header 「全部知道了」 visible
    const dismissAllBtn = container.querySelector<HTMLButtonElement>('[data-attention-dismiss-all]')
    expect(dismissAllBtn).not.toBeNull()
    expect(dismissAllBtn?.textContent).toBe('全部知道了')

    // Click single 「知道了」
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-attention-dismiss="err:c1:1"]')!)
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalledWith(['err:c1:1'])
    })

    // Click 「全部知道了」
    fireEvent.click(dismissAllBtn!)
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalledWith(undefined)
    })

    // When only 1 alert remains, 「全部知道了」 disappears
    rerender(
      <SharedDomainPanel
        domain={makeDomainSource([notices[0]!, notices[6]!])}
        wide
        onDismissAttention={onDismiss}
        t={t}
      />,
    )
    expect(container.querySelector('[data-attention-dismiss-all]')).toBeNull()
    expect(container.querySelector('[data-attention-dismiss="err:c1:1"]')).not.toBeNull()
  })

  it('④ MainMonitor left-rail red-dot sync & stuck safety: acknowledged error clears group/avatar red dot (exposing sibling blue running), while live stuck stays red', () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '问题分析', purpose: '分析', createdAt: 1, updatedAt: 1 },
      { id: 'bot-b', name: '架构设计', purpose: '设计', createdAt: 2, updatedAt: 2 },
    ]
    const makeChats = (stuckA: boolean): PanelChat[] => [
      makeChat({
        chatId: 'chat-a',
        botId: 'bot-a',
        attention: 'warning',
        latestTurn: { seq: 1, at: 1000, stopReason: 'error', error: 'turn-failed', errorDetails: { reason: 'quota' } },
        ...(stuckA ? { busy: true, inFlight: { startedAt: 1000, message: 'hi', stuck: true, silentMs: 600_000 } } : {}),
      }),
      makeChat({
        chatId: 'chat-b',
        botId: 'bot-b',
        busy: true,
        inFlight: { startedAt: 2000, message: 'work' },
      }),
    ]
    const makeState = (group: PanelGroupRecord): WorkbenchStateSourceFace => {
      const snap: WorkbenchStateSnapshot = { status: 'ready', bots, groups: [group] }
      return {
        getSnapshot: () => snap,
        subscribe: () => () => {},
        refresh: async () => {},
      }
    }
    const featureSnap = {
      status: 'ready' as const,
      features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' as const },
    }
    const features: FeatureStore = {
      getSnapshot: () => featureSnap,
      subscribe: () => () => {},
    }
    const makeGroup = (ack: boolean): PanelGroupRecord => ({
      id: 'grp-1',
      name: '日常工作',
      defaultCwd: '/tmp/ws',
      hostChatId: 'chat-b',
      attentionCount: ack ? 0 : 1,
      members: [
        { chatId: 'chat-a', displayName: '问题分析', ...(ack ? { errorAcknowledged: true as const } : {}) },
        { chatId: 'chat-b', displayName: '架构设计' },
      ],
      createdAt: 1,
      updatedAt: 1,
    })
    const emptyRoomSnap: GroupRoomSnapshot = { status: 'ready', entries: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => emptyRoomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      domain: makeDomainSource([]),
    }

    // Before acknowledging: group row has red dot AND chat-a avatar has error state
    const unackedSnap = { status: 'ready' as const, chats: makeChats(false), teams: [] }
    const makeUseChats = (snap: typeof unackedSnap) =>
      (<S,>(selector?: (state: typeof unackedSnap) => S) => (selector ? selector(snap) : snap)) as never

    const { container, rerender } = render(
      <MainMonitor
        useChats={makeUseChats(unackedSnap)}
        features={features}
        sourceFor={() => idleDetailSource}
        workbenchState={makeState(makeGroup(false))}
        groupRoomSourceFor={() => roomSource}
        t={t}
      />,
    )
    expect(container.querySelector('[data-group-attention-dot="grp-1"]')).not.toBeNull()
    expect(container.querySelector('[data-group-avatar="chat-a"]')?.getAttribute('data-group-avatar-state')).toBe('error')

    // After acknowledging: group row red dot is GONE, sibling running blue dot shows through, chat-a avatar is idle!
    rerender(
      <MainMonitor
        useChats={makeUseChats(unackedSnap)}
        features={features}
        sourceFor={() => idleDetailSource}
        workbenchState={makeState(makeGroup(true))}
        groupRoomSourceFor={() => roomSource}
        t={t}
      />,
    )
    expect(container.querySelector('[data-group-attention-dot="grp-1"]')).toBeNull()
    expect(container.querySelector('[data-group-signal-slot="grp-1"] [data-rail-signal="ongoing"]')).not.toBeNull()
    expect(container.querySelector('[data-group-avatar="chat-a"]')?.getAttribute('data-group-avatar-state')).toBe('idle')

    // Live stuck turn MUST NEVER be suppressed even if errorAcknowledged is present!
    const stuckSnap = { status: 'ready' as const, chats: makeChats(true), teams: [] }
    rerender(
      <MainMonitor
        useChats={makeUseChats(stuckSnap)}
        features={features}
        sourceFor={() => idleDetailSource}
        workbenchState={makeState(makeGroup(true))}
        groupRoomSourceFor={() => roomSource}
        t={t}
      />,
    )
    expect(container.querySelector('[data-group-stuck-dot="grp-1"]')).not.toBeNull()
  })

  it('⑤ GroupRoomView top-bar badge sync: acknowledged quota error clears yellow `?` badge on top-bar chip', () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '问题分析', purpose: '分析', createdAt: 1, updatedAt: 1 },
    ]
    const chats: PanelChat[] = [
      makeChat({
        chatId: 'chat-a',
        botId: 'bot-a',
        attention: 'warning',
        latestTurn: { seq: 1, at: 1000, stopReason: 'error', error: 'turn-failed', errorDetails: { reason: 'quota' } },
      }),
    ]
    const makeGroup = (ack: boolean): PanelGroupRecord => ({
      id: 'grp-1',
      name: '日常工作',
      defaultCwd: '/tmp/ws',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: '问题分析', ...(ack ? { errorAcknowledged: true as const } : {}) }],
      createdAt: 1,
      updatedAt: 1,
    })
    const emptySnap5: GroupRoomSnapshot = { status: 'ready', entries: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => emptySnap5,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      domain: makeDomainSource([]),
    }

    const { container, rerender } = render(
      <GroupRoomView
        group={makeGroup(false)}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelector('[data-room-member-group="chat-a"] [data-bot-avatar-badge="needs-you"]')).not.toBeNull()

    rerender(
      <GroupRoomView
        group={makeGroup(true)}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelector('[data-room-member-group="chat-a"] [data-bot-avatar-badge="needs-you"]')).toBeNull()
    expect(container.querySelector('[data-room-member-group="chat-a"] [data-bot-avatar-badge="error"]')).toBeNull()
  })

  it('⑥ D204-B fixed join-order header: clicking a green unread chip clears unread in place without moving any chip', async () => {
    // Pure helper preserves exact join order regardless of running / unread
    const ordered = orderRoomHeaderMembers(
      [
        { id: 'a', r: false, u: false },
        { id: 'b', r: false, u: true },
        { id: 'c', r: true, u: false },
        { id: 'd', r: false, u: true },
      ],
      m => m.r,
      m => m.u,
    )
    expect(ordered.map(m => m.id)).toEqual(['a', 'b', 'c', 'd'])

    const bots: PanelBotProfile[] = [
      { id: 'bot-1', name: '成员一', purpose: '', createdAt: 1, updatedAt: 1 },
      { id: 'bot-2', name: '成员二', purpose: '', createdAt: 2, updatedAt: 2 },
      { id: 'bot-3', name: '成员三', purpose: '', createdAt: 3, updatedAt: 3 },
    ]
    const chats: PanelChat[] = [
      makeChat({ chatId: 'chat-1', botId: 'bot-1' }),
      makeChat({ chatId: 'chat-2', botId: 'bot-2' }),
      makeChat({ chatId: 'chat-3', botId: 'bot-3' }),
    ]
    const group: PanelGroupRecord = {
      id: 'grp-stable',
      name: '固定顺序组',
      defaultCwd: '/tmp/ws',
      hostChatId: 'chat-1',
      members: [
        { chatId: 'chat-1', displayName: '成员一' },
        { chatId: 'chat-2', displayName: '成员二' },
        { chatId: 'chat-3', displayName: '成员三' },
      ],
      createdAt: 1,
      updatedAt: 1,
    }
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1000, text: 'p1', mentions: ['成员二'] },
      { kind: 'reply', seq: 2, at: 1100, inReplyToSeq: 1, chatId: 'chat-2', authorName: '成员二', cwd: '/tmp/ws', turnSeq: 1, stopReason: 'completed', output: 'reply-2' },
      { kind: 'post', seq: 3, at: 2000, text: 'p2', mentions: ['成员三'] },
      { kind: 'reply', seq: 4, at: 2100, inReplyToSeq: 3, chatId: 'chat-3', authorName: '成员三', cwd: '/tmp/ws', turnSeq: 1, stopReason: 'completed', output: 'reply-3' },
      { kind: 'post', seq: 5, at: 3000, text: 'p3', mentions: ['成员一'] },
      { kind: 'reply', seq: 6, at: 3100, inReplyToSeq: 5, chatId: 'chat-1', authorName: '成员一', cwd: '/tmp/ws', turnSeq: 1, stopReason: 'completed', output: 'reply-1' },
    ]
    const memberKey = (groupSeenStorage as Record<string, unknown>)['GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY'] as string
    // Pre-mark chat-1 & chat-3 seen, leave chat-2 unread (seq 2 > seen 1)
    localStorage.setItem(memberKey, JSON.stringify({ 'grp-stable': { 'chat-1': 6, 'chat-2': 1, 'chat-3': 4 } }))

    const snap: GroupRoomSnapshot = { status: 'ready', group, entries, hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      domain: makeDomainSource([]),
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => idleDetailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Place scroll viewport at bottom so chat-2's early card (seq 2) is off-screen unread
    const scroller = container.querySelector<HTMLElement>('[data-room-scroll]')!
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1800 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 1500 })
    fireEvent.scroll(scroller)

    await waitFor(() => {
      expect(container.querySelector('[data-room-member-unread="chat-2"]')).not.toBeNull()
    })

    // Order BEFORE click: strictly join order ['chat-1', 'chat-2', 'chat-3'] (NOT ['chat-2', 'chat-1', 'chat-3']!)
    const beforeOrder = [...container.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
      .map(el => el.getAttribute('data-room-member-pill'))
    expect(beforeOrder).toEqual(['chat-1', 'chat-2', 'chat-3'])

    // Click unread chip chat-2 -> locates card, then scroll card into view to clear unread
    fireEvent.click(container.querySelector<HTMLElement>('[data-room-member-pill="chat-2"]')!)
    expect(scrollToIndexSpy).toHaveBeenCalled()

    // Scroll to top where seq 2 lives -> unread clears, AND chip order stays IDENTICAL!
    act(() => {
      scroller.scrollTop = 0
      fireEvent.scroll(scroller)
    })
    await waitFor(() => {
      expect(container.querySelector('[data-room-member-unread="chat-2"]')).toBeNull()
    })
    const afterOrder = [...container.querySelectorAll<HTMLElement>('[data-room-member-pill]')]
      .map(el => el.getAttribute('data-room-member-pill'))
    expect(afterOrder).toEqual(['chat-1', 'chat-2', 'chat-3'])
  })

  it('⑦ D205 M1 · F01 classification parity: reconnect-failed quota/upstream & needs-login align between left stream and right rail', async () => {
    const dir = makeTempDir('d205-m1-')
    const pool = makeFakePool(dir)
    try {
      const botA = pool.createBot({ name: '重连额度员', purpose: '分析', defaultCwd: dir })
      const botB = pool.createBot({ name: '未登录员', purpose: '调研', defaultCwd: dir })
      const group = pool.createGroup({ name: '口径对齐群', defaultCwd: dir })
      const memA = await pool.addGroupBot(group.id, botA.id)
      const memB = await pool.addGroupBot(group.id, botB.id)

      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog
      const turnLog = (pool as unknown as { turnLog: TurnLog }).turnLog
      const now = Date.now()
      const post1 = log.append(group.id, { kind: 'post', author: 'user', at: now - 5000, text: '试跑', mentions: [memA.chatId, memB.chatId] })

      // (a) Generic `turn-failed` reply + `reconnect-failed` within 15s containing a quota message
      turnLog.append(memA.chatId, {
        kind: 'event',
        at: now - 2500,
        event: 'reconnect-failed',
        error: 'HTTP 429: quota exceeded for this billing period',
      })
      const errA = log.append(group.id, {
        kind: 'reply',
        at: now - 2000,
        inReplyToSeq: post1.seq,
        chatId: memA.chatId,
        authorName: '重连额度员',
        cwd: dir,
        turnSeq: 0,
        stopReason: 'error',
        output: '',
        error: 'turn-failed',
      })

      // (b) Generic `turn-failed` reply on a chat whose backend snapshot reports `needs-login`
      const errB = log.append(group.id, {
        kind: 'reply',
        at: now - 1000,
        inReplyToSeq: post1.seq,
        chatId: memB.chatId,
        authorName: '未登录员',
        cwd: dir,
        turnSeq: 0,
        stopReason: 'error',
        output: '',
        error: 'turn-failed',
      })

      let currentBackendSnap: BackendStatusSnapshot = {
        checking: false,
        dispatchEnabled: true,
        backends: [{ id: 'default', label: 'Default', configured: true, compatibility: 'supported', readiness: 'ready' }],
      }
      const ctx = new Context()
      Object.defineProperty(ctx, 'invocation', {
        get: () => ({ peer: { principal: { kind: 'owner' } } }),
        configurable: true,
      })
      const panel = new AcpResumePanelService(ctx, pool, undefined, {
        snapshot: () => currentBackendSnap,
        check: async () => currentBackendSnap,
      } as never)

      // Check (a): reconnect-failed quota -> BOTH left stream and right rail classify as `quota`!
      const postsA = panel.workbenchGroupPosts(group.id)
      const domainA = panel.workbenchGroupDomain(group.id)
      const streamErrA = postsA.entries.find(e => e.kind === 'reply' && e.seq === errA.seq)
      const railErrA = domainA.attentionNotices?.find(n => n.id === `err:${memA.chatId}:${errA.seq}`)
      expect(streamErrA?.kind === 'reply' ? streamErrA.error : undefined).toBe('quota')
      expect(railErrA?.summary).toBe('quota')

      // Check (b): backendStatus reports `needs-login` -> BOTH left stream and right rail classify as `auth-required`!
      currentBackendSnap = {
        checking: false,
        dispatchEnabled: false,
        backends: [{ id: 'default', label: 'Default', configured: true, compatibility: 'supported', readiness: 'needs-login', reason: 'login-required' }],
      }
      const postsB = panel.workbenchGroupPosts(group.id)
      const domainB = panel.workbenchGroupDomain(group.id)
      const streamErrB = postsB.entries.find(e => e.kind === 'reply' && e.seq === errB.seq)
      const railErrB = domainB.attentionNotices?.find(n => n.id === `err:${memB.chatId}:${errB.seq}`)
      expect(streamErrB?.kind === 'reply' ? streamErrB.error : undefined).toBe('auth-required')
      expect(railErrB?.summary).toBe('auth-required')
    } finally {
      await pool.disposeAll()
    }
  })

  it('⑧ D205 L2 + L4-a · errorAcknowledged survives idle-released events, clears on same-ms newer turn, and scopes timestamp fallback to turnSeq===0', async () => {
    const dir = makeTempDir('d205-l2-l4a-')
    const pool = makeFakePool(dir)
    try {
      const botA = pool.createBot({ name: '甲', purpose: '测试', defaultCwd: dir })
      const botB = pool.createBot({ name: '乙', purpose: '测试', defaultCwd: dir })
      const group = pool.createGroup({ name: '精度组', defaultCwd: dir })
      const memA = await pool.addGroupBot(group.id, botA.id)
      const memB = await pool.addGroupBot(group.id, botB.id)
      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog
      const turnLog = (pool as unknown as { turnLog: TurnLog }).turnLog
      const project = () => pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!)

      const t0 = 1_798_400_000_000
      const post1 = log.append(group.id, { kind: 'post', author: 'user', at: t0 - 1000, text: '触发', mentions: [memA.chatId, memB.chatId] })

      // Member A: turn #1 fails at `t0`, user clicks 「知道了」
      turnLog.append(memA.chatId, {
        kind: 'turn',
        startedAt: t0 - 500,
        at: t0,
        message: '触发',
        output: '',
        stopReason: 'error',
        freshSession: false,
      })
      const errA = log.append(group.id, {
        kind: 'reply',
        at: t0,
        inReplyToSeq: post1.seq,
        chatId: memA.chatId,
        authorName: '甲',
        cwd: dir,
        turnSeq: 1,
        stopReason: 'error',
        output: '',
        error: 'quota',
      })
      pool.dismissGroupAttention(group.id, [`err:${memA.chatId}:${errA.seq}`])
      expect(project().members.find(m => m.chatId === memA.chatId)?.errorAcknowledged).toBe(true)

      // L4-a: Non-turn `idle-released` event at `t0 + 60_000` MUST NOT clear `errorAcknowledged`!
      turnLog.append(memA.chatId, {
        kind: 'event',
        at: t0 + 60_000,
        event: 'idle-released',
      })
      expect(project().members.find(m => m.chatId === memA.chatId)?.errorAcknowledged).toBe(true)

      // L2: Brand-new turn #2 occurring in the EXACT SAME millisecond (`at: t0`, `seq: 2 > turnSeq: 1`) MUST clear `errorAcknowledged`!
      turnLog.append(memA.chatId, {
        kind: 'turn',
        startedAt: t0,
        at: t0,
        message: '直聊同毫秒新轮',
        output: '',
        stopReason: 'error',
        freshSession: false,
      })
      expect(project().members.find(m => m.chatId === memA.chatId)?.errorAcknowledged).toBeUndefined()

      // L2 positive branch: Member B had an earlier turn #1 (`at: t0 - 500`), then a wake failure (`turnSeq: 0`, `at: t0`)
      turnLog.append(memB.chatId, {
        kind: 'turn',
        startedAt: t0 - 800,
        at: t0 - 500,
        message: '旧轮',
        output: 'ok',
        stopReason: 'completed',
        freshSession: false,
      })
      const errB = log.append(group.id, {
        kind: 'reply',
        at: t0,
        inReplyToSeq: post1.seq,
        chatId: memB.chatId,
        authorName: '乙',
        cwd: dir,
        turnSeq: 0,
        stopReason: 'error',
        output: '',
        error: 'quota',
      })
      pool.dismissGroupAttention(group.id, [`err:${memB.chatId}:${errB.seq}`])
      expect(project().members.find(m => m.chatId === memB.chatId)?.errorAcknowledged).toBe(true)

      // A later turn on Member B (`at: t0 + 1`) clears `errorAcknowledged`
      turnLog.append(memB.chatId, {
        kind: 'turn',
        startedAt: t0 + 1,
        at: t0 + 1,
        message: '新轮',
        output: '',
        stopReason: 'error',
        freshSession: false,
      })
      expect(project().members.find(m => m.chatId === memB.chatId)?.errorAcknowledged).toBeUndefined()
    } finally {
      await pool.disposeAll()
    }
  })

  it('⑨ D205 L3 · dismiss-all with >64 active alerts chunks disk persistence and matches returned dismissedIds across restart', async () => {
    const dir = makeTempDir('d205-l3-batch-')
    const pool = makeFakePool(dir)
    try {
      const group = pool.createGroup({ name: '大群告警', defaultCwd: dir })
      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog
      const now = Date.now()
      const chatIds: string[] = []
      const post = log.append(group.id, { kind: 'post', author: 'user', at: now - 10_000, text: '群发', mentions: [] })

      for (let i = 0; i < 68; i += 1) {
        const bot = pool.createBot({ name: `Bot-${i}`, purpose: '压测', defaultCwd: dir })
        const mem = await pool.addGroupBot(group.id, bot.id)
        chatIds.push(mem.chatId)
        log.append(group.id, {
          kind: 'reply',
          at: now - 5_000 + i,
          inReplyToSeq: post.seq,
          chatId: mem.chatId,
          authorName: `Bot-${i}`,
          cwd: dir,
          turnSeq: 1,
          stopReason: 'error',
          output: '',
          error: 'quota',
        })
      }

      expect(pool.getGroupDomain(group.id).attentionNotices).toHaveLength(68)
      const res = pool.dismissGroupAttention(group.id)
      expect(res.dismissedIds).toHaveLength(68)
      expect(pool.getGroupDomain(group.id).attentionNotices).toHaveLength(0)

      // Restart pool from disk -> ALL 68 dismissals survived (not silently truncated at 64!)
      const pool2 = makeFakePool(dir)
      try {
        expect(pool2.getGroupDomain(group.id).attentionNotices).toHaveLength(0)
        const projected = pool2.projectGroup(pool2.listGroups().find(g => g.id === group.id)!)
        expect(projected.attentionCount ?? 0).toBe(0)
        expect(projected.members.every(m => m.errorAcknowledged === true)).toBe(true)
      } finally {
        await pool2.disposeAll()
      }
    } finally {
      await pool.disposeAll()
    }
  })

  it('⑩ D205 L4-b + L4-c · groupEqual detects errorAcknowledged flip & workbenchDismissGroupAttention enforces owner-only auth', async () => {
    // L4-b: groupEqual MUST return false when `errorAcknowledged` toggles
    const baseGroup: PanelGroupRecord = {
      id: 'grp-eq',
      name: '比对组',
      defaultCwd: '/tmp/ws',
      hostChatId: 'c1',
      members: [{ chatId: 'c1', displayName: '甲' }],
      createdAt: 1,
      updatedAt: 1,
    }
    const ackedGroup: PanelGroupRecord = {
      ...baseGroup,
      members: [{ chatId: 'c1', displayName: '甲', errorAcknowledged: true }],
    }
    expect(groupEqual(baseGroup, ackedGroup)).toBe(false)
    expect(groupEqual(ackedGroup, { ...ackedGroup, members: [{ chatId: 'c1', displayName: '甲', errorAcknowledged: true }] })).toBe(true)

    // L4-c: Panel RPC `workbenchDismissGroupAttention` denies non-owner principal and allows owner
    const dir = makeTempDir('d205-l4c-auth-')
    const pool = makeFakePool(dir)
    try {
      const botA = pool.createBot({ name: '鉴权Bot', purpose: '测试', defaultCwd: dir })
      const group = pool.createGroup({ name: '鉴权群', defaultCwd: dir })
      const memA = await pool.addGroupBot(group.id, botA.id)
      const log = (pool as unknown as { groupLog: GroupRoomLog }).groupLog
      const post = log.append(group.id, { kind: 'post', author: 'user', at: 1000, text: 'hi', mentions: [memA.chatId] })
      const err = log.append(group.id, {
        kind: 'reply',
        at: 2000,
        inReplyToSeq: post.seq,
        chatId: memA.chatId,
        authorName: '鉴权Bot',
        cwd: dir,
        turnSeq: 1,
        stopReason: 'error',
        output: '',
        error: 'quota',
      })

      let principalKind: string = 'viewer'
      const ctx = new Context()
      Object.defineProperty(ctx, 'invocation', {
        get: () => ({ peer: { principal: { kind: principalKind } } }),
        configurable: true,
      })
      const panel = new AcpResumePanelService(ctx, pool)

      // Non-owner rejected & zero persistence written
      expect(() => panel.workbenchDismissGroupAttention(group.id, [`err:${memA.chatId}:${err.seq}`])).toThrow()
      expect(log.read(group.id).some(e => e.kind === 'attention-dismissed')).toBe(false)

      // Owner succeeds
      principalKind = 'owner'
      const ok = panel.workbenchDismissGroupAttention(group.id, [`err:${memA.chatId}:${err.seq}`])
      expect(ok.dismissedIds).toEqual([`err:${memA.chatId}:${err.seq}`])
      expect(log.read(group.id).some(e => e.kind === 'attention-dismissed')).toBe(true)
    } finally {
      await pool.disposeAll()
    }
  })
})
