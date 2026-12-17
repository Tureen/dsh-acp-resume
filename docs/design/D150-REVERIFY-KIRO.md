# D150 2.1.7 复验(Kiro,只读)

> 对象:`main` @ `984baab`(`7df1f41` 2.1.7 合并 + 1 笔 D148 文档)。报告在分支 `reverify-217`,已按要求 cherry-pick 到 main。自跑:vitest 148 文件 / 1558 例全绿;tsc、tsdown、typecheck:client、compat、style 五门全过;`run.ts` 0 行。
> 真机:隔离 DSH 0.3.0-rc.2 + 本版 tgz,后端用仓库 mock ACP。播种:12 个 Bot 在同一群,其中 1 个带 8 KB 长期记忆;另有一条 40 分钟前的交接提议(已过期)。标记 **[真机] [跑] [码]** 同前。截图没拍成(浏览器窗口被最小化,截图超时),真机证据是 DOM 实测值和群日志,见 `d150-shots/probe-outputs.txt`。

## 结论

**没有阻断,可以发。** 有 1 个「高」:已过期的交接卡在任务状态变了以后,「手动允许」变成**点了没反应**的死按钮,琥珀计数也一直不消。这正是 D149 要消灭的那类问题。建议发前修;不修也不挡发版,旁边的「忽略」能清掉。其余是「低」。

**D149 交接职责解耦 ◐(高 1)**
- [跑] 红线成立:MCP 工具表里没有 wake 类工具;`workbenchWakeTaskMember` 只有面板 RPC 一个入口,带 `requireOwnerPrincipal`。点「忽略」后零唤醒,琥珀从 1 变 0,任务仍是 blocked,`ignored` 记录保留。之后看板「唤起 甲」:发的是用户帖 `@甲 请处理「任务一」`,甲只被唤醒 1 次。「改派给 丙」:先写一条系统记录「任务二 已由用户改派给 丙」,再发用户帖 `@丙 改派给你处理「任务二」`,只唤醒丙。
- [跑] 状态机:过期交接点「手动允许」后,任务归目标(乙)、状态 doing,唤醒乙 1 次。`bot-declined` 不计入琥珀,也不进顶区。旧的 `isTaskDecisionActionable` 复活路径在宿主和前端都已删除(pool.ts 只剩一行没用到的 import)。
- **高:过期卡不会自动收场。** [跑]
  - 过期后,用户直接 `@乙`,或在看板「唤起」负责人,过期卡都还留在顶区,继续计入琥珀;过期交接不会像 pending 那样转成 `handled-directly` 或 `superseded`。
  - 任务变成 doing 以后再点「手动允许」,宿主报 `task T-3 is doing and cannot be handed off`。前端把这类错误写进 `rejectedHandoffs`,但过期卡的渲染根本不读它,所以页面上什么都不显示,按钮也一直能点。[真机] 播种的过期卡(任务已是 doing)连点两次:卡还在,按钮可点,没有任何提示,群日志无变化(jsdom 复现见 `probe-ui`)。Bot 自己把任务改成 doing 也会触发,因为 D146 的守卫只拦 pending 状态的交接。
  - 同一事项还有双入口:过期卡对应的任务,在看板上同时显示「唤起」。看板只给 pending 换成「待拍板 ↗」,过期的没有。
  - 修法:过期卡也读取 `rejectedReason` 并事先置灰;看板唤起、改派、直接 @ 时,把同任务的过期交接一并标为 `superseded`。
- 低:「唤起」不能用于有 pending 交接或在等前置的任务,这两条限制只在前端;宿主照样接受。[跑] pending 期间直接调 RPC,任务变 doing,pending 卡留着,之后批准报错。

**rail / 锚点 ✓** [码]:`railSegmentColor` 不再看 tone,只区分焦点(深)和非焦点(灰);锚点弹层头像去掉了 `badge="running"`。变异测试两处都被抓到。

**D148 查额度 ✓(低 1)**
- [跑] Codex 未配默认模型(model-required)也能查:没有活会话时临时起一个 app-server,只调 `account/read` 和 `account/rateLimits/read`,读完进程退出(记录到 3 个 pid,存活 0 个)。
- [真机] 无额度接口的后端显示「该后端无额度接口」和「本群已耗」,外加去哪看的提示。
- 低:「本群已耗 tokens」**和群日志对得上**,但它是把每轮结束时的上下文占用(`usage.used`,ACP 定义为 tokens currently in context)逐轮相加。[真机] 6 轮、上下文 40k→50k,显示 `270.0k tokens`。这不是计费 token;Codex 明明有累计值 `total`,却取的是 `last`。Kiro credits 每个 chat 取最大值,中途换了新会话会少算:0.7+0.3 只记 0.7。

**availableCommands 协议层 ✓(低 2)**
- [跑] 畸形帧不崩:`availableCommands` 为字符串、对象、`null`、缺失,或列表里混着 `null`/数字/空名字,轮都正常结束。缺字段的帧被 `validateSessionUpdate` 挡掉,告警里不带原文。命令文本只投影到 chat 快照,没有进任何提示词(mock 在 prompt 里查标记,结果 false)。
- 低:没有上限。5000 条、每条 2 KB 描述会全部存下,`listChats()` 变成 10.4 MB,每 5 秒轮询一次。
- 低:一组畸形帧之后,命令列表从 `[init1]` 被清成 `[]`。

**Codex model-required ✓** [跑](真 BackendReadinessService + mock Codex)
- 没选模型就建会话时,宿主拒绝(`cannot dispatch … needs-configuration`),不会静默用默认值。选了 `gpt-5.4` 后能启动,`thread/start.model = gpt-5.4`,发送也正常完成。
- `model/list` 卡住时 10 秒超时,返回空列表;60 秒内再次打开直接命中失败缓存,不再起进程。

**设置弹窗骨架 ✓** [真机]
- 四个表单弹窗共用 `acp-workbench-modal` 这一个类。900×600 下组设置和 Bot 设置都是 510px,正好等于 min(0.85×600, 760),底栏「取消/保存」可见。1440×900 下组设置按内容高 557px。
- 8 KB 记忆默认折叠为「展开全文(2704 字)」;展开后在 220px 的内滚动区里显示,弹窗仍是 510px。职责说明 textarea 固定 3 行(最高 140px,内滚动)。远端 ID 显示为 `remote-sessi…cc-dddddddd`,悬停可看全文,另有「复制完整会话 ID」按钮。组成员列表单独内滚动(172/616)。骨架 CSS 没有动画或过渡,和 reduced-motion 无关。

## 最弱三例 [跑](18 个变异,抓到 11 个,存活 7 个;`mutations.txt`)
- ① `workbenchWakeTaskMember` 去掉 owner 检查,或去掉「只能 todo/blocked」检查:都全绿。d149 只测了 pool 方法,没测这个红线入口 RPC。
- ② 改派时不再 supersede pending 交接,或不写「已由用户改派」系统记录:都全绿。「写明操作记录」没有测试守住。
- ③ `workbenchGroupQuota` 去掉 owner 检查,或把群成员换成注册表里全部会话:都全绿。「未入群后端不出现」没有测试。另外,群发送路径对 model-required Codex 的放行(`diagnoseMemberSendability`)改严后也全绿。

**没验到的**:真 Codex 账号的额度读数;真 Kiro 的 `session_usage` credits;Electron 下的观感。隔离实例已删,`~/.dsh`、`~/.gemini`、灵基目录都没碰。
