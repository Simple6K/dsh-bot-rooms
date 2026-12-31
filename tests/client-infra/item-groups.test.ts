import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildGroupTree, cancelActionOf, groupItemsBySource, groupSummaryOf, itemCountIndexByPost,
  resolveDispatchJump, resolveHandoffJump, resolveItemJump,
} from '../../client/tabs/itemGroups.ts'
import type { ItemDto, PostDto } from '../../shared/protocol/dto.ts'

const item = (id: string, updatedAt: number, sourcePostId?: string, extra: Partial<ItemDto> = {}): ItemDto => ({
  id, roomId: 'r', ownerId: id, ownerName: id, title: 't', titleSource: 'first-line', sourcePostId,
  number: updatedAt, description: null, doneMeans: null, status: 'planned', links: [], events: [],
  lastEventId: 'e', version: 1, createdAt: 0, updatedAt, ...extra,
})

test('groups by descending source sequence, unloaded sources last and manual items by update time', () => {
  const items = [item('a', 1, 'p'), item('b', 2), item('c', 3, 'old'), item('d', 4, 'q'), item('e', 5, 'p'), item('f', 6)]
  const groups = groupItemsBySource(items, [{ id: 'p', seq: 2 }, { id: 'q', seq: 3 }])
  assert.deepEqual(groups.map(g => [g.seq, g.items.map(i => i.id)]), [
    [3, ['d']], [2, ['a','e']], [undefined, ['c']], [undefined, ['f']], [undefined, ['b']],
  ])
  assert.equal(itemCountIndexByPost(items), itemCountIndexByPost(items))
  assert.deepEqual([...itemCountIndexByPost(items)], [['p',2], ['old',1], ['q',1]])
})

test('only open automatic items permit cancellation, always without force', () => {
  const auto = item('a', 1, 'p')
  for (const status of ['planned','working','waiting','needs_you'] as const) {
    assert.deepEqual(cancelActionOf({ ...auto, status }), { type: 'item.transition', itemId: 'a', to: 'canceled' })
  }
  for (const status of ['done','canceled'] as const) assert.equal(cancelActionOf({ ...auto, status }), undefined)
  for (const titleSource of ['first-line','model',undefined] as const) {
    assert.equal(cancelActionOf({ ...item('b', 2), titleSource }), undefined)
  }
})

test('buildGroupTree derives multi-level handoff hierarchy, sameTitleAsParent, and cycle safety; groupSummaryOf computes clean title and progress', () => {
  const root = item('a', 1, 'p', {
    ownerId: 'botA', ownerName: 'Alice', title: '@Alice 写冬雪诗', status: 'done',
    events: [{ id: 'e1', kind: 'made', actor: { kind: 'human' }, data: {}, at: 1, mail: null }],
  })
  const childB = item('b', 2, 'p', {
    ownerId: 'botB', ownerName: 'Bob', title: '写冬雪诗', status: 'done',
    events: [{ id: 'e2', kind: 'made', actor: { kind: 'bot', botId: 'botA' }, data: {}, at: 2, mail: null }],
  })
  const childC = item('c', 3, 'p', {
    ownerId: 'botC', ownerName: 'Carol', title: '校对平仄', status: 'working',
    events: [{ id: 'e3', kind: 'made', actor: { kind: 'bot', botId: 'botB' }, data: {}, at: 3, mail: null }],
  })
  const tree = buildGroupTree([childC, root, childB])
  assert.deepEqual(tree.map(n => ({ id: n.item.id, depth: n.depth, from: n.fromBotId, same: n.sameTitleAsParent })), [
    { id: 'a', depth: 0, from: undefined, same: false },
    { id: 'b', depth: 1, from: 'botA', same: true },
    { id: 'c', depth: 2, from: 'botB', same: false },
  ])
  assert.deepEqual(groupSummaryOf({ sourcePostId: 'p', seq: 1, items: [root, childB, childC] }), {
    title: '写冬雪诗', done: 2, canceled: 0, total: 3, allClosed: false,
  })
  // Disconnected cycle between two bot-made items never loops and falls back to depth 0.
  const cyc1 = item('x', 1, 'p', { ownerId: 'bx', events: [{ id: 'e', kind: 'made', actor: { kind: 'bot', botId: 'by' }, data: {}, at: 1, mail: null }] })
  const cyc2 = item('y', 2, 'p', { ownerId: 'by', events: [{ id: 'e', kind: 'made', actor: { kind: 'bot', botId: 'bx' }, data: {}, at: 2, mail: null }] })
  assert.equal(buildGroupTree([cyc1, cyc2]).length, 2)
})

test('resolveItemJump, resolveHandoffJump, and resolveDispatchJump pick exact target posts with clean fallbacks', () => {
  const posts: Pick<PostDto, 'id' | 'seq' | 'kind' | 'author' | 'turnOpId' | 'dispatchId'>[] = [
    { id: 'p1', seq: 1, kind: 'message', author: { kind: 'human' } },
    { id: 'p2', seq: 2, kind: 'message', author: { kind: 'bot', botId: 'botA', name: 'Alice' }, turnOpId: 'turn:p1:botA' },
    { id: 'p3', seq: 3, kind: 'system', author: { kind: 'system' }, turnOpId: 'turn:mail:turn:p1:botA:botB' },
    { id: 'p4', seq: 4, kind: 'message', author: { kind: 'bot', botId: 'botB', name: 'Bob' }, turnOpId: 'turn:mail:turn:p1:botA:botB' },
    { id: 'p5', seq: 5, kind: 'card', author: { kind: 'bot', botId: 'botB', name: 'Bob' }, dispatchId: 'disp_1' },
  ]
  const aliceItem = item('a', 1, 'p1', { ownerId: 'botA', events: [{ id: 'e1', kind: 'made', actor: { kind: 'human' }, data: {}, at: 1, mail: null }] })
  const bobItem = item('b', 2, 'p1', {
    ownerId: 'botB',
    events: [
      { id: 'e2', kind: 'made', actor: { kind: 'bot', botId: 'botA' }, data: {}, at: 2, mail: null },
      { id: 'e3', kind: 'status', actor: { kind: 'system' }, data: { to: 'done', turnOpId: 'turn:mail:turn:p1:botA:botB' }, at: 3, mail: null },
    ],
  })
  assert.deepEqual(resolveItemJump(aliceItem, posts), { postId: 'p2', seq: 2, kind: 'reply' })
  assert.deepEqual(resolveItemJump(bobItem, posts), { postId: 'p4', seq: 4, kind: 'reply' })
  assert.deepEqual(resolveItemJump(aliceItem, [posts[0]!]), { postId: 'p1', seq: 1, kind: 'source' })
  // Cascaded closure carrying another bot's turnOpId must still jump to this item's own bot reply (#4), not Alice's (#2).
  const cascadedBob = item('b2', 3, 'p1', {
    ownerId: 'botB',
    events: [
      ...bobItem.events,
      { id: 'e4', kind: 'status', actor: { kind: 'system' }, data: { to: 'done', turnOpId: 'turn:p1:botA', reason: 'handoff-completed' }, at: 4, mail: null },
    ],
  })
  assert.deepEqual(resolveItemJump(cascadedBob, posts), { postId: 'p4', seq: 4, kind: 'reply' })

  const link = { type: 'handoff' as const, ref: 'turn:p1:botA:botB', toBotId: 'botB' }
  assert.deepEqual(resolveHandoffJump(link, posts), { postId: 'p4', seq: 4, kind: 'targetReply' })
  assert.deepEqual(resolveHandoffJump(link, posts.slice(0, 3)), { postId: 'p3', seq: 3, kind: 'notice' })
  assert.deepEqual(resolveHandoffJump(link, posts.slice(0, 2)), { postId: 'p2', seq: 2, kind: 'sourceReply' })
  assert.deepEqual(resolveDispatchJump('disp_1', posts), { postId: 'p5', seq: 5, kind: 'dispatch' })
})
