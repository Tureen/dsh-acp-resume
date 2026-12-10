# D101-G:Markdown 链接不可点、右键无菜单(调研，只读)
结论：DSH 有这套能力，是我们没接;另外，agy 的链接写法连 DSH 主对话自己也打不开。

- **DSH 侧。**主对话外面包了一层 `MarkdownDelegateProvider`,由它提供打开文件、打开外链、右键菜单三个回调;我们的 `DetailMarkdown` 什么都没包。
- **agy 侧。**agy 输出的文件链接是 `file:///绝对路径`,DSH 的解析器不把 `file:` 当作文件链接，在主对话里同样点不动。用户截图里那些蓝色链接正是这种。
- **怎么验证的。**在隔离 DSH web(rc.5)里装了 1.9.1(`c94b679`)实测:
  - 主对话：假 LLM 输出 8 种链接。
  - 群房间：真实 agy 输出，加上一个固定输出这 8 种链接的 mock Bot。
  - 右侧栏详情：一个伴随直聊。
- **两处只能读码。**桌面端 Electron 的行为没法在隔离环境里实测，靠读 `app.asar` 里的 `lib/main.js`;rc.5 的 `ui-primitives` 读的是 rc.3 源码，再在 rc.5 的打包产物里逐段核对过，两者一致。

## 1. DSH 主对话的链接行为(实测 + 源码)
| 链接写法 | 渲染成 | 左键 | 右键菜单 |
|---|---|---|---|
| `[x](README.md)`、`./docs/a.md#L3`、`/abs/a.md` | 带文件图标的 `<button>` | 在右侧栏打开文档预览，带行号的会跳到那一行;文件不存在时，预览里显示「文件不存在」 | 在侧边栏打开 / 在浮窗中打开 / 在 Finder 中显示 / 用 Typora(即默认应用)打开 / 复制文件路径 / 下载 |
| `https://…` | `<a target=_blank>`,带地球图标 | 桌面端：设置项「链接打开方式」默认是 `sidebar`,在右侧栏内置浏览器打开;web 上用 `window.open` 开新标签，实测弹出了新标签 | 在侧边栏打开(web 上置灰)/ 外部浏览器打开 / 复制链接地址 |
| `file:///…`、`dsh-resource://…`、`vscode://…` | 普通 `<a>`,没有 target | 无反应。桌面主窗口的 `will-navigate` 会拦下非 `dsh-app:` 的跳转(main.js:20349) | 无。桌面端原生菜单只在有选中文字或输入框里才出现(main.js:20318) |

- **源码出处。**
  - 打开文件：`dsh-client-ui-chat` 的 apply.ts:274-281,`openFile` 把路径交给 `ctx.sidebarRight.openResource(fileAddressFor(sessionId,cwd,path))`,地址形如 `dsh-resource://file/session/<id>/<path>`。
  - 打开外链：apply.ts:283-289,`openExternalLink` 按设置走侧栏浏览器或 `window.open`。默认值在 chat-settings.ts:71。
  - 右键：ChatView.tsx:69-80,`useContextMenu().getTriggerProps` 返回 `{kind:'file'|'url'|'image', value:{sessionId,…}}`;ChatView.tsx:274-285 用 `MarkdownDelegateProvider` 把这三个回调注入下去。
  - 右键菜单项：`ui-open-in-app` 的 context-menus.tsx:105-136(文件)、189-199(链接);「下载」来自 `ui-file-actions` 的 context-menus.tsx:49。
  - 桌面端外链：主窗口的 `setWindowOpenHandler` 只把 http(s) 交给 `shell.openExternal`(main.js:20279)。

## 2. 官方 `MarkdownText` 与链接相关的契约
- **组件本身的 props 不管点击。**`MarkdownText` 只有 `text / streaming / labels / fileMentions? / pathImages? / variant / omitHtml / textInteractionSource`(MarkdownText.tsx:186-196),**没有** `onLinkClick`、`components.a` 这类参数。
- **链接行为由外层的 `MarkdownDelegateProvider` 决定**(MarkdownDelegate.tsx:35-66;rc.5 运行时导出给插件，类型在 `lib/types/markdown/MarkdownDelegate.d.ts`):
  - `openFile(path, {line?})`:没传时，本地文件链接**只渲染成纯文字**(render.tsx:644)。
  - `openExternalLink(href)`:只接 http(s);没传时保留原生 `<a target=_blank>`(render.tsx:602-625)。
  - `getTriggerProps(target)`:右键入口。`target` 是 `{kind:'file',path,line?} | {kind:'url',url} | {kind:'image',…}`;没传时既没有右键菜单，也没有 Shift+F10。
  - `fileImages`(本地图片预览)、`renderCode`(代码块)。
- **规则只在流式结束后生效。**流式输出期间，本地文件链接一律是文字(render.tsx:631)。
- **`file:` 不算文件链接。**`parseFileLink` 遇到能被 `URL` 解析的 `file:` 返回 undefined(file-link.ts:35),于是被当作普通 `<a>`。这就是 agy 链接点不动的根因，DSH 主对话里也一样。

## 3. 我们的缺口
- `DetailMarkdown`(detail-markdown.tsx:11-19)外面没有任何 Provider。它被用在这些地方:
  - 群房间回复卡(GroupRoomView.tsx:992)。
  - 详情正文(ChatDetail.tsx:543/557/775)。
  - 过程块(turn-blocks.tsx:461/648/809)。
- 实测结果：在群房间和右侧栏详情里，路径链接都只是黑色文字;`file://` 和 `dsh-resource://` 是蓝色但点不动;http 能开新标签。DSH 的右键菜单在这些地方都不出现。
- **能拿到的东西：**
  - **`main` 槽。**用 React fiber 读出了 `MainMonitorView` 的实际 props,里面已经有 `useContextMenu`、`useResource`、`useRemoteAccess`、`renderFactorySlot`、`useSessions`、`useWorkspaces`。这些是 DSH 通过 `slots.provideRoot` 注入给每个槽的，我们没用。
  - **右侧栏的详情页签。**`tab.actions.openResource` 已经在用(ChatsPanel.tsx:1012),所以这里可以直接打开文件预览。
- **在工作台里拿不到的东西。**文件预览和文件右键菜单都要绑定一个 DSH 会话，工作台里的 Bot、组和快速直聊没有主会话:
  - **右侧栏开文档。**`sidebarRight.openResource` 打开的是「当前在屏会话」的右侧栏，没有会话时直接抛错(sidebar-right service.ts:854-863)。实测：工作台打开时，会话视图连同右侧栏都被隐藏了(按钮还在，但不可见)。
  - **文档预览。**`documentpreview` 只认 `session` 范围的地址(definition.ts:52)。`file/absolute/…` 这个地址格式存在，但没有页签类型能打开它。
  - **文件右键菜单。**`file` 和 `url` 两种目标都要求 `sessionId`(context-menu types.ts:28-41),文件那一组靠 `workspaceFiles.stat(sessionId,…)` 判断可不可用;没有会话时，只有「复制路径」还能用。
- **绕法。**
  - 「在 Finder 中显示」和「默认应用打开」可以直接调 `remote.session.openWorkspacePath({path, action})`:它不需要会话，只接受绝对路径，仅 owner 可调(session-controller index.ts:373;liveshare 分级表里写的是 owner-only)。
  - 预览只能由我们自己在 `main` 槽里做。

## 4. 修法(1.9.2-A)
1. **`detail-markdown.tsx`。**在交给 `MarkdownText` 之前，把**链接目标**里的 `file:///abs` 改写成 `/abs`(只改 `](file://…)` 这种写法，正文不动)。这样 agy 的链接就会走文件分支。改写和 DSH 的规则一致：对 DSH 来说，绝对路径本来就是文件链接。
2. **加一个 `AcpMarkdownLinks` Provider。**接收 `{ cwd, open, menu }`,外面包一层 `MarkdownDelegateProvider`,不用逐个改 `DetailMarkdown` 的调用处。
   - **右侧栏详情(带主会话归属的会话)。**`ChatDetailBody` 新增 `linkHost` prop,由 index.ts 的详情页签传入:
     - `openFile`:路径按 **ACP 会话自己的 cwd** 解析成绝对路径，而不是按主会话的 cwd 解析，再交给 `tab.actions.openResource(fileAddressFor(ownerSessionId, sessionCwd, abs))`。实测主对话里 workspace 外的绝对路径也能正常预览。
     - `openExternalLink`:与 DSH 行为一致，走侧栏浏览器或 `window.open`。
     - `getTriggerProps`:用 `useContextMenu()` 包装成 `{kind:'file', value:{sessionId: owner, path: abs}}` 和 `{kind:'url', value:{sessionId: owner, url}}`,就能直接复用 DSH 的整套右键菜单。
   - **工作台(`main` 槽，没有会话)。**从 `MainMonitor` 的 props 里取 `useContextMenu`,往 `ChatDetailBody` 和 `GroupRoomView` 透传。文件左键打开在哪，有三个选项:
     - A **main 槽内预览(推荐)。**新增 owner-only 的 Remote `workbenchReadFile(chatId, path)`:只允许读该会话 cwd 下的文件，限 256 KiB 且只读文本，用官方 `MarkdownText` / `CodeBlock` 在工作台右栏里显示。体验接近 DSH,工作量中等。
     - B **在 Finder 中显示。**直接调 `openWorkspacePath({action:'reveal'})`,成本最低，但看不到内容。
     - C **右侧栏。**做不到：工作台没有在屏会话。如果硬切到某个会话，文件就会挂在一个不相关的会话下，不建议。
     - **工作台的右键菜单。**用声明合并新增一个 `acp-resume-file` 目标，再 `scope.inject(['contextMenus'])` 注册自己的菜单项:「预览 / 在 Finder 中显示 / 默认应用打开 / 复制路径」,后两项调 `openWorkspacePath`。http 链接仍然可以用 DSH 的 `url` 目标:只有「在侧边栏打开」那一项需要 sessionId,在工作台里传入无效值时它什么也不做，所以更稳妥的做法是同样自己注册一组。
3. **安全边界。**
   - **左键只做只读的事**(预览或在 Finder 中显示)。「默认应用打开」只放在右键里，因为 bot 输出不可信，左键直接打开可能运行 `.command` / `.app` 这类文件。DSH 也是这样设计的。
   - **http 不建议加确认弹窗。**DSH 主对话不弹;桌面端最终交给系统浏览器，或者交给沙箱化的侧栏浏览器;非 http 的跳转都会被 `will-navigate` 拦下。可以把真实 URL 放进 `title`,防止链接文字和实际地址不一致带来的误导。
   - **`workbenchReadFile` 必须 owner-only**,并且先解析软链接，再校验文件确实在 cwd 之下。
4. **测试。**
   - jsdom:验证有 Provider 时出现 `<button>` 文件链接，点击后回调收到的是按 cwd 解析的绝对路径;`file://` 改写后能命中文件分支。
   - 真机：右侧栏详情能打开预览并弹出 DSH 的右键菜单;工作台预览和自定义菜单都可用。

## 未实测 / 局限
- 桌面端的点击和右键行为全部来自读码(`lib/main.js`)。按要求没有碰用户的桌面端。
- 「在 Finder 中显示」和「默认应用打开」没有实际点：会在你的机器上打开应用。
- `vscode://` 和 `dsh-resource://` 链接没有在浏览器里点，避免触发系统的外部协议处理;桌面端会被 `will-navigate` 拦下(读码)。
