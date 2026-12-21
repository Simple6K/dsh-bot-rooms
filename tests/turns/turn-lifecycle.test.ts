/**
 * Design 008 review · lifecycle paths of the turn timer and the activity ring that `turn-idle.test.ts` left
 * unpinned, through the real composition root with real timers and small budgets: a failed delivery freezes its
 * ring with `ranMs` and failed lines (§4.1 ⑥ / F12), an answer that comes after the ceiling ends by the ceiling
 * and grants no new idle window (F7 / K3), a signal that finds a `reserved` turn is logged once and builds no
 * ring (F10), a cancel that settles before the delivery returns freezes without `ranMs` (F17), two cards keep
 * the pause until the last one is answered (N2), a signal after the abort neither re-arms nor logs twice, and a
 * ceiling over Node's longest timer does not spin.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TurnActivityDto } from '../../shared/protocol/dto.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import { TurnFailed } from '../../host/ports.ts'
import { createAppHarness, commandId, disposeAll, waitFor, type AppHarness } from '../helpers/app-harness.ts'

const delay = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

const QUESTION = { callId: 'toolu_1', toolName: 'AskUserQuestion', title: 'Color pick', questions: [{ prompt: 'Red or blue?', options: ['Red', 'Blue'] }] }

async function roomWithBot(h: AppHarness, name: string): Promise<{ readonly botId: string; readonly roomId: string; readonly name: string }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name })
  const room = await facade.rooms.create({ name: `room-${name}`, memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, roomId: room.id, name }
}

async function post(h: AppHarness, roomId: string, name: string, text: string): Promise<string> {
  const posted = await h.app().facade.rooms.post({ roomId, authorId: 'human', text: `@${name} ${text}`, commandId: commandId() })
  return posted.turns[0]!.operationId
}

/** Posts once and waits for the turn to end; the terminal event's frozen ring is what the board carried. */
async function oneTurn(h: AppHarness, roomId: string, name: string, text: string, end: 'done' | 'failed' | 'cancelled'): Promise<{ readonly opId: string; readonly ring: TurnActivityDto }> {
  const { facade } = h.app()
  const rings = new Map<string, TurnActivityDto>()
  const close = facade.turns.subscribe((opId, state) => { if (state === end) rings.set(opId, facade.turns.activityOf(opId) as TurnActivityDto) })
  const opId = await post(h, roomId, name, text)
  await waitFor(() => facade.turns.get(opId)?.state, (state) => state === end, `the turn to end ${end}`)
  close()
  const ring = rings.get(opId)
  assert.ok(ring !== undefined, 'the terminal event carried the frozen ring')
  return { opId, ring }
}

const timeoutLogs = (h: AppHarness, opId: string): string[] => h.logs.filter((entry) => entry.event === 'turn.timeout' && entry.data.operationId === opId).map((entry) => String(entry.data.cause))

/** The question cards of the room, oldest first. */
const questionCards = async (h: AppHarness, roomId: string, afterSeq: number) =>
  (await h.app().facade.posts.page(roomId)).filter((post) => post.seq > afterSeq && post.card?.type === 'question')

describe('turn lifecycle (design 008 review)', () => {
  it('(n) §4.1 ⑥ / F12: a failed delivery freezes its ring in `deliver` — the terminal event carries the running time and the still-running line closed as failed', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Nia')
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'pnpm test')
        await delay(40)
        throw new TurnFailed('boom')
      }
      const { opId, ring } = await oneTurn(h, roomId, name, 'go', 'failed')
      assert.equal(h.app().turns.recordOf(opId)?.error, 'boom')
      assert.deepEqual(ring.steps.map((step) => [step.text, step.state]), [['tool: Bash · pnpm test', 'failed']], 'F12: a line whose end never came closes as failed')
      assert.ok(ring.ranMs !== undefined && ring.ranMs >= 35, `the delivery's running time is in the frozen ring, got ${String(ring.ranMs)} ms`)
      assert.equal(timeoutLogs(h, opId).length, 0, 'no timer ended this turn')
    } finally {
      await h.cleanup()
    }
  })

  it('(o) F7 / K3: an answer that comes after the ceiling ends the turn by the ceiling at once — the resume grants no new idle window', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 300, turnWallMaxMs: 150 })
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Oli')
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)
        assert.ok(sink?.onQuestion !== undefined)
        // An open tool parks the timer on the ceiling alone (N1b); the question pauses it 100 ms in, before the 150 ms ceiling.
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'long job')
        await delay(100)
        const asked = sink.onQuestion({ ...QUESTION, turnOpId: '' })
        await asked
        return await new Promise<string>(() => undefined)
      }
      const posted = await h.app().facade.rooms.post({ roomId, authorId: 'human', text: '@Oli pick', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      const card = await waitFor(() => questionCards(h, roomId, posted.post.seq), (cards) => cards.length === 1, 'the question card').then((cards) => cards[0])
      assert.ok(card !== undefined)
      // The pause outlives the ceiling: the ceiling counts no waiting time (K2 / K3), so the turn is still live.
      await delay(300)
      assert.equal(facade.turns.get(opId)?.state, 'delivered', 'a paused turn outlives the ceiling')
      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      const answeredAt = Date.now()
      await service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card.id, answers: ['Red'], choices: [['Red']] })
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to end by the ceiling')
      const record = h.app().turns.recordOf(opId)
      assert.ok(record !== undefined)
      assert.equal(record.error, 'ceiling', 'the remaining ~50 ms of ceiling, not a fresh 300 ms idle window')
      assert.deepEqual(timeoutLogs(h, opId), ['ceiling'])
      const sinceAnswer = record.updatedAt - answeredAt
      assert.ok(sinceAnswer < 280, `ended by the ceiling, not by a new idle budget: ${String(sinceAnswer)} ms after the answer`)
      assert.ok(sinceAnswer >= 35, `the ~50 ms of ceiling that were left still ran: ${String(sinceAnswer)} ms`)
    } finally {
      await h.cleanup()
    }
  })

  it('(p) F10: a signal that finds a `reserved` turn (its session still opening) is logged once as turn.activityOrphan with the session key and builds no ring', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name, botId } = await roomWithBot(h, 'Pia')
      const { facade } = h.app()
      // A first turn registers the bot's sink; a forgotten session makes the next turn open its session again.
      h.backend.script = async (id) => { h.backend.heartbeat(id); return 'ok' }
      await oneTurn(h, roomId, name, 'one', 'done')
      await h.app().turns.forgetSession(botId, roomId)
      h.backend.script = async () => 'ok'
      let release: () => void = () => undefined
      h.backend.openGate = new Promise<void>((resolve) => { release = resolve })
      const opId = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.opens.length, (count) => count === 2, 'the second open to start')
      assert.equal(facade.turns.get(opId)?.state, 'reserved')
      h.backend.heartbeat(botId)
      h.backend.toolStart(botId, 'early', 'Read', 'a.ts')
      const orphans = h.logs.filter((entry) => entry.event === 'turn.activityOrphan')
      assert.equal(orphans.length, 2, 'each signal of the reserved turn is logged')
      assert.deepEqual(orphans.map((entry) => entry.data), [
        { operationId: opId, botId, roomId, type: 'heartbeat' },
        { operationId: opId, botId, roomId, type: 'tool-start' },
      ])
      assert.equal(facade.turns.activityOf(opId), undefined, 'no ring for a turn that was never delivered to (都不建环)')
      release()
      h.backend.openGate = undefined
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'done', 'the turn to run once its session opened')
      assert.equal(h.logs.filter((entry) => entry.event === 'turn.activityOrphan').length, 2, 'nothing was logged for the delivered turn')
      h.backend.heartbeat(botId)
      assert.equal(facade.turns.activityOf(opId), undefined, 'a backend that signalled only while reserved still has no ring')
    } finally {
      await h.cleanup()
    }
  })

  it('(q) F17 / §4.1 ⑥: a cancel that settles while the delivery is still inside the adapter freezes the ring without ranMs — the open line closes as failed, and deliver\'s later freeze changes nothing', async () => {
    const h = await createAppHarness()
    h.backend.abortExitMs = 120
    try {
      const { roomId, name } = await roomWithBot(h, 'Quin')
      const { facade } = h.app()
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'sleep 1000')
        return await new Promise<string>(() => undefined)
      }
      const opId = await post(h, roomId, name, 'go')
      await waitFor(() => facade.turns.activityOf(opId)?.toolCalls, (count) => count === 1, 'the open tool line')
      await h.app().turns.cancelRoom(roomId)
      assert.equal(facade.turns.get(opId)?.state, 'cancelled')
      const frozen = facade.turns.activityOf(opId)
      assert.ok(frozen !== undefined)
      assert.deepEqual(frozen.steps.map((step) => step.state), ['failed'], 'the line still running closes as failed')
      assert.equal('ranMs' in frozen, false, 'no running time: the runtime existed, but the turn ended before its delivery returned')
      await waitFor(() => h.backend.inflight.size, (size) => size === 0, 'the aborted delivery to leave the adapter')
      assert.deepEqual(facade.turns.activityOf(opId), frozen, 'idempotent (N5): the first freeze wins')
    } finally {
      await h.cleanup()
    }
  })

  it('(r) N2 / F6: two cards of one turn — answering the first keeps the pause; the turn ends only after the second, one idle budget later', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 300 })
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Rai')
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)
        assert.ok(sink?.onQuestion !== undefined)
        const first = sink.onQuestion({ ...QUESTION, callId: 'c1', turnOpId: '' })
        const second = sink.onQuestion({ ...QUESTION, callId: 'c2', title: 'Second pick', turnOpId: '' })
        await Promise.all([first, second])
        return await new Promise<string>(() => undefined)
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Rai pick twice', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      const cards = await waitFor(() => questionCards(h, roomId, posted.post.seq), (list) => list.length === 2, 'both question cards')
      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      const answer = async (postId: string): Promise<void> => {
        await service.dispatch({ commandId: commandId(), type: 'item.answer', postId, answers: ['Red'], choices: [['Red']] })
      }
      await answer(cards[0]!.id)
      // Longer than the whole budget after the first answer: the turn still waits on the second card, so it is not silent.
      await delay(500)
      assert.equal(facade.turns.get(opId)?.state, 'delivered', 'answering one of two cards arms no idle timer')
      assert.deepEqual(timeoutLogs(h, opId), [])
      const secondAnswerAt = Date.now()
      await answer(cards[1]!.id)
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out after the second answer')
      const record = h.app().turns.recordOf(opId)
      assert.ok(record !== undefined)
      assert.equal(record.error, 'timeout')
      assert.deepEqual(timeoutLogs(h, opId), ['idle'], 'one idle budget, counted from the last answer')
      const sinceSecond = record.updatedAt - secondAnswerAt
      assert.ok(sinceSecond >= 280 && sinceSecond <= 900, `a full budget after the last answer, got ${String(sinceSecond)} ms`)
    } finally {
      await h.cleanup()
    }
  })

  it('(s) a signal after the abort: the tool pair that closes while the adapter drains re-arms nothing and turn.timeout is logged once, with the cause the settlement carries', async () => {
    let h: AppHarness | undefined
    // Like cli-acp, which keeps reading frames until its cancel is acknowledged: the abort stands in for the adapter.
    h = await createAppHarness({ turnRunMaxMs: 60, turnWallMaxMs: 75, log: (event, data) => {
      if (event !== 'turn.timeout') return
      setTimeout(() => {
        h?.backend.toolStart(data.botId as string, 'late', 'Bash', 'echo late')
        h?.backend.toolEnd(data.botId as string, 'late', 'done')
      }, 20)
    } })
    h.backend.abortExitMs = 120
    try {
      const { roomId } = await roomWithBot(h, 'Sam')
      h.backend.script = async (id) => { h.backend.heartbeat(id); return await new Promise<string>(() => undefined) }
      const posted = await h.app().facade.rooms.post({ roomId, authorId: 'human', text: '@Sam go', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await waitFor(() => h.app().facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out')
      await waitFor(() => h.backend.inflight.size, (size) => size === 0, 'the aborted delivery to leave the adapter')
      assert.deepEqual(timeoutLogs(h, opId), ['idle'], 'the idle budget ended the turn; the later ceiling was not logged as a second, contradicting cause')
      const ring = h.app().facade.turns.activityOf(opId)
      assert.ok(ring !== undefined)
      assert.deepEqual(ring.steps.map((step) => step.state), ['done'], 'the late pair still reached the ring before the freeze (F9 only guards terminal turns)')
    } finally {
      await h.cleanup()
    }
  })

  it('(t) a ceiling past Node\'s longest timer does not spin: with an open tool the re-arm clamps to 2^31 − 1 ms and no overflow warning is raised', async () => {
    // The idle budget fires first (50 ms); its callback re-arms with the tool open, so only the absurd ceiling is left.
    const h = await createAppHarness({ turnRunMaxMs: 50, turnWallMaxMs: 2 ** 32 })
    const overflows: string[] = []
    const onWarning = (warning: Error): void => { if (warning.name === 'TimeoutOverflowWarning') overflows.push(warning.message) }
    process.on('warning', onWarning)
    try {
      const { roomId, name } = await roomWithBot(h, 'Tia')
      const { facade } = h.app()
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'long job')
        return await new Promise<string>(() => undefined)
      }
      const opId = await post(h, roomId, name, 'go')
      await waitFor(() => facade.turns.activityOf(opId)?.toolCalls, (count) => count === 1, 'the open tool line')
      // Unclamped, the re-arm for ~2^32 ms would fire at once, re-arm, and repeat about a thousand times a second.
      await delay(200)
      assert.equal(facade.turns.get(opId)?.state, 'delivered')
      assert.deepEqual(timeoutLogs(h, opId), [], 'neither deadline ended the turn')
      assert.deepEqual(overflows, [])
      await facade.turns.cancel(opId)
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'cancelled', 'the cancel to end the turn')
    } finally {
      process.off('warning', onWarning)
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
