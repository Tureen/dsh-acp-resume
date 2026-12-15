# D119 · 后端有名有姓 + 变体带能力差异，灵基 CLI 准入（2.1.0）

> 原则延续 **D111**：插件不对任何后端做专有代码（零 `if (backend === 'lingee')`），只看协议握手与配置声明。变体声明「建 Bot 前的预期能力与参数」，运行时门禁遵守保守交集（`false` 优先，握手是运行时真相）。

## 〇、实测事实与 4 处代码核查修正（`lingee-cli 0.2.6` + 全仓源码）

实测 `initialize`（`local` vs `edge`）：两者均回 `protocolVersion: 1`、`loadSession: true`、`embeddedContext: true`、`sessionCapabilities: { close, delete, list, resume }`、`agentInfo: { name: 'lingee-cli', title: 'Lingee CLI', version: '0.2.6' }`、`authMethods`（未登录可握手）；**差异**：`local` 有 `promptCapabilities.image: true`、`mcpCapabilities.http: true`、`sessionCapabilities.systemPrompt: {}`；`edge` 为 `image: false`、`mcpCapabilities.http: false`、无 `systemPrompt`。`acp --help` 仅 `--runtime <local|edge>`（默认 `local`），`--model <level>` 为启动参数，会话按 runtime 隔离。

相对 `9878850` 核实并修正 4 处源码事实：
1. **群规则通道**：`buildGroupTrustedSummary` 当前**不在** `resource` 块里，而是仅经 MCP `initialize.result.instructions`（`main-context-bridge.ts:751`）与 `list_group_peers.description`（`796`）下发；`pool.ts:3259-3275` 的 `contextResources` 仅含整数任务脉冲与房间增量。若某后端/变体无 MCP 或不读 MCP instructions，需补独立 `resource` 块规则兜底。
2. **共享域 MCP 传输**：`main-context-bridge.ts:624` 递给 ACP agent 的是 **stdio MCP shim**（`command: process.execPath, args: [shimPath]`），不是 HTTP MCP。`mcpCapabilities.http: false` **不能**直接等价为「共享域不可用」（否则会误伤仅支持 stdio MCP 的后端）；`edge` 是否连 stdio MCP 由 §E 真机实测确认，运行时门禁沿用 `groupContextFallbackChats` / `!isInitialized`，建 Bot 前告知用变体 `expects.mcp`。
3. **「Custom ACP」与灵基变灰根因**：`grep -rn "Custom ACP" src/` 唯一命中 `src/index.ts:428`（非 `ProfileSettings.tsx`）；灵基在下拉变灰是因为 `backend-readiness.ts:414-427` 对 `kind === undefined` 的自定义后端跳过握手、固定回 `readiness: 'unverified', reason: 'custom-unverified'`，而 `WorkbenchModals.tsx:306` 与 `DirectChatLauncher.tsx:377` 把 `readiness !== 'ready'` 全部禁用。
4. **存量 5 个会话免重置**：`pool.ts:6242` `assertSameAgent` 校验 `entry.args`；用户存量 5 个灵基会话未带 `--runtime`，因此 `local` 变体应配 `args: []`（依赖 CLI 默认 `local`），避免升级后全量拒连。

## 一、方案

### A · 每个后端有名字（`label`）与自定义后端放行
- **Schema**：顶层与 `backends.<id>` 增可选 `label?: string`（零破坏）。
- **解析优先级**：配置 `label` → 内置正式名（`kiro-cli`→`Kiro CLI`、`agy`→`Antigravity CLI (agy)`、`codex`→`Codex`）→ 握手 `agentInfo.title || agentInfo.name`（旧配置零改动即显 `Lingee CLI`）→ `Custom Codex` / `Custom ACP`。
- **自定义 ACP 握手与可选**：对显式配置的自定义 ACP 后端也跑 `initialize` 探测（取 `agentInfo` 与 `agentCapabilities`）；握手通过但未入兼容表时标「未验证」徽标而非禁用（与 `canStart` 一致）。
- **消费面**：新建/编辑 Bot 后端下拉（`WorkbenchModals.tsx`）、后端状态卡（`ChatsPanel.tsx:439`）、直聊菜单（`DirectChatLauncher.tsx:396`）、「跟随默认 (…)」括注（`WorkbenchModals.tsx:270`、`ProfileSettings.tsx:394`）、`acp_chat_start` 与 `pool.backendLabel`（`tools.ts:673`、`pool.ts:6051`）、兼容表与 `README`。

### B · 通用变体（`variants`）与能力合并
- **Schema**（顶层与 `backends.<id>` 可选）：
  `variants?: Array<{ id, label, args?: string[], capabilities?: { images?: boolean, mcp?: boolean, systemPrompt?: boolean }, models?: Array<{ value, label? }>, default?: boolean }>`（无 `variants` 的后端行为 100% 不变）。
- **合并规则（保守交集，`false` 胜出）**：`connection.ts` 扩展 `readAgentCapabilities(init)` 读 `promptCapabilities.image`、`mcpCapabilities.http`、`sessionCapabilities.systemPrompt` 与 `agentInfo`。对 `images`/`systemPrompt`：`effective = (variant.capabilities?.[k] === false || handshake?.[k] === false) ? false : (variant.capabilities?.[k] ?? handshake?.[k] ?? protocolDefault)`；若声明 `true` 而握手报 `false` → 听握手并 `onWarn`。共享域可用性：建 Bot 前读 `variant.capabilities?.mcp` 提前告知，运行时以 MCP 实连状态（`groupContextFallbackChats` / `isInitialized`）为准。
- **面板投影**：`BackendStatus` 附只读 `variants` 与握手能力摘要；`workbenchBackendOptions(backend, variantId?)` 返回对应变体 `models`/`modelSelect`/`capabilities`；`PanelChat` 投影 `variantId`、`variantLabel`、`effectiveCapabilities`、`sharedDomainUnavailable`。

### C · 灵基变体（纯数据配置）与双通道补齐
- **配置范例**（写入 `README` + `skills/acp-resume-docs`，插件无 `lingee` 字样）：
  - `local`（默认）：`args: []`，`capabilities: { images: true, systemPrompt: true }`
  - `edge`：`args: ['--runtime', 'edge']`，`capabilities: { images: false, systemPrompt: false }`（若 §E 实测 `edge` 不连 stdio MCP，再加 `mcp: false` 并前置右栏/建 Bot 告知「此模式不支持群组共享域」）
- **贴图双门禁**：前端（`GroupRoomView.tsx`）当目标 `effectiveCapabilities.images === false` 时禁用 📎/粘贴/拖拽并提示「`<变体名>` 运行时不支持图片」；宿主（`pool.ts:3155/3391/4766`）统一改走 `!this.supportsImagesFor(entry)` 抛 `GroupImageUnsupportedBackendError`。
- **群规则 `resource` 块兜底**：当 `effectiveCapabilities.systemPrompt === false` **或** ACP `!hasGroupMcp` 时，在 `session/new`/`session/load` 首轮及成员变动首轮附独立 `ContentBlock::Resource`（`uri: dsh://group/<id>/rules`，纯受信任 `buildGroupTrustedSummary`，与含 peer 数据的 `deltaResource` 分块）；`embeddedContext: true`（灵基两档皆支持）原生发送，否则 `connection.ts:1460` 降级 `text`。
- **`--model` 档位**：`lingee-cli model list --output json` 属租户私有子命令，按 D111 不硬编码调用；改用通用静态 `models` 配置项（README 给 `auto`/`fast`/`expert`/`ultra` 范例）+ 自定义输入框（支持 `work/<level>/<model>`），`modelSelect: 'flag'` 时由 `buildChildArgs` 拼入 `--model`。

### D · Bot 级选项与重开会话
- `BotProfile`（`bot-group-store.ts:168`）增可选 `variantId?: string`、`extraArgs?: string[]`（D6 纯加法）；档位复用 `BotProfile.model`；旧 Bot 无字段视为默认变体（或无变体）。
- `pool.ts` 统一 `resolveSpawnSpec(entry)` = `backend.rawArgs` + `variant.args` + `extraArgs` + `buildChildArgs(model/effort)`。
- 编辑已有会话的 Bot 且修改 `variantId`、`extraArgs` 或 `flag` 模式 `model` → 弹确认「需重开会话（远端会话按运行时隔离）」：选「保存并重开」调 `resetChatSession` 并同步更新 `entry.args`；选「稍后」保存设置并提示「下次换新会话生效」。

### E · 灵基 CLI 准入验收（`D111-LINGEE-CLI-REQUIREMENTS §5` 七组，两档各跑）
隔离 DSH 0.3.0 上以 `local`、`edge` 各跑 7 组，`kiro-cli` + `agy` 对照：
1. **L0 握手**：`initialize` / `agentCapabilities` / `agentInfo` 如实；未登录亦可握手并回 `authMethods`。
2. **L1 对话 + L2 续聊**：3 轮 → 杀进程 → `session/load` 记得暗号；`load` 不存在 ID 被拒；**专验灵基已修**：同 `sessionId` 重复注册原子替换；验 `local`/`edge` 会话隔离。
3. **共享域 MCP**：带 stdio `mcpServers` → 收到 `initialize` → 调 `list_tasks`/`write_own_board`；**专验灵基已修**：MCP 报错原文透传模型并自纠；实测 `edge` 是否连 stdio MCP（连不上则验 `resource` 规则兜底 + 前置告知）。
4. **后台任务**：长命令不提前结算 `prompt`（或结算后继续推 `session/update` 顺延空闲计时），总结完整。
5. **图片**：`local` 粘贴 PNG 正确描述；`edge` 前端禁用提示 + 宿主硬拒。
6. **模型/档位**：`--model` 启动参数生效；改档位/变体经 `resetChatSession` 生效。
7. **`session/delete`**：**专验灵基已修**：删后远端真删、再 `load` 被拒。
- **升档**：按通过组数升级兼容表（全过升 `lingee-cli >=0.2.6` 为 L2 `supported`；`edge` 限制按变体如实分列）。

## 二、兼容性与风险
- **Schema 零破坏**：新增字段全可选，旧配置与旧 `registry.json` 逐字节兼容。
- **`backends` 非 volatile**（`src/index.ts:208`）：改 `backends` 静态声明会重载插件并释放子进程（注册表无损，自动 `session/load`）；运行期可变的变体/档位存 Bot 档案，切换只影响该 Bot 不重载池。
- **改后未重开防线**：`assertSameAgent`（`pool.ts:6242`）按 `resolveSpawnSpec(entry)` 拦截并给可读提示「运行模式或启动参数已变更，请先点击『换新会话』」，绝不串 runtime 静默失忆。

## 三、分阶段（4 步，每步独立收口）
1. **Phase 1（身份 + 变体 Schema + 握手探测）**：`label`/`variants`、`readAgentCapabilities`/`agentInfo`、保守合并、自定义 ACP 握手与可选放行、`backendLabel` + 单测。
2. **Phase 2（Bot 级选项 + `resource` 规则兜底 + 宿主贴图门禁）**：`BotProfile.variantId/extraArgs`、`resolveSpawnSpec`、`resetChatSession` 同步 `args`、`supportsImagesFor`、`dsh://group/<id>/rules` 兜底 + 宿主测试。
3. **Phase 3（客户端 UI）**：`WorkbenchModals`（后端名/变体选择/flag 档位/重开确认）、`GroupRoomView`（禁用贴图提示）、`ChatsPanel`/`ProfileSettings`/`DirectChatLauncher` + jsdom 测试。
4. **Phase 4（灵基 0.2.6 双变体真机验收 + 文档）**：跑 §E 七组 + 兼容表升级 + `README`/`skills`/`CHANGELOG`，五门 + 平台门禁 + 全量回归 + 截图交验。

## 2.1.0 修订注记（Phase 3.5 / D120）
- **D116-VERIFY #4 口径 2.1.0 修订为 D120 闭环方案**（详见 [D120-HANDOFF-LOOP.md](D120-HANDOFF-LOOP.md)）：删掉 `postToGroupRoom` 的 `direct-mention` 自动收；用户直接 `@ B` 时交接保持 `pending` 并随 B 的轮次头资源（`dsh://group/<id>/turn-header`）带入，由 B 通过 `claim_handoff` / `decline_handoff` 自行处置；B 拒接（`bot-declined`，入右栏「Bot 没接」不计入 `decisionCount`）或 30 分钟过期（`expired`）后，人可点「手动允许」重新触发或永久「忽略」。
- **受阻分流**：`blockedOn` 指向群内另一项前置任务的工作事项移入看板「等待中」，不计入 `decisionCount`、不进「待你拍板」、不亮左列琥珀；新建 `todo` 指定负责人仅排期，零唤醒且不进待办。
- **2.1.0 修订 D112 运行卡左缘与折叠尾窗（Phase 3.6）**：运行卡去掉 2px 品牌蓝左缘（保留异常 `error`/`warning` 与右栏受阻琥珀左缘）；折叠态改为展开态同套 `SECONDARY_ROW_TEXT_STYLE`（13px/24px）+ 图标/耗时 + 固定 `200px`（6 行）`overflow-y: hidden` 无滚动条裁剪窗 + 末尾 1 个 `acp-live-caret`（`opacity` 合成层 `1s steps(1)`，`prefers-reduced-motion: reduce` 静态）。
