/**
 * Design 011 §4.1: the scheduler's one line decision, pure. A trigger that finds its (bot, room) trunk busy either
 * becomes a fork line (N1: the smallest free number) or stays queued with the reason the room shows (F7). The
 * turns module feeds the live counts and reads the outcome; the board derives `queuedReason` through the same
 * function, so the reason a waiting turn shows is exactly why `pump` left it.
 */
import type { TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

export type QueuedReason = NonNullable<TurnBoardEntryDto['queuedReason']>

/** The line-dependent half of a board entry (N3 / F7): both keys are host memory only, never on the record. */
export interface TurnLine {
  readonly fork?: number | undefined
  readonly queuedReason?: QueuedReason | undefined
}

export interface LineDecisionInput {
  /** Line numbers the key's live forks hold (N1); a fork is never re-forked (N10). */
  readonly taken: readonly number[]
  /** `turns.maxForks`: 0 = never fork (L4). */
  readonly maxForks: number
  /** Live forks across every key, and their bound `sessions.maxOpen × maxForks` (分歧十一); undefined = no session cap, no bound. */
  readonly globalForks: number
  readonly globalForkMax: number | undefined
  /** The adapter can fork this trunk at all (F7 `canFork`, false for a `forkless` key) — the permanent half; its transient half is `trunkReady`. */
  readonly canFork: boolean
  /** The trunk can be forked right now: its session is cached, no trunk open is in flight, and the adapter's `forkReady` says its resume id / completed turn / capability is there (L1 / L21). */
  readonly trunkReady: boolean
  /** This turn's fork open was refused before (N11): it runs as the trunk later, never as a fork again. */
  readonly refused: boolean
}

export type LineDecision = { readonly kind: 'fork'; readonly n: number } | { readonly kind: 'queue'; readonly reason: QueuedReason }

/**
 * Precedence: the permanent reasons first (the configuration / capacity, then the backend), the transient one last
 * (the trunk not ready to fork from) — a room then reads the reason that will not change on its own, and a backend
 * that supports forking but has no resume id / completed turn yet reads `trunk-busy`, never `no-fork` (分歧三).
 * A line count of 0 reads as `lines-full`: no fork line exists to take.
 */
export function lineDecisionOf(input: LineDecisionInput): LineDecision {
  if (input.taken.length >= input.maxForks) return { kind: 'queue', reason: 'lines-full' }
  if (input.globalForkMax !== undefined && input.globalForks >= input.globalForkMax) return { kind: 'queue', reason: 'lines-full' }
  if (!input.canFork) return { kind: 'queue', reason: 'no-fork' }
  if (!input.trunkReady || input.refused) return { kind: 'queue', reason: 'trunk-busy' }
  return { kind: 'fork', n: freeLineOf(input.maxForks, input.taken) }
}

/** The smallest line number not taken (1..`maxForks`); the caller has checked that one is free. */
export function freeLineOf(maxForks: number, taken: readonly number[]): number {
  for (let n = 1; n <= maxForks; n += 1) if (!taken.includes(n)) return n
  return maxForks
}

/**
 * The reason a reserved turn shows while its trunk is busy. A turn that could fork runs at once when it is the head;
 * one behind such a head waits for it (分歧十三: the head never steps aside), which reads as the trunk being busy.
 */
export function queuedReasonOf(input: LineDecisionInput & { readonly head: boolean }): QueuedReason | undefined {
  const decision = lineDecisionOf(input)
  if (decision.kind === 'fork') return input.head ? undefined : 'trunk-busy'
  return decision.reason
}
