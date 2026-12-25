# 设计 009 · 失败反馈给直接派发者：@交接链 B 的回合失败 → A，派工链 B 的 worker 失败 → B；人类拿到可操作的失败卡

> 状态：**已实现（S1–S6，2026-12-21），待用户真机验收**（GitHub issue #26）。实现里另定的细节与被实现更正的语句见 `DECISIONS.md` G（本文已同步修正：G-2 / G-10 排队中取消不经 turnFinished、G-12 rooms 行数、G-15 `dispatchOf` 不晚绑定、G-17 (u) 的口径、G-19 locale +6 键；评审后：G-21 卡补丁不致命、G-22 `turnEndNoticeOf` 的 `retryRefused`、G-23 回执 detail 一行）。§9 的六个决定与一条开放问题均已由用户答复。第一版只覆盖 @交接链；第二版按用户决定 D1–D4（§9）并入派工链，并把回执粒度改为「每次失败一条」；第二版修订：回执 id 加结算时刻（N1）、A 侧上界改成白话并更正算术（K12）、`dispatch.start` 加 Orca 守卫（DW4）、链 2 决定改号 DW（避免与 `DECISIONS.md` W 节撞号）。两份代码地图 + 三份独立设计 → 本文综合。
> 复用：无人类消息启动回合的三个先例（交接 `host/rooms/index.ts:549`、拒绝回执 `:269-275`、工单唤醒 `:600-615`）、系统帖「kind 选按钮」（`DECISIONS.md` C-9，`:239`）、设计 008 的活动环快照（`host/turns/index.ts:1262`）、worker 卡的持久化步骤（`host/dispatch/index.ts:137-140`）、「事件写不进工单 → 系统帖请人手动 @」的先例（`:414-418`）、审批卡嵌套渲染（`client/cards/workerApprovals.ts:20-36`）、引用回合通知 = 隐式 @（`shared/domain/quote.ts:30-32`）、`refuseRetryBeforeClear` 的清空点判式（`host/turns/index.ts:377-381`）。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | 两层派发者今天都得不到失败反馈：@交接后 B 的回合失败 / 超时 / 取消，A 永不知道；派工后 B 的 worker 超时 / 无回报 / 被取消 / 重启后消失，B 永不知道（只有 worker 自己报失败才经工单泵唤醒）。本设计让**直接派发者**各收到一条**有界**的回执回合（什么失败、为什么、走到哪），可接手 / 改派 / 再派 / 向人说明；人类拿到的不再是一行字或一张只剩徽章的卡，而是带结果行（链 1 另带「重试」按钮）的失败卡 |
| 🔁 链 1 回执回合 | A 的一条系统触发回合：新触发 kind `handoff_failed`，确定性 id `turn:mail:<交接邮件 id>:failed:<attempts>:<结算时刻>`——**每次失败的结算至多一条**（同一次结算的重复 turn-finished / F17 重放同 id；不动 attempts 的结局——投递前被移出房间，以及重试后再次结算——靠结算时刻区分，§2.2 N1）；B 对一封邮件至多 4 条（首次投递从未发生的 attempts 0 一条 + 投递后的 1、2、3 各一条）。回合体 = 目标名 + 结局 + 原因 + B 的最后 ≤ 10 步活动（008 环快照，B 此后未被重试时才有，缺失则写明）+ 「接手或再 @ **一位**成员，不要再 @ 所有人」；保留房间规则与 roster，不带 handoff_reply 工具说明 |
| 🔁 链 2 回执回合 | B 的一条系统触发回合：新触发 kind `worker_failed`，确定性 id `turn:dispatch:<派工 id>`——一派工一回执（派工只结算一次、没有原地重试；人类让 B「再做一次」= 新派工 = 新回执）。回合体 = 任务 + 结局（失败 / 已取消 / 未知）+ 原因 + 分支 / worktree + item id（有则给）+ worker 卡上最后 ≤ 5 步 + 「除非能改变让它失败的条件，否则不要再派；同一个任务第二个 worker 也失败就自己做或报告人类；不要为这个 worker @ 其他成员」。它是 **B 自己的回合**（depth 0、`handoffEvaluated=false`）：可照常再派工、照常 @ 交接。**A 永不收到它**：唯一生产者是 host/dispatch，唯一收件人是 `dispatch.botId` |
| 🪪 人类卡 | 链 1：既有失败帖原文不动；非 post 触发的失败帖挂 `turn-failed` notice → 帖上直接出「重试」（顺手补上 handoff / wake 回合今天没有按钮的洞）；结果行由 notice 的结构化 `receipt` 带出、客户端按它渲染：`已通知 Alice` / `Alice 已不在房间，未通知` / `未能通知 Alice（…）；可直接 @Alice 告知` / `Alice 此前已拒绝这次交接` / `已通知 Alice；Bob 已被删除，不可重试`；取消帖挂 `turn-cancelled`（只有结果行、无按钮，与文案一致）。链 2：worker 卡里嵌一条系统帖 `notice { kind:'worker-failed', dispatchId, receipt }`：「派工「…」失败：<原因> · 已通知 Bob」，无按钮（重派是 B 的判断） |
| 💾 存储 | **不加表、不加字段、不改语义**：`TurnTriggerRecordSchema` 与 `PostRecordSchema.notice` 两个既有判别联合各加成员（`handoff_failed` / `worker_failed`；`turn-failed` / `turn-cancelled` / `worker-failed`；旧行可解析，ADR-3）——**用户已批准**（§9）；mails、dispatches、items、worker 卡（`CardRecordSchema`）零改动 |
| ⏱ 有界 | 链 1：回执回合 depth = 源回合 depth + 1（= B 的 depth）、`handoffEvaluated=false`：A 的回复照常评估 @，目标 depth 再 +1，被既有 `handoffDepthMax = 3` 截断——A0→B1✗→A1→B2✗→A2→B3✗→A3；每封交接邮件至多 4 条（每次失败的结算一条，§1）。全树最坏（白话）：A 在一条回复里 @ 了 N 位成员 → 每人至多 3 条（人类每重试失败一次一条）→ A 在每条回执里再 @ N 位 → 下一层 3N × N × 3 条，三层为止；只 @ 一位（N = 1）最坏 3 + 9 + 27 = 39 条，@ 三位 9 + 81 + 729 = 819 条，A 自己的回执回合被重试还会再乘；**不设硬上限**（D3）。链 2：一派工一回执；B 同时至多 3 个 worker（`workersPerBotMax`）→ 同时至多 3 条回执，在 B 的 FIFO 里串行；回执回合 depth 0；B→worker→B 循环没有深度计数器，同样**不设硬上限**（D3 同口径，正文劝阻） |
| ⚠️ 代价 | TurnTrigger 三层 + turns 五处分支（input 两条 / turnDepth / triggerSeqOf 两条 / `deliver` 投递守卫）+ 必填 `dispatchOf`（读存储，`DECISIONS.md` G-15）；SystemNotice 四层加三个变体 + 客户端两个纯模块（locale +6 键，`DECISIONS.md` G-19）；失败帖多一行、多一个按钮；worker 卡多一条嵌入的回执行。派工链：`settleWithoutReport` 多一个 `receipt?` 参数、`cancel` / `cancelRunning` 拆开、`recover` 多发回执、worker_done:failed 的工单事件改 `mail:false`（失败与成功两种信封）、`dispatch.start` 加 Orca 守卫（必填 `itemOf`，把今天只在工具路径有的「只能挂到自己的工单」查到模块面）；rooms 多一条内部命令 `worker-failed`。两链共同：派发者正忙时回执排队（至多等一个回合）；预约失败不自动重试、无启动补投（崩溃窗口与今天的失败帖相同）；回执回合自己失败不再回执，人类是唯一后盾；投递时清空守卫对全部非 post 触发回合成位 |

## 1. 背景与量化约束

**需求（用户，issue #26 + 第二版补充）**：「分派任务若出现失败或超时，未有效反馈【已交接给 大肥鱼一号 / 大肥鱼一号 的回合已超时取消（30 分钟内未回复），可点「重试」】」——两条派发链有同一个洞：① @交接后 B 的回合失败 / 超时 / 取消，A 得不到反馈；② 派工后 B 的 worker 超时 / 无回报 / 被取消，B 得不到反馈。要做：直接派发者得到有界反馈（可再分派 / 重新规划 / 再派 / 升级给人），A→B→A 循环被 `handoffDepthMax` 封住、放大只劝阻不加硬上限（D3）；人类拿到可操作的东西而非一行字；先通知直接派发者（有界），人类卡是后盾。早期预警不做（008 的活动行 / worker 卡的步骤已给人看）。

**现状证据**

| 事实 | 证据 |
|---|---|
| B（`trigger.kind='handoff'`）的回合失败 / 超时 / 取消：`turnFinished` 只 settle + 写一条系统帖，不读写 mails | `host/rooms/index.ts:509-529`；mails 表全 host 只在 `host/handoff/index.ts:55` 一处引用 |
| `handoff` 邮件 commit 时即 `sent`；`handoff_result` 只承载拒绝，回合体写死 declined | `host/handoff/index.ts:90-94`、`:119-122`；`shared/domain/turnBody.ts:45-47` |
| `handoff_result` 回合 `handoffEvaluated` 恒 true、深度不增长：照抄它，A 收到回执后再 @ 任何人都不会再评估交接 | `host/turns/index.ts:1187`、`:1292`、`:349`；`host/rooms/index.ts:537` |
| 深度：`handoff` 触发 = 源回合 depth + 1；`handoffTargets` 在 `depth >= 3` 返回空、只看本回合的 `handedTo`；新回合 `handedTo: []`——A 在回执里能再 @ 全部失败目标 | `host/turns/index.ts:345-350`、`:1187`；`shared/domain/handoff.ts:16-21`；`shared/protocol/limits.ts:23` |
| 确定性 id 是幂等与重放的根基：handoff 与 handoff_result 共用 `turn:mail:<mailId>`，结果邮件占 `<handoffId>:result`；wake 占 `turn:wake:<eventId>:<botId>`，派工 id 是 `disp_` 前缀 | `shared/domain/ids.ts:9-23`；`host/handoff/index.ts:50-52`；`host/dispatch/index.ts:287` |
| 回合的 `attempts` 只在投递（`markDelivered`）与 `settle` 带 `countAttempt` 时 +1，`retry` 以 `turnAttemptsMax = 3` 封顶；两种带回执的结局**不动**它：仍在 `reserved` 时被 `cancel`（`'cancelled by user'`）、投递前被移出房间（`'bot left the room'`，countAttempt=false）——attempts 单独分不开两次结算。`settle` 对已终态的记录在入口就返回，胜出的那次写 `updatedAt = now()`（`TurnRecord` 没有 `settledAt`，`host/storage/records.ts:227`）。**实现更正（`DECISIONS.md` G-10）**：`cancel` 对 `reserved` 回合直接 settle、**不入队 `turn-finished`**，rooms 听不到——「排队中被取消」今天既无回执也无失败帖；`settledAt` 的区分作用由「重试 → 仍在排队 → 被移出房间」承担 | `host/turns/index.ts:841`、`:1030`、`:1042-1044`、`:1018`、`:878`、`:1385-1388`、`:1285`；`shared/protocol/limits.ts:49` |
| 重试复用同 operationId，清掉 `error`、重置 `handoffEvaluated=false`；bot 已删则拒（BotNotFound） | `host/turns/index.ts:1277-1300`（`:1281`、`:1290-1293`） |
| 系统触发回合的三个先例都走 `reserveFresh` + `pushFifo`；预约守卫 NotMember / GlobalTurnQueueFull；`reserveFresh` 对已存在的回合返回 []；`reserve` 的存储写重试耗尽后 rethrow **任意**错误；`reserve` 不查 pause | `host/rooms/index.ts:587-592`、`:600-615`、`:269-275`；`host/turns/index.ts:1159-1164`、`:1175-1177`、`:1193-1197`、`:1205-1222` |
| 回合体按 trigger.kind 分支构建；handoff 分支对缺帖抛 InternalError；补课快照只对 handoff_result 置空；非 handoff 触发 depth 恒 0 | `host/turns/index.ts:302-343`（`:315-316`）、`:1184`、`:345-350` |
| 取消原因是自由字符串。host 字面量：`'cancelled by user'`（`cancel`）、`'history cleared'` / `'room removed'` / `'bot removed'`（`cancelWhere` ← `cancelRoom` / `cancelBot`）、`'plugin disposed'`、`'timeout'` / `'ceiling'`（结算 failed）；后端自己的：cli-acp `'cancelled by the agent'`（ACP agent 自行取消）、stream-json `` `agent aborted the turn (${terminal_reason})` ``（CLI 自行中止，尾巴不定）、`disposeRoom` 的 `'session closed'`；dsh-agent 回合路径只透传 host 的 reason（`:432` 在 worker 的 cancel 里）。`turnFinished` 把 `state` 缺失的 `cancelled by user` / `plugin disposed` 归为取消 | `host/turns/index.ts:1308`、`:1313`、`:1317-1323`、`:1120-1121`、`:1468`、`:433`；`host/backends/cli-acp/index.ts:674`、`:808`；`host/backends/claude-stream-json/index.ts:572`、`:1247`、`:1698`；`host/backends/dsh-agent/index.ts:347`、`:360`、`:432`；`host/rooms/index.ts:510` |
| 清空不进执行器：`clearHistory` 由 API 直调，C2 `cancelRoom` 在 `:804`、C5 清空点在 `:814-816` 才写；执行器里并发的 `turn-finished` 若在 C2 之后、C5 之前结算并预约，预约躲过 C2 而清空点尚不存在（代码自述这类窗口：「Still reserved (reserved after C2) … delivered as usual」）。清空点门今天只在两处：`refuseRetryBeforeClear`（触发帖 seq 为 undefined → 不拒）与 `triggerSeqOf`（无分支的 kind 落 default → 永不拒，wake 回合因此永不拦）；`deliver` 开会话前不看清空点 | `host/api/service.ts:100-101`；`host/rooms/index.ts:801-820`；`host/turns/index.ts:819-824`、`:357-383`（`:380`）、`:869-883` |
| F17 耗尽重放与 F18「无法确认」直接 system-post，不经 turnFinished；F18「no reply found」经 turn-finished；启动重放经 `pushFifo` → `pump` → `deliver` | `host/turns/index.ts:1430-1435`、`:1455-1458`、`:1453`、`:1081-1092` |
| 失败帖的「可点「重试」」对 handoff / wake 回合是空话：重试按钮挂在触发帖上，`boardEntryOf` 只给 post 触发带 postId，索引跳过无 postId 条目，失败帖无 notice 即无按钮 | `client/stream/Stream.tsx:198-206`、`:349-357`；`host/api/dto.ts:97`；`client/stream/activityModel.ts:84` |
| notice 是结构化按钮的既定机制：kind 选按钮、不解析文案；三层同形、optional 保证旧帖可解析；系统帖今天全是 host 的 zh-only prose | `DECISIONS.md:239`（C-9）；`shared/domain/types.ts:159-165`、`shared/protocol/dto.ts:129-134`、`host/storage/records.ts:173-177`、`host/rooms/index.ts:245-249` |
| 活动环只在 host 内存、重启即失、每 (bot, 房间) 10 条 LRU、每行 ≤ 120 码元；同 opId 重试的 `markDelivered` 删上一次尝试的环；派工路径（host/dispatch）没有环，dsh-agent 的活动监听只到回合表 | `host/turns/index.ts:1262`、`:848-850`；`DECISIONS.md:819-820`（E-5 / E-6）、`:824`（E-10）；`shared/protocol/limits.ts:53-57` |
| 派工只有 `report`（worker_done）一条路到达工单 / 唤醒：`noteItem` 以 `record.itemId !== undefined` 为门，写一条 `commented` 事件 `mail:true` → 泵 → `wake` 回合给 **item.ownerId**；F12 超时、无回报 unknown、人类取消、cancelRoom / cancelBot、purgeOrphans、dispose、recover 都只结算记录 + 补卡，从不调用 noteItem | `host/dispatch/index.ts:392-420`（`:407-413`）、`:358-366`、`:333-338`、`:441-447`、`:449-455`、`:457-476`、`:495-507`、`:478-485`；`host/items/index.ts:108-140`（`:122`）；`host/rooms/index.ts:600-615` |
| `item_id` 可选：无 item 的派工没有事件、没有邮件、没有唤醒——worker 进度卡是唯一痕迹；wake 的收件人是 item.ownerId 而非 dispatch.botId。「只能把 worker 挂到自己的工单」这条 Orca 规则今天只在工具路径查（`item.ownerId !== ctx.botId` → NotOwner）；随包 CLI 的 `dispatch` 动词把 `--item-id` 直通 `dispatch.start`，模块自己不查 owner、`openWorkOf` 只按 itemId——`ownerId !== dispatch.botId` 今天可达（S4 的守卫补上，DW4） | `host/tools/botTools.ts:402`、`:411-413`；`host/cli/index.ts:206-208`；`host/dispatch/index.ts:271-301`、`:433-438`；`host/items/index.ts:122`；`host/storage/records.ts:332` |
| noteItem 对已关闭的工单静默返回（I6）；事件 append 失败时 report 不回滚，改发一条房间系统帖请人类手动 @ 成员——「bot 通知失败 → 人类可见系统帖」的既有先例 | `host/app/index.ts:204-209`；`host/dispatch/index.ts:414-418` |
| 派工记录没有 `error` 字段而是 `reason`：worker_done:failed 存 worker 自由文本（≤ 8000），F12 / unknown / cancel 是 host 字面量，crash 是 stderr 尾；起不来的派工把同一个错误同步抛给 B 的工具 / CLI 调用（failOpen） | `host/storage/records.ts:328-345`（`:343`）；`host/dispatch/index.ts:401`、`:310-314`、`:320-327`、`:372`、`:380-386`；`host/tools/botTools.ts:43`、`:415-419`；`host/cli/index.ts:197-209` |
| 结算一次一胜者：`settleWithoutReport` 在 `table.update` 内复查 `running`，败者只记 `dispatch.settleSkipped`；第二个 worker_done 抛 AlreadyReported（I8）。F12 以 host/dispatch 的计时器为准（failed + terminated 卡），适配器的孪生计时器只杀子进程 | `host/dispatch/index.ts:229-255`（`:242-251`）、`:393`、`:400`；`tests/dispatch/dispatch.test.ts:196`；`DECISIONS.md:517`（SW-1） |
| worker 卡的步骤是持久化的（`post.card.steps`，append-only），重启后仍可读——与 008 的内存环不同；但步数 / 字节上限只在 stream-json 合流器里，dsh-agent 的 worker 卡没有字节预算；卡终态后 MUTABLE 只剩 steps | `host/storage/records.ts:136-142`；`shared/domain/cards.ts:13`、`:25-41`、`:66-68`；`host/dispatch/index.ts:137-140`；`host/backends/claude-stream-json/index.ts:162-192`；`DECISIONS.md:524`（SW-8） |
| 卡补丁与系统帖走房间执行器的系统队列（16 条 + 16 等待者），满了一起重拒；`appendSystem` 写死 `dispatchId: undefined`，带 dispatchId 的帖要由命令自己 append；启动恢复顺序 rooms → turns → handoff → dispatch（转 unknown `'host restarted'`）→ items | `host/rooms/index.ts:224-226`、`:245-249`；`host/dispatch/index.ts:150-155`、`:478-485`；`host/app/index.ts:330-342`；`shared/protocol/limits.ts:21` |
| 引用失败帖 = 隐式 @ 该回合的 bot；人类引用后 @ 另一成员即可改派（既有能力）；bot 帖（worker 卡）的引用行指向该 bot | `shared/domain/quote.ts:30-32`、`:42-47`、`:14-18`；`DECISIONS.md:788-791` |
| locale zh / en 键集相等由 parity 测试钉死；`stream.retry` / `toast.retrySent` 已有 | `tests/client-infra/locale.test.ts:15-25`；`client/locale.ts:30`、`:176`、`:448` |
| 现有失败帖断言都用 `includes`；「已取消（history cleared）」用全等（该路径本设计不发回执、不加行）；dispatch 测试已钉死：worker_done → 事件 → 唤醒（`:215`）、F14 unknown（`:255`）、F12（`:296`）、人类取消（`:307`） | `tests/app/final-review.test.ts:95-99`；`tests/turns/turn-idle.test.ts:117`；`tests/turns/clear-guard.test.ts:75`；`tests/dispatch/dispatch.test.ts` |

**量化约束**

| 项 | 值 | 来源 |
|---|---|---|
| 单链回执层数 | ≤ `handoffDepthMax` = 3（A 被叫 3 层，前两层能改派） | `shared/protocol/limits.ts:23` |
| 每封交接邮件回执数 | ≤ 4：每次失败的结算一条；B 至多投递 3 次（`retry` 在 `attempts >= 3` 拒），再加首次投递从未发生就结算的那一条（`'bot left the room'`，attempts 0）；人类不重试则 1 条 | `host/turns/index.ts:878`、`:1285`；本设计 K2 |
| A 的回执回合总数（全树） | 白话说：N = **A 在一条回复里一次 @ 了几位成员**。A @ N 位、全失败 → A 收 3N 条回执（每人至多 3 条，人类每重试失败一次一条）；A 在每条回执里再 @ N 位 → 下一层 3N × N × 3 = 9N² 条；再下一层 27N³ 条；深度 3 封顶。只 @ 一位（N = 1）最坏 3 + 9 + 27 = 39 条，@ 三位 9 + 81 + 729 = 819 条；A 自己的回执回合被人类重试（F12，attempts ≤ 3）还会在每层再乘一次。这些回执在 A 的 FIFO 里**串行**（每条一个完整 LLM 回合）、总计受 `globalPendingTurnsMax = 100` 并发约束；**不设硬上限**（D3） | `host/turns/index.ts:1187`；`shared/domain/handoff.ts:19-21` |
| 每个派工回执数 | 1（派工只结算一次；「重试」= B 再派一次 = 新 dispatchId） | `host/dispatch/index.ts:242-251`；本设计 DW6 |
| B 的 worker 回执并发 | 每 bot 同时 ≤ `workersPerBotMax = 3` 个 worker → 同时 ≤ 3 条回执；全局 worker ≤ `workersGlobalMax = 8`；B→worker→B 循环不设硬上限（D3） | `shared/protocol/limits.ts:24-25` |
| 回执体上界 | 链 1：原因 ≤ 300 码元（`handoffReceiptReasonMax`）+ 步骤 ≤ 10 行 × 120 码元 ≈ 1.5 KB；链 2：任务 ≤ 200（复用 `itemTitleMax`）+ 原因 ≤ 300 + 步骤 ≤ 5 × 200 = 1 KB + 分支 / worktree 路径；另加补课快照（既有上限） | 本设计；`shared/protocol/limits.ts:55` |
| 预约容量 | 两条链的回执都计入 `globalPendingTurnsMax = 100`；派发者的 (bot, 房间) 单槽忙则进 FIFO | `shared/protocol/limits.ts:22`；`host/turns/index.ts:1270-1275` |
| 最坏排队 | 派发者正在跑一个回合：回执等它结束（至天花板 6 h） | `shared/protocol/limits.ts:51` |

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **直接派发者** | 发起那次工作的成员：链 1 = 交接邮件的 `fromBotId`（A），链 2 = 派工记录的 `botId`（B）。每一层只对自己的直接下级负责：A 只收 B 的回合回执，不收 B 的 worker 回执 |
| **交接邮件** | A 的回复 @ 了 B 时 commit 的 `handoff` 邮件，id `<A 的回合 id>:<B>`（`shared/domain/handoff.ts:26-28`）；B 的回合 id = `turn:mail:<邮件 id>` |
| **失败回执（链 1）** | B 的回合以 failed / 某些 cancelled 结束时，为 A 预约的一条 `handoff_failed` 触发回合；事实（结局 + 原因 + 当时的 attempts + 结算时刻 `settledAt` = 胜出那次 `settle` 写进 B 记录 `updatedAt` 的值，结算后回读）冻结在 trigger 里；id `turn:mail:<邮件 id>:failed:<attempts>:<settledAt>` |
| **回执到期（链 1）** | `receiptOutcomeOf` 返回 `'failed' \| 'cancelled'`：只对 handoff 触发、未清空（触发帖不在 → 视同不在清空点之下，与 `refuseRetryBeforeClear` 同口径）、B 未曾拒绝的回合；cancelled 只对 `RECEIPT_CANCEL_REASONS` / `RECEIPT_CANCEL_PREFIXES` 的原因 |
| **封顶** | 回执回合 `depth >= handoffDepthMax`：A 在这条回执里 @ 任何人都不会唤醒任何人（既有规则），回执体明说 |
| **派工 / worker 回执（链 2）** | B 的 worker 以 failed / cancelled / unknown 结算时，为 B 预约的一条 `worker_failed` 触发回合；派工记录结算后不可变，事实在投递时回读；id `turn:dispatch:<派工 id>` |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | **每次失败的结算至多一条回执**：id 带 attempts + 结算时刻；同一次结算的重复 turn-finished（结算竞态）与 F17 重放 → 同 id → `reserveFresh` 返回 []、不再预约第二条；不动 attempts 的结局（投递前被移出房间 `:878`、重试后再次结算）靠结算时刻分开（B 排队中被人类取消不经 turn-finished，无回执——`DECISIONS.md` G-10）；每封交接邮件 ≤ 4 条（attempts 0..3） | `reserveFresh` 幂等（`host/rooms/index.ts:587-592`）+ `settle` 对已终态记录早退、胜出那次写 `updatedAt`（`host/turns/index.ts:1018`、`:1044`）；用例 (d)(d')(o'') + S1 id 用例 |
| N2 | 回执只为 `trigger.kind='handoff'` 的回合产生：回执回合自己、拒绝回执、wake、post 回合失败都只有普通失败帖 | `receiptOutcomeOf` 的 kind 守卫；用例 (i)(k)(l)(m) |
| N3 | 链 1 循环有界：回执回合 depth = 源回合 depth + 1，`handoffEvaluated=false`；链上回执层 ≤ 3 | `turnDepth` 新分支；用例 (h) |
| N4 | 链 1 回执体的事实是结算瞬间的快照（trigger 携带 outcome + error + attempts + settledAt + targetName），B 之后的重试不改写它；B 此后已被重试（attempts 变了）只作「此后」注记，且不读环（环属于重试那次） | trigger 字段；用例 (j)、S2 (p) |
| N5 | 人类卡先于一切兜底（两链）：无论预约成功与否——含 `reserve` 抛出的任意非 BotRoomsError——失败帖 / 回执行都落地并写明结果；预约失败只记日志 + 卡上一行，不重抛、不重试 | `queueHandoffReceipt` / `worker-failed` handler 捕获 `unknown`；用例 (f)(g)、S4 (i')(p) |
| N6 | 清空点之下不发也不投（两链）：结算时触发帖 seq ≤ 清空点 → 不预约；已预约的随 C2 取消；C2 之后才预约的回执在投递时（`deliver` 开 `openSession` 之前）同样按 seq ≤ 清空点结算 cancelled `'history cleared'`；回执回合的重试被 `refuseRetryBeforeClear` 拒。链 2 的 seq 锚点 = worker 卡 | `receiptOutcomeOf` 清空守卫 + `triggerSeqOf` 两条分支 + `deliver` 投递守卫；用例 (e) + S2 (q)(r) |
| N7 | 链 2 的回执只为 host/dispatch 胜出的那次结算产生，收件人恒 = `dispatch.botId`；A 在结构上不可能收到它（唯一生产者 host/dispatch，`receiptOutcomeOf` 对非 handoff 触发返回 undefined）。工单的主人今天经 CLI 路径可以 ≠ 派工者（§1 `item_id` 行），由 `dispatch.start` 的 Orca 守卫封住（DW4），不让 `mail:false` 落在别的 bot 的工单上 | 结算路径显式参数 + 源码钉死用例 + `dispatch.start` 守卫（S4 (u)）；S4 (a)–(g)、用例 (i) |
| N8 | 链 2 的回执回合是 B 自己的回合：depth 0、`handoffEvaluated=false`、默认补课快照；B 的回复按普通规则评估 @，B 可再派工；它自己失败不再回执 | `turnDepth` 对非 handoff 触发返回 0（钉死不改）；S2 (s)、S4 (l) |

### 2.3 模型分类

| 模型 | 变化 |
|---|---|
| 协议（L0） | **加法**：`TRIGGER_KINDS += 'handoff_failed' \| 'worker_failed'`（`shared/protocol/enums.ts:38`）；`TurnTriggerDtoSchema` 加两个变体、`SystemNoticeDtoSchema` 加三个变体；`LIMITS.handoffReceiptReasonMax / handoffReceiptStepsMax / workerReceiptStepsMax / workerReceiptStepMax`。命令面**不变**（重试复用 `turn.retry`）；内部 `RoomCommand` 加 `{ type:'worker-failed'; roomId; dispatchId; botId; cardPostId?: string; outcome; task }`（`shared/protocol/commands.ts:217-238`，host 内部、不进 CommandDto） |
| 领域（L1） | `TurnTrigger`、`SystemNotice`、`TurnBodyInput` 各加分支；`operationIdFor` 加两条分支；`handoff.ts` 加 `receiptOutcomeOf` / `turnEndNoticeOf` / `receiptSinceThenOf`（`ReceiptOutcome` 声明在 `types.ts`，从 `handoff.ts` 再导出）；`turnBody.ts` 加 `handoffFailed` / `workerFailed` 两个分支；新纯模块 `shared/domain/dispatch-receipt.ts`（kebab-case，与 `protocol-mapping.ts` 同款；`workerReceiptPost`：人类卡文案与 notice 的唯一产地；`receiptDetailOf`：`failed` 回执 `detail` 的一行形式——折叠空白、截 300，`DECISIONS.md` G-23） |
| 持久化（L2） | `TurnTriggerRecordSchema`（`host/storage/records.ts:203-208`）、`PostRecordSchema.notice`（`:174-177`）两个判别联合各加成员（旧行可解析，ADR-3）——**用户已批准**（§9）；**不加表、不加字段、不改语义**；mails、dispatches（`:328-345`）、worker 卡（`CardRecordSchema`）全不动 |
| 端口 / 门面 / 配置（冻结） | **不变**（链 1 经既有 `turns.reserve` + `pushFifo`；链 2 经既有 `rooms.enqueueSystem` → rooms handler → `turns.reserve` + `pushFifo`，与 wake 同形；`DispatchModule.cancel` 契约不变 SW-13；投递守卫在 `deliver` 内部，决策函数在 shared/domain）。内部：`TurnsDeps` 加必填 `dispatchOf`（host/app 直接读 `storage.dispatches.get`，不必晚绑定——`DECISIONS.md` G-15）、`DispatchDeps` 加必填 `itemOf`（`host/app/index.ts:213`，晚绑定的 `itemsRef?.get`）；`settleWithoutReport` 加可选 `receipt` 参数，`cancel` / `cancelRunning` 拆开；`dispatch.start` 的输入面不变，只多一条守卫（DW4） |
| 视图 | 新纯模块 `client/stream/noticeAction.ts`（按钮）+ `client/stream/receiptLine.ts`（结果行 → locale 键与参数）；`Stream.tsx` SystemPost 按 notice 渲染；`client/cards/workerApprovals.ts` 多索引一类帖并给 `WorkerCard` 传 `receipt`；locale **+6 键**（zh / en；链 2 复用其中 3 键；第 6 个 `failedUnnamed` 见 `DECISIONS.md` G-19） |

## 3. 边界与接口契约

依赖方向不变。只做加法：

| 接口 | 现在 | 改为 |
|---|---|---|
| `TurnTrigger`（`shared/domain/types.ts:187-191`；dto `shared/protocol/dto.ts:166-171`；record `host/storage/records.ts:203-208`） | post / handoff / handoff_result / wake | 加 `{ kind:'handoff_failed'; roomId; mailId; targetName; outcome:'failed' \| 'cancelled'; error:string; attempts:number; settledAt:number }`（error 已按 `handoffReceiptReasonMax` 截断；`targetName` / `attempts` 供投递时 mail / B 记录缺失与「B 此后已被重试」判断，F21 / ⑤；`settledAt` = 结算后回读的 B.`updatedAt`，只用于 id）；加 `{ kind:'worker_failed'; roomId; dispatchId; cardPostId?: string; outcome:'failed' \| 'cancelled' \| 'unknown' }`（原因 / 任务 / 分支 / 步骤投递时回读，派工记录结算后不可变；`cardPostId` 给清空点守卫 seq 锚点，**可选**：`DispatchRecord.progressPostId` 本就可选（`host/storage/records.ts:340`），卡写入 `:316-322` 之前崩溃的记录没有卡，`recover` 转未知后照样发回执（WF6 / WF21）） |
| `operationIdFor`（`shared/domain/ids.ts:9-23`） | — | `handoff_failed` → `` `turn:mail:${mailId}:failed:${attempts}:${settledAt}` ``（避开 `turn:mail:<id>` 与 `<id>:result`；同 attempts 不同结算 → 不同 id，同一次结算的重放 → 同 id）；`worker_failed` → `` `turn:dispatch:${dispatchId}` ``（与 `turn:mail:<id>`、`turn:wake:<e>:<b>`、`turn:<postId>:<botId>` 都不撞：postId 是 `p_` 前缀、dispatchId 是 `disp_` 前缀） |
| `SystemNotice`（`types.ts:159-165`；dto `:129-134`；record `:173-177`） | handoff-incomplete / mail-failed | 加 `{ kind:'turn-failed'; turnOpId; receipt?: Receipt }`——turnOpId = 失败的那个回合（与 `Post.turnOpId` 同值），按钮发 `turn.retry`；加 `{ kind:'turn-cancelled'; turnOpId; receipt: Receipt }`——只有结果行、无命令；加 `{ kind:'worker-failed'; dispatchId; receipt: Receipt }`——只有结果行、无命令，帖由 `worker-failed` 命令自己 append（带 `dispatchId` 与回执回合的 `turnOpId`）。`Receipt = { botName; targetName?; state:'notified' \| 'absent' \| 'declined' \| 'failed' \| 'targetGone'; detail? }`（botName 为空串 = mail 缺失）。结果行**只**从 `receipt` 渲染，不解析帖文（C-9 的精神） |
| `TurnBodyInput`（`types.ts:268-286`）/ `buildTurnBody`（`shared/domain/turnBody.ts:38-63`） | handoff / wake / handoffRejected | 加 `handoffFailed?: { targetName; outcome; error; lastSteps; sinceThen?; depthCapped }` 与 `workerFailed?: { dispatchId; task; outcome; reason; branch?; worktreePath?; itemId?; lastSteps }`，两个分支都放在 `handoffRejected` 之后 |
| `host/turns`：`turnDepth`（`:345-350`）、`triggerSeqOf`（`:357-371`）、`input`（`:302-343`） | — | `handoff_failed` 与 `handoff` 同式：depth = `mail.srcTurnOpId` 回合 depth + 1，触发帖 = B 回合 trigger 的 `fromPostId`；`worker_failed`：depth 不改（0），触发帖 = `cardPostId`（worker 卡；缺失 → `triggerSeqOf` 返回 undefined → 清空守卫不拦，与 `refuseRetryBeforeClear` 对未知 seq 同口径）。input 两条分支（链 1 缺 mail / 缺 B 记录不抛 F21；链 2 缺记录 / 缺卡不抛 WF21） |
| `host/turns`：`deliver`（`:869-883`，`openSession` 之前） | — | 非 post 触发且 `triggerSeqOf(trigger) <= roomClearPoint(roomId)?.seq` → `endUndelivered(turn, { kind:'cancelled', reason:'history cleared' }, false)`（既有出口：settle 归还预约与槽位 + `turn-finished`，rooms 补「X 的回合已取消（history cleared）」帖，与 004 Y.3 F3 同款；N2 / N8 保证回执回合自己被这样结算时不再回执） |
| `host/rooms`：`turnFinished` 失败分支（`host/rooms/index.ts:509-529`） | settle → 帖 | settle → roomGone 早退 → **预约回执** → 帖（原文 + notice；notice = `turnEndNoticeOf(turn, end, receipt, retryRefused)`，`retryRefused` = bot 已删 ‖ `turns.retryRefused(opId)`（清空点判式）——重试必被拒且无回执的失败帖不挂 notice、帖文不提「重试」，实现更正 `DECISIONS.md` G-22） |
| `host/dispatch`：`settleWithoutReport`（`host/dispatch/index.ts:229-255`）、`report`（`:392-420`）、`cancel`（`:441-447`）、`cancelRoom` / `cancelBot` 调用的内部取消（`:449-455`）、`recover`（`:478-485`）、`start`（`:271-301`） | 只结算 + 补卡；`start` 不查 item 归属 | 胜出的那次结算在 `settleCard` 之后调 `notifyReceipt(record, outcome \| undefined)`（一次 `enqueueSystem`，`.catch` 只记 `dispatch.receiptFailed`；`settleCard` 自身不抛——被拒只记 `dispatch.cardPatchFailed`，F12 计时器的结算也包在 catch 里、worker 取消不再被它跳过，`DECISIONS.md` G-21），位置按路径：`settleWithoutReport` 在 `settleCard` `:252` 之后、`dispatch.settled` 日志 `:254` 之前；`report` 在 `settleCard` `:403` 之后、`noteItem` `:407` 之前（系统队列顺序仍是卡补丁 → worker-failed → 工单事件）；`recover` 在 `settleCard` `:483` 之后。发 / 不发按结算路径显式传参（DW3），不按原因字符串判断。`start` 在 `:301` 之后加 Orca 守卫：`input.itemId` 的工单不存在 → ItemNotFound、`ownerId !== botId` → NotOwner、`roomId !== input.roomId` → invalidRequest（DW4） |

```ts
// shared/domain/handoff.ts（加法）
/** Cancel reasons under which the hand-off still dangles with B and the room present: the human stopped B, B left the room, or B's own agent gave up. */
export const RECEIPT_CANCEL_REASONS = ['cancelled by user', 'bot left the room', 'cancelled by the agent'] as const
/** The stream-json CLI reports its own abort with a varying tail (`agent aborted the turn (<terminal_reason>)`). */
export const RECEIPT_CANCEL_PREFIXES = ['agent aborted the turn'] as const
export type ReceiptOutcome = 'failed' | 'cancelled' // 声明在 shared/domain/types.ts（TurnTrigger 引用它），从 handoff.ts 再导出
/** `undefined` = no receipt: not a hand-off turn, B declined before, the trigger post is under the clear point (an unknown seq is not — same as `refuseRetryBeforeClear`), or a silent cancel. */
export function receiptOutcomeOf(input: {
  readonly trigger: TurnTrigger
  readonly end: { readonly state: 'failed' | 'cancelled'; readonly error: string }
  readonly declined: boolean
  readonly clear: { readonly clearSeq: number | undefined; readonly fromPostSeq: number | undefined }
}): ReceiptOutcome | undefined

// host/rooms（唯一落在 rooms 的交接逻辑，≈ 50 行：handoffReceiptOf 凑输入 + queueHandoffReceipt 预约）
/** Never throws: any failure — BotRoomsError, or what `reserve` rethrows after its storage retries — is logged with mailId / turnOpId / code and returned as the `failed` receipt. */
async function queueHandoffReceipt(turn: HandoffTurn, mail: MailFacts, outcome: ReceiptOutcome, reason: string): Promise<Receipt>

// host/dispatch（加法；唯一生产者）
notifyReceipt(record: DispatchRecord, outcome: 'failed' | 'cancelled' | 'unknown' | undefined): Promise<void> // undefined = silent path; never throws

// shared/domain/dispatch-receipt.ts（新，纯；kebab-case）：人类卡文案与 notice 的唯一产地；dispatchId 是尾部第 5 个参数（notice 要带它）
export function workerReceiptPost(outcome: 'failed' | 'cancelled' | 'unknown', task: string, reason: string, receipt: Receipt, dispatchId: string): { readonly text: string; readonly notice: WorkerFailedNotice }

// client/stream/noticeAction.ts（新，纯）
export function noticeActionOf(notice: SystemNoticeDto | undefined, retryable: boolean): NoticeAction | undefined
// turn-failed → turn.retry{turnOpId}；receipt.state === 'targetGone' → undefined（重试必被拒，不给按钮）；turn-cancelled / worker-failed → undefined
export function noticeLabelKeyOf(notice: SystemNoticeDto | undefined): NoticeLabelKey | undefined // 两个只带回执的 kind 没有按钮标签

// client/stream/receiptLine.ts（新，纯）
export type ReceiptLineKey = Extract<BotRoomsLocaleKey, 'stream.receipt.*'> // 缺翻译是编译错；含 failedUnnamed（DECISIONS.md G-19）
export function receiptLineOf(receipt: Receipt): { readonly key: ReceiptLineKey; readonly params: Readonly<Record<string, string>> }
```

下游代价：`tests/protocol/notice-resend.test.ts:35-42` 加三个 notice 往返与旧行可解析；`tests/storage/domain-spec.test.ts` 加「旧回合记录无新 kind 仍解析、新 kind 往返」；`host/rooms/index.ts` 已 877 行（CLAUDE.md 500 行上限早已超），新增只限 `handoffReceiptOf` / `queueHandoffReceipt` 与 `worker-failed` handler（≈ 50 + 20 行，实现后 970 行）；`host/dispatch/index.ts` 已 510 行，新增 ≈ 50 行（`notifyReceipt`、`cancelDispatch`、`start` 的 Orca 守卫、`itemOf`；实现后 563 行；进度合流器拆分是独立任务）；`host/turns/index.ts` 1501 → 1571（两条 input 分支 + `underClearPoint`）；决策与正文都在 shared/domain。

## 4. 数据流

### 4.1 链 1：交接回合结算 → 回执 → 人类卡

```
① settle(B)：deliver 结算 / endUndelivered 后 enqueue `turn-finished{error, state}`（host/turns/index.ts:938-941、:861-867）
   → rooms 执行器 turnFinished 失败分支（host/rooms/index.ts:509-529）：settle_ → cancelApprovalCardsOf → roomGone 返回（:515-517）
② 判定（纯函数，rooms 只凑输入）：
   turn.trigger.kind !== 'handoff' → 无回执
   declined = svc.handoff.infoOf(resultMailId(mailId)) !== undefined（host/handoff/index.ts:50-52）
   clear = { clearSeq: table.get(roomId)?.clearPoint?.seq, fromPostSeq: posts.get(trigger.fromPostId)?.seq }
   outcome = receiptOutcomeOf({ trigger, end: { state: cancelled ? 'cancelled' : 'failed', error: reason }, declined, clear })
③ 预约（outcome !== undefined）：receipt = await queueHandoffReceipt(turn, mail, outcome, reason) → Receipt（notified / absent / failed(detail)——`DECISIONS.md` G-12）
   A = mail.fromBotId（mail 缺失 → failed('hand-off mail not found')，botName ''；mail / 帖 / 清空点的读取在 handoffReceiptOf）
   trigger = { kind:'handoff_failed', roomId, mailId, targetName: botName(mail.toBotId)（B 的行已删则回落到 bot id），outcome, error: cutTailAtCodeUnits(reason, handoffReceiptReasonMax), attempts: B 记录回读.attempts, settledAt: B 记录回读.updatedAt }
     （settle_ 之后回读 B 的记录：胜出那次 settle 写的 updatedAt；重复结算在 settle 入口早退、不改它 :1018、:1044）
   id = turn:mail:<mailId>:failed:<attempts>:<settledAt>：每次失败的结算一条；同一次结算的重复 turn-finished / F17 重放 → 同 attempts 同 settledAt → 同 id（N1）；
     投递前被移出房间 / 重试后再次结算 attempts 不动（:878）→ 靠 settledAt 分开（B 排队中被人类取消不经 turnFinished：无回执无帖，`DECISIONS.md` G-10）
   pushFifo(await reserveFresh(trigger, [A])) → turns.reserve：depth = A 原回合 depth + 1、handoffEvaluated=false、context = 默认补课快照（:1184-1187）
   任何抛出（NotMember / GlobalTurnQueueFull / `reserve` 重试耗尽后 rethrow 的任意错误 :1193-1197）→ log('handoff.receiptFailed', { mailId, turnOpId, code, error })，返回 failed；不重抛
④ 人类卡：appendSystem(roomId, <既有文案>, notice, B.turnOpId)
   notice：failed 且 trigger.kind !== 'post' → { kind:'turn-failed', turnOpId: B, receipt }（B 已被删除 → receipt.state 'targetGone'，客户端不给按钮）；
           但重试必被拒（触发帖在清空点之下——F6 迟到的失败报告，或 B 已删且无回执）→ **不挂 notice**、帖文不提「重试」：失败帖自身 seq 在清空点之上，客户端的 `retryable` 门拦不住它（实现更正，`DECISIONS.md` G-22）
           cancelled 且 trigger.kind !== 'post' 且有 receipt → { kind:'turn-cancelled', turnOpId: B, receipt }；否则 undefined（结构性取消帖无行无按钮，与文案一致）
   receipt.state：预约成功（含 reserveFresh 对同 id 返回 []——只会发生在同一次结算的重复上，A 确有这条回执）→ notified / A 不在房间 → absent / declined（无预约）→ declined / 其它抛出 → failed(detail)
   结果行（客户端按 state 渲染）：已通知 ${A} / ${A} 已不在房间，未通知 / 未能通知 ${A}（${detail}）；可直接 @${A} 告知 /
     ${B} 此前已拒绝这次交接（拒绝回执已交给 ${A}）/ 已通知 ${A}；${B} 已被删除，不可重试
⑤ 信封（投递时才构建，turns.input 的 handoff_failed 分支；mail / B 记录缺失都不抛，F21）：
   mail = mailOf(mailId) → targetName = botName(mail.toBotId)；mail 缺失 → trigger.targetName
   B 记录 = recordOf(`turn:mail:${mailId}`) → fromPostId、现态 / attempts；B 记录缺失 → sinceThen 省略
   sinceThen 存在 ⟺ B 此后已被重试：B.attempts ≠ trigger.attempts，或现态 ∈ {reserved, delivered, done}（纯函数 receiptSinceThenOf；重试后已被取消读作 failed「再次失败」，措辞略偏——`DECISIONS.md` G-14）
   lastSteps = sinceThen === undefined ? activityOf(B)?.steps.slice(-handoffReceiptStepsMax).map(text) ?? [] : []
     （B 被重试时 markDelivered 已删失败那次的环 :848-850，现环属于重试那次，不读；正文在 sinceThen 存在时只给事实 + 注记）
   depthCapped = turn.depth >= LIMITS.handoffDepthMax
   buildTurnBody({ roomName, botName: A, original: 系统原创消息, catchUp, members, handoffFailed })
⑥ A 的回合：正常投递 → 回复帖（turnOpId = 回执 id，008 摘要照常）→ handoffEval（rooms:503）：@ 成员 → 新 handoff 邮件（srcTurnOpId = 回执 id，depth + 1，封顶时无人被唤醒）；不 @ → 链在此结束
⑦ 人类：「重试」= turn.retry{B}（守卫 turns:1281-1286，B 至多 turnAttemptsMax = 3 次投递）→ B 重跑；再失败 → 新结算（attempts + 1，或 B 重试后投递前被移出房间时 attempts 不动但 settledAt 不同）→ **新回执**，卡照写「已通知 A」（B 排队中被人类取消不经 turn-finished：无回执无帖，`DECISIONS.md` G-10）；
   B 成功 → 无新回执；引用失败帖 = 隐式 @B；@A / @其他成员 = 普通 post 回合（depth 0）
```

- **为什么预约在写帖之前**：卡上的结果行必须真实（不能先写「已通知」再补一条「通知失败」）；预约只是 turns 表的一次 create + 内存 push（不经执行器队列，I18 不冲突）。settle → 帖之间的崩溃窗口与今天相同（F10 / F11）。代价：回执回合的补课快照不含这条失败帖——回执体自带事实，不需要它。
- **为什么 `queueHandoffReceipt` 捕获 `unknown`**：N5 只在「预约失败 = BotRoomsError」时成立，而 `reserve` 的存储写在重试耗尽后 rethrow 任意错误（`host/turns/index.ts:1193-1197`）；若让它冒出 `turnFinished`，执行器只记日志，失败帖根本不写——人类什么也看不到，正好打破「人类卡是后盾」。原始错误进日志（CLAUDE.md 异常原则靠日志满足），卡上只放一行。
- **为什么事实进 trigger 而不是投递时回读 B**：重试把 B 的记录置回 reserved 并清掉 `error`（`host/turns/index.ts:1290-1293`），而回执在 A 的 FIFO 里可能等一整个回合；投递时回读会拿到空原因。B 的现态只作 `sinceThen` 注记（人类可能已重试，一行让 A 不去重复接手），且现态表明已重试时不读环（N4）。
- **为什么每次失败一条（D2）**：第一版取「一封邮件一条」，用户决定反过来——A 应当知道「人重试了、第二次也失败了」，否则 A 只能从 sinceThen 注记猜。id 带 attempts + 结算时刻让它自然成立：attempts 只在投递与带 `countAttempt` 的结算 +1（`host/turns/index.ts:841`、`:1042`），投递前被移出房间不动它（`:878`，countAttempt=false），重试后再次结算也只 +1；只带 attempts 时「失败 → 人类重试 → 投递前被移出房间」会得到同一个 id，第二条回执被 `reserveFresh` 吞掉而卡上仍写「已通知」。所以再加胜出那次 `settle` 写进 `updatedAt` 的结算时刻（重复结算在 `:1018` 早退不碰它；同一回合两次结算之间必隔一次 `retry`，终态的唯一出口）：同一次结算的重复 turn-finished 与 F17 重放 → 同 id（N1）。（设计第三版此处还写了「B 仍在排队时被人类取消 `:1311-1313`」——实现发现该路径直接 settle、不入队 turn-finished，无回执无帖，`DECISIONS.md` G-10。）于是不需要 `existing` 态与「已在此前收到」的文案，每张失败卡都如实写「已通知 A」。上界 = 4 条（attempts 0..3；`:1285` 第 4 次重试被拒；attempts 0 只来自「首次投递从未发生」）。
- **为什么清空守卫要在投递时再做一次**：清空不进执行器（`host/api/service.ts:100-101`），C2 在 `host/rooms/index.ts:804`、清空点在 `:814-816` 才写；B 的 `turn-finished` 在两者之间跑完 settle → 预约，回执躲过 C2 而清空点尚不存在、结算时的 `fromPostSeq` 守卫不拦（代码自述这类窗口：`host/turns/index.ts:819-824`）。预约后再读一次清空点同样无效；唯一可靠的时点是投递（C5 之后的任何投递都能读到点）。wake 回合无帖 → 仍永不拦（与 `refuseRetryBeforeClear` 一致）；链 2 的 worker 卡有 seq，一并拦住。
- **为什么回执体写「只 @ 一位成员接手」**：A 的每条回执都是 `handedTo` 为空的新回合（`host/turns/index.ts:1187`），`handoffTargets` 只看本回合的 `handedTo`（`shared/domain/handoff.ts:19-21`）——A 在回执里再 @ 几个人，就会得到几条回执。白话说（D3）：设 A 在一条回复里一次 @ 了 N 位成员。每位成员至多 3 条回执（每次重试失败一条），A 第一层收 3N 条；A 在**每条**回执里再 @ N 位 → 第二层 3N × N × 3 = 9N² 条；第三层 27N³ 条；深度到 3 封顶。只 @ 一位（N = 1）最坏 3 + 9 + 27 = 39 条；@ 三位 9 + 81 + 729 = 819 条；A 自己的回执回合被人类重试（F12）还会在每层再乘一次。不设硬上限（D3）：这些回执在 A 的 FIFO 里串行、每条一个完整 LLM 回合、受全局计数约束；本文靠正文劝阻「只 @ 一位」。

### 4.2 链 2：派工结算 → 回执 → 人类卡

```
① 结算（host/dispatch，胜出的那次）：settleCard 之后调 notifyReceipt(record, outcome)，位置按路径——
     settleWithoutReport：settleCard :252 之后、dispatch.settled 日志 :254 之前；report：settleCard :403 之后、noteItem :407 之前（系统队列顺序仍是卡补丁 → worker-failed → 工单事件）；recover：settleCard :483 之后（它本来不记日志）
   = 一次 deps.enqueueSystem(roomId, { type:'worker-failed', roomId, dispatchId, botId, cardPostId: record.progressPostId（可选）, outcome, task })，.catch 只记 dispatch.receiptFailed
     （settleCard 自身不抛：卡补丁被拒只记 dispatch.cardPatchFailed，回执命令仍入队、得到自己的拒绝——`DECISIONS.md` G-21）
   发：F12 运行预算到点 → 'failed'（:359-364）；sink idle / error → 'unknown'（:333-338）；report 的 worker_done:failed → 'failed'（:396-403）；
       人类「取消派工」cancel → 'cancelled'（:441-447，SW-13）；启动 recover → 'unknown'（:478-485；rooms 执行器此时已可用，handoff.recover 同阶段入队）
   不发：failOpen 起不来的全部路径（:294-295、:310-314、:320-327、:344-347、:372、:380-386）——同一个错误已同步抛给 B 的工具 / CLI 调用，再发是第二条通知并制造「起不动 → 回执 → 再派」的自旋；
       cancelRoom / cancelBot（:449-455，内部取消 cancelRunning）、purgeOrphans（:457-476）、dispose（:495-507，不结算记录，交给下一次启动的 recover）
   settleSkipped（:246-251）与 report 的 AlreadyReported（:393、:400）不发——通知点恰是胜出的那次结算
   worker_done 的工单事件照写，mail = (outcome === 'succeeded')（:407-413）：失败由回执唤醒，不再双重唤醒；成功路径一字不改。
     前提是「工单主人 = 派工者」：工具路径今天查 Orca（host/tools/botTools.ts:411-413），CLI 路径不查（host/cli/index.ts:206-208）→ dispatch.start 加同一守卫（DW4），否则 mail:false 会让别的 bot 的工单丢掉唯一一次唤醒
   Orca 守卫（dispatch.start，:301 之后）：input.itemId 的工单不存在 → ItemNotFound；ownerId !== botId → NotOwner；roomId !== input.roomId → invalidRequest。工具路径的同一检查留在原处
② rooms 执行器 handler worker-failed（≈ 20 行，照 wake host/rooms/index.ts:600-615；与卡补丁同一条队列串行，先 card-patch 后 worker-failed）：
   reserveFresh({ kind:'worker_failed', roomId, dispatchId, cardPostId: cmd.cardPostId, outcome }, [cmd.botId]) → pushFifo
   state：有回合 → notified；NotMember → absent；其它任何抛出（含 reserve 存储重试耗尽后的任意错误 :1189-1197）→ log dispatch.receiptFailed{dispatchId, code, error} + failed(detail)；永不抛
   重复的 worker-failed 命令（理论：一次胜出结算只 enqueue 一次）→ reserveFresh 返回 []、state 'notified'、回执仍 1 条，但 handler 仍会 append 第二行同 dispatchId 的回执行——客户端嵌套「两张取 seq 大的」（S5），旧行成游离行；接受，不为它加一次帖子扫描（WF9）
   再 append 一条系统帖：dispatchId、turnOpId = operationIdFor(trigger, botId)（仅 notified 时 → 可引用到 B，client/stream/quoteTarget.ts:30-35）；无卡（cardPostId 缺失）的派工照写帖，只是嵌不进任何卡（WF21）、
     text / notice = workerReceiptPost(outcome, task, reason = dispatch.get(dispatchId)?.reason ?? 'unknown failure', receipt)；botName = bots.get(botId)?.name ?? botId
   turns.reserve：depth 0（turnDepth 对非 handoff 触发返回 0 :345-350，不改）、handoffEvaluated=false、context = 默认补课快照（:1184-1187）；B 的 (bot, 房间) 单槽忙 → FIFO（:1270-1275）
③ 投递（turns.input 的 worker_failed 分支，:302-343）：record = dispatchOf(dispatchId)、card = postOf(cardPostId)?.card
   task = cut(record?.task ?? '(record gone)', itemTitleMax)、reason = cut(record?.reason ?? 'unknown failure', handoffReceiptReasonMax)、branch / worktreePath / itemId 来自记录、
   lastSteps = card?.type === 'worker' ? card.steps.slice(-workerReceiptStepsMax).map(s => cut(s.text, workerReceiptStepMax)) : []；记录 / 卡缺失都不抛
   original = 一条 author system 的合成 RoomMessage（照 wake 分支 :333-341）；buildTurnBody({ roomName, botName: B, original, catchUp, members, workerFailed })
   清空点守卫：triggerSeqOf(worker_failed) = postOf(cardPostId)?.seq（cardPostId 缺失 / 卡不在 → undefined → 不拦，与 refuseRetryBeforeClear 对未知 seq 同口径）→ refuseRetryBeforeClear / deliver 投递守卫（与链 1 K11 同一处实现）
④ B 的回合：正常投递 → 回复帖（turnOpId = 回执 id，008 摘要照常）→ handoffEval（rooms:503）：B 的回复按普通规则评估 @（depth 0 → 目标 depth 1）；
   B 可在回合里再调 dispatch 工具（新 dispatchId = 将来新回执）。A 不被告知：生产者只有 host/dispatch、收件人只有 record.botId（N7）；
   A 的补课里能看到 B 的 worker 卡与回执行（与今天看到 worker 卡一样），但那不是给 A 的回合
⑤ 人类：worker 卡 = 终态徽章（失败 / 已终止 / 未知）+ 嵌入的回执行「派工「…」失败：<原因> · 已通知 Bob」（客户端把帖嵌进同 dispatchId 的卡，照审批卡嵌套）；
   卡本身的「引用」行已指向 B（bot 帖）；回执行有 turnOpId 时也可引用到 B。人类要重派就引用卡 / 回执行 @B（没有「重新派工」按钮）
⑥ B 的回执回合自己失败 / 超时 / 取消 → 普通失败帖 + 链 1 的 turn-failed「重试」（重试的是 B 的回执回合，同 id、attempts ≤ 3）；不再产生任何回执（N2 kind 守卫）
⑦ 重启：reserved 的回执回合 → turns.recover F17 重放（:1437-1441，经 deliver、仍过清空点守卫）；running 的派工 → dispatch.recover 转 unknown 'host restarted'（:478-485）→ ① 再发一条（outcome unknown）；
   dispose 不结算、不发（:495-507）
```

- **为什么 A 永不收到 worker 回执**：每一层只对自己的直接下级负责（D1）。链 2 的唯一生产者是 host/dispatch 的结算点，唯一收件人是 `record.botId`；A 侧的 `receiptOutcomeOf` 对非 handoff 触发返回 undefined，所以即使 B 的回执回合失败，也只会给 B 自己一张失败帖，不会沿链上溯到 A。
- **为什么回执回合是 B 自己的回合（depth 0）**：没有人 @ B，它与 wake 同类（`turnDepth` 对非 handoff 触发返回 0）。B 的回复按普通规则评估 @（目标 depth 1），B 也可再派工（新 dispatchId）；不引入新的深度计数器，B→worker→B 的循环按 D3 同口径只劝阻（DW9）。
- **为什么起不来的派工不发**：`dispatch.start` 把错误同步抛给 B 的工具调用 / CLI 调用（`host/tools/botTools.ts:415-419`、`host/cli/index.ts:197-209`），B 在同一回合已经知道；再发一条回执只会在 B 的 FIFO 里排一个「派工失败」回合，B 很可能立刻再派 → 毫秒级自旋。

### 4.3 失效协议（显式；隐式失效、队列、定时器两链都无新增，回执各走派发者的既有 FIFO 与全局计数）

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| 回执回合的 `context`（补课快照，两链） | reserve 时冻结；重试时重算（`host/turns/index.ts:1287`） | turns |
| 链 1 回执体里的 `lastSteps` | 投递时读 B 的环，且只在 B 此后未被重试时：B 被重试（sinceThen 存在）/ 环被 LRU 淘汰 / 重启 → `[]`，正文写「无活动记录」 | turns / 进程 |
| 链 2 回执体里的 `lastSteps` / reason / task | 持久化（卡步骤 + 派工记录），重启不失效。清空历史**不删卡也不删记录**（`host/rooms/index.ts:797-820`：只取消回合与派工、写清空点，`DECISIONS.md:781`「什么都不删」）——它只经 K11 守卫起作用：C2 取消已预约的回执、`deliver` 守卫结算 `'history cleared'`。只有 `purgeOrphans`（房间已删，`host/dispatch/index.ts:457-476`）让记录回读为空 → `(record gone)` / `unknown failure` / 无步骤，不抛；此时回执回合也已被 `turns.purgeOrphans` 删掉（WF21） | 人类 / 启动清孤儿 |
| `replyOf`（内存 map） | 派发者的回执回复帖落地时 set；重启由 recover 从帖子重建（`host/rooms/index.ts:838-839`） | rooms |
| 失败帖的「重试」按钮 | `retryable`（清空点门，`Stream.tsx:164`，按失败帖自身 seq）；`receipt.state === 'targetGone'` 不出；受理后 `sent` 停用；host 侧：重试必被拒（按**触发**帖 seq / bot 已删）且无回执的失败帖根本不挂 notice（`turnEndNoticeOf` 的 `retryRefused`，G-22——两道门的 seq 锚点不同，迟到的前清空回合失败帖只有 host 能拦） | Stream / rooms |
| 回执回合的 `reserved` 记录（两链） | 清空：C2（结算时已在）或 `deliver` 投递守卫（C2 之后才预约）→ cancelled `'history cleared'` | turns |

## 5. 失败路径

### 5.1 链 1：交接回执

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| F1 | B 的回合 failed（后端错误 / `'timeout'` / `'ceiling'` / open 失败 / F18「no reply found after restart」） | `cmd.state==='failed'` | outcome `'failed'` → 回执（id 带 attempts）+ 帖「原文；已通知 A」+ `turn-failed` notice | A 决定；人类可重试 |
| F2 | B 被人类取消（`'cancelled by user'`——**B 已投递时**；B 还在 FIFO 里排队、仍在 `reserved` 时被取消的路径直接 settle、不入队 turn-finished，rooms 听不到，无回执无帖——`DECISIONS.md` G-10），或 B 的 agent 自行取消：cli-acp `'cancelled by the agent'`（`:674`）、stream-json `agent aborted the turn (…)`（`:572`） | reason ∈ `RECEIPT_CANCEL_REASONS` 或以 `RECEIPT_CANCEL_PREFIXES` 开头 | outcome `'cancelled'`，回执体「was cancelled — <reason>」；帖为「已取消」文案 + `turn-cancelled` 结果行，无按钮（与文案一致）。重试后投递前被移出房间与上一次失败 attempts 相同 → 靠 settledAt 得到不同 id，第二条回执照发（用例 (o'')） | A 决定 |
| F3 | B 在投递前被移出房间（`'bot left the room'`，attempts 0，countAttempt=false，`:878`） | 同上 | 回执 `…:failed:0:<settledAt>`（outcome cancelled）；这是「每封邮件至多 4 条」里 attempts 0 的那条；A 可改派 | 自动 |
| F4 | B 曾调用 handoff_reply(accept=false) 后回合失败 | 结果邮件存在 | 不发回执（A 已收到拒绝回执）；帖 `receipt.state 'declined'`：「此前已拒绝」行 | — |
| F5 | 删 B：`cancelBot` 路径（`:1322` cancelled `'bot removed'`）→ 不发；投递竞态经 `deliver`:872 结算 failed `'bot removed'` → **发**（K3 同一口径，A 可改派给他人） | reason / 结算分支 | 后一种的卡 `receipt.state 'targetGone'`：有「已通知 A；B 已被删除，不可重试」行、不挂「重试」（`turn.retry` 必被 BotNotFound 拒，`:1281`） | 人类 @A / @他人 |
| F6 | 清空落在 B 已结算之后，或 B 的 turn-finished 在 C2 与 C5 之间预约 | 结算时 `fromPostSeq ≤ clearSeq`（undefined → 不拦）；投递时 `deliver` 守卫 | **结算时守卫**：不预约；已预约未投递的回执被 C2 取消。**投递时守卫**：C2 之后才预约的回执在 `openSession` 前结算 cancelled `'history cleared'`——不开会话、不投递、预约计数与槽位归还，rooms 补一条「已取消（history cleared）」帖。A 的回执回合重试被 `refuseRetryBeforeClear` 拒 | — |
| F7 | A 已不在房间（B 被删时经 `deliver`:872 的路径也会到这里） | reserve 抛 NotMember（`host/turns/index.ts:1161-1164`） | `receipt.state 'absent'`：「A 已不在房间，未通知」+ log；不重抛 | 人类改派 |
| F8 | 全局待投递预约已满，或 `reserve` 的存储写重试耗尽后 rethrow 任意错误（`:1193-1197`） | `queueHandoffReceipt` 捕获 `unknown` | `receipt.state 'failed'`：「未能通知 A（…）；可直接 @A 告知」+ log；不退避、不补投 | 人类 @A |
| F9 | A 正忙（同房间有 delivered 回合） | 每 (bot, 房间) 单槽 | 回执进 A 的 FIFO，等 A 当前回合结束；投递时带 `sinceThen` | 自动 |
| F10 | 预约成功、写帖前崩溃 | — | 帖丢失（与今天 settle → 帖 窗口相同）；回执回合 reserved → F17 重放投递（经 `deliver`，仍过投递守卫，attempts 不变 → 同 id、不重复），A 仍会知道 | 自动 |
| F11 | settle(B) 后、预约前崩溃 | — | 帖与回执一起丢失（今天的行为） | 无（已知限制） |
| F12 | A 的回执回合失败 / 超时 / 取消 | `trigger.kind === 'handoff_failed'` | 普通失败帖 + `turn-failed`「重试」；不再回执（N2） | 人类重试 A / 引用帖 = 隐式 @A |
| F13 | B 在回执排队期间被人类重试 | 投递时 B.attempts ≠ trigger.attempts / 现态 | 回执照常投递；`sinceThen`：done → 「人类已重试且已完成」，reserved / delivered → 「已重试，正在排队 / 运行」；两种都不读环 | 自动 |
| F14 | B 的重试再次失败（attempts 2、3） | 结算时 attempts 变了（或 attempts 不动但 settledAt 变了）→ 新 id | **新回执**（每封邮件 ≤ 4 条，第 4 次重试被 `:1285` 拒）；失败帖照写「已通知 A」；回执体 sinceThen 写「已重试、再次失败」、不读环 | A / 人类 |
| F15 | A→B→A→B 循环 | depth 每周期 +1 | 第 3 层回执 depth 3：A 的 @ 唤醒无人；回执体明说「封顶」 | 人类 |
| F16 | 活动环缺失（无信号后端 / LRU 淘汰 / 重启），或 B 此后已被重试 | `activityOf(B) === undefined` / sinceThen 存在 | `lastSteps = []`，正文「(No activity record of its turn survived.)」 | 无 |
| F17 | 原因含 token / 控制字符 / 超长 | — | 原因截 300 码元；步骤只取已 redact → 去不可见 → 截的环行（E-11）。cli-acp 错误 detail 未 redact 是既有缺口（E-19），与人类失败帖同等暴露，不在本设计修 | — |
| F18 | mail 记录缺失（预约时） | `infoOf(mailId) === undefined` | 不预约、log、`receipt.state 'failed'`（botName 空串：省略名字与 @ 尾句） | — |
| F19 | 旧客户端（未 ⌘R）收到新 notice / 新 trigger（两链） | 判别联合解析失败 | `/state` 整体 TransportError、SSE 事件被丢；⌘Q 重开后界面重载（与任何枚举加法同款）；旧客户端把 worker 回执行当普通系统行（自然降级） | ⌘R |
| F20 | 旧版 host 回滚后读到新 kind 的回合记录 | 解析失败 | 只影响有过失败交接 / worker 失败的房间；回滚前清掉对应回合记录或接受该房间回合不可读——写进迁移说明 | — |
| F21 | 投递时 mail 或 B 记录缺失（F17 重放与 purgeOrphans 的组合，理论） | `mailOf(mailId)` / `recordOf('turn:mail:<mailId>')` 为 undefined | 不抛（handoff 分支对缺帖抛 InternalError `:315-316`，回执回合不照抄）：targetName 取 trigger.targetName、sinceThen 省略、lastSteps 照常 | 无 |

### 5.2 链 2：派工回执

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| WF1 | worker 自己报失败（worker_done --outcome failed，`host/dispatch/index.ts:396-403`） | report 写成功且 state 'failed' | outcome failed，原因 = worker 的 body 截 300；工单事件照写、`mail:null`（无 wake 回合）；回执 + 回执行「派工「…」失败：<body>；已通知 B」 | B 决定 |
| WF2 | F12 运行预算到点（`:359-364`，2 h） | host/dispatch 计时器 | settleWithoutReport(..., 'failed', 'worker run exceeded N ms', 'terminated', receipt 'failed')；正文明说超时；卡「已终止」 | B 决定 |
| WF3 | worker 结束但没有 worker_done（sink idle，`:333-338`） | sink onStatus idle | outcome unknown，'worker ended without worker_done'；正文「结果未知，不要假设成功；分支上可能有半成品」；卡「未知」；人类仍按 F14 判断 | B / 人类 |
| WF4 | worker 崩溃（sink error，`:336-337`，原因含 stderr 尾） | sink onStatus error | outcome unknown，'worker crashed: <reason>' 截 300；cli-acp 的错误 detail 未 redact 是既有缺口（E-19），与卡和 DispatchDto.reason 同等暴露，不在本设计修 | B |
| WF5 | 人类点「取消派工」（`cancel`，`:441-447`，W-13） | 浏览器命令 `dispatch.cancel` | outcome cancelled，'cancelled by the human[: reason]'；B 被告知（否则 B 会一直等 worker_done）；帖「派工「…」已取消：…；已通知 B」；卡「已终止」 | B |
| WF6 | 进程重启时有运行中的派工（`recover`，`:478-485`），含崩溃在 `table.create` `:308` 与 progressPostId 写入 `:322` 之间、没有卡的 `running` 记录 | 启动序 dispatch.recover | 记录转 unknown 'host restarted' → 启动时发一条回执（outcome unknown，`cardPostId: undefined`：无 seq 锚点、无嵌套人类卡，见 WF21）；每个被中断的 worker 唤醒它的 bot 一次（全局 ≤ 8） | 自动 |
| WF7 | 起不来的派工（failOpen：无 worker 后端 `:324-327`、openWorker 抛 `:344-347`、卡写入失败 `:320-322`、worktree 失败 `:294-295`、`dispatch start failed` `:372`） | — | 不发回执：错误已同步抛给 B 的工具 / CLI 调用；避免「起不动 → 回执 → 再派」自旋 | B（同一回合） |
| WF8 | 删房间 / 清空历史（`cancelRoom` `:449-451` ← `host/rooms/index.ts:760`、`:810`）、删 bot（`cancelBot` `:453-455`）、启动清孤儿（`purgeOrphans` `:457-476`）、插件卸载（`dispose` `:495-507`） | — | 结构性取消，不发：B / 房间已不在，或人刚清空历史（004 C2 同时取消了 B 的回合）；dispose 不结算记录，重启后由 WF6 处理 | — |
| WF9 | 两次结算竞争（F12 计时器与 status 同时落地；第二个 worker_done） | `settleSkipped` `:246-251`、AlreadyReported `:393` `:400` | 只有写内守卫胜出的那次结算发回执；重复的 `worker-failed` 命令经 `reserveFresh` 同 id 返回 [] → 帖 `state 'notified'`，回执仍 1 条，但会多 append 一行同 dispatchId 的回执行（客户端嵌套取 seq 大的，旧行游离）——接受，今天一次胜出结算只 enqueue 一次 | 自动 |
| WF10 | B 在结算后、handler 前被移出房间 / 删除（竞态残余；正规路径是 cancelBot 不发） | reserve 抛 NotMember（`host/turns/index.ts:1161-1164`） | `receipt.state 'absent'`：「B 已不在房间，未通知」+ log；帖照写 | 人类 |
| WF11 | 全局待投递预约已满，或 `reserve` 的存储写重试耗尽后 rethrow 任意错误（`:1189-1197`） | handler 捕获 `unknown` | 'failed'(detail)：「未能通知 B（…）；可直接 @B 告知」+ log（含 error.name）；不退避、不补投、不重抛；帖照写 | 人类 @B |
| WF12 | 系统队列满（16 + 16 等待者，`host/rooms/index.ts:224-226`）或插件已 dispose | `enqueueSystem` 拒绝 | 卡状态补丁与回执命令各被拒一次、各记一条日志：`dispatch.cardPatchFailed` + `dispatch.receiptFailed`（卡补丁不致命，`DECISIONS.md` G-21——实现更正：此前卡补丁先抛，回执命令根本没入队、F12 路径还会漏掉 worker 取消）；结算、`dispatch.settled` 日志与 worker 取消照常；无帖、无回执 | 人类看卡 |
| WF13 | 回执命令里的系统帖写失败（存储） | 命令抛出 | 预约已完成（B 仍会知道），dispatch 记日志；人类少一行结果，卡上只有终态徽章 | 无 |
| WF14 | B 正忙（同房间有 delivered 回合）或 FIFO 里已有别的回合 | 每 (bot, 房间) 单槽 | 回执进 B 的 FIFO，等 B 当前回合结束（至天花板 6 h）；正文在投递时从不可变记录构建，仍准确；卡上步骤在结算前已 flush（`:239`、`:397`） | 自动 |
| WF15 | 结算后、`worker-failed` 入队前崩溃；或入队后、执行器运行前崩溃 | — | 回执丢失（与今天 settle → 帖 的窗口相同，F11 同款）；无账本（D1 不允许给派工记录加字段）；人类看卡上终态，手动 @B | 人类 |
| WF16 | 回执回合已预约、未投递时崩溃 | `turns.recover` | F17 重放（`host/turns/index.ts:1437-1441`）→ 经 `deliver`（仍过清空点守卫）→ B 仍会知道；重放耗尽（attempts ≥ 3）→ failed + 「重放 N 次仍未完成」帖（`:1429-1436`） | 人类重试 B |
| WF17 | B 的回执回合失败 / 超时 / 被取消 | `trigger.kind === 'worker_failed'` | 普通失败 / 取消帖 + 链 1 的 `turn-failed`「重试」；不再产生任何回执（kind 守卫，N7） | 人类重试 B / 引用帖 |
| WF18 | 清空历史与回执交错 | `triggerSeqOf` = worker 卡 seq | 清空点之前的 worker 卡 → `refuseRetryBeforeClear` 拒绝对回执回合的重试；已预约未投递的回执被 C2 取消（`host/turns/index.ts:1302-1309`）；C2 之后才预约的由 `deliver` 投递守卫结算 cancelled 'history cleared'（与 F6 同一处代码） | — |
| WF19 | 原因含 token / 控制字符 / 超长（worker body ≤ 8000、stderr 尾） | — | 原因截 300、任务截 200、每步截 200 × 5（步骤文本已由适配器 redact + 去控制符，SW-3 / E-11）；dsh-agent worker 卡无字节预算是既有状态，截断兜底 | — |
| WF20 | B 被暂停 | — | 仍收（DW8，与链 1 K9 同一规则）：`turns.reserve` 不查 pause（`:1159-1164`） | — |
| WF21 | 投递时派工记录或 worker 卡已不在（理论：purgeOrphans 只删房间已不在的记录，`host/dispatch/index.ts:457-476`，此时回执回合也已被 `turns.purgeOrphans` 删掉；清空历史不删任何一项，`host/rooms/index.ts:797-820`）；或派工从来没有卡（`progressPostId` 可选，`host/storage/records.ts:340`，WF6） | `dispatchOf` / `postOf` 为 undefined，或 `cardPostId === undefined` | 不抛：task '(record gone)'、reason 'unknown failure'、无步骤、无分支；正文仍含结局与处置指令。无卡：回执照发、`triggerSeqOf` 无锚点（清空守卫不拦，与 `refuseRetryBeforeClear` 对未知 seq 同口径）、回执行帖照写但嵌不进任何卡 | 无 |

## 6. 权衡

分歧一：**账本与崩溃策略**——bounds-first 取「settle → 预约前崩溃接受丢失，预约后靠 F17」，risk-first 取「失败帖即账本，启动时扫描补投」。两链都取前者：补投要新 RoomCommand、recover 顺序约束（I17）和「已通知」的乐观文案（派工链还要给派工记录加字段，D1 不允许），换来的只是微秒级窗口与极少见的预约失败，而人类卡上的一行 + `@派发者` 已是后盾。分歧二：**预约与写帖的先后**——risk-first 先写帖（补课含失败帖），bounds-first 先预约（文案真实）。两链都取先预约：真实的文案比补课多一条帖重要，回执体自带事实；预约抛出的一切错误（含非 BotRoomsError）都压到卡上，原始错误进日志。分歧三：**每次失败 vs 每封邮件一条回执**——第一版取后者，用户决定 D2 取前者（§4.1）。分歧四：**人类卡上要不要「通知派发者」按钮 / 「重新派工」按钮**——bounds-first 加按钮 + 新 wire 命令，risk-first 不加。取不加：按钮只在预约失败时有意义（不在房间 / 全局满），前者按钮也救不了，后者人类直接 @；重派 / 重试任务是 B 的判断；少两条命令面。分歧五：**暂停的派发者**——bounds-first 仍通知（与拒绝回执一致），risk-first 跳过（与 handoffTargets 一致）。取仍通知：回执与拒绝回执是同一类「对派发者的答复」，两条链一条规则（§9）。分歧六：**步骤 5 行 vs 10 行、原因 2000 vs 300 码元**——链 1 取 10 行 / 300（10 × 120 ≈ 1.2 KB），链 2 取 5 行 × 200（worker 卡步骤更粗，且要给分支 / worktree 路径留位置）；原因来自 stderr 时 300 够定位。分歧七：**A 侧放大要不要硬上限**——本文只写明白话上界 + 正文劝阻，不加 LIMITS 键、不继承源回合的 `handedTo`（会让 A 无法把同一任务再 @ 给重试后的 B）；用户决定 D3 取不设硬上限。分歧八：**派工链走直接唤醒还是工单事件泵**——via-items-pump 取「失败结局也写 owed 事件，靠 `mailRetryMax` 退避与「重发」按钮」（≈ 12 行，复用 `host/items/index.ts:108-173`），direct-wake 取「新触发 kind + rooms 内部命令做 `reserveFresh + pushFifo`」。取直接唤醒：泵路线只对带 item 的派工成立（`host/dispatch/index.ts:407` 以 itemId 为门，`item_id` 可选 `host/tools/botTools.ts:402`），无 item 的派工永远没有通知路径；工单已关时被 I6 静默吞掉（`host/app/index.ts:206-207`）；收件人是 item.ownerId 而非派工者；要补这三个洞就得再造直接路线 → 两条路线并存、两套信封、两套测试。泵路线唯一的真优势是退避 + 「重发」，而它对「全局满 / B 不在房间」这两种真正的失败原因救不了（链 1 K7 同口径）。代价是失败与成功两种结局走两种信封（DW4 补救；「收件人是 item.ownerId 而非派工者」由 DW4 的 Orca 守卫封成两者必相等）。分歧九：**派工回执的 id 要不要 attempts**——两份设计一致：派工没有原地重试，一派工一回执，「重试」= B 再派 = 新 dispatchId，所以 id 不带 attempts；与 D2 对 B 回合的处理不矛盾。分歧十：**派工回执的人类卡放哪**——risk-first 给 worker 卡加 `reason` / `receipt` 字段，bounds-first 走系统帖嵌套。取嵌套：`CardRecordSchema` 不在 D1 批准范围，且 worker 卡终态后 MUTABLE 只剩 steps（`shared/domain/cards.ts:66-68`）；审批卡嵌套是既有渲染模式（`client/cards/workerApprovals.ts:20-36`）。

| # | 决定（链 1） | 收益 | 下游代价 |
|---|---|---|---|
| K1 | 新触发 kind `handoff_failed`，不复用 `handoff_result`、不给 mails 加状态 | A 能再交接（handoffEvaluated=false）；拒绝语义不被污染；mails 零改动 | TurnTrigger 三层 + `TRIGGER_KINDS` 各加一分支；turns 的 input / turnDepth / triggerSeqOf 三处加分支（reserve / retry 的默认值已对，S2 (p) 钉死）；旧版 host 回滚读新记录失败（F20） |
| K2 | 事实（outcome + error + attempts + settledAt + targetName）冻结在 trigger；id `turn:mail:<id>:failed:<attempts>:<settledAt>`，**每次失败的结算一条**（D2）——attempts 分不开的结局（投递前被移出房间 / 重试后再次结算）靠结算时刻分开（排队中被人类取消不经 turn-finished，`DECISIONS.md` G-10） | 重试不改写事实（N4）；A 知道「人重试了、又失败了」；确定性 id 给 N1 与 F17 重放；零 mails 写入；不需要 `existing` 态 | trigger 第一次带文本载荷（截 300 码元）与一个时间戳；每封邮件 A 至多 4 条回执（人类不重试则 1 条）；ms 时钟下同一回合的两次结算之间必隔一次 retry，S1 / S3 钉住 |
| K3 | 发 / 不发 = 纯函数 `receiptOutcomeOf`（kind 守卫 + 拒绝守卫 + 清空守卫 + 取消原因允许集合与前缀）；`'bot removed'` 两个入口按结算分支（failed → 发，cancelled → 不发） | turnFinished 与将来的任何调用方同一答案；取消原因字符串显式枚举 | 新增取消路径要同步集合（S1 的源码钉死用例让它必红）；F5 的两种删 B 结局对 A 的口径不同，卡上写明 |
| K4 | depth = 源回合 + 1、`handoffEvaluated=false` | A→B→A 循环被既有上限硬截断（N3） | 深链里的 A 更早失去改派权（depth 2 交接失败后只能自己做或报告人类）；`turnDepth` 多一个条件 |
| K5 | 回执体自足：目标 / 结局 / 原因 / ≤ 10 步（B 此后未被重试时）/ sinceThen / 封顶句 / 「只 @ 一位」；保留 roster，不带 handoff_reply 说明 | A 有「什么、为什么、走到哪」三样即可重规划；环缺失优雅降级；正文劝阻 A 侧放大 | turnBody 一个分支 + TurnBodyInput 一个可选字段 + 两个 LIMITS 键；input 多读 B 记录与环；正文英文（与现有回合体一致） |
| K6 | 人类卡 = 既有失败帖 + 结构化 `receipt` + `turn-failed` / `turn-cancelled` 两个 notice（所有非 post 触发） | 一类问题一次修（handoff / wake / 回执回合的失败帖今天都没有按钮）；零新帖、零新命令；结果行不靠切 prose（C-9） | SystemNotice 四层各加两个分支；Stream 的 notice → 命令 / 结果行抽成两个纯模块；`data-bot-rooms-notice-action` 多一个值；取消帖与 B 已删除的帖无按钮 |
| K7 | 顺序 settle → 预约 → 写帖；`queueHandoffReceipt` 捕获 `unknown`，失败 log + 卡上一行，不重抛、不退避、无按钮；每张失败帖都写真实结果 | 卡先于一切兜底（N5）；文案真实；零定时器 | 全局满 / A 不在房间时 A 不知道这次失败，除非人类 @A；turnFinished 旁多 ≈ 50 行（`handoffReceiptOf` + `queueHandoffReceipt`，`DECISIONS.md` G-12） |
| K8 | 无账本、无启动补投 | 无新 RoomCommand、recover 顺序不动 | settle → 预约 崩溃窗口丢失（F11，与今天帖的窗口相同） |
| K9 | 暂停的 A 仍收回执（用户已定，§9） | 与拒绝回执（`host/rooms/index.ts:269-275` 不查 pause）同一规则；两条链一条规则 | 被暂停的 A 会因回执跑一个回合并可能 @ 醒别人 |
| K10 | 客户端：`noticeAction.ts` + `receiptLine.ts` 纯函数，SystemPost 按 notice 渲染按钮与结果行；locale +6 键（第 6 个 `failedUnnamed` 给 F18 的空名句，`DECISIONS.md` G-19） | node --test 可钉「turn-failed → turn.retry{turnOpId}」「targetGone / turn-cancelled / worker-failed → 无按钮」「receipt.state → 键」与清空点门；parity 测试覆盖新键 | 帖文不再含结果行——旧客户端 ⌘R 前看不到它（F19 同款）；en 用户第一次得到英文的系统结果行，帖文仍是 zh（既有） |
| K11 | 清空守卫在结算时与投递时各做一次，投递守卫对全部非 post 触发回合成位 | 封住 C2–C5 之间的预约窗口（N6）；handoff / handoff_result 回合既有的同款洞一起补；链 2 的 worker 卡有 seq 也一并拦 | `deliver` 多一个判断（与 `refuseRetryBeforeClear` 同一判式）；清空后多一条「已取消（history cleared）」帖 |
| K12 | A 侧回执数不设硬上限（D3）：写明白话上界——A 一条回复里 @ 了 N 位成员，每人至多 3 条（每重试失败一次一条），A 在每条回执里再 @ N 位 → 下一层 3N × N × 3 条，三层为止；只 @ 一位 3 + 9 + 27 = 39，@ 三位 9 + 81 + 729 = 819，A 的回执回合被重试还会再乘——正文只劝阻「只 @ 一位成员」 | 零新 LIMITS 键、零 mails 计数；A 保留把同一任务再 @ 给重试后的 B 的自由 | 最坏 39（N = 1）到 819（N = 3）条 A 回合，再乘 A 自己的重试（串行、每条一个 LLM 回合、受全局计数约束） |

| # | 决定（链 2） | 收益 | 下游代价 |
|---|---|---|---|
| DW1 | 直接唤醒：新触发 kind `worker_failed`，经 rooms 执行器里的新内部命令 `worker-failed` 做 `reserveFresh + pushFifo`（照 wake，`host/rooms/index.ts:600-615`），不经工单事件泵（分歧八） | 唯一覆盖「无 item + 工单已关 + 超时 / 无回报 / 取消 / 重启」全部失败路径的路线；收件人正好是 `dispatch.botId`；与链 1 同一机制、同一套守卫（NotMember / GlobalTurnQueueFull、单槽 FIFO） | TurnTrigger 三层 + `TRIGGER_KINDS` 各加一分支；turns 的 input / triggerSeqOf 加分支；`RoomCommand` 加一成员；无退避、无「重发」 |
| DW2 | trigger 最小且自足：`{ kind:'worker_failed'; roomId; dispatchId; cardPostId?; outcome }`；原因 / 任务 / 分支 / worktree / itemId / 卡上步骤在投递时回读派工记录与 worker 卡 | 派工记录结算后不可变，回读拿到的一定是结算瞬间的事实（与 K2 把事实冻结进 trigger 的理由不同：没有派工重试）；`cardPostId` 给清空点守卫 seq 锚点，补上 wake 触发永远拦不住的洞；可选因为 `progressPostId` 本就可选（`host/storage/records.ts:340`），无卡的派工没有锚点（WF21） | turns 多一个必填 dep `dispatchOf(dispatchId)`（host/app 直读存储，`DECISIONS.md` G-15）；记录 / 卡缺失时正文降级、不抛（WF21） |
| DW3 | 发 / 不发按结算路径定：发 = F12（failed）、idle / crash（unknown）、worker_done:failed（failed）、人类取消（cancelled）、recover（unknown）；不发 = failOpen 全部、cancelRoom / cancelBot、purgeOrphans、dispose | 起不来的派工不制造「回执 → 再派」自旋；结构性取消与 K3 的静默集合同口径 | `settleWithoutReport` 多一个可选参数 `receipt`，`cancel` 与 `cancelRunning` 拆开；用例逐路径钉死「发 / 不发」，新增结算路径必须决定（源码钉死用例让它必红） |
| DW4 | worker_done:failed 的工单事件照写但 `mail:false`；成功路径（经泵唤醒）一字不改。前提由 `dispatch.start` 新增的 Orca 守卫保证（§4.2 ①）：工单主人 ≠ 派工者时抛 NotOwner / invalidRequest / ItemNotFound，与工具路径同一规则（`host/tools/botTools.ts:411-413`） | 同一件失败不唤醒 B 两次（wake 回合 + 回执回合 = 两次 LLM 调用、两种信封）；事件留在工单历史里供人看；没有守卫时 `mail:false` 会让经 CLI 挂到别人工单上的失败丢掉唯一一次唤醒（`host/cli/index.ts:206-208`、`host/items/index.ts:122`），而回执只到派工者 | 失败与成功两种结局走两种信封；ItemsTab 里失败事件的 mail 列为 null；需要一条用例证明失败的 worker_done 不再产生 wake 回合；`DispatchDeps` 多一个晚绑定 `itemOf`（照 `mailOf` / `wakeOf`，`host/app/index.ts:179-180`）与一条 CLI 路径用例（S4 (u)） |
| DW5 | 人类卡 = 结算后一条系统帖 `notice { kind:'worker-failed', dispatchId, receipt }`，由 `worker-failed` 命令**先预约再写帖**，文案「派工「<任务前 200>」失败 / 已取消 / 状态未知（无回报）：<原因前 300>」；客户端把它嵌进 worker 卡 | 不改 `CardRecordSchema`（D1）、不改 worker 卡终态规则；`Receipt` 形状与 `receiptLine.ts` 和链 1 共用；人在一张卡上看到「结局 + 原因 + B 是否知情」；旧客户端当普通系统行（自然降级） | `PostRecordSchema.notice` / `SystemNoticeDtoSchema` / `SystemNotice` 各加一成员；rooms 多一个 handler（≈ 20 行）；`appendSystem` 多一个尾部的可选 `dispatchId` 参数（实现没有让命令自己拼帖）；回执行的 `turnOpId` 只在 notified 时设置；客户端 `workerApprovals.ts` 多一类、`WorkerCard` 多一个 props；locale +0 键（复用链 1） |
| DW6 | 确定性 id `turn:dispatch:<dispatchId>`，一派工一回执；无账本、无启动补投、无退避；预约失败只记日志 + 卡上一行 | 派工只结算一次，id 不需要 attempts；每次失败都通知天然成立 | 「结算后、入队前崩溃」回执丢失（WF15）；全局满 / B 不在房间时 B 不知道，除非人类 @B |
| DW7 | 预约在 rooms 执行器内完成（系统命令），`host/dispatch` 只多一次 `enqueueSystem`，不依赖 turns | 依赖方向不变（dispatch → rooms.enqueueSystem，`host/dispatch/index.ts:38`）；与卡补丁同一条队列串行；与 wake handler 同形同错误处理 | 系统队列满（16 + 16 等待者）时回执命令与卡补丁先后被拒、各记一条日志（WF12，G-21）；多一条内部 RoomCommand |
| DW8 | 暂停的 B 仍收到回执 | 两条回执路径一条规则（K9）；B 的 worker 失败不因 B 被暂停而消失 | 被暂停的 B 会因回执跑一个回合并可能 @ 醒别人；若用户要「暂停 = 完全不被系统唤醒」，两条路径一起改 |
| DW9 | B→worker→B 循环不设硬上限（D3 同口径），只靠回执正文劝阻：「除非能改变让它失败的条件，否则不要再派；同一个任务第二个 worker 也失败就自己做或在回复里报告人类；不要为这个 worker @ 其他成员」 | 零新 LIMITS 键、零派工表计数；与「只 @ 一位」同一文风。它不是毫秒级自旋：每圈至少真起一个 worker（起不来的失败同步抛错、不发回执，DW3）、每条回执一个完整 LLM 回合在 B 的 FIFO 里串行、B 同时 ≤ 3 个 worker | 一个反复派错任务的 B 会持续消耗自己的回合与 worker 名额，直到人类介入 |
| DW10 | 回执正文自足：任务（≤ 200）+ 结局词 + 原因（≤ 300）+ 分支 / worktree + item id（有则给）+ 卡上最后 ≤ 5 步 × 200 + 处置指令；保留房间规则与 roster，不带 handoff_reply 说明 | B 有「什么、为什么、走到哪」三样即可决定再派 / 自己做 / 报告人（与 K5 同构）；worker 卡步骤持久化，重启后仍可读 | `TurnBodyInput` 多一个可选字段 + buildTurnBody 一个分支；LIMITS 多两个键 + 与链 1 共用 `handoffReceiptReasonMax`；正文英文 |
| DW11 | 客户端复用链 1 的 `Receipt` 与 `receiptLine.ts`；`worker-failed` notice **无按钮**；卡本身的「引用」行已指向 B | kind 选按钮而不解析文案（C-9）；没有「重试派工」命令面；少一套渲染 | `receiptLineOf` 的 5 个 state 里链 2 只出现 notified / absent / failed；`WorkerCard` 多一个 props 与一行渲染；`groupWorkerApprovals` 的索引多一类 |

## 7. 垂直切片

| 片 | 内容 | 验证 |
|---|---|---|
| S1 | 协议 / 领域，两链合一（无行为变化）：`TRIGGER_KINDS` 加 `handoff_failed` / `worker_failed`；TurnTrigger 三层两个变体；`operationIdFor` 两条分支；SystemNotice 三层 `turn-failed` / `turn-cancelled` / `worker-failed` + `Receipt`（无 `existing`）；内部 RoomCommand `worker-failed`；`TurnBodyInput.handoffFailed` / `.workerFailed` + buildTurnBody 两个分支；`receiptOutcomeOf` + 两个取消原因常量；`workerReceiptPost`；LIMITS 四键 | 新 `tests/domain/handoff-receipt.test.ts`（id 对同一 (mailId, attempts, settledAt) 恒等、attempts 不同或 settledAt 不同则不同、与 `turn:mail:<id>` / `<id>:result` 不撞；due：handoff + failed 任意 reason → failed；cancelled × {cancelled by user, bot left the room, cancelled by the agent, `agent aborted the turn (aborted)`} → cancelled；cancelled × {history cleared, room removed, bot removed, plugin disposed, session closed, 未知} → undefined；非 handoff 触发 → undefined；declined → undefined；fromPostSeq ≤ clearSeq → undefined；clearSeq 有而 fromPostSeq undefined → **不拦**；turnBody：含目标名、结局词、原因、≤ 10 行、无步骤占位、封顶句只在 depthCapped 出现、「只 @ 一位」句、不含 handoff_reply）。新 `tests/domain/dispatch-receipt.test.ts`（`turn:dispatch:<disp_…>` 与 `turn:mail:<id>` / `turn:wake:<e>:<b>` / `turn:<p_…>:<botId>` 不撞；三种结局词、原因截 300、任务截 200、步骤 ≤ 5 且每步 ≤ 200、无步骤占位、item id 只在给时出现、「不要再派除非…」与「不要为这个 worker @ 其他成员」句；`workerReceiptPost` 三种文案与 notice 形状）。**原因 / 结算路径全集钉死**：用例读 `host/` 源码，对每处 `new TurnCancelled(` / `.abort(` 的字符串字面量（`turns:433/:1120/:1308/:1313/:1468`、`cli-acp:674/:808`、`stream-json:572/:1698`、worker 路径的 `:1620/:1656/:1675`、`dsh-agent:432`）各断言它落在「回执 / 静默 / failed / 非回合路径」四类之一；对 `host/dispatch/index.ts` 每处 `table.update(... state: 'failed' \| 'unknown' ...)` 与 `failOpen(` 调用各断言它落在「发 / 不发」两类之一——新增路径不决定就红。`tests/protocol/notice-resend.test.ts` 加三个 notice；`tests/storage/domain-spec.test.ts` 旧行可解析 + 新 kind 往返。变异：去掉 kind 守卫 → 失败；去掉清空守卫 → 失败；id 丢掉 attempts 或 settledAt → 恒等 / 相异用例失败；cancelRunning 归到「发」→ 源码钉死用例失败 |
| S2 | turns，两链：`turnDepth`（handoff_failed +1；worker_failed 钉死 0）、`triggerSeqOf`（B 的 fromPostId / worker 卡）、`input` 两条分支（mail / B 记录 / 环 / sinceThen；dispatchOf / 卡步骤 / WF21）、`dispatchOf` 必填 dep（host/app 直读存储，G-15）、`deliver` 投递守卫 | 新 `tests/turns/handoff-receipt-body.test.ts`（createTurns 夹具直接 reserve 一条回合并读 input：depth = 源 + 1、handoffEvaluated=false、正文各段；`refuseRetryBeforeClear` 对回执回合按源帖 seq 判；(p) 对回执回合调 `turns.retry` 后 `handoffEvaluated === false`、depth 不变、`error` 清空；B 此后已被重试（现态 delivered，或 attempts 变了）→ `lastSteps` 为空且 sinceThen 存在；mail 缺失 → targetName 取 trigger、不抛；B 记录缺失 → sinceThen 省略、不抛；(q) reserve 一条回执 → 写清空点（seq ≥ 源帖）→ `pushFifo`：不投递、后端从未 open、记录 cancelled `'history cleared'`、pendingCount 归零、`turn-finished` 入队；对 handoff 与 handoff_result 回合同样成立——handoff_result 的 seq 经源回合递归，清空点之下的在投递时被取消；wake 回合永不拦）。新 `tests/turns/worker-receipt-body.test.ts`（(r) 回执回合 depth 0、handoffEvaluated false、正文各段；卡上 8 步 → 正文只含最后 5 步；记录缺失 → task '(record gone)' 不抛；(s) reserve → 写清空点（seq ≥ worker 卡）→ `pushFifo`：不投递、cancelled `'history cleared'`、后端从未 open；对回执回合调 `turns.retry` 后 depth 仍 0）。变异：depth 改回不增长 → 失败；worker_failed 的 turnDepth 改成 +1 → (r) 失败；triggerSeqOf 落 default → (q)(s) 失败；去掉 `deliver` 守卫 → (q)(s) 失败；sinceThen 存在仍读环 → (p) 失败 |
| S3 | 链 1 rooms：`turnFinished` 调 `receiptOutcomeOf` + `queueHandoffReceipt` + notice / receipt 规则 | 新 `tests/handoff/handoff-receipt.test.ts`（真组合根 + ScriptedBackend，照 `tests/handoff/handoff.test.ts:12-18`）：(a) B 抛 TurnFailed → A 出现 `handoff_failed` 回合、id 含 `:failed:1:`（attempts 1 + 结算时刻）、depth 1、正文含 'Bob' / 'failed' / 原因与「只 @ 一位」句，失败帖 notice `{kind:'turn-failed', turnOpId: B, receipt: {state:'notified', botName:'Alice'}}`；(b) 超时 → 原因 'timeout'，既有 F2 文案仍 includes；(c) 人类 cancel → outcome cancelled，帖 notice `{kind:'turn-cancelled', …, receipt.state 'notified'}`、`noticeActionOf` 对它为 undefined；(d) B 重试再失败 → 回执 2 条（`:failed:1:<t1>`、`:failed:2:<t2>`），两张失败帖都 `receipt.state === 'notified'`；第 4 次重试被 `:1285` 拒、回执仍 3 条；(d') 同一次失败的重复 turn-finished → 回执仍 1 条；(e) clearHistory 后 → 无回执，且迟到的前清空回合失败帖不挂 notice、帖文不提「重试」、`turn.retry` 被拒（G-22）；(f) A 被 removeMember → `state 'absent'`、无回执；(g) 全局计数填满 → `state 'failed'` + log，pendingCount 回 0；(g') `table.create` 重试耗尽抛 TypeError → 仍写帖、`state 'failed'`、log 带 `error.name`、`turnFinished` 不抛；(h) A 在回执里 @Bob → 新 handoff 回合 depth 2；循环到 depth 3 后 A 的回复不再唤醒任何人且回执体含封顶句；(i) A 的回执回合失败 → 无新回执、帖带 turn-failed；(j) B 排队期间被重试并完成 → 正文含 sinceThen done 且无步骤；(k) B 先拒绝再失败 → 无回执、`state 'declined'`；(l) 现有 decline 用例（`tests/handoff/handoff.test.ts:50`）仍无回执；(m) wake 回合失败帖带 turn-failed、无回执；(n) 暂停的 A 仍收到回执；(o) B 在投递前被移出 → `'bot left the room'` → outcome cancelled 且帖为 `turn-cancelled`；(o') B 被删后经 `deliver`:872 结算 → 发回执、帖 `receipt.state 'targetGone'`、`noticeActionOf` 为 undefined；(o'') B 失败（attempts 1，回执 `:failed:1:<t1>`）→ 人类重试 → B 还在 FIFO 里（A 的回执占着槽或 scripted backend 挂住）时 attempts 仍 1 再结算一次 → 第二条回执 id 不同（`:failed:1:<t2>`）、A 的 deliveries 里两条都有、两张失败帖都 `state 'notified'`；同一次失败的重复 turn-finished 仍是 1 条（(d')）。（实现更正：第二次结算由「B 被移出房间」产生——排队中被人类 `cancel` 不经 turn-finished，`DECISIONS.md` G-10）；(m') handoff_result（拒绝回执）回合失败 → 普通失败帖带 turn-failed、无新回执；(q') 清空与 B 的 turn-finished 交错：C2 之后才预约的回执经 S2 (q) 的守卫不投递。变异：id 不带 attempts → (d) 失败；id 不带 settledAt → (o'') 失败；去掉 declined 守卫 → (k) 失败；`queueHandoffReceipt` 只捕 BotRoomsError → (g') 失败 |
| S4 | 链 2 dispatch + rooms：`settleWithoutReport` 的 `receipt?` 与各结算路径的发 / 不发；`cancel` / `cancelRunning` 拆开；`report` failed 发回执 + 工单事件 `mail` 按结局；`recover` 发回执；`notifyReceipt`；rooms handler `worker-failed`（reserveFresh + pushFifo + 帖，永不抛） | 新 `tests/dispatch/worker-receipt.test.ts`（真组合根 + ScriptedBackend + FakeWorkers，照 `tests/dispatch/dispatch.test.ts:26-54`）：(a) F12（短 workerRunMaxMs）→ B 收到 `worker_failed` 回合、trigger `{dispatchId, cardPostId, outcome:'failed'}`、正文含任务 / 'worker run exceeded' / 卡上步骤；系统帖 notice `{kind:'worker-failed', dispatchId, receipt:{state:'notified', botName:'Ada'}}`、带 dispatchId 与 turnOpId，`quoteTargetOf` 解析到 B；(b) sink idle → outcome unknown、正文「不要假设成功」；(c) sink error → unknown + crash 原因截 300；(d) 人类 cancel（经 `createApiService` 的 `dispatch.cancel`，照 `:307`）→ cancelled + 帖「已取消」+ 回执；(e) `report` outcome failed → 回执 + 工单事件 `mail === null` + `backend.deliveries` 里没有 wake 回合；`report` succeeded → 无回执、`:215` 用例原样；(f) cancelRoom（room.remove 与 clearHistory）/ cancelBot → 记录 failed、卡 terminated、无回执；(g) start 失败（无 worker 后端 / openWorker 抛）→ 抛给调用方、无回执；(h) B 被 removeMember 后 worker 超时 → `state 'absent'` + log，无回执回合；(i) 全局计数填满 → `state 'failed'` + log，pendingCount 回 0；(i') `table.create` 重试耗尽抛 TypeError → 帖仍落地、`state 'failed'`、log 带 error.name、结算不抛；(j) 重复的 `worker-failed` 命令 → 回执仍 1 条、帖 `state 'notified'`；(k) B 正忙（scripted backend 挂住）→ 回执在 FIFO，B 空闲后投递，正文仍含原因；(l) B 的回执回合失败（script 抛 TurnFailed）→ 无新回执、失败帖带 turn-failed；(m) 重启：`running` 派工 → recover → unknown 'host restarted' + 回执；`reserved` 回执 → F17 重放投递；(n) 暂停的 B 仍收到；(o) clearHistory 在预约后、投递前 → 不投递（经 S2 (s) 守卫）；(p) 系统队列填满 → 卡补丁与回执命令各被拒、`dispatch.cardPatchFailed` + `dispatch.receiptFailed`、结算不抛；(p') 同一情境下的 F12 计时器 → 记录 failed、worker 仍被取消、无未处理拒绝（G-21）；(q) A 从不收到：组合根里第二个 bot（A）在同一房间、观察 B 的 worker 失败 → A 的 deliveries 为空；(r) B 在回执回合的回复里 @C（第三位成员）→ C 被预约 depth 1 的 handoff 回合（DW9 / N8 前提）；(s) B 在回执回合里再调 `dispatch` 工具 → 新 dispatchId，它结算后 B 再收一条新回执（id 不同）；(t) 预约成功后回执行帖的 append 抛存储错误 → 回合仍 reserved、结算不抛、`dispatch.receiptFailed` 记日志（WF13）；(u) 经 `createCliDispatcher`（`host/cli/index.ts:137`）`dispatch --item-id <A 的工单>` → NotOwner，且**无副作用**（无 worktree、无 worker、无记录——守卫在 `dispatch.start` 里，所以 CLI 动词先经 `facade.dispatch.start` 再被拒，「未被调用」不成立，`DECISIONS.md` G-17）；不存在的工单 → ItemNotFound（DW4）。变异：cancelRunning 也传 'cancelled' → (f) 失败；report 对 succeeded 也发 → (e) 失败；handler 只捕 BotRoomsError → (i') 失败；先写帖再预约 → (h) 的帖文案用例失败；去掉 recover 的回执 → (m) 失败；`dispatch.start` 去掉 Orca 守卫 → (u) 失败 |
| S5 | 客户端，两链：`noticeAction.ts` + `receiptLine.ts` + SystemPost 按 notice 渲染；`groupWorkerApprovals` 索引回执帖（嵌套 + `receiptOf`）；`WorkerCard` 的 `receipt` props 与回执行 | 新 `tests/client-infra/notice-action.test.ts`（turn-failed → turn.retry{operationId}，!retryable → undefined；targetGone / turn-cancelled / worker-failed → undefined；handoff-incomplete / mail-failed 与今天逐字相同；键映射；`receiptLineOf` 五个 state → 键与参数、botName 空串时省略）；`tests/client-infra/worker-approvals.test.ts` 加「有同 dispatchId 的卡 → nested 且 receiptOf 命中；无卡 → 不嵌套；两张取 seq 大的；输入引用不变时输出引用稳定」；`tests/client-infra/locale.test.ts` parity 覆盖新 6 键；`pnpm typecheck` + `pnpm build`；界面列入 VERIFICATION 待真机（失败帖按钮与结果行、卡内回执行、旧客户端降级为系统行、折叠区行为） |
| S6 | 文档：本文；`DECISIONS.md` 新节（下一个未用字母 G：D1–D4、深度语义、每次失败一条、静默集合、F11 残余、暂停、两侧无硬上限、直接唤醒 vs 泵、mail:false、回滚说明）；`VERIFICATION.md`「设计 009」加两链验收项；`README.md` 一句；`CONTRACT-CHANGE-REQUESTS.md`：`host/ports.ts` / `host/facade.ts` / `host/index.ts` / `client/index.tsx` 零改动，RoomCommand 是 host 内部——但该文件把 `shared/protocol/*` / `shared/domain/*` 也列为冻结契约，S1 的加法按设计 008 的先例登记在「Applied by design 009」（实现更正） | — |

顺序：S1 → S2 → S3 → S4 → S5 → S6。S3 完成即可用夹具端到端验证 issue #26 的主路径；S4 完成即可验证派工链的全部失败结局。

## 8. 砍掉 / 已知限制

- ❌ 30 分钟静默前的早期预警（两条链）：008 的活动行 / worker 卡的步骤已给人看；派发者侧不做。
- ❌ 一封交接邮件只发一条回执（id 不含 attempts）：用户决定 D2 取每次失败一条；`existing` 态与「已在此前收到」文案随之删除。
- ❌ A 侧与 B→worker→B 侧回执数的硬上限（继承源回合 `handedTo` / 同一 srcPost 的回执数上限 / 每 bot 每房间连续 N 条回执后停发）：用户决定 D3 不加；写明白话上界、正文劝阻。
- ❌ 经工单事件泵通知派工者（失败结局也写 owed 事件、靠 `mailRetryMax` 退避与「重发」）：只覆盖带 item 的派工，无 item / 工单已关的派工仍然永远不通知，收件人是 item.ownerId 而非 dispatch.botId；要补洞就得再造直接路线（分歧八）。
- ❌ 强制派工带 `item_id`（让泵路线成立）：改工具契约、破坏「派工不带工单」的既有用法。
- ❌ 人类卡上的「通知派发者」按钮 / `handoff.notify` 命令（链 1），「重新派工」按钮 / `dispatch.retry` 命令（链 2）：前者只在预约失败时有意义，人类 @ 即可；后者重派是 B 的判断（B 可能要先改任务），人类要插手就引用卡 / 回执行 @B（分歧四）。
- ❌ 失败帖即账本 + 启动补投（新 RoomCommand + recover 扫描；派工链还要给派工记录加字段）：微秒级窗口与罕见预约失败不值一套补投（分歧一，F11 / WF15）。
- ❌ 给 mails 加 `handoff_failed` 邮件类型 / 给 handoff 邮件加 failed 状态；给 worker 卡加 `reason` / `receipt` 字段：改语义或超出 D1 批准范围，且事实已在 trigger / 派工记录（分歧十）。
- ❌ 成功的 worker_done 在无 item 的派工上也唤醒 B：用户已确认只做失败（§9「成功路径」行）；成功 / 失败对无 item 的派工不对称，接受。
- ❌ 一键「改派给…」按钮：要成员选择器与不隐式 @B 的帖子形态；人类今天可引用失败帖再 @ 另一成员。
- ❌ 取消帖上的「重试」按钮：取消文案本就不说可重试，客户端索引也只认 failed / unknown（`client/stream/activityModel.ts:84`）；保持。
- ❌ 统一「重试」按钮宿主（post 触发也挪到失败帖）：改现有界面，不在 issue #26 范围。
- ❌ F17 耗尽重放与 F18「无法确认」的回执：不经 turn-finished（`host/turns/index.ts:1430-1435`、`:1455-1458`）。
- ❌ 把 B 的最后步骤持久化以抗重启：违反 008「只在内存」（E-6）；回执体优雅降级。worker 卡步骤本就持久化，无需改。
- ❌ 「重试 B 即撤回回执」/「B 重试成功再通知 A」：人类卡已写「已通知 A」，人知情；接受 A 与 C 可能同时做事的残余。
- ❌ 清空时撤回已在派发者 FIFO 里、C2 之前预约的回执以外的东西：C2 已取消它们；C2–C5 之间预约的由投递守卫收（K11）；清空后多一条「已取消（history cleared）」帖接受。
- ❌ 预约失败的退避 / 定时重试（链 2 复用泵的 30/60/120 s × 5）：全局满 / B 不在房间时退避救不了，人类 @B 是后盾（与 K7 同口径）。
- ❌ 把 cli-acp 的错误 detail / stderr 尾 redact：整个后端的既有缺口（E-19），与卡和 DispatchDto 同等暴露，不在本设计修。
- ❌ 把 host/dispatch 的进度合流器拆到 `host/dispatch/progress.ts` 以回到 500 行上限：本设计只加 ≤ 15 行；拆分是独立任务（尚无 issue）。
- ⚠️ 派发者的回执回合失败后只有人类后盾（F12 / WF17）；A 侧最坏：只 @ 一位 39 条、@ 三位 819 条回执，A 的回执回合被重试还会再乘（K12）；重启后每个被中断的 worker 唤醒它的 bot 一次（WF6）；结算后、入队前崩溃回执丢失（WF15）；全局满 / 不在房间时派发者不知道（F7 / F8、WF10 / WF11）。

## 9. 用户的决定（已定，2026-12-21）

| # | 决定 | 落在哪里 |
|---|---|---|
| D1 | **失败反馈给直接派发者**：两条链同一原则——链 1 回执给交接邮件的 A，链 2 回执给派工记录的 botId（B）；每一层只对自己的直接下级负责，A 在结构上不可能收到 B 的 worker 回执。代价：A 不知道 B 的 worker 失败了，只能靠 B 的回复或人类告知——A 可能一直等 B，人类卡（worker 回执行）是唯一可见痕迹 | §2.2 N7 / N8、§4.2、DW1 / DW2 |
| D2 | **每次失败的结算都发回执**：链 1 id 带 attempts + 结算时刻（`turn:mail:<mailId>:failed:<attempts>:<settledAt>`），B 每封邮件至多投递 3 次（`turnAttemptsMax = 3`）→ A 至多 4 条（首次投递从未发生的 attempts 0 一条 + 1、2、3）；删除 `existing` 态与「已在此前收到」文案；同一次结算的 F17 重放 / 重复 turn-finished 因 attempts + settledAt 稳定而幂等，attempts 不动的两种结局（排队中被取消 / 投递前被移出房间）靠 settledAt 分开（实现更正：排队中被人类取消不经 turn-finished、无回执，settledAt 实际分开的是「重试后再次结算」——`DECISIONS.md` G-10）。派工没有原地重试，一派工一回执天然满足 | §2.2 N1、§4.1、K2、K7、F2 / F3 / F14 |
| D3 | **放大不设硬上限**：A 侧与 B→worker→B 侧都只写明白话上界 + 正文劝阻（「只 @ 一位成员」/「不要再派除非…」），不加 LIMITS 键 | §1 量化约束、§4.1、K12、DW9 |
| D4 | **派工链并入本设计**：worker 的每一种非成功结局（F12 超时、无回报 unknown、worker_done:failed、人类取消、重启后 unknown）→ B 的一条 `worker_failed` 回执；走直接唤醒而非工单事件泵（分歧八）；起不来的派工与结构性取消不发（DW3） | §4.2、§5.2、DW1–DW11 |
| 存储 | **批准**两个既有判别联合各加成员：`TurnTriggerRecordSchema`（`host/storage/records.ts:203-208`）与 `PostRecordSchema.notice`（`:174-177`）；不加表、不加字段、不改语义，旧行照旧解析（ADR-3） | §2.3、S1 |
| 暂停 | **已暂停的派发者仍收到回执**：与拒绝回执（`host/rooms/index.ts:269-275` 不查 pause）同一规则，两条链一致。代价：被暂停的 A / B 会因回执跑一个回合并可能 @ 醒别人 | K9、DW8、WF20 |

| 成功路径 | **只做失败**（2026-12-21 答）：无 item 的派工成功时 B 仍不被唤醒，成功路径一字不改；触发器名保持 `worker_failed` 与 `handoff_failed` 对称。代价：成功 / 失败两条结局对无 item 的派工不对称（失败叫醒 B、成功不叫），需要时另立设计把成功也走回执并关掉成功路径的工单邮件 | §4.2 ⑨、§8 |
