// @vitest-environment jsdom
/**
 * D149 Visual De-duplication Mutations ⑦ & ⑧:
 * - ⑦ FlowTurnRail de-semanticization: warning / running / error segments all render neutral gray
 *     (zero `state-warn-primary` / `state-business-primary` / `state-error-primary`), focal segment
 *     uses primary ink (`var(--dsw-alias-label-primary)`) and wider bar, zero transition.
 * - ⑧ RunningBotAnchor popover list rows render clean avatars with ZERO `[data-bot-avatar-badge]` dots.
 */

import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, ...rest }: Record<string, unknown> & { children?: unknown }) => createElement('button', rest, children as never),
  IconChevronDownOutlineRegular: () => createElement('span'),
  IconCopyOutlineRegular: () => createElement('span'),
  IconCheckOutlineRegular: () => createElement('span'),
  IconArrowDownOutlineRegular: () => createElement('span'),
  IconSparkleRegular: () => createElement('span'),
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: unknown }) => createElement('div', rest, children as never),
}))

import { FlowTurnRail, type FlowTurnRailItem } from '../src/client/conversation-flow.tsx'
import { RunningBotAnchor } from '../src/client/RunningBotAnchor.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

describe('D149 Visual De-duplication: FlowTurnRail gray+black & RunningBotAnchor clean avatars', () => {
  it('Mutation ⑦: FlowTurnRail strips warning/running/error colors (all non-focal neutral gray, focal primary ink)', () => {
    const items: FlowTurnRailItem[] = [
      { key: 'i0', label: '普通帖', tone: 'post', weight: 100 },
      { key: 'i1', label: '待拍板轮', tone: 'warning', weight: 100 },
      { key: 'i2', label: '运行中轮', tone: 'running', weight: 100 },
      { key: 'i3', label: '失败轮', tone: 'error', weight: 100 },
      { key: 'i4', label: '历史待拍板', tone: 'warning', weight: 100 },
    ]
    const sc = document.createElement('div')
    Object.defineProperty(sc, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(sc, 'clientHeight', { value: 300, configurable: true })
    sc.scrollTop = 0
    const measurementsCache = items.map((_, idx) => ({
      index: idx, key: idx, start: idx * 200, size: 200, end: (idx + 1) * 200, lane: 0,
    }))
    const { container } = render(
      createElement(FlowTurnRail, {
        items,
        scrollRef: { current: sc },
        virtualizerRef: { current: { measurementsCache } } as never,
        onNavigate: () => {},
        t,
      }),
    )
    const segs = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-turn-rail-segment]'))
    expect(segs).toHaveLength(5)
    // Segment 0 is focal -> primary ink + wider bar
    const bar0 = segs[0]!.querySelector('span') as HTMLElement
    expect(bar0.style.background).toBe('var(--dsw-alias-label-primary)')
    expect(bar0.style.width).toBe('18px')

    // Every non-focal segment (warning, running, error, historical warning) has ZERO semantic color!
    for (const idx of [1, 2, 3, 4]) {
      const bg = (segs[idx]!.querySelector('span') as HTMLElement).style.background
      expect(bg).not.toContain('state-warn-primary')
      expect(bg).not.toContain('state-business-primary')
      expect(bg).not.toContain('state-error-primary')
    }
  })

  it('Mutation ⑧: RunningBotAnchor popover rows have ZERO avatar blue dot badges', () => {
    const now = Date.now()
    const { container } = render(
      createElement(RunningBotAnchor, {
        items: [
          {
            chatId: 'chat-a',
            botId: 'bot-a',
            name: '主设计架构',
            groupId: 'grp-1',
            groupName: 'LingCLI 专题',
            phase: 'tool',
            startedAt: now - 45_000,
          },
        ],
        onSelect: () => {},
        t,
      }),
    )
    const trigger = container.querySelector('[data-running-anchor-trigger]') as HTMLButtonElement
    fireEvent.click(trigger)
    const row = container.querySelector('[data-running-anchor-row="chat-a"]')!
    expect(row).not.toBeNull()
    expect(row.querySelector('[data-bot-avatar-badge]')).toBeNull()
    expect(row.textContent).toContain('执行工具')
  })
})
