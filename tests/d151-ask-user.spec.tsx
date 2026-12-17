// @vitest-environment jsdom
/**
 * D151 · Bot `ask_user` MCP Tool, "等你回复" Decision Card & Focus Direct Banner (2.1.8):
 *
 * ① Bot calls `ask_user` via MCP bridge -> persists `kind: 'user-ask'`, increments group
 *    `decisionCount` (amber badge), renders right-rail "等你回复" card (distinct from "交接")
 *    without "允许" button; invalid args (empty question, >4 options, >40 char option, or
 *    owner-only `resolvedBy`) are rejected with `isError: true`.
 * ② `ask_user` with `options[]` -> renders quick option buttons; clicking an option sends a
 *    quoted reply `↩ 回复你的提问: ...` to that Bot, marks ask `replied` (`resolvedBy: 'user'`),
 *    removes card, and decrements amber count.
 * ③ Clicking "回复" button -> focuses GroupRoomView composer, targets that Bot (`@Bot `),
 *    shows quoted-question strip, and submitting sends the quoted message & resolves the ask.
 * ④ Prose-only question without calling `ask_user` -> ZERO `user-ask` event, ZERO card.
 * ⑤ Zero Bot-to-Bot wake across all `ask_user` calls; `resolvedBy` is strictly `'user'` and
 *    cannot be forged by a Bot.
 * ⑥ Both Group Room and Focus Direct (`focusChatId !== null`): Focus Direct header shows amber
 *    "等你回复" badge + inline ask banner with options/reply, and replying in Focus Direct sends
 *    via `postToGroupMember` with quote and clears the ask.
 * ⑦ Pending `user-ask` does NOT expire after 30 minutes (or 2+ hours); only user reply,
 *    dismissal, bot removal, or session reset resolves it.
 *
 * @module dsh-acp-resume/tests/d151-ask-user.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import { GROUP_CONTEXT_MCP_TOOLS, MainContextBridge } from '../src/main-context-bridge.ts'
import { buildGroupTrustedSummary, GroupRoomLog } from '../src/bot-group-store.ts'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  PanelBot,
  PanelChat,
  PanelGroup,
  PanelGroupUserAsk,
} from '../src/client/face.ts'
import type {
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
} from '../src/client/workbench-source.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

const bridges: MainContextBridge[] = []

afterEach(async () => {
  cleanup()
  while (bridges.length > 0) {
    await bridges.pop()!.dispose().catch(() => {})
  }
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

async function setupPoolWithBridge(replyText = '收到，我继续处理。') {
  const storageDir = makeTempDir('d151-pool-')
  const sentPrompts: { chatId: string; text: string }[] = []
  let nextRemote = 0
  const bridge = new MainContextBridge({
    readSessionEvents: async () => [],
  })
  bridges.push(bridge)

  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    registryPath: join(storageDir, 'registry.json'),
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
          const text = blocks
            .map(b => (b['type'] === 'text' && typeof b['text'] === 'string' ? b['text'] : ''))
            .filter(Boolean)
            .join('\n')
          sentPrompts.push({ chatId: sid, text })
          return {
            output: replyText ? [{ type: 'text', text: replyText }] : [],
            stopReason: 'completed' as const,
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )

  const botA = pool.createBot({ name: '架构师', defaultCwd: storageDir })
  const botB = pool.createBot({ name: '验证官', defaultCwd: storageDir })
  const group = pool.createGroup({ name: '发布评审群', defaultCwd: storageDir })
  const addedA = await pool.addGroupBot(group.id, botA.id)
  const addedB = await pool.addGroupBot(group.id, botB.id)
  const chatA = addedA.chatId
  const chatB = addedB.chatId

  const grantA = await bridge.issueGroup(chatA)
  const tokenA = grantA.token

  async function callMcp(token: string, name: string, args: Record<string, unknown>) {
    const res = await fetch(grantA.url, {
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
      result?: { isError?: boolean; content?: readonly { text?: string }[] }
      error?: { message?: string }
    }
    return json
  }

  return { storageDir, pool, bridge, group, botA, botB, chatA, chatB, tokenA, callMcp, sentPrompts }
}

describe('D151 · ask_user MCP tool, right-rail card & Focus Direct banner', () => {
  it('① exposes ask_user tool, validates args, persists kind:user-ask, increments amber decisionCount, and renders distinct "等你回复" card without Approve', async () => {
    expect(GROUP_CONTEXT_MCP_TOOLS.some(tool => tool.name === 'ask_user')).toBe(true)

    const { pool, group, chatA, tokenA, callMcp, sentPrompts } = await setupPoolWithBridge()
    const summary = buildGroupTrustedSummary({
      groupId: group.id,
      groupName: group.name,
      selfChatId: chatA,
      peers: [{ chatId: chatA, name: '架构师', cwd: '/tmp' }],
      hasGroupMcp: true,
    })
    expect(summary).toContain('ask_user')

    const isRejected = (res: { result?: { isError?: boolean }; error?: { message?: string } }): boolean =>
      res.result?.isError === true || res.error !== undefined

    // Reject empty question
    const emptyRes = await callMcp(tokenA, 'ask_user', { question: '   ' })
    expect(isRejected(emptyRes)).toBe(true)

    // Reject >4 options
    const tooManyOpts = await callMcp(tokenA, 'ask_user', {
      question: '选哪个方案？',
      options: ['A', 'B', 'C', 'D', 'E'],
    })
    expect(isRejected(tooManyOpts)).toBe(true)

    // Reject option >40 chars
    const longOpt = await callMcp(tokenA, 'ask_user', {
      question: '选哪个方案？',
      options: ['x'.repeat(41)],
    })
    expect(isRejected(longOpt)).toBe(true)

    // Reject owner-only `resolvedBy`
    const forgedRes = await callMcp(tokenA, 'ask_user', {
      question: '选哪个方案？',
      resolvedBy: 'user',
    })
    expect(isRejected(forgedRes)).toBe(true)

    // Valid ask_user call
    const okRes = await callMcp(tokenA, 'ask_user', {
      question: '灰度发布先切 10% 还是直接蓝绿全切？',
      context: '测试环境均已通过，两种方案回滚时间都在 30 秒内。',
      options: ['先切 10% 灰度', '蓝绿全切'],
    })
    expect(okRes.result?.isError).not.toBe(true)
    const payload = JSON.parse(okRes.result?.content?.[0]?.text ?? '{}') as { ok?: boolean; askId?: string; state?: string }
    expect(payload.ok).toBe(true)
    expect(payload.state).toBe('pending')
    expect(payload.askId).toMatch(/^ask-/)

    // Mutation ⑤: ZERO Bot-to-Bot wake
    expect(sentPrompts).toHaveLength(0)

    // Group projection amber decisionCount increments by 1
    const projected = pool.projectGroup(pool.getGroup(group.id)!)
    expect(projected.decisionCount).toBe(1)

    // Domain snapshot carries userAsks
    const domain = pool.getGroupDomain(group.id)
    expect(domain.userAsks).toHaveLength(1)
    expect(domain.userAsks[0]!.question).toBe('灰度发布先切 10% 还是直接蓝绿全切？')
    expect(domain.userAsks[0]!.options).toEqual(['先切 10% 灰度', '蓝绿全切'])

    // Right rail renders "等你回复" card (distinct from "交接") without "允许" button
    const domainSnap1: GroupDomainSnapshot = {
      status: 'ready',
      tasksRevision: 0,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      userAsks: domain.userAsks as readonly PanelGroupUserAsk[],
    }
    const domainSource: GroupDomainSourceFace = {
      getSnapshot: () => domainSnap1,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const { container } = render(
      <SharedDomainPanel
        domain={domainSource}
        wide
        onReplyUserAsk={vi.fn(async () => {})}
        onFocusReplyUserAsk={vi.fn()}
        onDismissUserAsk={vi.fn(async () => {})}
        t={t}
      />,
    )
    const card = container.querySelector(`[data-decision-user-ask="${payload.askId}"]`)
    expect(card).not.toBeNull()
    expect(card!.textContent).toContain('等你回复')
    expect(card!.textContent).toContain('灰度发布先切 10% 还是直接蓝绿全切？')
    expect(container.querySelector('[data-decision-badge]')?.textContent).toBe('(1)')
    expect(card!.querySelector('[data-decision-approve]')).toBeNull()
    expect(card!.querySelectorAll('[data-user-ask-option]')).toHaveLength(2)
    expect(card!.querySelector(`[data-user-ask-reply="${payload.askId}"]`)).not.toBeNull()
  })

  it('② clicking an option sends quoted reply to that Bot, resolves ask with resolvedBy:user, clears card & decrements amber', async () => {
    const { pool, group, tokenA, callMcp, sentPrompts } = await setupPoolWithBridge()
    const okRes = await callMcp(tokenA, 'ask_user', {
      question: '需要顺便升级依赖吗？',
      options: ['只修 bug 不升级', '一起升级'],
    })
    const { askId } = JSON.parse(okRes.result?.content?.[0]?.text ?? '{}') as { askId: string }

    const replyResult = pool.replyGroupUserAsk({
      groupId: group.id,
      askId,
      text: '只修 bug 不升级',
      chosenOption: '只修 bug 不升级',
    })
    expect(replyResult.ask.state).toBe('replied')
    expect(replyResult.ask.resolvedBy).toBe('user')
    expect(replyResult.ask.chosenOption).toBe('只修 bug 不升级')
    expect(replyResult.post.text).toContain('↩ 回复你的提问: 需要顺便升级依赖吗？')
    expect(replyResult.post.text).toContain('只修 bug 不升级')

    await Promise.all(replyResult.wakes)
    expect(sentPrompts).toHaveLength(1)
    expect(sentPrompts[0]!.text).toContain('↩ 回复你的提问: 需要顺便升级依赖吗？')
    expect(sentPrompts[0]!.text).toContain('只修 bug 不升级')

    // Amber badge decrements to 0
    const projected = pool.projectGroup(pool.getGroup(group.id)!)
    expect(projected.decisionCount ?? 0).toBe(0)
  })

  it('③ clicking "回复" focuses GroupRoomView composer targeting that Bot with quoted ask strip, and sending resolves with quote', async () => {
    const now = Date.now()
    const ask: PanelGroupUserAsk = {
      askId: 'ask-reply-1',
      fromChatId: 'chat-a',
      fromName: '架构师',
      question: '数据库迁移窗口选周六凌晨还是周日凌晨？',
      context: '预计停服 5 分钟。',
      options: ['周六凌晨', '周日凌晨'],
      state: 'pending',
      createdAt: now,
      updatedAt: now,
    }
    const group: PanelGroup = {
      id: 'grp-1',
      name: '核心研发群',
      defaultCwd: '/tmp',
      hostChatId: 'chat-a',
      decisionCount: 1,
      members: [{ chatId: 'chat-a', displayName: '架构师' }],
      createdAt: now,
      updatedAt: now,
    }
    const bot: PanelBot = {
      id: 'bot-a',
      name: '架构师',
      backend: 'fake',
      defaultCwd: '/tmp',
      createdAt: now,
      updatedAt: now,
    }
    const chat: PanelChat = {
      chatId: 'chat-a',
      backend: 'fake',
      cwd: '/tmp',
      botId: 'bot-a',
      live: true,
      busy: false,
      createdAt: now,
      lastUsedAt: now,
    }
    const domainSnap: GroupDomainSnapshot = {
      status: 'ready',
      groupId: group.id,
      tasks: [],
      deletedTasks: [],
      boards: [],
      handoffs: [],
      userAsks: [ask],
      tasksVersion: 0,
    }
    const roomSnap: GroupRoomSnapshot = {
      status: 'ready',
      groupId: group.id,
      group,
      entries: [],
      handoffs: [],
      userAsks: [ask],
    }
    const domainSource: GroupDomainSourceFace = {
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      domain: domainSource,
    }
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: ['chat-a'], skipped: [] }))
    const onReplyUserAsk = vi.fn(async () => {})
    const idleDetailSnap = { status: 'idle' as const, live: false, blocks: [], text: '' }
    const idleDetailSource = { getSnapshot: () => idleDetailSnap, subscribe: () => () => {} }

    const { container } = render(
      <GroupRoomView
        group={group}
        chats={[chat]}
        bots={[bot]}
        source={roomSource}
        tabVisible
        onPostMessage={onPostMessage}
        onReplyUserAsk={onReplyUserAsk}
        onDismissUserAsk={vi.fn(async () => {})}
        onOpenChat={vi.fn()}
        onOpenGroupSettings={vi.fn()}
        sourceFor={() => idleDetailSource}
        t={t}
      />,
    )

    const replyBtn = container.querySelector<HTMLButtonElement>('[data-user-ask-reply="ask-reply-1"]')
    expect(replyBtn).not.toBeNull()
    fireEvent.click(replyBtn!)

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[data-room-input]')
    expect(textarea).not.toBeNull()
    expect(textarea!.value).toContain('@架构师 ')
    const quoteBar = container.querySelector('[data-room-ask-quote="ask-reply-1"]')
    expect(quoteBar).not.toBeNull()
    expect(quoteBar!.textContent).toContain('数据库迁移窗口选周六凌晨还是周日凌晨？')

    // User finishes typing custom answer and clicks Send (D155: routes strictly via onReplyUserAsk -> explicit target only)
    fireEvent.change(textarea!, { target: { value: '@架构师 改到下周三凌晨两点执行' } })
    const sendBtn = container.querySelector<HTMLButtonElement>('[data-room-send]')
    fireEvent.click(sendBtn!)

    await waitFor(() => {
      expect(onReplyUserAsk).toHaveBeenCalledTimes(1)
    })
    expect(onPostMessage).toHaveBeenCalledTimes(0)
    expect(onReplyUserAsk).toHaveBeenCalledWith('ask-reply-1', '改到下周三凌晨两点执行', undefined, false)
  })

  it('④ prose-only question without calling ask_user produces ZERO user-ask events and ZERO amber count', async () => {
    const { pool, group } = await setupPoolWithBridge('请问你是想先发布灰度，还是直接全量发布？')
    const posted = pool.postToGroupRoom(group.id, '@架构师 检查下发布方案')
    await Promise.all(posted.wakes)

    expect(pool.reconcileGroupUserAsks(group.id)).toHaveLength(0)
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount ?? 0).toBe(0)
  })

  it('⑥ Focus Direct shows amber "等你回复" header badge + inline ask banner with options, and replying via Focus Direct resolves the ask', async () => {
    const { pool, group, chatA, tokenA, callMcp, sentPrompts } = await setupPoolWithBridge()
    const okRes = await callMcp(tokenA, 'ask_user', {
      question: '直聊确认：是否保留旧版兼容路由？',
      options: ['保留一版', '直接清理'],
    })
    const { askId } = JSON.parse(okRes.result?.content?.[0]?.text ?? '{}') as { askId: string }

    // Render Focus Direct UI for chatA
    const now = Date.now()
    const asks = pool.reconcileGroupUserAsks(group.id) as readonly PanelGroupUserAsk[]
    const panelGroup = pool.projectGroup(group) as unknown as PanelGroup
    const bot: PanelBot = { id: 'bot-a', name: '架构师', backend: 'fake', defaultCwd: '/tmp', createdAt: now, updatedAt: now }
    const chat: PanelChat = { chatId: chatA, backend: 'fake', cwd: '/tmp', botId: 'bot-a', live: true, busy: false, createdAt: now, lastUsedAt: now }
    const focusDomainSnap: GroupDomainSnapshot = { status: 'ready', tasksRevision: 0, tasks: [], deletedTasks: [], boards: [], handoffs: [], userAsks: asks }
    const focusRoomSnap: GroupRoomSnapshot = { status: 'ready', group: panelGroup, entries: [], handoffs: [], userAsks: asks }
    const domainSource: GroupDomainSourceFace = {
      getSnapshot: () => focusDomainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => focusRoomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      domain: domainSource,
    }
    const idleDetailSnap = { status: 'idle' as const, live: false, blocks: [], text: '' }
    const idleDetailSource = { getSnapshot: () => idleDetailSnap, subscribe: () => () => {} }
    const onReplyUserAsk = vi.fn(async (id: string, text: string, option?: string, viaFocus?: boolean) => {
      const r = pool.replyGroupUserAsk({ groupId: group.id, askId: id, text, chosenOption: option, viaFocus })
      await Promise.all(r.wakes)
    })

    const { container } = render(
      <GroupRoomView
        group={panelGroup}
        chats={[chat]}
        bots={[bot]}
        source={roomSource}
        tabVisible
        focusChatId={chatA}
        onPostMessage={vi.fn(async () => ({ wokenChatIds: [], skipped: [] }))}
        onSendDirectMessage={vi.fn(async () => ({}))}
        onReplyUserAsk={onReplyUserAsk}
        onDismissUserAsk={vi.fn(async () => {})}
        onOpenChat={vi.fn()}
        onOpenGroupSettings={vi.fn()}
        sourceFor={() => idleDetailSource}
        t={t}
      />,
    )

    // Focus Direct header has amber "等你回复" badge + inline banner with options
    const focusBadge = container.querySelector('[data-focus-waiting-badge]')
    expect(focusBadge).not.toBeNull()
    expect(focusBadge!.textContent).toContain('等你回复')
    const focusBanner = container.querySelector(`[data-focus-user-ask-banner="${askId}"]`)
    expect(focusBanner).not.toBeNull()
    const optBtn = focusBanner!.querySelector<HTMLButtonElement>('[data-user-ask-option="0"]')
    expect(optBtn).not.toBeNull()
    fireEvent.click(optBtn!)

    await waitFor(() => {
      expect(onReplyUserAsk).toHaveBeenCalledWith(askId, '保留一版', '保留一版', true)
    })
    expect(sentPrompts).toHaveLength(1)
    expect(sentPrompts[0]!.text).toContain('↩ 回复你的提问: 直聊确认：是否保留旧版兼容路由？')
    expect(pool.reconcileGroupUserAsks(group.id)[0]!.state).toBe('replied')
    expect(pool.reconcileGroupUserAsks(group.id)[0]!.resolvedBy).toBe('user')
  })

  it('⑦ pending user-ask NEVER expires after 30m or 2h, persists across reload, and resolves cleanly on user dismiss or session reset', async () => {
    const { storageDir, pool, group, chatA, tokenA, callMcp } = await setupPoolWithBridge()
    const okRes = await callMcp(tokenA, 'ask_user', {
      question: '需要支持多租户隔离吗？',
    })
    const { askId } = JSON.parse(okRes.result?.content?.[0]?.text ?? '{}') as { askId: string }

    // 2 hours later: STILL pending (does NOT expire like 30m handoffs)
    const twoHoursLater = Date.now() + 2 * 60 * 60 * 1000
    const asksLater = pool.reconcileGroupUserAsks(group.id, twoHoursLater)
    expect(asksLater).toHaveLength(1)
    expect(asksLater[0]!.state).toBe('pending')

    // Survives reload from disk jsonl
    const reloadedLog = new GroupRoomLog(join(storageDir, 'groups'))
    const rawEntries = reloadedLog.read(group.id)
    expect(rawEntries.some(e => e.kind === 'user-ask' && e.askId === askId)).toBe(true)

    // User dismiss resolves with resolvedBy: 'user'
    const dismissed = pool.dismissGroupUserAsk(group.id, askId)
    expect(dismissed.state).toBe('dismissed')
    expect(dismissed.resolvedBy).toBe('user')
    expect(pool.projectGroup(pool.getGroup(group.id)!).decisionCount ?? 0).toBe(0)

    // Another ask superseded on session reset
    const ok2 = await callMcp(tokenA, 'ask_user', { question: '第二个待决问题？' })
    const { askId: askId2 } = JSON.parse(ok2.result?.content?.[0]?.text ?? '{}') as { askId: string }
    await pool.resetChatSession(chatA)
    const afterReset = pool.reconcileGroupUserAsks(group.id).find(a => a.askId === askId2)
    expect(afterReset?.state).toBe('superseded')
  })
})
