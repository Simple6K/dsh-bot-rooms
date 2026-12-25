/**
 * Deterministic 64-bit hash as 16 hex characters (`DECISIONS.md` O): two FNV-1a 32-bit passes over the UTF-16
 * code units from different offsets. Pure arithmetic on purpose — `shared/domain` stays isomorphic (no `node:crypto`),
 * and the same input always gives the same id across restarts (I3 idempotency of the records keyed by it).
 */

const FNV_PRIME = 16_777_619
/** The FNV-1a 32-bit offset basis. */
const OFFSET_A = 0x811c9dc5
/** The second pass's offset: the low half of the FNV-1a 64-bit offset basis, so the two halves are not the same value. */
const OFFSET_B = 0x84222325

function fnv1a32(text: string, offset: number): number {
  let hash = offset >>> 0
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, FNV_PRIME) >>> 0
  }
  return hash >>> 0
}

/** 16 lowercase hex characters; a 64-bit value, so two ids colliding over a chain of ≤ 64 hops is not a practical risk. */
export function hash16(text: string): string {
  return fnv1a32(text, OFFSET_A).toString(16).padStart(8, '0') + fnv1a32(text, OFFSET_B).toString(16).padStart(8, '0')
}
