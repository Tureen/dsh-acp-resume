# D116 复验 3(1.9.10 @ `65e96f7`)——只测不改

**被测与环境**
- `git archive 65e96f7` 后 `npm pack`,装在隔离 DSH 0.3.0-rc.1 web 版(端口 47916,`DSH_HOME`/`HOME` 都在 `/tmp/d116v3`)。装后核过包里含 `resolveTaskHandoffTarget`(宿主和界面两半都有)和 `no-pending-handoff`。
- 隔离：目录选择器是 0.3.0 的自适应行，没 pin;`--dump-config` 0 mismatch、无 native 后端行;页面全局 `{kind:'browse'}`;`SSH_CONNECTION` + 假 osascript,每次启动前后都没有 osascript 进程。
- 后端:kiro-cli 3.10.2(架构师 / 测试员),agy 1.5.20(评审员，独立 `--gemini-dir`)。两者前面都垫了透明转发，逐行记录发给后端的 JSON-RPC。
- 证据在 `d116-verify-3/`:截图 `shots/`、测量 `t1a.json` / `t1b.json`、抓包 `wire/`(桥接令牌已打码)、群日志与 `tasks.json` 在 `logs/`。只测了 web 版。

## 结论
**全部通过，阻断已解除，可以发。**另记两条低，都不挡发版。

## 逐条
| # | 结果 | 实测 | 证据 |
|---|---|---|---|
| 1a 升级前的受阻任务 | ✓ | 1.9.9 形态的旧群放了三项:T-1 受阻 5 分钟、`blockedOn: 架构师`;T-2 受阻 50 分钟、同样指向架构师;T-3 是 6 分钟前派给架构师的 todo。重启后，迁移写出 T-1 / T-3 两条 `pending`、T-2 一条 `expired(timeout-30m)`,并写入水位 `#6 watermarkSeq=2`。T-1、T-3 在待办区和看板都有按钮,T-2 没有。**点 T-1 后架构师真被唤醒**:轮数 0→1,prompt 总数 0→1。抓包 `wire/kiro-cli-21612.jsonl` 16:44:03 收到的 `session/prompt` 由 4 块组成:`dsh://bot/…/profile`、`dsh://group/grp-204f…/handoff/task-T-1`、`…/delta`、`text`。T-1 的负责人随之转给架构师 | `t1a.json`、`T1a-T1/T2` |
| 1b Bot 把自己的任务标受阻 | ✓ | 两种都测了:T-1 不设 blockedOn,T-2 的 `blockedOn` 设为自己。两项都 0 条记录;待办区显示「架构师 受阻 · 自查日志 · **等你处理：等待用户提供日志路径**」,没有按钮;琥珀计数 2,和待办区一致;看板 0 个按钮。另外，被交接方自己再标成「等用户」后，也正确显示为「等你处理」 | `t1b.json` b、`T1b-self-blocked-rows` |
| 1c 普通派给同伴的任务 | ✓ | 架构师 `create_task` 派 T-3 给测试员(不 @)→ 落 `pending#T-3`,待办区和看板都有「请 测试员 接手」。点了以后测试员轮数 0→1,收到的包里是 `handoff/task-T-3`,记录变为 `approved/completed` | `t1b.json` c |
| 1d 红线 | ✓ | 测试员一条只写「0」的回复，该回复 0 条记录;指定评审员批准 → `source-not-found`("no handoff proposal exists for reply #47…")。16:48:36–16:48:51 窗口内：评审员轮数 0→0,prompt 总数 16→16,群日志 47→47。抓包里 agy 在这个窗口收到 0 次 `session/prompt`(整轮测试里一次都没有) | `t1b.json` d、`wire/agy-*.jsonl` |
| 中 5 创建者可关单、可改派 | ✓ | 架构师把派给测试员的 T-4 标成 done → 成功(updatedBy 架构师)。把 T-5 改派给评审员 → 成功：旧记录 `superseded(task-reassigned)`,新落一条 `架构师→评审员 pending#T-5` | `t1b.json` m5 |
| 中 5 转交后锁定 | ✓ | T-6 经交接转给测试员(`handedOffAt` 已写)。架构师先 `list_tasks` 拿到最新版本再改 → 被拒，工具原文「T-6 已移交给 测试员，你不再是负责人，无法修改此任务。」;`tasks.json` 仍是 v3 | `t1b.json` m5 |
| 中 6 不同任务不互相顶掉 | ✓ | T-3 的任务记录 pending 时，架构师又发了一条无关提议「@测试员 请接手：统计 proj 文件数」→ T-3 记录仍是 pending,之后正常批准 | `t1b.json` m6 |
| 中 6 同一任务的重提议 | ✓(做法有差异) | 架构师先派 T-4,后又回复「@测试员 请接手：整理 docs 目录」。结果没有新增第二条记录：复用原 handoffId(`ho-a1f65b…`),补上 `sourceReplySeq 24`,始终只有 1 条 pending。效果等同于新的顶掉旧的，没有重复行 | `logs/grp-6df2…jsonl` seq 20/25 |
| 低 删除任务的文案 | ✓ | 用户删除关联任务后，记录为 `superseded(task-deleted)`,痕迹「任务已被 用户 删除」 | `t1b.json` low、`T4-task-deleted-trace` |
| 低 痕迹更新延迟 | ✓ | 删除后 **1.8s** 痕迹已变(上次约 8s) | 同上 |

## 剩余问题(都不挡发版)
- **L7 超过 30 分钟的旧受阻任务没有说明。**它仍在待办区、仍计入琥珀计数，没有按钮也没有任何说明。实测 T-2 那一行只显示「测试员 受阻 · … 等架构师确认命名规范」。用户看得出它在等架构师，但不知道为什么不能点。建议加一句「交接提议已过期，可直接 @架构师」。
- **L8 左列计数偶尔短暂比右栏多 1。**一次实测左列 6、右栏 5,过几秒后都是 5。读码推断是两个快照的刷新时机不同，不会多唤醒。

## 清理
- 隔离实例已停,`/tmp/d116v3` 已删(含隔离 gemini 目录);本次 4 个 kiro 会话及其索引已删;ego 任务空间已关。
- 本轮没有杀任何进程。用户桌面 DSH(:59941)、`~/.dsh`、`~/.gemini` 都没碰。
