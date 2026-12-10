# D100 研究：纯 ACP 使用形态（单聊 / 多聊 / 自由组队）

> 日期：2026-12-10 · 状态：**已立项（D100，目标 1.9.0）**——含「工作区」与「对照 Orca」修订；实现范围按第五节「修订后的 MVP 切法」MVP-1

---

## 一、核心概念模型与通信拓扑

- **现状基线**：左侧栏「ACP」工作台（D96/D97/D98）提供无主纯直聊（`ownerSessionId: undefined` + `direct: true`），支持原生目录选择器；D99 正在落地 Host 内 `127.0.0.1:0` Loopback Bridge + stdio shim + 256-bit 令牌（伴随直聊单向读主会话）。
- **权限红线**：D100 自由组队仅作用于无主工作台直聊，绝不混入带 `ownerSessionId` 的主会话派工或伴随直聊（守 D44/D96 隔离边界）。
- **拓扑裁定：人驱动 + 拉式（Pull），MVP 严禁 Bot 自主互推（Push）**
  - 多 Agent 工程共性坑（AutoGen GroupChat / OpenAI Swarm / LangGraph / Claude Code Agent Teams）：**P2P 自主互发**易触发 A↔B 无限乒乓循环烧光额度、幻觉级联放大，并撞上 D6 单飞锁；**全员广播记录**会造成上下文污染与二次方 token 膨胀。
  - 始终由**人**决定唤醒谁（人即 Coordinator 与天然终止条件）；Bot 之间通过 MCP 按需只读拉取队友产物，零死循环、低 token。

## 二、上下文注入与 MCP 扩展方案

- **动态注入（禁止只靠静态 seeding）**：成员可随时加组/退组/改职责，静态 seeding 必过期。采用「MCP 工具自发现 + 池层按 `groupMembershipHash` 变化的增量上下文头（仅在成员/职责变动时拼 3–4 行头，不变时零重复注入）」。
- **复用 D99 同一个 Loopback Bridge**，鉴权由单 `ownerSessionId` 扩为 Capability Scope：
  - 伴随直聊（D99）：`{ kind: 'companion', ownerSessionId }` → `read_main_session` / `search_main_session`。
  - 工作台组员（D100）：`{ kind: 'group', chatId }` → 实时查当前 `groupId` 与成员表，暴露只读工具 `list_group_peers` / `read_room_posts` / `read_peer_turns({ peer, limit? })` / `search_group({ query })`。移出组或解散组后旧令牌**即时吊销**，且永远读不到组外或带 `ownerSessionId` 的主会话。
- **ACP `mcpServers` 热切换**：ACP 仅在 `session/new` / `session/load` 传 `mcpServers`（`connection.ts:990, 1015`）。纯单聊默认不挂组 MCP（零额外 shim 进程）；入组/退组时若活连接空闲则静默 `close`（下轮自动 `session/load` 切 MCP，上下文保留），在途则标脏、轮结束后释放。

## 三、持久化与既有体系关系

- **持久化（守 D6）**：`registry.json` 维持 `version: 1`，新增可选顶层节 `bots?` / `groups?` 及 `RegistryEntry.botId?`（旧文件零影响，purge 会话自动清理组引用）。
- **四条正交轴，互不冲突**：
  - **D27/D57**：主会话依赖的工作区 YAML 团队 + 花名册（主模型 Dispatcher 派工）。
  - **D90**：D27 角色在主会话下的多实例并行（`instance` 参数）。
  - **D99**：伴随直聊单向读所属主会话（ACP → DSH）。
  - **D100**：无主工作台纯 ACP 自由形态（单聊 / Bot / Group Room，ACP ↔ ACP 同组互通），零主会话/YAML 依赖。
- **三后端边界（Codex 风险）**：`kiro` / `agy`（ACP）原生支持 `mcpServers`（一等支持）；**Codex** 需启动参数注入 MCP 且 `approvalPolicy: never` 会拦截 `tools/call`（无主工作台又无法弹 `userQuestions`）。动手前须做 1 条 Codex 0.170 本地 stdio MCP 免批探针；若不通，MVP 明确标注「组内 MCP 互读仅支持 kiro/agy，Codex 成员通过房间上下文头参与协作」。

## 四、工作区（Workspace）设计

1. **允许异目录，靠结构化元数据消歧**：同目录是默认常见态，但跨仓（前端 + 后端、同仓双 worktree）是刚需。组上下文头与 `list_group_peers` 必带每成员绝对 `cwd`；`read_peer_turns` 显式返回 `peer_cwd` 并注明「相对路径均相对于 `peer_cwd`」，不在宿主侧正则改写正文路径。
2. **组持可选 `defaultCwd?`**：新建组可用 D98 目录选择器设默认目录，组内新建成员默认继承（允许个别覆盖）；拉入已有异目录 Bot 直接放行、不伪造改目录，组头与成员卡如实展示 `shortenDisplayPath(cwd)`。
3. **跨目录互读与三后端沙箱**：`kiro`/`agy` 无 OS 文件沙箱，`codex` `read-only` 限制写不锁全盘读。组 MCP **只读对话记录（`turns/*.jsonl` / 房间帖），绝不提供读队友磁盘文件工具**；仅本机 `owner` 显式拉入同组才互通，UI 对异目录成员显式标路径防误拉敏感目录。
4. **与 `.agents/acp-team.yml` 共存**：YAML 团队属于主会话分组（工作台只读）；D100 自由组属于顶部无主工作台区，不读写 YAML。二阶段可提供「从 `defaultCwd` 下 YAML 角色蓝图一键预填 Bot 身份（不绑花名册）」。
5. **换工作区**：严禁原地改 `cwd`（D64 规则不变）。通过下节 Bot 持久实体「同一 Bot 在新目录开新会话 + 自动带 Memory」自然解决，无需整组批量迁移。

---

## 五、对照 Orca（重审四点与修订 MVP）

实地核对 [orca.dev/docs/bots](https://orca.dev/docs/bots)、`bots/security`、`agents/hooks-memory` 与 `stablyai/orca` 社区讨论后，修正前稿两处判断并收口边界：

1. **Bot 升级为轻量持久实体（修正前稿「Bot = 单会话」）**
   - Orca「Bot = 身份 + `MEMORY.md` + 下挂多次会话」直接同时解掉两大痛点：**① 换工作区**（同一 Bot 在新目录开新会话，不再需要别扭的「派生副本」概念）与 **② 防止上下文撑爆**（新任务开新 chat 且不失忆）。
   - **但绝不做三层导航地狱**：数据层新增轻量 `BotProfile`（`id / name / purpose / backend / defaultCwd?` + 宿主托管 `bots/<id>/MEMORY.md`），`RegistryEntry` 仅加可选 `botId?`（D6 兼容）；工作台左列每个 Bot **仍只占一行**（点即进当前活跃会话，顶栏提供「+ 新会话 / 历史切换」），`+` 入口统一为「新建 Bot / 新建组 / 快速直聊」（对齐 Orca `New bot or group`）。

2. **Group Room 改为单流 + 折叠过程卡（修正前稿「仅顶栏快切条」）**
   - 前稿因担心思考块/工具流打架而放弃房间流，但 Orca 的做法更优：**房间是一条统一对话流**，每个 Bot 的回复在流中只展**最终答复正文 + 1 行状态/目录/耗时**，思考块与工具流默认收折（点击展开或「打开完整会话 ↗」跳 `ChatDetailBody`）。
   - 兼顾「一屏看全协作脉络」与「零渲染打架 / 守 D62·D77 性能」，且不重复存 blocks——独立 `groups/<groupId>.jsonl` 只记帖子、`@` 目标与 `(chatId, turnSeq)` 指针。

3. **`@` 提及作为唯一触发器，与 MCP 形成「热上下文直喂 + 冷历史 Pull」配合**
   - 房间发帖须显式 `@botA`（可并行 `@botA @botB`；不 `@` 仅记备忘，永不广播，没被 `@` 的 Bot 零唤醒、零 token）。
   - 被 `@` 唤醒时，宿主自动将**本帖 + 自其上次发言以来的房间新帖正文（带成员名与 `peer_cwd`）**拼为前置上下文直喂（免去每次先调 MCP 才知道大家说了啥）；更早帖子或队友历史单聊再按需调组 MCP（`read_room_posts` / `read_peer_turns`）深拉。

4. **Orca 不适用项的 DSH 插件替代**
   - **无独立 Bots 侧栏**：收口在左侧栏既有 ACP 工作台（`⌘⌥A`），左列分「组 / Bots / 快速直聊」三段（空段隐藏）。
   - **无跨机 Remote / Slack·Linear 连接器 / 定时 Automations / 托管 Worktree**：全部明确砍掉，不与宿主 `/schedule` 重造轮子，工作区继续用 D98 目录选择器（含用户自建 worktree）。
   - **跨后端 Memory 落地**：不碰项目 `AGENTS.md`/`CLAUDE.md`；宿主为每个 Bot 维护纯 Markdown `bots/<id>/MEMORY.md`（≤8 KiB）。**读**：新会话首轮自动注入 `purpose + MEMORY.md`（kiro/agy/codex 全通，零 MCP 依赖）；**写**：MVP 用设置抽屉手动编辑 +「记入 Memory」一键按钮，二阶段再经 D99 Bridge 开放 `append_bot_memory` 工具（不做夜间自动跑 LLM 整理，省额度且可控）。

### 修订后的 MVP 切法（等 D99 Bridge 合并后动工）
- **MVP-1（核心闭环）**：`BotProfile` + `GroupRecord` 持久化（D6 `version: 1` 加法）+ `MEMORY.md` 托管与首轮注入 + 工作台 `+` 统一入口 + **Group Room 单流（`@` 触发 + 折叠回复卡 + 新帖自动带入）** + 复用 D99 Bridge 扩组内只读 MCP（kiro/agy 直通；Codex 先走房间头直喂，MCP 免批单做 1 条探针）。
- **MVP-2（按反馈增强）**：Bot 经 MCP 自写 `MEMORY.md`、从 `.agents/acp-team.yml` 一键预填 Bot、组级共享黑板便签、Codex 免批 MCP 补齐。

---

## 六、主要风险清单

| 风险 | 应对 |
|---|---|
| Bot 互推死循环 / 爆额度 | 严守人驱动 + `@` 显式触发，MVP 无 Bot 自主唤醒另一 Bot |
| 房间流多 Bot 渲染卡顿 | 流内仅渲染正文 + 折叠摘要（复用 D62 memo），绝不并排挂载多个活 `TurnBlocks` |
| 上下文膨胀 | 仅增量喂上次发言后的新帖；`read_peer_turns` / `MEMORY.md` 硬上限截断（16 KiB / 8 KiB） |
| 跨组 / 越权读主会话 | Bridge 每次调用实时校验 `chatId ∈ groupId`，严格排除带 `ownerSessionId` 的会话 |
| Codex MCP 审批摩擦 | 启动前真机探针验证；未打通前诚实降级为房间头直喂，不静默报错 |
