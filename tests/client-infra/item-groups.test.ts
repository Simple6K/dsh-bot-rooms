import assert from 'node:assert/strict'
import test from 'node:test'
import { cancelActionOf, groupItemsBySource, itemCountIndexByPost } from '../../client/tabs/itemGroups.ts'
import type { ItemDto } from '../../shared/protocol/dto.ts'

const item = (id: string, updatedAt: number, sourcePostId?: string): ItemDto => ({
  id, roomId: 'r', ownerId: id, ownerName: id, title: 't', titleSource: 'first-line', sourcePostId,
  number: updatedAt, description: null, doneMeans: null, status: 'planned', links: [], events: [],
  lastEventId: 'e', version: 1, createdAt: 0, updatedAt,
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
