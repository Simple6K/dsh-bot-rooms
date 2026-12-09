/**
 * Structural mirror of storage-domain's `DomainChanged` (deepseek-harness/packages/storage/
 * storage-domain/src/events.ts:11-34): `host/api` only reads it, and `@deepseek-ai/dsh-storage-domain`
 * is not a dependency of this package (the domain is opened by host/storage in S1).
 */
export type DomainChangeOperation = 'put' | 'deleted'

export interface DomainChanged {
  readonly domain: string
  /** `''` for a global-singleton write. */
  readonly table: string
  /** `''` for a global-singleton write. */
  readonly key: string
  readonly operation: DomainChangeOperation
  readonly value?: unknown
}
