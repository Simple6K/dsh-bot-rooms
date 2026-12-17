/**
 * S2 acceptance through the real composition root: post → audience → 1.5 reservation → reserve →
 * deliver → reply post (design 4.1), parallel @ (I22), per-bot slot (I2), removeMember degrade
 * (I10), the three refusals, the global cap (I17) and the F17 restart replay.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness } from '../helpers/app-harness.ts'

async function roomWithBots(h: AppHarness, names: readonly string[], replyMode: 'mentions' | 'bot' | 'all' = 'mentions') {
  const { facade } = h.app()
  const bots = []
  for (const name of names) bots.push(await facade.bots.create({ name }))
  const room = await facade.rooms.create({
    name: `room-${names.join('-')}`, memberIds: bots.map((bot) => bot.id), replyMode,
    ...(replyMode === 'bot' ? { designatedBotId: bots[0]?.id } : {}),
  })
  return { bots, room }
}

describe('post flow (S2)', () => {
  it('a post that @-mentions one bot lands, reserves, delivers and appends the reply; the reservation is released', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice'])]
      h.backend.script = () => `hello from ${bots[0]!.name}`
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `@Alice please`, commandId: commandId() })
      assert.equal(result.audience.length, 1)
      assert.equal(result.post.seq, 1)
      assert.equal(h.app().turns.pendingCount(), 1)
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 2, 'reply post')
      const reply = (await facade.posts.page(room.id))[1]!
      assert.equal(reply.author.kind, 'bot')
      assert.equal(reply.text, 'hello from Alice')
      assert.equal(reply.turnOpId, result.turns[0]!.operationId)
      const turn = facade.turns.get(result.turns[0]!.operationId)!
      assert.equal(turn.state, 'done')
      assert.equal(h.app().turns.pendingCount(), 0)
      assert.equal(h.app().turns.slotOf(bots[0]!.id, room.id), undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('one post @-mentioning three bots runs three turns in parallel with snapshots that exclude each other (I22)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob', 'Carol'])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      h.backend.script = (_botId, input) => { void input; return gate.then(() => 'later') }
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice @Bob @Carol hi', commandId: commandId() })
      assert.equal(result.turns.length, 3)
      // All three are delivered before any of them finishes: the slot is per bot, not per room.
      await waitFor(() => h.backend.deliveries.length, (n) => n === 3, 'three deliveries')
      assert.equal(h.app().turns.pendingCount(), 0)
      for (const delivery of h.backend.deliveries) {
        assert.equal(delivery.input.catchUp.includes('later'), false)
        assert.ok(delivery.input.body.includes('@Alice @Bob @Carol hi'))
      }
      release!()
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 4, 'three replies')
      assert.deepEqual(facade.turns.list(room.id).map((turn) => turn.state), ['done', 'done', 'done'])
      void bots
    } finally {
      await h.cleanup()
    }
  })

  it('the same bot @-mentioned by two posts runs the second turn only after the first (I2 slot + FIFO)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      h.backend.script = () => gate.then(() => 'done')
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first delivery')
      await tick()
      assert.equal(h.backend.deliveries.length, 1)
      assert.equal(facade.turns.get(second.turns[0]!.operationId)!.state, 'reserved')
      release!()
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'second delivery')
      assert.equal(h.app().turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('removing the designated member degrades to mentions with exactly one system post; removing another member writes none (I10)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob'], 'bot')
      const first = await facade.rooms.removeMember(room.id, bots[0]!.id)
      assert.equal(first.degraded, true)
      assert.equal(facade.rooms.get(room.id)!.replyMode, 'mentions')
      assert.equal(facade.rooms.get(room.id)!.designatedBotId, undefined)
      const second = await facade.rooms.removeMember(room.id, bots[1]!.id)
      assert.equal(second.degraded, false)
      const posts = await facade.posts.page(room.id)
      assert.equal(posts.length, 1)
      assert.equal(posts[0]!.kind, 'system')
      assert.ok(posts[0]!.text.includes('仅回应 @'))
    } finally {
      await h.cleanup()
    }
  })

  it('a leading @ that matches nobody is refused and nothing lands (decision 8); an @ inside a code block wakes nobody', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      await assert.rejects(
        facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Nobody there?', commandId: commandId() }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'MentionInvalid',
      )
      assert.equal((await facade.posts.page(room.id)).length, 0)
      assert.equal(h.app().turns.pendingCount(), 0)
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '```\n@Alice\n```\nlook at this', commandId: commandId() })
      assert.deepEqual(result.audience, [])
      assert.equal((await facade.posts.page(room.id)).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('the global pending cap holds at 100 across every bot: the 101st reservation is refused before the post lands (I17)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, Array.from({ length: LIMITS.membersPerRoomMax }, (_, i) => `bot-${String(i)}`), 'all')
      h.backend.script = () => new Promise<string>(() => undefined)
      // Each bot's first turn is delivered at once (released); the rest stay reserved: 10 delivered + 100 reserved.
      const rounds = LIMITS.globalPendingTurnsMax / LIMITS.membersPerRoomMax + 1
      for (let i = 0; i < rounds; i += 1) {
        await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `round ${String(i)}`, commandId: commandId() })
      }
      assert.equal(h.app().turns.pendingCount(), LIMITS.globalPendingTurnsMax)
      await assert.rejects(
        facade.rooms.post({ roomId: room.id, authorId: 'human', text: 'one more', commandId: commandId() }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'GlobalTurnQueueFull',
      )
      assert.equal((await facade.posts.page(room.id)).length, rounds)
      assert.equal(facade.turns.list(room.id).length, LIMITS.globalPendingTurnsMax + LIMITS.membersPerRoomMax)
      assert.equal(h.app().turns.pendingCount(), LIMITS.globalPendingTurnsMax)
      assert.equal(h.backend.deliveries.length, LIMITS.membersPerRoomMax)
    } finally {
      await h.cleanup()
    }
  })

  it('a restart settles a delivered turn as unknown (F18, unreadable probe) and replays a reserved one exactly once (F17)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      h.backend.script = () => new Promise<string>(() => undefined)
      const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice wait', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice and then', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first delivery')
      await h.restart()
      // The delivered turn cannot be read back → `unknown` + system post; the reserved one is replayed.
      const stateOf = (opId: string): string | undefined => h.app().facade.turns.get(opId)?.state
      await waitFor(() => stateOf(first.turns[0]!.operationId), (state) => state === 'unknown', 'unknown settlement')
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'replayed delivery')
      assert.equal(h.backend.deliveries[1]!.input.operationId, second.turns[0]!.operationId)
      await waitFor(() => h.app().turns.pendingCount(), (n) => n === 0, 'reservation released on delivery')
      assert.ok((await h.app().facade.posts.page(room.id)).some((post) => post.kind === 'system' && post.text.includes('无法确认')))
      await h.restart()
      // Now both turns are settled (`unknown`): nothing is replayed a second time.
      assert.equal(h.app().turns.pendingCount(), 0)
      await waitFor(() => stateOf(second.turns[0]!.operationId), (state) => state === 'unknown', 'second unknown settlement')
      await tick()
      assert.equal(h.backend.deliveries.length, 2)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
