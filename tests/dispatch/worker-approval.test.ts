/**
 * B · a worker's permission request reaches the room (`DECISIONS.md` B; product rule「worker 的权限请求进房间，变成挂在该派工
 * 进度卡上的审批卡；允许才放行；拒绝 / 超时 / 取消则拒绝；白名单命中不出卡」): through the real composition root
 * (`host/app` → `host/dispatch` → the rooms executor → `host/approval`) over the fake workers. The worker sink's `onApproval`
 * becomes an approval card post carrying the dispatch id; the human's `approval.decide` resolves what the adapter awaits —
 * allow (once, or 「总是允许此工具」 which writes the same allowlist a turn card writes), reject; the dispatch's cancel,
 * the F12 budget, a report and a worker that ends all answer the pending request `cancelled` and cancel its card; a
 * request after the settlement, or one whose card could not be written, is `unavailable` — never a hang, never a default allow.
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import type { ApprovalOutcome, BackendSink } from '../../host/ports.ts'
import type { Post } from '../../shared/domain/types.ts'
import { ScriptedBackend, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { FakeWorktree, FakeWorkers } from './helpers.ts'

interface Built {
  readonly app: BotRoomsApp
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly workers: FakeWorkers
}

async function setup(t: TestContext, options: { readonly workerRunMaxMs?: number } = {}): Promise<Built> {
  const storage = await createHarness()
  const worktree = new FakeWorktree()
  const workers = new FakeWorkers()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  const app = createApp(await storage.open(), {
    backendFor: () => new ScriptedBackend(),
    openWorker: workers.openWorker,
    worktree,
  }, { log, sleep: async () => {}, ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }) })
  await app.recover()
  t.after(async () => {
    await app.dispose()
    await storage.cleanup()
  })
  return { app, logs, workers }
}

let roomCounter = 0

/** A bot in its own room with one running dispatch; `sink` is the worker the fake backend opened for it. */
async function startWorker(built: Built, name = 'Ada'): Promise<{ readonly botId: string; readonly roomId: string; readonly dispatchId: string; readonly sink: BackendSink }> {
  const { app, workers } = built
  const bot = await app.facade.bots.create({ name, workingDirs: ['/repos/alpha'] })
  roomCounter += 1
  const room = await app.facade.rooms.create({ name: `room-${String(roomCounter)}`, memberIds: [bot.id], replyMode: 'mentions' })
  const dispatch = await app.facade.dispatch.start(bot.id, { roomId: room.id, repo: '/repos/alpha', task: 'fix the flaky test' })
  return { botId: bot.id, roomId: room.id, dispatchId: dispatch.id, sink: workers.sink(workers.opened.length - 1) }
}

const REQUEST = { callId: 'toolu_bash_1', toolName: 'Bash', reason: 'command: rm -rf /tmp/x', turnOpId: '' }
const CALL_ID = (dispatchId: string): string => `${dispatchId}#toolu_bash_1`

const approvalCardOf = async (app: BotRoomsApp, roomId: string, dispatchId: string, callId = CALL_ID(dispatchId)): Promise<Post | undefined> =>
  (await app.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'approval' && post.card.callId === callId)

describe('B · a worker\'s permission request → approval card on the dispatch → the room decides', () => {
  it('request → one card post carrying the dispatch id (not a turn) and a pending approval for the bot; allow → allowed-once; the card says allowed', async (t: TestContext) => {
    const built = await setup(t)
    const { app } = built
    const { botId, roomId, dispatchId, sink } = await startWorker(built)
    const raised = sink.onApproval(REQUEST)
    const card = await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post !== undefined, 'the approval card')
    assert.equal(card?.dispatchId, dispatchId, 'the card is attached to the dispatch')
    assert.equal(card?.turnOpId, undefined, 'and to no turn')
    assert.equal(card?.author.kind === 'bot' && card.author.botId, botId)
    assert.deepEqual(card?.card, { type: 'approval', state: 'pending', callId: CALL_ID(dispatchId), toolName: 'Bash', reason: 'command: rm -rf /tmp/x' })
    assert.equal(card?.text, 'command: rm -rf /tmp/x')
    assert.deepEqual(app.facade.approval.pending().find((entry) => entry.callId === CALL_ID(dispatchId)), { callId: CALL_ID(dispatchId), turnOpId: '', postId: card?.id, botId, dispatchId })
    // A repeated request for the same tool call is the same promise (one card per call), and a second card is not written.
    assert.equal(sink.onApproval(REQUEST), raised)
    await app.facade.approval.decide(CALL_ID(dispatchId), 'allow')
    assert.equal(await raised, 'allowed-once', 'the adapter got the human\'s decision')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post?.card?.state === 'allowed', 'the card to show the decision')
    assert.deepEqual((await approvalCardOf(app, roomId, dispatchId))?.card, { type: 'approval', state: 'allowed', callId: CALL_ID(dispatchId), toolName: 'Bash', reason: 'command: rm -rf /tmp/x', decision: 'allow' })
    assert.equal(app.facade.approval.pending().length, 0)
    assert.equal((await app.facade.posts.page(roomId)).filter((post) => post.card?.type === 'approval').length, 1)
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'running', 'a decided card does not settle the dispatch')
  })

  it('reject → rejected; 「总是允许此工具」 on a worker card writes the bot\'s allowlist (the same table a turn card writes)', async (t: TestContext) => {
    const built = await setup(t)
    const { app } = built
    const { roomId, dispatchId, botId, sink } = await startWorker(built)
    // Reject.
    const rejected = sink.onApproval({ ...REQUEST, callId: 'call_r' })
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 1, 'the card to be recorded')
    await app.facade.approval.decide(`${dispatchId}#call_r`, 'reject')
    assert.equal(await rejected, 'rejected')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId, `${dispatchId}#call_r`), (post) => post?.card?.state === 'rejected', 'the rejected card')
    assert.equal(app.facade.approval.isAllowed(botId, 'Bash'), false, 'a plain reject writes nothing')
    // Always allow: the backend reads `isAllowed(botId, tool)` before raising a card — for a worker of this bot too.
    const allowed = sink.onApproval({ ...REQUEST, callId: 'call_a' })
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 1, 'the second card to be recorded')
    await app.facade.approval.decide(`${dispatchId}#call_a`, 'allow', true)
    assert.equal(await allowed, 'allowed-once')
    assert.equal(app.facade.approval.isAllowed(botId, 'Bash'), true, 'the worker card fed the bot\'s allowlist')
    assert.equal(app.storage.allowlist.get(botId)?.tools.includes('Bash'), true, 'persisted like a turn card\'s')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId, `${dispatchId}#call_a`), (post) => post?.card?.state === 'allowed', 'the allowed card')
    assert.equal((await app.facade.posts.page(roomId)).filter((post) => post.card?.type === 'approval').length, 2, 'one card per call')
  })

  it('a human cancels the dispatch (dispatch.cancel): the pending request is answered cancelled and its card cancelled; a late request is unavailable', async (t: TestContext) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, dispatchId, sink } = await startWorker(built)
    const raised = sink.onApproval(REQUEST)
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 1, 'the card to be recorded')
    await app.dispatch.cancel(dispatchId, 'enough')
    assert.equal(await raised, 'cancelled', 'the adapter is answered the moment the dispatch settles')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post?.card?.state === 'cancelled', 'the cancelled card')
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'failed')
    assert.equal(app.facade.approval.pending().length, 0)
    assert.equal(workers.opened[0]?.cancels.length, 1, 'the worker is cancelled once')
    assert.equal(await sink.onApproval({ ...REQUEST, callId: 'late' }), 'unavailable', 'a settled dispatch shows no card')
    assert.equal((await app.facade.posts.page(roomId)).filter((post) => post.card?.type === 'approval').length, 1, 'no second card for the late request')
  })

  it('the F12 budget: at the timeout the pending request is cancelled (the adapter denies the child), the dispatch fails, the card is cancelled', async (t: TestContext) => {
    const built = await setup(t, { workerRunMaxMs: 150 })
    const { app, logs } = built
    const { roomId, dispatchId, sink } = await startWorker(built)
    const raised = sink.onApproval(REQUEST)
    assert.equal(await raised, 'cancelled')
    const settled = await waitFor(() => app.facade.dispatch.get(dispatchId), (record) => record?.state !== undefined && record?.state !== 'running', 'F12', 10_000)
    assert.equal(settled?.state, 'failed')
    assert.match(settled?.reason ?? '', /worker run exceeded 150 ms/u)
    await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post?.card?.state === 'cancelled', 'the cancelled card')
    // The budget's own settlement runs unawaited; let it finish (its last line is logged after the card patches) before the file ends.
    await waitFor(() => logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.dispatchId === dispatchId), (done) => done, 'the settlement to complete', 10_000)
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  })

  it('a worker_done report while a request is pending: the dispatch settles, the request is cancelled, the card cancelled; the card is no longer decidable', async (t: TestContext) => {
    const built = await setup(t)
    const { app } = built
    const { roomId, dispatchId, sink } = await startWorker(built)
    const raised = sink.onApproval(REQUEST)
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 1, 'the card to be recorded')
    await app.facade.dispatch.report(dispatchId, { dispatchId, subject: 'done', body: 'shipped it', outcome: 'succeeded' })
    assert.equal(await raised, 'cancelled')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post?.card?.state === 'cancelled', 'the cancelled card')
    assert.equal(app.facade.dispatch.get(dispatchId)?.state, 'succeeded')
    await assert.rejects(app.facade.approval.decide(CALL_ID(dispatchId), 'allow'), (error: unknown) => (error as { code?: string }).code === 'UnknownApproval')
  })

  it('a worker that ends without a report (onStatus idle → unknown) cancels its pending request; one whose card cannot be written is unavailable at once', async (t: TestContext) => {
    const built = await setup(t)
    const { app, logs } = built
    const { roomId, dispatchId, sink } = await startWorker(built)
    const second = await startWorker(built, 'Grace')
    const raised = sink.onApproval(REQUEST)
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 1, 'the card to be recorded')
    sink.onStatus({ kind: 'idle' })
    assert.equal(await raised, 'cancelled')
    await waitFor(() => app.facade.dispatch.get(dispatchId), (record) => record?.state === 'unknown', 'F14')
    await waitFor(() => approvalCardOf(app, roomId, dispatchId), (post) => post?.card?.state === 'cancelled', 'the cancelled card')
    // The status settlement runs unawaited; let it finish before the file ends.
    await waitFor(() => logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.dispatchId === dispatchId), (done) => done, 'the settlement to complete', 10_000)
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    // The executor is gone (plugin unloading): the enqueue fails → the adapter is answered unavailable, never left waiting.
    await app.rooms.dispose()
    assert.equal(await second.sink.onApproval({ ...REQUEST, callId: 'call_x' }), 'unavailable')
    assert.ok(logs.some((entry) => entry.event === 'dispatch.approvalCardFailed'))
  })

  it('at most 64 pending approval cards per worker: the 65th request is answered unavailable at once, with no card', async (t: TestContext) => {
    const built = await setup(t)
    const { app, logs } = built
    const { roomId, dispatchId, sink } = await startWorker(built)
    const raised: Array<Promise<ApprovalOutcome>> = []
    // In batches the room's system queue takes without backpressure: the bound under test is the dispatch's own.
    for (let batch = 0; batch < 4; batch += 1) {
      for (let index = 0; index < 16; index += 1) raised.push(sink.onApproval({ ...REQUEST, callId: `call_${String(batch * 16 + index)}` }))
      await waitFor(() => app.facade.approval.pending().length, (count) => count === (batch + 1) * 16, `the cards of batch ${String(batch)} to be recorded`, 10_000)
    }
    assert.equal((await app.facade.posts.page(roomId)).filter((post) => post.card?.type === 'approval' && post.card.state === 'pending').length, 64)
    const over = sink.onApproval({ ...REQUEST, callId: 'call_64' })
    // The refusal is logged before the request returns, so a missing bound shows here at once and not as a hang.
    assert.ok(logs.some((entry) => entry.event === 'dispatch.approvalRefused' && entry.data.dispatchId === dispatchId && String(entry.data.reason).includes('64')))
    assert.equal(await over, 'unavailable', 'the 65th pending request is refused before any card is written')
    assert.equal(app.facade.approval.pending().length, 64)
    // A refusal leaves no entry behind: once a card is decided, the same call id can ask again and gets a card.
    await app.facade.approval.decide(`${dispatchId}#call_0`, 'allow')
    assert.equal(await raised[0], 'allowed-once')
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 63, 'the decided card to be taken')
    const again = sink.onApproval({ ...REQUEST, callId: 'call_64' })
    await waitFor(() => app.facade.approval.pending().length, (count) => count === 64, 'the freed slot takes the next request')
    await app.facade.approval.decide(`${dispatchId}#call_64`, 'reject')
    assert.equal(await again, 'rejected')
  })
})
