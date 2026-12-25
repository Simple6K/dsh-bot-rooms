/**
 * Identifiers derived from a trigger (I3). The same trigger always yields the same operationId, so a
 * replayed reserve or a re-run handoff-eval meets the existing turn and is a no-op.
 */
import { exhaustive } from './protocol-mapping.ts'
import type { TurnTrigger } from './types.ts'

/**
 * `turn:<postId>:<botId>` | `turn:mail:<mailId>` | `turn:mail:<mailId>:failed:<attempts>:<settledAt>` |
 * `turn:dispatch:<dispatchId>` | `turn:wake:<eventId>:<botId>`; the bot is part of the id where one post wakes several.
 * Design 009: a hand-off receipt is per failed settlement (N1) — the two outcomes that leave `attempts` alone are told
 * apart by the settlement time; a dispatch settles once, so its receipt needs no counter.
 * `mailId` is bounded (`LIMITS.mailIdMax`, `mailId`), so a mail-keyed id stays ≤ ~130 code units and its storage key a legal file name.
 */
export function operationIdFor(trigger: TurnTrigger, botId?: string): string {
  switch (trigger.kind) {
    case 'post':
      requireBot(botId, trigger.kind)
      return `turn:${trigger.postId}:${botId}`
    case 'handoff':
    case 'handoff_result':
      return `turn:mail:${trigger.mailId}`
    case 'handoff_failed':
      return `turn:mail:${trigger.mailId}:failed:${String(trigger.attempts)}:${String(trigger.settledAt)}`
    case 'worker_failed':
      return `turn:dispatch:${trigger.dispatchId}`
    case 'wake':
      requireBot(botId, trigger.kind)
      return `turn:wake:${trigger.eventId}:${botId}`
    default:
      return exhaustive(trigger)
  }
}

function requireBot(botId: string | undefined, kind: TurnTrigger['kind']): asserts botId is string {
  if (botId === undefined) {
    throw new Error(`operationIdFor: a ${kind} turn needs its botId`)
  }
}
