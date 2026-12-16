# dsh-acp-resume 使用说明（HTML）

面向初次使用者的离线单文件使用说明（`index.html`，14 张实拍标注截图均以 base64 内嵌，直接双击打开）。

## 重新生成截图与页面

1. 从 `main`（当前对应 v2.1.3）执行 `npm pack` 生成插件 `.tgz`。
2. 用独立随机端口启动隔离 DSH（不碰本机 `~/.dsh`）：`ISO_PORT=0 scripts/iso-dsh.sh <tag> <tgz> lingee`，可按需追加 `agy`、`roles: true`、`workflow: true` 配置。
3. 演示数据由隔离脚本写入 `/tmp/<tag>-dsh/home/storages/acp-resume/`（含虚构演示群「支付网关 3.0 评审」「发布清单核对」、四个演示 Bot 及一个带 `.agents/acp-team.yml` 的演示工作区），零真实账号与私有路径。
4. 通过 `ego-browser` 按 1440×900 视口拍摄 1.0 右侧栏与 2.0 Bot 群组真实交互截图，叠加编号框与指引标注后内嵌生成 `docs/user-guide/index.html`。
5. 拍完立即停止隔离 DSH 进程并删除 `/tmp/<tag>-dsh`。
