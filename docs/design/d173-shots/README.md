# D173 真机证据（隔离 DSH 0.3.0 + 本版 tgz，提交 d672d8c 打包）

后端都是仓库 mock ACP，套上不同的可执行文件名；插话超时用默认 5 秒。

| 截图 | 场景 | 结果 |
| --- | --- | --- |
| `1-unknown-hang-timeout-queued.png` | H（`my-agent`，`MOCK_STEER_HANG=1`，不回 `_session/steer`）运行中，发纯文字 | 发送调用 62 ms 返回、输入框立即清空；帖子先显示「正在插话给 H…」，约 5 秒后变「未送达 H，已转待发」，队列条出现 `H：待发`；`steer-states.json` 记 `queued / timeout` |
| `2-multi-target-per-target-state.png` | 一帖 `@K @N`：K 是 `kiro` 别名（能插话），N 回 `-32601` | 日志里只有 1 条帖子（`steerTargets` 2 个）；K 显示「补充」、插话帧 1 条（`steered`）；N 显示「未送达 N，已转待发」（`queued / unsupported`） |
| `3-queued-attachment-survives-gc.png` | 群日志预置 498 条；F（`kiro` 别名）运行中收到带 `att.md` 的消息→排队；把上传文件改到 12 分钟前，再发一帖使日志过 500 条触发裁剪 | 裁剪后日志 454 行，`att.md` 仍在；F 本轮结束后派发成功（帖 503 带附件、`dispatchedFromQueueId`），F 回复 `completed`，无熔断 |

放开所有运行中的轮次后：H、N 的那两份由原帖发出（`dispatched`），两条帖子各只有 1 条，H 的回复挂在帖 3、N 的回复挂在帖 4。
