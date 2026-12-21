// @vitest-environment jsdom
/**
 * D179 · 2.3.0 Kiro Reverify Fixes (M1 + Low + Weakest 3 Cases + Surviving Mutations):
 *
 * M1 Host:
 *   ① 1.x panel `ownedChat` Remote methods (`send`, `steer`, `close`, `purge`, `chatOptions`,
 *     `setChatModel`, `setChatEffort`) MUST reject promoted Bots with `acp-resume/promoted-to-bot`
 *     ("已是 Bot，请在「Bot 群组」工作台操作"); `purge` deletes ZERO local records or turn logs (no orphan Bot).
 *   ② Read-only `turns` remains readable on promoted chats.
 *
 * M1 Client:
 *   ③ Opening a legacy 1.x detail URL (`dsh-resource://acp-resume-chat/<chatId>`) for an already-promoted
 *     Bot renders strictly read-only: NO textarea composer, NO Release/Delete/Settings, top banner
 *     `[data-promoted-bot-banner]` with "已升级为 Bot" + "去 Bot 工作台查看 ↗", and `⋯` menu containing ONLY
 *     "去 Bot 工作台查看 ↗".
 *   ④ An already-open 1.x `ChatDetail` tab flips immediately to read-only + banner as soon as external
 *     promotion (e.g. from `ChatsPanel`) refreshes its `DetailSource` snapshot with `botId`.
 *
 * Real D17 LocalJobRegistry + `job_kill` + `acp_chat_stop`:
 *   ⑤ Real `LocalJobRegistry` + real `mock-acp-server.ts` subprocess:
 *     - Promote while a D17 background job is in flight -> `acp_chat_stop` rejects mentioning `job_kill`,
 *       while real `jobs.kill(jobId)` cleanly kills the in-flight turn (`killed`, `inFlight` cleared).
 *     - Promote while another D17 background job is in flight and let it finish -> completes with full
 *       result intact, then next `acp_chat_send` rejects with "已是 Bot".
 *
 * Low Fixes + Surviving Mutations + Documented Known Limitation:
 *   ⑥ `workbenchCreateGroup` rejects owner-bound promoted Bot with `RemoteError.code === 'acp-resume/owner-bound-bot'`.
 *   ⑦ Atomic rollback when `roster.removeChat` fails (zero orphan Bot, `entry.botId` restored);
 *     plus stale-roster self-heal & `botId` guard in `resolveRole` / `assertRoleSendable` / `sendByRole`.
 *   ⑧ Surviving mutations pinned per D178 final semantics:
 *     - Owner-bound non-direct 1.x chat promoted -> `direct` stays `undefined` (NOT flipped to `true`);
 *       ownerless non-direct 1.x chat promoted -> `direct === true`.
 *     - Promoted chat's `label` updates to Bot name while `bot.promotedFrom.label` keeps pre-promotion label.
 *   ⑨ Known limitation documented for D179: owner-bound promoted Bot creating a fresh ownerless session
 *     via `startBotChat` allows `addGroupBot` on that blank session (zero main-session leak).
 *
 * @module dsh-acp-resume/tests/d179-reverify-fixes.spec
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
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
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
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
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, description, children, footer }: { open: boolean; title: string; description?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{description ? <p>{description}</p> : null}{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import { AcpResumePanelService, PANEL_SERVICE_KEY } from '../src/panel.ts'
import { chatSendTool, chatStaticTools } from '../src/tools.ts'
import { ChatDetail } from '../src/client/ChatDetail.tsx'
import { chatAddress } from '../src/client/chat-address.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSnapshot, DetailSource, Observable, PanelChat } from '../src/client/face.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = resolve('tests/mock-acp-server.ts')

const temps: string[] = []
const pools: AcpSessionPool[] = []
const cleanups: (() => unknown)[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  cleanup()
  for (const fn of cleanups.splice(0).reverse()) await fn()
  await Promise.allSettled(pools.splice(0).map(p => p.disposeAll()))
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true })
})

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeMockPool(dir: string): AcpSessionPool {
  let seq = 0
  const pool = new AcpSessionPool({
    specBase: { command: 'fake-cli', args: ['acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (_b: unknown, _c: unknown, open: unknown) => {
      const o = open as { mode: string; sessionId?: string }
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++seq}`
      return {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (input: string | readonly { type: string; text?: string }[]) => {
          const text = typeof input === 'string' ? input : input.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')
          return { output: [{ type: 'text', text: `ok:${text}` }], stopReason: 'completed' as const }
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

async function mountPanel(pool: AcpSessionPool): Promise<AcpResumePanelService> {
  const ctx = new Context()
  Object.defineProperty(ctx, 'invocation', { get: () => ({ peer: { principal: { kind: 'owner' } } }), configurable: true })
  const fiber = await ctx.plugin({
    name: 'd179-panel-test',
    apply: (c: Context) => { new AcpResumePanelService(c, pool) },
  })
  cleanups.push(() => fiber.dispose())
  return ctx.get(PANEL_SERVICE_KEY) as unknown as AcpResumePanelService
}

async function expectRemoteCode(fn: () => unknown | Promise<unknown>, expectedCode: string): Promise<RemoteError> {
  let caught: unknown
  try {
    await fn()
  } catch (err: unknown) {
    caught = err
  }
  expect(caught).toBeInstanceOf(RemoteError)
  expect((caught as RemoteError).code).toBe(expectedCode)
  return caught as RemoteError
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

async function until(predicate: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 15))
  }
}

describe('D179 · 2.3.0 Reverify Fixes (M1 + Low + Weakest Cases)', () => {
  it('① ② ⑥ (M1 Host + workbenchCreateGroup): 1.x panel ownedChat RPCs reject promoted Bots without deleting records, turns stays readable, and workbenchCreateGroup returns owner-bound-bot', async () => {
    const dir = makeTempDir('d179-m1-host-')
    const pool = makeMockPool(dir)
    const panel = await mountPanel(pool)

    const owner = 'main-sess-m1'
    const started = await pool.start(dir, undefined, { ownerSessionId: owner, label: '原会话名' })
    await pool.send(started.chatId, '升级前第 1 轮')
    expect(pool.turnEntries(started.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)

    const promoted = panel.promoteChatToBot(started.chatId, { name: '新Bot名', purpose: '测试 M1' })

    // ① ALL 1.x `ownedChat` write/settings RPCs MUST reject with `acp-resume/promoted-to-bot`!
    const sendErr = await expectRemoteCode(() => panel.send(started.chatId, '1.x 偷发', owner), 'acp-resume/promoted-to-bot')
    expect(sendErr.message).toContain('已是 Bot')
    await expectRemoteCode(() => panel.steer(started.chatId, '1.x 偷插话', owner), 'acp-resume/promoted-to-bot')
    await expectRemoteCode(() => panel.close(started.chatId, owner), 'acp-resume/promoted-to-bot')
    await expectRemoteCode(() => panel.purge(started.chatId, owner), 'acp-resume/promoted-to-bot')
    await expectRemoteCode(() => panel.chatOptions(started.chatId, owner), 'acp-resume/promoted-to-bot')
    await expectRemoteCode(() => panel.setChatModel(started.chatId, 'claude-opus-5.5', owner), 'acp-resume/promoted-to-bot')
    await expectRemoteCode(() => panel.setChatEffort(started.chatId, 'high', owner), 'acp-resume/promoted-to-bot')

    // Zero data loss after rejected `purge`: chat record, turn log, and Bot profile remain 100% intact!
    expect(pool.knows(started.chatId)).toBe(true)
    expect(pool.turnEntries(started.chatId).filter(e => e.kind === 'turn')).toHaveLength(1)
    expect(pool.listBots().some(b => b.id === promoted.bot.id)).toBe(true)

    // ② Read-only `turns` still succeeds for read-only 1.x tab and Bot workbench
    const readRes = panel.turns(started.chatId, 20)
    expect(readRes.chat.botId).toBe(promoted.bot.id)
    expect(readRes.total).toBe(1)

    // ⑥ `workbenchCreateGroup` with owner-bound promoted Bot returns unified `acp-resume/owner-bound-bot` (NOT `gateway/bad-request`)!
    const grpErr = await expectRemoteCode(
      () => panel.workbenchCreateGroup({ name: '测试群', defaultCwd: dir, members: [{ chatId: started.chatId }] }),
      'acp-resume/owner-bound-bot',
    )
    expect(grpErr.message).toContain('仍关联主会话')
  })

  it('③ ④ (M1 Client): legacy 1.x ChatDetail URL is read-only with banner & workbench-only menu, and an already-open tab flips read-only immediately upon external promotion', async () => {
    const baseChat: PanelChat = {
      chatId: 'chat-tab-1',
      remoteSessionId: 'rem-tab-1',
      cwd: '/tmp/proj',
      backend: 'kiro-cli',
      backendDisplay: 'Kiro CLI',
      ownerSessionId: 'sess-main-1',
      direct: true,
      label: '老伴随会话',
      active: true,
      lastActive: Date.now() - 5_000,
      turnCount: 1,
    }
    const promotedChat: PanelChat = {
      ...baseChat,
      botId: 'bot-promoted-99',
      label: '升级后Bot',
    }

    // ③ Direct open via old 1.x URL for an already-promoted Bot
    const promotedStore = makeObservable<DetailSnapshot>({
      status: 'ready',
      chat: promotedChat,
      entries: [{ seq: 1, kind: 'turn', at: Date.now() - 3_000, startedAt: Date.now() - 4_000, message: '旧问题', messageMore: false, output: '旧回答', outputMore: false, stopReason: 'completed', freshSession: false }],
      total: 1,
      fetchedAt: Date.now(),
    })
    const promotedSource: DetailSource = {
      ...promotedStore,
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'turn', message: '旧问题', output: '旧回答' }),
    }
    const openWbSpy = vi.fn()
    const sendSpy = vi.fn(async () => ({ direct: true as const }))
    const closeSpy = vi.fn(async () => {})
    const purgeSpy = vi.fn(async () => ({}))

    const legacyView = render(
      <ChatDetail
        features={makeObservable({ status: 'ready', features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true } }) as never}
        sourceFor={() => promotedSource}
        sendMessage={sendSpy}
        close={closeSpy}
        purge={purgeSpy}
        promoteChat={async () => ({ bot: { id: 'bot-promoted-99', name: '升级后Bot', purpose: '', defaultCwd: '/tmp/proj', createdAt: 1, updatedAt: 1 }, chat: promotedChat })}
        openWorkbenchBot={openWbSpy}
        useTabInfo={() => ({ tab: { contentId: chatAddress(promotedChat.chatId), visible: true, actions: { close: () => {}, openResource: () => {} } } }) as never}
        currentSessionId="sess-main-1"
        t={t}
      />,
    )
    // Strictly read-only: ZERO composer textarea, banner present with "已升级为 Bot"
    expect(legacyView.container.querySelector('textarea')).toBeNull()
    const banner = legacyView.container.querySelector('[data-promoted-bot-banner="bot-promoted-99"]')
    expect(banner).not.toBeNull()
    expect(banner!.textContent).toContain('已升级为 Bot')
    // `⋯` menu contains ONLY "去 Bot 工作台查看 ↗" (NO release, NO delete, NO delete-remote!)
    fireEvent.click(legacyView.container.querySelector('[data-promoted-detail-menu]')!)
    const menuItems = Array.from(legacyView.container.querySelectorAll('[role="menuitem"]')).map(el => el.getAttribute('data-menu-item'))
    expect(menuItems).toEqual(['open-workbench'])
    fireEvent.click(legacyView.container.querySelector('[data-menu-item="open-workbench"]')!)
    expect(openWbSpy).toHaveBeenCalledWith('bot-promoted-99', 'chat-tab-1')
    legacyView.unmount()

    // ④ Already-open 1.x detail tab flips from writable to read-only immediately when external promotion refreshes DetailSource!
    const liveStore = makeObservable<DetailSnapshot>({
      status: 'ready',
      chat: baseChat,
      entries: [{ seq: 1, kind: 'turn', at: Date.now() - 3_000, startedAt: Date.now() - 4_000, message: '旧问题', messageMore: false, output: '旧回答', outputMore: false, stopReason: 'completed', freshSession: false }],
      total: 1,
      fetchedAt: Date.now(),
    })
    const liveSource: DetailSource = {
      ...liveStore,
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'turn', message: '旧问题', output: '旧回答' }),
    }
    const openView = render(
      <ChatDetail
        features={makeObservable({ status: 'ready', features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: true } }) as never}
        sourceFor={() => liveSource}
        sendMessage={sendSpy}
        close={closeSpy}
        purge={purgeSpy}
        openWorkbenchBot={openWbSpy}
        useTabInfo={() => ({ tab: { contentId: chatAddress(baseChat.chatId), visible: true, actions: { close: () => {}, openResource: () => {} } } }) as never}
        currentSessionId="sess-main-1"
        t={t}
      />,
    )
    // Before promotion: composer textarea is visible & writable
    expect(openView.container.querySelector('textarea')).not.toBeNull()
    expect(openView.container.querySelector('[data-promoted-bot-banner]')).toBeNull()

    // External promotion (e.g. from `ChatsPanel`) refreshes DetailSource with `botId`
    act(() => {
      liveStore.set({ ...liveStore.getSnapshot(), chat: promotedChat, fetchedAt: Date.now() })
    })
    await waitFor(() => {
      expect(openView.container.querySelector('textarea')).toBeNull()
      expect(openView.container.querySelector('[data-promoted-bot-banner="bot-promoted-99"]')).not.toBeNull()
      expect(openView.container.querySelector('[data-promoted-detail-menu]')).not.toBeNull()
    })
    openView.unmount()
  })

  it('⑤ (Real D17 LocalJobRegistry + real subprocess): in-flight job completes normally after promotion, acp_chat_stop mentions job_kill, and real job_kill still stops an in-flight turn', async () => {
    const dir = makeTempDir('d179-real-jobs-')
    const holdFile = join(dir, 'hold-turn')
    const ctx = new Context()
    await ctx.plugin(LocalJobRegistry)
    ctx.jobs.attachController('d179-spec')
    cleanups.push(() => ctx.fiber.dispose())

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [mockServer],
        permission: 'reject',
        env: { MOCK_TEXT: 'finish-after-promote-answer', MOCK_PROMPT_HOLD: holdFile },
        disposeEofGraceMs: 500,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const sendTool = chatSendTool(pool, 'acp_chat_', ctx.jobs)
    const staticTools = chatStaticTools(pool, 'acp_chat_', [])
    const stopTool = staticTools.find(tool => tool.name === 'acp_chat_stop')!
    const exec = { signal: new AbortController().signal, callId: 'c1', rootCallId: 'r1' } as never

    // Sub-case A: promote while D17 job is in flight -> acp_chat_stop refuses with `job_kill` hint, real `jobs.kill` stops it!
    writeFileSync(holdFile, 'held')
    const chatA = await pool.start(dir, undefined, { label: '可被kill任务' })
    const startA = await sendTool.execute({ chatId: chatA.chatId, message: 'slow-kill-me' } as never, exec) as { jobId: JobId }
    expect(startA.jobId).toMatch(/^acp-chat-/)
    await until(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined, 'chatA inFlight')

    pool.promoteChatToBot(chatA.chatId, { name: '任务BotA' })

    await expect(stopTool.execute({ chatId: chatA.chatId } as never, exec)).rejects.toThrow(/job_kill/)
    ctx.jobs.kill(startA.jobId, 'user requested stop via job_kill')
    await until(() => ctx.jobs.get(startA.jobId)?.status === 'killed', 'jobA killed')
    await until(() => pool.chatInfo(chatA.chatId)?.inFlight === undefined, 'chatA inFlight cleared')

    // Sub-case B: promote while D17 job is in flight and release hold -> finishes `completed` with full output, next send refuses!
    writeFileSync(holdFile, 'held')
    const chatB = await pool.start(dir, undefined, { label: '跑完的任务' })
    const startB = await sendTool.execute({ chatId: chatB.chatId, message: 'finish-after-promote' } as never, exec) as { jobId: JobId }
    await until(() => pool.chatInfo(chatB.chatId)?.inFlight !== undefined, 'chatB inFlight')

    pool.promoteChatToBot(chatB.chatId, { name: '任务BotB' })
    rmSync(holdFile, { force: true })

    await until(() => ctx.jobs.get(startB.jobId)?.status === 'completed', 'jobB completed')
    const readB = ctx.jobs.read(startB.jobId)
    const outB = readB.chunks.map(c => c.text).join('') + (readB.result ?? '')
    expect(outB).toContain('finish-after-promote-answer')
    await expect(sendTool.execute({ chatId: chatB.chatId, message: '升级后再派' } as never, exec)).rejects.toThrow(/已是 Bot/)
  })

  it('⑦ ⑧ ⑨ (Low fixes + surviving mutations + known D179 limitation): rollback on roster error, role dispatch botId guard, direct/label invariants, and fresh-session group join known limit', async () => {
    const dir = makeTempDir('d179-low-')
    mkdirSync(join(dir, '.agents'), { recursive: true })
    writeFileSync(join(dir, '.agents', 'acp-team.yml'), `roles:
  - name: architect
    summary: Arch role
`)
    const pool = makeMockPool(dir)

    // ⑦ Rollback on roster unbind failure: zero orphan Bot, `entry.botId` restored!
    const roleCtx = { ownerSessionId: 'owner-rollback', workspaceDir: dir }
    const roleSend1 = await pool.sendByRole('architect', '初始化角色', roleCtx)
    const rosterObj = (pool as unknown as {
      roster: {
        removeChat: (id: string) => void
        register: (role: string, chatId: string, backend: string, ownerSessionId: string, team?: string) => void
      }
    }).roster
    const removeSpy = vi.spyOn(rosterObj, 'removeChat').mockImplementationOnce(() => {
      throw new Error('simulated roster disk error')
    })
    expect(() => pool.promoteChatToBot(roleSend1.chatId, { name: '失败回滚Bot' })).toThrow(/simulated roster disk error/)
    removeSpy.mockRestore()
    expect(pool.listBots()).toHaveLength(0)
    expect(pool.chatBotId(roleSend1.chatId)).toBeUndefined()
    expect(pool.chatInfo(roleSend1.chatId)?.botId).toBeUndefined()

    // ⑦ Stale roster entry pointing at a promoted Bot is NEVER dispatched to by role!
    const promotedRole = pool.promoteChatToBot(roleSend1.chatId, { name: '升级架构Bot' })
    // Simulate a crash-induced stale roster row pointing back to the promoted chatId
    rosterObj.register('architect', roleSend1.chatId, 'default', 'owner-rollback', 'default')
    expect(pool.resolveRole('architect', 'owner-rollback', 'default')).toBeUndefined()
    // Next `sendByRole` provisions a brand-new chat instead of sending into the promoted Bot's session!
    const roleSend2 = await pool.sendByRole('architect', '新派工', roleCtx)
    expect(roleSend2.chatId).not.toBe(roleSend1.chatId)
    expect(roleSend2.provisioned).toBe(true)

    // ⑧ Surviving mutations pinned:
    // - Owner-bound non-direct 1.x session keeps `direct === undefined` (does NOT falsely flip to `direct: true`)
    // - `entry.label` becomes new Bot name; `bot.promotedFrom.label` preserves pre-promotion origin (`architect`)
    expect(promotedRole.chat.direct).toBeUndefined()
    expect(promotedRole.chat.label).toBe('升级架构Bot')
    expect(promotedRole.bot.promotedFrom?.label).toBe('architect')

    // - Ownerless non-direct 1.x session DOES set `direct: true` on promotion so it works as standalone & can join groups
    const ownerless = await pool.start(dir, undefined, { label: '无主旧会话' })
    expect(ownerless.direct).toBeUndefined()
    const promotedOwnerless = pool.promoteChatToBot(ownerless.chatId, { name: '无主新Bot' })
    expect(promotedOwnerless.chat.direct).toBe(true)
    expect(promotedOwnerless.chat.label).toBe('无主新Bot')
    expect(promotedOwnerless.bot.promotedFrom?.label).toBe('无主旧会话')

    // ⑨ Documented known limitation (deferred to D179): owner-bound Bot spawning a second fresh ownerless
    // session via `startBotChat` allows `addGroupBot` on that blank session (zero main-session data leak).
    const grp = pool.createGroup({ name: 'D179已知限制验证群', defaultCwd: dir, members: [] })
    const freshBlank = await pool.startBotChat(promotedRole.bot.id)
    expect(freshBlank.ownerSessionId).toBeUndefined()
    expect(freshBlank.chatId).not.toBe(roleSend1.chatId)
    const joinViaBlank = await pool.addGroupBot(grp.id, promotedRole.bot.id)
    expect(joinViaBlank.chatId).toBe(freshBlank.chatId)
    expect(joinViaBlank.chatId).not.toBe(roleSend1.chatId)
    expect(pool.chatInfo(joinViaBlank.chatId)?.ownerSessionId).toBeUndefined()
  })
})
