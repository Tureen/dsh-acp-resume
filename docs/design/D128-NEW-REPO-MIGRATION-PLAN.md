# D128 · 新仓库迁移预案（Bot 群组独立仓 + 索引页独立仓）

> 用户 2026-12-15 定：「演进到现在已经不是 DSH-ACP-Resume 了。考虑建个新的 GitHub 仓库。索引发布页做第二个插件，把现有这部分直接转移过去，演进另一个仓库的版本。**不是现在就干，先做好预案。**」
> 本文只做预案。执行时另立 goal，版本 **2.2.0**（用户要卸载重装 = 大版本）。

---

## 一、为什么是新仓库而不是改名

| | 改名（同仓库） | 新仓库 |
|---|---|---|
| 老包 | 要 `deprecated` 指向新名 | 原地保留，最后一次发版说明「已迁移」 |
| 用户动作 | 卸载 + 重装 + 重加索引 | 同左，但**老包不动、可回退** |
| 历史负担 | 1.x 的 Dispatcher/派工代码继续在新名下 | 新仓库可**按 2.0 定位裁剪**（AGENTS/DESIGN 不再写 1.x 兼容层） |
| 索引页 | 仍绑在老仓名下 | **独立**（见 §二） |

## 二、三个仓库的分工

```
①  tureen/dsh-plugins-index   ← 新:索引发布页独立仓(GitHub Pages)
      index.json 列多个插件;Bot 群组是第二个条目
②  tureen/dsh-bot-groups      ← 新:Bot 群组插件仓(从 dsh-acp-resume 迁出)
③  tureen/dsh-acp-resume      ← 老:原地保留,归档(只收 security 修复)
```

**① 先于 ②**：索引独立后，②③ 都挂在它下面，用户重加一次索引源就能同时看到两个。

## 三、② 迁什么、不迁什么

**迁**（2.0 定位 = Bot 群组）：
- `src/` 的群组主线：`bot-group-store` / `group-tasks` / `group-boards` / `group-reply-target` / `main-context-bridge` / `pool` / `connection*` / `panel` / `client/*`
- 底座里**群组用到的**：`backend-*` / `backend-presets` / `settings-rules` / `turn-*` / `live-buffer` / `failure-class` / `permission-request` / `command-not-found` / `run.ts`（D11 基线，**不动**）
- 测试：对应的 `.spec.*`
- 文档：`DESIGN.md` / `DECISIONS.md` / `LESSONS.md` / `docs/design/D1xx`（D96 起全是群组的；D1–D95 是 1.x，**不迁**，老仓库留着）

**不迁**（1.x 存量，老仓库保留）：`dispatcher-preset` / `team-*` / `workflow-*` / `engine` / `job-wait-gate` / `tools.ts`（派工工具面）/ `roster` / `usage` / `codex-approval` 的派工半 / 对应测试与 D1–D95。

**代价**：`AGENTS.md` 的「期望测试基线」要重算（迁过去的套件子集）；`IMPLEMENTATION-PLAN.md` 不迁，新仓库从 D96 起的新计划。

## 四、机器层身份——**全部保留**（这是预案最重要的一条）

| 身份 | 值 | 迁不迁 | 理由 |
|---|---|---|---|
| npm 包名 | `dsh-acp-resume` → **新名**（§六） | **改** | 对用户 |
| GitHub 仓名 | 新 | **改** | 对用户 |
| 索引 URL | `tureen.github.io/dsh-plugins-index/index.json` | **改** | 对用户 |
| provider 注册名 | `acp-resume` | **不改** | profile 里 7 处引用；改 = 用户配置断 |
| storages 目录 | `~/.dsh/storages/acp-resume/` | **不改** | Bot/群/黑板/记忆/交接全在；改 = 数据迁错就丢 |
| resource 协议 | `dsh-resource://acp-resume-chat` | **不改** | 面板页签地址 |
| localStorage 键 | `dsh-acp-resume:*` | **不改** | 草稿/已读水位 |
| bundle id | `subagent-acp-resume` | **不改** | cordis.patch.yml 的 `- id:` 目标 |
| Config 字段 | 全部 | **不改** | 用户 profile 原样可用 |

**结果**：用户卸老包、装新包、重启——**Bot、群、记忆、配置原样在**，零迁移。`acp-resume` 作为内部 ID 留着是诚实的：它记录了这段历史。

## 五、用户怎么迁（CHANGELOG 2.2.0 首段）

```
1. dsh plugin --profile <name> remove dsh-acp-resume
2. dsh plugin --profile <name> add <新包名>
3. 重启 DSH。Bot / 群 / 记忆 / 配置原样保留(内部存储位置不变)。
4. 市场用户:索引源改为 https://tureen.github.io/dsh-plugins-index/index.json
```
老包 `dsh-acp-resume@2.1.x` 最后一个版本的 CHANGELOG 首行 + npm `deprecated` 消息指向新包。**不自动卸载**——用户自己决定何时切。

## 六、新名——待用户定

候选（内部 ID 不变，只是对外名）：
- `dsh-bot-groups` —— 直白，和侧栏「Bot 群组」一致
- `dsh-bot-workbench` —— 强调工作台
- `dsh-swarm` / `dsh-crew` —— 短，但不如「群组」直白
- 仓文名对齐：`tureen/dsh-bot-groups`

**lead 倾向 `dsh-bot-groups`**——用户在侧栏看到的就是「Bot 群组」，npm 搜得到、GitHub 看得懂。

## 七、执行步骤（届时另立 goal）

1. 建 ① 索引仓：`index.json` 从老的搬过去 + 加占位结构；GitHub Pages 开；**先只放老包**验通。
2. 建 ② 插件仓：`git filter-repo` 或直接 `git mv` 迁 §三的清单（保留 git 历史用 filter-repo；追求干净用新仓 + 一次性提交）——**届时你定**。
3. ② 的 `release.mjs`：`REPO` / `INDEX` 改指新仓；CI 重配；npm 包名改；`package.json` 版本从 2.2.0 起。
4. ② 发 2.2.0-rc.1 → 隔离真机（**用你桌面 profile 的只读副本**验：卸老装新后 Bot/群/记忆在）。
5. ① 的 `index.json` 加第二个条目；老包 `deprecated` + 最后版本说明。
6. ③ 老仓库 README 顶部加「已迁移到 ②」+ 归档设置（届时定）。
7. 本仓库 `AGENTS.md` / `DECISIONS.md` 记 D128，指向新仓。

## 八、风险

- **git 历史丢失**：filter-repo 保留但 D1–D95 的历史在新仓里是噪音；新仓一次性提交干净但丢 blame。**届时定**。
- **索引页 GitHub Pages 切换期间**用户拉不到：先建新索引、验通、再改老索引 302 → 新址，最后老仓库 `deprecated`。
- **两个包同时装**会 `DUPLICATE_PROVIDER`（同 bundle id）——CHANGELOG 写清**先卸后装**，且新包首次启动检测到老包还在就明确报错引导。
- 灵基那边（`LINGEE-CLI-REQUESTS.md`）引用的是老仓名——迁完通知。

## 九、不做

- 不改机器层任何 ID（§四）。
- 不在 2.1.x 里做（2.1.1 发完 → 2.1.2 两条交互修复 → 再 2.2.0）。
- 不迁 1.x 的派工/Dispatcher/工作流代码——老仓库保留，不再演进。
