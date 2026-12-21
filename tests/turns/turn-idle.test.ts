/**
 * Design 008 §8 S3 · the idle timeout and the activity ring's life through the real composition root, with
 * real timers and small budgets (the way `tests/app/final-review.test.ts` does F2): the 30-minute budget
 * becomes a silence budget that any activity signal pushes back (K1), an open tool call suspends it (N1b,
 * user decision §10-7), a pause for a human still wins (N2 / F6) and a wall ceiling backs it all up (K2 / K12);
 * the ring is pushed at most once a second (K7), freezes at settlement (N5) and is evicted per (bot, room)
 * (N7). S4 makes the three real adapters raise the signals the scripted backend raises here by hand.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import { subscribeFacade } from '../../host/api/subscribe.ts'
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

/**
 * A script that notes when its delivery started, signals as `signals` says, and then stays silent until the
 * timer ends it. The turn record's `updatedAt` (host clock) is the end; the upper bounds below are loose on
 * purpose — a loaded machine fires timers late — the lower bound is what proves a deadline was pushed back.
 */
function scriptThat(h: AppHarness, signals: (botId: string) => Promise<void> | void): { readonly startedAt: () => number } {
  let startedAt = 0
  h.backend.script = async (id) => {
    startedAt = Date.now()
    await signals(id)
    return await new Promise<string>(() => undefined)
  }
  return { startedAt: () => startedAt }
}

/** Posts to the room and waits for the turn to end `failed`; the result names the recorded error and how long the delivery ran. */
async function runUntilEnded(h: AppHarness, startedAt: () => number, roomId: string, mention: string): Promise<{ readonly opId: string; readonly ranMs: number; readonly error: string }> {
  const { facade } = h.app()
  const posted = await facade.rooms.post({ roomId, authorId: 'human', text: `@${mention} go`, commandId: commandId() })
  const opId = posted.turns[0]!.operationId
  await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out')
  const record = h.app().turns.recordOf(opId)
  assert.ok(record !== undefined)
  assert.equal(record.state, 'failed', 'both deadlines are failures of the turn (F2), never cancels')
  assert.notEqual(startedAt(), 0, 'the script noted its start')
  return { opId, ranMs: record.updatedAt - startedAt(), error: record.error ?? '' }
}

const timeoutLog = (h: AppHarness, opId: string): string | undefined => h.logs.find((entry) => entry.event === 'turn.timeout' && entry.data.operationId === opId)?.data.cause as string | undefined

describe('idle timeout (design 008 S3a)', () => {
  it('(a) F1 / N1: a backend that signals nothing keeps today\'s deadline — the delivery plus the budget — and has no ring', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60 })
    try {
      const { roomId, name } = await roomWithBot(h, 'Ada')
      const script = scriptThat(h, () => undefined)
      const { opId, ranMs, error } = await runUntilEnded(h, script.startedAt, roomId, name)
      assert.equal(error, 'timeout')
      assert.equal(timeoutLog(h, opId), 'idle')
      assert.ok(ranMs >= 50 && ranMs <= 600, `settled ~60 ms after delivery, got ${String(ranMs)} ms`)
      assert.equal(h.app().turns.activityOf(opId), undefined, 'no signal, no ring (F1)')
    } finally {
      await h.cleanup()
    }
  })

  it('(b) K1: a heartbeat every 20 ms keeps a 60 ms budget alive past 150 ms; the turn fails ~60 ms after the last one', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60 })
    try {
      const { roomId } = await roomWithBot(h, 'Bea')
      const { facade } = h.app()
      let lastBeatAt = 0
      scriptThat(h, async (id) => {
        for (let i = 0; i < 8; i += 1) {
          h.backend.heartbeat(id)
          lastBeatAt = Date.now()
          await delay(20)
        }
      })
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Bea go', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await delay(150)
      assert.equal(facade.turns.get(opId)?.state, 'delivered', 'still running 150 ms in: every beat moved the deadline')
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out after the beats stopped')
      const record = h.app().turns.recordOf(opId)
      assert.ok(record !== undefined)
      assert.equal(record.error, 'timeout')
      assert.equal(timeoutLog(h, opId), 'idle')
      const sinceLastBeat = record.updatedAt - lastBeatAt
      assert.ok(sinceLastBeat >= 50 && sinceLastBeat <= 500, `one budget after the last beat, got ${String(sinceLastBeat)} ms`)
    } finally {
      await h.cleanup()
    }
  })

  it('(c) K2 / F8: with the budget at 60 ms and the ceiling at 150 ms, non-stop heartbeats end at the ceiling as `failed ceiling` with the 上限 notice', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60, turnWallMaxMs: 150 })
    let beats: ReturnType<typeof setInterval> | undefined
    try {
      const { roomId, name } = await roomWithBot(h, 'Cyd')
      const script = scriptThat(h, (id) => { beats = setInterval(() => h.backend.heartbeat(id), 10) })
      const { opId, ranMs, error } = await runUntilEnded(h, script.startedAt, roomId, name)
      clearInterval(beats)
      assert.equal(error, 'ceiling')
      assert.equal(timeoutLog(h, opId), 'ceiling')
      assert.ok(ranMs >= 140 && ranMs <= 700, `settled at the ~150 ms ceiling, got ${String(ranMs)} ms`)
      const posts = await waitFor(() => h.app().facade.posts.page(roomId), (list) => list.some((post) => post.text.includes('超过运行时长上限')), 'the ceiling notice')
      assert.equal(posts.some((post) => post.text.includes('没有新输出')), false, 'the idle wording is not used for the ceiling')
      assert.ok(posts.some((post) => post.text.includes('已超时取消（超过运行时长上限），可点「重试」')))
    } finally {
      clearInterval(beats)
      await h.cleanup()
    }
  })

  it('(d) N2 / F6: signals during a paused question card re-arm nothing; after the answer the budget starts over from that moment', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 300 })
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Dee')
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)
        assert.ok(sink?.onQuestion !== undefined)
        const asked = sink.onQuestion({ ...QUESTION, turnOpId: '' })
        // 200 ms of signals while paused — a tool pair included: closing the last open tool is the one signal
        // that re-arms a timer outside its own expiry, and must not do so during a pause.
        for (let i = 0; i < 10; i += 1) {
          h.backend.heartbeat(id)
          if (i === 5) h.backend.toolStart(id, 'toolu_1', 'Read', 'src/app.ts')
          if (i === 6) h.backend.toolEnd(id, 'toolu_1', 'done')
          await delay(20)
        }
        // Like an agent that carries on working after the answer: only the turn timer can end this delivery.
        await asked
        return await new Promise<string>(() => undefined)
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Dee pick', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      const card = await waitFor(
        async () => (await facade.posts.page(roomId)).find((post) => post.seq > posted.post.seq && post.card?.type === 'question'),
        (post) => post !== undefined,
        'the question card',
      )
      assert.ok(card !== undefined)
      // Longer than the whole budget after the last signal (a timer wrongly armed during the pause would end the
      // turn at last signal + budget, ~500 ms in): a paused turn is not silent (N2).
      await delay(700)
      assert.equal(facade.turns.get(opId)?.state, 'delivered', 'a paused turn outlives its budget')
      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      const answeredAt = Date.now()
      await service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card.id, answers: ['Red'], choices: [['Red']] })
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out after the answer')
      const record = h.app().turns.recordOf(opId)
      assert.ok(record !== undefined)
      assert.equal(record.error, 'timeout')
      assert.equal(timeoutLog(h, opId), 'idle')
      const sinceAnswer = record.updatedAt - answeredAt
      assert.ok(sinceAnswer >= 280 && sinceAnswer <= 1_200, `a full budget after the answer, got ${String(sinceAnswer)} ms`)
    } finally {
      await h.cleanup()
    }
  })

  it('(l) N1b / F2: one tool call that never ends is alive — the 60 ms budget never fires, only the 150 ms ceiling does', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60, turnWallMaxMs: 150 })
    try {
      const { roomId, name } = await roomWithBot(h, 'Lee')
      const script = scriptThat(h, (id) => { h.backend.toolStart(id, 'toolu_1', 'Bash', 'pnpm test') })
      const { opId, ranMs, error } = await runUntilEnded(h, script.startedAt, roomId, name)
      assert.equal(error, 'ceiling')
      assert.equal(timeoutLog(h, opId), 'ceiling')
      assert.ok(ranMs >= 140 && ranMs <= 700, `settled at the ~150 ms ceiling, got ${String(ranMs)} ms`)
      const ring = h.app().turns.activityOf(opId)
      assert.ok(ring !== undefined)
      assert.equal(ring.toolCalls, 1)
      assert.equal(ring.steps.length, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('(m) N1b: the last tool-end re-arms a timer parked on the ceiling — the idle budget, counted from that tool-end, fires first', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60, turnWallMaxMs: 400 })
    try {
      const { roomId, name } = await roomWithBot(h, 'Em')
      const script = scriptThat(h, async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'pnpm test')
        await delay(100)
        h.backend.toolEnd(id, 'toolu_1', 'done')
      })
      const { opId, ranMs, error } = await runUntilEnded(h, script.startedAt, roomId, name)
      assert.equal(error, 'timeout', 'the budget after the tool-end (~160 ms), not the 400 ms ceiling')
      assert.equal(timeoutLog(h, opId), 'idle')
      assert.ok(ranMs >= 150 && ranMs <= 380, `settled ~160 ms after delivery, got ${String(ranMs)} ms`)
    } finally {
      await h.cleanup()
    }
  })
})

/** The real SSE exit over a bus: what the client would receive for one turn, oldest first (`drain(0)` is cumulative). */
function wire(h: AppHarness): { readonly entries: (opId: string) => TurnBoardEntryDto[]; readonly close: () => void } {
  const bus = new EventBus({ onFault: () => undefined })
  const close = subscribeFacade(h.app().facade, bus)
  return {
    close,
    entries: (opId) => bus.drain(0).flatMap((event) => (event.type === 'change' && event.kind === 'turn' && event.id === opId && event.turn !== undefined ? [event.turn] : [])),
  }
}

/** `/state` for the room, the way the route reads it (the `boardEntryOf` exit). */
const stateTurns = (h: AppHarness, roomId: string): TurnBoardEntryDto[] => {
  const bus = new EventBus({ onFault: () => undefined })
  return createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch }).state(roomId).turns
}

/** Posts once and waits for the turn to end; the reply is the operationId. */
async function oneTurn(h: AppHarness, roomId: string, name: string, text: string, end: 'done' | 'failed' = 'done'): Promise<string> {
  const { facade } = h.app()
  const posted = await facade.rooms.post({ roomId, authorId: 'human', text: `@${name} ${text}`, commandId: commandId() })
  const opId = posted.turns[0]!.operationId
  await waitFor(() => facade.turns.get(opId)?.state, (state) => state === end, `the turn to end ${end}`)
  return opId
}

describe('activity ring life (design 008 S3b)', () => {
  it('(e) N5 / F9 / F10: a signal after the settlement changes nothing — dropped silently in the delivered-without-runtime window and after the terminal write, with no turn.activityOrphan logged', async () => {
    let h: AppHarness | undefined
    let windowHits = 0
    // `turn.done` is logged after `runtime.delete` and before the executor's settle: the F10 window, hit from inside.
    h = await createAppHarness({ log: (event, data) => {
      if (event !== 'turn.done') return
      windowHits += 1
      h?.backend.toolStart(data.botId as string, 'late', 'Bash', 'echo late')
    } })
    try {
      const { roomId, name, botId } = await roomWithBot(h, 'Fay')
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Read', 'src/a.ts')
        h.backend.toolEnd(id, 'toolu_1', 'done')
        return 'ok'
      }
      const opId = await oneTurn(h, roomId, name, 'go')
      const frozen = h.app().facade.turns.activityOf(opId)
      assert.ok(frozen !== undefined)
      assert.deepEqual(frozen.steps.map((step) => step.state), ['done'], 'no line was added by the window signal')
      assert.ok(frozen.ranMs !== undefined && frozen.ranMs >= 0, 'a done turn froze with its running time')
      h.backend.toolStart(botId, 'late2', 'Bash', 'echo again')
      h.backend.heartbeat(botId)
      assert.deepEqual(h.app().facade.turns.activityOf(opId), frozen, 'frozen: a late signal adds no line and moves no clock')
      assert.equal(windowHits, 1, 'the signal was raised inside the F10 window')
      assert.equal(h.logs.some((entry) => entry.event === 'turn.activityOrphan'), false)
      assert.equal(h.logs.some((entry) => entry.event === 'turn.activityFailed'), false)
    } finally {
      await h.cleanup()
    }
  })

  it('(f) N7: the 11th ring of a (bot, room) evicts the 1st — that turn loses its ring and hears of it exactly once, without an activity; rings 2–10 stay', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Gus')
      h.backend.script = async (id) => { h.backend.heartbeat(id); return 'ok' }
      const wired = wire(h)
      const opIds: string[] = []
      for (let i = 0; i < 11; i += 1) opIds.push(await oneTurn(h, roomId, name, String(i)))
      const { turns } = h.app().facade
      assert.equal(turns.activityOf(opIds[0]!), undefined, 'the oldest ring was evicted by the 11th')
      for (const opId of opIds.slice(1)) assert.ok(turns.activityOf(opId) !== undefined, `the ring of ${opId} stays`)
      const first = wired.entries(opIds[0]!)
      const withRing = first.filter((entry) => entry.activity !== undefined)
      assert.equal(withRing.length, 1, 'the terminal event carried the ring')
      const replacement = first.slice(first.indexOf(withRing[0]!) + 1)
      assert.equal(replacement.length, 1, 'exactly one event after it')
      assert.deepEqual([replacement[0]!.state, 'activity' in replacement[0]!], ['done', false], 'the replacement carries no activity key')
    } finally {
      await h.cleanup()
    }
  })

  it('(f\') N7: a retry of the same turn drops the previous attempt\'s ring at markDelivered without an extra push; the new ring starts from its first signal', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Hal')
      const { facade } = h.app()
      const wired = wire(h)
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_a', 'Read', 'first.ts')
        throw new TurnFailed('boom')
      }
      const opId = await oneTurn(h, roomId, name, 'try', 'failed')
      assert.ok(facade.turns.activityOf(opId)?.steps[0]?.text.includes('first.ts'))
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_b', 'Bash', 'second.sh')
        return 'ok'
      }
      await facade.turns.retry(opId)
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'done', 'the retry to finish')
      const ring = facade.turns.activityOf(opId)
      assert.ok(ring !== undefined)
      assert.deepEqual(ring.steps.map((step) => [step.text, step.state]), [['tool: Bash · second.sh', 'done']], 'only the new attempt\'s line')
      assert.equal(ring.toolCalls, 1)
      // While the retry is queued the old summary still belongs to the last reply (design 008 §7 分歧五): the
      // `reserved` event carries it, `markDelivered`'s `delivered` event is the replacement, and no push was added.
      assert.deepEqual(
        wired.entries(opId).map((entry) => [entry.state, 'activity' in entry]),
        [
          ['reserved', false], ['delivered', false], ['delivered', true], ['failed', true],
          ['reserved', true], ['delivered', false], ['delivered', true], ['done', true],
        ],
      )
    } finally {
      await h.cleanup()
    }
  })

  it('(g) K7: 20 tool-starts within 1.2 s reach the board as at most 3 pushes of the running turn — the first at once, then one per second', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Ivy')
      h.backend.script = async (id) => {
        for (let i = 0; i < 20; i += 1) {
          h.backend.toolStart(id, `call_${String(i)}`, 'Read', `file_${String(i)}.ts`)
          await delay(55)
        }
        return 'ok'
      }
      const wired = wire(h)
      const opId = await oneTurn(h, roomId, name, 'twenty')
      const pushes = wired.entries(opId).filter((entry) => entry.state === 'delivered' && entry.activity !== undefined)
      assert.ok(pushes.length >= 1 && pushes.length <= 3, `1–3 pushes for 20 lines, got ${String(pushes.length)}`)
      assert.equal(h.app().facade.turns.activityOf(opId)?.toolCalls, 20, 'every line is in the ring; only the pushes were throttled')
    } finally {
      await h.cleanup()
    }
  })

  it('(h) N3 / F16: the ring is this process\'s only — after a restart /state carries no activity for the finished turn', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Jon')
      h.backend.script = async (id) => { h.backend.toolStart(id, 'toolu_1', 'Read', 'a.ts'); return 'ok' }
      const opId = await oneTurn(h, roomId, name, 'go')
      const before = stateTurns(h, roomId).find((entry) => entry.operationId === opId)
      assert.ok(before?.activity?.ranMs !== undefined, '/state carries the frozen ring before the restart')
      await h.restart()
      const after = stateTurns(h, roomId).find((entry) => entry.operationId === opId)
      assert.ok(after !== undefined && after.state === 'done', 'the record survived')
      assert.equal('activity' in after, false, 'no activity key on the wire after the restart')
      assert.equal(h.app().turns.activityOf(opId), undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('(i) §4.1 ⑥: a done turn\'s ranMs is the delivery\'s real running time — the same value in the terminal event and in /state', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Kit')
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'toolu_1', 'Bash', 'sleep a bit')
        await delay(100)
        h.backend.toolEnd(id, 'toolu_1', 'done')
        return 'ok'
      }
      const wired = wire(h)
      const opId = await oneTurn(h, roomId, name, 'go')
      const terminal = wired.entries(opId).find((entry) => entry.state === 'done')
      assert.ok(terminal !== undefined)
      const ranMs = terminal.activity?.ranMs
      assert.ok(ranMs !== undefined, 'the terminal event carries ranMs')
      assert.ok(ranMs >= 90 && ranMs <= 300, `~100 ms of running time, got ${String(ranMs)} ms`)
      assert.equal(stateTurns(h, roomId).find((entry) => entry.operationId === opId)?.activity?.ranMs, ranMs, '/state reads the same frozen ring')
      assert.deepEqual(terminal.activity?.steps.map((step) => step.state), ['done'])
    } finally {
      await h.cleanup()
    }
  })

  it('(j) F11b: once purgeOrphans deleted the record, nothing is pushed for that turn — the pending flush dies with its ring', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Lou')
      h.backend.script = async (id) => {
        h.backend.toolStart(id, 'call_1', 'Read', 'a.ts')
        await delay(10)
        h.backend.toolStart(id, 'call_2', 'Read', 'b.ts')
        return await new Promise<string>(() => undefined)
      }
      const wired = wire(h)
      const { facade } = h.app()
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: `@${name} go`, commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await waitFor(() => facade.turns.activityOf(opId)?.toolCalls, (count) => count === 2, 'both lines in the ring')
      const pushes = wired.entries(opId).length
      assert.equal(await h.app().turns.purgeOrphans(new Set()), 1)
      assert.equal(facade.turns.activityOf(opId), undefined, 'the ring went with the record')
      await delay(1_200)
      assert.equal(wired.entries(opId).length, pushes, 'the flush scheduled for the second line never pushed')
    } finally {
      await h.cleanup()
    }
  })

  it('(k) §4.1 ⑧ / F17: forgetRoom and forgetBot drop the key\'s rings; forgetSession (clearHistory, removeMember) keeps them', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name, botId } = await roomWithBot(h, 'Mab')
      h.backend.script = async (id) => { h.backend.toolStart(id, 'toolu_1', 'Read', 'a.ts'); return 'ok' }
      const turns = h.app().turns
      const first = await oneTurn(h, roomId, name, 'one')
      await turns.forgetSession(botId, roomId)
      assert.ok(turns.activityOf(first) !== undefined, 'a forgotten session keeps the folded-away replies\' summaries')
      await turns.forgetRoom(roomId)
      assert.equal(turns.activityOf(first), undefined, 'the room\'s rings go with it')
      const second = await oneTurn(h, roomId, name, 'two')
      assert.ok(turns.activityOf(second) !== undefined, 'a new ring after the room was forgotten')
      await turns.forgetBot(botId)
      assert.equal(turns.activityOf(second), undefined, 'the bot\'s rings go with it')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
