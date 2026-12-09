/**
 * Hand-off (design 2.1 "交接", I5, 4.1 handoff-eval; Orca handOffGroupMentions
 * src/main/bots/bot-group-mention-handoffs.ts:74-164). A bot reply that names other members wakes
 * them under the same post; one turn hands off at most once and never twice to the same bot.
 */
import { LIMITS } from '../protocol/limits.ts'
import { replyMentions } from './mentions.ts'
import type { HandoffInput, HandoffTarget } from './types.ts'

/**
 * Who a finished reply wakes. Three rules: only members of the room the post is in, never a bot
 * already in `handedTo` (I5), never a paused bot; and only while the chain is under the depth cap.
 * The speaker never wakes itself; the first `@` of each bot is where its excerpt starts.
 */
export function handoffTargets({ reply, speakerBotId, members, handedTo, depth }: HandoffInput): HandoffTarget[] {
  if (depth >= LIMITS.handoffDepthMax) {
    return []
  }
  const done = new Set(handedTo)
  return replyMentions(reply, members, speakerBotId)
    .filter(({ id }) => !done.has(id) && !members.find((member) => member.id === id)?.paused)
    .map(({ id, start }) => ({ botId: id, start }))
}

/** Deterministic peer mail id (design 4.1 step 2): re-running plan yields the same id. */
export function mailId(srcTurnOpId: string, toBotId: string): string {
  return `${srcTurnOpId}:${toBotId}`
}
