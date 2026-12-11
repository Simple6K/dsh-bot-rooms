# REPORT · dsh-bot-rooms

> 2026-12-11，F 终稿。状态来源：`VERIFICATION.md`（每条 ✅ 对应一次真实执行）、`DECISIONS.md`（I-1…I-18、T1、S7、F-1…F-11）、`docs/verification/smoke-2026-12-09/`、`docs/verification/smoke-2026-12-11-acp-handshake.txt`、`docs/verification/smoke-2026-12-11-f/`（F 复验，截图在 `verification/`）。
> 环境事实：本机 dsh `0.2.3-alpha.4`（alpha 通道）。`dsh-better-sidebar` 要用 **0.34.0-alpha.x**（`engines.dsh >=0.2.3-alpha.4`，与 dsh alpha 通道配套）或在 dsh rc.5 上用 **0.33.x**；0.33.0 在本机 import 失败，之前因此整个浏览器半区静默（F23）。隔离 profile 无模型凭据，dsh 后端只能验到 **F1 失败路径**（会话开、工具注册、技能挂载、投递、无文本回复 → 回合失败）。

## 1. 完成度总表

图例：✅ 实现并有执行证据 ｜ ⚠️ 实现但证据不完整 / 真机未点 ｜ ❌ 未做或未验证

| 切片 | 验收项 | 状态 | 证据 |
|---|---|---|---|
| **S0 脚手架** | 包可构建、类型检查、测试；lazy-CJS 格式 | ✅ | `pnpm build`（host 312 kB ESM / client 157 kB lazy-CJS）、`pnpm typecheck` 0 错、`pnpm test` 318/318；`tests/scaffold/*` ×11 |
| | Q1 安装进隔离 profile、`--dump-config` 出现 `# == dsh-bot-rooms` | ✅ | I-18；profile `package.json` 的 bundles 含 `dsh-bot-rooms` + `dsh-better-sidebar@0.34.0-alpha.4` |
| | Q2 浏览器侧 SSE（HttpOnly cookie 下 fetch 流）：ping 帧、`Last-Event-ID` 重放、epoch 不符 resync | ✅ | `smoke-2026-12-09/smoke-http.txt` §3–5, §13–14；F 复验 §5 |
| | Q3 / Q4 面板、右栏两 tab、betterSidebar 晚激活 | ✅ / ⚠️ | F 复验：`verification/smoke-1a` `1b` `5a` `5b`（面板三栏、右栏「Bot 工单 / 成员」）；晚激活仅单测 `tests/client-infra/*` |
| | Q5 域名 `dsh_bot_rooms` 能打开 | ✅ | `~/.dsh/storages/dsh_bot_rooms/{backends,bots,commands,posts,rooms,turns}`（F 复验 §7） |
| | 浏览器 bundle 被页面加载 | ✅ | combo 路由 200（含 `dsh-better-sidebar/client.js` 与 `dsh-bot-rooms/client.js`，F 复验 §6） |
| **S1 存储 + 家目录** | 十张表、分块、命令去重、崩溃恢复（单测） | ✅ | `tests/storage/*` ×32 |
| | 真机：家目录 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/{MEMORY.md,SOUL.md,skills}`、per-record 文件 | ✅ | F 复验 §7 |
| | Bot CRUD、I9、MEMORY 串行队列 + 幂等 + 上限、SOUL 上限、导入 | ✅ | `tests/bots/bots.test.ts` ×4 |
| | `bot-rooms_memory_write` 注册进 agent scope | ✅ / ❌ | 真机 `tools.registered {count:12}`（§9）；模型实际调用未验（无凭据） |
| **S2 房间 / 帖子 / @ / 补课** | 受众规则三条拒发、并行 @（决定 10）、槽位（I2）、降级（决定 11）、全局上限（I17）、重启重放（F17 / F18） | ✅ | `tests/app/post-flow.test.ts` ×7；真机：开头无效 @ 的提示 + toast（`smoke-3a`） |
| | seq 单调、第 201 帖开新块 | ✅ | `tests/posts/posts.test.ts` |
| | dsh-agent 适配器：`agents.create` 在 bundle scope 可用，回合跑通到 F1 失败路径 | ✅ / ❌ | F 复验 §9–§10（修复了「skills without inject」回归，F-4）；真实回复 ❌（profile 无模型凭据） |
| | 审批桥、`bot-rooms_*` 工具（12 bot + 3 worker，经 `ToolRegistrar`）、落盘 p99 | ❌ / ✅ / ⚠️ | 审批桥需模型 / `tests/tools/*` ×40 + 真机注册 / 未测 |
| **S3 主面板 + 消息流** | 全局 `/state`、房间快照、SSE 缺号重拉、F22 去重、HTTP 错误信封 | ✅ | `tests/client-infra/*` ×57、`tests/api/routes.test.ts`、两次冒烟 |
| | 三栏、房间头（模式切换 + 降级提示一次）、「将唤醒谁」、@ 补全、消息流、思考中、卡片、重试、toast | ✅ / ⚠️ | F 复验真机点过：开房、@ 补全、提示、模式切换、失败回合重试（F-5 修复后）、成员 tab、编辑 tab（`smoke-2b`…`5b`）；降级提示与三类卡片 ⚠️ |
| | 三条拒发在 UI 可见 | ⚠️ | 开头无效 @ 已点；代码块内 @、同名歧义仅单测 |
| **S4 交接** | 一帖一交、重跑幂等、拒绝回流、深度、F34 启动补算 | ✅ | `tests/handoff/handoff.test.ts` ×3 |
| | `bot-rooms_handoff_reply` 工具 | ✅ | `tests/tools/bot-tools.test.ts`、`tests/tools/integration.test.ts` #2、真机注册 |
| **S5 工单 + 提问卡** | 唤醒泵、I7、ask 写卡 / 回答 / 过期（F27）、I15 | ✅ | `tests/items/items.test.ts` ×3、`tests/protocol/*` |
| | 泵退避 30/60/120 s 与 ask 30 s 超时 | ⚠️ | 纯函数有单测，定时器未被等待 |
| | 关闭守卫带活 worker、`bot-rooms_item_*` 工具 | ✅ | `tests/tools/bot-tools.test.ts`、`tests/dispatch/worker-flow.test.ts`（关闭守卫随 S6 链一起跑） |
| **S6 派 worker** | dispatch + git 适配器；`bot-rooms_worker_done` / `worker_shell`（仅 worker scope） | ✅ | `tests/dispatch/*` ×21、`tests/tools/worker-tools.test.ts` ×6 |
| | 端到端：真 git 仓库 → worktree → cli-acp worker 经随包 CLI 回报 → 卡片 / 工单 / 唤醒 | ✅ / ❌ | `tests/dispatch/worker-flow.test.ts`（假 ACP agent）；真实 agent / dsh-agent worker ❌ |
| **S7 CLI(ACP) + 审批卡** | `host/approval`：审批卡闭环、F9 取消、「总是允许」白名单 | ✅ | `tests/cli-acp/approval-loop.test.ts` ×4 |
| | `backends/cli-acp`：自写 JSON-RPC、握手、三轮对话、流、取消、F5 / F6a、错误预算、空闲拆卸、worker | ✅ | `tests/cli-acp/jsonrpc.test.ts` ×7、`cli-acp.test.ts`；真机 `dsh --profile acp` 握手 + `-32603` 映射 + exit 0 |
| | `host/cli` + token 路由 + `bin/bot-rooms.mjs` | ✅ | `tests/cli-acp/cli-routes.test.ts`；真机 `/cli/*` 无 token → 401、`cli.json` 0600（F 复验 §3, §7） |
| | 配置 `cliAcp.enabled=false` → bot 标「后端不可用」 | ✅ | `tests/cli-acp/approval-loop.test.ts` #4 |
| | 真机 Claude Code 三轮 + CLI 回报 | ❌ | 本机无 Claude Code / Codex；未验证项 #7 |
| **S8 成员 tab + 导入** | 成员行 / 房间默认 / reveal / 增删成员 | ⚠️ | F 复验渲染正确（`smoke-4a`，修了按钮挤压 F-6）；设默认 / reveal / 增删未点 |
| | 导入 SOUL / MEMORY / skill（单测）；`backends/skills-home` | ✅ | `tests/bots/bots.test.ts` #3、`tests/backends/skills-home.test.ts` ×7；真机 `skills.mounted`（§9） |
| | I21「设默认路径后 bots 表无写事件」单测 | ⚠️ | 无专门用例 |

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

## 3. 安装与使用

```sh
pnpm install && pnpm build                              # 1. 构建 lib/index.js（host）+ lib/client.js（browser）
dsh --profile bot-rooms --from-default-profile web --dump-config   # 2. 隔离 profile（web 模板）
dsh plugin --profile bot-rooms add dsh-better-sidebar@0.34.0-alpha.4   # 3. 右栏 tab 的宿主：dsh alpha 通道用 0.34.0-alpha.x，dsh rc.5 用 0.33.x
dsh plugin --profile bot-rooms add "$PWD"               # 4. link 本包（bundles 列表出现 dsh-bot-rooms）
DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open # 5. 启动；打开打印出的 URL，左侧「机器人房间」入口；debug 变量把本插件事件镜像到 stderr
```

不用浏览器：`curl -c jar "<打印的 URL>"` 后 `curl -b jar …/dsh-bot-rooms/api/ping`、`POST …/api/cmd`，见 `docs/verification/smoke-2026-12-11-f/smoke-http.txt`。

cli-acp bot（S7）：bot 的 `agent` 为 `{ kind:'cli-acp', command, args }`；host 启动时把随机 token 写到 `$DSH_HOME/dsh-bot-rooms/cli.json`（0600），子进程经环境变量 `DSH_BOT_ROOMS_TOKEN` / `DSH_BOT_ROOMS_CLI_URL` / `DSH_BOT_ROOMS_CLI` 调 `node bin/bot-rooms.mjs <verb> …`（`--help` 列出六动词）。配置 `cliAcp.enabled: false` 关闭该后端。任何支持 ACP v1 的 agent 都可以作为服务端验证握手：`dsh --profile acp`。

## 4. 已知问题（按严重度）

| 严重度 | 问题 | 影响 | 处理 |
|---|---|---|---|
| 中 | dsh-agent **真实回复未跑通**（profile 无模型凭据）；审批桥、模型调用 `bot-rooms_*` 工具、降级提示、三类卡片在真机都未出现 | 冒烟只到 F1 失败路径 | 配模型后按 `VERIFICATION.md` 未验证 #2–#4 复验 |
| 中 | `$DSH_HOME/dsh-bot-rooms/cli.json` 与 bot 家目录被**所有 dsh profile 共享**（F-8） | 两个 dsh 实例同时装本插件时后启动者覆盖 token 文件；已起的子进程靠 env 不受影响，新起的若只靠配置文件会拿错 | 下一阶段：文件名带 profile 或只经 env 传 |
| 中 | 真实 ACP agent（Claude Code / Codex）未装，worker 端到端只对假 agent 验证；dsh-agent 后端不跑 worker | 派工在真机未验 | 安装后按未验证 #7 |
| 低 | 拒发 toast 显示宿主原始文案（`MentionInvalid: @ at 0`），不是本地化句子 | 可见但不友好 | `runCommand` 按 code 查字典 |
| 低 | `probeReply` 重启后一律 `unreadable`；不 resume 已有 agent 会话的上下文 | 每次重启在途回合变 `unknown` 需人决；跨重启记忆靠 MEMORY.md | 设计如此（ADR-7），记录 |
| 低 | 泵退避 / ask 超时 / 进度合并等定时器路径未被测试等待；单命令落盘 p50 / p99 未测 | 逻辑靠纯函数单测 | 加假时钟、补基准脚本 |
| 低 | cli-acp：无 `session/list`，存储的 sessionId 失效时回退 `session/new`；空闲拆卸 30 min（设计写 15 min） | 多维护一份协议代码 | 真实 agent 跑通后再评估 |

## 5. 未验证项（是什么 / 为什么 / 怎么验）

| # | 是什么 | 为什么没验 | 怎么验 |
|---|---|---|---|
| 1 | F 会话没点的 UI：修复后的新建 bot / 房间表单、工单建 / 答 / 关、reveal、设 / 清房间默认、增删成员、降级提示、审批 / 提问 / worker 卡片、betterSidebar 晚激活 | 卡片需要模型或 worker；其余是时间 | 按 `smoke-http.txt` §8 的步骤续写 |
| 2 | 真实模型回复（dsh-agent happy path）与审批桥 | 隔离 profile 无凭据 | 给 profile 配模型，发 `@Alice hello`，跑一个会请求权限的工具 |
| 3 | 真实模型调用 `bot-rooms_*` 工具（名字含 `-` 被当前模型接受、参数 schema 被采用） | 同上 | 配模型后 `@Alice 帮我建个工单并记一下`，查 `items` 表与 `MEMORY.md` |
| 4 | 单命令落盘 p50 / p99；SSE 环形覆盖后的 resync（1025 写） | 未写脚本 | 100 帖 × 受众 1 / 3 / 10 计时；1025 帖 + 一条 `/events` |
| 5 | 真实 json 后端的崩溃 kill 测试 | 单测用 fake-domain | 在真机写一半 `kill -9` dsh 再启动 |
| 6 | Desktop（Electron）profile | 未尝试 | `dsh-desktop` 加同一 bundle |
| 7 | 真实 ACP agent（Claude Code / Codex）三轮对话、权限卡由人应答、worker 经 CLI 回报 | 本机未安装任何 ACP agent | 安装 Claude Code（ACP 模式），建 cli-acp bot，发三轮 `@`，派一次 worker |
| 8 | dsh rc.5 + `dsh-better-sidebar` 0.33.x 这条组合 | 本机只有 dsh alpha 通道 | 在 rc.5 的 dsh 上按第 3 节安装复验 Q3 / Q4 |

承诺：`VERIFICATION.md` 中每一条 ✅ 都对应一次真实执行输出（命令行结果，或 `docs/verification/` 下的记录与 `verification/` 下的截图）；⚠️ / ❌ 如实标注，没有把「写了代码」记成「验证过」。
