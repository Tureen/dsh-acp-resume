/**
 * Protocol-agnostic structured turn events (D58 Step 1) and the fold that
 * turns them into one turn's ordered blocks. A connection maps its wire
 * updates (ACP `session/update` today; Codex items in Step 5) into
 * {@link TurnEvent}s numbered from 1 per turn and hands them to the caller's
 * {@link TurnEventSink}; nothing here names a wire protocol.
 * {@link TurnTimeline} is the in-memory state of the in-flight turn, shared by
 * the turn log (written at settlement) and the live buffer (read by viewers):
 * adjacent text or thought merges in place, a tool update patches its call by
 * `toolCallId` (absent field = unchanged, `null` = cleared, `content` and
 * `locations` replaced whole), plan and usage keep only their latest value.
 * A tool block is stamped `startedAt` when the call first arrives and
 * `endedAt` when its status turns `completed` or `failed`; a thought block
 * is stamped `startedAt` at its first chunk and `endedAt` when the next block
 * arrives or {@link TurnTimeline.settle} runs (D59; epoch ms, the fold's
 * clock). Memory is bounded per block kind, including
 * {@link TOOL_CONTENT_MAX} characters of each tool call's content; whatever
 * the bounds drop is reported as `truncated`. Binary content (image/audio data, resource blobs) stays in
 * memory for live viewers; the turn log strips it before writing.
 *
 * @module dsh-acp-resume/turn-events
 */

/** A tool call's lifecycle state. */
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/** What a tool call does (the ACP `ToolKind` vocabulary; other protocols map into it). */
export type ToolKindName = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other'

/** One content item. Field names follow ACP; binary payloads (`data`, `blob`) are base64. */
export type TurnContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string; readonly uri?: string }
  | { readonly type: 'audio'; readonly mimeType: string; readonly data: string }
  | { readonly type: 'resource_link'; readonly uri: string; readonly name: string; readonly title?: string; readonly description?: string; readonly mimeType?: string; readonly size?: number }
  | { readonly type: 'resource'; readonly uri: string; readonly mimeType?: string; readonly text?: string; readonly blob?: string }

/** A file location a tool call touches. */
export interface ToolLocation {
  readonly path: string
  readonly line?: number
}

/**
 * One item of a tool call's output. `diff` matches the official `DiffHunk`
 * (`oldText: null` = a new file); `terminal` names a terminal by id, with its
 * text when the protocol delivers it inline.
 */
export type ToolContent<C = TurnContentBlock> =
  | { readonly type: 'content'; readonly block: C }
  | { readonly type: 'diff'; readonly path: string; readonly oldText: string | null; readonly newText: string }
  | { readonly type: 'terminal'; readonly terminalId: string; readonly output?: string }

/**
 * A change to an existing tool call. Absent = unchanged; `null` = cleared;
 * `content` and `locations` replace the whole collection.
 */
export interface ToolPatch {
  readonly status?: ToolStatus
  readonly title?: string | null
  readonly toolKind?: ToolKindName | null
  readonly name?: string | null
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly content?: readonly ToolContent[] | null
  readonly locations?: readonly ToolLocation[] | null
}

/** A plan entry's execution state. */
export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed'

/** A plan entry's priority hint. */
export type PlanEntryPriority = 'high' | 'medium' | 'low'

/** One step of an itemized plan. */
export interface PlanEntry {
  readonly content: string
  readonly status?: PlanEntryStatus
  readonly priority?: PlanEntryPriority
}

/** The agent's plan as last reported; `removed` withdraws the plan with that id. */
export type TurnPlan =
  | { readonly type: 'items'; readonly planId?: string; readonly entries: readonly PlanEntry[] }
  | { readonly type: 'markdown'; readonly planId: string; readonly content: string }
  | { readonly type: 'file'; readonly planId: string; readonly uri: string }
  | { readonly type: 'removed'; readonly planId: string }

/** Context-window usage as last reported (raw protocol numbers, never converted). */
export interface TurnUsage {
  readonly used: number
  readonly size: number
  readonly included?: number
  readonly remaining?: number
  readonly cost?: { readonly amount: number; readonly currency: string }
}

/** Fields of a newly announced tool call. */
export interface ToolCallFields {
  readonly toolCallId: string
  readonly status: ToolStatus
  readonly title?: string
  readonly toolKind?: ToolKindName
  readonly name?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly content?: readonly ToolContent[]
  readonly locations?: readonly ToolLocation[]
}

/**
 * One structured event of an in-flight turn. `seq` counts the turn's events
 * from 1. Message streams carry text as `text` / `thought` / `user_text`;
 * a non-text item in any of them arrives as `content` with its `source`.
 */
export type TurnEvent =
  | { readonly kind: 'text'; readonly seq: number; readonly text: string }
  | { readonly kind: 'thought'; readonly seq: number; readonly text: string }
  | { readonly kind: 'user_text'; readonly seq: number; readonly text: string }
  | { readonly kind: 'content'; readonly seq: number; readonly source: 'agent' | 'thought' | 'user'; readonly block: TurnContentBlock }
  | ({ readonly kind: 'tool_call'; readonly seq: number } & ToolCallFields)
  | { readonly kind: 'tool_update'; readonly seq: number; readonly toolCallId: string; readonly patch: ToolPatch }
  | { readonly kind: 'plan'; readonly seq: number; readonly plan: TurnPlan }
  | ({ readonly kind: 'usage'; readonly seq: number } & TurnUsage)
  | { readonly kind: 'compaction'; readonly seq: number; readonly compactionId: string; readonly summary?: string; readonly text?: string; readonly status?: string; readonly error?: string }
  | { readonly kind: 'info'; readonly seq: number; readonly title?: string; readonly summary?: string; readonly updatedAt?: string }

/** Receives a turn's events in arrival order; the pool passes its live chat object. */
export type TurnEventSink = ((event: TurnEvent) => void) | { receiveEvent(event: TurnEvent): void }

/** Deliver an event and contain observer failures: observation cannot change a turn. */
export function deliverEvent(sink: TurnEventSink, event: TurnEvent): void {
  try {
    if (typeof sink === 'function') sink(event)
    else sink.receiveEvent(event)
  } catch { /* Observation cannot change the outcome of a turn. */ }
}

/** A tool call as a block of the turn. */
export interface ToolBlock<C = TurnContentBlock> {
  readonly kind: 'tool'
  readonly toolCallId: string
  readonly status: ToolStatus
  /** Epoch ms the call first arrived (its `tool_call`, or an update for a call never announced). */
  readonly startedAt: number
  /** Epoch ms the status turned `completed` or `failed`; absent while the call runs. */
  readonly endedAt?: number
  /** The current `content` was cut to {@link TOOL_CONTENT_MAX} characters, keeping each string's tail. */
  readonly truncated?: true
  readonly title?: string
  readonly toolKind?: ToolKindName
  readonly name?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly content?: readonly ToolContent<C>[]
  readonly locations?: readonly ToolLocation[]
}

/**
 * Which end of a text or thought block was kept when truncated:
 * - `'tail'` (or legacy `true`): timeline kept the newest characters (head omitted).
 * - `'head'`: turn log kept the opening characters of the final answer (tail omitted).
 */
export type TextTruncation = true | 'head' | 'tail'

/**
 * One block of a turn, in event order. `truncated` marks a text or thought
 * block whose characters were capped (`'tail'` in memory / `'head'` in the
 * log; legacy records may hold `true`). A thought block carries epoch-ms
 * `startedAt` / `endedAt` like a tool block (D59): `endedAt` is stamped when
 * the next block of the turn arrives, or at settle for a thought still open
 * then; both are absent in records written before D59. `C` is the content
 * item type: {@link TurnContentBlock} in memory, the log's binary-free form on disk.
 */
export type TurnBlock<C = TurnContentBlock> =
  | { readonly kind: 'text'; readonly text: string; readonly truncated?: TextTruncation }
  | {
    readonly kind: 'thought'
    readonly text: string
    readonly truncated?: TextTruncation
    /** Epoch ms the thought's first chunk arrived. */
    readonly startedAt?: number
    /** Epoch ms the next block arrived (or the turn settled); absent while the thought is the last block of a running turn. */
    readonly endedAt?: number
  }
  | { readonly kind: 'content'; readonly source: 'agent' | 'thought'; readonly block: C }
  | ToolBlock<C>
  | { readonly kind: 'compaction'; readonly compactionId: string; readonly summary: string; readonly status?: string; readonly error?: string }

/** The turn's structured state at one moment: what a live frame and a turn record carry. */
export interface TurnSnapshot {
  readonly blocks: readonly TurnBlock[]
  /** Some block content was dropped by the memory bounds (oldest tool/content blocks, text heads). */
  readonly truncated: boolean
  readonly plan?: TurnPlan
  readonly usage?: TurnUsage
}

/** Characters (UTF-16 units) a text block keeps; the oldest are dropped first. */
export const TEXT_BLOCK_MAX = 64 * 1024
/** Characters a thought block keeps. */
export const THOUGHT_BLOCK_MAX = 32 * 1024
/** Tool and content blocks kept per turn; past it the oldest such block is dropped (text and thought are kept). */
export const HEAVY_BLOCK_MAX = 64
/**
 * Characters (UTF-16 units) of text one tool call's `content` (and each
 * top-level `content` block) keeps, summed over its text fields: content and
 * resource text, diff old/new text, terminal output. Binary payloads (kept
 * whole in memory, stripped by the log) and identifiers (paths, URIs, names)
 * do not count.
 */
export const TOOL_CONTENT_MAX = 16 * 1024
/** Characters (UTF-16 units) kept for any single string inside `rawInput` / `rawOutput`. */
export const RAW_STRING_MAX = 4 * 1024
/** Maximum serialized UTF-8 bytes kept for one `rawInput` or `rawOutput` value. */
export const RAW_VALUE_MAX_BYTES = 16 * 1024
/** Characters (UTF-16 units) kept for an execution-time error note (e.g. compaction error, MCP error message). */
export const ERROR_NOTE_MAX = 1024

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type TextBlock = Mutable<Extract<TurnBlock, { kind: 'text' | 'thought' }>>
type CompactionBlock = Mutable<Extract<TurnBlock, { kind: 'compaction' }>>
type InternalBlock = TextBlock | Extract<TurnBlock, { kind: 'content' }> | Mutable<ToolBlock> | CompactionBlock

const PATCHABLE = ['title', 'toolKind', 'name', 'rawInput', 'rawOutput', 'content', 'locations'] as const

/** Keep the first `max` UTF-16 units without ending on a lone high surrogate. */
export function head(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= 0) return ''
  const cut = text.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

/** Keep the last `max` UTF-16 units without starting on a lone low surrogate. */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= 0) return ''
  const cut = text.slice(-max)
  const first = cut.charCodeAt(0)
  return first >= 0xdc00 && first <= 0xdfff ? cut.slice(1) : cut
}

/** Decoded byte length of a base64 payload. */
export function base64Size(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(data.length * 3 / 4) - padding)
}

/**
 * Strip binary image/blob payloads from an arbitrary `rawInput` / `rawOutput`
 * tree without truncating ordinary strings (used as a disk-write safeguard in
 * `turn-log.ts`).
 */
export function stripRawBinary(value: unknown): { value: unknown; stripped: boolean } {
  let stripped = false
  const walk = (node: unknown, seen: Set<object>): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (seen.has(node)) return '[Circular]'
    seen.add(node)
    try {
      if (Array.isArray(node)) {
        let changed = false
        const out = node.map((item) => {
          const next = walk(item, seen)
          if (next !== item) changed = true
          return next
        })
        return changed ? out : node
      }
      const rec = node as Record<string, unknown>
      if (typeof rec['data'] === 'string' && typeof rec['mimeType'] === 'string' && rec['mimeType'].startsWith('image/')) {
        stripped = true
        return { 'image-ref': true, mimeType: rec['mimeType'], size: base64Size(rec['data']) }
      }
      let changed = false
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'blob' && typeof v === 'string') {
          stripped = true
          changed = true
          const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'] : 'application/octet-stream'
          out[k] = { 'image-ref': true, mimeType, size: base64Size(v) }
        } else {
          const next = walk(v, seen)
          if (next !== v) changed = true
          out[k] = next
        }
      }
      return changed ? out : node
    } finally {
      seen.delete(node)
    }
  }
  return { value: walk(value, new Set()), stripped }
}

/**
 * Bound a tool call's `rawInput` or `rawOutput` without breaking JSON
 * structure: strings over {@link RAW_STRING_MAX} keep their head, inline image
 * (`{ data, mimeType: 'image/*' }`) and `blob` payloads become compact
 * `{ 'image-ref': true, mimeType, size }` placeholders, and any value whose
 * serialized UTF-8 form still exceeds {@link RAW_VALUE_MAX_BYTES} collapses to
 * `{ truncated: true, bytes }`.
 */
export function capRawValue(value: unknown, maxString = RAW_STRING_MAX, maxBytes = RAW_VALUE_MAX_BYTES): { value: unknown; cut: boolean } {
  let cut = false
  const walk = (node: unknown, seen: Set<object>): unknown => {
    if (typeof node === 'string') {
      if (node.length <= maxString) return node
      cut = true
      return head(node, maxString)
    }
    if (node === null || typeof node !== 'object') return node
    if (seen.has(node)) {
      cut = true
      return '[Circular]'
    }
    seen.add(node)
    try {
      if (Array.isArray(node)) {
        let changed = false
        const out = node.map((item) => {
          const next = walk(item, seen)
          if (next !== item) changed = true
          return next
        })
        return changed ? out : node
      }
      const rec = node as Record<string, unknown>
      if (typeof rec['data'] === 'string' && typeof rec['mimeType'] === 'string' && rec['mimeType'].startsWith('image/')) {
        cut = true
        return { 'image-ref': true, mimeType: rec['mimeType'], size: base64Size(rec['data']) }
      }
      let changed = false
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'blob' && typeof v === 'string') {
          cut = true
          changed = true
          const mimeType = typeof rec['mimeType'] === 'string' ? rec['mimeType'] : 'application/octet-stream'
          out[k] = { 'image-ref': true, mimeType, size: base64Size(v) }
        } else {
          const next = walk(v, seen)
          if (next !== v) changed = true
          out[k] = next
        }
      }
      return changed ? out : node
    } finally {
      seen.delete(node)
    }
  }
  const walked = walk(value, new Set())
  let bytes: number
  try {
    const json = JSON.stringify(walked)
    bytes = json === undefined ? 0 : Buffer.byteLength(json)
  } catch {
    return { value: { truncated: true, bytes: 0 }, cut: true }
  }
  if (bytes > maxBytes) {
    return { value: { truncated: true, bytes }, cut: true }
  }
  return { value: walked, cut }
}

/** Text characters an item counts against {@link TOOL_CONTENT_MAX}. */
function textLength(item: ToolContent): number {
  switch (item.type) {
    case 'content': return item.block.type === 'text' ? item.block.text.length : item.block.type === 'resource' ? item.block.text?.length ?? 0 : 0
    case 'diff': return (item.oldText?.length ?? 0) + item.newText.length
    case 'terminal': return item.output?.length ?? 0
  }
}

/**
 * Cut a tool call's content to {@link TOOL_CONTENT_MAX} text characters. The
 * budget is spent from the last item backwards, each string keeping its tail;
 * a diff shares what is left between its new and old text. Items whose text
 * runs out stay, with empty strings, so paths and order survive.
 */
export function capToolContent(items: readonly ToolContent[], max = TOOL_CONTENT_MAX): { content: readonly ToolContent[]; cut: boolean } {
  let total = 0
  for (const item of items) total += textLength(item)
  if (total <= max) return { content: items, cut: false }
  let left = max
  const kept: ToolContent[] = new Array(items.length)
  for (let i = items.length - 1; i >= 0; --i) {
    const item = items[i]!
    if (item.type === 'diff') {
      const old = item.oldText ?? ''
      const newKeep = Math.min(item.newText.length, Math.max(Math.ceil(left / 2), left - old.length))
      const oldKeep = Math.min(old.length, left - newKeep)
      const newText = tail(item.newText, newKeep)
      const oldText = item.oldText === null ? null : tail(old, oldKeep)
      left -= newText.length + (oldText?.length ?? 0)
      kept[i] = { ...item, oldText, newText }
    } else if (item.type === 'terminal') {
      const output = item.output === undefined ? undefined : tail(item.output, left)
      left -= output?.length ?? 0
      kept[i] = output === undefined ? item : { ...item, output }
    } else if (item.block.type === 'text') {
      const text = tail(item.block.text, left)
      left -= text.length
      kept[i] = { type: 'content', block: { ...item.block, text } }
    } else if (item.block.type === 'resource' && item.block.text !== undefined) {
      const text = tail(item.block.text, left)
      left -= text.length
      kept[i] = { type: 'content', block: { ...item.block, text } }
    } else {
      kept[i] = item
    }
  }
  return { content: kept, cut: true }
}

const isTerminal = (status: ToolStatus): boolean => status === 'completed' || status === 'failed'

/** Same own keys holding identical values (`===`): one level only, since nested values are replaced, never edited. */
function sameFields(a: object, b: object): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => Object.hasOwn(b, key) && Reflect.get(a, key) === Reflect.get(b, key))
}

/** One in-flight turn's blocks, plan, and usage, folded from its events. */
export class TurnTimeline {
  private readonly blocks: InternalBlock[] = []
  private readonly tools = new Map<string, Mutable<ToolBlock>>()
  private readonly toolCuts = new Map<string, { content: boolean; rawInput: boolean; rawOutput: boolean }>()
  private readonly compactions = new Map<string, CompactionBlock>()
  /** Tool calls dropped by {@link HEAVY_BLOCK_MAX}; their later updates are ignored instead of re-creating a partial call. */
  private readonly droppedTools = new Set<string>()
  private heavy = 0
  private lossy = false
  private plan?: TurnPlan
  private usage?: TurnUsage
  /** Each internal block's copy in the last snapshot (D62): an unchanged block is handed out again by reference. */
  private readonly copies = new WeakMap<InternalBlock, TurnBlock>()

  /** @param clock - epoch-ms source for tool and thought timestamps; tests pass a fixed one. */
  constructor(private readonly clock: () => number = Date.now) {}

  /** Fold one event. Returns whether the visible state changed. */
  apply(event: TurnEvent): boolean {
    switch (event.kind) {
      case 'text': return this.appendText('text', event.text, TEXT_BLOCK_MAX)
      case 'thought': return this.appendText('thought', event.text, THOUGHT_BLOCK_MAX)
      // The prompt is the turn record's `message`; an agent's echo of it is not a block.
      case 'user_text': return false
      case 'content': {
        if (event.source === 'user') return false
        const { content, cut } = capToolContent([{ type: 'content', block: event.block }])
        const capped = (content[0] as Extract<ToolContent, { type: 'content' }>).block
        if (cut) this.lossy = true
        this.pushHeavy({ kind: 'content', source: event.source, block: capped })
        return true
      }
      case 'tool_call': return this.announceTool(event)
      case 'tool_update': return this.patchTool(event.toolCallId, event.patch)
      case 'plan': return this.applyPlan(event.plan)
      case 'usage': {
        const { used, size, included, remaining, cost } = event
        this.usage = {
          used,
          size,
          ...(included === undefined ? {} : { included }),
          ...(remaining === undefined ? {} : { remaining }),
          ...(cost === undefined ? {} : { cost: { ...cost } }),
        }
        return true
      }
      case 'compaction': return this.applyCompaction(event)
      // Session-level metadata (title); not part of the turn's blocks.
      case 'info': return false
    }
  }

  /**
   * A copy of the current state; later events never change a returned snapshot.
   * A block unchanged since the previous snapshot is the same object as there
   * (D62), so a consumer in this process can skip it by reference; a changed
   * block is a fresh copy. Copies are never mutated: the fold replaces nested
   * values (content, raw input/output) instead of editing them in place.
   */
  snapshot(): TurnSnapshot {
    let truncated = this.lossy
    const blocks = this.blocks.map((block): TurnBlock => {
      if (block.kind === 'tool' && block.truncated === true) truncated = true
      const previous = this.copies.get(block)
      let copy: TurnBlock
      if (block.kind !== 'text' && block.kind !== 'thought') {
        if (previous !== undefined && sameFields(previous, block)) return previous
        copy = { ...block }
      } else {
        const max = block.kind === 'text' ? TEXT_BLOCK_MAX : THOUGHT_BLOCK_MAX
        const text = tail(block.text, max)
        const cut = block.truncated !== undefined || text.length < block.text.length
        if (cut) truncated = true
        const flag = cut ? { truncated: 'tail' as const } : {}
        copy = block.kind === 'text'
          ? { kind: 'text', text, ...flag }
          : {
            kind: 'thought', text, ...flag,
            ...(block.startedAt === undefined ? {} : { startedAt: block.startedAt }),
            ...(block.endedAt === undefined ? {} : { endedAt: block.endedAt }),
          }
        if (previous !== undefined && sameFields(previous, copy)) return previous
      }
      this.copies.set(block, copy)
      return copy
    })
    return {
      blocks,
      truncated,
      ...(this.plan === undefined ? {} : { plan: this.plan }),
      ...(this.usage === undefined ? {} : { usage: this.usage }),
    }
  }

  /**
   * The turn has settled (D59): a thought still open gets `at` as its
   * `endedAt`. The pool calls it with the turn's settle time before the
   * record's snapshot.
   */
  settle(at: number = this.clock()): void {
    this.endThought(at)
  }

  private appendText(kind: 'text' | 'thought', text: string, max: number): boolean {
    if (text === '') return false
    const last = this.blocks.at(-1)
    if (last?.kind === kind) {
      last.text += text
      // Trim at twice the cap so a long stream costs amortized O(1) per chunk.
      if (last.text.length > 2 * max) { last.text = tail(last.text, max); last.truncated = 'tail' }
      return true
    }
    const block: TextBlock = kind === 'thought' ? { kind, text, startedAt: this.clock() } : { kind, text }
    if (text.length > 2 * max) { block.text = tail(text, max); block.truncated = 'tail' }
    this.push(block)
    return true
  }

  /**
   * Append a new block. A thought it follows has ended (D59): events that add
   * no block (plan, usage, session info, the user echo, an update to an
   * earlier tool call) leave a running thought open.
   */
  private push(block: InternalBlock): void {
    this.endThought(this.clock())
    this.blocks.push(block)
  }

  /** Stamp `endedAt` on the last block when it is a thought not yet ended. */
  private endThought(at: number): void {
    const last = this.blocks.at(-1)
    if (last?.kind === 'thought' && last.endedAt === undefined) last.endedAt = at
  }

  private pushHeavy(block: InternalBlock): void {
    if (this.heavy >= HEAVY_BLOCK_MAX) {
      const index = this.blocks.findIndex(candidate => candidate.kind === 'tool' || candidate.kind === 'content')
      const [dropped] = this.blocks.splice(index, 1)
      if (dropped?.kind === 'tool') {
        this.tools.delete(dropped.toolCallId)
        this.toolCuts.delete(dropped.toolCallId)
        this.droppedTools.add(dropped.toolCallId)
      }
      this.heavy -= 1
      this.lossy = true
    }
    this.push(block)
    this.heavy += 1
  }

  /** Set the status; entering `completed` / `failed` stamps `endedAt` once, leaving them clears it. */
  private setStatus(block: Mutable<ToolBlock>, status: ToolStatus): void {
    block.status = status
    if (!isTerminal(status)) Reflect.deleteProperty(block, 'endedAt')
    else if (block.endedAt === undefined) block.endedAt = this.clock()
  }

  private cutsFor(toolCallId: string): { content: boolean; rawInput: boolean; rawOutput: boolean } {
    let cuts = this.toolCuts.get(toolCallId)
    if (cuts === undefined) {
      cuts = { content: false, rawInput: false, rawOutput: false }
      this.toolCuts.set(toolCallId, cuts)
    }
    return cuts
  }

  private syncToolTruncated(block: Mutable<ToolBlock>): void {
    const cuts = this.toolCuts.get(block.toolCallId)
    if (cuts !== undefined && (cuts.content || cuts.rawInput || cuts.rawOutput)) block.truncated = true
    else Reflect.deleteProperty(block, 'truncated')
  }

  /** Set (or with `null`, clear) one patchable field; `content`, `rawInput` and `rawOutput` are capped on the way in. */
  private setField(block: Mutable<ToolBlock>, key: typeof PATCHABLE[number], value: unknown): void {
    if (value === undefined) return
    if (value === null) {
      Reflect.deleteProperty(block, key)
      if (key === 'content' || key === 'rawInput' || key === 'rawOutput') {
        this.cutsFor(block.toolCallId)[key] = false
        this.syncToolTruncated(block)
      }
      return
    }
    if (key === 'content') {
      const { content, cut } = capToolContent(value as readonly ToolContent[])
      block.content = content
      this.cutsFor(block.toolCallId).content = cut
      this.syncToolTruncated(block)
      return
    }
    if (key === 'rawInput' || key === 'rawOutput') {
      const { value: capped, cut } = capRawValue(value)
      block[key] = capped
      this.cutsFor(block.toolCallId)[key] = cut
      this.syncToolTruncated(block)
      return
    }
    Object.assign(block, { [key]: value })
  }

  private announceTool(fields: ToolCallFields): boolean {
    const { toolCallId } = fields
    const existing = this.tools.get(toolCallId)
    // A repeated announcement replaces the call's fields in place and keeps its start time.
    const block: Mutable<ToolBlock> = existing ?? { kind: 'tool', toolCallId, status: fields.status, startedAt: this.clock() }
    if (existing !== undefined) {
      for (const key of PATCHABLE) Reflect.deleteProperty(existing, key)
      this.toolCuts.delete(toolCallId)
      Reflect.deleteProperty(existing, 'truncated')
    }
    for (const key of PATCHABLE) this.setField(block, key, fields[key])
    this.setStatus(block, fields.status)
    if (existing !== undefined) return true
    this.droppedTools.delete(toolCallId)
    this.tools.set(toolCallId, block)
    this.pushHeavy(block)
    return true
  }

  private patchTool(toolCallId: string, patch: ToolPatch): boolean {
    if (this.droppedTools.has(toolCallId)) return false
    let block = this.tools.get(toolCallId)
    if (block === undefined) {
      // An update for a call never announced still shows up, at its arrival position.
      block = { kind: 'tool', toolCallId, status: 'pending', startedAt: this.clock() }
      this.tools.set(toolCallId, block)
      this.pushHeavy(block)
    }
    if (patch.status !== undefined) this.setStatus(block, patch.status)
    for (const key of PATCHABLE) {
      if (Object.hasOwn(patch, key)) this.setField(block, key, patch[key])
    }
    return true
  }

  private applyPlan(plan: TurnPlan): boolean {
    if (plan.type === 'removed') {
      if (this.plan !== undefined && this.plan.type !== 'removed' && this.plan.planId !== undefined && this.plan.planId !== plan.planId) {
        return false
      }
      this.plan = { type: 'removed', planId: plan.planId }
      return true
    }
    this.plan = plan.type === 'items'
      ? { ...plan, entries: plan.entries.map(entry => ({ ...entry })) }
      : { ...plan }
    return true
  }

  private applyCompaction(event: Extract<TurnEvent, { kind: 'compaction' }>): boolean {
    let block = this.compactions.get(event.compactionId)
    if (block === undefined) {
      block = { kind: 'compaction', compactionId: event.compactionId, summary: '' }
      this.compactions.set(event.compactionId, block)
      this.push(block)
    }
    if (event.summary !== undefined) block.summary = tail(event.summary, THOUGHT_BLOCK_MAX)
    if (event.text !== undefined) block.summary = tail(block.summary + event.text, THOUGHT_BLOCK_MAX)
    if (event.status !== undefined) block.status = event.status
    if (event.error !== undefined) block.error = head(event.error, ERROR_NOTE_MAX)
    return true
  }
}
