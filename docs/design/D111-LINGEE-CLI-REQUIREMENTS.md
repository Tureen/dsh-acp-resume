# 灵基 CLI 接入 DeepSeek Harness「Bot 群组」——ACP 实现需求与建议

> 读者:灵基 CLI(`lingee-cli`)的实现方。
> 目标:让 `lingee-cli` 作为 DeepSeek Harness(DSH)插件 `dsh-acp-resume` 的一个**后端**被自动发现、自动列出、按能力开放功能——用户在 DSH 里建一个「Bot」,它背后就是一个 `lingee-cli acp` 会话。
> 依据:DSH 侧的通用准入清单 `D111-ACP-CLI-ADMISSION.md`(本文是它针对灵基的具体化)。**插件不对任何后端做专有对接**——只看协议和握手声明。

---

## 0. 先说清楚我们要拿它做什么

用户在 DSH 里建若干 Bot,每个 Bot 是一个长生的 ACP 会话;用户把 Bot 拉进「群组」,在群里 `@` 某个 Bot 和它对话,多个 Bot 之间通过共享域(工作事项 / 黑板 / 记忆,MCP 工具)协作。所以对一个后端的要求,不只是「能答一句话」,而是:

| 场景 | 对后端意味着 |
|---|---|
| Bot 用一整天,DSH 随时开合 | **进程重启后会话要能恢复**(`session/load`) |
| 用户关掉 DSH、第二天再来 | 同上;且**远端会话号要稳定** |
| 一帖同时 `@` 多个 Bot | 多个会话**并行**,互不阻塞 |
| 用户在 Bot 运行中追问 | **轮内插话**(steer 或等价机制) |
| Bot 之间共享工作事项 / 黑板 | `session/new` 的 **`mcpServers` 要真的连上** |
| 群规则要下发 | 要有**指令注入位**(`systemPrompt` / `mcpServers[].instructions`) |
| 用户粘贴截图 | `session/prompt` 要收 **image** 内容块 |
| Bot 跑长任务,用户去干别的 | **别在还有后台任务时提前结束本轮**;后台有进展继续推 `session/update` |

---

## 1. 必须实现(缺任何一条,只能出现在下拉里标「未验证」,不能建 Bot)

### 1.1 进程与传输
- `lingee-cli acp` 以 **stdio** 起服务:**stdout 只放 ACP 协议帧**(一行一个 JSON-RPC 2.0 消息,换行分隔),所有诊断/日志走 **stderr**。stdout 混进任何非协议输出,连接层会解析失败。
- 收到 stdin EOF 就退出(或按 ACP 约定保持服务、仅关该会话——二选一但要稳定)。

### 1.2 `initialize`
- 回 `protocolVersion: 1`(或你们支持的版本号,但**必须接受客户端发 1**)。
- **诚实地**回 `agentCapabilities`:支持什么报什么,不支持的别报——插件按声明开放功能,报了做不到 = 用户点了报错。
- `authMethods`:未登录时**也要握手成功**,用这个字段告诉客户端「需要哪种登录」。否则检测器分不清「没装」和「没登录」。
- 客户端会声明 `clientCapabilities: { plan: {}, session: { compaction: {} } }`,不认得就忽略,别报错。

### 1.3 四件套
- `session/new`:收 `cwd`(必填)、`mcpServers`(可选);回 `sessionId`(**全局唯一、可持久化、重启后还能 `load`**)。
- `session/prompt`:收 `ContentBlock[]`(至少 `text`;见 §3.4 image);流式回 `session/update`;以一条 `stop` 收尾,`stopReason ∈ { end_turn, cancelled, max_tokens, refusal, error }`,**如实填**。
- `session/update`:至少 `agent_message_chunk`;建议同时发 `agent_thought_chunk`(思考)、`tool_call` / `tool_call_update`(工具调用,带 `status` 与 `content`)——DSH 用这些画「过程」和「交付物」。
- `session/cancel`:收到后本轮以 `stopReason: cancelled` 收尾,**尽快**。

### 1.4 续聊(这是 Bot 产品的基础)
- `agentCapabilities.loadSession: true`,且 `session/load({ sessionId, cwd, mcpServers })` **真的能恢复**:进程被杀、重开,再 `load`,模型能看到之前的全部上下文。
- 插件的会话池**会**在空闲时(默认 30 分钟)关掉 `lingee-cli acp` 进程,下次对话再 `load`——这是设计行为。没有可靠的 `load`,用户每次回来每个 Bot 都失忆。
- `load` 一个**不存在的** `sessionId` 要**明确拒绝**(返回错误),**不能悄悄新建一个空会话**——kiro 3.8 曾这么做,导致「删除」永远删不干净。
- 不支持 `load` 也能用,但:Bot 的跨会话记忆只能靠插件注入兜底,用户看到的对话历史和模型实际看到的会不一致。

---

## 2. 强烈建议实现(缺了对应功能不可用,但不影响基本对话)

### 2.1 `session/delete`
- 声明并实现。DSH 的「删除 Bot(含远端)」靠它;没有它,远端会话随用户建删 Bot **无限积累**。

### 2.2 MCP 真连(群组共享域的前提)
- `session/new` 收到 `mcpServers` 后**真的去连**:发 `initialize`、回 `tools/list`。插件靠「有没有收到鉴权 `initialize`」判断共享域可用;**静默忽略**会被判「共享域不可用」,群组的核心功能(工作事项/黑板/记忆)全没有。
- MCP 服务是插件宿主上的回环 HTTP(`127.0.0.1`,Bearer 令牌经 `env` 传,不入 argv);按标准 stdio→HTTP 的 shim 配置即可。
- MCP 调用出错时,**把服务的错误原文透传给模型**(kiro 和 agy 都这么做,模型据此自己改参数)。

### 2.3 指令注入位
- `session/new` 的 `systemPrompt`,或 `mcpServers[].instructions`——二选一(或都支持)。群组规则(「首段先说结论」「需要同事时 @ 提议交接」等)要有地方放;没有的话只能走 `resource` 块,注入面变大、bot 更容易被 peers 的内容带偏。

### 2.4 轮内插话(steer)
- 任何「本轮还在跑时追加上下文」的机制都行(自定义方法名即可,告诉我们)。DSH 在用户 `@` 一个运行中的 Bot 时用它;没有的话只能报「它正忙,此后端不支持插话」。
- 要支持**同一条 `prompt` 的流还没结束**时插入,且不打断当前步。

### 2.5 后台任务的两个纪律(agy 踩过的坑,2026-12-11 真实事故)
- **还有后台任务没跑完时,不要提前把 `session/prompt` 结算成 `end_turn`**。agy 的做法是「输出一句『稍等』就结算」,插件于是认为本轮结束、开始空闲计时(默认 30 分钟),最后**在它还在跑测试、还在写总结时把进程杀了**——用户的总结被截在半截。
- 后台任务有进展/完成,**继续推 `session/update`**(哪怕是 `agent_message_chunk` 或一个自定义通知)——插件据此顺延空闲计时、并在界面上显「后台继续工作」。

### 2.6 多模态
- `session/prompt` 收 `ContentBlock { type: 'image', mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif', data: <base64> }`。
- 你们 `--runtime local` 支持、`edge` 不支持——**在 `initialize` 或 `session/new` 的响应里如实报**(哪个字段都行,告诉我们),界面要能据此禁用粘贴图片并说明原因。

### 2.7 模型 / 强度
- 理想:`session/new` 响应回 `availableModels`(id + name),`session/set_model({ sessionId, modelId })` 可切;强度同理(kiro 叫 `effortLevel`、agy 叫 `thought_level`——你们起什么名都行,告诉我们)。
- 灵基现在是「档位」:`--model fast` / `work/<level>/<model>`,**启动参数**。如果会话级切不了:**如实报「不支持会话级切换」**,DSH 会改成「Bot 级档位 = 启动参数,改档位要重开会话」并告知用户。**别假装支持。**

---

## 3. 建议但可选

| 能力 | 用途 |
|---|---|
| 用量上报(`_meta` 里 context 已用百分比或 token 数) | 「上下文已用 N%」;percent 和 tokens 二选一,**别伪造 token 数** |
| `session/close` | 空闲关闭、删 Bot 时释放会话资源 |
| `session/set_config_option` | 运行时改配置(模型/档位/模式) |
| `session/fork`(实验) | Bot fork 进另一个群时带上下文;**1.9.4 不做**,先不用 |
| `session/list` | 可选;插件目前不依赖 |
| 思考块(`agent_thought_chunk`) | 过程区显示;`--hide-thinking` 关掉也能用,只是过程区空 |
| 工具调用的 `title` / `kind` | 过程尾窗更好读;没有就显原始工具名 |

---

## 4. 版本与探测

- `lingee-cli --version`(或 `lingee-cli acp --version`——**告诉我们用哪个**)回**单行、语义化**版本号;插件据此对兼容表下限。版本号别带前缀文字。
- `which lingee-cli` 能找到;**不要**要求先登录才能 `--version`。
- 升级后**保持 `acp` 子命令名和上述字段稳定**;破坏性变更提前说,插件按版本下限拦。

---

## 5. 验收(我们怎么测你们过没过)

真机,三组,每组 kiro 和 agy 作为对照:

1. **L0 握手**:`initialize` 成功,`agentCapabilities` 如实;未登录也能握手。
2. **L1 对话 + L2 续聊**:建 Bot → 对话 3 轮 → 杀进程 → `session/load` → 模型记得 3 轮前的暗号;`load` 不存在的会话被明确拒绝。
3. **共享域**:带 `mcpServers` 建会话 → 插件收到 MCP `initialize` → Bot 能调 `list_tasks` / `write_own_board`;MCP 报错原文透传到模型,模型据此改正。
4. **后台任务**:起一个 3 分钟的后台命令 → `prompt` **不提前结算**,或结算后后台完成继续推 `update` → 插件不杀它,总结完整。
5. **图片**:粘贴一张 png → 模型能描述它(`local` 运行时);`edge` 运行时界面禁用并说明。
6. **模型**:`session/new` 报清单或如实报不支持;界面对应。
7. **`session/delete`**:删后 `load` 被拒,远端真的没了。

每项过了,兼容表里把灵基从 `unverified` 升到对应层级。

---

## 6. 一句话总结

**把 ACP 1.0 该有的做全(load / delete / mcpServers 真连 / 诚实的 capabilities),别提前结算,后台有进展就推 update,未登录也能握手。** 做到这些,灵基就能和 kiro、agy 一样在 DSH 里被自动发现、当 Bot 用;插件这边不改一行专有代码。
