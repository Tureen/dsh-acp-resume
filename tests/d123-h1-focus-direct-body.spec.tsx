// @vitest-environment jsdom
/**
 * D123 H1 + User Decision #2: Focus Direct View & ungrouped Bot Direct Chat reply visibility.
 *
 * Mutations verified:
 * 1. 8-char pure-text reply in Focus Direct View -> body immediately visible, zero reply fold toggle, zero process toggle.
 * 2. Settled reply with tool calls + thought in Focus Direct View -> body immediately visible, process folded to 1 row
 *    (`过程（N 步）`), clicking process row OR card header expands it with `ungroupedProcess` (thoughts open).
 * 3. Running card in Focus Direct View -> live process expanded by default (not collapsed to 200px tail).
 * 4. Ungrouped Bot direct chat (`ChatDetailBody`) with tools -> body immediately visible, zero `data-bot-detail-reply-fold`.
 */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => {
    const items = Array.from({ length: count }, (_, index) => ({
      key: index,
      index,
      start: index * 100,
      size: estimateSize(index),
      end: (index + 1) * 100,
    }))
    return {
      getVirtualItems: () => items,
      getTotalSize: () => items.length * 100,
      measureElement: () => {},
      scrollToIndex: () => {},
      measure: () => {},
    }
  },
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ icon, title, open, collapsedContent, onToggle, children }: {
    icon?: ReactNode; title: string; open: boolean; collapsedContent?: ReactNode; onToggle?: () => void; children?: ReactNode
  }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{icon}<span>{title}</span>{collapsedContent}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  extractMarkdownPlainText: (md: string) => md,
  IconApiOutlineRegular: () => <svg aria-hidden="true" />,
  IconArchiveOutlineRegular: () => <svg aria-hidden="true" />,
  IconBrowseOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg aria-hidden="true" />,
  IconEditOutlineRegular: () => <svg aria-hidden="true" />,
  IconEllipsisOutlineRegular: () => <svg aria-hidden="true" />,
  IconGlobeOutlineRegular: () => <svg aria-hidden="true" />,
  IconLayersOutlineRegular: () => <svg aria-hidden="true" />,
  IconPlusOutlineRegular: () => <svg aria-hidden="true" />,
  IconRefreshOutlineRegular: () => <svg aria-hidden="true" />,
  IconSearchOutlineRegular: () => <svg aria-hidden="true" />,
  IconSettingsOutlineRegular: () => <svg aria-hidden="true" />,
  IconSlidersTwoOutlineRegular: () => <svg aria-hidden="true" />,
  IconSparkleRegular: () => <svg aria-hidden="true" />,
  IconStopFillRegular: () => <svg aria-hidden="true" />,
  IconThinkOutlineRegular: () => <svg aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg aria-hidden="true" />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownDelegateProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => <div data-menu="">{anchor}{open ? children : null}</div>,
  MenuItemButton: ({ children, disabled, onSelect, ...rest }: { children?: ReactNode; disabled?: boolean; onSelect?: () => void } & Record<string, unknown>) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>,
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: () => null,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { ChatDetailBody } from '../src/client/ChatDetail.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import type { DetailSource } from '../src/client/detail-source.ts'
import type { FullEntry, PanelBotProfile, PanelChat, PanelGroupRecord, PanelGroupRoomEntry } from '../src/client/face.ts'
import type { FollowTurn } from '../src/client/live-source.ts'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { GroupRoomSource } from '../src/client/workbench-source.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key] ?? String(key)
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const BOT: PanelBotProfile = {
  id: 'bot-a',
  name: '架构师',
  purpose: '设计',
  cwd: '/tmp/ws',
  createdAt: 1000,
  updatedAt: 1000,
}

const GROUP: PanelGroupRecord = {
  id: 'grp-1',
  name: '测试组',
  members: [{ chatId: 'chat-a', botId: 'bot-a', joinedAt: 1000 }],
  hostChatId: 'chat-a',
  revision: 1,
  createdAt: 1000,
  updatedAt: 1000,
}

function makeRoomSource(entries: readonly PanelGroupRoomEntry[]): GroupRoomSource {
  const snap = { status: 'ready' as const, group: GROUP, entries, handoffs: [], fetchedAt: 2000 }
  return {
    groupId: GROUP.id,
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    dispose: () => {},
  } as unknown as GroupRoomSource
}

function makeDetailSource(chat: PanelChat, fullBySeq: Record<number, FullEntry>, entries: readonly unknown[] = []): DetailSource {
  const snap = { status: 'ready' as const, chat, entries, total: entries.length, fetchedAt: 2000 }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async (seq: number) => fullBySeq[seq] ?? {
      seq,
      kind: 'turn',
      startedAt: 1000,
      at: 1200,
      message: '',
      output: '',
      stopReason: 'completed',
      freshSession: false,
    },
    dispose: () => {},
  } as unknown as DetailSource
}

afterEach(() => { cleanup() })

describe('D123 H1 + Decision #2: direct chat body always open, process expanded live & folded settled', () => {
  it('Focus Direct View shows 8-char pure text reply immediately with zero fold controls', async () => {
    const chat: PanelChat = {
      chatId: 'chat-a',
      cwd: '/tmp/ws',
      backend: 'kiro-cli',
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-1',
      active: true,
      turnCount: 1,
      lastActive: 2000,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1000, author: 'user', text: '什么颜色？', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
      { seq: 2, kind: 'reply', at: 1200, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/tmp/ws', turnSeq: 1, output: '这张图是纯红色。', stopReason: 'completed', durationMs: 200 },
    ]
    const fullBySeq: Record<number, FullEntry> = {
      1: { seq: 1, kind: 'turn', startedAt: 1000, at: 1200, message: '什么颜色？', output: '这张图是纯红色。', stopReason: 'completed', freshSession: false },
    }

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={makeRoomSource(entries)}
        chats={[chat]}
        bots={[BOT]}
        tabVisible
        focusChatId="chat-a"
        sourceFor={() => makeDetailSource(chat, fullBySeq)}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-room-reply-full]')?.textContent).toContain('这张图是纯红色。')
    })
    expect(container.querySelector('[data-focus-reply-toggle]')).toBeNull()
    expect(container.querySelector('[data-focus-process-toggle]')).toBeNull()
  })

  it('Focus Direct View shows body immediately for tool-using settled reply, folds process to 1 row expandable via row or header with ungroupedProcess', async () => {
    const chat: PanelChat = {
      chatId: 'chat-a',
      cwd: '/tmp/ws',
      backend: 'kiro-cli',
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-1',
      active: true,
      turnCount: 1,
      lastActive: 2000,
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1000, author: 'user', text: '查一下目录', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
      { seq: 2, kind: 'reply', at: 1500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: '架构师', cwd: '/tmp/ws', turnSeq: 1, output: '目录下有 README.md。', stopReason: 'completed', durationMs: 500, toolCallCount: 1 },
    ]
    const fullBySeq: Record<number, FullEntry> = {
      1: {
        seq: 1,
        kind: 'turn',
        startedAt: 1000,
        at: 1500,
        message: '查一下目录',
        output: '目录下有 README.md。',
        stopReason: 'completed',
        freshSession: false,
        blocks: [
          { kind: 'thought', text: '先列目录确认文件清单', startedAt: 1010, endedAt: 1050 },
          { kind: 'tool', toolCallId: 'tc-1', title: 'ls -la', status: 'completed', toolKind: 'execute', startedAt: 1060, endedAt: 1120 },
          { kind: 'text', text: '目录下有 README.md。' },
        ],
      },
    }

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={makeRoomSource(entries)}
        chats={[chat]}
        bots={[BOT]}
        tabVisible
        focusChatId="chat-a"
        sourceFor={() => makeDetailSource(chat, fullBySeq)}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Body immediately visible, ZERO reply fold toggle, process collapsed to 1 row
    await waitFor(() => {
      expect(container.querySelector('[data-room-reply-full]')?.textContent).toContain('目录下有 README.md。')
      expect(container.querySelector('[data-focus-process-toggle="2"]')).not.toBeNull()
    })
    expect(container.querySelector('[data-focus-reply-toggle]')).toBeNull()
    expect(container.querySelector('[data-room-focus-process]')).toBeNull()

    // Click card header toggle -> opens process with ungroupedProcess (thinking text immediately visible!)
    const headerToggle = container.querySelector<HTMLButtonElement>('[data-room-process-toggle]')
    expect(headerToggle).not.toBeNull()
    fireEvent.click(headerToggle!)

    await waitFor(() => {
      const proc = container.querySelector('[data-room-focus-process]')
      expect(proc).not.toBeNull()
      expect(proc!.textContent).toContain('先列目录确认文件清单')
      expect(proc!.textContent).toContain('ls -la')
    })

    // Click process fold row -> collapses again
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-focus-process-toggle="2"]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-room-focus-process]')).toBeNull()
    })
  })

  it('Focus Direct View running card renders live process expanded by default', async () => {
    const runningChat: PanelChat = {
      chatId: 'chat-a',
      cwd: '/tmp/ws',
      backend: 'kiro-cli',
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-1',
      active: true,
      turnCount: 0,
      lastActive: 2000,
      inFlight: { startedAt: 1500, groupId: 'grp-1', inReplyToSeq: 1 },
    }
    const entries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 1400, author: 'user', text: '跑一下检查', mentions: ['chat-a'], mentionNames: ['架构师'], direct: true },
    ]
    const followTurn: FollowTurn = (_chatId, _startedAt, listener) => {
      listener({
        kind: 'snapshot',
        text: '',
        blocks: [
          { kind: 'thought', text: '正在分析日志', startedAt: 1510 },
          { kind: 'tool', toolCallId: 'tc-live', title: 'grep error', status: 'in_progress', toolKind: 'search', startedAt: 1520 },
        ],
        seq: 1,
      })
      return () => {}
    }

    const { container } = render(
      <GroupRoomView
        group={GROUP}
        source={makeRoomSource(entries)}
        chats={[runningChat]}
        bots={[BOT]}
        tabVisible
        focusChatId="chat-a"
        followTurn={followTurn}
        sourceFor={() => makeDetailSource(runningChat, {})}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      const liveProc = container.querySelector('[data-room-live-process]')
      expect(liveProc).not.toBeNull()
      expect(liveProc!.textContent).toContain('正在分析日志')
      expect(liveProc!.textContent).toContain('grep error')
    })
  })

  it('ungrouped Bot direct chat (ChatDetailBody) shows body directly with zero reply fold toggle', async () => {
    const soloChat: PanelChat = {
      chatId: 'chat-solo',
      cwd: '/tmp/ws',
      backend: 'kiro-cli',
      direct: true,
      botId: 'bot-a',
      active: true,
      turnCount: 1,
      lastActive: 2000,
    }
    const turnItem = {
      seq: 1,
      kind: 'turn' as const,
      startedAt: 1000,
      at: 1500,
      message: '列一下目录',
      output: '目录下共 5 个隐藏文件夹。',
      messageMore: false,
      outputMore: false,
      stopReason: 'completed',
      freshSession: false,
      blockCount: 2,
    }
    const { container } = render(
      <ChatDetailBody
        readOnly={false}
        allowStandaloneDirect
        tabVisible
        chatId={soloChat.chatId}
        titleOverride="架构师"
        source={makeDetailSource(soloChat, {}, [turnItem])}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-turn-reply-body]')?.textContent).toContain('目录下共 5 个隐藏文件夹。')
    })
    expect(container.querySelector('[data-bot-detail-reply-fold]')).toBeNull()
  })
})
