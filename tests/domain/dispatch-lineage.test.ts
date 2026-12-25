/**
 * Design 010 §2 / §4.1: the follow-up lineage is derived from `followUpOf` alone — `lineageOf` (round, root, corruption),
 * `tipOf`, the two briefs of a follow-up round (pointer-only `fresh`, revision-only `resume`, R2) and the receipt's round prefix.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { FOLLOW_UP_CANCEL_REASON, FOLLOW_UP_MODES, followUpBrief, isFollowUpCancel, lineageOf, revisionBrief, roundOf, roundTitleOf, tipOf, type LineageMember } from '../../shared/domain/dispatch-lineage.ts'
import type { DispatchState } from '../../shared/domain/types.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { FOLLOW_UP_MODES as CLI_FOLLOW_UP_MODES } from '../../shared/protocol/enums.ts'
import { TOOL_NAMES } from '../../host/tools/names.ts'

const MAX = LIMITS.workerFollowUpRoundsMax

interface Round extends LineageMember {
  readonly state: DispatchState
  readonly reason: string | undefined
  readonly branch: string
}

/** `d1` … `dN`, each naming the previous one; round 1 has no `followUpOf`. */
function chain(count: number, task = (round: number) => `task ${round}`): Round[] {
  return Array.from({ length: count }, (_, index) => {
    const round = index + 1
    return { id: `d${round}`, task: task(round), state: round === count ? 'failed' : 'succeeded', reason: round === count ? 'tests red' : undefined, branch: 'bot-rooms/d1', ...(round === 1 ? {} : { followUpOf: `d${round - 1}` }) }
  })
}

const lookupOf = (records: readonly LineageMember[]) => {
  const byId = new Map(records.map((record) => [record.id, record]))
  return (id: string) => byId.get(id)
}

test('lineageOf: a chain 1→2→3 gives round 3 with round 1 as its root, from any member', () => {
  const records = chain(3)
  const lookup = lookupOf(records)
  assert.deepEqual(lineageOf(lookup, 'd3', MAX), { first: records[0], round: 3 })
  assert.deepEqual(lineageOf(lookup, 'd2', MAX), { first: records[0], round: 2 })
  assert.deepEqual(lineageOf(lookup, 'd1', MAX), { first: records[0], round: 1 }, 'round 1 is its own root')
  // The root is the record itself, so its repo / branch / worktreePath / baseCommit are what the next round copies (N2).
  assert.equal(lineageOf(lookup, 'd3', MAX)?.first.task, 'task 1')
  assert.equal(lineageOf(lookup, 'nope', MAX), undefined, 'an unknown id has no lineage')
})

test('lineageOf: a missing ancestor (gap) is corruption → undefined, never a smaller round', () => {
  const records = chain(3)
  const lookup = lookupOf([records[0]!, records[2]!])
  assert.equal(lineageOf(lookup, 'd3', MAX), undefined, 'd2 is gone: round 3 must not read as round 2 (the limit could be bypassed)')
  // The client's view (a page of `state.dispatches`) is the same lookup: a present record whose ancestor is not there is not a round.
  assert.equal(lineageOf(lookupOf([records[2]!]), 'd3', MAX), undefined)
})

test('lineageOf: a cycle or a self-reference is undefined and does not loop', () => {
  const a: LineageMember = { id: 'a', task: 'a', followUpOf: 'b' }
  const b: LineageMember = { id: 'b', task: 'b', followUpOf: 'a' }
  assert.equal(lineageOf(lookupOf([a, b]), 'a', MAX), undefined)
  assert.equal(lineageOf(lookupOf([a, b]), 'b', MAX), undefined)
  const self: LineageMember = { id: 's', task: 's', followUpOf: 's' }
  assert.equal(lineageOf(lookupOf([self]), 's', MAX), undefined)
})

test('lineageOf: the limit — a chain of `max` rounds is read (round max), one of `max + 1` is read with its real round (the host refuses it), deeper is corruption', () => {
  const five = chain(MAX)
  assert.equal(lineageOf(lookupOf(five), `d${MAX}`, MAX)?.round, MAX, `round ${MAX} resolves: the chain exists`)
  const six = chain(MAX + 1)
  assert.equal(lineageOf(lookupOf(six), `d${MAX + 1}`, MAX)?.round, MAX + 1, 'one over the limit still reports its real round, so the refusal names it')
  assert.equal(lineageOf(lookupOf(chain(MAX + 2)), `d${MAX + 2}`, MAX), undefined, 'deeper than max + 1 is corruption, not a long chain')
  // The bound is the caller's (the configured limit), not the constant: with 3 a 4-chain is read and a 5-chain is corrupt.
  assert.equal(lineageOf(lookupOf(five), 'd4', 3)?.round, 4)
  assert.equal(lineageOf(lookupOf(five), 'd5', 3), undefined)
})

test('roundOf: the 1-based round for display, with no round cap (the entry points do not know the configured limit); gap / cycle → undefined', () => {
  const records = chain(MAX + 3)
  const lookup = lookupOf(records)
  assert.equal(roundOf(lookup, 'd1'), 1)
  assert.equal(roundOf(lookup, `d${MAX + 3}`), MAX + 3, 'deeper than LIMITS when the Config allows it — still the real round, where lineageOf would call it corrupt')
  assert.equal(lineageOf(lookup, `d${MAX + 3}`, MAX), undefined)
  const broken = lookupOf(chain(3).filter((record) => record.id !== 'd2'))
  assert.equal(roundOf(broken, 'd3'), undefined, 'a gap is corruption, not round 1')
  assert.equal(roundOf(lookupOf([{ id: 'a', task: 'a', followUpOf: 'b' }, { id: 'b', task: 'b', followUpOf: 'a' }]), 'a'), undefined, 'a cycle does not loop')
})

test('tipOf: the member nothing names as its previous round, walked from the root; a fork keeps the first', () => {
  const records = chain(3)
  assert.equal(tipOf(records, records[0]!)?.id, 'd3')
  assert.equal(tipOf(records.slice(0, 1), records[0]!)?.id, 'd1', 'a lone round 1 is its own tip')
  assert.equal(tipOf([], records[0]!)?.id, 'd1')
  // Corruption the lineage lock prevents (two rounds naming one previous round): bounded, the first one wins, never a throw.
  const fork: Round = { ...records[2]!, id: 'd3b', state: 'running', reason: undefined }
  assert.equal(tipOf([...records, fork], records[0]!)?.id, 'd3')
  // A successor cycle does not loop either.
  const loopA: LineageMember = { id: 'x', task: 'x', followUpOf: 'y' }
  const loopB: LineageMember = { id: 'y', task: 'y', followUpOf: 'x' }
  assert.equal(tipOf([loopA, loopB], loopA)?.id, 'y')
})

test('isFollowUpCancel: the D4 cancel reason (`cancelled by the human: superseded by round N`) is read by its tail, not as a worker failure; a human cancel is not', () => {
  const cancelled = `cancelled by the human: ${FOLLOW_UP_CANCEL_REASON} 3`
  assert.equal(isFollowUpCancel(cancelled), true)
  assert.equal(isFollowUpCancel('cancelled by the human: too slow'), false)
  assert.equal(isFollowUpCancel(`${FOLLOW_UP_CANCEL_REASON} 3`), false, 'the host template\'s `: ` introduces the reason')
  assert.equal(isFollowUpCancel(`${FOLLOW_UP_CANCEL_REASON} 3 extra`), false, 'the round number ends the reason')
  assert.equal(isFollowUpCancel(undefined), false)
})

test('FOLLOW_UP_MODES: the two modes a bot chooses between (R2), mirroring the protocol enum the CLI wire parses', () => {
  assert.deepEqual([...FOLLOW_UP_MODES], ['resume', 'fresh'])
  assert.deepEqual([...CLI_FOLLOW_UP_MODES], [...FOLLOW_UP_MODES], 'I15: the protocol and the domain agree')
})

test('followUpBrief (fresh, R2): a pointer at the previous round, the worker tool and the CLI verb, the revision — and no summary of the previous round', () => {
  const brief = followUpBrief({ round: 3, max: MAX, prevDispatchId: 'disp_2', revision: 'make the tests green' })
  assert.equal(brief, [
    `## Follow-up (round 3 of ${String(MAX)})`,
    'You continue the work of dispatch disp_2 (round 2 of this task) in this same worktree and branch: its committed and uncommitted work is there.',
    `Details on demand: ${TOOL_NAMES.workerPrevRound} (dsh-agent) or the bot-rooms CLI verb prev-round (previous task, how it ended, its report, last steps, commits).`,
    `## Revision (round 3 of ${String(MAX)})`,
    'make the tests green',
  ].join('\n'))
  assert.ok(brief.includes(TOOL_NAMES.workerPrevRound), 'the dsh-agent tool name is the registered one (host/tools/names.ts)')
  assert.equal(brief.includes('## Previous round'), false, 'R2: nothing of the previous round is injected — the worker fetches it')
  assert.equal(brief.includes('## Task'), false, 'the brief is what the three backends put under their own `## Task` heading')
})

test('revisionBrief (resume, R2): the round header and the revision only — the resumed session already holds its task and context', () => {
  const brief = revisionBrief({ round: 2, max: MAX, revision: 'keep\nmy\nlines' })
  assert.equal(brief, `## Revision (round 2 of ${String(MAX)})\nkeep\nmy\nlines`)
  assert.equal(brief.includes('prev-round'), false, 'a resumed worker is its own previous round')
  assert.equal(brief.includes('## Task'), false)
})

test('roundTitleOf: round 1 is \'\'; a follow-up round is "[round N · revision of <root task ≤ itemTitleMax>]" so a short revision still names its chain', () => {
  const records = chain(4, (round) => (round === 1 ? 'r'.repeat(LIMITS.itemTitleMax + 20) : `再试一次 ${round}`))
  const lookup = lookupOf(records)
  assert.equal(roundTitleOf(records[0]!, lookup, MAX), '')
  assert.equal(roundTitleOf({ ...records[0]!, followUpOf: undefined }, lookup, MAX), '')
  assert.equal(roundTitleOf(records[3]!, lookup, MAX), `[round 4 · revision of ${'r'.repeat(LIMITS.itemTitleMax)}] `)
  assert.equal(roundTitleOf(records[1]!, lookup, MAX), `[round 2 · revision of ${'r'.repeat(LIMITS.itemTitleMax)}] `)
  // A corrupt chain yields no prefix rather than a wrong round: the receipt shows the revision alone.
  assert.equal(roundTitleOf(records[2]!, lookupOf([records[0]!, records[2]!]), MAX), '')
  assert.equal(roundTitleOf({ id: 'gone', task: 'x', followUpOf: 'd1' }, lookup, MAX), '')
})

test('the receipt prefix stays one line: a multi-line root task is folded to spaces before it is cut; the revision itself is passed through verbatim', () => {
  const records = chain(2, (round) => (round === 1 ? 'Root task\nline two' : 'again'))
  assert.equal(roundTitleOf(records[1]!, lookupOf(records), MAX), '[round 2 · revision of Root task line two] ')
  const fresh = followUpBrief({ round: 2, max: MAX, prevDispatchId: 'd1', revision: 'keep\nmy\nlines' })
  assert.ok(fresh.endsWith('## Revision (round 2 of 5)\nkeep\nmy\nlines'), fresh)
})
