// @vitest-environment jsdom
/**
 * D79 surface & semantic-token alignment tests:
 * - `ChatDetail` / `MainMonitor` root / `ChatsPanel` use `--dsw-alias-bg-base` (never `--dsw-alias-bg-layer-1` or literal hex/rgb);
 *   the `MainMonitor` rail uses DSH's sidebar fill `--dsw-specific-sidebar-fill` with a `bg-base` fallback (DESIGN-SYSTEM §四, 1.9.2),
 *   matching DSH main chat & dockkit right sidebar in both light and dark themes (`bg-base` < `card-fill` in dark).
 * - `FocalTurnCard` and `RunningWorkspace` drop the full-height `PanelCard` / `--dsw-alias-card-fill` grey shell and flow
 *   directly on `bg-base`, keeping only a thin left status rail when running/error/warn.
 * - `EarlierHistory` separates via `0.5px` hairline; historical `TurnRow` / `EventRow` use hairline dividers (no `PanelCard`).
 * - `PromptBrief` uses `--dsw-alias-card-fill` + `--dsw-alias-border-l2` over `bg-base`.
 * - Sidebar local small cards (`PanelCard`) keep `--dsw-alias-card-fill` + `0.5px solid var(--dsw-alias-border-l2)`.
 * - Preserves D49 (no sticky header) and D55/D56 (`still` dot gating).
 * @module dsh-acp-resume/tests/surface-d79.spec
 */

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => <button type="button" onClick={onClick}>{children}</button>,
  CodeBlock: () => null,
  CommandText: () => null,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => null,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div data-disclosure-row="">
      <button type="button" onClick={onToggle}>{title}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: () => null,
  IconApiOutlineRegular: () => null,
  IconArchiveOutlineRegular: () => null,
  IconBrowseOutlineRegular: () => null,
  IconChevronDownOutlineRegular: () => null,
  IconChevronUpOutlineRegular: () => null,
  IconEditOutlineRegular: () => null,
  IconEllipsisOutlineRegular: () => null,
  IconGlobeOutlineRegular: () => null,
  IconLayersOutlineRegular: () => null,
  IconRefreshOutlineRegular: () => null,
  IconSearchOutlineRegular: () => null,
  IconSettingsOutlineRegular: () => null,
  IconSlidersTwoOutlineRegular: () => null,
  IconSparkleRegular: () => null,
  IconStopFillRegular: () => null,
  IconThinkOutlineRegular: () => null,
  IconWarningOutlineRegular: () => null,
  ImageLightbox: () => null,
  Input: () => null,
  JsonTree: () => null,
  MarkdownText: ({ text }: { text: string }) => <span>{text}</span>,
  Menu: ({ anchor }: { anchor?: ReactNode }) => <>{anchor}</>,
  Modal: () => null,
  PathLabel: () => null,
  Pill: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TerminalBlock: () => null,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => undefined,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { ChatsPanel } from '../src/client/ChatsPanel.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { CARD_BORDER, CARD_SURFACE, PanelCard } from '../src/client/panel-chrome.tsx'
import { PromptBrief } from '../src/client/prompt-brief.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { ChatsSnapshot, DetailSnapshot, DetailSource, EventItem, FeatureStore, PanelChat, RunningItem, TurnItem } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) =>
  Object.entries(params ?? {}).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), zh[key] as string)

const NOW = 1_700_000_000_000
const LITERAL_COLOR = /#[0-9a-f]{3,8}\b|\brgba?\(/i

const READY_FEATURE_VIEW = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' },
}
const READY_FEATURES: FeatureStore = {
  getSnapshot: () => READY_FEATURE_VIEW,
  subscribe: () => () => {},
  refresh: async () => {},
}

function makeChat(overrides: Partial<PanelChat> = {}): PanelChat {
  return {
    chatId: 'chat-d79',
    remoteSessionId: 'rem-d79',
    cwd: '/repo',
    active: true,
    lastActive: NOW,
    ownerSessionId: 'session-owner-1',
    turnCount: 3,
    ...overrides,
  }
}

function makeDetailSource(snapshot: DetailSnapshot): DetailSource {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => { throw new Error('unused') },
  }
}

afterEach(() => { cleanup() })

describe('D79 surface alignment (bg-base, de-boxed detail flow, semantic tokens)', () => {
  it('renders ChatDetail root/header on bg-base and de-boxes continuous turn rows and EventRow', () => {
    const entries: (TurnItem | EventItem)[] = [
      { kind: 'turn', seq: 1, startedAt: NOW - 30_000, at: NOW - 25_000, message: 'Q1', output: 'A1', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false },
      { kind: 'event', seq: 2, event: 'session-lost', at: NOW - 20_000 },
      { kind: 'turn', seq: 3, startedAt: NOW - 10_000, at: NOW - 5_000, message: 'Q3', output: 'A3', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false },
    ]
    const source = makeDetailSource({ status: 'ready', chat: makeChat(), entries, total: 3, fetchedAt: NOW })
    const { container } = render(<ChatDetailBody chatId="chat-d79" source={source} tabVisible t={t} />)

    const root = container.querySelector('section[data-chat-id="chat-d79"]') as HTMLElement
    const header = root.querySelector('header') as HTMLElement
    expect(root.style.background).toBe('var(--dsw-alias-bg-base)')
    expect(header.style.background).toBe('var(--dsw-alias-bg-base)')
    expect(header.style.position).not.toBe('sticky')
    expect(root.style.background).not.toMatch(LITERAL_COLOR)

    // Continuous flow renders all turns chronologically directly on bg-base without PanelCard or 3px rail (D79 / D84 / D101-D).
    expect(container.querySelector('[data-earlier]')).toBeNull()
    const turn3 = container.querySelector('[data-turn-row="3"]') as HTMLElement
    expect(turn3).not.toBeNull()
    expect(turn3.querySelector('[data-panel-card]')).toBeNull()
    expect(turn3.querySelector('[data-rail]')).toBeNull()
    const turn1 = container.querySelector('[data-turn-row="1"]') as HTMLElement
    expect(turn1).not.toBeNull()
    expect(turn1.querySelector('[data-panel-card]')).toBeNull()
    const eventRow = container.querySelector('[data-event="session-lost"] [data-event-row]') as HTMLElement
    expect(eventRow.style.background).toBe('transparent')
    expect(eventRow.style.borderLeft).toBe('')
    expect(eventRow.querySelector('[data-dot="warning"]')).not.toBeNull()
    expect(eventRow.style.borderBottom).toBe('0.5px solid var(--dsw-alias-border-l1)')
  })

  it('de-boxes RunningWorkspace so live turns flow on bg-base with StateDot and zero 3px left rail (D79 / D84)', () => {
    const running: RunningItem = { kind: 'running', startedAt: NOW - 4_000, message: 'Run audit' }
    const source = makeDetailSource({
      status: 'ready',
      chat: makeChat({ inFlight: { chatId: 'chat-d79', message: 'Run audit', startedAt: running.startedAt } }),
      entries: [running],
      total: 0,
      fetchedAt: NOW,
    })
    const { container } = render(<ChatDetailBody chatId="chat-d79" source={source} tabVisible t={t} />)

    const live = container.querySelector('[data-live-section]') as HTMLElement
    expect(live.querySelector('[data-panel-card]')).toBeNull()
    expect(live.querySelector('[data-rail]')).toBeNull()
    const body = live.querySelector('[data-live-body]') as HTMLElement
    expect(body.style.background).toBe('transparent')
    expect(body.style.background).not.toContain('card-fill')
    expect(body.style.borderRadius).toBe('')
    expect(body.style.borderTop).toBe('')
    expect(body.style.borderLeft).toBe('')
    expect(live.querySelector('[data-dot="ongoing"]')).not.toBeNull()
  })

  it('renders PromptBrief with card-fill and border-l2 semantic tokens (never bg-layer-2 or literal colors)', () => {
    const { container } = render(<PromptBrief text="Inspect D79 tokens" open={false} mode="history" t={t} />)
    const brief = container.querySelector('[data-prompt-brief]') as HTMLElement
    expect(brief.style.background).toBe('var(--dsw-alias-card-fill)')
    expect(brief.style.borderColor).toBe('var(--dsw-alias-border-l2)')
    expect(brief.style.background).not.toContain('bg-layer-2')
    expect(brief.style.background).not.toMatch(LITERAL_COLOR)
  })

  it('aligns MainMonitor root/rail and ChatsPanel root to bg-base while keeping local PanelCards at card-fill + 0.5px border-l2', () => {
    const chat = makeChat()
    const chatsSnapshot: ChatsSnapshot = { status: 'ready', chats: [chat], fetchedAt: NOW }
    const detailSource = makeDetailSource({
      status: 'ready',
      chat,
      entries: [{ kind: 'turn', seq: 1, startedAt: NOW - 5_000, at: NOW, message: 'Q', output: 'A', messageMore: false, outputMore: false, stopReason: 'completed', freshSession: false }],
      total: 1,
      fetchedAt: NOW,
    })

    const monitor = render(
      <MainMonitor
        features={READY_FEATURES}
        useChats={selector => selector(chatsSnapshot)}
        sourceFor={() => detailSource}
        t={t}
      />,
    )
    const monitorRoot = monitor.container.querySelector('[data-acp-main-monitor]') as HTMLElement
    const monitorRail = monitor.container.querySelector('[data-monitor-list]') as HTMLElement
    expect(monitorRoot.style.background).toBe('var(--dsw-alias-bg-base)')
    // DESIGN-SYSTEM §四 (1.9.2): the workbench rail is a sidebar and takes DSH's own sidebar fill, falling back to
    // bg-base where the token is undefined. Root and detail stay on bg-base (D79 intent unchanged).
    expect(monitorRail.style.background).toBe('var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base))')
    expect(monitorRail.style.borderRight).toBe('0.5px solid var(--dsw-alias-border-l2)')
    expect(monitor.container.querySelector('[data-turn-row="1"] [data-panel-card]')).toBeNull()
    cleanup()

    const panel = render(
      <ChatsPanel
        features={READY_FEATURES}
        useChats={selector => selector(chatsSnapshot)}
        useTabInfo={() => ({ tab: { contentId: '', visible: true, actions: { openResource: () => {}, close: () => {} } } })}
        currentSessionId="session-owner-1"
        refresh={() => {}}
        close={async () => {}}
        purge={async () => ({})}
        t={t}
      />,
    )
    const panelRoot = panel.container.querySelector('section') as HTMLElement
    expect(panelRoot.style.background).toBe('var(--dsw-alias-bg-base)')
    const localCard = panel.container.querySelector('[data-chat-id="chat-d79"] [data-panel-card]') as HTMLElement
    expect(localCard).not.toBeNull()
    expect(localCard.style.background).toBe(CARD_SURFACE)
    expect(localCard.style.border).toBe(CARD_BORDER)
    expect(CARD_BORDER).toBe('0.5px solid var(--dsw-alias-border-l2)')
    expect(CARD_SURFACE).toBe('var(--dsw-alias-card-fill)')
    cleanup()

    const standaloneCard = render(<PanelCard>item</PanelCard>)
    const el = standaloneCard.container.firstElementChild as HTMLElement
    expect(el.style.border).toBe('0.5px solid var(--dsw-alias-border-l2)')
    expect(el.style.background).toBe('var(--dsw-alias-card-fill)')
  })
})
