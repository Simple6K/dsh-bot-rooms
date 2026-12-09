/**
 * Local structural adapter for dsh's storage-domain API (L2 only depends on L0/L1 + storageDomain,
 * design 3.1). The package `@deepseek-ai/dsh-storage-domain` is not declared in package.json yet
 * (package.json is owned by the integration agent), so the exact shapes are mirrored here and the
 * facility is read off the context structurally. Swap for the real imports once the dependency
 * lands — every member is 1:1 with `packages/storage/storage-domain/src/domain.ts:43-108,115-137`,
 * `spec.ts:27-32,91-93,107-147`, `error.ts:7-13,34-53`.
 */
import type { ZodType } from 'zod'

/** `packages/storage/storage/src/backend.ts:10` — unit and table names; a hyphen is NOT allowed. */
export const UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/

/** `packages/storage/storage-json/src/per-record-unit.ts:42` — keys become path segments under per-record layout. */
export const SAFE_KEY_RE = /^[a-zA-Z0-9_-]+$/

/** `domain.ts:43-108`: synchronous reads from memory; writes queue on the single domain chain. */
export interface KvTableLike<K extends string, V> {
  get(key: K): V | undefined
  entries(): IterableIterator<[K, V]>
  keys(): IterableIterator<K>
  readonly size: number
  put(key: K, value: V): Promise<void>
  delete(key: K): Promise<boolean>
  /** `domain.ts:379-386`: rejects with `missing-key` when the record is absent at its chain slot. */
  update(key: K, fn: (current: V) => V): Promise<V>
}

/** `spec.ts:27-32`: one table declaration; `__key` is a phantom type carrier. */
export interface StorageTableSpec<K extends string = string, V = unknown> {
  readonly valueSchema: ZodType<V>
  readonly __key?: K
}

/** `spec.ts:35-72`: identity, version, layout and tables of one domain. */
export interface StorageDomainSpec {
  readonly name: string
  readonly version: number
  readonly layout?: 'single' | 'per-record'
  readonly compatibleVersions?: readonly number[]
  readonly invalidRecords?: 'backup-and-skip'
  readonly global?: { readonly schema: ZodType<unknown>; readonly initial: unknown }
  readonly tables: Record<string, StorageTableSpec>
}

/** `spec.ts:75-80`: key / value projection of one declared table. */
export type TableKeyOf<S extends StorageDomainSpec, N extends keyof S['tables']> =
  S['tables'][N] extends StorageTableSpec<infer K> ? K : never
export type TableValueOf<S extends StorageDomainSpec, N extends keyof S['tables']> =
  S['tables'][N] extends StorageTableSpec<string, infer V> ? V : never

/** `domain.ts:115-137`: one open domain; the caller owns `close()`. */
export interface StorageDomainLike<S extends StorageDomainSpec> {
  readonly name: string
  table<N extends keyof S['tables'] & string>(name: N): KvTableLike<TableKeyOf<S, N>, TableValueOf<S, N>>
  close(): Promise<void>
}

/** `index.ts:103`: `ctx.storageDomain.open(spec)`; failure codes already-open / backend-not-found / facet-unsupported / version-mismatch / malformed-medium / invalid-record. */
export interface StorageDomainFacilityLike {
  open<S extends StorageDomainSpec>(spec: S): Promise<StorageDomainLike<S>>
}

export type DomainErrorCode = 'already-open' | 'facet-unsupported' | 'invalid-record' | 'missing-key' | 'closed'
export type StorageErrorCode =
  | 'backend-not-found' | 'form-not-mounted' | 'duplicate-backend' | 'duplicate-mount'
  | 'version-mismatch' | 'malformed-medium' | 'unknown-state' | 'closed'

function codeOf(error: unknown, name: string): string | undefined {
  if (!(error instanceof Error) || error.name !== name) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** `error.ts:34-53`: DomainError discriminant, or undefined when `error` is not one. */
export function domainErrorCodeOf(error: unknown): DomainErrorCode | undefined {
  return codeOf(error, 'DomainError') as DomainErrorCode | undefined
}

/** `packages/storage/storage/src/error.ts:23-40`: StorageError discriminant (backend failures pass through the domain layer unwrapped). */
export function storageErrorCodeOf(error: unknown): StorageErrorCode | undefined {
  return codeOf(error, 'StorageError') as StorageErrorCode | undefined
}

/** `spec.ts:91-93`: declare one table with its zod value schema. */
export function storageTable<K extends string, V>(schema: ZodType<V>): StorageTableSpec<K, V> {
  return { valueSchema: schema }
}

/**
 * `spec.ts:107-147`: validate name / version / layout / invalidRecords / table names / null global
 * at module load, so a misdeclared spec fails loud before any medium is touched.
 */
export function defineStorageDomain<S extends StorageDomainSpec>(spec: S): S {
  if (!UNIT_NAME_RE.test(spec.name)) {
    throw new Error(`domain name '${spec.name}' must match ${UNIT_NAME_RE}`)
  }
  if (!Number.isInteger(spec.version) || spec.version < 0) {
    throw new Error(`domain '${spec.name}' version must be a non-negative integer, got ${spec.version}`)
  }
  if (spec.layout !== undefined && spec.layout !== 'single' && spec.layout !== 'per-record') {
    throw new Error(`domain '${spec.name}' layout must be 'single' or 'per-record', got ${spec.layout}`)
  }
  if (spec.invalidRecords !== undefined && spec.invalidRecords !== 'backup-and-skip') {
    throw new Error(`domain '${spec.name}' invalidRecords must be 'backup-and-skip' when present, got ${spec.invalidRecords}`)
  }
  for (const table of Object.keys(spec.tables)) {
    if (!UNIT_NAME_RE.test(table)) {
      throw new Error(`domain '${spec.name}' table name '${table}' must match ${UNIT_NAME_RE}`)
    }
  }
  if (spec.global !== undefined && spec.global.schema.safeParse(null).success) {
    throw new Error(`domain '${spec.name}' global schema must not accept null`)
  }
  return spec
}

/**
 * The host half only needs `ctx.storageDomain` from the cordis context (declared by the dsh package's
 * Context augmentation, `index.ts:35-39`); a structural read keeps this module importable without it.
 * Tests pass a fake with the same shape.
 */
export type StorageHost = { readonly storageDomain: StorageDomainFacilityLike | undefined }
