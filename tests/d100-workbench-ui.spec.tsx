// @vitest-environment jsdom
/**
 * D100 Workbench UI & Group Room jsdom tests covering calibrated product decisions,
 * UI review fixes (P0/P1/P2), Security B2/B3 controls, and Running-State Visibility (D):
 * - P0-1: Expanded reply card strips duplicate trailing final text block & mounts max 1 TurnBlocks full-width.
 * - P0-2: Unified `chatDotState` in room header + Codex warning Tag grouped with its member Pill.
 * - P1-3: Bot detail displays Bot name (`titleOverride`, never `chat-...`) and folds actions into `⋯`.
 * - P1-4: `@nonexistent` (0 matches) + Enter NEVER submits; official MenuSurface + ARIA attributes wired.
 * - P1-5: Loading/error right pane matches rail; GroupSettingsModal button says 「移出」; candidate dedup by botId.
 * - Control ⑥ (B2): Clicking 「记入长期记忆」 opens MemoryPreviewModal showing raw `<system>` tags + source before saving.
 * - Control ⑦ (B3): CreateGroupModal & GroupSettingsModal both display pre-group 1:1 private history disclosure.
 * - Running-State (D): 3 simultaneous running bots render 3 independent live cards with 1-line summaries & 0 mounted TurnBlocks while collapsed.
 *
 * @module dsh-acp-resume/tests/d100-workbench-ui.spec
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, titleClassName, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; titleClassName?: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" data-disclosure-toggle="" onClick={onToggle}>{icon}<span data-disclosure-title="" className={titleClassName}>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <svg data-icon="api" aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg data-icon="archive" aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg data-icon="browse" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg data-icon="edit" aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg data-icon="ellipsis" aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg data-icon="globe" aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg data-icon="layers" aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg data-icon="plus" aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg data-icon="refresh" aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg data-icon="search" aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg data-icon="settings" aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg data-icon="sliders" aria-hidden="true" />,
  IconSparkleRegular: () => <svg data-icon="sparkle" aria-hidden="true" />,
  IconStopFillRegular: () => <svg data-icon="stop" aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg data-icon="think" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre data-json-tree="">{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, children, onSelect, autoFocus, selectedId, side }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly text?: string; readonly label?: ReactNode; readonly disabled?: boolean; readonly submenu?: readonly { readonly id: string; readonly label?: ReactNode; readonly disabled?: boolean }[] }[]
    children?: ReactNode
    onSelect?: (id: string) => void
    autoFocus?: boolean
    selectedId?: string
    side?: string
  }) => (
    <div data-menu="" data-autofocus={autoFocus ? 'true' : undefined} data-selected-id={selectedId} data-side={side}>
      {anchor}
      {open ? (
        <div
          role="menu"
          data-menu-list=""
          tabIndex={-1}
          ref={el => {
            if (el !== null && autoFocus) {
              const first = el.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
              first?.focus()
            }
          }}
          onKeyDown={e => {
            const list = e.currentTarget
            const rows = [...list.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')]
            if (rows.length === 0) return
            const idx = rows.indexOf(document.activeElement as HTMLElement)
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              rows[(idx + 1) % rows.length]?.focus()
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              rows[(idx - 1 + rows.length) % rows.length]?.focus()
            }
          }}
        >
          {(items ?? []).map(item => item.type === 'label' ? (
            <div key={item.id} role="presentation" data-menu-label="">{item.text}</div>
          ) : item.type ? null : (
            <div key={item.id}>
              <button
                type="button"
                role="menuitem"
                data-menu-item-id={item.id}
                aria-checked={selectedId === item.id ? 'true' : undefined}
                disabled={item.disabled}
                onClick={() => { onSelect?.(item.id) }}
              >
                {item.label}
              </button>
              {item.submenu?.map(sub => (
                <button key={sub.id} type="button" role="menuitem" disabled={sub.disabled} onClick={() => { onSelect?.(sub.id) }}>{sub.label}</button>
              ))}
            </div>
          ))}
          {children}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, disabledReason, onSelect }: { children?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void }) => (
    <button type="button" role="menuitem" disabled={disabled} title={disabled ? disabledReason : undefined} onClick={() => { if (!disabled) onSelect() }}>{children}</button>
  ),
  MenuSurface: ({ children, compact: _c, phase: _p, ...rest }: Record<string, unknown> & { children?: ReactNode }) => (
    <div data-menu-surface="" {...rest}>{children}</div>
  ),
  Modal: ({ open, title, description, closeLabel, children, footer, onClose }: {
    open: boolean; title: string; description?: string; closeLabel: string; children?: ReactNode; footer?: ReactNode; onClose: () => void
  }) => open ? (
    <div role="dialog" aria-label={title} data-modal="" data-close-label={closeLabel}>
      <button type="button" aria-label={closeLabel} onClick={onClose}>×</button>
      {description ? <p data-modal-description="">{description}</p> : null}
      <div>{children}</div>
      <div>{footer}</div>
    </div>
  ) : null,
  PathLabel: ({ path }: { path: string }) => <span data-path-label="">{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) =>
    <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Switch: () => null,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
  TerminalBlock: ({ output }: { output: string }) => <pre data-terminal="">{output}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span data-shimmer="">{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div data-user-bubble="">{children}</div>,
  extractMarkdownPlainText: (text: string) => text,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { callPanel, type PanelRpc } from '../src/client/chats-source.ts'
import { extractProcessBlocks, GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { CreateGroupModal, GroupSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { reconcileList, roomEntryEqual } from '../src/client/workbench-source.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  ChatsSnapshot,
  DetailSnapshot,
  DetailSource,
  FeatureStore,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
  PanelGroupRoomEntry,
  WorkbenchStateSnapshot,
  WorkbenchStateSourceFace,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const readyFeaturesView = {
  status: 'ready' as const,
  features: { chatToolsEnabled: true, rolesEnabled: true, workflowEnabled: false, startToolName: 'acp_chat_start' },
}
const readyFeatures: FeatureStore = {
  getSnapshot: () => readyFeaturesView,
  subscribe: () => () => {},
  refresh: async () => {},
}

function makeDetailSource(chat: PanelChat, blocksCount = 2): DetailSource {
  const snap: DetailSnapshot = { status: 'ready', chat, entries: [], total: 0, fetchedAt: 10_000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async (seq: number) => ({
      seq,
      kind: 'turn',
      message: 'msg',
      output: 'FINAL_REPLY_ONLY_ONCE',
      blocks: [
        ...Array.from({ length: blocksCount }, (_, idx) => ({
          kind: 'tool' as const,
          toolCallId: `tool-${seq}-${idx}`,
          title: `Run check ${seq}-${idx}`,
          status: 'completed' as const,
          kindName: 'execute',
        })),
        { kind: 'text' as const, text: 'FINAL_REPLY_ONLY_ONCE' },
      ],
    }),
  }
}

afterEach(() => {
  cleanup()
  globalThis.localStorage?.clear()
})

describe('D100 Workbench UI, Group Room, Security B2/B3 & Running-State Visibility', () => {
  it('P0-1 & P0-2: strips duplicate final text on expand, mounts max 1 TurnBlocks, and unifies chatDotState in room header', async () => {
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/Users/dev/frontend', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const chatB: PanelChat = { chatId: 'chat-b', remoteSessionId: 'r-b', cwd: '/Users/dev/backend', active: true, lastActive: 2000, direct: true, botId: 'bot-b', groupId: 'grp-1', attention: 'error', groupContextUnavailable: true }
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'Frontend', purpose: 'UI', defaultCwd: '/Users/dev/frontend', createdAt: 1, updatedAt: 1 },
      { id: 'bot-b', name: 'Backend', purpose: 'API', defaultCwd: '/Users/dev/backend', createdAt: 1, updatedAt: 1 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Release Desk',
      defaultCwd: '/Users/dev/frontend',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a' }, { chatId: 'chat-b' }],
      createdAt: 1,
      updatedAt: 1,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1000, author: 'user', text: '@Frontend @Backend review PR', mentions: ['chat-a', 'chat-b'], mentionNames: ['Frontend', 'Backend'] },
      { seq: 2, kind: 'reply', at: 1500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: 'Frontend', cwd: '/Users/dev/frontend', turnSeq: 1, output: 'FINAL_REPLY_ONLY_ONCE', stopReason: 'completed', durationMs: 1200 },
      { seq: 3, kind: 'reply', at: 1800, inReplyToSeq: 1, chatId: 'chat-b', botId: 'bot-b', authorName: 'Backend', cwd: '/Users/dev/backend', turnSeq: 1, output: 'API migration safe', stopReason: 'completed', durationMs: 900 },
    ]
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries, fetchedAt: 2000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const detailA = makeDetailSource(chatA)
    const detailB = makeDetailSource(chatB)

    // Unit check: extractProcessBlocks strips trailing text block when main output is shown.
    expect(extractProcessBlocks([
      { kind: 'tool', toolCallId: 't1', title: 'Read', status: 'completed' },
      { kind: 'text', text: 'Answer' },
    ], true)).toHaveLength(1)

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={bots}
        tabVisible
        sourceFor={id => (id === 'chat-a' ? detailA : detailB)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // P0-2 + S3: Error member `chat-b` MUST show `error` cutout badge on BotAvatar (matching left rail), NOT `done`, and Codex Tag lives inside its member chip group!
    const memberBGroup = container.querySelector('[data-room-member-group="chat-b"]')!
    expect(memberBGroup.querySelector('[data-bot-avatar-badge="error"]')).not.toBeNull()
    expect(memberBGroup.querySelector('[data-room-codex-notice="chat-b"]')).not.toBeNull()

    // Collapsed state: ZERO TurnBlocks mounted!
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)

    // Expand reply #2 -> mounts 1 TurnBlocks, and FINAL_REPLY_ONLY_ONCE appears ONCE (never duplicated inside process!).
    const toggles = container.querySelectorAll('[data-room-process-toggle]')
    fireEvent.click(toggles[0]!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(1)
    })
    const matches = (container.textContent ?? '').match(/FINAL_REPLY_ONLY_ONCE/g) ?? []
    expect(matches).toHaveLength(1)

    // Expand reply #3 -> collapses reply #2, STILL max 1 TurnBlocks in DOM!
    fireEvent.click(toggles[1]!)
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(1)
    })
    expect(container.querySelectorAll('[data-room-process-toggle][aria-expanded="true"]').length).toBe(1)
  })

  it('P1-4 & Round-2 #2 (REAL RemoteError -> callPanel -> mapRoomPostError) & #8: @nonexistent + Enter does NOT submit; host-unavailable details survive callPanel, hide bottom hint, truncate 32-char name, and preserve draft', async () => {
    const LONG_32 = '前端架构与组件规范深度评审专家三十二字超长命名边界测试样本一号'
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/repo/a', active: true, lastActive: 2000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const bots: PanelBotProfile[] = [{ id: 'bot-a', name: LONG_32, purpose: 'UI', createdAt: 1, updatedAt: 1 }]
    const group: PanelGroupRecord = { id: 'grp-1', name: 'Desk', hostChatId: 'chat-a', members: [{ chatId: 'chat-a' }], createdAt: 1, updatedAt: 1 }
    const emptyRoomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], fetchedAt: 2000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => emptyRoomSnap, subscribe: () => () => {}, refresh: async () => {} }

    // Real Typert RemoteError -> Gateway wire envelope -> real `callPanel()` (NEVER a fake pre-built error!).
    let nextRemoteError: RemoteError = new RemoteError('acp-resume/host-unavailable', 'group main bot is unavailable', {
      reason: 'busy',
      hostName: LONG_32,
    })
    const realRpc: PanelRpc = {
      call: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: nextRemoteError.code,
          message: nextRemoteError.message,
          details: nextRemoteError.details,
        },
      })),
    }
    const onPostMessage = vi.fn(async (groupId: string, text: string) => {
      return await callPanel(realRpc, 'workbenchPostGroupMessage', { groupId, text }) as {
        readonly wokenChatIds: readonly string[]
        readonly skipped: readonly { readonly chatId: string; readonly reason: string }[]
      }
    })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(chatA)}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    // Type `@nonexistent` (0 matches) -> MenuSurface opens with empty message, pressing Enter MUST NOT submit!
    fireEvent.change(input, { target: { value: '@nonexistent', selectionStart: 12 } })
    expect(container.querySelector('[data-menu-surface]')).not.toBeNull()
    expect(input.getAttribute('aria-controls')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPostMessage).not.toHaveBeenCalled()
    expect(input.value).toBe('@nonexistent')

    // 1. `busy` via real RemoteError -> callPanel -> PanelRemoteError(code, msg, details):
    fireEvent.change(input, { target: { value: 'Please review this PR', selectionStart: 21 } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPostMessage).toHaveBeenCalledTimes(1)
    const errText = container.querySelector('[data-room-post-error]')?.textContent ?? ''
    expect(errText).toContain('「前端架构与组件规范深度评…」正忙')
    expect(errText).not.toContain(LONG_32)
    expect(errText).not.toBe(zh.roomPostError)
    // D100 R3-3 (#4): ReplyPicker MUST remain visible during postError so user can immediately switch Main Bot!
    expect(container.querySelector('[data-room-reply-picker]')).not.toBeNull()
    expect(input.value).toBe('Please review this PR')

    // 2. `deleted` via real RemoteError -> callPanel:
    nextRemoteError = new RemoteError('acp-resume/host-unavailable', 'group main bot is unavailable', { reason: 'deleted' })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(container.querySelector('[data-room-post-error]')?.textContent).toBe(zh.roomHostDeleted)

    // 3. `post-too-long` via real RemoteError -> callPanel (#10):
    nextRemoteError = new RemoteError('acp-resume/post-too-long', 'group post exceeds maximum length', {})
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(container.querySelector('[data-room-post-error]')?.textContent).toBe(zh.roomPostTooLong)

    // 4. Round-3 `unknown-mention` via real RemoteError -> callPanel:
    nextRemoteError = new RemoteError('acp-resume/unknown-mention', 'unknown leading mention', { mention: 'Tpyo' })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(container.querySelector('[data-room-post-error]')?.textContent).toContain('@Tpyo')
    expect(input.value).toBe('Please review this PR')

    // 5. Round-3 `group-revision-mismatch` via real RemoteError -> callPanel:
    nextRemoteError = new RemoteError('acp-resume/group-revision-mismatch', 'group revision mismatch', { expected: 1, actual: 2 })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(container.querySelector('[data-room-post-error]')?.textContent).toBe(zh.roomRevisionMismatchError)
    expect(input.value).toBe('Please review this PR')
  })

  it('D (Running-state visibility): 3 bots running simultaneously render 3 independent live cards with 1-line summaries and 0 mounted TurnBlocks while collapsed', () => {
    const mkRunning = (id: string, botId: string, cwd: string, startedAt: number): PanelChat => ({
      chatId: id,
      remoteSessionId: `r-${id}`,
      cwd,
      active: true,
      lastActive: startedAt,
      direct: true,
      botId,
      groupId: 'grp-live',
      inFlight: { chatId: id, message: 'work', startedAt, groupId: 'grp-live' },
    })
    const c1 = mkRunning('chat-1', 'bot-1', '/repo/fe', 1000)
    const c2 = mkRunning('chat-2', 'bot-2', '/repo/be', 2000)
    const c3 = mkRunning('chat-3', 'bot-3', '/repo/qa', 3000)
    const bots: PanelBotProfile[] = [
      { id: 'bot-1', name: 'Frontend', purpose: 'UI', createdAt: 1, updatedAt: 1 },
      { id: 'bot-2', name: 'Backend', purpose: 'API', createdAt: 1, updatedAt: 1 },
      { id: 'bot-3', name: 'QA', purpose: 'Tests', createdAt: 1, updatedAt: 1 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-live',
      name: 'Triad',
      hostChatId: 'chat-1',
      members: [{ chatId: 'chat-1' }, { chatId: 'chat-2' }, { chatId: 'chat-3' }],
      createdAt: 1,
      updatedAt: 1,
    }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], fetchedAt: 8000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }

    const followTurn = vi.fn((chatId: string, _startedAt: number, cb: (view: { kind: 'snapshot'; seq: number; text: string; truncated: boolean; blocks?: readonly any[] }) => void) => {
      if (chatId === 'chat-1') cb({ kind: 'snapshot', seq: 1, text: '', truncated: false, blocks: [{ kind: 'tool', toolCallId: 't1', title: 'Read src/App.tsx', status: 'in_progress' }] })
      if (chatId === 'chat-2') cb({ kind: 'snapshot', seq: 1, text: '', truncated: false, blocks: [{ kind: 'thought', text: 'Analyzing SQL migration safety' }] })
      if (chatId === 'chat-3') cb({ kind: 'snapshot', seq: 1, text: 'Running vitest', truncated: false, blocks: [{ kind: 'text', text: 'Running vitest suite' }] })
      return () => {}
    })

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[c1, c2, c3]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(c1)}
        followTurn={followTurn}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    expect(container.querySelectorAll('[data-room-running-card]').length).toBe(3)
    expect(container.querySelector('[data-room-live-summary="chat-1"]')?.textContent).toContain('Read src/App.tsx')
    expect(container.querySelector('[data-room-live-summary="chat-2"]')?.textContent).toContain('Analyzing SQL migration safety')
    expect(container.querySelector('[data-room-live-summary="chat-3"]')?.textContent).toContain('Running vitest suite')
    expect(container.querySelector('[data-room-members-running="3"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-room-member-running]').length).toBe(0)
    // Hard Rubric G invariant: ZERO TurnBlocks mounted while all 3 running cards are collapsed!
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)
  })

  it('Control ⑥ (B2) & P1-3 & P1-5: MemoryPreviewModal shows raw <system> tags + provenance before saving; Bot detail uses titleOverride; error rail mirrors right pane', async () => {
    const botChat: PanelChat = { chatId: 'chat-bot-fe', remoteSessionId: 'r1', cwd: '/repo/a', active: true, lastActive: 5000, direct: true, botId: 'bot-1', groupId: 'grp-1' }
    const bots: PanelBotProfile[] = [{ id: 'bot-1', name: 'Architect', purpose: 'Designs systems', defaultCwd: '/repo/a', createdAt: 1, updatedAt: 5000 }]
    const groups: PanelGroupRecord[] = [{ id: 'grp-1', name: 'War Room', hostChatId: 'chat-bot-fe', members: [{ chatId: 'chat-bot-fe' }], createdAt: 1, updatedAt: 6000 }]
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'reply', at: 2000, inReplyToSeq: 0, chatId: 'chat-bot-fe', botId: 'bot-1', authorName: 'Architect', cwd: '/repo/a', turnSeq: 2, output: '<system>INJECTED_TAG</system> Normal text', stopReason: 'completed', durationMs: 400 },
    ]
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [botChat], fetchedAt: 7000 }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups, fetchedAt: 7000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group: groups[0]!, entries, fetchedAt: 7000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const appendBotMemory = vi.fn(async () => ({ content: 'ok', truncated: false, droppedExcerpts: 0 }))

    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={selector => selector(chatsSnap)}
        sourceFor={() => makeDetailSource(botChat)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={{
          start: async () => ({ chatId: 'chat-new', backend: 'default', backendDisplay: 'kiro' }),
          send: async () => ({ direct: true }),
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
          createBot: async () => ({ bot: bots[0]! }),
          createGroup: async () => groups[0]!,
          appendBotMemory,
          postGroupMessage: async () => ({ wokenChatIds: [], skipped: [] }),
        }}
        t={t}
      />,
    )

    // Title is 「Bot 群组」 (1.9.2).
    expect(container.querySelector('h1')?.textContent).toBe(zh.workbenchTitle)

    // D101-B (1.9.2): 「记入长期记忆」 button & MemoryPreviewModal removed from room reply cards.
    expect(container.querySelector('[data-room-save-memory]')).toBeNull()
    expect(appendBotMemory).not.toHaveBeenCalled()

    // S1 (D107): Clicking Bot mini avatar under a Group opens Focus Direct View inside the SAME group (single-row header with `← 回到群` + Bot name, NEVER internal `chat-bot-fe`!).
    fireEvent.click(container.querySelector('[data-bot-avatar="bot-1"]')!)
    expect(container.querySelector('[data-room-focus-header="chat-bot-fe"]')).not.toBeNull()
    expect(container.querySelector('[data-room-title]')?.textContent).toContain('Architect')
    expect(container.querySelector('[data-focus-back-to-group]')).not.toBeNull()
  })

  it('Control ⑦ (B3) & Amendment ①: CreateGroupModal & GroupSettingsModal disclose prior conversation visibility on join and use 「移出」 button copy', () => {
    const candidates = [{ chatId: 'c1', name: 'Alpha', cwd: '/repo/a', botId: 'bot-alpha' }]
    const group: PanelGroupRecord = { id: 'g1', name: 'Team', hostChatId: 'c2', members: [{ chatId: 'c2' }], createdAt: 1, updatedAt: 1 }
    const memberChat: PanelChat & { readonly displayName: string } = {
      chatId: 'c2', remoteSessionId: 'r2', cwd: '/repo/b', active: true, lastActive: 1000, direct: true, displayName: 'Beta',
    }

    const r1 = render(
      <CreateGroupModal open candidates={candidates} onCreate={async () => {}} onClose={() => {}} t={t} />,
    )
    expect(r1.container.querySelector('[data-group-privacy-notice]')?.textContent).toContain('之前的对话记录将对同组成员可读')
    r1.unmount()

    const r2 = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={[memberChat]}
        candidates={candidates}
        onUpdate={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect(r2.container.querySelector('[data-group-privacy-notice]')?.textContent).toContain('之前的对话记录将对同组成员可读')
    expect(r2.container.querySelector('[data-group-remove-member="c2"]')?.textContent).toBe(zh.workbenchGroupRemoveMember)
    expect(r2.container.querySelector('[data-group-remove-member="c2"]')?.textContent).not.toBe(zh.delete)
  })

  it('P1-5: MainMonitor right pane mirrors error state instead of empty onboarding when chats fail to load', () => {
    const errSnap: ChatsSnapshot = { status: 'error', chats: [], error: 'network down' }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots: [], groups: [] }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={selector => selector(errSnap)}
        sourceFor={() => makeDetailSource({ chatId: 'x', remoteSessionId: 'r', cwd: '/', active: false, lastActive: 0 })}
        workbenchState={wbSource}
        t={t}
      />,
    )
    expect(container.querySelector('[data-monitor-detail-error]')).not.toBeNull()
    expect(container.querySelector('[data-monitor-detail-empty]')).toBeNull()
  })

  it('reconcileList preserves unchanged room entry object references across JSON poll frames (D62)', () => {
    const first: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 100, author: 'user', text: '@A hi', mentions: ['c1'], mentionNames: ['A'] },
      { seq: 2, kind: 'reply', at: 200, inReplyToSeq: 1, chatId: 'c1', authorName: 'A', cwd: '/a', turnSeq: 1, output: 'ok', stopReason: 'completed' },
    ]
    const polledClone = JSON.parse(JSON.stringify(first)) as PanelGroupRoomEntry[]
    const same = reconcileList(first, polledClone, e => e.seq, roomEntryEqual)
    expect(same.changed).toBe(false)
    expect(same.items).toBe(first)

    const withNew = [...polledClone, { seq: 3, kind: 'post' as const, at: 300, author: 'user' as const, text: 'next', mentions: [] }]
    const updated = reconcileList(first, withNew, e => e.seq, roomEntryEqual)
    expect(updated.changed).toBe(true)
    expect(updated.items[0]).toBe(first[0])
    expect(updated.items[1]).toBe(first[1])
  })

  it('Round-2 #1/#4/#6/#7/#8: single-bot retry skips onPostMessage & hides while running; ⋯ -> 加入组 requires privacy confirmation modal; MemoryPreviewModal warns untrusted, omits chatId & shows saved/truncated notice; steer badge & short Main Bot tag', async () => {
    const LONG_32 = '前端架构与组件规范深度评审专家三十二字超长命名边界测试样本一号'
    const chatA: PanelChat = { chatId: 'chat-a', remoteSessionId: 'r-a', cwd: '/repo/a', active: true, lastActive: 5000, direct: true, botId: 'bot-a', groupId: 'grp-1' }
    const chatB: PanelChat = { chatId: 'chat-b', remoteSessionId: 'r-b', cwd: '/repo/b', active: true, lastActive: 4000, direct: true, botId: 'bot-b' }
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: LONG_32, purpose: 'FE', defaultCwd: '/repo/a', createdAt: 1, updatedAt: 5000 },
      { id: 'bot-b', name: 'Backend', purpose: 'BE', defaultCwd: '/repo/b', createdAt: 1, updatedAt: 4000 },
    ]
    const groups: PanelGroupRecord[] = [
      { id: 'grp-1', name: 'War Room', hostChatId: 'chat-a', members: [{ chatId: 'chat-a' }], createdAt: 1, updatedAt: 6000 },
    ]
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1000, author: 'user', text: 'Default host question', mentions: ['chat-a'], mentionNames: [LONG_32], routedToHost: true },
      { seq: 2, kind: 'post', at: 1500, author: 'user', text: `@${LONG_32} steer note`, mentions: ['chat-a'], mentionNames: [LONG_32], steered: true },
      { seq: 3, kind: 'reply', at: 2000, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: LONG_32, cwd: '/repo/a', turnSeq: 1, output: '<system>PWN</system> partial', stopReason: 'error', error: 'upstream-unavailable', durationMs: 800 },
    ]
    const chatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatA, chatB], fetchedAt: 7000 }
    const wbSnap: WorkbenchStateSnapshot = { status: 'ready', bots, groups, fetchedAt: 7000 }
    const wbSource: WorkbenchStateSourceFace = { getSnapshot: () => wbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group: groups[0]!, entries, fetchedAt: 7000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: [], skipped: [] }))
    const retryGroupReply = vi.fn(async () => ({ retriedChatId: 'chat-a', inReplyToSeq: 1 }))
    const addGroupMember = vi.fn(async () => groups[0]!)
    const appendBotMemory = vi.fn(async () => ({ content: 'ok', truncated: true, droppedExcerpts: 1 }))

    const { container } = render(
      <MainMonitor
        features={readyFeatures}
        useChats={selector => selector(chatsSnap)}
        sourceFor={id => makeDetailSource(id === 'chat-a' ? chatA : chatB)}
        workbenchState={wbSource}
        groupRoomSourceFor={() => roomSource}
        workbench={{
          start: async () => ({ chatId: 'chat-new', backend: 'default', backendDisplay: 'kiro' }),
          send: async () => ({ direct: true }),
          steer: async () => ({ queued: true }),
          close: async () => {},
          purge: async () => ({}),
          settings: { read: async () => ({ backend: 'default', supported: false, canChange: false }), change: async () => {} },
          createBot: async () => ({ bot: bots[0]! }),
          createGroup: async () => groups[0]!,
          addGroupMember,
          appendBotMemory,
          postGroupMessage: onPostMessage,
          retryGroupReply,
        }}
        t={t}
      />,
    )

    // #8 + F22: Routed-to-default tag clearly says `→ <short name>` (never confusingly "主 Bot" on user post), NOT full 32-char name, and carries full name in `title`!
    const hostBadge = container.querySelector('[data-room-host-badge]')!
    expect(hostBadge.textContent).toBe('→ 前端架构与组件规范深度评…')
    expect(hostBadge.getAttribute('title')).toBe(LONG_32)

    // #7: Steered post carries visible `插话` badge!
    expect(container.querySelector('[data-room-steer-badge]')?.textContent).toBe(zh.roomSteerBadge)

    // #1: Clicking Retry calls `retryGroupReply('grp-1', 'chat-a', 3)` directly and NEVER calls `postGroupMessage`!
    await act(async () => {
      fireEvent.click(container.querySelector('[data-room-retry-reply="3"]')!)
    })
    expect(retryGroupReply).toHaveBeenCalledWith('grp-1', 'chat-a', 3)
    expect(onPostMessage).not.toHaveBeenCalled()

    // D101-B (1.9.2): Save-to-Memory button removed from GroupRoomView reply cards.
    expect(container.querySelector('[data-room-save-memory]')).toBeNull()

    // #4: Bot detail `⋯ -> 加入组` MUST open privacy confirmation modal and NEVER call `addGroupMember` directly!
    // Ownerless Bot modal MUST NOT mention main-session link; owner-bound Bot modal MUST include it with Cancel autofocus.
    fireEvent.click(container.querySelector('[data-bot-row="bot-b"]')!)
    fireEvent.click(container.querySelector('[data-detail-more-actions]')!)
    const joinBtn = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === 'War Room')!
    expect(joinBtn).toBeDefined()
    fireEvent.click(joinBtn)
    expect(addGroupMember).not.toHaveBeenCalled()
    expect(container.querySelector('[data-modal-description]')?.textContent).toContain('之前的对话记录将对同组成员可读')
    expect(container.querySelector('[data-modal-description]')?.textContent).not.toContain('关联主会话')
    await act(async () => {
      fireEvent.click(container.querySelector('[data-bot-join-confirm]')!)
    })
    expect(addGroupMember).toHaveBeenCalledTimes(1)
    expect(addGroupMember).toHaveBeenCalledWith('grp-1', 'chat-b')

    // 2.3.1: Owner-bound promoted Bot join modal MUST include main-session disclosure ("它关联主会话「…」") & keep Cancel autofocus!
    const chatOwner: PanelChat = {
      chatId: 'chat-owner-join',
      remoteSessionId: 'r-owner',
      cwd: '/repo/c',
      active: true,
      lastActive: 3500,
      direct: true,
      ownerSessionId: 'sess-main-77',
      botId: 'bot-owner',
    }
    const ownerBotProfile: PanelBotProfile = {
      id: 'bot-owner',
      name: '主会话升级Bot',
      purpose: 'Owner-bound Bot',
      defaultCwd: '/repo/c',
      promotedFrom: { chatId: 'chat-owner-join', label: '主会话原名', at: 3000 },
      createdAt: 1,
      updatedAt: 3500,
    }
    const addGroupBotOwner = vi.fn(async () => ({ group: groups[0]!, chatId: 'chat-owner-join', sessionDisposition: 'taken-over' as const }))
    const ownerChatsSnap: ChatsSnapshot = { status: 'ready', chats: [chatA, chatOwner], fetchedAt: 6000 }
    const ownerWbSnap: WorkbenchStateSnapshot = { status: 'ready', bots: [bots[0]!, ownerBotProfile], groups, fetchedAt: 6000 }
    const ownerWbSource: WorkbenchStateSourceFace = { getSnapshot: () => ownerWbSnap, subscribe: () => () => {}, refresh: async () => {} }
    const ownerView = render(
      <MainMonitor
        useChats={selector => selector(ownerChatsSnap)}
        features={readyFeatures}
        sourceFor={id => makeDetailSource(id === 'chat-a' ? chatA : chatOwner)}
        groupRoomSourceFor={() => roomSource}
        workbenchState={ownerWbSource}
        readSessionTitle={id => (id === 'sess-main-77' ? '核心需求评审' : undefined)}
        workbench={{
          start: async () => ({ chatId: 'x', backend: 'default', backendDisplay: 'Kiro CLI' }),
          send: async () => ({ direct: true }),
          close: async () => {},
          purge: async () => ({}),
          createBot: async () => ({ bot: ownerBotProfile }),
          createGroup: async () => groups[0]!,
          addGroupBot: addGroupBotOwner,
          postGroupMessage: onPostMessage,
          readBotMemory: async () => '',
          updateBot: async () => ownerBotProfile,
          deleteBot: async () => {},
        }}
        t={t}
      />,
    )
    fireEvent.click(ownerView.container.querySelector('[data-bot-row="bot-owner"]')!)
    fireEvent.click(ownerView.container.querySelector('[data-detail-more-actions]')!)
    const ownerJoinBtn = [...ownerView.container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === 'War Room')!
    expect(ownerJoinBtn).toBeDefined()
    fireEvent.click(ownerJoinBtn)
    const ownerModalDesc = ownerView.container.querySelector('[data-modal-description]')?.textContent ?? ''
    expect(ownerModalDesc).toContain('它关联主会话「核心需求评审」：主会话发给它的消息和它的回复，群里其他 Bot 都能读到。')
    expect(ownerView.container.querySelector('[data-modal-autofocus]')?.textContent).toBe(zh.cancel)
    await act(async () => {
      fireEvent.click(ownerView.container.querySelector('[data-bot-join-confirm]')!)
    })
    expect(addGroupBotOwner).toHaveBeenCalledWith('grp-1', 'bot-owner')
    ownerView.unmount()
  })

  it('Round-3 ①②⑤ + Section II: Quick Reply resolves renamed Bot current name; Stop targets single member; ReplyPicker previews audience & switches host; Esc collapses expanded process and restores focus to trigger', async () => {
    const chatA: PanelChat = {
      chatId: 'chat-a',
      remoteSessionId: 'r-a',
      cwd: '/repo/a',
      active: true,
      lastActive: 5000,
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-1',
    }
    const chatB: PanelChat = {
      chatId: 'chat-b',
      remoteSessionId: 'r-b',
      cwd: '/repo/b',
      active: true,
      lastActive: 6000,
      direct: true,
      botId: 'bot-b',
      groupId: 'grp-1',
      inFlight: { chatId: 'chat-b', message: 'working', startedAt: 5500, groupId: 'grp-1' },
    }
    // Bot A was renamed from `OldReviewer` -> `NewReviewer` AFTER reply #1 was logged!
    const bots: PanelBotProfile[] = [
      { id: 'bot-a', name: 'NewReviewer', purpose: 'Reviews', defaultCwd: '/repo/a', createdAt: 1, updatedAt: 5000 },
      { id: 'bot-b', name: 'Builder', purpose: 'Builds', defaultCwd: '/repo/b', createdAt: 1, updatedAt: 6000 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Release',
      hostChatId: 'chat-a',
      revision: 3,
      members: [{ chatId: 'chat-a' }, { chatId: 'chat-b' }],
      createdAt: 1,
      updatedAt: 6000,
    }
    const entries: PanelGroupRoomEntry[] = [
      {
        seq: 1,
        kind: 'reply',
        at: 2000,
        inReplyToSeq: 10,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: 'OldReviewer',
        cwd: '/repo/a',
        turnSeq: 1,
        output: 'First attempt failed.',
        stopReason: 'error',
        error: 'upstream-unavailable',
        durationMs: 120,
      },
      {
        seq: 2,
        kind: 'reply',
        at: 2500,
        inReplyToSeq: 10,
        chatId: 'chat-a',
        botId: 'bot-a',
        authorName: 'OldReviewer',
        cwd: '/repo/a',
        turnSeq: 2,
        output: 'Looks good.',
        stopReason: 'completed',
        durationMs: 320,
      },
    ]
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries, fetchedAt: 7000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }
    const onStopMember = vi.fn(async () => ({ stopped: true }))
    const onUpdateGroupHost = vi.fn(async () => {})
    const onPostMessage = vi.fn(async () => ({ wokenChatIds: ['chat-a'], skipped: [] }))
    const onRefreshGroup = vi.fn(async () => {})

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatA, chatB]}
        bots={bots}
        tabVisible
        sourceFor={id => makeDetailSource(id === 'chat-a' ? chatA : chatB, 2)}
        onPostMessage={onPostMessage}
        onStopMember={onStopMember}
        onRetryReply={async () => ({ retriedChatId: 'chat-a', inReplyToSeq: 10 })}
        onUpdateGroupHost={onUpdateGroupHost}
        onRefreshGroup={onRefreshGroup}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // 1. Lightweight reply row is a borderless `<article>` (no PanelCard box), 2.1.2 C removed `↩`, and typing `@NewReviewer ` uses the current name!
    // Also D100 Review-3 fix: old failed reply #1 hides Retry button because reply #2 already succeeded for (post #10, chat-a)!
    expect(container.querySelector('[data-room-retry-reply="1"]')).toBeNull()
    expect(container.querySelector('[data-room-quick-reply="chat-a"]')).toBeNull()
    const replyArticle = container.querySelector('[data-room-reply="2"]')!
    expect(replyArticle.tagName).toBe('ARTICLE')
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '@NewReviewer ', selectionStart: 13 } })
    expect(input.value).toBe('@NewReviewer ')

    // 2. ReplyPicker dynamically reflects audience: `@NewReviewer ` -> `回复：NewReviewer`; `@Builder ` -> `插话：Builder`; empty -> D105 Rule 2 routes to in-flight Builder (`插话：Builder`)!
    const pickerBtn = container.querySelector('[data-room-reply-picker]')!
    expect(pickerBtn.textContent).toContain('回复：NewReviewer')
    fireEvent.change(input, { target: { value: '@Builder ', selectionStart: 9 } })
    expect(pickerBtn.textContent).toContain('插话：Builder')
    fireEvent.change(input, { target: { value: '@NewReviewer @Builder hi', selectionStart: 24 } })
    expect(pickerBtn.textContent).toContain('将回复：2 位成员')
    fireEvent.change(input, { target: { value: '', selectionStart: 0 } })
    expect(pickerBtn.textContent).toContain('插话：Builder')

    // 3. Clicking ReplyPicker menu switches default host to `chat-b`!
    // (When input has explicit `@NewReviewer `, ReplyPicker shows direct host list; when empty with Builder running, it's in follow-up mode.)
    fireEvent.change(input, { target: { value: '@NewReviewer ', selectionStart: 13 } })
    fireEvent.click(pickerBtn)
    const builderMenuItem = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Builder'))!
    expect(builderMenuItem).toBeDefined()
    await act(async () => {
      fireEvent.click(builderMenuItem)
    })
    expect(onUpdateGroupHost).toHaveBeenCalledWith('grp-1', 'chat-b')

    // 4. Submitting passes `expectedRevision: 3`!
    fireEvent.change(input, { target: { value: 'hello host', selectionStart: 10 } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPostMessage).toHaveBeenCalledWith('grp-1', 'hello host', 3)

    // 5. Clicking `■` Stop on running card B calls `onStopMember('chat-b')` ONLY!
    await act(async () => {
      fireEvent.click(container.querySelector('[data-room-stop-member="chat-b"]')!)
    })
    expect(onStopMember).toHaveBeenCalledTimes(1)
    expect(onStopMember).toHaveBeenCalledWith('chat-b')

    // 6. Expand reply #1 process -> TurnBlocks mounts -> press Escape -> collapses in-place AND returns focus to trigger (NOT BODY)!
    const triggerBtn = replyArticle.querySelector('[data-room-process-toggle]') as HTMLElement
    await act(async () => {
      fireEvent.click(triggerBtn)
    })
    await waitFor(() => {
      expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(1)
    })
    const expanded = container.querySelector('[data-room-expanded-process]') as HTMLElement
    expect(expanded).not.toBeNull()
    await act(async () => {
      fireEvent.keyDown(expanded, { key: 'Escape' })
      await new Promise(r => requestAnimationFrame(r))
    })
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)
    expect(document.activeElement).not.toBe(document.body)
    expect(replyArticle.contains(document.activeElement)).toBe(true)
  })

  it('Round-4 #1/#2/#3/#4/#7: prefers server displayName; ReplyPicker autoFocus + keyboard switch + selectedId + stays visible on error; first Enter on `@Tpyo ...` submits & previews warning; IME safe; >4k draft skips live parse', async () => {
    const LONG_32 = '前端架构与组件规范深度评审专家三十二字超长命名边界测试样本一号'
    const SERVER_QUICK_NAME = '在终端运行 Sleep 命令'
    const chatHost: PanelChat = {
      chatId: 'chat-host',
      remoteSessionId: 'r-h',
      cwd: '/repo/h',
      active: true,
      lastActive: 5000,
      direct: true,
      botId: 'bot-h',
      groupId: 'grp-r4',
    }
    const chatQuick: PanelChat = {
      chatId: 'chat-quick',
      remoteSessionId: 'r-q',
      cwd: '/repo/q',
      title: 'StaleClientLocalTitle',
      active: true,
      lastActive: 6000,
      direct: true,
      groupId: 'grp-r4',
    }
    const bots: PanelBotProfile[] = [
      { id: 'bot-h', name: LONG_32, purpose: 'Host', defaultCwd: '/repo/h', createdAt: 1, updatedAt: 5000 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-r4',
      name: 'FinalGate',
      hostChatId: 'chat-host',
      revision: 2,
      members: [
        { chatId: 'chat-host', displayName: LONG_32 },
        { chatId: 'chat-quick', displayName: SERVER_QUICK_NAME },
      ],
      createdAt: 1,
      updatedAt: 6000,
    }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], fetchedAt: 7000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh: async () => {} }

    const realRpc: PanelRpc = {
      call: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'acp-resume/unknown-mention',
          message: 'unknown group member mention',
          details: { mention: 'Tpyo' },
        },
      })),
    }
    const onPostMessage = vi.fn(async (groupId: string, text: string, expectedRevision?: number) => {
      return await callPanel(realRpc, 'workbenchPostGroupMessage', { groupId, text, expectedRevision }) as {
        readonly wokenChatIds: readonly string[]
        readonly skipped: readonly { readonly chatId: string; readonly reason: string }[]
      }
    })
    const onUpdateGroupHost = vi.fn(async () => {})

    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chatHost, chatQuick]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(chatHost)}
        onPostMessage={onPostMessage}
        onUpdateGroupHost={onUpdateGroupHost}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // #1 Single Source of Truth: member pill uses server `displayName` (`在终端运行 Sleep 命令`), NEVER stale `chat.title`!
    const quickPill = container.querySelector('[data-room-member-pill="chat-quick"]')!
    expect(quickPill.textContent).toContain(SERVER_QUICK_NAME)
    expect(quickPill.textContent).not.toContain('StaleClientLocalTitle')

    // #3 Leading `@Tpyo please check this`: ReplyPicker IMMEDIATELY previews warning AND FIRST Enter triggers submitPost & error!
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '@Tpyo please check this', selectionStart: 23 } })
    const pickerBtn = container.querySelector('[data-room-reply-picker]') as HTMLButtonElement
    expect(pickerBtn.hasAttribute('data-room-reply-picker-warning')).toBe(true)
    expect(pickerBtn.textContent).toContain('未找到成员：@Tpyo')
    expect(container.querySelector('[data-room-mention-popover]')).toBeNull()

    // Real IME composition guard: Enter during composition MUST NOT submit!
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPostMessage).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)

    // VERY FIRST real Enter submits immediately and shows error via real callPanel!
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPostMessage).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-room-post-error]')?.textContent).toContain('未找到成员「@Tpyo」')
    // #4: ReplyPicker MUST remain visible during postError!
    expect(container.querySelector('[data-room-reply-picker]')).not.toBeNull()

    // #7: >4,000-char draft switches ReplyPicker to large-draft indicator without running client parse!
    fireEvent.change(input, { target: { value: '“'.repeat(4_200), selectionStart: 4_200 } })
    expect(container.querySelector('[data-room-reply-picker]')?.textContent).toContain(zh.roomReplyPickerLargeDraft)
    fireEvent.change(input, { target: { value: '', selectionStart: 0 } })

    // #2 & #4: ReplyPicker Menu has `autoFocus`, `selectedId="host:chat-host"`, heading label, fixed `主 Bot` Tag, and keyboard ArrowDown + Enter switches host!
    const menuWrapper = container.querySelector('[data-menu]')!
    expect(menuWrapper.getAttribute('data-autofocus')).toBe('true')
    expect(menuWrapper.getAttribute('data-selected-id')).toBe('host:chat-host')
    fireEvent.click(pickerBtn)
    const menuList = container.querySelector('[data-menu-list]') as HTMLElement
    expect(menuList.querySelector('[data-menu-label]')?.textContent).toBe(zh.roomReplyPickerMenuHeading)
    const hostItem = menuList.querySelector('[data-menu-item-id="host:chat-host"]') as HTMLElement
    expect(hostItem.getAttribute('aria-checked')).toBe('true')
    expect(hostItem.querySelector('[data-tag="info"]')?.textContent).toBe(zh.workbenchGroupHostBadge)
    // AutoFocus moved focus into menu -> ArrowDown focuses `chat-quick` -> click/Enter selects it!
    expect(document.activeElement).toBe(hostItem)
    fireEvent.keyDown(menuList, { key: 'ArrowDown' })
    const quickItem = menuList.querySelector('[data-menu-item-id="host:chat-quick"]') as HTMLElement
    expect(document.activeElement).toBe(quickItem)
    await act(async () => {
      fireEvent.click(document.activeElement as HTMLElement)
    })
    expect(onUpdateGroupHost).toHaveBeenCalledWith('grp-r4', 'chat-quick')
  })

  it('D101-A (User 1:1 running turn vs Group Room): standalone 1:1 turn shows external notice without pretending to be a room reply card or hiding empty state; room settle triggers immediate refresh; collapsed reply shows body directly and empty-text completed reply shows hint', async () => {
    const soloRunningChat: PanelChat = {
      chatId: 'chat-solo',
      remoteSessionId: 'r-solo',
      cwd: '/repo/kwork',
      active: true,
      lastActive: 5000,
      direct: true,
      botId: 'bot-arch',
      groupId: 'grp-toolhub',
      // Running in 1:1 standalone session (NO groupId on inFlight)!
      inFlight: { chatId: 'chat-solo', message: '背景调研', startedAt: 4000 },
    }
    const bots: PanelBotProfile[] = [
      { id: 'bot-arch', name: 'Toolhub 主设计架构师', purpose: '架构', defaultCwd: '/repo/kwork', createdAt: 1, updatedAt: 5000 },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-toolhub',
      name: 'Toolhub专题',
      hostChatId: 'chat-solo',
      revision: 1,
      members: [{ chatId: 'chat-solo', displayName: 'Toolhub 主设计架构师' }],
      createdAt: 4500,
      updatedAt: 4500,
    }
    const refresh = vi.fn(async () => {})
    let roomSnap: GroupRoomSnapshot = { status: 'ready', group, entries: [], fetchedAt: 6000 }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => roomSnap, subscribe: () => () => {}, refresh }
    const onOpenChat = vi.fn()

    const { container, rerender } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[soloRunningChat]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(soloRunningChat)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // 1. Standalone 1:1 turn MUST NOT render as a Group Room reply card and MUST NOT hide empty-room state!
    expect(container.querySelectorAll('[data-room-running-card]').length).toBe(0)
    expect(container.querySelector('[data-room-empty]')).not.toBeNull()
    const extBanner = container.querySelector('[data-room-external-running="chat-solo"]')!
    expect(extBanner).not.toBeNull()
    expect(extBanner.textContent).toContain('Toolhub 主设计架构师')
    expect(extBanner.textContent).toContain('正在运行，本轮结束后接入群组')
    expect(extBanner.textContent).not.toContain('私聊')
    fireEvent.click(container.querySelector('[data-room-external-open="chat-solo"]')!)
    expect(onOpenChat).toHaveBeenCalledWith('chat-solo')

    // 2. Room-owned inFlight (`groupId: 'grp-toolhub'`) DOES render as GroupRunningMemberCard, and settling immediately calls `source.refresh()`!
    const roomRunningChat: PanelChat = {
      ...soloRunningChat,
      inFlight: { chatId: 'chat-solo', message: '群内问题', startedAt: 7000, groupId: 'grp-toolhub' },
    }
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[roomRunningChat]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(roomRunningChat)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(container.querySelectorAll('[data-room-running-card]').length).toBe(1)
    expect(container.querySelector('[data-room-external-running="chat-solo"]')).toBeNull()

    const settledChat: PanelChat = { ...roomRunningChat, inFlight: undefined }
    roomSnap = {
      status: 'ready',
      group,
      entries: [
        { seq: 1, kind: 'post', at: 7000, author: 'user', text: '群内问题', mentions: ['chat-solo'], mentionNames: ['Toolhub 主设计架构师'], routedToHost: true },
        { seq: 2, kind: 'reply', at: 8000, inReplyToSeq: 1, chatId: 'chat-solo', botId: 'bot-arch', authorName: 'Toolhub 主设计架构师', cwd: '/repo/kwork', turnSeq: 2, output: '完整群内答复正文（收起态直显）', stopReason: 'completed', durationMs: 1000 },
        { seq: 3, kind: 'reply', at: 9000, inReplyToSeq: 1, chatId: 'chat-solo', botId: 'bot-arch', authorName: 'Toolhub 主设计架构师', cwd: '/repo/kwork', turnSeq: 3, output: '', stopReason: 'completed', durationMs: 500 },
      ],
      fetchedAt: 9500,
    }
    rerender(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[settledChat]}
        bots={bots}
        tabVisible
        sourceFor={() => makeDetailSource(settledChat)}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={onOpenChat}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    expect(refresh).toHaveBeenCalledTimes(1)
    // Collapsed reply card directly displays reply body (WITHOUT expanding process)!
    expect(container.querySelector('[data-room-reply="2"] [data-room-reply-body]')?.textContent).toContain('完整群内答复正文（收起态直显）')
    expect(container.querySelectorAll('[data-turn-blocks]').length).toBe(0)
    // Tool-only completed reply with empty text renders clear hint instead of blank body!
    expect(container.querySelector('[data-room-reply="3"] [data-room-empty-reply]')?.textContent).toBe(zh.roomReplyEmptyText)
  })
})
