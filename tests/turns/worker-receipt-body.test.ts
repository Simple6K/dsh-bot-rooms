/**
 * Design 009 S2 (link 2, host/turns): a `worker_failed` turn is the bot's own turn (depth 0, N8), its body is
 * read back at delivery from the settled dispatch record and the worker card (§4.2 ③, WF21), a retry keeps
 * depth 0, and the worker card anchors the delivery-time clear-point guard (K11 / N6). The producer side
 * (host/dispatch → rooms `worker-failed`) is S4 (`tests/dispatch/worker-receipt.test.ts`); here the receipt is reserved by
 * hand, over a dispatch that was reported `succeeded` so that the producer keeps out of the way.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Turn, TurnTrigger } from '../../shared/domain/index.ts'
import { TurnFailed } from '../../host/ports.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { createAppHarness, waitFor, type AppHarness, type Delivery, type ReplyScript } from '../helpers/app-harness.ts'
import { FakeWorktree, FakeWorkers } from '../dispatch/helpers.ts'

type WorkerFailedTrigger = Extract<TurnTrigger, { readonly kind: 'worker_failed' }>

interface Settled {
  readonly botId: string
  readonly roomId: string
  readonly dispatchId: string
  readonly cardPostId: string | undefined
}

async function harness(): Promise<AppHarness> {
  return createAppHarness({ openWorker: new FakeWorkers().openWorker, worktree: new FakeWorktree() })
}

/**
 * A dispatch with `steps` card steps and `body` as its reason, settled — in the given room, or one bot's new room. It is
 * reported `succeeded` on purpose: a failed report reserves the bot's receipt itself since S4 (design 009 DW3), and
 * these cases reserve the receipt by hand to shape the trigger.
 */
async function settledDispatch(h: AppHarness, options: { readonly task: string; readonly body: string; readonly steps: number; readonly in?: { readonly botId: string; readonly roomId: string } }): Promise<Settled> {
  const { facade } = h.app()
  const botId = options.in?.botId ?? (await facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })).id
  const roomId = options.in?.roomId ?? (await facade.rooms.create({ name: 'W', memberIds: [botId], replyMode: 'mentions' })).id
  const dispatch = await facade.dispatch.start(botId, { roomId, repo: '/repos/alpha', task: options.task })
  for (let at = 1; at <= options.steps; at += 1) await facade.dispatch.progress(dispatch.id, { at, text: `step ${String(at)}` })
  await facade.dispatch.report(dispatch.id, { dispatchId: dispatch.id, subject: 'done', body: options.body, outcome: 'succeeded' })
  const stepsOf = async (): Promise<number> => {
    const card = (await facade.posts.page(roomId)).find((post) => post.dispatchId === dispatch.id && post.card?.type === 'worker')?.card
    return card?.type === 'worker' ? card.steps?.length ?? 0 : 0
  }
  await waitFor(stepsOf, (count) => count === options.steps, 'every step on the card')
  return { botId, roomId, dispatchId: dispatch.id, cardPostId: h.app().storage.dispatches.get(dispatch.id)?.progressPostId }
}

/** A dispatch that is still `running` (its worker never reported): the receipt's reason falls back to `unknown failure`. */
async function runningDispatch(h: AppHarness, in_: { readonly botId: string; readonly roomId: string }, task: string): Promise<Settled> {
  const dispatch = await h.app().facade.dispatch.start(in_.botId, { roomId: in_.roomId, repo: '/repos/alpha', task })
  return { ...in_, dispatchId: dispatch.id, cardPostId: h.app().storage.dispatches.get(dispatch.id)?.progressPostId }
}

async function reserve(h: AppHarness, trigger: WorkerFailedTrigger, botId: string, push = true): Promise<Turn> {
  const turn = (await h.app().turns.reserve(trigger, [botId]))[0] as Turn
  if (push) await h.app().turns.pushFifo([turn])
  return turn
}

const receiptDeliveries = (h: AppHarness, botId: string): Delivery[] =>
  h.backend.deliveries.filter((delivery) => delivery.botId === botId && delivery.input.trigger.kind === 'worker_failed')

/** The instruction after the quoted history: where the receipt's own words are. */
const instructionOf = (delivery: Delivery): string => delivery.input.body.split('\n</quoted_room_history>\n')[1] ?? ''

describe('a worker receipt turn through host/turns (design 009 S2)', () => {
  it('(r) depth 0 and handoffEvaluated false; the body reads the settled record and the card: task, outcome, reason, branch / worktree, the last 5 steps, the re-dispatch rule — no item id, no handoff_reply', async () => {
    const h = await harness()
    try {
      h.backend.script = () => 'ok'
      const settled = await settledDispatch(h, { task: 'fix the flaky test', body: 'tests still red', steps: 8 })
      const trigger: WorkerFailedTrigger = { kind: 'worker_failed', roomId: settled.roomId, dispatchId: settled.dispatchId, ...(settled.cardPostId === undefined ? {} : { cardPostId: settled.cardPostId }), outcome: 'failed' }
      const receipt = await reserve(h, trigger, settled.botId)
      assert.equal(receipt.depth, 0)
      assert.equal(h.app().turns.recordOf(receipt.operationId)?.handoffEvaluated, false)
      assert.equal(receipt.operationId, `turn:dispatch:${settled.dispatchId}`)
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 1, 'the receipt delivered')
      const input = receiptDeliveries(h, settled.botId)[0]!.input
      const instruction = instructionOf(receiptDeliveries(h, settled.botId)[0]!)
      assert.ok(instruction.includes(`Your worker (dispatch "${settled.dispatchId}") failed — tests still red.`), instruction)
      assert.ok(instruction.includes('Task: "fix the flaky test"'), instruction)
      const branch = h.app().facade.dispatch.get(settled.dispatchId)!.branch
      assert.ok(instruction.includes(`Where: branch ${branch}, worktree `), instruction)
      assert.equal(instruction.includes('Item id:'), false)
      assert.ok(instruction.includes(`Last steps on its worker card:\n${[4, 5, 6, 7, 8].map((at) => `- step ${String(at)}`).join('\n')}`), instruction)
      assert.equal(instruction.includes('- step 3'), false, 'only the last five steps')
      assert.ok(instruction.includes('Do not dispatch this task again unless you can change what made it fail'), instruction)
      assert.ok(instruction.includes('Do not @ other members for this worker.'), instruction)
      assert.equal(instruction.includes('handoff_reply'), false)
      assert.ok(input.body.includes('You are the only member of this group'), 'the room rules are kept')

      // The other two outcome words. A human cancel reserves the bot's receipt itself (design 009 DW3, S4b): the producer's
      // turn is read here, not reserved by hand — a hand reserve would race it for the same id.
      const cancelled = await runningDispatch(h, settled, 'cancelled one')
      await h.app().dispatch.cancel(cancelled.dispatchId, 'stop')
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 2, 'the cancelled receipt delivered')
      assert.ok(instructionOf(receiptDeliveries(h, settled.botId)[1]!).includes('was cancelled — cancelled by the human: stop'))
      const unknown = await runningDispatch(h, settled, 'unknown one')
      await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: unknown.dispatchId, outcome: 'unknown' }, settled.botId)
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 3, 'the unknown receipt delivered')
      assert.ok(instructionOf(receiptDeliveries(h, settled.botId)[2]!).includes('ended with its result unknown — do not assume it succeeded'), 'the outcome word comes from the trigger')
    } finally {
      await h.cleanup()
    }
  })

  it('(r) WF19 / WF21: the task and the reason are cut at delivery; a missing record degrades to (record gone) / unknown failure, a missing card to no steps — nothing throws', async () => {
    const h = await harness()
    try {
      h.backend.script = () => 'ok'
      const settled = await settledDispatch(h, { task: 't'.repeat(LIMITS.itemTitleMax + 50), body: 'r'.repeat(LIMITS.handoffReceiptReasonMax * 3), steps: 2 })
      // No cardPostId on the trigger (WF6: a dispatch that never got a card) → no steps, even though a card exists.
      const receipt = await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: settled.dispatchId, outcome: 'failed' }, settled.botId)
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 1, 'the receipt delivered')
      assert.equal(receipt.depth, 0)
      const instruction = instructionOf(receiptDeliveries(h, settled.botId)[0]!)
      assert.ok(instruction.includes(`Task: "${'t'.repeat(LIMITS.itemTitleMax)}"`), instruction)
      assert.equal(instruction.includes('t'.repeat(LIMITS.itemTitleMax + 1)), false)
      assert.ok(instruction.includes(`failed — ${'r'.repeat(LIMITS.handoffReceiptReasonMax)}.`), instruction)
      assert.equal(instruction.includes('r'.repeat(LIMITS.handoffReceiptReasonMax + 1)), false)
      assert.ok(instruction.includes('(No worker steps were recorded.)'), instruction)

      // Record gone (WF21): the facts degrade; the card is still read through cardPostId. Another dispatch, because the id is the receipt's.
      const lost = await settledDispatch(h, { task: 'lost', body: 'gone', steps: 2, in: settled })
      await h.app().storage.dispatches.delete(lost.dispatchId)
      const gone = await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: lost.dispatchId, outcome: 'failed', ...(lost.cardPostId === undefined ? {} : { cardPostId: lost.cardPostId }) }, settled.botId)
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 2, 'the receipt delivered')
      const degraded = instructionOf(receiptDeliveries(h, settled.botId)[1]!)
      assert.ok(degraded.includes(`Your worker (dispatch "${lost.dispatchId}") failed — unknown failure.`), degraded)
      assert.ok(degraded.includes('Task: "(record gone)"'), degraded)
      assert.equal(degraded.includes('Where:'), false)
      assert.ok(degraded.includes('- step 1\n- step 2'), degraded)
      assert.equal(gone.depth, 0)
      // A card that is not there (or a dispatch that never had one): no steps, no throw.
      const cardless = await settledDispatch(h, { task: 'cardless', body: 'red', steps: 1, in: settled })
      await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: cardless.dispatchId, outcome: 'failed', cardPostId: 'p_gone' }, settled.botId)
      await waitFor(() => receiptDeliveries(h, settled.botId).length, (count) => count === 3, 'the card-less receipt delivered')
      assert.ok(instructionOf(receiptDeliveries(h, settled.botId)[2]!).includes('(No worker steps were recorded.)'))
    } finally {
      await h.cleanup()
    }
  })

  it('(s) K11 / N6: a receipt whose worker card is under the clear point is cancelled at delivery — no session, nothing delivered, pendingCount 0, retry refused; a retry of a receipt keeps depth 0', async () => {
    const h = await harness()
    try {
      h.backend.script = ((_botId, input) => {
        if (input.trigger.kind === 'worker_failed') throw new TurnFailed('receipt-boom')
        return 'ok'
      }) as ReplyScript
      const settled = await settledDispatch(h, { task: 'first', body: 'red', steps: 1 })
      const second = await settledDispatch(h, { task: 'second', body: 'red again', steps: 0, in: settled })
      const { facade, turns } = h.app()
      const failed = await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: settled.dispatchId, outcome: 'failed' }, settled.botId)
      await waitFor(() => turns.get(failed.operationId)?.state, (state) => state === 'failed', 'the receipt itself failed')
      await facade.turns.retry(failed.operationId)
      assert.equal(turns.recordOf(failed.operationId)?.depth, 0)
      assert.equal(turns.recordOf(failed.operationId)?.handoffEvaluated, false)
      await waitFor(() => turns.get(failed.operationId)?.state, (state) => state === 'failed', 'the retry failed too')
      assert.equal(turns.recordOf(failed.operationId)?.attempts, 2)

      // The clear comes after both cards; the second receipt is reserved after it (what C2 misses, K11 catches).
      await facade.rooms.clearHistory(settled.roomId)
      const opens = h.backend.opens.length
      const deliveries = h.backend.deliveries.length
      const under = await reserve(h, { kind: 'worker_failed', roomId: settled.roomId, dispatchId: second.dispatchId, ...(second.cardPostId === undefined ? {} : { cardPostId: second.cardPostId }), outcome: 'failed' }, settled.botId)
      await waitFor(() => turns.get(under.operationId)?.state, (state) => state === 'cancelled', 'cancelled before any open')
      assert.equal(turns.recordOf(under.operationId)?.error, 'history cleared')
      assert.equal(h.backend.opens.length, opens, 'no session was opened for it')
      assert.equal(h.backend.deliveries.length, deliveries, 'nothing was delivered')
      await waitFor(() => facade.posts.page(settled.roomId), (posts) => posts.some((post) => post.author.kind === 'system' && post.text === 'Ada 的回合已取消（history cleared）'), 'the rooms side lands the cancel notice')
      assert.equal(turns.pendingCount(), 0)
      assert.equal(turns.slotOf(settled.botId, settled.roomId), undefined)
      // The F13 guard refuses a retry of that receipt too (its anchor is the card); the card-less first receipt has no anchor and is not refused.
      await assert.rejects(facade.turns.retry(under.operationId), (error: unknown) => (error as { code?: string }).code === 'invalidRequest')
      turns.refuseRetryBeforeClear(failed.operationId)
    } finally {
      await h.cleanup()
    }
  })
})
