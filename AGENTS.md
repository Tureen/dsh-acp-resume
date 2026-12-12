# AGENTS.md

dsh-acp-resume 是 DeepSeek Harness 的可续聊 ACP 子代理后端:`@deepseek-ai/dsh-subagent-acp@0.2.2-rc.3` 的独立兄弟包,完整保留官方 one-shot(一次性)委派行为(仅 D11 明载的 ask 权限决策与 ENOENT 指引例外),新增持久会话池——进程保活、远端会话号落盘、进程死后经 `session/load` 重连。改架构前读 [DESIGN.md](DESIGN.md);决策按编号引用 [DECISIONS.md](DECISIONS.md);当前进度与验收状态见 [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md);**动手前先读 [docs/LESSONS.md](docs/LESSONS.md)**——按主题索引的宿主约束、测试边界、并行合并与发布踩坑,每条带「违反会怎样」与证据。

## 基线与隔离(硬约束)

- DSH peer 依赖全部 `~0.2.2-rc.5`、Cordis peer `~4.1.0`(D2,2026-11-19 随 App 升 rc.5);`src/run.ts` 的 one-shot 基线仍对照 `dsh-subagent-acp@0.2.2-rc.3`(rc.5 的官方 `run.ts` 与之逐字相同);DSH App 升级时同步重装 peer 并跑全量回归。
- 本包 provider 注册名 `acp-resume`,永不触碰官方 `acp` provider 与现有 kiro 链路(D1)。
- `src/run.ts` 保持官方源码逐字基线，只有 D11 明确记录的 `permission: ask` 权限决策器和 ENOENT 固定指引例外；禁止为消重而重构。`src/connection.ts` 是池专用姊妹实现,约 200 行受控重复是刻意选择,不是待清理债务。
- 42 个官方协议面用例是 one-shot 行为的不回归门槛;真实子进程类 24 例依赖官方 checkout 的 `spawn.ts`(npm 分发包不含),checkout 在场时运行、缺席时自动跳过(D8),跳过属预期,不是待修缺陷。
- 官方源码只读对照:`<官方 checkout>`(默认按 `~/Developer/open-source-projects/deepseek-harness` 探测,可用环境变量 `DSH_OFFICIAL_CHECKOUT` 覆盖),pin `ff6db9df9f37db545e8b124b9043269f17256a34`(master 的 0.2.2-rc.3 状态)。

## Repository layout

```
src/
  index.ts       插件入口:Config(全字段见 README「配置」;`roles` 默认 true、`workflow` 默认 false,`roles: false` + `workflow: true` 加载即报错,D33)+ provider 与工具注册；按命令识别 ACP 强度项并校验档位(D40)
  settings-rules.ts D45/D48:共享前置校验文案与后端强度值域/优先级解析。主 Config 的 defaultBackend、roles、workflow、allowChatJobWait、allowUnverifiedBackends、idleTimeoutMs、probeTimeoutMs、backendDefaults 为 volatile。工具注册子作用域独立于 ACP 池。
  backend-compatibility.ts D31/D51/D52:CLI 版本范围(**只有下限、不设上限**——下限是实测版本,用户升级 CLI 不该被标未验证;唯一例外是 Kiro V2 的 2.x 窗口 <2.38.0)、自定义 CLI 单行版本解析与 `backendSteerModeFor`(kiro-cli → ext 无版本门、agy ≥1.5.0 → prompt-handoff、其余 unknown)；`pnpm check:compatibility` 校验生成文档
  backend-status.ts / backend-readiness.ts / backend-verification.ts D31/D41/D43/D52:子作用域在每轮检测读取 volatile 超时预算；区分超时与握手失败；`versionProbeArgv` 对解释器包装后端探 `[interpreter, script, '--version']` 绝不退回裸解释器版本;D95:`newChatDefault()` 只读给出新建默认(固定的 `defaultBackend`,否则自动默认),`MISSING_KIRO_FALLBACK_ORDER` 同时供选路与工具说明。共享状态、启动版本探测、无会话验证与派工准入；模型与强度的探测报告独立于派工选择
  command-not-found.ts 固定 ENOENT 判断与模型侧行动指引(不回显用户配置)
  failure-class.ts D50/F01:宿主侧失败分类(纯函数;`classifyFailure` 守 D50 `quota` 与 `upstream-unavailable`,后者只认实发 `-32603`+`start turn:` 与预留结构化 `data`,不写泛化 503 正则;另导出独立 `isAuthFailure` 识别 ACP `-32000`/`Not logged in`/`kiro-cli login` 等认证失败,不回显原文)
  workbench-file-reader.ts D101-G(1.9.3 修订):工作台只读文本文件读取器(`realpathSync` 校验限制在用户家目录内且含 `.ssh`/`.gnupg`/`.aws`/`.kube`/`.env*`/凭据名等敏感路径显式黑名单防逃逸、相对路径支持回落 Bot `defaultCwd`、拒非普通文件与含 NUL 字节二进制、256 KiB UTF-8 上限、抛出四类结构化 `WorkbenchFileReadError`)
  permission-request.ts `permission: ask` 的 ACP→宿主用户确认映射与 fail-closed 取消
  run.ts         官方 one-shot 驱动(D11 窄例外:ask 权限决策器与 ENOENT 指引;勿重构)
  connection.ts  连接原语:openNew / openLoad({sessionId, cwd, mcpServers})（D99:支持可选 `mcpServers`,仅对 MCP 相关拒绝 `-32602`/`-32601`/`-32603+mcp` 在同一子进程回退 `mcpServers: []` 并经 `onMcpFallback` 回调,认证失败 `-32000` 或会话不存在绝不误回退）/ prompt(第 5 个可选参数 `onEvent` 收结构化事件,经导出的 `acpTurnEvent` 映射,早于 `onText`;ACP v1 的 `null` 映射为未报告,D58;D87 经 `kiroContextUsage` 映射 Kiro `session_info_update._meta.kiro` `context_usage` 并在连接级缓存开会话后下发的 `summarizationThreshold`;细分 `protocol`/`schema`/`transport` 安全诊断,D52)/ steer(默认 `_session/steer`、agy>=1.5.0 走 `prompt-handoff` 代次接力、`<1.5.0` 为 `unsupported`,D51)/ dispose;
                 `initialize` 统一声明 `ACP_CLIENT_CAPABILITIES` (`{ plan: {}, session: { compaction: {} } }`,D58 Step 4),挂 `agentCapabilities` 并轮内/轮外观察 `session_info_update` 暴露 `sessionTitle`;
                 入站 `validateSessionUpdate` 过滤未知/残缺 `session/update` 防 SDK 泄露原始载荷(D52);
                 `modelSelect: session` 时开会话后应用 sessionModel(set_model,回退 set_config_option(model))
                 与 sessionEffort：Kiro effortLevel 核对并有限重试(D34)，agy thought_level 新建/重连各设一次并核对(D40)
  main-context-reader.ts D99:纯只读主会话读取与清洗器——仅经 `ctx.sessionPersistence.stat/open('read')` + `handle.read(0, Number.MAX_SAFE_INTEGER, { signal })`(禁废弃 `snapshotEvents`/`eventAt`),拒绝已删/已归档会话,按 `revision` LRU 缓存(上限 8 会话);按 rc.5 事件类型严格白名单(仅保留人类 `user/message`、`assistant/message` 纯文本块与兼容数组/字符串的 `compaction/summary`,剔除 `request/header`、`system/message`、`developer/message`、`agent/inbox/spliced`、`tool/*` 与思考/附件);12 KiB UTF-8 按码点安全截断 + 随机 16 进制 nonce 围栏 + 结构化 JSON;纯子串搜索无正则 ReDoS;严拒 `sessionId` 入参
  main-context-bridge.ts D99/D100/D101:宿主进程内回环 MCP 桥(`127.0.0.1:0`,懒启、池共享、`disposeAll` 关闭),令牌为判别联合 `{ kind: 'companion', chatId, ownerSessionId } | { kind: 'group', chatId }`——伴随直聊暴露只读 `read_main_session`/`search_main_session`,D100/D101 组成员暴露只读上下文 4 工具 + 共享域 8 工具(`list_tasks`/`create_task`/`update_task`/`delete_task`/`list_boards`/`read_board`/`write_own_board`/`write_own_memory`,单轮限流 2 黑板/2 记忆/8 任务,`companion` 令牌全部 `-32601` 不可见),每次组调用实时校验成员资格并严拒任何带 `ownerSessionId` 的会话,移出/解散即时吊销 `401`;强校验 `Host` 防 DNS rebinding、拒任何 `Origin` 头、仅 `POST /mcp`、256-bit `timingSafeEqual` Bearer 令牌(经 `env` 传 shim 绝不入 argv,且显式注入 `ELECTRON_RUN_AS_NODE=1`),每令牌单飞 + 5s 超时防 DoS;以收到真实鉴权 `initialize` 为可用依据(`isInitialized`)识破静默忽略 `mcpServers` 的后端
  bot-group-store.ts D100/D101/D106/D108/D109:纯 ACP 工作台 BotProfile(含可选 `avatar`/`forkedFrom`,允许同名,单组归属唯一) / GroupRecord / `BotMemoryStore`(`bots/<id>/memory.json` v2 分层存储 + 旧 `MEMORY.md` 自动迁移、8 KiB UTF-8、`userRules` 严格只读、`preference`/`pitfall`/`conclusion` 增量写入拒绝整段覆写与过程日志、`conclusion > 8` 压旧为单行、3 块独立 `resource` 注入与 `versionOf` 同步)/ `GroupRoomLog`(`groups/<id>.jsonl` 仅存指针 `{ chatId, turnSeq }` 与可选 `activities`/`direct`,绝不复制 `blocks`)/ 显式 `@` 与 `explicitMentions` 消歧解析/ 受信任层分层黑板规则 + 长期记忆 5 条规则(含 Rule #4 事件触发时机与 Rule #5 正反例,零具体字数上限) + 1 行整数任务脉冲(`buildGroupTrustedSummary` 零不可信正文)/ 随机 16 字节 hex nonce 围栏 JSON 构造器与组 MCP 响应格式化器
  group-tasks.ts D101-B/C:群组共享工作事项 `groups/<id>/tasks.json`(原子写、`todo|doing|blocked|done` 四态前置强校验、`expectedVersion` 乐观锁、`deleteTask` 软删、`purgeTask` 人工逃生口、`summarizePulse` 纯整数脉冲、`buildDeltaSlice` 唤醒增量、`format*` nonce 围栏 JSON)
  group-boards.ts D101-B/C/D108:每成员独立分层黑板 `groups/<id>/boards/<chatId>.json` v2(旧 `.md` 自动迁移、`current ≤ 1`/`done ≤ 10`/`pitfall ≤ 10`、`write_own_board({ text, kind?, previousSummary? })` 增量写入自动降级旧 `current`、硬拒 `content`/`replace`/`entries`/目标参数/>500 字/原始日志、`clear` 人工逃生口、`format*` nonce 围栏 JSON)
  mcp-main-session-shim.ts D99:零依赖无状态 stdio→HTTP JSON-RPC 转发 shim(编译至 `lib/mcp-main-session-shim.js`),`fetch` 带 10s 超时(`AbortSignal.timeout`),`stdin` 关闭即退出;非 2xx 响应精确关联原请求 `id`(不透传 `id: null`),捕获 `stdout` EPIPE 静默退出
  openAcpAdmin  D54(同在 connection.ts):只握手、`permission: 'reject'`、不分配会话,暴露 listSessions(cwd)/deleteSession(id);所有握手中记录 `remoteDelete: 'supported'`(声明了 session/delete 才有)与 `agentCapabilities`(D58 Step 4)
  codex-approval.ts Codex 审批策略与 ask 桥(D25/D91/D92:命令与文件改动审批回 `{ decision }`,`item/permissions/requestApproval` 回 `{ permissions, scope: 'turn' }`(允许只授予所请求的,其余授予空集,不提供 cancel)与 `mcpServer/elicitation/request` 回 `{ action, content, _meta }`;复用 userQuestionPermissionResolver,支持空表单/单选枚举/单布尔/URL 模式,不支持的复杂表单 fail-closed 回 decline,无桥/中止回 cancel)
  connection-codex.ts Codex app-server 私有协议连接层(D25;与 AcpConnection 同形状,自带 JSON-RPC 行传输,不用 ACP SDK)
  chat-options.ts / acp-reported-settings.ts D41/D44:会话可选模型和强度的只读结构及解析；从 ACP 回复与配置更新读取后端报告的模型、展示名和强度
  turn-events.ts   D58/D87:协议无关的 `TurnEvent` 判别联合(seq 每轮从 1;`usage` 分支嵌套 `TurnUsage` 判别联合:tokens 模式 `kind?: 'tokens'` 兼容旧日志、percent 模式 `kind: 'percent'` 承接 Kiro 百分比与可选阈值,绝不伪造 token 数)与 `TurnTimeline` 折叠(相邻文本拼接、`tool_update` 按 `toolCallId` 原位合并、`content`/`locations` 整体替换、计划整体替换与按 planId 移除、用量保留原始最新值、压缩摘要替换与分块追加、内存上限);`tool` 块带 `startedAt`/`endedAt`(epoch ms);`thought` 块同样带可选 `startedAt`/`endedAt`,下一个块新建时或 `settle(at)` 结算时结束(D59);`content` 入块限 16K 字符(`capToolContent`,字符串留尾部),`rawInput`/`rawOutput` 经 `capRawValue` 按字段限 4K(图片/blob 换引用,整体 >16K 折叠);`TextTruncation = true | 'head' | 'tail'`(时间线留尾、日志留头);`deliverEvent` 隔离观察者异常;D62:`snapshot()` 未变块复用上次副本(同进程有效,跨 Gateway 无效);D75:工具 / 内容块正文共用 `BODY_BUDGET_CHARS`(2M 字符),超出按最后变化从旧到新省略输出(`elidedTool`,头留着)或丢内容块,`HEAVY_BLOCK_MAX` 512 只限头的个数,快照带 `omitted` 计数
  live-buffer.ts   D46/D58:有查看者时才存在,引用池的 `TurnTimeline`,`touch()` 后按 150 ms 节流出快照帧(`blocks` + 兼容字段 `text`=所有 text 块拼接的末 64 KiB UTF-8,Step 2 删);共享攒批计时器。
  pool.ts        D54:`remove(chatId, { remote? })` 顺序固定 释放进程→admin 连接 session/list 确认→session/delete→删本地,任一步失败本地全留;`PooledChatInfo.remoteDelete` 内存投影不落盘;D93:注册表条目可选 `direct: true`(`start({ direct })` 同次写入、`markDirect` 补写、`isDirect` 读),`assertSendable` 与 `send` 一样拒绝设置变更中的会话;D99:可选 `mainContextBridge` 在伴随直聊(`ownerSessionId` 且 `direct: true`)新建/重连时按注册表 `ownerSessionId` 签发令牌并挂 `mcpServers`,仅对 MCP 报错回退并在内存中投影 `mainContextUnavailable`(含 Codex MVP 与超过 `MAIN_CONTEXT_INIT_GRACE_MS` 5s 宽限期或首轮结算后仍未收到 MCP `initialize` 的静默忽略后端,不落盘注册表),`close`/`remove`/空闲释放/重连/池销毁以及 `conn.processDone` 进程异常退出(`SIGKILL`)立即吊销旧令牌;D58 Step 4:`session_info_update` 标题内存投影覆盖 `PooledChatInfo.title`,不改 `registry.json`;D46:按当前轮并列观察文本，最后一个订阅者离开即释放缓冲；D44/D48:存活连接的设置与发送互斥，已释放会话支持从同后端活连接/后端内存缓存读取选项并记录内存重连覆盖(不落盘，随 purge 清理)，重连按「有效缺省 → 会话覆盖」顺序应用，新建与重连动态读取 volatile `backendDefaults`；D41 只读投影存活连接的最近设置报告；持久会话池:start/send/steer/stopTurn/close(D59:`stopTurn` 经 `close` 复用从 `release` 抽出的 `cancelInFlight`,无在途轮回 `stopped: false`)、空闲释放、注册表原子落盘、重连与降级;轮结算与重连事件写按轮日志;D27 角色:sendByRole / startForRole / releaseRole 与自动供给
  dispatcher-preset.ts D37/D38:独立全局声明插件；dispatcherTools 六项开关（readOnlyFs 含 skill）控制子行、description 与工具指引，dispatcherPrompt 追加或替换 persona 的调度规则；声明热更新与 ACP 池隔离
  team-prompt.ts D36:在 Dispatcher 实际绑定且本步团队工具可用时注入角色转述规则
  team-config.ts D27/D57:读工作区 .agents/acp-team.yml(向上至多 3 层;D57:另有 `.agents/acp-teams/<name>.yml` 多团队,`findTeamWorkspace` 单锚点、逐文件独立校验坏文件不拖垮、告警按 (path,error) 去重),角色蓝图 + 模板的解析与校验;不可用时 onWarn 并视为无配置
  usage.ts       D28:后端额度统一结构与缓存(5 分钟，失败 1 分钟，过期先回旧值后台刷新、按后端单飞);Codex 只读 account/read + account/rateLimits/read
  roster.ts      D27/D57/D90:按 ownerSessionId 隔离的花名册(键为 `(team, role, instance)` → chatId),持久化在注册表 rosters 节;D57:`team?` 可选字段,default 写盘省略、旧记录读作 default;D90:`instance?` 可选字段,缺省写盘省略、旧单实例注册表逐字节兼容;同名角色可跨队、跨实例并行
  team-view.ts   D47/D57:纯函数团队视图投影(从既有花名册与缓存轮日志派生内存可选 `role?`/`team?`/`latestTurn?`、五态分类排序、按 owner 互斥分流与按 `activeTeam` 过滤;零新存储、零额外磁盘 IO)
  workflow-engine.ts D27:按模板执行工作流(parallel 部分容错、{param}/{stepId} 注入、merge 两模式),无状态;可选观察者;D65-B:可选整次运行一个 `cwd`,作为 D64 role cwd 交给每个角色派工(含合并角色),已绑定别处的角色按成员失败
  workflow-log.ts D29:按会话的工作流运行日志 workflows/<ownerSessionId>.jsonl(run-start + run-end 摘要，不存原文与 params;同 D18 纪律)
  workflow-record.ts D27:向调用会话写官方 tool-workflow/* 四种进度记录(仅顶层调用;写失败告警一次后停写)
  turn-log.ts    按轮日志 `turns/<chatId>.jsonl`(追加、截断、裁剪、容错读、删除;写失败只告警,D18);D58 可选 `blocks`(二进制换成 `*-ref`)/`blocksTruncated`/`plan`/`usage`,块按序装入至整行 128 KiB,纯文本且等于 `output` 的轮不存块;D75:放不下时先省略最旧调用的输出、再去其输入,最后才整块丢,带 `blocksOmitted` 计数
  panel.ts       D46:watch 是按 chatId 存在性校验的只读 Remote 流，支持取消。D44:close/purge/chatOptions/setChatModel/setChatEffort/send/steer 核对 seat sessionId 与 owner;D54:`purge(chatId, sessionId, remote?)` 第三参数可选,旧客户端行为不变;D57:新增 `teamState(sessionId)` / `setTeam(sessionId, teamId)`(走 D44 `requireSessionId`)并保留旧 `teamRoles`;D60:新增 `presetStatus(sessionId)` / `restoreDispatcher(sessionId)` 检出启动窗口期 Dispatcher 回落并复用 DSH `agentPresets.select` 一键切回;D85/D89/D94:新增 `start(sessionId, { backend?, role? })`(D44 `requireSessionId`,新建会话经 `pool.start({ direct })` / `pool.markDirect` 写入注册表可选字段 `direct: true`(D93,重启后仍是直聊),在 `list()`/`turns()` 投影 `direct: true`;无工作区回落 `os.homedir()`,不用 `process.cwd()`)与 `send(chatId, message, sessionId?, notifyOwner?)`(D94 统一默认 `false` 直调 `pool.send` 不挂 job、冷/空白主会话均可聊,`permission: ask` 活会话桥接/冷会话 fail-closed;仅显式 `notifyOwner: true` 时挂独立 `kind: 'acp-user-chat'` 同步 job、标签前缀 `[用户主动对话·仅同步]` + 非派工行为边界首行,冷会话诚实拒不降级)。面板 host 半:`acpResume/list|start|send|steer|close|purge|turns|turn|usage|workflows|backends|checkBackends|teamRoles|teamState|setTeam|presetStatus|restoreDispatcher`；状态只读，手动重查复用启动检测(D31)；另有独立的 `acpResumeInfo/features` 返回开关和创建工具名(D35)，关闭持久会话时仍可读
  preset-fallback.ts D60:纯函数 `detectPresetFallback` + 宿主读/切回封装,识别 `restoreBlank` 回落(投影分歧或日志从 `acp-dispatcher` 切到默认 preset)并复用 `agentPresets.select` 一键切回,不自动切换
- `src/client/panel-time.ts` / `panel-chrome.tsx`（D47/D55/D79/D84）：全侧栏共享纯时间/耗时格式化与共享视觉原语（统一 10px 卡片外壳 `PanelCard`、`0.5px border-l2` + `--dsw-alias-card-fill` 无 3px 彩色左竖条、引用稳定 `useMarkdownLabels`、`cleanPreview` 与官方组件再导出）；`useInView` 不传 root 的离屏判断，配合 `MarkdownCompactStyle` 里的 `.acp-io-section` 内缩滚动条、`.acp-terminal-body` 换行与 `[data-detail-offscreen]` 暂停规则（列表面板自己注入，不依赖详情页在场）；`shortOwner` 给详情页与卡片悬停的 owner 短标识（去 `session-` 前缀后 8 位，D20 2026-12-02 修订）；D56 的 `[data-dot-still] * { animation: none }` 也在这段 CSS 里，**必须是 `animation: none`，不能改成 `animation-play-state: paused`**（官方 StateDot 挂载时设 `startTime`，在已暂停的祖先下会把动画切回运行且此后不再受 play-state 控制）。
- `src/client/features-source.ts` / `PanelFeatureGate.tsx`（D35）：列表、详情正文和标题共享连接级能力查询，关闭时均不订阅业务数据源。工作流关闭时 `workflows-source.ts` 只在区块打开或手动刷新时读取历史。
- `src/client/ProfileSettings.tsx`（D45/D47/D48/D63-D/1.2.2/D71）：两个官方 ConfigForm、逐字段保存，官方 `DisclosureRow`/`Switch`/`Input`/`Tag`/`Modal(tone="warning")` 控件与首次写回确认；含各后端 `backendDefaults` 直接编辑、自动发现标注、保存前强度校验与清除回落；1.3.2 撤掉误占内置分组的 `plugins.item`，仅经 `registerBundleConfig` 注册 `plugins.bundle.config`（key `dsh-acp-resume`），表单拆成「ACP 会话配置」与「Dispatcher 预设与提示词」两段 `DisclosureRow` 默认收起并带一句话现状摘要；`openPluginBundleSettings` 统一调 `pluginNavigation.openBundle('dsh-acp-resume')` 一步直达。
- `src/client/detail-markdown.tsx` / `markdown-links.tsx`（D47/1.2.2/D101-G）：官方 `MarkdownText`（默认 `variant="body"` 14px 主色，思考块用 `variant="compact"` 13px 弱色）与 `rewriteFileSchemeLinks`（安全改写围栏/行内代码外的 `](file:///...)` 链接）；`AcpMarkdownLinks` 懒加载官方 `MarkdownDelegateProvider`（`try/catch` 兼容旧单测替身）统一拦截文件链接——右侧栏走 `openResource`、工作台左键开 680px 只读 `WorkbenchFilePreviewModal`（`CodeBlock`/`MarkdownText`）、右键弹 `MenuSurface` 上下文菜单（预览/访达/默认应用/复制路径）。
- `src/client/prompt-brief.tsx`（1.2.2/D72/D80）：中性任务书指令块（替代蓝底 `UserMessageBubble`）：收起与展开统一走 `--dsh-content-font-size-secondary`（展开 `DetailMarkdown variant="compact"` + 主色覆写，零字号跳变）；`.acp-prompt-brief .acp-detail-md :not(pre) > code` 以 `(0,2,2)` 权重加固剥离灰底药丸与 `inline-flex`（围栏 `CodeBlock` 不变）、`parsePromptBrief` 保守识别 ≥2 行短键冒号为 `<dl>` 字段清单（普通一句话零改写）、`clipAtBoundary` 词边界截断不砍 commit hash；D80 去掉「展开全文 / 收起全文」二次折叠，点「查看指令」一次展开全部内容并由有界滚窗（`min(360px, 45vh)`、静态上下渐隐、`overscroll-behavior-y: auto`、零 `sticky`）兜底，附一键复制。
- `src/client/live-source.ts`（D46）：仅展开的可见详情正文共享一条流，切走即取消，轮结束刷新原有详情数据源。

- `src/client/ChatSettings.tsx`（D44/D47/D48/D69/D76）：官方 `DisclosureRow` 展开时读取单会话选项（含已释放会话），改完刷新 `ChatsSource` 与 `ChatDetailSource`；1.3.0 从列表卡迁至 `ChatDetail` 固定顶栏下方，D76 收起态统一次阶 13px/24px 字阶并用 DSH 2×2 圆形点分隔 `currentModel` 与 `currentEffort`（零 `·` 字符，图标常量与 `useMemo` 守 D62）；拆分运行中/已释放可改/清单未知/活跃空闲/Codex 五类提示；旧宿主签名不符提示重启。
- `src/client/TeamSection.tsx`（D47/D55/D57/D69/D90）：团队派工视图，1.3.0 起专注派工语义——运行中/报错角色置顶至 `[data-section="running-pinned"]`，已释放角色归入底部 `[data-section="released-chats"]`（带 `[data-role-badge]`），本区仅留活跃非置顶角色与未派空闲角色（有置顶任务且未派角色 >2 时折成「空闲角色 (N)」）；D90 命名实例以 `role` + `<MetaDot />` + `instance` 呈现，且角色一旦已有任意实例（含运行置顶、活跃或已释放）即不再显示未派待命卡；卡片瘦身为 2 行（去掉独立「已释放」行与 `ChatSettings`）；D57 团队切换器保留在 `SectionHeading` aside 位；离屏标 `data-detail-offscreen` 停动画、点挂 `data-dot-still` 静止(D56)。
- `src/client/tool-view.tsx`（D63/D70/D90）：主对话流派工卡（`tool.call.toolview`，send 按前缀注册、`acp_workflow` 固定名，仅在注入 `sidebarRight` 时注册）：单行静态卡、整行统一走 DSH 次阶字号与 24px 行高、`title` 只放固定短动词（`派给` / `正在派工` / `工作流`）、`collapsedContent` 按「限宽省略对象段（带 `instance` 时经零依赖 `meta-dot.tsx` 的 `<MetaDot />` 渲染 `role · instance`） · 2×2 圆点 · `flex: 1` 任务首行」排布、唯一按钮「查看 ↗」打开会话详情或面板；不显示运行状态、不订阅轮询源；会话是否已删除靠共享的一次 `acpResume/list` 读（30 秒内不重读、派工后 2 分钟内查不到不算删除）；文案独立命名空间 `acpResumeToolView`；图标元素首次渲染时才建（模块顶层读取会让缺这两个导出的 primitives 替身整套件加载失败）。
- `src/client/turn-blocks.tsx`（D58 Step 2 / 1.0.1 / 1.2.1 / 1.2.2 / D70 / D73 / D74 / D84 / D101-E）：对齐 DSH 主对话（`ReasoningRow` / `ChatGroupSeat` / `ToolRow` / `ChatView`）的编辑器式时间线——正文恢复官方 `variant="body"` 且与过程块间留 12px 呼吸距（过程↔过程 4px）；1.4.0 按叙事断点（`text`/`compaction`/`content`）切分，连续 ≥2 步思考/工具自动收为 `ProcessGroupRow`（在途 1 行活组头 + 150ms 防频闪驻留，结束后按类别降序取前三不报次数，点开进无框 `min(400px, 50vh)` 有界视窗且在途跟底/已结束从顶静读，单步不套壳，`useStableSegments` 守 D62）；思考块在途默认收成单行（去掉 `autoOpen`，`思考中…` + 最新已完成段落首行 + 右淡出 + `active` 门控微光），手动点开在途尾思考进透明无边框有界视窗（`min(360px, 45vh)`），退尾或结算立即收成 1 行 + 耗时，历史/已结算点开走 22px 缩进 `MarkdownText variant="compact"` 无上限单滚；工具卡完成态静默无绿标，`formatToolRowTitle` 将 `invoke_subagent`（带 `rawInput.Role` 时）映射为「派发子 agent · `<Role>`」(D101-E)，`shortenDisplayPath` 按 `chat.cwd` 相对化并缩写 `~/`，折叠行省略号外 `[data-tool-suffix]` 承载非零退出码与静音灰 `+N -M` Diff 统计（悬停/展开才着色）；D84 展开态彻底对齐 DSH `ToolRow`——执行类统一渲染单张 `<TerminalBlock className="acp-terminal-body">`（命令与输出均 `pre-wrap` 零横滚、224px 输出限高、14px 对称内边距、去重复 shell 参数与冗余 `输出:` 标题、展示层缩写路径而 `copyText` 保留原文，D75 省略输出时走 `background` 仅横幅），通用工具与纯文本输出走单字体 `12px/18px` 纵向栈 `.ioCard`（无冒号标签独占首行 + 2 空格 `JSON.stringify` 正文另起满宽、无 `JsonTree`、展示层缩写路径而 `title` 保留原文、150px 限高 `.acp-io-section` 内缩滚动条、去外层左竖线、零 `sticky`，失败输出置顶）；1.3.1 支持 `initialOpenTools` 与 `onToolToggle` 在运行→结算交接时保持用户手动展开的工具卡；Step 3 富内容项走官方 `DiffBlock` / `TerminalBlock` / `ImageLightbox` / `CodeBlock` / `PathLabel` + `FileTypeIcon`；正文只在展开时挂载；无定时器（除组标题 150ms 防抖逻辑）；D62 `useStableBlocks` + `memo`。
- `src/group-reply-target.ts`（D103 Node 15）：零 `node:*` 依赖的纯函数 `resolveImplicitGroupReplyTarget`，由宿主 `src/pool.ts` 与浏览器 `src/client/GroupRoomView.tsx` 1:1 共享——未带 `@` 的群帖路由给最近一条 `stopReason === 'completed'` 回复的在组成员（跳过报错/中止与已离组成员；空房或尾条是用户帖时回落 `hostChatId`），杜绝预览与实际投递漂移。
- `src/client/room-reply-card.ts`（D103）：零 `node:*` 依赖的纯函数——`extractReplySummary` 提取首个空行前段落作群结论卡不可信展示摘要（首块为裸标题时取下段，永不回灌受信任指令）；`extractReplyFileLinks` 提取围栏代码块外的去重文件链接供单行交付物栏直开只读预览或文件菜单。
- `src/client/conversation-flow.tsx`（1.9.2-A / D101-D / D103）：`ChatDetail` 与 `GroupRoomView` 共用的 DSH 对齐连续对话流与 `@tanstack/react-virtual` 虚拟滚动原语——`VirtualizedFlowList`（`flex: 'none'`、`measureElement` + jsdom `estimateSize` 回退、`overscan: 5`、`paddingEnd: 48`、视口外真卸载）、`useContinuousChatScroll`（打开自动落底、`FOLLOW_THRESHOLD_PX = 24`、上滚停跟、`freezeTail` 展开冻结、顶部翻页 `scrollHeight` 锚点补偿）、底部居中 34×34 圆形浮动 `JumpToBottomButton`（零遮挡）、顶部 `LoadOlderBar`、中性 14px/400/24px `ConversationUserRow`（去「你」顶行、群房间 `≥3` 行 / `>160` 字折为首行 +「查看指令」）、单行 `ConversationTurnHeader` 及 `READING_COLUMN_STYLE`（居中限宽 `736px`）。
- `src/client/bot-avatar.tsx`（D109 S3）：基于 `botId` 的确定性 5×5 对称 SVG 几何头像 + 可选自定义 Emoji 覆盖（`BotProfile.avatar`）+ 2px 切口角标状态点（空闲态零角标 DOM、`still` 守 D56 静态零动画），贯通左列头像排、房间顶栏、流内回复卡、专注直聊、共享域黑板与 `@` 补全浮层。
- `src/client/SharedDomainPanel.tsx`（D101-B/C / D104 / D105 / D107 / D108 / DESIGN-SYSTEM §七）：群组固定右侧只读共享域栏（`GroupRoomView` 外壳常驻挂载，宽屏流式 `clamp(288px, 22vw, 400px)`、`<920px` 自动收至 248px，专注直聊时顶部额外渲染当前 Bot 只读长期记忆）：「群组工作事项」看板按状态分组常驻（去 `T-N` 编号、受阻卡带快捷交接钮、常驻 `⋯`）+「黑板」分层渲染（`近况 / 已完成 / 坑`，段头 `已沉淀/总成员` 计数，零 `<input>`/`<textarea>`）、`⋯` 菜单二次警示弹窗逃生口与 `RoomActivityChips`。
- `src/client/workbench-source.ts` / `WorkbenchModals.tsx` / `GroupRoomView.tsx`（D100 / D101-B / D101-D / D101-E）：Bot 群组客户端状态源（含 `GroupDomainSource`、引用稳定 `reconcileList`、D21 退避、离屏断流 D46）、官方 `Modal` 对话框（`closeLabel` + `data-modal-autofocus` + 关闭焦点归位，`MenuItemButton`/`MenuSurface` 懒加载兼容旧单测替身，Bot 固定 `defaultCwd` 与长期记忆均只读、建组主 Bot 可选支持建空组、候选严格只列未入组 Bot + 「把快速直聊转为 Bot 后加入 →」、入组隐私告知）与单流 Group Room（共用 `conversation-flow.tsx`，736px 居中正文列、回复/运行卡收起态严守 2 块且去掉第 2 行 `replyMetaBar`、展开过程隐藏 `[data-room-live-summary]` 消除重复思考、`⋯` 仅保留「打开完整会话 ↗」、空组双入口引导与缺主 Bot 报错含「去设置」直达、主 Bot 默认承接 + 不可用保留草稿报错、`@` 官方 `MenuSurface` 补全 + `aria-activedescendant` + IME 守卫、`@` 在途成员走 steer、挂载 `SharedDomainPanel` 与 `RoomActivityChips`）。
- `src/client/ChatDetail.tsx`（D18/D30/D46/D47/D49/D58/1.0.1/D65/1.2.1/1.2.2/D69/D70/D74/D76/D100/1.9.2-A）：导出共享 `ChatDetailBody`（支持 `readOnly`、`settings`、`breadcrumb`、`headerAction`、`headerSubbar` 供 `MainMonitor` 复用，零复制）；1.3.0 在非只读模式固定顶栏元信息行下方挂载 `ChatSettings`；D76 统一顶栏元信息行与 `ChatSettings` 走次阶 13px 字阶 + 2×2 圆形点分隔（零 `·` 字符）；1.9.2-A 移除旧版 `EarlierHistory` 与 `FocalTurnCard` 二分，改用共享 `conversation-flow.tsx` 呈现与 DSH 主对话一致的连续时间流（所有轮次连续排布、正文常显、过程按需单展开 ≤1 且收起零挂载、打开自动落底、上滚停跟 + 34×34「回到最新」浮钮、顶部 `LoadOlderBar` 分页、运行→结算无闪烁交接保留展开工具卡）；单滚文档流——仅 `[data-detail-scroll]` 一层竖向滚动；固定非 sticky 顶栏 + 独立 `overflowY: 'auto'`/`isolation: 'isolate'` 正文滚动区。
- `src/client/MainMonitor.tsx`（D65-A/D69/D96/D100/D101-F / DESIGN-SYSTEM）：左侧栏「Bot 群组」打开全宽工作台（`main` key `acp-monitor`）。启用 D100 时左列净化为「Bot 计数摘要 / 搜索框 + `+` 菜单（工作区收进快速直聊子菜单）/ 群组树（组下缩进 18px 单行成员、默认接话行隐去冗余 cwd、折叠卸载并记 `localStorage`）/ 未入组的 Bot / 快速直聊 / 底部折叠其他」，零渲染带 `ownerSessionId` 的派工会话；左列宽 `calc(244px + var(--dsh-frame-leading-clearance, 0px))` 且仅标题行让位；建组/组设置候选列全部可加 Bot（已在别组标「也在『X 组』」并走 `addGroupBot` 分配组专属会话）；点组成员进 Bot 详情走单行 48px 顶栏 +「← 回到 `<组名>`」面包屑；挂载 `WorkbenchFilePreviewModal` 与删除/解散反馈提示；`d100Enabled === false` 时完整保留旧监控台路径。复用 `ChatDetailBody`；离开工作台立即断开实时查看（D46）。
- `src/client/turn-status.tsx`（D58 Step 4 + 三审修订 / D69 / D74 / D87）：独立轻量化状态组件——`<PlanPanel>`（去边框透明容器 + 2px 左侧细竖线，1.4.0 对齐 DSH `TodoPanel` 默认收成一行零值省略进度摘要 + 当前进行中条目，点开才展开全表且保持后端顺序 + 静态 `data-dot-still` `StateDot` + priority Tag）、`<UsageBar>`（D87 对齐 DSH `ContextMeter` 无边框透明单行尾注：4px 进度条 + 单一已用百分比「上下文已用 X%」/「X% of context used」，支持 `tokens`/旧无 `kind`/`percent` 模式，Kiro 80% 阈值刻度 `data-usage-threshold` 与原始计数入 `title` 悬停，与 D28 后端额度区分）、`<CompactionDivider>`（对齐 DSH 24px 左对齐单行折叠按钮 + 22px 缩进正文）;`planVisible` / `usageVisible` 画不出东西就不挂载。零动画。`ChatDetail` 把 PlanPanel 放在 `[data-live-output]` **上方**、UsageBar 放在**下方**(框会自动滚到底,计划在框内会被顶走;D49 禁 sticky)。
- `src/client/AcpWorkbenchEntry.tsx`（D97）：工作台的两个快捷入口——`sidebar.session.action` hoc 层(层 id `dsh-acp-resume/workbench`,原样返回「新会话」内容后加「ACP」按钮，宽栏图标+文字、窄条只图标，样式照官方 `deepseek-chat-import` 占用者)与切换快捷键 `acpResume.workbench.toggle`(macOS ⌘⌥A / Windows Ctrl+Alt+A,Linux 与网页版无默认;rc.5 注册表让重叠默认键的后注册者抛错并使其插件加载失败，所以等 `uiWorkspace` 出现后才注册并自行 catch)。`index.ts` 只在注入了 `layout`(快捷键再加 `shortcuts`、`uiWorkspace`)的作用域注册。
- `src/client/DirectChatLauncher.tsx`（D89/D93）：右侧栏直接开 ACP 对话共享启动器——注册 `dsh-acp-resume/direct` 到 `sidebarRightTabs`、`sidebar.right.tab.guide.entry`（`DirectChatGuideEntry` 复刻官方 `TerminalGuide`：被动读 `backendStatus.getSnapshot()` 标出已缓存默认后端、默认已知未就绪时主点击弹菜单，点 `▾` 下拉选就绪后端或当前团队未绑定空闲角色、未就绪后端禁用态附原因，角色启动显示首轮引导计时，报错/空菜单支持跳转 `acp-resume.chats` 后端状态）与兜底 `sidebar.right.pane.tab`（`DirectChatTabStarter`，按 `tab.signal` 复用进行中的启动，失败态支持换个后端与跳后端状态）；`DirectChatTopbarButton`（`DirectChatGlyph` 对话+加号图标，避免与 DSH 页签条 `+` 撞形）复用于 `ChatsPanel` 顶栏刷新钮旁；D93 引导卡与起始页签换后端菜单均只在菜单展开时订阅数据源（关闭零轮询）；`ChatDetailBody` / `ChatsPanel` / `MainMonitor` 对 `chat.direct === true` 展示轻标「直聊」（附悬停解释 `title`）且详情输入框发消息默认 `notifyOwner: false` 不通知主会话。
- `src/client/` 列表页（D69）：`ChatsPanel` 顶栏省略零值单行统计（`title` 悬停含本会话/总条数），打破团队/自由会话壁垒置顶「正在进行」区（在途/活跃报错/24h 内报错会话 + 在途工作流），已结束工作流默认折叠为「近期工作流 (N)」，所有已释放会话（含团队角色带 `[data-role-badge]`）统一归入底部折叠「已释放 (N)」，卡片紧凑 2 行不含 `ChatSettings`。后端卡片标示模型与强度的报告来源、配置差异和未报告项(D41)。除 D46 展开的流式正文外，数据跟随既有数据源轮询（D49），唯一的本地时钟是 `LiveElapsed` 的 1 秒计时(只在有在途轮时挂载，只重绘该时长)。
  engine.ts      --agent-engine 旗标:追加(用户已写则不追加)与指纹比较时剔除(D19)
  job-wait-gate.ts  D22/D94:tools/pre-execute 监听逻辑,拒绝运行中 `acp-chat` 与 `acp-user-chat` 任务的 job_output wait:true；allowChatJobWait 为 true 时不挂门
  tools.ts       六个模型工具:acp_chat_start / acp_chat_send / acp_chat_list / acp_chat_close / acp_chat_steer / acp_chat_stop(D59);D95:start 的 backend 说明按后端清单生成(`default (kiro-cli)` / `agy`,`default` 的括注取顶层命令名),`acp_team_list` 每个角色列实际后端(已绑 chat 的、蓝图写的、或新建默认);D63:send / acp_workflow 的 output 带 `presentationMeta`(派工卡数据,模型不可见),按 role 发送的回执值另带 chatId / role / 非默认团队名,首次后台派给角色时预分配 chatId(`pool.roleRoute` + `sendByRole(…, { newChatId })`);D64:roles 开启时 send 可带 `cwd`,只在角色首次建会话时替代蓝图 cwd,已绑定且目录不同(`path.resolve` 后比较)即报错,按 chatId 发送带 cwd 报错;非默认团队的 job 标签为 `[团队] 角色: 首行`
                 (defineTool + ctx.tools.register,不走 ctx.subagents);roles: true(默认)时另注册 <prefix>team_list(D32/D57,默认 acp_team_list,多团队输出当前队头与其他队末行、单团队逐字不变)并给 send/close/steer 加 role(不加 team 参数,内部走 resolveActiveTeam 覆盖重启场景),workflow: true 时再注册 acp_workflow(D27;须 roles: true,D33);有 ctx.jobs 时 send 注册
                 acp-chat 后台任务并立即返回 jobId(D17),无 jobs 时同步等待、轮非 completed 抛工具错误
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

- 全绿时的期望回归面为各套件用例之和，当前 1288 例：`subagent-acp.spec.ts` 68(含恢复的 24 例 D8 豁免) + `backend-compatibility.spec.ts` 33 + `backend-verification.spec.ts` 28 + `check-client-style.spec.ts` 3 + `client.spec.tsx` 258 + `connection-codex.spec.ts` 59 + `connection.spec.ts` 74 + `d85-composer.spec.tsx` 4 + `d85-panel-chat.spec.ts` 7 + `d86-settings-nav.spec.tsx` 3 + `d89-direct-chat-client.spec.tsx` 7 + `d89-direct-chat-host.spec.ts` 6 + `d93-direct-chat-audit-client.spec.tsx` 3 + `d93-direct-chat-audit-host.spec.ts` 3 + `d95-default-backend.spec.ts` 3 + `d96-workbench-gateway.spec.ts` 6 + `d97-acp-entry.spec.tsx` 7 + `d99-companion-mcp-gateway.spec.ts` 2 + `d99-companion-mcp.spec.ts` 5 + `d100-bot-group-store.spec.ts` 8 + `d100-group-bridge-pool.spec.ts` 13 + `d100-workbench-ui.spec.tsx` 11 + `d101-frontend-192a.spec.tsx` 8 + `d101-links-ux.spec.tsx` 8 + `d101-shared-domain.spec.ts` 10 + `d101-shared-domain-ui.spec.tsx` 2 + `d103-batch2.spec.tsx` 7 + `d103-domain-and-persistence.spec.tsx` 5 + `d103-group-session-sync.spec.ts` 3 + `d103-room-cards-virtual.spec.tsx` 7 + `d104-handoff.spec.tsx` 8 + `d105-conversation-flow.spec.tsx` 6 + `d106-bot-fork.spec.tsx` 4 + `d107-focus-direct.spec.tsx` 5 + `d108-tiered-board.spec.ts` 9 + `d109-round2.spec.tsx` 16 + `d111-1941-fixes.spec.tsx` 6 + `dispatch-card.spec.ts` 4 + `dispatcher-preset.spec.ts` 17 + `engine.spec.ts` 22 + `failure-class.spec.ts` 6 + `job-wait-gate.spec.ts` 16 + `jobs.spec.ts` 12 + `live-buffer.spec.ts` 5 + `live-gateway-consumer.spec.ts` 2 + `live-gateway.spec.ts` 2 + `live-settings.spec.ts` 18 + `main-monitor.spec.tsx` 16 + `mock-store.spec.ts` 1 + `panel-chrome.spec.tsx` 3 + `panel-time.spec.ts` 7 + `panel.spec.ts` 37 + `perf-d77-batch2.spec.tsx` 6 + `perf-d77.spec.tsx` 4 + `pool.spec.ts` 111 + `preset-fallback.spec.ts` 6 + `profile-settings.spec.tsx` 7 + `role-cwd.spec.ts` 6 + `role-instance-client.spec.tsx` 5 + `role-instance.spec.ts` 5 + `skill-docs.spec.ts` 5 + `steer.spec.ts` 7 + `stop.spec.ts` 7 + `surface-d79.spec.tsx` 4 + `team-prompt.spec.ts` 6 + `team-view.spec.ts` 8 + `team.spec.ts` 38 + `tool-view.spec.tsx` 11 + `tools.spec.ts` 61 + `turn-events.spec.ts` 27 + `turn-log.spec.ts` 30 + `turn-status.spec.tsx` 11 + `usage.spec.ts` 8 + `workflow-log.spec.ts` 8 + `workflow.spec.ts` 24;新套件落地时在此登记。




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
