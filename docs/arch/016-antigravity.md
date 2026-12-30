# 016 · Antigravity 房间成员（`agy acp`）

状态：**已实现（2026-12-29）**（决策索引：`DECISIONS.md` `AL`，验收记录：`VERIFICATION.md`「设计 016」）。

## 1. 重评结论：为什么推翻 v1「薄改 `cli-acp`」方案

v1 草案试图在 `host/backends/cli-acp/index.ts`（已达 993 行）上加开关，并让用户在 `args` 里手填 `acp`、通过环境变量传令牌跑 `node bin/bot-rooms.mjs`。对照 `CLAUDE.md`、[013-permission-settings.md](013-permission-settings.md) 与 `origin/feat/codex`（`015-codex.md`），该方案存在 6 处架构缺陷，v2 全部修正：

| 维度 | v1 草案（放弃） | v2 方案（采用） | 依据 |
| --- | --- | --- | --- |
| 传输参数归属 | 让用户在 UI `args` 里填 `acp`，宿主跑 `[command, ...args]` | **适配器自有 `'acp'` 子命令**（`[command, 'acp', ...args]`），默认 `command: 'agy'`、`args: []` | 与 `claude-code` / `ccb-dev` / `codex` 一致；避免 `args: []` 误拉起全屏 TUI 卡死管道 |
| 模块边界与行数 | 继续往 993 行的 `cli-acp/index.ts` 塞方言分支 | **独立 `host/backends/antigravity/`**（2–3 个小文件，单文件 < 250 行），仅复用 `JsonRpcConnection`、`process.ts`、`tool-detail.ts`、`questions.ts`；`cli-acp` 零改动 | `CLAUDE.md` 单文件 ≤ 500 行、单一职责，`cli-acp` 零回归风险 |
| 进程生命周期 | 单进程长驻 30 分钟空闲保活 + 同连接多会话 | **每轮投递一进程（per-delivery process）**：主线、分叉、worker 各起独立 `agy acp` 子进程，回合结束 `session/close` + 退出 | `agy` 二进制约 313 MB，不留空闲常驻进程；实测跨进程 `session/fork` 与 `close` 后 `resume/load` 均通过，握手 < 1s |
| 房间工具与提问卡 | 环境变量传 `DSH_BOT_ROOMS_TOKEN` + 模型跑 shell `node bin/bot-rooms.mjs`，无回合提问卡 | **会话级回环 HTTP MCP（`POST /dsh-bot-rooms/cli/mcp`）**：令牌仅放 MCP HTTP 头、**不进 `process.env`**；直接暴露房间工具 + `room_ask_user` 原生提问卡 | 实测 `agy acp` 原生支持 `mcpServers: [{ type: 'http', headers }]`；避免每次写记忆/报进度触发 Bash 审批卡，且兼容 `plan` / `--sandbox` 模式 |
| 三级权限体系（013） | 推迟到 Slice 2，UI 显示「此后端不生效」 | **直接接入现有三级权限（`room → bot → none`）**：映射 `session/set_mode`、结构化 `--sandbox` / `--dangerously-skip-permissions` 与 `dontAsk` | 实测 `session/set_mode` 直接可用；复用现成 `PermissionFields` 与成员页下拉，满足 PI-1 ~ PI-6 |
| 桌面端 `PATH` 与分支 | 未考虑 Finder 启动 `PATH` 缺 `~/.local/bin`，未对齐 `feat/codex` | 裸命令 `agy` 在桌面端找不到时回退探测 `$HOME/.local/bin/agy`；建议基于（或先合入）`origin/feat/codex` 复用 `questions.ts` 与 `requestedRoom` | `/Applications/Antigravity.app` 不含 `agy` CLI，标准安装位为 `~/.local/bin/agy` |

## 2. 本机实测协议事实（2026-12-29，无模型调用）

在清理后的最小环境变量（`PATH` / `HOME` / `USER` / `TMPDIR`）下对 `agy acp` 实测验证：

1. **免 `authenticate` 直接建会话**：`initialize` 返回 `protocolVersion: 1`、`Antigravity ACP Server 1.6.5`；不调 `authenticate` 直接发 `session/new` 立即成功（避免误触 `oauth-personal` 弹浏览器）。未登录时服务端按官方文档在会话请求上返回 `-32000 Authentication required`。
2. **跨进程 `session/fork` 与 `session/close` 后续接**：
   - 进程 1 持有打开的 `session/new` 会话 `S1` 时，进程 2 启动独立 `agy acp` 调 `session/fork({ sessionId: S1 })` **直接成功**返回新 `sessionId`；
   - `session/close({ sessionId: S1 })` 返回 `{}` 后，新进程调用 `session/resume` 与 `session/load` 均能恢复 `S1`。
   - 注：空会话虽然在协议层可 `fork`，但主线第一轮尚未落盘任何对话内容前分叉没有上下文意义；`forkReady` 是否要求主线至少完成一轮（对齐 `dsh-agent` 与 `codex` AK-4）见 §4 与 §8。
3. **模式切换**：`session/new` 返回 `modes.availableModes`（`default`、`accept-edits`、`plan`，以及环境支持时的 `auto`）；调用 `session/set_mode({ sessionId, modeId: 'plan' })` 直接返回 `{}`。
4. **会话级 Streamable HTTP MCP**：`session/new` 传入 `mcpServers: [{ type: 'http', name: 'bot_rooms', url: 'http://127.0.0.1:<port>/mcp', headers: [{ name: 'x-bot-rooms-token', value: '<token>' }] }]` 后，`agy acp` 立即向本地回环发送带 `x-bot-rooms-token` 头的 `POST` JSON-RPC：`initialize`（`2025-11-25`）→ `notifications/initialized` → `tools/list`。
5. **真实回合线格式（单轮探针）**：
   - `_meta: { antigravity: { systemPrompt: { append } } }` 在真实回合中直接作为系统提示词生效；
   - `agy acp` 对 MCP 工具的权限请求格式为 `toolCall.name === "call_mcp_tool"`，目标位于 `toolCall.args` / `rawInput` 的 `{ ServerName, ToolName, Arguments }`；
   - `agy` 按 `ServerName` 在本机 `~/.gemini/antigravity-cli/mcp/<ServerName>/` 缓存工具 schema JSON，因此成员会话与 worker 会话分别使用 `bot_rooms` 与 `bot_rooms_worker` 两个 `ServerName`，避免并发互相覆盖。

## 3. 模块划分与数据流

新增与改动控制在清晰边界内，每个新增文件 < 250 行：

- **协议与领域层**：
  - `shared/protocol/enums.ts`：`EXTERNAL_AGENT_KINDS`、`BACKEND_KINDS` 加入 `'antigravity'`；`AGENT_DEFAULT_COMMANDS.antigravity = 'agy'`；`PERMISSION_SETTINGS_KINDS` 加入 `'antigravity'`；新增 `ANTIGRAVITY_REFUSED_FLAGS`（拒绝在 `args` 中手写 `'acp'`、`--dangerously-skip-permissions`、`--mode`、`--sandbox`、`--stdio`、`--login` 等传输/权限自有旗标）。
  - `shared/domain/types.ts`：`ExternalAgentRef['kind']` 同步扩展。
- **回环 MCP 端点（`host/cli/mcp.ts` + `host/cli/index.ts`）**：
  - 在现有 `registerCliRoutes` 同级注册 `POST /dsh-bot-rooms/cli/mcp`（同样走 `isLoopback` + `tokenMatches` / `resolveIdentity` 常量时间校验，仅接受绑定了子进程 `CliIdentity` 的令牌）。
  - 从 `CLI_REQUEST_SCHEMAS` 自动导出工具 JSON Schema（与 `origin/feat/codex` 的 `tools.ts` 同构，剔除由宿主身份绑定的 `botId` / `roomId` / `dispatchId` 字段）：
    - **成员会话工具**：`room_memory_write`、`room_item_add`、`room_item_update`、`room_item_ask`、`room_handoff_reply`、`room_dispatch`、`room_dispatch_follow_up`，以及 **`room_ask_user`**（复用 `askQuestionsOf` → 触发回合 `sink.onQuestion` 提问卡，worker 会话不暴露此工具）；
    - **worker 会话工具**：`room_progress`、`room_worker_done`、`room_prev_round`。
- **Antigravity 适配器（`host/backends/antigravity/`）**：
  - `client.ts`：单次投递的 ACP stdio 连接生命周期（spawn `[resolvedCommand, 'acp', ...extraArgs]` → `initialize` → `load/resume/new` 或 `fork` → 可选 `session/set_mode` → `session/prompt` → 流式 `session/update` 转文本与 `onActivity` / `onProgress` → `session/request_permission` 转审批卡 → `finally` 发 `session/close` 并走 stdin EOF → SIGTERM 退避清理）。
  - `index.ts`：实现 `BotBackend`（主线 `(bot, room)` 会话 id 读写、跨进程 `open({ fork })`、`canFork` / `forkReady`、`openWorker` 含设计 010 的 `resume` / `fresh` 回落、`probeReply`、`disposeRoom`、`disposeBot`、`dispose`）以及 `question` 路由回调。
- **组合根与客户端**：
  - `host/backends/index.ts`、`host/index.ts`、`host/bots/index.ts`、`host/api/dto.ts`：路由 `'antigravity'`、绑定 `sessionRow.knownSessionOf('antigravity')` / `record('antigravity', ...)`、吊销每轮 MCP 令牌。
  - `client/panel/agentDraft.ts`、`client/panel/AgentFields.tsx`、`client/locale.ts`：下拉列表加入 Antigravity（默认命令 `agy`，参数留空），展示被拒参数提示与中英文文案。

## 4. 关键机制细节

### 4.1 身份隔离与内置 MCP 工具审批
- 每次 `deliver` / `openWorker` 签发一次性 `CliIdentity` 令牌（绑定 `botId`、`roomId` / `dispatchId`、分叉的 `turnOpId`），**只写入 `sessionParams.mcpServers[0].headers`**，子进程 `env` 不含任何 `DSH_BOT_ROOMS_TOKEN`，回合结束立即 `revokeToken`。
- 当 `agy acp` 对 `bot_rooms` 自身的 MCP 工具（如 `mcp__bot_rooms__room_*` 或标题/名称匹配的本会话房间工具）发起 `session/request_permission` 时，适配器直接放行 `allow_once`（房间工具本身的权限与成员校验由 `CliDispatcher` 执行）；其余文件/终端/外部 MCP 权限请求正常走：
  1. `isAllowed(botId, toolName)`（「总是允许此工具」）或结构化 `permission.allow` 精确工具名匹配 → `allow_once`；
  2. 结构化 `permission.mode === 'dontAsk'` → 直接答 `reject_once`（不弹窗即拒绝）；
  3. 其余 → 弹房间/派工审批卡，由人类裁决。

### 4.2 三级权限设置映射（对齐设计 013 不变量 PI-1 ~ PI-6）

通过 `effectivePermission(bot, roomMember)` 在每次 spawn 时求值：

| 结构化 `mode` | spawn 附加旗标 | 会话握手后动作 | `request_permission` 行为 |
| --- | --- | --- | --- |
| 未设（`none`） | 无 | 不调 `session/set_mode` | 按 `agy` 本地配置请求时正常出审批卡（PI-1） |
| `default` | 无 | `session/set_mode('default')` | 正常出审批卡 |
| `acceptEdits` | 无 | `session/set_mode('accept-edits')` | `agy` 自动放行工作区编辑，其余出审批卡 |
| `plan` | 无 | `session/set_mode('plan')` | 只读规划，需审批时出卡（房间 MCP 工具仍可用） |
| `auto` | `--sandbox` | 若 `availableModes` 含 `auto` 则 `set_mode('auto')`，否则记日志保持默认（PI-4） | 沙箱内安全动作自动放行，不可逆动作出审批卡 |
| `dontAsk` | 无 | `session/set_mode('default')` | 收到非白名单权限请求不建卡，直接回 `reject_once` |
| `bypassPermissions` | `--dangerously-skip-permissions` | 不调 `set_mode` | `agy` 自动放行所有工具 |

保存与 spawn 两道关均拦截手写 `ANTIGRAVITY_REFUSED_FLAGS`（PI-3）。

### 4.3 人设（SOUL）与记忆（MEMORY）注入
- 每轮投递重新读取最新 `SOUL.md` 与 `MEMORY.md`。
- 优先验证 `_meta: { antigravity: { systemPrompt: { append } } }` 在真实回合中的生效情况（拼入 `SOUL.md` + `MEMORY.md` + 简短房间工具说明，保持用户消息 `turn.body` 干净）；若真机首轮核验发现 `_meta` 未对所有模型/续接会话生效，则无缝退回 `composeTurnPrompt` 在正文头部注入。

### 4.4 桌面端可执行文件解析
- `command` 为绝对路径时原样传给 `ctx.subprocess.spawn`；
- `command === 'agy'`（裸命令）时，若宿主 `process.env.PATH` 中不存在 `agy` 且 `$HOME/.local/bin/agy` 可执行（`X_OK`），spawn 时解析为该绝对路径（不污染全局 `PATH`，也无需用户在桌面端手动查 `which agy`）。

### 4.5 分叉就绪条件（`forkReady`）
- `canFork` 恒为 `true`（`agy acp` 稳定支持 `session/fork`）。
- `forkReady(botId, roomId)`：采用与 `dsh-agent`、`codex`（AK-4）一致的保守规则——当该 `(bot, room)` 已有上一轮持久化下来的 `knownSession`，或当前主线至少已完成过 1 轮（会话已有真实对话历史）时为 `true`；首轮主线尚未产出任何完成记录前为 `false`（第二条 `@` 显示排队等待主线首轮落盘，而非从一个空会话分叉）。

## 5. 失败路径表

| 情况 | 处理 |
| --- | --- |
| `agy` 未安装（`PATH` 与 `~/.local/bin/agy` 均不存在）、启动失败、握手超时 | 走 teardown 阶梯结束子进程、吊销令牌，抛 `BackendOpenError` 并附脱敏 stderr 尾部 |
| 会话请求返回 `-32000 Authentication required` | 不调用会弹浏览器的 `oauth-personal`；结束子进程并报清晰 `config` 错误：请先在终端执行 `agy` 或 `agy acp --login` 完成登录 |
| `args` 手写 `'acp'`、`--dangerously-skip-permissions`、`--mode` 等被拒旗标 | `host/bots` 保存阶段抛 `invalidRequest`；存量旧行在 spawn 前二次过滤并记日志 |
| 历史 `sessionId` 已失效（`-32002 Session not found`） | 主线记录 `backend.sessionReloadFailed` 并回退 `session/new` 更新会话行；worker 续轮回退 `session/new` 并切 `fresh` 简报 |
| `session/set_mode` 不支持目标模式（如企业账号无 `auto`） | 记录 `antigravity.setModeSkipped` 日志，不让回合因此失败（遵循 013 PI-4） |
| 外部开关关闭（`cliAcp.enabled === false`）或无 `ctx.subprocess` | `backendFor` 返回 `undefined`，记 `backend.disabled { kind: 'antigravity' }`，UI 显示「后端不可用」 |
| WebServer 尚未绑定回环地址（无 `origin`） | MCP 不可挂接时在 `open` / `deliver` 明确报 retryable `BackendOpenError('config', true, ...)`（测试无 WebServer 时支持注入直连/可选关闭 MCP） |
| 回合取消、超时、插件卸载、子进程异常退出 | `session/cancel` → 有界等待 → `session/close` → stdin EOF → SIGTERM；挂起的审批卡与提问卡立即结算为取消，吊销该轮 MCP 令牌 |
| 模型结束回合但无文本回复（非 worker） | 抛 `TurnFailed`（不发空帖） |

## 6. 存储兼容、验证与回滚

- **存储表结构**：**零变更**（ADR-3）。`bots.agent` 沿用 `{ kind: 'antigravity', command, args }`，`backends.sessions` 沿用 `kind: 'antigravity'`。
- **回滚路径**：回退到不含 `'antigravity'` 枚举的旧版插件前，先在界面将 `antigravity` 成员换绑为其他种类（与 `015-codex.md` 相同）。
- **验证矩阵**：
  1. 单元与契约测试：`tests/protocol/agent-kinds.test.ts`、`tests/backends/kind-routing.test.ts`、`tests/client-infra/agent-draft.test.ts`、`tests/storage/domain-spec.test.ts`；
  2. 假 `agy acp` 进程测试（`tests/backends/antigravity.test.ts`）：覆盖 `acp` 自动注入、被拒旗标双关拦截、三级权限映射（含 `dontAsk` 与 `auto` 降级）、回环 HTTP MCP 工具调用与 `room_ask_user` 提问卡、跨进程 `session/fork`、`-32000` 未登录提示、`-32002` 会话丢失恢复、worker 派工与续轮、取消与退避清理；
  3. 真机 CLI 测试（`tests/real/antigravity.test.ts`，经用户同意后执行）：验证真实 `agy acp` 的首轮回复、`systemPrompt.append` 生效情况、续聊、提问卡与 `session/close` 清理；
  4. 构建与桌面端联调：使用桌面端自带 Node `v24.22.3` 执行 `pnpm install && pnpm typecheck && pnpm build` + 非真实全量测试，并在隔离 `DSH_HOME=/tmp/…` 自测后交由用户重启验收。

## 7. 已确认决策（2026-12-29）

1. **基准分支**：先将 `origin/feat/codex`（`aeff0aa`）快进合入 `main`，直接复用 `host/backends/questions.ts` 与 `host/cli` 的 `requestedRoom` 修复。
2. **房间工具通道**：采用会话级回环 HTTP MCP（`POST /dsh-bot-rooms/cli/mcp`），成员与 worker 分用 `bot_rooms` / `bot_rooms_worker`，令牌仅放 MCP 请求头、不进 `process.env`，内置房间工具在 `call_mcp_tool` 权限请求处自动放行，并支持 `room_ask_user` 回合提问卡。
3. **验证与构建**：完成假进程单测、非真实全量、`tests/real/antigravity.test.ts` 真机集成测试，并用桌面端自带 Node `v24.22.3` 完成 `pnpm install && pnpm build`。
