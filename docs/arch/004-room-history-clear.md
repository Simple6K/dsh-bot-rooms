# 设计 004 · 清空房间聊天记录（Orca 式清空点：不删帖、分割线折叠、本房间会话重置）

> 状态：**已实现**（2026-12-17；三份代码地图 + 三份独立设计 → 本文综合 → 完整性审查；§10 的十项用户决定全部落地）。实现中另定的细节（seq 在写链内读、遗忘代数守卫、名额二次唤醒、stream-json 按 abort 门控 init 帧、重试守卫的两处调用、侧栏页签自持确认层）见 `DECISIONS.md` Y 节；非真实测试计数以 `VERIFICATION.md` 为准；真机验收清单见 `VERIFICATION.md`「设计 004」。**2026-12-26 回写（#17）**：K7 / K10 / S4 / N2 / N4 的代价与守卫已改正，F8 / F12 / F16 补检测列，F13 / F15 与 §4.5「重试按钮」按 #2 的 `triggerSeq` 更新，补引用 × 清空点一行；本文件的 `路径:行号` 是 2026-12-17 的时点，以当前代码为准。
> 复用：设计 002 的 R3 / R3.5（先取消回合、再关会话，`host/rooms/index.ts:730-733`）、设计 003 的 N7 原语（`turns.forgetRoom` / `forgetSession`，`host/turns/index.ts:1022-1041`）。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | 像 Orca 那样「清空」一个房间的聊天记录：人看到一条分割线，bot 忘掉这段对话 |
| 📌 清空点 | 房间行上一个字段 `Room.clearPoint { seq, at }`：seq = 清空那一刻的 `lastSeq`。**不删任何帖子**，seq 继续编号 |
| ✂️ 分割线 | 客户端按 `clearPoint` 画「聊天记录已清空 · 时间」；其前的帖子折叠成一行「以上 N 条，点击展开」（N = `clearPoint.seq`） |
| 🤖 bot | 本房间全部 (bot, 房间) 会话关闭、存的 session id 忘掉；之后每轮补课只含清空点之后的行 |
| 🛑 先停 | 清空前自动取消本房间运行 / 排队中的回合 **和正在跑的 worker**（与删房间同法）；派工记录、工单、审批等待表不删 |
| 🚫 重试 | 清空点之前触发的回合 / 交接**不再允许重试**（`invalidRequest`）；引用清空前的 bot 回复照旧可以，被引全文随正文带回 |
| 🖱️ 入口 | 「设置」页签底部「清空聊天记录」→ 与「删除房间」同款的确认层 |
| ⚠️ 代价 | 无撤销；清空点只进 `RoomDto`（左栏没有「已清空」标记，「N 帖」仍计全量）；清空点之前的待处理卡默认在折叠区里 |

## 1. 背景与量化约束

**需求（用户 2026-12-15）**：按 Orca 的做法清空房间聊天记录——不删、加分割线、折叠、bot 上下文重置、补课只看分割线之后；工单 / 派工原地不动；入口在「设置」页签底部带确认层；运行中的回合先取消；seq 不重置；砍掉「真删」与「撤销」。

**现状证据**

| 事实 | 证据 |
|---|---|
| seq = `chunks.lastSeq(roomId) + 1`，在房间执行器内分配；I1「房间内严格单调、无空洞」 | `host/posts/index.ts:67`；`shared/protocol/dto.ts:143-144`；`001-architecture.md:289` |
| 工单提问卡、派工进度卡都是帖子；删帖会让卡不可答（删房间的 `cardsGone` 分支为此而写） | `host/rooms/index.ts:288-293`、`:331-337`、`:446-458` |
| 删房间的顺序 R1–R6：删行（提交点）→ `cancelRoom` → `forgetRoom` + 逐成员 `forgetSession` → `dispatch.cancelRoom` → 清审批等待表 → purge → finally 清内存 | `host/rooms/index.ts:721-763` |
| `cancelRoom` 直接 settle（不写帖），reason 写死 `'room removed'`；被中止的投递退出后仍走 `turn-finished`，房间在就补「X 的回合已取消（reason）」帖 | `host/turns/index.ts:782-787`、`:970-972`、`:613-616`；`host/rooms/index.ts:505-510` |
| `forgetRoom` / `forgetSession`：缓存会话经适配器 `disposeRoom` 关闭，再删 `backends` 行 `sessions[]` 条目；下一轮 `knownSession` 读不到 → 新会话 | `host/turns/index.ts:793-806`、`:1022-1041`；`host/index.ts:158-162`、`:175-177` |
| 迟到 open：`openSessionOnce` 在 `backend.open` 返回后无条件 `sessions.set`；会话 id 经 `onSession` 写回行——dsh-agent / cli-acp 在 open **内**写，stream-json 在投递期间首个 `system/init` 帧才写（open 返回时行里还没有条目）。删房间接受此竞态（D.4-⑥） | `host/turns/index.ts:487-513`；`host/index.ts:142-157`；`host/backends/dsh-agent/index.ts:268`；`host/backends/cli-acp/index.ts:692`；`host/backends/claude-stream-json/index.ts:1170-1178`；`DECISIONS.md:691` |
| `pump` 先把回合写进 `slots` 再 `deliver`；`deliver` 对 `undefined` 的会话直接返回，`slots.has(key)` 让该 (bot, 房间) 不再投递，直到重启 F17 回收 | `host/turns/index.ts:619-631`、`:574`、`:621` |
| `makeRoomForSession` 把在途 open 计入 `opening.size`；等待者只由 `releaseCapacity()` 唤醒（`forgetSession` / `freeSlot` 调它） | `host/turns/index.ts:428`、`:439-446`、`:1026` |
| `RecordTable.update(key, fn)` 接收函数；`withStorageRetry(thunk, retry)` 接收 thunk | `host/rooms/index.ts:653-659`、`:700-702`、`:710` |
| `groupWorkerApprovals` 对传入的全量帖分组，`nested` 里的帖不再作为独立行渲染；它的注释只兜「worker 卡未加载」 | `client/stream/Stream.tsx:52`、`:77`；`client/cards/workerApprovals.ts:8-9`、`:20-38` |
| bot 灯 `waiting` 由 `botWaits` 算：遍历**所有房间**缓存里的帖，按 `post.author.botId` 找 pending 审批 / open 提问卡（`selectPendingApprovals` 在生产代码里没有消费者） | `client/shell/botLight.ts:15-26`；`client/store/reducer.ts:359-362` |
| `selectRoom` 把 `room` 置为 undefined（RoomDto 随下一个快照到）；Stream 只凭 `state.posts.get(roomId)` 渲染 | `client/store/reducer.ts:338-340`；`client/stream/Stream.tsx:42` |
| `turn.retry` 对任何非 `done` 终态放行（含 cancelled）；界面 `failedTurnsOf` 只挑 failed / unknown | `host/turns/index.ts:937`；`client/stream/Stream.tsx:62` |
| `disposeRoom` 中止在途投递（`abort('session closed')`）并拆进程 | `host/backends/cli-acp/index.ts:759-764`；`host/backends/claude-stream-json/index.ts:1682-1688` |
| 补课唯一读口 `HistoryReader.recent`（组合根）：`posts.all(roomId)` 过滤非 bot 帖后取尾 40，**无 seq 过滤**；reserve / retry / rooms 的 post 快照都经 `snapshotOf` | `host/app/index.ts:139-151`；`host/turns/index.ts:223-231`、`:846`、`:940`；`host/rooms/index.ts:401-403`；`shared/protocol/limits.ts:12` |
| seen 规则：`findLastIndex` 找该 bot 最后一个非失败回合，从那以后取行 | `shared/domain/catchUp.ts:20-40` |
| 回合正文活读触发帖与被引帖（帖子在就在） | `host/turns/index.ts:241-257` |
| `RoomSummary → wire` 三处独立映射（HTTP dto、SSE、客户端 reducer）；`RoomDto` 只有 `roomToDto` 一处 | `host/api/dto.ts:46-65`；`host/api/subscribe.ts:68-80`；`client/store/reducer.ts:282-295` |
| 当前房间的 `RoomDto` 随 `kind='room'` 事件标脏重取；快照也带 | `client/store/reducer.ts:127-128`、`:323-327`；`host/api/service.ts:194` |
| 快照只带尾部 200；「加载更早」耗尽判据 `oldest <= 1` / `posts[0].seq > 1` | `host/api/service.ts:195`、`:214`；`shared/protocol/constants.ts:34`；`client/stream/Stream.tsx:73` |
| `scrollToPost` 是 DOM 属性扫描，50 轮 × 20ms；目标不在 DOM → toast | `client/stream/scroll.ts:8-31`；`client/stream/Stream.tsx:169-171`；`client/tabs/ItemsTab.tsx:49-51` |
| `replyOf` 启动重建与扫卡全量扫帖；`handoffEval` 缺回帖抛 InternalError | `host/rooms/index.ts:774-796`、`:519-521` |
| 确认层 `.br-confirm` 以 `.br-root` 为定位上下文盖住整个面板；删房间的层提升到 Shell 渲染 | `client/styles.css:294`；`client/shell/Shell.tsx:49-50`、`:111-119`、`:184-194` |

**量化约束**

| 项 | 值 | 来源 |
|---|---|---|
| 补课窗口 / 预算 | 清空点之后的非 bot 帖取尾 40；24000 字符 | `shared/protocol/limits.ts:12`、`:11` |
| 折叠区大小 | 渲染的是已加载的部分（尾部 200 + 「加载更早」翻进来的页）；**N = `clearPoint.seq`**（I1 无空洞，清空点之前的帖数恰等于它，与已加载多少无关） | `shared/protocol/constants.ts:34`；`client/store/controller.ts:135-139`；`shared/protocol/dto.ts:143-144` |
| 命令幂等 | 同 commandId 重放返回旧结果；每次点击新铸 id | `host/api/service.ts:160-181`；`client/store/controller.ts:161-165` |
| 被中止投递不退出时卡片的挂起上限 | `turnRunMaxMs` 30 分钟（既有，与删房间相同） | `shared/protocol/limits.ts:44`；`host/turns/index.ts:731-738` |

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **清空点** `Room.clearPoint?: { seq, at }` | 房间级。`seq` = 清空命令提交时该房间的 `lastSeq`（空房为 0），`at` = 提交时刻 ms。只保留最新一个；再次清空即前移 |
| **折叠区** | 已加载帖子里 `seq <= clearPoint.seq` 的部分；纯客户端视图状态 |
| **会话重置** | 该房间每个成员的 (bot, 房间) 会话关闭 + `backends` 行内条目删除（设计 003 N7） |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | 清空不删任何记录（帖子 / 回合 / 工单 / 邮件 / 派工 / 设置 / 成员 / SOUL·MEMORY）；I1 的 seq 连续性保持。016 D18 的占位工单也保留，清空不会取消它 | app 测试：清空前后 `posts.all` 长度、items / dispatches / turns 行数不变，下一帖 seq = 清空点 + 1 |
| N2 | 清空点提交之后 reserve / retry 的回合，`context` 只含 `seq > clearPoint.seq` 的行（seen 自然为 -1） | `tests/app/clear-history.test.ts`（「a post after the point reserves a turn whose catch-up holds nothing from before it」「quoting a pre-clear bot reply … the catch-up holds only the post-clear lines」「a bot with no reply after the point gets every line after it」）；`tests/domain/catch-up.test.ts` 那一条只是形状示意、去掉过滤不会红（S4） |
| N3 | 清空命令返回后，本房间每个成员的会话已关、行内条目已删；下一轮 open 不带旧 session id——**包括清空时仍在 `backend.open` 里的那个**（§4.2；stream-json 的「行内条目」依赖「被 abort 的投递不吐 init 帧」，见 §4.2） | `tests/turns/remove-room-bot.test.ts` 旁新增用例；`tests/backends` 一条 |
| N4 | 清空前后按 id 找帖的路径（审批 / 提问 / 派工卡 patch、引用、交接、重试）全部照常 | 具名守卫：`tests/app/clear-history.test.ts` 的「replyOf survives the clear …」（交接评估在清空后照跑）、「quoting a pre-clear bot reply …」（引用）、「F13: retry of a turn triggered before the point …」（重试守卫）；审批 / 提问卡按 id patch 由 `tests/app/clear-history.test.ts` 第一条（清空后卡仍可答）与 `tests/app/approval-*.test.ts` 的按 id 路径覆盖——原文「既有测试不动即证」无具名，作废 |
| N5 | 折叠只是渲染：`seq <= clearPoint.seq` 默认不渲染，展开后原样渲染；不影响任何计数、分页、补课 | `tests/client-infra/fold.test.ts` |

### 2.3 模型分类

| 模型 | 变化 |
|---|---|
| 协议（L0） | **加法**：`RoomDtoSchema.clearPoint?`；新命令 `room.clearHistory`（→ `{type:'void'}`）。`RoomSummaryDtoSchema`、`SystemNoticeDtoSchema`、错误码**不变** |
| 领域（L1） | **加法**：`Room.clearPoint?`（照 `memberPermissions?` 的 optional 写法，`shared/domain/types.ts:69`） |
| 持久化（L2） | **加法**：`RoomRecordSchema.clearPoint: z.object({ seq, at }).optional()`（ADR-3）；`toRoom` 靠 `...record` 透传，不必改（`host/storage/records.ts:399-402`）；`spec.ts` / `storage/index.ts` 零改动 |
| 视图 | 分割线 + 折叠行（Stream）；「设置」页签底部一段；Shell 第二个确认层 |

## 3. 边界与接口契约

依赖方向不变。只改契约：

| 接口 | 现在 | 改为 |
|---|---|---|
| `Room` / `RoomRecordSchema` / `RoomDtoSchema` | 无清空点 | 各加 `clearPoint?: { seq: number; at: number }`（seq 非负整数、at 为 ms） |
| `roomToDto`（`host/api/dto.ts:46-55`） | — | 条件展开 `clearPoint`（与 `defaultWorkingDir` 同写法）。`summaryToDto` / `subscribe.ts` / 客户端 `summaryOf` **不动** |
| `shared/protocol/commands.ts` | — | `ClearRoomHistoryCommandSchema = envelope('room.clearHistory', { roomId: id })`，挂进 `CommandDtoSchema`（`:169-176`）；注释同 `room.remove`：「不进执行器，API 直调 Facade」 |
| `RoomsFacade`（`host/facade.ts:94-146`，冻结） | — | `clearHistory(roomId): Promise<void>`：取消并结算本房全部 live 回合为 `cancelled('history cleared')`、关闭并忘掉每个成员在本房的会话、写清空点（提交点）；帖子 / 工单 / 派工 / 设置不动；抛 RoomNotFound；按 commandId 幂等（F22） |
| `TurnsModule.cancelRoom`（模块内部，非冻结） | `cancelRoom(roomId)`，reason 写死 | `cancelRoom(roomId, reason = 'room removed')`；`RoomServices`（`host/rooms/index.ts:26`）同步签名 |
| `turns` 内部 | — | 每个会话键一个「遗忘代数」`forgotten: Map<key, number>`（§4.2）；`forgetSession` / `forgetRoom` 各 +1 |
| `HistoryReader.recent` 实现（`host/app/index.ts:139-151`，端口签名不变） | 无过滤 | 先按房间清空点过滤 `seq > clearPoint.seq`，再取尾 limit |
| 客户端 `ClientState` | — | `expandedClears: ReadonlyMap<roomId, { seq: number; expanded: boolean }>`（按房间缓存最近一次收到的清空点，`state.room` 为 undefined 时兜底）；reducer `expandClear`；controller `expandClear` / `expandClearPost` / `clearHistory` |

下游代价：冻结契约四处加法（`shared/domain/types.ts`、`shared/protocol/dto.ts`、`shared/protocol/commands.ts`、`host/facade.ts`）登记进 `CONTRACT-CHANGE-REQUESTS.md`；`tests/storage/domain-spec.test.ts:49-53` 的 `deepEqual` 因 optional 写法**不必改**，但要加「旧行无 clearPoint 可解析」断言。

## 4. 数据流

### 4.1 命令 `room.clearHistory`（C1–C7）

```
C1 requireRoom(roomId)                                  缺失 → RoomNotFound 404
C2 await turns.cancelRoom(roomId, 'history cleared')   dropQueued → abort 已投递 → 逐个 settle(cancelled)
C3 await turns.forgetRoom(roomId)                      缓存会话 disposeRoom；删 backends 行 sessions[] 该房间项
   （设计 011 修订，§4.4：disposeRoom 连分叉一起关；条目带 worktreePath 时，行写成功之后再 git worktree remove 该目录——目录删、分支留；失败只记 session.worktreeRemoveFailed。C2 的 cancelRoom 同样结算该房间的分叉回合）
   for botId of memberIds: await turns.forgetSession(botId, roomId)   兜住「行里有、缓存里没有」；行写失败按存储预算重试后**抛出**（#7，2026-12-21）
C3.5 await svc.dispatch.cancelRoom(roomId)              正在跑的 worker 取消、其审批卡 cancelled（删房间 R4 同法）；派工记录不删
C4 seq 不在链外读：在 C5 的写链内取 storage.posts.lastSeq(roomId)   清空不走执行器，C2–C5 之间执行器仍可落帖
C5 await withStorageRetry(() => table.update(roomId, (current) =>
       ({ ...current, clearPoint: { seq: storage.posts.lastSeq(roomId), at: now() } })), retry)   ★ 提交点（与 setReplyMode 同形，host/rooms/index.ts:700-702）
C6 log('room.historyCleared', { roomId, seq })；publish(roomId)
不调：各 purgeOrphans、posts.removeRoom、审批等待表的 take、R6 的任何内存清理（帖子 / 工单 / 派工记录都在）
```

- C2 → C3 的次序照抄 `remove`（`host/rooms/index.ts:730-733`）与 `removeMember`（`:690`）：先取消再关会话。**不清** `replyOf` / `questionCards` / 审批等待表 / `executors` / `index` / `lastRead`：房间与帖子都在，清了会让重启后的 `handoffEval` 抛 InternalError（`:519-521`）。
- 被中止的投递退出后：`turn-finished` → `turnFinished`（`:465-511`）→ `settle` 幂等 → `cancelApprovalCardsOf(…, false)` 真实 patch 卡为 cancelled → 落「X 的回合已取消（history cleared）」。这条帖落在分割线哪一侧取决于它在提交点（C5）之前 / 之后落地：之前折叠、之后可见（F3）。seq 在写链内读，所以不存在「提交点之前落地却在分割线下方」的帖；代价是 C2–C5 之间落地的「已取消」帖默认折叠，接受。
- C5 的 rooms 行写 → `domain/changed` → `{kind:'room'}` 事件；`publish` → `rooms.subscribe` 再推 summary（`host/api/subscribe.ts:98-110`）。客户端 reducer 对当前房间标脏 `room:<id>`（`reducer.ts:127-128`）→ controller flush → `/resource?kind=room` → `state.room.clearPoint`（`:323-327`）→ Stream 重渲染出分割线。
- 幂等：`dispatch` 查 commands 表 / inFlight（`service.ts:160-181`）；客户端每次 send 新铸 commandId（`controller.ts:161-165`），所以「再清一次」是真执行（清空点前移），无撤销。

### 4.2 迟到 open 的守卫（N3）

C3 只能关**已缓存**的会话；正在 `backend.open` 里的那个（起进程要几秒）回来后会 `sessions.set` 并经 `onSession` 把续上的旧 session id 写回行（`host/turns/index.ts:499-502`；`host/index.ts:142-157`）。删房间接受它（D.4-⑥，孤儿靠闲置关闭 / 启动清孤儿），清空不能：房间在、下一轮就 `--resume` 用户刚要求忘掉的上下文，而且这个会话会一直被复用。

三种适配器写回行内条目的时机不同：dsh-agent（`host/backends/dsh-agent/index.ts:268`）与 cli-acp（`host/backends/cli-acp/index.ts:692`）在 open **内**写，守卫关掉会话后再 `forgetStored` 一次就能删掉；stream-json 的 session id 在**投递期间**首个 `system/init` 帧才经 `onSession` 写回（`host/backends/claude-stream-json/index.ts:1170-1178`），open 返回时行里还没有条目，守卫的 `forgetStored` 对它是空操作——N3 对它依赖「被 abort 的投递不再吐 init 帧」：读循环见 `state.result !== undefined` 即退出（`:1158`），`onAbort` 拆进程（`:1134-1140`）；S2 用一条后端用例把这个假设钉住。

做法：turns 维护 `forgotten: Map<sessionKey, number>`；`forgetSession` / `forgetRoom` 对该键 +1；`openSessionOnce` 在每次 `backend.open` 之前记下代数，返回后若代数变了 → ① 经 `closeThrough` 关掉刚出现的会话，② `forgetStored` 再删一次行内条目，③ **`releaseCapacity()`**（`forgetSession` 的那次 release（`:1026`）发生在该 open 仍计入 `opening.size` 时（`:428`），被唤醒的等待者会再等一次，真正腾出的名额没有人唤醒），④ 再看 `recordOf(operationId)?.state`：**仍是 `reserved`**（回合在 C2 之后才 reserve，没被结算）→ 以新代数再 open 一次（循环，直到代数不变）并照常投递；**不再 reserved**（已被 C2 结算）→ 返回 `undefined`，`deliver` 在 `:574` 直接返回，等在 `opening` 上的下一轮自己开新会话（`:480-483`）。不能一律返回 `undefined`：`pump` 已把这条回合写进 `slots`（`:630`），没人再 settle / `freeSlot`，`:621 if (slots.has(key)) return` 让该 (bot, 房间) 从此不再投递，直到重启 F17 才回收。重试循环（`:503-511`）每轮 sleep 之后、起进程之前先查代数，变了就不再重试（落入守卫分支）。代数而非布尔标记：不存在「设了标记却没人消费」的残留。

### 4.3 补课门控（N2）

`snapshotOf` 是 reserve（`:846`）/ retry（`:940`）/ rooms `postCommand`（`:403`）共用的唯一快照入口，全部经 `history.recent`。在组合根实现处：

```ts
const clearPoint = storage.rooms.get(roomId)?.clearPoint
storage.posts.all(roomId).filter((post) => post.author.kind !== 'bot' && (clearPoint === undefined || post.seq > clearPoint.seq)).slice(-limit)
```

过滤后窗口内 seen = -1 → 清空点之后的全部行进补课。`completed` 以窗口内帖的 turnOpId 为键（`:152-158`），窗口已截则自动收敛，不改。运行中回合已冻结的 `context`（I4）无法追溯清除——这正是 C2 先取消的原因。门控读的是写链外的 `storage.rooms.get(roomId)?.clearPoint`：C3–C5 之间 reserve 的回合快照仍是旧的（无清空点）、会话却是新的——「新会话跑一次旧补课」，亚秒窗口，接受（F12）；C5 之后的全部走门控。

### 4.4 失效协议（显式）

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| `turns.sessions` 里本房间的会话 | `clearHistory` C3；适配器闲置关闭 30 分钟 | 命令 / 适配器计时器 |
| `backends` 行 `sessions[]` 该房间项 | C3 的 `forgetStored`；迟到 open 被守卫关掉后再 `forgetStored` 一次（stream-json 为空操作，§4.2） | turns |
| 回合 `context`（冻结） | 不失效；靠 C2 先结算，清空点之后 reserve 的才受门控 | turns |
| `state.room.clearPoint` | rooms 行写 → `kind='room'` 事件 → `/resource?kind=room`；断线由 `/state` 快照兜底（`service.ts:194`）；**每个带 `clearPoint` 的 `RoomDto` 同时记进 `expandedClears[roomId].seq`**，`selectRoom` 把 `room` 置 undefined 的那一帧（`reducer.ts:338-340`）与 `/state` 到达前都靠它折叠 | reducer / controller |
| `expandedClears[roomId]` `{ seq, expanded }` | 收到的 `clearPoint.seq` 与缓存不等即视为未展开（再次清空自动回到折叠）；`dropRoom` 时删 | reducer |

隐式失效：没有新增。

### 4.5 界面

```
┌ 设置 ─────────────────────────────┐        消息流（默认）                 展开后
│ … 工作目录 / 成员 …                │   ┌──────────────────────┐    ┌──────────────────────┐
│ 🧹 聊天记录                       │   │ [加载更早]（仅无折叠）│    │ [加载更早]            │
│   [ 清空聊天记录 ]                 │   │ 以上 12 条，点击展开  │    │ …旧帖…                │
│   之前的消息会折叠；机器人将忘记   │   │ ── 聊天记录已清空 · ──│    │ ── 聊天记录已清空 · ──│
│   本房间的这段对话。               │   │ …新帖…                │    │ …新帖…                │
└───────────────────────────────────┘   └──────────────────────┘    └──────────────────────┘
```

| 规则 | 说明 |
|---|---|
| 折叠 / 分割线 | 纯函数 `client/stream/fold.ts`：`(posts, clearPoint, expanded)` → `{ visible, folded, pending }`；`visible` = 展开后实际渲染的帖（折叠时去掉 `seq <= clearPoint.seq` 的），`folded` = 被去掉的帖数，`pending` = 其中 `card.state` 为 `pending` / `open` 的张数 **+ worker 卡在折叠区、自身在分割线之后而退回顶层的审批卡**（下「worker 审批嵌套」行）。折叠行文案：N = `clearPoint.seq`（I1 无空洞，不是已加载数——否则 1000 帖的房间会显示「以上 200 条」）；已加载的折叠帖 < N 时加一句「展开后还需加载更早」；带 pending 时为「以上 N 条（含 M 张待处理卡片），点击展开」 |
| 收起 | 2026-12-17 验收反馈「展开后不能缩回去」加回：展开后分割线右侧「收起」，点击把 `expandedClears[roomId]` 置回折叠（`collapseClear`，`expandClear` 的镜像；`DECISIONS.md` Y 补） |
| 「加载更早」 | 已有折叠时不渲染（折叠行是唯一入口）；展开后照旧 `posts[0].seq > 1` 出现（`Stream.tsx:73`）。**清空点在已加载窗口之下**（如 1000 帖、快照只带 801–1000、`clearPoint.seq = 100`）时没有折叠、按钮照常渲染；翻进来的旧帖落入折叠区后才画分割线（否则点一下整页被折叠，界面像「什么都没发生」） |
| 分割线 | `clearPoint !== undefined` 且 `visible` 里有 `seq <= clearPoint.seq` 的帖时，在切点渲染 `<li class="br-divider">`；时间 `new Date(at).toLocaleString()`。`state.room` 为 undefined 时（切房间那一帧、`/state` 未到）用 `expandedClears[roomId].seq` 推导（§4.4） |
| 跳转配合 | `QuoteBlock.jump`（`Stream.tsx:169-171`）与 ItemsTab「在消息流作答」（`:49-51`）先 `store.expandClearPost(roomId, postId)`（目标 `seq <= clearPoint.seq` 才展开）再 `scrollToPost`——其 50 轮 × 20ms 的轮询足够等到重渲染；目标未加载仍是现有 toast |
| worker 审批分组 | F7 在清空时停掉 worker，所以不存在「worker 卡在折叠区、审批卡在分割线下方」的拆开情形；`groupWorkerApprovals` 的输入改为 `fold` 的 `visible`（`Stream.tsx:52` 的 `useMemo` 改依赖它）即可：折叠区里的 worker 卡及其审批卡一起不渲染、计入 M；展开后恢复嵌套 |
| 重试按钮 | 清空点之前触发的回合（帖子的 `turns[].state` 为 failed / unknown / cancelled）不渲染「重试」/「重试交接」按钮（host 也拒绝，F13）。**判定口径（#2，2026-12-25）**：回复帖按帖自身 seq（它就是触发帖）；系统通知帖按主机在 DTO 上给出的 `triggerSeq`（触发帖 seq，`turns.triggerSeqOf`），通知帖自身总落在清空点之后，按它判会误显按钮并被主机 `invalidRequest` 拒绝——原文「按通知帖 seq」作废；无 `triggerSeq`（唤醒 / 旧主机）退回通知帖 seq。引用按钮照旧 |
| 引用 × 清空点 | 引用清空点之前的 bot 回复 / 回合通知 / 人自己的消息照旧：以清空之后的新帖唤醒 bot，正文带被引全文，**不触 F13**（`rooms.quoteOf` 按 id 取帖，不查 seq；F14）——与「清空前的回合不可重试」是两回事 |
| 入口 | `MembersTab` 的 `br-tab__body` 末尾新段 `br-set`：标题「聊天记录」+ 红色小按钮 + 一句说明；回调 `onClearHistory(roomId, name)` |
| 确认层 | Shell 持 `clearTarget` / `clearBusy`，在删房间的 `ConfirmDialog` 旁渲染第二个（标题「清空房间「{name}」的聊天记录？」、正文说明「折叠不删除 / 上下文重置 / 不能撤销」、红色「清空」）；`targetGone` 的 effect 同样关闭它 |

## 5. 失败路径

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| F1 | 房间不存在（别处已删） | C1 → RoomNotFound 404；C5 之前再查一次（C2–C3.5 都要 await，期间别处 `remove` 掉了房间的话，不查写链会以 InternalError 500 失败） | 客户端 `clearHistory` 吞 404 并 `dropRoom`（同 `removeRoom`，`controller.ts:171-187`），不 toast | 无 |
| F2 | 重复点击 / 断线重放同 commandId | `commands.lookup` / inFlight 命中 | 返回首次的 void，不二次取消 | 无 |
| F3 | 有运行 / 排队中的回合 | C2 | 自动取消并结算 `cancelled('history cleared')`，不询问；其审批 / 提问 resolver 由 `settle` 解析为 cancelled；卡由迟到的 `turn-finished` patch；「已取消」帖落在分割线任一侧（提交点之前落地折叠、之后可见；seq 在写链内读，§4.1）——接受 | 无 |
| F4 | 适配器被 abort 后迟迟不退出 | D-8 既有 | 记录已 cancelled；槽位留到投递退出；卡最长挂 30 分钟才变 cancelled（与删房间相同） | 自动 |
| F5 | 适配器被 abort 后仍返回了正文 | `turnFinished` 的 output 分支不看终态（`rooms:484-491`） | 记录保持 cancelled，但一条回复帖落在分割线下方可见。既有用户取消也如此，接受 | 无 |
| F6 | 清空撞上正在进行的 `backend.open` | §4.2 代数变了 | 迟到的会话被关、不缓存、行内条目再删一次、名额放回；回合已被 C2 结算 → 等它的下一轮自己开新会话；回合仍是 reserved（C2 之后才 reserve）→ 以新代数重开并照常投递，**绝不卡在 `slots` 里** | 自动 |
| F7 | 清空时有 running 的派工 worker | C3.5 | **取消**（用户决定，与删房间 R4 同法）：worker 会话取消、其审批卡由 `dispatch.cancelRoom` 结为 cancelled、进度卡落终态；派工记录不删，卡在折叠区里（展开可见） | 无 |
| F8 | 清空点之前有待决的 worker 审批卡 / open 提问卡 | `fold.visible` 过滤后仍待决的卡（折叠行「含 M 张待处理卡片」的 M）；`botWaits` 扫缓存帖 | 留在折叠区、状态不变、仍可答（按 id patch）；折叠行标注「含 M 张待处理卡片」；bot 灯仍亮 waiting（`botWaits` 扫缓存，`client/shell/botLight.ts:15-26`——它跨房间扫所有缓存帖，另一房间被清空后折叠的待决卡也会让灯亮） | 用户展开 |
| F9 | C2 / C3 抛错（存储不可用） | 503 | 清空点未写（提交点在 C5），对用户而言房间未变；部分回合已结算 cancelled。**C3 的行写**（删 `backends` 行 `sessions[]` 条目）同样按存储预算重试后抛出（#7）：以前只记日志，残留的 id 会让下一轮 `--resume` 旧上下文，启动清孤儿也不清它（它只清房间没了 / 非成员的条目）；`room.remove` 里同一处仍只记日志，由启动清孤儿收（房间已不在） | 用户重试 |
| F10 | C5 写失败（重试 3 次后） | `withStorageRetry` 抛 | 回合已取消、会话已关、无清空点：bot 下一轮新会话但补课仍含旧历史，直到再点一次 | 用户再点 |
| F11 | 命令在 C5 之前 / 之后崩溃 | 重启 | 之前：回合已 cancelled、行内条目已删、无清空点 → 再点一次即完成。之后分两段：命令结果已落表 → 同 commandId 重放返回旧结果（`service.ts:163-164`）；C5 成功但 `commands.record`（`:171`）之前崩溃 → 重放会真执行 C1–C6，以**当时的** `lastSeq` 重算清空点并再次取消运行回合（期间若落了新帖，清空点前移到它们之上，而不是「重写同样的 seq」）——仅手工 / 脚本重放可达（客户端从不重放，`controller.ts:161`），接受。不留孤儿，启动清孤儿不涉及（房间行在，`host/app/index.ts:281-292` 不动） | 自动 / 再点 |
| F12 | 清空瞬间已有 `post` 命令在用户队列里、快照已取（`rooms/index.ts:403-431` 与直调 Facade 的 clear 并发） | `post` 的 reserve 相对 C2 的时序（`turns.reserve` 落在 `cancelRoom` 之前还是之后） | 按 reserve 落在哪一段：C2 之前 → 被 C2 取消（F3）；**C2–C3 之间** → 通常复用仍在缓存的旧会话（`turns:462-466`），被 C3 的 `disposeRoom` 中止 → 落一条「回合已取消（session closed）」帖（多在分割线下方）；没有缓存会话而 open 在途 → §4.2 守卫重开、照常投递（F6）；**C3–C5 之间** → 用清空前的补课在新会话里跑一次旧补课（见 §4.3 的窗口说明）。亚秒窗口，接受 | 无 |
| F13 | 清空后 `turn.retry` / `handoff.retry` 一条清空前触发的回合 | 触发帖 `seq <= clearPoint.seq`（handoff 看 `fromPostId` 的帖；`handoff_result` 看原回合） | **拒绝**（用户决定）：抛 `invalidRequest`，detail 为英文的 `<opId> was triggered before the room history was cleared`（与其它 host 错误 detail 同为英文；客户端经既有 `error.invalidRequest` toast「请求被拒绝：{detail}」，见 `DECISIONS.md` Y-8）；界面按 `triggerSeq` 不渲染这些帖的重试 / 重试交接按钮（#2，2026-12-25；此前按通知帖自身 seq，清空前触发的交接其通知帖落在点之后会误显按钮），所以正常走不到这条 toast；`cancelled` 的同样拒绝（API / CLI 不可绕过）。引用清空前的 bot 回复照旧（F14） | 用户重新 @ |
| F14 | 清空后引用一条清空前的 bot 回复 | `quoteOf` 按 id 取（`rooms:382-389`） | 成立；正文带被引全文（`turns:241-245`）。用户的显式动作，接受 | 无 |
| F15 | 交接跨清空点 | 目标回合被 C2 取消 | mail 停在 `sent` 未回答（与用户取消同款）；「重试交接」受 F13 守卫约束——来源帖在清空点之前的交接不再允许重试（界面按通知 DTO 的 `triggerSeq` 不渲染按钮，主机拒绝；#2） | 用户重新 @ |
| F16 | 折叠区超出尾部 200，或清空点在已加载窗口之下 | `clearPoint.seq` 与已加载窗口的关系（`posts[0].seq`）——计数 N 取 `clearPoint.seq`，与窗口无关 | N = `clearPoint.seq`（不是已加载数），文案注明「展开后还需加载更早」；展开后「加载更早」翻进来的继续折叠区语义不变；清空点在窗口之下时不画线、按钮照常，翻进来的页进入折叠区后再画线（§4.5）；耗尽判据不改 | 无 |
| F17 | SSE 丢事件 | 断线 | resync 快照 `/state?roomId=` 的 `room` 带 `clearPoint`；帖子未删，缓存照常合并 | 自动 |
| F18 | 之后删除该房间 | `remove` R2 删行 | 连同 `clearPoint` 一起删；无额外清理 | — |
| F19 | C3 逐成员 `forgetSession` 的 `backends` 行写失败（删 `sessions[]` 条目） | 行写按存储预算重试后仍失败 | **抛出**（#7，2026-12-21，`DECISIONS.md` Z-1）：清空命令在提交点 C5 之前就失败（503），不留半清空状态；原有三层吞错全部去掉，失败原文进日志；原文「失败只记日志」作废——残留 id 会让下一轮恢复旧上下文，启动清孤儿也不兜底 | 用户重试清空 |

队列 / 重试上限：无新增队列；C5 用既有 `withStorageRetry`。

## 6. 迁移

| 对象 | 做法 |
|---|---|
| 旧 rooms 行 | 无 `clearPoint` → 不折叠、补课不过滤；无需脚本 |
| 旧客户端收到新 `RoomDto` | zod object 默认剥离未知键；看不到分割线也不折叠，帖子全显示 |
| 文档 | `DECISIONS.md` 新节（实现决定 + 残余竞态 F5 / F12）；`CONTRACT-CHANGE-REQUESTS.md` 登记四处加法；`VERIFICATION.md`「设计 004」清单；`README.md` 一句 |

## 7. 权衡（每个决定带代价）

三份设计的分歧与取舍：**清空点落字段 + 虚拟分割线**（不是系统帖）——系统帖要跨域 / 存储 / DTO 三层加 `SystemNotice` 种类、要经执行器队列（`RoomQueueFull` 时「回合已取消、会话已忘、却没有分割线」）、要与迟到的取消通知抢次序、还会进补课与计数；字段方案一次持久写就是提交点，且只进 `RoomDto`，绕开 `RoomSummary` 三处映射漏字段的风险。**加迟到 open 守卫**（不是接受）——窗口不是亚秒（起进程要几秒），后果不是一次而是整个会话生命周期都续旧上下文，正中本特性的核心承诺。**确认层提升到 Shell**（不是 MembersTab 自持）——用户要「像删除房间」的层，且 `.br-confirm` 的定位上下文是 `.br-root`（`styles.css:294`）。**折叠行标注待处理卡**（不置顶）——置顶要把渲染拆成三段并处理 worker 分组，先看用户是否需要（§11-2）。

| # | 决定 | 收益 | 下游代价 |
|---|---|---|---|
| K1 | 清空点 = `Room.clearPoint { seq, at }`；分隔线是客户端虚拟行 | 零 host 写帖、零队列竞态；提交点是一次 `withStorageRetry` 写；`postCount` / `unread` 连 +1 都没有 | 冻结契约三处加法（域 / DTO / Facade）要登记；旧客户端看不到分割线；分割线到达依赖 `kind='room'` 重取（毫秒级，无中间态） |
| K2 | 新命令 `room.clearHistory` → void，直调 Facade | F22 幂等现成；与 `room.remove` / `setDefaultWorkingDir` 同形（`service.ts:91-101`） | `commands.ts` 联合 + `service.ts` case + Facade 方法；无撤销，确认层是唯一防线 |
| K3 | 顺序 C1–C6（seq 在 C5 写链内读）；不调 `dispatch.cancelRoom`、不 purge、不清内存 | 复用 002 R3 / R3.5 与 003 N7，编排放 `rooms` 模块；工单 / 派工 / 卡片原地有效 | `cancelRoom` 加 reason 参数（模块内部）；C2 之后失败 = 回合白取消（同 002 §8）；「已取消」帖落在分割线任一侧（F3） |
| K4 | 迟到 open 守卫（遗忘代数 + `releaseCapacity` + 仍 reserved 则重开） | N3 对在途 open 也成立；`removeMember` / `remove` 同受益；不会把一条 reserved 回合卡死在 `slots` 里 | turns 多一张小 Map + `openSessionOnce` 一个分支（关会话、`forgetStored`、放名额、按 `recordOf(...).state` 决定重开或返回）；重试循环每轮先查代数；`tests/turns/session-cap.test.ts`、`remove-room-bot.test.ts` 要全过并各加一条；stream-json 的行内条目靠「abort 后无 init 帧」这一假设（S2 钉住） |
| K5 | 补课门控只在 `history.recent` | 一处覆盖 reserve / retry / post 快照；seen 自然 -1；不动域函数 | 清空后前几轮补课更短；`turn.retry` 清空前回合得混合上下文（§11-1）；引用清空前回复仍带全文 |
| K6 | `clearPoint` 只进 `RoomDto` | 不碰 `RoomSummary` 的三处映射；流只渲染当前房间，`state.room` 已有 | 左栏没有「已清空」标记；「N 帖」继续计全量；非当前房间被清空要切过去才看得到。**另一个代价**：`selectRoom` 把 `room` 置为 undefined（`reducer.ts:338-340`）而 Stream 只凭 `state.posts.get(roomId)` 渲染（`Stream.tsx:42`）——切回一个已清空的房间时，`/state` 落地前的那一帧缓存里的清空前帖会**不折叠**地全部闪现再折回去；所以客户端要按房间缓存「最近一次 `clearPoint.seq`」（K7 的 Map），`state.room` 为 undefined 时用它推导折叠 |
| K7 | 折叠是派生状态；展开记号在 store、按清空点 seq 匹配 | `QuoteBlock` / `ItemsTab` 能触发展开；再次清空自动回到折叠；不持久；按房间缓存的 seq 兜住 K6 那一帧 | `ClientState` 多一个 Map（值 `{ seq, expanded }`）、reducer / controller 各两个方法、`fold.ts` 一个纯函数（多返回 `visible`）；「重新收起」原砍掉，2026-12-17 验收反馈加回（§9、§4.5「收起」）——代价是 store 多一个 `collapseClear`（`expandClear` 的镜像） |
| K8 | 确认层在 Shell；runner `runClearHistory` 复用 `remove` 的「404 即已消失」 | 盖住整个面板，与删除一致 | Shell 多一组 state 与一个层；`MembersTab` 多一个 prop；`client/panel/remove.ts` 旁多一个 runner |
| K9 | 分页 / 计数 / 耗尽判据全不动 | `posts-chunks` 零改动；I1 保持 | 一旦将来做「真删清空点之前」，`service.ts:214` 与 `Stream.tsx:73` 必须改成 ≤ 清空点 |

### 7.1 ⚖️ 三轴权衡矩阵（001 §6.2 的先例；#25 补）

| 决策 | 性能 | 可用性 | 可演进性 |
|---|---|---|---|
| 清空点落字段 + 虚拟分割线（不删、不写帖） | 高：一次写 | 高：无 undo 风险（什么都没删） | 中：将来「真删」要改分页与计数 |
| 先取消再忘会话（提交点在前） | 高 | 高：半清空由遗忘代数与清孤儿兜住 | 高：复用 002 / 003 原语 |
| 折叠为派生状态、展开记号在 store | 高：不持久、不写 | 中：刷新后回到折叠（用户接受） | 高：渲染层自由换 |
| 补课门控只在 `history.recent` | 高：一处 | 中：清空后前几轮补课更短 | 高：域函数不动 |
| K10 | 不做撤销、不做 bot 正文里的「历史已清空」说明 | 零代码（§11-3 的落点即「—」） | 代价：清空后问 bot「刚才那个」它不知道——这正是「忘记」的语义，且**只对会话上下文成立**：bot 有真实 shell、帖子是磁盘文件，它能自己翻到（用户 2026-12-18 实测）；不加说明是用户决定 10 |

## 8. 垂直切片（每片可独立验证）

| 片 | 内容 | 验证 |
|---|---|---|
| S1 | 字段全链路：`Room.clearPoint?`、`RoomRecordSchema`、`RoomDtoSchema` + `roomToDto`、`ClearRoomHistoryCommandSchema`、`RoomsFacade.clearHistory` 签名；`CONTRACT-CHANGE-REQUESTS.md` 登记 | `tests/storage/domain-spec.test.ts` 加「旧行无 clearPoint 可解析」；`tests/protocol/commands-dto.test.ts` 加命令 schema；`tests/api/routes.test.ts` 的 `/state` 带 `clearPoint`；typecheck |
| S2 | turns 原语：`cancelRoom(roomId, reason?)`；遗忘代数守卫（关会话 + `forgetStored` + `releaseCapacity` + 仍 reserved 则重开） | `tests/turns/remove-room-bot.test.ts` 加「forgetRoom during the open: the late session is closed, never cached, its row entry leaves again」「cancelRoom with a reason settles with that reason」「a turn reserved between cancelRoom and forgetSession whose open is in flight is delivered on a fresh session, never wedged (its slot is freed when it ends)」「a woken capacity waiter is woken again after the late open is closed」；`tests/backends/claude-stream-json` 加「an init frame arriving after abort does not write the row」；变异：去掉守卫 → 用例失败；去掉重开分支 → 「never wedged」失败 |
| S3 | 编排 + 命令：`rooms.clearHistory` C1–C6（含 C3.5 `dispatch.cancelRoom`）、`service.ts` case、`turn.retry` / `handoff.retry` 对清空前回合的拒绝守卫（failed **与** cancelled 都拒） | 新 `tests/app/clear-history.test.ts`（照 `tests/app/room-sessions.test.ts` 的 ScriptedBackend、`tests/dispatch/helpers.ts` 的 FakeWorkers）：有 delivered 回合 → cancelled 且 reason；running 的 worker 被取消、其审批卡 cancelled、派工记录仍在；每个成员 (bot, 房间) 会话 dispose、行内条目消失、下一轮 open 无 resume id；帖子数 / items / dispatches / turns 行数不变；新帖 seq = 清空点 + 1；再次清空前移；`replyOf` 仍在（旧 done 回合 handoff-eval 不抛）；清空前的 failed / cancelled 回合 `retry` → `invalidRequest`，清空后的照常。新 `tests/api/clear-history.test.ts`（照 `tests/api/remove.test.ts`：void、F22 重放、404）。变异：调换 C2 / C3 → 失败；去掉 retry 守卫 → 失败 |
| S4 | 补课门控：`history.recent` 过滤 | `tests/app/clear-history.test.ts` 加「清空后新帖的回合 context 只含清空点之后的行」「引用清空前的 bot 回复：正文带被引全文，补课仍只含之后」；`tests/domain/catch-up.test.ts` 加「no reply after the clear point → every line after it」。变异：去掉过滤 → **`tests/app/clear-history.test.ts` 红**（`catch-up.test.ts` 那条只是示意、不会红——`VERIFICATION.md`「设计 004」已承认；原文笼统写「失败」指错了测试） |
| S5 | 客户端 store：`expandedClears`（`{ seq, expanded }`）、`expandClear`、controller 三方法；`client/stream/fold.ts` | `tests/client-infra/fold.test.ts`（折叠 / 展开 / pending 计数 / 无清空点 / 清空点在窗口外：不画线、N 仍 = seq）；`store-reducer.test.ts`（同 seq 同引用、新 seq 替换、`dropRoom` 清掉、**切回已清空房间而 `room` 为 undefined 时仍按缓存的 seq 折叠**）；`remove.test.ts` 旁 `runClearHistory` 三条（成功 / 404 静默 / 拒绝） |
| S6 | 界面：Stream 分割线 + 折叠行 + 「加载更早」条件；`groupWorkerApprovals` 改吃 `fold.visible`；清空点之前的帖子不渲染重试 / 重试交接按钮（系统通知帖按 #2 的 `triggerSeq` 判）；QuoteBlock / ItemsTab 先展开再跳；MembersTab 按钮段；Shell 确认层；locale zh / en；`.br-divider` / `.br-fold` | `tests/client-infra/fold.test.ts` 加「worker 卡 `seq <= clearPoint`、审批卡 `seq > clearPoint` → 审批卡在 `visible` 里、不在 `nested`、计入 M」；`tests/client-infra/locale.test.ts` parity 自动 + 照 `:27-41` 加一条「清空文案」专项断言；界面列入 `VERIFICATION.md` 待真机 |
| S7 | 文档：`DECISIONS.md` 新节、`VERIFICATION.md` 清单、`README.md` 一句 | — |

顺序：S1 → S2 → S3 → S4 → S5 → S6 → S7。S3 是最大的一片。

## 9. 砍掉 / 已知限制

- ❌ 「真正删除清空点之前的帖子」、撤销 / 回收站（用户已砍）。
- ❌ 分割线落成系统帖（新 `SystemNotice` 种类 `history-cleared`）——虚拟行已满足。
- ❌ `RoomSummaryDto` / 左栏「已清空」标记；按清空点重算 `postCount` / `unread`。
- ❌ 取消派工（`dispatch.cancelRoom`）、取消工单提问卡、清 `replyOf` / `questionCards` / 审批等待表。
- ❌ 待处理卡置顶不折叠（先靠折叠行标注，§11-2）。
- ✅ 「收起」（2026-12-17 用户验收反馈加回）：展开后分割线右侧出现「收起」，点击重新折叠；`collapseClear` 是 `expandClear` 的镜像。
- ❌ 展开状态持久化、多条分割线（只认最新清空点）。
- ❌ `revealPost` 的自动翻页循环（目标未加载仍是现有 toast）。
- ✅ `turn.retry` / `handoff.retry` 对清空前回合的拒绝守卫（用户决定，F13）。
- ❌ 修改 `turnFinished` 让已取消回合不落回复帖（既有用户取消行为，F5 只记录）。
- ⚠️ 清空后 bot 的首轮若被问「刚才那个」，它不知道——这正是「忘记」的语义；是否加一句说明见 §11-3。
- ⚠️ 清空点之前仍 open 的工单提问卡留在折叠区、状态不变（折叠行标注「含 M 张待处理卡片」）；清空时正在跑的 worker 被取消（F7）。

## 10. 用户的决定（2026-12-15，已定，不重开）

| # | 决定 |
|---|---|
| 1 | Orca 式：不删任何东西；房间得到一个清空点（分割线「聊天记录已清空 · 时间」）；之前的消息默认折叠成「以上 N 条，点击展开」，点击展开 |
| 2 | bot 在**本房间**的对话上下文重置：CLI 会话关闭、存的 session id 忘掉，下一轮新会话（设计 003 的每 (bot, 房间) 会话） |
| 3 | 补课只覆盖清空点之后的帖子 |
| 4 | 工单与派工记录原地不动（它们的卡是帖子，这正是帖子不删的原因）。人可在右栏取消仍开放的自动工单，来源跳转先展开清空折叠（016 D18）；房间设置、成员、SOUL / MEMORY 不动 |
| 5 | 入口：「设置」页签底部的按钮，确认层像「删除房间」 |
| 6 | 运行中的回合先取消（像删房间那样）；seq 继续编号、永不重置 |
| 7 | 砍掉：破坏性的「删除清空点之前的一切」、撤销 |
| 8 | （2026-12-16 追加）清空后**不允许重试**清空前触发的回合 / 交接（`invalidRequest`）；引用清空前的 bot 回复照旧，被引全文随正文带回 |
| 9 | （2026-12-16 追加）清空时**连正在跑的 worker 一起停**（与删房间同法；派工记录不删） |
| 10 | （2026-12-16 追加）清空后 bot 的第一轮**不加**「历史已清空」说明 |

## 11. 开放问题（2026-12-16 用户已答，并入正文）

| # | 问题 | 用户决定 | 落点 |
|---|---|---|---|
| 1 | 清空后重试清空前的回合 | **不允许**；引用可以，被引全文随正文带回 | F13、§4.5「重试按钮」、S3 守卫 |
| 2 | 清空点之前的待处理卡 | **连正在跑的 worker 一起停**；工单提问卡留在折叠区并标注 | F7、C3.5 |
| 3 | 清空后第一轮是否说明「历史已清空」 | **不加** | — |
