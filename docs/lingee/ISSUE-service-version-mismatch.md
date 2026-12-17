# 灵基 CLI 升级后多 `LINGEE_HOME` 常驻服务版本不一致问题反馈与建议

> **摘要**：在通过外部 ACP 客户端（如 DeepSeek Harness / Zed）接入 `lingee-cli acp` 且配置了非默认 `LINGEE_HOME`（如多环境 / biz 账号）的场景中，用户将 `lingee-cli` 从 `0.2.7-rc.1` 升级至 `0.2.7` 后，`initialize` 握手正常通过，但首次 `session/new` 被常驻服务以版本不一致拒绝。由于每个 `LINGEE_HOME` 对应独立后台服务进程，用户在终端执行 `lingee-cli service restart` 仅会重启默认账号服务，非默认 `LINGEE_HOME` 的旧版常驻进程长期无法被重启。本文汇总复现事实、架构成因与分级改进建议，供贵方团队评估排期。

---

## 一、现象

`lingee-cli` 升级至 `0.2.7` 后，若某 `LINGEE_HOME` 对应的本机常驻服务仍停留在旧版本（如 `0.2.7-rc.1`），`lingee-cli acp` 的 **`initialize` 握手照常返回成功**，但随后的 `session/new` 直接返回 JSON-RPC 错误：

```text
The running service version differs from this CLI: CLI version "0.2.7", running service version "0.2.7-rc.1". Both must…
```

用户按直觉在终端执行 `lingee-cli service restart`（甚至 `lingee-cli login`）后问题依旧，因为默认环境的新版服务被重启了，而外部客户端拉起的非默认 `LINGEE_HOME` 服务进程仍是旧版本。

## 二、根因（当前架构行为）

1. **瘦客户端 + 延迟连服务**：`lingee-cli acp` 在 `initialize` 阶段不连接本机常驻服务，直到首次 `session/new` 才校验 CLI 与常驻服务版本，客户端在握手阶段无法感知异常。
2. **每 `LINGEE_HOME` 独立常驻进程**：不同 `LINGEE_HOME`（例如默认 `~/.lingee` 与业务环境 `~/.lingee-biz`）各自拉起监听不同端口的独立后台服务（如 `:61707` 与 `:62014`）。
3. **重启作用域不透明**：裸跑 `lingee-cli service restart` 只作用于当前 shell 的默认 `LINGEE_HOME`，无法触达外部客户端通过子进程环境变量注入的非默认 `LINGEE_HOME` 服务，且 `service --help` 未对此行为作出说明。

## 三、分级改进建议

### P0：`acp` 检测到版本不一致时自行修复（或提供显式自愈机制）
- **建议**：`lingee-cli acp` 自身持有当前进程的 `LINGEE_HOME` 与配置上下文。在 `session/new` 发现目标常驻服务版本与当前 CLI 不一致时，若该服务当前无在途任务（或经客户端/参数允许），自动重启对应 `LINGEE_HOME` 的后台服务并重试 `session/new`；若确有在途任务不宜中断，则在报错中直接给出带当前 `LINGEE_HOME` 的完整可执行重启命令。
- **换来什么**：彻底消除「升级 CLI 后多环境外部客户端大面积建会话失败」的阻断体验，用户无需理解双进程模型与环境变量隔离细节。
- **付出什么**：需要在常驻服务侧检查在途任务状态，并在瘦客户端增加一次受控重启与单次重试（需防重启风暴与并发重入）。
- **兼容性说明**：对现有 ACP 协议调用方完全向后兼容；无在途任务时表现为正常建立会话，有在途任务时保留显式报错与明确命令。

### P1：`initialize` 握手阶段前置校验常驻服务版本
- **建议**：在 `lingee-cli acp` 处理 `initialize` 时即探测本机常驻服务版本（或将其状态纳入握手校验），版本不匹配时提前返回明确错误或结构化错误码，不再等到 `session/new` 才暴露。
- **换来什么**：外部客户端在启动时的连通性检查阶段即可直接拦住异常并提示修复，不必创建临时会话试探，也不会把问题拖到用户建 Bot/发消息瞬间才失败。
- **付出什么**：`initialize` 增加一次本机回环健康检查（毫秒级），且需区分「服务未启动（按需拉起）」与「已启动但版本不一致」。
- **兼容性说明**：遵循 ACP JSON-RPC 错误规范，不影响已正常匹配版本的客户端握手流程。

### P1：厘清 `service restart` 的 `LINGEE_HOME` 作用域并补齐帮助说明
- **建议**：在 `lingee-cli service --help` 与 `service status/restart` 输出中明确写明「仅作用于当前 `LINGEE_HOME`（未设置时为默认环境）」，并在报错或 status 输出中回显实际生效的 `LINGEE_HOME` 路径；如可行，补充 `--all` 或提示本机其他活跃实例。
- **换来什么**：显著降低用户与排障工具的误判成本，避免反复重启默认账号服务却不生效。
- **付出什么**：极低（文案与 CLI 输出增强；若加 `--all` 需维护本机实例注册表）。
- **兼容性说明**：纯增量提示与可选旗标，不改变现有默认行为。

### P2：CLI 升级后首次执行子命令给出版本错配告警
- **建议**：升级后首次运行任意子命令（如 `login`、`run`、`service status`）若检测到对应 `LINGEE_HOME` 常驻服务版本不一致，向 `stderr` 输出带正确 `LINGEE_HOME=<path> lingee-cli service restart` 的告警提示。
- **换来什么**：用户在终端完成升级或登录检查时就能第一时间发现并处理，不必等到图形客户端报错再回头排查。
- **付出什么**：低（复用现有版本比对逻辑，仅新增一条 `stderr` 提示）。
- **兼容性说明**：仅写 `stderr`，不污染 `stdout` / JSON 输出，对脚本无破坏性。

### P2：同步更新 `acp --help` 中已过时的能力描述
- **建议**：修正 `lingee-cli acp --help` 中关于 `--runtime edge` 不支持 `session mcpServers` 的旧描述（详见附录）。
- **换来什么**：避免外部集成方按文档误禁用 `edge` 模式的 MCP 工具能力。
- **付出什么**：极低（仅文档字符串同步）。
- **兼容性说明**：无行为变更。

## 四、客户端侧已做的兜底边界

为先止血，我们已在客户端侧完成三层临时兜底：启动连通性检查阶段复用临时会话提前发现版本不一致并置灰拦截；错误提示提取双端版本号并给出带完整 `LINGEE_HOME` 的可一键复制重启命令；在后端选择下拉中提供经二次确认（提示中断在途任务）后按对应 `LINGEE_HOME` 触发 `service restart` 的手动按钮。贵方无需针对上述界面层做额外适配，上述建议聚焦 CLI 与常驻服务本身。

## 五、最小复现步骤

1. 为独立环境（例如 `LINGEE_HOME=/Users/<you>/.lingee-biz`）用旧版 `lingee-cli`（如 `0.2.7-rc.1`）启动一次 `acp` 并建会话，保持该常驻后台服务存活：
   ```yaml
   # 外部客户端配置示例（以非默认 LINGEE_HOME 拉起）
   command: /abs/path/to/lingee-cli
   args: [acp]
   env:
     LINGEE_HOME: /Users/<you>/.lingee-biz
   ```
2. 升级全局 `lingee-cli` 至 `0.2.7`（期间不带 `LINGEE_HOME` 重启服务，或仅裸跑 `lingee-cli service restart`）。
3. 再次以同一 `LINGEE_HOME` 拉起 `lingee-cli acp`（任意 `--runtime local|edge|cloud`），发送 `initialize`（返回成功），再发送 `session/new` → 必现上述版本不一致报错。

## 六、附录（实测原文与帮助文本摘录）

1. **`session/new` 版本不一致实测原文（`0.2.7` CLI 遇 `0.2.7-rc.1` 常驻服务）**：
   ```text
   The running service version differs from this CLI: CLI version "0.2.7", running service version "0.2.7-rc.1". Both must…
   ```
   同机对照证实：`lingee-cli service status` 仅命中默认环境（如 `127.0.0.1:61707`），而带 `LINGEE_HOME=/Users/<you>/.lingee-biz lingee-cli service status` 才命中业务环境独立进程（如 `127.0.0.1:62014`）。
2. **`lingee-cli service --help`（`0.2.7`）未说明多 `LINGEE_HOME` 作用域**：
   ```text
   lingee-cli service restart   Restart the service to apply its settings. This interrupts running tasks.
   ```
3. **`lingee-cli acp --help`（`0.2.7`）过时表述**：
   ```text
   edge and cloud store session history in the cloud and do not provide --append-system-prompt,
   --enable-supervised-mode, --subagents, client systemPrompt or session mcpServers;
   ```
   实测 `0.2.7-rc.3` 及以上版本在 `--runtime edge` 下通过 `session/new` 传入 stdio `mcpServers` 可成功建会话并完成 MCP 工具调用（仅 `--runtime cloud` 仍以 `-32602` 拒绝 `mcpServers`）。
