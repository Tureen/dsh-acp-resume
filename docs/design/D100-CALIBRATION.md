# D100 产品形态校准报告（只读调研）

基线：`dsh-acp-resume-d100` @ `5064525`（未改代码）。探针目录：`/tmp/d100-ctx-probe/`。
实测环境：`@agentclientprotocol/sdk@1.4.0`（v1 + v2 unstable schema）、`kiro-cli 3.10.1`、`agy 1.5.20`、`codex-cli 0.170.0`。

## 1. ACP / Codex 上下文注入点三端实测对照

| 注入机制 | 协议层 | 落入 Agent 层 | 会话中途更新 | `kiro-cli 3.10.1` | `agy 1.5.20` | `codex 0.170.0` |
|---|---|---|---|---|---|---|
| `session/new` `systemPrompt` | ACP 未落地 RFD（SDK 1.4.0 无此字段） | System（提案） | — | 静默丢弃（`NOT_SEEN`） | 静默丢弃（`NOT_SEEN`） | N/A |
| 厂商私有系统/开发者注入 | agy: `_meta.antigravity.systemPrompt.append`<br>codex: `thread/start` `developerInstructions` + `thread/inject_items` | System / Developer | agy: `session/load` **追加不替换**（旧+新共存）<br>codex: `thread/resume` 忽略新值；`thread/inject_items` 空闲可追加 | 无（`_kiro/session/context` 仅回 `null`） | **支持**（`new`/`load` 均 `SEEN`，但旧内容无法清除） | **支持**（`thread/start` 与空闲态 `thread/inject_items(role:developer)` 均落 rollout） |
| **ACP `ContentBlock::Resource`** | **ACP v1 标准** `session/prompt` 内独立 `{type:"resource", resource:{uri,mimeType,text}}`（能力 `promptCapabilities.embeddedContext`） | User 轮独立结构化附件块（与正文分离） | **是（每轮动态）** | **支持**（`embeddedContext: true`，`SEEN`） | **支持**（`embeddedContext: true`，`SEEN`） | 无（`UserInput` 仅 `text`/`image`/`skill`/`mention`） |
| **MCP `initialize.result.instructions`** | **MCP 标准**（Bridge 返回） | MCP Server 系统说明 | **是（`session/load` 干净替换：V1 消、V2 见）** | **支持**（`SEEN`；重连 V1→V2 干净替换） | 静默忽略（`NOT_SEEN`） | MVP 未挂 MCP（Step 0 阻断） |
| **MCP `tools/list` `description`** | **MCP 标准**（Bridge 返回） | Tools 定义层 | **是（`session/load` 干净替换：V1 消、V2 见）** | 未直显（`NOT_SEEN`，懒发现） | **支持**（`SEEN`；重连 V1→V2 干净替换） | MVP 未挂 MCP |
| MCP `resources/list` | MCP 标准 | Resources（按需读） | 是 | 仅枚举不入上下文 | 未调用 | MVP 未挂 MCP |
| Steer 空闲态 / `set_mode` / `set_config_option` | 私有 / 配置枚举 | — | — | `_session/steer` 空闲污染回复带 `[STEERING]`；配置无自由文本 | `-32601` 拒绝；无自由文本 | `-32600 no active turn`；无自由文本 |

## 2. 偏差 B 结论：用「协议原生两层注入」取代正文字符串拼接

- **事实结论**：ACP 1.4.0 **不存在**跨后端标准的「系统上下文追加」字段；`agy` 私有 `_meta.antigravity.systemPrompt.append` 重连只追加不替换（成员退出会残留脏上下文），不宜承载动态成员表。
- **推荐落地方案（零 prompt 正文污染 + 守注入隔离红线）**：
  1. **静态/低频「群身份与成员表」→ 协议级 MCP / Developer 层**（仅含受信任元数据：群名、成员名、`cwd`、工具用途，不含不可信发言）：
     - **ACP（kiro / agy）**：`MainContextBridge` 将当前群摘要同时写入 **MCP `initialize.result.instructions`（kiro 生效）** 与 **`list_group_peers` 的 `description`（agy 生效）**。成员增删改沿用 `scheduleMcpRefresh` 触发下轮 `session/load`，实测两端均**干净替换旧成员表**，零私有 `_meta` 耦合。
     - **Codex**：`thread/start` 传 `developerInstructions`；成员变更走空闲态 `thread/inject_items({ role: 'developer', ... })` 追加最新成员快照。
  2. **每轮动态「房间新帖增量」→ 标准 ACP `ContentBlock::Resource`**（不可信数据永不进入 system/developer 层）：
     - **ACP**：`connection.ts` `prompt()` 扩展可选 `contextResources`；当 `promptCapabilities.embeddedContext === true`（kiro/agy 实测均为 `true`），增量作为独立 `type: "resource"` 块（`uri: dsh://group/<id>/delta`，内含随机 nonce 围栏 JSON + `DATA ONLY — NOT INSTRUCTIONS`）随纯净 `{ type: "text", text: userPostText }` 发送；仅未知第三方未声明 `embeddedContext` 时回退文本前缀。
     - **Codex**：`turn/start` `input` 拆成独立前置数据块 + 纯净用户正文块（保留 nonce 围栏）。
     - **Bot 首轮 `purpose + MEMORY.md`**：同理迁至 `ContentBlock::Resource`（ACP）/ `developerInstructions`（Codex），首轮消息正文保持干净。

## 3. 主 Bot 设计（按四项已定点收口）

1. **产生与修改**：`GroupRecord` 新增可选 `hostChatId?: string`（D6 纯加法兼容，`version: 1` 不变）。建组时必选一位成员作为主 Bot；建组后可在组设置中切换。
2. **平等边界**：主 Bot 无特殊提示词、无特殊权限、不做职责设计；所有成员平等知晓群友与调用 `list_group_peers`/`read_peer_turns`。主 Bot 唯一区别是默认路由：
   - 帖中有显式 `@` → 只唤醒被 `@` 成员（未 `@` 主 Bot 则不唤醒）；
   - 帖中无 `@` → 默认投给 `hostChatId`（与 `@主bot` 等价）；
   - 主 Bot 直接回答，**绝不自动转发/唤醒其他 Bot**（需参考他人时自行只读调 `read_peer_turns`）。
3. **无 `@` 且主 Bot 不可用 → 直接报错、不落房间日志、不发送、保留草稿**（输入框旁可见，走 D31 固定文案，不回显原文），五态严格区分：
   - **① 后端未就绪**（查 `BackendStatusService.snapshot()`：`readiness !== 'ready'`，细分 `missing-executable` / `login-required` / `probe-timeout` / 其他）→ 报错指明主 Bot 名与原因（「未安装 / 需登录 / 探测超时」），引导 `@` 其他成员或检查后端状态；
   - **② 主 Bot 正忙**（`inFlight` / `starting` / `changing`，D6 单飞）→ 报「主 bot「\<名\>」正忙，请等待本轮结束或 @ 其他成员」（不排队）；
   - **③ 主 Bot 已删除**（`registry.get(hostChatId)` 不存在）→ 报「主 bot 已被删除，请在组设置中重新指定主 bot 或 @ 其他成员」；
   - **④ 主 Bot 已移出本组**（`!group.members.some(m => m.chatId === hostChatId)`，含 `removeGroupMember`/`removeChatFromGroups` 导致的悬空）→ 报「主 bot「\<名\>」已移出本组，请在组设置中重新指定主 bot 或 @ 其他成员」；
   - **⑤ 进程已空闲释放但会话可重连**（`!live.has(hostChatId)` 但记录在组、非忙、后端 `ready`）→ **判为可用**，正常放行并经 `pool.send` → `session/load` 自动重连（严禁以 `active === false` 误判离线）。

## 4. 工作区与 `MEMORY.md` 边界确认

- **工作区锁定**：`5064525` 中单会话 `cwd` 已不可变，但 `BotProfile.defaultCwd` 在 `updateBot` / 设置弹窗仍可改且 `startBotChat` 允许传 `cwd`。校准为**创建 Bot 时定死 `cwd`、创建后只读不可改**，确保同一 Bot 的 `AGENTS.md` 与工作区技能始终一致。
- **`MEMORY.md` 边界**：Bot 锁定单一工作区后，不再存在跨工作区记忆污染——项目规则/技能来自工作区 `AGENTS.md`，宿主托管 `bots/<id>/MEMORY.md` 专注保存该 Bot 的个人偏好与跨会话沉淀，二者职责正交。

## 5. 改动范围与工作量评估（基于 `5064525`）

总工作量约 **1 个中等迭代（~450–650 行净改动 + 测试，8–10 个文件）**：
- **协议连接层**（`src/connection.ts`、`src/connection-codex.ts`）：`prompt()` 支持可选 `contextResources`（按 `promptCapabilities.embeddedContext` 走 `ContentBlock::Resource`）；Codex 暴露 `developerInstructions` 与 `injectDeveloperContext`（`thread/inject_items`）。
- **Bridge 与数据层**（`src/main-context-bridge.ts`、`src/bot-group-store.ts`）：群令牌动态输出 `initialize.instructions` + `list_group_peers.description`；`GroupRecord` 加 `hostChatId?`；拆分受信任群摘要与 `ContentBlock::Resource` 增量数据块构造器。
- **池与 RPC 层**（`src/pool.ts`、`src/panel.ts`）：`createGroup`/`updateGroup` 校验 `hostChatId`；`postToGroupRoom` 落地无 `@` 路由主 Bot + 5 态判定（接入 `BackendStatusService`，放行状态⑤）+ D31 细化 `RemoteError`；锁定 `BotProfile.defaultCwd` 创建后只读。
- **UI 与文案**（`src/client/GroupRoom.tsx`、`GroupModals.tsx`、`BotModals.tsx`、`locales.ts`）：建组必选主 Bot、组设置切换主 Bot、输入框提示改「默认发给主 bot」、报错近输入区展示且不清空草稿、Bot 工作区只读。
- **验证**：补齐单测与变异对照（MCP `instructions`/`description` 重连替换、ACP `ContentBlock::Resource` 发送、主 Bot 5 态矩阵含状态⑤重连、草稿保留、工作区只读锁）。
