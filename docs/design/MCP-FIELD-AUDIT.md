# Bot 群组 MCP 工具真实使用审计

数据截至 2026-12-11 13:58:49（当时用户还在使用，之后的调用不在统计内）。全程只读：用户存储先拷了一份快照再分析，原目录没有任何改动。

## 先说结论

- **截图里那次失败的原因是 `notes` 超长。** 备注写了 1,304 字，上限是 1,000。拦下它的是 agy 客户端：调用前 agy 先按我们给的参数表（`inputSchema`）自己检查了一遍，所以耗时 0 毫秒，请求根本没到我们的服务端。这个上限只写在参数表的 `maxLength` 里，工具描述里一个字都没提。
- **用户看不到失败原因，是我们自己的记录把它裁掉了。** 这一轮有 56 个步骤，为了控制记录大小，较早的 15 个工具调用只保留了标题和输入，失败那条的报错文字也在其中。所以用户只看得到「失败 <1秒」。原始报错是我从 agy 自己的会话库里找回来的。
- **截图里那个 Bot 是 agy，不是 kiro。** 它是「LingCLI 主设计架构」，注册表里的后端是 `agy`（`/Users/Tulane/.local/bin/agy`）。报错格式 `invalid arguments: - at '/notes': maxLength: got 1,304, want 1,000` 也是 agy 客户端生成的。
- **样本很小。** 群里现有 6 个 Bot 会话，全部是 agy，其中 4 个调用过群组 MCP，一共 31 次调用。真实数据里没有 kiro Bot，第 5 节的 kiro/agy 对比只能靠读代码。
- **服务端没出过错。** 4 次失败都被 agy 在客户端拦下，没有一次到达我们的服务端。到达服务端的 27 次全部成功，耗时 16–42 毫秒，没发现工具本身的 bug。
- **这些失败的代价主要落在 Bot 身上。** 3 起失败事件，每起都只重试 1 次就成功，没有放弃的，一共多花约 42 秒。对用户代价更大的是另外两件事：看不到失败原因；以及 Bot 之间不能互相唤醒，用户只能自己去 @ 构建师。任务 T-1 建好后，构建师过了 2 小时 18 分钟才第一次运行。

## 数据来源

| 来源 | 内容 | 说明 |
| --- | --- | --- |
| `~/.dsh/storages/acp-resume/turns/<chatId>.jsonl` | 每个工具调用的名称、状态、输入、输出、起止时间 | 输出过长的调用会被裁掉（D75），存下来的输出最多 4,096 字 |
| `groups/<groupId>.jsonl`、`groups/*/tasks.json`、`bots/*/MEMORY.md`、`registry.json` | 群帖、任务、记忆、会话与后端 | 3 个群，其中 2 个有群日志；6 个 Bot 会话 |
| `~/.gemini/antigravity-cli/conversations/<id>.db`（只读，用 `strings` 提取） | agy 实际展示给模型的工具声明，以及 agy 自己记下的报错原文 | 被我们记录裁掉的那条报错从这里找回；里面也有新旧两版工具描述 |

---

## ① 调用统计（按失败率排序）

| 工具 | 调用 | 失败 | 失败率 | 调用过的 Bot 数 | 失败原始报错（去重） |
| --- | --- | --- | --- | --- | --- |
| `create_task` | 4 | 2 | 50% | 1 | `invalid arguments:\n- at '/notes': maxLength: got 1,304, want 1,000`；`…got 1,073, want 1,000` |
| `write_own_memory` | 2 | 1 | 50% | 1 | `unknown tool: "write_own_memory" — check spelling` |
| `write_own_board` | 6 | 1 | 17% | 3 | `unknown tool: "write_own_board" — check spelling` |
| `list_boards` | 5 | 0 | 0% | 3 | — |
| `list_tasks` | 3 | 0 | 0% | 2 | — |
| `read_room_posts` | 3 | 0 | 0% | 2 | — |
| `read_peer_turns` | 3 | 0 | 0% | 2 | — |
| `search_group` | 2 | 0 | 0% | 1 | — |
| `update_task` | 1 | 0 | 0% | 1 | — |
| `read_board` | 1 | 0 | 0% | 1 | — |
| `list_group_peers` | 1 | 0 | 0% | 1 | — |
| `delete_task` | 0 | — | — | 0 | — |
| **合计** | **31** | **4** | **13%** | | 4 次都在 agy 客户端被拦，0 次到达我们的服务端 |

- **调用分布：** 主设计架构 17 次，Toolhub 竞品分析架构师 9 次，构建师 5 次。
- **记录被裁：** 31 次里有 10 次的输出被我们的记录裁掉（`elided`）。
- **失败率按后端分：** agy 4/31，kiro 没有数据。

---

## ② 失败类型、根因、归属与修法

### 失败 A：调用了不带前缀的工具名（11:20，主设计架构第 3 轮，2 次调用）

- **原始报错（agy）：**`Encountered error in tool validation: unknown tool: "write_own_memory" — check spelling`，`write_own_board` 同样。
- **经过：**用户说「看是不是筛选重点要写进记忆」。Bot 同时调了 `write_own_memory` 和 `write_own_board`，两次都被 agy 当场拒绝。18.7 秒后它改用 `mcp_dsh_group_context_write_own_memory` / `…_write_own_board` 重新调用，成功。
- **根因：**当时装的版本里，群规则写的是不带前缀的名字：「Group MCP tools available: … (`write_own_board`) … (`write_own_memory`)」。证据有两处：一是 Toolhub 竞品分析架构师的 agy 会话库（最后更新 10:07）里还存着这版旧声明；二是 12a61e9 及更早提交的 `bot-group-store.ts` 里就是这句。而 agy 只认 `mcp_dsh_group_context_<名字>`，Bot 照着规则写名字，就被拒了。主设计架构自己会话里的旧声明已被新版覆盖，所以「它当时看到的正是这句」是推断。
- **归属：描述误导。**
- **现状：**
  - **主因已修。** 264d737（12:08）把规则改成了「use these exact invocation names」，并把带前缀的完整名字写进去，每个工具描述末尾也加了 `Invocation name:`。13:44 装上新版之后的 9 次调用全部用了带前缀的名字，0 次失败。
  - **当前 main 还有裸名残留。** 这些文字会直接送到 Bot 面前，agy Bot 照着调就会失败：
    - `src/pool.ts:3324` 和 `:3346`：任务做完时的提示「distill them into your own board via `write_own_board`」。13:58 构建师就实际收到过这句；它没照着调，所以没出事。
    - `src/group-tasks.ts:174`：缺 `expectedVersion` 时的报错「review it with list_tasks」。
    - `src/bot-group-store.ts:95`：每轮随记忆注入的说明「…wrote for itself with `write_own_memory`」。
  - **注释与代码相反。** `src/main-context-bridge.ts:368` 的注释写「bare `<name>` on agy」，而代码和真实数据都是 agy 用带前缀的名字。后来改代码的人可能照着注释把它「改回去」。
- **修法：**
  - 所有送给 Bot 的结果和提示里的工具名，都走 `resolveGroupToolName`。
  - 改掉那条注释。
  - 加一条测试：断言送给 Bot 的任何文字里，都不出现不带前缀的 12 个工具名。

### 失败 B：`create_task` 的 `notes` 超过 1,000 字（11:37 和 11:46，主设计架构第 9 轮，2 次）

- **原始报错（agy）：**
  - 11:37：`invalid arguments:\n- at '/notes': maxLength: got 1,304, want 1,000`。我们的记录把这条裁掉了，原文从 agy 会话库找回。
  - 11:46：`invalid arguments:\n- at '/notes': maxLength: got 1,073, want 1,000`。
- **经过：**
  - **第一次（截图那次）：**失败后 Bot 想了 11.1 秒（「Task notes require truncation below the one thousand character limit」），16.6 秒后用缩短的备注重新调用，成功。
  - **第二次：**9 分钟后，同一轮里又超了一次。这回它把细节挪进自己的群看板，备注缩到 858 字，6.6 秒后成功。
- **根因，有两层：**
  1. **上限只写在参数表里。**1,000 字的上限只写在 `inputSchema` 的 `maxLength`，`notes` 的描述是「Optional progress or context notes.」，`create_task` 的描述也没提。模型下笔前不知道有这个上限，下笔后也数不准字数：同一轮超了两次，一次 1,304，一次 1,073。
  2. **Bot 把交接说明塞进了任务备注。**用户要它「交代好任务并调用」构建师，可它不能唤醒别的 Bot（它自己的思考里写着「Internal limitations prevent direct agent-to-agent communication, necessitating a shared task definition」），于是把整份交接说明往 `notes` 里塞。这件事见第 ⑥ 节第 3 条和 D104。
- **归属：描述误导**为主。报错本身还行：agy 生成的报错有当前值和上限，Bot 一次就改对了。
- **修法：**
  - `notes` / `title` / `outcome` / `blockedReason` 的描述里直接写上限。
  - `notes` 加一句去向说明，例如「≤1000 characters; put longer briefs on your own board and reference it here」。
  - `create_task` 的描述也带一句。
- **kiro 侧（推断，没有数据）：**如果 kiro 不在客户端预先检查参数，它会收到我们服务端的报错「acp-resume: notes must be at most 1000 characters」。这句不带当前长度，也没说超出的内容该放哪；而且是以 JSON-RPC `-32602` 协议错误返回的，见下一条。

### 潜在问题（真实数据里没出现）：服务端的参数错误以协议错误返回

- **现状：**`src/main-context-bridge.ts` 把 `MainContextArgError` 一律返回成 JSON-RPC `error -32602`。这类错误包括：
  - `status "done" requires a non-empty outcome…`
  - `unknown group member "X" for assignee`
  - `task T-9 not found`
  - 记忆写不下（`…condense your section to at most N bytes and retry`，这句写得很好）
  - 缺 `expectedVersion`（这句会给出当前版本号，也写得很好）

  只有版本冲突走 `isError: true`。
- **为什么是问题：**MCP 规范 2025-11-25 的更新日志明确：参数校验错误应当作为工具执行错误（`isError`）返回，而不是协议错误，这样模型才能看到并自己改正（[changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)，[SEP-1303](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1303)）。很多客户端拿到协议错误后不会把原文交给模型。我们写得最好的几条「出路」提示，可能根本送不到模型手里。
- **归属：报错没给出路**（送达层面）。
- **现状：**真实数据里 0 次触发。agy 在客户端挡掉了参数表能表达的错误，Bot 也没违反参数表表达不了的业务规则。kiro 和 agy 收到 `-32602` 时模型能看到什么，没有实测。
- **修法：**
  - 业务规则和参数错误改用 `isError: true` 返回，只有工具名未知、请求格式坏了才保留协议错误。
  - 长度错误补上当前长度，例如「notes is 1,304 characters; limit 1,000. Shorten it, or move details to your board and reference it」。

### 我们自己的问题：失败原因被裁剪丢掉（用户为什么看不到原因）

- **证据：**第 9 轮有 56 个步骤，`blocksOmitted: { dropped: 0, elided: 15 }`。11:37 那条失败的 `create_task` 记录为 `elided: true`，`content` 和 `rawOutput` 都没了。界面只能显示「失败」，再加一句「本轮较早的 15 个工具调用只保留了标题和输入，输出已省略」。11:46 那条没被裁，报错文字完整。
- **根因：**裁剪时挑「最久没变化的工具调用」，把它的输出整个删掉（`src/turn-events.ts` 的 `elidedTool` 和 `hasElidableBody`），不管这次调用是成功还是失败。失败调用的报错通常不到 100 字，删掉省不了多少空间，用户却因此看不到原因。
- **归属：代码**（记录和展示）。不影响 Bot，Bot 当时拿到了完整报错。
- **修法：**失败的调用即使被裁，也保留一小段报错文字（例如文本内容的前 300 字）。

### 读取类工具：两层截断（13:54，主设计架构第 10 轮）

- **证据：**
  - Bot 调 `read_room_posts(limit: 20)`。我们的服务端只返回 22 条里最新的 6 条（`meta: {total: 22, returned: 6, truncated: true}`），因为 12 KiB 预算被长回复占满了：每条回复最多保留 3,000 字，中文约 9 KB。
  - 这 10,640 字节的结果又被 agy 截了一次：「The tool's output was truncated due to being too long… Here is a preview with the middle of the output truncated」。agy 只保留首尾，中间那段（第 19、20 号帖，正是用户说「让构建师来做」那两条）可能没进模型视野。完整内容落在 agy 的一个文件里，Bot 没去读。
- **影响：**这次没造成错答，因为读的是 Bot 自己参与过的对话，它本来就记得。换成刚进群、要靠读帖了解情况的 Bot，就会漏掉中间的指令。
- **根因：**
  1. 描述写的是「peer reply summaries」，实际返回的是最多 3,000 字的原文，不是摘要（描述误导）。
  2. 12 KiB 的预算高于 agy 的截断线。截断线的具体值没有测出，只知道低于 10.6 KB（代码）。
  3. 截断后只给一个 `truncated: true`，没说「最早返回的是第几号、更早的怎么拿」；而且 `read_room_posts` 只有 `afterSeq`，没有往前翻页的参数（报错没给出路）。
- **修法：**
  - 回复只给首段结论，和房间结论卡的取法一致，并在每条上附 `turn_seq`，要原文再调 `read_peer_turns`。
  - 单次返回控制在约 8 KiB 以内。
  - 截断时返回 `oldest_returned_seq`，并提示用 `beforeSeq`（新增）或 `search_group` 往前看。

---

## ③ 重试成本

| 事件 | 失败调用 | 重试次数 | 失败到重试成功 | 其间的思考时间 | 重新生成的参数 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| A 裸工具名 | 2（并行） | 各 1 | 18.7 秒 | 没有单独的思考步骤 | 约 5,500 字（整份记忆和看板正文重写一遍） | 成功 |
| B1 notes 1,304 字 | 1 | 1 | 16.6 秒 | 11.1 秒 | 约 1,000 字 | 成功 |
| B2 notes 1,073 字 | 1 | 1 | 6.6 秒 | 没有单独的思考步骤 | 858 字（同时把细节改写进看板） | 成功 |

- **平均重试：**每起事件重试 1.0 次，没有重试到放弃的。
- **总代价：**约 42 秒，外加约 7,000 字的重复输出。
- **截图里的「10 秒 + 22 秒」：**22.9 秒那次思考发生在第一次调用 `create_task` **之前**（在规划怎么交接），不是失败造成的。失败多出来的思考是之后那 11.1 秒。
- **最贵的是 A：**一次名字写错，就让模型把 5,500 字的正文重新生成了一遍。

## ④ 没被用的工具、被误用的工具

- **从没调用过：**`delete_task`（0 次）。目前没有删任务的场景，不算问题。
- **很少调用：**
  - `list_group_peers`（1 次）和 `search_group`（2 次），都只在 Toolhub 竞品分析架构师 12-10 的第一轮出现过。原因是群规则里已经列出了成员和每人的工作目录，Bot 不需要再查。不算问题。
  - `update_task`（1 次）和 `read_board`（1 次），都是构建师接手 T-1 时用的，用法正确：带上了 `expectedVersion`，一次成功。
- **没发现被频繁误用的工具。**有两处用法和设计意图不符：
  1. **`create_task` 被当成交接信件。**整份任务说明塞进 `notes`，撑破了 1,000 字（失败 B 的第二层原因）。
  2. **`write_own_memory` 写进了仓库路径清单。**11:20 按旧规则写的记忆（4,238 字节）以「仓库与资料真源」开头，列了一串本机路径。新规则（264d737）已经明确禁止这么写，但这份旧记忆还在，并且会跟着这个 Bot 进入它以后加入的每一个群。要不要清理由用户决定，我没有改动。
- **和 agy 内置工具的关系：**agy 自带 `manage_task`（管后台命令，实际调用都是 `status`/`kill`）和 `update_steps`（它自己的步骤清单）。这两个名字里也有「task」，但数据里没有和我们的群任务混用的迹象。

## ⑤ kiro 与 agy 的差异

真实数据里**没有 kiro Bot**：6 个 Bot 会话全部是 agy。所以拿不出「同一工具在两个后端上的失败率」。下面是读代码、再结合 agy 会话库里实际存下的工具声明整理出来的对比。

| 项目 | kiro-cli | agy |
| --- | --- | --- |
| 群规则从哪来 | `initialize.instructions`，同时也附在 `list_group_peers` 的描述里 | 只能从 `list_group_peers` 的描述里读到（agy 不读 `instructions`）。agy 会话库里确实存着这段 |
| 工具名 | `mcp_dsh_group_context_*`。代码注释说已实测，本次数据无法核对 | `mcp_dsh_group_context_*`，已核实。不带前缀的名字会被拒 |
| 调用前的参数检查 | 未知 | agy 按 `inputSchema` 先自己检查，报错由 agy 生成（带当前值和上限），耗时 0 毫秒，请求不会到我们这里 |
| 我们服务端的业务报错 | 以 `-32602` 返回，模型能否看到未知 | 同左，未知 |
| 输出截断 | 未知 | 低于 10.6 KB 就截，保留首尾、删中间 |
| 其他 | — | 给每个工具加了一个必填参数 `toolSummary`，调用时会剥掉（我们的服务端拒绝未知参数，而调用都成功了，可以印证） |

**推断：**两边拿到的规则文字和工具描述是同一份，信息量差不多。差别在于谁来拦错误、错误怎么回到模型手里：agy 在客户端拦，报错由它自己写；kiro 很可能直接打到我们的服务端，看到的是我们写的报错。所以失败 B 里「报错没给出路」那部分，主要会影响 kiro。

**建议：**在隔离环境给 kiro 和 agy 各发 3 个故意违规的请求，看模型实际看到什么，约 15 分钟。三个请求分别是：notes 写 1,200 字；`done` 不带 `outcome`；指派给不存在的成员。结果出来再决定 `-32602` 改不改。

## ⑥ `read_room_posts` / `read_peer_turns` 的读取量

| 时间 | Bot | 调用 | 返回 | 被截断 | 读到的是否是它要的 |
| --- | --- | --- | --- | --- | --- |
| 12-10 19:20 | Toolhub 竞品分析架构师 | peers、room(20)、peer_turns(10)、search×2 | 输出被我们的记录裁掉，大小不明 | 不明 | 回复对齐了主设计师的工作，看起来读到了 |
| 12-11 09:57 | 同上 | room(20) | 3/3 条 | 否 | 是 |
| 同上 | 同上 | peer_turns(主设计架构师, 5) | 1 轮 | 否 | 是 |
| 12-11 13:54 | 主设计架构 | room(20) | **6/22 条，10,640 字节** | **我们的服务端截一次，agy 又截一次** | 这次够用，因为是它自己参与过的对话 |
| 同上 | 同上 | peer_turns(构建师, 10) | 0 轮（852 字） | 否 | 是，它由此确认「构建师 0 轮，等用户 @」 |
| 12-11 13:55 | 构建师 | tasks、boards、read_board(主设计架构) | 被裁，大小不明 | 不明 | 是，它照着 T-1 和看板做完了盘点 |

记录里能看到大小的读取，每次 0.9–10.6 KB，没有超过 12 KiB 上限的。真正「读爆」的只有 13:54 那一次，原因见第 ② 节最后一条。

---

## ⑦ 修复清单（按「用户和 Bot 都少受罪」排序）

| # | 改什么 | 归属 | 解决谁的什么问题 | 证据 | 改动量 |
| --- | --- | --- | --- | --- | --- |
| 1 | 工具调用失败时，即使被裁剪也保留报错文字（前 300 字左右） | 代码（`turn-events.ts` 裁剪规则） | 用户：看得到失败原因，不用再问「为什么失败」 | 截图那条 `create_task` 的输出被裁，只能从 agy 会话库找回原文 | 小 |
| 2 | `notes`/`title`/`outcome`/`blockedReason` 的描述写明上限；`notes` 加一句「长内容放自己的看板，这里写一句指向」 | 描述 | Bot：少一次失败和重试；用户：少看一次红色失败 | 2 次 notes 超长，同一轮超了两次，合计 23 秒 | 小 |
| 3 | 交接要让人看得见：短期内，Bot 需要用户去 @ 某人时，把这句话写进回复首段（结论卡里能看到），右栏任务卡标出「X 尚未开始」；长期按 D104 落地「一键交接」 | 描述 + 界面 + 设计（D104） | 用户：不用自己发现「构建师还没动」，也不用复制粘贴转述 | 回复 #21 首段只写了「为构建师建好了 T-1」，请用户 @ 构建师的那句在第二节，还附了一段让用户复制的转述稿；T-1 建好后构建师 2 小时 18 分钟内没有运行过 | 短期小，D104 中 |
| 4 | 清掉送给 Bot 的文字里剩下的裸工具名（`pool.ts:3324/3346`、`group-tasks.ts:174`、`bot-group-store.ts:95`），改正 `main-context-bridge.ts:368` 的注释，加测试锁住 | 描述 / 返回体 | Bot：agy 上不再因为照着提示调用而失败 | 11:20 的裸名失败多花 18.7 秒，重写约 5,500 字；13:58 构建师就收到过带裸名的提示 | 小 |
| 5 | 参数和业务规则错误改用 `isError: true` 返回；长度报错带上当前长度和出路 | 报错 | Bot（主要是 kiro）：能看到错误原因并自己改正 | MCP 2025-11-25 规范（SEP-1303）；真实数据里 0 次触发，属于潜在风险 | 小到中，先做第 ⑤ 节的 15 分钟实测 |
| 6 | `read_room_posts` 每条回复只给首段结论，单次控制在约 8 KiB；截断时说明最早返回第几号、怎么往前翻（新增 `beforeSeq`）；描述和实际一致 | 描述 + 代码 | Bot：不再被 agy 二次截断、丢掉中间的关键指令 | 13:54 要 20 条只拿到 6 条，10.6 KB 又被 agy 截了中段 | 中 |
| 7 | 是否清理主设计架构那份记忆里的路径清单，由用户决定 | 数据（用户的） | 这份记忆会带进这个 Bot 加入的每一个群 | `bots/bot-ef11272cfb40/MEMORY.md` 4,238 字节，按旧规则写成 | 用户决定 |

没有发现「按描述用了还是出错」的工具本身 bug：到达服务端的 27 次调用全部成功。

## 附：没能核实的点

- 11:20 之前那段思考里写着「Exceeded size limit when attempting memory persistence」，但记录里没有对应的失败调用，agy 会话库里也找不到超限报错。可能只是模型在心里预估，没有实际发生。
- agy 的输出截断阈值：只知道低于 10.6 KB，具体值没有测。
- 我们的记录对存下的工具输出限 4,096 字，所以表里超过这个长度的「返回大小」都来自 agy 会话库或服务端的 `meta`，不是我们的记录。
