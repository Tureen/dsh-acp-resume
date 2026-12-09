/**
 * D95 regressions: where a dispatch that names no backend goes, and what the
 * model is told about it.
 * - `acp_chat_start`'s `backend` description names the configured default by
 *   id and CLI (`agy`, `default (kiro-cli)`), never a hard-coded "Kiro" or the
 *   bare tautology "omit for default".
 * - A role whose team-file entry names no backend is provisioned on the pinned
 *   `defaultBackend`; `backend: default` is the top-level command.
 * - `acp_team_list` names each role's backend: the bound chat's, the entry's,
 *   or the new-chat default, and says when `default` is not the new-chat default.
 *
 * @module dsh-acp-resume/tests/d95-default-backend.spec
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { BackendReadinessService, type BackendCandidate } from '../src/backend-readiness.js'
import { AcpSessionPool, type BackendSpec } from '../src/pool.js'
import { chatStaticTools, teamListTool } from '../src/tools.js'
import { nodeSpawn } from './helpers/node-spawn.js'

const MOCK_SERVER = resolve(import.meta.dirname, 'mock-acp-server.ts')
const OWNER = 'session-d95-0000-4000-8000-000000000000'
const NODE = basename(process.execPath)

const dirs: string[] = []
const pools: AcpSessionPool[] = []
const services: BackendReadinessService[] = []

afterEach(async () => {
  while (pools.length > 0) await pools.pop()!.disposeAll()
  while (services.length > 0) services.pop()!.dispose()
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function spec(name: string, command: string, text: string): BackendSpec {
  return {
    name,
    description: name,
    specBase: { command, args: [MOCK_SERVER], permission: 'reject', env: { MOCK_TEXT: text }, disposeEofGraceMs: 500, disposeGraceMs: 500, spawn: nodeSpawn },
  }
}

/** The production dispatcher with `defaultBackend` pinned; every candidate is configured, so routing probes nothing. */
function readiness(preferred: string | undefined, ids: readonly string[]): BackendReadinessService {
  const candidates: BackendCandidate[] = ids.map(id => ({ id, label: id, command: process.execPath, env: {}, kind: undefined, configured: true }))
  const service = new BackendReadinessService({
    candidates,
    ...(preferred === undefined ? {} : { preferred }),
    host: {
      resolveExecutable: async () => { throw new Error('no executable lookup expected') },
      spawn: () => { throw new Error('no probe expected') },
    },
    verify: async () => ({ status: 'ready' }),
  })
  services.push(service)
  return service
}

function makePool(command: string, preferred: string | undefined): AcpSessionPool {
  const defaultSpec = spec('default', command, 'from default')
  const pool = new AcpSessionPool({
    specBase: defaultSpec.specBase,
    backends: new Map([['alt', spec('alt', process.execPath, 'from alt')], ['agy', spec('agy', process.execPath, 'from agy')]]),
    registryPath: join(tempDir('d95-reg-'), 'registry.json'),
    idleTimeoutMs: 60_000,
    dispatch: readiness(preferred, ['default', 'alt', 'agy']),
  })
  pools.push(pool)
  return pool
}

/** The start tool's `backend` parameter description, as registered. */
function backendDescription(pool: AcpSessionPool, defaultBackend: string | undefined, automaticPriority: boolean): string {
  // As index.ts builds them: the top-level backend is described by its command's basename.
  const choices = [{ name: 'default', description: basename(pool['opts'].specBase.command) }, { name: 'alt', description: 'alt' }, { name: 'agy', description: 'Antigravity (Google)' }]
  const [start] = chatStaticTools(pool, 'acp_chat_', choices, undefined, false, defaultBackend, automaticPriority)
  return (start as unknown as { parameters: { properties: { backend: { description: string } } } }).parameters.properties.backend.description
}

describe('D95 start tool backend description', () => {
  it('names the pinned default by id and the top-level backend by its CLI, never a hard-coded Kiro', () => {
    const kiroTop = makePool('/opt/fake/bin/kiro-cli', 'agy')
    expect(backendDescription(kiroTop, 'agy', false)).toContain('omit to use agy.')
    expect(backendDescription(kiroTop, 'agy', false)).not.toMatch(/kiro/i)
    // Pinned (or legacy) top-level default: say which CLI `default` is, not "omit for default".
    expect(backendDescription(kiroTop, 'default', false)).toContain('omit to use default (kiro-cli).')
    // Unpinned with discovery (D31): the default is named from the top-level command, the fallback order from the code's list.
    expect(backendDescription(kiroTop, undefined, true))
      .toContain('Omit to use default (kiro-cli), the top-level command; only if its executable is missing does the plugin try ready Codex, then Antigravity.')

    const otherTop = makePool('/opt/fake/bin/lingee-cli', undefined)
    expect(backendDescription(otherTop, 'default', false)).toContain('omit to use default (lingee-cli).')
    expect(backendDescription(otherTop, 'default', false)).not.toMatch(/kiro/i)
  })
})

describe('D95 role backends with a pinned defaultBackend', () => {
  const TEAM = 'roles:\n  - name: pinned\n    backend: default\n  - name: free\n  - name: named\n    backend: alt\n'

  function workspace(): string {
    const root = tempDir('d95-ws-')
    mkdirSync(join(root, '.agents'), { recursive: true })
    writeFileSync(join(root, '.agents', 'acp-team.yml'), TEAM)
    return root
  }

  const list = async (pool: AcpSessionPool, root: string): Promise<string> =>
    ((await teamListTool(pool, { workspaceDirFor: () => root }).execute({}, { signal: new AbortController().signal, agent: { id: OWNER } } as unknown as ToolRunContext)) as { text: string }).text

  it('provisions a role without backend on the pinned default and `backend: default` on the top-level command', async () => {
    const root = workspace()
    const pool = makePool(process.execPath, 'alt')
    expect(pool.newChatBackend()).toBe('alt')
    const context = { ownerSessionId: OWNER, workspaceDir: root }

    const free = await pool.sendByRole('free', 'hi', context)
    const pinned = await pool.sendByRole('pinned', 'hi', context)
    expect(free).toMatchObject({ output: 'from alt', provisioned: true })
    expect(pinned).toMatchObject({ output: 'from default', provisioned: true })
    expect(pool.listChats().map(chat => [chat.label, chat.backend]).sort()).toEqual([['free', 'alt'], ['pinned', 'default']])
  })

  it('acp_team_list names the backend each role reaches, before and after provisioning', async () => {
    const root = workspace()
    const pool = makePool(process.execPath, 'alt')

    expect(await list(pool, root)).toBe([
      `pinned · (no summary) · backend default (${NODE}): set in the team file, not the new-chat default alt · not provisioned`,
      'free · (no summary) · backend alt: new-chat default, not set in the team file · not provisioned',
      'named · (no summary) · backend alt · not provisioned',
    ].join('\n'))

    const context = { ownerSessionId: OWNER, workspaceDir: root }
    await pool.sendByRole('pinned', 'hi', context)
    await pool.sendByRole('free', 'hi', context)
    const after = await list(pool, root)
    expect(after).toContain(`pinned · (no summary) · backend default (${NODE}) · idle`)
    expect(after).toContain('free · (no summary) · backend alt · idle')
  })
})
