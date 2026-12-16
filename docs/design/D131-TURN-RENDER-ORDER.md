# D131 · 块渲染时序抓包核实、DSH 接线与改造代价

> **状态**：只读调研（未改代码）。**真机抓包证据**：`/tmp/d131-probe/{kiro,agy}-interleaved.json`；**DSH 源码对照**：`deepseek-harness/packages/client/ui-chat/src/client/`。

## A. 抓包事实与截图根因澄清
1. **双后端真机交错实测**（隔离 `/tmp/d131-probe/ws`，同 5 步「说计划→命令1→说观察→命令2→结论」）：
   - **kiro-cli**（48 帧）：`text(阶段一, 8586ms)` → `tool_call(STEP1, 8605..8713ms)` → `text(阶段二, 11909ms)` → `tool_call(STEP2, 11950..11980ms)` → `text(阶段三, 15050ms)` → `end_turn`。
   - **agy**（24 帧）：`thought(8305ms)` → `text(阶段一, 9707ms)` → `tool_call(STEP1, 10497..10535ms)` → `text(阶段二, 18143ms)` → `tool_call(STEP2, 19027..19063ms)` → `text(阶段三, 23752ms)` → `end_turn`。
   - **结论**：两个后端**都真实按时间交错发送** `agent_message_chunk` 与 `tool_call`，并非把正文攒到最后。
2. **`TurnTimeline.blocks` 实序**（`src/turn-events.ts:642-786`）：严格按到达序 `push`（连续同类 text/thought 合并；`tool_call_update` 原位更新），**零重排**。实得 `kiro=[text,tool,text,tool,text]`、`agy=[thought,text,tool,text,tool,text]`。
3. **用户截图澄清**：截图卡头为「`执行工具 · 2 分 ■`」——这是**运行卡**（`GroupRunningMemberCard` → `TurnBlocks`），**本就按到达序渲染**。`node --check ... [进行中]` 在正文上方，是因为 `agy` 启后台构建后让该工具留在 `in_progress`，随后发了 `thought` 和过渡正文「已确认 !5690 合入…」，**是后端真实发送序，非运行卡乱序**。
4. **真正错位在结算态 `GroupReplyCard`**（`GroupRoomView.tsx:403-411, 2595, 2800-2960`）：`extractProcessBlocks` 只剥末尾 text、把中间 `text(阶段一/二)` 留进上方 `processBlocks`，下方又整段渲染拼接后的 `entry.output`（`阶段一+二+三`），导致：① 群房间展开**重复渲染前段正文且乱序**；② 专注直聊结算把前段正文藏进上方过程折行、下方把三段粘在一起；③ 群房间折叠摘要取了 `阶段一` 而非最后一段 `阶段三`。

## B. DSH 主会话每一处接线（`ui-chat/src/client/`）
1. **数据层**（`conversation-nodes/{assistant,tool}.ts`）：订阅 `SessionEvent` 持久流，按 **`event.seq`** 锚定，不把所有内容塞进单数组：
   - `assistant-step` 按 `turn:step` 建节点，`blocks` 存 `reasoning/text/image`（`tool-call` 占位不渲染），`anchorSeq = firstVisibleSeq ?? settled.seq`。
   - `tool-call` 按 `callId` 独立建节点，`anchorSeq = 首次 delta/tool-call 的 seq`；`tool/result` 到来时**原位替换**为 `ToolResultNode`，`anchorSeq` 永不漂移。
   - Turn 内节点按 `anchorSeq` 升序排列，天然保持 `text → tool → text → tool → text`。
2. **渲染层与折叠**（`process-groups.ts:147-165`, `ChatNodeSeat.tsx:64-108`, `ChatGroupSeat.tsx:133-198`, `presentation-policy.ts:14-46`）：
   - `ProcessState` 顺序扫 Turn：`assistant-step` 拆 `groupPart:'reasoning'`（入过程组）与 `groupPart:'response'`（**立刻 flush 关闭前一组并站出组外独立渲染**）；连续的 `reasoning + tool-call` 聚为 `ChatGroupSeat`，可折 1 行，标题用 `processActivity` 汇总动作（「执行了命令…」），**不取正文当摘要**。
   - 轮级 `TurnProcessNodeView`（`耗时 N 秒 ⌄`）折 `answerAnchorSeq` 之前的过程行；默认 **`foldedReplies: 'all'`**（`chat-settings.ts:31`）让**每段中间正文在折叠态都保持可见**，只隐藏其间的思考与工具。
3. **流式生长与 `hasInterleavedInput`**：新 `assistant-step` / `tool-call` 凭更高 `seq` 尾追；`turn-process-presentation.ts:56-59` 检到晚于开场输入的 `input`（插话）时标 `hasInterleavedInput=true`，令 `ChatNodeSeat:65` / `ChatGroupSeat:151` `alwaysOpen=true` 且禁用轮级折叠，避免把过程和插话压回上方。
4. **运行中**：进行中 `tool-call` 稳停原 `anchorSeq` 槽位；后续 `text` 落其下方；工具完成时同 `callId` 节点**原位更新**状态/结果，不追加新 DOM、不重排。
5. **复制**（`TurnTailNodeView.tsx:65`, `turn-tail.ts:76`, `turn-assistant.ts:8`）：`assistantText(closing.blocks)`——**仅复制最后一个含文本 `assistant-step` 的可见 `text` 拼接**（不含 `reasoning` 与早期步骤文本）。
6. **Turn 数据 → DOM 对照图**：
```text
SessionEvent(按 seq):
  step1(text A) -> tool1(callId=c1, start->result 原位更新) -> step2(reasoning + text B) -> turn/end
        │ ProcessState (按 anchorSeq 扫描, response 截断过程组)
        ▼
  [TurnProcessNodeView 耗时 ⌄]           (轮级折叠控制; hasInterleavedInput 时禁用)
  [ChatNodeSeat step1 response: text A]  (foldedReplies:'all' 常显)
  [ChatGroupSeat: tool1 + step2.reason]  (连续过程聚 1 组, 默认可折 1 行, 标题按动作汇总)
  [ChatNodeSeat step2 response: text B]  (最终正文常显)
  [TurnTailNodeView: 复制(closing text) + 分支 + 用量 + 时间]
```

## C. 真实改动代价（逐项对照本仓现状）
| 模块 / 文件 | 改动内容 | 风险与兜底 | 工时 |
|---|---|---|---|
| `turn-events.ts` / `connection.ts` / `turn-log.ts` | **0 改动**（已按到达序落 `blocks`、工具原位更新） | 无 | 0 |
| `GroupRunningMemberCard` / `turn-blocks.tsx` | **0 改动**（`TurnBlocks` 已按 `blocks` 原序且遇 `text` 自动断组） | 无 | 0 |
| `GroupRoomView.tsx`（仅 `GroupReplyCard` 结算态） | 群房间展开直接 `<AcpMarkdownLinks><TurnBlocks blocks={noSteer} /></AcpMarkdownLinks>`；专注直聊按 `splitChronologicalRuns` 让每段 text 常显、其间连续过程块独立折 1 行（兼容 D1 分段） | 无 `blocks` 的旧回复回落 `entry.output`；卡 key 不变，D77 行级 `ResizeObserver` 仅重测本行，零全表 `measure()`；D62 `useStableSegments` 已 memo | ~1h |
| `bot-group-store.ts` / `pool.ts` / `face.ts` / `workbench-source.ts` / `room-reply-card.ts` | `GroupReplyPost` 加纯加法可选字段 `finalText?: string`（多 text 块时写最后一段）；群房间折叠摘要优先用 `lastTextBlock(rawBlocks) ?? entry.finalText ?? entry.output` | D6 纯加法，旧 JSONL 无 `finalText` 回落 `entry.output`；折叠态零额外 `loadEntry` RPC；需注意 `d105-conversation-flow.spec.tsx` 测了 `extractProcessBlocks`，保留导出即可 | ~0.5h |
| 变异测试 + 隔离真机 2 张补充截图 | 6 条变异 + 真机交错回复（展开时间序 + 折叠取末段） | 复用既有 `d213` 测试夹具 | ~0.5h |

**合计真实工时**：约 **2 小时**（客户端约 80 行 + 宿主纯加法约 25 行），不碰协议与 `TurnTimeline`，风险低。

## D. 建议
1. **值得进 2.1.3，但聚焦结算态**：真机抓包证实 kiro/agy 确实交错发块，且**运行卡本来就是对的**，问题只出在结算态 `GroupReplyCard` 的双区拆分与折叠摘要取首段——改动小、收益直接。
2. **仿照 DSH 的精确做法**：
   - 群房间展开：直接用 `TurnBlocks` 原序渲染去 `steer` 的 `rawBlocks`（天然做到「遇 text 断组、连续过程聚一行」）。
   - 专注直聊：仿 DSH `foldedReplies: 'all'`——每段 text 原位常显，其间每段连续过程块各折 1 行，与 D1 `steer` 分段无缝正交。
   - 折叠摘要：优先取 `lastTextBlock(rawBlocks) ?? entry.finalText ?? entry.output` 首段（零 RPC、旧数据无损回落）。
3. **1 处需用户确认**：复制按钮是**保持复制全文 `entry.output`**（群房间折叠态复制整条回复更符合预期，推荐），还是完全仿 DSH 只复制最后一段 `finalText`？
