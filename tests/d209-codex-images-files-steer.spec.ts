/**
 * D209: Full Codex attachment & attachment-steer parity with `agy`:
 * 1. `toCodexInput` serializes ACP `image` blocks into Codex `v2/UserInput` `{ type: 'image', url: 'data:...' }`
 *    and local `file://` resources with `[Attached file: ...]` headers while keeping `dsh://` resources verbatim.
 * 2. `openCodexConnection` forwards images & file resources over real JSON-RPC frames on BOTH `turn/start` and `turn/steer`.
 * 3. `AcpSessionPool` enables Codex images + file attachments across Group Room, Focus Direct, Standalone Direct, and retry.
 * 4. Busy Codex Bot natively steers with images & files (`steerWithAttachments: true`) across Group Room, Focus Direct,
 *    and Standalone Direct instead of rejecting or queueing.
 * 5. Safety guards remain intact: explicit variant `capabilities.image: false` / `embeddedContext: false` still reject,
 *    and `steerMode: 'unsupported'` / runtime `-32601` degrade attachment steer cleanly to D168 queued delivery.
 *
 * @module dsh-acp-resume/tests/d209-codex-images-files-steer
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { openCodexConnection, toCodexInput, type CodexConnectionSpec } from '../src/connection-codex.ts'
import {
  AcpSessionPool,
  GroupFileUnsupportedBackendError,
  GroupImageUnsupportedBackendError,
  type BackendSpec,
} from '../src/pool.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_CODEX = fileURLToPath(new URL('./mock-codex-server.ts', import.meta.url))
const MOCK_ACP = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))

// Minimal valid 1x1 PNG
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(prefix = 'dsh-d209-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeCodexBackend(
  dir: string,
  extraEnv: Record<string, string> = {},
  overrides: Partial<BackendSpec> = {},
  spawnOverride?: BackendSpec['specBase']['spawn'],
): BackendSpec {
  return {
    name: overrides.name ?? 'codex',
    description: 'Mock Codex backend (D209)',
    protocol: 'codex',
    codex: { model: 'gpt-6.3-astra', sandbox: 'read-only', approvalPolicy: 'never' },
    ...overrides,
    specBase: {
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      env: {
        MOCK_SESSION_STORE: join(dir, `${overrides.name ?? 'codex'}-threads.json`),
        ...extraEnv,
      },
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: spawnOverride ?? nodeSpawn,
    },
  }
}

function parseLoggedRequests(reqFile: string, method: string): Array<Record<string, unknown>> {
  if (!existsSync(reqFile)) return []
  return readFileSync(reqFile, 'utf8')
    .trim()
    .split('\n')
    .filter(l => l.startsWith(`${method} `))
    .map(l => JSON.parse(l.slice(method.length + 1)) as Record<string, unknown>)
}

async function waitUntil(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error('waitUntil timed out')
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D209: Codex image, file attachment, and attachment-steer parity', () => {
  it('toCodexInput maps text, base64/data-URL images, file:// resources, and keeps dsh:// & binary placeholders verbatim', () => {
    const filePath = '/tmp/example/report.md'
    const items = toCodexInput([
      { type: 'resource', resource: { uri: 'dsh://group/grp-1/turn-header', mimeType: 'text/plain', text: 'Group tasks: 0 todo.' } },
      { type: 'text', text: '请看截图和文档' },
      { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
      { type: 'image', mimeType: 'image/jpeg', data: 'data:image/jpeg;base64,/9j/4AAQ' },
      { type: 'resource', resource: { uri: pathToFileURL(filePath).href, mimeType: 'text/markdown', text: '# Hello\nBODY-123' } },
      // L2: Plain text file starting with `[Attached notes]` MUST still receive the `[Attached file: ...]` header
      { type: 'resource', resource: { uri: pathToFileURL('/tmp/example/notes.txt').href, mimeType: 'text/plain', text: '[Attached notes] plain text body' } },
      { type: 'resource', resource: { uri: pathToFileURL('/tmp/example/a.bin').href, mimeType: 'application/octet-stream', text: '[Attached binary file: a.bin (12 bytes, application/octet-stream); local path: /tmp/example/a.bin]' } },
      // Invalid empty image block is safely skipped
      { type: 'image', mimeType: 'image/png', data: '   ' },
    ])

    expect(items).toEqual([
      { type: 'text', text: 'Group tasks: 0 todo.', text_elements: [] },
      { type: 'text', text: '请看截图和文档', text_elements: [] },
      { type: 'image', url: `data:image/png;base64,${TINY_PNG_BASE64}` },
      { type: 'image', url: 'data:image/jpeg;base64,/9j/4AAQ' },
      { type: 'text', text: `[Attached file: ${filePath} (text/markdown)]\n# Hello\nBODY-123`, text_elements: [] },
      { type: 'text', text: '[Attached file: /tmp/example/notes.txt (text/plain)]\n[Attached notes] plain text body', text_elements: [] },
      { type: 'text', text: '[Attached binary file: a.bin (12 bytes, application/octet-stream); local path: /tmp/example/a.bin]', text_elements: [] },
    ])

    // Image-only send omits redundant empty text block
    const imageOnly = toCodexInput([
      { type: 'text', text: '' },
      { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
    ])
    expect(imageOnly).toEqual([
      { type: 'image', url: `data:image/png;base64,${TINY_PNG_BASE64}` },
    ])

    // Completely empty input falls back to single empty text element
    expect(toCodexInput([{ type: 'text', text: '' }])).toEqual([
      { type: 'text', text: '', text_elements: [] },
    ])
  })

  it('openCodexConnection forwards image + file UserInput items on real turn/start and turn/steer frames', async () => {
    const dir = makeTempDir('d209-conn-')
    const reqFile = join(dir, 'reqs.log')
    const holdFile = join(dir, 'hold')
    const readyFile = join(dir, 'ready')
    const sampleFile = join(dir, 'spec.txt')
    writeFileSync(sampleFile, 'SPEC-CONTENT-42')
    writeFileSync(holdFile, 'hold')

    const spec: CodexConnectionSpec = {
      cwd: dir,
      command: process.execPath,
      args: [MOCK_CODEX],
      permission: 'reject',
      codexModel: 'gpt-6.3-astra',
      sandbox: 'read-only',
      approvalPolicy: 'never',
      disposeEofGraceMs: 200,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
      env: {
        MOCK_SESSION_STORE: join(dir, 'threads.json'),
        MOCK_REQUEST_FILE: reqFile,
        MOCK_PROMPT_HOLD: holdFile,
        MOCK_READY_FILE: readyFile,
      },
    }

    const conn = await openCodexConnection(spec, { mode: 'new' }, undefined)
    try {
      const turnPromise = conn.prompt(
        [
          { type: 'text', text: 'check image and spec' },
          { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
          { type: 'resource', resource: { uri: pathToFileURL(sampleFile).href, mimeType: 'text/plain', text: 'SPEC-CONTENT-42' } },
        ],
        new AbortController().signal,
      )
      await waitUntil(() => existsSync(readyFile))

      // Steer mid-turn with text + image + file, AND an image-only steer
      const steer1 = await conn.steer('mid-turn image steer', [
        { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
        { type: 'resource', resource: { uri: pathToFileURL(sampleFile).href, mimeType: 'text/plain', text: 'STEER-FILE-99' } },
      ])
      expect(steer1.queued).toBe(true)

      const steer2 = await conn.steer('', [
        { type: 'image', mimeType: 'image/png', data: TINY_PNG_BASE64 },
      ])
      expect(steer2.queued).toBe(true)

      unlinkSync(holdFile)
      const result = await turnPromise
      expect(result.stopReason).toBe('completed')

      const starts = parseLoggedRequests(reqFile, 'turn/start')
      expect(starts).toHaveLength(1)
      expect(starts[0]!['input']).toEqual([
        { type: 'text', text: 'check image and spec', text_elements: [] },
        { type: 'image', url: `data:image/png;base64,${TINY_PNG_BASE64}` },
        { type: 'text', text: `[Attached file: ${sampleFile} (text/plain)]\nSPEC-CONTENT-42`, text_elements: [] },
      ])

      const steers = parseLoggedRequests(reqFile, 'turn/steer')
      expect(steers).toHaveLength(2)
      expect(steers[0]!['input']).toEqual([
        { type: 'text', text: 'mid-turn image steer', text_elements: [] },
        { type: 'image', url: `data:image/png;base64,${TINY_PNG_BASE64}` },
        { type: 'text', text: `[Attached file: ${sampleFile} (text/plain)]\nSTEER-FILE-99`, text_elements: [] },
      ])
      expect(steers[1]!['input']).toEqual([
        { type: 'image', url: `data:image/png;base64,${TINY_PNG_BASE64}` },
      ])
    } finally {
      await conn.dispose()
    }
  })

  it('delivers images + text files to idle Codex across Group Room, Focus Direct, and Standalone Direct', async () => {
    const dir = makeTempDir('d209-idle-')
    const reqFile = join(dir, 'reqs.log')
    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([['codex', makeCodexBackend(dir, { MOCK_REQUEST_FILE: reqFile })]]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    // 1. Group Room + Focus Direct
    const bot = pool.createBot({ name: 'CodexMedia', backend: 'codex', defaultCwd: dir })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'CodexMediaRoom', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    const img = pool.saveGroupImage(group.id, { name: 'shot.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const file = pool.saveGroupFile(group.id, { name: 'design.md', mimeType: 'text/markdown', base64: Buffer.from('GROUP_DOC_77').toString('base64') })

    const roomRes = pool.postToGroupRoom(group.id, '@CodexMedia 看图和文档', { images: [img], files: [file] })
    await Promise.all(roomRes.wakes)
    expect(roomRes.post?.images).toHaveLength(1)
    expect(roomRes.post?.files).toHaveLength(1)

    const focusRes = pool.postToGroupMember(group.id, chat.chatId, '专注直聊带图和文件', { direct: true, images: [img], files: [file] })
    await focusRes.wake
    expect(focusRes.post.images).toHaveLength(1)
    expect(focusRes.post.files).toHaveLength(1)

    // 2. Standalone Direct Chat (ungrouped Bot)
    const soloBot = pool.createBot({ name: 'CodexSolo', backend: 'codex', defaultCwd: dir })
    const soloChat = await pool.startBotChat(soloBot.id)
    const soloImg = pool.saveChatImage(soloChat.chatId, { name: 'solo.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const soloFile = pool.saveChatFile(soloChat.chatId, { name: 'solo.txt', mimeType: 'text/plain', base64: Buffer.from('SOLO_DOC_88').toString('base64') })
    const prepImg = pool.prepareDirectImageSend(soloChat.chatId, [soloImg])
    const prepFile = pool.prepareDirectFileSend(soloChat.chatId, [soloFile])
    await pool.send(soloChat.chatId, '独立直聊附件', undefined, {
      imageBlocks: prepImg.blocks,
      images: prepImg.images,
      fileBlocks: prepFile.blocks,
      files: prepFile.files,
    })

    const starts = parseLoggedRequests(reqFile, 'turn/start')
    expect(starts).toHaveLength(3)
    for (const req of starts) {
      const input = req['input'] as Array<{ type: string; url?: string; text?: string }>
      expect(input.some(i => i.type === 'image' && i.url === `data:image/png;base64,${TINY_PNG_BASE64}`)).toBe(true)
      expect(input.some(i => i.type === 'text' && (i.text?.includes('GROUP_DOC_77') || i.text?.includes('SOLO_DOC_88')))).toBe(true)
    }
    const soloTurns = pool.turnEntries(soloChat.chatId).filter(e => e.kind === 'turn')
    expect(soloTurns[0]?.images).toHaveLength(1)
    expect(soloTurns[0]?.files).toHaveLength(1)
  })

  it('natively steers busy Codex with images + files across Group Room, Focus Direct, and Standalone Direct (`steerWithAttachments: true`)', async () => {
    const dir = makeTempDir('d209-steer-')
    const reqFile = join(dir, 'reqs.log')
    const holdFile = join(dir, 'hold')
    const readyFile = join(dir, 'ready')

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([
        ['codex', makeCodexBackend(dir, { MOCK_REQUEST_FILE: reqFile, MOCK_PROMPT_HOLD: holdFile, MOCK_READY_FILE: readyFile })],
        ['codex-no-steer', makeCodexBackend(dir, { MOCK_REQUEST_FILE: join(dir, 'no-steer-reqs.log') }, { name: 'codex-no-steer', steerModeFor: () => 'unsupported' })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'CodexSteer', backend: 'codex', defaultCwd: dir })
    const botNoSteer = pool.createBot({ name: 'CodexNoSteer', backend: 'codex-no-steer', defaultCwd: dir })
    const chat = await pool.startBotChat(bot.id)
    const chatNoSteer = await pool.startBotChat(botNoSteer.id)
    const group = pool.createGroup({ name: 'SteerRoom', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    // `listChats()` projects `steerWithAttachments: true` for Codex (`ext`) and omits it when `steerMode: 'unsupported'`!
    const listed = pool.listChats()
    expect(listed.find(c => c.chatId === chat.chatId)?.steerWithAttachments).toBe(true)
    expect(listed.find(c => c.chatId === chatNoSteer.chatId)?.steerWithAttachments).toBeUndefined()

    const img = pool.saveGroupImage(group.id, { name: 'steer.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const file = pool.saveGroupFile(group.id, { name: 'patch.txt', mimeType: 'text/plain', base64: Buffer.from('STEER_FILE_PAYLOAD').toString('base64') })

    // Hold a group turn open and verify BOTH Group Room and Focus Direct steer natively with images + files
    writeFileSync(holdFile, 'hold')
    const baseTurn = pool.postToGroupRoom(group.id, '@CodexSteer start long turn')
    await waitUntil(() => existsSync(readyFile) && pool.chatInfo(chat.chatId)?.inFlight !== undefined)

    const roomSteer = pool.postToGroupRoom(group.id, '@CodexSteer 群里带图插话', { images: [img], files: [file] })
    expect(roomSteer.steeredChatIds).toEqual([chat.chatId])
    expect(roomSteer.queuedChatIds).toEqual([])
    await Promise.all(roomSteer.wakes)

    const focusSteer = pool.steerFocusDirect(group.id, chat.chatId, '专注直聊带图插话', { images: [img], files: [file] })
    expect(focusSteer.post.steered).toBe(true)
    await focusSteer.wake

    unlinkSync(holdFile)
    await Promise.all(baseTurn.wakes)

    // Hold a standalone direct chat turn and verify `steerDirectBounded` steers natively with image + file
    const soloBot = pool.createBot({ name: 'CodexSoloSteer', backend: 'codex', defaultCwd: dir })
    const soloChat = await pool.startBotChat(soloBot.id)
    const soloImg = pool.saveChatImage(soloChat.chatId, { name: 's.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const soloFile = pool.saveChatFile(soloChat.chatId, { name: 's.txt', mimeType: 'text/plain', base64: Buffer.from('SOLO_STEER_PAYLOAD').toString('base64') })
    const soloReady = join(dir, 'ready')
    if (existsSync(soloReady)) unlinkSync(soloReady)
    writeFileSync(holdFile, 'hold')
    const soloTurn = pool.send(soloChat.chatId, 'long solo turn')
    await waitUntil(() => existsSync(soloReady) && pool.chatInfo(soloChat.chatId)?.inFlight !== undefined)

    const directSteer = await pool.steerDirectBounded(soloChat.chatId, '独立直聊带图插话', { images: [soloImg], files: [soloFile] })
    expect(directSteer.kind).toBe('steered')

    unlinkSync(holdFile)
    await soloTurn

    const steers = parseLoggedRequests(reqFile, 'turn/steer')
    expect(steers).toHaveLength(3)
    for (const s of steers) {
      const input = s['input'] as Array<{ type: string; url?: string; text?: string }>
      expect(input.some(i => i.type === 'image' && i.url === `data:image/png;base64,${TINY_PNG_BASE64}`)).toBe(true)
      expect(input.some(i => i.type === 'text' && (i.text?.includes('STEER_FILE_PAYLOAD') || i.text?.includes('SOLO_STEER_PAYLOAD')))).toBe(true)
    }
  })

  it('still respects explicit variant image/embeddedContext=false, queues attachments when steerMode=unsupported, and preserves attachments on retryGroupReply', async () => {
    const dir = makeTempDir('d209-guards-')
    const noSteerReq = join(dir, 'no-steer-reqs.log')
    const noSteerHold = join(dir, 'no-steer-hold')
    const noSteerReady = join(dir, 'no-steer-ready')
    const retryReq = join(dir, 'retry-reqs.log')
    let retrySpawnCount = 0

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([
        ['codex-restricted', makeCodexBackend(dir, {}, {
          name: 'codex-restricted',
          defaultVariant: 'text-only',
          variants: [{ id: 'text-only', label: 'TextOnly', args: [], capabilities: { image: false, embeddedContext: false } }],
        })],
        ['codex-no-steer', makeCodexBackend(dir, {
          MOCK_REQUEST_FILE: noSteerReq,
          MOCK_PROMPT_HOLD: noSteerHold,
          MOCK_READY_FILE: noSteerReady,
        }, { name: 'codex-no-steer', steerModeFor: () => 'unsupported' })],
        ['codex-retry', makeCodexBackend(dir, { MOCK_REQUEST_FILE: retryReq }, { name: 'codex-retry' }, (spec) => {
          retrySpawnCount += 1
          return nodeSpawn({
            ...spec,
            env: {
              ...(spec.env ?? {}),
              ...(retrySpawnCount === 1 ? { MOCK_CODEX_TURN_STATUS: 'failed' } : {}),
            },
          })
        })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const botRestricted = pool.createBot({ name: 'RestrictedCodex', backend: 'codex-restricted', defaultCwd: dir })
    const botNoSteer = pool.createBot({ name: 'NoSteerCodex', backend: 'codex-no-steer', defaultCwd: dir })
    const botRetry = pool.createBot({ name: 'RetryCodex', backend: 'codex-retry', defaultCwd: dir })
    const chatRestricted = await pool.startBotChat(botRestricted.id)
    const chatNoSteer = await pool.startBotChat(botNoSteer.id)
    const chatRetry = await pool.startBotChat(botRetry.id)
    const group = pool.createGroup({
      name: 'GuardRoom',
      hostChatId: chatNoSteer.chatId,
      members: [{ chatId: chatRestricted.chatId }, { chatId: chatNoSteer.chatId }, { chatId: chatRetry.chatId }],
    })

    const img = pool.saveGroupImage(group.id, { name: 'g.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const file = pool.saveGroupFile(group.id, { name: 'g.txt', mimeType: 'text/plain', base64: Buffer.from('GUARD_FILE_55').toString('base64') })

    // 1. Explicit variant `capabilities.image: false` / `embeddedContext: false` STILL reject on Codex
    expect(() => pool.postToGroupRoom(group.id, '@RestrictedCodex img', { images: [img] }))
      .toThrow(GroupImageUnsupportedBackendError)
    expect(() => pool.postToGroupRoom(group.id, '@RestrictedCodex file', { files: [file] }))
      .toThrow(GroupFileUnsupportedBackendError)

    // 2. Codex with `steerMode: 'unsupported'` queues attachments while busy and drains them on turn settle!
    writeFileSync(noSteerHold, 'hold')
    const baseTurn = pool.postToGroupRoom(group.id, '@NoSteerCodex first turn')
    await waitUntil(() => existsSync(noSteerReady) && pool.chatInfo(chatNoSteer.chatId)?.inFlight !== undefined)

    const queuedRes = pool.postToGroupRoom(group.id, '@NoSteerCodex queued attachment', { images: [img], files: [file] })
    expect(queuedRes.queuedChatIds).toEqual([chatNoSteer.chatId])
    expect(queuedRes.steeredChatIds).toEqual([])

    unlinkSync(noSteerHold)
    await Promise.all(baseTurn.wakes)
    await waitUntil(() => parseLoggedRequests(noSteerReq, 'turn/start').length >= 2)
    const drainedStart = parseLoggedRequests(noSteerReq, 'turn/start')[1]!['input'] as Array<{ type: string; url?: string; text?: string }>
    expect(drainedStart.some(i => i.type === 'image' && i.url === `data:image/png;base64,${TINY_PNG_BASE64}`)).toBe(true)
    expect(drainedStart.some(i => i.type === 'text' && i.text?.includes('GUARD_FILE_55'))).toBe(true)

    // 3. `retryGroupReply` on failed Codex reply with images + files re-sends BOTH attachments!
    const failPost = pool.postToGroupRoom(group.id, '@RetryCodex fail once with media', { images: [img], files: [file] })
    await Promise.all(failPost.wakes)
    const failedReply = pool.readGroupPosts(group.id).find(e => e.kind === 'reply' && e.chatId === chatRetry.chatId && e.stopReason === 'error')
    expect(failedReply).toBeDefined()
    const retried = pool.retryGroupReply(group.id, chatRetry.chatId, failedReply!.seq)
    await retried.wake
    const retryStarts = parseLoggedRequests(retryReq, 'turn/start')
    expect(retryStarts).toHaveLength(2)
    const secondInput = retryStarts[1]!['input'] as Array<{ type: string; url?: string; text?: string }>
    expect(secondInput.some(i => i.type === 'image' && i.url === `data:image/png;base64,${TINY_PNG_BASE64}`)).toBe(true)
    expect(secondInput.some(i => i.type === 'text' && i.text?.includes('GUARD_FILE_55'))).toBe(true)
  })

  it('runtime -32601 on Codex attachment steer learns unsupported, clears steerWithAttachments, and queues + drains image & file', async () => {
    const dir = makeTempDir('d209-32601-')
    const reqFile = join(dir, 'reqs.log')
    const holdFile = join(dir, 'hold')
    const readyFile = join(dir, 'ready')

    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [MOCK_ACP],
        permission: 'reject',
        env: { MOCK_SESSION_STORE: join(dir, 'acp-sessions.json') },
        disposeEofGraceMs: 200,
        disposeGraceMs: 500,
        spawn: nodeSpawn,
      },
      backends: new Map([
        ['codex', makeCodexBackend(dir, {
          MOCK_REQUEST_FILE: reqFile,
          MOCK_PROMPT_HOLD: holdFile,
          MOCK_READY_FILE: readyFile,
          MOCK_CODEX_STEER_UNSUPPORTED: '1',
        })],
      ]),
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const bot = pool.createBot({ name: 'CodexOldServer', backend: 'codex', defaultCwd: dir })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'OldCodexRoom', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    expect(pool.listChats().find(c => c.chatId === chat.chatId)?.steerWithAttachments).toBe(true)

    const img = pool.saveGroupImage(group.id, { name: 'old.png', mimeType: 'image/png', base64: TINY_PNG_BASE64 })
    const file = pool.saveGroupFile(group.id, { name: 'old.txt', mimeType: 'text/plain', base64: Buffer.from('OLD_SERVER_FILE_33').toString('base64') })

    writeFileSync(holdFile, 'hold')
    const firstTurn = pool.postToGroupRoom(group.id, '@CodexOldServer run first turn')
    await waitUntil(() => existsSync(readyFile) && pool.chatInfo(chat.chatId)?.inFlight !== undefined)

    // Attempt native steer with image + file -> server rejects -32601 -> learns unsupported & degrades to queued delivery!
    const steerRes = pool.postToGroupRoom(group.id, '@CodexOldServer steer with media', { images: [img], files: [file] })
    await Promise.all(steerRes.wakes)
    expect(pool.listChats().find(c => c.chatId === chat.chatId)?.steerWithAttachments).toBeUndefined()

    // Release active turn -> queued attachment post drains cleanly on next turn/start
    unlinkSync(holdFile)
    await Promise.all(firstTurn.wakes)
    await waitUntil(() => parseLoggedRequests(reqFile, 'turn/start').length >= 2)
    const secondInput = parseLoggedRequests(reqFile, 'turn/start')[1]!['input'] as Array<{ type: string; url?: string; text?: string }>
    expect(secondInput.some(i => i.type === 'image' && i.url === `data:image/png;base64,${TINY_PNG_BASE64}`)).toBe(true)
    expect(secondInput.some(i => i.type === 'text' && i.text?.includes('OLD_SERVER_FILE_33'))).toBe(true)
  })
})
