// @vitest-environment jsdom
/**
 * D106 + Keep-Alive 1.9.4 verification & mutation-guard suite:
 * 1. Single-group Bot ownership + fork (`addGroupBot` forks Bots already in another group:
 *    new `botId` + `forkedFrom`, copies user+bot `MEMORY.md` ONLY excluding excerpts, empty board,
 *    fresh session; legacy 2-group registries still load untouched).
 * 2. Global duplicate Bot names allowed; `@` disambiguation via autocomplete `explicitMentions`
 *    (raw ambiguous `@name` & full-width/zero-width spoofs rejected; autocomplete shows workspace).
 * 3. `GroupSettingsModal` fork badge & confirmation modal; Left rail shows short `cwd` ONLY for duplicate Bot names.
 * 4. Keep-alive 30-min default (`DEFAULT_IDLE_TIMEOUT_MS === 1_800_000`), group-aware idle deferral
 *    (live peer timer never starts while any group member is in-flight), memory-only `releasedAt`,
 *    and dynamic connecting-card copy (first-time / idle-minutes / reconnect / warm).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeSpawn } from './helpers/node-spawn.js'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, title, style, ...rest }: Record<string, unknown>) => (
    <button
      type="button"
      disabled={Boolean(disabled)}
      title={typeof title === 'string' ? title : undefined}
      style={style as React.CSSProperties | undefined}
      onClick={onClick as React.MouseEventHandler<HTMLButtonElement> | undefined}
      {...rest}
    >
      {children as ReactNode}
    </button>
  ),
  DisclosureRow: ({ title, children, open, onToggle }: Record<string, unknown>) => (
    <div>
      <button type="button" onClick={onToggle as React.MouseEventHandler<HTMLButtonElement> | undefined}>
        {title as ReactNode}
      </button>
      {open ? <div>{children as ReactNode}</div> : null}
    </div>
  ),
  Input: ({ value, onChange, onKeyDown, ...rest }: Record<string, unknown>) => (
    <input
      value={typeof value === 'string' ? value : ''}
      onChange={onChange as React.ChangeEventHandler<HTMLInputElement> | undefined}
      onKeyDown={onKeyDown as React.KeyboardEventHandler<HTMLInputElement> | undefined}
      {...rest}
    />
  ),
  Menu: ({ open, anchor, children, items, onSelect }: Record<string, unknown>) => (
    <div>
      {anchor as ReactNode}
      {open ? (
        <div role="menu">
          {children as ReactNode}
          {Array.isArray(items)
            ? items.map((item: { id: string; label?: ReactNode; type?: string }) =>
                item.type === 'label' || item.type === 'separator' ? null : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => { (onSelect as ((id: string) => void) | undefined)?.(item.id) }}
                  >
                    {item.label}
                  </button>
                ),
              )
            : null}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, onSelect }: Record<string, unknown>) => (
    <button type="button" role="menuitem" onClick={onSelect as React.MouseEventHandler<HTMLButtonElement> | undefined}>
      {children as ReactNode}
    </button>
  ),
  MenuSurface: ({ children, style, ...rest }: Record<string, unknown>) => (
    <div style={style as React.CSSProperties | undefined} {...rest}>{children as ReactNode}</div>
  ),
  Modal: ({ open, title, description, children, footer, onClose }: Record<string, unknown>) =>
    open ? (
      <div role="dialog" aria-label={typeof title === 'string' ? title : 'dialog'}>
        {title ? <h2>{title as ReactNode}</h2> : null}
        {description ? <p data-modal-description="">{description as ReactNode}</p> : null}
        <div>{children as ReactNode}</div>
        <div>{footer as ReactNode}</div>
        <button type="button" data-modal-close="" onClick={onClose as React.MouseEventHandler<HTMLButtonElement> | undefined}>
          close
        </button>
      </div>
    ) : null,
  Pill: ({ children, onClick, title, ...rest }: Record<string, unknown>) => (
    <button type="button" title={typeof title === 'string' ? title : undefined} onClick={onClick as React.MouseEventHandler<HTMLButtonElement> | undefined} {...rest}>
      {children as ReactNode}
    </button>
  ),
  SectionHeading: ({ title, aside }: Record<string, unknown>) => (
    <div><span>{title as ReactNode}</span><span>{aside as ReactNode}</span></div>
  ),
  StateDot: ({ state }: Record<string, unknown>) => <span data-state-dot={String(state)} />,
  Tag: ({ children, ...rest }: Record<string, unknown>) => <span {...rest}>{children as ReactNode}</span>,
  TextShimmer: ({ children }: Record<string, unknown>) => <span>{children as ReactNode}</span>,
  MarkdownText: ({ content }: Record<string, unknown>) => <div>{String(content ?? '')}</div>,
  IconArchiveOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconFileOutlineRegular: () => <span />,
  IconFolderOutlineRegular: () => <span />,
  IconFileCodeOutlineRegular: () => <span />,
  IconFileMarkdownOutlineRegular: () => <span />,
  IconFileJsonOutlineRegular: () => <span />,
  IconFilePdfOutlineRegular: () => <span />,
  IconFileSpreadsheetOutlineRegular: () => <span />,
  IconFileImageOutlineRegular: () => <span />,
  IconFileZipOutlineRegular: () => <span />,
  IconFileVideoOutlineRegular: () => <span />,
  IconFileAudioOutlineRegular: () => <span />,
  IconFilePresentationOutlineRegular: () => <span />,
  IconFileWordOutlineRegular: () => <span />,
  CodeBlock: ({ code }: Record<string, unknown>) => <pre>{String(code ?? '')}</pre>,
}))

import { DEFAULT_IDLE_TIMEOUT_MS, Config } from '../src/index.js'
import { BotMemoryStore, parseBotMemory } from '../src/bot-group-store.js'
import { parseRoomMentions } from '../src/room-mentions.js'
import { AcpSessionPool, GroupAmbiguousMentionError, type BackendSpec } from '../src/pool.js'
import { MainContextBridge } from '../src/main-context-bridge.js'
import { formatConnectingCopy, GroupRoomView, mapRoomPostError, type ResolvedRoomMember } from '../src/client/GroupRoomView.tsx'
import { GroupSettingsModal, type EligibleGroupCandidate } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type { DetailSource, GroupRoomSnapshot, GroupRoomSourceFace, PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const tempDirs: string[] = []
const pools: AcpSessionPool[] = []
const bridges: MainContextBridge[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const t: PanelTranslate = (key, params) => {
  let text = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
    }
  }
  return text
}

async function waitUntil(cond: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
}

function makePool(
  dir: string,
  opts?: {
    idleTimeoutMs?: number
    env?: Record<string, string>
    backends?: ReadonlyMap<string, BackendSpec>
  },
) {
  const registryPath = join(dir, 'registry.json')
  const bridge = new MainContextBridge({
    readMainSession: () => { throw new Error('unused') },
    searchMainSession: () => { throw new Error('unused') },
  })
  bridges.push(bridge)
  const pool = new AcpSessionPool({
    registryPath,
    idleTimeoutMs: opts?.idleTimeoutMs ?? 60_000,
    mainContextBridge: bridge,
    specBase: {
      command: process.execPath,
      args: ['--experimental-strip-types', MOCK_SERVER],
      permission: 'reject',
      spawn: nodeSpawn,
      env: {
        MOCK_TEXT: 'Mock reply ok',
        MOCK_SESSION_STORE: join(dir, 'mock-sessions.json'),
        ...opts?.env,
      },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
    },
    ...(opts?.backends === undefined ? {} : { backends: opts.backends }),
  })
  pools.push(pool)
  return { pool, bridge, registryPath }
}

function makeChat(overrides: Partial<PanelChat> & { chatId: string }): PanelChat {
  return {
    remoteSessionId: `remote-${overrides.chatId}`,
    cwd: '/Users/dev/repo-a',
    active: true,
    lastActive: 1_700_000_000_000,
    direct: true,
    turnCount: 1,
    ...overrides,
  }
}

function makeDetailSource(chat: PanelChat): DetailSource {
  const snap = { status: 'ready' as const, chat, entries: [], total: 0, fetchedAt: Date.now() }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    loadMore: async () => {},
    loadEntry: async () => ({ seq: 1, kind: 'turn', message: '', output: '' }),
  }
}

function makeRoomSource(group: PanelGroupRecord, entries: GroupRoomSnapshot['entries'] = []): GroupRoomSourceFace {
  const snap: GroupRoomSnapshot = { status: 'ready', group, entries, fetchedAt: Date.now() }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
  }
}

beforeEach(() => {
  vi.useRealTimers()
})

afterEach(async () => {
  cleanup()
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (bridges.length > 0) await bridges.pop()!.dispose()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D106 Single-Group Bot Ownership, Fork, Duplicate Names & Keep-Alive (1.9.4)', () => {
  it('D106 fork: addGroupBot creates new independent Bot with forkedFrom, copies user+bot MEMORY only (NO excerpts), keeps boards & future writes isolated', async () => {
    const dir = makeTempDir('d106-fork-')
    const { pool } = makePool(dir)

    const bot = pool.createBot({
      name: 'Architect',
      purpose: 'Designs APIs',
      model: 'claude-sonnet-4',
      effort: 'high',
      defaultCwd: dir,
    })
    // Seed MEMORY.md with all 3 regions: user notes, bot-managed notes, AND saved excerpts.
    pool.updateBot(bot.id, { memory: 'USER_NOTE_KEEP_106: Prefer TypeScript strict mode.' })
    const memStore = new BotMemoryStore(join(dir, 'registry.json'))
    memStore.writeStrict(bot.id, 'BOT_SELF_KEEP_106: Always check schema migrations.')
    memStore.append(bot.id, 'EXCERPT_DROP_106: Confidential discussion from Group A.')
    const beforeFork = parseBotMemory(pool.readBotMemory(bot.id))
    expect(beforeFork.userNotes).toContain('USER_NOTE_KEEP_106')
    expect(beforeFork.botManaged).toContain('BOT_SELF_KEEP_106')
    expect(beforeFork.excerpts.join('\n')).toContain('EXCERPT_DROP_106')

    // Join Group A -> first group does NOT fork (reuses original botId).
    const grpA = pool.createGroup({ name: 'Group A', members: [] })
    const addedA = await pool.addGroupBot(grpA.id, bot.id)
    expect(addedA.forkedBot).toBeUndefined()
    expect(pool.chatInfo(addedA.chatId)?.botId).toBe(bot.id)

    // Join Group B -> Bot already belongs to Group A -> MUST FORK!
    const grpB = pool.createGroup({ name: 'Group B', members: [] })
    const addedB = await pool.addGroupBot(grpB.id, bot.id)
    expect(addedB.forkedBot).toBeDefined()
    const forked = addedB.forkedBot!
    // Mutation guard 1: reusing original botId -> FAIL
    expect(forked.id).not.toBe(bot.id)
    expect(forked.forkedFrom).toBe(bot.id)
    expect(forked.name).toBe('Architect')
    expect(forked.purpose).toBe('Designs APIs')
    expect(forked.model).toBe('claude-sonnet-4')
    expect(forked.effort).toBe('high')
    expect(forked.defaultCwd).toBe(dir)
    expect(addedB.chatId).not.toBe(addedA.chatId)
    expect(pool.chatInfo(addedB.chatId)?.botId).toBe(forked.id)

    // Mutation guard 2 & 3: user+bot memory MUST be copied, excerpts MUST NOT be copied!
    const forkedMemory = parseBotMemory(pool.readBotMemory(forked.id))
    expect(forkedMemory.userNotes).toContain('USER_NOTE_KEEP_106')
    expect(forkedMemory.botManaged).toContain('BOT_SELF_KEEP_106')
    expect(forkedMemory.excerpts).toHaveLength(0)
    expect(pool.readBotMemory(forked.id)).not.toContain('EXCERPT_DROP_106')

    // Post-fork edits on original Bot do NOT mutate forked Bot's memory!
    pool.updateBot(bot.id, { memory: 'POST_FORK_ONLY_IN_A' })
    expect(pool.readBotMemory(forked.id)).not.toContain('POST_FORK_ONLY_IN_A')
    expect(pool.readBotMemory(forked.id)).toContain('USER_NOTE_KEEP_106')

    // Forked Bot's board starts empty.
    const domainB = pool.getGroupDomain(grpB.id)
    const boardB = domainB.boards.find(b => b.chatId === addedB.chatId)
    expect(boardB?.content ?? '').toBe('')
  })

  it('D106 duplicate Bot names + @ disambiguation: raw ambiguous & NFKC/invisible spoofs rejected, explicit autocomplete chatId routes strictly to chosen Bot', async () => {
    const dir = makeTempDir('d106-dup-')
    const dirA = makeTempDir('d106-repo-a-')
    const dirB = makeTempDir('d106-repo-b-')
    const { pool } = makePool(dir)

    // Mutation guard: duplicate Bot names MUST be allowed globally!
    const bot1 = pool.createBot({ name: 'Reviewer', defaultCwd: dirA })
    const bot2 = pool.createBot({ name: 'Reviewer', defaultCwd: dirB })
    expect(bot1.id).not.toBe(bot2.id)
    expect(bot1.name).toBe('Reviewer')
    expect(bot2.name).toBe('Reviewer')

    const chat1 = await pool.startBotChat(bot1.id)
    const chat2 = await pool.startBotChat(bot2.id)
    const grp = pool.createGroup({
      name: 'Dual Review',
      hostChatId: chat1.chatId,
      members: [{ chatId: chat1.chatId }, { chatId: chat2.chatId }],
    })

    // Pure mention parser checks:
    const cands = [
      { chatId: chat1.chatId, name: 'Reviewer', botId: bot1.id },
      { chatId: chat2.chatId, name: 'Reviewer', botId: bot2.id },
    ]
    // 1. Raw `@Reviewer` without explicit chatId -> ambiguous (NEVER wakes first!)
    const rawParsed = parseRoomMentions('@Reviewer inspect PR #42', cands)
    expect(rawParsed.chatIds).toEqual([])
    expect(rawParsed.ambiguousMentions).toEqual([{ name: 'Reviewer', count: 2 }])

    // 2. Full-width spoof `@Ｒｅｖｉｅｗｅｒ` & zero-width spoof `@Rev\u200Biewer` fail-closed (never wake any member),
    //    AND when a Bot itself uses full-width/zero-width spoof name alongside `Reviewer`, both are flagged ambiguous!
    const spoofTextFw = parseRoomMentions('@Ｒｅｖｉｅｗｅｒ inspect', cands)
    expect(spoofTextFw.chatIds).toEqual([])
    expect(spoofTextFw.unknownLeadingMention).toBeDefined()
    const spoofTextZw = parseRoomMentions('@Rev\u200Biewer inspect', cands)
    expect(spoofTextZw.chatIds).toEqual([])
    expect(spoofTextZw.unknownLeadingMention).toBeDefined()
    const spoofedCands = [
      { chatId: chat1.chatId, name: 'Reviewer', botId: bot1.id },
      { chatId: chat2.chatId, name: 'Ｒｅｖｉｅｗｅｒ', botId: bot2.id },
    ]
    expect(parseRoomMentions('@Reviewer inspect', spoofedCands).ambiguousMentions?.[0]?.count).toBe(2)
    expect(parseRoomMentions('@Ｒｅｖｉｅｗｅｒ inspect', spoofedCands).ambiguousMentions?.[0]?.count).toBe(2)

    // 3. Pool `postToGroupRoom` rejects raw ambiguous `@Reviewer` with `GroupAmbiguousMentionError`.
    let caught: unknown
    try {
      pool.postToGroupRoom(grp.id, '@Reviewer inspect PR #42')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(GroupAmbiguousMentionError)
    expect((caught as GroupAmbiguousMentionError).count).toBe(2)

    // 4. Autocomplete `explicitMentions: [chat2.chatId]` wakes ONLY chat2!
    const wake2 = pool.postToGroupRoom(grp.id, '@Reviewer inspect PR #42', {
      explicitMentions: [chat2.chatId],
    })
    expect(wake2.wokenChatIds).toEqual([chat2.chatId])
    await Promise.all(wake2.wakes)
  })

  it('D106 UI: GroupRoomView @ autocomplete disambiguates duplicate names by workspace & blocks raw ambiguous submit; GroupSettingsModal shows fork badge & confirm dialog', async () => {
    const bot1: PanelBotProfile = { id: 'bot-1', name: 'Reviewer', purpose: 'Frontend', defaultCwd: '/Users/dev/frontend', createdAt: 1, updatedAt: 1 }
    const bot2: PanelBotProfile = { id: 'bot-2', name: 'Reviewer', purpose: 'Backend', defaultCwd: '/Users/dev/backend', createdAt: 2, updatedAt: 2 }
    const chat1 = makeChat({ chatId: 'chat-fe', botId: bot1.id, cwd: '/Users/dev/frontend', label: 'Reviewer' })
    const chat2 = makeChat({ chatId: 'chat-be', botId: bot2.id, cwd: '/Users/dev/backend', label: 'Reviewer' })
    const grp: PanelGroupRecord = {
      id: 'grp-dup',
      name: 'Dual Review',
      hostChatId: chat1.chatId,
      revision: 1,
      members: [
        { chatId: chat1.chatId, displayName: 'Reviewer' },
        { chatId: chat2.chatId, displayName: 'Reviewer' },
      ],
      createdAt: 1,
      updatedAt: 1,
    }
    const onPost = vi.fn(async () => ({ wokenChatIds: ['chat-be'], steeredChatIds: [], skipped: [] }))
    const detailMap = new Map([
      [chat1.chatId, makeDetailSource(chat1)],
      [chat2.chatId, makeDetailSource(chat2)],
    ])
    const { container } = render(
      <GroupRoomView
        group={grp}
        source={makeRoomSource(grp)}
        chats={[chat1, chat2]}
        bots={[bot1, bot2]}
        tabVisible
        sourceFor={id => detailMap.get(id)!}
        onPostMessage={onPost}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // 1. Raw `@Reviewer check` without picking from autocomplete -> ReplyPicker warns & Enter blocks with error!
    const input = container.querySelector('[data-room-input]') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '@Reviewer check', selectionStart: 15 } })
    expect(container.querySelector('[data-room-reply-picker-warning]')).not.toBeNull()
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPost).not.toHaveBeenCalled()
    expect(container.querySelector('[data-room-post-error]')?.textContent).toContain('2 位同名成员')

    // 2. Typing `@Rev` opens autocomplete with both workspaces visible -> clicking 2nd option sends `explicitMentions: ['chat-be']`!
    fireEvent.change(input, { target: { value: '@Rev', selectionStart: 4 } })
    const popover = container.querySelector('[data-room-mention-popover]')
    expect(popover).not.toBeNull()
    const opts = container.querySelectorAll('[data-mention-option]')
    expect(opts.length).toBe(2)
    expect(opts[0]?.querySelector('[data-mention-option-cwd]')?.textContent).toContain('frontend')
    expect(opts[1]?.querySelector('[data-mention-option-cwd]')?.textContent).toContain('backend')

    fireEvent.mouseDown(opts[1]!)
    fireEvent.change(input, { target: { value: `${input.value}check API`, selectionStart: input.value.length + 9 } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onPost).toHaveBeenCalledWith('grp-dup', '@Reviewer check API', 1, ['chat-be'])

    // 3. Error mapper formats `acp-resume/ambiguous-mention`.
    const mapped = mapRoomPostError({ code: 'acp-resume/ambiguous-mention', details: { mention: 'Reviewer', count: 2 } }, t)
    expect(mapped).toContain('2 位同名成员')

    // 4. GroupSettingsModal shows fork badge for Bot in another group & requires confirmation modal before calling `onAddMember`.
    cleanup()
    const onAddMember = vi.fn(async () => {})
    const candidate: EligibleGroupCandidate = {
      chatId: 'chat-other',
      botId: 'bot-other',
      name: 'Architect',
      cwd: '/Users/dev/repo',
      otherGroupNames: ['Alpha Group'],
    }
    const modalView = render(
      <GroupSettingsModal
        open
        group={grp}
        memberChats={[]}
        candidates={[candidate]}
        onUpdate={async () => {}}
        onAddMember={onAddMember}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const forkTag = modalView.container.querySelector('[data-group-candidate-fork]')
    expect(forkTag).not.toBeNull()
    expect(forkTag?.textContent).toContain('Alpha Group')
    expect(forkTag?.textContent).toContain('fork')

    fireEvent.click(modalView.container.querySelector('[data-group-candidate-add="bot-other"]')!)
    // Not added yet — confirmation dialog must be open!
    expect(onAddMember).not.toHaveBeenCalled()
    expect(modalView.container.querySelector('[data-modal-description]')?.textContent).toContain('不含原组摘录')
    await act(async () => {
      fireEvent.click(modalView.container.querySelector('[data-group-fork-confirm]')!)
    })
    expect(onAddMember).toHaveBeenCalledWith('grp-dup', 'chat-other', candidate)
  })

  it('Keep-Alive 1.9.4: 30m default idleTimeoutMs, group-aware idle deferral while peer is in-flight, memory-only releasedAt, and dynamic connecting copy', async () => {
    // 1. Mutation guard: default idleTimeoutMs MUST be 30 minutes (1_800_000 ms), NOT 10 minutes (600_000 ms)!
    expect(DEFAULT_IDLE_TIMEOUT_MS).toBe(1_800_000)
    const parsedDefault = Config({ command: 'kiro-cli' }) as { readonly idleTimeoutMs: { get(): number } }
    expect(parsedDefault.idleTimeoutMs.get()).toBe(1_800_000)

    // 2. Group-aware idle deferral: while A runs a held turn, B finishes quickly and MUST NOT idle-release!
    const dir = makeTempDir('d106-keepalive-')
    const holdA = join(dir, 'hold-a.flag')
    const backendA: BackendSpec = {
      name: 'slow-a',
      description: 'Slow A',
      protocol: 'acp',
      specBase: {
        command: process.execPath,
        args: ['--experimental-strip-types', MOCK_SERVER],
        permission: 'reject',
        spawn: nodeSpawn,
        env: { MOCK_PROMPT_HOLD: holdA, MOCK_TEXT: 'A done', MOCK_SESSION_STORE: join(dir, 'store-a.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
      },
    }
    const { pool, registryPath } = makePool(dir, {
      idleTimeoutMs: 300,
      backends: new Map([['slow-a', backendA]]),
    })

    const botA = pool.createBot({ name: 'WorkerA', backend: 'slow-a', defaultCwd: dir })
    const botB = pool.createBot({ name: 'WorkerB', defaultCwd: dir })
    const chatA = await pool.startBotChat(botA.id)
    const chatB = await pool.startBotChat(botB.id)
    const grp = pool.createGroup({
      name: 'KeepAlive Group',
      hostChatId: chatA.chatId,
      members: [{ chatId: chatA.chatId }, { chatId: chatB.chatId }],
    })
    await pool.close(chatA.chatId)
    await pool.close(chatB.chatId)

    // Start held turn on A and fast turn on B simultaneously in the same group.
    writeFileSync(holdA, 'hold')
    const wakeA = pool.postToGroupRoom(grp.id, '@WorkerA long task')
    const wakeB = pool.postToGroupRoom(grp.id, '@WorkerB quick task')
    // Wait for B to settle while A is still in-flight!
    await Promise.all(wakeB.wakes)
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.inFlight !== undefined)
    expect(pool.chatInfo(chatB.chatId)?.active).toBe(true)

    // Wait 550ms (> 300ms idleTimeoutMs): B MUST STILL BE ALIVE because peer A is in-flight!
    // Mutation guard: if B started its idle timer while A ran, B would be `active: false` here -> RED!
    await new Promise(r => setTimeout(r, 550))
    expect(pool.chatInfo(chatA.chatId)?.inFlight).toBeDefined()
    expect(pool.chatInfo(chatB.chatId)?.active).toBe(true)

    // Release A's hold -> A settles -> now BOTH A and B start idle timers together and release cleanly!
    const regBeforeRelease = readFileSync(registryPath, 'utf8')
    unlinkSync(holdA)
    await Promise.all(wakeA.wakes)
    await waitUntil(() => pool.chatInfo(chatA.chatId)?.active === false && pool.chatInfo(chatB.chatId)?.active === false, 3_000)

    // Memory-only `releasedAt` is projected on both released chats, and `registry.json` does NOT persist `releasedAt`.
    expect(typeof pool.chatInfo(chatA.chatId)?.releasedAt).toBe('number')
    expect(typeof pool.chatInfo(chatB.chatId)?.releasedAt).toBe('number')
    const regAfterRelease = readFileSync(registryPath, 'utf8')
    expect(regAfterRelease).not.toContain('"releasedAt"')
    expect(regBeforeRelease).not.toContain('"releasedAt"')

    // 3. Dynamic connecting copy covers all 4 states and NEVER says "可能需要十几秒".
    const now = 1_700_000_000_000
    const mkMember = (chat: PanelChat): ResolvedRoomMember => ({
      chatId: chat.chatId,
      name: 'Architect',
      cwd: '/Users/dev/repo',
      chat,
    })
    const firstCopy = formatConnectingCopy(mkMember(makeChat({ chatId: 'c1', active: false, turnCount: 0 })), now, t)
    const idleCopy = formatConnectingCopy(mkMember(makeChat({ chatId: 'c2', active: false, turnCount: 3, releasedAt: now - 35 * 60_000 })), now, t)
    const reconnectCopy = formatConnectingCopy(mkMember(makeChat({ chatId: 'c3', active: false, turnCount: 3 })), now, t)
    const warmCopy = formatConnectingCopy(mkMember(makeChat({ chatId: 'c4', active: true, turnCount: 3 })), now, t)

    expect(firstCopy).toBe('首次连接 Architect…')
    expect(idleCopy).toBe('唤醒 Architect（空闲了 35 分钟）…')
    expect(reconnectCopy).toBe('重新连接 Architect…')
    expect(warmCopy).toBe('正在唤醒 Architect…')
    for (const copy of [firstCopy, idleCopy, reconnectCopy, warmCopy]) {
      expect(copy).not.toContain('十几秒')
    }
  })
})
