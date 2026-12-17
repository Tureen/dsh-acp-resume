// @vitest-environment jsdom
/**
 * D152 · Running Bot Anchor Cross-Group Section Headers & Hover Group Name (2.1.8):
 *
 * ① 3 running across current group + other group + ungrouped direct -> popover renders
 *    three distinct section headers (`当前群` / `其他群` / `直聊`), while pill text stays `运行中 3`.
 * ② Current group has 0 running -> `当前群` section header is NOT rendered (only non-empty sections appear).
 * ③ Hover tooltip (`title`) on each row explicitly names the destination group (e.g. `跳转到「其他研发群」· 验证官`),
 *    current group, or direct chat, and ArrowDown/Enter keyboard navigation works seamlessly across sections.
 *
 * @module dsh-acp-resume/tests/d152-running-anchor-grouping.spec
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? 'idle'} />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { RunningBotAnchor, type RunningBotAnchorItem } from '../src/client/RunningBotAnchor.tsx'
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

const NOW = 1_700_000_060_000

const SAMPLE_ITEMS: readonly RunningBotAnchorItem[] = [
  {
    chatId: 'chat-cur',
    name: '架构师',
    groupId: 'grp-a',
    groupName: '主设计群',
    phase: 'thought',
    startedAt: NOW - 15_000,
    lastActivityAt: NOW - 2_000,
  },
  {
    chatId: 'chat-other',
    name: '验证官',
    groupId: 'grp-b',
    groupName: '发布评审群',
    phase: 'tool',
    startedAt: NOW - 25_000,
    lastActivityAt: NOW - 1_000,
  },
  {
    chatId: 'chat-direct',
    name: '直聊助手',
    phase: 'reply',
    startedAt: NOW - 8_000,
    lastActivityAt: NOW - 500,
  },
]

describe('D152 · RunningBotAnchor cross-group sections & hover group name', () => {
  it('① renders all three section headers (当前群 / 其他群 / 直聊) for 3 cross-group items while keeping pill text unchanged', () => {
    const { container } = render(
      <RunningBotAnchor
        items={SAMPLE_ITEMS}
        currentGroupId="grp-a"
        now={NOW}
        onSelect={vi.fn()}
        t={t}
      />,
    )
    const trigger = container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')
    expect(trigger).not.toBeNull()
    expect(trigger!.textContent).toContain('运行中')
    expect(trigger!.textContent).toContain('3')

    fireEvent.click(trigger!)
    const secCurrent = container.querySelector('[data-running-anchor-section="current"]')
    const secOther = container.querySelector('[data-running-anchor-section="other"]')
    const secDirect = container.querySelector('[data-running-anchor-section="direct"]')
    expect(secCurrent?.textContent).toContain('当前群')
    expect(secOther?.textContent).toContain('其他群')
    expect(secDirect?.textContent).toContain('直聊')

    // Order in DOM: current -> other -> direct
    const sectionOrder = Array.from(container.querySelectorAll('[data-running-anchor-section]'))
      .map(el => el.getAttribute('data-running-anchor-section'))
    expect(sectionOrder).toEqual(['current', 'other', 'direct'])
  })

  it('② omits the "当前群" section header when current group has 0 running Bots', () => {
    const { container } = render(
      <RunningBotAnchor
        items={SAMPLE_ITEMS.filter(i => i.groupId !== 'grp-a')}
        currentGroupId="grp-a"
        now={NOW}
        onSelect={vi.fn()}
        t={t}
      />,
    )
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!)
    expect(container.querySelector('[data-running-anchor-section="current"]')).toBeNull()
    const sectionOrder = Array.from(container.querySelectorAll('[data-running-anchor-section]'))
      .map(el => el.getAttribute('data-running-anchor-section'))
    expect(sectionOrder).toEqual(['other', 'direct'])
  })

  it('③ exposes target group name on hover title and preserves keyboard navigation across sections', () => {
    const onSelect = vi.fn()
    const { container } = render(
      <RunningBotAnchor
        items={SAMPLE_ITEMS}
        currentGroupId="grp-a"
        now={NOW}
        onSelect={onSelect}
        t={t}
      />,
    )
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-running-anchor-trigger]')!)

    const rowOther = container.querySelector<HTMLButtonElement>('[data-running-anchor-row="chat-other"]')
    const rowCur = container.querySelector<HTMLButtonElement>('[data-running-anchor-row="chat-cur"]')
    const rowDirect = container.querySelector<HTMLButtonElement>('[data-running-anchor-row="chat-direct"]')
    expect(rowOther?.getAttribute('title')).toContain('发布评审群')
    expect(rowOther?.getAttribute('title')).toContain('验证官')
    expect(rowCur?.getAttribute('title')).toContain('当前群')
    expect(rowDirect?.getAttribute('title')).toContain('直聊')

    // ArrowDown from index 0 (chat-cur) -> index 1 (chat-other) -> Enter selects chat-other
    const popover = container.querySelector<HTMLDivElement>('[data-running-anchor-popover]')!
    fireEvent.keyDown(popover, { key: 'ArrowDown' })
    fireEvent.keyDown(popover, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]![0].chatId).toBe('chat-other')
  })
})
