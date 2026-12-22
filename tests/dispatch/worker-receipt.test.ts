/**
 * Design 009 S4a (link 2, host/dispatch → rooms `worker-failed`): every settlement of a dispatch that is not a success —
 * the F12 budget (WF2), a run that ended without a report (WF3 / WF4), a failed `worker_done` (WF1) — tells the dispatch's
 * bot through a `worker_failed` receipt turn, reserved in the rooms executor before the human's line is written, so the
 * line's `receipt.state` is true when it lands (§4.2 ①–②, DW3 / DW5 / DW7, N5). The receipt body is S2's
 * (`tests/turns/worker-receipt-body.test.ts`); the edges (busy bot, failing receipt turn, full queues, who is told,
 * re-dispatch) are `worker-receipt-edges.test.ts`. The second describe is S4b: the 发 / 不发 table's remaining rows — the
 * human cancel sends (WF5), the structural cancels and a start that fails do not (WF7 / WF8), a restart sends (WF6), a
 * reserved receipt survives it (WF16), a paused bot is told (WF20), the delivery-time clear guard (WF18) and the Orca
 * guard of `dispatch.start` reached through the CLI (DW4).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { quoteTargetOf } from '../../client/stream/quoteTarget.ts'
import { createApiService } from '../../host/api/service.ts'
import { boardEntryOf, botToDto } from '../../host/api/dto.ts'
import { createCliDispatcher } from '../../host/cli/index.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { endPostsOf, instructionOf, logsOf, receiptDeliveries, receiptsOf, roomWith, runningWorker, setup, setupRestartable, triggerOf, waitReceipt, waitReceiptDelivery, waitReceiptLine, waitReceiptPosts, waitReceipts, workerCardOf } from './worker-receipt-helpers.ts'

describe('a settled dispatch tells its bot (design 009 S4a, link 2)', () => {
  it('(a) F12 → failed + a terminated card, then a worker_failed turn for B (trigger, id, depth 0), its body from the record and the card, and a receipt line with dispatchId / turnOpId that quotes to B', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 'fix the flaky test', 2)
    await waitFor(() => app.facade.dispatch.get(dispatchId)?.state, (state) => state === 'failed', 'the budget')
    assert.match(app.facade.dispatch.get(dispatchId)?.reason ?? '', /worker run exceeded 40 ms/u)
    const receipt = await waitReceipt(app, roomId, ada)
    const card = (await workerCardOf(app, roomId, dispatchId))!
    assert.deepEqual(triggerOf(receipt), { kind: 'worker_failed', roomId, dispatchId, cardPostId: card.id, outcome: 'failed' })
    assert.equal(receipt.operationId, `turn:dispatch:${dispatchId}`)
    assert.equal(receipt.depth, 0, 'the receipt is B\'s own turn (N8; its handoffEvaluated flag is pinned in (k) while it is still queued)')
    const delivery = await waitReceiptDelivery(built, ada)
    const instruction = instructionOf(delivery.input.body)
    assert.ok(instruction.includes(`Your worker (dispatch "${dispatchId}") failed — worker run exceeded 40 ms.`), instruction)
    assert.ok(instruction.includes('Task: "fix the flaky test"'), instruction)
    assert.ok(instruction.includes('Where: branch bot-rooms/'), instruction)
    assert.ok(instruction.includes('Last steps on its worker card:\n- step 1\n- step 2'), instruction)
    assert.ok(instruction.includes('Do not dispatch this task again unless you can change what made it fail'), instruction)
    const post = await waitReceiptLine(app, roomId, dispatchId)
    assert.equal(post.author.kind, 'system')
    assert.equal(post.dispatchId, dispatchId, 'the client nests the line into this dispatch\'s card (DW5)')
    assert.equal(post.turnOpId, receipt.operationId, 'only a notified receipt names its turn: the line quotes to B')
    assert.equal(post.text, '派工「fix the flaky test」失败：worker run exceeded 40 ms')
    assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'notified' } })
    // The card patch is the system command before the receipt: the card has left `running` when the line lands.
    assert.equal((await workerCardOf(app, roomId, dispatchId))?.card?.state, 'terminated')
    const quoted = quoteTargetOf(
      { id: post.id, kind: 'system', author: { kind: 'system' }, text: post.text, turnOpId: post.turnOpId },
      new Map([[receipt.operationId, boardEntryOf(app.turns.recordOf(receipt.operationId)!)]]),
      [botToDto(app.facade.bots.get(ada)!)],
    )
    assert.equal(quoted?.botId, ada)
    assert.equal(quoted?.name, 'Ada')
    assert.equal(logsOf(built, 'dispatch.receiptQueued').some((data) => data.dispatchId === dispatchId && data.botId === ada && data.outcome === 'failed'), true)
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'done', 'the receipt answered')
    assert.equal(app.facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'worker_failed').length, 1, 'one dispatch, one receipt (DW6)')
  })

  it('(b) sink idle → unknown; B is told the result is unknown and must not assume success (WF3)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    workers.sink(0).onStatus({ kind: 'open' })
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'running', 'open changes nothing')
    workers.sink(0).onStatus({ kind: 'idle' })
    await waitFor(() => app.facade.dispatch.get(dispatchId)?.state, (state) => state === 'unknown', 'unknown after idle')
    const receipt = await waitReceipt(app, roomId, ada)
    assert.equal(triggerOf(receipt).outcome, 'unknown')
    const delivery = await waitReceiptDelivery(built, ada)
    assert.ok(instructionOf(delivery.input.body).includes('ended with its result unknown — do not assume it succeeded, its branch may hold half-finished work — worker ended without worker_done.'), delivery.input.body)
    const post = await waitReceiptLine(app, roomId, dispatchId)
    assert.equal(post.text, '派工「t」状态未知（无回报）：worker ended without worker_done')
    assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'notified' } })
  })

  it('(c) sink error → unknown with the crash reason, cut to 300 code units on the line and in the body (WF4 / WF19)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    workers.sink(0).onStatus({ kind: 'error', reason: 'x'.repeat(LIMITS.handoffReceiptReasonMax * 2) })
    await waitFor(() => app.facade.dispatch.get(dispatchId)?.state, (state) => state === 'unknown', 'unknown after the crash')
    const receipt = await waitReceipt(app, roomId, ada)
    assert.equal(triggerOf(receipt).outcome, 'unknown')
    const post = await waitReceiptLine(app, roomId, dispatchId)
    const cut = `worker crashed: ${'x'.repeat(LIMITS.handoffReceiptReasonMax - 'worker crashed: '.length)}`
    assert.ok(post.text.endsWith(cut), post.text)
    assert.equal(post.text.includes(`${cut}x`), false)
    const delivery = await waitReceiptDelivery(built, ada)
    assert.ok(instructionOf(delivery.input.body).includes(`ended with its result unknown — do not assume it succeeded, its branch may hold half-finished work — ${cut}.`), delivery.input.body)
  })

  it('(e) a failed worker_done → a receipt, the item event stays without a mail and no wake turn follows; a succeeded one keeps the pump and makes no receipt (WF1 / DW4)', async (t) => {
    const built = await setup(t)
    const { app, backend } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const item = await app.facade.items.create({ roomId, ownerBotId: ada, title: 'ship it', actor: { kind: 'human' } })
    const wakes = (): number => backend.deliveries.filter((delivery) => delivery.input.trigger.kind === 'wake').length
    await waitFor(wakes, (count) => count === 1, 'the creation wake')
    const commented = (): Array<{ readonly mail: unknown }> => app.facade.items.events(item.id).filter((event) => event.kind === 'commented')
    const failed = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the build', itemId: item.id })
    await app.facade.dispatch.report(failed.id, { dispatchId: failed.id, subject: 'Failed: tests red', body: 'tests still red', outcome: 'failed' })
    assert.equal(commented().length, 1, 'the event is still written for the item\'s history')
    assert.equal(commented()[0]?.mail, null, 'but owes no mail: the receipt is the wake')
    const receipt = await waitReceipt(app, roomId, ada)
    assert.equal(triggerOf(receipt).outcome, 'failed')
    const delivery = await waitReceiptDelivery(built, ada)
    const instruction = instructionOf(delivery.input.body)
    assert.ok(instruction.includes('failed — tests still red.'), instruction)
    assert.ok(instruction.includes(`Item id: "${item.id}"`), instruction)
    assert.equal(wakes(), 1, 'no wake turn for the failed worker')
    const post = await waitReceiptLine(app, roomId, failed.id)
    assert.equal(post.text, '派工「fix the build」失败：tests still red')
    // Success is the pump's, unchanged (ADR-8): a mailed event, a wake turn, no receipt.
    const ok = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the docs', itemId: item.id })
    await app.facade.dispatch.report(ok.id, { dispatchId: ok.id, subject: 'fixed', body: 'did, found, remains' })
    assert.notEqual(commented()[1]?.mail, null)
    await waitFor(wakes, (count) => count === 2, 'the wake turn')
    await waitFor(() => app.facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'wake').every((turn) => turn.state === 'done'), (done) => done, 'the wake answered')
    assert.equal(receiptsOf(app, roomId).length, 1)
    assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 1)
  })

  it('(h) B removed from the room before the settlement → receipt absent, logged NotMember, no turn; the line still lands (WF10)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    await app.facade.rooms.removeMember(roomId, ada)
    await waitFor(() => app.facade.dispatch.get(dispatchId)?.state, (state) => state === 'failed', 'the budget')
    const post = await waitReceiptLine(app, roomId, dispatchId)
    assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'absent' } })
    assert.equal(post.turnOpId, undefined, 'no turn exists, so the line names none')
    assert.equal(receiptsOf(app, roomId).length, 0)
    assert.equal(logsOf(built, 'dispatch.receiptFailed').some((data) => data.dispatchId === dispatchId && data.code === 'NotMember'), true)
    assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 0)
  })

  it('(i) a full global count → receipt failed(GlobalTurnQueueFull), logged, no turn, the count back to 0 (WF11)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const filled = LIMITS.globalPendingTurnsMax
    assert.equal(app.facade.turns.addPending(filled), true)
    try {
      workers.sink(0).onStatus({ kind: 'idle' })
      await waitFor(() => app.facade.dispatch.get(dispatchId)?.state, (state) => state === 'unknown', 'unknown after idle')
      const post = await waitReceiptLine(app, roomId, dispatchId)
      assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'failed', detail: 'GlobalTurnQueueFull' } })
      assert.equal(logsOf(built, 'dispatch.receiptFailed').some((data) => data.dispatchId === dispatchId && data.code === 'GlobalTurnQueueFull'), true)
      assert.equal(receiptsOf(app, roomId).length, 0)
    } finally {
      app.facade.turns.releasePending(filled)
    }
    await waitFor(() => app.turns.pendingCount(), (count) => count === 0, 'the count is back to 0')
  })

  it('(i\') a turn-table write that throws a TypeError → the line still lands, receipt failed with the message, the log names the error, the settlement does not throw (WF11 / N5)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const storage = app.storage
    const create = storage.turns.create
    storage.turns.create = (() => { throw new TypeError('disk gone') }) as typeof storage.turns.create
    try {
      workers.sink(0).onStatus({ kind: 'idle' })
      await waitFor(() => logsOf(built, 'dispatch.settled').length, (count) => count === 1, 'the settlement completed')
      assert.equal(logsOf(built, 'dispatch.settleFailed').length, 0)
      const post = await waitReceiptLine(app, roomId, dispatchId)
      assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'failed', detail: 'TypeError: disk gone' } })
      assert.equal(logsOf(built, 'dispatch.receiptFailed').some((data) => data.dispatchId === dispatchId && data.code === 'TypeError' && String(data.error).includes('disk gone')), true)
      assert.equal(receiptsOf(app, roomId).length, 0)
    } finally {
      storage.turns.create = create
    }
  })

  it('(j) a repeated worker-failed command → still one receipt turn, a second line that says notified (WF9)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    workers.sink(0).onStatus({ kind: 'idle' })
    const first = await waitReceiptLine(app, roomId, dispatchId)
    const card = (await workerCardOf(app, roomId, dispatchId))!
    await app.facade.rooms.enqueue({ type: 'worker-failed', roomId, dispatchId, botId: ada, cardPostId: card.id, outcome: 'unknown', task: 't' }, 'system')
    const posts = await waitReceiptPosts(app, roomId, dispatchId, 2)
    assert.equal(receiptsOf(app, roomId).length, 1)
    assert.deepEqual(posts.map((post) => post.notice), [first.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'notified' } }])
    assert.deepEqual(posts.map((post) => post.turnOpId), [first.turnOpId, first.turnOpId])
  })

  it('(k) B busy → the receipt waits in B\'s FIFO, its line says notified, and it is delivered with the same facts when B is free (WF14)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    backend.script = ((_botId, input) => (input.trigger.kind === 'post' ? gate.then(() => 'late') : 'ok')) as typeof backend.script
    await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada hang', commandId: commandId() })
    await waitFor(() => backend.deliveries.filter((delivery) => delivery.botId === ada && delivery.input.trigger.kind === 'post'), (all) => all.length === 1, 'Ada busy')
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    const receipt = await waitReceipt(app, roomId, ada)
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'reserved', 'the receipt queued behind the busy bot')
    assert.equal(receiptDeliveries(built, ada).length, 0)
    // N8: B's own turn, not a hand-off — depth 0, no hand-off evaluation yet (read while it is still queued).
    assert.equal(app.turns.recordOf(receipt.operationId)?.depth, 0)
    assert.equal(app.turns.recordOf(receipt.operationId)?.handoffEvaluated, false)
    const post = await waitReceiptLine(app, roomId, dispatchId)
    assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'notified' } })
    release()
    const delivery = await waitReceiptDelivery(built, ada)
    assert.ok(instructionOf(delivery.input.body).includes('failed — worker run exceeded 40 ms.'), delivery.input.body)
    assert.equal(receipt.depth, 0)
    assert.equal(receiptsOf(app, roomId).length, 1)
  })
})

describe('who is told, per settlement path (design 009 S4b, link 2: DW3 / DW4 / DW8)', () => {
  it('(d) the human\'s cancel from the browser command → failed, a terminated card, the worker cancelled, and a cancelled receipt whose line says 已取消 (WF5)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't', 1)
    const service = createApiService({ app, atSeq: () => 0, epoch: () => 'epoch-1' })
    assert.deepEqual(await service.dispatch({ commandId: 'cancel-dispatch-1', type: 'dispatch.cancel', dispatchId, reason: 'too slow' }), { type: 'void' })
    assert.equal(app.facade.dispatch.get(dispatchId)?.reason, 'cancelled by the human: too slow')
    assert.deepEqual(workers.opened[0]?.cancels, ['cancelled by the human'], 'the worker session is cancelled once, after the settlement')
    const receipt = await waitReceipt(app, roomId, ada)
    assert.deepEqual(triggerOf(receipt), { kind: 'worker_failed', roomId, dispatchId, cardPostId: (await workerCardOf(app, roomId, dispatchId))?.id, outcome: 'cancelled' })
    const post = await waitReceiptLine(app, roomId, dispatchId)
    assert.equal(post.text, '派工「t」已取消：cancelled by the human: too slow')
    assert.deepEqual(post.notice, { kind: 'worker-failed', dispatchId, receipt: { botName: 'Ada', state: 'notified' } })
    assert.equal((await workerCardOf(app, roomId, dispatchId))?.card?.state, 'terminated')
    const delivery = await waitReceiptDelivery(built, ada)
    assert.ok(instructionOf(delivery.input.body).includes('was cancelled — cancelled by the human: too slow.'), delivery.input.body)
    assert.ok(instructionOf(delivery.input.body).includes('- step 1'), 'the steps buffered before the cancel are on the line\'s facts')
    assert.equal(logsOf(built, 'dispatch.settled').length, 1)
  })

  it('(f) structural cancels → the record failed, the card terminated, no receipt: clearHistory, bots.remove, room.remove (DW3 / WF8)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada, Grace: grace } } = await roomWith(app, 'Ada', 'Grace')
    backend.script = () => 'ok'
    const cleared = await runningWorker(built, { botId: ada, roomId }, 'cleared')
    await app.facade.rooms.clearHistory(roomId)
    assert.equal(app.facade.dispatch.get(cleared)?.state, 'failed')
    assert.equal(app.facade.dispatch.get(cleared)?.reason, 'cancelled by the human: history cleared')
    assert.equal((await workerCardOf(app, roomId, cleared))?.card?.state, 'terminated')
    // B3 is the bot's removal (design 002), which needs it out of the room first; its dispatch keeps running until then.
    const removed = await runningWorker(built, { botId: ada, roomId }, 'bot removed')
    await app.facade.rooms.removeMember(roomId, ada)
    assert.equal(app.facade.dispatch.get(removed)?.state, 'running', 'leaving the room does not end a worker')
    await app.facade.bots.remove(ada)
    assert.equal(app.facade.dispatch.get(removed)?.reason, 'cancelled by the human: bot removed')
    assert.equal((await workerCardOf(app, roomId, removed))?.card?.state, 'terminated')
    // R4 is the room's removal, which purges its records: its cancel is read from the log.
    await runningWorker(built, { botId: grace, roomId }, 'room removed')
    await app.facade.rooms.remove(roomId)
    // (The reason text is the cancel template's for all three callers — what differs is the receipt, below.)
    assert.deepEqual(logsOf(built, 'dispatch.settled').map((data) => [data.state, data.reason]), [['failed', 'cancelled by the human: history cleared'], ['failed', 'cancelled by the human: bot removed'], ['failed', 'cancelled by the human: room removed']])
    assert.deepEqual(workers.opened.map((worker) => worker.cancels.length), [1, 1, 1], 'every worker is still ended')
    assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 0)
    assert.equal(logsOf(built, 'dispatch.receiptFailed').length, 0, 'not even a refused reservation: no worker-failed command was sent')
    assert.equal(backend.deliveries.filter((delivery) => delivery.input.trigger.kind === 'worker_failed').length, 0)
    assert.equal(logsOf(built, 'dispatch.cancelFailed').length, 0)
  })

  it('(g) a dispatch that never starts is thrown to its caller and tells nobody: no worker backend, an openWorker that throws (WF7)', async (t) => {
    const bare = await setup(t, { workers: false })
    const { app } = bare
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    await assert.rejects(app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'no backend' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'BackendUnavailable')
    const failed = app.facade.dispatch.list(ada)[0]!
    assert.equal(failed.reason, 'no worker backend')
    assert.equal((await workerCardOf(app, roomId, failed.id))?.card?.state, 'failed')
    const spawned = await setup(t)
    spawned.workers.openError = new Error('spawn failed')
    const room = await roomWith(spawned.app, 'Ada')
    await assert.rejects(spawned.app.facade.dispatch.start(room.ids.Ada, { roomId: room.roomId, repo: '/repos/alpha', task: 'spawn' }), /spawn failed/u)
    assert.equal(spawned.app.facade.dispatch.list(room.ids.Ada)[0]?.reason, 'worker open failed: spawn failed')
    for (const [built, inRoom] of [[bare, roomId], [spawned, room.roomId]] as const) {
      assert.equal(receiptsOf(built.app, inRoom).length, 0)
      assert.equal(built.backend.deliveries.filter((delivery) => delivery.input.trigger.kind === 'worker_failed').length, 0)
      assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 0)
      assert.equal(logsOf(built, 'dispatch.receiptFailed').length, 0)
    }
  })

  it('(m) restart: a running dispatch recovers to unknown and its bot is told (WF6); a receipt reserved before the restart is replayed and delivered (WF16); dispose tells nobody', async (t) => {
    const r = await setupRestartable(t)
    const first = await r.build()
    const { roomId, ids: { Ada: ada } } = await roomWith(first, 'Ada')
    // Never released: the busy turn is what keeps the receipt reserved until the dispose ends it.
    const gate = new Promise<void>(() => undefined)
    r.backend.script = ((_botId, input) => (input.trigger.kind === 'post' ? gate.then(() => 'late') : 'ok')) as typeof r.backend.script
    await first.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada hang', commandId: commandId() })
    await waitFor(() => r.backend.deliveries.filter((delivery) => delivery.botId === ada && delivery.input.trigger.kind === 'post').length, (count) => count === 1, 'Ada busy')
    const interrupted = await runningWorker({ app: first }, { botId: ada, roomId }, 'interrupted')
    const running = await runningWorker({ app: first }, { botId: ada, roomId }, 'still running at the restart')
    r.workers.sink(0).onStatus({ kind: 'idle' })
    const queued = await waitReceipt(first, roomId, ada)
    await waitFor(() => first.facade.turns.get(queued.operationId)?.state, (state) => state === 'reserved', 'the receipt waits behind the busy bot')
    assert.equal(triggerOf(queued).dispatchId, interrupted)
    assert.equal(first.storage.turns.list().filter((record) => record.trigger.kind === 'worker_failed').length, 1, 'one receipt so far')
    await first.dispose()
    assert.deepEqual(r.workers.opened.map((worker) => worker.cancels), [[], ['plugin disposed']], 'dispose ends the live worker and settles nothing')
    assert.equal(logsOf(r, 'dispatch.receiptQueued').length, 1, 'dispose reserved no receipt')
    const second = await r.build()
    await waitFor(() => second.facade.dispatch.get(running)?.state, (state) => state === 'unknown', 'unknown after the restart')
    assert.equal(second.facade.dispatch.get(running)?.reason, 'host restarted')
    assert.equal((await workerCardOf(second, roomId, running))?.card?.state, 'unknown')
    const receipts = await waitReceipts(second, roomId, 2, ada)
    const recovered = receipts.find((turn) => triggerOf(turn).dispatchId === running)!
    assert.equal(triggerOf(recovered).outcome, 'unknown')
    assert.deepEqual(triggerOf(recovered).cardPostId, (await workerCardOf(second, roomId, running))?.id, 'the card written before the restart anchors the receipt')
    assert.equal(logsOf(r, 'turn.replay').length, 1, 'the reserved receipt was replayed (F17), not reserved again')
    assert.equal(logsOf(r, 'dispatch.receiptQueued').length, 2, 'one receipt per dispatch: the replayed one and the recovered one')
    const bodies = await waitFor(() => receiptDeliveries(r, ada).map((delivery) => instructionOf(delivery.input.body)), (all) => all.length === 2, 'both receipts delivered')
    assert.ok(bodies.some((body) => body.includes('— host restarted.') && body.includes('Task: "still running at the restart"')), bodies.join('\n---\n'))
    assert.ok(bodies.some((body) => body.includes('— worker ended without worker_done.') && body.includes('Task: "interrupted"')), bodies.join('\n---\n'))
    await waitFor(() => receipts.every((turn) => second.facade.turns.get(turn.operationId)?.state === 'done'), (done) => done, 'both answered')
    await second.dispose()
  })

  it('(n) a paused B still receives the receipt (DW8 / WF20)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app, backend } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    backend.script = () => 'ok'
    await app.facade.bots.update(ada, { paused: true })
    await runningWorker(built, { botId: ada, roomId }, 't')
    const receipt = await waitReceipt(app, roomId, ada)
    assert.equal(app.facade.bots.get(ada)?.paused, true, 'still paused when the receipt was reserved')
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'done', 'a paused bot is delivered to and answers all the same')
    assert.equal(receiptDeliveries(built, ada).length, 1)
    assert.equal(app.facade.bots.get(ada)?.paused, true)
  })

  it('(o) a receipt reserved between a clear\'s C2 and C5 is not delivered: the delivery-time guard settles it cancelled (history cleared) before any session opens (WF18 / K11)', async (t) => {
    const built = await setup(t)
    const { app, backend, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    const busy = new Promise<void>((resolve) => { release = resolve })
    backend.script = ((_botId, input) => (input.trigger.kind === 'post' ? busy.then(() => 'late') : 'ok')) as typeof backend.script
    const dispatchId = await runningWorker(built, { botId: ada, roomId }, 't')
    // The clear is held in C3 (a session close), past C2 and before C5 — the executor keeps running meanwhile.
    let pass: () => void = () => undefined
    const clearGate = new Promise<void>((resolve) => { pass = resolve })
    const forget = app.turns.forgetSession
    let closing = false
    app.turns.forgetSession = (async (botId: string, inRoom: string) => { closing = true; await clearGate; return forget(botId, inRoom) }) as typeof forget
    const clearing = app.facade.rooms.clearHistory(roomId)
    await waitFor(() => closing, (value) => value, 'the clear past C2')
    // A post lands in the window and keeps Ada busy, so the receipt can only queue behind it.
    await app.facade.rooms.post({ roomId, authorId: 'human', text: '@Ada hang', commandId: commandId() })
    await waitFor(() => backend.deliveries.filter((delivery) => delivery.botId === ada && delivery.input.trigger.kind === 'post').length, (count) => count === 1, 'Ada busy')
    workers.sink(0).onStatus({ kind: 'idle' })
    const receipt = await waitReceipt(app, roomId, ada)
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'reserved', 'the receipt queued')
    assert.equal(app.storage.rooms.get(roomId)?.clearPoint, undefined, 'reserved before the point exists (the C2–C5 window)')
    pass()
    await clearing
    app.turns.forgetSession = forget
    assert.notEqual(app.storage.rooms.get(roomId)?.clearPoint, undefined)
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'unknown', 'the dispatch settled before C3.5, so the clear did not take it')
    release()
    await waitFor(() => app.facade.turns.get(receipt.operationId)?.state, (state) => state === 'cancelled', 'cancelled at delivery')
    assert.equal(app.turns.recordOf(receipt.operationId)?.error, 'history cleared')
    assert.equal(receiptDeliveries(built, ada).length, 0, 'no session opened for the receipt')
    assert.equal(backend.opens.length, 1, 'only the post turn\'s session was ever opened')
    const posts = await waitFor(() => endPostsOf(app, roomId, receipt.operationId), (found) => found.length === 1, 'the 已取消 post')
    assert.equal(posts[0]?.text, 'Ada 的回合已取消（history cleared）')
    assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 1, 'the reservation itself was legitimate; the clear is what stopped the delivery')
  })

  it('(u) dispatch.start Orca guard (DW4), reached through the CLI verb: another bot\'s item → NotOwner, an unknown item → ItemNotFound, an item of another room → invalidRequest — no worktree, record or worker', async (t) => {
    const built = await setup(t)
    const { app, backend, worktree, workers } = built
    const { roomId, ids: { Ada: ada, Grace: grace } } = await roomWith(app, 'Ada', 'Grace')
    backend.script = () => 'ok'
    const item = await app.facade.items.create({ roomId, ownerBotId: ada, title: 'ship it', actor: { kind: 'human' } })
    const dispatch = createCliDispatcher({ app })
    const start = { botId: grace, roomId, repo: '/repos/alpha', task: 't' }
    await assert.rejects(dispatch('dispatch', { ...start, itemId: item.id }), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotOwner')
    await assert.rejects(dispatch('dispatch', { ...start, itemId: 'item-nope' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'ItemNotFound')
    const elsewhere = await app.facade.rooms.create({ name: 'elsewhere', memberIds: [grace], replyMode: 'mentions' })
    const own = await app.facade.items.create({ roomId: elsewhere.id, ownerBotId: grace, title: 'mine', actor: { kind: 'human' } })
    await assert.rejects(dispatch('dispatch', { ...start, itemId: own.id }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    assert.equal(worktree.prepares.length, 0, 'refused before any worktree was made')
    assert.equal(workers.opened.length, 0)
    assert.equal(app.facade.dispatch.list().length, 0)
    assert.equal(receiptsOf(app, roomId).length, 0)
    // The owner's own dispatch is admitted: the guard is the tool path's rule, not a ban on items.
    const started = await dispatch('dispatch', { botId: grace, roomId: elsewhere.id, repo: '/repos/alpha', task: 'mine', itemId: own.id }) as { readonly state: string }
    assert.equal(started.state, 'running')
    assert.equal(app.facade.dispatch.list(grace)[0]?.itemId, own.id)
  })
})
