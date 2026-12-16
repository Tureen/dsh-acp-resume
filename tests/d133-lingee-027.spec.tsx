// @vitest-environment jsdom
/**
 * D133 · Lingee CLI 0.2.7-rc.3 3-Variant Adaptation, Version Gate & Independent Effort (2.1.3):
 * ① Preset exposes all 3 variants (`local`/`edge`/`cloud`) with official Lingee labels (本地模式 / 端云模式 / 云端模式).
 * ② Selecting `cloud` in CreateBotModal shows cloud notice containing「不在本机运行」.
 * ③ Selecting `edge` in CreateBotModal does NOT warn about「共享域」(real 0.2.7-rc.3 edge supports stdio MCP).
 * ④ Version 0.2.6 + selecting `cloud` (or `edge`) shows version gate hint「≥ 0.2.7」; 0.2.7-rc.3 passes without warning.
 * ⑤ Effort dropdown renders handshake-reported `thought_level` options (not hardcoded 1-item), and falls back to LINGEE_EFFORT_LEVELS.
 * ⑥ `--effort` CLI mapping & `effortKindFor` / `effortOptionId` (`thought_level`) map cleanly for lingee-cli.
 * ⑦ Legacy Bot without `variant` resolves to `local` (`args: []`) unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Modal: ({ open, children, title }: { open?: boolean; children?: ReactNode; title?: string }) => (
    open ? <div role="dialog" aria-label={title}>{children}</div> : null
  ),
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="" data-menu-open={open ? 'true' : undefined}>
      {anchor}
      {open ? <div role="menu">{children}</div> : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: Record<string, unknown> & { children?: ReactNode; disabled?: boolean; onSelect?: () => void }) => (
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

import { BACKEND_PRESETS, presetFor } from '../src/backend-presets.ts'
import { variantMeetsMinVersion } from '../src/backend-compatibility.ts'
import { resolveBackendVariant, type BackendStatus } from '../src/backend-status.ts'
import { effortKindFor, effortLevelsFor, LINGEE_EFFORT_LEVELS } from '../src/settings-rules.ts'
import { buildChildArgs } from '../src/engine.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { BackendStatusSource } from '../src/client/backend-status-source.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { BackendSelectableOptions, BackendStatusSourceFace } from '../src/client/face.ts'

afterEach(() => {
  cleanup()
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

function makeBackendStatusSource(version: string): BackendStatusSourceFace {
  const lingeePreset = BACKEND_PRESETS['lingee-cli']!
  const row: BackendStatus = {
    id: 'lingee-cli',
    label: lingeePreset.label,
    protocol: 'acp',
    compatibility: 'supported',
    readiness: 'ready',
    version,
    effortKind: 'lingee',
    variants: lingeePreset.variants,
  }
  const snap = {
    status: 'ready' as const,
    data: {
      defaultBackend: 'lingee-cli',
      backends: [row],
    },
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    check: async () => {},
  }
}

describe('D133 · Lingee CLI 0.2.7-rc.3 3-variant adaptation, version gate & independent effort', () => {
  it('mutations ① & ⑦: preset declares local/edge/cloud with Lingee terms; legacy Bot without variant resolves to local (args: [])', () => {
    const preset = presetFor('lingee-cli', '/usr/local/bin/node', ['/pkg/bin/lingee-cli.js', 'acp'])
    expect(preset.label).toBe('灵基 CLI')
    expect(preset.variants?.map(v => ({ id: v.id, label: v.label, args: v.args, default: v.default }))).toEqual([
      { id: 'local', label: '本地模式', args: [], default: true },
      { id: 'edge', label: '端云模式', args: ['--runtime', 'edge'], default: undefined },
      { id: 'cloud', label: '云端模式', args: ['--runtime', 'cloud'], default: undefined },
    ])
    const edge = preset.variants!.find(v => v.id === 'edge')!
    const cloud = preset.variants!.find(v => v.id === 'cloud')!
    expect(edge.capabilities?.mcp).toBe(true)
    expect(edge.capabilities?.systemPrompt).toBe(false)
    expect(cloud.capabilities?.mcp).toBe(false)
    expect(cloud.capabilities?.localWorkspace).toBe(false)
    expect(cloud.minVersion).toBe('0.2.7')

    // Mutation ⑦: legacy Bot without `variant` -> local (`args: []`)
    const legacyResolved = resolveBackendVariant(preset.variants, undefined)
    expect(legacyResolved?.id).toBe('local')
    expect(legacyResolved?.args).toEqual([])
  })

  it('mutations ④ & ⑥: version gate rejects 0.2.6 for >=0.2.7 and accepts 0.2.7-rc.3; effortKindFor & --effort mapping work for lingee-cli', () => {
    expect(variantMeetsMinVersion('0.2.6', '0.2.7')).toBe(false)
    expect(variantMeetsMinVersion('0.2.7-rc.3', '0.2.7')).toBe(true)
    expect(variantMeetsMinVersion('0.2.7', '0.2.7')).toBe(true)
    expect(variantMeetsMinVersion('0.3.0', '0.2.7')).toBe(true)

    expect(effortKindFor({ protocol: 'acp', command: '/usr/local/bin/lingee-cli' })).toBe('lingee')
    expect(effortKindFor({
      protocol: 'acp',
      command: '/mise/bin/node',
      args: ['/mise/lib/node_modules/@kwork/lingee-cli/bin/lingee-cli.js', 'acp'],
    })).toBe('lingee')
    expect(effortLevelsFor('lingee')).toEqual(LINGEE_EFFORT_LEVELS)
    expect(LINGEE_EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'default'])

    // `--effort` flag mapping in buildChildArgs
    const spawned = buildChildArgs(['/pkg/lingee-cli.js', 'acp', '--runtime', 'edge'], {
      engine: 'none',
      modelSelect: 'flag',
      model: 'GLM-5.4',
      effort: 'high',
    })
    expect(spawned).toEqual(['/pkg/lingee-cli.js', 'acp', '--runtime', 'edge', '--model', 'GLM-5.4', '--effort', 'high'])
  })

  it('mutations ①②③④⑤: CreateBotModal lists all 3 variants, shows cloud notice, omits shared-domain warning on edge, gates 0.2.6, and renders handshake thought_level options', async () => {
    const handshakeOptions: BackendSelectableOptions = {
      backend: 'lingee-cli',
      protocol: 'acp',
      effortKind: 'lingee',
      effortLevels: LINGEE_EFFORT_LEVELS,
      catalogKnown: true,
      model: {
        current: 'GLM-5.4',
        options: [
          { value: 'expert', name: '专家' },
          { value: 'GLM-5.4', name: 'GLM-5.4' },
        ],
      },
      effort: {
        current: 'default',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    }

    // 1) On 0.2.7-rc.3: 3 variants selectable, zero version gate warning
    const { rerender } = render(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeBackendStatusSource('0.2.7-rc.3')}
        readBackendOptions={async () => handshakeOptions}
        onCreate={async () => ({ id: 'b1' })}
        onClose={() => {}}
        t={t}
      />,
    )

    // Open variant dropdown -> verify all 3 Lingee modes appear
    const variantPicker = document.querySelector<HTMLButtonElement>('[data-bot-variant-picker=""]')!
    expect(variantPicker).not.toBeNull()
    fireEvent.click(variantPicker)
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(items.some(i => i.textContent?.includes('本地模式'))).toBe(true)
    expect(items.some(i => i.textContent?.includes('端云模式'))).toBe(true)
    expect(items.some(i => i.textContent?.includes('云端模式'))).toBe(true)

    // Mutation ③: Select `端云模式` -> hint MUST NOT contain `共享域`
    const edgeItem = items.find(i => i.textContent?.includes('端云模式'))!
    fireEvent.click(edgeItem)
    const edgeHint = document.querySelector('[data-bot-variant-hint=""]')?.textContent ?? ''
    expect(edgeHint).not.toContain('共享域')
    expect(document.querySelector('[data-bot-variant-version-hint=""]')).toBeNull()

    // Mutation ②: Select `云端模式` -> hint contains `不在本机运行`, zero version warning on 0.2.7-rc.3
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bot-variant-picker=""]')!)
    const cloudItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(i => i.textContent?.includes('云端模式'))!
    fireEvent.click(cloudItem)
    const cloudHint = document.querySelector('[data-bot-variant-hint=""]')?.textContent ?? ''
    expect(cloudHint).toContain('不在本机运行')
    expect(document.querySelector('[data-bot-variant-version-hint=""]')).toBeNull()

    // Mutation ⑤: Effort dropdown renders ALL handshake-reported `thought_level` options (4 options, not hardcoded 1!)
    await waitFor(() => {
      const effortTrigger = document.querySelector<HTMLButtonElement>('[data-bot-effort-picker=""]')
      expect(effortTrigger).not.toBeNull()
    })
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bot-effort-picker=""]')!)
    const effortLabels = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(el => el.textContent ?? '')
    expect(effortLabels).toContain('Low')
    expect(effortLabels).toContain('Medium')
    expect(effortLabels).toContain('High')
    expect(effortLabels).toContain('Default')

    // Mutation ④: On 0.2.6 + `云端模式` selected -> version gate hint mentions `0.2.7`!
    rerender(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeBackendStatusSource('0.2.6')}
        readBackendOptions={async () => handshakeOptions}
        onCreate={async () => ({ id: 'b1' })}
        onClose={() => {}}
        t={t}
      />,
    )
    const verHint = document.querySelector('[data-bot-variant-version-hint=""]')
    expect(verHint).not.toBeNull()
    expect(verHint!.textContent).toContain('0.2.7')
  })

  it('Mutation ⑧: BackendStatusSource accepts RPC snapshots with effortKind="lingee" and variant minVersion', async () => {
    const rpc = {
      call: vi.fn(async () => ({
        ok: true as const,
        value: {
          checking: false,
          dispatchEnabled: true,
          defaultBackend: 'default',
          backends: [
            {
              id: 'lingee-cli',
              label: '灵基 CLI',
              configured: true,
              compatibility: 'supported',
              readiness: 'ready',
              version: '0.2.7-rc.3',
              range: '>=0.2.6',
              effortKind: 'lingee',
              variants: BACKEND_PRESETS['lingee-cli']!.variants,
            },
          ],
        },
      })),
    }
    const source = new BackendStatusSource(rpc as never, 60_000, 60_000)
    const unsub = source.subscribe(() => {})
    try {
      await waitFor(() => {
        expect(source.getSnapshot().status).not.toBe('loading')
      })
      expect(source.getSnapshot().status).toBe('ready')
      expect(source.getSnapshot().data?.backends.map(b => b.id)).toContain('lingee-cli')
      expect(source.getSnapshot().data?.backends[0]?.effortKind).toBe('lingee')
    } finally {
      unsub()
      source.dispose()
    }
  })
})
