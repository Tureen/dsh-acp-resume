# D145 · 本地存储层整体审计（2.1.6）

> 只审计不改代码 · 基线 `d216`（`main` @ `4fbb347`）· 范围：`$DSH_HOME/storages/acp-resume/` 全量文件 + 浏览器 `localStorage`

## 1. 全量存储总表

| 文件路径 | 存什么（关键字段） | 写 / 读方 | 上限与截断（含告知标志） | 主要缺口 |
|---|---|---|---|---|
| `registry.json`（含 `.corrupt-*` 备份） | `sessions[]`（含 `remoteSessionId`/`cwd`/`command`/`args`/`botId`/`ownerSessionId`）、`bots[]`、`groups[]`（含 `handoffPolicies`）、`rosters{}` | 写：`pool.ts` 原子写<br>读：宿主 / UI（Bot 不可读） | 无上限；损坏时整文件改名留存 | 含明文路径与启动参数；`.corrupt-*` 永不清理 |
| `turns/<chatId>.jsonl` | `turn`（`message`/`output`/`blocks[]`/`plan`/`usage`/`images`/`files`/`userPostSeq`）、`user-post`、`event` | 写：`pool.send` 追加<br>读：UI 展开按 `turnSeq` 读；`read_peer_turns` | `message` 8192ch、`output` 32768ch、单行 **128 KiB**（保留末段 8 KiB，按最旧工具出→入→内容裁剪，标 `blocksTruncated`/`blocksOmitted`）；>400 逻辑轮裁至 **200** | **`read_peer_turns` 剥光 `blocks`/`changedFiles`/`usage`**；工具 `rawInput`/`rawOutput` 未脱敏 |
| `groups/<id>.jsonl` | `post`（`text`/`images`/`files`）、`reply`（`output`/`finalText`/`cwd`/`turnSeq`/`activities`≤12/`changedFiles`≤64/`handoff`/`handoffChain`）、`system`、`handoff`、`handoff-migrated` | 写：`GroupRoomLog.append`<br>读：UI / 宿主 / `read_room_posts` / `search_group` | `text`/`output`/`finalText` 32000ch（**无 `*Truncated` 标志**）；>500 条或 **4 MiB** 裁最旧行 | **G1 写入丢 4 字段**（见下）；与 `turns` 200 轮窗口错配；裁剪可裁掉 `handoff-migrated` 水位线 |
| `groups/<id>/tasks.json` | `nextNumber`、`revision`、`tasks[]`（4 态 + 乐观锁 + 移交审计 + 软删） | 写：MCP 任务工具 / 交接<br>读：UI / `list_tasks` / 唤醒增量（≤2 KiB） | 活跃 ≤100、软删 ≤50；title 120 / notes 1000 / blocked 300 / outcome 500 | 无字段变更历史（可接受，非高频） |
| `groups/<id>/boards/<chatId>.json` + `meta.json` | v2 分层 `current`(≤1,500ch) / `done`(≤10,120ch) / `pitfall`(≤10,500ch) + 元数据 | 写：`write_own_board`<br>读：UI / `list_boards` / `read_board` | 整板 ≤ **6 KiB**；超 10 条自动逐出最旧 `done`/`pitfall` | 逐出无归档（刻意受控防膨胀，不建议存历史版） |
| `groups/<id>/cursors.json` | 各成员 `lastReadRoomSeq` 映射 | 写：回复结算 / 读：增量唤醒 | 仅按成员数增长，移出/删组清理 | 正常；无缺口 |
| `bots/<id>/memory.json`（旧 `MEMORY.md`） | `userRules`（Bot 只读）+ `entries[]`（`preference`/`pitfall`/`conclusion`） | 写：设置页 / `write_own_memory`<br>读：UI / 首轮注入资源 | 单条 300ch、>8 条 `conclusion` 压为 120ch、整文件 **≤8 KiB** | 正常；跨组共享语义清晰 |
| `groups/<id>/{images,files}/*` & `chats/<id>/{images,files}/*` | 粘贴图片与非图附件二进制原件 | 写：发帖 / 直聊上传<br>读：UI 预览 / ACP 块加载 | 单图 ≤5 MiB、单文件 ≤10 MiB；**无总量上限、无裁剪 GC** | **G4 孤儿附件永不回收**（JSONL 裁旧后磁盘永久泄漏） |
| `workflows/<ownerId>.jsonl` | 1.x `run-start` / `run-end` 步级摘要（无正文） | 写：WorkflowEngine / 读：1.x 面板 | >100 次裁至 50 次 | 1.x 存量兼容，冻结不扩 |
| `backend-choices.json` & `backend-readiness-cache.json` | 后端 `configOptions`/`effortByModel` 与就绪探针结果（含 `configHash`） | 写：`pool` / `readiness`<br>读：启动 / 选单 | 无条目数上限（通常 <20 KiB） | 已删后端旧键不回收；含本机 `executable` 绝对路径 |
| 浏览器 `localStorage` | `lastSeenSeq`（绿点已读）、左栏折叠、默认目录 | 写/读：仅客户端 UI | 浏览器配额（极小） | 无缺口 |

## 2. 缺口清单（按严重度排序，共 7 条）

1. **G1 · [高/真 Bug] `GroupRoomLog.append()` 静默丢弃 4 个已落盘设计字段**（`src/bot-group-store.ts:2462-2493`）：`GroupReplyPost` 类型声明且 `parseGroupRoomEntry`（`3412-3441`）在读 `toolCallCount`/`usage`/`compacted`/`freshSession`，但 `append()` 漏写这 4 个字段！**影响**：用户与 UI——重启 DSH 后群卡片丢失「上下文已压缩」标记、用量快照，且 `isBackendFaultReply` 缺 `toolCallCount` 无法安全跳过含工具回复。**建议**：**必存**（每条 <120 B，零体积压力）。
2. **G2 · [高] `read_peer_turns` 剥离了 `turns/*.jsonl` 里已存的工具摘要与改动文件**（`src/pool.ts:6969-6979`）：**纠正前设**——群回复其实**有**落盘 `blocks[]` 在 `turns/<chatId>.jsonl`（UI 展开通过 `sourceFor(chatId).loadEntry(turnSeq)` 重启后仍可读！），真正让 Bot 看不到队友工具调用的是 `readPeerTurns` 只返回 `message/output/stopReason`！**影响**：协作 Bot（需确认队友跑了哪些命令/改了哪些文件）。**建议**：**不改存盘，改读接口**——`read_peer_turns` 追加轻量 `tool_summary`（工具名/状态/耗时，不含大段 `rawOutput`）+ `changed_files`，受现有 12 KiB 预算约束，**磁盘代价 0 B**。
3. **G3 · [中] `turns`（200 轮）与 `groups`（500 条）裁剪窗口错配 + `handoff-migrated` 可被裁掉**：群里活跃单 Bot 超 200 轮后，`groups/<id>.jsonl` 里的旧 `turnSeq` 悬空，重启展开报加载失败；且 `groups` 裁剪若丢掉 `handoff-migrated` 水位线（`bot-group-store.ts:2508`），会触发旧回复重复迁移。**影响**：用户回看 & 交接状态机。**建议**：裁剪 `groups` 时**置顶保留最新 `handoff-migrated` 行**（+60 B）；UI 遇悬空 `turnSeq` 显示「详细过程已随旧轮次清理」而非报错。
4. **G4 · [中] 附件目录（`images/` & `files/`）无孤儿 GC**：JSONL 裁剪旧帖/旧轮后，对应图片/文件永驻磁盘直到删组/删会话。**影响**：长期用户磁盘（50 张截图 ≈ 50–250 MiB）。**建议**：在 `GroupRoomLog.trimIfNeeded` / `TurnLog.trim` 原子重写后，顺带清理不再被保留行引用的孤儿附件，**体积收益最大**。
5. **G5 · [中] 隐私：`turns/*.jsonl` 工具块与 `groups/*.jsonl` 未脱敏**：`turns` 的 `rawInput`/`rawOutput` 会把命令行输出里的 token/secret 明文落盘；`groups` 存明文绝对 `cwd` 与附件 `path`。**影响**：用户隐私与日志分享安全。**建议**：`TurnLog.logBlock` 复刻 `sanitizeStartErrorDetail` 的 token/Bearer/`sk-` 脱敏（保留路径供排查），**体积代价 0 B**。
6. **G6 · [低] 截断口径与告知不一致**：`turns` `message` 8192ch / `output` 32768ch 且标 `*Truncated`；`groups` `text`/`output` 32000ch 静默截断无标志。**影响**：长回复排查与 Bot 读帖判断。**建议**：对齐 32768ch 并在 `groups` 补 `outputTruncated?: true`（+24 B）。
7. **G7 · [不建议存] 压缩前原文 / 黑板历史版本 / 交接链全量快照**：压缩前原文动辄数 MiB 且由后端 CLI 持有；黑板刻意用 D108 分层抗膨胀；交接链已有 `handoff` 事件流可重建。**建议**：**不存**，避免破坏 128 KiB / 4 MiB 体积纪律。

## 3. 体积估算（18 Bot × 200 轮活跃工作台）

- **`turns/*.jsonl`**：上限 `18 × 200 × 128 KiB ≈ 460 MiB`；常规均值 15–25 KiB/轮 ≈ **54–90 MiB**。
- **`groups/*.jsonl`**：5 群 × 上限 4 MiB = **≤20 MiB**（常规 2–8 MiB）。
- **其余 JSON（registry/tasks/boards/memory/cache）**：合计 **<2 MiB**。
- **真正失控项**：无 GC 的 `images/` + `files/`（长期可达 **数百 MiB**）。

## 4. 推荐进 2.1.6 的最小集（3 项，低风险、高收益）

1. **补齐 `GroupRoomLog.append()` 漏写的 4 字段**（G1：`toolCallCount`/`usage`/`compacted`/`freshSession`）+ 补 `outputTruncated`（G6），修重启后压缩标记与故障卡退化。
2. **`read_peer_turns` 暴露轻量 `tool_summary` + `changed_files`**（G2，零新增落盘，直接补齐 Bot 互看工具轨迹）。
3. **裁剪护栏**：`groups` 裁剪保留 `handoff-migrated` 水位线（G3）+ `turns`/`groups` 裁剪后顺带清理孤儿附件（G4）。（G5 工具块 token 脱敏可顺手并入或排 2.1.7。）
