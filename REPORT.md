# REPORT · dsh-bot-rooms

> **2026-12-11 更新（登录态真机验收）**：在用户登录的隔离实例上，bot 真实回复、提问卡与工单联动、@交接、派 worker（真实 worktree + commit + `worker_done`）、补课标签、状态灯恢复均已真机通过，证据见 `VERIFICATION.md`「真机验收（登录态）」与 `verification/acceptance-2026-12-11/`。下表中标 ❌/⚠️ 的「无模型凭据」「bot-rooms_* 工具未验证」「三类卡片未在真机出现」条目以此为准：提问卡、worker 进度卡已真机出现；**审批卡仍未在真机触发**（该配置的权限策略不要求审批）；外部 CLI agent 的真实对话仍未验。验收中修复 7 项，见 `DECISIONS.md`「真机验收修复」。

> 2026-12-11，V 终验收稿。状态来源：`VERIFICATION.md`（每条 ✅ 对应一次真实执行）、`DECISIONS.md`（I-1…I-18、T1、S7、F-1…F-11、终审处理 C-1…C-12 / H-1…H-29 / V-1…V-9）、`docs/verification/smoke-2026-12-09/`、`docs/verification/smoke-2026-12-11-acp-handshake.txt`、`docs/verification/smoke-2026-12-11-f/`（F 复验，截图 `verification/smoke-*.png`）、`docs/verification/smoke-2026-12-11-v/`（终审复验，截图 `verification/final-*.png`）。终审意见 `docs/ref/review-final-*.json` 共 40 条（1 个阻塞项、19 个主要项、20 个次要项，含 2 条重复描述）已逐条核对：阻塞项与主要项全部修复并有测试，次要项除下面「已知问题」里写明的两处遗留（worktree 启动扫描、全局 token 的同 uid 边界）外都已修复；终审阶段的处理与驳回理由在 `DECISIONS.md`「终审处理 · V」。
> 环境事实：本机 dsh `0.2.3-alpha.4`（alpha 通道）。`dsh-better-sidebar` 要用 **0.34.0-alpha.x**（`engines.dsh >=0.2.3-alpha.4`，与 dsh alpha 通道配套）或在 dsh rc.5 上用 **0.33.x**；0.33.0 在本机 import 失败，之前因此整个浏览器半区静默（F23）。隔离 profile 无模型凭据，dsh 后端只能验到 **F1 失败路径**（会话开、工具注册、技能挂载、投递、无文本回复 → 回合失败）。

## 1. 完成度总表

图例：✅ 实现并有执行证据 ｜ ⚠️ 实现但证据不完整 / 真机未点 ｜ ❌ 未做或未验证

| 切片 | 验收项 | 状态 | 证据 |
|---|---|---|---|
| **S0 脚手架** | 包可构建、类型检查、测试；lazy-CJS 格式 | ✅ | `pnpm build`（host 331 kB ESM / client 180 kB lazy-CJS）、`pnpm typecheck` 0 错、`pnpm test` 365/365（终审复验时）；`tests/scaffold/*` ×11 |
| | Q1 安装进隔离 profile、`--dump-config` 出现 `# == dsh-bot-rooms` | ✅ | I-18；profile `package.json` 的 bundles 含 `dsh-bot-rooms` + `dsh-better-sidebar@0.34.0-alpha.4` |
| | Q2 浏览器侧 SSE（HttpOnly cookie 下 fetch 流）：ping 帧、`Last-Event-ID` 重放、epoch 不符 resync | ✅ | `smoke-2026-12-09/smoke-http.txt` §3–5, §13–14；F 复验 §5 |
| | Q3 / Q4 面板、右栏两 tab、betterSidebar 晚激活 | ✅ / ⚠️ | F 复验：`verification/smoke-1a` `1b` `5a` `5b`（面板三栏、右栏「Bot 工单 / 成员」）；终审复验：`final-10`…`final-13`（会话页右栏两个 tab、better-sidebar 里的同两个 tab，宽栏成员行修了 V-2）；晚激活仅单测 `tests/client-infra/*` |
| | Q5 域名 `dsh_bot_rooms` 能打开 | ✅ | `~/.dsh/storages/dsh_bot_rooms/{backends,bots,commands,posts,rooms,turns}`（F 复验 §7） |
| | 浏览器 bundle 被页面加载 | ✅ | combo 路由 200（含 `dsh-better-sidebar/client.js` 与 `dsh-bot-rooms/client.js`，F 复验 §6） |
| **S1 存储 + 家目录** | 十张表、分块、命令去重、崩溃恢复（单测） | ✅ | `tests/storage/*` ×32 |
| | 真机：家目录 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/{MEMORY.md,SOUL.md,skills}`、per-record 文件 | ✅ | F 复验 §7 |
| | Bot CRUD、I9、MEMORY 串行队列 + 幂等 + 上限、SOUL 上限、导入 | ✅ | `tests/bots/*.test.ts` ×6（含导入走串行队列、`patch.agent`） |
| | `bot-rooms_memory_write` 注册进 agent scope | ✅ / ❌ | 真机 `tools.registered {count:12}`（§9）；模型实际调用未验（无凭据） |
| **S2 房间 / 帖子 / @ / 补课** | 受众规则三条拒发、并行 @（决定 10）、槽位（I2）、降级（决定 11）、全局上限（I17）、重启重放（F17 / F18） | ✅ | `tests/app/post-flow.test.ts` ×7；真机：开头无效 @ 的提示 + toast（`smoke-3a`） |
| | seq 单调、第 201 帖开新块 | ✅ | `tests/posts/posts.test.ts` |
| | dsh-agent 适配器：`agents.create` 在 bundle scope 可用，回合跑通到 F1 失败路径 | ✅ / ❌ | F 复验 §9–§10（修复了「skills without inject」回归，F-4）；真实回复 ❌（profile 无模型凭据） |
| | 审批桥、`bot-rooms_*` 工具（12 bot + 3 worker，经 `ToolRegistrar`）、落盘 p99 | ❌ / ✅ / ⚠️ | 审批桥需模型 / `tests/tools/*` ×40 + 真机注册 / 未测 |
| **S3 主面板 + 消息流** | 全局 `/state`、房间快照、SSE 缺号重拉、F22 去重（含在途命令）、HTTP 错误信封 | ✅ | `tests/client-infra/*` ×64、`tests/api/*` ×3、两次冒烟 |
| | 三栏、房间头（模式切换 + 降级提示一次）、「将唤醒谁」、@ 补全、消息流、思考中、卡片、重试、toast | ✅ / ⚠️ | F 复验真机点过：开房、@ 补全、提示、模式切换、失败回合重试（F-5 修复后）、成员 tab、编辑 tab（`smoke-2b`…`5b`）；终审复验点过：只读工单概览、手选指定成员、本地化拒发 toast、后端选择器、设 / 清房间默认、添加成员（`final-1`…`final-16`）；降级提示与三类卡片、「重试交接」「重发」按钮 ⚠️（需模型 / worker） |
| | 三条拒发在 UI 可见 | ⚠️ | 开头无效 @ 已点两次（F `smoke-3a`；终审复验 `final-5`，toast 已本地化）；代码块内 @ 在真机只看了「将唤醒」提示、未发送；同名歧义仅单测 |
| **S4 交接** | 一帖一交、重跑幂等、拒绝回流、深度、F34 启动补算；部分失败后重试续投全部目标（F31）、未完成系统帖带「重试交接」 | ✅ | `tests/handoff/*.test.ts` ×4、`tests/app/final-review.test.ts` |
| | `bot-rooms_handoff_reply` 工具 | ✅ | `tests/tools/bot-tools.test.ts`、`tests/tools/integration.test.ts` #2、真机注册 |
| **S5 工单 + 提问卡** | 唤醒泵、I7、ask 写卡 / 回答 / 过期（F27）、I15；F32 两种结局（满计数退避 / owner 离开即放弃 + 「重发」）、人的回答进入唤醒正文、孤儿卡防御 | ✅ | `tests/items/*.test.ts` ×4、`tests/protocol/*` ×24、`tests/app/final-review.test.ts` |
| | 泵退避 30/60/120 s 与 ask 30 s 超时 | ⚠️ | 纯函数有单测，定时器未被等待 |
| | 关闭守卫带活 worker、`bot-rooms_item_*` 工具 | ✅ | `tests/tools/bot-tools.test.ts`、`tests/dispatch/worker-flow.test.ts`（关闭守卫随 S6 链一起跑） |
| **S6 派 worker** | dispatch + git 适配器；`bot-rooms_worker_done` / `worker_shell`（仅 worker scope）；池子在首个 await 前预占、开 worker 失败回滚 worktree | ✅ | `tests/dispatch/*` ×24、`tests/tools/worker-tools.test.ts` ×6 |
| | 端到端：真 git 仓库 → worktree → cli-acp worker 经随包 CLI 回报 → 卡片 / 工单 / 唤醒 | ✅ / ❌ | `tests/dispatch/worker-flow.test.ts`（假 ACP agent）；真实 agent / dsh-agent worker ❌ |
| **S7 CLI(ACP) + 审批卡** | `host/approval`：审批卡闭环、F9 取消、「总是允许」白名单；callId 由 host 铸、重启后过期的 pending 卡被取消 | ✅ | `tests/cli-acp/approval-loop.test.ts` ×4、`tests/app/final-review.test.ts` |
| | `backends/cli-acp`：自写 JSON-RPC（对端请求并发 ≤ 64、不阻塞读循环）、握手（失败走拆卸阶梯）、三轮对话、流、取消、F5 / F6a、错误预算、空闲拆卸、worker、每个子进程独立 CLI token | ✅ | `tests/cli-acp/jsonrpc.test.ts` ×9、`cli-acp.test.ts` ×30；真机 `dsh --profile acp` 握手 + `-32603` 映射 + exit 0 |
| | `host/cli` + token 路由 + `bin/bot-rooms.mjs`：身份来自 token，`--bot-id` / `--dispatch-id` 与身份不符 → 403 | ✅ | `tests/cli-acp/cli-routes.test.ts` ×15；真机 `/cli/*` 无 token → 401、`cli.json` 0600（F 复验 §3, §7） |
| | 配置 `cliAcp.enabled=false` → bot 标「后端不可用」 | ✅ | `tests/cli-acp/approval-loop.test.ts` #4 |
| | 真机：从插件内部 spawn 一个真实的 ACP 进程（`dsh --profile acp` 作 agent，经 UI 的后端选择器建 bot） | ✅ / ❌ | 终审复验：握手 → `turn.delivered` → `-32603`（无凭据）→ 失败回合 + 重试 → 卸载时干净拆卸（`docs/verification/smoke-2026-12-11-v/`、`final-16`）；agent 回复与调用随包 CLI ❌ |
| | 真机 Claude Code 三轮 + CLI 回报 | ❌ | 本机无 Claude Code / Codex；未验证项 #7 |
| **S8 成员 tab + 导入** | 成员行 / 房间默认 / reveal / 增删成员 | ✅ / ⚠️ | 终审复验点过：设默认、清空默认、添加成员、成员自己的工作目录（`final-8`、`final-10`、`final-15`）；reveal 与「移出」按钮未点（host 侧移出成员有单测 I10） |
| | 导入 SOUL / MEMORY / skill（单测）；`backends/skills-home` | ✅ | `tests/bots/bots.test.ts` #3、`tests/backends/skills-home.test.ts` ×7；真机 `skills.mounted`（§9） |
| | I21「设默认路径后 bots 表无写事件」 | ✅ | `tests/app/final-review.test.ts`「I21: setting and clearing the room default path writes the rooms table only…」（终审补，V-10） |
| **终审（V）** | 阻塞项 H-9：后端打开失败 / 成员被移出 / F17 耗尽 / 取消都恰好释放一次全局预占 | ✅ | `tests/app/final-review.test.ts`「block: a backend that fails to open releases the global reservation every time…」「cancelling a reserved turn releases its reservation exactly once」 |
| | 19 个主要项（答案进唤醒正文、CLI 改字段、F32、握手泄漏、CLI 身份、F17 耗尽与重放并发、F31 续投、过期审批卡、重试 / 重发按钮、F2 超时、F3 / F4 计数、只读工单概览、手选指定成员、按题作答、后端选择器、系统帖按钮、BotLight） | ✅ | 各自的单测见 `DECISIONS.md`「终审处理 · host / client」；真机复验见 `VERIFICATION.md`「终审复验」 |
| | 20 个次要项（含 2 条重复描述） | ✅ / ⚠️ | 19 条修复并有测试（H-21 的测试为终审补）；H-22 的「启动扫 worktree 目录」未做，见 §4 |

## 2. 关键决定摘要（含代价）

1. **组合根 + `bind()` 解构造环**（I-1）：叶子必须在 `bind` 之后才可用。
2. **posts 每房间写锁**（I-2）、**`reserveFresh` 已存在回合不再 push**（I-5）、**commit 先于 pushFifo**（I-6）：三处都是「单测先红」逼出来的顺序约束；代价是 reserve 后崩溃只能等下次启动 F17。
3. **命令去重放 dispatcher**（I-7）：所有浏览器命令统一 F22；`rooms.post` 本身不再查 `commands` 表。
4. **审批卡带 `callId`**（I-9）、**`RoomCommand` 扩四种 + `turn-finished.state`**（I-4）：契约变更已登记 CONTRACT-CHANGE-REQUESTS。
5. **git 用 `node:child_process`**（I-11）：无 dsh 侧凭证隔离。
6. **dsh-agent 事件订阅用结构化类型**（I-13）：改名不会在编译期暴露。
7. **cli-acp 自写最小 JSON-RPC 客户端、权限必交人、错误两层计数**（S7-1…S7-5）：多维护 ≈250 行协议代码。
8. **`dsh-better-sidebar` 换 0.34.0-alpha.4 并把 peer 范围写成两段**（F-1 / F-2）：dev 依赖精确固定，typecheck 对着真机加载的那份声明；代价是 `.npmrc` 关掉 `auto-install-peers`，防止把 dsh alpha 包从 registry 拉进 checkout。
9. **`useClientState` 的 selector 不得构造新引用**（F-3）：一个 `?? []` 在真机上把整个面板炸成空白（React #185），单测与 HTTP 冒烟都看不见；代价是每个空值都要一个冻结常量。
10. **agent scope 上的可选服务只能经 `scope.get`**（F-4）：`skills` 属性读在真机必抛；单测的假 scope 现在也只经 `get` 暴露服务。
11. **失败回合的重试挂在触发帖上**（F-5）：按 board entry 的 `postId` 找，不再依赖回复帖的 `turnOpId`。
12. **测试不得碰真实 `~/.dsh`**（F-7）：`$DSH_HOME` 对所有 profile 都是 `~/.dsh`，`host-entry` 测试现在把 `DSH_HOME` 指到临时目录；由此发现 token 文件跨 profile 共享（F-8，已知问题）。

终审（`DECISIONS.md`「终审处理 · host / client / V」）：

13. **`turns.settle` 是释放全局预占的唯一入口**（H-9）：回合仍为 `reserved` 时它减一，其余路径（投递成功、启动恢复）各自对称地加一；任何「没投出去」的结局都从它走。代价：每条新路径都要记得 `countAttempt`，否则重试上限会漏计。
14. **CLI 身份来自每次 spawn 铸的独立 token，不来自请求体**（H-12）：一个 bot 的子进程改不了别人的记忆、替不了别人答交接、冒认不了 worker；代价是 `host/cli` 多一张内存登记表（≤ 128，淘汰最旧），以及一条已接受的边界（同 uid 仍可自己读 `cli.json`）。
15. **右栏「Bot 工单」只读、「指定成员」必须手选**（C-1…C-3）：`item.create` / `item.transition` 留在协议里（脚本 / 宿主可用），`client/` 没有发送方；系统帖的「重试交接」「重发」按钮靠结构化的 `Post.notice`。
16. **系统队列满时在有界等待列表上等，不再定时轮询**（H-21，终审补测试）：最多 16 个等待者、按序放行、再多立刻 `RoomQueueFull`；代价见 §4（极端饱和时完成的回合会被结算为失败，可重试）。
17. **终审阶段驳回的三处改动**（V-3 / V-4 / V-5）：worktree 启动扫描、全局 token 的同 uid 边界、给 ask 加 `answered` 状态——都是设计级或动到冻结枚举，留到下一阶段，理由在 `DECISIONS.md`。

## 3. 安装与使用

```sh
pnpm install && pnpm build                              # 1. 构建 lib/index.js（host）+ lib/client.js（browser）
dsh --profile bot-rooms --from-default-profile web --dump-config   # 2. 隔离 profile（web 模板）
dsh plugin --profile bot-rooms add dsh-better-sidebar@0.34.0-alpha.4   # 3. 右栏 tab 的宿主：dsh alpha 通道用 0.34.0-alpha.x，dsh rc.5 用 0.33.x
dsh plugin --profile bot-rooms add "$PWD"               # 4. link 本包（bundles 列表出现 dsh-bot-rooms）
DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open # 5. 启动；打开打印出的 URL，左侧「机器人房间」入口；debug 变量把本插件事件镜像到 stderr
```

不用浏览器：`curl -c jar "<打印的 URL>"` 后 `curl -b jar …/dsh-bot-rooms/api/ping`、`POST …/api/cmd`，见 `docs/verification/smoke-2026-12-11-f/smoke-http.txt`。

cli-acp bot（S7）：bot 的 `agent` 为 `{ kind:'cli-acp', command, args }`（新建 / 编辑 bot 的「后端」选择器里选「外部 CLI agent（ACP）」即可，不必手写 JSON——终审复验 `final-14`、`final-16`）；host 启动时把随机 token 写到 `$DSH_HOME/dsh-bot-rooms/cli.json`（0600）——它是**终端里本机用户**用的全局 token。ACP 子进程拿不到它：每次 spawn 为该进程单独铸一个 token（仅内存、绑定到该 bot 会话或该 dispatch），经环境变量 `DSH_BOT_ROOMS_TOKEN` 注入，连同 `DSH_BOT_ROOMS_CLI_URL` / `DSH_BOT_ROOMS_CLI` 调 `node bin/bot-rooms.mjs <verb> …`（`--help` 列出六动词）；host 按token 反查身份，请求体里的 `--bot-id` / `--dispatch-id` 与身份不符一律 403，所以一个 bot 的进程改不了别人的记忆、替不了别人答交接、冒认不了 worker（终审 H-12）。进程结束 token 即作废。配置 `cliAcp.enabled: false` 关闭该后端。任何支持 ACP v1 的 agent 都可以作为服务端验证握手：`dsh --profile acp`。

## 4. 已知问题（按严重度）

| 严重度 | 问题 | 影响 | 处理 |
|---|---|---|---|
| 中 | dsh-agent **真实回复未跑通**（profile 无模型凭据）；审批桥、模型调用 `bot-rooms_*` 工具、降级提示、三类卡片在真机都未出现 | 冒烟只到 F1 失败路径（dsh-agent 与 cli-acp 两个后端都是：后者在终审复验里到 agent 的 `-32603`） | 配模型后按 `VERIFICATION.md` 未验证 #2–#4 复验 |
| 中 | `$DSH_HOME/dsh-bot-rooms/cli.json` 与 bot 家目录被**所有 dsh profile 共享**（F-8） | 两个 dsh 实例同时装本插件时后启动者覆盖 token 文件；已起的子进程靠 env 不受影响，新起的若只靠配置文件会拿错 | 下一阶段：文件名带 profile 或只经 env 传。终审 H-12 之后 ACP 子进程不再拿到全局 token（各自独立 token），文件共享只影响终端里的本机用户 |
| 低 | 每个子进程的 CLI token 是内存登记：同一 uid 的进程仍可自己读 `~/.dsh/dsh-bot-rooms/cli.json` 拿到全局 token（ADR-13 接受的「泄漏可冒充」边界，终审 H-12 遗留，V-4 驳回） | 需要主动越权读取，不再「无需泄漏即可冒充」 | 终审复验已在真机从插件内部 spawn 过真实的 ACP 进程（`dsh --profile acp`，握手 / 投递 / 失败 / 拆卸都走过）；Claude Code / Codex 装上之后再评估是否把全局 token 也按会话隔离 |
| 低 | worker 结束后 worktree 不自动删除；5.3「扫 worktree 目录」的孤儿清理未做（终审 H-22 遗留，V-3 驳回） | 磁盘上留有 `bot-rooms/<dispatchId>` 分支的 worktree；可能含未提交工作 | 只对「从未跑过 worker」的 dispatch 回滚；清理需人工。扫描需要给 `GitWorktree` 加枚举并决定「孤儿」的定义——删错就是丢用户的工作，留到下一阶段 |
| 中 | 真实 ACP agent（Claude Code / Codex）未装，worker 端到端只对假 agent 验证；dsh-agent 后端不跑 worker | 派工在真机未验 | 安装后按未验证 #7 |
| 低 | 右栏「Bot 工单」曾有新建表单与改状态按钮（违反决定 6）；房间头单成员自动选为「指定成员」（违反决定 7）；提问卡答案跨题混选；系统帖的「重试交接」「重发」没有按钮 | 与产品决定不符 | 已修（终审 C-1…C-4、C-9）。真机复验过：只读概览、手选指定成员、拒发 toast 本地化、后端选择器（`verification/final-*.png`）；提问卡按题作答与两个按钮只有单测（需模型） |
| 低 | 人的回答落盘后 `item.ask.state` 仍是 `open`，工单上的「已答」靠消息流里的提问卡派生（C 遗留，V-5 驳回） | 概览在卡片未加载时显示「在消息流作答」而不是「已答」 | 要改需给 `ASK_STATES` 加值并同步关闭守卫 / 过期判断，下一阶段 |
| 低 | 系统队列的有界等待（H-21）在极端饱和下的代价：执行器被卡住且已有 16 条在等时，新完成的回合的 `turn-finished` 被 `RoomQueueFull` 拒，该回合被结算为 `failed`（原因即该错误，可重试，回复正文丢失） | 只有在执行器长时间卡死时才会出现；不丢回合、不吞错 | 记录；真机上没有触发过。若出现，优先修执行器为什么卡住 |
| 低 | cli-acp：agent 以错误回答（如无凭据的 `-32603`）后子进程不退出，留到 30 min 空闲拆卸（设计如此） | 一个后端健康的 agent 进程会多留最多 30 min；卸载插件时干净拆掉（真机验过） | 真实 agent 跑通后再评估是否在失败时立即拆 |
| 低 | `probeReply` 重启后一律 `unreadable`；不 resume 已有 agent 会话的上下文 | 每次重启在途回合变 `unknown` 需人决；跨重启记忆靠 MEMORY.md | 设计如此（ADR-7），记录 |
| 低 | 泵退避 / ask 超时 / 进度合并等定时器路径未被测试等待；单命令落盘 p50 / p99 未测 | 逻辑靠纯函数单测 | 加假时钟、补基准脚本 |
| 低 | cli-acp：无 `session/list`，存储的 sessionId 失效时回退 `session/new`；空闲拆卸 30 min（设计写 15 min） | 多维护一份协议代码 | 真实 agent 跑通后再评估 |

## 5. 未验证项（是什么 / 为什么 / 怎么验）

| # | 是什么 | 为什么没验 | 怎么验 |
|---|---|---|---|
| 1 | F 与终审复验都没点的 UI：修复后的新建房间表单、工单作答 / 关闭、reveal、移出成员、降级提示、审批 / 提问 / worker 卡片、系统帖上的「重试交接」「重发」按钮、`workerRunning` 灯、better-sidebar tab 内的 toast、betterSidebar 晚激活 | 卡片与两个按钮需要模型或 worker；其余是时间 | 按 `docs/verification/smoke-2026-12-11-v/smoke.txt` 的步骤续写 |
| 2 | 真实模型回复（dsh-agent happy path）与审批桥 | 隔离 profile 无凭据 | 给 profile 配模型，发 `@Alice hello`，跑一个会请求权限的工具 |
| 3 | 真实模型调用 `bot-rooms_*` 工具（名字含 `-` 被当前模型接受、参数 schema 被采用） | 同上 | 配模型后 `@Alice 帮我建个工单并记一下`，查 `items` 表与 `MEMORY.md` |
| 4 | 单命令落盘 p50 / p99；SSE 环形覆盖后的 resync（1025 写） | 未写脚本 | 100 帖 × 受众 1 / 3 / 10 计时；1025 帖 + 一条 `/events` |
| 5 | 真实 json 后端的崩溃 kill 测试 | 单测用 fake-domain | 在真机写一半 `kill -9` dsh 再启动 |
| 6 | Desktop（Electron）profile | 未尝试 | `dsh-desktop` 加同一 bundle |
| 7 | 真实 ACP agent（Claude Code / Codex）三轮对话、权限卡由人应答、worker 经 CLI 回报 | 本机未安装任何 ACP agent。终审复验用 `dsh --profile acp` 作 agent，从插件内部真实 spawn 一次，验到了握手、投递、失败映射与卸载时的拆卸（`docs/verification/smoke-2026-12-11-v/`），仍没有一次回复 | 安装 Claude Code（ACP 模式），建 cli-acp bot（UI 的后端选择器已可用），发三轮 `@`，触发一次请求权限的命令，派一次 worker |
| 8 | dsh rc.5 + `dsh-better-sidebar` 0.33.x 这条组合 | 本机只有 dsh alpha 通道 | 在 rc.5 的 dsh 上按第 3 节安装复验 Q3 / Q4 |
| 9 | 终审 client 修复里只有类型检查与纯函数 / host 路径测试的三处：提问卡按题作答（C-4）、系统帖的「重试交接」「重发」按钮（C-9）、`workerRunning` 灯（C-11） | 都要模型 / worker 才能在真机出现 | 配模型后：让 bot `ask` 两个单选 + 一个多选的题并逐题作答；让一次交接超时后点「重试交接」；派一个 worker 看 BotLight 变绿 |

承诺：`VERIFICATION.md` 中每一条 ✅ 都对应一次真实执行输出（命令行结果，或 `docs/verification/` 下的记录与 `verification/` 下的截图）；⚠️ / ❌ 如实标注，没有把「写了代码」记成「验证过」。
