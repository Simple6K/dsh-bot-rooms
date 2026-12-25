# 设计 011 · 分叉回合 + 每会话工作副本：一个 bot 是一个数字员工（一条主线 + ≤ N 条分叉，一份工作副本）

> 状态：**已实现（S1–S6，2026-12-23），待用户真机验收**。第二版（2026-12-23）的三个开放问题由用户同日答复（§10：存储最小 / 子路径变体 / 写 exclude），本文按答复就地改写；第二次真机探测证实「父进程在跑时分叉」可行（§1 证据）。实现里另定的细节（各片与本文的偏差）记 `DECISIONS.md` M 节；契约加法登记在 `CONTRACT-CHANGE-REQUESTS.md`「Applied by design 011」（S1 注册 + S2–S5 additions）；自动化覆盖与真机清单在 `VERIFICATION.md`「设计 011」。**本文的 `文件:行号` 是设计时的基线**（设计 010 第二版之上），实现后的行号以 `DECISIONS.md` M 为准。两份代码地图（调度 / 会话 / 后端分叉点；副本生命周期 / 存储 / 界面）+ 三份独立设计（minimal / scheduler-first / worktree-first）→ 本文综合；三份设计分歧处 §6 逐条裁定。本文**修订**设计 003 的 N1 / N2 / N3、设计 001 的 I2、设计 004 的 C3 与设计 002 的移除路径（旧文档已加「设计 011 修订」注记，不重写）。

**用户的目标（原话）**：「一个 bot 是一个数字员工：一个身份、一份连续的记忆、一份工作副本，能同时干几件事。」要解决的三件事：(1) **排队**——一个 (bot, 房间) 一个会话，第二个 @ 要等第一个回合（I2：每 bot ≤ 1 个 delivered 回合）；(2) **串味 / 浪费**——不相干的请求共用一份上下文，而每任务新会话又失忆、重复上下文；(3) **互相踩**——几个 bot（以及一个 bot 的几条并行线）同时改房间目录。用户否决的两条路：**任务即 worker**（不是 bot 本身、能力残缺、依赖提示词、仍串行）、**每任务会话**（失忆、浪费）。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | bot 忙时来的任何触发（人 @、交接、009 回执、工单唤醒）不再排队：从 bot 当前的**主线会话**分叉出一条**一次性会话**，继承到此刻的整段对话，并行跑、回复进房间、随回合结束；主线不动。bot 空闲时照旧走主线 |
| 🌿 线 | 每 (bot, 房间) = **1 条主线**（今天的会话与 `slots` 槽位）+ **≤ `turns.maxForks` 条分叉**（默认 2，即用户说的 3 条线）。超出 → 照今天 FIFO。分叉只从主线分，分叉不分叉 |
| 🪵 工作副本 | 会话**创建时**为它建一个 git worktree（分支 `bot-rooms/<botId>-<短 id>`，目录 `<仓库根>/.agents/worktrees/…`）；该会话的所有回合（主线与分叉）都以它为 cwd；会话被替换（清空 / 移出成员 / 删房间 / 删 bot / 换房间目录）时**目录删、分支留**。房间目录不是 git 仓库 → 今天的行为（cwd = 房间目录，记一次日志）；房间目录是某仓库的**子目录** → 从外层仓库根建、cwd = 副本里的同名子路径（§10-2 已答，分歧四）。`prepare` 顺手把 `.agents/worktrees/` 写进该仓库的 `.git/info/exclude`（§10-3 已答，分歧六） |
| 🧓 存量 | 行里没有 `worktreePath` 的会话 = 升级前建的，**永远住房间目录**（转录按 cwd 归档，搬会丢）；只有升级后新建的会话得到副本 |
| ⚠️ F4 | 分叉与主线**共用**副本：两条线同时写同一目录的风险由用户**接受**——不做 fix-agent、不隔离、不处理冲突（§8 写明）；技术上也没有别的选择（F7：claude 分叉跨 cwd 直接 exit 1） |
| 💾 存储 | `backends` 行 `sessions[]` 项**只**加 `worktreePath?`，`sessionId` 保持必填——两者在会话 id 落地时（`onSession`）**一次写** `{ roomId, sessionId, worktreePath }`（§10-1 已答 = 最小方案）。回合记录**不加** `fork`：分叉线别只在内存，重启后 done 行没有「分叉 n」徽标（接受）；看板 DTO 的 `fork?` / `queuedReason?` 是协议加法（不落盘），保留。分叉会话 id **只在内存，永不写回行**（否则顶掉主线的续接 id） |
| ⚙️ 配置 | `LIMITS.turnForksMax = 2`；插件 Config `turns.maxForks`（`.min(0).max(LIMITS.turnForksHardMax = 8)`，与 `maxWallMs` 同节）。**`0` = 永不分叉 = 今天的排队 = 分叉的回滚开关**；它**不是副本的开关**——F3 对仓库房间目录无条件成立，副本只能按 L23 二进制回滚 |
| 🔌 后端 | claude-code / ccb-dev `--resume <主线 id> --fork-session`（真机 2.7.1 探过 2026-12-24：读 stdin 前零帧，拒绝 1.5–2 s 吐 error result exit 1；**分叉的 open 就 spawn，等 init / 退出 / 静默窗口三件之首**，消息前退出 → open 抛可重试，窗口到点仍活 → 接受）；dsh-agent 边界 `ctx.agents.turnBoundaryOf(session)`、事件 `session.readEvents()`、`registry.create({ meta: { cwd, parentSession, isSeeded }, seed: buildForkSeed(events, boundary), inheritedEventCount })`（不带 `parentSource`）；ACP `session/fork`，agent 不广告 → `canFork` 为假 → **排队如今天，房间显示原因** |
| ⚠️ 代价 | I2 改写；`ownerOf` / `hasPending` / 名额驱逐各多一个分支；三个适配器各一条分叉路径 + 一张分叉表；`host/turns` 已 1582 行（G-20 债务）→ 线判定抽 `host/turns/lines.ts`、分叉投递抽 `host/turns/fork.ts`；每 (bot, 房间) 最坏 1 + 2 个 CLI 进程（上界依赖 L10）；每条分叉多一整个补课窗口（≤ 24k 字符）；人类仓库多出 `.agents/worktrees/`（经 `.git/info/exclude` 隐藏）与那一行本地 exclude；分叉线别不落盘（重启后 done 行无徽标）；bot 在副本里**未提交**的改动随副本删除而丢 |

## 1. 背景与量化约束

**现状证据**

| 事实 | 证据 |
|---|---|
| 四张表全按 `keyOf = bot\u0000room`：`slots`（每键恰一个 operationId）、`fifo`、`sessions`（缓存会话 + cwd）、`opening`（每键一个在途 open）；另有遗忘代数、活动环、每键 10 条环历史 | `host/turns/index.ts:229-247`、`:253-255`、`:262-264` |
| **I2 今天**：`pump` 见槽位被占即返回；出队的回合先占槽再投递。第二回合只能等 | `host/turns/index.ts:1024-1035`；`docs/arch/001-architecture.md:290`、`:491`；`docs/arch/003-…:65` |
| **会话 id 到不了调度器**：`deliver` 只拿不透明的 `BackendSession`；续接 id 由各适配器自己经 `knownSession(botId, roomId)` 读 | `host/turns/index.ts:963`、`:979`；`host/backends/claude-stream-json/index.ts`（`--resume` 拼装 `:400`）、`host/backends/dsh-agent/index.ts:226-231` |
| `BotBackend.open` 契约「同一 (bot, 房间) 第二次 open 交回**同一个**会话」；turns 的缓存命中同义 | `host/ports.ts:171-176`；`host/turns/index.ts:813-817` |
| 审批 / 提问 / 活动的归属「槽位优先，点名的回合次之」；活动信号不点名回合（`ownerOf(…, '')`） | `host/turns/index.ts:647-655`、`:663`、`:693`、`:727` |
| I2 还在适配器里守了一遍：stream-json 的 in-flight 守卫直接抛 `TurnFailed`；cli-acp 一进程一回合；dsh-agent 每 Live 一个 `turnOpId` | `host/backends/claude-stream-json/index.ts:1460`；`host/backends/dsh-agent/index.ts`（`Live`） |
| stream-json 每回合从 `system/init` 帧取 `session_id` 并**写回行**（按 abort 门控）；dsh-agent / cli-acp 在 open 内写回 | `host/backends/claude-stream-json/index.ts:1179-1186`；`host/backends/dsh-agent/index.ts:232-234`；`host/index.ts:157-173` |
| stream-json 的 `open` 只建 Binding、**不 spawn**；子进程在 `deliver` → `runTurn` 才起（`--resume` 在 `buildStreamJsonArgs` 拼装）；`--resume` 的转录不在该 cwd → `RESUME_NOT_FOUND` → **回落新会话**（上下文丢，不是「按存量续」） | `host/backends/claude-stream-json/index.ts:1509-1538`、`:1103`、`:1476`、`:400`、`:124-125`、`:1476-1484` |
| `retry` 的 `table.update` 以 `...current` 展开——上一轮写下的键原样保留；`markDelivered` 的 `delivered + attempts + 1` 在一次 `update` 里写；`freeSlot` 固定调 `releaseCapacity()`；reserved 回合只在 `reserve` 时 `notify` 一次 | `host/turns/index.ts:1375-1378`、`:913-917`、`:800-803`、`:1279` |
| dsh 宿主自己的分叉边界：`latestCompletedPrefixBoundary`，**没有已完成回合就拒绝** `session/fork-unavailable` | `deepseek-harness/packages/api/session-controller/src/commands.ts:275-285` |
| `snapshotEvents` / `eventAt` 标注「new calls are prohibited」；非弃用的读是 `readEvents()`；回合位置由 `ctx.agents.turnBoundaryOf(session)` 给出；`Session` 类型**不暴露** `persistedEventCount`（grep 无命中），`createFromData` 在宿主注册表上有、插件的 `AgentRegistryLike` 没有 | `node_modules/@deepseek-ai/dsh-session/lib/types/session.d.ts:52-53`、`:63-64`、`:76`；`…/dsh-agent/lib/types/index.d.ts:260`、`:228`；`host/backends/dsh-agent/shared.ts:10-12` |
| `parentSource.endSeq` 大于父已持久化前缀 → 持久化拒绝；宿主把它封到 `persistedEventCount` | `deepseek-harness/packages/core/agent/src/index.ts:99-101`；`…/session-data/src/data.ts:216` |
| 工具 `pendingHandoffId` 按 I2 找该 bot **唯一** delivered 的交接回合（注释写明依赖 I2）；兄弟 `resolveDispatch` 多于一时抛 `AmbiguousDispatch` 要求 `dispatch_id`；外部 CLI 的工具调用只带 bot / 房间令牌（W-4），没有线别 | `host/tools/botTools.ts:122-129`、`:143-147`、`:97-101` |
| 派工默认仓库 `input.repo ?? room.defaultWorkingDir ?? bot.workingDirs[0]`；显式仓库白名单 `repoAllowed`（房间目录树 ∪ bot 目录树） | `host/dispatch/index.ts:500`、`:504`；`shared/domain/repos.ts:21`；003 N4 |
| cwd 由 turns 决定：`cwdOf = roomDefaultWorkingDir ?? bot.workingDirs[0]`；后端只加 fallbackCwd | `host/turns/index.ts:744-745`；`host/backends/index.ts`（`defaultFallbackCwd`） |
| 会话缓存命中要求 `cached.cwd === cwd`，否则丢掉重开（003 F3） | `host/turns/index.ts:812-820` |
| 名额上限的受害者过滤「槽位空闲的会话」；dsh-agent 不能带 cwd 续会话 → 换目录 = 新会话丢一次上下文 | `host/turns/index.ts:761-763`；`host/backends/dsh-agent/index.ts:170-177` |
| `backends` 行的 `sessions[]` 项只有 `{ roomId, sessionId }`；`withSessionEntry` 整项替换，换后端种类整体重来 | `host/storage/records.ts:398`；`host/backends/session-key.ts:21-24` |
| 行的读 / 删：`knownSessionOf` 要求行种类 = 当前绑定；`forgetRoomSession` 删条目、失败传播（Z-1） | `host/index.ts:174-178`、`:193-197` |
| `GitWorktree.prepare` = `rev-parse HEAD` + `worktree add -b`，目录 `<repo>/.agents/worktrees/<branch 斜杠换横线>`；`remove` = `worktree remove --force`（只删目录，分支留）。派工已用：分支 `bot-rooms/disp_…`；failOpen 归还 | `host/backends/git/index.ts:37-45`；`host/dispatch/index.ts:519`、`:526`、`:544` |
| 代码里**没有任何** `.gitignore` / `.git/info/exclude` 处理；只有本插件仓库自己的 `.gitignore` 忽略 `.agents/` | grep（host/ client/ shared/ tests/ 0 命中）；仓库根 `.gitignore` |
| 删除路径：clearHistory C2 `cancelRoom` → C3 `forgetRoom` + 逐成员 `forgetSession`（抛 → 提交点前）→ C5；remove / removeMember 同形但只记日志；删 bot 的 `afterRemove` 先 `backends.forgetBot`（删整行）再 `turns.forgetBot`，而 `turns.forgetBot` **只遍历 `sessions` 缓存**；启动清孤儿：「backend sessions」步按过滤整项删条目、孤儿 bot 行直接 `backends.forgetBot`，都只动行 | `host/rooms/index.ts:900-906`、`:849-856`、`:809`；`host/app/index.ts:131-137`、`:302-313`、`:315-321`；`host/turns/index.ts:1452-1458`；`host/index.ts:189` |
| 回合记录与 `markDelivered`：`delivered` + `attempts + 1` 在**一次** `table.update` 里写 | `host/turns/index.ts:910-917` |
| `cancelRoom` / `cancelBot` / `purgeOrphans` 遍历回合表；`settle` 是唯一预约出口，投递还在适配器里时不还槽 | `host/turns/index.ts:1095-1153`（`:1151`）、`:1082-1093` |
| 看板条目 `TurnBoardEntryDto` 只有 operationId / roomId / botId / state / postId / since / updatedAt / catchUpBytes / activity——**没有线别**；客户端按条目迭代运行行（一个 bot 多条运行行已支持） | `shared/protocol/dto.ts:332-345`；`host/api/dto.ts:94-103`；`client/stream/Stream.tsx:145` |
| bot 灯对所有 reserved / delivered 条目取或——主线 + 分叉仍是「思考中」，不改 | `client/shell/botLight.ts`（`thinking`） |
| **后端分叉能力（F7，真机 ccb-dev 2.7.1，两次探测 2026-12-23）**：`--resume <id> --fork-session` → 新 session id、继承记忆、两个分叉并行运行；从**另一个 cwd** 分叉失败（exit 1）。**第二次探测**：主线进程**正在跑同一 session** 时分叉——拿到新 id，分叉**看得到进行中的回合**（它自述只完成了 12 步中的 1 步），5 s 答完，主线 37 s 后正常结束。「父进程在跑时分叉」与「继承含进行中回合」因此都是**已证实的事实**，不再是假设 | 用户探测；分歧七 / L24 据此改写 |
| 子路径变体的前提：`GitWorktree.prepare(repo, branch)` 的目录 = `${repo}/.agents/worktrees/<branch 换横线>`，`repo` 由调用者给——传外层仓库根，副本就落在仓库根之下而不是房间目录里；代码里没有任何「房间目录是否仓库根」的判断 | `host/backends/git/index.ts:37-45`；`rev-parse --show-toplevel` 返回 realpath（符号链接两侧要 realpath 后比） |
| `recordSession` 经 `sessionWrites` 链 + `withSessionEntry` **一次** `update` 写 `{ roomId, sessionId }`；`onSession` 由适配器在 id 落地时调（stream-json 是 `deliver` 内的首个 init 帧）——所以「id 与路径一次写」的落点就在这里，不需要新的写入时机 | `host/index.ts:157-173`；`host/backends/session-key.ts:21-24`；`host/backends/claude-stream-json/index.ts:1179-1186` |
| **dsh 分叉原语**：`buildForkSeed(events, boundary)` 复制 `[0..boundary]` 前缀、追加 `session/end-seed {inherited:true}`、用 `forked` 关闭开着的尾；`buildForkCreation` 给出 `seed` / `inheritedEventCount = at+1` / `parentSource.endSeq = min(at+1, persistedEventCount)`，子继承父的 cwd 除非 meta 覆盖；父可以是活的（copy-on-create，只共享已持久化前缀）——但插件拿不到 `persistedEventCount`，主线在跑时 `endSeq = at+1` 可能被拒（§4.2 ③ 因此**不带 `parentSource`**） | `deepseek-harness/packages/core/session/src/fork.ts:21-30`；`…/session-data/src/data.ts:197-229`（`:216`、`:219`）；`…/agent/src/index.ts:99-101` |
| 插件侧的分叉入口：`registry.create({ sessionId, meta, setup })`；`CreateAgentOptions` 已含 `meta.{cwd,parentSession,isSeeded}` / `inheritedEventCount` / `seed` / `parentSource`；插件的 `AgentRegistryLike.create` 直接取 `Context['agents']['create']` 的参数类型——**无需改类型**（走宿主同款 `source.data.fork` + `createFromData` 才需要加 `createFromData`，本文不走） | `host/backends/dsh-agent/index.ts:229-231`；`…/agent/src/index.ts:67-133`；`node_modules/@deepseek-ai/dsh-agent/lib/types/index.d.ts:72-92`、`:228`；`host/backends/dsh-agent/shared.ts:10-12` |
| ACP 适配器的方法表只有 `session/new` / `load` / `resume` / `prompt` / `cancel`，**没有 `session/fork`**，仓库里没有可核对的 ACP schema | `host/backends/cli-acp/index.ts:36-45` |
| 所有触发都汇到 `reserve → pushFifo → pump`：post、handoff_result、handoffEval、wake、009 回执（`handoff_failed` / `worker_failed`） | `host/rooms/index.ts:437`、`:447`、`:278`、`:619`、`:650`、`:675`、`:589`、`:699`；`reserveFresh` `:657-661` |
| 钉死 I2 的用例：「同一 bot 被两帖 @，第二回合在第一回合之后跑（I2 slot + FIFO）」 | `tests/app/post-flow.test.ts:74` |

**量化约束**

| 项 | 值 | 来源 |
|---|---|---|
| 每 (bot, 房间) 同时线数 | 1 主线 + ≤ `turnForksMax` = 2 分叉（F2 的 3 条）；Config `turns.maxForks` 覆盖，0 = 不分叉 | §9 F2 |
| 第 N+1 个触发 | 留在 FIFO（队首不越位——代价见分歧十三），任一线空出时 `pump` 再判 | §4.1 |
| 进程 / agent 最坏数 | `sessions.maxOpen`（10）× (1 + 2) 每 (bot, 房间) 键；全局分叉总数另有派生上限 `maxOpen × maxForks`（`maxOpen = 0` 则不限）。**该上界依赖 L10**：有活分叉的键不被驱逐，全忙时新键的主线 open 等 `turnWallMaxMs` 后 `BackendOpenError`（可重试） | `shared/protocol/limits.ts:22`、`:31`；`host/turns/index.ts:775-778`；L10 |
| 分叉的 token 成本 | 每条分叉 = 继承的转录 + **一整个补课窗口**（尾 40 帖、≤ 24k 字符，全是主线已有内容） | `shared/protocol/limits.ts:11-12` |
| 分叉会话寿命 | 恰一个回合（`deliver` 返回即关）；不缓存、不计名额 | §9 F1 |
| 副本成本 | 每个曾开会话的 (bot, 房间) 一份检出（共享对象库；子路径变体检出的是**整个外层仓库**的 HEAD）；`git worktree add` 秒级，首次 open 变慢；首次 open 失败 / 行写失败时副本立即删（L13 / L25） | §9 F3 |
| 回复顺序 | 同 bot 同房间的帖子不再单调（主线与分叉交错）；I1 帖子序号仍严格单调 | — |

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **主线（trunk）** | (bot, 房间) 的那个长期会话（今天的 `sessions` 缓存 + 行里的续接 id）；它的回合占 `slots` |
| **分叉（fork）** | 主线忙时从主线会话分出的一次性会话，继承到分叉点的对话，只服务一个回合；`fork: n` 是它的序号（1..maxForks） |
| **分叉点（boundary）** | 分叉继承到哪：claude 由 CLI 决定（`--fork-session` 复制当时的转录）；dsh 取最近一个**已完成**回合的末尾（主线正在跑的半截不被继承，宿主自己的默认） |
| **线（line）** | 主线或一条分叉；每条线同一时刻至多一个 delivered 回合。一个回合跑在哪条线上**只是内存事实**（`forks` / `lineOf` 两张表），回合记录上没有它（§10-1 已答） |
| **会话工作副本** | 会话创建时为它建的 git worktree；会话的 cwd；寿命 = 会话（不是回合） |
| **存量会话** | 行里没有 `worktreePath` 的会话——升级前建的，住房间目录，永不迁移 |
| **仓库根 / 子路径变体** | `repoRootOf(dir)` = 在 `dir` 跑 `git rev-parse --show-toplevel`、两边 realpath 后比较：等于房间目录 → 普通副本（cwd = 副本根）；不等 → **子路径变体**（§10-2 已答）：副本建在外层仓库根之下，cwd = `<副本>/<房间目录相对仓库根的路径>`（N13） |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | **`slots` 只表示主线；分叉在同键的 `forks` 表里**（`forks: Map<key, Map<operationId, n>>`）。分叉数 < `maxForks`（且全局活分叉数 < `maxOpen × maxForks`）才认领；认领与 `pump` 同步（一次 `pushFifo` 的第二次 pump 不会多数一条）；分叉的释放走 `releaseFork(key, op)` = `forks.free` + `notifyQueued`（只删 forks 条目，**不 `releaseCapacity`**——分叉不计名额，唤醒容量等待者是空醒）；主线 `freeSlot`（`:800-803`）在清路径里顺带删 forks 条目 | `pump` 的线判定（§4.1）；`fork.ts` 的 `free` / `index.ts` 的 `releaseFork`；用例：第四条排队、分叉结束即补位、崩溃路径也归还、分叉释放不唤醒容量等待者 |
| N2 | **I2 改写**：每 (bot, 房间) 同一时刻 ≤ 1 个 delivered **主线**回合 + ≤ `turns.maxForks` 个 delivered **分叉**回合；主线空闲时触发永远走主线（FIFO 对主线成立）。设计 001 I2、003 N3 加注 | `slots.has(key)` 判主线、`forks.get(key)?.size` 判分叉 |
| N3 | **分叉是普通回合**：完整 TurnRecord，同一 `settle` / `cancel` / `cancelRoom` / `purgeOrphans` / F17 重放 / 008 计时器与环 / 009 回执；**记录上没有线别**（§10-1 已答）——`markDelivered` 与主线投递是同一次调用、同一写法（`delivered + attempts + 1`），线别只在内存：活分叉在 `forks` 表（N1，管容量），徽标用 `lineOf: Map<operationId, n>`（`pump` 认领时写：走主线 → delete、走分叉 → set；`releaseMemoryOf` 清，寿命 = 008 的环，E-5）。`retry` 因此**不需要任何分叉清理**（`...current` 带回的记录本来就没有线别，`:1375-1378` 无害） | `markDelivered` `:913-917` 不变；`boardEntryOf` 从 `lineOf` 读；`cancelWhere` 遍历表；用例：分叉 done 后看板仍带 `fork`、同一 opId 重试走主线后不带 |
| N4 | **分叉会话一次性、id 不落盘**：带 `fork` 的 `open` 返回新会话，不进 `sessions` / `opening`、不计名额、不经 `onSession` 写回、随 `deliver` 返回关闭。行里只有主线 id + `worktreePath`（F6），且两者**一次写** | 三个适配器的分叉路径按 `fork` 门控写回 |
| N5 | **分叉 cwd = 主线 cwd**（F4 / F7）：turns 把 `sessions.get(key).cwd` 传给分叉，不重算 `cwdOf` | `deliverFork` 构造 input |
| N6 | **归属按线**：分叉的 sink 关闭自己的 operationId（审批 / 提问 / 活动只归它，回合已终 → fail closed `:665` / `:695` 不变）；主线 sink 仍槽位优先（W-3 不变） | `sinkFor(botId, roomId, line?)` |
| N7 | **副本 = 会话寿命**：会话创建时、`open` **之前**建目录（CLI 按 cwd 归档转录，会话必须生在副本里）；行条目 `{ roomId, sessionId, worktreePath }` 在 id 落地时（`onSession`）**一次写**，绝不写「有路径无 id」的条目（§10-1）；副本建好到写行之间只有内存表 `preparedWorktrees` 知道它；条目离开行时目录删（分支留）；名额驱逐不是替换（id 与副本都留） | §4.3 / §4.4；`preparedWorktrees` 只在 `prepare` 成功后 set、写行成功 / 回落（L13 / L25）时 delete；`closeThrough` 不删条目 |
| N8 | **存量不迁移**：条目无 `worktreePath` → cwd = 今天的 `cwdOf`，直到被替换；房间目录不是仓库 → 不建、每目录记一次日志、该会话终生按存量对待 | `sessionCwdOf`；`worktreeUnavailableDirs` |
| N9 | **不写人类仓库的跟踪内容**：不写 `.gitignore`、不自动提交、合并、推送；副本删除 = `--force`，未提交改动丢弃。**唯一的写**是 `.git/info/exclude` 加一行 `.agents/worktrees/`（§10-3 已答：本地、不入库、幂等、可逆；`prepare` 顺带做，派工副本也受益；写失败只记日志，不让 `prepare` 失败） | `GitWorktree.prepare` 开头的 `excludeWorktrees(repo)`；`remove` 不动那一行（别的副本可能还在） |
| N10 | **只从主线分**：分叉的回复再 @ 人 → 目标 bot 走它自己的线判定；分叉没有分叉 | `pump` 只对 `slots` 判忙 |
| N11 | **一条回合只分叉一次**：分叉被拒的回合进内存表 `forkRefused: Set<operationId>`，`lineDecisionOf` 对它返回不可；回合 `settle` / `releaseMemoryOf` / `dispose` 时清 | `lineDecisionOf` 多一个输入；回队头后**立即** `pump`（`forkRefused` 已登记 → 槽空则当主线接走，槽忙则停在 `trunk-busy`，无热循环；trunk 消失 / 遗忘代数路径归队后同样 `pump`；真机修复 M-44） |
| N12 | **派工与会话副本**：有副本的 (bot, 房间) 会话，bot 派工的默认仓库 = 该副本**根**（不是房间目录；子路径变体下也不是 bot 的 cwd 子目录——`git worktree add` 要从仓库根建分支）——**基点**是它的 HEAD，**落点**是主仓库根之下、与会话副本**并列**（`GitWorktree.prepare` 按 `--git-common-dir` 取主仓库根；第二版实现修订，L29）；显式 `repo` **不得落在任何会话副本之内**（003 N4 白名单加一条排除——嵌套 worktree 会随外层 `--force` 删除而留在仓库 worktree 表里，之后 `remove` 失败）；010 的 follow-up 轮照旧共享第 1 轮的目录。**两侧 realpath**（审查修订）：行里的副本路径是 `--show-toplevel` 的 realpath，而模型写的 `repo` 可能经由符号链接（macOS `/tmp`、链接的仓库）——纯字符串前缀会让同一目录比不相等，排除落空；`dispatch.start` 用 `realpathDeep` 把 `repo` / 房间目录 / bot 目录 / 副本列表都 realpath 后再问 `repoAllowed`（领域函数保持纯） | `DispatchDeps.sessionWorktreeOf?`；`repoAllowed` 加排除；dispatch 单测（含符号链接一例） |
| N13 | **子路径变体**（§10-2 已答）：房间目录在某仓库里但不是它的根 → 副本从**外层仓库根**建（`repoRootOf(base)`，realpath 比对），bot 的 cwd = 副本里的**同名子路径**；子路径在副本里不存在（未跟踪 / 还没提交——副本是 HEAD 的检出，所以「不存在」与「未跟踪」是同一件事）→ cwd = 副本根 + 每房间一次 `session.worktreeSubpathMissing { rel }`。房间目录在同一仓库里挪动 → 副本不变、只换子路径；换到别的仓库 → L17 替换 | `sessionCwdOf` 的 `subpathOf(path, base, root)`；用例：子路径存在 / 缺失 / 同仓库挪动 / 换仓库 |

## 3. 边界与接口契约

依赖方向不变；改动全是加法（ADR-3），登记 `CONTRACT-CHANGE-REQUESTS.md`「Applied by design 011」。

| 接口 | 现在 | 改为 |
|---|---|---|
| `TurnRecordSchema`（`host/storage/records.ts`） | 无 `fork` | **不变**（§10-1 已答：回合记录不加线别）。`toTurn` / 领域 `Turn` 同样不变；看板条目的 `fork?` 由 `boardEntryOf` 从内存 `lineOf` 取（N3），reserved 条目与重启后的条目没有这个键。用例钉死「记录里出现 `fork` 键会被 schema 剥掉」 |
| `BackendRecordSchema.sessions[]`（`:398`） | `{ roomId, sessionId }` | `{ roomId, sessionId, worktreePath?: string }`——`sessionId` **保持必填**，`worktreePath` 缺省 = 存量会话；id 与路径在 `onSession` 的**一次** `update` 里写（N7）。**已批准**（§10-1；CLAUDE.md 原则 5，010 的 `followUpOf` 先例） |
| `withSessionEntry`（`host/backends/session-key.ts:21-24`） | 整项替换 | 签名 `+= worktreePath?: string`：有路径 → `{ roomId, sessionId, worktreePath }` 一次替换；没带路径（stream-json 之后每回合的 init 帧、驱逐后重开）→ **保留**同房间既有条目的 `worktreePath`（换种类仍整体重来，路径随之丢 → 该会话按存量）。没有「只写路径」的入口，所以第一版的 `withWorktreeEntry` 不需要 |
| `TurnBoardEntryDtoSchema`（`shared/protocol/dto.ts:332-345`） | 无线别 | `+= fork?: number`（分叉 n）、`queuedReason?: 'lines-full' \| 'no-fork' \| 'trunk-busy'`（reserved 且队首、主线忙、不能分叉的原因——F7「房间显示原因」；`trunk-busy` = 主线会话未就绪 / 尚无可分叉边界，中性文案）；`boardEntryOf` / `subscribe.turnBoardEntry` 条件展开；**状态变化时对排队中的 reserved 回合重推**（§4.6） |
| `BotBackendInput`（`host/ports.ts:15-24`） | `{ bot, cwd, roomId? }` | `+= fork?: { readonly turnOpId: string }`（为这一回合开主线的分叉：继承到此刻、同 cwd、不回写 id、随回合结束） |
| `BotBackend.open` 契约（`:171-176`） | 第二次 open 交回同一会话；stream-json 的 open 不起进程 | 「……**除非** `input.fork` 存在：那时返回一个新会话，**且分叉动作在 open 内完成并被拒即抛**」（stream-json：spawn `--resume <主线 id> --fork-session`，open 等三件事的第一件——首个 `system/init` 帧（拿到新 id，只记内存）、子进程在消息前退出（拒绝 / 崩溃 → 可重试拒绝）、静默窗口 `forkHandshakeMs` 到点且子进程仍活（真机 ccb-dev 2.7.1 的健康分叉读到 stdin 消息后才吐 init，故接受；迟到的 init 也只记在分叉 Binding 上）；子进程留到 `deliver` 写入 user 消息；dsh：`registry.create`；ACP：`session/fork`）。这样拒绝发生在 `markDelivered` 之前 → L2 的「不失败、不计 attempts」对三个后端都成立 |
| `BotBackend` | — | `+= canFork?(botId, roomId): boolean`（同步、永不抛；**定义（审查修订：只答永久的一半）**：该后端**能不能**分叉这条主线——`false` 仅当已知不能：键 `forkless`、ACP agent 未广告 `session/fork`、注册表没有 `turnBoundaryOf`；缺省 / false → 排队 `no-fork`）**与** `+= forkReady?(botId, roomId): boolean`（**瞬态的一半**：续接 id 已知（claude）、日志有已完成回合（dsh）、agent 已答 `initialize`（ACP）；false → 并入 `trunkReady` → 排队 `trunk-busy`，id 落地 / 回合完成后再判；缺省 = 只要主线会话已缓存且无 open 在途就算就绪）。拆开是为了分歧三：支持分叉的后端在首轮未完成 / id 未落地时**不得**显示「后端不支持分叉」。F7 的 ACP 回退 = 永不带 `fork` 去 open） |
| `GitWorktree`（`:195-197`） | `prepare` / `remove` | `+= repoRootOf?(dir): Promise<string \| undefined>`（在 `dir` 跑 `rev-parse --show-toplevel`，与 `dir` **两边 realpath 后**返回仓库根——`--show-toplevel` 返回 realpath，符号链接房间 / macOS `/tmp` 字符串不等；非仓库 → `undefined`；等于 `dir` = 房间目录就是根）、`list?(repo): Promise<readonly string[]>`（`worktree list --porcelain` 的路径；供启动清孤儿）、`prune?(repo): Promise<void>`（`remove` 抛且目录已不存在时的回落）、`exists?(path): boolean`（审查修订：行里的副本目录是否还在，L16；缺省 `existsSync`，路径不在磁盘上的替身从自己的表答）。`prepare` **内部**先 `excludeWorktrees(repo)`：把 `.agents/worktrees/` 幂等加进 `<repo>/.git/info/exclude`（§10-3 已答；文件 / 目录不存在就建；已含该行不重复；任何失败只记 `session.worktreeExcludeFailed` 一次，`prepare` 照常）。第一版的 `isRepoRoot?` 被 `repoRootOf?` 取代（子路径变体需要的是根，不是一个布尔） |
| `TurnsDeps`（`host/turns/index.ts`） | — | `+= maxForks?`、`worktree?: GitWorktree`、`sessionEntryOf?(botId, roomId)`（读行的条目）、`sessionEntriesOf?(botId)`（读整行 `sessions[]`——`forgetBot` 删副本按行，不看缓存）。第一版的 `onWorktreeReady?` **删除**（行不再在 `open` 之前写）。`BotBackendDeps.onSession`（`host/index.ts` 的 `recordSession`，`:157-173`）**带副本时返回可等待的 promise**：`recordSession` 先向 turns 问 `preparedWorktreeOf(botId, roomId)`（经 `app?.facade`，与 `storedKind` 同法晚绑定），有路径 → `withSessionEntry(current, kind, roomId, id, path)` 一次写（`sessionWrites` 链 + `withStorageRetry` **有界重试一次**），成功 → turns 删 `preparedWorktrees` 条目；失败 → reject、**不吞**（今天只记 `backend.sessionRecordFailed`），由适配器 / turns 按 L13 回落。无路径时照今天 fire-and-forget |
| `DispatchDeps`（`host/dispatch/index.ts`） | — | `+= sessionWorktreeOf?(botId, roomId): string \| undefined`（读行的 `worktreePath`）：有值 → 派工默认仓库 = 它（副本根，N12）；`shared/domain/repos.ts` `repoAllowed` 加一条排除「`repo` 落在任何会话副本之内」；派工的 `prepare` 顺带写 exclude（§10-3） |
| `Config.turns`（`host/index.ts`） | `{ maxWallMs }` | `+= maxForks: z.number().min(0).max(LIMITS.turnForksHardMax).default(LIMITS.turnForksMax)`（`.max` 同 `maxWallMs` 的 `.max(MAX_TIMER_MS)`，`host/index.ts:67`）→ `AppOptions.maxForks` → `TurnsDeps.maxForks` |
| `LIMITS`（`shared/protocol/limits.ts`） | — | `+= turnForksMax: 2`、`turnForksHardMax: 8` |
| **实现时追加**（设计没列，`DECISIONS.md` M；均已登记 `CONTRACT-CHANGE-REQUESTS.md`） | — | `ClaudeStreamJsonLimits.forkHandshakeMs`（默认 5 000 ms；S3 曾为 `forkInitWaitMs` 30 s，2026-12-24 真机修复改为「首三件」竞速的静默窗口，M-18 / M-43）：`open` 等三件事的第一件——首个 `system/init` 帧（接受）、子进程在消息前退出（拒绝 / 崩溃 → 可重试 `BackendOpenError`，带 stderr 尾巴 / result 原因，L2）、窗口到点而子进程仍活（真机 ccb-dev 2.7.1 读到消息后才吐 init：接受）；窗口必须长于真实拒绝退出（~2 s）；胜出分支 `clearTimeout`（M-42）；子进程令牌身份 `SpawnIdentity.turnOpId?` → `CliIdentity.turnOpId?` → `PromptRequestInfo.turnOpId?`（分叉子进程的提问 / 权限请求要落回分叉自己的队列，否则与主线同一 `{botId, roomId}` 身份会落到主线，M-19）；`TurnBodyInput.fork?: boolean`（分歧七前言的开关，M-32）；`SessionRecorder` 端口类型（`onSession` 的可等待形状，上面 `TurnsDeps` 行已述）；`TurnsFacade` += `lineOf` / `preparedWorktreeOf` / `worktreeRecorded` / `worktreeRecordFailed` / `sessionIdLanded`（审查修订：`record` 写完行——带不带副本——都调它，= `notifyQueued` + `pump`，L1 的「id 落地 → 重推 → pump」由此落地）；`CwdPlan` 第三种 `replace`（行有路径而房间目录已不在任何仓库，L17 → L12）；`BackendRegistry.disposeRoomOfKind?` / `BackendsRegistry.disposeRoomOfKind`（换绑后端种类时只让**旧**种类关会话，§4.4）；`DispatchDeps.sessionWorktreesOf?`（`repoAllowed` 要排除**每个**会话副本，`sessionWorktreeOf` 只点名一个，N12）；`GitWorktree.remove` 在**拥有该 worktree 的仓库里**跑 git（从别的 cwd git 答「not a working tree」，派工的 failOpen 归还此前静默失败）；`GitWorktree.prepare` 的**落点 = 主仓库根**（`rev-parse --path-format=absolute --git-common-dir` 的父目录）、**基点 = `repo` 的 HEAD**——派工副本与会话副本并列，不是嵌套（L29 / M-41）。新文件：`host/turns/{lines,fork,worktree}.ts`、`host/session-row.ts`（`recordSession` 与两个删除闭包，从 `host/index.ts` 抽出）、`host/worktree-paths.ts`（路径事实）、`host/backends/git/exclude.ts` |
| `BackendSession` / `TurnTrigger` / `RoomCommand` / `CardRecordSchema` | — | **不变**（分叉的关闭由适配器在 `deliver` 返回时自己做，不加 `dispose`） |

## 4. 数据流

### 4.1 触发 → 分叉还是排队（唯一判点 = `pump`，`host/turns/index.ts:1024-1057`）

```
任何触发（post :437/:447 · handoff_result :278 · handoffEval :619/:650 · wake :675 · 009 回执 :589/:699）
  → reserve → pushFifo → pump(key)
pump：slots 空 → 占槽 → deliver(T)                                  （今天，主线）
      slots 被占 → 对队首 reserved 回合 T 判 lineDecisionOf({ forks: n, maxForks, globalForks, canFork, trunkReady, refused: forkRefused.has(T) })：
         可分叉 → n = 最小空槽 → forks.get(key).set(T, n)（同步）→ notifyQueued → void deliverFork(T, n) → 再判新队首（循环）
         不可   → 留在 FIFO → return（queuedReason 不写表，由 boardEntryOf 派生：
                    'lines-full' 分叉数满 / 全局分叉满 · 'no-fork' canFork 为假（永久：forkless / 未广告 / 无边界） ·
                    'trunk-busy' 主线 open 在途 / 行里尚无主线 id / 无已完成回合（forkReady 假）/ 该回合曾被拒）
```
判定抽成纯函数 `lineDecisionOf` 放 `host/turns/lines.ts`（`host/turns/index.ts` 已 1582 行）；输入里 `trunkReady`（`sessions.has(key)` 且 `opening` 无该键，**且适配器的 `forkReady` 为真**——续接 id 已知 / 有已完成回合 / 能力已答）与 `refused` 由 turns 自己算，`canFork`（永久）与 `forkReady`（瞬态）问适配器；`pump` 是一个循环：**每次认领（主线或分叉）都对排队中的 reserved 回合重推并再判新队首**，直到队首只能等（审查修订，M-15）；分叉投递放 `host/turns/fork.ts`，经 J-8 式 `internals` 缝触碰闭包。`queuedReason` 由 `boardEntryOf` 在推送时按内存状态附加，不持久；认领走分叉的同一同步步写 `lineOf.set(opId, n)`（走主线则 `delete`），`boardEntryOf` 从它取 `fork`（N3：记录上没有线别）；**分叉 settle、`onSession` 落地、`forkless` / `forkRefused` 变化时对该键排队中的 reserved 回合再 `notify(reserved)` 一次**（今天 reserved 只在 `reserve` 时推一次，`:1279`，否则房间显示过时原因）。队首不可分叉时 pump 直接 return（队首不越位，分歧十三）。

### 4.2 分叉回合（`deliverFork(turn, n)`）

① 守卫同主线（bot 在 / 是成员 I20 `:950-955` / 清空点 `:957-960`）。② `trunk = sessions.get(key)`——必在（主线忙碌 = 已投递 = 会话已缓存）；`opening` 在途（槽已占、会话未落）→ `trunkReady` 为假 → 排队（`'trunk-busy'`）。③ `backend.open({ bot, roomId, cwd: trunk.cwd, fork: { turnOpId } }, sinkFor(botId, roomId, { turnOpId }))`：**分叉动作在这里发生**——stream-json 当场 spawn `--resume <主线 id> --fork-session`，`open` 等首三件之一：首个 `system/init` 帧（接受，新 id 只记分叉 Binding 的内存）、子进程在消息前退出（拒绝 / 崩溃 → 可重试 `BackendOpenError`，带 stderr 尾巴 / result 原因）、或静默窗口 `forkHandshakeMs` 到点而子进程仍活（真机 ccb-dev 2.7.1 读到消息后才吐 init：接受，子进程留着给 `deliver` 写 user 消息，迟到的 init 只记内存）；dsh-agent `registry.create({ meta: { cwd: trunk.cwd, parentSession: 主线 id, isSeeded: true }, seed: buildForkSeed(events, boundary), inheritedEventCount: boundary + 1 })`，其中 **boundary = `ctx.agents.turnBoundaryOf(session)`** 给的最近一个已完成回合的位置、**events = `await session.readEvents()`**（`snapshotEvents` / `eventAt` 已标注 prohibited），**不带 `parentSource`**（插件拿不到 `persistedEventCount`，主线在跑时 `endSeq = at+1` 会被持久化拒绝 → 每次 L2；代价：子日志整份按副本存，存储重复）；ACP `session/fork`。不缓存、不进 `opening`、不计名额、走遗忘代数守卫（`:882-899`）。open 抛 → L2（此时还没 `markDelivered`，所以不失败、不计 attempts）；可重试拒绝回队头后**立即 `pump`**（`forkRefused` 已登记 → 槽空就当主线接走，槽忙则停在 `trunk-busy`，无热循环；不 pump 的话 trunk 在 open 期间已 settle 时回合会永远 `reserved`，真机修复 M-44）。④ `markDelivered(turn)`——与主线投递**同一调用、同一写法**（`delivered + attempts + 1` 一次写，`:913-917` 不变）；线别 n 已在 ① 认领时写进内存 `lineOf`，记录上没有它（N3）→ 008 计时器 / 环 / 卡全按 operationId。⑤ `session.deliver(input(turn), signal)`（正文前加一段固定前言，§6 分歧七）→ 结算映射同 `:977-993` → `freezeRing` → `runtime.delete` → 适配器在 `deliver` 返回时关闭分叉会话。⑥ `deliverFork` 与 `deliver` **同形**（`:1008-1021`）：正常路径不 settle——退出时**不**归还线别：入队 `turn-finished`，rooms 的 `settle` 归还线别（`releaseFork` = `forks.free` + `notifyQueued`）→ `pump`（下一条：主线空则成主线，否则再分叉 / 排队）；只有回合已终态 / 记录已删的路径（cancelRoom / cancelBot / purgeOrphans 先结算了它）才在 `deliverThrough` 退出时经同一个回调归还（审查修订：与主线槽位完全同形，M-1）。`lineOf` 条目**留着**：done 行与摘要行的「分叉 n」徽标靠它，直到 `releaseMemoryOf` 随 008 的环一起清（没有环的分叉——从未发信号的 done 行——留到 forgetRoom / forgetBot / dispose，用例 (k) 钉死）；重启后消失，§10-1 已答）；结算仍由 rooms `turnFinished` 经 `settle`（唯一出口 I17，`runtime.has` 守卫 `:1151`）完成后再落回复帖（`turnOpId` = 分叉回合），看板的 `done` 与回复帖次序因此与主线一致 → `handoffEval` 照常，失败 → 009 回执给 asker，asker 忙 → 它也分叉。主线只在下一轮的补课里看到分叉的回复。⑦ 工具归属：`pendingHandoffId`（`host/tools/botTools.ts:122-129`）按 I2 找唯一 delivered 的交接回合——主线交接回合与分叉交接回合同时 delivered 时会回错邮件；改为多于一个 → 抛 `AmbiguousPendingHandoff`、要求 `handoff_id`（照 `resolveDispatch` `:143-147` 的 `AmbiguousDispatch` 模式）；分叉前言提示「若回答交接，带上 `handoff_id`」。`currentRoomId`（`:97-101`）同房间多回合 → undefined → 退回作用域房间，无害，不改。

### 4.3 会话创建 → 工作副本（`openSessionOnce` `:851-901` 之前）

时序固定：**副本先于首次 open**（CLI 按 cwd 归档转录，会话必须生在副本里），**行条目在 id 落地时一次写**（§10-1 已答）。两者之间的窗口只有内存表 `preparedWorktrees: Map<key, path>` 知道副本的存在；崩在这个窗口里的副本由启动清孤儿 ③ 收（§4.4）。

```
repoRootOf(dir)  = worktree.repoRootOf(dir)（rev-parse --show-toplevel + 两边 realpath）；非仓库 → undefined
sessionCwdOf(bot, roomId)：
  entry = sessionEntryOf(botId, roomId)；base = cwdOf(bot, roomId)（:745）
  entry 有 worktreePath 且它在 repoRootOf(base) 之下（withinDirectory，W-12）
                                               → cwd = subpathOf(entry.worktreePath, base, root)（续在副本里；缓存比对 :814 也用它）
                                                 房间目录在同一仓库里挪动 → 副本不变、只换子路径（N13）
  entry 有 worktreePath 但不在该仓库之下        → 替换：删条目 + 删旧目录（F3）→ 视作下一行（L17）
  entry 有 worktreePath 但目录已不存在（手删 / prune，L16）→ 同上替换（审查修订：CLI 适配器的 mkdir 会把空目录当副本复活，行与副本从此不一致；记一次 session.worktreeMissing）
  entry 有 worktreePath 但房间目录已不在任何仓库 → `replace`：关旧会话、删条目 + 删旧目录，cwd = base（L17 → L12 的存量路径；审查修订）
  preparedWorktrees 有该键（本进程刚建、id 未落地）→ cwd = subpathOf(path, base, root)（重开走这里，不重复 prepare）
  entry 无 worktreePath（存量 / 非仓库）         → cwd = base（F5）
  entry 不存在                                  → root = repoRootOf(base)；有 → C3；无 → cwd = base
C3 branch = `bot-rooms/<botId>-<短 id>`（短 id 由插件铸，12 hex——agent 会话 id 此时还不存在）
   prepared = await worktree.prepare(root, branch)     ← 内部先写 .git/info/exclude 一行（§10-3；失败只记日志）
     失败 → logOnce('session.worktreeUnavailable', { roomId, base })，cwd = base，按存量对待（N8）
     成功 → 复查成员 / 代数（变了 → worktree.remove(prepared.path)，返回 undefined）
          → preparedWorktrees.set(key, path)
          → cwd = subpathOf(path, base, root) = join(path, relative(root, realpath(base)))
               子路径不存在（= 未跟踪，N13）→ cwd = path + logOnce('session.worktreeSubpathMissing', { roomId, rel })
然后 backend.open({ bot, roomId, cwd }) → 适配器 knownSession 读 entry.sessionId（新副本 = 无 → 新会话；驱逐后 = 有 → 在副本里续）
   open 抛 / 被守卫关掉（没有任何会话落地）  → worktree.remove(path)、preparedWorktrees.delete(key)、log session.worktreeDiscarded（L25）
   成功 → 适配器 onSession(botId, roomId, id) → host/index.ts recordSession 问 turns 的 preparedWorktreeOf(key)
        → 有路径：withSessionEntry(current, kind, roomId, id, path) —— { roomId, sessionId, worktreePath } 一次 update（有界重试一次）
             成功 → preparedWorktrees.delete(key)
             抛   → L13：关掉该会话、worktree.remove(path)、清表、cwd = base 重开一个新会话（条目无 worktreePath）
        → 无路径（stream-json 之后每回合的 init 帧）：照今天写 { roomId, sessionId }，保留既有条目的 worktreePath
```
`CachedSession.cwd` = 副本里的 cwd（普通副本 = 副本根；子路径变体 = 子路径），所以 003 F3 的 `cached.cwd === cwd` 比对稳定；期望 cwd 改为「`entry.worktreePath ?? preparedWorktrees ?? cwdOf`」经 `subpathOf` 算出。**行与副本必须一致**：stream-json 的转录按 cwd 归档，行无 `worktreePath` 而会话在副本里跑过 → 下次 `--resume <id>` 换回房间目录会 `RESUME_NOT_FOUND` → 回落新会话（`:1476-1484`）；dsh-agent 的 `registry.resume` 不接 cwd（`dsh-agent/index.ts:170-171`）会继续用那个副本，而启动清孤儿按「无行条目引用」把它删掉——所以 L13 不允许「行写失败仍在副本里开会话」，反过来说也**不存在「行里有路径、却没有会话」的条目**（§10-1：id 与路径一次写，`sessionId` 保持必填）。

**派工（003 N4 / 设计 010）**：有副本的会话，`dispatch.start` 的默认仓库 = `sessionWorktreeOf(botId, roomId)`（副本**根**——子路径变体下派工也从根开分支，不从不一定是仓库的子路径），而不是人类房间目录的 HEAD——否则 worker 从房间目录开分支，看不到 W 里的提交；显式 `repo` 仍过 003 N4 白名单（两侧 realpath 后比，审查修订），**另加一条排除：不得落在任何会话副本之内**（`.agents/worktrees/bot-rooms-<botId>-*`）。**基点与落点分开（第二版实现修订，L29 / M-41）**：基点是 `repo` 的 HEAD（所以 worker 看得到副本里的提交），落点永远是**主仓库根** `/.agents/worktrees/<branch>`——`GitWorktree.prepare` 用 `git rev-parse --path-format=absolute --git-common-dir` 取主仓库的 `.git`、取其父目录，并在那里跑 `worktree add`；派工副本因此是会话副本的**兄弟**，绝不是它里面的嵌套目录（嵌套目录会随外层 `--force` 删除一起消失却留在仓库的 worktree 表里成为 `prunable` 条目，之后 `remove` 答「not a working tree」——第一版实现正是如此）。派工自己的 `prepare` 也经同一个 `excludeWorktrees`（§10-3 顺带受益；linked worktree 的 `--git-path` 同样落在主 `.git/info/exclude`）。010 的 follow-up 轮照旧复制第 1 轮的 `repo / worktreePath`（J-2），不受影响。

### 4.4 替换 → 删副本（目录删、分支留）

| 路径 | 次序 |
|---|---|
| clearHistory C3（`rooms/index.ts:900-904`）/ removeMember（`:809`）/ remove（`:854-855`） | `cancelRoom`（分叉一并结算）→ `forgetRoom` + 逐成员 `forgetSession`：`closeThrough`（适配器 `disposeRoom` 关主线与分叉）→ `forgetStored`（写行删条目；Z-1 的传播不变）→ **`worktree.remove(path)`**（路径在 `forgetStored` 之前读；失败只记 `session.worktreeRemoveFailed`） |
| 删 bot（`app/index.ts:131-137`） | `afterRemove` 改为 `turns.forgetBot` **先于** `backends.forgetBot`（行被删后就读不到路径）：`turns.forgetBot` 的副本删除**按行**——`sessionEntriesOf(botId)` 读 `storage.backends.get(botId).sessions[]`，对每个 `worktreePath` 删目录（失败只记 `session.worktreeRemoveFailed`），**不看 `sessions` 缓存**（`:1452-1458` 只遍历缓存，被名额驱逐的会话不在里面——N7：id 与副本都留）；`backends.forgetBot` 再删整行（`host/index.ts:189`） |
| 换绑后端种类 | `recordSession` 的种类变化分支（`host/index.ts:165`，`withSessionEntry` 整体重来）在 `sessionWrites` 链内，此时旧种类的进程可能仍活在该副本里：先经**旧适配器** `disposeRoom(botId, roomId)` / `disposeBot` 关掉它，再对旧条目的 `worktreePath` 删目录（实现：这段在 `host/session-row.ts`，经 `disposeRoomOfKind(current.kind, …)`——注册表的 `disposeRoom` 会问**每个**适配器，而新适配器正在 `open` 中，cli-acp 的 Live 已登记，M-23 / M-27）。**前提（审查修订）**：turns 读行条目与 `knownSessionOf` 同一条规则——行种类 ≠ 当前绑定 → 当作没有条目，新种类的首个会话**绝不**开在旧种类的副本里（否则 id 落地时 `disposeRebound` 会把新会话脚下的目录删掉，L13 破），而是 prepare 自己的副本；`host/app` 的 `sessionEntryOf` 接线 |
| 启动清孤儿（次序固定） | ① 「backend sessions」步（`app/index.ts:302-313`）删条目**之前**先按该条目的 `worktreePath` 执行 `worktree.remove`（房间已删 / 非成员的副本由此清）；② 孤儿 bot 行（`:315-321`）在 `backends.forgetBot` **之前**同样先删该行每个 `worktreePath` 的目录（实现放在 `host/app/index.ts` 这一步里、紧挨 `backends.forgetBot` 之前，而不在注册表的 bot 行闭包里——`bot.remove` 路径的目录由 `turns.forgetBot` 按行删，一个目录只能有一个删除者，M-26）；③ **之后**新步「worktrees」：只负责崩在 `prepare` 与 `onSession` 写之间的孤儿（第二版：行条目在 id 落地时才写，所以这个窗口 = 整个首次 open，比第一版的「prepare → 行写」更宽）——对每个**仍在的**房间取 `repoRootOf(base)`（realpath 去重：同一仓库的多个房间只 `list` 一次），`worktree.list(root)`，路径在该仓库的 `.agents/worktrees/bot-rooms-<botId>-*` 之下且**没有任何行条目引用**的 → `remove`（派工的 `bot-rooms-disp_…` 名字不同，不碰；在途的首次 open 也在这个窗口里，所以这一步只在启动时跑、运行中不跑）；排在 ② 之前会让孤儿 bot 行仍「引用」副本而永不清理。`remove` 抛且目录已不存在 → `worktree.prune(repo)` 回落。房间已删且条目已丢的副本没有任何记录可定位 → 无人兜底（L15 接受） |
| 名额驱逐（`closeThrough` `:1208-1216`）/ 插件卸载 | **不删**条目，副本随会话 id 保留，下次在副本里续 |

### 4.5 客户端

`TurnActivityRunning` / `TurnActivitySummary` 头部加徽标「分叉 n」（`entry.fork !== undefined`）；主线行不加徽标（无噪音）；徽标来自 host 内存的 `lineOf`（N3）——进程重启后的 done 行没有它，客户端不为它特殊处理（§10-1 已答）；`Stream` 的 reserved 占位（`Stream.tsx:145`）按 `queuedReason` 换文案：`no-fork`「{name} 的主线在忙 · 排队中（后端不支持分叉）」/ `lines-full`「…（线数已满）」/ `trunk-busy`「{name} 的主线在忙 · 排队中」（中性，不提后端）；无 `queuedReason` 照今天「思考中」。locale +4 键（`activity.fork`、`stream.queuedNoFork`、`stream.queuedLinesFull`、`stream.queuedTrunkBusy`），zh / en；`members.followRoom` 文案改为「在房间目录的副本里工作」（`client/locale.ts:314` / `:597`）。botLight 不改。

### 4.6 失效协议

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| `forks: Map<key, Map<opId, n>>`（活分叉，管容量） | 分叉回合的 `settle`（正常路径，rooms 的 `turn-finished` 之后）/ `deliver` 退出（仅回合已终态或记录已删的路径）/ `releaseMemoryOf` / `dispose`；只在 `runtime.has` 为假后 | `index.ts` `releaseFork`（= `fork.ts` `free` + `notifyQueued`）一处归还（`freeSlot` 清路径顺带） |
| `lineOf: Map<opId, n>`（徽标用；记录上没有线别） | `pump` 认领时写（主线 → delete、分叉 → set）；`settle` 对**仍 reserved** 的回合删（从未投递就没有线别——被拒后取消的分叉不带徽标，审查修订）；`releaseMemoryOf` / `forgetRoom` / `forgetBot` / `dispose` 清（有环的与 008 的环同寿命，E-5；没发过信号的 done 分叉留到 forget / dispose，用例 (k)）；重启即空 → done 行无徽标（§10-1） | `pump` / `settle` / `releaseMemoryOf`；`boardEntryOf` 只读 |
| `forkRefused: Set<operationId>`（内存） | 分叉 open 抛（可重试型：dsh `create` 抛 / spawn 失败）时记——**按回合**，不是按会话；`lineDecisionOf` 对其中的回合返回不可，所以回队头后的 pump 不会二次分叉（否则 unshift → pump → fork → 抛 → unshift 热循环）；回合 `settle` / `releaseMemoryOf` / `dispose` 删 | fork.ts / settle |
| `forkless: Map<key, reason>` | 分叉 open 被「不支持」类（非重试型：ACP 无 `session/fork`）拒绝时记；`forgetSession` / `forgetRoom` / `forgetBot` 删（重启后重探一次） | fork.ts / forget 路径 |
| `queuedReason`（派生） | 每次推送按当前 `forks` / `forkless` / `forkRefused` / `canFork` / `trunkReady` 算；不存；**分叉 settle、`onSession` 落地、`forkless` / `forkRefused` 变化时对该键排队中的 reserved 回合重 `notify(reserved)`**（实现另加三处，M-15：**`pump` 每次认领后**（主线或分叉——认领改变后面每个回合读到的原因，且新队首要再判）；`pushFifo` 在它的 pump 之后也对排队中的 reserved 回合重推——否则一条被直接排队的回合（`lines-full` / `trunk-busy`）的第一个原因永远到不了线；主线的 open 返回后也 pump——在它 open 期间预约的回合否则要等到主线回合结束。优先级 `lines-full` → `no-fork` → `trunk-busy`；`maxForks: 0` 读作 `lines-full`；不在 FIFO 里的 reserved 回合（预约事件早于入队、open 在途的已认领分叉）没有原因） | `boardEntryOf` / fork.ts / `openSessionOnce` / `pushFifo` |
| `preparedWorktrees: Map<key, path>`（内存） | `prepare` 成功后 set；`onSession` 写行成功 / open 失败（L25）/ 写行失败（L13）/ 守卫关掉时 delete；重启清空（孤儿目录由 §4.4 ③ 收） | `openSessionOnce` / `recordSession` 回调 |
| `sessions[].worktreePath`（持久） | id 落地时与会话 id **一次写**（`onSession`，N7）；条目离开行时删；驱逐不动；之后的 init 帧重写 id 时保留 | `recordSession` / §4.4 |
| `worktreeUnavailableDirs: Set<string>`（内存） | `prepare` 失败的目录记一次；重启清空 | openSessionOnce |
| `subpathMissingDirs: Set<string>`（内存） | 子路径在副本里不存在的房间记一次日志；重启清空（每会话创建都重判，不是「终生」——用户提交该目录后下次替换即生效） | `openSessionOnce` |
| `forks` 对 `hasPending` / 名额受害者过滤 | 两处都算上活分叉：有活分叉的键不算空闲，不被驱逐 | `hasPending` `:1231-1237`、`:761-763` |

## 5. 失败路径

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| L1 | 主线会话未就绪：首轮 init 未到 / 行无主线 id / 主线 open 在途 / dsh 日志尚无已完成回合（L21） | `trunkReady` 为假 | 不分叉，留 FIFO；占位显示中性的「排队中（主线会话尚未就绪）」= `queuedReason: 'trunk-busy'` | 主线 id 落地 / open 返回 → 对排队回合重推 → pump |
| L2 | 分叉 open 失败：ACP 无 `session/fork` / dsh `create` 抛（父未落盘）/ `--fork-session` 子进程 exit 1（转录锁、父进程在写）/ spawn 失败 | `backend.open` 抛（**在 `markDelivered` 之前**——分叉动作在 open 内，§4.2 ③） | **不失败**：删 forks 条目、回合回 FIFO 队头（`unshift`）、不入 `runtime`、不计 attempts；可重试型错误 → `forkRefused.add(opId)`，**该回合不再二次分叉**（N11）；非重试型错误 → `forkless` 记该键；log `turn.forkRefused { reason }`；回队头后**立即 `pump`**（`forkRefused` 已登记，`lineDecisionOf` 不再分叉它：槽空就当主线接走，槽忙就停在 `trunk-busy`，无热循环；trunk 消失、遗忘代数路径的归队同样 `pump`。真机修复 M-44：trunk 在 open 期间先 settle 时，原实现只归队不 pump，回合永远 `reserved`。实现的分类，M-16：**可重试 / 最终**只看错误是不是 `retryable: false` 的 `BackendOpenError`——是 → 最终，`forkless` 按**会话键**记、`forgetSession` / `forgetRoom` / `forgetBot` 清；否则只按回合记 `forkRefused`，下一条别的回合仍可分叉。两种共用一个事件 `turn.forkRefused { operationId, botId, roomId, line, final, reason }`） | 主线空出后作为主线投递（槽已空则立即；`retry` 不涉及——回合仍 reserved）；重启后重探 |
| L3 | 线数已满（第 4 个触发） | `forks.size >= maxForks` | 留 FIFO，`queuedReason = 'lines-full'` | 任一线空出 → pump |
| L4 | `turns.maxForks = 0` | 配置 | 永不分叉，排队照今天（`queuedReason` 读作 `lines-full`）；**副本不受它影响**（没有副本开关，F3） | — |
| L5 | 分叉投递崩溃（deliver 抛非 TurnFailed） | pump 的 `.catch` 同款 `:1036-1054` | 清 runtime、冻结环、`settle failed`、`turn-finished`；`settle` → `releaseFork` 删 forks 条目（否则线泄漏 = F17 前的槽位楔死） | 可重试 |
| L6 | 分叉静默超时 / 天花板 / 用户取消 | 008 计时器 / `turn.cancel` | 与主线同：failed `timeout` / `ceiling` / cancelled；分叉会话随 `deliver` 返回关闭 | 可重试 |
| L7 | 分叉的审批 / 提问到达时该线已结束 | 分叉 sink 只认自己的 opId | fail closed：`unavailable` / denied（`:665` / `:695` 不变）；主线不受影响 | — |
| L8 | 清空 / 删房间 / 移出成员 / 删 bot 时分叉在跑 | `cancelWhere` 遍历表 | 每条分叉被 abort + settle；`closeThrough` → 适配器 `disposeRoom` / `disposeBot` 连分叉一起关；副本按 §4.4 | — |
| L9 | 分叉 open 在途时清空 / 移出 | 遗忘代数守卫 `:882-899` | 迟到的分叉会话立刻关闭、不缓存、不投递；回合仍 reserved → 回队头 | pump 重判 |
| L10 | 名额上限想关一个「主线闲置、分叉在跑」的会话 | 受害者过滤算上 forks | 跳过它，关下一个；**代价**：`maxOpen` 个键各挂一条长分叉即可让任何新键的主线 open 等到 `turnWallMaxMs` 后 `BackendOpenError`（`:775-778`，可重试）——这是「进程上界依赖 L10」的另一面；全局分叉上限 `maxOpen × maxForks` 只限进程数，不限这种占用 | 用户重试 / 分叉结束 |
| L11 | 主线结束、分叉还在跑、FIFO 又来一条 | pump | 新回合占主线槽成新主线；旧分叉继续（它分叉自更早的点）；两线同写一副本（F4 接受） | — |
| L12 | 房间目录不在任何 git 仓库里（`rev-parse --show-toplevel` 失败）/ 从未提交（`rev-parse HEAD` 失败）/ `worktree add` 失败 | `repoRootOf` 为 `undefined` 或 `prepare` 抛 | cwd = 房间目录，每目录记一次 `session.worktreeUnavailable`，条目无 `worktreePath`，该会话终生按存量 | 用户 git init / commit 后，下一次**替换**才建副本 |
| L13 | 副本已建、会话已开，`onSession` 的 id + 路径一次写失败（有界重试一次仍抛） | `recordSession` 的 promise reject | 记 `session.worktreeRecordFailed`，**关掉该会话、`worktree.remove(path)`、清 `preparedWorktrees`、cwd = base（房间目录）重开一个新会话**，条目无 `worktreePath`（按存量对待，下次在房间目录续；实现：`recordSession` 自己经 `TurnsFacade.worktreeRecordFailed` 做前三步再 reject——stream-json 形状永不回到 turns，光靠 rejection 目录还不回去；turns 以「本键的 `preparedWorktrees` 条目在 open 抛出时已经没了」认出 L13，不另加错误类；该键的拒绝留在内存直到会话被替换，M-24 / M-28）。按后端：dsh-agent / cli-acp 的 id 在 `open` 内落地、`open` 内 `await onSession` → 适配器关掉刚建的会话后抛，turns 认出「本键有 `preparedWorktrees`」→ 回落后重开一次，回合照常投递（不计 attempts）；stream-json 的 id 到**首个 init 帧**才落地（`deliver` 内、`markDelivered` 之后）→ 该投递 abort、结算 `failed`（可重试）、删副本，重试在房间目录开新会话（这一回合付一次 attempts）。不这样做的话：stream-json 在副本里跑过的转录按 cwd 归档，下次 `--resume <id>` 回到房间目录会 `RESUME_NOT_FOUND` 回落新会话（`:1476-1484`，上下文丢）；dsh-agent 的 `registry.resume` 不接 cwd（`dsh-agent/index.ts:170-171`）会继续用副本，而启动清孤儿按「无行条目引用」把副本删掉 → 会话 cwd 指向已删目录。**L13 的纪律不变：绝不留一个会话在行不认识的副本里** | 目录删失败 → 孤儿，启动「worktrees」步删 |
| L14 | 崩在 `prepare` 与 `onSession` 写之间（整个首次 open 都在这个窗口里） | — | 孤儿目录 + 分支；行里没有条目，所以 ① / ② 都不认识它 | 启动「worktrees」步（排在孤儿 bot 行之后）按 `list` 与行对照删（分支留） |
| L15 | 行写成功、目录删失败 | `worktree.remove` 抛 | 记 `session.worktreeRemoveFailed`；条目已删（真相在行）；不影响清空提交点 | 启动清孤儿再试（房间仍在）；`remove` 抛且目录已不存在 → `prune`；房间已删且条目已丢 → 无记录可定位，接受 |
| L16 | 行里有 `worktreePath` 但目录被人手删（`git worktree remove` / prune 同） | ~~spawn 在不存在的 cwd 失败~~ **审查修订**：CLI 适配器的 `open` 先 `mkdir -p` cwd，空目录会被当成副本复活而行仍说它是副本——所以由 turns 判：`worktree.exists(entry.worktreePath)` 为假 → 记一次 `session.worktreeMissing`，按 L17 替换（关旧会话、删条目、`remove` 抛则 `prune`、新副本、新会话） | 上下文丢一次（同 L17）；回合照常投递 | 自动；无需清空 |
| L17 | 房间目录换了仓库（或换到非仓库目录，此时 `repoRootOf(base)` 为 `undefined`）/ 在同一仓库里挪动 | `entry.worktreePath` 不在 `repoRootOf(base)` 之下 / 行有路径而 `root` 为 `undefined` / 在其下但 `relative(root, base)` 变了 | 换仓库：删旧副本 + 删条目 → 新副本、新会话（上下文丢一次，W-7 家族）；换到非仓库目录（审查修订）：`replace` 计划——先经适配器关旧会话，再删条目 + 旧目录，cwd = 房间目录、新条目无路径（= L12 的存量路径；`rev-parse` 瞬时失败同样付出一次上下文，接受）；同仓库挪动：副本不变、cwd 换成新的子路径（stream-json 的转录按 cwd 归档 → 同样回落新会话一次；dsh-agent 续接） | — |
| L18 | 重启时回合是 delivered 的分叉（F18） | 探测表是进程内存 → `unreadable` | unknown + 系统帖（与主线丢进程同款）；分叉 id 未存，不做转录恢复 | — |
| L19 | 重启时回合是 reserved 的（含曾被拒的分叉） | F17 重放 | 回合记录从来没有线别（N3，第二版）→ 重放后按当时线况重判（`forkRefused` / `lineOf` 都是内存表，重启后可再分叉一次；重启后的 done 行无徽标，§10-1 接受） | 自动 |
| L20 | stream-json 分叉的 cwd 与主线不同 | 构造上不可能（N5） | 适配器若发现不同 → `BackendOpenError('config', false)` | — |
| L21 | dsh 主线日志尚无已完成的回合（主线首轮正在跑） | `ctx.agents.turnBoundaryOf(session)` 无边界 | **与宿主默认一致**（`latestCompletedPrefixBoundary`，无则 `session/fork-unavailable`，`commands.ts:275-285`）：不分叉、留 FIFO（`'trunk-busy'`），不继承半截回合 | 首轮完成 → 可分叉 / 主线空出 |
| L22 | 旧客户端（未 ⌘R）收到 `fork` / `queuedReason` | zod 剥未知键 | 照常显示为普通运行行 / 「思考中」 | ⌘R |
| L23 | 旧 host 回滚读到带 `worktreePath` 的条目（第二版：回合记录没有新键，`sessionId` 仍必填，行照常解析） | zod 剥未知键 | 旧行为：会话回到房间目录（stream-json 的转录在副本里 → `RESUME_NOT_FOUND` 回落新会话，上下文丢；dsh-agent 仍按会话自己的 cwd 续在副本里）；副本目录与那一行 exclude 留在仓库里无人清（手工 `git worktree remove` / 删行即可）。回滚开关 `turns.maxForks: 0` 不需要回滚二进制 | 配置回滚优先于二进制回滚 |
| L24 | ~~claude 主线进程正在跑同一 session 时分叉被拒~~ **第二版：不是失败路径**——真机（2026-12-23 第二次探测）证实可行：新 id、分叉看得到进行中的回合、5 s 答完、主线 37 s 后正常结束 | — | 保留的只有它的前提：分叉 cwd = 主线 cwd（N5 / L20）。因为它看得到进行中的回合，分歧七的前言从「保险」变成**必需**（否则一条回复答两件事） | — |
| L25 | 副本已建、首次 open 失败（`BackendOpenError` / 等名额超时 / 被 Y-4 守卫关掉）——没有任何会话落地 | open 抛或返回 `undefined`，`preparedWorktrees` 有该键 | `worktree.remove(path)`、清表、记 `session.worktreeDiscarded`；回合照今天的 open 失败路径；下次触发重新 `prepare`（新短 id → 新分支；旧分支按 F3 留下，见 §8） | 可重试 |
| L26 | 子路径在副本里不存在（房间目录未被跟踪 / 还没提交；副本是 HEAD 的检出，所以两者是同一件事） | `existsSync(join(path, rel))` 为假 | cwd = 副本根 + 每房间一次 `session.worktreeSubpathMissing { rel }`；不替用户建目录（bot 在副本根工作，补课 / 前言不提） | 用户提交该目录 → 下一次**替换**生效 |
| L27 | `.git/info/exclude` 写失败（只读仓库、`.git` 不可写、`info/` 建不出） | `excludeWorktrees` 内部捕获 | 记一次 `session.worktreeExcludeFailed`；`prepare` 照常，副本照用（exclude 只是让 `git status` 干净，不是正确性依赖） | — |
| L28 | 外层仓库很大、子路径变体首次 `worktree add` 慢 | 首次 open 的时长 | 不另加超时（`git worktree add` 共享对象库，秒级到十几秒；首次 open 变慢是 F3 已接受的代价）；派工的 `prepare` 今天同样如此 | — |
| L29 | 派工副本建在会话副本**里面**（第一版实现：`prepare(repo = 副本根)` 把目录放在 `<副本>/.agents/worktrees/…`），会话副本随后被 `remove --force`（清空 / 移出 / 删房间 / 删 bot / 换绑） | 真 git 复现：目录随外层消失，`worktree list` 留下 `prunable` 条目；之后对该路径 `worktree remove` 答 `fatal: … is not a working tree`，010 的 follow-up 开轮 `WorktreeFailed` | **第二版实现消除（M-41）**：`GitWorktree.prepare` 的落点永远是**主仓库根**（`--git-common-dir` 的父目录），基点仍是 `repo` 的 HEAD——派工副本是会话副本的兄弟，删会话副本不动它，`worktree list` 干净；N12 对显式 `repo` 的排除不变 | 旧实现留下的 `prunable` 条目：`git worktree prune`（L15 的 `prune` 回落同样清）；分支照 F3 留 |

## 6. 权衡

三份设计一致的本文照取：`slots` 只守主线 + 同键 `forks` 表；判定只在 `pump`；分叉 = 普通回合（线别只在内存，第二版）；分叉 id 不落盘；sink 按线；副本在会话创建点、`open` 之前建，id 与路径在 id 落地时**一次**写行（第二版，§10-1）；`worktreePath` 缺省 = 存量标记；`canFork` 为 F7 的排队回退；分叉不计名额（但有全局总数上限）；不向人类仓库写跟踪内容（exclude 一行除外，第二版）。分歧处裁定（四 / 六 / 七三条第二版改写，其余照第一版）：

| # | 分歧 | 裁定 | 收益 | 下游代价 |
|---|---|---|---|---|
| 一 | 配置键名：`turns.maxForks`（minimal）/ `sessions.forksMax`（scheduler-first）/ `turns.maxLines`（worktree-first） | **`turns.maxForks`**，默认 2，`.min(0)` | 与 `maxWallMs` 同节（用户原话）；0 = 今天的排队 = 回滚；主线永远存在，调「分叉数」比调「总线数」少一个 −1 | 用户说的是「3 条线」，配置里写的是 2——README 说明「主线 + 2」 |
| 二 | 分叉 open 失败：failed 可重试（minimal / worktree-first）/ 回队头不失败（scheduler-first） | **回队头不失败**（L2）；分叉动作放进 open（§4.2 ③） | F7 原话「触发排队如今天」；ACP agent 不支持时用户看不到一堆红叉；不计 attempts——stream-json 的 open 今天不 spawn，不把 spawn 挪进 open 的话 `--fork-session` 被拒发生在 `markDelivered` 之后，只能结算 failed | 多一张 `forkRefused`（按回合）+ 一张 `forkless`（按键）；分叉 open 等 init / 退出 / 静默窗口 `forkHandshakeMs` 三件之首（投递前、008 计时器之外，最坏秒级）；一次失败的尝试不计数——`turnAttemptsMax` 对它不生效，但它只是「换条线跑」，不是重试 |
| 三 | 「房间显示原因」：日志（minimal）/ 客户端推断（worktree-first）/ 新 DTO 字段 | **`queuedReason`** 三个枚举值（`lines-full` / `no-fork` / `trunk-busy`） | 推断分不清「不支持」与「线满」；用户明说房间要显示原因；L1 那类「主线未就绪」若归 `no-fork` 会显示误导的「后端不支持分叉」 | L0 加法 1 字段；`boardEntryOf` 与 `subscribe` 各多一段按内存状态的派生；状态变化时对排队回合重推一次（§4.6） |
| 四 | 房间目录是外层仓库的子目录：照建（minimal）/ 不建（scheduler-first / worktree-first） | ~~不建~~ → **第二版：建**（§10-2 已答）：从外层仓库根建副本（`repoRootOf`，两边 realpath），bot 的 cwd = 副本里的**同名子路径**；子路径不存在（未跟踪）→ 副本根 + 一次日志（N13 / L26） | 子目录房间得到隔离，且副本不会落在房间目录里面（`.agents/worktrees/` 在外层仓库根下，不会随房间目录被副本包含）；分支 / 提交落在外层仓库——bot 与人类改的是同一个仓库历史 | 检出的是整个外层仓库的 HEAD（大仓库首次 open 慢，L28）；子路径未跟踪时 bot 在仓库根工作而不是「房间目录」；派工默认仓库 = 副本根（N12） |
| 五 | 副本删除次序：行先（minimal）/ 目录先（worktree-first）/ 行后、路径先读（scheduler-first） | **行先目录后**，路径在 `forgetStored` 前读 | Z-1「条目必须真的删」不被 git 失败阻塞；目录先删而行写失败会留下指向空目录的条目（L16 那种坏状态） | 行删成功、目录删失败 → 孤儿目录，靠启动清孤儿（新步 `worktrees`，每仓库一次 `git worktree list`） |
| 六 | `.git/info/exclude`：写（scheduler-first / worktree-first）/ 不写（minimal） | ~~不写~~ → **第二版：写**（§10-3 已答）：`GitWorktree.prepare` 幂等把 `.agents/worktrees/` 加进 `<仓库根>/.git/info/exclude`（N9） | 人类的 `git status` 不再被副本目录刷屏；派工副本顺带受益；本地、不入库、可逆（删那一行即可） | 对人类仓库有一个本地写（不在跟踪内容里）；写失败只记日志（L27）；旧 host 回滚后那一行留着（L23） |
| 七 | 分叉正文前言（scheduler-first D11）/ 不加（另两份） | **加**，仅 `fork !== undefined` 时：固定一段「这是你会话的一条并行线；你的主线正在处理另一个请求，不要回答它；只回答下面的请求；若回答交接，带上 `handoff_id`」 | **已证实**（真机第二次探测，§1）：claude 的 `--fork-session` 复制的转录**含进行中的回合**（分叉自述只完成了 12 步中的 1 步）——不说明就可能一条回复答两件事；dsh 的边界取已完成回合，前言无害；`handoff_id` 一句对应 §4.2 ⑦ 的 `AmbiguousPendingHandoff` | `turnBody` 多一个分支 + 用例；**每条分叉多一整个补课窗口**（尾 40 帖、≤ `catchUpMax` 24k，全是主线已有内容——这是分叉的 token 成本，不是「一小段」） |
| 八 | ACP 分叉：第二进程（minimal）/ 同进程 `session/fork`（另两份） | **同进程** | 少一个进程、少一次 initialize / authenticate；`session/fork` 本就是连接上的方法 | cli-acp 的 `onNotification` 从「一进程一会话」改为按 `sessionId` 路由——三个适配器里最大的改动；ACP 无 `session/close`，分叉会话留在进程里到闲置关闭 / `disposeRoom` |
| 九 | 分叉会话的关闭：`BackendSession.dispose?()`（worktree-first）/ 适配器在 `deliver` 返回时关（另两份） | **适配器自关** | 端口零加法；分叉会话「随回合结束」是适配器内部事实 | `cancel` 之后的收尾也归适配器（与主线今天的差异：主线的 `cancel` 不关会话） |
| 十 | dsh 分叉边界：继承到此刻 vs 最近完成回合 | **最近完成回合**，取自 `ctx.agents.turnBoundaryOf(session)`；**无已完成回合 → 不分叉、排队**（L21，与宿主默认 `session/fork-unavailable` 一致） | 与 dsh 宿主自己的默认一致；不把半截 assistant 消息当「forked」继承；`parentSource` 不带（拿不到 `persistedEventCount`），子日志整份按副本存 | 分叉看不到主线正在处理的请求——它经补课 + 前言知道「有人在处理」；主线首轮在跑时第二条触发照今天排队；dsh 会话存储多一份副本 |
| 十一 | 分叉计入 `sessions.maxOpen`：不计（minimal / worktree-first）/ 计数但不驱逐（scheduler-first） | **不计**，但加**全局分叉总数上限** `maxOpen × maxForks`（派生，不加配置键） | 上限管的是常驻缓存；分叉一回合即亡；计入会让忙碌键的分叉去关别人的闲置会话；全局上限给进程数一个不依赖 L10 的界 | 同一 CLI 账号并发进程最坏 3 倍（003 §8 的账号并发风险由使用者承担）；每键上界仍依赖 L10——L10 的代价（全忙时新键 open 等到天花板）如实写在 L10 |
| 十二 | 副本分支名：`bot-rooms/<bot>-<短 id>`（用户原话）/ 加 `session-` 前缀避免与派工互删 | **用户原话**；清扫按 `bot-rooms-<botId>-` 前缀 + 行条目对照，派工目录是 `bot-rooms-disp_…`、bot id 不以 `disp_` 开头 | 不改用户的命名 | 清孤儿多一次对派工记录的排除逻辑（名字前缀即可） |
| 十三 | 队首不可分叉（被拒 / `'trunk-busy'`）时 pump 直接 return，后面本可分叉的回合也排队 / 允许 pump 跳过队首判一次 | **保留队首不越位**（FIFO 语义不变） | 不引入「后到的先跑」；实现只在队首判一次 | 代价：队首阻塞分叉容量直到主线空出；`forkRefused` 让队首的二次分叉不会发生，pump 不会被它反复唤起 |

## 7. 垂直切片

| 片 | 内容 | 验证 |
|---|---|---|
| **S1 契约与存储** | `LIMITS.turnForksMax` / `turnForksHardMax`、`Config.turns.maxForks` → `AppOptions` → `TurnsDeps`；`TurnBoardEntryDto.fork?` / `queuedReason?`（三值，协议加法）；`BackendRecord.sessions[]` 只加 `worktreePath?`（`sessionId` 仍必填）；`withSessionEntry` 的 `worktreePath?` 参数（带路径一次写、不带则保留）；`ports.ts` 的 `fork` / `canFork?` / `GitWorktree.repoRootOf?` / `list?` / `prune?`；`DispatchDeps.sessionWorktreeOf?` + `repoAllowed` 的副本排除；CONTRACT-CHANGE-REQUESTS | `tests/storage/domain-spec.test.ts`（旧行可解析；`{ roomId, sessionId, worktreePath }` 可解析；**回合记录里的 `fork` 键被剥掉**——钉死「不持久化线别」）；`tests/backends/session-key.test.ts`（带路径一次写 / 不带路径保留 / 换种类丢路径）；`tests/protocol/*`（DTO `fork: 0` 被拒；`queuedReason` 三值往返）；`tests/scaffold/host-entry.test.ts`（`maxForks > 8` 被拒）；`tests/domain/repos.test.ts`（副本之内的 `repo` 被拒）；typecheck |
| **S2 调度器线**（ScriptedBackend） | `lines.ts`（`lineDecisionOf`）+ `fork.ts`（`deliverFork` / `free`）；`forks` 表、全局分叉计数、`pump` 三选一（认领时写 / 删 `lineOf`）、`markDelivered` **不变**、`sinkFor(…, line?)`、`hasPending` / 受害者过滤、`forkRefused` / `forkless` / 回队头、`queuedReason` / `fork` 派生与重推；`ScriptedBackend.forkable` + `openForks` 记录 | 新 `tests/turns/fork-lines.test.ts`：(a) 主线忙、可分叉 → 第二回合立即为 fork 1，主线槽不动、看板条目带 `fork: 1`；(b) 第三条 fork 2；(c) 第四条排队、某分叉结束即补位；(d) `forkable=false` / `maxForks 0` → 照今天排队；(e) 分叉的审批 / 提问 / 活动归分叉回合；(f) `cancelRoom` 结算主线与分叉；(g) 分叉 open 拒 → 回队头不失败、attempts 不变、**不再二次分叉**（`forkRefused`）、重推 `queuedReason: 'trunk-busy'`；(h) 分叉崩溃后线归还；(i) 名额驱逐不选有活分叉的键；**全忙时新键 open 到 `turnWallMaxMs` 后 `BackendOpenError`**；(j) 分叉不占 `maxOpen`、`releaseFork` 不唤醒容量等待者；**(k) 分叉线只在内存**：分叉 done 后看板条目仍带 `fork: n`（`lineOf`，`freeFork` 不删它），`releaseMemoryOf` 后消失；同一 opId 失败后 `retry` 走主线 → 新的 delivered 条目**不带** `fork`（认领时 delete，`retry` 本身无分叉清理代码）；重建 turns（模拟重启）后同一 done 行无 `fork` 键；(l) L9 分叉 open 在途 + 清空 → 回队头、会话关闭；(m) L11 主线先结束、分叉续跑、队首成主线；(n) 全局分叉上限 → `'lines-full'`；(o) 分叉 settle 后排队回合的 `reserved` 重推带新原因；(p) `trunkReady` 为假（主线 open 在途）→ `'trunk-busy'`；**审查修订新增**：(q) L1——stream-json 形状的 id 在首轮投递中落地（`forkReady` 翻真）→ 排队回合当场分叉、`trunk-busy` 重推消失，带副本（id + 路径一次写）与不带两支；(r) 支持分叉但未就绪（dsh 首轮）→ `trunk-busy` 而非 `no-fork`；(s) 主线 open 期间排队的两条在 open 返回后**同一次 pump** 都分叉、过时的 `trunk-busy` 不留；(t) 被拒的队首接过主线时，后面那条同一次 pump 分叉；(g″) 被拒后仍 reserved 就取消的分叉不带徽标；(u) trunk 在 fork open 在途时先 settle，随后可重试拒绝 → 归队后立即 pump，回合作为主线投递并 `done`、`queuedReason` 清空、fork 尝试恰一次（变异：去掉拒绝 catch 的 `pump` → 红，M-44）。`tests/app/post-flow.test.ts:74` 改口径（不能分叉时照旧）+ 新增「能分叉时两帖并行、回复各归其帖」「看板 `done` 不早于回复帖」「009 回执给忙 asker 也分叉、分叉回复再交接 → `handoffEval`」；`tests/tools/bot-tools.test.ts` 加「两个 delivered 交接回合 → `AmbiguousPendingHandoff`、带 `handoff_id` 放行」。变异：去掉 `canFork` 判 → (d) 红；崩溃路径不归还线别 → (h) 红；去掉 `forkRefused` 判 → (g) 红；`boardEntryOf` 不读 `lineOf` → (a) / (k) 红；认领主线时不删 `lineOf` → (k) 的重试用例红 |
| **S3 三后端的分叉** | stream-json：`open` 带 `fork` 时 spawn `--resume <主线 id> --fork-session` 并等首三件之一（init 帧 / 消息前退出 / 静默窗口 `forkHandshakeMs`；以主线 Binding 为模板的独立 Binding、子进程留给 `deliver`）、init 写回按 `!fork` 门控、in-flight 守卫只守主线、分叉表供 cancel / dispose；dsh-agent：`fork.ts`——`turnBoundaryOf` 取边界、`readEvents()` 取事件、`buildForkSeed`、`registry.create({ …seed, inheritedEventCount })`（无 `parentSource`）、同一 `setup` 闭包、不 `onSession`、`deliver` 后 `dispose`、Live 以 `key\u0000<turnOpId>` 入表；cli-acp：`sessionCapabilities.fork` → `canFork`、`session/fork`、按 `sessionId` 路由通知、ForkLive 表 | `tests/backends/claude-stream-json-fork.test.ts`（新文件——`claude-stream-json.test.ts` 已近千行；argv 含 `--resume <trunk> --fork-session`、cwd = 主线 cwd、分叉 init 的 id 不写行、两子进程并行、disposeRoom 连分叉拆；**fork 子进程 exit 1 → `open` 抛，回合仍 reserved、回队头、不 failed**）；新 `tests/backends/dsh-agent-fork.test.ts`（假注册表收到 `parentSession` / `isSeeded` / `inheritedEventCount = boundary+1` / `seed`、**无 `parentSource`**；真调 `buildForkSeed`；`turnBoundaryOf` 无边界 → `canFork` 假、排队）；`tests/cli-acp/cli-acp.test.ts`（广告 fork 的假 agent → `canFork` 真、请求 `session/fork` 带主线 id；不广告 → 假；**`session/new` 应答前 `canFork` 为假**）。真机（用户）：~~真实 ccb-dev 主线回合进行中分叉（验证分歧七的假设）~~ **已做（2026-12-23 第二次探测，§1 证据：可行）**；剩余：真实 dsh 活父分叉、Antigravity |
| **S4 会话工作副本** | `sessionCwdOf`（含 `repoRootOf` / `subpathOf` 子路径变体）、`preparedWorktrees`、prepare → open → `onSession` 一次写（host/index.ts 的 `recordSession` 带 `worktreePath`、可等待）、open 失败 / 写失败回落（L13 / L25）、`worktreeUnavailableDirs` / `subpathMissingDirs`、`GitWorktree.prepare` 的 `excludeWorktrees`（幂等、失败只记日志）、两处删除（`forgetRoomSession` / `forgetSession` 闭包）、种类变化分支（先 dispose 旧适配器）、`forgetBot` 按行删、`afterRemove` 次序、启动步「backend sessions」先删目录 + 孤儿 bot 行先删副本 + 新步「worktrees」（按仓库根去重、覆盖 prepare → `onSession` 窗口）、`prune` 回落、派工默认仓库随副本根 + `repoAllowed` 排除、app 接线 | `tests/turns/working-dir.test.ts`（现有三条用非仓库夹具，不改）；新文件 `tests/turns/session-worktree.test.ts`（16 例，FakeWorktree 在 `tests/helpers/app-harness.ts`）+ `tests/turns/worktree-paths.test.ts`（纯函数 7 例）：新会话 cwd = 副本、**行条目在 id 落地时一次写 `{ roomId, sessionId, worktreePath }`，open 之前行无条目**、存量 → 房间目录、prepare 失败 → 房间目录 + 日志一次、换仓库 → 替换、**首次 open 失败 → 副本立即删、行无条目、下次重新 prepare（L25）**、**id+路径写失败 → 会话关、副本删、房间目录重开、回合照常投递（L13）**、**stream-json 形状（id 在投递中才落地）的写失败 → failed 可重试、副本删、重试在房间目录（L13）**、**符号链接房间目录 → 仍建副本**；**子路径变体**：房间目录是仓库子目录 → `prepare` 收到仓库根、cwd = 副本里的子路径；子路径未跟踪 → cwd = 副本根 + 日志一次（L26）；同仓库挪动房间目录 → 副本不变、cwd 换（L17）；**换到非仓库目录 → 旧会话关、条目无路径、旧目录删、新 id 无路径（L17 → L12，审查修订）**；**行里的目录被手删 → 替换：旧会话关、`remove` 抛 → `prune`、新副本、id + 新路径一次写（L16，审查修订）**；**exclude**：第二次 `prepare` 不重复写、写失败不致 `prepare` 失败（L27）、**同一仓库 8 个并发 `prepare` × 20 轮人类的 exclude 行不丢（审查修订）**；真 git 用例（新文件 `tests/backends/git-worktree.test.ts`，3 例）「worktree add → 分支 `bot-rooms/<bot>-<hex>`；remove 后 `git branch --list` 仍有」「`.git/info/exclude` 恰含一行 `.agents/worktrees/`，`git status` 不列副本目录；派工 `prepare` 后同样」「目录被手删 → `remove` 抛 → `prune` 后 `worktree list` 不再列出」「房间目录 = 仓库子目录 → `worktree list` 的路径在仓库根之下、cwd 存在」；`tests/app/room-sessions.test.ts` 加「remove / removeMember / clearHistory → 目录删、分支留、条目消失」「启动清孤儿：删**房间已删**的条目前先删其副本目录、孤儿 bot 行的副本删、无记录的副本删（含崩在 prepare 与 `onSession` 写之间的）、有记录的保留、派工目录不碰、同一仓库两个房间只 `list` 一次」「换绑后端种类 → 旧适配器 disposeRoom 后副本删」、**「换绑 + 重启后在同一房间：新种类开在自己的新副本里，旧条目的目录在旧适配器关过之后才删（L13）」「换绑后旧会话仍在缓存：新种类不被塞给旧种类的会话」（审查修订）**；`tests/app/remove-room-bot.test.ts` 加「删 bot → 行里**每个**（含已驱逐、不在缓存的）副本目录删」；`tests/dispatch/dispatch.test.ts` 加「会话有副本 → 默认仓库 = 副本根（子路径变体下也是根）」「显式 `repo` 落在副本之内 → `NotYourRepo`」。变异：`withSessionEntry` 不带路径 → 续接用例红（行无路径 → 下回合回房间目录）；open 失败不删副本 → L25 用例红；目录删放在写行前 → Z-1 的清空存储用例红；`forgetBot` 改回只看缓存 → 已驱逐用例红；`excludeWorktrees` 改成每次追加 → 幂等用例红 |
| **S5 客户端与正文** | `turnBody` 的分叉前言（含 `handoff_id` 一句——前提已真机证实，分歧七）；`TurnActivityRunning` / `Summary` 徽标（只看 `entry.fork`，host 内存 `lineOf` 重启后为空 → 徽标自然消失，客户端不特殊处理）；`Stream` 占位按 `queuedReason` 三值；locale +4 键；`members.followRoom` 文案 | `tests/domain/turn-body.test.ts`；`tests/client-infra/activity-model.test.ts`（徽标只在 fork；reserved 条目无 `fork` 键时无徽标）；`tests/client-infra/locale.test.ts`（parity + 文案）；界面列入 `VERIFICATION.md`「设计 011」 |
| **S6 文档** | 001 I2、003 N1/N2/N3、004 C3、002 移除路径加「已被 011 修订」注记；`DECISIONS.md` 新节（下一个未用字母）；`CONTRACT-CHANGE-REQUESTS.md`；`VERIFICATION.md`；README 配置一行 + 「副本」一句；CLAUDE.md 领域不变量的 I2 措辞 | 文档 |

顺序 S1 → S2 → S3 → S4 → S5 → S6；S3 与 S4 在 S1 之后可并行。每片结束跑 `pnpm typecheck` + 触及目录测试 + 非真实全量。

## 8. 砍掉 / 已知限制

- ⚠️ **F4 用户接受的风险**：分叉与主线**共用同一副本**，两条线可能同时改同一文件、互相覆盖未提交的改动；没有 fix-agent、没有分叉隔离、没有冲突检测或处理；dsh 的分叉边界取已完成回合，claude 的由 CLI 决定——三后端的继承点不一致。这也是技术必需（F7：跨 cwd 分叉 exit 1）。
- ⚠️ **副本删除丢弃未提交改动**（`worktree remove --force`）；分支上只有 agent 自己 commit 的内容。不做「替换前自动 WIP 提交」（不在本文的三问之内，留作后续）。
- ⚠️ 副本 = 仓库 **HEAD** 的检出：人在房间目录里未提交的改动 bot 看不到；未跟踪文件（`node_modules`、`.env`）不在副本里，agent 自己装；子模块不初始化。子路径变体检出的是**整个外层仓库**（N13）：房间目录自己未被跟踪时 bot 在副本根工作（L26）。
- ⚠️ **分叉线别不落盘**（§10-1 已答，接受）：徽标靠 host 内存的 `lineOf`，寿命 = 008 的环；进程重启后 done 行 / 摘要行没有「分叉 n」，F18 对重启前 delivered 的分叉只能 `unknown` 不变。换来的是回合记录零改动、`retry` 零清理、回滚没有 schema 风险（L23）。
- ⚠️ **首次 open 失败留下的分支**：L25 删目录不删分支（`GitWorktree` 没有「删分支」、F3 说分支留），所以反复失败的 open 会积累无会话的 `bot-rooms/<bot>-<hex>` 分支；目录不积累。清理留给人工 `git branch -D`，不做自动 GC（与「副本 GC / 磁盘上限」同一条）。
- ⚠️ **bot 在副本正在建时离开房间**（实现中发现，既有行为）：目录还回去、不再 open，但那条回合**留在 `reserved`** 直到下一次守卫 / 重放——`removeMember` 从不取消回合；设计前它会被投递给一个已不是成员的 bot。记在 `DECISIONS.md` M-29，不在本文范围修。
- ⚠️ **已删 bot 的 L14 孤儿**：清孤儿 ③ 用 `bot-rooms-<botId>-*` 对照 `bots` 表还认识的 bot；一个已被删掉的 bot 留下、又没有自己行条目的副本没有记录可定位（与 L15 同类，M-30）。
- ❌ **存量会话迁移到副本**（F5）；副本自动跟随房间目录改动而不丢上下文（替换 = 丢一次）。
- ❌ **分叉各自的副本 / 分叉的隔离 / 并回主线的 merge 或摘要注入**：主线只经房间补课得知分叉的回复。
- ❌ **分叉会话持久化 / 转录重启恢复**：分叉 id 只在内存，F18 对它只能 `unknown`。
- ❌ **分叉的分叉**；每房间 / 每 bot 的独立分叉上限；界面里改 `turns.maxForks`。
- ❌ **向人类仓库写 `.gitignore` / 任何跟踪内容**（`.git/info/exclude` 那一行**写**，§10-3 已答，N9）；**自动合并副本分支**（git 的事）；**闲置会话副本的 GC / 磁盘上限**（每个曾开会话的 (bot, 房间) 一份检出，共享对象库）。
- ❌ **按主线进度裁剪分叉的补课**（I4 冻结上下文照旧——每条分叉因此多一整个补课窗口，≤ 40 帖 / 24k 字符，全是主线已有内容；见 §1 量化）；**在主线正文里告诉主线「你有分叉在跑」**（只经补课）。
- ❌ **bot 回复帖正文 / 系统通知标线**：只有看板与摘要行的徽标；008 的每 (bot, 房间) 10 条环 LRU 不为分叉扩容（三线共用，旧摘要更早淘汰）。
- ❌ **没有房间目录时对 bot 自己的目录建副本**（cwd 回退到 bot 目录 → 今天的行为）；**ACP 在同一连接上预先探测 fork 能力**（只能试一次 + `forkless`）；**全局分叉上限的独立配置键**（派生 `maxOpen × maxForks`）；**L10 的全忙等待**（代价写在 L10，靠重试）。
- ⚠️ **ACP 分叉会话留在 agent 进程里**到闲置关闭 / `disposeRoom`（方法表没有 `session/close`）；ACP 分叉在本仓库**不可验证**（只能靠假服务器与用户真机）。
- ⚠️ **dsh 的分叉子会话在宿主会话存储里累积，并出现在 dsh 宿主的会话列表 / 侧边栏里**（宿主把 fork 当一等会话；与 010 的 worker 转录同类，清理是宿主生命周期事）。考虑给分叉会话 `meta.origin` 标一个宿主可归类的值（`SessionOrigin` 的取值待查宿主），让宿主能把它们归到「bot-rooms 分叉」。
- ⚠️ **房间已删且行条目已丢的副本**没有任何记录可定位，启动清孤儿不碰（L15 接受）；**换绑后端种类**时若旧适配器的 `disposeRoom` 抛，旧进程残留直到闲置关闭，目录照删（§4.4）。
- ⚠️ **`host/turns/index.ts` 已 1582 行**：本设计把线判定与分叉投递抽出两个文件，不再往里加纯逻辑；既有的整块重构仍是独立任务（G-20）。实现后 1898 行（+316：调度状态、pump 三选一、`notifyQueued` / `requeueHead`、`guarded` / `deliverThrough` 拆分、facade `lineOf`、`openSession` 的副本计划与 L13 / L25 分支）；纯逻辑在 `lines.ts` 62 / `fork.ts` 179 / `worktree.ts` 209，`DECISIONS.md` M-35。另：`claude-stream-json/index.ts` 1926、`cli-acp/index.ts` 938、`dsh-agent/index.ts` 445（各自的分叉逻辑在 `fork.ts` 156 / 143，dsh-agent 的 worker 会话在 `worker.ts`）。

## 9. 用户的决定（固定，不重开）

| # | 决定 | 落在哪里 |
|---|---|---|
| **F1** | **分叉回合**：bot 忙（房间里有一个 delivered 回合在跑）时来的任何触发——人 @、交接、009 回执、工单唤醒——不开排队，而是开它当前会话的**分叉**：新 agent 会话继承到此刻的整段对话、并行跑、回复进房间、随回合结束；主线不变。空闲时照旧走主线 | N1–N5、§4.1、§4.2、L1–L11 |
| **F2** | **上限**：每 (bot, 房间) 同时至多 3 条线（主线 + 2 分叉），经插件 Config 像 `turns.maxWallMs` 一样可配；超出照今天 FIFO | 分歧一、§1 量化、L3 / L4 |
| **F3** | **每会话工作副本**：会话**创建**时建一个房间仓库的 git worktree（分支 `bot-rooms/<bot>-<会话短 id>`，目录 `<仓库根>/.agents/worktrees/…`）；该会话的所有回合（主线与分叉）以它为 cwd；寿命 = 会话；会话被替换（清空 / 移出成员 / 删房间 / 删 bot）时**目录删、分支留**；房间目录成为人类工作的主干；不是 git 仓库 → 今天的行为，记一次日志。**第二版补充**（§10-2 / §10-3 已答）：房间目录是仓库的子目录 → 从外层仓库根建、cwd = 同名子路径（N13）；`prepare` 顺带把 `.agents/worktrees/` 写进 `.git/info/exclude`（N9） | N7–N9、N13、§4.3、§4.4、L12–L17、L25–L28、分歧四 / 六 |
| **F4** | **分叉共用副本**：用户接受两条线同时写同一目录的风险；不 fix-agent、不隔离、不自动处理冲突 | N5、§8 首条、分歧十 |
| **F5** | **存量会话**：升级前建的会话保持房间目录为 cwd（转录按 cwd 归档，搬会丢）；只有升级后新建的会话得到副本 | N8、§3 `worktreePath` 缺省即标记 |
| **F6** | **存储**（第二版，§10-1 已答 = 最小方案）：会话 id 与副本路径都是房间侧事实（`backends` 行按 (bot, 房间) 键的条目，今天一样）；长期记忆在 bot 家目录；转录属于 CLI。`sessions[]` 项**只**加 `worktreePath?`，`sessionId` 保持必填，两者在 id 落地时一次写；回合记录（`turns` 表）**不加** `fork`——分叉线别只在内存，重启后 done 行无「分叉 n」徽标（接受）；看板 DTO 的 `fork?` / `queuedReason?` 是协议加法，保留 | §3 `BackendRecordSchema` / `TurnRecordSchema`、N3 / N4 / N7、§8 |
| **F7** | **后端能力**（真机 ccb-dev 2.7.1，两次探测 2026-12-23）：claude-code / ccb-dev `--resume <id> --fork-session` → 新 id、继承记忆、两分叉并行；跨 cwd 失败（exit 1）→ 分叉必须跑在会话的 cwd。**第二次探测证实**：「父进程在跑同一 session 时分叉」可行，且分叉**继承含进行中回合**（它自述只完成了 12 步中的 1 步）——两条第一版的假设都成了事实（L24 不再是失败路径；分歧七的前言因此必需）；dsh-agent 用 dsh 的一等分叉（`buildForkSeed` + `isSeeded` / `parentSession`，`registry.create` 接受；边界取 `turnBoundaryOf`、与宿主默认一致——无已完成回合则排队，不带 `parentSource`，L21 / 分歧十）；ACP `session/fork`，agent 支持才分叉（Antigravity 支持），否则触发**排队如今天，房间显示原因** | §1 证据、S3、L2 / L20 / L21 / L24、分歧七 / 八 / 十 |

随之改写的引申：I2 由「每 (bot, 房间) ≤ 1 个 delivered 回合」改为「≤ 1 主线 + ≤ N 分叉」；004 清空 / 002 移除路径处理分叉与副本；008 活动行、009 回执按线成立（回执给忙 bot 也分叉）；界面显示运行行属于哪条线。

## 10. 开放问题（已答，2026-12-23）

1. **表结构批准（CLAUDE.md 原则 5）**——问：`backends` 行 `sessions[]` 加 `worktreePath?` 并把 `sessionId` 放宽为可选；回合记录（`turns` 表）加 `fork?`；看板 DTO 加 `fork?` / `queuedReason?`。批准哪些？**答（A，最小方案）**：`sessions[]` 项**只**加 `worktreePath?`，`sessionId` **保持必填**——没有「有路径无 id」的条目，id 与路径在 `onSession` **一次写** `{ roomId, sessionId, worktreePath }`；回合记录**不加** `fork`，分叉线别只在内存（重启后 done 行无「分叉 n」徽标，接受）；看板 DTO 的 `fork?` / `queuedReason?` 是协议加法、不落盘，保留。时序后果：副本仍在首次 open **之前**建（CLI 按 cwd 归档转录，会话必须生在副本里），行条目在 id 落地时才写——崩在 `prepare` 与那次写之间的副本是孤儿，由启动清孤儿 ③（§4.4）删；首次 open 失败且没有任何会话落地 → 删副本（L25）；id+路径写失败而会话已开 → 关掉该会话、删副本、回落房间目录开一个新会话（L13：绝不留一个会话在行不认识的副本里）。落点：§3 两张表的行、N3 / N4 / N7、§4.2 ④、§4.3、§4.4 ③、§4.6、L13 / L14 / L19 / L23 / L25、S1 / S2 (k) / S4、F6。
2. **房间目录是外层仓库的子目录**——问：照第一版不建，还是给外层仓库建 worktree、cwd 指到副本里的同名子路径？**答（B）：做子路径变体**。房间目录在某仓库里但不是它的根（`git rev-parse --show-toplevel`，两边 realpath）→ 从**外层仓库根**建副本，bot 的 cwd = 副本里的**同一相对子路径**；子路径缺失 / 未跟踪 → cwd = 副本根 + 一次日志。落点：§0 🪵、§2.1 术语、N13、§3 `GitWorktree.repoRootOf?` / `DispatchDeps`、§4.3 `subpathOf`、§4.6、L17 / L26 / L28、分歧四、S1 / S4、F3。
3. **人类仓库里会多出未跟踪的 `.agents/worktrees/`**——问：维持不写任何 ignore，还是写 `.git/info/exclude`？**答（C）：写**。`GitWorktree.prepare` 幂等地把 `.agents/worktrees/` 加进 `<仓库根>/.git/info/exclude`（本地、不入库、可逆）；派工副本顺带受益；写失败只记一次日志、不让 `prepare` 失败。落点：§0 🪵、N9、§3 `GitWorktree` 行、§4.3 C3、L27、分歧六、§8、S4、F3。

附：同日第二次真机探测（probe 2，真机 ccb-dev 2.7.1）证实第一版当作假设的两件事——主线进程正在跑同一 session 时**可以**分叉，且分叉**继承含进行中的回合**（§1 证据、F7、L24、分歧七、S3）。
