# CONTRACT-CHANGE-REQUESTS

> Frozen contracts: `package.json`, `tsconfig.json`, `tsdown.config.ts`, `shared/protocol/*`,
> `shared/domain/*`, `host/ports.ts`, `host/facade.ts`, `host/index.ts`, `client/index.tsx`.
> Need a change? Append one entry here (what, why, which module waits for it) and bridge it locally
> with an adapter inside your own module in the meantime. The integration agent applies accepted entries.

| Date | From (module) | Contract | Change | Why | Blocking? |
|---|---|---|---|---|---|
| — | — | — | — | — | — |
| 2026-12-09 | host/storage | `package.json` | Add `@deepseek-ai/dsh-storage-domain`, `@deepseek-ai/dsh-storage`, `@deepseek-ai/dsh-home-paths` (and optionally `@deepseek-ai/dsh-atomic-write`) as `link:` devDependencies + peerDependencies (same harness checkout as the other links); then replace `host/storage/kv-adapter.ts` with the real `defineDomain` / `domainTable` / `Domain` / `KvTable` / `DomainError` imports and `host/storage/dsh-home.ts` with `dshPath('data', …)` / `resolveDshHome` | L2 must call the real domain API without guessing; the local mirror is 1:1 but unverified against the real package until it resolves. Runtime is NOT blocked: the real facility object satisfies the structural type | No |
| 2026-12-09 | host/storage | `shared/protocol/constants.ts` | `STORAGE_DOMAIN = 'dsh-bot-rooms'` cannot be a dsh unit name (`UNIT_NAME_RE` rejects `-`, Q5 resolved). Either rename the constant to `dsh_bot_rooms`, or keep it as the display prefix and have `host/index.ts` log `STORAGE_DOMAIN_NAME` from `host/storage/spec.ts` | The startup log currently prints a domain name that is never opened; one source of truth for the unit name | No |
| 2026-12-09 | host/storage | `shared/protocol/errors.ts` | `BotRoomsError(code, message, options?: { cause?: unknown })` — add the standard `cause` option | Storage wraps backend errors and currently attaches `cause` by property assignment; a proper option keeps the chain for logs without a cast | No |
| 2026-12-09 | host/storage | `host/facade.ts` | `PostsFacade.mutateCard(postId, patch)` → `mutateCard(roomId, postId, patch)` (the `card-patch` / `approval-*` `RoomCommand`s already carry `roomId`) | Posts are chunked per room (`<roomId>_<n>`), so locating a post needs its room; without it host/posts must keep a global `postId → roomId` map | No |
| 2026-12-09 | host/api + client (A3) | `client/index.tsx` (frozen) — **already applied, please review**: `inject` gained `'betterSidebar'`; `apply` now creates the shared `ClientStore`, starts the `/events` loop inside `ctx.effect`, registers the main panel through `StoreProvider` and calls `registerTabs` | The task assigned these to A3 (tabs registration + `inject=['betterSidebar']`, design 3.3). Without `betterSidebar` in `inject` the tab registration would throw at `apply` time | No (done) |
| 2026-12-09 | host/api + client (A3) | `tsdown.config.ts` (frozen) — **already applied, please review**: client footer now emits `meta: () => ({ stylesheets: { "client/styles.css": … } })` from `client/styles.css`; host face gets `define: process.env.BOT_ROOMS_VERSION` | The task asked for the prototype tokens in `client/styles.css`; the loader's stylesheet metadata is the documented way to install it (`client-module.ts:4-12`); `/ping` reports the version | No (done) |
| 2026-12-09 | client/store (A3) | `shared/protocol/commands.ts` | Make `envelope()` generic on the literal: `const envelope = <const T extends string, S extends z.ZodRawShape>(type: T, shape: S) => z.object({ commandId, type: z.literal(type), …shape })` so `CommandDto` is a real discriminated union on `type` | Today every member has `type: string`, so `Extract<CommandDto, {type:'room.markRead'}>` is `never` and `ClientStore.send` cannot type the payload per command (it takes the distributive `Omit<CommandDto,'commandId'>`). Runtime unaffected (zod still validates the literal) | No |
| 2026-12-09 | client/store (A3) | `host/api` `/state` (design 4.2, route frozen in `shared/protocol/routes.ts`) | Optional: allow `GET /state` **without** `roomId` → `{epoch, atSeq, bots, rooms, posts: [], items: [], turns: []}` (`room` undefined) | Before the first room is selected the left rail has no way to learn `bots` / `rooms` except picking a room; today the store adopts the resync seq as watermark without a snapshot in that case. Not blocking: the UI asks the user to pick a room | No |
| 2026-12-09 | host/api (A3) | `host/index.ts` wiring (integration agent) | Register `registerApiRoutes(ctx.webServer, { bus })`, `subscribeDomain(ctx, bus)`, `subscribeFacade(facade, bus)` inside `ctx.effect`; create one `EventBus` per plugin instance; add `@deepseek-ai/dsh-host-webserver` to `inject` | These are the three exports of `host/api` the S0 slice delivers; nothing in `host/index.ts` calls them yet | Yes (for the S0 real-machine check) |

## Applied by the integration / F pass (2026-12-11)

The integration agent never ran (rate limit); the F pass applied the following contract changes itself and recorded each in `DECISIONS.md` (I-4, I-8, I-9, I-10, I-14, I-17).

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/commands.ts` | `envelope()` made `<const T extends string, S …>` so `CommandDto` is a real discriminated union (request #6 above) | The dispatcher's `switch (command.type)` needs per-member payload types | — |
| `shared/protocol/commands.ts` | `RoomCommand` += `system-post`, `item-ask`, `item-answer`, `worker-card`; `turn-finished` += `state?` | Only the executor writes posts (I14); the ask / answer / worker-card / notice paths had no command | I-4 |
| `shared/protocol/commands.ts` | `CommandDto` += `item.create` (`roomId`, `ownerBotId`, `title`, `doneMeans?`); `CommandResult` += `{type:'item', id}` | A human creates work items from the 「Bot 工单」tab (S5) | — |
| `shared/protocol/dto.ts` | `ApprovalCardDto.callId?`; bot resource page += `soul?`, `memory?` | `approval.decide` needs the pending approval's id from the card; the editor reads SOUL/MEMORY | I-9, I-16 |
| `shared/domain/types.ts` | `Card.approval.callId?` | mirrors the DTO / record field | I-9 |
| `host/storage/records.ts` | `CardRecord.approval.callId?`, `ItemRecord.ask.questions?`, `ItemRecord.closedBy?` (all optional, ADR-3) | same as above + I-10 | I-9, I-10 |
| `client/transport/http.ts` / `client/store/controller.ts` / `reducer.ts` | `/state` without `roomId` (request #7 above) applied; `loadOlder(roomId, beforeSeq)`, `readBotFiles(botId)` added to the store | Left rail before room selection; older pages; editor files | I-8 |
| `package.json` | devDependencies += `link:` `@deepseek-ai/dsh-agent`, `dsh-llm`, `dsh-session`, `dsh-system-prompt`, `dsh-user-approval` | Types + `createUserMessage` / `brandString` for the dsh-agent adapter | I-14 |
| `host/index.ts`, `host/facade.ts` (unchanged), `host/ports.ts` (unchanged) | `host/index.ts` wired (`inject = ['storageDomain','webServer']`) | the integration step's own task | I-15 |

Not applied: request #4 (`mutateCard(roomId, postId, patch)`) — bridged inside `host/posts` (I-3). Requests #1–#3 (real storage-domain package imports) stay as they were: the structural mirror is what ran on the real dsh in the smoke test (`docs/verification/smoke-2026-12-09/`).

## Applied by T1 · host/tools (2026-12-11)

Frozen contracts changed by the tools slice; each is additive (optional members) and recorded in `DECISIONS.md` (T1-4, T1-7, T1-8).

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `host/ports.ts` | `ToolRegistrar.register(scope, botId, binding?: ToolScopeBinding)` with `ToolScopeBinding { sessionId, workerDispatchId }` (new type) | The port could not tell a worker session from the bot's turn session; worker tools take their identity from this backend binding (never from arguments) and the memory op key needs the session id | T1-4 |
| `host/facade.ts` | `ItemsFacade` += `edit(itemId, patch: ItemPatch, actor)`, `detail(itemId): ItemDetail \| undefined`; new types `ItemPatch`, `ItemDetail` | `item_set` / `item_link` must change title / description / doneMeans and append a link; `item_show` needs number / description / doneMeans / closedBy / events that `BotItem` does not carry. Implemented in `host/items` | T1-8 |
| `shared/domain/types.ts` | `TurnBodyInput.handoff` += `handoffId?: string` (optional) | The hand-off turn body names the mail the reply tool answers | T1-7 |
| `shared/domain/turnBody.ts` | `HANDOFF_REPLY_TOOL = 'bot-rooms_handoff_reply'` (was `'handoff_reply'`); the note is `call bot-rooms_handoff_reply(handoff_id="<id>", accept=true) …` | The name must equal the registered tool name (ADR-11); `tests/handoff` updated accordingly | T1-7 |
| `host/app/index.ts` | `AppOptions` += `shell?: ShellRunner`; `BotRoomsApp` += `tools: ToolRegistrarModule` (built by `createApp` after the Facade) | The composition root wires the `ToolRegistrar` port implementation over the finished Facade | T1-1 |

Not a contract change: `WorkerInput.dispatchId` was added by the concurrent cli-acp slice (S7); `host/dispatch` passes it and `host/tools` only reads the binding the backend hands over.

## Applied by C · client final-review fixes (2026-12-11)

Frozen contracts changed by the client pass of the final review (`docs/ref/review-final-client.json`); every entry is additive (optional members, or new members), recorded in `DECISIONS.md`「终审处理 · client」.

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/commands.ts` | `CommandDto` += `item.resend {itemId, eventId}`; `UpdateBotCommandSchema.patch` += `agent?: AgentRefDto`; `AnswerQuestionCommandSchema.answers` entries are `min(1)` (one entry per question — the bound stays `askQuestionsMax`, the question bound); `RoomCommand['system-post']` += `notice?` | the 「重发」 button (F26 / F32); the backend selector (decision 4); no empty answer entry; the retry kind of a system post (F31) | C-9, C-7, C-4 |
| `shared/protocol/dto.ts` | `PostDtoSchema` += `notice?: SystemNoticeDto` (`handoff-incomplete {turnOpId}` \| `mail-failed {itemId, eventId}`); `StateDtoSchema` += `dispatches?: DispatchDto[]` | the stream renders the retry button from the kind, never from the prose; BotLight `workerRunning` | C-9, C-11 |
| `shared/domain/types.ts` | `Post` += `notice?: SystemNotice` (optional, so existing post literals are unchanged) | mirrors the record / DTO | C-9 |
| `shared/domain/items.ts` | new pure `answerEntries(questions, choices)` | the question card's submit mapping: one entry per question, in order | C-4 |
| `host/storage/records.ts` | `PostRecordSchema` += `notice?` (optional; chunks written before it still parse, ADR-3) | persistence of the above | C-9 |

Kept, not removed: `item.create` / `item.transition` stay on the wire although no view sends them any more (the host implements and tests them; the human `force` path past the close guard still uses `item.transition`). The right column is an overview only (decision 6).

## Applied by H · host final-review fixes (2026-12-11)

Frozen contracts changed by the host pass of the final review (`docs/ref/review-final-host.json`, `docs/ref/review-final-other.json`); each is additive or a documented deviation, recorded in `DECISIONS.md`「终审处理 · host」.

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/limits.ts` | `replayRetryDelaysMs` removed; `replayConcurrencyMax` is now read (`host/turns`) | The replay's own retry delays were never used: a replayed turn's open retries are `backendOpenRetryDelaysMs` (the same 2 s / 6 s) inside `openSession`, so the second constant was a duplicate of the first. The concurrency cap is enforced as designed (≤ 8 in flight) | H-13 |
| `host/facade.ts` | `RoomsFacade.addMember` on a member already in the room throws `invalidRequest` (was `NotMember`); `TurnsFacade.settle` doc: a still-`reserved` turn releases its global reservation here | `NotMember` means "is not a member" (rooms:408, tools/botTools.ts:100); I17's exactly-once release needs one settlement entry | H-8, H-9 |
| `host/ports.ts` (unchanged types) / `host/backends/cli-acp/index.ts` options | `CliAcpBackendOptions` += `issueToken?`, `revokeToken?`; `fallbackCwd` has no adapter-side default any more (absent + no cwd → `BackendOpenError('config')`) | Per-subprocess CLI identity (H-12); decision 13 path convention (H-6) |
| `host/cli/index.ts` | `CliDispatcher = (verb, body, identity?)`; `CliRouteDeps` += `resolveIdentity?`; new `CliIdentity`, `createCliIdentityRegistry`, `CLI_IDENTITIES_MAX`; `unauthorized` from the dispatcher answers 403 | Identity resolved from the token, never taken from the body (design 3.4 `ToolContext.botId` 不可伪造) | H-12 |
| `host/index.ts` | The ACP child env no longer carries the global CLI token nor `DSH_BOT_ROOMS_CLI_CONFIG`; each spawn gets a bound token through `cliIdentities` | Same as above | H-12 |
| `package.json` | `peerDependencies` += `@deepseek-ai/dsh-brand`, `@deepseek-ai/dsh-llm` (`>=0.2.2-rc.3 <0.3.0`) | `lib/index.js` imports both at runtime; they were only `link:` dev dependencies | H-29 |
| `host/rooms/index.ts` (module surface) | `RoomsModule` += `recoverHandoffs()`; `wake` resolves `{sent: boolean}`; `system-post` handler forwards `cmd.notice` | I17-safe startup order (H-7); F32 verdicts for the pump (H-10); C's retry notices reach the post (H-16) |
| `host/items/index.ts` (module surface) | `ItemsModule.owe(itemId, eventId, mail, postText?)`; new `answerNote(answers)`; `ask` / `recover` share `writeQuestionCard` | F32 notice names the real reason (H-10); the human answer reaches the wake body (H-1); C10 retry loop at startup (H-23) |
| `host/app/index.ts` | `AppOptions` += `turnRunMaxMs?` (tests); `recover()` order rooms → turns → rooms.recoverHandoffs | F2 testability (H-18); I17-safe startup (H-7) |
| `host/turns/index.ts` (module surface) | `TurnsModule.settle(operationId, settlement, opts?: {countAttempt?})`; `TurnsDeps` += `turnRunMaxMs?` | F3 / F4 attempts (H-19); F2 testability (H-18) |

## Applied by V · final acceptance (2026-12-11)

No frozen contract was changed in this pass: V added tests (`tests/app/final-review.test.ts`: the bounded system-queue wait list, H-21; I21) and one CSS rule (`client/styles.css` `.br-member`, V-2), and re-verified the client fixes on a real dsh. `item.create` / `item.transition` stay as registered under「Applied by C」(kept in the protocol, no sender in `client/`); V-8 confirms that decision — the final-acceptance smoke used `POST /api/cmd item.create` to seed the read-only overview. The changes V declined (worktree orphan scan, isolating the global CLI token, an `answered` ask state) are in `DECISIONS.md`「终审处理 · V」with their reasons.

## Applied by I1 / I2 · agent kinds and the stream-json backend (2026-12-12)

The agent-kind slice (I1) and the `backends/claude-stream-json` slice (I2) changed these frozen contracts themselves; every change is additive (new enum members, new union members, optional wiring) and an old record / DTO / command still parses byte for byte. Recorded in `DECISIONS.md` (I1-1 … I1-13, I2-1 … I2-11).

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/enums.ts` | `BACKEND_KINDS` = `['dsh-agent', 'cli-acp', 'claude-code', 'ccb-dev']` (was two); new `EXTERNAL_AGENT_KINDS`, `CLAUDE_STREAM_JSON_KINDS`, `AGENT_KINDS`, `AGENT_DEFAULT_COMMANDS` + their types | `claude-code` and `ccb-dev` are two independent agent kinds next to `dsh-agent` / `cli-acp`; one table is the only enum source | I1-1 |
| `shared/protocol/dto.ts` | `AgentRefDtoSchema` += one member per external kind (`{ kind, command: min(1), args: default([]) }`); `BotDto.agent` is that union; new `ExternalAgentRefDto` | the binding crosses the wire as its own kind, never as a mode of `cli-acp` | I1-2 |
| `shared/protocol/commands.ts` | doc only: `UpdateBotCommandSchema.patch.agent` names the external kinds; the schema is unchanged (it references `AgentRefDtoSchema`) | — | I1-2 |
| `shared/domain/types.ts` | `AgentRef` = `{kind:'dsh-agent'}` ∪ `ExternalAgentRef { kind: 'cli-acp' \| 'claude-code' \| 'ccb-dev'; command; args }` (new exported type) | three external kinds share one shape | I1-3 |
| `host/storage/records.ts` | `AgentRefRecordSchema` += one member per external kind (no default on `args`, no version bump); `BackendRecordSchema.kind` admits the four kinds | old rows read unchanged (ADR-3) | I1-4 |
| `host/index.ts` | the three external backends are wired through `knownSessionOf(kind)` / `recordSession(kind, …)` (a stored session is reused only when the `backends` row and the bot's current binding are both that kind — dsh-agent included); `createBackends` += `claudeStreamJson: { enabled, spawn, env, cliPath, knownSession, onSession, issueToken, revokeToken }`; `routes.registered` += `claudeStreamJson` | one backend serves two kinds, a session belongs to exactly one kind | I1-8, I1-9 |
| `host/backends/cli-acp/index.ts` (module surface) | the process seam moved to `host/backends/process.ts` (`SpawnLike`, `SubprocessHandleLike`, `Log`, `EnvSource`, `spawnEnvOf` …) and `cliSection` to `host/backends/cli-prompt.ts`; the old names are re-exported from `cli-acp/index.ts`, so no importer changed | two CLI backends share one spawn seam | I2 |

## Applied by S2 · the prompt channel (2026-12-12)

The prompt-channel slice (`docs/ref/evidence/ccb-dev-prompt-channel.md`, `DECISIONS.md` S2-1 … S2-10) changed these frozen contracts itself; every change is additive (new optional members, a new verb, a new error code) and an old record / DTO / command still parses byte for byte (`tests/protocol/question-card-compat.test.ts`).

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/routes.ts` | `CLI_VERBS` += `'prompt'` | the seventh local-token route: the per-child prompt MCP server's callback | S2-3 |
| `shared/protocol/cli.ts` | `CLI_REQUEST_SCHEMAS.prompt = {tool_name, input, tool_use_id?}`; new `CliPromptReplySchema` (the CLI's allow / deny shape) and `PROMPT_ENV` | the verb's body is exactly what Claude Code sends its permission prompt tool; its result is the text the CLI parses | S2-3, S2-4 |
| `shared/protocol/errors.ts` | `ERROR_CODES` += `'UnknownQuestion'` (404) | a turn question card answered twice / after its turn | S2-6 |
| `shared/protocol/commands.ts` | `AnswerQuestionCommandSchema` (`item.answer`): `itemId` now optional, += `postId?`, `choices?`, `reject?`, `reason?`, `answers` default `[]` with refinements (exactly one of itemId / postId; reject / choices / reason only with postId; answers ≥ 1 unless reject); `RoomCommand` += `question-requested`, `question-answer`; `QuestionInfo` += `descriptions?`, `header?` | a turn question card has no item to answer through; raw picks per question so the agent gets the labels unmunged; a dismissal | S2-6, S2-7 |
| `shared/protocol/dto.ts` | `QuestionCardDtoSchema` += `callId?`; its question += `descriptions?`, `header?` | the card names its pending question; the agent's own labels | S2-7 |
| `shared/domain/types.ts` | `Card.question` += `callId?`; `Question` += `descriptions?`, `header?` | mirrors the DTO / record | S2-7 |
| `host/storage/records.ts` | `QuestionRecordSchema` and the question `CardRecordSchema` += the same optional fields (no default, no version bump) | persistence of the above (ADR-3) | S2-7 |
| `host/ports.ts` | new `QuestionRequest` / `QuestionOutcome`; `BackendSink.onQuestion?` (optional, so every existing sink literal still satisfies the interface) | a backend raises a structured question for a running turn; a sink without it gets a deny | S2-4, S2-6 |
| `host/facade.ts` | unchanged (`resolveQuestion` lives on the `TurnsModule` surface, like `settle(operationId, settlement, opts)`) | the browser never resolves a question through the Facade; the executor does | S2-6 |
| `host/index.ts` | the CLI dispatcher is built with `prompt: backends.prompt` | the verb's route into the stream-json backend | S2-3 |
| `host/app/index.ts` | `BackendRegistry.prompt?` | the registry hands the verb to the one backend that runs the prompt server | S2-3 |
| `package.json` | `files` += `lib/prompt-server.mjs` | the zero-dependency MCP server ships beside the bundle | S2-9 |
| `tsdown.config.ts` | host face `copy: 'host/backends/claude-stream-json/prompt-server.mjs'` | same | S2-9 |

## Applied by S3 · integration + real CLI tests (2026-12-12)

No frozen contract was changed by this pass. `tests/real/` (`ccb-dev.test.ts`, `ws-acp.test.ts`, `helpers/real-cli.ts`) is new and only *reads* the contracts: it drives the two external backends the way `host/index.ts` wires them (`createClaudeStreamJsonBackend` with `knownSession` / `onSession` / `issueToken` / `env[DSH_BOT_ROOMS_CLI_URL]`; `createCliAcpBackend` with `knownSession` / `onSession`), and the `prompt` verb through the same `registerCliRoutes` + `createCliIdentityRegistry` the S2 tests use. `pnpm test` already discovers it (`node --test tests/` recurses), so `package.json` is untouched.

Module-surface changes (not in the frozen list, recorded here for the same reason the H pass listed its own):

| Module surface | Change | Why | DECISIONS |
|---|---|---|---|
| `host/backends/cli-acp/index.ts` | new exported `agentErrorDetail(data)` + `AGENT_ERROR_DETAIL_MAX_CHARS`; `openError` appends the agent's explanation from a JSON-RPC error's `data` (`data.details` / `data.message` / a string) to the `BackendOpenError('config')` message as ` (<detail>)` | A real `ws acp` answers `authenticate` with `-32603 "Internal error"` and the only useful text in `data.details: "Authentication not implemented"`; the room used to learn just "Internal error" | S3-5 |

Two contracts this pass *would* have needed and did not request (recorded as open issues in `DECISIONS.md` S3 instead): a user-visible Config key for `promptChannel`, and a split of `cliAcp.enabled` per external kind — both already listed as open by I1-10 / S2.

## Applied by S6 · review fixes of the external-agent slice (2026-12-12)

The S6 pass (`DECISIONS.md`「外部 agent：claude-code / ccb-dev / ws 与提问通道 · S6 审查修复」) changed these frozen contracts itself; every change is additive (a new exported constant, a new optional member) and an old record / DTO / command still parses byte for byte.

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/enums.ts` | new `CLAUDE_STREAM_JSON_REFUSED_FLAGS: readonly string[]` (frozen) | one table for the start flags `host/bots` refuses for `claude-code` / `ccb-dev` and for the line the editor shows under the args box — the client bundles from `shared/` only | S6-3 |
| `host/backends/ndjson.ts` (module surface) | `NdjsonReaderOptions.onBuffered?: (codeUnits: number) => void` | observability of the bound itself: a test proves the dropped oversize line is really dropped while the child keeps writing | S6-1 |
| `host/backends/index.ts` (module surface) | `ClaudeStreamJsonOptions.isAllowed?`; `CliAcpOptions.isAllowed?` (default `BackendsOptions.isAllowed` for both) | the allowlist behind 「总是允许此工具」 reaches the stream-json backend, so the checkbox on its approval cards is real | S6-2 |
| `host/bots/index.ts` (module surface) | new exported `refusedStreamJsonFlag(args)`; `agentRecordOf` throws `invalidRequest` for a refused flag on a stream-json kind | a permission-bypassing start flag would silence every approval / question card of that bot | S6-3 |

Not a contract change: `ClaudeStreamJsonLimits.askCardMaxBytes` (module-internal limit, `host/backends/claude-stream-json`), `host/backends/process.ts` `stripInvisible` (the shared seam), the `editor.argsRefused` locale key (`client/locale.ts`).

## Applied by the stream-json worker review fixes + real-machine acceptance (2026-12-12)

The pass (`DECISIONS.md`「stream-json worker · 审查修复」, W-10…W-13) changed these frozen contracts itself; every change is additive (a new verb, a new optional member, a new command) and a browser or CLI built against the previous shape keeps working.

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/routes.ts` | `CLI_VERBS` += `'dispatch'` (a seventh local-token verb, `POST /dsh-bot-rooms/cli/dispatch`) | an external-CLI bot (`ccb-dev` / `claude-code` / `cli-acp`) had no way to start a worker — only the dsh-agent tool and the Facade could; the real-machine acceptance of the worker round trip starts with the bot dispatching | W-10 |
| `shared/protocol/cli.ts` | `CLI_REQUEST_SCHEMAS['dispatch']` = `{botId, roomId (id or exact room name), repo?, task, itemId?}` | the body of the verb above | W-10, W-12 |
| `shared/protocol/commands.ts` | `CancelDispatchCommandSchema` = `envelope('dispatch.cancel', {dispatchId, reason?})`, member of `CommandDtoSchema` | a human could not end a running dispatch (only the F12 budget and the plugin unload could); the worker card gets a 「取消派工」 button | W-13 |
| `shared/domain/types.ts` | `TurnBodyInput.wake.itemId?: string` (optional) | the wake instruction names the item's title only; a CLI bot has no `item_list` tool and cannot link its dispatch to the item, so the owner is never woken by the worker's report | W-12 |

Module-surface changes made in the same pass (not frozen contracts): `host/dispatch` `DispatchModule.cancel` (the Facade type `DispatchFacade` is unchanged — `host/api/service.ts` reaches the module, as it already does for `items.resend`); `host/items` `wakeInfo` returns `itemId`; `host/turns` `WakeInfo.itemId?`; `host/backends/claude-stream-json` `ClaudeStreamJsonLimits.maxProgressBytesPerWorker` / `progressCardReserveBytes`, `buildStreamJsonArgs({worker})`, new exported `cutProgressText` / `progressByteBudget`; `host/backends/cli-prompt.ts` `cliSection` lists the `dispatch` verb; `bin/bot-rooms.mjs` lists the `dispatch` verb and maps `--room-id`.

## Applied by the permission-settings slice (2026-12-12, contract + host side)

The slice (`DECISIONS.md`「C · 契约与主机侧：权限设置、三级取值、存储、校验、API」) changed these frozen contracts itself. Every change is additive — a new optional member, a new optional command, one new constant each — and an old record / DTO / command still parses byte for byte (`tests/protocol/permissions.test.ts`, `tests/storage/permissions.test.ts`). **Nothing is sent to any CLI yet**: this slice delivers the contract, the pure rule, storage, validation and the API; the stream-json backend (turn + worker) and the editor are the next two slices.

| Contract | Change | Why | DECISIONS |
|---|---|---|---|
| `shared/protocol/enums.ts` | new `AGENT_PERMISSION_MODES` (`default · acceptEdits · plan · dontAsk · auto · bypassPermissions`) and `PERMISSION_SETTINGS_KINDS` (= `CLAUDE_STREAM_JSON_KINDS`); the comment of `CLAUDE_STREAM_JSON_REFUSED_FLAGS` names the relationship | the modes are the CLI's own `--permission-mode` choices (measured); one table says which kinds are sent a setting | P-1, P-2, P-8 |
| `shared/protocol/limits.ts` | new `permissionRuleMaxChars` (200), `permissionAllowMax` (50) | one rule / one setting stays bounded; the wire schema reads the same numbers | P-9 |
| `shared/protocol/permission.ts` (new, exported from the barrel) | `AgentPermissionSettingsSchema` (`{ mode?, allow? }`, enum, rule shape, trim + de-duplicate, capped, non-empty); `MemberPermissionSchema` (`{ inherit: true }` \| `{ inherit: false }` \| `{ inherit: false, settings }`, strict variants); `MemberPermissionMapSchema`; `PERMISSION_RULE_RE` | the two levels of the product rule on the wire | P-2, P-9 |
| `shared/protocol/commands.ts` | `bot.create` += `permission?`; `bot.update` `patch` += `permission?: settings \| null` (null clears); `room.addMember` += `permission?`; new command `room.setMemberPermission { roomId, botId, permission }` in `CommandDtoSchema` | the editor's two forms and the member tab's tri-state need a way in; clearing is explicit | P-7 |
| `shared/protocol/dto.ts` | `BotDtoSchema` += `permission?`; `RoomDtoSchema` += `memberPermissions?` (per member id, explicit settings only) | the editor and the member tab show what is stored | P-7 |
| `shared/domain/types.ts` | `AGENT_PERMISSION_MODES` (own literal union, I15), `AgentPermissionSettings`, `MemberPermission`; `Bot` += `permission?`; `Room` += `memberPermissions?` | mirrors the wire / record | P-2, P-4 |
| `shared/domain/permissions.ts` (new, exported from the barrel) | `effectivePermission(bot, member?)`, `normalizePermissionSettings`, `EffectivePermission`, `MemberPermissionInput` | the three-level rule as one pure function the backend and the client share | P-3 |
| `host/facade.ts` | `BotPatch.permission?: settings \| null`; `BotsFacade.create` input += `permission?`; `RoomsFacade.addMember(roomId, botId, permission?)`; new `RoomsFacade.setMemberPermission(roomId, botId, permission)` | the host-side rows of the two commands | P-5, P-6 |

Module-surface changes made in the same pass (not frozen contracts): `host/storage/records.ts` `PermissionSettingsRecordSchema` / `MemberPermissionRecordSchema`, `BotRecordSchema.permission?`, `RoomRecordSchema.memberPermissions?` (optional, no default, version stays 1); `host/bots` new exported `permissionRecordOf`; `host/rooms` new exported `memberPermissionOf`, `addMember` takes a third argument, `setMemberPermission` on `RoomsModule`; `host/api/dto.ts` new `permissionSettingsToDto` / `memberPermissionToDto`; `host/api/service.ts` the two command cases. `host/dispatch` and `host/backends/*` are untouched by this slice.

## Applied by design 002 · delete rooms / bots (2026-12-14, S4–S8; S9 registration)

The slice (`docs/arch/002-delete-bots-and-rooms.md`) changed these frozen contracts itself. Every change is additive — two new commands, one optional SSE field, two Facade methods, one optional port method — and an old record / DTO / command / event still parses byte for byte (`tests/protocol/commands-dto.test.ts`, `tests/protocol/events.test.ts`, `tests/client-infra/subscribe.test.ts`). The client side (S8: reducer / controller / Shell / confirm layer) is applied in the same round and is the only consumer of the new shapes: `removed: true` drops the record from every cache and never marks it dirty, `room.remove` / `bot.remove` are sent from the confirm layer, and `BotInRoom` messages are parsed by the client as `<botId>: <room>、<room>` (`client/panel/refusal.ts`) — which is why the message format below is part of this registration.

| Contract | Change | Why | Design 002 |
|---|---|---|---|
| `shared/protocol/commands.ts` | `RemoveRoomCommandSchema` = `envelope('room.remove', {roomId})` and `RemoveBotCommandSchema` = `envelope('bot.remove', {botId})`, both members of `CommandDtoSchema`; both answer `{type:'void'}` through the existing `CommandResultSchema` | A room or a bot could never be deleted; the two commands go straight to the Facade (like `room.markRead`), never through a room executor — the executor of a deleted room is what the gate shuts. No new error code: `RoomNotFound` (404) / `BotNotFound` (404) / `BotInRoom` (409) are reused. Backward compatible: an old client never sends the two types; `room.remove` and the older `room.removeMember` are distinct discriminators | §4 |
| `shared/protocol/events.ts` | `ChangeEventDtoSchema` += `removed: z.literal(true).optional()` | A deletion used to arrive like a put, so the client marked the record dirty and refetched it — a deleted room produces dozens of such events and every refetch would 400 and retry 5×. `removed` tells the client to drop the record from its caches instead. Optional, so an old client ignores it (and keeps its old behaviour); an old host never sends it | §4, §5 |
| `host/api/subscribe.ts` (not frozen, listed for the same reason) | `resourceOf` adds `removed: true` whenever `operation === 'deleted'`, for every `kind` (not only room / bot) | One rule, no per-kind special case: anything deleted is gone for good | §4, §5 |
| `host/facade.ts` | `RoomsFacade.remove(roomId): Promise<void>` (throws `RoomNotFound`); `PostsFacade.removeRoom(roomId): Promise<number>` (chunk records deleted, 0 for a room without posts); `BotsFacade.remove(botId)` keeps its signature, **semantics extended**: after the record goes, the bot's live turns and workers are cancelled, its backend session is disposed, its `allowlist` and `backends` rows go; the home directory and the history posts stay | The host-side rows of the two commands. The Facade is the only public surface of L3, so the API reaches nothing else. Backward compatible at the type level: both are additions; `BotsFacade.remove` still throws `BotNotFound` / `BotInRoom`, only the `BotInRoom` message now lists the room names (`<botId>: <room>、<room>`) for the client toast | §4, §5 |
| `host/ports.ts` | `BotBackend` += `disposeBot?(botId): Promise<void>` (optional; never throws) | A deleted bot's child process / agent scope / CLI token has to end without unloading the whole plugin (`dispose()`); optional, so a `BotBackend` written before it still satisfies the port and simply owns nothing to dispose | §4 (S4) |
| `host/index.ts` (wiring) | `createBackends` options += `forgetSession: async (botId) => storage.backends.delete(botId)` — the same closure-over-the-app shape as `knownSession` / `onSession` | `backends.forgetBot` ends the runtime; the weak session row is the host's to delete, and only `host/index.ts` holds both | §4 (S4) |

Module-surface changes made in the same pass (not frozen contracts): `host/app/index.ts` `BackendRegistry.forgetBot?()`, `BotsDeps.inAnyRoom` now returns the room *names* (`readonly string[]`) and `BotsDeps.afterRemove?` wires B3 → B4 → R4' from `host/app`; `host/rooms` `RoomServices` picks up `turns.cancelRoom` / `purgeOrphans`, `dispatch.cancelRoom` / `purgeOrphans` / `list`, `items.purgeOrphans`, `handoff.purgeOrphans`; `host/storage/posts-chunks.ts` new read `roomIds()` for the startup sweep; `host/posts` implements `removeRoom` and drops the room's `postId → record` entries; `host/turns` / `host/dispatch` / `host/items` / `host/handoff` / `host/approval` carry the S3 methods (`cancelRoom`, `cancelBot`, `purgeOrphans`, `forgetBot`).

Review fixes of the same round (host side, no further frozen change; listed so the registration matches the code):

| Surface | Change | Why |
|---|---|---|
| `host/turns` / `host/dispatch` / `host/items` / `host/handoff` `purgeOrphans(roomIds)` (module surface, not frozen) | The parameter type narrowed from `ReadonlySet<string>` to `Pick<ReadonlySet<string>, 'has'>` — only `has` was ever read | The startup sweep now hands in a live view of the `rooms` table (`storage.rooms.get(id) !== undefined`) instead of a set taken before the first delete: the routes are registered before `recover()` runs, so a room created during the sweep was swept as an orphan. `rooms.remove` still passes a plain `Set` |
| `TurnsModule.settleOrphanBots(botIds)` (new, module surface) | Settles every non-terminal turn of a bot outside the set `cancelled` (`bot removed`), no pump, no post; returns the count | A removal that stopped between its commit point and `cancelBot` would otherwise be replayed by `turns.recover` into a room, for a bot that no longer exists |
| `TurnsFacade.retry` (frozen signature, semantics) | Now throws `BotNotFound` for a turn whose bot is gone | D3: a deleted bot never opens a session again; the retry used to fail into the room with a 「bot removed」 post naming the bot id |
| `BotsFacade.remove` (frozen signature, semantics) | The `BotInRoom` guard runs once more on the storage write chain, right before the delete; while a removal is under way `get` / `list` answer as if the bot were already gone | `rooms.addMember` / `room.create` read the bot before their own write; a membership write that landed between the two reads of `remove` left the deleted bot in `memberIds` forever |

## Applied by design 004 · clear room history (2026-12-16, S1 registration)

The slice (`docs/arch/004-room-history-clear.md`) changed these frozen contracts itself. Every change is additive — one optional field on three shapes, one new command, one Facade method — and an old record / DTO / command still parses byte for byte (`tests/storage/domain-spec.test.ts`, `tests/protocol/commands-dto.test.ts`). No new error code: `RoomNotFound` (404) is reused. `RoomSummaryDtoSchema`, `SystemNoticeDtoSchema` and `host/api/subscribe.ts` are unchanged on purpose (K6): the clear point only ever crosses on `RoomDto` (the selected room), so the three `RoomSummary` mappings are not touched.

| Contract | Change | Why | Design 004 |
|---|---|---|---|
| `shared/domain/types.ts` | `Room` += `clearPoint?: { readonly seq: number; readonly at: number; } \| undefined` (optional like `memberPermissions?`) | The clear point is the whole feature's state: `seq` = the room's `lastSeq` at the commit, `at` = the commit time in ms. Nothing is deleted; the client folds `seq <= clearPoint.seq` and the catch-up only reads what comes after | §2.1, §2.3, K1 |
| `host/storage/records.ts` | `RoomRecordSchema` += `clearPoint: z.object({ seq: z.number().int().nonnegative(), at: ms }).optional()` (no default, version stays 1, ADR-3); `toRoom` needs no change (the record is spread through) | Persistence of the above; a row written before it existed parses without it and never gains the key. `seq` is non-negative because an empty room clears at 0 | §2.3, §6 |
| `shared/protocol/dto.ts` | `RoomDtoSchema` += `clearPoint: z.object({ seq: non-negative int, at: ms }).optional()`; `host/api/dto.ts` `roomToDto` spreads it conditionally (the `defaultWorkingDir` idiom, copied by value) | The stream needs the point to draw the divider and fold; an old client's zod strips the unknown key and it simply folds nothing. Only `RoomDto` (`/state` and `/resource?kind=room`) — never `RoomSummaryDto` | §2.3, §3, K6 |
| `shared/protocol/commands.ts` | `ClearRoomHistoryCommandSchema` = `envelope('room.clearHistory', { roomId: id })`, member of `CommandDtoSchema`; answers `{type:'void'}` through the existing `CommandResultSchema`; `host/api/service.ts` gets the matching case (straight to the Facade, like `room.remove`) | A room's history could never be cleared. The command never enters the room executor — it is the executor's live turns it cancels. F22 idempotency is free; a new commandId per click moves the point forward (no undo). Backward compatible: an old client never sends the type; `room.clearHistory` and `room.remove` are distinct discriminators | §3, §4.1, K2 |
| `host/facade.ts` | `RoomsFacade.clearHistory(roomId): Promise<void>` (throws `RoomNotFound`; cancels the room's live turns and workers, closes and forgets every member's (bot, room) session, writes the clear point as the commit point; posts / items / dispatch records / settings / members stay) | The host-side row of the command. The Facade is the only public surface of L3, so the API reaches nothing else. The orchestration (C1–C6) is slice S3; S1 landed the signature with a placeholder in `host/rooms`; S3 replaced it with the orchestration (`rooms.clearHistory`, C1–C6 incl. C3.5) and the F13 retry guard (`TurnsModule.refuseRetryBeforeClear`, called by `turn.retry` and the API's `handoff.retry`) | §3, §4.1, K2, K3 |

## Applied by design 008 · turn activity + idle timeout (2026-12-21, S1 registration)

The slice (`docs/arch/008-turn-activity-and-idle-timeout.md`) changes these frozen contracts itself. Every change is additive — one optional port method, one Facade read, one Config section, one optional DTO field — and an old record / DTO / SSE event still parses byte for byte (`tests/protocol/turn-activity.test.ts`). No new error code; no storage change (the activity ring is host memory only, N3). S1 has no behaviour change except K11 below: the capacity wait of design 003 #8 now reads the ceiling, so its `BackendOpenError` text names `turns.maxWallMs` instead of `turnRunMaxMs`.

| Contract | Change | Why | Design 008 |
|---|---|---|---|
| `shared/protocol/limits.ts` | new `turnWallMaxMs` (6 h), `turnActivityStepsMax` (50), `turnActivityTextMax` (120 code units), `turnActivityHistoryMax` (10); the comment of `turnRunMaxMs` now says it is the SILENCE budget only (from S3 on) | One number for every bound the host guards and the wire schema validates: the ceiling, the ring's size, the per-session retention | §1, K1, K2, N4, N7 |
| `shared/protocol/dto.ts` | new `TurnActivityStepDtoSchema { at, text: min(1).max(turnActivityTextMax) + a refinement on `.length` (code units), state: running \| done \| failed }` and `TurnActivityDtoSchema { startedAt, steps: max(turnActivityStepsMax), dropped, toolCalls, ranMs? }`; `TurnBoardEntryDtoSchema` += `activity?: TurnActivityDto` (no default) | The ring rides the non-persistent board entry (SSE `kind='turn'` and `/state`), so nothing is stored; an old client's zod strips the key and keeps today's 「思考中」 placeholder. The refinement: zod 4.6.6's `.max()` counts code points, not the design's UTF-16 code units (61 emoji = 122 units would pass), so the code-unit bound needs `.length` | §2.3, §3, K6, N3, N4 |
| `host/ports.ts` | new `TurnActivityEvent` (`heartbeat` \| `tool-start { callId, name, detail? }` \| `tool-end { callId, outcome }`); `BackendSink` += `onActivity?(event): void` (optional, synchronous, must not throw) | A new method instead of widening `onProgress`: that is the worker card's persisted channel (steps land in the post), so a `callId` would leak into storage and a heartbeat would need sink-side filtering. Optional → every existing sink literal (worker sinks, test doubles) still satisfies the port and gets today's budget | K4, F13 |
| `host/facade.ts` | `TurnsFacade` += `activityOf(operationId): TurnActivityDto \| undefined` | The two exits (`host/api/subscribe.ts`, `host/api/dto.ts`) read the ring through the Facade only. S1 lands the signature with `undefined` everywhere; the ring itself is S3 | K5, K6, N3 |
| `host/index.ts` | `Config` += `turns: { maxWallMs }` (`z.number().min(60_000).default(LIMITS.turnWallMaxMs)`, the `sessions.maxOpen` pattern), wired `apply` → `AppOptions.turnWallMaxMs` → `createTurns` → `TurnsDeps.turnWallMaxMs?`; the test harness `AppHarnessOptions.turnWallMaxMs` passes through the same way | The user-set ceiling (decision §10-6) has to reach `host/turns`, which is built after the config is read | K2, §3 |
| `host/index.ts` (review 2026-12-21, `DECISIONS.md` E-22) | `turns.maxWallMs` schema += `.max(MAX_TIMER_MS)` (2^31 − 1, exported from `host/turns/index.ts`; also rejects `Infinity`) | Above Node's longest timer a `setTimeout` fires at once, so a ceiling of "effectively none" would turn the deadline timer into a millisecond spin; `host/turns` clamps its two timer sites to the same constant, so the schema bound only tells the user early | K2, F18 |
| `host/facade.ts` (review 2026-12-21, `DECISIONS.md` E-23) | `TurnsFacade` += `updatedAtOf(operationId): number \| undefined` — the stored record's `updatedAt`; `undefined` once the record is gone | The SSE exit's board entry always read it, through an `as unknown as { recordOf? }` cast past the frozen Facade (`Turn` carries no clock). An additive read replaces the cast; `host/api/subscribe.ts` falls back to its own clock when it is `undefined` | K6, §4.1 ⑤ |


## Applied by design 009 · failure receipts to the direct dispatcher (2026-12-21, S1 registration)

The design's S6 row says "no frozen contract change, nothing to register" (`host/ports.ts`, `host/facade.ts`, `host/index.ts` and `client/index.tsx` are indeed untouched; the `worker-failed` `RoomCommand` is host-internal). This file's header also lists `shared/protocol/*` and `shared/domain/*` as frozen, and S1 (`docs/arch/009-handoff-failure-receipt.md`) added members to both — registered here the way design 008 did (`DECISIONS.md` G). Every change is additive: new members of existing discriminated unions, new keys, new functions; old rows / DTOs / SSE events still parse (`tests/protocol/notice-resend.test.ts`, `tests/storage/domain-spec.test.ts`). The storage change is the user-approved one (design §9): members of `TurnTriggerRecordSchema` and `PostRecordSchema.notice` only, no table, no field, no semantic change (ADR-3).

| Contract | Change | Why | Design 009 |
|---|---|---|---|
| `shared/protocol/enums.ts` | `TRIGGER_KINDS` += `'handoff_failed'`, `'worker_failed'` | Two system-triggered receipt turns, one per link | K1, DW1, D4 |
| `shared/protocol/dto.ts` | `TurnTriggerDtoSchema` += `handoff_failed { mailId, targetName, outcome: failed \| cancelled, error, attempts, settledAt }` and `worker_failed { dispatchId, cardPostId?, outcome: failed \| cancelled \| unknown }`; `SystemNoticeDtoSchema` += `turn-failed { turnOpId, receipt? }`, `turn-cancelled { turnOpId, receipt }`, `worker-failed { dispatchId, receipt }`; new `ReceiptDtoSchema { botName, targetName?, state, detail? }` | The receipt facts ride the turn trigger / the system post's notice; the client picks the button and the result line from the structured `receipt`, never from the prose (C-9) | §3, K2, K6, DW2, DW5 |
| `shared/protocol/commands.ts` | internal `RoomCommand` += `worker-failed { roomId, dispatchId, botId, cardPostId?, outcome, task }` (never in `CommandDto`, never on the wire) | `host/dispatch` → `rooms.enqueueSystem` → rooms handler does `reserveFresh + pushFifo`, the same shape as `wake`; the command face stays unchanged (retry reuses `turn.retry`) | DW1, DW7 |
| `shared/protocol/limits.ts` | new `handoffReceiptReasonMax` (300, shared by both links), `handoffReceiptStepsMax` (10), `workerReceiptStepsMax` (5), `workerReceiptStepMax` (200); the worker task bound reuses `itemTitleMax` | One number per bound the host guards | §1, K5, DW10 |
| `shared/domain/types.ts` | `TurnTrigger` += the two members above; `SystemNotice` += the three members; new `Receipt`, `ReceiptOutcome`; `TurnBodyInput` += `handoffFailed?`, `workerFailed?` | Mirrors the DTO / record; `ReceiptOutcome` lives here because `TurnTrigger`'s member references it | §3 |
| `shared/domain/ids.ts` | `operationIdFor` += `handoff_failed` → `` `turn:mail:${mailId}:failed:${attempts}:${settledAt}` `` and `worker_failed` → `` `turn:dispatch:${dispatchId}` `` | Deterministic ids: one receipt per failed settlement (N1), replay-idempotent | K2, DW6, D2 |
| `shared/domain/turnBody.ts` | `buildTurnBody` += the `handoffFailed` / `workerFailed` branches (after `handoffRejected`), re-cutting reason / task / steps themselves | The receipt body is self-contained: target / task, outcome, reason, last steps, the "one @" / "don't re-dispatch" advice | K5, DW10 |
| `shared/domain/handoff.ts` | new `receiptOutcomeOf`, `turnEndNoticeOf(turn, end, receipt, retryRefused)`, `receiptSinceThenOf`, `RECEIPT_CANCEL_REASONS`, `RECEIPT_CANCEL_PREFIXES`; re-exports `ReceiptOutcome` | The send / no-send rule, the notice rule and the "retried since" note are pure functions shared by rooms and the tests; the fourth argument of `turnEndNoticeOf` (review fix) is the host's judgement that `turn.retry` will be refused — a receipt-less failure then gets no notice (`DECISIONS.md` G-22) | K3, K6, N4 |
| `shared/domain/dispatch-receipt.ts` (new, pure) | `workerReceiptPost(outcome, task, reason, receipt, dispatchId)`, `receiptDetailOf(text)`, `WorkerFailedNotice`, `WorkerReceiptOutcome` | The worker card line and its notice come from one place (named kebab-case like `protocol-mapping.ts`, not the design's `dispatchReceipt.ts` — `DECISIONS.md` G-20); `receiptDetailOf` is the one-line form of a failed receipt's `detail` (G-23) | DW5, DW10 |
| `host/storage/records.ts` | `TurnTriggerRecordSchema` += `handoff_failed` / `worker_failed`; `PostRecordSchema.notice` += `turn-failed` / `turn-cancelled` / `worker-failed`; new `ReceiptRecordSchema` — **user-approved (§9)**, old rows still parse | Persistence of the above; nothing else changes | §2.3, §9 存储 |

Not frozen, for completeness: `TurnsDeps.dispatchOf` (required, reads storage) and `DispatchDeps.itemOf` (required, late-bound in `host/app`) are internal module surfaces; `settleWithoutReport` gained an optional `receipt` parameter and `cancel` / `cancelRunning` were split around the internal `cancelDispatch` (`DECISIONS.md` G-15, G-16, G-17); after review `TurnsModule.retryRefused` (the clear-point judgement without its throw) and the `retryRefused` pick on `RoomServices.turns` were added, and `settleCard` stopped throwing on a refused card patch (log `dispatch.cardPatchFailed`) — `host/ports.ts`, `host/facade.ts`, `host/index.ts`, `client/index.tsx` still unchanged (`DECISIONS.md` G-21, G-22).
