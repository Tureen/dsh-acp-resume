# D148 · Bot 群组额度查看（2026-12-17）

> 用户：「我们想看的是额度，有些有、有些没有。像 Codex 这样直接有接口的，和没法这样做的，看有什么其他实现方案。」入口用户定：「群成员上下文」弹层右上角「查额度」钮。
> 本文由 lead 按实测回报重建（原 d148 分支产出未落盘）。方案已随 2.1.7 实现。

## 四后端实测（隔离只读探针，真 CLI）

| 后端 | 版本 | 真额度 | 怎么拿 / 现象 | 消耗 | 延迟 |
|---|---|---|---|---|---|
| **Codex** | 0.170.0 | **是** | `app-server` `account/read` + `account/rateLimits/read`：`planType`、主窗口 `usedPercent`、`windowDurationMins`、`resetsAt`；1.0 `UsageService` 按 backend 复用 | 0 LLM | 2.2s |
| kiro-cli | 3.11.0 | 否 | `availableCommands` 无 `/usage`；直问答「看不到、无工具」；发 `/usage` 当普通文本：「仅 `kiro-cli chat` TUI 处理，ACP 无权读取」（`_meta.kiro.session_usage` 只有本会话已耗 credits） | 0.15–0.25 credits | 10–17s |
| agy | 1.5.20 | 否 | 翻 3 遍内置文档、试图跑 `agy --help`，空答；**无 `session/delete`，每次试探漏一条孤儿会话** | 15K tokens | 24s |
| 灵基 | 0.2.8-rc.1 | 否 | CLI 无任何点数/额度子命令或工具（点数仅在灵基客户端看） | — | — |

**结论：「临时会话问一句」在现有三家 ACP 后端上全是白烧——Bot 没有工具，问也答不出。**

## 采用：A 接口直取 + C 诚实声明
- 入口：底栏「群成员上下文」弹层右上角 ghost 钮「查额度」，**主动点击才查**，无轮询，切换视图（← 返回 / 刷新）。
- 只列**当前群成员实际用到的去重后端**。
- **Codex**：复用 1.0 `UsageService`（套餐 / 剩余 / 窗口 / 重置）。
- **无接口后端**：「该后端无额度接口」+ **本群已耗**（`TurnUsage` 累计 + kiro 本会话 credits，标「已耗非剩余」）+ **去哪看一句**（kiro `kiro-cli chat` `/usage`、灵基客户端点数）。
- 不做 B（临时会话问一句）：实测证伪；未来后端新增官方查额度工具再按白名单接。

## 实现时顺手修的真 bug
`UsageService` 此前只放行 `readiness === 'ready'`，自动发现的 `model-required` Codex 建 Bot 后查额度被拦 → 加 `isBackendEligibleForUsage`。`parseGroupRoomEntry` 读盘丢 `usage.cost`（kiro credits）→ 补齐。
