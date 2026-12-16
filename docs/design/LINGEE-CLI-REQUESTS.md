# 灵基 CLI × DSH「Bot 群组」——接入现状与待支持需求

> **2026-12-16：0.2.7-rc.3 已全部支持，归档。**（云端模式 ACP、端云模式 stdio MCP 与图片、握手 `_meta.executionLocation`/`mcpServers` 对齐、默认思考块、`session/close` 及独立 `--effort` / `thought_level` 均已在 `lingee-cli 0.2.7-rc.3` 实机验通，详见 [D121-LINGEE-ADMISSION.md](D121-LINGEE-ADMISSION.md) 附录。）

> 读者：灵基 CLI（`lingee-cli`）实现方。
> 我方：DeepSeek Harness（DSH）插件 `dsh-acp-resume` 2.1.0「Bot 群组」——用户在 DSH 里建 Bot（每个是一条 ACP 长会话）、拉群 `@` 协作、共享域（工作事项 / 黑板 / 记忆，走 MCP）、人控交接。
> 原则：**插件不对任何后端写专有代码，只看 ACP 协议与握手声明**。本文只列协议层面的事。

---

## 一、背景：为什么是现在

用户在用灵基当 Bot，但 2.0 时它在 DSH 里显示成灰掉的「Custom ACP」、选不了——根因是我们这边对自定义后端不握手；2.1.0 已修。修完用真机 `lingee-cli 0.2.6` 跑了完整准入，结论：**本地模式 7/7 全过，端云模式 6/7**（唯一一项是协议本身不支持，见下）。灵基已从 `unverified` 升为 `supported`，兼容表 `>= 0.2.6`。

**已验过、不用再做的**（供对照，防止回归）：

| 能力 | 本地模式 | 端云模式 |
|---|---|---|
| 握手如实（`agentInfo.title: "Lingee CLI"`、未登录也能握手、`authMethods`） | ✓ | ✓ |
| 续聊：杀进程后 `session/load` 还原上下文；不存在 ID 以 `-32002 session_not_found` 拒；**同 ID 重复 `load` 原子替换** | ✓ | ✓ |
| `session/delete`：删后 `load` 被拒 | ✓ | ✓ |
| 后台长任务（125 s）不提前结算，完成继续推 `update` | ✓ | ✓ |
| 图片：`local` 能描述；`edge` 握手报 `image: false`、协议报 `-32602` | ✓ | ✓ |
| 模型：`session/new` 报 `configOptions(model)` 10 档；`--model` 启动生效；`set_config_option(model)` 可切 | ✓ | ✓ |
| MCP：`mcpServers` 真连、`list_tasks`/`write_own_board` 可调、**报错原文透传到模型** | ✓ | ✗（协议拒） |

---

## 二、待支持：按优先级

### P0 · 云端模式开放 ACP 口

**现状**（实测）：
```
$ lingee-cli acp --runtime cloud
lingee-cli: acp --runtime accepts only local or edge.
Cloud sessions run with lingee-cli run --runtime cloud.
```
云端会话只能通过一次性的 `run` 起跑，**没有 stdio 长会话**，做不成 Bot。

**需求**：`lingee-cli acp --runtime cloud` 走同一套 ACP（`initialize` → `session/new` → `session/prompt` → `session/update` → `stop`），会话在云端跑、stdio 在本地做桥。**和端云模式的区别**：端云是「云端规划、本机执行」；云端是「全在云端」——握手里请**如实区分**（`agentInfo` 或 capabilities 里一个字段），DSH 要据此在界面写清「云端模式：工具不在本机跑」。

**验收**：七组准入在 `cloud` 下各跑一遍；`session/load` 跨进程能恢复云端会话；`sessionCapabilities` 如实。

### P1 · 端云模式的 MCP：从「拒绝」到「可用」或「明确降级」

**现状**（实测）：端云模式 `session/new` 带 `mcpServers` →
```
-32602 runtime_option_conflict: "mcpServers works only with --runtime local"
```
DSH 这边已做到：建 Bot 选端云时就告知「不支持群共享域」，Bot 进群后轮次头不提任何工具名。**但端云模式的 Bot 因此进不了群协作**（没有共享域 = 没有工作事项 / 黑板 / 记忆）。

**需求**（二选一，你们定）：
- **A. 支持**：端云模式下 `mcpServers` 经本机 stdio shim 接入（工具在本机跑，和端云「本机执行」的定位一致）。
- **B. 明确降级**：握手里用 capabilities **提前声明**「本模式不支持 MCP」（现在只在 `session/new` 时报错，建 Bot 前不知道）。我们已经在读 `mcpCapabilities.http`，但端云报的是 `http: false` 而实际是**整个** `mcpServers` 不收——请让握手字段和实际行为一致。

**验收**：A → 端云模式第 3 组转 ✓；B → 握手能预判，DSH 不再靠 `session/new` 的错误码回退。

### P1 · 握手能力字段与实际行为对齐

实测发现三处「握手说的」和「实际做的」不一致，DSH 只能靠错误码兜底：

| 握手 | 实际 | 影响 |
|---|---|---|
| 端云 `promptCapabilities.image: false` | ✓ 一致 | — |
| 端云 `mcpCapabilities.http: false` | 整个 `mcpServers` 都拒（不只是 http） | DSH 读不准 |
| 端云无 `sessionCapabilities.systemPrompt` | ✓ 一致 | — |
| `sessionCapabilities.list` 有 | 我们没调过（`openAcpAdmin().listSessions`） | 未验 |

**需求**：`mcpCapabilities` 的语义按 ACP 规范——`http`/`sse` 指的是 **客户端给 agent 的 MCP 服务器传输方式**；端云若整个不收，请报 `mcpCapabilities: {}` 或加一个明确的 `mcpServers: false`（扩展字段，告诉我们名字）。

### P2 · 过程可读性：思考块与工具元数据

**现状**：运行卡的「过程窗」靠 `session/update` 画——有 `agent_thought_chunk` 和工具调用的 `title`/`kind` 才好看；没有就只显原始工具名。灵基这两项**未验**。

**需求**：① `agent_thought_chunk`（`--hide-thinking` 关掉时仍可发，只是内容为空）；② 工具调用的 `title`（人读）和 `kind`（`read` / `edit` / `execute` / 其它）——DSH 据此画图标。

### P2 · 用量上报

**现状**：DSH 的「上下文已用 N%」环和「上下文已压缩」标记靠 `session/update` 的 `_meta.usage`；灵基**未验**有没有。

**需求**：`_meta` 里给 `used` / `size`（tokens 或百分比二选一，**别伪造**）。有了，DSH 能在压缩时给用户标「上下文已压缩」——现在 agy 用户撞过「上下文莫名变少」就是这个没标。

### P3 · `session/close`

空闲释放、删 Bot 时释放会话资源。声明了就调；没声明 DSH 只关进程。

---

## 三、我们这边已经做到的（你们不用动）

- **出厂预置**：用户 profile 里配了 `lingee-cli` 后端，DSH 自动给显示名「灵基 CLI」+ 两个模式（本地 / 端云），**零配置**。云端模式 ACP 开放后，我们加一行预置即可，不改代码。
- **模式名用你们的术语**：本地模式 / 端云模式 / 云端模式。
- **存量会话兼容**：用户现有 5 个灵基会话（未带 `--runtime`）升级后**不被拦**——本地模式预置 `args: []`，依赖 CLI 默认 `local`。**请保持 `acp` 不带 `--runtime` 时默认 local**，这是兼容底线。
- **换模式重开会话**：DSH 在用户切模式时明确提示并重开（因为灵基会话按 runtime 隔离，跨档 `load` 不到）。

---

## 四、怎么验

每项过了，告诉我们（或我们自己跑）：DSH 这边 `docs/design/D121-LINGEE-ADMISSION.md` 的七组在对应模式下重跑，兼容表按结果升级。**改动破坏了上面「已验过」任一项，请提前说**——我们按版本下限拦。

联系人：DSH 侧 lead（本仓库维护者）。
