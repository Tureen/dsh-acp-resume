// @vitest-environment jsdom
/**
 * D141 · Client UI & BackendStatusSource verification for `needs-login` rows:
 * - Mutation ④: `needs-login` is disabled (gray) in Bot backend picker (`isBackendSelectableInPicker === false`),
 *   tooltip/title includes `lingee-cli login` + `LINGEE_HOME=...` + `重新检测`, with inline Recheck button.
 * - `BackendStatusSource` accepts `loginCommand` / `loginEnvHint` in snapshot validation and does NOT re-probe
 *   freshly cached `needs-login` rows within TTL during `refreshIfStale()`.
 */
import type { ReactNode } from 'react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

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
  MenuItemButton: ({ children, disabled, disabledReason, onSelect, ...rest }: any) => createElement(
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

import { isBackendSelectableInPicker, type BackendStatus, type BackendStatusSnapshot } from '../src/backend-status.ts'
import { BackendStatusSource } from '../src/client/backend-status-source.ts'
import type { BackendStatusSourceFace, BackendStatusView } from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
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

afterEach(() => {
  cleanup()
})

describe('D141 · Readiness needs-login picker UI & BackendStatusSource', () => {
  it('mutation ④: Bot backend picker renders needs-login disabled (gray) with actionable lingee-cli login + LINGEE_HOME title and inline Recheck button', () => {
    const needsLoginRow: BackendStatus = {
      id: 'lingee-prod',
      label: '灵基 CLI (lingee-prod)',
      configured: true,
      compatibility: 'supported',
      readiness: 'needs-login',
      reason: 'login-required',
      version: '0.2.7-rc.3',
      loginCommand: 'lingee-cli login',
      loginEnvHint: 'LINGEE_HOME=~/.lingee-prod',
      checkedAt: Date.now(),
    }
    const readyRow: BackendStatus = {
      id: 'lingee-biz',
      label: '灵基 CLI (lingee-biz)',
      configured: true,
      compatibility: 'supported',
      readiness: 'ready',
      version: '0.2.7-rc.3',
      checkedAt: Date.now(),
    }
    expect(isBackendSelectableInPicker(needsLoginRow)).toBe(false)
    expect(isBackendSelectableInPicker(readyRow)).toBe(true)

    const checkSpy = vi.fn(async () => {})
    const source = makeStatusSource({
      backends: [readyRow, needsLoginRow],
      defaultBackend: 'lingee-biz',
      checking: false,
      dispatchEnabled: true,
    }, checkSpy)

    const { container } = render(createElement(CreateBotModal, {
      open: true,
      existingNames: [],
      backendStatus: source,
      t,
      onClose: () => {},
      onCreate: async () => {},
    }))

    const trigger = container.querySelector('[data-bot-backend-picker]') as HTMLButtonElement
    fireEvent.click(trigger)

    const prodMenuItem = screen.getByRole('menuitem', { name: /灵基 CLI \(lingee-prod\)/ }) as HTMLButtonElement
    expect(prodMenuItem.disabled).toBe(true)
    const titleText = prodMenuItem.getAttribute('title') ?? prodMenuItem.getAttribute('aria-description') ?? ''
    expect(titleText).toContain('后端未登录')
    expect(titleText).toContain('lingee-cli login')
    expect(titleText).toContain('LINGEE_HOME=~/.lingee-prod')
    expect(titleText).toContain('重新检测')

    const bizMenuItem = screen.getByRole('menuitem', { name: /^灵基 CLI \(lingee-biz\)$/ }) as HTMLButtonElement
    expect(bizMenuItem.disabled).toBe(false)

    // Inline Recheck button right next to needs-login row triggers backendStatus.check()
    const retryBtn = container.querySelector('[data-backend-retry-btn="lingee-prod"]') as HTMLButtonElement | null
    expect(retryBtn).not.toBeNull()
    fireEvent.click(retryBtn!)
    expect(checkSpy).toHaveBeenCalledTimes(1)
  })

  it('BackendStatusSource validates loginCommand/loginEnvHint and keeps freshly cached needs-login untouched during refreshIfStale()', async () => {
    const now = Date.now()
    const snapshot: BackendStatusSnapshot = {
      backends: [{
        id: 'lingee-prod',
        label: '灵基 CLI (lingee-prod)',
        configured: true,
        compatibility: 'supported',
        readiness: 'needs-login',
        reason: 'login-required',
        version: '0.2.7-rc.3',
        loginCommand: 'lingee-cli login',
        loginEnvHint: 'LINGEE_HOME=~/.lingee-prod',
        checkedAt: now - 30_000,
      }],
      defaultBackend: 'lingee-prod',
      checking: false,
      dispatchEnabled: false,
    }
    const calls: string[] = []
    const src = new BackendStatusSource({
      call: async (_target, method) => {
        calls.push(method)
        return { ok: true, value: snapshot }
      },
    }, 60_000, 60_000)
    const unsub = src.subscribe(() => {})
    await new Promise(r => setTimeout(r, 15))
    expect(src.getSnapshot().status).toBe('ready')
    expect(src.getSnapshot().data?.backends[0]?.loginCommand).toBe('lingee-cli login')
    expect(src.getSnapshot().data?.backends[0]?.loginEnvHint).toBe('LINGEE_HOME=~/.lingee-prod')

    // Within TTL, refreshIfStale() does NOT re-probe a freshly checked needs-login row
    await src.refreshIfStale()
    expect(calls.filter(c => c === 'acpResume/checkBackends')).toHaveLength(0)

    unsub()
    src.dispose()
  })
})
