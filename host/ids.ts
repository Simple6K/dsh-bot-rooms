/**
 * Record ids: `<prefix>_<12 hex>` — path-safe for per-record keys (`SAFE_KEY_RE`), unique enough for
 * the single-user scale of design 1.3, and readable in logs.
 */
import { randomBytes } from 'node:crypto'

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`
}

/** Random hex used for the SSE epoch / CLI token; never logged. */
export function randomToken(bytes = 16): string {
  return randomBytes(bytes).toString('hex')
}
