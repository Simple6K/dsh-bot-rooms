/**
 * `client/cards/workerLineage` (design 010 §4.3): round and previous round of every worker card are derived on read from
 * the room's dispatch records through `followUpOf` — nothing is stored (N7). The index is computed once per
 * `state.dispatches` array, so its outputs (and the record references it hands out) stay the same until a dispatch
 * write replaces the input; a gap or a cycle leaves the round out instead of guessing (L5 / L26). The card is display
 * only since R1: the previous-round panel and the wiring the pure parts cannot show live here too.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { lineageIndexOf, previousRoundPanelOf } from '../../client/cards/workerLineage.ts'
import type { DispatchDto } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'

const dispatch = (id: string, extra: Partial<DispatchDto> = {}): DispatchDto => ({
  id, roomId: 'r1', botId: 'b1', repo: '/repos/app', task: `task ${id}`, branch: 'bot-rooms/d1', worktreePath: '/repos/app/.wt/d1', baseCommit: 'abc000',
  state: 'failed', worker: {}, startedAt: 1, ...extra,
})

test('a chain of three rounds: roundOf counts from the root, prevOf hands out the previous record', () => {
  const d1 = dispatch('d1')
  const d2 = dispatch('d2', { followUpOf: 'd1', state: 'succeeded' })
  const d3 = dispatch('d3', { followUpOf: 'd2', state: 'running' })
  const index = lineageIndexOf([d3, d1, d2])
  assert.deepEqual(Object.fromEntries(index.roundOf), { d1: 1, d2: 2, d3: 3 })
  assert.equal(index.prevOf.get('d3'), d2, 'the very record reference, so memo(Message) holds')
  assert.equal(index.prevOf.get('d2'), d1)
  assert.ok(!index.prevOf.has('d1'), 'round 1 has no previous round')
})

test('two chains group apart', () => {
  const d1 = dispatch('d1')
  const d2 = dispatch('d2', { followUpOf: 'd1' })
  const e1 = dispatch('e1')
  const e2 = dispatch('e2', { followUpOf: 'e1' })
  const index = lineageIndexOf([d1, d2, e1, e2])
  assert.equal(index.prevOf.get('e2'), e1)
  assert.equal(index.roundOf.get('e2'), 2)
  assert.equal(index.roundOf.get('d2'), 2)
  assert.equal(index.prevOf.get('d2'), d1)
})

test('a missing ancestor (gap) leaves the round out — the card renders unnumbered — while the previous round stays readable', () => {
  const d3 = dispatch('d3', { followUpOf: 'd2' })
  const d4 = dispatch('d4', { followUpOf: 'd3' })
  const index = lineageIndexOf([d3, d4])
  assert.equal(index.roundOf.size, 0, 'no number without the root: the count would be too small')
  assert.equal(index.prevOf.get('d4'), d3, 'the immediate predecessor is there, the panel can still show it')
  assert.ok(!index.prevOf.has('d3'))
})

test('a cycle or a self-reference terminates and numbers nothing', () => {
  const a = dispatch('a', { followUpOf: 'b' })
  const b = dispatch('b', { followUpOf: 'a' })
  const cycle = lineageIndexOf([a, b])
  assert.equal(cycle.roundOf.size, 0)
  assert.equal(cycle.prevOf.get('a'), b)
  assert.equal(cycle.prevOf.get('b'), a)
  const self = lineageIndexOf([dispatch('s', { followUpOf: 's' })])
  assert.equal(self.roundOf.size, 0)
})

test('the depth bound is the host\'s: a chain of max + 1 rounds is still numbered, a deeper member is not', () => {
  const max = LIMITS.workerFollowUpRoundsMax
  const chain = (length: number): DispatchDto[] => Array.from({ length }, (_, at) => dispatch(`c${String(at)}`, at === 0 ? {} : { followUpOf: `c${String(at - 1)}` }))
  const atBound = lineageIndexOf(chain(max + 1))
  assert.equal(atBound.roundOf.get(`c${String(max)}`), max + 1, 'the host refuses it with the real number (FollowUpLimit), so the card shows it')
  const tooDeep = lineageIndexOf(chain(max + 2))
  assert.equal(tooDeep.roundOf.get(`c${String(max)}`), max + 1)
  assert.ok(!tooDeep.roundOf.has(`c${String(max + 1)}`), 'beyond what the host reads as a lineage, no round is shown')
  assert.equal(tooDeep.roundOf.size, max + 1)
})

test('unchanged input, unchanged output: the records are the input references, two passes agree, and an empty room has empty maps', () => {
  const d1 = dispatch('d1')
  const d2 = dispatch('d2', { followUpOf: 'd1' })
  const list = Object.freeze([d1, d2])
  const first = lineageIndexOf(list)
  const second = lineageIndexOf(list)
  assert.deepEqual([...first.roundOf], [...second.roundOf])
  assert.equal(second.prevOf.get('d2'), d1)
  const empty = lineageIndexOf([])
  assert.equal(empty.roundOf.size, 0)
  assert.equal(empty.prevOf.size, 0)
  assert.deepEqual(Object.keys(lineageIndexOf([])).sort(), ['prevOf', 'roundOf'], 'display only since R1: no tip map, nothing to revise')
})

test('previousRoundPanelOf: task, outcome as the worker-card state (succeeded reads 「完成」), the report bounded to itemTextMax, the branch', () => {
  const long = 'x'.repeat(LIMITS.itemTextMax + 50)
  const panel = previousRoundPanelOf(dispatch('d1', { task: '实现登录页', state: 'succeeded', reason: long }))
  assert.equal(panel.task, '实现登录页')
  assert.equal(panel.state, 'succeeded')
  assert.equal(panel.cardState, 'done', 'the label and badge reuse card.worker.<state>')
  assert.equal(panel.branch, 'bot-rooms/d1')
  assert.ok(panel.reason !== undefined && panel.reason.length <= LIMITS.itemTextMax, 'a report body never floods the card')
  assert.equal(panel.superseded, false)
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'failed', reason: 'boom' })).reason, 'boom')
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'unknown' })).reason, undefined, 'no reason → no line')
  assert.equal(previousRoundPanelOf(dispatch('d1', { reason: '' })).reason, undefined)
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'failed' })).cardState, 'failed')
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'unknown' })).cardState, 'unknown')
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'running' })).cardState, 'running')
})

test('a round cancelled by D4 is read by its prefix: 「已被本轮修订接替」, not as that worker\'s failure (分歧四)', () => {
  const panel = previousRoundPanelOf(dispatch('d1', { state: 'failed', reason: 'cancelled by the human: superseded by round 2' }))
  assert.equal(panel.superseded, true)
  assert.equal(panel.state, 'failed', 'the record is what it is; only the reading changes')
  assert.equal(previousRoundPanelOf(dispatch('d1', { state: 'failed', reason: 'cancelled by the human: enough' })).superseded, false, 'a human cancel is not a D4 cancel')
})

test('the worker card shows the round badge, the indent, the previous-round panel with its jump, and — since R1 — no revise box and no follow-up command; the stream indexes the lineage once per dispatches array', () => {
  const cards = readFileSync(new URL('../../client/cards/Cards.tsx', import.meta.url), 'utf8')
  // R1: the human entry is gone — a person quotes the card and @-mentions the bot; the card holds no control for it.
  assert.equal(cards.includes('dispatch.followUp'), false, 'no follow-up command is sent from the card')
  assert.equal(cards.includes('br-card__revise'), false, 'no revise box')
  assert.equal(cards.includes('data-bot-rooms-revise'), false, 'no revise hook')
  for (const key of ['card.reviseWorker', 'card.revisePlaceholder', 'card.reviseSubmit', 'card.reviseRunningHint', 'toast.followUpSent']) {
    assert.equal(cards.includes(key), false, `${key} is no longer rendered`)
  }
  assert.equal(cards.includes('canRevise'), false, 'the revise rule is gone with the box')
  assert.equal(cards.includes('tipOf'), false, 'nothing on the card needs the tip any more')
  assert.ok(cards.includes("'br-card br-card--worker br-card--round'"), 'a round after the first indents by a class (分歧六), never by a DOM move')
  assert.ok(cards.includes("props.t('card.roundLabel', { n: round })"), 'the badge 「第 N 轮 · 修订」 stays')
  assert.ok(cards.includes("data-bot-rooms-round={round}"))
  assert.ok(cards.includes('store.expandClearPost(props.post.roomId, prev.progressPostId)'), 'the jump unfolds the fold first (Y-14)')
  assert.ok(cards.includes("if (!(await scrollToPost(prev.progressPostId))) notify(props.t('stream.quoteMissing'), 'info')"), 'an unloaded previous card gets the existing toast')
  assert.ok(cards.includes("{prev.progressPostId === undefined ? null : ("), 'a previous round without a card: the panel stays, the link does not')
  // The disclosure toggle and its panel are related for assistive tech; the id is this card's own (a fork never shares a DOM id).
  assert.ok(cards.includes('aria-controls={prevPanelId}'), 'the 「上一轮」 toggle names the panel it opens')
  assert.ok(cards.includes('id={prevPanelId} data-bot-rooms-prev-panel={prev.id}'), 'the panel carries that id')
  assert.ok(cards.includes('const prevPanelId = dispatchId === undefined ? undefined : `br-prev-panel-${dispatchId}`'))
  assert.ok(cards.includes("{ type: 'dispatch.cancel', dispatchId, reason: 'cancelled from the worker card' }"), 'the card\'s own cancel command stays')
  assert.ok(!cards.includes('workerFollowUpRoundsMax'), 'the client does not know the configured cap (分歧十一)')
  const stream = readFileSync(new URL('../../client/stream/Stream.tsx', import.meta.url), 'utf8')
  assert.ok(stream.includes('const dispatches = useClientState((state) => state.dispatches)'))
  assert.ok(stream.includes('const lineage = useMemo(() => lineageIndexOf(dispatches), [dispatches])'), 'reference-stable until a dispatch write replaces the array')
  assert.ok(stream.includes('lineage={props.lineage}'), 'the same index reference reaches every worker card')
})
