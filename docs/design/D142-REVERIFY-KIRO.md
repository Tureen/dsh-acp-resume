# D142 2.1.5 复验(Kiro,只读)

> 对象:`d215` @ `b9ead5f`(相对 main 2.1.4 共 11 笔)。本分支 `reverify-215` 只多这份报告和 `d142-shots/`。自跑:vitest 134 文件 / 1509 例全绿;tsc、tsdown、typecheck:client、compat、style 五门全过;`run.ts` 0 行。
> 真机:隔离 DSH 0.3.0-rc.2 + 本版 tgz,后端用仓库 `tests/mock-acp-server.ts`(2 个群各 20 轮历史 + 1 个未入组 Bot;用一个文件挡住 prompt,造出 4 个运行中 Bot);D141 用真 lingee-cli 0.2.7 + 空 `LINGEE_HOME`(未登录,不进任何账号)。标记 **[真机] [跑] [码]** 同前。

## 结论

**没有阻断,可以发。** 有 4 个「中」,都不挡发版:① 真实的未登录报错被归成「会话建立失败」;② 交接被忽略或拒绝后,任务一直停在 blocked;③ 锚点列表里的运行时长会停住不走;④ 已缓存模型目录的后端退出登录后,要手动点「重新检测」才标未登录。

**D141 未登录探测 ◐**
- [真机] 真 lingee 0.2.7、空 `LINGEE_HOME`:`session/new` 返回 `-32000 No login available… data.code=login_required`。检测结果为 `needs-login`;下拉里该项灰显、带「未登录」标签和「点此重试」,悬浮提示「请 lingee-cli login（LINGEE_HOME=…）后点重新检测」(`picker-hover.png`)。
- [跑] 已登录首次检测:`session/new` 1 次、`session/delete` 1 次。TTL 内不重探(进程数不变);从没登录过的后端启动即标 `needs-login`。
- **中:** [跑] 模型目录已缓存后再退出登录:启动检测和下拉自动刷新都仍是 `ready`,只有手动「重新检测」(`refreshCatalog`)才变成 `needs-login`。
- lead 说「kiro 没声明 `session/delete`」,只对未登录状态成立。[真机] kiro 3.11.0 登录时声明 `{list,close,delete,fork}`,**未登录时 `sessionCapabilities={}`**,所以未登录的 kiro 走不到临时会话探测。隔离实例里未登录的 kiro 一直显示 `ready`,属预期。agy 1.5.20 也没有 delete。

**D138 交接时序 ✓(1 中)**
- [跑] `propose_handoff(taskId)` 后:doing 和 todo 任务都当场变 blocked,`version` 不变。同轮 `update_task(expectedVersion)` 无冲突(变异「blocked 时版本号 +1」被抓到)。done 任务状态不复活;已删除任务直接拒绝(`not found among active tasks`)。结算后待拍板只剩结构化卡,没有被文字 @ 重复。
- [码] 右栏:关联任务已 done 或已删时,「允许」先置灰并写原因;被拒后锁定置灰,任务或交接状态变了才解锁。
- **中:** [跑] 用户忽略、或目标 Bot `decline_handoff` 之后,任务仍停在 blocked,`blockedReason` 就是交接摘要。原来是 todo/doing 的状态没人恢复,也没有提示。
- 低:版本号不变的代价是,别的 Bot 拿提议前读到的版本号也能直接改掉 blocked([跑] C 改成 done 成功)。对 done 任务提议交接仍会被接受,产生一张已置灰的待拍板卡。

**D139 失败原因 ◐(1 中)**
- [跑] 脱敏有效:`/Users/alice/` 和 `/home/bob/` 变 `/~/`,`C:\Users\x\` 也处理;`Bearer`、`token=`、`api_key:`、`sk-…`、`x-api-key`、URL 里的 `access_token=` 都遮掉;`exit code: 2`、`-32602`、`-32000` 保留。
- **中:** 真实的登录拒绝分类错了。[跑] 用 lingee 0.2.7 和 kiro 3.11.0 的原样报文构造真实形状的 `AcpConnectionError`:本地模式归成 `session-open-failed`(「会话建立失败」),不是 `login-required`。原因:判断只看外层文字 `Subagent failure (stage: new-session; category: protocol)`,不含 `-32000`;`isAuthFailure(rawText)` 又传的是字符串,不起作用。
  - 云端模式会归成 `cloud-session-failed`,固定文案里有「lingee-cli login」,但 `detail` 和 `cloudSummary` 只剩外层那行,真正原因被丢了。原因:`diagnoseLingeeRuntimeFailure` 只取 `error.message`,没取 `cause`。测试用的是合成字符串 `ACP -32000 Not logged in`,所以没暴露。这比 2.1.4 的泛化文案仍是进步。
- 低:没接上的路径。approve 唤醒失败(`pool.ts:6202`)和插话后报错的回复(`pool.ts:2763`)仍写 `turn-failed`,没有 `errorDetails`。`postToGroupMember` 代码已接,但删掉它测试仍全绿(见最弱例)。冷启动的直聊发送现在要等到开轮或失败才返回(lingee 云端冷启动可能要十几秒)。
- 低:脱敏漏网。路径后面不跟 `/`(`'/Users/alice'`、`cwd /Users/alice is…`);JSON 写法 `"token":"…"`;环境变量写法 `LINGEE_TOKEN=…`、`OPENAI_API_KEY=…`(下划线挡住了 `\b`);`Authorization: Basic xxx` 的后半段。
- [码] `panel.ts` 的 `mapStartError` 和 `start-error.ts` 的 `classifyStartErrorDetails` 是两份相同的分类逻辑,以后容易改一份漏一份。

**D140 agentEngine 默认 ✓(低)**
- [跑] `lingee-biz` 别名块、node 包装、自定义 CLI:都不追加 `--agent-engine`。`kiro-work` 得到 v3;显式写 `v3` 时照用。探测参数与启动参数一致。
- 低:[跑] **顶层** `command` 指向 lingee、agy 或 opencode,且没写 agentEngine 时,仍然追加 `--agent-engine v3`(`index.ts:253` 默认值和 `:429` 的 `?? 'v3'` 没改)。好在探测也带同样参数,失败会在检测阶段就显示出来。文档也没跟上:README 的 192、201、308 行和随包 skill 文档(`configuration.md`、`backends.md`)仍写「命名后端默认 v3 / 非 Kiro 必设 none」。

**D137 运行中锚点 ✓(1 中)**
- [真机] 4 个 Bot 运行时,右下角药丸显示「运行中 4」。列表顺序:当前群(甲、丙)→ 测试群(丁)→ 直聊(己);切到测试群后丁排第一。键盘:↓↓↑ 依次高亮;Esc 关闭并把焦点还给药丸;点外部关闭;焦点在药丸上按 Enter 打开。
- [真机] **跨群跳到未挂载的卡**:当时只挂载了第 50~61 行,丁在第 41 行。跳转耗时 44ms,卡片中心离视口中心 14px。`↓` 回到最新按钮出现,和药丸上下错开,不重叠(`g2-located.png`)。
- [真机] 动效:`getAnimations()` 中流光只有 1 个宿主,实际是 4 个只改 transform 的 WAAPI 动画(1 头 3 尾),所以「恰 1」指 1 个控件。运行卡呼吸点 2 个,不超过 4。reduced-motion 下动画全部清零,恢复后接着跑。0 个运行时 DOM 和动画都是 0。
- **中:** 列表里的运行时长会停住。[真机] 20:11:51 实际时长:丁 4 分 21 秒、甲/丙约 2 分、己约 1 分 40 秒;列表显示 2 分 29 秒、16 秒、16 秒、0 秒。
  - 原因:`LiveElapsed` 从「列表快照最后一次变化的时间」开始计时(`fetchedAt`,内容不变的轮询不会更新它),而列表每次打开才挂载。切群后重新挂载的运行卡也会少算(丁显示 2 分 37 秒),这一点 2.1.4 就有。
- 低:后台轮询退到 30s 一次时,发帖后头部马上显示「1 运行中」(乐观计数),药丸要等列表刷新才出现,实测晚了 26s 以上。数字变化时另有 520ms 一次性放大动画;药丸和弹层用了 DSH 的 elevation 阴影和 8px 背景模糊。这些都不在 D137 的特例文字里,reduced-motion 下都关掉了。

**红线 / D112 ✓**:diff 里没有新的唤醒路径,只是观察已有唤醒的结果(`onWakeError`/`onTurnStarted`)。新动效只有锚点控件(另见上条低)。

## 最弱三例 [跑](15 个变异抓到 9 个,另有 2 个是等价变异;`mutations.txt`)
- ① D141 去掉 `priorNeedsLogin`:全绿。「之前未登录、目录已缓存」的后端,下次自动检测时可能只握手就回到 ready,没有测试守住。
- ② D139 去掉 `postToGroupMember` 的 `errorDetails`:全绿。「成员单发」这条路径的失败文案没人测。
- ③ D137 去掉 rAF 二次居中,或去掉「等 `scrollElement` 就绪」:两个都全绿。jsdom 里同步 `scrollToIndex` 已经满足断言,跨群首帧的竞态没有测试能证明。真机跳转是正常的。
- 另:`d141-no-rethrow` 是等价变异(异常消息里本来就带 authentication 字样),改成直接吞掉异常后被抓到。`d140-no-preset` 也是等价变异(回退分支同样返回 none)。

**没验到的**:真灵基已登录时的端云/云端失败诊断(会进用户账号);DSH 远程调用超时与冷启动等待叠加时的表现;Electron 下的观感;超过 10 个运行中 Bot 时的折叠(只有 jsdom 用例)。隔离实例已删,mock 会话在 `/tmp/d142`,`~/.dsh`、`~/.gemini`、灵基目录都没碰。
