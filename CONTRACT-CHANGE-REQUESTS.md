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
