/**
 * #7 (audit 2026-12-18): the stored session id of a cleared room must really go. When the `backends` row write
 * fails, `clearHistory` rejects before its commit point (the room is unchanged, the person retries) instead of
 * logging and leaving an id the next open would resume. Bounded storage retries apply first.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { commandId, createAppHarnessWithStoredSessions, waitFor } from '../helpers/app-harness.ts'

describe('a stored session id that will not go (#7)', () => {
  it('rooms.remove after its commit point logs the failed row write and still runs R3–R5: the room and its posts are gone, the stale entry is left for the startup sweep', async () => {
    const h = await createAppHarnessWithStoredSessions()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = () => 'ok'
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id).map((turn) => turn.state), (states) => states.length === 1 && states[0] === 'done', 'the reply')
      const storage = h.app().storage
      await storage.backends.replace(bot.id, { botId: bot.id, kind: 'dsh-agent', workers: [], sessions: [{ roomId: room.id, sessionId: 'sess-old' }] })
      const update = storage.backends.update
      storage.backends.update = (() => { throw new BotRoomsError('storageUnavailable', 'disk gone') }) as typeof storage.backends.update
      await facade.rooms.remove(room.id)
      assert.equal(storage.rooms.get(room.id), undefined, 'the room row is gone')
      assert.equal(storage.posts.all(room.id).length, 0, 'posts.removeRoom still ran (R5)')
      assert.equal(h.backend.disposedRooms.includes(`${bot.id}\u0000${room.id}`), true, 'the cached session was closed (in-memory steps never throw)')
      assert.deepEqual(storage.backends.get(bot.id)?.sessions, [{ roomId: room.id, sessionId: 'sess-old' }], 'the stale entry stays — the startup sweep drops it (room gone)')
      assert.ok(h.logs.some((entry) => entry.event === 'room.sessionCloseFailed'), 'the failure is logged')
      storage.backends.update = update
      await h.restart()
      assert.deepEqual(h.app().storage.backends.get(bot.id)?.sessions ?? [], [], 'the sweep removes the entry of the vanished room')
    } finally {
      await h.cleanup()
    }
  })

  it('a member without a backends row is nothing to forget: no missing-key rejection', async () => {
    const h = await createAppHarnessWithStoredSessions()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'R2', memberIds: [bot.id], replyMode: 'mentions' })
      await facade.rooms.clearHistory(room.id)
      assert.ok(h.app().storage.rooms.get(room.id)?.clearPoint !== undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('a failing backends-row write is retried the storage budget, then rejects before the commit: no clear point, turns cancelled, nothing dispatched; a retry after the write works clears', async () => {
    const h = await createAppHarnessWithStoredSessions()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await (async () => {
        const bots = [await facade.bots.create({ name: 'Alice' }), await facade.bots.create({ name: 'Bob' })]
        return { bots, room: await facade.rooms.create({ name: 'C', memberIds: bots.map((bot) => bot.id), replyMode: 'mentions' }) }
      })()]
      h.backend.script = () => 'ok'
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await waitFor(() => facade.turns.list(room.id).map((turn) => turn.state), (states) => states.length === 1 && states[0] === 'done', 'the reply')
      const storage = h.app().storage
      for (const bot of bots) await storage.backends.replace(bot.id, { botId: bot.id, kind: 'dsh-agent', workers: [], sessions: [{ roomId: room.id, sessionId: `sess-${bot.id}` }] })
      const update = storage.backends.update
      let calls = 0
      storage.backends.update = (() => { calls += 1; throw new BotRoomsError('storageUnavailable', 'disk gone') }) as typeof storage.backends.update
      await assert.rejects(facade.rooms.clearHistory(room.id), (error: unknown) => error instanceof BotRoomsError && error.code === 'storageUnavailable')
      assert.equal(calls, LIMITS.storageRetryDelaysMs.length + 1, 'the storage budget, then the failure surfaces')
      assert.equal(storage.rooms.get(room.id)?.clearPoint, undefined, 'no clear point: the room is unchanged (F9)')
      // 004 F9: the in-memory half of C3 ran before the failing write — Alice's cached session is closed; the
      // room is otherwise unchanged and the person retries (the turn of a retried clear opens a fresh session).
      assert.deepEqual(h.backend.disposedRooms, [`${bots[0]!.id}\u0000${room.id}`], 'the cached session closed; nothing else moved')
      // The write works again: the retry clears, and every member's stored entry is gone.
      storage.backends.update = update
      await facade.rooms.clearHistory(room.id)
      assert.ok(storage.rooms.get(room.id)?.clearPoint !== undefined)
      for (const bot of bots) assert.deepEqual(storage.backends.get(bot.id)?.sessions ?? [], [])
    } finally {
      await h.cleanup()
    }
  })
})
