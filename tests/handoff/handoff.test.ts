/**
 * S4 hand-off through the composition root (design 4.1 handoff-eval, I5, F31, F34, F35): a reply
 * that `@`-names a member wakes it once, a re-run is a no-op, a decline flows back as a
 * `handoff_result` turn that never hands off again, and the startup scan re-posts a lost evaluation.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { boundItemOf, HANDOFF_REPLY_TOOL } from '../../shared/domain/index.ts'
import { bindingReadsOf } from '../../host/items/binding.ts'
import { TurnFailed } from '../../host/ports.ts'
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
      // Option 2 (AM-17) + Closure (AM-18): Bob's collaborator item finishes `done` and cascades Alice's root item to `done`.
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'both items closed done')
      const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
      assert.equal(facade.items.get(item.id)?.status, 'done')
      assert.equal(bobItem.sourcePostId, posted.post.id)
      assert.equal(bobItem.titleSource, 'model')
      assert.equal(bobItem.title, 'please')
      assert.equal(facade.items.events(bobItem.id)[0]?.mail, null)
      assert.equal(facade.items.list(room.id).length, 2)
    } finally {
      await h.cleanup()
    }
  })

  it('multi-hop handoff chain (Alice -> Bob -> Carol -> Bob -> Alice) creates one idempotent same-source item per bot, links secondary handoffs, and keeps binding past depth 3', async () => {
    const h = await createAppHarness({ handoffDepthMax: 10 })
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      const carol = await facade.bots.create({ name: 'Carol' })
      const room = await facade.rooms.create({ name: 'relay', memberIds: [alice.id, bob.id, carol.id], replyMode: 'mentions' })
      let bobCalls = 0
      let aliceCalls = 0
      h.backend.script = (botId) => {
        if (botId === alice.id) {
          aliceCalls++
          return aliceCalls === 1 ? '@Bob check the design' : 'all integrated and finished'
        }
        if (botId === bob.id) {
          bobCalls++
          return bobCalls === 1 ? '@Carol verify the build' : '@Alice ready to report'
        }
        return '@Bob build is green'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice implement feature X', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 5 && turns.every(t => t.state === 'done' && t.handoffEvaluated), '5-turn relay done')
      const items = facade.items.list(room.id)
      assert.equal(items.length, 3, 'exactly one idempotent item per participating bot despite 5 turns')
      const byOwner = new Map(items.map(i => [i.ownerId, i]))
      for (const bot of [alice, bob, carol]) {
        const it = byOwner.get(bot.id)!
        assert.equal(it.sourcePostId, posted.post.id)
        if (bot.id !== alice.id) {
          assert.equal(it.title, 'implement feature X')
          assert.equal(it.titleSource, 'model')
        }
      }
      assert.deepEqual(byOwner.get(alice.id)!.links.map(l => l.type === 'handoff' ? l.toBotId : ''), [bob.id])
      assert.deepEqual(byOwner.get(bob.id)!.links.map(l => l.type === 'handoff' ? l.toBotId : ''), [carol.id, alice.id])
      assert.deepEqual(byOwner.get(carol.id)!.links.map(l => l.type === 'handoff' ? l.toBotId : ''), [bob.id])
      // On hop 4 (depth 4 > old 3-hop cap), Alice's final turn still binds back to Alice's #1 item, and the whole chain closes cleanly to done (AM-18).
      const finalAliceTurn = facade.turns.list(room.id).find(t => t.botId === alice.id && t.depth === 4)!
      assert.deepEqual(boundItemOf(finalAliceTurn, bindingReadsOf(facade)), { kind: 'item', itemId: byOwner.get(alice.id)!.id })
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'all 3 items closed done')
    } finally {
      await h.cleanup()
    }
  })

  it('AM-18 closure: round-trip waiting collaborator, fan-out partial completion, explicit collaborator item_done, and late summary title propagation', async () => {
    // 1) Round-trip Alice -> Bob (explicitly sets waiting) -> Alice (final direct reply) closes BOTH items to done.
    const h1 = await createAppHarness()
    try {
      const { facade } = h1.app()
      const { alice, bob, room } = await roomWithTwo(h1)
      let aliceRuns = 0
      h1.backend.script = async (botId) => {
        if (botId === alice.id) return ++aliceRuns === 1 ? '@Bob confirm please' : 'all done'
        const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
        await facade.items.transition(bobItem.id, 'waiting', { kind: 'bot', botId: bob.id }, 'waiting for Alice')
        return 'received @Alice'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice verify round-trip', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (t) => t.length === 3 && t.every(x => x.state === 'done' && x.handoffEvaluated), 'round-trip done')
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'both Alice and waiting Bob items close done')
    } finally {
      await h1.cleanup()
    }

    // 2) Parallel fan-out Alice -> Bob & Carol: Alice stays working while Carol is still open, closes once Carol finishes.
    const h2 = await createAppHarness()
    try {
      const { facade } = h2.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      const carol = await facade.bots.create({ name: 'Carol' })
      const room = await facade.rooms.create({ name: 'fanout', memberIds: [alice.id, bob.id, carol.id], replyMode: 'mentions' })
      const releaseCarol = Promise.withResolvers<string>()
      h2.backend.script = (botId) => {
        if (botId === alice.id) return '@Bob frontend @Carol backend'
        if (botId === bob.id) return 'frontend done'
        return releaseCarol.promise
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice split work', commandId: commandId() })
      await waitFor(() => facade.items.list(room.id).find(i => i.ownerId === bob.id)?.status, s => s === 'done', 'bob done')
      assert.equal(facade.items.list(room.id).find(i => i.ownerId === alice.id)?.status, 'working', 'Alice stays working while Carol is still running')
      releaseCarol.resolve('backend done')
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'all 3 items closed done after Carol finishes')
    } finally {
      await h2.cleanup()
    }

    // 3) Explicit collaborator item_done (e.g. after manual status / worker) cascades Alice to done.
    const h3 = await createAppHarness()
    try {
      const { facade } = h3.app()
      const { alice, bob, room } = await roomWithTwo(h3)
      h3.backend.script = async (botId) => {
        if (botId === alice.id) return '@Bob run checks'
        const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
        await facade.items.transition(bobItem.id, 'needs_you', { kind: 'bot', botId: bob.id }, 'need confirmation')
        return 'waiting on human'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice run checks', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (t) => t.length === 2 && t.every(x => x.state === 'done' && x.handoffEvaluated), 'turns done')
      const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
      assert.equal(bobItem.status, 'needs_you')
      assert.equal(facade.items.list(room.id).find(i => i.ownerId === alice.id)?.status, 'working', 'Alice never closes while Bob needs_you')
      await facade.items.transition(bobItem.id, 'done', { kind: 'bot', botId: bob.id }, 'confirmed and done')
      await waitFor(() => facade.items.list(room.id).find(i => i.ownerId === alice.id)?.status, s => s === 'done', 'Alice cascades to done on Bob explicit done')
    } finally {
      await h3.cleanup()
    }

    // 4) Late auxiliary summary updates BOTH root Alice item and fast-handoff Bob collaborator item title.
    const gate = Promise.withResolvers<{ finish: string; text: string }>()
    const h4 = await createAppHarness({ summary: { run: () => gate.promise } })
    try {
      const { facade } = h4.app()
      const { alice, bob, room } = await roomWithTwo(h4)
      h4.backend.script = (botId) => (botId === alice.id ? '@Bob write poem' : 'winter snow poem')
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please ask Bob to write a winter poem without doing it yourself', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (t) => t.length === 2 && t.every(x => x.state === 'done' && x.handoffEvaluated), 'fast handoff finished before summary')
      const bobBefore = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
      assert.equal(bobBefore.title, 'please ask Bob to write a winter poem without doing it yourself')
      gate.resolve({ finish: 'stop', text: JSON.stringify([{ botId: alice.id, isTask: true, title: '写冬雪诗', description: '转交写诗' }]) })
      await waitFor(() => facade.items.list(room.id).every(i => i.title === '写冬雪诗'), ok => ok, 'summary title propagated to Bob collaborator item')
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'both closed done after summary')
    } finally {
      await h4.cleanup()
    }

    // 5) Collaborator explicitly calls item_done MID-TURN (while its turn is still delivered): once its turn finishes, Alice's root item still cascades to done.
    const h5 = await createAppHarness()
    try {
      const { facade } = h5.app()
      const { alice, bob, room } = await roomWithTwo(h5)
      h5.backend.script = async (botId) => {
        if (botId === alice.id) return '@Bob write spring rain poem'
        const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
        await facade.items.transition(bobItem.id, 'done', { kind: 'bot', botId: bob.id }, 'finished poem mid-turn')
        return 'spring rain poem'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice delegate poem', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (t) => t.length === 2 && t.every(x => x.state === 'done' && x.handoffEvaluated), 'turns done')
      await waitFor(() => facade.items.list(room.id).every(i => i.status === 'done'), ok => ok, 'Alice cascades to done after Bob mid-turn item_done')
    } finally {
      await h5.cleanup()
    }
  })

  it('declining a hand-off closes the collaborator item as canceled instead of done', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, room } = await roomWithTwo(h)
      h.backend.script = async (botId, input) => {
        if (botId === alice.id) return input.trigger.kind === 'handoff_result' ? 'noted, doing it myself' : '@Bob help me'
        if (input.trigger.kind === 'handoff') await facade.handoff.reply(bob.id, input.trigger.mailId, false, 'overloaded')
        return 'declined'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice ship patch', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 3 && turns.every(t => t.state === 'done'), 'decline round done')
      await waitFor(() => facade.items.list(room.id).find(i => i.ownerId === bob.id)?.status, s => s === 'canceled', 'bob item canceled')
      await waitFor(() => facade.items.list(room.id).find(i => i.ownerId === alice.id)?.status, s => s === 'done', 'alice closed after handoff_result takeover')
      const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
      assert.equal(facade.items.detail(bobItem.id)?.closedBy?.kind, 'system')
    } finally {
      await h.cleanup()
    }
  })

  it('a handoff_failed receipt turn still binds back to the asker item and closes it on takeover, and non-@-mentioned all-mode handoffs create no automatic items', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, room } = await roomWithTwo(h)
      h.backend.script = (botId, input) => {
        if (botId === bob.id) throw new TurnFailed('bob crashed')
        return input.trigger.kind === 'handoff_failed' ? 'taking over after failure' : '@Bob handle this'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice fix bug', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.some(t => t.trigger.kind === 'handoff_failed' && t.state === 'done'), 'receipt done')
      await waitFor(() => facade.items.list(room.id).find(i => i.ownerId === alice.id)?.status, s => s === 'done', 'alice closed after handoff_failed takeover')
      const receiptTurn = facade.turns.list(room.id).find(t => t.trigger.kind === 'handoff_failed')!
      const aliceItem = facade.items.list(room.id).find(i => i.ownerId === alice.id)!
      const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
      assert.deepEqual(boundItemOf(receiptTurn, bindingReadsOf(facade)), { kind: 'item', itemId: aliceItem.id })
      assert.equal(bobItem.status, 'waiting')

      // Spontaneous non-@ post in replyMode='all': handoff between bots creates zero automatic items (D11).
      const allRoom = await facade.rooms.create({ name: 'all-mode', memberIds: [alice.id, bob.id], replyMode: 'all' })
      h.backend.script = (botId) => (botId === alice.id ? '@Bob chat spontaneously' : 'chatting back')
      await facade.rooms.post({ roomId: allRoom.id, authorId: 'human', text: 'hello everyone', commandId: commandId() })
      await waitFor(() => facade.turns.list(allRoom.id), (turns) => turns.length >= 2 && turns.every(t => t.state === 'done' && t.handoffEvaluated), 'all-mode done')
      assert.equal(facade.items.list(allRoom.id).length, 0)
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

  it('mid-turn item_done before @nextBot still links handoff, creates collaborator item, and keeps upstream waiting transitively', async () => {
    const h = await createAppHarness({ handoffDepthMax: 10 })
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      const carol = await facade.bots.create({ name: 'Carol' })
      const room = await facade.rooms.create({ name: 'mid-turn-done', memberIds: [alice.id, bob.id, carol.id], replyMode: 'mentions' })

      // 1. Happy path: Alice -> Bob (marks own item done mid-turn, then hands off @Carol) -> Carol finishes directly.
      h.backend.script = async (botId) => {
        if (botId === alice.id) return '@Bob compute step 1'
        if (botId === bob.id) {
          const bobItem = facade.items.list(room.id).find(i => i.ownerId === bob.id)!
          await facade.items.transition(bobItem.id, 'done', { kind: 'bot', botId: bob.id }, 'finished my part')
          return '@Carol take step 2'
        }
        return 'all done'
      }
      const p1 = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice run 3-step pipeline', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), ts => ts.length === 3 && ts.every(t => t.state === 'done' && t.handoffEvaluated), '3 turns done')
      await waitFor(() => facade.items.list(room.id).filter(i => i.sourcePostId === p1.post.id), list => list.length === 3 && list.every(i => i.status === 'done'), 'all 3 items done')
      const g1 = facade.items.list(room.id).filter(i => i.sourcePostId === p1.post.id)
      const bobItem1 = g1.find(i => i.ownerId === bob.id)!
      assert.ok(bobItem1.links.some(l => l.type === 'handoff' && l.toBotId === carol.id), 'Bob done item still recorded handoff link to Carol')

      // 2. Transitive closure safety: Bob marks own item done mid-turn and hands off @Carol, but Carol asks a blocking question (needs_you).
      h.backend.script = async (botId) => {
        if (botId === alice.id) return '@Bob handle pipeline 2'
        if (botId === bob.id) {
          const bobItem = facade.items.list(room.id).filter(i => i.ownerId === bob.id).at(-1)!
          await facade.items.transition(bobItem.id, 'done', { kind: 'bot', botId: bob.id }, 'my part done')
          return '@Carol finish pipeline 2'
        }
        const carolItem = facade.items.list(room.id).filter(i => i.ownerId === carol.id).at(-1)!
        await facade.items.ask(carolItem.id, [{ prompt: 'Need approval to deploy?', options: ['Approve', 'Deny'], multi: undefined, recommended: 0 }], { kind: 'bot', botId: carol.id })
        return 'waiting on human approval'
      }
      const p2 = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice run guarded pipeline', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), ts => ts.length === 6 && ts.every(t => t.state === 'done' && t.handoffEvaluated), '6 turns done')
      await tick()
      const g2 = facade.items.list(room.id).filter(i => i.sourcePostId === p2.post.id)
      assert.equal(g2.length, 3)
      assert.equal(g2.find(i => i.ownerId === bob.id)?.status, 'done')
      assert.equal(g2.find(i => i.ownerId === carol.id)?.ask?.state, 'open')
      assert.notEqual(g2.find(i => i.ownerId === carol.id)?.status, 'done')
      assert.equal(g2.find(i => i.ownerId === alice.id)?.status, 'working', 'Alice must NOT cascade to done while Carol has an open question')

      // 3. Executor failure (TurnFailed): posts no fake bot reply and keeps the item waiting (never done).
      h.backend.script = () => { throw new TurnFailed('Antigravity ⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found') }
      const p3 = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice fail cleanly', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), ts => ts.some(t => t.trigger.kind === 'post' && t.trigger.postId === p3.post.id && t.state === 'failed'), 'turn failed')
      await tick()
      const g3 = facade.items.list(room.id).filter(i => i.sourcePostId === p3.post.id)
      assert.equal(g3.length, 1)
      assert.equal(g3[0]?.status, 'waiting', 'failed turn must leave item waiting, never done')
      const posts = await facade.posts.page(room.id)
      assert.equal(posts.some(p => p.author.kind === 'bot' && p.text.includes('MODEL_PLACEHOLDER_M532')), false, 'no fake bot reply posted')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
