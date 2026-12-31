// @vitest-environment jsdom
/**
 * D112 Stage-1 Objective Bug Regression Guards (4 real bugs discovered during visual audit):
 * 1. Warning CSS token typo (`--dsw-alias-state-warning-primary` -> real DSH `--dsw-alias-state-warn-primary` / `--dsw-alias-state-warn-label`).
 * 2. Focus Direct View no longer renders both `▸ 回复 (N 字)` and `展开全文 (N 字)` on the same long reply.
 * 3. Focus Direct View right-rail Bot Long-Term Memory renders via `AcpMarkdownLinks + DetailMarkdown`, zero raw `<pre>##`.
 * 4. Narrow viewport reply header clips `← 由 X 交接` cleanly inside `turnHeaderLead` (`overflow: hidden`) without overlapping trail tags.
 */

import { createElement, type ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => {
  const mkIcon = (name: string) => (props: Record<string, unknown>) =>
    createElement('svg', { 'data-icon': name, ...props })
  return {
    Button: ({ children, onClick, icon, ...rest }: { children?: ReactNode; onClick?: () => void; icon?: ReactNode; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, icon, children),
    DisclosureRow: ({ title, children, open, onToggle }: { title?: ReactNode; children?: ReactNode; open?: boolean; onToggle?: () => void }) =>
      createElement('div', null, createElement('button', { type: 'button', onClick: onToggle }, title), open ? children : null),
    Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) =>
      createElement('span', { 'data-tag': tone }, children),
    Pill: ({ children, onClick, ...rest }: { children?: ReactNode; onClick?: () => void; [k: string]: unknown }) =>
      createElement('button', { type: 'button', onClick, ...rest }, children),
    StateDot: ({ state }: { state?: string }) => createElement('span', { 'data-state-dot': state }),
    TextShimmer: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
    Menu: ({ anchor }: { anchor: ReactNode }) => createElement('div', null, anchor),
    MenuSurface: ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) => createElement('div', rest, children),
    MenuItemButton: ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) => createElement('button', { type: 'button', ...rest }, children),
    Input: (props: Record<string, unknown>) => createElement('input', props),
    Modal: () => null,
    CodeBlock: ({ code }: { code: string }) => createElement('pre', null, code),
    MarkdownText: ({ text, variant }: { text: string; variant?: string }) =>
      createElement('div', { 'data-markdown-text': '', 'data-markdown-variant': variant ?? '' }, text),
    ImageLightbox: () => null,
    FileTypeIcon: () => createElement('span'),
    PathLabel: ({ path }: { path?: string }) => createElement('span', null, path),
    languageForPath: () => 'text',
    extractMarkdownPlainText: (md: string) => md,
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
    IconChevronDownOutlineRegular: mkIcon('chevron-down'),
    IconChevronRightOutlineRegular: mkIcon('chevron-right'),
    IconChevronUpOutlineRegular: mkIcon('chevron-up'),
    IconEllipsisOutlineRegular: mkIcon('ellipsis'),
    IconRefreshOutlineRegular: mkIcon('refresh'),
    IconSearchOutlineRegular: mkIcon('search'),
    IconSettingsOutlineRegular: mkIcon('settings'),
    IconSparkleRegular: mkIcon('sparkle'),
    IconStopFillRegular: mkIcon('stop'),
    IconThinkOutlineRegular: mkIcon('think'),
    IconEditOutlineRegular: mkIcon('edit'),
    IconBrowseOutlineRegular: mkIcon('browse'),
    IconApiOutlineRegular: mkIcon('api'),
    IconArchiveOutlineRegular: mkIcon('archive'),
    IconGlobeOutlineRegular: mkIcon('globe'),
    IconSlidersTwoOutlineRegular: mkIcon('sliders'),
    IconWarningOutlineRegular: mkIcon('warning'),
    IconUndoOutlineRegular: mkIcon('undo'),
    IconTrashOutlineRegular: mkIcon('trash'),
    IconPlusOutlineRegular: mkIcon('plus'),
    IconCloseOutlineRegular: mkIcon('close'),
    IconLayersOutlineRegular: mkIcon('layers'),
    IconCheckOutlineRegular: mkIcon('check'),
    IconCopyOutlineRegular: mkIcon('copy'),
    IconDocumentOutlineRegular: mkIcon('doc'),
    IconFolderOutlineRegular: mkIcon('folder'),
    IconOpenInNewOutlineRegular: mkIcon('open-in-new'),
    IconCornerUpLeftOutlineRegular: mkIcon('reply'),
    IconMoreHorizontalOutlineRegular: mkIcon('more'),
  }
})

import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupDomainSourceFace, GroupRoomSnapshot, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out: string = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

afterEach(() => { cleanup() })

describe('D112 Stage-1 Objective Bug Fixes', () => {
  it('1. Zero nonexistent `--dsw-alias-state-warning-primary` token typos in client source (uses real DSH `--dsw-alias-state-warn-*`)', () => {
    const clientRoot = join(process.cwd(), 'src/client')
    for (const file of ['SharedDomainPanel.tsx', 'conversation-flow.tsx', 'bot-avatar.tsx']) {
      const content = readFileSync(join(clientRoot, file), 'utf8')
      expect(content).not.toContain('--dsw-alias-state-warning-primary')
      // D149 de-semanticized FlowTurnRail in conversation-flow.tsx (neutral gray + focal black only).
      if (file !== 'conversation-flow.tsx') {
        expect(content).toContain('--dsw-alias-state-warn-primary')
      }
    }
  })

  it('2 & 3. Focus Direct View renders single `▸ 回复` fold (no duplicate `展开全文`) and renders Bot Memory via DetailMarkdown (not raw `<pre>`)', () => {
    const bot: PanelBotProfile = { id: 'bot-1', name: '主设计架构师', purpose: 'Arch', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const chat: PanelChat = { chatId: 'chat-1', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-1', groupId: 'grp-1' }
    const group: PanelGroupRecord = { id: 'grp-1', name: 'G1', hostChatId: 'chat-1', members: [{ chatId: 'chat-1', displayName: '主设计架构师' }], createdAt: 1000, updatedAt: 1000, revision: 1 }
    const longOutput = '已完成全面盘点：\n\n' + '1. 第一项核验结论详细说明与文件路径校验。'.repeat(20)
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 3000,
      revision: 1,
      entries: [
        { kind: 'post', seq: 1, at: 1500, author: 'user', text: '做只读盘点', mentions: ['chat-1'], mentionNames: ['主设计架构师'] },
        { kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'chat-1', botId: 'bot-1', authorName: '主设计架构师', cwd: '/repo', turnSeq: 1, output: longOutput, stopReason: 'completed', durationMs: 5000 },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSnap = { status: 'ready' as const, chat, fetchedAt: 3000, total: 0, entries: [] }
    const detailSource: DetailSource = { getSnapshot: () => detailSnap, subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const domainSnap = { status: 'ready' as const, fetchedAt: 3000, tasks: [], deletedTasks: [], activities: [], boards: [] }
    const domain: GroupDomainSourceFace = { getSnapshot: () => domainSnap, subscribe: () => () => {}, refresh: async () => {} }

    const roomView = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        focusChatId="chat-1"
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    // D123 Decision #2: Focus Direct View renders reply body directly (no reply-fold button AND no Group Room expand button).
    expect(roomView.container.querySelector('[data-focus-reply-toggle="2"]')).toBeNull()
    expect(roomView.container.querySelector('[data-room-reply-full]')).not.toBeNull()
    expect(roomView.container.querySelector('[data-room-expand-btn="2"]')).toBeNull()

    const memView = render(
      <SharedDomainPanel
        domain={domain}
        wide
        cwdByChatId={new Map([['chat-1', '/repo']])}
        focusBot={{ chatId: 'chat-1', botId: 'bot-1', name: '主设计架构师', memory: '用户规则\n\n## 偏好\n- 极简汇报' }}
        t={t}
      />,
    )
    // D211: Focus Bot memory starts collapsed by default; expand to verify DetailMarkdown rendering.
    fireEvent.click(memView.container.querySelector('[data-shared-domain-section="memory"] button')!)
    const memBox = memView.container.querySelector('[data-focus-bot-memory-text]')!
    expect(memBox).not.toBeNull()
    expect(memBox.tagName).toBe('DIV')
    expect(memBox.querySelector('[data-markdown-text][data-markdown-variant="compact"]')).not.toBeNull()
  })

  it('4. Reply header clips handoff badge cleanly inside `turnHeaderLead` (`overflow: hidden`) so narrow-pane badges never overlap trail', () => {
    const bots: PanelBotProfile[] = [
      { id: 'bot-1', name: '主设计架构师', purpose: 'Arch', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 },
      { id: 'bot-2', name: '验证官', purpose: 'QA', backend: 'default', defaultCwd: '/repo-qa', createdAt: 1001, updatedAt: 1001 },
    ]
    const chats: PanelChat[] = [
      { chatId: 'chat-1', cwd: '/repo', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-1', groupId: 'grp-1' },
      { chatId: 'chat-2', cwd: '/repo-qa', backend: 'default', active: true, lastActive: 2000, direct: true, botId: 'bot-2', groupId: 'grp-1' },
    ]
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'G1',
      hostChatId: 'chat-1',
      members: [{ chatId: 'chat-1', displayName: '主设计架构师' }, { chatId: 'chat-2', displayName: '验证官' }],
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 3000,
      revision: 1,
      entries: [
        { kind: 'post', seq: 1, at: 1500, author: 'user', text: '转交验证官', mentions: ['chat-2'], mentionNames: ['验证官'], handoff: { sourceReplySeq: 0, targetChatId: 'chat-2', approvedAt: 1500, by: 'user' } },
        { kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'chat-2', botId: 'bot-2', authorName: '验证官', cwd: '/repo-qa', turnSeq: 1, output: '', stopReason: 'error', error: 'upstream-unavailable', durationMs: 9000 },
      ],
    }
    const roomSource: GroupRoomSourceFace = { getSnapshot: () => snap, subscribe: () => () => {}, refresh: async () => {} }
    const detailSource: DetailSource = { getSnapshot: () => ({ status: 'ready', chat: chats[1], fetchedAt: 3000, total: 0, entries: [] }), subscribe: () => () => {}, refresh: async () => {}, loadMore: async () => {}, loadEntry: async () => null }
    const { container } = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={chats}
        bots={bots}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    const header = container.querySelector('[data-room-reply="2"] [data-conversation-turn-header]') as HTMLElement
    const toggle = header.querySelector('[data-room-process-toggle]') as HTMLElement
    const lead = (toggle ?? header).firstElementChild as HTMLElement
    expect(lead.style.overflow).toBe('hidden')
    const author = container.querySelector('[data-room-reply="2"] [data-room-reply-author]') as HTMLElement
    expect(author.style.minWidth).toBe('40px')
  })
})
