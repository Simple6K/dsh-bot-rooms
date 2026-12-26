# 014 · 「查看发送内容」：把投递时的回合正文留在回合记录上（2026-12-26）

> 状态：**已实现**（分支 `fix/1-view-sent-body`，含界面，待真机）。用户在三个方案里选了 A（2026-12-26）：正文存进回合记录。决定记 `DECISIONS.md` AG；验收记 `VERIFICATION.md`「#1」。

## 0. 一句话

bot 回复下方多一个「查看发送内容」：点开就是那一轮**实际发给它的全文**——房间规则、补课的历史回放、你说的话（含引用块），和 `buildTurnBody` 投递时拼出来的一字不差。

## 1. 为什么是「存」而不是「重建」

| 方案 | 做法 | 结论 |
|---|---|---|
| A · 存回合记录（**选它**） | 投递时随 `delivered` 标记把正文写进 `TurnRecord.body` | 永远准确、跨重启可查；代价是每回合多存一份正文——常见上限约 43 KB（补课 24 000 + 规则 + 人的话 16 000 + 引用 2 000 字符），CJK 按 UTF-8 字节最坏约 140 KB |
| B · 客户端按规则重建 | 界面自己用帖子拼 | **拼不准**：补课快照按 `contextVersion` 在投递瞬间冻结，触发器里的事实（交接目标、失败原因、上一轮步骤）客户端没有 |
| C · 主机内存环 | 像回合活动环一样每 (bot, 房间) 留 10 条 | 不占盘，但重启即丢、只看最近 10 轮；用户要的是「查得到」 |

## 2. 数据流

```
deliverThrough(turn)
  ├─ input(turn) → body = buildTurnBody(房间规则 + catchUp + 指令)   ← 先于标记：拼不出来就让这次尝试在 reserved 时失败
  ├─ markDelivered(turn, body)   同一次写：state=delivered, attempts+1, body
  └─ session.deliver(body)
客户端：bot 回复下的「查看发送内容」→ store.readTurn(operationId)（GET /resource?kind=turn）→ turn.body → <pre>
```

## 3. 契约

| 层 | 变更 | 性质 |
|---|---|---|
| L2 `TurnRecord` | += `body?: string`（ADR-3 只加可选字段；旧行无键；未投递的回合无键） | 存储，用户批准 |
| L0 `TurnDto` | += `body?: string`；只在 `GET /resource?kind=turn`（点开才取）返回，`/state` 的回合板（`TurnBoardEntryDto`）不带——不膨胀每秒推送 | 加法 |
| 重试 | 每次**投递出去**的尝试覆盖：记录里是最后一次投递的正文；重试后没再投递（又失败在投递前 / 被取消）就保留上一次的 | — |

## 4. 失败路径

| 故障 | 行为 |
|---|---|
| 正文拼不出（原帖没了等） | 在 `markDelivered` 之前抛 → 走崩溃路径：回合 failed、attempts 计数、系统帖；不会出现「标记了 delivered 却没东西可投」 |
| 点开时回合记录已不在（清房间 / 删房间） | `readTurn` 得 `undefined` → 显示「这一轮没有记录正文」 |
| 旧回合（字段之前） | 记录无 `body` → 同上文案 |
| 正文的引用块 / 历史含敏感内容 | 和帖子本身同一可见范围（只给这个房间的人看），不进日志 |

## 5. 不变量与守卫

| # | 不变量 | 守卫 |
|---|---|---|
| SB-1 | 记录里的正文 = 适配器实际拿到的正文 | `tests/turns/sent-body.test.ts`（逐字相等、含房间名与人的话） |
| SB-2 | 没投递就没正文 | 同上：reserved → cancelled 的回合无 `body`，DTO 无键 |
| SB-3 | 重试后是最后一次**投递出去**的尝试的正文（与失败那次的不同） | 同上 |
| SB-4 | 旧行照常解析、无键 | `tests/storage/domain-spec.test.ts` |
| SB-5 | 入口只在带回合的 bot 回复下、与补课芯片同排、点一次取一次 | `tests/client-infra/sent-body-chip.test.ts`（源码钉死 + 双语文案） |
