/**
 * Design 009 S3 (link 1, host/rooms `turnFinished`), the edges: a target that declined before (F4), other trigger
 * kinds (N2), a paused asker (K9), a target gone from the room or deleted (F3 / F5), two settlements at the same
 * attempts (N1 / D2) and a queued receipt under a history clear (F6). The main flow is `handoff-receipt.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { Turn } from '../../shared/domain/index.ts'
import { TurnFailed } from '../../host/ports.ts'
import { mailKey } from '../../host/handoff/index.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type ReplyScript } from '../helpers/app-harness.ts'
import { BOOM, chain, endPostsOf, handoffOf, handoffsOf, logsOf, noticeOf, receiptStateOf, receiptsOf, roomWith, triggerOf, waitReceipts } from './receipt-helpers.ts'

describe('the edges of a hand-off receipt (design 009 S3, link 1)', () => {
  it('(k) a target that declined before its turn failed → no receipt turn, the post says declined (F4)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      // The target calls the handoff_reply tool from inside its turn (the tool is L4; the Facade call stands in) —
      // the decline is recorded before the turn fails, so the failure finds it.
      h.backend.script = (async (botId, input) => {
        if (botId === alice) return input.trigger.kind === 'post' ? '@Bob please' : 'ok'
        if (input.trigger.kind === 'handoff') await facade.handoff.reply(bob, input.trigger.mailId, false, 'too busy')
        throw new TurnFailed('boom-target')
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'Bob woken') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'declined' } })
      await tick()
      assert.equal(receiptsOf(h, { alice, roomId }).length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(f\') the hand-off mail gone at settlement time → receipt failed without a name, logged, no turn; the post still lands (F18)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      const storage = h.app().storage
      h.backend.script = (async (botId, input) => {
        if (botId === alice) return input.trigger.kind === 'post' ? '@Bob please' : 'ok'
        if (input.trigger.kind === 'handoff') await storage.mails.delete(mailKey(input.trigger.mailId))
        throw new TurnFailed('boom-target')
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'Bob woken') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: '', state: 'failed', detail: 'hand-off mail not found' } })
      assert.equal(logsOf(h, 'handoff.receiptFailed').some((data) => data.code === 'MailNotFound'), true)
      await tick()
      assert.equal(receiptsOf(h, { alice, roomId }).length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(m) a wake turn\'s failure post carries turn-failed without a receipt; no handoff_failed turn exists (N2)', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice] = bots as [string, string]
      h.backend.script = ((_botId, input) => {
        if (input.trigger.kind === 'wake') throw new TurnFailed('wake-boom')
        return 'ok'
      }) as ReplyScript
      const wake = (await turns.reserve({ kind: 'wake', roomId, eventId: 'evt-1' }, [alice]))[0] as Turn
      await turns.pushFifo([wake])
      const notice = await waitFor(() => noticeOf(h, roomId, wake.operationId), (found) => found !== undefined, 'the wake failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: wake.operationId })
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'handoff_failed').length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(m\') a declined receipt (handoff_result) turn that fails gets the plain turn-failed post and produces no receipt', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      h.backend.script = ((botId, input) => {
        if (botId === alice) {
          if (input.trigger.kind === 'handoff_result') throw new TurnFailed('result-boom')
          return '@Bob please'
        }
        if (input.trigger.kind === 'handoff') void facade.handoff.reply(bob, input.trigger.mailId, false, 'no time').catch((error: unknown) => { console.error(error) })
        return 'declined'
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const result = await waitFor(() => facade.turns.list(roomId).find((turn) => turn.botId === alice && turn.trigger.kind === 'handoff_result'), (turn) => turn !== undefined, 'the result turn') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, result.operationId), (found) => found !== undefined, 'the result turn\'s failure post')
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: result.operationId })
      await waitFor(() => facade.turns.get(result.operationId)?.state, (state) => state === 'failed', 'the result turn failed')
      await tick()
      assert.equal(receiptsOf(h, { alice, roomId }).length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(m\'\') a wake turn whose bot row is gone before delivery → failed 「bot removed」, a post without notice (the retry would be BotNotFound) and no receipt', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice] = bots as [string, string]
      const wake = (await turns.reserve({ kind: 'wake', roomId, eventId: 'evt-1' }, [alice]))[0] as Turn
      // The row goes without `bot.remove`'s cancel sweep: the delivery path settles it (the F5 race), so the failure post is written for a bot that is gone.
      await h.app().storage.bots.delete(alice)
      await turns.pushFifo([wake])
      const posts = await waitFor(() => endPostsOf(h, roomId, wake.operationId), (list) => list.length === 1, 'the failure post')
      assert.equal(h.app().turns.recordOf(wake.operationId)?.error, 'bot removed')
      assert.equal(posts[0]!.notice, undefined, 'no receipt to hide the button through, so the host withholds the notice')
      assert.equal(posts[0]!.text.includes('重试'), false)
      await assert.rejects(facade.turns.retry(wake.operationId), (error: unknown) => error instanceof BotRoomsError && error.code === 'BotNotFound')
      assert.equal(facade.turns.list(roomId).filter((turn) => turn.trigger.kind === 'handoff_failed').length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(n) a paused asker still receives the receipt (K9)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      h.backend.script = (async (botId, input) => {
        if (botId === alice) return input.trigger.kind === 'post' ? '@Bob please' : 'ok'
        // The pause is written before B's turn fails: the pause itself must not keep the receipt back.
        await facade.bots.update(alice, { paused: true })
        return BOOM()
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'Bob woken') as Turn
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.equal(facade.bots.get(alice)?.paused, true)
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
      await waitFor(() => receiptsOf(h, { alice, roomId }).length, (count) => count === 1, 'the receipt exists')
      assert.equal(facade.turns.get(receiptsOf(h, { alice, roomId })[0]!.operationId)?.botId, alice)
    } finally {
      await h.cleanup()
    }
  })

  it('(o) B removed from the room before delivery → cancelled 「bot left the room」 at attempts 0 → a cancelled receipt and a turn-cancelled post (F3)', async () => {
    const h = await createAppHarness({ now: () => 1_700 })
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      let hanging = false
      h.backend.script = ((botId) => {
        if (botId === alice) return '@Bob please'
        // B's first turn hangs, so the hand-off turn stays queued until B is gone from the room.
        if (!hanging) { hanging = true; return gate.then(() => 'late') }
        return BOOM()
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Bob hang', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.some((delivery) => delivery.botId === bob), (held) => held, 'Bob busy')
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'the queued hand-off turn') as Turn
      assert.equal(facade.turns.get(target.operationId)?.state, 'reserved')
      await facade.rooms.removeMember(roomId, bob)
      release()
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the cancel post')
      assert.deepEqual(notice, { kind: 'turn-cancelled', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } })
      assert.equal(h.app().turns.recordOf(target.operationId)?.attempts, 0)
      const [receipt] = await waitReceipts(h, { alice, roomId }, 1)
      const mailId = target.trigger.kind === 'handoff' ? target.trigger.mailId : ''
      assert.equal(receipt!.operationId, `turn:mail:${mailId}:failed:0:1700`, 'the attempts-0 receipt of the mail')
      assert.equal(triggerOf(receipt!).outcome, 'cancelled')
      assert.equal(triggerOf(receipt!).error, 'bot left the room')
    } finally {
      await h.cleanup()
    }
  })

  it('(o\') B\'s bot row gone before delivery → the turn settles failed 「bot removed」 → a receipt whose state is targetGone (no retry button, F5)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      let hanging = false
      h.backend.script = ((botId) => {
        if (botId === alice) return '@Bob please'
        if (!hanging) { hanging = true; return gate.then(() => 'late') }
        return BOOM()
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Bob hang', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.some((delivery) => delivery.botId === bob), (held) => held, 'Bob busy')
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const target = await waitFor(() => handoffsOf(h, { bob, roomId })[0], (turn) => turn !== undefined, 'the queued hand-off turn') as Turn
      // The row goes without `bot.remove`'s cancel sweep: the delivery path is the one that settles (the F5 race).
      await h.app().storage.bots.delete(bob)
      release()
      const notice = await waitFor(() => noticeOf(h, roomId, target.operationId), (found) => found !== undefined, 'the failure post')
      assert.equal(h.app().turns.recordOf(target.operationId)?.error, 'bot removed')
      // #31: the target's name comes from the mail (recorded at commit), so the row being gone no longer shows the id.
      assert.deepEqual(notice, { kind: 'turn-failed', turnOpId: target.operationId, receipt: { botName: 'Alice', targetName: 'Bob', state: 'targetGone' } })
      assert.equal(receiptsOf(h, { alice, roomId }).length, 1, 'A is told anyway and may hand the work to someone else')
    } finally {
      await h.cleanup()
    }
  })

  it('(o\'\') a retry that ends before delivery leaves the attempts alone → the settlement time tells the two receipts apart (N1 / D2)', async () => {
    let clock = 1_000
    const h = await createAppHarness({ now: () => clock })
    try {
      const { facade } = h.app()
      const c = await chain(h)
      const target = handoffOf(h, c)
      const mailId = target.trigger.kind === 'handoff' ? target.trigger.mailId : ''
      const [first] = await waitReceipts(h, c, 1)
      assert.equal(first!.operationId, `turn:mail:${mailId}:failed:1:1000`)
      // The human retries B; B is busy with a new post turn, so the retry waits in its FIFO — then B leaves the room.
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      let hanging = false
      h.backend.script = ((botId) => {
        if (botId === c.bob && !hanging) { hanging = true; return gate.then(() => 'late') }
        return 'ok'
      }) as ReplyScript
      await facade.rooms.post({ roomId: c.roomId, authorId: 'human', text: `@Bob hang`, commandId: commandId() })
      await waitFor(() => h.backend.deliveries.some((delivery) => delivery.botId === c.bob && delivery.input.trigger.kind === 'post'), (held) => held, 'Bob busy')
      clock += 1_000
      await facade.turns.retry(target.operationId)
      await waitFor(() => facade.turns.get(target.operationId)?.state, (state) => state === 'reserved', 'the retry queued')
      await facade.rooms.removeMember(c.roomId, c.bob)
      release()
      const receipts = await waitReceipts(h, c, 2)
      assert.deepEqual(receipts.map((turn) => turn.operationId).sort(), [`turn:mail:${mailId}:failed:1:1000`, `turn:mail:${mailId}:failed:1:2000`].sort())
      assert.equal(h.app().turns.recordOf(target.operationId)?.attempts, 1, 'a turn cancelled before delivery counts no attempt')
      const posts = await waitFor(() => endPostsOf(h, c.roomId, target.operationId), (list) => list.length === 2, 'both failure posts')
      assert.deepEqual(posts.map(receiptStateOf), ['notified', 'notified'])
      await waitFor(() => h.backend.deliveries.filter((delivery) => delivery.botId === c.alice && delivery.input.trigger.kind === 'handoff_failed').length, (count) => count === 2, 'both receipts delivered')
      assert.equal(h.app().turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('(q\') a receipt still queued when the history is cleared is cancelled by C2 and never delivered (F6 / N6); the C2–C5 window itself is S2 (q)\'s delivery guard', async () => {
    const h = await createAppHarness()
    try {
      const { facade, turns } = h.app()
      const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
      const [alice, bob] = bots as [string, string]
      let releaseBob: () => void = () => undefined
      const bobGate = new Promise<void>((resolve) => { releaseBob = resolve })
      let releaseAlice: () => void = () => undefined
      const aliceGate = new Promise<void>((resolve) => { releaseAlice = resolve })
      let hanging = false
      h.backend.script = ((botId, input) => {
        if (botId === bob) return bobGate.then(() => { throw new TurnFailed('boom-target') })
        if (input.trigger.kind === 'post' && input.body.includes('hang')) { hanging = true; return aliceGate.then(() => 'late') }
        return input.trigger.kind === 'post' ? '@Bob please' : 'ok'
      }) as ReplyScript
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.some((delivery) => delivery.botId === bob), (held) => held, 'Bob held')
      // A's second post turn hangs, so the receipt waits in A's FIFO behind it.
      await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice hang', commandId: commandId() })
      await waitFor(() => hanging, (held) => held, 'Alice busy')
      releaseBob()
      const [receipt] = await waitReceipts(h, { alice, roomId }, 1)
      assert.equal(turns.get(receipt!.operationId)?.state, 'reserved')
      await facade.rooms.clearHistory(roomId)
      await waitFor(() => turns.get(receipt!.operationId)?.state, (state) => state === 'cancelled', 'the queued receipt cancelled by the clear')
      assert.equal(turns.recordOf(receipt!.operationId)?.error, 'history cleared')
      releaseAlice()
      await waitFor(() => turns.pendingCount(), (count) => count === 0, 'every reservation released')
      await tick()
      assert.equal(h.backend.deliveries.filter((delivery) => delivery.botId === alice && delivery.input.trigger.kind === 'handoff_failed').length, 0, 'A was never told about a pre-clear failure')
      assert.equal(receiptsOf(h, { alice, roomId }).length, 1)
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
