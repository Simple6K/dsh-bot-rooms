import assert from 'node:assert/strict'
import test from 'node:test'
import { boundItemOf, distinctBindingOf, type BindingReads, type TurnTrigger } from '../../shared/domain/index.ts'

const roomId = 'r'
function turn(operationId: string, trigger: TurnTrigger, botId = 'a') { return { operationId, trigger, botId, roomId } }
const root = turn('0', { kind: 'post', postId: 'p', roomId })
const other = turn('5', { kind: 'post', postId: 'q', roomId })
const hop = (n: number) => turn(String(n), n % 2
  ? { kind: 'handoff', mailId: String(n - 1), fromPostId: 'from', roomId }
  : { kind: 'handoff_result', mailId: String(n - 1), roomId }, 'b')
const reads: BindingReads = {
  turnOf: id => [root, hop(1), hop(2), hop(3)].find(x => x.operationId === id),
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
test('binding stays with the initial owner through at most three hand-offs', () => {
  assert.deepEqual(boundItemOf(root, reads), match('a1'))
  for (const n of [1, 2, 3]) assert.deepEqual(boundItemOf(hop(n), reads), match('b1'))
  assert.deepEqual(boundItemOf(hop(4), reads), none('depth'))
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
