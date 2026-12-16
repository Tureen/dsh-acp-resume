# dsh-acp-resume 使用说明（HTML）

面向初次使用者的场景驱动离线单文件说明（`index.html`，内嵌 18 张标注静图与 6 段 H.264 短视频，双击直接打开）。

## 重新生成截图与短视频

1. **打包与隔离实例**：在 `main` 执行 `npm pack` 得 `dsh-acp-resume-<ver>.tgz`，用随机端口启动隔离 DSH（绝不触碰 `~/.dsh`）：`ISO_PORT=0 scripts/iso-dsh.sh <tag> <tgz>`。
2. **演示数据与无账号 Mock**：在 `/tmp/<tag>-dsh/home/storages/acp-resume/` 注入虚构工程种子（「支付网关 3.0 评审」「三环境回归验证」与带 `.agents/acp-team.yml` 的 1.0 演示工作区），后端指向基于 `@agentclientprotocol/sdk` 的临时 scripted mock ACP（模拟 Kiro / agy / 灵基 Biz·UAT·生产三环境与 2.1.4 随模型动态变化思考强度），零真实账号与环境地址。
3. **Playwright 实录**：在独立临时目录安装 `playwright` + Chromium（不改动仓库依赖），按 `1280×720`、`locale: 'zh-CN'` 注入点击圆环并开启 `recordVideo` 录制 V1–V6（同时采集每步时间戳生成字幕条与 WebVTT）。
4. **ffmpeg 转码**：统一转为覆盖 Safari / Chrome / Electron / 移动端的单一 H.264 MP4：
   `ffmpeg -y -ss <偏移> -t <时长> -i in.webm -an -vf "fps=15,scale=1280:720:flags=lanczos" -c:v libx264 -preset slow -crf 26 -pix_fmt yuv420p -movflags +faststart out.mp4`
5. **收尾清理**：逐段抽关键帧核验画质与落点，嵌入单文件 `index.html` 后立即停止隔离 DSH 并删除 `/tmp/<tag>-dsh` 与临时录制目录。
