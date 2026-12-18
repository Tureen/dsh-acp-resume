// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'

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
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children }: { open: boolean; title: string; children?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, style, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; style?: React.CSSProperties }) =>
    <button type="button" onClick={onClick} style={style} {...rest}>{children}</button>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

vi.mock('@deepseek-ai/dsh-client-ui-session-panel/client', () => ({
  SessionPanelRunningOrb: () => <span data-running-orb="" />,
}))

import { AcpSessionPool, ChatBusyError, QUEUED_SEND_MAX_PER_CHAT, QueuedSendLimitError, type BackendSpec } from '../src/pool.ts'
import type { AcpConnection, ContentBlock, PromptOutcome, SteerResult } from '../src/connection.ts'
import type { DetailSource, GroupRoomSnapshot, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupPostFile, PanelGroupPostImage, PanelGroupRecord, PanelQueuedDropNotice, PanelQueuedSend } from '../src/client/face.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { zh } from '../src/client/locales.ts'

const t = (key: string, params?: Record<string, string | number>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  if (params === undefined) return raw
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`))
}

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

interface ControlledPrompt {
  readonly backend: string
  readonly text: string
  readonly extraBlocks?: readonly Record<string, unknown>[]
  resolve: (outcome?: { readonly output: readonly { readonly type: 'text'; readonly text: string }[]; readonly stopReason: 'completed' | 'aborted' | 'error' }) => void
  reject: (err: unknown) => void
}

function makeControlledPool() {
  const dir = makeTempDir('d168-pool-')
  const cwd = makeTempDir('d168-cwd-')
  const makeSpecBase = (command: string): BackendSpec['specBase'] => ({
    command,
    args: ['acp'],
    permission: 'reject',
    env: {},
    disposeEofGraceMs: 50,
    disposeGraceMs: 50,
    spawn: (() => { throw new Error('unexpected real spawn') }) as never,
  })
  const backends = new Map<string, BackendSpec>([
    ['kiro', { name: 'kiro', description: 'Kiro CLI', steerMode: () => 'ext', specBase: makeSpecBase('kiro-cli') }],
    ['agy', { name: 'agy', description: 'Antigravity', steerMode: () => 'prompt-handoff', specBase: makeSpecBase('agy') }],
    ['codex', { name: 'codex', description: 'Codex', steerMode: () => 'unsupported', specBase: makeSpecBase('codex') }],
  ])

  const prompts: ControlledPrompt[] = []
  const steerCalls: Array<{ readonly backend: string; readonly message: string; readonly extraBlocks?: readonly Record<string, unknown>[] }> = []
  const connectEvents: Array<{ readonly backend: string; readonly mode: string; readonly sessionId?: string }> = []
  const disposeEvents: Array<{ readonly backend: string }> = []
  let seqConn = 0

  const pool = new AcpSessionPool({
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    specBase: makeSpecBase('kiro-cli'),
    defaultBackend: 'kiro',
    backends,
  })

  vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
    async (backendArg: unknown, _cwd: unknown, openArg: unknown) => {
      const b = backendArg as BackendSpec
      const o = openArg as { mode: string; sessionId?: string }
      seqConn += 1
      const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `${b.name}-sess-${seqConn}`
      connectEvents.push({ backend: b.name, mode: o.mode, ...(o.sessionId === undefined ? {} : { sessionId: o.sessionId }) })
      const mode = b.name === 'agy' ? 'prompt-handoff' : b.name === 'kiro' ? 'ext' : 'unsupported'
      let settled = false
      const conn = {
        id: `conn-${sid}`,
        remoteSessionId: sid,
        steerMode: mode,
        get processSettled() { return settled },
        processDone: new Promise(() => {}),
        capabilities: {
          promptCapabilities: { image: true, embeddedContext: true },
          loadSession: true,
          mcpCapabilities: { http: true },
        },
        prompt: (
          blocks: readonly Record<string, unknown>[],
        ) => new Promise((resolve, reject) => {
          const text = blocks
            .filter(blk => blk['type'] === 'text' && typeof blk['text'] === 'string')
            .map(blk => String(blk['text']))
            .join('\n')
          prompts.push({
            backend: b.name,
            text,
            extraBlocks: blocks,
            resolve: (out) => resolve(out ?? { output: [{ type: 'text', text: `reply:${b.name}:${prompts.length}` }], stopReason: 'completed' }),
            reject,
          })
        }),
        steer: async (message: string, extraBlocks?: readonly Record<string, unknown>[]) => {
          if (b.name === 'codex') {
            throw new Error('steer unsupported')
          }
          steerCalls.push({ backend: b.name, message, ...(extraBlocks === undefined ? {} : { extraBlocks }) })
          return { queued: true, messageId: `steer-${steerCalls.length}` }
        },
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {
          settled = true
          disposeEvents.push({ backend: b.name })
        },
      }
      return conn as unknown as AcpConnection
    },
  )

  return { dir, cwd, pool, prompts, steerCalls, connectEvents, disposeEvents }
}

describe('D168 · Queued Steer Fallback (Host + UI Mutations)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('① & ② (host): kiro running + attachment enqueues with zero premature steer & zero ghost post; normal settle auto-dispatches with dispatch-time timestamp sequentially', async () => {
    const fx = makeControlledPool()
    try {
      const kiroBot = fx.pool.createBot({ name: 'KiroBot', purpose: 'dev', backend: 'kiro', defaultCwd: fx.cwd })
      const grp = fx.pool.createGroup({ name: 'Team', defaultCwd: fx.cwd })
      const added = await fx.pool.addGroupBot(grp.id, kiroBot.id)
      fx.pool.updateGroup(grp.id, { hostChatId: added.chatId })

      const savedFile = fx.pool.saveGroupFile(grp.id, {
        name: 'spec.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('SPEC_BODY_D168', 'utf8').toString('base64'),
      })

      // Turn 1 starts and stays in-flight
      const t1 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 开始第一轮')
      await waitFor(() => { expect(fx.prompts).toHaveLength(1) })
      const postsBeforeQueue = fx.pool.readGroupPosts(grp.id).filter(e => e.kind === 'post')
      expect(postsBeforeQueue).toHaveLength(1)

      // ① Enqueue 2 attachment messages while running
      const enqAt = Date.now()
      const q1 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 看这份 spec', { files: [savedFile] })
      const q2 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 再看第二条', { files: [savedFile] })

      expect(q1.queuedChatIds).toEqual([added.chatId])
      expect(q1.steeredChatIds).toEqual([])
      expect(q1.post).toBeUndefined()
      expect(q2.queuedChatIds).toEqual([added.chatId])
      expect(q2.post).toBeUndefined()
      expect(fx.steerCalls).toHaveLength(0)

      // ZERO ghost posts written while queued
      expect(fx.pool.readGroupPosts(grp.id).filter(e => e.kind === 'post')).toHaveLength(1)
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(2)

      // ② Release turn 1 after small delay -> q1 auto-dispatches FIRST with dispatch-time timestamp & file block!
      await new Promise(r => setTimeout(r, 25))
      const settleAt = Date.now()
      fx.prompts[0]!.resolve({ output: [{ type: 'text', text: 'first done' }], stopReason: 'completed' })
      await Promise.all(t1.wakes)

      await waitFor(() => { expect(fx.prompts).toHaveLength(2) })
      // Only 1 item dispatched at a time (sequential one-turn-per-item), 1 still waiting in queue
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(1)
      expect(fx.prompts[1]!.text).toContain('看这份 spec')
      expect(fx.prompts[1]!.extraBlocks?.some(b => b['type'] === 'resource' && String((b['resource'] as { text?: string })?.text ?? '').includes('SPEC_BODY_D168'))).toBe(true)

      // Stream post timestamp MUST be dispatch time (>= settleAt), NOT enqueue time
      const postsAfterQ1 = fx.pool.readGroupPosts(grp.id).filter(e => e.kind === 'post')
      expect(postsAfterQ1).toHaveLength(2)
      expect(postsAfterQ1[1]!.at).toBeGreaterThanOrEqual(settleAt)
      expect(postsAfterQ1[1]!.at).toBeGreaterThan(enqAt)

      // Release turn 2 -> q2 auto-dispatches next!
      fx.prompts[1]!.resolve({ output: [{ type: 'text', text: 'second done' }], stopReason: 'completed' })
      await waitFor(() => { expect(fx.prompts).toHaveLength(3) })
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(0)
      expect(fx.prompts[2]!.text).toContain('再看第二条')

      fx.prompts[2]!.resolve({ output: [{ type: 'text', text: 'third done' }], stopReason: 'completed' })
      await waitFor(() => { expect(fx.pool.chatInfo(added.chatId)?.inFlight).toBeUndefined() })
    } finally {
      await fx.pool.disposeAll()
    }
  })

  it('③ & ④ (host): turn error and user stopTurn both circuit-break queued sends, zero dispatch, and record QueuedDropNotice', async () => {
    const fx = makeControlledPool()
    try {
      const kiroBot = fx.pool.createBot({ name: 'KiroBot', purpose: 'dev', backend: 'kiro', defaultCwd: fx.cwd })
      const grp = fx.pool.createGroup({ name: 'Team', defaultCwd: fx.cwd })
      const added = await fx.pool.addGroupBot(grp.id, kiroBot.id)
      const savedFile = fx.pool.saveGroupFile(grp.id, {
        name: 'log.txt',
        mimeType: 'text/plain',
        base64: Buffer.from('ERR_LOG', 'utf8').toString('base64'),
      })

      // ③ Active turn fails with error -> circuit-breaker drops queue with reason 'turn-error'
      const t1 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 执行任务一')
      await waitFor(() => { expect(fx.prompts).toHaveLength(1) })
      const q1 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 出错后别发这条', { files: [savedFile] })
      expect(q1.queuedChatIds).toEqual([added.chatId])

      fx.prompts[0]!.reject(new Error('upstream crashed'))
      await Promise.allSettled(t1.wakes)
      await new Promise(r => setTimeout(r, 30))

      // ZERO auto-dispatch!
      expect(fx.prompts).toHaveLength(1)
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(0)
      const dropsAfterError = fx.pool.listGroupQueuedDrops(grp.id)
      expect(dropsAfterError).toHaveLength(1)
      expect(dropsAfterError[0]!.reason).toBe('turn-error')
      expect(dropsAfterError[0]!.items[0]!.text).toContain('出错后别发这条')
      expect(dropsAfterError[0]!.items[0]!.files).toHaveLength(1)
      fx.pool.acknowledgeQueuedDrop(added.chatId, dropsAfterError[0]!.id)
      expect(fx.pool.listGroupQueuedDrops(grp.id)).toHaveLength(0)

      // ④ Active turn stopped by user -> circuit-breaker drops queue with reason 'turn-aborted'
      const t2 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 执行任务二')
      await waitFor(() => { expect(fx.prompts).toHaveLength(2) })
      fx.pool.postToGroupRoom(grp.id, '@KiroBot 手动停止后别发这条', { files: [savedFile] })
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(1)

      const stopPromise = fx.pool.stopTurn(added.chatId)
      fx.prompts[1]!.resolve({ output: [{ type: 'text', text: '' }], stopReason: 'aborted' })
      await stopPromise
      await Promise.allSettled(t2.wakes)
      await new Promise(r => setTimeout(r, 30))

      expect(fx.prompts).toHaveLength(2)
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(0)
      const dropsAfterStop = fx.pool.listGroupQueuedDrops(grp.id)
      expect(dropsAfterStop).toHaveLength(1)
      expect(dropsAfterStop[0]!.reason).toBe('turn-aborted')
      expect(dropsAfterStop[0]!.items[0]!.text).toContain('手动停止后别发这条')
    } finally {
      await fx.pool.disposeAll()
    }
  })

  it('⑤ & ⑥ (host): cancel removes queued item with zero dispatch; 4th item rejected by QUEUED_SEND_MAX_PER_CHAT = 3', async () => {
    const fx = makeControlledPool()
    try {
      const codexBot = fx.pool.createBot({ name: 'CodexBot', purpose: 'dev', backend: 'codex', defaultCwd: fx.cwd })
      const grp = fx.pool.createGroup({ name: 'Team', defaultCwd: fx.cwd })
      const added = await fx.pool.addGroupBot(grp.id, codexBot.id)

      const t1 = fx.pool.postToGroupRoom(grp.id, '@CodexBot 第一轮')
      await waitFor(() => { expect(fx.prompts).toHaveLength(1) })

      // Enqueue up to cap (3)
      expect(QUEUED_SEND_MAX_PER_CHAT).toBe(3)
      const q1 = fx.pool.postToGroupRoom(grp.id, '@CodexBot 队列1')
      const q2 = fx.pool.postToGroupRoom(grp.id, '@CodexBot 队列2')
      const q3 = fx.pool.postToGroupRoom(grp.id, '@CodexBot 队列3')
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(3)

      // ⑥ 4th item MUST throw QueuedSendLimitError & preserve existing 3 items
      expect(() => fx.pool.postToGroupRoom(grp.id, '@CodexBot 队列4')).toThrow(QueuedSendLimitError)
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(3)

      // ⑤ Cancel all 3 -> when turn 1 settles, ZERO follow-up prompts fire!
      expect(fx.pool.cancelQueuedSend(added.chatId, q1.queued[0]!.id)).toBeDefined()
      expect(fx.pool.cancelQueuedSend(added.chatId, q2.queued[0]!.id)).toBeDefined()
      expect(fx.pool.cancelQueuedSend(added.chatId, q3.queued[0]!.id)).toBeDefined()
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(0)

      fx.prompts[0]!.resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' })
      await Promise.all(t1.wakes)
      await new Promise(r => setTimeout(r, 30))
      expect(fx.prompts).toHaveLength(1)
    } finally {
      await fx.pool.disposeAll()
    }
  })

  it('⑦ & ⑩ (host): multi-target `@AgyBot @KiroBot` splits (Agy steers immediately, Kiro queues); pure-text `@KiroBot` still true-steers (NOT queued)', async () => {
    const fx = makeControlledPool()
    try {
      const agyBot = fx.pool.createBot({ name: 'AgyBot', purpose: 'dev', backend: 'agy', defaultCwd: fx.cwd })
      const kiroBot = fx.pool.createBot({ name: 'KiroBot', purpose: 'dev', backend: 'kiro', defaultCwd: fx.cwd })
      const grp = fx.pool.createGroup({ name: 'Team', defaultCwd: fx.cwd })
      const agyAdded = await fx.pool.addGroupBot(grp.id, agyBot.id)
      const kiroAdded = await fx.pool.addGroupBot(grp.id, kiroBot.id)

      const t1 = fx.pool.postToGroupRoom(grp.id, '@AgyBot @KiroBot 同时启动')
      await waitFor(() => { expect(fx.prompts).toHaveLength(2) })

      // ⑩ Pure-text on running KiroBot MUST still true-steer (NEVER degraded to queue!)
      const pureTextSteer = fx.pool.postToGroupRoom(grp.id, '@KiroBot 纯文字插话优先真插话')
      await Promise.all(pureTextSteer.wakes)
      expect(pureTextSteer.steeredChatIds).toEqual([kiroAdded.chatId])
      expect(pureTextSteer.queuedChatIds).toEqual([])
      expect(fx.steerCalls.some(c => c.backend === 'kiro' && c.message.includes('纯文字插话优先真插话'))).toBe(true)

      // ⑦ Multi-target with file: AgyBot steers immediately (1 stream post written), KiroBot queues
      const savedFile = fx.pool.saveGroupFile(grp.id, {
        name: 'plan.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('SPLIT_FILE', 'utf8').toString('base64'),
      })
      const splitRes = fx.pool.postToGroupRoom(grp.id, '@AgyBot @KiroBot 一起看计划', { files: [savedFile] })
      await Promise.all(splitRes.wakes)

      expect(splitRes.steeredChatIds).toEqual([agyAdded.chatId])
      expect(splitRes.queuedChatIds).toEqual([kiroAdded.chatId])
      expect(splitRes.post).toBeDefined()
      expect(splitRes.post!.mentions).toEqual([agyAdded.chatId])
      expect(fx.steerCalls.some(c => c.backend === 'agy' && c.message.includes('一起看计划'))).toBe(true)
      expect(fx.steerCalls.filter(c => c.backend === 'kiro')).toHaveLength(1) // unchanged

      // Release KiroBot's turn -> KiroBot's queued message auto-dispatches!
      const kiroPrompt = fx.prompts.find(p => p.backend === 'kiro')!
      const agyPrompt = fx.prompts.find(p => p.backend === 'agy')!
      kiroPrompt.resolve({ output: [{ type: 'text', text: 'kiro first done' }], stopReason: 'completed' })
      await waitFor(() => { expect(fx.prompts.filter(p => p.backend === 'kiro')).toHaveLength(2) })
      expect(fx.prompts.filter(p => p.backend === 'kiro')[1]!.text).toContain('一起看计划')

      // Cleanup
      fx.prompts.filter(p => p.backend === 'kiro')[1]!.resolve({ output: [{ type: 'text', text: 'kiro second done' }], stopReason: 'completed' })
      agyPrompt.resolve({ output: [{ type: 'text', text: 'agy done' }], stopReason: 'completed' })
      await Promise.all(t1.wakes)
    } finally {
      await fx.pool.disposeAll()
    }
  })

  it('⑧ & ⑨ & ⑪ (host): model tool `pool.send()` keeps strict D6 single-flight ChatBusyError; `disposeAll()` clears memory queue; `dirtyMcpChats` rotates BEFORE draining queue', async () => {
    const fx = makeControlledPool()
    try {
      const kiroBot = fx.pool.createBot({ name: 'KiroBot', purpose: 'dev', backend: 'kiro', defaultCwd: fx.cwd })
      const peerBot = fx.pool.createBot({ name: 'PeerBot', purpose: 'qa', backend: 'kiro', defaultCwd: fx.cwd })
      const grp = fx.pool.createGroup({ name: 'Team', defaultCwd: fx.cwd })
      const added = await fx.pool.addGroupBot(grp.id, kiroBot.id)

      const t1 = fx.pool.postToGroupRoom(grp.id, '@KiroBot 长任务')
      await waitFor(() => { expect(fx.prompts).toHaveLength(1) })

      // ⑧ Model tool path (`pool.send`) MUST still reject with ChatBusyError (D6 strict single-flight)!
      await expect(fx.pool.send(added.chatId, 'model tool send while busy')).rejects.toThrow(ChatBusyError)

      // ⑪ Add a sibling member while KiroBot is running -> marks `dirtyMcpChats`, then enqueue attachment send
      await fx.pool.addGroupBot(grp.id, peerBot.id)
      const savedImg = fx.pool.saveGroupImage(grp.id, {
        name: 'ui.png',
        mimeType: 'image/png',
        base64: PNG_1X1_B64,
        width: 1,
        height: 1,
      })
      fx.pool.postToGroupRoom(grp.id, '@KiroBot 换完MCP后再看图', { images: [savedImg] })
      const disposesBefore = fx.disposeEvents.filter(e => e.backend === 'kiro').length
      const connectsBefore = fx.connectEvents.filter(e => e.backend === 'kiro').length

      // Settle turn 1 -> MUST rotate (dispose + reconnect) BEFORE draining queued prompt #2
      fx.prompts[0]!.resolve({ output: [{ type: 'text', text: 'first done' }], stopReason: 'completed' })
      await Promise.all(t1.wakes)
      await waitFor(() => { expect(fx.prompts).toHaveLength(2) })
      expect(fx.disposeEvents.filter(e => e.backend === 'kiro').length).toBeGreaterThan(disposesBefore)
      expect(fx.connectEvents.filter(e => e.backend === 'kiro').length).toBeGreaterThan(connectsBefore)

      // ⑨ Enqueue another item while turn 2 runs, then `disposeAll()` (restart) -> memory queue cleared completely
      fx.pool.postToGroupRoom(grp.id, '@KiroBot 重启后不该自动发', { images: [savedImg] })
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(1)
      fx.prompts[1]!.resolve({ output: [{ type: 'text', text: 'aborted on dispose' }], stopReason: 'aborted' })
      await fx.pool.disposeAll()
      expect(fx.pool.queuedSendsFor(added.chatId)).toHaveLength(0)
      expect(fx.pool.listGroupQueuedSends(grp.id)).toHaveLength(0)
    } finally {
      await fx.pool.disposeAll()
    }
  })

  it('① ③ ⑤ ⑦ ⑨ (client GroupRoomView): queue bar displays `B：待发`, Edit restores draft+attachments, Cancel removes, drop notice restores draft to composer & localStorage', async () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-agy', name: 'AgyBot', purpose: 'dev', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-kiro', name: 'KiroBot', purpose: 'dev', createdAt: 1000, updatedAt: 1000 },
    ]
    const agyChat = {
      chatId: 'chat-agy', botId: 'bot-agy', remoteSessionId: 'r-a', cwd: '/tmp',
      backend: 'agy', backendDisplay: 'Antigravity', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported' as const, steerWithAttachments: true, direct: true as const, groupId: 'grp-ui',
      inFlight: { startedAt: 2000, groupId: 'grp-ui' },
      effectiveCapabilities: { image: true, embeddedContext: true },
    } as PanelChat
    const kiroChat: PanelChat = {
      chatId: 'chat-kiro', botId: 'bot-kiro', remoteSessionId: 'r-k', cwd: '/tmp',
      backend: 'kiro', backendDisplay: 'Kiro CLI', backendCount: 2, active: true, lastActive: 2000,
      steer: 'supported', direct: true, groupId: 'grp-ui',
      inFlight: { startedAt: 3000, groupId: 'grp-ui' },
      effectiveCapabilities: { image: true, embeddedContext: true },
    }
    const group: PanelGroupRecord = {
      id: 'grp-ui', name: 'UI测试群', hostChatId: 'chat-kiro',
      members: [{ chatId: 'chat-agy', displayName: 'AgyBot' }, { chatId: 'chat-kiro', displayName: 'KiroBot' }],
      createdAt: 1000, updatedAt: 2000, decisionCount: 0,
    }
    const sampleFile: PanelGroupPostFile = { path: '/tmp/spec.md', name: 'spec.md', mimeType: 'text/markdown', size: 512 }
    const queuedItem: PanelQueuedSend = {
      id: 'q-1',
      chatId: 'chat-kiro',
      groupId: 'grp-ui',
      targetName: 'KiroBot',
      text: '@KiroBot 看这份 spec',
      files: [sampleFile],
      enqueuedAt: 4000,
      reason: 'attachment-steer-unsupported',
    }

    let currentSnap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      entries: [],
      handoffs: [],
      queuedSends: [queuedItem],
      queuedDrops: [],
      hasMore: false,
    }
    const listeners = new Set<() => void>()
    const emit = (next: GroupRoomSnapshot) => {
      currentSnap = next
      for (const fn of listeners) fn()
    }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => currentSnap,
      subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
      loadOlder: async () => {},
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: kiroChat, entries: [], hasMore: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }

    const cancelQueued = vi.fn(async (_chatId: string, queueId: string) => {
      emit({ ...currentSnap, queuedSends: (currentSnap.queuedSends ?? []).filter(q => q.id !== queueId) })
      return { cancelled: true, item: queuedItem }
    })
    const ackQueuedDrop = vi.fn(async () => {})

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[agyChat, kiroChat]}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({
          post: { seq: 10 },
          wokenChatIds: [],
          steeredChatIds: ['chat-agy'],
          queuedChatIds: ['chat-kiro'],
          queued: [queuedItem],
          skipped: [],
        })}
        onCancelQueued={cancelQueued}
        onAckQueuedDrop={ackQueuedDrop}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Queue bar is visible above composer with `KiroBot：待发`
    const bar = container.querySelector('[data-room-queue-bar]')
    expect(bar).not.toBeNull()
    expect(bar!.textContent).toContain('KiroBot：待发')
    expect(bar!.textContent).toContain('看这份 spec')

    // Click `[编辑]` -> cancels item and restores text + file chip into composer!
    const editBtn = container.querySelector<HTMLButtonElement>('[data-queue-edit="q-1"]')!
    fireEvent.click(editBtn)
    await waitFor(() => {
      expect(cancelQueued).toHaveBeenCalledWith('chat-kiro', 'q-1')
      const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
      expect(input.value).toBe('@KiroBot 看这份 spec')
      expect(container.querySelector('[data-staged-file-chip]')).not.toBeNull()
    })

    // Clear composer (both text and staged file chip), then simulate circuit-breaker drop notice -> restores draft to composer & localStorage!
    const input = container.querySelector<HTMLTextAreaElement>('[data-room-input]')!
    fireEvent.change(input, { target: { value: '' } })
    const removeChipBtn = container.querySelector<HTMLButtonElement>('[data-room-remove-staged-file]')
    if (removeChipBtn !== null) fireEvent.click(removeChipBtn)
    const dropNotice: PanelQueuedDropNotice = {
      id: 'drop-1',
      chatId: 'chat-kiro',
      groupId: 'grp-ui',
      targetName: 'KiroBot',
      reason: 'turn-error',
      droppedAt: 5000,
      items: [{ text: '@KiroBot 熔断恢复草稿', files: [sampleFile] }],
    }
    emit({ ...currentSnap, queuedDrops: [dropNotice] })
    await waitFor(() => {
      expect(input.value).toBe('@KiroBot 熔断恢复草稿')
      expect(ackQueuedDrop).toHaveBeenCalledWith('chat-kiro', 'drop-1')
      const errBanner = container.querySelector('[data-room-post-error]')
      expect(errBanner?.textContent).toContain('异常结束')
    })
    // ⑨ Draft persisted in localStorage so it survives reload
    const storedDraftValues = Object.keys(localStorage).map(k => localStorage.getItem(k))
    expect(storedDraftValues.some(v => v?.includes('熔断恢复草稿'))).toBe(true)
  })

  it('Standalone Direct Chat (`ChatDetailBody` with `allowStandaloneDirect`): running unsupported-steer chat enters `queue` mode, shows queue bar, and recovers dropped draft', async () => {
    const queuedItem: PanelQueuedSend = {
      id: 'dq-1',
      chatId: 'chat-solo-codex',
      targetName: 'Codex直聊',
      text: '等本轮结束再发',
      enqueuedAt: 3000,
      reason: 'steer-unsupported',
    }
    let chatState: PanelChat = {
      chatId: 'chat-solo-codex',
      remoteSessionId: 'r-codex',
      cwd: '/tmp',
      backend: 'codex',
      backendDisplay: 'Codex',
      backendCount: 1,
      active: true,
      lastActive: 2000,
      steer: 'unsupported',
      direct: true,
      inFlight: { startedAt: 2000 },
      queuedSends: [queuedItem],
    }
    let detailSnap = { status: 'ready' as const, chat: chatState, entries: [] as never[], hasMore: false }
    const listeners = new Set<() => void>()
    const emit = (next: PanelChat) => {
      chatState = next
      detailSnap = { status: 'ready' as const, chat: chatState, entries: [] as never[], hasMore: false }
      for (const fn of listeners) fn()
    }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
      loadOlder: async () => {},
      loadEntry: async () => undefined,
    }

    const cancelQueued = vi.fn(async () => {
      emit({ ...chatState, queuedSends: [] })
      return { cancelled: true, item: queuedItem }
    })
    const ackQueuedDrop = vi.fn(async () => {})
    const steerTurn = vi.fn(async () => ({ queued: true, deferredQueue: true as const, queuedItem }))

    const { container } = render(
      <ChatDetailBody
        chatId="chat-solo-codex"
        source={detailSource}
        tabVisible
        allowStandaloneDirect
        titleOverride="Codex直聊"
        sendMessage={async () => ({ direct: true })}
        steerTurn={steerTurn}
        onCancelQueued={cancelQueued}
        onAckQueuedDrop={ackQueuedDrop}
        t={t}
      />,
    )

    // Composer is NOT disabled — enters `queue` mode!
    const composer = container.querySelector('[data-detail-composer]')!
    expect(composer.getAttribute('data-composer-mode')).toBe('queue')
    const bar = container.querySelector('[data-detail-queue-bar]')!
    expect(bar.textContent).toContain('等本轮结束再发')

    // Click `[取消]` -> cancels queued item
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-queue-cancel="dq-1"]')!)
    await waitFor(() => {
      expect(cancelQueued).toHaveBeenCalledWith('chat-solo-codex', 'dq-1')
      expect(container.querySelector('[data-detail-queue-bar]')).toBeNull()
    })

    // Simulate user-stop circuit breaker drop -> restores draft into composer & shows notice
    emit({
      ...chatState,
      inFlight: undefined,
      queuedDrop: {
        id: 'ddrop-1',
        chatId: 'chat-solo-codex',
        targetName: 'Codex直聊',
        reason: 'turn-aborted',
        droppedAt: 4000,
        items: [{ text: '被停止退回的直聊草稿' }],
      },
    })
    await waitFor(() => {
      const input = container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
      expect(input.value).toBe('被停止退回的直聊草稿')
      expect(ackQueuedDrop).toHaveBeenCalledWith('chat-solo-codex', 'ddrop-1')
      expect(container.querySelector('[data-composer-error]')?.textContent).toContain('已停止')
    })
  })

  it('Standalone direct chat (host): enqueueQueuedSend while running dispatches `user-post` at dispatch time with attachments after normal settle', async () => {
    const fx = makeControlledPool()
    try {
      const kiroBot = fx.pool.createBot({ name: 'SoloKiro', purpose: 'solo', backend: 'kiro', defaultCwd: fx.cwd })
      const solo = await fx.pool.startBotChat(kiroBot.id)
      const savedFile = fx.pool.saveChatFile(solo.chatId, {
        name: 'notes.md',
        mimeType: 'text/markdown',
        base64: Buffer.from('SOLO_QUEUED_FILE', 'utf8').toString('base64'),
      })

      const t1 = fx.pool.send(solo.chatId, '第一轮直聊')
      await waitFor(() => { expect(fx.prompts).toHaveLength(1) })

      const queued = fx.pool.enqueueQueuedSend(solo.chatId, '第二轮带文件排队发', {
        files: [savedFile],
        reason: 'attachment-steer-unsupported',
      })
      expect(queued.chatId).toBe(solo.chatId)
      expect(fx.pool.queuedSendsFor(solo.chatId)).toHaveLength(1)
      // No `user-post` written before dispatch!
      expect(fx.pool.turnEntries(solo.chatId).filter(e => e.kind === 'user-post')).toHaveLength(0)

      await new Promise(r => setTimeout(r, 20))
      const settleAt = Date.now()
      fx.prompts[0]!.resolve({ output: [{ type: 'text', text: 'solo 1 done' }], stopReason: 'completed' })
      await t1

      await waitFor(() => { expect(fx.prompts).toHaveLength(2) })
      expect(fx.pool.queuedSendsFor(solo.chatId)).toHaveLength(0)
      expect(fx.prompts[1]!.text).toContain('第二轮带文件排队发')
      expect(fx.prompts[1]!.extraBlocks?.some(b => b['type'] === 'resource' && String((b['resource'] as { text?: string })?.text ?? '').includes('SOLO_QUEUED_FILE'))).toBe(true)
      const userPosts = fx.pool.turnEntries(solo.chatId).filter(e => e.kind === 'user-post')
      expect(userPosts).toHaveLength(1)
      expect(userPosts[0]!.at).toBeGreaterThanOrEqual(settleAt)

      fx.prompts[1]!.resolve({ output: [{ type: 'text', text: 'solo 2 done' }], stopReason: 'completed' })
      await waitFor(() => { expect(fx.pool.chatInfo(solo.chatId)?.inFlight).toBeUndefined() })
    } finally {
      await fx.pool.disposeAll()
    }
  })
})
