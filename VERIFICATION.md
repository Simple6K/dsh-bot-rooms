# VERIFICATION

> Screenshots and raw session logs referenced below are not published: they show the desktop UI of the machine the acceptance ran on. The text record is complete on its own.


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

## I · 真实 ccb-dev 的 worker 回合（2026-12-12，`tests/real/ccb-dev.test.ts`，不经 dsh）

探针（真实 ccb-dev 2.7.1，`--print --output-format stream-json --verbose --input-format stream-json --append-system-prompt <worker 提示>`，stdin 一条 user message，**不加** `--mcp-config` / `--permission-prompt-tool`，不传任何权限旗标）：

| 探针 | 结果 |
|---|---|
| /tmp 新建的 git 仓库（只有 init 提交），任务「新建 notes/worker.txt 写入 ok 并 git commit」 | `exit 0`，`result {subtype:"success", is_error:false, permission_denials:[…10 条]}`：`Write` 两次、`mkdir` / `printf` / `touch` / `git hash-object -w` 全部被拒（模型自己换了七种写法），没有文件、没有提交；回复「BLOCKED — could not complete the task…」。default 模式下 CLI 把写操作判为 ask，print 模式无人应答即拒绝——这是 CLI 的行为，与设计一致（worker 的 ask 不进房间） |
| 同一仓库加上 `.claude/settings.json` = `{"permissions":{"allow":["Write","Edit","Bash"]}}` 并提交，在 `git worktree add` 出来的 worktree 里跑同一任务 | `init permissionMode=default`；`Write notes/worker.txt` → `Bash git add … && git commit …` → 回复「DONE」；`result {subtype:"success", is_error:false, permission_denials:[]}`；worktree 里 `git log` 多一个提交、`notes/worker.txt` = `ok\n` |

用例（每次 `pnpm test` 真实执行，单回合 ≤ 180 s）：三次运行分别 15.7 s / 24.0 s / 27.3 s，全部通过——

- argv：cwd = worktree；`--print --output-format stream-json --verbose --input-format stream-json --append-system-prompt <人设>`；无 `--resume` / `--mcp-config` / `--permission-prompt-tool` / `--permission-mode` / `--allowedTools`；人设以 `You are "Marlo"` 开头、含「cannot ask the human anything」、不含任务文本；token 只在 env、不在 argv。
- 进度（已打码，一次运行）：`["I'll create the file and commit it in the worktree.\ntool: Write · …/bot-rooms-disp_real_worker/notes/worker.txt", "tool: Bash · git add notes/worker.txt && git commit -m \"Add notes/worker.txt\" && git status", "Succeeded. I created notes/worker.txt … Nothing remains."]`—— narration + tool_use 合并为一步、间隔后的下一步、结尾 narration；每步 ≤ 600 字符、无双向控制符。
- 状态：`{"kind":"idle"}`（`result` 正常结束；本用例里 worker 没有 CLI 可调，所以没有 `worker_done`，host/dispatch 会按 F14 处理——这正是真机验收要补的那一段）。
- 磁盘：`notes/worker.txt` 存在且为 `ok`；worktree `git log --oneline` 两行（init + 「Add notes/worker.txt」）；分支指向同一提交；`git status --porcelain` 为空。
- 收尾：`backend.dispose()` 后无 ccb-dev 子进程残留；测试结束时仓库与 worktree 目录已删；测试日志里 token 形状的串为 0。

未验（留给真机验收，REPORT 未验证项 #13）：真实 dsh 上 `worker_done` 经随包 CLI 回到 host 的完整往返（派工 → 进度卡 → `bot-rooms worker-done` → 派工单 `succeeded` / 卡 `done`）；真实 `claude` 的 worker。

全量：`pnpm build` 0 错、`pnpm typecheck` 0 错、`pnpm test` 473 条（471 pass + 2 skip：`tests/real/ws-acp.test.ts` 的环境 skip）。本轮人设用例的 SOUL 换成了更硬的指令（见 `DECISIONS.md` I-9），全量那一次一次即过。

## ccb-dev worker 真机验收（2026-12-12，隔离 profile `bot-rooms`，端口 3099，真实 ccb-dev 2.7.1）

目的：补上一节留下的那一段——真实 dsh 上 `worker_done` 经随包 CLI 回到 host 的完整往返（REPORT 未验证项 #13），以及取消与失败两条路径。环境：`pkill` 旧实例后 `DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open --port 3099` 重启（每次改完 bundle 都重启一次，共 4 次，`bot-rooms.routes.registered` 每次 9 行启动日志）；仓库 `/tmp/bot-rooms-worker-repo`（`git init -b main` + 一个初始提交：`README.md` 与 **`.claude/settings.json` = `{"permissions":{"allow":["Write","Edit","Bash"]}}`**——CLI 自己的项目配置，插件仍一个旗标都不传；没有它 default 模式下 worker 的每次写都被 CLI 拒绝，见上一节探针）；bot `CCB`（已存在，kind `ccb-dev`）在编辑页把工作目录设为该仓库；新房间「worker 验收」（成员 CCB，只回被 @ 的）。截图 `verification/acceptance-2026-12-11/wrk-*.png`。

| 步骤 | 做了什么 | 结果 |
|---|---|---|
| ③ 派工 → 进度卡 → 提交 → `worker-done` → 结算 → CCB 回帖 | 发帖「@CCB 请派一个 worker，在仓库里新建 notes/worker-acceptance.md 写入一行 worker ok 并 git commit。只派发，不要自己动手；worker 回报后告诉我 commit 号。」 | ✅ 全链真实跑通。CCB 读了两遍随包 CLI（`Grep` / `Read` 插件目录 → 两张审批卡，人点「允许」——bot 回合的 ask 进房间）后调用 `bot-rooms dispatch`，回帖「Worker 已派发（dispatch disp_88ff851ba0aa，在独立 worktree 分支 bot-rooms/disp_88ff851ba0aa 上运行），我没有自己动手」；进度卡「Worker 进度 · Running」出现，两步：`tool: Write · …/bot-rooms-disp_88ff851ba0aa/notes/worker-acceptance.md`、`tool: Bash · git add … && git commit … && git rev-parse HEAD …`；worker 在 worktree 里调 `bot-rooms worker-done` → 日志 `dispatch.done {state:"succeeded"}` → 卡「Done」（`wrk-1-worker-card.png`）。仓库：`git log main..bot-rooms/disp_88ff851ba0aa` = `8a3b970 add worker acceptance note`，`git show <branch>:notes/worker-acceptance.md` = `worker ok`；主检出 `git status` 只有未跟踪的 `.agents/`（worktree 目录本身），`notes/` 不在 main 上，main 仍 `35339a5`；无 ccb-dev 子进程残留 |
| ③' 关联工单的往返（「worker 回报后告诉我 commit 号」） | 没有工单关联的派工不会唤醒 bot（设计如此，ADR-8）。建工单 #3「worker 验收：写入并提交 notes/worker-acceptance-3.md」（owner CCB）→ CCB 被唤醒（正文带 item id，SW-12）→ 派工带 `--item-id` | ✅ `dispatch.start` → `worker.open` → 6 步进度（含一条真实的 `tool error: … cat: illegal option -- A`，worker 自己换命令继续）→ `dispatch.done {state:"succeeded"}` → 第二次唤醒（工单的 commented 事件）→ CCB 14:05:40 回帖：「第三个任务已有正式回报：commit 号是 `1e52074839f40bc024d4c8629c78aef901fa224f`（分支 bot-rooms/disp_7f5d9a882655）… 工作项 item_d5f832ca4fc9 已标为 done」（`wrk-2-item-worker-done-reply.png`）。记录 `reason` = worker-done 的正文；`git show <branch>:notes/worker-acceptance-3.md` = `worker ok`；工单 `done` |
| ⑤ 取消 | 发帖让 CCB 派一个「循环 sleep 共 3 分钟」的 worker；卡出现步骤后点卡上的「取消派工」 | ✅ 结算正确：记录 `failed` / `cancelled by the human: cancelled from the worker card`，卡「Terminated」，按钮消失，日志 `dispatch.settled` 一次；点之前 `ps` 能看到 worker 的进程树（`bun dev.ts --print …` → 运行时 → `zsh -c …` → `sleep 30`），点之后 ccb-dev 的两个进程都没了。⚠️ **worker 的 Bash 工具起的子 shell 没跟着死**：`/bin/zsh -c … sleep 30` 被重新挂到 launchd（ppid 1）跑完自己的 3 分钟才退——ccb-dev 收到 SIGTERM 退出时不收自己的工具子进程，而插件的拆卸只能经 seam `terminate()` 打到 CLI 本体（`SubprocessHandleLike` 没有 pid / 进程组）。见「已知问题」（`wrk-3-long-worker-running.png`、`wrk-4-long-worker-cancelled.png`） |
| ⑥ 失败路径 | 建工单 #4「worker 验收（必然失败）：把一行 worker ok 写入只读位置 /System/Library/Application Support/bot-rooms/notes.txt 并提交」→ CCB 派工（加了「不用 sudo、不改权限、失败不补救」的约束） | ✅ 卡「Failed」带 4 步进度（`写入失败：目标目录不存在…`），worker 以 `--outcome failed` 回报：记录 `failed`，`reason` = 「失败的步骤和原始报错：(1) 写入 notes.txt 失败 … no such file or directory … (2) git 提交未执行 …」；工单事件唤醒 CCB → 回帖「“必然失败”这项如预期失败了：worker disp_354c0db372f4 以 failed 回报，原因是无法写入 …，提交未执行」（`wrk-5-failed-worker-card.png`、`wrk-6-failed-worker-ccb-explains.png`）；分支停在初始提交 |

真机暴露并修掉的问题（细节在 `DECISIONS.md` SW-10…SW-13）：

1. **外部 CLI bot 派不了工**：第一次 ③ 之前 CCB 根本没有派工手段（随包 CLI 没有 `dispatch` 动词）。补了第七个动词 `dispatch --bot-id --room-id --task [--repo] [--item-id]`（`CLI_VERBS` 契约变更已登记）。上面四行都是补完之后重跑的结果。
2. **`--room-id` 到不了 body**：第一次重跑时真实 ccb-dev 自己读 CLI 源码后报告「`--room-id` 这个 flag 在 CLI 的参数映射表里漏了，得写成 `--roomId=` 才生效」——`KEYS` 漏了 `'room-id'`，已补，bin 端到端用例改用文档写法。
3. **工单唤醒正文没有 item id**：「通知里没有给出 ID，CLI 也没有查询动词」→ 派工带不上 `--item-id`，worker 回报后 bot 不会被唤醒。唤醒正文现在带 ` (item id: "…")`。
4. **没有人工取消**：验收 ⑤ 之前人无法结束一个派工。加了 `dispatch.cancel` 命令 + 卡上「取消派工」。

其它观察（未改代码）：bot 回合里 CCB 读插件目录要过审批卡（`Read` / `Grep` 工作目录之外）——default 权限 + 提问通道的正常行为；CCB 把「卡上显示 Done」误读成「回报还没到」（卡的徽标是英文 `Done` / `Failed` / `Terminated`，没有中文）；worker 调 `worker-done` 之后再说的两行进度被 sink 拒绝（`worker.progressDropped … AlreadyReported`，只记日志，预期行为）；被取消的派工 CCB 说「还没收到 worker-done」——正确（取消不回报）。`/private/tmp/...` 作为 `--repo` 被 `NotYourRepo` 拒绝是正确的（必须与 bot 资料里的写法一致），CCB 自己换回 `/tmp/...`。

留在隔离 profile 里的数据：房间「worker 验收」19 帖、3 张工单（#2、#4 done，#1 planned——它是在唤醒正文带 id 之前建的，CCB 没能关联）；bot `CCB` 的工作目录 = `/tmp/bot-rooms-worker-repo`；仓库与它的 4 个 worktree 已在收尾时删除；实例仍在 3099 运行，无 ccb-dev 子进程残留。

未验 / 边界：真实 `claude` CLI 仍未装（`claude-code` kind 只以 ccb-dev 代验）；worker 的子进程树不随 CLI 一起死（上面 ⑤ 的 ⚠️）；`cli-acp` bot 经 `dispatch` 动词派工只有假 ACP 用例（`tests/dispatch/worker-flow.test.ts`），真机未点。

全量：`pnpm build` 0 错、`pnpm typecheck` 0 错、`pnpm test` 479 条（477 pass + 2 skip：`tests/real/ws-acp.test.ts` 的环境 skip）；真实 ccb-dev 用例 5 / 5 真实执行。本轮新增 6 条（stream-json ×4：F12 不报 / cancel 等子进程 / token 脱敏 / 用户旗标 + dispose 窗口，合并为 4 个 `it`；dispatch ×2：经真组合根的 F12、人工取消；cli-routes ×1：`dispatch` 动词）。测试日志里 token 形状的串为 0。

## 桌面客户端验收（用户亲自操作）· 2026-12-14

环境：桌面客户端 profile `desktop`（插件 link 到仓库），用户 11:34 重启后首次加载；代码为主分支 `f0a097b`（成员页控件为 `1b60ae5`）。真实 ccb-dev 2.7.1；bot `ccb-v2`、`CCB`（均为 ccb-dev）；房间「测试」（只回被@的）。依据：该房间帖子表的只读回看（`~/.dsh/storages/dsh_bot_rooms`）+ 用户结论「验收通过」。

| 项 | 结果 | 证据 |
|---|---|---|
| 插件在桌面客户端加载 | ✅ | 重启后 CLI token 文件生成、房间与 bot 可建 |
| 引用回复 | ✅ | 用户确认「引用是ok的」（`DECISIONS.md` Q） |
| 不下发 → 用 CLI 本地配置 | ✅ 与设计一致（验收中曾被当成问题） | 11:49 两成员均「不下发」，ccb-v2 读 `~/.claude/settings.json` 等出 5 张审批卡：本地 `defaultMode` 是 default（`DECISIONS.md` U-5） |
| 房间级 `bypassPermissions` 到达真实 CLI | ✅ | 13:35 ccb-v2 调 WebSearch 无卡；13:36 自述「实际生效的是 bypassPermissions」；同房间的 CCB（不下发）自述 default |
| 房间级 `plan` 到达真实 CLI | ✅ | 13:40 成员页选 plan 后，ccb-v2 自述「当前处于计划模式」，只读搜索照做、无卡 |
| 成员页「房间权限」直接列权限模式 | ✅ | 用户确认；`1b60ae5`，独立核对 PASS |

未见 / 未验：worker 审批卡在真实客户端的往返（本次没有派工）；「指定成员」模式下的引用；bot 级权限设置在真实客户端（本次用的是房间级）。

附：验收期间发现隔离 profile 与桌面客户端**共用同一份存储**（桌面端建的房间出现在隔离实例的表里）；隔离实例已关闭，桌面客户端是唯一写入方。

## dsh 0.3.0-rc.1 · 一次性环境实跑（2026-12-14）

目的：用户升级 dsh 后确认插件在新运行时可用，且**不碰用户现有的任何数据**。方式：用新应用自带的 CLI（直接从挂载的 DMG 运行，未安装），`DSH_HOME=/tmp/dsh-03-home` 指向一次性目录，profile `br03` 由 web 模板生成（`--from-default-profile web`），装 `dsh-better-sidebar@0.34.1` 与本仓库的 `link:`。此时 `package.json` 的 `engines.dsh` 还是旧范围 `>=0.2.2-rc.3 <0.3.0`——安装未被拒，印证 V-2 的算法结论。真实 ccb-dev 2.7.1。

| 步骤 | 结果 |
|---|---|
| `dsh plugin add` 两个包 | ✅（pnpm 只提示 link 的包解析不到 peer，属预期） |
| 启动（`--no-open --port 3098`） | ✅ `bot-rooms.plugin.loaded` → `effect.storage ok` → `routes.registered`（cliAcp、claudeStreamJson 均 true）→ `dsh web:`；日志无 error / incompatible |
| 浏览器打开 | ✅ 页面标题变为「DeepSeek Harness」；入口在全局面板，侧栏默认收起；首启弹窗点「继续」 |
| 面板 | ✅ `[data-bot-rooms-shell]` 渲染，两个 tab（Bot 工单 / 成员） |
| API：ping / bot.create（ccb-dev）/ room.create | ✅ 均 200 |
| 回合：`@ccb-t Reply with exactly: PONG` | ✅ audience 1，回复「PONG」，turn `done` |
| 引用回合：不打 @、`replyToPostId` 指向上一条回复 | ✅ audience 1，回复「PONG」（答的是被引用的那个词）；帖子上带 `replyTo` 摘要 |
| 截图 | `/tmp/dsh03-panel.png`、`/tmp/dsh03-room.png`（三栏布局正常；「开始使用」登录框是 dsh 自己的首启提示） |

测试后一次性实例已停止。静态结论（包版本、源码差异、semver 实算）见 `DECISIONS.md` V。

## 删除房间 / 删除 bot · 待用户在真实客户端验证（2026-12-14）

设计 `docs/arch/002-delete-bots-and-rooms.md`，决定与审查处理见 `DECISIONS.md` D。**界面这一半（S8）还没有在真实客户端上看过**；主机侧由自动化覆盖。请在桌面客户端里按下表走一遍。

### 自动化覆盖了什么

| 组 | 文件 | 条数 | 覆盖 |
|---|---|---|---|
| 帖子块 | `tests/storage/posts-chunks.test.ts` | 1（design 002 S1） | `deleteRoom` 删掉房间全部块与索引，别的房间不动，无块返回 0 |
| turns | `tests/turns/remove-room-bot.test.ts` | 10 | `cancelRoom` / `cancelBot` 结束投递中与排队中的回合、槽位与名额归还、settle 幂等、开会话途中被取消的回合不运行、审批卡与提问卡关闭、`purgeOrphans` 只删集合外房间、`forgetBot`、`approval.forgetBot`；审查修复：适配器在 abort 后仍未退出时下一条回合等它退出再投递、已删 bot 的回合不可重试 |
| dispatch | `tests/dispatch/remove-room-bot.test.ts` | 5 | `cancelRoom` / `cancelBot` 走取消路径（卡 terminated、worker 取消）、`purgeOrphans` 释放 worker / 预算 / 审批、迟到回调 no-op；审查修复：`git worktree add` 期间房间或 bot 被删则不开 worker、不建记录、worktree 回收；worker 卡被闸门吞掉时 fail-open |
| items / handoff | `tests/items/purge-orphans.test.ts`、`tests/handoff/purge-orphans.test.ts` | 1 + 1 | 只删集合外房间的工单 / 邮件，pump 不再为它们唤醒 |
| backends | `tests/cli-acp/cli-acp.test.ts`、`tests/backends/claude-stream-json.test.ts`、`tests/backends/dsh-agent-dispose-bot.test.ts`、`tests/backends/forget-bot.test.ts` | 3 + 2 + 3 + 3 | 三个适配器的 `disposeBot`（进程 / agent / token / 在途回合），注册表 `forgetBot` 逐适配器调用并删 backends 行，抛错只记日志 |
| 组合根 | `tests/app/remove-room-bot.test.ts` | 15 | `rooms.remove` 五张表与索引、运行中的回合与 worker、闸门、`bots.remove`（BotInRoom 带房间名、家目录与历史帖保留）、启动清孤儿与其失败隔离、`posts.removeRoom` 计数；审查修复：R3–R5 失败时索引仍忘掉房间、清孤儿按实时表判断、成员写入与删 bot 的竞态不出幽灵成员、孤儿 bot 的回合在启动时结算 |
| 协议 / API | `tests/protocol/commands-dto.test.ts`、`tests/protocol/events.test.ts`、`tests/client-infra/subscribe.test.ts`、`tests/api/remove.test.ts`、`tests/bots/bots.test.ts` | 1 + 1 + 1 + 2 + 1 | 两条命令的 DTO、`removed` 可选字段与旧事件兼容、删除事件对所有 kind 带 `removed:true`、幂等重放与 404 / 409、BotInRoom 消息带房间名 |
| 客户端 | `tests/client-infra/store-remove.test.ts`、`store-controller.test.ts`、`remove.test.ts`、`locale.test.ts`、`refusal.test.ts` | 8 + 2 + 2 + 2 + 1 | reducer 对 `removed` 的丢弃与不标脏、快照兜底、controller 把 NotFound 当已删且不重试、迟到的 `/resource` 页面不复活已删记录、`runRemove` 的 toast、zh / en 文案、BotInRoom 房间名解析 |

合计约 75 条，都走真实组合根或存储替身；关键实现做过变异验证（改坏即有用例失败）。全量：`npm run typecheck` 0 错；非真实全量 626 / 626，约 9.3 s（含独立核对后补的两条：删房间撞上「正在启动 worker」、删房间撞上「正在打开会话」，见 `DECISIONS.md` D.5）。

### 请在真实客户端验证（设计第 7 节的 8 步）

| 步 | 操作 | 应看到 |
|---|---|---|
| 1 🖱️ | 鼠标悬停左栏一个房间行；再用 Tab 把焦点移到某个房间行 | 行右侧出现带垃圾桶图标的删除按钮（键盘 focus 时也出现，未读小点右移让位） |
| 2 🔴 | 点垃圾桶 | 确认层出现：标题、一句后果说明（帖子 / 回合 / 工单全删，不可恢复）、红色「删除」与「取消」；焦点在「取消」上。按 Esc 关闭；点遮罩空白处后按 Esc 仍能关闭；Tab 只在两个按钮间循环；关闭后焦点回到刚才的房间行 |
| 3 🧭 | 先选中一个房间，在输入框打几个字（不发送），然后按第 2 步删除**当前房间**，点「删除」 | 房间从左栏消失；中栏回到「选择左侧房间」；输入框草稿消失；出现成功 toast（带房间名）。刷新页面后房间不再出现 |
| 4 🛑 | 两个房间 A、B 都有同一个 bot（真实 ccb-dev 或 cli-acp）。在 A 里 @ 它提一个会思考一会儿的问题，趁它「思考中」删除 A | A 消失；B 不受影响——在 B 里 @ 它，正常回复（不出现「回合失败：another turn … is already running」）；左栏 bot 状态灯不再显示思考中 |
| 5 🤖 | 删一个**不在任何房间**的 bot。删之前在终端 `ps aux | grep -i ccb` 记下它的 CLI 进程 | 删除后几秒内该进程退出（`ps` 里消失）；bot 从列表消失；它的编辑 tab 若打开则关闭 |
| 6 🚫 | 删一个**还在房间里**的 bot | 不出确认层之后的删除；出一条 toast「这个 Bot 还在房间里，先移出再删：房间A、房间B」；bot 仍在 |
| 7 💬 | 先删 bot（第 5 步），再看它以前发言过的房间 | 旧发言仍在，作者名仍是它的名字（不是 bot id） |
| 8 🖥️ | 进阶（可选）：删一个有大量帖子的房间，删除过程中强制结束 dsh 进程，再启动 | 启动后残骸清净：房间不在左栏，存储里没有它的帖子 / 回合 / 工单（启动日志有 `app.orphansPurged`）；界面无「回合失败」类新帖 |

另请顺带看：删除确认层的布局（宽约 360px，遮罩半透明）、红色「删除」按钮是否足够醒目、进行中两按钮都禁用、确认层关闭后 toast 可见（确认层层级高于 toast，所以 toast 在关闭后才出现）。

### 用户验收结果（2026-12-15，桌面客户端，dsh 0.3.0-rc.1）

用户完全退出并重新打开应用后按上面的清单逐步操作，回报：1 ✅ 2 ✅ 3 ✅ 4 ✅ 5 ✅ 6 ✅ 7 ✅；第 8 步（进阶，删除中途强退）未做。

| 步 | 结果 | 备注 |
|---|---|---|
| 1 悬停出删除按钮 | ✅ | |
| 2 确认层 | ✅ | |
| 3 删除当前房间 | ✅ | 第一次尝试回报「请求被拒绝」：应用是 2026-12-14 18:33 启动的，早于 20:32 的构建——界面一半已随页面刷新换成新的，后台一半仍是旧版，旧后台以 `invalidRequest` 拒绝了它不认识的 `room.remove`。⌘Q 重开后通过。重开前主对话在一次性环境（`DSH_HOME=/tmp/…`）用真实 API 复核过：建房间 → `room.remove` 200 → 再删 404 `RoomNotFound`；悬停、确认层焦点在「取消」、Esc 关闭均成立 |
| 4 思考中删除房间，另一房间不受影响 | ✅ | |
| 5 删不在房间里的 bot | ✅ | |
| 6 删在房间里的 bot 被拒并列出房间 | ✅ | |
| 7 被删 bot 的历史发言保留 | ✅ | |

未验：第 8 步（删除中途强退后的启动清残）只有自动化测试覆盖（`tests/app/remove-room-bot.test.ts`）。

## 三栏可拖拽 + 左栏页签 · 一次性环境实点（2026-12-15）

环境：`DSH_HOME=/tmp/br-ui-check`（与真实数据隔离），profile `ui-check`（web 模板 + `dsh-better-sidebar@0.34.1` + 本仓库 `link:`），端口 3097，ego-browser 发真实鼠标 / 键盘事件。视口 1512px，dsh 侧栏 280px，面板 1232px。测试后实例已停、临时目录已删。

| 步 | 结果 |
|---|---|
| 初始 | 网格 `250 / 682 / 300`；左栏页签「房间 / Bots / ＋ 房间」；两条分隔线暴露为 `splitter` |
| 左分隔线右拖 100px | 350；拖动中根节点带 `br--dragging`；localStorage `{"rail":350,"right":300}` |
| 右分隔线左拖 100px | 400 |
| 左拖到最小再少 30px | 停在 180 |
| 左继续往里拖 | 折成 24px 细边，`{"rail":0}` |
| 点细边 | 回到 180 |
| 右拖到折叠 | 24px 细边 |
| 「Bots」页签点 Alice | 右栏自动展开，「Bot 设置」页签选中 |
| 未选中的房间来一帖 | 「Bots」页签下「房间」页签显示 `1` |
| 键盘 | 回车折叠 / 展开；→ 两次 180 → 212；← 196；双击复位 250 |
| 刷新页面重进面板 | 宽度保留 |
| 右 400 → 拖到折叠 → 点细边 | 回到 400（修复 `lastOpen` 之前是 220） |
| 「＋ 房间」「＋ 新建」 | 表单在页签下方展开，左栏无横向溢出（截图 `/tmp/br-ui-6-room-form.png`） |

## 三栏可拖拽 + 左栏页签 · 待用户在真实客户端验证（2026-12-15）

先 ⌘Q 完全退出应用再打开（这次只改了界面一半，但重开最稳妥）。

| # | 操作 | 期望 |
|---|---|---|
| 1 🖱️ | 左栏和聊天之间的竖线左右拖 | 左栏变宽变窄，聊天区跟着变；拖动时竖线变蓝 |
| 2 🖱️ | 聊天和右栏之间的竖线往右拖到底，再继续往右拉一段 | 右栏折成一条细边，聊天区占满；点细边的箭头展开，宽度是折叠前的 |
| 3 🖱️ | 左栏同样拖到折叠、点箭头展开 | 同上 |
| 4 🔄 | ⌘R 刷新页面，重新进入「机器人房间」 | 两栏宽度保持 |
| 5 👆 | 左栏点「Bots」，再点「房间」 | 每次只显示一个列表；「＋ 房间 / ＋ 新建」的表单在页签下方展开 |
| 6 🔔 | 停在「Bots」页签，让某个未打开的房间来一条新帖 | 「房间」页签上出现未读数 |
| 7 🖱️ | 右栏折叠时点左栏某个 bot | 右栏自动展开并打开「Bot 设置」 |
| 8 ⌨️ | 可选：Tab 聚焦到竖线，按 ← →、回车、双击 | 宽度步进；回车折叠 / 展开；双击恢复默认 |

### 用户验收结果（2026-12-15，桌面客户端，dsh 0.3.0-rc.1）

用户 ⌘Q 重开应用后按清单操作，回报「没问题」：1 ✅ 2 ✅ 3 ✅ 4 ✅ 5 ✅ 6 ✅；第 8 步（键盘）可选未回报。

## 设计 003 · 房间工作目录优先 + 每房间一会话 + 设置页签（2026-12-15）

自动化（非真实）全部通过（计数以各修复节的记录为准）；真机部分用户在桌面客户端走过并在 2026-12-16 / 12-18 两次反馈，**按记录在案的整理见本节末「用户验收结果」（#18，2026-12-26）**；清单里没有记录的步骤仍待真机。

| 不变量 | 测试 |
|---|---|
| N1 房间目录优先 | `tests/turns/working-dir.test.ts` |
| N2 / N3 每 (bot, 房间) 一个会话、并行、同房间排队 | `tests/turns/remove-room-bot.test.ts`、`tests/backends/dsh-agent-dispose-bot.test.ts`、`tests/cli-acp/cli-acp.test.ts`、`tests/backends/claude-stream-json.test.ts` |
| N4 派工仓库范围 | `tests/dispatch/dispatch.test.ts` |
| N5 工具按作用域房间 | `tests/tools/bot-tools.test.ts` |
| N6 行内 `sessions[]` 与清孤儿 | `tests/storage/domain-spec.test.ts`、`tests/app/room-sessions.test.ts` |
| N7 删房间 / 移出成员关会话 | `tests/app/room-sessions.test.ts` |
| R0 上限 10（关闲置 / 都忙则等 / 0 不限） | `tests/turns/session-cap.test.ts` |
| F3 目录变更重开 | `tests/turns/working-dir.test.ts` |
| 目录选择器的守卫读取 | `tests/client-infra/directory-picker.test.ts` |

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（这次改了后台一半，刷新页面不够）。

| # | 操作 | 期望 |
|---|---|---|
| 1 👀 | 进一个房间，看右栏页签 | 原来的「成员」现在叫「设置」，里面分「工作目录」「成员」两段 |
| 2 🖱️ | 「工作目录」段点「选择目录…」 | 弹出系统选文件夹窗口；选一个后路径填进输入框；点「设为默认」保存，顶部显示该路径 |
| 3 👀 | 看「成员」段每一行 | 房间设了目录 → 显示「跟随房间目录」；没设 → 显示各 bot 自己的目录 |
| 4 🗨️ | 在设了目录的房间里 @ 一个 CCB Dev 的 bot，让它报告当前目录（如「pwd」） | 它说的是房间的目录，不是 bot 自己的 |
| 5 🗨️ | 同一个 bot 放进两个目录不同的房间，两边同时 @ 它 | 两边同时回答（不再排队）；各自报的目录是自己房间的 |
| 6 👷 | 房间设了目录、bot 自己目录里没有它，让 bot 对当前目录派一个 worker | 派工成功（以前会被拒「不是你的仓库」） |
| 7 🔄 | 把同一个 bot 在两个房间的对话各自问一句「我们刚才聊了什么」 | 互不知道对方房间的事（上下文不串了） |
| 8 🖱️ | 左栏点一个 bot →「Bot 设置」→ 工作目录旁的「选择目录…」 | 弹窗选中后多出一行；「保存资料」后生效 |
| 9 ⚙️ 可选 | 在 profile 配置里把插件 `sessions.maxOpen` 改成 2 或 0，重开应用 | 2：第 3 个房间的回合要等前两个有一个空闲；0：不限 |

验收反馈（2026-12-16）：「成员里没了移除 bots 的选项」——按钮一直在（每个成员行名字右侧的「移出」），但它是无边框透明样式、紧贴名字，被看成了名字的一部分。已改为带边框的小按钮、悬停变红（`.br-member__remove`），一次性环境截图确认。

### 用户验收结果（2026-12-16 / 12-18，桌面客户端；按记录整理，#18）

记录在案的：2026-12-16 用户走到「设置」页签的成员列表并反馈「成员里没了移除 bots 的选项」（已修，见上）；2026-12-18 验收设计 004 第 7 步时，房间目录下的仓库派工被 `NotYourRepo` 拒 → 白名单放宽为目录树（`DECISIONS.md` W-12），即第 6 步的前提。其余步骤没有逐步结果记录。

| 步 | 结果 | 备注 |
|---|---|---|
| 1 设置页签 | 走到（12-16 反馈即在成员列表里） | 「成员」→「设置」改名与分段本身无单独记录 |
| 2 选择目录… | 无记录 | 一次性环境截图过 |
| 3 bot 在房间目录里工作 | 无记录 | |
| 4 / 5 两房间并行、各报各的目录 | 无记录 | |
| 6 房间目录派工 | ⚠️ → 已修 | 12-18 被 `NotYourRepo` 拒，白名单放宽为目录树；修后无单独记录 |
| 7 上下文不串 | 无记录 | |
| 8 「移出」按钮 | ✅（修后） | 12-16 反馈看不出是按钮，已改样式 |
| 9 `sessions.maxOpen` 2 / 0 | 无记录 | 可选项 |

## 设计 004 · 清空房间聊天记录（2026-12-17）

设计 `docs/arch/004-room-history-clear.md`，实现决定与残余竞态见 `DECISIONS.md` Y。主机侧与客户端 store / 折叠函数由自动化覆盖；界面这一半（分割线、折叠行、确认层）2026-12-17 在一次性环境实点、随后经用户 2026-12-17 / 12-18 两轮真机反馈（**见本节末「用户验收结果」**，#18）；非真实全量计数以各修复节的记录为准；`pnpm typecheck` 0 错；`pnpm build` 通过；独立验证 PASS（并发两次清空、发帖与清空同刻竞争 6 轮、空房间清空、wake 回合不受重试守卫影响，均通过）。

一次性环境（`DSH_HOME=/tmp/…`，2026-12-17）实点过：清空后只剩「以上 6 条，点击展开」+「聊天记录已清空 · 时间」；新消息落在线下；点折叠行展开 7 条；刷新后仍默认折叠；清空前失败回合的「重试」按钮消失、API `turn.retry` 返回 400 `invalidRequest`；确认层焦点在「取消」。已知小瑕疵：`handoff-incomplete` 通知帖若恰好在清空点之后落地，界面仍会显示「重试交接」，点击后被主机拒绝并提示（`Stream.tsx` `retryable(post)` 按通知帖序号判断，主机按交接来源帖判断）。

### 自动化覆盖了什么

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| N1 清空不删任何记录；seq 连续 | `tests/app/clear-history.test.ts` | 清空前后 `posts.all` 长度、items / dispatches / turns 行数不变；新帖 seq = 清空点 + 1；再次清空点前移；未知房间 `RoomNotFound` |
| N2 补课只含清空点之后的行（K5） | `tests/app/clear-history.test.ts`（门控本身由此证明；`tests/domain/catch-up.test.ts` 的新用例只是示意，`lines` 看不到清空点，不会因门控而失败） | 点后新帖的回合 `context` 不含点前的帖与回复；引用点前 bot 回复 → 正文带被引全文、补课仍只含点后；点后没有自己回复的 bot 拿到点后全部行（seen -1） |
| N3 每个成员的 (bot, 房间) 会话已关、行内条目已删、下一轮 open 不带旧 session id——包括仍在 `backend.open` 里的那个（K4 / F6） | `tests/app/clear-history.test.ts`、`tests/turns/clear-guard.test.ts`、`tests/backends/claude-stream-json.test.ts` | 每成员会话 `disposeRoom`、`backends` 行 `sessions[]` 条目消失；`forgetRoom` 撞上在途 open：迟到的会话经适配器关闭、不缓存、行内条目再删一次；已结算的回合不投递、槽位空；仍 reserved 的回合以新代数重开并投递（永不卡在 `slots`）；`maxOpenSessions 1` 被唤醒的等待者再被唤醒一次；abort 之后才吐的 `system/init` 帧不写回行 |
| N4 按 id 找帖的路径照常 | `tests/app/clear-history.test.ts` + 既有测试不动 | `replyOf` 仍在：点前 done 回合的待决 `handoff-eval` 在清空后运行不抛 InternalError；审批 / 提问 / 派工卡 patch、引用、交接的既有用例全过 |
| N5 折叠只是渲染 | `tests/client-infra/fold.test.ts` | 折叠 / 展开返回同一列表引用 / pending 计数（审批 `pending`、提问 `open`）/ 无清空点 / 点在已加载窗口之下不画线（F16）/ worker 进度卡带走它的审批卡、孤儿审批回到顶层并计入 M / 空房 seq 0 |
| C1–C6 编排（K3） | `tests/app/clear-history.test.ts`、`tests/turns/clear-guard.test.ts` | delivered 回合 → `cancelled` 且 reason `history cleared`（记录与「已取消」帖）；running 的 worker 被取消、其审批卡 `cancelled`、派工记录仍在；`cancelRoom` 不传 reason 仍是 `room removed` |
| K2 命令 `room.clearHistory` → void，F22 幂等，F1 404 | `tests/api/clear-history.test.ts`、`tests/protocol/commands-dto.test.ts`、`tests/client-infra/store-controller.test.ts`、`tests/client-infra/clear-history.test.ts` | void 且房间与帖子仍在、同 commandId 重放不再清一次、404 `RoomNotFound`、畸形 400；命令 schema 只收一个非空 `roomId`、与 `room.remove` 区分；客户端新铸 commandId、清空点经 `kind=room` 重取到达、404 静默丢房、其它拒绝抛出；`runClearHistory` 成功 toast / 404 不 toast / 拒绝 toast |
| F13 清空前的回合 / 交接不可重试 | `tests/app/clear-history.test.ts`、`tests/api/clear-history.test.ts` | failed、cancelled、交接目标、交接结果四种触发的 `turn.retry` → `invalidRequest`；API 的 `handoff.retry` 同拒；点后的照常 |
| K6 / K7 客户端缓存清空点与展开记号 | `tests/client-infra/store-reducer.test.ts`、`tests/client-infra/locale.test.ts` | 每个带点的 `RoomDto` 记进 `expandedClears`（折叠）、同 seq 同引用并保留 expanded、新 seq 重新折叠；`dropRoom` 删掉、别的房间保留；切回已清空房间而 `room` 为 undefined 时仍按缓存的 seq 折叠；`expandClearPost` 只在目标在折叠区时展开；zh / en 文案齐全（折叠 / 忘记 / 不能撤销） |
| S1 字段全链路（K1） | `tests/storage/domain-spec.test.ts`、`tests/protocol/commands-dto.test.ts`、`tests/api/routes.test.ts` | 旧行无 `clearPoint` 可解析（无默认）；`RoomDto.clearPoint` 可选、非负整数 seq + ms；`RoomSummaryDto` 永不带；`/state` 与 `/resource?kind=room` 带点、帖子仍在、左栏 summary 不带 |

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（这次后台与界面两半都改了，刷新页面不够）。

| # | 操作 | 期望 |
|---|---|---|
| 1 🧹 | 进一个有若干帖子的房间 → 右栏「设置」页签拉到底 | 末尾多一段「聊天记录」：红色小按钮「清空聊天记录」+ 一句说明（折叠不删除、Bot 忘记、不能撤销） |
| 2 ⚠️ | 点「清空聊天记录」 | 与「删除房间」同款的确认层盖住整个面板：标题「清空房间「<房间名>」的聊天记录？」、正文说明、红色「清空」与「取消」；焦点在「取消」；Esc 关闭 |
| 3 ➖ | 点「清空」 | 确认层关闭，成功 toast「已清空 <房间名> 的聊天记录」；消息流只剩一行「以上 N 条，点击展开」（N = 清空前的帖数）和它下面一条分割线「聊天记录已清空 · 时间」；顶部的「加载更早」按钮不见；房间、成员、设置都在 |
| 4 👆 | 点「以上 N 条，点击展开」 | 旧帖原样回来（分割线在它们和新帖之间）；「加载更早」按钮回来；折叠区有待处理的审批 / 提问卡时折叠行写「含 M 张待处理卡片」 |
| 4b 🔽 | 展开后看分割线那一行右侧 | 有「收起」（2026-12-17 验收反馈加回，`DECISIONS.md` Y 补）；点击重新折叠 |
| 5 🔁 | 再点一次「清空聊天记录」→「清空」 | 新的分割线出现在刚才那条的下方，上一条分割线与它之前的全部帖子一起折进折叠行，N 变大 |
| 6 🤖 | 清空前先跟 bot 聊一个具体话题（如「记住暗号是 pineapple」）；清空后 @ 它问「刚才的暗号是什么」 | 它不知道（本房间的会话已重置）；别的房间里同一个 bot 的对话不受影响；工单 / MEMORY 里存过的东西不受影响。**保留意见（用户 2026-12-18 实测）**：「不知道」只对会话上下文成立——bot 有真实 shell、帖子是磁盘文件，它能自己翻到 |
| 7 👷 | 让 bot 派一个 worker，趁进度卡还在跑时清空 | worker 被取消，进度卡落终态（在折叠区里，展开可见）；派工记录仍在；没有卡一直挂着 |
| 8 🛑 | 清空前让一个回合失败（如 @ 一个没配好的 bot）以留下「重试」按钮；清空后看那条帖 | 折叠区里那条帖不再有「重试」/「重试交接」按钮（失败标记还在）；清空**之后**的失败回合照常可以重试 |
| 9 📋 | 清空后看右栏「工单」页签 | 工单列表与状态不变；工单关联的提问卡在折叠区里，展开后仍可作答 |
| 10 💬 | 清空后展开折叠区，对一条清空**之前**的 bot 回复点「❝ 引用」（按钮在消息**下方**，悬停出现——2026-12-18 从顶部那行移下来，Q 补）并发送；等 bot 回答后 ⌘R 刷新（折叠回来）；点刚才那条带引用的帖子上的引用块 | 引用成立，bot 的回答看得到被引全文（补课虽只含点后的行）；点引用块 → 折叠自动展开并滚到那条旧回复、闪烁 |
| 11 🔄 | 折叠状态下 ⌘R 刷新页面，重新进入房间 | 分割线与折叠行都在（清空点持久）；切到别的房间再切回来，旧帖不会先闪现再折回去 |
| 12 🖥️ 可选 | 一个帖子很多（> 200）的房间清空 | 折叠行 N 是清空前的总帖数（不是 200），并带「（展开后还需加载更早的消息）」；展开后点「加载更早」翻进来的旧帖在分割线之上 |
| 13 🪟 可选 | 经 dsh 侧栏的 better-sidebar 打开「设置」页签 →「清空聊天记录」 | 页签内出自己的确认层（侧栏没有主面板的 Shell）；确认、取消、房间被删时自动关闭都同上 |

验收反馈追加（2026-12-18，设计 004 第 7 步过程中）：
- 派工仓库白名单放宽为目录树（DECISIONS W-12）：房间目录 `/…/机器人聚集地` 下的 `dsh-bot-rooms` 可派。
- 可引用 bot 卡片与回合通知、「引用」按钮移到消息下方（DECISIONS Q 补）。待真机：hover 一条 bot 消息，按钮在下方；失败的回合通知行出现「引用」，点后输入框的引用条显示该通知摘要、不 @ 直接发送能叫醒那个 bot；被终止的 worker 卡下方有「引用」。注意：改之前产生的失败通知不可引。

### 用户验收结果（2026-12-17 / 12-18，桌面客户端；按记录整理，#18）

| 步 | 结果 | 备注 |
|---|---|---|
| 1–3 入口、确认层、清空 | ✅ | 2026-12-17 一次性环境实点：折叠行 + 分割线、「加载更早」消失、确认层焦点在「取消」；真机无逐步记录 |
| 4 展开折叠区 | ✅ → 反馈 | 2026-12-17 反馈「展开后不能缩回去」→ 加回「收起」（4b）；待处理卡计数无单独记录 |
| 4b 收起 | ✅（修后） | 同上 |
| 5 再次清空 | 无记录 | |
| 6 bot 忘记 | ⚠️ 保留 | 用户 2026-12-18 实测：bot 能经工具读到磁盘上的存储文件（见清单保留意见） |
| 7 清空时 worker 在跑 | ⚠️ → 已修 | 12-18 这一步里派工被 `NotYourRepo` 拒，白名单放宽为目录树（W-12）；清空取消 worker 本身无单独记录 |
| 8 清空前的重试按钮 | ✅（一次性环境） | 重试按钮消失、API `turn.retry` 400 `invalidRequest`；通知帖按 `triggerSeq` 判是 #2（2026-12-25）之后的事，待真机 |
| 9 工单页签不变 | 无记录 | |
| 10 引用清空前的回复 | ⚠️ → 已改 | 12-18 反馈「终止失败的没办法引用」「引用按钮希望在下方」→ Q 补；引用块跳转与自动展开无记录 |
| 11–13 刷新 / 大房间 / 侧栏页签 | 无记录 | 可选项 |

### 审计后两处代码修复（#7 #8，2026-12-21，DECISIONS Z）

| 修复 | 测试 | 独立验证 |
|---|---|---|
| #7 清空时删会话 id 的写失败不再被吞（三层吞错全去掉；夹具改走真实注册表） | `tests/app/clear-history-storage.test.ts`：写失败 → 重试预算次 → 503、无清空点；`room.remove` 提交点后同类失败 → 继续 R3–R5、重启后清孤儿收；成员无行不算失败 | 第一轮 FAIL（注册表层吞错让修复成死代码、`remove` 的 `forgetRoom` 无保护）→ 修后第二轮 PASS；变异：注册表再加吞错 → 失败 |
| #8 等会话名额以 `turnRunMaxMs` 为上限（设计 008 K11 后改为天花板 `turnWallMaxMs`，见下节与 `DECISIONS.md` E-3） | `tests/turns/session-cap.test.ts`「the capacity wait has its own bound」 | PASS；对抗探针：两个等待者、释放落在第一个的结算窗口内 → 第二个被唤醒、无双重投放、无残留唤醒 |

非真实全量 711 / 711。这两处是后台改动，桌面客户端要 ⌘Q 重开才生效。

## 设计 008 · 回合活动行 + 回合后摘要行 + 空闲超时（2026-12-21）

设计 `docs/arch/008-turn-activity-and-idle-timeout.md`，实现决定见 `DECISIONS.md` E。协议 / 主机 / 三个适配器 / 客户端 store 与纯函数由自动化覆盖；**界面这一半（活动行、秒表、摘要行）还没有在真实客户端上看过**，组件在 Node 里也渲染不了（`DECISIONS.md` E.2）。非真实全量 769 / 769，约 15 s；`pnpm typecheck` 0 错；`pnpm build` 通过。S1–S5 每片的关键实现都做过变异验证（S1 配置键、S2 配对 / 先截后 redact / open 表、S3a touch / 暂停守卫 / open 分支 / 归零重臂、S3b 冻结位置 / 节流 / LRU / 重试删环、S4 `user` 帧分支、S5 条目选择器 / `since` 秒表 / 重取沿用 activity，去掉即对应用例失败）。

### 自动化覆盖了什么

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| N3 / K6：`TurnBoardEntryDto.activity?` 是加法；旧条目（无 activity）在 SSE 事件与 `/state` 里逐字不变，wire 不带 `{}` / `undefined` | `tests/protocol/turn-activity.test.ts`、`tests/api/routes.test.ts` | 无 activity 可解析且不出现该键；活环（无 ranMs）与冻结环（有 ranMs）都能往返；形状必填项；旧客户端不剥离别的键；`/state` 与 SSE 两个出口在无环时不带键、`activityOf` 为 undefined |
| N4：≤ 50 行；每行整行 ≤ 120 **UTF-16 码元**（zod `.max()` 数码点，DTO 另有 `.refine` on `.length`） | `tests/protocol/turn-activity.test.ts`、`tests/turns/activity.test.ts`、`tests/backends/tool-detail.test.ts` | 第 51 步被拒、恰 50 通过且 dropped / toolCalls 继续计数；恰 120 码元的 emoji 行通过、121 被拒；host 按图元截到 120 码元（detail 预算 = 120 − 前缀）、不截半个图元 / 不留孤代理；`cutByGrapheme` 孤代理 / 短文本；`toolLineOf` 空 detail 无分隔符、长名字自身被截；`progressLine` 与 worker 卡文本逐字相同 |
| N5：冻结关闭 running 行、清空 open 表、幂等（先到者定）、冻结后忽略一切信号 | `tests/turns/activity.test.ts`、`tests/turns/turn-idle.test.ts` (e) | done / failed 按回合终态关闭；第一次的 ranMs 与结果留下；结算后的信号不改 `activityOf`，delivered 且 runtime 已删的窗口与终态之后的信号都静默、**不**打 `turn.activityOrphan` |
| N6：一条工具行一个 callId；找不到开行的 end 丢弃；空 id 的开行互不相配、空 id 的 end 丢弃；open 表独立于可见行 | `tests/turns/activity.test.ts` | start / end 配对、二次 end 忽略；未知 callId 不加行不计数；空 id 并行开行各自独立；open 2 关 1 → 1；行被上限裁掉后 end 仍减回 0；冻结后恒 0 |
| F5：redact → 去不可见 → 截 | `tests/turns/activity.test.ts`、`tests/backends/claude-stream-json.test.ts`、`tests/backends/tool-detail.test.ts`、`tests/cli-acp/cli-acp.test.ts` | 截断落在 token 内时变 `[token]` 整体替换、无半截 token（先截后 redact 的变异会把 `tk-00` / `sk-live-` 漏出来）；`Intl.Segmenter` 按图元；**名字那一半也由 `toolLineOf` 折平**（U+202E / 零宽 / 换行不进环，全不可见的名字读 `other`；变异 `flatLine(name)` → `name` 即两处失败）；**cli-acp 按 ACP 子进程的 token redact `title` 与 `rawInput`**（假服务器 `--token-in-tool` 把 token 回显进 title / command → sink 收到 `[token]`；变异改回恒等函数即失败，E-19） |
| N1 / F1：无信号的后端截止点与今天逐字相同，没有环 | `tests/app/final-review.test.ts`（原样）、`tests/turns/turn-idle.test.ts` (a) | 投递 + 预算到点 failed `timeout`；`activityOf` 为 undefined |
| K1：心跳推后截止；到点重算；预算按尝试计 | `tests/turns/turn-idle.test.ts` (b)(c) | 每 20 ms 心跳、预算 60 ms → 活过 150 ms，停后约 60 ms failed `timeout`；预算 60 / 天花板 150、持续心跳 → 约 150 ms failed `ceiling` + 「上限」帖 |
| N1b / F2 / F2b：工具运行中 = 活着 | `tests/turns/turn-idle.test.ts` (l)(m) | 一次不结束的 tool-start → 静默预算不触发、只在天花板 abort；最后一个 tool-end 把挂在天花板上的计时器重臂到「该 end + 预算」 |
| N2 / F6：等人不是静默 | `tests/turns/question-card.test.ts`（原样）、`tests/turns/turn-idle.test.ts` (d)、`tests/turns/turn-lifecycle.test.ts` (r) | 挂起期间心跳与工具对都不重臂；回答后预算从恢复时刻起算；**两张卡挂着一个回合：答第一张后 500 ms（> 预算）仍 delivered、无 `turn.timeout`，答第二张后一个预算才 failed `timeout`**（变异去掉 `hasPendingCard` 守卫即失败，E-20） |
| F7–F8 / K12：两种 abort reason | `tests/turns/turn-idle.test.ts` (c)(l)(m)、`tests/turns/turn-lifecycle.test.ts` (o)(s)、`tests/app/final-review.test.ts` | `'timeout'` → 「N 分钟没有新输出」帖；`'ceiling'` → 「超过运行时长上限」帖；都结算 failed、可重试；日志 `turn.timeout { operationId, botId, roomId, cause }`。到点的 `arm` → `remaining ≤ 0` → 同步 `expire` 分支由 (c)(l)(m) 的每次到期经过；**过天花板后才作答**（暂停不计入天花板）→ `failed 'ceiling'`、cause `ceiling`、作答后 < 280 ms 结束而不是新的 300 ms 静默窗口 (o)；**abort 之后的 tool 对不重臂、`turn.timeout` 只记一次且 cause 与结算一致**（变异去掉 `signal.aborted` 守卫 → 记两次 `['idle','ceiling']`，E-21）(s) |
| F9 / F10：找不到主人的信号 | `tests/turns/turn-idle.test.ts` (e)、`tests/turns/turn-lifecycle.test.ts` (p) | 终态与 delivered-无-runtime 窗口静默；**`reserved` 的孤儿信号（`forgetSession` + `openGate` 让下一回合卡在开会话）→ 每条信号恰一次 `turn.activityOrphan { operationId, botId, roomId, type }`、不建环，投递后不再记** (p) |
| F12 / F17 / §4.1 ⑥：失败投递与先结算的取消如何冻结 | `tests/turns/turn-lifecycle.test.ts` (n)(q) | 脚本在 tool-start 后 `TurnFailed` → 终态事件的环带 `ranMs`、running 行按 failed 关闭 (n)；`abortExitMs` 让投递在 abort 后仍留在适配器里，`cancelRoom` 先结算 → 环无 `ranMs`、行 failed，投递返回后的冻结不改它（幂等）(q) |
| F11 / F11b：结算时 flush timer 挂着；记录被 `purgeOrphans` 删 | `tests/turns/turn-idle.test.ts` (j)(k) | 删记录后对该 opId 不再推；pending flush 随环一起消失 |
| N7：每 (bot, 房间) 至多 10 条环，LRU + 一次不带 activity 的替换通知；重试在 `markDelivered` 删上一次的环 | `tests/turns/turn-idle.test.ts` (f)(f')(k) | 第 11 条环建立时第 1 回合的 `activityOf` 变 undefined、恰一次不带 activity 的事件、2–10 仍在；同 opId 重试：`reserved` 事件带旧环 → `delivered` 事件不带 → 新环自首个信号起、不多推 |
| K7：首条立即，其后 ≤ 1 次/秒 | `tests/turns/turn-idle.test.ts` (g) | 1.2 s 内 20 次 tool-start → 该 opId 的活动推送 ≤ 3（首条立即；reserved / markDelivered / 终态事件不是推送，不在计数内） |
| N3 / F16 / F17：只在内存 | `tests/turns/turn-idle.test.ts` (h)(k) | `h.restart()` 后 `/state` 无 activity；`forgetRoom` / `forgetBot` 清环，`forgetSession` 不清 |
| §4.1 ⑥：done 回合的 `ranMs` 是本次投递的真实运行时间，终态事件与 `/state` 同值 | `tests/turns/turn-idle.test.ts` (i)(e)(h) | 夹具 100 ms 后返回 → 90–300 ms；冻结环带 ranMs |
| K2：`Config.turns.maxWallMs` | `tests/scaffold/host-entry.test.ts`、`tests/turns/turn-lifecycle.test.ts` (t) | 默认 = `LIMITS.turnWallMaxMs`、用户值保留、< 60 000 被拒（读 lib/，需先 `pnpm build`）；**> 2^31 − 1 与 `Infinity` 被拒**；天花板 2^32 + 开着的工具 → 到点重臂夹到 `MAX_TIMER_MS`，200 ms 内无 `TimeoutOverflowWarning`、回合仍 delivered（变异去掉夹紧 → 26 条警告，E-22） |
| K11：等名额上限改读天花板（修订 Z-2） | `tests/turns/session-cap.test.ts`「… fails after the wall ceiling …」 | `turnRunMaxMs 300` 与 `turnWallMaxMs 60` 两个不同的值 → 到 60 ms 失败，证明读的是天花板 |
| K9 / F13 / F21：stream-json 的信号 | `tests/backends/claude-stream-json.test.ts`（`--mode tool` 与 `--mode tool-pair`） | 每个 `tool_use` 配对其 `tool_result`（`is_error` → failed）；每帧一条心跳、子代理帧只当心跳；token 在截断前 redact；无 `onActivity` 的 sink 对回合零影响；回合路径不再报 `tool: <name>` 进度（progress 为空）；worker 进度用例不动 |
| K9 / F13 / F21：cli-acp 的信号 | `tests/cli-acp/cli-acp.test.ts` | 每个 update 一条心跳（含 chunk）；`tool_call` 开行、detail 来自 `rawInput`；completed 关行；`progressOf` 输出不变；纯映射表（failed / in_progress / 无 id / 只有 name）；worker sink 收不到任何活动 |
| K9 / F21：dsh-agent 的信号 | `tests/backends/dsh-agent-activity.test.ts` | `tool/call` 开行（解析后的 arguments 作 detail）、`tool/result` 关行（isError / error → failed）、其它事件心跳、回复正文照旧读到；别的会话（worker / 别的 bot）的事件不触发；无 `onActivity` 或抛错的 sink 不让回合失败 |
| 客户端纯函数 | `tests/client-infra/activity-model.test.ts` | `formatDuration` 三档 / 向下取整 / 负数钳 0；秒表读 `activity.startedAt` 不读 `since`；摘要部件六种组合；**只流文本的回合（`toolCalls: 0`）failed / cancelled 不出摘要行、done 仍出「已完成，用时 N」；`hasStepList` 对无行的环为 false**（E-24）；失败回合索引的数组引用稳定、只变动的帖变 |
| 客户端 store / SSE 出口 | `tests/client-infra/store-reducer.test.ts`、`tests/client-infra/locale.test.ts`、`tests/client-infra/subscribe.test.ts` | 带 activity 的事件整条替换、不带 activity 的替换通知摘掉环、重取沿用上一条的 activity、推送后 `startedAt` 不变、`selectTurnEntry` 是稳定的 Map 读；zh / en 17 个键齐全、占位符一致；SSE 条目的 `updatedAt` 经 `TurnsFacade.updatedAtOf` 读存量时钟（E-23） |

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（后台一半改了：计时器、环、三个适配器；刷新页面不够）。

| # | 操作 | 期望 |
|---|---|---|
| 1 ▶ | @ 一个 claude-code / ccb-dev bot 做一件要用几个工具的事（如「读一下 README 再统计 src 行数」） | 原来的「{name} 思考中」被活动块取代：`● {name} 正在工作 · 第 N 步 · 42 秒`（标题微光），下面逐工具一行 `✓ Read · README.md`、`▸ Bash · wc -l src/**`（running ▸ / done ✓ / failed ✕），默认展开 |
| 2 ⏱ | 回合运行期间盯着秒表 | 秒表按秒走、在每秒一次的推送之间**不归零**（若每次推送都跳回 0 秒 = 秒表读了 `since`，E-16） |
| 3 ▾ | 点活动块的标题 | 收起只剩标题一行、chevron 翻转；再点展开，步骤列表回来；切换过程中秒表不跳 |
| 4 📌 | 等回合完成 | 活动块消失，回复帖**上方**出一行摘要 `已完成，用时 N 秒 · N 次工具调用`（引用块与 meta 行之上）；默认收起，点一下展开同一份步骤列表，再点收起 |
| 5 ✕ | 让一个回合失败（如 @ 一个没配好的 bot，或让它跑一个必然失败的工具后出错） | 回合通知帖开头一行 `处理失败 · N 步`，点开可回看步骤，失败的行是 ✕ |
| 6 ⏰ 静默 | 把插件配置 `turns.maxWallMs` 调到最小（60000）后：让一个回合超过 60 s 仍在产出（长任务） | 60 s 后回合失败，通知帖「…已超时取消（超过运行时长上限），可点「重试」」。另：一个 bot 在 30 分钟内不产出任何东西（如后端卡住）→「…已超时取消（30 分钟没有新输出），可点「重试」」——旧的「分钟内未回复」字样不再出现 |
| 7 ▸ 长工具 | 让 bot 跑一个 ≥ 30 分钟的命令（如长测试 / `sleep 1800`） | 活动行上 `▸ Bash · …` 一直 running，回合**不**在 30 分钟处被杀（工具运行中 = 活着，E-2）；命令结束后照常回复 |
| 8 🧪 可选 | 一个 ≥ 50 帖的房间，回合运行时打开 React Profiler 录制 | 每秒一次推送只重渲 Stream 与活动块，bot 帖的 `Message` **不**重渲（E-17）；Stream 自身重渲是已知遗留 |
| 9 🔄 | 回合完成、摘要行出现后 ⌘Q 重开应用，回到同一房间 | 摘要行与步骤都没了（只在内存，E-6）；帖子与回复本身都在 |
| 10 📚 可选 | 同一房间让同一个 bot 连续完成 11 个回合 | 第 11 个回合完成后，第 1 个回合回复上的摘要行消失，第 2–10 个仍在 |
| 11 🔄 可选 | 失败回合点「重试」 | 点下去的那一刻旧的「处理失败 · N 步」消失、只剩「思考中」占位（reserved 不出摘要，E-18）；重试运行中新活动块从空开始（上一次尝试的步骤不保留）；完成后摘要是新一次的 |
| 12 💬 可选 | 让 bot 只回一段文字、不调任何工具，然后取消一个这样的回合 / 看它正常完成 | 取消的通知帖上**没有**「已停止 · 0 步」；正常完成的回复上方是纯文本「已完成，用时 N 秒」，没有 chevron、点了不展开（E-24）；运行中的活动块同样只有标题、没有 chevron |
| 13 ↔ 可选 | 让 bot 调一个带很长参数（长路径 / URL）的工具 | 步骤行在消息列内折行，不出现横向滚动条、不撑破气泡（E-24） |

### 用户验收结果（2026-12-21，桌面客户端，dsh 0.3.0-rc.1）

用户 ⌘Q 重开应用后按清单操作，回报「验收是 ok 的」（活动行、回复上方的摘要行、取消后的「已停止 · N 步」三项为主；第 6–13 行的可选项未逐条回报）。

## 设计 009 · 失败反馈给直接派发者（2026-12-21）

设计 `docs/arch/009-handoff-failure-receipt.md`，实现决定见 `DECISIONS.md` G。协议 / 存储 / turns / rooms / dispatch 的两条回执链与客户端纯函数由自动化覆盖；**界面这一半（失败帖上的「重试」按钮与结果行、worker 卡内的回执行、折叠区、旧客户端降级）还没有在真实客户端上看过**，组件在 Node 里也渲染不了。非真实全量 864 / 864，约 15 s；`pnpm typecheck` 0 错；`pnpm build` 通过。S1–S4 每片的关键实现都做过变异验证（S1 id 的 attempts / settledAt、kind 守卫、清空守卫；S2 depth / triggerSeqOf / 投递守卫；S3 id 两个分量、declined 守卫、捕获 unknown；S4a cancelRunning 归「发」、succeeded 也发、只捕 BotRoomsError、先写帖再预约、recover 不发、Orca 守卫），去掉即对应用例失败；S5 的按钮 / 结果行映射靠源码钉死与纯函数用例。评审后追加并做过变异验证：G-21 卡补丁不致命（去掉 `settleCard` 的 catch → (p)(p') 失败）、G-22 `retryRefused`（rooms 改传 false → (e)(m'') 失败；`turnEndNoticeOf` 忽略参数 → domain 用例失败）、结果行的 `data-state`（去掉 → client-infra 用例失败）、G-23 `receiptDetailOf`（去掉折叠 → domain 用例失败）。

### 自动化覆盖了什么

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| N1 / D2：回执 id `turn:mail:<id>:failed:<attempts>:<settledAt>`——同 (mailId, attempts, settledAt) 恒等，任一分量不同则不同；与 `turn:mail:<id>` / `<id>:result` / wake / post 回合不撞 | `tests/domain/handoff-receipt.test.ts`、`tests/domain/dispatch-receipt.test.ts` | 纯函数层恒等 / 相异；`turn:dispatch:<disp_…>` 与其它 id 空间不撞；每次失败一条由 S3 (d)(d')(o'') 钉死 |
| K3：`receiptOutcomeOf`——handoff + failed 任意原因 → failed；cancelled 只对 `cancelled by user` / `bot left the room` / `cancelled by the agent` / `agent aborted the turn (…)`；非 handoff 触发、declined、清空点之下 → undefined；清空点有而触发帖 seq 未知 → 不拦 | `tests/domain/handoff-receipt.test.ts`、`tests/domain/receipt-paths.test.ts` | **源码钉死**：host/ 每处 `TurnCancelled` / `.abort(` / cancelled-settle 行按去空白后的源码行归「回执 / 静默 / failed / 非回合 / 转发」五类，原因字面量与 `RECEIPT_CANCEL_REASONS` 逐字相等；host/dispatch 每处 settle / failOpen / `cancelDispatch` 归「发 / 不发 / 定义」，`notifyReceipt(` 调用点恰 3 处——新增路径不决定就红 |
| K5 / DW10：两种回执体——目标 / 任务、结局词、原因（截 300）、≤ 10 行 × 120 / ≤ 5 行 × 200、无步骤占位、sinceThen 三种措辞、封顶句只在 depthCapped、任务截 200、分支 / worktree / item id 只在给时出现、「只 @ 一位」/「不要再派除非…」/「不要为这个 worker @ 其他成员」、不含 handoff_reply | `tests/domain/handoff-receipt.test.ts`、`tests/domain/dispatch-receipt.test.ts` | `buildTurnBody` 两分支的每个断言；`handoffRejected` 仍优先于 `handoffFailed`；`workerReceiptPost` 三种 zh 文案 + notice 形状；`turnEndNoticeOf`（failed 非 post → turn-failed，cancelled 且有回执 → turn-cancelled，post → 无）；`receiptSinceThenOf` |
| 协议 / 存储加法：`TRIGGER_KINDS`、TurnTrigger 三层两个变体、SystemNotice 三个变体 + `Receipt`、四个 LIMITS 键；旧行可解析 | `tests/protocol/notice-resend.test.ts`、`tests/storage/domain-spec.test.ts`、`tests/domain/contract.test.ts` | 三个 notice 往返与旧行可解析；旧回合记录（无新 kind）仍解析、新 kind 往返；纯层文件清单含 `dispatch-receipt` |
| N3 / N4 / N8 / F13 / F14 / F16 / F21 / K11（turns 侧） | `tests/turns/handoff-receipt-body.test.ts` (p)(h)(q) | 回执 depth = 源 + 1、`handoffEvaluated=false`、正文各段；重试回执保持 `handoffEvaluated=false` 与 depth、清 error、清空后被拒；B 此后被重试 → sinceThen 存在且不读环（done / running / failed-again）；mail 缺失 → targetName 取 trigger、B 记录缺失 → 省略注记，都不抛；depth 3 封顶、A 的 @ 不唤醒任何人；**清空点之后预约的回执在投递时被取消 `'history cleared'`（不开会话、pendingCount 0、turn-finished 入队），handoff_result 同样，wake 永不** |
| N8 / WF19 / WF21 / K11（turns 侧，链 2） | `tests/turns/worker-receipt-body.test.ts` (r)(s) | depth 0、`handoffEvaluated=false`、正文读记录与卡；截断与降级不抛；worker 卡在清空点之下 → 投递时取消；重试保持 depth 0 |
| N1 / N2 / N5 / N6 / K7 / K9（rooms 侧，链 1） | `tests/handoff/handoff-receipt.test.ts` (a)–(j)、`tests/handoff/handoff-receipt-edges.test.ts` (k)(f')(m)(m')(m'')(n)(o)(o')(o'')(q') | 真组合根 + ScriptedBackend：B 失败 → A 的回执 id 含 `:failed:1:`、depth 1、失败帖 notice `turn-failed` + `receipt notified`；超时 → `'timeout'`、既有文案不变；人类取消 → `turn-cancelled` + notified；每次失败一条（attempts 1/2/3，第 4 次重试被拒）；重复 turn-finished 仍 1 条；清空点之下无回执（含迟到的前清空回合的失败报告：帖不带回执、**不挂 notice、不提「重试」**，`turn.retry` 被拒 invalidRequest——G-22；wake 回合的 bot 行被删 → failed「bot removed」帖同样无 notice，retry 被拒 BotNotFound）；A 不在房间 → absent；全局满 / 存储抛 TypeError → failed + 日志、帖照落、`turnFinished` 不抛；A 在回执里再 @ → depth 2，到 3 封顶；A 的回执回合失败 → 无新回执；B 被重试并完成 → sinceThen done、无步骤；declined → 无回执、`declined` 行；mail 缺失 → failed 无名；wake / handoff_result 回合失败 → 普通帖、无回执；暂停的 A 仍收；B 投递前被移出 → cancelled 回执；B 行被删经 deliver → `targetGone`；重试后投递前被移出 → 第二条回执（settledAt 区分）；排队中的回执被 C2 取消 |
| N7 / DW3 / DW4 / DW6 / DW8 / WF1–WF14 / WF16–WF18（dispatch + rooms 侧，链 2） | `tests/dispatch/worker-receipt.test.ts` (a)–(e)(h)–(k)(d)(f)(g)(m)(n)(o)(u)、`tests/dispatch/worker-receipt-edges.test.ts` (l)(p)(p')(q)(r)(s)(t) | 真组合根 + ScriptedBackend + FakeWorkers：F12 → failed + terminated 卡 + B 的 `worker_failed` 回合（trigger / id / depth 0 / 正文来自记录与卡）+ 带 dispatchId / turnOpId 的回执行（引用解析到 B）；sink idle → unknown「不要假设成功」；sink error → unknown + 原因截 300；worker_done:failed → 回执 + 工单事件 `mail === null` + 无 wake 回合，succeeded 不发；人类 cancel → cancelled 回执「已取消」；结构性取消（clearHistory / bots.remove / room.remove）→ 不发；起不来 → 抛给调用方、不发；B 不在房间 → absent；全局满 / TypeError → failed + 日志、结算不抛；重复命令 → 1 条回执；B 正忙 → FIFO 排队后投递；重启 → running 转 unknown 并发回执、reserved 回执重放投递、dispose 不发；暂停的 B 仍收；**C2–C5 之间预约的回执在投递时被取消**（C3 用 `turns.forgetSession` 门夹住）；Orca 守卫经 CLI 动词 → NotOwner / ItemNotFound / invalidRequest，无 worktree / worker / 记录；B 的回执回合失败 → 无新回执；系统队列满 → 卡补丁与回执命令各被拒、`cardPatchFailed` + `receiptFailed` 各一条、结算不抛（带卡的派工，G-21）；同一情境下的 F12 计时器 → 记录 failed、worker 仍被取消、无未处理拒绝；A 从不收到；B 在回执里 @C → depth 1 交接；B 再派工 → 新回执；帖写失败 → 回合仍在、日志 |
| 既有行为的改动 | `tests/app/clear-history.test.ts`、`tests/dispatch/dispatch.test.ts`、`tests/dispatch/worker-stream-json.test.ts` | 清空后从清空点之前的帖子预约的交接回合不再投递（K11，G-11）；F12 预算的 `session.cancel('timeout')` 现在跟在回执命令之后；stream-json 真 CLI 路径的 bot 也跑一条回执回合 |
| K6 / K10 / DW11：客户端纯函数 | `tests/client-infra/notice-action.test.ts`、`worker-approvals.test.ts`、`locale.test.ts` | turn-failed → 与重试按钮**同一个** `turn.retry`（源码钉死）+ label / toast；`!retryable` → 无；targetGone / turn-cancelled / worker-failed / 无 notice → 无；handoff-incomplete / mail-failed 与以前逐字相同；`receiptLineOf` 五个 state → 句子与参数、空 botName 省略名字与尾句（F18）；`noticeReceiptOf`；结果行的 span 带 `data-state`，与 `styles.css` 的琥珀色选择器对上（源码钉死）；有同 dispatchId 的卡 → nested 且 `receiptOf` 命中、无卡 → 不嵌套、两张取 seq 大的、输入引用不变时输出引用稳定；zh / en 6 个新键 parity |

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（后台一半改了：turns、rooms、dispatch、存储记录；刷新页面不够）。

| # | 操作 | 期望 |
|---|---|---|
| 1 链 1 | 两个 bot 同房间：让 A 回复时 @ B（或引用 B 的帖），并让 B 的回合失败（如 B 没配好后端、或让它跑一个必然失败的工具后出错） | B 的失败帖「…处理失败…」末尾多一行 `· 已通知 A`，帖上有「重试」按钮（以前交接回合的失败帖没有按钮）；**A 随后自己开一个回合**并回复（它拿到了 B 的失败原因与最后几步），A 的回复上方有活动行 / 摘要行 |
| 2 链 1 重试 | 在 B 的失败帖上点「重试」，让 B 再次失败 | 第二张失败帖同样写 `· 已通知 A`，A 再跑一个回合（第二次是「人类已重试、再次失败」的注记）；点下去的那一刻旧失败帖的按钮停用 |
| 3 链 1 取消 | ⚠️ 界面今天没有「停止 bot 回合」的入口（issue #27：`turns.cancel` 只有测试在调），本行等 #27 补上按钮后再验；自动化已覆盖（`tests/handoff/handoff-receipt.test.ts` (c)） | 「已取消」帖带结果行 `· 已通知 A`，**没有**「重试」按钮；A 仍被叫醒 |
| 4 链 1 降级 | 把 A 移出房间后再让 B 失败；或 A 正在跑一个长回合时让 B 失败 | 前者：`· A 已不在房间，未通知`（琥珀色），A 没有回合；后者：回执等 A 的当前回合结束后才投递 |
| 5 链 1 暂停 | 暂停 A，再让 B 失败 | A 仍收到回执并跑一个回合（用户决定，G-6） |
| 6 链 2 超时 | 让 bot B 派一个会跑很久的 worker（或把 `workers.runMaxMs` 调小） | worker 卡变「已终止」，卡内（分支行与审批之间）多一行「派工「…」失败：… · 已通知 B」；B 随后自己开一个回合，回复里知道原因与卡上最后几步 |
| 7 链 2 取消 | 在 worker 卡上点「取消派工」 | 卡内回执行写「已取消：… · 已通知 B」，B 被叫醒 |
| 8 链 2 自报失败 | 让 worker 以失败结束（`worker_done --outcome failed`） | 卡内回执行「失败：<原因> · 已通知 B」；工单事件仍在工单历史里（mail 列为空），B 只被叫醒一次 |
| 9 链 2 B 的回合失败 | 让 B 的回执回合失败 | 普通「处理失败」帖 + 「重试」按钮（重试的是 B 的回执回合），不再产生任何回执；A 没有回合 |
| 10 清空 | 清空房间聊天记录 | 之前已预约、未投递的回执被取消；清空后不再出现任何回执；清空点之前的失败帖按钮停用（既有清空点门） |
| 11 旧客户端 | 不刷新页面的旧界面（或 ⌘Q 之前的界面）下发生一次回执 | 旧客户端把回执行当普通系统行（无结果行、无按钮）；`/state` 若因新 kind 解析失败则 ⌘R 恢复（F19） |
| 12 CLI | 用随包 CLI `dispatch --item-id <别的 bot 的工单>` | 被拒 NotOwner（以前能挂上，G-17）；自己的工单照常 |
| 13 可选 | 回合失败帖上 hover 看引用；worker 卡内回执行 hover | 失败帖有「引用」（隐式 @B）；卡内回执行没有自己的「引用」按钮（卡的引用行已指向 B） |

### 用户验收结果（2026-12-22，桌面客户端）

真机一次跑通链 1 的完整环路（房间成员 ccb + 测试）：ccb 交接给「测试」→「测试」回合失败（`backend open failed … session: ConnectionClosed: peer closed the stream`，cli-acp 后端，该 bot 的 agent 进程建立会话时即退出——与「ws acp」真实 CLI 的老症状相同，属 bot 配置 / 凭据问题，不是插件逻辑）→ 失败帖带「· 已通知 ccb」与「重试」按钮 → ccb 自己开了回执回合（回复上方有 008 摘要行），说明失败原因并**再 @「测试」改派**（depth 2）→ 第二次失败帖同样带「已通知 ccb」→ ccb 再收一条回执（「已重试、再次失败」），向人报告并停止。对应清单 1、2 ✅；第 3 行（取消）等 #27；其余行未逐条回报。

本轮发现：cli-acp 开会话失败时错误里没有子进程 stderr 尾巴 / 退出码，用户只看到「peer closed the stream」，无法自查原因（待记 issue）。

## 设计 010 · 续活：在同一 worktree 开新一轮（2026-12-22；第二版 R1–R3 2026-12-23）

设计 `docs/arch/010-worker-follow-up-rounds.md`（两张图已按第二版重绘），实现决定见 `DECISIONS.md` J（第一版 J.1–J.3，第二版 J.4–J.5）。**第二版改了入口与续法**：人类不再有「修订」框，而是引用 tip 的 worker 卡并 @ 派工的 bot B；B 在自己的回合里调 `bot-rooms_dispatch_follow_up { dispatch_id, revision, mode }`（dsh-agent）或 `bot-rooms dispatch-follow-up … --mode resume|fresh`（外部 CLI），`resume` = 恢复上一轮 worker 的 agent 会话、修订是它的下一条消息，`fresh` = 新会话只拿指针 + 修订；答案带**实际用的** `mode`。协议 / 领域纯函数 / 存储 / `host/dispatch` 的编排 / 三个后端的会话 id 捕获与恢复 / 两个入口 / 客户端纯函数由自动化覆盖；**界面这一半（轮次徽章与缩进、上一轮面板与跳转、旧客户端降级）还没有在真实客户端上看过**，组件在 Node 里渲染不了。第二版 S2 后非真实全量 **963 pass / 0 fail**（第一版 949；S1 952），`pnpm typecheck` 0 错，`pnpm build` 通过；S1 / S2 的关键实现都做过变异验证并按 /tmp 副本复原（S2：去掉 resume 的退役拒绝 → (y) 红；`onSession` 不写 `worker.sessionId` → (a) 红；claude 不回落 → L29 例红；S1：去掉 `mode` 校验等）。**真机验收待用户**：下面的清单是第二版的新流程；第一版的清单（「修订」框）随 R1 作废，从未执行过。

### 自动化覆盖了什么（第二版）

第一版的不变量用例仍在跑（N5 链完整 / 轮数上限、N4 静默取消 + 源码钉死、L4 / L6 / L2 / L1 / L5 / L15 / L7 / L8 / L9 / L14 / L17 / N8 / F22 / L11 / L13 / L15b / L28 / prev-round / 两端一份契约 / 客户端血缘索引），下面只列第二版新增或改动的行；每一行的用例都带 `mode`。

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| R1：没有人类入口（L24） | `tests/protocol/commands-dto.test.ts`、`tests/dispatch/worker-follow-up-rounds.test.ts` (l)、`tests/client-infra/worker-lineage.test.ts`、`tests/client-infra/locale.test.ts` | `dispatch.followUp` 在 wire 上就是未知命令（`invalidRequest`）；经 API 发它 → 在去重表与模块之前被拒、什么都没开，卡上的 `dispatch.cancel` 仍到模块；客户端源码钉死：`Cards.tsx` / `Stream.tsx` 没有 `dispatch.followUp`、没有 `br-card__revise`、`workerLineage.ts` 没有 `tipOf` / `canRevise`；zh / en 留 5 键（`card.roundLabel` / `card.previousRound*` / `error.FollowUpLimit`）、删 5 键 |
| R2：`mode` 必填（L3 / N6） | `tests/protocol/cli-verbs.test.ts`、`tests/cli-acp/cli-routes.test.ts`、`tests/cli-acp/cli-follow-up.test.ts`、`tests/tools/bot-tools.test.ts`、`tests/dispatch/worker-follow-up.test.ts` (L33) | CLI schema：`mode` 缺 / `'new'` 被拒；bin 对 `--mode new` 退出码 2 且不发请求（与 `--accept` 同款），`--mode fresh` 经映射到达 Facade；经 CLI 缺 mode → invalidRequest，worker 令牌仍 unauthorized；bot 工具：缺 mode → InvalidArguments、枚举外 → 「"mode" must be one of」、NotOwner 全句不动、输出含 `mode`；模块对枚举外的 mode 再拒一次 |
| R2：两种简报（分歧一 / D3 改） | `tests/domain/dispatch-lineage.test.ts`、`tests/dispatch/worker-follow-up.test.ts` (a)(y)(z) | `followUpBrief` 含 tip id、工具名、动词名、修订，**不含**上一轮的任何摘要；`revisionBrief` 只有轮次标题 + 修订；`FOLLOW_UP_MODES` 与协议枚举集合相等；`roundTitleOf` 的根任务仍折行后截断；fresh 轮的 `WorkerInput.task` 是指针简报、resume 轮是修订简报 + `freshBrief` 作回落正文 |
| R3：会话 id 捕获（N1） | `tests/dispatch/worker-follow-up.test.ts` (a)(y)(ab)、`tests/storage/domain-spec.test.ts`、`tests/dispatch/worker-backend.test.ts`（dsh-agent / cli-acp 两例）、`tests/dispatch/worker-stream-json.test.ts`（claude 一例） | 每轮记录**自己** worker 的会话 id（第一版「恒不写」的断言翻转）；resume 轮记的是**同一个** id；有 id 的旧行照旧解析并映射到领域 / DTO；`onSession` 在记录已删后到达不复活记录、写失败只记 `dispatch.sessionIdWriteFailed`；三个后端都在 `openWorker` 返回前报告 mode（claude 的 init 帧在 worker 路径不再被丢弃） |
| R2 / L33：resume 请求但 tip 没有会话 id | `tests/dispatch/worker-follow-up.test.ts` (L33)、`tests/cli-acp/cli-follow-up.test.ts` | 在取消之前判：实际 fresh、指针简报、答案 `mode: 'fresh'`、`dispatch.followUpResumeSkipped { reason: 'no session id' }`，照常续活 |
| R2 / L29–L32：resume 的回落 | `tests/dispatch/worker-follow-up.test.ts` (z)、`tests/dispatch/worker-stream-json.test.ts`（L29 / L34）、`tests/dispatch/worker-backend.test.ts`（dsh-agent L32、cli-acp L29）、`tests/tools/bot-tools.test.ts` | 后端答 fresh → 答案 `mode: 'fresh'` + `dispatch.followUpResumeFallback`、简报是 fresh 的；claude：转录没了（假 CLI「No conversation found」）→ 第一个子进程被收尾、第二个子进程不带 `--resume` 跑指针简报；10 s 无判决（假 CLI `w-silent`）→ 同样回落；dsh-agent：`registry.resume` 抛（无持久化 / 活句柄 / 未知 id）→ `registry.create` + 指针简报 + `worker.resumeFailed`；cli-acp：load / resume 失败 → `session/new`，prompt 换成指针简报 |
| R2 / L31：resume 的退役等待拒绝 | `tests/dispatch/worker-follow-up-rounds.test.ts` (y) | 握住 tip 的 `ended` 超过 `workerRetireWaitMs` → invalidRequest「has not exited」、`dispatch.followUpFailed{stage:'retire'}`、无记录无 worker、tip 已被 D4 取消、锁与预约释放；同一 tip 在前任退出后重试 → 第 2 轮 resume 成功 |
| R2 主路径：resume 成功 | `tests/dispatch/worker-follow-up.test.ts` (y)、`tests/dispatch/worker-stream-json.test.ts`、`tests/dispatch/worker-backend.test.ts`（dsh-agent / cli-acp） | 后端拿到 tip 的 id 与修订简报；claude 真 spawn `--resume <round 1's id>` 且 stdin 消息带 `session_id`，修订是消息；dsh-agent：`registry.resume` 不 create、不带 cwd，工具在新 dispatch id 下重注册，修订是第一条 `followup`；cli-acp：`session/load` 带该 id、修订是 prompt；答案 `mode: 'resume'` |
| 入口的答案形状（J-14 / J-23） | `tests/tools/bot-tools.test.ts`、`tests/cli-acp/cli-follow-up.test.ts` | 工具 → `{ ok, dispatch_id, round, branch, mode }`，CLI → `{ dispatchId, round, branch, state, mode }`；resume 回落时两者都答 `fresh` |
| 两端一份契约（ADR-13） | `tests/backends/cli-prompt.test.ts` | `cliSection` 的 `dispatch-follow-up` 行带 `--mode <resume\|fresh>`、两种 mode 的取舍（「resume continues the previous round's agent session …」「fresh starts a new session that gets only a pointer …」）与「答案的 mode 说明回落」；`workerCliSection` 的 `prev-round` 行 |
| 客户端显示部分（R1 KEEP） | `tests/client-infra/worker-lineage.test.ts`（9 例）、`tests/client-infra/worker-approvals.test.ts`、`tests/client-infra/refusal.test.ts` | 徽章 `card.roundLabel`、`br-card--round` 缩进、「上一轮」面板（`aria-controls` / `id` 按本卡 dispatch id）与跳转链接在源码里；D4 取消读作「已被本轮修订接替」；`FollowUpLimit` 是自己的句子（兜底） |

### 待用户在真实客户端验证（第二版的新流程）

先 ⌘Q 完全退出应用再打开（后台一半改了：dispatch、三个后端的 worker 路径、存储记录的 `worker.sessionId` 写入、CLI 路由；刷新页面不够），再 ⌘R 一次让新客户端加载（卡上不再有「修订」框）。dsh-agent 的 resume 要宿主挂了会话持久化；没挂时下面 3 / 4 会答 `fresh`——那也是正确的回落，照 5 读。

| # | 操作 | 期望 |
|---|---|---|
| 1 ▶ 准备 | 让 bot B 派一个 worker（dsh-agent 的 B 用 `bot-rooms_dispatch`，外部 CLI 的 B 用 `bot-rooms dispatch`），任务里埋一个只有第 1 轮知道的细节（例如「把变量命名为 `flakyRetryCount`，别写进报告」），等它结束——成功 / 失败 / 未知 / 已取消都可以 | 卡上**没有**「修订」框，也没有「修订」按钮；记录里已有 `worker.sessionId`（dsh-agent 的 B 可在下一轮用答案反推：见 2） |
| 2 ▶ 人类引用 → B 决定（R1） | 在第 1 轮的 worker 卡上点「引用」，写「再补一个用例，顺便告诉我那个变量叫什么」，发帖 | B 被叫醒（引用 bot 卡片 = @ 它），它的回复上方有活动行；B 自己调 `bot-rooms_dispatch_follow_up { dispatch_id, revision, mode }`（dsh-agent）或跑 `bot-rooms dispatch-follow-up --bot-id … --dispatch-id … --revision "…" --mode resume`（外部 CLI；B 选 fresh 也行，见 4） |
| 3 ▶ mode = resume：worker 记得 | 2 里 B 选 `resume` | 答案 `{ …, mode: 'resume' }`；第 2 轮卡缩进一级 + 「第 2 轮 · 修订」+ 进行中；worker **不问就答出那个变量名** `flakyRetryCount`（它带着第 1 轮的完整上下文）；它的第一条消息就是修订（dsh-agent 的记录里两轮 `worker.sessionId` 相同） |
| 4 ▶ mode = fresh：按指引读取 | 再续一轮，让 B 选 `fresh` | 答案 `mode: 'fresh'`；worker 的会话是新的；它要么调 `bot-rooms_worker_prev_round`（dsh-agent）要么跑 `bot-rooms prev-round --dispatch-id <自己>`，然后才答出变量名（或答不出——fresh 本来就不带上下文，这是预期） |
| 5 ▶ 回落 | 对一个 `worker.sessionId` 为空的轮请求 resume：最简单是让第 1 轮的 open 失败一次（如把 bot 的后端参数临时改坏再改回）后续活；或删掉 claude / ccb-dev 的会话转录后再 resume | 答案仍是成功，但 `mode: 'fresh'`；B 的回复若提到「回落 / fresh」即说明它读了 `mode`；第 2 轮照常跑 |
| 6 ▶ 正在跑的 tip：静默取消 | 派一个长任务的 worker，趁它「进行中」让 B 对它续活（resume 或 fresh） | 正在跑的那轮变「已终止」、**卡内没有「已取消」回执行**、B 没被叫醒；等前任退出（≤ 10 s）后第 2 轮出现并开始工作；resume 时若前任 10 s 内没退 → B 得到 invalidRequest「the previous round's process has not exited …; try again」，**没有新卡**，稍后对同一 tip 重试即可 |
| 7 🔍 prev-round | 第 2 轮 worker 在跑时：dsh-agent 的调 `bot-rooms_worker_prev_round`，外部 CLI 的跑 `bot-rooms prev-round --dispatch-id <自己>` | 拿到上一轮任务 / 结局 / 报告 body / 最后几步 / `git log` 行；第 1 轮的 worker 调 → `previous: null`；简报的「Details on demand」点名了两者 |
| 8 ▶ 上一轮 | 在第 2 轮卡上点「上一轮」 | 就地展开：上一轮任务 · 结局 · 报告 · 分支；底部「跳到上一轮卡」→ 滚动到第 1 轮卡（折叠区先展开；未加载时 toast）；再点收起 |
| 9 ⛔ 上限 | 插件配置 `workers.followUpRoundsMax: 1`（⌘Q 重开）后让 B 对第 1 轮续活 | B 得到 `FollowUpLimit`（「this task already has 1 rounds (limit 1); start a new task」），没有新卡、第 1 轮不动；B 的回复说明到了上限 |
| 10 ⛔ 拒绝 | 让 B 对已被续过的旧卡（非 tip）续活；手工删掉链根的 worktree 目录后续活 | 前者 invalidRequest 并指出 tip 的 id（B 应去最新一轮）；后者 WorktreeFailed「round 1's worktree … is gone; start a new task」，running 的 tip 不动 |
| 11 📜 回执 | 第 2 轮失败 / 超时 / 被「取消派工」 | B 收到的回执行写「[round 2 · revision of <根任务>] <修订>」；人类取消的那轮有「已取消」回执（与 D4 的静默取消不同） |
| 12 🤖 外部 CLI 的 B 的令牌 | 用 worker 的 token 跑 `bot-rooms dispatch-follow-up …` | `unauthorized`（续活只属于 bot 的令牌） |
| 13 🪟 旧客户端 | 不刷新页面的旧界面下发生一次续活；在旧界面的卡上点残留的「发出修订」（若还有） | 前者：旧客户端把第 2 轮卡当普通 worker 卡（无徽章 / 缩进）；后者：`dispatch.followUp` 被 host 拒（invalidRequest，toast），什么都没开；⌘R 后卡上没有框了 |

### 第一版的记录（历史，2026-12-22）

第一版的自动化（942 → 953 → 949）与真机清单针对「修订」框 / 三入口 / 带一行摘要的简报，已被第二版取代；清单从未执行过。保留的事实：独立验证第一轮 **FAIL**——配置的上限没有生效（`host/app/index.ts` 传给派工模块的键写成 `workerFollowUpRoundsMax`，而 `DispatchDeps` 读的是 `followUpRoundsMax`），修复后新增 (c')（配置 2 → 第 3 轮被拒且文案含 `limit 2`），非真实全量 949 / 949。

### 独立验证（第二版，2026-12-23）

**PASS**，附一条低危缺陷已修：dsh 自带 agent 的 worker 被有界取消后，`ended`（= 运行链）在 `agent.dispose()` 完成前就 resolve（第二个 `finish` 调用直接返回）——恢复会话可能在旧 agent 还没真正释放时开始（后果只是恢复失败退回 fresh，不会两个写者）。修复：`finish` 记下 dispose 的 promise，重复调用等同一个；新增 `tests/dispatch/worker-backend.test.ts`「`ended` waits for the real dispose」（去掉修复即红）。非真实全量 **975 / 975**。

另修一条测试竞态：`tests/dispatch/worker-stream-json.test.ts`「F14 for a resumed round」在记录变 `unknown` 的瞬间就读 `dispatch.settled` 日志，而日志写在回执入队之后，满负载下约 1/3 概率读空 → 改为等待。全量连跑 3 次 975 / 975。

## 设计 011 · 分叉回合 + 每会话工作副本（2026-12-23，第二版）

设计 `docs/arch/011-fork-turns-and-session-worktree.md`（第二版，§10 三个问题已答），实现决定见 `DECISIONS.md` M。协议 / 存储 / 调度器（ScriptedBackend）/ 三个适配器的分叉路径（假 CLI、假注册表、假 ACP agent）/ 会话副本（FakeWorktree + 真 git 的适配器用例）/ 删除与启动清孤儿 / 派工默认仓库 / 正文前言 / 客户端纯函数与 locale 由自动化覆盖；**界面这一半（「分叉 n」徽标、占位三句、成员行文案）还没有在真实客户端上看过**，组件在 Node 里渲染不了（E.2 同款）。**真机**（2026-12-24 探针修正）：真实 ccb-dev 2.7.1 的健康 fork 子进程在读 stdin 之前 8 s 零帧、拒绝的 1.5–2 s 内吐 error result 并 exit 1——原「open 等 init」契约因此在真机上把每条健康分叉等成拒绝，已改为首三件竞速（M-43）；真机验收仍待用户：该 open 握手端到端、分叉首条不带 `session_id` 的 stdin 消息被接受、真实 dsh 对活父会话的 `registry.create` 分叉、真实 ACP agent 的 `session/fork`、真实 CLI 从副本 `--resume <id>` 找回归档的转录。S6 后非真实全量 **1059 pass / 0 fail**（S1 986 → S3 1021 → 各片累加；基线 976），约 32 s；各片 `pnpm typecheck` 0 错、`pnpm build` 通过（S6 只改文档）。变异验证按片记录在 `DECISIONS.md` M.4（S1 五处、S3 的 `forkInitWaitMs` 挂死、S4 由真 git 用例抓到的两处）。

### 自动化覆盖了什么

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| F6 / N7（存储）：`sessions[]` 只加 `worktreePath?`，`sessionId` 仍必填；回合记录不加 `fork` | `tests/storage/domain-spec.test.ts`、`tests/backends/session-key.test.ts`、`tests/protocol/turn-forks.test.ts` | 旧行（无键）可解析；带路径的条目往返；回合记录里出现 `fork` 键被剥掉（钉死「不持久化线别」）；`withSessionEntry` 带路径一次写（一个完整条目、别的房间不动）、不带路径保留同房间既有路径、换种类丢路径；DTO `fork` 正整数（0 / 负 / 小数 / 字符串被拒）、`queuedReason` 三值往返、旧条目逐字不变、两个 LIMITS 是用户的数 |
| F2（配置）：`turns.maxForks` | `tests/scaffold/host-entry.test.ts` | 默认 = `LIMITS.turnForksMax`、用户值 0 保留、> 8 被拒（读 lib/，需先 `pnpm build`） |
| N1 / N2 / §4.1：主线忙、可分叉 → 第二回合立即为 fork 1；第三条 fork 2；第四条排队并在任一分叉结束时补位 | `tests/turns/fork-lines.test.ts` (a)(b)(c)、`tests/app/post-flow.test.ts`（设计 011 F1 两帖并行各归其帖） | 主线槽不动、看板条目带 `fork: 1` / `fork: 2`、`lines-full` 原因、补位后再分叉；真组合根 + ScriptedBackend 两帖并行、回复各落自己的帖 |
| F7 / L3 / L4：`forkable=false` → `no-fork`；`maxForks 0` → `lines-full`；两者都在主线空出后照旧作为主线跑 | `tests/turns/fork-lines.test.ts` (d)、`tests/app/post-flow.test.ts:75`（I2 改口径：不能分叉时第二回合仍在第一回合之后） | 排队原因到达线；之后的主线投递不带 `fork` |
| N3 / §10-1（线只在内存）：分叉 done 后看板仍带 `fork: n`，`releaseMemoryOf` 后消失；同一 opId 重试走主线不带 `fork`；重建 turns 后同一 done 行无 `fork` 键 | `tests/turns/fork-lines.test.ts` (k)(a)(g) | `freeFork` 不删 `lineOf`、认领主线时删、`retry` 无分叉清理代码；分叉正文以前言开头、主线没有；被拒的分叉后来作为主线跑也没有 |
| N6：分叉的审批 / 提问 / 活动归分叉回合，主线 sink 仍槽位优先 | `tests/turns/fork-lines.test.ts` (e)、`tests/backends/claude-stream-json-fork.test.ts`（N6）、`tests/cli-acp/cli-acp.test.ts`（N6 / L8） | 分叉 sink 只认自己的 opId；stream-json 分叉子进程的 token 带 `turnOpId`，提问 / 权限请求落分叉自己的队列（去掉路由 → 落主线）；ACP 按 `params.sessionId` 路由 |
| L8：清空 / 删房间 / 删 bot 时分叉在跑 | `tests/turns/fork-lines.test.ts` (f)、`claude-stream-json-fork.test.ts`（disposeRoom）、`dsh-agent-fork.test.ts`（L8）、`cli-acp.test.ts`（N6 / L8） | `cancelRoom` 结算主线与分叉、两条线都回来、`hasPending` 为假；三个适配器 `disposeRoom` 连分叉一起关、分叉先于主线取消 |
| L2 / N11：分叉 open 被拒 → 回队头不失败、attempts 不变、不再二次分叉、重推 `trunk-busy`；最终拒绝 → 键 `forkless`、下一条 `no-fork` 且不再尝试；可重试拒绝归队后立即 `pump`（M-44） | `tests/turns/fork-lines.test.ts` (g)(g′)(u)、`claude-stream-json-fork.test.ts`（L2 / L20 / 握手三态）、`dsh-agent-fork.test.ts`（L2 / L20）、`cli-acp.test.ts`（fork-refuse） | 可重试拒绝只按回合记、最终拒绝按会话键记（`retryable: false` 的 `BackendOpenError`）；claude：exit 1 带尾巴、消息前不吐 init 的拒绝立即返回、静默窗口后仍活接受、外来 cwd 最终；dsh：无已完成回合可重试、无 `turnBoundaryOf` / 外来 cwd 最终；ACP：method-not-found 最终、其它可重试 |
| L5：分叉投递崩溃 | `tests/turns/fork-lines.test.ts` (h) | failed、线归还、下一条触发再分叉 |
| L9：分叉 open 在途时清空 / 遗忘 | `tests/turns/fork-lines.test.ts` (l)、`dsh-agent-fork.test.ts`（L9） | 迟到的分叉会话关闭、不缓存、不投递；回合仍 reserved → 回队头作为主线重投；dsh 的 `cancel` 在 deliver 前 → 立刻 dispose，之后 deliver 抛 `TurnCancelled` |
| L10 / 分歧十一：名额驱逐不选有活分叉的键；全忙时新键 open 到 `turnWallMaxMs` 后 `BackendOpenError`；分叉不占 `maxOpen`、`releaseFork` 不唤醒容量等待者；全局上限 `maxOpen × maxForks` → `lines-full` | `tests/turns/fork-lines.test.ts` (i)(j)(n) | 受害者过滤算上 forks；等待者到点失败可重试；满名额下分叉照跑、容量等待者不被空醒；全局上限在纯函数上钉（组合根里该界不可达，M.4） |
| L11：主线先结束、分叉续跑、队首成主线 | `tests/turns/fork-lines.test.ts` (m) | 新回合占主线槽、旧分叉继续、两条回复都落 |
| §4.1 / §4.6：分叉 settle 后排队回合的 `reserved` 重推带新原因；主线 open 在途 → `trunk-busy`，open 返回后分叉 | `tests/turns/fork-lines.test.ts` (o)(p) | `lines-full` 消失后重推；预约事件早于入队的回合经 `pushFifo` 重推拿到第一个原因 |
| L1 / L21 / 分歧三（审查修订 2026-12-23）：`canFork`（永久）与 `forkReady`（瞬态，并入 `trunkReady`）拆开；`onSession` 落地 → `sessionIdLanded` 重推 + pump | `tests/turns/fork-lines.test.ts` (n)(q)(r)、`tests/backends/claude-stream-json-fork.test.ts`（canFork / forkReady）、`dsh-agent-fork.test.ts`、`tests/cli-acp/cli-acp.test.ts` | 支持分叉但未就绪的后端读 `trunk-busy`，永不 `no-fork`；stream-json 形状的 id 在首轮投递中落地（带副本 / 不带两支）→ 排队回合当场分叉、SSE 上过时的 `trunk-busy` 重推消失；三适配器各自的 ready 事实 |
| §4.1 pump 循环（审查修订）：每次认领后重推并再判队首；被拒后取消的 reserved 分叉不带徽标 | `tests/turns/fork-lines.test.ts` (s)(t)(g″) | 主线 open 期间排队的两条在 open 返回后同一次 pump 都分叉；被拒的队首接过主线时后面那条同一次 pump 分叉；`settle` 删掉仍 reserved 回合的 `lineOf` |
| §4.2 ⑥ / ⑦：分叉的看板 `done` 不早于回复帖；009 回执给忙 asker 也分叉、分叉回复再交接 → `handoffEvaluated`；两个 delivered 交接回合 → `AmbiguousPendingHandoff` | `tests/app/post-flow.test.ts`（§4.2 ⑥ / 009 两例）、`tests/tools/bot-tools.test.ts` | 先 settle 再落回复帖；回执回合作为分叉跑、回复里再 @ 被评估；`handoff_reply` 不带 `handoff_id` 被拒并点名两封邮件，带上放行 |
| 分歧七：分叉正文前言 | `tests/domain/turn-body.test.ts`、`tests/turns/fork-lines.test.ts` (a)(g) | 前言在 `</quoted_room_history>` 之后、指令之前，四句逐字；post / 交接（带自己的回复注记）/ 唤醒 / 两种回执都以前言开头；主线永远没有 |
| F7（stream-json）：`--resume <trunk> --fork-session`、init id 不写行、两子进程并行；`canFork` | `tests/backends/claude-stream-json-fork.test.ts`（7） | argv 与 cwd = 主线 cwd；行里只有主线 id；分叉回复 `Fork reply for …`；用户参数里的 `--fork-session` 被丢弃；`canFork` 在首个回合前为假 |
| F7 / 分歧十（dsh-agent）：`registry.create` 带 `parentSession` / `isSeeded` / `inheritedEventCount = boundary + 1` / 真 `buildForkSeed`、无 `parentSource`；`canFork` 随 `turnBoundaryOf`；`completedBoundaryOf` 是宿主的规则 | `tests/backends/dsh-agent-fork.test.ts`（5） | 假注册表收到全部参数、`seed` 含完成前缀；首轮运行中 `canFork` 假、结束后真；无 `turnBoundaryOf` 的注册表假且 open 最终拒绝；`completedBoundaryOf` 的边界取法 |
| F7 / 分歧八（cli-acp）：`canFork` 随广告、`session/fork` 带主线 id、同连接 | `tests/cli-acp/cli-acp.test.ts`（3） | `session/new` 应答前假、广告后真；请求 `session/fork { cwd, mcpServers, sessionId }`；不广告 → 假且 open 最终拒绝、不 prompt；分叉 Live 共享主线的子进程 |
| F3 / N7 / C3：副本先于首次 open 建、会话生在副本里、行条目在 id 落地时**一次写** `{ roomId, sessionId, worktreePath }` | `tests/turns/session-worktree.test.ts`（主例、restart、session cap） | `openHook` 断言 open 之前行无条目、之后恰一次写；重启后条目的路径就是会话 cwd、不再 prepare；名额驱逐不碰条目与目录、下回合在副本里续 |
| F5 / N8 / L12：存量条目住房间目录；非仓库目录；`prepare` 失败 | `tests/turns/session-worktree.test.ts`（3） | 无路径 → 不 prepare、不调 git；非仓库 → 每目录一次 `session.worktreeUnavailable`、条目无路径；从未提交的仓库 → 房间目录 + 带原因的日志一次 |
| L25：首次 open 失败 → 副本立即删、行无条目、下次重新 prepare（新短 id） | `tests/turns/session-worktree.test.ts` | 目录回去、`session.worktreeDiscarded`、第二次 prepare 的分支名不同 |
| L13（两种形状）：id + 路径写失败 | `tests/turns/session-worktree.test.ts`（2） | dsh-agent / cli-acp 形状：会话关、副本删、房间目录重开一次、回合照常投递（不计 attempts）；stream-json 形状（id 在首个 init 帧、`markDelivered` 之后落地）：投递 `TurnFailed` → failed 可重试、副本删、重试在房间目录 |
| 清空 / 离开房间撞上 prepare 在途 | `tests/turns/session-worktree.test.ts`（2） | 清空：迟到的目录回去、仍 reserved 的回合在新代数下重开一次；bot 离开：目录回去、什么都不开（回合留 reserved，M-29） |
| L16 / L17 → L12（审查修订）：行里的副本目录被手删 → 替换（`exists` 为假、`session.worktreeMissing` 一次、`remove` 抛 → `prune`、新副本、id + 新路径一次写）；换到非仓库目录 → `replace` 计划（旧会话关、条目 + 旧目录删、新 id 无路径） | `tests/turns/session-worktree.test.ts`（+2）、`tests/turns/worktree-paths.test.ts`（纯 +3） | 开在新副本 / 房间目录而不是被删的目录；行与 cwd 一致；`cwdPlanOf` 的 `exists === false` / `root === undefined` 两支 |
| 换绑后端种类在同一房间（审查修订，L13）：`sessionEntryOf` 按 `knownSessionOf` 的规则认种类 | `tests/app/room-sessions.test.ts`（+2） | 换绑 + 重启：新种类 prepare 自己的副本、旧条目的目录在旧适配器关过之后才删、新条目带新路径；换绑后旧会话仍在缓存：新种类不被塞给旧种类的会话 |
| N13 / L17 / L26：子路径变体 | `tests/turns/session-worktree.test.ts`（5）、`tests/turns/worktree-paths.test.ts`（纯） | 房间目录是仓库子目录 → `prepare` 收到仓库根、cwd = 副本里的子路径；子路径未跟踪 → 副本根 + 一次 `session.worktreeSubpathMissing`；符号链接房间目录 → 仍建副本、cwd 是真实子路径；同仓库挪动 → 副本不变、cwd 换；换到别的仓库 → 旧会话关、副本与条目去、新副本 |
| N9 / §10-3：`.git/info/exclude` | `tests/backends/git-worktree.test.ts`（真 git，3） | 两次 prepare 后恰一行 `.agents/worktrees/`、`git status` 不列副本目录；写失败只是一条日志、`prepare` 照常（L27）；分支 `bot-rooms/<bot>-<hex>` 在 HEAD 上、remove 后分支仍在（F3）；目录被手删 → `prune` 后 `worktree list` 不再列出（L15）、`repoRootOf` 答真实根 |
| §4.4：替换 → 删副本（目录删、分支留）、行先目录后、换绑后端种类、启动清孤儿 ①②③ | `tests/app/room-sessions.test.ts`（+5）、`tests/app/remove-room-bot.test.ts`（+1） | remove / removeMember / clearHistory → 条目消失、目录在行写之后删、分支留；行写失败 → 什么都不删、条目留给启动清孤儿（Z-1 不变）；换绑 → 旧适配器 disposeRoom、副本删；删房间条目先删目录、孤儿 bot 行的副本先于行删、无记录的副本删、有记录的保留、派工目录不碰、同一仓库只 `list` 一次；删 bot → 行里每个（含已驱逐、不在缓存的）副本目录删、且在行删之前 |
| N12：派工默认仓库 = 副本根；显式 `repo` 落在副本之内 → `NotYourRepo` | `tests/dispatch/dispatch.test.ts`、`tests/domain/repos.test.ts` | 子路径变体下默认也是根；副本内（含根）被拒；缺省（无副本）规则不变 |
| N12 / L26（审查修订）：`dispatch.start` 把 `repo` / 房间目录 / bot 目录 / 副本列表 realpath（`realpathDeep`）后再问 `repoAllowed` | `tests/dispatch/dispatch.test.ts`（+1）、`tests/turns/worktree-paths.test.ts` | 经符号链接拼出的会话副本路径被拒；经符号链接指向房间目录之下的仓库放行（不存在的尾段经最深存在的祖先解析） |
| N9 / L27（审查修订）：exclude 读改写按文件串行；`.agents/worktrees` 布局单一事实（`WORKTREES_DIR`） | `tests/backends/git-worktree.test.ts`（+1） | 同一仓库 8 个并发 `prepare` × 20 轮，人类自己的 exclude 行不丢、我们的行恰一条（去掉串行即红，已做变异） |
| N12 / L29（独立核对修复，M-41）：派工副本是会话副本的**兄弟**——`prepare(repo)` 的基点 = `repo` 的 HEAD，落点 = 主仓库根（`--git-common-dir` 的父目录），不是 `<repo>/…` | `tests/backends/git-worktree.test.ts`（+1，真 git）、`tests/dispatch/dispatch.test.ts`（+1，真 git 经组合根） | 从 linked worktree 与主仓库两侧 `--git-common-dir` 都答主 `.git`；worker 目录在主仓库根之下、不在副本之内、HEAD = 副本的提交；`worktree remove --force <副本>` 后 worker 目录完好、`worktree list` 无 `prunable`；exclude 一行在主 `.git`（落点改回 `${repo}/…` → 两例红，已做变异） |
| M-18 / M-42 / M-43（独立核对修复 + 真机修复）：分叉握手计时器可取消——init / 退出 / 静默窗口任一生效就 `clearTimeout`；不再等 init，改为首三件竞速（`forkHandshakeMs`，默认 5 s）：真机 ccb-dev 2.7.1 fork 读到首条 stdin 才吐 init → 静默窗口接受、deliver 写消息、run 完成、N4；消息前 exit 1 的拒绝仍是可重试 `BackendOpenError` | `tests/backends/claude-stream-json-fork.test.ts`（晚 init / 静默 / 计时器不泄漏三例，+2） | 两次成功分叉、子进程退出后 `process.getActiveResourcesInfo()` 的 `Timeout` 数前后相等（改回 `sleep` 竞速 → +1 每分叉，红，已做变异）；晚 init 用例断言 open 经 `forkHandshakeMs` 才放行、消息不含 `session_id`、init 只记分叉 Binding；L2 拒绝用例照旧 |
| M-44（真机修复）：分叉可重试拒绝归队头后立即 `pump`——trunk 在 fork open 在途时先 settle，回合随后作为主线投递并 `done`、`queuedReason` 清空、fork 尝试恰一次 | `tests/turns/fork-lines.test.ts` (u) | 用 deferred 握住 fork open → 释放并等 trunk done/槽空 → 可重试拒绝 → 等待 delivered/done；去掉拒绝 catch 的 `pump` 即红（已做变异） |
| §4.5：客户端纯函数 | `tests/client-infra/activity-model.test.ts`（+2）、`tests/client-infra/locale.test.ts`（+1）、`tests/client-infra/subscribe.test.ts` | 徽标部件只在 `entry.fork` 存在时出现（reserved / 主线 / 重启后无）、摘要部件不变；占位键按状态 × 原因（zh + en 文案）；四个新键 parity、占位符、共同词干 + 括号原因、`trunk-busy` 中性；成员行文案 |

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（后台一半改了：turns、三个后端、会话行、启动清孤儿、dispatch；刷新页面不够），再 ⌘R 让新客户端加载。准备：一个房间，工作目录是一个**已提交过**的 git 仓库（子路径变体：仓库的某个子目录）；至少一个 dsh-agent 或 claude-code / ccb-dev 的 bot（这两类能分叉；ACP agent 看 4）。

| # | 操作 | 期望 |
|---|---|---|
| 1 ▶ 分叉 | 让 bot 跑一个长任务（如「读一下 README 再统计 src 行数，最后写一段总结」），趁它还在工作 @ 它第二件事 | 房间同时出现**两条**该 bot 的运行行：主线一条，另一条头部带徽标「分叉 1」；两者各自活动行各自走秒表；两条回复各落各的帖，**分叉的回复只答第二件事**（前言起作用的证据：它不重复答主线的任务）；主线的回复也不提第二件事 |
| 2 ▶ 分叉 2 | 趁两条都在跑再 @ 第三件事 | 第三条运行行「分叉 2」；三条并行 |
| 3 ⏳ 线满 | 再 @ 第四件事 | 没有第四条运行行；输入区上方占位读「{name} 的主线在忙 · 排队中（线数已满）」；任一分叉结束后它立即接上那条线、占位消失、徽标出现 |
| 4 ⏳ 原因 | 换一个 ACP（cli-acp）agent 的 bot（如 `ws acp`）做 1；或在它首个回合还在跑时 @ 第二件事 | 前者若 agent 不广告 `session/fork`：占位「…（后端不支持分叉）」，主线结束后才跑；若广告：分叉照 1。后者（主线首轮未完成，dsh 无可分叉边界 / 主线会话还在开）：占位「{name} 的主线在忙 · 排队中」（中性），主线空出后照旧 |
| 5 🪵 副本 | 房间工作目录是仓库；对该房间**新建**一个会话（清空聊天记录后 @ 一次，或新建房间）并让 bot 跑 `pwd` | bot 报的路径是 `<仓库根>/.agents/worktrees/bot-rooms-<botId>-<12 位 hex>`（子路径房间：`…/bot-rooms-…/<房间目录相对仓库根的路径>`）；人类在房间目录 `git status` 干净（`.agents/worktrees/` 被 `.git/info/exclude` 的一行隐藏，`cat .git/info/exclude` 能看到它，恰一行）；`git worktree list` 列出它、分支 `bot-rooms/<botId>-<hex>` |
| 6 🪵 存量 | 升级前就有会话的房间（不清空）@ 它 | `pwd` 仍是房间目录（存量不迁移）；清空聊天记录后下一次才得到副本 |
| 7 🧹 替换 | 在副本存在的房间点「清空聊天记录」 | `git worktree list` 不再列它、目录消失；`git branch --list 'bot-rooms/*'` 仍有那条分支（F3）；下一轮会话得到新短 id 的新副本。移出成员 / 删房间 / 删 bot 同样删目录 |
| 8 ⚙️ 关分叉 | 插件配置 `turns.maxForks: 0`（⌘Q 重开）后做 1 | 没有分叉，占位「…（线数已满）」，主线结束后才跑第二件；**副本仍在**（5 不变——`0` 不是副本的开关） |
| 9 🔄 重启 | 一条分叉回复落地后 ⌘Q 重开 | 那条回复上方的摘要行没有「分叉 n」徽标（线别只在内存，§10-1 接受）；重启前 delivered 的分叉按 F18 变 unknown（与主线同款） |
| 10 👥 成员行 | 「设置」页签成员表的工作目录列 | 文案「在房间目录的副本里工作」（非仓库的房间也这么写——略偏，M-34；按钮仍揭示房间目录，不是副本） |
| 11 📮 派工 | 让有副本的 bot 派一个 worker（`dispatch` 不带 `repo`） | worker 的 worktree 从**副本根**（而不是人类房间目录的 HEAD）开分支——worker 看得到 bot 在副本里的提交；带 `--repo <副本内路径>` 被拒 `NotYourRepo` |
| 12 🧪 真实分叉握手 | 真实 ccb-dev 分叉期间看 dsh 的 stderr（`DSH_BOT_ROOMS_DEBUG=1`） | 2026-12-24 探针：健康 fork 子进程读 stdin 前 8 s 零帧、拒绝 1.5–2 s 吐 error result exit 1 → 实现按 M-43 改为首三件竞速（`forkHandshakeMs` 5 s 静默窗口）；`backend.fork { resumed: … }` 约 5 s 内出现、`turn.fork { line: 1 }` 正常落地且回复完成；消息前 exit 1 的拒绝仍是 `turn.forkRefused` 可重试并立即 `pump`（M-44） |
| 13 🪟 旧客户端 | 不刷新页面的旧界面下发生一次分叉 | 旧客户端把分叉当普通运行行（无徽标）、排队占位读「思考中」；⌘R 后恢复 |

## 交接链深度（2026-12-25，`DECISIONS.md` O）

真机 room_f70904a9a1c8（issue 修复房间）：16 条交接回合全是 `depth: 1`，回合记录文件名 43 → … → 253 字节后 handoff-eval 抛 `ENAMETOOLONG`，房间显示「交接未完成」。两个根因：`handoffEval` 在邮件提交前预约、`turnDepth` 读不到源回合（上限从未生效）；邮件 id 每跳嵌套整个源 id、无界。修复：预约方显式传 `depth`、`mailId` 过 96 码元用 `hash16`、新配置 `handoffs.depthMax`（默认 3，硬上限 64；该房间配 32）。

### 自动化覆盖了什么

| 不变量 / 失败路径 | 测试 | 覆盖 |
|---|---|---|
| O-1：3 跳链深度 [1, 2, 3]，默认上限下第 4 个 @ 无人被唤；`handoffs.depthMax: 5` → [1..5]、第 6 个无人 | `tests/handoff/handoff-depth.test.ts`（经真实组合根） | 变异：去掉 `handoffEval` 传入的深度 → 4 条红（含本例） |
| O-1：拒绝回执保持源回合深度；009 回执 = 源 + 1（失败回合自身深度，O-2） | `tests/handoff/handoff-depth.test.ts`、`tests/handoff/handoff-receipt.test.ts` (a)(h)（既有） | Bob depth 1 → 结果回合 depth 1；Carol 在 depth 2 失败 → Bob 回执 depth 2、正文无「depth limit」 |
| O-3：30 跳链每封邮件 ≤ 96、每个操作 id ≤ 150、文件名 ≤ 255、过 `assertSafeKey`；短链前两跳逐字不变；同一源同哈希（固定串钉死）；30 跳键存储往返含重启；host 路径第三跳哈希 | `tests/domain/handoff-ids-cards.test.ts`、`tests/handoff/handoff-depth.test.ts` | 变异：去掉 `mailId` 的界 → 4 条红 |
| O-4：`handoffs.depthMax` 默认 3、用户值 32 保留、0 / 65 被拒；`plan` 读配置值；回执正文「depth limit (N)」用配置值 | `tests/scaffold/host-entry.test.ts`（读 lib/，需先 `pnpm build`）、`tests/handoff/handoff-depth.test.ts`（`handoffDepthMax: 2`）、`tests/domain/handoff-receipt.test.ts` | 变异：`plan` 不传 `depthMax` → 2 条红 |

非真实全量 **1087 pass / 0 fail**（基线 1075，+12；三次全量里一次 `tests/backends/claude-stream-json-fork.test.ts` 的计时器计数用例在满负载下偶发红——该进程不含本轮改动，单跑 3/3 绿）；`pnpm typecheck` 0 错、`pnpm build` 通过。

### 待用户在真实客户端验证

先 ⌘Q 完全退出应用再打开（改了 host）。插件配置加 `handoffs.depthMax: 32`（README「Plugin config」表里其它键所在的位置），⌘Q 重开。

| # | 操作 | 期望 |
|---|---|---|
| 1 ▶ 长接力 | issue 修复房间：「开始。按人设排期。」 | 维护者 → 工程师 → 维护者 → 审查者 … 的交接帖「已交接给 X」连续落地，不再出现「交接未完成（ENAMETOOLONG）」；`DSH_BOT_ROOMS_DEBUG=1` 的 stderr 里 `turn.reserved` 的回合 id 自第 3 跳起形如 `turn:mail:<16 位 hex>:bot_…`（不再逐跳变长） |
| 2 🔢 深度 | 存储目录 `turns/` 下新写的交接回合记录，`depth` 逐跳 +1（1、2、3、4 …） | 修复前写的 16 条仍是 1（O.2 已知限制 (1)），不迁移 |
| 3 ⛔ 上限 | 一条链到第 32 次交接 | 第 32 跳的回复再 @ 人时无人被唤，无「交接未完成」帖；若该回合失败，回执正文写「depth limit (32)」 |

## 问题修复 #28 · cli-acp 开会话失败带退出码与打码后的 stderr 尾（2026-12-25）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| cli-acp 适配器（`tests/cli-acp`） | `tests/cli-acp/cli-acp.test.ts` | 假 ACP 子进程在 `initialize` 后、`session/new` 期间向 stderr 写一行（含铸出的 CLI 令牌）并退出码 3 → `open` 以 `BackendOpenError(protocol)` 拒绝，`error.message` 含 `agent exited with code 3`、stderr 原行与 `[token]`，不含令牌原串；`String(error) === error.message`，无 `BackendOpenError: BackendOpenError` 双重前缀；spawn 的 stdio 为 `stderr: 'pipe'`，控制台转发的行同样打码 |
| 组合根与失败帖（`tests/app`） | `tests/app/cli-acp-open-failure.test.ts` | 经真 `createBackends` + `createApp` 的 cli-acp bot（`issueToken` 铸令牌）开会话时同一假进程退出 → 回合失败帖含 `backend open failed`、`agent exited with code 3`、stderr 原行与 `token=[token]`，不含令牌原串，不含 `BackendOpenError: BackendOpenError`，只出现一次 `BackendOpenError(protocol): session:` 前缀 |
| 共享 stderr 抽取 | `tests/backends/claude-stream-json.test.ts`（既有） | `tapStderr` 抽到 `host/backends/process.ts` 共用后，stream-json 的崩溃 / worker 失败原因（stderr 尾、打码、上限）用例全部仍通过，行为不变 |

全量：`pnpm typecheck` 0 错、`pnpm build` 通过，非真实全量 **1077/1077** 通过。

变异验证：把 cli-acp spawn 的 `stderr: 'pipe'` 还原为 `'inherit'` → 两条新用例红（既有 worker 的 stdio 断言也红）；把 `BackendOpenError.toString()` 覆盖去掉 → 两条新用例红（分别断在 `String(error) === error.message` 与「one prefix only」）；均已改回后全绿。

### 待用户在真实宿主验证

先 ⌘Q 完全退出应用再打开（后台改了 `host/backends/cli-acp/index.ts`、`host/backends/process.ts`、`host/ports.ts` 与改用共享 `tapStderr` 的 `host/backends/claude-stream-json/index.ts`；不含界面，不用 ⌘R）。

- 让一个 cli-acp bot 的开会话故意失败（例如错地址或无凭据）：回合失败帖上能看到退出码或信号与 stderr 尾巴，而不是只有 `peer closed the stream`。
- 若子进程在 stderr 里打印了它自己的 CLI 令牌：帖上与宿主控制台里显示 `[token]`，不出现令牌原串。
- 失败帖的 `BackendOpenError(protocol): …` 只出现一次前缀，没有 `BackendOpenError: BackendOpenError(protocol): …` 相叠。

## #4 派工 worktree 清理 + worker 进程组终止（2026-12-25）

验收口径按维护者裁定 A 改为「**续活链关闭后无残留**」；单轮可续的派工保留 worktree 是预期行为（设计 010 D2，见 `DECISIONS.md` R-1）。

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 派工 worktree 清理（`tests/dispatch`） | `tests/dispatch/worktree-cleanup.test.ts`（7） | 前序轮结算保留共享目录；最终允许轮 `report` 成功——记录 succeeded、卡片 done 之后才 `remove`，且只删一次；最终轮人类取消——worker cancel、记录 failed、卡片 terminated 之后才删；sink `idle` → unknown 与 `failOpen` 各删一次且不与失败归还双删；`cancelRoom`（非清空）与 `cancelBot` 关闭所有链（运行中与已结算）且共享目录只删一次；`history cleared` 只取消 worker、保留记录与目录；`purgeOrphans` 先删记录再删目录、保留房间的派工不动；`remove` 失败只记 `dispatch.worktreeRemoveFailed`、不影响结算，重启 `recover()` 重试；目录被手删 → `remove` 抛后 `prune(<root>)`、不记失败；真 git：最终轮后目录消失、分支仍在、`worktree list` 不再列出、主检出干净 |
| 进程组终止（`tests/dispatch`） | `tests/dispatch/worker-tree-cancel.test.ts`（2） | 测试替身 `tests/cli-acp/helpers/node-spawn.ts` 对齐生产（detached 进程组、SIGTERM → `graceMs` SIGKILL、等整组）；真实 stream-json 后端 + 假 worker（忽略 SIGTERM、同组孙进程）取消后父进程与孙进程都不在、无 `dispatch.cancelResidual`、非最终轮 worktree 保留；worker `ended` 超过 `workerRetireWaitMs` 记 `dispatch.cancelResidual { dispatchId, botId, waitMs }`，不含 env / 令牌 |
| 回归 | `tests/dispatch/worker-follow-up-rounds.test.ts` (k) 等全量 `tests/dispatch` | 删房间关闭续活链 → 共享 worktree 归还一次、`purgeOrphans` 不重复删；既有 follow-up / 终止 / 回执用例保持绿 |

变异验证：`closeLineage` 去掉删除 → `worktree-cleanup.test.ts` 5 例红；测试替身的组信号改为只杀直接子进程 → 同组孙进程残留用例红；去掉 `dispatch.cancelResidual` 日志 → 残留用例红（均改回后全绿）。`pnpm typecheck` 0 错、`pnpm build` 通过；非真实全量 **1096/1096** 通过（约 33 s）。

### 已知限制（未验证 / 本轮不做）

- 另起进程组的孙进程（`setsid` / `setpgid`）不在组信号范围，杀不到；dsh handle 不暴露 pid，按 ppid 走树需改 dsh seam 或自管 spawn（`DECISIONS.md` R-6，`REPORT.md:114` 的真机 ccb-dev Bash 子 shell 即此类）。
- 长期无人续的链不按时效自动清扫（V-3 数据丢失风险，另议）。
- 残留记录只在宿主日志 `dispatch.cancelResidual`，worker 卡不显示（本轮不做，由维护者决定）。
- 按要求不做真机验证；改动在 `host/dispatch` 与测试替身，未动协议 / 表结构 / `client/`。

## 问题修复 #3 · 已取消帖作者显示名字（2026-12-25）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 组合根 · 删 bot 路径（`tests/app`） | `tests/app/remove-room-bot.test.ts` | 新用例「D-20: a live turn's late cancel notice after bots.remove keeps the bot's name, not its id」：Ada 的回合处于 `delivered`（假适配器的投递未结束）时先移出房间再 `bots.remove` → 迟到的取消帖逐字为「Ada 的回合已取消（bot removed）」而非 `bot_…`，并打 `room.botNameFallback` 日志（`botId` / `roomId` / `turnOpId`）。兜底表进程内按 (bot, 房间) 分键，只记删时 `delivered`（仍会落 `turn-finished` 帖）的回合，帖写出后删键；`roomGone` 与「R5 已清记录」分支都会丢弃该房间的键 |
| 既有取消路径（`tests/turns`，回归） | `tests/turns/remove-room-bot.test.ts:335` | `turns.cancelBot` 时 bots 行仍在 → 系统帖仍为「Ada 的回合已取消（…）」，保持绿（普通取消不受影响，名字本来就直接写入文案） |

全量：`pnpm typecheck` 0 错、`pnpm build` 通过；rebase 到 `main` 61441cc 后非真实全量 **1088/1088** 通过（分支 `fix/3-cancel-author-name`，提交 808bd63，已合入 `main` 5aac262）。

变异验证：把 `host/rooms/index.ts` 的 `const name = bot?.name ?? removed?.name ?? turn.botId` 改回 `bot?.name ?? turn.botId`（去掉兜底）→ 新用例红（1087/1088）；改回后全绿。

### 待用户在真实宿主验证（仅主机，不含界面）

先 ⌘Q 完全退出应用再打开（后台改了 `host/bots/index.ts`、`host/app/index.ts`、`host/rooms/index.ts`；未改协议 / 表结构 / `client/`，不用 ⌘R）。

- 取消一个 bot 的回合后，系统帖显示该 bot 的名字（「X 的回合已取消（原因）」），不是 `bot_…`。
- 真正会退化的删 bot 窗口（`bots.remove` 先删行、随后 `turns.cancelBot`，迟到的 `turn-finished` 帖落地时 bots 行已不在）由上面的自动化用例覆盖；真机若恰逢该窗口，帖落地时仍写名字，`DSH_BOT_ROOMS_DEBUG=1` 的日志可见 `room.botNameFallback`。
- 已知限制：删行后、迟到 `turn-finished` 落帖前若进程重启，进程内兜底表随内存丢失，名字仍会回退为 botId（见 `DECISIONS.md` D-20）。

## 问题修复 #2 · 「重试交接」按钮与主机清空守卫同一口径（2026-12-25）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 协议（`tests/protocol`） | `tests/protocol/notice-resend.test.ts` | `handoff-incomplete` / `turn-failed` 带 `triggerSeq` 往返；不带锚点的旧 DTO 逐字仍可解析且不出现该键；`0` / 负数 / 小数 / 字符串 / `null` 被拒 |
| API（`tests/api`） | `tests/api/notice-anchor.test.ts` | `postToDto` 只给两类 turn-retry notice 从 `turns.triggerSeqOf` 加锚点，无锚点不带键，`mail-failed` 不询问、不改写存储记录、无 resolver 时形状不变；组合根：全局 pending 满时交接评估失败，清空后再次评估失败得到落在清空点之后的第二张 `handoff-incomplete` 通知帖，`/state` 与 `/resource` 的 notice 都带触发帖 `seq`（在清空点之前），`handoff.retry` 被主机以 `invalidRequest` 拒绝 |
| 客户端纯函数（`tests/client-infra`） | `tests/client-infra/notice-action.test.ts` | 通知帖序号在清空点之上、触发帖序号在点之下 → 无「重试交接」；触发帖在点之上 → 同一命令 / 文案 / toast；再次清空（清空点前移）后同一份缓存通知隐藏按钮；`turn-failed` 同一门；无 `triggerSeq`（wake / 旧 host）退回通知帖自身 seq；`mail-failed` 不受影响；`Stream` 的系统帖经 `noticeRetryableOf` 渲染的源码断言 |

变异验证：`noticeRetryableOf` 忽略 `triggerSeq` → `tests/client-infra/notice-action.test.ts` 新用例红；`postToDto` 不写 `triggerSeq` → `tests/api/notice-anchor.test.ts` 两例红（均改回后全绿）。

### 用户验收结果（2026-12-27，网页版 dsh，用户回「2 可以」）

按下面清单看过，点头关闭（代码早已在 main cc22ca4）。清单保留作回归参照。

先 ⌘Q 完全退出应用再打开（后台改了 `host/turns`、`host/api/dto.ts`、`host/api/service.ts`），再 ⌘R 刷新页面加载新客户端（`client/stream/Stream.tsx`、`client/stream/noticeAction.ts`）。

- 房间里有一张清空点之前触发的「交接未完成」系统通知帖（通知帖本身在清空点之后落地）：消息流不显示「重试交接」按钮。
- 清空点之后触发的交接若未完成：通知帖照常显示「重试交接」，点击后主机受理（按钮停用）。
- 失败回合的「重试」在清空前触发的帖上隐藏、清空后触发的帖上照常显示并可点击。

## 问题修复 #29 · 测试拉起的 CLI 子进程不继承会话凭据（2026-12-26）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 测试替身（`tests/cli-acp`） | `tests/cli-acp/node-spawn-env.test.ts` | 替身给子进程的 env：会话种下的 `DSH_BOT_ROOMS_CLI_CONFIG` / `DISPATCH_ID` / `TOKEN`、`DSH_HOME`、`*_KEY` 全部不在；spec 显式的 TOKEN / BOT_ID 在；spec 没给的 DISPATCH_ID 不在（不是会话那个）；PATH 等无关项照常透传；记录的 spec 就是传入的 spec |
| bin 端到端（`tests/cli-acp`） | `tests/cli-acp/cli-routes.test.ts`「#29」 | 种下会话的 TOKEN / URL / 指向诱饵配置文件的 CLI_CONFIG / BOT_ID / DISPATCH_ID，不带任何覆盖跑 `memory-write` → exit 0 且经本套件配置文件到达门面，输出不含种下的令牌；用例覆盖的 forged token 仍 `badToken` |

变异验证：替身改回 `{ ...process.env, ...spec.env }` → 替身用例红（`CLI_CONFIG` 漏入）；`run()` 改回继承 `process.env` → bin 用例红（均改回后全绿）。非真实全量 1105 / 1105。

### 待用户确认

- 在任一 bot 会话（工程师 / 审查者 / 维护者）里**不加 `env -u`** 直接跑非真实全量：全绿，不再出现「this token is bound to bot_…」那一红。
- `tests/real/`（真实 ccb-dev / ws）经同一替身拉起，改后子进程 env 与生产 seam 一致（凭据名 + `DSH_*` 清掉）。用户同意后已跑（2026-12-26，main 821a3e0）：`node --test tests/real` → 7 条，5 过、0 败、2 跳过（ws：本机未登录 / 无可用模型）；真实 ccb-dev 的回合、续会话、人设、提问往返与 worker 全过。

## 问题修复 #32 · 随包 CLI 加 `item-add`（2026-12-26）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 协议（`tests/protocol`） | `tests/protocol/cli-verbs.test.ts`「#32」 | body 形状（botId / roomId 按名或按 id / title，description 可选）；标题 1..itemTitleMax、描述 ≤ itemDescriptionMax；缺房间、缺 botId 拒；未知键剥掉；`item-add` 是注册动词、路由路径正确 |
| 组合根（`tests/cli-acp`） | `tests/cli-acp/cli-routes.test.ts`「#32」 | 按 id 与按精确房名各建一条（`planned`、owner 是调用方、名字、标题 trim、序号按房间递增）；存储行与事件只有 `made`；非成员 `NotMember`、未知房间 `RoomNotFound`、别人的令牌 `unauthorized`、空 / 全空白 / 超长标题 `invalidRequest`；拒绝不留痕 |
| bin 端到端（`tests/cli-acp`） | `tests/cli-acp/cli-routes.test.ts`「bin/bot-rooms.mjs」 | `item-add --room-id <房名>` 经真 HTTP 路由到达门面（答里的 id 在门面可查）；非成员 → exit 1 且 stderr 含 `NotMember`；缺 `--title` → exit 2 不发请求；`--help` 列出 `item-add` |
| 提示（`tests/backends`） | `tests/backends/cli-prompt.test.ts` | `cliSection` 有 `item-add --bot-id <id> --room-id … --title` 行，且在 `item-update` 行之前 |

变异验证：去掉 `host/cli` 的 `NotMember` 守卫 → dispatcher 与 bin 两例红；bin `VERBS` 去掉 `item-add` → bin 例红（均改回后全绿）。

### 待用户在真实客户端验证

主机改了 `host/cli`、`host/backends/cli-prompt.ts`、`host/backends/claude-stream-json/index.ts`，需 ⌘Q 重开；界面无改动。

- 「issue 修复」房间的维护者（ccb-dev）新建一张工单：`node bin/bot-rooms.mjs item-add --bot-id <自己> --room-id issue 修复 --title "<标题>"` 返回 `{ ok: true, result: { id, status: "planned", … } }`；房间的「工单」页签出现它；它随后的 `item-update --item-id <该 id>` 能改状态。
- 同一维护者对不在的房间 / 不是成员的房间调用 → `RoomNotFound` / `NotMember`，不建单。

## 问题修复 #27 · 「停止 bot 回合」命令 + 界面入口 + 取消竞态（2026-12-26）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 协议（`tests/protocol`） | `tests/protocol/commands-dto.test.ts`「#27」 | `turn.cancel { operationId }` 可解析；`turnOpId` 键、缺 id、空 id 拒 |
| 组合根 / API（`tests/api`） | `tests/api/turn-cancel.test.ts`（6） | 经 API 停交付回合：abort → `cancelled` → 「已取消（cancelled by user）」系统帖（普通帖触发的回合无 notice）；停排队（reserved）回合：不发交付、无帖；`TurnNotFound`；已结算回合再停是 no-op，之后同一 id 的 `retry` 跑到 `done`。窗口二（记录已 delivered、runtime 未登记）：确定性钉住 `markDelivered` 返回前的停顿，`cancel` 后交付一登记就 abort。窗口一（`cancel` 读到 reserved、`settle` 写时已 delivered）：确定性交错两次写，记录不被覆写、改走 abort。`cancelBot` 落在窗口二：本地 settle 为 `cancelled`，交付一登记信号已中止。执行器结算前的窗口（记录仍 delivered、runtime 已删）：`cancel` 只留下 deferred，`retry` 不继承它、跑到 `done` |
| 交接（`tests/api`） | `tests/api/turn-cancel-handoff.test.ts` | 停一个交接回合：失败帖带 `turn-cancelled` 回执（`botName` / `targetName` 是名字）、asker 收到回执回合并回复 |
| 客户端纯函数（`tests/client-infra`） | `tests/client-infra/activity-model.test.ts`「#27」 | `stopTurnCommandOf`：reserved / delivered 出命令、终态不出；中英文案；源码钉死「停止」在 `Head` 之外作兄弟、占位行也有 |
| 取消点清单（`tests/domain`） | `tests/domain/receipt-paths.test.ts` | 新取消点归类（`abortOrDefer` / 登记后 abort 为 relay，`cancelWhere` 的 reserved 守卫为 silent），原因字面量集合不变 |

变异验证：去掉 `settle` 的 `onlyReserved` 守卫 → 窗口一用例红；去掉 `deliverThrough` 登记后的 `abort` → 窗口二用例红；`cancelWhere` 改回只 abort → `cancelBot` 用例红；去掉 `retry` 开头对 deferred 的清理 → 第 6 个用例红（均改回后全绿）。CPU 压力下（6 个自旋定时器）交接取消 5/5 走完 `turn.cancelled → receiptQueued → … → turn.done`。非真实全量 1116 / 1116。

### 用户验收结果（2026-12-27，网页版 dsh，用户回「27 可以」）

构建的是合入 main 之后的分支（含 #33）；用户 ⌘Q 重开后按下面清单看过，点头合入（main 3529dfd，1125/1125）。清单保留作回归参照。

主机改了 `host/api/service.ts`、`host/turns/index.ts`、`host/rooms/index.ts`、`host/facade.ts`，需 ⌘Q 完全退出再打开；再 ⌘R 加载新客户端（`client/stream/TurnActivity.tsx`、`Stream.tsx`、`activityModel.ts`、`locale.ts`、`styles.css`）。

- 一个 bot 回合运行中：活动块头部（「● 名字 正在工作 · 第 N 步 · N 秒」）右侧有「停止」；折叠开关仍可点、不嵌套。
- 点「停止」 → 按钮置灰、toast「已停止」；随后出现「名字 的回合已取消（cancelled by user）」系统帖；bot 的进程确实停了（CLI 会话里不再有输出）。
- 「思考中」/「排队中（…）」占位行右侧也有「停止」；停一个排队中的回合，那一行直接消失、没有系统帖（AA-4）。
- 交接链：A 交接给 B，B 运行中点「停止」→ B 的取消帖带「· 已通知 A」，A 收到回执回合。
- 刚点「停止」就立刻再点其他按钮、或在回合刚开始的一瞬间点停止：不应出现「行消失了但 bot 还在跑」（AA-3）。

## 问题修复 #21 · 渲染器决定记录 + 文案冒烟测试（2026-12-26）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 客户端纯函数（`tests/client-infra`） | `tests/client-infra/markdown-labels.test.ts` | `roomMarkdownLabels` 在 zh / en 下与字典逐键一致、形状是 `MarkdownText` 读的形状；`RoomMarkdown.tsx` 只从纯模块取文案、`MarkdownText` / `MarkdownDelegateProvider` 的接法；人消息走 `UserTextRun` / `UserMessageBubble`；`renderRich` 不在 `Stream.tsx` |

本次只把文案拆成纯模块（`client/stream/markdownLabels.ts`，`RoomMarkdown.tsx` 原样重导出）并补文档（006 §8、007 §4.1 结果列、`DECISIONS.md` AB）；没有界面改动。

### 待用户在真实客户端确认（既有功能，非本次改动）

- 一条含代码块 / 表格 / 脚注的 bot 回复：代码卡有「复制 / 自动换行」按钮且文案是中文；脚注折叠行可展开；外链在新窗口打开。
- 人消息仍是纯文本气泡（不渲染 Markdown）。

## 问题修复 #31 · 回执里被删 bot 的名字（2026-12-26，main 821a3e0；存储字段已由用户批准）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 存储 schema（`tests/storage`） | `tests/storage/domain-spec.test.ts` | 2026-12-26 之前形状的邮件行解析后 `fromName` / `toName` 皆无；带名字的行往返 |
| 组合根（`tests/handoff`） | `tests/handoff/receipt-names.test.ts`（5） | asker 在目标回合运行中被移出 + 删除 → 失败帖回执 `botName` 是 Alice 的名字、`state: absent`；目标回合失败后结算写前删目标 → `targetGone` 且 `targetName` 是 Dan 的名字，**asker 收到的回合正文也是「Dan」不是 id**；目标拒收后失败、asker 已删 → declined 回执两名正确，邮件 / 结果邮件 / `infoOf` 都带名字（结果邮件的 asker 名继承自被回答的邮件） |
| 既有用例 | `tests/handoff/handoff-receipt-edges.test.ts` (o′) | 原先把 id 钉成预期，改为名字（AD-6） |

第 4 条：asker 在目标的交接回合投递前被删 → 目标正文里是「Gia」不是 id；第 5 条：asker 的结果回合在目标行消失后才组正文，正文里是「Jon」不是 id。变异验证：回执两名改回只读 `bots` → 3 红 + (o′) 红；`commit` 不写名字 → 3 红 + (o′) 红；三处正文各改回按 `bots` 取名 → 各 1 红；去掉结果邮件的 asker 名回退 → 1 红（均改回后全绿）。

### 用户决定（2026-12-26）

- 批准给 `mails` 表加两个可选字段（ADR-3），已合入。无需真机：只有主机改动，且只在「删 bot 后看回执」时可见。
- 合入后：typecheck 0、build 过、非真实全量 1114/1114。

## 问题修复 #33 · 删 bot 时家目录改名备份（2026-12-26，用户选 A）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| bots 模块（`tests/bots`）+ 组合根（`tests/app`） | `tests/bots/bots.test.ts`「#33」（2）、`tests/app/remove-room-bot.test.ts` B5 断言 | 删 bot 后：旧目录名不存在、恰有一个 `<id>.removed-<ms>`、SOUL / MEMORY 原样在里面、`bot.homeArchived` 只记这一个；没有家目录的 bot 删除时什么都不记；目录位置被普通文件占住 → 不抛、行照删；之后新建的 bot 落在自己的新目录，不进备份 |

变异验证：去掉 `home.archive` 调用 → 红（已改回）。

### 待用户在真实客户端确认（主机改动，⌘Q 重开后）

- 删一个不在房间里的 bot → 终端 `ls $DSH_HOME/data/dsh-bot-rooms/bots/` 看到 `<它的 id>.removed-<数字>`，里面的 `SOUL.md` 还在。

## 问题修复 #1 · 「查看发送内容」（2026-12-26，用户选 A；2026-12-27 真机点头，main a8cc1ac）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 组合根（`tests/turns`） | `tests/turns/sent-body.test.ts`（2） | 记录里的正文与适配器拿到的逐字相等、含房间名与人的话；`GET /resource?kind=turn` 返回它；失败后重试，记录里是重试那次的正文（逐字等于适配器第二次拿到的，且与失败那次的不同）；没到适配器的回合（reserved → cancelled）无正文、DTO 无键 |
| 存储 schema（`tests/storage`） | `tests/storage/domain-spec.test.ts` | 字段之前的回合行解析后无 `body` 键；带正文的行往返 |
| 客户端源码钉死（`tests/client-infra`） | `tests/client-infra/sent-body-chip.test.ts` | 芯片与补课芯片同排、只在带回合的 bot 回复下；正文来自 `readTurn`、点一次取一次；无正文时的文案；三个键中英齐全；行容器样式 |

变异验证：标记 `delivered` 时不写 `body` → 红（已改回）。

### 用户验收结果（2026-12-27，网页版 dsh，用户回「1 可以」）

按下面清单看过，点头合入（main a8cc1ac，1128/1128）。清单保留作回归参照。

主机改了 `host/turns/index.ts`、`host/api/dto.ts`、`host/storage/records.ts`，需 ⌘Q 重开；再 ⌘R。

- 任意一条 bot 回复下方，「补课」芯片旁多了「查看发送内容」；点开是一段等宽文本：开头是房间规则，中间是补课的历史（若有），最后是你那一轮说的话（引用回复能看到被引全文）。
- 再点一次收起；再点开不重新取。
- 字段加入之前的旧回合点开显示「这一轮没有记录正文」。

## 问题修复 #5 · 新建房间时可以直接设置工作目录（2026-12-26）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 协议（`tests/protocol`） | `tests/client-infra/room-form-directory.test.ts` 第 1 条 | `room.create` 不带 / 带 `defaultWorkingDir` / 带空串都可解析（本就不改协议；空串是线上合法值，表单不发送它） |
| 客户端源码钉死（`tests/client-infra`） | `tests/client-infra/room-form-directory.test.ts` 第 2 条 | 表单收 `ctx`、按钮受 `hasDirectoryPicker` 守卫、`pickDirectory(props.ctx)`、`data-bot-rooms-room-directory` 字段与 `data-bot-rooms-pick-directory` 按钮、只在非空时带且 trim、创建后重置、`Shell` → `LeftRail` → 表单的 `ctx` 传递、文案键齐全 |

变异验证：去掉 `room.create` 发送里的 `defaultWorkingDir` → 红（已改回）。非真实全量以合入时记录为准。

### 用户验收结果（2026-12-27，网页版 dsh，用户回「5 可以」）

按下面清单看过，点头合入（main，1132/1132 的合并构建）。清单保留作回归参照。

### 清单

只有客户端改动（`client/panel/CreateForms.tsx`、`client/shell/Shell.tsx`、`client/locale.ts`），⌘R 刷新页面即可。

- 左栏「新建房间」展开表单：成员列表下方多一行「工作目录（可选；成员 bot 在这里干活）」，输入框 + 「选择目录…」按钮（网页 profile 没有选择器服务时只有输入框）。
- 点「选择目录…」→ 系统 dialog → 选中后路径落进输入框（此时还没发送）；点「创建」→ 房间出现，进「设置」页签看到该目录就是工作目录；在房间里 @ 一个 bot 让它报 `pwd`，是该目录。
- 手填一个相对路径或留空：留空 → 与以前一样；相对路径 → 主机按既有规则拒绝并 toast（与「设置」里一致）。
- 创建成功后再展开表单：目录输入框已清空。

## 问题修复 #6 · 分隔条的触屏拖拽（2026-12-26；用户 2026-12-27 触屏真机点头，main）

### 自动化覆盖了什么

| 范围 | 测试 | 覆盖 |
|---|---|---|
| 客户端源码钉死（`tests/client-infra`） | `tests/client-infra/touch-handle.test.ts`（2） | 把手按下即 `setPointerCapture`、抬起 / 取消 / **丢失捕获**都结束拖拽；`onPointerDown / Move / Up / Cancel / LostPointerCapture` 五个都在；没有 `onMouse*` / `onTouch*` 重复路径；`button !== 0` 早退对触屏主触点放行；`.br-handle` 的 `touch-action: none`；`(pointer: coarse)` 下命中区 28 px；拖拽态光标 / 禁选样式 |

变异验证：去掉 `onLostPointerCapture` → 红（已改回）。

### 用户验收结果（2026-12-27，触屏设备，用户回「6 可以」）

按下面清单拖过，点头合入。清单保留作回归参照。

### 清单

只有客户端改动（`client/shell/Shell.tsx`、`client/styles.css`），⌘R 刷新页面即可。

- 触屏上按住左栏 | 中栏、中栏 | 右栏两条分隔线拖动：跟手、不触发页面滚动 / 缩放；松手后面宽停下，刷新后保持。
- 拖动中把栏拖到最窄：折叠；再拖开：展开（与鼠标一致）。
- 拖动中用另一根手指点一下屏幕 / 弹出系统对话框：拖拽结束后不再「粘手」（下一次触摸不会继续拖）。
- 紧贴两条分隔线的控件仍点得到：左栏「新建房间 / 新建 Bot」小按钮的右缘、右栏第一个页签的左缘（粗指针下命中带各伸出 14 px，审查在无头仿真里量到部分遮挡）。
- 鼠标 / 触控板行为不变。

## dsh 0.4.0-rc.1 · 兼容审计与迁移（2026-12-28；**真机待用户 ⌘Q 后验**）

### 做了什么

| 范围 | 结果 |
|---|---|
| 范围评估 | dsh 用 `satisfies(runtime, range, { includePrerelease: true })`：`0.4.0-rc.1` 满足旧的 `<0.4.0`，插件与 better-sidebar 0.34.1 在 0.4 应用上**能加载**，但此前没在 0.4 上验过。better-sidebar 0.37.0（2026-12-27，`dsh >=0.4.0-rc.1 <0.5.0`）是 0.4 线自己的版本：开发依赖与 peer 范围已加进它（AI-3），client 半区对它 typecheck 0 错误 |
| 类型层 | 全部 `@deepseek-ai/*` 换 0.4.0-rc.1（cordis 4.3.0、schemastery 3.21.0）与 better-sidebar 0.37.0 后 typecheck 只报一处：`create` 的 `meta` 不再有 `isSeeded` |
| 运行层 | `ctx.agents.create()` 拒绝任何 seed——dsh-agent 分叉在 0.4 上会失败（可重试、回合排队）。已迁移到 `sessionData.create` + `createFromData`（`DECISIONS.md` AI） |
| 逐包审计（我们调用的面） | webserver：不变。user-approval：瀑布不变，新增 `agent/paused` / `resumed` 事件。dsh-agent：handle 方法与 `agent/error` 不变；`agent/request-error` → `request-finish`、`registry.register` 删除、`workspace/session-stop` 载荷改——插件都不用。客户端原语：只有加法。locale / renderer / theme：无代码变化。存储栈：未升版 |
| 自动化 | typecheck 0、build 过、非真实全量 1132/1132（对 0.4 包）；`tests/backends/dsh-agent-fork.test.ts` 5 条含 0.3 注册表的降级路径 |

### 待用户在真实客户端验证（**主机改动，⌘Q 重开后**）

应用已是 0.4.0-rc.1；`lib/` 是本分支的构建。

- 先看桌面 profile 的 `dsh-better-sidebar` 版本（`~/.dsh/profiles/desktop/package.json`）：换成 0.37.0 后再验；若仍是 0.34.1 也能加载，记下这一点。
- 插件照常加载：左栏「机器人房间」在，房间 / bot / 帖子都在，右栏「Bot 工单」「成员」两个 tab 都在（证明 0.4 运行时上新范围 `<0.5.0`、依赖与 better-sidebar 0.37.0 的 `registerTab` 都对）。
- 一个 ccb-dev bot 回合一轮、一个 dsh-agent bot 回合一轮：都正常回答（dsh-agent 走的是 `create` / `resume` 的空会话路径，未改）。
- **分叉**：dsh-agent bot 的首轮回答完后，立刻连发两条 @ 它——第二条应带「分叉 1」徽标并行回答，而不是排队（这是本次迁移的路径；若显示「排队中（后端不支持分叉）」说明运行时的 `ctx.sessionData` 没读到，告诉我日志里的 `backend.*` 行）。
- `DSH_BOT_ROOMS_DEBUG=1` 启动时日志里没有 `AGENT_INVALID_OPTIONS`。

### 真机结果（2026-12-28，桌面 0.4.0-rc.1，网页端经 ego lite 驱动；房间「机器人的迭代优化」）

| 项 | 结果 |
|---|---|
| 加载 | ✅ 「机器人房间」在左栏全局面板；右栏「Bot 工单」「设置」两个 tab 在——桌面 profile 的 better-sidebar 仍是 **0.34.1**，在 0.4 上靠 includePrerelease 加载 |
| ccb-dev 一轮 / dsh-agent 一轮 | ✅ 各一次正常回答（6 s / 2 s） |
| 分叉（第一轮，`forkReady` 修复前） | ❌ SSE 看板：第二条 @ `reserved q=trunk-busy` 直到主线 done，再作为主线投递（不带 `fork`）；根因见 `DECISIONS.md` AJ |
| 分叉（第二轮，`forkReady` 修复后，⌘Q） | ✅ 主线 `sleep 20` 运行中第二条 @ 在 1 s 内 `delivered fork=1`，与主线并行（主线 +23 s done，分叉 +20 s done），两条回复都落地；看板推送到 `done` 都带 `fork: 1` |
| 「分叉 1」徽标 | ❌→ 修复：看板有 `fork`、页面没有徽标——回合回填重建条目时丢掉（#35，AJ-3）；`trunk-busy` 的行同样显示「思考中」而非「排队中」。复验见下 |
| 同一回合无限回填 | ❌→ 修复：`resource?kind=turn&id=turn__…` 上百次（#36，AJ-4）。复验见下 |
| `AGENT_INVALID_OPTIONS` | 未开 `DSH_BOT_ROOMS_DEBUG=1`，日志不可得；分叉路径（唯一会触发它的地方）已实跑成功 |

复验（#35 / #36 修复后，⌘Q，同一房间同一方法）：SSE 的 turn 变更事件 id 两种形式都已是 `turn:帖:bot`；主线 `sleep 18` 运行中第二条 @ 0.1 s 内 `delivered fork=1`；页面上运行中的分叉行与完成摘要都带「分叉 1」（`[data-bot-rooms-fork]` = `["分叉 1"]`）；两回合合计 `resource?kind=turn` 回填 8 次（每回合每次存储写入 1 次，按解码后的 id），不再有同 id 上百次的重复。「排队中」文案这次没撞到（分叉即时发生），由 `tests/client-infra/store-reducer.test.ts` 的回填断言覆盖。

分支上的自动化（修复后）：typecheck 0；非真实全量 1131/1132 ×2，红的是 `tests/backends/claude-stream-json-fork.test.ts` 的计时器计数用例（单跑 3/3 绿；浏览器与 dsh 同时在跑时的负载所致，文件不在本分支 diff 内）。

## 设计 015 · Codex 房间成员（2026-12-28）

- `pnpm typecheck`、`pnpm build` 和非真实模型测试 1141 / 1141 通过。覆盖后端选择、会话隔离、分叉、取消、权限与提问卡、派工工具范围、续活回落、未登录提示及工作副本记录失败。
- 独立复核（合入前）：typecheck 0；非真实全量 **1144 / 1144**（AK-4 三处修复各带用例：新线程首轮完成前不可分叉、`invalid session id` 回落、绑定房间的身份按 id 取房间）；复核代理的 9 条对抗探针（并发投递、open 中取消不起进程、分叉被拒不写主线行、worker 取消 / 超时 / `disposeBot`、模型给不了身份、未知反向请求拒绝）全过；真 CLI 复跑 `tests/real/codex.test.ts` 1 / 1。
- ChatGPT.app 启动脚本与其实际二进制均报告 `codex-cli 0.180.0-alpha.5.1`。在临时 HOME 和 CODEX_HOME 下用回环 Responses 模拟服务跑 `tests/real/codex.test.ts`，走真实 CLI 与房间应用层。两次 @Codex 都收到回复，第一次动态工具写记忆，第二次请求包含上轮回答且 thread id 保持一致。另用同版本 CLI 验证了 thread/fork 返回独立回复。
- 临时 Chrome 配置下操作 AgentFields，选择 Codex、填入 ChatGPT.app 内置启动路径、切回 Claude Code，命令随之恢复为 claude。
- CC Switch 共用配置核验。以房间使用的启动脚本启动 app-server，account/read 返回无需 OpenAI 登录。临时空线程的模型、提供方和推理强度与本机配置一致，配置的本地端口有服务监听。没有发起推理请求。
- 待真机验证。⌘Q 重开 DeepSeek Harness，创建 Codex Bot，加入房间，发送两次消息验证上下文，再试命令审批和派工。本轮没有调用线上模型。

## 设计 016 · Antigravity 房间成员（2026-12-29）

- `pnpm typecheck` 0 错误、`pnpm build`（`lib/client.js` + `lib/index.js`）通过，非真实全量 **1149 / 1149** 通过（覆盖协议枚举、三级权限设置适用范围、被拒旗标保存与 spawn 双重拦截、裸 `agy` 的 `$HOME/.local/bin/agy` 回退、每轮投递一进程生命周期、内置 `bot_rooms` / `bot_rooms_worker` MCP 免弹卡自动放行与外部 MCP `mcp:<Server>/<Tool>` 作用域、`session/set_mode` 与 `auto` 降级（PI-4）、`dontAsk`、`-32000` 未登录提示、`-32002` 会话丢失回退、跨进程 `session/fork`、worker 续轮回落及 `/dsh-bot-rooms/cli/mcp` 鉴权与 `room_ask_user` 提问卡回路）。
- 真实 `agy acp`（`agy 1.6.2` / `Antigravity ACP Server 1.6.5`）端到端测试 `tests/real/antigravity.test.ts` **1 / 1 通过**（约 53 s）：
  1. 首轮：`_meta.antigravity.systemPrompt.append` 人设生效，通过回环 Streamable HTTP MCP 调用 `room_memory_write` 写入 `MEMORY.md`（未触发任何终端审批卡），`sessionId` 持久化至 `backends` 表；
  2. 次轮：`session/resume` 恢复同 `sessionId`，调用 `room_ask_user` 在房间生成选择题提问卡，经 `question-answer` 作答后模型收到所选项并结合首轮上下文回复；
  3. 分叉：独立子进程调用 `session/fork` 继承前两轮对话历史回答刚选的选项，且不覆盖主线 `sessionId`，回合结束自动 `session/close`。
- 桌面客户端真机验收（2026-12-29）：用户 ⌘Q 重开 DeepSeek Harness 后验收通过。

## 设计 017 · 人交办的任务自动成单（2026-12-29）

在隔离的临时 `DSH_HOME` 内验证。Node 26.14，pnpm 10.34.3，dsh 0.4.0-rc.1 的本机包。先构建，宿主入口测试和离线脚本使用构建产物。以下全量命令覆盖 S3 和 S4 的目录，未调用真实模型或真实 CLI 后端。

```sh
export DSH_HOME="$(mktemp -d)"
perl -e 'alarm 120; exec @ARGV' -- pnpm typecheck
perl -e 'alarm 120; exec @ARGV' -- pnpm build
perl -e 'alarm 120; exec @ARGV' -- node --test tests/domain tests/protocol tests/storage tests/items tests/client-infra
perl -e 'alarm 180; exec @ARGV' -- node --test tests/items tests/app tests/scaffold tests/storage
perl -e 'alarm 300; exec @ARGV' -- node --test tests/api tests/app tests/backends tests/bots tests/cli-acp tests/client-infra tests/dispatch tests/domain tests/handoff tests/items tests/posts tests/protocol tests/scaffold tests/storage tests/tools tests/turns
git diff --check
```

类型检查、三个构建入口和空白检查通过。两组定向回归分别为 453/453、156/156。最终全量 148 个套件、1178/1178 通过，无跳过，约 30 秒。HTTP 测试需本机回环监听。另在临时源码副本逐个引入 29 个变异，均被对应测试检出，未把变异留在项目里。

### 设计 017 · S1

- 验证旧行默认值、DTO 缺键、交接链接往返、owner 与房间、三跳上限、防环、wake 和歧义，以及八种总结解析错误。手建单经 CLI dispatcher 的 `item-add` 和工具 `item_show` 往返。CLI 无 `item-show` 动词，保持原动词表。
- 11 个变异分别涉及协议枚举、DTO 交接成员与缺省、存储默认值与交接成员、toItem 输出、owner 过滤、深度、绑定去重、围栏与 missingBot。

### 设计 017 · S2

- 断言预留前已建两单、未重复唤醒、回复模式默认受众不建、暂停与禁用、引用、500 张上限、预留失败回收、清空保留、启动补扫。F18 会结算 delivered，因此用恢复前快照。删除两张自动单后重启测试宿主，补回两张，结束和隐式受众的帖子未补。
- 可控模型覆盖拆题、非任务、坏响应、不可用、超时、单张写失败、迟到结果和取消。真实 SDK 的 bindSlot、prepareCall 调用约定和 BlockAssembler 通过本地服务假件验证，含缺少 finish 帧。缺可选依赖时设置行代理可加载。
- 11 个变异覆盖 made 邮标、回收条件、编辑优先、终态、补扫、预留失败清理、总结去重、缺结束帧、上限边界、删除期间迟到写入和准备派工时的回收保护。

### 设计 017 · S3

- 在一次性目录使用真实 JsonStorageBackend、DomainFacility 和项目组合根，bot 回复、git 与 worker 使用假件。@Ada @Bob 后核对资源，工具派工省 id，运行中取消被拒，CLI 更新、交接、手建单和人的取消通过。CLI 路由测试另经 bin 验证省略、分叉和错误文案。
- 隔离数据上执行 `node scripts/strip-design-016.mjs` 预览，再执行 `--apply`，1 行 1 条链接变为 0，再执行无改动。上一版插件成功启动，`/state` 仍含 3 张单。测试还核对两种 JSON 存储信封、未知字段及事件不变。
- 3 个变异覆盖交接链接去重、CLI 必填 id、派工漏填绑定 id。

### 设计 017 · S4

- 回归覆盖四种提示面、worker 隔离、列表更新、双语文案、分组和取消命令。4 个变异覆盖取消门控改用 titleSource、升序排列、强制取消和移除 CLI 规则。
- 隔离 Chrome 使用真实 Stream、ItemsTab、ToastProvider 和 dsh UI 组件，输入取自上述宿主快照。测试 store 校验命令并模拟首次拒绝，再应用实际取消后的快照。实点通过，涵盖工单 ×2、两行分组与折叠、跳转高亮、清空后展开、未加载来源提示、交接 → Bob、拒绝后按钮恢复、取消后 toast 与行变暗、手建单不成组且无取消。样式由浏览器验证，未加载完整桌面主题。

### 真实环境待验

- 宿主变更需 ⌘Q 退出再重开 dsh，确认「设置 → 模型 → 插件」出现机器人房间任务总结，检查成员提示和 CLI 可省 id 说明。客户端单独刷新可用 ⌘R。
- 经用户同意后仅用一条 @ 两个成员的帖子观察真实模型能否分别拆题，再核对分组、跳转、交接、取消和手建单。没有运行 `tests/real`，没有修改日常使用的 dsh 数据。
- 关闭 `items.autoCreate` 可停用自动流程。降级须先停机、备份目标 DSH_HOME，用当前版本脚本预览、执行、再次预览为零，才启动旧插件。

### 设计 017 · 直接交付后仍显示待开始（2026-12-29）

- 复核反馈对应的单，回合已完成且无交接，存在 Bot 消息，工单仅有 made。只读提取最小相关记录，替换回复正文，去除上下文与运行参数，使用一次性 DSH_HOME、真实 JSON 存储和新构建的插件连续启动两次。首次 /state 即为 done，第二次仍只有创建和系统完成两条事件，邮标为空。Chrome 加载该快照，验证来源 #1、已完成、无取消按钮且开放计数归零。实际桌面进程未重启，原数据未写入。
- `tests/app/item-progress.test.ts` 覆盖排队、投递、直接回复、重启校正、失败重试、空答复、提问和显式状态。补测辅助模型迟到、交接、活动派工。运行 `perl -e 'alarm 60; exec @ARGV' -- node --test tests/app/item-progress.test.ts tests/app/placeholder-summary.test.ts tests/handoff tests/dispatch/dispatch.test.ts`，79/79 通过。类型检查、构建、隔离回滚与 Chrome 交互通过。使用上面的 16 目录全量命令复测，1186/1186 通过，148 个套件，无跳过。

### 设计 017 · 合并复核修复（2026-12-30）

- 落地 `DECISIONS.md` AM-15 七项复核与真机修复：历史派工防自动关单、`distinctBindingOf` 混跑防误挂（返回 `none`）与分叉 `dispatch` / `dsh-agent` `turnOpIdOf` 精确绑定、`syncTurn` 按单串行与实时回合状态复查、人手动取消自动单（`sourcePostId !== undefined`）不欠邮标（保留手建单 ADR-8 唤醒语义）、Antigravity / MCP 接入 `itemsAutoCreate` 与 `session/load` / `session/resume` 空返回沿用 `knownId`、`reclaim` 退避期不误拦编辑 / 部分总结写 `titleSource: 'model'` / `rooms.recover` 的 `replyOf` 仅收 Bot 消息帖 / `summary` 释放 abort 监听，以及 `host/auxiliary-slot.mjs` 改为顶层 `await import()` 修复真实 dsh 并发加载时的 `ERR_REQUIRE_ESM_RACE_CONDITION`。
- 针对性回归：`tests/items/placeholder.test.ts`（`reclaim` 首次存储可重试失败退避期并发编辑不被 `ItemClosed` 拦截、部分总结写 `titleSource: 'model'`）、`tests/app/item-progress.test.ts`（`delivered` 与 `failed` 并发竞态、重启后同 `turnOpId` 的系统/卡片帖不破坏 `replyOf` 校正）、`tests/dispatch/dispatch.test.ts`（派工取消/失败后不误关单、分叉 CLI `dispatch` 精确绑定）、`tests/domain/item-binding.test.ts`、`tests/tools/bot-tools.test.ts`、`tests/cli-acp/cli-routes.test.ts`、`tests/items/items.test.ts`、`tests/backends/antigravity.test.ts`、`tests/scaffold/package.test.ts`。
- 自动化验证：`pnpm typecheck` 0 错误、`pnpm build`（`lib/rollback.js`、`lib/client.js`、`lib/index.js`）通过、`git diff --check` 无异常，16 目录非真实全量 **1202 / 1202 通过**（148 套件，0 失败，0 跳过，约 29.8 秒）。
- 隔离真实 `dsh` Web 客户端 + **ego lite（`ego-browser`）**端到端实测（临时 `DSH_HOME`，`--host 127.0.0.1 --port 0 --no-open`，链接本仓库 `dsh-bot-rooms` 与 `dsh-better-sidebar 0.37.0`，本地 `fake-agy` ACP 桩，0 `console.error` / 未捕获异常）：
  - 实测捕获并修复 `host/auxiliary-slot.mjs` 的 `ERR_REQUIRE_ESM_RACE_CONDITION`；修复后重启隔离 `dsh` **0 启动告警**，「插件 → `dsh-bot-rooms` → 设置」中「机器人房间任务总结」与两个组件（`bot-rooms`、`auxiliary-model-bot-rooms-task-summary`）均显示「运行中」；
  - 实点通过：Antigravity 默认命令 `agy` 与 `--dangerously-skip-permissions` 拒收 toast、`@Ada @Bob` 自动建两单与「工单 ×2」/ 组头折叠展开 / 直接回复自动 `done` / 来源 `#1` 跳转高亮、交接芯片「交接 → Bob」、点击「取消」后 toast + 行变暗 + `fake-agy` 新增投递为 **0**（验证 AM-15 ④ 不误唤醒）、CLI `item-add` 实时 SSE 推送手建单（不成组、无取消按钮）、清空历史保留工单与来源跳转自动展开。
- 桌面端同步 Web 真机验收（2026-12-30，重启后的真实 DeepSeek Harness + **ego lite**，0 报错，临时房测完已删除）：
  - 插件设置页显示「机器人房间任务总结」与 2 个组件（`dsh-bot-rooms`、`dsh-bot-rooms/auxiliary-slot`）均为「运行中」；真实辅助模型将双 `@` 拆为「写一句关于春天的七言诗」（`大肥鱼` `dsh-agent`）与「写一句关于秋天的七言诗」（`反重力` `antigravity`，且经 MCP 省略 `itemId` 主动调用 `room_item_update` 结单）；真实交接芯片「交接 → 反重力」、人工取消后全部事件 `mail: null`（无误唤醒）、CLI 手建单 SSE 实时同步、清空历史与「来自 `#1`」自动展开全部通过。
- 防 `@` 交办回合重复建单（AM-16，2026-12-30）：
  - 针对真实房间中 Bot 在 `@` 交办回合里又调用 `bot-rooms_item_add` 产生同名 `#2` 的问题，补齐四套后端提示/工具描述（`itemRule.ts`、`cli-prompt.ts`、`codex/tools.ts`、`cli/mcp.ts`、`tools/botTools.ts`，尊重 `itemsAutoCreate` 开关）与宿主侧 `adoptBoundItemOnAdd` 规范化标题去重（`host/items/binding.ts`，接入 `botTools.ts` 与 `cli/index.ts`）。
  - 回归测试：`tests/tools/bot-tools.test.ts`、`tests/tools/integration.test.ts`、`tests/cli-acp/cli-routes.test.ts`、`tests/backends/codex.test.ts`、`tests/backends/cli-prompt.test.ts`。
  - 自动化验证：`pnpm typecheck` 0 错误、`pnpm build` 通过、`git diff --check` 无异常、16 目录非真实全量 **1206 / 1206 通过**（148 套件，0 失败，0 跳过，约 30.0 秒）。
  - 桌面端同步 Web 真机实测（2026-12-30，重启后的真实 DeepSeek Harness `http://127.0.0.1:51617` + **ego lite**，临时房 `AM16防重测试` 测完已删，用户原有房间无变动）：
    - 用例 1（第一层提示词/工具描述）：发送 `@大肥鱼 给 DSH 安装 DSH-Grind 插件的三个主要步骤是什么？不需要实际执行，简短列出即可`，辅助模型总结 `#1`「列出给 DSH 安装 DSH-Grind 插件的三个主要步骤」并自动结单，**全程仅 1 张工单，无重复 `#2`**；
    - 用例 2（第二层宿主 `adoptBoundItemOnAdd` 去重）：在 `@大肥鱼` 回合处于 `delivered` 状态时向 `POST /dsh-bot-rooms/cli/item-add` 传同名标题（去掉 `@大肥鱼 `）+ `description: "dedup-check-live"`，返回既有自动单 `item_cacff6dfcba3`（`#5`）并合并更新标题与描述、保留 `sourcePostId`（无重单）；传独立子任务标题「独立子任务：核对依赖版本」正常新建 `#6`（`item_79633bb86c50`，无 `sourcePostId`）。
- 多 Bot 多轮交接同源协作单与长链绑定（AM-17，方案 2，2026-12-30）：
  - `shared/domain/itemBinding.ts` 放宽 `BINDING_DEPTH_MAX` 至 `LIMITS.handoffDepthHardMax`（64）并纳入 `handoff_failed` 回溯；`host/facade.ts` / `host/items/create.ts` 支持可选 `titleSource`；`host/items/binding.ts` + `host/items/placeholder.ts` + `host/rooms/index.ts` + `host/app/index.ts` 实现交接前幂等创建同源协作单（归属同一 `sourcePostId` 分组、剥离前置 `@` 继承初始任务标题、`titleSource: 'model'`、`mail: false`）及 `handoff` 回合的 `syncTurn`（直接回复自动 `done`、拒收自动 `canceled`、并发活跃回合不抢先关单）与启动恢复。
  - 回归测试：`tests/domain/item-binding.test.ts`（64 跳绑定 / 65 跳 `depth` / 自定义 `maxDepth` / `handoff_failed`）、`tests/handoff/handoff.test.ts`（同源协作单创建与直接答复 `done`、5 回合 4 跳 `Alice → Bob → Carol → Bob → Alice` 幂等与深度 > 3 绑定、拒收转 `canceled`、`handoff_failed` 回执绑定、`all` 模式非 `@` 帖不自动建单）。
  - 自动化验证：`pnpm typecheck` 0 错误、`pnpm build`（`lib/rollback.js`、`lib/client.js`、`lib/index.js`）通过、`git diff --check` 无异常、所有修改文件 `<= 500` 行，16 目录非真实全量 **1209 / 1209 通过**（148 套件，0 失败，0 跳过，约 29.9 秒）。
  - 桌面端同步 Web 真机实测（2026-12-30，重启后的真实 DeepSeek Harness `http://127.0.0.1:55054` + **ego lite**，临时房 `AM17方案2测试` 测完已删，用户原有房间无变动）：
    - 用例 1（单向交接 `大肥鱼 → 反重力`）：首帖仅 `@大肥鱼`（不含 `@反重力`），交接后自动为 `反重力` 创建同源协作单 `#2`（`item_ceff85531ae4`，同 `sourcePostId`，`titleSource: 'model'`，前置 `@大肥鱼 ` 已剥离），`反重力` 直接作诗答复后 `#2` 自动结单为 `done`（`#1` 带 `交接 → 反重力`），右栏合并展示在「来自 `#1` · 2 个 bot」，无重单；
    - 用例 2（往返交接 `大肥鱼 → 反重力 → 大肥鱼`，3 回合 2 跳）：首帖仅 `@大肥鱼`，`反重力` 经 MCP 省略 `itemId` 主动维护自己的 `#4`（`waiting`）并回传 `@大肥鱼`，宿主在 `#4` 记下 `交接 → 大肥鱼` 且幂等复用 `#3`（全程仅 2 张单 `#3`、`#4`，右栏合并在「来自 `#5` · 2 个 bot」）。
- 交接状态闭环、总结同步与右栏递进树 / 精准跳转（AM-18，2026-12-30）：
  - 宿主：`host/items/closure.ts`（最大不动点图收敛 `cascadeHandoffDoneIds`、非拒收待执行回合校验 `hasPendingTurnsInSource`、出边交接校验）+ `host/items/placeholder.ts` / `index.ts` / `rooms/index.ts` / `app/index.ts` 实现全场景交接闭环（单向、多跳/互交接环、扇出全完成、往返 `waiting` 协作单、`handoff_result`/`handoff_failed` 接管、协作者显式 `item_done` 触发及重启恢复）和 `applySummary` 同步刷新协作单标题。
  - 客户端：`client/tabs/itemGroups.ts` + `ItemsTab.tsx` + `styles.css` + `locale.ts` 实现右栏递进层级树（`buildGroupTree`、`↳` + `由 X 交接`、同标题紧凑展示）、组头摘要标题 + 进度徽标、成员行「回复 `#seq`」直达回复帖、可点击 `交接 → Bot`（同步闪亮同组目标单并跳转消息流）与 `派工` 芯片跳转。
  - 回归测试：`tests/handoff/handoff.test.ts`、`tests/client-infra/item-groups.test.ts`、`tests/client-infra/items-tab-source.test.ts`。
  - 自动化验证：`pnpm typecheck` 0 错误、`pnpm build`（`lib/rollback.js`、`lib/client.js`、`lib/index.js`）通过、`git diff --check` 无异常、所有修改文件 `<= 500` 行，16 目录非真实全量 **1212 / 1212 通过**（148 套件，0 失败，0 跳过，约 29.8 秒）。
  - 桌面端同步 Web 真机实测（2026-12-30，重启后的真实 DeepSeek Harness `http://127.0.0.1:55993` + **ego lite**，临时房 `AM18闭环与UI测试` 测完已删，用户原有房间无变动）：
    - 右栏递进树 UI、组头摘要标题 + 进度徽标、辅助模型总结同步协作单标题、无横向溢出（`scrollWidth 299 === clientWidth 299`）、点击 `交接 → 反重力` 芯片与 `回复 #seq` 精准跳转消息流并同步高亮目标帖与目标单（`.br-flash`）、用例 2 往返交接（`大肥鱼 → 反重力 → 大肥鱼`）双单 `#3`/`#4` 自动闭环为 `done` 全部通过；
    - 实测捕获并修复两处真实边界：① 协作者（`反重力`）在自己回合进行中经 MCP 主动调 `room_item_update(to="done")` 后，回合结束进 `syncTurn` 时因该单已 `done` 未再次触发 `reconcileHandoffClosure` → 修复 `syncTurn` 在 `state === 'done' && !declined && table.get(item.id)?.status === 'done'` 时仍触发级联闭环；② 截图核验发现级联闭环事件若携带上游 Bot 的 `turnOpId`，`resolveItemJump` 会命中上游回复帖 → 修复 `resolveItemJump` 严格过滤 `p.author.botId === item.ownerId`。两项均补回归测试并通过全量 **1212 / 1212** + 重新构建。
    - 补丁后桌面端真机复测（`http://127.0.0.1:60662`，临时房 `AM18补丁复测` 测完已删，原有房间无变动）：单向交接（`#1`、`#2`）与往返交接（`#3`、`#4`）**4/4 全部自动闭环为 `done`**，两组头均显示绿色 `已完成`、开放工单徽标归零（`null`），4 张单的回复跳转（`#3 → 回复 #10`、`#4 → 回复 #8`、`#1 → 回复 #2`、`#2 → 回复 #4`）`authorMatchesOwner` 全部为 `true`，截图目视排版清爽无溢出。
- Antigravity 冷启动/执行器容错三层加固与「先 `item_done` 再 `@` 交接」传递闭环（AM-19，2026-12-30）：
  - 变更范围：`host/backends/antigravity/args.ts`（198 行）、`client.ts`（407 行）、`index.ts`（465 行）、`host/items/binding.ts`（125 行）、`placeholder.ts`（369 行）、`closure.ts`（128 行）；回归测试补入 `tests/backends/antigravity.test.ts`、`tests/items/placeholder.test.ts`、`tests/handoff/handoff.test.ts`。
  - 自动化验证：`pnpm typecheck` 0 错误、`pnpm build`（`lib/rollback.js`、`lib/client.js`、`lib/index.js`）通过、`git diff --check` 无异常、所有修改文件 `<= 500` 行，全量非真实测试 **1217 / 1217 通过**（148 套件，含 `tests/domain/receipt-paths.test.ts`，0 失败，0 跳过，约 30.2 秒）。
  - 真实 `agy acp`（v1.6.5）端到端验证：
    1. `tests/real/antigravity.test.ts`：**1 / 1 通过**（47.3 秒）——人设注入、HTTP MCP `room_memory_write`、续接 `session/resume`、`room_ask_user` 提问卡回环、跨进程 `session/fork`；
    2. 真实 `agy acp` 故障注入实测（`--cloud_code_endpoint http://127.0.0.1:1`，独立临时目录）：**通过**（20.2 秒）——握手期 `modelsUnavailableIn` 精确拦截无模型响应、自动重试 3 次（2 条 `antigravity.openRetry` 日志）、全量吊销 3 个 MCP 令牌、0 次落库坏会话、0 次下发 `session/prompt`；经 `createApp` 房间仅发系统失败提示（零假回复），工单保持 `waiting` 而非 `done`；
    3. 真实 `agy acp` 多跳交接与连续续接实测（`PeerA → Real Agy [item_done + @PeerB] → PeerB` + 2 轮连续 `session/resume`）：**通过**（50.7 秒）——`Agy` 交接链路与同源协作单完整写入、3 张单全部闭环为 `done`、连续续接均正常完结且零 `failed to construct executor` 泄漏。
  - 一次性隔离真实 DSH 0.4.0-rc.2 + **ego-browser** 端到端实测（2026-12-30，`DSH_HOME=/tmp/dsh-am19-live`，`dsh-better-sidebar@0.37.0` + 本仓库 `link:`，独立临时空间「AM19隔离验证」，未碰用户桌面端 DSH 与 `~/.dsh`，测完已停服并删除临时目录）：
    - 启动日志 `bot-rooms.plugin.loaded → effect.storage {ok:true} → routes.registered {codex:true, cliAcp:true, claudeStreamJson:true}` 零报错；真实成员 `反重力`（`agy` 1.6.5）、`ccb`（`ccb-dev`）、`断网反重力`（`agy --cloud_code_endpoint http://127.0.0.1:1`）；
    - 场景 1（真实冷启动故障注入 `@断网反重力`）：宿主日志记录 2 次 `antigravity.openRetry`（共 3 次尝试）后以 `BackendOpenError` 结算 `turn.failed`，房间仅出系统失败提示、**0 条假 Bot 回复**，工单 `#1` 保持 `waiting`（不误关 `done`）；
    - 场景 2（真实单源交接 `@反重力` 回合中途 `room_item_update(to="done")` 再 `@ccb`）：`#4`（`反重力`）标 `done` 后依然记下 `交接 → ccb` 并自动生成同源协作子单 `#5`（`↳ 由 反重力 交接`），`ccb` 回复后 `#4`/`#5` 全部 `done`；
    - 场景 3（真实 3 回合往返 `ccb → 反重力 (session/resume) → ccb`）：`#6`（`ccb`）与 `#7`（`↳ 由 ccb 交接`）双单自动闭环 `done`，全程 `anyExecutorLeak: false`；
    - UI 与跳转核验：右栏无横向溢出（`scrollWidth 299 === clientWidth 299`），开放工单徽标仅计数 `#1`（`1`），`交接 →` 芯片点击同步闪亮目标单（`.br-item.br-flash`），6 个「回复 `#seq`」按钮（`#6→#21`、`#7→#19`、`#4→#13`、`#5→#15`、`#2→#6`、`#3→#11`）`authorMatchesOwner` **6 / 6 全部为 `true`**，截图目视排版清晰无溢出。
  - 重启后真实桌面端 DSH 复测（2026-12-30，`http://127.0.0.1:55654` + **ego-browser**「DSH 网页端」，临时房 `AM19桌面端复测` 测完已删，用户原有 4 个房间完整保留）：
    - 3 成员 4 回合接力（`大肥鱼 → 反重力 [中途 room_item_update(to="done") 后 @ccb] → ccb → 大肥鱼`）：辅助模型总结「发起三步接力并汇总结果收尾」同步生效，`反重力` 中途标 `done` 后仍完整记下 `交接 → ccb` 并生成深度 2 的 `↳ #3 ccb`（`由 反重力 交接`），右栏三级递进树清晰无溢出（`scrollWidth 299 === clientWidth 299`），`#1`/`#2`/`#3` **3/3 自动闭环为 `done`**；
    - 续聊复测（`@反重力` `session/resume`）：直接回复 `OK_RESUMED_55654`，`#4` 自动闭环为 `done`，全程零 `failed to construct executor` / `MODEL_PLACEHOLDER` 泄漏；
    - 交互核验：4 个「回复 `#seq`」按钮（`#4→#10`、`#1→#2`、`#2→#4`、`#3→#6`）`authorMatchesOwner` **4 / 4 全部为 `true`**，`交接 →` 芯片点击同步闪亮目标单与目标帖，截图目视排版正常。
