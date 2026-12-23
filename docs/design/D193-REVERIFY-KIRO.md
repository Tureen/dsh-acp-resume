# D193 · D192 独立复验（kiro）——先修 H1 再发
**结论：先修。** D192 主场景（Bot 显式 `agy`→`agy-release`）修对了、四条建会话路径无误伤；但 `resetChatSession` 给「Bot 没选后端」（UI 建 Bot 的默认态）引入了**静默回归**：换新会话后后端硬漂到 `default` 顶层块。一行修法 + 一例，M9 实测不破现有 4 例。
基线 `main @ dcf99a2` 全量 **183 文件 / 1753 例全绿**；开工时 `.agents/acp-team.yml` 已脏（非本次，未动未提交）。探针在 `docs/design/d193-probes/`：`d193-probes.spec.ts.txt` 拷到 `tests/` 即跑；`mutate.sh` 跑完自动 `git checkout -- src/pool.ts`。
## 高
**H1 · Bot 无显式 backend 时换新会话把后端漂到 `default`，绕过新建默认路由**（D192 引入）
- 现象 [跑 A.1/A.2]：`dispatch.route(undefined)→'agy'`（= 生产 `defaultBackend:'agy'` 或 D31 Kiro 缺失回落），Bot 不选后端 → 建会话 `entry.backend='agy'`；reset 后 `entry.backend='default'`、spawn `--from=top`、注册表落 `default`。
- 原因 [码 pool.ts:11506-11507]：`bot.backend ?? null`→`undefined`→`resolveSpawnSpec` 用常量 `DEFAULT_BACKEND`，不是 `current.backend` 也不走 `dispatch.route`。UI 建 Bot 默认 `backend=undefined`（`WorkbenchModals.tsx:1310/1384`）= 主路径；改前保留会话后端，故为回归。Kiro 缺失用户建出的 Bot 换新会话后回到已缺失的 `default` → 下次 send ENOENT。
- 修法：`backendForReset = bot?.backend ?? current.backend`；补一例「无 backend 的 Bot + 路由≠default → reset 后 entry.backend/argv/注册表不变」（探针 A 改断言即是）。
## 中
**M1 · 「切回默认」（`updateBot({backend:null})`）三条路径三种语义**（非 D192 回归，但 D192 承诺只对显式→显式成立）
- 现象 [跑 A′.1/A′.2]：`agy-release`→默认后直接 send 不拦，spawn 仍 `GITHUB_TOKEN=ghp_test_release`；reset 后落 `default` 顶层块而非新建默认 `agy`。
- 原因 [码 pool.ts:11313]：`botForAgent.backend ?? entry.backend` 把「改为默认」折回 `entry.backend`，守卫看不见这次切换；reset 侧同 H1。
- 修法（可排 2.3.4）：`bot.backend===undefined` 时两处都用 `this.opts.dispatch?.newChatDefault?.() ?? current.backend` 作 Bot 有效后端；补「切回默认 → send 拦、reset 落新建默认」用例。
## 低
- **L1 · 无 v1 记录（无 `backend` 字段）用例**：两侧 `?? DEFAULT_BACKEND` 删掉都不红（M3/M4 活），探针 B5/B7 证明左右各守一条存量路径（v1 记录升级 Bot；v1 记录+Bot 显式 `default`）。补一例即可。
- **L2 · 测试 1 注册表断言在 send 之后读**：reset 自身写的 `args/command` 与 `reopen` 的 `rebuilt` 二次 upsert（pool.ts:2904-2913）分不开，M10 活。断言挪到 `resetChatSession` 返回后立刻读并加断 `command`。
## 核过没问题的
- 项 1 [跑 B1–B7]：D164 created-fresh/taken-over、D106 fork（含继承 `undefined`）、D178 promote（含 v1 记录）、D101-B 独立会话，建完立刻 send 全 completed。唯一「建时合法不同」= `bot.backend undefined` + `entry.backend` 为路由结果，`?? entry.backend` 回落正确——M8（改回落 `DEFAULT_BACKEND`）会误拦 B1/B3′/B5/B6，探针 B 抓到、d192 套件没抓到。
- 项 3 [跑 C]：带 owner 的升级 Bot reset 后 `ownerSessionId/botId/backend/promotedFrom` 原样，send 走 `agy-release`；`ownedChat` 仍按 `botId` 拒认（`panel.ts:2720`）。
- 项 4 [码 index.ts:482-525]：命名块/默认块/自动发现三类 `BackendSpec.name` 都等于 Map 键，`BackendConfig` schema 无 `name`（只有 `label`）。夹具可不填（d164 makePool 就没填），reset 写 `backend: undefined`，解析等价 `default`，无害。
- 项 5 [跑 D.1]：只换 variant，reset 前拦后通，`entry.backend` 前后都 `default`，args 带 `--runtime edge`。群路径 [码 pool.ts:6389/5159→GroupRoomView.tsx:4753]：后端切换映射为 `command-changed`/`backend-unready`，客户端已有「换新会话」出口。
## 变异（d192 4 例，10 个：5 杀 / 5 活）
- 杀：M1 `sameBackend &&` 整个删掉（测试 4 红）；M2 `backendForReset` 回退 `current.backend`（1/4 红）；M5 `resolved.backend.name`→`current.backend`（1/4 红）；M6 `sameBackend` 取反（2/4 红）；M7 `assertSameAgent` 不看 Bot（4 红）。
- 活：M3 左 `?? DEFAULT_BACKEND` 删掉、M4 右侧删掉——对该套件等价，探针 B5/B7 杀（见 L1）；**M8 Bot 无 backend 时回落 `DEFAULT_BACKEND`——真漏洞**，探针 B 杀、套件漏；M9 `bot.backend ?? current.backend`——H1 修法，应活，探针 A 回 `agy`；M10 reset 不刷 `args`——冗余，`reopen.rebuilt` 二次 upsert 补上（见 L2）。
## 最弱三例
1. 测试 1「switching a Bot's backend…」：注册表断言在 send 后读，reset 持久化与二次 upsert 分不开（M10 活）；没断 `command`。
2. 测试 2「1.x 无 Bot 不变」：只覆盖无 Bot，UI 默认的「Bot 无显式 backend」零覆盖——H1 漂移与 M8 误拦全漏。
3. 测试 4「只差 env」：被拦时没断「零新 spawn」、没走群路径 `postToGroupRoom`；两侧 `??` 没碰到（M3/M4 活）。
## 没验到的
- 隔离 DSH：配置块撤走后 reset 抛 `unavailable backend` 且旧条目不动（单测造不出，沿用 lead 说明）。
- M1 修法只做设计推导（只读约束），未实测；群路径对只差 env 的切换没有真池探针；Codex 协议后端与 reset 重绑的组合没跑。
