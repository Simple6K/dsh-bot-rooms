/**
 * Design 004 S2 (K4 / F6, §4.2): `cancelRoom(roomId, reason)` names its cause, and the forget generation
 * guards a late `backend.open` — a session that appears after `forgetRoom` / `forgetSession` is closed
 * through the adapter, never cached, its `backends` row entry leaves again, and the open's capacity
 * is handed back once it stops counting. A turn that was reserved after the cancel (so nobody else
 * would settle it) is opened again and delivered; a turn the cancel already settled is not delivered.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BackendSession, BackendSink, BotBackendInput } from '../../host/ports.ts'
import { commandId, createAppHarness, createAppHarnessWithStoredSessions, gatedScript, waitFor, type AppHarness } from '../helpers/app-harness.ts'

const mention = (name: string, text: string): string => `@${name} ${text}`
const stateOf = (h: AppHarness, operationId: string) => h.app().turns.get(operationId)?.state
const post = (h: AppHarness, roomId: string, name: string, text: string) =>
  h.app().facade.rooms.post({ roomId, authorId: 'human', text: mention(name, text), commandId: commandId() })

/** One bot per name, every bot a member of every room; the rooms are created with every bot so far. */
async function setup(h: AppHarness, names: readonly string[], rooms = 1): Promise<{ readonly botIds: string[]; readonly roomIds: string[] }> {
  const { facade } = h.app()
  const botIds: string[] = []
  for (const name of names) botIds.push((await facade.bots.create({ name })).id)
  const roomIds: string[] = []
  for (let i = 0; i < rooms; i += 1) roomIds.push((await facade.rooms.create({ name: `room-${String(i)}`, memberIds: botIds, replyMode: 'mentions' })).id)
  return { botIds, roomIds }
}

/**
 * The first `open` of the scripted backend waits for `release()` — the (bot, room) is inside `backend.open`
 * with no session yet (the §4.2 window). Every later open goes straight through, so a reopen under the new
 * generation shows as a second `backend.opens` entry. `beforeReturn` runs before the gated open yields its
 * session (what dsh-agent / cli-acp do inside `open`: write the row entry); `usedBy()` lists, per delivery,
 * the ordinal of the open whose session took it.
 */
function gatedOpen(h: AppHarness, options: { readonly beforeReturn?: (() => Promise<void>) | undefined } = {}): { readonly release: () => void; readonly started: () => number; readonly usedBy: () => number[] } {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const open = h.backend.open.bind(h.backend)
  let starts = 0
  const usedBy: number[] = []
  h.backend.open = async (input: BotBackendInput, sink: BackendSink): Promise<BackendSession> => {
    const start = ++starts
    if (start === 1) await gate
    if (options.beforeReturn !== undefined) await options.beforeReturn()
    const session = await open(input, sink)
    return { deliver: (turn, signal) => { usedBy.push(start); return session.deliver(turn, signal) }, cancel: (cause) => session.cancel(cause) }
  }
  return { release, started: () => starts, usedBy: () => usedBy }
}

describe('cancelRoom with a reason (design 004 K3)', () => {
  it('every live turn of the room is cancelled with the given reason — the record\'s error and the room\'s 「已取消」 notice name it; without one the reason stays \'room removed\'', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await setup(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      // Delivery 0 hangs (delivered), the second post waits in the FIFO (reserved).
      const { release } = gatedScript(h, [0])
      const delivered = await post(h, roomId, 'Ada', 'one')
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the first turn delivered')
      const queued = await post(h, roomId, 'Ada', 'two')

      await turns.cancelRoom(roomId, 'history cleared')

      assert.equal(stateOf(h, delivered.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, queued.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.recordOf(delivered.turns[0]!.operationId)?.error, 'history cleared', 'the delivered turn carries the reason')
      assert.equal(turns.recordOf(queued.turns[0]!.operationId)?.error, 'history cleared', 'the queued turn carries the reason')
      assert.equal(h.backend.deliveries[0]!.signal.aborted, true)
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.pendingCount(), 0)
      // The room still exists, so the aborted delivery's `turn-finished` lands the notice with the reason.
      release()
      await waitFor(async () => (await facade.posts.page(roomId)).some((post) => post.author.kind === 'system' && post.text === 'Ada 的回合已取消（history cleared）'), (landed) => landed, 'the 「已取消」 notice names the reason')
      assert.equal(turns.pendingCount(), 0)

      // The default: a removed room's turns keep saying `room removed`.
      const { release: releaseThird } = gatedScript(h, [1])
      const again = await post(h, roomId, 'Ada', 'three')
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the third turn delivered')
      await turns.cancelRoom(roomId)
      assert.equal(turns.recordOf(again.turns[0]!.operationId)?.error, 'room removed')
      releaseThird()
      await waitFor(async () => (await facade.posts.page(roomId)).some((post) => post.author.kind === 'system' && post.text === 'Ada 的回合已取消（room removed）'), (landed) => landed, 'the notice names the default reason')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })
})

describe('the late-open guard (design 004 §4.2, K4 / F6)', () => {
  it('forgetRoom during the open of a turn the cancel already settled: the late session is closed through the adapter, never cached, its row entry leaves again; no delivery, slot free, pendingCount 0', async () => {
    const h = await createAppHarnessWithStoredSessions()
    try {
      const { botIds, roomIds } = await setup(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { turns } = h.app()
      // dsh-agent / cli-acp write their session id inside `open` (host/index.ts:142-157): the row entry appears before the open returns.
      const { release, started } = gatedOpen(h, {
        beforeReturn: () => h.app().storage.backends.replace(botId, { botId, kind: 'dsh-agent', workers: [], sessions: [{ roomId, sessionId: 'sess-late' }] }),
      })
      const posted = await post(h, roomId, 'Ada', 'slow open')
      const operationId = posted.turns[0]!.operationId
      await waitFor(started, (n) => n === 1, 'the session is opening')
      assert.equal(turns.slotOf(botId, roomId), operationId)

      // C2 then C3 of a history clear, while the open is still in flight.
      await turns.cancelRoom(roomId, 'history cleared')
      await turns.forgetRoom(roomId)

      assert.equal(stateOf(h, operationId), 'cancelled')
      assert.equal(turns.hasPending(botId), false, 'the cancel freed the slot')
      assert.equal(turns.pendingCount(), 0)
      assert.deepEqual(h.backend.disposedRooms, [], 'nothing was cached yet: the forget itself had nothing to close')

      release()
      await waitFor(() => h.backend.disposedRooms.length, (n) => n === 1, 'the late session was closed on arrival')
      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomId}`])
      await waitFor(async () => h.app().storage.backends.get(botId)?.sessions ?? [], (entries) => entries.length === 0, 'the row entry the late open wrote leaves again')
      assert.ok(h.logs.some((entry) => entry.event === 'backend.openForgotten' && entry.data.roomId === roomId), 'the guard is what closed it')
      assert.equal(h.logs.some((entry) => entry.event === 'backend.open' && entry.data.roomId === roomId), false, 'the late session was never taken as the room\'s cached session')
      assert.equal(h.backend.deliveries.length, 0, 'the cancelled turn never ran')
      assert.equal(stateOf(h, operationId), 'cancelled')
      assert.equal(turns.pendingCount(), 0, 'a delivery that never started releases nothing')
      assert.equal(turns.slotOf(botId, roomId), undefined)

      // Never cached: the next turn opens its own session instead of resuming the late one.
      const next = await post(h, roomId, 'Ada', 'again')
      await waitFor(() => stateOf(h, next.turns[0]!.operationId), (state) => state === 'done', 'the next turn runs')
      await waitFor(() => turns.slotOf(botId, roomId) === undefined && !turns.hasPending(botId), (freed) => freed, 'its slot is freed')
      assert.equal(h.backend.opens.length, 2, 'on a fresh session')
      assert.equal(h.backend.disposedRooms.length, 1, 'and that one stays open')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('a turn reserved after cancelRoom whose open was in flight when the room is forgotten is opened again under the new generation and delivered on a fresh session — never wedged in its slot', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await setup(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { turns } = h.app()
      const { release, started, usedBy } = gatedOpen(h)
      // C2 with nothing live; the turn below is reserved after it, so no cancel will ever settle it.
      await turns.cancelRoom(roomId, 'history cleared')
      const posted = await post(h, roomId, 'Ada', 'between cancel and forget')
      const operationId = posted.turns[0]!.operationId
      await waitFor(started, (n) => n === 1, 'the turn is inside its open')
      assert.equal(stateOf(h, operationId), 'reserved')
      assert.equal(turns.slotOf(botId, roomId), operationId)

      await turns.forgetRoom(roomId)
      release()

      await waitFor(() => h.backend.opens.length, (n) => n === 2, 'the open ran a second time under the new generation')
      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomId}`], 'the first (late) session was closed, not used')
      await waitFor(() => stateOf(h, operationId), (state) => state === 'done', 'the turn is delivered on the fresh session and ends')
      assert.equal(h.backend.deliveries.length, 1, 'exactly one delivery')
      assert.deepEqual(usedBy(), [2], 'through the second (fresh) session, never the late one')
      assert.equal(h.backend.deliveries[0]!.signal.aborted, false)
      await waitFor(async () => (await h.app().facade.posts.page(roomId)).some((post) => post.author.kind === 'bot' && post.text === 'ok'), (landed) => landed, 'its reply lands')
      await waitFor(() => turns.slotOf(botId, roomId) === undefined && !turns.hasPending(botId), (freed) => freed, 'its slot is freed when it ends')
      assert.equal(turns.pendingCount(), 0)
      // The fresh session is the room's now: the next turn reuses it.
      const next = await post(h, roomId, 'Ada', 'after')
      await waitFor(() => stateOf(h, next.turns[0]!.operationId), (state) => state === 'done', 'the next turn runs')
      await waitFor(() => turns.slotOf(botId, roomId) === undefined && !turns.hasPending(botId), (freed) => freed, 'the next turn\'s slot is freed too')
      assert.equal(h.backend.opens.length, 2)
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('forgetBot during the open (bot.remove: cancelBot then forgetBot): the late session is closed on arrival and never cached for the bot that is gone', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await setup(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { turns } = h.app()
      const { release, started } = gatedOpen(h)
      const posted = await post(h, roomId, 'Ada', 'slow open')
      const operationId = posted.turns[0]!.operationId
      await waitFor(started, (n) => n === 1, 'the session is opening')
      assert.equal(turns.slotOf(botId, roomId), operationId)

      // `bot.remove` B3 / R4 in the composition root's order (host/app/index.ts): cancel the live turns, then forget.
      await turns.cancelBot(botId)
      await turns.forgetBot(botId)
      assert.equal(stateOf(h, operationId), 'cancelled')

      release()
      await waitFor(() => h.backend.disposedRooms.length, (n) => n === 1, 'the late session was closed on arrival')
      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomId}`])
      assert.ok(h.logs.some((entry) => entry.event === 'backend.openForgotten' && entry.data.botId === botId), 'the guard is what closed it')
      assert.equal(h.logs.some((entry) => entry.event === 'backend.open' && entry.data.botId === botId), false, 'the late session was never cached')
      assert.equal(h.backend.deliveries.length, 0, 'the cancelled turn never ran')
      assert.equal(turns.slotOf(botId, roomId), undefined)
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('maxOpenSessions 1: a capacity waiter woken by forgetSession while the late open still counted is woken again once that open is closed — no lost wake-up', async () => {
    const h = await createAppHarness({ maxOpenSessions: 1 })
    try {
      const { botIds, roomIds } = await setup(h, ['Ada'], 2)
      const [botId, roomA, roomB] = [botIds[0]!, roomIds[0]!, roomIds[1]!]
      const { turns } = h.app()
      const { release, started } = gatedOpen(h)
      const inA = await post(h, roomA, 'Ada', 'a')
      await waitFor(started, (n) => n === 1, 'room A is inside its open (it counts as the one open session)')
      const inB = await post(h, roomB, 'Ada', 'b')
      await waitFor(() => turns.slotOf(botId, roomB), (slot) => slot === inB.turns[0]!.operationId, 'room B\'s turn took its slot and waits for the session slot')
      assert.equal(started(), 1, 'room B cannot open: the cap is spent by room A\'s open in flight')

      // C2 / C3 for room A's (bot, room): the cancel's release and the forget's release both reach room B while room A's open still counts.
      await turns.cancel(inA.turns[0]!.operationId)
      await turns.forgetSession(botId, roomA)
      await new Promise((resolve) => { setTimeout(resolve, 40) })
      assert.equal(started(), 1, 'room B went back to waiting: the open it waits for still counts')

      release()
      await waitFor(() => h.backend.opens.length, (n) => n === 2, 'the late open was closed, stopped counting, and room B was woken again')
      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${roomA}`], 'room A\'s late session was closed')
      assert.equal(h.backend.openInputs[1]!.roomId, roomB, 'the woken waiter opened its own room')
      await waitFor(() => stateOf(h, inB.turns[0]!.operationId), (state) => state === 'done', 'room B\'s turn runs to the end')
      await waitFor(() => !turns.hasPending(botId), (freed) => freed, 'room B\'s slot is freed')
      assert.equal(stateOf(h, inA.turns[0]!.operationId), 'cancelled')
      assert.equal(h.backend.deliveries.length, 1, 'only room B was delivered')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })
})
