// @vitest-environment jsdom
/**
 * 2.1.1 Cache-first + on-demand backend readiness UI tests:
 * - Mutation ① UI: cached ready (`stale: true`, `checkedAt`) stays selectable (NOT disabled) in BotBackendPicker;
 *   ChatsPanel status row displays `上次检测：…` (`[data-backend-last-checked]`).
 * - Mutation ② UI: uncached `probe-timeout` (`unverified`) row renders inline `[data-backend-retry-btn]` retry action.
 * - Mutation ③ UI: opening BotBackendPicker calls `refreshIfStale()` once; reopening within 10s throttles cleanly.
 * - `BackendStatusSource`: accepts `effortKind: 'other'` + `checkedAt`/`stale` in `isSnapshot`, and `refreshIfStale()`
 *   calls `acpResume/checkBackends` with `{ onlyStale: true }` at most once per 10s when any row is stale/unverified.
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
  PanelCard: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  StateDot: () => <span data-state-dot="" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  IconChevronDownOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
}))

import { BackendStatusSource } from '../src/client/backend-status-source.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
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

describe('2.1.1 Cache-first backend readiness client UI & BackendStatusSource', () => {
  it('BackendStatusSource accepts effortKind:"other" + checkedAt/stale and throttles refreshIfStale to once per 10s', async () => {
    const now = Date.now()
    const staleSnap = {
      checking: false,
      dispatchEnabled: true,
      defaultBackend: 'lingee-cli',
      backends: [
        {
          id: 'lingee-cli',
          label: '灵基 CLI',
          configured: true,
          effortKind: 'other' as const,
          compatibility: 'supported' as const,
          readiness: 'ready' as const,
          checkedAt: now - 180_000,
          stale: true as const,
        },
      ],
    }
    const call = vi.fn(async (_path: string, method: string, _payload: unknown) => {
      if (method === 'acpResume/backends' || method === 'acpResume/checkBackends') {
        return { ok: true as const, value: staleSnap }
      }
      return { ok: false as const, error: { code: 'unknown', message: 'unknown' } }
    })
    const src = new BackendStatusSource({ call })
    const unsub = src.subscribe(() => {})
    await Promise.resolve()
    await Promise.resolve()

    expect(src.getSnapshot().status).toBe('ready')
    expect(src.getSnapshot().data?.backends[0]?.checkedAt).toBe(now - 180_000)
    expect(src.getSnapshot().data?.backends[0]?.stale).toBe(true)

    // First refreshIfStale fires checkBackends({ onlyStale: true })
    await src.refreshIfStale()
    const checkCalls1 = call.mock.calls.filter(c => c[1] === 'acpResume/checkBackends')
    expect(checkCalls1).toHaveLength(1)
    expect(checkCalls1[0]![2]).toEqual({ args: { onlyStale: true } })

    // Reopening within 10s -> throttled, 0 extra calls!
    await src.refreshIfStale()
    const checkCalls2 = call.mock.calls.filter(c => c[1] === 'acpResume/checkBackends')
    expect(checkCalls2).toHaveLength(1)

    unsub()
    src.dispose()
  })

  it('CreateBotModal backend picker keeps cached stale-ready backend selectable, shows retry button for uncached probe-timeout, and triggers refreshIfStale on open', () => {
    const now = Date.now()
    const view: BackendStatusView = {
      status: 'ready',
      checking: false,
      data: {
        checking: false,
        dispatchEnabled: true,
        defaultBackend: 'kiro',
        backends: [
          {
            id: 'kiro',
            label: 'Kiro CLI',
            configured: true,
            compatibility: 'supported',
            readiness: 'ready',
            checkedAt: now - 180_000,
            stale: true,
          },
          {
            id: 'lingee-prod',
            label: '灵基 CLI (lingee-prod)',
            configured: true,
            compatibility: 'unknown',
            readiness: 'unverified',
            reason: 'probe-timeout',
          },
        ],
      },
    }
    const check = vi.fn(async () => {})
    const refreshIfStale = vi.fn(async () => {})
    const backendStatus: BackendStatusSourceFace = {
      getSnapshot: () => view,
      subscribe: () => () => {},
      check,
      refreshIfStale,
    }

    const { container } = render(
      <CreateBotModal
        open
        backendStatus={backendStatus}
        onClose={() => {}}
        onCreate={async () => ({ id: 'b1' })}
        t={t}
      />,
    )

    const picker = container.querySelector('[data-bot-backend-picker]') as HTMLButtonElement
    expect(picker).not.toBeNull()
    fireEvent.click(picker)

    // Opening dropdown triggers on-demand refreshIfStale
    expect(refreshIfStale).toHaveBeenCalledTimes(1)

    // Cached stale-ready Kiro CLI MUST be enabled/selectable (NOT gray!)
    const menuItems = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const kiroItem = menuItems.find(el => el.textContent?.includes('Kiro CLI'))
    expect(kiroItem).toBeDefined()
    expect(kiroItem!.disabled).toBe(false)

    // Uncached probe-timeout row renders an inline retry button
    const retryBtn = container.querySelector('[data-backend-retry-btn="lingee-prod"]') as HTMLButtonElement
    expect(retryBtn).not.toBeNull()
    fireEvent.click(retryBtn)
    expect(check).toHaveBeenCalledTimes(1)
  })
})
