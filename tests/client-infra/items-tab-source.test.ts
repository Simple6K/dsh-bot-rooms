import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('items tab only offers cancellation and reuses the clear-aware stream jump', () => {
  const read = (file: string) => readFileSync(new URL('../../client/' + file, import.meta.url), 'utf8')
  const tab = read('tabs/ItemsTab.tsx')
  const actions = read('tabs/itemGroups.ts')
  assert.equal((actions.match(/type: 'item.transition'/gu) ?? []).length, 1)
  assert.doesNotMatch(tab + actions, /item\.create|force:/u)
  for (const part of ["case 'handoff'", 'cancelActionOf(item)', 'data-bot-rooms-item-source', 'data-bot-rooms-item-cancel',
    'buildGroupTree', 'data-bot-rooms-item-depth', 'data-bot-rooms-item-jump', 'data-bot-rooms-link-jump',
    'expandClearPost', 'scrollToPost', 'items.postNotLoaded', 'useMemo(() => groupItemsBySource(roomItems, posts), [roomItems, posts])']) {
    assert.ok(tab.includes(part), part)
  }
  const stream = read('stream/Stream.tsx')
  for (const part of ['?? NO_ITEMS', 'useMemo(() => itemCountIndexByPost(items), [items])', 'data-bot-rooms-post-items']) {
    assert.ok(stream.includes(part), part)
  }
})
