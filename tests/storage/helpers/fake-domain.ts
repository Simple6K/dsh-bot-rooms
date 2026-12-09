/**
 * Test double for dsh's storage-domain + json per-record backend. It reproduces the contract the
 * storage module relies on (read from `packages/storage/storage-domain/src/domain.ts` and
 * `storage-json/src/per-record-unit.ts`), nothing more:
 *   - synchronous in-memory reads; writes queued on ONE chain per domain, disk first, then memory
 *   - `update` of an absent key rejects with DomainError('missing-key') at the chain slot
 *   - per-record documents at `<root>/<domain>/<table>/<key>.json`; keys must be `[a-zA-Z0-9_-]+`
 *   - `open` validates every stored record with the spec's zod schema → DomainError('invalid-record')
 *   - a backend `unknown-state` failure quarantines the domain (reads and writes reject)
 *   - `closed` after close()
 * `failNext` lets a test inject a StorageError('unknown-state') on the next write.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  KvTableLike, StorageDomainFacilityLike, StorageDomainLike, StorageDomainSpec, TableKeyOf, TableValueOf,
} from '../../../host/storage/kv-adapter.ts'

export class DomainError extends Error {
  override readonly name = 'DomainError'
  readonly code: string
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

export class StorageError extends Error {
  override readonly name = 'StorageError'
  readonly code: string
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

const SAFE_KEY_RE = /^[a-zA-Z0-9_-]+$/
const noop = (): void => {}

class FakeTable<V> implements KvTableLike<string, V> {
  readonly records = new Map<string, V>()
  private readonly domain: FakeDomain
  private readonly tableName: string

  constructor(domain: FakeDomain, tableName: string) {
    this.domain = domain
    this.tableName = tableName
  }

  get(key: string): V | undefined {
    this.domain.assertReadable()
    return this.records.get(key)
  }

  entries(): IterableIterator<[string, V]> {
    this.domain.assertReadable()
    return [...this.records.entries()][Symbol.iterator]()
  }

  keys(): IterableIterator<string> {
    this.domain.assertReadable()
    return [...this.records.keys()][Symbol.iterator]()
  }

  get size(): number {
    this.domain.assertReadable()
    return this.records.size
  }

  put(key: string, value: V): Promise<void> {
    return this.domain.enqueue(async () => {
      this.assertKey(key)
      await this.domain.persist(this.tableName, key, JSON.parse(JSON.stringify(value)) as V)
      this.records.set(key, value)
    })
  }

  delete(key: string): Promise<boolean> {
    return this.domain.enqueue(async () => {
      if (!this.records.has(key)) return false
      await this.domain.remove(this.tableName, key)
      this.records.delete(key)
      return true
    })
  }

  update(key: string, fn: (current: V) => V): Promise<V> {
    return this.domain.enqueue(async () => {
      if (!this.records.has(key)) {
        throw new DomainError('missing-key', `domain '${this.domain.name}' table '${this.tableName}' has no record '${key}' to update`)
      }
      const next = fn(this.records.get(key) as V)
      await this.domain.persist(this.tableName, key, next)
      this.records.set(key, next)
      return next
    })
  }

  private assertKey(key: string): void {
    if (!SAFE_KEY_RE.test(key)) throw new StorageError('malformed-medium', `unsafe record key '${key}'`)
  }
}

export class FakeDomain<S extends StorageDomainSpec = StorageDomainSpec> implements StorageDomainLike<S> {
  readonly name: string
  private readonly tables = new Map<string, FakeTable<unknown>>()
  private chain: Promise<void> = Promise.resolve()
  private failure: StorageError | undefined
  private closed = false
  private disposing = false
  private readonly root: string
  private readonly spec: S
  /** Test hook: thrown by the next persist (then cleared). */
  failNext: StorageError | undefined

  constructor(root: string, spec: S) {
    this.root = root
    this.spec = spec
    this.name = spec.name
    for (const table of Object.keys(spec.tables)) this.tables.set(table, new FakeTable(this, table))
  }

  static async open<S extends StorageDomainSpec>(root: string, spec: S): Promise<FakeDomain<S>> {
    const domain = new FakeDomain(root, spec)
    for (const [table, tableSpec] of Object.entries(spec.tables)) {
      const dir = join(root, spec.name, table)
      const files = await readdir(dir).catch(() => [] as string[])
      for (const file of files.sort()) {
        if (!file.endsWith('.json')) continue
        const key = file.slice(0, -'.json'.length)
        let raw: unknown
        try {
          raw = JSON.parse(await readFile(join(dir, file), 'utf8')).value
        } catch (error) {
          throw new DomainError('invalid-record', `domain '${spec.name}': stored record '${key}' in table '${table}' is not JSON`, { cause: error })
        }
        const parsed = tableSpec.valueSchema.safeParse(raw)
        if (!parsed.success) {
          throw new DomainError('invalid-record', `domain '${spec.name}': stored record '${key}' in table '${table}' does not match its schema`, {
            cause: parsed.error,
          })
        }
        domain.tables.get(table)!.records.set(key, parsed.data)
      }
    }
    return domain
  }

  table<N extends keyof S['tables'] & string>(name: N): KvTableLike<TableKeyOf<S, N>, TableValueOf<S, N>> {
    const table = this.tables.get(name)
    if (table === undefined) throw new Error(`domain '${this.name}' declares no table '${name}'`)
    return table as unknown as KvTableLike<TableKeyOf<S, N>, TableValueOf<S, N>>
  }

  async close(): Promise<void> {
    this.disposing = true
    await this.chain
    this.closed = true
  }

  enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.disposing) return Promise.reject(new DomainError('closed', `domain '${this.name}' is closed`))
    const run = async (): Promise<T> => {
      if (this.failure !== undefined) throw this.failure
      try {
        return await job()
      } catch (error) {
        if (error instanceof StorageError && error.code === 'unknown-state') this.failure = error
        throw error
      }
    }
    const result = this.chain.then(run)
    this.chain = result.then(noop, noop)
    return result
  }

  assertReadable(): void {
    if (this.closed) throw new DomainError('closed', `domain '${this.name}' is closed`)
    if (this.failure !== undefined) throw this.failure
  }

  /** Disk-first publish with the same temp + rename shape as the json backend. */
  async persist(table: string, key: string, value: unknown): Promise<void> {
    const injected = this.failNext
    if (injected !== undefined) {
      this.failNext = undefined
      throw injected
    }
    const dir = join(this.root, this.name, table)
    await mkdir(dir, { recursive: true })
    const target = join(dir, `${key}.json`)
    const tmp = join(dir, `.${randomUUID()}.tmp`)
    await writeFile(tmp, JSON.stringify({ unit: { name: this.name, version: this.spec.version }, value }, null, 2), 'utf8')
    await rename(tmp, target)
  }

  async remove(table: string, key: string): Promise<void> {
    await rm(join(this.root, this.name, table, `${key}.json`), { force: true })
  }
}

export class FakeFacility implements StorageDomainFacilityLike {
  private openDomains = new Set<string>()
  private readonly root: string
  private readonly onOpen: ((domain: FakeDomain) => void) | undefined

  constructor(root: string, onOpen?: (domain: FakeDomain) => void) {
    this.root = root
    this.onOpen = onOpen
  }

  async open<S extends StorageDomainSpec>(spec: S): Promise<StorageDomainLike<S>> {
    if (this.openDomains.has(spec.name)) throw new DomainError('already-open', `domain '${spec.name}' is already open`)
    this.openDomains.add(spec.name)
    let domain: FakeDomain<S>
    try {
      domain = await FakeDomain.open(this.root, spec)
    } catch (error) {
      this.openDomains.delete(spec.name)
      throw error
    }
    this.onOpen?.(domain as unknown as FakeDomain)
    const originalClose = domain.close.bind(domain)
    domain.close = async () => {
      await originalClose()
      this.openDomains.delete(spec.name)
    }
    return domain
  }
}
