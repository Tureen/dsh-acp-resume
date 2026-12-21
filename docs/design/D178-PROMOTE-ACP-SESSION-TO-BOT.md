# D178 · ACP 会话原地升级为 Bot（终稿）

> **范围（已拍板；2026-12-21 2.3.1 修订）**：将已有 1.x ACP 会话原地升级为 Bot（会话不变、支持 Bot 工作台直聊与按 D100 隐私弹窗正常入群；2.3.0 曾自加「带 `ownerSessionId` 禁入群」限制，回查 D44/D96/D100 无决策依据，已在 2.3.1 完整回撤）。

## 对 lead 四条判断的审核
1. **两套持久化是一套（基本对，补 2 处）**：`registry.json` 与 `turns/<chatId>.jsonl` 确为同一套，且未入组 Bot 直聊与 1.x 右侧栏共用同一个 `ChatDetailBody` 与轮日志读取路径；**补**：独立附件目录 `chats/<chatId>/{images,files}/` 随 `chatId` 天然延续，主会话 `workflows/<ownerSessionId>.jsonl` 为只读历史记录不迁移也不受影响。
2. **用 `botId` 持久化隐藏（对，纠正 1 处 + 补 1 处）**：无需新建排除表，过滤全走内存注册表零磁盘开销；**纠正**：`acp_team_list` 读蓝图与 `roster` 而非过滤 `botId`，升级解绑 `roster` 后该角色在 `acp_team_list` 回到「未供给」（并非隐藏角色）；**补**：`team-view.ts` `TeamChatLike`/`partitionOwnerChats` 现缺 `botId` 字段，须补字段并排除 `chat.botId !== undefined`（`tools.ts` `acp_chat_list` 同步排除）。
3. **弹窗说明与在途调用（方向对，补 2 处）**：文案方向正确；**补 ①**：若主会话 `acp_chat_send` / D17 后台 job 正在途，升级不中断该轮（本轮仍回传一次完成通知），从下一次调用起 `acp_chat_*` 才拒认；正在跑 `acp_workflow` 编排的会话拒绝升级并提示等待结束；**补 ②**：若会话绑了工作区角色，弹窗须附注将解绑该角色。
4. **工作台展示与 `promotedFrom`（3 处修正）**：① **不要**塞进左列 ~220px 紧凑行（违背 D112 密度），来源信息改放 `ChatDetailBody` 顶栏副条 `botHeaderSubbar` 与 Bot 设置弹窗；② 渲染态**禁止裸 `' · '`**（触犯 `check:client-style` `no-middle-dot-join`），必须用 `<MetaDot />`；③ `BotProfile.promotedFrom?: { chatId, label?, at }` 纯加法够用，但「是否仍关联主会话」须以实时 `entry.ownerSessionId` 为唯一事实源；禁入群提示同显于 `⋯ → 加入群组` / 群候选区（`disabledReason`）与副条/设置弹窗。

## 最终方案（不再变更）
- **升级能力**：三类非 Bot 会话（纯 1.x / 无主快速直聊 / 带 `ownerSessionId`）均可**原地挂 `botId`**，不换 `chatId` / `remoteSessionId` / `cwd` / `backend` / `command+args` / `turns/`；带 `ownerSessionId` 会话保留 `ownerSessionId`（D99 只读主会话桥照常），本版仅支持 Bot 直聊、**禁入群（待 D179）**。
- **入口与隐藏**：入口仅放 ACP 管理面（`ChatsPanel` 卡片 `⋯`、`ChatDetail` 顶栏 `⋯`）；升级后持久化隐藏于 1.x 右侧栏与 `acp_chat_list`、自动 `roster.removeChat` 解绑、1.x 模型侧 `acp_chat_*` 拒认（杜绝双写撞 D6 单飞），**同一 `chatId` 两边绝不双显**；升完给「去 Bot 工作台查看 ↗」。未升级 1.x 会话在 Bot 工作台与群组候选**默认零露出**。
- **D164 修订与体验**：快速直聊「转为 Bot」同步改为原地保留原会话（就地修订 D164）；Bot 名预填 `role ?? label ?? title` 且可改；不做批量升级、不做降级、`deleteBot` 沿用级联删除并强化确认文案。

## 实现要点
### 1. 关键接线（3 处 + 工具/列表过滤）
- **宿主直聊授权（`src/panel.ts`）**：`workbenchChat(id)` 在 `requireOwnerPrincipal()` 前提下，允许 `chatBotId(id) !== undefined` 的已升级 Bot（即使保留 `ownerSessionId`）执行 `workbenchSend/Steer/Reset`（仍拒非 owner Peer，不投递 D17 job）；`pool.ts` 新增 `promoteChatToBot(chatId, { name, purpose?, avatar? })` 与 `tools.ts` / `team-view.ts` 过滤。
- **工作台映射与可写直聊（`src/client/MainMonitor.tsx`）**：`ownerlessOrdered` 继续彻底过滤未升级有主会话；`chatsByBotId` 纳入全部 `chat.botId !== undefined` 会话（含带 owner 已升级 Bot），且 `selectedIsWorkbench` 放行 `selected?.botId !== undefined`（否则带 owner 已升级 Bot 会落入只读 `ChatDetailBody` 丢输入框）。
- **入群硬门禁（`src/pool.ts` & UI）**：`addGroupBot` 遇到带 `ownerSessionId` 的 Bot **直接拒绝**（撤销静默 `startBotChat` 另起空白会话）；`botExtraMenuEntries`「加入群组」与建群/加成员候选对其置灰并标 `仍关联主会话，暂不可入群`。

### 2. 数据字段（纯加法，向后兼容）
```ts
// BotProfile 新增可选字段（src/bot-group-store.ts）
readonly promotedFrom?: { readonly chatId: string; readonly label?: string; readonly at: number }
```
- 副条与设置弹窗使用 `<MetaDot />` 渲染：`由 ACP 会话「{label}」升级` `<MetaDot />` `{time}`（若 `entry.ownerSessionId` 非空再接 `<MetaDot />` `仍关联主会话，暂不可入群`）。

### 3. 升级弹窗文案定稿
- **正文说明**：`升级后该会话将从 ACP 会话列表移出，主会话的 acp_chat_* 工具不再能向它发消息，后续请在「Bot 群组」工作台直聊。原会话与历史上下文将完整保留。`
- **条件附注（按需显示）**：
  - 绑定了工作区角色时：`将同时解除角色「{role}」绑定，主会话下次按该角色派工时会自动开启新会话。`
  - 保留了 `ownerSessionId` 时：`该会话仍关联原主会话（只读上下文桥保持可用），暂不支持加入 Bot 群组。`
  - 当前有在途轮时：`当前正在进行的这一轮会继续跑完，不中断。`

### 4. D179 复验补记（2026-12-21，发前修订）
- **1.x 面板与已打开页签闭环（M1）**：宿主 `panel.ts` 的 `ownedChat()` 对带 `botId` 的已升级会话统一拒绝（`acp-resume/promoted-to-bot`，「已是 Bot，请在「Bot 群组」工作台操作」），拦住 `send/steer/close/purge/chatOptions/setChatModel/setChatEffort`（尤其杜绝 1.x `purge` 留下孤儿 Bot）；1.x `ChatDetail` 识别 `botId` 即刻切换只读（隐藏输入框与释放/删除/设置菜单，顶部横幅「已是 Bot」+ `⋯` 仅留「去 Bot 工作台查看 ↗」），升级时已打开的 1.x 页签刷新后自动转只读。
- **字段语义落地口径**：
  - `direct`：仅**无主** 1.x 会话升级时置 `direct: true`（使其满足独立工作台与入群条件）；**带 `ownerSessionId` 会话保持原 `direct` 状态不变**（`direct: true` 在带主会话语义中专指 D89/D99 伴随直聊，不应对派工会话伪造该标记；工作台直聊授权已统一按 `botId !== undefined` 判定）。
  - `label`：升级时将 `entry.label` 更新为新 Bot 名以保持各处标题一致，升级前原名保留在 `BotProfile.promotedFrom.label`。
- **事务回滚与角色路由守卫**：`promoteChatToBot` 若 `roster.removeChat` 失败则原子回滚 `registry`；`resolveRole` / `assertRoleSendable` / `sendByRole` 额外检查 `botId`，防止残留花名册向已升级 Bot 派工；`acp_chat_stop` 拒认文案补充「若需停止正在运行的在途轮，请使用 `job_kill`」；`workbenchCreateGroup` 统一返回 `acp-resume/owner-bound-bot`。
- **已知限制（2026-12-21 2.3.1 已撤回）**：原 2.3.0「带主会话归属禁入群」及其空白会话绕行限制已随 2.3.1 回撤一并移除。

### 5. 2.3.1 修订（2026-12-21，回撤「带主会话归属禁入群」）
- **回撤依据**：原「带 `ownerSessionId` 的已升级 Bot 暂不可入群」为 2.3.0 自加，回查 D44（面板写鉴权）、D96/D99（伴随只读桥）、D100（所有 Bot 入群统一走隐私确认弹窗）均无此决策依据，故于 2.3.1 完整回撤。
- **变更要点**：
  - 彻底移除 `OwnerBoundBotGroupError`、`acp-resume/owner-bound-bot`、`botOwnerBoundNoGroup`、`⋯ → 加入群组` 与群候选置灰以及 `[data-bot-owner-bound-banner]` / `[data-bot-owner-bound-hint]`；`addGroupBot` 遇到带 `ownerSessionId` 的未入组 Bot 时直接原地接管其现有 `chatId`（`taken-over`），并保留原会话与上下文。
  - `MainContextBridge` 将每会话令牌与握手状态分别拆分为 `companionTokenByChat` / `groupTokenByChat` 与 `initializedCompanionChats` / `initializedGroupChats` 独立管理，`AcpSessionPool` 在带 `ownerSessionId` 的群成员连接/重连时使用 `mcpScope.kind === 'both'` 同时挂载主会话只读桥与群组 MCP（移出群仅吊销群组令牌，不破坏伴随只读桥），`handleDomainTool`（全部 12 个共享域协作工具）与 `listChats`（`groupId`/`groupName` 投影）统一改用 `isGroupMemberEligible`；`GroupRoomView` 改为传入完整 `workbenchOrdered`，确保已入群的有主 Bot 正常展示于成员条、`@` 补全与群回复流。
  - **D100 入群隐私弹窗披露（D181 措辞收紧）**：未入组有主 Bot 入群确认弹窗（`MainMonitor` 与 `GroupSettingsModal`）及建群勾选提示区统一追加「它关联主会话「`{owner}`」：主会话发给它的消息和它的回复，群里其他 Bot 都能读到。」（默认焦点保持在「取消」），无主 Bot 不出现该句。
