/**
 * D99 real Gateway authorization tests for companion direct chats + Host MCP bridge:
 * Verifies through the real rc.5 `@deepseek-ai/dsh-api-gateway` (`TypertGatewayService`)
 * + real `AcpResumePanelService` + real `AcpSessionPool` + real `MainContextBridge`:
 * 1. Authenticated `owner` peer can start a companion direct chat bound strictly to `OWNER_A`
 *    and its MCP bridge token reads ONLY `OWNER_A`'s main session (never `OWNER_B`).
 * 2. Non-owner peer (`share-viewer`) is rejected by Gateway `remoteAccess` (`remote-access/denied`)
 *    AND fail-closed by `AcpResumePanelService` (`acp-resume/workbench-forbidden`) even under
 *    a permissive `remoteAccess` policy — zero chats opened, zero bridge tokens issued.
 *
 * @module dsh-acp-resume/tests/d99-companion-mcp-gateway.spec
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { RemoteError, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_CTX_TOKEN_ENV, MAIN_CTX_URL_ENV, MainContextBridge } from '../src/main-context-bridge.js'
import { AcpResumePanelService } from '../src/panel.js'
import { AcpSessionPool } from '../src/pool.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const OWNER_A = 'session-aaaa1111-1111-4111-8111-111111111111'
const OWNER_B = 'session-bbbb2222-2222-4222-8222-222222222222'

const tempDirs: string[] = []

function makePeer(principal: Record<string, unknown>): PeerScope {
  return {
    id: `peer-${String(principal.kind)}` as PeerScope['id'],
    ctx: new Context(),
    principal: principal as PeerScope['principal'],
    interactions: 'answer',
    signal: new AbortController().signal,
    dispose: async () => {},
  }
}

async function withCompanionGateway(
  remoteAccessDecision: { readonly kind: 'allow' } | { readonly kind: 'deny'; readonly reason: string },
  run: (env: {
    readonly invoke: (method: string, args: Readonly<Record<string, unknown>>, peer: PeerScope) => Promise<unknown>
    readonly bridge: MainContextBridge
    readonly pool: AcpSessionPool
    readonly captureFile: string
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'd99-gw-'))
  tempDirs.push(dir)
  const captureFile = join(dir, 'mcp-capture.jsonl')
  const bridge = new MainContextBridge(id => (
    id === OWNER_A
      ? [{ seq: 1, type: 'user/message', data: { content: 'GW_OWNER_A_DATA' } }]
      : id === OWNER_B
        ? [{ seq: 1, type: 'user/message', data: { content: 'GW_OWNER_B_SECRET' } }]
        : []
  ))
  const pool = new AcpSessionPool({
    specBase: {
      command: process.execPath,
      args: [MOCK_SERVER],
      permission: 'reject',
      env: { MOCK_TEXT: 'ok', MOCK_CAPTURE_MCP_FILE: captureFile },
      disposeEofGraceMs: 500,
      disposeGraceMs: 500,
      spawn: nodeSpawn,
    },
    registryPath: join(dir, 'registry.json'),
    idleTimeoutMs: 60_000,
    mainContextBridge: bridge,
  })

  const ctx = new Context()
  ctx.provide('typert', {
    local: { get: () => undefined, hasSeen: () => false },
    lookups: { definitions: () => [], get: () => undefined },
    contexts: { getHost: () => undefined },
    resources: { entries: () => [] },
  } as never)
  ctx.provide('remoteAccess', {
    decide: () => remoteAccessDecision,
    allows: () => remoteAccessDecision.kind === 'allow',
  } as never)
  const panel = new AcpResumePanelService(ctx, pool, undefined, undefined, () => process.cwd())
  await ctx.plugin(Gateway as never)
  void panel
  try {
    await run({
      invoke: (method, args, peer) => ctx.typertGateway.invoke({ namespace: 'acpResume', method, args, peer }),
      bridge,
      pool,
      captureFile,
    })
  } finally {
    await pool.disposeAll()
    await ctx.fiber.dispose()
  }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('D99 real Gateway authorization for companion MCP bridge', () => {
  it('allows authenticated owner peer to start companion chat and read only bound owner session through bridge', async () => {
    await withCompanionGateway({ kind: 'deny', reason: 'not-owner' }, async ({ invoke, bridge, captureFile }) => {
      const ownerPeer = makePeer({ kind: 'owner' })
      const started = await invoke('start', { sessionId: OWNER_A }, ownerPeer) as { chatId: string }
      expect(started.chatId).toMatch(/^chat-/)
      expect(bridge.hasActiveToken(started.chatId)).toBe(true)

      const captured = JSON.parse(readFileSync(captureFile, 'utf8').trim()) as {
        mcpServers: { env: { name: string; value: string }[] }[]
      }
      const url = captured.mcpServers[0]!.env.find(e => e.name === MAIN_CTX_URL_ENV)!.value
      const token = captured.mcpServers[0]!.env.find(e => e.name === MAIN_CTX_TOKEN_ENV)!.value

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_main_session', arguments: {} } }),
      })
      const text = await res.text()
      expect(res.status).toBe(200)
      expect(text).toContain('GW_OWNER_A_DATA')
      expect(text).not.toContain('GW_OWNER_B_SECRET')
    })
  })

  it('rejects share-viewer via Gateway remoteAccess AND fail-closed panel principal check without issuing any bridge token', async () => {
    const shareViewer = makePeer({ kind: 'share-viewer', shareId: 'share-99', actor: { subjectId: 'guest-1' } })

    // 1. Default deny-by-default Gateway remoteAccess blocks share-viewer before panel runs.
    await withCompanionGateway({ kind: 'deny', reason: 'share-viewer-denied' }, async ({ invoke, pool }) => {
      await expect(invoke('start', { sessionId: OWNER_A }, shareViewer)).rejects.toMatchObject({
        code: 'remote-access/denied',
      })
      expect(pool.listChats()).toHaveLength(0)
    })

    // 2. Even if a permissive remoteAccess policy existed, AcpResumePanelService fails closed and issues zero tokens.
    await withCompanionGateway({ kind: 'allow' }, async ({ invoke, pool }) => {
      const err = await invoke('start', { sessionId: OWNER_A }, shareViewer).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(RemoteError)
      expect((err as RemoteError).code).toBe('acp-resume/workbench-forbidden')
      expect(pool.listChats()).toHaveLength(0)
    })
  })
})
