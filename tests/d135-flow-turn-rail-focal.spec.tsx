// @vitest-environment jsdom
/**
 * D135 C · FlowTurnRail Focal Segment Tracking & Tone Precedence (2.1.4):
 * ① Scrolling to turn N sets `data-turn-rail-active` & `data-turn-rail-focal` UNIQUELY on segment N (length === 1),
 *    while multiple visible turns in the viewport carry `data-turn-rail-in-view`.
 * ② Focal segment overrides `warning` / `running` / `error` tones with primary ink (`var(--dsw-alias-label-primary)`),
 *    while non-focal `warning` / `running` segments preserve their semantic tones.
 * ③ Scrolling advances focal through middle and near-tail items (tracked to viewport top, never stuck at tail or approx).
 * ④ Without virtualizer `measurementsCache`, falls back cleanly to proportional `scrollTop / maxScroll` approx on scroll.
 * ⑤ D112 compliance: zero CSS transition on `segmentBar`, top-aligned `segmentBtn`, focal width 18px.
 *
 * @module dsh-acp-resume/tests/d135-flow-turn-rail-focal.spec
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, ...rest }: Record<string, unknown> & { children?: unknown }) => createElement('button', rest, children as never),
  IconChevronDownOutlineRegular: () => createElement('span'),
  IconCopyOutlineRegular: () => createElement('span'),
  IconCheckOutlineRegular: () => createElement('span'),
  IconArrowDownOutlineRegular: () => createElement('span'),
}))

import { FlowTurnRail, type FlowTurnRailItem } from '../src/client/conversation-flow.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'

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

function makeScrollContainer(scrollHeight: number, clientHeight: number, initialTop = 0): HTMLDivElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true })
  el.scrollTop = initialTop
  return el
}

describe('D135 C · FlowTurnRail focal segment indicator', () => {
  const items: FlowTurnRailItem[] = [
    { key: 'i0', label: '轮 0', tone: 'post', weight: 100 },
    { key: 'i1', label: '轮 1', tone: 'reply', weight: 100 },
    { key: 'i2', label: '轮 2 (受阻/待拍板)', tone: 'warning', weight: 100 },
    { key: 'i3', label: '轮 3 (运行中)', tone: 'running', weight: 100 },
    { key: 'i4', label: '轮 4', tone: 'reply', weight: 100 },
    { key: 'i5', label: '轮 5 (受阻/待拍板)', tone: 'warning', weight: 100 },
    { key: 'i6', label: '轮 6 (受阻/待拍板)', tone: 'warning', weight: 100 },
    { key: 'i7', label: '轮 7 (受阻/待拍板)', tone: 'warning', weight: 100 },
  ]

  const measurementsCache = items.map((_, idx) => ({
    index: idx,
    key: idx,
    start: idx * 200,
    size: 200,
    end: (idx + 1) * 200,
    lane: 0,
  }))

  it('Mutations ①②③⑤: unique focal at viewport top overrides warning/running tone, multiple inView allowed, updates on scroll, zero transition', () => {
    const sc = makeScrollContainer(1600, 600, 0)
    const scrollRef = { current: sc }
    const virtualizerRef = { current: { measurementsCache } } as never
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1 })
    try {
      const { container } = render(
        createElement(FlowTurnRail, { items, scrollRef, virtualizerRef, onNavigate: () => {}, t }),
      )

      const segs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-turn-rail-segment]'))
      const activeSegs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-turn-rail-active]'))
      const inViewSegs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-turn-rail-in-view]'))

      // At scrollTop=0: segments 0..2 are in view, ONLY segment 0 is active/focal!
      expect(activeSegs().map(el => el.getAttribute('data-turn-rail-segment'))).toEqual(['0'])
      expect(inViewSegs().length).toBeGreaterThan(1)

      // ⑤ Zero transition on segmentBar + top-aligned segmentBtn
      const bar0 = segs()[0]!.querySelector('span') as HTMLElement
      expect(bar0.style.transition).toBe('')
      expect(segs()[0]!.style.alignItems).toBe('flex-start')
      expect(bar0.style.width).toBe('18px')

      // ② Scroll to turn 2 (`warning` tone): focal MUST be ONLY segment 2 and MUST use `--dsw-alias-label-primary`!
      act(() => {
        sc.scrollTop = 400
        fireEvent.scroll(sc)
      })
      expect(activeSegs().map(el => el.getAttribute('data-turn-rail-segment'))).toEqual(['2'])
      const bar2 = segs()[2]!.querySelector('span') as HTMLElement
      const bar5 = segs()[5]!.querySelector('span') as HTMLElement
      expect(bar2.style.background).toBe('var(--dsw-alias-label-primary)')
      expect(bar2.style.width).toBe('18px')
      // D149 (2.1.7): Non-focal warning segment 5 renders neutral gray (no semantic amber coloring on rail)
      expect(bar5.style.background).toBe('var(--dsw-alias-border-l4, var(--dsw-alias-border-l3))')

      // ② Scroll to turn 3 (`running` tone): focal overrides `running` too!
      act(() => {
        sc.scrollTop = 600
        fireEvent.scroll(sc)
      })
      expect(activeSegs().map(el => el.getAttribute('data-turn-rail-segment'))).toEqual(['3'])
      const bar3 = segs()[3]!.querySelector('span') as HTMLElement
      expect(bar3.style.background).toBe('var(--dsw-alias-label-primary)')

      // ③ Scroll to turn 5 (viewport covers 5..7, including last item 7): focal MUST stay on turn 5 (top of viewport), NOT jump to 7!
      act(() => {
        sc.scrollTop = 1000
        fireEvent.scroll(sc)
      })
      expect(activeSegs().map(el => el.getAttribute('data-turn-rail-segment'))).toEqual(['5'])
      expect(inViewSegs().map(el => el.getAttribute('data-turn-rail-segment'))).toEqual(['5', '6', '7'])
      // Segment 3 (now non-focal) returns to running blue!
      // D149 (2.1.7): Non-focal running segment 3 renders neutral gray (no semantic blue coloring on rail)
      expect((segs()[3]!.querySelector('span') as HTMLElement).style.background).toBe('var(--dsw-alias-border-l4, var(--dsw-alias-border-l3))')
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('Mutation ④: without virtualizer measurementsCache, falls back cleanly to proportional approx on scroll', () => {
    const sc = makeScrollContainer(1600, 600, 0)
    const scrollRef = { current: sc }
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1 })
    try {
      const { container } = render(
        createElement(FlowTurnRail, { items, scrollRef, onNavigate: () => {}, t }),
      )
      const activeIdx = () =>
        Array.from(container.querySelectorAll<HTMLButtonElement>('[data-turn-rail-active]'))
          .map(el => el.getAttribute('data-turn-rail-segment'))

      expect(activeIdx()).toEqual(['0'])

      // Midpoint scroll (500 / 1000 = 0.5 -> approx round(0.5 * 7) = 4)
      act(() => {
        sc.scrollTop = 500
        fireEvent.scroll(sc)
      })
      expect(activeIdx()).toEqual(['4'])

      // Bottom scroll (1000 / 1000 = 1.0 -> approx 7)
      act(() => {
        sc.scrollTop = 1000
        fireEvent.scroll(sc)
      })
      expect(activeIdx()).toEqual(['7'])
    } finally {
      rafSpy.mockRestore()
    }
  })
})
