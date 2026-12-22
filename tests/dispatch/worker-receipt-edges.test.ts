/**
 * Design 009 S4a (link 2), the edges: a receipt turn that fails itself (WF17), a full system queue (WF12) and a failing
 * line write (WF13) never break the settlement, only B is told (D1 / N7), B's reply to its receipt wakes others like any
 * turn (N8) and B may dispatch again from it (DW6 / DW9). The main flow is `worker-receipt.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Turn } from '../../shared/domain/index.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { TurnFailed } from '../../host/ports.ts'
import { tick, waitFor } from '../helpers/app-harness.ts'
import { endPostsOf, instructionOf, logsOf, receiptDeliveries, receiptPostsOf, receiptsOf, roomWith, runningWorker, setup, triggerOf, waitReceipt, waitReceiptPosts, waitReceipts } from './worker-receipt-helpers.ts'

describe('the edges of a worker receipt (design 009 S4a, link 2)', () => {
  it('(l) B\'s receipt turn failing is a plain failure post with turn-failed and produces no receipt: the chain ends here (WF17 / N7)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = ((_botId, input) => {
      if (input.trigger.kind === 'worker_failed') throw new TurnFailed('receipt-boom')
      return 'ok'
    }) as typeof backend.script
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    workers.sink(0).onStatus({ kind: 'idle' })
    const receipt = await waitReceipt(app, roomId, ada)
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'unknown')
    const posts = await waitFor(() => endPostsOf(app, roomId, receipt.operationId), (list) => list.length === 1, 'the receipt turn\'s failure post')
    assert.deepEqual(posts[0]?.notice, { kind: 'turn-failed', turnOpId: receipt.operationId })
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'failed', 'the receipt turn failed')
    await tick()
    assert.equal(receiptsOf(app, roomId).length, 1, 'a receipt is never answered with a receipt')
    assert.equal(app.facade.dispatch.list(ada).length, 1)
    assert.equal(receiptDeliveries(built, ada).length, 1)
  })

  it('(p) a full system queue → the card patch and the receipt are each refused and each logged, the settlement completes without throwing (WF12)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const posts = app.facade.posts
    const append = posts.append
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let hanging = false
    posts.append = (async (id: string, post: Parameters<typeof append>[1]) => {
      if (post.text === 'HANG') { hanging = true; await gate }
      return append(id, post)
    }) as typeof posts.append
    try {
      const held = app.facade.rooms.enqueue({ type: 'system-post', roomId, text: 'HANG' }, 'system')
      await waitFor(() => hanging, (value) => value, 'the executor held by one post write')
      const queued = Array.from({ length: LIMITS.roomSystemQueueMax * 2 }, (_, index) =>
        app.facade.rooms.enqueue({ type: 'system-post', roomId, text: `filler ${String(index)}` }, 'system').catch(() => undefined))
      await assert.rejects(app.facade.rooms.enqueue({ type: 'system-post', roomId, text: 'one too many' }, 'system'), (error: unknown) => (error as { code?: string }).code === 'RoomQueueFull', 'the queue is full')
      workers.sink(0).onStatus({ kind: 'idle' })
      await waitFor(() => logsOf(built, 'dispatch.settled'), (entries) => entries.some((data) => data.dispatchId === dispatchId), 'the settlement completed')
      assert.equal(logsOf(built, 'dispatch.settleFailed').length, 0, 'a refused card patch is not the settlement\'s failure')
      assert.ok(logsOf(built, 'dispatch.cardPatchFailed').some((data) => data.dispatchId === dispatchId && String(data.reason).includes('RoomQueueFull')), 'the card patch has its own log line')
      assert.deepEqual(logsOf(built, 'dispatch.receiptFailed').map((data) => [data.dispatchId, data.code]), [[dispatchId, 'RoomQueueFull']])
      assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 0)
      assert.equal(receiptsOf(app, roomId).length, 0)
      release()
      await Promise.all([held, ...queued])
      assert.equal((await receiptPostsOf(app, roomId, dispatchId)).length, 0, 'no line, no receipt: the card\'s badge is what the human has')
    } finally {
      release()
      posts.append = append
    }
  })

  it('(p\') the F12 budget under a full system queue → the dispatch settles, the worker is still cancelled, the refusal is logged, never an unhandled rejection (WF12)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 500 })
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const posts = app.facade.posts
    const append = posts.append
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let hanging = false
    posts.append = (async (id: string, post: Parameters<typeof append>[1]) => {
      if (post.text === 'HANG') { hanging = true; await gate }
      return append(id, post)
    }) as typeof posts.append
    try {
      const held = app.facade.rooms.enqueue({ type: 'system-post', roomId, text: 'HANG' }, 'system')
      await waitFor(() => hanging, (value) => value, 'the executor held by one post write')
      const queued = Array.from({ length: LIMITS.roomSystemQueueMax * 2 }, (_, index) =>
        app.facade.rooms.enqueue({ type: 'system-post', roomId, text: `filler ${String(index)}` }, 'system').catch(() => undefined))
      await assert.rejects(app.facade.rooms.enqueue({ type: 'system-post', roomId, text: 'one too many' }, 'system'), (error: unknown) => (error as { code?: string }).code === 'RoomQueueFull', 'the queue is full')
      await waitFor(() => logsOf(built, 'dispatch.settled'), (entries) => entries.some((data) => data.dispatchId === dispatchId), 'the budget settlement completed while the queue is full')
      assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'failed')
      assert.deepEqual(workers.opened[0]?.cancels, ['timeout'], 'the worker is cancelled although its card patch was refused')
      assert.equal(logsOf(built, 'dispatch.settleFailed').length, 0)
      assert.ok(logsOf(built, 'dispatch.cardPatchFailed').some((data) => data.dispatchId === dispatchId))
      assert.deepEqual(logsOf(built, 'dispatch.receiptFailed').map((data) => [data.dispatchId, data.code]), [[dispatchId, 'RoomQueueFull']])
      release()
      await Promise.all([held, ...queued])
    } finally {
      release()
      posts.append = append
    }
  })

  it('(q) A never receives: a second bot in the room gets neither a turn nor a delivery for B\'s worker failure (D1 / N7)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada, Grace: grace } } = await roomWith(app, 'Ada', 'Grace')
    backend.script = () => 'ok'
    await runningWorker(built, { botId: ada, roomId }, 't')
    const receipt = await waitReceipt(app, roomId, ada)
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'done', 'the receipt answered')
    assert.equal(receiptsOf(app, roomId, grace).length, 0)
    assert.equal(app.facade.turns.list(roomId).filter((turn) => turn.botId === grace).length, 0)
    assert.equal(backend.deliveries.filter((delivery) => delivery.botId === grace).length, 0)
    assert.equal(receiptDeliveries(built, ada).length, 1)
  })

  it('(r) B\'s reply to its receipt is an ordinary turn: an @ in it wakes that member with a depth-1 hand-off turn (N8)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada, Cy: cy } } = await roomWith(app, 'Ada', 'Cy')
    backend.script = ((_botId, input) => (input.trigger.kind === 'worker_failed' ? '@Cy please' : 'ok')) as typeof backend.script
    await runningWorker(built, { botId: ada, roomId }, 't')
    const receipt = await waitReceipt(app, roomId, ada)
    const woken = await waitFor(() => app.facade.turns.list(roomId).find((turn) => turn.botId === cy && turn.trigger.kind === 'handoff'), (turn) => turn !== undefined, 'Cy woken by the receipt\'s reply') as Turn
    assert.equal(woken.depth, 1, 'from depth 0 the target is depth 1, like any post turn')
    await waitFor(() => app.facade.turns.get(receipt.operationId), (turn) => turn?.state === 'done' && turn.handoffEvaluated, 'the receipt evaluated as a turn')
    await waitFor(() => app.facade.turns.get(woken.operationId)?.state, (state) => state === 'done', 'Cy answered')
    assert.equal(backend.deliveries.filter((delivery) => delivery.botId === cy).length, 1)
  })

  it('(s) B dispatches again from its receipt turn → the new dispatch settles into a second receipt with its own id (DW6 / DW9)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let dispatched = 0
    backend.script = (async (botId, input) => {
      if (botId === ada && input.trigger.kind === 'worker_failed' && dispatched === 0) {
        dispatched += 1
        await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'again, with the fix' })
      }
      return 'ok'
    }) as typeof backend.script
    await runningWorker(built, { botId: ada, roomId }, 'first try')
    const receipts = await waitReceipts(app, roomId, 2, ada)
    assert.equal(new Set(receipts.map((turn) => turn.operationId)).size, 2, 'one receipt per dispatch')
    assert.deepEqual(receipts.map(triggerOf).map((trigger) => trigger.outcome), ['failed', 'failed'])
    assert.equal(dispatched, 1, 'the second receipt does not dispatch a third time')
    const bodies = await waitFor(() => receiptDeliveries(built, ada).map((delivery) => instructionOf(delivery.input.body)), (all) => all.length === 2, 'both receipts delivered')
    assert.ok(bodies.some((body) => body.includes('Task: "first try"')) && bodies.some((body) => body.includes('Task: "again, with the fix"')), bodies.join('\n---\n'))
    assert.equal(built.workers.opened.length, 2)
    assert.equal(app.facade.dispatch.list(ada).filter((record) => record.state === 'failed').length, 2)
    for (const dispatch of app.facade.dispatch.list(ada)) assert.equal((await waitReceiptPosts(app, roomId, dispatch.id)).length, 1)
  })

  it('(t) the line\'s write fails after the reservation → the receipt turn stays, the settlement does not throw, dispatch.receiptFailed is logged (WF13)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    // The receipt's delivery waits: only the line's write is under test here, not the reply's.
    backend.script = (async (_botId, input) => {
      if (input.trigger.kind === 'worker_failed') await gate
      return 'ok'
    }) as typeof backend.script
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const posts = app.facade.posts
    const append = posts.append
    posts.append = (() => { throw new TypeError('disk gone') }) as typeof posts.append
    try {
      workers.sink(0).onStatus({ kind: 'idle' })
      await waitFor(() => logsOf(built, 'dispatch.settled'), (entries) => entries.some((data) => data.dispatchId === dispatchId), 'the settlement completed')
      assert.equal(logsOf(built, 'dispatch.settleFailed').length, 0)
      assert.equal(logsOf(built, 'dispatch.receiptFailed').some((data) => data.dispatchId === dispatchId && data.code === 'TypeError' && String(data.error).includes('disk gone')), true)
      assert.equal(logsOf(built, 'dispatch.receiptQueued').some((data) => data.dispatchId === dispatchId), true, 'the reservation itself succeeded')
      assert.equal(receiptsOf(app, roomId).length, 1, 'B is still told')
      posts.append = append
      release()
      const receipt = receiptsOf(app, roomId)[0]!
      await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'done', 'the receipt delivered and answered')
      assert.equal((await receiptPostsOf(app, roomId, dispatchId)).length, 0, 'the human has the card\'s badge only')
    } finally {
      release()
      posts.append = append
    }
  })
})
