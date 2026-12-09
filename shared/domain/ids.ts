/**
 * Identifiers derived from a trigger (I3). The same trigger always yields the same operationId, so a
 * replayed reserve or a re-run handoff-eval meets the existing turn and is a no-op.
 */
import { exhaustive } from './protocol-mapping.ts'
import type { TurnTrigger } from './types.ts'

/** `turn:<postId>:<botId>` | `turn:mail:<mailId>` | `turn:wake:<eventId>:<botId>`; the bot is part of the id where one post wakes several. */
export function operationIdFor(trigger: TurnTrigger, botId?: string): string {
  switch (trigger.kind) {
    case 'post':
      requireBot(botId, trigger.kind)
      return `turn:${trigger.postId}:${botId}`
    case 'handoff':
    case 'handoff_result':
      return `turn:mail:${trigger.mailId}`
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
