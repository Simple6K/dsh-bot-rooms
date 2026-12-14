/**
 * Design 002 S3 for `host/items` through the composition root: `purgeOrphans` deletes the items of
 * every room outside the set — with their events, so the mail pump has nothing left to wake — and
 * leaves the items of the set's rooms alone; the count says how many went.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createAppHarness, type AppHarness } from '../helpers/app-harness.ts'

const human = { kind: 'human' as const }

async function setup(h: AppHarness) {
  const { facade } = h.app()
  const alice = await facade.bots.create({ name: 'Alice' })
  const bob = await facade.bots.create({ name: 'Bob' })
  const roomA = await facade.rooms.create({ name: 'items-a', memberIds: [alice.id], replyMode: 'mentions' })
  const roomB = await facade.rooms.create({ name: 'items-b', memberIds: [bob.id], replyMode: 'mentions' })
  return { alice, bob, roomA, roomB }
}

describe('items removal (design 002 S3)', () => {
  it('purgeOrphans deletes only the items of rooms outside the set; the pump no longer wakes anyone for them', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, roomA, roomB } = await setup(h)
      h.backend.script = () => 'on it'
      // A human-created item owes its owner a wake; the pump runs on the kick, so both wakes land first.
      const a1 = await facade.items.create({ roomId: roomA.id, ownerBotId: alice.id, title: 'Orphan one', actor: human })
      const a2 = await facade.items.create({ roomId: roomA.id, ownerBotId: alice.id, title: 'Orphan two', actor: human })
      const b1 = await facade.items.create({ roomId: roomB.id, ownerBotId: bob.id, title: 'Kept', actor: human })
      await h.app().items.pumpOnce()
      assert.equal(facade.items.list(roomA.id).length, 2)
      assert.equal(facade.items.list(roomB.id).length, 1)

      assert.equal(await h.app().items.purgeOrphans(new Set([roomB.id])), 2)
      assert.equal(facade.items.get(a1.id), undefined)
      assert.equal(facade.items.get(a2.id), undefined)
      assert.equal(facade.items.list(roomA.id).length, 0)
      assert.equal(h.app().storage.items.get(a1.id), undefined, 'the record is gone, not just hidden')
      assert.equal(facade.items.get(b1.id)?.title, 'Kept', 'a room in the set keeps its items')
      assert.deepEqual(facade.items.events(b1.id).map((event) => event.kind), ['made'])
      assert.equal(h.app().items.wakeInfo(facade.items.events(b1.id)[0]!.id)?.itemId, b1.id)
      await assert.rejects(facade.items.transition(a1.id, 'working', human), (error: unknown) => error instanceof BotRoomsError && error.code === 'ItemNotFound')
      assert.equal(await h.app().items.purgeOrphans(new Set([roomA.id, roomB.id])), 0, 'nothing outside the set')
      assert.equal(await h.app().items.purgeOrphans(new Set()), 1, 'the empty set orphans everything')
      assert.equal(facade.items.list().length, 0)
      assert.equal(await h.app().items.pumpOnce(), 0, 'nothing left to post')
    } finally {
      await h.cleanup()
    }
  })
})
