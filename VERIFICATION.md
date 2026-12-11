# VERIFICATION

> What was verified, how, and what still needs a real dsh / browser. One section per slice; every
> ✅ row names the command or the file that proves it. Real-machine evidence: `docs/verification/smoke-2026-12-09/`
> (`smoke-http.txt` = the HTTP / SSE session, `dsh-startup.log` = dsh's own output; the launch token is masked).
> Environment: dsh `0.2.3-alpha.4` (the `dsh` on `$PATH`, DeepSeek Harness.app build), Node `v26.14.0`,
> isolated profile `bot-rooms` (fresh copy of the shipped `web` template + this checkout as a `link:` bundle
> + `dsh-better-sidebar@0.34.0-alpha.4` from the registry — the first build that imports on this dsh; F-1).
> The F re-verification (2026-12-11, after the fixes) is in `docs/verification/smoke-2026-12-11-f/smoke-http.txt`
> with the screenshots in `verification/`; it supersedes the ⚠️ / ❌ rows it names.
> The **final-acceptance re-verification** (2026-12-11, after the final host / client review fixes) is the
> section「终审复验」below (`docs/verification/smoke-2026-12-11-v/`, screenshots `verification/final-*.png`); its
> gate is 364 / 364 and it supersedes the rows it names.

## Full gate (run on 2026-12-11, after the last F change)

| Check | Command | Result |
|---|---|---|
| Build | `pnpm build` | ✅ `lib/index.js` 312 kB (ESM, host) + `lib/client.js` 157 kB (lazy-CJS, browser) |
| Typecheck (strict, one program) | `pnpm typecheck` | ✅ 0 errors (against the `dsh-better-sidebar@0.34.0-alpha.4` declarations) |
| Tests | `pnpm test` | ✅ 318 pass / 0 fail (4 consecutive full runs identical; the two red tests found at the start of F are fixed, F-9 / F-10) |

> Historical (F). The gate after the final host / client review fixes is in「终审复验」below: 365 / 365, host 331 kB, client 180 kB.

## S0 · Scaffold (2026-12-09, re-verified 2026-12-11)

| Check | Command / evidence | Result |
|---|---|---|
| Install (link deps from deepseek-harness, registry deps pinned) | `pnpm install --offline` | ✅ |
| Build host ESM + browser lazy-CJS | `pnpm build` | ✅ |
| Typecheck | `pnpm typecheck` | ✅ |
| Client bundle is a valid lazy-CJS registration; factory lazy; only baseline `require`s | `tests/scaffold/client-format.test.ts` | ✅ |
| Manifest / bundle layer match the dsh bundle + client contract | `tests/scaffold/package.test.ts` | ✅ |
| Host entry: `inject = ['storageDomain','webServer']`, load marker effect + app effect; without storage it registers `/ping` `/events` and logs `storage.unavailable` | `tests/scaffold/host-entry.test.ts` | ✅ |
| Format parity with `bsb/lib/client.js` | `tests/scaffold/client-format.test.ts` | ✅ |
| **Q1** `dsh plugin --profile bot-rooms add ./dsh-bot-rooms` installs the checkout; `--dump-config` shows the `# == dsh-bot-rooms` layer | ran on the real dsh (see I-18 for the profile template step) | ✅ |
| **Q2** browser-side SSE under the HttpOnly cookie: `GET /events` streams `: connected`, a `resync`, then `ping` frames every 2 s; `Last-Event-ID` replays the ring (`<epoch>:3` → 4..13), a stale epoch gets an immediate `resync` | `smoke-http.txt` §3–§5, §13–§14 | ✅ |
| **Q5** the domain opens under the real storage-domain: records appear at `~/.dsh/storages/dsh_bot_rooms/{bots,rooms,posts,turns,backends,commands}` | `smoke-http.txt` §12 | ✅ |
| `/ping` answers `{ok, version, epoch}`; without the cookie → 401 | `smoke-http.txt` §1–§2 | ✅ |
| Browser bundle served to the page: the index injection advertises `dsh-bot-rooms/client.js`; the combo route answers 200 with the module (`__ModuleLoader__`, `botRooms` locale, `dsh-bot-rooms:items`) | `smoke-http.txt` §6 | ✅ |
| `/plugins/dsh-bot-rooms/client.js` direct URL (S0's original wording) | → 404; the real URL is the combo route (I-17) | ⚠️ wording corrected |
| **Q3 / Q4** the panel, the right-column tabs and late `betterSidebar` activation | F: with `dsh-better-sidebar@0.34.0-alpha.4` in the profile the client half activates; sidebar entry → three-column panel (`verification/smoke-1a`, `smoke-1b`); the right column lists 「Bot 工单」「成员」 and renders both (`smoke-5a`, `smoke-5b`). Late activation (service arriving after us) only by unit test (`tests/client-infra/*`) | ✅ Q3 / Q4 (⚠️ late activation: unit only) |

## S1 · Storage + home directory (2026-12-09 / 2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Domain spec v1, ten tables, `UNIT_NAME_RE`-safe name `dsh_bot_rooms` | `tests/storage/domain-spec.test.ts` | ✅ |
| Per-table wrappers: create / replace / update / delete, `missing-key` → InternalError, `unknown-state` quarantine | `tests/storage/table.test.ts`, `open.test.ts` | ✅ |
| Post chunks: first write `create`, later `update`, post 201 opens the next chunk; restart rebuilds the index | `tests/storage/posts-chunks.test.ts` | ✅ |
| `commandId` dedup survives a restart; eviction 24 h / 1000 | `tests/storage/commands.test.ts` | ✅ |
| Home dir `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` with SOUL.md / MEMORY.md / skills/; atomic writes; corrupt-file recovery | `tests/storage/home.test.ts` | ✅ |
| **Real path on the real dsh**: bot home created at `~/.dsh/data/dsh-bot-rooms/bots/bot_…/{MEMORY.md,SOUL.md,skills}` | `smoke-http.txt` §12 | ✅ |
| Bot CRUD: name unique (I9), home dir under `$DSH_HOME`, `BotInRoom` guard | `tests/bots/bots.test.ts` | ✅ |
| MEMORY serial queue, `(botId, opKey)` idempotency, cap 16 → `MemoryWriteFailed`, delta trimming, SOUL > 8 000 → `SoulTooLong`, importPack (SOUL / MEMORY / skill), unsafe skill name refused | `tests/bots/bots.test.ts` | ✅ |
| `bot-rooms_memory_write` tool registered into the bot's agent scope | `tests/tools/bot-tools.test.ts` (fake Facade), `tests/tools/integration.test.ts` (real composition root); real dsh: `bot-rooms.tools.registered {"count":12,…}` on every session open (`smoke-2026-12-11-f/smoke-http.txt` §9) | ✅ registration (❌ a model actually calling it: no credentials) |
| Crash-kill test of the real json backend | fake-domain double only (S1-13); real backend exercised through the smoke run without a kill | ⚠️ |

## S2 · Rooms / posts / @ / catch-up + dsh-agent (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `domain.mentions` Orca differential, `MENTION_END` with CJK punctuation, ambiguous / leading rules | `tests/domain/mentions.test.ts` | ✅ |
| Catch-up window 40, ≤ 24 000 code units, `withNamingReply` | `tests/domain/catch-up.test.ts` | ✅ |
| Post → audience → 1.5 snapshots → atomic add → post lands → reserve (preReserved) → pushFifo → delivered → reply post → `done`; reservation released, slot freed | `tests/app/post-flow.test.ts` #1 | ✅ |
| **Decision 10 / I22**: one post @ 3 bots → three turns delivered before any finishes; no snapshot contains another bot's reply | `tests/app/post-flow.test.ts` #2 | ✅ |
| **I2**: the same bot @ by two posts → second stays `reserved` in the FIFO until the first completes | `tests/app/post-flow.test.ts` #3 | ✅ |
| **I10 / decision 11**: removing the designated member → `mentions`, designated cleared, exactly one system post; removing another member → none | `tests/app/post-flow.test.ts` #4 | ✅ |
| **Decision 8**: leading `@Nobody` → `MentionInvalid`, nothing lands; `@` inside a code block wakes nobody | `tests/app/post-flow.test.ts` #5, `smoke-http.txt` §7 | ✅ |
| **I17**: 10 bots × 11 posts → pending holds at exactly 100 (10 delivered + 100 reserved); the next post is refused `GlobalTurnQueueFull` before it lands | `tests/app/post-flow.test.ts` #6 | ✅ |
| **F18 / F17** restart: a `delivered` turn with an unreadable probe → `unknown` + system post; a `reserved` turn is replayed exactly once; settled turns are never replayed | `tests/app/post-flow.test.ts` #7 | ✅ |
| `seq` strictly monotonic under 30 overlapping appends; chunk switch at 201 | `tests/posts/posts.test.ts` | ✅ |
| Single-command disk latency p50 / p99 (design 1.4 says S1/S2 measure it) | not measured | ⚠️ not measured |
| `backends/dsh-agent`: `agents.create` with the bot's cwd, persona section, `followup` + `whenIdle`, reply capture, cancel, approval waterfall | real dsh: session created and recorded (`backends` record with `sessionId`), turn delivered and settled through the F1 failure path because the isolated profile has no model credentials. F found and fixed a real-machine regression on this path (`cannot get property "skills" without inject`, F-4): before the fix the session never opened; after it the log reads tools.registered → skills.mounted → backend.open → turn.delivered → turn.failed (`smoke-2026-12-11-f/smoke-http.txt` §9–§10). A real model reply was **not** produced | ⚠️ open path verified, happy path not |
| Approval card through the dsh `approval/request` waterfall | not exercised (needs a running model) | ❌ not verified |
| `bot-rooms_*` tools via `ToolRegistrar` (R4 / C2) | `tests/tools/*` ×40 (capturing scope + real composition root); real dsh: 12 bot tools registered into the agent scope at session open, names contain `-` (`smoke-2026-12-11-f` §9) | ✅ registration (❌ model invocation) |

## S3 · Panel + stream (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Client hint and host refusal come from the same `domain.audience` / `formatAudience` | `tests/domain/mentions.test.ts` (formatAudience), `Composer.tsx` imports both | ✅ (unit) |
| Global `/state` before a room is selected; `/state` for a room; buffered events replay (C6); resync → refetch bounded to 5 | `tests/client-infra/store-controller.test.ts`, `store-reducer.test.ts` | ✅ |
| Host frames decoded by the client parser | `tests/client-infra/sse-handler.test.ts` | ✅ |
| HTTP face: zod → dispatcher → `{ok, commandId, result}`; `MentionInvalid` → 400 `{code, message}`; F22 replay returns the first result; `/state` ± roomId; `/resource` post page with `nextBeforeSeq`; 405 / 400 | `tests/api/routes.test.ts`, `smoke-http.txt` §7–§11 | ✅ |
| Stream, composer with 「将唤醒谁」, @ completion, room header mode switch + degrade toast, cards, editor, items / members tabs | F, clicked in a real browser (`verification/smoke-2b` … `smoke-5b`, console error-free): room opens (after the F-3 fix), `@Al` → `@Alice` completion, hint follows draft and mode, mode switch both ways, retry on a failed turn re-runs the turn, 成员 tab, 「Bot 设置」 editor tab. Degrade toast, approval / question / worker cards not observed (need a model / a worker) | ✅ listed paths (⚠️ degrade toast + cards) |
| Three refusals visible in the UI (decision 8) | leading `@Nobody`: warn hint 「开头的 @ 没有匹配成员，请修正」+ toast `MentionInvalid: @ at 0` (`smoke-3a`); the toast shows the host's code + message verbatim. `@` in a code block and the ambiguous / not-member cases: unit only | ⚠️ one of three clicked |

## S4 · Hand-off (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| A reply that `@`-names a member wakes it once (handoff turn, depth 1, body with the requester + `handoff_reply` note); a repeated `handoff-eval` adds no turn | `tests/handoff/handoff.test.ts` #1 | ✅ |
| Decline → `handoff_result` mail owed → `handoff-result` command → source bot's turn with the decliner + reason and empty catch-up; `handoffEvaluated` preset; no second hand-off; `AlreadyAnswered` / `NotAddressee`; same decline idempotent | `tests/handoff/handoff.test.ts` #2 | ✅ |
| **F34**: a done turn whose evaluation was lost is re-evaluated at startup (commit only; the existing target turn is not pushed twice) | `tests/handoff/handoff.test.ts` #3 | ✅ |
| `markDone` → kill before `commit` with a reserved-but-unpushed target → F17 replays it | covered indirectly (#3); no dedicated kill test | ⚠️ |
| `bot-rooms_handoff_reply` tool (NotAddressee / AlreadyAnswered / NoPendingHandoff mapped to model-readable text) | `tests/tools/bot-tools.test.ts`, `tests/tools/integration.test.ts` #2; registered on the real dsh with the other 11 | ✅ (model invocation ❌) |

## S5 · Items + question card (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Human-created item owes a wake → pump → `wake` turn with the item title in the body → `sent` | `tests/items/items.test.ts` #1 | ✅ |
| I7: non-owner bot → `NotOwner`; owner may reopen `done`, never a human-cancelled item (`ItemClosed`); closed item refuses appends | `tests/items/items.test.ts` #2 | ✅ |
| `ask` → question card via the executor (`open`, options, recommended) → `item-answer` patches `answered` + mailed event → owner woken; closing an item expires an open card (F27) | `tests/items/items.test.ts` #3 | ✅ |
| Status enum sets equal across the four layers (I15) | `tests/protocol/enums.test.ts` | ✅ |
| Pump back-off 30 / 60 / 120 s, give-up at 5 → system post (F26 / F32); ask open timeout 30 s + 3 card retries | `nextMailAttempt` unit-tested (`tests/domain/items.test.ts`); the 30 s timers are not waited for in tests | ⚠️ timers not exercised |
| Close guard with a live worker (`ItemHasOpenWork`) | `closeGuard` unit-tested; no dispatch in the app tests | ⚠️ |
| `bot-rooms_item_*` tools (add / set / show / list / link / comment / done / ask; I7 actor closure) | `tests/tools/bot-tools.test.ts` (ItemClosed / NotOwner / ItemHasOpenWork), `tests/tools/integration.test.ts` #1; registered on the real dsh | ✅ (model invocation ❌) |

## S6 · Dispatch workers (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `host/dispatch` + `backends/git`: pool 3 / 8, worktree prepare, progress card, coalesced progress, once-only `worker_done`, F14 `unknown` | `tests/dispatch/dispatch.test.ts` ×14, `tests/dispatch/worker-backend.test.ts` ×6 | ✅ |
| S6 end to end: real git repo → `dispatch.start` → `git worktree add` → worker card → cli-acp worker (fake ACP agent) runs the shipped `bin/bot-rooms.mjs` against a real local HTTP server → `progress` ×2 (one card patch) → `worker-done` → dispatch `succeeded` + card `done` → item `commented` event owing a mail → wake turn → bot reply; second `worker-done` → `AlreadyReported`; close guard then `done` | `tests/dispatch/worker-flow.test.ts` (real composition root; the test now waits for the card / item projections, F-9) | ✅ |
| A real worker (dsh-agent or a real ACP agent) on a temp repo | dsh-agent workers need a model; no third-party ACP agent installed | ❌ not verified |

## S7 · CLI (ACP) backend + approval card (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Approval card loop with a cli-acp bot over the real composition root: `session/request_permission` → card → `approval.decide('allow')` → agent receives `allow_once` → reply post, card `allowed`; `reject` → `reject_once`, card `rejected` | `tests/cli-acp/approval-loop.test.ts` #1 (fake ACP agent, Node stdio JSON-RPC) | ✅ |
| F9: cancel the turn while the card is pending → resolver settled `cancelled`, turn `cancelled`, card `cancelled`, approval table empty, system post「已取消」, no reply post (the card transition had no executor before — test went red first, S7-15) | `tests/cli-acp/approval-loop.test.ts` #2 | ✅ |
| "Always allow" writes the allowlist; the next permission is answered without a card | `tests/cli-acp/approval-loop.test.ts` #3 | ✅ |
| `backends/cli-acp`: handshake `initialize` → `authenticate` → `session/load` / `resume` / `new` (fallback to new on a stale id), unknown protocol version → `BackendOpenError('protocol')`, no spawn → `no-factory` | `tests/cli-acp/cli-acp.test.ts`「handshake」×5 | ✅ |
| Three turns on one process; persona at the head of every prompt (R11); memory only when changed; CLI section only with a script path; token env reaches the child; cwd = working dir, else scratch dir (R6); `session/update` → `onProgress` | `tests/cli-acp/cli-acp.test.ts`「conversation」×3 | ✅ |
| Permissions always go to the human: allow / reject / unavailable (→ reject option, F8) / allowlist shortcut / option mapping | `tests/cli-acp/cli-acp.test.ts`「permissions」×6 | ✅ |
| Cancel: acknowledged (`session/cancel` → `stopReason cancelled`, process kept); ignored (dispose ladder after the grace); during a pending permission (agent gets `cancelled`); `BackendSession.cancel(cause)` | `tests/cli-acp/cli-acp.test.ts`「cancel」×4 | ✅ |
| F5 crash → `TurnFailed`, fresh spawn next open; F6a bad frames counted, 10 in a row close; error budget ≥ 5 / min → `TurnFailed` + dispose; empty reply → `TurnFailed` | `tests/cli-acp/cli-acp.test.ts`「failure handling」×4 | ✅ |
| Idle dispose (30 min, postponed while `hasPending`), `dispose()` ladder, `probeReply` in-memory only, workers (own process, dispatch id in env, CLI contract in prompt, cancel), config switch → backend-less bot / `no-factory` | `tests/cli-acp/cli-acp.test.ts`「lifecycle」×5 | ✅ |
| JSON-RPC connection: request / notification / peer request / handler errors vs bad frames / in-flight bound / close semantics / F6a streak (only a handled frame resets) | `tests/cli-acp/jsonrpc.test.ts` ×7 | ✅ |
| `host/cli`: token file 0600 (dir 0700, re-chmod), constant-time compare, loopback only (403 incl. unknown peer), 401 `{ok:false, code:'badToken'}` without the presented value in logs, 405 / 400 / 503 mapping, six anonymous routes, dispatcher over the real app (memory-write idempotent on `opKey`, item-update, worker-done / progress → `UnknownDispatch`, item-ask opens a card, handoff-reply → `NotAddressee`) | `tests/cli-acp/cli-routes.test.ts` ×8 | ✅ |
| `bin/bot-rooms.mjs` end to end through a real local `node:http` server: memory-write / item-update reach the Facade; forged token → exit 1 `badToken` (real token never printed); usage errors exit 2; `--help` exit 0; no token → exit 1 | `tests/cli-acp/cli-routes.test.ts`「bin」×2 | ✅ |
| Real machine: `dsh --profile acp` as the ACP server — handshake (`initialize` → `session/new`) over the real wire; `session/prompt` answered with the agent's `-32603` (no model credentials) → `TurnFailed('ACP prompt failed (-32603): …')`; teardown by stdin EOF, child exit 0 | `docs/verification/smoke-2026-12-11-acp-handshake.txt` | ✅ (handshake + error mapping) |
| Real third-party ACP agent (Claude Code / Codex): three turns, permission card, worker CLI report | none installed locally | ❌ not verified (#8) |

## S8 · Members tab paths + import (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `setDefaultWorkingDir` writes the `rooms` table only (I21); absolute-path check | code; no dedicated 「bots 表无写事件」test | ⚠️ |
| Members tab: room default on top, member rows with own dirs or 「用房间默认」, reveal via `revealPath` (F25), add / remove | F, clicked: room default form, member row 「Alice · 无工作目录 · 移出」, 添加成员 (`smoke-4a`); the row's remove button was squeezed to one glyph per column — fixed (F-6). Reveal, set / clear default, add / remove member not exercised | ⚠️ rendered; actions not clicked |
| Import SOUL / MEMORY / skill (reserved import surface, no templates) | `tests/bots/bots.test.ts` #3 | ✅ |
| `backends/skills-home` skills provider | not implemented | ❌ not done |

## F · Re-verification on the real dsh (2026-12-11, after the fixes)

Setup: isolated profile restarted (`DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open --port 3099`), browser = ego-browser (Chromium) on the printed launch URL. Transcript: `docs/verification/smoke-2026-12-11-f/smoke-http.txt`; screenshots: `verification/smoke-*.png`. Every row below was executed in that session.

| Check | Evidence | Result |
|---|---|---|
| Startup: `plugin.loaded` → `effect.storage {ok:true}` → `app.recovered` → `routes.registered {storage:true, routes:[ping, events, cmd, state, resource, cli/*], cliAcp:true}` | `smoke-http.txt` §0 | ✅ (closes the earlier「`plugin.loaded` not visible」gap through the debug mirror) |
| `/ping` 200 with the cookie, 401 without; `/cli/progress` without token → 401 `badToken`; `/state` lists 2 bots / 3 rooms; `/events` `: connected` + `resync`; combo route serves both client bundles (6.68 MB, 200) | §1–§6 | ✅ |
| `cli.json` 0600 under `~/.dsh/dsh-bot-rooms/`, bot home + six storage record dirs on disk | §7 | ✅ |
| **Regression found**: opening a room with 0 posts blanked the whole panel (React #185) → fixed (F-3) → the same room renders header / empty stream / composer / hint | §8 step 2, `smoke-1b`, `smoke-2b` | ✅ after fix |
| **Regression found**: a post failed at backend open (`cannot get property "skills" without inject`) → fixed (F-4) → `tools.registered ×12` → `skills.mounted` → `backend.open` → `turn.delivered` → `turn.failed` (F1, no model credentials) | §9–§10 | ✅ open path / ❌ happy path |
| Composer: `@Nobody hi` → warn hint + toast `MentionInvalid: @ at 0` (at the time; since C the toast is the localized `error.MentionInvalid` sentence — re-clicked in「终审复验」: `final-5`); `@Al` → completion `@Alice`; `@Alice …` → 「将唤醒：Alice（被 @）」 | `smoke-3a`, `smoke-3b` | ✅ |
| Failed turn: 「回合失败」badge + 重试 on the triggering post (F-5) → click → toast 「已重试该回合」→ the turn is re-delivered and fails again through F1 | `smoke-3c`, §9 | ✅ |
| Room header mode switch 只回被@的 ⇄ 指定成员 (at the time: one member → auto-picked Alice); hint 「无人（只有 @ 才唤醒）」 | `smoke-4b` | ✅ then / ⚠️ since C: the auto-pick violated decision 7 and is removed — with one member the picker still opens (`data-bot-rooms-designated-picker`), closing it without a choice toasts `form.pickDesignated`; re-clicked in「终审复验」(`final-1` … `final-3`) |
| 成员 tab, 「Bot 设置」 editor tab (name / 暂停 / working dirs / home dir / SOUL.md / MEMORY.md / 导入技能) | `smoke-4a`, `smoke-4c` | ✅ rendered (actions not clicked) |
| better-sidebar right column: toolbar lists 「Bot 工单」「成员」; both open as tabs of the same store (no room selected → 「选择左侧房间开始群聊」) | `smoke-5a`, `smoke-5b` | ✅ Q4 |
| Console errors during the whole session (hooked `console.error` / `error` / `unhandledrejection`) | §8 last line: none | ✅ |
| New bot / new room forms, designated-member picker | earlier smoke run of the same day, before the F client fixes (`smoke-1a`, `smoke-2a`, `smoke-2b`); the new-bot form with the backend selector was re-clicked in「终审复验」(`final-14`); the new-room form was not | ⚠️ new-room form not re-run |

## 终审复验 (2026-12-11, after the final host / client review fixes)

前提：终审意见 `docs/ref/review-final-{host,client,other}.json` 已逐条核对（`DECISIONS.md`「终审处理 · V」）。隔离 profile 的 dsh 在**重新构建的 checkout** 上重启（`DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open --port 3099`，后台，日志 `/tmp/dsh-bot-rooms-startup.log`，从启动行解析带 token 的 URL，文档里一律打码），浏览器为 ego-browser。完整记录：`docs/verification/smoke-2026-12-11-v/smoke.txt` + `dsh-startup-and-session.log`；截图 `verification/final-<n>-<what>.png`。下表每一行都是那一次会话里真实执行过的。

| Check | Evidence | Result |
|---|---|---|
| Gate：`pnpm build && pnpm typecheck && pnpm test` | host 331.08 kB / client 179.81 kB；tsc 0 错；**365 pass / 0 fail, 3 consecutive full runs identical**（362 + V-1 的两条执行器用例 + V-10 的 I21 用例；浏览器会话当时跑的是 364 / 364。其间全量连跑暴露并修了 `tests/dispatch` 三处「记录先落、投影晚一拍」的立即读取，V-11；修后 dispatch 套件连跑 8 次、全量连跑 3 次全绿） | ✅ |
| 启动：`plugin.loaded` → `effect.storage {ok:true}` → `app.recovered` → `routes.registered {storage:true, …, cliAcp:true}` | `smoke-2026-12-11-v/dsh-startup-and-session.log` | ✅ |
| 被页面加载的 bundle 就是终审后的构建：combo 路由 200，含 `data-bot-rooms-designated-picker`、`item.resend`、`cli-acp`，不含 `data-bot-rooms-form="item"` | `smoke.txt` §0 | ✅ |
| ① 右栏「Bot 工单」只做概览：主面板与 better-sidebar 两处都是 0 个 input / select / textarea / form / button；行里只有编号、标题、状态徽标、owner、完成标准（工单经保留的 `POST /api/cmd item.create` 造的两条） | `final-9-items-tab-overview-only.png`、`final-12-better-sidebar-items-tab.png` | ✅ |
| ② 「指定成员」必须手选：单成员房间切到该模式仍弹出 `data-bot-rooms-designated-picker`（值为空、聚焦）；不选就关闭 → toast「请手选「指定成员」…」且不发 `room.setReplyMode`；手选 Alice → 房间头「指定成员：Alice」、提示「将唤醒：Alice（没人被 @，由指定成员回）」，`/state` 的房间为 `bot` / Alice | `final-1`、`final-2`、`final-3` | ✅ |
| ③ 发帖 `@`：`@Nobody hi` → 提示「开头的 @ 没有匹配成员，请修正」；发送 → 本地化 toast（C-12），房间仍是 5 帖（拒发）；`@Al` → 补全 `@Alice` → 「将唤醒：Alice（被 @）」；代码块里的 `@` 不按提及唤醒 | `final-4`、`final-5`、`final-6` | ✅ |
| ④ 成员 tab 的工作目录路径：Bot 设置保存 Alice 的工作目录 → 成员行显示自己的路径；设房间默认路径 → tab 顶部显示；清空默认 → 「未设房间默认路径」；添加成员 Acp → 2 个成员。家目录在 `$DSH_HOME/data/dsh-bot-rooms/bots/<id>`（决定 13） | `final-7`、`final-8`、`final-10`、`final-15` | ✅ 路径的「在文件管理器中显示」（reveal）未点 |
| ⑤ 会话页右栏两个 tab：主面板第三栏「Bot 工单 / 成员」；dsh 会话页的 better-sidebar 右栏列出「Bot 工单」「成员」，打开后成为同一 store 的两个 tab | `final-10`、`final-11`、`final-12`、`final-13` | ✅ |
| 后端选择器（C-7）：新建 bot 选「外部 CLI agent（ACP）」→ 出现启动命令 / 参数输入、无命令时「创建」禁用并提示；保存后 bot 的 agent 为 cli-acp | `final-14`、`final-16` | ✅ |
| 真实的 cli-acp spawn（H-12 遗留的那一半）：bot `Acp` = `/Users/<user>/.local/bin/dsh --profile acp`，发 `@Acp …` → dsh 日志 `backend.open {kind:"cli-acp"}` 握手成功 → `turn.delivered` → agent 以 `-32603` 回答（无模型凭据）→ `turn.failed` 映射正确 → 「回合失败」+ 重试；`kill -TERM` dsh → `plugin.unloaded` → `backend.closed {clean:true}`，ACP 子进程 0 个；日志里没有 token 形状的字符串 | `dsh-startup-and-session.log`、`final-16-cli-acp-bot-real-spawn-failed-turn.png` | ✅ 握手 / 投递 / 失败映射 / 拆卸（❌ agent 真正回复、调用随包 CLI：需模型或真实 agent） |
| 复验中发现并修掉：成员行在 680 px 宽的 better-sidebar 里「移出」被推到最右、且落在路径行下方 | `DECISIONS.md` V-2；修前 / 修后量过坐标，`final-13` | ✅ |
| 会话全程挂了 `console.error` / `error` / `unhandledrejection` 钩子 | 无 | ✅ |

仍未在真机出现（都要模型或真实 agent，如实保留）：提问卡 / 审批卡 / worker 卡与它们的按题选择；系统帖上的「重试交接」「重发」按钮；`workerRunning` 灯；better-sidebar tab 内的 toast（右栏没有触发场景）；降级提示；真实模型回复；Claude Code / Codex。

## Not verified on a real machine (summary)

| # | What | Why | How to verify |
|---|---|---|---|
| 1 | What neither the F nor the「终审复验」session clicked: the new-room form after the fixes, item answer / close, reveal, remove member, degrade toast, approval / question / worker cards, the 「重试交接」「重发」 buttons, late `betterSidebar` activation, the toast inside a better-sidebar tab | cards and the two buttons need a model or a worker; the rest is time | same session recipe (`smoke-2026-12-11-v/smoke.txt`), extend the step list |
| 2 | A real model reply through `backends/dsh-agent` | the isolated profile has no model credentials (none were added on purpose) | give the profile a model, post `@Alice hello`, expect a bot reply post and `turn.state = done` |
| 3 | Approval card from a live `approval/request` | needs 2 | run a tool that asks permission, click 允许 / 拒绝 on the card |
| 4 | `bot-rooms.plugin.loaded` in the dsh log | the web profile prints nothing below warning on stdout and no file carried the marker | run with a log level that shows info, or check `routes.registered` |
| 5 | Single-command disk p50 / p99 | not measured | time `rooms.post` over 100 posts with 1 / 3 / 10 audience members |
| 6 | SSE `resync` after the 1024 ring wraps | would need 1025 writes | script 1025 posts, keep one `/events` connection open, expect `event: resync` |
| 7 | Desktop (Electron) profile | not attempted | `dsh-desktop` with the same bundle |
| 8 | Real third-party ACP agent (Claude Code / Codex): three-turn conversation, permission request surfaced as a card and answered by a human, worker reporting `progress` / `worker-done` through the CLI | no ACP agent is installed on this machine; `dsh --profile acp` only proved the handshake and the error mapping (no model credentials) — 「终审复验」repeated that from inside the plugin (spawn with the per-process token path, delivery, `-32603` mapping, teardown on unload), still without a reply | install Claude Code with its ACP mode, create a cli-acp bot (`agent: { kind:'cli-acp', command, args }`), post three `@` turns, trigger a permission-asking command, dispatch one worker and watch `worker-done` |

## 真机验收（登录态）· 2026-12-11

环境：隔离 profile `bot-rooms`，dsh 0.2.3-alpha.4，dsh-better-sidebar 0.34.0-alpha.4；用户在该实例登录 DeepSeek 账号。由主控用 ego-browser 驱动，房间「验收」（成员 Alice、Bob，dsh-agent 后端）。证据：`verification/acceptance-2026-12-11/`。

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| A1 | bot 真实回复 | ✅ | `acc-11-reply.png`；日志 `backend.accountRouteFallback → deepseek-account/deepseek-flash` → `turn.done` |
| A2 | 第二个 bot 回复、补课上下文被注入 | ✅ | `acc-12-bob.png`；日志 `turn.reserved … "bytes":794` |
| A3 | bot 建工单 + 提问卡出现在消息流，右栏纯概览 | ✅ | `acc-13-ask.png`（「Bot 提问 · 今天（推荐）/ 明天 · 提交回答」；右栏「#1 整理验收清单 · 🙋 在消息流作答」） |
| A4 | 回答提问 → 工单联动 → bot 被唤醒并继续 | ✅ | `acc-14-answered.png`；日志 `command.done item.answer → mail.sent → turn.delivered(wake) → item.status needs_you → turn.done` |
| A5 | bot 有真实 shell（挂载宿主默认预设后） | ✅ | `acc-16-shell.png`（`pwd` 实际执行） |
| A6 | @交接：A 回复里 @B → B 被唤醒并应答 | ✅ | `acc-19-handoff.png`；日志 `handoff.woken → handoff.accepted → handoff.reply` |
| A7 | 派 worker：worktree → 干活 → `worker_done` → 回帖 | ✅ | `acc-21-worker2.png`；日志 `dispatch.start → worker.open → accountRouteFallback → worker.done(succeeded) → dispatch.done`；临时仓库内真实 commit `8b56c77` |
| A8 | 补课标签 + 点开看引用历史 | ✅ | `acc-22-catchup.png`（「📖 补课 · 203」→ 弹层显示被引用的两行历史） |
| A9 | 状态灯在失败后随成功恢复 | ✅ | `acc-31-final.png`（三个 bot 均 idle） |
| A10 | 设房间默认路径 | ✅ | 「房间默认路径已保存」 |
| A11 | 审批卡在真机触发 | ⚠️ 未触发 | 该 profile 的权限策略下写 `/tmp`、联网均无需审批（bot 自述「无需审批」）；审批链路仅有单测（`tests/cli-acp/approval-loop.test.ts` 等） |
| A12 | 外部 CLI agent（Claude Code / Codex / `ws acp`）真实对话 | ❌ 未验 | 本机未装前两者；`ws acp` 未纳入测试（用户确认不需要） |

本轮发现并修复（详见 DECISIONS.md「真机验收修复」）：A-1 默认模型路由缺凭据/缺默认选择 → 自动选登录路由；A-2 回合失败原因被笼统文案掩盖 → 透出 `agent/error` 原文；A-3 bot / worker 没有宿主工具（无 shell）→ 挂载默认 agent 预设；A-4 worker 路径同样的模型问题；A-5 派工文案把 worker 指向主检出；A-6 缺「补课」标签；A-7 状态灯失败后不复位。

已知：`tests/app/final-review.test.ts` 的「F32 owner-left」用例在全量并发下偶发失败（单跑 3/3、全量 2/2 通过），时序敏感，未定位。

## 外部 agent 真机验收（ccb-dev / ws）· 2026-12-12

环境：隔离 profile `bot-rooms`，dsh 0.2.3-alpha.4，dsh-better-sidebar 0.34.0-alpha.4；`pnpm build` 后按通用规则重启（`DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open --port 3099`，日志 `/tmp/dsh-bot-rooms-startup.log`；本会话全程的打码副本 `docs/verification/ext-agents-2026-12-12/dsh-startup-and-session.log`）。启动日志：`plugin.loaded → effect.storage {ok:true} → effect.beforeCliRoutes → effect.routes → app.recovered → routes.registered {storage:true, routes:[ping,events,cmd,state,resource,cli/*], cliAcp:true, claudeStreamJson:true}`。真实 CLI：`ccb-dev` 2.7.1（Claude Code，配置目录 `~/.ccb-dev`，已有登录）、`ws` 0.0.0--202611270913（`ws acp`）。浏览器：ego-browser，面板「机器人房间」。截图：`verification/acceptance-2026-12-11/ext-*.png`。日志里的 token 形状字符串：0（启动 URL 行的 `token=` 已打码；回合结束后 `/tmp` 无残留的 mcp-config；无 ccb-dev / ws 子进程残留）。

| # | 验收项 | 结果 | 耗时 / 日志 | 证据 |
|---|---|---|---|---|
| ① | 「＋ 新建」bot 表单的 agent 选择器四项并列：`dsh-agent`「DSH 自带 agent」/ `claude-code`「Claude Code（本地 claude CLI，stream-json）」/ `ccb-dev`「CCB Dev（本地 ccb-dev CLI，stream-json）」/ `cli-acp`「ACP CLI（外部 CLI agent）」；选 Claude Code → 说明「Claude Code：本地 claude CLI，stream-json」+ 预填命令 `claude`；选 CCB Dev → 说明「CCB Dev：本地 ccb-dev CLI，stream-json」+ 预填命令 `ccb-dev` | ✅ | — | `ext-1a`（默认）、`ext-1b`（Claude Code）、`ext-1c`（CCB Dev）、`ext-1d`（四项展开） |
| ② | 建 bot `CCB`（CCB Dev，命令 `ccb-dev`，SOUL「你是 CCB，回答简短。」）、`Ws`（ACP CLI，命令 `ws`，args 一行 `acp`，SOUL「你是 Ws，回答简短。」）；建房间「外部 agent 验收」，成员 CCB + Ws，模式「只回被@的」；bot 列表带种类标签「CCB Dev」「ACP CLI」 | ✅ | bot 137 ms / 130 ms，房间 130 ms；toast「已创建 Bot CCB」「已创建 Bot Ws」「已创建房间 外部 agent 验收」「人设已保存」×2 | `ext-2a`–`ext-2g` |
| ③ | `@CCB` 自我介绍并说出它是哪个 CLI → 真实回复「我是 CCB，一个在机器人房间里协助处理软件工程任务的编码助手，通过 Claude Code CLI（命令行程序）运行。」 | ✅ | 04:08:08 发 → 04:08:13 回（≈5 s）；`turn.reserved → post.accepted → backend.open {kind:"ccb-dev"} ×2 → turn.delivered → backend.spawn {kind:"ccb-dev", resumed:false} → backend.result {subtype:"success", isError:false, numTurns:1} → turn.done` | `ext-3-ccb-intro-reply.png` |
| ④ | `@CCB 我上一句问你的是什么？` → 回复原样复述上一句 → `--resume` 续聊成立 | ✅ | ≈6.5 s；`backend.spawn {kind:"ccb-dev", resumed:true}`（本轮不再 `backend.open`）；回复「你上一句问的是：“@CCB 请用一句话自我介绍，并说出你是通过哪个 CLI（命令行程序）在运行的。”」 | `ext-4-ccb-resume-second-turn.png` |
| ⑤ | `@Ws` 同样两句 → ws acp 经 ACP 真实回复与续聊 | ❌ 本机 ws 无法出回合 | 握手到 `authenticate` 即失败：ws 的 `authMethods` 为 `[{id:'workspace-login', …}]`（无 `type`，ACP 1.4 视为 agent 方法），适配器发 `authenticate {methodId:"workspace-login"}`，ws 回 `-32603 "Internal error"` + `data.details:"Authentication not implemented"`；`ws providers list` = 0 credentials。日志：`backend.closed {clean:true}` → `backend.failed {reason:"BackendOpenError(config): authenticate: agent error -32603: … (Authentication not implemented)"}`（S3-5 把 ws 自己的解释带了出来）。房间：Ws 的回合失败 + 重试按钮，Ws 灯 `error`。与 `DECISIONS.md` S3-6 的两条环境限制一致（未登录；MIDEA 构建的模型白名单要走内网）——登录需要用户的凭据，本轮不代做 | `ext-5a-ws-intro.png` |
| ⑥ | `@CCB` 让它在回复里 `@Ws` 交接 → Ws 应答 | ⚠️ 交接成立，Ws 应答 ❌（同 ⑤） | CCB 回复「@Ws 请交接：请报一下自己的名字。…」（≈8 s）；`turn.reserved {trigger:"handoff"} → handoff.woken {to:[Ws]}` → 系统帖「已交接给 Ws」→ Ws 的交接回合以 ⑤ 同一原因失败。注意：我这条消息里直接写了 `@Ws`，所以 Ws 还被 @ 本身唤醒了一次并先失败（开头 @ 的规则如此，非缺陷） | `ext-6-ccb-handoff-to-ws.png` |
| ⑦ | 提问卡：`@CCB 请用你的提问工具问我一个问题：今天还是明天？只要这两个选项。` → 房间出现提问卡 → 点「今天」→ 提交 → CCB 收到答案并继续 | ✅ | 卡 ≈5.5 s：`backend.prompt {toolName:"AskUserQuestion", question:true}`；卡 `data-bot-rooms-question-kind="turn"`，header「时间选择」，选项「今天 — 选择今天」「明天 — 选择明天」，未选时「提交回答」禁用 + 「每道题都选至少一项后才能提交」；点「今天」→ 提交（卡离开 open 528 ms）→ `command.done {type:"item.answer"}` → 卡 `answered` 显示「今天」→ ≈4.5 s 回复「已用提问工具问了你…你的回答是：**今天**。」；`backend.result {numTurns:2}`；期间 CCB 灯 `waiting` | `ext-7a`（open）、`ext-7b`（picked）、`ext-7c`（answered + 回复） |
| ⑧a | default 权限下需要批准的操作：`@CCB 请用 Write 工具新建 /tmp/ext-acceptance-approval/allow.txt 写入一行 hello` → 审批卡 → 点「允许」→ 完成 | ✅ | 卡 ≈4.3 s：`backend.prompt {toolName:"Write", question:false}`；卡「审批请求 · Write · file_path: /tmp/ext-acceptance-approval/allow.txt · 允许 / 拒绝 / 总是允许此工具」，点允许时磁盘上还没有文件；点「允许」（161 ms）→ `command.done {type:"approval.decide"}` → 卡 `allowed` → ≈3.9 s 回复「已完成」；磁盘 `allow.txt` = `hello\n`。default 模式确实把工作目录之外的 Write 判为 ask 并把请求送达了房间（没有被直接放行，也没有不问就拒） | `ext-8a`（pending）、`ext-8b`（allowed + 回复） |
| ⑧b | 再来一次点「拒绝」→ 它收到拒绝并说明 | ✅ | 第二张卡 ≈5.3 s（`Write /tmp/ext-acceptance-approval/reject.txt`）；点「拒绝」→ 卡 `rejected` → ≈3.8 s 回复「未完成：写入 …/reject.txt 的请求被你拒绝了，文件没有创建。」；磁盘上 `reject.txt` 不存在（ENOENT） | `ext-8c`（第二张 pending）、`ext-8d`（rejected + 回复） |
| ⑨ | bot 失败时系统帖显示真实原因 | ✅ | ⑤ / ⑥ 的三次失败各一张系统帖，原文：「Ws 回合失败：backend open failed: BackendOpenError: BackendOpenError(config): authenticate: agent error -32603: JsonRpcError(-32603): Internal error (Authentication not implemented)」；失败的人帖带「回合失败」+「重试」 | `ext-9-system-post-real-reason.png` |

本轮修掉的：新建 bot 表单被选择器撑破——I1 之后每个选项的文字变长（「Claude Code（本地 claude CLI，stream-json）」），`<select>` 的固有宽度把表单推到 297 px、超出 250 px 的左栏，表单被裁掉右侧且左栏出现横向滚动（`.br-rail` 的 `overflow-y:auto` 连带 `overflow-x`）。`client/styles.css` 加三条规则：`.br-agent select { min-width:0; max-width:100% }`、`.br-sec h4 { flex-wrap:wrap }`、`.br-sec h4 .br-form { flex:1 1 100%; min-width:0 }`——表单落到「Bots」标题下一行、宽 201 px，`scrollWidth` 241 ≤ 250，无横向滚动（量过修前 / 修后坐标）。

本轮真机共 6 次真实 ccb-dev 回合（③ ④ ⑥ ⑦ ⑧a ⑧b），全部 `subtype:"success"`、`isError:false`；每回合一个子进程，第 2 次起 `resumed:true`。

未验 / 边界：`ws acp` 的回合与续聊（⑤，环境：未登录 + 内网模型白名单，见上）；`claude-code` kind 的真实 `claude`（本机未装，与 ccb-dev 共用同一后端）；「总是允许此工具」未在真机点过；多题 / 多选提问卡只在 S2 验过，本轮未重做。留在隔离 profile 里的测试数据：bot `CCB`、`Ws`，房间「外部 agent 验收」（13 帖），`/tmp/ext-acceptance-approval/` 已随清理删除。

全量：`pnpm build` 0 错、`pnpm typecheck` 0 错、`pnpm test` 445 / 445（443 pass + 2 skip：`tests/real/ws-acp.test.ts` 的两条环境 skip，原因同 ⑤）。

## S6 复验：审查修复 · 外部 agent（2026-12-12）

环境：同上一节（隔离 profile `bot-rooms`，dsh 0.2.3-alpha.4，ego-browser）。`pnpm build` 后重启隔离实例，启动日志 `plugin.loaded → … → routes.registered {…, claudeStreamJson:true}`；本会话打码日志 `docs/verification/s6-2026-12-12/dsh-startup-and-session.log`（≥ 32 位的 base64 / hex 串 0 个）。截图 `verification/acceptance-2026-12-11/ext-10*` / `ext-11*`。复验只覆盖本轮改动影响的项；③④⑦⑧ 等未受影响的项沿用上一节的结果。

| # | 验收项 | 结果 | 耗时 / 日志 | 证据 |
|---|---|---|---|---|
| ① | 编辑器 CCB（CCB Dev）的 args 框下有一行拒绝清单；左栏不被撑宽 | ✅ | 提示文字「Claude Code / CCB Dev 拒绝这些参数（它们会让 CLI 绕过房间的审批卡 / 提问卡）：--dangerously-skip-permissions, …」；`.br-form` 201 px、`.br-rail` `scrollWidth` 241 = `clientWidth`；ACP CLI 的 bot（Ws）编辑器没有这行 | `ext-10b`、`ext-10c`（新建表单，选 CCB Dev，预填 `ccb-dev`） |
| ② | 在 args 里写 `--dangerously-skip-permissions` 后「保存资料」→ 被拒绝，bot 不变 | ✅ | toast「请求被拒绝：agent kind 'ccb-dev' does not take --dangerously-skip-permissions: it would bypass the room's approval cards (refused: …)」；换到 Ws 再切回 CCB，args 仍为空 | `ext-10a` |
| ③ | 审批卡的「总是允许此工具」现在是真的：`@CCB 请用 Write 工具新建 /tmp/s6-acceptance/allow-always.txt …` → 卡 → 勾「总是允许此工具」+「允许」→ 文件写出 + 回复 | ✅ | 卡 ≈3.9 s（`backend.prompt {toolName:"Write", question:false}`），点允许时磁盘上还没有文件；勾选 + 允许 → `command.done {type:"approval.decide"}` → 卡 `allowed` → ≈3.4 s 回复「已完成：/tmp/s6-acceptance/allow-always.txt 已新建并写入一行 hello。」；磁盘 `allow-always.txt` = `hello\n`；`backend.result {subtype:"success"}` | `ext-11a`（卡 + 复选框）、`ext-11b` |
| ④ | 第二次同类请求不再出卡：`@CCB 再用 Write 工具新建 /tmp/s6-acceptance/allow-second.txt …` → 直接完成 | ✅ | 无新卡；日志 `backend.promptAllowedByAllowlist {"toolName":"Write"}` → `backend.result {subtype:"success", numTurns:2}`；≈12 s 回复「已完成…second。」；磁盘 `allow-second.txt` = `second\n` | `ext-11c` |
| ⑤ | allowlist 只放行被勾选的那个工具：`@CCB 请用 Edit 工具把 …/allow-second.txt 里的 second 改成 edited` → CCB 先要 `Read` → 仍然出卡 → 拒绝 → 不改 | ✅ | 卡 ≈5.8 s「Write 之外的 Read · file_path: /tmp/s6-acceptance/allow-second.txt」；点「拒绝」→ 卡 `rejected` → 回复「未完成：Edit 前需要先读取该文件，但我对 … 的读取请求被你拒绝了，所以没有进行修改。」；文件仍是 `second\n` | `ext-11d`、`ext-11e` |

本轮真机共 3 次真实 ccb-dev 回合（③④⑤），全部 `subtype:"success"`，每回合一个子进程、`resumed:true`。

留在隔离 profile 里的测试数据：bot `CCB` 的 allowlist 现在含 `Write`（③ 勾选的结果，`~/.dsh/data/dsh_bot_rooms/` 的 `allowlist` 表）；房间「外部 agent 验收」28 帖（S4 结束时 20 帖 + 本轮 8 帖）。`/tmp/s6-acceptance/` 已删除。实例仍在 3099 运行，无 ccb-dev / ws 子进程残留。

未验 / 边界：`kill -9` 残留目录的清理只在单测里验（真机不杀 host）；成功正文 / 提问卡里出现 token 的情形只有假 CLI 用例（真实 agent 不会打印 token）；多题 / 多选提问卡本轮未重做；ws 的回合与 `claude` 官方 CLI 仍未验（原因同上一节）。

全量：`pnpm build` 0 错、`pnpm typecheck` 0 错、`pnpm test` 460 条（458 pass + 2 skip：`tests/real/ws-acp.test.ts` 的环境 skip）。注意：`tests/real/ccb-dev.test.ts` 的「SOUL 以 MARLO 结尾」用例依赖真实模型服从人设，全量那一次三次都没 obey、单跑一次即过——见 `DECISIONS.md` S6 的说明。
