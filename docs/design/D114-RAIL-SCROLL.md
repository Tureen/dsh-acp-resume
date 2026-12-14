# D114 · 右侧共享域嵌套滚动条优化设计方案（只读设计，未改 src）

> **基线说明**：本机 DSH App 已升至 `0.3.0-rc.1`（插件 peer 钉在 `0.2.2`），按约定不硬跑不兼容实例；本文基于已验收的 1.9.7 真机截图（`d113-after/01`、`06`、`08`）与 DSH/本仓源码实测。

## 一、现状实测与 DSH 源码对照

- **外层右栏**（`src/client/SharedDomainPanel.tsx:94-155`）：宽屏 `clamp(288px, 22vw, 400px)`、窄栏 `248px`（卡片净宽仅 `208–248px`），`styles.scroll` 设 `overflowY: auto; overflowX: hidden`，未设 `overscrollBehaviorY`。
- **内层嵌套源头**（同文件 `:578-583`、`:721`）：**每一条** `BoardMarkdownBlock`（`current` 及每条 `done`/`pitfall`）都套了 `styles.boardBody`（`maxHeight: 320; overflowY: auto`），**未声明 `overflowX` 与 `overscrollBehavior`**。按 CSS Overflow 规范，`overflow-y: auto` 会自动把默认的 `overflow-x: visible` 升格为 **`overflow-x: auto`**；另有 `taskDetailExpandedBox`（`maxHeight: 240`）与 `memoryBox`（`maxHeight: 220`）同样缺 `overflowX: hidden` 与 `l2` 滚动条 token，导致右栏叠加内外两层滚动条。
- **横滚腰斩正文根因**：在 `208–248px` 卡片净宽内，裸 `<pre>`（`MarkdownText.module.css:164` 仅 `overflow: auto` 无换行）、未断行长串、以及 2–3 列 `.tableFill` 表格（`th/td min-width: 100px`，3 列即 `≥300px` 且 `.tableScroll` 仅对 `≥4` 列 `.md-table-wide` 做静息隐藏）都会直接顶出 **5px 内层横向滚动条**，横切在正文与「已完成/坑」之间。
- **DSH 源码对照（4 项真值）**：
  1. **滚动条皮肤**（`ui-theme/src/styles/scrollbar.css:16-97`）：全局已接管为 **5px 占位细条**（`--dsh-scrollbar-width: 5px`，非 macOS 15px 系统条、亦非 overlay），底面用 `l1`、浮层/卡片用 `--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2)`；**Chromium 不重绘 `:hover` 态的 `::-webkit-scrollbar*` 样式**，故 DSH 不做伪悬浮渐显。
  2. **展开态拒绝嵌套竖滚**（`ui-chat/.../ReasoningRow.module.css:15-22`）：明确注释「*The uncapped body scrolls with the conversation*」，无 `max-height`、无内层竖滚，靠 `position: sticky` 保留收起入口。
  3. **主列禁止横滚**（`ui-chat/.../ChatView.module.css:28-43`）：外层用 `overflow-x: clip; overflow-y: auto; overscroll-behavior-y: none`。
  4. **宽表独立横滚与滚动链**（`ui-primitives/.../MarkdownText.module.css:199-230`、`JsonTree.module.css:16-17`）：宽表把横滚锁在 `.tableScroll` 内并设 `overscroll-behavior-x: contain; overscroll-behavior-y: auto`；悬停显隐靠切换 `overflow-x: hidden; padding-bottom: 5px` → `:hover { overflow-x: scroll; padding-bottom: 0 }`（预留 5px 防抖，仅 `≥4` 列生效）。

## 二、三层优化方案

### 1. 设计层（限内容 vs 限容器 + 根治横向溢出）
- **D1 · 取消黑板内层竖滚，改「内容折叠 + 展开全篇」+ 窄栏代码/表格防溢出**
  - `BoardMarkdownBlock` 撤掉 `maxHeight: 320; overflowY: auto`；**近况**默认自然流展示，按「一屏扫读」原则以 **6 行（≈108px，覆盖约 160–220 字）** 为门槛，超 6 行折成截断预览 +「展开全部 / 收起」（展开后随外层右栏滚，对齐 DSH `ReasoningRow`）。裸 `pre` 在 `.acp-board-tier-md` 内强制 `white-space: pre-wrap; overflow-wrap: anywhere`（与 `.acp-terminal-body` 一致）；表格单元格 `min-width` 在窄栏收紧至 `56px` 且横滚严格关进 `.tableScroll`。
  - *换来*：彻底消灭「外竖 + 内竖 + 内横」多层嵌套，回归 D112 工程简报的一屏扫读节奏。*付出*：用户主动展开一篇极长近况时会拉长右栏，需点「收起」或按 `Esc` 回位。
- **D2 · 保留近况有界竖滚窗（如 `maxHeight: 180px`），仅补 `overflowX: hidden`**
  - *换来*：单块近况永远不挤走下方黑板；*付出*：右栏仍存在内外双竖滚，滚轮体验与视觉边框割裂依旧。
- **D3 · 近况一律折成 3 行，点开进弹窗 `Modal` 看全文**
  - *换来*：右栏最整齐、零长文本风险；*付出*：看「近况」这项主信息多一次点击且遮挡主对话流对照，违背主次原则。

### 2. 显示层（滚动条样式、占位与显隐）
- **V1 · 沿用 DSH 5px 细条 + 抬升 `l2` 语义色 + 右栏全部表格静息隐藏横滚**
  - 外栏 `styles.scroll` 维持 DSH 全局 5px 细条（不造假 overlay、不增 JS 开销）；唯二保留的有界展开盒（`taskDetailExpandedBox`、`memoryBox`）重绑 `--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2)`；把 DSH `.md-table-wide` 的「静息 `overflow-x: hidden; padding-bottom: 5px` → `:hover/:focus-visible` `overflow-x: scroll; padding-bottom: 0`」推广到右栏**所有** `.tableScroll`（含 2–3 列窄表）。
  - *换来*：静息态右栏内部**零滚动条**，悬停表时零高度抖动，100% 贴合 DSH 视觉与 Chromium 机制。*付出*：极宽表需鼠标移入或键盘聚焦才显横滚条（触控板本身即需指针悬停）。
- **V2 · 外栏与内层全部 `scrollbar-width: none` 隐藏，仅靠边缘渐隐提示**
  - *换来*：视觉最极简、省下 5px 宽度；*付出*：长看板丧失滚动进度感，鼠标无法拖动滚动条，损可达性。
- **V3 · 自绘 JS 浮层 overlay 滚动条（静息透明、滚动淡入）**
  - *换来*：不占 5px 布局宽度且可动画显隐；*付出*：偏离 DSH `scrollbar.css` 契约，引入额外 `scroll` 监听与重绘开销。

### 3. 交互层（滚轮链、防劫持与展开/收起归位）
- **I1 · 外栏独占竖向滚动链 + 表格仅锁横向 + 展开近况支持 `Esc` 收起归焦**
  - 外层 `styles.scroll` 设 `overflow-x: clip; overscroll-behavior-y: none`；表格 `.tableScroll` 设 `overscroll-behavior-x: contain; overscroll-behavior-y: auto`（横滑到头不误触浏览器后退，竖滑永远透传给右栏）；保留的 `taskDetailExpandedBox` / `memoryBox` 设 `overflow-x: hidden; overscroll-behavior-y: auto`（内层滚到底自然衔接外栏，零 D49 滚轮劫持）；展开的近况块监听 `Esc` 收起并归焦回「展开全部」按钮。
  - *换来*：全右栏任意位置竖滑零卡顿、零劫持，展开/收起闭环一致。*付出*：在长记忆/任务详情内快速滚到底会继续带动右栏（符合用户预期，远优于卡死）。
- **I2 · 内层滚窗设 `overscroll-behavior: contain` 隔离外栏**
  - *换来*：内层滚到底绝不误带外栏；*付出*：复现 D49 经典滚轮陷阱——鼠标落到卡片上外栏就滚不动。

## 三、推荐方案与落地边界

- **推荐组合：`D1 + V1 + I1`**——最贴合 D112-TASTE「排版克制的工程简报」与主次原则：
  1. **主次清晰**：近况是主信息，6 行内直接无框完整呈现，超长折叠而非塞进窄滚窗；静息态右栏内零滚动条，只保留外栏一条 5px DSH 细条。
  2. **零越界与低代价**：仅改 `SharedDomainPanel.tsx` 与 `panel-chrome.tsx`（无新依赖、无 JS 滚动监听、不破 D62/D77/D112），把「黑板内层竖滚 + 窄表常驻横滚 + 裸 `pre` 撑宽 + D49 滚轮劫持」四件事一次根治。

---
## 附:0.3.0 真机回归(用户 2026-12-14 10:01 截图,桌面 DSH 0.3.0-rc.1 + 1.9.7)
- **运行卡尾窗多了圆角阴影框**:1.9.6 设计是「无框 + 2px 蓝左缘 + 112px 尾窗」;0.3.0 上尾窗被套了卡片壳(圆角 + 阴影)。原因待查——很可能是 `ui-primitives` 变动态插件包后,我们 import 到的 `TerminalBlock`/容器原语换了默认样式,或 D112 的 `.acp-…` 类名选择器在 0.3.0 的 DOM 结构里失配(`list-item-roots`/`hoc-slot-children-outlet` 改了 DOM 包裹)。**2.0.0 验收项:运行卡在 0.3.0 上和 1.9.6 截图逐像素对照,零阴影零圆角壳。**
