# ACP `session/fork` 三端真机探针(2026-12-11,只读,未用插件)

方法:`fork-probe/acp-probe.mjs`(SDK 1.4.0 `ClientSideConnection`)与 `codex-probe.mjs`(自带 JSON-RPC,同 `connection-codex.ts`)。原会话 S0 跑 3 轮,分别记住暗号一、二、三;fork 出 S1 后问「一二三四分别是什么」;再 fork 到第 2 轮得 S2;往 S1 写入暗号四,回头问 S0;换新进程同时重连 S0 和 S1 再各问一次。`xproc-probe.mjs` 另测原会话仍在进程 A 里活着时,由进程 C 来 fork(池里 Bot 会话的真实形态)。原始双向 JSON-RPC 在 `fork-probe/logs/*.jsonl`。实测版本:kiro-cli **3.10.2**(任务书写的 3.10.1,本机已升级)、agy 1.5.20、codex-cli 0.170.0。

**SDK 1.4.0 的协议面**:请求 `{ sessionId, cwd, additionalDirectories?, mcpServers?, _meta? }`,响应 `{ sessionId, modes?, configOptions?, _meta? }`。能力声明在 `agentCapabilities.sessionCapabilities.fork`(`{}` 即支持),标注 UNSTABLE/experimental,SDK 方法名是 `unstable_forkSession`。**标准字段里没有分叉点**,只能靠各家的 `_meta` 扩展。

| 端 | 声明支持? | fork 成功? | 带上下文? | 可指定分叉点? | 独立 sessionId? |
|---|---|---|---|---|---|
| kiro-cli 3.10.2 | ✅ `fork:{_meta:{kiro:{messageId:true}}}` | ✅ 同进程、跨进程都成功 | ✅ 一二三全答对;上下文用量原样继承(S0 第 3 轮后 1.426%,S1 起点也是 1.426%) | ✅ 只能用厂商扩展 `_meta.kiro.messageId`,传第 2 轮的 `<turnId>-turn-end`:S2 答「一二对,三不知道」,起点 1.4201%,正好等于 S0 第 2 轮后的值 | ✅ 新 `sess_…`;双向写入互不可见;新进程里同时 load S0 和 S1 都行;**先删父再删子都成功**(存储是独立副本) |
| agy 1.5.20 | ❌ 只声明了 `resume/close/load/list/additionalDirectories` | ❌ `-32601 Method not found: session/fork` | — | — | —(也没有 `session/delete`;`session/list{cwd}` 不按 cwd 过滤,返回了 179 条) |
| codex 0.170.0 | 没有能力协商这一步;app-server 的**稳定**(非 experimental)方法 `thread/fork` | ✅ 同进程、跨进程都成功 | ✅ 一二三全答对 | ✅ 稳定字段 `lastTurnId`(含该轮),取值来自 `turn/start` 回的 turn.id;S2 答「一二对,三不知道」,响应里 `turns` 为 2 | ✅ 新 threadId,带 `forkedFromId` 指向父;但**父还被引用时删不掉** |

**原文(节选)**
- kiro initialize:`"sessionCapabilities":{"list":{},"close":{},"delete":{},"fork":{"_meta":{"kiro":{"messageId":true}}}}`
- kiro fork:`{"method":"session/fork","params":{"sessionId":"sess_60bd…f2a7","cwd":"/private/tmp/acp-ext-design/fork-probe/ws","mcpServers":[]}}` → `{"result":{"sessionId":"sess_3ded…b27b","configOptions":[{"id":"mode",…}],"modes":{…}}}`
- kiro 指定分叉点:`params` 加 `"_meta":{"kiro":{"messageId":"003cd10d-…-turn-end"}}` → `{"result":{"sessionId":"sess_083d…7e5a",…}}`。这个 ID 只出现在实时 `session_info_update._meta.kiro`(`kind:"turn_end"`)里。`agent_message_chunk` 的标准 `messageId` 字段 kiro 不填。
- agy initialize:`"sessionCapabilities":{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{}}`;fork 返回 `{"error":{"code":-32601,"message":"Method not found: session/fork"}}`
- codex:`{"method":"thread/fork","params":{"threadId":"01a263f0-…1529","lastTurnId":"01a263f0-ec9a-…","approvalPolicy":"never","sandbox":"read-only"}}` → `{"result":{"thread":{"id":"01a263f1-1bdf-…","forkedFromId":"01a263f0-…1529","turns":[…2 条]},…}}`
- codex 删父:`{"error":{"code":-32600,"message":"cannot delete thread 01a263f0-…: forked history still references it"}}`。先删两个子线程,再删父就成功了。

**替代方案:把原会话的 N 轮作为 `resource` 块塞进新会话首轮(三端通用),与真 fork 的差别**

| 维度 | 真 fork(kiro / codex) | resource 注入 |
|---|---|---|
| 上下文连续性 | 原样继承模型看得见的全部历史:工具调用和结果、思考、压缩摘要。kiro 还继承模式、模型、强度、记忆配置(读代码得知) | 只有我们手里的文本:D18 轮日志(整行 128 KiB 上限,超了就省略工具输出)或 `session/load` 回放。模型把它当作「被告知的资料」,不是自己的记忆;资料放在不可信围栏里,原历史里的指令不再生效 |
| token 成本 | 首轮要把历史整段重读一遍,而且 prompt cache 不跨线程。codex 实测:分叉后首轮 input 25,914、命中缓存 7,424;原线程的下一轮命中 25,728。之后每轮都带着全部历史 | 首轮同样是一次缓存未命中,但只付所选 N 轮的文本;可以挑任意窗口或摘要。真 fork 只能截前缀,删不掉早期轮次 |
| 远端会话独立性 | 新的远端会话。kiro 存的是独立副本;codex 的子线程引用父历史,父要等子删完才能删 | 完全独立,与原会话没有任何引用 |
| 群隔离 | A 组房间内容(组 MCP 工具结果、他人黑板)整段带进 B 组 | 可以先按白名单清洗再注入(同 `main-context-reader` 的做法) |
| 适用端 | kiro、codex | 三端,以及未知后端 |

**结论:1.9.5 做「真 fork」值得,但要限定范围,并且必须带兜底**
1. **哪些端能做**:kiro(默认后端)和 codex 都真能 fork,也都能指定分叉点,同进程和跨进程都实测通过。agy 做不了。所以无论如何都得保留「从零开会话 + 注入」这条路:agy 和未知后端走它,真 fork 只能是按后端能力开启的增强。
2. **建议范围**:只做「从当前末尾分叉」。kiro 不带 `_meta`,codex 不带 `lastTurnId`,这时不需要任何新的记账。改动集中在三处:`connection.ts` 加一种打开方式 fork(复用开会话后的 sessionModel 应用与 MCP 挂载,fork 请求本身就接受 `mcpServers`);`connection-codex.ts` 加 `thread/fork`;池按 `sessionCapabilities.fork` 或 Codex 协议选路,其余回落到注入。
3. **代价与风险**(按重要性排):
   - **群隔离要用户拍板**:真 fork 会把 A 组的房间内容原样带进 B 组。如果「bot 归属唯一」的本意包含组间隔离,两者直接冲突,那就只能走清洗后注入。这是产品决定,不是技术问题。
   - **codex 删除顺序**:父线程被 fork 引用时 `thread/delete` 报 `-32600`。按 D54「任一步失败本地全留」,原 Bot 会删不掉。要么先删子线程,要么修订 D54。
   - **接口不稳定**:SDK 方法是 `unstable_*`,schema 标 experimental,kiro 的分叉点又是厂商 `_meta`。按 LESSONS「校准结论会随后端版本变」,每次发版前要在真机上重核。
   - **中间分叉点 1.9.5 不做**:要做就得为每轮记下 kiro 的 turn-end ID 或 codex 的 turnId。`connection.ts` 现在不收这些 ID,写进 D18 轮日志又会把诊断镜像变成状态。以后真要做,可以在 fork 时用 `session/load` 回放取 ID:回放块带 `_meta.kiro.messageId`,按 kiro 源码,传用户消息的 ID 会自动延伸到该轮结束。这一点**是读代码推断,没有实测**。
4. **没验证的**:kiro 分叉会话的元数据里会不会带上原会话 MCP 配置(含组令牌 env)的残留。fork 之后、给 B 组挂新令牌之前,需要再探一次。

**清理**:kiro 共 7 个会话,全部 `session/delete`,`session/list` 和磁盘都确认已无。codex 共 5 个线程,父线程第二遍删掉,rollout 已无。agy 1 个会话(它没有 delete):先核对 `.db` 里含 `fork-probe` 路径 36 处、修改时间 15:17、没有进程占用,再按 D100-REVIEW 的惯例删掉 `conversations/<id>.db`、`brain/<id>/`、`annotations/<id>.pbtxt`;共享的 `conversation_summaries.db` 和日志没动。跑 agy 前确认另一个 agy 探针(`/tmp/d194-mcp-error-probe`)已经结束;桌面 DSH 自己的 agy/kiro 进程全程没碰。没有改 `src/`。
