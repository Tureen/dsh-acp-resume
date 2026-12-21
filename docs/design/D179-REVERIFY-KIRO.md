# D179 2.3.0 复验(Kiro,只读):D178 ACP 会话原地升级为 Bot

> 对象:`main` @ `943d87d`。自跑 176 文件 / 1720 例全绿。真 mock ACP 子进程探针 7 组(R1–R6 宿主、C1 jsdom 客户端),对 `d178`/`d164` 跑了 11 个变异(杀 9)。脚本与输出在 `d179-probes/`。标注:[跑] 实测,[码] 读代码。

## 结论

**能发，没有阻断项。建议发前修一个「中」(M1)。** 会话身份确实原地保留，入群隔离和工具拒认都实测成立。漏的是 1.x 面板那一侧：已升级的会话仍能从 1.x 的 Remote 接口和已打开的详情页签继续发、关、删。

## 中

- **M1 1.x 面板仍可操作已升级会话** [跑]
  - 宿主侧(R3):对一个带 owner 的已升级会话,`panel.list()` 仍返回它(带 `botId`,靠客户端过滤);`send` 成功并跑完一轮,`chatOptions`、`close`、`purge` 都成功。`purge` 删掉了会话记录和轮日志,Bot 档案却还在，成了指向空记录的孤儿 Bot。
  - 客户端(C1):旧地址 `dsh-resource://acp-resume-chat/<chatId>` 的 1.x 详情页签在升级后仍显示可写输入框，发出的消息走 1.x 通道送达;`⋯` 菜单仍有「释放」「删除」;页面上没有任何「已升级为 Bot」的提示。
  - 原因 [码]:这几个接口都经 `ownedChat()` 取会话，它只核对 owner,不看 `botId`。
  - 建议:`ownedChat` 系接口对带 `botId` 的会话拒绝(至少 `send`/`steer`/`purge`);1.x 详情页对已升级会话改只读，并给「去 Bot 工作台」入口。

## 逐条

1. **会话不变** [跑]:升级前后注册表条目只变了 `botId` 和 `label` 两个键;`remoteSessionId` 不变、没有重连事件;轮日志逐字节相同，升级后在工作台发的一轮追加到同一个 `turns/<chatId>.jsonl`。重启池后 `botId`、`promotedFrom` 都在,owner 仍是原主会话。
2. **D44/D96 隔离**
   - ① 两条入群路径都拒 [跑]:池的 `addGroupMember`/`addGroupBot`/`createGroup`,Remote 的 `workbenchAddGroupMember`/`workbenchAddGroupBot` 都报 `owner-bound-bot`「仍关联主会话，暂不可入群」。
   - ② 候选列表置灰：候选项带 `disabledReason`,`⋯ → 加入组` 菜单项 `disabled` [码];测试覆盖了横幅和禁用理由。
   - ③ 弹窗绕不过：弹窗最终调的就是 ① 里那两个 Remote,宿主侧拒 [跑]。
   - ④ 主会话桥保留(owner 不变 [跑]);`read_peer_turns` 遇到任一方带 owner 就返回空 [码],而带 owner 的会话进不了群 [跑],所以群工具读不到它。
   - ⑤ 非 owner 调 `workbenchSend` 报 `workbench-forbidden` [跑]。
3. **在途轮** [跑](真 `LocalJobRegistry` + 真子进程):升级时正在跑的 D17 任务照常 `completed`,结果完整。升级后对这轮 steer、stop、再 send 都报「已是 Bot」。
   - 我的判断：在途轮的 steer 拒掉是对的。拒认口径一致，用户还能在工作台插话。要停这轮，主模型仍可 `job_kill`(实测 `killed`,`inFlight` 归 false)。`acp_chat_stop` 也被拒，只剩 `job_kill` 一条路，可在拒认文案里点明(低)。
4. **花名册** [跑]:`architect/a`、`architect/b` 两个实例，升级 a 后只解绑 a,b 原样;`acp_team_list` 里 b 仍 idle;再给 a 派工会新建会话。
5. **五处隐藏**:1.x 侧栏列表 ✓、`acp_chat_list` ✓(两个过滤变异都被杀);团队角色卡 ✓、`acp_workflow` 角色解析 ✓(都随花名册解绑，解析到新会话 [跑]+[码]);运行中的工作流会挡住升级(变异被杀)。**第五处旧地址的 1.x 详情页没有隐藏**,见 M1。
6. **D164 回归** [跑]:快速直聊「转 Bot」走同一个原地升级，入群时复用同一 `chatId`,结果是 `taken-over`;旧的「转换提示」文案中英文都已删 ✓。
7. **双重显示** [跑]:主会话侧栏里已打开的 1.x 页签不会关闭，也不会变样，仍能写，见 M1。工作台和这个页签会同时驱动同一个会话。每会话单飞(D6)保证不会两轮并发，但用户看不出两边是同一个会话 [码]。
8. **最弱三例**(`d178`)
   - 没有任何用例覆盖 1.x 面板 Remote 或已打开的 1.x 详情页签面对已升级会话的行为(M1 的漏洞因此没被发现)。
   - 在途用例用的是假 `connect` 加同步 send,没接 jobs 注册表，真 D17 路径只有本次探针覆盖。
   - 带 owner 拒入群的用例没测「先开第二个会话再入群」和 `workbenchCreateGroup`;另有两个变异存活：给带 owner 的会话也置 `direct`、保留旧 `label`,改了都不红。

## 低

- **带 owner 的 Bot 能经第二个会话入群** [跑]:`startBotChat(bot.id)` 给它新开一个无 owner 的会话后,`addGroupBot` 成功，群成员里是这个新会话。没有泄露(新会话不连主会话、内容是空的),但和「暂不可入群」的规则矛盾，而且入群的是空白会话。`workbenchStartBotChat` 是公开 Remote。
- **错误码不统一** [跑]:`workbenchCreateGroup` 报 `gateway/bad-request`,文案相同，其余入群接口报 `acp-resume/owner-bound-bot`。
- **两次写不是一起原子** [码]:`Registry.promoteChat` 写 `botId` 是一次原子写，随后 `roster.removeChat` 另写一次。第二次写失败或中途崩溃，会留下「已是 Bot 但角色仍绑着」;而按角色派工的路径(`assertRoleSendable`/`sendByRole`)不查 `botId`,主会话会继续把角色消息发进这个 Bot 的会话。
- **与设计描述不符** [跑]:带 owner 的会话升级后不置 `direct: true`(只有无 owner 的才置),`label` 被改成 Bot 名(旧名留在 `promotedFrom.label`)。两者行为合理，但设计里写的是「置 direct: true」,测试也没钉住任何一种。
