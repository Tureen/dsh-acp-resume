/**
 * D123 Decision #3 (Host): Non-image local file attachments across Group Room, Focus Direct, and Ungrouped Direct Chat.
 * 1. `GroupFileStore` saves `.txt` atomically, enforces 10 MiB limit, prevents path traversal, and builds ACP `ContentBlock::Resource`.
 * 2. Group Room (`postToGroupRoom`), Focus Direct (`postToGroupMember`), and Ungrouped Direct (`prepareDirectFileSend` + `send`)
 *    all deliver `ContentBlock::Resource` containing the attached file's text content and persist `files` in logs.
 * 3. Backends reporting `promptCapabilities.embeddedContext: false` reject non-image file attachments with clear error and never send.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpSessionPool, type BackendSpec } from '../src/pool.ts'
import type { AcpSessionSpec } from '../src/connection.ts'
import { GroupFileStore, GROUP_FILE_MAX_BYTES } from '../src/bot-group-store.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_SERVER = join(process.cwd(), 'tests', 'mock-acp-server.ts')

const tempDirs: string[] = []
const pools: AcpSessionPool[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-d123-d3-'))
  tempDirs.push(dir)
  return dir
}

function makePool(dir: string, extraEnv: Record<string, string> = {}): AcpSessionPool {
  const specBase: Omit<AcpSessionSpec, 'cwd'> = {
    spawn: nodeSpawn,
    command: process.execPath,
    args: [MOCK_SERVER],
    permission: 'reject',
    disposeGraceMs: 500,
    disposeEofGraceMs: 250,
    env: { ...process.env as Record<string, string>, ...extraEnv },
  }
  const pool = new AcpSessionPool({
    specBase,
    backends: new Map<string, BackendSpec>([['default', { name: 'default', description: 'mock', specBase }]]),
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
  })
  pools.push(pool)
  return pool
}

afterEach(async () => {
  while (pools.length > 0) {
    await pools.pop()!.disposeAll().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('D123 Decision #3 (Host): local file attachments across all views', () => {
  it('GroupFileStore validates size, prevents traversal, and builds ACP ContentBlock::Resource', () => {
    const dir = makeTempDir()
    const store = new GroupFileStore(join(dir, 'registry.json'), 'groups')
    const content = 'D123-SECRET-TOKEN=alpha-9876\nline 2'
    const saved = store.save('grp-1', {
      base64: Buffer.from(content, 'utf8').toString('base64'),
      mimeType: 'text/plain',
      name: 'notes.txt',
    })
    expect(saved.name).toBe('notes.txt')
    expect(saved.size).toBe(Buffer.byteLength(content, 'utf8'))
    expect(existsSync(saved.path)).toBe(true)

    const block = store.readAsResource('grp-1', saved)
    expect(block.type).toBe('resource')
    if (block.type === 'resource') {
      expect(block.resource.uri).toMatch(/^file:\/\//)
      expect(block.resource.mimeType).toBe('text/plain')
      expect(block.resource.text).toContain('D123-SECRET-TOKEN=alpha-9876')
    }

    // Path traversal rejected
    expect(() => store.readAsResource('grp-1', { ...saved, path: '/etc/passwd' })).toThrow()

    // > 10 MiB rejected
    const oversized = Buffer.alloc(GROUP_FILE_MAX_BYTES + 16, 0x41).toString('base64')
    expect(() => store.save('grp-1', { base64: oversized, mimeType: 'text/plain', name: 'huge.txt' })).toThrow(/size|maximum/i)
  })

  it('delivers attached .txt as ContentBlock::Resource in Group Room, Focus Direct, and Ungrouped Direct Chat', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const blocksLog = join(dir, 'prompt-blocks.jsonl')
    const pool = makePool(dir, {
      MOCK_PROMPT_BLOCKS_FILE: blocksLog,
      MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: true, embeddedContext: true } }),
      MOCK_TEXT: 'received file ok',
    })

    // 1. Group Room + Focus Direct
    const bot = pool.createBot({ name: 'ReaderBot', purpose: 'Read files', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    const group = pool.createGroup({ name: 'FileGroup', hostChatId: chat.chatId, members: [{ chatId: chat.chatId }] })

    const grpFile = pool.saveGroupFile(group.id, {
      base64: Buffer.from('GROUP_FILE_PAYLOAD_42', 'utf8').toString('base64'),
      mimeType: 'text/plain',
      name: 'group-note.txt',
    })
    const res1 = pool.postToGroupRoom(group.id, '请读这个附件', { files: [grpFile] })
    await Promise.all(res1.wakes)
    expect(res1.post.files).toHaveLength(1)
    expect(res1.post.files?.[0]?.name).toBe('group-note.txt')

    // 2. Focus Direct (`postToGroupMember`)
    const focusFile = pool.saveGroupFile(group.id, {
      base64: Buffer.from('FOCUS_DIRECT_PAYLOAD_99', 'utf8').toString('base64'),
      mimeType: 'text/plain',
      name: 'focus-note.txt',
    })
    const res2 = pool.postToGroupMember(group.id, chat.chatId, '直聊读这个', { direct: true, files: [focusFile] })
    await res2.wake
    expect(res2.post.files).toHaveLength(1)
    expect(res2.post.files?.[0]?.name).toBe('focus-note.txt')

    // 3. Ungrouped Bot Direct Chat (`prepareDirectFileSend` + `send`)
    const soloBot = pool.createBot({ name: 'SoloBot', purpose: 'Solo', defaultCwd: cwd })
    const soloChat = await pool.startBotChat(soloBot.id)
    const soloFile = pool.saveChatFile(soloChat.chatId, {
      base64: Buffer.from('SOLO_DIRECT_PAYLOAD_77', 'utf8').toString('base64'),
      mimeType: 'text/plain',
      name: 'solo-note.txt',
    })
    const prepared = pool.prepareDirectFileSend(soloChat.chatId, [soloFile])
    expect(prepared.blocks).toHaveLength(1)
    await pool.send(soloChat.chatId, '未入组直聊附件', undefined, { fileBlocks: prepared.blocks, files: prepared.files })

    const lines = readFileSync(blocksLog, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Array<{ type: string; resource?: { text?: string; uri?: string } }>)
    expect(lines.some(blocks => blocks.some(b => b.type === 'resource' && b.resource?.text?.includes('GROUP_FILE_PAYLOAD_42')))).toBe(true)
    expect(lines.some(blocks => blocks.some(b => b.type === 'resource' && b.resource?.text?.includes('FOCUS_DIRECT_PAYLOAD_99')))).toBe(true)
    expect(lines.some(blocks => blocks.some(b => b.type === 'resource' && b.resource?.text?.includes('SOLO_DIRECT_PAYLOAD_77')))).toBe(true)

    const soloTurns = pool.turnEntries(soloChat.chatId).filter(t => t.kind === 'turn')
    expect(soloTurns[0]?.files?.[0]?.name).toBe('solo-note.txt')
  })

  it('rejects non-image file attachments when backend reports embeddedContext: false and never sends prompt', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'ws')
    mkdirSync(cwd, { recursive: true })
    const blocksLog = join(dir, 'prompt-blocks-denied.jsonl')
    const pool = makePool(dir, {
      MOCK_PROMPT_BLOCKS_FILE: blocksLog,
      MOCK_AGENT_CAPABILITIES: JSON.stringify({ promptCapabilities: { image: true, embeddedContext: false } }),
    })

    const bot = pool.createBot({ name: 'NoResBot', purpose: 'No embedded context', defaultCwd: cwd })
    const chat = await pool.startBotChat(bot.id)
    // Open once so handshake capability `embeddedContext: false` is observed
    await pool.send(chat.chatId, 'hello')
    const blocksBefore = readFileSync(blocksLog, 'utf8').trim().split('\n').length

    const soloFile = pool.saveChatFile(chat.chatId, {
      base64: Buffer.from('DENIED_PAYLOAD', 'utf8').toString('base64'),
      mimeType: 'text/plain',
      name: 'denied.txt',
    })
    expect(() => pool.prepareDirectFileSend(chat.chatId, [soloFile])).toThrow(/附件|embeddedContext|文件|不支持/i)

    const blocksAfter = readFileSync(blocksLog, 'utf8').trim().split('\n').length
    expect(blocksAfter).toBe(blocksBefore)
  })
})
