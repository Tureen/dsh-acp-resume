# dsh-acp-resume (Bot Groups)

[简体中文](README.md)

https://github.com/user-attachments/assets/ffd7376f-8876-4bb4-8b6e-ce3f5756d2fe

> 🎬 **80-second trailer** (plays inline above; offline copy [docs/user-guide/promo.mp4](docs/user-guide/promo.mp4)): 1.0 ACP beside the main chat · Leader dispatch · Dispatcher / 2.0 Bot Groups · approval handoff · three runtimes · same group across three environments.
> 📖 **User guide**: [docs/user-guide/index.html](docs/user-guide/index.html) (single offline file · 20 scenarios · 6 demo clips).

**Bot Groups for DeepSeek Harness (DSH >= 0.3.0)** — create persistent ACP Bots with dedicated workspaces and tiered long-term memory, collaborate in a single-stream group room with `@mentions`, approval-gated handoffs, and a fixed right-rail Shared Domain (tasks, tiered boards, memory), and jump into any Bot's Focus Direct View on demand.

Powered underneath by a cross-process resumable ACP session pool (`session/load` / Codex `thread/resume`). **Starting in 2.0.0, Bot Groups is the sole primary maintained surface**; 1.x main-chat dispatch tools, ACP Dispatcher preset, and workspace role workflows remain available as runtime foundation and legacy compatibility.

> **Version requirement**: **2.0.0 requires DSH >= 0.3.0** (Node.js 24+). Users staying on DSH `0.2.x` should remain on `1.9.10`.

## Why this plugin exists

### Bot Groups · Multi-Bot collaboration in one workspace

Open **Bot Groups** from the left sidebar (`⌘⌥A` on macOS / `Ctrl+Alt+A` on Windows):
- **Persistent Bots**: Each Bot binds a dedicated workspace directory (for `AGENTS.md` and skills), backend (`kiro-cli`, `agy`, `Codex`, or custom ACP CLI), per-Bot model & reasoning effort, deterministic avatar, and tiered long-term memory (`memory.json`, 8 KiB cap). One Bot belongs to at most one group; adding a Bot from another group forks an independent copy with cloned memory, and duplicate names are supported with `@` autocomplete disambiguation.
- **Single-stream Group Room & Focus Direct View**: Unmentioned posts follow up with the last replier (or designated Main Bot); `@mention` wakes idle members in parallel or steers in-flight members; paste/drop/attach images up to 5 MB; running cards show a multi-line live process tail while settled cards collapse to a concise conclusion summary. Click any member to switch in place into its Focus Direct View (process expanded, final answer folded, memory visible in the right rail).
- **Shared Domain & Approval-Gated Handoffs**: Bots maintain shared tasks and per-member tiered boards (`current / done / pitfall`) via loopback group MCP (`127.0.0.1`, 256-bit bearer tokens revoked on release/removal/exit). Peer handoff proposals, Bot `ask_user` prompts, and blocked tasks surface in the right-rail **Needs Your Decision** queue with single-priority left-rail signals (red error/stuck > amber decision count > blue running > green unread) and 30-minute expiry — human approval transfers ownership and delivers the latest task/board context without bot-to-bot loops. **Group Settings → Handoff approval** supports two group-level modes: **Manual by default** (whitelist auto pairs) and **Auto-approve all** (blacklist exceptions — every structured `propose_handoff` auto-approves unless gated by a `require-approval` rule, including wildcard **Any member → Target Bot** gates). Consecutive hops default to **Unlimited** (`0`, for both new and upgraded legacy groups in either mode; uncheck to set an explicit `1–20` cap); authorized routes allow up to **3 consecutive round-trips** per directed edge (including multi-node rework loops) before tripping the loop fuse, without brittle hardcoded keyword blocking — only explicit `require-approval` gates, loop fuses, or user-configured finite hop caps pause for human review with a "Why you are asked" explanation and human **Allow** / normal messages reset the window (destructive command safety is enforced at the backend execution permission layer). Approved handoffs queue automatically when the target Bot is busy and leave a stream trace; ongoing multi-Bot relay chains (running, queued for a busy target, paused at a multi-hop approval gate, or completed within the last 5 minutes) appear in the right-rail **Active relays** view with clickable node steps (collapsing middle hops beyond 5 nodes), keeping routine auto-handoff history out of **Needs attention** (manage rules in **Group Settings → Handoff approval**); member error/abort/auto-handoff-failure/ignored alerts show refined failure reasons and support one-click **Got it** / **Dismiss all** to clear both right-rail notices and left-rail red dots (persisted across restarts, re-lit on new failures, never suppressing live stuck turns); right-rail **Member Boards** and Focus Direct **Long-Term Memory** default to collapsed (auto-opening when clicking a stream board-update chip) so the right pane stays focused on human-facing items; the room header member strip keeps fixed join order and opens Focus Direct directly, while unviewed terminal completed Bots are tracked globally in the bottom-right floating anchor alongside running Bots (excluding intermediate handed-off relay steps to prevent auto-delegation pile-up; clicking either a running or completed item jumps straight into that Bot's direct chat, with completed items marked viewed alongside explicit card expand, per-row `✓`, and **Mark all read**).
- **Compaction, Fault & Session Visibility**: Backend fault sentences emitted as `completed` with zero tool calls render as red failure cards with one-click **New Session** reset; context drops ≥ 15 percentage points show an inline **Context compacted** toggle; the context ring tooltip shows current / limit / last compaction time; Bot Settings displays the remote session ID and last reset time.
- **Promote Existing ACP Sessions to Bots In Place (2.3.0 / 2.3.1)**: From the right-sidebar **ACP Chats** card `⋯` menu or a chat detail header `⋯` menu, choose **Promote to Bot…** to turn an existing 1.x ACP session (including main-session dispatched chats and companion direct chats) into a persistent workbench Bot without recreating its remote session, workspace, or turn history. Promoted Bots support direct chat and can join Bot Groups in place; for owner-bound Bots, the join-group privacy modal explicitly discloses the linked main session while keeping both the main-session read-only bridge and group MCP active.

**Group privacy & storage notice**: (1) when an ungrouped Bot joins a group for the first time, other group members can read its prior conversation history on demand (disclosed in the add-member dialog); cross-group fork creates a fresh session without prior group history; (2) `agy` stores ephemeral group MCP tokens in plaintext in `~/.gemini/antigravity-cli/conversations/<id>.db` (`0600`, owner-only; revoked immediately on release/removal/reconnect/exit), writes room data and Bot memory to `~/.gemini/antigravity-cli/brain/<id>/` (**mode `0644`, readable by other local accounts**), and caches the latest connected group name, member names, and workspace paths in `~/.gemini/antigravity-cli/mcp/dsh_group_context/instructions.md` (`0644`, no tokens or room text); (3) deleting a Bot clears local chats, memberships, and local memory while keeping remote backend sessions; (4) `codex` group members currently receive room context without group MCP tools.

### Underlying Foundation & Legacy 1.x Capabilities

Persistent resumable ACP sessions (`acp-resume` provider + `acp_chat_*` tools), the optional **ACP Dispatcher** preset, workspace role/workflow templates (`.agents/acp-team.yml`), and companion right-sidebar direct chats (D99) continue to work underneath as foundation and backward compatibility.

## Installation

You need **DSH `>=0.3.0`**, Node.js 24 or later, and at least one usable backend. Automatic setup expects a CLI in the [published version ranges](docs/backend-compatibility.md). Kiro is optional. You can use `agy` or Codex on its own.

Replace `<name>` with your DSH profile name and install the package from npm. Restart DSH after installation.

```sh
dsh plugin --profile <name> add dsh-acp-resume
```

To upgrade, append `@<version>` to the package name. You can also pin a version this way if `minimumReleaseAge` filters out a new release. In the desktop app, you can install through Discover. For offline installation, use a local tgz file. [Marketplace installation instructions](docs/detail.en.md#install)

> ⚠️ **Do not install from a GitHub URL.** The repository omits compiled files and has no `prepare` script to build them at install time. DSH will fail to load the plugin because `lib/index.js` is missing.

The bundle includes the **ACP Resume Docs** skill (`acp-resume-docs`). In standard mode the model can look it up automatically when you ask how to configure the plugin or troubleshoot dispatch. In Dispatcher, enable `readOnlyFs` to load skills and read their reference pages.

## Choose a backend

<a id="configuration"></a><a id="backend-support-levels"></a>

| Backend | Capabilities |
| --- | --- |
| **kiro-cli** (default) | The bundle runs `kiro-cli acp` with the v3 engine and supports both session recovery across processes and mid-turn instructions. Set `modelSelect: session` with `effort` to choose the reasoning effort (`low`, `medium`, `high`, `xhigh`, `max`). |
| **Antigravity** (agy) | Connects automatically through `agy acp` and supports session recovery and per-session model and reasoning effort selection. Available effort levels depend on the model. |
| **Codex** | Uses the private `codex app-server` protocol for session recovery (`thread/resume`), group & companion loopback MCP bridges (including structured auto-handoff), images and local file attachments, native mid-turn steering (`turn/steer`, including images and file attachments), and per-action approvals; can be discovered automatically or configured as a named backend. |

With `discoverBackends` on by default, the plugin checks CLIs on DSH’s `PATH` and at configured paths against the [published version ranges](docs/backend-compatibility.md), then verifies eligible built-in backends. Checks do not create a session or send a prompt; the CLI itself may access the network. Open **Right sidebar → ACP chats** and expand **Backend status** to see versions, readiness, and failure reasons. After a CLI update, sign-in, or default-model change, use **Recheck backends** on the same row without expanding it or restarting DSH. This does not delete chats, sign you out, or change settings.

| Settings editable in the sidebar | Profile fields | Scope |
| --- | --- | --- |
| Default model and effort per backend | `backendDefaults` | Per-backend `model` and `effort` overrides (`default`, named backends, and auto-discovered `agy`/`codex`/`kiro`), taking precedence over static profile fields. Applies to new chats and the next reconnect without interrupting in-flight turns or restarting DSH; clearing falls back to the static profile value. |
| Backend check budget | `probeTimeoutMs` | 15000 ms for Codex, 5000 ms for other ACP backends. A whole number from 1 to 2147483647 overrides the budget for every backend from the next check. |
| Routing and tool access | `defaultBackend`, `roles`, `workflow`, `allowChatJobWait`, `allowUnverifiedBackends` | Routing applies to new chats. Role tools, workflow registration and wait policy update in the running host. Recheck after enabling unverified versions. |
| Idle release delay | `idleTimeoutMs` | Applies the next time an idle timer starts. An existing timer keeps its deadline. |
| Stuck-turn threshold | `stuckTurnMs` | Milliseconds without live updates before flagging a turn as possibly stuck (default `480000` = 8 min; `0` disables; takes effect immediately; never auto-kills). |
| ACP Dispatcher | Six `dispatcherTools` switches and both `dispatcherPrompt` fields | Newly bound agents receive the new tools and instructions. |

### Use a single backend

Make sure DSH can find a supported CLI, and sign in through the CLI as needed. Without an explicit selection or pinned default, DSH uses the configured Kiro whenever it can find the executable. A version warning, failed check, or sign-in requirement does not cause a switch. **Only when DSH confirms that the configured Kiro executable is missing** does it pick the first ready backend in order: Codex, then Antigravity (`agy`). No extra YAML is required.

Auto-discovered Antigravity runs `agy acp`, uses its CLI model settings, and denies permission requests. Startup only performs a handshake; if opening a chat requests authentication, sign in through `agy`, then recheck. To override Antigravity’s path, model, or permissions, configure a named backend:

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    permission: allow
    backends:
      agy:
        command: agy
        args: [acp]
        agentEngine: none
        permission: ask
        modelSelect: session
        model: gemini-4-neon
        effort: high
```

Restart DSH if you change the configuration. To pin a model on kiro v3 or agy, set both `modelSelect: session` and `model`. In this mode, persistent kiro v3 chats apply `effort` when the session opens or reconnects, without appending the `--effort` CLI flag. The configuration accepts `low`, `medium`, `high`, `xhigh`, or `max`. Other values cause a configuration error at load time. Support varies by model, and a configured level the model does not offer produces a warning. agy 1.5.13 uses `thought_level` and accepts `low`, `medium`, `high`, or `xhigh`. On each new or resumed chat, the example selects the model, then sets and checks `high` once. A level the model does not offer produces a warning. For Codex, the plugin verifies your existing model setting, or a single default explicitly advertised by Codex if you have no model set. It never guesses a model.

### Let the model choose between backends

To keep kiro as the default and offer Codex as an alternative, use the following configuration in the same file. The top-level `command` and `args` define the legacy backend named `default`; `defaultBackend` selects the backend for new chats. Each key under `backends` is a name the model can select. Replace `model` with an ID available to your account in the Codex `model/list` response.

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    defaultBackend: default # Use codex for a Codex-only setup
    backends:
      codex:
        protocol: codex
        command: codex
        model: gpt-6.2-astra
        effort: high
        sandbox: read-only
        approvalPolicy: on-request
        permission: ask
```

`acp_backend_status` reads the cached check results without starting a CLI. New chats select a backend in this order:

1. A `backend` explicitly passed to `acp_chat_start` takes precedence.
2. Otherwise, use the configured `defaultBackend`. If unavailable, return an error instead of switching backends.
3. Otherwise, use the configured top-level `default`. With discovery enabled, fall back only if DSH confirms that the configured `kiro-cli` executable cannot be found, including when a path is specified. Pick a ready Codex or, failing that, a ready `agy`, both within the published version ranges. "Cannot be found" is what the DSH host's executable lookup reports: the host also reports a file without execute permission, a directory with that name, and an unreadable PATH directory as not found, so those cases fall back too (a Kiro without execute permission could not start anyway); lookup timeouts and other errors do not count. DSH launched from the macOS Dock often does not see the shell's `PATH` (for example, without `~/.local/bin`), so an installed Kiro may be reported missing; when that causes a fallback, the `acp_chat_start` receipt says so. If Kiro is found, keep its configured arguments and permissions; report connection failures without switching. If Kiro is missing and neither fallback qualifies, try the original command so the user still gets the command-not-found guidance. Custom wrapper commands and configurations with discovery disabled retain the legacy `default` route.

An explicitly configured backend, including a custom command or wrapper, can still be tried when its version is unknown or out of range. The plugin warns but does not guarantee compatibility. Kiro V3 support includes 3.6.x. The 3.7 line awaits verification. If the panel shows V3 3.6.x as out of range, update this plugin and recheck. For an **auto-discovered** CLI outside the range, set `allowUnverifiedBackends: true` and choose it with `backend` or pin it with `defaultBackend`; it will not become an automatic fallback. Check results and one-off start failures do not remove tools or block sends and reconnects to existing chat IDs, which retain their original backend.

Set `discoverBackends: false` to turn off additional PATH discovery and automatic setup without disabling configured backends. Auto-discovered backends do not inherit other backends’ explicit credentials or permission settings. Codex uses a `read-only` sandbox, `never` approval policy and rejects ACP permission requests; `agy` also rejects ACP permission requests by default. Configure a named backend to override the path, model, environment, or permissions.

For Codex, `effort` sets the reasoning level per turn. The `sandbox` options are `read-only` (default), `workspace-write`, and `danger-full-access`. Codex uses `approvalPolicy` to decide when to request approval — under `never` (including auto-discovered Codex), Codex declines MCP elicitations (such as Computer Use application authorization) directly without prompting; configure `approvalPolicy: on-request` with `permission: ask` to allow interactive MCP approval prompts. Each backend’s `permission` controls the response: `allow` approves automatically, `reject` declines, and `ask` prompts the user. The bundle sets `allow` for the default backend. A named backend defaults to `reject` if the field is omitted.

## Quick start

Open a DSH session with a working directory. Send the first message, wait for the reply, then send the second.

1. “Ask an ACP subagent to read this project's README and identify the step most likely to trip up a new user.”
2. “Ask the same reviewer to write clearer instructions for that step.”

For the first request, the model opens a chat with `acp_chat_start` and passes the resulting `chatId` to `acp_chat_send`. The follow-up uses the same `chatId`. Open **ACP chats** in the right sidebar and select the chat to see both questions and their answers.

### Follow a task in the sidebar

- **Watch team dispatch.** Roles in the current DSH session’s roster appear together under **Team dispatch**, ordered by urgency (running, failed, cancelled, completed, idle), with each role’s latest task and reply preview. Click any card to open its detail tab. Role-bound chats never duplicate into **Other active chats** or **Released**.
- **Track progress and section order.** Sections follow attention order: header and settings drawer (plus a one-line alert banner beneath the header when dispatch is unavailable or a backend check fails) → **Team dispatch** → **Workflows** (with status rails, expand chevrons, and settled duration) → **Active chats** / **Other active chats** → **Backend status** and usage footer (single collapsed row; expand for per-backend status cards) → **Released** (collapsed by default). A spinner and elapsed time mark a turn in progress; green means completed normally, red signals a turn or reconnection error, amber marks cancelled, blocked, or fresh-session runs, solid gray marks idle, and hollow gray marks released.
- **Check the model and reasoning effort.** Expand **Backend status** to see Codex defaults reported by a session-free check, or the most recent report and local timestamp from an active Kiro or agy chat. Differences from the plugin configuration are labeled, and missing fields show “Not reported.”
- **Profile settings.** Open **Right sidebar → ACP chats → Settings** to edit live fields from both plugin entries, including per-backend default `model` and `effort` (`backendDefaults`, applied to new chats and subsequent reconnects without interrupting in-flight turns; auto-discovered backends are labeled “Auto-discovered”, and clearing falls back to the static value in your profile). Switches and lists save on selection. Text, numbers, and multiline text save when you leave the field. The first save asks for confirmation in a warning modal because the DSH configuration editor rebuilds that entry’s `config` node. It may remove comments and reformat YAML while preserving other parsed values. Edit the profile by hand to retain its comments.
- **Follow a running chat.** Open the chat’s details and expand the running turn to see the latest 64 KiB of assistant output, including text already received. Scroll up to pause following. Collapsing or leaving the tab stops streaming. When the turn finishes, its logged answer replaces the live output.
- **Change one chat.** Expand **Settings for this chat** on an idle or released Kiro or agy row. Select a model, then choose from its reported effort levels. Live chats apply immediately; released chats store an in-memory reconnect override (“Takes effect on the next reconnect.”, never written to the registry), applied after defaults on the next reconnect. When no catalog is cached yet, the panel shows “Available options are unknown; default settings will be used.” For Codex, change the default model in Settings or backend configuration until per-chat switching is available.
- **Release or delete a chat.** Open a card’s `⋯` menu to release the process or delete its record. Releasing keeps the chat record so the next message can reconnect; if a turn is running, the panel asks for confirmation because releasing stops that turn. Deleting removes both its local record and its turn log.
- **Check Codex usage.** When quota data is available, the **Backend status** footer shows the percentage remaining in each Codex backend’s most constrained rate-limit window. Hover to see the window length and reset time. Successful reads are cached for five minutes.
- **When features are off.** With `workflow: false`, opening the workflow section reads its history once without polling. With `enableChatTools: false`, the chat list and detail tabs show “Persistent chats are disabled.”

## Advanced usage

### ACP Dispatcher mode

Enable the bundle, restart DSH, and select **ACP Dispatcher** from the **mode menu in a new session**. By default the main agent has ACP tools for delegation, web tools for quick lookups, and jobs tools for tracking work. It has no shell or file tools, so it delegates commands and file operations to workers through `acp_chat_send`. When a job finishes, the main agent receives a notification and retrieves the result with `job_output`. Use this mode to run independent tasks in parallel, cross-check a review with two engines, or follow a long-running task from one conversation. ACP tools are also available in standard mode (D26).

**Choose the main agent’s tools.** Edit `~/.dsh/profiles/<name>/cordis.patch.yml`, using the same `<name>` you passed to `--profile <name>` at installation. The two tool configuration examples below are alternatives for the same override. Place it at the **top level**, alongside `- id: subagent-acp-resume`. Start `- id:` in the first column, indent `name:` and `config:` by two spaces, `dispatcherTools:` by four, and each switch by six.

To let the main agent verify files and load skill instructions, enable read-only file access:

```yaml
- id: acp-dispatcher-settings
  name: dsh-acp-resume/dispatcher-preset
  config:
    dispatcherTools:
      readOnlyFs: true
```

To also turn off the task list, put both switches under the same `dispatcherTools` key. Omitted fields use their defaults, so you can leave out the other switches:

```yaml
- id: acp-dispatcher-settings
  name: dsh-acp-resume/dispatcher-preset
  config:
    dispatcherTools:
      readOnlyFs: true
      todo: false
```

| `dispatcherTools` field | Default | Capability |
|---|---|---|
| `readOnlyFs` | `false` | Read and search files, discover skills and load their instructions. Image reads, writes, edits, and patches stay disabled. |
| `web` | `true` | Lightweight web lookups, including fetch. |
| `present` | `true` | Present deliverables. |
| `todo` | `true` | Maintain a task list. |
| `askUser` | `true` | Ask for clarification with a tool. The agent can still ask in conversation when disabled. |
| `compaction` | `true` | Enable context compaction, the compact command, and tool-result pruning together. |

The old `dispatcherTools.skill` field from 0.5.1 is deprecated. Set `readOnlyFs: true` for both file verification and skill access.

After editing the Dispatcher configuration in the profile, restart DSH so it reads the new configuration. Select ACP Dispatcher in a new session to bind an agent to the updated tool set and its matching description and persona. If only the declaration is reloaded within a running host, agents already bound in that process keep their previous tool set and the ACP pool keeps running.

These six switches preserve the Dispatcher’s role: the main agent delegates execution to workers through ACP. They exclude bash, file writes and edits, and DSH’s built-in subagent delegation tools. Enabling those execution paths would leave only the prompt to distinguish Dispatcher from standard mode. A profile that needs them can use the complete custom declaration described below.

**Customize dispatch rules.** This example is a top-level entry in the profile’s `cordis.patch.yml`. If you already have a tool override, put `dispatcherPrompt` beside `dispatcherTools` under the same entry’s `config`.

```yaml
- id: acp-dispatcher-settings
  name: dsh-acp-resume/dispatcher-preset
  config:
    dispatcherPrompt:
      extraRules: |
        Assign one owner per deliverable.
        Ask for the evidence before closing the task.
      overrideRules: false
```

The default keeps the built-in persona, with any nonempty `extraRules` appended after its synthesis checklist. With `overrideRules: true`, nonempty rules are required and replace backend dispatch procedures, target directory selection, shared-directory write boundaries, and result synthesis while preserving the dispatcher identity, tool-specific guidance, and tool-based menu description.

**Migrating an old `preset-acp-dispatcher` override.** Users who never overrode that row can keep their configuration. Remove any override targeting the old row. If it only enabled read-only file tools, replace it with the first example. For an unmatched row rc.5 logs `patch: entry "preset-acp-dispatcher" not found`, skips the override, and continues loading the profile. Ignoring the warning drops the customization. If you previously disabled the old row, set `disabled: true` on `acp-dispatcher-settings`.

To customize the entire persona (including identity and tool guidance) or add other plugins, disable the new declaration row and use a top-level `- insert:` to add your own complete `@deepseek-ai/dsh-agent-preset` declaration in the same profile edit. You can move your old row and its entire `config` into that list. Keep `config.id: acp-dispatcher` so existing sessions retain their preset identity and only one declaration registers it. Restart DSH after migrating and select ACP Dispatcher in a new session.

### ACP Workflow · Run a workspace template

Role dispatch is on by default (`roles: true`). Once you define roles in the workspace’s `.agents/acp-team.yml`, pass a `role` to `acp_chat_send` to assign work by name. The `workflow` switch defaults to `false` and controls only the `acp_workflow` template tool. Combining `roles: false` with `workflow: true` causes a configuration error at load time.

To run the template below, set `workflow: true` in the plugin’s top-level `config`, restart DSH, and save the example as `.agents/acp-team.yml` at the workspace root. The reviewers work independently on the default backend, and the final step returns both reviews to the main model. To assign a role to your configured Codex backend, add `backend: codex` to its blueprint. [More templates, including one with an editor role](docs/acp-team.example.yml)

```yaml
roles:
  - { name: reviewerA, cwd: ., summary: "Correctness reviewer", seeding: "Review for correctness." }
  - { name: reviewerB, cwd: ., summary: "Maintainability reviewer", seeding: "Review for maintainability." }
templates:
  - name: dual_review
    params: [target]
    steps:
      - { id: review, parallel: [reviewerA, reviewerB], prompt: "Review {target}." }
      - { id: collect, merge: { mode: return_to_model } }
```

**Run the review.** Ask “Run `dual_review` on `src/pool.ts`” in the main conversation. The model calls `acp_workflow({ template: "dual_review", params: { target: "src/pool.ts" } })`. On first use of a role in this session, the plugin creates its chat from the blueprint, sends the `seeding` instructions, registers the chat in the roster, and sends the review assignment. A progress card in the conversation shows each step and participant’s status. The sidebar’s **Workflows** section shows the current step and the five most recent finished runs.

| Object | Scope | What it records |
| --- | --- | --- |
| Workflow templates (`templates`) | Workspace, shared by sessions in that workspace | How roles work together, including step order, parallel participants, and how results are merged. |
| Role blueprints (`roles`) | Workspace, shared by sessions in that workspace | Who each role is, including its `backend`, working directory (`cwd`), and initial instructions (`seeding`). |
| Roster instance | DSH parent session, one roster per session | The plugin uses the `ownerSessionId` to track which `chatId` belongs to each role in that session. |

A blueprint’s optional `summary` describes the role’s responsibility in one sentence. When a role’s chat is first created with `seeding`, the worker receives its role name, its teammates and their responsibilities, then its own instructions. With no `seeding`, it goes straight to the first assignment. The main model can call `acp_team_list` to see each role’s summary and whether it is unprovisioned, idle, or running in this session.

For example, when sessions 1 and 2 run `dual_review` in the same workspace, they read the same template and role blueprints. Reviewer A (`reviewerA`) maps to a different chat in each roster. A follow-up from session 1 using `acp_chat_send` with `role: reviewerA` continues session 1’s review. After editing a blueprint, use `acp_chat_close` with the role name in the current session to clear its binding. The next assignment creates a chat from the updated blueprint (D27).

## Reference

### Model tools

| Tool | When to use it |
| --- | --- |
| `acp_backend_status` | Read version support, readiness, the new-chat default, and suggested actions without launching a CLI. |
| `acp_backend_usage` | Registered when a backend is explicitly configured with `protocol: codex`. Read the plan, percentage used, and reset time. Set `refresh: true` to force a fresh read. |
| `acp_chat_start` | Open a persistent chat and get its `chatId`. Specify `backend` to select among configured backends. |
| `acp_chat_send` | Start the next turn, reconnecting as needed. A chat runs one turn at a time. Sending again while it is busy returns an error. |
| `acp_chat_list` | Find subagent chats created in the current DSH session, including chats whose processes have been released. |
| `acp_chat_steer` | Add instructions to a turn in progress. The tool reports when the backend does not support steering. |
| `acp_chat_close` | Release the process for later reconnection, or use `purge` to delete local records. To manage kiro's remote records, list them with `kiro-cli chat --list-sessions` and remove them with `--delete-session`. |
| `acp_team_list` | Read-only view of the workspace roles, their summaries, the backend each one runs on, and their state in this session. Not registered with `roles: false`. |
| `acp_workflow` | Run a multi-role workflow by template name and parameters when `workflow` is enabled. |

**Background jobs.** With both `dsh-jobs-local` and `dsh-tool-jobs` installed on the host, sending a message or starting a workflow immediately returns a `jobId`. The model reads the result with `job_output` after the completion notification arrives. It can stop a running job with `job_kill`. By default, the plugin blocks only `job_output` with `wait: true` on running `acp-chat` jobs. Set `allowChatJobWait: true` to allow those reads. Under either setting, the model can use the host’s `wait_agent`, when available, to wait in the current turn for a completion notice or new user input. Without a jobs service, the call returns its result synchronously. Installing only the job registry leaves the controller missing and causes an error (D17, D22).

**Session recovery.** By default, the pool releases a process after 30 minutes of inactivity (deferred while another member in the same Bot group is actively running). If the remote session is known to be lost or the backend does not advertise session loading, the plugin starts a fresh session and prompts for any context the agent needs. The same fallback applies on the next send after three consecutive turn errors in the same chat and pool instance. A load failure with an unknown cause returns an error and preserves the existing binding. The registry defaults to `$DSH_HOME/storages/acp-resume/registry.json`. Alongside it, `turns/<chatId>.jsonl` stores the latest 200 turn records in plain text. [Recovery and logging decisions (D6, D18)](DECISIONS.md)

**Development and verification.** Run `pnpm install`, `pnpm build`, then `pnpm test`. Without a checkout of the official source, 24 tests that use real subprocesses are skipped under D8. Tests with kiro-cli have confirmed that a chat retains its context after process termination. The full smoke test with kiro-cli is still pending. The Codex adapter passes its mock regression suite, with live integration testing still pending. [Architecture](DESIGN.md) · [Verification status](IMPLEMENTATION-PLAN.md) · [MIT license](LICENSE)
