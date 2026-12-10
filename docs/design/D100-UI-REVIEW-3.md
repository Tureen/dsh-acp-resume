# D100 设计风格与 UI 实现独立复评（Round 3 · `b85aadb` · 发版前终审）

- **评审基线**：`/Users/Tulane/Developer/active-projects/dsh-acp-resume-d100`（`b85aadb`，在 `874d018` / `3f3e192` 之上，v1.9.0，`3f3e192..b85aadb` 客户端变更 8 文件 `+696/-266`）
- **静态检查**：`node scripts/check-client-style.mjs` → 退出码 `0`；`git diff main..b85aadb -- src/run.ts` → `0` 行
- **独立实测环境**：自建 Vite + 真实 rc.5 `ui-primitives` / `design-platform.css` + `ego-browser`（`/private/tmp/d100-independent-review/`），8 张独立截图 `shots/eval3-{01-light,02-picker-menu,03-unknown-mention,04-running,05-narrow-900,06-dark-expanded,bot-settings,join-confirm}.png`，全部指标独立重量。

---

## 一、最终结论

**结论：需修（无 P0 阻断；剩 2 项极轻量 P1 + 1 项 P2，共 ~15 行代码，修完即可直接发版 1.9.0）**

- 上轮遗留的 **8 项修清单（1×P0 + 5×P1 + 2×P2）全部独立复测通过**，视觉一致性、原语使用、编辑器式时间线密度、深浅色对比度与性能指标均已达到发版水准。
- 本轮新引入的 2 项 P1 均为键盘/交互细节：
  1. **R3-1（P1 · H）**：`回复：▾` 菜单漏传 `autoFocus`（与 `WorkbenchNewMenu` 不一致），导致拔鼠标键盘全流程卡在最后一步——回车展开菜单后焦点留在触发按钮，`ArrowDown + Enter` 无法切换主 Bot。
  2. **R3-2（P1 · F）**：句首 `@Tpyo please check this` 按 `Enter` 第一次只静默收起 0 匹配浮层、零提示，用户需连按两次 `Enter` 才会看到 `未找到成员「@Tpyo」`。

---

## 二、上轮剩余修清单（R2-1..R2-8）逐条复测（改前 → 改后实测）

| 编号 | 级别 | 改前独立实测（`3f3e192`） | 改后独立实测（`b85aadb`） | 结论 |
|---|---|---|---|---|
| R2-1 | **P0** | 点 QA「重新发送」重发整帖 `@FE @BE @QA` 误唤醒 3 人；运行中按钮未隐藏且无轮次标 | 仅调单点 `retryReply(grp-1, chat-bot-qa, seq:5)`，`wakeLog=0`；运行态 QA 报错行标 `#1` 且 `qaRetryHiddenWhileRunning=true`（`eval3-04`） | ✅ 已修 |
| R2-2 | P1 | Bot `⋯ → 加入组` 直接 `addGroupMember`，零确认弹窗 | 弹出 `Modal(tone="warning")` 展示隐私告知、默认焦点在 **`取消`**（`data-modal-autofocus`），点确认前 `addedBeforeConfirm=0`，确认后 `1`（`eval3-join-confirm`） | ✅ 已修 |
| R2-3 | P1 | `+ 新建 → 新建组 → Esc` 与 `⋯ → Bot 设置 → Esc` 焦点均跌落 `BODY` | 均准确还给稳定触发按钮：`isNewTrigger=true`、`moreActionsAttr=true` | ✅ 已修 |
| R2-4 | P1 | 32 字主 Bot 把用户帖 Tag 撑至 `396px`，报错行 56 字且上下重复全称 | 用户帖 Tag 收为 `主 Bot`（`32px`，`title` 悬停全名）；placeholder 精简；忙报错截断至 12 字（`38` 字：`主 Bot「前端架构与组件规范深度评…」正忙…`）（`eval3-01`） | ✅ 已修 |
| R2-5 | P1 | 记忆预览缺“Bot 输出不可信”警示、来源露 `chat-bot-be`、保存/裁剪零反馈 | 明确声明「由 Bot 生成、未经验证，写入后将自动带入后续会话」；来源改 `Backend-Codex / #1 / 16:49`（`hasRawChatId=false`）；确认后显示 `[data-memory-saved-notice]` 裁剪提示（`eval3-bot-settings`） | ✅ 已修 |
| R2-6 | P1 | `@` 在途插话用户帖无标识；状态提示仅 11px 弱灰字且硬编码中文 `；` | 流内用户帖带 `[data-room-steer-badge]="插话"`；提示提至 `12px` 次色（`rgb(97,102,107)`）；`roomNoticeJoiner` 分中英（`eval3-01`/`04`） | ✅ 已修 |
| R2-7 | P2 | `BotSettingsModal`「删除 Bot」折两行；未展开 `BackendPicker` 显示裸 `default` | 「删除 Bot」单行（`28px`, `wrapped=false`）；`BackendPicker` 显示 `kiro-cli`（`eval3-bot-settings`） | ✅ 已修 |
| R2-8 | P2 | Codex 提示错提 `agy` 与 `0644`；`读取失败:`/`工作区:` 混用 ASCII 冒号 | `codexTitle` 干净准确；`读取失败：…`、`工作区：主目录 (~)` 均已全角 `：` | ✅ 已修 |

---

## 三、借 Orca 的 6 项新控件专项评估

| 控件 | 结论 | 独立实测与比对 |
|---|---|---|
| **1. 轻量回复行**（去 `PanelCard` 外壳） | **通过** | DOM 为 `<article>`、底色透明、`0.5px` 底分隔线、过程 `DisclosureRow` 置正文上方（展开宽占比 **`0.996`**），与 `ChatDetail` / DSH 主对话 `ToolRow` 同属编辑器式时间线；3 Bot 连续回复靠作者行 + `0.5px` 线清晰分界（`eval3-01`/`04`/`06`） |
| **2. `■` 停止 / `↩` 回复图标钮** | **通过** | 均为官方 `Button(size="sm", variant="ghost")`（`22×22px`），含明确 `aria-label` 与 `title`（hover 可发现）；点 Backend-Codex 的 `■` 仅调用 `stopMember("chat-bot-be")`，其余 2 张运行活卡不受影响；`■` 消失时状态头行高稳定 `22px` 无纵向跳动（`eval3-04`） |
| **3. `回复：<对象> ▾` 单控件** | **需修（P1+P2）** | 收起宽 `240×24px`，单目标/主 Bot/插话态清晰；**但发现 3 处缺陷**：① `GroupRoomView.tsx:1742` `<Menu>` 缺 `autoFocus`，键盘按回车后焦点不入菜单无法切换主 Bot（**R3-1 P1**）；② 菜单项传了 `MenuItem` 不支持的 `current`（官方 `Menu` 用 `selectedId` 画勾选），且 `(主 Bot)` 拼在 32 字名尾部被 `ellipsis` 截没（`eval3-02` 菜单内零当前态标识），`roomReplyPickerMenuHeading` 成死 key（**R3-3 P2**）；③ `postError !== undefined` 时隐藏整行工具栏，恰在「主 Bot 已删除/未就绪」最需要换主 Bot 时藏掉了切换入口（**R3-3 P2**） |
| **4. 句首 `@Tpyo` 拒发报错** | **需修（P1）** | 点「发送」按钮时自动收起浮层、显示 `未找到成员「@Tpyo」`、草稿完整保留且不被遮挡；**但键盘按 `Enter` 缺陷**：`GroupRoomView.tsx:94` `findActiveMentionQuery` 仅拦截尾部空白 `/\s$/`，输入 `@Tpyo please check this` 时 0 匹配浮层仍开着，按第一次 `Enter` 被第 1712 行吞掉且静默无反馈（`eval3-03`），用户需连按两次 `Enter` 才触发拒发报错（**R3-2 P1**） |
| **5. `revision` 不符提示** | **通过** | 触发后显示 `组成员已变更，已为你刷新，请确认后重发`（无 `revision` 等技术词），自动刷新成员同时草稿 `请核对 revision 竞态草稿是否保留` 完整保留 |
| **6. `Esc` 原位收起 + 归焦** | **通过** | 展开第 3 条回复（`mounted=1`）后在过程内按 `Escape`：`mountedAfterEsc=0`，焦点精准回到该条 `DisclosureRow` 按钮（`role="button"`, `aria-expanded="false"`, `insideReply3=true`）（`eval3-06`） |

---

## 四、八维尺子重跑（A–H）与拔鼠标键盘全流程

| 维度 | 评分 | 独立实测证据（`b85aadb`） |
|---|---|---|
| **A. 视觉一致性** | **通过** | 深色底 `rgb(21,21,23)`，作者/正文对比度 **17.45:1**、路径 **8.54:1**、`回复：▾` **12.11:1**（`eval3-06`）；零 3px 彩色竖条；段头/时间线字阶统一 |
| **B. 官方原语使用** | **通过** | 全官方 `Menu`/`Modal`/`DisclosureRow`/`Button`/`Tag`/`StateDot`；仅 `ReplyPicker` 的 `<Menu>` 需改用官方 `selectedId` 与 `autoFocus` |
| **C. 信息层级** | **通过** | 轻量回复行主文直显、过程折叠、32 字名全程受控不撑版；仅 `ReplyPicker` 菜单内缺当前主 Bot 勾选（P2） |
| **D. 群房间可读性** | **通过** | 1280px 与 900px 均零横滚（`631===631`, `900===900`, `codexDetached=false`，`eval3-05`）；单点重试、轮次标 `#1`、3 Bot 并行活卡清晰 |
| **E. 状态完备与文案** | **通过** | 中英标点统一、无卖萌/内部术语、隐私确认/记忆警示/错误/空态齐备；仅 `postError` 时隐藏 `ReplyPicker` 略有不便（P2） |
| **F. 交互反馈** | **需修（P1）** | IME 保护通过、`↩` 预填 `@名 ` 聚焦输入框、插话流内标 `插话`；仅 `@Tpyo ...` 句首未知提及按 Enter 需按两次（R3-2） |
| **G. 性能可见性** | **通过** | 折叠态 `collapsedTurnBlocks=0`；3 Bot 运行态 `mountedTurnBlocksWhileRunning=0`；单展开 `≤1`；左列 `railRunningAnims=0` |
| **H. 可访问性** | **需修（P1）** | `unnamedButtons=0`；拔鼠标全流程实测：`+ 新建 → 新建组 → 选主 Bot → 创建 → 切回房间 → @ 补全选人 → 发帖 → 展开卡 → Esc 归焦 → ↩ 快回` **10/11 步全部通过**，唯最后一步 `回复：▾` 键盘切主 Bot 因缺 `autoFocus` 失败（R3-1） |

---

## 五、剩余修清单（共 3 项，~15 行，修完可发版）

| 编号 | 级别 | 现象 → 用户影响 | 具体改法（文件:行） |
|---|---|---|---|
| **R3-1** | **P1** | 键盘聚焦 `回复：▾` 按 Enter 打开菜单后，焦点留在触发按钮，方向键+回车无法切换主 Bot | `src/client/GroupRoomView.tsx:1742`：给 `<Menu>` 补 `autoFocus`（与 `MainMonitor.tsx:742` 一致）；可选加 `side="top"` 贴合底栏 |
| **R3-2** | **P1** | 输入 `@Tpyo please check this` 后按 `Enter` 第一次只静默关浮层、零报错，用户误以为按键失效 | `src/client/GroupRoomView.tsx:94`：`findActiveMentionQuery` 改为遇到任意空白（`/\s/.test(query)`，或在无匹配且含空白时）即结束活跃查询，使完整句子按一次 `Enter` 立即进 `submitPost()` 展示 `未找到成员「@Tpyo」`（仍保留 `@nonexistent_bot` 无空格半输入态回车不提交的防误发保护） |
| **R3-3** | **P2** | `ReplyPicker` 菜单内 32 字主 Bot 既无勾选又被截断 `(主 Bot)`；主 Bot 不可用报错时整个 `ReplyPicker` 被隐藏，无法直接切换 | `src/client/GroupRoomView.tsx:1355–1361, 1740–1748`：① `<Menu>` 传官方 `selectedId={activeGroup.hostChatId ? \`host:${activeGroup.hostChatId}\` : undefined}`（删去无效 `current`），菜单顶加 `{ type: 'label', id: 'heading', text: t('roomReplyPickerMenuHeading') }` 复用现成文案，去掉尾部易截断的 `(主 Bot)` 或用 `shortDisplayName`；② 移除 `postError === undefined` 隐藏条件，报错时保持 `ReplyPicker` 可见以便一键换主 Bot |
