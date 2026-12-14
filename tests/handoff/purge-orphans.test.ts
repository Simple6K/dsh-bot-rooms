/**
 * Design 002 S3 for `host/handoff` through the composition root: `purgeOrphans` deletes the mails of
 * every room outside the set (so `recover` never re-posts a handoff into a room that is gone) and
 * leaves the mails of the set's rooms alone; the count says how many went.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { mailKey } from '../../host/handoff/index.ts'
import { createAppHarness, commandId, waitFor, type AppHarness } from '../helpers/app-harness.ts'

/** A room with Alice and Bob where Alice's reply @-names Bob: one handoff mail in `mails`. */
async function handoffIn(h: AppHarness, suffix: string): Promise<{ readonly roomId: string; readonly bob: string }> {
  const { facade } = h.app()
  const alice = await facade.bots.create({ name: `Alice ${suffix}` })
  const bob = await facade.bots.create({ name: `Bob ${suffix}` })
  const room = await facade.rooms.create({ name: `handoff-${suffix}`, memberIds: [alice.id, bob.id], replyMode: 'mentions' })
  h.backend.script = (botId) => (botId === alice.id ? `sure, @Bob ${suffix} can you take this?` : 'bob here')
  await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `@Alice ${suffix} please`, commandId: commandId() })
  await waitFor(() => facade.turns.list(room.id), (turns) => turns.length >= 2 && turns.every((turn) => turn.state === 'done'), `handoff ${suffix} done`)
  return { roomId: room.id, bob: bob.id }
}

describe('handoff removal (design 002 S3)', () => {
  it('purgeOrphans deletes only the mails of rooms outside the set; a kept mail still answers and recover has nothing to re-post', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const a = await handoffIn(h, 'A')
      const b = await handoffIn(h, 'B')
      const mailA = h.app().storage.mails.list().find((mail) => mail.roomId === a.roomId)!
      const mailB = h.app().storage.mails.list().find((mail) => mail.roomId === b.roomId)!
      assert.equal(h.app().storage.mails.list().length, 2)

      assert.equal(await h.app().handoff.purgeOrphans(new Set([b.roomId])), 1)
      assert.equal(h.app().storage.mails.get(mailKey(mailA.id)), undefined)
      assert.equal(h.app().handoff.infoOf(mailA.id), undefined)
      await assert.rejects(facade.handoff.reply(b.bob, mailA.id, true), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotAddressee')
      assert.equal(h.app().handoff.infoOf(mailB.id)?.type, 'handoff', 'a room in the set keeps its mails')
      assert.equal(await h.app().handoff.purgeOrphans(new Set([a.roomId, b.roomId])), 0, 'nothing outside the set')
      // The kept mail still takes the target's answer.
      await facade.handoff.reply(b.bob, mailB.id, true)
      assert.equal(await h.app().handoff.purgeOrphans(new Set()), 1, 'the empty set orphans everything')
      assert.equal(h.app().storage.mails.list().length, 0)
      assert.equal(await h.app().handoff.recover(), 0, 'nothing left to re-post')
    } finally {
      await h.cleanup()
    }
  })
})
