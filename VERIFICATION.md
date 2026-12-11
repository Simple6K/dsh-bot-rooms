# VERIFICATION

> What was verified, how, and what still needs a real dsh / browser. One section per slice; every
> ✅ row names the command or the file that proves it. Real-machine evidence: `docs/verification/smoke-2026-12-09/`
> (`smoke-http.txt` = the HTTP / SSE session, `dsh-startup.log` = dsh's own output; the launch token is masked).
> Environment: dsh `0.2.3-alpha.4` (the `dsh` on `$PATH`, DeepSeek Harness.app build), Node `v26.14.0`,
> isolated profile `bot-rooms` (fresh copy of the shipped `web` template + this checkout as a `link:` bundle).

## Full gate (run on 2026-12-11, after the last change)

| Check | Command | Result |
|---|---|---|
| Build | `pnpm build` | ✅ `lib/index.js` 198 kB (ESM, host) + `lib/client.js` 150 kB (lazy-CJS, browser) |
| Typecheck (strict, one program) | `pnpm typecheck` | ✅ 0 errors |
| Tests | `pnpm test` | ✅ 201 pass / 0 fail (3 consecutive runs identical) |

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
| **Q3 / Q4** the panel, the right-column tabs and late `betterSidebar` activation | not reachable: `dsh-better-sidebar` 0.33.0 cannot import on dsh 0.2.3-alpha.4 in this machine (I-18), so the client half stays INACTIVE by design (F23) | ❌ not verified |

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
| `bot-rooms_memory_write` tool registered into the bot's agent scope | no `host/tools` module in this build | ❌ not done |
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
| `backends/dsh-agent`: `agents.create` with the bot's cwd, persona section, `followup` + `whenIdle`, reply capture, cancel, approval waterfall | real dsh: the session was created and recorded (`backends` record with `sessionId`), the turn ran and settled through the F1 failure path because the isolated profile has no model credentials (`smoke-http.txt` §10–§11). A real model reply was **not** produced | ⚠️ open path verified, happy path not |
| Approval card through the dsh `approval/request` waterfall | not exercised (needs a running model) | ❌ not verified |
| `bot-rooms_*` tools via `ToolRegistrar` (R4 / C2) | no `host/tools` module | ❌ not done |

## S3 · Panel + stream (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Client hint and host refusal come from the same `domain.audience` / `formatAudience` | `tests/domain/mentions.test.ts` (formatAudience), `Composer.tsx` imports both | ✅ (unit) |
| Global `/state` before a room is selected; `/state` for a room; buffered events replay (C6); resync → refetch bounded to 5 | `tests/client-infra/store-controller.test.ts`, `store-reducer.test.ts` | ✅ |
| Host frames decoded by the client parser | `tests/client-infra/sse-handler.test.ts` | ✅ |
| HTTP face: zod → dispatcher → `{ok, commandId, result}`; `MentionInvalid` → 400 `{code, message}`; F22 replay returns the first result; `/state` ± roomId; `/resource` post page with `nextBeforeSeq`; 405 / 400 | `tests/api/routes.test.ts`, `smoke-http.txt` §7–§11 | ✅ |
| Stream, composer with 「将唤醒谁」, @ completion, room header mode switch + degrade toast, cards, editor, items / members tabs | implemented (`client/panel`, `client/stream`, `client/cards`, `client/editor`, `client/tabs`); bundle served to the page | ⚠️ compiled + served, **not clicked in a browser** (Q3 blocked by F23) |
| Three refusals visible in the UI (decision 8) | toast path exists (`runCommand` → `notify`), not observed in a browser | ❌ not verified |

## S4 · Hand-off (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| A reply that `@`-names a member wakes it once (handoff turn, depth 1, body with the requester + `handoff_reply` note); a repeated `handoff-eval` adds no turn | `tests/handoff/handoff.test.ts` #1 | ✅ |
| Decline → `handoff_result` mail owed → `handoff-result` command → source bot's turn with the decliner + reason and empty catch-up; `handoffEvaluated` preset; no second hand-off; `AlreadyAnswered` / `NotAddressee`; same decline idempotent | `tests/handoff/handoff.test.ts` #2 | ✅ |
| **F34**: a done turn whose evaluation was lost is re-evaluated at startup (commit only; the existing target turn is not pushed twice) | `tests/handoff/handoff.test.ts` #3 | ✅ |
| `markDone` → kill before `commit` with a reserved-but-unpushed target → F17 replays it | covered indirectly (#3); no dedicated kill test | ⚠️ |
| `bot-rooms_handoff_reply` tool | no `host/tools` module (the test calls `Facade.handoff.reply` directly) | ❌ not done |

## S5 · Items + question card (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| Human-created item owes a wake → pump → `wake` turn with the item title in the body → `sent` | `tests/items/items.test.ts` #1 | ✅ |
| I7: non-owner bot → `NotOwner`; owner may reopen `done`, never a human-cancelled item (`ItemClosed`); closed item refuses appends | `tests/items/items.test.ts` #2 | ✅ |
| `ask` → question card via the executor (`open`, options, recommended) → `item-answer` patches `answered` + mailed event → owner woken; closing an item expires an open card (F27) | `tests/items/items.test.ts` #3 | ✅ |
| Status enum sets equal across the four layers (I15) | `tests/protocol/enums.test.ts` | ✅ |
| Pump back-off 30 / 60 / 120 s, give-up at 5 → system post (F26 / F32); ask open timeout 30 s + 3 card retries | `nextMailAttempt` unit-tested (`tests/domain/items.test.ts`); the 30 s timers are not waited for in tests | ⚠️ timers not exercised |
| Close guard with a live worker (`ItemHasOpenWork`) | `closeGuard` unit-tested; no dispatch in the app tests | ⚠️ |
| `bot-rooms_item_*` tools | no `host/tools` module | ❌ not done |

## S6 · Dispatch workers (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `host/dispatch` + `backends/git` written (pool 3 / 8, worktree prepare, progress card, coalesced progress, once-only `worker_done`, F14 `unknown`) | code only | ⚠️ no tests |
| A real worker on a temp repo | needs `BotBackend.openWorker` (cli-acp) — not available | ❌ not verified |

## S7 · CLI (ACP) backend + approval card (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `host/approval` (pending table, `annotate`, allowlist, `approval-resolved` executor path, F9 cancelled sweep) | code + turns tests touch `settle`; `approval.decide` end-to-end not exercised | ⚠️ |
| `backends/cli-acp`, `host/cli` + token route (ADR-13), persona in the task text | not implemented | ❌ not done |

## S8 · Members tab paths + import (2026-12-11)

| Check | Evidence | Result |
|---|---|---|
| `setDefaultWorkingDir` writes the `rooms` table only (I21); absolute-path check | code; no dedicated 「bots 表无写事件」test | ⚠️ |
| Members tab: room default on top, member rows with own dirs or 「用房间默认」, reveal via `revealPath` (F25), add / remove | code + `tests/client-infra/tabs-registration.test.ts` (reveal guards) | ⚠️ not clicked in a browser |
| Import SOUL / MEMORY / skill (reserved import surface, no templates) | `tests/bots/bots.test.ts` #3 | ✅ |
| `backends/skills-home` skills provider | not implemented | ❌ not done |

## Not verified on a real machine (summary)

| # | What | Why | How to verify |
|---|---|---|---|
| 1 | Main panel, right-column tabs, composer hint, cards, editor in a browser | `dsh-better-sidebar` 0.33.0 does not import on dsh 0.2.3-alpha.4 here (F23 keeps the client half inactive) | install a compatible better-sidebar (or any build whose `inject` resolves), open the web UI, click through: new bot → new room → post → reply → @ completion → mode switch → approval / question cards |
| 2 | A real model reply through `backends/dsh-agent` | the isolated profile has no model credentials (none were added on purpose) | give the profile a model, post `@Alice hello`, expect a bot reply post and `turn.state = done` |
| 3 | Approval card from a live `approval/request` | needs 2 | run a tool that asks permission, click 允许 / 拒绝 on the card |
| 4 | `bot-rooms.plugin.loaded` in the dsh log | the web profile prints nothing below warning on stdout and no file carried the marker | run with a log level that shows info, or check `routes.registered` |
| 5 | Single-command disk p50 / p99 | not measured | time `rooms.post` over 100 posts with 1 / 3 / 10 audience members |
| 6 | SSE `resync` after the 1024 ring wraps | would need 1025 writes | script 1025 posts, keep one `/events` connection open, expect `event: resync` |
| 7 | Desktop (Electron) profile | not attempted | `dsh-desktop` with the same bundle |
EOF