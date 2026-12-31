# 设计 017 · 人交办的任务自动成单：占位先建、小模型拆题、派工与交接自动挂载

状态（2026-12-29）　**S1–S4 已落地**。交接芯片显示成员名，找不到成员时显示 id。已在隔离环境验证存储、回滚与浏览器交互，真实 dsh 客户端和在线模型待验。见 [验收记录](../../VERIFICATION.md)。

### 实现校正

- 2026-12-29 用户反馈直接交付后工单还停在待开始。D9 和 N6 按 DECISIONS AM-14 修订，已有自动单启动时按回合、答复和交接结果校正。
- 2026-12-30 按用户确认（DECISIONS AM-17，方案 2）修订多 Bot 多轮交接绑定：将 `BINDING_DEPTH_MAX` 放宽至 `LIMITS.handoffDepthHardMax`（64），纳入 `handoff_failed` 回溯；当持有开放自动单的 Bot 交接给其他成员时，在交接投递前为目标成员按 `(roomId, sourcePostId, ownerBotId)` 幂等创建同源协作单（继承去前置 `@` 的初始任务标题，`titleSource: 'model'`，`mail: false`），并纳入 `syncTurn`（直接回复自动 `done`、拒收交接自动 `canceled`、并发同单活跃回合不互相抢关）与启动恢复。非 `@` 自发帖仍保持 D11 不自动建单。
- 2026-12-30 落地 DECISIONS AM-18：补齐交接后状态闭环（`host/items/closure.ts` + `reconcileHandoffClosure`，覆盖单向委托、扇出全完成、多跳级联、往返闭环、`handoff_result`/`handoff_failed` 接管及协作者显式 `item_done`），首帖辅助总结同步刷新快速交接协作单标题；右栏升级为基于 `made.actor` 的递进层级树 + 组头摘要进度 + 成员回复 / 交接芯片 / 派工芯片精准跳转。

- F18 在恢复中立即结束 delivered 回合。因此在 `turns.recover()` 之前取启动快照，在 `dispatch.recover()` 之后补单。未持久化 addressed，整帖无单时用当前名称核对 @，引用按当前回复模式核对，受众只来自启动快照。期间改名或切换模式可能影响判断。
- 辅助任务还注册了独立的 Loader 设置行。模型流必须明确结束于 stop，回收会额外检查提问、准备中的派工和活动 worker。单张工单写失败不影响其它成员。
- 回滚脚本随包使用 `lib/rollback.js`，支持真实存储信封与测试信封。清空矩阵实际在 001 附录 E，004 的 N1 也已同步。§11 保留分片计划，实际契约和验证以交付记录为准。

## 0. 一句话

人显式 @ 成员发出的帖子，宿主**立刻**为每个被 @ 且未暂停的成员建一张占位工单（标题 = 正文首行），再由 dsh 辅助模型（便宜）异步按 bot 拆题、补描述、判定不是任务则回收；此后这个回合派出的 worker、@ 出去的交接，由宿主**按代码推导**挂到这张单上，模型不需要知道单的 id，只需在系统提示里有一条「跟着你的单要维护」的规则。

## 1. 背景

- 工单只能由模型主动调 `item_add` / CLI `item-add` 建（I6、I7，`host/items/index.ts` `create`）。没有任何提示要求它这么做；dsh-agent 的人设完全不提工单。本机真实数据：工单表自 12-15 清空后为 0 张。
- 派工（`dispatch.start`）从不建单，`item_id` 可选，显式传入也只校验 owner、不写链接；关闭守卫经 `openWorkOf` 按 itemId 聚合 dispatch 记录，与 `links` 无关。交接（handoff）与工单无任何关系。所以「人交办 → bot-a 派给多个 bot」这条链上没有任何留痕。
- 用户的判断：对人发出的指令必须有留痕；总结交给便宜模型可负担；关联由代码维护比写进正文好；派工 / 交接都应记到这张单下。

非目标：人建单的界面（决定 6 不变）；bot 自发任务仍走 `item_add`（提示怎么加见 §7）；父单 / 子单层级；自动关闭由成员维护的任务；`'all'` / `'bot'` 模式下无人被 @ 的帖建单。

## 2. 领域模型与不变量

### 2.1 术语

| 术语 | 定义 |
|---|---|
| 交办帖 | 人发的、显式 @ 了 ≥ 1 个成员 bot 的帖子（含「引用 = 隐式 @」）：`resolved.addressed === true`。受众规则本身不变（设计 001 §4.1） |
| 占位单 | 交办帖落地时宿主同步建出的工单，每个被 @ 且未暂停的成员一张，owner = 该 bot，标题 = 正文首行，`sourcePostId` = 该帖，`titleSource = 'first-line'` |
| 来源帖 | 占位单的 `sourcePostId`；一张单最多一个来源帖；人手建的单没有 |
| 绑定 | 「某个回合挂着哪张单」的推导结果：沿触发链回到来源帖，取该帖的单中 owner = 本回合 bot 的那张；不落盘 |
| 任务总结 | 辅助模型对一条交办帖的一次调用：按 bot 输出 是否任务 / 标题 / 描述 |

### 2.2 不变量

| # | 不变量 | 落点 |
|---|---|---|
| N1 | 建单集合 = `resolved.addressed` 为 true 时的 `resolved.botIds`（显式 @ 或引用到、且未暂停）；每个 bot 恰一张；无人被 @ 的帖（`'all'` / `'bot'` 模式下的受众）不建单 | `host/rooms` post 执行器 → `items.placeholdersFor` |
| N2 | 占位单先于回合预留落表；回合正文、回合上下文都不含工单 id；建单是留痕不是闸门：任一张建失败只记日志，帖与回合照常 | 同上，F9 |
| N3 | 占位单的 `made` 事件邮标为 null（帖子本身已唤醒受众，不重复唤醒，4.1 唤醒链） | `items.create` 新入参 `mail: false` |
| N4 | 绑定只经代码推导：post 触发 → 来源帖的单（owner = 本回合 bot）；handoff / handoff_result 触发 → 经 `PeerMail.srcTurnOpId` 回溯到源回合（深度 ≤ 3、visited 防环）；wake 触发 → 事件所属单；推不出、或推出单的 owner ≠ 本回合 bot → 无绑定。绑定不跨 owner | `shared/domain/itemBinding.ts`（纯函数） |
| N5 | 绑定只用于**挂载**（派工填 `itemId`、交接写链接）与「省略 `item_id` 时替模型填 id」；填进去的 id 仍过原有守卫（I7、DW4），不授予任何新权限 | `host/dispatch`、`host/tools`、`host/cli`、`host/rooms` |
| N6 | 回收只在同一个 `table.update` 回调内判定「除 `made` 与系统源回合进度外无事件、无链接、`titleSource = 'first-line'`、仍开放」并写终态 `canceled`（system actor），随后 `delete` 行；迟到写入因终态被 I7 拒绝（fail closed） | `items.reclaim` |
| N7 | 一条交办帖的任务总结至多一次（按 `sourcePostId` 幂等，内存 Set）；失败不回收，只保留首行标题；总结绝不在房间执行器内 await（I18），串行队列 ≤ 2 并发 | `host/items/summary.ts` |
| N8 | 交接链接种类 `handoff` 只由宿主经 `ItemsModule.link` 写入（幂等、不过 I7、邮标 null）；门面与工具 / CLI 都不暴露它 | `host/items/placeholder.ts` |

## 3. 决定

| # | 决定 | 理由 |
|---|---|---|
| D1 | 多个 bot 被 @：**每个 bot 一张单**，标题各自拆分 | 和「单 owner」、I7、设计 10「各跑一轮互看不见」一致；观感问题由右栏按来源帖分组解决 |
| D2 | 占位标题 = 正文首个非空行，截 `itemTitleMax`；描述空 | 确定性、零延迟；人发帖到 bot 开跑不等模型 |
| D3 | 总结一次调用覆盖整条帖：输入正文（≤ 4096 字节，只截正文）+ 受众 bot（名字 + SOUL 首段 ≤ 300 字），输出每个 bot 的 `{isTask, title, description}`；标题要求写清「这个 bot 负责的那一部分」 | 用户要求「@ 多个时标题应准确拆分任务」 |
| D4 | 总结回来后 `applySummary`：单上尚无 `edited` 事件 → 写一条 system actor 的 `edited` 事件（title / description / `titleSource='model'`，同步 `made.data.title`，`version` +1）；已有 `edited`（owner 已自己写过）→ 只补空描述、不改标题，记 `item.summaryApplied{partial:true}` | 它是建单的收尾，但 owner 的编辑不能被静默覆盖；事件日志必须能看出谁改了标题 |
| D5 | 某个 bot `isTask=false` → 回收该 bot 的占位单（N6）；总结失败 / 超时 / 不可解析 → 全部保留首行标题 | 宁可多建一张可取消的单，不漏一张 |
| D6 | 回合与单的关联不写进正文；模型只得到一条系统提示规则（§5.6）；`item_set` / `item_ask` / `item_done` / `item_link` 省略 `item_id` = 当前回合绑定的单；`item_show` / `item_comment` 仍必填（读与评论不属于「维护这张单」的规则，少动两个工具） | 用户判断「由代码关联更好」；省略规则与 `dispatch_id` 一致 |
| D7 | 派工不带 `item_id` 时自动填入调用回合的绑定单（只填 id，**不写** `linked{dispatch}`——显式路径今天也不写，守卫经 `openWorkOf` 聚合已覆盖）；交接预留成功时给源回合的绑定单写 `linked{type:'handoff', ref: mailId, toBotId}`，单非开放态则跳过 | 留痕树在交接这一步不断；不给事件日志开第二条写法 |
| D8 | 交接记法复用 `linked` 事件 + 新链接种类，不加新事件类型 | 现有链接芯片即可渲染；改动是枚举加一项 |
| D9 | 自动单投递后进入进行中。非空答复已落库且无交接、无提问、无链接、无显式维护、无活动派工时由宿主收尾。失败、取消回合、结果未知或空回复转等待 | 直接交付可省工具调用。系统进度事件不发邮件，I6 仍在写入时复查 |
| D10 | 辅助模型任务 `bot-rooms-task-summary`，经 `@deepseek-ai/dsh-auxiliary-model` 的 `AuxiliaryModel.bindSlot` 声明（`defaultModel: 'auxiliary'`、`defaultEffort: 'lowest'`），走 dsh 的辅助模型设置（可单独指定模型与推理等级） | dsh 自身的会话标题就是这样接的 |
| D11 | **建单范围 = 显式 @ 的成员**（N1）；`'all'` / `'bot'` 模式下无人被 @ 的帖不建单；被 @ 但已暂停的 bot 不建单 | 用户原话「per mentioned bot」；受众 ≠ @，若按受众建，`'all'` 房每帖都建 N 张 + 一次模型调用，`itemsMax`（500）无回收会很快满 |
| D12 | **右栏只对 `sourcePostId !== undefined` 且开放的单显示「取消」**（发 `item.transition{to:'canceled'}`，不带 force；有 worker 在跑时宿主拒绝，客户端只显示拒绝文案）；其余仍只读（DECISIONS「终审处理 · client」C-1 / C-2 维持） | Q1 已决；不能用 `titleSource` 门控——L2 默认值让人手建的单也带 `first-line` |
| D13 | **总结读 SOUL 首段**，≤ 300 字（`LIMITS.summarySoulMax`） | Q2 已决；拆题质量依赖角色信息 |
| D14 | **辅助模型参数**：`maxTokens 2048`、不设温度（dsh 的标题任务也不设）、超时 8 s（`AbortSignal.any`）、输入 4096 字节；记 DECISIONS AL-6 | Q3 已决；dsh 会话标题任务用 4096 / 4096 / 60 s，本任务输出是 ≤ N 个 bot 的 JSON，8 s 足够且不让占位单悬挂太久 |
| D15 | **wake 触发的回合绑定事件所属单**（`items.wakeInfo(eventId).itemId`，owner 必须等于回合 bot） | Q4 已决 |
| D16 | 占位建单失败（`itemsMax` 满 / 存储错误 / owner 已删）**不拦帖**：逐 bot catch、记 `item.placeholderFailed`，继续预留；预留失败时把本帖刚建的占位单回收（它们满足 N6），不启动总结 | F9 / F10；I17 预占由执行器既有路径释放，不受影响 |
| D17 | F1 补扫只补「回合仍在跑（reserved / delivered）的帖」：bot 集直接取这些回合的 `botId`（不重算受众、不查成员表）；帖已落地但从未预留（崩溃在建单前）的窗口不补，人重新 @ 即可 | 精确、零 schema 变更，且回收过的帖（回合已结束）不会被每次重启重建再调一次模型 |
| D18 | 清空历史（设计 004）**不碰工单**：清空取消回合后留下的开放占位单由人点「取消」收拾（Q1 正是为此）；右栏「来自 #N」跳转先 `expandClearPost` | 004 N1「不删记录」不变；不在清空路径上新增写工单的分支 |
| D19 | 总结在执行器 `pushFifo` 之后 `void summary.run(post.id)`，绝不 await；总结模块自带串行队列；`applySummary` / `reclaim` 直接写 items 表，不经房间队列 | I18 与单命令 < 50 ms 预算（001 §4.1）；多帖连发不并发打辅助模型 |
| D20 | 回滚开关 `Config.items.autoCreate`（默认 true；false = 不建占位、不跑总结、不自动挂载，已有单照常可读）；二进制回退前必跑 `scripts/strip-design-016.mjs`（S3 交付，dry-run 默认、`--apply` 写、幂等） | 旧插件读到 `handoff` 链接会让**整个存储域 open 失败**（`invalid-record`，所有表不可用），不是单条记录不可读 |

## 4. 契约变更

枚举与字段只加不改（ADR-3）。下表每行即 `CONTRACT-CHANGE-REQUESTS.md`「Applied by design 016」节的待登记行（本设计只列不登；各片登记自己标 (S n) 的行）。冻结清单：`shared/protocol/*`、`shared/domain/*`、`host/facade.ts`、`host/ports.ts`、`host/index.ts` `Config`、`package.json` 依赖。

| Contract | Change | Why | Design 016 |
|---|---|---|---|
| `shared/domain/types.ts` | `ItemLink` += `{type:'handoff', ref: mailId, toBotId}`；`BotItem` += `sourcePostId?: string`、`titleSource: 'first-line' \| 'model'`；新常量 `ITEM_LINK_TYPES`、`ITEM_TITLE_SOURCES`（I15 三层镜像） | 交接留痕、占位单来源、跨层核对 | 017 §4 (S1) |
| `shared/domain/itemBinding.ts`、`taskSummary.ts`（新） | 纯函数：`boundItemOf` / `distinctBindingOf` / `BINDING_DEPTH_MAX` / `BindingReads` / `ItemBinding`；`firstNonEmptyLine` / `soulFirstParagraph` / `clipBytes` / `parseTaskSummary` | N4 推导、D2 / D3 / D13 的纯规则；经 `index.ts` 导出 | 017 §4 (S1) |
| `shared/protocol/enums.ts`、`limits.ts` | `ITEM_LINK_TYPES`、`ITEM_TITLE_SOURCES`；`LIMITS` += `summarySoulMax: 300`(S1)、`summaryTimeoutMs: 8_000`、`summaryMaxTokens: 2048`、`summaryInputMaxBytes: 4096`(S2) | 上限只定义一次；I15 | 017 §4 (S1/S2) |
| `shared/protocol/dto.ts` | `ItemLinkDtoSchema` += `handoff`；`ItemDtoSchema` += `sourcePostId: id.optional()`、`titleSource: z.enum(ITEM_TITLE_SOURCES).optional()`（线上不 default，旧宿主可解析） | 右栏分组 / 取消门控 / 芯片 | 017 §4 (S1) |
| `host/storage/records.ts` → `records-primitives.ts` + `records-items.ts` | items 段与 `id` / `ms` / `QuestionRecordSchema` 拆到两个新文件，`records.ts` 显式再导出（导入点零改动）；`ItemRecordSchema` += `sourcePostId: id.optional()`、`titleSource: z.enum(ITEM_TITLE_SOURCES).default('first-line')`（旧行可解析）；`ItemLinkRecordSchema` += `handoff` | `records.ts` 已 517 行超限；循环导入会让 `z.array(QuestionRecordSchema)` 在 TDZ 读到未初始化常量 | 017 §4 (S1) |
| `host/facade.ts` `ItemsFacade.create` | 入参 += `sourcePostId?: string`、`mail?: boolean`（默认 true = 今天的规则；false → `made.mail = null`）；同 `(roomId, sourcePostId, ownerId)` 已存在则返回它（F6） | N3、F6 | 017 §4 (S2) |
| `host/facade.ts` `HandoffFacade` | += `factsOf(mailId): {srcTurnOpId, fromBotId, toBotId} \| undefined`（模块内 `infoOf` 已有） | 绑定推导要读邮件；工具 / CLI 只拿得到门面 | 017 §4 (S3) |
| `shared/protocol/cli.ts` | `'item-update'`、`'item-ask'` 的 `itemId: id` → `id.optional()`；`bin/bot-rooms.mjs` 两动词的 `required()` 去掉 `itemId`，用法文本改 `[--item-id <id>]` | 省略规则要到达宿主，bin 不能先退出 2 | 017 §4 (S3) |
| `host/index.ts` `Config` | += `items: { autoCreate: boolean }`（默认 true） | 回滚开关（D20） | 017 §4 (S2) |
| `package.json` | `@deepseek-ai/dsh-auxiliary-model` 作为 optional peerDependency（`>=0.2.2-rc.3 <0.5.0`）+ devDependency `0.4.0-rc.1`；tsdown `neverBundle` 保持外置 | `bindSlot` 要调包内私有方法，不能鸭子类型 | 017 §4 (S2) |

不改的契约：`ItemEventKind`（D8 复用 `linked`）；`CLI_VERBS`；`ItemActor`（已有 `system`）；`item.create` 命令；`host/ports.ts`（工具侧不加 `turnOpId`，见 §7）。

## 5. 数据流

### 5.1 交办：帖落地 → 占位单 → 预留回合 → 总结 → 回收

```
人发帖（resolved.addressed = true，botIds = [bot-a, bot-b]）
 → host/rooms post 执行器步骤 2：posts.append 落帖（不变）
 → 步骤 2.5（新）：items.placeholdersFor(post, botIds, text)
      for bot：items.create{owner=bot, title=首行, sourcePostId=post.id, mail:false, titleSource:'first-line', actor:{kind:'human'}}
      逐 bot catch → item.placeholderFailed{postId, botId, reason}，帖继续（F9）
 → 步骤 3：turns.reserve(post 触发, botIds)（不变；正文不含工单）
      失败 → 回收本帖刚建的占位单（F10），不启动总结
 → 步骤 4：pushFifo → log('post.accepted')
 → void items.summarize(post.id)      ← 不 await（I18）；模块内串行队列；一次调用，≤ 8 s
      解析 → for bot：isTask ? applySummary（D4）: reclaim（N6）
      失败 → item.summaryFailed{reason}，占位单原样保留（F2）
```

预留回合不等总结；右栏在帖落地当帧出现 N 张同标题的单，通常 1–3 s 后标题各就各位。无人被 @ 的帖（`'all'` / `'bot'` 受众）不建单、不调模型。

### 5.2 绑定推导（纯函数，N4）

```
boundItemOf(turn, reads, depth = 0, forBotId = turn.botId):   ← forBotId / roomId 始终是最初那个回合的
  沿触发链找到候选单：
    post            → itemsOfRoom(roomId).find(sourcePostId = trigger.postId)
    handoff(_result)→ mail = reads.mailOf(trigger.mailId)；src = reads.turnOf(mail.srcTurnOpId)
                      无 mail / 无 src，或 depth ≥ BINDING_DEPTH_MAX(3)，或 src 已访问过 → {kind:'none', reason}
                      否则 boundItemOf(src, reads, depth + 1, forBotId)
    wake            → reads.itemIdOfEvent(trigger.eventId) 对应的单
    其它（handoff_failed / worker_failed）→ {kind:'none', reason:'no-source'}
  再按 owner 过滤：候选单 ownerId === forBotId ? {kind:'item', itemId} : {kind:'none', reason:'not-owner'}
  reason ∈ 'no-source' | 'depth' | 'cycle' | 'no-item' | 'not-owner'

distinctBindingOf(turns, reads):  同一 (bot, 房间) 的多条 delivered 回合（主线 + 分叉）各取绑定，按 itemId 去重
  → 0 个 none | 1 个 item | ≥ 2 个 ambiguous{itemIds}
```

推导不落盘；`reads` 由调用方从门面拼装（`items.list`、`turns.get`、`handoff.factsOf`（S3 新增）、`items.wakeInfo`）。工具与 CLI 拿不到 turnOpId（`BotToolContext` 无、主线 CLI 身份无），按「该 bot 在该房间 delivered 的回合」识别调用回合，经 `distinctBindingOf` 判定；分叉 CLI 身份带 `turnOpId`，可直取。

### 5.3 派工自动挂载

`dispatch.start(botId, {roomId, task, itemId?})`：`itemId` 省略 → 经 `bindingOf(botId, roomId)` 取 `distinctBindingOf`；恰一张 → 填入 `itemId`，与显式传入同路（DW4 owner 校验、`openWorkOf` 聚合）；none / ambiguous → 不填，记 `dispatch.linkSkipped{reason}`，模型可显式传 `item_id`。不写 `linked{dispatch}`（D7）。

### 5.4 交接挂载

`host/rooms` `handoffEval`：预留成功并 `handoff.commit` 之后，对源回合 `boundItemOf`；有绑定且单开放 → 对每封 mail `items.link(单, {type:'handoff', ref: mailId, toBotId}, actor = 源回合 bot)`（幂等、不过 I7、无邮标）；单非开放 → `item.linkSkipped{reason:'closed'}`；写失败 → `item.linkFailed`，交接照常（F5）。接收方 bot-b 的回合按 §5.2 只绑定**它自己**在同一帖下的单（若它也被 @），不继承 bot-a 的单。

### 5.5 留痕长什么样

| 事件 | 谁写 | 何时 |
|---|---|---|
| `made`（mail null） | 宿主（actor = 发帖人） | 占位 |
| `edited`（system actor） | 宿主 | 总结落地（D4） |
| `linked{handoff}` | 宿主 | 交接预留成功 |
| `commented{worker 结果}` | 宿主 | worker 完成 / 失败（不变） |
| `status` / `commented` / `edited` / `ask` | owner bot 或人 | 模型按规则维护、人取消（不变） |

派工今天不写 `linked{dispatch}`，本设计也不加；「哪些 worker 挂在这张单下」看 dispatch 记录（关闭守卫同源）。

### 5.6 模型被告知什么（一次，系统提示）

> 人 @ 你交办的任务，系统已为它开了一张工单并跟着你的这个回合。状态变化时用 `item_set`，需要人拍板用 `item_ask`，做完用 `item_done`；不必传 `item_id`。你派工或 @ 其他成员时不必提这张单，系统会挂上去。

dsh-agent：加为第二个 `systemPrompt.section`（同 order 0，靠 dsh 的名字序排法人设之后）。CLI 系：`cliSection` 加一行，并把 `item-update` / `item-ask` 行的 `--item-id` 标为可省；stream-json 人设块追加同一行；codex 无提示面，规则落在 `item-update` / `item-ask` 工具描述。一份文本 `host/backends/itemRule.ts` 供四处引用。

### 5.7 客户端

右栏按 `sourcePostId` 分组（「来自 #42 · 3 个 bot」折叠头，组头点击 = `expandClearPost` + `scrollToPost`）、行上 `handoff` 芯片「交接 → bot-b」与「来自 #N」跳转、**自动建单的开放行上一个「取消」**（D12）；徽标口径不变（非终态计数）。消息流人自己的帖子行有「工单 ×N」标记，仅提示（title），不做跨栏滚动。

### 5.8 可观测（全部 `log(event, data)`；不含正文 / SOUL 文本，只带长度）

| 事件 | 带什么 | 哪里 |
|---|---|---|
| `item.placeholderCreated` | `postId, n` | 执行器步骤 2.5 |
| `item.placeholderFailed` | `postId, botId, reason` | 同上（F9） |
| `item.placeholderReclaimed` | `postId, n, reason:'reserve-failed'` | 步骤 3 catch（F10） |
| `item.summarySkipped` | `postId, reason: 'unavailable' \| 'alreadyRun' \| 'disabled'` | 总结入口 |
| `item.summaryApplied` | `postId, partial?, finish` | `applySummary` |
| `item.summaryFailed` | `postId, reason` | 总结失败（F2） |
| `item.reclaimed` / `item.reclaimSkipped` | `itemId, postId` / `itemId, reason` | `reclaim` |
| `item.recovered` | `n` | F1 补扫 |
| `item.linked` / `item.linkSkipped` / `item.linkFailed` | `itemId, type:'handoff', toBotId` / `itemId, reason` / `itemId, error` | 交接挂载 |
| `item.bindingLost` | `botId, roomId, reason` | 绑定为 none 且 reason ∈ depth / cycle 时的调用点 |
| `dispatch.linkSkipped` | `dispatchId, reason: 'none' \| 'ambiguous'` | 派工自动挂载 |
| `effect.summary` | `available: boolean` | `routes.registered` 时 |

日志事件已同步至 001 附录 F，后续新增事件随对应改动登记。

## 6. 失败路径

| # | 情况 | 处理 | 可观测 |
|---|---|---|---|
| F1 | 帖落地后崩溃，重启时该帖的回合仍 reserved / delivered | `recoverPlaceholders`：对这些回合的每个 `botId`，无 `(sourcePostId, owner)` 单 → 补建占位单；该帖仍有 `first-line` 单 → 跑一次总结（`titleSource='model'` 的单跳过）。回合已结束的帖不补（含已回收的，避免每次重启重调模型） | `item.recovered{n}` |
| F2 | 总结超时 / 辅助模型不可用 / JSON 不可解析 / botId 不在受众 / finish ≠ stop | 不回收，保留首行标题；该帖记一次失败，不重试 | `item.summaryFailed{reason}` |
| F3 | 回收判定失败（已有事件 / 链接 / `titleSource='model'` / 非开放） | 不回收，保留 | `item.reclaimSkipped{reason}` |
| F4 | 绑定歧义（主线 + 分叉同时 delivered 且绑不同单） | 派工不填 `itemId`；工具 `ToolFailure('ItemRequired')` 文案列出候选 id；CLI `invalidRequest` 同义 | `dispatch.linkSkipped` / `ToolFailure` |
| F5 | 交接链接写失败或单已非开放 | 交接照常，单上少一条链接 | `item.linkFailed` / `item.linkSkipped` |
| F6 | 同一帖命令重放 | 建单按 `(sourcePostId, owner)` 幂等（`items.create` 内查）。崩溃在 `posts.append` 之后、`commands.record` 之前：重试产生**新帖**，单随帖一起重复——与帖子本身既有行为一致，不另修 | — |
| F7 | 人取消某张占位单（或 bot 已 `item_done`）后总结才回来 | 终态单一律不动（不写描述、不回收） | `item.summaryApplied{terminal:true}` |
| F8 | 旧版插件读到 `handoff` 链接 | 旧 zod 联合解析失败 → `storageDomain.open()` 整域 `invalid-record` → **所有表不可用**。二进制回退前**必须**跑 `scripts/strip-design-016.mjs`（只删 `links[].type='handoff'`；`sourcePostId` / `titleSource` 被旧 schema 剥掉即可） | 脚本打印计数 |
| F9 | 占位建单本身失败（`itemsMax` 500 满 / owner 已删 / 写盘错误） | 逐 bot catch，帖与回合不受影响；重启由 F1 兜底（若回合仍在跑） | `item.placeholderFailed` |
| F10 | 占位单已建、`turns.reserve` 失败 | 在步骤 3 的 catch 里对本帖刚建的占位单逐一 `reclaim`（满足 N6）；总结不启动；预占仍由既有路径释放 | `item.placeholderReclaimed` |
| F11 | 回溯深度 > 3 或链成环 | 无绑定；工具 / CLI 按 F4 的 none 分支要求明示 | `item.bindingLost{reason}` |

## 7. 权衡

- **为何只对显式 @ 建单（D11）**：受众 ≠ @——`'all'` 房每帖都有受众，按受众建就是每帖 N 张单 + 一次模型调用。显式 @ 是人「交办」的明确信号；没 @ 的帖想留痕，人 @ 一下即可。
- **为何不写进回合正文**：模型不需要 id 也能维护单（省略规则），正文不加字就不存在「等总结再预留」的时序问题，也没有 1 s 延迟。
- **为何绑定不跨 owner（N4）**：交接后 bot-b 的工作记在 bot-a 的单上看似合理，但 `dispatch.start` 对显式 `itemId` 校验 owner（DW4）、`item_set` 等过 I7——自动填一张别人的单会让原本能成功的派工失败。交接的留痕由源回合写 `linked{handoff}` 已经够了。
- **为何工具侧不补 `turnOpId`**：`BotToolContext` 只有 `sessionId`；精确解析要在 `turns` 加 `operationIdOf(botId, roomId, sessionId)` 读接口（冻结契约新行）。主线 + 分叉同时 delivered 且绑不同单才歧义，此时模型明示 `item_id` 即可；先接受这一不对称，真机若频繁命中再开小片。
- **为何回收是「update 写终态再 delete」而不是直接 delete（N6）**：KV 只有 `update` / `delete`，没有 compare-and-delete；判定和 delete 之间可能落下一条事件，直接删会丢写。先在同一次 `update` 内判并写 `canceled`，迟到写入被 I7 拒绝，再删行。删掉房内最大序号的单会让下一张复用该 #号——该单从建成到回收 ≤ 8 s 且无任何事件，接受。
- **为何 F1 只补回合仍在跑的帖（D17）**：补扫若按「有受众且无单」判，回收过的帖每次重启都会重建 + 重调模型；要精确区分「没建」与「回收了」需给 Post 行加字段（schema 变更）。按回合状态判零 schema 变更、bot 集精确；代价是「帖落地但从未预留」的窗口不补——人没收到回复自然会重新 @。
- **为何复用 `linked` 而非新事件**：新事件类型要动四类模型枚举、DTO 与渲染；链接芯片已存在。代价是「交接」与「分派」在语义上不分——如实记录「此回合 @ 了谁」，由人判断。
- **直接交付的边界**　仅凭非空直接答复无法鉴别纯文字进度汇报。未完成的工作应显式设置状态、提问或派工。
- **bot 自发任务的提示**：本设计只覆盖人交办的链；bot 自己判断该建单的情形（§1 非目标）仍按 DECISIONS 待补一条「人交办以外的跟踪需求可用 `item_add`」，不在本设计内强制。

## 8. 垂直切片

| 片 | 内容 | 验证 |
|---|---|---|
| S1 | 契约 + 纯函数：`ITEM_LINK_TYPES` / `ITEM_TITLE_SOURCES`、`ItemLink.handoff`、`sourcePostId` / `titleSource`、`records.ts` 拆分、`itemBinding.ts`、`taskSummary.ts`；旧行可解析断言；001 索引 / 附录 C / I 行注记 | `tests/protocol`、`tests/storage`、`tests/domain`；行为零变化，一次性环境自测即可 |
| S2 | 占位单与总结：执行器步骤 2.5、`items.create` 新入参、`placeholder.ts` / `summary.ts`、辅助模型声明与端口、F1 补扫、F9 / F10、`Config.items.autoCreate`；001 §4.1 / §5.3 | `tests/items`、`tests/app`（假辅助模型：成功 / 拆分 / 非任务 / 超时 / 坏 JSON / 不可用）；一次性环境实跑；⌘Q |
| S3 | 自动挂载：`HandoffFacade.factsOf`、派工填 id、交接 `linked{handoff}`、工具与 CLI / bin 的省略规则、剥除脚本；001 附录 F | `tests/dispatch`、`tests/handoff`、`tests/tools`、`tests/cli-acp`；一次性环境；⌘Q |
| S4 | 提示行为段（四个提示面）+ 右栏分组 / 芯片 / 跳转 / 「取消」/ 帖子标记 | `tests/backends`（文本钉死）、`tests/client-infra`；浏览器实点；⌘R / ⌘Q |
| 回滚 | `Config.items.autoCreate=false` 关建单与总结；二进制回退前跑 `scripts/strip-design-016.mjs`（S3 交付） | 脚本 dry-run 在 `DSH_HOME` 副本上跑一次 |

顺序 S1 → S2 → S3 → S4；S4 的提示段承诺「不必传 `item_id`」，必须在 S3 之后合入。详细步骤见 §11。

## 9. 用户的决定（2026-12-29）

- 人交办的任务必须有留痕；总结交给便宜模型；关联由代码维护，不写进正文。
- **每个被 @ 的 bot 一张占位单**，宿主在回合预留前同步建出，标题 = 首行，`made` 邮标 null，回合正文不含工单（N1–N3，D11：只对显式 @ 建单，`'all'` / `'bot'` 受众不算）。
- 辅助模型（任务 `bot-rooms-task-summary`）异步按 bot 拆题 `{isTask, title, description}`；非任务 → 只在单未被碰过时回收；失败 → 保留首行标题（D3–D5）。
- 绑定由代码从触发源推导（post → 来源帖的单；handoff → 经 `srcTurnOpId` 回溯，深度 ≤ 3；wake → 事件所属单），只授予自动挂载，I7 不变（N4、N5）。
- 模型只得到一条系统提示规则；`item_set` / `item_ask` / `item_done` / `item_link` 与 CLI `item-update` / `item-ask` 可省 id：恰一张 → 用它；无 → `ToolFailure`；歧义 → 要求明示（D6）。
- Q1 右栏只对自动建的单（`sourcePostId` 存在）显示「取消」，其余只读（D12）；Q2 总结读 SOUL 首段 ≤ 300 字（D13）；Q3 参数照 dsh 标题任务的做法、数值记 DECISIONS AL-6（D14）；Q4 wake 回合绑定事件所属单（D15）。
- 多个 bot 被 @ 时标题要按 bot 准确拆分（D1、D3）；交接记到单下（D7、D8）。

## 10. 开放问题

| # | 问题 | 现状 |
|---|---|---|
| Q5 | `itemsMax`（500）对占位单的回收 / 上限策略：非任务单已回收（删行），任务单长期留存；满后 `items.create` 抛错 → F9 只记日志、不再建单 | 本设计不加 GC；真机若触顶再议（可能给 canceled / done 的老单加清扫） |
| Q6 | 「取消」不带 force：有 worker 在跑时宿主拒绝（`ItemHasOpenWork`），客户端只显示拒绝文案 | 先按最小方案；若真机觉得该二次确认后 force，再开小片 |

## 11. 附录 A · 开发方案

每片：目标 / 步骤表（文件 · 位置 · 改动 · 为什么）/ 测试（文件 · 用例 · 变异）/ 验收命令 / 回滚。测试命令前台跑并设硬超时：`perl -e 'alarm N; exec @ARGV' -- <cmd>`。非真实全量 = `node --test tests/api tests/app tests/backends tests/bots tests/cli-acp tests/client-infra tests/dispatch tests/domain tests/handoff tests/items tests/posts tests/protocol tests/scaffold tests/storage tests/tools tests/turns`。DECISIONS 节名 `AL`（AK 之后下一个未用名）：AL-1–5（S1）、AL-6–7（S2）、AL-8（S3）、AL-9–13（S4）。

### 11.1 S1 · 契约 + 纯函数

**目标**：L0 / L1 / L2 三层同步加字段与枚举（ADR-3 只加不改），绑定与总结解析的纯函数落地，`records.ts` 回到 500 行内；不含任何运行时行为。

| 文件 | 位置 | 改动 | 为什么 |
|---|---|---|---|
| `shared/protocol/enums.ts` | `ITEM_EVENT_KINDS` 之后 | `export const ITEM_LINK_TYPES = ['dispatch','pr','url','file','handoff'] as const` + `ItemLinkType`；`ITEM_TITLE_SOURCES = ['first-line','model'] as const` + `ItemTitleSource` | 链接种类此前只是四处字面量、无跨层核对（I15 漏洞） |
| `shared/protocol/limits.ts` | items 段之后 | `summarySoulMax: 300`（注释「设计 017 D13」）；其余总结常量留 S2 | 上限只定义一次；避免推测性字段 |
| `shared/domain/types.ts` | `:8-10` 旁；`:436-453` | 领域副本 `ITEM_LINK_TYPES` / `ITEM_TITLE_SOURCES`（`satisfies readonly ItemLink['type'][]`）；`ItemLink` += `{type:'handoff', ref, toBotId}`；`BotItem` += `sourcePostId?: string \| undefined`、`titleSource: ItemTitleSource` | I15 每层各写一份；L1 必填而线上可选（L2 默认值保证解析后总有值） |
| `shared/domain/itemBinding.ts`（新） | — | `BINDING_DEPTH_MAX = 3`；`BindingReads {itemsOfRoom, turnOf, mailOf, itemIdOfEvent}`；`ItemBinding = {kind:'item', itemId} \| {kind:'none', reason} \| {kind:'ambiguous', itemIds}`；`boundItemOf(turn, reads, depth = 0)`（§5.2：沿链回来源帖、visited 防环、owner 过滤）；`distinctBindingOf(turns, reads)` | N4：读接口以参数注入保持纯函数；`ambiguous` 带 `itemIds` 供文案列候选；结果不抛 `BotRoomsError`（宿主自选错误码） |
| `shared/domain/taskSummary.ts`（新） | — | `firstNonEmptyLine(text, max)`；`soulFirstParagraph(soul, max)`（按空行切、CRLF 也切）；`clipBytes(text, maxBytes)`（UTF-8 安全截断，不切半个字符）；`parseTaskSummary(raw, audience, limits)` → `{ok:true, perBot} \| {ok:false, reason}`，reason ∈ notJson / notArray / badEntry / unknownBot / missingBot / duplicateBot / badTitle / badDescription；剥一层 Markdown 代码围栏（`json` 围栏）；顺序按 audience | D2 / D3 / D14 的纯规则；严格到「每个受众 bot 恰一次」是有意的——任一不满足即整体 F2 |
| `shared/domain/index.ts` | 导出表 | 加 `itemBinding.ts` / `taskSummary.ts` 的导出 | L1 出口统一；`tests/domain/contract.test.ts` 的导出面与纯度断言据此生效 |
| `host/storage/records-primitives.ts`（新） | — | 搬入 `id`、`ms`（原 `records.ts:20-21`，模块私有）与 `QuestionRecordSchema`（`:107`）并导出 | 叶子模块：`records-items.ts` 不能从 `records.ts` 导入（ESM 先求值依赖，`z.array(QuestionRecordSchema)` 会在 TDZ 抛 ReferenceError） |
| `host/storage/records-items.ts`（新） | — | 搬入 `records.ts:297-363` items 段与 `:490-505` `toItem` / `toItemEvent`；加法：`ItemLinkRecordSchema` += `{type:z.literal('handoff'), ref:id, toBotId:id}`；`ItemRecordSchema` += `sourcePostId: id.optional()`、`titleSource: z.enum(ITEM_TITLE_SOURCES).default('first-line')`；`toItem` 带出两字段。只从 `records-primitives.ts` 导入 | `.default()` 让旧行解析出确定值；`records.ts` 517 行已超限 |
| `host/storage/records.ts` | `:20-21`、`:107`、`:297-363`、`:490-505` | 删搬走的段；`export {…} from './records-primitives.ts'` / `'./records-items.ts'` 显式再导出（`id` / `ms` 保持不导出） | 13 个测试文件都从这里导入，再导出让导入点零改动；`spec.ts` 不变 |
| `host/items/index.ts` | `create()` 的 `record` 字面量 | += `titleSource: 'first-line'` | `ItemRecord` 新必填键，不加则 typecheck 红；S1 唯一触碰运行时处，行为零变化 |
| `shared/protocol/dto.ts` | `:221-226`、`:250-270` | `ItemLinkDtoSchema` += handoff 成员；`ItemDtoSchema` += `sourcePostId: id.optional()`、`titleSource: z.enum(ITEM_TITLE_SOURCES).optional()`（`closedAt` 前） | L0 要能解析旧宿主的 `/state`，也能被旧客户端 strip；线上不 default |
| `client/tabs/ItemsTab.tsx` | `linkLabel` 的 switch | += `case 'handoff'`，返回 `` `${t('items.link.handoff')} → ${link.toBotId}` `` | 无 default 的穷举 switch，不加 case 则 typecheck 红；bot 名解析归 S4 |
| `client/locale.ts` | 键联合 `:50-52`；zh / en | += `'items.link.handoff'`（交接 / hand-off） | `as const satisfies` 缺一种语言即红 |
| `tests/domain/items.test.ts`、`tests/tools/bot-tools.test.ts` | `BotItem` 字面量 fixture | += `titleSource: 'first-line'` | 新必填字段；其余 I6 / I7 用例不动 |
| `tests/domain/contract.test.ts` | `FUNCTIONS`、`files` | += `boundItemOf, distinctBindingOf, parseTaskSummary, firstNonEmptyLine, soulFirstParagraph, clipBytes`；files += `itemBinding, taskSummary` | 否则纯度测试（无 dsh 导入 / 无 IO）不覆盖新文件 |
| `tests/protocol/enums.test.ts` | `sameSet` 处 | 新用例「item link types and title sources are equal across layers (design 016)」 | I15 补上链接种类一直缺的核对 |
| `tests/protocol/item-links.test.ts`（新） | — | 手写最小 `ItemDto` fixture（`dto.ts:250-270` 全部必填键）；用例见下表 | 仓库里没有现成的 item fixture |
| `tests/storage/domain-spec.test.ts` | `:119-123` 旧 item 行旁 | 新用例见下表；**先**直接 `import … from '../../host/storage/records-items.ts'`（再经 `records.ts` 导入一次） | 首个导入点是 `records-items.ts` 才能证明没有循环 TDZ |
| `CONTRACT-CHANGE-REQUESTS.md` | 文末新节「Applied by design 016 · 人交办的任务自动成单」 | 表头 `Contract \| Change \| Why \| Design 016`；登记 §4 标 (S1) 的 5 行；节首一句列出 (S2) / (S3) 行由各自片登记 | 冻结契约每次变更一行；避免 S2 / S3 重新推导 |
| `DECISIONS.md` | 新节 `## AL`（紧随 AK） | AL-1 用户决定（指向 §9）；AL-2 `titleSource` L2 `.default` / L0 `.optional` 的理由与「取消按 `sourcePostId` 判」；AL-3 `ITEM_LINK_TYPES` 引入而 `botTools` 链接枚举保持 4 项（N8）；AL-4 `records.ts` 拆分与叶子模块的原因；AL-5 `BINDING_DEPTH_MAX=3` 独立于可配置的 `handoffs.depthMax`（上限 64），深度 > 3 的回合无绑定 | 非显然决策留痕 |
| `CLAUDE.md` | 文档约定 3；`docs/arch/001-architecture.md` 附录 F 头注 | 文档约定 3 补一句「节名取下一个未用字母，单字母用尽后按双字母顺序（AA、AB…）」（K 节「待定」到此收口）；附录 F 头注加「新日志事件必须随引入它的 PR 同步登记本表」 | AL 这个节名需要约定背书；017 的 §5.8 事件表才不会再出现「随该片一并加」与「S3 统一再生」两种口径 |
| `docs/arch/001-architecture.md` | 页首现状索引；附录 C；I7 / I15 / I22 行 | 索引补「…011（…）、012–016、017（人交办自动成单）」；附录 C 加一行「017 \| 交办 / 占位 / 绑定 \| 交办帖、占位单（`sourcePostId`, `titleSource`）、绑定（`boundItemOf`，不存）、任务总结（`bot-rooms-task-summary`）」；I7 行注「设计 017：绑定只授予挂载与填 id，不改 I7」；I15 行注「链接种类 `ITEM_LINK_TYPES` 三层镜像」；I22 行注「设计 017：每个被 @ 的 bot 恰一张占位单，与回合同刻建」 | 001 是架构事实源；N 编号不升为 I 编号（002–011 同例） |
| `docs/arch/017-human-task-items.md` | 状态行 | 「S1 已落地 YYYY-MM-DD；S2–S4 待开发；handoff 芯片暂显示 bot id，S4 换名字」 | 跨时间契约 |
| `VERIFICATION.md` | 新小节「设计 017 · S1」 | 四条命令 + 变异清单 + 一次性环境步骤 | 验收记录 |

| 文件 | 用例 | 变异 |
|---|---|---|
| `tests/protocol/enums.test.ts` | link types / title sources 两层 sameSet | protocol 数组删 `'handoff'` → 红 |
| `tests/protocol/item-links.test.ts` | `ItemLinkDtoSchema` 解析 handoff、拒 `automation`；`ItemDtoSchema` 无 `sourcePostId` / `titleSource` 仍解析且键不出现、有则解析为 `'model'`；`titleSource:'llm'` 拒 | 删 handoff 成员 → 红；`.optional()` 改 `.default()` → 「无键仍无键」红 |
| `tests/storage/domain-spec.test.ts` | 「design 016 · placeholder fields」：旧行解析无 `sourcePostId` 键、`titleSource==='first-line'`；handoff 链接 round-trip 且 `toItem` 原样带出；`titleSource:'llm'` 拒 | 去 `.default` → 红；删 handoff 成员 → 红；删 `toItem` 两行 → 红 |
| `tests/domain/item-binding.test.ts`（新） | post → 该帖该 bot 的单（另一 bot 的同帖单不算）；同帖两张匹配 → ambiguous；handoff / handoff_result 经 `srcTurnOpId` 回溯（2 跳、3 跳成功，4 跳 → none{depth}）；链断 → none{no-source}；成环 → none{cycle}；wake → 事件所属单、owner 不符 → none{not-owner}；`distinctBindingOf`：主线 + 分叉同单 → item、两单 → ambiguous{ids}、全 none → none | 删 ownerId 过滤 → 红；`BINDING_DEPTH_MAX` 改 4 → 深度用例红；去重改计数 → 同单用例红 |
| `tests/domain/task-summary.test.ts`（新） | `firstNonEmptyLine` 跳空行截断、全空白 → `''`；`soulFirstParagraph` LF / CRLF；`clipBytes` 不切半个汉字；`parseTaskSummary` 严格数组按受众排序、容忍一层围栏、八种 reason 表驱动、`isTask=false` 忽略 title / description | 删围栏剥离 → 围栏用例红；删 `missingBot` → 红 |
| `tests/domain/contract.test.ts` | 既有纯度测试覆盖两个新文件 | 在 `itemBinding.ts` 顶部 `import fs` → 红 |
| `tests/items/items.test.ts` | 新增「create → made 事件带 `titleSource:'first-line'`、无 `sourcePostId` 键」 | 删 `create` 里那一行 → 红 |
| `tests/client-infra/locale.test.ts` | 既有 zh / en 键集对等自动覆盖 | 只加 zh → typecheck 红 |

**验收命令**：`pnpm typecheck`；`perl -e 'alarm 120; exec @ARGV' -- node --test tests/domain tests/protocol tests/storage tests/items tests/client-infra`；非真实全量（`alarm 300`）；`pnpm build`。一次性环境（`DSH_HOME=/tmp/br-s1`）：`node bin/bot-rooms.mjs item-add …` → `item-show` 往返；`/state` 里该单带 `titleSource:'first-line'`、无 `sourcePostId` 键；杀掉重开后 `/state` 仍列出（证明重启后行可解析）。

**回滚**：纯加法、不写新行，revert 提交即可；旧行不变。

### 11.2 S2 · 占位单与任务总结

**目标**：交办帖落地即为每个被 @ 的成员建占位单（N1–N3），总结异步拆题 / 补描述 / 回收（D3–D5），失败路径 F1 / F2 / F3 / F7 / F9 / F10，回滚开关。前置：S1 已合入；`package.json` 新依赖已获用户批准；写 AL-6 时抄录 dsh `0.4.0-rc.1` checkout 里会话标题任务的 `bindSlot` 声明路径（研究笔记，仅作对照）。

| 文件 | 位置 | 改动 | 为什么 |
|---|---|---|---|
| `shared/protocol/limits.ts` | items 段 | += `summaryTimeoutMs: 8_000`、`summaryMaxTokens: 2048`、`summaryInputMaxBytes: 4096`（不重复 `summarySoulMax`） | D14；只在 LIMITS 定义一次 |
| `package.json` | peerDependencies / peerDependenciesMeta / devDependencies | `@deepseek-ai/dsh-auxiliary-model` optional peer `>=0.2.2-rc.3 <0.5.0` + dev `0.4.0-rc.1` | `bindSlot` 调包内私有方法，鸭子类型会在 dsh 小版本上断 |
| `host/facade.ts` | `ItemsFacade.create` 入参 | += `sourcePostId?: string`、`mail?: boolean` | N3；占位经门面建（CLI `item-add` 同路） |
| `host/items/index.ts` | `create()`；`ItemsModule` 接口 | 读 `input.mail === false` → `made.mail = null`；record 带 `sourcePostId` / `titleSource`（默认 `'first-line'`）；同 `(roomId, sourcePostId, ownerId)` 已存在 → 直接返回它（F6）；接口 += `placeholdersFor`、`summarize`、`reclaim`、`reclaimPlaceholders`（预留失败时按帖逐一回收）、`applySummary`、`recoverPlaceholders`（实现在下两文件；`link` 由 S3 加）；文件保持 < 500 行 | 今天的 `create` 对非 owner actor 一律欠邮标——忘记 `mail:false` 会双重唤醒 |
| `host/items/placeholder.ts`（新） | — | `placeholdersFor(post, botIds, text)`：逐 bot `firstNonEmptyLine` 截 `itemTitleMax` → `create{…, mail:false, actor:{kind:'human'}}`，逐 bot catch → `item.placeholderFailed`；`reclaim(itemId)`（N6：`table.update` 内判定 → 写 `canceled` + system `status` 事件 → `table.delete`；判定失败 `item.reclaimSkipped`）；`applySummary(itemId, split)`（D4 / F7：`table.update` 内看 `edited` 事件有无 → 写 system `edited` 或只补空描述；终态不动）；`recoverPlaceholders(rooms, turnsOf)`（F1：非终态回合按 `trigger.postId` 分组 → 每 `botId` 无单则建 → 该帖仍有 `first-line` 单则 `void summarize`） | `index.ts` 484 行，新逻辑必须出去；判定与写在同一次 `update` 内 |
| `host/items/summary.ts`（新） | — | `TaskSummaryModel` 端口 `{ run({system, text, bots}, signal): Promise<{finish, text}> }`；`createTaskSummary(deps)`：`bindSlot` 适配器在 `host/index.ts` 组装，这里只拿端口；`createItemSummary(deps)`：N7 内存 Set、串行队列（≤ 2 并发）、`AbortSignal.any([signal, AbortSignal.timeout(summaryTimeoutMs)])`、`clipBytes` 正文、`soulFirstParagraph`、`parseTaskSummary` → `applySummary` / `reclaim`；失败 → `item.summaryFailed{reason}`；端口缺失 → `item.summarySkipped{reason:'unavailable'}` | 总结不 await（I18）、有界并发、无背压问题 |
| `host/rooms/index.ts` | `postCommand` 步骤 2（`:443-450`）与步骤 3（`:454`）之间；步骤 3 catch；`:464` 之后 | 插入 `await svc.items.placeholdersFor(post, addressedIds(resolved), cmd.text)`（`addressedIds` = `resolved.addressed ? resolved.botIds : []`）；catch 内 += `await svc.items.reclaimPlaceholders(post.id)`；`log('post.accepted')` 后 `void svc.items.summarize(post.id).catch(…)`；`RoomServices` `Pick` += 两名 | N1 / N2 / F10 / D19；`rooms/index.ts` 已 1034 行，只加调用 |
| `host/index.ts` | `Config`；`startApp()` `createApp` 之前 | `Config` += `items: z.object({autoCreate: z.boolean().default(true)})`；`const auxiliary = ctx.get('auxiliaryModel')`；`auxiliary !== undefined` 才 `AuxiliaryModel.bindSlot(ctx, {id:'bot-rooms-task-summary', defaultModel:'auxiliary', defaultEffort:'lowest', notice:'history', label:{en,zh}}, 'bundle')`，并与 `ctx.get('llm')` 一起包成端口；`createApp` 选项 += `summary?`、`autoCreate`；`routes.registered` 日志 += `effect.summary{available}` | D10 / D20；`bindSlot` 调 `ctx.inject` / `ctx.fiber`，scaffold 假 ctx 没有这两个 |
| `host/app/index.ts` | `AppOptions`；`createItems`；`rooms.bind`；`recover()` | `AppOptions` += `summary?`、`itemsAutoCreate?`；`createItems` deps += `summary?`；`rooms.bind` 传入 `items` 新方法与 `summary`；`recover()` 在 `dispatch.recover()` 之后、`items.recover()` 之前调 `items.recoverPlaceholders()`（不抛出，记日志） | F1 要在 turns.recover 之后读回合状态、在泵启动之前建单 |
| `tests/helpers/app-harness.ts` | `AppHarnessOptions`；`createAppHarness` | += `summary?: FakeTaskSummary`（可脚本：success / split / nonTask / timeout / badJson；可 gate）并透传 | tests/app 的假辅助模型 |
| `tests/items/items.test.ts` | create 用例旁 | 「create 带 `sourcePostId` + `mail:false` → `made.mail === null`、字段落行；同 `(roomId, sourcePostId, owner)` 第二次返回同一张」 | 钉住 N3 / F6 |
| `tests/items/placeholder.test.ts`（新） | — | 见下表 | `reclaim` / `applySummary` 的分支多，独立文件 |
| `tests/app/post-flow.test.ts` | 既有用例旁 | 见下表 | 执行器步骤 2.5 的真实组合根 |
| `tests/app/placeholder-summary.test.ts`（新） | — | 见下表 | 总结全部分支 + F1 |
| `tests/scaffold/host-entry.test.ts` | `:302-308` `routes.registered` | += `effect.summary.available === false`；apply() 不碰 `ctx.inject` / `ctx.fiber` | 守卫 `bindSlot` |
| `DECISIONS.md` | `## AL` | AL-6 辅助模型：包、`bindSlot` 任务声明、`maxTokens 2048` / 无温度 / 8 s / 4096 字节、不可用即 F2、端口缺失的守卫；AL-7 占位建单失败不拦帖（F9 / F10）、F1 只补回合仍在跑的帖、清空不碰工单（D18） | Q3 数值与失败语义留痕 |
| `docs/arch/001-architecture.md`；`docs/arch/004-room-history-clear.md` | §4.1 写路径；§5.3 启动恢复；004 附录 E「存储 × 清扫矩阵」 | §4.1 加步骤「2.5 for bot in 显式 @ 的受众：`items.create{sourcePostId, mail:false}`——失败只记 `item.placeholderFailed`，帖与回合不受影响」；§5.3 加「扫非终态回合 → 缺占位单的补建 + 总结 → `item.recovered{n}`」；004 附录 E 工单行注「设计 017 D18：清空不取消占位单，由人点『取消』收拾」 | 架构事实同步；清空与工单的交叉处只在 004 附录 E 有位置 |
| `README.md`；`VERIFICATION.md`；017 状态行 | 文首变更段；新小节「设计 017 · S2」 | README：「显式 @ 成员的帖子会为每个成员开一张工单，辅助模型异步拆标题；在 设置 → 模型 → 插件 可单独指定模型；未配置时保留首行标题」；VERIFICATION：命令、变异、一次性环境、⌘Q 真机项 | 每片可验收 |

| 文件 | 用例 | 变异 |
|---|---|---|
| `tests/items/items.test.ts` | `mail:false` → `made.mail === null`、无 wake 回合入队；幂等返回同一张 | 去掉 `mail === false` 分支 → 红 |
| `tests/items/placeholder.test.ts` | `reclaim`：只有 `made` → 行删除且日志 `item.reclaimed`；已有 `item_set` 的 `edited` / 链接 / `titleSource:'model'` / 已 canceled → 不删 + `reclaimSkipped`；`reclaim` 在 `update` 内写终态后、`delete` 前的迟到 `item_set`（system 直写模拟）被 I7 拒 | 把判定移到 `update` 外（先读后删）→ 迟到写入用例红 |
| 同上 | `applySummary`：无 `edited` → 写 system `edited`、`titleSource='model'`、`made.data.title` 同步、`version` +1；已有 `edited` → 只补空描述、`partial:true`；终态 → 不动、`terminal:true` | 删 `edited` 判定 → partial 用例红；删终态判定 → F7 用例红 |
| `tests/app/post-flow.test.ts` | 显式 @ 两 bot → 预留前两张单（在 backend.script 的 openHook 里断言 `items.list`）、`made.mail === null`、pendingCount 不变、回合正文不含 `item_`；`'all'` 房无人被 @ → 0 张；@ 已暂停 bot → 0 张；`itemsMax` 满时 `items.create` 抛 → 帖落地、回合照常、`item.placeholderFailed`；`turns.reserve` 抛 → 占位单被回收、无总结；总结未返回前 post 命令已返回；`autoCreate:false` → 0 张且不调模型 | 删逐 bot catch → 帖失败用例红；删步骤 3 catch 的回收 → F10 用例红；把 `void summarize` 改成 await → 「总结未返回前已返回」用例红 |
| `tests/app/placeholder-summary.test.ts` | 假模型 success → 两单 `titleSource:'model'`、描述到位、各有 system `edited`；nonTask → 该单回收、另一单保留；timeout（gate 不开）→ `summaryFailed{reason:'timeout'}`、首行保留；badJson → `notJson`；botId ∉ 受众 → `unknownBot`；端口缺失 → `summarySkipped{unavailable}`；人先取消再让总结落地 → `summaryApplied{terminal:true}`；同帖第二次 `summarize` → `summarySkipped{alreadyRun}`；F1：两 bot 回合 delivered 时删掉两张单 → `restart()` → `item.recovered{n:2}`；回合 done 的帖不补 | 删 N7 Set → alreadyRun 用例红；补扫改为「所有人帖」→ done 帖用例红 |
| `tests/scaffold/host-entry.test.ts` | `effect.summary.available === false`；Config 默认 `autoCreate === true` | 去掉 `auxiliary !== undefined` 守卫 → apply() 在假 ctx 上抛 → 红 |
| `tests/app/clear-history.test.ts` | 既有「items 不变」断言保持 | 补扫误入清空路径 → deepEqual 红 |

**验收命令**：`pnpm typecheck`；`perl -e 'alarm 180; exec @ARGV' -- node --test tests/items tests/app tests/scaffold tests/storage`；非真实全量（`alarm 300`）；`pnpm build`。一次性环境（`DSH_HOME=/tmp/br-s2`）：发「@bot-a @bot-b 各写一句」→ `/resource?kind=item` 两张同首行标题的单；未配辅助模型 → 标题保留 + `item.summarySkipped`；取消一张再让总结落地 → `item.summaryApplied{terminal:true}`；删两张 item 行后重启 → `item.recovered{n:2}`。真机（⌘Q）：设置 → 模型 → 插件 可见 `bot-rooms-task-summary` 行；发一条 @ 两 bot 的帖子，1–3 s 后两单标题各异。

**回滚**：`Config.items.autoCreate=false`（不建单、不总结、不补扫，已有单可读、可取消）或 revert 提交；已写的行只多 `sourcePostId` / `titleSource`，旧插件读时剥掉。

### 11.3 S3 · 自动挂载与省略规则

**目标**：派工省略 `item_id` 自动填绑定单（§5.3），交接写 `linked{handoff}`（§5.4），工具 / CLI / bin 的省略规则（D6），`HandoffFacade.factsOf`，剥除脚本。前置：S2 已合入。

| 文件 | 位置 | 改动 | 为什么 |
|---|---|---|---|
| `shared/protocol/cli.ts` | `'item-update'` `:50`、`'item-ask'` `:76` | `itemId: id.optional()`（先例：`dispatch.itemId`） | 冻结契约 → CCR 行；codex 的 `required` 由此自动去掉 |
| `bin/bot-rooms.mjs` | 用法 `:13-14` / `:41-42`；`bodyFor` `:109-114` / `:119-128` | `required(options, ['botId'])` / `['botId','questions']`；用法改 `[--item-id <id>]（人 @ 交办的那一轮可省）` | 否则 bin 先退出 2，宿主收不到请求 |
| `host/facade.ts` `HandoffFacade` | `:290-303` | += `factsOf(mailId): MailFacts \| undefined` | 工具 / CLI 只拿得到门面；冻结契约 → CCR 行 |
| `host/app/index.ts` | 门面组装处 | `HandoffFacade.factsOf: handoff.infoOf` | 模块内 `infoOf` 已有，只是接到门面 |
| `host/items/binding.ts`（新） | — | `bindingReadsOf(facade): BindingReads`（`itemsOfRoom` ← `facade.items.list`，`turnOf` ← `facade.turns.get`，`mailOf` ← `facade.handoff.factsOf`，`itemIdOfEvent` ← 模块 `wakeInfo` 经 `facade.items` 新只读 `itemIdOfEvent?`——若门面不暴露则由 `host/app` 注入）；`bindingOf(facade, botId, roomId?): ItemBinding` = 该 bot 在该房间 delivered 的回合 → `distinctBindingOf` | 一份推导、四个调用方（tools / cli / dispatch / rooms） |
| `host/tools/botTools.ts` | `itemId` 参数 `:92`；item_set / item_link / item_done / item_ask；`dispatch` `:411-428` | `item_id` → `str(…optional…)`，描述加「Omit it when exactly one work item follows your turn」；新 helper `resolveItemId(ctx, requested?)`：显式 → 用；否则 `bindingOf` → item → 用；none → `ToolFailure('ItemRequired', 'No work item follows this turn; pass item_id.')`；ambiguous → `ToolFailure('ItemRequired', 'Several work items follow your turns; pass item_id: a, b')`；`dispatch` 工具省略 `item_id` 时同样先填（避免歧义时静默不挂） | 与 `pendingHandoffId` 的「恰一时省略」同形；不新增身份参数（`:418` 扫描） |
| `host/tools/errors.ts` | `MESSAGES` | 不加（`ItemRequired` 由工具直接抛，文案在 throw 里） | 不新增 BotRoomsError 码，`routes-errors` 表不动 |
| `host/cli/index.ts` | `case 'item-update'` `:190-204`、`case 'item-ask'` `:210-213` | `const itemId = request.itemId ?? requireBoundItem(identity)`：`identity.turnOpId` 有值 → `facade.turns.get` → `boundItemOf`；否则 `bindingOf(facade, botId, identity.roomId)`；none / ambiguous → `BotRoomsError('invalidRequest', 'no single work item follows this turn; pass --item-id' + 候选)`；6 处 `request.itemId` 改用 `itemId` | 主线 CLI 身份没有 turnOpId（设计 011 N6 只给分叉），同样走扫描 |
| `host/dispatch/index.ts` | `start()` `:554-559` 之前 | deps += 晚绑定的 `bindingOf?(botId, roomId)`（`host/app` 注入，同 `dispatchRef` 模式）；`input.itemId === undefined` → binding item → 填入，none / ambiguous → `dispatch.linkSkipped{reason}` 不填 | §5.3；不写 `linked{dispatch}`（D7） |
| `host/items/placeholder.ts` | 新增 `link(itemId, link, actor)` | `table.update` 内：已有同 `(type, ref)` 链接 → 跳过；status 非开放 → 不写；否则 `links` push + `linked` 事件（mail null），`version` +1；不过 `assertOpenFor` | N8；`edit({addLink})` 对重放的 handoff-eval 会重复写链接 |
| `host/rooms/index.ts` | `handoffEval` `:667` `handoff.commit` 之后 | `const bound = boundItemOf(turn, reads)`；item → 对每封 mail `items.link(bound.itemId, {type:'handoff', ref: mail.mailId, toBotId: mail.toBotId}, {kind:'bot', botId: turn.botId})`，try/catch → `item.linkFailed`；放在 F31 try 之外；`RoomServices` `Pick` += `link` | F5：链接是留痕，写失败不能让交接「未完成」 |
| `scripts/strip-design-016.mjs`（新） | — | 读 `DSH_HOME` 下 items 表（经构建后的存储 face 打开，同一 dsh 运行时），dry-run 默认打印「待删链接数 / 涉及行数」，`--apply` 删 `links[].type='handoff'`；幂等；不碰其它字段 | F8：旧插件读 handoff 链接会让整域 open 失败 |
| `host/backends/codex/tools.ts` | `botTools` 描述 | `'item-update'` / `'item-ask'` 描述 += 'Omit itemId inside a turn the human @-ed you about: the system tracks that item.' | codex 无提示面，schema `required` 已自动变化，模型需被告知 |
| `CONTRACT-CHANGE-REQUESTS.md` | 「Applied by design 016」节 | 登记 §4 标 (S3) 的行：`shared/protocol/cli.ts` + `bin`、`host/facade.ts` `HandoffFacade.factsOf`（及 `items.itemIdOfEvent` 若加） | 冻结契约 |
| `DECISIONS.md` | `## AL` | AL-8：派工只填 id 不写 `linked{dispatch}`（a 案）、`HandoffFacade.factsOf`、工具 / CLI 省略规则的识别方式与不对称（工具无 turnOpId，§7）、`ItemRequired` 文案、`items.link` 为什么不复用 `edit`、剥除脚本 | 非显然决策 |
| `docs/arch/001-architecture.md` | 附录 F | 重新生成（含 S2 / S3 全部新事件） | 日志事件唯一登记处 |
| `VERIFICATION.md`；017 状态行 | 新小节「设计 017 · S3」 | 命令、变异、一次性环境、⌘Q 真机项；注明 `tests/real` 不新增 | 验收记录 |

| 文件 | 用例 | 变异 |
|---|---|---|
| `tests/protocol/cli-verbs.test.ts` | `item-update` / `item-ask` 无 `itemId` 解析通过；带 `itemId` 不变 | 改回 `id` → 红 |
| `tests/cli-acp/cli-routes.test.ts` | 「item-update without --item-id reaches the dispatcher」：bin 端到端，恰一张绑定 → 成功；无绑定 → `invalidRequest` 文案含 `--item-id`；分叉身份带 `turnOpId` → 精确；`--help` 文案含 `[--item-id` | bin `required` 加回 `itemId` → 退出 2 → 红 |
| `tests/tools/bot-tools.test.ts` | item_set / item_ask / item_done / item_link 省略 `item_id`：恰一张 → 门面调用带该 id；none → `ItemRequired`；两张 → `ItemRequired` 列出 id；item_show / item_comment 省略 → `InvalidArguments`；`:418` 参数扫描保持绿 | 解析器改「取该 bot 的任一张单」→ none 用例红 |
| `tests/dispatch/dispatch.test.ts`（或 `tests/tools/integration.test.ts`） | 工具 `dispatch` 无 `item_id` → 记录带绑定 `itemId`、无 `linked{dispatch}`；ambiguous → `dispatch.linkSkipped{ambiguous}` 且 `itemId` 空 | 在 start 里写 `linked{dispatch}` → 「无链接事件」用例红 |
| `tests/handoff/handoff.test.ts` | 交接预留成功 → 源回合绑定单追加 `linked{type:'handoff'}` 一条、mail null；重放 handoff-eval（F31 / F34）不重复；源回合无绑定 → 不写；单已 canceled → `item.linkSkipped{closed}`、交接照常；`link` 抛 → `item.linkFailed`、交接已 commit | 把 `link` 挪进 F31 try → 链接失败用例红；删幂等判定 → 重放用例红 |
| `tests/items/placeholder.test.ts` | `link`：对已关闭的单写 → 不写；同 `(type, ref)` 两次 → 一条；不过 I7（非 owner 的 actor 也可写）；无邮标 | 加 `assertOpenFor` → 红 |
| `tests/backends/codex.test.ts` | `item-update` / `item-ask` 的 `inputSchema.required` 不含 `itemId`；描述含 'Omit itemId' | 删描述句 → 红 |
| `tests/protocol/routes-errors.test.ts`；`tests/scaffold/host-entry.test.ts` | `CLI_VERBS` 与路由数不变 | — |
| `tests/storage/strip-script.test.ts`（新） | 在临时 `DSH_HOME` 写两条含 handoff 链接的行：dry-run 不改且计数正确；`--apply` 后链接删、其它字段不变；再跑一次计数 0 | 脚本删整行 → 红 |

**验收命令**：`pnpm typecheck`；`perl -e 'alarm 240; exec @ARGV' -- node --test tests/protocol tests/cli-acp tests/tools tests/dispatch tests/handoff tests/items tests/scaffold tests/storage`；非真实全量（`alarm 300`）；`pnpm build`。一次性环境（`DSH_HOME=/tmp/br-s3`）：工具 `dispatch` 不带 `item_id` → 记录带绑定单；让 bot-a @ bot-b 交接 → bot-a 的单多一条 `linked{handoff}`；CLI `item-update --bot-id … --to working` 不带 `--item-id` 成功；在 `DSH_HOME` 副本上跑剥除脚本 dry-run → `--apply` → 用上一版构建能启动且 `/state` 列出工单。真机（⌘Q）：同上三项。

**回滚**：`autoCreate=false` 停自动挂载；二进制回退**先**跑 `scripts/strip-design-016.mjs --apply`，否则旧插件整域 open 失败。

### 11.4 S4 · 提示行为段 + 客户端

**目标**：四个提示面落一条规则（§5.6），右栏按来源帖分组 / handoff 芯片 / 跳转 / 自动建单的「取消」（D12）、消息流「工单 ×N」。前置：S3 已合入（提示承诺可省 `item_id`）。

| 文件 | 位置 | 改动 | 为什么 |
|---|---|---|---|
| `host/backends/itemRule.ts`（新） | — | `TASK_ITEMS_RULE`（§5.6 原文）与 `TASK_ITEMS_RULE_CLI`（动词写成 `item-update` / `item-ask` / `item-update --to done`，注明可省 `--item-id`） | 一份文本四处引用，测试逐字钉死 |
| `host/backends/dsh-agent/index.ts` | `scopeOf` 人设 section `:192-196` 之后 | 第二个 `` systemPrompt.section({name: `bot-rooms:task-items:${botId}`, order: 同人设, text: TASK_ITEMS_RULE}) `` | dsh 按 `order` 再按名字排序，`persona` < `task-items`；scopeOf 主线与分叉共用 |
| `host/backends/cli-prompt.ts` | `cliSection` `:12-14` | `item-update` / `item-ask` 行 `--item-id <itemId>` → `[--item-id <itemId>]`；item-ask 行后、handoff-reply 行前加 `- ${TASK_ITEMS_RULE_CLI}`；`workerCliSection` 不动 | ADR-13 一份文本供 cli-acp 与 stream-json；worker 不是 bot |
| `host/backends/claude-stream-json/index.ts` | `personaPrompt` `:513-518` | join 块在交接行后追加 `TASK_ITEMS_RULE_CLI` | 无 section 机制，人设块是唯一落点；文件已超限，只加一行 |
| `client/store/state.ts` | `NO_POSTS` 旁 | `export const NO_ITEMS: readonly ItemDto[] = Object.freeze([])` | 选择器返回新 `[]` 触发 React #185 |
| `client/tabs/itemGroups.ts`（新，纯模块） | — | `ItemGroup`；`groupItemsBySource(roomItems, posts)`（有 `sourcePostId` 的按它聚合、组按来源帖 seq 降序、seq 未知排最后；其余各自成单元素组保持 `updatedAt` 序）；`itemCountIndexByPost(items): ReadonlyMap<string, number>`；`cancelActionOf(item)`：`item.sourcePostId !== undefined && ITEM_OPEN_STATUSES.includes(item.status)` → `{type:'item.transition', itemId: item.id, to:'canceled'}`，否则 `undefined` | 分组 / 计数 / 门控是纯函数，无 DOM 测试；**不能**按 `titleSource` 门控（人手建的单也带它） |
| `client/tabs/ItemsTab.tsx` | `linkLabel`；`ItemsTab`；`ItemRow`；头注释 | ① `case 'handoff'`，返回 `` `${t('items.link.handoff')} → ${nameOf(link.toBotId)}` ``；② 增读 `posts` / `bots`，`nameOf` 在 ItemsTab 一次算好下传，`groups = useMemo(() => groupItemsBySource(roomItems, posts), [items, roomId, posts])`；③ 组 `<li class="br-item-group" data-bot-rooms-item-source={sourcePostId}>`，组头按钮文案 `items.fromPostGroup{n, count}`（seq 未知用 `items.fromPostUnloaded`），点击 = 现有 `answerInStream(sourcePostId)`（`expandClearPost` + `scrollToPost` + `items.postNotLoaded`），折叠用组件内 `useState`；④ ItemRow：meta 行加 `<button className="br-link" data-bot-rooms-item-source={item.sourcePostId}>`「来自 #N」跳转（不复用 AskLine 的 `data-bot-rooms-item-goto`）；AskLine 后加「取消」按钮 `data-bot-rooms-item-cancel={item.id}`，`disabled={sent}`，`runCommand(store, notify, cancelActionOf(item), t, t('toast.itemCanceled'))` 成功后 `setSent(true)`；⑤ 头注释改为「本视图只发一种命令：自动建单（`sourcePostId` 存在）的『取消』（设计 017 D12），其余仍只读（C-2）」 | TS 穷举让 handoff case 成为编译必需；一个 hook 一个目标；取消走既有命令路径，不加新命令 |
| `client/stream/Stream.tsx` | `Stream` hooks `:41`；`Message` body `:208-213` | `items = useClientState(s => s.items.get(roomId) ?? NO_ITEMS)`；`itemCountByPost = useMemo(() => itemCountIndexByPost(items), [items])`；Message 加 `readonly itemCount: number`，`.br-msg__meta` 后、`UserTextRun` 前渲染 `<span className="br-badge br-badge--items" data-bot-rooms-post-items={post.id} title={t('stream.workItemsNote')}>{t('stream.workItems', {count})}</span>`（仅 `bot === undefined && itemCount > 0`） | 传数字按值稳定，`memo(Message)` 对其余行成立 |
| `client/locale.ts` | 键联合；zh / en | += `items.fromPost`（来自 #{n}）、`items.fromPostUnloaded`（来自更早的帖子）、`items.fromPostGroup`（来自 #{n} · {count} 个 bot）、`items.cancel`（取消）、`items.cancelNote`（取消这张自动建的单；有 worker 在跑时宿主会拒绝）、`toast.itemCanceled`（已取消工单）、`stream.workItems`（工单 ×{count}）、`stream.workItemsNote`（这条 @ 交办的任务，系统为每个成员开了一张工单） | `as const satisfies` |
| `client/styles.css` | `.br-link` 后；`.br-turnchips` 旁 | `.br-item-group`、`.br-item-group__head`、`.br-item-group__count`、`.br-lk--handoff`（沿用 dispatch 配色）、`.br-badge--items`、`.br-item__actions`；`.br-item-group [data-bot-rooms-item-status="canceled"]` 降透明度 | 组头 / 芯片 / 取消是新视觉元素；canceled 变暗不隐藏 |
| `DECISIONS.md` | `## AL` | AL-9 右栏仅对 `sourcePostId` 存在的开放单显示「取消」，发 `item.transition{to:'canceled'}` 不带 force，其余仍只读（C-2 维持）；AL-10 宿主对有 worker 的单拒绝取消，客户端只显示拒绝文案；AL-11 流内「工单 ×N」仅提示不跨栏滚动；AL-12 `sourcePostId === undefined` 一律视为非自动建单（旧宿主兼容）；AL-13 行为段定稿与四个落点、dsh-agent 段靠名字序排于人设之后 | Q1 是对 C-2 的明文例外，必须记下 |
| `docs/arch/017-human-task-items.md` | 状态行 | 「S1–S4 已落地」；handoff 芯片已显示 bot 名 | — |
| `VERIFICATION.md`；`README.md` | 新小节「设计 017 · S4」；文首变更段扩写（右栏分组、取消、标记） | 命令、变异、浏览器实点、⌘R / ⌘Q 真机项；注明 `styles.css` 无单测，仅由浏览器实点 ①–⑤ 覆盖 | — |

| 文件 | 用例 | 变异 |
|---|---|---|
| `tests/backends/cli-prompt.test.ts` | `section.includes('item-update --bot-id bot-1 [--item-id <itemId>]')`、同 item-ask；`includes(TASK_ITEMS_RULE_CLI)` 且位于 item-ask 行后、handoff-reply 前；worker 段不含 | `[--item-id` 改回 → 红；删规则行 → 红 |
| `tests/backends/claude-stream-json.test.ts` | `:122-140` 内加 `assert.match(persona, /system has already opened a work item/u)`；`:603` worker 提示 `doesNotMatch` | 删第四行 → 红 |
| `tests/dispatch/worker-backend.test.ts` | `:369` 后 `` sections[1].name === `bot-rooms:task-items:${bot.id}` ``、`text === TASK_ITEMS_RULE` | 去掉第二个 `section()` → 红 |
| `tests/backends/dsh-agent-fork.test.ts` | 「分叉也拿到行为段」——**该文件的假 `systemPrompt.section` 是空实现（`:68`），需换成记录型假件（`tests/dispatch/worker-backend.test.ts:89-94` 同形）**后断言 fork 的 ctx 收到该段 | 把 `section` 挪到 `scopeOf` 外 → 红 |
| `tests/backends/codex.test.ts` | 描述含 'Omit itemId'；`required` 不含 `itemId` | 删描述句 → 红 |
| `tests/client-infra/item-groups.test.ts`（新） | 分组排序、未加载来源帖排最后、`itemCountIndexByPost` 同引用同 Map；`cancelActionOf`：`sourcePostId` 存在 + 开放 → 命令；`sourcePostId` undefined → undefined；**`titleSource` 存在但无 `sourcePostId` → undefined**；canceled / done → undefined | 门控换成 `titleSource` → 手建单用例红；排序改升序 → 红 |
| `tests/client-infra/items-tab-source.test.ts`（新，源码钉死） | ItemsTab.tsx 含 `{ type: 'item.transition', itemId: item.id, to: 'canceled' }` 恰一次、不含 `item.create`、含 `case 'handoff'`、`data-bot-rooms-item-source`、`expandClearPost` + `scrollToPost` + `items.postNotLoaded`、`useMemo(() => groupItemsBySource(` 紧跟 `, [items, roomId, posts])`；Stream.tsx 含 `?? NO_ITEMS`、`useMemo(() => itemCountIndexByPost(items), [items])`、`data-bot-rooms-post-items` | 取消命令加 `force` → 红；Stream 选择器写 `?? []` → 红；依赖数组改错 → 红 |
| `tests/client-infra/store-reducer.test.ts` | `applyResource` 带 `sourcePostId` / `titleSource` / handoff 链接的 item 正常 upsert；`dropItem` 删掉占位单 | reducer upsert 忽略 `sourcePostId` → 红 |
| `tests/client-infra/locale.test.ts` | 新键 zh / en 对等、`{n}` / `{count}` 占位符一致 | 删任一语言的 `items.fromPostGroup` → 红 |

**验收命令**：`pnpm typecheck`；`perl -e 'alarm 180; exec @ARGV' -- node --test tests/client-infra tests/backends tests/dispatch tests/protocol`；非真实全量（`alarm 300`）；`pnpm build`。一次性环境（`DSH_HOME=/tmp/br-s4`，浏览器）：① 发一条 @ 两个 bot 的帖子 → 消息流自己那行出现「工单 ×2」，右栏出现组头「来自 #N · 2 个 bot」展开两行；② 点「来自 #N」→ 消息流滚到该帖并高亮；③ 让 bot-a @ bot-b 交接 → bot-a 那张单出现「交接 → bot-b」（bot 名）；④ 点其中一张的「取消」→ 徽标变已取消、toast「已取消工单」、行变暗、按钮消失；⑤ 用 CLI `item-add` 手建一张单 → 无取消按钮、不成组。真机：⌘Q 后看提示段（dsh-agent 行为段、CLI 提示 `[--item-id <itemId>]`）；⌘R 后重复 ①–⑤。`tests/real` 不新增：辅助模型调用由 tests/app 假件覆盖，真调用只做一次人工核验（用户同意后，固定一条 @ 两 bot 的帖子）。

**回滚**：客户端改动 ⌘R 后 revert 即可；提示段随 host revert（⌘Q）。
