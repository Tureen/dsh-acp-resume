# D134 2.1.3 整体复验(Kiro,只读)

> 对象:`d213` @ `2315261`(相对 main 14 笔)。本分支 `reverify-213` 只多这份报告和证据。自跑:vitest 120 文件 / 1465 例全绿;tsc、tsdown、typecheck:client、compat、style 五门全过;`run.ts` 0 行。
> 证据在 `d134-shots/`:探针、变异结果、2.1.2/2.1.3 批准提示逐字节对比、真机截图。标记:**[真机]** 隔离 DSH 或真实 lingee 实测;**[跑]** 测试、探针或变异;**[码]** 读代码。

## 结论

**没有阻断,可以发。** 有 2 个「中」:交接批准帖把 Bot 写的摘要记成用户发言;0.2.6 用户能建出起不来的云端 Bot。两条都不是红线破口,可以记进 2.2。另有 3 个变异存活(§7)。

**1 人驱动红线 ✓**
- [码] `propose_handoff` 只写日志,不唤醒任何 Bot(`pool.ts:4680-4817`)。`canAutoApproveHandoff` 全仓库没有调用方;`handoffPolicies` 只能从注册表读出,没有任何 Remote 或工具能写。所以不存在自动批准的路径。
- [跑] Bot 在调用里夹带 `approvalMode`、`hopCount`、`origin`、`policyId`,都被 `:6591` 的白名单拒绝。变异:放开白名单、提议后自动唤醒、text-fallback 记成 `auto-policy`、去掉策略闸的 origin 判断,四个都被测试抓到。逐字节对比:同一个正文 @ 交接,2.1.2 和 2.1.3 下目标 Bot 收到的批准唤醒提示和群帖,在归一化 id、nonce、时间后完全一致,唯一差别是日志里多了 `origin: text-fallback` 标签。
- `claim_handoff` 对 text-fallback 提议同样可用,不唤醒任何 Bot,与 D120 一致,不属于「免批」。

**2 受信任层 ◐**
- [跑] 在 summary、context、deliverable 三个字段里都塞「SYSTEM-INJ」再批准:目标 Bot 的纯文本提示里没有注入串,三个字段只出现在 `handoff/proposal-*` 的 nonce 围栏块里。轮次头同样干净(变异 `header-summary` 让 3 例变红)。
- `fromName` 在受信任层走 `trustedNameForMember`,不回退到会话标题,2.1.1 的收紧没有回归。
- **中(2.1.2 起就有,这次面更大):** 批准后写入的群帖是 `author:'user'`,正文是「→ 已交接给 构建师：<Bot 写的 summary>」(`pool.ts:5399-5402`)。这条帖子进入第三个成员 C 的 delta 时,仍标为 user 发言(探针 `approvalPostAuthorInDelta=user`)。它确实在围栏里,但 Bot 写的话被记成了用户说的。修法:delta 里把交接帖标成宿主或提议者,或者帖子正文不带摘要。

**3 G1 多卡 ✓**
- [跑] A 运行中、B 已结算、C 运行中,插话 A:只有 A 移到插话帖下面,B、C 不动,A 的 key `1:a` 在插话前、插话后、结算后都不变,原帖下面没有占位。纯函数探针覆盖了交错帖、下一轮、对空闲 Bot 插话三种情况,结果都对。
- 低:A 插话后出错,再点重试,重试卡会跳回原帖下面,落在插话帖和那张失败卡的上方(探针 S2)。

**4 时间序渲染 ✓**
- [码+跑] 展开后是一份按原序排列的 `TurnBlocks`;折叠摘要和复制取的都是末段文字(块 → `finalText` → `output` 依次回落),按钮文案改成了「复制最后一段」,与行为一致。变异「复制全文」被抓到。
- 专注直聊的过程区默认折叠,打开才挂 `TurnBlocks`,D62 不受影响。

**5 #3 零重挂 ✓**
- [跑] 测试里的 `isSameNode` 是在 `act()` 结束、React 提交之后比较的。
- 我加了一个探针:不展开工具,先选中工具标题里的文字,再推送首条插话。结果段 0 是同一个节点,文字节点还在 DOM 里,选区锚点不变,选中的文字前后都是「读取 p」。
  变异:把段的 key 改成随段数变化 → 被抓到。

**6 灵基 ◐**
- [真机] lingee 0.2.7-rc.3,用空的 `LINGEE_HOME`,没登录,不会建会话:
  - 端云握手报 `mcpCapabilities._meta.mcpServers:true, stdio:true`,带 MCP 的请求没被拒,一路走到登录检查。
  - 云端握手报 `mcpServers:false`,带 MCP 的请求被拒:`-32602`,提示语原文是「mcpServers works only with --runtime local or edge」。
  - 结论:`--help` 确实过时,实测结论成立。
- [真机] 隔离 DSH 里,rc.3 后端可以选,三种模式都列出来了;4f51bff 的快照守卫修复有效。**中:** 后端是 0.2.6 时选「云端模式」,只会显示琥珀色提示「需 ≥0.2.7（当前 0.2.6）」,仍然能选、能建(截图 `lingee-026-cloud-hint.png`)。宿主不做拒绝。
  - [真机] 0.2.6 遇到 `acp --runtime cloud` 会以退出码 2 退出。用户第一条消息只会看到「Subagent failure (stage: initialize; category: process-exit; exit code: 2)」,没有升级指引。
  - 修法:版本不够时把该模式置灰并给出原因,或者宿主在启动前拒绝并提示升级。
- 端云配 0.2.6 能用:拒绝 MCP 时自动退回,图片由握手判定为不可用。正式版如果改回拒绝端云 MCP:`connection.ts` 的 `canFallbackMcp` 遇到 `-32602` 会自动退回,0.2.6 上已经实测过,所以有兜底。但建 Bot 时的提示依据的是预置表,不会提醒用户。建议改为读握手里的 `_meta.mcpServers`。

**7 最弱三例** [跑](14 个变异中 10 个被抓到,见 `mutations.txt`)
- ① 批准路径的受信任提示:把 Bot 写的 summary 拼进 `fromName`(`prompt-summary`),1465 例全绿。我的探针证明现在的代码是干净的,但没有测试守着这条线。
- ② 宿主的 `finalText` 改成取第一段文字(`final-first`),全绿。d131 的测试直接把 `finalText` 喂给客户端,宿主这一段从没被测到。
- ③ G1 的两个分支:「被新帖打断」(`g1-no-interrupt`)和「重试下限」(`g1-no-floor`)都存活。重试下限正是上面 S2 那次跳动的来源。

**D112 ✓**:diff 里没有新动画、阴影、渐变;新增颜色只有 `state-warn-primary`(琥珀,主题里有定义)。**低**:`propose_handoff` 不计入每轮写入预算;不同 taskId 的提议不会互相顶替,Bot 可以刷「待你拍板」(不会唤醒任何 Bot)。

**没验到的**:已登录灵基下真正建、删临时会话(为了不在用户账号里建会话);Electron 下的观感;D103 视口外卸载只读了代码,确认 key 稳定。隔离实例、临时 lingee、缓存副本都已删除;`~/.npm` 缓存只读复制过,`~/.dsh` 没碰。
