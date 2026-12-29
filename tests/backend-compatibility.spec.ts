import { describe, expect, it } from 'vitest'
import { backendCompatibility, backendSteerModeFor, parseBackendVersion, type KnownBackendKind } from '../src/backend-compatibility.ts'

const KIRO_RANGE = '>=2.36.0 <2.38.0 || >=3.0.0'
const CODEX_RANGE = '>=0.154.0'

// Ranges are evidence about the lower bound only ("verified from this release"); nothing is capped at
// the top, so a CLI upgrade never flags a user as unverified. The one retained upper bound is the
// 2.x window of the retired kiro V2 engine line, which ended where 2.38 began.
const cases: readonly {
  readonly kind: KnownBackendKind
  readonly range: string
  readonly within: readonly string[]
  readonly outside: readonly string[]
}[] = [
  {
    kind: 'kiro-v2', range: KIRO_RANGE,
    within: ['2.36.0', '2.37.0', '2.37.1', '2.37.2', '3.0.0', '3.2.1', '3.5.0', '3.6.0', '3.7.0', '3.99.0', '4.0.0'],
    outside: ['2.35.9', '2.38.0', '2.99.0'],
  },
  {
    kind: 'kiro-v3', range: KIRO_RANGE,
    within: ['2.36.0', '2.37.1', '2.37.10', '3.0.0', '3.5.0', '3.6.0', '3.6.12', '3.7.0', '3.99.0', '4.0.0'],
    outside: ['2.35.9', '2.38.0', '2.99.0'],
  },
  {
    kind: 'codex', range: CODEX_RANGE,
    within: ['0.154.0', '0.160.0', '0.171.0', '0.171.1', '0.171.10', '0.172.0', '1.0.0'],
    outside: ['0.153.99', '0.153.100'],
  },
  {
    kind: 'agy', range: '>=1.5.15',
    within: ['1.5.15', '1.5.18', '1.5.20', '1.6.0', '2.0.0'],
    outside: ['1.5.14', '1.5.10', '1.5.4', '1.5.3', '1.4.99'],
  },
  {
    kind: 'lingee', range: '>=0.2.6',
    within: ['0.2.6', '0.2.7', '0.3.0', '1.0.0'],
    outside: ['0.2.5', '0.1.7', '0.0.1'],
  },
]

describe('backendCompatibility', () => {
  it.each(cases)('admits $kind from the verified lower bound upward, with no upper cap', ({ kind, range, within, outside }) => {
    for (const version of within) expect(backendCompatibility(kind, version)).toEqual({ supported: true, range })
    for (const version of outside) expect(backendCompatibility(kind, version)).toEqual({ supported: false, range })
  })

  it.each(['0.160', '0.0160.0', '0.154.0-rc.1', '0.160.0.1', 'codex-cli 0.160.0', ''])('does not classify %j as a supported release', (version) => {
    expect(backendCompatibility('codex', version)).toEqual({ supported: false, range: CODEX_RANGE })
  })

  it('admits prereleases strictly above the verified lower bound (D125) while keeping prereleases of the lower bound outside', () => {
    expect(backendCompatibility('codex', '0.160.0-rc.1')).toEqual({ supported: true, range: CODEX_RANGE })
    expect(backendCompatibility('codex', '0.160.0+custom.1')).toEqual({ supported: true, range: CODEX_RANGE })
    expect(backendCompatibility('lingee', '0.2.7-rc.1')).toEqual({ supported: true, range: '>=0.2.6' })
    expect(backendCompatibility('lingee', '0.2.6-rc.1')).toEqual({ supported: false, range: '>=0.2.6' })
  })

  it('admits a well-formed release above the last verified one (0.160.0 is a plain release, not a cap)', () => {
    expect(backendCompatibility('codex', '0.160.0')).toEqual({ supported: true, range: CODEX_RANGE })
  })

  it('allows a conventional v prefix and compares numeric components', () => {
    expect(backendCompatibility('agy', 'v1.5.15').supported).toBe(true)
    expect(backendCompatibility('agy', 'v1.5.10').supported).toBe(false)
    expect(backendCompatibility('agy', '1.5.10000000000000000').supported).toBe(true)
    // Numeric component comparison still holds (1.50.0 > 1.5.x) and, with no cap, a far-future release is admitted.
    expect(backendCompatibility('agy', '1.50.0').supported).toBe(true)
    expect(backendCompatibility('agy', '1.5.14-rc.1').supported).toBe(false)
    expect(backendCompatibility('agy', '1.5.15-rc.1').supported).toBe(false)
    expect(backendCompatibility('agy', '1.6.0-rc.1').supported).toBe(true)
  })
})

describe('parseBackendVersion', () => {
  it.each([
    ['kiro-cli 2.37.1\n', '2.37.1'],
    ['warning: startup option includes 12.13.14\r\n kiro-cli 3.5.0\r\n', '3.5.0'],
    ['codex-cli 0.171.0', '0.171.0'],
    ['agy version v1.5.12', '1.5.12'],
    ['Antigravity CLI 1.5.9', '1.5.9'],
    ['lingee-cli 0.2.6\n', '0.2.6'],
    ['1.5.14\n', '1.5.14'],
    ['codex-cli 0.172.0-alpha.1+git.012', '0.172.0-alpha.1+git.012'],
    ['kiro-cli v3.5.0\n3.5.0', '3.5.0'],
  ])('extracts a complete version line from %j', (output, expected) => {
    expect(parseBackendVersion(output)).toBe(expected)
  })

  it.each([
    '',
    'cannot start kiro-cli 2.37.1',
    'codex-cli 0.160.0 extra text',
    'wrapper version 0.160.0',
    'codex-cli 0.160',
    'codex-cli 0.160.0-rc.01',
    'codex-cli 0.160.0+bad..id',
    'codex-cli 0.0160.0',
    'codex-cli 0.160.0\n0.161.0',
  ])('does not take an ambiguous or malformed version from %j', (output) => {
    expect(parseBackendVersion(output)).toBeUndefined()
  })
})

describe('backendSteerModeFor (D51)', () => {
  it('reports kiro-cli as supported on the ext transport with no version gate', () => {
    const resolve = backendSteerModeFor('kiro-cli', 'acp')
    expect(resolve).toBeTypeOf('function')
    // Same answer before and after the CLI is probed: the private request exists across the whole range.
    expect(resolve!(undefined)).toBe('ext')
    expect(resolve!('2.36.0')).toBe('ext')
    expect(resolve!('3.6.0')).toBe('ext')
  })

  it('keeps agy on prompt-handoff from 1.5.0, unsupported below, and unknown before the probe', () => {
    const resolve = backendSteerModeFor('agy', 'acp')!
    expect(resolve(undefined)).toBeUndefined()
    expect(resolve('1.5.0')).toBe('prompt-handoff')
    expect(resolve('1.5.18')).toBe('prompt-handoff')
    expect(resolve('1.4.9')).toBe('unsupported')
  })

  it('reports codex as supported on the ext transport (D206) and leaves custom ACP commands undefined', () => {
    const codexResolve = backendSteerModeFor('codex', 'codex')
    expect(codexResolve).toBeTypeOf('function')
    expect(codexResolve!(undefined)).toBe('ext')
    expect(codexResolve!('0.170.0')).toBe('ext')
    expect(backendSteerModeFor(undefined, 'acp')).toBeUndefined()
    // Any `protocol: codex` backend speaks native `turn/steer` regardless of command name (D206).
    expect(backendSteerModeFor('kiro-cli', 'codex')?.(undefined)).toBe('ext')
  })
})
