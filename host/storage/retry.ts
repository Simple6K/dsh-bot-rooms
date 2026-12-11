/**
 * F15: a storage write that fails with a backend error is retried 3× (100 / 300 / 900 ms) and then
 * rethrown. `unknown-state` (whole domain quarantined, `domain.ts:287-313`) and `closed` are not
 * retried; a `BotRoomsError` thrown by a caller's transform and `missing-key` are not storage faults.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { domainErrorCodeOf, storageErrorCodeOf } from './kv-adapter.ts'

export type Sleeper = (ms: number) => Promise<void>

export interface RetryOptions {
  readonly delays?: readonly number[] | undefined
  readonly sleep?: Sleeper | undefined
  readonly onRetry?: ((error: unknown, attempt: number) => void) | undefined
}

const defaultSleep: Sleeper = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

export function isRetryableStorageError(error: unknown): boolean {
  if (!(error instanceof BotRoomsError) || error.code !== 'storageUnavailable') return false
  const cause = (error as { cause?: unknown }).cause
  const storageCode = storageErrorCodeOf(cause)
  if (storageCode === 'unknown-state' || storageCode === 'closed') return false
  return domainErrorCodeOf(cause) === undefined
}

/** Runs `op`; a retryable storage failure waits `delays[i]` and runs again, otherwise the error propagates. */
export async function withStorageRetry<T>(op: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const delays = options.delays ?? LIMITS.storageRetryDelaysMs
  const sleep = options.sleep ?? defaultSleep
  let attempt = 0
  for (;;) {
    try {
      return await op()
    } catch (error) {
      if (attempt >= delays.length || !isRetryableStorageError(error)) throw error
      options.onRetry?.(error, attempt + 1)
      await sleep(delays[attempt] ?? delays[delays.length - 1] ?? 0)
      attempt += 1
    }
  }
}
