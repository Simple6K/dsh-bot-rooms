/**
 * Design 003 N1 / N4: the room's working directory comes first. A turn's session cwd is the room's
 * directory when the room has one, the bot's own first directory otherwise; a room without a directory
 * that is given one later affects the sessions opened after that.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

async function botInRoom(h: AppHarness, workingDirs: readonly string[], roomDir?: string) {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name: `bot-${workingDirs.join('')}-${roomDir ?? 'none'}`, workingDirs: [...workingDirs] })
  const room = await facade.rooms.create({ name: `room-${bot.id}`, memberIds: [bot.id], replyMode: 'mentions', ...(roomDir === undefined ? {} : { defaultWorkingDir: roomDir }) })
  return { bot, room }
}

async function oneTurn(h: AppHarness, roomId: string, name: string): Promise<void> {
  h.backend.script = () => 'ok'
  await h.app().facade.rooms.post({ roomId, authorId: 'human', text: `@${name} hi`, commandId: commandId() })
  await waitFor(() => h.backend.deliveries.length, (n) => n >= 1, 'the delivery')
  await waitFor(() => h.app().facade.turns.list(roomId).map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'the turn done')
}

describe('working directory (design 003)', () => {
  it('a room with a directory: the session cwd is the room\'s, even when the bot has its own', async () => {
    const h = await createAppHarness()
    try {
      const { bot, room } = await botInRoom(h, ['/own/first', '/own/second'], '/room/dir')
      await oneTurn(h, room.id, bot.name)
      assert.equal(h.backend.openInputs.length, 1)
      assert.equal(h.backend.openInputs[0]!.cwd, '/room/dir')
    } finally {
      await h.cleanup()
    }
  })

  it('a room without a directory: the session cwd is the bot\'s first directory; a bot without one opens without a cwd', async () => {
    const h = await createAppHarness()
    try {
      const withOwn = await botInRoom(h, ['/own/first', '/own/second'])
      await oneTurn(h, withOwn.room.id, withOwn.bot.name)
      const bare = await botInRoom(h, [])
      await oneTurn(h, bare.room.id, bare.bot.name)
      assert.deepEqual(h.backend.openInputs.map((input) => input.cwd), ['/own/first', undefined])
    } finally {
      await h.cleanup()
    }
  })
})

describe('a changed working directory (design 003 F3)', () => {
  it('a session is opened on the cwd of its time: giving the room a directory later reopens the (bot, room) session on it, other rooms keep theirs', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Mover', workingDirs: ['/own'] })
      const roomA = await facade.rooms.create({ name: 'A', memberIds: [bot.id], replyMode: 'mentions' })
      const roomB = await facade.rooms.create({ name: 'B', memberIds: [bot.id], replyMode: 'mentions' })
      await oneTurn(h, roomA.id, bot.name)
      await oneTurn(h, roomB.id, bot.name)
      assert.deepEqual(h.backend.openInputs.map((input) => input.cwd), ['/own', '/own'], 'both rooms on the bot\'s own directory')

      await facade.rooms.setDefaultWorkingDir(roomA.id, '/room/dir')
      await oneTurn(h, roomA.id, bot.name)

      assert.equal(h.backend.openInputs.length, 3, 'room A\'s session was reopened')
      assert.deepEqual(h.backend.openInputs.map((input) => [input.roomId, input.cwd]).slice(2), [[roomA.id, '/room/dir']])
      // Room B's session is untouched: its next turn reuses it.
      await oneTurn(h, roomB.id, bot.name)
      assert.equal(h.backend.openInputs.length, 3)
      // Clearing the directory puts room A back on the bot's own — again a reopen.
      await facade.rooms.setDefaultWorkingDir(roomA.id, undefined)
      await oneTurn(h, roomA.id, bot.name)
      assert.equal(h.backend.openInputs.length, 4)
      assert.equal(h.backend.openInputs[3]!.cwd, '/own')
    } finally {
      await h.cleanup()
    }
  })
})
