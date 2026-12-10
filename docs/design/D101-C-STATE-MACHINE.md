# D101-C 工作事项状态机、协作融入与只读面板收口规格（只读）

- **定位**：配合 [D101-B-DESIGN.md](./D101-B-DESIGN.md) 构成 `1.9.2` 完整实现规格（1.9.0 群组能力的完善补齐，接在 1.9.1 之后）。本稿明确三项最终收口：① **面板对人纯只读**（废除「人类编辑」「由你代写」）；② **四态完整状态机与协作融入**；③ **自由看板 + 软删可追溯**。
- **硬边界**：严守协议两层注入（不可信正文永不进 `instructions`）、256-bit 组令牌鉴权、`expectedVersion` 乐观锁与**人驱动红线**（改/删任务绝不唤醒其他 Bot）；`run.ts` 不动。

---

## 一、四态明确定义（每个状态有独立语义与字段约束）

| 状态 | 定义 | 强约束字段与含义 |
|---|---|---|
| **`todo`（待办）** | 已识别、待推进的协作项，尚未开工 | 可无 `assignee`；面板位于 `blocked` / `doing` 之后 |
| **`doing`（进行中）** | 已有成员认领并正在推进的工作项 | **强制 `assigneeChatId` 非空**（未传自动认领为调用者）；记 `startedAt` |
| **`blocked`（受阻）** | 因外部依赖、信息缺失或待拍板无法继续 | **强制 `blockedReason`（≤300 字）非空**，可选 `blockedOn`（`user` / 成员名 / 外部依赖） |
| **`done`（已完成）** | 已有明确结论或产出、协作闭环的工作项 | **强制 `outcome`（≤500 字）非空**（结论/路径/黑板引用）；记 `completedAt`，清空阻塞字段 |

---

## 二、扭转表（自由协作：任一组成员 Bot 均可发起）

无「仅 assignee 可改」锁定；所有写操作受 `expectedVersion` 乐观锁保护（冲突返最新快照），且**绝不自动唤醒任何 Bot**。

| 合法扭转 | 前置校验（服务端强校验，缺则 `-32602` 拒绝） | 确定性副作用（数据 / 面板 / 房间流） |
|---|---|---|
| **创建 → `todo` / `doing`** | `title` 非空；初始为 `doing` 时若未指定 `assignee` 自动认领为创建者 | 分配 `T-N`、`version=1`；回复卡底芯片「创建事项 T-N」 |
| **`todo → doing`** | 若无 `assignee` 且未传入，自动设 `assignee = caller` | 写 `startedAt`；芯片「开始推进 T-N」 |
| **`todo/doing → blocked`** | **必填 `blockedReason`**（说清卡在哪、等谁） | 面板**置顶高亮**（琥珀/红 `StateDot` + 展示阻塞原因）；芯片琥珀标「T-N 受阻：\<原因\>」提醒用户介入 |
| **`blocked → doing/todo`** | 转 `doing` 保障 `assignee` 非空 | 自动清空 `blockedReason`/`blockedOn`；芯片「解除阻塞，恢复 T-N」 |
| **`doing/todo/blocked → done`** | **必填 `outcome`**（结论或产出摘要） | 写 `completedAt`、清阻塞、折入「已完成」；工具返回体提示 Bot「若有复用结论可同步 `write_own_board`」；芯片「完成 T-N：\<结论\>」（不自动唤醒创建者） |
| **`done → doing/todo`（重开）** | 转 `doing` 保障 `assignee` 非空（建议 `notes` 注明重开缘由） | 清 `completedAt`、重新浮回活跃区；芯片「重开事项 T-N」 |

*同态更新*（仅改 `title`/`notes`/`assignee`）合法且不改状态时间戳；**已软删任务拒写**。

---

## 三、状态如何融入协作（严守受信任 vs 不可信分层）

1. **受信任层（`buildGroupTrustedSummary`）——仅注入宿主计数，零不可信原文**：
   - 追加 1 行纯数字状态脉冲：`Group tasks: <B> blocked, <D> doing (<M> assigned to you), <T> todo.`（全为宿主整数，零注入面；只要有阻塞或本人 `doing`，Bot 开轮即感知并按需调 `list_tasks`）。
2. **不可信层（单次唤醒 `deltaResource` 的 nonce 围栏 JSON，≤2 KiB 切片）——按状态自动喂入高价值上下文**：
   - **`doing`（仅归属当前被唤醒 Bot）**：附 `id / title / notes`，开轮即衔接自己正在推的活；
   - **`blocked`（全组）**：附 `id / title / blockedReason / blockedOn`，让被唤醒成员知晓全局卡点、顺手解阻或提醒用户；
   - **`done`**：不灌入每轮唤醒（省预算），需要时由 Bot 调 `list_tasks({ status: 'done' })` 或读板主黑板回溯。
3. **面板与房间流融入**：
   - 面板排序按紧迫度固定：**`blocked`（置顶醒目）→ `doing`（显认领人）→ `todo` → `已完成 (N)`（默认折叠）→ `已删除 (N)`（默认折叠）**。
   - 房间流仅在回复卡底附 `12px` 轻活动芯片，`blocked` 用琥珀强调、引导人拍板或 `@` 队友；点击芯片高亮面板对应项。

---

## 四、软删规则（`delete_task`：自由而不无痕）

- **MCP 工具**：新增 `delete_task({ id, reason?, expectedVersion? })`，任一组成员 Bot 可调用（共 **7 个共享域工具**：`list_tasks` / `create_task` / `update_task` / `delete_task` / `list_boards` / `read_board` / `write_own_board`）。
- **落盘与追溯**：不物理抹除，写 `deletedAt`、`deletedBy`（`{ chatId, name }`）、可选 `deleteReason`（≤200 字），递增 `version` 与组 `revision`。
- **配额与可见性**：`list_tasks` 默认过滤已删（`includeDeleted: true` 可查）；软删条目不占 100 条活跃上限（独立保留最近 50 条软删历史，超限裁最旧）；面板底默认折叠「已删除 (N)」供人审计追溯。

---

## 五、人的纯只读面板与安全逃生口

- **修订 `D101-B`**：彻底删去人类新建/编辑工作事项、代写黑板与「由你代写」标记；段头副标改为 `AI 协作维护 · 只读浏览`（工作事项）与 `各 Bot 维护 · 全员可读`（黑板），去掉段头 `+` 按钮。人影响看板的方式统一为在房间流发帖让 Bot 协作更新。
- **人保留的操作（纯查看）**：面板展开/收起（宽屏默认展开，窄屏切页）、折叠/展开黑板全篇与已完成/已删除区、点击「原帖」定位 `data-room-seq`、点击回复卡芯片高亮对应项、复制文本。
- **有害内容逃生口（安全底线，非编辑）**：在每块黑板与每条任务的 `⋯` 菜单中**仅保留一项破坏性安全操作**——黑板为「清空此黑板」、任务为「彻底清除」（均走官方 `Modal(tone="warning")` 二次确认，**不提供任何文本编辑框**）。理由：一旦某 Bot 写入密钥、提示词注入或脏数据且后端故障/被劫持，发帖让 Bot 自删会失效；人必须能一键物理掐断有毒数据继续被 `deltaResource` / `read_board` 扩散。
