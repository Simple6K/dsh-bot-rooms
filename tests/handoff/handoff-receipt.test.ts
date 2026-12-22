/**
 * Design 009 S3 (link 1, host/rooms `turnFinished`): a hand-off target's turn that failed / was cancelled owes its
 * asker a `handoff_failed` receipt turn (§4.1 ①–④, F1–F21), reserved before the failure post so the post's notice
 * carries what really happened (`receipt.state`), whatever the reservation ended in (N5). The turns side of the
 * receipt (body, depth, delivery guard) is S2 (`tests/turns/handoff-receipt-body.test.ts`); the client's button /
 * result line is S5 — here the notice kind and the receipt are asserted as the client will read them.
 * The edges (declined, other trigger kinds, paused asker, target gone, clear) are in `handoff-receipt-edges.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Turn } from '../../shared/domain/index.ts'
import { TurnFailed } from '../../host/ports.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type ReplyScript } from '../helpers/app-harness.ts'
import { BOOM, chain, handoffOf, handoffsOf, logsOf, noticeOf, receiptsOf, roomWith, triggerOf, waitReceipts, endPostsOf } from './receipt-helpers.ts'

describe('a failed hand-off turn owes its asker a receipt (design 009 S3, link 1)', () => {
  it('(a) B fails → A gets a handoff_failed turn whose id names the attempts and the settlement time, depth 1, and the failure post carries turn-failed + receipt notified', async () => {
    const h = await createAppHarness({ now: () => 1_700 })
    try {
      const c = await chain(h)
      const [receipt] = await waitReceipts(h, c, 1)
      const target = handoffOf(h, c)
      const mailId = target.trigger.kind === 'handoff' ? target.trigger.mailId : ''
      assert.equal(receipt!.operationId, `turn:mail:${mailId}:failed:1:1700`, 'attempts 1 + the settle\'s updatedAt')
      assert.equal(receipt!.depth, 1)
      assert.deepEqual(triggerOf(receipt!), { kind: 'handoff_failed', roomId: c.roomId, mailId, targetName: 'Bob', outcome: 'failed', error: 'boom-target', attempts: 1, settledAt: 1_700 })
      const delivery = await waitFor(() => h.backend.deliveries.find((entry) => entry.botId === c.alice && entry.input.trigger.kind === 'handoff_failed'), (found) => found !== undefined, 'the receipt delivered to Alice')
      assert.ok(delivery !== undefined)
      assert.ok(delivery.input.body.includes('The turn you asked Bob to take with @Bob failed — boom-target.'))
      assert.ok(delivery.input.body.includes('@ exactly one member'))
      const notice = await noticeOf(h, c.roomId, target.operationId)
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
      assert.equal(receiptsOf(h, c).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('(b) a timeout is receipted as failed with reason timeout; the existing F2 prose is unchanged', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60 })
    try {
      const c = await chain(h, () => new Promise<string>(() => undefined), false)
      const [receipt] = await waitReceipts(h, c, 1)
      assert.equal(triggerOf(receipt!).outcome, 'failed')
      assert.equal(triggerOf(receipt!).error, 'timeout')
      const posts = await waitFor(() => endPostsOf(h, c.roomId, handoffOf(h, c).operationId), (list) => list.length === 1, 'the timeout post')
      assert.ok(posts[0]!.text.includes('已超时取消') && posts[0]!.text.includes('可点「重试」'))
      assert.equal(posts[0]!.notice?.kind, 'turn-failed')
    } finally {
      await h.cleanup()
    }
  })

  it('(c) the human cancels B → outcome cancelled, the cancel post carries turn-cancelled with a notified receipt (no button by its kind)', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h, () => new Promise<string>(() => undefined), false)
      const target = handoffOf(h, c)
      await h.app().facade.turns.cancel(target.operationId)
      const [receipt] = await waitReceipts(h, c, 1)
      assert.equal(triggerOf(receipt!).outcome, 'cancelled')
      assert.equal(triggerOf(receipt!).error, 'cancelled by user')
      const notice = await noticeOf(h, c.roomId, target.operationId)
      assert.deepEqual(notice, { kind: 'turn-cancelled', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
      assert.ok((await endPostsOf(h, c.roomId, target.operationId)).some((post) => post.text === 'Bob 的回合已取消（cancelled by user）'))
      const delivered = await waitFor(() => h.backend.deliveries.filter((delivery) => delivery.botId === c.alice && delivery.input.trigger.kind === 'handoff_failed'), (list) => list.length === 1, 'the receipt delivered')
      assert.ok(delivered[0]!.input.body.includes('The turn you asked Bob to take with @Bob was cancelled — cancelled by user.'))
    } finally {
      await h.cleanup()
    }
  })

  it('(d) every failed retry is a new receipt (attempts 1, 2, 3); the 4th retry is refused and the receipts stay 3; every failure post says notified', async () => {
    let clock = 1_000
    const h = await createAppHarness({ now: () => clock })
    try {
      const c = await chain(h)
      const target = handoffOf(h, c)
      const mailId = target.trigger.kind === 'handoff' ? target.trigger.mailId : ''
      const ids: string[] = [(await waitReceipts(h, c, 1))[0]!.operationId]
      for (let attempt = 2; attempt <= LIMITS.turnAttemptsMax; attempt += 1) {
        clock += 1_000
        await h.app().facade.turns.retry(target.operationId)
        await waitFor(() => receiptsOf(h, c).length, (count) => count === attempt, `receipt ${String(attempt)}`)
        ids.push(receiptsOf(h, c).find((turn) => !ids.includes(turn.operationId))!.operationId)
      }
      assert.deepEqual(ids, [1, 2, 3].map((attempt) => `turn:mail:${mailId}:failed:${String(attempt)}:${String(1_000 * attempt)}`))
      await assert.rejects(h.app().facade.turns.retry(target.operationId), (error: unknown) => error instanceof BotRoomsError && error.code === 'InternalError' && /attempts 3 >= 3/u.test(error.message))
      // The post is written after the receipt's reservation, so the third one lands last.
      const posts = await waitFor(() => endPostsOf(h, c.roomId, target.operationId), (list) => list.length === 3, 'the three failure posts')
      for (const post of posts) assert.deepEqual(post.notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
      assert.equal(receiptsOf(h, c).length, 3)
      await waitFor(() => h.app().turns.pendingCount(), (count) => count === 0, 'every receipt delivered, no reservation left')
    } finally {
      await h.cleanup()
    }
  })

  it('(d\') a repeated turn-finished of the same failure reserves nothing more: one receipt, the second post still says notified', async () => {
    const h = await createAppHarness({ now: () => 1_700 })
    try {
      const c = await chain(h)
      const target = handoffOf(h, c)
      await waitReceipts(h, c, 1)
      await tick()
      await h.app().facade.rooms.enqueue({ type: 'turn-finished', roomId: c.roomId, turnOpId: target.operationId, error: 'boom-target', state: 'failed' }, 'system')
      const posts = await waitFor(() => endPostsOf(h, c.roomId, target.operationId), (list) => list.length === 2, 'the repeated failure post')
      assert.equal(receiptsOf(h, c).length, 1)
      assert.deepEqual(posts[1]!.notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
    } finally {
      await h.cleanup()
    }
  })

  it('(e) under a clear point nothing is due: a cancel that lands after the clear, and a late failure report of a pre-clear turn, both get a post without receipt, without notice and no turn', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const c = await chain(h, () => new Promise<string>(() => undefined), false)
      const target = handoffOf(h, c)
      await facade.rooms.clearHistory(c.roomId)
      await waitFor(() => endPostsOf(h, c.roomId, target.operationId), (posts) => posts.length === 1, 'the cancel post')
      assert.equal(receiptsOf(h, c).length, 0)
      // The settlement-time guard: a failure reported for a turn whose trigger post is under the point owes nothing either.
      await facade.rooms.enqueue({ type: 'turn-finished', roomId: c.roomId, turnOpId: target.operationId, error: 'boom-target', state: 'failed' }, 'system')
      const posts = await waitFor(() => endPostsOf(h, c.roomId, target.operationId), (list) => list.length === 2, 'the late failure post')
      // The late post lands above the clear point, so the client's own seq gate would show 「重试」; the host refuses that retry (F13), hence no notice.
      assert.deepEqual(posts.map((post) => post.notice), [undefined, undefined])
      assert.equal(posts[1]!.text.includes('重试'), false)
      await assert.rejects(facade.turns.retry(target.operationId), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
      assert.equal(receiptsOf(h, c).length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(f) an asker that left the room → receipt absent, no turn, a logged NotMember; the post still lands', async () => {
    const h = await createAppHarness()
    try {
      const c = await chain(h, () => new Promise<string>(() => undefined), false)
      const target = handoffOf(h, c)
      await h.app().facade.rooms.removeMember(c.roomId, c.alice)
      // Bob is cancelled with 'cancelled by user' (a due reason): only A's absence keeps the receipt from existing.
      await h.app().facade.turns.cancel(target.operationId)
      const notice = await waitFor(() => noticeOf(h, c.roomId, target.operationId), (found) => found !== undefined, 'the cancel post')
      assert.deepEqual(notice, { kind: 'turn-cancelled', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'absent' } })
      assert.equal(receiptsOf(h, c).length, 0)
      assert.equal(logsOf(h, 'handoff.receiptFailed').some((data) => data.code === 'NotMember'), true)
    } finally {
      await h.cleanup()
    }
  })

  it('(g) a full global count → receipt failed(GlobalTurnQueueFull), logged, and the count is back to 0', async () => {
    const h = await createAppHarness()
    let filled = 0
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      h.backend.script = ((botId) => {
        if (botId === alice) return '@Bob please'
        filled = LIMITS.globalPendingTurnsMax
        assert.equal(facade.turns.addPending(filled), true)
        throw new TurnFailed('boom-target')
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'Bob woken') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'failed', detail: 'GlobalTurnQueueFull' } })
      assert.equal(logsOf(h, 'handoff.receiptFailed').some((data) => data.code === 'GlobalTurnQueueFull'), true)
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'handoff_failed').length, 0)
      facade.turns.releasePending(filled)
      filled = 0
      assert.equal(h.app().turns.pendingCount(), 0)
    } finally {
      if (filled > 0) h.app().facade.turns.releasePending(filled)
      await h.cleanup()
    }
  })

  it('(g\') a storage write that throws a TypeError → still a post, receipt failed with the message, the log names the error, turnFinished does not throw', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      const storage = h.app().storage
      h.backend.script = ((botId) => {
        if (botId === alice) return '@Bob please'
        storage.turns.create = (() => { throw new TypeError('disk gone') }) as typeof storage.turns.create
        throw new TurnFailed('boom-target')
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'Bob woken') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'failed', detail: 'TypeError: disk gone' } })
      const logged = logsOf(h, 'handoff.receiptFailed')
      assert.equal(logged.some((data) => data.code === 'TypeError' && String(data.error).includes('disk gone') && data.mailId !== undefined), true)
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'handoff_failed').length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(h) A @-ing Bob again from its receipt continues the chain (depth 2); at depth 3 the receipt says capped and A\'s @ wakes nobody', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      h.backend.script = ((botId, input) => (botId === alice ? (input.trigger.kind === 'post' ? '@Bob please' : '@Bob again') : BOOM())) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const receipts = await waitReceipts(h, { alice, roomId }, 3)
      const depths = receipts.map((turn) => facade.turns.get(turn.operationId)!.depth)
      assert.deepEqual(depths, [1, 2, 3], 'each receipt is one level deeper than the turn it answers (N3)')
      assert.equal(new Set(receipts.map((turn) => turn.operationId)).size, 3, 'each failure has its own mail and id')
      const bodies = await waitFor(
        () => h.backend.deliveries.filter((delivery) => delivery.botId === alice && delivery.input.trigger.kind === 'handoff_failed').map((delivery) => delivery.input.body),
        (list) => list.length === 3, 'the three receipts delivered',
      )
      assert.equal(bodies[0]!.includes('depth limit'), false)
      assert.equal(bodies[1]!.includes('depth limit'), false)
      assert.ok(bodies[2]!.includes('This hand-off chain has reached its depth limit (3): an @ in your reply wakes nobody'))
      await waitFor(() => receiptsOf(h, { alice, roomId }).every((turn) => turn.state === 'done' && turn.handoffEvaluated), (done) => done, 'every receipt answered')
      await tick()
      assert.equal(handoffsOf(h, { bob, roomId }).length, 3, 'the depth-3 receipt woke nobody')
    } finally {
      await h.cleanup()
    }
  })

  it('(i) A\'s own receipt turn failing is a plain failure post with turn-failed and no receipt: the chain of receipts ends (N2 / F12)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      h.backend.script = ((botId, input) => {
        if (botId === alice && input.trigger.kind === 'handoff_failed') throw new TurnFailed('receipt-boom')
        return botId === alice ? '@Bob please' : BOOM()
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const [receipt] = await waitReceipts(h, { alice, roomId }, 1)
      const notice = await waitFor(() => noticeOf(h, roomId, receipt!.operationId), (found) => found !== undefined, 'the receipt turn\'s failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: receipt!.operationId })
      await waitFor(() => facade.turns.get(receipt!.operationId)?.state, (state) => state === 'failed', 'the receipt turn failed')
      await tick()
      assert.equal(receiptsOf(h, { alice, roomId }).length, 1)
      assert.equal(handoffsOf(h, { bob, roomId }).length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('(j) B retried and done while its receipt waits in A\'s FIFO → the body notes the completed retry and quotes no steps (N4 / F13)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob', 'Cy')
      const [alice, bob] = bots as [string, string, string]
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      let held = false
      h.backend.script = (async (botId, input) => {
        if (botId === alice) {
          if (input.trigger.kind === 'post') return '@Bob @Cy please'
          // The first receipt keeps A busy; the second waits in A's FIFO.
          if (!held) { held = true; await gate }
          return 'ok'
        }
        h.backend.toolStart(botId, 'call-1', 'Read', 'file.txt')
        throw new TurnFailed('boom-target')
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const receipts = await waitReceipts(h, { alice, roomId }, 2)
      const waiting = await waitFor(() => receipts.find((turn) => facade.turns.get(turn.operationId)?.state === 'reserved'), (turn) => turn !== undefined, 'the queued receipt') as Turn
      const targetBotId = h.app().handoff.infoOf(triggerOf(waiting).mailId)!.toBotId
      const target = handoffsOf(h, { bob: targetBotId, roomId }).find((turn) => turn.state === 'failed')!
      h.backend.script = ((botId) => (botId === alice ? 'ok' : 'redone')) as ReplyScript
      await facade.turns.retry(target.operationId)
      await waitFor(() => facade.turns.get(target.operationId)?.state, (state) => state === 'done', 'the retry completed')
      release()
      const body = await waitFor(
        () => h.backend.deliveries.filter((delivery) => delivery.input.operationId === waiting.operationId).map((delivery) => delivery.input.body)[0] ?? '',
        (text) => text !== '', 'the queued receipt delivered',
      )
      const name = targetBotId === bob ? 'Bob' : 'Cy'
      assert.ok(body.includes(`The human has retried ${name} since, and that retry completed.`), body)
      assert.equal(body.includes('Last steps of its turn:'), false, 'the ring belongs to the retry')
      assert.equal(receiptsOf(h, { alice, roomId }).length, 2)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
