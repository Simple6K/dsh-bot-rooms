/**
 * S4 hand-off through the composition root (design 4.1 handoff-eval, I5, F31, F34, F35): a reply
 * that `@`-names a member wakes it once, a re-run is a no-op, a decline flows back as a
 * `handoff_result` turn that never hands off again, and the startup scan re-posts a lost evaluation.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HANDOFF_REPLY_TOOL } from '../../shared/domain/index.ts'
import { turnKey } from '../../host/storage/records.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness } from '../helpers/app-harness.ts'

async function roomWithTwo(h: AppHarness) {
  const { facade } = h.app()
  const alice = await facade.bots.create({ name: 'Alice' })
  const bob = await facade.bots.create({ name: 'Bob' })
  const room = await facade.rooms.create({ name: 'handoff', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
  return { alice, bob, room }
}

describe('handoff (S4)', () => {
  for (const mode of ['failure','closed','disabled'] as const) it('commits and delivers despite link ' + mode, async t => {
    const h = await createAppHarness({ itemsAutoCreate: mode !== 'disabled' })
    t.after(() => h.cleanup())
    const { facade, items } = h.app()
    const { alice, bob, room } = await roomWithTwo(h)
    if (mode === 'failure') items.link = async () => { throw new Error('disk') }
    h.backend.script = async botId => {
      if (botId === bob.id) return 'ok'
      if (mode === 'closed') await items.transition(items.list()[0]!.id, 'canceled', { kind: 'bot', botId })
      return '@Bob take this'
    }
    await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice do it', commandId: commandId() })
    await waitFor(() => facade.turns.list(), rows => rows.length === 2 && rows.every(r => r.handoffEvaluated))
    assert.deepEqual(facade.turns.list().find(r => r.botId === alice.id)?.handedTo, [bob.id])
    assert.equal(items.list().flatMap(i => i.links).length, 0)
    if (mode === 'failure') assert.ok(h.logs.some(l => l.event === 'item.linkFailed'))
    if (mode === 'closed') assert.ok(h.logs.some(l => l.event === 'item.linkSkipped' && l.data.reason === 'closed'))
  })

  it('a reply that @-names a member wakes it once; a repeated handoff-eval adds no turn (I3 / I5)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, room } = await roomWithTwo(h)
      h.backend.script = (botId) => (botId === alice.id ? 'sure, @Bob can you take this?' : 'bob here')
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length >= 4, 'reply, handoff notice and bob reply')
      const aliceTurn = facade.turns.get(posted.turns[0]!.operationId)!
      assert.equal(aliceTurn.handoffEvaluated, true)
      assert.deepEqual(aliceTurn.handedTo, [bob.id])
      const bobTurns = facade.turns.list(room.id).filter((turn) => turn.botId === bob.id)
      assert.equal(bobTurns.length, 1)
      assert.equal(bobTurns[0]!.trigger.kind, 'handoff')
      assert.equal(bobTurns[0]!.depth, 1)
      const item = facade.items.list(room.id)[0]!
      const mailId = h.app().storage.mails.list()[0]!.id
      assert.deepEqual(item.links, [{ type: 'handoff', ref: mailId, toBotId: bob.id }])
      assert.equal(facade.handoff.factsOf(mailId)?.srcTurnOpId, aliceTurn.operationId)
      assert.equal(item.status, 'working')
      assert.equal(facade.items.events(item.id).find(e => e.kind === 'linked')?.mail, null)
      assert.equal(h.app().storage.mails.list().length, 1)
      assert.equal(h.app().handoff.infoOf(`turn:${posted.post.id}:${alice.id}:${bob.id}`)?.type, 'handoff')
      const bobInput = h.backend.deliveries.find((delivery) => delivery.botId === bob.id)!.input
      assert.ok(bobInput.body.includes('Alice mentioned you with @Bob'))
      // The reply tool is named per ADR-11 and the body carries the mail id to answer (3.4 `ToolContext.botId`).
      assert.ok(bobInput.body.includes(`${HANDOFF_REPLY_TOOL}(handoff_id="${bobTurns[0]!.trigger.kind === 'handoff' ? bobTurns[0]!.trigger.mailId : ''}", accept=true)`))
      await facade.rooms.enqueue({ type: 'handoff-eval', roomId: room.id, turnOpId: aliceTurn.operationId }, 'user')
      await tick()
      assert.equal(facade.items.events(item.id).filter(e => e.kind === 'linked').length, 1)
      assert.equal(facade.turns.list(room.id).filter((turn) => turn.botId === bob.id).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('a decline flows back as a handoff_result turn whose body names the decliner and never hands off again (F35 / C13)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, room } = await roomWithTwo(h)
      h.backend.script = (botId, input) => {
        if (botId === alice.id) return input.trigger.kind === 'handoff_result' ? 'fine, I will do it myself @Bob' : 'please @Bob take this'
        // The target calls the handoff_reply tool from inside its turn (the tool is L4; here the Facade call stands in).
        if (input.trigger.kind === 'handoff') {
          void facade.handoff.reply(bob.id, input.trigger.mailId, false, 'too busy').catch((error: unknown) => { console.error(error) })
        }
        return 'declined'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.some((turn) => turn.botId === alice.id && turn.trigger.kind === 'handoff_result'), 'handoff_result turn')
      const result = facade.turns.list(room.id).find((turn) => turn.botId === alice.id && turn.trigger.kind === 'handoff_result')!
      assert.equal(result.handoffEvaluated, true)
      await waitFor(() => facade.turns.get(result.operationId)!.state, (state) => state === 'done', 'result turn done')
      await tick()
      assert.equal(facade.turns.list(room.id).filter((turn) => turn.botId === bob.id).length, 1)
      const resultInput = h.backend.deliveries.find((delivery) => delivery.input.trigger.kind === 'handoff_result')!.input
      assert.ok(resultInput.body.includes('Bob declined the hand-off'))
      assert.ok(resultInput.body.includes('too busy'))
      assert.equal(resultInput.catchUp, '')
      const mailId = (result.trigger as { mailId: string }).mailId
      assert.equal(h.app().handoff.infoOf(mailId)?.type, 'handoff_result')
      // The same decline again is idempotent; the opposite answer is refused.
      const handoffMailId = mailId.slice(0, -':result'.length)
      await facade.handoff.reply(bob.id, handoffMailId, false, 'too busy')
      await assert.rejects(facade.handoff.reply(bob.id, handoffMailId, true), /AlreadyAnswered/u)
      await assert.rejects(facade.handoff.reply(alice.id, handoffMailId, true), /NotAddressee/u)
      void posted
    } finally {
      await h.cleanup()
    }
  })

  it('a done turn whose evaluation was lost is re-evaluated at startup (F34)', async () => {
    const h = await createAppHarness()
    try {
      const { alice, bob, room } = await roomWithTwo(h)
      h.backend.script = (botId) => (botId === alice.id ? 'please @Bob take this' : 'bob here')
      const posted = await h.app().facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => h.app().facade.turns.list(room.id), (turns) => turns.length === 2 && turns.every((turn) => turn.state === 'done'), 'both turns done')
      // Simulate the crash between markDone and commit: the reply exists, the evaluation flag is gone.
      await h.app().storage.turns.update(turnKey(posted.turns[0]!.operationId), (record) => ({ ...record, handoffEvaluated: false, handedTo: [] }))
      await h.restart()
      // The re-run commits the evaluation; the target turn already exists, so nobody is woken twice (F17 owns delivery).
      await waitFor(() => h.app().facade.turns.get(posted.turns[0]!.operationId)!.handoffEvaluated, (flag) => flag === true, 'startup evaluation committed')
      assert.deepEqual(h.app().facade.turns.get(posted.turns[0]!.operationId)!.handedTo, [bob.id])
      await tick()
      assert.equal(h.backend.deliveries.length, 2)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
