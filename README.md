# dsh-acp-resume（Bot 群组）

[English](README.en.md)

https://github.com/user-attachments/assets/ffd7376f-8876-4bb4-8b6e-ce3f5756d2fe

> 🎬 **80 秒宣传片**（上方内嵌播放；离线版 [docs/user-guide/promo.mp4](docs/user-guide/promo.mp4)）——1.0 主对话旁 ACP · Leader 分派 · Dispatcher / 2.0 Bot 群组 · 拍板交接 / 灵基三档模式 · 三环境同群验证）
> 📖 **使用说明**：[docs/user-guide/index.html](docs/user-guide/index.html)（单文件离线可开 · 20 个场景 · 6 段演示视频）

**DeepSeek Harness（DSH）的 Bot 群组正式版**——在左侧栏直接创建绑定各自工作区与长期记忆的持久 Bot，拉进同一个群房间用 `@` 协作、看共享域（工作事项 / 分层黑板 / 长期记忆）、在右栏「待你拍板」一键批准交接，并随时切入单个 Bot 的专注直聊。

底层由跨进程可续聊的 ACP 持久会话池支撑（进程空闲释放或退出后经 `session/load` / Codex `thread/resume` 自动接续原会话）。**2.0.0 起仅以「Bot 群组」作为主线维护**；原有的主对话派工工具、ACP Dispatcher 模式与工作区角色工作流作为底座与存量兼容保留，不再作为主线扩展。

> **版本要求**：升级或安装 **2.0.0 需要 DSH ≥ 0.3.0**（Node.js 24+）。仍停留在 DSH `0.2.x` 的用户请留在 `1.9.10`。

## 它解决什么

- **建 Bot · 每个角色有自己的仓库与长期记忆**：在左侧栏 **Bot 群组**（快捷键 macOS `⌘⌥A` / Windows `Ctrl+Alt+A`）新建 Bot，指定名称、头像、简介、后端（`kiro-cli` / `agy` / `Codex` / 自定义 ACP CLI）、模型与思考强度及固定工作区目录（用于加载对应仓库的 `AGENTS.md` 与技能）。每个 Bot 独享一份分层长期记忆（上限 8 KB，支持用户只读规则 + Bot 增量沉淀偏好/踩坑/结论）。一个 Bot 仅归属一个群组，支持跨组 Fork 复制独立分身，允许不同场景下使用同名 Bot。
- **拉群 `@` 协作 · 单流看结论，运行看过程**：多 Bot 在同一条群对话流里协作。直接发消息默认追问最近回复你的 Bot（无历史时由默认接话 Bot 承接）；输入 `@`（支持半角 `@` 与全角 `＠`，忽略代码块）可指定单个或多个成员并行回复，或向正在运行中的成员中途插话；支持粘贴、拖拽或选取图片（PNG/JPEG/WebP/GIF，上限 5 MB）。运行中卡片展示多行实时过程窗，完成后收拢为 ≤5 行结论卡（点卡头或「展开全文」查看完整过程与回复）。
- **右侧共享域 · 工作事项、分层黑板与长期记忆**：群房间右侧常驻只读共享域，全部由 Bot 通过组内回环 MCP 协作维护，你只看进展与拍板：
  - **待你拍板与交接审批策略**：所有待确认的 Bot 间交接、Bot 提问与受阻工作事项集中于此，左列组行以单优先级角标提醒（红异常/疑似卡住 > 琥珀待拍板计数 > 蓝运行中 > 绿未读完成）。点「允许」把任务与最新黑板近况交接给对方（原负责人自动交出写权限，30 分钟未处理自动过期，你直接 `@` 对方或原 Bot 自己做完则自动收起不重做）。**群组设置 → 交接审批**支持两种群级默认模式：**「默认需审批（白名单）」**（未配置对子需手动允许，按需添加自动放行对子）与**「默认全放行（黑名单例外）」**（未配置结构化交接全部自动放行，只需按需添加需人工把关的例外，支持「任意成员 → 某 Bot」按角色拦截如锁住发布关口）；连续跳数默认**不限跳数**（新建群与升级自旧版的存量群在两种模式下均默认不限，亦可按需取消勾选并自设 `1–20` 跳）；已放行对子支持同有向边最多连续 **3 轮往返/多节点返工**（第 4 轮重复触发死循环熔断），不做易误报的硬编码关键词拦截，仅在显式关口例外、死循环熔断或手动设定的有限跳数上限时问你并在卡片明示「为什么问你」，点「允许」或发普通消息即重置计数（命令与文件操作安全由各后端执行层权限审批兜底）；每次自动放行均在流内留痕，目标正忙自动排入待发队列；正在运行、排队接棒、多跳暂停于人工闸门以及刚结束 5 分钟内的多 Bot 长程接力会在右栏**「进行中的接力」**按经过节点完整展示（超 5 跳自动折叠中间节点，点任意节点直达对应回复），常规免批记录不再堆满「需要你知道」（审批规则统一在群组设置管理）；异常/中止/自动交接失败/忽略类提示按具体原因细化显示并支持一键「知道了」/「全部知道了」同步消除右栏与左列红点（重启持久，新错自动重亮，疑似卡住永不误消）；右栏「成员黑板」与专注直聊「长期记忆」默认折叠（点流内「黑板有更新 ↗」自动展开定位），首屏优先呈现面向人的区块；群顶栏成员条保持固定入组顺序不跳位且点击直进专注直聊，未主动点开的已完成 Bot 由右下角悬浮锚点跨群统一维护（与「运行中」并列，自动排除已交接给下一跳的中间接力步骤仅留终点交付防堆砌，点运行中或已完成项均直接进入该 Bot 直聊，已完成项同步标为已查看，群内手动展开回复或点单行 `✓`/「全部已读」同步清除）。
  - **群组工作事项**：看板按「受阻 / 进行中 / 待办 / 已完成」分组，支持一键展开详情、跳转原帖与人工清除逃生口。
  - **分层黑板**：每个成员一块独立黑板（近况 / 已完成 / 坑），增量写入自动降级旧近况，支持 Markdown 与文件链接预览。
- **专注直聊 · 带着群上下文深挖单个 Bot**：点左列头像或顶栏成员名，原地切入该 Bot 的专注直聊视图——过程默认展开、正文按需折叠，右侧共享域顶部同步展示它的只读长期记忆，且支持实时切换单会话模型/思考强度。你在专注直聊里发的追问与结论会同步回群流，不丢上下文。
- **已有 ACP 会话原地升级为 Bot（2.3.0 / 2.3.1）**：在右侧栏 **ACP 会话**列表或会话详情右上角 `⋯` 菜单点击 **「升级为 Bot…」**，可将存量 1.x ACP 会话（含主会话派工与伴随直聊）原地升级为 Bot 工作台中的持久 Bot——原远端会话、工作区与历史记录零重建直接延续；升级后可在工作台直聊，也可直接加入 Bot 群组（带主会话关联的 Bot 入群前会在隐私确认弹窗中明确提示其关联的主会话，入群后保留主会话只读上下文桥并与群组协作并行工作）。
- **异常与上下文一目了然**：未登录/额度不足/后端故障句（如失效模型键）直接标红并给出就地行动指引或一键 **「换新会话」**；上下文用量骤降 ≥15% 自动出现轻提示 **「上下文已压缩」**，底栏进度环悬停可见当前/上限/上次压缩时间，Bot 设置可随时核对远端会话 ID 与更换时间。

## 安装

需要 **DSH `>=0.3.0`**、Node.js 24 或更高版本，以及至少一个可用后端（[支持的 CLI 版本](docs/backend-compatibility.md)）。`kiro-cli` 不是必装依赖；也可以只用 `agy`、Codex 或自定义 ACP CLI。

- **命令行（npm）**：将 `<name>` 换为实际 profile 名称，安装后重启 DSH：
  ```sh
  dsh plugin --profile <name> add dsh-acp-resume
  ```
  升级或绕过 `minimumReleaseAge` 时可在包名后钉住版本：`dsh-acp-resume@<版本>`。
- **桌面 Discover 市场**：在 **插件 → 实验性插件** 中开启 **自定义插件索引**，打开 **发现 → 添加索引源** 填入 `https://tureen.github.io/dsh-acp-resume/index.json`，从 `dsh-acp-resume` 卡片安装并重启。[完整安装说明](docs/detail.zh.md#安装)

> ⚠️ **不要从 GitHub 地址安装。** 仓库不含 `lib/` 构建产物，也没有 `prepare` 脚本，直接从 `github:` 安装会因缺少 `lib/index.js` 加载失败。离线环境请先 `npm pack dsh-acp-resume` 再从本地 `.tgz` 安装。

**文档分工**：本 `README.md` 面向安装使用者、Bot 群组日常协作与后端接入者；插件另随包分发 `acp-resume-docs` skill（见 `skills/acp-resume-docs/`），供 DSH 内置模型按需检索配置与排障参考。

## 3 分钟上手 Bot 群组

安装并重启 DSH 后，无需新建普通对话：

1. **打开工作台**：点左侧栏 **Bot 群组**（或按 `⌘⌥A` / `Ctrl+Alt+A`）。
2. **创建 2 个 Bot**：点左列顶部 **`+` → 新建 Bot**，分别建一个「架构师」和一个「评审员」，各自选好后端、模型/思考强度和工作区目录。
3. **拉进一个群**：点 **`+` → 新建组**，勾选这两个 Bot，选定默认接话 Bot 与群工作区。
4. **开始协作**：
   - 直接发消息（自动投给默认接话或最近回复你的 Bot），或输入 `@架构师` / `@评审员` 同时唤醒多位成员；运行中继续发消息会自动中途插话。
   - 当一个 Bot 在回复中提议 `@评审员` 接手或把任务标为受阻时，去右栏 **待你拍板** 点 **允许**，把最新任务与黑板近况交接给对方。
   - 想看某个 Bot 的完整思考、工具命令与 Diff，直接点顶栏或左列里的它的名字进入 **专注直聊**；点完左上「← 回到群」即回群流。
   - 点回复或黑板中的文件路径链接可直接预览文本（支持家目录内只读预览，自动拦截 `.ssh`/`.env` 等敏感路径），右键可在访达中显示或复制路径。

### 隐私与本地落盘说明

群组上下文（成员列表、共享工作事项、分层黑板与长期记忆）经宿主进程内只读/受限回环 MCP（仅 `127.0.0.1`、256-bit 随机 Bearer 令牌、退组/释放/重连即吊销）提供给组内 ACP 成员；归属 DSH 主会话的会话永远无法入组，组令牌也绝不可读主会话。使用前请知晓以下本地文件边界：

1. **首次入组历史可见**：将已有对话历史的未入组 Bot 加入群组时，同组其他成员可按需读取它入组前的对话记录（入组确认弹窗也会明确告知）；跨组 Fork 会创建全新会话，不带原组历史。
2. **`agy` 本地转录与缓存权限**：`agy` 会将本次会话的一次性回环 MCP 配置明文存入 `~/.gemini/antigravity-cli/conversations/<id>.db`（权限 `0600`，令牌在释放/重连/退组/退进程后即失效），并把房间数据与 Bot 长期记忆写入 `~/.gemini/antigravity-cli/brain/<id>/` 下的本地转录文件（**权限 `0644`，同机其他账号可能读到**）；同时会将最近一次连接的组名、成员名与工作区路径缓存到 `~/.gemini/antigravity-cli/mcp/dsh_group_context/instructions.md`（权限 `0644`，不含令牌或房间正文）。
3. **删除 Bot 范围**：删除 Bot 会级联清理其本地会话、组内成员关系与本地长期记忆文件，但**保留各 ACP 后端上的远端会话**（如需清理远端会话，请在后端支持 `session/delete` 时通过详情 `⋯` 菜单执行「删除（含远端会话）」）。
4. **Codex 成员能力**：`codex` 成员现已通过 `-c mcp_servers.*` + `env_vars` 完整挂载群组共享域 MCP（16 个工具，支持结构化自动免批交接）与伴随主会话只读桥（256-bit 令牌仅走子进程环境变量、不落盘到命令行或 `~/.codex/sessions/*.jsonl`），并完整支持图片发送、本地文件附件与运行中带图/带附件原生 `turn/steer` 实时插话（能力与 `agy` 对齐；显式设 `steerMode: unsupported` 或变体声明关闭能力时按声明降级或拦截）。
5. **插件设置入口**：所有插件配置统一在 **左侧栏 → 插件 → 已安装插件 → `dsh-acp-resume`**（也可从工作台顶栏 **插件设置 ↗** 一步直达）；标「热改」的字段即改即生效、无需重启。

## 选择后端

<a id="后端支持等级"></a>

| 后端 | 支持能力 |
| --- | --- |
| **kiro-cli**（默认） | 自带配置使用 `kiro-cli acp` 和 v3 引擎，支持跨进程 `session/load`、中途插话（`_session/steer`）、远端删除（`>=3.8.0`）；设 `modelSelect: session` 可按会话选模型与 `effort`（`low`、`medium`、`high`、`xhigh`、`max`）。 |
| **Antigravity**（`agy`） | 自动通过 `agy acp` 接入，支持跨进程 `session/load`、中途插话（`>=1.5.0` 代次接力）和按会话选模型与思考强度 `thought_level`（`low`、`medium`、`high`、`xhigh`，实际档位随模型而异）。 |
| **Codex** | 通过私有 `codex app-server` 协议支持跨进程 `thread/resume`、群组/伴随回环 MCP（含结构化免批交接）、图片与本地文件附件、原生实时插话（`turn/steer`，含带图/带附件插话）、逐项审批与只读额度读取；支持零配置自动接入或命名后端覆盖。 |
| **灵基 CLI**（`lingee-cli`） | 经 D121 七组真机准入（`>=0.2.6`；三档完整能力需 `>=0.2.7`），出厂预置显示名 **灵基 CLI** 与三档运行模式：**本地模式**（默认，完整支持续聊、群共享域 MCP、图片、模型/思考强度与 `session/delete`）、**端云模式**（`--runtime edge`，支持群共享域 MCP 与图片）与 **云端模式**（`--runtime cloud`，工具在云端沙箱运行，无本地工作区/本地技能与群共享域 MCP，建 Bot 时即告知）。 |
| **自定义 ACP CLI** | 任意实现标准 stdio ACP 协议的外部 CLI（如 `opencode`、`gemini-cli` 或解释器包装脚本）；默认 `agentEngine: 'none'`（不追加 Kiro 专用参数），续聊/插话能力取决于目标 CLI。已知实现了 `_session/steer` 时可写 `steerMode: ext`；不写则运行中发纯文字先写帖再插话，不支持或 5 秒没回就由这条帖子转待发。 |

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

> **提示（自动发现的 Codex）**：若 `codex` 未在 `backends` 中显式配置默认 `model`，且 Codex 自身未上报默认模型，Bot 群组新建 Bot 时会标注「待选模型」，直接选中 Codex 后在下方模型下拉选定模型即可创建；若想免去每次选模型，可在 `backends` 中补一段最小配置固定默认模型：
> ```yaml
> backends:
>   codex:
>     protocol: codex
>     command: codex
>     model: gpt-5.4 # 替换为你的 Codex 账号可用模型
> ```

新会话按以下优先级路由：
1. 工具调用显式传入 `backend`（最高优先）；
2. 配置了 `defaultBackend`（不可用时直接报错，不自动改派）；
3. 使用顶层 `default`（开启 `discoverBackends` 且确认找不到顶层 `kiro-cli` 时，依次回退至就绪的 Codex、`agy`，并在回执中写明）。

- 对**显式配置**的后端（含自定义命令与包装脚本），即使版本未知或低于下限也仅告警并按配置尝试连接。
- 对**自动发现**且低于兼容下限的 CLI，可在插件设置中开启 `allowUnverifiedBackends: true` 后手动选用或设为 `defaultBackend`（仍不进入自动回退）。
- 已有 `chatId` 的续聊始终按原绑定后端恢复，不受检测状态影响；设 `discoverBackends: false` 可关闭全部自动发现。

### 接入灵基 CLI（本地模式 / 端云模式 / 云端模式）

配置 `lingee-cli`（支持直连可执行文件或 `node .../lingee-cli.js acp` 包装）后**无需手写 `label`、`variants` 或 `agentEngine`**（仅 Kiro 默认追加 `--agent-engine v3`，灵基及其他非 Kiro 后端默认 `'none'`），插件出厂预置自动展示为 **灵基 CLI** 并提供三档运行模式（端云与云端完整能力需 `lingee-cli >= 0.2.7`，`0.2.6` 选择时界面自动提示升级）：

```yaml
- id: subagent-acp-resume
  name: dsh-acp-resume
  config:
    command: kiro-cli
    args: [acp]
    permission: allow
    backends:
      lingee-cli:
        protocol: acp
        command: /abs/path/to/lingee-cli   # 或 node，配合 args: [/abs/path/to/lingee-cli.js, acp]
        args: [acp]
        permission: ask                    # allow | reject | ask（无需配 agentEngine，非 Kiro 默认 none）
        env:
          LINGEE_HOME: /Users/<you>/.local/share/lingee-cli/biz
```

- **本地模式**（默认，`args: []`）：完整能力——支持跨进程 `session/load` 续聊、群共享域 MCP（任务/黑板/记忆）、粘贴图片、模型/思考强度切换与 `session/delete`。
- **端云模式**（`--runtime edge`，完整能力需 `>=0.2.7`）：会话历史存云端、工具在本机执行；`0.2.7-rc.3+` 已支持群共享域 stdio MCP 与图片，自动走 `dsh://group/<id>/rules` 规则兜底。
- **云端模式**（`--runtime cloud`，需 `>=0.2.7`）：全云端沙箱执行——跨进程 `session/load` 与 `session/delete`、图片直传云端可用；工具不在本机运行，无本地工作区/本地技能，协议拒 `mcpServers`（无群共享域），建 Bot 时提前告知。
- **升级后重启后台服务**：升级 `lingee-cli` 后每个 `LINGEE_HOME` 的服务都要重启——在终端执行带变量的 `LINGEE_HOME=<path> lingee-cli service restart`（默认环境直接运行 `lingee-cli service restart`），或在 DSH 后端下拉直接点「重启服务」。
- **模型档位与独立思考强度**：支持按 `--model`（如 `fast`/`expert`/`ultra`/`GLM-5.4`）与 `--effort`（`low`/`medium`/`high`/`default`）启动，或在 Bot 设置里读取握手 `configOptions`（`model` 与 `thought_level`）实时切换；切换运行模式（本地 / 端云 / 云端）时会提示保存并重开会话。
- **配多个环境（不同 `LINGEE_HOME`）**：在 `backends` 下配置多份块即可（无需重复手写 `variants`）。当后端 ID 与预置名不同时，选择器会自动拼出括号区分（如 `lingee-cli` 显示为 **灵基 CLI**，`lingee-prod` 显示为 **灵基 CLI (lingee-prod)**；写 `label` 则以自定义名称为准，且自动发现不会重复添加已显式配置的同款 CLI）：

```yaml
    backends:
      lingee-cli:
        protocol: acp
        command: /abs/path/to/lingee-cli
        args: [acp]
        permission: ask
        env:
          LINGEE_HOME: /Users/<you>/.local/share/lingee-cli/biz
      lingee-prod:
        protocol: acp
        command: /abs/path/to/lingee-cli
        args: [acp]
        permission: ask
        env:
          LINGEE_HOME: /Users/<you>/.local/share/lingee-cli/prod
```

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
        permission: ask                   # 非 Kiro 后端默认 agentEngine: none，无需手写
        permission: ask                 # allow | reject | ask（命名后端默认 reject）
        modelSelect: session            # 若 CLI 不认 --model/--effort 旗标而支持会话级切换，设为 session
        env:
          MY_AGENT_API_KEY: "..."       # 仅注入该子进程（在清洗后的父环境之上叠加）
        description: "自定义代码审查代理"
```

接入核对清单：
1. **`agentEngine` 按后端自动默认**：仅 Kiro 默认追加 `--agent-engine v3`，灵基 CLI、`agy`、Codex 及所有命名自定义 ACP 后端默认 `'none'`（不追加 `--agent-engine`），无需手写；仅在确需覆盖时显式指定。
2. **协议最低要求**：通过 stdio JSON-RPC 实现 ACP v1 的 `initialize`、`session/new`、`session/prompt`；支持跨进程续聊需在握手能力声明 `loadSession` 并实现 `session/load`。可选支持 `session/set_model` / `session/set_config_option`（单会话模型与强度切换）、`session/delete`（面板一并删远端）、`session_info_update`（会话标题）以及思考/工具/计划/用量/压缩 `session/update`。
3. **版本探测**：插件通过 `<command> --version` 读取首行版本；对解释器包装命令（如 `node /path/cli.js acp`）自动探测 `[interpreter, script, '--version']`，不会误读裸 `node` 版本。
4. **环境与权限隔离**：子进程默认在脱敏后的父环境中启动，需传递的 API Key 显式写入该后端的 `env`；桌面从 macOS Dock 启动常缺 `~/.local/bin` 等 PATH，建议 `command` 填绝对路径。

## 兼容与附带能力（1.x 派工 / Dispatcher / 工作流）

> 2.0 起以下能力作为 Bot 群组的底层运行支撑与存量兼容保留，不再作为主线功能扩张。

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
| `agentEngine` | 按后端自动（Kiro `'v3'`，非 Kiro `'none'`） | 否 | `'v1' \| 'v2' \| 'v3' \| 'none'`。仅 Kiro 默认 `'v3'`；顶层指向灵基 / `agy` / Codex 或任意非 Kiro 命名后端默认 `'none'`。 |
| `steerMode` | 未设（按命令名和版本判断） | 否 | 顶层后端中途插话方式：`'ext'`（`_session/steer`）、`'prompt-handoff'`（并发 `session/prompt` 接力）或 `'unsupported'`。写了就以它为准，不再按命令名、版本或运行中学到的结果判断。 |
| `model` | 未设 | 否 | 顶层后端固定模型 ID；省略时使用后端默认。 |
| `modelSelect` | `'flag'` | 否 | `'flag'` 追加 `--model`/`--effort` 旗标；`'session'` 在建会话/重连后调用会话级设置（kiro v3、agy 选模型必填 `'session'`）。 |
| `effort` | 未设 | 否 | 思考强度。`modelSelect: 'session'` 时 kiro 允许 `low`/`medium`/`high`/`xhigh`/`max`，agy 允许前四档。 |
| `permission` | `'reject'`（bundle: `'allow'`） | 否 | 权限请求答复策略：`'allow'` 自动允许、`'reject'` 拒绝、`'ask'` 交给宿主用户确认（无确认服务时安全拒绝）。 |
| `env` | `{}` | 否 | 叠加到清洗后父环境的子进程环境变量字典。 |
| `disposeEofGraceMs` | `6000` | 否 | 释放子进程时等待 EOF 落盘与优雅退出的毫秒数（≤ 2147483647）。 |
| `disposeGraceMs` | `3000` | 否 | 终止信号升级宽限毫秒数（不限制正常推理耗时）。 |
| `idleTimeoutMs` | `1800000` | **是** | 轮结算后空闲多久释放进程（默认 30 分钟，记录保留；群组内有同组成员在途时自动顺延），下次启动计时生效。 |
| `stuckTurnMs` | `480000` | **是** | 运行中无任何流式更新超过该毫秒数时标为「疑似卡住」（默认 8 分钟；`0` 表示关闭，永不自动杀进程），立即生效。 |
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
| `agentEngine` | 按后端自动（Kiro `'v3'`，其余 `'none'`） | `'v1' \| 'v2' \| 'v3' \| 'none'`；非 Kiro 命名后端默认 `'none'`，无需手写。 |
| `protocol` | `'acp'` | `'acp'`（标准 ACP）或 `'codex'`（Codex `app-server` 私有协议）。 |
| `steerMode` | 未设（按命令名和版本判断） | 中途插话方式：`'ext'` / `'prompt-handoff'` / `'unsupported'`，写了就以它为准（也优先于运行中学到的结果，Codex 同样适用）。未写时：`kiro-cli`、命令名为 `kiro` 或 `node kiro-cli.js` 包装、灵基与 Codex（`turn/steer`）→ `ext`；`agy` 按版本；其余后端「未知」。运行中的目标一律先写帖、再插话（最多等 5 秒）：后端回 `-32601` 或超时，帖子标「未送达，已转待发」并在本轮结束后原帖发出，该会话之后直接排队。 |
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
