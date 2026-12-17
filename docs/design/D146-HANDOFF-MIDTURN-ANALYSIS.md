# D146 · 交接「允许」点不动 / 失效两场景根因分析（2.1.6）

> **只分析不改代码** · 基线 `d216`（`main` @ `4fbb347`）· 隔离 DSH 0.3.0 真机实测 + 真实群日志核对

## 1. 隔离 DSH 0.3.0 真机复现与对照结果

使用 `scripts/iso-dsh.sh` 隔离启动 0.3.0-rc.1（mock ACP agent 真实调用 stdio MCP `propose_handoff`，运行中保持挂起）：

| 场景 | 实测操作 | `允许` 按钮 | 错误文案 | 宿主行为 & 唤醒 | 截图证据 |
|---|---|---|---|---|---|
| **对照（lead 初猜）：运行中 `propose_handoff` 不带 `taskId`** | 验证官运行中调用无 `taskId` 提议，点「允许」 | `disabled=false` → 点击后卡片消失 | 无 | **成功**（`assist` 模式，`pool.ts:5755-5771` 放行），立刻唤醒主设计架构（`stillVisible=0`） | [01-before](file:///Users/Tulane/.gemini/antigravity-cli/brain/eeb3d183-fbdc-49b0-845a-c393479b2731/d216-d145-shots/01-notask-midturn-before-click.png) / [02-after](file:///Users/Tulane/.gemini/antigravity-cli/brain/eeb3d183-fbdc-49b0-845a-c393479b2731/d216-d145-shots/02-notask-midturn-after-click.png) |
| **场景 1（截图 1 `ffb3295e`）：同任务二轮乒乓运行中提议** | T-1 第一轮已交接给主设计架构并移回验证官；二轮验证官**运行中**再调 `propose_handoff(taskId:'T-1')`，点「允许」 | 点击前后均 `disabled=false`（亮黑） | **无红字**（`[]`） | **静默无动作**：卡片留 `pending`（`stillVisible=1`）、**0 唤醒**（`wakesOnClick=0`），受阻卡误显 `已交接给 主设计架构` | [03-dead-click](file:///Users/Tulane/.gemini/antigravity-cli/brain/eeb3d183-fbdc-49b0-845a-c393479b2731/d216-d145-shots/03-pingpong-task-midturn-dead-click.png) |
| **场景 2（截图 2 `1cba7011`）：`update_task(done)` 与 `propose_handoff(taskId)` 矛盾** | 验证官对 T-28 既标 `done` 又调 `propose_handoff(taskId:'T-28')`（真实群日志 `seq 1049/1051`） | `disabled=true`（置灰） | 红字「该工作事项当前状态无需交接。」 | 宿主允许给 `done` 任务建 `pending` 交接（`pool.ts:5235`），出生即失效；反向顺序则 `update_task(doing)` 覆盖 D138 `blocked` | 用户原图 `1cba7011...` |

> **纠正初猜**：运行中不带 `taskId` 的 `propose_handoff` **可以**点动并正常唤醒（并非 D138 漏覆盖）；真正「亮着却点不动、零红字」的是**场景 1**，而「结算后灰掉报无需交接」的是**场景 2**。

## 2. 精确根因（附代码行号）

### 场景 1 · 二轮乒乓运行中提议点「允许」静默失效
1. `proposeHandoffFromTool`（`src/pool.ts:5310-5327`）落盘 `origin:'tool'` 时 **`sourceReplySeq` 为空**，直到发起方回复结算才由 `appendGroupReplySafe`（`src/pool.ts:6448-6455`）补写。
2. 点击「允许」进入 `approveGroupHandoff`（`src/pool.ts:5638, 5764-5774`）：已通过 `handoffId` 命中新一轮 `matchedHandoff`（`ho-round2`），但第 `5769` 行旧版幂等兜底**漏判 `matchedHandoff === undefined`**：
   ```ts
   if (sourceReply === undefined && sourceTask !== undefined && item.handoff.taskId === sourceTask.id) return true
   ```
   因 `sourceReply === undefined` 且 `sourceTask.id === 'T-1'`，它误撞上**第一轮**历史 `handoff-approved` 记录（`ho-round1`），第 `5773` 行直接返回 `{ post: priorApproved, handoff: ho-round2(仍 pending), alreadyApproved: true }`。
3. **静默后果**：宿主不抛 `GroupHandoffError` → 客户端无红字（`SharedDomainPanel.tsx:1807-1821`）、按钮保持亮黑（`2223`）；`GroupRoomView.tsx:5918` 见 `alreadyApproved: true` 跳过乐观唤醒 → **零状态变更、零唤醒**。等验证官跑完补写 `sourceReplySeq` 后 `5769` 不再命中才突然能点。
4. **连带 UI 假态**（`src/client/GroupRoomView.tsx:5870-5883`）：`approvedTaskKeys` 只要历史上曾批准过 `(taskId, targetChatId)` 就永久标已交接，无视更新的 `pending` 交接，导致受阻卡仍显示「已交接给 主设计架构」。

### 场景 2 · Bot 行为矛盾（`update_task` 与 `propose_handoff(taskId)` 互相打架）
1. **先 `update_task(done)` 再 `propose_handoff(taskId)`**（对应截图 2 与 `seq 1049/1051`）：`proposeGroupHandoffByBot`（`src/pool.ts:5235`）只查 `taskSnap.active`（`deletedAt === undefined`，**包含 `done`**），不拒 `done` 任务；`markBlockedOnHandoffProposal`（`5247`）跳过 `done`，但 `5311` 仍落盘 `state:'pending', taskId:'T-28'`，造出出生即死卡。语义上 Bot 是想说「T-28 已验证完，请主设计架构推进下一步升版」，却误传了已完成的 `taskId`。
2. **先 `propose_handoff(taskId)` 再 `update_task(doing|done)`**：D138 刻意不升 `task.version`（`5244`），同轮 `update_task` 零冲突覆盖状态——改 `done` 会触发 `pool.ts:7034` 静默作废刚提的交接；改 `doing` 则不触发作废（`7032-7037` 只管 `done`/`handedOff`），导致交接留 `pending` 但点「允许」报 `task-not-actionable`。
3. **规则缺失**：`GROUP_SHARED_DOMAIN_TRUSTED_RULES` 与 `propose_handoff` 工具描述未告知 Bot「已完成任务不要传 `taskId`（省略走协助交接或新建后续任务）；已提议交接的任务等待用户拍板前不要再 `update_task`」。

## 3. 修法范围（供拍板，不改代码）

1. **修场景 1（必做，约 15 行）**：
   - `src/pool.ts:5769`：旧版按 `taskId` 判重仅在 `matchedHandoff === undefined` 时生效；命中明确 `handoffId` 时只认该 `handoffId` 自身的 `approved` 历史。
   - `src/client/GroupRoomView.tsx:5870-5883`：`approvedTaskKeys` 排除当前仍存在 `pending` 交接的 `(taskId, targetChatId)`。
2. **修场景 2（三条路一起堵）**：
   - **宿主门禁 A（`propose_handoff`，`src/pool.ts:5235`）**：若传入的 `taskId` 已是 `done` → 返回可行动 `isError`：「工作事项已完成，不能再作为待移交任务；若要发起后续协作请省略 `taskId` 或新建后续工作事项」。
   - **宿主门禁 B（`update_task`，`src/pool.ts:7025`）**：**建议拒（`isError`）而非放行**。理由：Bot 刚提议把任务交人又自己改状态，本身是指令冲突；若放行且不动交接，右栏又会生出 `doing/done` 死卡。对存在 `pending` 提议交接的任务，同轮或跨轮 `update_task` 改 `status`/`assignee` 一律拒并提示：「该任务有待用户拍板的交接给 X；请等待拍板，或由目标方 `decline_handoff` / 先等用户处理后再改」（纯补充 `notes` 可放行，不碰状态与归属）。
   - **规则与工具文案（`src/group-boards.ts` / `src/main-context-bridge.ts`）**：补一句「对某任务调用 `propose_handoff(taskId)` 后不要再对该任务调用 `update_task`，等待用户拍板；已完成任务推进下一步时不要带旧 `taskId`」。
   - **右栏兜底卡（`src/client/SharedDomainPanel.tsx:2219-2257`）**：对存量/极端已变 `done` 的关联任务，保留置灰显因并说明操作者（「任务已由 <更新人> 标为完成，原移交失效」），同时提供次要按钮**「按协助交接仍允许」**（剥离 `taskId` 以 `assist` 模式唤醒目标，不改已完成任务）+「忽略」，避免用户只能干瞪眼点忽略。
3. **运行中温和提示（可选）**：当 `propose_handoff` 发起方仍在运行（`sourceReplySeq === undefined`）时，右栏卡按钮旁加轻灰注记「发起方仍在运行，允许将并行唤醒目标」（不禁用按钮）。

## 4. 人驱动红线与并发核查

- **人驱动红线未破**：任何场景均需用户显式点击「允许」，零 Bot 间自主唤醒；「按协助交接仍允许」同样是人手点击且不写任务。
- **运行中批准并发风险（发起方 A 未停时唤醒目标 B）**：
  1. **任务归属与写冲突**：`transferOwnershipOnHandoff`（`pool.ts:5883`）原子移交归属并 `version + 1`；若 A 运行中再调 `update_task(oldVersion)` 会被乐观锁干净拒绝；加上场景 2 的 `pending` 门禁后，未批准前 A 也不会先改坏状态。
  2. **`claim_handoff` 闭环**：点击「允许」立刻落盘 `approved`，B 走已批准交接资源，不会再进 `claim_handoff` 待接手列表，无双重认领。
  3. **`handoffChain` 截断（已知权衡）**：`buildHandoffChainInfo`（`pool.ts:6725-6774`）依赖 `sourceReply.handoff.sourceReplySeq` 回溯多跳链路；运行中批准时 `sourceReply === undefined`，链路退化为单跳 `[A, B]`（安全无环，仅丢失 A 之前的上游跳历史）。

## 5. 变异清单（6 条）

1. **场景 1 乒乓复活**：T-1 已有第 1 轮 `handoff-approved(→B)` → 第 2 轮 A 运行中 `propose_handoff(taskId:'T-1', target:B)` 产 `ho-2` → 点「允许」→ 必须成功（`alreadyApproved !== true`）、`ho-2` 变 `approved`、B 唤醒 1 次。
2. **同 ID 防重不变**：对同一个 `ho-2` 连续调两次 `approveGroupHandoff` → 第 2 次仍返回 `alreadyApproved: true` 且 0 额外唤醒。
3. **无 `taskId` 运行中回归锁**：A 运行中 `propose_handoff`（无 `taskId`）→ 点「允许」走 `assist` 立即唤醒 B，不改任何任务。
4. **场景 2A `done` 任务拒提议**：T-2 已 `done` → `propose_handoff(taskId:'T-2')` 返 `isError` 且引导省略 `taskId`，右栏不产死卡。
5. **场景 2B `pending` 任务拒 `update_task` 改态**：T-2 有 `pending` 交接 → A 调 `update_task(status:'done'|'doing')` 返 `isError`、任务保持 `blocked`、交接保持 `pending`；仅改 `notes` 允许。
6. **UI 受阻卡与兜底**：乒乓二轮 `pending` 期间，T-1 受阻卡不再显示陈旧「已交接给 B」；存量 `done` 死卡显示操作者原因并可通过「按协助交接仍允许」唤醒 B（任务仍为 `done`）。
