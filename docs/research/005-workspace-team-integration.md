# 调研 005 · 本地 Workspace Team 接入调研

> 位置：`docs/research/`（2026-12-27 自 `docs/arch/` 挪来，#25 用户决定）。编号 005–007 是它们曾占用的设计编号，挪走后设计编号也**不复用**（下一个设计从 008 起，已有 008–014）。

> 状态：**调研完成，未实现**（2026-12-16）。取证来自本机安装包与运行态；行号以 2026-12-16 的文件为准。
> 结论先行：**Workspace Team 有可用的「内嵌 agent CLI」**（`workspace-team-agent`，即 Codex CLI 0.148.0），**但客户端本体的本地服务不对外公开**（全部要每次启动的 capability / bearer token）。bot-rooms 应把它当作一个新的**外部 CLI kind** 接入，推荐走 `workspace-team-agent app-server --listen stdio://` 的 JSON-RPC 子进程；**不要**直连正在运行的客户端端口。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🧭 对象 | **Workspace Team** = `/Applications/Workspace Team.app`（Midea，v1.1.3，`com.midea.workspace.team`）；不是 orca。orca 是另一个开源项目（`stablyai/orca`），本机在 `机器人聚集地/orca`，只作参照 |
| 🧱 组成 | Tauri 客户端 `workspace-team` + Rust 本地服务 `workspace-team-service`（0.1.0）+ 内嵌 Codex CLI `workspace-team-agent`（codex-cli 0.148.0） |
| 🔎 有 CLI 吗 | **有，但只在安装包内**：`Contents/MacOS/workspace-team-agent`，支持 `exec --json`、`app-server`（stdio/unix/ws）、`mcp-server`、`remote-control`；**不在 PATH 上**，客户端本体没有独立 CLI |
| 🔌 客户端能直接接吗 | **不能直接当外部 API 用**：网关/agent app-server/浏览器自动化端口都要求私有凭据（401）；配置里只有端口，没有 token；没有 Orca 式 `orca-runtime.json` 发现文件 |
| ✅ 推荐 | bot-rooms 新增外部 kind **`workspace-team`** + 新 adapter，子进程跑内嵌 `workspace-team-agent app-server --listen stdio://`，走 Codex app-server JSON-RPC；客户端零改动 |
| ⛔ 唯一阻塞项 | 内嵌 agent 要能被**外部进程**启动并拿到模型凭据：生效的 `CODEX_HOME` + `WORKSPACE_GATEWAY_RUNTIME_TOKEN`（后者目前由桌面客户端注入，未见官方分发方式）。需要 Workspace Team 侧给一个外部运行契约 |
| ⚠️ 安全 | `shared/config.toml` 里有 MCP 凭据/密钥；**不得复制进仓库、日志或文档**。本文只引用行号与结构，不引用值 |

## 1. 三个问题的明确答案

| # | 问题 | 答案 |
|---|---|---|
| 1 | 本地 Workspace Team 有 CLI 吗？ | **有 agent CLI，没有客户端 CLI。** `workspace-team-agent` 是内嵌的 Codex CLI 0.148.0，`exec --json`、`app-server`、`mcp-server`、`remote-control` 都可用；但它只在 `.app` 的 `Contents/MacOS` 里，PATH 上没有 `codex`/`workspace-team`。`workspace-team-service` 也有少量运维子命令（`workspace-token`、`sse-proxy`、`mcp-*`），不是给外部用的控制 CLI |
| 2 | 客户端支持被外部接入吗？ | **当前版本不支持外部直接接入运行实例。** 网关 `127.0.0.1:62974` 除 `/auth/status` 外全部 401，且二进制与 `--help` 明确要求 `--desktop-stdio` + 父进程私有 bootstrap pipe；agent app-server 的 WebSocket 要 bearer token（401 `missing websocket bearer token`）；浏览器自动化端口要 native browser automation capability。**它的扩展方式是插件/MCP/技能**（在客户端内部加载），不是外部 RPC。结论：**客户端零改动接不了；走内嵌 CLI 子进程可以接** |
| 3 | 怎么接 bot-rooms？ | 见 §4：**方案 A（推荐）** 新 kind + `backends/workspace-team`，stdio JSON-RPC；**方案 B（不可行）** 直连客户端已有端口；**方案 C（反向、辅助）** 把 bot-rooms CLI 包成 Workspace Team 插件/MCP。推荐 A，前置是 Workspace Team 提供外部启动凭据契约 |

## 2. 取证：本机安装与运行态

### 2.1 安装包

| 事实 | 证据 |
|---|---|
| App：`Workspace Team.app`，bundle id `com.midea.workspace.team`，短版本 `1.1.3`，URL scheme `workspace-team-prd` | `/Applications/Workspace Team.app/Contents/Info.plist`（`plutil -p` 输出；转 XML 后 `CFBundleIdentifier` 在第 15-16 行附近、`CFBundleShortVersionString` 第 27-28 行、scheme 第 35-38 行） |
| 三个可执行文件：`workspace-team`（GUI 壳）、`workspace-team-service`（本地服务，Rust）、`workspace-team-agent`（Codex CLI） | `ls -la "/Applications/Workspace Team.app/Contents/MacOS"`：`workspace-team`、`workspace-team-service`、`workspace-team-agent` 均为 arm64 Mach-O |
| 版本：service `0.1.0`；agent `codex-cli 0.148.0` | `workspace-team-service --version`；`workspace-team-agent --version`（输出 `codex-cli 0.148.0`） |
| 带 Node 运行时、Python 运行时、浏览器集成脚本、checkpoint worker、drawio/文档渲染工具 | `/Applications/Workspace Team.app/Contents/Resources/{node-runtime,python-runtime,browser-integration,checkpoint-worker,tools}/`；`Resources/tools/*/manifest.json` |
| 没有 Workspace Team 源码在这个工作区 | `ls /Users/<user>/Desktop/个人/机器人聚集地` 只有 `dsh-bot-rooms/`、`dsh-bot-rooms-private/`、`dsh-bot-rooms-quote/`、`dsh-bots-插件设计/`、`orca/`、`orca-learning/`；没有 `workspace-team` 源码目录。因此本文对 Workspace Team 的证据是安装包/运行态，不是源码行号 |
| PATH 上没有它的 CLI | `command -v codex workspace-team workspace-team-service` 均无；`/opt/homebrew/bin`、`/usr/local/bin`、`~/.local/bin` 下没有 `workspace-team*`；只有 `~/.local/bin/ccb-dev`。`workspace-team-agent` 启动时还打印 “could not create PATH aliases: Operation not permitted”（本沙箱内） |
| `~/.codex/config.toml` 不存在；生效配置在客户端数据目录 | `ls ~/.codex` 只有 `tmp/`；`workspace-team-service --help` 表明 `--data-root` 默认在客户端数据根；实际生成文件是 `~/Library/Application Support/com.midea.workspace.team/shared/config.toml` |

### 2.2 数据根与角色 agent

- 数据根：`~/Library/Application Support/com.midea.workspace.team/`（日志在其 `logs/`，最新为 `gateway.2026-12-16.log`）。
- 四个角色目录：`agents/{product,design,development,testing}/`，每个目录各自有 `config.toml`、`sessions/`、`state_5.sqlite`、`logs_2.sqlite` 等（`ls` 观察到）。说明客户端是「每角色一个 CODEX_HOME」的形态，而不是一个共享 HOME。
- 用户插件目录 `shared/plugins/user/` 未发现插件条目（只有一个 `.agents` 目录）；内置插件在 `shared/plugins/.system/`（`config-manage`、`pdf`、`presentations`、`browser-automation` 等）。

### 2.3 运行中的监听端口（一次实测：`lsof -nP -iTCP -sTCP:LISTEN -Fpcn`）

| 地址 | 进程 | 探测结果 | 含义 |
|---|---|---|---|
| `127.0.0.1:62973` | `workspace-team`（GUI 主进程） | `/readyz` → 404 `Not found`，`Server: tiny-http` | Tauri 本机桥/内部服务，未证实是集成面 |
| `127.0.0.1:62972` | `workspace-team` | `/readyz` → 401，正文 `invalid or missing native browser automation capability` | 浏览器自动化端口，capability 保护 |
| `127.0.0.1:62974` | `workspace-team-service` | `/readyz`、`/runtime/status`、`/agents`、`/mcp-servers/configs`、`/auth/workspace/token`、`/codex/app-server`、`/plugins`、`/openai-proxy/workspace/v1/models` 全部 401；仅 `/auth/status` → 200 `{"id":"lizk172","signedIn":true}` | 本地网关（gateway）；除登录状态外全部要 token |
| `127.0.0.1:63018/63053/63060` | `workspace-team-agent`（3 个） | `/readyz` → 200；WebSocket 升级（`/` 与 `/ws` 都试）→ 401 `missing websocket bearer token` | 正在运行的 agent app-server；动态端口，需 bearer token |

端口是**每次启动动态分配**的：`lsof` 看到的 62974/63018 等只代表当时那一次启动；生成配置把它写进 `base_url`，但只写端口，不写访问 token。

### 2.4 生效配置 `shared/config.toml`（只引结构，不引值）

| 行号 | 内容（结构） | 意义 |
|---|---|---|
| `:1` | 注释：`Generated by workspace-team-service. Do not store unrelated Codex settings here.` | 文件由服务生成，不是用户手写配置；不要拿它当稳定公共配置 |
| `:2` | `model_provider = "workspace"` | 模型走客户端网关 |
| `:6-14` | `[features]`、`[features.multi_agent_v2] enabled = true`（含 `spawn_agent` / `followup_task` / `send_message` 提示词） | agent 内部支持多子代理团队；文件也解释了“4 个并发槽位、共享目录” |
| `:16-22` | `[permissions.workspace-network]`、`mode = "full"`、`enabled = true` | 工作区权限配置 |
| `:24-32` | `[model_providers."workspace"]`、`:26 base_url = "http://127.0.0.1:<动态端口>/openai-proxy/workspace/v1"`、`:27 wire_api = "responses"`、`:29 env_http_headers = { "x-workspace-gateway-token" = "WORKSPACE_GATEWAY_RUNTIME_TOKEN" }` | **模型请求要网关 token**，token 从环境变量读；配置里没有 token 值 |
| `:34-37` | `[model_providers."workspace".auth]`、`:35 command = ".../workspace-team-service"`、`:36 args = [..., "workspace-token", "--env", "prd"]` | 模型鉴权由 service 的 `workspace-token` 子命令取；这是 workspace 登录 token ≠ 网关运行时 token |
| `:40-57` | `[mcp_servers."online_doc"]`、`["domain_knowledge"]`、`["mip_meeting"]`，`default_tools_approval_mode = "approve"` | Workspace Team 的 agent 自带 MCP 工具；配置里带凭据，**不可复制进仓库** |
| `:59-65` | `[marketplaces.user]` / `[marketplaces.builtin]` 指向 `shared/plugins/user` 与 `shared/plugins/.system` | 插件市场=本地目录；插件能力见 §3.2 |

### 2.5 已确认缺失的外部发现手段

- 数据根与配置目录内**没有**类似 Orca 的 runtime metadata 文件（Orca 是 `orca-runtime.json`，见 §3.3）；只有 `config.toml` 把网关端口写进了 `base_url`。
- 网关需要桌面客户端经**私有 stdin 管道**传的 capability；`workspace-team-service --help` 明写 `--desktop-stdio ... Required when serving HTTP; stdout reports the bound loopback address`，二进制字符串也有 `gateway requires --desktop-stdio and a private parent bootstrap pipe`。
- 我没有、也不建议从客户端数据库/前端存储里抠 token；那是未公开的内部凭据，不是可依赖的契约。

## 3. 集成面逐项核查

### 3.1 内嵌 agent CLI（可行面）

`workspace-team-agent --help` 一等子命令：`exec`（别名 `e`）、`review`、`login`、`logout`、`mcp`、`plugin`、`mcp-server`、`app-server`、`remote-control`、`app`、`completion`、`update`、`doctor`、`sandbox`、`debug`、`apply`、`resume`、`archive`、`delete`、`migrate-rollouts`、`unarchive`、`fork`、`cloud`、`exec-server`、`features`。

对本项目最有用的三个：

| 子命令 | 关键能力 | 证据 |
|---|---|---|
| `exec` | 非交互跑一轮；`--json`（JSONL 事件）、`--output-last-message <FILE>`、`--output-schema <FILE>`、`-C/--cd <DIR>`、`--skip-git-repo-check`、`--ephemeral`、`-s/--sandbox`、`--approve-for-me` | `workspace-team-agent exec --help`（本机输出） |
| `app-server` | Codex app-server JSON-RPC：`--listen` 支持 `stdio://`（默认）、`unix://`、`unix://PATH`、`ws://IP:PORT`、`off`；`daemon`（start/stop/version/…）、`proxy --sock`（把 stdio 代理到 control socket）、`generate-json-schema --out <DIR>` | `workspace-team-agent app-server --help`；`app-server daemon --help`；`app-server proxy --help` |
| `mcp-server` | 把 Codex 当 MCP stdio server | `workspace-team-agent --help` 子命令列表 |
| `remote-control` | `start` / `stop` / `pair`（短时配对码）、`--json`；实验性 | `workspace-team-agent remote-control --help` |

**协议可用性实测**：用临时空 `CODEX_HOME`（可写）启动 `workspace-team-agent app-server --listen stdio://` 并发 JSON-RPC `initialize`，收到：

```json
{"id":1,"result":{"userAgent":"bot-rooms-probe/0.148.0 (Mac OS 26.7.3; arm64) dumb (bot-rooms-probe; 0.0.1)","codexHome":"/private/tmp/wt-codex-home.XXXX","platformFamily":"unix","platformOs":"macos"}}
```

结论：**stdio 握手在外部子进程里可行**，不依赖桌面客户端。注意：把 `CODEX_HOME` 直接指向客户端 `shared/` 时，本次沙箱下启动失败：`failed to initialize sqlite state runtime under .../shared`（可能与该目录已有实例竞争/写权限有关，未进一步区分）。所以“能在外部拉起”与“能直接用客户端当前配置和凭据跑”是两件事。

**协议形状**（`app-server generate-json-schema --out <DIR>` 生成，agent 0.148.0）：

- 客户端方法（`ClientRequest.json` 枚举）包括 `initialize`、`thread/start`、`thread/resume`、`thread/list`、`thread/read`、`thread/fork`、`thread/rollback`、`thread/name/set`、`turn/start`、`turn/interrupt`、`turn/steer`、`command/exec`、`fs/*`、`mcpServerStatus/list`、`plugin/*`、`skills/*`、`config/read` 等。
- 服务端通知/请求（`v2/`）：`ThreadStartedNotification`、`TurnStartedNotification`、`TurnCompletedNotification`、`ItemStartedNotification`、`ItemCompletedNotification`、`AgentMessageDeltaNotification`、`CommandExecutionOutputDeltaNotification`、`CommandExecutionRequestApprovalParams/Response`、`FileChangeRequestApprovalParams/Response`、`PermissionsRequestApprovalParams/Response`、`ToolRequestUserInputParams/Response` 等。
- 与 bot-rooms 端口映射很直接：`turn/start` ↔ 回合；`AgentMessageDeltaNotification` ↔ 文本/进度；审批请求 ↔ `BackendSink.onApproval`；`ToolRequestUserInput` ↔ `onQuestion`；`thread/start`/`thread/resume` ↔ 每 (bot, 房间) 会话。
- app-server 的 WebSocket 模式要求 bearer token（本机运行中的 agent 端口实测 401）；**stdio 模式不需要这个 WS token**，更适合子进程集成。

### 3.2 客户端内部扩展面（正交方向）

- 插件：`shared/plugins/.system/config-manage/.codex-plugin/plugin.json:1-27` 展示标准结构：`name/version/description`、`skills`（`:10`）、`hooks`（`:11`）、`interface`（`:12-25`）、`mcpServers`（`:26`）。插件目录下还有 `.mcp.json`。
- 内置目录：`shared/plugins/.system/` 可见 `browser-automation`、`documents`、`online-doc`、`IT-Agent`、`product-management-expert` 等；用户目录 `shared/plugins/user/` 未发现插件条目（`find`）。
- 客户端内部 MCP：`config.toml:40-57` 的 `mcp_servers`；二进制字符串有 `/mcp-servers/install`、`/mcp-servers/configs`、`/plugins/install` 等路由（均被 401 挡住）。
- 结论：**插件/MCP 是 Workspace Team 自身能力的扩展点**，适合做“让 Workspace Team 的 agent 会用 bot-rooms 工具”的反向集成；它不能替代“把 Workspace Team agent 作为 bot-rooms 的一个后端”。

### 3.3 为什么不直接连运行中的客户端：Orca 对照

| 维度 | Orca（可参照的正向案例） | Workspace Team（当前） |
|---|---|---|
| CLI 是否一等公民 | 是，npm `bin` 直接声明 `orca → ./out/cli/index.js`（`orca/package.json:7-10`），README 有独立 CLI 章节（`orca/README.md:176-180`） | 否，agent 二进制在 `.app` 内，不在 PATH；文档未见外部 CLI 契约 |
| 运行实例如何被发现 | 应用把 `orca-runtime.json` 写在 userData 目录；`RuntimeMetadata` 含 `runtimeId/pid/transports/authToken/startedAt`（`orca/src/shared/remote-runtime/bootstrap/runtime-bootstrap.ts:17-23,42-46`） | 网关端口由 `config.toml` 的 `base_url` 间接暴露（`shared/config.toml:26`），**没有** token/发现文件 |
| CLI 如何连应用 | CLI 读 metadata，经 Unix socket / named pipe 发 JSON-RPC；校验 socket 目录属于用户（`orca/src/cli/runtime/connection/transport.ts:30-71`）；本地监听者探测见 `runtime-listener-probe.ts:16-40` | 网关要求 `--desktop-stdio` + 父进程私有 pipes；agent WS 要 bearer token；外部无入口 |
| 远程/配对 | CLI 有 remote runtime pairing / WebSocket 兼容门（`src/cli/runtime/connection/remote-runtime-compat-gate.ts:31-60`） | 只有实验性 `agent remote-control pair`（`remote-control --help`），仍受同套客户端运行契约约束 |
| Bots/Workspaces 是否暴露为 CLI | 有大量 CLI 命令：`src/cli/bots/`、`src/cli/workspaces/`、`src/cli/dispatch/`、`src/cli/orchestration/` 等 | 无；Workspace Team 是闭源客户端 + 内嵌 agent，不是可脚本化的产品 |

**结论**：Orca 的集成靠的是“**应用主动发布本地端点 + token**”这个契约；Workspace Team 目前只有“**应用给自己拉起的子进程发凭据**”。所以想获得 Orca 级体验，需要 Workspace Team 侧提供同等契约（外部可读的 runtime metadata，或一个官方外部 agent 启动入口），否则只能在 bot-rooms 侧把内嵌 CLI 当子进程用。

## 4. 接入 bot-rooms 的方案

### 4.1 新增一个外部 kind 要动的位置（都在 bot-rooms 侧）

| 位置 | 现状 | 新 kind 需要 |
|---|---|---|
| `shared/domain/types.ts:57-58` | `ExternalAgentRef` 只允许 `'cli-acp' \| 'claude-code' \| 'ccb-dev'`；`AgentRef = dsh-agent \| ExternalAgentRef` | 加 `'workspace-team'` |
| `shared/protocol/enums.ts:64-65` | `EXTERNAL_AGENT_KINDS` 同一份三元组 | 加 kind |
| `shared/protocol/enums.ts:94-102` | `AGENT_KINDS` 由上面派生；`AGENT_DEFAULT_COMMANDS` 是每个外部 kind 的默认命令 | 加默认命令（见 4.2） |
| `shared/protocol/enums.ts:104-105` | `BACKEND_KINDS` 含四个值 | 加 `'workspace-team'` |
| `host/backends/index.ts:201-217` | `backendFor` 按 kind 分支；注释明确“新 kind 必须显式路由，不准 fallthrough” | 新分支 + 新 adapter 实例；`:236-243` dispose、`:244-260+` forgetBot 也要纳入 |
| `host/index.ts:202-233` | 组合根给 `cliAcp` / `claudeStreamJson` 注入 spawn/env/knownSession/onSession/token | 加 `workspaceTeam` 选项块（同一套 spawn、env、CLI token、session 回调） |
| `host/bots/index.ts:62-77` | `agentRecordOf` / `refusedStreamJsonFlag` 按 kind 校验 | 加 kind 的校验（命令非空、参数数组；Workspace Team 不需要 Claude 的 refusal 列表） |
| `host/api/dto.ts:40-43` | `agentRefToDto` 只认四个 kind | 加 kind |
| `host/storage/records.ts:50,372` | 记录 zod schema 来自 `EXTERNAL_AGENT_KINDS` / `BACKEND_KINDS` | 自动扩展（改常量即可） |
| `client/panel/agentDraft.ts:24-26` | `SELECTOR_ORDER = ['dsh-agent','claude-code','ccb-dev','cli-acp']`，类型约束强制穷举 | 加一项，否则类型编译失败 |
| `client/panel/AgentFields.tsx:27` | 下拉按 `AGENT_KIND_LIST` 渲染；locale key `editor.backend.<kind>` | 加 locale 文案（`agent.workspace-team`、`editor.backend.workspace-team`、`editor.backendHint.workspace-team`） |
| 新文件 | — | `host/backends/workspace-team/index.ts` + 单测；复用 `host/backends/process.ts`（spawn 接缝）、`host/backends/cli-prompt.ts`（bot-rooms CLI 使用说明）、`host/backends/session-key.ts` |

规模参照：现有 `host/backends/cli-acp/index.ts` 770 行、`host/backends/claude-stream-json/index.ts` 1696 行；Codex app-server 的 adapter 估在 500–900 行（含状态机、审批、会话恢复、空闲回收、单测），另加约 8 个文件的 kind 登记与文案。**只改 bot-rooms，不动 Workspace Team**。

### 4.2 方案 A（推荐）：内嵌 agent 以 app-server stdio 子进程接入

**做法**：新增外部 kind `workspace-team`，默认命令 `/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent`（可在 bot 配置里覆盖），参数 `app-server --listen stdio://`。adapter 实现现有 `BotBackend` 端口（`host/ports.ts:134-156`）：

1. 每 (bot, 房间) 一个子进程（与设计 003 N2 一致，`host/ports.ts:14-23` 的 `roomId`），空闲 30 分钟关闭（照 `cli-acp` 的 `CLI_ACP_LIMITS` 做法，`cli-acp/index.ts:64-65`）。
2. 握手：`initialize`（实测可用，见 §3.1）→ `thread/start`（`cwd` 取房间目录优先，与 `host/ports.ts:16` 的端口语义一致）；存 `threadId` 到 `backends` 表（kind `workspace-team`）。
3. 回合：`turn/start` 发送人设（SOUL）+ 本回合消息体 + bot-rooms CLI 使用说明；再把 `AgentMessageDeltaNotification` 聚成回复，`TurnCompletedNotification` 收尾；取消发 `turn/interrupt`。
4. 审批/提问：`CommandExecutionRequestApproval`、`FileChangeRequestApproval`、`PermissionsRequestApproval` 映射到 `BackendSink.onApproval`（`host/ports.ts:71-76`）；`ToolRequestUserInput` 映射到 `onQuestion`（若该版本支持，schema 有 `ToolRequestUserInputParams.json`）。审批结果回 JSON-RPC response，与现有审批卡同一语义。
5. bot-rooms 动作：子进程 env 注入 `DSH_BOT_ROOMS_TOKEN` / `DSH_BOT_ROOMS_CLI_URL` / `DSH_BOT_ROOMS_CLI`（`host/index.ts:202-233` 的既有做法），提示词里附 `cliSection(botId, cliPath)`（`host/backends/cli-prompt.ts:7-16`）；这样 Workspace Team agent 能调 `bot-rooms` 的 memory/item/handoff/dispatch。
6. 持久会话：`thread/resume` 用已存 `threadId`；拿不到就新开（照 `cli-acp` 的 load → resume → new 回退，`cli-acp/index.ts:549-565`）。
7. 权限：不要传 `--dangerously-bypass-*` 之类的绕过参数；审批卡是 bot-rooms 的硬约束，参数白名单/拒绝表参照 `shared/protocol/enums.ts:71-81` 对 Claude 的处理方式另设。

**凭据引导（关键）**：adapter 启动子进程时需要：

- `CODEX_HOME`：至少一个可写的目录，内含 `config.toml`（模型 provider 指向可用的网关）与状态库；
- 环境变量 `WORKSPACE_GATEWAY_RUNTIME_TOKEN`（`shared/config.toml:29` 指向它）。

当前只有桌面客户端拉起的子进程拿得到这两样；外部进程拿不到（§2.5、§3.1）。因此方案 A 的落地形态有两档：

- **A1（理想，需 Workspace Team 配合）**：Workspace Team 提供“外部启动 agent”的官方入口/环境（例如一条命令能带正确 env 启动 agent，或一个可配置的 token 文件位置）。bot-rooms 的 adapter 调用该入口；命令可配置，缺省用内嵌二进制。这是唯一能端到端跑通的路径。
- **A2（临时 POC）**：用户自己在 bot 配置里提供 `command`/`args`，由 adapter 原样 spawn；用户负责设置 `CODEX_HOME` 与 token（本机已验证 stdio 握手可外部跑）。这不需要改 Workspace Team，但不能作为“开箱即用”的产品功能，也不要把这解释为“Workspace Team 支持接入”。

**风险**：agent app-server 是 Codex 的 `[experimental]` 协议，版本随客户端升级；审批/通知字段可能变；需要把协议 schema 版本写进适配层断言并在启动时记录 `userAgent` 版本；凭据靠外部提供，不能把 `config.toml` 复制进仓库（含密钥）。

**POC 验收**：在用户环境用 A1 或 A2 配置，完成：`initialize` → `thread/start` → 一次真实 `turn/start` 得到回复 → 一张审批卡被人工允许/拒绝 → 第二轮 `turn/resume` 复用会话 → 进程空闲关闭。握手这一步本机已通过。

### 4.3 方案 B（不可行）：直连运行中的客户端

- 做法：从 `shared/config.toml:26` 读网关端口，或从 `lsof` 找 63018 等 agent app-server 端口，然后调用 `/codex/app-server` 或 agent WS。
- 实测阻断：`/codex/app-server`、`/openai-proxy/*`、`/agents`、`/plugins` 全部 401；agent WS 全部 401 `missing websocket bearer token`；网关二进制要求 `--desktop-stdio` + 私有父进程 bootstrap pipe；浏览器自动化端口要 native capability（§2.3）。
- 即使拿到 token，端口每次启动变化、同一客户端有多个 agent 实例（63018/63053/63060 这种动态集合）、协议无公开文档，都会被客户端升级打断。**不推荐、不立项**；除非 Workspace Team 未来公开类似 Orca 的 runtime metadata + 稳定 RPC 契约（§3.3）。

### 4.4 方案 C（反向、辅助）：把 bot-rooms 的能力接进 Workspace Team

- 做法：做一个 Workspace Team 插件（目录放 `shared/plugins/user/`，格式见 §3.2），内含 `.codex-plugin/plugin.json` + `.mcp.json`，MCP 工具薄封装 `bot-rooms` CLI（`bin/bot-rooms.mjs`：memory-write / item-update / handoff-reply / dispatch 等）；或给 Workspace Team agent 一个 skill，教它调用 `node <path>/bot-rooms.mjs ...`。
- 用途：让 Workspace Team 的 agent 能和 bot-rooms 的房间/工单/交接协作（agent 之间互通），**不是**把 Workspace Team 当 bot-rooms 的后端；不解决本任务第 1、2 个问题的主目标。
- 价值：低风险、可独立先做；可与方案 A 并行。但需要 bot-rooms 的 CLI token 环境能注入到 Workspace Team 子进程，这仍取决于 Workspace Team 是否允许外部 env/配置——可能同样受阻。

### 4.5 方案对比表

| 维度 | A：内嵌 CLI 子进程（推荐） | B：直连运行中的客户端 | C：反向插件/MCP |
|---|---|---|---|
| 改动位置 | bot-rooms：新 kind + adapter（约 8 文件 + 新目录） | bot-rooms：小 HTTP/WS 客户端 | Workspace Team 插件/MCP + 可能 bot-rooms CLI 封装 |
| 改 Workspace Team | 否 | 否（但需要它开放凭据） | 是（插件侧） |
| 依赖 | 外部可用的 `CODEX_HOME` + 运行时 token（WT 侧或用户提供） | 私有 capability / bearer token（当前不可得） | WT 插件加载 + bot-rooms CLI token |
| 风险 | 中：experimental 协议随版本变动、凭据引导 | 高：内部端口、动态端口、无契约、会被升级打断 | 中低：不解决主方向，凭据依赖同上 |
| 能否今天做 POC | **能**：stdio 握手已在本机通过 | 不能（401 实测） | 能，但与本任务主目标不同 |
| 推荐 | **是，v1 主方案** | 否 | 可作后续增强 |

## 5. 推荐结论与下一步

**推荐**：按方案 A 落地，kind 命名为 `workspace-team`，adapter 用 Codex app-server JSON-RPC over stdio。**不要**做方案 B。

**下一步（按顺序）**：

1. **先确认凭据入口（阻塞项）**：向 Workspace Team 侧确认是否有官方方式让外部进程拿到 agent 运行配置（`CODEX_HOME` + `WORKSPACE_GATEWAY_RUNTIME_TOKEN` 或等价机制）；本安装包/v1.1.3 中没有公开入口。没有这一步，不要把 A 标成“已可接入”，也不要把 A2（用户自填 env）包装成产品能力。
2. bot-rooms 侧按 §4.1 加 kind 与 UI 文案；新 `backends/workspace-team` 先只做回合 + 审批 + 会话恢复，worker 路径后置（可用 `workspace-team-agent exec --json --ephemeral -C <worktree>` 作为后续 worker 方案，需另验）。
3. POC 真机验收集合：`initialize` → `thread/start` → `turn/start` 真回复 → 审批卡允许/拒绝 → 第二轮 `thread/resume` → 空闲 dispose；另记录启动时 `userAgent` 版本（0.148.0）并写入日志，便于升级排查。
4. 若 Workspace Team 开放类似 Orca 的 runtime metadata / 稳定外部 RPC，再评估方案 B 作为“零进程 spawn”的第二通道（可复用 Orca 的发现协议思路，见 §3.3）。

**明确不做的**：不读/不复制 `config.toml` 里的任何 token/密钥；不依赖 62972/62974/63018 等动态端口；不把“客户端被外部调用”写成已支持能力。

## 6. 查过但没找到的内容（避免重复踩坑）

- `机器人聚集地/` 下没有 Workspace Team 源码，只有安装包；orca 是独立项目，不是 Workspace Team（`机器人聚集地/orca` 的 `package.json` 名称是 `orca`，v1.4.214）。
- PATH、Homebrew、`/usr/local/bin`、`~/.local/bin` 没有 `workspace-team*`；也没有把内嵌 agent 别名成 `codex` 的链接。
- 数据根、`shared/`、`config.toml` 中没有可对外复用的 runtime token 文件/发现文件；`~/.codex/config.toml` 不存在。
- 用户插件目录 `shared/plugins/user/` 未发现插件条目；没有现成的“bot-rooms 插件”。
- Workspace Team 的网关 HTTP 路由（从二进制字符串与探测汇总）：`/readyz`、`/runtime/status`、`/auth/status`、`/auth/workspace/{login,login/start,login/poll,token,agent-token,full-tokens}`、`/auth/logout`、`/auth/events`、`/model-catalog*`、`/openai-proxy/{provider_id}/v1/{models,responses}`、`/mcp-servers/{install,uninstall,set-enabled,enabled-states,configs}`、`/mcp/legacy-sse-adapter`、`/file-upload/simple`、`/tracking/*`、`/downtown/{*path}`、`/api/{online-doc,domain-knowledge,knowledge}`、`/codex/app-server`、以及 `/agents*`、`/plugins*` 等。这些是内部路由；除 `/auth/status` 外本次探测均 401，未作为集成面采用。

## 7. 证据复现命令（只读）

```bash
# 安装包与版本
plutil -p "/Applications/Workspace Team.app/Contents/Info.plist"
ls -la "/Applications/Workspace Team.app/Contents/MacOS"
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-service" --version
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent" --version

# CLI 能力与 app-server 协议
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent" exec --help
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent" app-server --help
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent" app-server generate-json-schema --out /tmp/wt-schema

# 运行态（端口/鉴权）
lsof -nP -iTCP -sTCP:LISTEN -Fpcn
curl -sS -i http://127.0.0.1:62974/auth/status
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:62974/readyz

# stdio 握手（临时空 CODEX_HOME，只发送 initialize，不发回合）
CODEX_HOME=$(mktemp -d /tmp/wt-codex-home.XXXX)
"/Applications/Workspace Team.app/Contents/MacOS/workspace-team-agent" app-server --listen stdio://  # 用 JSON-RPC 发送 initialize
```

## 8. 相关行号索引（bot-rooms / orca）

- bot-rooms 架构与端口：`docs/arch/001-architecture.md:201,236,275,497,816,828,835,862,911`；`docs/arch/003-room-working-dir-and-sessions.md:1-17,59-70`。
- 端口与 kind 接入：`host/ports.ts:14-23,71-76,134-156`；`shared/domain/types.ts:57-58`；`shared/protocol/enums.ts:64-65,68-69,71-81,94-105`。
- 组合与后端：`host/backends/index.ts:201-217,236-243`；`host/index.ts:202-233`；`host/bots/index.ts:62-77`；`host/api/dto.ts:40-43`。
- 客户端与存储：`client/panel/agentDraft.ts:24-26`；`client/panel/AgentFields.tsx:27`；`host/storage/records.ts:50,372`。
- 可复用子进程/提示词设施：`host/backends/process.ts:2`；`host/backends/cli-prompt.ts:7-16`；`host/backends/cli-acp/index.ts:1-70`；`host/backends/claude-stream-json/index.ts:1-60`。
- orca 对照：`orca/package.json:7-10`；`orca/README.md:176-180,235`；`orca/src/shared/remote-runtime/bootstrap/runtime-bootstrap.ts:17-23,42-46`；`orca/src/cli/runtime/connection/transport.ts:30-71`；`orca/src/cli/runtime/connection/runtime-listener-probe.ts:16-40`；`orca/src/cli/runtime/connection/remote-runtime-compat-gate.ts:31-60`。
- Workspace Team 侧（无源码，仅安装包/运行态）：`/Applications/Workspace Team.app/Contents/Info.plist`；`/Applications/Workspace Team.app/Contents/MacOS/{workspace-team,workspace-team-service,workspace-team-agent}`；`~/Library/Application Support/com.midea.workspace.team/shared/config.toml:1-2,6-14,16-22,24-37,40-57,59-65`；`.../shared/plugins/.system/config-manage/.codex-plugin/plugin.json:1-27`；每次启动端口见 §2.3 的 `lsof` 实测（动态）。
