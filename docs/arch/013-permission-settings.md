# 013 · 权限设置：单页契约（2026-12-26 回填）

> 状态：**已实现**（2026-12-12 契约 + 主机 + 下发，2026-12-14 界面收尾）；本文把散在 `DECISIONS.md` C / B / U 与代码注释里的规则收成一页（#23）。决定与依据仍在 C / B / U。只适用于 `claude-code` / `ccb-dev` 两种 agent（stream-json 后端）；`dsh-agent` 与 `cli-acp` 可以存设置，后端不下发。`路径:行号` 为 2026-12-26 时点。

## 1. 规则

| # | 规则 |
|---|---|
| P1 | 设置是**结构化**的：`{ mode?: AgentPermissionMode, allow?: string[] }`。模式六选一：`default` / `acceptEdits` / `plan` / `dontAsk` / `auto` / `bypassPermissions`（`shared/protocol/enums.ts`） |
| P2 | **三级取值**（`shared/domain/permissions.ts` `effectivePermission`）：房间对该成员的设置 → bot 自己的设置 → 都没有则**什么都不传**，CLI 用它自己的本地配置（默认）。房间级三种：`inherit: true`（继承 bot）/ `inherit: false`（**不下发**，即使 bot 有设置）/ `inherit: false, settings`（用房间的，**替换**不合并） |
| P3 | 空设置 = 没设：`{}`、`allow: []` 在每一级都读作「未设」，否则下一级永远到不了（`normalizePermissionSettings`） |
| P4 | 下发只有两个旗标：`--permission-mode <mode>` 与 `--allowedTools <rules>`（逗号连接），**只从结构化设置来**（`permissionFlagsOf`）；`none` → 一个旗标都不加，argv 与改动前逐字一致 |
| P5 | 两个跳过旗标（`--dangerously-skip-permissions` 等）与手写的权限旗标：**保存时拒绝**（`host/bots`），**spawn 时再丢一次**（`buildStreamJsonArgs`，无论有没有设置），永不进 argv |
| P6 | worker 用同一套：按 `(botId, 派工的房间)` 解析；worker **不能提问**（`AskUserQuestion` 被 deny），其它权限请求变成**派工卡上的审批卡**（resolver 在 `host/dispatch`）；回合的权限请求变成回合的审批卡（resolver 在 `host/turns`） |
| P7 | 界面三处：bot 编辑器「权限」段（模式下拉 + 允许规则列表）；成员页每个成员的「房间权限」下拉（继承 bot / 不下发 / 六种模式各一项 / 只给允许规则）——选中即保存为该成员的房间设置；保存时把本地 bypass 却出审批卡的结论说清楚（U-5：非缺陷，是包装脚本） |

## 2. 数据与契约

| 层 | 形状 | 校验 |
|---|---|---|
| L0 | `AgentPermissionSettingsSchema`（`mode` 枚举、`allow` 每条 ≤ `permissionRuleMaxChars` 200、≤ `permissionAllowMax` 50 条）；`BotDto.permission?`、`RoomDto.memberPermissions?: Record<botId, MemberPermission>`；命令 `bot.create/update { permission? }`、`room.setMemberPermission { roomId, botId, permission }` | 越界 → `invalidRequest` |
| L1 | `effectivePermission(bot, member?) → none \| { mode?, allow? }`；`normalizePermissionSettings`；结果拥有自己的列表（之后改存储不影响已 handed out 的结果） | `tests/domain/permissions.test.ts` |
| L2 | `BotRecord.permission?`、`RoomRecord.memberPermissions?`（可选字段，ADR-3） | `permissionRecordOf`：非法或空 → `invalidRequest` |
| 后端 | `PERMISSION_OWNED_FLAGS`（后端自有）、`CLAUDE_STREAM_JSON_REFUSED_FLAGS`（保存与 spawn 两道关）；`createEffectivePermission({ bot, room })` 由组合根注入（`host/backends/index.ts`） | `tests/backends/permission-flags.test.ts` |

## 3. 数据流

```
编辑器保存 / 成员页下拉 → bot.update { permission } / room.setMemberPermission
   → host/bots / host/rooms 校验（schema + 启动参数里不得有被拒旗标）→ 写行
回合或 worker 开始：
   backends.createEffectivePermission({ bot, room })  → effectivePermission(bot, member)
      → permissionFlagsOf → ['--permission-mode', m, '--allowedTools', r1,r2]  （none → []）
      → buildStreamJsonArgs：用户启动参数先过 REFUSED_FLAGS 过滤，再接上旗标；位置在 transport / prompt 旗标之后
worker 运行中要权限 → prompt 通道 → CLI 动词 prompt（token 身份带 dispatchId）→ host/dispatch.raiseApproval
      → 派工卡上的审批卡 → 人决定 → resolver 结算 → worker 继续 / 被拒
```

## 4. 失败路径表

| 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|
| 设置形状非法（未知模式、规则超长 / 超多） | zod | `invalidRequest` 带原文，不写行 | 改设置 |
| 启动参数里手写权限旗标 / 跳过旗标 | 保存时 `host/bots` 比对 `CLAUDE_STREAM_JSON_REFUSED_FLAGS` | 拒绝保存 | 从参数里删掉 |
| 存量行里仍有被拒旗标（改之前存的） | spawn 时再过滤 | 丢弃并记日志，回合照常 | — |
| 解析函数缺失 / 抛错 / 答 `undefined` | 组合根 | `none` + 一行日志，回合照常（设置不该让回合失败） | 修注入 |
| 房间给**非成员**设权限 | `room.setMemberPermission` 成员检查 | `NotMember` | 先加成员 |
| worker 要权限、人在 F12 预算内不答 | `host/dispatch` 的 resolver 随派工结算 | 以 `cancelled` 结算，不悬挂 | — |
| worker 想提问 | 适配器 deny `AskUserQuestion` | 提示词告诉它不能问；权限请求才成卡 | — |
| `prompt` 动词没有子进程令牌 / 没有后端 | `host/cli` | `unauthorized` / `BackendUnavailable` | — |
| 房间设成 `bypassPermissions` 但本地仍出审批卡 | — | 非缺陷（U-5）：是 ccb-dev 包装脚本自己的配置；插件确实没传旗标 | 看包装脚本 |

## 5. 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| PI-1 | 没设就一个旗标都不传 | `tests/backends/permission-flags.test.ts`「none: no permission flag at all」 |
| PI-2 | 房间级替换、不合并；「不下发」压过 bot 的设置 | `tests/domain/permissions.test.ts` |
| PI-3 | 被拒旗标永不进 argv（两道关） | `tests/backends/permission-flags.test.ts`（手写旗标被丢、存量行被丢） |
| PI-4 | 设置不是回合失败的原因 | `tests/backends/permission-flags.test.ts`「a failing turn still fails with its own reason」「resolver that throws → none」 |
| PI-5 | worker 与回合同一套取值，worker 不能提问 | `tests/backends/permission-flags.test.ts`「a worker」、`tests/backends/worker-prompt-channel.test.ts` |
| PI-6 | 真实 CLI 收到的旗标与解析一致 | `tests/app/permission-flags.test.ts`（经组合根） |

## 6. 决定索引

`DECISIONS.md` C（契约 / 三级取值 / 存储 / 校验 / API）、B（下发、worker 的权限请求进房间、prompt 动词按身份分流）、U（界面收尾、审查两条修复、U-4 下拉直接列模式、U-5 bypass 结论）、S2（提问通道本身）。真机：`VERIFICATION.md`「桌面客户端验收」（2026-12-14 用户验收：房间级 `bypassPermissions` 与 `plan` 到达真实 ccb-dev）。
