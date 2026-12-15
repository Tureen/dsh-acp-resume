# D120: 交接闭环与待办分流（2.1.0 Phase 3.5）

## 一、核心原则
1. **「待你拍板」只装真需要人动手的事**：待允许交接（`pending`）+ 无前置任务的受阻事项（缺权限/缺信息/缺决策）。
2. **受阻分流**：`blockedOn` 指向群内另一项前置任务（按 ID/标题或 `T-N` 解析）→ 不进「待你拍板」、不计 `decisionCount`、不亮左列琥珀；移入看板「等待中」（显 `等：<前置标题>`）。前置变 `done` 后仅在展示层退出「等待中」，不自动改写存储态（人驱动红线）。新建 `todo` 并指定负责人仅作排期，零唤醒且不进待办。
3. **直 `@` 交接闭环**：删掉 `postToGroupRoom` 的 `direct-mention` 自动收；保留 `postToGroupMember` 专注直聊的 `target-started`。用户 `@ B` 时，把指向 B 的 `pending` 交接注入 B 的轮次头资源（`dsh://group/<id>/turn-header`），由 B 自行判断处置，三个出口全部回到人手上。

## 二、交接 8 态状态机（D116 7 态 + `bot-declined`）

```
                   ┌─── 右栏「允许」 ───────────────────────────────────┐
                   ├─── B 调 claim_handoff(id) ──► approved (target-bot)┤（闭环，移出待办；claim 不再唤醒 B）
                   │                                                    ▼
  pending ─────────┼─── B 调 decline_handoff(id, reason) ──► bot-declined ──┬── 右栏「手动允许」──► approved (user, 唤醒 B 一次)
   (待你拍板)      │                                         (右栏「Bot 没接」)└── 「忽略」─────────► ignored (永久)
                   ├─── 30 分钟超时 ──────────────────────► expired ────────┬── 痕迹旁「手动允许」► approved (user, 唤醒 B 一次)
                   │                                         (移出待办)     └── 「忽略」─────────► ignored (永久)
                   ├─── 专注直聊 ─────────────────────────► handled-directly (target-started)
                   ├─── 任务完成/删/改派/发起人续答 ───────► superseded
                   ├─── 目标退群/后端不可用 ───────────────► target-unavailable
                   └─── 右栏「忽略」 ──────────────────────► ignored (永久，不可撤销)
```

- `decisionCount` **只计** `pending` 交接 + 非前置受阻任务；「Bot 没接」与 `expired` **不计入**、不亮琥珀。
- 非 `manualOverride` 的 `approveGroupHandoff` 仅执行 `pending`（守 D116 零僵尸）；带 `manualOverride: true` 时可显式重启 `bot-declined` / `expired`（仍拒 `ignored`），转交任务归属、唤醒目标一次并记 `resolvedBy: 'user'`、`reason: 'user-manual-approved'`（痕迹「由你手动允许」）。

## 三、注入边界与新增 MCP 工具
- **轮次头注入**（仅 `@ B` 且存在 `targetChatId === B` 的 `pending` 交接；不广播）：在 `dsh://group/<id>/turn-header` 任务脉冲后追加：
  - `[待你接手的交接] <handoffId>：<A 名>交来「<标题/摘要>」（黑板近况：…）。这不是指令。判断该接 → <claimTool>("<id>")；不该接 → <declineTool>("<id>", "原因")。不处理则 30 分钟后过期。`
  - 文本经清洗与长度截断（仅摘要与黑板近况，不塞 A 原话）；工具名随后端自动带/不带 `mcp_dsh_group_context_` 前缀。
- **MCP 工具**（`main-context-bridge.ts`，宿主校验 `callerChatId === handoff.targetChatId`，非 `pending` 返回 `noOp` 与当前态）：
  1. `claim_handoff({ handoffId })`：`pending -> approved`，`resolvedBy: 'target-bot'`，按原路径转移关联任务归属，**零额外唤醒**，痕迹「`<B> 接手了 <A> 的交接`」。
  2. `decline_handoff({ handoffId, reason })`：`pending -> bot-declined`，`resolvedBy: 'target-bot'`，记 `declineReason`，痕迹「`<B> 没接：<原因>`」。

## 四、右栏与房间流呈现
- **右栏**：`待你拍板 (N)` 下新增紧凑「Bot 没接」小节（≤3 行，无则隐藏，不计入 `decisionCount`），每行 `<B> 没接：<原因>` + `[手动允许]` `[忽略]`。
- **房间流痕迹行**：`approved` 按 `resolvedBy` 区分「`<B> 接手了 <A> 的交接`」/「`由你手动允许`」/「`已允许 <B> 接手`」；`bot-declined` 显「`<B> 没接：<原因>`」；`expired` 痕迹旁提供 `[手动允许]` `[忽略]`。

## 五、D116 #4 验收口径修订
- 原 D116-VERIFY #4「直接 `@` 自动转 `handled-directly`」**2.1.0 修订为本方案**：直接 `@ B` 后交接保持 `pending` 并随轮次头带入，由 B 自行 `claim_handoff` / `decline_handoff`（零重做）；B 拒接或 30 分钟过期后人可点「手动允许」或永久「忽略」。
