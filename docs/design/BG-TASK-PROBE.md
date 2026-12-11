# Bot 后台任务生命周期实测（2026-12-11）

**结论：用户说的「完全无感」存在，三端都有，只是原因各不相同。** 没有一端能把「后台任务完成了」送到我们的界面上：

- **kiro、codex：** 不会自己醒来。
- **agy：** 会自己醒来、发消息，但我们在轮次外把这些消息丢掉了。
- **真实案例：** 截图里的「构建师」是 **agy**，不是 kiro。最后那句「3 分钟后自动复查」没有调用任何定时工具，只是一句将来时。而且我们在它说完后 3 毫秒就关掉了它的进程。

## 对照表（真实会话池 main `2c95ef6` + DSH 真实进程启动方式；空闲释放调成 150 秒）

| 项目 | kiro-cli 3.10.2 | agy 1.5.20 | codex 0.170 |
| --- | --- | --- | --- |
| Bot 实际用的后台方式 | `nohup sh -c '…' > log 2>&1 &`。macOS 上它的 shell 工具没有 `run_in_background`，工具说明直接教 `nohup … &`；明确要求它用这个参数时，它回答「没有这个参数」 | 内置 `run_command` 设 `WaitMsBeforeAsync=500`，转成托管后台任务 task-N | unified exec：一个 bash 里写 `( … ) &`，再接 `sleep 90; 检查 > 文件`；轮次结束时这条 exec 仍处于 `in_progress` |
| 「90 秒后复查」到底是什么 | 又起了一个后台 shell，90 秒后把检查结果写进文件；并主动说明「我没有定时唤醒的能力」 | 内置 `schedule(DurationSeconds=90)`，是真的定时器，到点确实复查了 | 同一个 bash 里 `sleep 90` 后写文件，说「无需唤醒对话」；文件写了，但没人回来告诉用户 |
| ACP 轮次什么时候结束 | 立即结束（15 秒） | 只要有未完成的普通后台任务或定时器，`session/prompt` 就不返回：自然写法撑了 344 秒；要求它「立即结束本轮」仍撑了 256 秒，一直等到任务跑完。只有设 `IsDaemon=true` 时 19 秒就返回 | 立即结束（49 秒） |
| 轮次结束后、释放前，子进程 | 活着。一启动就 ppid=1，独立进程组 | 活着（daemon 任务）。是 agy 的子进程，独立进程组 | 活着。是 codex 的子进程，独立进程组 |
| 释放后，子进程 | **活着**。释放 2.5 分钟后照常写完结果文件 | **活着**。agy 收到 EOF 后正常退出，没杀它；200 秒的任务在释放后照常写完 | **死了**。codex 正常退出时连后台终端一起结束；结果文件始终没出现 |
| 轮次结束后主动发来的消息 | 0 帧（两次实验） | **9 帧**：daemon 任务 A 完成后 agy 自己醒来，发了 `tool_call_update completed`、思考、正文「已收到系统自动唤醒通知：任务①…已执行完成」、`usage_update`。**我们全部丢弃** | 0 帧。90 秒那段检查跑完时也没有任何通知 |
| 自带的后台/唤醒能力 | 内部有 `job-end-wake` / `agent-initiated-prompt`，给子代理、工作流、`send_message` 用；shell 后台命令不接入。ACP 下没观察到触发 | 有，而且是设计主线：后台任务 + 完成通知 + `schedule`（定时器、cron）+ `manage_task`。工具说明原话是「end your turn to wait for notifications」 | 只有实验性的 `thread/backgroundTerminals/list\|terminate\|clean`，需要客户端主动去查或去杀；没有完成通知，也不会唤醒 |
| 结果存在哪 | 只在命令自己重定向的文件里，kiro 不替你保管 | 任务日志在 `brain/<id>/.system_generated/tasks/task-N.log`；agy 重启后 `manage_task list` 显示「No background tasks」，托管记录随进程一起丢了 | 后台终端的输出在 codex 进程内存里；重启后 `write_stdin` 报 `Unknown process id`，只剩命令自己写的文件 |
| 下一轮（`session/load` 后）能否想起 | 能。记得 PID 和文件，一问就 `ps` 加读文件，答得准确，并说「没收到通知，是你问了我才查的」 | 能。用 `manage_task` 加读文件，答得准确 | 记得，但只能说「进程不见了，不知道何时、因何退出」 |

## 用户截图那一轮的经过（只读，取自用户真实存储和 agy 日志）

- **第 10 轮（15:51:58–16:11:20）：**
  - 发布命令（891 秒）以 agy 后台任务的方式跑在轮次**里面**，轮次一直被撑着，这期间界面上显示「运行中」。
  - 第一次「90 秒后自动复查」是真的调用了 `schedule`，90 秒后轮次里接着复查了。
  - 最后一句「3 分钟后自动复查」之后**没有任何工具调用**，轮次就此结束。
- **我们立即关掉了它的进程：** agy 日志在 16:11:20.822（轮次结束 3 毫秒后）记录「Language server shutting down」。原因是 15:54 有新成员「问题分析师」入群。成员变动时，正在运行的成员会被标记，等轮次结算后立即关闭重连（`scheduleMcpRefresh` → `dirtyMcpChats`）。就算它真的设了定时器，也会随进程一起消失。
- **没有这次成员变动时，** 默认是空闲 10 分钟释放（`idleTimeoutMs` 600000）。它的 agy 会话库最后写入时间就是 16:11:20，之后什么都没发生。

## 复核 lead 的三点

1. **「轮次外不读」：基本对，说得更准确是「读了但丢掉」。** 连接其实一直在读，但 `connection.ts` 里的 `acceptingUpdates` 开关会丢掉轮次外的 `session/update`，只保留 `config_option_update` 和 `session_info_update`。agy 实际发了 9 帧，全被丢掉了。
2. **「SDK 没有回调原语」：对 ACP v1 / SDK 1.4.0 成立。** 但 `session/update` 本身是通知，v1 协议没规定只能在 prompt 期间发，agy 就是这么用的。
   - ACP v2 草案（[prompt lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle)、[background-work RFD](https://agentclientprotocol.com/rfds/v2/background-work)）明确允许 agent 随时发更新：用 `state_update` 带上后台任务列表，并提供 `terminal/cancel`、`tool_call/cancel`。
   - SDK 1.4.0 还没有这些。
3. **「释放时后台命令大概率一起死」：不对。**
   - DSH 在 macOS 上只向 agent 自己所在的进程组发 SIGTERM；而三家实际上都在 6 秒 EOF 宽限内自行退出了，根本没走到 SIGTERM。
   - 后台命令都在各自独立的进程组里，死活由 agent 自己决定：kiro 的会活下来，agy 的 daemon 任务会活下来，codex 的会被结束。
   - 活下来的进程是「脱管」状态：没人记得它、没人看它的结果、也没有停止入口。

## 我们能做的方向（只列方向和代价，不定方案）

| 方向 | 解决什么 | 代价 / 风险 |
| --- | --- | --- |
| A. 规则写明：没在本轮真正挂上定时器并等它触发，就不许说「我会 N 分钟后自动复查」；起长任务时，结论首段写「需要你 N 分钟后再问我」 | 不再有虚假承诺，用户知道要回来问 | 几乎没有成本；只改 Bot 话术，结果仍回不到界面；靠模型遵守（kiro 本来就照实说，agy 那句属于违规） |
| B. 接住 agy 的轮次外消息：不再丢弃，记成一条「Bot 自发回复」写进房间和轮次日志 | agy 自己醒来说的话用户能看到 | 中等；只对 agy 有效；要重新处理和 D6「单飞」的并发（用户正好也在发消息）、计费、注入边界；而且只有在释放前到达的消息才接得住，10 分钟空闲释放和成员变动立即关闭都会截断 |
| C. 宿主代管唤醒：Bot 通过结构化方式（例如一个 `schedule_followup(minutes, note)` 工具）登记复查，到点由宿主替用户发一句「请复查后台任务」 | 三端都能用，因为走 `session/load` | 中到高；这是无人值守的轮次，会消耗额度，需要次数上限和可见提示；和 D104「Bot 不自主唤醒」红线相邻（是宿主唤醒，不是 Bot 唤醒 Bot），需要用户拍板 |
| D. 有后台工作时推迟释放：agy 还有托管任务、或成员变动时，不立刻关闭 | 防止我们亲手杀掉进程（codex 的后台终端、agy 的托管记录、截图里那次立即关闭） | 小到中；解决不了「没人回来看」；进程常驻占资源 |
| E. 可见性：释放时发现遗留的子进程，或 Bot 刚声称起了后台任务，就在会话卡上标「后台可能仍有任务」，并给一个停止入口 | 脱管进程可以被看见、被停掉 | 中等；macOS 上只能靠进程树快照来判断（DSH 自己也注明 macOS 没有可靠的进程归属） |

**方法与清理：**
- 3 端 × 共 6 个场景，每个场景跑 1 次：kiro 自然写法 / 指定 `run_in_background`；agy 自然写法 / 要求立即结束 / `IsDaemon=true`；codex 自然写法。
- 线路上的帧由一个透明 stdio 中继逐帧记录。它和 agent 在同一进程组，所以不改变信号语义。
- 子进程环境带 `SSH_CONNECTION` 和假 osascript（拦截记录为 0 次）；没有挂任何群组 MCP，也没碰 `dsh_group_context` 缓存。
- 每次跑 agy 前都查过 `ps`，在跑的只有用户桌面 DSH 的 agy。
- 我产生的 kiro 会话 2 个、agy 会话 3 个（含日志 6 个）、codex 线程 1 个（用它自己的 `thread/delete` 删除）、`/tmp/bgp` 都已删除。
- 用户存储全程只读。代码和证据在 `bg-task-probe/`。
