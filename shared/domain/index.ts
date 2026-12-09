/**
 * L1 domain layer: pure functions, zero IO, no dsh imports (R1). Signatures are the contract the
 * "基础层" agent implements; every body throws until then. Orca references (ADR-10) point at
 * docs/ref/evidence/orca-algorithms.json.
 */
import { LIMITS } from '../protocol/limits.ts'
import type {
  Audience, BotItem, Card, CloseGuardResult, CatchUpInput, CatchUpLine, HandoffInput, HandoffTarget, ItemActor,
  ItemStatus, ItemTransitionResult, Mention, MemberInfo, OpenWork, ReplyMention, RoomRoster, TurnBodyInput, TurnTrigger,
  CardTransitionResult, WorkerDoneValidation, WorkerDoneInput,
} from './types.ts'
export * from './types.ts'

/** Budget of the serialized catch-up (I11; Orca BOT_GROUP_CONTEXT_MAX). */
export const CATCH_UP_MAX = LIMITS.catchUpMax
/** Posts read back for a catch-up snapshot (Orca reserveGroupTurns page size). */
export const CATCH_UP_WINDOW = LIMITS.catchUpWindow

/**
 * Scan `@` occurrences outside code / quotes / blockquotes / file references (Orca botGroupMentions).
 * Longest member name wins; ties are `ambiguous`; an unmatched `@` is `none`.
 */
export function parseMentions(_text: string, _members: readonly MemberInfo[]): Mention[] {
  throw new Error('not implemented')
}

/**
 * Who a post wakes (design 3.4 audience table). The same function feeds the host guard and the
 * client "将唤醒谁" hint, so a client preview can never disagree with the host's decision.
 * Leading unmatched / ambiguous `@` → `invalid` (host throws MentionInvalid / MentionAmbiguous).
 */
export function audience(_text: string, _room: RoomRoster, _members: readonly MemberInfo[]): Audience {
  throw new Error('not implemented')
}

/** `@` members named in a bot reply, excluding the speaker, first occurrence per id (Orca botGroupReplyMentions). */
export function replyMentions(_prose: string, _members: readonly MemberInfo[], _speakerBotId: string): ReplyMention[] {
  throw new Error('not implemented')
}

/**
 * Handoff rules (I5, Orca handOffGroupMentions): only active members of the post's room, not already
 * in `handedTo`, not paused, and only while `depth < LIMITS.handoffDepthMax`.
 */
export function handoffTargets(_input: HandoffInput): HandoffTarget[] {
  throw new Error('not implemented')
}

/** Deterministic peer mail id (design 4.1 step 2): re-running plan yields the same id. */
export function mailId(_srcTurnOpId: string, _toBotId: string): string {
  throw new Error('not implemented')
}

/** operationId derivation (I3): `turn:<postId>:<botId>` | `turn:mail:<mailId>` | `turn:wake:<eventId>:<botId>`. */
export function operationIdFor(_trigger: TurnTrigger, _botId?: string): string {
  throw new Error('not implemented')
}

/** Lines since this bot's last completed reply in the room (Orca botGroupContext); other bots' completed replies included. */
export function catchUpLines(_input: CatchUpInput): CatchUpLine[] {
  throw new Error('not implemented')
}

/** Drop oldest lines until the JSON serialization fits CATCH_UP_MAX; the last `kept` lines always stay (I11). */
export function fitCatchUp(_lines: readonly CatchUpLine[], _kept = 0): string {
  throw new Error('not implemented')
}

/** Room rules + `<quoted_room_history>` + post instruction (I12, Orca botGroupTurnBody). */
export function buildTurnBody(_input: TurnBodyInput): string {
  throw new Error('not implemented')
}

/** Item status machine (I6 / I7): open items transition freely among open states; closing passes `closeGuard`. */
export function itemTransition(_from: ItemStatus, _to: ItemStatus, _actor: ItemActor, _item?: BotItem | undefined): ItemTransitionResult {
  throw new Error('not implemented')
}

export function isOpenItem(_status: ItemStatus): boolean {
  throw new Error('not implemented')
}

/** Close guard (I6): any working / unknown worker blocks `done` / `canceled` unless forced by a human. */
export function closeGuard(_item: Pick<BotItem, 'status' | 'links'>, _openWork: OpenWork): CloseGuardResult {
  throw new Error('not implemented')
}

/** `worker_done` payload check (design A2 "worker_done 校验", Orca legacy validation). */
export function validateWorkerDone(_input: WorkerDoneInput): WorkerDoneValidation {
  throw new Error('not implemented')
}

/** Card state machine (design 4.5); terminal states are irreversible. */
export function cardTransition(_current: Card, _patch: Partial<Card>): CardTransitionResult {
  throw new Error('not implemented')
}

/** Exhaustiveness check used at every enum boundary (I15). */
export function exhaustive(_value: never): never {
  throw new Error('not implemented')
}
