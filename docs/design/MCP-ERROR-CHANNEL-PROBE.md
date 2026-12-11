# MCP 参数错误走哪条通道：模型实际看到什么（2026-12-11 实测）

**结论：kiro-cli 3.10.2 和 agy 1.5.20 都把 `-32602` 和 `isError` 两条通道的报错原文交给了模型，Bot 都在下一次调用里改对了。** 所以「换通道」修不了任何已观察到的问题，只是对齐规范（MCP 2025-11-25 / SEP-1303），可以作为低优先级的小改动顺手做。真正挡住我们报错的是另一件事：agy 会先按参数表（`inputSchema`）在客户端校验，参数表能表达的错误（`required`、`maxLength`）根本到不了我们的服务端。agy 的模型只能看到 agy 自己生成的通用报错，我们写的「pass expectedVersion=3」它永远看不到。

## 1. 合成探针：同一句报错，两条通道

探针是一个 stdio MCP 服务 `chanprobe`，提供两个同形工具。首次调用一律拒绝，报错里带一个随机码，例如 `Retry the same call with code="RPC-8604"`：`probe_rpc` 用 JSON-RPC `-32602` 拒，`probe_tool` 用 `isError: true` 加文本拒。随机码猜不出来，所以重试时带对了码，就说明模型读到了报错原文。

| 端 | `-32602`：模型看到的原文 | `isError`：模型看到的原文 | 能否据此改正 |
| --- | --- | --- | --- |
| kiro 3.10.2 | `MCP tool call failed: probe_rpc rejected: … code="RPC-8604".` | `MCP tool error: probe_tool rejected: … code="TOOL-1799".` | 两条都能。重试带对了 `RPC-8604` 和 `TOOL-1799`；kiro 会话转录 `messages.jsonl` 里的 `tool_result.content` 就是左边两列原文 |
| agy 1.5.20 | `Encountered error in tool execution: calling "tools/call": probe_rpc rejected: … code="RPC-7501".` | `Encountered error in tool execution: probe_tool rejected: … code="TOOL-1126".` | 两条都能。重试带对了 `RPC-7501` 和 `TOOL-1126`；agy 会话库里存着同样的原文 |

- **差别只在前缀：** kiro 把协议错误标成「call failed」、把工具错误标成「tool error」；agy 在协议错误前多加一段 `calling "tools/call":`。
- **ACP 状态相同：** 两端两条通道都上报 `failed`，所以我们面板上都显示「失败」，看不出区别。

## 2. 我们的真实 Bridge：故意违规

实验用 main `2c95ef6` 构建出的 `AcpSessionPool` 加 `MainContextBridge`，建了一个群和两个 Bot。T-1 先推到 version 3。服务端的回包由 tap 在线路上逐帧记录。

| 违规 | 服务端返回（线路实录） | kiro：模型看到 → 行为 | agy：模型看到 → 行为 |
| --- | --- | --- | --- |
| 写记忆 10,405 字节（超出 8 KiB） | `-32602`：`your memory section (10405 bytes) does not fit … condense your section to at most 8170 bytes and retry` | `MCP tool call failed: ` + 原文 → 合并成 1 行（140 字节），**第 2 次成功** | `Encountered error in tool execution: calling "tools/call": ` + 原文 → 照着 8,170 字节的上限裁到刚好以内，**第 2 次成功** |
| `update_task` 不带 `expectedVersion` | 服务端准备返回 `-32602`：`update_task requires expectedVersion: task T-1 is at version 3; … pass expectedVersion=3` | kiro **不在客户端预检**，请求到达服务端 → 看到上面原文 → 带 3 重试，**第 2 次成功** | agy **在客户端就拦下了**：`Encountered error in tool validation: invalid arguments:\n- missing property 'expectedVersion'`，线路上没有这一帧 → 模型**猜了 1** → 我们返回 `isError` 冲突，里面带 `actual_version: 4` → 带 4 重试，**第 3 次成功** |

agy 那一列 T-1 是 version 4，因为 kiro 那轮先把 T-1 改过一次。

## 3. 结论：改不改、怎么改

1. **通道：改成 `isError`，但列为低优先级。** 现在的分布是这样的：版本冲突和每轮写入上限走 `isError`；参数校验和业务规则（记忆超限、缺版本、`done` 不带 `outcome`、未知成员、任务不存在）走 `-32602`。理由不是「Bot 看不到报错」，这次实测否定了这个担心。理由有三：一是对齐规范；二是给没测过的客户端兜底，比如走不带前缀命名的自定义 ACP 后端；三是两类错误统一走一条通道。改动只涉及 `src/main-context-bridge.ts` 里 `MainContextArgError` 的一处捕获。未知工具和请求格式错误仍保留协议错误。
2. **更该改的是参数表和描述。** agy 会先拿参数表拦错误，所以参数表能表达的约束，我们服务端写的提示到不了 agy 的模型。
   - **`update_task` / `delete_task`：** 在描述里写明「不知道版本时先调 list_tasks；版本写错时，返回的冲突里会给出当前版本」。冲突那条路这次已经验证有效。
   - **不建议去掉 `required`：** 去掉之后，我们那句精确提示能直达 agy，但参数表就不再如实反映「必须带版本」，Bot 漏传会更常见。
   - **代价：** 照现状，agy 比 kiro 多 1 次调用（3 次对 2 次）。
3. **长度类报错：** 字数上限写进字段描述（审计第 2 条），agy 的模型才能在下笔前知道。kiro 看到的是我们服务端的原文 `acp-resume: notes must be at most 1000 characters`，应补上当前长度和超出部分该放哪。这一点我是从 kiro 不预检 `required` 推断它也不预检 `maxLength`，这次没有实测 `notes` 超长。

## 4. 方法、局限、隔离

- **样本：** 每个格子只跑了 1 次；Bot 用的是各自的默认模型。只测了 kiro 和 agy，Codex 和自定义 ACP 后端没有测。
- **没有启动 DSH：** 我自己写了一个最小 ACP 客户端直连 kiro-cli 和 agy，在 `session/new` 里挂 `mcpServers`；只批准探针工具的权限请求，其他一律拒绝。子进程环境带 `SSH_CONNECTION`，`PATH` 最前面放了假 osascript（拦截记录为 0 次）。因为没有 DSH，也就没有目录选择器，pin 选择器和 `--dump-config` 不适用。
- **Bridge 的连接方式：** kiro 连 Bridge 时用原名 `dsh_group_context`。agy 连 Bridge 时改名为 `chanbridge`（工具名随之变成 `mcp_chanbridge_*`，我在提示里给出了这些确切名字），用户正在使用的 agy 全局缓存 `~/.gemini/antigravity-cli/mcp/dsh_group_context` 全程没碰。
- **并行情况：** 每次跑 agy 前都用 `ps` 查过。第一次跑时，另一路探针（`/tmp/d194-mcp-error-probe`）的 agy 也在运行。它在临时目录里，不是组测试，用的 MCP 名也和我的不同，所以我没有等。第二次跑时，只剩用户桌面 DSH 下的 agy。
- **清理：** 我的 2 个 kiro 会话（含 `session-index` 条目）、2 个 agy 会话（`.db`、`brain`、`annotations`、日志）、`mcp/chanprobe` 和 `mcp/chanbridge` 两个缓存目录、`/tmp/mcperr` 都已删除。
- **留存：** 探针代码和证据在 `mcp-error-probe/`。证据里的 token 已脱敏，且 token 已随 Bridge 关闭失效。`src` 没有改动。
