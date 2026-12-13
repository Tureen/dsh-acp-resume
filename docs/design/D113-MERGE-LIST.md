# D113 · 1.9.6 三路评审合并修复清单(lead 去重后,1.9.7 的任务书)

> 来源:`D113-FUNC-REVIEW.md`(①)/ `D113-PERF-REVIEW.md`(②)/ `D113-UX-REVIEW.md`(③),截图在 `ux-shots-1.9.6-{func,perf,ux}/`。**两路独立撞到同一根因的,标「双撞」**——最可信。

## A. 必修(阻断 + 高 + 双撞)

| # | 问题 | 根因(评审定位) | 修法方向 | 来源 |
|---|---|---|---|---|
| **A1** | **全表 `virtualizer.measure()` 致卡片叠压/视口飞跳**——发帖、结算、展开长卡后,全流退回 `estimateSize` 估测,叠字 169–178px、视口跳 -2128~-4141px、滚动不恢复 | `GroupRoomView.tsx:3478-3481`:`flowKindSignature`/`expandedKey` 变化时 `virtualizer.measure()` 清空测量缓存但已挂载行不重测(1.9.5 为修「相邻卡晚一帧」加的,10 轮内看不出) | **去掉全表 `measure()`**;行级 `ResizeObserver` + 定向 `measureElement(node)`;仅当**视口上方**的行改高时补偿 `scrollTop`;图片 `onLoad` 重测所在行。**真机 50 轮**:发帖/结算/展开 5400 字卡/贴图/重启后首条——五个场景各量 `scrollHeight`/`scrollTop` 漂移(应 0)与叠字(应 0) | **双撞** U1 + P0 |
| **A2** | **`GroupMemberMenu` hover 打开 + click 关闭打架,一点就关** | `group-member-menu.tsx:270-279`:`onMouseEnter→openMenu()`,紧接着 `click→if(open) closeMenu()`;单测 `fireEvent.click` 不先发 `mouseenter` 漏测 | 改**纯点击开关**(与 DSH 下拉统一);或 hover 打开后首次 click = 锁定而非关闭。补 `mouseenter→click` 测试。 | **双撞** U2 + H1 |
| **A3** | **`pool.send()` 在成员变动关闭窗口内先 `await close()` 未占单飞,并发交接穿透 `target-busy`**——多写一张交接帖 + 一张失败红卡,**破 D6 红线** | `pool.ts:1803-1818`:1.9.4 P0 把重连挪进 `send()` 入口,但首个 `await` 前没占位 | 首个 `await` **之前**占单飞锁;`assertSendable` 覆盖整个刷新关闭窗口;真机:刚增减成员后并发两笔交接 → 第 2 笔报 `target-busy`、群日志**不多帖**。变异:并发两笔只醒一次。 | H2 |
| **A4** | **闲置轮询 2.2 GB/h**——50 轮群每 1.5s 同步读盘 + 解析 948KB + WebSocket 全量搬运;`afterSeq` 与 `mtime` 缓存**两头都设计了,两头都没接** | `GroupRoomLog.read`(`bot-group-store.ts:1616`)无缓存;`GroupRoomSource`(`workbench-source.ts:476`)不用 `afterSeq`;`index.ts:364` 刷所有 room | `GroupRoomLog.read` 补 `mtimeMs:size` 缓存(对齐 `TurnLog` 的 0.001ms 命中);`GroupRoomSource` 启用 `afterSeq` 增量 + 空闲退避;只刷有订阅者的 room。真机量:闲置 10 分钟传输量(应 <10MB)。 | P1 |
| **A5** | **流式 `liveTick` 顶层重渲染击穿 memo**——1 Bot 流式 3.8s:`GroupRoomView` 15 次、4 张已结算卡 52 次、`GroupMemberMenu` 13 次;467 次 RecalcStyle | `GroupRoomView.tsx:3386,4487-4504`:`bumpLiveTick` 把高频信号抬到整页根状态;`renderFlowItem` 现场 `.map()` 新建 `handoffItems` | 取消顶层 `liveTick`(运行卡自己订阅);按 `entry.seq` 缓存 `handoffItems`;`GroupMemberMenu` 加 `memo`;收敛尾窗 `TextShimmer`。真机量同场景重渲染次数。 | P1 |
| **A6** | **直聊专注视图:空闲时无「回到顶部」,且草稿和群房间串** | `GroupRoomView.tsx:2255-2270,3350`:`focusMode` 隐藏已结算卡的 `actions`,顶栏 `⋯` 直开 Bot 设置;草稿键没区分 `focusChatId` | 直聊顶栏 `⋯` 常驻「回到顶部」;草稿键按 `focusChatId` 隔离。 | H3 |
| **A7** | **跨组 fork 丢自定义 Emoji 头像;源 Bot 留在候选首位可重复 fork 进同组** | `pool.ts:2656-2667`:构造 `forkedBot` 漏拷 `avatar`;候选没按 `forkedFrom` 过滤 | 补拷 `bot.avatar`;候选对已含 `forkedFrom===bot.id` 的源 Bot 置后 + 标「已 fork 到本组」。 | H4 |
| **A8** | **全角 `＠`(U+FF20)被提及解析完全忽略,静默错投** | `room-mentions.ts:452-485`、`GroupRoomView.tsx:224`:只认 ASCII `@` | 句首/词界全角 `＠` 纳入解析(弹补全、同名拒发同规则)或**明确拒发**提示改半角——**不静默**。 | H5 |
| **A9** | **`groupEqual`/`chatEqual`/`botEqual` 漏比新字段,静默吞状态**——受阻任务建了左列无琥珀点;纯用量变化时上下文环与 >80% 预警滞后 | `workbench-source.ts:45-62`、`snapshot-equal.ts:31-65`:`blockedTaskCount`/`latestUsage`/`releasedAt`/`groupName`/`model`/`effort`/`avatar`/`forkedFrom` 都没进比较 | 补齐;**加变异守卫:对 DTO 全键逐一改值断言 unequal**(别再靠人记)。 | H6 |
| **A10** | **受阻卡只查 `assigneeChatId` 忽略 `blockedOn`**——设了 `blockedOn:"架构师"` 却没「请 架构师 接手」按钮;交接回复漏 `changedFiles`;Codex 发图静默丢 | `SharedDomainPanel.tsx:1708-1710`、`pool.ts:3537-3553`、`connection-codex.ts:584-594` | 受阻卡优先 `blockedOn` 再回退 assignee;交接回复补 `changedFiles`;Codex 发图**前置拒发**说清(不静默)。 | H7 |
| **A11** | **运行尾窗末行被右边界硬切半个词**(`...went i`) | 尾窗行无 `text-overflow` | 尾窗行 `text-overflow: ellipsis`,或末行允许 2 行折行。 | U3 |

## B. 尽量修(中)

| # | 问题 | 来源 |
|---|---|---|
| B1 | 回复卡 `↩ ⋯` 隐身仍占 52px,`已完成 · N秒 ›` 右不齐;不悬停零线索 → 静息时不占宽(hover 浮出)**或**给 `⋯` 极淡常显与右栏统一 | U4 |
| B2 | 运行中插话气泡落在回复卡**下方**,结算后因果倒置,像「插话被吞了」→ 在途 `补充` 气泡归到对应帖块的回复卡上方 | U5 |
| B3 | 顶栏「N 名成员」与「成员 N ⌄」双胶囊重复;同目录仍逐卡印 `· ws`;同轮两次写黑板并排两个「黑板有更新」;「已留给 @X 执行」陈述句误弹交接条 → 删静态胶囊;仅异目录显短路径;芯片同轮去重;交接识别过滤「已留给/交给」 | U6 |
| B4 | 成员变动后首条 `postToGroupRoom` 串行阻塞在旧进程 EOF 宽限 0.9–1.6s(默认 6s) → 空闲静默成员重启用更短 EOF 宽限(500–800ms)或并行起新进程 | P2 |
| B5 | `FlowTurnRail` 未虚拟化(50 轮 405 节点,超虚拟流本体 382);`measurementsCache.map()` 每渲染新建数组 → 稳定依赖键;>60 项按桶合并封顶 ~60 段 | P2 |
| B6 | 同名 Bot `explicitMentionPicks` 删改重打绕过拦截;交接提议静默选首位同名 | M1 |
| B7 | 直聊视图上下文环在当前 Bot 未上报时回落显他人的百分比(未标属主) | M2 |
| B8 | `updateBot` 改名不刷活会话 MCP 上下文;`create_task`/`update_task` 提示残留废弃 `## 进行中` 黑板写法 | M3 |
| B9 | `callPanel` 漏列 14 个新 `workbench*` 端点(旧宿主无法给重启引导);直聊来源交接在主房间缺来源徽章 | M4 |

## C. 记录(低,不进本版)
- U7 零星毛刺:未入组 Bot 页输入框未居中 736px、「暂无轮次记录」运维词、底注裸 `·`、空态左右都写 `+`、时间戳距轨道 2px、左列受阻点读屏错标「已取消」、直聊底栏复述「将回复」、暗色聚焦黑板 1px 白框——按设计系统逐项收齐,**可顺手**。
- P2「DOM 369」口径失真(整页 3040 / 工作台 1924):统一「虚拟流内 + 工作台总量」双口径验收,写进 AGENTS。

## 验收(硬)
- **A1 的五个真机场景**(50 轮规模):漂移 0、叠字 0——这是 1.9.7 的头号验收。
- A2:`mouseenter → click` 后菜单仍开。
- A3:并发两笔交接,群日志只多一帖。
- A4:闲置 10 分钟传输 <10MB。
- 全量附输出路径;五门 + 平台门禁;`run.ts` 0 diff;D88/D62/D77;**D112-TASTE 不破**。
