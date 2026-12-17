// @vitest-environment jsdom
/**
 * D146 Follow-up · Per-LINGEE_HOME copyable restart command & explicit one-click "重启服务" action:
 *
 * Mutations:
 *  1. Backend with `env.LINGEE_HOME` -> picker title & error banner show full runnable
 *     `LINGEE_HOME=<path> lingee-cli service restart` (NOT redacted to `/~/`), with `<code>` block
 *     and Copy button whose clipboard payload is exact runnable command.
 *  2. Backend without `LINGEE_HOME` -> shows plain `lingee-cli service restart` without env prefix.
 *  3. Clicking「重启服务」opens confirmation modal naming `<LINGEE_HOME>` & task-interruption warning ->
 *     confirming calls host `restartService(backendId)` -> spawns `[lingee-cli, 'service', 'restart']`
 *     with exact `env.LINGEE_HOME` (captured argv + env) -> automatically re-probes to `ready`.
 *  4. Cancelling confirmation modal -> ZERO spawn / ZERO RPC call.
 *  5. Non-Lingee backend with `service-version-mismatch` -> NO「重启服务」button in UI, and host
 *     `restartService` rejects by `presetId !== 'lingee-cli'`.
 *  6. Other reasons (`needs-login`, `handshake-failed`, `ready`, `probe-timeout`) on Lingee ->
 *     NO「重启服务」button in UI.
 *  7. Restart timeout or non-zero exit failure -> error banner shows failure reason, backend status
 *     remains `service-version-mismatch` unchanged.
 *
 * @module dsh-acp-resume/tests/d146-service-restart.spec
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  Button: ({ children, onClick, disabled, title, variant, ...rest }: any) => createElement('button', { type: 'button', onClick, disabled, title, 'data-variant': variant, ...rest }, children),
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
  Modal: ({ open, title, description, children, footer, closeLabel: _closeLabel, ...rest }: any) => open
    ? createElement(
        'div',
        { role: 'dialog', 'aria-label': title, ...rest },
        title ? createElement('h2', null, title) : null,
        description ? createElement('p', { 'data-modal-description': '' }, description) : null,
        children,
        footer,
      )
    : null,
  StateDot: ({ state }: any) => createElement('span', { 'data-dot': state }),
  Tag: ({ children }: any) => createElement('span', null, children),
  Textarea: (props: any) => createElement('textarea', props),
  ToastProvider: ({ children }: any) => createElement('div', null, children),
  useToast: () => ({ show: () => {} }),
}))

import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import type { BackendStatus, BackendStatusSnapshot } from '../src/backend-status.ts'
import { verifyBackend } from '../src/backend-verification.ts'
import { mapStartError } from '../src/panel.ts'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { BackendStatusSource } from '../src/client/backend-status-source.ts'
import { PanelRemoteError } from '../src/client/chats-source.ts'
import type { BackendStatusSourceFace, BackendStatusView } from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { formatWorkbenchActionError } from '../src/client/workbench-error-format.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { nodeSpawn } from './helpers/node-spawn.ts'

const req = createRequire(import.meta.url)
const { spawnSubprocess } = (await import(req.resolve('@deepseek-ai/dsh-subprocess-local/src/spawn.ts'))) as {
  spawnSubprocess: (spec: SubprocessSpawnSpec) => SubprocessHandle
}

const LINGEE_MISMATCH_WIRE =
  'The running service version differs from this CLI: CLI version "0.2.7", running service version "0.2.7-rc.1". Both must match.'

const BIZ_HOME = '/Users/kingdee/.lingee-biz'

const tZh: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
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

function makeTempDir(prefix = 'dsh-d146-restart-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeStatusSource(
  snapshot: BackendStatusSnapshot,
  handlers: {
    readonly check?: () => Promise<void>
    readonly restartService?: (backendId: string) => Promise<void>
  } = {},
): BackendStatusSourceFace {
  const view: BackendStatusView = { status: 'ready', data: snapshot, checking: false }
  return {
    getSnapshot: () => view,
    subscribe: () => () => {},
    check: handlers.check ?? vi.fn(async () => {}),
    refreshIfStale: vi.fn(async () => {}),
    ...(handlers.restartService === undefined ? {} : { restartService: handlers.restartService }),
  }
}

function writeFakeLingeeCli(
  dir: string,
  opts: {
    readonly stateFile: string
    readonly captureFile: string
    readonly restartBehavior?: 'ok' | 'fail-exit1' | 'hang'
  },
): string {
  const scriptPath = join(dir, 'lingee-cli')
  const source = `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const stateFile = ${JSON.stringify(opts.stateFile)};
const captureFile = ${JSON.stringify(opts.captureFile)};
const restartBehavior = ${JSON.stringify(opts.restartBehavior ?? 'ok')};

if (process.argv.includes('--version')) {
  process.stdout.write('lingee-cli 0.2.7\\n');
  process.exit(0);
}
if (process.argv[2] === 'service' && process.argv[3] === 'restart') {
  fs.writeFileSync(captureFile, JSON.stringify({
    argv: process.argv.slice(2),
    LINGEE_HOME: process.env.LINGEE_HOME ?? null,
  }), 'utf8');
  if (restartBehavior === 'hang') {
    setInterval(() => {}, 10_000);
    return;
  }
  if (restartBehavior === 'fail-exit1') {
    process.stderr.write('failed to bind background service socket\\n');
    process.exit(1);
  }
  fs.writeFileSync(stateFile, 'restarted', 'utf8');
  process.stdout.write('Background service restarted: http://127.0.0.1:61822\\n');
  process.exit(0);
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'lingee-cli', title: 'Lingee CLI', version: '0.2.7' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {} } },
      },
    });
    return;
  }
  if (m.method === 'session/new') {
    const state = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8').trim() : 'mismatch';
    if (state !== 'restarted') {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: ${JSON.stringify(LINGEE_MISMATCH_WIRE)} } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        sessionId: 'sess-ok-1',
        configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'GLM-5.4', options: [{ value: 'GLM-5.4', name: 'GLM-5.4' }] }],
      },
    });
    return;
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
`
  writeFileSync(scriptPath, source, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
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

describe('D146 Follow-up · Per-LINGEE_HOME copyable command & one-click service restart', () => {
  it('mutation ① & ②: with LINGEE_HOME includes full runnable env command + copyable code block; without LINGEE_HOME omits env prefix', async () => {
    const dir = makeTempDir('d146-home-copy-')
    const stateFile = join(dir, 'state.txt')
    const captureFile = join(dir, 'capture.json')
    writeFileSync(stateFile, 'mismatch', 'utf8')
    const cliPath = writeFakeLingeeCli(dir, { stateFile, captureFile })

    const makePool = (env: Record<string, string>) => {
      const spec: BackendSpec = {
        name: 'lingee-biz',
        protocol: 'acp',
        rawArgs: ['acp'],
        specBase: { command: cliPath, args: ['acp'], env, permission: 'allow', spawn: nodeSpawn },
        variants: [{ id: 'local', label: '本地模式', args: [], default: true }],
      }
      const pool = new AcpSessionPool({
        specBase: spec.specBase,
        backends: new Map([['lingee-biz', spec]]),
        registryPath: join(dir, `reg-${Math.random().toString(36).slice(2)}.json`),
        idleTimeoutMs: 60_000,
      })
      pools.push(pool)
      return pool
    }

    // Mutation ①: With LINGEE_HOME -> full path in summary & copyable command (NEVER redacted to /~/)
    const poolWithHome = makePool({ LINGEE_HOME: BIZ_HOME })
    const botWithHome = poolWithHome.createBot({ name: 'BizBot', purpose: 'p', backend: 'lingee-biz', defaultCwd: dir })
    let errWithHome: unknown
    try { await poolWithHome.startBotChat(botWithHome.id) } catch (e) { errWithHome = e }
    const mappedWithHome = mapStartError(errWithHome)
    expect((mappedWithHome.details as Record<string, unknown>).serviceHome).toBe(BIZ_HOME)
    const displayWithHome = formatWorkbenchActionError({ code: mappedWithHome.code, message: mappedWithHome.message, details: mappedWithHome.details }, tZh)
    const expectedCmd = `LINGEE_HOME=${BIZ_HOME} lingee-cli service restart`
    expect(displayWithHome.summary).toContain(expectedCmd)
    expect(displayWithHome.summary).not.toContain('/~/.lingee-biz')
    expect((displayWithHome as Record<string, unknown>).copyCommand).toBe(expectedCmd)

    // UI renders <code> block + Copy button that copies exact runnable command to clipboard
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      defaultBackend: 'lingee-biz',
      t: tZh,
      onClose: () => {},
      onCreate: async () => { throw new PanelRemoteError(mappedWithHome.code, mappedWithHome.message, mappedWithHome.details) },
    }))
    fireEvent.change(container.querySelector('input[data-modal-autofocus]')!, { target: { value: 'BizBot' } })
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })

    const codeEl = container.querySelector('code[data-workbench-error-command]')
    expect(codeEl?.textContent).toBe(expectedCmd)
    const copyBtn = container.querySelector('[data-workbench-error-copy-btn]') as HTMLButtonElement | null
    expect(copyBtn).not.toBeNull()
    fireEvent.click(copyBtn!)
    expect(writeText).toHaveBeenCalledWith(expectedCmd)
    cleanup()

    // Mutation ②: Without LINGEE_HOME -> plain `lingee-cli service restart` without env prefix
    const poolNoHome = makePool({})
    const botNoHome = poolNoHome.createBot({ name: 'DefaultBot', purpose: 'p', backend: 'lingee-biz', defaultCwd: dir })
    let errNoHome: unknown
    try { await poolNoHome.startBotChat(botNoHome.id) } catch (e) { errNoHome = e }
    const mappedNoHome = mapStartError(errNoHome)
    expect((mappedNoHome.details as Record<string, unknown>).serviceHome).toBeUndefined()
    const displayNoHome = formatWorkbenchActionError({ code: mappedNoHome.code, message: mappedNoHome.message, details: mappedNoHome.details }, tZh)
    expect(displayNoHome.summary).toContain('lingee-cli service restart')
    expect(displayNoHome.summary).not.toContain('LINGEE_HOME=')
    expect((displayNoHome as Record<string, unknown>).copyCommand).toBe('lingee-cli service restart')
  }, 15_000)

  it('mutation ③ & ④: clicking 重启服务 opens confirm modal; cancelling = 0 spawn; confirming spawns lingee-cli service restart with env.LINGEE_HOME and flips backend to ready', async () => {
    const dir = makeTempDir('d146-restart-flow-')
    const stateFile = join(dir, 'state.txt')
    const captureFile = join(dir, 'capture.json')
    writeFileSync(stateFile, 'mismatch', 'utf8')
    const cliPath = writeFakeLingeeCli(dir, { stateFile, captureFile })

    const candidate: BackendCandidate = {
      id: 'lingee-biz',
      label: '灵基 CLI (lingee-biz)',
      configuredLabel: '灵基 CLI (lingee-biz)',
      command: cliPath,
      args: ['acp'],
      env: { LINGEE_HOME: BIZ_HOME },
      kind: 'lingee',
      configured: true,
      effortKind: 'lingee',
    }
    const spec: BackendSpec = {
      name: 'lingee-biz',
      protocol: 'acp',
      specBase: { command: cliPath, args: ['acp'], env: { LINGEE_HOME: BIZ_HOME }, permission: 'reject', spawn: nodeSpawn },
    }
    const svc = new BackendReadinessService({
      candidates: [candidate],
      host: {
        resolveExecutable: async () => cliPath,
        spawn: spawnSubprocess,
      },
      verify: async (_c, _exe, signal, opts) => verifyBackend(spec, signal, undefined, { probeCatalog: opts?.probeCatalog === true }),
    })

    const snap1 = await svc.check()
    const row1 = snap1.backends[0]!
    expect(row1).toMatchObject({
      id: 'lingee-biz',
      readiness: 'unavailable',
      reason: 'service-version-mismatch',
      cliVersion: '0.2.7',
      serviceVersion: '0.2.7-rc.1',
      serviceHome: BIZ_HOME,
      serviceRestartSupported: true,
    })

    const restartSpy = vi.fn(async (backendId: string) => {
      await (svc as unknown as { restartService(id: string): Promise<BackendStatusSnapshot> }).restartService(backendId)
    })

    const source = makeStatusSource(snap1, { restartService: restartSpy })
    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      backendStatus: source,
      t: tZh,
      onClose: () => {},
      onCreate: async () => {},
    }))

    // Open picker -> verify tooltip has LINGEE_HOME + restart button exists
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    const menuItem = screen.getByRole('menuitem', { name: /^灵基 CLI \(lingee-biz\)/ }) as HTMLButtonElement
    expect(menuItem.disabled).toBe(true)
    expect(menuItem.getAttribute('title') ?? '').toContain(`LINGEE_HOME=${BIZ_HOME} lingee-cli service restart`)

    const restartBtn = container.querySelector('[data-backend-restart-service-btn="lingee-biz"]') as HTMLButtonElement | null
    expect(restartBtn).not.toBeNull()

    // Mutation ④: Click 重启服务 -> confirm modal shows HOME path & task warning -> Cancel -> ZERO spawn
    fireEvent.click(restartBtn!)
    const confirmDesc = document.querySelector('[data-modal-description]')?.textContent ?? ''
    expect(confirmDesc).toContain(BIZ_HOME)
    expect(confirmDesc).toContain('中断')
    const cancelBtn = document.querySelector('[data-backend-restart-cancel]') as HTMLButtonElement
    fireEvent.click(cancelBtn)
    expect(restartSpy).toHaveBeenCalledTimes(0)

    // Mutation ③: Click 重启服务 again -> Confirm -> spawns `lingee-cli service restart` with env.LINGEE_HOME -> re-probes ready!
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    fireEvent.click(container.querySelector('[data-backend-restart-service-btn="lingee-biz"]')!)
    fireEvent.click(document.querySelector('[data-backend-restart-confirm]')!)
    await waitFor(() => {
      expect(document.querySelector('[data-backend-restart-confirm]')).toBeNull()
      expect(svc.snapshot().backends[0]?.readiness).toBe('ready')
    }, { timeout: 10_000 })
    expect(restartSpy).toHaveBeenCalledTimes(1)
    expect(restartSpy).toHaveBeenCalledWith('lingee-biz')

    // Verify captured argv + env from the real spawned child process
    const captured = JSON.parse(readFileSync(captureFile, 'utf8'))
    expect(captured).toEqual({
      argv: ['service', 'restart'],
      LINGEE_HOME: BIZ_HOME,
    })

    // Readiness service snapshot is now ready!
    expect(svc.snapshot().backends[0]?.readiness).toBe('ready')
    expect(svc.snapshot().backends[0]?.reason).toBeUndefined()
    svc.dispose()
  }, 15_000)

  it('mutation ⑤ & ⑥: non-Lingee backend (even with service-version-mismatch) & other reasons (needs-login / ready / handshake-failed) show NO 重启服务 button, and host rejects non-Lingee restartService', async () => {
    const customCandidate: BackendCandidate = {
      id: 'custom-acp',
      label: 'My Custom ACP',
      configuredLabel: 'My Custom ACP',
      command: '/usr/local/bin/my-custom-acp',
      args: ['acp'],
      env: {},
      kind: undefined,
      configured: true,
    }
    const svc = new BackendReadinessService({
      candidates: [customCandidate],
      host: {
        resolveExecutable: async () => '/usr/local/bin/my-custom-acp',
        spawn: nodeSpawn,
      },
      verify: async () => ({ status: 'service-version-mismatch', cliVersion: '2.0.0', serviceVersion: '1.9.0' }),
    })
    const snap = await svc.check()
    expect((snap.backends[0] as Record<string, unknown>).serviceRestartSupported).toBeUndefined()
    await expect(
      (svc as unknown as { restartService(id: string): Promise<BackendStatusSnapshot> }).restartService('custom-acp'),
    ).rejects.toThrow(/does not support service restart/i)
    svc.dispose()

    // UI check: custom mismatch + lingee needs-login + lingee handshake-failed + lingee ready -> ZERO restart buttons
    const rows: BackendStatus[] = [
      {
        id: 'custom-acp',
        label: 'My Custom ACP',
        configured: true,
        compatibility: 'custom',
        readiness: 'unavailable',
        reason: 'service-version-mismatch',
        cliVersion: '2.0.0',
        serviceVersion: '1.9.0',
      },
      {
        id: 'lingee-login',
        label: '灵基 CLI (lingee-login)',
        configured: true,
        compatibility: 'supported',
        readiness: 'needs-login',
        reason: 'login-required',
        loginCommand: 'lingee-cli login',
      },
      {
        id: 'lingee-hs',
        label: '灵基 CLI (lingee-hs)',
        configured: true,
        compatibility: 'supported',
        readiness: 'unavailable',
        reason: 'handshake-failed',
      },
      {
        id: 'lingee-ok',
        label: '灵基 CLI (lingee-ok)',
        configured: true,
        compatibility: 'supported',
        readiness: 'ready',
      },
    ]
    const source = makeStatusSource(
      { backends: rows, defaultBackend: 'lingee-ok', checking: false, dispatchEnabled: true },
      { restartService: vi.fn(async () => {}) },
    )
    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      backendStatus: source,
      t: tZh,
      onClose: () => {},
      onCreate: async () => {},
    }))
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    expect(container.querySelectorAll('[data-backend-restart-service-btn]')).toHaveLength(0)
  })

  it('mutation ⑦: restart failure / timeout keeps backend status as service-version-mismatch and surfaces error banner with reason', async () => {
    const dir = makeTempDir('d146-restart-fail-')
    const stateFile = join(dir, 'state.txt')
    const captureFile = join(dir, 'capture.json')
    writeFileSync(stateFile, 'mismatch', 'utf8')

    // 7a. Non-zero exit code -> rejects with reason, status stays service-version-mismatch
    const failCli = writeFakeLingeeCli(dir, { stateFile, captureFile, restartBehavior: 'fail-exit1' })
    const makeSvc = (cliPath: string, restartTimeoutMs = 5_000) => {
      const candidate: BackendCandidate = {
        id: 'lingee-biz',
        label: '灵基 CLI (lingee-biz)',
        configuredLabel: '灵基 CLI (lingee-biz)',
        command: cliPath,
        args: ['acp'],
        env: { LINGEE_HOME: BIZ_HOME },
        kind: 'lingee',
        configured: true,
      }
      const spec: BackendSpec = {
        name: 'lingee-biz',
        protocol: 'acp',
        specBase: { command: cliPath, args: ['acp'], env: { LINGEE_HOME: BIZ_HOME }, permission: 'reject', spawn: nodeSpawn },
      }
      return new BackendReadinessService({
        candidates: [candidate],
        host: { resolveExecutable: async () => cliPath, spawn: spawnSubprocess },
        verify: async (_c, _exe, signal, opts) => verifyBackend(spec, signal, undefined, { probeCatalog: opts?.probeCatalog === true }),
        serviceRestartTimeoutMs: restartTimeoutMs,
      } as any)
    }

    const svcFail = makeSvc(failCli)
    const snapBefore = await svcFail.check()
    expect(snapBefore.backends[0]?.reason).toBe('service-version-mismatch')
    await expect(
      (svcFail as unknown as { restartService(id: string): Promise<BackendStatusSnapshot> }).restartService('lingee-biz'),
    ).rejects.toThrow(/exit code 1|failed to bind/i)
    // Status MUST stay service-version-mismatch unchanged!
    expect(svcFail.snapshot().backends[0]?.readiness).toBe('unavailable')
    expect(svcFail.snapshot().backends[0]?.reason).toBe('service-version-mismatch')
    svcFail.dispose()

    // 7b. Timeout -> rejects with timeout error, status stays service-version-mismatch
    const dirHang = makeTempDir('d146-restart-hang-')
    const hangCli = writeFakeLingeeCli(dirHang, { stateFile: join(dirHang, 'state.txt'), captureFile: join(dirHang, 'cap.json'), restartBehavior: 'hang' })
    const svcHang = makeSvc(hangCli, 250)
    await svcHang.check()
    await expect(
      (svcHang as unknown as { restartService(id: string): Promise<BackendStatusSnapshot> }).restartService('lingee-biz'),
    ).rejects.toThrow(/timed out/i)
    expect(svcHang.snapshot().backends[0]?.reason).toBe('service-version-mismatch')
    svcHang.dispose()

    // 7c. UI shows error banner with reason on restart failure without losing mismatch status
    const source = makeStatusSource(snapBefore, {
      restartService: async () => {
        throw new PanelRemoteError('acp-resume/service-restart-failed', 'service restart timed out', {
          backend: 'lingee-biz',
          reason: 'timeout',
          detail: 'acp-resume: service restart timed out after 20s',
        })
      },
    })
    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      backendStatus: source,
      t: tZh,
      onClose: () => {},
      onCreate: async () => {},
    }))
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    fireEvent.click(container.querySelector('[data-backend-restart-service-btn="lingee-biz"]')!)
    await act(async () => {
      fireEvent.click(document.querySelector('[data-backend-restart-confirm]')!)
    })
    await waitFor(() => {
      const errText = container.querySelector('[data-backend-restart-error]')?.textContent ?? ''
      expect(errText).toContain('重启')
      expect(errText).toContain('超时')
    })

    // BackendStatusSource calls acpResume/restartBackendService with named arg { backendId }
    const calls: Array<{ method: string; args: unknown }> = []
    const rpcSrc = new BackendStatusSource({
      call: async (_t, method, payload) => {
        calls.push({ method, args: payload.args })
        if (method === 'acpResume/restartBackendService') {
          return {
            ok: true,
            value: { backends: [{ ...snapBefore.backends[0]!, readiness: 'ready', reason: undefined }], defaultBackend: 'lingee-biz', checking: false, dispatchEnabled: true },
          }
        }
        return { ok: true, value: snapBefore }
      },
    }, 60_000, 60_000)
    await (rpcSrc as unknown as { restartService(id: string): Promise<void> }).restartService('lingee-biz')
    expect(calls.some(c => c.method === 'acpResume/restartBackendService' && JSON.stringify(c.args) === JSON.stringify({ backendId: 'lingee-biz' }))).toBe(true)
    expect(rpcSrc.getSnapshot().data?.backends[0]?.readiness).toBe('ready')
    rpcSrc.dispose()
  }, 15_000)

  it('mutation ⑧ (D147 race): 3 concurrent check() calls during restartService & post-restart transient probe timeouts NEVER leave row as probe-timeout', async () => {
    const dir = makeTempDir('d146-restart-race-')
    const stateFile = join(dir, 'state.txt')
    const cliPath = join(dir, 'lingee-cli')
    writeFileSync(stateFile, 'mismatch', 'utf8')
    writeFileSync(cliPath, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('--version')) {
  process.stdout.write('lingee-cli 0.2.7\\n');
  process.exit(0);
}
if (process.argv[2] === 'service' && process.argv[3] === 'restart') {
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(stateFile)}, 'restarted', 'utf8');
    process.stdout.write('restarted\\n');
    process.exit(0);
  }, 120);
  return;
}
process.exit(0);
`, 'utf8')
    chmodSync(cliPath, 0o755)

    const candidate: BackendCandidate = {
      id: 'lingee-biz',
      label: '灵基 CLI (lingee-biz)',
      configuredLabel: '灵基 CLI (lingee-biz)',
      command: cliPath,
      args: ['acp'],
      env: { LINGEE_HOME: BIZ_HOME },
      kind: 'lingee',
      configured: true,
    }

    // Keep `--version` fast & deterministic under heavy parallel CPU load while using REAL `spawnSubprocess`
    // for `lingee-cli service restart`.
    const fastVersionRealRestartSpawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
      if (spec.argv.includes('--version')) {
        const chunk = { text: 'lingee-cli 0.2.7\n', lossy: false, bytes: 17, truncated: false }
        return {
          done: Promise.resolve({ exitCode: 0, signal: null, timedOut: false }),
          collected: {
            stdout: { readFrom: () => chunk } as never,
            stderr: { readFrom: () => ({ text: '', lossy: false, bytes: 0, truncated: false }) } as never,
          },
          terminate: () => {},
          terminateForHostExit: () => {},
          waitForExit: async () => true,
        } as unknown as SubprocessHandle
      }
      return spawnSubprocess(spec)
    }

    // 8a. Pre-existing in-flight check() that times out + 3 concurrent check() calls during restartService:
    //     Row must NEVER become probe-timeout and must settle at ready.
    let phase: 'initial' | 'restarting' | 'warmup-timeout' | 'ready' = 'initial'
    let postRestartProbeAttempts = 0
    const svcRace = new BackendReadinessService({
      candidates: [candidate],
      timeoutMs: 300,
      host: { resolveExecutable: async () => cliPath, spawn: fastVersionRealRestartSpawn },
      verify: async (_c, _exe, signal) => {
        if (phase === 'initial') {
          return { status: 'service-version-mismatch', cliVersion: '0.2.7', serviceVersion: '0.2.7-rc.1' }
        }
        const diskState = readFileSync(stateFile, 'utf8').trim()
        if (diskState !== 'restarted') {
          // Simulate a hanging probe while daemon is mid-restart -> hits timeoutMs
          await new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
        }
        postRestartProbeAttempts += 1
        // First post-restart probe also simulates daemon still starting up (hits timeoutMs); retry succeeds!
        if (postRestartProbeAttempts === 1) {
          await new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
        }
        return { status: 'ready' }
      },
    })

    try {
      const initSnap = await svcRace.check()
      expect(initSnap.backends[0]?.reason).toBe('service-version-mismatch')

      const observedReasons: Array<string | undefined> = []
      svcRace.subscribe(() => {
        observedReasons.push(svcRace.snapshot().backends[0]?.reason)
      })

      // Kick off a slow/hanging generic check RIGHT BEFORE restart, then fire restart + 3 concurrent check() calls
      phase = 'restarting'
      const preCheck = svcRace.check()
      const restartPromise = svcRace.restartService('lingee-biz')
      const c1 = svcRace.check()
      const c2 = new Promise<BackendStatusSnapshot>(r => setTimeout(() => { void svcRace.check().then(r) }, 40))
      const c3 = new Promise<BackendStatusSnapshot>(r => setTimeout(() => { void svcRace.check().then(r) }, 110))

      const [restartedSnap] = await Promise.all([restartPromise, preCheck, c1, c2, c3])
      expect(restartedSnap.backends[0]?.readiness).toBe('ready')
      expect(restartedSnap.backends[0]?.reason).toBeUndefined()
      expect(svcRace.snapshot().backends[0]?.readiness).toBe('ready')
      expect(observedReasons).not.toContain('probe-timeout')
      expect(postRestartProbeAttempts).toBe(2)
    } finally {
      svcRace.dispose()
    }

    // 8b. All post-restart probe attempts time out (initial + 2 retries = 3 attempts):
    //     Must preserve existing service-version-mismatch, NEVER overwrite with probe-timeout!
    writeFileSync(stateFile, 'mismatch', 'utf8')
    let timeoutAttempts = 0
    let allowMismatch = true
    const svcKeepMismatch = new BackendReadinessService({
      candidates: [candidate],
      timeoutMs: 300,
      host: { resolveExecutable: async () => cliPath, spawn: fastVersionRealRestartSpawn },
      verify: async (_c, _exe, signal) => {
        if (allowMismatch) {
          return { status: 'service-version-mismatch', cliVersion: '0.2.7', serviceVersion: '0.2.7-rc.1' }
        }
        timeoutAttempts += 1
        await new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        return { status: 'handshake-failed' }
      },
    })
    try {
      await svcKeepMismatch.check()
      expect(svcKeepMismatch.snapshot().backends[0]?.reason).toBe('service-version-mismatch')
      // Clear in-memory cache to prove row preservation does NOT depend on cache hit alone
      ;(svcKeepMismatch as unknown as { cache: Map<string, unknown> }).cache.clear()
      allowMismatch = false

      const afterTimeout = await svcKeepMismatch.restartService('lingee-biz')
      expect(timeoutAttempts).toBe(3) // initial + 2 retries
      expect(afterTimeout.backends[0]?.reason).toBe('service-version-mismatch')
      expect(afterTimeout.backends[0]?.readiness).toBe('unavailable')
      expect(svcKeepMismatch.snapshot().backends[0]?.reason).toBe('service-version-mismatch')
    } finally {
      svcKeepMismatch.dispose()
    }
  }, 30_000)
})
