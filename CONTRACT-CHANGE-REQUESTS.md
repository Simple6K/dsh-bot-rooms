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
