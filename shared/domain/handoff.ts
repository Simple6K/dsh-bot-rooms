/**
 * Hand-off (design 2.1 "交接", I5, 4.1 handoff-eval; Orca handOffGroupMentions
 * src/main/bots/bot-group-mention-handoffs.ts:74-164). A bot reply that names other members wakes
 * them under the same post; one turn hands off at most once and never twice to the same bot.
 */
import { LIMITS } from '../protocol/limits.ts'
import { hash16 } from './hash16.ts'
import { replyMentions } from './mentions.ts'
import type { HandoffInput, HandoffTarget, Receipt, ReceiptOutcome, SystemNotice, Turn, TurnState, TurnTrigger } from './types.ts'

export type { ReceiptOutcome }

export type HandoffFailedTrigger = Extract<TurnTrigger, { readonly kind: 'handoff_failed' }>

/** How a turn ended, as its settlement and `turn-finished` carry it (design 009 §4.1 ②). */
export interface ReceiptEnd {
  readonly state: 'failed' | 'cancelled'
  readonly error: string
}

/**
 * Design 009 §4.1 ④ / K6: the notice a failed / cancelled turn's system post carries. `undefined` for a post turn
 * (its retry button hangs on the trigger post), for a cancel that owed no receipt (the prose already says it was
 * cancelled: no line, no button), for a failure that owed no receipt, and — `retryRefused`, the host's judgement that
 * `turn.retry` will be refused (the trigger is under the clear point, the bot is gone) — for a receipt-less failure:
 * the client gates its button on the failure post's own seq, which lands above the clear point. A receipt is always
 * kept (its result line is true; `targetGone` the client already hides the button for).
 */
export function turnEndNoticeOf(turn: Pick<Turn, 'operationId' | 'trigger'>, end: ReceiptEnd, receipt: Receipt | undefined, retryRefused: boolean): SystemNotice | undefined {
  if (turn.trigger.kind === 'post') return undefined
  if (end.state === 'failed') {
    if (receipt === undefined && retryRefused) return undefined
    return { kind: 'turn-failed', turnOpId: turn.operationId, ...(receipt === undefined ? {} : { receipt }) }
  }
  return receipt === undefined ? undefined : { kind: 'turn-cancelled', turnOpId: turn.operationId, receipt }
}

/**
 * Design 009 §4.1 ⑤ / N4: how the target's turn stands at the receipt's delivery. `undefined` = not retried since
 * the settlement, so the failed attempt's activity ring is still the one to quote; otherwise only this note is given
 * (`done` / queued or running / ended again). A retried-then-cancelled target reads as `failed`: it did not finish.
 */
export function receiptSinceThenOf(
  trigger: HandoffFailedTrigger,
  target: { readonly attempts: number; readonly state: TurnState } | undefined,
): 'done' | 'running' | 'failed' | undefined {
  if (target === undefined) return undefined
  const retried = target.attempts !== trigger.attempts || target.state === 'reserved' || target.state === 'delivered' || target.state === 'done'
  if (!retried) return undefined
  return target.state === 'done' ? 'done' : target.state === 'reserved' || target.state === 'delivered' ? 'running' : 'failed'
}

/**
 * Who a finished reply wakes. Three rules: only members of the room the post is in, never a bot
 * already in `handedTo` (I5), never a paused bot; and only while the chain is under the depth cap
 * (`depthMax`, the plugin config `handoffs.depthMax`; default `LIMITS.handoffDepthMax`).
 * The speaker never wakes itself; the first `@` of each bot is where its excerpt starts.
 */
export function handoffTargets({ reply, speakerBotId, members, handedTo, depth }: HandoffInput, depthMax: number = LIMITS.handoffDepthMax): HandoffTarget[] {
  if (depth >= depthMax) {
    return []
  }
  const done = new Set(handedTo)
  return replyMentions(reply, members, speakerBotId)
    .filter(({ id }) => !done.has(id) && !members.find((member) => member.id === id)?.paused)
    .map(({ id, start }) => ({ botId: id, start }))
}

/**
 * Deterministic peer mail id (design 4.1 step 2): re-running plan yields the same id. The id nests its source at
 * every hop (`turn:mail:<mailId>` is the next source), so past `LIMITS.mailIdMax` the source is `hash16`ed — the
 * storage keys a record by this id (one file per record) and a nested one outgrew the 255-byte file-name limit.
 */
export function mailId(srcTurnOpId: string, toBotId: string): string {
  const nested = `${srcTurnOpId}:${toBotId}`
  return nested.length <= LIMITS.mailIdMax ? nested : `${hash16(srcTurnOpId)}:${toBotId}`
}

/**
 * Design 009 K3: cancel reasons under which the hand-off still dangles with the target and the room present —
 * the human stopped it, it left the room before delivery, or its own agent gave up. A structural cancel
 * (`history cleared`, `room removed`, `bot removed`, `plugin disposed`, `session closed`) stays silent.
 */
export const RECEIPT_CANCEL_REASONS = ['cancelled by user', 'bot left the room', 'cancelled by the agent'] as const
/** The stream-json CLI reports its own abort with a varying tail (`agent aborted the turn (<terminal_reason>)`). */
export const RECEIPT_CANCEL_PREFIXES = ['agent aborted the turn'] as const

/**
 * Whether a finished hand-off turn owes its asker a receipt (design 009 K3, N2 / N4 / N6). `undefined` = no
 * receipt: not a hand-off turn, the target declined before, the trigger post is under the clear point (an
 * unknown seq is not — same as `refuseRetryBeforeClear`), or a silent cancel. Any failure is receipted,
 * whatever its reason; `'bot removed'` therefore differs by end state (F5).
 */
export function receiptOutcomeOf(input: {
  readonly trigger: TurnTrigger
  readonly end: ReceiptEnd
  readonly declined: boolean
  readonly clear: { readonly clearSeq: number | undefined; readonly fromPostSeq: number | undefined }
}): ReceiptOutcome | undefined {
  if (input.trigger.kind !== 'handoff' || input.declined) return undefined
  const { clearSeq, fromPostSeq } = input.clear
  if (clearSeq !== undefined && fromPostSeq !== undefined && fromPostSeq <= clearSeq) return undefined
  if (input.end.state === 'failed') return 'failed'
  const reason: string = input.end.error
  return (RECEIPT_CANCEL_REASONS as readonly string[]).includes(reason) || RECEIPT_CANCEL_PREFIXES.some((prefix) => reason.startsWith(prefix))
    ? 'cancelled'
    : undefined
}
