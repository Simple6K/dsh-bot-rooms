/**
 * Design 003 R0 / F3: the plugin-wide cap on open sessions (one per bot per room) — past it the least
 * recently used idle session is closed and resumes later, a turn waits only while every session is
 * busy, `0` means no limit — and a session whose room directory changed reopens on the new one.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

const mention = (name: string, text: string): string => `@${name} ${text}`

async function setup(h: AppHarness, rooms: number): Promise<{ readonly botId: string; readonly name: string; readonly roomIds: string[] }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name: 'Ada' })
  const roomIds: string[] = []
  for (let i = 0; i < rooms; i += 1) roomIds.push((await facade.rooms.create({ name: `room-${String(i)}`, memberIds: [bot.id], replyMode: 'mentions' })).id)
  return { botId: bot.id, name: bot.name, roomIds }
}

const post = (h: AppHarness, roomId: string, name: string): Promise<unknown> =>
  h.app().facade.rooms.post({ roomId, authorId: 'human', text: mention(name, 'hi'), commandId: commandId() })

describe('the session cap (design 003 R0)', () => {
  it('past the cap a turn waits while every session is busy; the first session that goes idle is closed (least recently used first) and the waiting turn opens', async () => {
    const h = await createAppHarness({ maxOpenSessions: 2 })
    try {
      const { botId, name, roomIds } = await setup(h, 3)
      const [a, b, c] = roomIds as [string, string, string]
      const gates: Array<() => void> = []
      h.backend.script = (() => { const gate = Promise.withResolvers<void>(); gates.push(gate.resolve); return gate.promise.then(() => 'late') }) as typeof h.backend.script
      await post(h, a, name)
      await post(h, b, name)
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'two busy sessions')
      assert.equal(h.backend.opens.length, 2)

      await post(h, c, name)
      await new Promise((resolve) => { setTimeout(resolve, 30) })
      assert.equal(h.backend.opens.length, 2, 'every session is busy: the third open waits')
      assert.equal(h.backend.deliveries.length, 2)

      gates[0]!()
      await waitFor(() => h.backend.deliveries.length, (n) => n === 3, 'a session went idle, was closed, and the waiting turn opened')
      assert.equal(h.backend.opens.length, 3)
      assert.equal(h.backend.openInputs[2]!.roomId, c, 'the waiting turn opened its own room')
      assert.deepEqual(h.backend.disposedRooms, [`${botId}\u0000${a}`], 'room A\'s — the idle, least recently used — session is what the cap closed')
      assert.ok(h.logs.some((entry) => entry.event === 'backend.sessionEvicted' && entry.data.roomId === a))
      gates[1]!()
      gates[2]!()
      await waitFor(() => h.app().facade.turns.list().map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'every turn done')
      assert.equal(h.app().turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('an idle session is closed before a new one opens even when nothing is busy; the closed one resumes as a fresh open later', async () => {
    const h = await createAppHarness({ maxOpenSessions: 2 })
    try {
      const { name, roomIds } = await setup(h, 3)
      const [a, b, c] = roomIds as [string, string, string]
      h.backend.script = () => 'ok'
      for (const roomId of [a, b]) await post(h, roomId, name)
      await waitFor(() => h.app().facade.turns.list().length, (n) => n === 2, 'two finished turns')
      await waitFor(() => h.app().facade.turns.list().map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'both done')

      await post(h, c, name)

      await waitFor(() => h.backend.opens.length, (n) => n === 3, 'room C opened')
      // Room A was used before room B: it is the least recently used idle session.
      await waitFor(() => h.backend.disposedRooms.length, (n) => n === 1, 'one session closed for the cap')
      assert.equal(h.backend.disposedRooms[0]!.endsWith(`\u0000${a}`), true)
      await waitFor(() => h.app().facade.turns.list(c).map((turn) => turn.state), (states) => states.length === 1 && states[0] === 'done', 'room C done')
      // Room A again: its session reopens (a fourth open, and room B — now the least recently used — makes room).
      await post(h, a, name)
      await waitFor(() => h.backend.opens.length, (n) => n === 4, 'room A reopened')
      assert.equal(h.backend.disposedRooms.length, 2)
      assert.equal(h.backend.disposedRooms[1]!.endsWith(`\u0000${b}`), true)
    } finally {
      await h.cleanup()
    }
  })

  it('a turn cancelled while it waited for a slot never opens a session: the slot it waited for goes to the next turn instead', async () => {
    const h = await createAppHarness({ maxOpenSessions: 1 })
    try {
      const { name, roomIds } = await setup(h, 2)
      const [a, b] = roomIds as [string, string]
      const gate = Promise.withResolvers<void>()
      h.backend.script = () => gate.promise.then(() => 'late')
      await post(h, a, name)
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'room A busy')
      const waiting = await h.app().facade.rooms.post({ roomId: b, authorId: 'human', text: mention(name, 'waiting'), commandId: commandId() })
      await new Promise((resolve) => { setTimeout(resolve, 30) })
      assert.equal(h.backend.opens.length, 1, 'room B waits for the only slot')

      await h.app().facade.turns.cancel(waiting.turns[0]!.operationId)
      gate.resolve()
      await waitFor(() => h.app().facade.turns.list(a).map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'room A done')

      await new Promise((resolve) => { setTimeout(resolve, 40) })
      assert.equal(h.backend.opens.length, 1, 'the cancelled turn did not open a session when the slot freed')
      assert.deepEqual(h.backend.disposedRooms, [], 'and no idle session was closed for it')
      assert.equal(h.app().facade.turns.get(waiting.turns[0]!.operationId)?.state, 'cancelled')
      assert.equal(h.app().turns.pendingCount(), 0)
      // The slot is really free for a live turn.
      h.backend.script = () => 'ok'
      await post(h, b, name)
      await waitFor(() => h.backend.opens.length, (n) => n === 2, 'a live turn opens room B')
    } finally {
      await h.cleanup()
    }
  })

  it('maxOpen 0 is no limit', async () => {
    const h = await createAppHarness({ maxOpenSessions: 0 })
    try {
      const { name, roomIds } = await setup(h, 4)
      h.backend.script = () => 'ok'
      for (const roomId of roomIds) await post(h, roomId, name)
      await waitFor(() => h.backend.opens.length, (n) => n === 4, 'four sessions, nothing closed')
      assert.deepEqual(h.backend.disposedRooms, [])
    } finally {
      await h.cleanup()
    }
  })
})

describe('the capacity wait has its own bound (#8)', () => {
  it('a turn waiting for a slot fails after the wall ceiling when no session frees, with a retryable failure; the room keeps working', async () => {
    // Design 008 K11: the wait is bounded by the delivery ceiling (`turns.maxWallMs`), no longer by the turn's
    // silence budget — so the two are set apart here and the failure text must name the ceiling's number.
    const h = await createAppHarness({ maxOpenSessions: 1, turnRunMaxMs: 300, turnWallMaxMs: 60 })
    try {
      const { botId, name, roomIds } = await setup(h, 2)
      const [a, b] = roomIds as [string, string]
      const gate = Promise.withResolvers<void>()
      h.backend.script = (() => gate.promise.then(() => 'late')) as typeof h.backend.script
      // Like a real adapter (design 002 D.4-⑥): an aborted delivery stays inside the adapter for a while, so
      // room A's timed-out turn keeps its slot — the one case where nothing frees for the waiting turn.
      h.backend.abortExitMs = 400
      await post(h, a, name)
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'room A busy')
      const waiting = await h.app().facade.rooms.post({ roomId: b, authorId: 'human', text: mention(name, 'waiting'), commandId: commandId() })
      const operationId = waiting.turns[0]!.operationId
      await waitFor(() => h.app().facade.turns.get(operationId)?.state, (state) => state === 'failed', 'the waiting turn fails on its own')
      const error = h.app().turns.recordOf(operationId)?.error ?? ''
      assert.match(error, /no session slot freed within 60 ms/u)
      assert.doesNotMatch(error, /300/u, 'the silence budget is not the wait bound any more')
      assert.equal(h.backend.opens.length, 1, 'it never opened a session')
      void gate
      await waitFor(() => h.app().facade.posts.page(b), (posts) => posts.some((post) => post.kind === 'system' && post.text.includes('回合失败')), 'the failure notice lands')
      assert.equal(h.app().turns.hasPending(botId, b), false, 'its slot and reservation are free')
      // Room A's own timer ends its turn (the delivery leaves the adapter after abortExitMs); its failure is the ordinary timeout.
      await waitFor(() => h.app().facade.turns.list(a).map((turn) => turn.state), (states) => states.every((state) => state === 'failed'), 'room A times out on its own')
      h.backend.abortExitMs = 0
      h.backend.script = () => 'ok'
      await post(h, b, name)
      await waitFor(() => h.app().facade.turns.list(b).map((turn) => turn.state), (states) => states.length === 2 && states[1] === 'done', 'the next turn in room B runs')
    } finally {
      await h.cleanup()
    }
  })
})
