/**
 * S5 items through the composition root (design 3.4 `ItemsFacade`, 4.1 工单唤醒链, I6 / I7, F26 / F27):
 * the owed-mail pump wakes the owner, ownership rules hold, an ask writes a question card through
 * the executor and a human answer patches it and wakes the owner again.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { commandId, createAppHarness, disposeAll, waitFor, type AppHarness } from '../helpers/app-harness.ts'

async function setup(h: AppHarness) {
  const { facade } = h.app()
  const alice = await facade.bots.create({ name: 'Alice' })
  const bob = await facade.bots.create({ name: 'Bob' })
  const room = await facade.rooms.create({ name: 'items', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
  return { alice, bob, room }
}

const human = { kind: 'human' as const }

describe('items (S5)', () => {
  it('an item a human creates for a bot owes a wake: the pump enqueues it, the owner is woken with the item in its body', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, room } = await setup(h)
      h.backend.script = () => 'on it'
      const item = await facade.items.create({ roomId: room.id, ownerBotId: alice.id, title: 'Write the report', actor: human })
      assert.equal(item.titleSource, 'first-line')
      assert.equal('sourcePostId' in item, false)
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done', 'wake turn done')
      const turn = facade.turns.list(room.id)[0]!
      assert.equal(turn.trigger.kind, 'wake')
      const input = h.backend.deliveries[0]!.input
      assert.ok(input.body.includes('Update to your work item "Write the report", now planned'))
      assert.equal(facade.items.events(item.id)[0]!.mail?.state, 'sent')
      void alice
    } finally {
      await h.cleanup()
    }
  })

  it('only the owner bot may change an open item; a bot cannot reopen what its human canceled (I7)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, room } = await setup(h)
      h.backend.script = () => 'ok'
      const item = await facade.items.create({ roomId: room.id, ownerBotId: alice.id, title: 'Owned', actor: human })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done', 'wake')
      await assert.rejects(
        facade.items.append(item.id, { kind: 'commented', data: { text: 'mine?' }, mail: false }, { kind: 'bot', botId: bob.id }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'NotOwner',
      )
      await facade.items.transition(item.id, 'working', { kind: 'bot', botId: alice.id })
      assert.equal(facade.items.get(item.id)!.status, 'working')
      await facade.items.transition(item.id, 'done', human)
      await facade.items.transition(item.id, 'working', { kind: 'bot', botId: alice.id })
      await facade.items.transition(item.id, 'canceled', human)
      await assert.rejects(
        facade.items.transition(item.id, 'working', { kind: 'bot', botId: alice.id }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'ItemClosed',
      )
      await assert.rejects(
        facade.items.append(item.id, { kind: 'commented', data: {}, mail: false }, { kind: 'bot', botId: alice.id }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'ItemClosed',
      )
    } finally {
      await h.cleanup()
    }
  })

  it('ask writes a question card through the executor; answer patches it to answered and the owner is woken (F27 expires on close)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, room } = await setup(h)
      let itemId = ''
      h.backend.script = async (_botId, input) => {
        if (input.trigger.kind === 'post') {
          itemId = (await facade.items.create({ roomId: room.id, ownerBotId: alice.id, title: 'Ask me', actor: { kind: 'bot', botId: alice.id } })).id
          await facade.items.ask(itemId, [{ prompt: 'Which branch?', options: ['main', 'dev'], multi: undefined, recommended: 1 }], { kind: 'bot', botId: alice.id })
          return 'asked'
        }
        return 'thanks'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice start', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.some((post) => post.card?.type === 'question'), 'question card')
      const card = (await facade.posts.page(room.id)).find((post) => post.card?.type === 'question')!
      assert.equal(card.card!.state, 'open')
      assert.equal(card.itemId, itemId)
      assert.ok(card.text.includes('Which branch?') && card.text.includes('- dev (recommended)'))
      await waitFor(() => facade.items.get(itemId)!.ask?.state, (state) => state === 'open', 'ask open')
      await facade.rooms.enqueue({ type: 'item-answer', roomId: room.id, itemId, answers: ['dev'] }, 'user')
      await waitFor(() => facade.posts.get(card.id)!.card!.state, (state) => state === 'answered', 'answered card')
      assert.deepEqual((facade.posts.get(card.id)!.card as { answer?: readonly string[] }).answer, ['dev'])
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 2 && turns[1]!.state === 'done', 'owner woken by the answer')
      assert.ok(h.backend.deliveries[1]!.input.body.includes('status → working') || h.backend.deliveries[1]!.input.body.includes('commented') || h.backend.deliveries[1]!.input.body.includes('Update to your work item "Ask me"'))
      // An unanswered ask on an open item: closing the item expires the card (F27).
      const second = await facade.items.create({ roomId: room.id, ownerBotId: alice.id, title: 'Second', actor: human })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 3 && turns[2]!.state === 'done', 'second wake')
      const asked = await facade.items.ask(second.id, [{ prompt: 'A or B?', options: ['A', 'B'], multi: undefined, recommended: undefined }], { kind: 'bot', botId: alice.id })
      assert.equal(facade.posts.get(asked)!.card!.state, 'open')
      await facade.items.transition(second.id, 'canceled', human)
      await waitFor(() => facade.posts.get(asked)!.card!.state, (state) => state === 'expired', 'expired card (F27)')
      await facade.items.transition(itemId, 'done', human, undefined, true)
      assert.equal(facade.posts.get(card.id)!.card!.state, 'answered')
    } finally {
      await h.cleanup()
    }
  })

  it('human cancelling an open auto-created item owes no mail, creates no wake turn or delivery, and expires an open question card (F27)', async () => {
    const h = await createAppHarness()
    try {
      const { facade, items } = h.app()
      const { alice, room } = await setup(h)
      let autoItemId = ''
      let questionPostId = ''
      h.backend.script = async (_botId, input) => {
        if (input.trigger.kind === 'post') {
          const auto = items.list(room.id)[0]!
          autoItemId = auto.id
          questionPostId = await facade.items.ask(
            autoItemId,
            [{ prompt: 'Proceed?', options: ['Yes', 'No'], multi: undefined, recommended: 0 }],
            { kind: 'bot', botId: alice.id },
          )
          return 'waiting for confirmation'
        }
        return 'unexpected wake'
      }
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice ship the patch', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done' && turns[0]!.handoffEvaluated, 'post turn done')
      assert.ok(autoItemId.length > 0)
      assert.equal(facade.items.get(autoItemId)?.sourcePostId, posted.post.id)
      assert.equal(facade.posts.get(questionPostId)?.card?.state, 'open')
      assert.equal(h.backend.deliveries.length, 1)

      await facade.items.transition(autoItemId, 'canceled', human)
      await waitFor(() => facade.posts.get(questionPostId)?.card?.state, (state) => state === 'expired', 'question card expired (F27)')

      assert.equal(facade.items.get(autoItemId)?.status, 'canceled')
      const cancelEvent = facade.items.events(autoItemId).at(-1)!
      assert.equal(cancelEvent.kind, 'status')
      assert.equal(cancelEvent.data.to, 'canceled')
      assert.equal(cancelEvent.mail, null)
      assert.equal(await items.pumpOnce(), 0)
      assert.equal(facade.turns.list(room.id).length, 1)
      assert.equal(facade.turns.list(room.id).some((turn) => turn.trigger.kind === 'wake'), false)
      assert.equal(h.backend.deliveries.length, 1)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
