/**
 * Design 003 N6 / N7 through the real composition root: removing a room closes every member's
 * session of that room (and only those), a member leaving a room closes that (bot, room) session,
 * and the startup sweep drops the `backends` entries of rooms that are gone or the bot left.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

const mention = (name: string, text: string): string => `@${name} ${text}`

async function botInTwoRooms(h: AppHarness): Promise<{ readonly botId: string; readonly name: string; readonly roomA: string; readonly roomB: string }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name: 'Ada' })
  const roomA = await facade.rooms.create({ name: 'A', memberIds: [bot.id], replyMode: 'mentions' })
  const roomB = await facade.rooms.create({ name: 'B', memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, name: bot.name, roomA: roomA.id, roomB: roomB.id }
}

async function oneTurn(h: AppHarness, roomId: string, name: string): Promise<void> {
  h.backend.script = () => 'ok'
  await h.app().facade.rooms.post({ roomId, authorId: 'human', text: mention(name, 'hi'), commandId: commandId() })
  await waitFor(() => h.app().facade.turns.list(roomId).map((turn) => turn.state), (states) => states.length > 0 && states.every((state) => state === 'done'), 'the turn done')
}

describe('sessions follow the rooms (design 003)', () => {
  it('removing a room closes its members\' sessions of that room; the same bot\'s session in another room stays and is reused', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 2, 'a session per room')

      await h.app().facade.rooms.remove(roomA)

      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomA}`], 'room A\'s session was closed through the adapter')
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 2, 'room B\'s session survived: nothing was opened again')
      assert.equal(h.app().turns.hasPending(botId), false)
    } finally {
      await h.cleanup()
    }
  })

  it('a member leaving a room closes that (bot, room) session; coming back opens a fresh one', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await oneTurn(h, roomB, name)

      await h.app().facade.rooms.removeMember(roomB, botId)

      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomB}`])
      await h.app().facade.rooms.addMember(roomB, botId)
      await oneTurn(h, roomB, name)
      assert.equal(h.backend.opens.length, 3, 'room B opened a new session for the returning member; room A\'s was never touched')
      assert.equal(h.backend.disposedRooms.length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('the startup sweep drops the session entries of rooms that are gone and of rooms the bot left; the other entries stay', async () => {
    const h = await createAppHarness()
    try {
      const { botId, name, roomA, roomB } = await botInTwoRooms(h)
      await oneTurn(h, roomA, name)
      await h.app().storage.backends.replace(botId, {
        botId, kind: 'dsh-agent', workers: [],
        sessions: [{ roomId: roomA, sessionId: 'sess-a' }, { roomId: roomB, sessionId: 'sess-b' }, { roomId: 'room_gone', sessionId: 'sess-gone' }],
      })
      await h.app().facade.rooms.removeMember(roomB, botId)

      await h.restart()

      const stored = h.app().storage.backends.get(botId)
      assert.deepEqual(stored?.sessions, [{ roomId: roomA, sessionId: 'sess-a' }])
    } finally {
      await h.cleanup()
    }
  })
})
