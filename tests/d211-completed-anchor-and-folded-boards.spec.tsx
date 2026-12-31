// @vitest-environment jsdom
/**
 * D211 · Bottom-Right Anchor Unread-Completed Radar (click -> Direct Chat) & Default-Collapsed Boards/Memory (2.7.0):
 * 1. Host `AcpSessionPool.projectGroup`: projects memory-only `latestCompletedReplySeq` & `latestCompletedReplyAt`
 *    strictly for `stopReason === 'completed'` (never persisted to `registry.json`, never set when latest reply errored).
 * 2. `RunningBotAnchor` dual-state pill & popover: pure completed renders calm static green dot with ZERO glow;
 *    running + completed renders glowing dual pill; 3-tier sort (current -> other -> direct); >10 fold;
 *    per-row `✓` dismiss and header 「全部已读」.
 * 3. `MainMonitor` E2E: passive room scrolling NEVER clears completed Bots; top-bar has ZERO green unread borders;
 *    clicking a completed Bot in bottom-right enters Focus Direct immediately and clears it + left-rail green dot;
 *    single-row `✓` clears without navigating.
 * 4. `MainMonitor` E2E: expanding a Bot's reply card in Group Room clears that Bot from bottom-right immediately;
 *    re-running Bot moves into 「运行中」 with zero duplication in 「已完成」.
 * 5. `MainMonitor` E2E: ungrouped standalone direct Bot completions surface in bottom-right (excluding errored chats),
 *    clicking opens standalone direct chat & clears, and 「全部已读」 clears mixed group + direct items in one batch.
 * 6. `SharedDomainPanel`: Member Boards & Focus Bot Long-Term Memory default collapsed (unmounted DOM), expand on click,
 *    reset to collapsed when switching group/Bot, keep `groupRules` accessible as a standalone folded row, and auto-open
 *    on `highlighted: { kind: 'board' }`.
 * 7. `WorkbenchStateSource`: `groupEqual` detects `latestCompletedReplySeq` / `latestCompletedReplyAt` transitions.
 *
 * @module dsh-acp-resume/tests/d211-completed-anchor-and-folded-boards
 */
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode; onClick?: () => void; disabled?: boolean }) =>
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  ContextMeter: () => <span data-context-meter="" />,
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
  IconChevronRightOutlineRegular: () => <svg aria-hidden="true" />,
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
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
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
  TerminalBlock: ({ text }: { text?: string }) => <pre>{text ?? ''}</pre>,
  TextArea: ({ value, onChange, ...rest }: Record<string, unknown>) => <textarea value={String(value ?? '')} onChange={onChange as never} {...rest} />,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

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
      measure: () => {},
    }
  },
}))

import { MainContextBridge } from '../src/main-context-bridge.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { RunningBotAnchor, type CompletedBotAnchorItem, type RunningBotAnchorItem } from '../src/client/RunningBotAnchor.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { WorkbenchStateSource } from '../src/client/workbench-source.ts'
import { FONT_SIZE_MICRO } from '../src/client/panel-chrome.tsx'
import {
  DIRECT_BOT_SEEN_TURN_STORAGE_KEY,
  GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY,
  readDirectBotSeenTurns,
  readGroupMemberSeenSeqs,
} from '../src/client/group-seen-storage.ts'
import type {
  ChatsSnapshot,
  DetailSource,
  FeaturesSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_ACP = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const tZh: PanelTranslate = (key, params) =>
  zh[key].replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? ''))

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

async function waitUntil(pred: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

async function mcpCall(url: string, token: string, toolName: string, args: Record<string, unknown>): Promise<{ readonly isError: boolean; readonly text: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } }),
  })
  const payload = await res.json() as { result?: { isError?: boolean; content?: { text?: string }[] } }
  return {
    isError: payload.result?.isError === true,
    text: payload.result?.content?.[0]?.text ?? '',
  }
}

function makeTempDir(prefix = 'dsh-d211-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const readyFeatSnap = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' },
}
const readyFeaturesSource: FeaturesSource = {
  getSnapshot: () => readyFeatSnap,
  subscribe: () => () => {},
  refresh: async () => {},
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap = { status: 'ready' as const, chat, entries: [], hasMore: false, loadingMore: false, live: undefined }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => undefined as never,
  }
}

function makeRoomSource(group: PanelGroupRecord, entries: readonly PanelGroupRoomEntry[]): GroupRoomSourceFace {
  const snap = { status: 'ready' as const, group, entries, handoffs: [], hasMore: false }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadOlder: async () => {},
  }
}

afterEach(async () => {
  cleanup()
  localStorage.clear()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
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

describe('D211 · Bottom-Right Completed Anchor (click -> Direct Chat) & Default-Collapsed Boards/Memory', () => {
  it('① Host projectGroup projects memory-only latestCompletedReplySeq/At strictly for completed replies and never writes them to registry.json', async () => {
    const dir = makeTempDir('d211-host-')
    const regPath = join(dir, 'registry.json')
    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: `Mock (${name})`,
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
      specBase: makeSpec('ok', { MOCK_TEXT: '已完成实现' }).specBase,
      backends: new Map([
        ['ok', makeSpec('ok', { MOCK_TEXT: '已完成实现' })],
        ['err', makeSpec('err', { MOCK_PROMPT_ERROR: 'boom' })],
      ]),
      registryPath: regPath,
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: '成功员', backend: 'ok', defaultCwd: dir })
    const botB = pool.createBot({ name: '出错员', backend: 'err', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: '投影群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })

    // Before any replies: both members omit latestCompletedReplySeq
    const proj0 = pool.projectGroup(group)
    expect(proj0.members.every(m => m.latestCompletedReplySeq === undefined)).toBe(true)

    // Bot A completes, Bot B errors
    const rA = pool.postToGroupRoom(group.id, '@成功员 干完回复')
    await Promise.all(rA.wakes)
    const rB = pool.postToGroupRoom(group.id, '@出错员 触发失败')
    await Promise.all(rB.wakes)

    const proj1 = pool.projectGroup(group)
    const memA = proj1.members.find(m => m.chatId === chatA)!
    const memB = proj1.members.find(m => m.chatId === chatB)!
    expect(memA.latestCompletedReplySeq).toBeGreaterThanOrEqual(2)
    expect(typeof memA.latestCompletedReplyAt).toBe('number')
    // Errored latest reply MUST NOT surface as completed!
    expect(memB.latestCompletedReplySeq).toBeUndefined()
    expect(memB.latestCompletedReplyAt).toBeUndefined()

    // Persisted registry.json MUST remain untouched (zero projection fields persisted)
    const rawReg = readFileSync(regPath, 'utf8')
    expect(rawReg).not.toContain('latestCompletedReplySeq')
    expect(rawReg).not.toContain('latestCompletedReplyAt')
  })

  it('② RunningBotAnchor: completed-only pill has ZERO glow, sorts current->other->direct, folds >10, supports single dismiss & dismiss-all, and coexists with running', () => {
    const now = 1_800_000_000_000
    const completedItems: CompletedBotAnchorItem[] = [
      { chatId: 'c-other', botId: 'b-other', name: '他群员', groupId: 'grp-2', groupName: '其他群', completedSeq: 8, completedAt: now - 10_000 },
      { chatId: 'c-direct', botId: 'b-direct', name: '直聊员', completedTurnCount: 3, completedAt: now - 5_000 },
      { chatId: 'c-cur', botId: 'b-cur', name: '本群员', groupId: 'grp-1', groupName: '当前群', completedSeq: 12, completedAt: now - 30_000 },
    ]
    const onSelect = vi.fn()
    const onSelectCompleted = vi.fn()
    const onDismissCompleted = vi.fn()
    const onDismissAllCompleted = vi.fn()

    const { container, rerender } = render(
      <RunningBotAnchor
        items={[]}
        completedItems={completedItems}
        currentGroupId="grp-1"
        now={now}
        onSelect={onSelect}
        onSelectCompleted={onSelectCompleted}
        onDismissCompleted={onDismissCompleted}
        onDismissAllCompleted={onDismissAllCompleted}
        t={tZh}
      />,
    )

    // Completed-only pill: calm static green dot, ZERO glow animation!
    const trigger = container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('data-running-count')).toBe('0')
    expect(trigger.getAttribute('data-completed-count')).toBe('3')
    expect(trigger.textContent).toContain('已完成')
    expect(trigger.textContent).toContain('3')
    expect(container.querySelector('[data-running-anchor-glow]')).toBeNull()

    // Open popover -> sorted current ('c-cur') -> other ('c-other') -> direct ('c-direct')
    fireEvent.click(trigger)
    const rows = [...container.querySelectorAll<HTMLElement>('[data-completed-anchor-row]')]
    expect(rows.map(r => r.getAttribute('data-completed-anchor-row'))).toEqual(['c-cur', 'c-other', 'c-direct'])

    // Single-row dismiss does NOT trigger row select
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss="c-other"]')!)
    expect(onDismissCompleted).toHaveBeenCalledWith(completedItems[0])
    expect(onSelectCompleted).not.toHaveBeenCalled()

    // Clicking 「全部已读」 invokes onDismissAllCompleted
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss-all]')!)
    expect(onDismissAllCompleted).toHaveBeenCalledTimes(1)

    // Clicking row invokes onSelectCompleted and closes popover
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-row="c-cur"]')!)
    expect(onSelectCompleted).toHaveBeenCalledWith(completedItems[2])
    expect(container.querySelector('[data-running-anchor-popover]')).toBeNull()

    // Dual state: running + completed -> glow active, both sections rendered, >10 completed folds to 6 + "还有 5 个"
    const runningItem: RunningBotAnchorItem = {
      chatId: 'c-run', botId: 'b-run', name: '运行员', groupId: 'grp-1', groupName: '当前群',
      phase: 'tool', startedAt: now - 15_000, lastActivityAt: now - 2_000,
    }
    const elevenCompleted: CompletedBotAnchorItem[] = Array.from({ length: 11 }, (_, idx) => ({
      chatId: `c-done-${idx}`,
      botId: `b-done-${idx}`,
      name: `完成员${idx}`,
      groupId: 'grp-1',
      groupName: '当前群',
      completedSeq: 20 + idx,
      completedAt: now - idx * 1000,
    }))
    rerender(
      <RunningBotAnchor
        items={[runningItem]}
        completedItems={elevenCompleted}
        currentGroupId="grp-1"
        now={now}
        onSelect={onSelect}
        onSelectCompleted={onSelectCompleted}
        onDismissCompleted={onDismissCompleted}
        onDismissAllCompleted={onDismissAllCompleted}
        t={tZh}
      />,
    )
    expect(container.querySelector('[data-running-anchor-glow]')).not.toBeNull()
    const dualTrigger = container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(dualTrigger.textContent).toContain('运行中')
    expect(dualTrigger.textContent).toContain('已完成')
    fireEvent.click(dualTrigger)
    expect(container.querySelectorAll('[data-running-anchor-row]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-completed-anchor-row]')).toHaveLength(6)
    const moreBtn = container.querySelector<HTMLButtonElement>('[data-completed-anchor-more]')!
    expect(moreBtn.textContent).toContain('5')
    fireEvent.click(moreBtn)
    expect(container.querySelectorAll('[data-completed-anchor-row]')).toHaveLength(11)
  })

  it('③ MainMonitor E2E: passive scroll never clears; clicking completed item enters Focus Direct + clears it & left-rail green dot; single ✓ clears without leaving', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '甲设计', purpose: 'A', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-c', name: '丙验证', purpose: 'C', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-d', name: '丁发布', purpose: 'D', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    const chatA: PanelChat = { chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4000, steer: 'supported', direct: true, groupId: 'grp-1' }
    const chatC: PanelChat = { chatId: 'chat-c', botId: 'bot-c', remoteSessionId: 'r-c', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 5000, steer: 'supported', direct: true, groupId: 'grp-2' }
    const chatD: PanelChat = { chatId: 'chat-d', botId: 'bot-d', remoteSessionId: 'r-d', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4500, steer: 'supported', direct: true, groupId: 'grp-2' }

    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '群一', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 4000, latestReplySeq: 20,
      members: [{ chatId: 'chat-a', displayName: '甲设计', latestCompletedReplySeq: 20, latestCompletedReplyAt: 4000 }],
    }
    const grp2: PanelGroupRecord = {
      id: 'grp-2', name: '群二', hostChatId: 'chat-c', createdAt: 1000, updatedAt: 5000, latestReplySeq: 12,
      members: [
        { chatId: 'chat-c', displayName: '丙验证', latestCompletedReplySeq: 12, latestCompletedReplyAt: 5000 },
        { chatId: 'chat-d', displayName: '丁发布', latestCompletedReplySeq: 8, latestCompletedReplyAt: 4500 },
      ],
    }

    localStorage.setItem('dsh-acp-resume:workbench-selection:v1', JSON.stringify({ kind: 'group', groupId: 'grp-1' }))
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({
      'grp-1': { 'chat-a': 10 },
      'grp-2': { 'chat-c': 5, 'chat-d': 5 },
    }))

    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatA, chatC, chatD], error: undefined }
    const wbSnap = { status: 'ready' as const, bots, groups: [grp1, grp2], error: undefined }
    const wbSource: WorkbenchStateSourceFace = { subscribe: () => () => {}, getSnapshot: () => wbSnap, refresh: async () => {} }
    const rooms: Record<string, GroupRoomSourceFace> = {
      'grp-1': makeRoomSource(grp1, [
        { kind: 'post', seq: 19, at: 3900, author: 'user', text: '@甲设计 看看', mentions: ['chat-a'] },
        { kind: 'reply', seq: 20, at: 4000, inReplyToSeq: 19, chatId: 'chat-a', botId: 'bot-a', authorName: '甲设计', cwd: '/tmp/ws', turnSeq: 2, output: '甲已完成', stopReason: 'completed', durationMs: 120 },
      ]),
      'grp-2': makeRoomSource(grp2, [
        { kind: 'post', seq: 11, at: 4900, author: 'user', text: '@丙验证 核验', mentions: ['chat-c'] },
        { kind: 'reply', seq: 12, at: 5000, inReplyToSeq: 11, chatId: 'chat-c', botId: 'bot-c', authorName: '丙验证', cwd: '/tmp/ws', turnSeq: 2, output: '丙已完成', stopReason: 'completed', durationMs: 100 },
      ]),
    }

    const { container } = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={gid => rooms[gid]!}
        sourceFor={id => makeDetailSource([chatA, chatC, chatD].find(c => c.chatId === id) ?? chatA)}
        workbench={{
          start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
          settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
          postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
        }}
        tabVisible
        t={tZh}
      />,
    )

    // Scroll inside Group 1 -> passive scroll MUST NOT clear any of the 3 completed items; top-bar has ZERO green unread borders!
    const scroller = container.querySelector<HTMLElement>('[data-room-scroll]')!
    fireEvent.scroll(scroller)
    expect(container.querySelector('[data-room-member-unread]')).toBeNull()
    const trigger = container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(trigger.getAttribute('data-completed-count')).toBe('3')
    expect(container.querySelector('[data-group-unread-dot="grp-2"]')).not.toBeNull()

    // Click cross-group Bot C (丙验证) in bottom-right popover -> enters Group 2 Focus Direct for chat-c & clears chat-c!
    fireEvent.click(trigger)
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-row="chat-c"]')!)

    await waitFor(() => {
      expect(container.querySelector('[data-room-focus-bot="chat-c"]')).not.toBeNull()
    })
    expect(readGroupMemberSeenSeqs()['grp-2']?.['chat-c']).toBe(12)
    expect(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')?.getAttribute('data-completed-count')).toBe('2')

    // Dismiss remaining Group 2 member (chat-d) via single-row ✓ -> stays in chat-c Focus Direct AND clears grp-2 left-rail green dot!
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!)
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss="chat-d"]')!)

    await waitFor(() => {
      expect(container.querySelector('[data-group-unread-dot="grp-2"]')).toBeNull()
    })
    expect(container.querySelector('[data-room-focus-bot="chat-c"]')).not.toBeNull()
    expect(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')?.getAttribute('data-completed-count')).toBe('1')
  })

  it('④ MainMonitor E2E: expanding a reply card in Group Room clears that Bot from bottom-right; re-running Bot never duplicates across Running & Completed', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '甲设计', purpose: 'A', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    let currentChats: PanelChat[] = [
      { chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4000, steer: 'supported', direct: true, groupId: 'grp-1' },
    ]
    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '群一', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 4000, latestReplySeq: 20,
      members: [{ chatId: 'chat-a', displayName: '甲设计', latestCompletedReplySeq: 20, latestCompletedReplyAt: 4000 }],
    }
    localStorage.setItem('dsh-acp-resume:workbench-selection:v1', JSON.stringify({ kind: 'group', groupId: 'grp-1' }))
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10 } }))

    const wbSnap = { status: 'ready' as const, bots, groups: [grp1], error: undefined }
    const wbSource: WorkbenchStateSourceFace = { subscribe: () => () => {}, getSnapshot: () => wbSnap, refresh: async () => {} }
    const room1 = makeRoomSource(grp1, [
      { kind: 'post', seq: 19, at: 3900, author: 'user', text: '@甲设计 汇报', mentions: ['chat-a'] },
      { kind: 'reply', seq: 20, at: 4000, inReplyToSeq: 19, chatId: 'chat-a', botId: 'bot-a', authorName: '甲设计', cwd: '/tmp/ws', turnSeq: 2, output: '已完成汇报', stopReason: 'completed', durationMs: 120 },
    ])
    const wbActions = {
      start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
      settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
      postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
    }

    const renderView = () => (
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel({ status: 'ready', chats: currentChats, error: undefined })}
        workbenchState={wbSource}
        groupRoomSourceFor={() => room1}
        sourceFor={() => makeDetailSource(currentChats[0]!)}
        workbench={wbActions}
        tabVisible
        t={tZh}
      />
    )
    const { container, rerender } = render(renderView())

    // Initially chat-a is in Completed (1)
    expect(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')?.getAttribute('data-completed-count')).toBe('1')

    // Re-running chat-a while seq 20 is still unviewed -> moves to Running (1) and ZERO Completed duplication!
    currentChats = [{ ...currentChats[0]!, inFlight: { message: 'next', startedAt: 6000, groupId: 'grp-1' } }]
    rerender(renderView())
    const runningTrigger = container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(runningTrigger.getAttribute('data-running-count')).toBe('1')
    expect(runningTrigger.getAttribute('data-completed-count')).toBeNull()

    // Back to settled -> returns to Completed (1)
    currentChats = [{ ...currentChats[0]!, inFlight: undefined }]
    rerender(renderView())
    expect(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')?.getAttribute('data-completed-count')).toBe('1')

    // Explicitly expand chat-a's reply card (seq 20) in Group Room -> bottom-right anchor clears completely (null)!
    const replyCard = container.querySelector<HTMLElement>('[data-room-reply="20"]')!
    fireEvent.click(replyCard.querySelector<HTMLButtonElement>('[data-room-expand-btn], [data-room-process-toggle]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-running-anchor-trigger]')).toBeNull()
    })
    expect(readGroupMemberSeenSeqs()['grp-1']?.['chat-a']).toBe(20)
  })

  it('⑤ MainMonitor E2E: ungrouped direct Bot completions appear in bottom-right (errored excluded), click enters direct chat & clears, and 全部已读 clears mixed items', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-g', name: '群员', purpose: 'G', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-solo', name: '独立直聊员', purpose: 'S', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-err', name: '出错直聊员', purpose: 'E', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    const chatG: PanelChat = { chatId: 'chat-g', botId: 'bot-g', remoteSessionId: 'r-g', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4000, steer: 'supported', direct: true, groupId: 'grp-1' }
    const chatSolo: PanelChat = { chatId: 'chat-solo', botId: 'bot-solo', remoteSessionId: 'r-s', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 5000, steer: 'supported', direct: true, turnCount: 2, attention: 'none' }
    const chatErr: PanelChat = { chatId: 'chat-err', botId: 'bot-err', remoteSessionId: 'r-e', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 5100, steer: 'supported', direct: true, turnCount: 2, attention: 'error' }

    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '群一', hostChatId: 'chat-g', createdAt: 1000, updatedAt: 4000, latestReplySeq: 10,
      members: [{ chatId: 'chat-g', displayName: '群员', latestCompletedReplySeq: 10, latestCompletedReplyAt: 4000 }],
    }
    localStorage.setItem('dsh-acp-resume:workbench-selection:v1', JSON.stringify({ kind: 'group', groupId: 'grp-1' }))
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-g': 4 } }))
    localStorage.setItem(DIRECT_BOT_SEEN_TURN_STORAGE_KEY, JSON.stringify({ 'chat-solo': 1, 'chat-err': 1 }))

    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatG, chatSolo, chatErr], error: undefined }
    const wbSnap = { status: 'ready' as const, bots, groups: [grp1], error: undefined }
    const wbSource: WorkbenchStateSourceFace = { subscribe: () => () => {}, getSnapshot: () => wbSnap, refresh: async () => {} }
    const room1 = makeRoomSource(grp1, [])

    const view1 = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => room1}
        sourceFor={id => makeDetailSource([chatG, chatSolo, chatErr].find(c => c.chatId === id) ?? chatG)}
        workbench={{
          start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
          settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
          postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
        }}
        tabVisible
        t={tZh}
      />,
    )

    // Only chat-g (group) + chat-solo (direct) appear; chat-err (attention: 'error') MUST NOT appear!
    const trigger1 = view1.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(trigger1.getAttribute('data-completed-count')).toBe('2')
    fireEvent.click(trigger1)
    expect(view1.container.querySelector('[data-completed-anchor-row="chat-solo"]')).not.toBeNull()
    expect(view1.container.querySelector('[data-completed-anchor-row="chat-err"]')).toBeNull()

    // Click 「全部已读」 clears both group & direct in one batch!
    fireEvent.click(view1.container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss-all]')!)
    await waitFor(() => {
      expect(view1.container.querySelector('[data-running-anchor-trigger]')).toBeNull()
    })
    expect(readGroupMemberSeenSeqs()['grp-1']?.['chat-g']).toBe(10)
    expect(readDirectBotSeenTurns()['chat-solo']).toBe(2)
    view1.unmount()

    // Re-seed chat-solo unread and verify clicking it enters standalone direct chat & clears watermark
    localStorage.setItem(DIRECT_BOT_SEEN_TURN_STORAGE_KEY, JSON.stringify({ 'chat-solo': 1 }))
    const view2 = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel(chatsSnap)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => room1}
        sourceFor={id => makeDetailSource([chatG, chatSolo, chatErr].find(c => c.chatId === id) ?? chatG)}
        workbench={{
          start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
          settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
          postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
        }}
        tabVisible
        t={tZh}
      />,
    )
    fireEvent.click(view2.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!)
    fireEvent.click(view2.container.querySelector<HTMLButtonElement>('[data-completed-anchor-row="chat-solo"]')!)
    await waitFor(() => {
      expect(readDirectBotSeenTurns()['chat-solo']).toBe(2)
      expect(view2.container.querySelector('[data-running-anchor-trigger]')).toBeNull()
    })
  })

  it('⑥ SharedDomainPanel: Member Boards & Focus Bot Memory default collapsed (unmounted DOM), reset on switch, keep groupRules standalone, and auto-open on highlighted board', () => {
    const snap1: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [{
        id: 'T-1', title: '面向人的工作事项', status: 'doing', version: 1,
        assigneeChatId: 'chat-a', assigneeName: '架构师',
        createdBy: { kind: 'bot', name: '架构师' },
        updatedBy: { kind: 'bot', name: '架构师' },
        createdAt: 1000, updatedAt: 2000,
      }],
      deletedTasks: [],
      boards: [{
        chatId: 'chat-a', authorName: '架构师', botId: 'bot-a', content: '黑板草稿内容', bytes: 20, updatedAt: 2000,
        entries: [{ id: 'e1', at: 2000, kind: 'current', text: '正在核查设计' }],
      }],
      handoffs: [],
      attentionNotices: [],
      fetchedAt: 2000,
    }
    const domain1: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap1, refresh: async () => {} }
    const domain2: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap1, refresh: async () => {} }

    const { container, rerender } = render(
      <SharedDomainPanel
        domain={domain1}
        wide
        groupRules="规则一：先测再提"
        focusBot={{ chatId: 'chat-a', botId: 'bot-a', name: '架构师', memory: '长期记忆内容' }}
        t={tZh}
      />,
    )

    // Default state: human-facing tasks ARE open; Member Boards & Focus Memory are collapsed (unmounted DOM); groupRules stays accessible
    expect(container.querySelector('[data-domain-task="T-1"]')).not.toBeNull()
    expect(container.querySelector('[data-shared-domain-group-rules]')).not.toBeNull()
    expect(container.querySelector('[data-shared-domain-boards-body]')).toBeNull()
    expect(container.querySelector('[data-focus-bot-memory-text]')).toBeNull()

    // Expand both manually
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    fireEvent.click(container.querySelector('[data-shared-domain-section="memory"] button')!)
    expect(container.querySelector('[data-shared-domain-boards-body]')).not.toBeNull()
    expect(container.querySelector('[data-focus-bot-memory-text]')?.textContent).toContain('长期记忆内容')

    // Switching group (`domain1` -> `domain2`) resets both back to collapsed!
    rerender(
      <SharedDomainPanel
        domain={domain2}
        wide
        groupRules="规则一：先测再提"
        focusBot={{ chatId: 'chat-a', botId: 'bot-a', name: '架构师', memory: '长期记忆内容' }}
        t={tZh}
      />,
    )
    expect(container.querySelector('[data-shared-domain-boards-body]')).toBeNull()
    expect(container.querySelector('[data-focus-bot-memory-text]')).toBeNull()

    // Clicking 「黑板有更新 ↗」 sets highlighted: { kind: 'board' } -> auto-opens boards & highlights target card!
    rerender(
      <SharedDomainPanel
        domain={domain2}
        wide
        groupRules="规则一：先测再提"
        highlighted={{ kind: 'board', id: 'chat-a', nonce: 1 }}
        t={tZh}
      />,
    )
    expect(container.querySelector('[data-shared-domain-boards-body]')).not.toBeNull()
    expect(container.querySelector('[data-domain-board="chat-a"]')?.getAttribute('data-board-highlighted')).toBe('true')
  })

  it('⑦ WorkbenchStateSource groupEqual emits when member latestCompletedReplySeq/At changes', async () => {
    let group: PanelGroupRecord = {
      id: 'grp-1', name: '群一', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 2000, latestReplySeq: 10,
      members: [{ chatId: 'chat-a', displayName: '甲', latestCompletedReplySeq: 10, latestCompletedReplyAt: 2000 }],
    }
    const rpc = {
      call: vi.fn(async () => ({ ok: true as const, value: { bots: [], groups: [structuredClone(group)] } })),
    }
    const src = new WorkbenchStateSource(rpc, 60_000)
    const emits = vi.fn()
    const unsub = src.subscribe(emits)
    await waitFor(() => expect(src.getSnapshot().status).toBe('ready'))
    const snap1 = src.getSnapshot()
    expect(snap1.groups[0]?.members[0]?.latestCompletedReplySeq).toBe(10)

    // Unchanged poll -> identical reference
    await src.refresh()
    expect(src.getSnapshot()).toBe(snap1)
    expect(emits).toHaveBeenCalledTimes(1)

    // L1: Mutating ONLY `latestCompletedReplySeq` (same `latestCompletedReplyAt`) MUST emit a fresh snapshot!
    group = {
      ...group,
      members: [{ chatId: 'chat-a', displayName: '甲', latestCompletedReplySeq: 15, latestCompletedReplyAt: 2000 }],
    }
    await src.refresh()
    const snap2 = src.getSnapshot()
    expect(snap2).not.toBe(snap1)
    expect(snap2.groups[0]?.members[0]?.latestCompletedReplySeq).toBe(15)
    expect(emits).toHaveBeenCalledTimes(2)

    // L1: Mutating ONLY `latestCompletedReplyAt` (same `latestCompletedReplySeq`) MUST also emit a fresh snapshot!
    group = {
      ...group,
      members: [{ chatId: 'chat-a', displayName: '甲', latestCompletedReplySeq: 15, latestCompletedReplyAt: 3000 }],
    }
    await src.refresh()
    const snap3 = src.getSnapshot()
    expect(snap3).not.toBe(snap2)
    expect(snap3.groups[0]?.members[0]?.latestCompletedReplyAt).toBe(3000)
    expect(emits).toHaveBeenCalledTimes(3)
    unsub()
    src.dispose()
  })

  it('⑧ D211 M1: dismissing current group member via bottom-right ✓/全部已读 syncs GroupRoomView in same tab so left-rail green dot NEVER resurrects on next update', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '甲设计', purpose: 'A', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-b', name: '乙复验', purpose: 'B', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    let currentChats: PanelChat[] = [
      { chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4000, steer: 'supported', direct: true, groupId: 'grp-1' },
      { chatId: 'chat-b', botId: 'bot-b', remoteSessionId: 'r-b', cwd: '/tmp/ws', backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 3000, steer: 'supported', direct: true, groupId: 'grp-1' },
    ]
    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '当前群', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 4000, latestReplySeq: 20,
      members: [
        { chatId: 'chat-a', displayName: '甲设计', latestCompletedReplySeq: 20, latestCompletedReplyAt: 4000 },
        { chatId: 'chat-b', displayName: '乙复验' },
      ],
    }
    localStorage.setItem('dsh-acp-resume:workbench-selection:v1', JSON.stringify({ kind: 'group', groupId: 'grp-1' }))
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10 } }))

    const wbSnap = { status: 'ready' as const, bots, groups: [grp1], error: undefined }
    const wbSource: WorkbenchStateSourceFace = { subscribe: () => () => {}, getSnapshot: () => wbSnap, refresh: async () => {} }
    const room1 = makeRoomSource(grp1, [
      { kind: 'post', seq: 19, at: 3900, author: 'user', text: '@甲设计 干活', mentions: ['chat-a'] },
      { kind: 'reply', seq: 20, at: 4000, inReplyToSeq: 19, chatId: 'chat-a', botId: 'bot-a', authorName: '甲设计', cwd: '/tmp/ws', turnSeq: 2, output: '已完成', stopReason: 'completed', durationMs: 100 },
    ])
    const detailA = makeDetailSource(currentChats[0]!)
    const detailB = makeDetailSource(currentChats[1]!)
    const wbActions = {
      start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
      settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
      postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
    }
    const renderView = () => (
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel({ status: 'ready', chats: currentChats, error: undefined })}
        workbenchState={wbSource}
        groupRoomSourceFor={() => room1}
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        workbench={wbActions}
        tabVisible
        t={tZh}
      />
    )
    const { container, rerender } = render(renderView())

    // Both bottom-right anchor and left-rail green dot are active while viewing grp-1
    await waitFor(() => {
      expect(container.querySelector('[data-group-unread-dot="grp-1"]')).not.toBeNull()
      expect(container.querySelector('[data-running-anchor-trigger]')?.getAttribute('data-completed-count')).toBe('1')
    })

    // Click single-row ✓ in bottom-right anchor for current group member chat-a
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!)
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss="chat-a"]')!)

    await waitFor(() => {
      expect(container.querySelector('[data-running-anchor-trigger]')).toBeNull()
      expect(container.querySelector('[data-group-unread-dot="grp-1"]')).toBeNull()
    })

    // Trigger subsequent member state change on the DISMISSED member (chat-a goes busy -> idle) so GroupRoomView's
    // unreadMemberChatIds.size transitions 1 -> 0 -> 1 if its memberSeenStore were stale (kills M11_M1_same_tab_sync!).
    currentChats = [
      { ...currentChats[0]!, inFlight: { message: 'busy', startedAt: 5000, groupId: 'grp-1' } },
      currentChats[1]!,
    ]
    rerender(renderView())
    currentChats = [
      { ...currentChats[0]!, inFlight: undefined, lastActive: 6000 },
      currentChats[1]!,
    ]
    rerender(renderView())
    await act(async () => { await Promise.resolve() })

    expect(container.querySelector('[data-group-unread-dot="grp-1"]')).toBeNull()
    expect(container.querySelector('[data-running-anchor-trigger]')).toBeNull()
  })

  it('⑨ D211 M2: aborted reply (stopReason: aborted) never creates ghost unread count or left-rail green dot in GroupRoomView', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '甲设计', purpose: 'A', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    const chatA: PanelChat = {
      chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp/ws', backend: 'kiro',
      backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: 4000, steer: 'supported', direct: true, groupId: 'grp-1',
    }
    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '中止群', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 4000, latestReplySeq: 20,
      members: [{ chatId: 'chat-a', displayName: '甲设计' }],
    }
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-1': { 'chat-a': 10 } }))

    const roomSource = makeRoomSource(grp1, [
      { kind: 'post', seq: 19, at: 3900, author: 'user', text: '@甲设计 跑一下', mentions: ['chat-a'] },
      { kind: 'reply', seq: 20, at: 4000, inReplyToSeq: 19, chatId: 'chat-a', botId: 'bot-a', authorName: '甲设计', cwd: '/tmp/ws', turnSeq: 2, output: '已停止', stopReason: 'aborted', durationMs: 100 },
    ])
    const onUnreadChange = vi.fn()
    const onMarkViewed = vi.fn()
    const detailA = makeDetailSource(chatA)

    const { container } = render(
      <GroupRoomView
        group={grp1}
        source={roomSource}
        chats={[chatA]}
        bots={bots}
        tabVisible
        sourceFor={() => detailA}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onGroupUnreadMembersChange={onUnreadChange}
        onMarkMemberReplyViewed={onMarkViewed}
        t={tZh}
      />,
    )

    await waitFor(() => {
      expect(onUnreadChange).toHaveBeenCalledWith('grp-1', 0)
    })
    // Expanding the aborted reply also must NOT record it as a completed reply view
    const replyCard = container.querySelector<HTMLElement>('[data-room-reply="20"]')!
    const toggle = replyCard.querySelector<HTMLButtonElement>('[data-room-expand-btn], [data-room-process-toggle]')
    if (toggle !== null) fireEvent.click(toggle)
    expect(onMarkViewed).not.toHaveBeenCalled()
  })

  it('⑩ D211 user rule: terminal-only completed projection excludes intermediate auto-approved & pending handoff steps in both pool.projectGroup and GroupRoomView', async () => {
    const dir = makeTempDir('d211-terminal-only-')
    const holdA = join(dir, 'hold-a')
    const holdB = join(dir, 'hold-b')
    const bridge = new MainContextBridge(() => [])
    bridges.push(bridge)

    const makeSpec = (name: string, env: Record<string, string>): BackendSpec => ({
      name,
      description: `Mock (${name})`,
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
      specBase: makeSpec('a', {}).specBase,
      backends: new Map([
        ['a', makeSpec('a', { MOCK_TEXT: 'A 完成并交接给 B', MOCK_PROMPT_HOLD: holdA })],
        ['b', makeSpec('b', { MOCK_TEXT: 'B 最终收口交付', MOCK_PROMPT_HOLD: holdB })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    pools.push(pool)

    const botA = pool.createBot({ name: '设计员', backend: 'a', defaultCwd: dir })
    const botB = pool.createBot({ name: '终点员', backend: 'b', defaultCwd: dir })
    const chatA = (await pool.startBotChat(botA.id)).chatId
    const chatB = (await pool.startBotChat(botB.id)).chatId
    const group = pool.createGroup({
      name: '自动接力群',
      defaultCwd: dir,
      hostChatId: chatA,
      members: [{ chatId: chatA }, { chatId: chatB }],
    })
    pool.updateGroup(group.id, { handoffDefaultMode: 'auto' })

    // A completes and auto-hands off to B (hold B while inspecting intermediate state)
    writeFileSync(holdA, 'hold')
    writeFileSync(holdB, 'hold')
    const wakeA = pool.postToGroupRoom(group.id, '@设计员 做完交给终点员')
    await waitUntil(() => pool.chatInfo(chatA)?.inFlight !== undefined)
    const grantA = await bridge.issueGroup(chatA)
    const propRes = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
      target: '终点员',
      summary: '接手最终验收',
      context: '设计已完成',
    })
    expect(propRes.isError).toBe(false)
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)

    // Wait until B is running on the auto-approved handoff
    await waitUntil(() => pool.chatInfo(chatB)?.inFlight !== undefined)

    // Intermediate step A (handed off via approved handoff) MUST NOT have latestCompletedReplySeq!
    const projMid = pool.projectGroup(group)
    expect(projMid.members.find(m => m.chatId === chatA)?.latestCompletedReplySeq).toBeUndefined()

    // Let terminal B finish WITHOUT handing off -> ONLY terminal B gets latestCompletedReplySeq; A stays excluded!
    unlinkSync(holdB)
    await waitUntil(() => pool.projectGroup(group).members.find(m => m.chatId === chatB)?.latestCompletedReplySeq !== undefined)
    const projEnd = pool.projectGroup(group)
    expect(projEnd.members.find(m => m.chatId === chatA)?.latestCompletedReplySeq).toBeUndefined()
    expect(projEnd.members.find(m => m.chatId === chatB)?.latestCompletedReplySeq).toBeGreaterThan(0)

    // GroupRoomView parity: handed-off A (approved) & pending-handoff B both produce 0 unread in GroupRoomView!
    const entries: PanelGroupRoomEntry[] = [
      { kind: 'post', seq: 1, at: 1000, author: 'user', text: '@设计员 走流程', mentions: ['chat-a'] },
      { kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '设计员', cwd: dir, turnSeq: 1, output: 'A 交棒', stopReason: 'completed', durationMs: 50 },
      { kind: 'reply', seq: 4, at: 3000, inReplyToSeq: 3, chatId: 'chat-b', botId: 'bot-b', authorName: '终点员', cwd: dir, turnSeq: 1, output: 'B 提议人工拍板', stopReason: 'completed', durationMs: 50 },
    ]
    const mockGroup: PanelGroupRecord = {
      id: 'grp-parity', name: '口径群', hostChatId: 'chat-a', createdAt: 1000, updatedAt: 3000, latestReplySeq: 4,
      members: [{ chatId: 'chat-a', displayName: '设计员' }, { chatId: 'chat-b', displayName: '终点员' }],
    }
    localStorage.setItem(GROUP_MEMBER_SEEN_SEQ_STORAGE_KEY, JSON.stringify({ 'grp-parity': {} }))
    const onUnreadParity = vi.fn()
    const chatStubA: PanelChat = { chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'ra', cwd: dir, backend: 'a', backendDisplay: 'a', backendCount: 1, active: true, lastActive: 2000, steer: 'supported', direct: true, groupId: 'grp-parity' }
    const chatStubB: PanelChat = { chatId: 'chat-b', botId: 'bot-b', remoteSessionId: 'rb', cwd: dir, backend: 'b', backendDisplay: 'b', backendCount: 1, active: true, lastActive: 3000, steer: 'supported', direct: true, groupId: 'grp-parity' }
    const detA = makeDetailSource(chatStubA)
    const detB = makeDetailSource(chatStubB)
    const paritySnap = {
      status: 'ready' as const,
      group: mockGroup,
      entries,
      handoffs: [
        { handoffId: 'h1', sourceReplySeq: 2, fromChatId: 'chat-a', fromName: '设计员', targetChatId: 'chat-b', targetName: '终点员', summary: '交接', state: 'approved' as const, createdAt: 2000, updatedAt: 2000 },
        { handoffId: 'h2', sourceReplySeq: 4, fromChatId: 'chat-b', fromName: '终点员', targetChatId: 'chat-a', targetName: '设计员', summary: '待批', state: 'pending' as const, createdAt: 3000, updatedAt: 3000 },
      ],
      hasMore: false,
    }
    render(
      <GroupRoomView
        group={mockGroup}
        source={{ getSnapshot: () => paritySnap, subscribe: () => () => {}, refresh: async () => {}, loadOlder: async () => {} }}
        chats={[chatStubA, chatStubB]}
        bots={[
          { id: 'bot-a', name: '设计员', purpose: 'A', defaultCwd: dir, createdAt: 1000, updatedAt: 1000 },
          { id: 'bot-b', name: '终点员', purpose: 'B', defaultCwd: dir, createdAt: 1000, updatedAt: 1000 },
        ]}
        tabVisible
        sourceFor={id => (id === 'chat-a' ? detA : detB)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onGroupUnreadMembersChange={onUnreadParity}
        t={tZh}
      />,
    )
    await waitFor(() => {
      expect(onUnreadParity).toHaveBeenCalledWith('grp-parity', 0)
    })
  })

  it('⑪ D211 M3: relay node buttons preserve 11px FONT_SIZE_MICRO via fontFamily: inherit (zero font shorthand clobber) and render compact 6px static dots', () => {
    const now = 1_800_000_000_000
    const snap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      attentionNotices: [],
      relayChains: [{
        id: 'relay:run:1:c2:2',
        state: 'running',
        title: '样式核验接力',
        hopCount: 1,
        startedAt: now - 30_000,
        updatedAt: now - 5_000,
        nodes: [
          { step: 1, chatId: 'c1', name: '主设计师', state: 'completed', jumpSeq: 11, at: now - 20_000 },
          { step: 2, chatId: 'c2', name: '复验官', state: 'running', jumpSeq: 12, at: now - 5_000 },
        ],
      }],
      fetchedAt: now,
    }
    const domain: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
    const { container } = render(<SharedDomainPanel domain={domain} wide onJumpToPost={() => {}} t={tZh} />)

    const node1 = container.querySelector<HTMLButtonElement>('[data-relay-node="relay:run:1:c2:2:1"]')!
    const node2 = container.querySelector<HTMLButtonElement>('[data-relay-node="relay:run:1:c2:2:2"]')!
    expect(node1.style.fontSize).toBe(FONT_SIZE_MICRO)
    expect(node1.style.fontFamily).toBe('inherit')
    expect(node2.style.fontSize).toBe(FONT_SIZE_MICRO)
    expect(node2.style.fontFamily).toBe('inherit')

    // Compact 6px static colored dots instead of bulky 14px grey StateDot ongoing spinner
    const relaySection = container.querySelector<HTMLElement>('[data-shared-domain-section="relay-chains"]')!
    const ongoingDots = [...relaySection.querySelectorAll<HTMLElement>('[data-relay-dot="ongoing"]')]
    expect(ongoingDots).toHaveLength(2)
    for (const dot of ongoingDots) {
      expect(dot.style.width).toBe('6px')
      expect(dot.style.height).toBe('6px')
      expect(dot.style.background).toContain('--dsw-alias-state-business-primary')
    }
    expect(relaySection.querySelector('[data-state-dot="ongoing"]')).toBeNull()
  })

  it('⑫ D211 running anchor click: clicking a running Bot (current group OR other group) opens its Focus Direct chat directly', async () => {
    const now = Date.now()
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: '甲运行', purpose: 'A', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-b', name: '乙运行', purpose: 'B', defaultCwd: '/tmp/ws', createdAt: 1000, updatedAt: 1000 },
    ]
    const grp1: PanelGroupRecord = {
      id: 'grp-1', name: '当前群', hostChatId: 'chat-a', createdAt: 1000, updatedAt: now, latestReplySeq: 0,
      members: [{ chatId: 'chat-a', displayName: '甲运行' }],
    }
    const grp2: PanelGroupRecord = {
      id: 'grp-2', name: '另一群', hostChatId: 'chat-b', createdAt: 1000, updatedAt: now, latestReplySeq: 0,
      members: [{ chatId: 'chat-b', displayName: '乙运行' }],
    }
    const chats: PanelChat[] = [
      {
        chatId: 'chat-a', botId: 'bot-a', remoteSessionId: 'r-a', cwd: '/tmp/ws',
        backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: now,
        steer: 'supported', direct: true, groupId: 'grp-1', groupName: '当前群',
        inFlight: { startedAt: now - 10_000, lastActivityAt: now - 1_000, groupId: 'grp-1', phase: 'tool' },
      },
      {
        chatId: 'chat-b', botId: 'bot-b', remoteSessionId: 'r-b', cwd: '/tmp/ws',
        backend: 'kiro', backendDisplay: 'kiro-cli', backendCount: 1, active: true, lastActive: now,
        steer: 'supported', direct: true, groupId: 'grp-2', groupName: '另一群',
        inFlight: { startedAt: now - 20_000, lastActivityAt: now - 2_000, groupId: 'grp-2', phase: 'thought' },
      },
    ]
    const wbSnap = { status: 'ready' as const, bots, groups: [grp1, grp2], fetchedAt: now }
    const workbenchState: WorkbenchStateSourceFace = {
      subscribe: () => () => {},
      getSnapshot: () => wbSnap,
      refresh: async () => {},
    }
    const room1 = makeRoomSource('grp-1', [])
    const room2 = makeRoomSource('grp-2', [])
    const detailA = makeDetailSource(chats[0]!)
    const detailB = makeDetailSource(chats[1]!)
    const wbActions = {
      start: vi.fn(), send: vi.fn(), steer: vi.fn(), close: vi.fn(), purge: vi.fn(),
      settings: { readOptions: vi.fn(), setModel: vi.fn(), setEffort: vi.fn() },
      postGroupMessage: vi.fn(async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })),
      postGroupMemberMessage: vi.fn(async () => ({ woken: true })),
    }

    const { container } = render(
      <MainMonitor
        features={readyFeaturesSource}
        useChats={sel => sel({ status: 'ready', chats, error: undefined })}
        workbenchState={workbenchState}
        groupRoomSourceFor={gid => (gid === 'grp-1' ? room1 : room2)}
        sourceFor={cid => (cid === 'chat-a' ? detailA : detailB)}
        workbench={wbActions}
        tabVisible
        t={tZh}
      />,
    )

    // Starts in grp-1 room view (not focus direct)
    await waitFor(() => {
      expect(container.querySelector('[data-group-room="grp-1"]')).not.toBeNull()
      expect(container.querySelector('[data-room-focus-bot]')).toBeNull()
    })

    // 1. Click running Bot in CURRENT group -> enters Focus Direct for chat-a directly
    fireEvent.click(container.querySelector('[data-running-anchor-trigger]')!)
    const rowA = container.querySelector<HTMLButtonElement>('[data-running-anchor-row="chat-a"]')!
    expect(rowA.getAttribute('title')).toContain('直聊')
    fireEvent.click(rowA)
    await waitFor(() => {
      expect(container.querySelector('[data-group-room="grp-1"]')).not.toBeNull()
      expect(container.querySelector('[data-room-focus-bot="chat-a"]')).not.toBeNull()
    })

    // 2. Click running Bot in OTHER group -> switches straight to grp-2 Focus Direct for chat-b
    fireEvent.click(container.querySelector('[data-running-anchor-trigger]')!)
    const rowB = container.querySelector<HTMLButtonElement>('[data-running-anchor-row="chat-b"]')!
    expect(rowB.getAttribute('title')).toContain('另一群')
    expect(rowB.getAttribute('title')).toContain('直聊')
    fireEvent.click(rowB)
    await waitFor(() => {
      expect(container.querySelector('[data-group-room="grp-2"]')).not.toBeNull()
      expect(container.querySelector('[data-room-focus-bot="chat-b"]')).not.toBeNull()
    })
  })

  it('⑬ D211 UI audit fixes: groupRules DisclosureRow renders explicit leading icon, popover uses elevation + min(480px, calc(100vh - 180px)), and dismiss buttons expose hover/focus classes', () => {
    const snap: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 1,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      attentionNotices: [],
      relayChains: [],
      fetchedAt: 1_800_000_000_000,
    }
    const domain: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => snap, refresh: async () => {} }
    const rulesView = render(
      <SharedDomainPanel domain={domain} wide groupRules="约定一：先测再提\n约定二：不碰主干" t={tZh} />,
    )
    const rulesToggle = rulesView.container.querySelector('[data-shared-domain-group-rules] [data-disclosure-toggle]')!
    // Explicit SVG chevron icon present in collapsed state (zero empty icon={null} hole)
    expect(rulesToggle.querySelector('svg')).not.toBeNull()

    const anchorView = render(
      <RunningBotAnchor
        items={Array.from({ length: 11 }, (_, i) => ({
          chatId: `r${i}`, name: `运行${i}`, groupId: 'g1', groupName: '研发群', startedAt: 1000 + i, lastActivityAt: 2000 + i,
        }))}
        completedItems={[{ chatId: 'c1', name: '完成乙', groupId: 'g1', groupName: '研发群', completedSeq: 5, completedAt: 3000 }]}
        currentGroupId="g1"
        now={4000}
        onSelect={() => {}}
        onSelectCompleted={() => {}}
        onDismissCompleted={() => {}}
        onDismissAllCompleted={() => {}}
        t={tZh}
      />,
    )
    const trigger = anchorView.container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!
    expect(trigger.style.boxShadow).toBe('var(--dsw-elevation-panel)')
    fireEvent.click(trigger)

    const popover = anchorView.container.querySelector<HTMLElement>('[data-running-anchor-popover]')!
    expect(popover.style.boxShadow).toBe('var(--dsw-elevation-prominent, var(--dsw-elevation-panel))')
    expect(popover.style.maxHeight).toContain('480px')
    expect(popover.style.maxHeight).toContain('100vh')
    expect(popover.style.maxHeight).not.toBe('360px')

    // D211 UI round-2 audit: zero inline background/color clobbering stylesheet :hover / [data-active="true"] rules!
    const runningRow = anchorView.container.querySelector<HTMLButtonElement>('[data-running-anchor-row]')!
    expect(runningRow.className).toContain('acp-running-anchor-row')
    expect(runningRow.style.background).toBe('')
    expect(runningRow.style.backgroundColor).toBe('')

    const moreBtn = anchorView.container.querySelector<HTMLButtonElement>('[data-running-anchor-more]')!
    expect(moreBtn.className).toContain('acp-running-anchor-more')
    expect(moreBtn.style.background).toBe('')
    expect(moreBtn.style.color).toBe('')

    const dismissAll = anchorView.container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss-all]')!
    expect(dismissAll.className).toContain('acp-completed-anchor-dismiss-all')
    expect(dismissAll.style.background).toBe('')
    expect(dismissAll.style.color).toBe('')

    const dismissOne = anchorView.container.querySelector<HTMLButtonElement>('[data-completed-anchor-dismiss="c1"]')!
    expect(dismissOne.className).toContain('acp-completed-anchor-dismiss')
    expect(dismissOne.style.background).toBe('')
    expect(dismissOne.style.color).toBe('')
  })
})
