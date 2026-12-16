# D130 · 插话（Steer）后消息位置与流内分段设计

> **状态**：待拍板（仅设计，未改代码）。**前置核查**：已逐行核对本仓 `room-flow-order.ts` / `turn-events.ts` / `turn-log.ts` / `GroupRoomView.tsx` 与 DSH 0.3.0 `packages/client/ui-chat`。

## 1. 源码事实（纠正初判）
- **本仓为何「跑到上面」**：不是被藏进运行卡，而是 `src/client/room-flow-order.ts:243-263, 412-417`（群组 D113 B2）与 `583-599, 628-633`（直聊 D123 H3）**主动把 `steered: true` 倒挂到历史原帖块内、运行卡上方**。与此同时，`src/turn-events.ts:750` 与 `src/turn-log.ts:177` 早已按精确发生顺序把 `{ kind: 'steer', text, at }` 写入 `TurnTimeline.blocks`（进行中的 tool 块原位更新留在其上方，新思考/工具/正文追加在其下方），只因倒挂重复才被 `GroupRoomView.tsx:404, 2594, 3181` 过滤掉。
- **DSH 0.3.0 主会话实际做法**（`deepseek-harness/packages/client/ui-chat/src/client/`）：
  1. **待吸纳**：`chat/ChatFlow.tsx:73-99` 将 `PendingSteeringBubble` 挂在 `<RunningStatus />` 之后（流最尾），用户立刻看到刚发出的消息；
  2. **吸纳后**：`conversation-nodes/inbox.ts:92-100` + `message.ts:114-126, 147-156` 在**同一轮（Turn）**内按实际事件 `seq` 生成 `kind: 'steering'` 气泡（`groupTree: 'input'`，不新开 Turn、不打断当前步），前段已完 step 停在上方，新 step 在气泡下方生长；
  3. **结算后**：`conversation-nodes/turn-process-presentation.ts:52-59` 标 `hasInterleavedInput = true`，`ChatNodeSeat.tsx:64-65` + `ChatGroupSeat.tsx:151` 设 `alwaysOpen = true`，含插话轮次永不整轮压回插话上方。

## 2. 自省
1. **本质**：「用户消息空间稳定（发在哪就停在哪、时间线绝不倒流）」与「单卡固定原位因果聚合」在长时运行中**必然冲突**。真正违反直觉的是把刚发的消息倒挂到上方；解法不能把群组和直聊一刀切——两者信息结构不同构。
2. **群组（多 Bot）**：用户提出「运行卡移到底部」方向对，但必须限定**只移被插话的那张运行卡**；同帖已结算/其他运行中的兄弟卡绝不动。A 在跑、B 已回完，插话 A → 插话落流尾、A 卡移到插话下方，B 留在原帖下不被顶乱。
3. **直聊（单 Bot）**：用户提出「分段」**完全不需要把 steer 改成 send/cancel**，与 D100「不打断当前步」零冲突——因为 `TurnTimeline.blocks` 本就带 `{ kind: 'steer' }` 精确切点，复用 DSH 的「单轮内按插话切段」即可两全。
4. **切入路径与合格产出**：先停倒挂（`room-flow-order.ts`）→ 群组按最新插话帖归位运行/结算卡、直聊按 `blocks` 中 `steer` 切段渲染（运行中读 `LiveFrame.blocks`，结算读 `TurnLogEntry.blocks`）；合格产出 = 任一视图插话后用户气泡稳停流尾、新进展在其正下方可见，全量无回归且满足 D62/D77/D103。

## 3. 群组方案对比
| 维度 | **G1（推荐）：插话落流尾 + 被插话运行卡移至插话下方** | **G2：插话落流尾 + 运行卡原地不动（双向定位锚）** |
|---|---|---|
| **换来什么** | 发完消息原地可见，紧挨下方就是该 Bot 实时进展；结算后最新结论也在流尾（与 D116 交接落尾一致），视线零跳转 | 原帖下多 Bot 卡并列完整保留；零卡位移动、零 key 变化 |
| **付出什么** | 原帖下少了被插话 Bot 的最终卡（多 Bot 同帖结果拆分；若一次 `@A @B` 双插话则 A/B 两卡同移至插话下） | 用户视线在底部，但新进展在几屏上方，每次插话都要点跳转或上滚，未解决核心痛点 |
| **多 Bot 动静规则** | **仅移被插话的运行卡**；原帖、已结算兄弟卡（如 B）、未被插话的运行卡均不动；原帖下不留空洞（可选 1 行轻灰提示） | 全部卡片不动；插话底行挂 `已发给运行中的 A ↗`，运行卡头标 `含 N 条插话` |
| **D103/D62/D77 合规** | 运行卡改用稳定轮次 key（如 `turn:${chatId}:${startedAt}`）并在结算复用，虚拟列表仅 1 项索引重排（视口外照常真卸载）；`LiveSource` 归属父级 `GroupRoomView` 不因重排断流；未变更行全 `memo` 零重渲染（D62），零全表 `measure()`（D77） | 天然合规，零重排成本 |

## 4. 专注直聊方案对比
| 维度 | **D1（推荐）：单轮按 `TurnTimeline.blocks` 的 `steer` 块分段** | **D2：取消 steer，改为 `cancel + 新 send` 或队列 `send`** |
|---|---|---|
| **换来什么** | 100% 守住 D100 不打断当前步的 steer 语义；前段（含正在跑的当前工具）停在上方，用户插话气泡落中，后续新思考/工具/结论从下方生长；协议与池 0 改动 | 每段天然是独立 turn，无需切分 `blocks` |
| **付出什么** | 结算态直聊需读 `turns/<chatId>.jsonl` 的 `blocks` 还原分段（加载前暂以 `groups/<id>.jsonl` 的插话气泡兜底）；极端超长轮发生 `blocksTruncated` 时早期段可能合并 | **破坏 D100 核心能力**：cancel 丢弃正在跑的长任务上下文；排队则失去运行中纠偏能力 |
| **过程区与 DSH 异同** | **同**：同一轮不拆 Turn、不把插话压回上方、结算后保持分段（对齐 DSH `hasInterleavedInput`），各段过程区各自可折叠为 1 行。**异**：ACP 无 `next-step` claim 队列，`_session/steer` 经 RPC 接受即入 `blocks`，故跳过 DSH 的 `PendingSteeringBubble` 过渡态直接切段（进行中工具留上段、完成后新步自然落下方） | 与 DSH 主会话机制完全背离 |

## 5. 推荐与待用户拍板点
- **推荐组合**：**群组选 G1 + 专注直聊选 D1**（均彻底取消插话气泡倒挂，守住「我发的消息永不移位」底线）。
- **需用户拍板的 3 个细节**：
  1. **群组 G1 结算后归属**：A 被插话移到流尾并跑完后，最终回复卡是**留在插话帖下方（推荐，与 D116 交接落尾一致，不再回跳）**，还是跑完又跳回原帖下方？
  2. **群组 G1 原帖下是否留痕**：原帖下被移走的 A 卡位置，是**完全不留占位（推荐，画面最干净）**，还是留 1 行极轻提示 `A 已移至最新插话处 ↘`？
  3. **直聊 D1 历史回看**：打开很早之前带插话的直聊记录时，是否确认按 DSH `hasInterleavedInput` 规则**始终保持「前段 → 插话气泡 → 后段」分段展示**（各段过程区默认折 1 行、正文始终展开）？

---

## 附录：DSH 0.3.0 流式插话 7 项逐处对照（2026-12-16 只读核查）

> 核查源码：`DSH.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/`（0.3.0-rc.1）对照本仓 D1（`3f80e19` + `f7a6470`）。

| # | 维度 | DSH 0.3.0 源码做法（文件:行号） | 本仓 D1 现状 | 差异与改/不改 |
|---|---|---|---|---|
| 1 | **插话气泡落哪** | 发送即以 `PendingSubmissionBubble`/`PendingSteeringBubble` 落于 `<RunningStatus />` 之后（流最尾，`ChatFlow.tsx:73-99`）；认领后转 `kind:'steering'` 移到状态行上方（`ChatView.module.css:215` 状态行 140ms 下滑，气泡不动） | ACP 无待认领队列，`steer` 立即进 `TurnTimeline.blocks`（150ms 帧前由 `steeredPosts` 兜底，`GroupRoomView.tsx:3702`）落上段下方 | **微差·不改**：受 ACP 无 inbox 队列所限，直落流尾已达「气泡立刻可见且不跳位」 |
| 2 | **上段怎么收口** | 进行中工具按 `callId` 锚在原 `seq` 原位更新直至 `tool/result`（`tool.ts:61-125`）；`process-groups.ts:153-155` 遇 `steering`（`groupTree:'input'`）调 `flush(true)` 标上段 `closed:true`（停 shimmer、不重挂） | 进行中工具按 `callId` 留 Segment 0 原位更新（`live={isLast \|\| segHasActiveTool}`），但上段无活跃工具时仍全展开平铺 | **微差·轻改**：上段无活跃工具且非末段时停 shimmer 并允许独立折 1 行 |
| 3 | **新内容生长与 Key** | 新 step 落 `steering` 下方，`process-groups.ts:132-141,173-189` 新开独立 `ProcessGroup`（`key=['process',first.key,part]`），上段 DOM 零重挂 | `GroupRoomView.tsx:3676` 在 0→1 次插话时从裸 `<TurnBlocks>` 切换进 `<div data-focus-segmented>`，**触发 Segment 0 整棵重挂**（丢工具展开态） | **实差·必改**：专注直聊运行卡始终统一走分段容器（0 次插话即 `seg.index===0`），保证 0→1 次插话上段零重挂 |
| 4 | **滚动跟随** | `use-chat-scroll.ts:74-95` 将 `steeringInput`/`submissionSteers` 判为 `ownInput`，强制 `followTail('instant')`（禁 smooth 防生长推走气泡）；用户上滚由 `use-scroll-follow.ts:90-95` 放手不抢滚；`hasInterleavedInput` 仅控折叠 | 专注直聊插话写进运行卡内部，虚拟列表项数不变，**未触发显式 `instant` 贴底**；用户上滚停跟已有 | **实差·必改**：专注直聊发插话后主动触发一次 `instant` 贴底（不改用户上滚停跟逻辑） |
| 5 | **结算折叠态** | `turn-process-presentation.ts:52-59` 标 `hasInterleavedInput=true` → `ChatNodeSeat.tsx:65-66`/`ChatGroupSeat.tsx:155` 禁整轮折叠；各段内过程块仍独立折 1 行、正文与插话气泡常显 | D131（`f7a6470`）已按 `steer` 切段 + 每段内连续过程块独立折 1 行 + 正文与插话气泡常显 | **一致·不改** |
| 6 | **段边界视觉** | 无分割线/缩进/时间戳；仅给首批首条插话 `data-chat-steering-batch="start"` 加顶距 `--dsh-chat-flow-gap: calc(44px + delta)`（`ChatView.module.css:195-197`），连续插话间 4px | `FocusSteerBubble` 无横线，但首条插话顶部呼吸间距偏紧 | **微差·轻改**：给段内首条插话气泡加清晰顶部留白，与上段工具卡拉开呼吸感 |
| 7 | **`next-step claim`** | `inbox.ts:89-120` + `steering-history.ts:26-52` + `message.ts:113-126`：step 间隙发 `agent/inbox/spliced` 认领 `next-step` 队列，不截断 `tool/result`，随后 `user/message` 命中即标 `steering` + `batchStart` | ACP 无 `inbox/spliced` 事件，按发送时刻插 `{kind:'steer'}` 且工具按 `callId` 原位更新，不破坏 tool 配对 | **协议差异·不改**：用户视角因果等价 |

**建议独立小提交范围（待 lead 核准后改）**：① 专注直聊运行卡统一分段容器消灭 0→1 次插话上段重挂（#3）；② 专注直聊发出插话后显式 `instant` 贴底一次（#4）；③ 顺手补上段无活跃工具时可折/停 shimmer（#2）与首条插话顶距（#6）。共涉及 `src/client/GroupRoomView.tsx` + 1 份行为变异测试。
