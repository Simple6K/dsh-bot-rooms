/**
 * Design 009 S2 (link 1, host/turns): a `handoff_failed` turn continues the chain (depth = asker's turn + 1,
 * N3), its body is built from the frozen trigger plus the target's record / ring (§4.1 ⑤, N4), a retry of a
 * receipt keeps `handoffEvaluated` false and its depth, and the delivery-time clear-point guard (K11, N6) ends
 * every non-post turn that hangs on a pre-clear post before a session opens. The producer side is S3 (`rooms`,
 * `tests/handoff/handoff-receipt.test.ts`); here Bob's own end is a silent cancel, so `rooms` owes no receipt of
 * its own and the tests reserve the receipt by hand to steer its delivery.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { HANDOFF_REPLY_TOOL } from '../../shared/domain/index.ts'
import type { HandoffFailedTrigger, Turn } from '../../shared/domain/index.ts'
import { mailKey } from '../../host/handoff/index.ts'
import { TurnCancelled, TurnFailed } from '../../host/ports.ts'
import { turnKey } from '../../host/storage/records.ts'
import { commandId, createAppHarness, gatedScript, tick, waitFor, type AppHarness, type Delivery, type ReplyScript } from '../helpers/app-harness.ts'

interface Chain {
  readonly alice: string
  readonly bob: string
  readonly roomId: string
}

/** A structural cancel: K3's silent set, so `rooms` (S3) reserves no receipt for it. */
const SILENT = (): never => { throw new TurnCancelled('session closed') }

/** Alice asks, Bob is woken; every Bob delivery signals one tool line first so its ring has a step to quote. */
async function chain(h: AppHarness, bobEnds: ReplyScript = SILENT): Promise<Chain> {
  const { facade } = h.app()
  const alice = (await facade.bots.create({ name: 'Alice' })).id
  const bob = (await facade.bots.create({ name: 'Bob' })).id
  const roomId = (await facade.rooms.create({ name: 'R', memberIds: [alice, bob], replyMode: 'mentions' })).id
  h.backend.script = ((botId, input) => {
    if (botId === alice) return input.trigger.kind === 'post' ? '@Bob please' : '@Bob again'
    h.backend.toolStart(bob, 'call-1', 'Read', 'file.txt')
    return bobEnds(botId, input)
  }) as ReplyScript
  await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
  await waitFor(() => nextEndedOf(h, { bob, roomId }, new Set()), (turn) => turn !== undefined, 'Bob woken and ended')
  return { alice, bob, roomId }
}

const handoffsOf = (h: AppHarness, c: Pick<Chain, 'bob' | 'roomId'>): Turn[] =>
  h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === c.bob && turn.trigger.kind === 'handoff')

/** The next ended hand-off turn of Bob that `seen` does not hold yet (list order is not creation order). */
const nextEndedOf = (h: AppHarness, c: Pick<Chain, 'bob' | 'roomId'>, seen: ReadonlySet<string>): Turn | undefined =>
  handoffsOf(h, c).find((turn) => (turn.state === 'failed' || turn.state === 'cancelled') && !seen.has(turn.operationId))

/**
 * What S3's `turnFinished` freezes into the trigger for a failure: the settlement's outcome, reason, attempts and
 * time. The outcome / reason are a failure's although Bob's own end here is silent (see `SILENT`): the body reads
 * only the trigger, so the fixture states the fact the receipt carries.
 */
function receiptOf(h: AppHarness, target: Turn): HandoffFailedTrigger {
  const record = h.app().turns.recordOf(target.operationId)!
  return {
    kind: 'handoff_failed', roomId: target.roomId, mailId: target.trigger.kind === 'handoff' ? target.trigger.mailId : '', targetName: 'Bob',
    outcome: 'failed', error: 'boom-target', attempts: record.attempts, settledAt: record.updatedAt,
  }
}

async function reserve(h: AppHarness, trigger: HandoffFailedTrigger, asker: string, push = true): Promise<Turn> {
  const turn = (await h.app().turns.reserve(trigger, [asker]))[0] as Turn
  if (push) await h.app().turns.pushFifo([turn])
  return turn
}

const receiptDeliveries = (h: AppHarness, asker: string): Delivery[] =>
  h.backend.deliveries.filter((delivery) => delivery.botId === asker && delivery.input.trigger.kind === 'handoff_failed')

/** The instruction after the quoted history: where the receipt's own words are. */
const instructionOf = (delivery: Delivery): string => delivery.input.body.split('\n</quoted_room_history>\n')[1] ?? ''

const STEPS = 'Last steps of its turn:\n- tool: Read · file.txt'

describe('a hand-off receipt turn through host/turns (design 009 S2)', () => {
  it('(p) depth = the asker\'s turn + 1, handoffEvaluated false, and the body carries target / outcome / reason / last steps / the one-@ rule — no handoff_reply instruction', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h)
      const target = nextEndedOf(h, c, new Set())!
      const receipt = await reserve(h, receiptOf(h, target), c.alice)
      assert.equal(h.app().turns.recordOf(receipt.operationId)?.handoffEvaluated, false)
      assert.equal(receipt.depth, 1, 'the asker\'s turn was depth 0')
      await waitFor(() => receiptDeliveries(h, c.alice).length, (count) => count === 1, 'the receipt delivered')
      const input = receiptDeliveries(h, c.alice)[0]!.input
      const instruction = instructionOf(receiptDeliveries(h, c.alice)[0]!)
      assert.ok(instruction.includes('The turn you asked Bob to take with @Bob failed — boom-target.'), instruction)
      assert.ok(instruction.includes(STEPS), instruction)
      assert.ok(instruction.includes('@ exactly one member'), instruction)
      assert.equal(instruction.includes(HANDOFF_REPLY_TOOL), false)
      assert.equal(instruction.includes('depth limit'), false, 'depth 1 is not capped')
      assert.ok(input.body.includes('The members you can address, by their full names: @Bob.'), 'the roster is kept')
    } finally {
      await h.cleanup()
    }
  })

  it('(p) a retry of a failed receipt keeps handoffEvaluated false and its depth and clears the error; the F13 guard refuses it once the room is cleared', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h)
      h.backend.script = ((_botId, input) => {
        if (input.trigger.kind === 'handoff_failed') throw new TurnFailed('receipt-boom')
        return 'ok'
      }) as ReplyScript
      const receipt = await reserve(h, receiptOf(h, nextEndedOf(h, c, new Set())!), c.alice)
      await waitFor(() => h.app().turns.get(receipt.operationId)?.state, (state) => state === 'failed', 'the receipt itself failed')
      assert.equal(h.app().turns.recordOf(receipt.operationId)?.error, 'receipt-boom')
      await h.app().facade.turns.retry(receipt.operationId)
      const record = h.app().turns.recordOf(receipt.operationId)!
      assert.equal(record.state, 'reserved')
      assert.equal(record.handoffEvaluated, false)
      assert.equal(record.depth, 1)
      assert.equal(record.error, undefined)
      await waitFor(() => receiptDeliveries(h, c.alice).length, (count) => count === 2, 'the retried receipt delivered')
      assert.ok(instructionOf(receiptDeliveries(h, c.alice)[1]!).includes('failed — boom-target.'), 'the facts still come from the trigger')

      await h.app().facade.rooms.clearHistory(c.roomId)
      await assert.rejects(h.app().turns.retry(receipt.operationId), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    } finally {
      await h.cleanup()
    }
  })

  it('(p) N4 / F13 / F14: a target retried since the settlement is only noted (done / running / failed again) and its ring is not read', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h)
      const target = nextEndedOf(h, c, new Set())!
      const receipt = await reserve(h, receiptOf(h, target), c.alice, false)
      h.backend.script = ((botId) => {
        if (botId === c.bob) h.backend.toolStart(botId, 'call-2', 'Edit', 'x.ts')
        return 'ok'
      }) as ReplyScript
      await h.app().facade.turns.retry(target.operationId)
      await waitFor(() => h.app().turns.get(target.operationId)?.state, (state) => state === 'done', 'the retry completed')
      await h.app().turns.pushFifo([receipt])
      await waitFor(() => receiptDeliveries(h, c.alice).length, (count) => count === 1, 'the receipt delivered')
      const body = receiptDeliveries(h, c.alice)[0]!.input.body
      assert.ok(body.includes('The human has retried Bob since, and that retry completed.'), body)
      assert.equal(body.includes('Last steps of its turn:'), false, 'the ring belongs to the retry')
    } finally {
      await h.cleanup()
    }
    const running = await createAppHarness()
    try {
      const c = await chain(running)
      const target = nextEndedOf(running, c, new Set())!
      const receipt = await reserve(running, receiptOf(running, target), c.alice, false)
      // Delivery 2 (Alice 0, Bob 1) is the retry's: it hangs, so the target stays `delivered`.
      const { release } = gatedScript(running, [2])
      await running.app().facade.turns.retry(target.operationId)
      await waitFor(() => running.app().turns.get(target.operationId)?.state, (state) => state === 'delivered', 'the retry is running')
      await running.app().turns.pushFifo([receipt])
      await waitFor(() => receiptDeliveries(running, c.alice).length, (count) => count === 1, 'the receipt delivered')
      const body = receiptDeliveries(running, c.alice)[0]!.input.body
      assert.ok(body.includes('The human has retried Bob since; that retry is queued or running now.'), body)
      assert.equal(body.includes('Last steps of its turn:'), false)
      release()
    } finally {
      await running.cleanup()
    }
    const again = await createAppHarness()
    try {
      const c = await chain(again)
      const target = nextEndedOf(again, c, new Set())!
      const receipt = await reserve(again, receiptOf(again, target), c.alice, false)
      await again.app().facade.turns.retry(target.operationId)
      // `attempts` becomes 2 when the retry is DELIVERED, not when it fails: wait for both, or the receipt can be
      // built while the retry still runs and read 「queued or running」 instead of 「failed too」 (a load-dependent flake).
      await waitFor(() => { const state = again.app().turns.get(target.operationId)?.state; return again.app().turns.recordOf(target.operationId)?.attempts === 2 && (state === 'failed' || state === 'cancelled') }, (ended) => ended, 'the retry ended without finishing (a retried-then-cancelled target reads as failed)')
      await again.app().turns.pushFifo([receipt])
      await waitFor(() => receiptDeliveries(again, c.alice).length, (count) => count === 1, 'the receipt delivered')
      const body = receiptDeliveries(again, c.alice)[0]!.input.body
      assert.ok(body.includes('The human has retried Bob since, and that retry failed too.'), body)
      assert.equal(body.includes('Last steps of its turn:'), false, 'the retry\'s ring is not quoted either')
    } finally {
      await again.cleanup()
    }
  })

  it('(p) F21: a missing mail takes the target\'s name from the trigger, a missing target record omits the note — neither throws', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h)
      const target = nextEndedOf(h, c, new Set())!
      const trigger = receiptOf(h, target)
      await h.app().storage.mails.delete(mailKey(trigger.mailId))
      await h.app().storage.turns.delete(turnKey(target.operationId))
      const receipt = await reserve(h, trigger, c.alice)
      await waitFor(() => receiptDeliveries(h, c.alice).length, (count) => count === 1, 'the receipt delivered')
      const instruction = instructionOf(receiptDeliveries(h, c.alice)[0]!)
      assert.ok(instruction.includes('The turn you asked Bob to take with @Bob failed — boom-target.'), instruction)
      assert.equal(instruction.includes('retried'), false)
      assert.equal(receipt.depth, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('(h) N3: each receipt is one level deeper than the asker\'s turn it answers; at the cap the body says so and the asker\'s @ wakes nobody', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h)
      const seen = new Set<string>()
      const depths: number[] = []
      for (let level = 1; level <= 3; level += 1) {
        const target = (await waitFor(() => nextEndedOf(h, c, seen), (turn) => turn !== undefined, `Bob's failed hand-off ${String(level)}`))!
        seen.add(target.operationId)
        const receipt = await reserve(h, receiptOf(h, target), c.alice)
        depths.push(h.app().facade.turns.get(receipt.operationId)!.depth)
        await waitFor(() => receiptDeliveries(h, c.alice).length, (count) => count === level, 'the receipt delivered')
      }
      assert.deepEqual(depths, [1, 2, 3])
      const bodies = receiptDeliveries(h, c.alice).map((delivery) => instructionOf(delivery))
      assert.equal(bodies[0]!.includes('depth limit'), false)
      assert.equal(bodies[1]!.includes('depth limit'), false)
      assert.ok(bodies[2]!.includes('This hand-off chain has reached its depth limit (3): an @ in your reply wakes nobody'), bodies[2])
      await waitFor(() => h.app().turns.recordOf(receiptDeliveries(h, c.alice)[2]!.input.operationId)?.handoffEvaluated, (flag) => flag === true, 'the capped receipt was evaluated')
      await tick()
      assert.equal(handoffsOf(h, c).length, 3, 'the @ in the depth-3 receipt woke nobody')
    } finally {
      await h.cleanup()
    }
  })

  it('(q) K11 / N6: a receipt reserved after the clear point is cancelled at delivery — no session, no delivery, pendingCount 0, the notice lands; a handoff_result under the point likewise, a wake never', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns } = h.app()
      const c = await chain(h)
      const target = nextEndedOf(h, c, new Set())!
      await facade.rooms.clearHistory(c.roomId)
      const opens = h.backend.opens.length
      const deliveries = h.backend.deliveries.length

      const receipt = await reserve(h, receiptOf(h, target), c.alice)
      await waitFor(() => turns.get(receipt.operationId)?.state, (state) => state === 'cancelled', 'cancelled before any open')
      assert.equal(turns.recordOf(receipt.operationId)?.error, 'history cleared')
      assert.equal(h.backend.opens.length, opens, 'no session was opened for it')
      assert.equal(h.backend.deliveries.length, deliveries, 'nothing was delivered')
      await waitFor(() => facade.posts.page(c.roomId), (posts) => posts.some((post) => post.author.kind === 'system' && post.text === 'Alice 的回合已取消（history cleared）'), 'the rooms side lands the cancel notice')
      assert.equal(turns.pendingCount(), 0)
      assert.equal(turns.slotOf(c.alice, c.roomId), undefined)

      // A decline for a pre-clear hand-off: its result turn's seq is the source turn's trigger post — under the point.
      await facade.handoff.reply(c.bob, target.trigger.kind === 'handoff' ? target.trigger.mailId : '', false, 'no time')
      const result = await waitFor(() => turns.list(c.roomId).find((turn) => turn.botId === c.alice && turn.trigger.kind === 'handoff_result'), (turn) => turn !== undefined, 'the result turn reserved') as Turn
      await waitFor(() => turns.get(result.operationId)?.state, (state) => state === 'cancelled', 'the result turn cancelled at delivery')
      assert.equal(turns.recordOf(result.operationId)?.error, 'history cleared')
      assert.equal(h.backend.opens.length, opens)

      // A wake has no post to anchor on: never blocked.
      const wake = (await turns.reserve({ kind: 'wake', roomId: c.roomId, eventId: 'evt-1' }, [c.alice]))[0] as Turn
      await turns.pushFifo([wake])
      await waitFor(() => h.backend.deliveries.filter((delivery) => delivery.input.trigger.kind === 'wake').length, (count) => count === 1, 'the wake delivered')
      // Not an immediate read: a delivery alone leaves the wake `delivered` (its reservation held) until its reply settles it.
      await waitFor(() => turns.pendingCount(), (count) => count === 0, 'the wake\'s reservation returned')
    } finally {
      await h.cleanup()
    }
  })
})
