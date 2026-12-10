# D101 群组共享域调研与设计方案（只读）

- **我方基线**：`dsh-acp-resume` `main`（D100 已合入：`src/bot-group-store.ts`、`src/main-context-bridge.ts`、`src/pool.ts`、`src/client/GroupRoomView.tsx`）。
- **Orca 基线**：`/Users/Tulane/Developer/reference-projects/orca`（HEAD `19f0a425`，源码实读）。

---

## 一、现状盘点：我们现在有哪些「共享态」，各在哪

| 数据 / 共享态 | 存储位置 | 谁写 | 谁读 | 用户能否看到 / 在哪看 |
|---|---|---|---|---|
| **组构成**（`GroupRecord`：`name`/`defaultCwd`/`hostChatId`/`revision`/`members[chatId,roleHint]`） | `registry.json` `groups` 节 | 用户（建组/组设置/`回复：▾`）；宿主升 `revision` | 宿主经 `buildGroupTrustedSummary` 注入 MCP `instructions`/`tools.description`/Codex `developerInstructions`；Bot 调 `list_group_peers` | 部分可见：顶栏成员条、组设置弹窗（`revision` 与注入给 Bot 的摘要不可见） |
| **房间日志**（`GroupUserPost` + `GroupReplyPost` 指针，无 `blocks`） | `groups/<id>.jsonl`（≤500 条 / 4 MiB） | 用户发帖 + 宿主写 Bot 回复 | 同组 Bot 经 `read_room_posts` / `search_group` 只读（≤12 KiB） | 可见：群房间主区对话流 |
| **成员历史轮次**（含入组前私聊） | `turns/<chatId>.jsonl` | 宿主在每轮结算落盘 | 同组 Bot 经 `read_peer_turns` 只读（附 `peer_cwd`；严隔 `ownerSessionId`） | 间接可见：点回复「展开过程」或「打开完整会话」 |
| **Bot 个人记忆**（手写区 + 摘录区） | `bots/<botId>/MEMORY.md`（≤8 KiB） | 仅用户编辑或确认「记入长期记忆」（Bot 不可写） | **仅注入该 Bot 自己新会话首轮**（`pool.ts:1575–1586`）；**同组 4 个 MCP 工具完全读不到队友的 `MEMORY.md`** | 仅在单个 Bot 的「Bot 设置」弹窗可见，群房间内不可见 |
| **单次唤醒上下文**（受信任组摘要 + 增量新帖 `deltaPosts`） | 纯内存现算（`pool.ts:2312–2336`） | 宿主在发帖/重连时构造 | 被唤醒 Bot 消费（MCP 不可用时附 `peers`） | **完全不可见**：用户不知道某次唤醒实际喂给了 Bot 什么 |
| **实时运行态**（`inFlight` / 耗时） | 宿主内存 | 宿主池状态机 | 前端轮询 + `list_group_peers`（`active`/`in_flight`） | 可见：顶栏成员条 + 流底活摘要卡 |
| **组级记忆 / 黑板 / 待办** | **无** | — | — | **完全空白**：成员间共享约定、中间结论无落脚点 |

---

## 二、Orca 源码实查（HEAD `19f0a425`）

1. **右侧面板结构与 `BotItem` 数据模型**
   - **只有两块**：`BotActivityPanel.tsx:75–81` 在群组工作区直接渲染唯一的 `BotGroupItemsPanel.tsx` = **顶部 `BotGroupPanelHeader`**（头像叠拼成员下拉 + 群名 + `N need you · M working` 计数 + 过滤 + 群设置 + `⋯`）+ **下方 `BotItemsList`**。**无记忆、无黑板、无共享文档**。
   - **`BotItem` 不是群级实体**（`src/shared/bots/bot-items.ts:8–299`）：每条 item 强归属单个 `owner.botId` + 单个 `chat.id`。群右侧面板只是用 `groupBotsItems` 把成员名下的 items 合并显示（群外会话的 item 附 `place` 标注）。状态机 6 态（`planned/working/waiting/needs_you/done/canceled`，展示再分出 `snoozed/stale` 共 7 组），字段含 `title/description/doneMeans/assignee(bot|owner)/links(dispatch|pr|url|file|automation)/question/events[]`。**仅 Bot 经 CLI（`bots.items.add/set/link/...`）创建和改标题/描述/验收标准**，人类无法在 UI 新建或改这些字段。
2. **「Needs you」聚合与直接批复**
   - **混在 `BotItemsList` 首组 `needs_you` 顶上**（`BotItemsList.tsx:382–394`、`BotNeedsYouSection.tsx:1–114`）：先排实时会话问询 `asks`（审批永不折叠且排最前），再排状态为 `needs_you` 的 items。
   - **批复路径一分为二**：① Item 级结构化提问在右侧 `BotItemView.tsx:262–288,409` **直接点快捷回复或发评论**（发 `bots.items.owner.comment` 唤醒会话）；② 实时工具权限审批/问询在右侧 `SessionNeedRow` 只给 `Open` 跳转，**不离房的直接审批/答复在中间房间输入框上方的 `BotGroupApprovalDock.tsx:19–104`**（多 Bot 等待时用 `<Select>` 切换）。
3. **有没有群组级记忆或黑板？**
   - **完全没有。** 核对 SQLite 建表 `src/main/bots/bot-group-store-tables.ts:81–103`：仅有 `bot_groups`、`bot_group_messages`、`bot_group_operations`、`bot_group_pending`、`bot_group_worker_operations`、`bot_group_sidebar`、`bot_group_remote_asks` 7 张表。`MEMORY.md` 纯属单 Bot 私有（`bot-preamble.ts:107,193`）。Orca 靠「发帖时拼入 ≤24 KB 房间历史 `<quoted_room_history>`（`bot-group.ts:158–196`）+ 右侧合并各成员 `BotItem`」替代。
4. **用户如何区分「我能改 vs Bot 会改」**
   - **无显式权限徽标**，靠控件有无隐式区分：人类仅开放 4 个 `bots.items.owner.*` 动作（改状态/Snooze/换 Assignee/评论），`title/description/doneMeans` 静态只读；活动流 `BotItemActivityCard.tsx:46–65` 用 20px Bot 头像 vs 人类 `UserRound` 图标区分作者，列表行用 `unseen` 圆点标示“非本人最新改动”。
5. **右侧面板与中间房间流的关系**
   - **独立滚动、双向深链**：聊天正文中的 `#123` 链接经 `native-chat-markdown-item-links.tsx:61` → `openBotItemNumber` 在右侧打开对应 `BotItemPane`（房间流不动）；Item 内的 `BotItemChatLink.tsx:28` 点击则跳回对应会话。不做同步滚动。

---

## 三、我们的「群组共享域」框架设计（D101）

### 1. 共享态分类：进面板 / 留流 / 延后
| 类别 | 归属 | 理由 |
|---|---|---|
| **① 组级约定（Group Rules）** | **进面板（置顶）** | 群目标、协作边界、通用约束——人写、全组共享、长期有效；目前空白，最能减少重复交代。 |
| **② 共享黑板 / 便签（Blackboard）** | **进面板（核心）** | 阶段性活结论、接口约定、待核查清单——人写或 Bot 经 MCP 贴便签，替代「散在几十条回复里翻」。 |
| **③ 共享底账（组构成 & 边界）** | **进面板（底部折叠）** | 成员、主 Bot、各自 `cwd`、MCP 连通态与「当前向 Bot 暴露的共享范围」汇总，把隐式契约显性化。 |
| **④ 房间对话流 / ⑤ 实时运行态** | **留在主区流** | 已由轻量流、顶栏成员条和活摘要卡承接，不重复搬运。 |
| **⑥ 待审批 / 问询停靠条** | **留主区输入框上方** | 学 Orca `BotGroupApprovalDock`，离手最近；面板仅可放「N 项待批复」跳转标（独立另版）。 |
| **⑦ 重型工作项系统（`BotItem` 类）** | **暂不做** | Orca 仅 items 即 80+ 文件、独立状态机与 PR/调度耦合；前期黑板便签（可置顶/勾选完成）可覆盖 80% 轻量事项，避免过度设计。 |

### 2. 可编辑性与 AI 改动权限可视化（三源 × 三权 + 硬分区）
- **分区级权限副标**（每段标题右侧次色单行，一眼看懂谁能动）：
  - **组级约定**：`仅人可改 · AI 只读`（右上直出「编辑」钮，明确告知 AI 绝不篡改）。
  - **共享黑板**：`人可改 · AI 可追加`（右上直出「+ 记一条」钮 + 可选组开关「允许 AI 写黑板」）。
  - **共享底账**：`系统维护 · 只读`（成员/工作区/MCP 态，带「组设置」直达）。
- **条目级来源与所有权规则**（沿用 `MEMORY.md` 硬分区与防注入纪律）：
  - **组级约定**分上半「人写规则」与（可选）下半「共享摘录」，8 KiB 上限永不裁人写区。
  - **黑板每条便签**标明 `来源`（`人写` 或 `<Bot名>` + 更新时间 + 未读圆点）：
    - **人写的便签**：默认锁定，**AI 只能读、绝对不能改/删**。
    - **Bot 写的便签**：带 `<Bot名> 写入` 轻标；Bot 仅能新增或更新**自己写的且未被用户锁定/改过**的便签；**人随时可编辑、锁定（转为人写所有权）或删除**。

### 3. 放在哪：响应式「右侧抽屉 / 窄屏切页」一体壳（不盲从常驻三栏）
| 方案 | 1280px 宽屏 | 900px 窄屏 | 判定 |
|---|---|---|---|
| (a) 常驻第三栏 | 264 + 720 + 296 可行 | 264 + **356** + 280，代码 Diff 挤压崩溃 | ❌ 否决 |
| (b) 流顶折叠条 | 展开把对话挤出视口，收起零存在感 | 更挤 | ❌ 否决 |
| (c) 仅顶栏页签切换 | 需来回切，看黑板时看不到对话 | 成立 | ⚠️ 宽屏体验折损 |
| (d) 左列拆子项 | 破坏 D100 左列单行密度 | 同上 | ❌ 否决 |
| **推荐：响应式一体壳（宽屏抽屉 + 窄屏切页）** | 顶栏右上点 `共享域` 在流右侧展开 `280–300px` 并排面板（独立滚动、记开关状态） | 右主区 `<820px` 时同一面板自动切换为「对话 / 共享域」页签覆层（`Esc` 返对话），零横滚 | ✅ **首选** |

### 4. 和 Bot 的互通（落在我方协议两层 + 令牌鉴权之上）
- **严守受信任 vs 不可信边界**（不退化回 Orca 纯文本拼接）：
  - **人写「组级约定」**（≤2 KiB 精简版）：属宿主受信任配置，并入 `buildGroupTrustedSummary`（MCP `initialize.instructions` / `list_group_peers.description` / Codex `developerInstructions`），修改时递增组 `revision` 触发 `scheduleMcpRefresh`（下轮自动生效）。
  - **共享黑板便签（含 Bot 写入）**：**严格视为不可信数据，永不进 `instructions`**。
    - 读：Bridge 新增只读工具 `read_group_board()`，返回 128-bit 随机 nonce 围栏 JSON（≤8 KiB，带 `author`、`locked`、`updated_at` 与防注入声明）；Codex 等无 MCP 后端在唤醒 `deltaResource` 中附黑板精简摘要。
    - 写：Bridge 新增受控工具 `upsert_group_note({ id?, title, body, status? })`——仍走现有 256-bit 组能力令牌实时鉴权 + 单飞锁；硬限单组 ≤20 条、单条 ≤1 KiB、拒绝修改人写或已锁定便签、防注入原文保留；写入后刷新前端并在 `共享域` 按钮亮起轻提示点。

### 5. MVP 切法
- **MVP-1（D101a，最小闭环）**：落地 `groups/<id>/board.json`（`rules` 人写组约定 + `notes[]` 共享黑板，不改 `registry.json` 格式守 D6）+ Bridge `read_group_board` / `upsert_group_note` + 响应式「共享域」右侧面板（3 段：组级约定、共享黑板、共享底账，完整来源/权限可视化）。
- **后续独立切分**：审批停靠条（`BotGroupApprovalDock` 形态，独立解决 `Needs you`）；若黑板便签不足再评估是否引入独立工作项实体。

---

## 四、自省：为什么 `ORCA-COMPARE.md` 过早判了「不适用」

在 `ORCA-COMPARE.md` 第三节，我把 Orca 的右侧 `BotGroupItemsPanel` 一句话归为「不适用 DSH 插件」，核心失误是**把“三栏布局形态 + 重型 `BotItem` 系统”和“群组共享态需要可见载体”混为一谈**：看到 DSH `main` 槽只有 `264px + 主区`，便直接按几何空间否定了第三栏，却没有反向追问——**“去掉右侧面板后，群里除消息流之外的共享约定、黑板结论与共享边界该放去哪？”** 结果把一个真实的产品能力需求随布局一起否掉了。今后对照竞品时，凡因宿主壳限制拒绝某种 UI 容器，必须把「用户要解决的能力」与「竞品的布局容器」拆开评判，并明确给出替代落脚点。
