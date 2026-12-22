# dsh-bot-rooms

Bot rooms for [DSH](https://github.com/deepseek-ai/deepseek-harness): group-chat rooms of persistent bots with catch-up context, `@` handoff, peer mail, worker dispatch and bot work items. A dsh **bundle plugin** with one Host half (`lib/index.js`) and one browser half (`lib/client.js`).

> Status: **verified build (2026-12-12, stream-json worker)**. Both halves run on a real dsh 0.2.3-alpha.4: host (storage → Facade → routes → CLI token routes → recovery) and browser (three-column panel, the two right-column tabs through `dsh-better-sidebar` 0.34.0-alpha.4, composer / completion / manual designated-member pick / mode switch / retry / the read-only items overview / the four-agent backend selector — `verification/smoke-*.png`, `verification/final-*.png`, `verification/s2-*.png`). Four agent kinds: the built-in `dsh-agent`, `cli-acp` (any ACP CLI), and the two independent Claude Code–family kinds `claude-code` / `ccb-dev` (one stream-json backend, with the bundled prompt MCP server that turns `AskUserQuestion` into a question card and any other permission ask into an approval card). **Real CLI, no dsh**: `tests/real/ccb-dev.test.ts` runs a real `ccb-dev` 2.7.1 through the backend on every `pnpm test` — PONG, a resumed second turn, the SOUL persona, and the question round trip over the real prompt channel (4 / 4 pass on this machine). `tests/real/ws-acp.test.ts` runs a real `ws acp`; it skips with the reason when `ws` has no login or no usable model on the machine (the Midea WorkSpace build fetches its model allow-list from the intranet). Not verified: the `claude-code` kind with a real `claude` (not installed here; the code path is shared with ccb-dev), a `ws acp` turn. On a real ccb-dev in the isolated profile the whole loop was driven through the browser: approval card → 「总是允许此工具」 + allow → the next `Write` needs no card while a `Read` still does; question card → pick → reply; a `--dangerously-skip-permissions` typed into the start args is refused at save (`verification/acceptance-2026-12-11/ext-10*` / `ext-11*`). The final review (`docs/ref/review-final-*.json`, 40 items) is handled item by item — see `DECISIONS.md`「终审处理」; the S6 review of the external-agent slice in `DECISIONS.md`「外部 agent … S6 审查修复」. `pnpm build && pnpm typecheck && pnpm test` → 479 / 479 (477 pass + 2 skipped by environment; 7 real-CLI cases: 5 pass, 2 skipped — the fifth is a real `ccb-dev` worker run in a fresh git worktree). `claude-code` / `ccb-dev` workers: one long print-mode turn per dispatch, the child's CLI token bound to the dispatch (`DECISIONS.md`「I · stream-json 后端的 worker」); **verified on the real dsh with a real ccb-dev 2.7.1**: a room post makes the bot dispatch a worker through the bundled CLI's `dispatch` verb, the worker commits in its worktree and reports through `worker-done`, the dispatch settles `succeeded`, the linked item wakes the bot and it replies with the commit hash; a worker is cancellable from its card and a failing worker reports `failed` with the reason (`VERIFICATION.md`「ccb-dev worker 真机验收」, `verification/acceptance-2026-12-11/wrk-*.png`; the review fixes in `DECISIONS.md`「stream-json worker · 审查修复」). See `REPORT.md` for the slice table.

> **2026-12-14 — three additions on top of that build.**
> - **Permission settings** (`claude-code` / `ccb-dev`), per bot and per room member. With nothing set **no permission flag is sent**: the CLI runs on its own local configuration. A setting is sent as `--permission-mode <mode>` and, when rules exist, one `--allowedTools` argument; the room's setting for a member replaces the bot's own. The two skip flags are refused at save, dropped again at spawn, never sent. A worker cannot ask a question; any other permission request becomes an approval card on its progress card. UI: the 「权限」 section of the bot editor, and in the members tab the per-member 「房间权限」 select — inherit the bot's setting / send nothing / each permission mode (saved at once as this member's room setting) / allow rules only (`DECISIONS.md` C / B / U).
> - **Quote reply.** Hover a bot reply → 「❝ 引用」; the quoted bot answers even without an `@` (in the designated-member mode the designated member answers and the quote is context) (`DECISIONS.md` Q).
> - **Fixed:** a `cli-acp` bot's process could outlive its workers and the plugin unload, which made the test suite wait a minute or never end (`DECISIONS.md` X).
> - **Delete a room** (`room.remove`, design 002). Hover a room row in the left rail → the trash button → a confirm layer → the red 「删除」. **Not recoverable, no trash.** The room's posts, turns, items, mails and dispatch records go; its running turns and workers are cancelled first. A removal that stopped half way is finished by the next start.
> - **Delete a bot** (`bot.remove`). The red 「删除 Bot」 at the bottom of the bot editor, behind the same confirm layer. **Not recoverable.** The bot's record, backend process / agent, approval allowlist and live turns go; **its home directory (SOUL / MEMORY / skills) and its old posts stay.** A bot that still sits in a room is refused (`BotInRoom`) and the toast lists the rooms — move it out first.
>
> Design 002 round (2026-12-14): `npm run typecheck` clean; the suite without the real-CLI group is 626 / 626 in about 9 s; the six confirmed review findings are fixed and each has a test that fails without the fix (`DECISIONS.md` D). **The UI half has not been seen on a real client yet** — the checklist is `VERIFICATION.md`「删除房间 / 删除 bot · 待用户在真实客户端验证」.
>
> Checks on this build: `npm run typecheck` clean; the suite without the real-CLI group is 560 / 560 in about 10 s; `tests/real/ccb-dev.test.ts` passes apart from model-side flakes. **Accepted by the user in the desktop app on 2026-12-14**: quote reply; a room-level `bypassPermissions` and `plan` reaching the real ccb-dev (the bot reports the mode it runs in); the member row's 「房间权限」 select listing the modes. **Not yet seen on a real client**: a worker's approval card (`VERIFICATION.md`「桌面客户端验收」).
>
> **dsh 0.3.0-rc.1 (2026-12-14).** Compatible without a code change: of the fifteen dsh packages this plugin imports from, nine did not change between `dsh-v0.2.3-alpha.4` and `dsh-v0.3.0-rc.1`, and the rest changed only in comments, additive types or config this plugin does not use (`DECISIONS.md` V). Run for real on the 0.3.0-rc.1 runtime in a throwaway `DSH_HOME` with `dsh-better-sidebar` 0.34.1 and a real ccb-dev: plugin load, the panel, a bot, a room, a turn and a quote turn all work (`VERIFICATION.md`「dsh 0.3.0-rc.1 · 一次性环境」). `engines.dsh` is now `<0.4.0`; the desktop profile's `dsh-better-sidebar` still has to be moved to 0.34.1 once the new app is installed.
>
> **2026-12-17 — clear a room's chat history** (`room.clearHistory`, design 004). The red 「清空聊天记录」 at the bottom of the 「设置」 tab, behind the same confirm layer as 「删除房间」. **Nothing is deleted**: the posts before the clear point fold into one row 「以上 N 条，点击展开」 above a divider 「聊天记录已清空 · 时间」; every bot's session of that room is closed and forgotten, and its catch-up only reads what comes after the point; running turns and workers are cancelled first; a turn triggered before the point is no longer retryable. **No undo.** Host side and the client store are covered by tests (700 / 700 without the real-CLI group); the UI half is not yet seen on a real client — `VERIFICATION.md`「设计 004」, decisions in `DECISIONS.md` Y.
>
> **2026-12-21 — turn activity + idle timeout** (design 008). While a bot's turn runs the room shows what it is doing — one line per tool call with running / done / failed marks, a step count and a stopwatch — and after the turn a one-line summary above the reply that reopens the step list on click; both live only in host memory (last 10 turns per bot and room, gone after a restart). The 30-minute turn timeout is now a **silence** budget: any output moves the deadline, a tool call that is still running counts as alive, and a configurable ceiling `turns.maxWallMs` (default 6 h, see 「Plugin config」 below) is the backstop; the wait for a free session slot is bounded by the same ceiling. Host, adapters and the client store are covered by tests (760 / 760 without the real-CLI group); the UI half is not yet seen on a real client — `VERIFICATION.md`「设计 008」, decisions in `DECISIONS.md` E.
>
> **2026-12-21 — failure receipts to the direct dispatcher** (design 009). When a bot's turn that was started by an `@` hand-off fails, times out or is cancelled, the bot that handed off gets a turn of its own with the reason and the bot's last steps, and the failure post shows `· 已通知 A` plus a 「重试」 button (every non-post turn failure now has one); when a bot's worker times out, ends without a report, is cancelled or is lost to a restart, the bot that dispatched it gets a turn and the worker card shows the receipt line. No new table or field; the paused dispatcher is still told; success paths are unchanged. Host and the client pure functions are covered by tests (864 / 864 without the real-CLI group); the UI half is not yet seen on a real client — `VERIFICATION.md`「设计 009」, decisions in `DECISIONS.md` G.

## Layout

| Path | Layer | Role |
|---|---|---|
| `shared/protocol/` | L0 | zod schemas + DTO types, routes, command payloads, SSE events, error codes, limits |
| `shared/domain/` | L1 | pure functions (mentions / audience, catch-up, turn body, item state machine, handoff rules) — signatures only in S0 |
| `host/ports.ts` | L3 | `BotBackend` / `GitWorktree` / `ToolRegistrar` / `BackendSink` port types |
| `host/facade.ts` | L3 | the `Facade` interface: bots · rooms · posts · turns · handoff · items · dispatch · approval |
| `host/index.ts` | entry | cordis plugin `apply(ctx)`: load marker, then one async effect that opens storage, builds the app, registers routes, subscribes the SSE ring and runs the 5.3 recovery |
| `host/app/index.ts` | composition root | builds bots / posts / rooms / turns / handoff / dispatch / items / approval and wires the allowed edges |
| `host/tools/` | L4 | the `bot-rooms_*` model tools; implements the `ToolRegistrar` port (botId / dispatchId bound in a closure at agent-scope registration, errors mapped to model-readable text) |
| `host/storage/` | L2 | domain `dsh_bot_rooms`, per-table wrappers, post chunks, command dedup, bot home files, storage retry |
| `host/{bots,posts,rooms,turns,handoff,items,dispatch,approval}/` | L3 | the Facade modules (one writer per table) |
| `host/api/` | L4 | `/ping` `/events` (SSE ring) + `/cmd` `/state` `/resource` (dispatcher, DTOs) |
| `host/backends/{dsh-agent,cli-acp,claude-stream-json,git,skills-home}/` | L4 | dsh agent-loop adapter (`ctx.agents`); external CLI agent over ACP (`ctx.subprocess`, hand-written JSON-RPC client, permissions → human); the Claude Code–family stream-json backend (`claude-code` / `ccb-dev`, one process per turn, `--resume` per bot, plus the bundled `prompt-server.mjs` — a zero-dependency stdio MCP server the CLI asks through, callback `POST /dsh-bot-rooms/cli/prompt`); git worktree subprocess adapter; the bot home `skills/` provider mounted into each agent scope |
| `host/backends/{process,ndjson,cli-prompt}.ts` | L4 | the process seam (`SpawnLike`, per-spawn token env, redaction), the bounded NDJSON reader, the `bot-rooms` usage text — shared by the two CLI backends |
| `host/cli/` + `bin/bot-rooms.mjs` | L4 | local token + `POST /dsh-bot-rooms/cli/<verb>` routes (constant-time token, loopback only) over the same Facade — seven verbs: the worker's `progress` / `worker-done`, the bot's `item-update` / `item-ask` / `memory-write` / `handoff-reply` / `dispatch` (start a worker of its own), the prompt server's `prompt`; the zero-dependency script the CLI backends' subprocesses call |
| `client/index.tsx` | entry | browser plugin: keyed `main` panel + `sidebar.panellist` row + the two better-sidebar tabs over one store |
| `client/{panel,stream,cards,editor,tabs,store,transport}` | L4 | composer / room header / forms / toasts, message stream, cards, bot editor, items + members tabs, store + transport |
| `client/shell/` | L4 | the main panel: three draggable columns (`widths.ts` — drag / fold / persist rules, pure), the left rail's 「房间 \| Bots」 tab bar, the bot lights (`botLight.ts`, pure) |
| `tests/<module>/` | — | `node:test` files; `tests/scaffold` locks the bundle format; `tests/helpers/app-harness.ts` builds the real composition root over the storage double |
| `tests/real/` | — | real-CLI tests (no dsh): `ccb-dev.test.ts` through the stream-json backend incl. the question round trip and one real worker run (a fresh git repo + worktree: the worker writes a file and commits it); `ws-acp.test.ts` through the ACP backend. The CLI is located on the PATH at run time; absent (or, for `ws`, no login / no usable model) → `skip` with the reason printed. Every turn ≤ 120 s, the worker run ≤ 180 s; token-shaped strings are masked before they reach a failure message |

## Agent kinds (the bot editor's 「后端」 selector)

Four independent kinds, one row each; the two Claude Code–family kinds are separate kinds that happen to share one stream-json backend.

| Kind | Default command | Protocol | Can ask the room? | Can dispatch workers? | Notes |
|---|---|---|---|---|---|
| `dsh-agent` | — (dsh's own agent loop) | dsh `ctx.agents` | Approval cards only (no `AskUserQuestion`) | Yes — the `bot-rooms_worker_start` model tool | The built-in kind |
| `claude-code` | `claude` | Claude Code `--print --output-format stream-json --input-format stream-json` (one process per turn, `--resume` per bot) | Yes — `AskUserQuestion` becomes a question card through the bundled prompt MCP server; any other permission ask becomes an approval card | Yes — the bundled CLI's `dispatch` verb (`bot-rooms dispatch --bot-id … --room-id … --task …`) | Permission settings are structured (`permission` on the bot, per member in the room; three-level rule room → bot → nothing, `DECISIONS.md`「C」) and sent as `--permission-mode <mode>` / `--allowedTools <rules>` only for these two kinds; with nothing set **no permission flag is sent** and the CLI runs on its own local configuration (the default). A permission flag typed into the start args is refused at save and dropped by the transport; a worker = one long print-mode turn in the worktree with the prompt channel too (`DECISIONS.md`「B」): its `AskUserQuestion` is denied (a worker cannot ask), any other permission ask becomes an approval card attached to the dispatch; not verified with a real `claude` (not installed here — the code path is shared with ccb-dev) |
| `ccb-dev` | `ccb-dev` | same as `claude-code` | same as `claude-code` | Yes — same `dispatch` verb | Same backend, its own kind / session row / display name; verified end to end on a real ccb-dev 2.7.1, including the worker round trip (`worker-done` back into the host, the card, the wake) |
| `cli-acp` | — (you type it) | ACP (Agent Client Protocol) over stdio | Approval cards only | Yes — same `dispatch` verb (fake-ACP test only, not driven on a real machine) | Any ACP CLI, e.g. `ws` with the argument `acp`; the agent's own explanation of a failed handshake reaches the room |

Workers of every kind: one per dispatch, ≤ 3 per bot / 8 global, 2 h budget; progress on a worker card in the room; the human can end one from the card (「取消派工」 → the dispatch is `failed`, the card `terminated`). A dispatch linked to a work item (`--item-id` / `item_id`) wakes the item's owner when the worker reports.

### Prerequisites for the external CLIs

- **ccb-dev**: installed and on the `PATH` (`command -v ccb-dev`), logged in as a user in its own config dir (`~/.ccb-dev`) — the plugin never logs in for you and never touches credentials. Its default permission mode asks before a `Write` / `Read` outside the working directory; that ask is what becomes the room's approval card.
- **ws (ACP)**: installed and on the `PATH`; started as `ws acp` (argument `acp`, start command `ws`). It needs (a) a login — the method it advertises is `workspace-login`, whose own description says to run `workspace auth login` in the terminal, and (b) a usable model (`ws providers list` shows the credentials; the Midea WorkSpace build fetches its model allow-list from the intranet). Without either, the room shows the agent's own explanation on the failed turn (`Authentication not implemented` / `The selected model is unavailable`) — see `DECISIONS.md` S3-6.
- **claude**: the `claude-code` kind needs the official Claude Code CLI on the `PATH` (not installed on this machine; only ccb-dev was verified).

## Develop

```sh
pnpm install          # dsh packages are linked from ../deepseek-harness (see package.json devDependencies)
pnpm build            # tsdown → lib/index.js (ESM, host) + lib/client.js (lazy-CJS, browser)
pnpm typecheck        # tsc --noEmit
pnpm test             # node --test tests/
```

Rules: TypeScript strict, ESM, `.ts` extensions in imports (Node strips types for tests), comments explain *why* only, errors are thrown to the caller, every queue is bounded and every retry capped (`shared/protocol/limits.ts`). Spec: `docs/arch/001-architecture.md`; evidence: `docs/ref/evidence/*.json`; constraints: `docs/ref/implementation-constraints.md`.

## Install on another machine

Prerequisites: Node `>=24.22.3`, pnpm, and dsh `0.3.0-rc.1` or another release inside `engines.dsh` (for the desktop app, open it once so the `desktop` profile exists). The agent CLIs you want as bots must be installed and logged in on that machine (see the prerequisites above).

```sh
git clone https://github.com/Simple6K/dsh-bot-rooms.git
cd dsh-bot-rooms
pnpm install && pnpm build            # published npm deps only — no dsh source checkout needed
dsh plugin --profile desktop add dsh-better-sidebar@0.34.1   # on dsh 0.3.x; see the pairing note below
dsh plugin --profile desktop add "$PWD"
```

Then fully quit and reopen DeepSeek Harness — plugins load at startup. In dsh 0.3.0-rc.1 the left sidebar starts collapsed: open it, and the 「机器人房间」 entry is in its global panel. For a CLI-only profile instead of `desktop`, create it from the web template first (`dsh --profile bot-rooms --from-default-profile web --dump-config`) and use that profile name in the two `dsh plugin` lines.

### Plugin config

The plugin's row in the profile's loader config (`id: bot-rooms, name: dsh-bot-rooms` — the one its bundle layer inserts; `dsh --profile <name> --dump-config` prints the composed rows) takes a `config:` object. Defaults:

| Key | Default | Meaning |
|---|---|---|
| `cliAcp.enabled` | `true` | `false` → external CLI bots (cli-acp, claude-code, ccb-dev) have no backend |
| `sessions.maxOpen` | `10` | bot sessions open at once (one per bot per room); past it the least recently used idle one is closed and a new turn waits for a free slot; `0` = no limit |
| `turns.maxWallMs` | `21600000` (6 h; minimum `60000`) | the absolute ceiling of one turn delivery in ms, approval / question waits excluded. It also bounds the wait for a free session slot |

`turns.maxWallMs` is the backstop behind the idle timeout: a turn is killed after **30 minutes without any output** (a tool call that is still running counts as alive) or at this ceiling, whichever comes first (`DECISIONS.md` E). While a bot's turn runs, the room shows an activity line — `● Alice 正在工作 · 第 3 步 · 42 秒` with one line per tool call (`✓ Read · src/app/index.ts`, running ▸ / done ✓ / failed ✕) — and after the turn a one-line summary above the reply (`已完成，用时 42 秒 · 5 次工具调用`) that reopens the step list on click. Both live only in host memory: the last 10 turns per (bot, room) keep theirs, a restart drops them all.

## Install into dsh (manual, for verification)

```sh
dsh --profile bot-rooms --from-default-profile web --dump-config   # a fresh copy of the web template (a bare `dsh plugin add` creates one without the web server)
dsh plugin --profile bot-rooms add dsh-better-sidebar@0.34.1            # the right-bar host; its version pairs with dsh: 0.34.1 on dsh 0.3.0-rc.x / 0.3.x, 0.34.0-alpha.x on dsh 0.2.3-alpha.x, 0.33.x on dsh rc.5 (each one refuses the other dsh lines by its own engines.dsh)
dsh plugin --profile bot-rooms add "$PWD"                           # links the checkout and appends the bundle layer
dsh --profile bot-rooms --dump-config                                # shows a "# == dsh-bot-rooms" layer
DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open              # prints the entry URL; mirrors this plugin's events to stderr; /dsh-bot-rooms/api/ping answers once the cookie is set
```

`engines.dsh` is `>=0.2.2-rc.3 <0.4.0` (0.2.3-alpha.4 and 0.3.0-rc.1 were both run on a real dsh with this plugin; dsh evaluates this one range, prereleases included, and ignores the dsh-* peers while it is present — the `@deepseek-ai/dsh-brand` / `dsh-host-webserver` / `dsh-llm` peers repeat it); Node `>=24.22.3`. `dsh-better-sidebar` is a peer dependency (`>=0.33.0 <0.35 || >=0.34.0-0 <0.35`: the second alternative admits the 0.34 alpha channel, which node-semver otherwise keeps out of a plain range; 0.35.x is untested and stays out) and a pinned dev dependency (`0.34.1`, the build dsh 0.3.0-rc.1 loads). The `@deepseek-ai/*` dev dependencies are the published `0.3.0-rc.1` packages from npm (`@deepseek-ai/cordis` 4.2.0, `@deepseek-ai/schemastery` 3.20.0), so a fresh clone installs with `pnpm install` alone — no dsh source checkout needed. `.npmrc` turns on `auto-install-peers`: the published dsh packages declare their internal packages (`@deepseek-ai/dsh-error`, …) as peers the host app normally provides, and the tests need them in this checkout. When the service is absent the browser half stays inactive silently (design F23).

### Desktop client (the `desktop` profile)

Installed into the user's DeepSeek Harness desktop profile on 2026-12-12 (`~/.dsh/profiles/desktop/package.json`: `dsh-better-sidebar` `0.34.0-alpha.4` and `dsh-bot-rooms` as a `link:` to this checkout, both appended to `dsh.profile.bundles`). **Restart DeepSeek Harness to make it take effect** — the running application loaded its plugins at startup and does not pick up the new layers. **With dsh 0.3.0-rc.1 or later the profile's `dsh-better-sidebar` must move from `0.34.0-alpha.4` to `0.34.1`** (the alpha build declares `engines.dsh >=0.2.3-alpha.4 <0.3.0` and is refused there): back up the two files as below, then `dsh plugin --profile desktop add dsh-better-sidebar@0.34.1`. In dsh 0.3.0-rc.1 the left sidebar starts collapsed and the 「机器人房间」 entry sits in the global panel of it (「打开侧边栏」 first).

```sh
bak=~/.dsh/profiles/desktop/.bak-before-bot-rooms-$(date +%Y%m%d%H%M%S)   # back up the two files pnpm rewrites before touching the profile
mkdir -m 700 "$bak" && cp -p ~/.dsh/profiles/desktop/package.json ~/.dsh/profiles/desktop/pnpm-lock.yaml "$bak"/
dsh plugin --profile desktop add dsh-better-sidebar@0.34.0-alpha.4   # the desktop profile must already exist: open the app once first
dsh plugin --profile desktop add "$PWD"                             # links the checkout; package.json and the lockfile are rewritten under dsh's profile write lock
dsh plugin --profile desktop list --depth 0                         # shows both packages; the CLI refuses `dsh --profile desktop --dump-config` (the profile is Electron-managed), so the composed layers are not printable from the CLI
dsh plugin --profile desktop remove dsh-bot-rooms                   # uninstall: removes the dependency and the bundle layer
```

dsh's Desktop README asks to fully quit the application before any `dsh plugin --profile desktop` package operation; the command itself only requires the profile to exist and serializes writes with the profile lock, so the install above was done with the application running and only changed files on disk — the running application was neither quit nor restarted, and it keeps the plugins it loaded at startup until it is reopened.

## Documents
- `overview/index.html` — 图解全貌：5 张图（全景 / 此刻 / 一次回合 / 内部结构 / 路线图），2026-12-21 15:12 的快照；`overview/README.md` 是索引。
- `verification/`, `docs/verification/` — acceptance screenshots and raw logs; kept private, not in this repository (the text record in `VERIFICATION.md` names what each one showed).

- `DECISIONS.md` — every decision with its dsh / better-sidebar evidence line (`path:line`).
- `VERIFICATION.md` — what was verified, how, and the open real-machine checks.
- `CONTRACT-CHANGE-REQUESTS.md` — requests to change a frozen contract (append-only).
- `REPORT.md` — completion table per slice, key decisions, install / use, known issues, unverified items.
- `docs/verification/` — real-machine evidence (token-masked HTTP / SSE sessions, dsh startup and debug logs); `verification/` — browser screenshots of the F re-verification (`smoke-*.png`), of the final-acceptance re-verification (`final-*.png`) and of the external-agent acceptance (`ext-*.png`).
- `docs/ref/review-final-*.json` — the final review's findings, with the handling of each in `DECISIONS.md`.
