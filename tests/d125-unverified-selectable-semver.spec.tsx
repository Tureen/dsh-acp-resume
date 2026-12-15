// @vitest-environment jsdom
/**
 * D125 Blocking Fix (2.1.0 Phase 4 regression):
 * - Mutation ①: configured lingee 0.2.4 (`unsupported-version`) -> selectable in picker + badge with version & range (`未验证 (版本 0.2.4，已验证 >=0.2.6)`).
 * - Mutation ②: prerelease `0.2.7-rc.1` above lower bound `>=0.2.6` -> `supported: true, readiness: 'ready'`; `0.2.6-rc.1` stays outside.
 * - Mutation ③: `missing-executable` -> disabled (gray).
 * - Mutation ④: `handshake-failed` / `needs-login` / `needs-configuration` -> disabled (gray).
 * - Mutation ⑤: configured old kiro (`2.35.9`) -> selectable + badge with version & range (generic, not lingee-specific).
 * - Mutation ⑥: "跟随默认" and explicit selection behave identically for configured out-of-range backends.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? <div>{children}</div> : null}</div>
  ),
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: Record<string, unknown> & { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }} {...rest}>{children}</button>
  ),
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <span {...rest}>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  IconChevronDownOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

import { backendCompatibility } from '../src/backend-compatibility.ts'
import { isBackendSelectableInPicker, type BackendStatus } from '../src/backend-status.ts'
import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { buildDirectChatMenuEntries } from '../src/client/DirectChatLauncher.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { BackendStatusSourceFace, BackendStatusView } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

afterEach(() => {
  cleanup()
})

describe('D125 Blocking Fix: Configured unverified backends selectable + semver prerelease support', () => {
  it('mutation ②: prerelease above lower bound (0.2.7-rc.1, 1.6.0-rc.1) is supported; prerelease of lower bound itself (0.2.6-rc.1) is outside', async () => {
    expect(backendCompatibility('lingee', '0.2.7-rc.1')).toEqual({ supported: true, range: '>=0.2.6' })
    expect(backendCompatibility('lingee', '0.2.6-rc.1')).toEqual({ supported: false, range: '>=0.2.6' })
    expect(backendCompatibility('lingee', '0.2.4')).toEqual({ supported: false, range: '>=0.2.6' })
    expect(backendCompatibility('agy', '1.6.0-rc.1')).toEqual({ supported: true, range: '>=1.5.15' })
    expect(backendCompatibility('agy', '1.5.15-rc.1')).toEqual({ supported: false, range: '>=1.5.15' })

    // End-to-end readiness check with 0.2.7-rc.1 -> compatibility: 'supported', readiness: 'ready'
    const candidate: BackendCandidate = {
      id: 'lingee-cli',
      label: '灵基 CLI',
      configuredLabel: '灵基 CLI',
      command: '/fake/lingee-cli',
      args: ['acp'],
      env: {},
      kind: 'lingee',
      configured: true,
    }
    const fakeChild = {
      done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: {
        stdout: { readFrom: () => ({ text: 'lingee-cli 0.2.7-rc.1\n', lossy: false }) },
        stderr: { readFrom: () => ({ text: '', lossy: false }) },
      },
      terminate: () => {},
      waitForExit: async () => {},
    }
    const svc = new BackendReadinessService({
      candidates: [candidate],
      host: {
        resolveExecutable: async cmd => cmd,
        spawn: () => fakeChild as never,
      },
      verify: async () => ({ status: 'ready' }),
    })
    const snap = await svc.check()
    expect(snap.backends[0]).toMatchObject({
      id: 'lingee-cli',
      version: '0.2.7-rc.1',
      compatibility: 'supported',
      readiness: 'ready',
    })
    svc.dispose()
  })

  it('mutations ① ③ ④ ⑤ ⑥: configured unverified (lingee 0.2.4, kiro 2.35.9, custom-unverified) are selectable with version+range badge; missing/handshake/login/config stay disabled', () => {
    const lingeeOld: BackendStatus = {
      id: 'lingee-cli',
      label: '灵基 CLI',
      version: '0.2.4',
      range: '>=0.2.6',
      configured: true,
      compatibility: 'unverified-version',
      readiness: 'unverified',
      reason: 'unsupported-version',
    }
    const kiroOld: BackendStatus = {
      id: 'kiro-old',
      label: 'Kiro CLI (kiro-old)',
      version: '2.35.9',
      range: '>=2.36.0 <2.38.0 || >=3.0.0',
      configured: true,
      compatibility: 'unverified-version',
      readiness: 'unverified',
      reason: 'unsupported-version',
    }
    const missingRow: BackendStatus = {
      id: 'missing-cli',
      label: 'Missing CLI',
      configured: true,
      compatibility: 'not-found',
      readiness: 'unavailable',
      reason: 'missing-executable',
    }
    const handshakeRow: BackendStatus = {
      id: 'broken-cli',
      label: 'Broken CLI',
      configured: true,
      compatibility: 'custom',
      readiness: 'unavailable',
      reason: 'handshake-failed',
    }
    const needsLoginRow: BackendStatus = {
      id: 'codex',
      label: 'Codex',
      configured: true,
      compatibility: 'supported',
      readiness: 'needs-login',
      reason: 'login-required',
    }
    const autoUnverifiedRow: BackendStatus = {
      id: 'agy',
      label: 'Antigravity CLI (agy)',
      version: '1.5.10',
      range: '>=1.5.15',
      configured: false,
      automatic: true,
      compatibility: 'unverified-version',
      readiness: 'unverified',
      reason: 'unsupported-version',
    }

    // Pure gate contract
    expect(isBackendSelectableInPicker(lingeeOld)).toBe(true)
    expect(isBackendSelectableInPicker(kiroOld)).toBe(true)
    expect(isBackendSelectableInPicker(missingRow)).toBe(false)
    expect(isBackendSelectableInPicker(handshakeRow)).toBe(false)
    expect(isBackendSelectableInPicker(needsLoginRow)).toBe(false)
    // Auto-discovered (unconfigured) out-of-range stays disabled unless opted-in on host
    expect(isBackendSelectableInPicker(autoUnverifiedRow)).toBe(false)

    // UI CreateBotModal dropdown
    const view: BackendStatusView = {
      status: 'ready',
      checking: false,
      data: {
        checking: false,
        dispatchEnabled: true,
        defaultBackend: 'lingee-cli',
        backends: [lingeeOld, kiroOld, missingRow, handshakeRow, needsLoginRow, autoUnverifiedRow],
      },
    }
    const backendStatus: BackendStatusSourceFace = {
      getSnapshot: () => view,
      subscribe: () => () => {},
      check: async () => {},
    }
    const onCreate = vi.fn(async () => ({ id: 'b1' }))
    const { container } = render(
      <CreateBotModal open backendStatus={backendStatus} onClose={() => {}} onCreate={onCreate} t={t} />,
    )

    fireEvent.click(container.querySelector('[data-bot-backend-picker]') as HTMLElement)
    const menuItems = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const findItem = (text: string) => menuItems.find(el => el.textContent?.includes(text))

    // ① lingee 0.2.4 selectable + compact badge ('未验证') so multi-instance label isn't ellipsized, full version/range in title
    const lingeeItem = findItem('灵基 CLI')
    expect(lingeeItem).toBeDefined()
    expect(lingeeItem!.disabled).toBe(false)
    const lingeeBadge = container.querySelector<HTMLElement>('[data-backend-unverified-badge="lingee-cli"]')
    expect(lingeeBadge?.textContent).toBe('未验证')
    expect(lingeeBadge?.getAttribute('title')).toContain('0.2.4')
    expect(lingeeBadge?.getAttribute('title')).toContain('>=0.2.6')

    // ⑤ kiro old version selectable + compact badge ('未验证') + version/range in title
    const kiroItem = findItem('Kiro CLI (kiro-old)')
    expect(kiroItem).toBeDefined()
    expect(kiroItem!.disabled).toBe(false)
    const kiroBadge = container.querySelector<HTMLElement>('[data-backend-unverified-badge="kiro-old"]')
    expect(kiroBadge?.textContent).toBe('未验证')
    expect(kiroBadge?.getAttribute('title')).toContain('2.35.9')
    expect(kiroBadge?.getAttribute('title')).toContain('>=2.36.0')

    // ③ ④ missing / handshake / login / unconfigured-auto stay disabled (gray)
    expect(findItem('Missing CLI')?.disabled).toBe(true)
    expect(findItem('Broken CLI')?.disabled).toBe(true)
    expect(findItem('Codex')?.disabled).toBe(true)
    expect(findItem('Antigravity CLI (agy)')?.disabled).toBe(true)

    // ⑥ Explicit selection works identically to "跟随默认"
    fireEvent.click(lingeeItem!)
    expect(container.querySelector('[data-bot-backend-picker]')?.textContent).toContain('灵基 CLI')

    // DirectChatLauncher menu also admits configured unverified backends identically
    const directEntries = buildDirectChatMenuEntries({ backendView: view, unprovisionedRoles: [], t })
    expect(directEntries.find(e => e.id === 'backend:lingee-cli')).toBeDefined()
    expect(directEntries.find(e => e.id === 'backend:kiro-old')).toBeDefined()
    expect(directEntries.find(e => e.id === 'unready:missing-cli')).toBeDefined()
    expect(directEntries.find(e => e.id === 'unready:broken-cli')).toBeDefined()
  })
})
