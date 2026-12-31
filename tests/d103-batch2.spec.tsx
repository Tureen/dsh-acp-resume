// @vitest-environment jsdom
/**
 * Comprehensive tests & mutation guards for 1.9.3 Batch-2 additions:
 * 1. Bot-level `model` & `effort` (3-tier precedence `backend default -> bot -> session`,
 *    multi-group `addGroupBot`, next-turn sync on live sessions, old registry compatibility,
 *    `CreateBotModal`/`BotSettingsModal` selectors + Bot header & left rail display).
 * 2. D101-G 1.9.3 File preview home-directory scope, sensitive path denylist, relative fallback
 *    to Bot `defaultCwd`, and 4 distinct modal error messages.
 * 3. Backend-aware Group MCP tool names (`kiro` -> `mcp_dsh_group_context_*`, `agy` -> bare),
 *    per-tool invocation name footer, 3 dedicated long-term `MEMORY.md` rules, and quiet gray
 *    rendering for benign `unknown tool` retries in `TurnBlocks`.
 * 4. Implicit-route mid-turn steering (unmentioned post to running target steers instead of `busy`;
 *    Codex reports `steer-unsupported`; `ReplyPicker` shows `插话：<name>`).
 * 5. Unified user post presentation: pure-text bubble (zero `@` capsules) + unified outside footer tags.
 *
 * @module dsh-acp-resume/tests/d103-batch2.spec
 */
import type { ReactNode } from 'react'
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as pathResolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nodeSpawn } from './helpers/node-spawn.js'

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
  IconChevronRightOutlineRegular: () => <svg data-icon="chevron-right" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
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
  Menu: ({ open, anchor, items, onSelect, children }: {
    open?: boolean
    anchor?: ReactNode
    items?: readonly { readonly id: string; readonly type?: string; readonly label?: ReactNode; readonly disabled?: boolean }[]
    onSelect?: (id: string) => void
    children?: ReactNode
  }) => (
    <div data-menu="">
      {anchor}
      {open ? (
        <div role="menu" data-menu-list="">
          {children}
          {(items ?? []).map(item => item.type ? null : (
            <button key={item.id} type="button" role="menuitem" data-menu-item-id={item.id} disabled={item.disabled} onClick={() => { onSelect?.(item.id) }}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect }: { children?: ReactNode; disabled?: boolean; onSelect: () => void }) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect() }}>{children}</button>,
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div data-menu-surface="" {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer, onClose }: {
    open: boolean; title: string; children?: ReactNode; footer?: ReactNode; onClose: () => void
  }) => open ? (
    <div role="dialog" aria-label={title} data-modal="">
      <button type="button" onClick={onClose}>×</button>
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
import { AcpSessionPool } from '../src/pool.ts'
import { buildGroupTrustedSummary, groupToolNamingForCommand } from '../src/bot-group-store.ts'
import { formatGroupToolDescription, GROUP_CONTEXT_MCP_TOOLS } from '../src/main-context-bridge.ts'
import { readWorkbenchFile, WorkbenchFileReadError } from '../src/workbench-file-reader.ts'
import { CreateBotModal, BotSettingsModal } from '../src/client/WorkbenchModals.tsx'
import { SharedDomainPanel } from '../src/client/SharedDomainPanel.tsx'
import { computeReadingScrollTarget, READING_SPACER_RATIO } from '../src/client/conversation-flow.tsx'
import { WorkbenchFilePreviewModal } from '../src/client/markdown-links.tsx'
import { isUnknownToolFailure, TurnBlocks } from '../src/client/turn-blocks.tsx'
import { extractReplySummary, extractUserPostPreview } from '../src/client/room-reply-card.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { MainMonitor } from '../src/client/MainMonitor.tsx'
import { zh, type PanelTranslate } from '../src/client/locales.ts'
import type {
  BackendSelectableOptions,
  DetailSource,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
} from '../src/client/face.ts'

const t: PanelTranslate = (key, params) => {
  let out = zh[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const here = pathResolve(fileURLToPath(import.meta.url), '..')
const mockAcpServer = join(here, 'mock-acp-server.ts')
const mockCodexServer = join(here, 'mock-codex-server.ts')
const tsxLoader = pathResolve(here, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')

const tempDirs: string[] = []
function makeTempDir(prefix = 'd103-b2-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

const poolsToDispose: AcpSessionPool[] = []

afterEach(async () => {
  cleanup()
  globalThis.localStorage?.clear()
  while (poolsToDispose.length > 0) {
    const p = poolsToDispose.pop()!
    await p.disposeAll().catch(() => undefined)
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeMockPool(dir: string, extraEnv: Record<string, string> = {}, backendDefaults?: Record<string, { model?: string; effort?: string }>): AcpSessionPool {
  const storePath = join(dir, 'mock-sessions.json')
  const modelOptions = [
    { value: 'claude-opus-4', name: 'Claude Opus 4' },
    { value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    { value: 'claude-haiku-4', name: 'Claude Haiku 4' },
  ]
  const effortOptions = [
    { value: 'low', name: 'low' },
    { value: 'medium', name: 'medium' },
    { value: 'high', name: 'high' },
    { value: 'xhigh', name: 'xhigh' },
    { value: 'max', name: 'max' },
  ]
  const catalogFor = (model: string) => [
    { id: 'model', category: 'model', name: 'Model', currentValue: model, options: modelOptions },
    { id: 'effortLevel', category: 'thought_level', name: 'Effort', currentValue: 'medium', options: effortOptions },
  ]
  const specBase = {
    spawn: nodeSpawn,
    command: process.execPath,
    args: [mockAcpServer],
    env: {
      MOCK_SESSION_STORE: storePath,
      MOCK_NO_SET_MODEL: '1',
      MOCK_CONFIG_OPTIONS: JSON.stringify(catalogFor('claude-opus-4')),
      MOCK_MODEL_CATALOGS: JSON.stringify({
        'claude-opus-4': catalogFor('claude-opus-4'),
        'claude-sonnet-4': catalogFor('claude-sonnet-4'),
        'claude-haiku-4': catalogFor('claude-haiku-4'),
      }),
      ...extraEnv,
    },
    permission: 'reject' as const,
    disposeGraceMs: 500,
    disposeEofGraceMs: 250,
  }
  const codexSpec = {
    spawn: nodeSpawn,
    command: process.execPath,
    args: [mockCodexServer],
    env: { MOCK_CODEX_STORE: join(dir, 'codex-store.json'), ...extraEnv },
    permission: 'reject' as const,
    disposeGraceMs: 500,
    disposeEofGraceMs: 250,
  }
  const pool = new AcpSessionPool({
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    specBase,
    backends: new Map([
      ['default', {
        name: 'default',
        protocol: 'acp',
        modelSelect: 'session',
        specBase,
      }],
      ['codex', {
        name: 'codex',
        protocol: 'codex',
        specBase: codexSpec,
        codex: { sandbox: 'read-only', approvalPolicy: 'never' },
      }],
    ]),
    ...(backendDefaults === undefined ? {} : { backendDefaults: () => backendDefaults }),
  })
  poolsToDispose.push(pool)
  return pool
}

describe('1.9.3 Batch-2: Bot model/effort 3-tier precedence, File preview scope, MCP naming/memory rules, Implicit steer & Unified posts', () => {
  it('Bot model & effort: 3-tier precedence (backend default -> bot -> session), multi-group addGroupBot, next-turn updateBot sync, and old registry compatibility', async () => {
    const dir = makeTempDir()
    const cwdA = join(dir, 'ws-a')
    mkdirSync(cwdA, { recursive: true })

    // Old registry without `model`/`effort` loads cleanly.
    writeFileSync(join(dir, 'registry.json'), JSON.stringify({
      version: 1,
      sessions: [],
      bots: [{ id: 'bot-legacy', name: 'LegacyBot', purpose: 'Old', createdAt: 1000, updatedAt: 1000 }],
    }))

    const pool = makeMockPool(dir, {}, { default: { model: 'claude-opus-4', effort: 'high' } })
    expect(pool.getBot('bot-legacy')?.model).toBeUndefined()
    expect(pool.getBot('bot-legacy')?.effort).toBeUndefined()

    // Before any session opens, `backendOptions` reports configured backendDefaults; unknown custom ACP (`node`) does NOT fabricate Kiro levels (D123 H2).
    const coldOpts = pool.backendOptions('default')
    expect(coldOpts.catalogKnown).toBe(false)
    expect(coldOpts.defaultModel).toBe('claude-opus-4')
    expect(coldOpts.defaultEffort).toBe('high')
    expect(coldOpts.effortLevels).toEqual([])

    // Create Bot overriding backend default (`claude-sonnet-4` / `medium` beats `claude-opus-4` / `high`).
    const bot = pool.createBot({
      name: 'Designer',
      purpose: 'UI',
      backend: 'default',
      model: 'claude-sonnet-4',
      effort: 'medium',
      defaultCwd: cwdA,
    })
    expect(bot.model).toBe('claude-sonnet-4')
    expect(bot.effort).toBe('medium')

    // First session opens with Bot-level model & effort (NOT backend default!).
    const c1 = await pool.startBotChat(bot.id)
    const info1 = pool.chatInfo(c1.chatId)!
    expect(info1.currentModel).toBe('claude-sonnet-4')
    expect(info1.currentEffort).toBe('medium')

    // After a live connection exists, `backendOptions` reports live catalog!
    const warmOpts = pool.backendOptions('default')
    expect(warmOpts.catalogKnown).toBe(true)
    expect(warmOpts.model?.options.map(o => o.value)).toEqual(['claude-opus-4', 'claude-sonnet-4', 'claude-haiku-4'])

    // D106: Adding a Bot already in Group1 to Group2 forks into a new independent Bot inheriting model/effort!
    const g1 = pool.createGroup({ name: 'Group1', hostChatId: c1.chatId, members: [{ chatId: c1.chatId }] })
    const g2 = pool.createGroup({ name: 'Group2', members: [] })
    const added = await pool.addGroupBot(g2.id, bot.id)
    expect(added.chatId).not.toBe(c1.chatId)
    expect(added.forkedBot).toBeDefined()
    expect(added.forkedBot?.id).not.toBe(bot.id)
    expect(added.forkedBot?.forkedFrom).toBe(bot.id)
    expect(added.forkedBot?.model).toBe('claude-sonnet-4')
    expect(added.forkedBot?.effort).toBe('medium')
    const addedOpts = pool.chatOptions(added.chatId)
    expect(addedOpts.model?.current).toBe('claude-sonnet-4')
    expect(addedOpts.effort !== 'not-offered' ? addedOpts.effort?.current : undefined).toBe('medium')
    await pool.send(added.chatId, 'Init group 2')
    expect(pool.chatInfo(added.chatId)?.currentModel).toBe('claude-sonnet-4')
    expect(pool.chatInfo(added.chatId)?.currentEffort).toBe('medium')

    // Per-session override on `c1` (`claude-haiku-4`) beats Bot-level (even while released awaiting group MCP)!
    await pool.setChatModel(c1.chatId, 'claude-haiku-4')
    expect(pool.chatOptions(c1.chatId).model?.current).toBe('claude-haiku-4')

    // Update original Bot model/effort -> `c1` keeps session model `claude-haiku-4` and adopts effort `xhigh`,
    // while the forked Bot in Group2 stays independent until explicitly updated!
    pool.updateBot(bot.id, { model: 'claude-opus-4', effort: 'xhigh' })
    pool.updateBot(added.forkedBot!.id, { model: 'claude-opus-4', effort: 'xhigh' })
    await pool.send(added.chatId, 'Hello group 2')
    expect(pool.chatInfo(added.chatId)?.currentModel).toBe('claude-opus-4')
    expect(pool.chatInfo(added.chatId)?.currentEffort).toBe('xhigh')

    await pool.send(c1.chatId, 'Hello group 1')
    expect(pool.chatInfo(c1.chatId)?.currentModel).toBe('claude-haiku-4')
    expect(pool.chatInfo(c1.chatId)?.currentEffort).toBe('xhigh')
    expect(g1.id).toBeTruthy()
  })

  it('CreateBotModal & BotSettingsModal support backend catalog + custom model fallback when no catalog exists', async () => {
    const onCreate = vi.fn(async () => {})
    const coldOptions: BackendSelectableOptions = {
      backend: 'default',
      protocol: 'acp',
      effortKind: 'kiro',
      defaultModel: 'claude-opus-4',
      defaultEffort: 'high',
      effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      catalogKnown: false,
    }
    const { container } = render(
      <CreateBotModal
        open
        readBackendOptions={async () => coldOptions}
        onCreate={onCreate}
        onClose={() => {}}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-bot-model-picker]')?.textContent).toContain('claude-opus-4')
    })
    expect(container.querySelector('[data-bot-model-no-catalog-hint]')).not.toBeNull()

    // Pick「自定义…」and type a custom model ID, pick effort `xhigh`, submit!
    fireEvent.click(container.querySelector('[data-bot-model-picker]')!)
    const customItem = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === zh.workbenchBotCustomOption)!
    fireEvent.click(customItem)
    const customInput = container.querySelector<HTMLInputElement>('[data-bot-model-custom-input]')!
    fireEvent.change(customInput, { target: { value: 'claude-sonnet-4.5' } })

    fireEvent.click(container.querySelector('[data-bot-effort-picker]')!)
    const xhighItem = [...container.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === 'xhigh')!
    fireEvent.click(xhighItem)

    fireEvent.change(container.querySelector('[data-bot-name-input]')!, { target: { value: 'CustomBot' } })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-create-bot-submit]')!)
    })
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      name: 'CustomBot',
      model: 'claude-sonnet-4.5',
      effort: 'xhigh',
    }))

    // BotSettingsModal displays next-turn hint & allows editing model/effort.
    const onSave = vi.fn(async () => {})
    const bot: PanelBotProfile = { id: 'bot-1', name: 'CustomBot', purpose: '', backend: 'default', model: 'claude-sonnet-4.5', effort: 'xhigh', createdAt: 1, updatedAt: 1 }
    const settingsView = render(
      <BotSettingsModal
        open
        bot={bot}
        readBackendOptions={async () => ({ ...coldOptions, catalogKnown: true, model: { options: [{ value: 'claude-opus-4', name: 'Claude Opus 4' }] } })}
        readMemory={async () => ''}
        onSave={onSave}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect(settingsView.container.querySelector('[data-bot-settings-next-turn-hint]')).not.toBeNull()
  })

  it('D101-G 1.9.3 file preview: allows sibling files in home, blocks outside-home & sensitive paths, falls back to bot defaultCwd, and shows 4 distinct modal errors', async () => {
    const fakeHome = makeTempDir('fake-home-')
    const outside = makeTempDir('outside-home-')
    const chatCwd = join(fakeHome, 'Developer', 'proj-a')
    const botDefaultCwd = join(fakeHome, 'Developer', 'proj-default')
    const siblingDir = join(fakeHome, 'Developer', 'sibling-repo')
    mkdirSync(chatCwd, { recursive: true })
    mkdirSync(botDefaultCwd, { recursive: true })
    mkdirSync(siblingDir, { recursive: true })
    mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
    mkdirSync(join(fakeHome, '.aws'), { recursive: true })
    mkdirSync(join(fakeHome, '.config', 'gcloud'), { recursive: true })
    mkdirSync(join(fakeHome, '.docker'), { recursive: true })

    writeFileSync(join(siblingDir, 'README.public.md'), '# Public Docs\n', 'utf8')
    writeFileSync(join(botDefaultCwd, 'fallback.md'), '# From Bot Default CWD\n', 'utf8')
    writeFileSync(join(outside, 'hosts'), '127.0.0.1 localhost\n', 'utf8')
    writeFileSync(join(fakeHome, '.ssh', 'id_rsa'), 'PRIVATE KEY', 'utf8')
    writeFileSync(join(fakeHome, '.aws', 'credentials'), 'AWS_KEY', 'utf8')
    writeFileSync(join(fakeHome, '.config', 'gcloud', 'adc.json'), '{}', 'utf8')
    writeFileSync(join(fakeHome, '.docker', 'config.json'), '{}', 'utf8')
    writeFileSync(join(fakeHome, '.netrc'), 'machine x', 'utf8')
    writeFileSync(join(fakeHome, '.npmrc'), '//token', 'utf8')
    writeFileSync(join(chatCwd, '.env.local'), 'SECRET=1', 'utf8')
    writeFileSync(join(chatCwd, 'client_secret.json'), '{}', 'utf8')
    writeFileSync(join(chatCwd, 'api_token.txt'), 'tok', 'utf8')
    symlinkSync(join(fakeHome, '.ssh', 'id_rsa'), join(chatCwd, 'innocent.txt'))
    writeFileSync(join(chatCwd, 'img.bin'), Buffer.from([0x00, 0x01, 0x02]))

    // 1. Sibling repo inside home is readable!
    const sib = readWorkbenchFile(chatCwd, join(siblingDir, 'README.public.md'), { homeDir: fakeHome })
    expect(sib.content).toBe('# Public Docs\n')
    expect(sib.relativePath).toBe('~/Developer/sibling-repo/README.public.md')

    // 2. Relative path missing in chatCwd falls back to botDefaultCwd!
    const fb = readWorkbenchFile(chatCwd, 'fallback.md', { homeDir: fakeHome, fallbackCwds: [botDefaultCwd] })
    expect(fb.content).toBe('# From Bot Default CWD\n')

    // 3. Outside home -> `outside-home` (Mutation ① guard)
    let outsideErr: unknown
    try { readWorkbenchFile(chatCwd, join(outside, 'hosts'), { homeDir: fakeHome }) } catch (e) { outsideErr = e }
    expect(outsideErr).toBeInstanceOf(WorkbenchFileReadError)
    expect((outsideErr as WorkbenchFileReadError).code).toBe('outside-home')

    // 4. Sensitive paths & symlink into `.ssh` -> `sensitive` (Mutation ② guard)
    const sensitivePaths = [
      join(fakeHome, '.ssh', 'id_rsa'),
      join(fakeHome, '.aws', 'credentials'),
      join(fakeHome, '.config', 'gcloud', 'adc.json'),
      join(fakeHome, '.docker', 'config.json'),
      join(fakeHome, '.netrc'),
      join(fakeHome, '.npmrc'),
      join(chatCwd, '.env.local'),
      join(chatCwd, 'client_secret.json'),
      join(chatCwd, 'api_token.txt'),
      join(chatCwd, 'innocent.txt'),
    ]
    for (const p of sensitivePaths) {
      let err: unknown
      try { readWorkbenchFile(chatCwd, p, { homeDir: fakeHome }) } catch (e) { err = e }
      expect(err, p).toBeInstanceOf(WorkbenchFileReadError)
      expect((err as WorkbenchFileReadError).code, p).toBe('sensitive')
    }

    // 5. Missing file -> `not-found`; binary -> `not-text`
    let missingErr: unknown
    try { readWorkbenchFile(chatCwd, 'does-not-exist.md', { homeDir: fakeHome, fallbackCwds: [botDefaultCwd] }) } catch (e) { missingErr = e }
    expect((missingErr as WorkbenchFileReadError).code).toBe('not-found')

    let binErr: unknown
    try { readWorkbenchFile(chatCwd, 'img.bin', { homeDir: fakeHome }) } catch (e) { binErr = e }
    expect((binErr as WorkbenchFileReadError).code).toBe('not-text')

    // 6. Modal renders 4 DISTINCT messages (Mutation ③ guard)!
    const renderedMessages: string[] = []
    for (const reason of ['not-found', 'outside-home', 'sensitive', 'not-text'] as const) {
      const view = render(
        <WorkbenchFilePreviewModal
          request={{ chatId: 'chat-a', path: '/test/file.txt' }}
          readFile={async () => { throw new RemoteError('acp-resume/file-preview-error', reason, { reason, path: '/test/file.txt' }) }}
          onClose={() => {}}
          t={t}
        />,
      )
      await waitFor(() => {
        expect(view.container.querySelector(`[data-file-preview-error="${reason}"]`)).not.toBeNull()
      })
      renderedMessages.push(view.container.querySelector(`[data-file-preview-error="${reason}"]`)!.textContent!)
      view.unmount()
    }
    expect(new Set(renderedMessages).size).toBe(4)
    expect(renderedMessages[0]).toContain('文件不存在')
    expect(renderedMessages[1]).toContain('家目录之外')
    expect(renderedMessages[2]).toContain('出于安全不预览此文件')
    expect(renderedMessages[3]).toContain('不是文本或过大')
  })

  it('MCP tool naming (prefixed `mcp_dsh_group_context_*` for kiro/agy vs bare for generic CLI), invocation name in every tool description, 3 memory rules, and quiet unknown-tool / lazy-load UI', () => {
    expect(groupToolNamingForCommand('kiro-cli')).toBe('kiro')
    expect(groupToolNamingForCommand('/usr/local/bin/kiro-cli')).toBe('kiro')
    expect(groupToolNamingForCommand('agy')).toBe('kiro')
    expect(groupToolNamingForCommand('custom-acp')).toBe('bare')

    const baseOpts = {
      groupId: 'grp-1',
      groupName: 'Release',
      selfChatId: 'chat-a',
      peers: [{ chatId: 'chat-a', name: 'Lead', cwd: '/repo', active: true, inFlight: false }],
      hasGroupMcp: true,
    }

    // Mutation ① guard: kiro trusted summary MUST use `mcp_dsh_group_context_*` and ZERO bare `write_own_board`/`write_own_memory`!
    const kiroSummary = buildGroupTrustedSummary({ ...baseOpts, toolNaming: 'kiro' })
    expect(kiroSummary).toContain('`mcp_dsh_group_context_write_own_board`')
    expect(kiroSummary).toContain('`mcp_dsh_group_context_write_own_memory`')
    expect(kiroSummary).toContain('`mcp_dsh_group_context_create_task`')
    expect(kiroSummary).not.toContain('`write_own_board`')
    expect(kiroSummary).not.toContain('`write_own_memory`')
    // 5 dedicated tiered memory rules (cross-group, append-only, trigger timing #4, positive/negative example #5)
    expect(kiroSummary).toContain('across all groups and workspaces')
    expect(kiroSummary).toContain('Append-only & user rules are read-only')
    expect(kiroSummary).toContain('After finishing a piece of work')

    const agySummary = buildGroupTrustedSummary({ ...baseOpts, toolNaming: 'bare' })
    expect(agySummary).toContain('`write_own_board`')
    expect(agySummary).toContain('`write_own_memory`')
    expect(agySummary).not.toContain('mcp_dsh_group_context_')

    // Mutation ② guard: EVERY group MCP tool description includes exact invocation name!
    for (const tool of GROUP_CONTEXT_MCP_TOOLS) {
      const kiroDesc = formatGroupToolDescription(tool.name, tool.description, 'kiro')
      expect(kiroDesc).toContain(`Invocation name: \`mcp_dsh_group_context_${tool.name}\``)
      const agyDesc = formatGroupToolDescription(tool.name, tool.description, 'bare')
      expect(agyDesc).toContain(`Invocation name: \`${tool.name}\``)
    }

    // Mutation ③ guard: benign `unknown tool` renders quietly (ZERO red danger tag), while real tool failure STILL renders red danger tag!
    const unknownBlock = {
      kind: 'tool' as const,
      toolCallId: 'tc-unknown',
      title: 'Run write_own_memory',
      status: 'failed' as const,
      content: [{ type: 'content' as const, block: { type: 'text' as const, text: 'unknown tool: "write_own_memory" — check spelling' } }],
    }
    const realFailBlock = {
      kind: 'tool' as const,
      toolCallId: 'tc-real-fail',
      title: 'Run test',
      status: 'failed' as const,
      content: [{ type: 'content' as const, block: { type: 'text' as const, text: 'Error: permission denied' } }],
    }
    expect(isUnknownToolFailure(unknownBlock)).toBe(true)
    expect(isUnknownToolFailure(realFailBlock)).toBe(false)

    const { container } = render(
      <TurnBlocks
        blocks={[unknownBlock, { kind: 'text', text: 'retried with prefixed name' }, realFailBlock]}
        live={false}
        active={false}
        t={t}
      />,
    )
    const unknownEl = container.querySelector('[data-tool-id="tc-unknown"]')!
    expect(unknownEl.hasAttribute('data-tool-unknown-retry')).toBe(true)
    expect(unknownEl.querySelector('[data-tag="danger"]')).toBeNull()

    const realFailEl = container.querySelector('[data-tool-id="tc-real-fail"]')!
    expect(realFailEl.hasAttribute('data-tool-unknown-retry')).toBe(false)
    expect(realFailEl.querySelector('[data-tag="danger"]')?.textContent).toBe(zh.turnToolFailed)
  })

  it('Implicit-route steer on Codex returns steer-unsupported (not busy), and GroupRoomView renders unified pure-text user bubbles + outside tags + ReplyPicker steer preview', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const readyCodex = join(dir, 'ready-codex')
    const pool = makeMockPool(dir, {
      MOCK_HANG: '1',
      MOCK_READY_FILE: readyCodex,
      MOCK_CODEX_STEER_UNSUPPORTED: '1',
    })

    const codexBot = pool.createBot({ name: 'CodexBot', backend: 'codex', defaultCwd: cwd })
    const codexChat = await pool.startBotChat(codexBot.id)
    const group = pool.createGroup({ name: 'CodexGroup', hostChatId: codexChat.chatId, members: [{ chatId: codexChat.chatId }] })

    const wake = pool.postToGroupRoom(group.id, 'Start long codex turn')
    await waitFor(() => { expect(existsSync(readyCodex)).toBe(true) })

    // D206: Codex defaults to native `turn/steer`, so the first unmentioned post attempts live steer;
    // when MOCK_CODEX_STEER_UNSUPPORTED returns -32601, runPostSteer learns unsupported and degrades to queue!
    const firstImplicitCodex = pool.postToGroupRoom(group.id, 'Follow up while codex running')
    expect(firstImplicitCodex.steeredChatIds).toEqual([codexChat.chatId])
    await Promise.all(firstImplicitCodex.wakes)
    expect(pool.queuedSendsFor(codexChat.chatId)).toHaveLength(1)

    // Subsequent post after learning unsupported queues directly with no premature post (D168/D173, NOT throw `busy`!).
    const implicitCodex = pool.postToGroupRoom(group.id, 'Second follow up after unsupported learned')
    expect(implicitCodex.queuedChatIds).toEqual([codexChat.chatId])
    expect(implicitCodex.post).toBeUndefined()
    expect(implicitCodex.steeredChatIds).toEqual([])
    expect(implicitCodex.wokenChatIds).toEqual([])
    await pool.stopTurn(codexChat.chatId)
    await Promise.all(wake.wakes)

    // Unified user post UI + ReplyPicker steer label for running implicit target:
    const chatA: PanelChat = {
      chatId: 'chat-a',
      cwd: '/repo',
      backend: 'default',
      backendDisplay: 'kiro-cli',
      active: true,
      lastActive: 2000,
      direct: true,
      botId: 'bot-a',
      groupId: 'grp-ui',
      inFlight: { chatId: 'chat-a', message: 'working', startedAt: 1900, groupId: 'grp-ui' },
    }
    const botA: PanelBotProfile = { id: 'bot-a', name: 'Architect', purpose: '', backend: 'default', createdAt: 1, updatedAt: 1 }
    const uiGroup: PanelGroupRecord = {
      id: 'grp-ui',
      name: 'Design',
      hostChatId: 'chat-a',
      members: [{ chatId: 'chat-a', displayName: 'Architect' }],
      createdAt: 1,
      updatedAt: 2,
      revision: 1,
    }
    const snap: GroupRoomSnapshot = {
      status: 'ready',
      group: uiGroup,
      fetchedAt: 3000,
      entries: [
        // Post 1: explicit `@Architect` steer post
        { kind: 'post', seq: 1, at: 2000, author: 'user', text: '@Architect 顺便看一下边界', mentions: ['chat-a'], mentionNames: ['Architect'], steered: true },
        // Post 2: implicit non-`@` post
        { kind: 'post', seq: 2, at: 2010, author: 'user', text: '再补一条上下文', mentions: ['chat-a'], mentionNames: ['Architect'], routedToHost: true },
      ],
    }
    const source: GroupRoomSourceFace = {
      getSnapshot: () => snap,
      subscribe: () => () => {},
      refresh: async () => {},
    }
    const detail: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: chatA, entries: [], total: 0, olderCount: 0, loadingOlder: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => null,
    }

    const { container } = render(
      <GroupRoomView
        group={uiGroup}
        source={source}
        chats={[chatA]}
        bots={[botA]}
        tabVisible
        sourceFor={() => detail}
        onPostMessage={async () => ({ wokenChatIds: [], steeredChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    const p1 = container.querySelector('[data-room-post="1"]')!
    const p2 = container.querySelector('[data-room-post="2"]')!
    // Mutation ① guard: ZERO `@` blue capsules inside user bubble, AND D105 strips leading routing `@Architect `!
    expect(p1.querySelector('[data-room-mention]')).toBeNull()
    expect(p1.querySelector('[data-conversation-user-text]')?.textContent).toBe('顺便看一下边界')
    // Mutation ② guard: BOTH `@` post and non-`@` post share identical `[data-room-target-badge]` outside bubble!
    expect(p1.querySelector('[data-room-target-badge]')?.textContent).toContain('→')
    expect(p1.querySelector('[data-room-target-badge]')?.textContent).toContain('Architect')
    expect(p1.querySelector('[data-room-steer-badge]')?.textContent).toBe(zh.roomSteerBadge)
    expect(p2.querySelector('[data-room-target-badge]')?.textContent).toContain('→')
    expect(p2.querySelector('[data-room-target-badge]')?.textContent).toContain('Architect')

    // ReplyPicker shows `插话：Architect` when implicit target is in flight!
    expect(container.querySelector('[data-room-reply-picker]')?.textContent).toContain(zh.roomReplyPickerSteer.replace('{target}', 'Architect'))
  })

  it('Right-rail real-scale Task card (800-char notes) clamps to overview + expands on click + strips bare ## 结论 in board preview, and reading scroll lands new replies in upper third (< 60%) while holding still during growth', () => {
    const longNotes = [
      '【只读探索，先不要启动打包/构建/发版】',
      '1. 发版技能与门禁：核对 release-lingee-cli 与 README.public.md 的前置检查项。',
      '2. 角色规程：梳理发版经理、主设计架构师、QA 三方职责边界与签字节点。',
      '3. 构建脚本：静态审阅 build-release.mjs 与 publish.mjs 的产物路径与 provenance。',
      '4. 历史归档：对比 0.2.3 与 0.2.4 复盘记录，拉出双仓同步与签名坑。',
      '5. 本机盘点：检查 Node / pnpm / gh / npm 登录态与磁盘空间，产出只读清单。',
    ].join('\n')
    const domainSnap = {
      status: 'ready' as const,
      tasksRevision: 1,
      tasks: [
        {
          id: 'T-1',
          title: '0.2.5 发版前只读探索：熟悉上下文、脚本、历史归档与本机条件（先不打包）',
          status: 'todo' as const,
          assigneeChatId: 'chat-a',
          assigneeName: 'Toolhub 竞品分析架构师',
          notes: longNotes,
          createdBy: { kind: 'bot' as const, chatId: 'chat-b', name: 'Toolhub 主设计架构师' },
          updatedBy: { kind: 'bot' as const, chatId: 'chat-b', name: 'Toolhub 主设计架构师' },
          sourcePostSeq: 1,
          createdAt: 1000,
          updatedAt: 2000,
          version: 1,
        },
      ],
      deletedTasks: [],
      boards: [
        {
          chatId: 'chat-a',
          botId: 'bot-a',
          authorName: 'Toolhub 竞品分析架构师',
          content: '## 结论\n- OpenCode v2 与 Codex 拆解已完成\n- 建议保持首段结论卡',
          bytes: 96,
          updatedAt: 2000,
          sourcePostSeq: 1,
        },
      ],
      fetchedAt: 3000,
    }
    const domain = {
      getSnapshot: () => domainSnap,
      subscribe: () => () => {},
      refresh: async () => {},
    }

    const { container } = render(
      <SharedDomainPanel domain={domain} wide onJumpToPost={() => {}} t={t} />,
    )

    const taskCard = container.querySelector('[data-domain-task="T-1"]') as HTMLElement
    // Kanban status (R1 1C): NO text status tag (`待办`) next to title; quiet `todo` task drops heavy boxed border while `doing`/`blocked` keep 2px accent border.
    const statusTags = [...taskCard.querySelectorAll('[data-tag]')].filter(el => el.textContent === zh.taskStatusTodo)
    expect(statusTags).toHaveLength(0)
    expect(taskCard.getAttribute('data-domain-task-status')).toBe('todo')
    // Collapsed overview: title clamped to 3 lines (D105 fluid right rail), summary clamped to 1 line, full detail UNMOUNTED.
    const titleEl = taskCard.querySelector<HTMLElement>('[data-domain-task-title="T-1"]')!
    expect(titleEl.style.WebkitLineClamp).toBe('3')
    const summaryEl = taskCard.querySelector<HTMLElement>('[data-domain-task-summary="T-1"]')!
    expect(summaryEl.style.WebkitLineClamp).toBe('1')
    expect(taskCard.querySelector('[data-domain-task-detail-full="T-1"]')).toBeNull()
    // Single-line meta with primary assignee + `+1` (no second full bot name wrapping!).
    const metaEl = taskCard.querySelector<HTMLElement>('[data-domain-task-meta="T-1"]')!
    expect(metaEl.style.flexWrap).toBe('nowrap')
    expect(metaEl.textContent).toContain('Toolhub 竞品分析架构师')
    expect(metaEl.textContent).toContain('+1')
    expect(metaEl.textContent).not.toContain('Toolhub 主设计架构师')

    // Click to expand mounts full 800-char notes; clicking again unmounts (D62/D77).
    fireEvent.click(taskCard.querySelector('[data-domain-task-toggle="T-1"]')!)
    expect(taskCard.querySelector('[data-domain-task-detail-full="T-1"]')?.textContent).toContain('5. 本机盘点')
    fireEvent.click(taskCard.querySelector('[data-domain-task-toggle="T-1"]')!)
    expect(taskCard.querySelector('[data-domain-task-detail-full="T-1"]')).toBeNull()

    // D211: Boards start collapsed by default; expand to inspect collapsed board preview.
    fireEvent.click(container.querySelector('[data-shared-domain-section="boards"] button')!)
    // Board collapsed preview strips bare leading `## 结论` heading so line 1 starts with substance.
    const boardPreview = container.querySelector('[data-domain-board-preview="chat-a"]')?.textContent ?? ''
    expect(boardPreview.startsWith('结论')).toBe(false)
    expect(boardPreview).toContain('OpenCode v2')

    // Reading-space scroll math & mutation guard (updated 2.1.2 E):
    // - Long latest card (>= 1/3 viewport): first line lands in upper ~1/3 reading zone!
    // - Short latest card (< 1/3 viewport): lands flush bottom with zero empty void!
    const viewportHeight = 736
    const spacer = Math.round(viewportHeight * READING_SPACER_RATIO)
    const lastItemStart = 4000
    const longItemSize = 280 // >= 736 / 3 (245px)
    const totalSize = lastItemStart + longItemSize + spacer
    const anchorScrollTop = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize,
      readingSpacerPx: spacer,
      lastItemStart,
      lastItemSize: longItemSize,
    })!
    const firstLineY = lastItemStart - anchorScrollTop
    expect(firstLineY / viewportHeight).toBeLessThan(0.6)
    expect(firstLineY / viewportHeight).toBeGreaterThanOrEqual(0.25)

    // Short latest card (< 1/3 viewport) lands flush bottom instead of leaving an empty void below!
    const shortTotal = lastItemStart + 110 + 16
    const shortAnchor = computeReadingScrollTarget({
      mode: 'anchor',
      viewportHeight,
      currentScrollTop: 0,
      totalSize: shortTotal,
      readingSpacerPx: 0,
      lastItemStart,
      lastItemSize: 110,
    })!
    expect(shortTotal - viewportHeight - shortAnchor).toBeLessThan(24)

    // Streaming growth inside reading zone (280px -> 340px) MUST hold viewport rock-still (`undefined`)!
    const growWithin = computeReadingScrollTarget({
      mode: 'grow',
      viewportHeight,
      currentScrollTop: anchorScrollTop,
      totalSize: lastItemStart + 340 + spacer,
      readingSpacerPx: spacer,
      lastItemStart,
      lastItemSize: 340,
    })
    expect(growWithin).toBeUndefined()

    // Once content overflows 78% of viewport height (600px), gently track downward!
    const growPast = computeReadingScrollTarget({
      mode: 'grow',
      viewportHeight,
      currentScrollTop: anchorScrollTop,
      totalSize: lastItemStart + 600 + spacer,
      readingSpacerPx: spacer,
      lastItemStart,
      lastItemSize: 600,
    })
    expect(growPast).toBeDefined()
    expect(growPast!).toBeGreaterThan(anchorScrollTop)
  })

  it('Round-2 B2/B3 + UX guards: stacked-heading extractor, @-stripped user preview, frozen ↓ badge & running-settle auto-unfreeze, global Esc, sticky collapse, 1-click process, ghost dedupe, +N strip, and left-rail blocked-task signal', async () => {
    // 1. B3: extractReplySummary skips ALL consecutive stacked headings, numbered titles, bold titles, dividers & code fences.
    const stackedKiro = [
      '# 架构师视角：0.1.0 风险清单',
      '',
      '## 一、核心结论与现状',
      '',
      '---',
      '',
      '三项阻断已全部定位：全量测试假池缺方法、冻结态下新回复无回底提示、以及结论卡误取二级标题。',
      '',
      '## 二、逐项详细取证',
      '以下是超过两百字的详细取证正文，用于确认 hasMore 为 true 且总字数准确统计。'.repeat(4),
    ].join('\n')
    const sum1 = extractReplySummary(stackedKiro)
    expect(sum1.summary).toBe('三项阻断已全部定位：全量测试假池缺方法、冻结态下新回复无回底提示、以及结论卡误取二级标题。')
    expect(sum1.hasMore).toBe(true)
    expect(sum1.totalChars).toBeGreaterThan(150)

    const boldAndNumbered = '**评审摘要**\n1. 现状盘点\n真实结论：建议保留 248px 固定右栏并用全局 Esc 退出展开态。\n\n详细说明略。'
    expect(extractReplySummary(boldAndNumbered).summary).toBe('真实结论：建议保留 248px 固定右栏并用全局 Esc 退出展开态。')

    const codeThenProse = '```bash\npnpm test\n```\n\n全部 1230 项测试通过，无回归。'
    expect(extractReplySummary(codeThenProse).summary).toBe('全部 1230 项测试通过，无回归。')

    const headingOnly = '# 仅标题无正文\n## 二级标题'
    expect(extractReplySummary(headingOnly).summary).toBe('仅标题无正文')

    // 2. User post folded preview strips ALL leading `@member` tokens and lands on real task line.
    const longMentionPost = '@Toolhub 主设计架构师 @Toolhub 竞品分析架构师 @Toolhub 测试与验收\n\n【只读探索任务】请分别核对三端实现并沉淀黑板。\n1. 详情 A\n2. 详情 B'
    expect(extractUserPostPreview(longMentionPost, ['Toolhub 主设计架构师', 'Toolhub 竞品分析架构师', 'Toolhub 测试与验收']))
      .toBe('【只读探索任务】请分别核对三端实现并沉淀黑板。')

    // 3. B2 + UX: Frozen `↓ N 条新回复` badge, running-card settle auto-unfreeze, global Esc, sticky collapse, 1-click process, ghost dedupe & +N member strip.
    const makeMemberChat = (id: string, name: string, inFlight?: PanelChat['inFlight']): PanelChat => ({
      chatId: id,
      cwd: `/repo/${name}`,
      backend: 'default',
      backendDisplay: 'kiro-cli',
      active: true,
      lastActive: 2000,
      direct: true,
      botId: `bot-${id}`,
      groupId: 'grp-r2',
      ...(inFlight === undefined ? {} : { inFlight }),
    })
    const sixChats: PanelChat[] = [
      makeMemberChat('c1', 'Arch'),
      makeMemberChat('c2', 'Comp', { chatId: 'c2', message: 'work', startedAt: 2500, groupId: 'grp-r2' }),
      makeMemberChat('c3', 'QA', { chatId: 'c3', message: 'ghost', startedAt: 1800, groupId: 'grp-r2' }),
      makeMemberChat('c4', 'Ops'),
      makeMemberChat('c5', 'Docs'),
      makeMemberChat('c6', 'Sec'),
    ]
    const sixBots: PanelBotProfile[] = sixChats.map((c, idx) => ({
      id: c.botId!,
      name: `Bot${idx + 1}`,
      purpose: '',
      backend: 'default',
      createdAt: 1,
      updatedAt: 1,
    }))
    const grpR2: PanelGroupRecord = {
      id: 'grp-r2',
      name: 'Round2Group',
      hostChatId: 'c1',
      members: sixChats.map((c, idx) => ({ chatId: c.chatId, displayName: `Bot${idx + 1}` })),
      blockedTaskCount: 2,
      createdAt: 1,
      updatedAt: 2,
      revision: 1,
    }
    let currentSnap: GroupRoomSnapshot = {
      status: 'ready',
      group: grpR2,
      fetchedAt: 5000,
      entries: [
        { kind: 'post', seq: 1, at: 1500, author: 'user', text: longMentionPost, mentions: ['c1', 'c2', 'c3'], mentionNames: ['Bot1', 'Bot2', 'Bot3'] },
        { kind: 'reply', seq: 2, at: 2000, inReplyToSeq: 1, chatId: 'c1', botId: 'bot-c1', authorName: 'Bot1', cwd: '/repo/Arch', turnSeq: 1, output: stackedKiro, stopReason: 'completed', durationMs: 3000 },
        // Settled reply for `c3` at 2100 >= c3.inFlight.startedAt (1800) -> ghost running card for c3 MUST be deduped!
        { kind: 'reply', seq: 3, at: 2100, inReplyToSeq: 1, chatId: 'c3', botId: 'bot-c3', authorName: 'Bot3', cwd: '/repo/QA', turnSeq: 1, output: '已完成压测。', stopReason: 'completed', durationMs: 2000 },
      ],
    }
    const listeners = new Set<() => void>()
    const roomSource: GroupRoomSourceFace = {
      getSnapshot: () => currentSnap,
      subscribe: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
      refresh: async () => {},
    }
    const detailWithBlocks: DetailSource = {
      getSnapshot: () => ({ status: 'ready', chat: sixChats[0], entries: [], total: 0, olderCount: 0, loadingOlder: false }),
      subscribe: () => () => {},
      refresh: async () => {},
      loadMore: async () => {},
      loadEntry: async () => ({
        kind: 'turn',
        seq: 1,
        at: 2000,
        message: 'hi',
        output: stackedKiro,
        stopReason: 'completed',
        blocks: [
          { kind: 'thought', text: 'Inspecting files' },
          { kind: 'tool', toolCallId: 't1', title: 'Read pool.ts', status: 'completed' },
          { kind: 'text', text: stackedKiro },
        ],
      }),
    }

    const view = render(
      <GroupRoomView
        group={grpR2}
        source={roomSource}
        chats={sixChats}
        bots={sixBots}
        tabVisible
        sourceFor={() => detailWithBlocks}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )

    // Header member strip shows 4 visible pills + unified `成员 6 ▾` trigger (zero `+2` overflow residual, D112 Stage 3)!
    expect(view.container.querySelector('[data-room-members-more]')).toBeNull()
    expect(view.container.querySelector('[data-group-member-menu-trigger="grp-r2"][data-group-member-menu-source="room-header"]')?.textContent).toContain('成员 6')
    // Ghost double-card dedupe: c3 has settled reply at 2100 >= 1800 so ZERO running card for c3; c2 IS running!
    expect(view.container.querySelector('[data-room-running-card="c3"]')).toBeNull()
    expect(view.container.querySelector('[data-room-running-card="c2"]')).not.toBeNull()
    // Expandable affordance button with char count renders on long reply seq 2!
    const expandBtn = view.container.querySelector('[data-room-expand-btn="2"]')
    expect(expandBtn?.textContent).toContain('展开全文')

    // Click process toggle on seq 2 -> opens card + neutral expanded header + 1-click ProcessGroup auto-open (no duplicate sticky-collapse button per D105)!
    await act(async () => {
      fireEvent.click(view.container.querySelector('[data-room-reply="2"] [data-room-process-toggle]')!)
    })
    await waitFor(() => {
      expect(view.container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).not.toBeNull()
      expect(view.container.querySelector('[data-room-reply="2"] [data-room-sticky-header]')).not.toBeNull()
      expect(view.container.querySelector('[data-room-reply="2"] [data-room-sticky-collapse]')).toBeNull()
      expect(view.container.querySelector('[data-room-reply="2"] [data-process-group][data-open]')).not.toBeNull()
    })

    // B2-B: While seq 2 is expanded (frozen), a new reply seq 4 lands -> `↓ 1 条新回复` MUST appear!
    currentSnap = {
      ...currentSnap,
      entries: [
        ...currentSnap.entries,
        { kind: 'reply', seq: 4, at: 4000, inReplyToSeq: 1, chatId: 'c4', botId: 'bot-c4', authorName: 'Bot4', cwd: '/repo/Ops', turnSeq: 1, output: '新回复已送达。', stopReason: 'completed', durationMs: 1200 },
      ],
    }
    await act(async () => { for (const fn of listeners) fn() })
    const jumpBtn = view.container.querySelector('[data-jump-to-bottom]')
    expect(jumpBtn).not.toBeNull()
    expect(jumpBtn?.getAttribute('data-jump-badge')).toContain('1 条新回复')
    expect(jumpBtn?.textContent).toContain('1 条新回复')

    // Clicking `↓` unfreezes (collapses expanded card) and clears the badge!
    await act(async () => { fireEvent.click(jumpBtn!) })
    expect(view.container.querySelector('[data-room-reply-expanded]')).toBeNull()
    expect(view.container.querySelector('[data-jump-badge]')).toBeNull()

    // Global Esc from document.body collapses expanded card!
    await act(async () => { fireEvent.click(view.container.querySelector('[data-room-expand-btn="2"]')!) })
    expect(view.container.querySelector('[data-room-reply="2"][data-room-reply-expanded]')).not.toBeNull()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(view.container.querySelector('[data-room-reply-expanded]')).toBeNull()

    // B2-A: Expanding a RUNNING card (`live:c2`) and then settling c2 MUST auto-clear expandedKey (never deadlock freeze)!
    await act(async () => {
      fireEvent.click(view.container.querySelector('[data-room-running-card="c2"] [data-room-process-toggle]')!)
    })
    expect(view.container.querySelector('[data-room-running-expanded]')).not.toBeNull()

    const settledChats = sixChats.map(c => (c.chatId === 'c2' ? { ...c, inFlight: undefined } : c))
    currentSnap = {
      ...currentSnap,
      entries: [
        ...currentSnap.entries,
        { kind: 'reply', seq: 5, at: 5500, inReplyToSeq: 1, chatId: 'c2', botId: 'bot-c2', authorName: 'Bot2', cwd: '/repo/Comp', turnSeq: 1, output: 'c2 已完成。', stopReason: 'completed', durationMs: 3000 },
      ],
    }
    view.rerender(
      <GroupRoomView
        group={grpR2}
        source={roomSource}
        chats={settledChats}
        bots={sixBots}
        tabVisible
        sourceFor={() => detailWithBlocks}
        onPostMessage={async () => ({ wokenChatIds: [], skipped: [] })}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        t={t}
      />,
    )
    await waitFor(() => {
      expect(view.container.querySelector('[data-room-running-expanded]')).toBeNull()
      expect(view.container.querySelector('[data-room-reply-expanded]')).toBeNull()
    })
    view.unmount()

    // 4. Left Rail Orca-aligned 3-signal language: amber blocked-task dot, ZERO `默认接话` pill, ZERO `N 名成员` count.
    const wbSnap = {
      status: 'ready' as const,
      bots: sixBots.slice(0, 2),
      groups: [{ ...grpR2, members: grpR2.members.slice(0, 2), blockedTaskCount: 2 }],
      fetchedAt: 5000,
    }
    const chatsSnap = { status: 'ready' as const, chats: settledChats.slice(0, 2), fetchedAt: 5000 }
    const featuresSnap = {
      status: 'ready' as const,
      features: { chatToolsEnabled: true, roles: false, workflow: false, d100Enabled: true },
    }
    const mon = render(
      <MainMonitor
        useChats={sel => sel(chatsSnap)}
        sourceFor={() => detailWithBlocks}
        features={{
          getSnapshot: () => featuresSnap,
          subscribe: () => () => {},
        }}
        workbenchState={{
          getSnapshot: () => wbSnap,
          subscribe: () => () => {},
          refresh: async () => {},
        }}
        groupRoomSourceFor={() => roomSource}
        t={t}
      />,
    )
    expect(mon.container.querySelector('[data-group-blocked-signal]')).not.toBeNull()
    expect(mon.container.querySelector('[data-group-row="grp-r2"]')?.textContent).not.toContain('名成员')
    const railHostBadges = [...mon.container.querySelectorAll('[data-group-member-row] [data-tag="info"]')]
      .filter(el => el.textContent === zh.workbenchGroupHostBadge)
    expect(railHostBadges).toHaveLength(0)
    mon.unmount()
  })
})
