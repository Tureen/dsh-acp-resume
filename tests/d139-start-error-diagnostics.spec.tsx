// @vitest-environment jsdom
/**
 * D139 · Start / Bot Creation Error Classification, Sanitized Detail Disclosure,
 * `startBotChat` Warn Logging & Lingee Cloud/Edge Handshake Diagnostics (2.1.5):
 *
 * Mutations:
 *  1. Spawn exit code 2 -> `reason: 'spawn-exit'`, `exitCode: 2`, UI shows 「后端启动失败（退出码 2）」+ expandable 详情.
 *  2. Version gate rejection -> `reason: 'version-min-not-met'`, UI contains 「≥ 0.2.7」+ 详情.
 *  3. Login required / duplicate bot name -> existing copy unchanged (`directChatErrorLoginRequired` / `workbenchBotDuplicateName`).
 *  4. Sanitization -> `/Users/alice/proj` -> `/~/proj`, `/home/bob/x` -> `/~/x`, tokens redacted, exit code & error code preserved.
 *  5. `startBotChat` failure -> records sanitized `onWarn` log.
 *  6. Lingee cloud/edge diagnostic #1 (handshake OK, `session/new` rejected) -> `cloud-session-failed` + `lingee-cli login` guidance.
 *  7. Lingee cloud/edge diagnostic #2 (handshake failed / exit code) -> `cloud-handshake-failed` + `LINGEE_HOME` guidance.
 *  8. Lingee cloud/edge diagnostic #3 (handshake timeout) -> `cloud-timeout` + `lingee-cli service status`; best-effort probe failure never breaks primary error.
 *
 * @module dsh-acp-resume/tests/d139-start-error-diagnostics.spec
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  IconApiOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  Modal: ({ open, title, children, footer }: { open?: boolean; title?: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  StateDot: () => <span />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
}))

import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import { sanitizeStartErrorDetail, StartBotDiagnosticError } from '../src/start-error.ts'
import { mapStartError } from '../src/panel.ts'
import { PanelRemoteError } from '../src/client/chats-source.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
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

function writeLingeeMock(dir: string, mode: 'session-reject' | 'handshake-exit2' | 'handshake-hang'): string {
  const scriptPath = join(dir, 'lingee-cli')
  const source = `#!${process.execPath}
import readline from 'node:readline'
const mode = ${JSON.stringify(mode)}
if (process.argv.includes('--version')) {
  process.stdout.write('lingee-cli 0.2.7-rc.3\\n')
  process.exit(0)
}
if (mode === 'handshake-exit2') {
  process.stderr.write('LINGEE_HOME /Users/alice/.local/share/lingee-cli not logged in\\n')
  process.exit(2)
}
const send = m => process.stdout.write(JSON.stringify(m) + '\\n')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  if (!line.trim()) return
  let req
  try { req = JSON.parse(line) } catch { return }
  const { id, method } = req
  if (method === 'initialize') {
    if (mode === 'handshake-hang') return // hang forever until timeout
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'lingee-cli', version: '0.2.7-rc.3' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {}, load: {} } },
        authMethods: [],
      },
    })
  } else if (method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: 'cloud runtime not enabled for /Users/alice/tenant token=secret123456' },
    })
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, result: {} })
  }
})
`
  writeFileSync(scriptPath, source)
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe('D139 · Start Error Classification, Sanitization & Lingee Cloud/Edge Diagnostics', () => {
  it('Mutation ④: sanitizeStartErrorDetail redacts usernames in paths (/Users/alice/ -> /~/) and tokens while keeping exit codes & error codes', () => {
    const raw = 'spawn /Users/alice/tools/lingee-cli failed (exit code: 2, -32603) Bearer eyJhbGciOiJIUzI1NiJ9.abc.def token=tok_live_98765 sk-abcdef1234567890 /home/bob/cfg'
    const clean = sanitizeStartErrorDetail(raw)
    expect(clean).toContain('/~/tools/lingee-cli')
    expect(clean).toContain('/~/cfg')
    expect(clean).not.toContain('alice')
    expect(clean).not.toContain('bob')
    expect(clean).not.toContain('eyJhbGci')
    expect(clean).not.toContain('tok_live_98765')
    expect(clean).not.toContain('sk-abcdef1234567890')
    expect(clean).toContain('exit code: 2')
    expect(clean).toContain('-32603')
  })

  it('Mutations ①②③: mapStartError classifies spawn exit code, version gate, login, handshake, session/new, and config; UI renders reason + expandable sanitized detail', async () => {
    // 1. Spawn exit code 2
    const errExit = mapStartError(new Error('acp-resume: initialize failed (exit code: 2) at /Users/alice/bin/lingee-cli'))
    expect(errExit.code).toBe('acp-resume/start-failed')
    expect(errExit.details).toMatchObject({ reason: 'spawn-exit', exitCode: 2 })
    expect(String((errExit.details as Record<string, unknown>).detail)).toContain('/~/bin/lingee-cli')
    expect(String((errExit.details as Record<string, unknown>).detail)).not.toContain('alice')

    // 2. Version gate rejection (>= 0.2.7)
    const errVer = mapStartError(new Error('acp-resume: 「云端模式」需 灵基 CLI ≥ 0.2.7（当前 0.2.6），请升级 灵基 CLI 或切换至其他运行模式'))
    expect(errVer.details).toMatchObject({ reason: 'version-min-not-met', requiredVersion: '0.2.7', currentVersion: '0.2.6' })

    // 3. Login required & duplicate bot name unchanged
    const errLogin = mapStartError(new Error('ACP -32000 Not logged in'))
    expect(errLogin.code).toBe('acp-resume/login-required')
    expect(errLogin.details).toMatchObject({ reason: 'login-required' })

    // UI verification in CreateBotModal:
    // Case A: spawn exit code 2 -> 「后端启动失败（退出码 2）」 + expandable 详情
    const onCreate = vi.fn<(...args: unknown[]) => Promise<void>>()
      .mockRejectedValueOnce(new PanelRemoteError(errExit.code, errExit.message, errExit.details))
      .mockRejectedValueOnce(new PanelRemoteError(errVer.code, errVer.message, errVer.details))
      .mockRejectedValueOnce(new PanelRemoteError(errLogin.code, errLogin.message, errLogin.details))
      .mockRejectedValueOnce(new Error('acp-resume: bot "Foo" already exists'))

    const { container } = render(
      <CreateBotModal
        open
        defaultBackend="lingee-cli"
        onCreate={onCreate as never}
        onClose={() => {}}
        t={t}
      />,
    )
    const nameInput = container.querySelector('input[data-modal-autofocus]') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Lingee-biz-cloud' } })

    // Click 1 -> spawn-exit (exit code 2)
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
    expect(container.querySelector('[data-workbench-error-summary]')?.textContent).toContain('后端启动失败（退出码 2）')
    expect(container.querySelector('[data-workbench-error-detail]')).toBeNull()
    fireEvent.click(container.querySelector('[data-workbench-error-detail-toggle]')!)
    expect(container.querySelector('[data-workbench-error-detail]')?.textContent).toContain('/~/bin/lingee-cli')

    // Click 2 -> version gate (>= 0.2.7)
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
    expect(container.querySelector('[data-workbench-error-summary]')?.textContent).toContain('≥ 0.2.7')

    // Click 3 -> login-required (existing copy unchanged)
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
    expect(container.querySelector('[data-workbench-error-summary]')?.textContent).toBe(zh.directChatErrorLoginRequired)

    // Click 4 -> duplicate name (existing copy unchanged)
    await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
    expect(container.querySelector('[data-workbench-error-summary]')?.textContent).toBe(zh.workbenchBotDuplicateName)
  })

  it('Mutations ⑤⑥⑦⑧: startBotChat logs sanitized warn & runs best-effort Lingee cloud/edge handshake diagnostics for all 3 outcomes without breaking primary error', async () => {
    const dir = makeTempDir('d139-cloud-diag-')
    const warnings: string[] = []

    const makePool = (scriptPath: string, diagTimeoutMs = 3_000) => {
      const backendSpec: BackendSpec = {
        id: 'lingee-biz',
        label: '灵基 CLI',
        protocol: 'acp',
        rawArgs: ['acp'],
        specBase: {
          command: scriptPath,
          args: ['acp'],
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
        defaultBackend: 'lingee-biz',
        registryPath: join(dir, `reg-${Math.random().toString(36).slice(2)}.json`),
        idleTimeoutMs: 60_000,
        onWarn: msg => warnings.push(msg),
        cloudDiagTimeoutMs: diagTimeoutMs,
      })
      return pool
    }

    // Case 6: Handshake OK, `session/new` rejected -> `cloud-session-failed`
    const poolSessionReject = makePool(writeLingeeMock(makeTempDir('d139-srej-'), 'session-reject'))
    try {
      const bot = poolSessionReject.createBot({ name: 'CloudBot1', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
      let caught: unknown
      try { await poolSessionReject.startBotChat(bot.id) } catch (e) { caught = e }
      expect(caught).toBeInstanceOf(StartBotDiagnosticError)
      const mapped = mapStartError(caught)
      expect(mapped.details).toMatchObject({ reason: 'cloud-session-failed', variant: 'cloud' })
      expect(String((mapped.details as Record<string, unknown>).detail)).not.toContain('alice')
      expect(String((mapped.details as Record<string, unknown>).detail)).not.toContain('secret123456')
      // Mutation ⑤: warn logged
      expect(warnings.some(w => w.includes('startBotChat failed') && w.includes('CloudBot1') && !w.includes('secret123456'))).toBe(true)

      // Render in CreateBotModal -> exact cloud session copy
      const { container } = render(
        <CreateBotModal
          open
          defaultBackend="lingee-biz"
          onCreate={async () => { throw new PanelRemoteError(mapped.code, mapped.message, mapped.details) }}
          onClose={() => {}}
          t={t}
        />,
      )
      fireEvent.change(container.querySelector('input[data-modal-autofocus]')!, { target: { value: 'C1' } })
      await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
      const summaryText = container.querySelector('[data-workbench-error-summary]')?.textContent ?? ''
      expect(summaryText).toContain('云端会话建立失败')
      expect(summaryText).toContain('lingee-cli login')
      cleanup()
    } finally {
      await poolSessionReject.disposeAll()
    }

    // Case 7: Handshake fails with exit code 2 -> `cloud-handshake-failed`
    const poolExit2 = makePool(writeLingeeMock(makeTempDir('d139-exit2-'), 'handshake-exit2'))
    try {
      const bot = poolExit2.createBot({ name: 'CloudBot2', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
      let caught: unknown
      try { await poolExit2.startBotChat(bot.id) } catch (e) { caught = e }
      expect(caught).toBeInstanceOf(StartBotDiagnosticError)
      const mapped = mapStartError(caught)
      expect(mapped.details).toMatchObject({ reason: 'cloud-handshake-failed', exitCode: 2, variant: 'cloud' })

      const { container } = render(
        <CreateBotModal
          open
          defaultBackend="lingee-biz"
          onCreate={async () => { throw new PanelRemoteError(mapped.code, mapped.message, mapped.details) }}
          onClose={() => {}}
          t={t}
        />,
      )
      fireEvent.change(container.querySelector('input[data-modal-autofocus]')!, { target: { value: 'C2' } })
      await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
      const summaryText = container.querySelector('[data-workbench-error-summary]')?.textContent ?? ''
      expect(summaryText).toContain('云端模式启动失败')
      expect(summaryText).toContain('2')
      expect(summaryText).toContain('LINGEE_HOME')
      cleanup()
    } finally {
      await poolExit2.disposeAll()
    }

    // Case 8a: Handshake times out -> `cloud-timeout`
    const poolHang = makePool(writeLingeeMock(makeTempDir('d139-hang-'), 'handshake-hang'), 250)
    try {
      const bot = poolHang.createBot({ name: 'CloudBot3', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
      let caught: unknown
      try {
        await poolHang.startBotChat(bot.id, { signal: AbortSignal.timeout(250) })
      } catch (e) { caught = e }
      expect(caught).toBeInstanceOf(StartBotDiagnosticError)
      const mapped = mapStartError(caught)
      expect(mapped.details).toMatchObject({ reason: 'cloud-timeout', variant: 'cloud' })

      const { container } = render(
        <CreateBotModal
          open
          defaultBackend="lingee-biz"
          onCreate={async () => { throw new PanelRemoteError(mapped.code, mapped.message, mapped.details) }}
          onClose={() => {}}
          t={t}
        />,
      )
      fireEvent.change(container.querySelector('input[data-modal-autofocus]')!, { target: { value: 'C3' } })
      await act(async () => { fireEvent.click(container.querySelector('[data-create-bot-submit]')!) })
      const summaryText = container.querySelector('[data-workbench-error-summary]')?.textContent ?? ''
      expect(summaryText).toContain('云端模式无响应')
      expect(summaryText).toContain('lingee-cli service status')
      cleanup()
    } finally {
      await poolHang.disposeAll()
    }

    // Case 8b: Best-effort safety — if diagnostic itself throws synchronously, primary error still surfaces intact!
    const poolBestEffort = makePool(writeLingeeMock(makeTempDir('d139-be-'), 'session-reject'))
    try {
      const bot = poolBestEffort.createBot({ name: 'CloudBot4', purpose: 'p', backend: 'lingee-biz', variant: 'cloud', defaultCwd: dir })
      vi.spyOn(poolBestEffort as unknown as { diagnoseLingeeRuntimeStartFailure: () => Promise<unknown> }, 'diagnoseLingeeRuntimeStartFailure')
        .mockRejectedValueOnce(new Error('unexpected internal probe bug'))
      let caught: unknown
      try { await poolBestEffort.startBotChat(bot.id) } catch (e) { caught = e }
      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).message).not.toContain('unexpected internal probe bug')
    } finally {
      await poolBestEffort.disposeAll()
    }
  }, 20_000)
})
