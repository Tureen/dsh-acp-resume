# D101-F 左列信息架构：Bot 挂组下与 10×10 扩展设计（`1.9.2` · 只读）

- **定位**：替换 `D101-B` 第五节的左列平行列表，与 `D101-B / C / D` 共同构成 **`1.9.2`「Bot 群组」**完整规格。解决 10 组 × 10 Bot（100+ Bot）平铺翻找难题，支持同一 Bot 跨多组协作。

---

## 一、信息架构与行密度（严守 2 层，绝不做三级树）

```text
[🔍 搜索 Bot / 组名 / 工作区]  [+]               ← 顶栏搜索替代全局 Bots 段
群组
  ▾ Toolhub 专题               2 成员 · 1 运行中  ← 点击进房间，点箭头/←→折展
      ● 主设计架构师  [主 Bot]        ~/kwork…   ← 缩进 18px，严格 1 行
      ○ 竞品分析架构师                ~/open-…
  ▸ 订单迁移                        10 成员      ← 全空闲默认折叠（不挂载子行）
未入组的 Bot (3)                                  ← 刚建或已从全部组移出的 Bot
▸ 其他 (N)                                        ← 默认折叠：僵尸空壳 + 历史无主
```

- **默认折叠规则**：无用户手动覆盖时，**「当前选中组」与「含运行中/报错成员的组」默认展开，全空闲组默认折叠**（10×10 全展 = 110 行撑爆视口，聚焦活组最省眼）。用户手动折/展按 `groupId` 记入 `localStorage` 覆盖集；搜索有词时临时展开命中组，不覆写持久化状态。

---

## 二、多组会话模型结论（实证定案，零破 D6）

- **硬事实**（`src/pool.ts:901, 2082, 2650`）：`groupOfChat(chatId)` 是 1:1 映射，组 MCP 能力令牌 `{ kind: 'group', chatId }` 全靠它定组。若把同一 `chatId` 挂进两组，**不仅撞 D6 单飞锁**，还会导致跨组 `read_peer_turns` 泄露、踢人连带吊销与 `instructions` 冲突。
- **定案：同一 Bot 在不同组使用各自专属会话（1 `botId` : N 组专属 `chatId`）**。
  - **共用**：`BotProfile`（名/职责/后端/默认 `cwd`）与 `bots/<botId>/MEMORY.md`（长期记忆）。
  - **按组隔离**：每组独立 `chatId`（独立上下文、独立进程可真正并行跑、独立组令牌）与独立黑板 `groups/<groupId>/boards/<chatId>.md`。
  - **代价极低（不改 `RegistryEntry` 格式）**：无需新增 `groupId` 字段，`groupOfChat(chatId)` 即唯一真相源；新增 `addGroupBot(groupId, botId)` 入组时优先复用该 Bot 未入任何组且零轮的空闲会话，否则自动 `startBotChat(botId)` 建组专属会话；Bot 详情顶栏「历史会话」下拉经 `groupOfChat` 动态标注所属组名（`Toolhub 专题` / `单聊`）。**附带红利**：彻底根除「入组前 1:1 私聊暴露给同组」的隐私风险。

---

## 三、顶栏搜索与快捷键

- **搜索范围**：纯子串不区分大小写（零正则 ReDoS），同时匹配 **组名 / Bot 名 / `cwd` / `purpose`**；命中组自动展开仅显匹配成员（命中组名则显全组），未命中组隐藏；清空即刻恢复折叠态。
- **快捷键**：`⌘⌥A` / `Ctrl+Alt+A` 切入「Bot 群组」不变；面板内非输入态按 `/`（或 `⌘K`）聚焦搜索框，`↑/↓` 移动、`Enter` 打开、`Esc` 清空并返焦点。

---

## 四、Bot 完整信息视图与面包屑（不弹窗、不跳页）

- 选中状态扩为 `{ kind: 'bot', botId, chatId, fromGroupId? }`。点某组下成员行，右主区原位切至该 Bot 详情：
  - **顶栏面包屑**：**`<组名> › <Bot名>`**（点击 `<组名>` 直接返回该群房间；从未入组点进则无组面包屑）。
  - **完整信息呈现**：主区看该组专属会话流（顶栏下拉可切此 Bot 其他组/单聊历史会话），并可在详情内直接查看 **Bot 长期记忆（`MEMORY.md`）** 与 **本组黑板（`fromGroupId` 对应的 `boards/<chatId>.md`）**；从不同组点进同一 Bot，记忆同一份、黑板自动切换为来源组那一块。

---

## 五、性能不变量与空态过渡（10 组 × 10 Bot / 150+ 成员行）

- **性能四条硬约束**：① 折叠组**条件卸载**成员行（绝不用 `display: none`，守 D62/D77）；② `d100Enabled===true` 时跳过 `MainMonitor.tsx:880` 的 `groupMonitorChats` 与 `ownerSessionId` 标题查表；③ `GroupTreeRow` / `GroupMemberRow` 均 `React.memo` 仅接单对象与稳定回调，复用 `workbench-source.ts` `reconcileList` 结构共享；④ 左列 `StateDot` 恒 `still`（0 运行动画，守 D56）。
- **空态与过渡**：0 组时左列置顶轻量引导「新建第一个群组」（已有 Bot 列在「未入组的 Bot」）；Bot 从所有组移出后自动回落「未入组的 Bot」；活跃无主快速直聊若存在则归入可折叠「快速直聊」，零轮无标已释放空壳 + 历史无主非直聊收进底部默认折叠「其他 (N)」，数据不删。

## 窄栏:DSH 左侧栏折叠时的布局(用户 1.9.0 真机截图)

**现象**:DSH 左侧栏收成窄条后,面板左列标题「ACP 工作台」被挤成**竖排**(5 个字一行一个),「1 运行中 · 共 448 个」也折成三行;左列其余内容(组行、Bots、已释放)仍按 264px 排。

**根因**(`MainMonitor.tsx:331`):`railHeader.paddingLeft = calc(var(--dsh-frame-leading-clearance, 0px) + 14px)`——DSH 侧栏折叠时,macOS 红绿灯要让位,DSH 把让出的距离写进 `--dsh-frame-leading-clearance`(本机约 130px)。我们**只给 header 的左内边距加了这段**,左列宽度(`rail.width: 264`,第 314 行)没跟着加——内边距吃掉一半,标题只剩几十像素。DSH 自己的面板(`ui-layout` 的其他 `main` 槽占用者)是**整个列加宽**而不是只加 padding。

**修**:
1. 左列宽度 = `calc(264px + var(--dsh-frame-leading-clearance, 0px))`——整个列跟着让位,不只 header;`railHeader.paddingLeft` 改回固定 14px(让位已算进列宽)。
2. 右主区不受影响(`flex: 1` 自动收窄)。
3. 标题行:`whiteSpace: nowrap` + `overflow: hidden` + `textOverflow: ellipsis`——改名后「Bot 群组」4 字,即使再窄也该省略而不是竖排;统计行同样 `nowrap`。
4. **真机验收**:DSH 左侧栏**折叠 / 展开**两种状态各截一张,量左列宽度和标题行高(标题必须单行);与 DSH 自带的「插件」「自动化任务」面板并排比——它们折叠时标题怎么排,我们照它们。
