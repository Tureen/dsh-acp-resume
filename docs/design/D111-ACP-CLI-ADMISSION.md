# D111 · ACP CLI 通用准入清单

> 定位(用户 2026-12-11 定):**我们不对接任何专有后端**。插件对任何「实现了 ACP 协议的 CLI」一视同仁——自动检测、自动列出、按能力开放功能。本文是三样东西合一:① 检测器的判定规则;② 给 CLI 实现方的需求清单;③ 兼容表里每一列的定义。灵基 CLI 是第一个按这份清单准入的「非首发」后端。

## 一、准入的三个层级

| 层级 | 条件 | 用户看到 |
|---|---|---|
| **L0 可发现** | 二进制在 `PATH` 上;`<bin> acp`(或清单里登记的参数)能起进程,`initialize` 握手成功,回 `protocolVersion: 1` 与 `agentCapabilities` | 出现在「新建 Bot」后端下拉,标「未验证」 |
| **L1 可对话** | `session/new` + `session/prompt` 收发正常;`session/update` 至少发 `agent_message_chunk`;`stopReason` 可信 | 可建 Bot、可对话;**不能续聊**(进程重启丢会话) |
| **L2 可长用** | 下表「核心能力」里声明的那些 | 按声明逐项开放:续聊、插话、删远端会话、多模态、模型切换 |

**规则**:能力**只信握手声明 + 真机实测**,不信文档。握手没声明的功能,界面灰掉并写明原因;声明了但实测不过的,兼容表标 `unverified`,默认不让选(`allowUnverifiedBackends` 才放行)。

## 二、能力清单(每项:协议要求 / 我们怎么用 / 没有会怎样)

### 核心(决定「能不能当 Bot 用」)

| # | 能力 | 协议要求 | 我们怎么用 | 没有 |
|---|---|---|---|---|
| 1 | **stdio JSON-RPC 2.0,换行分隔** | 一行一个 JSON-RPC 消息;stdout **只**放协议帧,诊断走 stderr | 连接层按行解析 | 起不来 → L0 不过 |
| 2 | **`initialize`** | 回 `protocolVersion`(接受 `1`)、`agentCapabilities`、`authMethods` | 决定 L2 哪些开 | 起不来 |
| 3 | **`session/new`** | 回 `sessionId`;接受 `cwd`、`mcpServers` | 每个新 Bot/新组一个会话 | 不能用 |
| 4 | **`session/prompt`** | 收 `ContentBlock[]`(至少 `text`);流式回 `session/update`,以 `stop` 收尾,`stopReason ∈ {end_turn, cancelled, max_tokens, refusal, error}` | 一轮对话 | 不能用 |
| 5 | **`session/update`** | 至少 `agent_message_chunk`;建议 `agent_thought_chunk`、`tool_call`、`tool_call_update`(带 `status`/`content`) | 过程尾窗、结论卡、交付物(从写文件工具调用收集) | 只有正文也能用,过程区空 |
| 6 | **`session/cancel`** | 收到后本轮以 `stopReason: cancelled` 结束 | 「停止本轮」 | 停不了,只能等 |
| 7 | **权限请求**(`session/request_permission`) | 可选;发了一定要等客户端答再执行 | `permission: ask` 桥到用户 | 工具直接执行(或直接拒) |

### 长用(决定「好不好用」)

| # | 能力 | 握手声明 | 我们怎么用 | 没有 |
|---|---|---|---|---|
| 8 | **续聊** | `agentCapabilities.loadSession: true` | 空闲释放进程后 `session/load({sessionId})` 重连,**对话不丢**;这是「Bot」能存在一天的前提 | 每次重启从零,**Bot 记忆靠我们注入兜底** |
| 9 | **指定分叉点续聊** | `session/load` 收 `{ history: ContentBlock[] }`(ACP 1.0 的「客户端提供历史」) | 可选;不做 fork 的话用不上 | 不影响 |
| 10 | **插话** | `_session/steer`(kiro 扩展)或 `prompt-handoff`(agy 扩展)或**任何**「轮内追加上下文」的机制 | 运行中 `@` 它 = steer;没声明 → 报「此后端不支持插话」 | 在途时不能插话,只能等 |
| 11 | **删远端会话** | `session/delete` 声明 | 「删除(含远端)」;**防 kiro 3.8 那种「load 已删会话悄悄新建」** | 只删本地,远端积累 |
| 12 | **多模态** | `session/prompt` 收 `ContentBlock{type:'image', mimeType, data(base64)}` | 粘贴图片 | 图片帖发不出(报错说清) |
| 13 | **模型切换** | `session/set_model` 或 `set_config_option(configId: 'model')`;`session/new` 回 `availableModels` | 建 Bot 选模型、会话级改模型 | 用后端默认 |
| 14 | **强度/思考档** | `set_config_option`(kiro `effortLevel` / agy `thought_level`)——**各家扩展名不同** | 建 Bot 选强度 | 用后端默认 |
| 15 | **用量上报** | `_meta` 里的 context usage(kiro `context_usage`;percent 或 tokens) | 「上下文已用 N%」 | 不显示 |
| 16 | **MCP 注入** | `session/new` 收 `mcpServers`,**真的连**(发 `initialize`) | 群组共享域 8 工具靠这个 | 共享域不可用——**Bot 群组的核心功能没有** |
| 17 | **指令注入位** | `session/new` 的 `systemPrompt` / `mcpServers[].instructions` / `_meta` 扩展 | 受信任层(群规则) | 规则只能走 resource 块(降级,注入面变大) |
| 18 | **`session/close`** | 收到后释放会话资源 | 空闲关闭、删 Bot | 直接断 stdio |

### 后台任务(1.9.4 之后)

| # | 能力 | 说明 |
|---|---|---|
| 19 | **轮次外 `session/update`** | 后台任务完成/进度,**在 `session/prompt` 结算后继续发**——我们据此顺延空闲计时、显「后台继续工作」。**别在还有后台任务时提前结算 `prompt`**(agy 1.5.15 之前的 bug) |
| 20 | **后台任务可查询** | 实验性;有则释放前可查「还有没有在跑的」(1.9.5) |

## 三、检测器怎么判(`KNOWN_ACP_CLIS` + 探测)

```
对清单里每个 bin:
  which(bin) 命中?           → 否:跳过(没装)
  <bin> acp --version?        → 解析单行版本;对不上兼容表下限 → 标「版本过低」
  起进程 → initialize 握手   → 记 protocolVersion / agentCapabilities / authMethods
  (不新建会话,不花钱)
用户手配的 backends.<name> 优先于同名自动发现;手配的也走同一个握手探测
```

**清单首发**:`kiro-cli`(`acp`,engine v3)/ `agy`(`acp`)/ `codex`(`app-server`,私有协议,单列)/ `lingee-cli`(`acp`)/ `gemini-cli`(`acp`)/ `opencode`(`acp`)/ `claude`(`acp`)。后四个**先只做 L0 探测 + 标未验证**,L1/L2 逐个真机实测后在兼容表里升。

## 四、给 CLI 实现方的需求(以灵基为例)

**必须(否则只能 L0)**:
1. `acp` 子命令按 stdio 起服务,**stdout 只放协议帧**;`initialize` 回 `protocolVersion: 1` + 诚实的 `agentCapabilities`。
2. `session/new` / `prompt` / `update` / `cancel` 四件套完整;`stopReason` 如实。
3. **`loadSession: true` 且真的能 `session/load`**——进程重启后对话不丢。这是 Bot 产品的基础;没有它,用户每次重开 DSH 每个 Bot 都失忆。

**强烈建议**:
4. **`session/delete`**——否则远端会话无限积累。
5. **`mcpServers` 真连**并回 `initialize`——群组共享域(工作事项/黑板/记忆)全靠它;静默忽略会让我们判「共享域不可用」。
6. **指令注入位**(`systemPrompt` 或 `mcpServers[].instructions`)——群规则要有地方放。
7. **别在还有后台任务时提前结算 `session/prompt`**(agy 的前车之鉴);后台任务完成继续发 `session/update`。
8. **`session/prompt` 收 image ContentBlock**(灵基 `--runtime local` 支持、`edge` 不支持——界面要能区分)。
9. **模型清单**:`session/new` 回 `availableModels` 或有 `set_model`——灵基的「档位」(`--model fast` / `work/<level>/<model>`)要能映射成客户端可列的项;只能启动参数指定的话,**如实报「不支持会话级切换」**,我们改成「改档位重开会话」。

**约束**:版本探测参数(我们是 `[bin, acp, --version]` 还是 `[bin, --version]`)要稳定;版本号语义化;握手别依赖登录态才回 `initialize`(**未登录也要握手成功**,用 `authMethods` 告诉我们——否则检测器分不清「没装」和「没登录」)。

## 五、用户界面怎么表达

- 下拉里每项:名字 + 就绪态(就绪 / 未登录 → 「去登录」/ 版本过低 / 未验证);**不装的别出现**。
- 建 Bot 弹窗的「模型 / 强度」:后端报了清单 → 下拉;没报 → 「后端默认」+ 自定义输入 + 一句「此后端不支持会话级切换,改了重开会话」。
- 运行中 `@` 不支持插话的后端:「它正忙,此后端不支持插话」。
- 共享域不可用(没连 MCP):Bot 详情顶栏一行「此后端未连接共享域,工作事项/黑板不可用」。
