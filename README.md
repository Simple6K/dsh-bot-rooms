# dsh-bot-rooms

Bot rooms for [DSH](https://github.com/deepseek-ai/deepseek-harness): group-chat rooms of persistent bots with catch-up context, `@` handoff, peer mail, worker dispatch and bot work items. A dsh **bundle plugin** with one Host half (`lib/index.js`) and one browser half (`lib/client.js`).

> Status: **S0 scaffold**. The package builds, typechecks, tests and is loadable as a dsh bundle; the contracts (`shared/protocol`, `shared/domain`, `host/ports.ts`, `host/facade.ts`) are frozen for parallel development. Nothing is wired yet.

## Layout

| Path | Layer | Role |
|---|---|---|
| `shared/protocol/` | L0 | zod schemas + DTO types, routes, command payloads, SSE events, error codes, limits |
| `shared/domain/` | L1 | pure functions (mentions / audience, catch-up, turn body, item state machine, handoff rules) — signatures only in S0 |
| `host/ports.ts` | L3 | `BotBackend` / `GitWorktree` / `ToolRegistrar` / `BackendSink` port types |
| `host/facade.ts` | L3 | the `Facade` interface: bots · rooms · posts · turns · handoff · items · dispatch · approval |
| `host/index.ts` | entry | cordis plugin `apply(ctx)` — logs `bot-rooms.plugin.loaded`; wiring lands here |
| `host/{storage,posts,rooms,turns,handoff,items,dispatch,approval,api,tools,cli,backends/*}` | L3/L4 | empty module directories for the slice agents |
| `client/index.tsx` | entry | browser plugin: empty keyed `main` panel + its `sidebar.panellist` entry |
| `client/{panel,stream,cards,editor,tabs,store}` | L4 | empty module directories for the client agents |
| `tests/<module>/` | — | `node:test` files; `tests/scaffold` locks the bundle format |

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
dsh plugin --profile bot-rooms add ./dsh-bot-rooms   # links the checkout and appends the bundle layer
dsh --profile bot-rooms --dump-config                 # shows a "# == dsh-bot-rooms" layer
dsh --profile bot-rooms
```

`engines.dsh` is `>=0.2.2-rc.3 <0.3.0`; Node `>=24.22.3`. `dsh-better-sidebar` is a peer dependency (the two right-bar tabs register through it in later slices); when it is absent the browser half stays inactive silently (design F23).

## Documents

- `DECISIONS.md` — every decision with its dsh / better-sidebar evidence line (`path:line`).
- `VERIFICATION.md` — what was verified, how, and the open real-machine checks.
- `CONTRACT-CHANGE-REQUESTS.md` — requests to change a frozen contract (append-only).
- `REPORT.md` — maintained by the documentation agent.
