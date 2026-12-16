// @vitest-environment jsdom
/**
 * D136 Reverify Fixes (2.1.4):
 *
 * High:
 *  - Custom model input typing `GLM-5.4` (7 keystrokes) triggers ZERO probes while typing, <= 1 probe on blur/Enter.
 *  - Rapid menu switching (5 models within 1s) debounces ~300ms and probes ONLY the final settled model.
 *  - Host `probeBackendModelOptions`:
 *      * Real-subprocess probe switches model via `session/set_config_option(model)` and cleans up via `session/delete` (catches `a-no-probe-loop`).
 *      * Same-model concurrent calls dedupe to 1 process (catches `a-no-dedupe`).
 *      * 5 concurrent distinct prefixes on same backend serialize with max concurrency === 1 (coalescing stale middle prefixes).
 *      * Failed / unknown-model probe results enter a short negative cache (60s TTL) so re-opening spawns 0 processes.
 *
 * Medium 1:
 *  - `backend-choices.json` fingerprints each backend by `command + args + env` (reusing `backendCandidateConfigHash`);
 *    changing `LINGEE_HOME` invalidates stale `effortByModel` from the previous environment.
 *
 * Medium 2:
 *  - `TurnLog` trims by logical turns (paired `user-post` + `turn` = 1 logical turn), keeping 200 full direct turns
 *    (400 entries) intact and never splitting a `user-post` from its paired `turn`.
 *
 * Weak-test guard (`d-optimistic-sticky`):
 *  - `MutationObserver` asserts `[data-user-post-pending]` and persisted `[data-user-post-seq="2"]` NEVER coexist
 *    in the DOM on ANY commit (proving synchronous render-time reconciliation, not just post-paint `useEffect`).
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => <div />,
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
  ),
  FileTypeIcon: () => <span />,
  extractMarkdownPlainText: (text: string) => text,
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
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
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: () => <pre />,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open?: boolean; title?: string; children?: ReactNode; footer?: ReactNode }) => (
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null
  ),
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: () => <span />,
  Switch: () => null,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { TurnLog } from '../src/turn-log.js'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import type { BackendSelectableOptions } from '../src/chat-options.js'
import type { DetailSnapshot, DetailSource, PanelChat } from '../src/client/face.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const tempDirs: string[] = []
function makeTempDir(prefix = 'd136-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Write a real ACP child-process mock that logs every spawn, concurrent overlap, model switch, and session/delete. */
function writeProbeMockScript(dir: string, logPath: string, activeFile: string): string {
  const scriptPath = join(dir, 'probe-mock-acp.mjs')
  const source = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import readline from 'node:readline';

const logPath = ${JSON.stringify(logPath)};
const activeFile = ${JSON.stringify(activeFile)};
const failMode = process.env.MOCK_PROBE_FAIL === '1';
const delayMs = Number(process.env.MOCK_PROBE_DELAY_MS || '40');

function log(ev) {
  appendFileSync(logPath, JSON.stringify({ at: Date.now(), pid: process.pid, ...ev }) + '\\n');
}

// Track concurrent active count via simple counter file
let active = 0;
try { active = Number(readFileSync(activeFile, 'utf8') || '0'); } catch {}
active += 1;
writeFileSync(activeFile, String(active));
log({ event: 'spawn', concurrent: active });

const decActive = () => {
  let cur = 1;
  try { cur = Number(readFileSync(activeFile, 'utf8') || '1'); } catch {}
  writeFileSync(activeFile, String(Math.max(0, cur - 1)));
};
process.on('exit', decActive);

const MODELS = [
  { value: 'expert', name: '专家' },
  { value: 'GLM-5.4', name: 'GLM-5.4' },
  { value: 'Qwen3.8-Max', name: 'Qwen3.8-Max' },
];
const EFFORTS = {
  expert: ['default'],
  'GLM-5.4': ['default', 'high'],
  'Qwen3.8-Max': ['default', 'low', 'medium', 'xhigh'],
};

function configOptionsFor(model) {
  const levels = EFFORTS[model];
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: MODELS },
    ...(levels ? [{
      id: 'thought_level',
      name: 'Thought level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'default',
      options: levels.map(v => ({ value: v, name: v })),
    }] : []),
  ];
}

const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (method === 'initialize') {
    if (failMode) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Not logged in' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'lingee-cli', version: '0.2.7-rc.3' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {}, load: {} } },
        authMethods: [],
      },
    });
  } else if (method === 'session/new') {
    setTimeout(() => {
      log({ event: 'session_new' });
      send({ jsonrpc: '2.0', id, result: { sessionId: 'tmp-s-' + process.pid, configOptions: configOptionsFor('expert') } });
    }, delayMs);
  } else if (method === 'session/set_config_option') {
    log({ event: 'set_config', configId: params?.configId, value: params?.value });
    if (params?.configId === 'model' && !EFFORTS[params?.value]) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown model' } });
      return;
    }
    send({ jsonrpc: '2.0', id, result: { configOptions: configOptionsFor(params?.value || 'expert') } });
  } else if (method === 'session/delete') {
    log({ event: 'session_delete', sessionId: params?.sessionId });
    send({ jsonrpc: '2.0', id, result: {} });
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, result: {} });
  }
});
`
  writeFileSync(scriptPath, source)
  chmodSync(scriptPath, 0o755)
  return scriptPath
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
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D136 Reverify Fixes (2.1.4)', () => {
  it('High UI: custom model input typing GLM-5.4 fires ZERO probes per keystroke and <= 1 probe on blur/Enter; rapid menu switching debounces to ONLY the final settled model', async () => {
    vi.useFakeTimers()
    const probeCalls: string[] = []
    const readBackendOptions = vi.fn(async (backend?: string, model?: string, options?: { probe?: boolean }): Promise<BackendSelectableOptions> => {
      if (options?.probe === true) probeCalls.push(model ?? '')
      return {
        backend: backend ?? 'lingee-cli',
        protocol: 'acp',
        effortKind: 'lingee',
        model: {
          current: 'expert',
          options: [
            { value: 'expert', name: '专家' },
            { value: 'm1', name: 'Model 1' },
            { value: 'm2', name: 'Model 2' },
            { value: 'm3', name: 'Model 3' },
            { value: 'm4', name: 'Model 4' },
            { value: 'm5', name: 'Model 5' },
          ],
        },
        effort: model === 'GLM-5.4' && options?.probe
          ? { current: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'high', name: 'High' }] }
          : undefined,
        effortKnownForModel: Boolean(model === 'GLM-5.4' && options?.probe),
        catalogKnown: true,
      }
    })

    const { container } = render(
      <CreateBotModal
        open
        defaultBackend="lingee-cli"
        readBackendOptions={readBackendOptions}
        onCreate={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    // Flush initial cached load
    await act(async () => {
      await Promise.resolve()
      vi.advanceTimersByTime(50)
    })

    // 1. Enter custom model mode and type `GLM-5.4` one character every 120ms (7 keystrokes)
    fireEvent.click(container.querySelector('[data-bot-model-picker]')!)
    const customItem = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('自定义'))!
    fireEvent.click(customItem)
    const input = container.querySelector('[data-bot-model-custom-input]') as HTMLInputElement
    expect(input).not.toBeNull()

    const typed = ['G', 'GL', 'GLM', 'GLM-', 'GLM-5', 'GLM-5.', 'GLM-5.4']
    for (const val of typed) {
      fireEvent.change(input, { target: { value: val } })
      await act(async () => {
        vi.advanceTimersByTime(120)
        await Promise.resolve()
      })
    }
    // ZERO probes during typing!
    expect(probeCalls).toEqual([])

    // Blur commits `GLM-5.4` -> triggers EXACTLY 1 probe!
    fireEvent.blur(input)
    await act(async () => {
      vi.advanceTimersByTime(350)
      await Promise.resolve()
    })
    expect(probeCalls).toEqual(['GLM-5.4'])

    // 2. Rapidly switch 5 models in menu within 500ms -> debounced to ONLY the final settled model (`m5`)!
    probeCalls.length = 0
    for (const label of ['Model 1', 'Model 2', 'Model 3', 'Model 4', 'Model 5']) {
      fireEvent.click(container.querySelector('[data-bot-model-picker]')!)
      const item = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === label)!
      fireEvent.click(item)
      await act(async () => {
        vi.advanceTimersByTime(100)
        await Promise.resolve()
      })
    }
    expect(probeCalls).toEqual([])
    await act(async () => {
      vi.advanceTimersByTime(350)
      await Promise.resolve()
    })
    expect(probeCalls).toEqual(['m5'])
  })

  it('High Host + Weak Tests (a-no-probe-loop & a-no-dedupe): real probe switches model & cleans up, same-model dedupes to 1 spawn, 5 distinct prefixes serialize with max concurrency 1, and failed probe enters 60s negative cache', async () => {
    const dir = makeTempDir('d136-host-probe-')
    const logPath = join(dir, 'probe.jsonl')
    const activeFile = join(dir, 'active.txt')
    const script = writeProbeMockScript(dir, logPath, activeFile)

    const makePool = (envExtra: Record<string, string> = {}) => {
      const specBase = {
        command: process.execPath,
        args: [script],
        permission: 'reject' as const,
        env: { MOCK_PROBE_DELAY_MS: '40', ...envExtra },
        disposeEofGraceMs: 250,
        disposeGraceMs: 250,
        spawn: nodeSpawn,
      }
      const backends = new Map<string, BackendSpec>([
        ['lingee-cli', { name: 'lingee-cli', description: 'mock-lingee', specBase, rawArgs: [script], agentEngine: 'none' }],
      ])
      return new AcpSessionPool({
        specBase,
        backends,
        registryPath: join(dir, 'registry.json'),
        idleTimeoutMs: 60_000,
      })
    }

    const readEvents = () => readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)

    // 1. Same-model concurrent probes dedupe to 1 spawn, switch model via set_config_option, and call session/delete
    const pool = makePool()
    try {
      const [r1, r2] = await Promise.all([
        pool.probeBackendModelOptions('lingee-cli', 'Qwen3.8-Max', dir),
        pool.probeBackendModelOptions('lingee-cli', 'Qwen3.8-Max', dir),
      ])
      expect(r1.effortKnownForModel).toBe(true)
      expect(r2.effortKnownForModel).toBe(true)
      expect(r1.effort !== 'not-offered' && r1.effort?.options.map(o => o.value)).toEqual(['default', 'low', 'medium', 'xhigh'])

      const evs1 = readEvents()
      const spawns1 = evs1.filter(e => e.event === 'spawn')
      expect(spawns1).toHaveLength(1)
      expect(evs1.some(e => e.event === 'set_config' && e.configId === 'model' && e.value === 'Qwen3.8-Max')).toBe(true)
      expect(evs1.some(e => e.event === 'session_delete')).toBe(true)

      // 2. 5 concurrent distinct unknown prefixes -> max concurrent processes MUST be 1 (strictly serialized, coalescing stale middle prefixes!)
      writeFileSync(logPath, '')
      await Promise.all(
        ['G', 'GL', 'GLM', 'GLM-5', 'GLM-5.4'].map(prefix => pool.probeBackendModelOptions('lingee-cli', prefix, dir)),
      )
      const evs2 = readEvents()
      const spawns2 = evs2.filter(e => e.event === 'spawn')
      const maxConcurrent = Math.max(0, ...spawns2.map(e => Number(e.concurrent ?? 0)))
      expect(maxConcurrent).toBe(1)
      // Coalescing guarantees we never spawn all 5 prefixes concurrently or wastefully
      expect(spawns2.length).toBeLessThanOrEqual(2)

      // 3. Negative cache: unknown model 'NO_SUCH_MODEL' fails -> retrying within 60s spawns 0 new processes!
      writeFileSync(logPath, '')
      const miss1 = await pool.probeBackendModelOptions('lingee-cli', 'NO_SUCH_MODEL', dir)
      expect(miss1.effortKnownForModel).toBe(false)
      const spawnsAfterFirstMiss = readEvents().filter(e => e.event === 'spawn').length
      expect(spawnsAfterFirstMiss).toBe(1)

      const miss2 = await pool.probeBackendModelOptions('lingee-cli', 'NO_SUCH_MODEL', dir)
      expect(miss2.effortKnownForModel).toBe(false)
      expect(readEvents().filter(e => e.event === 'spawn').length).toBe(1)
    } finally {
      await pool.disposeAll()
    }

    // 4. Medium 1 (env fingerprint isolation): Pool #2 with SAME LINGEE_HOME hits disk cache; Pool #3 with DIFFERENT LINGEE_HOME misses!
    const poolSameEnv = makePool({ LINGEE_HOME: '/env-biz' })
    try {
      await poolSameEnv.probeBackendModelOptions('lingee-cli', 'Qwen3.8-Max', dir)
      expect(poolSameEnv.backendOptions('lingee-cli', 'Qwen3.8-Max').effortKnownForModel).toBe(true)
    } finally {
      await poolSameEnv.disposeAll()
    }

    const poolSameEnvReloaded = makePool({ LINGEE_HOME: '/env-biz' })
    try {
      expect(poolSameEnvReloaded.backendOptions('lingee-cli', 'Qwen3.8-Max').effortKnownForModel).toBe(true)
    } finally {
      await poolSameEnvReloaded.disposeAll()
    }

    const poolOtherEnv = makePool({ LINGEE_HOME: '/env-prod' })
    try {
      // Different LINGEE_HOME -> fingerprint mismatch -> stale cache from /env-biz MUST NOT be returned!
      const opts = poolOtherEnv.backendOptions('lingee-cli', 'Qwen3.8-Max')
      expect(opts.effortKnownForModel).toBe(false)
      expect(opts.effort).toBeUndefined()
    } finally {
      await poolOtherEnv.disposeAll()
    }
  })

  it('Medium 2: TurnLog retains 200 full direct turns (400 paired user-post + turn entries) and never splits a user-post from its paired turn on trim', () => {
    const dir = makeTempDir('d136-turnlog-trim-')
    const log = new TurnLog(dir)
    const chatId = 'chat-direct-trim'

    // Write 200 direct turns = 400 lines (200 user-post + 200 turn)
    for (let i = 1; i <= 200; i += 1) {
      const postSeq = log.append(chatId, { kind: 'user-post', at: i * 1000, message: `问题 ${i}` })!
      log.append(chatId, {
        kind: 'turn',
        startedAt: i * 1000,
        at: i * 1000 + 500,
        message: '',
        output: `回答 ${i}`,
        stopReason: 'completed',
        freshSession: false,
        userPostSeq: postSeq,
      })
    }
    const entries200 = log.read(chatId)
    expect(entries200).toHaveLength(400)
    expect(entries200.filter(e => e.kind === 'turn')).toHaveLength(200)
    expect(entries200.filter(e => e.kind === 'user-post')).toHaveLength(200)

    // Write 210 more direct turns (total 410 logical turns > 400 -> triggers trim!)
    for (let i = 201; i <= 410; i += 1) {
      const postSeq = log.append(chatId, { kind: 'user-post', at: i * 1000, message: `问题 ${i}` })!
      log.append(chatId, {
        kind: 'turn',
        startedAt: i * 1000,
        at: i * 1000 + 500,
        message: '',
        output: `回答 ${i}`,
        stopReason: 'completed',
        freshSession: false,
        userPostSeq: postSeq,
      })
    }
    const afterTrim = log.read(chatId)
    const keptTurns = afterTrim.filter((e): e is Extract<typeof e, { kind: 'turn' }> => e.kind === 'turn')
    const keptPostSeqs = new Set(afterTrim.filter(e => e.kind === 'user-post').map(e => e.seq))
    // Retains at least 200 complete direct turns, and EVERY kept turn's paired userPostSeq is present!
    expect(keptTurns.length).toBeGreaterThanOrEqual(200)
    for (const turn of keptTurns) {
      expect(keptPostSeqs.has(turn.userPostSeq!)).toBe(true)
    }
  })

  it('Weak-test guard (d-optimistic-sticky): MutationObserver proves pending optimistic bubble and persisted user-post NEVER coexist in the DOM on ANY commit (zero-frame double bubble)', async () => {
    const now = Date.now()
    const chat: PanelChat = {
      chatId: 'chat-sync-reconcile',
      cwd: '/tmp/ws',
      backend: 'lingee-cli',
      backendDisplay: '灵基 CLI',
      active: true,
      direct: true,
      botId: 'bot-1',
      label: 'harness配置',
      lastActive: now,
      turnCount: 1,
    }
    const legacyTurn = {
      seq: 1,
      kind: 'turn' as const,
      startedAt: now - 10_000,
      at: now - 9_000,
      message: '上一轮问题',
      output: '上一轮回答',
      messageMore: false,
      outputMore: false,
      stopReason: 'completed',
      freshSession: false,
    }
    let snap: DetailSnapshot = { status: 'ready', chat, entries: [legacyTurn], total: 1, fetchedAt: now }
    const listeners = new Set<() => void>()
    const source: DetailSource = {
      getSnapshot: () => snap,
      subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ seq: 1, kind: 'turn', message: '上一轮问题', output: '上一轮回答' }),
    }
    const emit = (next: DetailSnapshot) => {
      snap = next
      for (const fn of listeners) fn()
    }

    const { container } = render(
      <ChatDetailBody
        chatId={chat.chatId}
        source={source}
        allowStandaloneDirect
        tabVisible
        sendMessage={async () => ({ direct: true })}
        t={t}
      />,
    )

    let sawSimultaneousDoubleBubble = false
    const observer = new MutationObserver(() => {
      const hasPending = container.querySelector('[data-user-post-pending]') !== null
      const hasPersisted2 = container.querySelector('[data-user-post-seq="2"]') !== null
      if (hasPending && hasPersisted2) {
        sawSimultaneousDoubleBubble = true
      }
    })
    observer.observe(container, { childList: true, subtree: true, attributes: true })

    try {
      const textarea = container.querySelector('[data-composer-input]') as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: '零帧双显验证消息' } })
      fireEvent.click(container.querySelector('[data-composer-submit]')!)
      await waitFor(() => {
        expect(container.querySelector('[data-user-post-pending]')).not.toBeNull()
      })

      // Emit persisted user-post seq 2 synchronously; if render-time reconciliation were removed,
      // the first DOM commit would contain BOTH pending and seq=2 before useEffect cleans up!
      emit({
        status: 'ready',
        chat: { ...chat, inFlight: { startedAt: now + 20 } },
        entries: [
          { kind: 'running', message: '零帧双显验证消息', startedAt: now + 20, userPostSeq: 2 },
          legacyTurn,
          { seq: 2, kind: 'user-post', at: now + 15, message: '零帧双显验证消息', messageMore: false },
        ],
        total: 2,
        fetchedAt: now + 25,
      })

      await waitFor(() => {
        expect(container.querySelector('[data-user-post-seq="2"]')).not.toBeNull()
        expect(container.querySelector('[data-user-post-pending]')).toBeNull()
      })
      expect(sawSimultaneousDoubleBubble).toBe(false)
    } finally {
      observer.disconnect()
    }
  })
})
