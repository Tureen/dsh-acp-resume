/**
 * In-process Host Loopback MCP Bridge for D99 companion direct chats.
 *
 * Security & DoS hardening (incorporating D99 threat-model audit):
 * - Binds strictly to `127.0.0.1:0` (never `0.0.0.0` / `::`).
 * - Rejects ANY request carrying an `Origin` header (`403`, zero CORS headers)
 *   and validates `Host === 127.0.0.1:<port>` (`403`, blocks DNS rebinding).
 * - Rejects query-string tokens (exact path `/mcp` only) and non-`POST` methods (`405`).
 * - Explicit `ELECTRON_RUN_AS_NODE=1` in `McpServerStdio.env` so DSH Desktop's
 *   Electron binary runs the shim as Node rather than spawning a second GUI window.
 * - 256-bit constant-time Bearer token bound to `(chatId, ownerSessionId)` in memory
 *   only (D6), never echoed in logs or errors, revoked on close/purge/idle/dispose.
 * - Per-token single-flight guard + 5 s request timeout protect the Host from DoS.
 * - Records `initializedChats` ONLY after an authenticated MCP `initialize` request
 *   arrives from that chat's shim, catching backends that silently ignore `mcpServers`.
 *
 * @module dsh-acp-resume/main-context-bridge
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { McpServer } from '@agentclientprotocol/sdk'
import {
  MainContextArgError,
  MainContextUnavailableError,
  extractMainSessionItems,
  formatReadMainSession,
  formatSearchMainSession,
  type CleanedMainSessionItem,
  type MainSessionEventLike,
} from './main-context-reader.js'
import {
  GROUP_MCP_SERVER_NAME,
  buildGroupTrustedSummary,
  formatListGroupPeers,
  formatReadPeerTurns,
  formatReadRoomPosts,
  formatSearchGroup,
  parseReadPeerTurnsArgs,
  resolveGroupToolName,
  type GroupContextProvider,
  type GroupMcpToolNaming,
} from './bot-group-store.js'

/** MCP server name advertised to ACP agents for D99 companion chats. */
export const MAIN_SESSION_MCP_SERVER_NAME = 'dsh_main_session'
/** MCP server name advertised to ACP agents for D100 workbench group members. */
export const GROUP_CONTEXT_MCP_SERVER_NAME = GROUP_MCP_SERVER_NAME
/** Environment variable carrying the loopback bridge URL into the stdio shim. */
export const MAIN_CTX_URL_ENV = 'DSH_MAIN_CTX_URL'
/** Environment variable carrying the per-chat 256-bit capability token (never argv). */
export const MAIN_CTX_TOKEN_ENV = 'DSH_MAIN_CTX_TOKEN'

const MAX_REQUEST_BYTES = 64 * 1024
/** Maximum duration (ms) one Bridge tool call may spend reading a DSH session. */
export const MAIN_CONTEXT_READ_TIMEOUT_MS = 5_000

/** Maximum board overwrites allowed per member per turn (D101-C Rule 6). */
export const GROUP_BOARD_WRITES_PER_TURN = 2
/** Maximum long-term memory overwrites allowed per member per turn (D101-B). */
export const GROUP_MEMORY_WRITES_PER_TURN = 2
/** Maximum shared task mutations allowed per member per turn (D101-B). */
export const GROUP_TASK_WRITES_PER_TURN = 8
/** Maximum `ask_user` prompts allowed per member per turn (D155). */
export const GROUP_USER_ASKS_PER_TURN = 3

const GROUP_DOMAIN_TOOL_NAMES = new Set([
  'list_tasks',
  'create_task',
  'update_task',
  'delete_task',
  'list_boards',
  'read_board',
  'write_own_board',
  'write_own_memory',
  'propose_handoff',
  'claim_handoff',
  'decline_handoff',
  'ask_user',
])

/** MCP tool definitions exposed exclusively to D100/D101 group members (never companion chats). */
export const GROUP_CONTEXT_MCP_TOOLS = [
  {
    name: 'list_group_peers',
    description: 'List the current members of your ACP workbench group, including each peer\'s display name, chat_id, peer_cwd (working directory), and optional role_hint. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'read_room_posts',
    description: 'Read recent user posts and concise first-paragraph peer reply conclusions from your shared group room (max 8 KiB, nonce-fenced JSON data). Supports afterSeq (newer) and beforeSeq (older pagination); for a peer\'s full reply prose, call read_peer_turns. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        afterSeq: { type: 'integer', minimum: 0, description: 'Return room entries strictly after this sequence number.' },
        beforeSeq: { type: 'integer', minimum: 1, description: 'Return earlier room entries strictly before this sequence number (for paging backward).' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum number of room entries to return (default 20).' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'read_peer_turns',
    description: 'Read recent settled turn summaries of a specific peer in your group by peer name or chat_id (max 8 KiB). Returns peer_cwd so relative file paths can be disambiguated. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        peer: { type: 'string', minLength: 1, description: 'Peer display name or chat_id from list_group_peers.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum number of recent turns to return (default 5).' },
      },
      required: ['peer'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'search_group',
    description: 'Search posts and peer replies inside your current group room by case-insensitive plain substring (max 8 KiB). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'Case-insensitive plain substring to search within the group room.' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Maximum matching entries to return (default 10).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'list_tasks',
    description: 'List shared work items for your group (max 8 KiB per list page, sorted blocked -> doing -> todo -> done, nonce-fenced JSON data). Compact by default (active tasks include 160-char notes preview; in unfiltered lists done tasks omit notes/outcome and set has_notes/has_outcome, while status="done" includes 120-char outcome preview). Supports `offset` / `limit` pagination (`meta.next_offset` indicates more pages). Pass `id` (e.g. "T-7") to read ONE task with full `notes` and `outcome` (independent 9 KiB budget; clips long fields with `truncated_fields` if dual-maxed, never drops the task). Every task carries its current `version`: read it here before `update_task` / `delete_task`. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 2, maxLength: 32, description: 'Optional single task id (e.g. "T-7") to fetch full `notes` and `outcome` (also finds soft-deleted tasks).' },
        status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done'], description: 'Optional status filter.' },
        includeDeleted: { type: 'boolean', description: 'When true, also include soft-deleted tasks for audit.' },
        includeFullText: { type: 'boolean', description: 'When true, include full notes/outcome in list mode (still capped at 8 KiB; prefer `id` for one task).' },
        offset: { type: 'integer', minimum: 0, description: 'Optional 0-based start offset for paging large lists (use `meta.next_offset` from the previous page).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Optional max number of tasks to return in this page (still bounded by 8 KiB).' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'create_task',
    description: 'Create a shared group work item (any member may create; never wakes other bots). Hard limits (calls exceeding any limit are rejected, never silently truncated): title <= 120 chars, notes <= 2000 chars (put long briefs/specs on your own board or in a repo file and link it here), blockedReason <= 300 chars (required for "blocked"), outcome <= 1000 chars (required for "done"). The result returns the new task with its internal `id` (for tool calls only) and `version` (1). When referencing a task in human-facing room replies, always use its `title`, NEVER its internal id (such as T-1).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120, description: 'Concise task title (hard limit <= 120 chars; rejected if exceeded).' },
        status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done'], description: 'Initial status (default "todo").' },
        assignee: { type: 'string', description: 'Optional member display name or chat_id.' },
        notes: { type: 'string', maxLength: 2000, description: 'Optional progress or context notes (hard limit <= 2000 chars, rejected if exceeded; put longer briefs/specs on your own board or in a doc path).' },
        blockedReason: { type: 'string', maxLength: 300, description: 'Required when status is "blocked" (hard limit <= 300 chars; rejected if exceeded).' },
        blockedOn: { type: 'string', maxLength: 120, description: 'Optional blocker owner or prerequisite task ID (hard limit <= 120 chars, e.g. "user", peer name, or prerequisite task id "T-1").' },
        outcome: { type: 'string', maxLength: 1000, description: 'Required when status is "done" (hard limit <= 1000 chars; rejected if exceeded): conclusion and deliverable location.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'update_task',
    description: 'Update any shared group work item (status, assignee, notes, title; never wakes other bots). Hard limits (calls exceeding any limit are rejected, never silently truncated): title <= 120 chars, notes <= 2000 chars (put longer briefs on your own board or in a doc path), blockedReason <= 300 chars, outcome <= 1000 chars. Requires `expectedVersion`: read the current task list first and pass its current `version`. A stale version changes nothing and returns a conflict with the latest snapshot; re-read it and retry. When referencing a task in human-facing room replies, always use its `title`, NEVER its internal id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 2, description: 'Task id such as "T-1".' },
        title: { type: 'string', minLength: 1, maxLength: 120, description: 'Updated concise task title (hard limit <= 120 chars; rejected if exceeded).' },
        status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done'] },
        assignee: { type: ['string', 'null'], description: 'Peer display name/chat_id, or null to unassign.' },
        notes: { type: ['string', 'null'], maxLength: 2000, description: 'Updated notes (hard limit <= 2000 chars, rejected if exceeded; put longer details on your own board), or null to clear.' },
        blockedReason: { type: ['string', 'null'], maxLength: 300, description: 'Required when moving to "blocked" (hard limit <= 300 chars; rejected if exceeded).' },
        blockedOn: { type: ['string', 'null'], maxLength: 120, description: 'Optional blocker owner or prerequisite task ID (hard limit <= 120 chars, e.g. "user", peer name, or "T-1"), or null to clear.' },
        outcome: { type: ['string', 'null'], maxLength: 1000, description: 'Required when moving to "done" (hard limit <= 1000 chars; rejected if exceeded).' },
        expectedVersion: { type: 'integer', minimum: 1, description: 'Required optimistic lock: pass the task `version` from `list_tasks`. If you do not know the version, call `list_tasks` first; a version conflict response returns `actual_version` so you can retry.' },
      },
      required: ['id', 'expectedVersion'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'delete_task',
    description: 'Soft-delete a shared group work item (kept in audit trail; never wakes other bots). Requires `expectedVersion`: if you do not know the version, call `list_tasks` first; a version conflict response returns `actual_version` so you can retry.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 2, description: 'Task id such as "T-1".' },
        reason: { type: 'string', maxLength: 200, description: 'Optional short reason for deletion (<= 200 chars).' },
        expectedVersion: { type: 'integer', minimum: 1, description: 'Required optimistic lock: pass the task `version` from `list_tasks`. If you do not know the version, call `list_tasks` first; a version conflict response returns `actual_version` so you can retry.' },
      },
      required: ['id', 'expectedVersion'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'list_boards',
    description: 'List all member boards in your group (owner, current preview, done/pitfall counts, updated time). Every member owns one tiered board; everyone can read all boards. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'read_board',
    description: 'Read a member\'s tiered board (`current`, `done`, `pitfalls` in nonce-fenced JSON data, max 8 KiB; preserves `current` and trims oldest `done`/`pitfalls` first when over budget). Omit `bot` to read your own board. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', minLength: 1, description: 'Optional peer display name or chat_id; omit to read your own board.' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'write_own_board',
    description: 'Update YOUR OWN peer-facing group board (tiered compression — NEVER whole-board overwrite; parameter name is "text", NOT "content"). Hard limits (rejected if exceeded, never silently truncated): `text` <= 800 chars, `previousSummary` <= 120 chars. Writing `kind: "current"` (default) automatically compresses your previous `current` into a 1-line `done` item (oldest `done` items beyond 10 are evicted). Use `kind: "pitfall"` for durable gotchas peers must avoid. Conclusions and blockers only — tool/process logs are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 800, description: 'Required parameter (name is "text", NOT "content"): concise peer-facing conclusion, current state/blocker, or pitfall (hard limit <= 800 chars, rejected if exceeded; never tool-call logs).' },
        kind: { type: 'string', enum: ['current', 'pitfall'], description: 'Entry tier: "current" (default; demotes prior current to 1-line done) or "pitfall" (durable gotcha).' },
        previousSummary: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional 1-sentence summary (hard limit <= 120 chars) of your previous current entry when writing a new current entry.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'write_own_memory',
    description: 'Append ONE concise entry (<= 300 chars) to your cross-group long-term memory. Tiered: preferences/pitfalls persist; conclusions beyond 8 auto-condense to one line. Never rewrite the whole section. User-authored rules stay read-only and untouched; whole file must stay within 8 KiB UTF-8.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['preference', 'pitfall', 'conclusion'], description: 'Memory tier: "preference" (durable user/workflow habit, persists), "pitfall" (durable gotcha to avoid, persists), or "conclusion" (reusable takeaway; beyond 8 oldest auto-condense to one line).' },
        text: { type: 'string', minLength: 1, maxLength: 300, description: 'One concise durable takeaway (<= 300 chars). No file inventories, path lists, or tool traces.' },
        previousSummary: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional 1-line summary (<= 120 chars) used when condensing the oldest conclusion past 8.' },
      },
      required: ['kind', 'text'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'propose_handoff',
    description: 'Propose a structured handoff to ONE peer in your group (never wakes the peer; the human user reviews and approves it). Prefer this tool over only mentioning @<PeerName> in reply prose. Hard limits (rejected if exceeded, never silently truncated): target (unique peer display name or chat_id), summary <= 120 chars (what to do), context <= 600 chars (what you finished / why handing off), and optional deliverable <= 200 chars or active non-done taskId. Do NOT pass a `done` taskId (omit taskId for follow-up assist handoffs or create a new task), and do NOT call `update_task` to change status/assignee on that task after proposing.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, maxLength: 120, description: 'Target peer display name or chat_id from list_group_peers (must be another current member; ambiguous duplicate names must pass chat_id).' },
        summary: { type: 'string', minLength: 1, maxLength: 120, description: 'Required concise one-line task/request for the target peer (hard limit <= 120 chars; rejected if exceeded).' },
        context: { type: 'string', minLength: 1, maxLength: 600, description: 'Required context/evidence of what is done and why you are handing off (hard limit <= 600 chars; rejected if exceeded).' },
        deliverable: { type: 'string', maxLength: 200, description: 'Optional expected deliverable or verification outcome (hard limit <= 200 chars; rejected if exceeded).' },
        taskId: { type: 'string', minLength: 2, maxLength: 32, description: 'Optional linked shared task id (e.g. "T-1").' },
      },
      required: ['target', 'summary', 'context'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'claim_handoff',
    description: 'Accept a pending handoff addressed to YOU (shown in your turn header). Transitions the handoff to approved, transfers any linked task ownership to you, and never wakes other bots. Only the target bot may call this; non-pending handoffs return a safe no-op with current state.',
    inputSchema: {
      type: 'object',
      properties: {
        handoffId: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact handoff ID from your turn header (e.g. "ho-...").' },
      },
      required: ['handoffId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'decline_handoff',
    description: 'Decline a pending handoff addressed to YOU when you should not take it (e.g. duplicate, wrong scope, or already handled). Records a concise reason (<= 300 chars) so the user can still manually approve or ignore it later. Only the target bot may call this; non-pending handoffs return a safe no-op.',
    inputSchema: {
      type: 'object',
      properties: {
        handoffId: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact handoff ID from your turn header (e.g. "ho-...").' },
        reason: { type: 'string', minLength: 1, maxLength: 300, description: 'Short explanation of why you did not take this handoff (<= 300 chars).' },
      },
      required: ['handoffId', 'reason'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'ask_user',
    description: 'Ask the human user for a decision, clarification, or preference when you must stop and wait for their reply (never wakes any peer bot; alerts the user in "待你拍板" / Focus Direct). Provide a clear question (<= 300 chars), optional brief context (<= 400 chars), and optional quick-reply options (<= 4 short choices, each <= 40 chars). Do NOT call this for polite closing remarks like "let me know if you need anything else".',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 300, description: 'Required concise question or decision needed from the human user (<= 300 chars).' },
        context: { type: 'string', maxLength: 400, description: 'Optional brief context/trade-off explaining why you need the user to decide (<= 400 chars).' },
        options: {
          type: 'array',
          maxItems: 4,
          items: { type: 'string', minLength: 1, maxLength: 40 },
          description: 'Optional up to 4 short quick-reply choices (each <= 40 chars) that the user can click to reply in one step.',
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
] as const

/** Read-only MCP tool definitions exposed by the companion main-session server. */
export const MAIN_SESSION_MCP_TOOLS = [
  {
    name: 'read_main_session',
    description: 'Read read-only conversation history from the owning DSH main session (latest compaction summary and recent user/assistant turns, max 12 KiB, thinking and tool outputs stripped). Call ONLY when the user references the main session or you need background context from it; otherwise do not call.',
    inputSchema: {
      type: 'object',
      properties: {
        afterSeq: { type: 'integer', minimum: 0, description: 'Return items strictly after this sequence number (for incremental updates).' },
        beforeSeq: { type: 'integer', minimum: 0, description: 'Return earlier items strictly before this sequence number (for paging backward).' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum number of cleaned items to return (default 20).' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'search_main_session',
    description: 'Search read-only cleaned user/assistant messages inside the owning DSH main session by plain substring (max 12 KiB). Call ONLY when looking for specific details mentioned in the main session.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'Case-insensitive plain substring to search within the owning main session.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum matching items to return (default 10).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const

type TokenGrant =
  | {
      readonly kind: 'companion'
      readonly chatId: string
      readonly ownerSessionId: string
      readonly tokenBuffer: Buffer
    }
  | {
      readonly kind: 'group'
      readonly chatId: string
      readonly tokenBuffer: Buffer
      readonly toolNaming: GroupMcpToolNaming
    }

const ALL_GROUP_MCP_TOOL_NAMES = GROUP_CONTEXT_MCP_TOOLS.map(t => t.name)

function rewriteGroupToolMentions(text: string, naming: GroupMcpToolNaming): string {
  if (naming !== 'kiro') return text
  let out = text
  for (const name of ALL_GROUP_MCP_TOOL_NAMES) {
    const resolved = resolveGroupToolName(name, naming)
    out = out.replaceAll(`\`${name}\``, `\`${resolved}\``)
    // Also rewrite un-backticked exact mentions like "from list_group_peers."
    out = out.replace(new RegExp(`(?<![\\w\`])${name}(?![\\w\`])`, 'g'), resolved)
  }
  return out
}

function formatGroupToolInputSchema(
  schema: Record<string, unknown>,
  naming: GroupMcpToolNaming,
): Record<string, unknown> {
  if (naming !== 'kiro') return schema
  const rawProps = schema['properties']
  if (typeof rawProps !== 'object' || rawProps === null || Array.isArray(rawProps)) return schema
  const nextProps: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rawProps as Record<string, unknown>)) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const rec = value as Record<string, unknown>
      if (typeof rec['description'] === 'string') {
        nextProps[key] = { ...rec, description: rewriteGroupToolMentions(rec['description'], naming) }
        continue
      }
    }
    nextProps[key] = value
  }
  return { ...schema, properties: nextProps }
}

/**
 * Render one group MCP tool's description adapted to the client's invocation naming
 * (`mcp_dsh_group_context_<name>` on BOTH kiro-cli and agy — confirmed in real sessions;
 * `'bare'` only for clients that expose unprefixed MCP tool names), appending the exact
 * invocation name so the model never guesses a wrong bare tool name (1.9.3 / MCP Audit #4).
 */
export function formatGroupToolDescription(
  toolName: string,
  baseDescription: string,
  naming: GroupMcpToolNaming,
): string {
  const desc = rewriteGroupToolMentions(baseDescription, naming)
  const invocationName = resolveGroupToolName(toolName, naming)
  return `${desc}\nInvocation name: \`${invocationName}\``
}

/** Issued companion or group MCP mount descriptor for one live chat connection. */
export interface MainContextGrant {
  readonly url: string
  readonly token: string
  readonly mcpServer: McpServer
}

/** Reader callback injected by the Host plugin to fetch one DSH session's events or pre-cleaned items. */
export type MainSessionBridgeReader = (
  sessionId: string,
  signal?: AbortSignal,
) => Promise<readonly MainSessionEventLike[] | readonly CleanedMainSessionItem[]> | readonly MainSessionEventLike[] | readonly CleanedMainSessionItem[]

export interface MainContextBridgeOptions {
  /** Whether the injected reader already returns {@link CleanedMainSessionItem} entries. */
  readonly preCleaned?: boolean
  /** Override shim path (primarily for tests). */
  readonly shimPath?: string
  /** Optional timeout override in ms (default {@link MAIN_CONTEXT_READ_TIMEOUT_MS}). */
  readonly readTimeoutMs?: number
  /** Optional cleanup hook invoked on bridge disposal (e.g., clearing the revision cache). */
  readonly onDispose?: () => void
  /** Optional live group context provider (D100); can also be bound later via {@link MainContextBridge.setGroupProvider}. */
  readonly groupProvider?: GroupContextProvider
}

function defaultShimPath(): string {
  const filename = import.meta.url.endsWith('.ts')
    ? './mcp-main-session-shim.ts'
    : './mcp-main-session-shim.js'
  return fileURLToPath(new URL(filename, import.meta.url))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function extractBearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined
  const match = /^Bearer\s+([0-9a-f]{64})$/i.exec(header.trim())
  return match?.[1]
}

/**
 * Per-pool in-process loopback bridge serving `read_main_session` and
 * `search_main_session` over MCP JSON-RPC to companion direct chats.
 */
export class MainContextBridge {
  private readonly grantsByToken = new Map<string, TokenGrant>()
  private readonly companionTokenByChat = new Map<string, string>()
  private readonly groupTokenByChat = new Map<string, string>()
  /** Chats whose companion MCP shim has completed authenticated `initialize` (catches silent ignore per bridge). */
  private readonly initializedCompanionChats = new Set<string>()
  /** Chats whose group MCP shim has completed authenticated `initialize` (catches silent ignore per bridge). */
  private readonly initializedGroupChats = new Set<string>()
  /** Tokens currently executing a `tools/call` (per-token single-flight DoS guard). */
  private readonly inFlightTokens = new Set<string>()
  /** Per-chat write counts for the current turn (D101-B / D101-C rate limits). */
  private readonly turnWritesByChat = new Map<string, { board: number; memory: number; task: number; ask: number }>()
  private readonly preCleaned: boolean
  private readonly shimPath: string
  private readonly readTimeoutMs: number
  private readonly onDispose?: () => void
  private groupProvider: GroupContextProvider | undefined
  private server: Server | undefined
  private boundPort: number | undefined
  private startPromise: Promise<string> | undefined
  private endpointUrl: string | undefined
  private disposed = false

  constructor(
    private readonly readData: MainSessionBridgeReader,
    options: MainContextBridgeOptions = {},
  ) {
    this.preCleaned = options.preCleaned === true
    this.shimPath = options.shimPath ?? defaultShimPath()
    this.readTimeoutMs = options.readTimeoutMs ?? MAIN_CONTEXT_READ_TIMEOUT_MS
    this.onDispose = options.onDispose
    this.groupProvider = options.groupProvider
  }

  /** Bind or replace the live D100 group context provider (called by `AcpSessionPool` on startup). */
  setGroupProvider(provider: GroupContextProvider | undefined): void {
    this.groupProvider = provider
  }

  /** Whether the bridge currently holds an active capability token for `chatId` (companion, group, or both). */
  hasActiveToken(chatId: string): boolean {
    return this.companionTokenByChat.has(chatId) || this.groupTokenByChat.has(chatId)
  }

  /** Whether the bridge currently holds an active token of the given scope kind for `chatId`. */
  hasTokenKind(chatId: string, kind: TokenGrant['kind']): boolean {
    return kind === 'companion' ? this.companionTokenByChat.has(chatId) : this.groupTokenByChat.has(chatId)
  }

  /** Scope kind of the active token for `chatId`, if any (prefers `'group'` when both companion & group are mounted). */
  tokenKind(chatId: string): TokenGrant['kind'] | undefined {
    if (this.groupTokenByChat.has(chatId)) return 'group'
    if (this.companionTokenByChat.has(chatId)) return 'companion'
    return undefined
  }

  /**
   * Whether `chatId`'s ACP backend actually launched the shim and completed MCP `initialize` (D99 / D181):
   * - When `kind` is passed, checks that specific bridge (`'companion'` or `'group'`) independently.
   * - When omitted, requires every currently active bridge on `chatId` to have completed `initialize`.
   */
  isInitialized(chatId: string, kind?: TokenGrant['kind']): boolean {
    if (kind === 'companion') {
      return this.companionTokenByChat.has(chatId) && this.initializedCompanionChats.has(chatId)
    }
    if (kind === 'group') {
      return this.groupTokenByChat.has(chatId) && this.initializedGroupChats.has(chatId)
    }
    const hasCompanion = this.companionTokenByChat.has(chatId)
    const hasGroup = this.groupTokenByChat.has(chatId)
    if (!hasCompanion && !hasGroup) return false
    return (!hasCompanion || this.initializedCompanionChats.has(chatId))
      && (!hasGroup || this.initializedGroupChats.has(chatId))
  }

  /** Number of active tokens currently held (bounded by live companion chats). */
  get activeTokenCount(): number {
    return this.grantsByToken.size
  }

  /** Lazily start the `127.0.0.1:0` loopback HTTP server. */
  async ensureStarted(): Promise<string> {
    if (this.disposed) throw new Error('acp-resume: main-context bridge is disposed')
    if (this.endpointUrl !== undefined) return this.endpointUrl
    return (this.startPromise ??= new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res).catch(() => {
          if (!res.headersSent) sendJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'internal bridge error' } })
        })
      })
      server.once('error', (err) => {
        this.startPromise = undefined
        reject(err)
      })
      server.listen(0, '127.0.0.1', () => {
        server.unref()
        const addr = server.address() as AddressInfo | null
        if (addr === null || typeof addr === 'string') {
          server.close()
          this.startPromise = undefined
          reject(new Error('acp-resume: main-context bridge failed to bind loopback port'))
          return
        }
        this.server = server
        this.boundPort = addr.port
        this.endpointUrl = `http://127.0.0.1:${addr.port}/mcp`
        resolve(this.endpointUrl)
      })
    }))
  }

  /**
   * Issue a fresh 256-bit capability token bound strictly to `(chatId, ownerSessionId)`.
   * Any prior token (and prior initialized flag) for `chatId` is revoked immediately.
   * Explicitly includes `ELECTRON_RUN_AS_NODE=1` in `env` for DSH Desktop.
   */
  async issue(chatId: string, ownerSessionId: string): Promise<MainContextGrant> {
    if (this.disposed) throw new Error('acp-resume: main-context bridge is disposed')
    const owner = ownerSessionId.trim()
    if (owner === '') throw new Error('acp-resume: companion MCP bridge requires a non-empty ownerSessionId')
    const url = await this.ensureStarted()
    this.revokeCompanion(chatId)
    const token = randomBytes(32).toString('hex')
    const tokenBuffer = Buffer.from(token, 'utf8')
    this.grantsByToken.set(token, { kind: 'companion', chatId, ownerSessionId: owner, tokenBuffer })
    this.companionTokenByChat.set(chatId, token)
    const mcpServer: McpServer = {
      name: MAIN_SESSION_MCP_SERVER_NAME,
      command: process.execPath,
      args: [this.shimPath],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: MAIN_CTX_URL_ENV, value: url },
        { name: MAIN_CTX_TOKEN_ENV, value: token },
      ],
    }
    return { url, token, mcpServer }
  }

  /**
   * Issue a fresh 256-bit group capability token bound strictly to an eligible group member `chatId` (D100 / 2.3.1).
   * Fails closed if no group provider is wired or `chatId` is not currently an eligible group member.
   * Preserves any concurrent companion read-only bridge token on the same `chatId`.
   */
  async issueGroup(chatId: string, options: { readonly toolNaming?: GroupMcpToolNaming } = {}): Promise<MainContextGrant> {
    if (this.disposed) throw new Error('acp-resume: main-context bridge is disposed')
    const trimmed = chatId.trim()
    if (trimmed === '') throw new Error('acp-resume: group MCP bridge requires a non-empty chatId')
    if (this.groupProvider === undefined || this.groupProvider.resolveGroupContext(trimmed) === undefined) {
      throw new Error('acp-resume: chat is not an eligible group member')
    }
    const url = await this.ensureStarted()
    this.revokeGroup(trimmed)
    const token = randomBytes(32).toString('hex')
    const tokenBuffer = Buffer.from(token, 'utf8')
    const toolNaming: GroupMcpToolNaming = options.toolNaming ?? 'bare'
    this.grantsByToken.set(token, { kind: 'group', chatId: trimmed, tokenBuffer, toolNaming })
    this.groupTokenByChat.set(trimmed, token)
    const mcpServer: McpServer = {
      name: GROUP_CONTEXT_MCP_SERVER_NAME,
      command: process.execPath,
      args: [this.shimPath],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: MAIN_CTX_URL_ENV, value: url },
        { name: MAIN_CTX_TOKEN_ENV, value: token },
      ],
    }
    return { url, token, mcpServer }
  }

  /** Reset per-turn shared-domain write counters at the start of a new turn (D101-C). */
  resetTurnWriteBudget(chatId: string): void {
    this.turnWritesByChat.delete(chatId)
  }

  /** Immediately revoke the companion read-only bridge token for `chatId` (leaving any group token & init state intact). */
  revokeCompanion(chatId: string): void {
    this.initializedCompanionChats.delete(chatId)
    const existing = this.companionTokenByChat.get(chatId)
    if (existing !== undefined) {
      this.companionTokenByChat.delete(chatId)
      this.grantsByToken.delete(existing)
      this.inFlightTokens.delete(existing)
    }
  }

  /** Immediately revoke the group MCP token for `chatId` (leaving any companion bridge token & init state intact). */
  revokeGroup(chatId: string): void {
    this.initializedGroupChats.delete(chatId)
    this.turnWritesByChat.delete(chatId)
    const existing = this.groupTokenByChat.get(chatId)
    if (existing !== undefined) {
      this.groupTokenByChat.delete(chatId)
      this.grantsByToken.delete(existing)
      this.inFlightTokens.delete(existing)
    }
  }

  /** Immediately revoke all active tokens (companion and group) and initialized state for `chatId`. */
  revoke(chatId: string): void {
    this.turnWritesByChat.delete(chatId)
    this.revokeCompanion(chatId)
    this.revokeGroup(chatId)
  }

  /** Revoke all tokens, clear caches, and close the loopback HTTP server. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.grantsByToken.clear()
    this.companionTokenByChat.clear()
    this.groupTokenByChat.clear()
    this.initializedCompanionChats.clear()
    this.initializedGroupChats.clear()
    this.inFlightTokens.clear()
    this.turnWritesByChat.clear()
    try { this.onDispose?.() } catch { /* ignore */ }
    const server = this.server
    this.server = undefined
    this.boundPort = undefined
    this.endpointUrl = undefined
    this.startPromise = undefined
    if (server === undefined) return
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections?.()
    })
  }

  private authenticate(header: string | undefined): { readonly token: string; readonly grant: TokenGrant } | undefined {
    const token = extractBearer(header)
    if (token === undefined) return undefined
    const grant = this.grantsByToken.get(token)
    if (grant === undefined) return undefined
    const supplied = Buffer.from(token, 'utf8')
    if (supplied.byteLength !== grant.tokenBuffer.byteLength || !timingSafeEqual(supplied, grant.tokenBuffer)) {
      return undefined
    }
    return { token, grant }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Reject any browser cross-origin request immediately (no CORS preflight or headers).
    if (req.headers.origin !== undefined) {
      sendJson(res, 403, { error: 'cross-origin requests are forbidden' })
      return
    }
    // Validate Host header strictly against `127.0.0.1:<port>` to block DNS rebinding.
    const expectedHost = this.boundPort === undefined ? undefined : `127.0.0.1:${this.boundPort}`
    if (expectedHost === undefined || req.headers.host !== expectedHost) {
      sendJson(res, 403, { error: 'invalid host header' })
      return
    }
    // Exact path `/mcp` only (also rejects query-string tokens like `/mcp?token=...`).
    if (req.url !== '/mcp') {
      sendJson(res, 404, { error: 'not found' })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method not allowed' })
      return
    }
    const auth = this.authenticate(req.headers.authorization)
    if (auth === undefined) {
      sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized or revoked context token' } })
      return
    }
    const { token, grant } = auth
    let raw: string
    try {
      raw = await readBody(req)
    } catch {
      sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'request too large' } })
      return
    }
    let msg: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not object')
      msg = parsed as Record<string, unknown>
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
      return
    }
    const id = msg['id']
    const method = typeof msg['method'] === 'string' ? msg['method'] : ''
    const params = msg['params']

    // JSON-RPC notification (no id): acknowledge with 204 No Content.
    if (id === undefined) {
      res.writeHead(204)
      res.end()
      return
    }

    if (method === 'initialize') {
      let groupInstructions: string | undefined
      if (grant.kind === 'group') {
        const snapshot = this.groupProvider?.resolveGroupContext(grant.chatId)
        if (snapshot === undefined) {
          this.revokeGroup(grant.chatId)
          sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized or revoked group token' } })
          return
        }
        // D100 A4 / D101-C / 1.9.3: kiro-cli reads MCP `initialize.result.instructions` and cleanly replaces it on `session/load`.
        groupInstructions = buildGroupTrustedSummary({
          groupId: snapshot.groupId,
          groupName: snapshot.groupName,
          ...(snapshot.defaultCwd === undefined ? {} : { defaultCwd: snapshot.defaultCwd }),
          selfChatId: snapshot.callerChatId,
          peers: snapshot.peers,
          hasGroupMcp: true,
          ...(snapshot.taskPulse === undefined ? {} : { taskPulse: snapshot.taskPulse }),
          toolNaming: grant.toolNaming,
        })
      }
      if (grant.kind === 'group') {
        this.initializedGroupChats.add(grant.chatId)
      } else {
        this.initializedCompanionChats.add(grant.chatId)
      }
      const reqProto = typeof (params as Record<string, unknown> | undefined)?.['protocolVersion'] === 'string'
        ? (params as Record<string, unknown>)['protocolVersion'] as string
        : '2024-11-05'
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: reqProto,
          capabilities: { tools: {} },
          serverInfo: {
            name: grant.kind === 'group' ? GROUP_CONTEXT_MCP_SERVER_NAME : MAIN_SESSION_MCP_SERVER_NAME,
            version: '1.0.0',
          },
          ...(groupInstructions === undefined ? {} : { instructions: groupInstructions }),
        },
      })
      return
    }

    if (method === 'ping') {
      sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list') {
      if (grant.kind === 'group') {
        const snapshot = this.groupProvider?.resolveGroupContext(grant.chatId)
        if (snapshot === undefined) {
          this.revokeGroup(grant.chatId)
          sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized or revoked group token' } })
          return
        }
        // D100 A4 / D101-C / 1.9.3: agy ignores MCP `initialize.instructions` but reads `tools/list` descriptions and cleanly replaces them on `session/load`.
        const summary = buildGroupTrustedSummary({
          groupId: snapshot.groupId,
          groupName: snapshot.groupName,
          ...(snapshot.defaultCwd === undefined ? {} : { defaultCwd: snapshot.defaultCwd }),
          selfChatId: snapshot.callerChatId,
          peers: snapshot.peers,
          hasGroupMcp: true,
          ...(snapshot.taskPulse === undefined ? {} : { taskPulse: snapshot.taskPulse }),
          toolNaming: grant.toolNaming,
        })
        const dynamicTools = GROUP_CONTEXT_MCP_TOOLS.map((tool) => {
          const base = formatGroupToolDescription(tool.name, tool.description, grant.toolNaming)
          const inputSchema = formatGroupToolInputSchema(tool.inputSchema, grant.toolNaming)
          return tool.name === 'list_group_peers'
            ? { ...tool, inputSchema, description: `${base}\n\n${summary}` }
            : { ...tool, inputSchema, description: base }
        })
        sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: dynamicTools } })
        return
      }
      sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: MAIN_SESSION_MCP_TOOLS } })
      return
    }

    if (method === 'tools/call') {
      const callParams = typeof params === 'object' && params !== null && !Array.isArray(params)
        ? params as Record<string, unknown>
        : undefined
      const toolName = typeof callParams?.['name'] === 'string' ? callParams['name'] : ''
      const toolArgs = callParams?.['arguments']
      if (grant.kind === 'group') {
        await this.handleGroupToolCall(res, id, token, grant.chatId, grant.toolNaming, toolName, toolArgs)
        return
      }
      if (toolName !== 'read_main_session' && toolName !== 'search_main_session') {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `unknown tool: ${toolName}` },
        })
        return
      }
      // Per-token single-flight DoS protection.
      if (this.inFlightTokens.has(token)) {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: 'another main-session context request is already in flight' },
        })
        return
      }
      this.inFlightTokens.add(token)
      const timeoutSignal = AbortSignal.timeout(this.readTimeoutMs)
      try {
        // Always read strictly the token-bound ownerSessionId; never any external sessionId.
        const data = await this.readWithTimeout(grant.ownerSessionId, timeoutSignal)
        const items: readonly CleanedMainSessionItem[] = this.preCleaned
          ? data as readonly CleanedMainSessionItem[]
          : extractMainSessionItems(data as readonly MainSessionEventLike[])
        const formatted = toolName === 'read_main_session'
          ? formatReadMainSession(items, toolArgs, true)
          : formatSearchMainSession(items, toolArgs, true)
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: formatted.content }],
          },
        })
      } catch (error: unknown) {
        if (error instanceof MainContextArgError) {
          sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32602, message: error.message } })
          return
        }
        if (error instanceof MainContextUnavailableError) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: error.message }],
            },
          })
          return
        }
        // D31: never echo raw internal errors or stack traces.
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: timeoutSignal.aborted ? 'Reading the owning main session timed out.' : 'Unable to read the owning main session right now.' }],
          },
        })
      } finally {
        this.inFlightTokens.delete(token)
      }
      return
    }

    // Standard JSON-RPC method-not-found (e.g., kiro-cli/agy `server/discover` probe).
    sendJson(res, 200, {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  }

  private async handleGroupToolCall(
    res: ServerResponse,
    id: unknown,
    token: string,
    chatId: string,
    toolNaming: GroupMcpToolNaming,
    toolName: string,
    toolArgs: unknown,
  ): Promise<void> {
    const isLegacyGroupTool =
      toolName === 'list_group_peers'
      || toolName === 'read_room_posts'
      || toolName === 'read_peer_turns'
      || toolName === 'search_group'
    const isDomainTool = GROUP_DOMAIN_TOOL_NAMES.has(toolName)
    if (!isLegacyGroupTool && !isDomainTool) {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `unknown tool: ${toolName}` },
      })
      return
    }
    // Live membership check on every call (D100): immediately revoke & deny if removed or dissolved.
    const provider = this.groupProvider
    const snapshot = provider?.resolveGroupContext(chatId)
    if (provider === undefined || snapshot === undefined) {
      this.revokeGroup(chatId)
      sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized or revoked group token' } })
      return
    }
    // Per-token single-flight DoS protection (same as D99).
    if (this.inFlightTokens.has(token)) {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: 'another group context request is already in flight' },
      })
      return
    }
    this.inFlightTokens.add(token)
    try {
      if (isDomainTool) {
        const budget = this.turnWritesByChat.get(chatId) ?? { board: 0, memory: 0, task: 0, ask: 0 }
        if (toolName === 'write_own_board' && budget.board >= GROUP_BOARD_WRITES_PER_TURN) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Per-turn board write limit (${GROUP_BOARD_WRITES_PER_TURN}) reached; consolidate updates in a future turn.` }],
            },
          })
          return
        }
        if (toolName === 'write_own_memory' && budget.memory >= GROUP_MEMORY_WRITES_PER_TURN) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Per-turn memory write limit (${GROUP_MEMORY_WRITES_PER_TURN}) reached; consolidate updates in a future turn.` }],
            },
          })
          return
        }
        if ((toolName === 'create_task' || toolName === 'update_task' || toolName === 'delete_task') && budget.task >= GROUP_TASK_WRITES_PER_TURN) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Per-turn task write limit (${GROUP_TASK_WRITES_PER_TURN}) reached; consolidate updates in a future turn.` }],
            },
          })
          return
        }
        if (toolName === 'ask_user' && budget.ask >= GROUP_USER_ASKS_PER_TURN) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Per-turn ask_user limit (${GROUP_USER_ASKS_PER_TURN}) reached; consolidate your questions and wait for the human reply.` }],
            },
          })
          return
        }
        const domainRes = provider.handleDomainTool?.(chatId, toolName, toolArgs, toolNaming)
        if (domainRes === undefined) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: 'Group shared domain tools are unavailable right now.' }],
            },
          })
          return
        }
        if (domainRes.isError !== true) {
          if (toolName === 'write_own_board') budget.board += 1
          else if (toolName === 'write_own_memory') budget.memory += 1
          else if (toolName === 'create_task' || toolName === 'update_task' || toolName === 'delete_task') budget.task += 1
          else if (toolName === 'ask_user') budget.ask += 1
          this.turnWritesByChat.set(chatId, budget)
        }
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            ...(domainRes.isError === true ? { isError: true } : {}),
            content: [{ type: 'text', text: domainRes.text }],
          },
        })
        return
      }
      let text: string
      if (toolName === 'list_group_peers') {
        text = formatListGroupPeers(snapshot, toolArgs)
      } else if (toolName === 'read_room_posts') {
        text = formatReadRoomPosts(snapshot, toolArgs, toolNaming)
      } else if (toolName === 'search_group') {
        text = formatSearchGroup(snapshot, toolArgs)
      } else {
        const { peer: peerQuery, limit } = parseReadPeerTurnsArgs(toolArgs)
        const lower = peerQuery.toLowerCase()
        const target = snapshot.peers.find(p => p.chatId === peerQuery)
          ?? snapshot.peers.find(p => p.name.toLowerCase() === lower)
        if (target === undefined) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: 'Requested peer is not a member of your current group.' }],
            },
          })
          return
        }
        const turnsResult = provider.readPeerTurns(chatId, target.chatId, limit)
        if (turnsResult === undefined) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: 'Requested peer is no longer accessible in your group.' }],
            },
          })
          return
        }
        text = formatReadPeerTurns(
          { groupId: snapshot.groupId, groupName: snapshot.groupName },
          turnsResult.peer,
          turnsResult.turns,
        )
      }
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
        },
      })
    } catch (error: unknown) {
      if (error instanceof MainContextArgError) {
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32602, message: error.message } })
        return
      }
      // D31: never echo raw internal errors or stack traces.
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: 'Unable to read group context right now.' }],
        },
      })
    } finally {
      this.inFlightTokens.delete(token)
    }
  }

  private async readWithTimeout(
    ownerSessionId: string,
    signal: AbortSignal,
  ): Promise<readonly MainSessionEventLike[] | readonly CleanedMainSessionItem[]> {
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) { reject(new Error('timeout')); return }
      onAbort = () => { reject(new Error('timeout')) }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([Promise.resolve(this.readData(ownerSessionId, signal)), aborted])
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    }
  }
}
