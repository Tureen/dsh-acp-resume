// @vitest-environment jsdom
/**
 * D146 Scenario 1 · Round-2 ping-pong mid-turn `propose_handoff(taskId)` dead-click fix (2.1.6):
 *
 * Mutations:
 *  ① Round-2 ping-pong on same task `T-1` while proposer is still running -> clicking Approve SUCCEEDS
 *    (`alreadyApproved !== true`), transitions `ho-2` to `approved`, and wakes target Bot once.
 *  ② Round-1 (no prior approval history) -> unchanged (approves cleanly & wakes target).
 *  ③ UI: When Round-1 was approved for `(T-1, B)` AND Round-2 has a new `pending` handoff for `(T-1, B)`,
 *    the blocked task card `T-1` does NOT display stale `已交接给 B`.
 *  ④ Idempotency preserved: re-approving the SAME `handoffId` (or legacy task-card without `handoffId`)
 *    still returns `alreadyApproved: true` / `noOp: true` with ZERO extra wakes.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  ContextMeter: () => <span data-context-meter="" />,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="">
      <button type="button" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconArrowDownOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCornerUpLeftOutlineRegular: () => <span />,
  IconDocumentOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconFullscreenOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconLinkOutlineRegular: () => <span />,
  IconMoreVerticalOutlineRegular: () => <span />,
  IconOpenInNewOutlineRegular: () => <span />,
  IconPaperclipOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSendOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconTerminalOutlineRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconToolOutlineRegular: () => <span />,
  IconTrashOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => undefined,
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

import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSource,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupHandoff,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  PanelGroupTask,
  RoomSnapshot,
} from '../src/client/face.ts'
import type { GroupDomainSnapshot, GroupDomainSourceFace } from '../src/client/workbench-source.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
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
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { message?: string }
  }
  if (json.error !== undefined) return { isError: true, text: String(json.error.message ?? 'error') }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly Record<string, unknown>[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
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
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly Record<string, unknown>[]) => {
          const blocks = typeof input === 'string' ? [{ type: 'text', text: input }] : input
          const r = await onPrompt(sid, blocks)
          return { output: r.output ? [{ type: 'text', text: r.output }] : [], stopReason: r.stopReason }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge }
}

describe('D146 Scenario 1 · Round-2 ping-pong mid-turn handoff dead-click', () => {
  it('Mutations ①②④: Round-1 approves cleanly, Round-2 mid-turn ping-pong on same T-1 approves & wakes target (not alreadyApproved), and re-approving same handoffId stays idempotent', async () => {
    const dir = makeTempDir('d146-s1-')
    let releaseRound2!: () => void
    const round2Done = new Promise<void>(resolve => { releaseRound2 = resolve })
    let round2Started!: () => void
    const round2Running = new Promise<void>(resolve => { round2Started = resolve })
    let verifierTurnCount = 0
    let archWakes = 0

    const { pool, bridge } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        verifierTurnCount += 1
        if (verifierTurnCount === 2) {
          round2Started()
          await round2Done
        }
        return { output: `验证官第 ${verifierTurnCount} 轮复测结论`, stopReason: 'completed' }
      }
      archWakes += 1
      return { output: `主设计架构第 ${archWakes} 次修复完成`, stopReason: 'completed' }
    })

    try {
      const verifierBot = pool.createBot({ name: '验证官', purpose: '复测', defaultCwd: dir })
      const archBot = pool.createBot({ name: '主设计架构', purpose: '修复', defaultCwd: dir })
      const verifierChat = await pool.startBotChat(verifierBot.id, { cwd: dir })
      const archChat = await pool.startBotChat(archBot.id, { cwd: dir })
      const group = pool.createGroup({
        name: 'LingCLI 专题',
        defaultCwd: dir,
        members: [{ chatId: verifierChat.chatId }, { chatId: archChat.chatId }],
        hostChatId: verifierChat.chatId,
      })
      const grantV = await bridge.issueGroup(verifierChat.chatId)
      const grantA = await bridge.issueGroup(archChat.chatId)

      // Create T-1 assigned to 验证官
      const created = await mcpCall(grantV.url, grantV.token, 'create_task', {
        title: '修复 skill install --by auto',
        status: 'doing',
        assignee: '验证官',
      })
      expect(created.isError).toBe(false)

      // === Mutation ②: Round-1 handoff (verifier -> arch) approves cleanly ===
      const prop1 = await mcpCall(grantV.url, grantV.token, 'propose_handoff', {
        target: '主设计架构',
        taskId: 'T-1',
        summary: '第一轮复测失败请修复',
        context: '命令退出码 1',
      })
      expect(prop1.isError).toBe(false)
      const ho1Id = (JSON.parse(prop1.text) as { handoffId: string }).handoffId

      const approve1 = pool.approveGroupHandoff({ groupId: group.id, targetChatId: archChat.chatId, handoffId: ho1Id })
      expect(approve1.alreadyApproved).not.toBe(true)
      expect(approve1.noOp).not.toBe(true)
      await approve1.wake
      expect(archWakes).toBe(1)

      // === Mutation ④ (part A): Re-approving same ho1Id is idempotent (noOp / 0 extra wakes) ===
      const approve1Again = pool.approveGroupHandoff({ groupId: group.id, targetChatId: archChat.chatId, handoffId: ho1Id })
      expect(approve1Again.noOp === true || approve1Again.alreadyApproved === true).toBe(true)
      await approve1Again.wake
      expect(archWakes).toBe(1)

      // Arch finishes and hands T-1 back to 验证官 for Round-2 verification
      const tasksAfterR1 = pool.getGroupDomain(group.id).tasks
      const t1AfterR1 = tasksAfterR1.find(t => t.id === 'T-1')!
      const backToVerifier = await mcpCall(grantA.url, grantA.token, 'update_task', {
        id: 'T-1',
        expectedVersion: t1AfterR1.version,
        status: 'doing',
        assignee: '验证官',
      })
      expect(backToVerifier.isError).toBe(false)

      // === Mutation ①: Round-2 verifier runs (stays in-flight), calls propose_handoff(taskId: T-1, target: 主设计架构) ===
      const r1Post = pool.postToGroupRoom(group.id, '@验证官 第一轮热身')
      await Promise.all(r1Post.wakes)

      const r2Post = pool.postToGroupRoom(group.id, '@验证官 开始 T-1 第二轮静态复测')
      await round2Running

      const prop2 = await mcpCall(grantV.url, grantV.token, 'propose_handoff', {
        target: '主设计架构',
        taskId: 'T-1',
        summary: '二轮复测仍有回归请修复',
        context: '静态复测仍命中报错',
      })
      expect(prop2.isError).toBe(false)
      const ho2Id = (JSON.parse(prop2.text) as { handoffId: string }).handoffId
      expect(ho2Id).not.toBe(ho1Id)

      // Click Approve WHILE 验证官 is STILL running (`sourceReplySeq === undefined`)!
      const approve2 = pool.approveGroupHandoff({ groupId: group.id, targetChatId: archChat.chatId, handoffId: ho2Id })
      expect(approve2.alreadyApproved).not.toBe(true)
      expect(approve2.noOp).not.toBe(true)
      expect(approve2.handoff?.state).toBe('approved')
      await approve2.wake
      expect(archWakes).toBe(2)

      // === Mutation ④ (part B): Re-approving ho2Id stays idempotent (0 extra wakes) ===
      const approve2Again = pool.approveGroupHandoff({ groupId: group.id, targetChatId: archChat.chatId, handoffId: ho2Id })
      expect(approve2Again.noOp === true || approve2Again.alreadyApproved === true).toBe(true)
      await approve2Again.wake
      expect(archWakes).toBe(2)

      releaseRound2()
      await Promise.all(r2Post.wakes)
    } finally {
      releaseRound2()
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Mutation ③: UI blocked task card does NOT show stale `已交接给 主设计架构` while Round-2 pending handoff exists', () => {
    const now = Date.now()
    const chats: PanelChat[] = [
      { chatId: 'chat-v', remoteSessionId: 'rv', cwd: '/repo', active: true, busy: true, inFlight: { message: 'retest', startedAt: now - 3000 }, lastActive: now, direct: true, botId: 'bot-v', groupId: 'grp-1' },
      { chatId: 'chat-a', remoteSessionId: 'ra', cwd: '/repo', active: true, busy: false, lastActive: now, direct: true, botId: 'bot-a', groupId: 'grp-1' },
    ]
    const bots: PanelBotProfile[] = [
      { id: 'bot-v', name: '验证官', purpose: 'test', defaultCwd: '/repo', createdAt: 1, updatedAt: now },
      { id: 'bot-a', name: '主设计架构', purpose: 'arch', defaultCwd: '/repo', createdAt: 1, updatedAt: now },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'LingCLI 专题',
      defaultCwd: '/repo',
      hostChatId: 'chat-v',
      members: [{ chatId: 'chat-v' }, { chatId: 'chat-a' }],
      createdAt: 1,
      updatedAt: now,
    }
    const entries: PanelGroupRoomEntry[] = [
      {
        seq: 5,
        kind: 'system',
        at: now - 60_000,
        event: 'handoff-approved',
        chatId: 'chat-a',
        authorName: '主设计架构',
        summary: '→ 已交接「修复 skill install」给 主设计架构',
        handoff: {
          handoffId: 'ho-round1',
          taskId: 'T-1',
          fromChatId: 'chat-v',
          fromName: '验证官',
          targetChatId: 'chat-a',
          approvedAt: now - 60_000,
          by: 'user',
        },
      },
    ]
    const handoffs: PanelGroupHandoff[] = [
      {
        handoffId: 'ho-round1',
        state: 'approved',
        proposedAt: now - 61_000,
        updatedAt: now - 60_000,
        fromChatId: 'chat-v',
        fromName: '验证官',
        targetChatId: 'chat-a',
        targetName: '主设计架构',
        taskId: 'T-1',
        intent: '第一轮修复',
      },
      {
        handoffId: 'ho-round2',
        state: 'pending',
        origin: 'tool',
        proposedAt: now - 1_000,
        updatedAt: now - 1_000,
        fromChatId: 'chat-v',
        fromName: '验证官',
        targetChatId: 'chat-a',
        targetName: '主设计架构',
        taskId: 'T-1',
        summary: '二轮复测仍有回归',
        context: '静态复测命中报错',
        intent: '二轮复测仍有回归',
      },
    ]
    const tasks: PanelGroupTask[] = [
      {
        id: 'T-1',
        title: '修复 skill install --by auto',
        status: 'blocked',
        assigneeChatId: 'chat-a',
        assigneeName: '主设计架构',
        blockedReason: '二轮复测仍有回归，请 @主设计架构 修复',
        createdBy: { kind: 'user', name: '用户' },
        updatedBy: { kind: 'bot', chatId: 'chat-v', name: '验证官' },
        version: 4,
        createdAt: now - 120_000,
        updatedAt: now - 1_000,
      },
    ]
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      groupId: 'grp-1',
      revision: 4,
      tasks,
      deletedTasks: [],
      boards: [],
      handoffs,
      memberAvailability: [],
      attentionNotices: [],
      fetchedAt: now,
    }
    const domainSource: GroupDomainSourceFace = {
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const roomSnap: RoomSnapshot = { status: 'ready', entries, handoffs, fetchedAt: now }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      reset: () => {},
      domain: domainSource,
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', fetchedAt: now, total: 0, entries: [] }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onApproveHandoff={async () => ({ handoff: handoffs[1]! })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const taskCard = container.querySelector('[data-domain-task="T-1"]')
    expect(taskCard).not.toBeNull()
    expect(taskCard!.textContent).not.toContain('已交接给 主设计架构')
  })
})
