/**
 * Design 010 §4.3: what a worker card reads about its follow-up lineage. Every fact (round, previous round)
 * is derived on read from the room's `state.dispatches` through `followUpOf` — nothing is stored on the card or the
 * record (N7). `lineageIndexOf` is one pass over that array inside the stream's `useMemo([state.dispatches])`, so the
 * index and every `DispatchDto` reference it hands out stay the same until a dispatch write replaces the array and
 * `memo(Message)` holds across activity pushes, like `groupWorkerApprovals` (design 009). Nothing here throws: a
 * missing ancestor or a cycle leaves the round out and the card renders as an ordinary worker card (L26 / L5).
 * Display only (R1): the card offers no follow-up control, so the index no longer tells a tip from an ancestor.
 */
import { cutTailAtCodeUnits, isFollowUpCancel, type DispatchState, type WorkerCardState } from '../../shared/domain/index.ts'
import type { DispatchDto } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'

export interface LineageIndex {
  /** Dispatch id → its 1-based round; only members whose whole chain back to round 1 is in the list (a gap would miscount). */
  readonly roundOf: ReadonlyMap<string, number>
  /** Dispatch id → the record of round n−1, the input reference (the 「上一轮」 panel reads it). */
  readonly prevOf: ReadonlyMap<string, DispatchDto>
}

const EMPTY: LineageIndex = { roundOf: new Map(), prevOf: new Map() }

/**
 * Rounds are numbered only when the walk reaches round 1 within the host's bound (`LIMITS.workerFollowUpRoundsMax + 1`,
 * the depth `lineageOf` still reads): a deeper or broken chain is corrupt on the host side, and a wrong number on the
 * card would be worse than none.
 */
export function lineageIndexOf(dispatches: readonly DispatchDto[]): LineageIndex {
  if (dispatches.length === 0) return EMPTY
  const byId = new Map<string, DispatchDto>()
  for (const record of dispatches) {
    if (!byId.has(record.id)) byId.set(record.id, record)
  }
  const roundOf = new Map<string, number>()
  const prevOf = new Map<string, DispatchDto>()
  for (const record of dispatches) {
    // Back from this record towards round 1: `path` is [record, …, root]; a gap, a cycle or excess depth leaves it incomplete.
    const path: DispatchDto[] = []
    const seen = new Set<string>()
    let cursor: DispatchDto | undefined = record
    while (cursor !== undefined && !seen.has(cursor.id) && path.length <= LIMITS.workerFollowUpRoundsMax + 1) {
      seen.add(cursor.id)
      path.push(cursor)
      if (cursor.followUpOf === undefined) break
      cursor = byId.get(cursor.followUpOf)
    }
    if (cursor !== undefined && cursor.followUpOf === undefined && path.length <= LIMITS.workerFollowUpRoundsMax + 1) {
      path.forEach((member, at) => { roundOf.set(member.id, path.length - at) })
    }
    const prev = record.followUpOf === undefined ? undefined : byId.get(record.followUpOf)
    if (prev !== undefined) prevOf.set(record.id, prev)
  }
  return { roundOf, prevOf }
}

export interface PreviousRoundPanel {
  readonly task: string
  readonly state: DispatchState
  /** The worker-card state of the same name (`card.worker.<this>` is the outcome label and badge): a `succeeded` round reads 「完成」. */
  readonly cardState: WorkerCardState
  /** The report body of a succeeded / failed round, or the host's literal reason (F12, a restart, a cancel); bounded to `itemTextMax`; undefined when the round left none. */
  readonly reason: string | undefined
  readonly branch: string
  /** A D4 cancel (`cancelled by the human: superseded by round N`): shown as 「已被本轮修订接替」, never as that worker's failure (分歧四). */
  readonly superseded: boolean
}

const CARD_STATE_OF = { running: 'running', succeeded: 'done', failed: 'failed', unknown: 'unknown' } as const satisfies Record<DispatchState, WorkerCardState>

/** What the in-place 「上一轮」 panel shows about round n−1, all of it from the record the client already holds (分歧十二). */
export function previousRoundPanelOf(prev: DispatchDto): PreviousRoundPanel {
  const reason = prev.reason === undefined || prev.reason === '' ? undefined : cutTailAtCodeUnits(prev.reason, LIMITS.itemTextMax)
  return {
    task: prev.task,
    state: prev.state,
    cardState: CARD_STATE_OF[prev.state],
    reason,
    branch: prev.branch,
    superseded: isFollowUpCancel(prev.reason),
  }
}
