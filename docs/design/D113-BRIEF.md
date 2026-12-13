# D113 · 1.9.6 三路独立评审——共用事实简报

> 三位评审(功能 / 性能 / 体验与流畅度)**只对齐这一份事实**。各自定自己的评审框架、顺序和判定标准,**不要去对齐另一位的报告**——同一份事实、三双眼睛,盲区才不重复。lead 合并三份清单后统一派修。

## 被审对象
- 仓库 `/Users/Tulane/Developer/active-projects/dsh-acp-resume`,**main 当前 HEAD = npm `dsh-acp-resume@1.9.6`**(lead 发版时核过 `npm view` 与 tag 一致)。
- `git log -1` 记下你审的 sha;**先读** `AGENTS.md`(仓库规则 + 期望测试基线 1295)、`docs/LESSONS.md`(**第五节顶部的隔离硬规矩,出过真事故**)、`docs/design/DESIGN-SYSTEM.md`(设计系统,§十五是 1.9.6 新增)、`docs/design/D112-TASTE.md`(1.9.6 的审美定调——一句话 + 17 项推导 + 克制清单)、`docs/design/D105-CONVERSATION-FLOW-AUDIT.md`(三视图立场:群房间扫结论 / 直聊专注视图看过程 / 右侧栏派工会话运维视角)、`CHANGELOG.md` 的 `[1.9.6]` 与 `[1.9.5]` 段。

## 它是什么
DeepSeek Harness 的插件:「Bot 群组」。用户建 Bot(每个是一个 ACP 后端的长生会话:kiro-cli / agy / codex,可配模型与强度),拉进群组,在群里 `@` 对话;多 Bot 通过共享域(工作事项 / 黑板 / 记忆,走宿主回环 MCP)协作;Bot 可提议交接,人点「允许」才唤醒下一个;直聊是同一组会话的专注视图;记忆跟 Bot 走(给自己看),黑板跟组走(给别人看)。

## 近三版改了什么(你可能撞到的回归源头)
- **1.9.4**:交接确认(D104)、单组归属 + 跨组 fork + 同名 `@` 消歧(D106)、直聊=视图、黑板分层(D108)、记忆分层(D109)、粘贴图片、帖块排序、访达 reveal、**P0 轮次外保活**(agy 起后台任务后我们曾按 600s 整点杀它——修了:轮次外干活类更新顺延空闲计时 + 2h 封顶 + 成员变动两条路径保护)、agy 下限 1.5.15。
- **1.9.5**:黑板三段 Markdown 渲染、左列 `+N` 溢出菜单、上下文环全员弹层 + >80% 预警、运行卡展开/收起不跳、focus 视图 `⋯` 改「回到顶部」+ 成员切换、Esc 归焦、自我介绍不误弹交接、`⋯` 常驻(后被 1.9.6 改回 hover)。
- **1.9.6**(D112):**去边框留白分区**;受阻卡暖底 + 实心「请接手」;运行卡 2px 蓝左缘;**卡头整条可点**(`role="button"`);**三入口统一进直聊**;共享 `GroupMemberMenu`(左列 `N 人 ⌄` / 顶栏 `成员 N ⌄`,2 人组也显);**底条:状态常显、操作 hover**;bot 回复不显 `→ X`,标签只报例外;修 `--dsw-alias-state-warn-primary` 拼错(受阻曾与报错撞色)、focus 双展开钮、长期记忆裸 `##`、窄栏压字。

## 隔离硬规矩(违反会弹窗到用户桌面——出过事故)
1. **绝不碰用户桌面 DSH**:端口 `50428`、`~/.dsh`、`~/.gemini`——只读都不行(`~/.dsh` 里用户的真实存储可以**只读**核数据,不改)。
2. 隔离 `DSH_HOME=/tmp/<你的>/home`,`dsh --profile web --dump-config` 先建 profile;**目录选择器必须 pin**:见 `docs/design/1.9.0-UX-AUDIT.md` §0 验证过的写法(替换模板的 `[]`,不是追加——追加会 YAML 报错),`--dump-config` 核四项(无 name mismatch / auto `disabled: true` / browse 一对在 / native 不在)。
3. 启动带 `SSH_CONNECTION="127.0.0.1 1 127.0.0.1 1"`;PATH 最前放假 `osascript`(记日志 exit 1);启动前后 `ps -Ao pid,comm | awk '$2=="osascript"'`(**不是** `pgrep -f`,会自匹配)。
4. **不点「选择目录 / 添加工作区」**;`HOME=/tmp/<你的>/ws` 让「~」指向隔离目录;后端 `env.HOME=/Users/Tulane` 保登录。
5. **插件安装**:全局 `dsh` 是 0.2.1-rc.5,会拦 `plugin add`(我们 peer `~0.2.2-rc.5`)。用桌面 app 自带的 CLI:`ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile web add <tgz>`(它是 0.2.2-rc.5)。tgz:`npm pack dsh-acp-resume@1.9.6`。
6. **agy 互污**:三路都是 agy,agy 的组上下文缓存**机器级共享**(`~/.gemini/antigravity-cli/mcp/dsh_group_context`)。**每路**:① 你的 agy 后端用独立 `--gemini-dir /tmp/<你的>/gemini`(1.9.4 的探针用过这招);② 真机跑 agy 前先 `ps -Ao comm | awk '$2=="agy"'`——有别的 agy 在跑组测试就等;③ 测完清你建的会话。
7. **发现影响了用户(弹窗/他的 DSH 异常)立刻停**,如实报,不是修了再试。

## 硬约束(评审判定「该怎么修」时不能越)
`src/run.ts` 不动;D88(禁裸字号、禁 `' · '`);D62/D77(单展开 ≤1、离屏 0 动画、折叠即卸载);协议两层注入(受信任层零不可信正文);人驱动新红线(Bot 间唤醒要么人确认要么人在看);人不写看板;**D112-TASTE 定调不破**(三档语义色之外不加色、零阴影零渐变、零新动画、每视图 ≤2 处新差异)。

## 产出(每路)
- `docs/design/D113-<面>-REVIEW.md`(功能 / 性能 / 体验流畅度各一份;≤120 行):**事实**(量的数字、截图路径)→ **判定**(阻断 / 高 / 中 / 低,每条写「用户在哪一刻、撞上什么、多绕几步」)→ **修复建议**(方向 + 代价;怎么改主设计师定)→ **你没验到的**(如实)。
- 截图 `docs/design/ux-shots-1.9.6-<面>/`。
- **只读,不改 src**;报告写在**你自己的 worktree**里(`git worktree add ../dsh-acp-resume-<面> main`),提交到分支 `d113-<面>`,不推送不打 tag——lead 收。
- 做完回复:评审摘要 + 修复清单(按严重度)+ 你最不满意的三件事。
