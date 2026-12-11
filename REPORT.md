# REPORT · dsh-bot-rooms

> 2026-12-11. 状态来源：`VERIFICATION.md`（每条 ✅ 对应一次真实执行）、`DECISIONS.md`「Integration + F」节、`docs/verification/smoke-2026-12-09/`。
> 背景：并行开发只跑完了 S0 + A1（domain）+ A2（storage）+ A3（api 骨架 + client 底座）；集成 agent 因限流未运行，对抗审查意见为空。F 这一步承担了集成 + S1–S8 的实现 + 复验。

## 1. 完成度总表

图例：✅ 实现并有执行证据 ｜ ⚠️ 实现但证据不完整 / 未在真机点过 ｜ ❌ 未做或未验证

| 切片 | 验收项 | 状态 | 证据 |
|---|---|---|---|
| **S0 脚手架** | 包可构建、类型检查、测试；lazy-CJS 格式 | ✅ | `pnpm build && pnpm typecheck && pnpm test`（201 pass）；`tests/scaffold/*` |
| | Q1 安装进隔离 profile、`--dump-config` 出现 `# == dsh-bot-rooms` | ✅ | 冒烟（I-18 步骤） |
| | Q2 浏览器侧 SSE（HttpOnly cookie 下 fetch 流）：ping 帧、`Last-Event-ID` 重放、epoch 不符 resync | ✅ | `smoke-http.txt` §3–5, §13–14 |
| | Q3 / Q4 面板、右栏两 tab、betterSidebar 晚激活 | ❌ | better-sidebar 0.33.0 在本机 dsh 上 import 失败（F23 静默） |
| | Q5 域名 `dsh_bot_rooms` 能打开 | ✅ | `smoke-http.txt` §12 |
| | 浏览器 bundle 被页面加载 | ✅ | combo 路由 200，含 `botRooms` / `dsh-bot-rooms:items`（`smoke-http.txt` §6） |
| **S1 存储 + 家目录** | 十张表、分块、命令去重、崩溃恢复（单测） | ✅ | `tests/storage/*` |
| | 真机：家目录 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`、per-record 文件 | ✅ | `smoke-http.txt` §12 |
| | Bot CRUD、I9、MEMORY 串行队列 + 幂等 + 上限、SOUL 上限、导入 | ✅ | `tests/bots/bots.test.ts` |
| | `bot-rooms_memory_write` 工具、bot 编辑页在真机 | ❌ / ⚠️ | 无 `host/tools`；编辑页已写未点 |
| **S2 房间 / 帖子 / @ / 补课** | 受众规则三条拒发、并行 @（决定 10）、槽位（I2）、降级（决定 11）、全局上限（I17）、重启重放（F17 / F18） | ✅ | `tests/app/post-flow.test.ts` ×7 |
| | seq 单调、第 201 帖开新块 | ✅ | `tests/posts/posts.test.ts` |
| | dsh-agent 适配器：`agents.create` 在 bundle scope 可用，回合跑通到 F1 失败路径 | ⚠️ | `smoke-http.txt` §10–11（profile 无模型凭据，未产生真实回复） |
| | 审批桥、`bot-rooms_*` 工具、落盘 p99 | ❌ / ⚠️ | 未验证 / 未做 / 未测 |
| **S3 主面板 + 消息流** | 全局 `/state`、房间快照、SSE 缺号重拉、F22 去重、HTTP 错误信封 | ✅ | `tests/client-infra/*`、`tests/api/routes.test.ts`、`smoke-http.txt` §7–11 |
| | 三栏、房间头（模式切换 + 降级提示一次）、「将唤醒谁」、@ 补全、消息流、思考中、卡片、重试、toast | ⚠️ | 代码在 `client/panel` `client/stream` `client/cards` `client/editor`；bundle 已被服务；**未在浏览器点过** |
| | 三条拒发在 UI 可见 | ❌ | 同上 |
| **S4 交接** | 一帖一交、重跑幂等、拒绝回流、深度、F34 启动补算 | ✅ | `tests/handoff/handoff.test.ts` ×3 |
| | `bot-rooms_handoff_reply` 工具 | ❌ | 无 `host/tools` |
| **S5 工单 + 提问卡** | 唤醒泵、I7、ask 写卡 / 回答 / 过期（F27）、I15 | ✅ | `tests/items/items.test.ts` ×3、`tests/protocol/*` |
| | 泵退避 30/60/120 s 与 ask 30 s 超时 | ⚠️ | 纯函数有单测，定时器未被等待 |
| | 关闭守卫带活 worker、`bot-rooms_item_*` 工具 | ⚠️ / ❌ | — |
| **S6 派 worker** | dispatch + git 适配器 | ⚠️ | 代码，无测试、无 worker 后端 |
| **S7 CLI(ACP) + 审批卡** | `host/approval`（待决表、白名单、F9） | ⚠️ | 代码；端到端未跑 |
| | `backends/cli-acp`、`host/cli` + token 路由、人设拼入 | ❌ | 未实现 |
| **S8 成员 tab + 导入** | 成员行 / 房间默认 / reveal / 增删成员（代码）；导入 SOUL / MEMORY / skill（单测） | ⚠️ / ✅ | `tests/bots/bots.test.ts` #3；UI 未点 |
| | I21「设默认路径后 bots 表无写事件」单测、`skills-home` | ⚠️ / ❌ | — |

## 2. 关键决定摘要（含代价）

1. **组合根 + `bind()` 解构造环**（I-1）：turns 构造时就要 rooms 的 `enqueueSystem`，rooms 又要 turns → rooms 后绑定叶子。代价：叶子必须在 `bind` 之后才可用， forgetting it throws InternalError。
2. **posts 每房间写锁**（I-2）：域写链「先落盘后改内存」让并发 `append` 算出同一 seq。代价：房间内 append 串行化（本就如此）。
3. **`reserveFresh`：已存在的回合不再 push**（I-5）：否则重跑 handoff-eval 双重计数全局预占。代价：reserve 后崩溃的「已 reserved 未 push」回合只能等下次启动 F17。
4. **commit 先于 pushFifo**（I-6）：目标回合消息体依赖 mails 表。代价：mails 写失败时目标不投递，由重试 / 启动补算。
5. **命令去重放 dispatcher**（I-7）：所有浏览器命令统一 F22。代价：`rooms.post` 本身不再查 `commands`（与 Facade 注释不同，已记录）。
6. **审批卡带 `callId`、`ApprovalFacade.annotate`**（I-9）：冻结的 `ApprovalMeta` 缺 roomId / toolName。代价：协议 / 持久化各加一个可选字段。
7. **`RoomCommand` 扩四种 + `turn-finished.state`**（I-4）：写帖只能由执行器做。代价：契约变更（已登记 CONTRACT-CHANGE-REQUESTS）。
8. **git 用 `node:child_process`**（I-11）：一次性命令不值得接 subprocess 服务。代价：无 dsh 侧凭证隔离。
9. **dsh-agent 事件订阅用结构化类型**（I-13）：`link:` + `preserveSymlinks` 下 `Events` 增强不可见。代价：签名靠源码核对，改名不会在编译期暴露。
10. **真机只能验证到 F23 为止**（I-18）：better-sidebar 与本机 dsh 不兼容，client 半区静默。代价：UI 层全部 ⚠️/❌；这不是插件缺陷但阻塞了 S3 / S8 的真机验收。

## 3. 安装与使用

```sh
pnpm install && pnpm build                              # 1. 构建 lib/index.js（host）+ lib/client.js（browser）
dsh --profile bot-rooms --from-default-profile web --dump-config && dsh plugin --profile bot-rooms add "$PWD"   # 2. 隔离 profile（web 模板）并 link 本包
dsh --profile bot-rooms --no-open                       # 3. 启动；打开打印出的 URL，左侧「机器人房间」入口（需要 dsh 能加载 dsh-better-sidebar）
```

命令行冒烟（无浏览器）：`curl -c jar "<打印的 URL>"` 后 `curl -b jar …/dsh-bot-rooms/api/ping`、`POST …/api/cmd`，见 `docs/verification/smoke-2026-12-09/smoke-http.txt`。

## 4. 已知问题（按严重度）

| 严重度 | 问题 | 影响 | 处理 |
|---|---|---|---|
| 高 | `host/tools`（`bot-rooms_*` 工具）与 `backends/cli-acp` / `host/cli` 未实现 | 模型侧无法改工单 / 回答交接 / 回写记忆 / 派 worker；ACP 后端不可用（这类 bot 回合直接 `BackendUnavailable`） | 下一个切片：S7 + tools |
| 高 | 真机 UI 未验证：`dsh-better-sidebar` 0.33.0 在 dsh 0.2.3-alpha.4 上 import 失败（`./surface` 未导出；vendored 副本缺 `ws`） | 面板在真机上根本不出现（F23 静默） | 等 better-sidebar 适配当前 dsh，或在能加载它的 dsh 版本上复验 |
| 中 | dsh-agent 真实回复未跑通（profile 无模型凭据） | 冒烟只到 F1 失败路径 | 配模型后复验 |
| 中 | `probeReply` 重启后一律 `unreadable` | 每次重启时正在运行的回合都变 `unknown` + 系统帖，需人决 | 读 sessionPersistence 日志（设计 3.5） |
| 中 | 不 resume 已有 agent 会话的上下文：`resume` 只在 `backends` 表有记录时尝试，且 dsh 侧 `sessionPersistence` 必须存在 | bot 跨重启记忆靠 MEMORY.md，不靠会话历史 | 设计如此（ADR-7），记录 |
| 低 | `host/dispatch` 无测试、无 worker 后端 | 派工功能不可用 | S6 |
| 低 | `bot-rooms.plugin.loaded` info 日志在 web profile 默认级别看不到 | 只能靠路由 / bundle 证明加载 | 调日志级别 |
| 低 | 系统队列满时轮询等待 25 ms | 背压粒度粗 | 改为条件变量 |
| 低 | 进度合并 / ask 30 s 超时 / 泵退避等定时器路径未被测试等待 | 逻辑靠纯函数单测 | 加假时钟 |

## 5. 未验证项（是什么 / 为什么 / 怎么验）

| # | 是什么 | 为什么没验 | 怎么验 |
|---|---|---|---|
| 1 | 浏览器面板全部交互（新建 bot / 房间、发帖、「将唤醒谁」、模式切换、卡片、编辑页、成员 tab reveal） | better-sidebar 在本机 dsh 上不可加载（F23） | 在能加载 better-sidebar 的 dsh 上打开 web UI，按 `VERIFICATION.md` 「Not verified」#1 点一遍并截图 |
| 2 | 真实模型回复（dsh-agent happy path）与审批桥 | 隔离 profile 无凭据 | 给 profile 配模型，发 `@Alice hello`，跑一个会请求权限的工具 |
| 3 | 单命令落盘 p50 / p99（设计 1.4 要求 S2 实测校正） | 未写基准脚本 | 100 帖 × 受众 1 / 3 / 10 计时 |
| 4 | SSE 环形覆盖后的 resync（1025 写） | 量大未做 | 脚本写 1025 帖并保持一条 `/events` 连接 |
| 5 | 真实 json 后端的崩溃 kill 测试 | 单测用 fake-domain | 在真机写一半 `kill -9` dsh 再启动 |
| 6 | Desktop（Electron）profile | 未尝试 | `dsh-desktop` 加同一 bundle |
| 7 | `dsh-bot-rooms` info 日志 | 默认级别 | 提高日志级别 |

承诺：`VERIFICATION.md` 中每一条 ✅ 都对应一次真实执行输出（命令行结果或 `docs/verification/smoke-2026-12-09/` 下的记录）；⚠️ / ❌ 如实标注，没有把「写了代码」记成「验证过」。
