/**
 * D145 · Local storage minimal set (2.1.6):
 *
 * Mutations:
 *  1. G1 + G6: `GroupRoomLog.append()` persists `toolCallCount`, `usage`, `compacted`, `freshSession`,
 *     and sets `outputTruncated: true` when `output` exceeds 32,768 chars; a fresh `GroupRoomLog` instance
 *     (post-restart) reads all 5 fields back intact via `parseGroupRoomEntry`.
 *  2. G2: `read_peer_turns` includes lightweight `tool_summary` (kind + title) and `changed_files`
 *     extracted from `turns/<peer>.jsonl`, strictly nonce-fenced within 12 KiB, with `meta.truncated` set on overflow.
 *  3. G3: Trimming `groups/<id>.jsonl` past `GROUP_LOG_MAX_ENTRIES` preserves the latest `handoff-migrated`
 *     watermark line so legacy replies are never re-migrated.
 *  4. G4: Trimming `groups/<id>.jsonl` and `turns/<chatId>.jsonl` prunes orphaned `images/` & `files/`
 *     attachments while keeping all files still referenced by retained entries.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GROUP_CONTEXT_MAX_BYTES,
  GROUP_LOG_MAX_ENTRIES,
  GROUP_REPLY_OUTPUT_MAX_CHARS,
  GroupFileStore,
  GroupImageStore,
  GroupRoomLog,
  type GroupReplyPost,
} from '../src/bot-group-store.ts'
import { MainContextBridge } from '../src/main-context-bridge.ts'
import { AcpSessionPool } from '../src/pool.ts'
import { RETAINED_ENTRIES, TurnLog } from '../src/turn-log.ts'

const temps: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

// Minimal valid 1x1 PNG buffer
const TINY_PNG_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]).toString('base64')

async function mcpCall(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const json = await res.json() as {
    result?: { isError?: boolean; content?: readonly { type: string; text?: string }[] }
    error?: { message?: string }
  }
  if (json.error !== undefined) return { isError: true, text: String(json.error.message ?? 'error') }
  return { isError: json.result?.isError === true, text: json.result?.content?.[0]?.text ?? '' }
}

function extractFencedJson(text: string): Record<string, unknown> {
  const xmlMatch = /<group-peer-turns-[a-f0-9]+[^>]*>\n([\s\S]*?)\n<\/group-peer-turns-[a-f0-9]+>/.exec(text)
  if (xmlMatch !== null) return JSON.parse(xmlMatch[1]!) as Record<string, unknown>
  const match = /```[^\n]*\n([\s\S]*?)\n```/.exec(text)
  if (match === null) throw new Error(`No fenced JSON found in: ${text.slice(0, 200)}`)
  return JSON.parse(match[1]!) as Record<string, unknown>
}

describe('D145 · Local storage minimal set (G1/G6/G2/G3/G4)', () => {
  it('G1 + G6: GroupRoomLog.append persists toolCallCount/usage/compacted/freshSession + outputTruncated and survives restart', () => {
    const dir = makeTempDir('d145-g1-')
    const regPath = join(dir, 'registry.json')
    const writer = new GroupRoomLog(regPath)
    const oversizedOutput = 'x'.repeat(GROUP_REPLY_OUTPUT_MAX_CHARS + 500)

    const written = writer.append('grp-1', {
      kind: 'reply',
      at: 1000,
      inReplyToSeq: 1,
      chatId: 'chat-1',
      authorName: '验证官',
      cwd: dir,
      turnSeq: 7,
      output: oversizedOutput,
      stopReason: 'completed',
      toolCallCount: 4,
      usage: { kind: 'percent', usedPercent: 42, threshold: 80 },
      compacted: true,
      freshSession: true,
    }) as GroupReplyPost

    expect(written.toolCallCount).toBe(4)
    expect(written.usage).toEqual({ kind: 'percent', usedPercent: 42, threshold: 80 })
    expect(written.compacted).toBe(true)
    expect(written.freshSession).toBe(true)
    expect(written.outputTruncated).toBe(true)
    expect(written.output.endsWith('…')).toBe(true)
    expect(Array.from(written.output).length).toBe(GROUP_REPLY_OUTPUT_MAX_CHARS + 1)

    // Simulate DSH restart with a brand-new GroupRoomLog instance reading from disk
    const reader = new GroupRoomLog(regPath)
    const entries = reader.read('grp-1')
    expect(entries).toHaveLength(1)
    const loaded = entries[0] as GroupReplyPost
    expect(loaded.toolCallCount).toBe(4)
    expect(loaded.usage).toEqual({ kind: 'percent', usedPercent: 42, threshold: 80 })
    expect(loaded.compacted).toBe(true)
    expect(loaded.freshSession).toBe(true)
    expect(loaded.outputTruncated).toBe(true)
  })

  it('G2: read_peer_turns returns tool_summary (kind + title) & changed_files inside 12 KiB nonce-fenced JSON and marks truncated on overflow', async () => {
    const dir = makeTempDir('d145-g2-')
    let nextRemote = 0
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
          prompt: async () => ({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }),
          steer: async () => ({ queued: true }),
          cancel: async () => {},
          notifyCancel: () => {},
          dispose: async () => {},
        }
      },
    )

    try {
      const botA = pool.createBot({ name: '构建师', purpose: 'build', defaultCwd: dir })
      const botB = pool.createBot({ name: '验证官', purpose: 'verify', defaultCwd: dir })
      const chatA = (await pool.startBotChat(botA.id)).chatId
      const chatB = (await pool.startBotChat(botB.id)).chatId
      pool.createGroup({
        name: 'G2',
        defaultCwd: dir,
        hostChatId: chatA,
        members: [{ chatId: chatA }, { chatId: chatB }],
      })

      // Seed peer chatA's turn log with tool blocks (including an edit tool that modifies a file)
      const turnLog = new TurnLog(join(dir, 'turns'))
      turnLog.append(chatA, {
        kind: 'turn',
        startedAt: 1000,
        at: 2000,
        message: '修一下安装参数',
        output: '已修改 cli.ts 并跑通单测。',
        stopReason: 'completed',
        freshSession: false,
        blocks: [
          { kind: 'tool', id: 'tc-1', title: 'Read src/cli.ts', toolKind: 'read', status: 'completed' },
          { kind: 'tool', id: 'tc-2', title: 'Edit src/cli.ts', toolKind: 'edit', status: 'completed', rawInput: { path: 'src/cli.ts' }, locations: ['src/cli.ts'] },
          { kind: 'tool', id: 'tc-3', title: 'Run vitest', toolKind: 'execute', status: 'completed' },
          { kind: 'text', text: '已修改 cli.ts 并跑通单测。' },
        ],
      })

      const grantB = await bridge.issueGroup(chatB)
      const res = await mcpCall(grantB.url, grantB.token, 'read_peer_turns', { peer: '构建师', limit: 5 })
      expect(res.isError).toBe(false)
      expect(Buffer.byteLength(res.text, 'utf8')).toBeLessThanOrEqual(GROUP_CONTEXT_MAX_BYTES)
      const parsed = extractFencedJson(res.text)
      const turns = parsed['turns'] as Array<Record<string, unknown>>
      expect(turns).toHaveLength(1)
      expect(turns[0]?.['tool_summary']).toEqual([
        { kind: 'read', title: 'Read src/cli.ts', status: 'completed' },
        { kind: 'edit', title: 'Edit src/cli.ts', status: 'completed' },
        { kind: 'execute', title: 'Run vitest', status: 'completed' },
      ])
      expect(turns[0]?.['changed_files']).toEqual(['src/cli.ts'])

      // Overflow check: write 15 large turns so 12 KiB budget triggers `meta.truncated === true`
      for (let i = 0; i < 15; i += 1) {
        turnLog.append(chatA, {
          kind: 'turn',
          startedAt: 3000 + i * 100,
          at: 3050 + i * 100,
          message: `turn-${i}`,
          output: `result-${i}-` + 'A'.repeat(2500),
          stopReason: 'completed',
          freshSession: false,
          blocks: [
            { kind: 'tool', id: `t-${i}`, title: `Run step ${i}`, toolKind: 'execute', status: 'completed' },
            { kind: 'text', text: `result-${i}-` + 'A'.repeat(2500) },
          ],
        })
      }
      const resLarge = await mcpCall(grantB.url, grantB.token, 'read_peer_turns', { peer: '构建师', limit: 20 })
      expect(resLarge.isError).toBe(false)
      expect(Buffer.byteLength(resLarge.text, 'utf8')).toBeLessThanOrEqual(GROUP_CONTEXT_MAX_BYTES)
      const parsedLarge = extractFencedJson(resLarge.text)
      expect((parsedLarge['meta'] as Record<string, unknown>)['truncated']).toBe(true)
    } finally {
      await pool.disposeAll()
      await bridge.dispose()
    }
  })

  it('G3 + G4: GroupRoomLog trim pins latest handoff-migrated watermark and prunes orphan images/files while keeping referenced ones', () => {
    const dir = makeTempDir('d145-g34-group-')
    const regPath = join(dir, 'registry.json')
    const images = new GroupImageStore(regPath, 'groups')
    const files = new GroupFileStore(regPath, 'groups')

    const oldImg = images.save('grp-1', { name: 'old.png', mimeType: 'image/png', base64: TINY_PNG_B64 })
    const oldFile = files.save('grp-1', { name: 'old.txt', mimeType: 'text/plain', base64: Buffer.from('old').toString('base64') })
    let keptImgPath = ''
    let keptFilePath = ''

    const roomLog = new GroupRoomLog(regPath, undefined, (groupId, kept) => {
      const refImgs = new Set<string>()
      const refFiles = new Set<string>()
      for (const e of kept) {
        if (e.kind !== 'post') continue
        for (const img of e.images ?? []) refImgs.add(img.path)
        for (const f of e.files ?? []) refFiles.add(f.path)
      }
      images.pruneUnreferenced(groupId, refImgs, 0)
      files.pruneUnreferenced(groupId, refFiles, 0)
    })

    // First write watermark + old post with old attachments
    roomLog.append('grp-1', { kind: 'handoff-migrated', at: 1000, watermarkSeq: 1 })
    roomLog.append('grp-1', {
      kind: 'post',
      at: 1001,
      author: 'user',
      text: 'old post with attachments',
      mentions: ['chat-1'],
      images: [oldImg],
      files: [oldFile],
    })

    // Append > GROUP_LOG_MAX_ENTRIES posts to trigger trim; attach kept files right before their post
    for (let i = 0; i < GROUP_LOG_MAX_ENTRIES + 5; i += 1) {
      let postImgs
      let postFiles
      if (i === GROUP_LOG_MAX_ENTRIES - 5) {
        const ki = images.save('grp-1', { name: 'kept.png', mimeType: 'image/png', base64: TINY_PNG_B64 })
        const kf = files.save('grp-1', { name: 'kept.txt', mimeType: 'text/plain', base64: Buffer.from('kept').toString('base64') })
        keptImgPath = ki.path
        keptFilePath = kf.path
        postImgs = [ki]
        postFiles = [kf]
      }
      roomLog.append('grp-1', {
        kind: 'post',
        at: 2000 + i,
        author: 'user',
        text: `msg-${i}`,
        mentions: ['chat-1'],
        ...(postImgs !== undefined ? { images: postImgs, files: postFiles } : {}),
      })
    }

    const after = new GroupRoomLog(regPath).read('grp-1')
    // G3: latest handoff-migrated watermark MUST survive trim!
    expect(after.some(e => e.kind === 'handoff-migrated' && e.watermarkSeq === 1)).toBe(true)
    // G4: old unreferenced attachments pruned, kept referenced attachments preserved!
    expect(existsSync(oldImg.path)).toBe(false)
    expect(existsSync(oldFile.path)).toBe(false)
    expect(existsSync(keptImgPath)).toBe(true)
    expect(existsSync(keptFilePath)).toBe(true)

    // Grace-window guard: a freshly uploaded unsent attachment is NOT deleted by default 10-min grace prune
    const unsentImg = images.save('grp-1', { name: 'unsent.png', mimeType: 'image/png', base64: TINY_PNG_B64 })
    expect(images.pruneUnreferenced('grp-1', new Set([keptImgPath]))).toBe(0)
    expect(existsSync(unsentImg.path)).toBe(true)
  })

  it('G4 (TurnLog): TurnLog trim prunes orphaned chat images/files while keeping referenced attachments', () => {
    const dir = makeTempDir('d145-g4-turn-')
    const regPath = join(dir, 'registry.json')
    const chatImages = new GroupImageStore(regPath, 'chats')
    const chatFiles = new GroupFileStore(regPath, 'chats')

    const oldImg = chatImages.save('chat-1', { name: 'old.png', mimeType: 'image/png', base64: TINY_PNG_B64 })
    const oldFile = chatFiles.save('chat-1', { name: 'old.txt', mimeType: 'text/plain', base64: Buffer.from('old').toString('base64') })
    let keptImgPath = ''
    let keptFilePath = ''

    const turnLog = new TurnLog(join(dir, 'turns'), undefined, (chatId, kept) => {
      const refImgs = new Set<string>()
      const refFiles = new Set<string>()
      for (const e of kept) {
        if (e.kind !== 'turn' && e.kind !== 'user-post') continue
        for (const img of e.images ?? []) refImgs.add(img.path)
        for (const f of e.files ?? []) refFiles.add(f.path)
      }
      chatImages.pruneUnreferenced(chatId, refImgs, 0)
      chatFiles.pruneUnreferenced(chatId, refFiles, 0)
    })

    // First turn holds old attachments
    turnLog.append('chat-1', {
      kind: 'turn',
      startedAt: 1000,
      at: 1001,
      message: 'old',
      output: 'ok',
      stopReason: 'completed',
      freshSession: false,
      images: [oldImg],
      files: [oldFile],
    })

    // Write RETAINED_ENTRIES * 2 + 2 turns to trigger trim (> 400 -> 200), recent turn references kept attachments
    const total = RETAINED_ENTRIES * 2 + 2
    for (let i = 0; i < total; i += 1) {
      let turnImgs
      let turnFiles
      if (i === total - 5) {
        const ki = chatImages.save('chat-1', { name: 'kept.png', mimeType: 'image/png', base64: TINY_PNG_B64 })
        const kf = chatFiles.save('chat-1', { name: 'kept.txt', mimeType: 'text/plain', base64: Buffer.from('kept').toString('base64') })
        keptImgPath = ki.path
        keptFilePath = kf.path
        turnImgs = [ki]
        turnFiles = [kf]
      }
      turnLog.append('chat-1', {
        kind: 'turn',
        startedAt: 2000 + i,
        at: 2001 + i,
        message: `m-${i}`,
        output: 'ok',
        stopReason: 'completed',
        freshSession: false,
        ...(turnImgs !== undefined ? { images: turnImgs, files: turnFiles } : {}),
      })
    }

    expect(existsSync(oldImg.path)).toBe(false)
    expect(existsSync(oldFile.path)).toBe(false)
    expect(existsSync(keptImgPath)).toBe(true)
    expect(existsSync(keptFilePath)).toBe(true)
  })
})
