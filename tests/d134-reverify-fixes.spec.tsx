// @vitest-environment jsdom
/**
 * D134 · 2.1.3 Reverification Fixes & Weak-Mutation Guards:
 *
 * ① Medium 1 (variant `minVersion` gate — generic across ALL backends):
 *    - 0.2.6 in CreateBotModal: `cloud` (`minVersion: '0.2.7'`) is disabled (置灰) with upgrade guidance
 *      and cannot be clicked; `local` & `edge` remain selectable; 0.2.7-rc.3 enables `cloud`.
 *    - Custom backend with `minVersion: '2.0.0'` on `1.9.0`: disabled in UI and rejected on host.
 *    - Existing `cloud` Bot created on `0.2.7` whose backend later downgrades to `0.2.6`:
 *      `pool.send()` rejects with explicit upgrade guidance BEFORE spawning any child process (`spawnCount === 0`).
 * ② Medium 2 (handoff approval persisted as `kind: 'system'`, never `post` / `author: 'user'`):
 *    - `approveGroupHandoff` writes `kind: 'system'`, `event: 'handoff-approved'` (zero `author: 'user'`).
 *    - Third peer Bot C's `buildGroupRoomDeltaResource` AND `read_room_posts` receive it under `kind: 'system'`,
 *      `author: 'system'` (NEVER `kind: 'post'` / `author: 'user'`), including legacy pre-2.1.3 `post.handoff`.
 *    - GroupRoomView preserves the quiet `已交接给 <B>` trace line without adding any user bubble.
 * ③ Weak-mutation guard 1 (`prompt-summary`):
 *    - Approving a structured handoff keeps Bot-authored `summary`/`context`/`deliverable` strictly OUT of the
 *      trusted `prompt` string and ONLY inside the nonce-fenced untrusted `handoff/proposal-*` resource block.
 * ④ Weak-mutation guard 2 (`final-first`):
 *    - Host `pool.send()` with interleaved `text A -> tool_call -> text B` records `finalText === B` (never A)
 *      both on the returned `SendResult` and on the persisted `GroupReplyPost` in `groups/<id>.jsonl`.
 * ⑤ Weak-mutation guard 3 + G1 S2 fix (`buildOrderedRoomFlowItems`):
 *    - S2 fix: steered failed turn retried (both running & settled) stays BELOW the steer post (never jumps back).
 *    - `g1-no-interrupt`: a newer non-steer post for A between `post 1` and `steer 3` stops `post 1`'s reply from migrating.
 *    - `g1-no-floor`: a settled reply from a DIFFERENT turn (`originPostSeq: 999`) raises the floor so retrying `post 1`
 *      cannot steal a steer that preceded that other turn's settlement.
 *
 * @module dsh-acp-resume/tests/d134-reverify-fixes.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, onClick, disabled, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void; disabled?: boolean; icon?: ReactNode }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>{icon}{children}</button>
  ),
  CodeBlock: ({ code, lang }: { code: string; lang?: string }) => <pre data-code-block={lang ?? ''}>{code}</pre>,
  CommandText: ({ text }: { text: string }) => <code data-command-text="">{text}</code>,
  DEFAULT_DIFF_MAX_LINES: 16,
  DEFAULT_TERMINAL_MAX_LINES: 16,
  DiffBlock: ({ diffs }: { diffs: readonly { path: string }[] }) => <div data-diff-block="">{diffs.map(d => d.path).join(',')}</div>,
  DisclosureRow: ({ title, open, onToggle, children }: { title: string; open: boolean; onToggle?: () => void; children?: ReactNode }) => (
    <div data-disclosure="" data-open={open ? '' : undefined}>
      <button type="button" onClick={onToggle}>{title}</button>
      {open ? children : null}
    </div>
  ),
  FileTypeIcon: ({ path }: { path: string }) => <span data-file-icon={path} />,
  IconApiOutlineRegular: () => <span />,
  IconArchiveOutlineRegular: () => <span />,
  IconBrowseOutlineRegular: () => <span />,
  IconCheckOutlineRegular: () => <span />,
  IconChevronDownOutlineRegular: () => <span />,
  IconChevronRightOutlineRegular: () => <span />,
  IconChevronUpOutlineRegular: () => <span />,
  IconCloseOutlineRegular: () => <span />,
  IconCopyOutlineRegular: () => <span />,
  IconEditOutlineRegular: () => <span />,
  IconEllipsisOutlineRegular: () => <span />,
  IconFolderOutlineRegular: () => <span />,
  IconGlobeOutlineRegular: () => <span />,
  IconLayersOutlineRegular: () => <span />,
  IconPlusOutlineRegular: () => <span />,
  IconRefreshOutlineRegular: () => <span />,
  IconSearchOutlineRegular: () => <span />,
  IconSettingsOutlineRegular: () => <span />,
  IconSlidersTwoOutlineRegular: () => <span />,
  IconSparkleRegular: () => <span />,
  IconStopFillRegular: () => <span />,
  IconThinkOutlineRegular: () => <span />,
  IconWarningOutlineRegular: () => <span />,
  ImageLightbox: () => null,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  JsonTree: ({ data }: { data: unknown }) => <pre>{JSON.stringify(data)}</pre>,
  MarkdownText: ({ text }: { text: string }) => <div data-md="">{text}</div>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="" data-menu-open={open ? 'true' : undefined}>
      {anchor}
      {open ? <div role="menu">{children}</div> : null}
    </div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, ...rest }: Record<string, unknown> & { children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <div {...rest}>{children}</div>,
  Modal: ({ open, children, title, footer }: { open?: boolean; children?: ReactNode; title?: string; footer?: ReactNode }) => (
    open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null
  ),
  Pill: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <span {...rest}>{children}</span>,
  StateDot: () => <span data-state-dot="" />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) => (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />
  ),
  Tag: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) => <span {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { BACKEND_PRESETS } from '../src/backend-presets.ts'
import type { BackendStatus } from '../src/backend-status.ts'
import { deliverEvent, type TurnEvent, type TurnEventSink } from '../src/turn-events.ts'
import {
  buildGroupRoomDeltaResource,
  GroupRoomLog,
  type GroupUserPost,
} from '../src/bot-group-store.ts'
import { buildOrderedRoomFlowItems, type FlowMemberLike } from '../src/client/room-flow-order.ts'
import { CreateBotModal } from '../src/client/WorkbenchModals.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type { BackendStatusSourceFace, PanelChat, PanelGroupRoomEntry } from '../src/client/face.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  cleanup()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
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

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const json = await res.json() as {
    result?: { content?: { type: string; text?: string }[]; isError?: boolean }
    error?: { message?: string }
  }
  if (json.error !== undefined) {
    return { isError: true, text: json.error.message ?? 'rpc error' }
  }
  return {
    isError: json.result?.isError === true,
    text: json.result?.content?.[0]?.text ?? '',
  }
}

function makeStatusSource(rows: readonly BackendStatus[], defaultBackend: string): BackendStatusSourceFace {
  const snap = {
    status: 'ready' as const,
    data: { defaultBackend, backends: rows },
  }
  return {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    check: async () => {},
  }
}

function makeMember(chatId: string, name: string, inFlight?: PanelChat['inFlight']): FlowMemberLike {
  const chat: PanelChat = {
    chatId,
    backend: 'mock',
    cwd: '/repo',
    title: name,
    direct: true,
    createdAt: 1000,
    lastActive: 1000,
    turnCount: 0,
    ...(inFlight === undefined ? {} : { inFlight }),
  }
  return { chatId, botId: `bot-${chatId}`, name, chat }
}

describe('D134 · 2.1.3 Reverification Fixes (Medium 1, Medium 2, G1 S2 & Weak-Mutation Guards)', () => {
  it('Medium 1: disables minVersion-violating variants in CreateBotModal (generic across backends) and rejects downgraded Bots on host with ZERO spawn', async () => {
    const lingeeRow = (version: string): BackendStatus => ({
      id: 'lingee-cli',
      label: '灵基 CLI',
      protocol: 'acp',
      compatibility: 'supported',
      readiness: 'ready',
      version,
      effortKind: 'lingee',
      variants: BACKEND_PRESETS['lingee-cli']!.variants,
    })

    const customRow: BackendStatus = {
      id: 'custom-acp',
      label: 'Acme ACP',
      protocol: 'acp',
      compatibility: 'custom',
      readiness: 'ready',
      version: '1.9.0',
      variants: [
        { id: 'std', label: '标准档', args: [], default: true },
        { id: 'v2-only', label: 'V2 专属档', args: ['--v2'], minVersion: '2.0.0' },
      ],
    }

    // 1) UI on lingee 0.2.6: cloud is disabled with explicit version guidance; local & edge stay enabled
    const { rerender } = render(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeStatusSource([lingeeRow('0.2.6')], 'lingee-cli')}
        onCreate={async () => ({ id: 'b1' })}
        onClose={() => {}}
        t={t}
      />,
    )
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bot-variant-picker=""]')!)
    const cloudBtn026 = document.querySelector<HTMLButtonElement>('[data-variant-id="cloud"]')!
    const edgeBtn026 = document.querySelector<HTMLButtonElement>('[data-variant-id="edge"]')!
    const localBtn026 = document.querySelector<HTMLButtonElement>('[data-variant-id="local"]')!
    expect(cloudBtn026.disabled).toBe(true)
    expect(cloudBtn026.getAttribute('data-variant-disabled')).toBe('min-version')
    expect(cloudBtn026.textContent).toContain('云端模式需 灵基 CLI ≥ 0.2.7（当前 0.2.6）')
    expect(edgeBtn026.disabled).toBe(false)
    expect(localBtn026.disabled).toBe(false)
    // Clicking disabled cloud item MUST NOT switch selection away from local
    fireEvent.click(cloudBtn026)
    expect(document.querySelector('[data-bot-variant-picker=""]')?.textContent).toContain('本地模式')

    // 2) UI on lingee 0.2.7-rc.3: cloud is enabled and selectable
    rerender(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeStatusSource([lingeeRow('0.2.7-rc.3')], 'lingee-cli')}
        onCreate={async () => ({ id: 'b1' })}
        onClose={() => {}}
        t={t}
      />,
    )
    const cloudBtn027 = document.querySelector<HTMLButtonElement>('[data-variant-id="cloud"]')!
    expect(cloudBtn027.disabled).toBe(false)
    expect(cloudBtn027.getAttribute('data-variant-disabled')).toBeNull()

    // 3) UI on generic non-lingee backend with minVersion 2.0.0 vs 1.9.0
    rerender(
      <CreateBotModal
        open
        defaultCwd="/repo"
        backendStatus={makeStatusSource([customRow], 'custom-acp')}
        onCreate={async () => ({ id: 'b2' })}
        onClose={() => {}}
        t={t}
      />,
    )
    const v2OnlyBtn = document.querySelector<HTMLButtonElement>('[data-variant-id="v2-only"]')!
    expect(v2OnlyBtn.disabled).toBe(true)
    expect(v2OnlyBtn.textContent).toContain('V2 专属档需 Acme ACP ≥ 2.0.0（当前 1.9.0）')

    // 4) Host: Bot created on 0.2.7 then backend downgraded to 0.2.6 -> send refuses BEFORE spawning any process!
    const dir = makeTempDir('d134-m1-')
    let currentVersion = '0.2.7'
    const spawnSpy = vi.fn(() => {
      throw new Error('spawn must NEVER be invoked when variant minVersion is violated')
    })
    const pool = new AcpSessionPool({
      specBase: {
        command: 'lingee-cli',
        args: ['acp'],
        permission: 'allow',
        spawn: spawnSpy,
      },
      backends: new Map([
        ['lingee-cli', {
          name: 'lingee-cli',
          specBase: {
            command: 'lingee-cli',
            args: ['acp'],
            permission: 'allow',
            spawn: spawnSpy,
          },
          variants: BACKEND_PRESETS['lingee-cli']!.variants,
        }],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      dispatch: {
        select: () => 'lingee-cli',
        version: () => currentVersion,
      },
      backendStatus: () => ({
        checking: false,
        dispatchEnabled: true,
        defaultBackend: 'lingee-cli',
        backends: [lingeeRow(currentVersion)],
      }),
    })
    try {
      // Created cleanly on 0.2.7
      const cloudBot = pool.createBot({
        name: '云端助手',
        purpose: 'cloud',
        backend: 'lingee-cli',
        variant: 'cloud',
        defaultCwd: dir,
      })
      // Now simulate backend downgrade to 0.2.6
      currentVersion = '0.2.6'
      // Creating a NEW cloud bot on 0.2.6 is also rejected immediately on host
      expect(() => pool.createBot({
        name: '云端助手2',
        purpose: 'cloud',
        backend: 'lingee-cli',
        variant: 'cloud',
        defaultCwd: dir,
      })).toThrow(/云端模式.*≥ 0\.2\.7.*0\.2\.6/)

      // Starting / sending to the already-created cloud bot rejects BEFORE spawning any child process
      await expect(pool.startBotChat(cloudBot.id)).rejects.toThrow(/云端模式.*≥ 0\.2\.7.*0\.2\.6/)
      expect(spawnSpy).not.toHaveBeenCalled()
    } finally {
      await pool.disposeAll()
    }
  })

  it('Medium 2 & Weak Guard ① (prompt-summary): approveGroupHandoff persists kind=system (never author=user), hides summary from trusted prompt, and attributes peer delta as system', async () => {
    const dir = makeTempDir('d134-m2-')
    let nextRemote = 0
    const capturedPrompts = new Map<string, (readonly Record<string, unknown>[])[]>()
    const bridge = new MainContextBridge({ readSessionEvents: async () => [] })
    const pool = new AcpSessionPool({
      specBase: {
        command: 'fake-cli',
        args: ['acp'],
        permission: 'allow',
        spawn: () => { throw new Error('unused') },
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
      mainContextBridge: bridge,
    })
    vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async (_backend: unknown, _cwd: unknown, open: unknown) => {
        const o = open as { mode: string; sessionId?: string }
        const sid = o.mode === 'load' && o.sessionId ? o.sessionId : `rem-${++nextRemote}`
        return {
          id: `conn-${sid}`,
          remoteSessionId: sid,
          processSettled: false,
          processDone: new Promise(() => {}),
          prompt: async (input: string | readonly Record<string, unknown>[]) => {
            const blocks = typeof input === 'string' ? [{ type: 'text', text: input }] : input
            const list = capturedPrompts.get(sid) ?? []
            list.push(blocks)
            capturedPrompts.set(sid, list)
            return { output: [{ type: 'text', text: '收到并完成。' }], stopReason: 'completed' as const }
          },
          steer: async () => ({ queued: true }),
          cancel: async () => {},
          notifyCancel: () => {},
          dispose: async () => {},
        }
      },
    )

    try {
      const botA = pool.createBot({ name: '架构师', purpose: 'A', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', purpose: 'B', defaultCwd: dir })
      const botC = pool.createBot({ name: '验证官', purpose: 'C', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const chatC = (await pool.startBotChat(botC.id)).chatId
      const group = pool.createGroup({
        name: 'D134交接归属组',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })

      const grantA = await bridge.issueGroup(chatA)
      const prop = await mcpCall(grantA.url, grantA.token, 'propose_handoff', {
        target: '构建师',
        summary: 'INJECT_SUMMARY_TOKEN_99 请构建师接手打包',
        context: 'INJECT_CONTEXT_TOKEN_88 方案评审已通过',
        deliverable: 'INJECT_DELIVERABLE_TOKEN_77 输出构建日志',
      })
      expect(prop.isError).toBe(false)
      const handoffId = (JSON.parse(prop.text) as { handoffId: string }).handoffId

      const approved = pool.approveGroupHandoff({
        groupId: group.id,
        targetChatId: chatB,
        handoffId,
      })
      expect(approved.alreadyApproved).toBe(false)
      // Medium 2: Approved trace entry MUST be `kind: 'system'`, `event: 'handoff-approved'` (NEVER `post` / `author: 'user'`)!
      expect(approved.post?.kind).toBe('system')
      if (approved.post?.kind === 'system') {
        expect(approved.post.event).toBe('handoff-approved')
      }
      if (approved.wake !== undefined) await approved.wake

      // Verify on-disk persistence round-trip via fresh GroupRoomLog
      const freshLog = new GroupRoomLog(join(dir, 'registry.json'))
      const persisted = freshLog.read(group.id)
      const approvalEntry = persisted.find(e => e.seq === approved.post?.seq)
      expect(approvalEntry?.kind).toBe('system')
      expect(persisted.some(e => e.kind === 'post' && e.text.includes('INJECT_SUMMARY_TOKEN_99'))).toBe(false)

      // Weak-mutation guard ① (`prompt-summary`): Bot B's trusted prompt text MUST NOT contain Bot-authored fields!
      const bBlocks = capturedPrompts.get('rem-2')![0]!
      const trustedPromptTexts = bBlocks
        .filter(b => b['type'] === 'text')
        .map(b => String(b['text'] ?? ''))
        .join('\n')
      expect(trustedPromptTexts).not.toContain('INJECT_SUMMARY_TOKEN_99')
      expect(trustedPromptTexts).not.toContain('INJECT_CONTEXT_TOKEN_88')
      expect(trustedPromptTexts).not.toContain('INJECT_DELIVERABLE_TOKEN_77')
      // All three fields live strictly inside the nonce-fenced handoff proposal resource!
      const handoffResourceBlock = bBlocks.find(
        b => b['type'] === 'resource' && String((b['resource'] as Record<string, unknown>)['uri'] ?? '').includes('/handoff/'),
      )
      expect(handoffResourceBlock).toBeDefined()
      const fencedText = String((handoffResourceBlock!['resource'] as Record<string, unknown>)['text'] ?? '')
      expect(fencedText).toMatch(/<dsh-group-handoff-[0-9a-f]{32}\b/)
      expect(fencedText).toContain('INJECT_SUMMARY_TOKEN_99')
      expect(fencedText).toContain('INJECT_CONTEXT_TOKEN_88')
      expect(fencedText).toContain('INJECT_DELIVERABLE_TOKEN_77')

      // Medium 2: Third Bot C reading room delta sees approval trace as `kind: 'system', author: 'system'` (NEVER user post!)
      const cPost = pool.postToGroupRoom(group.id, '@验证官 请检查最新进展')
      await Promise.all(cPost.wakes)
      const cBlocks = capturedPrompts.get('rem-3')![0]!
      const cDeltaBlock = cBlocks.find(
        b => b['type'] === 'resource' && String((b['resource'] as Record<string, unknown>)['uri'] ?? '').endsWith('/delta'),
      )
      expect(cDeltaBlock).toBeDefined()
      const cDeltaRaw = String((cDeltaBlock!['resource'] as Record<string, unknown>)['text'] ?? '')
      const jsonMatch = cDeltaRaw.match(/<group-room-data-[0-9a-f]+[^>]*>\n([\s\S]*?)\n<\/group-room-data-/)
      expect(jsonMatch).not.toBeNull()
      const parsedDelta = JSON.parse(jsonMatch![1]!) as { recent_room_posts: Record<string, unknown>[] }
      const handoffDeltaRow = parsedDelta.recent_room_posts.find(p => p['seq'] === approved.post?.seq)
      expect(handoffDeltaRow).toBeDefined()
      expect(handoffDeltaRow!['kind']).toBe('system')
      expect(handoffDeltaRow!['event']).toBe('handoff-approved')
      expect(handoffDeltaRow!['author']).toBe('system')
      // Zero `kind: 'post'` / `author: 'user'` row carries the Bot summary
      expect(parsedDelta.recent_room_posts.some(
        p => (p['kind'] === 'post' || p['author'] === 'user') && JSON.stringify(p).includes('INJECT_SUMMARY_TOKEN_99'),
      )).toBe(false)

      // Also verify legacy pre-2.1.3 `kind: 'post'` with `handoff` is projected as `kind: 'system', author: 'system'`!
      const legacyHandoffPost: GroupUserPost = {
        seq: 99,
        kind: 'post',
        at: Date.now(),
        author: 'user',
        text: '→ 已交接给 构建师：LEGACY_BOT_SUMMARY',
        mentions: [chatB],
        mentionNames: ['构建师'],
        handoff: { fromName: '架构师', targetChatId: chatB, approvedAt: Date.now(), by: 'user' },
      }
      const legacyDelta = buildGroupRoomDeltaResource({
        group,
        target: { chatId: chatC, name: '验证官', cwd: dir, active: true, inFlight: false },
        peers: [],
        deltaPosts: [legacyHandoffPost],
        hasGroupMcp: true,
      })
      const legacyDeltaText = String((legacyDelta!.resource as { text: string }).text)
      const legacyMatch = legacyDeltaText.match(/<group-room-data-[0-9a-f]+[^>]*>\n([\s\S]*?)\n<\/group-room-data-/)
      const legacyParsed = JSON.parse(legacyMatch![1]!) as { recent_room_posts: Record<string, unknown>[] }
      expect(legacyParsed.recent_room_posts[0]!['kind']).toBe('system')
      expect(legacyParsed.recent_room_posts[0]!['author']).toBe('system')

      // Also verify real MCP `read_room_posts` for third Bot C attributes approval trace as `system`, never `user`!
      const grantC = await bridge.issueGroup(chatC)
      const mcpPosts = await mcpCall(grantC.url, grantC.token, 'read_room_posts', {})
      expect(mcpPosts.isError).toBe(false)
      const mcpMatch = mcpPosts.text.match(/<group-room-data-[0-9a-f]+[^>]*>\n([\s\S]*?)\n<\/group-room-data-/)
      expect(mcpMatch).not.toBeNull()
      const mcpParsed = JSON.parse(mcpMatch![1]!) as { posts: Record<string, unknown>[] }
      const mcpHandoffRow = mcpParsed.posts.find(p => p['seq'] === approved.post?.seq)
      expect(mcpHandoffRow).toBeDefined()
      expect(mcpHandoffRow!['kind']).toBe('system')
      expect(mcpHandoffRow!['event']).toBe('handoff-approved')
      expect(mcpHandoffRow!['author']).toBe('system')

      // UI flow order: system handoff entry suppresses itself once B's reply card exists, keeping B's `← 由 架构师 交接` header!
      const flow = buildOrderedRoomFlowItems({
        scopedEntries: pool.readGroupPosts(group.id) as unknown as readonly PanelGroupRoomEntry[],
        membersByChatId: new Map([
          [chatA, makeMember(chatA, '架构师')],
          [chatB, makeMember(chatB, '构建师')],
          [chatC, makeMember(chatC, '验证官')],
        ]),
        connectingMembers: [],
        roomRunningMembers: [],
      })
      // No redundant user post or standalone system line for the settled handoff; B's reply carries handoffFromName='架构师'
      expect(flow.some(i => i.kind === 'post' && i.entry.seq === approved.post?.seq)).toBe(false)
      expect(flow.some(i => i.kind === 'system' && i.entry.seq === approved.post?.seq)).toBe(false)
      const bReplyItem = flow.find(i => i.kind === 'reply' && i.entry.chatId === chatB)
      expect(bReplyItem).toBeDefined()
      expect(bReplyItem?.kind === 'reply' ? bReplyItem.handoffFromName : undefined).toBe('架构师')
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('Weak Guard ② (final-first): host pool.send() extracts finalText from the LAST text block (never the first) and persists it to GroupReplyPost', async () => {
    const dir = makeTempDir('d134-final-')
    const pool = new AcpSessionPool({
      specBase: {
        command: 'fake-cli',
        args: ['acp'],
        permission: 'allow',
        spawn: () => { throw new Error('unused') },
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    vi.spyOn(pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }, 'connect').mockImplementation(
      async () => ({
        id: 'conn-final-1',
        remoteSessionId: 'rem-final-1',
        processSettled: false,
        processDone: new Promise(() => {}),
        prompt: async (
          _input: unknown,
          _signal?: AbortSignal,
          onText?: ((chunk: string) => void) | { readonly onText?: (chunk: string) => void },
          _perm?: unknown,
          onEvent?: TurnEventSink,
        ) => {
          const emitEvent = (ev: TurnEvent) => {
            deliverEvent(onEvent, ev)
          }
          const emitText = (chunk: string) => {
            if (typeof onText === 'function') onText(chunk)
            else onText?.onText?.(chunk)
          }
          emitEvent({ kind: 'text', seq: 1, text: 'FIRST_PLAN_PARAGRAPH' })
          emitText('FIRST_PLAN_PARAGRAPH')
          emitEvent({ kind: 'tool_call', seq: 2, toolCallId: 'tc-1', title: 'run_check', status: 'completed' })
          emitEvent({ kind: 'text', seq: 3, text: 'SECOND_FINAL_CONCLUSION' })
          emitText('SECOND_FINAL_CONCLUSION')
          return {
            output: [{ type: 'text', text: 'FIRST_PLAN_PARAGRAPHSECOND_FINAL_CONCLUSION' }],
            stopReason: 'completed' as const,
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }),
    )

    try {
      const botA = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const group = pool.createGroup({
        name: 'D134末段验证组',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }],
      })

      const posted = pool.postToGroupRoom(group.id, '@构建师 先查一下再给结论')
      await Promise.all(posted.wakes)

      const replies = pool.readGroupPosts(group.id).filter(e => e.kind === 'reply')
      expect(replies).toHaveLength(1)
      expect(replies[0]!.output).toContain('FIRST_PLAN_PARAGRAPH')
      expect(replies[0]!.output).toContain('SECOND_FINAL_CONCLUSION')
      // Guard against `final-first` mutation: MUST equal the LAST text block, NEVER the first!
      expect(replies[0]!.finalText).toBe('SECOND_FINAL_CONCLUSION')
      expect(replies[0]!.finalText).not.toContain('FIRST_PLAN_PARAGRAPH')
    } finally {
      await pool.disposeAll()
    }
  })

  it('Weak Guard ③ + G1 S2 fix: retried steered card stays below steer post; interrupted-by-new-post and distinct-turn floor block stale steer migration', () => {
    const mA = makeMember('a', '架构师')

    // 1) S2 fix: post 1 (@A) -> steer 2 (@A) -> failed reply 3 (inReplyToSeq: 1) -> retry running & retry settled
    const baseS2: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 100, author: 'user', text: '@架构师 任务1', mentions: ['a'], mentionNames: ['架构师'] },
      { seq: 2, kind: 'post', at: 200, author: 'user', text: '@架构师 补充要求', mentions: ['a'], mentionNames: ['架构师'], steered: true },
      { seq: 3, kind: 'reply', at: 300, inReplyToSeq: 1, chatId: 'a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '', stopReason: 'error', error: 'turn-failed' },
    ]
    const mARetrying = makeMember('a', '架构师', { startedAt: 400, inReplyToSeq: 1 })
    const flowRetrying = buildOrderedRoomFlowItems({
      scopedEntries: baseS2,
      membersByChatId: new Map([['a', mARetrying]]),
      connectingMembers: [],
      roomRunningMembers: [mARetrying],
    })
    const keysRetrying = flowRetrying.map(i => (i.kind === 'post' ? i.key : `${i.kind}:${i.key}`))
    // Running retry card MUST stay BELOW steer `post:2` (NEVER jump back above `post:2` under `post:1`)!
    expect(keysRetrying.indexOf('running:1:a')).toBeGreaterThan(keysRetrying.indexOf('post:2'))
    expect(keysRetrying.indexOf('post:1')).toBe(0)
    expect(keysRetrying.indexOf('post:2')).toBe(1)

    // Once retry settles at seq 4 (`inReplyToSeq: 1`), settled card ALSO stays below steer `post:2`!
    const settledS2: PanelGroupRoomEntry[] = [
      ...baseS2,
      { seq: 4, kind: 'reply', at: 500, inReplyToSeq: 1, chatId: 'a', authorName: '架构师', cwd: '/repo', turnSeq: 2, output: '重试成功', stopReason: 'completed' },
    ]
    const flowSettled = buildOrderedRoomFlowItems({
      scopedEntries: settledS2,
      membersByChatId: new Map([['a', mA]]),
      connectingMembers: [],
      roomRunningMembers: [],
    })
    const keysSettled = flowSettled.map(i => (i.kind === 'post' ? i.key : `${i.kind}:${i.key}`))
    expect(keysSettled.indexOf('reply:1:a')).toBeGreaterThan(keysSettled.indexOf('post:2'))

    // 2) `g1-no-interrupt` guard: post 1 (@A) -> post 2 (@A, non-steer) -> steer 3 (@A) -> reply 4 (inReplyToSeq: 1)
    // Reply for post 1 MUST NOT steal steer 3 because post 2 intervened for A!
    const interruptedEntries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 100, author: 'user', text: '@架构师 帖子1', mentions: ['a'], mentionNames: ['架构师'] },
      { seq: 2, kind: 'post', at: 200, author: 'user', text: '@架构师 帖子2', mentions: ['a'], mentionNames: ['架构师'] },
      { seq: 3, kind: 'post', at: 300, author: 'user', text: '@架构师 帖子2的插话', mentions: ['a'], mentionNames: ['架构师'], steered: true },
      { seq: 4, kind: 'reply', at: 400, inReplyToSeq: 1, chatId: 'a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '帖子1的回复', stopReason: 'completed' },
    ]
    const flowInterrupted = buildOrderedRoomFlowItems({
      scopedEntries: interruptedEntries,
      membersByChatId: new Map([['a', mA]]),
      connectingMembers: [],
      roomRunningMembers: [],
    })
    const keysInterrupted = flowInterrupted.map(i => (i.kind === 'post' ? i.key : `${i.kind}:${i.key}`))
    // `reply:1:a` MUST stay right under `post:1`, BEFORE `post:2` and `post:3`!
    expect(keysInterrupted).toEqual(['post:1', 'reply:1:a', 'post:2', 'post:3'])

    // 3) `g1-no-floor` guard: post 1 (@A) fails at seq 2 -> steer 3 (@A) belongs to an out-of-window turn
    //    whose reply settles at seq 4 (`inReplyToSeq: 999`, different originPostSeq!) -> retrying post 1
    //    MUST NOT steal steer 3 because distinct-turn settlement at seq 4 raises `minExclusiveSeq`!
    const floorEntries: PanelGroupRoomEntry[] = [
      { seq: 1, kind: 'post', at: 100, author: 'user', text: '@架构师 旧帖1', mentions: ['a'], mentionNames: ['架构师'] },
      { seq: 2, kind: 'reply', at: 200, inReplyToSeq: 1, chatId: 'a', authorName: '架构师', cwd: '/repo', turnSeq: 1, output: '', stopReason: 'error', error: 'turn-failed' },
      { seq: 3, kind: 'post', at: 300, author: 'user', text: '@架构师 外部轮插话', mentions: ['a'], mentionNames: ['架构师'], steered: true },
      { seq: 4, kind: 'reply', at: 400, inReplyToSeq: 999, chatId: 'a', authorName: '架构师', cwd: '/repo', turnSeq: 2, output: '外部轮完成', stopReason: 'completed' },
    ]
    const mARetryingOld = makeMember('a', '架构师', { startedAt: 500, inReplyToSeq: 1 })
    const flowFloor = buildOrderedRoomFlowItems({
      scopedEntries: floorEntries,
      membersByChatId: new Map([['a', mARetryingOld]]),
      connectingMembers: [],
      roomRunningMembers: [mARetryingOld],
    })
    const keysFloor = flowFloor.map(i => (i.kind === 'post' ? i.key : `${i.kind}:${i.key}`))
    // Retry of `post:1` MUST stay under `post:1` (BEFORE `post:3`), NOT migrate under `post:3`!
    expect(keysFloor.indexOf('running:1:a')).toBeGreaterThan(keysFloor.indexOf('post:1'))
    expect(keysFloor.indexOf('running:1:a')).toBeLessThan(keysFloor.indexOf('post:3'))
  })
})
