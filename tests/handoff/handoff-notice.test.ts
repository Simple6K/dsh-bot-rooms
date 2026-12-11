/**
 * F31 「交接未完成」 (C): when every target of a hand-off fails to reserve, the system post that
 * reports it carries `notice: { kind: 'handoff-incomplete', turnOpId }` — what the stream's
 * 「重试交接」 button needs (`handoff.retry` re-posts the same `handoff-eval`, I3 idempotent) — and
 * nobody is committed meanwhile.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor } from '../helpers/app-harness.ts'

describe('hand-off notice (F31)', () => {
  it('a hand-off that cannot reserve writes 交接未完成 with a handoff-incomplete notice; the retried evaluation wakes the target once', async () => {
    const h = await createAppHarness()
    let filled = 0
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      const room = await facade.rooms.create({ name: 'f31', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
      h.backend.script = async (botId, input) => {
        if (botId === alice.id && input.trigger.kind === 'post') {
          // The global pending-turn counter is full by the time the reply lands: the target cannot reserve.
          assert.equal(facade.turns.addPending(LIMITS.globalPendingTurnsMax), true)
          filled = LIMITS.globalPendingTurnsMax
          return 'sure, @Bob can you take this?'
        }
        return 'bob here'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const aliceOp = posted.turns[0]!.operationId
      const found = await waitFor(async () => (await facade.posts.page(room.id)).find((post) => post.notice?.kind === 'handoff-incomplete'), (post) => post !== undefined, 'incomplete hand-off notice')
      assert.ok(found !== undefined && found.notice !== undefined, 'the incomplete hand-off is reported as a system post')
      assert.equal(found.kind, 'system')
      assert.ok(found.text.includes('交接未完成'))
      assert.deepEqual(found.notice, { kind: 'handoff-incomplete', turnOpId: aliceOp })
      const aliceTurn = facade.turns.get(aliceOp)!
      assert.equal(aliceTurn.handoffEvaluated, false, 'nothing was committed (F31)')
      assert.deepEqual(aliceTurn.handedTo, [])
      assert.equal(facade.turns.list(room.id).filter((turn) => turn.botId === bob.id).length, 0)
      // What the button sends (`handoff.retry` → one `handoff-eval` on the user queue), with room to reserve again.
      facade.turns.releasePending(filled)
      filled = 0
      await facade.rooms.enqueue({ type: 'handoff-eval', roomId: room.id, turnOpId: aliceOp }, 'user')
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.filter((turn) => turn.botId === bob.id).length === 1 && turns.every((turn) => turn.state === 'done'), 'bob woken by the retried evaluation')
      assert.deepEqual(facade.turns.get(aliceOp)!.handedTo, [bob.id])
      await tick()
      assert.equal(h.backend.deliveries.length, 2, 'one wake, not two')
    } finally {
      if (filled > 0) h.app().facade.turns.releasePending(filled)
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
