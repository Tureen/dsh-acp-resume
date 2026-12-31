# AGENTS.md

dsh-acp-resume（2.0.0 起）是 DeepSeek Harness（需 DSH `>= 0.3.0-rc.1`）的 **Bot 群组正式版**——以左侧栏「Bot 群组」多 Bot 协作工作台为唯一维护主线（建 Bot、拉群 `@` 协作、右侧共享域工作事项/分层黑板/长期记忆、右栏「待你拍板」人控交接、专注直聊）；底层由跨进程可续聊的 ACP 持久会话池（进程保活、远端会话号落盘、`session/load` 重连）支撑，原 one-shot 委派与 1.x 派工/Dispatcher/工作流能力作为底座与存量兼容保留（D117/D118）。改架构前读 [DESIGN.md](DESIGN.md);决策按编号引用 [DECISIONS.md](DECISIONS.md);当前进度与验收状态见 [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md);**动手前先读 [docs/LESSONS.md](docs/LESSONS.md)**——按主题索引的宿主约束、测试边界、并行合并与发布踩坑,每条带「违反会怎样」与证据。

## 基线与隔离(硬约束)

- DSH peer 依赖全部 `~0.3.0-rc.1`、Cordis peer `~4.2.0`、`engines.dsh >=0.3.0-rc.1`(D117,2026-12-14 随 App 升 0.3.0-rc.1);`src/run.ts` 的 one-shot 基线对照 `@deepseek-ai/dsh-subagent-acp@0.3.0-rc.1`(仅比 rc.3 增 1 行 `catch (_diagnosticSinkFailed)`);DSH App 升级时同步重装 peer 并跑全量回归。
- 本包 provider 注册名 `acp-resume`,永不触碰官方 `acp` provider 与现有 kiro 链路(D1)。
- `src/run.ts` 保持官方源码逐字基线，只有 D11 明确记录的 `permission: ask` 权限决策器和 ENOENT 固定指引例外；禁止为消重而重构。`src/connection.ts` 是池专用姊妹实现,约 200 行受控重复是刻意选择,不是待清理债务。
- 42 个官方协议面用例是 one-shot 行为的不回归门槛;真实子进程类 24 例优先直接从 `@deepseek-ai/dsh-subprocess-local@0.3.0-rc.1` 随包的 `src/spawn.ts` 导入(`DSH_OFFICIAL_CHECKOUT` 仅作回退,D8/D117),无外部 checkout 亦可全跑 42/42。
- 官方源码对照:npm `@deepseek-ai/dsh-subagent-acp@0.3.0-rc.1`(integrity `sha512-XoIaECJLVRgx1rOu4Wnn3g64HU4LeJpSjiyGJfWhR6jhNb7LscRnILLZE3raLHiGzDqGg0JL66ebuoA20tQsKA==`),**这一行是 `src/run.ts` 基线的单一事实源**——`scripts/release.mjs preflight` 从这里读版本与 integrity,拉该包、打 `scripts/d11/run.ts.d11.patch`(D11 两处窄例外,可审)、与 `src/run.ts` 逐字节比对;改 D11 例外 = 改那份补丁并在 DECISIONS 记一笔。**不要再用 git tag 当锚点**(此前 `v0.4.0..HEAD` 的查法只能证明「之后没人碰」,基线跟版时会误红)。本地 `<官方 checkout>`(默认 `~/Developer/open-source-projects/deepseek-harness`,可用 `DSH_OFFICIAL_CHECKOUT` 覆盖)仅作 `DSH_OFFICIAL_CHECKOUT` 回退与人读,不再承担基线比对(此前 pin `ff6db9df9f37db545e8b124b9043269f17256a34` 为 rc.3)。

## Repository layout

### Bot 群组主线（前端工作台 + 宿主群组与共享域）

```
src/
  bot-group-store.ts   D100/D101/D106/D108/D109/D116/D117:BotProfile(含 avatar/model/effort/forkedFrom,允许同名,单组归属唯一) / GroupRecord / `BotMemoryStore`(`bots/<id>/memory.json` v2 分层存储 + 旧 `MEMORY.md` 迁移、8 KiB、`userRules` 只读)/ `GroupRoomLog`(`groups/<id>.jsonl` 指针日志 + 事件溯源 `handoff` + `session-rebuilt` + `usage`/`compacted`/`toolCallCount`)/ 显式 `@` 与 `explicitMentions` 消歧/ 受信任层分层黑板与记忆规则 + 1 行整数任务脉冲/ nonce 围栏 JSON
  group-tasks.ts       D101-B/C:群组共享工作事项 `groups/<id>/tasks.json`(四态前置校验、`expectedVersion` 乐观锁、软删/清除、纯整数脉冲与唤醒增量)
  group-boards.ts      D101-B/C/D108:每成员独立分层黑板 `groups/<id>/boards/<chatId>.json` v2(旧 `.md` 自动迁移、`current ≤ 1`/`done ≤ 10`/`pitfall ≤ 10` 增量写入、拒整板覆写与污渍)
  group-reply-target.ts D103 Node 15:零 `node:*` 纯函数,宿主与客户端 1:1 共享未 `@` 隐式路由（最近完成回复成员→主 Bot）
  workbench-file-reader.ts D101-G(1.9.3 修订):工作台只读文本文件读取器（家目录 `realpathSync` + 敏感路径黑名单 + 256 KiB UTF-8 上限 + 四类结构化错误）
  main-context-bridge.ts D99/D100/D101:宿主回环 MCP 桥(`127.0.0.1:0`),令牌判别联合 `companion | group`——组成员暴露只读上下文 4 工具 + 共享域 8 工具,实时校验成员资格、移出/解散即时 `401`、`Host`/`Origin`/`timingSafeEqual` 256-bit Bearer 防护
  client/
    MainMonitor.tsx         D96/D100/D101-F/D107/D112/D116:左侧栏「Bot 群组」全宽工作台(`main` key `acp-monitor`),左列群组与头像排、三级通知（琥珀待拍板计数/红点异常）、新建菜单、直达 Bot 设置与专注直聊
    GroupRoomView.tsx       D100/D103/D104/D105/D107/D110/D113/D116/D117:单流群房间与专注直聊统一视图——虚拟化流、多行运行窗/≤5 行结论卡、故障句失败卡+「换新会话」、上下文压缩「上下文已压缩」行内展开与底栏上下文环 `title`、`session-rebuilt` 与 L1 停止无交接痕迹、图片粘贴/灯箱、流式固定右栏
    SharedDomainPanel.tsx   D101-B/C/D105/D108/D114/D116/D117:固定右侧只读共享域——「待你拍板」(含 L7 过期受阻提示)、「需要你知道」、看板式群组工作事项、分层黑板（无内层横滚、长近况 112px 裁剪折叠）、专注直聊顶部只读长期记忆
    WorkbenchModals.tsx     D100/D106/D107/D117:新建/编辑 Bot（含模型/思考强度、只读记忆与 D117 远端会话 ID +「自 <时间> 未更换」+「换新会话」）、新建/编辑组（含首次入组隐私告知与跨组 Fork 确认）
    workbench-source.ts     D100/D113:工作台状态源、增量 `afterSeq` 轮询退避与引用稳定比较器
    backend-fault-reply.ts  D117 Phase 3a:客户端 5 条精确故障短语分类器（零工具调用 + 紧凑整段输出，宿主 `stopReason` 如实不变）
    conversation-flow.tsx   D101-D/D103/D105/D113/D114/D117:共享虚拟流、连续滚窗、`ConversationUserRow`、`ConversationTurnHeader`（含 L4 1024px 运行卡 hover-overlay + `minWidth: 72`）、2px `FlowTurnRail`
    bot-avatar.tsx / room-reply-card.ts / room-flow-order.ts / markdown-links.tsx / detail-markdown.tsx / turn-blocks.tsx / turn-status.tsx / AcpWorkbenchEntry.tsx (仅留 ⌘⌥A 快捷键)
```

### 底座：持久会话池、协议连接与 1.x 兼容模块

```
src/
  index.ts       插件入口:Config(全字段见 README「配置」;`roles` 默认 true、`workflow` 默认 false,`roles: false` + `workflow: true` 加载即报错,D33)+ provider 与工具注册；按命令识别 ACP 强度项并校验档位(D40)；0.3.0 `observeSession` 观察主会话
  settings-rules.ts D45/D48:共享前置校验文案与后端强度值域/优先级解析。主 Config 的 defaultBackend、roles、workflow、allowChatJobWait、allowUnverifiedBackends、idleTimeoutMs、probeTimeoutMs、backendDefaults 为 volatile。工具注册子作用域独立于 ACP 池。
  backend-compatibility.ts D31/D51/D52:CLI 版本范围(**只有下限、不设上限**——下限是实测版本,用户升级 CLI 不该被标未验证;唯一例外是 Kiro V2 的 2.x 窗口 <2.38.0)、自定义 CLI 单行版本解析与 `backendSteerModeFor`(kiro-cli → ext 无版本门、agy ≥1.5.0 → prompt-handoff、其余 unknown)；`pnpm check:compatibility` 校验生成文档
  backend-status.ts / backend-readiness.ts / backend-verification.ts D31/D41/D43/D52:子作用域在每轮检测读取 volatile 超时预算；区分超时与握手失败；`versionProbeArgv` 对解释器包装后端探 `[interpreter, script, '--version']` 绝不退回裸解释器版本;D95:`newChatDefault()` 只读给出新建默认(固定的 `defaultBackend`,否则自动默认),`MISSING_KIRO_FALLBACK_ORDER` 同时供选路与工具说明。共享状态、启动版本探测、无会话验证与派工准入；模型与强度的探测报告独立于派工选择
  command-not-found.ts 固定 ENOENT 判断与模型侧行动指引(不回显用户配置)
  failure-class.ts D50/F01:宿主侧失败分类(纯函数;`classifyFailure` 守 D50 `quota` 与 `upstream-unavailable`,后者只认实发 `-32603`+`start turn:` 与预留结构化 `data`,不写泛化 503 正则;另导出独立 `isAuthFailure` 识别 ACP `-32000`/`Not logged in`/`kiro-cli login` 等认证失败,不回显原文)
  permission-request.ts `permission: ask` 的 ACP→宿主用户确认映射与 fail-closed 取消
  run.ts         官方 one-shot 驱动(对照 `subagent-acp@0.3.0-rc.1`;D11 窄例外:ask 权限决策器与 ENOENT 指引;勿重构)
  connection.ts  连接原语:openNew / openLoad({sessionId, cwd, mcpServers})（D99:支持可选 `mcpServers`,仅对 MCP 相关拒绝 `-32602`/`-32601`/`-32603+mcp` 在同一子进程回退 `mcpServers: []` 并经 `onMcpFallback` 回调,认证失败 `-32000` 或会话不存在绝不误回退）/ prompt(第 5 个可选参数 `onEvent` 收结构化事件,经导出的 `acpTurnEvent` 映射,早于 `onText`;ACP v1 的 `null` 映射为未报告,D58;D87 经 `kiroContextUsage` 映射 Kiro `session_info_update._meta.kiro` `context_usage` 并在连接级缓存开会话后下发的 `summarizationThreshold`;细分 `protocol`/`schema`/`transport` 安全诊断,D52)/ steer(默认 `_session/steer`、agy>=1.5.0 走 `prompt-handoff` 代次接力、`<1.5.0` 为 `unsupported`,D51)/ dispose;
                 `initialize` 统一声明 `ACP_CLIENT_CAPABILITIES` (`{ plan: {}, session: { compaction: {} } }`,D58 Step 4),挂 `agentCapabilities` 并轮内/轮外观察 `session_info_update` 暴露 `sessionTitle`;
                 入站 `validateSessionUpdate` 过滤未知/残缺 `session/update` 防 SDK 泄露原始载荷(D52);
                 `modelSelect: session` 时开会话后应用 sessionModel(set_model,回退 set_config_option(model))
                 与 sessionEffort：Kiro effortLevel 核对并有限重试(D34)，agy thought_level 新建/重连各设一次并核对(D40)
  main-context-reader.ts D99:纯只读主会话读取与清洗器——仅经 `ctx.sessionPersistence.stat/open('read')` + `handle.read(0, Number.MAX_SAFE_INTEGER, { signal })`(禁废弃 `snapshotEvents`/`eventAt`),拒绝已删/已归档会话,按 `revision` LRU 缓存(上限 8 会话);按事件类型严格白名单(仅保留人类 `user/message`、`assistant/message` 纯文本块与兼容数组/字符串的 `compaction/summary`);12 KiB UTF-8 按码点安全截断 + 随机 16 进制 nonce 围栏 + 结构化 JSON;纯子串搜索无正则 ReDoS;严拒 `sessionId` 入参
  mcp-main-session-shim.ts D99:零依赖无状态 stdio→HTTP JSON-RPC 转发 shim(编译至 `lib/mcp-main-session-shim.js`),`fetch` 带 10s 超时(`AbortSignal.timeout`),`stdin` 关闭即退出;非 2xx 响应精确关联原请求 `id`(不透传 `id: null`),捕获 `stdout` EPIPE 静默退出
  openAcpAdmin  D54(同在 connection.ts):只握手、`permission: 'reject'`、不分配会话,暴露 listSessions(cwd)/deleteSession(id);所有握手中记录 `remoteDelete: 'supported'`(声明了 session/delete 才有)与 `agentCapabilities`(D58 Step 4)
  codex-approval.ts Codex 审批策略与 ask 桥(D25/D91/D92)
  connection-codex.ts Codex app-server 私有协议连接层(D25;与 AcpConnection 同形状,自带 JSON-RPC 行传输,不用 ACP SDK)
  chat-options.ts / acp-reported-settings.ts D41/D44:会话可选模型和强度的只读结构及解析；从 ACP 回复与配置更新读取后端报告的模型、展示名和强度
  turn-events.ts   D58/D87/D117:协议无关的 `TurnEvent` 判别联合与 `TurnTimeline` 折叠,含 `COMPACTION_DROP_THRESHOLD_PCT` (15) / `isContextCompactedDrop`
  live-buffer.ts   D46/D58:有查看者时才存在,引用池的 `TurnTimeline`,`touch()` 后按 150 ms 节流出快照帧
  pool.ts        D6/D54/D99/D100/D110/D116/D117:持久会话池、群房间与交接状态机、`resetChatSession`(D192/D193:换新会话按 Bot 有效后端重绑——显式则显式、未选则跟会话路由结果、切回默认按新建默认;含只差 env 的后端块)、`assertSameAgent` 比有效后端名(`effectiveBackendFor`)、结算压缩检测(`lastSettledUsageByChat`)、轮次外干活更新保活与 2h 封顶（3b 拆 `hasOpenOutOfTurnWindow` 用于成员变动三处保活且不重置既有 `idleTimer`、`hasRecentOutOfTurnActivity` 仅留 `sendClaimed` 快速 600ms EOF 宽限）、空闲释放、注册表原子落盘、重连与降级;轮日志与 D27 角色自动供给
  panel.ts       面板 host 半 `@Remote` RPC（含 `workbench*` 全部群组/共享域/交接/重置会话方法及原有右侧栏方法）与只读 `acpResumeInfo/features`
  dispatcher-preset.ts / team-prompt.ts / team-config.ts / usage.ts / roster.ts / team-view.ts / workflow-engine.ts / workflow-log.ts / workflow-record.ts / turn-log.ts / preset-fallback.ts / engine.ts / job-wait-gate.ts / tools.ts
  client/        其余 1.x 右侧栏/派工卡/设置页模块(`ProfileSettings.tsx`/`ChatDetail.tsx`/`ChatsPanel.tsx`/`ChatSettings.tsx`/`TeamSection.tsx`/`tool-view.tsx`/`DirectChatLauncher.tsx`/`panel-chrome.tsx`/`panel-time.ts`/`live-source.ts`/`features-source.ts`)
locale/         en.json / zh.json:插件显示元数据(meta.title/description),经 exports 的 ./locale/*.json 暴露
cordis.patch.yml bundle 层:插入 ACP 主插件和独立的 Dispatcher 声明行 `acp-dispatcher-settings`及全局文档发现行 acp-resume-skill-filesystem（D26/D37/D39）
skills/acp-resume-docs/ D39:随包的中文使用文档，入口 + 七份任务参考 + 完整 profile 模板
docs/RELEASE-POLICY.md 发版规则:门槛(能力/修复/性能,用户能说出变化)、一版一事、版本号、一天一版 24h 间隔、发前清单;发版是用户决定
CHANGELOG.md   每版对使用者可见的变化(Keep a Changelog 风格,新→旧);0.7.10 起用户视角手写,更早版本机械倒推;随包分发
icon.svg        插件图标,由 package.json 顶层 icon 字段声明;locale 与图标都须在 files 里
docs/LESSONS.md 开发经验:按主题索引的坑与手法,链到证据;新踩的坑追加到对应章节并在年表加一行
scripts/
  backend-compatibility.mjs 生成/校验兼容表
  release.mjs    发布流水线:九个子命令各是一道门槛;tag 只在 CI 于完整 sha 上 success 时才打 `releases <ver>` 从 CHANGELOG 建 GitHub Release
  changelog-draft.mjs 从 git 历史倒推 CHANGELOG 草稿(release 摘要提交 → PLAN 版本表 → feat/fix 提交);只在补历史时用,新版本手写
  github-releases.mjs 为每个 tag 建/更新 GitHub Release,正文取 CHANGELOG 对应段;幂等
  check-client-style.mjs D88 客户端样式 lint:`no-middle-dot-join`(渲染态禁 `' · '`,用 MetaDot;纯字符串 tooltip 加 `// lint-allow: plain-text-dot`)与 `no-raw-font-size`(禁裸数字,用 panel-chrome 导出的 FONT_SIZE_* / SECONDARY_ROW_TEXT_STYLE)
tests/
  subagent-acp.spec.ts   官方协议面回归(含 42 例协议面门槛)
  connection.spec.ts     连接原语
  connection-codex.spec.ts Codex 连接层(D25):开/恢复、流式、停止原因、steer/取消、审批(含 ask 桥)、进程失败
  pool.spec.ts           池生命周期
  dispatcher-preset.spec.ts D37:默认定义深比较、工具勾选、旧 profile 警告、已绑定 Agent 的版本隔离、真实 skill 发现/加载与自定义调度提示组装
  turn-events.spec.ts    D58:15 种 update 的映射、v1 null 不清空、原位合并与整体替换、工具起止时间、16K 内容上限、交错顺序、内存上限、快照隔离、计划整体替换与移除、压缩摘要替换;D59:思考块起止时间、两段区间、结算补结束、注入时钟
  turn-status.spec.tsx   D58 Step 4:PlanPanel 保持后端顺序与静态 StateDot、UsageBar 原始上下文用量、CompactionDivider 折叠展开与 turn* 文案对齐
  live-buffer.spec.ts / live-gateway.spec.ts D46：尾部字节上限、合帧、显式取消和真实 rc.5 Gateway 清理；D58 块与兼容文本、帧不被后续事件改写。
  live-settings.spec.ts / profile-settings.spec.tsx D45：真实临时 profile 逐字段保存、在途轮和 Agent 隔离；侧栏表单和写回确认。
  skill-docs.spec.ts     D39:标准模式和 Dispatcher 文档发现、加载、引用文件和可用配置范例
  team-prompt.spec.ts    D36:用 rc.5 Agent、preset 注册表和工具准入组装实际系统提示
  team.spec.ts           D27:工作区配置读取、花名册、角色自动供给与工具 role 参数
  d95-default-backend.spec.ts D95:start 的 backend 说明不写死 Kiro、蓝图省略 backend 跟随固定的 defaultBackend、`backend: default` 是顶层命令、acp_team_list 列实际后端
  workflow-log.spec.ts   D29:工作流运行日志、运行中跟踪、孤儿清理、Remote 与 runId 共用
  usage.spec.ts          D28:额度映射、缓存、Codex 活跃连接与临时 app-server 读取、工具与 Remote
  workflow.spec.ts       D27:工作流引擎(假池)与 acp_workflow / steer role(真池)
  jobs.spec.ts           后台任务模式 send(真 jobs-local 注册表)与 send 变体随 ctx.jobs 切换
  steer.spec.ts          acp_chat_steer:插话快乐路 / 不支持降级 / 无在途轮拒绝
  role-cwd.spec.ts       D64:按角色派工时的 cwd(未绑定建在传入目录且重连沿用 / 已绑定不同目录报错且不动 / 尾斜杠视为相同 / 不传用蓝图 / chatId 发送拒绝 / startForRole / 后台 send 预检与卡片数据)
  role-instance.spec.ts  D90:同角色并行多实例(旧注册表逐字节兼容 / 花名册 `(owner,team,role,instance)` 隔离 / 真池并行多目录与按实例 D64 cwd / chatId 拒绝与非法名拦截 / 后台派工卡元信息与按实例 steer/stop/close)
  role-instance-client.spec.tsx D90:客户端多实例视图(规则 ③ 有任意实例即不显示待命卡 / TeamSection & ChatsPanel & MainMonitor & ChatDetail & AcpToolView 统一 MetaDot 呈现 / chatEqual)
  dispatch-card.spec.ts  D63 宿主:send / workflow 的 presentationMeta、首次后台派工预分配 chatId、按 chatId 发送回执不变、其他工具无 presentation、非默认团队 job 标签
  tool-view.spec.tsx     D63 客户端:注册键、单行卡唯一按钮、打开详情、禁用(未知 / 已删除 / 新派工宽限)、团队前缀、工作流卡、共享一次 list 读、真实入口按 sidebarRight 注册
  main-monitor.spec.tsx  D65-A 客户端:注册 `sidebar.panellist` + `main`、跨会话运行优先与静态点、选中渲染 `TurnBlocks`/`PlanPanel`/`UsageBar` 并按 `ownerSessionId` 订流、离开/卸载立即 abort(D46)、零写操作(D44)、「回所属对话 ↗」调 `openSession`
  stop.spec.ts           D59 acp_chat_stop:在途停止(本地 aborted、cancel、进程退出、注册表不动)/ 停后重连 / 无在途 stopped:false / role / 后台 job 为 killed / 重连窗口 / steer 说明指向
  engine.spec.ts         --agent-engine 辅助函数与两条 spawn 路径的 argv
  job-wait-gate.spec.ts  D22 门:decideJobWait 纯函数、allowChatJobWait 开关、真实 ToolRuntime 派发
  turn-log.spec.ts       按轮日志单元(追加/读/截断/容错/裁剪/删除/写失败)
  panel.spec.ts          面板 host 半 Remote 方法;client.spec.tsx 面板浏览器半(jsdom);panel-time.spec.ts / panel-chrome.spec.tsx 共享时间与视觉原语(D47);team-view.spec.ts 团队派工纯函数(五态/跨 owner/截断/互斥分流,D47);preset-fallback.spec.ts 启动窗口期 Dispatcher 回落检出与切回(D60)
  d85-composer.spec.tsx / d85-panel-chat.spec.ts / d86-settings-nav.spec.tsx   D85/D86:输入框分态与提交锁、冷会话安全拒绝、D44 只读边界、steer 叙事块;面板 send/steer Remote(D44 ownedChat、D6 单飞、job 首行、JOB_OWNER_NOT_LIVE 不降级);设置入口 ghost 与自动展开定位
  d89-direct-chat-host.spec.ts / d89-direct-chat-client.spec.tsx   D89:`start` Remote(D44 requireSessionId、backend/role 互斥、`direct` 写入注册表)、`send` 的 `notifyOwner`(直聊默认 false 不挂 job、已派工默认 true 不变)、引导页入口与「直聊」标签、chatEqual
  d93-direct-chat-audit-host.spec.ts / d93-direct-chat-audit-client.spec.tsx   D93:直聊标记跨重启、无工作区回落家目录、设置变更中拒发;引导卡菜单关闭零调用、起始页签重挂载单次启动、双击单次启动
  d97-acp-entry.spec.tsx   D97(1.9.3 修订):挂真实 client 入口并监听失败 fiber;断言不注册 `sidebar.session.action` 按钮、仅保留 ⌘⌥A 切换快捷键(冲突只警告、缺 layout/uiWorkspace 不注册、默认键过 rc.5 保留规则且不与 rc.5 桌面默认键重叠)
  d99-companion-mcp.spec.ts / d99-companion-mcp-gateway.spec.ts   D99:伴随直聊按需读取主会话 MCP 全链路——Bridge 安全面(`Host`/`Origin`/`OPTIONS`/查询串/`timingSafeEqual`/单飞/超时/`ELECTRON_RUN_AS_NODE=1`)、只读白名单清洗(`request/header`/`agent/inbox/spliced` 剔除、UTF-8 12 KiB 码点安全截断、随机 nonce 围栏、严拒 `sessionId` 入参、已删/已归档拒读、revision 缓存)、池生命周期(伴随挂/工作台无主与派工不挂、重连吊销旧令牌、释放吊销、MCP `-32602` 同进程回退、静默忽略检测)与真实 Gateway 非 owner Peer 拒建伴随直聊
  d100-bot-group-store.spec.ts / d100-group-bridge-pool.spec.ts / d100-workbench-ui.spec.tsx   D100:纯 ACP 工作台全链路——真实磁盘 `BotMemoryStore`(分区 8 KiB 不挤用户规则 + 来源标记 + 路径穿越防线)与 `GroupRoomLog`(截断/上限/指针)、`room-mentions.ts`（零 Node 依赖共享 `@` 解析：围栏/行内代码/引号/`>` 引用块/`@路径` 1:1 遮蔽 + 句首未知 `@` 拒发 + 土耳其语 `İ` 索引安全）、协议原生 `resource` + `instructions` + `list_group_peers.description` + Codex `developerInstructions`/`thread/inject_items`、主 Bot 五态路由(空闲释放可重连=可用)、`@` 运行中 steer 与不支持回退、单 Bot 停止(`workbenchStopChat`)与乐观 `revision` 版本锁、单点重试(含原帖已成功拒重)、注册表逐条坏记录容错、旧注册表逐字节兼容、D44/D96 有主会话禁入组且组令牌拒读主会话、以及客户端 UI 轻量回复行/单展开+`Esc` 归焦/无重复正文/`回复:▾` 单控件/`↩` 按现名快捷回复/`@` 不误发/运行态摘要与隐私提示
  d101-frontend-192a.spec.tsx   1.9.2-A 纯前端回归——「Bot 群组」改名与 ⌘⌥A 别名、D101-F 左列净化（零渲染带 `ownerSessionId` 会话）/组树折叠卸载与 `localStorage`/搜索与 `<组名> › <Bot 名>` 面包屑/窄栏 `--dsh-frame-leading-clearance`/空壳折叠「其他」、D101-B 候选仅列未入组 Bot + 转 Bot 链接 + 长期记忆只读、D101-D 消息 14px/400/24px 与 736px 正文列 + 2 块收起态、D101-E 展开隐藏实时摘要与 `invoke_subagent` 角色标题、空组创建与无主 Bot 报错含「去设置」直达、以及 DSH 对齐连续对话流（零 `EarlierHistory`/初始落底/上滚停跟+回到最新/50 轮单展开）
  d101-links-ux.spec.tsx   D101-G + F01/F02:工作台文件链接——`file://` 改写、`MarkdownDelegateProvider` 懒加载、`workbenchReadFile` 只读 RPC(符号链接逃逸/二进制/256 KiB 上限)、右键菜单项、后端未登录的就地登录指引、发帖即出「正在唤醒」占位卡
  d101-shared-domain.spec.ts / d101-shared-domain-ui.spec.tsx   D101-B/C/F:群组共享域与多组专属会话——同 Bot 多组分配独立 `chatId` 并发 `@` 不撞单飞且跨组同步 `MEMORY.md`、工作事项四态前置校验/乐观锁/软删/人工清除/单轮限流、每成员独立黑板整板覆写/6 KiB 硬拒/拒目标参数、零队友唤醒与两层防注入边界、owner-only RPC 鉴权、`SharedDomainPanel` 纯只读不变量(零表单控件)/`blocked` 置顶/折叠卸载/二次确认逃生口与 `RoomActivityChips`
  d103-room-cards-virtual.spec.tsx / d103-group-session-sync.spec.ts / d103-domain-and-persistence.spec.tsx / d103-batch2.spec.tsx   D103 (1.9.3):群房间 ≤5 行结论卡（首段摘要 + 交付物文件栏 + 单展开 ≤1 + `Esc` 归焦）、用户长帖 ≥3 行折叠、`@tanstack/react-virtual` 视口外真卸载 + 动态阅读空间上 1/3 落点与流式静止、打开完整会话严格进群专属会话且 `workbenchSend` 双向同步群日志、追问忘 `@` 隐式路由与在途插话、共享域右栏真实规模 ≤4 行任务总览（去文字状态标/单行 `+1`/点击展开）+ 黑板去裸 `## 结论` + 左列静默闲置点、`MainMonitor` 选中态与草稿持久化、Bot 级 `model`/`effort` 三级优先级与弹窗选择、D101-G 家目录预览与四分拆报错、后端感知 Group MCP 工具名 + 3 条长期记忆规则 + 静默 `unknown tool` 行、以及统一纯文本用户气泡 + 气泡外标签（含全部 16 组变异守卫）
  d104-handoff.spec.tsx / d105-conversation-flow.spec.tsx / d106-bot-fork.spec.tsx / d107-focus-direct.spec.tsx / d108-tiered-board.spec.ts   D104–D109 (1.9.4):一键交接确认与受阻任务卡联动（含宿主归属防注入校验）、对话视角流重构（多行运行过程窗、完整会话过程展开/正文折叠、输入底栏上下文条、`FlowTurnRail`、工具写入交付物、句首路由 `@` 剥离、看板右栏与流式宽、MCP 审计 6 项修复）、单组归属与跨组 Fork 克隆 + 允许同名 `@` 消歧 + 30m 保活与同组顺延、专注直聊视图（`focusChatId` + 10 轮直聊折叠条 + 零私聊文案 + 首次入组隐私弹窗 + S3 确定性头像与零空闲角标 + R1 右侧栏主次与 Markdown `**` 清洗）、以及分层群组黑板 `boards/<chatId>.json` v2 与分层长期记忆 `memory.json` v2（旧 `.md` 迁移、增量写入与污渍拦截、3 块 `resource` 注入、Rule #4/#5 与 `inputSchema` 守卫）
  check-client-style.spec.ts   D88 静态 lint:`scripts/check-client-style.mjs` 拦 `src/client/**` 的 `' · '` 字面量与裸 `fontSize` 数字(需走 FONT_SIZE_* token 或 SECONDARY_ROW_TEXT_STYLE),CI 与 prepack 都跑
  mock-codex-server.ts   Codex app-server mock(D25;无 SDK,会话表落文件支持 thread/resume)
  mock-acp-server.ts     扩展了 session/load 的 mock;会话表落文件以支持跨进程重连(D9/D12),写入为临时文件 + 原子改名,`MOCK_STORE_HOLD` 可把写入停在半途(D68)
  mock-store.spec.ts     D68:写入方停在会话表写入半途时,兄弟 mock 进程照常启动、会话表完整(workflow.spec 全量偶发红的回归)
  fixtures/  helpers/    loader 夹具与测试辅助
lib/            tsc 产物(gitignored)
```

## Commands

```sh
pnpm install     # node >= 24;pnpm-workspace.yaml 的 allowBuilds 若仍是占位文本会报错,改为 true/false 后重试
pnpm build       # tsc -p tsconfig.json → lib/ 与 lib/types/
pnpm test        # vitest run;pnpm 依赖预检失败时直接 ./node_modules/.bin/vitest run
```

发布走 `scripts/release.mjs`(每个子命令一个门槛,红了就停,绝不重跑、不挪 tag):`token` → `preflight` → `ci` → `skipped` → `tag <ver>` → `npm <ver>` → `verify <ver>` → `index <ver>` → `releases <ver>`;也可用 `pnpm release:<step>`。**每版发布前 `CHANGELOG.md` 必须先有该版本的段**(加了/修了/改了,用户视角,不写提交号)——`releases` 步用它建 GitHub Release,缺段即红;GitHub Releases 是用户唯一能看到版本说明的地方(市场索引格式没有说明字段)。`verify` 用 `RELEASE_MARKERS` / `RELEASE_ABSENT`(JSON:`{"lib/x.js":"text"}`)声明本版必须包含 / 必须移除的标志。**什么够格发一版、版本号怎么升、多久发一次——见 [docs/RELEASE-POLICY.md](docs/RELEASE-POLICY.md)**(用户裁定 2026-12-04);判断性部分见用户级 skill `release-dsh-plugin`。**发版是用户的决定**:lead 备齐 CHANGELOG 段 + 全套绿 + 真机验证后问用户,不自作主张。

### 期望测试基线

- 全绿时的期望回归面为各套件用例之和，当前 **193 文件、1837 例**：`backend-compatibility.spec.ts` 35 + `backend-verification.spec.ts` 28 + `check-client-style.spec.ts` 4 + `client.spec.tsx` 258 + `connection-codex.spec.ts` 59 + `connection.spec.ts` 75 + `d100-bot-group-store.spec.ts` 8 + `d100-group-bridge-pool.spec.ts` 13 + `d100-workbench-ui.spec.tsx` 11 + `d101-frontend-192a.spec.tsx` 8 + `d101-links-ux.spec.tsx` 8 + `d101-shared-domain-ui.spec.tsx` 2 + `d101-shared-domain.spec.ts` 10 + `d103-batch2.spec.tsx` 7 + `d103-domain-and-persistence.spec.tsx` 5 + `d103-group-session-sync.spec.ts` 3 + `d103-room-cards-virtual.spec.tsx` 7 + `d104-handoff.spec.tsx` 8 + `d105-conversation-flow.spec.tsx` 6 + `d106-bot-fork.spec.tsx` 4 + `d107-focus-direct.spec.tsx` 5 + `d108-tiered-board.spec.ts` 9 + `d109-round2.spec.tsx` 16 + `d111-1941-fixes.spec.tsx` 6 + `d112-stage1-bugs.spec.tsx` 3 + `d112-stage3-taste.spec.tsx` 4 + `d113-fixes.spec.tsx` 7 + `d113-host-fixes.spec.ts` 5 + `d114-198-display.spec.tsx` 4 + `d116-handoff-redo.spec.tsx` 19 + `d117-phase3a.spec.tsx` 7 + `d117-phase3b.spec.ts` 5 + `d119-custom-backend-readiness.spec.ts` 7 + `d119-phase1.spec.ts` 9 + `d119-phase2-gates.spec.ts` 4 + `d119-phase2-variants.spec.ts` 5 + `d119-phase25-presets.spec.ts` 3 + `d119-phase3-ui.spec.tsx` 4 + `d119-phase35-decisions.spec.tsx` 5 + `d119-phase36-live-card.spec.tsx` 2 + `d123-b1-direct-images.spec.tsx` 3 + `d123-d3-file-attachments-ui.spec.tsx` 1 + `d123-d3-file-attachments.spec.ts` 3 + `d123-d4-d5-handoff-cluster.spec.tsx` 2 + `d123-h1-focus-direct-body.spec.tsx` 4 + `d123-h2-options-catalog.spec.ts` 4 + `d123-h2-options-ui.spec.tsx` 1 + `d123-h3-h4-direct-steer-reset.spec.tsx` 2 + `d123-implicit-routing.spec.ts` 6 + `d123-m1-m4-polish.spec.tsx` 2 + `d123-unread-green-dot.spec.tsx` 2 + `d124-multi-card-running.spec.tsx` 5 + `d125-backend-label-dedup.spec.ts` 2 + `d125-backend-readiness-cache.spec.ts` 4 + `d125-backend-readiness-ui.spec.tsx` 2 + `d125-deliverable-bar-nowrap.spec.tsx` 1 + `d125-host-unverified-dispatch.spec.ts` 2 + `d125-unverified-selectable-semver.spec.tsx` 2 + `d127-adaptive-landing.spec.tsx` 3 + `d127-adaptive-member-strip.spec.tsx` 3 + `d127-card-footer-actions.spec.tsx` 2 + `d127-mention-pinyin.spec.tsx` 3 + `d127-promote-full-chat.spec.tsx` 1 + `d130-d1-focus-steer.spec.tsx` 3 + `d130-d1-streaming-dsh.spec.tsx` 2 + `d130-g1-group-steer.spec.tsx` 4 + `d131-chronological-render.spec.tsx` 4 + `d132-structured-handoff.spec.tsx` 4 + `d133-lingee-027.spec.tsx` 4 + `d134-reverify-fixes.spec.tsx` 4 + `d135-direct-user-post.spec.tsx` 3 + `d135-flow-turn-rail-focal.spec.tsx` 2 + `d135-model-scoped-effort.spec.tsx` 2 + `d135-running-card-actions.spec.tsx` 2 + `d135-settled-card-actions.spec.tsx` 2 + `d136-reverify-fixes.spec.tsx` 4 + `d137-running-bot-anchor.spec.tsx` 7 + `d138-handoff-proposal-timing.spec.tsx` 4 + `d139-send-error-diagnostics.spec.tsx` 4 + `d139-start-error-diagnostics.spec.tsx` 3 + `d140-agent-engine-default.spec.ts` 2 + `d141-readiness-needs-login-probe.spec.ts` 3 + `d141-readiness-needs-login-ui.spec.tsx` 2 + `d142-reverify-fixes.spec.tsx` 8 + `d144-running-state-consistency.spec.tsx` 3 + `d145-storage-minimal.spec.ts` 4 + `d146-handoff-conflict.spec.tsx` 2 + `d146-handoff-pingpong.spec.tsx` 2 + `d146-service-restart.spec.tsx` 5 + `d148-group-quota.spec.tsx` 2 + `d149-available-commands.spec.ts` 2 + `d149-codex-model-required.spec.tsx` 3 + `d149-handoff-ux.spec.tsx` 2 + `d149-modal-layout.spec.tsx` 4 + `d149-rail-and-anchor.spec.tsx` 2 + `d146-service-version-mismatch.spec.tsx` 6 + `d147-reverify-fixes.spec.tsx` 4 + `d150-reverify-fixes.spec.tsx` 6 + `d151-ask-user.spec.tsx` 6 + `d152-running-anchor-grouping.spec.tsx` 3 + `d153-attachments-display.spec.tsx` 6 + `d154-historical-thoughts-collapse.spec.tsx` 6 + `d155-reverify-fixes.spec.tsx` 8 + `d156-member-completion-unread.spec.tsx` 5 + `d157-attachment-steer.spec.tsx` 5 + `d158-reverify-fixes.spec.tsx` 7 + `d159-mcp-failure-reduction.spec.ts` 3 + `d160-reverify-fixes.spec.tsx` 6 + `d161-wzx-fixes.spec.tsx` 6 + `d162-optimistic-draft-clear.spec.tsx` 5 + `d163-real-pool-probe.spec.ts` 1 + `d163-reverify-fixes.spec.tsx` 3 + `d164-join-group-host.spec.ts` 3 + `d164-join-group-ui.spec.tsx` 3 + `d166-long-reply-truncation.spec.tsx` 9 + `d168-queued-steer-fallback.spec.tsx` 8 + `d169-reverify-fixes.spec.tsx` 8 + `d171-client-guards.spec.tsx` 8 + `d171-steer-probe.spec.ts` 7 + `d173-client-steer-states.spec.tsx` 7 + `d173-post-first-steer.spec.ts` 12 + `d174-handoff-approval-policy.spec.tsx` 5 + `d175-reverify-fixes.spec.tsx` 5 + `d176-reverify-fixes.spec.ts` 7 + `d178-promote-acp-session.spec.tsx` 4 + `d179-reverify-fixes.spec.tsx` 4 + `d181-owner-bot-group-domain.spec.tsx` 4 + `d182-unconditional-auto-handoff.spec.tsx` 5 + `d183-reverify-fixes.spec.tsx` 5 + `d185-handoff-checkpoint-reset.spec.tsx` 5 + `d186-group-hops-and-roundtrip.spec.tsx` 9 + `d189-shared-domain-evolution.spec.tsx` 8 + `d192-reset-rebinds-bot-backend.spec.ts` 6 + `d195-window-drag-and-resizable-panes.spec.tsx` 8 + `d199-auto-all-and-unlimited-hops.spec.tsx` 8 + `d202-remove-keyword-risk-blocking.spec.tsx` 3 + `d204-dismiss-attention-and-stable-header.spec.tsx` 10 + `d206-codex-mcp-and-steer.spec.ts` 9 + `d208-codex-resume-instructions.spec.ts` 7 + `d209-codex-images-files-steer.spec.ts` 6 + `d210-relay-chains-and-auto-handoff-denoise.spec.tsx` 7 + `d211-completed-anchor-and-folded-boards.spec.tsx` 12 + `d85-composer.spec.tsx` 4 + `d85-panel-chat.spec.ts` 7 + `d86-settings-nav.spec.tsx` 3 + `d89-direct-chat-client.spec.tsx` 7 + `d89-direct-chat-host.spec.ts` 6 + `d93-direct-chat-audit-client.spec.tsx` 3 + `d93-direct-chat-audit-host.spec.ts` 3 + `d95-default-backend.spec.ts` 3 + `d96-workbench-gateway.spec.ts` 6 + `d97-acp-entry.spec.tsx` 7 + `d99-companion-mcp-gateway.spec.ts` 2 + `d99-companion-mcp.spec.ts` 5 + `dispatch-card.spec.ts` 4 + `dispatcher-preset.spec.ts` 17 + `engine.spec.ts` 22 + `failure-class.spec.ts` 6 + `job-wait-gate.spec.ts` 16 + `jobs.spec.ts` 12 + `live-buffer.spec.ts` 5 + `live-gateway-consumer.spec.ts` 2 + `live-gateway.spec.ts` 2 + `live-settings.spec.ts` 18 + `main-monitor.spec.tsx` 16 + `mock-store.spec.ts` 1 + `panel-chrome.spec.tsx` 3 + `panel-time.spec.ts` 7 + `panel.spec.ts` 37 + `perf-d77-batch2.spec.tsx` 6 + `perf-d77.spec.tsx` 4 + `pool.spec.ts` 111 + `preset-fallback.spec.ts` 6 + `profile-settings.spec.tsx` 7 + `role-cwd.spec.ts` 6 + `role-instance-client.spec.tsx` 5 + `role-instance.spec.ts` 5 + `skill-docs.spec.ts` 5 + `steer.spec.ts` 7 + `stop.spec.ts` 7 + `subagent-acp.spec.ts` 68 + `surface-d79.spec.tsx` 4 + `team-prompt.spec.ts` 6 + `team-view.spec.ts` 8 + `team.spec.ts` 38 + `tool-view.spec.tsx` 11 + `tools.spec.ts` 61 + `turn-events.spec.ts` 27 + `turn-log.spec.ts` 30 + `turn-status.spec.tsx` 11 + `usage.spec.ts` 8 + `workflow-log.spec.ts` 8 + `workflow.spec.ts` 24;新套件落地时在此登记。
- **性能 DOM 验收双口径（D113）**：后续所有工作台真实浏览器性能验收必须**同时报「虚拟流内 DOM」与「工作台总 DOM（含左列 / 导航轨 / 右栏）」**两个数字，不得仅报虚拟流子容器节点数。




- D8 豁免已恢复为条件运行:官方 checkout(默认按 `~/Developer/open-source-projects/deepseek-harness` 探测,可用环境变量 `DSH_OFFICIAL_CHECKOUT` 覆盖)在场时全绿、`pnpm test` 退出码 0;缺席时该 24 例自动跳过,其余仍须全绿。
- 测试同时验证 lib/ 与源码行为前先 `pnpm build`,保证 lib/ 不是陈旧产物。

## Conventions

- ESM(`"type": "module"`)。相对导入写 `.js` 后缀(NodeNext);跨包引用一律用包名。TypeScript `strict` + `noImplicitAny` + `verbatimModuleSyntax` + `isolatedModules`。
- **仅命名导出**:默认导出会丢 loader 元数据(index.ts 头注引官方 postmortem 0001)。
- schemastery `~3.19.0`（D42，2026-11-26 实测）：3.18.5 与 3.19.0 均无 `.optional()`。可选字段直接用 `z.string()`，缺省时结果中没有该键。必填用 `.required()`，缺省值用 `.default(...)`。主插件与 Dispatcher 的对象 schema 都保留未知键。需要热更新的字段可用 `.default(...).volatile()`，解析后的值通过 `.get()` 读取。
- 新增 Config 字段时先判断重载是否会释放池。能安全实时应用时，用 volatile 引用并将需要重注册的消费者放在独立子作用域；否则保留普通字段。
- 模块头 JSDoc:一段话讲清契约与边界,`@module` 标识;公共导出与 Config 字段补简明 JSDoc。
- 注释直接、具体:不重述代码、不写推理过程;命令、路径、报错保留原文。
- 凭据走 Config `env` 显式叠加,父进程环境先经官方清洗逻辑;不在测试、夹具、文档写入真实 key。
- send 的后台任务模式见 D17:单飞前置检查在 `jobs.start` 之前;job 的取消走 D6 取消条;无 jobs 服务时保持同步语义。
- D22 等待门仅拦本会话运行中 acp-chat 的 `job_output wait:true`，`stopping` 放行。工具说明允许用宿主的 `wait_agent` 等 inbox 通知或用户插话；完成后按 D17 读结果。
- 池语义固定,改动需先修订 D6:每会话单飞(在途时拒绝新 send,不排队);协议级 `session/load` 拒绝且能认出会话不存在(或未声明 loadSession)，或当前池实例同一 chat 连续 3 条 `error` 后的下一次 send，才降级新会话，分别注记固定短语 `remote session lost, started fresh` 与 `remote session failed repeatedly, started fresh`;后者计数仅在内存中保存，重启重新累计，注册表不存此状态;其余重连失败(含原因不明的 load 拒绝)报错且注册表不动;空闲释放只关进程、注册表保留;注册表写 = 临时文件 + 原子改名;取消 = 本地立即结算 `aborted` + 尽力 `session/cancel` + 作废连接(error 轮同样作废)。
- D46 的流式内容与帧只在内存保留；结算后由原有 D18 日志接替。
- 按轮日志(D18)是诊断镜像不是状态:写失败只经 `onWarn` 告警、绝不改变轮结果;写前复查注册表里会话还在(purge 后不得复活);`purge` 连日志文件一起删;steer 不记。注册表结构不因日志而改。
- 面板详情页签是资源地址页签(`dsh-resource://acp-resume-chat/<chatId>`),不注册 resource provider;身份只能放地址里(官方不持久化导航参数)。
- kiro 侧会话随 new/load 积累(D10):面板 `⋯` 的「删除(含远端会话)」一步删远端+本地,仅在后端声明 `session/delete` 时出现(D54);`acp_chat_close` 的工具说明保留手动清理提示,且**本工具永不删远端**。只停当前轮用 `acp_chat_stop`(D59),它同样释放进程、保留注册表。kiro 3.8.0 对已删会话 `session/load` 会悄悄新建空会话——这是远端删除必须与本地绑定的原因(D6 修订)。
- 新决策写进 DECISIONS.md(既有条目就地更新并注日期);修订行为前先查是否触碰既有 D 编号。
- 文档与提交信息用中文;IMPLEMENTATION-PLAN.md 的步骤状态(☐/◐/☑)随对应提交更新。
- 动 `src/` 前先看 `git status` 与 IMPLEMENTATION-PLAN.md:实施步骤可能在途且有未提交改动,勿覆盖。

## Editing these instructions

AGENTS.md 是协作规则的唯一事实源;改规则时同步核对 README.md / DESIGN.md / DECISIONS.md 的对应表述,绿色回归面数字变化时更新「期望测试基线」。
