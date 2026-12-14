/**
 * Plugin unload while a turn is in flight. Nothing can settle after `dispose()` — the room executor
 * that would land `turn-finished` is gone next — so no slot, queue entry or pending count may survive
 * it. The CLI adapters postpone their idle dispose on `hasPending`; a slot left behind kept a bot's
 * process alive forever (seen as a test run that never ended).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanupHomes } from '../storage/helpers/harness.ts'
import { commandId, createAppHarness, waitFor } from '../helpers/app-harness.ts'

test('dispose() while a turn is delivered leaves no pending work behind', async () => {
  const h = await createAppHarness()
  try {
    const { facade } = h.app()
    const bot = await facade.bots.create({ name: 'Alice' })
    const room = await facade.rooms.create({ name: 'unload', memberIds: [bot.id], replyMode: 'mentions' })
    h.backend.script = () => new Promise<string>(() => undefined)
    await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
    await waitFor(() => h.backend.deliveries.length, (count) => count === 1, 'the turn is delivered')
    assert.equal(h.app().turns.hasPending(bot.id), true, 'a delivered turn holds the bot\'s slot')

    await h.app().dispose()

    assert.equal(h.app().turns.hasPending(bot.id), false, 'no slot or queue entry outlives the plugin')
    assert.equal(h.app().turns.pendingCount(), 0)
  } finally {
    // The app is already disposed here; only the files are left to remove.
    await h.storage.cleanup()
    await cleanupHomes()
  }
})
