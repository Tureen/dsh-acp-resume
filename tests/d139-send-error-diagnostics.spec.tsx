// @vitest-environment jsdom
/**
 * D139 Send-Path Error Diagnostics (2.1.5):
 * Extends D139 structured error classification, detail sanitization, and best-effort
 * 3s Lingee cloud/edge handshake probing to send paths (`workbenchSend`,
 * `postToGroupRoom`, `postToGroupMember`, `diagnoseMemberSendability`, `assertSendable`):
 *
 * ① Bot switched to `cloud` in Bot Settings + empty `LINGEE_HOME` -> sending a message
 *    in Direct Chat (`workbenchSend`) and Group Room (`postToGroupRoom`) triggers 3s
 *    handshake diagnosis -> summary contains 「云端会话建立失败」 + 「lingee-cli login」.
 * ② Version gate rejection (`lingee-cli 0.2.6` < `0.2.7`) -> `workbenchSend` throws
 *    `version-min-not-met` containing 「≥ 0.2.7」; Group Room surfaces 「≥ 0.2.7」
 *    instead of 「部分成员正忙」.
 * ③ Group Room send failure -> inline error banner renders 「操作未能完成：{reason}」
 *    with expandable 「详情」 (NOT generic fallback copy).
 * ④ Direct Chat (`ChatDetailBody` / `DetailComposer`) send failure -> inline error banner
 *    renders 「操作未能完成：{reason}」 with expandable 「详情」 (NOT generic fallback copy).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? <div>{children}</div> : null}</div>
  ),
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  ContextMeter: () => <span data-context-meter="" />,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? 'idle'} />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconArchiveOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => {
    let offset = 0
    const items = Array.from({ length: count }, (_, index) => {
      const size = estimateSize(index)
      const item = { index, start: offset, end: offset + size, size, key: index }
      offset += size
      return item
    })
    return {
      getVirtualItems: () => items,
      getTotalSize: () => offset,
      measureElement: () => {},
      scrollToOffset: () => {},
      scrollToIndex: () => {},
      measure: () => {},
    }
  },
}))

import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpSessionSpec } from '../src/connection.ts'
import type { BackendStatusSnapshot } from '../src/backend-status.ts'
import { BackendStatusService } from '../src/backend-status.ts'
import { BACKEND_PRESETS } from '../src/backend-presets.ts'
import { AcpResumePanelService } from '../src/panel.ts'
import { PanelRemoteError } from '../src/client/chats-source.ts'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { formatWorkbenchActionError } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const contexts: Context[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Fake `lingee-cli.js`: local works, cloud initializes OK then rejects `session/new` (empty LINGEE_HOME). */
function writeFakeLingeeScript(dir: string): string {
  const scriptPath = join(dir, 'lingee-cli.js')
  writeFileSync(scriptPath, `
const rl = require('node:readline').createInterface({ input: process.stdin });
const isCloud = process.argv.includes('cloud');
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'lingee-cli', version: '0.2.7-rc.3' } } });
    return;
  }
  if (m.method === 'session/new') {
    if (isCloud) {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Not logged in: cloud session requires auth token=secret_xyz /Users/alice/lingee' } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'local-s1' } });
    }
    return;
  }
  if (m.method === 'session/prompt') {
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
`, 'utf8')
  return scriptPath
}

function makeLingeePool(dir: string, scriptPath: string, currentVersion = '0.2.7-rc.3'): {
  pool: AcpSessionPool
  panel: AcpResumePanelService
  cwd: string
} {
  const cwd = join(dir, 'ws')
  mkdirSync(cwd, { recursive: true })
  const specBase: Omit<AcpSessionSpec, 'cwd'> = {
    spawn: nodeSpawn,
    command: process.execPath,
    args: [scriptPath, 'acp'],
    permission: 'reject',
    disposeGraceMs: 400,
    disposeEofGraceMs: 200,
  }
  const lingeePreset = BACKEND_PRESETS['lingee-cli']!
  const statusSnap: BackendStatusSnapshot = {
    checkedAt: Date.now(),
    defaultBackend: 'lingee-biz',
    backends: [{
      id: 'lingee-biz',
      label: '灵基 CLI (lingee-biz)',
      command: process.execPath,
      args: [scriptPath, 'acp'],
      configured: true,
      readiness: 'ready',
      version: currentVersion,
      kind: 'lingee',
    }],
  }
  const backendSpec: BackendSpec = {
    name: 'lingee-biz',
    label: '灵基 CLI (lingee-biz)',
    description: 'Lingee CLI',
    specBase,
    rawArgs: [scriptPath, 'acp'],
    variants: lingeePreset.variants,
  }
  const pool = new AcpSessionPool({
    specBase,
    backends: new Map([['lingee-biz', backendSpec]]),
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    cloudDiagTimeoutMs: 1_500,
    backendStatus: () => statusSnap,
  })
  pools.push(pool)
  const ctx = new Context()
  ;(ctx as unknown as { invocation: unknown }).invocation = { peer: { principal: { kind: 'owner' } } }
  contexts.push(ctx)
  const statusService = {
    snapshot: () => statusSnap,
    recheck: async () => statusSnap,
  } as unknown as BackendStatusService
  const panel = new AcpResumePanelService(ctx, pool, undefined, statusService)
  return { pool, panel, cwd }
}

afterEach(async () => {
  cleanup()
  while (contexts.length > 0) {
    contexts.pop()!.scope?.dispose()
  }
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D139 · Send-Path Error Diagnostics (Bot Settings -> Cloud + Version Gate + Inline Banners)', () => {
  it('mutation ①: Bot switched to cloud in Bot Settings + empty LINGEE_HOME -> workbenchSend & postToGroupRoom diagnose cloud-session-failed with lingee-cli login guidance (and redact secrets)', async () => {
    const dir = makeTempDir('dsh-d139-send-cloud-')
    const scriptPath = writeFakeLingeeScript(dir)
    const { pool, panel, cwd } = makeLingeePool(dir, scriptPath, '0.2.7-rc.3')

    // 1. Start Bot on local mode (succeeds), then switch to cloud in Bot Settings + reset session.
    const bot = pool.createBot({ name: 'Lingee-biz', purpose: 'Test', backend: 'lingee-biz', variant: 'local', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    pool.updateBot(bot.id, { variant: 'cloud' })
    await pool.resetChatSession(chat.chatId)

    // Direct chat send (`workbenchSend`) must throw structured RemoteError with cloud-session-failed!
    let caught: unknown
    try {
      await panel.workbenchSend(chat.chatId, 'hello cloud')
    } catch (err: unknown) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RemoteError)
    const remote = caught as RemoteError
    const details = remote.details as Record<string, unknown>
    expect(details.reason).toBe('cloud-session-failed')
    expect(String(details.detail ?? '')).not.toContain('alice')
    expect(String(details.detail ?? '')).not.toContain('secret_xyz')

    const formatted = formatWorkbenchActionError(
      new PanelRemoteError(remote.code, remote.message, remote.details),
      t,
    )
    expect(formatted.summary).toContain('云端会话建立失败')
    expect(formatted.summary).toContain('lingee-cli login')

    // Also verify Group Room wake failure records structured errorDetails (not opaque 'turn-failed')!
    const grp = pool.createGroup({ name: '云端组', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })
    const posted = pool.postToGroupRoom(grp.id, 'ping cloud in group')
    await Promise.all(posted.wakes)
    const roomEntries = panel.workbenchGroupPosts(grp.id).entries
    const failedReply = [...roomEntries].reverse().find(e => e.kind === 'reply')
    expect(failedReply?.kind).toBe('reply')
    if (failedReply?.kind === 'reply') {
      expect(failedReply.stopReason).toBe('error')
      expect(failedReply.errorDetails?.reason).toBe('cloud-session-failed')
      const replyFormatted = formatWorkbenchActionError(
        new PanelRemoteError('acp-resume/start-failed', 'failed', failedReply.errorDetails),
        t,
      )
      expect(replyFormatted.summary).toContain('云端会话建立失败')
      expect(replyFormatted.summary).toContain('lingee-cli login')
    }
  }, 15_000)

  it('mutation ②: Version gate rejection (lingee-cli 0.2.6 < 0.2.7) -> workbenchSend throws version-min-not-met with ≥ 0.2.7, and GroupRoomView renders ≥ 0.2.7 instead of busy', async () => {
    const dir = makeTempDir('dsh-d139-send-ver-')
    const scriptPath = writeFakeLingeeScript(dir)
    const { pool, panel, cwd } = makeLingeePool(dir, scriptPath, '0.2.6')

    const bot = pool.createBot({ name: 'Lingee-old', purpose: 'Test', backend: 'lingee-biz', variant: 'local', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    // Simulate persisted cloud variant after CLI downgrade to 0.2.6 + reset session
    await pool.resetChatSession(chat.chatId)
    ;(pool as unknown as { registry: { upsertBot: (b: typeof bot) => void } }).registry.upsertBot({ ...bot, variant: 'cloud' })

    // Direct chat send throws structured version-min-not-met containing ≥ 0.2.7
    let caught: unknown
    try {
      await panel.workbenchSend(chat.chatId, 'hello old cloud')
    } catch (err: unknown) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RemoteError)
    const remote = caught as RemoteError
    const details = remote.details as Record<string, unknown>
    expect(details.reason).toBe('version-min-not-met')
    const formatted = formatWorkbenchActionError(new PanelRemoteError(remote.code, remote.message, remote.details), t)
    expect(formatted.summary).toContain('≥ 0.2.7')

    // Group room unmentioned host send throws structured version-min-not-met containing ≥ 0.2.7
    const grp = pool.createGroup({ name: '旧版组', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })
    let hostCaught: unknown
    try {
      await panel.workbenchPostGroupMessage(grp.id, 'hello old group')
    } catch (err: unknown) {
      hostCaught = err
    }
    expect(hostCaught).toBeInstanceOf(RemoteError)
    const hostRemote = hostCaught as RemoteError
    expect((hostRemote.details as Record<string, unknown>).reason).toBe('version-min-not-met')
    expect(formatWorkbenchActionError(new PanelRemoteError(hostRemote.code, hostRemote.message, hostRemote.details), t).summary).toContain('≥ 0.2.7')

    // Group room explicit @mention send via diagnoseMemberSendability skips with ≥ 0.2.7 (NOT busy)
    const res = await panel.workbenchPostGroupMessage(grp.id, '@Lingee-old hello old group')
    expect(res.wokenChatIds.length).toBe(0)
    expect(res.skipped.length).toBe(1)
    expect(res.skipped[0]!.reason).toContain('≥ 0.2.7')
  })

  it('mutation ③: Group Room send failure renders inline WorkbenchErrorBanner with specific reason + expandable detail (not generic copy)', async () => {
    const bot: PanelBotProfile = { id: 'b1', name: 'Lingee-biz', purpose: 'Test', backend: 'lingee-biz', variant: 'cloud', createdAt: 1, updatedAt: 1 }
    const chat: PanelChat = { chatId: 'c1', botId: 'b1', remoteSessionId: '', cwd: '/tmp/ws', active: false, lastActive: 1, direct: true, groupId: 'g1', backend: 'lingee-biz', backendDisplay: '灵基 CLI (lingee-biz)' }
    const grp: PanelGroupRecord = { id: 'g1', name: '测试群', hostChatId: 'c1', members: [{ chatId: 'c1', joinedAt: 1 }], createdAt: 1, updatedAt: 1, revision: 1 }
    const roomSnap = { status: 'ready' as const, group: grp, entries: [], handoffs: [], hasMore: false }
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => roomSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      dispose: () => {},
    }
    const detailSnap = { status: 'ready' as const, chatId: 'c1', entries: [], hasMore: false }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      dispose: () => {},
    }

    // Subcase A: onPostMessage rejects with cloud-session-failed RemoteError
    const onPostMessage = vi.fn(async () => {
      throw new PanelRemoteError('acp-resume/start-failed', 'could not open cloud/edge session', {
        reason: 'cloud-session-failed',
        variant: 'cloud',
        cloudSummary: 'Not logged in',
        detail: 'session/new failed: Not logged in at /~/lingee',
      })
    })
    const view = render(
      <GroupRoomView
        group={grp}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const ta = view.container.querySelector<HTMLTextAreaElement>('[data-room-composer] textarea')!
    fireEvent.change(ta, { target: { value: '测试云端发送' } })
    fireEvent.keyDown(ta, { key: 'Enter' })

    await waitFor(() => {
      const summary = view.container.querySelector('[data-workbench-error-summary]')
      expect(summary).not.toBeNull()
      expect(summary!.textContent).toContain('操作未能完成')
      expect(summary!.textContent).toContain('云端会话建立失败')
      expect(summary!.textContent).toContain('lingee-cli login')
      expect(summary!.textContent).not.toBe(zh.roomPostError)
    })
    const toggle = view.container.querySelector<HTMLButtonElement>('[data-workbench-error-detail-toggle]')!
    expect(toggle).not.toBeNull()
    fireEvent.click(toggle)
    expect(view.container.querySelector('[data-workbench-error-detail]')?.textContent).toContain('Not logged in')
  })

  it('mutation ④: Direct Chat (ChatDetailBody / DetailComposer) send failure renders inline WorkbenchErrorBanner with specific reason + expandable detail (not generic copy)', async () => {
    const chat: PanelChat = {
      chatId: 'c-direct',
      botId: 'b-direct',
      remoteSessionId: '',
      cwd: '/tmp/ws',
      active: false,
      lastActive: 1,
      direct: true,
      backend: 'lingee-biz',
      backendDisplay: '灵基 CLI (lingee-biz)',
      variant: 'cloud',
      variantLabel: '云端模式',
    }
    const detailSnap = { status: 'ready' as const, chatId: 'c-direct', chat, entries: [], hasMore: false }
    const detailSource: DetailSource = {
      getSnapshot: () => detailSnap,
      subscribe: () => () => {},
      refresh: async () => {},
      loadOlder: async () => {},
      dispose: () => {},
    }
    const sendMessage = vi.fn(async () => {
      throw new PanelRemoteError('acp-resume/start-failed', 'could not open cloud/edge session', {
        reason: 'cloud-session-failed',
        variant: 'cloud',
        cloudSummary: 'Not logged in',
        detail: 'cloud session rejected: Not logged in',
      })
    })
    const view = render(
      <ChatDetailBody
        chatId="c-direct"
        allowStandaloneDirect
        titleOverride="Lingee-biz"
        source={detailSource}
        sendMessage={sendMessage}
        tabVisible
        t={t}
      />,
    )
    const ta = view.container.querySelector<HTMLTextAreaElement>('[data-composer-input]')!
    fireEvent.change(ta, { target: { value: '直聊云端测试' } })
    fireEvent.keyDown(ta, { key: 'Enter' })

    await waitFor(() => {
      const summary = view.container.querySelector('[data-workbench-error-summary]')
      expect(summary).not.toBeNull()
      expect(summary!.textContent).toContain('操作未能完成')
      expect(summary!.textContent).toContain('云端会话建立失败')
      expect(summary!.textContent).toContain('lingee-cli login')
      expect(summary!.textContent).not.toBe(zh.composerErrorGeneric)
    })
    const toggle = view.container.querySelector<HTMLButtonElement>('[data-workbench-error-detail-toggle]')!
    expect(toggle).not.toBeNull()
    fireEvent.click(toggle)
    expect(view.container.querySelector('[data-workbench-error-detail]')?.textContent).toContain('Not logged in')
  })
})
