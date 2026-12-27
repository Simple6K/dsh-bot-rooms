# 设计文档审计报告 001 · 文档 vs 代码（2026-12-18）

> 性质：架构分析（流水线 B），对象是**文档**，真值是**工作树代码**（含未提交的设计 004、引用扩展）。
> 范围：`docs/arch/001–007`、`DECISIONS.md`、`VERIFICATION.md`、`README.md`、`CONTRACT-CHANGE-REQUESTS.md`、`CLAUDE.md`。
> 方法：8 路只读审计（001 / 002+D / 003+W / 004+Y / 005–007 / 活文档 / 反向缺口 / 设计质量）→ 4 路质疑者逐条复核（默认驳倒）→ 本文。
> 产出：GitHub issue #7–#25（每条确认的问题一个）。**本轮只记录，不改文档、不改代码**；是否优化另行讨论。
> 数字口径：非真实套件实跑 **707 / 707**（2026-12-18）。

## 1. 结论摘要

1. **文档滞后于代码，而不是设计有硬伤。** 约 75 条发现，质疑后确认 ≈ 70、降级 ≈ 10、驳倒 2；其中绝大多数是 2026-12-17/18 的真机反馈回写滞后（折叠/收起、派工白名单、引用扩展）和「后一个设计改了、前一个设计没注记」。
2. **两条是代码风险而非文档问题**（#7、#8）：清空时删除会话 id 失败只记日志、启动清孤儿不兜底，下一轮会恢复旧上下文；排队等会话名额的回合没有自己的超时。
3. **一条需要尽快处理**（#22）：公开仓库里 4 处未打码的个人路径（005/006/007），违反 CLAUDE.md 文档约定 4。
4. 设计质量按项目自己的标准（CLAUDE.md）衡量：001 / 003 / 004 基本合格，002 的失败路径表与守卫列不闭环；三份变更设计都缺三轴权衡矩阵。

## 2. issue 索引

| # | 标签 | 问题 | 严重度 |
|---|---|---|---|
| [#7](https://github.com/Simple6K/dsh-bot-rooms/issues/7) | bug | 清空房间时删除会话 id 失败只记日志：残留 id 让下一轮恢复旧上下文，启动清孤儿不兜底 | medium |
| [#8](https://github.com/Simple6K/dsh-bot-rooms/issues/8) | bug | 排队等会话名额的回合没有自己的超时；文档「由回合计时器兜底」不成立 | medium |
| [#9](https://github.com/Simple6K/dsh-bot-rooms/issues/9) | doc | 001：被 003 取代的会话 / 槽位 / 契约 / 派工规则 / 后端数未注记 | high |
| [#10](https://github.com/Simple6K/dsh-bot-rooms/issues/10) | doc | 001：BackendSink、I18、I19 与代码不符 | high |
| [#11](https://github.com/Simple6K/dsh-bot-rooms/issues/11) | doc | 001：术语 / 模块表 / 附录落后，字段三名一物，「成员 tab」未改「设置」 | medium |
| [#12](https://github.com/Simple6K/dsh-bot-rooms/issues/12) | doc | 002：失败路径表缺行、D1–D6 无守卫列、切片表无验证 / 回滚；002/003/004 缺三轴矩阵 | medium |
| [#13](https://github.com/Simple6K/dsh-bot-rooms/issues/13) | doc | 002 + DECISIONS D：「未做 / 怀疑」已被 003/004 落地未回写 | medium |
| [#14](https://github.com/Simple6K/dsh-bot-rooms/issues/14) | doc | 003 + DECISIONS W：未回写 004 与 12-18 改动 | medium |
| [#15](https://github.com/Simple6K/dsh-bot-rooms/issues/15) | doc | DECISIONS 两套 W-1…W-13 撞号，引用已分叉；追加段落落在 Y 节内 | high |
| [#16](https://github.com/Simple6K/dsh-bot-rooms/issues/16) | doc | DECISIONS Q：「只能引用 bot 文字消息」已被推翻；Q 补漏记两条 | medium |
| [#17](https://github.com/Simple6K/dsh-bot-rooms/issues/17) | doc | 004：K7 自相矛盾、S4 变异声明指错、K10 无代价、N4 守卫负向、重试交接口径偏差、引用交互与 C3 失败行未记 | medium |
| [#18](https://github.com/Simple6K/dsh-bot-rooms/issues/18) | doc | VERIFICATION 设计 003 / 004 与真机进度脱节；步骤 6「它会忘记」无保留意见；计数全线过期 | high |
| [#19](https://github.com/Simple6K/dsh-bot-rooms/issues/19) | doc | README：--resume per bot、seven verbs、计数 | medium |
| [#20](https://github.com/Simple6K/dsh-bot-rooms/issues/20) | doc | CONTRACT-CHANGE-REQUESTS 漏登 12-17/18 冻结契约变更 | high |
| [#21](https://github.com/Simple6K/dsh-bot-rooms/issues/21) | doc | 006 / 007「未实现」已过期；实现对账；渲染器无实现决定记录、无冒烟测试 | high |
| [#22](https://github.com/Simple6K/dsh-bot-rooms/issues/22) | doc | 公开仓库 4 处未打码个人路径 | high |
| [#23](https://github.com/Simple6K/dsh-bot-rooms/issues/23) | doc | 引用回复、权限设置没有设计文档（只有 DECISIONS） | medium |
| [#24](https://github.com/Simple6K/dsh-bot-rooms/issues/24) | doc | README 没有插件配置一节 | medium |
| [#25](https://github.com/Simple6K/dsh-bot-rooms/issues/25) | doc | 低优先欠账：bot 灯映射、日志事件目录、表 × 清扫矩阵、「不备份家目录」挂 issue、500 行规则、调研归档惯例 | low |

另：重试交接按钮与主机守卫口径不一致（#2，12-17 已提）在 #17 里补了文档面。

## 3. 问题清单（按文档；证据为代码 file:line，置信度经质疑者复核）

### 3.1 `docs/arch/001-architecture.md`（#9 #10 #11）

| 类型 | 文档说 | 代码是 | 置信度 |
|---|---|---|---|
| 取代未注记 | I2「≤1 delivered / bot，唯一入口 `acquireSlot(botId)`」（:290） | slots 按 `bot\0room` 键、pump 直写、`acquireSlot` 无运行时调用方（`host/turns/index.ts:191-193,716,1013`） | 证实 |
| 取代未注记 | `Map<botId, opId>`（:194） | slots / fifo / sessions / opening 全按 (bot, room)，另有容量等待表（:193-221） | 证实 |
| 契约过时 | `open(bot, sink)`、`openWorker(bot, {…})`、`acquireSlot(botId)`（:448-450） | `open({bot, cwd, roomId?}, sink)`、WorkerInput 带 dispatchId/roomId、`acquireSlot(botId, roomId)`（`host/ports.ts:14-23,102-124`；`host/facade.ts:228`） | 证实 |
| 契约过时 | dispatch.start「显式 repo ∈ workingDirs」、无 roomId（:467） | roomId 必填、默认房间目录→自有、显式允许两棵目录子树（`host/dispatch/index.ts:271-281`；`shared/domain/repos.ts`） | 证实 |
| 过时 | 「一份端口两个适配器、v1 不加第三个后端」 | 四种 agent kind、三个适配器（`host/backends/index.ts:201-217`） | 证实 |
| 不符 | BackendSink：onProgress→进度卡、onStatus 计数→F5（:456, 4.3） | 回合会话 onProgress 为 no-op（:460-463）；F5 预算在 `host/backends/cli-acp/index.ts:71,366-376`；缺 `onQuestion` | 证实（降级：「全仓无引用」不成立） |
| 不符 | I19「审批 resolver 只在 turns」 | worker 审批 resolver 在 dispatch（`host/dispatch/index.ts:83-100,175-201`） | 证实 |
| 不符 | I18「enqueue 断言调用者≠执行器；满则阻塞不丢弃」 | 无断言；满 16 + waiter 16 → `RoomQueueFull`（`host/rooms/index.ts:211-237`） | 证实 |
| 术语 | 「房间默认路径」vs 003/004「工作目录 / 房间目录」；「成员 tab」未改「设置」 | 同一字段 `Room.defaultWorkingDir` | 证实 |
| 附录 | 「进度合并 500 ms」vs 正文 1 s；「BotLight 按当前房间」 | `client/shell/botLight.ts:15-23` waiting 跨房间 | 证实 |
| 守卫 | I16 只写 code review、I18 指向不存在的断言、Q16 仍开放、S2「回滚」是降级 | I15 有 `tests/protocol` 真实锁定 | 证实（I15 降级） |

### 3.2 `docs/arch/002` + `DECISIONS D`（#12 #13）

- 失败表（§6）无「提交点之后写失败」行（行为在 D-13 / D.4-③ 有记：503 + 重启清孤儿，`host/rooms/index.ts` remove()）；无 B4 杀进程 / 吊销 token 失败行；D1–D6 无守卫列；切片表无验证 / 回滚 / 顺序。证实。
- 已落地未回写：D.4-⑥「迟到 open 未加 tombstone」→ 004 K4 遗忘代数覆盖三路径（`host/turns/index.ts:585-589,1107-1109,1141-1142`）；002:222「怀疑…加守卫」→ `host/dispatch/index.ts:295-300`；002:184「forgetBot 清记忆队列」→ 在 `host/bots/index.ts:252-254`。证实。
- D.4-⑧（未取回记录的脏标记）仍成立，非 stale。

### 3.3 `docs/arch/003` + `DECISIONS W`（#14 #15）

- F4「迟到会话挂到 map 靠闲置关闭」已被 004 改为即关；W-6「只唤醒一个」漏 dispose 全唤醒（`turns:1226`）；容量归还点漏三处（`:544,1125,1136`）；§0 派工行未跟 N4 放宽；F3 检测主体写成后端（实为 turns，`:516-523`）。证实。
- 两套 W-1…W-13（`:532` vs `:742`、`:533` vs `:786`）；引用分叉：`CONTRACT-CHANGE-REQUESTS.md:156` 与 `VERIFICATION.md:517` 的「W-12」各指一条。证实。
- 「Y 补」「W-12」「Q 补」都在 `## Y` 节内。证实。

### 3.4 `docs/arch/004` + `DECISIONS Y`（#17，代码面 #7）

- K7 代价栏「没有重新收起」vs §9 已加回；§4.5 无收起行。证实。
- S4 变异声明指向不会失败的 `tests/domain/catch-up.test.ts`（VERIFICATION:486 自认）。证实。
- K10 无代价、N4 守卫负向、F8/F12/F16 检测列空。证实。
- 重试交接按钮口径：UI 按通知帖 seq（`client/stream/Stream.tsx:64,326`），主机按触发帖 seq（`host/turns/index.ts:321-346`）。证实（代码面 #2）。
- 引用扩展与清空点：引用清空前的通知 / 人类消息以新帖唤醒 bot，不触 F13，未记。证实。
- C3 吞错 → #7。证实（medium）。

### 3.5 `docs/arch/005–007`（#21；2026-12-27 已挪到 `docs/research/`，#25）

- 005「未实现」仍准确，接入点行号准确。
- 006 / 007「未实现」过期：渲染器与 007 第一批 1/2/3 已落地、4 半（G1 审批卡统一未做）；006「人消息仍用 renderRich」→ 已移除；令牌映射做了全局（`client/styles.css:37-88`）；导入路径为包根；无渲染冒烟测试；运行时 rc.2 → 已装 rc.3；DECISIONS 无渲染器实现决定。证实。
- 「调研占设计编号」无成文规则禁止，降为惯例建议。

### 3.6 活文档（#15 #16 #18 #19 #20 #22）

- DECISIONS：双 W 系列（#15）；Q-1 / ② 被推翻未注、Q 补漏 own-message 与单目标交接（#16）；Y.2「重新收起」已修（驳回了原发现）。
- VERIFICATION：设计 003 / 004 无结果记录、无「收起」行、步骤 10 过时、步骤 6 无保留意见（bot 有真实 shell，帖子在磁盘——用户 12-18 实测它自己翻出来）；计数 659/700/701 → 707。证实（#18）。
- README：`--resume per bot` → per (bot, room)；seven → eight verbs（`shared/protocol/routes.ts:50`）；计数。证实（#19）。
- CONTRACT-CHANGE-REQUESTS：漏登 `ReplyRef.botId?`、quote 谓词、`repos.ts`（按该文件定义，`cancelRoom(reason)` 与 `turnOpId` 属模块面不算）。证实（#20，降级范围）。
- 个人路径：`005:36`、`006:90`、`006:217`、`007:4`（`git ls-files | xargs grep -n "/Users/<user>"`），其余命中均已打码。证实（#22，证据行修正：005:247 无个人路径）。

### 3.7 反向缺口：代码有、文档无（#21 #23 #24 #25）

| 领域 | 现状 | issue |
|---|---|---|
| Markdown 渲染器 | 已提交，006 只是调研，无实现决定节，无冒烟测试 | #21 |
| 引用回复 / 权限设置 | 只有 DECISIONS Q(+补) / B·C·U，无数据流 + 失败路径单页 | #23 |
| 插件配置面 | `cliAcp.enabled`、`sessions.maxOpen` 无面向用户文档 | #24 |
| bot 灯映射、日志事件目录、表 × 清扫矩阵、「v1 不备份家目录」只 in 注释、500 行规则 vs 1696/1232 行文件、三轴矩阵 | 低优先 | #25（三轴矩阵在 #12） |

## 4. 质疑者驳回 / 降级（透明记录）

| 发现 | 结论 | 原因 |
|---|---|---|
| Q12「在途 open 可能被上限淘汰」 | 驳回 | 受害者集合限定在 `sessions` 且无槽位（`turns:483-484`），在途 open 在 `opening`，不可能被选中 |
| H4「Y.2 仍列重新收起为已砍」 | 驳回 | 工作树已修（审计快照后） |
| A6「F5 预算全仓无引用」 | 降级 | 预算存在于 cli-acp 适配器，文档错在归属 |
| A11「001 未注 fallback cwd」 | 降级 | 001:283/341 已注 003；过期主体在 003 文本 |
| Q1「003 只注 6 处」 | 降级 | 纯取代注记 3 处，另 3 处是 N 引用 |
| Q2「I15 守卫只是套件名」 | 降级 | `tests/protocol` 真实锁定 |
| B8「002 未提 remove × clearPoint」 | 降级 | 002 先于 004；交互已在 Y-3 / Y.3 |
| C9「F3 检测主体错」 | 降级 | §4.2 已写对，措辞不精确 |
| Q15「首次清空 /resource 失败无兜底」 | 降级 | 有界重试后 resync / 切房 `/state` 都带 clearPoint |
| Q17「邮件混用三义」 | 降级 | 001 已区分，R5 用精确表名 |
| H14 | 降级范围 | 只剩 types / quote / repos 三处属冻结契约 |
| E15 / Q18 半「调研占编号」 | 降级 | 无成文规则，惯例建议 |

## 5. 已核实为正确（覆盖面）

- 001：I3 / I17 / I20 / I21 / I10 / I16 实际落点、队列上限、发帖 1→4 步、F17/F18、F26/F32、F12、F10/F11、F22、F31/F34、审批链、进度合并 ≥1 s、wake/handoff_result 快照口径。
- 002：全部契约与登记、R1–R6 顺序、B1–B5、sweepOrphans 条件、名额、D5 历史发言保留、S1–S9 测试存在。
- 003：N1–N7、契约（roomId、disposeRoom、knownSession 带 roomId、maxOpen 10/0）、§9 砍单。
- 004：C1–C6 含 C5 前 requireRoom、seq 写链内读、遗忘代数、refuseRetryBeforeClear 两处、补课门控、fold、双确认层。
- 005 状态与接入点；007 host 数据缺口论断（无 per-turn cancel 等）。
- 活文档：README Layout 表路径、engines、worker 上限、tests/real 描述、无私密路径（除 #22 四处）；CLAUDE.md 非真实清单与 tests/ 一致。

## 6. 观察项（未开 issue）

- 设计 003 R0 的上限逻辑：在候场者与忙会话之间没有「公平性」定义（先到先得 vs 按房间）——现状可接受，若出现饥饿再议。
- 002 的 R6 `finally` 清理与 004 的 C6 之间没有共享的「房间运行时内存」清理函数——两处各自列举，新增内存态时容易漏一处（D.4-⑧ 即一例）。
- `CLAUDE.md` 的「500 行」规则与现有大文件的关系需要一个明确口径（已在 #25）。

## 7. 待验证（审计无法在只读条件下完成）

- 005 记录的 Workspace Team / codex-cli 版本属运行态取证，未重新执行二进制复核。
- 001 对 dsh / dsh-better-sidebar / orca 外部源码的 file:line 引用未逐条核对（超出本仓可验范围）。
