# Bot 群组设计系统（`DESIGN-SYSTEM.md` · v1.9.3）

> 本文件是 `dsh-acp-resume`「Bot 群组」工作台（`main` 槽）及配套侧栏详情的**唯一视觉与交互设计事实源**。所有视觉取值均标明出处（**DSH** = rc.5 `ui-theme` / `ui-primitives` / `ui-chat`；**Orca** = `orca@19f0a425` `NativeChat*` / `BotGroup*`；**自定** = 针对多 Bot 协作的补充与取舍理由）。
>
> **硬守则（不可妥协的产品与工程底线）**：`src/run.ts` 不动；D88 样式门禁（零裸字号、零 ASCII `·` 分隔符）；D62/D77（折叠即卸载、单展开 `≤1`、离屏 `0` 动画）；面板对人纯只读（仅留二次确认清空逃生口）；**共享域固定右栏（无开关、不切页签）**；单聊正文不截断、群房间按需单展开看全文（无「已省略」免责文案）；多轮连续流（虚拟滚动视口外真卸载，不隐藏历史轮）；建组可空、主 Bot 可选；同 Bot 可在多组；`d100Enabled` 时左列不渲染带主会话归属的会话；`acp-monitor` / `⌘⌥A` 不改。

---

## 一、核心气质与三大设计取舍

**一句话定位**：**DSH 原生中性皮肤 × 编辑器式低噪文档流 × Orca 多 Bot 协作骨架**。

1. **取舍一：单聊维持无框连续全文流，群房间改「≤5 行结论卡」防多 Bot 堆积**（出处：DSH `ChatView.tsx` + Orca `NativeChatTranscriptColumn` + **D103 1.9.3 修订**）
   - 群房间与 Bot 详情共享 `conversation-flow.tsx` 连续流原语与 `@tanstack/react-virtual` 虚拟滚动（视口外真卸载、底部居中 `↓` 回底钮、`paddingEnd: 48px` 零遮挡、展开时冻结尾随）。用户帖靠右对齐中性气泡自明身份（删「你」顶行），群房间内长帖（≥3 行或 >160 字）收为首行 +「查看指令」。
   - **1:1 Bot 详情页（含组专属会话与私聊）保持连续全文流不变**，无卡片外框。
   - **群房间例外（D103）**：单帖常同时唤醒 3+ Bot 各回 2000 字，摊开全文会占满 3–4 屏。群房间回复默认以**无重外框的 ≤5 行结论卡**呈现（落在 `--dsw-alias-bg-base`，左侧 2px `border-l2` 弱导轨 + 底部 `0.5px border-l2` 轻分隔）：① 状态头 1 行 + ② 首段结论（`extractReplySummary` 取首个空行前段落，`-webkit-line-clamp: 3`，严禁写回受信任指令）+ ③ 交付物（`FileTypeIcon` 文件入口）与共享域活动合并单行（无则隐藏）。点击原位展开完整 Markdown 与过程（全房间单展开 `≤1`，`Esc` 收起归焦）。
   - **组会话 vs 私聊边界（D103）**：从群房间点「打开完整会话 ↗」或左列组成员行严格打开该 Bot 的群专属会话（头 `<组名> · <Bot 名>` + `← 回到组`，底注「在这里发的消息会出现在群房间里」，发消息双向写回 `groups/<id>.jsonl` 仅唤醒该 Bot）；独立私聊标「与 `<Bot 名>` 的私聊」与「私聊，群里看不到」，绝不入群。
   - **追问忘 `@` 隐式路由（D103 Node 15）**：无 `@` 帖子默认投给最近一条 `completed` 回复的成员（无或上一条是自己帖才落回默认接话），`ReplyPicker` 与服务端共用 `src/group-reply-target.ts` 实时显「将回复：`<Bot>` ▾」。
2. **取舍二：状态行极简降噪，成功态静默**（出处：DSH `TurnProcessNodeView` + D73 工具完成静默）
   - 成功完成的轮次**不画绿色状态点、不写粗体 `#1` 序号、不常驻绝对时间与复制钮**。过程折叠收进单行状态头内（`已完成 · 4秒 ▸`），仅运行中/异常/中止带状态点或警示色；低频动作（快捷回复、复制、`⋯`）退至 hover 或末轮常显。
3. **取舍三：共享域作为固定协作参照栏，不与对话流争焦点**（出处：用户定稿 + 自定）
   - 群房间右栏常驻固定展示「群组工作事项 + 黑板」，**不设开关、不切页签**。右栏采用低饱和微差面（`--dsw-alias-bg-base` + `0.5px border-l2` 边界）与更紧凑的次阶/元信息字阶，让视觉主焦点始终留在中间 736px 对话流，同时抬眼即可核对受阻事项与队友沉淀结论。

---

## 二、字阶（Typography）

全站严禁裸写 `fontSize: 13` 等数字（D88 lint 强拦），只允许使用 `panel-chrome.tsx` 导出的以下 **5 档 token**。字体栈统一继承 `--dsw-font-family`（代码走 `--ds-font-family-code`），字重仅用 **`400` / `500` / `600`**（出处：DSH `design-platform.css:1` 明确 Figma `510` 在非可变字体下跨平台不稳定，禁用）。

| 档位 | Token（`panel-chrome.tsx`） | 默认计算值 | 字重 | 行高 | 颜色 Token | 唯一允许用途 | 出处 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **T1 页面/弹窗标题** | `FONT_SIZE_HEADING`（新增） | `15px`（`calc(--dsh-content-font-size + 1px)`） | `600` | `22px` | `--dsw-alias-label-primary` | 群房间顶栏组名、Bot 详情顶栏名、左列顶标题、Modal 标题 | DSH 面板/弹窗标题 |
| **T2 对话正文** | `FONT_SIZE_BODY` | `14px`（`var(--dsh-content-font-size, 14px)`） | `400` | `calc(24px + var(--dsh-content-font-delta, 0px))` | `--dsw-alias-label-primary` | 用户帖正文、Bot 回复正文、Bot 单聊正文（**三处 100% 同源**）、输入框文本 | DSH `MarkdownText variant="body"` + Orca 同源原则 |
| **T3 次阶行与标签** | `FONT_SIZE_SECONDARY` | `13px`（`var(--dsh-content-font-size-secondary, 13px)`） | `400`（名/按钮/段标题 `500`） | `20px`（紧）/ `24px`（行） | `--dsw-alias-label-primary` / `secondary` | 左列组行与 Bot 行、群状态头 Bot 名、共享域任务标题/黑板作者、弹窗表单标签、思考块正文 | DSH `DisclosureRow` / `MarkdownText compact`（D76） |
| **T4 元信息与次级 chrome** | `FONT_SIZE_SMALL` | `12px`（`var(--dsw-font-markdown-small-font-size, 12px)`） | `400`（段头 `500`） | `18px` | `--dsw-alias-label-secondary` / `tertiary` | 共享域段副标题、状态头路径/耗时展开钮、左列段头与计数、表单辅助说明、按钮 `sm` | DSH `markdown-small` + D76 |
| **T5 微标注与徽标** | `FONT_SIZE_MICRO` | `11px`（`calc(--dsh-content-font-size-secondary - 2px)`） | `400`（徽标 `500`） | `16px` | `--dsw-alias-label-tertiary` | 时间戳、`Tag` 文字（`主 Bot`/`AI`/`受阻`/`插话`）、活动轻量提示条、Diff 增删统计 | DSH `turn-blocks` diffStat + D88 |

> **分隔符铁律**：行内并列元信息一律用 `<MetaDot />`（2×2 圆形点，继承 `--dsw-alias-label-tertiary`），**严禁**在文案或 JSX 中出现 ASCII `·`（D76 / D88）。

---

## 三、间距刻度（Spacing Scale）

严格采用 4px 基数的 **6 档刻度**（出处：DSH `ChatView.module.css` + `ui-primitives` 布局惯例）：

| 档位 | 数值 | 典型用途 |
| --- | --- | --- |
| **S1** | `4px` | 紧邻元素间隙：状态点↔文字、图标↔文案、过程块↔过程块（DSH `ChatFlow`）、用户气泡↔底部时间行 |
| **S2** | `8px` | 控件内紧凑组合：工具栏按钮组、卡片内行距、工作事项卡片垂直间距、左列条目内边距、输入框底部动作条 |
| **S3** | `12px` | 呼吸与内边距：过程区↔正文呼吸距（DSH `ChatFlow`）、卡片内边距（`10px 12px` / `12px`）、右栏区块内边距、成员条横向间距 |
| **S4** | `16px` | 区块与容器边界：对话流左右最小留白、顶栏水平内边距、用户气泡→Bot 回复的组内间距、共享域「工作事项」↔「黑板」段间距、弹窗表单字段间距 |
| **S5** | `24px` | **对话轮间自然留白**（上一轮结束→下一轮用户帖起始，**替代横线**）、弹窗内容内边距、空态图标与文案间距 |
| **S6** | `32px` | 页面级空态上下留白、对话流底部滚动缓冲（`turnSpacer`） |

---

## 四、颜色与深浅主题（Color & Theme）

**铁律**：零硬编码 RGB/Hex（测试或主题文件外不允许写 `#xxx` / `rgba(...)`），全部走 `design-platform.css` 的 `--dsw-alias-*` 语义 token，确保 `body[data-ds-dark-theme]` 零额外适配即可保持高对比度（出处：DSH `design-platform.css:176-475`）。

| 语义角色 | CSS Token | 浅色实际色 | 深色实际色 | 用途 |
| --- | --- | --- | --- | --- |
| **主画布底** | `--dsw-alias-bg-base` | `#ffffff` | `#151517` | 对话流、共享域右栏、主区底 |
| **左列侧栏底** | `--dsw-specific-sidebar-fill` | `#f9fafb` | `#1b1b1c` | 工作台左列（与右主区形成极克制的明暗分层） |
| **中性卡片/气泡底** | `--dsw-alias-card-fill` | `#fafafa` | `#212123` | 用户气泡、工作事项卡、黑板卡、输入框表面 |
| **卡片悬停底** | `--dsw-alias-card-fill-hover` | `#f5f5f5` | `#292929` | 可点卡片/条目 hover |
| **交互悬停 / 选中** | `--dsw-alias-interactive-bg-hover` / `--dsw-specific-sidebar-nav-item-active` | `rgba(38,49,72,.06)` / `#ebeef2` | `rgba(255,255,255,.08)` / `#43454a` | 左列行 hover 与当前选中项 |
| **极细结构边界** | `--dsw-alias-border-l2`（统一 `0.5px`） | `rgba(0,0,0,.10)` | `rgba(255,255,255,.12)` | 三栏分界线、顶栏底线、卡片/气泡描边 |
| **强边界 / 选中框** | `--dsw-alias-border-l3` / `--dsw-alias-border-selected` | `rgba(0,0,0,.12)` / `#adb2b8` | `rgba(255,255,255,.16)` / `#adb2b8` | 输入框、浮起按钮、高亮定位框 |
| **文字四级** | `label-primary` / `secondary` / `tertiary` / `caption` | `#0f1115` / `#61666b` / `#81858c` / `#adb2b8` | `#f9fafb` / `#cfd3d6` / `#adb2b8` / `#81858c` | 标题正文 / 次要说明 / 元信息时间戳 / 占位符 |
| **品牌与进行中** | `--dsw-alias-state-business-primary` / `-tertiary` | `#4176e6` / `#e4edfd` | `#7aaaff` / `#34415b` | `@mention` 芯片、`主 Bot` / `进行中` Tag、链接色 `--dsw-alias-link`、焦点环 |
| **受阻 / 警示（`blocked`）** | `--dsw-alias-state-warn-label` / `-primary` / `-tertiary` | `#dd8629` / `#f59e0b` / `#fef5e7` | `#dd8629` / `#f59e0b` / `#27241f` | 受阻事项置顶卡微底 + 阻塞原因文字 + 房间受阻活动提示 |
| **运行 / 成功** | `--dsw-alias-state-success-primary` / `-tertiary` | `#22c55e` / `#e6faed` | `#22c55e` / `#233c2c` | 仅限**实时运行中**状态点（成功完成态静默不用绿） |
| **错误 / 危险逃生口** | `--dsw-alias-state-error-primary` / `--dsw-alias-interactive-bg-hover-danger` | `#ec1313` / `rgba(236,19,19,.05)` | `#f25a5a` / `rgba(242,90,90,.15)` | 失败回复、报错条、「清空此黑板 / 彻底清除 / 删除」确认操作 |

---

## 五、圆角、边框与阴影（Shape, Border & Elevation）

出自 DSH `base.css` 与 `gradient-shadow-text.css`：

| 元素类型 | 圆角 | 边框 | 阴影 | 理由 |
| --- | --- | --- | --- | --- |
| **微标签 / `@mention`** | `var(--dsw-radius-xs, 4px)` | 无（`Tag` 自带） | 无 | 贴合行内阅读基线，不撑开行高 |
| **左列行 / 菜单项 / 按钮** | `var(--dsw-radius-sm, 8px)` | 无（hover 显底） | 无 | 对齐 DSH 左侧导航行 |
| **共享域工作事项卡 / 黑板卡** | `10px`（`CARD_RADIUS`） | `0.5px solid var(--dsw-alias-border-l2)` | 无 | 对齐 `PanelCard`（D79），轻量分组不抢主戏 |
| **用户消息气泡 / 输入框** | `var(--dsw-radius-md, 12px)` | `0.5px solid var(--dsw-alias-border-l2)` | 输入框无（focus 改 `border-selected`） | 中性克制，避开 20px IM 药丸感（D101-D） |
| **浮层菜单 / `@` 补全 / 回底钮** | `var(--dsw-radius-md, 12px)`（回底钮 `9999px`） | `0.5px solid var(--dsw-alias-border-l3)` | `var(--dsw-elevation-panel)` | 与画布有清晰浮起层级 |
| **弹窗（Modal）** | `var(--dsw-radius-lg, 16px)` | 官方 `Modal` 自带 | `var(--dsw-elevation-prominent)` | 全走官方 `Modal`，禁自造遮罩 |

### 何时用卡片壳、何时坚决不用（铁律）
- **绝不用卡片壳**：Bot 回复正文、Bot 单聊的每一轮、轮与轮之间的边界、运行态摘要行（全部直接贴在 `--dsw-alias-bg-base` 画布上，**零外框、零轮间横线、零 3px 彩色左竖条**）。
- **克制使用卡片壳**：仅三处——① 右对齐用户消息气泡（与左对齐 Bot 正文形成清晰说话人几何对照）；② 右侧共享域的每条工作事项与每块 Bot 黑板（作为独立数据对象区分归属与操作边界）；③ 失败/异常提示块与文件预览卡。

---

## 六、动效规范（Motion）

全部走 DSH `base.css` 曲线 `--ds-ease-in-out: cubic-bezier(0.4, 0, 0.2, 1)`：

- **允许有动效的场景（仅 4 类）**：
  1. `0.1s`（`--ds-transition-duration-fast`）：按钮/列表行 hover 背景、折叠箭头 `▸` 旋转 `90deg`、卡片操作区 hover 淡入（`opacity`）。
  2. `0.2s`（`--ds-transition-duration`）：输入框聚焦边框色、点击活动芯片定位到右栏条目时的柔和边框高亮（1.4s 后自然消退）。
  3. 流式跟底：新帧到达且 `followingTail === true` 时即时贴底（不加 `smooth` 滞后动画，防滚动抖动）；点击回底悬浮钮可用平滑滚动。
  4. **仅在途活跃态**的微光文字（`TextShimmer active`）与官方 `StateDot state="running"`（仅限于当前主视口可见的在途对话，非静态列表）。
- **绝对禁止动效的场景（硬约束）**：
  1. 左列与共享域右栏所有圆点一律挂载 `data-dot-still=""`（`animation: none`，D56），**0 个后台常驻动画**。
  2. 离屏面板 / 不可见页签标注 `data-detail-offscreen=""` 停全部动画（D62/D77）。
  3. 禁止使用闪烁骨架屏（skeleton pulse）、弹窗弹跳（bounce）、列表重排位移动画。

---

## 七、三栏布局与视觉边界（Layout Geometry）

```text
┌───────────────────┬──────────────────────────────────────────┬──────────────────────┐
│ 左列（导航树）     │ 中间主区（群房间 / Bot 详情）             │ 固定右栏（仅群房间）  │
│ 244px (900px:216) │ flex: 1, min-width: 380px                │ 288px (900px:256px)  │
│ bg: sidebar-fill  │ bg: bg-base                              │ bg: bg-base          │
│                   │ 顶栏 48px + 内容列 max-width:736px 居中   │ 顶栏 48px 对齐       │
│                   │ 底部输入区 max-width:736px 居中           │ 群组工作事项 + 黑板   │
└───────────────────┴──────────────────────────────────────────┴──────────────────────┘
                     ▲ 0.5px border-l2                          ▲ 0.5px border-l2
```

- **三栏顶栏基准线对齐**：左列顶栏、中间主区顶栏、固定右栏顶栏**统一高度 `48px`（单行）**，底边用同一条 `0.5px solid var(--dsw-alias-border-l2)` 贯通，消除「三栏顶栏高低错层」的割裂感。
- **宽窄自适应（含 900px 与 DSH 侧栏折叠）**：
  - 宽屏（容器 `≥ 1120px`）：左列 `244px` + 中间 `flex: 1` + 右栏 `288px`（群房间固定展示）。
  - 紧凑屏（`900px` 视口）：左列收至 `216px`、右栏收至 `252px`，中间对话列仍保有 `432px` 舒适阅读宽度，**共享域右栏依然固定可见、不切页签、无开关**，全视口零横向滚动（`scrollWidth === clientWidth`）。
  - 极窄回退（容器 `< 720px`，仅极端分屏防崩溃）：对话流与右栏改为纵向自然分段滚动，依然不引入页签切换。
- **左列入口窄栏态**：DSH 左侧主栏折叠至 `56px` 时，入口按钮切换为 `36×36` 居中透明图标钮（`data-acp-workbench-entry="rail"`），无竖排文字溢出，悬停右侧弹出官方 `Tooltip`（含快捷键 `⌘⌥A`）。

---

## 八、控件规范（Components & Controls）

1. **按钮四层级（全走官方 `Button`）**：
   - **Primary**（`variant="primary"`）：每屏/每个弹窗至多 1 个核心主动作（弹窗确认提交、发送按钮）。
   - **Outline / Secondary**（`variant="outline"`）：顶栏次级入口（「+ 新建」菜单钮、弹窗「取消」钮）。
   - **Ghost**（`variant="ghost"`）：顶栏图标钮（组设置、刷新、`⋯` 菜单）、状态头内嵌动作。
   - **Icon-xs / 极简图标钮**（`24×24` 或 `26×26`）：回复行 `↩`（快捷回复）、`■`（单点停止）、`⋯`（更多/安全操作），**必带 `aria-label` 与 `title`**。
2. **连续流状态行（对齐 DSH `ChatView`）**：
   - **Bot 详情（1:1 连续流）**：`已完成 · 4秒 ▸`（单行 `24px`，`T4` 弱色；成功态无绿点、无 `#1` 粗号、无常驻绝对时间与复制；悬停显示复制与 `⋯` 菜单，末轮操作行常显）。运行中显示 `StateDot(running)` + `正在思考…` / 实时过程摘要 + 耗时；异常显示 `StateDot(error)` + 红色状态 + 耗时。
   - **群房间（多 Bot 协作流）**：`[仅运行/异常时 StateDot] Bot名  工作区缩写   已完成 · 4秒 ▸   [hover: ↩ ⋯]`（运行中 `■` 常显）。收起态严格 2 块（1 行状态头 + 正文），展开 `TurnBlocks` 满宽对齐正文列、按 `Esc` 收起并归焦。
3. **Bot 详情顶栏（去三行厚重头）**：
   - 压成单行 `48px` 顶栏：左侧面包屑（若从组进入：`组名 › Bot名`，点组名回房间；否则 `Bot名`）+ 工作区缩写（`T4` 弱色）；右侧模型/强度摘要按钮（点开展开单行设置抽屉或 `DisclosureRow`，常态不占整行）+ `+ 新会话` + `⋯`（Bot 设置 / 历史会话 / 加入组）。
4. **群房间轻量活动提示（不与 Bot 正文重复）**：
   - 回复正文下方紧跟极轻的一行内联链接（`T5` 11px，无厚重胶囊框）：仅显示短标识 + 动作，如 `T-1 受阻 ↗`（琥珀色，点击高亮定位到右栏对应条目）、`黑板已更新 ↗`（弱色），不再把整句摘要再复述一遍。
5. **弹窗（Modal）规范**：
   - 全部走官方 `Modal`（带 `closeLabel`、`data-modal-autofocus`、Esc 关窗焦回原触发钮）。
   - **字段顺序**：核心身份（名称）→ 关键绑定（后端 / 工作区 / 成员）→ 可选补充（简介 / 主 Bot）→ 风险告知（放底部弱色提示）。
   - **按钮顺序**：右对齐「取消（`outline`）」在左、「主确认（`primary`，危险逃生口 `tone="warning"`）」在右；**破坏性确认弹窗**（清空黑板、彻底清除、删除 Bot/组）默认焦点放「取消」防误按回车。
   - **建组弹窗**：允许空组创建、主 Bot 可选（有成员时可指定，空组时自动隐藏或置灰提示「添加成员后可指定主 Bot」）；「添加成员」候选仅列未入组的 Bot（按 `botId` 去重，绝不混入无名空壳直聊）。
6. **链接与右键菜单（D101-G）**：
   - `DetailMarkdown` 在渲染前把 Markdown 链接目标中的 `](file:///abs)` 改写为 `](/abs)`（正文原文不动）。
   - **右侧栏详情**（带 `ownerSessionId`）：走 `MarkdownDelegateProvider` 复用 DSH 文件预览（按 ACP 会话自身 `cwd` 解析）与原生 `useContextMenu`。
   - **工作台内**（无 DSH 会话）：左键文件链接 strictly 只读，在工作台右栏滑出/叠层只读文件预览卡（owner-only `workbenchReadFile`，严格软链解析后校验在 `cwd` 内、≤ 256 KiB 纯文本，`MarkdownText` / `CodeBlock` 渲染，`Esc` 关闭）；右键文件弹出工作台菜单（预览 / 在 Finder 中显示 / 默认应用打开 / 复制路径），右键 HTTP 链接弹出（外部浏览器打开 / 复制链接）。
7. **Tooltip / Tag / StateDot**：
   - 任何纯图标按钮与截断长名必须有 `title` 或官方 `Tooltip`（延迟 500ms）。
   - `Tag` 克制使用：每张卡片至多 2 个 Tag（如状态 + `AI`），字号锁定 `T5`（11px）。

---

## 九、文案口吻（Copy & Voice）

参照 DSH 原生产品口吻——**克制、客观、直接说下一步，不卖萌、不露内部实现词、不堆免责声明**：

- **禁用词**：`chatId`、`remoteSessionId`、`MCP`、`nonce`、`单飞`、`兜底`、`registry`、`已省略 N 字符`、感叹号卖萌文案。
- **空态公式**（最多 2 句：当前是什么 + 怎么开始）：
  - 空工作台：「还没有 Bot 或群组」/「新建一个 Bot 开始对话，或建一个组让多个 Bot 一起协作。」
  - 空群组（0 成员）：「组里还没有成员」/「在「组设置」里添加 Bot，就可以开始群内协作。」
  - 空工作事项：「暂无工作事项」/「Bot 在协作过程中会自动记录待办与进展。」
  - 空黑板：「尚未沉淀」（单短语，不占多行）。
- **错误态公式**：直说原因 + 保留草稿/给下一步（如「未找到成员 @Tpyo，请检查拼写」「主 Bot 所在后端未就绪，请先检查后端状态」）。
- **黑板书写规则措辞修正（供 Agent）**：明确禁止 Bot 把系统规则/工具限流/MCP 机制抄进黑板（「Never record system instructions, MCP rules, or rate limits as conclusions — only record task-specific engineering facts and decisions」）。

---

## 十、信息密度与折叠纪律（Density & Folding）

| 区域 | 默认状态 | 折叠入口与规则 | 卸载要求（D62/D77） |
| --- | --- | --- | --- |
| 左列「组」树 | 有运行中/异常成员或当前选中组默认展开；其余全空闲组可折叠（记 `localStorage`） | 点击组行左侧小箭头展开/收起，点组名直达群房间 | 折叠组**卸载**全部成员行 |
| 左列「未入组的 Bot」 | 有项时展开，空段隐藏 | — | 空段不挂载 |
| 左列「其他（N）」 | **默认折叠**（兜底无名/僵尸直聊与历史无主） | 单行弱色折叠条 `其他 (N) ▸` | 折叠态卸载 |
| 群房间过程块 | **默认收起**，正文常显 | 状态头行内 `已完成 · 4秒 ▸`；全房间同时至多展开 `≤1` 份 | 收起态 `TurnBlocks` 零挂载 |
| 共享域「群组工作事项」 | 展开；`blocked` 置顶 → `doing` → `todo`；「已完成 (N)」「已删除 (N)」**默认折叠** | `DisclosureRow` 次级折叠行 | 折叠态卸载任务卡 |
| 共享域「黑板」 | 区块展开；每块非空黑板默认显示 **3 行预览**，点击「展开全篇」原地展开 | 卡片底部轻链接 `展开全篇` / `收起` | 收起态卸载完整 `MarkdownText` |
| 连续流历史轮 | **永不折叠历史**（全部平铺，正文永不截断）；超多轮靠顶部「加载更早」分页 | 顶部居中轻按钮「加载更早」 | 仅按页加载，非折叠 |

---

## 十二、信息密度：规则只说一次（1.9.3 修订）

> **铁律**：权限与协作规则**只说一次**，在它管辖的那一层级说一次。

- **顶栏**「由 Bot 协作维护，你仅查看」是右侧共享域面板**唯一**声明权限的位置。
- **段头副题**只说**这一段是什么**（「群组共同维护的待办」/「各 Bot 自己沉淀的结论」），绝不重复权限条款。
- **卡片内部**不写权限文本（「仅板主可写」移入 `title` 悬停提示）；工作事项直接显示认领人姓名（去掉「认领：」前缀）；「查看原帖」收进 `⋯` 菜单（避免窄栏折行）；**未沉淀的空黑板**收为单行轻条（`<Bot 名> · 尚未沉淀`），不占整张卡片高度；空事项态配一句可行动提示（「暂无工作事项，在房间里让 Bot 建一个」）。

### 288px 共享域面板实测量化（1 任务 + 2 非空黑板 + 1 空黑板，视口高 736px）

| 指标 | 改前（1.9.2） | 改后（1.9.3） | 变化 |
| --- | --- | --- | --- |
| 权限文案出现次数 | 6 次（顶栏 1 + 副题 2 + 板卡 3） | **1 次**（仅顶栏） | -83.3% |
| 工作事项卡高度（T-1） | 121 px（含折行 `原帖`） | **93 px** | -28 px（-23.1%） |
| 非空黑板卡高度（单张） | 153 px（含独立权限行） | **125 px** | -28 px（-18.3%） |
| 空黑板条目高度（单条） | 77 px（占整张卡） | **30 px**（单行轻条） | -47 px（-61.0%） |
| 四张卡片总高度 | 504 px | **373 px** | -131 px（-26.0%） |
| 736 px 视口可完整显示非空黑板数 | 3 张 | **4 张** | **+1 张 / 屏** |
