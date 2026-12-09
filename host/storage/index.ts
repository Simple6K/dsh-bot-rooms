/**
 * host/storage (L2, design 2.2): open the `dsh_bot_rooms` domain, hand out one wrapper per table,
 * the commandId dedup log and the bot home file layer. Nothing here is business logic — every
 * table keeps exactly one writer module above (I16). A failed open (invalid-record /
 * version-mismatch / malformed-medium / backend-not-found) or a later `unknown-state` quarantine
 * makes `isStorageUsable()` false so the panel can say "存储不可用" instead of failing silently.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { BotHomes, type Env } from './home.ts'
import type { StorageDomainLike, StorageHost } from './kv-adapter.ts'
import { PostChunks } from './posts-chunks.ts'
import { CommandLog } from './commands.ts'
import type {
  AllowlistRecord, BackendRecord, BotRecord, DispatchRecord, ItemRecord, MailRecord, RoomRecord, TurnRecord,
} from './records.ts'
import { STORAGE_DOMAIN_NAME, botRoomsSpec, type BotRoomsSpec } from './spec.ts'
import { RecordTable, createHealth, type StorageHealth } from './table.ts'

export interface Storage {
  readonly domainName: string
  readonly health: StorageHealth
  readonly usable: boolean
  readonly unavailableReason: string | undefined
  readonly bots: RecordTable<BotRecord>
  readonly commands: CommandLog
  readonly rooms: RecordTable<RoomRecord>
  /** Chunked posts; host/posts writes, everything else reads. */
  readonly posts: PostChunks
  readonly turns: RecordTable<TurnRecord>
  readonly mails: RecordTable<MailRecord>
  readonly items: RecordTable<ItemRecord>
  readonly dispatches: RecordTable<DispatchRecord>
  readonly allowlist: RecordTable<AllowlistRecord>
  readonly backends: RecordTable<BackendRecord>
  readonly home: BotHomes
  close(): Promise<void>
}

export type OpenedStorage =
  | { readonly ok: true; readonly storage: Storage }
  | { readonly ok: false; readonly reason: string; readonly code: string | undefined }

export interface OpenStorageOptions {
  readonly now?: () => number
  readonly env?: () => Env
}

let opened: { readonly health: StorageHealth } | undefined

/** False when the domain failed to open, was quarantined by `unknown-state`, or was closed. */
export function isStorageUsable(): boolean {
  return opened !== undefined && opened.health.reason === undefined
}

export function storageUnavailableReason(): string | undefined {
  return opened?.health.reason
}

/**
 * Opens the domain through `ctx.storageDomain.open(spec)` (`storage-domain/src/index.ts:103`).
 * Never throws for storage failures: the result says why the domain is unusable and
 * `isStorageUsable()` reports it; a missing `storageDomain` service is reported the same way.
 */
export async function openStorage(host: StorageHost, opts: OpenStorageOptions = {}): Promise<OpenedStorage> {
  const health = createHealth()
  opened = { health }
  const facility = host.storageDomain
  if (facility === undefined) {
    const reason = 'ctx.storageDomain is not available (storage-domain plugin not loaded)'
    health.quarantine(reason)
    return { ok: false, reason, code: 'form-not-mounted' }
  }
  let domain: StorageDomainLike<BotRoomsSpec>
  try {
    domain = await facility.open(botRoomsSpec)
  } catch (error) {
    const reason = `cannot open storage domain '${STORAGE_DOMAIN_NAME}': ${String(error)}`
    health.quarantine(reason)
    return { ok: false, reason, code: errorCodeOf(error) }
  }
  const table = <N extends keyof BotRoomsSpec['tables'] & string>(name: N) =>
    new RecordTable(name, domain.table(name), health)
  const storage: Storage = {
    domainName: domain.name,
    health,
    get usable() { return health.reason === undefined },
    get unavailableReason() { return health.reason },
    bots: table('bots'),
    commands: new CommandLog(table('commands'), opts.now),
    rooms: table('rooms'),
    posts: new PostChunks(table('posts')),
    turns: table('turns'),
    mails: table('mails'),
    items: table('items'),
    dispatches: table('dispatches'),
    allowlist: table('allowlist'),
    backends: table('backends'),
    home: new BotHomes(opts.env),
    async close() {
      health.quarantine('storage domain closed')
      await domain.close()
    },
  }
  return { ok: true, storage }
}

function errorCodeOf(error: unknown): string | undefined {
  if (error instanceof BotRoomsError) return error.code
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

export { STORAGE_DOMAIN_NAME }
export * from './kv-adapter.ts'
export * from './records.ts'
export * from './spec.ts'
export { RecordTable, createHealth, type StorageHealth } from './table.ts'
export { PostChunks, type AppendOutcome, type PostPage } from './posts-chunks.ts'
export { CommandLog, type CommandLookup } from './commands.ts'
export { BotHomes, fitMemoryDelta, SOUL_FILE, MEMORY_FILE, SKILLS_DIR, SKILL_FILE, MEMORY_TRUNCATION_MARK, type SkillFile, type RecoveredText } from './home.ts'
export { writeAtomicText, TEMP_FILE_RE } from './atomic.ts'
export { resolveDshHome, dataPath, botHomeDir, BOT_HOME_ROOT_NAME, DSH_HOME_ENV, type Env } from './dsh-home.ts'
