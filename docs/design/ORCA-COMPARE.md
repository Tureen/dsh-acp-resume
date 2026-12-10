# D100 对照 Orca 源码调研报告（只读 · 查缺补漏）

- **Orca 基线**：`stablyai/orca@51bb4c0f7489`（2026-12-10 `main`）。因本地浅克隆仓库体量 4.68 GB、20 分钟仅拉至 80 MB 未检出，本文直接通过 `api.github.com` 树索引 + `raw.githubusercontent.com` 拉取并通读 **62 个真实核心源码文件**（零文档猜测）。
- **我方基线**：`dsh-acp-resume-d100`（`3f3e192`，v1.9.0，参见 `D100-STUDY.md`、`D100-CALIBRATION.md`、`D100-UI-REVIEW-2.md`）。

---

## 一、功能点对照表

| 维度 | Orca 真实实现（源码位置） | 我方 D100 现状（`3f3e192`） | 关键差异与启发 |
|---|---|---|---|
| **帖子数据结构** | `BotGroupMessage` 内嵌 `turns: BotGroupTurn[]`（每成员带 `operationId/reply/outcome/durationMs/error/failure/revoked/frozenItems`）+ 可选 `threadId` 多主题房（`src/shared/bots/bot-group-schema.ts:34-172`） | 扁平 `groups/<id>.jsonl`：`GroupUserPost` 与独立 `GroupReplyPost`（靠 `inReplyToSeq` + `chatId,turnSeq` 指针关联），单房无线程 | Orca 帖-轮强绑定便于按帖聚合；我方指针流更轻、零块冗余，但缺轮次序号与失败重试关联 |
| **重试语义** | **不做“重发整帖”按钮**。失败 `BotGroupTurn` 原位报错 + 提供 `↩ Reply to <Bot>`（按 `botId` 查现名填 `@现名 ` 进输入框单点重问，`BotGroupTurn.tsx:341-357`、`bot-group-mentions.ts:185-195`）；崩溃恢复靠 `messageId` 幂等 + `operationId` 重放（`bot-group-delivery.ts:46-57,288-295`） | 失败卡提供「重新发送」，但多 `@` 原帖下原样重发整段 `body`（R2-1 P0 误唤醒其他 Bot） | **直接解法**：重试必须单成员定点（或剥离其他 `@`），且目标运行中禁用 |
| **`@` 解析** | 等长空格原位遮蔽围栏/行内代码、引用块 `>`、中英引号、`@路径`（偏移量不变）；**句首未知 `@` 报错拒发**，正文未知 `@`（如 `@types/react`）当纯文本；重名/与 `@everyone` 冲突报 `ambiguous`；草稿末尾未输完的 `@` 宽容不闪红（`bot-group-mentions.ts:22-95,199-240`） | 跳过围栏/行内代码 + 最长前缀匹配；无引号/引用/路径遮蔽；未知 `@` 静默落回主 Bot，不区分句首错拼 | 句首未知 `@` 拦截 + `@路径` 遮蔽非常实用，能杜绝拼错名字却默默发给主 Bot |
| **成员变更同步** | 每群成员分配**群专属隔离会话**（与 1:1 Home 分离，`bot-group-membership.ts:296-316`）；增删成员递增 `revision`（发帖乐观锁 `groupChangedBeforeSend`，`bot-group-delivery.ts:59-61`）；踢人快照 `frozenItems` + `revoked:true`；默认回复人离组自动降级 `mentions`；单成员 Stop 写 `stoppedThroughSequence` 水位（`bot-group-stop.ts:10-47`） | 复用 Bot 现有单聊会话（故需入组隐私告知）；靠 `scheduleMcpRefresh` + 下轮 `session/load` 切 MCP；无发帖 `revision` 校验与单成员 Stop | 群内单成员 Stop + 发帖 `revision` 防竞态极有价值；隔离会话可作二阶段演进 |
| **Handoff** | ① 群回复 `@Name` 用 `remark-gfm` AST 遮蔽后自动交接，并按 `@Name` 位置前 1K/后 3K 截窗防长文丢指令（`bot-group-mention-handoffs.ts:34-67,204-250`）；② 任务项 `BotItem` 改 `Assignee` 移交他人并邮件唤醒（`BotItemAssigneeMenu.tsx:140-149`） | 严守人驱动，MVP 禁止 Bot 自主互推（防乒乓烧额度）；无任务项实体 | 保持人驱动红线不变；仅可借鉴「回复卡片一键 `↩ 回复某 Bot`」的快捷人工交接 |
| **Needs you** | 两层承接：① **群房内嵌 `BotGroupApprovalDock`** 悬停在输入框上方，多 Bot 同时等待审批/问询时用 `<Select>` 切换，不离房即可批复（`BotGroupApprovalDock.tsx:19-104`）；② 右侧 `BotNeedsYouSection` 置顶聚合，审批永不折叠（`BotNeedsYouSection.tsx:1-114`） | 无主工作台 `permission: ask` 一律 fail-closed 拒掉，用户无法交互审批 | **高价值缺口**：在房间输入框上方加轻量审批/问询条即可打通 Codex/ACP `ask` |
| **Worker/Worktree** | Bot 可把写代码派给独立 git worktree 下的 worker，主 Bot 留群轻聊，侧栏缩进挂载并追踪 PR/分支（`bot-work-local-workspace.ts:99-200`、`BotSidebarEntry.tsx:88-160`） | 刻意不做托管 worktree，由目录选择器绑定静态 `cwd` | 维持我方裁剪：不与 DSH/用户 git 流程耦合，保持轻量 |
| **Memory** | `MEMORY.md` 行级编址 `L<n>#<hash>`，无日期/用户规则/含模态词/疑似密钥行硬保护；后台 Tidy-up 仅对带日期事实 `merge/retire/demote`（单次损 ≤25%，`bot-memory-ops.ts:18-170`），代码围栏内不当事实（`bot-memory-fences.ts:1-39`） | `<!-- dsh-bot-excerpts -->` 硬分区（手写区 vs 摘录区）+ 8 KB 仅裁摘录区 + 预览确认，零 LLM 整理开销 | 我方分区更省额度且可控；可补一条「疑似密钥行入记忆前提醒」 |

---

## 二、Orca 有、我们没有、值得借的功能点

1. **群房单成员 `■ 停止` + 快捷 `↩ 回复`（P0/P1）**
   - **是什么**：`BotGroupTurn.tsx:329-350` 在每个回复头右端提供两个极小图标钮：运行中可只停这一个 Bot（`stopBotGroup(groupId, botId)`，不波及同组其他并行 Bot）；任意轮可一键 `↩` 按 `botId` 查现名填 `@现名 ` 进输入框。
   - **怎么落到我方**：① `panel.ts` 复用 `pool.stopTurn(chatId)` 暴露 `workbenchStopChat`（只停单个成员）；② `GroupRunningMemberCard` 顶栏加「停止」钮、`GroupReplyCard` 顶栏加「回复」钮（按 `botId/chatId` 解析现名，防改名串台）。**代价**：极低（~60 行）。
2. **输入框内嵌 `BotGroupReplyPicker`（受众预览 + 默认主 Bot 快切合一）（P1）**
   - **是什么**：`BotGroupReplyPicker.tsx:18-109` 用输入框工具栏一个 `max-w-64 truncate` 的 `回复：<对象> ▾` 轻按钮，**同时承担**「发前受众预览」与「切换默认承接 Bot / 仅 `@` 触发」——**顺手治好我方 32 字主 Bot 名在 placeholder + 提示行 + 报错行反复刷屏的毛病（R2-4）**。
   - **怎么落到我方**：在 `GroupRoomView` 输入框左下角替换纯文本提示行，用官方 `Menu` 做 `回复：<主 Bot 截断名 / N 位成员 / 插话对象> ▾`，点开可直接切 `hostChatId`；同时发帖前草稿只命中 1 个 Bot 时，可在输入栏顺手显该 Bot 的模型/强度只读摘要。**代价**：低（~120 行）。
3. **群房内嵌审批停靠条 `BotGroupApprovalDock`（解决 `Needs you` 盲区）（P1 · 二阶段）**
   - **是什么**：`BotGroupApprovalDock.tsx:19-104` 在房间输入框正上方承接成员的 `approval`/`question` 请求，多成员同时等待时用下拉切换。
   - **怎么落到我方**：扩展 `panel.ts` 内存待决队列（复用 D91/D92 `codex-approval.ts` 与 `permission-request.ts` 决策器），在 `GroupRoomView` 和 `MainMonitor` 的 `ChatDetailBody` 输入框上方加轻量审批条（允许/拒绝/取消），不再对工作台直聊一律 fail-closed。**代价**：中（~300 行 + 权限安全单测）。
4. **`@` 句首未知拦截 + `@路径` 遮蔽 + 发帖 `revision` 乐观锁（P1）**
   - **是什么**：`bot-group-mentions.ts:31-42,199-206` 遮蔽引号/引用/`@路径` 并拒绝**句首**未知 `@word`；`bot-group-delivery.ts:59-61` 校验 `group.revision`。
   - **怎么落到我方**：在 `bot-group-store.ts` `parseRoomMentions` 补等长遮蔽与句首未知 `@` 返回错误（防 `@Typo` 静默路由给主 Bot）；`GroupRecord` 加递增 `revision` 并在 `postToGroupRoom` 校验。**代价**：低（~90 行）。
5. **键盘流细节：单键回退与焦点守恒（P2）**
   - **是什么**：`BotItemPane.tsx:1-4,145-173` 与 `use-bot-item-chords.ts` 做到 `Esc`/`⌘[` 回退、`⌥⌘↑/↓` 切换并守住原焦点（绝不跌回 `BODY`，也不抢 IME 组合键）。
   - **怎么落到我方**：`GroupRoomView` 展开子过程/详情时支持 `Esc` 原位收起并将焦点回还触发行；补齐 R2-3 菜单触发弹窗的稳定 ref 焦点恢复。**代价**：极低。

---

## 三、「主显示简洁 vs 细节可查」的兼得手法

**Orca 的核心架构（源码实证，非双栏抽屉）**：
- **房间主区是单栏轻流，绝不把每个回复套重卡片壳**：`BotGroupTurn.tsx:312-367` 每条回复仅占「1 行状态头（头像 + 名 + 耗时 + 展开箭头 + 极小停/回图标）+ 纯净最终答复正文」。工具调用与思考默认折叠在状态头里。
- **细节查看走「原位展开 + 原位钻取」，不跳走、不丢滚动位置**：点击状态头直接在当前回复内部展开 `NativeChatTranscriptRowStack`；遇到子代理再原位切换 `scope.bar / scope.lead` 钻入，`Esc` 退回（`BotGroupTurn.tsx:179-202,316`）。
- **“待办/状态”走独立右侧面板而非堆在对话流里**：`BotGroupItemsPanel.tsx` + `BotGroupPanelHeader.tsx` 把成员状态下拉、Needs you 计数、工作项列表放在右侧栏；左栏 `BotGroupRow.tsx:99-105` 与 `BotCollapsedPreview.tsx` 用 **HoverCard 悬停摘要**消化成员列表与最新动态，左栏每组/每 Bot 保持极低密度（老会话超过 1 天自动收进 `Show N older`，`BotSidebarChats.tsx:44`）。
- **哪些我们该学**：① 房间内**原位展开过程**（我方已有且已守单展开 `≤1` 性能不变量，保持！）；② 把回复卡外框再轻量化、把「停止单 Bot / 回复某 Bot」放进 1 行头部右侧，去掉重复大字提示；③ 输入栏左下用单控件 `回复：xxx ▾` 替代多行长文本；④ 审批流直接停靠在输入框上方，不强制跳详情页。
- **哪些不适用 DSH 插件**：① Orca 独立 Electron 窗自带「左栏 + 中区 + 右栏三栏」且有独立 `BotItem` 任务系统，我方寄生在 DSH `main` 槽（仅左列 264px + 右主区两栏），**不要强行在 `main` 里再切第三栏**；② Orca 为每个 Bot 建 3 层侧栏树（Bot → Chats → Worktree Workers）很重，我方「左列每 Bot 仅 1 行 + 详情顶栏切换历史」更贴合 DSH 密度；③ 跨机 Remote / Slack·Linear 连接器 / 夜间 LLM 自动 Tidy-up 均不适合插件定位。

---

## 四、我们有而 Orca 没有的优势（守住，别在对照中丢掉）

1. **协议原生两层注入 + 128-bit 随机 nonce 围栏**：Orca 至今把 `<quoted_room_history>` 拼进纯文本 user prompt（`bot-group-turn-body.ts:59`），理论上可被队友输出里的 `</quoted_room_history>` 逃逸；我方受信任群表走 MCP `instructions` / `tools.description`（重连干净替换），不可信新帖走 ACP 标准 `ContentBlock::Resource` + 随机 nonce 围栏 JSON（`D100-CALIBRATION.md`），抗注入显著更强。
2. **实时能力令牌鉴权（D99/D100 Loopback Bridge）**：每次 `read_peer_turns`/`read_room_posts` 实时核验当前成员身份并严隔离带 `ownerSessionId` 的 DSH 主会话，进程退出/退组秒吊销；零额外磁盘副本。
3. **无 LLM 成本的硬分区长期记忆**：手写区与 Bot 摘录区物理分隔、8 KB 裁剪永不挤掉手写规则、保存前等宽原文预览防 `<system>` 隐藏注入，比 Orca 整套夜间 Tidy-up 管道简单可靠得多。

---

## 五、对应我们已知问题的源码解法速查

| 我方已知问题（`D100-UI-REVIEW-2.md`） | Orca 源码对应解法 | 建议采纳方式 |
|---|---|---|
| **R2-1（P0）** 失败卡「重新发送」误唤醒多 `@` 原帖所有成员 | 不重发原帖；失败轮只给 `↩ Reply to <Bot>` 按 `botId` 填入 `@现名 `，加每成员 `Stop` 水位（`BotGroupTurn.tsx:329-350`） | 失败卡重试改单点只 `@target`（剥除原帖其他 `@`）+ 目标运行中禁用 + 补单成员「停止」钮 |
| **R2-4（P1）** 32 字主 Bot 名四处刷屏 | 输入栏单个 `max-w-64 truncate` 的 `BotGroupReplyPicker` 合一受众预览与默认切换（`BotGroupReplyPicker.tsx:56-69`） | 用输入框左下单个截断 `回复：<名> ▾` 控件替代底部长提示，报错仅称「主 Bot」 |
| **无 `@` 拼错静默路由主 Bot** | 句首未知 `@word` 抛 `groupMentionUnavailable` 拒发，正文未知 `@` 保留为纯文本（`bot-group-mentions.ts:199-206`） | `parseRoomMentions` 区分句首未知 `@` 并提示「未找到成员」，防止误发主 Bot |
| **成员变更发帖竞态** | 组记录带 `revision`，发帖传预期 `revision`，不符拒发并刷新（`bot-group-delivery.ts:59-61`） | `GroupRecord` 加可选 `revision`，`postToGroupRoom` 核对防删人/换主 Bot 瞬间发错 |
