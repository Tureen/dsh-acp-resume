// @vitest-environment jsdom
/**
 * 2.1.2 E — Adaptive Initial Bottom Landing on Entering/Switching Groups (mutation tests):
 * ① Short latest card (< viewport/3) on group entry -> flush bottom (`scrollHeight - clientHeight - scrollTop < 24`), zero empty reading void
 * ② Long latest card (>= viewport/3) on group entry -> card top lands at ~1/3 viewport (`~0.3 * viewportHeight`)
 * ③ Group switch (`resetKey` change short -> long -> short) -> same adaptive rule applies immediately on every switch
 * ④ Scrolling up disables tail follow (`followingTail === false`) and subsequent updates do not pull user back down
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import React, { useCallback, useRef, useState } from 'react'
import { render, fireEvent, cleanup, act } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick} {...rest}>{children}</button>
  ),
  StateDot: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
}))

import {
  computeReadingScrollTarget,
  READING_ANCHOR_TOP_RATIO,
  READING_SPACER_RATIO,
  useContinuousChatScroll,
  VirtualizedFlowList,
} from '../src/client/conversation-flow'

afterEach(() => {
  cleanup()
})

interface TestItem {
  readonly id: string
  readonly height: number
}

function FlowHarness({
  resetKey,
  items,
  viewportHeight = 600,
  containerVerticalPadding = 0,
  flowTopOffset = 0,
}: {
  readonly resetKey: string
  readonly items: readonly TestItem[]
  readonly viewportHeight?: number
  readonly containerVerticalPadding?: number
  readonly flowTopOffset?: number
}) {
  const [tailTick, setTailTick] = useState(0)
  const scroll = useContinuousChatScroll({
    resetKey,
    ready: items.length > 0,
    tailSignal: `${items.length}:${tailTick}`,
    itemCount: items.length,
    virtualized: true,
  })
  const heightMapRef = useRef<Map<string, number>>(new Map())
  heightMapRef.current = new Map(items.map(item => [item.id, item.height]))

  const attachScrollMetrics = useCallback((el: HTMLDivElement | null) => {
    scroll.scrollRef.current = el
    if (el === null) return
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => viewportHeight })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(el, 'scrollHeight', {
      configurable: true,
      get: () => {
        const inner = el.querySelector<HTMLElement>('[data-virtual-flow]')
        if (inner && flowTopOffset > 0) {
          Object.defineProperty(inner, 'offsetTop', { configurable: true, get: () => flowTopOffset })
        }
        return (inner ? Number.parseFloat(inner.style.height || '0') || 0 : 0) + containerVerticalPadding
      },
    })
    el.scrollTo = ((arg?: ScrollToOptions | number, y?: number) => {
      const nextTop = typeof arg === 'number' ? (y ?? 0) : (arg?.top ?? el.scrollTop)
      if (Math.abs(el.scrollTop - nextTop) < 0.5) return
      el.scrollTop = nextTop
      el.dispatchEvent(new Event('scroll'))
    }) as typeof el.scrollTo
    el.getBoundingClientRect = () => ({
      width: 800,
      height: viewportHeight,
      top: 0,
      left: 0,
      right: 800,
      bottom: viewportHeight,
      x: 0,
      y: 0,
      toJSON: () => {},
    })
  }, [scroll.scrollRef, viewportHeight])

  return (
    <div>
      <span data-following={String(scroll.followingTail)} />
      <button type="button" data-bump-tail="" onClick={() => setTailTick(t => t + 1)}>bump</button>
      <div
        ref={attachScrollMetrics}
        data-scroll-box=""
        style={{ height: viewportHeight, overflowY: 'auto' }}
        onScroll={scroll.onScroll}
      >
        <VirtualizedFlowList
          scrollRef={scroll.scrollRef}
          count={items.length}
          getItemKey={i => items[i]!.id}
          estimateSize={i => items[i]!.height}
          followBottom={scroll.followingTail}
          jumpNonce={scroll.jumpNonce}
          tailSignal={`${items.length}:${tailTick}`}
          resetKey={resetKey}
          paddingEnd={16}
          renderItem={i => {
            const item = items[i]!
            return (
              <div
                data-item-id={item.id}
                style={{ height: item.height }}
                ref={node => {
                  if (node === null) return
                  const row = node.closest<HTMLElement>('[data-virtual-row]')
                  const target = row ?? node
                  target.getBoundingClientRect = () => ({
                    width: 736,
                    height: item.height,
                    top: 0,
                    left: 0,
                    right: 736,
                    bottom: item.height,
                    x: 0,
                    y: 0,
                    toJSON: () => {},
                  })
                }}
              >
                {item.id}
              </div>
            )
          }}
        />
      </div>
    </div>
  )
}

function makeShortItems(prefix: string): TestItem[] {
  return Array.from({ length: 14 }, (_, i) => ({
    id: `${prefix}-${i}`,
    height: 110, // < 600 / 3 (200px)
  }))
}

function makeLongLatestItems(prefix: string): TestItem[] {
  return [
    ...Array.from({ length: 13 }, (_, i) => ({ id: `${prefix}-${i}`, height: 110 })),
    { id: `${prefix}-long`, height: 320 }, // >= 600 / 3 (200px)
  ]
}

describe('2.1.2 E · Adaptive Initial Bottom Landing', () => {
  it('pure computeReadingScrollTarget: short card (< 1/3) lands flush bottom; long card (>= 1/3) lands at upper ~1/3', () => {
    const viewportHeight = 720
    // Short card (120px < 240px) with no reading spacer (`readingSpacerPx: 0`): flush bottom -> exact maxScroll
    const shortTotal = 3000 + 120 + 16
    const shortTarget = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize: shortTotal,
      readingSpacerPx: 0,
      lastItemStart: 3000,
      lastItemSize: 120,
    })
    expect(shortTarget).toBe(shortTotal - viewportHeight)
    expect(shortTotal - viewportHeight - shortTarget!).toBe(0)

    // Unmeasured first frame (`lastItemSize: undefined`): flush bottom
    const unmeasuredTarget = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize: shortTotal,
      readingSpacerPx: 0,
      lastItemStart: undefined,
      lastItemSize: undefined,
    })
    expect(unmeasuredTarget).toBe(shortTotal - viewportHeight)

    // Long card (300px >= 240px): upper ~1/3 landing (`lastItemStart - viewportHeight * 0.3`)
    const spacer = Math.round(viewportHeight * READING_SPACER_RATIO)
    const longTotal = 3000 + 300 + spacer
    const longTarget = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize: longTotal,
      readingSpacerPx: spacer,
      lastItemStart: 3000,
      lastItemSize: 300,
    })
    const cardTopInViewport = 3000 - longTarget!
    expect(Math.abs(cardTopInViewport - Math.round(viewportHeight * READING_ANCHOR_TOP_RATIO))).toBeLessThanOrEqual(2)

    // Very tall card (500px > 0.55 * 720): STILL lands card top at upper ~1/3 (so header isn't scrolled off top)
    const veryTallTarget = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize: 3000 + 500 + spacer,
      readingSpacerPx: spacer,
      lastItemStart: 3000,
      lastItemSize: 500,
    })
    expect(Math.abs((3000 - veryTallTarget!) - Math.round(viewportHeight * READING_ANCHOR_TOP_RATIO))).toBeLessThanOrEqual(2)
  })

  it('mutations ① ② ③ ④ in VirtualizedFlowList: short enters flush bottom, long enters at ~1/3, group switches adapt, scroll-up unfollows', () => {
    const shortItems = makeShortItems('s')
    const longItems = makeLongLatestItems('l')

    // ① Short latest card on initial group entry -> flush bottom (`scrollHeight - clientHeight - scrollTop < 24`)
    const { container, rerender } = render(
      <FlowHarness resetKey="group-short" items={shortItems} viewportHeight={600} />,
    )
    const sc = container.querySelector<HTMLDivElement>('[data-scroll-box]')!
    const shortGapFromBottom = sc.scrollHeight - sc.clientHeight - sc.scrollTop
    expect(shortGapFromBottom).toBeGreaterThanOrEqual(0)
    expect(shortGapFromBottom).toBeLessThan(24)
    // And no giant 300px reading spacer below a short card!
    const shortSpacer = Number(container.querySelector('[data-reading-spacer]')?.getAttribute('data-reading-spacer'))
    expect(shortSpacer).toBeLessThanOrEqual(24)

    // ③ -> ② Switch to a group whose latest card is long (320px >= 200px) with real 36px scrollport vertical padding
    // -> card top MUST still land at ~1/3 viewport (never discard lastVItem geometry due to container padding!).
    rerender(<FlowHarness resetKey="group-long" items={longItems} viewportHeight={600} containerVerticalPadding={36} />)
    const lastLongRow = container.querySelector<HTMLElement>(`[data-virtual-key="l-long"]`)
    expect(lastLongRow).not.toBeNull()
    const match = /translateY\(([-\d.]+)px\)/.exec(lastLongRow!.style.transform)
    expect(match).not.toBeNull()
    const lastLongStart = Number(match![1])
    const topInViewport = lastLongStart - sc.scrollTop
    expect(topInViewport / 600).toBeGreaterThanOrEqual(0.25)
    expect(topInViewport / 600).toBeLessThanOrEqual(0.38)

    // ③ Switch back to short group -> flush bottom again!
    rerender(<FlowHarness resetKey="group-short-2" items={makeShortItems('s2')} viewportHeight={600} />)
    const backGap = sc.scrollHeight - sc.clientHeight - sc.scrollTop
    expect(backGap).toBeGreaterThanOrEqual(0)
    expect(backGap).toBeLessThan(24)

    // ④ Scroll up -> unfollows tail, subsequent updates do NOT snap back down
    const scrolledUpTop = Math.max(0, sc.scrollTop - 250)
    act(() => {
      sc.scrollTop = scrolledUpTop
      fireEvent.scroll(sc)
    })
    expect(container.querySelector('[data-following]')?.getAttribute('data-following')).toBe('false')
    act(() => {
      fireEvent.click(container.querySelector('[data-bump-tail]')!)
    })
    expect(sc.scrollTop).toBe(scrolledUpTop)
  })

  it('D129 high fix + strong mutations: returning from Focus Direct clears stale tall height on SAME item key; flowTopOffset & 1/3 threshold mutations fail red', () => {
    // 1. Focus Direct (same item key `14:chat-a` expanded = 420px >= 200px) -> lands at upper ~1/3
    //    with real non-zero `flowTopOffset = 28` and `containerVerticalPadding = 44`.
    const focusItems: TestItem[] = [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `turn-${i}`, height: 110 })),
      { id: '14:chat-a', height: 420 },
    ]
    const { container, rerender } = render(
      <FlowHarness
        resetKey="grp-a:chat-a"
        items={focusItems}
        viewportHeight={600}
        containerVerticalPadding={44}
        flowTopOffset={28}
      />,
    )
    const sc = container.querySelector<HTMLDivElement>('[data-scroll-box]')!
    const focusLastRow = container.querySelector<HTMLElement>('[data-virtual-key="14:chat-a"]')!
    const focusStart = Number(/translateY\(([-\d.]+)px\)/.exec(focusLastRow.style.transform)![1])
    // Exact upper-1/3 check INCLUDING `flowTopOffset = 28` (removing `+ flowTopOffset` shifts by 28px -> fails!)
    const focusVisualTop = (focusStart + 28) - sc.scrollTop
    expect(Math.abs(focusVisualTop - Math.round(600 * READING_ANCHOR_TOP_RATIO))).toBeLessThanOrEqual(4)
    expect(Number(container.querySelector('[data-reading-spacer]')?.getAttribute('data-reading-spacer'))).toBeGreaterThan(200)

    // 2. Return to Group Room (`resetKey: "grp-a:"`) where the EXACT SAME item key `14:chat-a` is now collapsed to 151px (< 200px)!
    //    MUST NOT reuse stale 420px Focus Direct height -> MUST land flush bottom (`bottomGap < 24`, `readingSpacer = 0`).
    const groupItemsAfterReturn: TestItem[] = [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `turn-${i}`, height: 110 })),
      { id: '14:chat-a', height: 151 },
    ]
    rerender(
      <FlowHarness
        resetKey="grp-a:"
        items={groupItemsAfterReturn}
        viewportHeight={600}
        containerVerticalPadding={44}
        flowTopOffset={28}
      />,
    )
    const returnGap = sc.scrollHeight - sc.clientHeight - sc.scrollTop
    expect(returnGap).toBeGreaterThanOrEqual(0)
    expect(returnGap).toBeLessThan(24)
    expect(Number(container.querySelector('[data-reading-spacer]')?.getAttribute('data-reading-spacer'))).toBe(0)

    // 3. Tight 1/3 threshold boundary (viewportHeight=600 -> 1/3 = 200px):
    //    180px (< 200) lands flush bottom; 220px (>= 200) lands at upper ~1/3 (~180px from top).
    const justBelowThreshold: TestItem[] = [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `b-${i}`, height: 110 })),
      { id: 'b-last', height: 180 },
    ]
    rerender(
      <FlowHarness
        resetKey="grp-below"
        items={justBelowThreshold}
        viewportHeight={600}
        containerVerticalPadding={44}
        flowTopOffset={28}
      />,
    )
    expect(sc.scrollHeight - sc.clientHeight - sc.scrollTop).toBeLessThan(24)
    expect(Number(container.querySelector('[data-reading-spacer]')?.getAttribute('data-reading-spacer'))).toBe(0)

    const justAboveThreshold: TestItem[] = [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `a-${i}`, height: 110 })),
      { id: 'a-last', height: 220 },
    ]
    rerender(
      <FlowHarness
        resetKey="grp-above"
        items={justAboveThreshold}
        viewportHeight={600}
        containerVerticalPadding={44}
        flowTopOffset={28}
      />,
    )
    const aboveRow = container.querySelector<HTMLElement>('[data-virtual-key="a-last"]')!
    const aboveStart = Number(/translateY\(([-\d.]+)px\)/.exec(aboveRow.style.transform)![1])
    expect(Math.abs(((aboveStart + 28) - sc.scrollTop) - Math.round(600 * READING_ANCHOR_TOP_RATIO))).toBeLessThanOrEqual(4)
    expect(Number(container.querySelector('[data-reading-spacer]')?.getAttribute('data-reading-spacer'))).toBeGreaterThan(200)

    // 4. Focus Direct with short card (140px) -> return to Group Room (140px) -> stays flush bottom
    const shortFocus: TestItem[] = [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `sf-${i}`, height: 110 })),
      { id: '15:chat-a', height: 140 },
    ]
    rerender(<FlowHarness resetKey="grp-b:chat-a" items={shortFocus} viewportHeight={600} containerVerticalPadding={44} flowTopOffset={28} />)
    expect(sc.scrollHeight - sc.clientHeight - sc.scrollTop).toBeLessThan(24)
    rerender(<FlowHarness resetKey="grp-b:" items={shortFocus} viewportHeight={600} containerVerticalPadding={44} flowTopOffset={28} />)
    expect(sc.scrollHeight - sc.clientHeight - sc.scrollTop).toBeLessThan(24)
  })
})
