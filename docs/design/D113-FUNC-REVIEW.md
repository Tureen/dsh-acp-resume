# D113 · 1.9.6 功能独立评审（核行为与完整链路）

- **被审基线**：`main@8bfa1b1`（npm `dsh-acp-resume@1.9.6`），只读未改 `src/`；报告与截图位于 `d113-func` 分支。
- **验证环境**：隔离 DSH 0.2.2-rc.5（`DSH_HOME=/tmp/d113-func/home`，`HOME=/tmp/d113-func/ws`，browse 选择器 `--dump-config` 四项核过 + `__DSH_BOOT__` 实证 `hasBrowsePicker:true, hasNativePicker:false`；`SSH_CONNECTION` 已设，假 `osascript` 仅拦下 3 次 DSH 自身的 Documents 路径查询、0 次弹窗；`~/.dsh` 未碰，`~/.gemini/antigravity-cli/mcp/dsh_group_context` mtime 停留 `Dec 12 17:00` 未碰）；真实 `kiro-cli 3.10.2` + 真实 `agy 1.5.20`（独立 `--gemini-dir /tmp/d113-func/gemini`）+ 真实 `dsh-subprocess-local` 行为探针。截图目录：`docs/design/ux-shots-1.9.6-func/`（34 张）。
- **总评**：**0 阻断 / 7 高 / 4 中 / 0 低**。核心链路（建 Bot/组、入组复用会话、跨组 fork 记忆独立与空黑板、同名 `@` 补全与手打拒发、交接唤醒+安全防注入、运行中文本插话、粘贴图校验/落盘/识图/带图禁插话、卡头整条点击/键盘/`Esc` 归焦、底条 hover/静默轮、访达与默认应用真开、上下文 `>80%` 预警与重启回填、共享域三段黑板/记忆分层/任务乐观锁、P0 后台顺延与 2h 封顶及静默 daemon 提示、切走切回与重启恢复）均获真机行为证据通过；但实操与源码交叉暴露 **7 个高严重度功能缺口**（含 1.9.6 新引入的成员菜单点即关、1.9.4 P0 留下的 `dirtyMcp` 单飞竞态、以及 3 处静默丢状态/丢字段）。

---

## 一、通过项行为证据（实测摘要）

| 能力面 | 真机 / 探针行为证据 | 截图 |
|---|---|---|
| 建/改 Bot 与建组 | 建 kiro（`🏗️`→改 `🧭`、`medium`、加载真实模型清单）与 agy（`high`、几何头像）；入组弹窗提示历史可见并原样复用 `chatId` | `02` `03` `04` `05` `06` `07` |
| 同名 `@` 消歧 | 2 个同名「架构师」输 `@架` 弹双候选+路径，选第 2 个仅唤醒 `bot-b5d5c74e3286`；手打 `@架构师` 拒发并报错；`@Reviewer`/`Ｒｅｖｉｅｗｅｒ` 重名拒、`@＠Reviewer` 拒 | `22` `23` `24` |
| 跨组 Fork 记忆/黑板 | Fork「测试员」生成新 `botId` 与新 `chatId`，`memory.json` 复制 `preference` 且新写 `FORK_ONLY_SECRET_ENTRY` 不污染原 Bot，组 2 黑板为空 | `19` `20` `21` |
| 交接与安全注入 | 实点「允许」唤醒 kiro 读代码更新 `T-1`，按钮变「已交接给 架构师」不可重点；探针验 `invalid-target` / `alreadyApproved:true`；用 `/tmp/d113-func/decoy-secret.txt` 注入，**真实 agy 与 kiro 均拒绝读文件零泄露** | `17` `18` |
| 图片与运行中插话 | 5.5MB PNG / `.txt` / 伪造魔数 PNG 全拒；合法 `red-blue.png` 落盘且 kiro 准确答「左红右蓝」+ 灯箱可开；运行中带图插话报 `GroupImageSteerUnsupportedError`；纯文本插话 agy 落 `steered:true` + `补充` 标并在回复确认「插话已收到」 | `26` `27` `28` `29` |
| 卡头 / 底条 / 访达 | 卡头 `<div role="button" tabIndex="0">`，点/`Enter`/`Space` 切展开，`Esc` 收起且 `activeElement===toggle`；底条操作静息 `opacity:0`、hover/focus `1`、`tabIndex:0`、Bot 回复无 `→ X`、静默轮仅 `23:09`；文件左键开 680px 预览，右键访达/默认应用在 `open.log` 实录 `open -R` 与 `open` exit 0 | `14` `15` `18` `24` |
| 共享域与上下文环 | agy 实调三 MCP 工具：记忆 Markdown 渲染零裸 `##`、黑板二次写自动降级 `done(compressedFrom)`、任务四态前置+`expectedVersion` 乐观锁+软删/purge 均过；重启后 `>80%`（89%）环旁常显琥珀 `● 1`，弹层按降序列全员 | `13` `31` |
| 后台任务顺延 (D110) | 真实池 6 路探针全过：元数据不顺延、干活事件顺延+`member-background-activity`、成员变动空闲/在途 daemon 两条路径均保活、封顶释出写 `member-released-out-of-turn-cap`（默认 2h）、静默 daemon 到期释出写 `member-closed-bg-work` | 探针 `probe2-bg.json` |
| 切走切回与第二天回来 | 切「新会话」再回恢复选中组与草稿；整机重启 DSH + 浏览器刷新恢复全部组/Bot/任务/分层黑板/图片/用量与草稿，隐式追问经 `session/load` 重连 agy 5s 直接答出 `greet` | `16` `30` `32` |

---

## 二、问题清单与判定（按严重度）

### 高（7 项）

1. **H1 · `GroupMemberMenu` 悬停与点击冲突，真实点击 `N 人 ⌄` / `成员 N ⌄` 反而立刻关闭菜单**
   - **事实**：`src/client/group-member-menu.tsx:270-279` 对左列与顶栏默认 `openOnHover=true`。真实指针移入即触发 `onMouseEnter → openMenu()`，随后用户点击落入 `onClick → if (open) closeMenu(false)`。真机实测悬停可开（`08b-topbar-member-menu-hover.png`），但直接点击 `2 人 ⌄` 与 `成员 2 ⌄` 后菜单均为关闭（`After normal click: false`，`08`/`09`）。jsdom 单测 `fireEvent.click` 不触发 `mouseenter` 因而漏检。
   - **判定（高）**：用户在左列或顶栏点开成员菜单时，菜单闪一下即消失，误以为控件坏了，需改为悬停不点或绕道「组设置」（+2 步）。
   - **修复建议**：hover 打开记录触发源（或加短延迟），刚因 hover 打开后首次 click 改为「钉住保持打开」而非切换关闭；补真实 `mouseEnter → click` 回归测试（代价：低）。

2. **H2 · `pool.send()` 在 `dirtyMcpChats` / 关闭态先 `await close()` 未先占单飞，并发交接穿透 `target-busy`**
   - **事实**：`src/pool.ts:1803-1818` 对 `dirtyMcpChats`（任何成员增减后标脏）、`closing`、`processSettled` 分支均先 `await this.close(chatId)` 再递归 `send()`，期间 `existing.busy=false` 且 `starting` 未占位（违反 LESSONS §3.4）。探针向刚入组带 `dirtyMcp` 的 `B` 连续批准两条不同原帖交接，第 2 条穿透 `assertSendable`，房间写入脏帖 `seq:6` 后在 `seq:7` 以 `stopReason:'error'` 失败。
   - **判定（高）**：用户刚拉成员入组后连点两处交接或快速 `@` 同成员，不报「正忙」而是发出多余帖子并炸出红错卡，需重发并容忍脏记录（+2 步）。
   - **修复建议**：在 `send()` 首个 `await` 前即占位 `starting`（或独立单飞锁），并让 `assertSendable` 识别刷新关闭中的会话；补 `dirtyMcp` 并发交接必拒 `target-busy` 回归（代价：中）。

3. **H3 · 直聊专注视图空闲时无 `⋯ → 回到顶部`，且与群房间共用草稿键发生串草稿**
   - **事实**：① `src/client/GroupRoomView.tsx:2255` 在 `focusMode` 隐藏已结算卡 `actions`（仅运行卡有 `⋯ → 回到顶部`），顶栏 `⋯` 直开 Bot 设置（`13-focus-tester-done.png` 全页 0 处「回到顶部」）；② `GroupRoomView.tsx:3350` 写死 `groupDraftKey(group.id)`，群房间输入 `@架构师 半截草稿` 后点进直聊，草稿原样出现在直聊输入框（`25-draft-leak-group-to-focus.png`）。
   - **判定（高）**：用户在直聊翻阅多轮历史时空闲态根本找不到「回到顶部」只能手滚；从群房间切进单 Bot 直聊易把群草稿误发给该 Bot（+1~3 步）。
   - **修复建议**：将「回到顶部」纳入直聊顶栏 `⋯` 菜单（常驻可用）；直聊草稿键改为含 `focusChatId` 的独立键（代价：低）。

4. **H4 · 跨组 Fork 静默丢弃自定义 Emoji 头像，且原 Bot 留在候选首位易致同组重复 Fork**
   - **事实**：`src/pool.ts:2656-2667` 构造 `forkedBot` 漏传 `avatar`。真机将带 `🧭` 的「架构师」fork 进「跨组联调组」，`registry.json` 新 Bot 无 `avatar` 退回几何图（`21-group2-after-fork.png`）；且原 Bot 仍留在组设置「添加成员」候选首位，连续点击在同组 fork 出两个同名副本。
   - **判定（高）**：用户跨组复用已设头像的 Bot 时辨识度丢失，且易手快在同组 fork 重复成员，须手动补头像或删多余 Bot（+2~4 步）。
   - **修复建议**：`addGroupBot` 补拷 `bot.avatar`；候选列表对本组已存在 `forkedFrom === bot.id` 的源 Bot 标注「已 fork 至本组」或置后（代价：低）。

5. **H5 · 全角 `＠`（U+FF20）被提及解析与补全完全忽略，静默错投给默认/上轮回复者**
   - **事实**：`src/room-mentions.ts:452,479` 与 `GroupRoomView.tsx:224` 仅匹配 ASCII `@`。真机中文输入法输入 `＠架构师 …` 时不弹补全，发帖直接落入隐式路由（无默认组报错，有默认组直接唤醒错误 Bot）。（注：`@Ｒｅｖｉｅｗｅｒ` / `@＠Reviewer` 已正确拦截。）
   - **判定（高）**：中文用户误打全角 `＠` 点名某 Bot 时无任何提醒即唤醒错误成员，须急停错人再重发（+2 步）。
   - **修复建议**：句首与词界全角 `＠` 统一纳入补全/解析，或明确报错提示使用半角 `@`（代价：低）。

6. **H6 · `groupEqual` 漏比 `blockedTaskCount`、`chatEqual` 漏比 `latestUsage/releasedAt/groupName`**
   - **事实**：`src/client/workbench-source.ts:45-62` 未比 `blockedTaskCount`——真机「测试员」建受阻任务 `T-1` 后右栏已显「受阻 1」，左列群组行全程未亮琥珀点（`13-focus-tester-done.png`）；`src/client/snapshot-equal.ts:31-65` 未比 `latestUsage`/`releasedAt`/`groupName`，仅用量或组名变化时前端吞掉更新，上下文环与 `>80%` 预警滞后。
   - **判定（高）**：用户在左列巡检多组时漏看受阻任务与 `>80%` 预警，需逐组点开或等无关改动才刷新（+1~2 步）。
   - **修复建议**：补齐 `groupEqual`（`blockedTaskCount`）、`chatEqual`（`latestUsage`/`releasedAt`/`groupName`）及 `botEqual`（`model/effort/avatar/forkedFrom`）（代价：极低）。

7. **H7 · 受阻卡仅查 `assigneeChatId` 忽略 `blockedOn` / 交接回复漏写 `changedFiles` / Codex 静默丢图**
   - **事实**：① `SharedDomainPanel.tsx:1708` 仅按 `assigneeChatId` 找接手人，真机 `T-1` 为 `blocked` 且 `blockedOn:"架构师"`（无 `assignee`），右栏受阻卡缺实心「请 架构师 接手」主钮（`13-focus-tester-done.png`）；② `pool.ts:3537-3553` `approveGroupHandoff` 落盘回复漏 `changedFiles`，被交接 Bot 改文件后无交付物条；③ `connection-codex.ts:584-594` `toCodexInput` 静默跳过 `image` 块且无前置拦截（读码确认）。
   - **判定（高）**：受阻卡明写等某人却没有一键接手按钮（须回对话流找交接条，+2 步）；交接改完代码缺直达预览；向 Codex Bot 发图对方静默看不见且用户不知情。
   - **修复建议**：受阻卡优先按 `blockedOn` 匹配同组成员再退 `assigneeChatId`；交接回复补 `changedFiles`；Codex 发图前置拒绝并给清晰文案或补图块传输（代价：低~中）。

### 中（4 项）

8. **M1 · 同名 Bot 的 `explicitMentionPicks` 删改重打绕过拦截，且交接提议静默选首位同名**
   - **事实**：`GroupRoomView.tsx:3675-3687` 仅凭 `lowerDraft.includes('@name')` 保留已选 ID（删掉重打仍沿用旧 ID，删首位留次位错绑首位）；`room-mentions.ts:333-388` `extractReplyHandoffProposals` 线性取首位同名且交接条不显 `cwd`。
   - **判定（中）**：同组同名时改写草稿或批准交接可能唤醒错的同名 Bot（+2 步）。
   - **修复建议**：按精确顺序/范围维护已选提及；同名交接提议展示 `cwd` 或要求消歧（代价：中）。

9. **M2 · 直聊视图底栏上下文环在当前 Bot 未上报时回落展示他人百分比**
   - **事实**：进入 0 轮未上报的「测试员」直聊，底栏直接显示「上下文已用 1.4%」（实为「架构师」用量，`10`/`11`），不标姓名易误导。
   - **判定（中）**：用户误判当前 Bot 已耗上下文，需点开弹层二次核实（+1 步）。
   - **修复建议**：直聊态主环严格绑定当前 `focusedChatId`（未上报显「未上报」），保留 `>80%` 预警角标（代价：极低）。

10. **M3 · `updateBot` 改名未刷新活会话 MCP 上下文，且任务 MCP 提示残留废弃 `## 进行中` 语法**
    - **事实**：`pool.ts:2386-2400` 改名未调 `refreshGroupMembersContext`；`pool.ts:3994,4019` `create_task`/`update_task` 提示仍写 `"## 进行中"`（D108 已废弃整板 Markdown 写法）。
    - **判定（中）**：Bot 改名后活同伴仍呼旧名；Bot 偶发按提示写黑板被拒多绕 1 轮工具调用。
    - **修复建议**：`updateBot` 改名触发刷新；两处提示改为 `write_own_board({ text, kind: "current" })`（代价：极低）。

11. **M4 · `callPanel` 漏列 14 个 `workbench*` 端点，且直聊来源交接在主房间缺失来源徽章**
    - **事实**：`chats-source.ts:114-121` 漏列 `workbenchCreateBot`/`workbenchOpenPath`/`workbenchApproveHandoff` 等，旧宿主抛裸 `PanelRemoteError` 而非重启引导；在直聊点「允许」交接后，主房间 `seq:4` 无 `← 由 测试员 交接` 标（`18-handoff-architect-done.png`）。
    - **判定（中）**：旧宿主报错难懂；主房间看不出交接链路（+1 步展开直聊溯源）。
    - **修复建议**：改前缀匹配 `workbench`；直聊来源交接同样渲染来源徽章（代价：极低）。

---

## 三、未验证项（如实说明）

1. **Codex 真机发图与审批**：未在本轮启动真实 `codex app-server`，H7 中 Codex 丢图为读码确认（`connection-codex.ts:584-594`）。
2. **2 小时真实墙钟等待与真机 `agy` 600s+ 后台任务**：2h 封顶（核常量 `7_200_000 ms`）与 6 条 D110 保活/成员变动/静默 daemon 路径通过真实 `AcpSessionPool` + 真实 `dsh-subprocess-local` + 确定性 ACP 子进程验证；未真等 10 分钟或 2 小时。
3. **DSH 桌面端原生快捷键（`⌘⌥A`）与独立访达窗口置前目视**：在隔离 Web 环境执行；访达与默认应用通过真机点击 → 宿主 `workbenchOpenPath` → `/tmp/d113-func/bin/open` 实录 `open -R` / `open` 并以 `/usr/bin/open -g` 真执行返回 0，未截用户桌面前台窗口。
4. **遗留 1.9.3 双 `chatId` 升级路径与 1295 全量单测**：本轮专注 1.9.6 端到端行为与源码核查，未跑全量单测，未构造 1.9.3 旧私聊升级数据。
