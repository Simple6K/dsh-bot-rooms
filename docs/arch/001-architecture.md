# 001 · dsh-bot-rooms 架构设计

> 📄 流水线 A（A1→A6）。读者：实现者。写法：短句、表格、每节开头一句结论。
> 证据标注：`证实`（文件:行号）｜`推断`（写依据）｜`假设`（待验证，进「待确认」）。
> 路径缩写：`dsh/…` = deepseek-harness 仓库根；`bsb/…` = vendor-ref/dsh-better-sidebar-0.33.0；`orca/…` = Orca 仓库根；`01/…` = 本仓库 `docs/ref/01-现状梳理.md`（节选见附录 A）。
> 输入：`01/…` + 5 份取证 map。两者矛盾时以 map 为准。
> 产品决定已锁定（见 A1.1），本文不再讨论其取舍，只讨论「怎么落」。
> 2026-12-08 增补：用户拍板决定 10–13（多 @ 并行 / 指定成员移出降级 / 工作目录以 Orca 为准 / 家目录路径），Q10 / Q12 / Q13 / Q14 关闭。
> **2026-12-29 现状索引（#9 / #10 / #11）**：本文是 2026-12-08 的架构时点。此后被设计 002（删除房间 / bot）、003（每 (bot, 房间) 一个会话、房间目录、「设置」页签）、004（清空）、005–007（调研：工作区集成 / 渲染 / 对话功能，现位于 `docs/research/`）、008（回合活动、空闲超时）、009（失败回执）、010（续活）、011（分叉回合、每会话工作副本）、012（引用回复）、013（权限设置）、014（查看发送内容）、015（Codex）、016（Antigravity）、017（人交办自动成单）扩展或取代——**现状以这些设计与 `CLAUDE.md`「领域不变量与高风险约束」为准**；下文凡有「已被 00N 取代 / 修订」注记处以注记为准，`路径:行号` 均为 12-08 时点。字段一名：本文的「房间默认路径」= 003 / 004 的「房间工作目录 / 房间目录」（同一个 `Room.defaultWorkingDir`）；本文的「成员」tab = 003 起的「设置」页签。后续设计新增概念的术语见附录 C。

---

## 🧭 0. 阅读地图

| 节 | 回答什么 | 闸门 |
|---|---|---|
| A1 📐 需求与量化约束 | 多大规模、什么档位、砍什么 | G1 约束有数字 |
| A2 🧩 领域模型与边界 | 术语、模块职责、不变量 | G2 四类模型不共享可变结构 |
| A3 🔗 依赖方向与接口契约 | 谁依赖谁、边界方法签名 | G3 无环、有失败语义 |
| A4 🔃 数据流与失效协议 | 写路径、读路径、缓存失效、并发拓扑 | G4 无隐式失效 |
| A5 🚨 失败路径表 | 每个跨边界调用怎么坏、怎么恢复 | G5 队列有界、重试有上限 |
| A6 🗺️ 切片计划 · 权衡矩阵 · ADR | 先做哪片、为什么这么选 | 每片可验证可回滚 |
| 🚫 砍掉的语义与已知限制 | 明确不做的事 | — |
| ❓ 待确认 | 需真机实测或用户拍板 | — |
| 📎 附录 A/B | 01 节选、闸门修订记录 | — |

---

## 📐 A1 需求确认与量化约束

🎯 **一句话结论：单机单用户、几十个房间、低写入速率；一致性只要崩溃安全 + 幂等重放，不做事务。**

### 1.1 📌 已锁定的产品决定（不可改）

| # | 决定 |
|---|---|
| 1 | 新仓库 `dsh-bot-rooms`，包名同名。前缀 `bot-rooms` / `botRooms` 用于 tab id、存储域、路由、工具名、事件名 |
| 2 | dsh 仓库外 bundle 插件。dsh `0.2.3-alpha.4`，Node ≥ `24.22.3` |
| 3 | `dsh-better-sidebar` 是硬依赖。「Bot 工单」「成员」两 tab 经 `ctx.betterSidebar.registerTab` 注册（003 把「成员」改名「设置」） |
| 4 | bot = 持久人设 + 记忆 + skills 家目录。只绑 agent，不预设模型 |
| 5 | v1 四件事：群聊房间 / 交接与 peer mail / 派 worker / Bot 工单 |
| 6 | 审批卡、提问卡、worker 进度卡都放消息流。右栏只做概览 |
| 7 | 回复模式三选一。「指定成员」必须手选。房间头可改。输入框下实时显示「将唤醒谁」 |
| 8 | 开头 `@` 不存在成员 → 拒发。代码块内 `@` 不解析 |
| 9 | 成员 tab 显示每个成员的工作目录。（003：改名「设置」页签，分「工作目录 / 成员」两段）点路径打开**系统文件管理器**（reveal）。这是对决定 9 的解释；better-sidebar 的文件 tab 需要会话 scope，v1 不做 |
| 10 | 一帖同时 `@` 多个 bot：**并行**。被 `@` 的 bot 各跑一轮；每个 bot 同一时刻仍只跑一轮（槽位，I2）。同一帖的各轮互相看不到对方本轮回复，由下一轮补课 |
| 11 | 「指定成员」模式的 bot 被移出房间：自动降级为 `mentions`（只回被 `@` 的），房间头提示一次。不做隐式改选其它成员 |
| 12 | 工作目录以 Orca 为准：房间**没有**代码工作目录（Orca 房间只有挂聊天 tab 的隐藏 home，`orca/src/shared/bots/bot-group-record-schema.ts:108-112`），目录是 bot 级（「Hand to bot…」把 worktree 交给 bot，`orca/src/shared/bots/hand-over-workspace.ts:1-3,63`；`orca/src/main/bots/bot-handed-workspaces.ts:1-6`）。因此 `Bot.workingDirs` 是权威（可多个）；`Room.defaultWorkingDir` 是可选的「房间默认路径」，只作派 worker / 建会话时的默认值，不改变成员自己的目录。成员 tab 顶部显示房间默认路径，成员行显示自己的路径（没有则显示「用房间默认」） |
| 13 | bot 家目录：`$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`（`dshPath('data', …)`）。已知限制保留：dsh 卸载清理脚本可能删除该目录 |

### 1.2 👤 用户与场景

| 项 | 值 |
|---|---|
| 用户数 | 1（本机桌面，单用户） |
| 租户 | 无。无登录、无权限隔离 |
| 运行形态 | dsh Host 进程内插件 + 浏览器/Web 桌面 client 半区 |
| 写入来源 | 人发帖、bot 回复落帖、卡片状态变更、工单事件 |
| 读模型 | 当前房间消息流 + 右栏两 tab + 左栏房间/bot 列表 |
| 可用性目标 | 崩溃后重启不丢已落盘帖、不重复投递回合 |

### 1.3 📏 量化约束

| 项 | 数字 | 性质 | 依据 / 说明 |
|---|---|---|---|
| 房间数 | ≤ 50 | 假设 | 单人管理上限 |
| 成员 / 房间 | ≤ 10 | 假设 | 与原型「至少 1 个」对齐 |
| bot 总数 | ≤ 30 | 假设 | 每 bot 一个常驻会话（**设计 003 取代**：每 (bot, 房间) 一个会话，全局同时打开 ≤ 10，可配置） |
| 消息 / 房间 | 10k 警告、50k 重评估、100k 触发 ADR-3 移除条件 | 假设 | 唯一口径；不自动删 |
| 单帖正文 | ≤ 16 000 码元 | 假设 | 与 Orca 回复裁剪 16k 对齐（`orca/src/shared/bots/bot-group.ts:131-144`） |
| 补课上下文 | ≤ 24 000 码元（JSON 序列化后） | 证实 | `BOT_GROUP_CONTEXT_MAX`（`bot-group.ts:186`） |
| 补课读取窗口 | 最近 40 帖 | 证实 | `orca/src/main/bots/bot-group-turn-reservation.ts:29-41` |
| 回合消息体（dsh-agent） | 24k 补课 + 16k 原帖 + 规矩段 ≈ 45k 码元 | 推断 | 人设走 systemPrompt，不占正文 |
| 回合消息体（cli-acp） | ≈ 45k + SOUL 8k + MEMORY 4k + skills 2k ≈ 59k | 推断 | ACP 无 system prompt 入口，拼入正文 |
| SOUL.md | ≤ 8 000 码元 | 决定 | 编辑页保存时校验，超出拒存 |
| MEMORY 增量 | ≤ 4 000 码元 | 决定 | 超出截尾，尾部标记「已截断」 |
| skills 列表 | ≤ 2 000 码元 | 决定 | 只注入名字 + 一句话描述 |
| 并发回合 / bot | 1 | 决定 | Orca 每 bot 一会话、一 operationId（**设计 003 取代**：每 (bot, 房间) 1 个并发回合，不同房间并行） |
| 并发回合 / 房间 | ≤ 成员数（每 bot 1） | 推断 | 由上一行推出 |
| 交接链深度 | ≤ 3（按根帖计） | 决定 | 超过不再交接，写系统帖。**已被 `DECISIONS.md` O 修订**：可配（`handoffs.depthMax`，默认 3、硬上限 64）；邮件 id 过 `LIMITS.mailIdMax = 96` 码元用 `hash16`，存储文件名 ≤ ~150 字节 |
| worker 并发 / bot | ≤ 3 | 假设 | 3 个 worktree + 3 个子进程 |
| worker 并发 / 全局 | ≤ 8 | 假设 | 单机 CPU/内存保护 |
| 单存储记录文件 | ≤ 10 MB | 假设 | 分块后实际 ≈ 100 KB（见 1.4） |
| 工单总数 | ≤ 500 | 假设 | 单记录 ≤ 200 KB（事件 ≤ 500 条） |
| 房间命令队列 | ≤ 64 / 房间 | 决定 | 满则拒收（429） |
| 系统命令队列 | ≤ 16 / 房间 | 决定 | 满则阻塞投递者，不丢弃；执行器内禁止 await 本队列 |
| 全局待投递回合 | ≤ 100（所有 bot 合计） | 决定 | 1.5 步原子预占，满则拒收不落帖；wake / handoff / 重放在 `turns.reserve` 入口同样预占（1.5 表、4.4） |
| EventBus 环形 | 1024 事件 | 决定 | 单环形 + 每连接游标 |
| 单命令驻留 | < 50 ms @ 受众 ≤ 3；< 200 ms @ 受众 = 10 | 决定 | 执行器内不做 IO 等待 agent；手算见 1.4 |
| 进度事件 | ≤ 1 / 秒 / 卡 | 决定 | 合并 ≥ 1 s 写一次，经系统命令队列 |
| ask 开卡超时 | 30 s | 决定 | 超时 → 重写卡 |
| ask 写卡重试 | 3 次，5 s / 15 s / 45 s | 决定 | 由 items 泵同一实例驱动；耗尽 → 系统帖 |
| 峰值帖写入 | ≤ 1 帖 / 秒 | 假设 | 人手速 + bot 回复落帖 |
| 发帖 → 「思考中」 | < 300 ms（不含 agent 首字） | 假设 | 本地进程内调用 |
| SSE 事件到浏览器 | < 1 s | 假设 | 同机 loopback |
| 回合上限 | 30 分钟累计运行时长 | 假设 | 审批 / 提问等待暂停计时（`TurnRecord.runningMs`）；超时取消 |
| worker 上限 | 2 小时 | 假设 | 超时终止 |
| 审批卡 / 提问卡等待 | 无超时 | 决定 | 回合被取消则卡变「已取消」 |

### 1.4 🧮 量级手算（差距 >10 倍直接裁决）

| 对比 | 手算 | 差距 | 裁决 |
|---|---|---|---|
| 帖子日志：每房间一记录 vs 分块（200 帖/块） | 10k 帖 × 500 B = 5 MB / 次重写 vs ≈ 100 KB。JSON 后端整文件重写（`dsh/packages/storage/storage-json/src/single-unit.ts:153-160`） | 50× | 分块 |
| 变更推送：1 s 轮询 vs SSE | 50 房间 × 200 KB = 10 MB/s vs ≈ 1 KB / 事件 | >1000× | SSE；轮询只做兜底 |
| 消息流渲染：全量 vs 分页 200 | 10k DOM 节点 vs 200 | 50× | 首屏只取尾部 200 |
| 唤醒：`schedule.submit` vs `agent.followup` | 前者 60 s 下限（`dsh/packages/schedule/schedule/README.md:59,346`） | >60× | `followup`（`dsh/packages/core/agent/src/runtime-types.ts:252`） |
| 单命令落盘：1 + N 次 `writeAtomic` | N = 受众数 ≤ 10；帖块 ≈ 100 KB / 次，turn 记录（含 24k 码元快照）≈ 30–70 KB / 次；SSD 估算 1–3 ms / 次 → N=3 ≈ 4–12 ms，N=10 ≈ 11–33 ms；p99 按 4× 计，N=10 可达 100+ ms | 机械盘 / fsync 再 ×10 | 约束改为「< 50 ms @ N ≤ 3；< 200 ms @ N = 10」；S1 实测校正 |

### 1.5 💾 写入点：耐久性与一致性档位

档位词表：**强** = 单记录原子且读己之写｜**最终** = 可经重放 / 重拉收敛｜**弱** = 可能丢最后一笔。

| 写入点 | 存储 | 耐久性 | 一致性 | 崩溃 / 失效时 |
|---|---|---|---|---|
| 帖子追加、卡态变更 | 表 `posts`（分块） | 单记录原子（`dsh/packages/storage/storage-json/src/atomic.ts:24-40`） | 强 | 要么全有要么全无 |
| 回合预留 / 状态 | 表 `turns` | 单记录原子 | 强 | 启动结算（5.3） |
| 房间元数据 | 表 `rooms` | 原子 | 强 | — |
| bot 注册表 | 表 `bots` | 原子 | 强 | — |
| 工单 + 事件 | 表 `items` | 原子，事件只追加 | 强 | 邮标 `owed` 可重发 |
| 工单提问 `items.ask` | 表 `items` | 原子 | 最终 | `opening` 超时 30 s → 重写卡；写卡重试 3 次（5 / 15 / 45 s），耗尽 → 系统帖 |
| peer mail | 表 `mails` | 原子 | 最终 | `handoff` 在执行器内同步写为 `sent`（无 owed 态）；`handoff_result` 以 `owed` 写入，enqueue 成功 → `sent`；崩溃 / 入队失败后 `owed` 由启动扫描重投 |
| 全局待投递计数 `turns.pending` | host 内存（原子 add / sub） | — | 强（预占在写盘前） | 重启按 `reserved` 回合重建 |
| 派工记录 | 表 `dispatches` | 原子 | 强 | `running` 无进程 → `unknown` |
| 白名单 | 表 `allowlist` | 原子 | 强 | — |
| 命令去重 `commands` | 表 `commands` | 原子 | 强 | 24 h 或 1000 条淘汰 |
| 后端会话引用 `backends` | 表 `backends` | 原子 | 弱 | 丢失后重 open |
| bot 家目录 SOUL/MEMORY | 文件系统 | writeAtomic，每 bot 串行队列 | 弱 | 崩溃丢最后一笔 |
| worktree | git | 外部系统 | 弱 | 启动扫目录 |
| `RoomIndex`（摘要、未读、帖数） | host 内存 | — | 最终 | posts 写事件失效 |
| `TurnBoard`（运行中回合、状态灯） | host 内存 | — | 最终 | 重启重建 |
| client store | 浏览器内存 | — | 最终 | SSE 缺号 / `resync` → 重拉 |

多记录间**无事务**。固定顺序写「意图记录」，崩溃由启动重放收敛。全局待投递计数在任一写盘之前先原子预占（I17），失败则回滚预占、不落任何记录：

| 路径 | 顺序 | 崩溃在哪一步 | 恢复 |
|---|---|---|---|
| 回合投递 | `reserved` → 投递 → `delivered` | 任意 | 启动扫 `reserved` 重放；`delivered` 问后端结算 |
| 发帖命令 | 预占全局计数（1.5）→ `posts.append` → `turns.reserve(preReserved:true，不再 add)` → 推 FIFO（4）→ 返回 | 1.5 / 2 / 3 | 1.5 失败不落帖；2 失败不落帖；3 失败删 turns 记录、帖保留、写系统帖「未唤醒任何成员，请重新 @」；三者都由执行器释放预占、不写 `commands` 表 |
| 派工 | `dispatches=running` → spawn | 任意 | 启动扫进程 / 目录 |
| 工单唤醒 | `ItemEvent.mail=owed` → enqueue 成功 → `sent` → 执行器 reserve（内含预占）→ 推 FIFO | enqueue 后、标记前；reserve 后、推 FIFO 前 | 重复 enqueue 经 operationId 幂等；`reserved` 由 F17 重放 |
| 提问 ask | `items.ask{state:'opening'}` → 写提问卡（重试 3 次）→ 回写 `questionPostId` 置 `open` | 卡未写 | 启动扫 `opening` 超 30 s → 重写卡 |
| 回答 answer | `items.answer` → reserve 回合 → 改卡态 | 卡态未改 | 启动重放按 `items.answer` 补卡态 |
| 交接 handoff | `turns.markDone` → `handoff.plan` → 写 `mails(sent)` → reserve 目标回合（内含预占）→ `handoff.commit` 标 `handedTo` → 推目标 FIFO → 写交接帖 | 任一 | `done` 且 `handoffEvaluated=false` → 启动 `handoff-eval` 重跑 plan / commit（I3 幂等）；已 reserve 未 commit → F17 重放；已 commit 未写帖 → 按 `handedTo` 补交接帖 |
| 交接回流 handoff_result | `handoff.reply(reject)` 写 `mails(owed)` → enqueue `handoff-result` 成功 → 执行器 reserve → 推 FIFO → 标 `sent` | enqueue 失败 / 崩溃 | `owed` 启动扫描重投（5.3） |
| 审批 | sink `onApproval` 返回 Promise → `approval.record` → 写审批卡 → 浏览器 decide → `approval.resolve` 结算 Promise → 改卡 | 任一 | 未决审批随回合终态以 `cancelled` 结算（F9） |

### 1.6 ✂️ 砍掉的语义（摘要，详见末节）

多用户 / 多租户、跨机、强事务、外部连接器、多模型预设、bot 模板、Worker 面板、帖子删改、消息自动清理。

G1 自查：☑ 每条约束有数字 ☑ 每个写入点有档位 ☑ 砍掉的语义已记录。

---

## 🧩 A2 领域模型与边界

🎯 **一句话结论：十六个术语、二十七个模块；每张表只有一个写模块；四类模型在边界处显式映射。**

### 2.1 📖 术语表

| 术语 | 英文 / 类型 | 一句话定义 | 权威数据在哪 |
|---|---|---|---|
| Bot | `Bot` | 持久角色。有名字、头像色、家目录、工作目录列表、绑定的 agent | 表 `bots` |
| 家目录 | `homeDir` | bot 的 SOUL.md / MEMORY.md / skills/ 目录。不放代码。路径 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`（决定 13） | 文件系统 |
| 工作目录 | `workingDirs` | bot 可动的仓库路径列表。**权威**，可多个（决定 12） | `Bot.workingDirs` |
| 房间 | `Room` | 一组成员 + 回复模式 + 可选的房间默认路径。没有代码工作目录（决定 12） | 表 `rooms` |
| 房间默认路径 | `defaultWorkingDir` |（003 起统一叫「房间工作目录 / 房间目录」，字段不变；#11） 房间可选的默认 cwd。只作派 worker / 建会话的默认值，不并入任何成员的 `workingDirs`（决定 12） | `Room.defaultWorkingDir` |
| 帖子 | `Post` | 房间流里的一条。人帖、bot 帖、系统帖、卡片帖 | 表 `posts`（分块） |
| 卡片 | `Card` | 帖子上的可变负载：审批 / 提问 / 进度 | `Post.card` |
| 回合 | `Turn` | 「一个 bot 对一个触发源的一次响应」。以 operationId 标识 | 表 `turns` |
| 触发源 | `Turn.trigger` | `{kind:'post', postId, roomId}` \| `{kind:'handoff', mailId, roomId, fromPostId}` \| `{kind:'handoff_result', mailId, roomId}` \| `{kind:'wake', eventId, roomId}`。四种，都带 `roomId` | `Turn.trigger` |
| 补课 | `CatchUp` | 该 bot 上次发言之后、本帖之前的房间增量。预留时冻结 | `Turn.context` |
| 受众 | `Audience` | 一帖将唤醒的 bot 集合 | 派生，不存 |
| 交接 | `Handoff` | bot 回复里 `@` 另一 bot。一帖一交 | `Turn.handedTo` + `PeerMail(type:handoff)` |
| 交接去重集 | `Turn.handedTo` | 本回合已交接过的 botId 列表 | 表 `turns` |
| peer mail | `PeerMail` | bot 间点对点消息。v1 只有 handoff / handoff_result 两种；都带 `roomId` | 表 `mails` |
| 工单 | `BotItem` | 六状态、可链接、可向人提问的工作单元 | 表 `items` |
| 工单事件邮标 | `ItemEvent.mail` | 该工单事件是否已唤醒 owner。`{state, attempts, nextAt}` | 表 `items` |
| 派工 | `Dispatch` | 「派一个 worker 到某 worktree 干活」的记录 | 表 `dispatches` |
| Worker | `Worker` | 派工拉起的执行体。子进程或子会话 | `Dispatch.worker` |
| 进度 | `Progress` | worker / 回合的步骤流 | 进度卡 `card.steps` |
| 回复模式 | `ReplyMode` | `mentions` / `bot` / `all`。仅无人被 `@` 时生效。指定成员被移出 → 自动降级 `mentions`（决定 11） | `Room.replyMode` |

### 2.2 🗂️ 模块职责（每模块一句话 + 单一权威数据）

| 层 | 模块 | 职责（一句） | 权威数据 |
|---|---|---|---|
| L0 | `shared/protocol` | HTTP / SSE / 命令的 zod schema 与 TS 类型 | 无 |
| L1 | `shared/domain` | `@` 解析、受众、补课裁剪、回合消息体、工单状态机、worker_done 校验。纯函数 | 无 |
| L2 | `host/storage` | domain 定义、打开、按表读写、启动重建索引 | domain `dsh-bot-rooms` |
| L3 | `host/bots` | bot 增删改、家目录读写、MEMORY 串行写队列、导入 | 表 `bots` + 家目录文件 |
| L3 | `host/rooms` | 房间 CRUD、房间执行器（串行）、命令编排 | 表 `rooms`、`commands` |
| L3 | `host/posts` | **帖子分块追加与卡态变更的唯一写入口** | 表 `posts` |
| L3 | `host/turns` | 回合预留（wake / handoff / 重放在 `reserve` 入口做全局预占；post 由执行器 1.5 步预占后以 `preReserved` 传入，I17）、补课快照、每 (bot, 房间) 槽位与待投递 FIFO（**已被 003 取代**：原「每 bot」；设计 011 再加分叉线表）、投递、重放、审批 resolver 持有 | 表 `turns` + 内存 `Map<botId, opId>` + 内存全局预占计数 + 内存 `Map<callId, resolve>` |
| L3 | `host/handoff` | 回复里 `@` 识别、一帖一交、拒绝回流、peer mail。写 `handedTo` 经 `Facade.turns.markHanded` | 表 `mails` |
| L3 | `host/items` | 工单事件追加、状态迁移、关闭守卫、owed 唤醒泵、ask 写卡重试 | 表 `items` |
| L3 | `host/dispatch` | 建 worktree、拉 worker、worker_done 恰一次、进度合并 | 表 `dispatches` |
| L3 | `host/approval` | 审批等待表（元数据）、审批决定编排、「总是允许」白名单 | 表 `allowlist` + 内存审批等待表（callId → {turnOpId, postId, botId}） |
| L3 | `host/ports` | `BotBackend` / `GitWorktree` / `ToolRegistrar` 端口声明（L3 共有，无实现） | 无 |
| L4 | `host/backends/dsh-agent` | 用 dsh 自带 agent 跑回合 | 表 `backends` |
| L4 | `host/backends/cli-acp` | 用 ACP 子进程跑回合 | 表 `backends` + 子进程 |
| L4 | `host/backends/skills-home` | 把家目录 skills/ 注册成 dsh skills provider | 无 |
| L4 | `host/backends/git` | `git worktree add/remove` 的 subprocess 封装 | 无 |
| L4 | `host/api` | HTTP 命令路由 + SSE 事件源 | 无 |
| L4 | `host/tools` | 模型侧工具；实现 `ToolRegistrar` 端口，由 `backends/dsh-agent` 在 create / resume 后调用把工具注册进该 bot 的 agent scope（闭包绑定 botId） | 无 |
| L4 | `host/cli` | 随包 `bot-rooms` CLI，供 ACP 子进程调用同一 Facade | 无 |
| L4 | `client/transport` | fetch 命令、SSE 订阅、重连、resync | 无 |
| L4 | `client/store` | 快照缓存、按资源失效、派生状态 | 浏览器内存 |
| L4 | `client/panel` | 主面板三栏、房间头、输入框、「将唤醒谁」 | 无 |
| L4 | `client/stream` | 消息流、补课标签、思考中占位 | 无 |
| L4 | `client/cards` | 审批卡、提问卡、进度卡 | 无 |
| L4 | `client/editor` | bot 编辑页（人设 / 记忆 / skills / 工作目录 / 导入） | 无 |
| L4 | `client/tabs` | 「Bot 工单」「成员」两组件；（003：「成员」组件改名「设置」页签，内含工作目录与成员两段；原 `MembersTab` 名保留）；工单徽标在组件头部自绘（两处入口共用） | 无 |
| L4 | `client/sidebar-bridge` | `ctx.betterSidebar.registerTab` 注册；reveal | 无 |

> `sidebar-bridge` 在 client 半区。`betterSidebar` 只在客户端上下文 provide（`bsb/src/client/index.tsx:172-177`）。

### 2.3 🏛️ 四类模型分表（不共享可变结构）

| 类 | 位置 | 内容 | 转换点 |
|---|---|---|---|
| 协议模型 | `shared/protocol` | `PostDto`、`CommandDto`、`ChangeDto`（SSE）、`StateDto`（`/state` 响应） | `host/api` 出站 `toDto`；入站 `fromDto` + zod |
| 领域模型 | `shared/domain` | `Post`、`Turn`、`BotItem`、`Dispatch`、`PeerMail`、`Audience` | 纯数据，无 IO |
| 持久化模型 | `host/storage` | `BotRecord`（含 `homeDir`、`workingDirs: string[]`）、`RoomRecord`（含 `memberIds`、`replyMode`、`designatedBotId?`、`defaultWorkingDir?`，字段表见 2.4）、`PostRecord`（含 `commandId`、`seq`、`card`）、`TurnRecord`（含 `trigger`（四种，均带 `roomId`）、`attempts`、`lastAttemptAt`、`contextVersion`、`handoffEvaluated`、`handedTo`、`depth`、`runningMs`）、`ItemRecord`（item + events[]）、`MailRecord`（含 `roomId`、`fromBotId`、`toBotId`、`srcTurnOpId`）、`DispatchRecord`、`AllowlistRecord`、`CommandRecord`、`BackendRecord` | 各 repository 读出即转领域模型；写入前反向映射并校验 |
| 视图模型 | `client/store` 派生 | `MessageRow`、`MemberRow`（含 `workingDirs`、`usesRoomDefault`）、`ItemCard`、`AudienceHint`、`BotLight` | 由 `PostDto` 等派生，只读 |

规则：
- 领域模型不 import dsh 类型。dsh 的 `Agent`、`SessionEvent` 只出现在 L4 adapter 内。
- 协议字段改名不逼持久化迁移。持久化加字段只能用 zod `.default()`，domain `version` 固定 `1`（见 ADR-3）。
- 工单状态枚举在四类模型里各写一份字面量联合。每处边界有显式 `toDto / fromDto`，用 `const _: never = exhaustive(status)` 做穷尽检查。不靠结构赋值。
- `BotLight = idle | thinking | workerRunning | waiting | error`，只在视图模型定义，由 `TurnBoard` + `dispatches` 派生（4.3）。

### 2.4 🧬 领域模型图

```
 Bot ──binds──▶ AgentRef {kind: dsh-agent | cli-acp}
  │ homeDir: $DSH_HOME/data/dsh-bot-rooms/bots/<id>/   ← 唯一写者：host/bots 队列
  │           SOUL.md / MEMORY.md / skills/
  │ workingDirs: string[]   ← 权威目录（bot 级，可多个）
  │
  ├──member of──▶ Room ──contains──▶ Post (seq 单调；落盘后仅 card 可变)
  │                 │ replyMode, designatedBotId?
  │                 │ defaultWorkingDir?  （可选；只是派 worker / 建会话的默认值，不并入成员 workingDirs）
  │                 │                   │ kind: message|system|card
  │                 │                   │ card?: { type, state, steps?, decision?, answer? }
  │                 │                   │ itemId? / dispatchId? / turnOpId?（单向引用）
  │                 └──triggers──▶ Turn ──operationId 由 trigger 派生，唯一
  │                                  │ botId, state, attempts, contextVersion, runningMs
  │                                  │ trigger: {kind: post|handoff|handoff_result|wake, roomId, …}
  │                                  │ context (补课快照, 按 contextVersion 冻结; handoff_result 为空)
  │                                  │ handoffEvaluated: bool, handedTo: botId[]（交接去重集）, depth
  │                                  └──on reply @──▶ Handoff ──▶ PeerMail(handoff) ──▶ 新 Turn
  │
  ├──owns──▶ BotItem {roomId, status ∈ 六态} ──▶ ItemEvent[] (只追加, mail: {state,attempts,nextAt}|null)
  │              │ links: dispatch|pr|url|file
  │              └ questionPostId ──▶ Post(提问卡)   单向；卡帖只存 itemId
  │
  ├──sends──▶ PeerMail {type: handoff|handoff_result, state: owed|sent,
  │            roomId, fromBotId, toBotId, srcTurnOpId}
  │
  └──dispatches──▶ Dispatch ──▶ Worker {pid|sessionId, worktreePath, branch}
                     │ state: running|succeeded|failed|unknown
                     └ progressPostId ──▶ Post(进度卡).card.steps
```

Bot / Room 字段（决定 11 / 12 / 13 的落点）：

| 记录 | 字段 | 类型 | 说明 |
|---|---|---|---|
| `BotRecord` | `id` | string | 家目录文件夹名 |
| | `name` | string | 大小写不敏感唯一（I9） |
| | `avatarColor` | string | 头像色 |
| | `homeDir` | string | `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`。按 id 经 `dshPath('data', 'dsh-bot-rooms', 'bots', id)` 派生，启动时 `mkdir -p`；记录里存绝对路径便于 reveal |
| | `workingDirs` | `string[]` | **权威**工作目录，可多个。可空 |
| | `agent` | `AgentRef` | `{kind: dsh-agent \| cli-acp, …}`；不预设模型 |
| | `paused` | boolean | 暂停的 bot 不进受众、不交接 |
| `RoomRecord` | `id` / `name` | string | — |
| | `memberIds` | `string[]` | 成员 bot 列表，≤ 10 |
| | `replyMode` | `mentions` \| `bot` \| `all` | 仅无人被 `@` 时生效 |
| | `designatedBotId?` | string? | `replyMode = bot` 时必填且必须是成员；否则 undefined |
| | `defaultWorkingDir?` | string? | 可选房间默认路径。只作派 worker / 建会话的默认值；**不**写入任何成员的 `workingDirs`（I21） |

目录取值顺序（建会话 cwd、派 worker 的 repo 省略时）：成员自己的 `workingDirs[0]` → 房间 `defaultWorkingDir` → 都没有则不设 cwd。两者都不是家目录（R6）。**设计 003 取代**：房间 `defaultWorkingDir` 优先 → 成员自己的 `workingDirs[0]` → 不设 cwd。

### 2.5 🔒 不变量清单

| # | 不变量 | 守在哪 |
|---|---|---|
| I1 | 帖子 `seq` 在房间内严格单调、无空洞 | `rooms` 执行器内分配，`posts.append` 落盘 |
| I2 | 一个 bot 同一时刻 ≤ 1 个 `delivered` 回合（**设计 003 修订**：每 (bot, 房间) ≤ 1；**设计 011 修订**：≤ 1 个 delivered **主线**回合 + ≤ `turns.maxForks` 个 delivered **分叉**回合——主线忙时来的触发从主线会话分叉、并行跑、随回合结束；线别只在内存，回合记录不变，`011-…md` N1–N3、`DECISIONS.md` M） | `turns` 独占内存 `Map<botId, operationId>`；唯一入口 `turns.acquireSlot(botId)`（011 后：`slots` 只守主线，分叉在同键的 `forks` 表，判定只在 `pump`） |
| I3 | operationId 由 trigger 派生且唯一：post → `turn:<postId>:<botId>`；handoff / handoff_result → `turn:mail:<mailId>`；wake → `turn:wake:<eventId>:<botId>` | `turns.reserve` 先查后写 |
| I4 | 同一 `contextVersion` 内补课快照只读；重放复用；人重试才重建并 `+1` | `Turn.context` 无 setter |
| I5 | 一帖最多触发一次交接判定（`Turn.handoffEvaluated` 只 false → true，commit 时置）；`handedTo` 只增不减；所有目标 reserve 成功后才写 `handedTo`；`handoff_result` 唤醒的回合 `handoffEvaluated` 预置 true（不得再交接）；深度 > 3 不交接；`done` 且 `handoffEvaluated=false` 的回合由 `handoff-eval` 命令重跑判定，重跑幂等（I3）。**已被 `DECISIONS.md` O 修订（2026-12-25）**：深度上限是插件配置 `handoffs.depthMax`（默认 3，硬上限 64）；目标回合的 `depth` 由 `handoffEval` 显式传入（交接回合 depth + 1）而非预约时回读邮件——原先先预约后写邮件，回读永远得 1、上限在 host 路径从未生效 | `rooms` 执行器编排；写入经 `Facade.turns.markHanded`（turns 写自己的表） |
| I6 | 工单 `status` ∈ {`planned`,`working`,`waiting`,`needs_you`,`done`,`canceled`}；前四为开放态；关闭前过守卫 | `items.assertOpen` / `items.close`（`orca/src/shared/bots/bot-items.ts:8-32`） |
| I7 | bot 只能改自己名下、且开放的工单；人可改任意。017 的绑定仅供挂载和填 id，权限不变 | `items.assertOpenFor` / `itemTransition` |
| I8 | 每个 `dispatchId` 的 `worker_done` 至多生效一次 | `dispatch.report` 查 state |
| I9 | bot 名大小写不敏感唯一 | `bots.rename` |
| I10 | `ReplyMode = bot` 时 `designatedBotId` 必须是成员；`setReplyMode` 不做隐式回退。唯一例外：指定成员被移出房间时，`rooms.removeMember` **在同一条命令内**自动把 `replyMode` 置 `mentions`、清空 `designatedBotId`，并写一条系统帖（房间头提示一次，决定 11）；崩溃在两者之间 → 启动扫 `rooms` 修正 | `rooms.setReplyMode` / `rooms.removeMember` + 启动扫描 |
| I11 | 补课 JSON 序列化 ≤ 24 000 码元（kept 行本身超限除外） | `domain.fitCatchUp` |
| I12 | 房间历史标为引用资料，不与指令混排 | `domain.buildTurnBody` |
| I13 | MEMORY.md 只有一个写者：`host/bots` 每 bot 串行队列，入口只有 `bot-rooms_memory_write` 工具 | `bots.appendMemory` |
| I14 | Post 落盘后仅 `card` 字段可变；卡态迁移只能走 4.5 的表 | `posts.mutateCard` |
| I15 | 四类模型的状态枚举集合相等（`Set(domain) ≡ Set(dto) ≡ …`）。017 的 `ITEM_LINK_TYPES` 在领域、协议和存储三层镜像 | 单测 `pnpm test protocol` |
| I16 | 每个 `(table,key)` 只有一个写模块；已存在块的变更只经 `KvTable.update(key, fn)`，禁止 get+put；新块创建只经 `put`，且只在 rooms 执行器内（`posts.append` 按 `seq` 判定开新块）。`update` 对缺失 key 抛 `missing-key`（`domain.ts:103,379-386`），故第 201 帖必须走 `put` | 2.2 表 + code review；自动化只锁到一半（#11 注）：`tests/storage/table.test.ts`（`update` 对缺失 key 抛 `missing-key`）、`tests/storage/posts-chunks.test.ts`（新块只经 `append` 开）；「单一写模块」本身无断言 |
| I17 | 全局待投递计数是「多写单读、原子操作」的内存状态：任一回合计入 FIFO 前必须先原子 `add` 成功（≤ 100），写盘 / 推 FIFO 任一失败必须 `sub` 回滚；只有计数 ≤ 100 时才允许推 FIFO。**每回合恰好一次 `add`、恰好一次 `sub`**：post 路径在 1.5 步由执行器 `add(受众数)`，随后 `turns.reserve(…, {preReserved:true})` 只断言不再 `add`；wake / handoff / 重放路径由 `reserve` 入口 `add(botIds.length)`。`add` 由谁做，`sub` 就由谁做：`reserve` 自己 `add` 的在自身写盘失败时自己回滚；`preReserved` 的在写盘失败时**不** `sub`，由调用者统一释放。最终计数以该次原子预占为准 | `turns.reserve`（含 `preReserved` 断言）/ `turns.pushFifo` / 各房间执行器 / 每 bot 调度器 |
| I18 | 房间执行器内禁止向本房间任何队列 enqueue 并 await；续链后续动作一律内联同步完成。系统队列的生产者不含「执行器自身」 | **#10 改正（2026-12-26）**：`enqueue` **没有**「调用者 ≠ 执行器」断言，靠 code review；有界性是：system 队列 16 且等待位 16，都满抛 `RoomQueueFull`（不丢弃、不无限阻塞；`host/rooms` `enqueue`；`tests/app/final-review.test.ts` 的 `RoomQueueFull` 用例） |
| I19 | 审批 resolver 只在 `host/turns` 持有（`Map<callId, resolve>`），元数据只在 `host/approval` 审批等待表；回合进入终态时所有未决 resolver 以 `cancelled` 结算，不悬挂 | `turns.settle`（F9）。**#10 改正**：**worker** 的审批 resolver 在 `host/dispatch`（按 `dispatchId` 分流，`rooms` 的审批路由两处）；元数据仍在 `host/approval` |
| I20 | `trigger.roomId` 必须存在且目标 bot 是该房间成员，否则 `turns.reserve` 抛 `NotMember`（post 路径在 1.5 步即拒；handoff 路径按 F31；wake 路径按 F26） | `turns.reserve` 前置 |
| I21 | `Room.defaultWorkingDir` 只是默认值：任何路径都不得把它写入成员的 `Bot.workingDirs`；设 / 改 / 清空房间默认路径不触发 `bots` 表写入。成员 tab 的「用房间默认」是显示时派生，不是数据 | `rooms.setDefaultWorkingDir` 不调 `bots`；单测「设房间默认路径后 `bots` 表无写事件」 |
| I22 | 一帖唤醒多个 bot = 每个 被 `@` 的 bot 恰一个回合（`turn:<postId>:<botId>`，I3），各自补课快照在同一 1.5 步冻结；各回合彼此不可见，回合内不得读同帖其它 bot 的回复。017 在预留前给每个被 @ 且未暂停的成员各建一张占位单，失败不拦回合 | 1.5 步按受众数一次 `add` + `turns.reserve(botIds[], snapshots, {preReserved:true})` 一次建全部回合 + `domain.fitCatchUp`（快照只含该帖之前的房间增量） |

G2 自查：☑ 职责一句话 ☑ 无跨模型共享可变结构 ☑ 无单场景抽象（`BotBackend` 有两个真实用例；`ToolRegistrar` 是 R4 的回调通道，不是业务抽象）。

---

## 🔗 A3 依赖方向与接口契约

🎯 **一句话结论：L3 模块间只有「执行器 → 叶子」一条同步边；dsh 服务只在 L2 与 L4 出现（skills 例外已移到 L4）；后端是一份端口两个适配器。**（**时点**：现为一份端口三个适配器、四种 agent kind——`claude-code` / `ccb-dev` 共用 stream-json 适配器，`DECISIONS.md` I1 / I2）

### 3.1 🧱 分层与依赖方向

```
 稳定 ▲
 L0  shared/protocol   ◀────────────────────────────┐
 L1  shared/domain     ◀── 纯函数，零 IO，不 import dsh │  client 可 import L0 + L1
 L2  host/storage      ◀── 只依赖 L0/L1 + storageDomain
 L3  bots · rooms · posts · turns · handoff · items · dispatch · approval · ports
                       ◀── 依赖 L0–L2；不直接碰 ctx.agents / ctx.subprocess
 L4  host/backends/*   ── 实现 host/ports 的 BotBackend / GitWorktree
      host/api · tools · cli ── 只依赖 Facade
      client/*         ── 只依赖 L0 + L1 + client/store
 易变 ▼
```

依赖规则：
- R1：L1 不 import 任何 dsh 包。可差分测试（ADR-10）。
- R2：L3 不直接调用 dsh 的 `agents` / `subprocess` / `approval` / `worktrees`。一律经 `host/ports`。
- R3：client 不 import host 代码。可 import L0 与 L1（L1 零 IO，R1 已保证）。
- R4：L4 模块之间互不 import（`api` 不 import `tools`）。`backends/dsh-agent` 需要把工具注册进它创建的 agent scope：经 `host/ports` 的窄回调端口 `ToolRegistrar { register(scope, botId): void }`，`host/tools` 实现、`dsh-agent` 在 `create` / `resume` 后调用。两个 L4 模块之间没有 import；`tools` 不调 `ctx.agents`。
- R5：服务获取链 ≤ 2 级。唯一命名越界点：`ctx.remote.session.openWorkspacePath`（client reveal）。移除条件：better-sidebar 暴露 `reveal()`。
- R6：agent scope 不得直写家目录。bot 的 agent cwd 指向工作目录（房间目录优先，否则成员自己的，设计 003 N1），不指向 `homeDir`；提示词明示「记忆只能用工具回写」。强隔离不做（已知限制）。
- R7：`ctx.skills.registerProvider` 只在 `host/backends/skills-home` 出现。

### 3.2 🗺️ host 侧边界图

```
            ┌──────────────────────────────────────────┐
            │  Facade（L3 唯一公开面）                    │
            │  bots · rooms · posts · turns · handoff    │
            │  items · dispatch · approval               │
            └──────┬──────────┬──────────┬──────────────┘
                   │          │          │
     ┌─────────────┘          │          └──────────────┐
     ▼                        ▼                         ▼
┌─────────────┐        ┌──────────────┐        ┌──────────────┐
│ host/api    │        │ host/tools   │        │ host/cli     │
│ HTTP+SSE    │        │ agent scope  │        │ 子进程用     │
└──────┬──────┘        └──────┬───────┘        └──────┬───────┘
       │ webServer.register      │ ctx.tools.register     │ 本地 token 路由
       ▼                        ▼                        ▼
═════════════════════ dsh 服务边界 ═══════════════════════
 storageDomain · webServer · tools · skills · subprocess

 L3 ───依赖──▶ BotBackend / GitWorktree（端口，host/ports.ts）
                 ▲ implement                   ▲ implement
        ┌────────┴───────┐             ┌───────┴────────┐
        │ backends/      │             │ backends/      │
        │ dsh-agent      │             │ cli-acp        │
        │ ctx.agents.*   │             │ ctx.subprocess │
        │ systemPrompt   │             │ ACP JSON-RPC   │
        └────────────────┘             └────────────────┘
        backends/git：git worktree（ctx.subprocess）
        backends/skills-home：ctx.skills.registerProvider
```

L3 内部依赖图（同步 import 边）：

```
                 rooms（执行器 = 编排者）
                   │ 方法调用（唯一允许的同步边）
   ┌────┬──────┬───┼───────┬──────────┐
   ▼    ▼      ▼   ▼       ▼          ▼
 bots  posts  turns handoff items  dispatch · approval
   ▲
   │（被 others 查询 bot 元数据，只读）
 turns · handoff · items · dispatch · approval · posts
   │ 需要写帖 / 预留回合 / 改工单时
   └──▶ rooms.enqueue(cmd)   ← 异步命令边，不是 import
```

允许的 L3→L3 边（穷举）：

| 边 | 类型 | 目的 |
|---|---|---|
| rooms → posts / turns / handoff / items / dispatch / bots / approval | 同步方法 | 执行器编排命令（含 `turns.markHanded` / `turns.resolveApproval` / `approval.record` / `approval.take`） |
| turns / handoff / items / dispatch / approval → `rooms.enqueue` | 异步命令 | 回调执行器，不直接写帖 / 预留 |
| turns / handoff / items / dispatch → `bots.get` | 同步只读 | 查 agent 绑定、名字、paused |
| handoff → turns（仅 `markHanded`） | 同步方法 | `handoff.commit` 编排后由 turns 写自己表（I16） |
| turns → `ports`（`BotBackend.open` / `openWorker` / `deliver` / `probeReply`） | 同步方法 | 每 bot 调度器调后端；`ports` 是无实现叶节点 |
| dispatch → `ports`（`BotBackend.openWorker` / `WorkerSession.cancel` / `GitWorktree`） | 同步方法 | 拉 worker 子会话 |

L3→`ports` 不违反 R2：`ports` 只有类型与端口声明，不 import dsh；dsh 类型只在 L4 adapter 内出现。

无环证明：同步边只从 `rooms` 出发到叶子；叶子间只有 `handoff → turns` 一条，且 `turns` 无出边到其它叶子；`turns` / `dispatch` → `ports`，`ports` 无任何出边；叶子到 `rooms` 只有异步命令，处理者仍是 `rooms` 执行器。不存在同步环。

L4 → L3 的订阅边（非 import 环）：`api` 在 `apply` 时调 `Facade.turns.subscribe` 与 `RoomIndex.subscribe`，回调只做入环（F30）。`TurnBoard` / `RoomIndex` 不是 EventBus 的生产者，而是被 `api` 订阅的源（4.4）。

### 3.3 🗺️ client 侧边界图

```
 浏览器（单入口 client bundle，inject=['betterSidebar']）
 ┌────────────────────────────────────────────────────────────┐
 │ client/panel ──▶ client/stream ──▶ client/cards             │
 │      │               │                                      │
 │      └──────▶ client/store ◀──────────────┐                 │
 │                   │  派生视图模型 + domain.mentions(提示)   │                 │
 │              client/transport              │                 │
 │                   │ fetch + SSE            │                 │
 │      client/sidebar-bridge ──▶ client/tabs ┘                 │
 └───────────────────┼────────────────────────┼─────────────────┘
                     ▼                        ▼
     /dsh-bot-rooms/api/*      ctx.betterSidebar.registerTab
     (host/api)                ctx.get('remote')?.session?.openWorkspacePath
```

- 主面板：`ctx.slots.inject('main', …)` 内 `ctx.slots.register({ name:'main', key:'bot-rooms', … })`（`dsh/packages/client/ui-plugin-manager/src/client/index.ts:134-159`；`ui-renderer/src/client/registry.ts:213-228`）。侧栏入口走 `sidebar.panellist` 同 id 行（`01/…` s3.3）。
- 两 tab：`ctx.effect(() => ctx.betterSidebar.registerTab({ id:'bot-rooms:items', title, order:40, single:true, component }))`；成员 tab `order:41`。（003：改名「设置」，`dsh-bot-rooms:members` id 不变）**不传 `badge`**：`TabDescriptor.badge` 只在底部工作台 tab 条的 `tabBadgeOf` 内求值（`bsb/src/client/Sidebar.tsx:619-632`，经 `Sidebar.tsx:779` 传入），且要求 `shellScope` 已定义；原生右栏 chip `NativeTabTitle` 只画 icon + title + unread dot，不读 `badge`（`bsb/src/client/native/tab-adapter.tsx:664-721`）；求值只随 better-sidebar 自身 store 重渲染发生，我方 client store 变化不触发。徽标在 `client/tabs` 组件头部自绘（4.3）。`apply` 时校验 `ctx.betterSidebar.version >= '0.33.0'`，不满足 → `console.error` 且不注册。id 重复抛错（`bsb/src/client/service.ts:1148-1150`）。
- reveal：`try { ctx.get('remote')?.session } catch { undefined }`——cordis 对未 inject 的嵌套属性读取会 throw，不只是 undefined（`bsb/src/client/open-in-app.ts:52-53,96-100`）。undefined 或 throw 一律按 F25 处理。取到则 `remote.session.openWorkspacePath({ path, action:'reveal' })`，按 `result.ok` 判定（`bsb/src/client/open-in-app.ts:89-100,196-204`）。
- transport：命令与 SSE URL 一律经 `ctx.betterSidebar.hostRouteUrl('/dsh-bot-rooms/api/...')`（实现为相对路径按页面 base 解析，`bsb/src/client/host-route-url.ts:40-42`）；`features` 不含 `'hostRouteUrl'` 时回退 `document.baseURI`。

### 3.4 🤝 跨边界接口契约

| 接口 | 签名（精简） | 前置条件 | 失败语义 |
|---|---|---|---|
| `Facade.rooms.post` | `post(cmd:{roomId, authorId, text, commandId}): Promise<PostResult>` | 房间存在；文本 ≤ 16k；受众按下方「受众规则」算出，受众数 ≥ 1 时一次性 `reserve` 全部 | 抛 `RoomNotFound` / `MentionInvalid` / `TextTooLong` / `HistoryUnreadable`（1.5 步）/ `GlobalTurnQueueFull`（1.5 步原子预占失败，不落帖）/ `RoomQueueFull`。步骤 3 失败：删本帖 turns 记录、帖保留、释放 1.5 步预占（由本执行器释放，`reserve` 不 sub）、写系统帖「未唤醒任何成员，请重新 @」、命令抛 500。**抛错的命令不写 `commands` 表**；client 收到 500 后丢弃本地 `commandId`，重试即新帖。`commandId` 命中 `commands` 表返回首次结果（只记成功结果，F22） |
| `Facade.rooms.markRead` | `markRead(roomId): void` | 房间存在 | 抛 `RoomNotFound` |
| `Facade.rooms.addMember` / `removeMember` | `addMember(roomId, botId): void`；`removeMember(roomId, botId): {degraded: boolean}` | 房间存在；bot 存在 / 是成员；成员 ≤ 10 | 抛 `RoomNotFound` / `NotMember` / `RoomFull`。`removeMember` 时若 `replyMode='bot'` 且 `designatedBotId=botId` → 同一命令内置 `replyMode='mentions'`、`designatedBotId=undefined`，写系统帖「X 已不在房间，回复模式改为仅回应 @」一次（返回 `degraded:true`，房间头提示一次；决定 11，I10）。不改选其它成员 |
| `Facade.rooms.setReplyMode` | `setReplyMode(roomId, mode, designatedBotId?): void` | `mode='bot'` 时 `designatedBotId` 必须是成员 | 抛 `NotMember`；不做隐式回退 |
| `Facade.rooms.setDefaultWorkingDir` | `setDefaultWorkingDir(roomId, path \| undefined): void` | 路径为绝对路径或 undefined | 只写 `rooms` 表；**不**改任何成员 `workingDirs`（I21）；路径不存在不校验（reveal 时按 F25 失败） |
| `RoomScheduler.enqueue` | `enqueue(cmd, kind:'user' \| 'system'): Promise<T>` | user 队列 < 64；system 队列 < 16；**system 类禁止由本房间执行器调用**（I18；需要后续动作直接内联同步调用） | user 满抛 `RoomQueueFull`；system 满：等等待位（≤ 16），都满抛 `RoomQueueFull`（**#10 改正**：原写「阻塞直到有空位」）；执行器抛错原样透传 |
| `Facade.posts.append` | `append(roomId, post: Omit<Post,'seq'>): Promise<Post>` | 调用者是 rooms 执行器 | 抛 `PostTooLarge` / 写盘失败按 F15。块策略：当前块未满 → `KvTable.update`；块满（200）或首帖 → 新 key `put`（`update` 对缺失 key 抛 `missing-key`，`domain.ts:103,379-386`） |
| `Facade.posts.mutateCard` | `mutateCard(postId, patch: Partial<Card>): Promise<void>` | 调用者是 rooms 执行器（经 `card-patch` / `approval-*` 系统命令）；帖存在且 `kind='card'`；迁移合法（4.5） | 抛 `PostNotFound` / `InvalidCardTransition`（不改） |
| `Facade.turns.reserve` | `reserve(trigger, botIds[], snapshots?: Map<botId, CatchUp>, opts?: {preReserved?: boolean}): Promise<Turn[]>` | `trigger.roomId` 存在且每个 bot 是该房间成员（否则抛 `NotMember`，I20）；每 bot 无同 trigger 回合。全局预占按 `opts.preReserved` 二选一（I17）：**未传 / false（wake / handoff / 重放）→ 入口原子 `add(botIds.length)`，> 100 → `sub` 回滚并抛 `GlobalTurnQueueFull`，不写盘**；**true（post 路径，调用者已在 1.5 步 `add`）→ 不再 `add`，只断言计数 ≥ `botIds.length`，断言失败抛 `InternalError`**。`snapshots` 省略时由 reserve 按 `trigger.roomId` 取最近 40 帖自算（wake / handoff）；`handoff_result` 的快照为空；`preReserved` 时 `snapshots` 必传 | 返回已存在回合（幂等）；只剩写盘，失败走 F15：删除本次已写的 turns 记录、再抛。回滚预占的责任随 `add`：`preReserved=false` → reserve 自己 `sub`；`preReserved=true` → **不** `sub`，由调用者（执行器）统一释放，避免双释放 |
| `Facade.turns.pushFifo` | `pushFifo(turns: Turn[]): Promise<void>` | 每个 turn 已 `reserved`；全局计数已预占 | 预占保证不会满；若计数断言失败（实现错误）→ 抛 `InternalError` 并释放预占 |
| `Facade.turns.markHanded` | `markHanded(opId, handedTo[]): Promise<void>`（内部同 commit 置 `handoffEvaluated=true`） | 回合存在 | 单记录原子；`handedTo` 只增；幂等 |
| `Facade.turns.resolveApproval` | `resolveApproval(callId, outcome): Promise<void>` | callId 在 `Map<callId, resolve>` 中 | 抛 `UnknownApproval`；调用对应 resolver 一次，不移除则抛 `AlreadyResolved` |
| `Facade.turns.subscribe` | `subscribe(listener(turnOpId, state)): () => void` | — | listener 抛错 → warn + 计数（不向 storage 抛） |
| `Facade.turns.acquireSlot` | `acquireSlot(botId): boolean` |（**已被 003 取代**：`acquireSlot(botId, roomId)`，`host/facade.ts`；运行时无调用方——pump 直写槽位，设计 003 N3） — | 已占用返回 false；启动重放与 handoff / wake 都经它串行 |
| `BotBackend.open` | `open(bot, sink): Promise<BackendSession>` |（**已被 003 取代**：`open({ bot, cwd, roomId? }, sink)`——带 cwd 与房间；对同一 (bot, 房间) 二次 open 交还既有会话并换 sink，`host/ports.ts`） bot 存在；agent 配置可解析。会话按 (bot, 房间) 一个，用于回合投递（设计 003 N2） | 抛 `BackendOpenError{kind, retryable}` |
| `BotBackend.openWorker` | `openWorker(bot, {worktreePath, task, sink}): Promise<WorkerSession>` |（**003 / 009 修订**：`WorkerInput` 带 `dispatchId` / `roomId`；sink 的 `onApproval` 落派工卡、`onStatus` 语义扩展，`host/ports.ts`、`host/dispatch`） bot 存在；`worktreePath` 已由 `GitWorktree.prepare` 建好；worker < 3 / bot、< 8 全局。每个 worker 一个独立子会话 / 子进程，独立 sink | 抛 `BackendOpenError{kind, retryable}` |
| `WorkerSession` | 仅 `cancel(cause): Promise<void>` | 已 open | 幂等。无 `deliver` / `probeReply`（worker 结果经 `worker_done` CLI 回报） |
| `BotBackend.probeReply` | `probeReply(bot, operationId): Promise<{text} \| {none} \| {unreadable}>` | 会话日志 / 会话文件可读 | 可读且有完整回复 → `{text}`；可读且无回复 → `{none}`；读失败（锁、半写、格式错）→ `{unreadable}` + warn，**不**按「无回复」结算（F18） |
| `TurnInput` | `{operationId, trigger, body, catchUp?}` | `trigger` 四种之一；`body` 已由 `domain.buildTurnBody` 组好 | `catchUp` 在 post / wake / handoff 回合非空（按 `contextVersion` 冻结）；`handoff_result` 为空 |
| `BackendSession.deliver` | `deliver(input: TurnInput, signal): Promise<TurnOutput>` | `input.operationId` 唯一 | 抛 `TurnFailed{reason}`；`signal` 中止抛 `TurnCancelled`；**永不**返回默认值 |
| `BackendSession.cancel` | `cancel(cause): Promise<void>` | 会话 open | 幂等 |
| `BackendSink` | `onStatus(state): void`；`onApproval(req): Promise<ApprovalOutcome>`；`onQuestion(req)`（设计 003 / S2 提问卡）；`onActivity`（设计 008 活动信号）。**#10 改正**：`onProgress` 只属 **worker**——回合会话的 `onProgress` 是 no-op（`host/turns` `sinkFor`）；turns 的 `onStatus` 只记日志，F5 的错误预算实现在 cli-acp 适配器（dsh 审批监听是 waterfall，listener 返回 Promise 由人决定来 resolve，`dsh/docs/subsystems/approval.md:152-165`）；`onProgress(step): Promise<void>` | adapter 调用。`onApproval` 由 turns 持有 resolver（I19）；`onProgress` 经 `rooms.enqueue(system: card-patch)` | `onStatus` 抛错 → warn + 计数；计数 ≥ 5 / 分钟 → 按 F5 处理本回合并关会话。`onApproval` 的 Promise 在回合终态以 `cancelled` 结算（F9）。`onProgress` 在系统队列满时阻塞（ACP 读循环背压），不丢弃 |
| `ToolRegistrar`（`host/ports`） | `register(scope, botId): void` | scope 由 `backends/dsh-agent` 刚 `create` / `resume` 得到；`host/tools` 实现 | 抛 `ToolRegisterError`；`dsh-agent` 记 warn，回合照常（工具缺席由 F1 暴露） |
| `GitWorktree.prepare` | `prepare(repo, branch): Promise<{path,baseCommit}>` | repo 是 git 仓库；分支不存在 | 抛 `WorktreeFailed{stderr}` |
| `GitWorktree.remove` | `remove(path): Promise<void>` | 目录存在 | 抛 `WorktreeFailed` |
| `Facade.handoff.plan` | `plan(post, turn): Promise<{targets, mails[]}>` | 回合 done；`turn.handoffEvaluated=false`；depth < 3；目标必须是 `post.roomId` 成员 | 无目标返回 `{targets:[]}`（调用者仍需 commit 置 evaluated） |
| `Facade.handoff.commit` | `commit(turnOpId, handedTo[]): Promise<void>` | 所有目标 reserve 成功；`mails(sent)` 已写 | 只做编排：内部调 `Facade.turns.markHanded`（turns 写自己表），再写 `mails`；幂等（`handedTo` 只增） |
| `Facade.handoff.reply` | `reply(handoffId, accept, reason?): Promise<void>` | 调用者 bot 是该 mail 目标；目标回合存在且未答 | `accept=true` → 仅标记 mail 已答，无副作用。`accept=false` → 标记已答，写 `handoff_result` PeerMail（`owed`，带 `roomId` = 源房间、`fromBotId` / `toBotId` / `srcTurnOpId`），再 `rooms.enqueue(user: handoff-result)`（执行器内 `turns.reserve({kind:'handoff_result', mailId, roomId})` + 推 FIFO + 标 `sent`）。enqueue 抛 `RoomQueueFull` / `GlobalTurnQueueFull` → mail 留 `owed`，工具返回错误（模型可稍后重调，幂等）；启动扫描重投（5.3）。抛 `NotAddressee` / `AlreadyAnswered`（同 accept 值重调不抛，幂等） |
| `Facade.items.append` | `append(itemId, event, actor): Promise<ItemRecord>` | 工单存在；`actor` 过 I7 | 抛 `ItemClosed` / `NotOwner` / `ItemHasOpenWork` |
| `Facade.items.ask` | `ask(itemId, questions): Promise<questionPostId>` | 工单开放；问题 1–5、选项 ≤ 8 | items 记录原子；开卡超时 30 s；写卡重试 3 次（5 / 15 / 45 s），由 items 泵同一实例驱动；耗尽 → `ask.state='failed'` + 系统帖 |
| `Facade.items.answer` | `answer(itemId, answers, actor): Promise<void>` | `ask.state='open'` | 抛 `AskClosed` |
| `Facade.items.markOwed` | `markOwed(itemId, eventId, {attempts, nextAt} \| 'failed'): Promise<void>` | 事件存在；由 wake 命令执行器在 `reserve` 失败时调用 | 单记录原子；`attempts ≥ 5` → 置 `failed` + 系统帖（F32） |
| `Facade.dispatch.start` | `start(botId, {repo, task, itemId?}): Promise<Dispatch>` |（**003 修订**：`roomId` 必填；显式 `repo` 允许房间目录**树**或 bot 自有目录**树**（003 N4，12-18 放宽为目录树）；设计 010 加 `followUp`，011 排除会话副本） `repo` 省略 → 取房间 `defaultWorkingDir`（决定 12），无则抛 `NoDefaultWorkingDir`；显式 `repo` 必须 ∈ 该 bot `workingDirs`；worker < 3 / bot、< 8 全局 | 抛 `TooManyWorkers` / `WorktreeFailed` / `NotYourRepo` / `NoDefaultWorkingDir` |
| `Facade.dispatch.report` | `report(dispatchId, workerDone): Promise<void>` | dispatch `running` | 抛 `AlreadyReported` / `UnknownDispatch` / `InvalidOutcome` |
| `Facade.dispatch.progress` | `progress(dispatchId, step): Promise<void>` | dispatch `running` | 抛 `UnknownDispatch` / `AlreadyReported`（已终态）。写入经 `rooms.enqueue(system: card-patch)`，同卡合并 ≥ 1 s；系统队列满 → 阻塞调用者（CLI 读循环背压），不丢弃 |
| `Facade.approval.record` | `record(callId, meta:{turnOpId, postId, botId}): void` | callId 未登记 | 重复登记抛 `DuplicateApproval` |
| `Facade.approval.take` | `take(callId): ApprovalMeta` | callId 在审批等待表 | 抛 `UnknownApproval`（不吞）；取走即删除 |
| `Facade.approval.decide` | `decide(callId, decision, alwaysAllow?): Promise<void>` | 卡 `pending` | 抛 `AlreadyDecided`。内部 `rooms.enqueue(system: approval-resolved)` → 执行器 `approval.take` → `turns.resolveApproval(callId, outcome)` → `posts.mutateCard`；`alwaysAllow` 写 `allowlist`。任一步失败抛错不吞 |
| `ToolContext.botId` | 工具按 bot agent scope 注册时闭包绑定；`execute(args)` 无 botId 参数 | — | 不可伪造 |
| `host/api` HTTP | `POST /dsh-bot-rooms/api/cmd`、`GET …/state?roomId=`、`GET …/resource?kind=&id=` | `auth:'required'`（cookie 同源，`dsh/packages/host/webserver/src/index.ts:124,781`） | 400 `{code}`；429；500 `{code:'internal'}`，不吞 |
| `host/api` SSE | `GET …/events`，id `<epoch>:<seq>` | 同上 | 断连由 client 重连；缺号发 `resync` |
| `host/cli` 路由 | `POST /dsh-bot-rooms/cli/<verb>` | `auth:'anonymous'` + 请求头 `x-bot-rooms-token` 等于启动时生成的随机 token | 401 `{code:'badToken'}` |
| `SidebarBridge.register` | `register(ctx): void` | `inject=['betterSidebar']`；`remote` 可选，缺失只影响 reveal | 重复 id 抛错不 catch |

受众规则（`domain.mentions(text, members, mode) → Audience`；决定 7 / 8 / 10 / 11，client「将唤醒谁」用同一函数）：

| 输入 | 受众 | 行为 |
|---|---|---|
| 正文（代码块外）`@` 命中 ≥ 1 个成员 | 被 `@` 的成员集合（去重） | `replyMode` 不生效。**并行**：每个被 `@` 的 bot 恰一个回合（I22）；受众 ≤ 10 时全部 `reserve` 成功或全部失败（1.5 步预占按受众数一次 `add`） |
| `@` 的名字不存在 / 有歧义，且位于开头 | — | 拒发 `MentionInvalid`，不落帖（决定 8） |
| 无人被 `@`，`replyMode = mentions` | ∅ | 只落帖，不唤醒任何 bot |
| 无人被 `@`，`replyMode = bot` | `{designatedBotId}` | 指定成员必须手选（决定 7）；该成员已不在房间 → 不应出现（`removeMember` 已降级，I10），若数据不一致则 `NotMember` 拒发 |
| 无人被 `@`，`replyMode = all` | 全部活跃且未 `paused` 的成员 | 同第一行并行 |
| 受众中含 `paused` bot | 剔除 | 提示「X 已暂停」；剔除后为空 → 只落帖 |

并行回合的约束（决定 10）：
- 每 bot 同一时刻 ≤ 1 个 `delivered` 回合（I2；设计 003 收窄到每 (bot, 房间)）。同一 bot 被两帖先后 `@` → 第二回合留在 FIFO。**设计 011 修订**：主线忙且后端能分叉时，第二回合是主线的**分叉**（并行、各自回复），只有线数已满 / 后端不能分叉 / 主线会话未就绪时才留在 FIFO。
- 各回合的补课快照在同一 1.5 步冻结，**只含该帖之前的房间增量**；同一帖其它 bot 的本轮回复不在其中，由下一轮补课（已知限制）。
- 回合落帖顺序 = 各 bot 完成顺序，不做排序；消息流按 `seq` 显示。

### 3.5 🔌 一份 `BotBackend` 端口 + 两个适配器（时点；现为三个，见页首索引）

| 关注点 | `dsh-agent` | `cli-acp` |
|---|---|---|
| 启动 | `ctx.agents.create` / `resume`（`dsh/packages/core/agent/src/index.ts:455,474`） | `ctx.subprocess.spawn`（`dsh/packages/subprocess/subprocess/src/index.ts:160`）；会话 id 存 `backends` 表 |
| 人设 | agent scope `systemPrompt.section`（`dsh/packages/preset/persona/src/index.ts:55`） | 拼入每轮任务文本开头（`01/…` R11） |
| 记忆 | 回合前 `agent.inject(外部增量)`（`runtime-types.ts:271`）。增量 = 上一回合之后由人手改 / 导入产生的差异 | 拼入任务文本 |
| 投递 | `agent.followup(body)`（`runtime-types.ts:252`） | ACP `session/prompt` |
| 结束 | `whenIdle()` + 读本回合消息 | `prompt` 的 `stopReason` |
| 重启探测 | `probeReply` 读 sessionPersistence 日志 | `probeReply` 读会话文件 |
| 审批 | scope 内监听 `approval/request`，listener 返回 `Promise<ApprovalOutcome>`（waterfall，`dsh/docs/subsystems/approval.md:152-165`）→ `sink.onApproval` 返回同一 Promise → 卡；人决定经 `turns.resolveApproval` 结算 | `session/request_permission` → 卡；应答 Promise 同样由 `turns.resolveApproval` 结算 |
| 取消 | `agent.cancel(cause)`（`runtime-types.ts:213`） | `terminate()` + graceMs 阶梯 |
| 环境 | 继承 dsh 配置 | `scrubbedParentEnv` 清洗凭证（`subprocess/src/index.ts:73-77`）；显式 `env` 注入 `DSH_BOT_ROOMS_TOKEN` |
| 工具触达 | `create` / `resume` 后调 `ToolRegistrar.register(scope, botId)`（`host/tools` 实现）→ `ctx.tools.register` 于该 bot 的 agent scope | 随包 `bot-rooms` CLI：`worker-done` / `item-update` / `item-ask` / `progress` / `memory-write` / `handoff-reply` → 本地 token 路由 → 同一 Facade |

何时不该加第三个抽象：若出现第三个后端且差异在「会话生命周期」以外，再评估；v1 不加。（**已加**：stream-json 后端，`DECISIONS.md` I2——差异恰在会话生命周期：每回合一个进程；本条留作历史）

G3 自查：☑ 无环（3.2 边穷举）☑ 接口有失败语义 ☑ 抽象有第二个真实用例。

---

## 🔃 A4 数据流与失效协议

🎯 **一句话结论：业务写经房间执行器串行；块记录只经 `KvTable.update` 原子改；所有变更经单环形 EventBus → SSE；每个派生态都有显式失效条件。**

### 4.1 ✍️ 写路径

```
 入口（三条）
  A 人：POST /cmd              B 工具：defineTool / CLI → Facade      C backend 回调：回合结束 / 进度 / 审批
        │                             │ 写自己权威表（items/dispatch）        │
        ▼                             │ 需要写帖 / 预留 → enqueue 命令         ▼
   用户命令队列（64/房间）◄───────────┘                            系统命令队列（16/房间，满则阻塞 C；执行器自身不投）
        └──────────────┬───────────────────────────────────────────┘
                       ▼
             房间执行器（每房间 1 个，串行；单命令驻留 < 50 ms @ 受众 ≤ 3）
  发帖命令：
   1.  domain.mentions(text, members, mode) → 受众（规则表见 3.4）
       开头 @ 无匹配 / 歧义 → 抛 MentionInvalid，不落帖
       有人被 @ → 被 @ 的成员集合，replyMode 不生效；无人被 @ → 按 replyMode（mentions=∅ 只落帖）
       受众 ≥ 2 → 并行：每 bot 恰一个回合（决定 10，I22），不是串行、不是只取第一个
   1.5 对每个受众 bot 纯读算补课快照（最近 40 帖 + 已完成回复）
       快照只含本帖之前的增量；同帖其它 bot 的本轮回复不在内，由下一轮补课
       读失败 → HistoryUnreadable，不落帖
       全局计数原子 add(受众数)：> 100 → sub 回滚 → GlobalTurnQueueFull，不落帖（I17）
       非 post 路径（wake / handoff / 重放）的同一预占在 turns.reserve 入口做；post 路径随后以 preReserved:true 调 reserve，不再重复 add（I17）
   2.  posts.append(roomId, post)              ← 已有块 KvTable.update(<roomId>#<chunk>)；块满 / 首帖 → put 新块
       失败 → 释放预占，抛 F15
   2.5 设计 017，addressed 且启用自动建单时，对每个受众调用 items.create({sourcePostId, mail:false})
       首行作标题，逐成员失败记 item.placeholderFailed，继续预留，不在正文写工单 id
   3.  turns.reserve({kind:'post', postId, roomId}, audience, snapshots, {preReserved:true}) ← 只写盘、不再 add（I17）；一次为全部受众建回合（turn:<postId>:<botId>）
       失败 → 回收本轮刚建且未使用的占位单，跳过总结，删本帖 turns 记录、帖保留、写系统帖「未唤醒任何成员，请重新 @」、抛 F15
       预占由本执行器在此释放（reserve 自己不 sub，避免双释放）
   4.  turns.pushFifo(opIds)  ← 预占已保证 ≤ 100；计数断言失败 = 实现错误 → InternalError + 释放预占
       → post.accepted 后异步排队总结，执行器不等待模型。整份结果校验通过后才逐人更新或回收
       → 返回（预占转为 FIFO 占位，由调度器 deliver 后释放）
                       │
   回合结束 / 写卡 / 交接 / 审批命令：（见续链）
                       ▼
            domain/changed（持久化确认后，同域有序）→ api 只做入环
```

预占生命周期（每回合恰好一次 `add`、一次 `sub`，I17）：`add` 只在一处——post 路径在 1.5 步（执行器），wake / handoff / 重放路径在 `turns.reserve` 入口；post 路径随后以 `preReserved:true` 调 `reserve`，`reserve` 不再 `add`。`sub` 的归属与 `add` 相同：post 路径由执行器在 (a) 步骤 2 / 3 失败时释放（`reserve` 写盘失败自己不 `sub`），其它路径由 `reserve` 在自身写盘失败时回滚、执行器不再重复释放；成功路径统一在 (b) 调度器 `deliver` 之后，(c) 调度器重放跳过 / 回合 `failed` 且回合从 FIFO 移除时释放。**最终计数以该次原子预占为准**。

```
 每 bot 调度器（turns 独占）：循环取 FIFO 头
   acquireSlot(botId) 失败 → 等下一轮；成功 → 标 delivered → 释放该回合的全局预占 → backend.deliver(TurnInput)
   一帖 @ 多个 bot = 多个调度器各取一个回合同时跑（并行，决定 10）；同一 bot 的两个回合仍由槽位串行
   F2 的 30 min = 累计运行时长（runningMs）：sink 收到 onApproval / 提问卡 open 时暂停，卡终态时恢复
   结束 / 失败 / 取消 → 未决审批 resolver 以 cancelled 结算 → 释放槽位 → enqueue(system: turn-finished) → 取下一个
   启动重放入队时：若该 opId 已 delivered / done → 直接丢弃（二次出队保护）
```

回合结束续链（在房间执行器内串行，后续动作一律内联，不向本房间队列 enqueue）：

```
 turn-finished(output)
   1. posts.append(bot 回复帖)
   2. turns.markDone(opId)
   3. handoff-eval（内联；同一命令也由启动扫描 / 浏览器「重试交接」投递，见下）
```

handoff-eval 命令（kind：续链内联 / 启动扫描 = system；浏览器「重试交接」按钮 = user。处理体相同）：

```
 handoff-eval(turnOpId)
   前置：turn.state = done 且 handoffEvaluated = false；否则 no-op（幂等）
   1. handoff.plan(帖, turn)
      屏蔽代码块后识别 @；只唤：活跃、∉ turn.handedTo、未暂停、depth < 3、是 post.roomId 成员
      目标空 → handoff.commit(opId, [])
   2. 非空 → 写 mails(sent, roomId, fromBotId, toBotId, srcTurnOpId)   ← 先于 reserve，operationId 由 mailId 派生
      mailId 确定 = `<srcTurnOpId>:<toBotId>`，重跑得到同 mailId → 已存在的 mail 记录不重写、reserve 幂等
      （O 修订：过 `LIMITS.mailIdMax` 码元时源 id 换成 `hash16(srcTurnOpId)`；步骤 3 的 reserve 由 handoffEval 传 depth = turn.depth + 1）
   3. turns.reserve({kind:'handoff', mailId, roomId, fromPostId}) 对全部目标（内含全局预占）
      任一失败 → 不 commit，handedTo 不变，写系统帖「交接未完成」（F31，人点重试 = 再投 handoff-eval）
      已 reserve 成功的目标由 F17 / 下一轮 handoff-eval 续投，不丢
   4. 全部成功 → handoff.commit(handedTo)（内部 turns.markHanded）→ 对源回合绑定的开放单按邮件幂等写 handoff 链接（失败仅记日志，017）→ turns.pushFifo(目标) → posts.append(交接帖)
   崩溃恢复：reserved 未 commit → F17 重放；done 且未 evaluated → 启动再投 handoff-eval；已 commit 未写帖 → 补交接帖
```

交接回流链（目标 bot 拒绝；无 handoff 泵）：

```
 tools → handoff.reply(mailId, accept=false)
   → 写 handoff_result mail(owed, roomId=源房间, fromBotId, toBotId=源 bot, srcTurnOpId)
   → rooms.enqueue(user: handoff-result) 成功 → mail 标 sent
   → 执行器：turns.reserve({kind:'handoff_result', mailId, roomId})（快照为空）→ pushFifo(源 bot)
   enqueue / reserve 失败 → mail 留 owed，工具返回错误；启动扫描重投（5.3）
   目标回合消息体末尾附：「接受请调 handoff_reply(accept=true)，拒绝调 accept=false」
```

审批链：

```
 backend → sink.onApproval(req) 返回 Promise（turns 持有 Map<callId, resolve>）
   → turns enqueue(system: approval-requested)（调度器侧投递，非执行器）
   → 执行器：approval.record(callId, {turnOpId, postId, botId}) → posts.append(审批卡)
 浏览器 → approval.decide → rooms.enqueue(system: approval-resolved)
   → 执行器：approval.take(callId) → turns.resolveApproval(callId, outcome) → posts.mutateCard(决策)
 回合终态仍有未决 resolver → turns 以 cancelled 结算，卡变 cancelled（F9）
```

工单唤醒链（独立于回合结束，由 items 自己的泵驱动）：

```
 工具 / CLI → items.append → Event.mail = {state:'owed', attempts:0, nextAt:now}
     → items 泵（全局单实例；即时信号 + 30 s 定时器只做唤醒，发送只在泵内串行）
     → rooms.enqueue(user: wake) 成功 → mail.state='sent'
     → 执行器：turns.reserve({kind:'wake', eventId, roomId})（内含预占；快照 = 工单所在房间最近 40 帖）
              → pushFifo(owner bot)（消息体 = 工单摘要 + 快照）
     enqueue 失败（RoomQueueFull）→ mail 保持 owed，attempts+1，nextAt 按 30/60/120 s 退避，单条 ≤ 5 次（F26 / F32）
     执行器内 reserve 抛 GlobalTurnQueueFull → items.markOwed(eventId, attempts+1, nextAt)，泵按同一退避重投（F32）
     执行器内 reserve 抛 NotMember → 该事件 mail 置 {state:'failed'}，写系统帖「工单 owner 已不在房间」，不再重试
```

进度卡写链（唯一路径，经系统命令队列）：

```
 worker CLI progress → dispatch.progress → rooms.enqueue(system: card-patch)  ┐
 backend sink.onProgress ──────────────────────────→ rooms.enqueue(system: card-patch)  ├→ 执行器 posts.mutateCard → KvTable.update   ← worker 的；回合会话的 onProgress 为 no-op（#10）
 系统队列满 → 阻塞投递者（CLI / ACP 读循环背压），不丢弃；同卡合并 ≥ 1 s（≤ 1 次 / 秒）；等等待位（≤ 16）后仍满则抛 `RoomQueueFull`（#10 改正：有界，不是无限阻塞）
```

### 4.2 👀 读路径

```
 浏览器                                   host/api                         storage（内存读，同步）
 ────────────────────────────────────────────────────────────────────────────────────────
 首次 / 切房间 ──GET /state?roomId──▶ 组装快照 {atSeq, bots, rooms, posts 尘200, items, turns}
                                                      │
 SSE /events ◀──EventBus 单环形 1024（epoch:seq）◀── api 订阅 domain/changed，只入环
      │                                                │ api 持有「表 key → 资源」映射
      ├─ id 连续 → store 标脏 (kind,id) → GET /resource?kind=posts&roomId=&beforeSeq=
      │                                     kind=item|turn|bot|room|dispatch&id=
      ├─ Last-Event-ID 的 epoch ≠ 当前，或 seq < 环形最旧 → 立即 resync
      ├─ 收到 resync → GET /state → 应用快照 → 丢弃 ≤ atSeq 的事件 → 游标 = atSeq
      ├─ kind='room'（非持久，载荷直接带摘要与未读数）
      └─ kind='turn'（非持久，思考中 / 状态灯）
```

- `domain/changed` 仅进程内（`dsh/packages/storage/storage-domain/README.md:139-146`）。api 经 `Facade.turns.subscribe` / `RoomIndex.subscribe` 订阅（L4 → Facade 订阅边，3.2）。
- `/state` 的 `atSeq` 在读取任何表之前采样；组装期间到达的事件 `seq > atSeq`，应用快照后照常应用。先组装再取 seq 会把组装期间的事件吃掉。
- `EventBus.publish` 自身不得抛。投递失败 → `console.error` + 所有连接标脏发 `resync`（F30）。
- 读不阻塞写：读走内存快照（`domain.ts:43-108`）。

### 4.3 🧹 缓存 / 派生状态失效表

| 派生态 | 位置 | 由什么算出 | 失效条件 | 崩溃后 |
|---|---|---|---|---|
| 补课快照 `Turn.context` | 表 `turns` | 最近 40 帖 + 已完成回复（1.5 步） | 按 `contextVersion` 冻结。启动重放复用；人重试重建并 `contextVersion+1` | 持久 |
| `Post.turns` | 不存 | turns 表按 `trigger.postId` 派生 | turns 写事件 | — |
| `RoomIndex` | host 内存 | posts 写入 | 每次 posts 写事件 → SSE `kind='room'`；`markRead(roomId)` 只清当前房间 | 启动扫尾部块重建 |
| `TurnBoard` / `BotLight` | host 内存 | turns 写事件 + backend sink + dispatches | 回合 done / failed / cancelled；backend 断连 | 启动重建 |
| `BotLight` 映射 | 同上 | 有审批 / 提问待答 → `waiting`；有 worker → `workerRunning`；槽位占用 → `thinking`；上回合 failed → `error`；否则 `idle`（优先级从左到右） | 同上 | — |
| worker 进度 | 进度卡 `card.steps` | `dispatch.progress`（CLI）/ backend `onProgress`，都经系统命令 `card-patch` | 每卡合并 ≥ 1 s 写一次（≤ 1 次 / 秒）；系统队列满 → 等等待位（背压，≤ 16），不丢弃；等待位也满则抛 `RoomQueueFull`（**#10 改正**：原写「不抛」；不走用户队列） | 按最后落盘态 |
| 工单徽标 | client store（自绘） | items 表当前房间的非终态计数；由 `client/tabs` 两组件头部自行渲染（不依赖 `TabDescriptor.badge`，3.3） | items 任一 key 变化（SSE 事件）；与右栏列表同口径 | 重拉 |
| 「将唤醒谁」提示 | client store | `domain.mentions(draft, members, mode)`，与 host 同一函数；多个 `@` 全部列出（并行，决定 10） | 每次输入 / 成员变 / 模式变 | — |
| 房间头「回复模式」标签 | client store | `Room.replyMode` + `designatedBotId`；`removeMember` 返回 `degraded:true` 或收到该系统帖 → 头部 toast 一次「X 已不在房间，回复模式改为仅回应 @」 | rooms 事件；提示只弹一次（按系统帖 `postId` 去重），不常驻 | 重拉 |
| 成员 tab 行（`MemberRow`） | client store | 成员列表 × `Bot.workingDirs` × `Room.defaultWorkingDir`。顶部一行显示房间默认路径（没有则「未设房间默认路径」）；每行显示该成员自己的路径（可多个，逐条可 reveal）；成员 `workingDirs` 为空 → 显示「用房间默认」（房间也无则「无工作目录」）。不把房间默认路径写进行数据（I21） | bots / rooms 任一 key 事件；切房间 | 重拉 |
| `commandId → 结果` | 表 `commands` | 命令**成功**完成（只记成功结果；抛错的命令不写） | 24 h 或 1000 条淘汰 | 持久 |
| 审批 resolver 表 | `host/turns` 内存 `Map<callId, resolve>` | sink `onApproval` 放入 | `resolveApproval` 取走；回合终态以 `cancelled` 结算（I19） | 随回合终态清空；重启后 `delivered` 结算走 F18 |
| 审批等待表（元数据） | `host/approval` 内存 | 执行器在 `approval-requested` 命令内 `approval.record` | `approval-resolved` 命令内 `approval.take` | 丢失 → F18 结算时卡标 `cancelled` |
| client 快照缓存 | client store | `/state` + `/resource` | 对应 `(kind,id)` 事件；`resync` 全量 | 重拉 |
| skills 列表 | dsh skills 服务 | 家目录 skills/（`$DSH_HOME/data/dsh-bot-rooms/bots/<id>/skills/`） | 导入后 `control.invalidate()`（`dsh/packages/skill/skill/src/index.ts:405-409`） | — |
| agent 会话句柄 | `backends/dsh-agent` 内存 | `agents.resume` | 空闲 30 min dispose，dispose 前检查该 bot FIFO 非空则跳过；与 `acquireSlot` 同一 bot 锁内互斥（**已被 003 取代**：会话缓存在 `host/turns` 的 LRU（`sessions.maxOpen`），`backends` 行存 `sessions[]`；设计 011 的分叉线不进缓存） | 冷启 |
| ACP 子进程 | `backends/cli-acp` 内存 | spawn | 空闲 15 min 或崩溃；同上互斥 | 冷启 |

### 4.4 🔀 并发拓扑表

| 共享点 | 拓扑 | 生产者 | 消费者 | 有界？ | 满时行为 |
|---|---|---|---|---|---|
| 房间用户命令队列 | MPSC | 人、items 泵、`handoff.reply`（handoff-result） | 1 个房间执行器 | 64 | 拒收 429，toast「房间忙」；items mail 留 owed（F26） |
| 房间系统命令队列 | MPSC | backend sink（`onProgress` / `onApproval`）、每 bot 调度器（`turn-finished`）、提问卡（`question-requested`）、worker 卡（`worker-card`）、`items.resend` 重发唤醒、`dispatch.progress`、启动扫描（`handoff-eval`）、`approval.decide`。**不含执行器自身**（I18） | 同一执行器（优先于用户命令） | 16 | 阻塞投递者，不丢弃；执行器永不向本队列 await |
| 全局待投递计数 `turns.pending` | 多写单读，原子 add / sub；每回合恰好一次 add / 一次 sub（I17） | 各房间执行器——post：1.5 步直接 `add`；其它：经 `turns.reserve` 入口 `add`（执行器不另 add）；每 bot 调度器（释放） | `turns.reserve`（`preReserved` 时断言 ≥ botIds.length）/ `pushFifo` 断言 | 100 | `add` 后 > 100 → `sub` 回滚 → 抛 `GlobalTurnQueueFull`（post：不落帖；wake：F32；handoff：F31；重放：本轮跳过） |
| 每 bot 待投递 FIFO | MPSC，全局 ≤ 100（由上一行计数守护） | 发帖执行器、handoff-eval 执行器、wake 执行器、F17 启动重放 | 1 个 bot 调度器 | 100（预占保证） | 入队在预占之后，正常不会满；计数断言失败 = 实现错误 → `InternalError` + 释放预占。重放入队时 opId 已 delivered / done → 丢弃 |
| bot 回合槽位 | 单写 | `turns.acquireSlot` | backend 会话 | 1 / (bot, 房间)（设计 003 N3） | FIFO 等待，执行器不阻塞 |
| posts 块记录 | 多写多读 | 执行器（`append` / `card-patch` / `approval-*` / `turn-finished` 命令）——唯一写者 | `/state`、`/resource` | — | 串行化点 = `KvTable.update`（存储域写链）；新块 `put` |
| items mail 泵 | 单消费者 | items.append / 定时器 / `items.markOwed` | 泵 | 每轮 ≤ 50 条 | 留 owed |
| domain 写链 | 单链 | 执行器、各写模块、泵 | storage-domain | 上游有界：在途写 ≤ 房间 50 + 泵 1 + 调度器 ≤ 30 | 写失败抛 `DomainError`；`unknown-state` 整域隔离（`domain.ts:287-313`）。怀疑：dsh 写链自身排队是否无界，需读 `domain.ts:344-350` |
| EventBus | MPSC | api（唯一入环者：`domain/changed` + `turns.subscribe` + `RoomIndex.subscribe` 回调） | 每个浏览器连接的游标 | 环形 1024 | 覆盖最旧 → 落后游标收到 `resync` |
| 每连接 SSE 写出 | SPSC | EventBus 游标 | socket | 写出缓冲 256（仅 socket 缓冲上限） | `res.write` 返回 false → 暂停取事件，`drain` 恢复；256 不作为 resync 条件（F20 以游标落后为准） |
| ACP stdio 事件流 | SPSC | 子进程 stdout | 1 个 adapter 读循环 | 解析队列 64 | 背压：暂停读流 |
| worker 池 | 每 bot ≤ 3，全局 ≤ 8 | dispatch | 子进程 / 子会话 | 3 / 8 | 拒绝新派工 |
| MEMORY 写队列 | 每 bot SPSC | `bot-rooms_memory_write` 工具 | 1 个写者 | 16 | 工具返回错误，不静默丢 |
| 审批等待表（approval，元数据） | 单写 / 单消费 | 执行器 `approval.record`（由 `approval-requested` 命令触发） | 执行器 `approval.take`（由 `approval-resolved` 命令触发）；浏览器命令是第二个写者（经 decide 投 resolve） | ≤ 运行中回合数 | `take` 失败抛 `UnknownApproval`，不吞 |
| 审批 resolver 表（turns，`Map<callId, resolve>`） | 单写 / 单消费 | turns 调度器（sink `onApproval` 放入） | `turns.resolveApproval`（执行器调用）；回合终态 `settle` 以 `cancelled` 清空 | ≤ 运行中回合数 | `resolveApproval` 失败抛错不吞 |

### 4.5 🃏 卡片状态迁移表（`posts.mutateCard` 校验）

| 卡型 | state 迁移 | 可变字段 |
|---|---|---|
| approval | `pending → allowed \| rejected \| cancelled \| unavailable` | `decision?: string`（拒绝理由） |
| question | `open → answered \| expired \| cancelled` | `answer?: string` |
| worker | `running → done \| failed \| terminated \| unknown` | `steps?: Step[]`（追加 + 最新一步可变） |

非法迁移抛 `InvalidCardTransition`，不改。终态不可逆。

G4 自查：☑ 每个缓存有失效条件 ☑ 每个共享点有拓扑 ☑ 读写分离。

---

## 🚨 A5 失败路径表

🎯 **一句话结论：每个跨边界调用都有检测信号、上限、幂等键和用户可见结果；没有无界队列，没有无上限重试，没有吞错。**

### 5.1 📋 失败路径表

| # | 调用 | 故障 | 检测 | 行为 | 重试上限 / 退避 | 幂等键 | 用户可见 | 恢复 |
|---|---|---|---|---|---|---|---|---|
| F1 | dsh-agent 回合 | agent 抛错 / 工具错 | `followup` 后 `turn/end` 带错或 reject | 标 turn `failed`，`attempts+1` 落盘，写系统帖 | 0（不自动重跑） | operationId | 系统帖「X 回合失败」+ 重试按钮 | 人点重试：`attempts < 3` 才允许；重建快照，`contextVersion+1`，再投。与 F17 共用 `attempts` |
| F2 | dsh-agent 回合 | 超时 30 min | 累计运行时长：`runningMs` 持久化；sink 收到 `onApproval` / 提问卡 `open` 时暂停，卡终态时恢复；与 1.3 口径一致 | `agent.cancel('timeout')`，标 `failed` | 0 | operationId | 「已超时取消」 | 同 F1 |
| F3 | dsh-agent | `agents.create/resume` 失败 | 抛 `NO_FACTORY` 等（`agent/src/index.ts:441-444`） | 不投递，turn 回 `reserved` | 2 次，2 s / 6 s；耗尽 → `failed` + 系统帖，`attempts+1` | operationId | 状态灯 `error` + 系统帖 | 修配置后重试 |
| F4 | ACP 子进程 | spawn 失败 / 立即退出 | `done` reject 或 exitCode ≠ 0（`subprocess/src/types.ts:169-196`） | 关会话，turn 回 `reserved` | 2 次，2 s / 6 s；耗尽 → `failed` | operationId | 同 F3 | 同上 |
| F5 | ACP 子进程 | 运行中崩溃 | stdout 关闭 / exit | 回合 `failed`，卡变「已中断」 | 0 | operationId | 系统帖 | 人重试 |
| F6a | ACP 协议 | 非法 JSON | 解析错 | warn + 计数；连续（中间无成功帧）10 帧 → 按 F5；成功一帧清零 | — | — | 无 | — |
| F6b | ACP 协议 | 未知方法 | 方法名不在表 | 回 JSON-RPC error `-32601`，不计数 | — | — | 无 | — |
| F7 | ACP 权限请求 | 人拒绝 | 命令 `approval.decide=reject` | 回 `reject`，回合继续 | — | callId | 卡变「已拒绝」 | — |
| F8 | 审批桥（dsh） | 无应答端 / 非法返回 | `unavailable`（fail-closed，`approval.md:119-132`） | 工具被拒，卡标 `unavailable` | 0 | callId | 卡「不可用，已拒绝」 | — |
| F9 | 审批卡等待 | 回合被取消 / 失败 / 超时 | 回合进入终态（`turns.settle`） | 所有未决 resolver 以 `cancelled` 结算（不悬挂，I19）；卡 `cancelled` | — | callId | 卡变灰 | — |
| F10 | `git worktree add` | 分支 / 路径已存在 | exitCode ≠ 0 + stderr | dispatch `failed` | 0 | dispatchId | 进度卡「创建失败」 | 人换分支名重派 |
| F11 | `git worktree add` | 目录不是仓库 / git 缺失 | exitCode ≠ 0 | 同上 | 0 | dispatchId | 同上 | — |
| F12 | worker | 超时 2 h | 计时器 | `terminate()`，dispatch `failed` | 0 | dispatchId | 卡「已终止」 | — |
| F13 | worker | `worker_done` 重复 | state 已非 `running` | 抛 `AlreadyReported` | — | dispatchId | 工具收到错误 | — |
| F14 | worker | 进程消失且无 done | 启动扫描 / exit 事件 | dispatch `unknown` | 0 | dispatchId | 卡「状态未知」 | 人选「标失败」或「重派」 |
| F15 | storage 写 | 后端写失败 | reject `DomainError` | 重试后仍失败 → 抛到 Facade；步骤 2 失败不落帖；步骤 3 失败删本帖 turns 记录、帖保留、写系统帖；均释放预占、不写 `commands` | 3 次，100 / 300 / 900 ms | 记录 key | 命令 500；步骤 3 失败另有系统帖「未唤醒任何成员，请重新 @」 | 修磁盘后重新 @ |
| F16 | storage 写 | `unknown-state` | 读写均拒绝（`domain.ts:307-313`） | 不重试；api 503 | 0 | — | 面板顶部「存储不可用」 | 重启 dsh |
| F17 | 启动重放 | `reserved` 未投递 | 启动扫 `turns` | 复用快照重投；`turns.reserve` 幂等命中已存在回合，再 `pushFifo`；并发每 bot 1、全局 ≤ 8；间隔 2 s / 6 s。全局预占失败 → 本轮跳过，下一轮再试（不计 attempts） | `attempts ≥ 3` → `failed` + 系统帖 | operationId | 「重放 N 次」日志 | — |
| F18 | 启动结算 | `delivered` 未结束 | 启动扫 `turns` | 立即 `probeReply`：`{text}` → 写回复帖 + `done`；`{none}` → `failed` + 系统帖；`{unreadable}` → 回合标 `unknown`、释放槽位与预占、系统帖「无法确认 X 是否已回复」，由人选「采用上次输出 / 重跑」，不自动 `failed`。不等 30 min | 0 | operationId | 系统帖或正常回复 | ACP 会话文件可 resume 时由人重试走 F4 |
| F19 | SSE 连接 | 断开 | `res close`（`webserver/src/index.ts:619-629`） | 清订阅 | 客户端退避 1 s → 30 s，≤ 50 次 | 游标 `<epoch>:<seq>` | 顶部「重连中」 | 50 次后「点击重连」 |
| F20 | SSE 慢消费者 | 游标 < 环形最旧（事件已被覆盖） | api 推进游标时比对 | 发 `resync`（不断开）；写出缓冲 256 只是背压阈值，不是 resync 条件 | — | 游标 | 闪一下后全量 | 自动 |
| F21 | HTTP 命令 | 鉴权 503 / 401 | 状态码 | 原样返回 | 0 | — | 「未登录」 | 刷新换 cookie |
| F22 | HTTP 命令 | 重复点击 / 重启后重发 | `commands` 表查 `commandId`（只记成功结果） | 命中 → 返回首次结果；抛错的命令不记录，client 收到 500 丢弃本地 `commandId` | — | commandId | 无 | — |
| F23 | better-sidebar 未安装 | `inject` 未满足 | cordis 把 fiber epoch 置 INACTIVE 并 unload（`dsh/vendor/cordis/src/fiber.ts:639-668`），不调用 logger；我们的 `apply` 永不执行 | 整个 client 半区不激活 | — | — | **静默**：主面板与右栏均不出现，本插件无法在 UI 提示。提示责任移到 `package.json` `peerDependencies` + 安装文档；host 半区启动时若能取到插件清单且无 `dsh-better-sidebar` → `console.error` 一次（检测接口待确认 Q17） | 安装后即激活 |
| F24 | better-sidebar 注册 | id 重复 / 版本不足 | 同步抛错（`service.ts:1148-1150`）/ `version` 检查 | 抛错不 catch；版本不足 `console.error` 不注册 | 0 | — | 控制台错误 | 修 id / 升级 |
| F25 | reveal | remote 不可用 / 读取抛错 / `ok=false` | `try { ctx.get('remote')?.session } catch { undefined }`；undefined 或 throw 一律判失败（`open-in-app.ts:52-53,96-100`） | 记 error，toast「无法打开」 | 0 | — | toast | — |
| F26 | items mail 泵 | enqueue 抛 `RoomQueueFull` | reject | mail 保持 `owed`，`attempts+1`，`nextAt` 退避 | 30 s → 60 s → 120 s，单条 ≤ 5 次 | `(itemId, eventId)` | 超限后系统帖 | 人点「重发」 |
| F27 | 提问卡 | `ask` 后工单被关 | 状态检查 | 卡 `expired` | 0 | questionPostId | 卡变灰 | — |
| F28 | MEMORY 回写 | 写文件失败 | reject | 队列保留该笔，重试 | 3 次，1 s / 3 s / 9 s | (botId, opId) | 工具返回错误 + 系统帖「记忆未保存」 | 人点重试 |
| F29 | 房间队列 | 满 64 | 计数 | 拒收 | 0 | commandId | toast「房间忙」 | 自动消化后可发 |
| F30 | domain/changed → EventBus | 入环 / 游标推进抛错 | api 监听器内 try/catch | `console.error`；所有连接发 `resync`；绝不向 dsh 抛 | 0 | — | 全量闪一下 | 自动 |
| F31 | handoff-eval | 任一目标 `reserve` 失败（含 `GlobalTurnQueueFull` / `NotMember`） | reject | 不 commit；`handedTo` 不变；`handoffEvaluated` 保持 false；写系统帖 | 0 | operationId | 系统帖「交接未完成」+ 重试按钮 | 人点重试 = 再投 `handoff-eval` 命令（I3 幂等）；重启时启动扫描也会补投 |
| F32 | items 泵 → wake | 执行器内 `reserve` 抛 `GlobalTurnQueueFull` / `NotMember` | reject | `GlobalTurnQueueFull` → `items.markOwed(eventId, attempts+1, nextAt)`，泵按 F26 退避重投；`NotMember` → mail 置 `failed` + 系统帖「owner 已不在房间」 | 同 F26 | `(itemId, eventId)` | 同 F26 | 人点「重发」/ 重新加成员 |
| F33 | CLI 路由 | token 错 / 缺 | 头校验 | 401 `{code:'badToken'}` | 0 | — | 工具 / CLI 打印错误 | 重启 dsh 换 token |
| F34 | 交接判定丢失 | 回合 `done` 但 `handoffEvaluated=false`（markDone 后、commit 前崩溃；或 F31 失败后未重试） | 启动扫 `turns` | `rooms.enqueue(system: handoff-eval, {turnOpId})` 重跑 plan / commit（I3 幂等；`mails` 已 `sent` 且 turn 已 reserved → F17 负责投递，不重复入队） | 启动 1 次；之后由人 | `(turnOpId)` | 无（自动补算）；失败 → 系统帖（F31） | — |
| F35 | handoff_result mail | `handoff.reply(reject)` 后 enqueue 失败 / 崩溃 | mail `owed` 且无对应 turn | 启动扫 `mails`：`owed` → 直接 enqueue `handoff-result`（`reserve` 幂等）；`sent` 且对应 turn 不存在 → 同样 enqueue 补建 | 启动 1 次 | `turn:mail:<mailId>` | 源 bot 收到 handoff_result 回合；失败 → 系统帖 | — |

### 5.2 🚦 队列清单（全部有界）

| 队列 | 上限 | 满时 | 证据 / 决定 |
|---|---|---|---|
| 房间用户命令队列 | 64 / 房间 | 拒收 429 | 决定 |
| 房间系统命令队列 | 16 / 房间 | 阻塞投递者；执行器自身不得投递（I18） | 决定 |
| 全局待投递计数 | 100（原子预占） | post：1.5 步拒收不落帖；wake：F32；handoff：F31；重放：本轮跳过 | 决定 |
| 每 bot 待投递 FIFO | 全局 100（由计数守护） | 预占保证不满；断言失败 = InternalError | 决定 |
| EventBus 环形 | 1024 | 落后游标 resync | resourceVersion+resync 模式 |
| SSE 写出缓冲 | 256 / 连接 | 只是写出缓冲上限：达上限即暂停取事件（背压）；不作为 resync 条件 | 决定 |
| ACP 解析队列 | 64 | 暂停读流 | 决定 |
| worker 池 | 3 / bot，8 全局 | 拒绝派工 | 假设 |
| MEMORY 写队列 | 16 / bot | 工具报错 | 决定 |
| 启动重放 | 每帖每 bot 3 次；并发 ≤ 8 | 标 failed | 决定 |
| items 泵 | 每轮 ≤ 50；单条 ≤ 5 次 | 留 owed | 决定 |
| 所有重试 | ≤ 5 次，指数退避 | — | 铁律 |

### 5.3 🔄 启动恢复流程

```
 插件 apply
  ├─ open domain（失败码 already-open / backend-not-found / version-mismatch → 抛；index.ts:103-174）
  ├─ 生成 epoch（随机串）与 CLI token
  ├─ 017 在 F18 结算前保留启动时的回合快照，用于派工恢复后补单
  ├─ 扫 turns：reserved（attempts<3）→ 入重放队列，复用快照，每 bot 1、全局 ≤ 8，间隔 2 s / 6 s
  │            reserve 幂等 + 全局预占（满 → 本轮跳过）；opId 已 delivered / done → 丢弃不入队
  │            delivered → probeReply：{text} → done + 写回复帖 | {none} → failed + 系统帖 | {unreadable} → unknown + 系统帖（F18）
  ├─ 重建全局待投递计数 = reserved 回合数（I17）
  ├─ 扫 turns：done 且 handoffEvaluated=false → rooms.enqueue(system: handoff-eval)（F34；启动 1 次）
  ├─ 扫 turns.handedTo 非空且交接帖缺失 → 补交接帖
  ├─ 扫 mails（无 handoff 泵）：owed 的 handoff_result → 直接 enqueue handoff-result（reserve 幂等补建）
  │            sent 但对应 turn（turn:mail:<mailId>）不存在 → 同样 enqueue 补建；对应 turn 已 reserved → 交给 F17，不重复入队（F35）
  ├─ 扫 dispatches：running → 查进程 / 目录 → running | unknown
  ├─ 017 按启动快照中 reserved / delivered 的交办帖回合补缺失单，异步总结仍开放的首行单，记 item.recovered{n}
  ├─ 017 AM-14 按源回合、同作者答复和交接结果校正自动单状态，不重复唤醒
  ├─ 扫 items：ask.state='opening' 且超 30 s → 重写卡（写卡重试 3 次，5 / 15 / 45 s，items 泵驱动，耗尽 → 系统帖）
  │            Event.mail=owed 且 attempts<5 → 入 items 泵；mail=failed 且 attempts ≥ 5 → 系统帖已存在，跳过
  ├─ 清孤儿（recover 第 0 步，设计 002 / 003 N6）：以 rooms / bots 两张表为准，turns → 孤儿 bot 的回合 → mails → items → dispatches → 帖子块 → backends 行的孤儿会话 → allowlist
  ├─ 扫 rooms：replyMode='bot' 但 designatedBotId ∉ memberIds → 置 mentions、清空 designatedBotId（I10 崩溃修正，不重复写系统帖）
  ├─ 重建 RoomIndex（读各房间尾部块）与 commands 查重表（最近 1000 条，只含成功结果）
  ├─ 为每个 bot 延迟 open backend（首次投递时）
  └─ register HTTP + SSE + CLI 路由（重复 (kind,path) 抛错；webserver/src/index.ts:514-527）
```

G5 自查：☑ 队列有界 ☑ 重试有上限与退避 ☑ 幂等键在契约内 ☑ 回滚到操作级（1.5 步原子预占失败不落帖；3 步失败删记录 + 系统帖）☑ 执行器不自投 ☑ 无重复投递路径（handoff 泵已删）。

---

## 🗺️ A6 切片计划 · 权衡矩阵 · ADR

🎯 **一句话结论：九个垂直切片，每片可在 dsh 里点出来、可观测、可关掉；十三个决策各有代价与移除条件。**

### 6.1 🍰 垂直切片

| 片 | 做什么 | 验证命令 | 可观测信号 | 回滚 |
|---|---|---|---|---|
| S0 🧱 脚手架 | 空包、`package.json`（`dsh.bundle`、`dsh.client`、`exports./client`）、lazy-CJS 构建、主面板空页、注册两空 tab（`single`、`order`、version 校验；不传 `badge`，3.3）、HTTP `/ping` + SSE `/events`（epoch:seq 计数器）、`hostRouteUrl` 拼 URL | `pnpm build && pnpm typecheck`；`dsh plugin --profile <p> add ./dsh-bot-rooms`；`curl -N …/api/events`；断连重连带 `Last-Event-ID` 看 resync | `bot-rooms.plugin.loaded`；会话页右栏出现两 tab；主面板「群聊」入口；SSE 每 2 s 一事件 | `dsh plugin remove`；profile 回退 |
| S1 💾 存储 + 家目录 | domain 打开（version 1）；`bots` `commands` 表；家目录读写（路径 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`，经 `dshPath('data', …)`，决定 13）；`bot-rooms_memory_write` 工具 + 串行队列；bot 编辑页（含 `workingDirs` 多路径编辑） | `pnpm test storage`（含崩溃 kill、`commandId` 重启查重；单测「新建 bot 后家目录位于 `dshPath('data')/dsh-bot-rooms/bots/<id>`」） | `bot-rooms.bot.saved`；`bot-rooms.memory.write` | 配置 `enabled:false`，域文件保留 |
| S2 👥 房间 / 帖子 / @ / 补课 + dsh-agent | `rooms` `posts` `turns` 表；执行器 + 双队列；全局预占计数；每 bot 调度器；`domain.*`（受众规则表，3.4）；`backends/dsh-agent`（经 `ToolRegistrar` 注册工具）；启动结算；成员增删 + `removeMember` 自动降级 `mentions` + 系统帖一次（决定 11，I10）；一帖多 `@` 并行回合（决定 10，I22）；单命令落盘 p50 / p99 实测（校正 1.4） | `pnpm test domain`（Orca 差分）；单测「同 bot 两帖并发 reserve → 第二个留 FIFO」；单测「一帖 @ 3 bot → 3 个回合同时 delivered、三个快照均不含彼此回复」；单测「移出指定成员 → replyMode=mentions、designatedBotId 清空、系统帖恰 1 条；再移出普通成员 → 0 条」；单测「1.5 失败不落帖」；单测「50 房间并发发帖，全局计数恒 ≤ 100」；单测「第 201 帖走 put 新块」 | `bot-rooms.turn.reserved/delivered/done`；`bot-rooms.room.replyModeDegraded`；补课字节直方图；队列深度；单命令落盘 p99 | 不注册 dsh-agent → 可发帖不唤醒 |（**#11 注**：这是降级不是回退——表与数据不动，没有可回退的迁移）
| S3 🖥️ 群聊主面板 + 消息流 | 三栏、房间头（回复模式标签 + 降级提示一次）、输入框「将唤醒谁」（L1 同函数，多 `@` 全部列出）、@ 补全、消息流（并行回合回复按 `seq` 交错显示）、思考中、补课标签、未读、`markRead` | `pnpm typecheck`；`pnpm test protocol`（client 提示与 host `MentionInvalid` 原因一致）；浏览器手测三条拒发 | `bot-rooms.ui.reject`（按原因）；SSE 延迟 p50 | 不注册 main slot → 宿主回 Conversation |
| S4 🤝 交接 | `handoff.plan/commit/reply`、`mails` 表、`handoff-eval` 系统命令（续链 + 启动补算 + 重试入口）、`turns.markHanded`、`bot-rooms_handoff_reply`、深度上限、防双唤醒 | `pnpm test handoff`（重放同帖 → 0 新回合；A→B 拒→A 回合不再交；markDone 后 kill → 重启补跑 handoff-eval；reserve 后 kill → F17 重放不重复入队） | `bot-rooms.handoff.woken/declined`；`handoff_result` mail owed 积压 | 配置 `handoff:false` → 只记 `handedTo` |
| S5 📇 Bot 工单 + 提问卡 | `items` 表、六状态、链接、关闭守卫、`bot-rooms_item_*`、提问卡、回答唤醒、owed 泵、ask 开卡超时 30 s + 写卡重试 3 次、「Bot 工单」tab（徽标在 tab 组件内自绘） | `pnpm test items`（状态迁移差分；四份枚举集合相等单测；ask 超时与重试耗尽路径） | `bot-rooms.item.status`；`bot-rooms.mail.sent`；needs_you 停留 | 不注册 item 工具 → tab 仍可读 |
| S6 🌿 派 worker | `dispatches` 表、`backends/git`、worker 槽位、进度卡（合并写）、`bot-rooms_worker_done`、启动扫 unknown | `pnpm test dispatch`；真机派一次到临时仓库 | `bot-rooms.dispatch.start/done/failed`；worker 时长 | 配置 `dispatch:false` |
| S7 📡 CLI(ACP) 后端 + 审批卡 | `backends/cli-acp`、`host/cli` + token 路由、人设拼入、审批卡（`onApproval` 返回 Promise → `approval.record` → decide → `turns.resolveApproval`）、白名单、`host/approval` | `pnpm test acp`（假 ACP 服务；审批卡 decide 后 agent 收到 outcome；回合取消后 resolver 以 cancelled 结算）；真机 Claude Code 三轮 + CLI 回报 | `bot-rooms.backend.open/failed`；审批等待时长；`bot-rooms.cli.auth.fail` | 配置禁 cli-acp → bot 标「后端不可用」 |
| S8 📁 成员 tab 路径 + 导入 | 成员 tab：顶部显示 `Room.defaultWorkingDir`（可设 / 改 / 清空，`rooms.setDefaultWorkingDir`），成员行显示自己的 `workingDirs`（空则「用房间默认」）；房间默认路径不并入成员目录（决定 12，I21）；reveal（`try { ctx.get('remote')?.session } catch`）；导入 SOUL/MEMORY/skills；`skills-home` | `pnpm e2e members`（含 remote 读取抛错走 F25；单测「设房间默认路径后 `bots` 表无写事件、成员 `workingDirs` 不变」；单测「成员无目录时行显示『用房间默认』且点击 reveal 走房间默认路径」） | `bot-rooms.reveal.ok/fail`；`bot-rooms.import.done`；`bot-rooms.room.defaultWorkingDir.set` | 隐藏 tab（`hidden:true`） |

切片纪律：每片结束跑全量 `pnpm test && pnpm typecheck && pnpm build`。S0 三项实测不过不进 S1（Q1–Q3）。

### 6.2 ⚖️ 质量属性权衡矩阵

| 决策 | 性能 | 可用性 | 可演进性 | 得分依据 | 下游代价 |
|---|---|---|---|---|---|
| 自建 HTTP + SSE（ADR-1） | 高：loopback | 中：依赖 dsh webserver | 中 | 量级 1000× 优于轮询 | 自写序列化 / 校验 / 背压；浏览器 SSE 读取无先例（S0） |
| 主面板自绘 + 双轨注册（ADR-2） | 高 | 高：不依赖会话页 | 中 | 取证：无全局 tab | 会话页 tab 显示最近选中房间，tab 头标房间名 |
| storage-domain per-record，version 1（ADR-3） | 中：每帖重写 100 KB | 高：原子落盘 | 中：加字段要 `.default()` | 量级 50× | 无事务、无索引；破坏性迁移要换域名搬迁 |
| 一份端口两 adapter（ADR-4） | 无影响 | 中：崩溃隔离到 bot | 高 | 两个真实用例 | 端口要覆盖超集；测试矩阵 ×2 |
| 卡片即帖子（ADR-5） | 中：卡态重写块 | 高：持久 | 中 | 单一存储路径 | 帖子非纯追加；写必须经 `KvTable.update`；进度要合并 |
| 房间执行器 + 预留回合（ADR-6） | 高 | 高：可重放 | 高 | Orca 已验证 | 房间内串行；执行器是编排热点，命令种类要克制 |
| 人设 systemPrompt / 记忆工具回写（ADR-7） | 高 | 高 | 中 | 单一写者 | ACP 每轮重发人设 ≈ 14k；agent 直写家目录无强隔离 |
| 工单唤醒内嵌 ItemEvent.mail（ADR-8） | 高 | 高： owed 持久 | 中 | 无第二张表 | 自管 attempts / nextAt / 泵 |
| worktree 经 `GitWorktree` 端口 + subprocess（ADR-9） | 高 | 中：无 lineage | 低 | 不依赖 experimental | 无归档回收；自管清理 |
| 补课 / @ 照抄 Orca 并裁剪（ADR-10） | 高 | — | 高：可差分 | 权威实现可测 | 差分样例要排除 `@everyone` / 远程成员 |
| 模型侧动作双通道：tools.register + 随包 CLI（ADR-13） | 高 | 中 | 中 | ACP 看不到 dsh 工具表 | 本地 token 路由 `auth:'anonymous'`；CLI 要随包发布与版本对齐 |

### 6.3 📜 ADR 列表

**ADR-1 Host→client 通道用自建 HTTP + SSE，不走 Remote namespace / `$on`**
- 背景：`$on` 白名单进不去（`dsh/packages/api/remotes/src/remote-events.ts:27-59`）；`$mount` 要 strict codec（`dsh/packages/api/gateway/src/client/index.ts:216`）。宿主路由可挂起响应做 SSE（`dsh/packages/host/webserver/src/index.ts:121-122,322`）。
- 决策：`ctx.webServer.register` 前缀 `/dsh-bot-rooms/api`，`auth:'required'`；命令 POST JSON；变更 SSE，id `<epoch>:<seq>`。
- 备选：Remote namespace（强类型、要 codegen）；WebSocket（有先例 `connection/src/client/socket.ts:47-66`，要自管升级）。
- 代价：浏览器侧 SSE 读取无先例；无 RPC 层的重试 / 取消语义，要自写；EventBus 投递失败要转 resync（F30）。
- 移除条件：dsh 发布外部可用的 typert 产物链，或 `$on` 开放自定义事件。
- 验证：S0 `/events` + 断连重连。回滚：改配置走轮询（性能降 1000×）。

**ADR-2 主面板第三栏始终自绘两 tab 组件；同时经 better-sidebar 注册到会话页右栏**
- 背景：`TabDescriptor` 无全局 tab，sessionId 来自宿主 `sidebarRight.mounted`，无会话时不渲染（`bsb/src/client/native/surface.ts:127-130`；`Sidebar.tsx:573-578`；`native/index.ts:444-445`）。
- 决策：主面板是 `main` keyed slot，第三栏直接渲染 `client/tabs`（主路径）。同时 `ctx.effect(() => ctx.betterSidebar.registerTab(...))`，让会话页右栏也有入口。
- 备选：只注册不自绘（无会话页不渲染）；只自绘不注册（违背决定 3）。
- 代价：会话页右栏 tab 显示的是「最近选中房间」，tab 头需标注房间名；两处入口共享一个 client store。工单徽标不能靠 `TabDescriptor.badge`（只在底部工作台 tab 条求值、不随我方 store 重渲染、原生 chip 不读，3.3），只能在 `client/tabs` 组件内自绘；会话页右栏 tab 头因此没有数字角标（已知限制）。
- 移除条件：better-sidebar features 出现 `globalTab`。
- 验证：S0 主面板旁与任一会话页右栏都能看到两 tab。回滚：去掉 registerTab，只保留自绘。

**ADR-3 存储用 storage-domain per-record，域 `version=1`，帖子按 200 帖分块，不自带 SQLite**
- 背景：base 已挂 json 后端（`dsh/packages/bundle/base/cordis.patch.yml:189-200`）；大记录应选 per-record（`dsh/packages/storage/storage-domain/src/spec.ts:40-47`）。version 不匹配则 open 失败（`storage-domain/src/index.ts:103-117`）。
- 决策：10 张表；加字段只用 `.default()`，不 bump version。破坏性迁移时新建域名并在启动时搬迁。
- 代价：无事务、无索引；全扫靠内存；`unknown-state` 整域隔离。
- 移除条件：单房间帖 > 100k 或表全扫 > 200 ms。
- 验证：S1 崩溃测试（写一半 kill）。回滚：换 layout 为 single（文件大 50×）。

**ADR-4 `BotBackend` / `GitWorktree` 端口在 `host/ports.ts`，`dsh-agent` 与 `cli-acp` 两适配器**（时点；第三个 `claude-stream-json` 见 `DECISIONS.md` I2）
- 背景：dsh 四个外部 provider 均 one-shot、无人审、无中间流（`dsh/packages/subagent/tool-subagent/README.md:62`）。
- 决策：端口归 L3 共有；两 adapter 实现；`backends/git` 实现 `GitWorktree`；dsh 类型不穿透 L3。
- 代价：端口要覆盖 ACP 权限 / 中间流与 dsh approval 的超集；两套测试。
- 移除条件：dsh subagent seam 支持多轮 + 人审 + 中间流。
- 验证：S2/S7 同一回合脚本两后端跑通。

**ADR-5 卡片即帖子：可变字段集显式为 `card = { type, state, steps?, decision?, answer? }`**
- 决策：审批 / 提问 / 进度卡都是 Post；只有 `card` 可变；迁移按 4.5；写入只经 `posts.mutateCard` → `KvTable.update`（新块 `put`，I16）。**所有**卡写入（sink `onProgress`、`dispatch.progress`、工具改卡、审批决定）一律投系统命令 `card-patch` / `approval-*`，由执行器调用 `posts.mutateCard`；sink 与工具不直接调 `posts`，不经用户队列。
- 备选：卡片单独表（消息流要合并两源排序）；sink 直接 `update` 不经队列（被否：L4 sink 绕过执行器写帖，违反 3.2 叶子边规则，且与 4.4 系统队列生产者矛盾）。
- 代价：帖子非纯追加；并发写靠存储域写链串行，外加系统队列这一跳；每次卡态变重写整块；进度合并窗口 ≥ 1 s，系统队列满时阻塞 sink 回调（背压）。
- 移除条件：块重写 p99 > 50 ms。
- 验证：S5/S6 并发改卡测试。

**ADR-6 每房间执行器 + 先写意图再投递**
- 背景：dsh inbox 无 operationId 去重（`dsh/packages/core/agent-loop/src/inbox.ts:94`）；Orca pending + 重放（`orca/src/main/bots/bot-group-delivery.ts:225-294`）。
- 决策：发帖在执行器内 1 → 1.5（含全局原子预占）→ 2 → 3 → 4；落帖前失败一律拒发不落帖；步骤 3 失败删 turns 记录、帖保留 + 系统帖「未唤醒任何成员，请重新 @」；投递由每 bot 调度器完成。执行器内不自投队列（I18）。
- 代价：房间内串行；执行器是编排热点；队列满拒收；步骤 3 失败时用户看到帖但无人回应，需重新 @。
- 移除条件：dsh inbox 提供幂等键。

**ADR-7 不预设模型；人设走 `systemPrompt.section`；记忆只经 `bot-rooms_memory_write` 工具回写**
- 背景：`01/…` R11；`dsh/packages/preset/persona/src/index.ts:55`；原型「轮末由 agent 回写」（`prototype/dsh-bots-prototype.html:561`）。
- 决策：选项 A。工具 → host/bots 串行队列 → writeAtomic。agent 不直写家目录（R6）。`inject` 的增量只含「上一回合之后由人手改 / 导入产生的差异」。
- 备选：选项 B（agent 直写、删 I13）—— 无法提取「记忆增量」，且多房间并发写 MEMORY.md 无仲裁。
- 代价：ACP 后端人设每轮重发 ≈ 14k 码元；R6 无强制隔离。
- 移除条件：ACP adapter 获得 system prompt 入口。

**ADR-8 工单唤醒状态内嵌 `ItemEvent.mail = {state, attempts, nextAt}`，`mails` 表只承载 peer mail**
- 背景：`schedule.submit` 60 s 下限（`schedule/README.md:59,346`）；Orca `item_events.mail`（`orca/src/main/bots/bot-items-schema.ts:68-75`）。
- 决策：owed → 泵 → enqueue 成功 → sent；wake 回合 operationId `turn:wake:<eventId>:<botId>`。peer mail（`mails` 表）**不设泵**：`handoff` 在执行器内同步写 `sent`，投递由 F17 统一负责；`handoff_result` 的 `owed` 只由启动扫描重投（F35），避免同一 operationId 被泵与重放各推一次。
- 代价：自管 attempts / nextAt；泵是单实例热点；`handoff_result` 运行期入队失败要等重启或模型重调才重投。

**ADR-9 worktree 直接 `git worktree add` 经 `GitWorktree` 端口（ctx.subprocess），不用 `ctx.worktrees`**
- 背景：`ctx.worktrees` experimental、默认不挂、create 要 dsh Agent（`dsh/docs/subsystems/worktrees.md:5,160`；`worktree/src/index.ts:181-196`）。
- 决策：`backends/git` 实现端口；两后端一致。
- 代价：无 lineage / 归档；自管 `.agents/worktrees/` 清理。
- 移除条件：worktree 服务进默认 bundle 且不要求 dsh Agent。

**ADR-10 `@` 解析、补课、回合消息体照抄 Orca 并裁剪，差分测试**
- 背景：`orca/src/shared/bots/bot-group-mentions.ts:21-95`；`bot-group.ts:125-199`；`bot-group-turn-body.ts:44-73`。
- 决策：裁掉 `everyone` / `remoteMembers` 分支；差分样例集排除这两类输入；补课不含远程答案合并。
- 代价：中文 / 全角标点的 `MENTION_END` 规则需补样例。

**ADR-11 命名统一前缀**：tab `bot-rooms:items` / `bot-rooms:members`；域 `dsh-bot-rooms`；路由 `/dsh-bot-rooms/api`、`/dsh-bot-rooms/cli`；工具 `bot-rooms_<verb>`；事件 `bot-rooms.<模块>.<动作>`。代价：工具名含 `-` 是否合法待测（Q7）。

**ADR-12 「总是允许」白名单按 bot + 工具名存 `allowlist` 表，归 `host/approval`**
- 背景：`ApprovalOutcome` 封闭四值（`dsh/docs/subsystems/approval.md:21`）。
- 代价：白名单不区分房间；误点要手动删。

**ADR-13 模型侧动作双通道：dsh-agent 用 `ctx.tools.register`（agent scope，闭包 botId）；cli-acp 用随包 `bot-rooms` CLI → 本地 token 路由 → 同一 Facade**
- 背景：ACP 子进程看不到 dsh 工具注册表（取证 map open question）；Orca `worker_done` 是 CLI 契约（`orca/src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts:145-151`）。
- 决策：token 启动时随机生成，经 `spec.env` 注入子进程；路由 `auth:'anonymous'`（仅 Host fence）+ 头校验。
- 代价：多一套 CLI 要随包发布并与插件版本对齐；token 泄漏可冒充 bot（本机单用户可接受）；cookie 鉴权不可用于子进程。
- 移除条件：dsh tools 对 ACP agent scope 可见。

G6 自查：☑ 每片可独立验证可回滚 ☑ 三轴齐备 ☑ 每决策有代价 ☑ 观测信号已定义。

---

## 🚫 显式砍掉的语义与已知限制

| 砍掉 | 含义 | 何时重新考虑 |
|---|---|---|
| 多用户 / 多租户 | 无登录、无权限 | 出现第二个使用者 |
| 跨机 / 远程成员 | 成员只能是本机 bot | Orca remoteMembers 场景出现 |
| 强事务 / 跨记录原子 | 只有「意图 + 幂等重放」 | 出现无法用重放收敛的写路径 |
| 外部连接器 | 无 Slack / IM | v2 |
| 模型预设 / bot 模板 | 不选模型，不出模板 | 用户要求 |
| Worker 面板 | 进度只在消息流 | better-sidebar 任务 tab 不够用 |
| 帖子编辑 / 删除 | 帖子只追加（`card` 除外） | — |
| 消息自动清理 / 归档 | 10k 警告、50k 重评估、100k 触发 ADR-3 移除 | —（**004 交付的是手动清空**：折叠 + 清空点、不删任何东西；自动清理仍砍掉，#11 注） |
| `@everyone` 广播 | v1 只做成员名 | 用户要求 |
| 工单指派他人 / snooze / stale | 只做六状态、链接、提问 | v2 |
| PR 刷新关闭守卫 | 只看本地 dispatch / worker | 接 forge 后 |
| 子代理嵌套派工 | worker 不得再派 worker | — |
| headless / sdk profile | 仅 web / desktop | — |
| 帖子图片 | v1 纯文本 + 代码块 | — |
| HMR 开发期支持 | link 包重建重组（`01/…` R13） | — |

已知限制：
- 槽位忙等待期间与并行回合期间的房间增量，不进入本回合上下文；由下一回合补课。一帖 `@` 多个 bot 时，各 bot 互相看不到对方本轮回复（决定 10），可能出现重复作答；由下一轮补课收敛。
- bot 家目录位于 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`（决定 13）。dsh 卸载清理脚本可能删除 `$DSH_HOME/data` 下的内容（`dsh/docs/user/guide/desktop-uninstall-cleanup.zh.md:18-22`），SOUL / MEMORY / skills 随之丢失。v1 不做备份；卸载前由用户自行复制。
- 房间默认路径只是「派 worker / 建会话的默认值」（决定 12）；成员没有自己的目录时才在成员行显示「用房间默认」，不代表该路径已加入成员 `workingDirs`。
- `domain/changed` 仅进程内（`storage-domain/README.md:139-146`）。只在同进程消费。
- 单域 `unknown-state` 后整域不可用，面板显示「存储不可用」直到重启。
- better-sidebar 未安装时整个 client 半区**静默**不激活：cordis 对 inject 未满足的 fiber 只置 INACTIVE 并 unload，不打 error（`dsh/vendor/cordis/src/fiber.ts:639-668`），我们的 `apply` 不执行、无法在 UI 提示（F23）。依赖声明靠 `peerDependencies` + 安装文档。
- 工单徽标只在自绘 `client/tabs` 组件内显示；会话页右栏 tab 头与底部工作台 tab 条无数字角标（`TabDescriptor.badge` 只在工作台 tab 条求值且不随我方 store 重渲染，`Sidebar.tsx:619-632`；原生 chip 不读 badge，`tab-adapter.tsx:664-721`）。
- 发帖步骤 3（reserve）失败时帖已落盘但无人被唤醒，只能靠系统帖提示用户重新 @；不接受「静默双发帖」也不做帖回滚。
- ACP 后端人设每轮重发 ≈ 14k 码元。
- R6（agent 不直写家目录）只是约定，无强制隔离。
- CLI token 路由绕过 cookie 鉴权，依赖本机单用户。

---

## ❓ 待确认

| # | 问题 | 为何重要 | 验证片 |
|---|---|---|---|
| Q1 | 仓库外包能否产出合规 lazy-CJS bundle 并被 Loader 加载（web + desktop） | S0 不过则全部停摆 | S0 |
| Q2 | 浏览器侧读 SSE（`EventSource` 或 fetch 流）在同源 HttpOnly cookie 下是否可用 | ADR-1 成败 | S0 |
| Q3 | 会话页右栏是否为我们的 tab 多渲染一处入口；主面板页不依赖它 | ADR-2 次要路径 | S0 |
| Q4 | `inject=['betterSidebar']` 时 better-sidebar 晚激活是否挂起等待 | 注册时序 | S0 |
| Q5 | 域名 `dsh-bot-rooms` 是否匹配 `UNIT_NAME_RE` | 存储能否打开 | S1 |
| Q6 | `ctx.agents.create` 在 bundle host scope 的 ownerCtx 语义；卸载是否自动 dispose | 会话所有权 | S2 |
| Q7 | 工具名含 `-` 是否被 `defineTool` 接受 | ADR-11 | S2 |
| Q8 | dsh-agent 的审批监听与 UI answerer 顺序；是否重复弹窗（`01/…` R19） | 审批卡 | S7 |
| Q9 | 外部插件能否注册 answerer 给自 spawn 的 ACP 子进程 | 审批卡（ACP） | S7 |
| Q15 | CLI 子进程用本地 token 路由是否可被 dsh webserver 的 Host fence 放行（`rpc-host.ts:87-95`）；`spec.env` 注入 `DSH_BOT_ROOMS_TOKEN` 是否被 `scrubbedParentEnv` 清洗（显式 env 应在后合并，`subprocess/src/index.ts:82-86`） | ADR-13 成败 | S7 |
| Q16 | dsh 写链对 `put` 排队是否无界（`domain.ts:344-350`） | 4.4 有界声明（#8 之后等会话名额的等待也有自己的上限，`DECISIONS.md` Z-2 / E-3；写链本身仍按 4.4 声明） | S1 读码 |
| Q17 | host 半区能否读到「已加载插件清单」以检测 `dsh-better-sidebar` 缺席（client 上下文才 provide `betterSidebar`，`bsb/src/client/index.tsx:177`；host 上下文 `ctx.get` 取不到不代表未安装） | F23 静默失效的唯一可提示点 | S0 读码 |

### ✅ 已关闭（用户拍板 2026-12-08；对应 A1.1 决定 10–13）

| # | 结论（已定，不再讨论） | 落点 | 验证片 |
|---|---|---|---|
| Q10 | bot 家目录放 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`（`dshPath('data', …)`）。接受「卸载清理脚本可能删除」为已知限制，不做备份 | 决定 13；2.1 家目录；已知限制 | S1 |
| Q12 | 「指定成员」bot 被移出房间 → `removeMember` 同一命令内自动降级 `replyMode='mentions'`、清空 `designatedBotId`，写系统帖一次，房间头提示一次；不改选其它成员 | 决定 11；I10；3.4 `rooms.removeMember`；4.3 房间头标签 | S2 / S3 |
| Q13 | 多个 `@` 同时命中 → **并行**：每个被 `@` 的 bot 一个回合，同一时刻各跑各的（每 bot 仍受槽位约束 ≤ 1）；彼此看不到对方本轮回复，由下一轮补课 | 决定 10；I22；3.4 受众规则；4.1 步骤 1 / 调度器 | S2 |
| Q14 | 房间级工作目录**不**自动加入成员 `workingDirs`。以 Orca 为准：房间没有代码工作目录，目录是 bot 级，`Bot.workingDirs` 是权威（可多个）。`Room.defaultWorkingDir` 只是可选的「房间默认路径」，仅在派 worker / 建会话且成员无自己目录时作默认值，不改变成员目录。成员 tab 顶部显示房间默认路径；成员行显示自己的路径，没有则显示「用房间默认」（显示派生，非数据） | 决定 12；I21；2.1 / 2.4 字段表；3.4 `setDefaultWorkingDir` / `dispatch.start`；4.3 成员 tab 行 | S8 |

---

## 📎 附录 A：`01/…` 被引用结论节选

> 路径说明（2026-12-08）：`01/…` 已从 `dsh-bots-插件设计/01-现状梳理.md` 复制到本仓库 `docs/ref/01-现状梳理.md`，是唯一被引用的副本；下表与正文中的 `01/…` 一律指 `docs/ref/01-现状梳理.md` 的节号 / 行号。原目录副本只作历史存档，不再更新。

| 编号 | 结论 | 证据 |
|---|---|---|
| s3.3 | 侧栏入口 = `sidebar.panellist` 行 + 同 id 的 `main` 面板 | `dsh/packages/client/ui-layout/README.md:36`；`ui-sidebar/README.md:42` |
| R11 | 外部 CLI 注入 bot 人设没有入口 | map 04 GAPS：agentPreset / agentOptions 均 false |
| R13 | HMR 对外部包不确定。link 包需重建 + 重组 | `dsh/packages/boot/hmr/README.md:27,44,49,59` |
| R19 | 未打标签的审批监听器与 UI answerer 顺序未知 | `dsh/packages/core/scope/README.md:75` |

## 🧾 附录 B：闸门修订记录（全部接受，三处部分接受）

| 项 | 处理 |
|---|---|
| posts 单一写者 | 接受：新增 `host/posts`，I16 |
| mail 三义 | 接受：拆 `ItemEvent.mail` / `PeerMail` / `Turn.handedTo` |
| 三条跨记录顺序 | 接受：1.5 表 |
| delivered 启动规则 | 部分接受：合并两条意见——立即结算（不等 30 min），但先 `probeReply` 避免重复回答 |
| 槽位忙阻塞 | 接受：每 bot FIFO + 调度器 |
| operationId / trigger | 接受：I3 |
| Post.turns / ask 单向 | 接受：删 `Post.turns`，`questionPostId → Post` |
| card 可变字段 | 接受：4.5 |
| R3 client 可用 L1 | 接受 |
| Record 补齐 / version 1 | 接受 |
| toDto / fromDto / 枚举相等 | 接受：I15 |
| MEMORY 写者 | 接受：选项 A |
| I2 槽位 Map | 接受 |
| ACP 工具触达 | 接受：ADR-13 |
| meta / allowlist / backendSessionRef | 接受：删 `meta`，加 `commands` `backends`，`host/approval` |
| task_update / TabStateDto / I6 | 接受 |
| L3 内部图 | 接受：3.2 |
| posts 块并发 | 接受：选项 (a) `KvTable.update` |
| 端口归属 | 接受：`host/ports.ts` |
| ToolContext / handoff.reply / 循环上限 | 接受 |
| SSE epoch / atSeq / 单环形 | 接受 |
| ItemEvent.mail 结构 | 接受 |
| 补课重放 vs 重试 | 接受：`contextVersion` |
| 系统命令队列 | 接受：16 |
| 资源标识 | 接受：`kind=` |
| F30 EventBus | 接受 |
| 步骤 1.5 / reserve 回滚 | 接受 |
| 进度合并 | 接受：500 ms |（**#11 勘误**：实现是每卡合并 ≥ 1 s 写一次，正文 1.3 / 4.3 为准）
| commandId / attempts 持久化 | 接受 |
| remote 可选 | 接受 |
| ADR-2 双轨 | 接受 |
| 档位词表 | 接受 |
| 阈值统一 / 文件上限 | 接受 |
| BotLight / 徽标口径 | 接受：按当前房间 |（**#11 勘误**：`waiting` 扫**所有房间**的缓存帖，只有 `workerRunning` 按当前房间，`client/shell/botLight.ts` `botWaits`）
| ADR-10 裁剪 | 接受 |
| 01 复制 | 接受：`docs/ref/`（已复制，引用一律指向 `docs/ref/01-现状梳理.md`，附录 A 开头有说明） |
| RoomIndex 事件 / markRead | 接受 |
| EventBus MPSC | 接受 |
| skills 移 L4 / R5 越界点 | 接受 |
| 重放并发 / F3 F4 终态 / F26 退避 | 接受 |
| F6 拆行 | 接受 |
| SSE 背压 | 接受 |
| registerTab 字段 | 接受 |
| 决定 9 解释 | 接受 |
| F23 用户可见 | 部分接受：不拆 client 入口（单 bundle 单 inject），改为明确提示 + 已知限制 |
| hostRouteUrl / 删 Q11 | 接受 |
| BackendSink 计数 / dispose 竞态 | 接受 |
| domain 写链有界 | 接受：上游有界 + Q16 |

### 闸门修订记录（第二轮）

13 项 block / major、20 项 minor。涉及 dsh / better-sidebar 的断言均已打开源码核对；结论列写明核对结果。两处评审意见互相冲突（wake 回合快照是否为空；是否保留 handoff 泵），已在正文写死一种并在此说明。

| # | 闸门 | 位置 | 结论 | 处理 |
|---|---|---|---|---|
| 1 | G5 | 4.1 步骤 1.5 / 4、4.4 FIFO 行、1.3 | 接受 | 全局计数改为原子预占：1.5 步 `add(受众数)`，>100 → `sub` 回滚 + `GlobalTurnQueueFull` 不落帖；非 post 路径在 `turns.reserve` 入口做同一预占；步骤 2/3 失败与调度器 deliver 后释放。新增 I17、`Facade.turns.pushFifo`；4.4 计数器行标「多写单读，原子操作」 |
| 2 | G5 | 4.1 步骤 2–3、3.4 rooms.post、F15、F22、4.3 commands 行 | 接受 | rooms.post 补失败语义：抛错的命令不写 `commands` 表；步骤 3 失败帖保留 + 系统帖「未唤醒任何成员，请重新 @」；client 收 500 丢弃本地 commandId。4.3 / F22 改「只记成功结果」；1.5 表加「发帖命令」行 |
| 3 | G4 | 4.3 worker 进度、ADR-5、4.4 posts 行 / 系统队列行、1.3、3.2 | 接受（选项 b） | 统一为「一律投系统命令 `card-patch`，执行器 `posts.mutateCard` → `KvTable.update`」；合并窗口改 ≥ 1 s（≤ 1 次 / 秒，与 1.3 对齐）；系统队列满 → 阻塞 sink 回调不丢弃；ADR-5 删「不经队列」并把直接 update 列为被否备选；4.4 posts 行生产者改为「执行器（唯一写者）」；3.2 无环证明补「叶子间只有 handoff → turns 一条」 |
| 4 | G4 | 3.3 registerTab、4.3 徽标、S5 | 接受（自绘方案） | 核对：`badge` 只在 `Sidebar.tsx:619-632` `tabBadgeOf` 求值、`Sidebar.tsx:779` 传入、要求 `shellScope` 已定义；`native/tab-adapter.tsx:664-721` `NativeTabTitle` 只画 icon + title + unread dot。改为不传 `badge`，徽标在 `client/tabs` 组件头部自绘（失效：items 事件）；ADR-2 代价与已知限制补「右栏 / 工作台 tab 头无角标」；S0 验证项删 badge |
| 5 | G2 | 2.1 trigger、2.4、3.4 reserve、4.1 | 接受 | trigger 补全为四种带 `roomId` 的判别联合；PeerMail 增 `roomId`（及 fromBotId / toBotId / srcTurnOpId，2.3）；`reserve` 前置加 `NotMember`（I20）；wake 回合快照 = 工单所在房间最近 40 帖（与 #9 的冲突裁决见 #34） |
| 6 | G5 | 5.3、4.1 续链、F17、2.2、4.4、5.2 | 接受（删泵） | 删除 handoff 泵：2.2 handoff 职责、4.4、5.2、S4 均不再出现；mails 在 handoff-eval 内同步写 `sent`，投递统一由 F17；5.3 改为「owed 且无 turn → enqueue 补建；sent 且 turn 已 reserved → 交给 F17 不重复入队」（F35）。与 #26 的冲突裁决见 #34 |
| 7 | G5 | 4.4 系统队列行、3.4 enqueue | 接受（选项 a） | 删「执行器自身」生产者；新增 I18 + 3.4 `enqueue` 前置「system 类禁止由本房间执行器调用，后续动作内联」；4.1 续链、5.2 同步 |
| 8 | G4 | 4.4 posts 行、4.3、ADR-5、I16 | 接受 | 与 #3 同一处理（选项 b）；I16 改为「已存在块只经 update；新块只经 put，且只在执行器内 posts.append」；核对 `update` 对缺失 key 抛 `missing-key`（`domain.ts:103,379-386`） |
| 9 | G3 | 3.2 边表、3.4 open / deliver、2.2 | 接受 | 边表补 `turns → ports`、`dispatch → ports`、`handoff → turns(仅 markHanded)`，并重写无环证明；3.4 增 `openWorker(bot, {worktreePath, task, sink}): Promise<WorkerSession>`、`WorkerSession` 仅 `cancel`、`TurnInput = {operationId, trigger, body, catchUp?}`。wake / handoff 回合 `catchUp` 不为空（见说明） |
| 10 | G3 | 3.4 BackendSink、approval.decide、3.5、4.4 审批表 | 接受 | 核对 `approval/request` 为 waterfall，listener 返回 `Promise<ApprovalOutcome>`（`approval.md:152-165`）。`onApproval(req): Promise<ApprovalOutcome>`，resolver 由 turns 持有（I19）；增 `turns.resolveApproval`、`approval.record` / `take`；`decide` 内部 `rooms.enqueue(system: approval-resolved)`；4.1 新增「审批链」；4.4 拆为元数据表（approval）与 resolver 表（turns），均单写单消费、失败抛错不吞 |
| 11 | G4 | 4.1 续链、1.5 交接行、5.3、I5、F31 | 接受 | 新增系统命令 `handoff-eval`：续链内联调用、启动扫描补投、浏览器「重试交接」入口三合一；5.3 增「扫 turns：done 且 handoffEvaluated=false → enqueue handoff-eval」；新增 F34；F31 重试入口改为再投 handoff-eval；4.4 系统队列生产者补「启动扫描」 |
| 12 | G5 | 4.1 续链、1.5、5.3、I5、A5.1 | 接受（选项 A） | 续链顺序改为「markDone → plan → 写 mails(sent) → reserve → commit → 推 FIFO → 写交接帖」；1.5 表同步补 mails 步；新增 `handoff-eval` 系统命令（续链内联 / 启动补算 / F31 重试入口）与 F34「done 且 handoffEvaluated=false 重跑」；I5 补重跑幂等 |
| 13 | G5 | 4.1 步骤 4、4.4 FIFO 行、5.3、5.2 | 接受 | 与 #1 合并处理；4.4 FIFO 行满时行为按路径写死（post 不落帖 / wake F32 / handoff F31 / 重放本轮跳过）；1.5 步声明「最终以 reserve 内原子预占为准」；5.3 补「重建全局计数 = reserved 回合数」 |
| 14 | better-sidebar | F23、已知限制 | 接受 | 核对 cordis `_refresh` 对 inject 未满足只置 INACTIVE 并 unload，无 logger 调用（`fiber.ts:639-668`）。F23 用户可见改为「静默」；提示责任移到 `peerDependencies` + 安装文档；host 半区检测接口列为 Q17 |
| 15 | G1 | 1.3 单命令驻留、4.1 | 接受 | 1.4 新增手算行（1 + N 次 writeAtomic，SSD 1–3 ms / 次，p99 ×4）；约束改「< 50 ms @ N ≤ 3；< 200 ms @ N = 10」；S2 加落盘 p99 实测校正 |
| 16 | G1 | 1.5 ask、3.4 items.ask、5.3 | 接受 | 1.3 新增「ask 开卡超时 30 s」「ask 写卡重试 3 次 5 / 15 / 45 s，items 泵驱动，耗尽 → 系统帖」；1.5 / 3.4 / 5.3 引用 |
| 17 | G1 | 1.3 回合上限、F2 | 接受 | 1.3 改「30 分钟累计运行时长」；F2 改「runningMs 累计，onApproval / 提问卡 open 暂停，卡终态恢复」；TurnRecord 增 `runningMs` |
| 18 | G2 | 4.4 审批表、2.2 approval | 接受（与 #10 合并） | 2.2 approval 权威数据 = 表 allowlist + 内存审批等待表（元数据）；resolver 表归 turns（#10）。4.4 生产者改「执行器 approval.record」 |
| 19 | G2 | 2.1 PeerMail、2.4、3.4 handoff.reply | 接受 | v1 删 `PeerMail.question`（术语表、2.4）；`handoff.reply` 加「accept = 仅标记无副作用；消息体末尾附接受 / 拒绝指引」；拒绝路径写明（与 #26 合并） |
| 20 | G2 | I16、2.2 turns、handoff.commit | 接受 | `commit` 内部改调 `Facade.turns.markHanded`（turns 写自己表）；3.4 两行注明调用方向；3.2 边表加 `handoff → turns` |
| 21 | G3 | R4、2.2 tools / dsh-agent、3.5 | 接受（窄端口方案） | `host/ports` 增 `ToolRegistrar { register(scope, botId) }`，tools 实现、dsh-agent 在 create / resume 后调用；R4、2.2、3.4、3.5 同步；R4 不豁免 |
| 22 | G4 | 4.1 wake / handoff、reserve、4.4 FIFO | 接受 | 与 #1 / #12 合并：`reserve` 内先预占，满则抛不写盘；`snapshots` 改可选，省略时按 `trigger.roomId` 自算 |
| 23 | G4 | F18、probeReply、5.3 | 接受 | `probeReply` 改三态 `{text} \| {none} \| {unreadable}`；`unreadable` → 回合 `unknown` + 系统帖由人决定，不自动 failed |
| 24 | G4 | 4.4 SSE、F20、5.2 | 接受 | F20 改「游标 < 环形最旧 → resync 不断开」；4.4 / 5.2 改「256 仅为写出缓冲上限（背压），不作 resync 条件」 |
| 25 | G4 | 4.2 /state、resync | 接受 | 4.2 加「atSeq 在读取任何表之前采样」 |
| 26 | G4 | 3.4 handoff.reply、4.1、4.4、2.3 | 部分接受 | 接受：4.1 新增「交接回流链」；2.3 MailRecord 补 roomId / fromBotId / toBotId / srcTurnOpId。**不加 handoff 泵行**（与 #6 / #12 冲突，按删泵方案写死，见 #34）：`handoff_result` 的 owed 只由启动扫描重投（F35），运行期失败由模型重调 reply 幂等重投 |
| 27 | G4/G5 | ADR-5 vs 4.3 vs 4.4 vs 3.4 append | 接受 | 与 #3 / #8 同一处理（统一走系统队列）；3.2 边表不加「sink → posts」边 |
| 28 | G5 | I16、4.1 步骤 2、3.4 append | 接受 | 与 #8 同一处理；核对 `domain.ts:103,379-386` |
| 29 | better-sidebar | 3.3、4.3、S0 | 接受（与 #4 同一处理） | 核对同 #4；另核对 service.ts 只有 `clearUnread`（:983），无 `markUnread` |
| 30 | better-sidebar | 3.3 边界图、reveal、F25 | 接受 | 核对 `open-in-app.ts:52-53,96-100` 有 try/catch。3.3 改「try / catch，undefined 或 throw 一律 F25」；F25 检测列补「读取抛错」 |
| 31 | G3 | 3.4 缺行、3.5 progress、4.4 EventBus | 接受 | 3.4 增 `dispatch.progress(dispatchId, step)` 与 `turns.subscribe`；`RoomIndex.subscribe` 与 L4 订阅边写入 3.2；4.4 EventBus 生产者改为「api（唯一入环者）」 |
| 32 | G5 | 4.4 系统队列、1.3、5.2 | 接受 | 与 #7 同一处理 |
| 33 | 证据铁律 | 1.4、3.5 | 接受 | 核对：`send` :245、`followup` :252、`inject` :271（`runtime-types.ts`）。两处行号已对调 |
| 34 | （评审冲突裁决） | — | — | (a) wake / handoff 回合快照：#5 要求 wake 取房间最近 40 帖，#9 要求为空。取 #5：目标 bot 需要房间上下文才能接手，成本受 I11 ≤ 24k 约束；只有 `handoff_result` 为空。(b) handoff 泵：#6 / #12 要求删，#26 要求加。取删泵：I2 只保证同时刻一个 delivered、不保证不重复入队，泵与 F17 并存会产生双投递 |

### 闸门修订记录（第三轮 · 产品拍板 2026-12-08）

四项产品决定写入 A1.1 决定 10–13，关闭 Q10 / Q12 / Q13 / Q14。不改变既有量化约束；I10 改写、新增 I21 / I22。

| 决定 | 问题 | 结论 | 改动位置 |
|---|---|---|---|
| D-a | Q13 多 `@` 串行还是并行 | 并行，每 bot 仍 ≤ 1 回合；彼此不可见，下一轮补课 | A1.1 #10；2.5 I22；3.4 受众规则；4.1 步骤 1 / 1.5 / 3 与调度器；4.3「将唤醒谁」；S2 / S3；已知限制 |
| D-b | Q12 指定成员被移出 | 自动降级 `mentions`，系统帖 + 房间头提示一次 | A1.1 #11；2.1 回复模式；2.5 I10 改写；3.4 新增 `rooms.addMember/removeMember` / `setReplyMode`；4.3 房间头标签；S2 / S3 |
| D-c | Q14 房间目录是否并入成员 | 不并入。`Bot.workingDirs` 权威；`Room.defaultWorkingDir` 只是默认值 | A1.1 #12；2.1 工作目录 / 房间 / 房间默认路径；2.3 `BotRecord` / `RoomRecord` / `MemberRow`；2.4 字段表 + 目录取值顺序；R6；2.5 I21；3.4 `setDefaultWorkingDir` / `dispatch.start`；4.3 成员 tab 行；S8；已知限制 |
| D-d | Q10 家目录位置 | `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`；卸载清理风险保留为已知限制 | A1.1 #13；2.1 家目录；2.4 字段表；4.3 skills 列表；已知限制；S1 |
| — | `01/…` 引用路径 | 唯一副本在 `docs/ref/01-现状梳理.md` | 页首路径缩写已有；附录 A 开头加说明 |

第三轮复审（1 项 major）：

| # | 闸门 | 位置 | 结论 | 处理 |
|---|---|---|---|---|
| 1 | G5 | 3.4 `turns.reserve` / 2.5 I17 / I22 / 1.3 / 1.5 发帖行 / 2.2 turns / 3.4 `rooms.post` / 4.1 步骤 1.5、3 与预占生命周期 / 4.4 计数行 | 接受（方案 a） | 问题成立：第二轮 #1 / #22 把预占同时写进 1.5 步与 `reserve` 入口，`reserve` 签名无「调用者已预占」的表达，按字面实现 post 路径受众 10 会被 `add` 两次（+20），步骤 3 失败时 `reserve` 自回滚 + 执行器再释放 = 双释放，上限 100 失守。写死「每回合恰好一次 `add`、一次 `sub`」：post 路径只在 1.5 步 `add(受众数)`，`reserve` 签名增 `opts?: {preReserved?: boolean}`，`preReserved:true` 时只断言计数 ≥ `botIds.length`（失败抛 `InternalError`）、不 `add`，写盘失败也**不** `sub`，由执行器统一释放；wake / handoff / 重放路径仍在 `reserve` 入口 `add`，自身写盘失败自回滚。不取方案 (b)：它会让 1.5 步退化为非原子检查，等于撤销第二轮 #1 的裁决。本条不涉及 dsh / better-sidebar API，无需源码核对。同步改：I17 / I22 重写；3.4 `reserve` 行签名与前置 / 失败语义；4.1 步骤 1.5 末行、步骤 3、预占生命周期删「1.5 步只是提前拒绝 / 以 reserve 内预占为准」；4.4 生产者列改「post：1.5 步直接 add；其它：经 reserve 入口」；1.5 表发帖行与 3.4 `rooms.post` 标明 `preReserved:true` 与释放责任；2.2 turns 职责一句话 |

---

## 附录 C · 后续设计索引与新概念术语（2026-12-26，#11）

| 设计 | 带来的概念（本文写作时不存在） | 术语 |
|---|---|---|
| 002 删除房间 / bot | 提交点在前、启动清孤儿 | `cancelRoom` / `cancelBot`（先取消回合）、`purgeOrphans`（各表的孤儿清扫，recover 第 0 步）、`forgetBot`（关会话 + 删 `backends` 行）、`disposeBot`（适配器端口：杀进程 / 销毁 agent / 吊销 token，never throws）、`BotInRoom` |
| 003 房间目录 / 每房间一会话 | 会话键、容量、遗忘 | `SessionKey` = (bot, 房间)；`sessions.maxOpen`（LRU 容量）与容量等待；`forgetSession` / `forgetRoom`（关会话、删行内条目）；`disposeRoom`（适配器端口）；房间目录 = `Room.defaultWorkingDir`；「设置」页签（原「成员」）；派工仓库目录树 |
| 004 清空 | 清空点、遗忘代数、折叠 | `clearHistory` / `clearPoint`（折叠不删）；`refuseRetryBeforeClear`（清空前触发的回合不可重试）；**遗忘代数**（`forgotten: Map<SessionKey, 代数>`，迟到 open 到达即关）；**折叠区**（`seq <= clearPoint.seq` 的帖默认折叠，展开记号在 store）；`collapseClear` |
| 005–007（调研，`docs/research/`）集成 / 渲染 / 对话功能 | 渲染与引用 | `RoomMarkdown`（dsh ui-primitives 渲染）、引用 `replyTo`（引用 = 隐式 @；`ReplyRef.botId` 可选——引用自己的消息不唤醒） |
| 008 回合活动 / 空闲超时 | 活动环 | 活动环 `activity`（host 内存、每回合、冻结于终态）；`onActivity`（sink）；空闲超时是**静默**预算，`turns.maxWallMs` 是天花板 |
| 009 失败回执 | 回执 | `Receipt` / `turn-failed` / `turn-cancelled` / `worker-failed` 通知；`RECEIPT_CANCEL_REASONS`；直接派发者得到一个 `handoff_failed` 触发的回合 |
| 010 续活 | 续活链 | `followUpOf`（一轮指向上一轮）、同一 worktree / 分支的下一轮、`prev-round`、`workers.followUpRoundsMax` |
| 011 分叉 / 工作副本 | 线与副本 | 主线 / 分叉线（`forks` 表，寿命一个回合，id 只在内存）；每会话工作副本 `<仓库根>/.agents/worktrees/bot-rooms-<bot>-<hex>`（行条目 `worktreePath`；替换时目录删、分支留）；`turns.maxForks` |
| 017 | 交办 / 占位 / 绑定 | 交办帖、占位单（`sourcePostId`、`titleSource`）、绑定（`boundItemOf`，按触发链推导，不落盘）、任务总结（`bot-rooms-task-summary`） |
| 权限 / 提问通道 | | `AgentPermissionSettings`（房间 > bot > 不下发）；`memberPermissions`；prompt 通道（随包 `prompt-server.mjs`，`AskUserQuestion` → 提问卡，其它权限请求 → 审批卡，CLI 动词 `prompt`） |

---

## 附录 D · BotLight 映射（2026-12-26，#25）

| 优先级 | 灯 | 条件 | 口径 |
|---|---|---|---|
| 1 | `waiting` | 任一**房间**缓存帖里有待答的审批 / 提问卡（`botWaits` 扫 `state.posts`） | 跨房间 |
| 2 | `workerRunning` | 当前房间的 `dispatches` 里有 `running` | 当前房间 |
| 3 | `thinking` | 当前房间的回合板上有该 bot 的 reserved / delivered 回合 | 当前房间 |
| 4 | `error` | 该 bot 最近的回合 failed / unknown | 当前房间 |
| 5 | `idle` | 以上都不是 | — |

来源 `client/shell/botLight.ts`（`RANK` / `botWaits`）；StateDot 的形状由 dsh 原语提供，`styles.css` 按房间调色板着色。

## 附录 E · 存储表 × 清扫 / 删除路径矩阵（2026-12-26，#25）

「✓」= 该路径会动这张表；括号里是动作。运行中的内存表（槽位 / FIFO / 会话缓存 / 审批等待表 / 回合活动环 / 分叉线）不在此列，随各自的模块清理。

| 表 | `room.remove`（002） | `bot.remove`（002） | `clearHistory`（004） | 启动清孤儿（recover 第 0 步） |
|---|---|---|---|---|
| `rooms` | ✓ 删行（提交点） | — | ✓ 写 `clearPoint`（提交点） | —（准表） |
| `bots` | — | ✓ 删行（提交点） | — | —（准表） |
| `turns` | ✓ `cancelRoom` → `forgetRoom` + 逐成员 `forgetSession` → `purgeOrphans` | ✓ `cancelBot` → `forgetBot`（其它房间的回合结算 `cancelled` 并落帖；记录保留） | ✓ `cancelRoom('history cleared')`，记录保留 | ✓ `purgeOrphans` + `settleOrphanBots` |
| `mails` | ✓ `handoff.purgeOrphans` | —（目标已不在，相关交接在 reserve 时失败） | — | ✓ `handoff.purgeOrphans` |
| `items` | ✓ `items.purgeOrphans` | —（owner 名已在记录里） | 保留，含占位单，由人按需取消（017 D18） | ✓ `items.purgeOrphans` |
| `dispatches` | ✓ `dispatch.cancelRoom` → `purgeOrphans`（链关闭时删 worktree，#4） | ✓ `dispatch.cancelBot`，记录保留 | ✓ `cancelRoom('history cleared')`，记录与 worktree 保留 | ✓ `dispatch.purgeOrphans`（先取消 worker / 审批 / 计时器） |
| 帖子块 | ✓ `posts.removeRoom` | —（旧帖与作者名保留） | — | ✓ 对不在 `rooms` 里的房间 `removeRoom` |
| `backends` 行 | ✓ `forgetRoom`（删该房间的 `sessions[]` 条目；带副本目录的先删目录） | ✓ `backends.forgetBot`（先删每个条目的副本目录，再删行） | ✓ `forgetRoom` 同左 | ✓ 删孤儿会话条目（房间没了 / 不是成员）；孤儿 bot 行 `forgetBot` |
| `allowlist` | — | ✓ `backends.forgetBot` | — | ✓ 随孤儿 bot 行 |
| `commands`（去重） | — | — | — | —（自有保留策略） |

顺序（删除 / 清空都是「提交点在前」）：先写主体行，再取消运行时、关会话、清记录；清孤儿按 turns → 孤儿 bot 的回合 → mails → items → dispatches → 帖子块 → backends 会话 → backends 行 / allowlist，每类一次 try/catch（`DECISIONS.md` D-4）。

## 附录 F · 日志事件索引（2026-12-29，#25；由 `grep "log('x.y'" host/` 生成，含义以调用处注释为准）

`log(event, data)` 是主机的观测信号（`DSH_BOT_ROOMS_DEBUG=1` 时镜像到 stderr）；令牌与凭据不进日志。新日志事件必须随引入它的 PR 同步登记本表。

| 前缀 | 模块 / 时刻 | 个数 | 事件 |
|---|---|---|---|
| `app.*` | 启动 / 恢复 | 4 | `orphanPurgeFailed`, `orphanSweepSkipped`, `orphansPurged`, `recovered` |
| `plugin.*` | 插件加载 / 卸载 | 2 | `loaded`, `unloaded` |
| `effect.*` | 启动副作用 | 6 | `beforeCliRoutes`, `routes`, `start`, `storage`, `summary`, `summaryUnavailable` |
| `routes.*` | 路由注册 | 1 | `registered` |
| `command.*` | 命令去重 | 1 | `done` |
| `ui.*` | 客户端拒绝 | 1 | `reject` |
| `room.*` | 房间模块（删除 / 清空 / 回复模式降级） | 6 | `botNameFallback`, `historyCleared`, `purged`, `removed`, `replyModeDegraded`, `sessionCloseFailed` |
| `bot.*` | Bot 家目录归档 | 2 | `homeArchiveFailed`, `homeArchived` |
| `codex.*` | Codex 线程与进程 | 6 | `closeFailed`, `exitTimeout`, `resumeMissing`, `stderrFailed`, `thread`, `workerFailed` |
| `post.*` | 帖子落盘 | 1 | `accepted` |
| `turn.*` | 回合（预留 / 投递 / 分叉 / 超时 / 清孤儿） | 13 | `activityFailed`, `activityOrphan`, `deliverSkipped`, `delivered`, `fork`, `forkClaimed`, `forkRefused`, `openAbandoned`, `orphanBotSettled`, `purged`, `replay`, `reserved`, `timeout` |
| `backend.*` | 适配器（打开 / 关闭 / 会话 / 提示通道 / 权限旗标 / 副本） | 51 | `accountRouteFallback`, `activitySinkFailed`, `agentDisposeFailed`, `badFrame`, `canForkFailed`, `cancelFailed`, `cancelForced`, `cancelNotifyFailed`, `closed`, `controlRequest`, `disabled`, `disposeBotFailed`, `disposeRoomFailed`, `errorBudget`, `exitForced`, `failed`, `fork`, `forkReadyFailed`, `idleDispose`, `open`, `openForgotten`, `ownedFlagDropped`, `ownedFlagKeptAsValue`, `permissionUnreadable`, `progressSinkFailed`, `prompt`, `promptAllowedByAllowlist`, `promptChannelOff`, `promptConfigFailed`, `promptConfigRemoveFailed`, `promptDenied`, `promptFailed`, `promptRefused`, `promptStaleRemoved`, `promptSweepFailed`, `promptTimedOut`, `reopenCwd`, `result`, `resumeFallback`, `sessionEvicted`, `sessionForgetFailed`, `sessionRecordFailed`, `sessionReloadFailed`, `sessionResumeFailed`, `sessionWaitTimeout`, `spawn`, `status`, `statusSinkFailed`, `stderrFailed`, `stdinFailed`, `teardownFailed` |
| `session.*` | 会话工作副本（准备 / 记录 / 删除 / 回落） | 13 | `worktreeDiscarded`, `worktreeExcludeFailed`, `worktreeFallback`, `worktreeKindChanged`, `worktreeMissing`, `worktreeOrphanRemoved`, `worktreePrepared`, `worktreePruneFailed`, `worktreeRecordFailed`, `worktreeRecorded`, `worktreeRemoveFailed`, `worktreeSubpathMissing`, `worktreeUnavailable` |
| `worker.*` | worker 适配器（打开 / 进度 / 结束 / 取消） | 13 | `agentError`, `cancelIncomplete`, `disposeFailed`, `disposeIncomplete`, `done`, `failed`, `open`, `prevRound`, `progressDropped`, `resumeFailed`, `sessionReportFailed`, `shell`, `statusFailed` |
| `dispatch.*` | 派工（开始 / 结算 / 续活 / 审批 / 回执 / worktree） | 30 | `approvalCancelFailed`, `approvalCardFailed`, `approvalRefused`, `cancelFailed`, `cancelResidual`, `cancelWaitTimedOut`, `cardPatchFailed`, `done`, `failed`, `followUp`, `followUpFailed`, `followUpResumeFallback`, `followUpResumeSkipped`, `followUpTipSettled`, `itemNoteFailed`, `lineageCorrupt`, `linkSkipped`, `prevRoundGitFailed`, `progressFlushFailed`, `purged`, `receiptFailed`, `receiptQueued`, `retireWaitTimedOut`, `sessionIdWriteFailed`, `settleFailed`, `settleSkipped`, `settled`, `start`, `worktreePruneFailed`, `worktreeRemoveFailed` |
| `handoff.*` | 交接（计划 / 提交 / 回复 / 回执 / 清孤儿） | 8 | `accepted`, `declined`, `incomplete`, `purged`, `receiptFailed`, `receiptQueued`, `reply`, `woken` |
| `mail.*` | 工单唤醒邮件 | 4 | `failed`, `resent`, `sent`, `sentSkipped` |
| `item.*` | 工单（创建 / 状态 / 提问 / 链接 / 清孤儿） | 22 | `add`, `ask`, `bindingLost`, `done`, `link`, `linkFailed`, `linkSkipped`, `linked`, `placeholderCreated`, `placeholderFailed`, `placeholderReclaimed`, `progressFailed`, `purged`, `reclaimSkipped`, `reclaimed`, `recovered`, `recoveryFailed`, `set`, `status`, `summaryApplied`, `summaryFailed`, `summarySkipped` |
| `memory.*` | 记忆写入 | 1 | `write` |
| `skills.*` | 技能挂载 | 6 | `invalidated`, `listed`, `mounted`, `skipped`, `truncated`, `unavailable` |
| `tools.*` | 模型工具注册 / 失败 | 4 | `disposeFailed`, `failed`, `registerFailed`, `registered` |
| `ask.*` | 提问重试 | 1 | `retry` |

