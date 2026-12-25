# 设计 010 · 续活：一轮 worker 结束后，在同一 worktree、同一分支上开新一轮（followUpOf 血缘链，先取消再续，≤ 5 轮，bot 可选恢复会话）

> 状态：**第二版已实现（S1–S3，2026-12-23），待用户真机验收**。第一版已实现（S1–S5，2026-12-22，`DECISIONS.md` J.1–J.3 记其实现细节）；本版按用户修订 R1（无人类入口）/ R2（bot 选 `resume` / `fresh`）/ R3（worker 路径写入 `worker.sessionId`）就地改写并实现，R1–R3 见 §9.2，被它们取代的第一版决定标「已被 R 取代」。第二版实现里另定的细节与本文被实现更正的语句记 `DECISIONS.md` J.4–J.5（§1 证据表里的行号是重做前的快照，实现后的落点以 J.4 为准）；真机清单见 `VERIFICATION.md`「设计 010」。一份代码地图（插件 worker 生命周期）+ 一份 Orca 地图 + 一份续活专用地图 + 三份独立设计（minimal / bounds-first / risk-first）→ 本文综合；三份设计分歧处 §6 逐条裁定，第二版的分歧续编为十三至十六。
> 复用：`start` 的守卫 / 池 / slot 预约 / 记录 / 卡 / `openWorker` / 开放后复查 / F12 计时器骨架（`host/dispatch/index.ts:322-454`）、静默取消 `cancelDispatch(id, reason, undefined)`（`:300-306`，与 `cancelRunning` 同形 `:309-313`）、写内 running 守卫的单胜者结算（`:279-282`、`:463-466`，SW-2）、worker 卡的持久化步骤（`host/storage/records.ts:136-142`）、009 回执按轮（`notifyReceipt` `:247-257`）、审批卡 / 回执行嵌套渲染（`client/cards/workerApprovals.ts:27-58`）、`refusalText` 的句式键（`client/panel/refusal.ts:36-64`）、**引用回复唤醒被引用的 bot**（`shared/domain/mentions.ts:126-158`，`host/rooms/index.ts:413`）、三后端回合路径已有的会话恢复（claude `--resume` `host/backends/claude-stream-json/index.ts:390`、cli-acp `session/load` → `session/resume` → `session/new` `:594-610`、dsh-agent `registry.resume` `host/backends/dsh-agent/index.ts:266-271`）。
> **两张图（已按第二版重绘，2026-12-23）**：[010-worker-follow-up-records.svg](images/010/010-worker-follow-up-records.svg)（记录链 + 每轮的 `worker.sessionId`（现在写入）+ 共享 worktree / 分支 + `resume` / `fresh` 两种简报并排 + 按需取上一轮 + 两入口与人类的引用）与 [010-worker-follow-up-sequence.svg](images/010/010-worker-follow-up-sequence.svg)（时序：第 1 轮 → 人类引用卡片 @B → B 选 mode → 先取消再续 → 恢复会话 / 回落 或 指针简报 → 同一 worktree 里的第 2 轮 → 回执 / 唤醒 + 卡片示意，卡上没有「修订」框）。更早的两版画的是「会话恢复分层」模型（D1 否决），旧时序图的副本保留为 [ocra.svg](images/010/ocra.svg)，只作历史参考。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | worker 一轮结束（成功 / 失败 / 未知 / 被取消）后，派工的 bot 想「接着改」时，今天只能 `dispatch` 一个**新** worker 到**新** worktree：上一轮的提交与半成品留在旧分支上，新 worker 看不见。续活 = 在**同一 worktree、同一分支**上开**新一轮**；**怎么继续由 bot 按自己的任务决定**（R2）：`resume` = 恢复上一轮 worker 的 agent 会话，它带着完整上下文、修订是它的下一条消息；`fresh` = 全新会话，简报只有指引 + 修订，细节按需取。所有轮的提交落在同一分支 |
| 🪜 血缘（lineage） | 一条线性链：第 1 轮无 `followUpOf`，第 n 轮 `followUpOf` = 第 n−1 轮的 id；tip = 没有后继的那一轮。**每轮 = 完整的 DispatchRecord**（自己的卡、自己的 F12 预算、一次 worker_done、一张 009 回执）；**整条链共用第 1 轮的 branch / worktreePath / baseCommit / repo**；同时至多一轮 running；≤ `LIMITS.workerFollowUpRoundsMax = 5` 轮 |
| 🔁 正在跑时续 | tip 仍 running → 先 `internals.cancelDispatch(tip, 'superseded by round N', undefined)`（**静默**：不发 009「已取消」回执，与 `cancelRunning` 同形；取消前先等它仍在途的 open 把会话登记进来），半成品留在 worktree，再开第 n 轮；开轮前等前任的执行体真正退出（`retiring`，有界）：`fresh` 超时照开（L13），**`resume` 超时拒绝**（两个活会话不能共用一份转录，L31）。**所有会拒绝的守卫——含 Orca 工单守卫与「无 worker 后端」——都在取消之前判**，拒绝时 tip 不动。其它轮在跑而点名的是祖先 → 拒绝并指出 tip |
| 📮 简报（按 mode） | `resume`：`WorkerInput.task` = `## Revision (round N of <max>)` + 修订文本——worker 的会话里已有自己的任务与全部上下文，修订只是它的下一条消息（dsh-agent 经 `agent.followup`，claude / ccb-dev 经 `--resume` 后的 stdin 消息，ACP 经 `session/load` 后的 prompt）。`fresh`：**只有指引 + 修订**（R2，不再注入上一轮摘要）：「You continue the work of dispatch `<tip.id>` (round N−1 of this task) in this same worktree and branch. … Details on demand: `bot-rooms_worker_prev_round` / `prev-round`」+ `## Revision (round N of <max>)`。恢复不了 → 回落 `fresh`（同样的指针简报），答案的 `mode` 说明。三个后端的提示构建器**零改动** |
| 🔍 按需取上一轮 | dsh-agent worker 的工具 `bot-rooms_worker_prev_round`（无参数，身份来自 scope 绑定）；外部 CLI worker 走随包 CLI 动词 `prev-round --dispatch-id <id>`（worker 令牌绑定，`asWorker`）——两条都到 `facade.dispatch.previousRound(dispatchId)`：调用者自己记录的 `followUpOf` 前任——完整任务、报告 body、卡上最后 ≤ 5 步、`git log --oneline <baseCommit>..HEAD` ≤ 20 行。别的链 / 别的 bot 的记录在结构上不可达。`fresh` 轮靠它补细节；`resume` 轮自己就是前任，通常不需要 |
| 🚪 入口 | ① 派工 bot 的工具 `bot-rooms_dispatch_follow_up { dispatch_id, revision, mode }`（dsh-agent；别的 bot → NotOwner）；①' 随包 CLI 动词 `dispatch-follow-up --bot-id <id> --dispatch-id <id> --revision "<修订>" --mode resume\|fresh`——cli-acp / claude-code / ccb-dev 的 bot 没有 agent 作用域，唯一的派工路径就是 CLI 的 `dispatch`（`host/cli/index.ts:197-209`，SW-10）。`mode` **必填**，答案带**实际用的** `mode`（`resume` \| `fresh`）。② **没有人类入口**（R1）：人类想修订就**引用 tip 的 worker 卡并 @ 派工的 bot B**（引用 bot 卡片天然等于 @ 它，`shared/domain/mentions.ts:137`），在帖子里写修订；B 在自己的回合里决定用哪种 mode 调 ① / ①'。卡上的「修订」框、命令 `dispatch.followUp`、其 API case、locale 键与用例**删除**。worker 令牌在结构上到不了（工具不在 WORKER_TOOL_NAMES，CLI 对 worker 令牌拒派工与续活 `host/cli/index.ts:199`） |
| 💾 存储 | **只加一个可选字段** `DispatchRecord.followUpOf?: string`（D7，ADR-3 加字段不改语义；旧行无键照旧解析）。`worker.sessionId` 是**既有字段**（`host/storage/records.ts:357`，至今只写过 `undefined`），R3 起在 worker 路径**写入**（不新增字段，ADR-3）。RoomCommand / CardRecordSchema / PostRecordSchema 全不动；`host/ports.ts` 的 `WorkerInput` 加两个可选成员 + 一个回调 |
| ⚙️ 配置 | `LIMITS.workerFollowUpRoundsMax = 5`；插件 Config 新节 `workers.followUpRoundsMax`（`.min(1)`，E-3 无 `.int()`）→ `AppOptions` → `DispatchDeps`（`?? LIMITS`） |
| ⚠️ 代价 | `host/dispatch/index.ts` 第二版后 670 行（> 500，G-20）：续活编排在 `host/dispatch/follow-up.ts`（277 行）；`createDispatch` 把 `cancelDispatch` / `openRound` / `reservedSlots` / `table` / `retiring` / `openings` / `claimed` 收成 `internals` 交给 `createFollowUp`（§3）。第二版的契约变化登记 `CONTRACT-CHANGE-REQUESTS.md`：`CommandDto` **−1**（`dispatch.followUp` 删除）、`WorkerInput` +`resumeSessionId?` / `freshBrief?` / `onSession?`、`FollowUpMode` 类型（L0 `enums.ts` 与 L1 `dispatch-lineage.ts` 各一份，I15）、CLI 动词与 bot 工具的 `mode`、Facade `followUp` 返回 `{ dispatch, mode }`。三后端 worker 路径各加一处会话 id 捕获 + 恢复 / 回落（dsh-agent 的 worker 会话因此搬到 `host/backends/dsh-agent/worker.ts`，500 行规则）。客户端 locale −5 键（「修订」框的四个 + `toast.followUpSent`）。dsh-agent 的 worker 转录从此**有人读**（恢复），也会在宿主的会话存储里**累积**（§8）。每条链最坏 5 × 2 h 预算、5 张卡、B 最多 5 条回执 |

## 1. 背景与量化约束

**需求（用户）**：worker 报告后想让它「继续」——改需求、补遗漏、失败后再试。Orca 的做法是让 worker 会话「休息」并按 dispatch id 收邮件（Orca 地图 §1–§2）。第一版（2026-12-22）按用户决定每轮都是全新 agent 会话、只共享 worktree 与血缘（D1 / D2）。**第二版（2026-12-23）用户改了主意**：「允许恢复会话不等于每次都会恢复会话，这是 bots 根据自己的任务来自行决定：直接恢复会话继续 / 新会话按指引读取 / 其他形式」（R2）——会话恢复回来了，但作为 bot 的**可选模式**而不是默认；同时人类不再直接续活（R1），会话 id 必须在 worker 路径被捕获（R3）。

**现状证据**

| 事实 | 证据 |
|---|---|
| 派工记录已持久化 `repo / task / branch / worktreePath / baseCommit`；`worker.sessionId` 在 schema 里、`toDispatch` 原样映射、DTO 可选——**至今从未写入**（唯一写入是 start 时的 `undefined`）。R3 写它只需 `openRound` 里一次 `table.update`，零 schema / DTO / 领域改动 | `host/storage/records.ts:346-362`（`:357`）、`:486`；`host/dispatch/index.ts:363`；`shared/protocol/dto.ts:275`；`shared/domain/types.ts:394` |
| `table.update(key, fn)` 是读-改-写：只改 `worker` 不会覆盖并发结算写的 `state` / `reason` | `host/storage/table.ts:98` |
| `toDispatch` / `dispatchToDto` 都是展开 / JSON 深拷贝：记录加一个字段，领域与 DTO 自动带上（**实现注**：`toDispatch` 仍需显式写一行 `followUpOf: record.followUpOf`——zod 可选键到领域的必填-`undefined` 键在 `exactOptionalPropertyTypes` 下不可赋值，与 `itemId` / `reason` 同形） | `host/storage/records.ts:480-489`；`host/api/dto.ts:109-110` |
| 客户端**已持有**当前房间的全部派工记录：`state.dispatches`，`/state` 下发所选房间的全部行（含已结算），`dispatches` 表的写触发 `kind='dispatch'` 重取 | `client/store/state.ts:37-38`；`host/api/service.ts:209`、`:245`；`shared/protocol/enums.ts:123` |
| `start` 骨架：bot / room → repo 取值与 `repoAllowed` → Orca 守卫 → 池 3 / 8（含 `reservedSlots`）→ `worktree.prepare` → 记录 → 卡 → `openWorker` → 开放后复查 → `workers.set` + F12 计时器；`worktree.remove` 只在 failOpen 两处 | `host/dispatch/index.ts:322-454`（`:341-349`、`:354`、`:362-377`、`:389-402`、`:411-430`、`:438-448`） |
| `GitWorktree` 端口只有 `prepare` / `remove`；`prepare` 只会 `worktree add -b`（没有「附加到既有 worktree」的入口） | `host/ports.ts:174-177`；`host/backends/git/index.ts:37-42` |
| `WorkerSession` 只有 `cancel`（+ `ended?`）、`WorkerInput.sink` 无 deliver：没有任何向前任投递的通道；三个后端在 worker_done 后都销毁执行体 | `host/ports.ts:113-146`；`host/backends/claude-stream-json/index.ts:1364-1366`、`:1567`；`host/backends/cli-acp/index.ts:758-761`；`host/backends/dsh-agent/index.ts:427` |
| **claude-stream-json**：回合路径从 `system/init` 帧取 `session_id` 写 `target.sessionId` 并 `onSession`（`:1169-1177`，K4 的 `!aborted` 守卫）；**worker 路径把它丢掉**（`runWorkerChild` 的 onLine 只喂 `workerProgressLines` 与 `result` 帧 `:1339-1357`，`sessionId: undefined` 起 spawn `:1552`）。`--resume <id>` 的拼装已在（`:390`）；回合路径的「恢复失败 → 新会话重跑」先例：`TurnFailed + resumeId !== undefined + !lastSawInit + reason.includes(RESUME_NOT_FOUND)`（`:122`、`:1448-1455`）——**恢复失败只在跑起来之后才浮现**，worker 的 stdin 是一条消息后 EOF（`:1364-1366`），回落 = 再 spawn 一个子进程 | `host/backends/claude-stream-json/index.ts` 如上 |
| **cli-acp**：`start()` 对 worker 永远 `known = undefined`（`:591`）；回落链已排好 `session/load` → `session/resume` → `session/new`，**最终的** id 落在 `target.sessionId`（`:594-610`）——与请求的 id 比较即得实际 mode，open 时就知道。回合路径 `onSession` 上报（`:737`），worker 的 `openWorker` 从不上报（`:741-773`） | `host/backends/cli-acp/index.ts` 如上 |
| **dsh-agent**：worker 每轮新 id `bot-rooms-worker-<dispatchId>-<uuid>`（`:385`），`registry.create({ sessionId, meta: { cwd: worker.worktreePath }, setup })`（`:412`），任务经 `agent.followup(...)` 投递（`:442`），结束 `dispose`（`:427`）。回合路径的恢复先例在同一文件：`registry.resume({ resumeSessionId, setup })` vs `create`（`:266-271`），注释「resume 不带 cwd：存下来的会话保留自己的」（`:210-211`）——worker 存的 cwd 就是 worktree | `host/backends/dsh-agent/index.ts` 如上 |
| **dsh-agent 能否按 id 恢复 worker 会话：能**（§10-3）。(a) `AgentRegistry.resume({ resumeSessionId, setup })` 是一等路径，`setup` 让插件重新挂 worker 的 preset / 前言 / 工具；(b) `create` 走 `createStoredSession` → `ctx.sessionData.create`，持久化挂载时**先取写所有权、再发布**，worker 的 `meta.cwd` 折进存储头；(c) `dispose` 只取消 / 关闭写路径 / 从注册表摘下，**不删转录**，插件已在回合路径对 dispose / 重启后的会话 resume；(d) 恢复先以 `mode:'write'` 打开会话，**活句柄握着所有权时第二次 resume 失败**而不是分叉转录；(e) 前提：宿主挂了 `sessionPersistence`（没有则 resume 抛「cannot resume: session persistence is not configured」→ 回落 fresh）；会话 id 已在 `setup` 的作用域里（`agent.session.id`，`:404`） | `node_modules/@deepseek-ai/dsh-agent/src/index.ts:139-156`、`:238`、`:473-478`；`…/agent-loop/src/index.ts:658-700`、`:716-728`、`:487-539`、`:823-830`、`:792-796`；`…/runtime-types.ts:252` |
| 三个后端都把 `worker.task` 当正文：claude 作 stdin 唯一消息、cli-acp 内嵌 `## Task`、dsh-agent 内嵌 `## Task`；CLI 动词说明在 `workerCliSection`（两端一份契约） | `host/backends/claude-stream-json/index.ts:610-618`；`host/backends/cli-acp/index.ts:292-304`（`:302`）；`host/backends/dsh-agent/index.ts:151-158`（`:157`）；`host/backends/cli-prompt.ts:23-31` |
| 取消已按「发不发回执」参数化：`cancelDispatch(id, reason, receipt)`；原因模板写死「cancelled by the human[: reason]」；`notifyReceipt(` 调用点恰 3 处并被源码钉死 | `host/dispatch/index.ts:300-313`、`:508`；`tests/domain/receipt-paths.test.ts:162-210` |
| 结算单胜者：`settleWithoutReport` / `report` 在 `table.update` 内复查 running | `host/dispatch/index.ts:279-287`、`:463-466` |
| `report` 只把 body 写进 `reason`；subject 只进工单事件 `data`，**没有持久化** | `host/dispatch/index.ts:465`、`:477` |
| 工具作用域：worker 工具集由 `WORKER_TOOL_NAMES` + 绑定 `workerDispatchId` 决定；`WorkerToolContext.dispatchId` 来自后端 scope 绑定 | `host/tools/names.ts:36`；`host/ports.ts:185-190`；`host/tools/workerTools.ts:16-28` |
| bot 工具只经 Facade（`ctx.facade`） | `host/tools/botTools.ts:4-5`、`:20-32`、`:394-421`、`:424-437` |
| **人类入口今天的样子**（R1 要删的）：命令 `dispatch.followUp` 只为卡片存在（`FollowUpDispatchCommandSchema` `shared/protocol/commands.ts:181-183`、联合 `:191`；`service.ts:156-163` 的 case）；CLI 动词与 bot 工具是另外两个面，与它只共用 `facade.followUp`（`host/facade.ts:362`）。卡上的「修订」框 `client/cards/Cards.tsx:199-271`、`canRevise` `client/cards/workerLineage.ts:79`、locale 键 `client/locale.ts:240-243`、`:147`、`:435`、`:528-531` | 如上 |
| **人类怎么让 B 续活（既有）**：引用一张 bot 卡片 = 对该 bot 的 @（`mentions.ts` 的 `resolve` 把被引用的 bot 加进 addressed；`host/rooms/index.ts:413` 同一函数）；B 的回合正文带引用数据。worker 卡的 `botId` 就是派工的 B，所以「引用 tip 的 worker 卡 + 写修订」天然唤醒 B，不开新面 | `shared/domain/mentions.ts:126-158`；`host/rooms/index.ts:413`；`host/facade.ts:112`；`tests/domain/quote.test.ts:62` |
| 池上限计数只数 `running` + 预约 | `shared/protocol/limits.ts:24-25`；`host/dispatch/index.ts:341-344`、`:181-186` |
| 终态 worker 卡完全冻结（MUTABLE 只剩 steps）；每张卡有自己的审批卡与回执行 | `shared/domain/cards.ts:66-68`；`client/cards/workerApprovals.ts:27-58`；`client/stream/Stream.tsx:59` |
| 插件 Config 今天只有 `cliAcp / sessions / turns / workers`；F12 的 `workerRunMaxMs` 从未有 Config 键 | `host/index.ts:41-63`；`host/app/index.ts:60-68`；`host/dispatch/index.ts:110` |
| CLI：worker 令牌不能派工；`dispatch` 动词已绑定 `--bot-id` = token 的 botId | `host/cli/index.ts:197-209`；`shared/protocol/routes.ts:50` |
| `host/dispatch/index.ts` 629 行（G-20 承认超限）；schemastery 的 number 无 `.int()`（E-3） | `wc -l`；`DECISIONS.md` J-20、`:817` |
| 源码钉死用例读 `host/dispatch/*.ts` 每个文件，行前缀带文件名 | `tests/domain/receipt-paths.test.ts:162-200` |
| `report` 从不取消会话（`releaseWorker` 只删表项）：worker_done 之后 agent 继续跑到自己的回合结束——stream-json 到 `result` 帧、cli-acp 到 prompt 结束才 `teardownLogging`、dsh-agent 到 `whenIdle` 才 `dispose` | `host/dispatch/index.ts:456-486`（`:469`）；三后端如上 |
| 三个后端的 `cancel` 语义不同：stream-json 等 `live.settled`；cli-acp 的 `cancelPrompt` 只等 agent **确认**，teardown 在 prompt 链的 `.then` 里之后才跑；dsh-agent 的 `cancel` → `finish` → `dispose`（await） | `host/backends/claude-stream-json/index.ts:1596`、`:1618-1623`；`host/backends/cli-acp/index.ts:625-637`、`:762-767`；`host/backends/dsh-agent/index.ts:419-435` |
| 记录先于会话存在：`table.create` 写 running → `await openWorker` → 复查 → `workers.set`；其间 `cancelDispatch` 的 `workers.get` 为空、跳过 `session.cancel`，游离会话只在 open 返回时被取消 | `host/dispatch/index.ts:362-425` |
| 三种外部 agent 的 bot 没有 model tool：`cliSection` 是它们唯一的工具面 | `host/backends/cli-prompt.ts:7-16`；`shared/protocol/routes.ts:50`；`DECISIONS.md` SW-10 |

**量化约束**

| 项 | 值 | 来源 |
|---|---|---|
| 每条链轮数 | ≤ `workerFollowUpRoundsMax` = 5（第 1 轮 + 4 次续活），Config 可调（`.min(1)`） | 本设计 D5 |
| 每链同时 running | 1（续活永远挂 tip；tip 在跑则先取消） | D4 |
| 每链最坏预算 | 5 × `workerRunMaxMs`（2 h）= 10 h；每轮独立从零计 | `shared/protocol/limits.ts:67`；`host/dispatch/index.ts:416-430` |
| 池 | 3 / bot、8 全局不变：取消的 tip 释放名额；续活的预约窗口同样经 `reservedSlots` | `shared/protocol/limits.ts:24-25`；`host/dispatch/index.ts:121-126` |
| 前任执行体退出等待 | ≤ `workerRetireWaitMs` = 10 s（开轮前等 `retiring` / `openings`）；超时记 `dispatch.retireWaitTimedOut`：`fresh` 照开（L13），`resume` **拒绝**（L31） | 本设计 §4.1 ③ |
| claude 的恢复判决等待 | ≤ `workerRetireWaitMs` = 10 s：`--resume` 之后首个判决（init 帧 / `RESUME_NOT_FOUND`）不来 → 视为恢复失败，回落 fresh（L34） | 本设计 §4.1 ④ |
| 简报上界 | `fresh`：修订 ≤ `itemTextMax` 8000 + 指引 ≈ 400 码元（比第一版少一行摘要）；`resume`：修订 + 一行标题 | `shared/protocol/limits.ts:35` |
| prev-round 输出上界 | 任务 ≤ 8000 + body ≤ 8000 + 步骤 5 × 200 + 提交 20 × 200 ≈ 20 KB | `shared/protocol/limits.ts:61-66` |
| 回执 | 每轮 ≤ 1 张 009 回执（失败 / 未知 / 人取消 / 重启）；D4 取消的那轮 0 张；一条链 B 最多 5 张 | 设计 009 DW3 / DW6 |

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **血缘（lineage）** | 由 `followUpOf` 串成的线性链；链根 = 无 `followUpOf` 的第 1 轮；轮号 = 从根数起的序号 |
| **tip** | 链上没有后继的那一轮；可能 running 也可能已结算 |
| **续活（follow-up）** | 对 tip 开新一轮：新记录 `followUpOf = tip.id`、同 worktree / 分支；会话按 mode |
| **模式（mode）** | 调用者**必选**的 `resume` \| `fresh`（R2）：`resume` = 新一轮恢复上一轮 worker 的 agent 会话（claude / ccb-dev `--resume <session_id>`，ACP `session/load`，dsh-agent `registry.resume`），修订是它的下一条消息；`fresh` = 全新会话，简报只有指引 + 修订 |
| **实际模式（effective mode）** | 答案里回报的 `mode`：请求的 mode 能办到就是它；恢复不了（会话没了 / 别的 cwd / 宿主没挂持久化 / 判决超时 / 前任根本没记下会话 id）→ `fresh`，bot 据此知道发生了回落 |
| **修订文本（revision）** | 调用者给的 1..8000 字符；是第 n 轮记录的 `task`、卡上显示的文本、两种简报的 `## Revision` 段 |
| **简报（brief）** | 交给 `openWorker` 的 `WorkerInput.task`：`resume` = 标题 + 修订；`fresh` = 指针 + 按需取的提示 + 修订（**不含上一轮摘要**，R2） |
| **上一轮视图（PreviousRound）** | worker 工具返回的前任事实：任务、结局、报告 body、最后步骤、分支提交 |
| **退役（retiring）** | 一轮的记录已离开 running、执行体还没退出的窗口：`retiring: Map<dispatchId, Promise<void>>`，由 `releaseWorker` 从 `WorkerSession.ended` 填；续活开轮前等它 |
| **缝（internals）** | `createDispatch` 交给 `createFollowUp` 的内部对象（§3） |
| **认领（claimed）** | 续活接管了 tip 的 worktree 的标记（内存 `Set<tipId>`，首个 await 之前加、finally 删；N2） |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | **一轮一记录**：每轮是完整的 DispatchRecord，各自结算一次、各自一张卡、各自一次 worker_done、各自 ≤ 1 张回执；**每轮记录自己 worker 的会话 id**（`worker.sessionId`，R3——resume 轮记的是被恢复的同一个 id）；会话恢复是 bot 的可选项而不是记录复用（R2 取代 D1 的「恒不写」） | `followUp` 只 `table.create`；`openRound` 在 `onSession` 回调里 `table.update` 写 `worker.sessionId`；`report` / `settleWithoutReport` 的写内守卫按 id 各自成立（`:279-282`、`:463-466`） |
| N2 | **整条链同一 worktree 与分支**：第 n 轮的 `repo / branch / worktreePath / baseCommit` = 链根的值；续活不调 `worktree.prepare`，任何失败路径不调 `worktree.remove`。resume 的会话存的 cwd 就是这个 worktree（dsh-agent `meta.cwd`；claude / ACP 由子进程的 cwd 给） | `openRound` 的 `ownsWorktree=false` 分支；用例钉 `prepare` 调用数不增、`removals` 为空 |
| N3 | **一条链同时至多一轮 running，续活永远挂 tip，前任的执行体先退出再开轮**：进程内按链根加锁，锁内重算 tip；点名的 id ≠ tip → 拒绝；取消等在途 open 登记、开轮等 `retiring`（都有界）；**`resume` 模式下退役等待超时 → 拒绝**（一份转录不能被两个活会话接着写；`fresh` 保持超时照开） | `lineageLocks`（§3）；`openings` / `retiring` + `WorkerSession.ended`（§4.1 ③④）；dsh-agent 侧的写所有权是第二道保险（§10-3 d）；用例：两个并发续活一成一拒；延迟退出的假后端下第 n 轮的 `openWorker` 不早于前任 `ended`；resume + 握住 `ended` → invalidRequest 且无新记录 |
| N4 | **D4 的取消静默**：tip running 且被点名 → `internals.cancelDispatch(tip, reason, undefined)`——记录 failed、卡 terminated、worker cancel，**不发** 009 回执；半成品留在 worktree | 唯一取消路径的第三参数由调用方显式传；源码钉死用例读 `host/dispatch/*.ts`；变异：传 `'cancelled'` → 红 |
| N5 | **链长 ≤ 上限，链完整才可信**：新轮号 = 链长 + 1 ≤ `workerFollowUpRoundsMax`；超过 → `FollowUpLimit`；环 / 自指 / 祖先缺失 / 过深 → `invalidRequest` + `dispatch.lineageCorrupt`；判定在取消 tip **之前** | `lineageOf` 带访问集与步数上限 |
| N6 | **作用域**：bot 路径 `tip.botId !== callerBotId` → NotOwner；人类**没有直接入口**（R1：引用卡片唤醒的是 B，续活仍走 B 的工具 / CLI）；prev-round 只读调用者自己的 `followUpOf` 前任；worker 令牌不能续活；`mode` 只接受 `resume` \| `fresh` | 门面同一检查；`WORKER_TOOL_NAMES` 不含续活工具；`host/cli` 对 worker 令牌拒；wire 上的枚举 + 模块内复查 |
| N7 | **链的事实全部推导**：轮号、tip、链根都从 `followUpOf` 推导，不存计数、不改卡 DTO、不加 RoomCommand 字段；**实际 mode 也不存**（答案带回，D7 仍只许一个新字段） | 纯函数 `shared/domain/dispatch-lineage.ts`；`CardRecordSchema` / `RoomCommand` 零改动 |
| N8 | **既有结构性路径按行覆盖整条链**：`cancelRoom` / `cancelBot` / `purgeOrphans` / `recover` / `dispose` 对每一轮照旧 | 它们本就遍历 `table.list()`；各加一条血缘用例钉住，代码零改动 |

## 3. 边界与接口契约

依赖方向不变。第一版的加法保留，第二版的变化用 **R** 标出：

| 接口 | 现在（第一版） | 改为（第二版） |
|---|---|---|
| `DispatchRecordSchema`（`host/storage/records.ts:346-362`） | `+= followUpOf: id.optional()`；领域 / DTO 同步 | **不变**（唯一存储改动仍是 D7）。`worker.sessionId` 由 `openRound` 写入（R3） |
| `LIMITS`（`shared/protocol/limits.ts`） | `+= workerFollowUpRoundsMax / workerPrevRoundCommitsMax / workerRetireWaitMs` | **不变**（claude 的判决等待复用 `workerRetireWaitMs`） |
| `ERROR_CODES` + `STATUS` | `+= 'FollowUpLimit'`（429） | **不变**；resume 的退役超时 / 非法 mode 复用 `invalidRequest` |
| `CommandDto`（`shared/protocol/commands.ts:172-195`） | `+= FollowUpDispatchCommandSchema`（`dispatch.followUp`） | **R1：删除**——`FollowUpDispatchCommandSchema` 与联合里的一员移出；`service.ts` 的 `case 'dispatch.followUp'`（`:156-163`）移出；结果类型不再有它的分支。旧客户端发它 → `invalidRequest`（与其它未知命令同款） |
| `DispatchFacade`（`host/facade.ts:340-362`） | `followUp(botId, { dispatchId, revision }): Promise<Dispatch>`、`previousRound` | **R2：**`followUp(botId, { dispatchId, revision, mode: FollowUpMode }): Promise<FollowUpOpened>`，`FollowUpOpened = { readonly dispatch: Dispatch; readonly mode: FollowUpMode }`（`shared/domain/types.ts`）——实际 mode 不进记录（N7），只能随答案走。`previousRound` **不变**。登记 `CONTRACT-CHANGE-REQUESTS.md` |
| `DispatchModule` / `DispatchDeps` | `+= followUp / previousRound`、`followUpRoundsMax?`、`workerRetireWaitMs?`、`shell?` | 签名随 Facade；deps **不变** |
| **缝** `host/dispatch/follow-up.ts` | `FollowUpInternals = { table, cancelDispatch, openRound(input: RoundInput): Promise<Dispatch>, reservedSlots, openings, retiring, claimed }` | `openRound(input: RoundInput): Promise<FollowUpOpened>`；**`RoundInput += resumeSessionId?: string \| undefined`、`freshBrief?: string \| undefined`**（见 `WorkerInput`）；`start` 取 `.dispatch`。follow-up.ts 对 index.ts 的闭包状态仍**只经 internals 触碰** |
| `Config` / `AppOptions` | `workers.followUpRoundsMax` | **不变** |
| `host/tools/names.ts` | `dispatchFollowUp`、`workerPrevRound` | **不变** |
| `host/ports.ts` `WorkerInput` | `{ worktreePath, task, sink, dispatchId?, roomId? }`（`:124-146`） | **R2 / R3：**`+= resumeSessionId?: string \| undefined`（要恢复的前任会话 id；缺省 = 新会话）、`+= freshBrief?: string \| undefined`（恢复不了时新会话读的指针简报；只在 `resumeSessionId` 给出时读——claude 的回落要再 spawn 一个子进程，stdin 不能重放）、`+= onSession?: (session: { readonly sessionId: string \| undefined; readonly mode: FollowUpMode }) => void \| undefined`（**mode 必在 `openWorker` 返回前给出**；session id 后到时再调一次，`undefined` = 该后端没有 id）。`WorkerSession` **不变**。登记 `CONTRACT-CHANGE-REQUESTS.md` |
| 三后端 `openWorker` | 返回 `{ cancel, ended }`，会话 id 不上报 | **R3：**claude-stream-json：`runWorkerChild` 加 init 分支（与 `:1169-1177` 同形、同 `!aborted` 守卫）→ `onSession`；`resumeSessionId` → `buildStreamJsonArgs` 的 `sessionId`；恢复失败（`RESUME_NOT_FOUND` 且未见 init，或判决超过 `workerRetireWaitMs`）→ 取消该子进程、以 `freshBrief` 再 spawn 一个 → `onSession({ mode: 'fresh' })`。cli-acp：`start()` 收 worker 的 `resumeSessionId`（`:591` 的 `known`），`target.sessionId` 与请求比较得 mode，`openWorker` 在 `start` 返回后、prompt 之前同步 `onSession`（`:741-748`）。dsh-agent：`resumeSessionId` → `registry.resume({ resumeSessionId, setup })`（与 `:266-271` 同形，任一抛出 → `registry.create`），`setup` 里 `agent.session.id` 即被恢复的 id → `onSession`；修订经 `agent.followup`（`:442`）。**实现注**：worker 会话整段搬到 `host/backends/dsh-agent/worker.ts`（`openWorkerAgent`，`index.ts` 原已 500 行），`index.ts` 再导出 `workerPreamble` / `isMissingCredential` / `isNoModelSelection` / `needsRoutePick`，既有 import 路径不变（J-29） |
| `RoomCommand` / `CardRecordSchema` / `PostRecordSchema` / `TurnTrigger` / `SystemNotice` | — | **不变** |
| `CLI_VERBS` + `CLI_REQUEST_SCHEMAS`（`shared/protocol/cli.ts:106-109`） | `'dispatch-follow-up'`：`{ botId, dispatchId, revision }`；`'prev-round'` | **R2：**`'dispatch-follow-up'` `+= mode: z.enum(['resume', 'fresh'])`（**必填**，缺 / 非法 → zod 拒）；`prev-round` 不变。登记 `CONTRACT-CHANGE-REQUESTS.md` |
| `host/cli/index.ts` 动词分派（`:212-221`） | `dispatch-follow-up` → `{ dispatchId, round, branch, state }` | **R2：**`facade.dispatch.followUp(botId, { dispatchId, revision, mode: request.mode })` → `{ dispatchId, round, branch, state, mode: opened.mode }` |
| `bin/bot-rooms.mjs`（`VERBS` `:31`、用法 `:44`、`bodyFor` `:137-144`）+ `cli-prompt.ts`（`cliSection` `:15`、`workerCliSection` `:30`） | `dispatch-follow-up --bot-id --dispatch-id --revision [--timeout-ms 120000]` | **R2：**`+= --mode resume\|fresh`（`mode` 同名映射，零改动）；用法与 `cliSection` 的一行说明两种 mode 的取舍（「resume 让 worker 带着上一轮的上下文继续；fresh 开新会话按指引读」）；`--timeout-ms 120000` 提示保留（L28）。两端一份契约（ADR-13） |
| bot 工具 `bot-rooms_dispatch_follow_up`（`host/tools/botTools.ts:424-437`） | 参数 `{ dispatch_id, revision }`，输出 `{ ok, dispatch_id, round, branch }` | **R2：**参数 `+= mode`（枚举，必填）；输出 `+= mode`（实际用的）；描述改写：resume / fresh 的取舍、答案的 `mode` 说明是否回落 |
| `shared/domain/dispatch-lineage.ts` | `previousRoundLine`、`followUpBrief({ round, max, prevLine, baseCommit, revision })` | **R2：**`+= export type FollowUpMode = 'resume' \| 'fresh'`、`const FOLLOW_UP_MODES`；`followUpBrief(input: { round, max, prevDispatchId, revision })`——**删 `prevLine` 参数**，产出指针简报；`+= revisionBrief({ round, max, revision })`；**`previousRoundLine` 删除**（唯一调用者是简报；`isFollowUpCancel` 留给卡面板） |

```ts
// shared/domain/dispatch-lineage.ts（第二版的变化；kebab-case 同 dispatch-receipt.ts）
// 实现注：FollowUpMode / FOLLOW_UP_MODES 在 L0 shared/protocol/enums.ts 也声明一份（CLI 的 z.enum 不能 import L1，I15），
// 两份由 tests/protocol/cli-verbs.test.ts 与 tests/domain/dispatch-lineage.test.ts 钉死集合相等（J-23）。
export type FollowUpMode = 'resume' | 'fresh'
export const FOLLOW_UP_MODES: readonly FollowUpMode[] = ['resume', 'fresh']
export function lineageOf<M extends LineageMember>(lookup: LineageLookup<M>, id: string, max: number): { readonly first: M; readonly round: number } | undefined
export function roundOf(lookup: LineageLookup, id: string): number | undefined
export function isFollowUpCancel(reason: string | undefined): boolean
/** The `fresh` brief (R2): a pointer and the revision only — no summary of the previous round is injected any more; the worker fetches details itself. */
export function followUpBrief(input: { readonly round: number; readonly max: number; readonly prevDispatchId: string; readonly revision: string }): string
/** The `resume` brief (R2): the resumed session already holds its task and context; the revision is its next message. */
export function revisionBrief(input: { readonly round: number; readonly max: number; readonly revision: string }): string
export function roundTitleOf<M extends LineageMember>(record: M, lookup: LineageLookup<M>, max: number): string
export const FOLLOW_UP_CANCEL_REASON = 'superseded by round'

// host/ports.ts（WorkerInput 加法）
export interface WorkerInput {
  // …worktreePath / task / sink / dispatchId? / roomId? 不变…
  /** Design 010 R2: the previous round's worker session to resume; undefined = a fresh session. A backend that cannot restore it opens a fresh one on `freshBrief` and reports mode 'fresh'. */
  readonly resumeSessionId?: string | undefined
  /** The `fresh` brief, read only on a resume fallback (claude's is a second child: its stdin cannot be replayed). */
  readonly freshBrief?: string | undefined
  /** Design 010 R3: the mode is reported before `openWorker` resolves; the session id comes along when the backend has one (again later if it lands later). */
  readonly onSession?: ((session: { readonly mode: FollowUpMode; readonly sessionId: string | undefined }) => void) | undefined
}

// host/dispatch/follow-up.ts（缝的变化）
export interface FollowUpInternals {
  // …table / cancelDispatch / reservedSlots / openings / retiring / claimed 不变…
  readonly openRound: (input: RoundInput) => Promise<FollowUpOpened>
}
export interface RoundInput {
  // …id / bot / roomId / repo / branch / worktreePath / baseCommit / task / brief / itemId / followUpOf / ownsWorktree 不变…
  readonly resumeSessionId?: string | undefined
  readonly freshBrief?: string | undefined
}

// shared/domain/types.ts（加法）
export type FollowUpOpened = { readonly dispatch: Dispatch; readonly mode: FollowUpMode }
export type PreviousRound = { readonly round: number; readonly task: string; readonly state: DispatchState; readonly report: string | undefined; readonly lastSteps: readonly string[]; readonly commits: readonly string[]; readonly branch: string; readonly baseCommit: string }
```

下游代价：`openRound` 把 `resumeSessionId` / `freshBrief` / `onSession` 递给 `openWorker`，`onSession` 带 id 时 `table.update(id, (row) => ({ ...row, worker: { ...row.worker, sessionId } }))`（只改 `worker`，记录已删 / 已结算都安全——`update` 是读-改-写 `host/storage/table.ts:98`；写失败只记 `dispatch.sessionIdWriteFailed`，不影响开轮）。**实现注**（J-25）：开放时那次写入在 `workers.set` / `register(session)` 之后、答复之前 `await`——否则答案里的 `dispatch.worker.sessionId` 会跑输写入；之后才落地的 id（claude 新会话的 init）仍是 fire-and-forget，失败只记日志。`tests/dispatch/helpers.ts` 的 FakeWorkers 要调 `onSession`、可握住 `resumeSessionId` 走回落（旋钮 `reportSessions` / `failResume`）；`tests/dispatch/worker-follow-up.test.ts` 的「`worker.sessionId === undefined`（D1）」**翻转为已写入**；`tests/storage/domain-spec.test.ts` 加一例「有 id 的行照旧解析」。

## 4. 数据流

### 4.1 续活：入口 → 取消 tip → 开轮 → 简报 → worker → 报告 → 回执

```
① 入口（两入口；人类经引用，R1）
   bot（dsh-agent）：回合内调 bot-rooms_dispatch_follow_up { dispatch_id, revision, mode }（host/tools/botTools.ts:424-437）
        → facade.dispatch.followUp(ctx.botId, { dispatchId, revision, mode })
   bot（cli-acp / claude-code / ccb-dev）：回合内跑随包 CLI dispatch-follow-up --bot-id <id> --dispatch-id <id> --revision "<修订>" --mode resume|fresh（host/cli:212-218）
        → zod：mode 缺 / 非法 → invalidRequest → worker 令牌 unauthorized（:199 同句）→ asBot → facade.dispatch.followUp(request.botId, { dispatchId, revision, mode })
   人 ：在 tip 的 worker 卡上「引用」+ 写修订 → 发帖（既有：引用 bot 卡片 = @ 该 bot，mentions.ts:137；卡的主人是派工的 B）
        → B 的回合正文带引用与修订 → B 自己决定 mode，调 ① / ①'（或者不续：直接回帖）。host 不为人类开任何续活面
② followUp(botId, { dispatchId, revision, mode })（host/dispatch/follow-up.ts；经 internals 触碰 index.ts 的闭包）
   record = table.get(dispatchId)（缺 → UnknownDispatch）
   botId 给出且 ≠ record.botId → NotOwner
   revision：trim 后为空 → invalidRequest；mode ∉ FOLLOW_UP_MODES → invalidRequest（wire 已拒，模块再查一次）
   bot / room 重读（BotNotFound / RoomNotFound）
   —— 以下每一条都无副作用，且都在取消 tip 之前（L14）——
   lineageOf(table.get, dispatchId, max)：环 / 自指 / 断链 / 过深 → invalidRequest + log('dispatch.lineageCorrupt')；first / round 得出
   round >= max → FollowUpLimit（detail: this task already has <round> rounds (limit <max>); start a new task）
   repoAllowed(first.repo, room.defaultWorkingDir, bot.workingDirs) → NotYourRepo
   Orca 守卫（KEEP，三条与 :335-340 同文，用 record.botId / record.roomId）
   deps.openWorker === undefined → BackendUnavailable
   **resume 的前提（R2）**：resumeSessionId = record.worker.sessionId；undefined（R3 之前开的轮 / 后端没有 id / 开放失败的那轮）→
     实际 mode = fresh（log 'dispatch.followUpResumeSkipped' { reason: 'no session id' }），不是拒绝——在取消之前判，无副作用
   链锁：lineageLocks.has(first.id) → invalidRequest；否则 set（首个 await 之前）
   锁内重算 tip = tipOf(table.list(), first)
   dispatchId !== tip.id → invalidRequest（detail 带 tip.id）
   pool：running(本 bot, ≠ tip) + reserved(本 bot) >= 3 → TooManyWorkers；全局 8 同（tip 不动）
   existsSync(first.worktreePath) 否则 WorktreeFailed
   **同一同步步**：newId → reservedSlots.set(newId, botId) → claimed.add(tip.id)——都在取消之前（L8 / N2）
③ 前任收尾（L13；resume 多一条拒绝，R2）
   tip.state === 'running'（D4）→ 先等 tip 的在途 open（有界，phase 'open'）→ await internals.cancelDispatch(tip.id, `${FOLLOW_UP_CANCEL_REASON} ${round + 1}`, undefined)
     .catch(AlreadyReported → 继续)  其它错误 → 重抛（log followUpFailed{stage:'cancel'}），不开新轮
     （取消本身也有界——审查修复 J-36：等 teardown 超过 workerRetireWaitMs → log dispatch.cancelWaitTimedOut 后继续；记录在等 teardown 之前已结算，真正的安全是后面的退役等待）
   tip 已结算 → 先等 retiring（phase 'retire'）、再等在途 open（phase 'open'）
   等执行体退出：await race(retiring.get(tip.id) ?? resolve, sleep(workerRetireWaitMs))
     超时：fresh → log('dispatch.retireWaitTimedOut', phase: 'retire') 继续（L13）
           resume → **拒绝** invalidRequest 'the previous round's process has not exited within <ms>; try again' + log('dispatch.followUpFailed', { stage: 'retire' })
             （L31：两个活会话不能共用一份转录；D4 的取消已经发生——tip 保持已取消、仍是 tip、无后继，对同一 tip 重试即可；不预取消：取消必须先于等待）
     **实现注**（J-30）：拒绝覆盖**两个阶段**（`open` 与 `retire`）与**两条分支**（D4 取消后的 running tip、已结算的 tip）——open 仍在途的前任与执行未结束的前任是同一种「不确知已退出」的危险
   重读 bot / room → BotNotFound / RoomNotFound（log followUpFailed{stage:'recheck'}），不开轮
④ openRound（start 尾部抽出，:349-452；收扁平的 RoundInput；**没有任何会拒绝的守卫，也不自己预约**）
   预约与认领已在 ② 完成；itemId = tip.itemId；brief 由 follow-up.ts 在取消之后算好传入
   prepared = { path: first.worktreePath, baseCommit: first.baseCommit }，branch = first.branch，repo = first.repo（不 prepare）
   记录 { id: newId('disp'), …, task: revision, state:'running', worker: { pid: undefined, sessionId: undefined }, followUpOf: tip.id, startedAt } → table.create
     （openings.set(id, registered) 在 table.create 之前的同一同步步）
   worker-card 命令（卡 task = revision）→ progressPostId 写回
   opened = openWorker({ bot, cwd: first.worktreePath }, { worktreePath, task: brief, dispatchId, roomId, sink,
        resumeSessionId: mode === 'resume' ? resumeSessionId : undefined, freshBrief: mode === 'resume' ? followUpBrief(…) : undefined,
        onSession: ({ mode, sessionId }) => { effective = mode; if (sessionId !== undefined) table.update(id, row => ({ ...row, worker: { ...row.worker, sessionId } })) } })
     → await opened（resume：此刻 mode 已定——init / load / registry.resume 成功 = resume，否则后端已回落 fresh）→ 开放后复查 → workers.set → registered resolve
     → await 开放时那次 worker.sessionId 的写入（实现注，J-25：答案里的记录带着 id）→ F12 计时器
   失败 → failOpen（记录 failed、卡 failed、错误同步抛，不发回执）但不 worktree.remove（ownsWorktree=false；claimed || 后继记录 时不归还）
   finally：reservedSlots.delete、claimed.delete、openings.delete、lineageLocks.delete
   → { dispatch, mode: effective ?? 'fresh' }
⑤ 简报（纯函数；进 WorkerInput.task，三个后端原样消费）
   resume：revisionBrief → '## Revision (round N of <max>)' + 修订文本（worker 的会话里已有任务与全部上下文；prev-round 工具 / 动词仍在）
   fresh ：followUpBrief →（逐字 = `shared/domain/dispatch-lineage.ts` 的 `followUpBrief`，`tests/domain/dispatch-lineage.test.ts` 钉死）
     '## Follow-up (round N of <max>)'
     'You continue the work of dispatch <tip.id> (round N-1 of this task) in this same worktree and branch: its committed and uncommitted work is there.'
     'Details on demand: bot-rooms_worker_prev_round (dsh-agent) or the bot-rooms CLI verb prev-round (previous task, how it ended, its report, last steps, commits).'
     '## Revision (round N of <max>)' + 修订文本
     ——没有上一轮摘要（R2）：结局 / 报告由 worker 自己按需取
⑥ worker 跑：progress / 审批 / worker_done 经**本轮** dispatchId 的 token 与工具绑定（resume 轮的工具绑定也换到新 id：dsh-agent 的 setup 重新注册、claude / ACP 的子进程环境带新 dispatchId）
   → report（:456-486）：本轮 succeeded|failed、卡 done|failed、工单事件、失败发 009 回执（task 带 roundTitleOf 前缀）
   F12 / 无回报 / 人取消 / 重启 → 009 回执照旧；之后本轮成为 settled tip，可再续（resume 用它记下的 id——与上一轮同一个）
     （claude 的 attempt 子进程一旦判决 resumed 就是本轮的子进程：它的 idle / error 状态照常经 `onStatus` 到 host/dispatch，F14 对 resume 轮同样成立——审查修复 J-36）
⑦ 客户端：记录 create → dispatch 资源事件 → state.dispatches upsert；卡帖到达 → WorkerCard 按 workerLineage.ts 渲染（§4.3，只显示）
```

### 4.2 按需取上一轮（D3，不变）

```
worker（dsh-agent）调 bot-rooms_worker_prev_round（无参数）→ runningDispatch(ctx) 守卫（workerTools.ts:23-28）
  → facade.dispatch.previousRound(ctx.dispatchId)
worker（cli-acp / claude-code / ccb-dev）调随包 CLI prev-round --dispatch-id <自己的 id>（host/cli：asWorker 令牌绑定）
  → facade.dispatch.previousRound(request.dispatchId) → PreviousRound | null（JSON）
  record = table.get(dispatchId)；record.followUpOf 缺失 → undefined（工具输出 previous: null）
  prev = table.get(record.followUpOf)（缺 → undefined + log）
  lastSteps = posts.get(prev.roomId, prev.progressPostId)?.card 步骤 尾 5 × 200
  commits = shell('git --no-optional-locks log --oneline -n 20 <prev.baseCommit>..HEAD', { cwd: record.worktreePath })：失败 → [] + log（不抛）
  → { round, task: prev.task, state: prev.state, report: prev.reason, lastSteps, commits, branch, baseCommit }
```

`prev.baseCommit` = 链根的创建点（N2），所以 `base..HEAD` 列出**整条链**的提交；`--no-optional-locks` 让它与 worker 自己并发的 git 不抢 index.lock。第二版里它的分量更重：`fresh` 简报不再带摘要，上一轮的结局 / 报告只从这里来（`resume` 轮自己就是前任，通常不问）。

### 4.3 客户端（只显示；R1 删掉「修订」框）

- 纯模块 `client/cards/workerLineage.ts`：`lineageIndexOf(dispatches): { roundOf: Map<id, number>; prevOf: Map<id, DispatchDto> }`——沿 `followUpOf` 回溯（访问集防环、≤ `LIMITS.workerFollowUpRoundsMax + 1` 步），祖先不在列表时 roundOf 省略、该轮不标；输入引用不变 → 输出引用稳定（`useMemo([state.dispatches])`）。**`canRevise` 与 `tipOf` 一起删除**（实现注，J-32：`canRevise` 是「修订」框的规则，`tipOf` 唯一的读者就是它——「上一轮」面板只读 `prevOf`，不需要 tip）。
- `WorkerCard`（`client/cards/Cards.tsx:134-271`）：① 头部徽章旁 round > 1 时出「第 N 轮 · 修订」（KEEP）；② 任务行下「上一轮」按钮 → **就地展开一张面板**：内容全部来自 `prevOf.get(id)`（上一轮任务、结局、报告 / 原因 `reason` 有界、分支），面板底部「跳到上一轮卡」链接 → `scrollToPost(prev.progressPostId)`（折叠区先 `store.expandClearPost`；未加载 → 既有 toast；prev 无卡 → 不出链接）；被 D4 取消的前任显示「已被本轮修订接替」（KEEP）；③ 续活轮的 section 加 `br-card--round`（左缩进一级 + 竖线）（KEEP）；④ ~~「修订」框~~ **删除**（R1）：`textarea` / 提示行 / 「发出修订」/ `runCommand(…dispatch.followUp…)` / 受理清空 / 拒绝保留文本 / `toast.followUpSent` 全部移除，`Cards.tsx` 回到只显示。
- **人类怎么续（R1）**：既有「引用」按钮（`client/stream/quoteTarget.ts`、`Composer.tsx:6` 的「被引用的 bot 算被 @」提示）——人类引用 tip 的 worker 卡、写修订、发帖 → B 被唤醒（`host/rooms/index.ts:413`）→ B 在回合里看到引用的卡与自己记录里的 `followUpOf` 链，决定 mode 并调工具 / CLI。**零新 UI**；卡上不再给人类任何续活控件。B 若选择不续，回帖说明即可。
- 「嵌套」= 缩进 + 标签 + 面板，**不重 parent**（§6 分歧六）。
- locale zh / en 各 −5 键：删 `card.reviseWorker`、`card.revisePlaceholder`、`card.reviseSubmit`、`card.reviseRunningHint`、`toast.followUpSent`；**留** `card.roundLabel`、`card.previousRound`、`card.previousRoundJump`、`card.previousRoundSuperseded`（`client/locale.ts:40-41`、`:239-242`、`:522-525`）、`error.FollowUpLimit`（`:357`、`:640`；无 `{max}` 占位：B 的工具 / CLI 答案里有英文 detail，客户端这句只剩兜底——旧客户端残留命令也不会再到达它，因为命令在 wire 上就被拒）。parity 由 `tests/client-infra/locale.test.ts:132` 钉死。

### 4.4 失效协议（显式；隐式失效、队列、定时器无新增，F12 按轮各自计时）

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| `lineageLocks: Map<rootId, true>`（内存） | 首个 await 之前 set、finally delete；进程重启即空 | follow-up.ts |
| `reservedSlots`（既有） | 同 `start`：预约 → finally（含 openRound 抛出） | follow-up.ts |
| `openings: Map<dispatchId, Promise<WorkerSession>>`（内存） | `openRound` 在 `table.create` 之前 set 一个 deferred：`workers.set` 时 resolve，游离会话被复查取消后 / failOpen 后 reject，`finally` delete | index.ts（openRound） |
| `retiring: Map<dispatchId, Promise<void>>`（内存） | `releaseWorker` 从 `workers.get(id)?.ended` set，resolve 后 delete | index.ts（releaseWorker） |
| `claimed: Set<tipId>`（内存） | follow-up.ts 首个 await 之前 add、`finally` delete；后继记录是持久形式 | follow-up.ts |
| `worker.sessionId`（**持久**，R3） | 后端 `onSession` 带 id 时写一次；之后不变（resume 轮写的 = 前任的 id）；开放失败的轮没有 id；旧 host 剥不掉它（字段早在 schema 里） | index.ts（openRound 的回调） |
| `state.dispatches` → `lineageIndexOf` | dispatch 表任何写 → `kind='dispatch'` 事件 → upsert → useMemo 重算 | store / 客户端 |
| prev-round 的 `lastSteps` / `report` | 持久化；`purgeOrphans` 删房间 → undefined | 启动清孤儿 |
| 取消之前的池名额 | 预约在取消之前、与池检查同一同步步 | follow-up.ts |

## 5. 失败路径

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| L1 | `dispatchId` 不存在 | `table.get` 缺 | UnknownDispatch（404），无副作用 | — |
| L2 | 别的 bot 点名（工具路径） | `record.botId !== botId` | NotOwner | — |
| L3 | 修订文本为空 / 全空白 / 超长；**`mode` 缺 / 非法**（R2） | CLI zod `z.enum` / 工具枚举参数 / 模块 trim + `FOLLOW_UP_MODES` | invalidRequest / InvalidArguments；wire 就拒；F22 同 commandId 重发不重试（CLI 没有命令面） | 改参数 |
| L4 | 链到上限（第 6 轮） | `round >= max`（配置值） | FollowUpLimit（429）+ 文案「开一个新任务」；判定在取消之前，tip 不动 | `dispatch` 开新链 |
| L5 | 链损坏：成环 / 自指 / 祖先缺失 / 过深 | `lineageOf` → undefined | invalidRequest + `dispatch.lineageCorrupt`；不取消、不开轮 | 人工修库 |
| L6 | 续的不是 tip | 锁内重算 | invalidRequest（detail 带 tip.id） | 对 tip 续 |
| L7 | 同一链两个续活并发（两个 bot 调用 / B 的两次调用） | `lineageLocks` | 第二个在首个 await 之前被拒；任何抛出都经 finally 释放锁 | 败者重试 |
| L8 | 池满 | 计数排除将被取消的 tip | TooManyWorkers，在取消之前判；取消之后仍可能拒绝的只剩重读（L14 末尾）、取消写失败（L12）与 **resume 的退役超时（L31）** | 等名额 / 重试 |
| L9 | 第 1 轮的 worktree 目录被删 | `existsSync` | WorktreeFailed，在取消之前判 | 新派 |
| L10 | **tip 仍在跑（D4）** | `tip.state === 'running'` | 静默取消；半成品留 worktree；名额释放后本轮占用 | — |
| L11 | tip 在判定与取消之间自己结算 | AlreadyReported / settleSkipped | 视为已结算继续 | 自动 |
| L12 | 取消的存储写失败 | `cancelDispatch` 抛 | 重抛、不开新轮、`followUpFailed{stage:'cancel'}` | 人类看卡 |
| L13 | **前任的执行体与第 n 轮同时存在于同一 worktree**（三条路径：(a) 已结算但 agent 还在跑完自己的回合；(b) cli-acp 的 cancel 只等确认；(c) tip 的 open 仍在途） | ③ 的等待 + 两个新表 | 有界等待；超时 → `retireWaitTimedOut` 后**仅 `fresh` 照开**（两个进程一个树，今天 L13 的已接受风险）；`resume` 见 L31 | 看日志 / 卡 |
| L14 | repo 不在白名单 / 工单已删 / 改主 / 异房间 / bot 或房间已删 / bot 改绑；**取消或等待期间 bot / 房间被删** | 守卫上提到 ② + 之后重读 | 取消之前全无副作用；之后 → `followUpFailed{stage:'recheck'}`，tip 保持已取消、可重试 | 修目录 / 修绑定 |
| L15 | 新轮起不来（含 **resume 的后端在 open 时就回落之后仍起不来**） | `failOpen` | 新记录 failed、卡 failed、错误抛给调用方，不发回执；不归还 worktree；这轮以 failed 留在链里、**没有会话 id**——下一次续活对它请求 resume → 实际 fresh（L33） | 再续一次（fresh） |
| L15b | 第 1 轮的 `start` 在 open 仍在途时记录已结算，而续活已接管 worktree | `openRound` 的 catch：`claimed` / 后继记录 | 不 `worktree.remove` | — |
| L28 | CLI `dispatch-follow-up` 超过 bin 的默认 30 s（取消的 teardown + ≤ 10 s 退役等待 + **resume 时 ≤ 10 s 的判决等待 + 失败后那个子进程的收尾** + 新轮 spawn） | 客户端 abort 只断 fetch | 提示 `--timeout-ms 120000`、「超时的调用仍会开轮，不要重试」；claude / ccb-dev 的 resume 轮最坏比 fresh 多 ≈ 10–12 s（实现注，J-27） | 调大 `--timeout-ms` |
| L16 | openWorker 期间房间 / bot 被删 | 开放后复查 | 取消游离会话并抛；不归还 worktree | — |
| L17 | 本轮 running 时进程重启 | `recover` | 转 unknown + 009 回执；链完好；**上一轮的会话 id 仍在它的记录里**，可对该 unknown 轮续活（resume 恢复的是 unknown 轮自己的会话）。**实现注**（审查）：重启后 `retiring` 为空、`worker.pid` 从未写入，所以对 unknown 轮的 `resume` **不等任何执行体**——claude / ccb-dev / ACP 的子进程若在宿主崩溃后还活着（dsh-agent 的 agent 随进程死；⌘Q 走 dispose 会先取消），L31 的保证对这一种 tip 不成立：已知限制 §8 (9)，(q) 钉死现状 | 自动 |
| L18 | 删房间 / 删 bot / 清空历史 / 清孤儿 / 卸载 | — | 不变（N8）；dsh-agent 的 worker 转录留在宿主会话存储里（§8） | — |
| L19 | 人点本轮的「取消派工」 | `cancel` | 不变：009 `cancelled` 回执给 B | — |
| L20 | 续一个 unknown 轮 | tip.state 'unknown' | 允许；`fresh` 简报不含结局（worker 用 prev-round 取）；`resume` 恢复它自己的会话 | — |
| L21 | 续一个 succeeded 轮 | — | 允许（追加需求 / 收尾） | — |
| L22 | prev-round：第 1 轮 / 前任缺失 / 无卡 / git 失败 | — | undefined / [] + log；永不抛到 worker | — |
| L23 | 修订文本含秘密 | — | 与 task 同策略：不扫描；输出侧 SW-3 脱敏 | — |
| L24 | 旧客户端（未 ⌘R）发 `dispatch.followUp` | 命令面 | **R1 后**：invalidRequest（未知命令同款）；旧客户端仍能解析 DTO，轮次卡各为顶层普通卡 | ⌘R |
| L25 | 旧 host 回滚读到带 `followUpOf` / `worker.sessionId` 的行 | zod | 两者都是 schema 里的键，旧 host 读得到；旧 host 不会 resume（没有 mode），续活一律 fresh 且不写 id——无害 | — |
| L26 / L27 | 卡先到记录后到；链根卡在折叠区 | `lineageIndexOf` | 不变 | — |
| **L29** | **resume：会话文件没了**（claude 的转录被清、ACP agent 的会话目录被删、dsh-agent 的会话存储被清） | claude：`RESUME_NOT_FOUND` 且未见 init（与回合路径 `:1450` 同判）；ACP：`session/load` / `session/resume` 抛 **或握手超时**（审查修复 J-36：worker 路径的超时与抛同款——进程还活着、只是这一个请求没答；回合路径仍重抛可重试的 open 错误给 `turns` 重开）→ 已有的 `session/new`（`:594-610`）；dsh-agent：`registry.resume` 抛（unknown session） | **回落 fresh**：claude 取消第一个子进程、以 `freshBrief` 再 spawn；ACP / dsh-agent 直接走新会话。答案 `mode: 'fresh'`；log `dispatch.followUpResumeFallback { reason }`（claude 另有 `backend.resumeFallback`） | 自动；bot 据 `mode` 决定是否在修订里补上下文 |
| **L30** | **resume：会话属于别的 cwd**（转录被搬 / 记录的 worktree 被换） | claude 对异 cwd 的 `--resume` 以错误退出（走 L29 同判）；ACP agent 在 `session/load` 的 `cwd` 参数下拒载 → 抛 → L29；dsh-agent 的 resume 不带 cwd、用会话自己存的（`:210-211`）——它存的本来就是 worktree（N2），不会发生 | 同 L29 回落 fresh。N2 保证链上只有第 1 轮的 worktree，这条只在手工改库 / 搬转录时出现 | 修库 |
| **L31** | **resume：前任的进程可能还活着**（退役等待超时；**实现注**：在途 open 的等待超时同样算——两阶段 `open` / `retire`、两条分支都拒，J-30） | `waitBounded` 超时（任一阶段）且请求的 mode = resume | **拒绝** invalidRequest 'the previous round's process has not exited within <ms>; try again' + `followUpFailed{stage:'retire'}`；不开轮、无记录。tip 已被 D4 取消（取消先于等待，不预取消）——同一 tip 可重试，重试时前任多半已退。dsh-agent 侧即便漏网也有写所有权兜底（第二个 resume 失败 → L29 回落） | 稍后重试（同一 tip id） |
| **L32** | **resume：dsh-agent 不能恢复**（宿主没挂 `sessionPersistence` → 'cannot resume: session persistence is not configured'；活句柄握着所有权；会话 id 在存储里不存在） | `registry.resume` 抛（任一） | 回落 `registry.create`（新 id `bot-rooms-worker-<disp>-<uuid>`）+ 指针简报；答案 `mode: 'fresh'`；log `followUpResumeFallback`。**不是**「dsh-agent 不能 resume」——能（§10-3），只是有前提 | 自动 |
| **L33** | **resume 请求但 tip 没有会话 id**（R3 之前开的轮、开放失败的轮、后端没有 id、`onSession` 的写失败） | `record.worker.sessionId === undefined` | 在取消之前判：实际 mode = fresh，照常续活；log `dispatch.followUpResumeSkipped { reason: 'no session id' }`；答案 `mode: 'fresh'` | 自动 |
| **L34** | **resume：claude 的判决超时**（`--resume` 后 10 s 内既无 init 也无 `RESUME_NOT_FOUND`——CLI 卡在启动） | open 等首个判决，`race(…, sleep(workerRetireWaitMs))` | 视为恢复失败：取消该子进程、以 `freshBrief` 再 spawn → `mode: 'fresh'`；log `followUpResumeFallback { reason: 'no verdict' }`。新会话的 init 再超时 → `onSession` 带 `undefined` id，开轮照常（下一轮对它 resume → L33） | 自动 |
| **L35** | **resume 回落的第二个子进程也起不来** | claude `openWorker` 的第二次 spawn 抛 | 与 L15 同：failOpen，记录 failed、无会话 id；答案没有（抛给调用方） | 再续（fresh） |
| **L36** | **resume 的 dsh-agent：`agent.followup` 投递修订失败**（会话恢复成功但 agent 拒绝消息） | `followup` 抛（同步） | 与 L15 同款 failOpen；此时记录已写入前任的会话 id（`onSession` 先到）——下一轮对它 resume 会**再恢复同一个转录**（前任 + 失败轮共用）：接受，转录里没有失败轮的内容。**实现注**（审查修复 J-36）：第一条 `followup` 在 run 链之外、open 返回之前同步投递，抛 → dispose 该 agent 并让 `openWorker` 拒绝（`BackendOpenError(config)`）——不是结算成 unknown + 009 回执；路由回退的那条仍在链里 | 再续 |

## 6. 权衡

第一版分歧一至十二落点不变（`DECISIONS.md` J），下面只列第二版改动的与新增的：

| # | 决定 | 收益 | 下游代价 |
|---|---|---|---|
| 分歧一（**改**）**简报怎么交给 worker** | 仍**拼进 `task`**（按 mode 两个纯函数）；`ports.ts` 只加可选成员，三个后端的提示构建器不动 | 零契约变更（除 `WorkerInput` 加法）；resume 的修订就是一条消息，不经任何新通道 | claude 的回落需要第二个子进程与另一份正文（`freshBrief`） |
| 分歧四（**改**）D4 取消的原因措辞 | 保留共享模板；读者按前缀特殊读——`previousRoundLine` 删了，「上一轮」面板仍按 `isFollowUpCancel` 读 | `receipt-paths` 钉死的字面量不动 | tip 记录读作「cancelled by the human: superseded by round N」，发起者现在是 B（人类经引用卡片把修订交给它），措辞仍略偏 |
| 分歧五（**改**）并发规则 | 链锁 + 锁内重算 tip + 点名 ≠ tip 一律拒，**不变**；resume 多一条「退役超时拒绝」 | 一份转录永不被两个活会话接着写（dsh-agent 侧还有写所有权兜底） | tip 已取消而无后继，bot 要重试一次（答案 / 错误说清楚） |
| 分歧十一（**改**）「修订」按钮的轮号上限 | 随「修订」框一起消失；`FollowUpLimit` 的英文 detail 在工具 / CLI 答案里到达 B | 客户端少一个预判面 | `error.FollowUpLimit` 的客户端键只剩兜底用途 |
| 分歧十二（不变）「上一轮」控件 | 就地面板 + 跳转链接 | KEEP（用户确认） | — |
| **分歧十三 `mode` 怎么回到 bot** | Facade `followUp` 返回 `{ dispatch, mode }`（`FollowUpOpened`），工具 / CLI 答案各加一个 `mode`；**不写进记录** | D7 仍只一个新字段；实际 mode 是「这一次调用」的事实，不是记录的 | `openRound` 的返回类型从 `Dispatch` 变为 `FollowUpOpened`（`start` 取 `.dispatch`）；契约登记 |
| **分歧十四 claude 的 resume 判定时机** | `openWorker` 在 resume 请求下**等首个判决**（init / `RESUME_NOT_FOUND`，≤ 10 s），回落 = 取消第一个子进程、再 spawn | 答案的 `mode` 对三种后端都在 `followUp` 返回前可知——bot 不必猜；`worker.sessionId` 也在 open 时写入 | claude 的 resume 开轮最多多等 10 s（L28 提示已覆盖）；第二个子进程要另一份正文（`freshBrief`） |
| **分歧十五 resume 的退役超时** | **拒绝**而不是照开 | 转录安全；与 dsh-agent 的写所有权一致 | tip 已取消、要重试（L31） |
| **分歧十六 人类入口** | **引用卡片 @B**，不开命令面、不开 UI | 零契约（`CommandDto` −1）、零 locale、人类的话原样进 B 的回合（比文本框更自然）；B 决定 mode | 人类失去「一键续活」；B 可能不续（那是它的判断，DW9 同口径）；旧客户端发 `dispatch.followUp` → invalidRequest |

其余三份一致、本文照取：每轮独立 F12 / worker_done / 009 回执 / 终态卡冻结；池 3 / 8 不变；`itemId` 继承 tip 并过 Orca 守卫（在 ②）；链事实全推导（D7）；Config 新节 `workers.*`；两入口（工具 / CLI 动词）一模块方法；人类经引用、不开 bot 回合以外的面；D4 静默。

## 7. 垂直切片

### 7.1 第一版（已实现，2026-12-22；R 改动的行标出）

| 片 | 内容 | 第二版的影响 |
|---|---|---|
| S1 | 协议 / 领域 / 存储 / 配置：`followUpOf` 三层 + `PreviousRound`；`LIMITS` 三键；`FollowUpDispatchCommandSchema`；`FollowUpLimit`；`CLI_VERBS` +2；`WorkerSession.ended?`；`Config.workers.*`；`dispatch-lineage.ts`；`TOOL_NAMES` 两名 | `FollowUpDispatchCommandSchema` **删**；`dispatch-lineage.ts` 改签名 + `FollowUpMode`；`WorkerInput` 加法（ports） |
| S2 | host：`openRound` 抽出 + `internals`；`follow-up.ts`；Facade `followUp` / `previousRound`；`notifyReceipt` 带轮次；`service.ts` 的 case；三后端填 `ended` | `service.ts` case **删**；`follow-up.ts` 加 mode / resume 前提 / 退役拒绝；`openRound` 写 `worker.sessionId`；三后端加捕获 + 恢复 / 回落 |
| S3 | 入口面：bot 工具、worker 工具、CLI 两动词、bin、`cliSection` / `workerCliSection` | bot 工具与 CLI 动词加 `mode`；提示文本改 |
| S4 | API + 客户端：`workerLineage.ts`；徽章 / 面板 / 缩进 / 「修订」框；locale | 「修订」框与 5 个 locale 键 **删**；徽章 / 面板 / 缩进 KEEP |
| S5 | 文档 + 两张图 | 本文第二版；两张图**再次重绘**（S3） |

### 7.2 第二版重做切片（R1–R3，2026-12-23）

| 片 | 内容 | 验证 |
|---|---|---|
| **S1 入口与简报**（R1 + R2 的纯函数 / 契约部分） | `shared/protocol/commands.ts`：`FollowUpDispatchCommandSchema` 与联合成员删；`host/api/service.ts:156-163` case 删；`shared/protocol/cli.ts:106-109` `+= mode: z.enum(FOLLOW_UP_MODES)`；`dispatch-lineage.ts`：`FollowUpMode` / `FOLLOW_UP_MODES`、`followUpBrief` 去 `prevLine` 加 `prevDispatchId`、`revisionBrief`、删 `previousRoundLine`（`shared/domain/index.ts:19` 导出表同步）；`shared/domain/types.ts` `+= FollowUpOpened`；`host/facade.ts:362` 签名 + 返回；`host/cli/index.ts:212-218` 传 `mode`、答 `mode`；`host/tools/botTools.ts:424-437` 参数 / 输出 / 描述；`bin/bot-rooms.mjs:17`、`:44`、`:137-144` `--mode`；`cli-prompt.ts:15` 的一行说明；`host/dispatch/follow-up.ts`：`mode` 校验、按 mode 选简报、resume 前提（L33）、`openRound` 传 `resumeSessionId` / `freshBrief`、返回 `{ dispatch, mode }` | `tests/protocol/commands-dto.test.ts`（联合不含 `dispatch.followUp`；旧命令 → invalidRequest）；`tests/api`（无该 case，switch 仍穷尽）；`tests/protocol/cli-verbs.test.ts` + `tests/cli-acp/cli-routes.test.ts:455-479`（`mode` 缺 / 非法被拒；bin 映射 `--mode`）；`tests/domain/dispatch-lineage.test.ts:97-121`（`previousRoundLine` 用例删；`followUpBrief` 不含上一轮摘要、含 tip id / 工具名 / 动词名 / 修订；`revisionBrief` 只有标题 + 修订）；`tests/domain/contract.test.ts:16` 导出表；`tests/tools/bot-tools.test.ts`（`dispatch_follow_up` 带 mode、输出含 `mode`、缺 mode → InvalidArguments、NotOwner 全句不动）；`tests/cli-acp/cli-follow-up.test.ts`（body 带 mode；缺 mode → invalidRequest；worker token 仍 unauthorized）；`tests/backends/cli-prompt.test.ts`（`cliSection` 含 `--mode` 与两种 mode 的取舍）；`tests/dispatch/worker-follow-up.test.ts`（每个 `followUp` 调用加 mode；fresh 简报断言；facade 返回 `mode`）。客户端：`client/cards/Cards.tsx:199-271` 删「修订」框（只精确编辑，另一会话在工作）；`client/cards/workerLineage.ts` 删 `canRevise`；`client/locale.ts` −5 键；`client/styles.css` 的修订框样式删 | `tests/client-infra/worker-card-revise.test.ts` **整文件删**（它测的就是人类入口；面板断言挪进 `worker-lineage.test.ts`）；`tests/client-infra/locale.test.ts:135` 列表更新；`pnpm typecheck` + `pnpm build` |
| **S2 会话捕获 + 恢复**（R3 + R2 的后端部分） | `host/ports.ts`：`WorkerInput` `+= resumeSessionId? / freshBrief? / onSession?`；`host/dispatch/follow-up.ts`：`RoundInput` 透传两个新字段、退役超时对 resume 拒绝（`waitBounded` 返回是否超时）；`host/dispatch/index.ts` `openRound`：递字段、`onSession` → `table.update` 写 `worker.sessionId`（写失败只记日志）、返回 `FollowUpOpened`、`start` 取 `.dispatch`；claude-stream-json `runWorkerChild`：init 分支 → `onSession`、`resumeSessionId` → `buildStreamJsonArgs`、回落（取消 + 再 spawn `freshBrief`，判决 ≤ `workerRetireWaitMs`）；cli-acp `start()` 收 worker 的 `resumeSessionId`、`openWorker` 比较 id 得 mode 并 `onSession`；dsh-agent `openWorker`：`resumeSessionId` → `registry.resume`（抛 → `create`）、`setup` 里 `onSession`、修订经 `agent.followup` | `tests/dispatch/worker-follow-up.test.ts:255` **翻转**为 `worker.sessionId` 已写入；`tests/storage/domain-spec.test.ts:119-121`、`:171` 加「有 id 的行」；`tests/dispatch/helpers.ts:56-71` FakeWorkers 调 `onSession`、接受 `resumeSessionId`、可被驱动回落；`tests/dispatch/worker-follow-up-rounds.test.ts`：(y) resume + 握住 `ended` → invalidRequest、`followUpFailed{stage:'retire'}`、无新记录、tip 已取消、锁与预约释放；(z) resume 回落 → 答案 `mode: 'fresh'`、简报是 fresh 的；(aa) tip 无会话 id → resume 请求实际 fresh + `followUpResumeSkipped`；(ab) `openWorker` 抛后 `worker.sessionId` 的写不复活记录；后端：`tests/dispatch/worker-stream-json.test.ts`（worker 路径的 init 帧 → `onSession`；`RESUME_NOT_FOUND` → 第二个子进程带 `freshBrief`；判决超时 → 回落）、`tests/cli-acp/cli-acp.test.ts` / `tests/dispatch/worker-backend.test.ts`（worker `session/new` 上报；load 成功 → resume、load 失败 → new → fresh）、`tests/app` 组合根的 dsh-agent worker 替身（registry 注入：resume 成功 / 抛 → create）。变异：去掉退役拒绝 → (y) 红；`onSession` 不写 → `:255` 红。**实现注**：claude 的三例落在 `tests/dispatch/worker-stream-json.test.ts`（真实组合根 + 真子进程，假 CLI 新增 `w-silent` / `--record-dir`），dsh-agent 与 cli-acp 的 worker 例都在 `tests/dispatch/worker-backend.test.ts`（假注册表的 `resume`、假 ACP 服务器的 `--record`），不在 `tests/cli-acp/cli-acp.test.ts`；三处变异（去掉退役拒绝 / 不写 id / 不回落）做过并复原 |
| **S3 文档 + 图** | 本文（第二版）；`DECISIONS.md` J：J-1 / J-3 / J-6 标「R 取代」+ 新条目记 mode / 捕获 / 回落 / 退役拒绝 / 人类入口删除的落点；`CONTRACT-CHANGE-REQUESTS.md`「Applied by design 010」：`CommandDto` 行改「removed by R1」、`WorkerInput` / Facade / CLI / 工具的 `mode` 行加；`VERIFICATION.md`「设计 010」重写（人类步骤改为「引用卡片 @B」；resume / fresh 各一条；回落与拒绝各一条）；`README.md` CLI 用法一句（`--mode`）；**两张图再次重绘**：记录图（两入口 + `worker.sessionId` 写入 + resume / fresh 两种简报）、时序图（引用 → B 决定 → 取消 → 退役等待（resume 超时拒绝）→ 恢复或回落 → 卡片示意），画完把本文开头的「须再次重绘」改为「已按第二版重绘」——**已完成（2026-12-23）**：两张图按第二版重绘并目检（记录图：三轮各带 `worker.sessionId`、两种简报并排、两入口 + 引用；时序图：引用 → B 选 mode → 取消 → 退役等待 → 恢复 / 回落 / 指针简报 → 卡片示意无修订框） | 文档；图由 ph-tech-graph 的绘制规范生成、`rsvg-convert` 渲染目检 |

顺序：S1 → S2 → S3，**三片已完成（2026-12-23）**：S1 后 952 pass，S2 后 963 pass / typecheck 0 错 / build 通过，S3 只动文档与两张图。真机验收待用户（`VERIFICATION.md`「设计 010」）。

## 8. 砍掉 / 已知限制

- ❌ → ✅ **会话恢复**（`--resume` / `session/load` / `registry.resume`）：第一版按 D1 砍掉；**R2 恢复为 bot 的可选模式**（`mode: 'resume'`），不是默认，也不再是 Orca 的 resting worker（会话仍按轮 dispose，下一轮按 id 重开）。画「会话恢复分层」的两张旧 SVG 只作历史（`ocra.svg`）；`worker.sessionId` 从 R3 起**写入**。
- ❌ **人类「修订」框 / 命令 `dispatch.followUp` / 其 API case / locale 键**（R1）：人类经引用卡片 @B，B 决定；第一版 S4 的这一半删除。
- ❌ **简报里注入上一轮一行摘要**（R2）：`previousRoundLine` 删除；`fresh` 简报只有指针 + 修订，细节靠 prev-round。
- ❌ **Orca 的「正在跑时投邮件、下一空闲边沿读」**（steer）：与 D4「先取消再续」相反，`WorkerSession` 没有投递通道；resume 的「修订是下一条消息」是**重开**会话后的第一条，不是向活会话投递。
- ❌ **每轮新 worktree / 新分支 / 合回主分支 / 链结束后的 worktree 清理**：D2；merge-back 今天就不存在。
- ❌ **分叉与续非 tip**：N3。
- ❌ **链上存轮次计数 / 实际 mode / 卡 DTO 或 `CardRecordSchema` 加字段 / RoomCommand 加字段**：全部推导或不存（D7、N7、分歧十三）。
- ❌ **`dispatch` 动词加 `--follow-up-of` 旗标**：一个动词一条 Facade 调用。
- ✅ **prev-round 的 CLI 动词**：v1 加入（分歧七），第二版里更重要。
- ❌ **持久化 worker_done 的 subject**：D7；prev-round 返回 body。
- ❌ **D4 取消的 009 回执 / 给 bot 的任何通知 / 人类续活后通知 B**：静默；B 发起时它自己知道，人类发起时 B 自己就是发起者（引用唤醒）。
- ❌ **`GitWorktree.attach`**：分歧二。
- ❌ **把结算助手搬到 `settle.ts`**：分歧九；独立重构任务。
- ❌ **轮次卡的真正 DOM 嵌套**：分歧六。
- ❌ **人类发起 D4 取消前的确认对话框**：随 R1 消失（没有人类发起的 D4 了）；B 的工具描述说明「正在跑的那轮会被取消」。
- ❌ **按 bot / 全局的链数上限、链级总预算**：只按 D5。
- ❌ **bot 在收到 009 失败回执后自动续活**：是 B 的判断（DW9 同口径）。
- ❌ **从 009 回执行 / 审批卡上「修订」**：没有人类入口了。
- ❌ **resume 时把前任的转录复制 / 分叉成新 id**：resume 轮与它的前任**共用一个会话 id**（claude `--resume` 延续同一 id、ACP `session/load` 同 id、dsh-agent `registry.resume` 同 id）——记录上两轮的 `worker.sessionId` 相等，这是事实不是 bug。
- ⚠️ **已知限制**：(1) dsh-agent 的 worker 转录从此有人读，也会在宿主会话存储里**累积**（每条 `resume` 链一份长转录，每条 `fresh` 链最多 5 份短转录；dispose 不删；清理是宿主的生命周期事，不在本文）；(2) 开放失败的那轮没有会话 id，下一次对它 resume 只能回落 fresh（L15 / L33）——前任的转录还在盘上，但链不再指向它；(3) claude / ccb-dev 的 resume 开轮最坏多等 ≈ 10–12 s（判决 ≤ 10 s + 失败子进程的收尾），回落要再 spawn 一个子进程（分歧十四、J-27）；(4) D4 的记录原因仍写成「cancelled by the human: superseded by round N」（分歧四）；(5) `fresh` 模式下前任的执行体可能还没退（L13，10 s 后照开——今天已接受的风险）；(6) resume 的退役超时拒绝发生在取消之后（tip 已取消、无后继，重试同一 tip）；(7) `existsSync` 查不出空目录 / 被切走的分支（L9）；(8) 等在途 open 超时后照取消时，第 1 轮的游离会话要等它的 open 返回才被复查取消（L13 c）；(9) **宿主崩溃（非 ⌘Q）后对 unknown 轮 `resume` 不等前任的子进程**——`retiring` 是进程内存、`worker.pid` 从未写入（spawn 句柄不带 pid），claude / ccb-dev / ACP 的孤儿子进程可能还在同一 worktree 里跑；要堵它得把子进程 pid 写进 `worker.pid` 并在 `resume` 前 `kill(pid, 0)`（ADR-3 字段已在，待用户批准，L17）。

## 9. 用户的决定

### 9.1 第一版（2026-12-22；被 R 取代的部分标出）

| # | 决定 | 落在哪里 |
|---|---|---|
| D1 | **每轮独立**：续活是一条新 DispatchRecord + 新字段 `followUpOf`；~~worker 是全新的 agent 会话，没有任何会话恢复；`worker.sessionId` 继续不用~~（**「每轮独立记录」KEEP；「不恢复会话」「不写 sessionId」已被 R2 / R3 取代**） | N1、§4.1 ④⑥、§8 |
| D2 | **整条链共享** worktree 与分支 | N2、§4.1 ④、分歧二 |
| D3 | **按需查取**：~~第 n 轮的简报 = 修订文本 + 一行摘要~~（**摘要已被 R2 取代：fresh 简报只有指针 + 修订**）；细节经 worker 工具 / CLI 动词按需取——**KEEP** | §4.1 ⑤、§4.2、分歧一 / 七 |
| D4 | **正在跑时续 = 先取消再续**，静默 | N3 / N4、§4.1 ③、L10 / L11 / L6、分歧五 |
| D5 | **链上限** 5，Config 可覆盖 | N5、§3、L4、分歧三 |
| D6 | **谁能续**：派工的 bot（工具 / CLI 动词）**KEEP**；~~人类从 worker 卡「修订」~~（**已被 R1 取代：人类引用卡片 @B**） | N6、§4.1 ①、§4.3、L2 |
| D7 | **存储**：`followUpOf` 是唯一**新**字段（R3 写 `worker.sessionId` 是既有字段，不违反 D7） | §3 第一行、N7 |

KEEP（用户要求不变）：每轮独立 F12 预算、每轮一次 worker_done、009 回执按轮、终态卡冻结、池 3 / 8、`dispatch.start` 的 Orca 守卫、`purgeOrphans` / `cancelRoom` / `cancelBot` 对整条链的行为；第一版实现里的 follow-up = 新记录 + `followUpOf`、同 worktree / 分支、正在跑的 tip 静默取消、所有守卫在取消之前、链锁、有界等待、池名额 + 认领顺序、`claimed`、上限 5 可配置、回执带轮次、prev-round（工具 + 动词）只限调用者的前任、CLI 的 `--timeout-ms` 提示。

ROOM UI（第一版，**显示部分 KEEP**，R1）：第 1 轮之后的轮次挂在血缘下并标「第 N 轮 · 修订」；第 n 轮卡上有「上一轮」就地面板（任务 / 结局 / 报告 body / 分支 + 「跳到上一轮卡」）。~~卡上的「修订」框~~ 删除。

### 9.2 第二版修订（2026-12-23，用户决定，不重开）

| # | 修订 | 落在哪里 |
|---|---|---|
| **R1** | **无人类入口**。人类想修订 = **引用 tip 的 worker 卡 + @ 派工的 bot B**（引用 bot 卡片 = 隐式 @，既有）；B 在自己的回合里决定。删卡上「修订」框、命令 `dispatch.followUp` 与其 API case、locale 键、用例；**留**显示部分：徽章「第 N 轮 · 修订」、挂在前任下的缩进、「上一轮」面板 + 跳转链接 | §0 🚪、§3 `CommandDto` 行、§4.1 ①、§4.3、L24、分歧十六、§8、S1 |
| **R2** | **bot 选怎么继续**（「允许恢复会话不等于每次都会恢复会话，这是 bots 根据自己的任务来自行决定：直接恢复会话继续 / 新会话按指引读取 / 其他形式」）。工具与 CLI 动词的 `mode` **必填**：`resume` = 新一轮**恢复上一轮 worker 的 agent 会话**（claude / ccb-dev `--resume <session_id>`、ACP `session/load`、dsh-agent `registry.resume`），修订是它的下一条消息；恢复不了 → 回落新会话 + 指针简报，答案说明。`fresh` = 新会话，简报**只有**指针 + 修订（不再注入上一轮摘要）。答案带**实际用的** `mode` | §0 📮 / 🚪、§2.1、§3 Facade / CLI / 工具 / ports / `dispatch-lineage` 行、§4.1 ②④⑤、L29–L36、分歧一 / 十三 / 十四、§8、S1 / S2 |
| **R3** | **会话 id 必须在 worker 路径捕获**：把 worker 的 agent 会话 id 写进既有（从未写过的）`DispatchRecord.worker.sessionId`（字段在 schema 里，不新增；ADR-3）。按后端：claude-stream-json worker 读 `system/init` 帧的 `session_id`（今天在 worker 路径丢弃；回合路径经 `onSession` 存）；cli-acp worker 在 `session/new` / load / resume 后的 `target.sessionId`（今天从不持久化）；dsh-agent worker 的 `bot-rooms-worker-<disp>-<uuid>`——dsh 能否按 id 恢复是地图要回答的点（§10-3：**能**，前提是宿主挂了会话持久化；不能时回落 fresh，文档写明） | §1 证据、N1、§3 ports / 三后端行、§4.1 ④、§4.4、L15 / L29–L36、S2 |

## 10. 开放问题（已答）

1. **（2026-12-22）上一轮报告的 subject 没有持久化**。按 D7：prev-round 只返回 body。若日后真机发现 subject 对续活重要，需用户批准再加 `reportSubject?`（ADR-3）。
2. **（2026-12-22）人类在正在跑的 tip 卡上点「修订」会先取消这个 worker（D4）**。第一版答「只给提示行、不弹确认」。**R1 后问题消失**：没有人类发起的续活；取消与否是 B 调工具时的判断，工具描述写明。
3. **（2026-12-23）dsh-agent 能否按 id 恢复 worker 会话？** **能**，证据：(a) `AgentRegistry.resume({ resumeSessionId, setup })` 是一等路径，`setup` 让插件重新挂 worker 的 preset / 前言 / 工具（`node_modules/@deepseek-ai/dsh-agent/src/index.ts:139-156`、`:238`、`:473-478`）；(b) `create` 走 `createStoredSession` → `ctx.sessionData.create`，持久化挂载时先取写所有权、id 先存后发布（`…/agent-loop/src/index.ts:658-700`、`:716-728`），worker 的 `meta.cwd`（worktree，`dsh-agent/index.ts:412`）折进存储头，resume 不带 cwd、用会话自己的（插件注释 `:210-211`）；(c) `dispose` 只取消 / 关闭写路径 / 摘下注册，**不删转录**（`:487-539`），插件已在回合路径对 dispose / 重启后的会话 resume；(d) 恢复先以 `mode:'write'` 打开会话，活句柄握着所有权时第二次 resume **失败**而不是分叉转录（`:823-830`）——与 L31 的退役拒绝同一纪律；(e) 前提：宿主挂了 `sessionPersistence`（没有则 resume 抛「cannot resume: session persistence is not configured」`:792-796` → 回落 fresh，L32）；会话 id 已在 `setup` 作用域里（`agent.session.id`，`:404`），R3 把它写进记录；修订经 `agent.followup(message)`（`runtime-types.ts:252`，`dsh-agent/index.ts:442` 已在用）成为恢复后 agent 的下一条消息。**结论**：dsh-agent 的 `mode = resume` = `registry.resume({ resumeSessionId: record.worker.sessionId, setup })` + 抛则回落 `create`；既非不可能也非不安全，前提是采纳 resume 的退役等待拒绝。
4. **（2026-12-23）实际 mode 要不要存？** 不存（分歧十三）：D7 只许一个新字段；实际 mode 随答案走，记录上能看出 resume 的唯一痕迹是两轮 `worker.sessionId` 相等。
