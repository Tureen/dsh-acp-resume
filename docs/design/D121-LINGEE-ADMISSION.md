# D121: 灵基 CLI 0.2.6 双变体真机七组准入报告

> 实测日期：2026-12-15｜被测版本：`lingee-cli 0.2.6`（`LINGEE_HOME` 只读使用现有登录态，`/Users/Tulane/.local/share/lingee-cli/biz` mtime 前后均为 `1796354326` 未变）
> 对照基线：`kiro-cli 3.10.2`（`loadSession/image/mcpHttp/delete/fork` 全声明）、`agy 1.5.20`（`loadSession/image` 声明、无 `session/delete`）
> 抓包证据：`/tmp/d121-admission-results.json`、`/tmp/d121-admission-part2.json`；隔离 DSH 0.3.0-rc.1 截图目录：`~/.gemini/antigravity-cli/brain/eeb3d183-fbdc-49b0-845a-c393479b2731/d210-p4-shots/`

## 七组 × 双档逐项结果

| # | 验收项（D111 §5） | 本地模式 (`local`, 默认) | 端云模式 (`edge`, `--runtime edge`) | 实测摘要与证据 |
|---|---|---|---|---|
| 1 | 握手：`capabilities` 如实、未登录也能握手 | ✓ | ✓ | 已登录与空 `LINGEE_HOME` 均成功返回 `protocolVersion: 1`、`agentInfo: { name: "lingee-cli", title: "Lingee CLI", version: "0.2.6" }`、`authMethods: [lingee-login]`。`local` 报 `image: true` / `mcpCapabilities.http: true` / `systemPrompt: {}`；`edge` 如实报 `image: false` / `mcpCapabilities.http: false` / 无 `systemPrompt`。 |
| 2 | 续聊：3 轮→杀进程→`load`；不存在 ID 拒；重复注册同 ID 原子替换 | ✓ | ✓ | 两档 3 轮后杀进程 `session/load` 均还原首轮暗号 `LINGEE-CODE-7392`；不存在 ID 均以 `-32002 (session_not_found)` 明确拒绝；旧连接仍活时对同 `sessionId` 二次 `session/load` 均原子替换成功并答出数字（`local` `4289`、`edge` `8848`）。 |
| 3 | 共享域：`mcpServers` 真连、调工具、报错原文透传 | ✓ | ✗ | `local`：`mcpFallback: false`，宿主桥收到鉴权 `initialize` (`lingee-edge-local-mcp 0.1.0`) + `tools/list`，实调 `list_tasks`、`write_own_board`，故意错参 `taskId="T-BAD-404"` 返回 `isError: true` 后**原文完整透传给模型**并据此改用 `T-1` 成功重试。<br>`edge`：`session/new` 带 stdio shim `mcpServers` 直接被 `-32602 (runtime_option_conflict: "mcpServers works only with --runtime local")` 拒绝，触发 `mcpFallback: true` 回退 `[]`，确认不支持群共享域。 |
| 4 | 后台/长任务：2–3 分钟命令不提前结算 | ✓ | ✓ | 并行实测 `sleep 125 && echo BG_DONE_125`：`local` 耗时 131.3s、`edge` 耗时 131.2s，两档均未提前结算（`stopReason: completed`，无轮次外泄漏，完整返回 `BG_DONE_125`）。 |
| 5 | 图片：`local` 能描述；`edge` 界面禁用并说明 | ✓ | ✓ | `local` 准确识别 32×32 纯红 PNG 回复「红色」；`edge` 握手报 `image: false`、协议直发报 `-32602 (image works only with --runtime local)`，DSH 界面禁用 `📎` 并显示「端云模式不支持图片」。 |
| 6 | 模型/档位：`--model` 启动生效 + 切换机制 | ✓ | ✓ | 两档 `session/new` 均报 10 项 `configOptions(id="model")`（默认 `expert`，含 `auto`/`fast`/`expert`/`ultra`/模型名）；传 `--model fast` 启动立即生效为 `fast`；`session/set_model` 不支持后自动回退 `session/set_config_option(model)` 两档均切换成功；Bot 级切运行模式经 `resetChatSession` 重开。 |
| 7 | `session/delete`：删后 `load` 被拒 | ✓ | ✓ | 两档握手均声明 `sessionCapabilities.delete: {}`；经 `openAcpAdmin().deleteSession` 删除后，再次 `session/load` 均以 `-32002 (session_not_found)` 明确拒绝。 |

## 隔离 DSH 0.3.0-rc.1 界面验收（截图）

1. `01-create-bot-edge-hint.png`：新建 Bot 选「灵基 CLI → 端云模式」时，下拉与说明行在建 Bot 前即明确告知 **「不支持图片，不支持群共享域（任务 / 黑板 / 记忆）」**（由预置声明 `capabilities: { image: false, mcp: false }` 驱动，不按后端 ID 硬编码）。
2. `02-edge-room-image-disabled.png`：端云模式 Bot 进群后顶栏自动标 **「仅接收组上下文」**（`mcpFallback` 降级生效），输入框 `📎` 禁用并提示「端云模式不支持图片」。
3. `03-local-room-mcp-domain.png`：本地模式 Bot 进群无「仅接收组上下文」降级标、`📎` 启用、底栏正常上报上下文用量（`8.8%`）。

## 兼容表升级结论

- **正式准入**：`src/backend-compatibility.ts` 新增 `KnownBackendKind` 成员 `'lingee'`，支持范围定为 **`>=0.2.6`**（仅设实测下限、不设上限）；`src/index.ts` 对 `lingee-cli` 直连或 `node .../lingee-cli.js acp` 包装自动归类为 `kind: 'lingee'`，从 `custom` 升为 `supported`。
- **能力边界诚实呈现**：出厂预置 `src/backend-presets.ts` 开放 `本地模式`（默认，7/7 全能力）与 `端云模式`（`--runtime edge`，`image: false, mcp: false`）；云端模式（`--runtime cloud`）目前仅 `lingee-cli run` 开放，待 ACP 开放后在预置表补一行即可。

---

## 附录：lingee-cli 0.2.7-rc.3 三档（local / edge / cloud）七组重测结果（2026-12-16）

> 被测版本：`lingee-cli 0.2.7-rc.3`（只读复用 `/Users/Tulane/.local/share/lingee-cli/biz`）；抓包证据：`/tmp/d133-lingee-probe/results.json`。

| # | 验收项（D111 §5） | 本地模式 (`local`) | 端云模式 (`edge`) | 云端模式 (`cloud`) | 0.2.7-rc.3 实测结论与变化 |
|---|---|---|---|---|---|
| 1 | 握手：`capabilities` 如实、`_meta.executionLocation` | ✓ | ✓ | ✓ | 三档均返回 `protocolVersion: 1`、`agentInfo.version: "0.2.7-rc.3"`、`_meta.executionLocation` (`local`/`edge`/`cloud`) 与 `sessionCapabilities.{close,delete,list,resume}`；`local`/`edge` 均报 `_meta.mcpServers: true`、`mcpCapabilities.{http:true,stdio:true}`；`cloud` 报 `_meta.mcpServers: false`。 |
| 2 | 续聊：跨进程 `session/load`；不存在 ID 拒 | ✓ | ✓ | ✓ | `cloud` 首次实测通过：首轮写入「蓝鲸-7788」→ 杀进程重启 `--runtime cloud` → `session/load` 准确答出「蓝鲸-7788」；不存在 ID 以 `-32002 (session_not_found)` 拒。 |
| 3 | 共享域：带 stdio `mcpServers` 建会话并调工具 | ✓ | **✓（矛盾定论）** | ✗（协议拒） | **`edge` 矛盾实测定论**：虽 `--help` 文案仍写 `edge` 不提供 `session mcpServers`，但实测 `edge` 带 stdio `mcpServers` 建会话成功（`ok: true`），且模型实调 `d133-dummy/d133_ping` 返回 `PONG_FROM_DUMMY_MCP`！`cloud` 明确拒 `-32602 (mcpServers works only with --runtime local or edge)`。 |
| 4 | 思考块与过程可读性 | ✓ | ✓ | ✓ | 默认输出 `agent_thought_chunk`（`edge` 5 帧、`cloud` 8 帧，`--hide-thinking` 才关）。 |
| 5 | 图片：`promptCapabilities.image` 与实测描述 | ✓ | ✓ | ✓ | 三档握手均报 `promptCapabilities.image: true`；`edge` 与 `cloud` 均准确识别纯红 PNG 回复「红色」（`cloud` 图片直传云端收件箱）。 |
| 6 | 模型 + 独立思考强度（`--effort` / `thought_level`） | ✓ | ✓ | ✓ | 三档均报 10 项 `model` 与标准 ACP `configOptions(category: "thought_level", id: "thought_level")`；`--model GLM-5.4` 实测返回 `default`/`high` 两档，`session/set_config_option(thought_level)` 返回 `ok: true`（注：不支持 `--effort` 的模型直接传 CLI `--effort` 会报 `-32602`）。 |
| 7 | `session/delete`：删后 `load` 被拒 | ✓ | ✓ | ✓ | 三档新建测试会话均成功 `session/delete`，`cloud` 删后再次 `session/load` 以 `-32002 (session_not_found)` 拒绝。 |

- **插件适配结论（2.1.3）**：`src/backend-presets.ts` 开放三档（`本地模式` / `端云模式` / `云端模式`），`edge` 恢复 `mcp: true`、`cloud` 标 `mcp: false, localWorkspace: false`；`edge`/`cloud` 挂 `minVersion: '0.2.7'` 版本门（`0.2.6` 提示需 ≥ 0.2.7，`0.2.7-rc.3` 放行）；`settings-rules.ts` 新增 `LINGEE_EFFORT_LEVELS = ['low','medium','high','default']` 且 `effortOptionId` 映射至 `thought_level`。
