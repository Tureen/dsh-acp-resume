# 2026-12-11「server restart」事故分析：修复建议复核 + 真机对照

## 结论
1. **是我们的 bug，已定。** 用户的毫秒级对照(5 次退出都在轮次结算后 +600.0 s)成立。我在真机上复现出同样的现象：空闲时长设 90 s，agy 在 **结算后 +90.006 s** 被我们关掉，当时它正在轮次外流式输出，文字截在一句话中间。agy 自己的日志与用户日志一致(`Stream goroutine exited … sending completion signal` → `Language server shutting down`)。下一条消息里 agy 注入的 `[Notice] … stopped due to server restart` 与用户看到的那条逐字相同。
2. **修复 a(轮次外有更新就顺延空闲计时)方向对，实测有效，但要加三个限定**:只认"干活类"更新、设总时长上限、把同一条判断用到"成员变动时立即关闭"那两条路径上。它解决的是"杀掉正在干活的进程"，解决不了"界面看不到轮次外输出"，也挡不住超过空闲时长、期间一条更新都没有的等待。
3. **b(让 agy 别提前结算)**:没找到 agy 的开关，只能等 agy 改。我们能做两件小事:提高版本下限，加一条 Bot 规则。**c(回放内容被当成回复)在 agy 1.5.20 上没复现**,很可能是旧版 agy 的问题，提高版本下限是最便宜的防法。

## 1. 归因补证(已定，只补两条独立证据)
- **通知文字是谁的**:agy 1.5.20 二进制里有模板 `[Notice] All your subagents and background tasks have been stopped due to %s.`,同处还有启动日志 `Resuming %d conversation(s) interrupted by server restart`。我们 `src/`、`lib/` 里命中 0 次。在 agy 看来，这里的"server"就是 `agy acp` 进程本身(日志 `Starting language server process with pid <同一个 pid>`)。进程被换掉、会话经 `session/load` 重新载入后，agy 在下一条用户消息里补发这条通知。
- **用户报告里需要更正一处**:轮次外的帧丢在 `connection.ts:907`(v1.9.3,`if (!acceptingUpdates) return`),根本到不了 pool 的 `receiveEvent`。**修复的挂钩点要放在 connection 层**,只改 `receiveEvent` 没有用。另外，"3s 超时强退"是 agy 自己 `serve.go:83` 的退出超时：我们关 stdin 后它 3 秒内没退完就自行强退，我们的 SIGTERM(要再等 6 s)根本没走到。我复现时 agy 0.7–1.0 s 就以 code 0 退出了。

## 2. 真机对照(同一场景，只差修复 a)
场景:agy 起一个 `IsDaemon=true` 的 40 s 任务后马上让出本轮(agy 1.5.20 上只有 daemon 任务会这样提前结算)。任务完成后 agy 在轮次外醒来，先在前台跑 25 s 计时循环，再输出一份 400 行清单。`idleTimeoutMs = 90_000`。

| | 修复前(v1.9.3 原样) | 修复后(v1.9.3 + a,仅 /tmp 副本) |
|---|---|---|
| P1 结算 | 13.6 s,输出「已启动…」 | 11.6 s,同左 |
| agy 轮次外醒来 | 结算后 35.5 s(daemon 完成) | 35.4 s |
| 轮次外帧 | 73 帧(含 2038 字正文),**全部丢弃** | 282 帧(8909 字)，仍全部丢弃，但每帧都顺延计时(282 次) |
| 进程何时被关 | **结算 +90.006 s**,此时正在流式输出(最后一帧比 EOF 早 54 ms) | 最后一帧 +90.005 s(结算 +236.1 s),工作已全部做完 |
| 结果 | 清单截在「第96行：木质的桌面透着自然」 | 400 行 +「全部完成」写完;agy 记录里 step 9 长 8886 字，状态 DONE |
| 下一条消息 | 新进程,`[Notice] … server restart` | 同样有这条通知(之后的正常空闲释放),但模型答「清单已写满第 400 行」 |
| 我们的轮次日志 / 界面 | 只有 P1、P2 两轮，轮次外的工作一个字都没留下 | **同左**:修复 a 只保住进程，不负责让内容显示出来 |

证据:`restart-incident-probe/{before,after}/`(tap 逐帧、agy 日志、agy 自己的 transcript、我们的 turns),补丁见 `fixA.diff`。

## 3. 修复 a 复核
**改法(给主设计师)**:connection 在 `!acceptingUpdates` 分支里，对本会话的干活类更新调用一个回调;pool 在 `track()` 里挂上这个回调，只要 `live.get(chatId) === chat && !busy && closing === undefined` 就 `armIdle(chat)`。干活类更新指 `agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan / usage_update`;`session_info_update / available_commands_update / config_option_update / current_mode_update / user_message_chunk` 不算。回调在连接建好后才挂上,1.5.20 的回放全部落在 `session/load` 应答之前(实测 3 段、2051 字),不会误触发。
- **① 死循环 / 一直不释放：会发生，要设上限。** 除了模型自己死循环，还有一个正常用法也会这样:agy 自带的定时任务 `schedule` 设成 IsDaemon cron 后，工具说明原话是 "keep firing after the current task is done",每次触发都会发更新。这种情况下没有上限，进程就永远不释放。建议从上次结算起算，顺延累计封顶(比如 2 小时或 4 倍空闲时长，数值由 lead 定)。封顶后照常释放，并告警一次。
- **② kiro / codex:不受影响。** lead 的探针里,kiro 轮次外只发过元数据类更新(`session_info_update`×3、`available_commands_update`×1、`config_option_update`×1),按上面的分类不会触发顺延。codex 走 `connection-codex.ts` 私有协议，轮次结束后只有状态通知，这次不需要改。
- **③ 和 D6(每会话同一时间只跑一轮)不冲突。** `armIdle` 遇到在途轮直接返回;顺延不碰 `busy`、`inFlight`,也不新开一轮。修复后的 P2 照常被接受。只有一个原来就存在、这次会更常见的情况：用户恰好在 agy 轮次外干活时发消息，它剩下的输出会混进新一轮(ACP 更新不带轮次编号)。以前这种进程多半已经被杀掉，现在活着，就更容易碰到。建议在 D6 修订里写明。
- **④ 内存：可以接受。** 本机 agy 每进程常驻内存 287–511 MB。多出来的存活时间等于"轮次外实际干活的时长 + 一个空闲周期",有上限兜住。1.9.4 的空闲时长已经是 30 分钟，相比之下增量很小。
- **⑤ 挡不住长时间没有更新的等待。** 两次实测里，结算到 daemon 任务完成之间都有约 35 s 一帧不发，前台命令执行期间也有 17 s 静默。如果 daemon 任务或前台命令比空闲时长还久(30 分钟以上的全量测试、构建),修复后照样会在它醒来之前被杀。补法是释放前查一下 agy 还有没有自己的子进程(它的任务进程是直接子进程)。这个改动是中等成本，放 1.9.5。
- **⑥ 绕开空闲计时器的两条关闭路径必须一起改。** 成员变动时：空闲成员会被立即关闭(v1.9.3 `pool.ts:3165`);在途成员会被标记，轮次一结算就关(`pool.ts:1858`)。lead 之前那个真实案例就是后一种：结算后 3 ms 就关了。修复 a 不覆盖这两条，需要同一条判断"最近有轮次外活动 → 等安静了再关"。DSH 退出或插件重载时的 `disposeAll` 没法避免。

## 4. b:能不能让 agy 别提前结算
- **agy 侧**:`agy acp --help` 里没有相关开关。1.5.15 的更新日志写明，普通后台任务现在会让 `session/prompt` 一直保持到工作结束，daemon 任务仍然**按设计**立即结束本轮。所以 daemon 这一条只能等 agy 改。
- **用户那台机器上的 agy 版本很可能低于 1.5.15(推断，待核)。** 用户看到的两个现象在 1.5.20 上都不会出现，而 1.5.15 正好修了这两处：一是普通编译任务让本轮提前结算(lead 探针:1.5.20 会把本轮撑 256–344 s);二是回放漏进下一轮(见第 5 节)。要核实需要两样东西：用户 `acp-server-20261211_155320-901.log` 里 `Language server version:` 那一行;`task-195` 的 `run_command` 参数里有没有 `IsDaemon`。
- **我们能做的**:① `backend-compatibility.ts` 里 agy 下限从 1.5.4 提到 1.5.15(按 D31 只设下限),旧版标"未验证";② 在 Bot 规则里写一句"测试、编译这类会结束的命令不要设 IsDaemon,IsDaemon 只给常驻服务",这和 agy 自己工具说明的口径一致，要靠模型遵守。agy 在 initialize 应答里声明了 `_meta.antigravity.systemPrompt.append`,也许能用来传这条规则，但没验证过。

## 5. c:回放内容被当成本轮回复
- **1.5.20 上没复现。** 修复前那次，被截断的清单(2014 字，结尾「第96行：木质的桌面透着自然」)是在 `session/load` 应答**之前**回放过来的。这时我们的连接本来就不收更新，所以被丢掉了。P2 跑了 30 s,轮次日志里记的是真实回答。用户日志里那种"133 ms 就结算、内容是残缺总结"的情况，对应 1.5.15 修掉的问题:"load 没回放完就先应答"。
- **防法，从便宜到贵**:① 同第 4 节，提高版本下限;② 重连后先等更新安静 300 ms(最多 3 s)再发 prompt,代价是重连慢一点;③ 识别"回放回声":连接记下 load 期间回放的最后一段正文;如果某轮不到 1 s 就结算、没有工具调用、输出等于那段正文的结尾，就不写进群日志，改提示"后端回放了中断前的残留内容，真实回复没送达，请再问一次"。这个提示必须给，因为真实回复会在轮次外到达，而我们现在会把它丢掉。旧版 agy 在用户里确实存在时，再做 ②③。

## 6. 1.9.4 建议
- **必进**:修复 a,带干活类过滤和总时长上限;成员变动的两条关闭路径加同一条判断。d194 现在的 `armIdle`(群组保活)和 connection 第 907 行都还没有这一层，需要按 d194 的代码重新实现，不能直接套 `fixA.diff`(那个补丁每帧都打告警日志，只适合探针用)。
- **建议进**:核实用户版本后把 agy 下限提到 1.5.15;Bot 规则加 IsDaemon 那一句;同时加上 lead 之前提的 A:没有真的挂上定时器，就不许说"N 分钟后自动复查"。
- **便宜可进**:用同一个回调在会话卡上标"后台仍在工作"(只放内存),让用户知道不是卡死。
- **放 1.9.5**:把轮次外输出接进房间和轮次日志(BG-TASK-PROBE 的 B);释放前检查子进程;c 的 ②③。

## 方法与清理
- 用的是真实会话池 v1.9.3(`git archive v1.9.3` 后在 /tmp 编译)加 DSH 真实的子进程启动方式(`dsh-subprocess-local`),中间垫一层透明 stdio 中继逐帧记录。agy 版本是 1.5.20,带 `--gemini-dir /tmp/…`,每个进程单独 `--log-file`。agy 日志确认 `ACP app data directory: /tmp/restart-incident/…`,**`~/.gemini` 和 `~/.dsh` 都没碰**。PATH 里放了假的 osascript 和 open,并设了 `SSH_CONNECTION`,没有任何拦截记录。两次运行是先后跑的，每次跑之前用 `ps` 看过，只有用户桌面 DSH 自己的 agy 在跑。
- 修复 a 只打在 /tmp 副本上,`src/` 没动。我产生的 3 个 agy 会话(可行性检查、修复前、修复后)随 `/tmp/restart-incident` 一起删了，没有残留进程。证据和脚本在 `restart-incident-probe/`。
