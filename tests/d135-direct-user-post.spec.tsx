// @vitest-environment jsdom
/**
 * D135 D (2.1.4): Direct chat (`ChatDetail`) immediate user bubble persistence + optimistic fallback.
 *
 * Mutations covered:
 *   1. Host: direct send writes a standalone `kind: 'user-post'` entry to TurnLog within 100ms
 *      (while the Bot turn is still in flight / before settle).
 *   2. Client: `ChatDetailBody` shows an optimistic `[data-user-post-pending]` user bubble immediately
 *      on send, and reconciles cleanly with persisted `user-post` / `running` / settled `turn` with ZERO double bubble.
 *   3. Host: settled `kind: 'turn'` record carries `userPostSeq` and does NOT duplicate user `message` / `images` / `files`.
 *   4. Client legacy compat: old `kind: 'turn'` records (carrying `message`, without `userPostSeq`) still render their user bubble.
 *   5. Host D18 diagnostic mirror: `user-post` write failure warns via `onWarn` and NEVER breaks the turn's outcome.
 *   6. Client unmount/remount (switch away & back): renders exactly one user bubble + one reply (no duplicate).
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  extractMarkdownPlainText: (text: string) => text,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconCheckOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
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
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => <div data-menu="">{anchor}{open ? children : null}</div>,
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>,
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: () => null,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.js'
import { AcpResumePanelService } from '../src/panel.js'
import { TurnLog } from '../src/turn-log.js'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import type { DetailSnapshot, DetailSource, PanelChat } from '../src/client/face.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const mockServer = join(process.cwd(), 'tests', 'mock-acp-server.ts')
const t: PanelTranslate = (key, params) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}
const dirs: string[] = []

function makeTempDir(prefix = 'd135-direct-post-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makePanel(pool: AcpSessionPool): AcpResumePanelService {
  const ctx = new Context()
  ctx.provide('invocation' as never, { peer: { principal: { kind: 'owner' } } } as never)
  return new AcpResumePanelService(ctx, pool)
}

function makeChat(overrides: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId: 'chat-solo-1',
    cwd: '/tmp/ws',
    backend: 'lingee-cli',
    backendDisplay: '灵基 CLI',
    active: true,
    direct: true,
    botId: 'bot-solo-1',
    label: 'harness配置',
    lastActive: Date.now(),
    turnCount: 1,
    ...overrides,
  }
}

function makeSource(initial: DetailSnapshot): {
  source: DetailSource
  emit: (next: DetailSnapshot) => void
  refreshSpy: ReturnType<typeof vi.fn>
} {
  let snap = initial
  const listeners = new Set<() => void>()
  const refreshSpy = vi.fn(async () => {})
  const source: DetailSource = {
    getSnapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh: refreshSpy,
    loadMore: async () => {},
    loadEntry: async (seq) => {
      const found = snap.entries.find((e): e is Exclude<typeof e, { kind: 'running' }> => e.kind !== 'running' && e.seq === seq)
      if (found?.kind === 'turn') {
        return { seq: found.seq, kind: 'turn', message: found.message, output: found.output }
      }
      throw new Error(`entry ${seq} not found`)
    },
  }
  return {
    source,
    emit: (next) => {
      snap = next
      for (const l of listeners) l()
    },
    refreshSpy,
  }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: () => {},
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('D135 D: Direct chat immediate user-post persistence & optimistic bubble', () => {
  it('Mutations ①③: host writes standalone user-post within 100ms before turn settles, and settled turn references userPostSeq without duplicating message', async () => {
    const dir = makeTempDir()
    const holdFile = join(dir, 'hold')
    writeFileSync(holdFile, 'hold')
    const pool = new AcpSessionPool({
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      specBase: {
        command: process.execPath,
        args: [mockServer],
        env: {
          MOCK_TEXT: '这是直聊回复正文',
          MOCK_PROMPT_HOLD: holdFile,
        },
        permission: 'allow',
        disposeEofGraceMs: 250,
        disposeGraceMs: 250,
        spawn: nodeSpawn,
      },
    })
    const panel = makePanel(pool)
    try {
      const created = await panel.workbenchCreateBot({ name: 'harness配置', cwd: dir, startSession: true })
      const chatId = created.chat!.chatId

      const t0 = Date.now()
      const res = await panel.workbenchSend(chatId, '你说的不通是 ctx 没传递嘛')
      expect(res).toEqual({ direct: true })

      // Mutation ①: within 100ms (while Bot turn is still held in flight!), turnLog & panel.turns already have `user-post`
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(100)
      const entriesDuringRun = pool.turnEntries(chatId)
      const userPost = entriesDuringRun.find(e => (e as { kind: string }).kind === 'user-post') as
        | { kind: string; seq: number; message: string }
        | undefined
      expect(userPost).toBeDefined()
      expect(userPost?.message).toBe('你说的不通是 ctx 没传递嘛')
      expect(entriesDuringRun.some(e => e.kind === 'turn')).toBe(false)

      const panelTurnsDuringRun = panel.turns(chatId, 50)
      expect(panelTurnsDuringRun.entries.some(e => (e as { kind: string }).kind === 'user-post' && (e as { message?: string }).message === '你说的不通是 ctx 没传递嘛')).toBe(true)

      // Release the Bot turn and wait for settle
      rmSync(holdFile, { force: true })
      await vi.waitFor(() => {
        expect(pool.turnEntries(chatId).some(e => e.kind === 'turn')).toBe(true)
      }, { timeout: 5000 })

      // Mutation ③: settled turn links to userPostSeq and does NOT duplicate user message
      const finalEntries = pool.turnEntries(chatId)
      const settledTurn = finalEntries.find(e => e.kind === 'turn') as
        | { kind: 'turn'; seq: number; message: string; output: string; userPostSeq?: number }
        | undefined
      expect(settledTurn).toBeDefined()
      expect(settledTurn?.output).toBe('这是直聊回复正文')
      expect(settledTurn?.userPostSeq).toBe(userPost!.seq)
      expect(settledTurn?.message).toBe('')
    } finally {
      rmSync(holdFile, { force: true })
      await pool.disposeAll()
    }
  })

  it('Mutation ⑤: TurnLog user-post write failure warns via onWarn and never breaks turn execution', async () => {
    const dir = makeTempDir()
    const blockedLogPath = join(dir, 'turns-blocked')
    writeFileSync(blockedLogPath, 'not-a-directory')
    const warnings: string[] = []
    const badLog = new TurnLog(blockedLogPath, msg => { warnings.push(msg) })
    const seq = badLog.append('chat-1', {
      kind: 'user-post',
      at: Date.now(),
      message: '写失败也得发出去',
    } as never)
    expect(seq).toBeUndefined()
    expect(warnings.length).toBeGreaterThanOrEqual(1)

    const pool = new AcpSessionPool({
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      turnLogDir: blockedLogPath,
      onWarn: msg => { warnings.push(msg) },
      specBase: {
        command: process.execPath,
        args: [mockServer],
        env: { MOCK_TEXT: '依然成功回复' },
        permission: 'allow',
        disposeEofGraceMs: 250,
        disposeGraceMs: 250,
        spawn: nodeSpawn,
      },
    })
    const panel = makePanel(pool)
    try {
      const created = await panel.workbenchCreateBot({ name: 'WarnBot', cwd: dir, startSession: true })
      const chatId = created.chat!.chatId
      const res = await panel.workbenchSend(chatId, '日志写失败测试')
      expect(res).toEqual({ direct: true })
      await vi.waitFor(() => {
        expect(pool.chatInfo(chatId)?.turnCount).toBe(1)
      }, { timeout: 5000 })
      expect(warnings.some(w => w.includes('could not be written'))).toBe(true)
    } finally {
      await pool.disposeAll()
    }
  })

  it('Mutations ②④⑥: optimistic bubble appears immediately on send, reconciles without duplication across running/settled/remount, and legacy turns keep user bubble', async () => {
    const now = Date.now()
    const chat = makeChat()
    const legacyTurn = {
      seq: 1,
      kind: 'turn' as const,
      startedAt: now - 60_000,
      at: now - 55_000,
      message: '历史旧轮次的问题',
      output: '历史旧轮次的回答',
      messageMore: false,
      outputMore: false,
      stopReason: 'completed',
      freshSession: false,
    }
    const { source, emit } = makeSource({
      status: 'ready',
      chat,
      entries: [legacyTurn],
      total: 1,
      fetchedAt: now,
    })

    let resolveSend!: () => void
    const sendMessage = vi.fn(async () => {
      await new Promise<void>(resolve => { resolveSend = resolve })
      return { direct: true as const }
    })

    const { container, unmount } = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        sendMessage={sendMessage}
        t={t}
      />,
    )

    // Mutation ④: legacy turn renders its user bubble
    expect(container.textContent).toContain('历史旧轮次的问题')
    expect(container.querySelectorAll('[data-conversation-user-row]').length).toBe(1)

    // Send a new message while sendMessage is still pending
    const textarea = container.querySelector('[data-composer-input]') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '你说的不通是 ctx 没传递嘛' } })
    const submitBtn = container.querySelector('[data-composer-submit]') as HTMLButtonElement
    fireEvent.click(submitBtn)

    // Mutation ② (part 1): optimistic pending user bubble appears IMMEDIATELY before sendMessage even resolves!
    await waitFor(() => {
      const pendingBubble = container.querySelector('[data-user-post-pending]')
      expect(pendingBubble).not.toBeNull()
      expect(pendingBubble?.textContent).toContain('你说的不通是 ctx 没传递嘛')
    })
    expect(container.querySelectorAll('[data-conversation-user-row]').length).toBe(2)

    resolveSend()

    // Host responds with persisted `user-post` (seq 2) + `running` workspace (userPostSeq: 2)
    const persistedUserPost = {
      seq: 2,
      kind: 'user-post' as const,
      at: now + 10,
      message: '你说的不通是 ctx 没传递嘛',
      messageMore: false,
    }
    const runningEntry = {
      kind: 'running' as const,
      message: '你说的不通是 ctx 没传递嘛',
      startedAt: now + 15,
      userPostSeq: 2,
    }
    emit({
      status: 'ready',
      chat: { ...chat, inFlight: { startedAt: now + 15 } },
      entries: [runningEntry, legacyTurn, persistedUserPost] as never,
      total: 2,
      fetchedAt: now + 20,
    })

    // Mutation ② (part 2): optimistic bubble reconciles to persisted user-post, ZERO double bubble during running!
    await waitFor(() => {
      expect(container.querySelector('[data-user-post-pending]')).toBeNull()
      expect(container.querySelector('[data-user-post-seq="2"]')).not.toBeNull()
    })
    const duringRunMatches = (container.textContent ?? '').split('你说的不通是 ctx 没传递嘛').length - 1
    expect(duringRunMatches).toBe(1)
    expect(container.querySelectorAll('[data-conversation-user-row]').length).toBe(2)

    // Turn settles with `userPostSeq: 2`, `message: ''`
    const settledTurn = {
      seq: 3,
      kind: 'turn' as const,
      startedAt: now + 15,
      at: now + 3000,
      message: '',
      output: '确认是 ctx 字段没透传',
      messageMore: false,
      outputMore: false,
      stopReason: 'completed',
      freshSession: false,
      userPostSeq: 2,
    }
    emit({
      status: 'ready',
      chat: { ...chat, inFlight: undefined, turnCount: 2 },
      entries: [legacyTurn, persistedUserPost, settledTurn] as never,
      total: 3,
      fetchedAt: now + 3010,
    })

    await waitFor(() => {
      expect(container.textContent).toContain('确认是 ctx 字段没透传')
    })
    const settledMatches = (container.textContent ?? '').split('你说的不通是 ctx 没传递嘛').length - 1
    expect(settledMatches).toBe(1)
    expect(container.querySelectorAll('[data-conversation-user-row]').length).toBe(2)

    // Mutation ⑥: switch away & back (unmount + remount) -> still exactly 1 user bubble for seq 2 and 1 for legacy seq 1!
    unmount()
    const remounted = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        sendMessage={sendMessage}
        t={t}
      />,
    )
    expect(remounted.container.textContent).toContain('历史旧轮次的问题')
    expect(remounted.container.textContent).toContain('确认是 ctx 字段没透传')
    const remountMatches = (remounted.container.textContent ?? '').split('你说的不通是 ctx 没传递嘛').length - 1
    expect(remountMatches).toBe(1)
    expect(remounted.container.querySelectorAll('[data-conversation-user-row]').length).toBe(2)
  })
})
