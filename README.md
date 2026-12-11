# dsh-acp-resume

[English](README.en.md)

让 DeepSeek Harness（DSH）与外部 ACP Agent 保持可续聊的持久会话：进程退出或空闲释放后按远端会话号自动重连，并提供 **ACP Dispatcher** 调度模式、工作区多团队/工作流编排、主对话派工卡、右侧栏会话查看器与全宽监控台。

## 为什么需要这个插件

- **Resume · 让同一个子代理记得上轮工作**：DSH 官方 ACP 后端采用一次性委派，追问上轮审核的第二条发现也得重新交代背景。本插件独立注册为 `acp-resume`（可与官方 `acp` 并用），维护持久会话池并保存远端会话号；进程退出或空闲释放后，下次发送经 `session/load`（Codex 经 `thread/resume`）自动恢复原会话。
- **ACP Dispatcher · 一窗调度多个子代理**：所有模式都可使用 ACP 工具；插件另附可选的 **ACP Dispatcher** 纯派工模式——默认主 Agent 无 bash 与文件写工具，专注拆任务、并行派给多个 ACP 子代理执行并收回结果（如让 Kiro 改代码、同时让 Codex 核对边界条件）。
- **多团队与工作流 · 复用固定协作流程**：在工作区 `.agents/acp-team.yml`（及 `.agents/acp-teams/<name>.yml`）定义角色蓝图与流程模板。角色默认可用，支持按任务临时指定工作目录；开启 `workflow` 后，一次 `acp_workflow` 即可按模板并行派工并合并结果。
- **全程可见 · 从派工卡到全宽监控台**：主对话直接展示单行派工卡一键跳转；右侧栏可按时间线查看思考过程、工具调用、文件 diff、终端输出、计划与上下文用量；左侧栏「ACP」图标打开全宽工作台，可独立直聊，也可跨主会话分组查看派工。

## 安装

需要 DSH `>=0.2.2-rc.5`、Node.js 24 或更高版本，以及至少一个可用后端（[支持的 CLI 版本](docs/backend-compatibility.md)）。`kiro-cli` 不是必装依赖；也可以只用 Codex、Antigravity（`agy`）或自定义 ACP CLI。

- **命令行（npm）**：将 `<name>` 换为实际 profile 名称，安装后重启 DSH：
  ```sh
  dsh plugin --profile <name> add dsh-acp-resume
  ```
  升级或绕过 `minimumReleaseAge` 时可在包名后钉住版本：`dsh-acp-resume@<版本>`。
- **桌面 Discover 市场**：在 **插件 → 实验性插件** 中开启 **自定义插件索引**，打开 **发现 → 添加索引源** 填入 `https://tureen.github.io/dsh-acp-resume/index.json`，从 `dsh-acp-resume` 卡片安装并重启。[完整安装说明](docs/detail.zh.md#安装)

> ⚠️ **不要从 GitHub 地址安装。** 仓库不含 `lib/` 构建产物，也没有 `prepare` 脚本，直接从 `github:` 安装会因缺少 `lib/index.js` 加载失败。离线环境请先 `npm pack dsh-acp-resume` 再从本地 `.tgz` 安装。

**文档分工**：本 `README.md` 面向安装使用者与新后端接入者；插件另随包分发 `acp-resume-docs` skill（见 `skills/acp-resume-docs/`），面向 DSH 内的模型按需检索报错排障、场景配方与完整 profile 模板（标准模式自动可查，Dispatcher 开启 `readOnlyFs: true` 后可加载）。

## 快速上手

在带有工作目录的 DSH 会话里，依次发两条消息（等第一轮结束后再发第二条）：

1. “请用 ACP 子代理阅读当前项目的 README，指出新用户最容易卡住的一步。”
2. “请让刚才那个子代理针对这一步写一段更清楚的说明。”

第一条消息通过 `acp_chat_start` 建会话并派发任务，第二条复用同一 `chatId` 续聊。主对话里会出现单行派工卡，点击卡片上的 **查看 ↗** 即可在右侧栏直接打开该子代理详情。

### 在界面里跟进与管理任务

- **主对话派工卡**：模型派给角色、会话或工作流时，主对话显示单行静态卡片（动词 · 对象名 · 任务首行）与 **查看 ↗** 按钮，直达右侧栏详情或会话列表；会话记录被删除后按钮自动置灰。
- **右侧栏「ACP 会话」列表**：
  - **正在进行置顶**：无论属于团队角色还是独立会话，所有运行中及 24 小时内报错待处理的会话与在途工作流一律置顶，不被历史记录挤出首屏。
  - **团队派工与多团队切换**：展示当前主会话花名册中的活跃角色与空闲角色；配置多个团队文件时，区块标题右侧提供团队切换器（重启后自动回到上次使用的团队）。
  - **后端状态与 Codex 额度**：常驻单行折叠，展开可看各后端版本、就绪状态、实际报告的模型/思考强度（与配置不符时并列标出）及 Codex 剩余额度窗口；点同一行的 **重新检测后端** 可不重启刷新状态。
  - **已释放与近期工作流**：已释放的自由会话与已释放团队角色（保留角色标签）统一折叠在底部 **已释放 (N)**；已结束工作流折叠为 **近期工作流 (N)**。列表区状态点静态展示，避免多任务动画占 CPU。
  - **Dispatcher 回落提示**：若升级后原 ACP Dispatcher 会话在启动窗口期被宿主回落为标准模式，侧栏顶部会提示并提供一键切回按钮。
- **右侧栏会话详情页**：
  - **打开即看实时流**：点进运行中会话直接展示实时输出，无需再点展开；切走页签、隐藏侧栏或离开视口自动断流。
  - **编辑器级时间线**：在途思考默认收成单行动态摘要，点开进入有界滚窗跟底流逝；连续 ≥2 步思考/工具自动收成二级过程组（在途显示当前动作，结束后按类别聚合）；工具卡展开为独立滚动的 `IN / OUT` 双格（失败时报错置顶）与官方 diff / 终端 / 图片查看器；顶部任务书指令块点「查看指令」一次展开全文（超长走有界滚窗，无二次折叠）；计划默认收成单行进度摘要，底部附上下文窗口用量条。
  - **轮结束与长轮预算**：轮结束后焦点轮原地定格，过程自动折为正文上方一行「✦ 已调用工具」/「已思考」（中间阶段回复与最终答复保持外显，手动展开过的工具不强行收起）；历史轮收拢在顶部「更早的 N 条记录」。超长单轮超出内存（2M 字符）或落盘（128 KiB）预算时，优先保留全部工具头与输入、省略最旧调用的输出，并在轮次开头明确给出计数说明。
  - **顶栏操作与单会话设置**：运行中可在顶栏两步确认 **停止本轮**（保留记录，下次发送自动重连）；顶栏下方提供 **仅此会话设置**，可为 Kiro / agy 会话（含已释放会话，记为本次进程重连覆盖）单独切换模型与思考强度；`⋯` 菜单支持释放进程、删除本地记录，以及在后端支持 `session/delete`（如 `kiro-cli >=3.8.0`）时执行 **删除(含远端会话)**。
  - **失败分类标注**：额度耗尽或后端上游轮前不可用时，详情与卡片以橙色标注并提示可安全重发或切换后端。
  - **伴随直聊按需读取主会话（D99）**：在主会话右侧栏通过 `+` 引导页或列表顶栏发起的直聊（伴随直聊）默认不通知主模型，同时自动挂载只读的 `dsh_main_session` MCP 工具（`read_main_session` / `search_main_session`，上限 12 KiB、仅含清洗后的用户/助手正文与压缩摘要，不含系统提示/思考/工具输出）。支持 `kiro-cli` 与 `agy`；`codex`（本版暂未挂载）及不支持会话级 `mcpServers` 的后端自动回退并给出轻提示。**落盘提示**：ACP 读取到的主会话摘录会进入各后端自身的本地会话记录（如 kiro 的 `messages.jsonl`、agy 的 `.db`）；`agy` 还会把摘录明文写进 `~/.gemini/antigravity-cli/brain/<id>/` 下的转录文件，**权限为 `0644`，同一台机器上的其他账号可能读到**。此外 `agy` 会将本次会话的一次性回环 MCP 配置明文存入 `~/.gemini/antigravity-cli/conversations/<id>.db`（仅此文件为 `0600`；会话释放、重连、进程退出或宿主重启后令牌即失效）。左侧栏全宽工作台开启的无主纯直聊与主模型派工会话均不挂载此工具。
- **左侧栏「ACP」全宽工作台（D96 / D98 / D100）**：
  - 入口位于左侧栏「新会话」旁的 **ACP** 按钮（或面板列表「ACP」，快捷键 macOS `⌘⌥A` / Windows `Ctrl+Alt+A`），无需先建 DSH 主会话或打开右侧栏。
  - 左列顶部 **新建** 菜单支持 **新建 Bot**、**新建组** 与 **快速直聊**（支持原生目录选择器选工作区并记住偏好，空段自动隐藏）：
    - **持久 Bot**：每个 Bot 拥有唯一名称、简介、默认后端与创建后固定的工作区目录（用于加载对应仓库的 `AGENTS.md` 与技能）以及宿主托管长期记忆（上限 8 KB，支持在 Bot 设置中手改或点击回复上的「记入长期记忆」经原文预览弹窗确认后分区写入，超限时优先淘汰旧摘录、不挤掉用户手写规则）。每个 Bot 在左列只占一行，点进右栏可通过顶栏切换历史会话或新建会话。
    - **组与单流 Group Room**：将无主直聊或 Bot 关联进一个组，**建组时明确指定主 Bot**（可在组设置切换）。组内所有成员平等（无特殊职责/权限/转发），未 `@` 具体成员的帖子默认路由给主 Bot 承接（主 Bot 不可用/正忙/已删/已移出时在输入框旁直接报错并保留草稿；进程空闲释放但可重连视为可用）；输入 `@` 可拉起成员补全（忽略围栏代码块和行内代码中的 `@`），`@` 空闲成员并行开新一轮，`@` 运行中成员直接走中途插话（不支持插话的后端如 Codex 会提示正忙不硬塞）。运行中各成员以单行实时摘要独立展示，已结算回复默认折叠过程，房间内同时至多展开 1 份过程面板，失败回复就地显示分类标签与「重新发送」。
    - **协议原生群上下文与安全落盘提示**：群成员身份与成员列表经协议层提供（ACP 经回环只读 MCP 的 `instructions` 与 `list_group_peers` 描述双通道下发，Codex 经 `developerInstructions` / `thread/inject_items`），房间新帖增量与 Bot 长期记忆走带随机围栏的独立 `resource` 块（不拼接进用户正文）；组内 ACP 成员可按需调用 `list_group_peers` / `read_room_posts` / `read_peer_turns` / `search_group` 互读，归属 DSH 主会话的会话永远无法入组且组令牌绝不可读主会话。**隐私与落盘说明**：
      1. **入组前历史可见**：将一个会话加入组后，同组其他成员可按需读取该会话**入组前与用户的全部私聊历史**（建组与加成员时界面也会同步提示）；
      2. **本地落盘与权限**：`agy` 会将组回环 MCP 配置（含一次性组令牌）**明文**存入 `~/.gemini/antigravity-cli/conversations/<id>.db`（权限 `0600`，仅当前用户可读；释放/重连/退组/退进程即吊销），并把**房间数据与 Bot 长期记忆（含用户手写规则）**写入 `~/.gemini/antigravity-cli/brain/<id>/` 下的本地转录文件（**权限 `0644`，同机其他账号可能读到**）；同时 `agy` 会把最近一次连接的**组名、成员名与工作区路径**缓存到全局文件 `~/.gemini/antigravity-cli/mcp/dsh_group_context/instructions.md`（与 `list_group_peers.json`，**权限 `0644`，按服务名存放，由最后连接的组覆盖、删组不自动清除，不含令牌或房间正文**）；
      3. **删除 Bot 范围**：删除 Bot 会级联清理其本地会话、组内成员关系与本地长期记忆文件，但**保留各 ACP 后端上的远端会话**（如需删远端请在会话详情 `⋯` 菜单中执行）。
      4. `codex` 成员因 `approvalPolicy: never` 下 MCP 工具免批探针未全通，本版暂不挂载组互读工具、界面标注「仅接收房间上下文」。
  - 独立直聊与 Bot 可在右栏发送、插话和管理；已有归属的会话仍只读，按所属主会话分组，可点 **↗** 回原对话操作。已释放记录收在底部折叠组；离开工作台立即断开实时查看，不取消正在执行的轮次。
- **插件设置入口**：所有插件配置统一在 **左侧栏 → 插件 → 已安装插件 → `dsh-acp-resume`**（拆为「ACP 会话配置」与「Dispatcher 预设与提示词」两段默认收起），可从右侧栏「后端状态」底行 **前往插件设置 ↗** 或监控台顶栏 **插件设置 ↗** 一步直达。支持热改的字段即改即生效、无需重启；首次写回会提示 DSH 配置编辑器将重建该行 `config`（可能去掉行内注释）。

## 选择后端

<a id="后端支持等级"></a>

| 后端 | 支持能力 |
| --- | --- |
| **kiro-cli**（默认） | 自带配置使用 `kiro-cli acp` 和 v3 引擎，支持跨进程 `session/load`、中途插话（`_session/steer`）、远端删除（`>=3.8.0`）；设 `modelSelect: session` 可按会话选模型与 `effort`（`low`、`medium`、`high`、`xhigh`、`max`）。 |
| **Antigravity**（`agy`） | 自动通过 `agy acp` 接入，支持跨进程 `session/load`、中途插话（`>=1.5.0` 代次接力）和按会话选模型与思考强度 `thought_level`（`low`、`medium`、`high`、`xhigh`，实际档位随模型而异）。 |
| **Codex** | 通过私有 `codex app-server` 协议支持跨进程 `thread/resume`、原生插话、逐项审批与只读额度读取；支持零配置自动接入或命名后端覆盖。 |
| **自定义 ACP CLI** | 任意实现标准 stdio ACP 协议的外部 CLI（如 `opencode`、`gemini-cli` 或解释器包装脚本）；须设 `agentEngine: 'none'`，续聊/插话能力取决于目标 CLI。 |

插件默认开启 `discoverBackends: true`：启动时沿 DSH 可见 `PATH` 与显式配置检测 CLI，对照[内置后端兼容表](docs/backend-compatibility.md)校验版本（**只设下限、不设上限**，升级新版 CLI 不会被标成未验证；唯一上界是已停更的 Kiro V2 2.x 窗口 `<2.38.0`）。检测不创建会话、不发提示词。升级 CLI、登录或更改默认模型后，在右侧栏「后端状态」行点 **重新检测后端** 即可生效，无需重启。

### 只用一个后端

未显式指定 `backend` 且未固定 `defaultBackend` 时，只要 DSH 找得到配置的 Kiro 就按原配置使用（版本告警、握手或登录失败都不会悄悄换后端）。**仅当 DSH 确认找不到配置的 Kiro 可执行文件时**，才自动依次选用已就绪的 Codex 或 Antigravity（`agy`），无需手写 YAML。

自动接入的 `agy` 使用 `agy acp` 与其自身默认模型，默认拒绝权限请求；Codex 自动接入使用 `read-only` 沙箱与 `never` 审批策略。如需固定路径、模型、强度或改用 `permission: ask`，在 `~/.dsh/profiles/<name>/cordis.patch.yml` 顶层覆盖 `subagent-acp-resume`（覆盖会替换整块 `config`，须保留顶层 `command` 与 `args`）：

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    permission: allow
    backends:
      agy:
        command: agy
        args: [acp]
        agentEngine: none
        permission: ask
        modelSelect: session
        model: gemini-4-neon
        effort: high
```

修改静态 profile 字段后请重启 DSH（也可直接在插件详情页用 `backendDefaults` 热覆盖各后端缺省模型与强度）。要为 kiro v3 或 agy 固定模型/强度，须同时设 `modelSelect: session`；若仅需临时切换单条会话，可在详情页顶栏下方的「仅此会话设置」里直接选。

### 让模型在多个后端中选择

顶层 `command` / `args` 定义名为 `default` 的后端，`backends` 下可声明多个命名后端（如 `codex`、`agy` 或自定义名称），`defaultBackend` 固定新会话默认路由：

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    permission: allow
    defaultBackend: default # 只用 Codex 时改为 codex
    backends:
      codex:
        protocol: codex
        command: codex
        model: gpt-6.2-astra
        effort: high
        sandbox: read-only
        approvalPolicy: on-request
        permission: ask
```

新会话按以下优先级路由：
1. 工具调用显式传入 `backend`（最高优先）；
2. 配置了 `defaultBackend`（不可用时直接报错，不自动改派）；
3. 使用顶层 `default`（开启 `discoverBackends` 且确认找不到顶层 `kiro-cli` 时，依次回退至就绪的 Codex、`agy`，并在回执中写明）。

- 对**显式配置**的后端（含自定义命令与包装脚本），即使版本未知或低于下限也仅告警并按配置尝试连接。
- 对**自动发现**且低于兼容下限的 CLI，可在插件设置中开启 `allowUnverifiedBackends: true` 后手动选用或设为 `defaultBackend`（仍不进入自动回退）。
- 已有 `chatId` 的续聊始终按原绑定后端恢复，不受检测状态影响；设 `discoverBackends: false` 可关闭全部自动发现。

### 接入自定义 ACP 后端

要把其他标准 ACP CLI（或公司内部自研 agent）接进 DSH，只需在 `backends` 下新增一项（或替换顶层 `command` / `args`）：

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    permission: allow
    backends:
      my-agent:
        command: /abs/path/to/my-acp-cli # 支持绝对路径；也可用解释器包装，如 command: node, args: [/abs/path/cli.js, acp]
        args: [acp]
        agentEngine: none               # 必填：避免插件追加 Kiro 专属的 --agent-engine v3
        permission: ask                 # allow | reject | ask（命名后端默认 reject）
        modelSelect: session            # 若 CLI 不认 --model/--effort 旗标而支持会话级切换，设为 session
        env:
          MY_AGENT_API_KEY: "..."       # 仅注入该子进程（在清洗后的父环境之上叠加）
        description: "自定义代码审查代理"
```

接入核对清单：
1. **必设 `agentEngine: 'none'`**：否则插件会追加 `--agent-engine v3`，不认识该参数的 CLI 会直接启动失败。
2. **协议最低要求**：通过 stdio JSON-RPC 实现 ACP v1 的 `initialize`、`session/new`、`session/prompt`；支持跨进程续聊需在握手能力声明 `loadSession` 并实现 `session/load`。可选支持 `session/set_model` / `session/set_config_option`（单会话模型与强度切换）、`session/delete`（面板一并删远端）、`session_info_update`（会话标题）以及思考/工具/计划/用量/压缩 `session/update`。
3. **版本探测**：插件通过 `<command> --version` 读取首行版本；对解释器包装命令（如 `node /path/cli.js acp`）自动探测 `[interpreter, script, '--version']`，不会误读裸 `node` 版本。
4. **环境与权限隔离**：子进程默认在脱敏后的父环境中启动，需传递的 API Key 显式写入该后端的 `env`；桌面从 macOS Dock 启动常缺 `~/.local/bin` 等 PATH，建议 `command` 填绝对路径。

## 进阶使用

### ACP Dispatcher 模式

在**新会话的模式菜单**选择 **ACP Dispatcher** 即可启用。默认配置下，主 Agent 拥有 ACP 派工工具、轻量 `web`、交付物展示、任务清单、向用户提问和上下文压缩，不直接挂载 bash 或文件读写工具，所有代码与命令执行交由子代理完成。

六项工具开关与自定义调度规则均可在 **插件详情页 → Dispatcher 预设与提示词** 热改（新绑定的 Agent 生效，不影响当前运行的 ACP 池）；如需手写 profile，在 `~/.dsh/profiles/<name>/cordis.patch.yml` 顶层配置独立条目 `acp-dispatcher-settings`（改后重启 DSH）：

```yaml
- id: acp-dispatcher-settings
  name: dsh-acp-resume/dispatcher-preset
  config:
    dispatcherTools:
      readOnlyFs: true # 开启只读文件检索与 skill 加载
      todo: false
    dispatcherPrompt:
      extraRules: |
        Assign one owner per deliverable.
        Ask for the evidence before closing the task.
      overrideRules: false # 设为 true 时用非空 extraRules 替换内置调度流程，保留身份与工具指引
```

| `dispatcherTools` 字段 | 默认值 | 控制的能力 |
| --- | --- | --- |
| `readOnlyFs` | `false` | 只读文件读取/搜索，并发现和加载 skill（保持写文件、编辑、补丁关闭）。 |
| `web` | `true` | 轻量联网查证（含 fetch）。 |
| `present` | `true` | 展示交付物。 |
| `todo` | `true` | 维护任务清单。 |
| `askUser` | `true` | 用工具向用户澄清问题（关闭后仍可在对话中文字提问）。 |
| `compaction` | `true` | 启用上下文压缩、手动压缩命令与工具结果裁剪。 |

> 旧版本迁移提示：若曾在 profile 里覆盖过早期的 `preset-acp-dispatcher` 行，升级后请删除旧覆盖并改用上述 `acp-dispatcher-settings` 行；`dispatcherTools.skill` 已由 `readOnlyFs` 替代。若需完全自写 persona 或加挂其他工具插件，可对 `acp-dispatcher-settings` 设 `disabled: true` 后自行 `- insert:` `config.id: acp-dispatcher` 的 preset。

### 团队派工、多团队与模板工作流

按角色派工默认开启（`roles: true`），模板工作流默认关闭（`workflow: false`，开启前须保持 `roles: true`）。

- **默认团队与多团队**：
  - 在工作区根目录（向上最多查找 3 层）放置 `.agents/acp-team.yml` 作为默认团队；
  - 需要多套团队时，在 `.agents/acp-teams/<团队名>.yml` 下新增配置，在右侧栏「团队派工」标题旁切换当前团队（模型不能自行切队，只能按当前激活团队派工）。同名角色可跨队共存，单个坏文件不会拖垮其他团队。
- **花名册按主会话隔离**：同一工作区的两个 DSH 主会话共享团队蓝图与模板，但各自维护独立花名册（`ownerSessionId` + `team` + `role` → `chatId`），互不串线。
- **按任务动态传目录（`cwd`）**：`acp_chat_send` 按 `role` 首次建会话、或调用 `acp_workflow` 时均可传入绝对路径 `cwd` 覆盖蓝图目录（适合每任务独立 worktree）；角色已绑定到其他目录时传入不同 `cwd` 会明确报错，先用 `acp_chat_close` 释放该角色即可切到新目录。

将下面示例保存为 `.agents/acp-team.yml`（[更多模板示例](docs/acp-team.example.yml)）：

```yaml
roles:
  - { name: reviewerA, cwd: ., summary: "Correctness reviewer", seeding: "Review for correctness." }
  - { name: reviewerB, cwd: ., summary: "Maintainability reviewer", seeding: "Review for maintainability." }
templates:
  - name: dual_review
    params: [target]
    steps:
      - { id: review, parallel: [reviewerA, reviewerB], prompt: "Review {target}." }
      - { id: collect, merge: { mode: return_to_model } }
```

开启 `workflow: true` 后，在主对话说“用 `dual_review` 审核 `src/pool.ts`”，模型会调用 `acp_workflow({ template: "dual_review", params: { target: "src/pool.ts" } })` 自动完成角色初始化（带队友分工与 `seeding`）、并行执行与结果回收。

## 配置

插件包含两个独立配置行：主行 `subagent-acp-resume`（名称 `dsh-acp-resume`）与 Dispatcher 行 `acp-dispatcher-settings`（名称 `dsh-acp-resume/dispatcher-preset`）。表中标「热改」的字段可在 **插件 → 已安装插件 → `dsh-acp-resume`** 实时修改生效、不重建会话池；其余字段须在 profile 的 `cordis.patch.yml` 中修改并重启 DSH。

### 主插件 `subagent-acp-resume` 全字段

下表对照 `src/index.ts` schema（bundle 层额外为默认行填入 `command: kiro-cli`、`args: [acp]`、`permission: allow`；整块覆盖 `config` 时省略的字段按 schema 默认值生效）：

| 字段 | 默认值 | 热改 | 说明 |
| --- | --- | --- | --- |
| `providerName` | `'acp-resume'` | 否 | 一次性子代理 provider 注册名，宿主内须唯一（切勿与官方 `acp` 重名）。 |
| `command` | 必填（bundle: `kiro-cli`） | 否 | 顶层 `default` 后端可执行文件；桌面 PATH 不全时填绝对路径。 |
| `args` | `[]`（bundle: `[acp]`） | 否 | 传给 `command` 的启动参数；手写的旗标优先于自动追加项。 |
| `agentEngine` | `'v3'` | 否 | `'v1' \| 'v2' \| 'v3' \| 'none'`。非 Kiro 后端须设 `'none'` 以免追加 `--agent-engine`。 |
| `model` | 未设 | 否 | 顶层后端固定模型 ID；省略时使用后端默认。 |
| `modelSelect` | `'flag'` | 否 | `'flag'` 追加 `--model`/`--effort` 旗标；`'session'` 在建会话/重连后调用会话级设置（kiro v3、agy 选模型必填 `'session'`）。 |
| `effort` | 未设 | 否 | 思考强度。`modelSelect: 'session'` 时 kiro 允许 `low`/`medium`/`high`/`xhigh`/`max`，agy 允许前四档。 |
| `permission` | `'reject'`（bundle: `'allow'`） | 否 | 权限请求答复策略：`'allow'` 自动允许、`'reject'` 拒绝、`'ask'` 交给宿主用户确认（无确认服务时安全拒绝）。 |
| `env` | `{}` | 否 | 叠加到清洗后父环境的子进程环境变量字典。 |
| `disposeEofGraceMs` | `6000` | 否 | 释放子进程时等待 EOF 落盘与优雅退出的毫秒数（≤ 2147483647）。 |
| `disposeGraceMs` | `3000` | 否 | 终止信号升级宽限毫秒数（不限制正常推理耗时）。 |
| `idleTimeoutMs` | `1800000` | **是** | 轮结算后空闲多久释放进程（默认 30 分钟，记录保留；群组内有同组成员在途时自动顺延），下次启动计时生效。 |
| `probeTimeoutMs` | 未设 | **是** | 覆盖全部后端的检测超时毫秒数（整数 1–2147483647；默认 Codex 15000、其他 ACP 5000）。 |
| `registryPath` | `''` | 否 | 注册表路径；默认 `$DSH_HOME/storages/acp-resume/registry.json`，自定义须绝对路径。 |
| `backends` | 未设 | 否 | 命名后端字典（键名 1–32 位 ASCII 字母/数字/`_`/`-`，不可为 `default`），字段见下表。 |
| `defaultBackend` | 未设 | **是** | 固定新会话的默认后端 ID；不影响已有会话续聊。 |
| `discoverBackends` | `true` | 否 | 是否自动探测内置 CLI 并零配置接入就绪的 Codex / agy。 |
| `allowUnverifiedBackends` | `false` | **是** | 是否允许显式选用或固定自动发现的版本范围外 CLI（不加入自动回退）。 |
| `toolPrefix` | `'acp_chat_'` | 否 | 六个会话工具前缀；`acp_backend_status` / `acp_team_list` 派生时去掉末尾 `chat_`。 |
| `enableChatTools` | `true` | 否 | 是否注册持久会话工具、池与侧栏业务数据；关闭后仍保留一次性 provider。 |
| `allowChatJobWait` | `false` | **是** | 是否放行对运行中 `acp-chat` 任务的 `job_output wait:true`（`wait_agent` 始终放行）。 |
| `roles` | `true` | **是** | 开启工作区角色派工、按主会话隔离的花名册与 `acp_team_list`。 |
| `workflow` | `false` | **是** | 开启模板工作流工具 `acp_workflow`（须同时 `roles: true`，否则加载报错）。 |
| `backendDefaults` | `{}` | **是** | 按后端 ID 覆盖缺省 `{ model?, effort? }`，优先于静态配置；新建与下次重连生效，清除即回落。 |

### 命名后端 `backends.<id>` 字段

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `command` | 必填 | 后端可执行文件或解释器路径。 |
| `args` | `[]` | 启动参数数组。 |
| `agentEngine` | `'v3'` | `'v1' \| 'v2' \| 'v3' \| 'none'`；非 Kiro 务必设为 `'none'`。 |
| `protocol` | `'acp'` | `'acp'`（标准 ACP）或 `'codex'`（Codex `app-server` 私有协议）。 |
| `model` / `effort` / `modelSelect` | 未设 / 未设 / `'flag'` | 同顶层定义；Codex 另支持 `effort` 档位 `low`–`ultra`（`ultra` 仅部分模型）。 |
| `permission` | `'reject'` | `'allow' \| 'reject' \| 'ask'`。 |
| `env` | `{}` | 该后端专属环境变量。 |
| `sandbox` | `'read-only'` | 仅 Codex：`'read-only' \| 'workspace-write' \| 'danger-full-access'`。 |
| `approvalPolicy` | `'never'` | 仅 Codex：`'never' \| 'untrusted' \| 'on-request' \| 'on-failure'`。`never`（含自动发现的 Codex）下 Codex 会直接拒绝 MCP 应用授权（如 Computer Use）；需要弹窗确认请设为 `on-request` 并配 `permission: ask`。 |
| `description` | 未设 | 展示给模型与用户的中性后端说明。 |

Dispatcher 行 `acp-dispatcher-settings` 的 `dispatcherTools` 与 `dispatcherPrompt` 字段见上方 [ACP Dispatcher 模式](#acp-dispatcher-模式)。

## 参考

### 模型工具

| 工具 | 用途 |
| --- | --- |
| `acp_backend_status` | 只读查询内置/自定义后端版本、就绪状态与新会话默认项，不启动进程。 |
| `acp_backend_usage` | 显式配置了 `protocol: codex` 后端时注册；只读查询套餐、用量与重置时间（`refresh: true` 强刷）。 |
| `acp_chat_start` | 建立持久会话并返回 `chatId`；可指定 `backend`、`cwd`、`label`。 |
| `acp_chat_send` | 发送下一轮（支持按 `chatId` 或 `role`，首次按 `role` 可传 `cwd`），按需自动重连；忙时拒绝并指向 `steer`。 |
| `acp_chat_list` | 列出当前 DSH 会话创建的活跃与已释放会话（含 `steer` 能力与工作区角色/模板）。 |
| `acp_chat_steer` | 向在途轮补充指令（kiro 走 `_session/steer`，agy `>=1.5.0` 走代次接力，Codex 走原生 `turn/steer`）。 |
| `acp_chat_stop` | 立即停止正在执行的一轮并释放进程，记录保留、下次发送自动重连；无在途轮时返回 `stopped: false`。 |
| `acp_chat_close` | 释放进程以便后续重连，或传 `purge: true` 删除本地记录（绝不删远端会话，删远端仅通过面板菜单）。 |
| `acp_team_list` | 只读查看当前激活团队各角色分工、实际后端与本会话状态（多团队时标出当前队与其他队；`roles: false` 时不注册）。 |
| `acp_workflow` | 开启 `workflow: true` 后，按模板名、参数与可选整次 `cwd` 执行多角色工作流。 |

- **后台任务与等待**：宿主加载 `dsh-jobs-local` 与 `dsh-tool-jobs` 时，发送与工作流注册为后台任务并立即返回 `jobId`（多团队非默认队标注 `[团队] 角色: 首行`）；完成后由宿主通知模型用 `job_output` 取结果。默认拦截运行中 `acp-chat` 的 `job_output wait:true`（`allowChatJobWait: true` 可放行），`wait_agent` 始终可用。
- **会话恢复与本地存储**：空闲 30 分钟（可配置，同组有成员在途时顺延）后自动释放进程。远端明确丢失、后端不支持 `session/load`，或同一池内连续 3 轮出错后再发时，自动新开会话并提示补充上下文；原因不明的加载失败保留原绑定并报错。注册表默认位于 `$DSH_HOME/storages/acp-resume/registry.json`，同目录下 `turns/<chatId>.jsonl` 明文保留最近 200 轮（单行上限 128 KiB，超预算先省略早期工具输出再丢块），`workflows/<ownerSessionId>.jsonl` 记录工作流摘要。
- **开发与贡献**：运行 `pnpm install`、`pnpm build`、`pnpm test`、`pnpm check:compatibility`。缺少官方 DSH 源码 checkout 时，依赖官方 `spawn.ts` 的真实子进程用例会自动跳过。[架构设计](DESIGN.md) · [决策记录](DECISIONS.md) · [更新日志](CHANGELOG.md) · [验收进度](IMPLEMENTATION-PLAN.md) · [MIT 许可证](LICENSE)
