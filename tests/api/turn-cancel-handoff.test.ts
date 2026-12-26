/**
 * #27, the hand-off half: a target's turn stopped by hand carries design 009's receipt on its failure post
 * (`turn-cancelled`, the asker named) and the asker gets its receipt turn — the path the issue said the UI could
 * not reach. Cancelling right as the target's delivery starts is the window of the race `DECISIONS.md` AA-3 fixed
 * (under CPU load this very case stalled before the fix); the deterministic interleavings are in `turn-cancel.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

describe('#27 turn.cancel of a hand-off turn', () => {
  it('the failure post carries the turn-cancelled receipt naming the asker, and the asker gets its receipt turn', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const alice = await app.facade.bots.create({ name: 'Alice' })
      const bob = await app.facade.bots.create({ name: 'Bob' })
      const room = await app.facade.rooms.create({ name: 'stop-handoff', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
      const gate = new Promise<void>(() => undefined)
      h.backend.script = async (botId, input) => {
        if (botId === bob.id && input.trigger.kind === 'handoff') return gate.then(() => 'late')
        return botId === alice.id && input.trigger.kind === 'post' ? 'sure, @Bob can you take this?' : 'noted, thanks'
      }
      await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const bobs = await waitFor(() => app.turns.slotOf(bob.id, room.id), (operationId) => operationId !== undefined, 'Bob running the hand-off')
      assert.ok(bobs !== undefined)
      const service = createApiService({ app, atSeq: () => 0, epoch: () => 'e' })
      assert.equal((await service.dispatch({ commandId: commandId(), type: 'turn.cancel', operationId: bobs })).type, 'void')
      // Wait on host memory, not on the post store: the receipt path is a chain of storage writes, and a 5 ms poll of
      // `posts.page` through the storage double starves it (the real client reads pushed events, not polled files).
      await waitFor(
        () => app.turns.list().find((turn) => turn.botId === alice.id && turn.trigger.kind === 'handoff_failed')?.state,
        (state) => state === 'done', 'Alice\'s receipt turn', 20_000,
      )
      // The receipt post precedes the asker's turn; the asker's reply post follows its `done` by one write.
      const posts = await waitFor(
        async () => (await app.facade.posts.page(room.id)).filter((post) => post.author.kind === 'bot' && post.author.botId === alice.id && post.text === 'noted, thanks').length === 1
          ? app.facade.posts.page(room.id) : undefined,
        (page) => page !== undefined, 'Alice\'s receipt reply',
      )
      assert.ok(posts !== undefined)
      const failed = posts.find((post) => post.notice?.kind === 'turn-cancelled')
      assert.ok(failed !== undefined && failed.notice?.kind === 'turn-cancelled')
      assert.equal(failed.notice.turnOpId, bobs)
      assert.equal(failed.notice.receipt.botName, 'Alice', 'the receipt names the asker, not a bot id')
      assert.equal(failed.notice.receipt.targetName, 'Bob')
    } finally {
      await h.cleanup()
    }
  })
})
