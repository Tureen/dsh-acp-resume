// @vitest-environment jsdom
/**
 * D135 · Model-Scoped Effort Catalog (`thought_level` follows `model`, zero `LINGEE_EFFORT_LEVELS` hardcoding, 2.1.4):
 * ① Probing a model reporting N levels (e.g. `Qwen3.8-Max` -> 4 levels including `xhigh`, or `GLM-5.2` -> `max`)
 *    renders exact N options in UI when selected, and `effortLevelsFor('lingee')` is `[]` (no static hardcoding).
 * ② Switching model to `GLM-5.4` dynamically updates effort dropdown to its 2 levels (`default`/`high`) and clears
 *    incompatible prior selection (`xhigh`).
 * ③ Switching back to `Qwen3.8-Max` restores its exact 4 levels.
 * ④ Disk cache (`backend-choices.json`) stores per-model `effortByModel`: querying `backendOptions(backend, model)`
 *    never returns another model's stale effort options (`effort: undefined`, `effortKnownForModel: false` on miss).
 * ⑤ Selecting an uncached model in UI shows「跟随后端默认」(never stale levels from the prior model) and triggers
 *    an on-demand probe (`probe: true`) which populates the model's real levels once resolved.
 *
 * @module dsh-acp-resume/tests/d135-model-scoped-effort.spec
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, variant: _v, size: _s, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Modal: ({ open, children, title, footer }: { open?: boolean; children?: ReactNode; title?: string; footer?: ReactNode }) => (
    open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null
  ),
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="" data-menu-open={open ? 'true' : undefined}>
      {anchor}
      {open ? <div role="menu">{children}</div> : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, ...rest }: Record<string, unknown> & { children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  StateDot: () => <span data-state-dot="" />,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  IconFolderOutlineRegular: () => <span />,
}))

import { AcpSessionPool } from '../src/pool.ts'
import { BACKEND_PRESETS } from '../src/backend-presets.ts'
import type { BackendStatus } from '../src/backend-status.ts'
import type { BackendSelectableOptions, Selection } from '../src/chat-options.ts'
import * as settingsRules from '../src/settings-rules.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { BackendStatusSourceFace } from '../src/client/face.ts'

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

const MODEL_LIST: Selection = {
  current: 'expert',
  options: [
    { value: 'expert', name: '专家' },
    { value: 'GLM-5.4', name: 'GLM-5.4' },
    { value: 'Qwen3.8-Max', name: 'Qwen3.8-Max' },
    { value: 'Kimi-K3', name: 'Kimi-K3' },
    { value: 'Deepseek-V4-Pro', name: 'Deepseek-V4-Pro' },
  ],
}

const EFFORT_EXPERT: Selection = {
  current: 'default',
  options: [{ value: 'default', name: 'Default' }],
}
const EFFORT_GLM54: Selection = {
  current: 'default',
  options: [
    { value: 'default', name: 'Default' },
    { value: 'high', name: 'High' },
  ],
}
const EFFORT_QWEN: Selection = {
  current: 'default',
  options: [
    { value: 'default', name: 'Default' },
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'xhigh', name: 'XHigh' },
  ],
}
const EFFORT_KIMI: Selection = {
  current: 'default',
  options: [
    { value: 'default', name: 'Default' },
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' },
    { value: 'max', name: 'Max' },
  ],
}

function makeLingeeStatusSource(): BackendStatusSourceFace {
  const row: BackendStatus = {
    id: 'lingee-cli',
    label: '灵基 CLI',
    protocol: 'acp',
    compatibility: 'supported',
    readiness: 'ready',
    version: '0.2.7-rc.3',
    effortKind: 'lingee',
    variants: BACKEND_PRESETS['lingee-cli']!.variants,
  }
  const snap = { status: 'ready' as const, data: { defaultBackend: 'lingee-cli', backends: [row] } }
  return { getSnapshot: () => snap, subscribe: () => () => {}, check: async () => {} }
}

describe('D135 · Model-scoped thought_level catalog & zero LINGEE_EFFORT_LEVELS hardcoding', () => {
  it('Mutation ④ + no static hardcoding: effortLevelsFor("lingee") is empty, accepts xhigh/max, and disk cache isolates effort by (backend, model)', async () => {
    expect('LINGEE_EFFORT_LEVELS' in settingsRules).toBe(false)
    expect(settingsRules.effortLevelsFor('lingee')).toEqual([])
    expect(settingsRules.validateBackendDefaultEffort('lingee-cli', 'xhigh', 'lingee')).toBeUndefined()
    expect(settingsRules.validateBackendDefaultEffort('lingee-cli', 'max', 'lingee')).toBeUndefined()

    const dir = makeTempDir('d135-cache-')
    const makePool = () => new AcpSessionPool({
      specBase: { command: 'node', args: ['/pkg/lingee-cli.js', 'acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
      backends: new Map([
        ['lingee-cli', {
          name: 'lingee-cli',
          specBase: { command: 'node', args: ['/pkg/lingee-cli.js', 'acp'], permission: 'allow', spawn: () => { throw new Error('unused') } },
          rawArgs: ['/pkg/lingee-cli.js', 'acp'],
          variants: BACKEND_PRESETS['lingee-cli']!.variants,
        }],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })

    const pool1 = makePool()
    try {
      pool1.seedBackendChoices('lingee-cli', {
        model: MODEL_LIST,
        effort: EFFORT_EXPERT,
        effortId: 'thought_level',
        effortByModel: {
          expert: EFFORT_EXPERT,
          'GLM-5.4': EFFORT_GLM54,
          'Qwen3.8-Max': EFFORT_QWEN,
        },
      })
      // Persisted on disk with per-model effortByModel
      const disk = JSON.parse(readFileSync(join(dir, 'backend-choices.json'), 'utf8')) as Record<string, unknown>
      expect(JSON.stringify(disk)).toContain('Qwen3.8-Max')
      expect(JSON.stringify(disk)).toContain('xhigh')
    } finally {
      await pool1.disposeAll()
    }

    // Reopen pool from disk and verify model-scoped cache hit & miss!
    const pool2 = makePool()
    try {
      const qwen = pool2.backendOptions('lingee-cli', 'Qwen3.8-Max')
      expect(qwen.effortKnownForModel).toBe(true)
      expect(qwen.effort !== 'not-offered' && qwen.effort?.options.map(o => o.value)).toEqual(['default', 'low', 'medium', 'xhigh'])

      const glm = pool2.backendOptions('lingee-cli', 'GLM-5.4')
      expect(glm.effortKnownForModel).toBe(true)
      expect(glm.effort !== 'not-offered' && glm.effort?.options.map(o => o.value)).toEqual(['default', 'high'])

      // Uncached model MUST NOT return expert's or GLM's stale effort options!
      const kimiMiss = pool2.backendOptions('lingee-cli', 'Kimi-K3')
      expect(kimiMiss.effortKnownForModel).toBe(false)
      expect(kimiMiss.effort).toBeUndefined()
    } finally {
      await pool2.disposeAll()
    }
  })

  it('Mutations ①②③⑤: CreateBotModal updates effort options when switching models, restores on switch-back, and probes on cache miss without showing stale options', async () => {
    const cache = new Map<string, Selection>([
      ['expert', EFFORT_EXPERT],
      ['GLM-5.4', EFFORT_GLM54],
      ['Qwen3.8-Max', EFFORT_QWEN],
    ])
    let resolveKimiProbe!: () => void
    const kimiProbeGate = new Promise<void>(r => { resolveKimiProbe = r })
    const probeCalls: { backend?: string; model?: string; probe?: boolean }[] = []

    const readBackendOptions = vi.fn(async (
      backend?: string,
      model?: string,
      options?: { readonly probe?: boolean; readonly cwd?: string },
    ): Promise<BackendSelectableOptions> => {
      probeCalls.push({ backend, model, probe: options?.probe })
      const key = model?.trim() || 'expert'
      if (options?.probe === true && key === 'Kimi-K3') {
        await kimiProbeGate
        cache.set('Kimi-K3', EFFORT_KIMI)
      }
      const found = cache.get(key)
      return {
        backend: backend ?? 'lingee-cli',
        protocol: 'acp',
        effortKind: 'lingee',
        effortLevels: [],
        model: MODEL_LIST,
        ...(found === undefined ? {} : { effort: found }),
        effortByModel: Object.fromEntries(cache.entries()),
        effortKnownForModel: found !== undefined,
        catalogKnown: true,
      }
    })

    render(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeLingeeStatusSource()}
        readBackendOptions={readBackendOptions}
        onCreate={async () => ({ id: 'b1' })}
        onClose={() => {}}
        t={t}
      />,
    )

    // Wait for initial load (default model = expert -> 1 option: Default)
    await waitFor(() => {
      expect(readBackendOptions).toHaveBeenCalled()
    })

    const selectModel = (label: string) => {
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bot-model-picker=""]')!)
      const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find(el => el.textContent?.trim() === label)!
      expect(item).toBeDefined()
      fireEvent.click(item)
    }

    const readEffortMenuLabels = (): string[] => {
      const trigger = document.querySelector<HTMLButtonElement>('[data-bot-effort-picker=""]')!
      fireEvent.click(trigger)
      const labels = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .map(el => el.textContent?.trim() ?? '')
      fireEvent.click(trigger) // close
      return labels
    }

    // ① Select Qwen3.8-Max -> effort dropdown shows all 4 levels (Default, Low, Medium, XHigh)
    selectModel('Qwen3.8-Max')
    await waitFor(() => {
      expect(probeCalls.some(c => c.model === 'Qwen3.8-Max')).toBe(true)
    })
    await new Promise(r => setTimeout(r, 20))
    expect(readEffortMenuLabels()).toEqual(['跟随后端默认', 'Default', 'Low', 'Medium', 'XHigh'])

    // Pick `XHigh` on Qwen3.8-Max
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bot-effort-picker=""]')!)
    fireEvent.click(Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(el => el.textContent?.trim() === 'XHigh')!)
    expect(document.querySelector('[data-bot-effort-picker=""]')?.textContent).toContain('XHigh')

    // ② Switch to GLM-5.4 -> effort options shrink to [Default, High] AND incompatible `XHigh` is cleared!
    selectModel('GLM-5.4')
    await waitFor(() => {
      expect(probeCalls.some(c => c.model === 'GLM-5.4')).toBe(true)
    })
    await new Promise(r => setTimeout(r, 20))
    expect(readEffortMenuLabels()).toEqual(['跟随后端默认', 'Default', 'High'])
    expect(document.querySelector('[data-bot-effort-picker=""]')?.textContent).not.toContain('XHigh')

    // ③ Switch back to Qwen3.8-Max -> restores exact 4 levels!
    selectModel('Qwen3.8-Max')
    await waitFor(() => {
      expect(probeCalls.filter(c => c.model === 'Qwen3.8-Max').length).toBeGreaterThanOrEqual(2)
    })
    await new Promise(r => setTimeout(r, 20))
    expect(readEffortMenuLabels()).toEqual(['跟随后端默认', 'Default', 'Low', 'Medium', 'XHigh'])

    // ⑤ Switch to uncached `Kimi-K3` -> IMMEDIATELY shows ONLY「跟随后端默认」(zero stale XHigh/Medium!),
    //    AND triggers an on-demand `{ probe: true }` call; once probe completes, shows Kimi's 4 levels incl. Max!
    selectModel('Kimi-K3')
    await waitFor(() => {
      expect(probeCalls.some(c => c.model === 'Kimi-K3' && c.probe === true)).toBe(true)
    })
    expect(readEffortMenuLabels()).toEqual(['跟随后端默认'])
    resolveKimiProbe()
    await new Promise(r => setTimeout(r, 40))
    expect(readEffortMenuLabels()).toEqual(['跟随后端默认', 'Default', 'Low', 'High', 'Max'])
  })
})
