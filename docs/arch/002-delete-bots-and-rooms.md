# 002 · 删除房间 / 删除 bot（2026-12-14）

| 项 | 内容 |
|---|---|
| 状态 | **已实现**（2026-12-14；决定记 `DECISIONS.md` D 节，验收 `VERIFICATION.md`「删除房间 / 删除 bot」）。流程此后被设计 003 扩展（删房间 / 移出成员先 `forgetRoom` / `forgetSession`，`backends` 行按 `sessions[]` 条目删）与设计 004 K4 扩展（迟到 open 到达即关，遗忘代数）；**2026-12-26 回写（#12 / #13）**：§3 加守卫列、§5 R4′ 改正、§6 补三行失败路径、§7 补顺序 / 验证 / 回滚、§8 补三轴矩阵；本文件的 `路径:行号` 是 2026-12-14 的时点，以当前代码为准 |
| 输入 | 用户：「当前的设计里，缺乏 bot 和房间的删除功能，设计优先，然后完成相关开发，过重的测试任务，可以让我来验证」 |
| 方法 | 3 个读者并行摸现状（存储/Facade、运行时生命周期、协议/客户端）→ 3 个立场各出一版设计 → 1 个评审按 6 个维度打分并综合 |
| 上位设计 | `001-architecture.md`（分层、不变量 I1…I22、ADR-3 字段只增） |
| 契约变更 | 加法：两条命令、SSE 一个可选字段、Facade 两个方法、端口一个可选方法 → 登记进 `CONTRACT-CHANGE-REQUESTS.md` |

## 主对话的自评（采信前核对）

- ✅ 设计引用的 7 条关键证据逐条对过代码：`bots.remove` 只删一行；`turns.cancel` 对已投递回合只 abort、结算在执行器；`reserve` 在房间行不存在时拒绝；`enqueue` / `appendSystem` 不查房间存在；`table.delete` 对缺失键返回 false；`resourceOf` 的删除事件与 put 同形；对应锁定测试存在。
- ✅ 每个决策都带代价（第 8 节）；只有一个用例的地方没有抽象（没有清单表、没有回收站、没有删除队列）。
- ✅ 失败路径覆盖「中途崩溃 / 写失败 / 队列满 / 进行中的工作 / 幂等重放 / 删当前房间 / 删在房间里的 bot」。
- ⚠️ 残余风险（接受并写明）：启动清孤儿以 rooms / bots 两张表为准，若这两张表整体损坏会被连带清空——只在存储可用时跑，且这是存储域损坏而非正常故障；硬删除不可逆，确认层是唯一防线。
- 📌 三个带默认选择的产品点见第 10 节，已告知用户，可随时改。

---

# 删除房间 / 删除 bot：最终设计

核对过的关键事实（只读）：
- `bots.remove` 只删一行，家目录保留。`host/bots/index.ts:203-208`
- `turns.cancel` 对已投递回合只 abort，不 settle。`host/turns/index.ts:676-689`
- 结算由执行器的 `turn-finished` 完成。`host/rooms/index.ts:460-470`
- 对外没有 `turn.cancel` 命令。`shared/protocol/commands.ts:157-163`
- `enqueue` 与 `appendSystem` 都不查房间存在。`host/rooms/index.ts:210,234`
- 恢复链顺序固定，一步抛错全断。`host/app/index.ts:228-237`

---

## 0. 📌 给用户看的摘要

- 🖱️ 怎么删：左栏房间行悬停出「删除」。Bot 设置页底部有「删除 Bot」。
- 🔒 点了先弹确认层。再点红色「删除」才执行。
- 🛑 删前自动停止：进行中的回合、worker、提问卡、审批卡。
- 🚫 bot 还在任何房间时不能删。提示里列出房间名。
- 🗑️ 删房间：帖子、回合、工单、邮件、派工记录全删。
- 🤖 删 bot：记录、后端进程、审批白名单删。历史发言保留。
- 📁 bot 家目录（SOUL / MEMORY / skills）不删。
- ⚠️ 删除不可恢复。没有回收站。
- 🔁 删到一半断电：下次启动自动删完。

---

## 1. 🏆 评分与取舍

| 维度 | 1 硬删+回收目录 | 2 静默才可删 | 3 软删除 |
|---|---|---|---|
| 数据安全 | 4 回收目录兜底，但不完整 | 2 无备份，且删家目录 | 4 可恢复，但回收站满会自动清 |
| 简洁性 | 2 清单、回收目录、墓碑三套机制 | 3 无清单，但静默条件有 7 条 | 2 每条读路径都要过滤「活跃」 |
| 架构契合 | 3 回收目录是存储域外第二事实源 | 4 不加表，靠启动清孤儿 | 3 字段只增，但状态渗透各模块 |
| 失败路径 | 4 | 3 家目录 rm 失败永不重试 | 4 |
| 界面清楚 | 4 一键停再删 | 2 忙时拒绝，且无取消入口 | 3 多一个回收站界面 |
| 实现成本 | 2 | 3 | 2 |
| **合计** | **19** | **17** | **18** |

**为什么这样定**：立场 1 得分最高。但它的清单与回收目录正是简洁性失分处。综合做法：
- ✅ 保留立场 1 的流程与界面。
- ✅ 用立场 2 的「不加清单，启动清孤儿」。
- ✅ 用立场 3 的「家目录不动」。
- 🆕 三份都漏了一个泄漏，见第 5 节「评审新增 A」。

---

## 2. 📏 约束与上限

| 项 | 值 | 证据 |
|---|---|---|
| 房间 / bot 上限 | 50 / 30 | `shared/protocol/limits.ts:6,8` |
| 删除后名额 | 立即恢复（按 table.size 计数） | `host/rooms/index.ts:570` |
| 跨记录事务 | 无，只有幂等重放 | `docs/arch/001-architecture.md:927` |
| 删缺失键 | 返回 false，不抛错 | `host/storage/table.ts:104` |
| 契约 | 只许加法，须登记 | `CONTRACT-CHANGE-REQUESTS.md:3` |
| 冻结测试 | deleted 与 put 同形 | `tests/client-infra/subscribe.test.ts:20` |

---

## 3. 🧩 领域模型与不变量

术语：
- **提交点**：主体行（`rooms` 或 `bots`）被删的那一刻。
- **孤儿**：`roomId` / `botId` 指向已删主体的记录。
- **清孤儿**：启动时扫表，删掉所有孤儿。

| # | 不变量 | 守卫（自动化） |
|---|---|---|
| D1 | 主体行不存在 ⇒ 该 id 的所有从属记录最终被清掉 | `tests/app/remove-room-bot.test.ts`「the five tables hold nothing of the room afterwards, the index forgets it …」；`tests/dispatch/remove-room-bot.test.ts`「purgeOrphans deletes only the records of rooms outside the set …」；启动清孤儿：`tests/app/room-sessions.test.ts`「a deleted room's entry loses its directory before the entry; an orphan bot …」 |
| D2 | 主体行不存在 ⇒ 该房间永不产生新帖子块 | `tests/storage/posts-chunks.test.ts`（`deleteRoom` 后 `roomIds()` 不含它、`all()` 为空）；房间闸门：`tests/app/remove-room-bot.test.ts`「after the room row is gone every system command answers undefined, a post is RoomNotFound …」 |
| D3 | 主体行不存在 ⇒ 该 bot 永不打开新会话 | `tests/app/remove-room-bot.test.ts`「a delivered turn is aborted and a reserved one settled …」；`tests/backends/forget-bot.test.ts`（`forgetBot` 对每个适配器 `disposeBot` 并删行；`requireBot` 之后的回合 `BotNotFound`） |
| D4 | 删除幂等。同 commandId 重放返回旧结果 | `tests/api/remove.test.ts`「room.remove answers void, the room is gone with its posts, the same commandId replays …」 |
| D5 | 被删 bot 的历史帖子保留。作者名已存在帖子里 | `tests/app/remove-room-bot.test.ts`（删 bot 后其旧帖仍在、作者名不变） |
| D6 | 删除后无悬挂槽位。`hasPending(bot)` 必须为 false | `tests/app/remove-room-bot.test.ts`「a delivered turn is aborted and a reserved one settled: hasPending is false, the slot and the re[servation go back] …」 |

---

## 4. 📜 契约

### 命令（`shared/protocol/commands.ts`，加法）

| 命令 | 参数 | 结果 | 抛出 |
|---|---|---|---|
| `room.remove` | `{commandId, roomId}` | `{type:'void'}` | RoomNotFound |
| `bot.remove` | `{commandId, botId}` | `{type:'void'}` | BotNotFound / BotInRoom |

- 两条都直接调 Facade，不进执行器。先例 `host/api/service.ts:84`。
- 不新增错误码。

### SSE（`shared/protocol/events.ts`，加法）

```ts
ChangeEventDtoSchema += { removed: z.literal(true).optional() }
```

- `resourceOf`：`operation==='deleted'` 时带 `removed:true`。`host/api/subscribe.ts:36`
- 🆕 所有 kind 统一。不只是 room / bot。理由见第 5 节客户端。
- 测试 `subscribe.test.ts:20` 要改一行。

### 存储

```ts
// host/storage/posts-chunks.ts
deleteRoom(roomId: string): Promise<number>  // 删 <roomId>_<n> 全部块，清 index；返回块数
```

### Facade（`host/facade.ts`，冻结，须登记）

```ts
RoomsFacade.remove(roomId: string): Promise<void>   // 抛 RoomNotFound
BotsFacade.remove(botId: string): Promise<void>     // 抛 BotNotFound / BotInRoom（语义扩展）
PostsFacade.removeRoom(roomId: string): Promise<number>
```

### 模块内部方法（非冻结）

| 模块 | 方法 |
|---|---|
| turns | `cancelRoom(roomId)`、`cancelBot(botId)`、`purgeOrphans(roomIds)`、`forgetBot(botId)` |
| dispatch | `cancelRoom(roomId)`、`cancelBot(botId)`、`purgeOrphans(roomIds)` |
| items / handoff | `purgeOrphans(roomIds)` |
| approval | `forgetBot(botId)`（删 allowlist 行） |
| backends 注册表 | `forgetBot(botId)`：teardown 进程或 agent、吊销 token、删 backends 行 |
| BotBackend 端口 | `disposeBot?(botId): Promise<void>`（`host/ports.ts` 冻结） |

### 依赖方向

- 编排在 `host/rooms`、`host/bots`、`host/app`。
- 各模块只删自己的表。守 I16。`docs/arch/001-architecture.md:304`
- `storage` 不含业务判断。

---

## 5. 🔁 数据流与失效

### 删房间（顺序即恢复依据）

| 步 | 动作 | 说明 |
|---|---|---|
| R1 | `requireRoom` | 不存在 → 404 |
| R2 | **删 rooms 行** | 提交点。此后 `reserve` 必拒。`host/turns/index.ts:403,548` |
| R3 | `turns.cancelRoom` | reserved → settle cancelled。delivered → abort 后**直接 settle**（**设计 011 修订**：delivered 的**分叉**回合一并 abort + settle，分叉会话随适配器 `disposeRoom` 关掉；该房间每个会话的工作副本目录在 `backends` 行条目删掉**之后** `git worktree remove`——目录删、分支留。`011-…md` L8 / §4.4） |
| R4 | `dispatch.cancelRoom` | 对 running 逐个 `cancel`。`host/dispatch/index.ts:386` |
| R5 | 删从属记录 | items → dispatches → turns → mails → 帖子块 |
| R6 | 清内存 | index / lastRead / executors / replyOf / questionCards。`host/rooms/index.ts:104-111` |

**🆕 评审新增 A（三份都漏）**：`cancel` 只 abort。结算靠执行器的 `turn-finished`。`host/turns/index.ts:679-683`、`host/rooms/index.ts:464`。若删除时把 `turn-finished` 丢弃，回合永远不结算。槽位不释放。`hasPending` 永远为 true。`host/turns/index.ts:514,545`。bot 再也删不掉，CLI 进程永不闲置退出。对策：`cancelRoom` 自己调 `settle`。`settle` 对终态幂等。`host/turns/index.ts:478`。

**🆕 评审新增 B：闸门按记录判断，不用内存集合**。
- `handle()` 开头：房间记录不存在时，`post` 抛 RoomNotFound，其余返回 undefined。
- `turn-finished` 例外：仍执行 `settle`，跳过系统帖。
- `appendSystem`：房间不存在时跳过。`host/rooms/index.ts:234`
- 重启后闸门依然成立。

### 删 bot

| 步 | 动作 |
|---|---|
| B1 | 守卫 BotNotFound / BotInRoom。🆕 错误消息带房间名（`inAnyRoom` 改返回房间名数组） |
| B2 | **删 bots 行**。提交点 |
| B3 | `turns.cancelBot`、`dispatch.cancelBot`。它们所在房间仍存在，会写一条「已取消」帖 |
| B4 | `backends.forgetBot`：杀进程 / 销毁 agent / 吊销 token |
| R4' | 删 allowlist、backends 行。`turns.forgetBot` 关会话；记忆队列的簿记（`tails` / `queued` / `opHistory`）在 `host/bots` `afterRemove` 之前由 bots 模块自己清，不在 turns（`DECISIONS.md` D 节 ② 已自述；#13 改正） |

**设计 011 修订（B4 / R4' 的次序，`011-…md` §4.4「删 bot」）**：`afterRemove` 改为 `turns.forgetBot` **先于** `backends.forgetBot`——前者按**行**（`backends` 行的每个 `sessions[]` 条目的 `worktreePath`，被名额驱逐、不在缓存的会话也包括）删掉该 bot 的每个会话工作副本目录，所以行必须还在；后者再删整行。`turns.forgetBot` 只遍历 `sessions` 缓存的老写法不够（N7：驱逐的会话 id 与副本都留）。
| B5 | 家目录不动。`host/storage/home.ts:127` 继续不接 |

### 启动清孤儿（`host/app/index.ts` recover 第 0 步）

- 🆕 仅在存储可用时跑。
- 房间集合 = rooms 表。扫 turns / mails / items / dispatches / posts 块键。
- bot 集合同理，扫 allowlist、backends。
- 顺手修掉现状已有的孤儿风险。`host/turns/index.ts:712-741`
- **设计 011 修订（`011-…md` §4.4，次序固定）**：① 「backend sessions」步删条目**之前**先按该条目的 `worktreePath` 删副本目录（房间已删 / 非成员的会话副本由此清）；② 孤儿 bot 行在 `backends.forgetBot` **之前**先删它每个条目的副本目录；③ **之后**新的一步「worktrees」收崩在 `prepare` 与 `onSession` 写行之间的孤儿（行里没有条目，① ② 都不认识它）：对每个仍在的房间取 `repoRootOf(base)`（realpath 去重，同一仓库只 `git worktree list` 一次），路径在该仓库 `.agents/worktrees/bot-rooms-<botId>-*` 之下且没有任何行条目引用的 → `remove`（目录删、分支留）；派工的 `bot-rooms-disp_…` 不碰。房间已删且条目已丢的副本没有记录可定位，无人兜底（接受）。

### 客户端

| 事件 | reducer 动作 |
|---|---|
| `room removed` | 移出 `rooms`。若是当前房间：清 `currentRoomId`、`room`、posts / items / turns / quotes / dispatches |
| `bot removed` | 移出 `bots`。从各房间 `memberIds` 过滤。Shell 关闭该 bot 的 tab |
| 🆕 任何 `removed` 事件 | **永不标脏**，直接从缓存移除 |
| 快照 | 兜底。当前房间不在列表 → 清空。补 `client/store/reducer.ts:60` |

为什么统一 `removed`：删房间会删几十条回合、工单。若仍走「标脏 → 重取」，每条都 400 并重试 5 次。`client/store/controller.ts:286`。

---

## 6. ⚠️ 失败路径表

| 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|
| 删到一半崩溃 | rooms 行已无 | — | 启动第 0 步清孤儿。删缺失键返回 false |
| R2 写失败 | storageUnavailable | 重试 3 次。`host/storage/retry.ts:29` | 抛 503。数据未动 |
| R5 中途 unknown-state | quarantine。`table.ts:136` | 删除中止 | 重启清孤儿 |
| 房间队列满 | `RoomQueueFull` 429 | 删除不进队列，不受影响 | 无 |
| 有进行中回合 | R3 | 自动取消并结算。不询问 | 无 |
| 有 running worker | R4 | `dispatch.cancel`。card-patch 被闸门吞掉 | 无 |
| 待决审批 / 提问卡 | `settle` 已内置取消。`host/turns/index.ts:503-513` | 无 | 无 |
| 迟到回调写已删房间 | 闸门 | 丢弃 | 无 |
| 重复点击 | 同 commandId | 命中日志，返回旧 void。`host/api/service.ts:155` | 无 |
| 新 commandId 再删 | RoomNotFound 404 | 客户端按「已删」处理 | 无 |
| 删除当前打开的房间 | removed 事件 | 清 `currentRoomId`。中栏回「选择左侧房间」 | 全局快照 |
| 删 bot 时还在别的房间 | BotInRoom 409 | 拒绝。toast 列房间名 | 用户先移出 |
| worker 结束时 dispatch 已删 | 记录缺失 | **已加守卫**（D-9 / D-21，#13 回写）：`report` 对缺记录抛 `UnknownDispatch`、`progress` / `cancel` 对缺记录 no-op、结算在 `table.update` 回调内复查 `running`（`DECISIONS.md` SW-2）；删房间的 `cancelRoom` 先于清记录 | 无 |
| 迟到 `onSession` 重写 backends 行 | bot 已删 | 设计 003 / 004 K4 之后：`forgetBot` 给每个 (bot, 房间) 记一代，迟到的 open 到达即关、不再写回；只有进程重启前的极小窗口仍可能留下孤儿行 | 下次启动清孤儿 |
| 提交点之后 R3–R5 抛错（`cancelRoom` / `purge` / 行写失败） | 抛错的原文 | 503 带原文；行已删，R6 的内存清理在 `finally` 里照跑（D-13）；半删除状态由重启清孤儿收尾（`DECISIONS.md` D.4-③） | 重启清孤儿 |
| B4 杀进程 / 销毁 agent / 吊销 token 失败 | 适配器 `disposeBot` 契约 never throws：失败只记 `backend.disposeBotFailed`，组信号 3 s grace 后升级 SIGKILL（`host/backends/index.ts`、`DECISIONS.md` R-4） | 删除照常完成，行照常删；残留进程交给适配器的升级 / 插件卸载（`tests/backends/forget-bot.test.ts`「an adapter whose disposeBot throws is logged, the adapters after it still run, and the row still goes」） | 自动 |
| SSE 丢事件 | 断线 | resync 全量快照 | 自动 |
| `handoff.recover` 遇孤儿邮件 | 房间不存在 | 清孤儿在前，不再发生。`host/handoff/index.ts:123` | 无 |

---

## 7. 🧪 垂直切片

顺序：S1 → S6 → S2 → S3 → S4 → S5 → S7 → S8 → S9（存储原语与清孤儿先行，命令面最后接通，接通前功能对用户不可见）。回滚：全部为加法（新方法 / 新命令 / 新事件），不注册 `room.remove` / `bot.remove` 两条命令（S7）即整体关闭；无数据迁移、无 schema 变更。

| 片 | 内容 | 改哪些文件 | 验证（自动化） |
|---|---|---|---|
| S1 | `PostChunks.deleteRoom` + 清缓存 | `host/storage/posts-chunks.ts` | `tests/storage/posts-chunks.test.ts`（删块后 `all()` 为空、index 不复活） |
| S2 | 闸门：handle / appendSystem 查房间 | `host/rooms/index.ts` | `tests/app/remove-room-bot.test.ts`「a room removed while a command of it is still running never gets another post …」「after the room row is gone every system command answers undefined …」 |
| S3 | `cancelRoom` / `cancelBot` / `purgeOrphans` / `forgetBot` | `host/turns/index.ts`、`host/dispatch/index.ts`、`host/items/index.ts`、`host/handoff/index.ts`、`host/approval/index.ts` | `tests/app/remove-room-bot.test.ts`（回合取消 / 结算、worker 取消）；`tests/dispatch/remove-room-bot.test.ts`（派工侧） |
| S4 | `backends.forgetBot` + 三适配器 `disposeBot` | `host/backends/index.ts`、`cli-acp`、`dsh-agent`、`claude-stream-json` | `tests/backends/forget-bot.test.ts`（三适配器 disposeBot、失败只记日志） |
| S5 | `rooms.remove` / `bots.remove` 编排 | `host/rooms/index.ts`、`host/bots/index.ts`、`host/facade.ts` | `tests/app/remove-room-bot.test.ts`（五张表、BotInRoom）；`tests/bots/bots.test.ts`（BotInRoom 带房间名） |
| S6 | 启动清孤儿 | `host/app/index.ts` | `tests/app/remove-room-bot.test.ts`「a storage failure after the commit point rejects the command …」；`tests/app/room-sessions.test.ts`（孤儿会话条目） |
| S7 | 命令、SSE、API 分发 | `shared/protocol/commands.ts`、`events.ts`、`host/api/service.ts`、`subscribe.ts` | `tests/protocol/commands-dto.test.ts`「room.remove / bot.remove (design 002) take exactly one non-empty id」；`tests/api/remove.test.ts`（分发、去重） |
| S8 | reducer / controller / Shell / 确认层 / 样式 / 文案 | `client/store/reducer.ts`、`client/shell/Shell.tsx`、`client/editor/BotEditor.tsx`、`client/panel/`、`client/styles.css`、`client/locale.ts` | `tests/client-infra/store-reducer.test.ts`（`removed` 事件：移除条目、清当前房间） |
| S9 | 登记 | `CONTRACT-CHANGE-REQUESTS.md`、`DECISIONS.md` | —（文档） |

**自动化测试要补**（假域，整套 ≤ 15 秒）：
- S1：删块后 `all()` 为空，index 不复活。
- S2：房间不存在时 enqueue 系统命令返回 undefined；`post` 仍 404。
- S3：取消后 `hasPending` 为 false；settle 后槽位释放。
- S5：删房间后五张表无该 roomId；删 bot 后三张表无该 botId；BotInRoom 仍生效。
- S6：删一半重开假域 → 清孤儿 → 无残留、无新帖。需给 `FakeDomain.remove` 加 failNext。`tests/storage/helpers/fake-domain.ts:198`
- S7：DTO 通过；`removed` 事件通过；旧事件仍通过。
- S8：reducer 移除条目、清当前房间、不标脏；zh / en 文案齐全。

**留给用户在真实客户端验证**：
1. 🖱️ 悬停房间行，点垃圾桶。确认层出现。
2. 🔴 点红色「删除」。房间从左栏消失。
3. 🧭 删当前房间。中栏回「选择左侧房间」。草稿消失。
4. 🛑 房间里有 bot 正在思考时删除。确认它停下。
5. 🤖 删一个不在房间的 bot。`ps` 看它的 CLI 进程退出。
6. 🚫 删一个还在房间里的 bot。toast 列出房间名。
7. 💬 被删 bot 的旧发言仍在，作者名正常。
8. 🖥️ 删到一半手动 kill 进程。重启后残骸清净。

---

## 8. 💸 每个决策的下游代价

| 决策 | 代价 |
|---|---|
| 硬删、无备份 | 误删不可逆。确认层是唯一防线 |
| 自动取消再删 | 取消后删除失败，回合已白取消。用户要重发 |
| 提交点在前 | 删除过程中 `/state?roomId=` 返回 200 空列表。`host/api/service.ts:180` |
| 启动清孤儿 | 每次启动多四次 list。量级小 |
| 清孤儿依赖 rooms 表完整 | 若 rooms 表意外清空，会连带清光。仅在存储可用时跑 |
| 闸门按记录判断 | `handle` 多一次 Map 查询 |
| 统一 `removed` 事件 | 冻结契约加法。改一条锁定测试。登记两份文档 |
| `disposeBot` 新端口 | 三个后端各实现一次。dsh-agent 首次销毁 agent scope |
| 保留 `BotInRoom` | 删 bot 要先逐个移出。非原子 |
| 保留家目录 | 磁盘只增。需用户手删 |
| 删 bot 的回合在其他房间写「已取消」帖 | 多一条系统帖。可接受 |
| 不做 Busy 错误码 | 正在跑的 bot 被删时，其回合直接失败 |

### 8.1 ⚖️ 三轴权衡矩阵（001 §6.2 的先例；#12 补）

| 决策 | 性能 | 可用性 | 可演进性 | 下游代价 |
|---|---|---|---|---|
| 硬删、无备份 | 高：一次写 | 低：误删不可逆 | 中 | 确认层是唯一防线；需要撤销时要加回收站 |
| 自动取消再删 | 高 | 中：取消后删除失败则回合白取消 | 高 | 用户要重发 |
| 提交点在前 + 启动清孤儿 | 高：删除路径不等运行时 | 高：半删除可自愈 | 高：新表只要接入 sweep | `/state` 短暂 200 空列表；每次启动多几次 list |
| 房间闸门按记录判断 | 高：一次 Map 查询 | 高 | 中：新写入路径都要过闸门 | 漏一处就是「迟到回调写已删房间」 |
| 统一 `removed` 事件 + `disposeBot` 端口 | 高 | 高 | 中：三个适配器各实现一次 | 冻结契约加法，登记两份文档 |
| 保留家目录 / 旧帖 | 高：少删 | 高 | 高 | 磁盘只增；备份限制另记（`DECISIONS.md` D 节） |

---

## 9. ✂️ 显式砍掉

- ❌ 回收目录、回收站、恢复界面、撤销倒计时。
- ❌ 软删除、归档、`deletedAt` 字段。
- ❌ 删家目录。
- ❌ 删 git worktree。`worktreePath` 只留在日志里。
- ❌ 自动把 bot 移出房间。
- ❌ 转移工单 owner。
- ❌ 新增 `RoomBusy` / `BotBusy` 错误码。
- ❌ `/resource` 缺失改 404。维持 `host/api/routes.ts:146`。
- ❌ 单条帖子删除。`001-architecture.md:931` 维持。
- ❌ 删除进度条、异步删除队列、批量删除、CLI verb、打字确认。

---

## 10. ❓ 留给用户确认

| # | 问题 | 默认选择 |
|---|---|---|
| 1 | 删 bot 要不要删家目录（SOUL / MEMORY / skills）？ | **不删**。沿用 `host/bots/index.ts:206` |
| 2 | 删除前要不要把记录复制到 `trash/`？ | **不做**。保持简单。需要时再加 |
| 3 | bot 在房间里时，要不要一键「移出并删除」？ | **不自动移出**。拒绝并列出房间名 |
