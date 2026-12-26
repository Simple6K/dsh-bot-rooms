/**
 * #27: the stream's 「停止」 is one command, `turn.cancel`, wired to the Facade's human cancel — a delivered turn is
 * aborted through the backend and settles `cancelled` with the 「已取消」 system line; a reserved one (queued behind the
 * busy trunk, forks off) settles `cancelled` without ever being delivered; an unknown id is `TurnNotFound`. The
 * hand-off half (the receipt) is `turn-cancel-handoff.test.ts`, in a process of its own.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { TurnRecord } from '../../host/storage/records.ts'
import { TurnFailed } from '../../host/ports.ts'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, gatedScript, waitFor } from '../helpers/app-harness.ts'

describe('#27 turn.cancel through the API', () => {
  it('a delivered turn: aborted, settled cancelled, the 已取消 line names it; a reserved turn settles without a delivery; unknown id is TurnNotFound', async () => {
    const h = await createAppHarness({ maxForks: 0 })
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Halt' })
      const room = await app.facade.rooms.create({ name: 'stop-room', memberIds: [bot.id], replyMode: 'mentions' })
      gatedScript(h, [0])
      const first = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Halt go on', commandId: commandId() })
      const delivered = first.turns[0]!.operationId
      await waitFor(() => app.facade.turns.get(delivered)?.state, (state) => state === 'delivered', 'the first turn delivered')
      // Behind the busy trunk with forks off, the second turn waits as reserved (design 011).
      const second = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Halt and this too', commandId: commandId() })
      const queued = second.turns[0]!.operationId
      await waitFor(() => app.facade.turns.get(queued)?.state, (state) => state === 'reserved', 'the second turn reserved')
      const service = createApiService({ app, atSeq: () => 0, epoch: () => 'e' })

      assert.equal((await service.dispatch({ commandId: commandId(), type: 'turn.cancel', operationId: queued })).type, 'void')
      await waitFor(() => app.facade.turns.get(queued)?.state, (state) => state === 'cancelled', 'the reserved turn settled cancelled')

      assert.equal((await service.dispatch({ commandId: commandId(), type: 'turn.cancel', operationId: delivered })).type, 'void')
      await waitFor(() => app.facade.turns.get(delivered)?.state, (state) => state === 'cancelled', 'the delivered turn settled cancelled')
      // The 「已取消」 system line names the turn; its notice (the retryless `turn-cancelled` receipt kind) exists only for a hand-off (design 009).
      const line = await waitFor(
        async () => (await app.facade.posts.page(room.id)).find((post) => post.kind === 'system' && post.turnOpId === delivered),
        (post) => post !== undefined, 'the 已取消 system line',
      )
      assert.ok(line !== undefined)
      assert.match(line.text, /已取消（cancelled by user）/u)
      assert.equal(line.notice, undefined, 'a plain post-triggered turn has no receipt to carry')
      assert.equal(h.backend.deliveries.length, 1, 'the reserved turn never reached the backend')

      await assert.rejects(
        service.dispatch({ commandId: commandId(), type: 'turn.cancel', operationId: 'turn_nope' }),
        (error: unknown) => error instanceof BotRoomsError && error.code === 'TurnNotFound',
      )
      assert.equal((await service.dispatch({ commandId: commandId(), type: 'turn.cancel', operationId: delivered })).type, 'void', 'a settled turn is a no-op, like the Facade')
    } finally {
      await h.cleanup()
    }
  })

  it('a cancel that lands between `markDelivered` and the runtime registration is not lost: the delivery aborts the moment it registers', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Iris' })
      const room = await app.facade.rooms.create({ name: 'race-room', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = async () => 'ran to the end'
      // Hold `markDelivered`'s return once: the record already reads `delivered`, the runtime has no entry yet — the
      // window in which `cancel` used to find neither branch and do nothing.
      const table = app.storage.turns
      const realUpdate = table.update.bind(table)
      const gate = Promise.withResolvers<void>()
      let armed = true
      table.update = (async (key: string, fn: (current: TurnRecord) => TurnRecord) => {
        const result = await realUpdate(key, fn)
        if (armed && result.state === 'delivered') { armed = false; await gate.promise }
        return result
      }) as typeof table.update
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Iris go', commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => app.turns.recordOf(operationId)?.state, (state) => state === 'delivered', 'the record delivered, the runtime not yet registered')
      assert.equal(h.backend.deliveries.length, 0, 'the delivery has not reached the adapter yet')
      await app.facade.turns.cancel(operationId)
      gate.resolve()
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'cancelled', 'settled cancelled')
      const line = await waitFor(
        async () => (await app.facade.posts.page(room.id)).find((post) => post.kind === 'system' && post.turnOpId === operationId),
        (post) => post !== undefined, 'the 已取消 system line',
      )
      assert.ok(line !== undefined)
      assert.match(line.text, /已取消（cancelled by user）/u)
      assert.equal((await app.facade.posts.page(room.id)).some((post) => post.kind === 'message' && post.text === 'ran to the end'), false, 'the backend never answered')
    } finally {
      await h.cleanup()
    }
  })

  it('a cancel that read `reserved` but whose settlement finds `markDelivered` landed does not write over the live turn: it aborts the delivery instead', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Juno' })
      const room = await app.facade.rooms.create({ name: 'race-room-2', memberIds: [bot.id], replyMode: 'mentions' })
      gatedScript(h, [0]) // the turn hangs once it runs, so an abort that follows the mark is the one that ends it
      // Order the two writes of the race: `markDelivered`'s update is held until the cancel's settlement arrives, lands
      // first, and only then does the settlement's update run (it finds `delivered`). Before the fix the settlement wrote
      // `cancelled` over the live turn and nothing ever aborted it.
      const table = app.storage.turns
      const realUpdate = table.update.bind(table)
      const settleArrived = Promise.withResolvers<void>()
      const markLanded = Promise.withResolvers<void>()
      const reservedWrites = new Map<string, number>()
      let armed = true
      table.update = (async (key: string, fn: (current: TurnRecord) => TurnRecord) => {
        const n = armed && table.get(key)?.state === 'reserved' ? (reservedWrites.get(key) ?? 0) + 1 : 0
        if (n > 0) reservedWrites.set(key, n)
        if (n === 1) { await settleArrived.promise; const result = await realUpdate(key, fn); markLanded.resolve(); return result }
        if (n === 2) { armed = false; settleArrived.resolve(); await markLanded.promise }
        return realUpdate(key, fn)
      }) as typeof table.update
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Juno go', commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => reservedWrites.size, (size) => size === 1, 'markDelivered\'s write held')
      await app.facade.turns.cancel(operationId)
      assert.equal(app.turns.recordOf(operationId)?.state, 'delivered', 'the live turn was not written over')
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'cancelled', 'aborted once registered, settled by the executor')
      const line = await waitFor(
        async () => (await app.facade.posts.page(room.id)).find((post) => post.kind === 'system' && post.turnOpId === operationId),
        (post) => post !== undefined, 'the 已取消 system line',
      )
      assert.ok(line !== undefined)
      assert.match(line.text, /已取消（cancelled by user）/u)
      assert.equal((await app.facade.posts.page(room.id)).some((post) => post.kind === 'message' && post.text === 'ran to the end'), false, 'the backend never answered')
    } finally {
      await h.cleanup()
    }
  })

  it('a cancel of a turn that already ended is a no-op and leaves nothing behind: the retry of the same operationId runs to its end', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Kai'})
      const room = await app.facade.rooms.create({ name: 'ended-room', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = async () => { throw new TurnFailed('broke on its own') }
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Kai go', commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'failed', 'the turn failed on its own')
      await app.facade.turns.cancel(operationId)
      assert.equal(app.facade.turns.get(operationId)?.state, 'failed', 'nothing settled')
      h.backend.script = async () => 'retried fine'
      await app.facade.turns.retry(operationId)
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'done', 'the retry ran to its end')
      // The reply post lands after the settle that made the state `done`; wait for the post, not the state (a race under load).
      await waitFor(async () => (await app.facade.posts.page(room.id)).some((post) => post.kind === 'message' && post.text === 'retried fine'), (landed) => landed, 'the retry\'s reply post')
    } finally {
      await h.cleanup()
    }
  })

  it('cancelBot on a turn delivered per the record but not yet registered aborts it at registration (the structural cancel\'s window)', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Lux' })
      const room = await app.facade.rooms.create({ name: 'race-room-3', memberIds: [bot.id], replyMode: 'mentions' })
      gatedScript(h, [0])
      const table = app.storage.turns
      const realUpdate = table.update.bind(table)
      const gate = Promise.withResolvers<void>()
      let armed = true
      table.update = (async (key: string, fn: (current: TurnRecord) => TurnRecord) => {
        const result = await realUpdate(key, fn)
        if (armed && result.state === 'delivered') { armed = false; await gate.promise }
        return result
      }) as typeof table.update
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Lux go', commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => app.turns.recordOf(operationId)?.state, (state) => state === 'delivered', 'the record delivered, the runtime not yet registered')
      await app.turns.cancelBot(bot.id)
      assert.equal(app.facade.turns.get(operationId)?.state, 'cancelled', 'settled here, not through the executor')
      gate.resolve()
      await waitFor(() => h.backend.deliveries.length, (count) => count === 1, 'the delivery registered')
      await waitFor(() => h.backend.deliveries[0]?.signal.aborted, (aborted) => aborted === true, 'aborted at registration')
      assert.equal((await app.facade.posts.page(room.id)).some((post) => post.kind === 'message' && post.text === 'late'), false, 'the backend never answered')
    } finally {
      await h.cleanup()
    }
  })

  it('a cancel that lands after the delivery left the runtime but before the executor settled defers an abort; the retry must not inherit it', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const bot = await app.facade.bots.create({ name: 'Nia' })
      const room = await app.facade.rooms.create({ name: 'race-room-4', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = async () => { throw new TurnFailed('broke on its own') }
      // Hold the executor's settlement write: the record still reads `delivered`, the runtime entry is already gone.
      const table = app.storage.turns
      const realUpdate = table.update.bind(table)
      const gate = Promise.withResolvers<void>()
      let armed = true
      table.update = (async (key: string, fn: (current: TurnRecord) => TurnRecord) => {
        if (armed && table.get(key)?.state === 'delivered') { armed = false; await gate.promise }
        return realUpdate(key, fn)
      }) as typeof table.update
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Nia go', commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => armed, (stillArmed) => !stillArmed, 'the executor\'s settle held')
      assert.equal(app.facade.turns.get(operationId)?.state, 'delivered')
      await app.facade.turns.cancel(operationId)
      assert.equal(app.facade.turns.get(operationId)?.state, 'delivered', 'nothing to abort, nothing settled: the cancel is only remembered')
      gate.resolve()
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'failed', 'the executor settled failed')
      h.backend.script = async () => 'retried fine'
      await app.facade.turns.retry(operationId)
      await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'done', 'the retry inherited no abort')
    } finally {
      await h.cleanup()
    }
  })
})
