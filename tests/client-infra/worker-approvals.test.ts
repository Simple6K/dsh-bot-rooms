/**
 * `client/cards/workerApprovals`: a worker's permission request is an approval-card post that names its
 * dispatch (`post.dispatchId`, the link the worker card already carries); it renders inside that dispatch's
 * progress card, in `seq` order, and is not a row of its own. A turn's approval card (no `dispatchId`) is
 * never grouped; a worker approval whose progress card is not loaded stays a top-level card. Design 009: the
 * worker-failed receipt line (a system post with a `worker-failed` notice) nests the same way. Design 010: the rounds of a
 * follow-up lineage are never nested into one another — 「嵌套」 is a class on the round's own card — so each round keeps
 * grouping by its own dispatch id, inside and outside the fold region.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { groupWorkerApprovals } from '../../client/cards/workerApprovals.ts'
import { foldPosts } from '../../client/stream/fold.ts'
import type { PostDto, ReceiptDto } from '../../shared/protocol/dto.ts'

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
  assert.equal(groups.receiptOf.size, 0)
  assert.equal(groupWorkerApprovals([]).receiptOf.size, 0)
})

/**
 * Design 009 DW5 / WF9: the worker-failed receipt line (a system post whose `notice` names the dispatch) nests
 * into that dispatch's progress card like an approval; the stream hands it to `WorkerCard` as `receiptOf`.
 */
const receiptLine = (seq: number, dispatchId: string, state: ReceiptDto['state'] = 'notified'): PostDto =>
  post(seq, { dispatchId, kind: 'system', author: { kind: 'system' }, text: `派工「do it」失败：boom`, card: undefined, notice: { kind: 'worker-failed', dispatchId, receipt: { botName: 'B', state } } })

test('a worker-failed system post of the dispatch hangs on its worker card as the receipt line, and leaves the top level', () => {
  const w = worker(1, 'd1')
  const line = receiptLine(2, 'd1')
  const ask = approval(3, 'd1')
  const groups = groupWorkerApprovals([w, line, ask])
  assert.equal(groups.receiptOf.get('d1'), line, 'the very post reference, so memo(Message) holds')
  assert.deepEqual(groups.approvalsOf.get('d1'), [ask], 'approvals and the receipt line group apart')
  assert.deepEqual([...groups.nested].sort(), ['p2', 'p3'])
  assert.ok(!groups.nested.has('p1'), 'the worker card itself stays a row')
  assert.deepEqual([...groups.receiptOf.keys()], ['d1'])
})

test('a receipt line whose worker card is not among the loaded posts stays a top-level system row (WF21: a dispatch without a card)', () => {
  const orphan = receiptLine(5, 'd9')
  const groups = groupWorkerApprovals([worker(1, 'd1'), orphan])
  assert.equal(groups.receiptOf.size, 0)
  assert.equal(groups.nested.size, 0)
  // Another dispatch's card does not adopt it.
  const other = groupWorkerApprovals([worker(1, 'd1'), receiptLine(2, 'd2')])
  assert.equal(other.receiptOf.size, 0)
  assert.equal(other.nested.size, 0)
})

test('two receipt lines of one dispatch (WF9): the larger seq nests, the older one stays a row', () => {
  const first = receiptLine(2, 'd1')
  const second = receiptLine(3, 'd1', 'failed')
  const groups = groupWorkerApprovals([worker(1, 'd1'), first, second])
  assert.equal(groups.receiptOf.get('d1'), second)
  assert.deepEqual([...groups.nested], ['p3'])
  // Order of the input does not decide: the seq does.
  assert.equal(groupWorkerApprovals([second, worker(1, 'd1'), first]).receiptOf.get('d1'), second)
})

test('a system post without a worker-failed notice is never a receipt line, even with a dispatchId', () => {
  const plain = post(2, { dispatchId: 'd1', kind: 'system', author: { kind: 'system' }, text: '已交接给 B', card: undefined })
  const groups = groupWorkerApprovals([worker(1, 'd1'), plain])
  assert.equal(groups.receiptOf.size, 0)
  assert.equal(groups.nested.size, 0)
})

test('the stream groups over `fold.visible` inside one useMemo and hands the receipt to WorkerCard: unchanged input, unchanged groups', () => {
  const source = readFileSync(new URL('../../client/stream/Stream.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('const groups = useMemo(() => groupWorkerApprovals(fold.visible), [fold.visible])'))
  assert.ok(source.includes('const receipt = dispatchId === undefined ? undefined : groups.receiptOf.get(dispatchId)'))
  assert.ok(source.includes('<WorkerCard post={post} approvals={props.approvals} receipt={props.receipt} lineage={props.lineage} t={t} />'))
})

/**
 * Design 010 (分歧六): 「嵌套」 of follow-up rounds is visual (a class on the round's card), never a DOM move — every round
 * stays a top-level row with its own approvals and receipt line, grouped by its own dispatch id, and the grouping keeps
 * handing out the input references.
 */
test('two rounds of one lineage are two top-level rows: each keeps its own approvals and receipt by its own dispatch id, as the input references', () => {
  const round1 = worker(1, 'd1')
  const round2 = worker(2, 'd2')
  const ask1 = approval(3, 'd1')
  const ask2 = approval(4, 'd2')
  const receipt1 = receiptLine(5, 'd1', 'failed')
  const groups = groupWorkerApprovals([round1, round2, ask1, ask2, receipt1])
  assert.ok(!groups.nested.has('p1') && !groups.nested.has('p2'), 'no round is nested into another round')
  assert.deepEqual(groups.approvalsOf.get('d1'), [ask1])
  assert.equal(groups.approvalsOf.get('d1')?.[0], ask1, 'the input reference, so memo(Message) holds')
  assert.deepEqual(groups.approvalsOf.get('d2'), [ask2])
  assert.equal(groups.receiptOf.get('d1'), receipt1)
  assert.ok(!groups.receiptOf.has('d2'), 'the D4-cancelled round got no receipt (design 010 N4): nothing to nest')
  assert.deepEqual([...groups.nested].sort(), ['p3', 'p4', 'p5'])
})

test('the fold region keeps the rounds apart: a round in the region takes its approvals with it, the round after the clear point keeps its own', () => {
  const round1 = worker(1, 'd1')
  const ask1 = approval(2, 'd1')
  const round2 = worker(3, 'd2')
  const ask2 = approval(4, 'd2')
  const result = foldPosts([round1, ask1, round2, ask2], { seq: 2 }, false)
  assert.deepEqual(result.visible.map((entry) => entry.seq), [3, 4], 'round 1 and its approval fold together; round 2 stays')
  const folded = groupWorkerApprovals(result.visible)
  assert.deepEqual([...folded.nested], ['p4'], 'round 1 is not rendered, so nothing of d1 is nested; round 2\'s approval hangs on round 2')
  assert.equal(folded.approvalsOf.get('d2')?.[0], ask2)
  assert.ok(!folded.approvalsOf.has('d1'))
  const expanded = foldPosts([round1, ask1, round2, ask2], { seq: 2 }, true)
  assert.deepEqual([...groupWorkerApprovals(expanded.visible).nested].sort(), ['p2', 'p4'])
})
