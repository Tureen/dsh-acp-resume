# D109 · 1.9.4 Bot 群组整体设计（S1–S3 + R1–R3 + D104–D108 合一）

> 定位：1.9.4 发版前唯一设计规格，合并已有提交（`e51c895`/`a525a26`/`2fef385`）、三项结构改动（S1 直聊专注视图 / S2 分层压缩黑板 / S3 确定性头像与角标）与两份独立评审（R1 `D105-HIERARCHY-REVIEW` / R2 `MCP-ERROR-CHANNEL-PROBE` / R3 + 合并清单）。设计确认后一次性实现，不再边做边打补丁。

## 1. 视图关系图与实体映射（S1 · D107）

**核心契约：1 个 Bot 最多属于 1 个组，且在组内只有 1 个活跃会话（`chatId`）；「私聊」概念彻底取消，直聊是群房间的专注视图而非独立实体。**

```
[BotProfile (botId, avatar?)] ──1:0..1──> [GroupRecord (groupId)]
        │                                       │
        └──── 唯一活跃 chatId (接管复用) ────────┘
                      │
   ┌──────────────────┼──────────────────────┬──────────────────────────┐
   ▼                  ▼                      ▼                          ▼
视图一:群房间      视图二:直聊专注视图      视图二b:待入组视图        视图三:右侧栏派工会话
GroupRoomView     GroupRoomView            ChatDetailBody            ChatsPanel/ChatDetail
(focusBotId=null) (focusBotId=chatId)      (无组Bot唯一会话)         (ownerSessionId!=null)
· 流:全组帖+回复   · 流:仅 我↔该Bot 全部轮  · 无右栏共享域            · 完全独立,受DSH主会话拥有
· 连续direct帖折   · 默认过程展开/正文折叠  · 顶栏「加入组」一键入口  · 仅做R1主次瘦身(3A/3B/3C)
  为单行压缩块     · 右栏常驻(事项+黑板+    · 入组后同一chatId直接
· 右栏:事项+黑板     该Bot只读记忆区)         接管,不拆第二会话
```

- **1.9.3 双 `chatId` 收敛与旧数据兼容（D6）**：
  - 未入组 Bot 首次入组时，`addGroupBot` **直接接管其现有 `chatId`**（不再为「防复用历史」再造第二个 `chatId`），随后在首次群轮自动挂组 MCP；**入组确认弹窗（`GroupSettingsModal` 与 `⋯ → 加入组`）必须明示隐私告知**：「加入后，这个 Bot 之前的对话记录将对同组成员可读。」跨组加入仍走 D106 **fork**（新 `botId` + 新 `chatId`，无旧历史隐私问题）。
  - 旧 `registry.json` 中若同一 Bot 遗留了「组会话 `C_group` + 旧私聊 `C_priv`」双记录：组房间与直聊视图一律绑定 `C_group`；`C_priv` 仅作为只读历史保留在顶栏历史切换里，不再提供「与 X 私聊」入口与「私聊，群里看不到」文案。
- **直聊发帖与群流压缩**：直聊视图调用 `postToGroupMember(groupId, chatId, text, { direct: true })`，写同一 `groups/<id>.jsonl` 且标记 `post.direct = true`（回复凭 `inReplyToSeq` 自动归属直聊）。群流将同一 Bot 连续的 `direct` 轮合并成**单行次阶压缩块**：`[头像] 与 <Bot> 直聊了 N 轮 · 最后 HH:MM ▸`——点击直接切入 `focusBotId` 并滚动定位到该轮，绝不在群流逐条回放；该 Bot 在直聊中运行时压缩块尾带运行态提示。
- **单组件切换**：`MainMonitor` 选中组内成员不再切去无右栏的 `ChatDetailBody`，而是向 `GroupRoomView` 传 `focusBotId`；面包屑 `← 回到群` 一键清空 `focusBotId`，不丢右栏状态与流位置。

## 2. 节点分析更新（D103 15 节点 + S1/S2/S3/D106 增量）

| 节点时刻 | 用户此刻想知道什么 | 改后呈现（0~1 次动作直达） |
|---|---|---|
| **N16. 从群里切进某 Bot 直聊** | 想专注看它的过程与上下文，同时不丢群事项/黑板/记忆 | 点左列头像 / 顶栏成员 / 回复 `⋯` → 原地切 `focusBotId`：单行顶栏（`← 回到群 ›` + 头像 + Bot名 + `[模型·强度▾]` 弹层）、过程默认展开/正文折叠、输入框锁定「将回复：它」、右栏保留且置顶该 Bot 黑板与只读记忆区。 |
| **N17. 直聊 10 轮后回到群房间** | 知道这个 Bot 刚进展了 10 轮，但不被 10 张卡刷屏 | 群流在对应时间位置只显 1 行压缩块：`与 <Bot> 直聊了 10 轮 · 最后 14:32 ▸`；点击直达直聊视图该轮。 |
| **N18. Bot 在直聊里更新黑板/任务** | 右栏是否实时反映，队友回群后能否立刻看到 | 直聊仍持有效组 MCP 令牌，`write_own_board`/`update_task` 立刻刷新右栏与 `GroupDomainSource`；且不唤醒其他队友。 |
| **N19. 把组 A 的 Bot fork 进组 B** | 两边会不会串话、头像好不好认、记忆带过去多少 | 确认弹窗写明「复制用户+Bot自记记忆，不含原组摘录，黑板空白」；fork 后生成新 `botId` → **确定性 identicon 自动不同**，两组的黑板/任务/后续记忆完全隔离。 |
| **N20. 同组有两个同名 Bot** | `@` 时别发错人，一眼分清谁对应哪个目录 | 左侧与 `@` 补全显示**各自不同 identicon + 短工作区**；手打原始 `@Reviewer` 拒发并提示从补全选择；选中后透传 `explicitMentions: [chatId]` 精准唤醒。 |
| **N21. 读 Bot 回复含 Markdown/代码** | 收起态无 `**` 脏符号，展开态表格/代码块排版清楚 | 收起态 `extractReplySummary` 彻底剥除内联/跨行 Markdown 符号；展开态走 `DetailMarkdown` 且**零蓝竖线**；未知语言（含 `mermaid`）保留带语言标签的等宽代码壳（对齐 DSH，不做 mermaid 渲染）。 |

## 3. 三视图主次分级表（合并 D105 §0 + R1 全部 9 条反例）

**总原则（降维阶梯：缩 → 淡 → 缩略 → 藏 → 折 → 删）**：每视图先定唯一的「主」，次级元素必低两级；父子与标题/元信息禁同权；健康/空闲态静默不挂点；次级动作默认悬停/聚焦显现。

| 视图 | 唯一的「主」 | 次级元素与降维手段（覆盖 R1 反例 1A–3C） |
|---|---|---|
| **一、群房间** | 各 Bot 的首段结论 + 运行/受阻信号 | **左列(1A)**：组行单行主标题 + 第二行 18px identicon 头像排（`>4` 显 3+`+N`），消除 45px 子行 > 32px 父行倒挂。<br>**群流(1B)**：去回复卡重框、去展开态蓝竖线、剥句首路由 `@`；状态头 1 行 `T4/tertiary`（`⋯`/回复悬停现）；直聊多轮折为单行压缩块；交付物仅工具改动文件；运行卡 112px 多行尾窗。<br>**右栏(1C)**：删冗余权限副题，按看板状态分组，仅受阻/进行中凸显；待办去等重卡壳、元信息降 `T5/tertiary`；修 `黑板 (N/M)` 按非空 `entries` 计数。 |
| **二、直聊专注视图** | 我 ↔ 该 Bot 的过程步骤与多轮正文 | **顶栏(2A)**：108px 三层压成**单行**（`← 回到群 ›` 降 `T4/tertiary` + 头像 + Bot 名 `T1/primary` + 右侧 `[模型·强度▾]` 轻触发弹层，消除两行重复）。<br>**正文与用量(2B/2C)**：流内零全宽 `UsageBar`（仅输入框底微环+百分比）；末轮复制/操作悬停显现；过程默认展开、正文默认折成 `回复（N 字）`；全流统一 736px 居中。 |
| **三、右侧栏派工会话** | 当前在途 / 报错的派工子代理 | **列表(3A)**：仅运行/报错角色占高亮卡；未派待命角色缩成 1 行 `T4/tertiary` 名单；全就绪的「后端状态」缩成底部 1 行 `T5/tertiary` 状态条（异常时才展开警告卡）。<br>**窄卡(3B)**：416px 首行只留状态点（仅异常/运行）+ 标题 + 时间，去掉多余灰 Tag，常显 `⋯` 改悬停显现。<br>**侧栏详情(3C)**：顶栏压单行、无 label 时用首轮摘要替代裸 `chat-*` ID，设置收进轻触发弹层。 |

## 4. 分层压缩黑板（S2 · D108）与竞品调研

- **定位区分（按功能，不按归属）**：**记忆（`MEMORY.md`）给自己看**（个人偏好、踩坑教训、跨任务准则）；**黑板给别人看**（组友与人一眼读懂你此刻的结论、已完成脉冲与卡点）。
- **竞品调研结论（源码实证 + 公开设计）**：
  - **Orca `src/main/bots/bot-memory-ops.ts`**：`merge / retire / demote` 行级编址（`L<n>#<hash>`）靠后台 LLM 夜间整理，适合长记忆但不适合实时协作黑板（额外烧额度且有延迟）。
  - **Letta (MemGPT) vs Mem0**：Letta 由 Agent 自主改有界 Core 块，Mem0 由应用层治理共享状态结构；我们取两者交集——**宿主强制分层容量，Bot 自主写结论**。
  - **Linear Project Updates vs GitHub Projects**：Linear 用「最新一期详述 + 历史一期一句时间线」呈现给人看的叙事进度，比纯状态字段更适合接手者。
- **数据模型与迁移**：`groups/<groupId>/boards/<chatId>.json`：
  ```ts
  type BoardEntryKind = 'current' | 'done' | 'pitfall'
  interface BoardEntry { id: string; at: number; kind: BoardEntryKind; text: string; compressedFrom?: string; sourcePostSeq?: number }
  interface GroupBoardDoc { version: 2; entries: BoardEntry[]; updatedAt: number }
  ```
  旧 `<chatId>.md` 首次读取时自动原子迁移为 1 条 `current` entry（超 500 字截断保留前缀并在 `meta` 记迁移），保留零数据丢失。
- **写入契约与防过程污渍**：
  - `write_own_board({ text, kind?: 'current' | 'pitfall', previousSummary?: string })`（严拒 target 参数；`text` 硬限 `<= 500` 字，`previousSummary <= 120` 字）。
  - 写 `kind: 'current'`（默认）：宿主将现有 `current`（若有）**自动降级为 `done`**（优先用 `previousSummary`，未传则取首句 `<= 120` 字 + `…`），确保 **`current` 永远 `<= 1` 条**；`done` 超 **10 条**自动删最旧；`pitfall` 独立追加（上限 10 条，超限删最旧）。**不再支持整板覆写**。
  - **过程污渍拦截**：服务端正则检测工具调用日志痕迹（如 `Run mcp_` / `tool_call` / `Calling ` 等），命中直接拒写并提示只写结论。
- **展示与读取**：右栏黑板卡三段呈现——**近况**（`T3/primary` 全文）、**已完成**（`T4/tertiary` 一句一条，默认折 >3 条）、**坑**（琥珀小标，可折）；`read_board` 返回同构三段 nonce 围栏 JSON。黑板规则精简为「写给队友看：只写当前结论与卡点，旧事压一句交 `previousSummary`，绝不写过程」。
- **同构分层长期记忆（`bots/<id>/memory.json`）**：与黑板对称，Bot 长期记忆从整段覆写升级为分层 entries `{ userRules(只读原样), entries: [{ id, at, kind: 'preference' | 'pitfall' | 'conclusion', text, condensed? }] }`；旧 `MEMORY.md` 首次读取自动迁移（用户区 → `userRules`，Bot 区 → 1 条 `conclusion`）。`write_own_memory({ kind, text, previousSummary? })` 改为**追加单条**（`<= 300` 字、拒整段覆写 `content`、拒过程污渍、永不改 `userRules`）；`preference`/`pitfall` 持久不自动压缩，`conclusion > 8` 自动将最旧未压条目压成 1 句（`previousSummary` 优先，否则首句 `<= 120` 字），整文件维持 8 KiB 硬上限。规则新增第 4 条事件驱动触发时机（*After finishing a piece of work, ask: did this teach something that would save a future turn? If yes, write ONE entry. If not, write nothing.*）与第 5 条正反例，工具描述明写分层压缩与禁止整段重写；首轮/重连按三段各自一个 `resource` 块注入（用户规则 `BOT_MEMORY_DATA_NOTICE` 不变 + 持久偏好/坑 + 结论）。
- **MCP 参数表与错误通道（R2 + R3）**：`create_task`/`update_task`/`delete_task`/`write_own_board`/`write_own_memory` 的 `required`、`maxLength` 全部落进 `inputSchema` 与字段描述（`update_task`/`delete_task` 写明「不知道版本先 `list_tasks`，冲突返回含 `actual_version`」）；错误通道维持现有 `-32602`（两端实测均透传，对齐 `isError` 留待 1.9.5）。R3 不在 Bot 设置记忆区加额外过时提示条。

## 5. Bot 头像与状态角标（S3）

- **确定性 Identicon**：纯函数 `botIdenticon(botId)`（~60 行，零依赖 SVG）：对 `botId` 做 FNV-1a / SHA 哈希生成 **5×5 左右对称几何像素网格**（15 bit 填格，保底 ≥5 格防空白）；主色从 8 个低饱和 `--dsw` 协调色相中取（**避开语义红、绿、纯橙**以免撞状态色），背景 12% 同色透明 tint。同名不撞、fork 后 `botId` 变自动换图。
- **可选 Emoji 覆盖**：`BotProfile.avatar?: string`（D6 加法，存单个 grapheme emoji）；Bot 设置里提供轻选面板，清空即回落 identicon。
- **状态角标（借鉴 Orca `bot-avatar-status-badge.tsx`）**：头像右下角 12px（左列 18px 头像时 8px）角标，用 CSS `radial-gradient` `maskImage` 留 2px 镂空环透出底色（适配亮/暗/hover/selected）：**运行中** = 蓝旋转环（左列静默蓝点守 D56）、**需要你/受阻** = 琥珀 `?`、**出错** = 红点；**空闲不画任何角标**。
- **落点**：左列组行头像排（替换现首字圆）、房间顶栏成员条、回复卡/直聊头、右栏黑板卡标题、`@` 补全浮层。

## 6. 改动面清单（含既有 3 提交的返工点）

| 范围 | 文件 | 改动与返工说明 |
|---|---|---|
| **S1 直聊专注视图（返工）** | `src/pool.ts`, `src/bot-group-store.ts`, `src/panel.ts`, `src/client/MainMonitor.tsx`, `src/client/GroupRoomView.tsx`, `src/client/ChatDetail.tsx` | **返工 1.9.3 双 chatId**：`addGroupBot` 首次入组直接接管未入组 Bot 唯一 `chatId`；`GroupUserPost` 增可选 `direct?: true`；`GroupRoomView` 支持 `focusBotId` 模式（过程展开/正文折叠 + 右栏常驻含只读记忆 + 单行顶栏 + `← 回到群`）与群流连续 `direct` 单行压缩块；删「私聊」文案与入口。 |
| **S2 分层黑板与记忆（重构）** | `src/group-boards.ts`, `src/bot-group-store.ts`, `src/main-context-bridge.ts`, `src/pool.ts`, `src/client/SharedDomainPanel.tsx`, `src/client/face.ts` | 黑板 `.md` 升 `.json` 分层结构 + 自动迁移；长期记忆 `MEMORY.md` 升 `memory.json` 分层 entries + 三段 `resource` 块注入 + 规则 #4/#5；`write_own_board` / `write_own_memory` 均改追加/分层压缩/拒整段覆写/拒过程污渍；右栏三段呈现 + 修 `黑板 (N/M)` 计数；补 `inputSchema` 约束与描述（错误通道保留 `-32602`）。 |
| **S3 Bot 头像** | 新增 `src/client/bot-avatar.tsx`, `src/bot-group-store.ts`, `src/pool.ts`, `src/client/WorkbenchModals.tsx`, `src/client/MainMonitor.tsx`, `src/client/GroupRoomView.tsx`, `src/client/SharedDomainPanel.tsx` | `BotProfile.avatar?: string`；纯 SVG identicon + 镂空状态角标接入 5 处落点。 |
| **R1 补齐 + Markdown** | `src/client/TeamSection.tsx`, `src/client/ChatsPanel.tsx`, `src/client/ChatDetail.tsx`, `src/client/room-reply-card.ts`, `src/client/detail-markdown.tsx` | 右侧栏 3A/3B/3C 瘦身；收起摘要剥净 Markdown；核展开态 `CodeBlock` 未知语言代码壳与零蓝竖线。 |
| **测试与收尾** | `tests/d107-focus-direct.spec.tsx`, `tests/d108-tiered-board.spec.tsx`, `tests/d106-bot-fork.spec.tsx`, `DECISIONS.md`, `CHANGELOG.md`, `AGENTS.md`, `README.md` | 补 S1/S2/S3/R1 单测与全部变异守卫，更新 1.9.4 文档。 |

## 7. 验收场景（按用户真实规模）

1. **压力与主次流（Chromium 1280/1920/900 + 暗色）**：3 Bot × 2000 字长回复（含表格、未知语言代码块、`@` 交接）× 10 轮 + 1 组 8 成员左列头像排，验证零横滚、收起无 `**`、展开零蓝竖线、过程与结论主次清晰、右栏黑板计数准确。
2. **S1 直聊闭环**：进某 Bot 直聊（验证右栏任务/黑板/记忆全在、单行顶栏无重复模型、过程默认展开）→ 连续直聊 10 轮并写黑板 → 点 `← 回到群` 验证群流仅显示 1 行「直聊了 10 轮」压缩块且点击可跳回 → 核全库零「私聊，群里看不到」残留。
3. **S2 黑板 + 长期记忆分层压缩与变异守卫（单测 + 真机 CLI）**：黑板连写 3 次 `current`（自动降级 `done`）、写 `pitfall`、超 10 条淘汰、过程文本拒写、旧 `.md` 自动迁移；记忆整段覆写 `{ content }` 拒写、`conclusion > 8` 自动压首句、`preference`/`pitfall` 持久不压、`userRules` 永不被改、旧 `MEMORY.md` 自动迁移；真机 `kiro-cli` / `agy` 各自完成一件事后**不提醒写记忆**，观察其主动沉淀的是结论还是文件清单。
4. **S3 头像 + D106 Fork + 同名 `@`（单测 + 真机 `kiro-cli`/`agy`）**：将组 A 的 Bot fork 进组 B（identicon 不同、用户+Bot记忆复制不含摘录、黑板空白、后续隔离）；同组两名同名 Bot 通过 `@` 补全（identicon + 短 cwd）精准唤醒，原始 `@同名` 拒发；实测 30m 组感知保活与冷/热唤醒分段耗时。
5. **R1 右侧栏 416px 截图**：运行任务高亮、待命角色 1 行三阶灰名单、窄卡标题不挤爆、侧栏详情单行头无裸 `chat-*` ID。
