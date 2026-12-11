# 2026-12-11 会话中断与「服务重启」根因分析报告

## 1. 一句话根因（TL;DR）

**不是崩溃，不是 OOM，也不是本地 `harness` / `kwork-server` 重启。**

真正的根因是 **`agy acp` 异步后台任务续跑机制** 与 **`dsh-acp-resume` 默认 10 分钟空闲进程回收定时器（`idleTimeoutMs = 600_000`）** 之间的协议错配：

1. Agent 启动后台命令并输出一句过渡提示等待系统唤醒时，`agy acp` **提前把当前 `session/prompt` RPC 响应标记为 `completed` 返回**；
2. `dsh-acp-resume` 收到 `session/prompt` 结束后，立刻将 `chat.busy` 置为 `false`、清空 `chat.timeline`，并启动 **600 秒（10 分钟）空闲回收定时器**（[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L1324-L1342)、[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L3539-L3548)）；
3. 接下来 10 分钟内，`agy acp` 通过后台任务完成唤醒**一直在后台自主执行**，但 `dsh-acp-resume` 因 `chat.timeline === undefined` **静默丢弃了所有后续推送事件且不重置空闲定时器**（[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L133-L148)），导致前端画面停住；
4. 整整 **600.0 秒** 倒计时到期后，`dsh-acp-resume` 主动调用 `this.close(chatId)` 杀掉正在干活的 `agy acp` 进程，直接掐断正在跑的测试和正在流式输出的最终总结；
5. 用户下次发消息时，`dsh-acp-resume` 拉起新的 `agy acp` 进程并调用 `session/load`，`agy` 检测到进程重建便注入 `[Notice] All your subagents and background tasks have been stopped due to server restart.`。

---

## 2. 毫秒级铁证：全部 5 个已退出 `acp-server` 进程对照表

对比 `dsh-acp-resume` 的 turn 结算日志（[chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl](file:///Users/zhangyuanping/.dsh/storages/acp-resume/turns/chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl)）与 `agy acp` 的全部服务端日志（`/Users/zhangyuanping/.gemini/antigravity-cli/log/acp-server-20261211_*.log`），**当天 5 次进程退出无一例外全部精确发生在 `session/prompt` 结算后的第 600 秒（10 分 00 秒）**：

| # | `acp-server` 进程与日志 | 触发倒计时的 Turn | `dsh` 记录 Turn 结算时间 (`end`) | `acp-server` 收到退出信号时间 | 精确间隔 | 退出时状态 |
|---|---|---|---|---|---|---|
| 1 | `pid 52745` (`acp-server-20261211_112704-52745.log`) | L3（「叫牛马干活了」） | `11:28:50.284` | `11:38:50.484` | **+600.200 s** | 真正空闲，正常退出 |
| 2 | `pid 24530` (`acp-server-20261211_134254-24530.log`) | L4（「点数消耗方案」） | `13:45:41.225` | `13:55:41.239` | **+600.014 s** | 真正空闲，正常退出 |
| 3 | `pid 90897` (`acp-server-20261211_153851-90897.log`) | L5（「feature_sit有吗」） | `15:39:25.333` | `15:49:25.317` | **+599.984 s** | 真正空闲，正常退出 |
| **4** | **`pid 901` (`acp-server-20261211_155320-901.log`)** | **L6（「迁移 steer 到 feature_dev」）** | **`15:59:01.800`** | **`16:09:01.811`** | **+600.011 s** | **事故 #1：正在跑测（`step 328` / `task-316`），3s 超时强退** |
| **5** | **`pid 16249` (`acp-server-20261211_161351-16249.log`)** | **L7（「还在跑吗」）** | **`16:15:15.351`** | **`16:25:15.341`** | **+599.990 s** | **事故 #2：正在 SSE 输出总结（`step 391`），3s 超时强退、文本拦腰截断** |

> 同时排查了 `/Library/Logs/DiagnosticReports/` 与 `~/Library/Logs/DiagnosticReports/`，上述时间段**没有任何系统级崩溃或 OOM 报告**。

---

## 3. 两次事故的完整链路与原始日志

### 3.1 事故 #1：`15:53` ~ `16:09`（`pid 901` 在跑测试途中被整点强杀）

#### 时间线还原
1. **`15:53:23.366`**：用户发起 L6（「基于feature_dev拉一个分支出来，然后将steer的内容全部迁过来」）。
2. **`15:58:56`**：Agent 后台拉起全量编译命令 `task-195`，输出一句 47 字过渡提示（`正在对合入的首批 Steer 核心改动（a6f9680f48）做全量编译校验，稍候出结果。`）并结束当前模型 turn 等待后台任务完成唤醒。
3. **`15:59:01.800`**：`agy acp` 直接把 L6 的 `session/prompt` 结算为 `completed`，`dsh-acp-resume` 将其写入 turn 日志（[chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl](file:///Users/zhangyuanping/.dsh/storages/acp-resume/turns/chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl#L6)）并启动 600 秒空闲定时器：
   - `start=2026-12-11 15:53:23.366`, `end=2026-12-11 15:59:01.800`, `stop=completed`, `outLen=47`
4. **`15:59:01` ~ `16:08:57`**：`agy acp` 通过后台任务唤醒继续自主执行了 130+ 步（`step 197` ~ `step 328`），包括修复合并冲突、提交 4 个 commit、后台运行全量 `go test`（`task-316`）。但由于 `dsh` 已认为本轮结束，前端看不到任何进展。
5. **`16:09:01.811`（`15:59:01.800 + 600.011s`）**：`dsh-acp-resume` 空闲定时器触发 `close()`，关闭进程通道。此时 `pid 901` 刚在 4 秒前执行完 `step 328`，且后台测试 `task-316` 仍在跑，3 秒优雅退出超时后强制退出。

#### 原始服务端日志（`acp-server-20261211_155320-901.log` 第 294–302 行）
```text
L294: I1211 16:08:56.770773   10287 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0xad90b067a5ff6926 ResponseID: k68ba4fOAtSisNYPhoDaoAg
L295: I1211 16:08:57.397327   10342 server.go:2821] Tool confirmation for conversation 52703dc3-b85d-468f-bb22-fe316b888dec step 328 (type=*gemini_coder_go_proto.Step_Generic approved=true)
L296: I1211 16:08:57.850771   10288 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels Trace: 0x4b5ee6f604adb141
L297: I1211 16:08:58.490983   10289 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist Trace: 0xaf15f389c2ca783b
L298: I1211 16:09:01.811139     270 server.go:1346] Stream goroutine exited for 52703dc3-b85d-468f-bb22-fe316b888dec, sending completion signal
L299: I1211 16:09:01.827586   10461 server.go:4570] Language server shutting down
L300: I1211 16:09:01.828211   10461 server.go:4609] Waiting for migrations to complete to prevent partial migration state...
L301: E1211 16:09:01.839942   10453 telemetry.go:142] error recording trajectory segment analytics: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:recordTrajectoryAnalytics": context canceled
L302: E1211 16:09:04.811107   10366 serve.go:83] Shutdown timed out after 3s, forcing exit.
```

---

### 3.2 事故 #2：`16:13` ~ `16:28`（`pid 16249` 在流式输出最终总结途中被整点强杀）

#### 时间线还原
1. **`16:13:51` ~ `16:13:54`**：用户发 L7（「还在跑吗」）。因为旧进程 `pid 901` 已被杀，`dsh-acp-resume` 拉起新进程 `pid 16249` 并调用 `session/load`，触发第一条 `[Notice] All your subagents and background tasks have been stopped due to server restart.`。
2. **`16:15:09`**：Agent 修复完 2 个单测问题并后台拉起定向测试 `task-345`，发了一句过渡提示并等待后台唤醒。
3. **`16:15:15.351`**：`agy acp` 再次把 L7 的 `session/prompt` 结算为 `completed`（[chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl](file:///Users/zhangyuanping/.dsh/storages/acp-resume/turns/chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl#L7)），`dsh-acp-resume` 再次启动 600 秒倒计时：
   - `start=2026-12-11 16:13:54.098`, `end=2026-12-11 16:15:15.351`, `stop=completed`, `outLen=675`
4. **`16:15:18` ~ `16:25:11`**：`agy acp` 在后台全部完成了剩余迁移、提交第 5 个 commit `ef9e45048e`（`16:24:46`）、更新看板（`16:25:07`），并于 **`16:25:11.898`** 发起最后一次 `streamGenerateContent?alt=sse` 向用户流式生成完整总结（`step 391`）。
5. **`16:25:15.341`（`16:15:15.351 + 599.990s`）**：在最终总结流式输出仅仅 **3.4 秒后**，`dsh-acp-resume` 600 秒定时器整点触发，直接杀掉 `pid 16249`！最终总结被拦腰截断在 ``4. **`b7ea``。

#### 原始服务端日志（`acp-server-20261211_161351-16249.log` 第 151–158 行）
```text
L151: I1211 16:25:07.065497    4662 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0xb1b2660772a0deb9 ResponseID: WbMba9GyMoqqjdoP2KugsQg
L152: I1211 16:25:07.642524    4672 server.go:2821] Tool confirmation for conversation 52703dc3-b85d-468f-bb22-fe316b888dec step 390 (type=*gemini_coder_go_proto.Step_Generic approved=true)
L153: I1211 16:25:11.898000    4728 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0x621bf5030b9a38ed ResponseID: ZbMba7u7Eqq60PEPpeqLwQU
L154: I1211 16:25:15.341958     284 server.go:1346] Stream goroutine exited for 52703dc3-b85d-468f-bb22-fe316b888dec, sending completion signal
L155: I1211 16:25:15.428699    4792 server.go:4570] Language server shutting down
L156: I1211 16:25:15.429089    4792 server.go:4609] Waiting for migrations to complete to prevent partial migration state...
L157: E1211 16:25:15.433422    4811 telemetry.go:142] error recording trajectory segment analytics: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:recordTrajectoryAnalytics": context canceled
L158: E1211 16:25:18.342734    4798 serve.go:83] Shutdown timed out after 3s, forcing exit.
```

#### 附带现象：为什么 `16:28:41` 发「这么慢」时瞬间吐出半截 `4. **b7ea`？
在 `acp-server-20261211_162838-25676.log`（第 88–100 行）和 [chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl](file:///Users/zhangyuanping/.dsh/storages/acp-resume/turns/chat-47d9ce8d-add0-4977-83ff-0d941656a81c.jsonl#L8) 中可以看到：
- `16:28:38.867`：拉起新进程 `pid 25676` 并执行 `session/load`；
- `16:28:41.566`：`dsh` 发送 L8（「这么慢」）；
- `16:28:41.699`（仅 **133ms** 后）：`Stream goroutine exited`，L8 直接带着之前 `session/load` 回放出的残缺总结（末尾停在 ``4. **`b7ea``）提前结算；
- 直到 `16:28:53.417` 模型才真正对「这么慢」发起推理，但前端 turn 已经关闭，因此用户只看到一条截断到一半的回复，看起来像“卡死了”。

```text
L93: I1211 16:28:41.567129     287 server.go:213] ACP Request received: session/prompt
L94: I1211 16:28:41.570279     287 server.go:1858] Sending user message to conversation 52703dc3-b85d-468f-bb22-fe316b888dec (items=1, media=0)
L99: I1211 16:28:41.723766     280 server.go:1346] Stream goroutine exited for 52703dc3-b85d-468f-bb22-fe316b888dec, sending completion signal
L100: I1211 16:28:53.417624    706 http_helpers.go:771] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0x6254e2e62a702032 ResponseID: PLQba6ilDvHWjdoP0t6d-As
```

---

## 4. 源码级机制定位（`dsh-acp-resume`）

1. **默认 10 分钟空闲超时配置**：[index.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/index.js#L61)
   ```js
   idleTimeoutMs: z.number().max(MAX_TIMER_DELAY_MS).default(600_000).volatile(),
   ```
2. **每轮 `send()` 结束后立刻释放 timeline 并启动倒计时**：[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L1324-L1342)
   ```js
   chat.busy = false;
   chat.busyPromise = undefined;
   chat.jobText = undefined;
   if (chat.timeline === timeline)
       chat.timeline = undefined;
   chat.buffer?.settle();
   chat.buffer = undefined;
   ...
   if (!this.disposed)
       this.armIdle(chat);
   ```
3. **非 `busy` 期间收到的所有推送事件被直接丢弃，且不会重置 `idleTimer`**：[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L133-L148)
   ```js
   function receiveText(text) {
       try { this.jobText?.(text); } catch {}
   }
   function receiveEvent(event) {
       const timeline = this.timeline;
       if (timeline === undefined || !timeline.apply(event))
           return;
       ...
   }
   ```
4. **定时器到期后直接释放并销毁 `agy acp` 子进程**：[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L3539-L3548)、[pool.js](file:///Users/zhangyuanping/.dsh/profiles/desktop/node_modules/dsh-acp-resume/lib/pool.js#L3394-L3415)
   ```js
   armIdle(chat) {
       if (chat.busy || chat.closing !== undefined || this.live.get(chat.chatId) !== chat)
           return;
       this.clearIdleTimer(chat);
       chat.idleTimer = setTimeout(() => {
           this.close(chat.chatId).catch((error) => { this.report(error); });
       }, this.opts.idleTimeoutMs);
       chat.idleTimer.unref();
   }
   ```

---

## 5. 规避与根治建议

### 立即可用的规避措施（配置层）
1. **调大 `dsh-acp-resume` 的 `idleTimeoutMs`**：在 DeepSeek Harness（ACP Workbench）的插件配置中，将 `idleTimeoutMs` 从默认 `600000`（10 分钟）调大到 `3600000`（60 分钟）或更大，避免长任务执行中被半路回收。
2. **Agent 侧减少不必要的早退让权**：当命令耗时较短或不需要并行时，尽量在单轮内等待结果而不是输出过渡文本提前结束 turn（避免触发 `agy acp` 过早返回 `session/prompt`）。

### 彻底修复建议（代码层）
1. **`agy acp` 侧（最治本）**：当会话仍有未完成的后台命令（background tasks）或子 Agent（subagents）等待响应式唤醒时，不应在中间过渡回复就将 ACP `session/prompt` RPC 响应标记为 `completed`，而应保持该 RPC 处于活跃流式状态，直到后台任务全部收敛并产出最终答复。
2. **`dsh-acp-resume` 侧（防御性加固）**：在收到子进程发来的任意 `session/update` 通知时，即使 `chat.busy === false`，也应调用 `this.armIdle(chat)` 顺延空闲计时器，避免误杀仍在后台活跃工作的 Agent 进程。
