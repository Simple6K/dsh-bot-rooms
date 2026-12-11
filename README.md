# dsh-bot-rooms

Bot rooms for [DSH](https://github.com/deepseek-ai/deepseek-harness): group-chat rooms of persistent bots with catch-up context, `@` handoff, peer mail, worker dispatch and bot work items. A dsh **bundle plugin** with one Host half (`lib/index.js`) and one browser half (`lib/client.js`).

> Status: **integrated build (2026-12-11)**. Host half wired end to end on a real dsh (storage → Facade → routes → recovery), browser panel written but not yet clicked in a real browser because `dsh-better-sidebar` 0.33.0 cannot load on the local dsh 0.2.3-alpha.4 (design F23 keeps the client half silent). Not implemented: `host/tools` (`bot-rooms_*` tools), `backends/cli-acp` + `host/cli`, `backends/skills-home`; `host/dispatch` is untested. See `REPORT.md` for the slice table.

## Layout

| Path | Layer | Role |
|---|---|---|
| `shared/protocol/` | L0 | zod schemas + DTO types, routes, command payloads, SSE events, error codes, limits |
| `shared/domain/` | L1 | pure functions (mentions / audience, catch-up, turn body, item state machine, handoff rules) — signatures only in S0 |
| `host/ports.ts` | L3 | `BotBackend` / `GitWorktree` / `ToolRegistrar` / `BackendSink` port types |
| `host/facade.ts` | L3 | the `Facade` interface: bots · rooms · posts · turns · handoff · items · dispatch · approval |
| `host/index.ts` | entry | cordis plugin `apply(ctx)`: load marker, then one async effect that opens storage, builds the app, registers routes, subscribes the SSE ring and runs the 5.3 recovery |
| `host/app/index.ts` | composition root | builds bots / posts / rooms / turns / handoff / dispatch / items / approval and wires the allowed edges |
| `host/storage/` | L2 | domain `dsh_bot_rooms`, per-table wrappers, post chunks, command dedup, bot home files, storage retry |
| `host/{bots,posts,rooms,turns,handoff,items,dispatch,approval}/` | L3 | the Facade modules (one writer per table) |
| `host/api/` | L4 | `/ping` `/events` (SSE ring) + `/cmd` `/state` `/resource` (dispatcher, DTOs) |
| `host/backends/{dsh-agent,git}/` | L4 | dsh agent-loop adapter (`ctx.agents`), git worktree subprocess adapter |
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
dsh plugin --profile bot-rooms add "$PWD"                           # links the checkout and appends the bundle layer
dsh --profile bot-rooms --dump-config                                # shows a "# == dsh-bot-rooms" layer
dsh --profile bot-rooms --no-open                                    # prints the entry URL; /dsh-bot-rooms/api/ping answers once the cookie is set
```

`engines.dsh` is `>=0.2.2-rc.3 <0.3.0`; Node `>=24.22.3`. `dsh-better-sidebar` is a peer dependency (the two right-bar tabs register through it in later slices); when it is absent the browser half stays inactive silently (design F23).

## Documents

- `DECISIONS.md` — every decision with its dsh / better-sidebar evidence line (`path:line`).
- `VERIFICATION.md` — what was verified, how, and the open real-machine checks.
- `CONTRACT-CHANGE-REQUESTS.md` — requests to change a frozen contract (append-only).
- `REPORT.md` — completion table per slice, key decisions, install / use, known issues, unverified items.
- `docs/verification/` — real-machine evidence (token-masked HTTP / SSE session, dsh startup log).
