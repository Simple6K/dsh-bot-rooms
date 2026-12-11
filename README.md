# dsh-bot-rooms

Bot rooms for [DSH](https://github.com/deepseek-ai/deepseek-harness): group-chat rooms of persistent bots with catch-up context, `@` handoff, peer mail, worker dispatch and bot work items. A dsh **bundle plugin** with one Host half (`lib/index.js`) and one browser half (`lib/client.js`).

> Status: **verified build (2026-12-11, V final acceptance)**. Both halves run on a real dsh 0.2.3-alpha.4: host (storage → Facade → routes → CLI token routes → recovery) and browser (three-column panel, the two right-column tabs through `dsh-better-sidebar` 0.34.0-alpha.4, composer / completion / manual designated-member pick / mode switch / retry / the read-only items overview / the backend selector clicked in a real browser — `verification/smoke-*.png` and `verification/final-*.png`). The final review (`docs/ref/review-final-*.json`, 40 items: 1 blocker, 19 major, 20 minor) is handled item by item — see `DECISIONS.md`「终审处理」. Not verified: a real model reply (the isolated profile has no credentials, so both backends are proven only up to their failure paths — dsh-agent F1, cli-acp the agent's `-32603`), a real third-party ACP agent (Claude Code / Codex are not installed; `dsh --profile acp` was spawned from inside the plugin instead), cards. `pnpm build && pnpm typecheck && pnpm test` → 365 / 365. See `REPORT.md` for the slice table.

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
| `host/backends/{dsh-agent,cli-acp,git,skills-home}/` | L4 | dsh agent-loop adapter (`ctx.agents`), external CLI agent over ACP (`ctx.subprocess`, hand-written JSON-RPC client, permissions → human), git worktree subprocess adapter, the bot home `skills/` provider mounted into each agent scope |
| `host/cli/` + `bin/bot-rooms.mjs` | L4 | local token + `POST /dsh-bot-rooms/cli/<verb>` routes (constant-time token, loopback only) over the same Facade; the zero-dependency script ACP subprocesses call |
| `client/index.tsx` | entry | browser plugin: keyed `main` panel + `sidebar.panellist` row + the two better-sidebar tabs over one store |
| `client/{panel,stream,cards,editor,tabs,store,transport}` | L4 | composer / room header / forms / toasts, message stream, cards, bot editor, items + members tabs, store + transport |
| `tests/<module>/` | — | `node:test` files; `tests/scaffold` locks the bundle format; `tests/helpers/app-harness.ts` builds the real composition root over the storage double |

## Develop

```sh
pnpm install          # dsh packages are linked from ../deepseek-harness (see package.json devDependencies)
pnpm build            # tsdown → lib/index.js (ESM, host) + lib/client.js (lazy-CJS, browser)
pnpm typecheck        # tsc --noEmit
pnpm test             # node --test tests/
```

Rules: TypeScript strict, ESM, `.ts` extensions in imports (Node strips types for tests), comments explain *why* only, errors are thrown to the caller, every queue is bounded and every retry capped (`shared/protocol/limits.ts`). Spec: `docs/arch/001-architecture.md`; evidence: `docs/ref/evidence/*.json`; constraints: `docs/ref/implementation-constraints.md`.

## Install into dsh (manual, for verification)

```sh
dsh --profile bot-rooms --from-default-profile web --dump-config   # a fresh copy of the web template (a bare `dsh plugin add` creates one without the web server)
dsh plugin --profile bot-rooms add dsh-better-sidebar@0.34.0-alpha.4   # the right-bar host: 0.34.0-alpha.x on the dsh alpha channel (engines.dsh >=0.2.3-alpha.4), 0.33.x on dsh rc.5; 0.33.0 does not import on alpha.4
dsh plugin --profile bot-rooms add "$PWD"                           # links the checkout and appends the bundle layer
dsh --profile bot-rooms --dump-config                                # shows a "# == dsh-bot-rooms" layer
DSH_BOT_ROOMS_DEBUG=1 dsh --profile bot-rooms --no-open              # prints the entry URL; mirrors this plugin's events to stderr; /dsh-bot-rooms/api/ping answers once the cookie is set
```

`engines.dsh` is `>=0.2.2-rc.3 <0.3.0`; Node `>=24.22.3`. `dsh-better-sidebar` is a peer dependency (`>=0.33.0 <0.35 || >=0.34.0-0 <0.35`: the second alternative admits the 0.34 alpha channel, which node-semver otherwise keeps out of a plain range) and a pinned dev dependency (`0.34.0-alpha.4`, so the typecheck runs against the build the real dsh loads; `.npmrc` keeps pnpm from pulling its dsh alpha peers into this checkout). When the service is absent the browser half stays inactive silently (design F23).

## Documents

- `DECISIONS.md` — every decision with its dsh / better-sidebar evidence line (`path:line`).
- `VERIFICATION.md` — what was verified, how, and the open real-machine checks.
- `CONTRACT-CHANGE-REQUESTS.md` — requests to change a frozen contract (append-only).
- `REPORT.md` — completion table per slice, key decisions, install / use, known issues, unverified items.
- `docs/verification/` — real-machine evidence (token-masked HTTP / SSE sessions, dsh startup and debug logs); `verification/` — browser screenshots of the F re-verification (`smoke-*.png`) and of the final-acceptance re-verification (`final-*.png`).
- `docs/ref/review-final-*.json` — the final review's findings, with the handling of each in `DECISIONS.md`.
