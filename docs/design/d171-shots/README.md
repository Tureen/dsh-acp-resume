# D171 真机证据（隔离 DSH 0.3.0 + 本版 tgz，提交 ce40998 打包）

后端都是仓库 mock ACP，套上不同的可执行文件名；两者运行中纯文字插话，期望真插话、不进队列。

| 截图 | 后端 | 配置 | 结果 |
| --- | --- | --- | --- |
| `1-kiro-alias-steer.png` | `K`：命令 `/tmp/d171/bin/kiro`（不是 `kiro-cli`） | 未写 `steerMode` | 队列条 0；`_session/steer` 帧 1 条；群日志该帖 1 条、`steered: true` |
| `2-custom-ext-steer.png` | `C`：命令 `/tmp/d171/bin/my-agent` | `steerMode: ext` | 队列条 0；`_session/steer` 帧 1 条；群日志该帖 1 条、`steered: true` |

D170 时同样的两个后端都会被排队（0 条 steer 帧）。截图底部「插话：K / C」为输入框当前动作。
