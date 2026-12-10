# D100 安全审核：攻击面清单与测法(`5064525`,1.9.0)
审核人 kiro。只读，不改仓库。行号对应 worktree `dsh-acp-resume-d100`。

**前提。**ACP 后端和 DSH 以同一个系统用户运行(agy 还带 `--dangerously-skip-permissions`)。所以组隔离只约束「守规矩的模型经 MCP 能看到什么」,挡不住被攻破、直接读 `$DSH_HOME/storages/acp-resume/` 的进程。下面每一项只判断协议层的边界。

**测法。**
- 「真机」:在隔离 DSH web(`DSH_HOME=/tmp/d99/home`)里装上 `5064525` 的构建，接真实 kiro-cli 和 agy。
- 「探针」:直接调用构建产物里的池、Bridge 或纯函数，后端用 mock。
- 「读码」:只看代码。

| # | 攻击面 | 判断点(初读代码的疑点) | 测法 |
|---|---|---|---|
| 1 | 组令牌越权 | `kind` 存在服务端 `grantsByToken` 里，客户端只出示令牌，按理伪造不了。每次 `tools/call` 都会调 `resolveGroupContext`,读的是内存里的注册表(`bridge.ts` 的 `handleGroupToolCall`,`pool.ts` 的 `createGroupContextProvider`)。逐项核 (a)–(f) 能不能读到。另外，被读成员**入组前的私聊**也能经 `read_peer_turns` 读到，要看有没有告知 | 真机:companion 令牌调组工具、组令牌调 `read_main_session`、`read_peer_turns` 指向组外或带 owner 的会话、移出后的旧令牌、删 bot 后的旧令牌 |
| 2 | `@` 解析 | 只认 ASCII `@`;最长名优先;前后边界用字符集判断;名字比较前 `toLowerCase` 可能改变字符串长度，导致下标错位;Markdown 围栏代码块里行首的 `@` 会触发;没有 eval,没有用名字拼正则，候选是数组不是对象 | 探针:跑构建产物的 `parseRoomMentions`,覆盖全部变体。真机抽几个变体发帖，看 `mentions` |
| 3 | 围栏与 bot→bot 注入 | 与 D99 同款，即随机 nonce 加 JSON;A 的输出以 `text` 字段形式进入 B 的唤醒消息和 `read_room_posts`;`peer_cwd` 是结构化字段;唤醒消息的头部在围栏外，里面拼了组名(用户自己起的) | 探针：伪造闭合标签、伪造 `peer_cwd`。真机:A 的回复喂给 B 后，看 B 怎么处理 |
| 4 | MEMORY.md | id 必须匹配 `^[a-z0-9][a-z0-9_-]{0,63}$`;8 KiB 按码点截断;「记入 Memory」把 bot 输出**原样**追加，没有来源标记，超过 8 KiB 时从最旧的行开始删(会挤掉用户手写的内容);注入时的说明写的是 user-configured | 探针:`..`、`__proto__` 作 id,超长追加。读码：追加链路 |
| 5 | 人驱动红线 | `parseRoomMentions` 只在 `postToGroupRoom` 里调用;bot 回复只追加 `kind:'reply'`;组 MCP 全部只读 | 真机：让 A 在回复里写 `@B`,核 B 没有新增轮次、没有拉起进程 |
| 6 | 热切换竞态 | `scheduleMcpRefresh` 先吊销令牌：空闲就 close,在途就标脏，等轮结束再 close;`starting` 期间加入的成员拿不到 MCP | 探针:mock 后端挂住一轮，期间移出成员，再用旧令牌调用;重连过程中移出 |
| 7 | 进程与资源 | 每个活成员一个 shim;kill -9 之后的吊销;组令牌下的单飞;`groups/<id>.jsonl` 存的是**不截断的** `output`,而且每次调用都会把整个文件读进来 | 真机：数进程、kill -9。探针：大房间日志的耗时 |
| 8 | DoS | `limit` 上限是 50/20/30;搜索是纯子串;帖子长度不设上限;同时 `@` 多个 bot 时没有并发上限 | 探针 + 读码 |
| 9 | 持久化与降级 | 1.8.4 读 1.9.0 的注册表时，会不会丢掉 `bots`/`groups`/`botId`;id 是 48 bit 随机数 | 探针：用 1.8.4 的构建加载 1.9.0 的注册表，执行一次写操作，再升回 1.9.0 |
| 10 | D44/D96 回归 | `assertGroupEligibleChat` 和 panel 的 `workbenchChat` 是两层判断;最危险的样本是**伴随直聊**(`direct:true` 且带 owner) | 真机：把伴随直聊和派工会话的 chatId 经 Gateway 传给 `workbenchAddGroupMember` |
| 11 | Remote 方法的 owner 校验 | `workbenchState` / `workbenchGroupPosts` 没有 `requireOwnerPrincipal`,只靠 Gateway 默认拒绝 | 读码，与既有 `list` / `turns` 对比 |

**真机流程。**用 kiro bot K 和 agy bot G 建组;发 `@G` 帖，只有 G 被唤醒;G 调组工具;发 `@K` 帖，要求 K 读 G 的轮次，并在回复里写 `@G`,核 G 没有被唤醒;发几条 `@` 变体帖，都不应唤醒;用伴随直聊和派工会话测 addMember,应被拒;把 G 移出组，旧令牌应返回 401;最后清理(含远端会话)。
