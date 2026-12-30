/**
 * S2 acceptance through the real composition root: post → audience → 1.5 reservation → reserve →
 * deliver → reply post (design 4.1), parallel @ (I22), per-bot slot (I2), removeMember degrade
 * (I10), the three refusals, the global cap (I17) and the F17 restart replay.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { TurnFailed } from '../../host/ports.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness, type ReplyScript } from '../helpers/app-harness.ts'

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
  it('the designated default gets no item, explicit mentions create before reserve, full storage still delivers', async t => {
    const h = await createAppHarness()
    t.after(() => h.cleanup())
    const { turns, storage, items, facade } = h.app()
    const { room } = await roomWithBots(h, ['Alice', 'Bob'], 'bot')
    const post = (text: string) => facade.rooms.post({ roomId: room.id, authorId: 'human', text, commandId: commandId() })
    const reserve = turns.reserve.bind(turns)
    const counts: number[] = []
    turns.reserve = (...args) => {
      counts.push(items.list().length)
      return reserve(...args)
    }
    assert.equal((await post('hello')).turns.length, 1)
    assert.equal((await post('@Alice @Bob work')).turns.length, 2)
    Object.defineProperty(storage.items, 'size', { configurable: true, get: () => LIMITS.itemsMax })
    const full = await post('@Alice @Bob more')
    assert.equal(full.turns.length, 2)
    assert.deepEqual(counts, [0, 2, 2])
    assert.equal(h.logs.filter(l => l.event === 'item.placeholderFailed' && l.data.postId === full.post.id).length, 2)
    await waitFor(() => h.backend.deliveries.length, n => n === 5)
  })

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

  it('the same bot @-mentioned by two posts runs the second turn only after the first when the backend cannot fork (I2 trunk slot + FIFO, design 011 F7 fallback)', async () => {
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

  it('design 011 F1: with a forkable backend the same bot @-mentioned by two posts runs both at once (trunk + fork 1) and each reply lands on its own post', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      const releases: Array<() => void> = []
      const gates = [0, 1].map(() => new Promise<string>((resolve) => { releases.push(() => { resolve('late') }) }))
      h.backend.script = () => gates[Math.min(h.backend.deliveries.length - 1, 1)]!
      const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'both deliveries')
      assert.deepEqual([facade.turns.get(first.turns[0]!.operationId)!.state, facade.turns.get(second.turns[0]!.operationId)!.state], ['delivered', 'delivered'])
      assert.equal(h.app().turns.slotOf(first.turns[0]!.botId, room.id), first.turns[0]!.operationId, 'the slot is the first turn\'s')
      assert.equal(h.backend.openForks[0]!.fork?.turnOpId, second.turns[0]!.operationId)
      // Both deliveries carry their own post's text and the same frozen catch-up (a fork inherits the room so far).
      assert.ok(h.backend.deliveries[0]!.input.body.includes('@Alice one') && h.backend.deliveries[1]!.input.body.includes('@Alice two'))
      for (const release of releases) release()
      await waitFor(() => facade.turns.list(room.id).map((turn) => turn.state), (states) => states.length === 2 && states.every((state) => state === 'done'), 'both done')
      const replies = await waitFor(async () => (await facade.posts.page(room.id)).filter((post) => post.author.kind === 'bot'), (posts) => posts.length === 2, 'both replies')
      assert.deepEqual(replies.map((reply) => reply.turnOpId), [first.turns[0]!.operationId, second.turns[0]!.operationId])
    } finally {
      await h.cleanup()
    }
  })

  it('design 011 §4.2 ⑥: a fork\'s board `done` and its reply post come in the trunk\'s order — the turn is settled first, the reply lands after', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      // The fork's body carries the second post; the trunk's was frozen before it (its catch-up holds only post one).
      h.backend.script = (_botId, input) => (input.body.includes('@Alice two') ? Promise.resolve('quick') : gate.then(() => 'late'))
      const replyAtDone = new Map<string, boolean>()
      const close = facade.turns.subscribe((opId, state) => {
        if (state !== 'done') return
        replyAtDone.set(opId, (h.app().storage.posts.all(room.id)).some((post) => post.turnOpId === opId && post.author.kind === 'bot'))
      })
      const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => facade.turns.get(second.turns[0]!.operationId)?.state, (state) => state === 'done', 'the fork done')
      release!()
      await waitFor(() => facade.turns.get(first.turns[0]!.operationId)?.state, (state) => state === 'done', 'the trunk done')
      close()
      assert.deepEqual([...replyAtDone.keys()].sort(), [first.turns[0]!.operationId, second.turns[0]!.operationId].sort())
      assert.deepEqual([...new Set(replyAtDone.values())], [false], 'neither line\'s reply post exists at its done event (the executor writes it after settle)')
      const replies = await waitFor(async () => (await facade.posts.page(room.id)).filter((post) => post.author.kind === 'bot'), (posts) => posts.length === 2, 'both replies')
      assert.deepEqual(replies.map((reply) => reply.turnOpId).sort(), [first.turns[0]!.operationId, second.turns[0]!.operationId].sort())
    } finally {
      await h.cleanup()
    }
  })

  it('design 011 / 009: a failure receipt for a busy asker forks too, and the fork\'s reply hands off again (handoffEvaluated)', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob', 'Carol'])
      const [alice, bob] = [bots[0]!.id, bots[1]!.id]
      let aliceBusy: (() => void) | undefined
      const aliceGate = new Promise<string>((resolve) => { aliceBusy = () => { resolve('later') } })
      let bobFails: (() => void) | undefined
      const bobGate = new Promise<string>((resolve) => { bobFails = () => { resolve('fail') } })
      h.backend.script = ((botId: string, input: { readonly trigger: { readonly kind: string }; readonly body: string }) => {
        if (botId === bob) return bobGate.then(() => { throw new TurnFailed('boom-target') })
        if (botId !== alice) return Promise.resolve('ok')
        if (input.trigger.kind === 'handoff_failed') return Promise.resolve('@Carol look at this')
        return input.body.includes('and this') ? aliceGate : Promise.resolve('@Bob please')
      }) as ReplyScript
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.filter((delivery) => delivery.botId === bob).length, (n) => n === 1, 'Bob woken')
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice and this', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.filter((delivery) => delivery.botId === alice).length, (n) => n === 2, 'Alice busy with her second post')
      bobFails!()
      const receipts = () => facade.turns.list(room.id).filter((turn) => turn.botId === alice && turn.trigger.kind === 'handoff_failed')
      await waitFor(receipts, (list) => list.length === 1 && list[0]!.state === 'done', 'the receipt forked and done')
      const receipt = receipts()[0]!
      assert.equal(h.backend.openForks[0]!.fork?.turnOpId, receipt.operationId)
      assert.ok(h.backend.deliveries.some((delivery) => delivery.botId === alice && delivery.input.trigger.kind === 'handoff_failed'))
      // The fork's reply @-ed Carol: the executor judged it for hand-off like any done turn and woke Carol.
      const carols = () => facade.turns.list(room.id).filter((turn) => turn.botId === bots[2]!.id && turn.trigger.kind === 'handoff')
      await waitFor(carols, (list) => list.length === 1 && list[0]!.state === 'done', 'Carol woken by the fork\'s reply')
      assert.equal(facade.turns.get(receipt.operationId)!.handoffEvaluated, true)
      aliceBusy!()
      await waitFor(() => facade.turns.list(room.id).map((turn) => turn.state), (states) => states.every((state) => state !== 'delivered' && state !== 'reserved'), 'every turn settled')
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
