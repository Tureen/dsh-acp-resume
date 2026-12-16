# dsh-acp-resume 使用说明（HTML）

面向初次使用者的分层场景化离线单文件说明（`index.html`，前 8–10 屏为上手主线，后续折叠收录进阶场景/配置模板与按症状排障；内嵌 19 张干净原图 + 矢量 2px 四角不闭合细框，灯箱可一键切原图，另含 6 段 H.264 短视频，双击即开）。

## 重新生成截图与短视频

1. **打包与隔离实例**：在 `main` 执行 `npm pack` 得 `dsh-acp-resume-<ver>.tgz`，用随机端口启动隔离 DSH（绝不触碰 `~/.dsh`）：`ISO_PORT=0 scripts/iso-dsh.sh <tag> <tgz>`。
2. **演示数据与无账号 Mock**：在 `/tmp/<tag>-dsh/home/storages/acp-resume/` 注入虚构工程种子（「支付网关 3.0 评审」「三环境回归验证」与带 `.agents/acp-team.yml` 的 1.0 演示工作区），后端指向基于 `@agentclientprotocol/sdk` 的临时 scripted mock ACP（模拟 Kiro / agy / 灵基 Biz·UAT·生产三环境与 2.1.4 动态思考强度），零真实账号与环境地址。
3. **无标注截图与实录**：在独立临时目录安装 `playwright` + Chromium（不改仓库依赖），按 `1280×800`、`2x` Retina 与 `locale: 'zh-CN'` 拍摄干净无标注原图（再由 HTML 叠 1–2 处 2px 品牌蓝四角不闭合 SVG 细框，灯箱支持切换原图），并按 `1280×720` 开启 `recordVideo` 录制 V1–V6 与字幕时间戳。
4. **ffmpeg 转码**：统一转为覆盖 Safari / Chrome / Electron / 移动端的单一 H.264 MP4：
   `ffmpeg -y -ss <偏移> -t <时长> -i in.webm -an -vf "fps=15,scale=1280:720:flags=lanczos" -c:v libx264 -preset slow -crf 26 -pix_fmt yuv420p -movflags +faststart out.mp4`
5. **收尾清理**：逐张审图核对框线不压字、验主线屏数 ≤ 12 屏与视频可播，本地提交后立即停隔离 DSH 并删除 `/tmp/<tag>-dsh` 与临时目录。
