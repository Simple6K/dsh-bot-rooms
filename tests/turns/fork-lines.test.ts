/**
 * Design 011 S2 (§7 S2, cases (a)–(p)): the scheduler's fork lines through the real composition root with a
 * `ScriptedBackend` that can fork. A trigger that finds its (bot, room) trunk busy becomes fork line n (the trunk's
 * slot untouched), a line is capacity only (the badge is memory), a refused fork goes back to the head without
 * failing, the line goes back when the fork ends / crashes / is cancelled, the cap never evicts a key that still
 * forks, and the board tells a waiting turn why it waits.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import { FORK_PREAMBLE } from '../../shared/domain/index.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import { subscribeFacade } from '../../host/api/subscribe.ts'
import { BackendOpenError, TurnFailed } from '../../host/ports.ts'
import { FakeWorktree } from '../dispatch/helpers.ts'
import { lineDecisionOf, queuedReasonOf } from '../../host/turns/lines.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness, type ReplyScript } from '../helpers/app-harness.ts'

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

/**
 * A script whose deliveries at `hanging` indexes (0-based, `backend.deliveries` order) wait for their own gate —
 * `release(index)` lets exactly that one finish; every other delivery replies at once.
 */
function gates(h: AppHarness, hanging: readonly number[]): { readonly release: (index: number) => void } {
  const resolvers = new Map<number, () => void>()
  const waits = new Map<number, Promise<string>>()
  for (const index of hanging) {
    waits.set(index, new Promise<string>((resolve) => { resolvers.set(index, () => { resolve('late') }) }))
  }
  h.backend.script = (() => {
    const index = h.backend.deliveries.length - 1
    return waits.get(index) ?? Promise.resolve('quick')
  }) as ReplyScript
  return { release: (index) => { resolvers.get(index)?.() } }
}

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
const entryOf = (h: AppHarness, roomId: string, opId: string): TurnBoardEntryDto | undefined => stateTurns(h, roomId).find((entry) => entry.operationId === opId)

const stateOf = (h: AppHarness, opId: string): string | undefined => h.app().facade.turns.get(opId)?.state
/** A fork that replies at once is `done` before a poll sees it `delivered`; both mean "the delivery ran". */
const live = (state: string | undefined): boolean => state === 'delivered' || state === 'done'
const errorOf = (h: AppHarness, opId: string): string => h.app().turns.recordOf(opId)?.error ?? ''
const forkLogs = (h: AppHarness, event: string): Array<Record<string, unknown>> => h.logs.filter((entry) => entry.event === event).map((entry) => entry.data)

describe('fork lines (design 011 S2)', () => {
  it('(a) the trunk busy and forkable: the second turn is fork 1 at once — the trunk slot untouched, the board entry carries fork: 1', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { botId, roomId, name } = await roomWithBot(h, 'Fay')
      const g = gates(h, [0, 1])
      const trunk = await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, second), live, 'the fork delivered')
      assert.equal(stateOf(h, second), 'delivered')
      assert.equal(h.app().turns.slotOf(botId, roomId), trunk, 'the slot is the trunk\'s')
      assert.equal(stateOf(h, trunk), 'delivered')
      assert.equal(h.backend.openForks.length, 1)
      assert.equal(h.backend.openForks[0]!.fork?.turnOpId, second)
      assert.equal(h.backend.openForks[0]!.roomId, roomId)
      assert.equal(h.backend.openForks[0]!.cwd, undefined, 'N5: the fork takes the trunk\'s cwd (none here)')
      // 分歧七 (S5): only the fork's body opens with the preamble — the trunk's delivery of the same bot has none.
      const [trunkBody = '', forkBody = ''] = h.backend.deliveries.map((delivery) => delivery.input.body)
      assert.ok(forkBody.includes(`</quoted_room_history>\n\n${FORK_PREAMBLE}\n\nOriginal human instruction`), 'the fork body leads with the preamble')
      assert.equal(trunkBody.includes('parallel line'), false, 'the trunk body has no preamble')
      const forkEntry = entryOf(h, roomId, second)
      assert.equal(forkEntry?.fork, 1)
      assert.equal(forkEntry?.state, 'delivered')
      assert.equal('queuedReason' in (forkEntry ?? {}), false)
      assert.equal('fork' in (entryOf(h, roomId, trunk) ?? {}), false, 'the trunk row has no badge')
      assert.equal(h.app().turns.hasPending(botId, roomId), true)
      assert.equal(h.app().turns.pendingCount(), 0, 'both reservations released at delivery')
      g.release(0)
      g.release(1)
      await waitFor(() => facade.turns.list(roomId).map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'both done')
      const replies = await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => post.author.kind === 'bot'), (posts) => posts.length === 2, 'both replies')
      assert.deepEqual(replies.map((reply) => reply.turnOpId).sort(), [trunk, second].sort(), 'each reply lands on its own turn')
    } finally {
      await h.cleanup()
    }
  })

  it('(b)+(c) fork 2 for the third turn; the fourth waits (lines-full) and takes the line a finished fork frees', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Gus')
      const g = gates(h, [0, 1, 2])
      await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      const third = await post(h, roomId, name, 'three')
      await waitFor(() => stateOf(h, third), live, 'fork 2 delivered')
      assert.deepEqual(h.backend.openForks.map((input) => input.fork?.turnOpId), [second, third])
      assert.equal(entryOf(h, roomId, second)?.fork, 1)
      assert.equal(entryOf(h, roomId, third)?.fork, 2)
      const fourth = await post(h, roomId, name, 'four')
      await tick()
      assert.equal(stateOf(h, fourth), 'reserved')
      assert.equal(h.backend.openForks.length, 2, 'no third fork line')
      assert.equal(entryOf(h, roomId, fourth)?.queuedReason, 'lines-full')
      // The first fork ends → the fourth takes line 1 (the smallest free).
      g.release(1)
      await waitFor(() => stateOf(h, fourth), live, 'the fourth forked')
      assert.equal(entryOf(h, roomId, fourth)?.fork, 1)
      assert.equal(h.backend.openForks[2]!.fork?.turnOpId, fourth)
      assert.equal(entryOf(h, roomId, third)?.fork, 2, 'the running fork keeps its number')
      g.release(0)
      g.release(2)
    } finally {
      await h.cleanup()
    }
  })

  it('(d) forkable=false → queued with no-fork; maxForks 0 → queued with lines-full: both run as the trunk once it is free, like before the design', async () => {
    const h = await createAppHarness()
    try {
      const { roomId, name } = await roomWithBot(h, 'Hal')
      const g = gates(h, [0])
      await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      await tick()
      assert.equal(stateOf(h, second), 'reserved')
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'no-fork')
      g.release(0)
      await waitFor(() => stateOf(h, second), (state) => state === 'done')
      assert.equal(h.backend.openForks.length, 0)
      assert.equal(h.backend.openInputs.length, 1, 'the second turn reused the trunk session')
      assert.equal(h.backend.deliveries[1]!.input.operationId, second, 'the second turn ran as the trunk')
      assert.equal(entryOf(h, roomId, second)?.fork, undefined)
    } finally {
      await h.cleanup()
    }
    const z = await createAppHarness({ maxForks: 0 })
    try {
      z.backend.forkable = true
      const { roomId, name } = await roomWithBot(z, 'Ida')
      const g = gates(z, [0])
      await post(z, roomId, name, 'one')
      const second = await post(z, roomId, name, 'two')
      await tick()
      assert.equal(stateOf(z, second), 'reserved')
      assert.equal(entryOf(z, roomId, second)?.queuedReason, 'lines-full')
      assert.equal(z.backend.openForks.length, 0)
      g.release(0)
    } finally {
      await z.cleanup()
    }
  })

  it('(e) N6: a fork\'s approval / question / activity belong to the fork turn; the trunk sink stays slot-first (W-3)', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { botId, roomId, name } = await roomWithBot(h, 'Eve')
      const g = gates(h, [0, 1])
      const trunk = await post(h, roomId, name, 'one')
      const fork = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, fork), live)
      const forkSink = h.backend.forkSinks.get(fork)
      const trunkSink = h.backend.sinks.get(botId)
      assert.ok(forkSink !== undefined && trunkSink !== undefined && forkSink !== trunkSink)
      void forkSink.onQuestion?.({ ...QUESTION, turnOpId: '' })
      const asked = await waitFor(() => facade.posts.page(roomId), (posts) => posts.some((post) => post.card?.type === 'question'), 'the fork\'s question card')
      assert.equal(asked.find((post) => post.card?.type === 'question')?.turnOpId, fork)
      void forkSink.onApproval?.({ callId: 'a1', turnOpId: '', toolName: 'Bash', reason: 'ls' })
      const approved = await waitFor(() => facade.posts.page(roomId), (posts) => posts.some((post) => post.card?.type === 'approval'), 'the fork\'s approval card')
      const approvalCard = approved.find((post) => post.card?.type === 'approval')?.card
      assert.ok(approvalCard?.type === 'approval' && approvalCard.callId === `${fork}#a1`)
      // L7: once the fork ended its sink owns nothing — fail closed, no card for a dead line.
      forkSink.onActivity?.({ type: 'tool-start', callId: 't1', name: 'Read', detail: 'a.ts' })
      assert.deepEqual(facade.turns.activityOf(fork)?.steps.map((step) => step.text), ['tool: Read · a.ts'])
      assert.equal(facade.turns.activityOf(trunk), undefined, 'the trunk got no signal')
      // The trunk's sink is slot-first even when the request names the fork (W-3 unchanged).
      void trunkSink.onQuestion?.({ ...QUESTION, callId: 'q2', turnOpId: fork })
      const second = await waitFor(() => facade.posts.page(roomId), (posts) => posts.filter((post) => post.card?.type === 'question').length === 2, 'the trunk\'s question card')
      assert.equal(second.filter((post) => post.card?.type === 'question')[1]?.turnOpId, trunk)
      g.release(0)
      g.release(1)
    } finally {
      await h.cleanup()
    }
  })

  it('(f) cancelRoom settles the trunk and the fork; both lines are back and nothing is pending', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Kim')
      const g = gates(h, [0, 1])
      const trunk = await post(h, roomId, name, 'one')
      const fork = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, fork), live)
      await h.app().turns.cancelRoom(roomId, 'history cleared')
      assert.deepEqual([stateOf(h, trunk), stateOf(h, fork)], ['cancelled', 'cancelled'])
      await waitFor(() => h.backend.inflight.has(botId), (busy) => !busy, 'both deliveries left the adapter')
      assert.equal(h.app().turns.hasPending(botId, roomId), false)
      assert.equal(h.app().turns.slotOf(botId, roomId), undefined)
      // A new trigger runs as the trunk: no line leaked.
      const next = await post(h, roomId, name, 'three')
      await waitFor(() => stateOf(h, next), (state) => state === 'done')
      assert.equal(entryOf(h, roomId, next)?.fork, undefined)
      g.release(0)
      g.release(1)
    } finally {
      await h.cleanup()
    }
  })

  it('(g) L2 / N11: a refused fork open requeues the turn at the head — not failed, attempts unchanged, never forked again, re-pushed with trunk-busy', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { roomId, name } = await roomWithBot(h, 'Lee')
      const g = gates(h, [0])
      const w = wire(h)
      const trunk = await post(h, roomId, name, 'one')
      await waitFor(() => stateOf(h, trunk), live, 'the trunk delivered (its session cached)')
      h.backend.forkOpenError = new BackendOpenError('spawn', true, 'fork spawn failed')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the fork attempt')
      await tick()
      await tick()
      assert.equal(stateOf(h, second), 'reserved', 'not failed')
      assert.equal(facade.turns.get(second)!.attempts, 0, 'no attempt spent')
      assert.equal(h.backend.openForks.length, 1, 'no second attempt')
      assert.equal(h.backend.deliveries.length, 1)
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'trunk-busy')
      assert.deepEqual(forkLogs(h, 'turn.forkRefused').map((data) => data.final), [false])
      const reasons = w.entries(second).map((entry) => entry.queuedReason)
      assert.deepEqual(reasons, [undefined, 'trunk-busy'], 'the reserved entry was re-pushed with its reason')
      w.close()
      // The trunk frees → the turn runs as the trunk.
      g.release(0)
      await waitFor(() => stateOf(h, second), (state) => state === 'done')
      assert.equal(h.backend.openInputs.filter((input) => input.fork !== undefined).length, 0, 'the second run opened no fork')
      assert.equal(h.backend.deliveries[1]!.input.operationId, second, 'the trunk session took it')
      assert.equal(h.backend.deliveries[1]!.input.body.includes('parallel line'), false, 'as the trunk it gets no fork preamble (the claim deleted lineOf)')
      assert.equal(facade.turns.get(second)!.attempts, 1)
    } finally {
      await h.cleanup()
    }
  })

  it('(g\') a final refusal (an agent without session/fork) marks the key: the next trigger waits with no-fork and is not even attempted', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Mia')
      const g = gates(h, [0])
      await post(h, roomId, name, 'one')
      h.backend.forkOpenError = new BackendOpenError('config', false, 'the agent has no session/fork')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the fork attempt')
      await tick()
      assert.equal(stateOf(h, second), 'reserved')
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'no-fork')
      h.backend.forkOpenError = undefined
      const third = await post(h, roomId, name, 'three')
      await tick()
      assert.equal(h.backend.openForks.length, 1, 'no attempt for the key any more')
      assert.equal(entryOf(h, roomId, third)?.queuedReason, 'no-fork')
      assert.deepEqual(forkLogs(h, 'turn.forkRefused').map((data) => data.final), [true])
      g.release(0)
      await waitFor(() => stateOf(h, third), (state) => state === 'done')
      assert.equal(h.backend.openForks.length, 1, 'only the one refused attempt ever opened a fork')
    } finally {
      await h.cleanup()
    }
  })

  it('(g″) N3: a refused fork turn cancelled while still reserved keeps no 「分叉 n」 badge — a turn that never ran has no line', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Nia')
      const g = gates(h, [0])
      await post(h, roomId, name, 'one')
      h.backend.forkOpenError = new BackendOpenError('spawn', true, 'fork spawn failed')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the refused attempt')
      await tick()
      assert.equal(stateOf(h, second), 'reserved')
      await h.app().facade.turns.cancel(second)
      await waitFor(() => stateOf(h, second), (state) => state === 'cancelled')
      assert.equal('fork' in (entryOf(h, roomId, second) ?? {}), false, 'the cancelled row never ran on a line')
      g.release(0)
    } finally {
      await h.cleanup()
    }
  })

  it('(h) L5: a fork delivery that crashes ends failed and gives its line back — the next trigger forks', async () => {
    let crashNext = false
    const h = await createAppHarness({ log: (event) => { if (event === 'turn.done' && crashNext) { crashNext = false; throw new Error('boom-crash') } } })
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Ned')
      const g = gates(h, [0, 1])
      await post(h, roomId, name, 'one')
      const fork = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, fork), live)
      crashNext = true
      g.release(1)
      await waitFor(() => stateOf(h, fork), (state) => state === 'failed', 'the crashed fork ends failed')
      assert.match(errorOf(h, fork), /boom-crash/u)
      assert.equal(h.app().turns.hasPending(botId, roomId), true, 'the trunk still runs')
      const third = await post(h, roomId, name, 'three')
      await waitFor(() => stateOf(h, third), live, 'the freed line is taken')
      assert.equal(entryOf(h, roomId, third)?.fork, 1)
      g.release(0)
    } finally {
      await h.cleanup()
    }
  })

  it('(i) L10: the cap skips an idle trunk whose fork still runs; a key with every session busy waits out turnWallMaxMs, then fails retryably', async () => {
    const h = await createAppHarness({ maxOpenSessions: 2, turnWallMaxMs: 800 })
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const ivy = await facade.bots.create({ name: 'Ivy' })
      const jon = await facade.bots.create({ name: 'Jon' })
      const kim = await facade.bots.create({ name: 'Kim' })
      const roomId = (await facade.rooms.create({ name: 'cap', memberIds: [ivy.id, jon.id, kim.id], replyMode: 'mentions' })).id
      const g = gates(h, [0, 1, 2])
      const ivyTrunk = await post(h, roomId, 'Ivy', 'one')
      const ivyFork = await post(h, roomId, 'Ivy', 'two')
      await waitFor(() => h.backend.deliveries.length, (count) => count === 2, 'Ivy\'s trunk and fork')
      // The fork and Jon's trunk pause on a question card, so they outlive the short ceiling (K3: waiting is not running).
      void h.backend.forkSinks.get(ivyFork)?.onQuestion?.({ ...QUESTION, turnOpId: '' })
      const jonTrunk = await post(h, roomId, 'Jon', 'three')
      await waitFor(() => h.backend.deliveries.length, (count) => count === 3, 'Jon\'s trunk')
      void h.backend.sinks.get(jon.id)?.onQuestion?.({ ...QUESTION, turnOpId: '' })
      g.release(0)
      await waitFor(() => stateOf(h, ivyTrunk), (state) => state === 'done')
      // Kim: Ivy is idle but forks, Jon is busy → no victim → the wait runs out.
      const kimTurn = await post(h, roomId, 'Kim', 'four')
      await waitFor(() => stateOf(h, kimTurn), (state) => state === 'failed', 'the waiting open fails by the ceiling bound')
      assert.match(errorOf(h, kimTurn), /no session slot freed/u)
      assert.deepEqual(h.backend.disposedRooms, [], 'no session evicted while Ivy forks')
      assert.equal(forkLogs(h, 'backend.sessionWaitTimeout').length, 1)
      // The fork ends → Ivy is idle for real → the retry evicts Ivy and runs.
      g.release(1)
      await waitFor(() => stateOf(h, ivyFork), (state) => state === 'done')
      await facade.turns.retry(kimTurn)
      await waitFor(() => stateOf(h, kimTurn), (state) => state === 'done')
      assert.deepEqual(h.backend.disposedRooms, [`${ivy.id}\u0000${roomId}`])
      g.release(2)
      await waitFor(() => stateOf(h, jonTrunk), (state) => state === 'done')
    } finally {
      await h.cleanup()
    }
  })

  it('(j) 分歧十一: a fork holds no session slot — it runs under a full cap, and its release wakes no capacity waiter', async () => {
    const h = await createAppHarness({ maxOpenSessions: 1 })
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const ada = await facade.bots.create({ name: 'Ada' })
      const ben = await facade.bots.create({ name: 'Ben' })
      const roomId = (await facade.rooms.create({ name: 'cap', memberIds: [ada.id, ben.id], replyMode: 'mentions' })).id
      const g = gates(h, [0, 1])
      await post(h, roomId, 'Ada', 'one')
      const bens = await post(h, roomId, 'Ben', 'two')
      await waitFor(() => h.backend.openInputs.length, (count) => count === 1, 'Ben waits for the only slot')
      const adas = await post(h, roomId, 'Ada', 'three')
      await waitFor(() => stateOf(h, adas), live, 'the fork runs under the full cap')
      assert.equal(h.backend.openForks.length, 1, 'the fork opened')
      assert.equal(stateOf(h, bens), 'reserved', 'Ben still waits: the fork is not a session of the cap')
      g.release(1)
      await waitFor(() => stateOf(h, adas), (state) => state === 'done')
      await tick()
      assert.equal(stateOf(h, bens), 'reserved', 'a freed fork line is not a session slot')
      assert.equal(h.backend.openInputs.filter((input) => input.fork === undefined).length, 1)
      g.release(0)
      await waitFor(() => stateOf(h, bens), (state) => state === 'done', 'the trunk\'s end frees the slot')
      assert.equal(h.backend.openInputs.filter((input) => input.fork === undefined).length, 2)
    } finally {
      await h.cleanup()
    }
  })

  it('(k) N3: the line is memory only — the done fork keeps its badge, a retry runs as the trunk without one, a restart loses it', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { facade } = h.app()
      const { roomId, name } = await roomWithBot(h, 'Oli')
      const w = wire(h)
      // Delivery 0 = the trunk (held), 1 = a fork that replies, 2 = a fork that fails, 3+ = the rest.
      let releaseTrunk: () => void = () => undefined
      const trunkGate = new Promise<string>((resolve) => { releaseTrunk = () => { resolve('late') } })
      h.backend.script = (() => {
        const index = h.backend.deliveries.length - 1
        if (index === 0) return trunkGate
        if (index === 2) return Promise.reject(new TurnFailed('nope'))
        return Promise.resolve('quick')
      }) as ReplyScript
      const trunk = await post(h, roomId, name, 'one')
      const fork = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, fork), (state) => state === 'done')
      assert.equal(entryOf(h, roomId, fork)?.fork, 1, 'the done row keeps the badge (freeFork does not touch lineOf)')
      assert.equal('fork' in (h.app().turns.recordOf(fork) ?? {}), false, 'the record never has the line')
      // (k2) a fork that fails; the trunk frees; the retry runs as the trunk — the trunk claim drops the old line.
      const fork2 = await post(h, roomId, name, 'three')
      await waitFor(() => stateOf(h, fork2), (state) => state === 'failed')
      assert.equal(entryOf(h, roomId, fork2)?.fork, 1, 'line 1 again: the first fork freed it')
      releaseTrunk()
      await waitFor(() => stateOf(h, trunk), (state) => state === 'done', 'the trunk done')
      await facade.turns.retry(fork2)
      await waitFor(() => stateOf(h, fork2), (state) => state === 'done')
      assert.deepEqual(w.entries(fork2).filter((entry) => entry.state === 'delivered').map((entry) => entry.fork), [1, undefined], 'the forked delivery carries the badge, the retried trunk delivery none')
      assert.equal(entryOf(h, roomId, fork2)?.fork, undefined)
      w.close()
      // (k3) after a restart the done rows have no badge: lineOf was this process's.
      assert.equal(entryOf(h, roomId, fork)?.fork, 1)
      await h.restart()
      assert.equal(stateTurns(h, roomId).some((entry) => entry.fork !== undefined), false)
      assert.equal(entryOf(h, roomId, fork)?.fork, undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('(l) L9: a fork open in flight when the session is forgotten → the fork is closed on arrival, the turn goes back to the head and runs as the trunk', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Pat')
      const g = gates(h, [0])
      const trunk = await post(h, roomId, name, 'one')
      await waitFor(() => stateOf(h, trunk), live)
      let openGate: () => void = () => undefined
      h.backend.openGate = new Promise<void>((resolve) => { openGate = resolve })
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the fork open in flight')
      await h.app().turns.forgetSession(botId, roomId)
      // The scripted `disposeRoom` does not abort the trunk's delivery: let it end, the slot is the trunk's until then.
      g.release(0)
      h.backend.openGate = undefined
      openGate()
      await waitFor(() => stateOf(h, second), (state) => state === 'done', 'the turn runs as the trunk')
      assert.ok(h.backend.cancels.includes('session forgotten'), 'the late fork was closed')
      assert.equal(h.backend.openInputs.length, 3, 'trunk, the late fork, the trunk again')
      assert.equal(h.backend.openInputs[2]!.fork, undefined)
      assert.equal(h.backend.openInputs[2]!.roomId, roomId)
      assert.equal(forkLogs(h, 'backend.openForgotten')[0]?.fork, true)
      assert.equal(entryOf(h, roomId, second)?.fork, undefined)
      assert.equal(stateOf(h, trunk), 'done')
    } finally {
      await h.cleanup()
    }
  })

  it('(m) L11: the trunk ends first → the queued head becomes the trunk while the fork runs on', async () => {
    const h = await createAppHarness({ maxForks: 1 })
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Quin')
      const g = gates(h, [0, 1, 2])
      await post(h, roomId, name, 'one')
      const fork = await post(h, roomId, name, 'two')
      await waitFor(() => stateOf(h, fork), live)
      const third = await post(h, roomId, name, 'three')
      await tick()
      assert.equal(stateOf(h, third), 'reserved')
      assert.equal(entryOf(h, roomId, third)?.queuedReason, 'lines-full')
      g.release(0)
      await waitFor(() => stateOf(h, third), live)
      assert.equal(h.app().turns.slotOf(botId, roomId), third, 'the head took the trunk')
      assert.equal(entryOf(h, roomId, third)?.fork, undefined)
      assert.equal(stateOf(h, fork), 'delivered', 'the fork runs on')
      assert.equal(entryOf(h, roomId, fork)?.fork, 1)
      g.release(1)
      g.release(2)
    } finally {
      await h.cleanup()
    }
  })

  it('(n) 分歧十一: the global fork bound (maxOpen × maxForks) reads as lines-full — pure decision', () => {
    const base = { taken: [], maxForks: 2, globalForks: 0, globalForkMax: 2, canFork: true, trunkReady: true, refused: false }
    assert.deepEqual(lineDecisionOf({ ...base, globalForks: 2 }), { kind: 'queue', reason: 'lines-full' })
    assert.deepEqual(lineDecisionOf({ ...base, globalForkMax: undefined }), { kind: 'fork', n: 1 })
    assert.deepEqual(lineDecisionOf({ ...base, globalForks: 1 }), { kind: 'fork', n: 1 })
    // Precedence: capacity, then the backend, then the transient trunk state.
    assert.deepEqual(lineDecisionOf({ ...base, taken: [1, 2], canFork: false }), { kind: 'queue', reason: 'lines-full' })
    assert.deepEqual(lineDecisionOf({ ...base, canFork: false, trunkReady: false }), { kind: 'queue', reason: 'no-fork' })
    // 分歧三 / L1 / L21: a backend that forks but whose trunk is not ready yet is never read as "unsupported".
    assert.deepEqual(lineDecisionOf({ ...base, trunkReady: false }), { kind: 'queue', reason: 'trunk-busy' })
    assert.equal(queuedReasonOf({ ...base, trunkReady: false, head: true }), 'trunk-busy')
    assert.deepEqual(lineDecisionOf({ ...base, taken: [2] }), { kind: 'fork', n: 1 })
    assert.deepEqual(lineDecisionOf({ ...base, taken: [1] }), { kind: 'fork', n: 2 })
    assert.equal(queuedReasonOf({ ...base, head: true }), undefined, 'a forkable head runs at once')
    assert.equal(queuedReasonOf({ ...base, head: false }), 'trunk-busy', 'one behind a forkable head waits for it')
    assert.equal(queuedReasonOf({ ...base, head: false, taken: [1], maxForks: 1 }), 'lines-full')
  })

  it('(o) §4.1: when a fork settles, the queued reserved turn is re-pushed — its lines-full reason is gone, then it is forked', async () => {
    const h = await createAppHarness({ maxForks: 1 })
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Rai')
      const w = wire(h)
      const g = gates(h, [0, 1])
      await post(h, roomId, name, 'one')
      await post(h, roomId, name, 'two')
      const third = await post(h, roomId, name, 'three')
      await tick()
      assert.equal(entryOf(h, roomId, third)?.queuedReason, 'lines-full')
      g.release(1)
      await waitFor(() => stateOf(h, third), live)
      const entries = w.entries(third)
      const fullAt = entries.findIndex((entry) => entry.queuedReason === 'lines-full')
      const rePushed = entries.slice(fullAt + 1).find((entry) => entry.state === 'reserved')
      assert.ok(fullAt >= 0 && rePushed !== undefined, 'a reserved push followed the fork\'s end')
      assert.equal(rePushed.queuedReason, undefined, 'no reason any more: the line is free')
      assert.equal(entries.at(-1)?.fork, 1)
      w.close()
      g.release(0)
    } finally {
      await h.cleanup()
    }
  })

  it('(p) L1: a turn queued while the trunk session is still opening waits with trunk-busy, and forks once the trunk is ready', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Sam')
      let openGate: () => void = () => undefined
      h.backend.openGate = new Promise<void>((resolve) => { openGate = resolve })
      const g = gates(h, [0])
      const trunk = await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openInputs.length, (count) => count === 1, 'the trunk open in flight')
      assert.equal(stateOf(h, second), 'reserved')
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'trunk-busy')
      assert.equal(h.backend.openForks.length, 0)
      h.backend.openGate = undefined
      openGate()
      await waitFor(() => stateOf(h, second), live, 'the turn forks once the trunk is ready')
      assert.equal(entryOf(h, roomId, second)?.fork, 1)
      assert.equal(stateOf(h, trunk), 'delivered')
      g.release(0)
    } finally {
      await h.cleanup()
    }
  })

  it('(q) L1: a trunk becomes forkable when its session id lands mid-turn (stream-json\'s first init frame) — the turn queued meanwhile forks at once and its stale trunk-busy goes, after the id + path write and after the write without a worktree', async () => {
    for (const withWorktree of [true, false]) {
      const worktree = new FakeWorktree()
      worktree.repos.set('/room', '/room')
      const h = await createAppHarness(withWorktree ? { sessionRow: true, worktree } : { sessionRow: true })
      try {
        // The scripted backend reports its id like stream-json (inside the first delivery, after `markDelivered`); the id
        // lands — and the trunk becomes forkable — only once the test lets the report go.
        h.backend.reportSessions = 'deliver'
        h.backend.forkable = true
        h.backend.forkableNow = false
        const report = h.backend.onSession
        let land: () => void = () => undefined
        const landed = new Promise<void>((resolve) => { land = resolve })
        h.backend.onSession = async (botId, roomId, sessionId) => {
          await landed
          h.backend.forkableNow = true
          await report?.(botId, roomId, sessionId)
        }
        const { facade } = h.app()
        const bot = await facade.bots.create({ name: 'Tia' })
        const room = await facade.rooms.create({ name: 'room-Tia', memberIds: [bot.id], replyMode: 'mentions', ...(withWorktree ? { defaultWorkingDir: '/room' } : {}) })
        const roomId = room.id
        const w = wire(h)
        const g = gates(h, [0, 1])
        const trunk = await post(h, roomId, 'Tia', 'one')
        await waitFor(() => stateOf(h, trunk), (state) => state === 'delivered', 'the trunk delivered, its id not landed yet')
        const second = await post(h, roomId, 'Tia', 'two')
        await tick()
        assert.equal(stateOf(h, second), 'reserved')
        assert.equal(entryOf(h, roomId, second)?.queuedReason, 'trunk-busy', 'not ready yet — the neutral text, not 「后端不支持分叉」')
        assert.equal(h.backend.openForks.length, 0)
        assert.deepEqual(h.app().storage.backends.get(bot.id), undefined, 'no entry before the id lands (§10-1)')

        land()
        await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the queued turn forked the moment the id landed')
        await waitFor(() => stateOf(h, second), live, 'the fork delivered')
        assert.equal(stateOf(h, trunk), 'delivered', 'the trunk runs on')
        assert.equal(h.backend.openForks[0]!.fork?.turnOpId, second)
        assert.equal(entryOf(h, roomId, second)?.fork, 1)
        const entry = h.app().storage.backends.get(bot.id)?.sessions.find((candidate) => candidate.roomId === roomId)
        assert.deepEqual(entry, withWorktree
          ? { roomId, sessionId: 'sess-1', worktreePath: `/room/.agents/worktrees/${worktree.prepares[0]!.branch.replaceAll('/', '-')}` }
          : { roomId, sessionId: 'sess-1' }, 'the id landed in the row (with the path, in one write)')
        const reserved = w.entries(second).filter((candidate) => candidate.state === 'reserved')
        assert.equal(reserved.some((candidate) => candidate.queuedReason === 'trunk-busy'), true, 'it waited with trunk-busy on the wire')
        assert.equal(reserved.at(-1)?.queuedReason, undefined, 're-pushed without a reason when the trunk became ready (§4.6)')
        w.close()
        g.release(0)
        g.release(1)
      } finally {
        await h.cleanup()
      }
    }
  })

  it('(r) 分歧三 / L21: a backend that forks but whose trunk has no completed turn yet (dsh\'s first turn) waits with trunk-busy, never no-fork', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      h.backend.forkableNow = false
      const { roomId, name } = await roomWithBot(h, 'Ulf')
      const g = gates(h, [0])
      await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      await tick()
      assert.equal(stateOf(h, second), 'reserved')
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'trunk-busy')
      assert.equal('queuedReason' in (entryOf(h, roomId, second) ?? {}) && entryOf(h, roomId, second)?.queuedReason === 'no-fork', false)
      assert.equal(h.backend.openForks.length, 0)
      g.release(0)
      await waitFor(() => stateOf(h, second), (state) => state === 'done', 'it runs as the trunk once the trunk is free')
    } finally {
      await h.cleanup()
    }
  })

  it('(s) §4.1 / F1: two turns queued while the trunk opens are both forked once it is ready — the queue is re-judged after every claim, so no stale trunk-busy stays and a freed line is taken in the same pump', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { roomId, name } = await roomWithBot(h, 'Vic')
      let openGate: () => void = () => undefined
      h.backend.openGate = new Promise<void>((resolve) => { openGate = resolve })
      const w = wire(h)
      const g = gates(h, [0, 1, 2])
      const trunk = await post(h, roomId, name, 'one')
      const second = await post(h, roomId, name, 'two')
      const third = await post(h, roomId, name, 'three')
      await waitFor(() => h.backend.openInputs.length, (count) => count === 1, 'the trunk open in flight')
      assert.deepEqual([second, third].map((op) => entryOf(h, roomId, op)?.queuedReason), ['trunk-busy', 'trunk-busy'])
      h.backend.openGate = undefined
      openGate()
      await waitFor(() => h.backend.openForks.length, (count) => count === 2, 'both forked in the same pump')
      assert.deepEqual(h.backend.openForks.map((input) => input.fork?.turnOpId), [second, third])
      await waitFor(() => stateOf(h, third), live, 'fork 2 delivered')
      assert.deepEqual([second, third].map((op) => entryOf(h, roomId, op)?.fork), [1, 2])
      // The third read trunk-busy as the one behind a forkable head; after the second's claim it was the head and was re-pushed
      // without a reason before it was claimed itself.
      const reserved = w.entries(third).filter((entry) => entry.state === 'reserved').map((entry) => entry.queuedReason)
      assert.equal(reserved.includes('trunk-busy'), true, 'it waited with trunk-busy while the trunk opened')
      assert.equal(reserved.at(-1), undefined, 'no stale trunk-busy after the claim')

      w.close()
      g.release(0)
      g.release(1)
      g.release(2)
      await waitFor(() => [trunk, second, third].map((op) => stateOf(h, op)), (states) => states.every((state) => state === 'done'), 'all done')
    } finally {
      await h.cleanup()
    }
  })

  it('(t) §4.1 / 分歧十三: a refused head takes the trunk when it frees, and the turn behind it forks in the same pump — the trunk claim re-pushes and re-judges the queue like a fork claim', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Wen')
      const g = gates(h, [0, 1, 2])
      const trunk = await post(h, roomId, name, 'one')
      await waitFor(() => stateOf(h, trunk), live, 'the trunk delivered')
      // The second trigger's fork open is refused retryably (L2): it goes back to the head, marked for the trunk only (N11).
      h.backend.forkOpenError = new BackendOpenError('spawn', true, 'fork spawn failed')
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the refused attempt')
      await tick()
      h.backend.forkOpenError = undefined
      assert.equal(stateOf(h, second), 'reserved')
      assert.equal(entryOf(h, roomId, second)?.queuedReason, 'trunk-busy')
      // The third waits behind a head that cannot fork: trunk-busy as the non-head, though it could fork onto line 1 itself.
      const third = await post(h, roomId, name, 'three')
      await tick()
      assert.equal(entryOf(h, roomId, third)?.queuedReason, 'trunk-busy')
      assert.equal(h.backend.openForks.length, 1, 'the head never steps aside (分歧十三)')
      g.release(0)
      await waitFor(() => h.app().turns.slotOf(botId, roomId), (slot) => slot === second, 'the refused head took the trunk')
      await waitFor(() => h.backend.openForks.length, (count) => count === 2, 'and the one behind it forked in the same pump')
      assert.equal(h.backend.openForks[1]!.fork?.turnOpId, third)
      await waitFor(() => stateOf(h, third), live, 'fork 1 delivered')
      assert.equal(entryOf(h, roomId, third)?.fork, 1)
      assert.equal(entryOf(h, roomId, second)?.fork, undefined, 'the refused turn runs as the trunk, without a badge')
      g.release(1)
      g.release(2)
    } finally {
      await h.cleanup()
    }
  })

  it('(u) L2 / N11: a retryable refusal pumps the requeued turn when the trunk settled while the fork open was pending — it takes the free trunk, no hot loop', async () => {
    const h = await createAppHarness()
    try {
      h.backend.forkable = true
      const { botId, roomId, name } = await roomWithBot(h, 'Xan')
      const g = gates(h, [0])
      const trunk = await post(h, roomId, name, 'one')
      await waitFor(() => stateOf(h, trunk), live, 'the trunk delivered (its session cached)')
      // Hold the fork open: the backend's open awaits this gate before a session exists.
      const hold = Promise.withResolvers<void>()
      h.backend.openGate = hold.promise
      const second = await post(h, roomId, name, 'two')
      await waitFor(() => h.backend.openForks.length, (count) => count === 1, 'the fork attempt')
      // The trunk settles while the fork open is still pending: the slot is free and nothing else pumps.
      g.release(0)
      await waitFor(() => stateOf(h, trunk), (state) => state === 'done', 'the trunk settled')
      await waitFor(() => h.app().turns.slotOf(botId, roomId), (slot) => slot === undefined, 'the trunk slot freed')
      assert.equal(stateOf(h, second), 'reserved', 'still waiting on its fork open')
      // The fork open is refused retryably: requeue at the head AND pump. `forkRefused` makes lineDecisionOf refuse it as a fork,
      // so the pump takes it as the trunk instead of re-forking; the slot being free is what requeue-without-pump missed.
      h.backend.openGate = undefined
      hold.reject(new BackendOpenError('protocol', true, 'fork refused'))
      await waitFor(() => stateOf(h, second), (state) => state === 'done', 'the requeued turn delivered and settled as the trunk')
      const entry = entryOf(h, roomId, second)
      assert.equal(entry?.fork, undefined, 'it ran as the trunk, not on a fork line')
      assert.equal(entry?.queuedReason, undefined, 'the waiting reason is cleared once it is delivered')
      assert.equal(h.backend.openForks.length, 1, 'no hot loop: exactly one fork attempt')
      assert.equal(h.backend.deliveries.filter((delivery) => delivery.input.operationId === second).length, 1, 'delivered once, as the trunk')
      assert.equal(h.backend.deliveries[1]!.input.body.includes('parallel line'), false, 'the trunk path: no fork preamble')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
