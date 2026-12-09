# 实现约束清单（闸门审查 minor 项，开发时必须遵守）

> 来源：架构闸门第二轮复审的 minor 意见。设计文档正文可能未逐条写入，实现时按本清单执行；与设计正文冲突处以设计正文为准并在 DECISIONS.md 记录。

## C1 I16（L268）+ 2.2 host/turns 权威数据（L181）+ Facade.handoff.commit（L401）
- 问题：新：handoff.commit(turnOpId, handedTo[]) 直接改写 Turn.handedTo / handoffEvaluated，这两项存在 turns 表（TurnRecord，L211），而 turns 表的唯一写模块是 host/turns。I16「每个 (table,key) 只有一个写模块」被自己的契约表违反。
- 做法：commit 内部改为调 Facade.turns.markHanded(opId, handedTo)（turns 写自己表，单记录原子），handoff.commit 只负责编排 + 写 mails；3.4 两行注明调用方向。

## C2 R4（L297）+ 2.2 host/tools（L192）与 backends/dsh-agent（L187）+ 3.5 工具触达（L428）
- 问题：新：host/tools 要「于该 bot 的 agent scope 注册」，而该 scope 由 backends/dsh-agent 创建；两个 L4 模块互不 import（R4），工具注册的时机与载体（谁把 scope 交给 tools，或 dsh-agent 调 tools 的注册函数）没有定义。按现文只能在两个模块间加一条 L4→L4 边或让 tools 调 ctx.agents（违反 R2 精神）。
- 做法：在 host/ports 增加窄回调端口 ToolRegistrar { register(scope, botId): void }，由 host/tools 实现、backends/dsh-agent 在 create/resume 后调用；3.2 边表与 3.4 各加一行。或明确 R4 豁免「backends/dsh-agent → host/tools」并写移除条件。

## C3 4.1 工单唤醒链（L492）+ 续链步 3（L481-483）+ Facade.turns.reserve（L391）+ 4.4 每 bot FIFO 行（L541）
- 问题：新：FIFO 全局 ≤100 的「满则拒收」只在发帖路径的 1.5 步检查。wake 与 handoff 路径是「turns.reserve 先写盘 → 再推 FIFO」：若推入时 FIFO 已满，回合已落为 reserved 但不在任何队列，直到下次重启才被 F17 重放，期间无检测信号、无用户可见结果。另 reserve 签名要求 snapshots: Map<botId, CatchUp>，wake/handoff 回合没有快照，契约与流程不符。
- 做法：turns.reserve 内「先查全局 FIFO 计数，满则抛 GlobalTurnQueueFull，不写盘」，wake 路径按 F26 退避、handoff 路径按 F31 处理；snapshots 改为可选并注明非 post 触发为空。4.4 FIFO 行「满时行为」补「wake/handoff 同样拒收」。

## C4 F18（L593）+ BotBackend.probeReply（L394）+ 5.3（L633）
- 问题：新：probeReply「读失败返回 null 并记 warn（按无回复结算）」把读错误转成默认值，后果是该回合被标 failed + 系统帖，人点重试即重复回答——正是第一轮要避免的双答。单记录读失败（文件锁、半写）并非等价于「没有回复」。
- 做法：probeReply 返回 {text} | {none} | {unreadable}；unreadable → 回合标 unknown、槽位释放、系统帖「无法确认 X 是否已回复，请选择 采用/重跑」，由人决定，不自动 failed。

## C5 4.4 每连接 SSE 行（L547）+ F20（L595）+ 5.2（L618）
- 问题：新：R1 要求删掉的「每连接缓冲 256」被保留为 socket 写缓冲，但又写「暂停期间 > 256 → resync」：既然 res.write 返回 false 即暂停取事件，缓冲不会再增长，该条件不可达；F20「缓冲 > 256 → 发 resync 并断开」因此永远不会触发，真正的慢消费者判定只剩「游标落后环形最旧」。两套机制并存且一套是死规则，实现者会疑惑以哪个为准。
- 做法：F20 改为「游标 < 环形最旧 → 发 resync（不断开）」；4.4/5.2 该行改为「256 仅为写出缓冲上限，达上限即暂停取事件（背压），不作为 resync 条件」。

## C6 4.2 /state 行（L501）与 resync 行（L508）
- 问题：新：快照携带 atSeq 解决了「旧快照覆盖新事件」，但未规定 atSeq 的采样时刻：必须先取当前 seq 再读存储；若实现为先组装快照再取 seq，组装期间到达的事件会被「丢弃 ≤ atSeq」规则吃掉而快照里又没有，状态回退。
- 做法：4.2 该行加「atSeq 在读取任何表之前采样；组装期间到达的事件 seq > atSeq，应用快照后照常应用」。

## C7 3.4 Facade.handoff.reply（L402）+ 4.1（无对应流程）+ 4.4（无 handoff 泵行）+ 2.3 MailRecord（L211）
- 问题：新：handoff.reply 由 host/tools（L4）直接调用，「拒绝 → 发 handoff_result mail 唤醒源 bot」需要向源 bot 所在房间的执行器 enqueue(wake)，再 reserve(turn:mail:<mailId>) 并推源 bot FIFO。这条链在 4.1 没有画出，MailRecord 未定义 roomId / 源回合引用（执行器无法定位房间），4.4 只有「items mail 泵」行，5.3 却提到「handoff 泵（同 items 泵结构）」。
- 做法：4.1 增加「交接回流链」：tools → handoff.reply → mails(owed, roomId, srcBotId) → rooms.enqueue(user: wake) → 执行器 turns.reserve + 推 FIFO → mails 标 sent。2.3 MailRecord 补 roomId、fromBotId、toBotId、srcTurnOpId。4.4 增加「handoff 泵 | 单消费者 | handoff.reply / 定时器 | 泵 | 同 items 泵 | 留 owed」行，F26 同样适用。

## C8 F23（L598）、已知限制（L791）
- 问题：R1 未解：F23 用户可见写「控制台一条 error」。取证：cordis 对 inject 未满足的 fiber 只在 `_refresh` 把 epoch 置 INACTIVE 并 `_unload`（`dsh/vendor/cordis/src/fiber.ts:639-668`），不调用 logger.error，插件的 apply 永不执行——我们没有任何代码能打印这条 error。实际表现是主面板与右栏静默消失。
- 做法：F23 用户可见改为「静默：主面板与右栏均不出现，本插件无法提示」；把提示责任移到可执行处：package.json `peerDependencies` + 安装文档，或在 host 半区（不 inject betterSidebar）启动时 `ctx.get('betterSidebar')` 为空则 `console.error` 一次。已知限制同步改写。

## C9 1.3「单命令驻留 < 50 ms」（L83）、4.1 步骤 2–3（L456-457）
- 问题：新：该约束无手算。步骤 2 是一次整块 writeAtomic（≈100 KB JSON 重写），步骤 3 对 N 个受众各写一条含 24k 码元快照的 turn 记录——N 次 writeAtomic。N=10 时 11 次原子文件写在机械盘 / 开启 fsync 时可能超 50 ms，「执行器内不做 IO 等待 agent」不能推出 <50 ms。G1 要求涉及 IO 的数字有依据。
- 做法：1.4 加一行手算：「单命令 = 1 + N 次 writeAtomic，N ≤ 10，每次 ≈ 100 KB / 30 KB；SSD 估算 ≈ 1–3 ms/次 → p50 ≈ 10 ms、p99 ≈ 40 ms；S1 实测校正」；或把约束改为「< 50 ms @ N ≤ 3，< 200 ms @ N = 10」并把 turn 记录改为单记录批量写。

## C10 1.5 提问 ask 行（L131）、3.4 items.ask（L404）、5.3（L634）
- 问题：新：「`opening` 超时 → 重写卡」的超时值无数字；「写卡失败 → ask.state='failed'，重试 ≤ 3」的重试由谁驱动、间隔多少未写（items 没有声明 ask 重试泵）。G1 自查「每条约束有数字」在此不成立。
- 做法：1.3 加「ask 开卡超时 30 s；ask 写卡重试 3 次，5 s / 15 s / 45 s，由 items 泵同一实例驱动，耗尽 → 系统帖」；1.5 / 3.4 / 5.3 引用该行。

## C11 1.3 回合上限（L88）、F2（L576）
- 问题：新：回合上限写「30 分钟（不含等人）」，F2 却是「从 delivered 起计时」。审批 / 提问等待期间如何暂停计时（TurnBoard 是否记录 waitingSince、恢复时如何补偿）未定义，两处口径不一致，实现者只能二选一。
- 做法：F2 改为「计时 = 累计运行时长；sink 收到 onApproval / 提问卡 open 时暂停，卡终态时恢复；累计 ≥ 30 min 超时」，TurnRecord 增 `runningMs` 持久化（崩溃后 F18 结算用）。

## C12 4.4「审批等待表」行（L551）、2.2 模块表（L173-201）
- 问题：新：审批等待表是一个有状态共享结构（callId → 回合 / 卡），但 2.2 没有任何模块以它为权威数据；F8/F9 都依赖它。「每模块单一权威数据」在此缺失。
- 做法：2.2 `host/approval` 权威数据改为「表 allowlist + 内存审批等待表（callId → {turnOpId, postId, botId}）」，并在 4.4 该行生产者改为「approval.record（由 turns sink 调用）」。

## C13 2.1 PeerMail（L163）、2.4（L242）、3.4 handoff.reply（L402）
- 问题：新：PeerMail 的 `question` 类型在 4.1 / 5.3 没有任何发送与投递路径（bot 间提问只建模了 bot→人的 items.ask），是推测性抽象。另 `handoff.reply(accept=true)` 的语义未定义：目标回合在 reply 之前已经 reserve 并投递，accept 除标记外做什么、目标何时被要求调用该工具都没写。
- 做法：v1 删除 PeerMail.question（术语表、2.4、ADR-8 同步），留待第二个真实用例；3.4 handoff.reply 加「accept = 仅标记 mail 已答，无副作用；目标回合消息体末尾附『接受请调 handoff_reply(accept=true)，拒绝调 accept=false』」。

## C14 ADR-5 代价栏 L718 vs 4.3「worker 进度」行 L526 vs 4.4 L540/L543 vs 3.4 posts.append 前置 L389
- 问题：新：进度卡写路径三处说法互斥。ADR-5 说「进度事件经合并后可直接 update，不经队列」；4.3 说「合并写遇 RoomQueueFull 直接丢本次」；4.4 又把 backend sink 列为系统命令队列（16）的生产者，同时把「sink 改卡命令、工具改卡命令」列为 posts 块记录的直接生产者。若走直 update，RoomQueueFull 无从发生，且 sink（L4）绕过 rooms 执行器直接调 posts.mutateCard，与 3.2「叶子不直接写帖、回调经 rooms.enqueue」及 3.4「调用者是 rooms 执行器」相悖。实现者无法判断该走哪条路。
- 做法：统一为一种并删掉另两种措辞。建议：sink onProgress → rooms.enqueue(system: card-patch) → 执行器 posts.mutateCard → KvTable.update；4.3 的「丢本次」改为「system 队列满 → 阻塞 sink（与 4.4 一致），合并保证 ≤1/s」；ADR-5 代价栏删「不经队列」。若坚持直 update，则 3.2 边表加「backends sink → posts.mutateCard」一条并说明为何不经执行器，4.4 系统队列生产者删 sink。

## C15 I16 L268 + 4.1 步骤 2 L456 + 3.4 posts.append L389
- 问题：新：`KvTable.update` 对不存在的 key 抛 `DomainError('missing-key')`（证实：dsh/packages/storage/storage-domain/src/domain.ts:379-386）。帖子按 200 帖分块，新块首次写入时记录不存在，不能用 update；I16「块记录变更只经 update，禁止 get+put」与 4.1 步骤 2「posts.append ← KvTable.update」会把实现者引向对第 201 帖直接报错。
- 做法：I16 改为「已存在块的变更只经 KvTable.update；新块创建经 put，且只在执行器内按 seq 判定开新块」；4.1 步骤 2 与 3.4 posts.append 失败语义补「新块 put / 已有块 update；块满则开新块」。

## C16 3.3 registerTab 行 L378 + 4.3「工单徽标」行 L527 + S0 L655
- 问题：新：`badge` 只在 better-sidebar 自己的底部工作台 tab 条里求值（证实：bsb/src/client/Sidebar.tsx:619-632），而原生右栏 chip 由 NativeTabTitle 渲染，只画 title + unread dot，不读 badge（证实：bsb/src/client/native/tab-adapter.tsx:664-721）。且 badge 只随 better-sidebar store 变化重渲染，我方 client store 更新不会触发。因此设计里「会话页右栏 tab 显示工单徽标」在原生右栏不会出现，在底部工作台也不会实时刷新。外部也没有 markUnread 接口（service.ts 只有 clearUnread:983）。
- 做法：徽标改为在自绘 client/tabs 组件头部自己渲染（两处入口共用），tab 描述符去掉 badge 或仅作底部工作台的静态值；4.3 该行「位置」改回 client/tabs 内部；S0 验证项删「badge」。

## C17 3.3 边界图 L374 + reveal 条目 L379 + F25 L600
- 问题：新：better-sidebar 源码注明「cordis 对未 inject 的嵌套属性读取会抛 `cannot get property "remote.session" without inject`」，因此它在 try/catch 里读 `ctx.get('remote')?.session`（证实：bsb/src/client/open-in-app.ts:52-53,96-100）。设计 3.3 写「ctx.get('remote') 可选读取；取不到 → 判失败走 F25」，只覆盖 undefined，不覆盖 throw；无 try/catch 时 reveal 可能在渲染期抛出而非走 F25。
- 做法：3.3 该条改为「try { ctx.get('remote')?.session } catch { undefined }，undefined 或 throw 一律按 F25 处理」；F25 检测列补「或读取抛错」。

## C18 3.4 契约表 L384-413（缺行）+ 4.1 工单唤醒链 L486-493 对照 3.5 工具触达 L428 + 4.4 EventBus 行 L546
- 问题：新：3.5 列出 CLI 动词 `progress`，但 3.4 没有 `Facade.dispatch.progress(dispatchId, step)` 的签名、前置（dispatch running）与失败语义（ AlreadyReported / UnknownDispatch 之外，合并写与 system 队列满的行为），worker 进度从 CLI 到进度卡的跨边界调用无契约。另 4.4 把 TurnBoard、RoomIndex 列为 EventBus 生产者，但 3.2/3.4 没有任何 L3→api 的订阅契约（如 `Facade.turns.subscribe`），G3 自查「边穷举」对这条边不成立。
- 做法：3.4 补两行：`Facade.dispatch.progress(dispatchId, step): Promise<void>`（前置 running；抛 UnknownDispatch / AlreadyReported；写入经 system 队列，合并 ≥500 ms）；`Facade.turns.subscribe(listener(turnOpId, state)): () => void` 与 `RoomIndex.subscribe`，api 在 apply 时订阅并入环，3.2 L4 段注明「api → Facade 订阅边」。

## C19 4.4「房间系统命令队列」行 L540 + 1.3 L80 + 5.2 L615
- 问题：新：系统命令队列生产者列出「执行器自身」，满时行为是「阻塞投递者」。若房间执行器在处理某命令期间 await 向自己的系统队列入队（队列 16 已满），执行器被自己阻塞、永不清空，死锁。当前文本没有禁止这一组合。
- 做法：删除「执行器自身」生产者（续链里的后续动作已在执行器内同步完成，无需再入队），并在 3.4 RoomScheduler.enqueue 前置条件加「执行器内禁止 await 向本房间系统队列入队；需要后续动作直接同步调用」。

## C20 1.4 唤醒行 L99 + 3.5 记忆行 L421 / 投递行 L422
- 问题：新：行号引反。`agent.followup` 实际在 dsh/packages/core/agent/src/runtime-types.ts:252，`agent.inject` 在 :271；设计把 followup 标成 :271、inject 标成 :245（:245 是 `send`）。
- 做法：1.4 与 3.5 两处行号对调。
