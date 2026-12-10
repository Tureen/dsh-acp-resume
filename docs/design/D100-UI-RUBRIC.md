# D100 设计风格与 UI 实现评估尺子（v1.9.0，独立评审）

> 基准来源：① DSH rc.5 `ui-theme`（`design-platform.css` 深浅色 token）与 `ui-primitives` 契约及 `ui-schedule` / `ui-plugin-manager` 主区惯例；② 本仓既有基线（`MainMonitor` 264px 左列 + `ChatDetail` 顶栏、`panel-chrome`、`check-client-style.mjs` D88、D47/D55/D56/D62/D69/D76/D84）；③ Orca 群房间交互结构（仅取单流 + `@` 显式触发 + 折叠回复卡 + Bot 单行导航，**禁搬 Orca 视觉皮肤**）。

## 评估维度（每项须走实测，禁主观形容词）

### A. 视觉一致性
- **检查项**：颜色全走 `--dsw-*` token（无硬编码 hex/rgb）；字号全走 `FONT_SIZE_BODY/SECONDARY/SMALL/MICRO`（零裸数字）；分隔全用 `<MetaDot />`（渲染态零 `' · '`）；外壳走 `PanelCard`（10px 圆角、`0.5px border-l2`、`--dsw-alias-card-fill`、零 3px 彩色左竖条）；左列「组 / Bots / 快速直聊」行高、内边距（`8px 10px`、`8px` 圆角）、选中态（`card-fill` + `border-l2`）及顶部 `calc(var(--dsh-frame-leading-clearance, 0px) + 14px)` 留白与现有 `MainMonitor` 齐平。
- **判定方法**：跑 `node scripts/check-client-style.mjs`；源码 grep 查 `#`/`rgb(` 与裸 `fontSize`；真机 Chromium 并排截现有直聊行与新组/Bot 行，DOM 量 `getComputedStyle`（fontSize/lineHeight/borderRadius/borderColor/backgroundColor）。
- **不通过反例**：`check-client-style` 报错；硬编码 `#2563eb` 当 `@` 气泡底色；Bot 行用了 14px 正文字号或 3px 左侧蓝条；深色 `body[data-ds-dark-theme]` 下出现白底刺眼卡片。

### B. 官方原语使用
- **检查项**：按钮用 `Button`（`primary|ghost|outline|toolbar`、`md|sm`）、菜单用 `Menu`（不可用项走 `disabled` + `disabledReason`）、只读标签用 `Tag`（可点选胶囊须用 `Pill`）、弹窗用 `Modal`（带 `closeLabel`、`data-modal-autofocus` 替代 React `autoFocus`）、折叠用 `DisclosureRow`（挂 `DISCLOSURE_TITLE_CLASS`）、状态点用 `StateDot`、正文用 `MarkdownText`（主回复 `body` 14px，过程 `compact` 13px，禁塞进 `UserMessageBubble`）。
- **判定方法**：静态审新组件 import 与 JSX 标签，对照 `ui-primitives/src/*.tsx` 核对 props；检查是否自造 `<div onClick>` 按钮/自写 portal 下拉/用 `!important` 覆盖官方原语。
- **不通过反例**：给只读 `Tag` 套 `onClick` 当成员筛选器；手写 `position: fixed` 弹窗替代 `Modal`；在 `Modal` 里用 `autoFocus` 破坏返回焦点；把 `MarkdownText` 塞进 `UserMessageBubble` 致换行炸开。

### C. 信息层级
- **检查项**：左列段标题（12px/600 `label-secondary`，空段隐藏）明显弱于条目主名（13px/500 `label-primary`），职责/路径/时间走 11px `label-tertiary`；Bot 左列**仅占一行**（会话切换在右栏顶栏，不做三层树）；房间流里用户帖与 Bot 回复卡一眼可分（角色标识、方向/底色或边界区分明确）。
- **判定方法**：1280px 主区 + 264px 左列实机截图审读；DOM 核对同屏字号阶梯（12px 标题 / 13px 条目名 / 11px 元信息；房间内 14px 主回复 / 13px 过程摘要）。
- **不通过反例**：段标题和 Bot 名同为 13px/500 分不出归属；职责说明和 Bot 名同色同字号挤成一团；左列把 Bot 展开成「Bot → 历史会话」二级树破坏既有密度。

### D. 群房间可读性
- **检查项**：多 Bot 并列回复时每张卡清晰标出 Bot 名、`StateDot`、状态、耗时与 `shortenDisplayPath(cwd)`（异目录成员路径直显防误认）；`@bot` 令牌在用户帖中有清晰但不喧宾夺主的标记；回复卡默认仅露最终答复正文 + 1 行过程摘要（`DisclosureRow` 收起思考/工具）及「打开完整会话 ↗」；超长 Bot 名（32 字符）、深层路径、千字长回复与代码块无横滚溢出。
- **判定方法**：构造 3 异目录 Bot（含超长名/深路径/长回复/代码 Diff）并行回复同一帖，在 1280px 与 900px 视口截图，量 `scrollWidth <= clientWidth` 及每张卡收起/展开两态。
- **不通过反例**：两张 Bot 回复连排看不出哪段属于谁；展开长命令/长路径把整条房间流撑出水平滚动条；32 字 Bot 名把状态点和耗时挤出视野；未 `shortenDisplayPath` 露出 90 字符绝对路径。

### E. 状态完备与 DSH 口吻
- **检查项**：覆盖全部状态——空态（无组/无 Bot/空房间）、错误态（后端未就绪/Codex 不支持组 MCP 降级提示/发帖失败）、加载态、运行中（单/多 Bot 并行）、宽/窄主区（900px vs 1440px）、深浅色主题（`light` + `body[data-ds-dark-theme]`）；所有文案符合 DSH 克制口吻（中文自然、不卖萌、不暴露 `registry`/`mcpServers`/`ownerSessionId` 等内部黑话，中英 locale 完整）。
- **判定方法**：逐态在真机浏览器切换并截屏（含深色主题与 900px 窄宽）；通读 `locales.ts` 新增中英 key 与错误映射。
- **不通过反例**：缺空组/空房间引导只剩一片空白；Codex 成员报错把原始 JSON-RPC/堆栈回显给用户（违 D31）；文案出现「小助手正在努力思考哟」或「请检查 `mcpServers` 注入」。

### F. 交互反馈
- **检查项**：输入框键入 `@` 弹出成员补全（仅列本组成员），支持 `↑`/`↓`/`Enter`/`Tab`/`Esc` 键盘导航且不误提交表单（含中文 IME 组字态不误触发）；发帖后用户帖立即入流并显示目标 Bot 的唤醒/运行态（不卡顿、不双发）；不带 `@` 发帖仅记备忘；未被 `@` 的 Bot 零请求、状态点不动。
- **判定方法**：真机录交互步进——① `@` + 方向键 + Enter 选两 Bot 发送；② 中文输入法组字按 Enter 不误发；③ 不 `@` 发帖；④ 核对宿主网络/池调用日志确认未 `@` Bot 调用次数为 0。
- **不通过反例**：按 `Enter` 选 `@` 补全时顺带把半截消息发出去；不 `@` 发帖后默默唤醒全组或报错阻断；点发送后 2 秒无任何反馈导致用户连点双发。

### G. 性能可见性
- **检查项**：多 Bot 长对话（≥30 帖含大回复）滚动流畅；折叠态 Bot 回复卡**绝不挂载**内部 `TurnBlocks`（打开才挂载，不并排挂多个活流）；列表与非活动页签的 `StateDot` 挂 `data-dot-still`（`animation: none`，守 D56），离屏容器标 `data-detail-offscreen`；收帧经稳定引用 + `memo`（守 D62）。
- **判定方法**：DOM 检查折叠卡内 `[data-turn-blocks]` / `[data-tool-row]` 节点数为 0；真机跑 `document.getAnimations().filter(a => a.playState === 'running')` 核验列表与离屏处为 0；单测验跨 JSON 反序列化帧时未变卡零重渲染。
- **不通过反例**：房间内 10 张折叠回复卡全在 DOM 里挂着隐藏的 `TurnBlocks`；左列运行中 Bot 的 `StateDot` 在 `getAnimations()` 里持续 running；离开 ACP 主区后仍在后台推流（违 D46）。

### H. 可访问性
- **检查项**：纯键盘可走完「`+` 菜单 → 新建组 → 拉 Bot 进组 → `@` 补全发帖 → 展开/收起回复卡 → 切回左列」全链路；`Tab` 焦点顺序符合视觉流、`Modal` 关闭后焦点归位原触发钮；所有纯图标按钮（`+`、`⋯`、关闭、移除）具可读 `aria-label`；错误提示用 `role="alert"`。
- **判定方法**：真机拔鼠（只用 `Tab` / `Shift+Tab` / 方向键 / `Enter` / `Space` / `Esc`）跑完主流程；脚本扫所有 `button`/`[role="button"]` 核验可访问名非空。
- **不通过反例**：`+` 或移除成员图标按钮无 `aria-label`；`@` 补全浮层无法用键盘关闭或关后焦点丢失回 `<body>`；`DisclosureRow` 折叠卡无法用键盘展开。

---

## 评分方式与「阻断」定义

每维度独立判定为 **通过 / 需修 / 阻断**，整次评估取最低档：
- **通过**：全部检查项满足，零越界缺陷。
- **需修**：功能可用但存在视觉对齐偏差、次要状态缺文案、轻度截断/对比度或非主路径键盘瑕疵，发版前补齐即可。
- **阻断（满足任一条即不可合入/发版）**：
  1. 违反本仓硬约束：触碰带 `ownerSessionId` 会话写权限（违 D44/D96）、回显原始内部错误（违 D31）、`check-client-style.mjs` 失败（D88）、修改 `src/run.ts` 或破坏 D6 兼容。
  2. 核心交互损坏：主流程（建组 / 建 Bot / `@` 触发 / 仅唤醒被 `@` Bot / 展开回复）在真机不可用、误唤醒未 `@` Bot，或 `@` 键盘选人误提交消息。
  3. 明显破坏 DSH 视觉体系或性能红线：深/浅任一主题大面积破版或横滚溢出、折叠回复卡仍挂载全量 `TurnBlocks` 致明显卡顿、列表/离屏存在持续运行动画（违 D56）或离开主区未断流（违 D46）。
  4. 键盘完全无法完成主流程，或弹窗焦点陷阱/关闭失效。
