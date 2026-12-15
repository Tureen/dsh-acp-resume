// D119 Phase 1 — backend identity (`label`), variant schema, and handshake capability reading.
// Each test guards one sentence of docs/design/D119-BACKEND-IDENTITY-AND-VARIANTS.md. The capability tests call
// the REAL reader (`readAgentCapabilities`, exported for this purpose) — never a copy of its logic.
import { describe, it, expect } from 'vitest'
import { Config } from '../src/index.js'
import { readAgentCapabilities } from '../src/connection.js'

describe('D119 Phase 1 — schema (label / variants)', () => {
  const OLD = { command: 'kiro-cli', args: [], agentEngine: 'v3', permission: 'allow', backends: { 'x-cli': { command: 'x', agentEngine: 'none', permission: 'allow' } } }

  it('mutation ①: an old config (no label / no variants) parses exactly as before — no key is invented', () => {
    // schemastery's bare z.array fills [] on a missing key; the union with undefined is what prevents that.
    const parsed = Config(OLD as unknown as Record<string, unknown>) as Record<string, unknown>
    expect('label' in parsed).toBe(false)
    expect('variants' in parsed).toBe(false)
    const backends = parsed['backends'] as Record<string, Record<string, unknown>>
    expect('label' in backends['x-cli']!).toBe(false)
    expect('variants' in backends['x-cli']!).toBe(false)
  })

  it('a labeled backend with variants keeps label, args and capabilities verbatim', () => {
    const parsed = Config({ ...OLD, backends: { lingee: { command: 'lingee-cli', agentEngine: 'none', permission: 'allow', label: '灵基 CLI', variants: [{ id: 'edge', label: '云端', args: ['--runtime', 'edge'], capabilities: { image: false, mcpHttp: false } }] } } } as unknown as Record<string, unknown>) as { backends: { lingee: { label: string; variants: Array<{ id: string; label: string; args: string[]; capabilities: Record<string, boolean> }> } } }
    const lingee = parsed.backends.lingee
    expect(lingee.label).toBe('灵基 CLI')
    expect(lingee.variants).toHaveLength(1)
    expect(lingee.variants[0]).toMatchObject({ id: 'edge', label: '云端', args: ['--runtime', 'edge'], capabilities: { image: false, mcpHttp: false } })
  })

  it('an explicitly empty variants list is kept as written, and does not leak into sibling backends or the top level', () => {
    const parsed = Config({ ...OLD, backends: { ...OLD.backends, y: { command: 'y', agentEngine: 'none', permission: 'allow', variants: [] } } } as unknown as Record<string, unknown>) as { variants?: unknown[]; backends: Record<string, { variants?: unknown[] }> }
    expect(parsed.backends.y?.variants).toEqual([])
    expect('variants' in parsed.backends['x-cli']!).toBe(false)
    expect('variants' in parsed).toBe(false)
  })
})

describe('D119 Phase 1 — readAgentCapabilities (the real handshake reader)', () => {
  it('declared false is reported as false — never dropped, never turned into "absent"', () => {
    expect(readAgentCapabilities({ agentCapabilities: { promptCapabilities: { image: false }, sessionCapabilities: {} } }))
      .toEqual({ plan: false, compaction: false, image: false, systemPrompt: false })
  })

  it('mutation ②: an agent that declares nothing yields NO new keys (undeclared must not read as "unsupported")', () => {
    expect(readAgentCapabilities({ agentCapabilities: {} })).toEqual({ plan: false, compaction: false })
    expect(readAgentCapabilities({})).toEqual({ plan: false, compaction: false })
    expect(readAgentCapabilities(undefined)).toEqual({ plan: false, compaction: false })
  })

  it('mutation ③: image and mcpHttp are independent — one may be true while the other is false', () => {
    expect(readAgentCapabilities({ agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: false } } }))
      .toEqual({ plan: false, compaction: false, image: true, mcpHttp: false })
  })

  it('mutation ⑤: mcpCapabilities.http is only recorded as a boolean — reading it has no other effect', () => {
    expect(readAgentCapabilities({ agentCapabilities: { mcpCapabilities: { http: false } } })).toEqual({ plan: false, compaction: false, mcpHttp: false })
    expect(readAgentCapabilities({ agentCapabilities: { mcpCapabilities: { http: true, sse: false } } })).toEqual({ plan: false, compaction: false, mcpHttp: true })
  })

  it('a non-boolean value is ignored rather than coerced (no "false" string, no 0)', () => {
    expect(readAgentCapabilities({ agentCapabilities: { promptCapabilities: { image: 'false' }, mcpCapabilities: { http: 0 } } })).toEqual({ plan: false, compaction: false })
  })

  it('systemPrompt is present (true or false) exactly when sessionCapabilities itself was stated', () => {
    expect(readAgentCapabilities({ agentCapabilities: { sessionCapabilities: { systemPrompt: {} } } })).toMatchObject({ systemPrompt: true })
    expect(readAgentCapabilities({ agentCapabilities: { sessionCapabilities: { list: {} } } })).toMatchObject({ systemPrompt: false })
    expect('systemPrompt' in readAgentCapabilities({ agentCapabilities: { promptCapabilities: {} } })).toBe(false)
  })
})
