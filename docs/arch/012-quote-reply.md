# 012 · 引用回复：单页契约（2026-12-26 回填）

> 状态：**已实现**（2026-12-14 首版，2026-12-18 扩展）；本文把散在 `DECISIONS.md` Q / Q 补、004 F14 与代码注释里的规则收成一页（#23）。决定与依据仍在 Q / Q 补，本文不复述取舍，只写规则、数据流与失败路径。`路径:行号` 为 2026-12-26 时点。

## 1. 规则

| # | 规则 |
|---|---|
| R1 | **引用 = 隐式 @**：只引用、不打 `@`，被引用的 bot 自动回答。「指定成员」模式下仍只触发被指定的那个，引用只作上下文 |
| R2 | 可引用的：① bot 的**消息**；② bot 的**卡片**（worker / 审批 / 提问卡，已终止的 worker 卡也行）；③ **回合通知**（带 `turnOpId` 的系统帖：「X 回合失败」「X 的回合已取消」，以及**单目标**的「已交接给 X」——`rooms` 给它写目标的 `turnOpId`）；④ 人**自己的**消息（只带原文、不唤醒任何人） |
| R3 | 不可引用的：没有回合的系统行（多目标的「已交接给 X、Y」、「已通知 …」）、别的房间的帖、不存在的帖 |
| R4 | 引用通知 = 隐式 @ **那个回合的 bot**（主机从回合记录取 bot），问「为什么会失败」直接到达它 |
| R5 | 引用清空点**之前**的帖照旧（004 F14）：以清空之后的新帖唤醒 bot，正文带被引全文，**不触** F13 的不可重试守卫 |
| R6 | 界面：「❝ 引用」在消息 / 卡片**下方**（悬停出现，键盘 focus 也显示；2026-12-18 从顶部移下来）；系统通知行内出现。输入框上方引用条（作者 + 摘要 + 取消）；发出的帖子顶部引用块，点击跳回原消息并高亮 |

## 2. 数据与契约

| 层 | 形状 | 说明 |
|---|---|---|
| L0 命令 | `room.post { …, replyToPostId? }` | 引用目标帖 id；`PostDto.replyTo?: ReplyRefDto` |
| L0 `ReplyRefDto` | `{ postId, botId?, name, excerpt }` | `botId` 可选（引用自己的消息时缺席）；`excerpt` 一行摘要 ≤ 120 码元（空白折叠、尾部省略） |
| L1 | `shared/domain/quote.ts`：`isQuotable` / `isOwnMessage` / `isQuotableNotice` / `replyRefOf(post, noticeBot?)` / `quoteExcerpt` / `quotedReplyText`；受众 `audience(…, quotedBotId?)`，`Audience.quoted = 'only' \| 'added'` | 引用的 bot 视同被 @：`bot` 模式下不算地址、不是成员不算地址、与 `@` 同一 bot 去重；`全员` 模式下与 `@` 一样把回合收窄到被引用者 |
| L2 | `PostRecord.replyTo?: ReplyRefRecordSchema`（可选字段，ADR-3，旧行照常解析） | 帖子不可变（I14），快照永远成立，渲染不加载原帖 |
| 视图 | `client/stream/quoteTarget.ts` `quoteTargetOf(post)` → `{ postId, botId?, name, excerpt }`；通知帖的 bot 从快照的回合板 + bot 列表查 | 不可引 → `undefined`，不渲染按钮 |

## 3. 数据流

```
人点「❝ 引用」 → quoteTargetOf(post) → composer 引用条 → room.post { text, replyToPostId }
   │
   ▼ host/rooms.post（步骤 1，任何保留之前）
   quoteOf(replyToPostId, roomId)
     ├─ 帖不存在 → PostNotFound
     ├─ 别的房间 → invalidRequest
     ├─ isQuotable / isOwnMessage → replyRefOf(post)
     └─ isQuotableNotice → turns.get(turnOpId) → bots.get(botId) → replyRefOf(post, { id, name })
   受众：audience(..., quoted.botId)  →  与 @ 同一去重
   帖子落盘（replyTo 快照）→ 1.5 步：turns.quotedOf(post) → 回合正文在指令之后追加 <quoted_post> 块
      （自己被引用 / 别人被引用两种措辞；全文重复；> 2000 码元从尾部截断并标注；原帖已丢失时退回摘要）
   补课（catch-up）的行也带 replyTo → 后来者能看到「第二段展开讲讲」指什么
   界面：发出的帖子顶部 QuoteBlock → 点击 scrollToPost + 高亮；目标未加载 → 提示
```

## 4. 失败路径表

| 故障 | 检测 | 行为 | 恢复 |
|---|---|---|---|
| 引用的帖不存在 | `posts.get` 为空 | `PostNotFound`，帖不落 | 重新选 |
| 引用的帖在别的房间 | `quoted.roomId !== roomId` | `invalidRequest`，帖不落 | — |
| 目标不是可引的帖（系统行无回合等） | 三个谓词都不中 | `invalidRequest`「not a message, a card or a turn notice」 | — |
| 通知帖的回合记录已不在 | `turns.get` 为空 / bot 已删 | `invalidRequest`（改之前产生的失败通知没有 `turnOpId`，同样不可引） | 直接 `@` |
| 被引正文超长 | `quotedReplyText` 上限 `quoteTextMax` 2000 | 从尾部截断并标注 | — |
| 原帖被清空折叠 | 004：帖子不删 | 引用照旧，跳转先展开折叠区（`expandClearPost`）再滚 | — |
| 跳转目标未加载 | `scrollToPost` 轮询超时 | toast「原消息未加载」，不卡死 | 加载更早 |
| 引用的人自己消息 + 正文里有 `@` | `isOwnMessage` → `botId` 缺席 | 不唤醒；正文里的 `@` 照常唤醒 | — |

## 5. 不变量

| # | 不变量 | 守卫 |
|---|---|---|
| QI-1 | 引用块永远是快照：渲染不依赖原帖存在 | `tests/domain/quote.test.ts`（`replyRefOf` 形状、摘要上限） |
| QI-2 | 引用的 bot 视同被 `@`，且与显式 `@` 去重 | `tests/domain/quote.test.ts`（受众）、`tests/app/quote.test.ts`（组合根） |
| QI-3 | 引用自己的消息不唤醒任何人 | `tests/domain/quote.test.ts`、`tests/client-infra/quote-target.test.ts` |
| QI-4 | 引用通知只叫醒那个回合的 bot，正文带通知原文 | `tests/app/quote.test.ts` |
| QI-5 | 界面只在可引的帖上出按钮 | `tests/client-infra/quote-target.test.ts`、`quote-draft.test.ts`（引用条、提示行「将唤醒：X（引用）」） |

## 6. 决定索引

`DECISIONS.md` Q（2026-12-14 首版：Q-1…Q-6）、Q 补（2026-12-18：卡片 / 通知 / 自己的消息、按钮移到下方）、004 F14（与清空点的交互）、`CONTRACT-CHANGE-REQUESTS.md`「Applied by the quote widening」（`ReplyRef.botId` 可选、`quote.ts` 谓词）。真机：`VERIFICATION.md`「桌面客户端验收」。
