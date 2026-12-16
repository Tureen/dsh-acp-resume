# D137 · 运行中 Bot 全局锚点（2.1.5）

## 1. DSH 0.3.0 接线参考（`dsh-client-ui-session-panel`）
- `SessionPanelToggle` 挂 `conversation.session.header.utilities`：0 任务或面板展开时收成 16px 纯图标，有运行项时展成 `[图标] 标题 数字`（`tabular-nums`，变动 520ms `scale: 1.25→1` 轻弹）。
- 列表按 `attention → running → waiting`（组内按最新活动降序），超 10 项折至前 4 活跃行，点行 `openSession` 跳转并收起；外部 `pointerdown` 与 `Escape` 收起并归焦按钮。
- 边框流光（`glow.ts` + `SessionPanelToggle.module.css`）：`1px` 遮罩环（`mask: content-box exclude`、`opacity: 0.4`）内驱动合成层 `transform: translate3d` WAAPI 珠粒（48px/s、3.6–6.75s、占周长 30%）；`prefers-reduced-motion: reduce` 隐藏轨道并取消全部动画。

## 2. 用户已拍四点（DECISIONS D137）
1. **位置 A**：对话滚动区右下角悬浮药丸，输入栏右上方，与「↓ 回到最新」共处同一纵向悬浮角栈，垂直错位不重叠（不占顶栏成员条）。
2. **0 运行完全隐藏**：全工作台无运行中 Bot 时返回 `null`，零 DOM、零监听、零动画。
3. **点击跳转**：群内运行 Bot → 切至该群并退出专注直聊，暂停自动贴底后由 `scrollToIndex(idx, { align: 'center' })` 居中落到对应运行卡并轻闪定位（虚拟列表未挂载项同样直达）；未入组直聊 Bot → 切至该直聊。
4. **单控件动效特例**：全页单控件特例（`[data-running-anchor-glow]`），包含两项合成层动效——复用 DSH 合成层 WAAPI 1px 遮罩环 + 珠粒流光，以及计数变化时的一次性 520ms `scale: 1.25→1` 轻弹（`acp-running-anchor-count-pop`）；两者在 `prefers-reduced-motion` 下均完全静止/取消。药丸与弹层严格遵守 D112 **零阴影、零背景模糊**（仅用 0.5px hairline 边框与实色层面）；D112 ②（每张可见运行卡 ≤1 微点、上限 4）不受影响。

## 3. 药丸与 Popover 列表结构
- **药丸**：`[运行图标] 运行中 N`（克制紧凑、`tabular-nums`、变动轻弹；`aria-expanded` / `aria-haspopup="menu"`）。
- **Popover 每行**：`BotAvatar(still)` + Bot 名 + 所在群名（未入组显示「直聊」）+ 当前阶段（宿主 `inFlight.phase` 投影：`执行工具` / `思考中` / `回复中` / `运行中`）+ `LiveElapsed` 实时时长（仅展开时挂载计时）。
- **排序与折叠**：当前群置顶 → 其他群 → 未入组直聊；同组按 `lastActivityAt` 降序；总项 > 10 默认折至前 4 行 +「还有 N 个」展开钮。
- **交互**：点击外部 / `Escape` 收起并归焦药丸；支持 `ArrowDown` / `ArrowUp` / `Enter` 键盘选择。

## 4. 验收变异（7 条 + 3 张真机图）
1. 0 运行不渲染；2. 1 运行药丸显 1、列表 1 项；3. 跨群 3 运行当前群置顶；4. 点击切群 + `scrollToIndex` 命中虚拟未挂载卡；5. `Esc`/点外收起；6. `reduced-motion` 无流光动画；7. `document.getAnimations()` 仅 1 处流光控件且卡内呼吸点 ≤ 4 不受影响。
真机 3 图：2 群 3 运行药丸+列表 / 点击跳转落卡 / 0 运行不渲染。
