import assert from 'node:assert/strict'
import test from 'node:test'
import { BINDING_DEPTH_MAX, boundItemOf, distinctBindingOf, type BindingReads, type TurnTrigger } from '../../shared/domain/index.ts'

const roomId = 'r'
function turn(operationId: string, trigger: TurnTrigger, botId = 'a') { return { operationId, trigger, botId, roomId } }
const root = turn('0', { kind: 'post', postId: 'p', roomId })
const other = turn('other', { kind: 'post', postId: 'q', roomId })
const hop = (n: number, botId = 'b') => turn(String(n), n % 2
  ? { kind: 'handoff', mailId: String(n - 1), fromPostId: 'from', roomId }
  : { kind: 'handoff_result', mailId: String(n - 1), roomId }, botId)
const chain = new Map<string, ReturnType<typeof turn>>([['0', root], ['other', other]])
for (let n = 1; n <= BINDING_DEPTH_MAX + 1; n++) chain.set(String(n), hop(n))
const reads: BindingReads = {
  turnOf: id => chain.get(id),
  itemsOfRoom: () => [
    { id: 'b1', ownerId: 'b', sourcePostId: 'p' },
    { id: 'a1', ownerId: 'a', sourcePostId: 'p' },
    { id: 'a2', ownerId: 'a', sourcePostId: 'q' },
  ],
  itemIdOfEvent: () => 'a2',
  mailOf: id => ({ srcTurnOpId: id }),
}
const match = (itemId: string) => ({ kind: 'item', itemId })
const none = (reason: string) => ({ kind: 'none', reason })
test('binding stays with the initial owner through deep hand-offs (up to BINDING_DEPTH_MAX) and handoff_failed receipts', () => {
  assert.equal(BINDING_DEPTH_MAX, 64)
  assert.deepEqual(boundItemOf(root, reads), match('a1'))
  for (const n of [1, 2, 3, 10, BINDING_DEPTH_MAX]) assert.deepEqual(boundItemOf(hop(n), reads), match('b1'))
  assert.deepEqual(boundItemOf(hop(BINDING_DEPTH_MAX + 1), reads), none('depth'))
  assert.deepEqual(boundItemOf(hop(4), reads, 0, 3), none('depth'))
  const failedReceipt = turn('fail-1', { kind: 'handoff_failed', mailId: '0', targetName: 'B', outcome: 'failed', error: 'boom', attempts: 1, settledAt: 1, roomId }, 'a')
  assert.deepEqual(boundItemOf(failedReceipt, reads), match('a1'))
  assert.deepEqual(boundItemOf(hop(2), { ...reads, mailOf: () => undefined }), none('no-source'))
  assert.deepEqual(boundItemOf(hop(2), { ...reads, turnOf: () => hop(2) }), none('cycle'))
  assert.deepEqual(boundItemOf(hop(1), { ...reads, turnOf: () => ({ ...root, roomId: 'x' }) }), none('no-source'))
  const wake = turn('w', { kind: 'wake', eventId: 'e', roomId })
  assert.deepEqual(boundItemOf(wake, reads), match('a2'))
  assert.deepEqual(boundItemOf({ ...wake, botId: 'b' }, reads), none('not-owner'))
})
test('distinct bindings count items, including duplicate rows, not turn lines', () => {
  const ambiguous = { kind: 'ambiguous', itemIds: ['a1', 'a2'] }
  const unboundTurn = turn('6', { kind: 'post', postId: 'missing', roomId })
  assert.deepEqual(distinctBindingOf([root, root], reads), match('a1'))
  assert.deepEqual(distinctBindingOf([root, other], reads), ambiguous)
  assert.deepEqual(distinctBindingOf([root, unboundTurn], reads), none('no-item'))
  assert.deepEqual(distinctBindingOf([unboundTurn, root], reads), none('no-item'))
  assert.deepEqual(distinctBindingOf([root, other, unboundTurn], reads), ambiguous)
  assert.deepEqual(distinctBindingOf([root], { ...reads, itemsOfRoom: () => [] }), none('no-item'))
  assert.deepEqual(boundItemOf(root, { ...reads, itemsOfRoom: r => reads.itemsOfRoom(r).map(i => ({ ...i, sourcePostId: 'p' })) }), ambiguous)
})
