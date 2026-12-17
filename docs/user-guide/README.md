# dsh-acp-resume 使用说明与宣传视频

- [index.html](index.html)：面向初次使用者的分层场景化离线单文件说明（前 8–10 屏上手主线，后续折叠收录进阶场景/配置模板与按症状排障；内嵌 19 张干净原图 + 2px 四角不闭合细框，灯箱可切原图，另含 6 段短视频，双击即开）。
- [promo.mp4](promo.mp4)：80 秒 1080p 完整版宣传视频（12 镜完整覆盖 1.0 伴聊/Leader 分派/Dispatcher、2.0 Bot 群组与灵基三档/三环境验证，H.264 + AAC 零版权脉冲音轨，大字硬字幕静音可读；分镜与自省见 [D143-PROMO-VIDEO.md](../design/D143-PROMO-VIDEO.md)）。

## 重新生成截图、演示视频与宣传片

1. **打包与隔离实例**：在对应分支（说明用 `main`，宣传片含 2.1.5 运行药丸用 `d215`）执行 `npm pack` 得 `.tgz`，随机端口启动隔离 DSH（绝不碰 `~/.dsh`）：`ISO_PORT=0 scripts/iso-dsh.sh <tag> <tgz>`。
2. **演示数据与无账号 Mock**：在 `/tmp/<tag>-dsh/home/storages/acp-resume/` 注入虚构工程种子（「支付网关 3.0 评审」「三环境回归验证」与带 `.agents/acp-team.yml` 的 1.0 工作区），后端指向基于 `@agentclientprotocol/sdk` 的临时 scripted mock ACP，零真实账号与环境地址。
3. **截图与录屏**：在独立临时目录安装 `playwright` + Chromium（不改仓库依赖），按 `locale: 'zh-CN'` 拍摄干净无标注原图（HTML 叠 1–2 处 2px 品牌蓝 SVG 细框，灯箱支持切原图），并开启 `recordVideo` 录制演示段与快节奏宣传素材。
4. **合成与转码**：
   - 说明书短片（720p 无声）：`ffmpeg -y -ss <偏移> -t <时长> -i in.webm -an -vf "fps=15,scale=1280:720:flags=lanczos" -c:v libx264 -preset slow -crf 26 -pix_fmt yuv420p -movflags +faststart out.mp4`
   - 宣传片 `promo.mp4`（1080p 30fps）：隔离 DSH 接入本地无账号 mock OpenAI SSE + scripted mock ACP 实录 1.0/2.0 完整闭环，用 Chromium 渲染片头/片尾卡、双入口标注层与透明 RGBA 字幕，程序合成 80 秒无版权脉冲 WAV，再以 `ffmpeg` 拼接混音输出（`-c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 128k`）。
5. **收尾清理**：逐镜抽帧核对画质、字幕与无隐私路径后，停止隔离 DSH 并彻底删除 `/tmp/<tag>-dsh` 与临时制作目录。
