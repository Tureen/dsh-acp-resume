/**
 * ACP Slash Commands (protocol-only, 2.1.7):
 * - Mutation ①: Backend reports `availableCommands` at handshake / session/new -> stored on connection and projected onto chat snapshot.
 * - Mutation ②: Backend emits `available_commands_update` mid-session -> updates connection and chat snapshot.
 * - Mutation ③: Backend omits `availableCommands` (or reports `null`) -> `undefined`, zero error.
 * (No UI slash autocomplete yet — 后端报了再接 UI.)
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAcpConnection, type AcpConnection } from '../src/connection.ts'
import { AcpSessionPool } from '../src/pool.ts'
import { DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS } from '../src/run.ts'
import { nodeSpawn } from './helpers/node-spawn.ts'

const MOCK_SERVER_JS = `
import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const mode = process.env.CMD_MODE || 'none'
const send = (obj) => { process.stdout.write(JSON.stringify(obj) + '\\n') }
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    const result = {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      ...(mode === 'init' ? {
        availableCommands: [
          { name: 'plan', description: 'Draft a plan', input: { hint: 'goal' } },
          { name: 'review', description: 'Review diff' },
        ],
      } : mode === 'null' ? { availableCommands: null } : {}),
    }
    send({ jsonrpc: '2.0', id: msg.id, result })
    return
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-cmd-1' } })
    if (mode === 'update') {
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'sess-cmd-1',
            update: {
              sessionUpdate: 'available_commands_update',
              availableCommands: [
                { name: 'compact', description: 'Compact context' },
              ],
            },
          },
        })
      }, 20)
    }
    return
  }
  if (msg.method === 'session/prompt') {
    if (mode === 'init' || mode === 'update') {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-cmd-1',
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [
              { name: 'deploy', description: 'Deploy release', input: { hint: 'env' } },
            ],
          },
        },
      })
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-cmd-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } },
      },
    })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
})
`

describe('ACP availableCommands protocol layer (2.1.7)', () => {
  const dirs: string[] = []
  const conns: AcpConnection[] = []
  const pools: AcpSessionPool[] = []

  afterEach(async () => {
    for (const c of conns.splice(0)) await c.dispose().catch(() => {})
    for (const p of pools.splice(0)) await p.disposeAll()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function writeMockScript(): { readonly dir: string; readonly script: string } {
    const dir = mkdtempSync(join(tmpdir(), 'd149-cmds-'))
    dirs.push(dir)
    const script = join(dir, 'cmd-mock.mjs')
    writeFileSync(script, MOCK_SERVER_JS)
    return { dir, script }
  }

  it('Mutations ① & ②: stores handshake availableCommands, updates on available_commands_update, and projects onto pool chat snapshot', async () => {
    const { dir, script } = writeMockScript()
    const pool = new AcpSessionPool({
      specBase: {
        command: process.execPath,
        args: [script],
        permission: 'reject',
        env: { CMD_MODE: 'init' },
        disposeEofGraceMs: DEFAULT_DISPOSE_EOF_GRACE_MS,
        disposeGraceMs: DEFAULT_DISPOSE_GRACE_MS,
        spawn: nodeSpawn,
      },
      registryPath: join(dir, 'registry.json'),
      idleTimeoutMs: 60_000,
    })
    pools.push(pool)

    const started = await pool.start(dir)
    const infoBefore = pool.chatInfo(started.chatId)
    expect(infoBefore?.availableCommands).toEqual([
      { name: 'plan', description: 'Draft a plan', inputHint: 'goal' },
      { name: 'review', description: 'Review diff' },
    ])

    // Prompt triggers `available_commands_update` mid-session -> snapshot updates!
    await pool.send(started.chatId, 'hi')
    const infoAfter = pool.chatInfo(started.chatId)
    expect(infoAfter?.availableCommands).toEqual([
      { name: 'deploy', description: 'Deploy release', inputHint: 'env' },
    ])
    expect(pool.listChats().find(c => c.chatId === started.chatId)?.availableCommands).toEqual([
      { name: 'deploy', description: 'Deploy release', inputHint: 'env' },
    ])
  })

  it('Mutation ③: absent or null availableCommands stays undefined without error', async () => {
    const { dir, script } = writeMockScript()
    for (const mode of ['none', 'null'] as const) {
      const conn = await openAcpConnection(
        {
          command: process.execPath,
          args: [script],
          cwd: dir,
          permission: 'reject',
          env: { CMD_MODE: mode },
          disposeEofGraceMs: DEFAULT_DISPOSE_EOF_GRACE_MS,
          disposeGraceMs: DEFAULT_DISPOSE_GRACE_MS,
          spawn: nodeSpawn,
        },
        { mode: 'new' },
      )
      conns.push(conn)
      expect(conn.availableCommands).toBeUndefined()
    }
  })
})
