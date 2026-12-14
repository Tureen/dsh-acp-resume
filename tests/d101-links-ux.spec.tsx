/**
 * Unit & UI tests for 1.9.2 D101-G (Markdown links, workbench file preview & context menu),
 * UX audit fixes (F01 auth classification, F02 optimistic connecting card, F04 multi-group candidates,
 * F06 dual-section Bot memory display, F10 collapsible privacy notice), and D192B-REVIEW ① board rules.
 *
 * @vitest-environment jsdom
 */

import { createContext, useContext, type ReactNode } from 'react'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

const MockDelegateCtx = createContext<{
  readonly openFile?: (href: string) => void
  readonly getTriggerProps?: (target: { readonly kind: 'file' | 'url'; readonly path?: string; readonly href?: string }) => Record<string, unknown>
}>({})

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: () => null,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div><button type="button" onClick={onToggle}>{title}</button>{open ? children : null}</div>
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
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: () => null,
  MarkdownDelegateProvider: ({ openFile, getTriggerProps, children }: {
    openFile?: (href: string) => void
    getTriggerProps?: (target: { readonly kind: 'file' | 'url'; readonly path?: string; readonly href?: string }) => Record<string, unknown>
    children?: ReactNode
  }) => <MockDelegateCtx.Provider value={{ openFile, getTriggerProps }}>{children}</MockDelegateCtx.Provider>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, items, onSelect }: { open?: boolean; anchor?: ReactNode; items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode }[]; onSelect?: (id: string) => void }) => (
    <div>{anchor}{open ? <div role="menu">{(items ?? []).map(i => i.type ? null : <button key={i.id} type="button" role="menuitem" onClick={() => { onSelect?.(i.id) }}>{i.label}</button>)}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, disabledReason, onSelect }: { children?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void }) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled === true}
      title={disabled ? disabledReason : undefined}
      onClick={() => { if (!disabled) onSelect() }}
    >
      {children}
    </button>
  ),
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, title, description, closeLabel, children, footer, onClose }: { open: boolean; title: string; description?: string; closeLabel: string; children?: ReactNode; footer?: ReactNode; onClose: () => void }) => open ? (
    <div role="dialog" aria-label={title}>
      <button type="button" aria-label={closeLabel} onClick={onClose}>×</button>
      {description ? <p>{description}</p> : null}
      <div>{children}</div>
      <div>{footer}</div>
    </div>
  ) : null,
  PathLabel: ({ path }: { path: string }) => <span>{path}</span>,
  Pill: ({ children, onClick, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => <button type="button" onClick={onClick} {...rest}>{children}</button>,
  StateDot: ({ state }: { state: string }) => <span data-state-dot={state} />,
  Tag: ({ children, tone, ...rest }: Record<string, unknown> & { children?: ReactNode; tone?: string }) => <span data-tag={tone} {...rest}>{children}</span>,
  TerminalBlock: () => null,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  UserMessageBubble: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  languageForPath: () => 'typescript',
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { isAuthFailure } from '../src/failure-class.ts'
import { readWorkbenchFile, WORKBENCH_FILE_PREVIEW_MAX_BYTES } from '../src/workbench-file-reader.ts'
import { GROUP_TRUSTED_BOARD_RULES } from '../src/bot-group-store.ts'
import { rewriteFileSchemeLinks } from '../src/client/detail-markdown.tsx'
import { AcpMarkdownLinks, resolveChatFilePath } from '../src/client/markdown-links.tsx'
import { BotSettingsModal, CreateGroupModal } from '../src/client/WorkbenchModals.tsx'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSnapshot, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
  let out: string = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'd101-links-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('D101-G rewriteFileSchemeLinks & resolveChatFilePath', () => {
  it('rewrites file:/// and file://localhost/ markdown links while preserving fenced/inline code and bare text', () => {
    const input = [
      'Check [webhook.ts](file:///repo/src/billing/webhook.ts#L42) and [My Doc](file://localhost/repo/My%20Doc.md).',
      'Inline code `[skip](file:///repo/inline.ts)` must stay untouched.',
      '```ts',
      '// [skip](file:///repo/fenced.ts)',
      '```',
      'Bare file:///repo/plain.txt stays plain.',
    ].join('\n')

    const out = rewriteFileSchemeLinks(input)
    expect(out).toContain('[webhook.ts](/repo/src/billing/webhook.ts#L42)')
    expect(out).toContain('[My Doc](/repo/My%20Doc.md)')
    expect(out).toContain('`[skip](file:///repo/inline.ts)`')
    expect(out).toContain('// [skip](file:///repo/fenced.ts)')
    expect(out).toContain('Bare file:///repo/plain.txt stays plain.')
  })

  it('resolves relative paths against chat cwd and extracts line numbers', () => {
    expect(resolveChatFilePath('/repo/app', './src/index.ts#L18')).toEqual({
      absPath: '/repo/app/src/index.ts',
      line: 18,
    })
    expect(resolveChatFilePath('/repo/app', 'docs/a%20b.md:12:4')).toEqual({
      absPath: '/repo/app/docs/a b.md',
      line: 12,
    })
  })
})

describe('D101-G readWorkbenchFile security invariants', () => {
  it('reads UTF-8 workspace & sibling home files, truncates above 256 KiB, and rejects outside-home / sensitive / binary', () => {
    const fakeHome = makeTempDir()
    const root = join(fakeHome, 'Developer', 'app')
    const sibling = join(fakeHome, 'Developer', 'sibling')
    const outside = makeTempDir()
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(sibling, { recursive: true })
    mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
    writeFileSync(join(root, 'src', 'ok.ts'), 'export const x = 1\n', 'utf8')
    writeFileSync(join(sibling, 'README.md'), '# Sibling Doc\n', 'utf8')
    writeFileSync(join(fakeHome, '.ssh', 'id_rsa'), 'PRIVATE KEY', 'utf8')
    writeFileSync(join(outside, 'outside.txt'), 'OUTSIDE_HOME', 'utf8')
    symlinkSync(join(outside, 'outside.txt'), join(root, 'src', 'escape-link.txt'))
    writeFileSync(join(root, 'src', 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    writeFileSync(join(root, 'src', 'big.txt'), 'a'.repeat(WORKBENCH_FILE_PREVIEW_MAX_BYTES + 128), 'utf8')

    const ok = readWorkbenchFile(root, './src/ok.ts#L1', { homeDir: fakeHome })
    expect(ok.relativePath).toBe('src/ok.ts')
    expect(ok.content).toBe('export const x = 1\n')
    expect(ok.truncated).toBe(false)

    // 1.9.3: Sibling project file inside user home directory IS previewable.
    const sib = readWorkbenchFile(root, join(sibling, 'README.md'), { homeDir: fakeHome })
    expect(sib.relativePath).toBe('~/Developer/sibling/README.md')
    expect(sib.content).toBe('# Sibling Doc\n')

    const big = readWorkbenchFile(root, 'src/big.txt', { homeDir: fakeHome })
    expect(big.truncated).toBe(true)
    expect(Buffer.byteLength(big.content, 'utf8')).toBe(WORKBENCH_FILE_PREVIEW_MAX_BYTES)

    expect(() => readWorkbenchFile(root, join(outside, 'outside.txt'), { homeDir: fakeHome })).toThrow(/outside/i)
    expect(() => readWorkbenchFile(root, 'src/escape-link.txt', { homeDir: fakeHome })).toThrow(/outside/i)
    expect(() => readWorkbenchFile(root, join(fakeHome, '.ssh', 'id_rsa'), { homeDir: fakeHome })).toThrow(/sensitive/i)
    expect(() => readWorkbenchFile(root, 'src/bin.dat', { homeDir: fakeHome })).toThrow(/binary/i)
  })
})

describe('D192B-REVIEW ① trusted board rules hygiene', () => {
  it('forbids copying system rules or quotas into boards and omits concrete rate numbers from instructions', () => {
    const text = GROUP_TRUSTED_BOARD_RULES.join('\n')
    expect(text).toMatch(/Do NOT copy group collaboration rules/i)
    expect(text).not.toContain('6 KiB')
    expect(text).not.toContain('max 2 board writes')
    expect(text).not.toContain('<= 500 chars')
  })
})

describe('F01 auth-required failure classification', () => {
  it('classifies ACP -32000, kiro-cli login, Not logged in, and nested causes as auth-required', () => {
    expect(isAuthFailure({ code: -32000, message: 'Auth required' })).toBe(true)
    expect(isAuthFailure({ jsonRpcCode: -32000, message: 'protocol failure' })).toBe(true)
    expect(isAuthFailure(new Error('Not logged in. Set KIRO_API_KEY or run `kiro-cli login` first.'))).toBe(true)
    expect(isAuthFailure(new Error('wrapped', { cause: { jsonRpcCode: -32000 } }))).toBe(true)
    expect(isAuthFailure(new Error('some generic syntax error'))).toBe(false)
  })
})

describe('F01 + F02 + D101-G GroupRoomView & WorkbenchModals UI', () => {
  it('renders actionable kiro-cli login guide on auth-required reply AND immediate connecting card on post (F01 + F02)', async () => {
    const botA: PanelBotProfile = { id: 'bot-a', name: 'Architect', purpose: 'Design', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const chatA: PanelChat = {
      chatId: 'chat-a',
      cwd: '/repo',
      backend: 'default',
      backendDisplay: 'kiro-cli',
      active: false,
      lastActive: 1000,
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-1',
    }
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'Release',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: 'Architect' }],
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group,
      fetchedAt: 5000,
      entries: [
        { kind: 'post', seq: 1, at: 1000, author: 'user', text: 'Check build', mentions: ['chat-a'], mentionNames: ['Architect'], routedToHost: true },
        { kind: 'reply', seq: 2, at: 1500, inReplyToSeq: 1, chatId: 'chat-a', botId: 'bot-a', authorName: 'Architect', cwd: '/repo', turnSeq: 0, output: '', stopReason: 'error', error: 'auth-required', durationMs: 200 },
      ],
    }
    const source: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const detailSource: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA, entries: [], total: 0, olderCount: 0, loadingOlder: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({ kind: 'turn', seq: 1, startedAt: 1000, at: 1500, message: '', output: '', stopReason: 'error', freshSession: false }),
    }
    let resolvePost!: (val: { wokenChatIds: readonly string[]; steeredChatIds: readonly string[]; skipped: readonly [] }) => void
    const onPostMessage = vi.fn(() => new Promise<{ wokenChatIds: readonly string[]; steeredChatIds: readonly string[]; skipped: readonly [] }>(res => { resolvePost = res }))
    const onOptimistic = vi.fn()

    const { container } = render(
      <GroupRoomView
        group={group}
        source={source}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onOptimisticRunningChange={onOptimistic}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // F01: Actionable kiro-cli login guide rendered directly on the failed card!
    const errBox = container.querySelector('[data-room-error-kind="auth-required"]')
    expect(errBox).not.toBeNull()
    expect(errBox?.textContent).toContain('kiro-cli login')

    // F02: Submitting a post IMMEDIATELY inserts `[data-room-connecting="chat-a"]` ("正在连接…") BEFORE host responds!
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: 'Try again after login', selectionStart: 21 } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(container.querySelector('[data-room-connecting="chat-a"]')).not.toBeNull()
    // The body copy dynamically reflects first-time connection (`roomConnectingFirstTime`); the status head keeps `roomConnectingShort`.
    expect(container.querySelector('[data-room-connecting-summary]')?.textContent).toContain(zh.roomConnectingFirstTime.replace('{name}', 'Architect'))
    expect(onOptimistic).toHaveBeenCalledWith(['chat-a'])

    await act(async () => {
      resolvePost({ wokenChatIds: ['chat-a'], steeredChatIds: [], skipped: [] })
    })
  })

  it('D101-G AcpMarkdownLinks left-click previews file, right-click invokes reveal/open with chatId, and disables with tooltip when host unsupported', async () => {
    const onPreviewFile = vi.fn()
    const onOpenWorkspacePath = vi.fn().mockResolvedValue(undefined)
    function FakeFileTrigger() {
      const delegate = useContext(MockDelegateCtx)
      const props = delegate.getTriggerProps?.({ kind: 'file', path: './src/app.ts#L10' }) ?? {}
      return (
        <button
          type="button"
          data-fake-file-link=""
          onClick={() => { delegate.openFile?.('./src/app.ts#L10') }}
          {...props}
        >
          src/app.ts
        </button>
      )
    }
    const { container, rerender } = render(
      <AcpMarkdownLinks
        cwd="/repo"
        chatId="chat-a"
        onPreviewFile={onPreviewFile}
        onOpenWorkspacePath={onOpenWorkspacePath}
        t={t}
      >
        <FakeFileTrigger />
      </AcpMarkdownLinks>,
    )
    const linkBtn = container.querySelector('[data-fake-file-link]')!
    fireEvent.click(linkBtn)
    expect(onPreviewFile).toHaveBeenCalledWith({ chatId: 'chat-a', path: '/repo/src/app.ts', line: 10 })

    // Behavior assertion: clicking "在访达中显示" ACTUALLY invokes host reveal with `{ path, action: 'reveal', chatId }`!
    fireEvent.contextMenu(linkBtn, { clientX: 120, clientY: 80 })
    const menu = document.body.querySelector('[data-acp-link-context-menu]')!
    expect(menu).not.toBeNull()
    const revealBtn = Array.from(menu.querySelectorAll('button[role="menuitem"]')).find(b => b.textContent === zh.linkMenuReveal) as HTMLButtonElement
    expect(revealBtn).toBeDefined()
    expect(revealBtn.disabled).toBe(false)
    await act(async () => { fireEvent.click(revealBtn) })
    expect(onOpenWorkspacePath).toHaveBeenCalledWith({ path: '/repo/src/app.ts', action: 'reveal', chatId: 'chat-a' })

    // Behavior assertion: clicking "用默认应用打开" invokes host open with `{ path, action: 'open', chatId }`!
    fireEvent.contextMenu(linkBtn, { clientX: 120, clientY: 80 })
    const menu2 = document.body.querySelector('[data-acp-link-context-menu]')!
    const openBtn = Array.from(menu2.querySelectorAll('button[role="menuitem"]')).find(b => b.textContent === zh.linkMenuOpenDefault) as HTMLButtonElement
    await act(async () => { fireEvent.click(openBtn) })
    expect(onOpenWorkspacePath).toHaveBeenCalledWith({ path: '/repo/src/app.ts', action: 'open', chatId: 'chat-a' })

    // Mutation guard: when host does NOT provide `onOpenWorkspacePath`, buttons stay visible, disabled, with tooltip explaining why!
    rerender(
      <AcpMarkdownLinks
        cwd="/repo"
        chatId="chat-a"
        onPreviewFile={onPreviewFile}
        onOpenWorkspacePath={undefined}
        t={t}
      >
        <FakeFileTrigger />
      </AcpMarkdownLinks>,
    )
    fireEvent.contextMenu(container.querySelector('[data-fake-file-link]')!, { clientX: 120, clientY: 80 })
    const menu3 = document.body.querySelector('[data-acp-link-context-menu]')!
    const disabledReveal = Array.from(menu3.querySelectorAll('button[role="menuitem"]')).find(b => b.textContent === zh.linkMenuReveal) as HTMLButtonElement
    const disabledOpen = Array.from(menu3.querySelectorAll('button[role="menuitem"]')).find(b => b.textContent === zh.linkMenuOpenDefault) as HTMLButtonElement
    expect(disabledReveal.disabled).toBe(true)
    expect(disabledReveal.title).toBe(zh.linkMenuHostUnsupported)
    expect(disabledOpen.disabled).toBe(true)
    expect(disabledOpen.title).toBe(zh.linkMenuHostUnsupported)
  })

  it('F06 dual-section Bot memory strips raw markers and F10 privacy notice collapses technical details', async () => {
    const bot: PanelBotProfile = { id: 'bot-a', name: 'Architect', purpose: 'Design', backend: 'default', defaultCwd: '/repo', createdAt: 1000, updatedAt: 1000 }
    const { baseElement: memBase } = render(
      <BotSettingsModal
        open
        bot={bot}
        readMemory={async () => 'Always verify signatures\n\n<!-- dsh-bot-self -->\nLearned HMAC-SHA256 rule'}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    await act(async () => { await Promise.resolve() })
    expect(memBase.querySelector('[data-bot-memory-user]')?.textContent).toContain('Always verify signatures')
    expect(memBase.querySelector('[data-bot-memory-self]')?.textContent).toContain('Learned HMAC-SHA256 rule')
    expect(memBase.textContent).not.toContain('<!-- dsh-bot-self -->')
    cleanup()

    const { baseElement: grpBase } = render(
      <CreateGroupModal
        open
        candidates={[{ chatId: 'chat-a', botId: 'bot-a', name: 'Architect', cwd: '/repo', otherGroupNames: ['Team Alpha'] }]}
        onCreate={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    // F04 multi-group tag visible on candidate
    expect(grpBase.querySelector('[data-candidate-other-groups]')?.textContent).toContain('Team Alpha')
    // F10 technical details collapsed by default, expandable on demand
    expect(grpBase.querySelector('[data-group-privacy-details]')).toBeNull()
    fireEvent.click(grpBase.querySelector('[data-group-privacy-toggle]')!)
    expect(grpBase.querySelector('[data-group-privacy-details]')?.textContent).toContain('agy')
  })
})
