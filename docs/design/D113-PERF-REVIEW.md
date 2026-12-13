# D113 · dsh-acp-resume 1.9.6 性能审核报告（独立、只读）

- **被审对象**：`main` `8bfa1b1`（npm `dsh-acp-resume@1.9.6`），worktree `d113-perf`，零改动 `src/`。
- **环境与隔离**：隔离 DSH web（`DSH_HOME=/tmp/d113-perf/home`，`--port 0`，browse 目录选择器 `--dump-config` 四项核过，`SSH_CONNECTION` + 假 `osascript`，弹窗 0 次）；真后端 `kiro-cli 3.10.2` 与独立 `--gemini-dir /tmp/d113-perf/gemini-probe` 的 `agy 1.5.20`（运行前后 `ps` 确认无并行 `agy`/`osascript`）。
- **压测规模**：10 组 × 10 Bot（100 会话）；主群 50 轮 × 3 Bot × 2300–5400 字（202 虚拟项，含长帖、PNG 贴图、交接条、失败卡、直聊折叠条、24 任务/10 黑板/记忆）。数据与截图在 `docs/design/ux-shots-1.9.6-perf/`。

---

## 一、实测事实

| 维度 | 实测指标（1.9.6） | 证据文件 |
| --- | --- | --- |
| 首屏与打开 | 切入工作台到 10 组就绪 **125 ms**；打开 50 轮主群到虚拟流挂载 **4 ms**、落底 **5 ms** | `bench-a-scale-virtual.json` |
| DOM 与内存 | 全页 **3,040**（工作台 **1,924**：虚拟流 **382**[挂 9/202 行] + `FlowTurnRail` **405**[202 段未虚拟化] + 左列 10×10 **617** + 右栏 **404** + DSH 壳 1,116）；GC 后堆 **36.9 MB**；`paddingEnd` **336/671 px (50.1%)** | `01-scale-50turns-bottom.png`, `bench-b1-expand-hover.json` |
| 滚动帧耗时 | 50 轮翻顶回底（183 帧）：均 **8.31 ms / p95 10.3 ms / 峰 12.6 ms / 0 掉帧(>16.7ms)**；3 Bot 并发流式滚动（103 帧）：均 **8.33 ms / p95 10.3 ms / 峰 11.2 ms / 0 掉帧** | `bench-a-scale-virtual.json`, `bench-c1-streaming.json`, `03-streaming-3bots.png` |
| 5400 字展开重测 | 翻阅 50 轮后展开第 48 轮 5400 字卡：1 帧（13.5 ms）内 `scrollHeight` 骤缩 **-3,913 px**、`scrollTop` 跳 **-2,128 px**，**刚点的卡直接飞出视口被卸载**，上方相邻行**物理重叠 178 px**；中段第 25 轮跳 **-4,141 px** | `02-expanded-5400char-jump.png`, `bench-b2-expand-jump.json` |
| 流式重渲染范围 | 1 Bot 流式 3.8s（14 帧）：DOM 变更 100% 在运行卡（123/123），但 React 重渲染击穿：`GroupRoomView` **15 次**、`GroupMemberMenu` **13 次**、4 张带交接条的已结算 `GroupReplyCard` 共 **52 次**（每张 13 次）；无交接卡 0 次；CDP 4s 内 **467 次 RecalcStyle**（117/s，来自 `TextShimmer`）、**347.8 ms Script**（~8.7% 核） | `bench-c1-streaming.json`, `bench-c2-renders-leaks.json` |
| Hover 布局抖动 | 10 段 `FlowTurnRail` + 4 卡头/底条 + `GroupMemberMenu` 悬停：**0 Layout / 4 RecalcStyle（3.2 ms）**，无 layout thrash | `bench-b1-expand-hover.json` |
| 宿主 MCP 与轮询 | `list_tasks` HTTP **p50 2.48 / p95 3.13 ms**（shim **2.56 / 3.14 ms**）；`write_own_board` HTTP **2.33 / 2.71 ms**（shim **2.22 / 2.64 ms**）；**但 `readGroupPosts` 每 1.5s 无缓存同步读+解析 947.8 KB**（p50 **3.01 / p95 4.54 / 峰 8.27 ms**，闲置 1h 传 **2.2 GB**） | `host-bench.txt` |
| 派发分段延迟 | `postToGroupRoom` 同步耗时随房史线性涨（前 5 轮 2.22 ms → 50 轮 4.82 ms / p95 6.61 ms）；热连接己方耗时 **<1 ms**（mock 首帧 4.81 ms；真 `kiro` 0.45 ms/首帧 2.40s；真 `agy` 0.44 ms/首帧 14.3s）；**成员变动后首条消息己方阻塞 >500 ms**：1s EOF 宽限下 `kiro` `toSpawnMs` **1,632.9 ms**、`agy` **926.7 ms**（生产默认 6,000 ms） | `host-bench.txt`, `real-backend-probe.txt`, `04-real-kiro-agy-streaming.png` |
| 日志与定时器 | 50 轮单 Bot `turns/*.jsonl` **648–800 KB**（100 Bot 推算 **78.1 MB**），`append` p50 **0.10 ms**，`read` 缓存命中 **0.001 ms**；15 轮×20 条轮次外突发更新后活定时器恒为 **2**，`close`/`disposeAll` 后归 **0** | `host-bench.txt` |
| 泄漏与 D62/D77 | 20 次切组+直聊：DOM `3,012→3,005`，堆 `36.88→36.79 MB`，`ResizeObserver` 与 `window/document` 监听净增 **0**；60s 空闲堆 `37.20→36.85 MB` 平稳；滚离后运行卡卸载、`TextShimmer` 动画归 **0**；虚拟化下跨卸载单展开 **≤1 成立** | `bench-c2-renders-leaks.json`, `bench-a-scale-virtual.json` |

---

## 二、问题判定与修复建议

### P0（阻断）

1. **展开 5000 字长卡触发整表 `virtualizer.measure()` 清缓存，视口暴跳 2,128–4,141 px 并致卡片物理重叠 178 px**
   - **用户撞上什么**：在 50 轮群里翻完历史、点开某条长结论看全文那一刻，刚点的卡片在 1 帧内飞出屏幕消失，屏幕上出现两张卡字叠字（`02-expanded-5400char-jump.png`），用户不得不靠顶栏「收起」关掉或重新往上找多绕 2–3 步。
   - **根因**：`src/client/GroupRoomView.tsx:3478-3481` 在 `expandedKey` 变化时调用整表 `roomVirtualizerRef.current?.measure()`，清空 202 行已测高度缓存退回偏小的 `estimateSize`，瞬间抹掉 ~3.9k px 高度且已挂载未变高行不再触发 `ResizeObserver`。
   - **修复方向（代价：低）**：取消对 `expandedKey` 的全表 `measure()`；依赖被展开单行自身的 `ResizeObserver`（或仅对该单行 DOM 调 `virtualizer.measureElement(rowEl)`）并按 `shouldAdjustScrollPositionOnItemSizeChange` 仅在改高行位于视口上方时补偿滚动。不破 D62/D77/D112。

### P1（高）

2. **1.5s 全量无缓存轮询 `workbenchGroupPosts`：每 1.5s 同步读盘解析并经 WS 传 ~1 MB**
   - **用户撞上什么**：用户把 50 轮大群开着放一旁干活或第二天回来接着聊时，即使全组安静无流式，宿主主线程每 1.5s 仍同步 `readFileSync` + `JSON.parse` 948 KB JSONL（峰值 8.27 ms），1 小时环回传输 **2.2 GB**（100 轮翻倍至 4.4 GB），叠加多群切换导致风扇与电耗上升；且 `src/client/index.ts:364/370/377` 发/停消息时会刷新所有历史访问过的 `groupRooms`。
   - **根因**：`GroupRoomLog.read`（`src/bot-group-store.ts:1616`）缺 `TurnLog` 同款 `mtimeMs:size` 缓存；`GroupRoomSource`（`src/client/workbench-source.ts:476`）虽已有 `afterSeq` 协议却始终传空拉全量，且空闲未退避。
   - **修复方向（代价：低-中）**：① `GroupRoomLog.read` 补 `mtimeMs:size` 内存缓存（参照 `TurnLog`，命中降至 0.001 ms）；② `GroupRoomSource` 传 `afterSeq` 增量拉取并在全组空闲时退避到 5–10s；③ `index.ts` 仅刷新当前有订阅者的 room，并为 `groupRooms`/`details` 加 LRU 上限。

3. **流式更新击穿 `memo(GroupReplyCard)` 与顶层 `GroupRoomView`，1 Bot 4s 烧掉 348 ms 脚本与 467 次样式重算**
   - **用户撞上什么**：3 个 Bot 同时流式输出 2000+ 字时，虽然滚动帧率在 M 芯片上仍能压在 11ms，但单 Bot 4s 已占 ~8.7% 单核（3 Bot 叠加可达 ~25% 单核），低配/电池模式下输入打字和切卡变黏。
   - **根因**：① `GroupRunningMemberCard` 每 150ms 调 `bumpLiveTick` 触发 5,477 行 `GroupRoomView` 全组件重渲染；② `renderFlowItem`（`GroupRoomView.tsx:4487-4504`）每次重跑 `extractReplyHandoffProposals` 并新建 `handoffItems` 数组，100% 击穿带交接条的 `memo(GroupReplyCard)`（52/52 误渲染）；③ `GroupMemberMenu` 未 `memo` 且传内联 `triggerStyle`/`onSelectMember`；④ `TextShimmer` 在每个可见运行卡上驱动 120Hz `RecalcStyle`（467 次/4s）。
   - **修复方向（代价：中）**：① 去掉 `liveTick` 顶层状态，由运行卡内部通知虚拟流滚底或通过 ref 节流；② 按 `entry.seq` 预计算并缓存 `handoffItems`（与 `reconcileList` 同生命周期）；③ `GroupMemberMenu` 包 `memo` 并抽出静态样式常量，`MainMonitor` 传给 `GroupRoomView` 的回调统一 `useCallback`；④ 评估运行卡尾窗 `TextShimmer` 在高频流式时仅用于 `connecting` 态（零新动画，更贴 D112）。

### P2（中）

4. **成员变动后首条 `postToGroupRoom` 己方阻塞 927–1,633 ms（生产默认最高 6,000 ms）**
   - **用户撞上什么**：新建组拉入刚建好的 Bot，或加减成员后立刻 `@Bot` 派活，界面卡在「连接中…」额外多等 1–6 秒才开始真正拉起新进程。
   - **根因**：`refreshGroupMembersContext` 触发旧进程 `close()` 走 6,000 ms `disposeEofGraceMs` 梯子，随后的 `send()` 串行 `await existing.closing` 等待旧进程死透才 `spawn`。
   - **修复方向（代价：中）**：成员变动触发的「空闲静默进程重启」在确认无在途轮且无轮次外干活后采用更短 EOF 宽限（如 500–800 ms），或在旧进程已 revoke 令牌、确认 `session/load` 冲突安全前提下提前启动新进程。

5. **`FlowTurnRail` 未虚拟化（50 轮占 405 DOM 节点，超过消息流本身 382 节点）且 `useMemo` 失效**
   - **用户撞上什么**：长会话（50–100 轮）时导航轨常驻 400–800 个节点；每次滚动切换 `activeRange` 时，`conversation-flow.tsx:1275` `measurementsCache?.map(...)` 每渲染新建数组导致 `useMemo(computeTurnRailHeights)` 100% 失效并重渲染全部 202 个段按钮。
   - **修复方向（代价：低）**：用稳定版本计数器或 `items.length` 做 `heights` 缓存键；>60 项时按桶聚合导航段（如每 2–5 轮合并 1 段，封顶 ~60 DOM 节点）。

6. **1.9.3 自报数字「DOM 369」在 1.9.6 仅对虚拟流子容器成立（382），整页实为 3,040（工作台 1,924）**
   - **用户撞上什么**：10 组 × 10 Bot 满载时左列（617 节点）+ 导航轨（405）+ 右栏（404）三块未虚拟化区域合计 1,426 节点，是消息流本身的 3.7 倍；若群数增至 20+ 或单群任务 50+，右栏/左列将成为新瓶颈。
   - **修复方向（代价：低）**：后续性能验收口径统一同时报「虚拟流内」与「工作台总 DOM」两数，为左列组列表与右栏长任务清单预留折叠/窗口化上限。

---

## 三、未验证项（如实说明）

1. **30 分钟连续挂机**：本次实测了 **60 秒**真实空闲轮询采样（40 次 1.5s 轮询，堆平稳 37.20→36.85 MB）+ **20 次**密集切组/直聊压测，未挂满 30 分钟真实墙钟；长时跨天内存走势仅能基于 0 泄漏斜率与源码中 `groupRooms`/`details` Map 无上限推演。
2. **Electron 桌面端 GPU 进程**：本次按隔离规矩在隔离 DSH web + Chromium（1440×900 DPR 2）实测，未测 macOS Electron 桌面端独立 `gpu-process` / `WindowServer` 功耗与 Metal 瓦片重绘。
3. **浏览器内真机 `AgyReal`**：隔离 DSH 配置初稿误将 `--gemini-dir` 写在 `acp` 之前导致浏览器内 `AgyReal` 退出码 2；已通过独立宿主探针以正确参数序 `agy acp --gemini-dir /tmp/d113-perf/gemini-probe` 完整跑通冷重连 + 热连接两轮真机流式（`real-backend-probe.txt`），未重开 DSH 补拍浏览器内 agy 成功截图。
4. **单张 5 MB 大图多轮解码**：压测含有效 PNG 贴图挂载链路，未灌入 5 MB 级高清大图压测多图并发解码内存峰值。
