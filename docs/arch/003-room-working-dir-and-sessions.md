# 设计 003 · 房间工作目录优先 + 每个房间一个独立会话 + 「设置」页签

> 状态：**已实现**（2026-12-15；§10 三项用户决定：按房间并行 / 不续旧会话 / 上限 10 可配置可关闭）。实现中另定的细节见 `DECISIONS.md` W 节；非真实测试计数以 `VERIFICATION.md` 为准；真机验收清单见 `VERIFICATION.md`「设计 003」。**2026-12-26 回写（#14）**：004 与 12-18 的改动已注记在 §0 派工行、§4.0 容量归还点、F3 / F4；本文件里的 `路径:行号` 是 2026-12-15 的时点，以当前代码为准。
> 取代：设计 001 的「每 bot 一个常驻会话」与「bot 目录优先」取值顺序（`001-architecture.md:67 / :77 / :283 / :341 / :449 / :686`；`DECISIONS.md:32` S0-22、`:178` S7-7）。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | 房间选了工作目录，成员 bot 就在该目录里干活；bot 在不同房间的对话互不串 |
| 📁 取目录 | **房间目录优先**，房间没设才用 bot 自己的第一个目录 |
| 🗨️ 会话 | **每个 (bot, 房间) 一个会话，并行回答**；一个 bot 同时被两个房间 @ 就各开一个 |
| 🔢 上限 | 同时打开的会话 ≤ `sessions.maxOpen`（默认 10，设 0 关闭限制）；超出先关最久没活动的闲置会话（下次自动恢复），都在忙则排队 |
| 👷 派工 | 仓库 = 显式指定，否则房间目录，否则 bot 目录；显式仓库允许「bot 自己的目录**树** ∪ 房间目录**树**」（2026-12-18 放宽为目录树，N4；原为精确匹配） |
| ⚙️ 界面 | 「成员」页签改名「设置」（工作目录 / 成员）；房间目录与 Bot 工作目录都加「选择目录…」系统弹窗 |
| ⚠️ 代价 | 升级后每个 bot 的首轮开新会话（旧上下文一次性丢失）；同一 bot 可能同时跑多个 CLI 进程 |

## 1. 背景与量化约束

**问题（用户 2026-12-15 提出）**：房间的工作目录不能点选、bot 运行时不按房间目录工作、派工跟不上目录。

**现状证据**

| 事实 | 证据 |
|---|---|
| 回合 cwd = `bot.workingDirs[0] ?? 房间目录`（bot 优先） | `host/turns/index.ts:399`；`host/ports.ts:16` |
| 会话 map 按 botId，`openSession` 命中缓存即返回，`roomId` 被忽略 | `host/turns/index.ts:167 / :169 / :380-394` |
| 三个后端都按 botId 存会话；dsh-agent / cli-acp 命中已有会话时**不应用新 cwd** | `host/backends/dsh-agent/index.ts:169 / :196-197 / :241`；`host/backends/cli-acp/index.ts:276 / :669-673`；`host/backends/claude-stream-json/index.ts:1469-1476`（唯一应用 cwd 的） |
| `backends` 表主键 = botId，一个 `sessionId` | `host/storage/records.ts:362-373`；`host/index.ts:128-136` |
| 派工：显式 `repo` 必须在 `bot.workingDirs` 里，否则 `NotYourRepo` | `host/dispatch/index.ts:276-278` |
| 工具靠「找该 bot 的 delivered 回合」猜房间 | `host/tools/botTools.ts:91-105`；`host/tools/index.ts:61` |
| 房间目录只能手敲；无目录选择器 | `client/tabs/MembersTab.tsx:48-61`；`client/editor/BotEditor.tsx:41-94` |
| dsh 自带目录选择器 `uiWorkspace.pickDirectory(): string \| null`（桌面端原生弹窗、网页端浏览框）；本包不需要加依赖，守卫式 `ctx.get('uiWorkspace')` 即可（与 `revealPath` 同法） | dsh 源码 `packages/client/ui-workspace/src/client/navigation.ts:448-452`；`client/tabs/registration.ts:76-90`；`client/index.tsx:32`（`inject` 不含 remote / uiWorkspace） |

**量化约束**（`shared/protocol/limits.ts`）

| 项 | 值 | 来源 |
|---|---|---|
| bot 总数 / 房间总数 / 每房成员 | 30 / 50 / 10 | `limits.ts:6-8` |
| 每 (bot, 房间) 并发回合 | 1（FIFO 按 (bot, 房间)）；**一个 bot 可同时在多个房间各跑 1 个** | 用户决定（§10-1） |
| 每个 (bot, 房间) 会话的理论上限 | bot 所在房间数 ≤ 50；现实 ≤ 3 | 推算 |
| 全局同时打开的会话 | **≤ `sessions.maxOpen`，默认 10；0 = 不限** | 用户决定（§10-3）；插件 `Config`（`host/index.ts:38-45`） |
| 闲置关闭 | 30 分钟（cli-acp、stream-json 各自实现） | `cli-acp/index.ts:64-65`；`claude-stream-json/index.ts:174-175` |
| 进程型会话成本 | cli-acp / stream-json 每会话一个 CLI 进程（Node 类 CLI 100–300 MB）；并行时同一 bot 的 CLI 账号并发 = 它在跑的房间数 | 估算 |
| `backends` 表一致性 | 弱表：丢了就重开；会话 id 落盘，关掉的会话重开即恢复（`--resume` / `session/load` / `registry.resume`） | `host/storage/table.ts:8`；`001:449` |

**显式砍掉的语义**（见 §9）：按房间给成员单独设目录；旧会话映射到房间；常驻会话在房间目录变更时保留上下文。

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **房间工作目录** `Room.defaultWorkingDir?` | 房间级设置。设了就是这个房间所有成员的 cwd，也是派工的默认仓库。字段不变（I21 仍成立：**不**写进任何成员的 `workingDirs`） |
| **bot 目录** `Bot.workingDirs[]` | bot 级设置。含义收窄为：**房间没设目录时**的 cwd 与派工默认仓库；派工时显式可指定的仓库白名单。第 2 个及以后仍不参与 cwd（不变） |
| **会话键** `SessionKey = { botId, roomId }` | 一个 bot 在一个房间里的那段对话。取代「每 bot 一个会话」 |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | 回合 cwd = `room.defaultWorkingDir ?? bot.workingDirs[0] ?? 无`（**设计 011 修订**：这是会话的**基准目录** `base`；房间目录在 git 仓库里时，升级后新建的会话跑在它自己的工作副本 `<仓库根>/.agents/worktrees/bot-rooms-<bot>-<hex>` 里——cwd = 副本根，子路径变体 = 副本里的同名子路径；行里无 `worktreePath` 的存量会话仍用 `base`。`011-…md` §4.3 / N7 / N8 / N13） | `host/turns/index.ts:399` 单测（011 后：`host/turns/worktree.ts` `cwdPlanOf`，`tests/turns/session-worktree.test.ts`） |
| N2 | 会话缓存、in-flight open、后端 map 都按 `SessionKey`；同一 bot 两个房间的回合不会拿到对方的会话（**设计 011 修订**：主线忙时的**分叉**会话不进 `sessions` / `opening`，它在同键的 `forks` 表里、寿命一个回合、id 不写回行；三个适配器各自一张分叉表，sink 按回合归属。`011-…md` N1 / N4 / N6） | turns / backends 单测（两房间两 open；011 后：`tests/turns/fork-lines.test.ts` (e)） |
| N3 | 每 (bot, 房间) 同时最多 1 个 delivered 回合（I2 从「每 bot」收窄到「每会话」）；槽位与 FIFO 按 (bot, 房间)；后端的 in-flight 守卫按会话（stream-json 的 `inflight.has(botId)` 改键）（**设计 011 修订**：≤ 1 个 delivered **主线**回合 + ≤ `turns.maxForks` 个 delivered **分叉**回合；`slots` 只守主线，FIFO 仍按 (bot, 房间)，队首不可分叉时不越位。`011-…md` N1–N3 / §4.1） | `turns` 调度测试改键：「同一 bot 两房间各自 FIFO、互不阻塞」（011 后：`tests/turns/fork-lines.test.ts` (a)–(d)） |
| N4 | 派工仓库 = `input.repo ?? room.defaultWorkingDir ?? bot.workingDirs[0]`；显式仓库必须是房间目录**或其子目录**，或 bot 自己的某个目录**或其子目录**（2026-12-18 放宽：原为精确匹配，房间目录就是工作区根，里面的仓库理应可派；`..` 段与仅前缀相同的兄弟目录不算） | dispatch 单测 |
| N5 | 工具上下文的房间 = 会话键的 roomId（显式 `room_id` 仍须是成员房间）；不再扫 delivered 回合 | tools 单测 |
| N6 | `backends` 行仍是弱表、主键仍是 botId；行内 `sessions[]` 每项 `{ roomId, sessionId }` | storage 单测 |
| N7 | 删除房间 / 把 bot 移出房间 → 该 (bot, 房间) 会话关闭 | app 测试 |

### 2.3 模型分类

| 模型 | 变化 |
|---|---|
| 协议（L0） | **不变**。`BotBackendInput`（host 内部端口）加 `roomId`；`ToolScopeBinding` 加 `roomId`；无 wire 变化，客户端零协议改动 |
| 领域（L1） | 无变化 |
| 持久化（L2） | `BackendRecord` **加** `sessions: { roomId, sessionId }[]`（ADR-3 只加字段）。顶层 `sessionId` 保留在 schema 里但新代码不再读写（见 §6 迁移） |
| 视图 | 「设置」页签里成员行的目录显示规则变化（§4.3） |

## 3. 边界与接口契约

依赖方向不变（api → app → turns / rooms / dispatch → ports ← backends）。只改契约：

| 接口 | 现在 | 改为 |
|---|---|---|
| `BotBackendInput`（`ports.ts:14-18`） | `{ bot, cwd }` | `{ bot, roomId, cwd }` |
| `BotBackend.open` | 按 botId 复用会话 | 按 `(botId, roomId)` 复用；命中时换 sink；cwd 与会话 cwd 不同时按 §5 F3 处理 |
| `BotBackend.disposeBot(botId)` | 关该 bot 全部会话 | 签名不变（关全部）；**加** `disposeRoom?(botId, roomId)`：只关一个房间的会话 |
| `knownSession(botId)` / `onSession(botId, id)`（`host/index.ts:128-147 / :177-200`） | 每后端一对 | `knownSession(botId, roomId)` / `onSession(botId, roomId, id)` |
| `forgetSession(botId)`（`host/backends/index.ts:232-249`） | 删整行 | 不变；**加** `forgetRoomSession(botId, roomId)` 删 `sessions[]` 的一项 |
| `ToolScopeBinding`（`ports.ts:155-163`）、`BotToolContext`（`tools/index.ts:61`） | 无 roomId | 加 `roomId`；`resolveRoom` 先用 `ctx.roomId` |
| `turns.openSession / sessions / opening`（`turns/index.ts:167-405`） | 按 botId | 按 `SessionKey`（嵌套 `Map<botId, Map<roomId, …>>`，便于 `forgetBot` / `disposeRoom`） |
| `turns` 槽位与 FIFO（`slots` / `fifo` / `acquireSlot(botId)`，`turns/index.ts:162-163 / :799-803`） | 每 bot 1 槽、每 bot 一条 FIFO | **每 (bot, 房间) 1 槽、每 (bot, 房间) 一条 FIFO**；`cancelBot` 遍历该 bot 的所有房间 |
| 插件 `Config`（`host/index.ts:38-45`） | `cliAcp.enabled` | **加** `sessions: { maxOpen: number }`（默认 10；0 = 不限），经 `createApp` 传给 turns 的会话计数器 |
| `turns.forgetBot / cancelBot / cancelRoom / purgeOrphans` | — | 签名不变；`cancelRoom` 之后新增 `disposeRoom(roomId)` 给 app 调；任一会话关闭 / 回合结算后重新 pump（上限排队用） |

下游代价：三个后端的 map 键与 `open` 早退分支都要改；`tests/backends`、`tests/turns`、`tests/app`、`tests/storage` 约 15 个文件随键更新；调度测试里所有「同一 bot 第二个回合排队」的断言要改成「同一房间的第二个回合排队」（§8 S2）。

## 4. 数据流

### 4.0 会话上限（R0）

```
R0 open 前：已打开会话数 < maxOpen（或 maxOpen = 0）→ 开
   否则：有「无 delivered 回合」的会话 → 关最久没活动的那一个（它的 sessionId 已落盘，下次恢复）→ 开
        都在忙 → 这个回合留在 (bot, 房间) 的 FIFO 里等；任一会话关闭 / 回合结算时重新 pump；
                等待本身以 turnRunMaxMs 为上限（#8，2026-12-21：回合计时器投递后才起算，覆盖不到这里）；到点回合 failed、可重试；
   容量归还点（releaseCapacity，每次只唤醒一个等待者）：槽位释放（freeSlot）、缓存会话因换目录 / 换副本被丢弃、
        open 结束却没有会话（迟到会话被遗忘守卫关掉、等槽位的等待放弃或超时——什么都没缓存，计数在此回落）、
        forgetSession / forgetRoom / 删 bot / 清孤儿；dispose 时唤醒全部等待者（#14 回写，2026-12-26）
```

### 4.1 回合（R1–R6）

```
R1 rooms executor 投递回合 → turns.deliver(turn{botId, roomId})
R2 cwd = room.defaultWorkingDir ?? bot.workingDirs[0]            （N1）
R3 openSession(bot, roomId)：缓存 / in-flight 命中 → 复用；否则 backend.open({bot, roomId, cwd})
R4 后端按 (botId, roomId) 复用；新开时 knownSession(botId, roomId) → --resume / session/load
R5 会话 id 落地 → onSession(botId, roomId, id) → backends 行 sessions[] upsert（update，不再整行 replace）
R6 投递、结算、释放槽位（不变）
```

### 4.2 失效协议（显式）

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| `turns.sessions` / `opening` 里的会话 | `forgetBot(botId)`：该 bot 全部；`disposeRoom(roomId)`：该房间全部（所有 bot）；后端闲置关闭 30 分钟 | `bots.remove`、`rooms.remove`、适配器计时器 |
| `backends` 行的 `sessions[]` 项 | 删 bot → 整行删；删房间 → 该房间项删；**启动清孤儿（第 0 步）**：项的 roomId 不在 `rooms` 表，或 bot 不是该房间的成员 → 删该项 | `forgetSession` / `forgetRoomSession` / `app.recover()` |
| 成员行的目录显示 | `room.defaultWorkingDir` / `bot.workingDirs` 任一 key 事件（不变） | SSE `change` |
| 会话 cwd 与当前规则不一致 | 下次 `open` 该 (bot, 房间) 时发现 `live.cwd !== cwd`（§5 F3） | turns |

隐式失效（重罪）：没有新增。会话 cwd 的过期是**在 open 时显式比对**，不是靠口头约定。

### 4.3 界面

**「设置」页签**（`client/tabs/MembersTab.tsx`，类名与 `data-*` 不变，只改 `tab.members` 文案 zh「设置」/ en「Settings」）

```
┌ 设置 ─────────────────────────────┐
│ 📁 工作目录                        │
│   房间工作目录  /Users/x/proj  ↗   │
│   [ 选择目录… ] [ 清除 ]           │
│   提示：设了之后，这个房间的成员都在  │
│   此目录工作；没设则用 bot 自己的。  │
│ 👤 成员                      3     │
│   Alice  · 跟随房间目录            │
│   Bob    · /own/path              │
│   [ 添加成员 ▾ ]                   │
└───────────────────────────────────┘
```

| 规则 | 说明 |
|---|---|
| 成员行目录显示 | 房间设了目录 → 「跟随房间目录」（点开 reveal 房间目录）；没设 → bot 自己的目录；都没有 → 「无工作目录」。「用房间默认」文案改为「跟随房间目录」 |
| 「选择目录…」 | `pickDirectory(ctx)`（`client/tabs/registration.ts` 旁，与 `revealPath` 同样的守卫式 `ctx.get('uiWorkspace')`）：返回路径 → 填进输入框，仍由「设为默认」保存（两步，路径可见再落盘）；用户取消 → 不变；服务不存在 → 按钮不渲染 |
| Bot 设置的工作目录 | 多行文本框保留（一行一个绝对路径，支持第 2 个起的白名单用途）；加「选择目录…」= 追加一行 |
| 新建房间表单 | 原砍掉目录字段（§9）；**#5（2026-12-26）加回**：表单里「工作目录（可选）」可手填或用「选择目录…」（dsh 自带目录选择器，「设置」同一个），走 `room.create` 既有的 `defaultWorkingDir`，不改协议；没有选择器服务的环境只出手填 |

## 5. 失败路径

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| F1 | `open` 失败（配置 / 进程起不来） | `BackendOpenError` | 该回合按现有规则失败或排队重试；其它 (bot, 房间) 会话不受影响（新：以前一个房间的失败会堵住该 bot 的所有房间） | 现有 |
| F2 | 无 cwd（房间与 bot 都没目录） | `cwd === undefined` | `BackendOpenError('config')`，回合失败（不变） | 设目录 |
| F3 | 会话已有但 cwd 变了（房间目录中途改了 / bot 被移出又加进） | `turns` `openSession` 比对**缓存会话**的 `cwd` 与本次计划（`cached.cwd === plan.cwd` 才复用，否则丢弃重开）；检测主体是 turns，不是后端（#14 回写；§4.2 原本就写对了） | stream-json：下一回合新进程自然用新 cwd；**cli-acp**：关掉旧会话，按 `knownSession` 重开（`session/load` 带新 cwd，失败则 `session/new`）；**dsh-agent**：`registry.resume` 不接 meta → 释放旧 agent，新建会话（上下文丢一次） | 自动 |
| F4 | 删房间时该房间的会话正在打开（迟到 open，同 D.4-⑥） | `disposeRoom` 执行期间 open 返回 | **2026-12-21 修订（设计 004 K4，遗忘代数）**：`forgetSession` / `forgetRoom` / `forgetBot` 给 (bot, 房间) 记一代；在更早一代下开始的 open 到达即关、不缓存（`turns` `openSession` 的代数守卫，三条遗忘路径都覆盖）；只有「迟到写回的 `backends` 行」仍由启动清孤儿收。原文「挂到 map，靠闲置关闭或删 bot 收掉」作废 | 现有模式 |
| F5 | `backends` 行写失败 | 日志 `sessionRecordFailed` | 弱表：丢了就重开（不变） | 现有 |
| F6 | 同时打开的会话达到 `sessions.maxOpen` | open 前计数 | 按 §4.0 R0：关最久没活动的闲置会话（恢复无感：会话 id 落盘）；都在忙 → 排队，等会话释放；**等待有自己的上限 `turnRunMaxMs`**（#8，2026-12-21；原文「超时走现有回合计时器」不对——计时器投递后才起算），到点回合 failed「no session slot freed within …」，走普通失败路径、可重试 | 自动 / 用户重试 |
| F7 | `removeMember` 后该 (bot, 房间) 会话仍在 | 成员写链提交点之后 | 关闭该会话（S5） | 自动 |
| F8 | 升级：旧行只有顶层 `sessionId`，不知道属于哪个房间 | 读到无 `sessions[]` | 不映射；该 bot 在每个房间的首轮开新会话；顶层字段不再读写 | 一次性 |

队列 / 重试上限：无新增队列；回合重试上限不变（`turnRunMaxMs` 30 分钟、现有 attempts 上限）；F6 的上限是**唯一**新增的有界资源。

## 6. 迁移

| 对象 | 做法 |
|---|---|
| `backends` 表旧行 | schema 加 `sessions[]`（optional，缺省视为空）；顶层 `sessionId` 保留在 schema、新代码不读。无需数据迁移脚本 |
| 旧会话的上下文 | 不续。每个 bot 在每个房间的第一轮开新会话（§0 ⚠️）。CCB Dev / Claude Code 的 `--resume` 也从新会话开始 |
| 设计文档 | 001 的六处（§开头）加「已被 003 取代」注记，不重写；`DECISIONS.md` 新增 W 节 |

## 7. 权衡

| 决策 | 收益 | 下游代价 |
|---|---|---|
| 会话按 (bot, 房间) 且并行 | 上下文不串；cwd 天然按房间；一个房间堵不住另一个房间；bot 同时答多个房间 | 常驻会话 ×房间数；同一 bot 多个 CLI 进程并发（账号并发压力）；升级丢一次上下文；~15 个测试文件改键、调度断言改口径 |
| 上限 10、只关闲置、都在忙则排队 | 进程数有界；关掉的会话重开即恢复，几乎无感 | 都在忙时新回合要等（罕见：需要 > 10 个房间同时发言）；多一个配置项 |
| `backends` 行仍按 botId + `sessions[]` | 主键、清孤儿遍历、弱表语义不变；改动最小 | 一行多次写（不同房间并发 open）→ 用 `update` 串行化 |
| 目录选择器用 `ctx.get('uiWorkspace')` | 零新依赖，桌面端原生弹窗 | 没有该服务的网页环境按钮不出现（仍是手敲） |
| 不迁移旧会话 | 没有迁移脚本与失败分支 | 一次性上下文丢失 |
| F3 对常驻会话「换目录即重开」 | cwd 永远正确 | 房间目录改动会让 dsh-agent 丢上下文（cli-acp 尝试 load） |

### 7.1 ⚖️ 三轴权衡矩阵（001 §6.2 的先例；#25 补）

| 决策 | 性能 | 可用性 | 可演进性 |
|---|---|---|---|
| 会话按 (bot, 房间) 且并行 | 高：房间互不阻塞 | 高：一个房间的失败不连坐 | 高：新房间即新会话，无需迁移 |
| 上限 10 + 只关闲置 + 都忙则排队 | 高：进程数有界 | 中：都在忙时新回合要等（有上限 `turnWallMaxMs`） | 高：配置项可关 |
| `backends` 行按 botId + `sessions[]` | 中：一行多次写，靠 `update` 串行 | 高：主键与清孤儿不变 | 中：行随房间数增长（设计 011 再加副本路径） |
| 不迁移旧会话 | 高 | 低：升级一次性丢上下文 | 高 |

## 8. 垂直切片（每片可独立验证）

| 片 | 内容 | 验证 |
|---|---|---|
| S1 | N1 cwd 顺序反转；N4 派工仓库规则 | `tests/turns`、`tests/dispatch` 新用例；变异：反转回旧顺序 → 失败 |
| S2 | `SessionKey`：`ports.ts`、`turns` 两张 map、**槽位与 FIFO 改按 (bot, 房间)**、三个后端 map 与 `open` 早退、stream-json 的 in-flight 守卫、`host/index.ts` known/on、`backends/index.ts` 的 `disposeRoom` / `forgetRoomSession` | `tests/backends/*` 改键 + 「同一 bot 两房间 → 两次 open、各自 sink」；`tests/turns`「同一 bot 两房间各自 FIFO、互不阻塞」+ 现有排队断言改口径 |
| S3 | `BackendRecord.sessions[]` + `recordSession` 改 `update`；启动清孤儿删无效项 | `tests/storage/domain-spec`、`tests/app` 清孤儿用例 |
| S4 | 工具上下文绑 roomId；`resolveRoom` 不再扫回合 | `tests/tools` |
| S5 | `Config.sessions.maxOpen`（默认 10，0 不限）与上限排队（R0 / F6）；`rooms.remove` → `disposeRoom`；`removeMember` → 关会话；F3 cwd 变更重开 | `tests/turns` 上限用例（关闲置 / 都在忙则等 / 0 不限）、`tests/app/remove-room-bot`、后端各一条 |
| S6 | 界面：「设置」页签、成员行显示规则、房间目录「选择目录…」、Bot 设置「选择目录…」、文案 | `tests/client-infra/locale`；一次性环境实点（`pickDirectory` 在无头浏览器里不可自动点，由用户在桌面端验） |
| S7 | 文档：001 注记、`DECISIONS.md` W、`VERIFICATION.md` 清单 | — |

顺序：S1 → S2 → S3 → S4 → S5 → S6 → S7。S2 是最大的一片。

## 9. 砍掉 / 已知限制

- ❌ 按房间给成员单独设目录（`Bot.workingDirs` 只保留 bot 级）。
- ❌ 旧会话映射到某个房间。
- ❌ 新建房间表单里的目录字段。→ **#5 加回**（2026-12-26，分支 `fix/5-room-form-directory`，待真机）。
- ❌ 在回合消息里告诉 agent「当前目录是 X」（进程 cwd 已正确，不需要）。
- ❌ dsh-agent 的闲置关闭（现状没有，不新增；上限靠 R0 与 stream-json / cli-acp 的闲置关闭）。
- ❌ 界面里改 `sessions.maxOpen`（它是插件配置项，在 dsh 的 profile 配置里改，不在房间 / Bot 设置里）。
- ⚠️ 同一 bot 并行答多个房间 = 同一 CLI 账号多个进程并发；限流 / 封号风险由使用者承担，上限 10 兜底进程数。
- ⚠️ 网页端没有目录选择器服务时只能手敲；host 仍只校验「以 / 开头」，不校验目录存在（选择器返回的路径是真实的）。
- ⚠️ 第 2 个及以后的 bot 目录只用于派工白名单，仍不参与 cwd。

## 10. 用户的决定（2026-12-15）

| # | 决定 | 原备选 |
|---|---|---|
| 1 | **按房间并行**：一个 bot 同时在多个房间被 @ 时各开一个会话同时回答 | 仍一次只答一个房间 |
| 2 | **不续旧会话**：升级后每个 bot 每个房间的首轮开新会话 | 迁移到最近发言的房间 |
| 3 | **上限 10，可配置、可关闭**：`Config.sessions.maxOpen`，默认 10，设 0 不限（原话：「反正会话是本地固化的，可以重新打开」→ 被关的闲置会话重开即恢复） | 上限 24 只关闲置 / 不设上限 |
