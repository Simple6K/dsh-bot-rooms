/**
 * F26 / F32 「重发」 (C): a wake that was given up lands as a system post whose `notice` names the
 * event (`mail-failed`); `items.resend` re-owes exactly a failed mail of an owner who is back in
 * the room, from attempt 0, and the pump wakes the owner again. Anything else is refused — never
 * silently re-owed — so one click is one bounded round.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { createAppHarness, disposeAll, waitFor } from '../helpers/app-harness.ts'

const codeIs = (code: string) => (error: unknown): boolean => error instanceof BotRoomsError && error.code === code

describe('item resend (F26 / F32)', () => {
  it('a give-up notice carries mail-failed; resend is refused until the owner is back, then re-owes the event and the owner is woken', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      // A member who never gets a turn here, so the room is not empty and NotMember is about the owner only.
      const other = await facade.bots.create({ name: 'Other' })
      const carol = await facade.bots.create({ name: 'Carol' })
      const room = await facade.rooms.create({ name: 'resend', memberIds: [other.id], replyMode: 'mentions' })
      h.backend.script = () => 'ok'
      // The owner is not in the room: the pump's wake cannot reserve (NotMember) and the mail is given up.
      const item = await facade.items.create({ roomId: room.id, ownerBotId: carol.id, title: 'Stuck', actor: { kind: 'human' } })
      const eventId = facade.items.events(item.id)[0]!.id
      await waitFor(() => facade.items.events(item.id)[0]!.mail?.state, (state) => state === 'failed', 'mail given up')
      // The give-up notice is written through the system queue, one step after the mail turns `failed`.
      const found = await waitFor(async () => (await facade.posts.page(room.id)).find((post) => post.notice?.kind === 'mail-failed'), (post) => post !== undefined, 'give-up notice')
      assert.ok(found !== undefined && found.notice !== undefined, 'the give-up notice is a system post')
      assert.equal(found.kind, 'system')
      assert.ok(found.text.includes('重发'))
      assert.deepEqual(found.notice, { kind: 'mail-failed', itemId: item.id, eventId })
      // Refused while the owner is gone: the mail stays failed, nothing is queued.
      await assert.rejects(h.app().items.resend(item.id, eventId), codeIs('NotMember'))
      assert.equal(facade.items.events(item.id)[0]!.mail?.state, 'failed')
      assert.equal(facade.turns.list(room.id).length, 0)
      // An event that is not failed cannot be resent either (a double click would otherwise buy a second round).
      await assert.rejects(h.app().items.resend(item.id, 'evt_missing'), codeIs('invalidRequest'))
      // Back in the room → one click re-owes from attempt 0 and the pump wakes the owner.
      await facade.rooms.addMember(room.id, carol.id)
      await h.app().items.resend(item.id, eventId)
      const woken = await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 1 && turns[0]!.state === 'done', 'owner woken by the resent mail')
      assert.equal(woken[0]!.trigger.kind, 'wake')
      assert.equal(woken[0]!.botId, carol.id)
      await waitFor(() => facade.items.events(item.id)[0]!.mail?.state, (state) => state === 'sent', 'mail sent')
      assert.ok(h.backend.deliveries[0]!.input.body.includes('Stuck'))
      // Sent: a further resend is refused.
      await assert.rejects(h.app().items.resend(item.id, eventId), codeIs('invalidRequest'))
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
