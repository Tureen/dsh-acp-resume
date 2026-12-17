// @vitest-environment jsdom
/**
 * D146 · CLI vs background service version mismatch (`service-version-mismatch`):
 *
 * Mutations:
 *  1. Real Lingee wire message (screenshot verbatim fixture) -> classifies as `service-version-mismatch`,
 *     extracts CLI & service versions (`0.2.7` / `0.2.7-rc.1`), formatted UI copy (zh & en) contains
 *     `lingee-cli service restart` and both versions, and NEVER wraps as "cloud not enabled / lingee-cli login"
 *     even when starting a Lingee `--runtime cloud` Bot.
 *  2. Readiness probe (`session/new` returns same error) -> `reason: 'service-version-mismatch'`,
 *     `isBackendSelectableInPicker === false`, picker item disabled (gray) with title containing
 *     `lingee-cli service restart` + both versions + inline Recheck button; `BackendStatusSource` accepts DTO.
 *  3. Logged-in + matching version -> `readiness: 'ready'` unaffected (captures `configOptions`, deletes temp session).
 *  4. Error containing `running service version differs` (even alongside `-32000` / auth wording) -> NEVER classified
 *     as `login-required` in `classifyStartErrorDetails`, `mapStartError`, or `verifyBackend`.
 *  5. Disk cache: `service-version-mismatch` + versions persist to `backend-readiness-cache.json`, stay cached
 *     within TTL (`onlyStale` = 0 extra probes), survive restart, and flip to `ready` on Recheck (even when
 *     `hasCachedChoices() === true`).
 *  6. Non-Lingee backend (e.g. custom / kiro ACP) returning the same error -> classified identically as
 *     `service-version-mismatch` (message-based, never gated by backend name).
 *
 * @module dsh-acp-resume/tests/d146-service-version-mismatch.spec
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ReactNode } from 'react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RequestError } from '@agentclientprotocol/sdk'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  Button: ({ children, onClick, disabled, title, ...rest }: any) => createElement('button', { type: 'button', onClick, disabled, title, ...rest }, children),
  IconCheckOutlineRegular: () => createElement('span', null, '✓'),
  IconChevronDownOutlineRegular: () => createElement('span', null, '▾'),
  IconChevronRightOutlineRegular: () => createElement('span', null, '▸'),
  IconCloseOutlineRegular: () => createElement('span', null, '×'),
  IconCopyOutlineRegular: () => createElement('span', null, '⧉'),
  IconEditOutlineRegular: () => createElement('span', null, '✎'),
  IconErrorFilled: () => createElement('span', null, '!'),
  IconFolderOutlineRegular: () => createElement('span', null, '📁'),
  IconMoreOutlineRegular: () => createElement('span', null, '⋯'),
  IconPlusOutlineRegular: () => createElement('span', null, '+'),
  IconRefreshOutlineRegular: () => createElement('span', null, '↻'),
  IconTrashOutlineRegular: () => createElement('span', null, '🗑'),
  IconWarningFilled: () => createElement('span', null, '⚠'),
  Input: (props: any) => createElement('input', props),
  Menu: ({ open, anchor, children }: any) => createElement('div', null, anchor, open ? createElement('div', { role: 'menu' }, children) : null),
  MenuItemButton: ({ children, disabled, disabledReason, onSelect, current: _current, ...rest }: any) => createElement(
    'button',
    {
      type: 'button',
      role: 'menuitem',
      disabled: disabled === true,
      title: disabled ? disabledReason : undefined,
      'aria-description': disabled ? disabledReason : undefined,
      onClick: () => { if (!disabled) onSelect() },
      ...rest,
    },
    children,
  ),
  Modal: ({ open, title, children, footer }: any) => open ? createElement('div', { role: 'dialog', 'aria-label': title }, children, footer) : null,
  StateDot: ({ state }: any) => createElement('span', { 'data-dot': state }),
  Tag: ({ children }: any) => createElement('span', null, children),
  Textarea: (props: any) => createElement('textarea', props),
  ToastProvider: ({ children }: any) => createElement('div', null, children),
  useToast: () => ({ show: () => {} }),
}))

import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import { isBackendSelectableInPicker, type BackendStatus, type BackendStatusSnapshot } from '../src/backend-status.ts'
import { verifyBackend } from '../src/backend-verification.ts'
import { AcpConnectionError } from '../src/connection.ts'
import { mapStartError } from '../src/panel.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { classifyStartErrorDetails, StartBotDiagnosticError } from '../src/start-error.ts'
import { BackendStatusSource } from '../src/client/backend-status-source.ts'
import { PanelRemoteError } from '../src/client/chats-source.ts'
import type { BackendStatusSourceFace, BackendStatusView } from '../src/client/face.ts'
import { en, zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { formatWorkbenchActionError } from '../src/client/workbench-error-format.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { nodeSpawn } from './helpers/node-spawn.ts'

// Real Lingee wire error captured from colleague's screenshot (D146)
const LINGEE_SERVICE_MISMATCH_REAL =
  'The running service version differs from this CLI: CLI version "0.2.7", running service version "0.2.7-rc.1". Both must match. Run `lingee-cli service restart` and try again.'

const MOCK_SERVER = resolve(process.cwd(), 'tests/mock-acp-server.ts')
const MOCK_ARGS = [MOCK_SERVER]

const LINGEE_CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model level',
    category: 'model',
    type: 'select',
    currentValue: 'GLM-5.4',
    options: [
      { value: 'GLM-5.4', name: 'GLM-5.4' },
      { value: 'expert', name: 'Expert' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thought level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  },
]

const makeTranslator = (dict: Record<PanelCopyKey, string>): PanelTranslate =>
  (key: PanelCopyKey, params?: Record<string, string | number>) => {
    let out = dict[key]
    if (params !== undefined) {
      for (const [k, v] of Object.entries(params)) {
        out = out.replaceAll(`{${k}}`, String(v))
      }
    }
    return out
  }

const tZh = makeTranslator(zh)
const tEn = makeTranslator(en)

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix = 'dsh-d146-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeMockSpec(name: string, env: Record<string, string>): BackendSpec {
  return {
    name,
    protocol: 'acp',
    specBase: {
      command: process.execPath,
      args: MOCK_ARGS,
      env: { ...process.env, ...env },
      permission: 'reject',
      spawn: nodeSpawn,
    },
  }
}

function makeCandidate(overrides: Partial<BackendCandidate> = {}): BackendCandidate {
  return {
    id: 'lingee-biz',
    label: '灵基 CLI (lingee-biz)',
    configuredLabel: '灵基 CLI (lingee-biz)',
    command: 'lingee-cli',
    args: ['acp'],
    env: { LINGEE_HOME: '/Users/alice/.lingee-biz' },
    kind: undefined,
    configured: true,
    effortKind: 'lingee',
    ...overrides,
  }
}

function makeStatusSource(snapshot: BackendStatusSnapshot, check = vi.fn(async () => {})): BackendStatusSourceFace {
  const view: BackendStatusView = { status: 'ready', data: snapshot, checking: false }
  return {
    getSnapshot: () => view,
    subscribe: () => () => {},
    check,
    refreshIfStale: vi.fn(async () => {}),
  }
}

afterEach(async () => {
  cleanup()
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D146 · CLI vs background service version mismatch', () => {
  it('mutation ①: real wire message (including Lingee cloud startBotChat) classifies as service-version-mismatch with both versions & service restart copy (zh/en), never cloud/login copy', async () => {
    // 1a. Pure classifier on real AcpConnectionError + RequestError shape
    const cause = new RequestError(-32603, LINGEE_SERVICE_MISMATCH_REAL)
    const connErr = new AcpConnectionError('Subagent failure (stage: new-session; category: protocol)', {
      stage: 'new-session',
      category: 'protocol',
      jsonRpcCode: -32603,
      cause,
    })
    const classified = classifyStartErrorDetails(connErr, 'new-session')
    expect(classified.reason).toBe('service-version-mismatch')
    expect((classified as Record<string, unknown>).cliVersion).toBe('0.2.7')
    expect((classified as Record<string, unknown>).serviceVersion).toBe('0.2.7-rc.1')

    // 1b. Even if wrapped inside StartBotDiagnosticError('cloud-session-failed'), still classifies as service-version-mismatch!
    const wrappedCloud = new StartBotDiagnosticError({
      reason: 'cloud-session-failed',
      variant: 'cloud',
      backend: 'lingee-biz',
      originalDetail: LINGEE_SERVICE_MISMATCH_REAL,
      cause: connErr,
    })
    const classifiedWrapped = classifyStartErrorDetails(wrappedCloud, 'new-session')
    expect(classifiedWrapped.reason).toBe('service-version-mismatch')
    expect((classifiedWrapped as Record<string, unknown>).cliVersion).toBe('0.2.7')
    expect((classifiedWrapped as Record<string, unknown>).serviceVersion).toBe('0.2.7-rc.1')

    // 1c. End-to-end Lingee `--runtime cloud` startBotChat through real AcpSessionPool + mock server
    const dir = makeTempDir('d146-cloud-start-')
    const scriptPath = join(dir, 'lingee-cli.js')
    writeFileSync(scriptPath, `
const rl = require('node:readline').createInterface({ input: process.stdin });
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {} } }, agentInfo: { name: 'lingee-cli', version: '0.2.7' } } });
    return;
  }
  if (m.method === 'session/new') {
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: ${JSON.stringify(LINGEE_SERVICE_MISMATCH_REAL)} } });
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

    const bot = pool.createBot({ name: 'Lingee-biz-cloud', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
    let caught: unknown
    try {
      await pool.startBotChat(bot.id)
    } catch (e) {
      caught = e
    }
    const mapped = mapStartError(caught)
    expect(mapped.code).toBe('acp-resume/start-failed')
    expect(mapped.details).toMatchObject({
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })

    // zh & en formatted UI copy
    const zhDisplay = formatWorkbenchActionError({ code: mapped.code, message: mapped.message, details: mapped.details }, tZh)
    expect(zhDisplay.summary).toContain('lingee-cli service restart')
    expect(zhDisplay.summary).toContain('0.2.7')
    expect(zhDisplay.summary).toContain('0.2.7-rc.1')
    expect(zhDisplay.summary).not.toContain('未开通云端')
    expect(zhDisplay.summary).not.toContain('lingee-cli login')

    const enDisplay = formatWorkbenchActionError({ code: mapped.code, message: mapped.message, details: mapped.details }, tEn)
    expect(enDisplay.summary).toContain('lingee-cli service restart')
    expect(enDisplay.summary).toContain('0.2.7')
    expect(enDisplay.summary).toContain('0.2.7-rc.1')
    expect(enDisplay.summary).not.toContain('lingee-cli login')

    // CreateBotModal renders the exact banner
    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      defaultBackend: 'lingee-biz',
      t: tZh,
      onClose: () => {},
      onCreate: async () => { throw new PanelRemoteError(mapped.code, mapped.message, mapped.details) },
    }))
    fireEvent.change(container.querySelector('input[data-modal-autofocus]')!, { target: { value: 'Lingee-biz-cloud' } })
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
    const summaryText = container.querySelector('[data-workbench-error-summary]')?.textContent ?? ''
    expect(summaryText).toContain('lingee-cli service restart')
    expect(summaryText).toContain('0.2.7')
    expect(summaryText).toContain('0.2.7-rc.1')
    expect(summaryText).not.toContain('lingee-cli login')
  }, 15_000)

  it('mutation ②: readiness probe session/new mismatch -> reason service-version-mismatch, picker disabled (gray) with service restart title & inline Recheck', async () => {
    const mismatchSpec = makeMockSpec('lingee-biz', {
      MOCK_SERVICE_VERSION_MISMATCH: LINGEE_SERVICE_MISMATCH_REAL,
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
    })

    const v = await verifyBackend(mismatchSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v).toEqual({
      status: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })

    const svc = new BackendReadinessService({
      candidates: [makeCandidate()],
      host: {
        resolveExecutable: async () => '/usr/local/bin/lingee-cli',
        spawn: (() => { throw new Error('version spawn mocked out') }) as any,
      },
      verify: async (_c, _exe, signal, opts) => verifyBackend(mismatchSpec, signal, undefined, { probeCatalog: opts?.probeCatalog === true }),
    })
    const snap = await svc.check()
    const row = snap.backends[0]!
    expect(row).toMatchObject({
      id: 'lingee-biz',
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })
    expect(isBackendSelectableInPicker(row)).toBe(false)
    svc.dispose()

    // Picker UI renders disabled item with title containing service restart + versions + inline Recheck
    const checkSpy = vi.fn(async () => {})
    const source = makeStatusSource({
      backends: [row],
      defaultBackend: 'lingee-biz',
      checking: false,
      dispatchEnabled: false,
    }, checkSpy)
    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      backendStatus: source,
      t: tZh,
      onClose: () => {},
      onCreate: async () => {},
    }))
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    const menuItem = screen.getByRole('menuitem', { name: /^灵基 CLI \(lingee-biz\)/ }) as HTMLButtonElement
    expect(menuItem.disabled).toBe(true)
    const titleText = menuItem.getAttribute('title') ?? menuItem.getAttribute('aria-description') ?? ''
    expect(titleText).toContain('lingee-cli service restart')
    expect(titleText).toContain('0.2.7')
    expect(titleText).toContain('0.2.7-rc.1')

    const retryBtn = container.querySelector('[data-backend-retry-btn="lingee-biz"]') as HTMLButtonElement | null
    expect(retryBtn).not.toBeNull()
    fireEvent.click(retryBtn!)
    expect(checkSpy).toHaveBeenCalledTimes(1)

    // BackendStatusSource validates cliVersion / serviceVersion without dropping the snapshot
    const rpcSrc = new BackendStatusSource({
      call: async () => ({ ok: true, value: { backends: [row], defaultBackend: 'lingee-biz', checking: false, dispatchEnabled: false } }),
    }, 60_000, 60_000)
    const unsub = rpcSrc.subscribe(() => {})
    await new Promise(r => setTimeout(r, 15))
    expect(rpcSrc.getSnapshot().status).toBe('ready')
    expect((rpcSrc.getSnapshot().data?.backends[0] as Record<string, unknown> | undefined)?.cliVersion).toBe('0.2.7')
    expect((rpcSrc.getSnapshot().data?.backends[0] as Record<string, unknown> | undefined)?.serviceVersion).toBe('0.2.7-rc.1')
    unsub()
    rpcSrc.dispose()
  }, 15_000)

  it('mutation ③: logged-in + matching version stays ready and captures configOptions cleanly', async () => {
    const dir = makeTempDir('d146-ready-')
    const deleteLog = join(dir, 'delete.log')
    const okSpec = makeMockSpec('lingee-biz', {
      MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
      MOCK_DELETE_FILE: deleteLog,
    })
    const v = await verifyBackend(okSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v.status).toBe('ready')
    if (v.status === 'ready') {
      expect(v.choices?.model?.options.map(o => o.value)).toEqual(['GLM-5.4', 'expert'])
    }
    expect(readFileSync(deleteLog, 'utf8').trim().split('\n').filter(Boolean)).toHaveLength(1)
  }, 15_000)

  it('mutation ④: message containing "running service version differs" is NEVER classified as login-required (even with -32000 or auth wording)', async () => {
    const trickyText = 'The running service version differs from this CLI: CLI version "0.2.7", running service version "0.2.7-rc.1". Sign in not required (-32000)'
    const trickyCause = new RequestError(-32000, trickyText)
    const trickyErr = new AcpConnectionError('Subagent failure (stage: new-session; category: protocol)', {
      stage: 'new-session',
      category: 'protocol',
      jsonRpcCode: -32000,
      cause: trickyCause,
    })

    const classified = classifyStartErrorDetails(trickyErr, 'new-session')
    expect(classified.reason).toBe('service-version-mismatch')
    expect(classified.reason).not.toBe('login-required')

    const mapped = mapStartError(trickyErr)
    expect(mapped.code).not.toBe('acp-resume/login-required')
    expect((mapped.details as Record<string, unknown>).reason).toBe('service-version-mismatch')

    const trickySpec = makeMockSpec('lingee-tricky', {
      MOCK_SERVICE_VERSION_MISMATCH: trickyText,
    })
    const v = await verifyBackend(trickySpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v.status).toBe('service-version-mismatch')
    expect(v.status).not.toBe('login-required')
  }, 15_000)

  it('mutation ⑤: disk cache persists service-version-mismatch within TTL without re-probing, and Recheck (even with cached choices) flips to ready', async () => {
    const dir = makeTempDir('d146-cache-')
    const cachePath = join(dir, 'backend-readiness-cache.json')
    const stateFile = join(dir, 'service-state.txt')
    writeFileSync(stateFile, 'mismatch', 'utf8')

    const candidate = makeCandidate()
    let verifyCalls = 0
    const probeCatalogFlags: boolean[] = []

    const makeService = (hasCachedChoices = false) => new BackendReadinessService({
      candidates: [candidate],
      cachePath,
      hasCachedChoices: () => hasCachedChoices,
      host: {
        resolveExecutable: async () => '/usr/local/bin/lingee-cli',
        spawn: (() => { throw new Error('version spawn mocked out') }) as any,
      },
      verify: async (_c, _exe, signal, opts) => {
        verifyCalls += 1
        probeCatalogFlags.push(opts?.probeCatalog === true)
        const isMismatch = readFileSync(stateFile, 'utf8').trim() === 'mismatch'
        const spec = makeMockSpec('lingee-biz', {
          ...(isMismatch ? { MOCK_SERVICE_VERSION_MISMATCH: LINGEE_SERVICE_MISMATCH_REAL } : {}),
          MOCK_CONFIG_OPTIONS: JSON.stringify(LINGEE_CONFIG_OPTIONS),
        })
        return verifyBackend(spec, signal, undefined, { probeCatalog: opts?.probeCatalog === true })
      },
    })

    const t0 = 5_000_000
    const svc = makeService(false)
    const s1 = await svc.check({ now: t0 })
    expect(verifyCalls).toBe(1)
    expect(s1.backends[0]).toMatchObject({
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })

    // Persisted to disk cache with versions
    const persisted = JSON.parse(readFileSync(cachePath, 'utf8'))
    expect(persisted.entries['lingee-biz']).toMatchObject({
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })

    // User runs `lingee-cli service restart`
    writeFileSync(stateFile, 'matched', 'utf8')

    // Within TTL without Recheck: onlyStale does NOT re-probe (0 extra probes)
    const sWithinTtl = await svc.check({ onlyStale: true, now: t0 + 60_000 })
    expect(verifyCalls).toBe(1)
    expect(sWithinTtl.backends[0]?.reason).toBe('service-version-mismatch')

    // Fresh boot restores cached service-version-mismatch + versions immediately
    const svcBoot = makeService(true)
    expect(svcBoot.snapshot().backends[0]).toMatchObject({
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
    })
    // Even with hasCachedChoices() === true, a plain check() on a prior service-version-mismatch row MUST pass probeCatalog: true!
    const sBootRecheck = await svcBoot.check({ now: t0 + 61_000 })
    expect(probeCatalogFlags.at(-1)).toBe(true)
    expect(sBootRecheck.backends[0]?.readiness).toBe('ready')
    expect(sBootRecheck.backends[0]?.reason).toBeUndefined()
    svcBoot.dispose()

    // Explicit Recheck (`refreshCatalog: true`) on original service flips to ready
    const sRecheck = await svc.check({ refreshCatalog: true, now: t0 + 62_000 })
    expect(sRecheck.backends[0]?.readiness).toBe('ready')
    expect(sRecheck.backends[0]?.reason).toBeUndefined()
    svc.dispose()
  }, 15_000)

  it('mutation ⑥: non-Lingee backend (e.g. custom / kiro ACP) returning the same error classifies identically as service-version-mismatch', async () => {
    const customSpec = makeMockSpec('my-custom-acp', {
      MOCK_SERVICE_VERSION_MISMATCH: 'The running service version differs from this CLI: CLI version "3.12.0", running service version "3.11.0". Both must match.',
    })
    const v = await verifyBackend(customSpec, new AbortController().signal, undefined, { probeCatalog: true })
    expect(v).toEqual({
      status: 'service-version-mismatch',
      cliVersion: '3.12.0',
      serviceVersion: '3.11.0',
    })

    const svc = new BackendReadinessService({
      candidates: [makeCandidate({
        id: 'kiro-custom',
        label: 'My Custom ACP',
        configuredLabel: 'My Custom ACP',
        command: '/usr/local/bin/my-custom-acp',
        args: ['acp'],
        env: {},
        kind: undefined,
      })],
      host: {
        resolveExecutable: async () => '/usr/local/bin/my-custom-acp',
        spawn: (() => { throw new Error('version spawn mocked out') }) as any,
      },
      verify: async (_c, _exe, signal, opts) => verifyBackend(customSpec, signal, undefined, { probeCatalog: opts?.probeCatalog === true }),
    })
    const snap = await svc.check()
    expect(snap.backends[0]).toMatchObject({
      id: 'kiro-custom',
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '3.12.0',
      serviceVersion: '3.11.0',
    })
    expect(isBackendSelectableInPicker(snap.backends[0]!)).toBe(false)
    svc.dispose()
  }, 15_000)
})
