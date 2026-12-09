# VERIFICATION

> What was verified, how, and what still needs a real dsh. Append a section per slice.

## S0 · Scaffold (2026-12-09)

| Check | Command | Result |
|---|---|---|
| Install (link deps from deepseek-harness, registry deps pinned) | `pnpm install` | pass |
| Build host ESM `lib/index.js` + browser lazy-CJS `lib/client.js` | `pnpm build` | pass |
| Typecheck (strict, host + client + tests in one program) | `pnpm typecheck` | pass |
| Tests | `pnpm test` (34 tests) | pass |
| Client bundle is a valid lazy-CJS registration; factory is lazy; exports `apply/inject/PANEL_ID/NS`; only baseline `require`s | `tests/scaffold/client-format.test.ts` | pass |
| Package manifest / bundle layer match the dsh bundle + client contract | `tests/scaffold/package.test.ts` | pass |
| Host entry is a cordis plugin logging `bot-rooms.plugin.loaded` / `.unloaded` | `tests/scaffold/host-entry.test.ts` | pass |
| Protocol / domain enum sets equal (I15); SSE ids and frames; route helpers; error → status map; command and DTO zod validation; domain contract throws `not implemented` | `tests/protocol/*`, `tests/domain/*` | pass |
| Format parity with `bsb/lib/client.js` (same banner / intro / `return module.exports;` / `sourceMappingURL` trailer) | byte inspection of `lib/client.js` vs `dsh-bots-插件设计/vendor-ref/dsh-better-sidebar-0.33.0/lib/client.js:1-2` and tail | pass (visual + regex) |

### Not verified in S0 (needs a running dsh — design Q1–Q4)

| # | Check | How |
|---|---|---|
| 1 | `dsh plugin --profile bot-rooms add ./dsh-bot-rooms` installs the checkout and appends the bundle; `dsh --profile bot-rooms --dump-config` shows the `dsh-bot-rooms` layer | run the two commands |
| 2 | Host half loads: `bot-rooms.plugin.loaded` appears in the dsh log | start the profile |
| 3 | Browser half loads: sidebar shows a "Bot Rooms / 机器人房间" entry; selecting it opens the empty main panel | open the web UI |
| 4 | `/plugins/dsh-bot-rooms/client.js` served; the browser console has no module-loader error | devtools network |
| 5 | Desktop (Electron) profile loads the same bundle | `dsh-desktop` |

## Empty table for later slices

| Slice | Check | Command | Result |
|---|---|---|---|
| S1 | — | — | — |
| S2 | — | — | — |
| S3 | — | — | — |
| S4 | — | — | — |
| S5 | — | — | — |
| S6 | — | — | — |
| S7 | — | — | — |
| S8 | — | — | — |
