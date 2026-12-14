# D119 · 后端有名有姓 + 变体带能力差异，灵基 CLI 准入（2.1.0）

> 用户 2026-12-14：「所有的 ACP 应该都有自己的名字，在 bot 选择的时候。而灵基 CLI，我们还要支持它的各种模式……我们要对齐它的私有协议，在 bot 选择的时候可以选。」
> 起因：新建 Bot 的后端下拉里，灵基显示成灰掉的「Custom ACP」。
> 原则不变（D111-ACP-CLI-ADMISSION）：**插件不对任何后端做专有代码，只看协议与握手声明**。变体是「提前告诉用户该选哪档、带什么参数」；**能力永远以握手为准**。

---

## 〇、实测事实（lead 2026-12-14 22:55，`lingee-cli 0.2.6`，只发 `initialize`，用户真实 `LINGEE_HOME` 只读）

| 握手字段 | `--runtime local` | `--runtime edge` | 对我们的后果 |
|---|---|---|---|
| `promptCapabilities.image` | `true` | **`false`** | edge 不能收图 |
| `mcpCapabilities.http` | `true` | **`false`** | **群组共享域（工作事项/黑板/记忆）全靠回环 HTTP MCP → edge 下整个不可用** |
| `sessionCapabilities.systemPrompt` | 有 | **没有** | **对我们无影响**——已核 `src/` 全无 `systemPrompt` 字样：群规则从 1.9.4 起只走 `resource` 块（`buildGroupTrustedSummary`），从不用 systemPrompt 注入 |
| `promptCapabilities.embeddedContext` | `true` | `true` | `resource` 块可用 → 群规则**可改走 resource 注入** |
| `loadSession` | `true` | `true` | 续聊两档都行（但会话按 runtime 隔离，跨档 `load` 不到） |
| `sessionCapabilities` | close/delete/list/resume/systemPrompt | close/delete/list/resume | `session/delete` 两档都有 ✓ |
| `agentInfo` | `{ name:'lingee-cli', title:'Lingee CLI', version:'0.2.6' }` | 同 | **握手里就带了显示名**——可作 `label` 的回落 |
| `authMethods` | `lingee-login`「Run `lingee-cli login`…」 | 同 | 未登录也能握手 ✓ |

`acp --help` 另：`--model <level>`（`fast` 或 `work/<level>/<model>`）是**启动参数**；「只有同 runtime 的会话会被列出/打开」；local 才有 `--subagents`；它是「thin client 到共享本地服务，stdin 关了服务还在」——与我们「空闲释放进程」天然契合。

**结论**：edge 的真实损失只有两条——**不能收图**、**没有群组共享域**（HTTP MCP 不可用）。后者意味着选 edge 的灵基 Bot 是**一个进不了协作的 Bot**。这必须在建 Bot 之前就让用户知道，而不是进群后静默失效。systemPrompt 缺失不构成损失（见上）。这必须在建 Bot 之前就让用户知道，而不是进群后静默失效。

## 一、我们现在的缺口（已核代码）

| 缺口 | 位置 | 现状 |
|---|---|---|
| 后端没有显示名 | `src/index.ts` backend schema（约 205–245）；解析点 `src/client/ProfileSettings.tsx:404` `backendLabel` | 有 `description` 无 `label`；「Custom ACP」字样不在 locales 里，是 `backendLabel` 的回落文案——改它 + 下拉 |
| 没有「变体」概念 | 同上 | 模式/档位只能写死在全局 `args` |
| **不读 `promptCapabilities.image`** | `src/connection.ts` `AcpAgentCapabilities` | 只有 `plan`/`compaction`/`embeddedContext`；图片门禁靠后端类型硬判 |
| **不读 `mcpCapabilities`** | 同上 | MCP 可用性靠「有没有真收到 MCP `initialize`」（`isInitialized`）——**这个已经是对的**，edge 下会自动判共享域不可用；但用户要进了群才知道 |
| 握手的 `agentInfo.title` 没用 | `connection.ts` | 丢了现成的显示名来源 |

## 二、方案

### A · 每个后端有名字（通用）
- schema：`backends.<id>` 加可选 `label: string`。
- **显示名解析顺序**：配置的 `label` → 握手 `agentInfo.title` → 后端 id → 「Custom ACP」。内置 `kiro-cli`/`agy`/`codex` 给正式显示名（Kiro CLI / Antigravity / Codex）。
- 用到的地方：新建 Bot 后端下拉、Bot 设置、后端状态卡、「跟随默认 (…)」括注、`acp_chat_start` 的 backend 说明、兼容表、README。**先 `grep -n 'Custom ACP'` 逐处看**。
- 用户现有配置（无 `label`）→ 握手后自动显示「Lingee CLI」，**零配置就有名字**。

### B · 变体（通用）
```ts
variants?: Array<{
  id: string; label: string;
  args?: string[];                 // 追加到该 Bot 的启动参数
  expects?: { image?: boolean; mcpHttp?: boolean; systemPrompt?: boolean }  // 预期能力,仅用于「建 Bot 前」的说明
}>
```
- `expects` 是**声明性的提示**，不参与运行时判定；运行时能力**只认握手**。握手与 `expects` 不符时以后端为准并记一条 warn。
- 无 `variants` 的后端：行为与 2.0.0 **完全一致**。

### C · 握手能力补读（通用，这才是运行时的真相）
- `AcpAgentCapabilities` 加 `image?: boolean`（`promptCapabilities.image`）、`mcpHttp?: boolean`（`mcpCapabilities.http`）、`systemPrompt?: boolean`（`sessionCapabilities.systemPrompt` 存在性）；保留现有字段。
- **图片门禁改读握手**：`image === false` → 粘贴/拖拽/选取禁用，说明「此后端不支持图片」（现有按类型的硬判保留作回落）。
- **MCP 不可用前置到面板投影**：握手后若 `mcpHttp === false`，`chatInfo` 带 `sharedDomain: 'unsupported'` + 原因；建 Bot/进组时右栏顶部一行「此后端不支持群组共享域（工作事项/黑板/记忆）」——不是进群后才发现。
- 群规则注入：**无需改动**——群规则只走 `resource` 块（`buildGroupTrustedSummary`，1.9.4 协议两层注入），两档 `embeddedContext: true` 都成立。systemPrompt 能力仅记录，不参与门禁。
- **`backends` 不是 volatile**（已核：volatile 的只有 `idleTimeoutMs`/`probeTimeoutMs`/`defaultBackend`/`allowUnverifiedBackends`/`allowChatJobWait`/`roles`…）→ 改它会重建插件作用域、释放池。**这是变体/档位必须存 Bot 档案而不是全局 `backends` 的硬理由**（E 节）。

### D · 灵基变体配置（数据，不是代码）
用户 profile 的 `backends.lingee-cli` 加：
```yaml
label: 灵基 CLI
variants:
  - { id: local, label: 本地（完整能力）, args: [--runtime, local], expects: { image: true, mcpHttp: true, systemPrompt: true } }
  - { id: edge, label: 云端（无图片、无共享域）, args: [--runtime, edge], expects: { image: false, mcpHttp: false, systemPrompt: false } }
```
- 这段**写进 README 的灵基示例 + `skills/acp-resume-docs`**，用户照抄；插件代码里**没有** `lingee` 字样。
- `--model` 档位：作为 Bot 级「启动参数」自由填写（不枚举——`lingee-cli model list` 依赖租户，我们取不到就不假装能取）；README 给 `fast` / `work/<level>/<model>` 的格式说明。

### E · Bot 级选项
- `BotProfile` 加可选 `variantId?: string`、`extraArgs?: string[]`；建 Bot / Bot 设置时选，**落进 Bot 档案**，拼进该 Bot 会话的 `args`（后端 `args` 之后）。
- 旧 Bot 无字段 → 当作后端第一个变体（无 variants 则无变化）。
- 改变体/档位：若该 Bot 已有远端会话 → 弹确认「需要重开会话，之前的对话不带入新会话」（灵基按 runtime 隔离），走 1.9.10 的 `resetChatSession`；选「稍后」则保存设置但提示「下次换新会话时生效」。

### F · 灵基准入验收（D111-LINGEE-CLI-REQUIREMENTS §5，两档各跑）
| # | 项 | local | edge |
|---|---|---|---|
| 1 | 握手/capabilities 如实；未登录也能握手 | | |
| 2 | 续聊：杀进程→`load` 记得暗号；`load` 不存在被拒 | | |
| 3 | 共享域：带 `mcpServers` → 插件收到 MCP `initialize` → Bot 调 `list_tasks`/`write_own_board`；MCP 报错原文透传 | 应通过 | **预期不可用**，验「前置告知」而非静默 |
| 4 | 后台任务不提前结算，完成继续推 update | | |
| 5 | 图片 | 能描述 | 界面禁用并说明 |
| 6 | 模型清单 / 如实报不支持 | | |
| 7 | `session/delete`：删后 `load` 被拒 | | |

用户说灵基已修「`mcpServers`/`session/delete`」「吞掉 MCP 报错原文」「重复注册同 sessionID 需原子替换」——#3 里**专门验**：同一会话两次 `session/new` 带 `mcpServers`、MCP 故意报错看原文是否到模型。
过了哪组，兼容表把灵基从 `unverified` 升到对应层级。

## 三、兼容性与风险
- 新 schema 字段**全可选** → 旧配置零破坏。`label`/`variants` 是**用户一次性写在 `backends` 里的静态声明**，运行期不变；**运行期可变的**（选了哪档、档位）存 Bot 档案——因为 `backends` 非 volatile，运行期写它会释放池。
- 运行时能力以握手为准：即便 `expects` 写错，门禁也不会错（只会 warn）。
- 风险：`agentInfo.title` 各后端不一定有 → 回落链要全。

## 四、分阶段（每步独立收口）
1. **握手补读 + 门禁**（C）：`AcpAgentCapabilities` 加三字段、图片门禁、`sharedDomain` 投影 + 右栏前置告知。验收：mock 后端报 `image:false` → 粘贴禁用；报 `mcpHttp:false` → 建组时看到告知。
2. **名字 + 变体 schema + Bot 级选项**（A/B/E）：下拉有名、变体可选、改变体确认重开。
3. **灵基七组真机**（F，两档）+ 兼容表升级 + README/skills 写灵基示例。
4. 文档/CHANGELOG → 发版 2.1.0。

## 五、验收
五门 + 平台门禁 + 全量；真机 kiro + agy + lingee（两档）；截图：下拉显示「灵基 CLI」、变体选择、edge 下粘贴禁用的说明、edge Bot 进组时右栏的共享域告知、**local 下群规则生效**；D116 交接 20 条与 D117 不回归。
