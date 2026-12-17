/**
 * The room rules a delivered turn carries list the other members by their full names (design 003 follow-up):
 * the bot that answers sees `@大肥鱼一号` as the address, never its own name, and never a member who left.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

describe('the addressable roster in a delivered turn body', () => {
  it('lists every other member by full name, not the bot itself, and drops a member who left', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const ada = await facade.bots.create({ name: 'Ada' })
      const bob = await facade.bots.create({ name: '大肥鱼一号' })
      const room = await facade.rooms.create({ name: 'Roster', memberIds: [ada.id, bob.id], replyMode: 'mentions' })
      h.backend.script = () => 'ok'
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Ada look', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the delivery')
      const rules = h.backend.deliveries[0]!.input.body.split('\n\n<quoted_room_history>\n')[0] ?? ''
      assert.ok(rules.includes('The members you can address, by their full names: @大肥鱼一号.'), rules)
      assert.equal(rules.includes('@Ada,'), false, 'the bot does not list itself')

      await facade.rooms.removeMember(room.id, bob.id)
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Ada again', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the second delivery')
      const rulesAfter = h.backend.deliveries[1]!.input.body.split('\n\n<quoted_room_history>\n')[0] ?? ''
      assert.ok(rulesAfter.includes('You are the only member of this group: there is nobody to address.'))
    } finally {
      await h.cleanup()
    }
  })
})
