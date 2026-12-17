// @vitest-environment jsdom
/**
 * 2.1.7 Codex `model-required` Bot Picker & Host Admission Mutations:
 * ① Codex `needs-configuration / model-required` is selectable in CreateBotModal with "待选模型" badge.
 * ② Selecting Codex loads non-empty model list (cached or probed), choosing a model submits cleanly,
 *    and host `BackendReadiness.select` + `pool.start` admit `model-required` when `explicitModel` is provided.
 * ③ Submitting CreateBotModal on a `model-required` backend WITHOUT picking a model blocks submit with clear hint.
 * ④ Codex with configured default model (`readiness: 'ready'`) is directly selectable with ZERO "待选模型" badge and submits cleanly.
 */

import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Menu: ({ open, anchor, items, children, onSelect }: {
    open?: boolean; anchor?: ReactNode; items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]; children?: ReactNode; onSelect?: (id: string) => void
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu">
          {(items ?? []).map(i => i.type ? null : <button key={i.id} type="button" disabled={i.disabled} onClick={() => { onSelect?.(i.id) }}>{i.label}</button>)}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, disabledReason, onSelect }: { children?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} title={disabledReason} onClick={() => { if (!disabled) onSelect() }}>{children}</button>,
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, children, footer }: { open?: boolean; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" data-modal="">{children}{footer}</div> : null,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
}))

import { isBackendEligibleForUsage, isBackendSelectableInPicker, type BackendStatus, type BackendStatusSnapshot } from '../src/backend-status.ts'
import { BackendReadinessService } from '../src/backend-readiness.ts'
import { UsageService } from '../src/usage.ts'
import type { BackendStatusSourceFace } from '../src/client/face.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function makeBackendStatusSource(snap: BackendStatusSnapshot): BackendStatusSourceFace {
  const cached = { status: 'ready' as const, data: snap }
  return {
    getSnapshot: () => cached,
    subscribe: () => () => {},
    refresh: async () => {},
    recheck: async () => {},
  }
}

describe('Codex model-required Bot Picker & Host Admission (2.1.7)', () => {
  const codexModelRequiredRow: BackendStatus = {
    id: 'codex',
    label: 'Codex',
    kind: 'codex',
    protocol: 'codex',
    command: 'codex',
    configured: false,
    automatic: true,
    version: '0.116.0',
    range: '>=0.116.0',
    compatibility: 'supported',
    readiness: 'needs-configuration',
    reason: 'model-required',
    checkedAt: Date.now(),
  }

  const codexReadyRow: BackendStatus = {
    ...codexModelRequiredRow,
    configured: true,
    automatic: undefined,
    readiness: 'ready',
    reason: undefined,
  }

  it('Mutations ① ② ③: model-required Codex is selectable with 待选模型 badge, loads models, blocks submit without model, and creates once model is chosen', async () => {
    expect(isBackendSelectableInPicker(codexModelRequiredRow)).toBe(false)
    expect(isBackendSelectableInPicker(codexModelRequiredRow, { allowModelRequired: true })).toBe(true)

    const statusSrc = makeBackendStatusSource({
      backends: [codexModelRequiredRow],
      checking: false,
      dispatchEnabled: true,
    })
    const onCreate = vi.fn(async () => {})
    const readBackendOptions = vi.fn(async (backend?: string) => ({
      backend: backend ?? 'codex',
      protocol: 'codex' as const,
      effortKind: 'codex' as const,
      model: {
        current: '',
        options: [
          { value: 'gpt-5.4', name: 'GPT-5.4' },
          { value: 'o4-mini', name: 'o4-mini' },
        ],
      },
      effortLevels: ['low', 'medium', 'high', 'xhigh'],
      effortKnownForModel: true,
      catalogKnown: true,
    }))

    const { container } = render(
      createElement(CreateBotModal, {
        open: true,
        backendStatus: statusSrc,
        readBackendOptions,
        onCreate,
        onClose: () => {},
        t,
      }),
    )

    // Fill Bot name
    const nameInput = container.querySelector('[data-bot-name-input]') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Codex 审查员' } })

    // Mutation ①: Open backend picker -> Codex is NOT disabled and shows "待选模型" badge
    const backendTrigger = container.querySelector('[data-bot-backend-picker]') as HTMLButtonElement
    fireEvent.click(backendTrigger)
    const badge = document.body.querySelector('[data-backend-model-required-badge="codex"]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('待选模型')
    const codexItem = badge!.closest('button') as HTMLButtonElement
    expect(codexItem.disabled).toBe(false)
    fireEvent.click(codexItem)

    // Mutation ③: Clicking submit WITHOUT picking a model blocks submit and shows clear hint
    const submitBtn = container.querySelector('[data-create-bot-submit]') as HTMLButtonElement
    fireEvent.click(submitBtn)
    await waitFor(() => {
      expect(container.textContent).toContain('请先选择一个模型')
    })
    expect(onCreate).not.toHaveBeenCalled()

    // Mutation ②: Model dropdown is non-empty; pick GPT-5.4 and submit cleanly!
    const modelTrigger = container.querySelector('[data-bot-model-picker]') as HTMLButtonElement
    expect(modelTrigger).not.toBeNull()
    fireEvent.click(modelTrigger)
    await waitFor(() => {
      const gptBtn = Array.from(document.body.querySelectorAll('button[role="menuitem"]'))
        .find(el => el.textContent?.includes('GPT-5.4'))
      expect(gptBtn).toBeDefined()
    })
    const gptBtn = Array.from(document.body.querySelectorAll('button[role="menuitem"]'))
      .find(el => el.textContent?.includes('GPT-5.4')) as HTMLButtonElement
    fireEvent.click(gptBtn)
    fireEvent.click(submitBtn)

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledTimes(1)
    })
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Codex 审查员',
      backend: 'codex',
      model: 'gpt-5.4',
    }))
  })

  it('Mutation ④ + Host admission: ready Codex has ZERO 待选模型 badge; BackendReadiness.select admits model-required ONLY when explicitModel is passed', async () => {
    const statusSrc = makeBackendStatusSource({
      backends: [codexReadyRow],
      checking: false,
      dispatchEnabled: true,
    })
    const onCreate = vi.fn(async () => {})
    const { container } = render(
      createElement(CreateBotModal, {
        open: true,
        backendStatus: statusSrc,
        onCreate,
        onClose: () => {},
        t,
      }),
    )
    fireEvent.change(container.querySelector('[data-bot-name-input]')!, { target: { value: 'Codex 已配默认' } })
    fireEvent.click(container.querySelector('[data-bot-backend-picker]')!)
    expect(document.body.querySelector('[data-backend-model-required-badge="codex"]')).toBeNull()
    const codexItem = Array.from(document.body.querySelectorAll('button[role="menuitem"]'))
      .find(el => el.textContent?.includes('Codex')) as HTMLButtonElement
    expect(codexItem.disabled).toBe(false)
    fireEvent.click(codexItem)
    fireEvent.click(container.querySelector('[data-create-bot-submit]')!)
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledTimes(1)
    })

    // Host BackendReadinessService.select: rejects `model-required` without explicitModel, admits WITH explicitModel!
    const readiness = new BackendReadinessService({
      candidates: [{
        id: 'codex',
        label: 'Codex',
        kind: 'codex',
        protocol: 'codex',
        command: 'codex',
        configured: false,
        automatic: true,
        args: ['app-server'],
        env: {},
      }],
      host: {
        resolveExecutable: async () => '/usr/local/bin/codex',
        spawn: () => ({
          done: Promise.resolve({ exitCode: 0 }),
          terminate() {},
          waitForExit: async () => true,
          collected: { stdout: { readFrom: () => ({ text: 'codex-cli 0.160.0\n', lossy: false }) } },
        }) as never,
      },
      verify: async () => ({ status: 'model-required' }),
      timeoutMs: 2_000,
    })
    await readiness.check()
    expect(() => readiness.select('codex')).toThrow(/cannot dispatch/i)
    expect(readiness.select('codex', undefined, { explicitModel: 'gpt-5.4' })).toBe('codex')
    readiness.dispose()
  })

  it('⑤ Codex model-required backend is eligible for account/rateLimits quota reads (D148 + model-required)', async () => {
    const modelReqRow: BackendStatus = codexModelRequiredRow
    const missingRow: BackendStatus = { ...codexModelRequiredRow, id: 'codex-missing', readiness: 'unavailable', reason: 'missing-executable' }
    const readyRow: BackendStatus = { ...codexModelRequiredRow, id: 'codex-ready', readiness: 'ready', reason: undefined }
    expect(isBackendEligibleForUsage(modelReqRow)).toBe(true)
    expect(isBackendEligibleForUsage(readyRow)).toBe(true)
    expect(isBackendEligibleForUsage(missingRow)).toBe(false)

    const rows = [modelReqRow, missingRow]
    const usage = new UsageService(
      {
        backendList: () => [{ name: 'codex', protocol: 'codex' }],
        withCodexUsage: async (_backend, read) => read({
          readAccount: async () => ({ account: { type: 'chatgpt', planType: 'pro' } }),
          readRateLimits: async () => ({ rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1_800_000_000 } } }),
        } as never),
      },
      () => 1_797_000_000_000,
      2_000,
      () => new Set(rows.filter(isBackendEligibleForUsage).map(r => r.id)),
    )
    const [res] = await usage.read({ backend: 'codex', refresh: true })
    expect(res?.status).toBe('ok')
    expect(res?.remainingPercent).toBe(75)
  })
})
