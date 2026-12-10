# D101-D 群房间消息样式对照 Orca 与重设计规格（`1.9.2` · 只读）

- **对照基线**：Orca HEAD `19f0a425`；我方 `dsh-acp-resume` `main`（`GroupRoomView.tsx`、`prompt-brief.tsx`、`panel-chrome.tsx`、rc.5 `UserMessageBubble`）；实测由独立 Vite + 真实 `design-platform.css` 在无头 Chromium 采集 `getComputedStyle`。

---

## 一、Orca 实测表（源码实证）

| 元素 | 源码位置 | 字号 / 字重 / 行高 | 气泡（圆角 / 底色 / 内边距） | 作者标签与时间戳 | 收起态行数 |
|---|---|---|---|---|---|
| **用户行** | `BotGroupChat.tsx:30,170` 复用主对话 `NativeChatUserMessageRow.tsx:144-205` + `NativeChatUserBubble.tsx:14` + `NativeChatUserMessageBody.tsx:37-45` | **`13px` / `400` / `1.5`（`20px`）**，走 `--chat-font-size` 与 `<NativeChatMarkdown variant="document">`（**与 Bot 回复 100% 同源**） | 有：`max-w-[80%]` 右对齐，`12px`（`rounded-xl`），`1px border-chat-user-border`，`bg-chat-user-surface`，`10px 14px` | **无「你」标签行**；时间戳/复制/回复在气泡下方 **hover 才显**（`can-hover:opacity-0`，常态零高度） | 1 块（超长由 `NativeChatUserMessageFold` 自动折） |
| **Bot 轮** | `BotGroupTurn.tsx:312-367` + `NativeChatWorkingStatus.tsx:99-160` | 正文 **`13px` / `400` / `1.5`**；状态头 `13px` 弱色 `min-h-6`（`24px`） | **无气泡**，直接贴流 | 顶行头像 + 名 + 耗时；**展开箭头 `<ChevronRight>` 紧贴耗时行内**；右端 `■`/`↩` | **2 块**：① 1 行状态头（含行内展开箭头）+ ② 正文 |

---

## 二、我方 Chromium 实测表（`getComputedStyle` · 浅色主题）

| 区域 / 元素 | `fontSize` | `fontWeight` | `lineHeight` | `fontFamily` | 表面 / 圆角 / 内边距 | 问题标红 |
|---|---|---|---|---|---|---|
| **群用户帖「你」行**（`postAuthor`） | `11px` | **`600`** | `normal`（`15px`） | `"PingFang SC"` | 无底 | ❌ **单字「你」硬占一整行**（含 gap 吃掉 `21px`，占总高 `64px` 的 1/3） |
| **群用户帖正文**（`postText`） | `14px` | `400`（`@mention` **`500`**） | ❌ **`21.7px`**（硬写 `1.55`） | ❌ **`"PingFang SC"`** | `PanelCard` `10px`、`0.5px border-l2`、`rgb(255,255,255)`（与底同白）、`10px 12px` | ❌ 字体栈缺 `--dsw-font-family`（英文落 PingFang 偏粗）、行高与回复 `24px` 不齐、浅色下 `--dsw-alias-bg-layer-2` 等于白底 |
| **群 Bot 回复正文**（`replyBodyP`） | `14px` | `400` | **`24px`** | **`-apple-system, system-ui, Segoe UI, PingFang SC...`** | 无气泡，底 `0.5px` 线 | ✅ 正文合规；但 ❌ **收起态拆成 3 行**（状态头 `22px` / 独立 `replyMetaBar` `24px` / 正文 `24px`，运行卡亦 3 行） |
| **单聊用户块**（`PromptBrief`） | ❌ **`13px`** | `400` | ❌ **`20px`** | 折叠 `"PingFang SC"` / 展开 `-apple-system...` | 左对齐全宽、`8px`、`1px border-l2`、`rgb(250,250,250)`、`8px 10px` | 定位为「主模型委派长任务书」（D72），不适用群聊对话 |
| **DSH 官方气泡**（`UserMessageBubble`） | `14px` | `400` | `22px` | `"PingFang SC"` | 无边框、`20px` 圆角、`rgb(237,243,254)` 浅蓝底、`10px 16px` | 蓝底会吃掉 `@Bot` 品牌色高亮，且 20px 药丸过像 IM |

---

## 三、设计决策：学什么、不学什么、与 DSH 对齐

- **结论：取「Orca 的聊天流几何结构」×「DSH 的中性低饱和皮肤与 Markdown 正文字阶」**。
  - **为什么不套单聊 `PromptBrief`**：`PromptBrief`（D72）服务的是主模型下发的几十行结构化派工任务书，左对齐折叠框会破坏群聊「我问 / Bot 答」的对话节奏。
  - **为什么不直接套 DSH 蓝底 `UserMessageBubble`**：群帖内含 `@Bot` 语义高亮与插话/主 Bot 轻标，浅蓝底（`--dsw-specific-bubble`）会削弱 `@` 对比度，且 20px 药丸与编辑器式 `0.5px` 轻流风格冲突。
  - **直接学 Orca 的 3 点**：① 删「你」独立顶行（右对齐 + 气泡已自明身份），时间戳退至气泡外下方右对齐（无标签时 hover 才显）；② 用户正文与 Bot 回复**100% 共用同一套字体栈/字号/字重/行高**；③ Bot 回复卡与运行卡**砍掉独立的第 2 行 `replyMetaBar`**，把过程展开收进状态头行内，收起态严守 **2 块（状态头 + 正文）**。
  - **用 DSH 皮肤不抄 Orca 配色**：用户气泡改用 `--dsw-alias-card-fill`（浅色 `#fafafa` / 深色 `neutral-850`，与白底清晰分离）+ `0.5px solid var(--dsw-alias-border-l2)` + `12px`（`var(--dsw-radius-md)`），全走 `panel-chrome` token 与 D88 lint（零 `·`、零裸字号）。

---

## 四、`GroupRoomView.tsx` 具体修清单与结构草图

| 目标位置（`main` `GroupRoomView.tsx`） | 具体改法 |
|---|---|
| `GroupUserPostCard`（`:745-767`）+ `styles.userPost*`（`:340-375`） | 1. **删除 `userPostMeta` 顶行与 `userPostAuthor`（「你」）**。<br>2. 气泡容器改 `maxWidth: 'min(720px, 82%)'`、`borderRadius: 'var(--dsw-radius-md, 12px)'`、`padding: '10px 14px'`、`background: CARD_SURFACE`（`--dsw-alias-card-fill`）、`border: CARD_BORDER`。<br>3. `userPostText` 统一对齐 Bot 正文：`fontFamily: 'var(--dsw-font-family)'`、`fontSize: FONT_SIZE_BODY`、`fontWeight: 400`、`lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))'`；`mentionChip` 改 `fontWeight: 400`（靠浅品牌底色+品牌文字色区分，不加粗）。<br>4. 时间戳与可选 Tag（`插话` / `主 Bot` / `备忘`）移至**气泡下方右对齐**次色单行（`11px`）：无 Tag 时通过 CSS class `.acp-room-post:hover .acp-room-post-foot` 默认 `opacity: 0`（高度收紧或贴底），悬停/聚焦显示。 |
| `GroupReplyCard`（`:879-977`）+ `GroupRunningMemberCard`（`:1050-1126`） | 1. **删除独立的第 2 行 `replyMetaBar`**，收起态仅留「行 1 状态头 + 行 2 正文/运行摘要」。<br>2. 状态头中将「状态 + 耗时」包成行内紧凑按钮（后接 `IconChevronRightOutlineRegular` 12px，展开旋 90°，带 `aria-expanded`、`data-room-process-toggle` 与 `Esc` 归焦 ref），直接点击切换展开 `TurnBlocks`。<br>3. 原 `replyMetaBar` 右侧低频动作（「记入长期记忆」「打开完整会话 ↗」）收进状态头最右端官方 `Menu`（`⋯` 按钮，紧挨 `■` / `↩`），状态头维持单行 `24px`。 |

```text
用户帖（无「你」顶行，常态干净，hover 露时间）：
                                        ┌─────────────────────────────────────────┐
                                        │ @Frontend-Bot 请核对一下顶部消息样式和    │
                                        │ 正文是否同一套字号字重。                  │
                                        └─────────────────────────────────────────┘
                                                      [插话]  1分钟前 (无标时 hover 显)

Bot 回复 / 运行卡（收起态严格 2 块，过程展开在状态头行内）：
● Frontend-Bot  ·  ~/Developer/app          #1  ·  已完成  ·  4秒 ▸   [↩]  [⋯]
已经核对完毕，这里是 Bot 的常规回复正文（与用户帖同用 14px / 400 / 24px 行高）。
```

## 补充(用户 1.9.0 真机截图后追加):正文列限宽

**现象**:bot 回复正文**撑满整个右主区**——2728px 屏上一行 100+ 汉字(`GroupRoomView.tsx` 的 `replyBody` 没有 `maxWidth`)。

**Orca 实测**(`native-chat-appearance-style.ts:39-40`、`main.css:349`):时间线列 `mx-auto w-full max-w-(--chat-content-max-width)`,**默认 `46rem`(736px)居中**;该变量用户可调(`full` → 无限制 / `wide` → 更宽 / 默认)。

**修**:房间流的帖子与回复正文列统一 `maxWidth: 736px; marginInline: 'auto'`(和 DSH 主对话的阅读列宽对齐);**状态头、成员条、输入框不受此限**(撑满,操作件靠右)。代码块 / Diff / 终端块**随正文列限宽**,内部横滚。长路径仍走 `shortenDisplayPath`。

## 补充 2(用户 1.9.0 真机截图后追加):正文截断与「省略提示」——都要去掉

### A. 正文被截(真 bug,数据丢失)

**现象**:bot 详情页看完整对话,最后一轮末尾「后文已省略」,**永远看不到完整回复**。
**根因**(`turn-log.ts:174` + `:194`):`text` 块写日志时超过 `MESSAGE_MAX_CHARS`(8192)就截,整行 128 KiB 放不下时再截——**回复正文在落盘时就被砍了**。详情页结算后从日志加载,所以不是显示问题,是**后面的字没存**。D18 定「按轮日志是诊断镜像」时的假设——现在详情页整个靠它,假设过时了。1.9.1 的 21,768 字回复实测只存了开头。

**用户追问**:有没有「收起来、在折叠面板里写『后文已省略』、点开能看全」的东西?——**没有**。现在的「后文已省略」是纯截断:字在落盘时砍了,**没有任何地方能点开**。所以不走「折叠 + 省略提示」,直接改:**不截,全显示**。将来若正文长到需要折叠(几千行),再做成「收起 → 点开看全」且全文必须还在——那才允许出现「展开 N 行」这种字,**且不是免责声明,是操作入口**。

**修**:
1. **回复正文(`text` 块)不设字符上限**——完整落盘。整行上限从 128 KiB **提到 2 MiB**(和内存预算 `BODY_BUDGET_CHARS` 同量级);正文放不下时**先丢工具输出、再丢工具输入**(D75 既有顺序),**正文永远最后丢、且不截断**——只有整行超 2 MiB 才截,且截了要在轮次头部记一条(不是尾部)。
2. `OUTPUT_MAX_CHARS`(32 KiB,工具输出)和 `NOTE_MAX_CHARS` 保留——那是工具输出,不是正文。
3. **旧日志不迁移**(已丢的找不回);新轮次完整。

### B. 「省略提示」文案(用户原话:「这种提示真的挺多余的…我们不用做那些免责声明」)

**用户原则**:省略如果不影响正文理解,就**不写提示**;真正不好用的改掉,好用的直接用;免责声明不要。

**改**:
- 删掉轮次头部那句「为控制内存和记录大小,本轮较早的 N 个工具调用只保留了标题和输入,输出已省略」——工具输出被省略**不影响理解正文**,不提示。
- 「后文已省略」「前文已省略」:正文不再截(A 修了),这两条**自然消失**;工具块内如果真的截了输出,**不显示文字提示**——工具卡的「展开」里末尾用一行淡灰的省略号行(视觉暗示,不是声明)。
- 「上下文已用 X%」**保留**——那是 bot 的状态,不是我们的免责。
- 全站审一遍 `locales.ts`:凡是「为控制…」「已省略」「受预算限制」这类**解释我们自己实现细节**的文案,全删。用户只需要看到内容。

## 补充 3(用户 2026-12-10):多轮对话的呈现——去掉「一轮一卡 + 折叠历史」

**用户原话**:「已经完成的一轮,我再发一个新的轮,你直接看不到,你得把它折叠掉,然后看最新的。这肯定不对,我们的多轮消息不该以一轮一轮的折叠态的单独的消息卡片来呈现…它肯定是一个多轮对话。」

**根因**(`ChatDetail.tsx:1490`,1.3.1 定的「两段不变秩序」):详情页 = **上面「更早的 N 条」折叠历史 + 下面一个焦点轮**;历史默认收起,每来一轮前面的就进折叠。这是**派工子代理时代**的形式——主模型派一次任务看一次结果,一轮结束就走,「一轮 = 一张卡、焦点永远在最新」是对的。1.9.0 后 bot 是持久实体,和它的会话是**真正的多轮对话**,要来回翻看——这个结构不再成立。

**改成:连续对话流(对齐 DSH 主对话 / Orca 的 NativeChatTranscriptColumn)**
1. **所有轮次按时间顺序连续排**,不折叠、不收起、没有「焦点轮」和「历史」的区分。用户帖(bot 视角)和 bot 回复交替,像聊天记录。
2. **每轮默认收起过程,展开正文**:bot 回复 = 1 行状态头(状态点 + `#N` + 耗时 + 展开/停止/回复) + **完整正文**;思考/工具折在状态头里,点开原位展开(单展开 ≤1 不变)。**正文永远可见,不进折叠**。
3. **默认定位到最后一轮**(打开就滚到底);**往上滚就看历史**——和所有聊天软件一样。在途时自动跟底,用户往上滚就停跟(出现「回到最新 ↓」),滚回底部恢复跟。
4. **指令块(用户帖)**:默认显示**首行 + 截断**(长指令点「查看指令」展开,`prompt-brief` 现有的),不占整屏。
5. **去掉**:`EarlierHistory` 组件、「更早的 N 条记录」、焦点轮/历史的二分。`TurnProcessTimeline` / `partitionTurnTimeline` 这些**保留**(单轮内部的过程折叠还要用)。
6. **性能**(D62/D77 不能破):连续流里**每轮的过程块默认不挂载**(只有正文 + 状态头);轮次多了(>50)用**窗口化**——只挂载视口附近的轮次,或者「顶部加载更多」(滚到顶再挂更早的,一次 20 轮,不折叠只是分页加载)。你选一个,说理由。
7. **群房间**(`GroupRoomView`)**同样**是连续流——它现在已经是(帖子和回复按序排),核一下没有「历史折叠」的逻辑混进去。

**不变**:单轮内过程折叠、工具卡展开态、`Esc` 归焦、D46 离屏断流、正文 736px 限宽——都在。
