/**
 * Per-table wrapper over one dsh `KvTable` (design 2.2 host/storage: "按表读写"). Every write goes
 * through the domain's single write chain; the wrapper only classifies failures into
 * `BotRoomsError` and records a quarantine so `isStorageUsable()` can report it (F23-style silence
 * is not acceptable for the panel).
 *
 *   create  → `put`    first write of a (table, key); refuses when the key already exists
 *   replace → `put`    overwrite on purpose (weak tables such as `backends`)
 *   update  → `update` read-modify-write of an EXISTING record; `missing-key` means the caller
 *                      skipped `create` (I16) and surfaces as InternalError
 *
 * Transforms thrown by the caller's `fn` pass through untouched (they are Facade-level errors).
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { domainErrorCodeOf, storageErrorCodeOf, type KvTableLike } from './kv-adapter.ts'
import { assertSafeKey } from './records.ts'

/** Why the domain is unusable, once it is; `undefined` while reads and writes still work. */
export interface StorageHealth {
  readonly reason: string | undefined
  quarantine(reason: string): void
}

/** `BotRoomsError` has no `cause` parameter yet (protocol is frozen); attach the storage error for the log. */
function storageError(message: string, cause: unknown): BotRoomsError {
  const error = new BotRoomsError('storageUnavailable', message)
  ;(error as { cause?: unknown }).cause = cause
  return error
}

export function createHealth(): StorageHealth {
  let reason: string | undefined
  return {
    get reason() { return reason },
    quarantine(message: string) {
      reason ??= message
    },
  }
}

export class RecordTable<V> {
  readonly name: string
  private readonly table: KvTableLike<string, V>
  private readonly health: StorageHealth

  constructor(name: string, table: KvTableLike<string, V>, health: StorageHealth) {
    this.name = name
    this.table = table
    this.health = health
  }

  /** Synchronous in-memory read (`domain.ts:324-327`); the returned object is the stored one — never mutate it. */
  get(key: string): V | undefined {
    return this.read(key, () => this.table.get(this.checked(key)))
  }

  has(key: string): boolean {
    return this.get(key) !== undefined
  }

  list(): V[] {
    return [...this.read('*', () => this.table.entries())].map(([, value]) => value)
  }

  keys(): string[] {
    return [...this.read('*', () => this.table.keys())]
  }

  get size(): number {
    return this.read('*', () => this.table.size)
  }

  /** A quarantined or closed domain rejects reads too (`domain.ts:307-313`) → storageUnavailable. */
  private read<T>(key: string, op: () => T): T {
    try {
      return op()
    } catch (error) {
      throw this.classify(key, error)
    }
  }

  /** First write: `KvTable.put`. Rejects with InternalError when the key is already present (call-time check). */
  async create(key: string, value: V): Promise<void> {
    this.checked(key)
    if (this.get(key) !== undefined) {
      throw new BotRoomsError('InternalError', `table '${this.name}': record '${key}' already exists`)
    }
    await this.guard(key, () => this.table.put(key, value))
  }

  /** Overwrite: `KvTable.put` on purpose (tables whose durability is "weak", design 1.5). */
  async replace(key: string, value: V): Promise<void> {
    this.checked(key)
    await this.guard(key, () => this.table.put(key, value))
  }

  /** Read-modify-write of an existing record on the domain write chain; `fn` sees the value at its chain slot. */
  async update(key: string, fn: (current: V) => V): Promise<V> {
    this.checked(key)
    return this.guard(key, () => this.table.update(key, fn))
  }

  /** `false` when the record was already absent (no write, no event — `domain.ts:352-362`). */
  async delete(key: string): Promise<boolean> {
    this.checked(key)
    return this.guard(key, () => this.table.delete(key))
  }

  /** Reads reject (not throw) for unsafe keys too, so callers only handle rejections. */
  private checked(key: string): string {
    return assertSafeKey(this.name, key)
  }

  private async guard<T>(key: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op()
    } catch (error) {
      throw this.classify(key, error)
    }
  }

  private classify(key: string, error: unknown): unknown {
    if (error instanceof BotRoomsError) return error
    const domainCode = domainErrorCodeOf(error)
    if (domainCode === 'missing-key') {
      const wrapped = new BotRoomsError('InternalError', `table '${this.name}': update of missing record '${key}' (create it first)`)
      ;(wrapped as { cause?: unknown }).cause = error
      return wrapped
    }
    const message = error instanceof Error ? error.message : String(error)
    if (domainCode === 'closed') {
      this.health.quarantine(`storage domain closed while writing '${this.name}.${key}': ${message}`)
      return storageError(String(error), error)
    }
    const storageCode = storageErrorCodeOf(error)
    if (storageCode === 'unknown-state') {
      // `domain.ts:287-313`: every later read and write rejects until close — the whole domain is quarantined.
      this.health.quarantine(`unknown-state: ${message}`)
      return storageError(String(error), error)
    }
    if (storageCode !== undefined) {
      return storageError(String(error), error)
    }
    return error
  }
}
