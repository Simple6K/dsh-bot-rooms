/**
 * `client/stream/fold`: the design 004 fold is pure view state (N5) — the loaded posts at or below the room's
 * clear point are hidden until unfolded, counted as `clearPoint.seq` worth of posts by the row (not by what
 * is loaded), and the cards among them still waiting for a person are listed — a worker approval whose
 * progress card is in the region included; a clear point older than the loaded window folds nothing (F16)
 * and the list comes back as the same reference.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupWorkerApprovals } from '../../client/cards/workerApprovals.ts'
import { foldPosts, isWaitingCard } from '../../client/stream/fold.ts'
import type { PostDto } from '../../shared/protocol/dto.ts'

const post = (seq: number, extra: Partial<PostDto> = {}): PostDto => ({
  id: `p${String(seq)}`, roomId: 'r1', seq, author: { kind: 'human' }, kind: 'message', text: `t${String(seq)}`, createdAt: seq, ...extra,
})
const card = (seq: number, extra: Partial<PostDto>['card']): PostDto => post(seq, { kind: 'card', text: '', card: extra })
const approval = (seq: number, state: 'pending' | 'allowed' | 'cancelled' = 'pending'): PostDto =>
  card(seq, { type: 'approval', state, callId: `c${String(seq)}`, toolName: 'Bash' })
const question = (seq: number, state: 'open' | 'answered' = 'open'): PostDto =>
  card(seq, { type: 'question', state, title: 'Q', callId: `q${String(seq)}`, questions: [{ prompt: 'Where?', options: ['a', 'b'] }] })

const loaded = (): PostDto[] => [post(1), post(2), post(3), post(4)]

test('folded: the posts at or below the clear point leave `visible`; `folded` lists them in seq order', () => {
  const posts = loaded()
  const result = foldPosts(posts, { seq: 2 }, false)
  assert.deepEqual(result.visible.map((entry) => entry.seq), [3, 4])
  assert.deepEqual(result.folded.map((entry) => entry.seq), [1, 2], 'the loaded part of the fold region')
  assert.deepEqual(result.pending, [], 'no card waits')
})

test('expanded: every post renders again, as the same list reference (no churn for a useMemo over it)', () => {
  const posts = loaded()
  const result = foldPosts(posts, { seq: 2 }, true)
  assert.equal(result.visible, posts)
  assert.deepEqual(result.folded.map((entry) => entry.seq), [1, 2], 'the region is still described (the row decides whether to show)')
  assert.notEqual(foldPosts(posts, { seq: 2 }, false).visible, posts, 'folded: a new list without the old posts')
})

test('pending: approval `pending` / question `open` cards in the fold region are listed; resolved ones and cards after the clear point are not', () => {
  const posts = [post(1), approval(2), approval(3, 'allowed'), question(4), question(5, 'answered'), post(6), approval(7)]
  const result = foldPosts(posts, { seq: 6 }, false)
  assert.deepEqual(result.pending.map((entry) => entry.seq), [2, 4])
  assert.deepEqual(result.visible.map((entry) => entry.seq), [7])
  assert.equal(foldPosts(posts, { seq: 6 }, true).pending.length, 2, 'the region\'s own waiting cards do not depend on `expanded`')
  assert.equal(foldPosts(posts, { seq: 1 }, false).pending.length, 0)
  assert.equal(isWaitingCard(post(1)), false)
  assert.equal(isWaitingCard(question(9)), true)
})

test('no clear point: nothing folds and the input comes back as is', () => {
  const posts = loaded()
  const result = foldPosts(posts, undefined, false)
  assert.equal(result.visible, posts)
  assert.deepEqual(result.folded, [])
  assert.deepEqual(result.pending, [])
  assert.equal(foldPosts(posts, undefined, true).visible, posts, 'an `expanded` flag without a clear point changes nothing')
})

test('a clear point older than the loaded window folds nothing (F16): no divider, `visible` is the input, the older-page button stays', () => {
  const posts = [801, 802, 803, 804].map((seq) => post(seq))
  const result = foldPosts(posts, { seq: 100 }, false)
  assert.equal(result.visible, posts)
  assert.deepEqual(result.folded, [], 'N is clearPoint.seq (100), not the loaded count — the fold row\'s business; nothing is hidden here')
  assert.deepEqual(result.pending, [])
  // The older page is paged in: its pre-clear posts form the region and the divider is drawn from then on.
  const paged = foldPosts([post(99), post(100), post(101), ...posts], { seq: 100 }, false)
  assert.deepEqual(paged.folded.map((entry) => entry.seq), [99, 100], 'the loaded part of the region (less than N: the row notes more loading is needed)')
  assert.deepEqual(paged.visible.map((entry) => entry.seq), [101, 801, 802, 803, 804])
  // The other side of F16: a room cleared just now, nothing new yet — the whole loaded tail is the region.
  const fresh = foldPosts(posts, { seq: 804 }, false)
  assert.deepEqual(fresh.visible, [])
  assert.equal(fresh.folded.length, 4)
})

test('worker approvals (design 004 §4.5 「worker 审批嵌套」): a progress card in the fold region takes its approvals with it; both count in M', () => {
  const worker = (seq: number): PostDto => post(seq, { kind: 'card', text: '', dispatchId: 'd1', card: { type: 'worker', state: 'running', task: 'do it' } })
  const workerApproval = (seq: number): PostDto => post(seq, { kind: 'card', text: '', dispatchId: 'd1', card: { type: 'approval', state: 'pending', callId: `w${String(seq)}`, toolName: 'Bash' } })
  const posts = [worker(1), workerApproval(2), post(3)]
  const result = foldPosts(posts, { seq: 2 }, false)
  assert.deepEqual(result.visible.map((entry) => entry.seq), [3], 'the worker card and its approval are both in the region')
  assert.deepEqual(result.pending.map((entry) => entry.seq), [2], 'the folded approval counts in M')
  const groups = groupWorkerApprovals(result.visible)
  assert.equal(groups.nested.size, 0, 'nothing of the dispatch is rendered, nothing is nested')
  // Unfolded the approval hangs on its worker card again (`groupWorkerApprovals(visible)`); as a card of the region it stays listed.
  const expanded = foldPosts(posts, { seq: 2 }, true)
  assert.deepEqual(expanded.pending.map((entry) => entry.seq), [2], 'the region\'s own cards do not depend on `expanded`')
  assert.deepEqual(groupWorkerApprovals(expanded.visible).nested, new Set(['p2']))
})

test('a progress card in the fold region with its approval after the clear point (S6): the approval stays visible as a top-level card (not nested) and counts in M while folded', () => {
  const worker = post(1, { kind: 'card', text: '', dispatchId: 'd1', card: { type: 'worker', state: 'running', task: 'do it' } })
  const approval = post(2, { kind: 'card', text: '', dispatchId: 'd1', card: { type: 'approval', state: 'pending', callId: 'w2', toolName: 'Bash' } })
  const resolved = post(3, { kind: 'card', text: '', dispatchId: 'd1', card: { type: 'approval', state: 'allowed', callId: 'w3', toolName: 'Write' } })
  const posts = [worker, approval, resolved, post(4)]
  const result = foldPosts(posts, { seq: 1 }, false)
  assert.deepEqual(result.visible.map((entry) => entry.seq), [2, 3, 4])
  assert.deepEqual([...groupWorkerApprovals(result.visible).nested], [], 'the progress card is folded: the approval resurfaces as a row of its own')
  assert.deepEqual(result.pending.map((entry) => entry.seq), [2], 'the orphaned pending approval counts in M; the resolved one does not')
  // Unfolded: nested again, visible, out of M.
  const expanded = foldPosts(posts, { seq: 1 }, true)
  assert.deepEqual(expanded.pending, [])
  assert.deepEqual([...groupWorkerApprovals(expanded.visible).nested], ['p2', 'p3'])
  // A worker card of another dispatch, or an approval without the dispatch link, does not count.
  const other = post(5, { kind: 'card', text: '', dispatchId: 'd2', card: { type: 'approval', state: 'pending', callId: 'w5', toolName: 'Bash' } })
  const turnApproval = post(6, { kind: 'card', text: '', card: { type: 'approval', state: 'pending', callId: 'w6', toolName: 'Bash' } })
  const mixed = foldPosts([worker, other, turnApproval, post(7)], { seq: 1 }, false)
  assert.deepEqual(mixed.pending, [], 'no folded worker card of d2; a turn approval after the point is an ordinary visible card')
})

test('an empty room and a clear point of 0 (cleared while empty) fold nothing', () => {
  assert.equal(foldPosts([], { seq: 0 }, false).visible.length, 0)
  assert.deepEqual(foldPosts([], { seq: 3 }, false).folded, [])
  assert.equal(foldPosts(loaded(), { seq: 0 }, false).visible.length, 4)
})
