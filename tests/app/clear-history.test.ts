/**
 * Design 004 S3 through the real composition root: `rooms.clearHistory` (C1–C6 incl. C3.5) cancels the
 * room's live turns with the reason, closes every member's session of the room (its `backends` row entry
 * leaves; the next turn opens a fresh session, N3), cancels the running workers with their approval cards,
 * writes the clear point (the commit point: the next post's seq is the point + 1) and deletes nothing (N1);
 * `replyOf` survives (an old done turn's hand-off evaluation does not throw); and the F13 guard refuses
 * `retry` of a turn triggered before the point — failed, cancelled, hand-off and hand-off-result alike —
 * while a post-clear turn retries as before.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CatchUpLine } from '../../shared/domain/types.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsApp } from '../../host/app/index.ts'
import { TurnCancelled, type TurnInput } from '../../host/ports.ts'
import { commandId, createAppHarness, createAppHarnessWithStoredSessions, gatedScript, waitFor, type AppHarness, type Delivery, type ReplyScript } from '../helpers/app-harness.ts'
import { FakeWorktree, FakeWorkers } from '../dispatch/helpers.ts'

const mention = (name: string, text: string): string => `@${name} ${text}`
const post = (h: AppHarness, roomId: string, name: string, text: string) =>
  h.app().facade.rooms.post({ roomId, authorId: 'human', text: mention(name, text), commandId: commandId() })
const opsOf = (result: { readonly turns: ReadonlyArray<{ readonly operationId: string }> }): string[] => result.turns.map((turn) => turn.operationId)
const code = (expected: string) => (error: unknown) => error instanceof BotRoomsError && error.code === expected
const stateOf = (h: AppHarness, operationId: string) => h.app().turns.get(operationId)?.state

const REQUEST = { callId: 'toolu_bash_1', toolName: 'Bash', reason: 'command: rm -rf /tmp/x', turnOpId: '' }

const tablesOf = (app: BotRoomsApp, roomId: string) => ({
  posts: app.storage.posts.all(roomId).length,
  turns: app.storage.turns.list().filter((record) => record.roomId === roomId).length,
  mails: app.storage.mails.list().filter((record) => record.roomId === roomId).length,
  items: app.storage.items.list().filter((record) => record.roomId === roomId).length,
  dispatches: app.storage.dispatches.list().filter((record) => record.roomId === roomId).length,
})

const workerCard = async (app: BotRoomsApp, roomId: string, dispatchId: string) =>
  (await app.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'worker')

/** Ada (with a repo directory, so she can run workers) and Bob in one room. */
async function twoBots(h: AppHarness): Promise<{ readonly ada: string; readonly bob: string; readonly roomId: string }> {
  const { facade } = h.app()
  const ada = (await facade.bots.create({ name: 'Ada', workingDirs: ['/repos/alpha'] })).id
  const bob = (await facade.bots.create({ name: 'Bob' })).id
  const roomId = (await facade.rooms.create({ name: 'R', memberIds: [ada, bob], replyMode: 'mentions' })).id
  return { ada, bob, roomId }
}

describe('rooms.clearHistory (design 004 S3, C1–C6)', () => {
  it('live turns end cancelled with the reason, every member\'s session of the room closes and leaves its row, a running worker is cancelled with its approval card, the point is written, and nothing is deleted', async () => {
    const workers = new FakeWorkers()
    const h = await createAppHarnessWithStoredSessions({ openWorker: workers.openWorker, worktree: new FakeWorktree() })
    try {
      const app = h.app()
      const { facade, storage, turns } = app
      const { ada, bob, roomId } = await twoBots(h)
      // A third member that never ran a turn here: no cached session, but a row entry (what a cached-session-only
      // forget would leave behind — the per-member `forgetSession` is what drops it).
      const cyd = (await facade.bots.create({ name: 'Cyd' })).id
      await facade.rooms.addMember(roomId, cyd)
      // Deliveries 0 (Ada) and 1 (Bob) hang — delivered; Ada's second post waits in her FIFO — reserved. Like the real
      // adapters (`disposeRoom` aborts the in-flight delivery with 'session closed', cli-acp / stream-json), closing a
      // session here ends its delivery with that cause — so C3 running before C2 would show in the reason.
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      let closeDelivery: (cause: string) => void = () => undefined
      const sessionClosed = new Promise<never>((_resolve, reject) => { closeDelivery = (cause) => { reject(new TurnCancelled(cause)) } })
      h.backend.script = (() => {
        const index = h.backend.deliveries.length - 1
        return index < 2 ? Promise.race([gate.then(() => 'late'), sessionClosed]) : Promise.resolve('fresh')
      }) as ReplyScript
      const disposeRoom = h.backend.disposeRoom.bind(h.backend)
      h.backend.disposeRoom = async (botId, roomId) => { await disposeRoom(botId, roomId); closeDelivery('session closed') }
      const adaTurn = await post(h, roomId, 'Ada', 'one')
      const bobTurn = await post(h, roomId, 'Bob', 'one')
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'both members delivered')
      const queued = await post(h, roomId, 'Ada', 'two')
      await waitFor(() => turns.pendingCount(), (count) => count === 1, 'the second turn of Ada is reserved behind her slot')
      assert.equal(h.backend.opens.length, 2, 'a session per member')
      // What dsh-agent / cli-acp write inside `open`: each member's row names its session of this room.
      for (const botId of [ada, bob, cyd]) {
        await storage.backends.replace(botId, { botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: `sess-${botId}` }] })
      }
      const dispatch = await facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'job' })
      const raised = workers.sink(0).onApproval(REQUEST)
      const approvalCard = await waitFor(async () => (await facade.posts.page(roomId)).find((post) => post.card?.type === 'approval' && post.card.state === 'pending'), (card) => card !== undefined, 'the worker approval card')
      assert.ok(approvalCard !== undefined)
      const before = tablesOf(app, roomId)
      const postsBefore = await facade.posts.page(roomId)
      const lastSeq = storage.posts.lastSeq(roomId)
      assert.ok(before.posts > 0 && before.turns > 0 && before.dispatches > 0, `posts, turns and a dispatch exist to be kept: ${JSON.stringify(before)}`)

      await facade.rooms.clearHistory(roomId)

      // C2: every live turn — delivered or reserved — is cancelled with the reason (F3).
      for (const operationId of [...opsOf(adaTurn), ...opsOf(bobTurn), ...opsOf(queued)]) {
        assert.equal(turns.get(operationId)?.state, 'cancelled', `${operationId} cancelled`)
        assert.equal(turns.recordOf(operationId)?.error, 'history cleared')
      }
      assert.deepEqual(h.backend.deliveries.map((delivery) => delivery.signal.aborted), [true, true], 'both deliveries were aborted')
      assert.equal(turns.hasPending(ada), false)
      assert.equal(turns.hasPending(bob), false)
      assert.equal(turns.pendingCount(), 0, 'the reserved turn gave its reservation back')
      // C3: each member's (bot, room) session is closed through the adapter and leaves its row (N3).
      assert.deepEqual([...h.backend.disposedRooms].sort(), [`${ada}\u0000${roomId}`, `${bob}\u0000${roomId}`].sort())
      for (const botId of [ada, bob, cyd]) assert.deepEqual(storage.backends.get(botId)?.sessions, [], `${botId}: no session of the room is stored`)
      assert.equal(h.backend.disposedRooms.length, 2, 'Cyd had no cached session: nothing to close for him')
      // C3.5 (F7): the running worker is cancelled through the cancel path, its cards end, the record stays —
      // with a reason naming the clear (the room is still there; the kept record is exposed in `/state`).
      const record = facade.dispatch.get(dispatch.id)
      assert.equal(record?.state, 'failed')
      assert.equal(record?.reason, 'cancelled by the human: history cleared')
      assert.deepEqual(workers.opened[0]!.cancels, ['cancelled by the human'])
      await waitFor(async () => (await workerCard(app, roomId, dispatch.id))?.card?.state, (state) => state === 'terminated', 'the worker card')
      await waitFor(async () => facade.posts.get(approvalCard.id)?.card?.state, (state) => state === 'cancelled', 'the approval card')
      assert.equal(await raised, 'cancelled')
      // C5 / C6: the point is the room's lastSeq at the commit (≥ what was there before: the aborted deliveries'
      // 「已取消」 notices may land before or after the commit, F3 — the seq is read inside the write chain, C4);
      // the room and its index entry stay.
      const point = facade.rooms.get(roomId)?.clearPoint
      assert.ok(point !== undefined && point.at > 0)
      assert.ok(point.seq >= lastSeq, `the point is not behind the posts: ${String(point.seq)} < ${String(lastSeq)}`)
      assert.ok(point.seq <= lastSeq + 2, `only the two 已取消 notices can have landed: ${String(point.seq)}`)
      assert.ok(h.logs.some((entry) => entry.event === 'room.historyCleared' && entry.data.roomId === roomId && entry.data.seq === point.seq))
      assert.ok(facade.rooms.summaries().some((summary) => summary.id === roomId), 'the RoomIndex still knows the room')
      // N1: nothing is deleted — no post, item, dispatch, mail or turn record goes.
      const after = tablesOf(app, roomId)
      assert.deepEqual({ ...after, posts: before.posts }, before, 'items / dispatches / mails / turns unchanged; posts only grew by notices')
      assert.ok(after.posts >= before.posts && after.posts <= before.posts + 2)
      for (const old of postsBefore) assert.ok(facade.posts.get(old.id) !== undefined, `${old.id} is still there`)
      // The aborted deliveries leave: the room exists, so each lands its 「已取消」 notice naming the reason (F3).
      release()
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post_) => post_.author.kind === 'system' && post_.text === 'Ada 的回合已取消（history cleared）').length, (count) => count === 1, 'Ada\'s 已取消 notice')
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post_) => post_.author.kind === 'system' && post_.text === 'Bob 的回合已取消（history cleared）').length, (count) => count === 1, 'Bob\'s 已取消 notice')
      const notices = (await facade.posts.page(roomId)).filter((post_) => !postsBefore.some((old) => old.id === post_.id))
      assert.equal(notices.length, 2, 'exactly the two notices, nothing else')
      assert.deepEqual(tablesOf(app, roomId), { ...before, posts: before.posts + 2 })
      assert.equal(storage.posts.lastSeq(roomId), lastSeq + 2, 'seq keeps counting (I1)')
      assert.equal(turns.pendingCount(), 0)
      // N3: the next turn of each member opens a fresh session (never resumes the forgotten one) and it stays open.
      const opensBefore = h.backend.opens.length
      const nextAda = await post(h, roomId, 'Ada', 'after')
      const nextBob = await post(h, roomId, 'Bob', 'after')
      await waitFor(() => [...opsOf(nextAda), ...opsOf(nextBob)].map((operationId) => stateOf(h, operationId)), (states) => states.every((state) => state === 'done'), 'both run on fresh sessions')
      assert.equal(h.backend.opens.length, opensBefore + 2, 'one fresh session per member')
      assert.equal(h.backend.disposedRooms.length, 2, 'the fresh sessions are not closed')
      await waitFor(() => turns.hasPending(ada) || turns.hasPending(bob), (pending) => !pending, 'their slots are freed')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('nothing is deleted; the point is the lastSeq at the commit, the next post\'s seq is the point + 1, clearing again moves the point; an unknown room is RoomNotFound', async () => {
    const h = await createAppHarness()
    try {
      const app = h.app()
      const { facade, storage } = app
      const { ada, roomId } = await twoBots(h)
      h.backend.script = () => 'done'
      await post(h, roomId, 'Ada', 'hi')
      await waitFor(() => facade.turns.list(roomId), (list) => list.length === 1 && list.every((turn) => turn.state === 'done'), 'the reply')
      // An item owes its owner a wake (ADR-8): an item record and one more turn.
      await facade.items.create({ roomId, ownerBotId: ada, title: 'task', actor: { kind: 'human' } })
      await waitFor(() => facade.turns.list(roomId), (list) => list.length === 2 && list.every((turn) => turn.state === 'done'), 'the wake')
      // The reply post lands one hop after its turn settled (the executor appends it): wait for the room to be quiet.
      await waitFor(async () => (await facade.posts.page(roomId)).length, (count) => count === 3, 'the wake reply landed')
      const before = tablesOf(app, roomId)
      const lastSeq = storage.posts.lastSeq(roomId)
      assert.ok(before.items > 0 && before.turns > 0)
      assert.equal(facade.rooms.get(roomId)?.clearPoint, undefined, 'never cleared: no point')

      await facade.rooms.clearHistory(roomId)

      assert.deepEqual(tablesOf(app, roomId), before, 'N1: posts, items, dispatches, mails and turns are all still there')
      const first = facade.rooms.get(roomId)?.clearPoint
      assert.ok(first !== undefined && first.at > 0)
      assert.equal(first.seq, lastSeq, 'the point is the lastSeq at the commit (0 posts deleted)')
      const again = await post(h, roomId, 'Bob', 'after the clear')
      assert.equal(again.post.seq, first.seq + 1, 'the next post is numbered past the point (I1, no reset)')
      await waitFor(() => stateOf(h, opsOf(again)[0]!), (state) => state === 'done', 'the turn runs')
      await waitFor(async () => (await facade.posts.page(roomId)).length, (count) => count === before.posts + 2, 'its reply landed')

      await facade.rooms.clearHistory(roomId)

      const second = facade.rooms.get(roomId)?.clearPoint
      assert.ok(second !== undefined)
      assert.equal(second.seq, lastSeq + 2, 'the second point is the new lastSeq (the post and its reply)')
      assert.ok(second.seq > first.seq && second.at >= first.at, 'the point only moves forward')
      assert.deepEqual(tablesOf(app, roomId), { ...before, posts: before.posts + 2, turns: before.turns + 1, items: before.items + 1 }, 'still nothing deleted')
      await assert.rejects(facade.rooms.clearHistory('room_nobody'), code('RoomNotFound'))
    } finally {
      await h.cleanup()
    }
  })

  it('replyOf survives the clear: the pending hand-off evaluation of a pre-clear done turn runs after it without throwing (a cleared replyOf would be InternalError); its target turn is cancelled at delivery (design 009 K11)', async () => {
    const h = await createAppHarness()
    let filled = 0
    try {
      const { facade, turns } = h.app()
      const { ada, bob, roomId } = await twoBots(h)
      // F31: the global pending-turn counter is full when Ada's reply lands, so the hand-off to Bob cannot reserve.
      h.backend.script = async (botId, input) => {
        if (botId === ada && input.trigger.kind === 'post') {
          assert.equal(turns.addPending(LIMITS.globalPendingTurnsMax), true)
          filled = LIMITS.globalPendingTurnsMax
          return 'sure, @Bob can you take this?'
        }
        return 'bob here'
      }
      const posted = await post(h, roomId, 'Ada', 'please')
      const adaOp = opsOf(posted)[0]!
      const notice = await waitFor(async () => (await facade.posts.page(roomId)).find((post_) => post_.notice?.kind === 'handoff-incomplete'), (post_) => post_ !== undefined, 'the incomplete hand-off notice')
      assert.deepEqual(notice?.notice, { kind: 'handoff-incomplete', turnOpId: adaOp })
      assert.equal(turns.get(adaOp)?.handoffEvaluated, false)
      assert.equal(turns.list(roomId).filter((turn) => turn.botId === bob).length, 0)
      turns.releasePending(filled)
      filled = 0

      await facade.rooms.clearHistory(roomId)
      const clearIndex = h.logs.findIndex((entry) => entry.event === 'room.historyCleared')

      // What the startup scan does for a done-but-unevaluated turn (F34): the evaluation reads `replyOf` of the pre-clear reply.
      await facade.rooms.enqueue({ type: 'handoff-eval', roomId, turnOpId: adaOp }, 'user')
      await waitFor(() => turns.get(adaOp)?.handoffEvaluated, (evaluated) => evaluated === true, 'the hand-off committed')
      assert.deepEqual(turns.get(adaOp)?.handedTo, [bob])
      // Design 009 K11: the target's turn hangs on a pre-clear reply, so the delivery-time guard ends it before a session opens.
      const bobTurn = await waitFor(() => turns.list(roomId).find((turn) => turn.botId === bob && turn.trigger.kind === 'handoff'), (turn) => turn !== undefined, 'Bob\'s hand-off turn reserved') as { readonly operationId: string }
      await waitFor(() => turns.get(bobTurn.operationId)?.state, (state) => state === 'cancelled', 'cancelled at delivery')
      assert.equal(turns.recordOf(bobTurn.operationId)?.error, 'history cleared')
      assert.equal(h.backend.deliveries.some((delivery) => delivery.botId === bob), false, 'Bob was never delivered')
      await waitFor(async () => (await facade.posts.page(roomId)).some((post_) => post_.text === 'Bob 的回合已取消（history cleared）'), (landed) => landed, 'the cancel notice lands')
      assert.equal(h.logs.slice(clearIndex + 1).some((entry) => entry.event === 'handoff.incomplete'), false, 'no second 交接未完成 after the clear')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      if (filled > 0) h.app().facade.turns.releasePending(filled)
      await h.cleanup()
    }
  })

  it('F13: retry of a turn triggered before the point is invalidRequest — failed, cancelled, a hand-off target and a hand-off result alike — while a post-clear failed turn retries as before', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns, storage } = h.app()
      const { ada, bob, roomId } = await twoBots(h)
      const FAIL = 'boom-me'
      // The text of the post a delivery was triggered through (the body also carries the catch-up, where older posts recur).
      const textOf = (input: TurnInput): string => input.trigger.kind === 'post' ? facade.posts.get(input.trigger.postId)?.text ?? '' : ''
      // Ada's FAIL posts fail; her hand-off-result turn fails too; Bob fails every delivery (so his hand-off turn fails).
      h.backend.script = async (botId, input) => {
        if (botId === bob || textOf(input).includes(FAIL) || input.trigger.kind === 'handoff_result') return Promise.reject(new Error('boom'))
        if (botId === ada && input.trigger.kind === 'post') return 'sure, @Bob can you take this?'
        return 'ok'
      }
      const failedPost = await post(h, roomId, 'Ada', FAIL)
      const failedOp = opsOf(failedPost)[0]!
      await waitFor(() => stateOf(h, failedOp), (state) => state === 'failed', 'the first turn failed')
      await post(h, roomId, 'Ada', 'please')
      const handoffTurn = await waitFor(() => facade.turns.list(roomId).find((turn) => turn.trigger.kind === 'handoff'), (turn) => turn !== undefined, 'Bob\'s hand-off turn')
      assert.ok(handoffTurn !== undefined)
      await waitFor(() => stateOf(h, handoffTurn.operationId), (state) => state === 'failed', 'Bob\'s hand-off turn failed')
      const handoffMail = storage.mails.list().find((mail) => mail.type === 'handoff' && mail.roomId === roomId)
      assert.ok(handoffMail !== undefined)
      await facade.handoff.reply(bob, handoffMail.id, false, 'no time')
      const resultTurn = await waitFor(() => facade.turns.list(roomId).find((turn) => turn.trigger.kind === 'handoff_result'), (turn) => turn !== undefined, 'Ada\'s hand-off-result turn')
      assert.ok(resultTurn !== undefined)
      await waitFor(() => stateOf(h, resultTurn.operationId), (state) => state === 'failed', 'the hand-off-result turn failed')
      // A delivered turn the human cancels: `cancelled`, retryable before the clear.
      const { release } = gatedScript(h, [h.backend.deliveries.length])
      const cancelledPost = await post(h, roomId, 'Ada', 'hold')
      const cancelledOp = opsOf(cancelledPost)[0]!
      await waitFor(() => h.backend.deliveries.length, (n) => n > 0 && textOf(h.backend.deliveries.at(-1)!.input).includes('hold'), 'the hanging delivery')
      await turns.cancel(cancelledOp)
      await waitFor(() => stateOf(h, cancelledOp), (state) => state === 'cancelled', 'cancelled by the user')
      release()
      await waitFor(() => turns.pendingCount(), (count) => count === 0, 'nothing pending')

      await facade.rooms.clearHistory(roomId)

      const refused = (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && /before the room history was cleared/u.test(error.message)
      for (const operationId of [failedOp, handoffTurn.operationId, resultTurn.operationId, cancelledOp]) {
        await assert.rejects(turns.retry(operationId), refused)
      }
      assert.deepEqual([failedOp, handoffTurn.operationId, resultTurn.operationId, cancelledOp].map((operationId) => turns.recordOf(operationId)?.state).sort(), ['cancelled', 'failed', 'failed', 'failed'], 'nothing was reserved again')
      assert.equal(turns.pendingCount(), 0)
      // A turn triggered after the point retries as before: reserved again, delivered, done (one failure per FAIL post).
      let failuresLeft = 0
      h.backend.script = async (_botId, input) => (textOf(input).includes(FAIL) && failuresLeft-- > 0 ? Promise.reject(new Error('boom')) : 'recovered')
      failuresLeft = 1
      const after = await post(h, roomId, 'Ada', `${FAIL} after the clear`)
      const afterOp = opsOf(after)[0]!
      await waitFor(() => stateOf(h, afterOp), (state) => state === 'failed', 'the post-clear turn failed')
      const deliveriesBefore = h.backend.deliveries.length
      await turns.retry(afterOp)
      await waitFor(() => stateOf(h, afterOp), (state) => state === 'done', 'the retried turn is done')
      assert.equal(h.backend.deliveries.length, deliveriesBefore + 1, 'one more delivery')
      await waitFor(() => turns.pendingCount(), (count) => count === 0, 'its reservation is released')
      // A second clear moves the line: what was retryable a moment ago is refused now.
      failuresLeft = 1
      const twice = await post(h, roomId, 'Ada', `${FAIL} twice`)
      const twiceOp = opsOf(twice)[0]!
      await waitFor(() => stateOf(h, twiceOp), (state) => state === 'failed', 'fails too')
      await facade.rooms.clearHistory(roomId)
      await assert.rejects(turns.retry(twiceOp), refused)
      assert.equal(stateOf(h, twiceOp), 'failed')
    } finally {
      await h.cleanup()
    }
  })
})

/** The texts of a catch-up snapshot (the JSON array `fitCatchUp` serialized). */
const catchUpTexts = (catchUp: string): string[] => (JSON.parse(catchUp) as CatchUpLine[]).map((line) => line.text)
/** Waits until `count` turns of the room exist and every one is `done`. */
const settled = (h: AppHarness, roomId: string, count: number) =>
  waitFor(() => h.app().facade.turns.list(roomId), (list) => list.length === count && list.every((turn) => turn.state === 'done'), `${count} done turns`)
/** Waits until the room holds exactly `count` posts (the reply of a done turn lands one hop later). */
const postsAre = async (h: AppHarness, roomId: string, count: number): Promise<void> => {
  await waitFor(async () => (await h.app().facade.posts.page(roomId)).length, (n) => n === count, `${count} posts`)
}
const deliveryNo = async (h: AppHarness, index: number): Promise<Delivery> =>
  (await waitFor(() => h.backend.deliveries[index], (delivery) => delivery !== undefined, `delivery ${index}`))!

describe('catch-up gating at the clear point (design 004 S4, N2 / K5)', () => {
  // The gating is observable only for a bot that does not own the last pre-clear turn: the domain `seen` rule
  // (shared/domain/catchUp.ts) already cuts the window right after a bot's own last reply, gated or not. So these
  // tests address a bot whose pre-clear turns are not the last thing before the point.

  it('a post after the point reserves a turn whose catch-up holds nothing from before it: the pre-clear posts and the replies to them are gone from it', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns } = h.app()
      const { bob, roomId } = await twoBots(h)
      h.backend.script = () => 'ada answered'
      await post(h, roomId, 'Ada', 'before one')
      await settled(h, roomId, 1)
      await postsAre(h, roomId, 2)
      await post(h, roomId, 'Ada', 'before two')
      await settled(h, roomId, 2)
      await postsAre(h, roomId, 4)
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.botId === bob).length, 0, 'Bob never spoke before the point')

      await facade.rooms.clearHistory(roomId)

      // Bob's first turn of the room, reserved after the point: ungated it would read all four pre-clear lines.
      const after = await post(h, roomId, 'Bob', 'after the clear')
      const afterOp = opsOf(after)[0]!
      // The reserved turn's frozen context (I4), read from the record — and what the delivery carried.
      const context = turns.recordOf(afterOp)?.context
      assert.ok(context !== undefined)
      assert.deepEqual(catchUpTexts(context), [], 'nothing post-clear is in the room yet: the catch-up is empty, not the pre-clear exchange')
      const delivery = await deliveryNo(h, 2)
      assert.equal(delivery.botId, bob)
      assert.equal(delivery.input.catchUp, context)
      for (const gone of ['before one', 'before two', 'ada answered']) assert.equal(context.includes(gone), false, `${gone} left the catch-up`)
      await settled(h, roomId, 3)
    } finally {
      await h.cleanup()
    }
  })

  it('quoting a pre-clear bot reply after the clear: the turn body carries the quoted reply in full, the catch-up holds only the post-clear lines', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { ada, bob, roomId } = await twoBots(h)
      h.backend.script = () => 'the pre-clear answer, in full'
      await post(h, roomId, 'Ada', 'a question')
      await settled(h, roomId, 1)
      await postsAre(h, roomId, 2)
      const reply = (await facade.posts.page(roomId))[1]!
      assert.equal(reply.author.kind, 'bot')
      // Bob's pre-clear reply sits after Ada's own last turn: without the gate it would be news to Ada.
      h.backend.script = () => 'bob pre-clear take'
      await post(h, roomId, 'Bob', 'your take')
      await settled(h, roomId, 2)
      await postsAre(h, roomId, 4)

      await facade.rooms.clearHistory(roomId)

      h.backend.script = () => 'bob after'
      await post(h, roomId, 'Bob', 'after the clear')
      await settled(h, roomId, 3)
      await postsAre(h, roomId, 6)

      // F14: the quote is the human's explicit act — it goes through (the quoted bot is woken, no @ needed).
      const quoted = await facade.rooms.post({ roomId, authorId: 'human', text: '第二段展开讲讲', commandId: commandId(), replyToPostId: reply.id })
      assert.deepEqual(quoted.audience, [ada], 'Ada is woken by the quote alone')
      const delivery = await deliveryNo(h, 3)
      assert.equal(delivery.botId, ada)
      assert.ok(delivery.input.body.includes('<quoted_post>\nthe pre-clear answer, in full\n</quoted_post>'), 'the quoted full text rides on the body')
      assert.ok(delivery.input.body.includes('第二段展开讲讲'), 'the quoting post reaches the bot as the instruction')
      // The quoting post itself is `original`, never a line. The catch-up is gated: Bob's post-clear exchange is in,
      // his pre-clear post and reply and the quoted reply are not.
      const lines = JSON.parse(delivery.input.catchUp) as CatchUpLine[]
      assert.deepEqual(lines.map((line) => line.text), ['@Bob after the clear', 'bob after'])
      assert.equal(lines.some((line) => line.text === reply.text || line.text.includes('pre-clear')), false)
      await settled(h, roomId, 4)
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.botId === bob).length, 2, 'Bob is not woken by a quote of Ada')
    } finally {
      await h.cleanup()
    }
  })

  it('a bot with no reply after the point gets every line after it: the posts and the other bot\'s completed reply', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bob, roomId } = await twoBots(h)
      h.backend.script = () => 'a reply'
      await post(h, roomId, 'Ada', 'before the clear')
      await settled(h, roomId, 1)
      await postsAre(h, roomId, 2)
      await facade.rooms.clearHistory(roomId)
      await post(h, roomId, 'Ada', 'after one')
      await settled(h, roomId, 2)
      await postsAre(h, roomId, 4)

      await post(h, roomId, 'Bob', 'after two')

      const delivery = await deliveryNo(h, 2)
      assert.equal(delivery.botId, bob)
      // Bob never spoke past the point, so seen is -1: both post-clear lines are his (his own triggering post is `original`).
      assert.deepEqual(catchUpTexts(delivery.input.catchUp), ['@Ada after one', 'a reply'], 'every line past the point; the pre-clear exchange is not there')
      await settled(h, roomId, 3)
    } finally {
      await h.cleanup()
    }
  })
})
