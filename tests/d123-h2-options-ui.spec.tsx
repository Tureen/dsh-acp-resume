// @vitest-environment jsdom
/**
 * D123 H2 + User Decision #1 (UI):
 * - Lingee with persisted `configOptions` renders 10 models + exact 1 effort item ("Default", no duplicate follow-default).
 * - Unknown backend without catalog (`effortKind: 'other'`, `effortLevels: []`) renders ONLY follow-default effort
 *   (never Kiro 5 levels) and shows hint "该后端首次对话后可切".
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">
      {anchor}
      {open ? <div role="menu" data-menu-list="">{children}</div> : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  Modal: ({ open, title, children, footer, onClose }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode; onClose: () => void }) => (
    open ? (
      <div role="dialog" aria-label={title} data-modal="">
        <button type="button" aria-label="close" onClick={onClose}>×</button>
        {children}
        {footer}
      </div>
    ) : null
  ),
  Textarea: ({ ...rest }: Record<string, unknown>) => <textarea {...rest} />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

import type { BackendSelectableOptions } from '../src/chat-options.ts'
import type { BackendStatusSnapshot } from '../src/backend-status.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'

const t: PanelTranslate = (key, params) => {
  let out: string = zh[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const LINGEE_MODELS = [
  { value: 'auto', name: 'Auto' },
  { value: 'fast', name: 'Fast' },
  { value: 'expert', name: 'Expert' },
  { value: 'ultra', name: 'Ultra' },
  { value: 'glm-5.2', name: 'GLM-5.2' },
  { value: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
  { value: 'qwen-3.5', name: 'Qwen 3.5' },
  { value: 'kimi-k2.5', name: 'Kimi K2.5' },
  { value: 'minimax-m2.5', name: 'MiniMax M2.5' },
  { value: 'doubao-seed', name: 'Doubao Seed' },
]

function makeStatusSource(snapshot: BackendStatusSnapshot) {
  const state = { status: 'ready' as const, data: snapshot }
  return {
    getSnapshot: () => state,
    subscribe: () => () => {},
  }
}

afterEach(() => {
  cleanup()
})

describe('D123 H2 + Decision #1 (UI): CreateBotModal model & effort dropdowns', () => {
  it('renders Lingee 10 models + exact 1 effort item ("Default") and unknown no-catalog backend hint "该后端首次对话后可切"', async () => {
    const lingeeOpts: BackendSelectableOptions = {
      backend: 'lingee',
      protocol: 'acp',
      effortKind: 'other',
      model: { current: 'expert', options: LINGEE_MODELS },
      effort: { current: 'default', options: [{ value: 'default', name: 'Default' }] },
      effortLevels: [],
      catalogKnown: true,
    }
    const unknownColdOpts: BackendSelectableOptions = {
      backend: 'custom-acp',
      protocol: 'acp',
      effortKind: 'other',
      effortLevels: [],
      catalogKnown: false,
    }

    const readBackendOptions = vi.fn(async (backend?: string) => (
      backend === 'custom-acp' ? unknownColdOpts : lingeeOpts
    ))

    const backendStatus = makeStatusSource({
      defaultBackend: 'lingee',
      checking: false,
      dispatchEnabled: true,
      backends: [
        { id: 'lingee', label: '灵基 CLI', configured: true, compatibility: 'custom', readiness: 'ready', effortKind: 'other' },
        { id: 'custom-acp', label: 'Custom ACP', configured: true, compatibility: 'custom', readiness: 'ready', effortKind: 'other' },
      ],
    })

    const { container } = render(
      <CreateBotModal
        open
        backendStatus={backendStatus}
        readBackendOptions={readBackendOptions}
        onCreate={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(readBackendOptions).toHaveBeenCalled()
      expect(container.querySelector('[data-bot-effort-picker]')?.textContent).toContain('Default')
    })

    // Model dropdown: Follow default + 10 Lingee models + Custom...
    fireEvent.click(container.querySelector('[data-bot-model-picker]')!)
    const modelItems = [...container.querySelectorAll('[role="menuitem"]')].map(el => el.textContent)
    expect(modelItems).toContain('Expert')
    expect(modelItems).toContain('GLM-5.2')
    expect(modelItems.length).toBe(12)
    fireEvent.click(container.querySelector('[data-bot-model-picker]')!)

    // Effort dropdown: single protocol option -> EXACT 1 item ("Default"), no duplicate "跟随后端默认"!
    const effortPicker = container.querySelector('[data-bot-effort-picker]')!
    fireEvent.click(effortPicker)
    const effortItems = [...container.querySelectorAll('[role="menuitem"]')].map(el => el.textContent)
    expect(effortItems).toEqual(['Default'])
    fireEvent.click(effortPicker)

    // Switch backend to custom-acp via backend picker:
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    const customItem = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Custom ACP'))
    expect(customItem).toBeTruthy()
    fireEvent.click(customItem!)

    await waitFor(() => {
      expect(container.querySelector('[data-bot-model-no-catalog-hint]')?.textContent).toContain('该后端首次对话后可切')
    })
    fireEvent.click(container.querySelector('[data-bot-effort-picker]')!)
    const coldEffortItems = [...container.querySelectorAll('[role="menuitem"]')].map(el => el.textContent)
    expect(coldEffortItems).toHaveLength(1)
    expect(coldEffortItems[0]).not.toMatch(/low|medium|high|xhigh|max/i)
  })
})
