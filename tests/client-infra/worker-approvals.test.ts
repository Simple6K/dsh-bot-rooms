/**
 * `client/cards/workerApprovals`: a worker's permission request is an approval-card post that names its
 * dispatch (`post.dispatchId`, the link the worker card already carries); it renders inside that dispatch's
 * progress card, in `seq` order, and is not a row of its own. A turn's approval card (no `dispatchId`) is
 * never grouped; a worker approval whose progress card is not loaded stays a top-level card.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWorkerApprovals } from '../../client/cards/workerApprovals.ts'
import type { PostDto } from '../../shared/protocol/dto.ts'

const post = (seq: number, extra: Partial<PostDto>): PostDto => ({
  id: `p${String(seq)}`, roomId: 'r1', seq, author: { kind: 'bot', botId: 'b1', name: 'B' }, kind: 'card', text: '', createdAt: seq, ...extra,
})
const worker = (seq: number, dispatchId: string): PostDto => post(seq, { dispatchId, card: { type: 'worker', state: 'running', task: 'do it' } })
const approval = (seq: number, dispatchId: string | undefined, callId = `c${String(seq)}`): PostDto =>
  post(seq, { dispatchId, card: { type: 'approval', state: 'pending', callId, toolName: 'Bash', reason: 'git commit' } })

test('an approval post with the dispatch id hangs on that dispatch\'s worker card, in seq order, and leaves the top level', () => {
  const w = worker(1, 'd1')
  const a1 = approval(2, 'd1')
  const a2 = approval(3, 'd1')
  const groups = groupWorkerApprovals([w, a1, a2])
  assert.deepEqual([...groups.approvalsOf.keys()], ['d1'])
  assert.deepEqual(groups.approvalsOf.get('d1'), [a1, a2])
  assert.deepEqual([...groups.nested], ['p2', 'p3'])
  assert.ok(!groups.nested.has('p1'), 'the worker card itself stays a row')
})

test('a turn\'s approval card (no dispatchId) is never grouped; a worker card without approvals is not listed', () => {
  const turnApproval = approval(2, undefined)
  const w = worker(1, 'd1')
  const groups = groupWorkerApprovals([w, turnApproval])
  assert.equal(groups.approvalsOf.size, 0)
  assert.equal(groups.nested.size, 0)
})

test('several dispatches group apart; a resolved card stays attached as the record of the decision', () => {
  const w1 = worker(1, 'd1')
  const w2 = worker(2, 'd2')
  const a1 = approval(3, 'd1')
  const a2 = post(4, { dispatchId: 'd2', card: { type: 'approval', state: 'allowed', callId: 'c4', toolName: 'Write', decision: 'allow' } })
  const groups = groupWorkerApprovals([w1, w2, a1, a2])
  assert.deepEqual(groups.approvalsOf.get('d1'), [a1])
  assert.deepEqual(groups.approvalsOf.get('d2'), [a2])
})

test('a worker approval whose progress card is not among the loaded posts stays a top-level card rather than vanish', () => {
  const orphan = approval(5, 'd9')
  const groups = groupWorkerApprovals([worker(1, 'd1'), orphan])
  assert.equal(groups.approvalsOf.size, 0)
  assert.equal(groups.nested.size, 0)
})

test('posts without a card or without a dispatch id are ignored; an empty list groups nothing', () => {
  const plain = post(1, { dispatchId: 'd1', kind: 'message', text: 'hi', card: undefined })
  const groups = groupWorkerApprovals([plain, worker(2, 'd1')])
  assert.equal(groups.approvalsOf.size, 0)
  assert.deepEqual([...groupWorkerApprovals([]).nested], [])
})
