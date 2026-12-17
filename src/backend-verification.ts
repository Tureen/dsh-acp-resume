/** Session-free checks for built-in backends. @module acp-resume/backend-verification */
import { homedir } from 'node:os'
import { resultWithin, type Verification } from './backend-readiness.js'
import { AcpConnectionError, openAcpConnection } from './connection.js'
import { openCodexConnection } from './connection-codex.js'
import { isAuthFailure } from './failure-class.js'
import { parseServiceVersionMismatch } from './start-error.js'
import type { BackendSpec } from './pool.js'
import type { SessionChoices } from './chat-options.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function modelId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

/** Read all pages before inferring a default; never select a model by catalog order.
 * Optionally collects the visible text-capable model catalog into {@link SessionChoices} (2.1.7 Codex Bot model picker). */
async function advertisedModel(
  list: (cursor?: string) => Promise<unknown>,
  requested: string | undefined,
  signal: AbortSignal,
  collectChoices = false,
): Promise<{ readonly selected?: { id: string; label?: string }; readonly choices?: SessionChoices }> {
  const defaults = new Map<string, string | undefined>()
  const catalogOptions: { readonly value: string; readonly name: string }[] = []
  const seenModels = new Set<string>()
  const effortByModel: Record<string, { readonly current: string; readonly options: readonly { readonly value: string; readonly name: string }[] }> = {}
  const cursors = new Set<string>()
  let matchedExplicit: { id: string; label?: string } | undefined
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    signal.throwIfAborted()
    const response = record(await resultWithin(list(cursor), signal))
    const data = response?.['data']
    if (!Array.isArray(data)) throw new Error('Invalid Codex model list')
    for (const item of data) {
      const model = record(item)
      if (model === undefined) continue
      const label = modelId(model['displayName']) ? model['displayName'] : undefined
      const slug = model['model']
      const modalities = model['inputModalities']
      const textCapable = modalities === undefined || (Array.isArray(modalities) && modalities.includes('text'))
      if (collectChoices && model['hidden'] !== true && textCapable && modelId(slug) && !seenModels.has(slug)) {
        seenModels.add(slug)
        catalogOptions.push({ value: slug, name: label ?? slug })
        const rawEfforts = model['supportedReasoningEfforts']
        if (Array.isArray(rawEfforts)) {
          const effortOpts = rawEfforts.flatMap(entry => {
            if (typeof entry === 'string' && entry.trim() !== '') return [{ value: entry.trim(), name: entry.trim() }]
            const obj = record(entry)
            const val = obj?.['reasoningEffort'] ?? obj?.['value'] ?? obj?.['id']
            if (typeof val === 'string' && val.trim() !== '') {
              const name = typeof obj?.['label'] === 'string' && obj['label'].trim() !== '' ? obj['label'].trim() : val.trim()
              return [{ value: val.trim(), name }]
            }
            return []
          })
          if (effortOpts.length > 0) {
            const defEff = typeof model['defaultReasoningEffort'] === 'string' && model['defaultReasoningEffort'].trim() !== ''
              ? model['defaultReasoningEffort'].trim()
              : effortOpts[0]!.value
            effortByModel[slug] = { current: defEff, options: effortOpts }
          }
        }
      }
      if (requested !== undefined) {
        // Keep explicitly configured models working by either canonical slug or catalog id.
        if (matchedExplicit === undefined && (model['model'] === requested || model['id'] === requested)) {
          matchedExplicit = { id: requested, label }
          if (!collectChoices) return { selected: matchedExplicit }
        }
        continue
      }
      if (model['isDefault'] === true && model['hidden'] === false && modelId(slug) && textCapable) {
        // `model`, not the picker `id`, is the slug accepted by thread/start.
        defaults.set(slug, label)
      }
    }
    const next = response?.['nextCursor']
    if (next === undefined || next === null) {
      const selected = requested !== undefined
        ? matchedExplicit
        : (() => {
            const id = defaults.size === 1 ? defaults.keys().next().value : undefined
            return id === undefined ? undefined : { id, label: defaults.get(id) }
          })()
      const choices: SessionChoices | undefined = collectChoices && catalogOptions.length > 0
        ? {
            model: { current: selected?.id ?? '', options: catalogOptions },
            ...(Object.keys(effortByModel).length > 0 ? { effortByModel } : {}),
          }
        : undefined
      return {
        ...(selected === undefined ? {} : { selected }),
        ...(choices === undefined ? {} : { choices }),
      }
    }
    if (typeof next !== 'string' || next.length === 0 || cursors.has(next)) break
    cursors.add(next)
    cursor = next
  }
  throw new Error('Codex model-list pagination did not finish')
}

/** On-demand Codex `model/list` catalog probe (2.1.7: populates Bot creation model dropdown for `model-required` Codex). */
export async function probeCodexChoices(
  spec: BackendSpec,
  signal: AbortSignal,
): Promise<SessionChoices | undefined> {
  if (spec.protocol !== 'codex') return undefined
  const base = { ...spec.specBase, cwd: homedir(), onError: undefined, disposeGraceMs: 250, disposeEofGraceMs: 250 }
  const connection = await openCodexConnection(base, { mode: 'probe' }, signal)
  try {
    const { choices } = await advertisedModel(connection.listModels, undefined, signal, true)
    return choices
  } finally {
    await connection.dispose().catch(() => {})
  }
}

/** Initialize only by default; when `options.probeCatalog` is set and the agent advertises `session/delete`,
 * also performs a best-effort minimal `session/new` + `session/delete` to capture `configOptions` (D123). */
export async function verifyBackend(
  spec: BackendSpec,
  signal: AbortSignal,
  onFailure?: (stage: string, category: string) => void,
  options?: { readonly probeCatalog?: boolean },
): Promise<Verification> {
  const base = { ...spec.specBase, cwd: homedir(), onError: undefined, disposeGraceMs: 250, disposeEofGraceMs: 250 }
  try {
    if (spec.protocol !== 'codex') {
      const connection = await openAcpConnection(base, { mode: 'probe', ...(options?.probeCatalog === true ? { probeCatalog: true } : {}) }, signal)
      // Read identity, capabilities and any probed catalog choices before disposing.
      const { agentInfo, agentCapabilities, sessionChoices } = connection
      await connection.dispose()
      // Generic ACP initialize advertises methods, not current login status.
      return {
        status: 'ready',
        ...(agentInfo === undefined ? {} : { agentInfo }),
        ...(agentCapabilities === undefined ? {} : { agentCapabilities }),
        ...(sessionChoices === undefined ? {} : { choices: sessionChoices }),
      }
    }
    const connection = await openCodexConnection(base, { mode: 'probe' }, signal)
    try {
      signal.throwIfAborted()
      const report = record(await resultWithin(connection.readAccount(), signal))
      const requiresAuth = report?.['requiresOpenaiAuth']
      const account = report?.['account']
      if (typeof requiresAuth !== 'boolean' || (account != null && typeof record(account)?.['type'] !== 'string')) {
        return { status: 'handshake-failed' }
      }
      if (account == null) {
        if (requiresAuth) return { status: 'login-required' }
        // Custom providers can report neither an account nor an auth requirement.
        // A static catalog cannot establish their readiness for automatic dispatch.
        if (spec.automatic === true) return { status: 'handshake-failed' }
      }

      const explicit = spec.codex?.model
      const readDefaults = async () => record(record(await resultWithin(connection.readConfig(), signal))?.['config'])
      let config: Record<string, unknown> | undefined
      let requested = explicit
      if (explicit === undefined) {
        signal.throwIfAborted()
        config = await readDefaults()
        if (!config) return { status: 'handshake-failed' }
        const configured = config['model']
        if (configured != null) {
          if (typeof configured !== 'string') return { status: 'handshake-failed' }
          requested = configured
        }
      }
      const unavailable = explicit === undefined ? 'model-required' : 'model-override-unavailable'
      if (requested !== undefined && !modelId(requested)) return { status: unavailable }
      const { selected, choices } = await advertisedModel(connection.listModels, requested, signal, options?.probeCatalog === true)
      if (explicit !== undefined) {
        // Admission already used the explicit selection. An optional display read cannot veto it.
        try { config = await readDefaults() } catch { /* leave backend defaults unreported */ }
      }
      const actual = explicit === undefined ? selected?.id : modelId(config?.model) ? config.model : undefined
      const effort = config?.model_reasoning_effort
      const reported = {
        ...(actual && { model: actual }),
        ...(actual && actual === selected?.id && selected.label && { modelName: selected.label }),
        ...(modelId(effort) && { effort }),
      }
      const observation = reported.model || reported.effort ? { reported } : {}
      const catalog = choices !== undefined ? { choices } : {}
      return selected
        ? { status: 'ready', model: selected.id, ...observation, ...catalog }
        : { status: unavailable, ...observation, ...catalog }
    } finally {
      await connection.dispose()
    }
  } catch (error) {
    if (spec.protocol !== 'codex') {
      const mismatch = parseServiceVersionMismatch(error)
      if (mismatch !== undefined) {
        return {
          status: 'service-version-mismatch',
          ...(mismatch.cliVersion === undefined ? {} : { cliVersion: mismatch.cliVersion }),
          ...(mismatch.serviceVersion === undefined ? {} : { serviceVersion: mismatch.serviceVersion }),
        }
      }
      if (
        (error instanceof AcpConnectionError && error.category === 'protocol' && error.jsonRpcCode === -32000)
        || isAuthFailure(error)
      ) {
        return { status: 'login-required' }
      }
    }
    // Only structured failure facts belong in the logger, not child output or RPC data.
    if (!signal.aborted || signal.reason?.name === 'TimeoutError') {
      if (error instanceof AcpConnectionError) onFailure?.(error.stage, error.category)
      else onFailure?.('verification', signal.aborted ? 'timeout' : 'unknown')
    }
    return { status: 'handshake-failed' }
  }
}
