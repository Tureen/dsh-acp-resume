# D110 ego 真机复现:1.9.4 两个显示 bug(只复现+定位,未改 src)

环境:npm 1.9.4(tarball shasum `8ce390f…26d5`,与 latest 一致),隔离 web 实例(DSH_HOME/HOME 在 `/tmp/dsh-iso-194`,端口 47419,App 自带 CLI 0.2.2-rc.5),群「复现组」+ 两个 kiro bot(架构师/测试员),ego 视口 1440×900。**只测了 web profile,桌面 App 窗口未测。** 源码对照 `v1.9.4^{commit}`=a029a73。截图在 `d110-ego-repro/shots/`,原始测量 `d110-ego-repro/{b1,b2,b3,e1}.json`。

## ① 运行中卡片「展开后收起」

**操作**:在房间 `@测试员` 让它前台 `sleep 30~45`,出现运行中卡片后点表头 `▸` 展开、再点收起;另测 Esc 收起、点尾巴展开、展开着等结算、两张运行中卡片。

**没复现的(猜测的残留类都不成立)**:收起后卡片高度每次都回到 157px(尾巴盒 112px ✓);sticky 表头 0、固定收起条 0、蓝色左边线 0、重复 key 0、无叠影。`getAnimations()` 运行中恒为 2,不是 0:是卡片内「运行中」TextShimmer 的 sweep/highlight,运行期间本来就有,展开时变 0 或 4,结算后 0。Esc 能收起(焦点留在切换按钮上),点收起态尾巴能展开。展开着等结算(C):展开态自动清除,233px 运行卡 → 67px 回复卡,scrollTop 892→866,干净。

**看到的显示问题(归类:位置跳 + 高度反直觉)**:
1. **展开反而变矮**:收起态 = 表头 + 定高 112px 尾巴盒(GroupRoomView:841),内容少时大半是空灰底。展开后改成按真实过程高度:A 测 157→141(-16px),H 测刚开跑时 157→**75**(-82px),展开态只显示「正在运行」一行,信息比收起态尾巴里的「在前台等待 30 秒」还少。所以「展开」时下方内容上跳,「收起」时又下跳。截图 `A0/A1/A2`、`H1-expanded-before-esc` / `H2-after-esc`。
2. **贴底时收起,卡片下跳 124px**(B):展开 281px,滚到表头接近顶部(runTop 39,scrollTop 771),点 `▾` 收起后约 100ms 内 scrollTop 771→647,卡片 runTop 39→163。原因(读码推断):`followBottom = followingTail && expandedKey === undefined`(:4492),收起瞬间恢复贴底,内容变矮后 scroll 被夹到底部,用户看的位置被拽走。截图 `B2-expanded-scrolled` → `B3a-collapse-100ms` → `B3-collapsed`。
3. **表头横移**:展开态表头用 `replyHeaderExpanded`(padding `4px 8px`,:636),收起/展开切换时头像和名字右移 8px、下移 4px。对比 `A0` 与 `A1`。
4. **邻卡迟一帧**(D,两张运行卡,收起第一张 169→157):首帧两卡之间留 32px 空隙,第二张约 144ms 后才上移 12px 补齐;首帧箭头还在旋转中途。截图 `D2a-collapse-0ms` → `D2-collapsed`。
5. 固定收起条只在展开表头滚出顶部才出现,B 测 runTop 最小 39,没触发到,**这条路径未测**。

**结论**:lead 对 ① 没有假设。实测「高度不恢复 / 残留 / 闪烁」都不成立;用户说的「显示问题」最可能是 1+2:展开变矮造成上跳,贴底收起再被拽 124px,加上表头 8px 横移和邻卡一帧空隙,观感就是「跳一下」。桌面 App 是否另有残留需要另测。

## ②「打开完整会话 ↗」打不开

入口是 `⋯`(`[data-room-reply-more]`,ReplyOverflowMenu :1499,唯一一项「打开完整会话 ↗」)。1.9.4 里它不开新页面,而是在同一群里进入单成员 focus 视图(MainMonitor:2844 `setSelection({kind:'group', focusChatId})`),判断标志是 `[data-group-room]` 上出现 `data-room-focus-bot`。URL 全程不变,控制台全程无报错。

- **ⓐ 房间里的回复卡**:悬停 → `⋯` → 点菜单项 → **能打开**:`data-room-focus-bot=chat-d894…`,顶栏「← 回到群 › 架构师」,输入框提示「直接发给 架构师…」。截图 `E2-menu-open` / `E3-after-open-a`。房间里运行中卡片的 `⋯` 同样能打开(`G-a-room-running-after`)。
- **ⓑ 已在 focus 视图,想换到另一个成员**:**用 `⋯` 做不到**。focus 视图只显示当前成员的卡,已结算回复卡上根本不渲染 `⋯`(`F0-focus-arch`),页面上没有别的成员入口(计数 0,也没有外部运行横幅)。只能点左栏头像(title「架构师 · 空闲(点击查看完整会话)」)切换,这条能用(`G-b-rail-switch`)。
- **ⓒ focus 视图里,当前成员自己的运行中卡片 `⋯` → 打开完整会话**:菜单能弹、项能点,**点了没有任何变化**:focus、选中状态、URL、滚动都不变,也没有提示。这就是「打不开」。截图 `G-c-focus-same-member-menu` / `-after`。
- 可达性附注:回复卡的 `⋯` 在悬停前透明度为 0,按钮 `tabIndex=-1`,键盘到不了;不悬停的人会以为没有这个按钮。

**哪条假设成立**:lead 假设 (a)「已经在 focus 视图里再点 = 无变化」**成立**,即 ⓒ。假设 (b)「`selectedGroup.members` 不含该 chatId,走到 `kind:'bot'` 分支」**未命中**:两个 chat 都在 members 里,每次点击都走第一个分支。另有一个读码推断,未向用户核实:菜单写着「完整会话 ↗」,箭头暗示会开新页或新标签,实际只是同一房间换成单成员视图,用户可能因此觉得「没打开」。

## 顺带发现(不在两个 bug 内)

- Esc 关闭后的焦点恢复(GroupRoomView:2754)仍用 `closingKey.startsWith('reply:'|'live:')` 拼选择器,但 key 已改成 `postSeq:chatId`,这段永远不会执行(读码确认;H 测里焦点本来就在切换按钮上,看不出差别)。
- bot 自我介绍类回复会误触发交接条「→ 请 测试员 接手…」,带允许/忽略按钮。
- 假 osascript 在实例启动时被调用过 1 次:`POSIX path of (path to documents folder …)`,是不弹窗的路径查询,已被拦截,真 osascript 未运行。

清理:隔离实例已停,本次 kiro 会话已删,ego 任务空间已关;`/tmp/dsh-iso-194` 保留给 lead。
