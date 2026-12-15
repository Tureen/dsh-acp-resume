# D119 Phase 1 真机验收——后端有名有姓 + 自定义后端握手放行

**sha** `f465510`（代码）· 隔离 DSH `0.3.0-rc.1` · 2026-12-15 · 执行：主设计师 ACP（截图与控制变量）、lead（代码与自验）

## 结果：5 / 5 通过

| # | 验收点 | 证据 | 结果 |
|---|---|---|---|
| 1 | 零配置下，新建 Bot 的后端下拉里灵基**不灰、可选**，显示握手标题 `Lingee CLI` | `01-new-bot-dropdown-lingee-ready.png`（`disabled: false`，与 `Antigravity CLI (agy)` / `kiro-cli` 并列） | ✓ |
| 2 | 后端状态卡：`Lingee CLI（lingee-cli）`、绿点「就绪」、`CLI 版本 0.2.6`、`兼容性：自定义` | `02-backend-status-card-lingee.png` | ✓ |
| 3 | kiro-cli / agy 照常 | `03-new-bot-dropdown-kiro-agy.png` | ✓ |
| 4 | **控制变量**：灵基 `command` 改为不存在路径 → 下拉退回**灰掉的 `Custom ACP`**（`disabled: true`），状态卡红点「不可用」「未找到 CLI」 | `04-…-dropdown.png` / `04b-…-status.png` | ✓ |
| 5 | 配置 `label: 灵基 CLI(测试)` → 下拉显示**配置的 label**，覆盖握手标题 | `05-lingee-configured-label.png` | ✓ |

截图目录：`docs/design/ux-shots-2.1.0-p1-backend-identity/`。

## 证明了什么
- 第 1 与第 4 互为反证：放行**依赖真实握手**，不是无条件放行；握手失败时连名字都回落到 `Custom ACP`。
- 第 1 与第 5 互为对照：显示名优先级 `配置 label → 握手 agentInfo.title → Custom ACP`。

## 隔离与只读核验
- 启动日志 `INCOMPATIBLE_COUNT=0`；`--dump-config` 零 `name mismatch`，`directory-picker-auto` 与 `ui-directory-picker-native` 双端禁用。
- 用户 `~/.local/share/lingee-cli/biz` 测前测后 mtime 相同，零写入；残留 `osascript` 0；用户桌面 DSH 全程在线。

## lead 自验（代码侧）
- 全量 **85/85 1359/1359**；五门 + 平台门禁 0；`run.ts` 相对 main 零行。
- 新测试 16 条（`d119-phase1` 9 + `d119-custom-backend-readiness` 7）；三个变异（退回不握手 / 握手标题覆盖用户 label / 未声明读成 false）各自被捉。
- schemastery 坑实测：裸 `z.array` 会给旧配置补 `[]`；改用 `z.union([…, z.const(undefined)])`，旧配置解析逐字段不变。

## 过程中的事故（已记 `docs/LESSONS.md`）
lead 自己起隔离环境时漏传 `DSH_HOME`，进程读了用户 `~/.dsh/profiles/web`，写了 3 个文件（`profiles/web/cordis.yml` 内容不变；`storages/session_projcache/sessions/` 两个投影缓存，派生数据）。未碰 desktop profile、`acp-resume` storages、`~/.gemini`、lingee 数据。此后 `scripts/iso-dsh.sh` 加硬门：`DSH_HOME` 不在 `/tmp` 拒跑、所有调用走封装、启动后 `lsof` 核进程只开隔离 home，不符即 kill。
