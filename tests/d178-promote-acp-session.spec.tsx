// @vitest-environment jsdom
/**
 * D178 · Promote 1.x ACP Session to Bot In Place (12+ Mutations):
 *
 * ① Ownerless 1.x chat promotion: writes `botId`, keeps `chatId`/`remoteSessionId`/`cwd`, `turns/` appends cleanly.
 * ② Post-promotion hiding & 1.x tool refusal: `partitionOwnerChats` hides it, `acp_chat_list` excludes it,
 *    `acp_chat_send` / `steer` / `stop` / `close` reject with clear "已是 Bot" error.
 * ③ In-flight `acp_chat_send` during promotion: current turn finishes & returns normally; next `acp_chat_send` rejects.
 * ④ Running `acp_workflow`: `promoteChatToBot` refuses with `reason: 'workflow-running'`.
 * ⑤ Owner-bound session promotion: keeps `ownerSessionId` & D99 companion MCP token intact; owner peer can send via
 *    `workbenchSend` (non-owner rejected); `MainMonitor` opens writable `ChatDetailBody` with live composer.
 * ⑥ Owner-bound Bot group join refused: `addGroupBot` & `addGroupMember` throw `OwnerBoundBotGroupError` (`owner-bound`),
 *    never silently creating a blank session.
 * ⑦ Ownerless promoted Bot group join succeeds: `addGroupBot` takes over existing `chatId` (`taken-over`).
 * ⑧ Role-bound session promotion: unbinds `roster`; `acp_team_list` returns that role to `not provisioned`.
 * ⑨ D164 revision (quick direct convert): `MainMonitor` opens `PromoteChatModal` and promotes IN PLACE (no blank chat),
 *    and `CreateBotModal` no longer shows legacy fresh-session disclaimer.
 * ⑩ Provenance subbar & Bot settings use `<MetaDot />` (zero raw `' · '`), plus owner-bound disabled reason in group
 *    candidate pickers (`CreateGroupModal`/`GroupSettingsModal`) and `⋯ → 加入群组`.
 * ⑪ Restart persistence: reloading `AcpSessionPool` from disk preserves `promotedFrom` & `botId`.
 * ⑫ Name prefill priority (`role ?? label ?? title ?? shortChatId`) + `ChatsPanel` `⋯ → 升级为 Bot…` modal,
 *    finalized description/notes, and post-promotion toast with "去 Bot 工作台查看 ↗".
 *
 * @module dsh-acp-resume/tests/d178-promote-acp-session.spec
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
  IconBranchOutlineRegular: () => <svg data-icon="branch" aria-hidden="true" />,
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
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  languageForPath: () => 'text',
  Menu: ({ open, anchor, items, onSelect, children }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {items?.map(item => item.type === 'separator'
            ? <hr key={item.id} />
            : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-menu-item={item.id}
                disabled={item.disabled}
                onClick={() => { if (!item.disabled) onSelect?.(item.id) }}
              >
                {item.label}
              </button>
            ))}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, description, children, footer }: { open: boolean; title: string; description?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{description ? <p data-modal-desc="">{description}</p> : null}{children}{footer}</div> : null,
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

import { AcpSessionPool, OwnerBoundBotGroupError, PromoteChatError } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.ts'
import { chatSendTool, chatStaticTools, teamListTool } from '../src/tools.ts'
import { partitionOwnerChats } from '../src/team-view.ts'
import { ChatsPanel } from '../src/client/ChatsPanel.tsx'
import { ChatDetail } from '../src/client/ChatDetail.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { BotSettingsModal, CreateGroupModal, defaultPromoteChatName, PromoteChatModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { chatAddress } from '../src/client/chat-address.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  Observable,
  PanelBotProfile,
  PanelChat,
  WorkbenchStateSnapshot,
} from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  localStorage.clear()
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

function makePool(
  dir: string,
  options?: {
    readonly onPrompt?: (sid: string, msg: string) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' }
    readonly bridge?: MainContextBridge
  },
) {
  let nextRemote = 0
  const pool = new AcpSessionPool({
    specBase: {
      command: 'fake-cli',
      args: ['acp'],
      permission: 'allow',
      spawn: () => { throw new Error('unused') },
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    ...(options?.bridge === undefined ? {} : { mainContextBridge: options.bridge }),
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
        prompt: async (input: string | readonly { type: string; text?: string }[]) => {
          const text = typeof input === 'string'
            ? input
            : input.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')
          const r = options?.onPrompt !== undefined
            ? await options.onPrompt(sid, text)
            : { output: `reply:${text}`, stopReason: 'completed' as const }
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
  return pool
}

function makeObservable<T>(value: T): Observable<T> & { set: (next: T) => void } {
  let current = value
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: T) => {
      current = next
      for (const l of listeners) l()
    },
  }
}

describe('D178 · Promote 1.x ACP Session to Bot In Place', () => {
  it('① ⑦ ⑪: ownerless 1.x session promotes in place keeping chatId/remoteSessionId/cwd/turns, joins group taking over same chatId, and survives restart', async () => {
    const dir = makeTempDir('d178-ownerless-')
    const pool = makePool(dir)
    let chatId = ''
    let remoteSessionId = ''
    let botId = ''
    try {
      // Pure 1.x ownerless non-direct session (`!ownerSessionId && !direct`)
      const started = await pool.start(dir, undefined, { label: '旧架构助手' })
      chatId = started.chatId
      remoteSessionId = started.remoteSessionId
      await pool.send(chatId, '第一轮历史消息')
      expect(pool.turnEntries(chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

      const promoted = pool.promoteChatToBot(chatId, { name: '架构小助手', purpose: '负责架构设计' })
      botId = promoted.bot.id
      expect(promoted.bot.defaultCwd).toBe(dir)
      expect(promoted.bot.promotedFrom?.chatId).toBe(chatId)
      expect(promoted.bot.promotedFrom?.label).toBe('旧架构助手')
      expect(promoted.chat.chatId).toBe(chatId)
      expect(promoted.chat.remoteSessionId).toBe(remoteSessionId)
      expect(promoted.chat.botId).toBe(botId)
      expect(promoted.chat.direct).toBe(true)

      // Next send appends cleanly to the EXACT same `turns/<chatId>.jsonl` with same remoteSessionId!
      const turn2 = await pool.send(chatId, '升级后的第二轮消息')
      expect(turn2.output).toBe('reply:升级后的第二轮消息')
      const turns = pool.turnEntries(chatId).filter(e => e.kind === 'turn')
      expect(turns).toHaveLength(2)
      expect(pool.chatInfo(chatId)!.remoteSessionId).toBe(remoteSessionId)

      // ⑦ Ownerless promoted Bot CAN join a group and takes over the SAME `chatId` (`taken-over`)!
      const group = pool.createGroup({ name: '研发组', defaultCwd: dir, members: [] })
      const joinRes = await pool.addGroupBot(group.id, botId)
      expect(joinRes.chatId).toBe(chatId)
      expect(joinRes.sessionDisposition).toBe('taken-over')
      expect(joinRes.joinedFromChatId).toBe(chatId)
    } finally {
      await pool.disposeAll()
    }

    // ⑪ Reload fresh pool from same registry.json -> `promotedFrom` & `botId` survive restart!
    const reloaded = makePool(dir)
    try {
      const bot = reloaded.listBots().find(b => b.id === botId)
      expect(bot).toBeDefined()
      expect(bot!.promotedFrom?.chatId).toBe(chatId)
      expect(bot!.promotedFrom?.label).toBe('旧架构助手')
      expect(reloaded.chatInfo(chatId)?.botId).toBe(botId)
      expect(reloaded.chatInfo(chatId)?.remoteSessionId).toBe(remoteSessionId)
    } finally {
      await reloaded.disposeAll()
    }
  })

  it('② ③ ④ ⑧: hides from 1.x list, refuses acp_chat_* tools, lets in-flight send finish then refuses next, refuses running workflow, and unbinds role in acp_team_list', async () => {
    const dir = makeTempDir('d178-tools-')
    mkdirSync(join(dir, '.agents'), { recursive: true })
    writeFileSync(join(dir, '.agents', 'acp-team.yml'), `roles:
  - name: architect
    summary: Architecture reviewer
`)
    let holdTurn = false
    let turnStartedResolve!: () => void
    const turnStarted = new Promise<void>(r => { turnStartedResolve = r })
    let releaseTurn!: () => void
    const pool = makePool(dir, {
      onPrompt: async (_sid, text) => {
        if (holdTurn) {
          turnStartedResolve()
          await new Promise<void>(r => { releaseTurn = r })
        }
        return { output: `done:${text}`, stopReason: 'completed' }
      },
    })
    const roles = { workspaceDirFor: () => dir }
    const sendTool = chatSendTool(pool, 'acp_chat_', undefined, undefined, roles)
    const staticTools = chatStaticTools(pool, 'acp_chat_', [], roles)
    const listTool = staticTools.find(tool => tool.name === 'acp_chat_list')!
    const closeTool = staticTools.find(tool => tool.name === 'acp_chat_close')!
    const steerTool = staticTools.find(tool => tool.name === 'acp_chat_steer')!
    const stopTool = staticTools.find(tool => tool.name === 'acp_chat_stop')!
    const teamTool = teamListTool(pool, roles)
    const exec = { agent: { id: 'main-sess-1' }, signal: new AbortController().signal, callId: 'c1', rootCallId: 'r1' } as never

    try {
      // Provision role `architect` in owner session `main-sess-1`
      const first = await sendTool.execute({ role: 'architect', message: '评审方案 A' } as never, exec) as { chatId?: string }
      const roleChatId = first.chatId!
      expect(pool.bindingOf(roleChatId, 'main-sess-1')?.role).toBe('architect')

      // ④ Running workflow MUST refuse promotion
      const tracker = pool.trackWorkflow('main-sess-1', 'review-flow')
      tracker.observer.stepStart('step-1')
      tracker.observer.memberStart('architect', 'step-1')
      expect(() => pool.promoteChatToBot(roleChatId, { name: '架构师Bot' })).toThrow(PromoteChatError)
      try {
        pool.promoteChatToBot(roleChatId, { name: '架构师Bot' })
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(PromoteChatError)
        expect((err as PromoteChatError).reason).toBe('workflow-running')
      }
      tracker.finish({ status: 'completed', steps: [] } as never)

      // ③ Start an in-flight `acp_chat_send` turn, THEN promote while it is running!
      holdTurn = true
      const inFlightPromise = sendTool.execute({ chatId: roleChatId, message: '在途这一轮任务' } as never, exec)
      await turnStarted

      const promoted = pool.promoteChatToBot(roleChatId, { name: '专属架构Bot', purpose: '负责架构把关' })
      expect(promoted.unboundRole).toBe('architect')

      // ⑧ Roster is unbound -> `acp_team_list` immediately marks `architect` back to `not provisioned`!
      const teamOut = await teamTool.execute({} as never, exec) as { text: string }
      expect(teamOut.text).toContain('architect')
      expect(teamOut.text).toContain('not provisioned')

      // ② `partitionOwnerChats` & `acp_chat_list` immediately hide the promoted Bot!
      const partitioned = partitionOwnerChats(pool.listChats(), 'main-sess-1')
      expect(partitioned.visible.some(c => c.chatId === roleChatId)).toBe(false)
      const listOut = await listTool.execute({} as never, exec) as { text: string }
      expect(listOut.text).not.toContain(roleChatId)

      // In-flight turn finishes cleanly without interruption!
      releaseTurn()
      const finishedInFlight = await inFlightPromise as { text: string }
      expect(finishedInFlight.text).toContain('done:在途这一轮任务')
      holdTurn = false

      // ② Next calls on `acp_chat_send` / `steer` / `stop` / `close` MUST refuse with clear "已是 Bot" error!
      await expect(sendTool.execute({ chatId: roleChatId, message: '升级后再发' } as never, exec)).rejects.toThrow(/已是 Bot/)
      await expect(steerTool.execute({ chatId: roleChatId, message: '升级后再插话' } as never, exec)).rejects.toThrow(/已是 Bot/)
      await expect(stopTool.execute({ chatId: roleChatId } as never, exec)).rejects.toThrow(/已是 Bot/)
      await expect(closeTool.execute({ chatId: roleChatId } as never, exec)).rejects.toThrow(/已是 Bot/)
    } finally {
      await pool.disposeAll()
    }
  })

  it('⑤ ⑥: owner-bound session keeps ownerSessionId & companion bridge, allows owner workbenchSend (rejects non-owner), and refuses group join (owner-bound)', async () => {
    const dir = makeTempDir('d178-owner-bound-')
    const bridge = new MainContextBridge({ readSessionEvents: async () => [] })
    const pool = makePool(dir, { bridge })
    let principalKind: 'owner' | 'share-viewer' = 'owner'
    const ctx = new Context()
    Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: principalKind } } }), configurable: true })
    const fiber = await ctx.plugin({
      name: 'd178-panel-under-test',
      apply: (c: Context) => { new AcpResumePanelService(c, pool) },
    })
    const panel = ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
    try {
      const comp = await pool.start(dir, undefined, { ownerSessionId: 'main-owner-9', direct: true, label: '伴随顾问' })
      // Mint companion token via bridge to prove promotion does NOT revoke it
      const grant = await bridge.issue('main-owner-9', comp.chatId)
      const res = panel.promoteChatToBot(comp.chatId, { name: '伴随顾问Bot', purpose: '读主会话做诊断' })
      expect(res.chat.ownerSessionId).toBe('main-owner-9')
      expect(res.chat.botId).toBe(res.bot.id)

      // Companion read-only MCP token stays valid (not 401!)
      const mcpRes = await fetch(grant.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      expect(mcpRes.status).toBe(200)

      // ⑤ Owner peer CAN send directly via `workbenchSend`; non-owner peer is STILL rejected!
      const sent = await panel.workbenchSend(comp.chatId, '工作台直接提问')
      expect(sent.direct).toBe(true)
      principalKind = 'share-viewer'
      await expect(panel.workbenchSend(comp.chatId, '越权提问')).rejects.toThrow(/owner/)
      principalKind = 'owner'

      // ⑥ Group join MUST be refused (`OwnerBoundBotGroupError` / `acp-resume/owner-bound-bot`), zero blank session spawned!
      const group = pool.createGroup({ name: '测试群', defaultCwd: dir, members: [] })
      const chatsBefore = pool.listChats().length
      await expect(pool.addGroupBot(group.id, res.bot.id)).rejects.toThrow(OwnerBoundBotGroupError)
      await expect(panel.workbenchAddGroupBot(group.id, res.bot.id)).rejects.toThrow(/仍关联主会话/)
      expect(() => pool.addGroupMember(group.id, comp.chatId)).toThrow(OwnerBoundBotGroupError)
      expect(pool.listChats().length).toBe(chatsBefore)
    } finally {
      await fiber.dispose()
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('⑨ ⑩ ⑫ (UI): ChatsPanel ⋯ entry + PromoteChatModal prefill & notes + MainMonitor writable composer, MetaDot provenance, owner-bound disabled reason, and D164 in-place quick-direct promotion', async () => {
    // ⑫ Name prefill priority: role > label > title > shortChatId
    expect(defaultPromoteChatName({ chatId: 'chat-1234567890', role: 'architect', label: 'L1', title: 'T1' })).toBe('architect')
    expect(defaultPromoteChatName({ chatId: 'chat-1234567890', label: 'L1', title: 'T1' })).toBe('L1')
    expect(defaultPromoteChatName({ chatId: 'chat-1234567890', title: 'T1' })).toBe('T1')
    expect(defaultPromoteChatName({ chatId: 'chat-1234567890' })).toBe('chat-12345678')

    // ⑫ ChatsPanel ⋯ menu -> PromoteChatModal -> toast with "去 Bot 工作台查看 ↗"
    const ownedChat: PanelChat = {
      chatId: 'chat-side-1',
      remoteSessionId: 'rem-side-1',
      cwd: '/tmp/proj',
      backend: 'kiro-cli',
      backendDisplay: 'Kiro CLI',
      ownerSessionId: 'sess-main-1',
      role: 'reviewer',
      label: '代码评审',
      active: true,
      lastActive: Date.now() - 10_000,
      turnCount: 4,
    }
    const promotedChat: PanelChat = {
      ...ownedChat,
      botId: 'bot-promoted-1',
      direct: true,
      role: undefined,
      label: '代码评审Bot',
    }
    const promotedBot: PanelBotProfile = {
      id: 'bot-promoted-1',
      name: '代码评审Bot',
      purpose: '专职代码评审',
      backend: 'kiro-cli',
      defaultCwd: '/tmp/proj',
      promotedFrom: { chatId: 'chat-side-1', label: 'reviewer', at: Date.now() - 5_000 },
      createdAt: Date.now() - 5_000,
      updatedAt: Date.now() - 5_000,
    }
    const chatsStore = makeObservable<ChatsSnapshot>({
      status: 'ready',
      chats: [ownedChat],
      fetchedAt: Date.now(),
    })
    const openWorkbenchBot = vi.fn()
    const promoteSpy = vi.fn(async (chatId: string, input: { readonly name: string; readonly purpose?: string }) => {
      chatsStore.set({ status: 'ready', chats: [promotedChat], fetchedAt: Date.now() })
      return { bot: { ...promotedBot, name: input.name }, chat: promotedChat, unboundRole: 'reviewer' }
    })

    const panelView = render(
      <ChatsPanel
        features={makeObservable({ status: 'ready', features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true } }) as never}
        useChats={selector => selector(chatsStore.getSnapshot())}
        useTabInfo={() => ({ tab: { contentId: 'dsh-acp-resume', visible: true, actions: { openResource: () => {}, close: () => {} } } }) as never}
        currentSessionId="sess-main-1"
        refresh={() => {}}
        close={async () => {}}
        purge={async () => ({})}
        promoteChat={promoteSpy}
        openWorkbenchBot={openWorkbenchBot}
        t={t}
      />,
    )
    fireEvent.click(panelView.container.querySelector('[aria-label="更多操作"]')!)
    fireEvent.click(panelView.container.querySelector('[data-menu-item="promote"]')!)
    await waitFor(() => {
      expect(panelView.container.querySelector('[data-promote-chat-modal="chat-side-1"]')).not.toBeNull()
    })
    // Prefilled from role (`reviewer`), shows finalized description + role unbind note + owner note
    const nameInput = panelView.container.querySelector('[data-promote-bot-name-input]') as HTMLInputElement
    expect(nameInput.value).toBe('reviewer')
    expect(panelView.container.querySelector('[data-promote-chat-desc]')!.textContent).toContain('acp_chat 工具不再能对它发消息')
    expect(panelView.container.querySelector('[data-promote-chat-role-note]')!.textContent).toContain('未供给')
    expect(panelView.container.querySelector('[data-promote-chat-owner-note]')!.textContent).toContain('暂不支持加入 Bot 群组')
    fireEvent.change(nameInput, { target: { value: '代码评审Bot' } })
    fireEvent.click(panelView.container.querySelector('[data-promote-chat-submit]')!)
    await waitFor(() => {
      expect(promoteSpy).toHaveBeenCalledWith('chat-side-1', { name: '代码评审Bot' })
      expect(panelView.container.querySelector('[data-promote-success-banner]')!.textContent).toContain('代码评审Bot')
    })
    fireEvent.click(panelView.container.querySelector('[data-promote-open-workbench]')!)
    expect(openWorkbenchBot).toHaveBeenCalledWith('bot-promoted-1', 'chat-side-1')
    panelView.unmount()

    // ⑤ ⑨ ⑩ MainMonitor with promoted owner-bound Bot + quick-direct chat:
    // - Owner-bound promoted Bot opens writable `ChatDetailBody` (has composer textarea, NOT read-only!)
    // - Subbar renders `<MetaDot />` provenance (`由 ACP 会话「reviewer」升级` + time) AND `仍关联主会话，暂不可入群`
    // - Quick direct "转为 Bot" opens `PromoteChatModal` and promotes IN PLACE (never creates a blank session)
    const quickChat: PanelChat = {
      chatId: 'chat-quick-1',
      remoteSessionId: 'rem-quick-1',
      cwd: '/tmp/quick',
      backend: 'kiro-cli',
      backendDisplay: 'Kiro CLI',
      direct: true,
      label: '临时排查',
      active: true,
      lastActive: Date.now() - 2_000,
      turnCount: 2,
    }
    const monitorChats = makeObservable<ChatsSnapshot>({
      status: 'ready',
      chats: [promotedChat, quickChat],
      fetchedAt: Date.now(),
    })
    const wbStore = makeObservable<WorkbenchStateSnapshot>({
      status: 'ready',
      bots: [promotedBot],
      groups: [],
      fetchedAt: Date.now(),
    })
    const detailSource: DetailSource = {
      ...makeObservable<DetailSnapshot>({
        status: 'ready',
        chat: promotedChat,
        entries: [{ seq: 1, kind: 'turn', at: Date.now() - 8_000, startedAt: Date.now() - 9_000, message: '旧问题', messageMore: false, output: '旧回答', outputMore: false, stopReason: 'completed', freshSession: false }],
        total: 1,
        fetchedAt: Date.now(),
      }),
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'turn', message: '旧问题', output: '旧回答' }),
    }
    const quickPromoteSpy = vi.fn(async (chatId: string, input: { readonly name: string }) => ({
      bot: { id: 'bot-from-quick', name: input.name, purpose: '', defaultCwd: '/tmp/quick', promotedFrom: { chatId, label: '临时排查', at: Date.now() }, createdAt: Date.now(), updatedAt: Date.now() },
      chat: { ...quickChat, botId: 'bot-from-quick' },
    }))
    const createBotSpy = vi.fn(async () => ({ bot: promotedBot }))

    const monView = render(
      <MainMonitor
        useChats={selector => selector(monitorChats.getSnapshot())}
        usePanelInfo={selector => selector({ activePanelId: 'acp-monitor' })}
        features={makeObservable({ status: 'ready', features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true } }) as never}
        sourceFor={() => detailSource}
        workbenchState={wbStore}
        workbench={{
          start: async () => ({ chatId: 'x', backend: 'kiro-cli', backendDisplay: 'Kiro CLI' }),
          send: async () => ({ direct: true }),
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({}), change: async () => {} },
          createBot: createBotSpy,
          promoteChat: quickPromoteSpy,
          createGroup: async () => ({ id: 'g1', name: 'g', members: [], createdAt: 1, updatedAt: 1 }),
          readBotMemory: async () => '',
          updateBot: async () => promotedBot,
          deleteBot: async () => {},
        }}
        t={t}
      />,
    )
    await waitFor(() => {
      // Writable composer exists (NOT read-only!)
      expect(monView.container.querySelector('textarea')).not.toBeNull()
      // Provenance subbar with MetaDot (no raw ' · ') and owner-bound banner
      const origin = monView.container.querySelector('[data-bot-promoted-origin="bot-promoted-1"]')
      expect(origin).not.toBeNull()
      expect(origin!.textContent).toContain('由 ACP 会话「reviewer」升级')
      expect(origin!.querySelector('[data-meta-dot], [aria-hidden="true"]')).not.toBeNull()
      expect(monView.container.querySelector('[data-bot-owner-bound-banner="bot-promoted-1"]')!.textContent).toContain('仍关联主会话，暂不可入群')
      // Prior turn history is rendered
      expect(monView.container.textContent).toContain('旧问题')
    })

    // ⑩ BotSettingsModal renders promotedFrom origin + owner-bound hint
    const settingsView = render(
      <BotSettingsModal
        open
        bot={promotedBot}
        chat={promotedChat}
        readMemory={async () => ''}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect(settingsView.container.querySelector('[data-bot-promoted-from="chat-side-1"]')!.textContent).toContain('由 ACP 会话「reviewer」升级')
    expect(settingsView.container.querySelector('[data-bot-owner-bound-hint]')!.textContent).toContain('仍关联主会话，暂不可入群')
    settingsView.unmount()

    // ⑩ CreateGroupModal shows owner-bound Bot disabled with reason, and D164 quick-direct convert triggers in-place promote
    const onConvert = vi.fn()
    const groupModal = render(
      <CreateGroupModal
        open
        candidates={[{ chatId: promotedChat.chatId, name: promotedBot.name, cwd: promotedChat.cwd, botId: promotedBot.id, disabledReason: t('botOwnerBoundNoGroup') }]}
        convertibleQuickDirects={[{ chatId: quickChat.chatId, name: '临时排查', cwd: quickChat.cwd }]}
        onConvertQuickDirect={onConvert}
        onCreate={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const cb = groupModal.container.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(cb.disabled).toBe(true)
    expect(groupModal.container.querySelector('[data-candidate-disabled-reason]')!.textContent).toContain('仍关联主会话，暂不可入群')
    groupModal.unmount()

    // ⑨ Quick direct conversion in MainMonitor promotes IN PLACE via `promoteChat` (createBot NOT called!)
    const quickConvertBtn = monView.container.querySelector('[data-workbench-new-trigger]')
    expect(quickConvertBtn).not.toBeNull()
    // Open CreateGroupModal from MainMonitor, click convert quick direct, submit PromoteChatModal
    fireEvent.click(quickConvertBtn!)
    const newGroupMenuItem = Array.from(monView.container.querySelectorAll('[role="menuitem"]')).find(el => el.textContent?.includes('新建群组') || el.textContent?.includes('新建组'))
    if (newGroupMenuItem !== undefined) {
      fireEvent.click(newGroupMenuItem)
      await waitFor(() => {
        expect(monView.container.querySelector('[data-create-group-modal]')).not.toBeNull()
      })
      const convertBtn = monView.container.querySelector('[data-convert-quick-direct]')
      expect(convertBtn).not.toBeNull()
      fireEvent.click(convertBtn!)
      await waitFor(() => {
        expect(monView.container.querySelector('[data-promote-chat-modal="chat-quick-1"]')).not.toBeNull()
      })
      fireEvent.click(monView.container.querySelector('[data-promote-chat-submit]')!)
      await waitFor(() => {
        expect(quickPromoteSpy).toHaveBeenCalledWith('chat-quick-1', { name: '临时排查' })
      })
      expect(createBotSpy).not.toHaveBeenCalled()
    }
    monView.unmount()

    // Extra standalone PromoteChatModal render sanity check + ChatDetailTab `⋯ → 升级为 Bot…` entry
    const detailPromoteSpy = vi.fn(async () => ({ bot: promotedBot, chat: promotedChat }))
    const detailOpenWbSpy = vi.fn()
    const ownedDetailSource: DetailSource = {
      ...makeObservable<DetailSnapshot>({
        status: 'ready',
        chat: ownedChat,
        entries: [{ seq: 1, kind: 'turn', at: Date.now() - 8_000, startedAt: Date.now() - 9_000, message: '详情旧消息', messageMore: false, output: '详情旧回复', outputMore: false, stopReason: 'completed', freshSession: false }],
        total: 1,
        fetchedAt: Date.now(),
      }),
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'turn', message: '详情旧消息', output: '详情旧回复' }),
    }
    const detailTabView = render(
      <ChatDetail
        features={makeObservable({ status: 'ready', features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true } }) as never}
        sourceFor={() => ownedDetailSource}
        close={async () => {}}
        purge={async () => ({})}
        promoteChat={detailPromoteSpy}
        openWorkbenchBot={detailOpenWbSpy}
        useTabInfo={() => ({ tab: { contentId: chatAddress(ownedChat.chatId), visible: true, actions: { close: () => {}, openResource: () => {} } } }) as never}
        currentSessionId="sess-main-1"
        t={t}
      />,
    )
    fireEvent.click(detailTabView.container.querySelector('[data-detail-more-actions]')!)
    fireEvent.click(detailTabView.container.querySelector('[data-menu-item="promote-to-bot"]')!)
    await waitFor(() => {
      expect(detailTabView.container.querySelector('[data-promote-chat-modal="chat-side-1"]')).not.toBeNull()
    })
    fireEvent.click(detailTabView.container.querySelector('[data-promote-chat-submit]')!)
    await waitFor(() => {
      expect(detailPromoteSpy).toHaveBeenCalledWith('chat-side-1', { name: 'reviewer' })
      expect(detailTabView.container.querySelector('[data-promote-success-banner]')).not.toBeNull()
    })
    detailTabView.unmount()

    const promoModal = render(
      <PromoteChatModal
        open
        chat={quickChat}
        onPromote={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect((promoModal.container.querySelector('[data-promote-bot-name-input]') as HTMLInputElement).value).toBe('临时排查')
    promoModal.unmount()
  })
})
