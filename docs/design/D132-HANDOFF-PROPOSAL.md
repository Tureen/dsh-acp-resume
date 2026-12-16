# D132 · 结构化交接提议与审批策略底层设计

> **状态**：待拍板（仅设计，未改代码）。**现状**：`room-mentions.ts:339-383` 正则硬刮正文 `@Peer` 周边 60 字作 `intent`；`bot-group-store.ts:1096` 只泛称 `with a concise one-line goal`；右栏 `SharedDomainPanel.tsx:2081-2105` 仅显 `A → B` + 该 60 字碎句，常出「请 @构建师 接手」空壳卡。

## 1. 自省（六问）
1. **本质与比例**：**50% 入口缺失**（正文顺嘴 `@` 当交接单）+ **30% 规则未教且无当轮拒收**（反观 D108 黑板报错即纠偏）+ **20% 右栏呈现无层次**（单行碎句逼人翻长文）。
2. **结构化 vs 自然语言**：MCP 工具可当轮 `isError` 拒收缺项/自指/重名，kiro/agy 实测对带清晰报错的工具遵从度高；但字段过碎易诱发车轱辘话，且无 MCP 后端（灵基云端）调不了工具。第三条路（正文 `@Peer：交什么 | 产出` 固定句式）标点解析脆弱且结算后无法当轮补救。
3. **用户拍板 2 秒想看的三件事（280px 右栏）**：`A → B` 之下依次为：① **交办事项**（≤60 字，主阶色，可直连 `taskId`）；② **交接依据/进展**（≤80 字，二阶色，判 A 是真干完还是甩锅）；③ **期望产出**（可选 ≤80 字，二阶色，简单核对可省免凑字）。
4. **切入路径与合格产出**：工具契约 + 事件纯加法字段 → 不可信围栏透传目标 Bot → 群规则改写 → 右栏层次化与旧/回落兼容。合格产出 = 不翻原文 2 秒敢点允许/忽略，受信任层零注入风险，无 MCP 与旧记录零破坏。
5. **审批策略模型（放宽 D116 红线的边界）**：
   - **风险回归与四道护栏**：1.9.4 失控链源于无界传递 + 正文误触。免批放开后须写死：① 仅结构化工具提议可命中免批（正文 `@` 回落**永需人批**）；② 每条用户帖 `maxAutoHops = 2` 且同链去重（已跑过的 `chatId` 禁二次自动唤醒，杜绝 A→B→A 死循环）；③ 目标报错/受阻即熔断退回人批；④ 全走事件溯源落盘（`approvalMode: 'auto-policy'`）。
   - **粒度**：按 **群内有序对 `fromBotId → toBotId`**（可选 `allowedKinds` 过滤如只放行 `review`/`verify`）；拒绝全局开关（太粗）与按群一刀切（构建→发布比架构→验证风险高）。存群配置而非全局 Bot 档案（同 Bot 跨组职责不同）。
   - **免批边界与「人在看」**：支持 `mode: 'require-approval' | 'auto-when-viewing' | 'auto'`，默认白名单选 `auto-when-viewing`（用户在当前群可见才自动放行，切走则挂 `pending` 进右栏等拍板，防后台静默烧额度）。
   - **审计与一键关停**：流内显「← 由 A 自动交接（策略）」轻迹；右栏「需要你知道」聚合 `A → B 自动交接 N 次` 并附 **「关闭免批」一键开关**。
   - **安全默认（底线）**：新 Bot / 新群 / 未配置对**永远默认 `require-approval`**；策略**仅宿主 owner RPC 可改，Bot 任何 MCP 工具禁止读写**（防注入自我提权）。
6. **底层先做什么（2.1.3 落地 vs 2.2/2.3 预留）**：
   - **2.1.3 只做结构化 + 预留策略 schema，不放开自动唤醒**（全部提议仍需人批）：工具参数含 `target / summary / context / deliverable? / kind? / taskId?`（`kind` 为 2.2 按类配策略埋键）。
   - **预留数据模型**（D6 纯加法）：`GroupRecord.handoffPolicies?: GroupHandoffPolicy[]`（`{ id, fromBotId, toBotId, mode, allowedKinds?, maxAutoHops?, enabled }`）；`GroupHandoffEvent` 加 `origin: 'tool' | 'mention-fallback'`、`approvalMode?: 'human' | 'auto-policy'`、`policyId?`、`hopCount?`。
   - **统一执行点（不绕过 `claim_handoff` 闭环）**：2.2 在落盘 `pending` 后调纯函数 `evaluateHandoffPolicy()`，命中时走**同一条 `approveGroupHandoff(groupId, handoffId, { by: 'policy', policyId })`**（复用单飞闸门、忙检、任务移交与 `handoffChain` 环检）；若目标正忙则留 `pending`，仍由下轮 `claim_handoff`/`decline_handoff` 闭环。

## 2. 方案对比
| 维度 | **方案 A：仅 MCP 工具 `propose_handoff`** | **方案 B：正文固定句式校验** | **方案 C（推荐）：MCP 工具为主 + 正文 `@` 降级回落** |
|---|---|---|---|
| **换来 / 付出** | 根治正文误弹、当轮硬校验 / 无 MCP 后端（灵基云端）失能、忘调丢单 | 零新工具、云端可用 / 标点脆弱、结算后无法补救 | 兼得工具当轮校验 + 无 MCP 不失能 / 需维护降级回落与轻标签 |
| **Bot 遵从度与对称性** | 中 / 与 `claim`/`decline` 三工具完全对称 | 低 / 发起走正则、接手走工具，割裂 | 高 / 主路径三工具对称，漏调挂「正文识别·未补说明」倒逼改进 |
| **受信任层（B1）与旧数据** | Bot 字段全归不可信进 nonce 围栏；旧事件回落 `intent` | 同左 | 同左；结构化提议覆盖同轮正文正则，零双卡 |
| **审批策略配置化撑不撑得住** | **撑得住**：有结构化 `kind`/`summary` 与明确工具意图，免批无误触 | **撑不住**：正则易误判，绝不敢接自动唤醒 | **撑得住**：仅 `origin === 'tool'` 可命中免批，`mention-fallback` 永远锁死需人批，安全与兼容兼得 |

## 3. 推荐与待用户拍板点
- **推荐**：**方案 C**（2.1.3 落地 `propose_handoff` + 右栏三行展示 + 预留 `handoffPolicies` / `origin` / `approvalMode` / `hopCount` 字段；2.2/2.3 接策略 UI 与执行器）。
- **待拍板 5 点**：
  1. **主方案**：选 **C（工具为主 + 正文 `@` 降级回落且回落永不免批，推荐）** 还是彻底选 **A**？
  2. **必填精简度**：**2 项必填**（`交办事项` + `交接依据`，`期望产出`/`类型` 可选防凑字），还是 3 项全必填？
  3. **同轮去重**：同轮既调 `propose_handoff(B)` 又正文 `@B` 时，结构化提议覆盖正文正则（零双卡）。
  4. **策略默认值**：确认新 Bot / 新群 / 未配置对**永远默认需人批**，且 Bot 不可通过 MCP 修改策略？
  5. **策略粒度与在场边界**：确认按 **群内有序对 `fromBotId → toBotId`（可选 `allowedKinds`）**，且白名单默认 **「人在当前群看时才免批（`auto-when-viewing`）」** 还是允许后台静默免批（`auto`）？

## 4. 用户拍板结果（2026-12-16，全部按建议拍板）
1. **主方案**：**方案 C**（`propose_handoff` MCP 工具为主 + 正文 `@` 降级回落且回落永不免批）。
2. **必填 2 项**：`summary`（交办事项）+ `context`（交接依据）；`deliverable?`、`taskId?` 可选。
3. **同轮去重**：按 `(sourceReplySeq, targetChatId)`，结构化提议覆盖正文正则，右栏零双卡。
4. **安全默认**：新 Bot / 新群 / 未配置对**永远默认需人批**；`approvalMode` 仅用户可改，Bot 调任何工具均不可碰。
5. **策略粒度与在场边界**：群内有序对 `fromBotId → toBotId`，默认 `auto-when-viewing`（2.1.3 预留 `GroupRecord.handoffPolicies` 与 `approveGroupHandoff` 策略锚点，2.2/2.3 接策略 UI 与执行器）。
