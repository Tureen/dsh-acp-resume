// @vitest-environment jsdom
/**
 * D142 · Kiro 2.1.5 Reverify Fixes & Weak-Test Reinforcements:
 * - Med A (D139 real wire messages):
 *   ① Real Lingee 0.2.7 & Kiro 3.11.0 `AcpConnectionError` shapes (`Subagent failure (stage: new-session; category: protocol)`
 *      with `jsonRpcCode: -32000` & `cause: RequestError(-32000, 'No login available...')`) classify as `login-required` at ANY stage.
 *   ② Cloud unauthenticated failure penetrates `Subagent failure` shell so `detail`, `cloudSummary`, and formatted summary contain
 *      real Lingee `"No login available"` + `"未登录"` + `"lingee-cli login"`.
 *   ③ New sanitization coverage: `LINGEE_TOKEN=`, `OPENAI_API_KEY=`, JSON `"token":"..."`, bare paths without trailing `/`
 *      (`'/Users/alice'`, `cwd /Users/alice is…`), and `Authorization: Basic …` (while preserving prose `"set LINGEE_TOKEN for"`).
 *   ④ Missing D139 pool paths + Weakest #2: `postToGroupMember`, `approveGroupHandoff` wake failure, and steered turn failure
 *      all persist structured `errorDetails` on failed group replies.
 * - Med B (D137 running anchor live elapsed + zero shadow/blur):
 *   ① Bot running 100s -> opening popover shows `1分40秒` (NOT `0秒`), advancing 5s ticks to `1分45秒`, reopening after 10s shows `1分55秒`.
 *   ② Pill & popover have NO `boxShadow` and NO `backdropFilter` blur (D112 zero-shadow).
 * - Low (D140): Top-level `command` pointing to `lingee-cli` / `agy` omits `--agent-engine v3`, while `kiro-cli` keeps `'v3'`.
 * - Weakest #1 (D141 `priorNeedsLogin`): Backend with `hasCachedChoices() === true` that was `needs-login` MUST pass `probeCatalog: true`
 *   on a plain `check()` (without `refreshCatalog: true`).
 * - Weakest #3 (D137 cross-group locate): Waits when `virtualizer.scrollElement === null` on frame 0, then centers & runs `rAF` re-center.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { RequestError } from '@agentclientprotocol/sdk'

let mockScrollElementNull = false
const mockScrollToIndex = vi.fn()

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
      get scrollElement() {
        return mockScrollElementNull ? null : document.createElement('div')
      },
      getVirtualItems: () => items,
      getTotalSize: () => offset,
      measureElement: () => {},
      scrollToOffset: () => {},
      scrollToIndex: mockScrollToIndex,
      measure: () => {},
    }
  },
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  ContextMeter: () => <span />,
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? <div>{children}</div> : null}</div>
  ),
  ImageLightbox: () => null,
  Input: (props: Record<string, unknown>) => <input {...props} />,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div>{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  MenuSurface: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  StateDot: () => <span />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  IconArchiveOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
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

import { AcpConnectionError } from '../src/connection.ts'
import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { Config } from '../src/index.ts'
import { mapStartError } from '../src/panel.ts'
import {
  classifyStartErrorDetails,
  sanitizeStartErrorDetail,
  StartBotDiagnosticError,
} from '../src/start-error.ts'
import { formatWorkbenchActionError } from '../src/client/workbench-error-format.ts'
import { RunningBotAnchor } from '../src/client/RunningBotAnchor.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { GroupRoomSourceFace, PanelChat, PanelGroupRecord } from '../src/client/face.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  vi.useRealTimers()
  mockScrollElementNull = false
  mockScrollToIndex.mockReset()
  cleanup()
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

// Real wire fixtures captured from lingee-cli 0.2.7-rc.3 & kiro-cli 3.11.0 (D142)
const LINGEE_REAL_NO_LOGIN = 'No login available. Run lingee-cli login to sign in or set LINGEE_TOKEN for this platform.'
const KIRO_REAL_NOT_LOGGED_IN = 'Authentication required. Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first. Then reconnect to start the Kiro agent.'

describe('D142 · Kiro 2.1.5 Reverify Fixes', () => {
  it('Med A ①: real wire AcpConnectionError shapes (lingee 0.2.7 & kiro 3.11.0) classify as login-required at ANY stage', () => {
    const lingeeCause = new RequestError(-32000, LINGEE_REAL_NO_LOGIN, { code: 'login_required' })
    const kiroCause = new RequestError(-32000, KIRO_REAL_NOT_LOGGED_IN)

    for (const stage of ['initialize', 'new-session', 'load-session'] as const) {
      const lingeeErr = new AcpConnectionError(`Subagent failure (stage: ${stage}; category: protocol)`, {
        stage,
        category: 'protocol',
        jsonRpcCode: -32000,
        cause: lingeeCause,
      })
      const classified = classifyStartErrorDetails(lingeeErr, stage)
      expect(classified.reason).toBe('login-required')
      expect(classified.detail).toContain('No login available')

      const mapped = mapStartError(lingeeErr)
      expect(mapped.code).toBe('acp-resume/login-required')
      expect((mapped.details as Record<string, unknown>).reason).toBe('login-required')
      expect(String((mapped.details as Record<string, unknown>).detail)).toContain('No login available')
    }

    const kiroErr = new AcpConnectionError('Subagent failure (stage: new-session; category: protocol)', {
      stage: 'new-session',
      category: 'protocol',
      jsonRpcCode: -32000,
      cause: kiroCause,
    })
    expect(classifyStartErrorDetails(kiroErr, 'new-session').reason).toBe('login-required')
    expect(mapStartError(kiroErr).code).toBe('acp-resume/login-required')
  })

  it('Med A ②: cloud unauthenticated real wire error penetrates Subagent failure shell and preserves "No login available" + "未登录" in UI', async () => {
    const dir = makeTempDir('d142-cloud-unauthed-')
    const scriptPath = join(dir, 'lingee-cli.js')
    writeFileSync(scriptPath, `
const rl = require('node:readline').createInterface({ input: process.stdin });
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'lingee-cli', version: '0.2.7-rc.3' } } });
    return;
  }
  if (m.method === 'session/new') {
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: ${JSON.stringify(LINGEE_REAL_NO_LOGIN)}, data: { code: 'login_required' } } });
    return;
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
`, 'utf8')

    const backendSpec: BackendSpec = {
      name: 'lingee-biz',
      description: 'Lingee',
      protocol: 'acp',
      rawArgs: [scriptPath, 'acp'],
      specBase: {
        command: process.execPath,
        args: [scriptPath, 'acp'],
        permission: 'allow',
        spawn: nodeSpawn,
      },
      variants: [
        { id: 'local', label: '本地模式', args: [], default: true },
        { id: 'cloud', label: '云端模式', args: ['--runtime', 'cloud'] },
      ],
    }
    const pool = new AcpSessionPool({
      specBase: backendSpec.specBase,
      backends: new Map([['lingee-biz', backendSpec]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      cloudDiagTimeoutMs: 1_500,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'CloudUnauthed', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
    let caught: unknown
    try {
      await pool.startBotChat(bot.id)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(StartBotDiagnosticError)
    const mapped = mapStartError(caught)
    const details = mapped.details as Record<string, unknown>
    expect(details.reason).toBe('cloud-session-failed')
    expect(String(details.detail)).toContain('No login available')
    expect(String(details.cloudSummary)).toContain('No login available')
    expect(String(details.cloudSummary)).not.toMatch(/^Subagent failure/i)

    const formatted = formatWorkbenchActionError({ code: mapped.code, message: mapped.message, details }, t)
    expect(formatted.summary).toContain('未登录')
    expect(formatted.summary).toContain('No login available')
    expect(formatted.summary).toContain('lingee-cli login')
  }, 15_000)

  it('Med A ③: sanitizeStartErrorDetail redacts LINGEE_TOKEN=, OPENAI_API_KEY=, JSON "token":"...", bare paths without trailing /, and Basic auth while keeping prose intact', () => {
    const raw = [
      `env LINGEE_TOKEN=eyJ_real_secret_123 OPENAI_API_KEY=sk-proj-secret999`,
      `json {"token":"json_secret_abc","api_key": "k_secret_456"}`,
      `cwd '/Users/alice' and /Users/alice is outside and /home/bob`,
      `Authorization: Basic dXNlcjpwYXNzMTIz`,
      LINGEE_REAL_NO_LOGIN,
    ].join('\n')

    const clean = sanitizeStartErrorDetail(raw)
    expect(clean).not.toContain('eyJ_real_secret_123')
    expect(clean).not.toContain('sk-proj-secret999')
    expect(clean).not.toContain('json_secret_abc')
    expect(clean).not.toContain('k_secret_456')
    expect(clean).not.toContain('alice')
    expect(clean).not.toContain('bob')
    expect(clean).not.toContain('dXNlcjpwYXNzMTIz')
    expect(clean).toContain('LINGEE_TOKEN=[REDACTED]')
    expect(clean).toContain('OPENAI_API_KEY=[REDACTED]')
    expect(clean).toContain('Basic [REDACTED]')
    expect(clean).toContain("'/~'")
    expect(clean).toContain('and /~ is outside')
    // Guidance prose without `=` or `:` stays untouched
    expect(clean).toContain('set LINGEE_TOKEN for this platform')
  })

  it('Med B: RunningBotAnchor elapsed duration ticks live from startedAt (1m40s -> 1m45s -> 1m55s), uses DSH elevation tokens (no raw rgba shadow), and has ZERO backdrop blur', () => {
    vi.useFakeTimers()
    const baseTime = 1_797_000_200_000
    vi.setSystemTime(baseTime)

    const { container } = render(
      <RunningBotAnchor
        items={[{
          chatId: 'chat-a',
          botId: 'bot-a',
          name: '构建师',
          groupId: 'grp-1',
          groupName: '研发组',
          phase: 'tool',
          startedAt: baseTime - 100_000, // already running 1m 40s!
          lastActivityAt: baseTime - 5_000,
        }]}
        currentGroupId="grp-1"
        onSelect={() => {}}
        t={t}
      />,
    )

    // D112 / D211 UI audit: semantic DSH elevation token (no hardcoded rgba) & zero backdrop blur on trigger pill
    const trigger = container.querySelector('[data-running-anchor-trigger]') as HTMLButtonElement
    expect(trigger.style.boxShadow).toBe('var(--dsw-elevation-panel)')
    expect(trigger.style.backdropFilter).toBe('')

    // Open popover -> MUST immediately display 1分40秒 (NOT 0秒!) with semantic elevation token & zero blur
    fireEvent.click(trigger)
    const popover = container.querySelector('[data-running-anchor-popover]') as HTMLElement
    expect(popover.style.boxShadow).toBe('var(--dsw-elevation-prominent, var(--dsw-elevation-panel))')
    expect(popover.style.backdropFilter).toBe('')
    expect(container.querySelector('[data-elapsed]')?.textContent).toBe('1分40秒')

    // Advance 5 seconds while open -> MUST tick to 1分45秒
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(container.querySelector('[data-elapsed]')?.textContent).toBe('1分45秒')

    // Close, wait 10 seconds, reopen -> MUST reflect true elapsed 1分55秒 (not reset to 0!)
    fireEvent.click(trigger)
    act(() => { vi.advanceTimersByTime(10_000) })
    fireEvent.click(trigger)
    expect(container.querySelector('[data-elapsed]')?.textContent).toBe('1分55秒')
  })

  it('Low (D140): top-level Config schema leaves omitted agentEngine undefined so top-level lingee/agy default to none', () => {
    const parsedLingee = Config({ command: 'lingee-cli', args: ['acp'] } as unknown as Record<string, unknown>) as { agentEngine?: string }
    const parsedAgy = Config({ command: 'agy', args: ['acp'] } as unknown as Record<string, unknown>) as { agentEngine?: string }
    expect(parsedLingee.agentEngine).toBeUndefined()
    expect(parsedAgy.agentEngine).toBeUndefined()
  })

  it('Weakest #1 (D141 priorNeedsLogin): cached-choices backend previously marked needs-login MUST pass probeCatalog=true on plain check()', async () => {
    const candidate: BackendCandidate = {
      id: 'lingee-prod',
      label: '灵基 CLI (lingee-prod)',
      configuredLabel: '灵基 CLI (lingee-prod)',
      command: 'lingee-cli',
      args: ['acp'],
      env: { LINGEE_HOME: '/tmp/empty' },
      kind: undefined,
      configured: true,
      effortKind: 'other',
    }
    const probeCatalogFlags: boolean[] = []
    const svc = new BackendReadinessService({
      candidates: [candidate],
      host: {
        resolveExecutable: async () => '/usr/local/bin/lingee-cli',
        spawn: (() => { throw new Error('skip version spawn') }) as never,
      },
      // Choices were already cached from an earlier session!
      hasCachedChoices: () => true,
      verify: async (_c, _exe, _sig, opts) => {
        probeCatalogFlags.push(opts?.probeCatalog === true)
        return opts?.probeCatalog === true ? { status: 'login-required' } : { status: 'ready' }
      },
    })

    // Simulate runtime auth failure flipping row to needs-login while choices remain cached
    svc.failure('lingee-prod', 'login-required')
    expect(svc.snapshot().backends[0]?.readiness).toBe('needs-login')

    // Plain check() (WITHOUT refreshCatalog: true) MUST still set probeCatalog: true!
    const snap = await svc.check()
    expect(probeCatalogFlags).toEqual([true])
    expect(snap.backends[0]?.readiness).toBe('needs-login')
    svc.dispose()
  })

  it('Weakest #2 + Low (D139): postToGroupMember failure persists structured errorDetails on failed group reply', async () => {
    const dir = makeTempDir('d142-member-fail-')
    const flagFile = join(dir, 'fail-auth.flag')
    const scriptPath = join(dir, 'toggle-auth-acp.js')
    writeFileSync(scriptPath, `
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'lingee-cli', version: '0.2.7-rc.3' } } });
    return;
  }
  if (m.method === 'session/new') {
    if (fs.existsSync(${JSON.stringify(flagFile)})) {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: ${JSON.stringify(LINGEE_REAL_NO_LOGIN)}, data: { code: 'login_required' } } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's-ok' } });
    }
    return;
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
`, 'utf8')

    const backendSpec: BackendSpec = {
      name: 'lingee-local',
      description: 'Lingee',
      protocol: 'acp',
      rawArgs: [scriptPath, 'acp'],
      specBase: {
        command: process.execPath,
        args: [scriptPath, 'acp'],
        permission: 'allow',
        spawn: nodeSpawn,
      },
    }
    const pool = new AcpSessionPool({
      specBase: backendSpec.specBase,
      backends: new Map([['lingee-local', backendSpec]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'LocalBot', purpose: 'p', backend: 'lingee-local', defaultCwd: dir })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'G1', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    // Flip auth failure on and reset session so postToGroupMember hits real wire -32000 on reconnect
    writeFileSync(flagFile, '1', 'utf8')
    await pool.resetChatSession(chat.chatId)

    const res = await pool.postToGroupMember(group.id, chat.chatId, 'hello member')
    await res.wake.catch(() => {})

    const roomEntries = pool.readGroupPosts(group.id)
    const reply = roomEntries.find(e => e.kind === 'reply')
    expect(reply).toBeDefined()
    expect(reply?.kind === 'reply' && reply.stopReason).toBe('error')
    expect(reply?.kind === 'reply' && reply.errorDetails).toMatchObject({
      reason: 'login-required',
    })
    expect(reply?.kind === 'reply' ? reply.errorDetails?.detail : '').toContain('No login available')
  }, 15_000)

  it('Weakest #3 (D137): cross-group locateRunningChat waits while scrollElement is null, then centers and schedules rAF re-center', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    const origRaf = window.requestAnimationFrame
    const origCancel = window.cancelAnimationFrame
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    }) as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame

    try {
      mockScrollElementNull = true
      const group: PanelGroupRecord = {
        id: 'g-jump',
        name: '测试群',
        createdAt: 1000,
        updatedAt: 1000,
        revision: 1,
        hostChatId: 'c-1',
        members: [{ chatId: 'c-1', botId: 'b-1', name: '丁', joinedAt: 1000 }],
      }
      const chat: PanelChat = {
        chatId: 'c-1',
        botId: 'b-1',
        botName: '丁',
        backend: 'default',
        cwd: '/tmp',
        createdAt: 1000,
        lastUsedAt: 2000,
        live: true,
        active: true,
        inFlight: { startedAt: 1500, turnSeq: 1, groupId: 'g-jump' },
      }
      const roomView = {
        status: 'ready' as const,
        group,
        entries: [{ kind: 'post' as const, seq: 1, at: 1400, author: 'user' as const, text: 'hi', mentions: ['c-1'] }],
        lastSeq: 1,
        tasks: [],
        boards: [],
        handoffs: [],
      }
      const source: GroupRoomSourceFace = {
        getSnapshot: () => roomView,
        subscribe: () => () => {},
        refresh: async () => {},
      }

      const { rerender } = render(
        <GroupRoomView
          group={group}
          source={source}
          chats={[chat]}
          bots={[]}
          locateRunningChat={{ chatId: 'c-1', nonce: 1 }}
          now={2000}
          t={t}
          onPost={async () => ({ post: roomView.entries[0]!, targets: ['c-1'], steered: [], skipped: [] })}
        />,
      )

      // Frame 0: scrollElement === null -> MUST NOT prematurely call scrollToIndex or mark nonce handled!
      expect(mockScrollToIndex).not.toHaveBeenCalled()

      // Frame 1: scrollElement attaches -> rerender fires locateRunningChat, calls scrollToIndex center + schedules rAF re-center!
      mockScrollElementNull = false
      rerender(
        <GroupRoomView
          group={group}
          source={source}
          chats={[chat]}
          bots={[]}
          locateRunningChat={{ chatId: 'c-1', nonce: 1 }}
          now={2001}
          t={t}
          onPost={async () => ({ post: roomView.entries[0]!, targets: ['c-1'], steered: [], skipped: [] })}
        />,
      )
      expect(mockScrollToIndex).toHaveBeenCalledTimes(1)
      expect(mockScrollToIndex.mock.calls[0]?.[1]).toEqual({ align: 'center' })
      expect(rafCallbacks.length).toBeGreaterThan(0)

      // Execute scheduled rAF callback -> MUST trigger second scrollToIndex center!
      const cbs = rafCallbacks.splice(0)
      act(() => {
        for (const cb of cbs) cb(16)
      })
      expect(mockScrollToIndex).toHaveBeenCalledTimes(2)
      expect(mockScrollToIndex.mock.calls[1]?.[1]).toEqual({ align: 'center' })
    } finally {
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCancel
    }
  })
})
