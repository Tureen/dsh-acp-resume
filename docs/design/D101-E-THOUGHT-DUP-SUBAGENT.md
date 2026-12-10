# D101-E 调研：群房间双「思考中…」根因、汇总与明细并存、ACP 子 Agent 协议

基线：`dsh-acp-resume-d101-a` (`c94b679`，只读，未改源码)；真实日志只读。

## 一、最底部两行重复「思考中…」——根因与修法

- **结论**：**纯 UI 重复渲染 bug**（不是子 Agent 思考串流，不是内存/日志交接双份，也不是块序错乱）。
- **代码位置**：`src/client/GroupRoomView.tsx:1143-1155`（`GroupRunningMemberCard`）。
  - `expanded === true` 时，L1143–1151 渲染 `[data-room-live-process]` → `<TurnBlocks blocks={frame.blocks} live ... />`，其末尾 `thought` 块由 `ThoughtView`（`src/client/turn-blocks.tsx:1656`）渲染出**完整**最新一行：`思考中… Subagent evidence retrieved ... obscures the raw data`。
  - 紧接其下，L1152–1154 **无条件**渲染 `[data-room-live-summary]`，调用 `summarizeLiveActivity(frame?.blocks, t)`（`GroupRoomView.tsx:160-161`），读取**同一个末尾 `thought` 块**并将 `firstLineOf(tail.text)` 截断至 **96 字符 + `…`**，导致下方又叠出一行截断版 `思考中…`。
- **真实日志佐证**（只读核验）：
  - `groups/grp-93c019d6965f.jsonl` `seq: 1` (`19:20:28`) → `chat-c3de1c99-545c-48f1-9701-d4962e97b3e5`（`agy`，`remoteSessionId: 8c68aadd-3dde-402a-8e68-1f28dc206a59`；因该轮尚在途，`turns/chat-c3de...jsonl` 尚未落盘）。
  - 对照 `agy` 在途转录 `8c68aadd.../transcript.jsonl` 真实时间序：`step 15 (11:20:55Z)` `PLANNER_RESPONSE`（thought + `update_steps` + `4×invoke_subagent` + `2×search_web`）→ `step 26 (11:21:54Z)` `PLANNER_RESPONSE`（阶段性正文 `text`「已通过群上下文对齐了…我已启动 4 个并行源码取证…」）→ `step 27 (11:25:54Z)` `SYSTEM_MESSAGE`（子 Agent 完成唤醒）→ `step 28 (11:25:54Z)` `PLANNER_RESPONSE`（`thinking`「Subagent evidence retrieved with precise file locations...」+ `write_file`）。**正文之后再出现「思考中…」是真实的流式顺序**。
- **修法（1 行）**：`GroupRoomView.tsx:1152` 将 `[data-room-live-summary]` 改为 `{!expanded ? (<div ... />) : null}`——收起态显 1 行活摘要，展开过程后不再重复渲染。

## 二、ACP 子 Agent 协议与三端私有通道实测

- **直接回答用户**：**ACP 1.4.0 没有子 Agent 交互协议；我们目前看不到子 Agent 内部的实时执行进度。** `Run invoke_subagent <1秒` 仅代表「异步派发请求」秒返回，子 Agent 在后端后台运行，其内部工具/思考不对 ACP 客户端可见。
- **协议核验**：`node_modules/@agentclientprotocol/sdk/dist/schema/types.gen.d.ts:3410-3440` 的全部 15 个 `SessionUpdate` 分支无任何 `subagent`/`child`/`collab` 类型；全包检索为 0。
- **三端私有通道对照**：

| 后端 | 协议/私有通道实测结果 | 能否看到子 Agent 实时内部进度 |
| --- | --- | --- |
| **agy 1.5.20** | 真机探针 `/tmp/d101-e-probe/probe-agy-subagent.mjs`（会话 `ec235a35`，全量抓包 13 条原始 `session/update`，`unknownMethods: []`，`metaKeys: {}`）：`invoke_subagent` 仅发标准 `tool_call`（`rawInput: {Prompt,Role,TypeName}`）与 58ms 后 `tool_call_update(completed)`，**无 `rawOutput`/`content`，连子 `conversationId` 都不返回**。随后 16.6s（`11:31:28.8`→`11:31:45.4`）子 Agent 后台读文件并回传 `"1.9.0"`（已由 `ec235a35` 转录 step 2–5 证实），期间 ACP **零通知、零 `_meta`**；`initialize._meta.antigravity` 仅含 `{tier, systemPrompt.append}`。 | **不能**（协议层完全黑盒；且无合法契约去爬 `~/.gemini/.../brain/` 本地私仓） |
| **codex 0.170.0** | `codex app-server generate-ts`（`/tmp/d101-e-probe/codex-ts/v2/ThreadItem.ts:100-145`）：私有 JSON-RPC 有 `collabAgentToolCall`（含 `tool`、`status`、`receiverThreadIds`、`agentsStates: Record<id,{status,message}>`）与 `subAgentActivity`（`started\|interacted\|interrupted\|completed` + `agentThreadId`/`agentPath`）。现 `src/connection-codex.ts:347-480` 尚未映射，均落入 `return undefined`。 | **半可见（仅生命周期与状态摘要）**；不推送子线程内部逐帧 tool/thought，需另订阅子 `threadId` |
| **kiro-cli 3.10.1** | 二进制检查：`crates/chat-cli-v2/src/agent/acp/subagent_tool.rs`（`use_subagent`/`agent_crew`）走同步 `tool_call`/`tool_call_update`；仅内置 TUI 有 `chat.subagent.showPipeline` 等开关，ACP 层无 `_meta.kiro` 子 Agent 进度通道。 | **不能**（仅同步工具起止与最终结果） |

## 三、汇总行与逐条明细并存——判定

- **设计如此，非 bug**（`src/client/turn-blocks.tsx:1507-1555` `ProcessGroupRow` + `segmentTurnBlocks`）。
- **为何在途时已显示闭合汇总文案**（「已调用了工具，执行了命令，已搜索代码等」）：`step 26` 的阶段性正文 `text` 块作为叙事断点，提前闭合了其前面的连续工具/思考段（`closed: true`、`hasTail: false`）。
- **为何汇总与明细同屏**：`ProcessGroupRow` 默认收起（`open = false`）；用户手动点开后，`<DisclosureRow keepContentWhenOpen ...>`（L1511）按 DSH `ChatGroupSeat` 交互故意保留顶部汇总行作为收起按钮，下方 `[data-process-group-body]` 展开成员明细。

## 四、子 Agent 进度呈现建议（MVP 判断）

- **不强做跨端「子 Agent 实时监控」**：ACP 标准与 `agy`/`kiro` 均无实时通道，靠轮询私有磁盘转录文件既违背隔离边界也无稳定性保障，**不值得做**。
- **可顺手做的低成本透明化（均复用现有 `ToolCard`，零新协议）**：
  1. **`agy` 展示层**：当 `tool_call` 为 `invoke_subagent` 且含 `rawInput.Role` 时，折叠行标题显示 `派发子 Agent · <Role>`（提示这是异步派发而非已跑完），消除 `<1秒` 带来的完成错觉。
  2. **`codex` 映射层**：在 `connection-codex.ts` 补接 `collabAgentToolCall` 与 `subAgentActivity` 到 `tool_call`/`tool_update`，使 Codex 多 Agent 协作时能看到子线程启动/完成及 `agentsStates` 摘要（当前直接被丢弃）。
