/**
 * Design 010 §2 / §4.1: a dispatch's follow-up lineage — the linear chain `followUpOf` strings from round 1 to the tip —
 * and the texts derived from it: the brief handed to the new worker (by mode, R2), the round prefix of a receipt. Pure: the
 * chain is read through a `lookup` the host binds to its table (`(id) => table.get(id)`), and every fact (round, root, tip)
 * is derived on read, never stored (N7). Nothing here throws: a corrupt chain is `undefined` and the host picks the code
 * (`invalidRequest` + `dispatch.lineageCorrupt`).
 */
import { TOOL_NAME_PREFIX } from '../protocol/constants.ts'
import { LIMITS } from '../protocol/limits.ts'
import { cutTailAtCodeUnits } from './catchUp.ts'

/**
 * Design 010 R2: how a follow-up round continues — `resume` the previous round's worker session (the revision is its next
 * message) or open a `fresh` one briefed with a pointer. The protocol's `FOLLOW_UP_MODES` mirrors this union (I15).
 */
export type FollowUpMode = 'resume' | 'fresh'
export const FOLLOW_UP_MODES: readonly FollowUpMode[] = ['resume', 'fresh']

/** The slice of a dispatch record the lineage reads: a storage record, a domain `Dispatch` and a `DispatchDto` all fit. */
export interface LineageMember {
  readonly id: string
  readonly task: string
  /** The previous round's dispatch id; absent = round 1 (design 010 D7, the only storage change). */
  readonly followUpOf?: string | undefined
}

export type LineageLookup<M extends LineageMember = LineageMember> = (id: string) => M | undefined

export interface Lineage<M extends LineageMember> {
  /** Round 1: the whole chain shares its repo / branch / worktreePath / baseCommit (N2). */
  readonly first: M
  /** 1-based round of the member `lineageOf` was asked about. */
  readonly round: number
}

/** The D4 cancel's reason (the host template reads `cancelled by the human: <this> <round>`; design 010 §6 分歧四). */
export const FOLLOW_UP_CANCEL_REASON = 'superseded by round'

// The host's cancel template is `cancelled by the human[: reason]`; the `: ` is what introduces the reason there.
const FOLLOW_UP_CANCEL_REASON_RE = new RegExp(`: ${FOLLOW_UP_CANCEL_REASON} \\d+$`, 'u')

/** Whether a dispatch `reason` is a D4 cancel (`…superseded by round N`), which the previous-round panel / prev-round must not show as a failure. */
export function isFollowUpCancel(reason: string | undefined): boolean {
  return reason !== undefined && FOLLOW_UP_CANCEL_REASON_RE.test(reason)
}

/**
 * Root-first chain from any member: `round` is the member's 1-based round, `first` is round 1. undefined (corrupt →
 * invalidRequest + log 'dispatch.lineageCorrupt') on a gap, a cycle / self-reference or more than `max + 1` members: a gap
 * would undercount `round` and let N5 be bypassed, and `first` could not be trusted for N2. A chain of `max + 1` rounds is
 * still read (the caller's `round >= max` refuses it with the real number); only deeper ones are corruption.
 */
export function lineageOf<M extends LineageMember>(lookup: LineageLookup<M>, id: string, max: number): Lineage<M> | undefined {
  const seen = new Set<string>()
  let cursor = lookup(id)
  for (let round = 1; cursor !== undefined && round <= max + 1; round += 1) {
    if (seen.has(cursor.id)) return undefined
    seen.add(cursor.id)
    if (cursor.followUpOf === undefined) return { first: cursor, round }
    cursor = lookup(cursor.followUpOf)
  }
  return undefined
}

/**
 * The 1-based round of `id` for display (the bot tool's and the CLI verb's answer after a follow-up opened), without a
 * round cap: the entry points do not know the configured `workers.followUpRoundsMax`, and the host has already accepted
 * the chain. undefined on a gap or a cycle, like `lineageOf`.
 */
export function roundOf(lookup: LineageLookup, id: string): number | undefined {
  const seen = new Set<string>()
  let cursor = lookup(id)
  for (let round = 1; cursor !== undefined; round += 1) {
    if (seen.has(cursor.id)) return undefined
    seen.add(cursor.id)
    if (cursor.followUpOf === undefined) return round
    cursor = lookup(cursor.followUpOf)
  }
  return undefined
}

/**
 * The tip of `first`'s chain among `records`: the member no other member names as its `followUpOf`, walked forward from
 * round 1 (bounded like `lineageOf`). Only the tip can be followed up (N3); a fork — two members naming the same previous
 * round — cannot be written under the lineage lock, so the first one wins.
 */
export function tipOf<M extends LineageMember>(records: readonly M[], first: M): M {
  const successorOf = new Map<string, M>()
  for (const record of records) {
    if (record.followUpOf !== undefined && !successorOf.has(record.followUpOf)) successorOf.set(record.followUpOf, record)
  }
  let tip = first
  const seen = new Set<string>([first.id])
  for (;;) {
    const next = successorOf.get(tip.id)
    if (next === undefined || seen.has(next.id)) return tip
    seen.add(next.id)
    tip = next
  }
}

/**
 * `text` as one line, cut to `max` code units. A task (bot-written) routinely holds newlines; the receipt prefix is one
 * line by contract (D3), like design 009's `receiptDetailOf`.
 */
const oneLine = (text: string, max: number): string => cutTailAtCodeUnits(text.replace(/\s+/gu, ' ').trim(), max)

// The worker tool name (host/tools/names.ts `TOOL_NAMES.workerPrevRound`) and the CLI verb that reaches the same facts for the
// kinds without model tools; `tests/domain/dispatch-lineage.test.ts` pins the tool name to the registered one.
const PREV_ROUND_TOOL = `${TOOL_NAME_PREFIX}worker_prev_round`
const PREV_ROUND_VERB = 'prev-round'

/**
 * The `fresh` brief (design 010 R2): the `WorkerInput.task` of a follow-up round opened in a new session — a pointer and the
 * revision only. No summary of the previous round is injected: the worker fetches the outcome, the report and the commits
 * itself through the worker tool or the CLI verb, so the brief cannot be stale or wrong about what happened.
 */
export function followUpBrief(input: { readonly round: number; readonly max: number; readonly prevDispatchId: string; readonly revision: string }): string {
  return [
    `## Follow-up (round ${input.round} of ${input.max})`,
    `You continue the work of dispatch ${input.prevDispatchId} (round ${String(input.round - 1)} of this task) in this same worktree and branch: its committed and uncommitted work is there.`,
    `Details on demand: ${PREV_ROUND_TOOL} (dsh-agent) or the bot-rooms CLI verb ${PREV_ROUND_VERB} (previous task, how it ended, its report, last steps, commits).`,
    `## Revision (round ${input.round} of ${input.max})`,
    input.revision,
  ].join('\n')
}

/**
 * The `resume` brief (design 010 R2): the previous round's session is resumed, so it already holds its task and context —
 * the revision is its next message, under a header that says which round it opens.
 */
export function revisionBrief(input: { readonly round: number; readonly max: number; readonly revision: string }): string {
  return [`## Revision (round ${input.round} of ${input.max})`, input.revision].join('\n')
}

/**
 * '' for round 1; '[round N · revision of <root task ≤ itemTitleMax>] ' otherwise, so a receipt whose revision is short
 * ("再试一次") still names the task the chain belongs to. A corrupt chain yields '' too: the receipt then shows the
 * revision alone, never a wrong round.
 */
export function roundTitleOf<M extends LineageMember>(record: M, lookup: LineageLookup<M>, max: number): string {
  if (record.followUpOf === undefined) return ''
  const lineage = lineageOf(lookup, record.id, max)
  if (lineage === undefined || lineage.round === 1) return ''
  return `[round ${lineage.round} · revision of ${oneLine(lineage.first.task, LIMITS.itemTitleMax)}] `
}
