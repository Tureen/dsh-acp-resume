# D174 · 2.2 交接审批策略（Handoff Approval Policy）设计

> **状态**：仅设计，未改代码（基准 `main` @ `cd30da3`）。核心本质：**把 D116「每次人工点允许」演进为「人类预授权白名单 + 在场可见 + 有界无环 + 高危必问」的可控自动交接**，既去掉 7 人群高频拍板瓶颈，又守住不失控、不静默烧额度的底线。

## 1. 自省（六问）
1. **「可信」的定义**：单一维度都不够——**有序对 `fromBotId → toBotId` 作授权主体**（研发→测试可信，研发→发布不可信）；**`hopCount < maxAutoHops`（默认 2）+ `handoffChain` 无环作硬边界**（防 A→B→A 乒乓与长链失控）；**内容高危词 `riskFlag` 作负向熔断**（命中凭据/外泄/`rm -rf`/`git push --force` 等即使在白名单也退回人工，但不靠内容放行）；**2.2 不做 `allowedKinds`**（Bot 自填 `kind` 属不可信输入，易被绕过且增填写负担）。故可信 = `授权有序对 ∧ origin==='tool' ∧ 源Bot正常completed ∧ hopCount<上限 ∧ 无环 ∧ !riskFlag`。
2. **`auto-when-viewing` 边界**：在场 = **当前选中该群 ∧ `visibilityState==='visible'` ∧ 窗口 `hasFocus()`**（事件驱动推宿主内存租约，零后台轮询，切走/失焦/断连即失效）。① **切到别群/失焦**：一律不批，留 `pending` 进右栏琥珀；切回时**不追批旧 `pending`**（免惊吓）。② **当前群输入框有未发草稿**：视为用户准备介入，本条**暂不自动批**留 `pending`，防与用户新消息撞车。③ **在场看了一眼没点**：白名单对子直接生效（在场即默许），靠流内轻迹 + 运行卡停止钮 + 一键「关闭免批」提供后悔药。
3. **自动批可观测性与失败兜底**：成功走流内 `system: handoff-approved` 轻迹（`已按策略自动交接：A → B · 第 1/2 跳`），**不进「待你拍板」、不亮琥珀**，右栏「需要你知道」（Tier-2）聚合为 `自动交接：A → B（N 次）` + 一键「关闭免批」。失败（目标正忙/后端不可用/任务已完/超跳/命中风险）**绝不静默丢、不排队、不重试**，退回 `pending` 进「待你拍板」亮琥珀并标明降级原因。
4. **归属与配置入口**：存**群级 `GroupRecord.handoffPolicies`**（同 Bot 跨群职责不同，拒绝全局 Config 与 Bot 档案）；**仅宿主 owner RPC 可写，Bot 任何 MCP 工具禁读写**。主入口：**群设置弹窗新增「自动交接策略」折叠区**（守 D149 弹窗限高骨架）；快捷入口：右栏点「允许」后轻提示「以后 A→B 在场自动」+「需要你知道」一键「关闭免批」。
5. **默认值**：新装 / 新群 / 未配置对子**永远默认 `require-approval`（全问）**；用户新增一条白名单时，该条默认预选 `auto-when-viewing`。
6. **切入路径、合格产出与既有决策**：
   - **路径**：① 修 `hopCount` 真实继承与 `riskFlag` 扩充 → ② 补全 `evaluateHandoffPolicy` 与在场租约 → ③ 源 Bot `completed` 结算后走统一 `approveGroupHandoff({ by: 'policy' })` → ④ 开放 owner 策略 RPC + 群设置/右栏 UI。
   - **合格产出**：白名单对在场 2s 内自动续跑；切群/有草稿/正文 `@`/高危词/第 3 跳/成环/目标忙全稳停「待你拍板」；Bot 零权限改策略；老群行为零变化。
   - **碰到的决策**：**D104**（`by` 扩 `'policy'`）、**D116**（人驱动红线按 D132 演进为预授权窄口）、**D132**（兑现并补齐预留缺口）、**D146**（坚持结算后执行+任务已完拒批+无环防乒乓）、**D149**（顶区只留待操作卡，自动批进 Tier-2，群设置守限高骨架）。

## 2. 2.1.3 预留字段实查盘点（`main` @ `cd30da3`）
| 预留项 | 现状位置 | 缺口（2.2 必须补齐） |
|---|---|---|
| `handoffPolicies` 落盘与清洗 | `bot-group-store.ts:221-244`, `pool.ts:1218-1270` | `updateGroup`/`workbenchUpdateGroup` 未开放写入；`face.ts` 未投影；移出成员/删 Bot 未清理悬空策略。 |
| `canAutoApproveHandoff()` | `bot-group-store.ts:290-310` | **缺 4 项**：未拦截 `riskFlag`；未检 `handoffChain` 环；`allowedKinds` 为死字段；只返 `boolean` 未返命中的 `policyId`。 |
| `hopCount` & `handoffChain` | `pool.ts:6915/7028`（写死 `0`）, `7548/8617` | `propose_handoff` 写死 `hopCount: 0` 导致 `maxAutoHops` 失效；需沿当前轮 `inReplyToSeq` 继承 `prevHop + 1` 与链上 `chatId`。 |
| 触发时机 & `riskFlag` | `pool.ts:6900`（轮中落盘）, `room-mentions.ts:251` | `propose_handoff` 在源 Bot **运行中**落盘，严禁当场自动批（会撞 D138/D146）；须延至源 Bot `completed` 结算后评估，且对结构化 `summary/context/deliverable` 跑扩展风险检测。 |
| `approveGroupHandoff` 锚点 | `pool.ts:7294/7535` | `GroupHandoffMeta.by` 写死 `'user'`，缺 `'policy'`、`policyId` 及失败降级回 `pending` 的非抛错分支。 |
| 「人在看」在场信号 | 仓库 0 实现 | 需新增事件驱动 `workbenchSetViewingGroup(groupId \| null, hasDraft)` + 宿主内存租约（无轮询）。 |

## 3. 方案对比
| 维度 | **方案 A（推荐）：有序对 + 仅 `auto-when-viewing`（在场自动）** | **方案 B：完整三态（含后台无人值守 `auto`）** | **方案 C：仅卡片「允许并以后自动」零表单** |
|---|---|---|---|
| **解决痛点** | 盯屏协作高频交接零点击；配好对子后流畅续跑 | 兼顾切群/挂机后台跑完多跳流水线 | 零冷启动配置，点一次允许顺手建白名单 |
| **风险与认知成本** | **最低**：切走即停绝不后台烧额度；UI 仅「在场自动」开关+跳数上限(1–3) | **较高**：后台静默消耗额度+切回突现多轮变更，需额外急停开关与二次风险确认 | **低，但配置受限**：无法提前为 7 人群配好规则，须先手动触发一次 |
| **与预留兼容** | `sanitizeGroupHandoffPolicies` 保留 `'auto'` 解析兼容，UI 暂只放开 `auto-when-viewing` | 全部三态直通 UI | 可直接并入方案 A 作为快捷入口 |

## 4. 推荐与待拍板点
- **推荐**：**方案 A + 方案 C 快捷入口**——默认全问；群设置配有序对 `A → B`（`auto-when-viewing`，默认 `maxAutoHops = 2`，范围 1–3）+ 卡片允许后可一键升级「以后在场自动」+ 右栏「需要你知道」一键「关闭免批」；四重硬护栏（仅 `tool`、源 Bot `completed` 结算后、跳数+无环、`riskFlag` 降级）与有草稿暂缓全内置。
- **待拍板 4 点**：
  1. **是否暂不开放后台无条件 `auto`**：2.2 只开放「在场自动（`auto-when-viewing`）」（推荐，方案 A），还是同时放开切群后也能自动跑的后台 `auto`（方案 B）？
  2. **正在打字时的行为**：用户在当前群输入框有未发草稿时，**暂缓自动批留 `pending`**（推荐，防撞车），还是照常自动批？
  3. **默认跳数上限**：单条用户消息触发的自动链默认 `maxAutoHops = 2`（第 3 跳问人，可在 1–3 调，推荐），是否合适？
  4. **快捷升级入口**：手动点「允许」后是否给轻提示「以后 A → B 在场自动」（方案 A+C，推荐），还是只在群设置弹窗里配？
