# D180 2.3.0 复验修复二轮复验(Kiro,只读):1.x 拒写 / 旧页签只读 / 角色回滚

> 对象:`main` @ `11f529c`。自跑 177 文件 / 1724 例全绿(首轮 `d100-bot-group-store` 的 50ms 计时断言抖了一次，单跑 3 次和全量重跑都绿)。D179 的 7 组真子进程探针全部重跑，另加 6 组;客户端探针用真宿主、真 `ChatDetailSource`、真 `LiveSource` 在 jsdom 里接起来。18 个变异，先对 `d179`/`d178`/`d164` 跑，活下来的再跑全量。脚本与输出在 `d180-probes/`。标注:[跑] 实测,[码] 读代码。

## 结论

**能发。没有回归，也没有新的「中」。** D179 的 M1 宿主和客户端两半都实测堵上，四个低项也都修了。剩下几条「低」都不会造成数据丢失或越权。

## 逐条

1. **D179 探针全量重跑** [跑]:R1 会话身份、R2 在途任务、R4 隔离、R5 花名册、R6 快速直聊的结果和上轮一致;`workbenchCreateGroup` 现在报 `owner-bound-bot`。R3 那 7 个 Remote 全部报 `promoted-to-bot`,`purge(remote=true)` 和 `chatOptions(probe=true)` 也拒;拒掉的 `purge` 不删任何东西，注册表条目和轮日志逐字节不变,Bot 档案还在。C1 旧地址页签：没有输入框、停止、释放、删除和设置,`⋯` 只剩「去 Bot 工作台」。对照组：未升级会话照常能发。
2. **`ownedChat()` 覆盖面** [码+跑]:`panel.ts` 共 74 个 `@Remote`,逐个看过。1.x 侧带 chatId 的有 10 个：7 个写/设置接口都走 `ownedChat`;`turns`/`turn`/`watch` 是只读，故意不拦。另外 6 个(`start`/`teamRoles`/`teamState`/`setTeam`/`presetStatus`/`restoreDispatcher`)不带 chatId。1.x 侧没有 `resetChatSession`/`clearHistory`/`renameChat`/`setChatTitle`;只有工作台的 `workbenchResetChatSession`,它走 `workbenchChat`,按设计放行 Bot。无主的已升级会话从 1.x 路径调用，在 owner 核对那一步就被拒(`gateway/bad-request`)。
3. **只读够不够** [跑]
   - 流式输出没断：升级后打开的观察流照样推出后续正文，轮结束后回复落进历史。宿主侧对照组(未升级)的帧序列完全相同。全程客户端没有发出任何写请求。
   - 已打开的页签：同一客户端升级后 6ms 变只读;别的窗口升级时，要等下一次轮询(有在途轮时约 5 秒)。这期间从旧输入框发出的消息被宿主拒，页面提示「已升级为 Bot」,草稿保留，没有多出一轮。
   - 页面上没有 `job_kill`,这是对的:`job_kill` 是给主模型用的工具，只写在 `acp_chat_stop` 的报错里。用户要停，去工作台：详情页的停止(`workbenchClose`)和成员停止(`workbenchStopChat`)都让在途 D17 任务变 `killed`,`job_kill` 同样有效。
4. **原子回滚** [跑]
   - 模拟花名册写失败：注册表文件逐字节不变，没有 Bot,角色绑定还在,`label` 没被改;按角色派工仍发到原会话;重试升级成功并解绑。
   - 「只读文件」实测：把注册表所在目录设为只读，第一次写就 `EACCES`,什么都没改，根本走不到回滚。回滚只覆盖「第一次写成功、第二次失败」这一种情况。
5. **`resolveRole` 的副作用** [跑]:a 升级后，派给 `architect/b` 仍到 b;派给 `architect/a` 新建会话,a 的轮数不变，没有被复活。只有一个实例的角色升级后,`acp_team_list` 显示 `not provisioned`,再派工新建会话。`acp_team_list` 每个角色一行，不分实例列。
6. **`direct` 口径** [跑+码]:带 owner 的会话升级后 `direct` 仍为空，主会话的 owner 照样能用工作台直聊(`workbenchSend` OK);删掉 `workbenchChat` 里的 `botId` 判断会被测试抓到。无主的升级后置 `direct: true`。快速直聊区要求「无主 + direct + 没有 botId」,所以两种已升级会话都不进快速直聊区，都落在「未入组的 Bot」区 [码]。去掉 botId 条件的变异会被全量测试抓到。上轮存活的 `always-direct`、`keep-old-label` 两个变异这次都被抓到。
7. **最弱三例**(`d179`):18 个变异，杀 13 个;存活 5 个，都跑过全量仍存活。
   - ④「已打开页签即时变只读」是手工改快照，没走真实的刷新链路。删掉 `client/index.ts` 里升级后那行 `details.get(chatId)?.refresh()`,测试不红。
   - 只读页签用例里没有在途轮。把只读页签的观察流切掉(`detail-follow-cut`),测试不红;本次 C1 探针能抓到。
   - `assertRoleSendable`/`sendByRole` 里新加的 `botId` 判断实际走不到(`resolveRole` 已经先把绑定剥掉),删掉不红;客户端 `promoted-to-bot` 的错误文案映射删掉也不红。

## 低

- **双重失败的半态** [跑]:花名册写和回滚写都失败时，升级接口报错，但会话其实已经升级(磁盘上有 `botId`,绑定还在)。派工被 `resolveRole` 兜住，转去新建会话;列表也隐藏了它。只是界面会提示「升级失败」。
- **别的窗口升级的延迟** [跑+码]:旧页签要等下一次轮询才变只读，空闲时轮询会退到 30 秒一次。宿主会拒掉期间的写操作，所以不会出问题。
- **文档** [码]:「已知限制」写的是「无主会话信息泄露」,本意是零泄露，读起来像有泄露;「留待 D179」的编号已被 D179 复验报告占用。
- **已知限制仍在** [跑]:带 owner 的 Bot 可以先开第二个空白会话再入群，与声明一致。
