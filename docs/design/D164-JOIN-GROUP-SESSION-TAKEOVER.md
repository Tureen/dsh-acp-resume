# D164 · Bot 入组会话接管自省与修订方案（修订 D100 / D101 / D107）

> 起因：用户实测将正在运行的未入组 Bot「问题分析」（`chat-4f2c`，20 轮对话）加入群组时，宿主因 `!this.live.get(entry.chatId)?.busy` 将其静默排除并新建了空白会话 `chat-82cf`；入组确认弹窗只告知「历史对队友可读」，未告知「不会复用旧会话」，注册表亦无任何跳过溯源。

---

## 一、自省五问（先查事实、再定方案）

### 1. D107 说的「接管」= 同一 `chatId`。4 条件里哪些是产品意图、哪些是实现方便？busy 时换 `groupId` 的真实技术风险是什么？
核 `src/pool.ts:3831-3838` `addGroupBot` 筛选可接管会话的 4 个条件：
- **`entry.direct === true`（产品意图，保留）**：与 `assertGroupEligibleChat` 一致，只允许独立直聊会话入组，避免把 1.x 派工/工作流会话误拖进群。
- **`entry.ownerSessionId` 为空（产品安全红线，保留）**：绑定了主会话的伴随直聊挂载了主会话只读 MCP 桥（D99），绝不允许入组以防主会话私密对话跨群泄露（D44/D96）。
- **`groupOfChat(entry.chatId) === undefined`（产品意图，保留）**：守 D106 单组归属唯一；已归属他组的 Bot 入新组必须走独立副本 Fork。
- **`!this.live.get(entry.chatId)?.busy`（纯实现方便，必须去掉）**：核 `addGroupMember` → `refreshGroupMembersContext` → `scheduleMcpRefresh(chatId, { revokeNow: false })`（`src/pool.ts:7205-7238`）及 `send` 的 `finally` 结算路径（`src/pool.ts:2968-2985`）：
  - **busy 时加入群组并不会杀进程、不会打断当前轮、也不会破坏状态**——`scheduleMcpRefresh` 遇到 `live.busy` 或 `starting.has(chatId)` 时仅打标 `dirtyMcpChats.add(chatId)`，等当前轮正常结算后才优雅释放进程，下一轮通过 `session/load` 重连并自动挂载群组 MCP 与群成员指令；
  - 当前在途 1:1 轮因 `inFlight.groupId === undefined`，被 `GroupRoomView.tsx:4683` `roomRunningMembers` 干净隔离，不会污染群房间流，若群内主动 `@` 插话则走 D101-A `steeredGroupReply` 正确回写；
  - 唯一真实影响是**在途那一轮本身尚未挂载群 MCP 工具**，需等该轮结束后的下一轮才生效——这是一个完全可向用户明说、零破坏的预期，绝不该因此静默新建空白会话抛弃 20 轮上下文。

### 2. 「排除后新建」是三选一里最差的那个，当时为什么选了它？
核 `git show c158f64`（2026-12-10 D101-B / v1.9.2-B）：
- `c158f64` 当时实现的是「同一 Bot 多组专属会话」，`addGroupBot` 原意是**只复用 0 轮空壳会话**（`turnCount === 0 && turnLog.read().length === 0 && !busy`），只要有历史或正在跑就新建专属会话。
- 隔天 2026-12-11 D107（v1.9.4）改为「单组归属 + 未入组 Bot 首次入组直接接管现有会话」时，只删掉了 `turnCount === 0` 和 `turnLog.read().length === 0`，**漏删了 `!this.live.get(entry.chatId)?.busy`**，也未在 `DECISIONS.md` 记明排除边界，更未在 UI 确认弹窗说明会话处理方式，遗留了「静默新建」的断裂体验。

### 3. 快速直聊入组不接管的产品理由是什么？
区分两类直聊：
- **带 `ownerSessionId` 的主会话伴随直聊**：绑定特定 DSH 主会话且挂载主会话只读 MCP 桥，出于隐私隔离红线（D44/D96/D99）永不接管入组。
- **无 `ownerSessionId` 的独立快速直聊（无 `botId`）**：它没有 Bot 身份档案（名称/职责/长期记忆）；现有「转为 Bot 并加入组」入口实际是以该目录为初值创建全新 Bot 与全新会话，保留原快速直聊记录在原区不迁移——产品上避免把一次临时探索会话硬套成长期 Bot 历史，但**必须把「新建会话、原快速直聊保留不带入」明说出来**，不能让用户误以为历史被迁移进群。

### 4. 用户该在什么时候知道？弹窗该说什么？运行中「加入组」钮该是什么态？
- **在点击「加入组 / 添加成员」弹出确认弹窗的那一刻必须把会话处置说透**，绝不静默决策：
  - **未入组 Bot 空闲（有现有会话）**：按钮可点；弹窗明示「将直接接管现有会话（保留全部对话上下文），加入后之前的对话记录将对同组成员可读。」
  - **未入组 Bot 正在运行（busy）**：按钮**保持可点**（不强行锁死让用户干等），成员候选旁标出运行中态，确认弹窗**明确提示运行态与接管行为**：「该 Bot 当前有对话正在运行。确认加入后将直接接管现有会话（不会新建空白会话，保留全部历史）；当前这一轮会继续跑完，完成后自动接入群组协作上下文，历史记录将对同组成员可读。」（用户若想等跑完再加，可点「取消」）。
  - **未入组 Bot 尚无会话**：弹窗明示「当前尚无对话会话，加入后将为其新建群组专属会话。」
  - **已入组 Bot（跨组 Fork）**：沿用 Fork 确认弹窗，明示创建独立副本与全新会话、不带原组历史与黑板。
  - **快速直聊「转为 Bot 并加入组」**：在 `CreateBotModal` 顶部展示提示条，明示将基于该目录创建独立 Bot 与新会话、原快速直聊记录保留在快速直聊区不带入群组。

### 5. 注册表该记什么让入组来源可追溯？
在 `GroupMember`（`registry.json` 的 `groups[].members[]`，D6 纯加法可选字段、旧记录 100% 兼容）增加：
- `joinedFromChatId?: string`：接管时记被接管的 `chatId`（等于自身）；Fork 或因确实无符合条件会话而新建时，若存在关联源/跳过会话则记其 `chatId`。
- `joinDisposition?: 'taken-over' | 'created-fresh' | 'forked'`：记录本次入组对会话的处置结果。
- `joinSkipReason?: 'forked-from-group' | 'no-existing-session' | 'owner-bound' | 'non-direct'`：仅未接管而新建时记录原因。
- 不修改用户已遗留的存量数据；`GroupRoomView` 的「查看入组前的对话（只读）」继续展示同 `botId` 且 `groupId === undefined` 的存量遗留会话，并额外支持 `member.joinedFromChatId` 指向的旧会话。

---

## 二、落地清单
1. `src/bot-group-store.ts` / `src/pool.ts` / `src/panel.ts` / `src/client/face.ts`：去掉 `addGroupBot` 的 `!busy` 排除；新增 `joinedFromChatId` / `joinDisposition` / `joinSkipReason` 落盘与回传。
2. `src/client/MainMonitor.tsx` / `src/client/WorkbenchModals.tsx` / `src/client/GroupRoomView.tsx` / `src/client/locales.ts`：补齐全部入组弹窗的会话处置文案（idle 接管 / busy 接管 / 无会话新建 / 跨组 Fork / 快速直聊转 Bot 提示），确保「查看入组前的对话（只读）」可稳定查看存量旧会话与 `joinedFromChatId` 来源会话。
3. `DECISIONS.md`：补记 D164 并明示修订 D100 / D101 / D107。
4. 变异测试：`tests/d164-join-group-host.spec.ts` + `tests/d164-join-group-ui.spec.tsx`（5 条全覆盖）+ 隔离 DSH 0.3.0 真机 2 张截图。
