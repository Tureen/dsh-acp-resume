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
 * Memory is bounded per block kind; whatever the bounds drop is reported as
 * `truncated`. Binary content (image/audio data, resource blobs) stays in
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

/** One step of an itemized plan. */
export interface PlanEntry {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
  readonly priority?: 'high' | 'medium' | 'low'
}

/** The agent's plan as last reported; `removed` withdraws the plan with that id. */
export type TurnPlan =
  | { readonly type: 'items'; readonly planId?: string; readonly entries: readonly PlanEntry[] }
  | { readonly type: 'markdown'; readonly planId: string; readonly content: string }
  | { readonly type: 'file'; readonly planId: string; readonly uri: string }
  | { readonly type: 'removed'; readonly planId: string }

/** Context-window usage as last reported. */
export interface TurnUsage {
  readonly used: number
  readonly size: number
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
  | { readonly kind: 'compaction'; readonly seq: number; readonly compactionId: string; readonly text?: string; readonly status?: string; readonly error?: string }
  | { readonly kind: 'info'; readonly seq: number; readonly title?: string; readonly updatedAt?: string }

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
  readonly title?: string
  readonly toolKind?: ToolKindName
  readonly name?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly content?: readonly ToolContent<C>[]
  readonly locations?: readonly ToolLocation[]
}

/**
 * One block of a turn, in event order. `truncated` marks a text or thought
 * block whose oldest characters were dropped. `C` is the content item type:
 * {@link TurnContentBlock} in memory, the log's binary-free form on disk.
 */
export type TurnBlock<C = TurnContentBlock> =
  | { readonly kind: 'text'; readonly text: string; readonly truncated?: true }
  | { readonly kind: 'thought'; readonly text: string; readonly truncated?: true }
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

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type TextBlock = Mutable<Extract<TurnBlock, { kind: 'text' | 'thought' }>>
type CompactionBlock = Mutable<Extract<TurnBlock, { kind: 'compaction' }>>
type InternalBlock = TextBlock | Extract<TurnBlock, { kind: 'content' }> | Mutable<ToolBlock> | CompactionBlock

const PATCHABLE = ['title', 'toolKind', 'name', 'rawInput', 'rawOutput', 'content', 'locations'] as const

/** Keep the last `max` UTF-16 units without starting on a lone low surrogate. */
function tail(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(-max)
  const first = cut.charCodeAt(0)
  return first >= 0xdc00 && first <= 0xdfff ? cut.slice(1) : cut
}

/** One in-flight turn's blocks, plan, and usage, folded from its events. */
export class TurnTimeline {
  private readonly blocks: InternalBlock[] = []
  private readonly tools = new Map<string, Mutable<ToolBlock>>()
  private readonly compactions = new Map<string, CompactionBlock>()
  /** Tool calls dropped by {@link HEAVY_BLOCK_MAX}; their later updates are ignored instead of re-creating a partial call. */
  private readonly droppedTools = new Set<string>()
  private heavy = 0
  private lossy = false
  private plan?: TurnPlan
  private usage?: TurnUsage

  /** Fold one event. Returns whether the visible state changed. */
  apply(event: TurnEvent): boolean {
    switch (event.kind) {
      case 'text': return this.appendText('text', event.text, TEXT_BLOCK_MAX)
      case 'thought': return this.appendText('thought', event.text, THOUGHT_BLOCK_MAX)
      // The prompt is the turn record's `message`; an agent's echo of it is not a block.
      case 'user_text': return false
      case 'content':
        if (event.source === 'user') return false
        this.pushHeavy({ kind: 'content', source: event.source, block: event.block })
        return true
      case 'tool_call': return this.announceTool(event)
      case 'tool_update': return this.patchTool(event.toolCallId, event.patch)
      case 'plan': this.plan = event.plan; return true
      case 'usage': {
        const { used, size, cost } = event
        this.usage = { used, size, ...(cost === undefined ? {} : { cost }) }
        return true
      }
      case 'compaction': return this.applyCompaction(event)
      // Session-level metadata (title); not part of the turn's blocks.
      case 'info': return false
    }
  }

  /** A copy of the current state; later events never change a returned snapshot. */
  snapshot(): TurnSnapshot {
    let truncated = this.lossy
    const blocks = this.blocks.map((block): TurnBlock => {
      if (block.kind !== 'text' && block.kind !== 'thought') return { ...block }
      const max = block.kind === 'text' ? TEXT_BLOCK_MAX : THOUGHT_BLOCK_MAX
      const text = tail(block.text, max)
      const cut = block.truncated === true || text.length < block.text.length
      if (cut) truncated = true
      return { kind: block.kind, text, ...(cut ? { truncated: true as const } : {}) }
    })
    return {
      blocks,
      truncated,
      ...(this.plan === undefined ? {} : { plan: this.plan }),
      ...(this.usage === undefined ? {} : { usage: this.usage }),
    }
  }

  private appendText(kind: 'text' | 'thought', text: string, max: number): boolean {
    if (text === '') return false
    const last = this.blocks.at(-1)
    if (last?.kind === kind) {
      last.text += text
      // Trim at twice the cap so a long stream costs amortized O(1) per chunk.
      if (last.text.length > 2 * max) { last.text = tail(last.text, max); last.truncated = true }
      return true
    }
    const block: TextBlock = { kind, text }
    if (text.length > 2 * max) { block.text = tail(text, max); block.truncated = true }
    this.blocks.push(block)
    return true
  }

  private pushHeavy(block: InternalBlock): void {
    if (this.heavy >= HEAVY_BLOCK_MAX) {
      const index = this.blocks.findIndex(candidate => candidate.kind === 'tool' || candidate.kind === 'content')
      const [dropped] = this.blocks.splice(index, 1)
      if (dropped?.kind === 'tool') { this.tools.delete(dropped.toolCallId); this.droppedTools.add(dropped.toolCallId) }
      this.heavy -= 1
      this.lossy = true
    }
    this.blocks.push(block)
    this.heavy += 1
  }

  private announceTool(fields: ToolCallFields): boolean {
    const { toolCallId } = fields
    const block: Mutable<ToolBlock> = { kind: 'tool', toolCallId, status: fields.status }
    for (const key of PATCHABLE) {
      if (fields[key] !== undefined) Object.assign(block, { [key]: fields[key] })
    }
    const existing = this.tools.get(toolCallId)
    if (existing !== undefined) {
      // A repeated announcement replaces the call's fields in place.
      for (const key of PATCHABLE) Reflect.deleteProperty(existing, key)
      Object.assign(existing, block)
      return true
    }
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
      block = { kind: 'tool', toolCallId, status: 'pending' }
      this.tools.set(toolCallId, block)
      this.pushHeavy(block)
    }
    if (patch.status !== undefined) block.status = patch.status
    for (const key of PATCHABLE) {
      if (!Object.hasOwn(patch, key)) continue
      const value = patch[key]
      if (value === null) Reflect.deleteProperty(block, key)
      else if (value !== undefined) Object.assign(block, { [key]: value })
    }
    return true
  }

  private applyCompaction(event: Extract<TurnEvent, { kind: 'compaction' }>): boolean {
    let block = this.compactions.get(event.compactionId)
    if (block === undefined) {
      block = { kind: 'compaction', compactionId: event.compactionId, summary: '' }
      this.compactions.set(event.compactionId, block)
      this.blocks.push(block)
    }
    if (event.text !== undefined) block.summary = tail(block.summary + event.text, THOUGHT_BLOCK_MAX)
    if (event.status !== undefined) block.status = event.status
    if (event.error !== undefined) block.error = event.error
    return true
  }
}
