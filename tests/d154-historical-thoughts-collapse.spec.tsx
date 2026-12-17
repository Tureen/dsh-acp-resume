// @vitest-environment jsdom
/**
 * D154 (2.1.8): Universal "last block = current" auto-collapse rule across thought AND tool blocks:
 * - Only the trailing block in a live timeline is "current" and expanded.
 * - As soon as ANY next step arrives (thought or tool or text), the previous step auto-collapses to 1 line.
 * - Settlement (`live: false`) folds all steps (no current step).
 * - Manually expanded historical steps stay open across updates & settlement (D105 single-expand).
 */
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{children}</button>
  ),
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code>{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div>{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-row="" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronRightOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  Input: (rest: Record<string, unknown>) => <input {...rest} />,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ anchor }: { anchor?: ReactNode }) => <div>{anchor}</div>,
  Modal: ({ open, children }: { open?: boolean; children?: ReactNode }) => open ? <div>{children}</div> : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  StateDot: () => <span />,
  Switch: () => <input type="checkbox" />,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre data-terminal-block="">{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (md: string) => md,
  languageForPath: () => 'text',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { TurnBlocks, type ViewBlock } from '../src/client/turn-blocks.tsx'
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

const thought = (text: string): ViewBlock => ({ kind: 'thought', text })
const fileTool = (id: string, path: string, status: 'in_progress' | 'completed' = 'completed', output?: string): ViewBlock => ({
  kind: 'tool',
  toolCallId: id,
  title: `File ${path}`,
  toolKind: 'read',
  status,
  rawInput: { path },
  ...(output === undefined ? {} : { content: [{ type: 'content', block: { type: 'text', text: output } }] }),
  startedAt: 1000,
  ...(status === 'completed' ? { endedAt: 1200 } : {}),
})
const replyText = (text: string): ViewBlock => ({ kind: 'text', text })

const rowBtn = (el: Element): HTMLElement => within(el as HTMLElement).getAllByRole('button')[0] as HTMLElement

afterEach(() => {
  cleanup()
})

describe('D154 · universal current-step auto-collapse (last block = current)', () => {
  it('① Thought -> File tool arrives: previous thought auto-collapses to 1 line with summary', () => {
    const view = render(<TurnBlocks blocks={[thought('First analysis of project binding.\nLine 2.')]} live active ungroupedProcess defaultExpandProcess t={t} />)
    expect(view.container.querySelector('[data-block="thought"] [data-thought-body]')).not.toBeNull()

    // File tool arrives next -> thought is no longer trailing -> auto-collapses!
    view.rerender(
      <TurnBlocks
        blocks={[
          thought('First analysis of project binding.\nLine 2.'),
          fileTool('tc-1', 'internal/server/handlers_session.go', 'in_progress', 'reading handlers_session.go...'),
        ]}
        live
        active
        ungroupedProcess
        defaultExpandProcess
        t={t}
      />,
    )
    const thoughtEl = view.container.querySelector('[data-block="thought"]')!
    expect(thoughtEl.querySelector('[data-thought-body]')).toBeNull()
    expect(thoughtEl.textContent).toContain(zh.turnThought)
    expect(thoughtEl.querySelector('[data-thought-summary]')?.textContent).toContain('First analysis')
  })

  it('② Thought -> Thought arrives: previous thought auto-collapses and new trailing thought auto-expands', () => {
    const view = render(<TurnBlocks blocks={[thought('Step 1 thought')]} live active ungroupedProcess defaultExpandProcess t={t} />)
    expect(view.container.querySelector('[data-block="thought"] [data-thought-body]')).not.toBeNull()

    view.rerender(<TurnBlocks blocks={[thought('Step 1 thought'), thought('Step 2 thought active')]} live active ungroupedProcess defaultExpandProcess t={t} />)
    const thoughts = [...view.container.querySelectorAll('[data-block="thought"]')]
    expect(thoughts).toHaveLength(2)
    expect(thoughts[0]!.querySelector('[data-thought-body]')).toBeNull()
    expect(thoughts[1]!.querySelector('[data-thought-body]')?.textContent).toContain('Step 2 thought active')
  })

  it('③ File -> File arrives: previous tool auto-collapses to 1 line while new trailing running tool expands', () => {
    const view = render(
      <TurnBlocks
        blocks={[fileTool('tc-1', 'a.go', 'in_progress', 'streaming a.go...')]}
        live
        active
        ungroupedProcess
        defaultExpandProcess
        t={t}
      />,
    )
    expect(view.container.querySelector('[data-tool-id="tc-1"]')?.textContent).toContain('streaming a.go...')

    view.rerender(
      <TurnBlocks
        blocks={[
          fileTool('tc-1', 'a.go', 'completed', 'done a.go'),
          fileTool('tc-2', 'b.go', 'in_progress', 'streaming b.go...'),
        ]}
        live
        active
        ungroupedProcess
        defaultExpandProcess
        t={t}
      />,
    )
    const t1 = view.container.querySelector('[data-tool-id="tc-1"]')!
    const t2 = view.container.querySelector('[data-tool-id="tc-2"]')!
    expect(t1.getAttribute('data-open')).toBeNull()
    expect(t2.getAttribute('data-open')).not.toBeNull()
    expect(t2.textContent).toContain('streaming b.go...')
  })

  it('④ Last block is a running tool: expands to show live output (both ungroupedProcess and defaultExpandProcess)', () => {
    const blocks: readonly ViewBlock[] = [
      thought('Planning command execution'),
      fileTool('tc-run', 'cmd.sh', 'in_progress', 'compiling module 1/3...'),
    ]
    for (const mode of [{ ungroupedProcess: true, defaultExpandProcess: true }, { ungroupedProcess: false, defaultExpandProcess: true }]) {
      const { container, unmount } = render(<TurnBlocks blocks={blocks} live active {...mode} t={t} />)
      expect(container.querySelector('[data-block="thought"] [data-thought-body]')).toBeNull()
      const runningTool = container.querySelector('[data-tool-id="tc-run"]')!
      expect(runningTool.getAttribute('data-open')).not.toBeNull()
      expect(runningTool.textContent).toContain('compiling module 1/3...')
      unmount()
    }
  })

  it('⑤ Settlement (live -> false) folds ALL steps (both thoughts and tools)', () => {
    const blocks: readonly ViewBlock[] = [
      thought('Step 1'),
      fileTool('tc-1', 'a.go', 'completed', 'output a'),
      thought('Step 2'),
      fileTool('tc-2', 'b.go', 'in_progress', 'output b'),
    ]
    const view = render(<TurnBlocks blocks={blocks} live active ungroupedProcess defaultExpandProcess t={t} />)
    expect(view.container.querySelector('[data-tool-id="tc-2"]')?.getAttribute('data-open')).not.toBeNull()

    // Settle turn -> ALL steps collapse
    const settled: readonly ViewBlock[] = [
      thought('Step 1'),
      fileTool('tc-1', 'a.go', 'completed', 'output a'),
      thought('Step 2'),
      fileTool('tc-2', 'b.go', 'completed', 'output b'),
      replyText('Final answer.'),
    ]
    view.rerender(<TurnBlocks blocks={settled} live={false} active={false} ungroupedProcess defaultExpandProcess t={t} />)
    for (const th of view.container.querySelectorAll('[data-block="thought"]')) {
      expect(th.querySelector('[data-thought-body]')).toBeNull()
    }
    for (const tl of view.container.querySelectorAll('[data-block="tool"]')) {
      expect(tl.getAttribute('data-open')).toBeNull()
    }
  })

  it('⑥ Manual expand persists across new steps & settlement and obeys D105 single-expand + zero animation', () => {
    const blocks: readonly ViewBlock[] = [
      thought('First historical thought'),
      fileTool('tc-1', 'a.go', 'completed', 'file content a'),
      thought('Current trailing thought'),
    ]
    const view = render(<TurnBlocks blocks={blocks} live active ungroupedProcess defaultExpandProcess t={t} />)
    const thoughts = (): HTMLElement[] => [...view.container.querySelectorAll('[data-block="thought"]')] as HTMLElement[]
    expect(thoughts()[0]!.querySelector('[data-thought-body]')).toBeNull()

    // Manually open 1st historical thought
    fireEvent.click(rowBtn(thoughts()[0]!))
    expect(thoughts()[0]!.querySelector('[data-thought-body]')?.textContent).toContain('First historical thought')

    // Turn settles -> manually opened 1st thought stays open, trailing thought collapses
    view.rerender(<TurnBlocks blocks={[...blocks, replyText('Done')]} live={false} active={false} ungroupedProcess defaultExpandProcess t={t} />)
    expect(thoughts()[0]!.querySelector('[data-thought-body]')?.textContent).toContain('First historical thought')
    expect(thoughts()[1]!.querySelector('[data-thought-body]')).toBeNull()

    // Manually open historical tool -> single-expand closes 1st thought and opens tool
    const tool1 = view.container.querySelector('[data-tool-id="tc-1"]')!
    fireEvent.click(rowBtn(tool1))
    expect(thoughts()[0]!.querySelector('[data-thought-body]')).toBeNull()
    expect(tool1.getAttribute('data-open')).not.toBeNull()

    // Zero CSS animation/transition
    for (const el of view.container.querySelectorAll<HTMLElement>('[data-block="thought"], [data-block="tool"]')) {
      expect(el.style.animation).toBe('')
      expect(el.style.transition).toBe('')
    }
  })
})
