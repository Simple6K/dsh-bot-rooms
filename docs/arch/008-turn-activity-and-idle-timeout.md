# 设计 008 · 回合活动行 + 回合后摘要行 + 空闲超时（还在产出就等）

> 状态：**已实现（S1–S6，2026-12-21），待用户真机验收**（清单见 `VERIFICATION.md`「设计 008」；实现时另定的细节与本文写错处的改正见 `DECISIONS.md` E）。三份代码地图 + 三份独立设计 → 本文综合；§10 的七项用户决定视为已定，§11 的三个问题已于 2026-12-15 答毕并并入正文。
> 复用：回合计时器的 pause / resume 结构（`host/turns/index.ts:353-383`）、派工进度的 1 秒合流（`host/dispatch/index.ts:103-155`）、worker 卡的步骤行样式（`client/cards/Cards.tsx:167-171`）、非持久看板条目 `TurnBoardEntryDto`（`shared/protocol/dto.ts:280-293`）。

## 0. 一句话与图标摘要

| | 内容 |
|---|---|
| 🎯 目的 | bot 回合运行时，房间显示它在干什么（每次工具调用一行）；结束后在回复上方留一条可点开回看的摘要；只要它还在产出就不再被 30 分钟总预算误杀 |
| 📋 活动行 | 运行中：`● Alice 正在工作 · 第 3 步 · 42 秒 ▾` + 逐工具行 `✓ Read · src/app/index.ts`（running ▸ / done ✓ / failed ✕）；运行中展开，可收起 |
| 📌 摘要行 | 结束后：`已完成，用时 42 秒 · 5 次工具调用` / `处理失败 · 3 步` / `已停止 · N 步`，挂在 bot 回复或回合通知上方，点击回看步骤 |
| 💾 存储 | **只在内存**：每回合至多一条有界环（首个活动信号才建；≤ 50 行、每行 ≤ 120 码元），随回合看板条目推送（host 侧 ≤ 1 次/秒）；不写任何表；重启即失；每个 (bot, 房间) 保留**最近 10 条回合**的环（LRU），第 11 条投递时最旧那条被摘掉 |
| ⏱ 超时 | 30 分钟从「总预算」改为「**静默预算**」：任何活动信号（工具开始 / 结束、文本块、思考块……）把截止点推后；**有工具调用开着（开始后、结束前）就视为活着**，静默预算不适用；新增绝对天花板 **6 小时**（`Config.turns.maxWallMs`）作后盾，等会话名额的上限也用它；无信号的后端截止点与今天逐字相同 |
| ⚠️ 代价 | 冻结契约三处加法（`host/ports.ts`、`host/facade.ts`、`host/index.ts`）+ 协议加法；重试后的回合拿到全新的 30 分钟静默窗口；每个运行回合每秒一次推送 = 整条 Stream 重渲（既有全量快照订阅，本设计只做 `memo(Message)` 级收窄，§4.3）；名额等待上限跟着改为天花板（K11）；挂死的工具只能等天花板（6 h）或手动取消；每会话键常驻内存从 ≤ 2 条环升到 ≤ 11 条 |

## 1. 背景与量化约束

**需求（用户）**：① 回合运行时像 dsh 自己的会话界面那样显示它在做什么——一次工具调用一行（工具名 + 关键参数摘要：文件路径 / 命令前几个词 / 搜索 pattern），带 running / done / failed 标记，计步与计时，可展开收起；② 结束后一条摘要留在回复上「像 dsh 一样留在回复上（可点开回看）」，尾注「丢掉吧」；③ 只在内存；④ 还在处理（还在产出输出、只是没结果）的 bot 要等，超时改成「无活动」上限，并加一个可配置的绝对天花板。

**现状证据**

| 事实 | 证据 |
|---|---|
| 回合计时器 = 投递起算的**总预算**：`remaining = turnRunMaxMs − record.runningMs − elapsed`，到点 `abort('timeout')`；与任何活动无关 | `host/turns/index.ts:353-364`（:357 elapsed 自 `deliveredAt`、:358 预算、:361 abort）；`shared/protocol/limits.ts:44` = 30 min |
| 计时器在投递时启动；`Runtime { controller, deliveredAt, pausedMs, pausedSince, timer }` 在投递返回时删除 | `host/turns/index.ts:687-689`、`:150-156`、`:705-707` |
| 超时结算 `failed`（F2，可重试）；系统帖文案硬编码「N 分钟内未回复」 | `host/turns/index.ts:695-698`；`host/rooms/index.ts:511-518`；`tests/app/final-review.test.ts:85-105` |
| 审批 / 提问卡挂起时计时器**暂停**（清 timer、记 `pausedSince`），决策后恢复 | `host/turns/index.ts:366-383`、入口 `:416` / `:444`、`resumeTimer` 入口 `:428` / `:456` |
| `turnRunMaxMs` 还被 #8 等会话名额当纯墙钟上限借用 | `host/turns/index.ts:494-501`；`DECISIONS.md:801`（Z-2）；`tests/turns/session-cap.test.ts:144` |
| 回合 sink 的 `onProgress` 是显式 no-op；`ProgressStep` 只有 `{ at, text }`，`onProgress` 返回 Promise | `host/turns/index.ts:460-463`；`host/ports.ts:57-60`、`:71-76` |
| worker 卡的 `onProgress` 是**持久**路径：步骤经 `card-patch` 以 `{ ...step }` 写进帖子 | `host/dispatch/index.ts:141-144`、`:422-431` |
| 三个后端今天发什么：stream-json 回合路径只报 `tool: <name>`（无参数），**不处理 `user` 帧**；cli-acp 经 `progressOf` 发思考块 / `tool: <title\|kind>` / `tool completed\|failed` / `plan`，`agent_message_chunk` 早退不发，不读 `rawInput`；dsh-agent **完全不发**任何进度 | `host/backends/claude-stream-json/index.ts:1159-1196`（:1187）；`host/backends/cli-acp/index.ts:402-414`、`:226-246`；`host/backends/dsh-agent/index.ts:179-190`（只消费 `assistant/message` 文本，`:122-126`） |
| 关键参数提取器已在：`toolDetailOf`（command / file_path / path / pattern / url / description）+ `progressLine`（去不可见字符、折行、截断），worker 路径在用；turn 路径没接 | `host/backends/claude-stream-json/index.ts:620-632`、`:647-668` |
| 工具调用的结束信号三个后端都有：stream-json `user` 帧的 `tool_result` 块（带 `tool_use_id`、`is_error`，worker 路径 :663-668 已证明形状）；ACP `tool_call_update.status`；dsh `tool/call`（`arguments` 是原始 JSON 串）/ `tool/result`（`error`、`message.isError`） | `host/backends/claude-stream-json/index.ts:663-668`；`host/backends/cli-acp/index.ts:234-236`；`node_modules/@deepseek-ai/dsh-session/lib/types/types.d.ts:353-359`、`:373-387`；`@deepseek-ai/dsh-llm/lib/types/message.d.ts:181-183` |
| 静默的粒度下限：stream-json 不启用 `--include-partial-messages`（整条 assistant 消息才有一帧）；dsh 的 `assistant/message` / `assistant/attempt` 整步结算才发，纯模型流式期间零事件 | `host/backends/claude-stream-json/index.ts:63`、`:364-391`；`types.d.ts:329-347` |
| 回合看板条目本来就是非持久的；事件通路无合并（每次 `notify` 一条环事件）；今天每回合 ≤ 4 条 | `shared/protocol/dto.ts:280-293`；`host/turns/index.ts:228-236`、`:645` / `:838`；`host/api/eventBus.ts:81-93`；`host/api/subscribe.ts:111-116`；`/state` 走 `boardEntryOf`（`host/api/dto.ts:93-101`、`host/api/service.ts:205-206`） |
| 客户端 reducer 对 `kind='turn'` 事件整条替换；dirty 重取时从 `TurnDto` 重建条目（丢 `catchUpBytes`，既有先例） | `client/store/reducer.ts:149-157`、`:286-296`、`:332` |
| Stream 整张选 `turns` map、并订阅全量快照；`Message` 是普通函数组件（无 memo），`failedTurnsOf(post)` 每次渲染新数组，`RoomMarkdown` 无 memo（整个 `client/stream` 只有 `Stream.tsx` 三处 `useMemo`）→ 任一 turn 事件 = 所有 bot 帖的 Markdown 重渲；`CatchUpChip` 用 Map 条目选择器（Y-9 写法）；「思考中」占位由 `selectThinkingBots` 驱动 | `client/stream/Stream.tsx:32`、`:36`、`:62`、`:93`、`:131`、`:172`、`:48-52`、`:120-125`、`:270`；`client/store/reducer.ts:154-156`、`:414-417`；规则 `client/store/react.tsx:22-25` |
| 条目的 `since` 不是投递时刻：SSE 出口每次推送传 `now()`，`/state` 传 `Date.now()`，客户端重取传 `turn.updatedAt` | `host/api/subscribe.ts:82-91`、`:114`；`host/api/service.ts:207`；`client/store/reducer.ts:294` |
| 每条 SSE 事件在客户端经 `SseEventDtoSchema.safeParse`，失败即丢弃只打 warn；`/state` 经 `StateDtoSchema` 解析——一条不合约的条目会让该回合的事件被静默丢掉 | `client/store/controller.ts:296-299`；`client/transport/http.ts:90` |
| 投递返回时 `runtime` 即删，而 done 回合的 `settle` 由 rooms 执行器异步调用；`settle` 在已终态（:797）与未写入（:835）处早退；`purgeOrphans` 删记录不走 settle | `host/turns/index.ts:705-707`、`:794-804`、`:835`、`:1103`；`host/rooms/index.ts:494` |
| 回复帖与回合通知帖都带 `turnOpId`；失败回合没有回复帖，重试按钮挂在触发帖 | `host/rooms/index.ts:497-500`、`:516-521`；`shared/protocol/dto.ts:161`；`client/stream/Stream.tsx:62`、`:173-175` |
| 步骤行的 wire 形状与样式已有：`StepDtoSchema { at, text, state? }`，`br-steps__{state}` 类名 | `shared/protocol/dto.ts:110-114`；`client/cards/Cards.tsx:167-171`；`client/styles.css:294` |
| dsh 自己的粒度：运行中是**一行**「分类标签 · 参数摘要」（可折叠组），逐工具行只在展开 / 回看态（ui-tool `toolRowModel`）；结束后摘要按钮只显示「已完成，用时 N」「处理失败」「已停止」，「N 次工具调用」只是 locale 键与 data 属性；参数摘要按图元截 160 | `deepseek-harness/packages/client/ui-chat/src/client/chat/ChatGroupSeat.tsx:114-133`；`conversation-nodes/process-activity.ts:25-31`、`:38-52`；`ui-tool/.../tool-call-model.ts:396`；`chat/TurnProcessNodeView.tsx:18-28`、`:38-41`；`client/locale.ts:72-74`、`:176-177`；运行中不可折叠 `contract/turn-process.ts:53-58`；秒表 `chat/RunningStatus.tsx:30` |
| dsh 的标题生产者不可复用：`dsh-client-ui-tool` / `ui-chat` 不在插件 devDependencies、`node_modules/@deepseek-ai` 与 `dsh.client.inject` 白名单 | `package.json:37-43`；`node_modules/@deepseek-ai/` 目录清单 |

**量化约束**

| 项 | 值 | 来源 |
|---|---|---|
| 静默预算 | `turnRunMaxMs` 30 min（名字不变，语义改为「连续无活动」） | `shared/protocol/limits.ts:44` |
| 绝对天花板（新） | `turnWallMaxMs = 6 h`，`Config.turns.maxWallMs` 覆盖；按**每次投递**计，不含等人时间 | 照 `sessions.maxOpen`（`host/index.ts:47` / `:52`） |
| 活动环 | ≤ 50 行（`turnActivityStepsMax`）、每行整行 `tool: <name> · <detail>` ≤ 120 **UTF-16 码元**（`turnActivityTextMax`，按图元截到预算内；wire 上是 `.max(120)` **加** 一条 `.refine` 数 `.length`——zod 4.6.6 的 `.max()` 数的是码点，6 个 emoji 能过 `.max(10)`，所以码元上限要靠 `.refine`，`DECISIONS.md` E-12）；每回合 ≤ 6 KB | 本设计（S1 更正） |
| 保留条数 | 每个 (bot, 房间) 最近 **10 条**回合的环（`turnActivityHistoryMax`，LRU 按环的建立顺序；含正在运行的那条） | 用户决定（§10-5） |
| 内存上界 | 会话键 ≤ 30 bot × 50 房间，每键 ≤ 10 条保留 + 1 条刚被淘汰、替换通知尚未发出的 → 最坏 1500 × 11 × 6 KB ≈ 99 MB（纯理论上界；实际只对发过信号的回合存在，常见规模 10 个活跃键 ≈ 660 KB） | `shared/protocol/limits.ts:6-8` |
| 推送节流 | 首条立即，其后 ≤ 1 次/秒（`progressCoalesceMs = 1_000`）；终态事件立即且仅一次 | `shared/protocol/limits.ts:57`；`host/dispatch/index.ts:150-155` |
| 最坏总时长 | 每次投递 ≤ min(最后活动 + 30 min, 6 h)；`turnAttemptsMax = 3` → ≤ 3 × 6 h（无信号后端 ≤ 3 × 30 min） | `shared/protocol/limits.ts:45` |

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| **活动信号** `TurnActivityEvent` | 后端在回合内发出的三种之一：`heartbeat`（任何输出：帧 / update / 事件到达）、`tool-start { callId, name, detail? }`、`tool-end { callId, outcome: 'done' \| 'failed' }` |
| **开着的工具行** | 环里有 `tool-start` 而尚无配对 `tool-end` 的行（环内 `open` 表，与可见行数组独立——被 50 行上限裁掉的 running 行仍算开着）；`openCount > 0` 即「工具运行中」 |
| **活着** | 收到任何活动信号，**或** `openCount > 0`（用户决定 §10-7）；活着的回合不受静默预算约束，只受天花板 |
| **静默截止** | `lastActivityAt + turnRunMaxMs`，**只在 `openCount === 0` 时适用**；`lastActivityAt` 初值 = `deliveredAt`，任何活动信号推进它，恢复暂停时置为当前时刻 |
| **天花板截止** | `deliveredAt + turnWallMaxMs`，减去暂停时间；与活动无关 |
| **活动环** | 每回合至多一条、只在 host 内存的有界步骤列表（工具行）；**首个活动信号时才建**（无信号的后端没有环）；终态时**冻结**并随看板条目下发，供摘要行回看；每个 (bot, 房间) 保留最近 10 条（LRU） |

### 2.2 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| N1 | 没有任何活动信号的回合，截止点与今天逐字相同（`deliveredAt + turnRunMaxMs`）；有信号时截止点只会**后移**，且不超过天花板 | `tests/app/final-review.test.ts:85-105` 原样 + 新 `tests/turns/turn-idle.test.ts` |
| N1b | 有开着的工具行（`openCount > 0`）的回合不会被静默预算判死，只会被天花板判死；最后一个 `tool-end` 之后静默钟从该信号起算 | 新用例（`tests/turns/turn-idle.test.ts` 的 (l)） |
| N2 | 等人不是静默：暂停期间不重臂、不计天花板的时钟；恢复后静默钟从恢复时刻起算 | `tests/turns/question-card.test.ts:170-175` 原样 + 新用例 |
| N3 | 活动只在内存：不进 `TurnRecord` / `PostRecord` / 任何表；重启后 `activityOf` 为 `undefined` | 新用例（`h.restart()` 后 `/state` 无 `activity`）；无 schema 变更 |
| N4 | 环有界：≤ 50 行、每行（整行 `tool: <name> · <detail>`）≤ 120 码元（先按图元截到预算内，不截半个代理对，所以 DTO 的 `.max(120)` + `.refine(.length ≤ 120)` 恒成立）、文本先 redact 再去不可见字符再截；每回合推送 ≤ 1 次/秒 | `tests/turns/activity.test.ts`；`tests/protocol` 往返用例；host 计数用例 |
| N5 | 结算后环冻结：之后的信号不改环、不推进任何计时器；冻结时仍 running 的行按终态关闭（done 回合 → done，其它 → failed），`open` 表清空；冻结幂等（先到者定） | 新用例 |
| N6 | 一条工具行一个 `callId`：`tool-start` 开行，`tool-end` 回标；找不到开行的 `tool-end` 丢弃（不加噪音行）；`callId` 为空的开行拿环内序号作键（并行行不串；实现为环内计数器的**数字**——Map 不会把字符串和数字匹配，所以真实 callId 如 `'#0'` / `'1'` 与匿名行永不相配），为空的结束丢弃；`open` 表独立于可见行——行被上限裁掉后它的 `tool-end` 仍把 `openCount` 减回去 | `tests/turns/activity.test.ts` |
| N7 | 每个 (bot, 房间) 至多 **10 条**环（运行中 + 冻结，`turnActivityHistoryMax`），按环的建立顺序 LRU：第 11 条环建立时最旧的一条被删，并对其回合（记录仍在时）再推一次不带 `activity` 的条目（客户端摘掉旧摘要）；同一 opId 的重试在 `markDelivered` 删掉上一次尝试的环、不推（紧随的 `delivered` 通知本身就是替换） | 新用例 |

### 2.3 模型分类

| 模型 | 变化 |
|---|---|
| 协议（L0） | **加法**：`LIMITS.turnWallMaxMs / turnActivityStepsMax / turnActivityTextMax / turnActivityHistoryMax`；`TurnActivityStepDtoSchema`、`TurnActivityDtoSchema`、`TurnBoardEntryDtoSchema.activity?`。`TurnDto`、命令、错误码**不变** |
| 领域（L1） | 无 |
| 持久化（L2） | **无**（ADR-3：不加字段） |
| 端口 / 门面 / 配置（冻结） | **加法**：`BackendSink.onActivity?`、`TurnsFacade.activityOf`、`Config.turns.maxWallMs`——登记 `CONTRACT-CHANGE-REQUESTS.md` |
| 视图 | 新组件 `client/stream/TurnActivity.tsx`（运行块 + 摘要行 + 步骤列表）；Stream 两个挂载点 + `memo(Message)`；locale zh / en |

## 3. 边界与接口契约

依赖方向不变（适配器 → `BackendSink` → turns → Facade → api → 客户端）。只做加法：

| 接口 | 现在 | 改为 |
|---|---|---|
| `BackendSink`（`host/ports.ts:71-76`） | `onStatus` / `onApproval` / `onQuestion?` / `onProgress` | 加 `onActivity?(event: TurnActivityEvent): void`——可选、**同步**、不得抛；没有它的 sink（ScriptedBackend、未升级的适配器）得到今天的墙钟预算。`onProgress` / `ProgressStep` **不动** |
| `TurnsFacade`（`host/facade.ts:198-235`） | — | 加 `activityOf(operationId): TurnActivityDto \| undefined`（运行中为活环，终态为冻结环，无信号 / 重启后 `undefined`） |
| `Config`（`host/index.ts:40-53`） | `cliAcp`、`sessions.maxOpen` | 加 `turns.maxWallMs`（ms，`z.number().min(60_000).default(LIMITS.turnWallMaxMs)`）；接线照 `maxOpenSessions`：`apply`（`:243`）→ `AppOptions`（`host/app/index.ts:71`）→ `createTurns`（`:187`）→ `TurnsDeps.turnWallMaxMs?`（`host/turns/index.ts:61-64`）；测试夹具 `AppHarnessOptions.turnWallMaxMs` → `createApp` 透传（`tests/helpers/app-harness.ts:111`、`:134`，照 `maxOpenSessions`） |
| `TurnBoardEntryDto`（`shared/protocol/dto.ts:281-292`） | `catchUpBytes?` | 加 `activity?: { startedAt, steps, dropped, toolCalls, ranMs? }`，`steps[i] = { at, text, state }`（配对在 host 的环内完成，`callId` 不出 host）；两个出口都带（`host/api/subscribe.ts:83-91`、`host/api/dto.ts:93-101`） |
| `RoomsFacade` / `SystemNotice` | — | **不变**；超时文案在 rooms 执行器内分支 |

```ts
// host/ports.ts（加法）
export type TurnActivityEvent =
  | { readonly type: 'heartbeat' }
  | { readonly type: 'tool-start'; readonly callId: string; readonly name: string; readonly detail?: string | undefined }
  | { readonly type: 'tool-end'; readonly callId: string; readonly outcome: 'done' | 'failed' }
// BackendSink += onActivity?(event: TurnActivityEvent): void

// shared/protocol/dto.ts（加法）
export const TurnActivityStepDtoSchema = z.object({
  at: ms,
  /** The whole line `tool: <name> · <detail>`; ≤ LIMITS.turnActivityTextMax UTF-16 code units (the ring cuts by grapheme into that budget). */
  text: z.string().min(1).max(LIMITS.turnActivityTextMax)
    // zod 4.6.6 的 `.max()` 数码点（61 个 emoji = 122 码元能过 .max(120)），码元上限只能数 `.length`。
    .refine((text) => text.length <= LIMITS.turnActivityTextMax),
  state: z.enum(['running', 'done', 'failed']),
})
export const TurnActivityDtoSchema = z.object({
  /** The attempt's `deliveredAt` (host clock): the running stopwatch reads `now − startedAt`, never `since` (reset on every push). */
  startedAt: ms,
  /** Newest last; tool calls only. */
  steps: z.array(TurnActivityStepDtoSchema).max(LIMITS.turnActivityStepsMax),
  /** Tool lines shifted out of the bound. */
  dropped: z.number().int().nonnegative(),
  /** Every tool-start of the turn, dropped ones included — the running 「第 N 步」 and the summary 「N 次工具调用」. */
  toolCalls: z.number().int().nonnegative(),
  /** Present once frozen while the runtime still existed: this attempt's running time (delivered → freeze, pauses excluded) — i.e. from `deliver` and from the crash path. Absent only when the ring froze in `settle` before `deliver` returned (cancelled before its end path). */
  ranMs: ms.optional(),
})

// host/turns/activity.ts（新，纯函数）
export interface ActivityRing {
  /** false when ignored (a close without its line, frozen). An empty `callId` on a start takes a ring-local key, so parallel lines never pair up. */
  push(step: TurnActivityEvent, at: number): boolean
  /** Tool calls started and not yet ended — lines shifted out of the bound still count; a close whose line is gone still decrements. 0 once frozen. */
  openCount(): number
  /** Idempotent — the first call wins. Closes lines still running: `done` for a done turn, else `failed`; clears the open table. */
  freeze(ranMs: number | undefined, turnDone: boolean): void
  snapshot(): TurnActivityDto
}
export function createActivityRing(startedAt: number, maxSteps: number, textMax: number): ActivityRing
// host/backends/tool-detail.ts（新，从 claude-stream-json :620-632 抽出；图元截到码元预算内）
// `stripInvisible` 不搬：它在 host/backends/process.ts:61（cli-acp 也在用），搬到这里会成 process ↔ tool-detail 的环，本模块导入它。
/** The caller redacts first (whole-string token replace), then invisible characters go, then the cut. */
export function progressLine(text: unknown, maxCodeUnits: number): string
export function toolDetailOf(input: unknown, maxCodeUnits: number, redact: (text: string) => string): string
export function cutByGrapheme(text: string, maxCodeUnits: number): string
/** `tool: <name> · <detail>` cut as a whole into `maxCodeUnits`; the detail budget is what the prefix leaves. No ellipsis; when the prefix leaves the detail fewer than 1 code unit the line is the cut name alone (no dangling ' · '). */
export function toolLineOf(name: string, detail: string, maxCodeUnits: number): string
```

下游代价：三处冻结契约加法要登记；`tests/helpers/app-harness.ts` 的 `ScriptedBackend` 加 `heartbeat(botId)` / `toolStart` / `toolEnd` 辅助（经 `sinks.get(botId).onActivity?.(...)`，`:30` / `:52`），`AppHarnessOptions.turnWallMaxMs` 透传（`:111` / `:134`）；等名额的上限改读天花板（K11），`BackendOpenError` 文案里的数值随之变。

## 4. 数据流

### 4.1 信号 → turns → 截止 → 客户端

```
① 信号起源（适配器；三处都已有所需的钩子）
  claude-stream-json  runTurn 的 readNdjson.onLine（:1159-1198）
    任何可解析帧（:1170 badConsecutive 清零之后；含子代理帧——它也是 stdout 上的真实产出）→ heartbeat
    assistant 根帧（:1182-1188）tool_use 块 → tool-start { callId: block.id ?? '', name, detail: toolDetailOf(block.input, 预算, redact) }（替换 :1187；id 缺失 → ''，F21）
    新增 user 根帧分支（插在 :1189 前）content 的 tool_result 块 → tool-end { callId: block.tool_use_id, outcome: is_error ? 'failed' : 'done' }
    子代理帧（parent_tool_use_id）只当心跳、不进环；文本顺序一律 per-spawn redact（:825）→ stripInvisible → 图元截（F5）
  cli-acp  onNotification（:402-414）
    本会话的任何 session/update（:405 匹配后、:407 早退之前）→ heartbeat（含 agent_message_chunk）
    tool_call → tool-start { callId: update.toolCallId ?? '', name: title ?? name ?? kind（:231）, detail: toolDetailOf(update.rawInput, 预算, identity) }
    tool_call_update completed | failed → tool-end（:234-236）；in_progress → heartbeat
    progressOf 的 plan / thought 行为不变（worker 卡仍用）
  dsh-agent  session/event 监听（:179-190）
    匹配会话（:181）后按 event.type：tool/call → tool-start { callId, name, detail: toolDetailOf(safeJsonParse(arguments), 预算, identity) }；
    tool/result → tool-end { callId: message.toolCallId, outcome: error ?? isError ? 'failed' : 'done' }；其它类型 → heartbeat
    （实现注记）stream-json 与 cli-acp 的工具帧**同时**发一条心跳和一个环事件——上两行「任何帧 / 任何 update → heartbeat」与「tool_use / tool_call → tool-start」字面都成立，心跳只多一次 O(1) 的 touch；dsh-agent 按其「其它类型 → heartbeat」一行互斥。cli-acp 只在 target.kind === 'turn' 时发（onNotification 与 worker 共用，F13）；dsh-agent 的监听器只遍历回合会话表，worker 在另一张表
  行文本：环拼 `tool: <name> · <detail>` 后由 toolLineOf 按图元截到 turnActivityTextMax 码元内（detail 预算 = 120 − 前缀码元数）；callId 为空的开行由环给序号键（N6）
② turns 的 sinkFor(botId, roomId).onActivity（:398-465 的新成员）
    target = ownerOf(botId, roomId, '')（:388-396；终态 → undefined → 丢弃，F9）
    !runtime.has(target.operationId) 时按 target.state 分流：delivered → 「投递已返回、等待结算」的正常窗口（:705-707 删 runtime 早于 rooms :494 的 settle），静默丢弃；reserved → 丢弃 + log turn.activityOrphan（F10）
    touch(target)：activity ??= createActivityRing(state.deliveredAt, …)（首个信号才建，无信号的后端没有环，F1；建环即把 opId 追加到该会话键的历史表末尾，超过 10 条时按 ⑧ 淘汰最旧）；state.lastActivityAt = now；**不动计时器**（③ 到点再算）
    tool-start / tool-end → ring.push（维护 open 表）→ true 时 schedulePush
③ arm(opId, record)（取代 startTimer :353-364 的公式；touch 不重臂，省掉每个心跳一次的 clearTimeout + setTimeout）
    elapsed   = now − deliveredAt − pausedMs − (pausedSince ? now − pausedSince : 0)      （:357 原式）
    open      = activity.get(opId)?.ring.openCount() ?? 0
    idleLeft  = open > 0 ? ∞ : turnRunMaxMs − (now − lastActivityAt)        （N1b：工具运行中 = 活着，§10-7）
    wallLeft  = turnWallMaxMs − elapsed
    remaining = max(0, min(idleLeft, wallLeft))；remaining ≤ 0 → 立即 abort，不开计时器
    到点：按上式重算一次 → remaining' > 0 则按 remaining' 重臂（活动推后了截止、或开着的工具把静默截止推到无限；重算只在到点发生，次数 = 到点次数，不随信号数增长）；否则 log('turn.timeout', { operationId, cause: wallLeft <= idleLeft ? 'ceiling' : 'idle' }) + abort(cause === 'idle' ? 'timeout' : 'ceiling')
    初次武装仍在投递处（:687-689，lastActivityAt = deliveredAt）；resumeTimer（:374-383）先 lastActivityAt = now 再 arm
    唯一在到点之外的重臂：open 从 >0 降到 0（最后一个 tool-end）——此时计时器可能正挂在 6 h 的天花板上，touch 在 push 之后调一次 arm（每批并行工具一次，不随心跳数增长）；之后的静默截止 = 该 tool-end 时刻 + 30 min
④ 结算：deliver 的 catch（:695-698）reason 'timeout' → failed 'timeout'；'ceiling' → failed 'ceiling'；其它 → cancelled
    rooms.turnFinished（host/rooms/index.ts:509-521）：timeout 文案「…已超时取消（N 分钟没有新输出），可点「重试」」；新 ceiling 分支「…已超时取消（超过运行时长上限），可点「重试」」
⑤ 推送：schedulePush——无 flushTimer 且距上次推送 ≥ progressCoalesceMs → 立即 flush；否则 setTimeout(余量)（unref）
    flush(opId)：record = recordOf(opId)，undefined → 不推（记录已被 purgeOrphans 删，:1103；推了客户端会标 dirty 并重取一个 400）；否则 notify(opId, record.state)
    → subscribe.ts:111-116 → turnBoardEntry(…, facade.turns.activityOf(opId)) → bus.publish(kind='turn')
    /state：service.ts:205-206 的 boardEntryOf 多带 activityOf → 断线重连后环随快照回来
⑥ 冻结（幂等，先到者定；ranMs 只在 runtime 仍在时算得到）
    deliver：算出 settlement 后、runtime.delete（:705-707）之前——ranMs = now − deliveredAt − paused（本次尝试，:803 的式子，不加 record.runningMs），ring.freeze(ranMs, settlement.kind === 'done')；崩溃路径（:741-754）在 :749 之前同样冻结（turnDone = false；runtime 还在，所以 ranMs 取到那一刻的运行时长，同式）
    freeze 无论在哪冻结都顺手清 flushTimer（deliver / 崩溃路径 / settle）——否则冻结环会在 deliver 返回与执行器 settle 之间作为 delivered 态帧被推出去（F11）
    settle：写成功后、:838 终态 notify 之前再 freeze 一次——只在「投递尚未返回就被结算」的取消路径生效（cancelRoom / cancelBot 先 settle，环里还有 running 行），并清 flushTimer；:797 / :835 的早退不经过冻结
    终态 notify（settle :838）因此总带冻结环与 ranMs；done 回合的 ranMs 由 deliver 算出（settle 时 runtime 已删，算不出——不能放在那里）
⑦ 客户端：reducer case 'turn' 整条替换（:149-157，不改）；dirty 重取的 boardEntryOf(turn) 沿用上一条 entry 的 activity（一行）
    TurnActivity 组件按 useClientState((s) => s.turns.get(operationId)) 选条目（Y-9 写法，照 Stream.tsx:270）
⑧ 生命周期（每会话键最近 10 条，LRU）：historyOf: Map<sessionKey, operationId[]>（旧 → 新，含运行中那条）
    建环（touch 首个信号）：push 到该键的历史末尾；length > turnActivityHistoryMax → shift 最旧的 opId，删它的环与 flushTimer，并经 ⑤ 的 flush 对它再推一次（记录已删则不推；不带 activity，客户端摘掉旧摘要）
    markDelivered（:632-648）：只处理同 opId 的重试——该 opId 已有环（上一次尝试的）→ 删环与 flushTimer、从历史表移除，不推（:645 的 delivered 通知本身就是替换）；别的回合的环一律不动
    （实现注记）因此重试的 reserved 事件（来自 facade.turns.retry）仍带上一次尝试的冻结环，直到 delivered 事件替换——客户端整条替换即可；运行块只对带环的 delivered 条目挂，reserved 条目保留占位
    releaseMemoryOf（:782-792）/ dispose 删该 opId 的环与 flushTimer 与历史表项；forgetRoom（:1157-1172）/ forgetBot（:1125-1144）顺手删该键 / 该 bot 前缀的全部环与历史表（clearHistory 走的 forgetSession 不删，:1146）；重启后无环
```

- **为什么 `onActivity` 而不是扩 `onProgress`**：`onProgress` 是 worker 卡的持久步骤通道（`{ ...step }` 进帖子，`host/dispatch/index.ts:143`）、返回 Promise、cli-acp 的 `onNotification` 在 turn / worker 间共用——加 `callId` 会漏进存储，心跳 `text: ''` 得在 sink 侧过滤。新方法是零交叉的加法。
- **为什么环不放 `Runtime`**：`Runtime` 在投递返回时即删（`:705-707`），而摘要要活到回合之后。`activity: Map<operationId, { botId, roomId, ring, flushTimer }>` + `historyOf: Map<sessionKey, operationId[]>`，大小上界 = 每会话键 10 条保留（运行中的那条也在其中，另加至多 1 条已淘汰、替换通知尚未发出的）——最坏 1500 键 × 11 × 6 KB ≈ 99 MB 纯理论上界，常见规模 ≈ 660 KB（§1）；环在首个信号时懒建，`markDelivered` 不建。
- **为什么保留 10 条而不是 1 条或全部**：用户要「像 dsh 一样留在回复上」，1 条意味着只有最后一条回复有摘要、往上翻就没了；全部保留则内存随房间历史无界。10 条让一屏对话里的回复都带摘要，更早的回复失去摘要（帖子和回复本身不受影响）。
- **为什么 ranMs 在 `deliver` 算、冻结却两处写**：done 回合的 `settle` 由 rooms 执行器异步调用（`host/rooms/index.ts:494`），那时 `runtime` 已删（`:705-707`），`:803-804` 只能算出 `record.runningMs + 0`；而取消路径是 `settle` 先于 `deliver` 返回，终态 notify 从 `settle` 发出，环必须在那里已冻结。所以两处都调幂等的 `freeze`，带 ranMs 的那处是 `deliver`。
- **为什么每次投递预算重新起算**：静默预算若沿用 `record.runningMs` 的扣除（`:358`），一次跑了 2 小时（有活动）后失败再重试会得到 `max(0, 30 min − 120 min) = 0` 立即超时；天花板同理。总界由 `turnAttemptsMax` 给出（§11-2）。
- **为什么计时器到点才算、不在每次 touch 重臂**：cli-acp 的 `agent_message_chunk` 每片一条心跳（`host/backends/cli-acp/index.ts:407-410`），一个长回合几千次 touch，每次 `clearTimeout` + 新 `setTimeout` + 读表是纯浪费；到点重算一次得到同样的截止（`lastActivityAt + 30 min`）；重算次数等于到点次数（有活动就按新截止重臂一次），与心跳数无关。

### 4.2 失效协议（显式）

| 缓存 / 派生状态 | 失效条件 | 谁触发 |
|---|---|---|
| `Runtime.lastActivityAt` | 任何活动信号（不重臂计时器，到点重算；open 归零那一次除外）；恢复暂停时置为 now；投递返回即删 | turns |
| 环 `open` 表 | `tool-start` 加一；配对的 `tool-end` 减一（行已被裁也减）；`freeze` 清空；环被删随环消失 | turns |
| 活动环（运行中） | 首个活动信号时建并进入会话键的历史表；每 1 秒内至多一次随看板条目下发；`deliver` 返回 / `settle` 写成功 → 冻结 | turns |
| 活动环（冻结） | 同会话键的第 11 条环建立（LRU 淘汰 + 替换通知）；同 opId 重试的 `markDelivered`；`releaseMemoryOf`；`forgetRoom` / `forgetBot`；`dispose`；进程重启 | turns / 进程 |
| `state.turns.get(opId).activity` | 每条 `kind='turn'` 事件替换整条（含不带 activity 的替换通知）；`/state` 重建；`dropTurn` / `dropRoom` | reducer |
| 展开状态 | 组件内 `useState`，随挂载点卸载即失（运行块卸载 → 摘要行从收起开始） | TurnActivity |

隐式失效：没有新增。

### 4.3 界面

```
运行中（取代 Stream.tsx:120-125 的「思考中」块，key 改为 operationId）
┌ ● Alice 正在工作 · 第 3 步 · 42 秒                              ▾ ┐   <button class="br-activity__head" aria-expanded>，标题用 TextShimmer
│   ✓ Read · host/turns/index.ts                                       │   <ol class="br-steps">，复用 .br-steps / .br-steps__{state}
│   ✓ Grep · createTurns                                               │   running ▸ / done ✓ / failed ✕ 由 CSS ::before 画，文本保持纯字符串
│   ▸ Bash · pnpm typecheck                                            │
└──────────────────────────────────────────────────────────────────────┘
无 activity 的 delivered 回合 → 今天的「{name} 思考中」占位原样；reserved 回合同样

结束后（摘要行 = button，点击翻转展开，默认收起）
  挂载点 ① Message 正文首子元素（Stream.tsx:164-189；bot 帖且 post.turnOpId !== undefined，:173）——在引用块与 meta 行之上，即「回复上方」
  挂载点 ② SystemPost（:304）开头——失败 / 取消 / 超时的回合通知（rooms:516-521 带 turnOpId）
  done → 「已完成，用时 {duration}」（toolCalls > 0 → 追加「 · {count} 次工具调用」；无 ranMs → 只把时长短语换成「已完成」，toolCalls > 0 仍追加）
  failed → 「处理失败 · {count} 步」；cancelled → 「已停止 · {count} 步」；unknown → 不渲染
  闪帧：done 回合的终态 notify（settle，rooms:494）早于回复帖落地（rooms:497）几百毫秒——中间一帧既无运行块也无摘要，接受（与今天「思考中」消失到回复出现一致）
```

| 规则 | 说明 |
|---|---|
| 秒表 | 运行中的 1 Hz 本地 `setInterval`（dsh `RunningStatus` 同法，`RunningStatus.tsx:30`），`now − activity.startedAt`（host 的 `deliveredAt`，与 `ranMs` 同一起点）；**不用 `entry.since`**——SSE 与 `/state` 出口每次推送都传 `now()`（`subscribe.ts:83-91`、`:114`、`service.ts:207`），1 次/秒的活动推送会把它每秒重置、秒表永远显示 0。终态摘要用 host 的 `ranMs`（不含暂停）——两者在有审批卡挂起的回合上不相等，接受 |
| 「第 N 步」 | `toolCalls`（含被裁掉的）；为 0 时省略该段。时长格式 `formatDuration(ms, t)`：`{n} 秒` / `{n} 分 {s} 秒` / `{n} 小时 {m} 分` |
| 列表 | 旧 → 新；`dropped > 0` 时首行「更早的 {count} 步已省略」；纯文本（非 Markdown / HTML，同 worker 步骤行） |
| 对齐的是 dsh 的**回看态**粒度 | dsh 运行中只有一行「分类标签 · 参数摘要」（`ChatGroupSeat.tsx:114-133`），逐工具行只在展开 / 回看态；本设计按用户要求在运行中就逐工具一行，且不做中文分类标签（插件没有工具分类器），行文本沿用 worker 卡词汇 `tool: <name> · <detail>` |
| 渲染成本 | 推送 ≤ 1 次/秒 → **整条 Stream 重渲**（`useClientState((s) => s)` `Stream.tsx:36` + `new Map(state.turns)` `reducer.ts:154-156`），条目选择器只保护 `TurnActivity` 自身（F20）。S5 顺带做廉价收窄：`memo(Message)`，其 props 全部引用稳定——`failedTurns` 按 entry 引用稳定化（上一张表里同引用的数组复用，`Stream.tsx:62` / `:93`）、`nameOf` 用 `useMemo`、`retryable` 改传 `clearSeq` 在 Message 内算——让每条 bot 帖的 Markdown（无 memo，`:172`）不随活动推送重渲；Stream 自身与折叠 / 分组的 `useMemo`（`:48-52`）仍每秒重算，整 map / 全量快照选择器留作 §9 |
| 可访问性 | 头部 `<button aria-expanded>`；列表 `<ol aria-label=步骤>`；状态标用符号 + 文字，不只用颜色 |

## 5. 失败路径

| # | 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|---|
| F1 | 后端不发任何信号（ScriptedBackend、dsh-agent 升级前） | `lastActivityAt === deliveredAt` | 截止 = 投递 + 30 min（今天）；`activity` 为 `undefined` → 今天的占位、无摘要行 | 自动 |
| F2 | 一次 40 分钟的工具调用（测试套件 / 子代理），期间 stdout / 事件面静默 | `openCount > 0` | **视为活着**（用户决定 §10-7）：静默截止不适用，只剩天花板；活动行显示 `▸ Bash · …` 持续 running，用户看得出卡在哪一步 | 自动（工具结束 → open 归零 → 重臂，静默钟从 tool-end 起算） |
| F2b | 工具调用挂死、永不返回（不吐字节、不结束） | `openCount > 0` 直到天花板 | 静默预算发现不了；到 `turnWallMaxMs` → `failed 'ceiling'`（F8）。代价已在 §7 分歧三写明 | 天花板（默认 6 h）或用户手动取消 |
| F3 | `tool-end` 找不到开行（被 50 行上限裁掉、或来自 worker 路径） | `ring.push` 返回 false | 不加行；但若 `open` 表里有它（行被裁了、工具仍开着）仍把 `openCount` 减回去——否则一个被裁掉的长工具会让回合永远「活着」 | 无 |
| F4 | 环溢出（一回合 > 50 次工具调用） | `steps.length === 50` | 丢最旧、`dropped++`、`toolCalls` 继续累计；客户端首行「更早的 N 步已省略」；被裁的 running 行仍在 `open` 表里（仍算活着，见 F3） | 无 |
| F5 | 行文本含 CLI token / 控制字符 / 双向字符 / 过长 | — | 顺序固定 **redact → stripInvisible → 图元截**：先截再 redact 会把 token 截成半截，`redact` 是整串 `split(token).join`（`host/backends/claude-stream-json/index.ts:825`）认不出残片。stream-json：per-spawn `redact`（:825）→ `stripInvisible`（:621）→ `toolLineOf` 按图元截到 120 码元；cli-acp / dsh-agent 无 token 概念，走后两步。环、DTO、日志都只含清洗后的文本（日志只记 opId / callId / 工具名）。worker 路径今天先截后 redact（:1341）是既有问题，不在本设计修、也不再复制 | 无 |
| F6 | 审批 / 提问卡挂起期间后端仍在发信号 | `pausedSince !== undefined` | 只更新 `lastActivityAt` 与环，不重臂（timer 已清，:369-371）；恢复时 `lastActivityAt = now` → 完整 30 分钟窗口；`tests/turns/question-card.test.ts:170-175` 不变 | 自动 |
| F7 | 恢复暂停时天花板已到 | `arm` 算出 `remaining ≤ 0` | 立即 `abort('ceiling')`，不开计时器 | 可重试 |
| F8 | 天花板触发（持续活动 > 6 h） | `wallLeft <= idleLeft` 到点 | `failed 'ceiling'`（F2 路径，可重试）；系统帖「超过运行时长上限」；log `turn.timeout cause='ceiling'` | 用户重试 |
| F9 | 回合结束后迟到的信号（被 abort 的投递仍在适配器里，`:846` 故意保留 Runtime） | `ownerOf` 对终态返回 `undefined`（:395） | 丢弃；环已冻结 | 无 |
| F10 | 信号找不到主人 | `!runtime.has(target.operationId)` | 按 `target.state` 分流：`delivered` → 「投递已返回、等待结算」的正常窗口（`:705-707` 删 runtime 早于 rooms `:494` 的 settle，几十毫秒到数秒），静默丢弃、不记日志；`reserved`（open 期间就收到帧）→ 丢弃 + log `turn.activityOrphan`；都不建环 | 无 |
| F11 | 回合在 flush timer 挂着时结算 | `settle` | 清 flushTimer；终态 notify 立即带冻结环（`deliver` 已冻结，或本处冻结）；投递崩溃路径（`:741-754`）与 `releaseMemoryOf` 同样清 timer | 自动 |
| F11b | 推送 / 替换通知时记录已被 `purgeOrphans` 删（`:1103`，启动步 0） | `recordOf(opId) === undefined` | 不推（推了客户端会标 dirty 并重取一个 400，`subscribe.ts:112-115`、`reducer.ts:150-152`）；环随 `releaseMemoryOf` 已删 | 无 |
| F12 | 冻结时仍有 running 的行（ACP 允许并行、end 信号丢失） | `freeze` | done 回合 → `done`，其它 → `failed`（不知道结果，按回合终态） | 无 |
| F13 | 心跳 / 信号误入 worker 卡 | — | 不可能：`onActivity` 是新方法，worker sink 不实现它；`onProgress` 不变 | — |
| F14 | 上一回合的迟到事件落进同一会话的下一回合 | sink 按会话键归属（:388-396） | 归到新回合，环里多一行错位的步（残余，接受）；槽位只在上一次投递真的退出后才交接（`:713-716`） | 无 |
| F15 | SSE 丢事件 | 断线 | `/state` 的 `boardEntryOf` 带 `activity` → 环随快照回来；dirty 重取时 reducer 沿用上一条的 `activity`。重连续传窗口 = `EVENT_BUS_RING`（1024，`constants.ts:37`）÷ 事件速率：N 个运行回合各 1 次/秒时 ≈ 1024/N 秒，断得更久即 resync（整份 `/state`，含 `STATE_POSTS_TAIL` 帖）；客户端 pending 缓冲同以此封顶（`reducer.ts:118`） | 自动 |
| F16 | 进程重启 / 插件重载 | — | 环全在内存 → 消失；F18 `probeReply` 落回的回复无摘要、无步骤可回看（「丢掉吧」）；`dispose` 清表 | 无 |
| F17 | 用户取消 / 清空房间 / 删房间 / 删 bot | 既有路径 | 结算 cancelled；环冻结；摘要「已停止 · N 步」挂在回合通知帖上。删房间 / 删 bot 走 `forgetRoom`（`:1157-1172`）/ `forgetBot`（`:1125-1144`）顺手删该键的环；`removeMember` 走 `forgetSession`、`clearHistory` 走逐成员 `forgetSession`（`:1146`）都不清环（折叠区里的旧回复仍带摘要；有界，重启即清） | — |
| F18 | `turns.maxWallMs` < 30 min | 配置 | `arm` 取较小者 → 天花板总先到；zod `.min(60_000)` 挡住离谱值，不做交叉校验 | 用户改配置 |
| F19 | 名额等待（Z-2）与新语义 | — | `makeRoomForSession`（:497-501）的等待上限改读 `turnWallMaxMs`（K11）：一个持续产出的会话可合法占槽至天花板，等待者等到那之前都不算失败；到点仍是 `BackendOpenError('config', false, 'no session slot freed within …')` → failed、系统帖、可重试。被 abort 却卡在适配器里的投递（Z-2 的理由）让等待者最多等一个天花板而非 30 min | 用户重试 / 调低 `turns.maxWallMs` |
| F20 | 1/s 推送撞上 Stream 的全量快照订阅 | — | 每个运行中的回合每秒重渲一次整条流（与今天任何 SSE 事件一样）；`TurnActivity` 用条目选择器、`Message` 用 `memo` + 稳定 props（§4.3）把 Markdown 重渲挡掉；Stream 自身的整 map / 全量快照选择器不在本设计收窄（§9） | — |
| F21 | 帧 / update 的调用 id 缺失（假服务器只保证 `toolCallId`，`tests/cli-acp/fake-acp-server.mjs:64`；stream-json 的 `block.id` 无校验，`:1187` 今天只读 `block.name`） | `callId === ''` | 环给开行一个环内序号键（并行行不串）；结束信号 id 为空 → 丢弃（冻结时按 F12 关闭）。不记日志（帧形状由 CLI 决定，不是故障） | 无 |

队列 / 重试上限：无新增队列；每回合一个 `flushTimer`（unref）。

## 6. 迁移

| 对象 | 做法 |
|---|---|
| 旧客户端收到带 `activity` 的条目 | zod object 默认剥离未知键；照旧显示「思考中」占位，无活动行 / 摘要 |
| 旧适配器（不发 `onActivity`） | `onActivity?` 可选 → turns 不调即无信号 → 今天行为 |
| 存量回合记录 / 帖子 | 无字段变化；重启后的旧回合无摘要 |
| 文案 | 超时帖由「N 分钟内未回复」改为「N 分钟没有新输出」（仅 `timeout`；`已超时取消` 子串不变，F2 测试照过）；名额等待超时的 `BackendOpenError` 文案数值跟随 `turnWallMaxMs`（`tests/turns/session-cap.test.ts:144` 的 `60 ms` 改读夹具的天花板） |
| 文档 | `DECISIONS.md` 新节（取下一个未用字母；含「Z-2 的等待上限由 `turnRunMaxMs` 改为 `turnWallMaxMs`」）；`CONTRACT-CHANGE-REQUESTS.md`「Applied by design 008」三条加法；`VERIFICATION.md`「设计 008」清单；`README.md` 一句 |

## 7. 权衡（三份设计的分歧与取舍，每个决定带代价）

分歧一：**端口**——扩 `ProgressStep` 加 `callId` / `state`、心跳用 `text: ''`（最小改动）vs 新可选方法 `onActivity`。取后者：`onProgress` 是 worker 卡的持久通道、异步、turn / worker 共用，三种交叉都要加守卫；新方法零交叉、同步、可选即兼容。分歧二：**列表里要不要叙事 / 思考行**——用户原话是「一次工具调用一行」，且 cli-acp 的思考块逐片段到达会在几秒内把工具行挤出环；取「只有工具行，文本块只当心跳」。分歧三：**工具运行中是否视为活着**（只有天花板约束）——用户定义的信号是「还在产出输出」；一个不吐字节的 40 分钟工具调用在 host 看与挂死不可区分。三份设计倾向字面规则，**用户定为「工具运行中 = 活着」**（§10-7）：挂死的代价由天花板（6 h）+ 手动取消 + 活动行上看得见的 `▸` 承担。分歧四：**预算按尝试还是跨尝试**——跨尝试沿用 `record.runningMs` 会让重试后的预算归零（§4.1），取按尝试；总界 3 × 6 h。分歧五：**替换时机**——`reserve` 还是 `markDelivered`；回合排队期间旧摘要仍对应「上一条回复」，取 `markDelivered`（Runtime 诞生的点；环本身等首个信号才建）。分歧六：**名额等待上限跟着谁**——30 min 原是按「忙会话至多 30 min 必结束」校准的，008 后忙会话可合法占到天花板，取等待上限 = 天花板（K11）。

| # | 决定 | 收益 | 下游代价 |
|---|---|---|---|
| K1 | 静默预算：`lastActivityAt + turnRunMaxMs`，初值 = `deliveredAt`；计时器到点重算而非每次信号重臂；`openCount > 0` 时静默截止为 ∞（只有天花板） | N1 由构造成立；用户要的「还在产出就等」与「工具运行中 = 活着」；几千次心跳零计时器开销 | `startTimer` 公式整体换掉；`record.runningMs` 退出预算（只剩展示 / DTO）；F2 文案改字；每次到点多一次重算（有活动则重臂），不随信号数增长；open 归零那一次额外重臂；挂死工具要等天花板 |
| K2 | 绝对天花板 6 h，`Config.turns.maxWallMs`，按投递计、不含等人时间 | 永远有活动的循环 bot 有界；与 dsh 长任务相容 | 一条新配置链路（limits → host/index → app → turns → 夹具）；最坏 3 × 6 h；rooms 多一个文案分支；冻结契约加法 |
| K3 | 暂停语义保持且优先于活动；恢复时 `lastActivityAt = now` | 人不会被判静默；今天的 pause / resume 结构不动 | 人可让回合无限等（今天已如此）；恢复后窗口对后端略宽松 |
| K4 | 新端口 `onActivity`（三型信号），不碰 `onProgress` | worker 路径零改动；可选即兼容；同步 | `host/ports.ts` 冻结加法登记；三个适配器各一处解析；测试夹具加三个辅助 |
| K5 | 环独立于 `Runtime`，按 operationId，首个信号懒建；每会话键保留最近 10 条（`historyOf` LRU），同 opId 重试在 `markDelivered` 删上一条 | 摘要活到回合之后，一屏对话里的回复都带摘要；无信号后端的界面与今天逐字相同（F1）；重试自然丢掉上一次尝试；内存有界 | turns 多两张小 Map 与清理点（建环淘汰 / `markDelivered` / `releaseMemoryOf` / `forgetRoom` / `forgetBot` / `dispose`）；第 11 条环建立时旧回合多一次 notify；最坏 1500 键 × 11 × 6 KB ≈ 99 MB 纯理论上界（实际只对发过信号的回合存在）；`host/turns/index.ts` 已 1259 行 → 环本体放 `host/turns/activity.ts` |
| K6 | 随 `TurnBoardEntryDto.activity?` 下发，SSE 与 `/state` 同源 | 条目本就非持久 → N3 零存储改动；断线由快照兜底 | `TurnsFacade.activityOf`、`subscribe.ts` 与 `api/dto.ts` 各加一参；reducer 重取沿用上一条；每事件 ≤ 6 KB |
| K7 | host 侧节流：首条立即、其后 ≤ 1/s；终态立即且仅一次 | 事件量从「每帧一条」压到每回合每秒一条；最后一步不丢 | 每运行回合一个 setTimeout；客户端最多滞后 1 s；**每个运行回合每秒 = 整条流重渲**（含每条 bot 帖的 Markdown，S5 用 `memo(Message)` 挡掉）；事件环 1024 格被 N 个运行回合各 1/s 吃掉 → 重连续传窗口 ≈ 1024/N 秒，超出即 resync（F15） |
| K8 | 环里只有工具行；行文本 `tool: <name> · <detail>` 整行截到 120 码元，`toolDetailOf` 抽到 `host/backends/tool-detail.ts`（先 redact 再截） | 用户要的粒度；第三个使用方出现才抽共享；与 worker 卡词汇一致；host 产出的行恒过 DTO 校验（一条超长行会让该回合的事件被客户端静默丢掉，`controller.ts:296-299`） | 没有 dsh 的中文分类标签；叙事 / 思考不可回看；`approvalSummaryOf` 的码元截断不复用（会截半个代理对） |
| K9 | stream-json 新增 `user` 帧 `tool_result` 分支；dsh-agent 消费 `tool/call` / `tool/result`；cli-acp 读 `rawInput` | 三个后端都有 start / end 配对与关键参数 | 各适配器 10–30 行；dsh 的 `arguments` 解析失败只剩名字；ACP 的 `in_progress` 不显式暴露（只当心跳） |
| K10 | 客户端一个模块 `TurnActivity.tsx`、两个导出（`TurnActivityRunning` / `TurnActivitySummary`，共用步骤列表）——挂载点决定变体：bot 回复帖必须只出摘要（重试后的回复帖与新投递的回合同一个 operationId，一个组件按 state 切换会在回复上出运行块）；条目选择器，展开状态局部 `useState`，1 Hz 本地秒表读 `activity.startedAt` | 零 store 字段；组件自身不随别的回合重渲；运行块卸载 → 摘要自然从收起开始 | 运行中秒表按墙钟、终态按 `ranMs`（有暂停的回合两者不等；`formatDuration` 钳到 0，客户端时钟落后不打印负数）；Stream 多一个 import 与两个挂载点；17 个 locale 键（含切换按钮 title 与状态符号的文字替代，可访问性）；`▸ ✓ ✕` 的 `::before` 限定在 `.br-activity__steps` 之下，worker 卡外观不变 |
| K11 | 等名额上限改用 `turnWallMaxMs`（不再借 `turnRunMaxMs`） | 与「一个会话可合法占槽多久」同一个数：有长回合时排队回合不再被误判失败；Z-2 的目的（卡在适配器里的投递不让等待者无界）仍成立 | 卡死场景等待者最多等 6 h 才失败（今天 30 min）；`session-cap.test.ts:144` 的文案与 Z-2 要改；`limits.ts:44` 注释与 DECISIONS 写明 `turnRunMaxMs` 只剩静默预算一个用途 |
| K12 | 两种超时用 abort reason 区分（`'timeout'` / `'ceiling'`） | 系统帖能说清「不说话了」还是「太久了」；F2 不变 | `deliver` catch 多一个条件；rooms 多一个分支；天花板文案不带具体小时数（rooms 不知道 Config 值） |

## 8. 垂直切片（每片可独立验证）

| 片 | 内容 | 验证 |
|---|---|---|
| S1 | 协议 / 端口 / 配置：`LIMITS` 四键（含 `turnActivityHistoryMax = 10`）；`TurnActivityStepDtoSchema` / `TurnActivityDtoSchema`（含 `startedAt`）/ `TurnBoardEntryDtoSchema.activity?`；`BackendSink.onActivity?`；`TurnsFacade.activityOf`；`Config.turns.maxWallMs` 接线（含夹具 `AppHarnessOptions.turnWallMaxMs` → `createApp` 透传，照 `maxOpenSessions`）；`CONTRACT-CHANGE-REQUESTS.md` 登记 | `tests/protocol` 加「旧条目无 activity 可解析、> 50 步被拒、host 产出的最长行（含 emoji / 代理对，整行恰 120 码元）能被 `TurnBoardEntryDtoSchema` 解析」往返用例；`tests/api/routes.test.ts` 的 `/state` 在无环时不带 `activity` 键（两个出口同源）、`activityOf` 为 undefined；typecheck；无行为变化（final-review / question-card 全过；session-cap 的文案随 K11 改） |
| S2 | 环本体 `host/turns/activity.ts`（含 `open` 表与 `openCount()`）+ `host/backends/tool-detail.ts`（redact → 去不可见 → 图元截到码元预算） | 新 `tests/turns/activity.test.ts`：start / end 配对、未知 callId 丢弃、空 callId 的并行开行不串、冻结关闭 running 行并清空 open、冻结幂等（先到的 ranMs 留下）、冻结后忽略、50 行上限 + dropped / toolCalls 计数、整行截到 120 码元含 emoji（detail 预算 = 120 − 前缀）、redact 先于截断（半截 token 不出现）、**openCount：开 2 关 1 → 1；行被上限裁掉后 tool-end 仍减回 0；freeze 后恒 0**；变异：去掉配对查找 → 配对用例失败；改成先截后 redact → 半截 token 用例失败；open 表改从可见行数推 → 「裁掉后仍减回」用例失败 |
| S3 | turns：`Runtime.lastActivityAt`、`arm` 双截止 + 到点重算、`touch`（懒建环、不重臂）、resume 重置、reason 二分、sink `onActivity`、活动表（建 / 替换 / 冻结 / 清理）、`schedulePush`、`activityOf`、两个出口带字段、等名额上限改读天花板；rooms 的 ceiling 文案与 idle 文案改字；夹具三个辅助 + `turnWallMaxMs` | 新 `tests/turns/turn-idle.test.ts`（小预算真计时器，照 `final-review.test.ts:85-105`）：(a) 无信号 → 投递 + 预算到点 failed `timeout`；(b) 每 20 ms 心跳、预算 60 ms → 活过 150 ms，停后约 60 ms failed；(c) 预算 60 ms、天花板 150 ms、持续心跳 → 约 150 ms failed `ceiling` + 「上限」帖；(d) 挂起期间心跳不重臂，resolve 后预算从头（`question-card.test.ts:170-175` 原样；用例在挂起期间还发了一对 tool-start / tool-end——心跳本就不重臂，只有「去掉暂停守卫」的变异会让工具对在挂起中重臂，单靠心跳抓不到）；(e) 结算后的信号不改变 `activityOf`，且 delivered 态、runtime 已删窗口内的信号不打 `turn.activityOrphan`；(f) 同 (bot, 房间) 连续投递 11 个回合（各发一次信号）：第 11 条环建立时第 1 回合 `activityOf` 变 `undefined` 且收到恰一次不带 activity 的事件，第 2–10 回合的环仍在；(f') 同 opId 重试：上一次尝试的环被删、新环在首个信号后存在、不多出 notify；(g) 预算设大、1.2 s 内 20 次 tool-start → 监听器收到该 opId 的**活动推送**（`delivered` 态、带 `activity` 的事件）≤ 3——reserved / markDelivered / 终态事件不是推送、不在计数内（实测 2）；(h) `h.restart()` 后 `/state` 无 activity；(i) done 回合的 `activityOf().ranMs` ≈ 实际时长（夹具 100 ms 后返回 → 90–300 ms，上界放宽以耐机器负载），同值经终态事件与 `/state` 到客户端；(j) `purgeOrphans` 删记录后 flush 对该 opId 不推；(k) `forgetRoom` / `forgetBot` 后该键的环消失、`forgetSession` 后仍在；(l) 预算 60 ms、天花板 150 ms、一次 tool-start 不结束、无其它信号 → 约 150 ms failed `ceiling`（静默预算不触发）；(m) 同 (l) 但天花板放到 400 ms、100 ms 时 tool-end → 约 160 ms（tool-end + 60 ms）failed `timeout`，不是 400 ms 的天花板——open 归零时重臂（原文写天花板 150 ms，与「160 ms 才 timeout」算术上矛盾：150 会先到；S6 更正）。变异：去掉 touch → (b) 失败；去掉暂停守卫 → (d)；去掉节流 → (g)；冻结挪回 `settle` 内算 ranMs → (i) 失败；`markDelivered` 改回建环 → ScriptedBackend 的 delivered 回合 `activityOf` 非 undefined → (a) 失败；arm 去掉 `open > 0` 分支 → (l) 失败；open 归零不重臂 → (m) 失败；LRU 上限去掉 → (f) 失败 |
| S4 | 三个适配器：stream-json（心跳含子代理帧、`tool_use` 带 detail + callId + redact、新增 `user` / `tool_result` 分支）；cli-acp（心跳含 message chunk、`tool_call` 读 `rawInput`、`tool_call_update` → end）；dsh-agent（`tool/call` / `tool/result` / 其它事件心跳）；`onProgress` 不动。先给 `tests/cli-acp/fake-acp-server.mjs` 的 echo 模式（`normalReply`，`:64-65`）的 `tool_call` 加 `rawInput: { command: … }`——今天它没有，S4 的断言无处可来 | `tests/backends/claude-stream-json.test.ts` 加「tool_use → tool-start 带 file_path；is_error 的 tool_result → failed；一条会被截断的长命令里的 token 变 `[token]`、截断后无半截 token；子代理帧 → heartbeat 但不进环」；`tests/cli-acp/cli-acp.test.ts` 加「running → done 配对、detail 来自 rawInput」；dsh-agent 用 `tests/backends/dsh-agent-credential-fallback.test.ts` 的事件钩子注入 `tool/call` / `tool/result`；既有 worker 进度测试不动即证 `ProgressStep` 未变。变异：去掉 `user` 帧分支 → 配对用例失败 |
| S5 | 客户端：`client/stream/activityModel.ts`（计数 / 时长 / 文案键 / `failedTurnsOf` 的引用稳定化）；`TurnActivity.tsx`（运行块 + 摘要两个导出）；Stream 运行块替换（:120-125）、`memo(Message)` + 稳定 props、Message 首子元素、SystemPost 首行；reducer 重取沿用 activity；locale zh / en；`.br-activity__*`、`.br-steps__running\|done\|failed` 样式 | 新 `tests/client-infra/activity-model.test.ts`（含：同一组 entry 引用 → `failedTurnsOf` 返回同一数组；换一个 entry → 只该帖的数组变）；`store-reducer.test.ts` 加「带 activity 的条目替换、不带 activity 的替换通知、重取沿用、推送后 `startedAt` 不变、`selectTurnEntry` 对别的回合的推送引用稳定」；`locale.test.ts` parity 自动 + 文案专项；`pnpm build`；界面列入 `VERIFICATION.md` 待真机（运行中列表、秒表在推送间不归零、收起 / 展开、摘要点开、失败摘要、超时帖新文案；50 帖房间 + 1 运行回合用 React Profiler 看 `Message` 不随活动推送重渲）。**没有组件渲染 / 重渲计数用例**：node --test 直接跑源码、Node 装不了 `.tsx`，dsh 客户端 primitives 在没有 `window` 时抛错，仓库也没装 jsdom / react-test-renderer——「组件自身不随别的回合重渲」只能在纯函数层证（选择器的引用稳定 + 索引数组的引用稳定），组件本身留给真机。变异：秒表改用 `since` → 「不归零」用例失败；reducer 重取不沿用 activity → store-reducer 用例失败；`selectTurnEntry` 每次新建对象 → 引用稳定用例失败 |
| S6 | 文档：`DECISIONS.md` 新节（按尝试计的预算变化、心跳约定、名额等待共用、`丢掉吧` 解读、秒表口径偏差、Stream 选择器既有问题）；`VERIFICATION.md`；`README.md` | — |

顺序：S1 → S2 → S3 → S4 → S5 → S6。S3 是最大的一片；S3 完成即可用夹具信号端到端验证空闲超时，S4 让三个真实后端发出信号。

## 9. 砍掉 / 已知限制

- ❌ 活动落存储（`TurnRecord` / `PostRecord` / 帖子）——用户「丢掉吧」（读法见 §10）。
- ❌ stream-json 启用 `--include-partial-messages` 做逐 token 活动：帧量会撞 `maxFramesPerTurn`（50 000，`:180`）且改传输旗标要重新对 CLI 验证；长模型生成期间仍是整帧粒度的静默，30 分钟静默阈值足够宽容。
- ❌ dsh-agent 的流式活动：dsh 没有模型流式的 session 事件（`types.d.ts:329-347`），粒度下限 = 一个 step；一次 > 30 分钟的纯思考会被判静默。
- ❌ 按工具类型的静默豁免（如只豁免 Bash、Read 照样计时）：用户定的是「工具运行中 = 活着」一刀切，挂死的代价由天花板承担（§7 分歧三）。
- ❌ 保留每个 (bot, 房间) 全部回合的摘要直到重启：内存随房间历史无界；取最近 10 条（§10-5），更早的回复失去摘要。
- ❌ 复用 dsh ui-tool / ui-chat 的标题生产者与中文分类标签（「正在读取文件 · …」）：包不在 devDependencies / node_modules / inject 白名单；行文本沿用 worker 卡词汇。
- ❌ 叙事 / 思考行进列表（dsh 回看态有「N 条消息」「已思考」）：只有工具行；subagent 委派也计入「N 次工具调用」（dsh 单列，`contract/turn-process.ts:44-46`）。
- ❌ 运行中标题的 150 ms 最短驻留防抖（`ChatGroupSeat.tsx:28`）：列表是追加式而非单行切换，不需要。
- ❌ 重试保留上一次尝试的步骤：每次投递删上一条，新环等首个信号再建。
- ❌ `clearHistory` / `removeMember`（都走 `forgetSession`）顺带清环：折叠区里的旧回复要保留摘要；有界（每会话键 ≤ 10 条）、重启即清。删房间 / 删 bot（`forgetRoom` / `forgetBot`）清，§4.1 ⑧。
- ❌ 收窄 `Stream.tsx:32` / `:36` 的整 map / 全量快照选择器（违反 `react.tsx:22-25` 规则的既有问题）：本设计只做 `memo(Message)` + 稳定 props 这一层，Stream 自身仍每个运行回合每秒重渲一次；记入 DECISIONS 作后续任务。
- ❌ 再加一个独立的「名额等待上限」配置键：等待上限直接用 `turnWallMaxMs`（K11），用户嫌长就调低天花板；`turnRunMaxMs` 只剩静默预算一个含义。
- ❌ 活动推送走事件环之外的通道（避开 1024 格的重连窗口）：要动 SSE 协议；N 个运行回合时窗口 ≈ 1024/N 秒，超出只是多一次 `/state`，接受（F15）。
- ❌ 审批 / 提问挂起期间冻结客户端秒表：host 的 `ranMs` 不含暂停，客户端在两次推送之间看不到暂停；终态摘要以 host 值为准。
- ❌ worker 卡 `br-steps__*` 的样式补全：类名今天已渲染（`Cards.tsx:169`）但无 CSS；本设计只给活动行加样式，不动 worker 卡外观——`▸ ✓ ✕` 的 `::before` 限定在 `.br-activity__steps` 之下，worker 卡（同样类名、十进制序号）不受影响，所以也不存在「共用类名的顺带收益」。
- ⚠️ 上一回合的迟到事件可能在新回合的环里多一行（F14）；被裁掉的旧行不可回看（F4）。

## 10. 用户的决定（已定，不重开）

| # | 决定 |
|---|---|
| 1 | **活动行**：回合运行时，房间按 dsh 会话界面的粒度显示它在做什么——一次工具调用一行（工具名 + 关键参数摘要），带 running / done / failed 标记；计步（第 N 步）与计时（秒）；列表可展开 / 收起，运行中展开 |
| 2 | **回合后摘要行**：结束后一条摘要留在回复上方（「已完成，用时 N 秒 · 5 次工具调用」/「处理失败 · 3 步」），可点开回看步骤——「像 dsh 一样留在回复上（可点开回看）」 |
| 3 | **只在内存**：每回合一条有界环（约 50 步、每步约 120 字符），随回合状态推送（至多 1 次/秒），从不写存储，重启即失 |
| 4 | **空闲超时**：还在处理（还在产出输出、只是没结果）的 bot 要等——超时从「投递后 30 分钟」改为「连续 30 分钟无活动」；每个活动信号（工具开始 / 结束、文本块、思考块）推进截止；加一个绝对天花板作后盾（默认 6 h，经插件 Config 可改，照 `sessions.maxOpen`）；不发信号的后端保持今天行为 |
| 5 | **摘要保留最近 10 条回合**（2026-12-15 答 §11-1）：内存里每个 (bot, 房间) 保留最近 10 条回合的环，第 11 条投递时最旧的被摘掉（那条回复失去摘要，回复本身不动）；不落库、重启即失 |
| 6 | **天花板默认 6 小时可配置**（2026-12-15 答 §11-2）：配置键 `turns.maxWallMs`（毫秒，`.min(60_000)`，不提供关闭）；静默预算与天花板都**按每次投递**计——重试后拿到全新的 30 分钟静默窗口（最坏 3 × 6 h） |
| 7 | **工具运行中 = 活着**（2026-12-15 答 §11-3）：有工具调用开着（开始后、结束前）的回合不受静默预算约束，只受天花板；挂死的工具要等到天花板（6 h）或手动取消，活动行上能看到它一直 `▸` |

**「丢掉吧」的实现读法（已随 §10-5 确认）**：摘要行与步骤列表**只在内存**——不写任何存储、进程重启（⌘Q 重开）即消失；每个 (bot, 房间) 保留最近 10 条回合（更早的回复失去摘要）；同一天重试某回合则丢掉上一次尝试的步骤、从新环开始。

## 11. 开放问题（已全部答毕，2026-12-15）

| # | 问题 | 答复 → 并入 |
|---|---|---|
| 1 | §10 的「丢掉吧」读法对吗？ | **最近 10 条回合** → N7 / §4.1 ⑧ / K5 / §10-5 |
| 2 | 天花板默认 6 h、配置键 `turns.maxWallMs`、按每次投递计，可以吗？ | **6 小时可配置** → K2 / §1 / §10-6 |
| 3 | 一次 40 分钟的工具调用期间 host 看不到任何输出：要不要「工具调用开始后、结束前视为活着」？ | **工具运行中 = 活着** → N1b / §4.1 ③ / F2 / §10-7 |
