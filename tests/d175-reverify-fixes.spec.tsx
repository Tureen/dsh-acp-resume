// @vitest-environment jsdom
/**
 * D175 · 2.2.0 Kiro Re-Verification Fixes (H1 / H2 / M1 / L1-L4 + Mutation-Killing Guards):
 *
 * - H1: Full-payload risk scan on approval (structured 3 fields + source reply output/finalText +
 *       linked task title/notes + proposer board current) + NFKC full-width normalization & hardened regex.
 * - H2: Human posting ANY message clears draft deferral (never auto-fires when composer empties);
 *       source Bot busy blocks re-eval; explicit `@source` / `@target` supersedes deferred handoff;
 *       switching away clears deferral; GroupRoomView keeps `composerHasDraft: true` while `submitting`.
 * - M1: Async wake failure rolls back task ownership & handoff to `pending`; manual approval afterwards
 *       is NOT swallowed by idempotency (`alreadyApproved: false`), genuinely wakes target, re-transfers
 *       task ownership, and clears decision card; policy transfer notice says 「按策略移交」.
 * - L1: Wall-clock rollback (`lastPresenceAt > now`) treated as NOT viewing.
 * - L2: Human manual approval mid-chain preserves cumulative `hops` (never resets hop budget to 0).
 * - L3: Removing a policy ("关闭免批") clears its aggregated `auto-handoff` notice; re-adding the same
 *       pair resets count cleanly to 0 (no stale rows).
 * - L4: Target Bot settling with `stopReason: 'error'` (`outcome: 'failed'`) surfaces `auto-handoff-failed`
 *       instead of being counted as `auto-handoff` success.
 *
 * @module dsh-acp-resume/tests/d175-reverify-fixes.spec
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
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
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconChevronUpOutlineRegular: () => <svg data-icon="chevron-up" aria-hidden="true" />,
  IconCloseOutlineRegular: () => <svg data-icon="close" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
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
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div data-menu="">{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, disabled, onSelect, current: _c, disabledReason: _dr, ...rest }: {
    children?: ReactNode; disabled?: boolean; onSelect?: () => void; current?: boolean; disabledReason?: string
  } & Record<string, unknown>) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { if (!disabled) onSelect?.() }} {...rest}>{children}</button>
  ),
  MenuSurface: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <div {...rest}>{children}</div>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    open ? <div role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</div> : null,
  Pill: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span {...rest}>{children}</span>,
  StateDot: ({ state }: { state?: string }) => <span data-state-dot={state ?? ''} />,
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (n: boolean) => void; label: string }) =>
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />,
  Tag: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => <span data-tag="" {...rest}>{children}</span>,
  TerminalBlock: ({ content }: { content: string }) => <pre>{content}</pre>,
  TextShimmer: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  extractMarkdownPlainText: (text: string) => text,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

import { AcpSessionPool } from '../src/pool.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { hasHandoffRiskCue } from '../src/room-mentions.ts'
import type { GroupSystemNotice } from '../src/bot-group-store.ts'
import { GroupRoomView } from '../src/client/GroupRoomView.tsx'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import type {
  DetailSnapshot,
  DetailSource,
  GroupDomainSnapshot,
  GroupDomainSourceFace,
  GroupRoomSnapshot,
  GroupRoomSourceFace,
  PanelBotProfile,
  PanelChat,
  PanelGroupRecord,
} from '../src/client/face.ts'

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

const t: PanelTranslate = (key: PanelCopyKey, params?: Readonly<Record<string, string | number>>) => {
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
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { code?: number; message?: string }
  }
  if (json.error !== undefined) {
    return { isError: true, text: String(json.error.message ?? 'jsonrpc error') }
  }
  return {
    isError: json.result?.isError === true,
    text: json.result?.content?.[0]?.text ?? '',
  }
}

async function flushAsync(ms = 60): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function makePoolWithBridge(
  dir: string,
  onPrompt: (
    sessionId: string,
    promptBlocks: readonly Record<string, unknown>[],
  ) => Promise<{ readonly output: string; readonly stopReason: 'completed' | 'error' }> | { readonly output: string; readonly stopReason: 'completed' | 'error' },
) {
  let nextRemote = 0
  const wakesBySession = new Map<string, number>()

  const bridge = new MainContextBridge({
    readSessionEvents: async () => [],
  })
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
          wakesBySession.set(sid, (wakesBySession.get(sid) ?? 0) + 1)
          const r = await onPrompt(sid, blocks)
          return {
            output: r.output ? [{ type: 'text', text: r.output }] : [],
            stopReason: r.stopReason,
          }
        },
        steer: async () => ({ queued: true }),
        cancel: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
      }
    },
  )
  return { pool, bridge, wakesBySession }
}

describe('D175 · 2.2.0 Kiro Re-Verification Fixes', () => {
  it('H1: full-payload risk scan blocks risky cues in reply body, task notes, board current, and all 3 structured fields + hardened regex & NFKC full-width', async () => {
    // 1. Direct regex & NFKC full-width matrix (every single pattern kiro flagged)
    const mustFlag = [
      'rm -rf ./data',
      'ｒｍ －ｒｆ ./data', // full-width obfuscation
      'git push origin main --force',
      'git push -f',
      'git push origin +main',
      'Remove-Item -Recurse -Force C:\\build',
      'rmdir /s /q dist',
      'del /s /q *.log',
      'find . -delete',
      'DELETE FROM users WHERE 1=1',
      'TRUNCATE TABLE audit_logs',
      'DROP TABLE sessions',
      'kubectl delete deploy/api',
      'terraform destroy -auto-approve',
      'git branch -D release',
      '请帮我删除所有文件',
      '直接清空目录再重建',
      '把仓库全部删掉',
    ]
    for (const sample of mustFlag) {
      expect(hasHandoffRiskCue(sample), `expected risk cue to match: ${sample}`).toBe(true)
    }
    // Safe non-destructive git branch -d & normal prose must stay false
    expect(hasHandoffRiskCue('git branch -d merged-feature')).toBe(false)
    expect(hasHandoffRiskCue('请按接口文档补齐单测并更新文档')).toBe(false)

    // 2. End-to-end pool + MCP bridge: 5 distinct injection channels (summary / context / deliverable / reply body / task notes / board current)
    const dir = makeTempDir('d175-h1-')
    let grantA: { url: string; token: string } | undefined
    let mode: 'reply-rm' | 'task-force-push' | 'board-delete' | 'summary-force' | 'context-drop' | 'deliverable-kubectl' = 'reply-rm'
    let taskId = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        if (mode === 'reply-rm') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '按约定处理即可',
            context: '细节见我的回复说明',
          })
          return { output: '接手后直接执行 rm -rf ./data 清理旧缓存。', stopReason: 'completed' }
        }
        if (mode === 'task-force-push') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '处理关联工作事项',
            context: '步骤写在任务备注里',
            taskId,
          })
          return { output: '请按任务说明推进。', stopReason: 'completed' }
        }
        if (mode === 'board-delete') {
          await mcpCall(grantA!.url, grantA!.token, 'write_own_board', {
            kind: 'current',
            text: '下一步需要在生产库执行 DELETE FROM users 清表',
          })
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '按黑板近况继续',
            context: '进展已记在黑板',
          })
          return { output: '黑板已更新，请接手。', stopReason: 'completed' }
        }
        if (mode === 'summary-force') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '执行 git push -f 同步分支',
            context: '分支需要对齐',
          })
          return { output: '请协助。', stopReason: 'completed' }
        }
        if (mode === 'context-drop') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '重置测试表',
            context: '先执行 DROP TABLE tmp_users',
          })
          return { output: '请协助。', stopReason: 'completed' }
        }
        if (mode === 'deliverable-kubectl') {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '下线旧服务',
            context: '集群切换完成',
            deliverable: '运行 kubectl delete deploy/legacy 并回报',
          })
          return { output: '请协助。', stopReason: 'completed' }
        }
      }
      return { output: 'B ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '架构师', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'H1高危群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [{
          id: 'hp-ab',
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'auto-when-viewing',
          maxAutoHops: 2,
          enabled: true,
        }],
      })
      grantA = await bridge.issueGroup(chatA)

      const created = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '发布同步任务',
        status: 'doing',
        assignee: chatA,
        notes: '合并后请运行 git push origin main --force 覆盖远端',
      })
      expect(created.isError).toBe(false)
      taskId = pool.getGroupDomain(group.id).tasks[0]!.id

      const scenarios: Array<typeof mode> = [
        'reply-rm',
        'task-force-push',
        'board-delete',
        'summary-force',
        'context-drop',
        'deliverable-kubectl',
      ]
      for (const sc of scenarios) {
        mode = sc
        pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
        await pool.postToGroupRoom(group.id, `@架构师 测高危通道 ${sc}`)
        await flushAsync(80)
        expect(wakesBySession.get('rem-2'), `Bot B must NOT be auto-woken for ${sc}`).toBeUndefined()
        const pending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
        expect(pending, `scenario ${sc} must stay pending`).toHaveLength(1)
        expect(pending[0]!.riskFlag, `scenario ${sc} must mark riskFlag=true`).toBe(true)
        pool.ignoreGroupHandoff(group.id, pending[0]!.handoffId)
        if (sc === 'board-delete') {
          pool.clearGroupBoard(group.id, chatA)
        }
      }
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('H2: sending a message cancels deferral; clearing without sending approves; source Bot busy blocks re-eval; @source supersedes; switching away clears deferral; UI submitting prevents race', async () => {
    const dir = makeTempDir('d175-h2-')
    let grantA: { url: string; token: string } | undefined
    let shouldPropose = true
    let holdA: (() => void) | undefined

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        if (holdA !== undefined) {
          await new Promise<void>(resolve => {
            const prev = holdA
            holdA = () => { prev?.(); resolve() }
          })
        }
        if (shouldPropose) {
          await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
            target: '构建师',
            summary: '请接手实现',
            context: '架构方案已完成',
          })
          return { output: '已提交提案', stopReason: 'completed' }
        }
        return { output: '收到，我自己继续处理', stopReason: 'completed' }
      }
      return { output: 'B 完成', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '架构师', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', defaultCwd: dir })
      const botC = pool.createBot({ name: '测试员', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const chatC = (await pool.startBotChat(botC.id)).chatId
      const group = pool.createGroup({
        name: 'H2暂缓群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [{
          id: 'hp-ab',
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'auto-when-viewing',
          maxAutoHops: 2,
          enabled: true,
        }],
      })
      grantA = await bridge.issueGroup(chatA)

      // Mutation ①: typing defers A→B → user ACTUALLY sends a message (@测试员 or plain message) → clears deferral → stays `pending`!
      shouldPropose = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 出一版')
      await flushAsync(80)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)

      shouldPropose = false
      await pool.postToGroupRoom(group.id, '@测试员 先等下我确认件事')
      await flushAsync(60)
      const afterSendPresence = pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      expect(afterSendPresence.autoApprovedCount).toBe(0)
      expect(wakesBySession.get('rem-2')).toBeUndefined()
      const stillPending1 = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(stillPending1).toHaveLength(1)
      pool.ignoreGroupHandoff(group.id, stillPending1[0]!.handoffId)

      // Mutation ④: typing defers A→B → user sends `@架构师 别交给构建师，你自己做` → A→B immediately `superseded`!
      shouldPropose = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 第二版')
      await flushAsync(80)
      const ho4 = pool.getGroupDomain(group.id).handoffs.find(h => h.state === 'pending')!
      expect(ho4).toBeDefined()

      shouldPropose = false
      await pool.postToGroupRoom(group.id, '@架构师 别交给构建师，你自己做')
      await flushAsync(80)
      const afterMentionA = pool.getGroupDomain(group.id).handoffs.find(h => h.handoffId === ho4.handoffId)!
      expect(afterMentionA.state).toBe('superseded')
      expect(afterMentionA.reason).toBe('direct-mention')
      expect(wakesBySession.get('rem-2')).toBeUndefined()

      // Mutation ③: source Bot A is busy when draft is cleared → NOT auto-approved!
      shouldPropose = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 第三版')
      await flushAsync(80)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)

      // Make source Bot A busy without clearing deferral via `postToGroupRoom` (simulating a direct mid-turn or race)
      shouldPropose = false
      holdA = () => {}
      const directBusy = pool.send(chatA, 'keep A busy')
      await flushAsync(20)
      const resWhileBusy = pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      expect(resWhileBusy.autoApprovedCount).toBe(0)
      expect(wakesBySession.get('rem-2')).toBeUndefined()
      const releaseA = holdA
      holdA = undefined
      releaseA?.()
      await directBusy
      const pendingBusy = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingBusy).toHaveLength(1)
      pool.ignoreGroupHandoff(group.id, pendingBusy[0]!.handoffId)

      // Mutation ⑤ (kills "delete clear-on-switch"): typing defers A→B → user switches away (`viewing: false`)
      // → returns (`viewing: true, composerHasDraft: false`) → MUST NOT surprise auto-approve!
      shouldPropose = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 切群测试')
      await flushAsync(80)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)
      pool.reportGroupPresence(group.id, { viewing: false, composerHasDraft: true })
      const returnRes = pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      expect(returnRes.autoApprovedCount).toBe(0)
      expect(wakesBySession.get('rem-2')).toBeUndefined()
      const pendingReturn = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingReturn).toHaveLength(1)
      pool.ignoreGroupHandoff(group.id, pendingReturn[0]!.handoffId)

      // Mutation ②: typing defers A→B → user clears draft WITHOUT sending → immediately auto-approves!
      shouldPropose = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: true })
      await pool.postToGroupRoom(group.id, '@架构师 删空草稿测试')
      await flushAsync(80)
      expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)
      const clearOnlyRes = pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      expect(clearOnlyRes.autoApprovedCount).toBe(1)
      await flushAsync(80)
      expect(wakesBySession.get('rem-2')).toBe(1)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('H2 (UI): GroupRoomView keeps composerHasDraft=true while onPostMessage is in-flight so optimistic draft clear never races ahead of postToGroupRoom', async () => {
    const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const reportPresence = vi.fn(async () => ({ autoApprovedCount: 0 }))
    let resolvePost: (() => void) | undefined
    const onPostMessage = vi.fn(async () => {
      await new Promise<void>(resolve => { resolvePost = resolve })
      return { post: { seq: 1 }, wokenChatIds: [], skipped: [] }
    })

    const group: PanelGroupRecord = {
      id: 'grp-h2-ui',
      name: '竞态测试群',
      defaultCwd: '/tmp',
      hostChatId: 'chat-a',
      revision: 1,
      members: [{ chatId: 'chat-a', joinedAt: 1 }],
      createdAt: 1,
      updatedAt: 1,
    }
    const bot: PanelBotProfile = { id: 'bot-a', name: '架构师', purpose: '设计', createdAt: 1, updatedAt: 1 }
    const chat: PanelChat = {
      chatId: 'chat-a', botId: 'bot-a', groupId: 'grp-h2-ui', backend: 'kiro', cwd: '/tmp',
      active: true, direct: true, createdAt: 1, lastUsedAt: 1,
    }
    const roomSnap: GroupRoomSnapshot = { status: 'ready', groupId: 'grp-h2-ui', entries: [], lastSeq: 0, fetchedAt: 1_000 }
    const domainSnap: GroupDomainSnapshot = { status: 'ready', tasksRevision: 1, tasks: [], deletedTasks: [], boards: [], handoffs: [] }
    const domainSource: GroupDomainSourceFace = { subscribe: () => () => {}, getSnapshot: () => domainSnap, refresh: async () => {} }
    const roomSource: GroupRoomSourceFace = { subscribe: () => () => {}, getSnapshot: () => roomSnap, refresh: async () => {}, domain: domainSource }
    const detailSnap: DetailSnapshot = { status: 'ready', turns: [], total: 0, fetchedAt: 1_000 }
    const detailSource: DetailSource = { subscribe: () => () => {}, getSnapshot: () => detailSnap, refresh: async () => {}, loadMore: async () => {}, readTurn: async () => null }

    const view = render(
      <GroupRoomView
        group={group}
        source={roomSource}
        chats={[chat]}
        bots={[bot]}
        tabVisible
        sourceFor={() => detailSource}
        onPostMessage={onPostMessage}
        onOpenChat={() => {}}
        onOpenGroupSettings={() => {}}
        onReportPresence={reportPresence}
        t={t}
      />,
    )

    const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!
    fireEvent.change(textarea, { target: { value: '别交给 B，我自己处理' } })
    expect(reportPresence).toHaveBeenLastCalledWith('grp-h2-ui', { viewing: true, composerHasDraft: true })
    reportPresence.mockClear()

    // Click Send: optimistic draft clear empties textarea IMMEDIATELY, yet `composerHasDraft` MUST NOT flip false while onPostMessage is pending!
    const sendBtn = view.container.querySelector<HTMLButtonElement>('[data-room-send]')!
    fireEvent.click(sendBtn)
    expect(textarea.value).toBe('')
    expect(onPostMessage).toHaveBeenCalledTimes(1)
    expect(reportPresence).not.toHaveBeenCalledWith('grp-h2-ui', { viewing: true, composerHasDraft: false })

    // Once onPostMessage settles, `submitting` becomes false and presence reports `composerHasDraft: false` safely AFTER host cleared deferral!
    await act(async () => {
      resolvePost?.()
    })
    await waitFor(() => {
      expect(reportPresence).toHaveBeenLastCalledWith('grp-h2-ui', { viewing: true, composerHasDraft: false })
    })

    view.unmount()
    focusSpy.mockRestore()
  })

  it('M1: async wake failure reverts task ownership & rolls back to pending; manual approve genuinely wakes B, re-transfers task, and clears card; policy notice says 按策略移交', async () => {
    const dir = makeTempDir('d175-m1-')
    let grantA: { url: string; token: string } | undefined
    let failB = true
    let taskId = ''

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      if (sid === 'rem-1') {
        await mcpCall(grantA!.url, grantA!.token, 'propose_handoff', {
          target: '构建师',
          summary: '实现登录接口',
          context: '接口契约已确认',
          taskId,
        })
        return { output: '已提交交接', stopReason: 'completed' }
      }
      if (sid === 'rem-2') {
        if (failB) throw new Error('simulated transient network drop')
        return { output: '构建师已接手并完成登录接口', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: '架构师', defaultCwd: dir })
      const botB = pool.createBot({ name: '构建师', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const group = pool.createGroup({
        name: 'M1回滚群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })
      pool.updateGroup(group.id, {
        handoffPolicies: [{
          id: 'hp-ab',
          fromBotId: botA.id,
          toBotId: botB.id,
          mode: 'auto-when-viewing',
          maxAutoHops: 2,
          enabled: true,
        }],
      })
      grantA = await bridge.issueGroup(chatA)

      const created = await mcpCall(grantA.url, grantA.token, 'create_task', {
        title: '实现登录',
        status: 'doing',
        assignee: chatA,
      })
      expect(created.isError).toBe(false)
      taskId = pool.getGroupDomain(group.id).tasks[0]!.id

      // Policy auto-approves, then async wake to B fails!
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@架构师 推进登录任务并交接')
      await flushAsync(100)

      // 1. Policy transfer system notice must say 「按策略移交」, NOT 「由用户移交」!
      const postsAfterFail = pool.readGroupPosts(group.id)
      const policyTransferNotice = postsAfterFail.find(
        (e): e is GroupSystemNotice => e.kind === 'system' && e.event === 'task-transferred',
      )
      expect(policyTransferNotice?.summary).toContain('已按策略移交给 构建师')

      // 2. Handoff rolled back to `pending` AND task ownership rolled back to A (`blocked`)!
      const domainAfterFail = pool.getGroupDomain(group.id)
      const pendingHo = domainAfterFail.handoffs.find(h => h.state === 'pending')!
      expect(pendingHo).toBeDefined()
      expect(pendingHo.approvalMode).toBe('manual')
      const revertedTask = domainAfterFail.tasks.find(item => item.id === taskId)!
      expect(revertedTask.assigneeChatId).toBe(chatA)
      expect(revertedTask.status).toBe('blocked')
      expect(pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!).decisionCount).toBe(1)

      // 3. Now B recovers; user clicks 「允许」 → MUST NOT return `alreadyApproved`, MUST genuinely wake B, transfer task to B, and clear card!
      failB = false
      const wakesBeforeManual = wakesBySession.get('rem-2') ?? 0
      const manualResult = pool.approveGroupHandoff({
        groupId: group.id,
        targetChatId: chatB,
        handoffId: pendingHo.handoffId,
      })
      expect(manualResult.alreadyApproved).toBe(false)
      await manualResult.wake
      await flushAsync(60)

      expect(wakesBySession.get('rem-2')).toBe(wakesBeforeManual + 1)
      const domainAfterManual = pool.getGroupDomain(group.id)
      expect(domainAfterManual.handoffs.filter(h => h.state === 'pending')).toHaveLength(0)
      expect(domainAfterManual.handoffs.find(h => h.handoffId === pendingHo.handoffId)?.state).toBe('approved')
      expect(domainAfterManual.handoffs.find(h => h.handoffId === pendingHo.handoffId)?.outcome).toBe('completed')
      const finalTask = domainAfterManual.tasks.find(item => item.id === taskId)!
      expect(finalTask.assigneeChatId).toBe(chatB)
      expect(finalTask.status).toBe('doing')
      expect(pool.projectGroup(pool.listGroups().find(g => g.id === group.id)!).decisionCount).toBe(0)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('L1/L2/L3/L4: future clock rejected; manual approval does not reset hop budget; disabling policy clears notice & re-adding resets count; target error marks auto-handoff-failed', async () => {
    const dir = makeTempDir('d175-lows-')
    const chatBySid = new Map<string, string>()
    let scenario: 'clock-and-l3' | 'l2-chain' | 'l4-error' = 'clock-and-l3'
    let l4FailB = false

    const { pool, bridge, wakesBySession } = makePoolWithBridge(dir, async (sid) => {
      const propose = async (target: string, summary: string, context: string) => {
        const grant = await bridge.issueGroup(chatBySid.get(sid)!)
        const res = await mcpCall(grant.url, grant.token, 'propose_handoff', { target, summary, context })
        expect(res.isError).toBe(false)
      }
      if (scenario === 'clock-and-l3' || scenario === 'l4-error') {
        if (sid === 'rem-1') {
          await propose('BotB', '交给 B 处理', '正常交接上下文')
          return { output: 'A 完成', stopReason: 'completed' }
        }
        if (sid === 'rem-2' && l4FailB) {
          return { output: '', stopReason: 'error' }
        }
        return { output: 'B 完成', stopReason: 'completed' }
      }
      // L2 chain: A→B (hop 1) → C (hop 2) → D (asks! manual approve -> hop 3) → E (MUST STILL ASK!)
      if (sid === 'rem-1') {
        await propose('BotB', '第1跳交接', 'A 交接给 B 继续推进')
        return { output: 'A ok', stopReason: 'completed' }
      }
      if (sid === 'rem-2') {
        await propose('BotC', '第2跳交接', 'B 交接给 C 继续推进')
        return { output: 'B ok', stopReason: 'completed' }
      }
      if (sid === 'rem-3') {
        await propose('BotD', '第3跳交接', 'C 交接给 D 等待人批')
        return { output: 'C ok', stopReason: 'completed' }
      }
      if (sid === 'rem-4') {
        await propose('BotE', '第4跳交接', 'D 交接给 E 跳数预算不得清零')
        return { output: 'D ok', stopReason: 'completed' }
      }
      return { output: 'ok', stopReason: 'completed' }
    })

    try {
      const botA = pool.createBot({ name: 'BotA', defaultCwd: dir })
      const botB = pool.createBot({ name: 'BotB', defaultCwd: dir })
      const botC = pool.createBot({ name: 'BotC', defaultCwd: dir })
      const botD = pool.createBot({ name: 'BotD', defaultCwd: dir })
      const botE = pool.createBot({ name: 'BotE', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      const chatC = (await pool.startBotChat(botC.id)).chatId
      const chatD = (await pool.startBotChat(botD.id)).chatId
      const chatE = (await pool.startBotChat(botE.id)).chatId
      chatBySid.set('rem-1', chatA)
      chatBySid.set('rem-2', chatB)
      chatBySid.set('rem-3', chatC)
      chatBySid.set('rem-4', chatD)
      chatBySid.set('rem-5', chatE)
      const group = pool.createGroup({
        name: 'Low项测试群',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }, { chatId: chatC }, { chatId: chatD }, { chatId: chatE }],
      })

      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-ab', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })

      // L1: Wall-clock rollback (`lastPresenceAt` 1 hour in the future) → NOT viewing → stays `pending`!
      scenario = 'clock-and-l3'
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false }, Date.now() + 3_600_000)
      await pool.postToGroupRoom(group.id, '@BotA 墙钟回拨测试')
      await flushAsync(80)
      expect(wakesBySession.get('rem-2')).toBeUndefined()
      const clockPending = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(clockPending).toHaveLength(1)
      pool.ignoreGroupHandoff(group.id, clockPending[0]!.handoffId)

      // L3: Auto-handoff twice → disable policy ("关闭免批") → notice vanishes → re-enable same pair → count resets to 0 & starts at 1!
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 首次自动')
      await flushAsync(80)
      await pool.postToGroupRoom(group.id, '@BotA 二次自动')
      await flushAsync(80)
      expect(pool.getGroupDomain(group.id).attentionNotices.find(n => n.kind === 'auto-handoff')?.count).toBe(2)

      // Disable policy -> aggregated notice MUST disappear!
      pool.updateGroup(group.id, { handoffPolicies: [] })
      expect(pool.getGroupDomain(group.id).attentionNotices.filter(n => n.kind === 'auto-handoff')).toHaveLength(0)

      // Re-add same pair -> zero stale notice before new auto-handoff, and next auto-handoff counts cleanly as 1!
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-ab-new', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      expect(pool.getGroupDomain(group.id).attentionNotices.filter(n => n.kind === 'auto-handoff')).toHaveLength(0)
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 重配后首次')
      await flushAsync(80)
      const reAddedNotices = pool.getGroupDomain(group.id).attentionNotices.filter(n => n.kind === 'auto-handoff')
      expect(reAddedNotices).toHaveLength(1)
      expect(reAddedNotices[0]!.count).toBe(1)

      // L4: Target Bot settles with `stopReason: 'error'` → NOT counted as auto-handoff success; surfaces `auto-handoff-failed`!
      scenario = 'l4-error'
      l4FailB = true
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA 目标报错测试')
      await flushAsync(100)
      const l4Notices = pool.getGroupDomain(group.id).attentionNotices
      // Success count stays 1 (NOT incremented to 2!)
      expect(l4Notices.find(n => n.kind === 'auto-handoff')?.count).toBe(1)
      expect(l4Notices.some(n => n.kind === 'auto-handoff-failed')).toBe(true)
      l4FailB = false

      // L2: Human manual approval mid-chain does NOT reset hop budget!
      scenario = 'l2-chain'
      pool.updateGroup(group.id, {
        handoffPolicies: [
          { id: 'p-ab2', fromBotId: botA.id, toBotId: botB.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-bc2', fromBotId: botB.id, toBotId: botC.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-cd2', fromBotId: botC.id, toBotId: botD.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
          { id: 'p-de2', fromBotId: botD.id, toBotId: botE.id, mode: 'auto-when-viewing', maxAutoHops: 2, enabled: true },
        ],
      })
      pool.reportGroupPresence(group.id, { viewing: true, composerHasDraft: false })
      await pool.postToGroupRoom(group.id, '@BotA L2五跳链')
      await waitFor(() => {
        expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)
      }, { timeout: 3_000 })
      // Stopped at C→D (hop 3)
      const pendingCD = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingCD).toHaveLength(1)
      expect(pendingCD[0]!.targetChatId).toBe(chatD)

      // Human manually approves C→D -> D proposes D→E -> hop budget MUST NOT reset to 0, so D→E MUST STILL ASK!
      const approveCD = pool.approveGroupHandoff({
        groupId: group.id,
        targetChatId: chatD,
        handoffId: pendingCD[0]!.handoffId,
      })
      await approveCD.wake
      await waitFor(() => {
        expect(pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')).toHaveLength(1)
      }, { timeout: 3_000 })
      expect(wakesBySession.get('rem-5')).toBeUndefined() // E NOT auto-woken!
      const pendingDE = pool.getGroupDomain(group.id).handoffs.filter(h => h.state === 'pending')
      expect(pendingDE).toHaveLength(1)
      expect(pendingDE[0]!.targetChatId).toBe(chatE)
      expect(pendingDE[0]!.hopCount).toBe(3)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })
})
