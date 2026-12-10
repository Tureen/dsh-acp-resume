# D100 设计风格与 UI 实现独立评估报告（`5064525`，v1.9.0）

> 评估方式：独立搭建 Vite + 真实 rc.5 `ui-primitives` + 完整 `ui-theme` 预览（`/private/tmp/d100-independent-review/`），以 3 异目录 Bot（含 32 字名、深路径、Codex 降级、`error` 态成员）、长回复 + Diff、备忘帖与主会话归属组在 `ego-browser` 逐项重量；同步审阅 agy-2 全部 10 张截图及源码。`src/run.ts` 零改动、`check-client-style.mjs` 通过、D44/D31/D6/D56/D46 硬约束守住。

## 一、八维度评分与实测证据

| 维度 | 评分 | 实测结论与关键证据 |
|---|---|---|
| **A. 视觉一致性** | **需修** | ✅ 零硬编码色值/裸字号/`' · '`/3px 竖条；深色实测 `bodyBg=rgb(21,21,23)`、`cardBg=rgb(33,33,35)`、作者 `15.38:1`、`cwd` `7.53:1`、`@mention` `10.39:1`（`eval-04`）。⚠️ 左列新三段 `SectionHeading`（`x=12` 无折叠，`MainMonitor.tsx:1395`）与下方 `ownerGroup`（`x=29` 带箭头，`:1178`）及 `DisclosureRow`（`:1419`）混用三套段头；同屏 `StateDot` 颜色语义分裂（`QA-Verifier` 左列红点 `error`、房间头绿点 `done`，且活空闲左列灰点/房间头绿点，`GroupRoomView.tsx:1029`）。 |
| **B. 官方原语使用** | **需修** | ✅ `Modal`/`Button`/`Menu`/`MenuItemButton`/`Tag`/`Pill`/`DisclosureRow`/`MarkdownText` 守契约（零 `autoFocus`/零 `UserMessageBubble` 裹 Markdown）。⚠️ `@` 补全未用官方 `MenuSurface`（`ui-input-trigger/MenuView.tsx` 同款），手写 `mentionPopover`（`GroupRoomView.tsx:1118`）；手绘 `PlusGlyph`（`MainMonitor.tsx:610`，官方已有 `IconPlusOutlineRegular`）；`GroupReplyCard` 给 `DisclosureRow` 传 chevron 当空闲 `icon`（`:653`）与 `previewChevron` 冲突。 |
| **C. 信息层级** | **需修** | ✅ 左列实测字阶 `12px/600` / `13px/500` / `11px`、Bot 单行；房间正文 `14px`、用户帖右对齐与回复卡分明。❌ Bot 详情顶栏 4 层堆叠实测高 **141px**（`BotDetailSubbar` 35px 把 `新会话`/`历史会话`/`所在组`/`Bot 设置` 散在 `仅此会话设置` 上方，违 `⋯` 惯例），且无 `label` 时主标题显示内部 ID **`chat-bot-fe`** 而非 Bot 名（`eval-05`）。⚠️ 标题仍叫「ACP 实时监控」；`+ 新建` 砍掉了 D96/D98 快速直聊的后端选择且选目录即直接开聊（`MainMonitor.tsx:647`）。 |
| **D. 群房间可读性** | **阻断** | ✅ 1280px(`1011===1011`) 与 900px(`631===631`) 零横滚，32 字名与深路径截断正常。❌ **展开过程正文双倍重复 + 宽度被挤掉 219px**：`GroupReplyCard` 把含末尾 `text` 块的完整 `blocks` 塞进 `<TurnBlocks>`（`GroupRoomView.tsx:669`）致回复正文出现两次，且 `replyFooter` 横排将 979px 卡片内 `TurnBlocks` 挤成 759px（`eval-02`）。❌ **900px 下 Codex 警示 Tag 错挂到下一成员**：`仅接收房间上下文` 与 `<Pill>` 在 `<Fragment>` 平级（`:1022-1042`），实测折到 `y=102,x=281` 紧贴 `QA-Verifier`（`y=99,x=391`）而非 `Backend-Codex`（`y=69`，`eval-03`）。 |
| **E. 状态完备与口吻** | **需修** | ✅ 覆盖空/错/加载/运行/窄宽/深浅色。❌ 报错/加载态左列显示失败/读取中，右栏仍显「创建 Bot 或组…」（`MainMonitor.tsx:1483`，`ERROR_STATE_AUDIT`）；空态左右重复同一句。⚠️ 文案：`群设置` 与 `组` 混用；`Memory（MEMORY.md）` 露内部文件名、`首轮自动注入`/`8 KiB` 偏黑话；移出成员按钮标 `删除`（`WorkbenchModals.tsx:1013`）；危险区重复同一词（`:800,:1050`）；同一 Bot 旧会话仍出现在「添加成员」候选里（`eval-07`，`MainMonitor.tsx:976`）。 |
| **F. 交互反馈** | **需修** | ✅ 真 `compositionstart`/`compositionend` 下 `Enter` 零误发；`@` + `ArrowDown` + `Enter` 插入 `@Backend-Codex ` 零误发；纯备忘 `wokenChatIds=[]`；`@Backend-Codex` 仅唤醒目标 Bot。❌ 输入 `@nonexistent`（0 匹配）按 `Enter` 落入提交分支直接当备忘发出（`GroupRoomView.tsx:1183,1211`、`eval-07`）。⚠️ 顶栏「添加成员」与「⚙」调同一 `onOpenGroupSettings`（`:997,1008`）。 |
| **G. 性能可见性** | **通过** | ✅ 折叠态 `turnBlocksMounted=0`（含运行中卡），展开单卡 `=1`；运行态左列 `railRunningAnims=0`（D56）；离屏/离区停流（D46）。⚠️ `GroupReplyCard` 内联 `onToggle` 闭包（`:659`）建议 `useCallback` 守 D62。 |
| **H. 可访问性** | **需修** | ✅ `unnamedButtonsCount=0`；键盘打开 `GroupSettingsModal` 自动聚焦 `#acp-edit-group-name`，`Esc` 关闭焦点准确回 `[data-room-settings]`；错误带 `role="alert"`。⚠️ `@` 补全 `textarea` 缺 `aria-activedescendant` / `aria-controls`（实测 `null`）与 `scrollIntoView`；弹窗 `Input` 缺 `compositionstart` / `keyCode===229` 守卫（`WorkbenchModals.tsx:394,546`）。 |

**总评：阻断**（D 维命中 2 项 P0 可读性缺陷，修完以下 P0/P1 后可复评放行）。

---

## 二、修清单（按优先级，可直接照改）

1. **[P0] 房间回复卡展开后正文重复两遍且过程区被右侧按钮挤窄 219px**（`src/client/GroupRoomView.tsx:334-359, 611-613, 650-700`）
   - **用户困惑**：点「展开过程」看到两份一模一样的长回复，且工具/思考块右边留着 200px 大空白。
   - **怎么改**：① `blocks` 过滤掉末尾已展示的 `text` 块（仅展示 `thought` / `tool` / `content` / 中间阶段块，或复用 `ChatDetail` 的 `partitionTurnTimeline` 只取过程段）；② 把 `replyFooter` 拆为顶行操作条（左侧折叠按钮 + 右侧 `记入 Memory` / `打开完整会话 ↗`）+ 下方**满宽**展开区（`width: '100%'`，不再嵌在 `flex: 1 1 220px` 里）；③ `DisclosureRow` 空闲 `icon` 改用 `IconSparkleRegular`（`size={13}`）并在收起态显示过程步数摘要（如 `已调用工具`）。

2. **[P0] 900px 窄宽下 Codex「仅接收房间上下文」Tag 折行错挂到下一个成员前，且成员点状态与左列矛盾**（`src/client/GroupRoomView.tsx:1020-1044`）
   - **用户困惑**：窄屏看成 `QA-Verifier` 仅接收房间上下文；`QA-Verifier` 已报错（左列红点）但房间头仍是绿点。
   - **怎么改**：① 每个成员用 `<span key={member.chatId} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}>` 包裹 `<Pill>` 与其 `<Tag tone="warning">`，保证永不拆行错挂；② `<ChatStateDot>` 改调 `chatDotState(member.chat)`，与左列红/蓝/灰状态完全统一。

3. **[P1] Bot 详情主标题退化为 `chat-bot-fe` 且顶栏 4 层堆叠（141px）违 `⋯` 收口惯例**（`src/client/MainMonitor.tsx:700-834, 1485-1502`、`src/client/ChatDetail.tsx:1353`）
   - **用户困惑**：点左列「前端架构…专家」右边标题变成 `chat-bot-fe`；顶栏 4 行按钮压低对话首屏。
   - **怎么改**：① `ChatDetailBody` 加可选 `titleOverride?: string`，选中 Bot 时传入 `selectedBot.name`；② `BotDetailSubbar` 收瘦为只留高频的 `历史会话 (N) ▾` + `所在组`（若有）或将 `新会话` / `加入组` / `Bot 设置` 合并进 `ChatDetail` 顶栏右上 `⋯` 菜单（与现有释放/删除同级），去掉 `outline` 盒状按钮，控制顶栏 ≤ 3 行。

4. **[P1] `@` 补全无匹配按 Enter 误提交残缺帖 + 缺 `MenuSurface` 与 ARIA 联动**（`src/client/GroupRoomView.tsx:1117-1215`）
   - **用户困惑**：打错成员名 `@abc` 按回车确认时直接发成一条 `@abc` 备忘帖；键盘/读屏无法感知当前选中项。
   - **怎么改**：① `onKeyDown` 中只要 `mentionOpen` 为真（含 `filteredMembers.length === 0`），按 `Enter` 均 `e.preventDefault()` 不提交（0 匹配时关闭浮层或保持不动）；② 浮层容器改用官方 `MenuSurface`（或补 `aria-controls` + `aria-activedescendant` + 每个 option `id` + 方向键 `scrollIntoView({ block: 'nearest' })` + 外部 `pointerdown` 关闭）。

5. **[P1] 报错/加载态右栏误显示空态引导；`GroupSettingsModal` 移出按钮写「删除」且同 Bot 旧会话重复入候选**（`src/client/MainMonitor.tsx:970-988, 1482-1484`、`src/client/WorkbenchModals.tsx:1013`）
   - **用户困惑**：加载失败时右栏还提示「创建 Bot 或组」；点成员旁「删除」怕删掉整个 Bot；已入组的 Bot 在下方又出现一次。
   - **怎么改**：① `MainMonitor.tsx:1483` 当 `snapshot.status === 'loading' | 'error'` 且 `!hasAnyRailItem` 时右栏对应显示加载/失败（含重试）而非空引导，空态左右不重复整句；② `eligibleGroupCandidates`（`:970`）按 `takenBotIds` 去重，同一 Bot 已有任一会话在组内即不再列其历史会话；③ `GroupSettingsModal:1013` 按钮文案改为新增 key `移出` / `Remove`（绝不用 `t('delete')`）。

6. **[P1] `+ 新建` 菜单回归丢失快速直聊后端选择且选目录即直接开聊**（`src/client/MainMonitor.tsx:619-696`）
   - **用户困惑**：想用 `agy` 或 `codex` 开一次快速直聊选不了后端；想先改默认工作区却意外开了个新会话。
   - **怎么改**：`快速直聊` 项改用 `Menu` `submenu` 复用 `buildDirectChatMenuEntries` 列出就绪/禁用后端（保留 D96/D98 能力）；点击「工作区」仅更新记住的目录不自动触发 `onQuickDirect`。

7. **[P2] 文案统一、危险区去重、左列标题与小细节**（`src/client/locales.ts:510-600`、`src/client/WorkbenchModals.tsx:799-804, 1049-1054`、`src/client/MainMonitor.tsx:610, 1344, 1395`）
   - **怎么改**：① `locales.ts`：`workbenchGroupSettings` 改「组设置」（与「组/解散组」统一）、`workbenchBotMemoryLabel` 改「长期记忆」/「Memory」（去 `MEMORY.md`）、`首轮自动注入`/`8 KiB` 改「新建会话时自动带入」/「上限 8 KB」；② `dangerZone` 左侧改为简短后果说明（如「删除此 Bot 及全部会话」/「清空房间流，保留成员会话」），不再重复按钮文字；③ `MainMonitor` `d100Enabled` 时标题改为「ACP 工作台」，`PlusGlyph` 换 `IconPlusOutlineRegular`，房间顶栏去掉重复的「添加成员」或让其直达添加区；④ `WorkbenchModals` `Input` `Enter` 补 `composingRef` + `keyCode === 229`；`GroupReplyCard` 用 `useCallback` 稳定 `onToggle` 守 D62。
