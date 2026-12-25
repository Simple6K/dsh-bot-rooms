/**
 * Hand-off chain depth through the composition root (`DECISIONS.md` O): `handoffEval` reserves its targets before the
 * mails are committed, so a `handoff` turn's depth was 1 at every hop and the cap never fired on the host. The reserving
 * caller passes the depth now: a relay under the default cap stops at 3, under `handoffs.depthMax: 5` at 5; the decline
 * receipt keeps its source turn's depth; the 009 receipt continues the chain (source + 1) and its prose names the
 * configured cap; the mail ids of a relay stay bounded (O-2).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Turn } from '../../shared/domain/index.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness, type ReplyScript } from '../helpers/app-harness.ts'
import { BOOM, receiptsOf, waitReceipts } from './receipt-helpers.ts'

interface Relay {
  readonly bots: readonly string[]
  readonly roomId: string
}

interface RelayScript {
  /** The last bot's reply (it has nobody to name). */
  readonly lastReply?: string
  /** A bot (by name) whose every turn fails (`BOOM`). */
  readonly fail?: string
  /** The bot (by name) that declines every hand-off it is woken by. */
  readonly decline?: string
}

/** A room of `names` in `mentions` mode where each bot `@`-names the next; the human `@`-names the first. */
async function relay(h: AppHarness, names: readonly string[], script: RelayScript = {}): Promise<Relay> {
  const { facade } = h.app()
  const bots: string[] = []
  for (const name of names) bots.push((await facade.bots.create({ name })).id)
  const roomId = (await facade.rooms.create({ name: 'relay', memberIds: bots, replyMode: 'mentions' })).id
  const idOf = (name: string | undefined): string | undefined => (name === undefined ? undefined : bots[names.indexOf(name)])
  const fail = idOf(script.fail)
  const decline = idOf(script.decline)
  h.backend.script = ((botId, input) => {
    if (botId === fail) return BOOM()
    if (botId === decline) {
      // The target calls the handoff_reply tool from inside its turn (the tool is L4; the Facade call stands in).
      if (input.trigger.kind === 'handoff') void facade.handoff.reply(botId, input.trigger.mailId, false, 'too busy').catch((error: unknown) => { console.error(error) })
      return 'declined'
    }
    const index = bots.indexOf(botId)
    return index === names.length - 1 ? (script.lastReply ?? 'done, nobody') : `@${names[index + 1] ?? ''} please take this`
  }) as ReplyScript
  await facade.rooms.post({ roomId, authorId: 'human', text: `@${names[0] ?? ''} please`, commandId: commandId() })
  return { bots, roomId }
}

const handoffTurnsOf = (h: AppHarness, c: Relay, botId: string): Turn[] =>
  h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === botId && turn.trigger.kind === 'handoff')

/** The depth of each woken bot's hand-off turn, in relay order (`undefined` = a bot that was not woken). */
const depthsOf = (h: AppHarness, c: Relay): Array<number | undefined> => c.bots.slice(1).map((botId) => handoffTurnsOf(h, c, botId)[0]?.depth)

/** Every turn of the room is done and evaluated (the relay ran to its end, whatever the cap). */
const settleRelay = (h: AppHarness, c: Relay, count: number): Promise<readonly Turn[]> =>
  waitFor(() => h.app().facade.turns.list(c.roomId), (turns) => turns.length === count && turns.every((turn) => turn.state === 'done' && turn.handoffEvaluated), `${String(count)} turns done and evaluated`)

describe('hand-off chain depth (DECISIONS O-1)', () => {
  it('a 3-hop relay through the real composition root gets depths 1, 2, 3; the 4th @ wakes nobody under the default cap', async () => {
    const h = await createAppHarness()
    try {
      const c = await relay(h, ['Alice', 'Bob', 'Carol', 'Dave'], { lastReply: 'over to @Alice again' })
      const [alice, dave] = [c.bots[0]!, c.bots[3]!]
      await settleRelay(h, c, 4)
      assert.deepEqual(depthsOf(h, c), [1, 2, 3])
      const daves = handoffTurnsOf(h, c, dave)
      assert.deepEqual(daves[0]!.handedTo, [], 'depth 3 is the cap: Dave\'s @ names nobody (I5)')
      assert.equal(h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === alice).length, 1, 'Alice is not woken a second time')
      await tick()
      assert.equal(h.app().facade.turns.list(c.roomId).length, 4, 'no fifth turn after the executors drained')
    } finally {
      await h.cleanup()
    }
  })

  it('handoffs.depthMax 5: a 5-hop relay wakes everyone (depths 1..5) and the 6th @ wakes nobody', async () => {
    const h = await createAppHarness({ handoffDepthMax: 5 })
    try {
      const c = await relay(h, ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank'], { lastReply: 'over to @Alice again' })
      await settleRelay(h, c, 6)
      assert.deepEqual(depthsOf(h, c), [1, 2, 3, 4, 5])
      const franks = handoffTurnsOf(h, c, c.bots[5]!)
      assert.deepEqual(franks[0]!.handedTo, [], 'depth 5 is the configured cap')
      assert.equal(h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === c.bots[0]).length, 1)
      await tick()
      assert.equal(h.app().facade.turns.list(c.roomId).length, 6)
    } finally {
      await h.cleanup()
    }
  })

  it('a relay\'s mail ids stay bounded on the host path: two readable hops, the third hashed (O-2)', async () => {
    const h = await createAppHarness({ handoffDepthMax: 5 })
    try {
      const c = await relay(h, ['Alice', 'Bob', 'Carol', 'Dave', 'Erin'])
      await settleRelay(h, c, 5)
      const [alice, bob, carol] = c.bots as [string, string, string]
      const mailIds = c.bots.slice(1).map((botId) => {
        const trigger = handoffTurnsOf(h, c, botId)[0]!.trigger
        return trigger.kind === 'handoff' ? trigger.mailId : ''
      })
      assert.equal(mailIds[0], `${h.app().facade.turns.list(c.roomId).find((turn) => turn.botId === alice)!.operationId}:${bob}`)
      assert.equal(mailIds[1], `turn:mail:${mailIds[0]}:${carol}`)
      for (const [index, mailId] of mailIds.entries()) assert.ok(mailId.length <= LIMITS.mailIdMax, `hop ${String(index + 1)}`)
      assert.match(mailIds[2]!, /^[0-9a-f]{16}:/u)
      assert.equal(h.app().storage.mails.list().length, 4, 'every hop wrote its mail, hashed or not')
      for (const botId of c.bots.slice(1)) assert.notEqual(h.app().handoff.infoOf(mailIds[c.bots.indexOf(botId) - 1]!), undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('a decline receipt (handoff_result) keeps its source turn\'s depth: Bob at depth 1 gets his result turn at depth 1', async () => {
    const h = await createAppHarness()
    try {
      const c = await relay(h, ['Alice', 'Bob', 'Carol'], { decline: 'Carol' })
      const [bob] = c.bots.slice(1) as [string]
      const carol = c.bots[2]!
      const result = await waitFor(
        () => h.app().facade.turns.list(c.roomId).find((turn) => turn.botId === bob && turn.trigger.kind === 'handoff_result'),
        (turn) => turn !== undefined && turn.state === 'done',
        'Bob\'s handoff_result turn done',
      ) as Turn
      assert.deepEqual(depthsOf(h, c), [1, 2])
      assert.equal(result.depth, 1, 'the decliner was woken at depth 2; the asker\'s result turn is at the asker\'s own depth')
      assert.equal(result.handoffEvaluated, true, 'a result turn never hands off again (I5)')
      assert.equal(handoffTurnsOf(h, c, carol).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('a 009 receipt continues the chain at source + 1: Carol fails at depth 2 → Bob\'s receipt is depth 2, not capped', async () => {
    const h = await createAppHarness()
    try {
      const c = await relay(h, ['Alice', 'Bob', 'Carol'], { fail: 'Carol' })
      const bob = c.bots[1]!
      const [receipt] = await waitReceipts(h, { alice: bob, roomId: c.roomId }, 1)
      assert.deepEqual(depthsOf(h, c), [1, 2])
      assert.equal(receipt!.depth, 2, 'Bob (depth 1) + 1 = Carol\'s own depth (K4 / N3)')
      const delivery = await waitFor(() => h.backend.deliveries.find((entry) => entry.botId === bob && entry.input.trigger.kind === 'handoff_failed'), (found) => found !== undefined, 'the receipt delivered to Bob')
      assert.equal(delivery!.input.body.includes('depth limit'), false, 'depth 2 is under the default cap')
      await waitFor(() => h.app().facade.turns.get(receipt!.operationId)!.state, (state) => state === 'done', 'the receipt turn done')
      await waitFor(() => h.app().facade.turns.get(receipt!.operationId)!.handoffEvaluated, (flag) => flag === true, 'the receipt turn evaluated')
    } finally {
      await h.cleanup()
    }
  })

  it('the receipt prose names the configured cap: handoffs.depthMax 2 → the depth-2 receipt says 「depth limit (2)」 and its @ wakes nobody', async () => {
    const h = await createAppHarness({ handoffDepthMax: 2 })
    try {
      const c = await relay(h, ['Alice', 'Bob'], { fail: 'Bob' })
      const [alice, bob] = c.bots as [string, string]
      const receipts = await waitReceipts(h, { alice, roomId: c.roomId }, 2)
      assert.deepEqual(receipts.map((turn) => turn.depth), [1, 2])
      const bodies = await waitFor(
        () => h.backend.deliveries.filter((delivery) => delivery.botId === alice && delivery.input.trigger.kind === 'handoff_failed').map((delivery) => delivery.input.body),
        (list) => list.length === 2,
        'both receipts delivered',
      )
      assert.equal(bodies[0]!.includes('depth limit'), false)
      assert.ok(bodies[1]!.includes('This hand-off chain has reached its depth limit (2): an @ in your reply wakes nobody'), bodies[1])
      await waitFor(() => receiptsOf(h, { alice, roomId: c.roomId }).every((turn) => turn.state === 'done' && turn.handoffEvaluated), (done) => done, 'both receipts answered')
      await tick()
      assert.equal(handoffTurnsOf(h, c, bob).length, 2, 'the depth-2 receipt woke nobody')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
