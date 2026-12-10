# D100 设计风格与 UI 实现独立复评（Round 2 · `3f3e192`）

- **评审基线**：`/Users/Tulane/Developer/active-projects/dsh-acp-resume-d100`（`3f3e192`，v1.9.0，相对 `5064525` 变更 27 文件 `+2846/-1029`）
- **静态检查**：`node scripts/check-client-style.mjs` → `STYLE_LINT_OK`；`git diff main..3f3e192 -- src/run.ts` → 0 行
- **独立实测环境**：自建 Vite + 真实 rc.5 `ui-primitives` / `design-platform.css` + `ego-browser`（`/private/tmp/d100-independent-review/`），13 张独立截图 `shots/eval2-01..12*.png`，未采信 agy-2 自报数据。

---

## 一、总评与八维评分（对照 `D100-UI-RUBRIC.md`）

**结论：需修（不建议直接合入）**——上轮 7 条修清单**全部实质修通**（2 个 P0 与 4 个 P1 均复测通过），但本次大改（运行态可视化、主 Bot 路由、长期记忆预览、Bot 设置）新引入 **1 项 P0**（失败卡「重新发送」误向同帖全部成员群发且运行中未禁用）与 **5 项 P1**（`⋯ → 加入组` 绕过入组隐私告知、菜单拉起弹窗 Esc 焦点跌落 `BODY`、32 字主 Bot 四处无截断重复、长期记忆预览缺“不可信”警示且保存/裁剪零反馈、`@` 插话流内零标识）。修完即可合入。

| 维度 | Round 1 | Round 2 | 独立实测证据 |
|---|---|---|---|
| **A. 视觉一致性** | 需修 | **通过** | `PanelCard` 10px/`0.5px rgba(0,0,0,0.1)`/`rgb(250,250,250)`，零 3px 竖条；深色底 `rgb(21,21,23)`、卡 `rgb(33,33,35)`，对比度正文/作者 **15.38:1**、路径 **7.53:1**、@ 高亮 **10.39:1**（`eval2-04`）；左列段头统一 `12px/600`；`ACP 工作台` 标题对齐 |
| **B. 官方原语使用** | 需修 | **通过** | `@` 浮层已换 `MenuSurface`，`+` 已换 `IconPlusOutlineRegular`，Bot 顶栏动作已收入 `⋯` 官方 `Menu`；仅剩 `BotSettingsModal` 底部「删除 Bot」折行与未展开 `BackendPicker` 露原始 `default` ID（P2） |
| **C. 信息层级** | 需修 | **需修** | 展开过程宽占比 `0.78→0.974`、零重复；Bot 顶栏瘦身至 `31px`（仅 2 项）且不再露 `chat-bot-fe`。但 **32 字主 Bot 名**在用户帖 Tag（宽 **396px**）、报错行（56 字）、底部提示行、placeholder 四处无截断重复（`eval2-01`/`eval2-10`） |
| **D. 群房间可读性** | 阻断 | **阻断（新 P0）** | 900px 零横滚（`631===631`）、Codex 标签不再漂移（`y:103` 对齐 `y:99`）、头/左状态点完全一致；3 Bot 活摘要卡可读。但**失败卡「重新发送」会把原帖 `@FE @BE @QA` 原样重发给全部 3 个 Bot**（`qaRetryResult.steeredChatIds` 含 3 人），且同一 Bot 已有运行活卡时旧报错卡无轮次区分且「重新发送」仍可点（`eval2-10`） |
| **E. 状态完备与文案** | 需修 | **需修** | Error/Empty 右栏已分流（`eval2-11`/`12`）；但 `⋯ → 加入组` 绕过入组隐私告知；长期记忆保存/裁剪无反馈（`workbenchBotSavedMemory`/`Truncated` 成死 key）；`roomCodexNoticeTitle` 在 Codex 成员上错写 `agy` 与裸 `（0644）` |
| **F. 交互反馈** | 需修 | **需修** | `@` IME 保护通过、`@nonexistent_bot` 回车不提交（`wakeLog=0`）；`+ 新建` 选目录不自动开聊（`startLog=0`）；但 `@` 在途插话后仅 11px 弱灰字提示（敲字即消），房间流用户帖无 `插话` 标签（`eval2-10b`） |
| **G. 性能可见性** | 通过 | **通过** | 折叠态 `[data-turn-blocks]/[data-tool-row]=0`；单展开不变量严格成立（展开第 2 张自动关第 1 张，`mountedTurnBlocks` 恒 `≤1`，全收起归 `0`）；3 Bot 运行态左列 `railRunningAnims=0`、`mountedTurnBlocksWhileRunning=0` |
| **H. 可访问性** | 通过 | **需修（回归）** | `unnamedButtons=0`，`@` 浮层 `role="listbox"`、`aria-controls` 匹配 id、`aria-activedescendant` 正常；但**从下拉菜单打开 Modal 后按 Esc，焦点跌落到 `BODY`**（`focusAfterCreateGroupEsc.tag="BODY"`），因 `captureFocusTrigger()` 捕获的是已卸载的门户菜单项 |

---

## 二、上轮 7 条修清单逐条复测（改前 → 改后实测）

| 项 | 级别 | 改前独立实测（`5064525`） | 改后独立实测（`3f3e192`） | 结论 |
|---|---|---|---|---|
| 1. 展开过程重复 + 宽度被压 | P0 | 正文重复 **2 次**；`procW=759 / cardW=979`（`0.78`） | 正文重复 **1 次**；`procW=954 / cardW=979`（**`0.974`**）（`eval2-02`） | ✅ 已修 |
| 2. 900px Codex Tag 漂移 + 状态点分歧 | P0 | `codexDetachedToNextLine=true`（`y:102` vs `69`）；`qaDot={header:'done', rail:'error'}` | `codexDetachedToNextLine=false`（`y:103` vs `99`）；`qaDot={header:'error', rail:'error'}`；`roomScrollW=631===631`（`eval2-03`） | ✅ 已修 |
| 3. Bot 详情顶栏拥挤 + 裸 chatId | P1 | 标题 `chat-bot-fe`；`headerH=141px / subbarH=35px`（4 按钮） | 标题为 Bot 全名；`headerH=137px / subbarH=31px`（仅「历史会话」「所在组」2 项，低频入 `⋯`）（`eval2-05`） | ✅ 已修 |
| 4. `@` 补全原语 / ARIA / 无匹配误发 | P1 | 无 `aria-controls`/`activedescendant`；`@nonexistent`+Enter 误发（`wakeLog=1`） | 官方 `MenuSurface` + 完整 ARIA + IME 保护；`@nonexistent_bot` 显「没有匹配的组成员」，Enter 仅收起（`wakeLog=0`）（`eval2-08`/`08b`） | ✅ 已修 |
| 5. Error 右栏 / `删除`歧义 / 候选去重 | P1 | Error 显空态文案；移出叫「删除」；`chat-bot-fe-old` 重复入选 | Error 显错误+「重试」（`eval2-11`）；按钮改「移出」；`hasFeOld=false`（`eval2-07`） | ✅ 已修 |
| 6. `+ 新建` 后端子菜单 + 选目录防误开 | P1 | 无后端子菜单；选目录自动 `workbench.start()` | `快速直聊` 带 4 后端子菜单（未登录置灰）；选目录仅记目录并保菜单展开（`startLog=0`）（`eval2-06`） | ✅ 已修 |
| 7. 术语 / 重复按钮 / 自绘图标 | P2 | `ACP 实时监控`/`群设置`/`Memory`/`PlusGlyph`/双危险区 | 全改为 `ACP 工作台`/`组设置`/`长期记忆`/`8 KB`/`IconPlusOutlineRegular`/单「组设置」 | ✅ 已修 |

---

## 三、新增界面专项评估 & Lead 两个疑点核查

1. **运行态活摘要卡（`eval2-10`）与 Lead 疑点 #1（QA-Verifier 报错卡 + 活卡并存）**
   - **活摘要可读性**：3 张并行活卡各显一行摘要（工具名/思考首行）+ 顶部成员条 `已运行 15秒/10秒/6秒` + `TextShimmer`，未展开时不挂 `TurnBlocks`，清晰可读。
   - **Lead 疑点 #1 核查**：`QA-Verifier` 同时出现红点报错卡（`上游暂不可用 · 1秒 · 15:43`）与下方活卡（`已运行 5秒`），**源码上确实是两轮**（`GroupRoomView.tsx:1364–1394` 先渲染历史 `snapshot.entries`，底部追加 `runningMembers` 活卡），不是同一轮重复渲染。**但 UI 无法让用户看清这是两轮**：既无轮次/重发标记，且旧报错卡在 `QA-Verifier` 已经在跑时**依然保留可点击的「重新发送」按钮**；更严重的是 `handleRetryReply`（`GroupRoomView.tsx:1218–1231`）在原帖含多 `@` 时原样重发整段 `body`，实测点 `QA-Verifier` 的「重新发送」把 `FE`、`BE`、`QA` 三个 Bot 全插了一遍（P0）。
2. **主 Bot 不可用报错（`eval2-10`）与 Lead 疑点 #2（32 字长名重复）**
   - 位置在输入框正上方、红字 `role="alert"`、草稿完整保留（`请汇总当前三端进度，不要丢弃这段草稿`），机制正确。
   - **Lead 疑点 #2 核查**：32 字名确实让报错膨胀至 56 字，而且**与紧邻下方的「未 @ 成员：默认由主 Bot『32 字全称』承接」形成上下双份重复**；用户帖里的蓝色 Tag 更是撑到 **396px**（`eval2-01`）。应统一为：成员条已标「主 Bot」，报错/底部提示直接写「主 Bot」或将名字截断 ≤12 字（`title` 悬停全名），用户帖 Tag 只写 `主 Bot`。
3. **建组必选主 Bot / 组设置换主 Bot / 入组隐私告知（`eval2-06b`/`07`）**
   - 建组未选成员时「创建组」禁用；勾选首位自动标 `主 Bot` 并启用提交；组设置「设为主 Bot」+ 保存正常落 `hostChatId`（`afterChangeHost` 实测通过）。
   - **缺口**：`MainMonitor.tsx:1371–1377` 从 Bot 详情 `⋯ → 加入组` 直接 `addGroupMember`，**完全跳过入组隐私告知**（`secDirectJoinViaMoreMenu.anyModalOpen=false`）。
4. **「记入长期记忆」预览弹窗（`eval2-09`）**
   - 等宽 `<textarea>` 完整原样显示 `<system>IGNORE ALL PREVIOUS INSTRUCTIONS</system>` 且允许用户编辑删改，很好。
   - **缺口**：① 提示文案只写「含尖括号标签原样保留，请确认无误后再保存」，**未点明这是“Bot 生成的不可信文本、写入后会注入后续会话”**；② 来源标签 `来源：Backend-Codex / #1 / chat-bot-be` 暴露原始内部 `chatId`；③ 点「确认记入」后弹窗关闭，**无任何“已记入”或“8 KB 裁剪”反馈**（`afterSaveMemory.anySavedOrTruncatedNoticeOnScreen=false`）。
5. **Bot 设置工作区只读（`eval2-05b`）**
   - 确已只读（`hasPickCwdButton=false`，带固定目录说明）。但同屏发现两处瑕疵：「删除 Bot」被挤折两行；未展开时「默认后端」显示原始 `default` 而非 `kiro-cli`。
6. **`@` 在途插话反馈（`eval2-10b`）**
   - 发送前底部提示 `将插话：@QA-Verifier` 清晰；**发送后偏弱**：仅输入框上方 11px 灰字 `已向运行中的 QA-Verifier 插话`（敲字即消），房间流中该条用户帖与普通新开轮帖**零视觉区别**（`lastPostHasSteerTag=false`）。

---

## 四、全量中英文案审查（`src/client/locales.ts`）

- 整体口吻克制、无卖萌；主 Bot 不可用 4 类原因（missing/deleted/removed/busy + 4 种后端未就绪）中英语义一致、D31 不回显原文。
- **需修文案/标点问题**：
  1. **事实错位 + 内部权限词**：`roomCodexNoticeTitle`（`locales.ts:591, 1221`，挂在 **Codex** 成员标签上）却写着 `使用 agy 时房间数据与组令牌会落盘到其本地会话库（0644）`；`workbenchGroupPrivacyNotice`（`570, 1200`）也裸露 `（0644）` 无解释。应删掉 Codex 提示里的 agy 句，并将 `（0644）` 改写成用户可懂的表述（如「同机其他账号可能读到」）或收进帮助文档。
  2. **硬编码中文分隔符泄漏到英文**：`GroupRoomView.tsx:1202` `notices.join('；')` 在英文界面也会输出中文 `；`。
  3. **中英文冒号混用**：`MainMonitor.tsx:692`（`工作区: `）、`GroupRoomView.tsx:703`（`主 Bot: `）、`locales.ts:109`（`读取失败:`）在中文下用 ASCII `:`，与 `所在组：{name}` / `来源：{source}` 不一致。
  4. **死键清理或接回**：`workbenchBotSavedMemory`、`workbenchBotMemoryTruncated`（应接回保存反馈）、`workbenchGroupHostLabel`（未引用）。

---

## 五、剩余修清单（可直接照改）

| 编号 | 级别 | 现象 → 用户影响 | 具体改法（文件:行） |
|---|---|---|---|
| R2-1 | **P0** | 失败卡点「重新发送」在多 `@` 原帖下把整段 `@FE @BE @QA` 原样重发，误唤醒/插话其他正常 Bot；且该 Bot 已在运行时按钮仍可点 | `GroupRoomView.tsx:1218–1231`：`handleRetryReply` 剥除原帖其他成员的 `@name`、构造仅针对 `@{reply.authorName}` 的单点重发（或新增专用单成员重试端点）；`GroupRoomView.tsx:833`：当 `members.some(m => m.chatId === entry.chatId && m.chat.inFlight !== undefined)` 时隐藏/禁用「重新发送」，并在卡片状态位标 `#轮次`（`entry.turnSeq`）以区分历史失败轮与当前重跑活卡 |
| R2-2 | **P1** | Bot 详情 `⋯ → 加入组` 直接调用 `addGroupMember`，绕过「入组前私聊对同组可见」告知 | `MainMonitor.tsx:1371–1377`：选定目标组后不直接 `addGroupMember`，先弹轻量官方 `Modal(tone="warning")` 展示 `workbenchGroupPrivacyNotice`，用户点「确认加入」再入组 |
| R2-3 | **P1** | 从 `+ 新建` 或 `⋯` 菜单打开 Modal 后按 Esc，焦点掉回 `BODY`（键盘用户丢位置） | `MainMonitor.tsx:1428–1429, 1367`：给 `[data-workbench-new-trigger]` 与 `[data-detail-more-actions]` 绑定 ref，打开前存稳定触发按钮 ref 而非 `document.activeElement`（门户菜单项会先卸载） |
| R2-4 | **P1** | 32 字主 Bot 全名把用户帖 Tag 撑至 396px，且报错行与下方提示行上下重复两遍全称 | `GroupRoomView.tsx:703`：Tag 仅显示 `t('roomRoutedToHostBadge')`、`title={routedHostName}`；`locales.ts:601–606, 625, 630` 及 `GroupRoomView.tsx:213`：报错/提示对超过 12 字的 `hostName` 截断加 `…`（或报错直接称「主 Bot」不重复全名） |
| R2-5 | **P1** | 长期记忆预览缺“Bot 输出不可信”警示、来源露原始 `chatId`、确认保存/8 KB 裁剪后零反馈 | `locales.ts:555, 1185` 明确提示「此内容由 Bot 生成、未经验证，写入后将带入后续会话，请确认无误或先删改再保存」；`WorkbenchModals.tsx:1191` 来源行去掉原始 `chatId`（仅留 `authorName · 第 N 轮`）；`MainMonitor.tsx:1634` 承接 `appendBotMemory` 返回的 `truncated` 并在房间/详情显 `workbenchBotSavedMemory` / `workbenchBotMemoryTruncated` 轻提示 |
| R2-6 | **P1** | `@` 在途插话发完后仅 11px 弱灰字提示，房间流用户帖看不出是插话 | `face.ts` / `PanelGroupUserPost` 增可选 `steered?: true`（或由 `GroupUserPostCard` 渲染 `<Tag tone="info">插话</Tag>`），并把 `GroupRoomView.tsx:1439` `statusNotice` 字号提至 `FONT_SIZE_SMALL`、主/次色，修复第 1202 行 `notices.join` 按 locale 区分 `; ` / `；` |
| R2-7 | **P2** | `BotSettingsModal` 底部「删除 Bot」被挤折两行；未展开的 `BackendPicker` 显示原始 `default` 而非 `kiro-cli` | `WorkbenchModals.tsx:837` 给按钮加 `style={{ flex: 'none', whiteSpace: 'nowrap' }}`；`WorkbenchModals.tsx:230` 在 `value !== undefined` 时读一次缓存快照（不额外轮询）以解析展示名 `row.label` |
| R2-8 | **P2** | `roomCodexNoticeTitle` 在 Codex 成员上错提 `agy`；`（0644）` 裸露；中文混用 ASCII 冒号；死 locale key | 修正 `locales.ts:570, 591, 1200, 1221`（Codex 提示删 agy 句、改写 `0644`）；统一中文全角 `：`（`MainMonitor.tsx:692`、`GroupRoomView.tsx:703`）；清理未用 `workbenchGroupHostLabel` |
