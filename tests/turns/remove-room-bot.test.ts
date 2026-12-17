/**
 * Design 002 S3 through the real composition root: `turns.cancelRoom` / `cancelBot` end every live
 * turn of the room / bot themselves (review A — the executor's `turn-finished` may never come),
 * `settle` is idempotent on a terminal record, the slot and the global reservation come back
 * (`hasPending` false), pending approval / question resolvers are answered, `purgeOrphans` deletes
 * only the records of rooms outside the set, `forgetBot` drops the cached session and the FIFO, and
 * `approval.forgetBot` drops the allowlist row.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ApprovalOutcome } from '../../shared/protocol/enums.ts'
import type { Post } from '../../shared/domain/types.ts'
import type { BackendSession, BackendSink, BotBackendInput, QuestionOutcome } from '../../host/ports.ts'
import { createAppHarness, commandId, waitFor, type AppHarness, type ReplyScript } from '../helpers/app-harness.ts'

interface Setup {
  readonly botIds: string[]
  readonly roomIds: string[]
}

/** One bot per name, every bot a member of every room (`rooms` rooms). */
async function botsInRooms(h: AppHarness, names: readonly string[], rooms = 1): Promise<Setup> {
  const { facade } = h.app()
  const botIds: string[] = []
  for (const name of names) botIds.push((await facade.bots.create({ name })).id)
  const roomIds: string[] = []
  for (let i = 0; i < rooms; i += 1) roomIds.push((await facade.rooms.create({ name: `room-${String(i)}`, memberIds: botIds, replyMode: 'mentions' })).id)
  return { botIds, roomIds }
}

const mention = (name: string, text: string): string => `@${name} ${text}`
const stateOf = (h: AppHarness, operationId: string) => h.app().turns.get(operationId)?.state
/** A card still waiting for the human: `pending` is the approval wording, `open` the question one. */
const unanswered = (card: Post['card']): boolean => card !== undefined && (card.state === 'open' || card.state === 'pending')

/** A script whose deliveries at `hanging` indexes wait for the gate; every other one replies at once. */
function gatedScript(h: AppHarness, hanging: readonly number[]): { readonly release: () => void } {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  h.backend.script = (() => {
    const index = h.backend.deliveries.length - 1
    return hanging.includes(index) ? gate.then(() => 'late') : Promise.resolve('at once')
  }) as ReplyScript
  return { release }
}

describe('turns removal (design 002 S3)', () => {
  it('cancelRoom: the delivered turn is aborted and settled here, the queued one cancelled; hasPending false, slot free, reservation back; a late turn-finished changes nothing', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      const { release } = gatedScript(h, [0])
      const first = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'first'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the first turn delivered')
      const second = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'second'), commandId: commandId() })
      assert.equal(turns.hasPending(botId), true)
      assert.equal(turns.pendingCount(), 1, 'the queued turn holds one reservation')
      assert.equal(stateOf(h, second.turns[0]!.operationId), 'reserved')

      await turns.cancelRoom(roomId)

      assert.equal(stateOf(h, first.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, second.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.hasPending(botId), false, 'no dangling slot or queue entry (D6)')
      assert.equal(turns.slotOf(botId, roomId), undefined)
      assert.equal(turns.pendingCount(), 0, 'the reserved turn gave its reservation back exactly once')
      assert.equal(h.backend.deliveries[0]!.signal.aborted, true, 'the delivered turn was aborted through the backend')

      // Idempotent: a second settlement of a terminal turn writes nothing and releases nothing.
      await turns.settle(first.turns[0]!.operationId, { kind: 'done', text: 'late' })
      await turns.settle(second.turns[0]!.operationId, { kind: 'failed', reason: 'late' })
      assert.equal(stateOf(h, first.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, second.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.pendingCount(), 0)

      // The aborted delivery still reports `turn-finished`; the executor's settle is the no-op above.
      release()
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => post.author.kind === 'system' && post.text.includes('已取消')).length, (n) => n === 1, 'the 「已取消」 notice')
      assert.equal(stateOf(h, first.turns[0]!.operationId), 'cancelled', 'the late turn-finished did not settle the turn again')
      assert.equal((await facade.posts.page(roomId)).some((post) => post.text === 'late'), false, 'no reply post for a cancelled turn')
      assert.equal(turns.pendingCount(), 0)
      assert.equal(turns.hasPending(botId), false)
    } finally {
      await h.cleanup()
    }
  })

  it('design 003 N2 / N3: the bot answers two rooms at once, one session each; cancelRoom of one leaves the other room\'s delivered turn running', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'], 2)
      const [botId, roomA, roomB] = [botIds[0]!, roomIds[0]!, roomIds[1]!]
      const { facade, turns } = h.app()
      // Both deliveries hang until released, so both rooms are visibly `delivered` at once.
      const { release } = gatedScript(h, [0, 1])
      const inA = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: mention('Ada', 'a'), commandId: commandId() })
      const inB = await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'b'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'both rooms are delivered: a session per (bot, room), in parallel')
      assert.deepEqual(h.backend.openInputs.map((input) => input.roomId), [roomA, roomB], 'a session per (bot, room)')
      assert.equal(turns.slotOf(botId, roomA), inA.turns[0]!.operationId)
      assert.equal(turns.slotOf(botId, roomB), inB.turns[0]!.operationId)

      await turns.cancelRoom(roomA)

      assert.equal(stateOf(h, inA.turns[0]!.operationId), 'cancelled')
      // The scripted reply is immediate, so room B's turn may already be `done`: what matters is that the cancel never touched it.
      assert.equal(h.backend.deliveries[1]!.signal.aborted, false, 'the other room\'s delivery was not aborted')
      assert.notEqual(stateOf(h, inB.turns[0]!.operationId), 'cancelled', 'the other room\'s turn keeps running')
      assert.equal(turns.hasPending(botId, roomA), false)
      assert.equal(turns.hasPending(botId), true, 'without a room: any room of the bot')
      release()
      await waitFor(() => stateOf(h, inB.turns[0]!.operationId), (state) => state === 'done', 'the room B turn finishes')
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('an adapter that keeps the aborted delivery in flight: the next turn of the same (bot, room) is delivered only after it returned, never refused as a second running turn', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      // Like stream-json / cli-acp: the session stays in flight for a moment after the abort, and a second
      // delivery into it before that is refused (the scripted backend guards both, per session).
      h.backend.abortExitMs = 200
      const { release } = gatedScript(h, [0])
      const first = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'a'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the first turn delivered')

      await turns.cancelRoom(roomId)

      assert.equal(stateOf(h, first.turns[0]!.operationId), 'cancelled')
      assert.equal(h.backend.deliveries[0]!.signal.aborted, true)
      assert.equal(h.backend.inflight.has(botId), true, 'the aborted delivery has not left the adapter yet')
      const second = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'b'), commandId: commandId() })
      await new Promise((resolve) => { setTimeout(resolve, 40) })
      assert.equal(h.backend.deliveries.length, 1, 'the slot is not handed on while the aborted delivery is still in flight')
      release()
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the next turn is delivered once the aborted delivery returned')
      assert.equal(h.backend.deliveries[1]!.input.trigger.kind === 'post' && h.backend.deliveries[1]!.input.trigger.roomId === roomId, true)
      await waitFor(() => stateOf(h, second.turns[0]!.operationId), (state) => state === 'done', 'the second turn runs to the end')
      const posted = await facade.posts.page(roomId)
      assert.equal(posted.some((post) => post.author.kind === 'system' && post.text.includes('回合失败')), false, 'the aborted turn was a cancel, not a failure')
      await waitFor(async () => (await facade.posts.page(roomId)).some((post) => post.author.kind === 'bot' && post.text === 'at once'), (landed) => landed, 'and holds the reply')
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.slotOf(botId, roomId), undefined)
      assert.equal(turns.pendingCount(), 0)
      assert.equal(h.backend.inflight.has(botId), false)
    } finally {
      await h.cleanup()
    }
  })

  it('retry of a turn whose bot is deleted refuses (BotNotFound) instead of failing into the room with 「bot removed」', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      // The backend refuses every delivery: the turn ends `failed` and offers a retry.
      h.backend.script = () => Promise.reject(new Error('boom'))
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'fail'), commandId: commandId() })
      const operationId = posted.turns[0]!.operationId
      await waitFor(() => stateOf(h, operationId), (state) => state === 'failed', 'the turn failed')
      await facade.rooms.removeMember(roomId, botId)
      await facade.bots.remove(botId)
      const before = (await facade.posts.page(roomId)).length

      await assert.rejects(turns.retry(operationId), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'BotNotFound')

      assert.equal(stateOf(h, operationId), 'failed', 'nothing was reserved again')
      assert.equal((await facade.posts.page(roomId)).length, before, 'no post names the deleted bot')
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('a turn whose session is still opening when its room is cancelled never runs (markDelivered yields to the cancel)', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      // The first `open` hangs until the test lets it go: the turn is `reserved` with the slot taken.
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      const open = h.backend.open.bind(h.backend)
      let opens = 0
      h.backend.open = async (input: BotBackendInput, sink: BackendSink): Promise<BackendSession> => {
        opens += 1
        if (opens === 1) await gate
        return open(input, sink)
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'slow open'), commandId: commandId() })
      await waitFor(() => opens, (n) => n === 1, 'the session is opening')
      assert.equal(turns.slotOf(botId, roomId), posted.turns[0]!.operationId)
      assert.equal(turns.hasPending(botId), true)

      await turns.cancelRoom(roomId)

      assert.equal(stateOf(h, posted.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.pendingCount(), 0)
      release()
      await waitFor(() => h.logs.some((entry) => entry.event === 'turn.deliverSkipped'), (skipped) => skipped, 'the open finished and the delivery yielded')
      assert.equal(h.backend.deliveries.length, 0, 'the cancelled turn was never delivered')
      assert.equal(stateOf(h, posted.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.pendingCount(), 0, 'a delivery that never started releases nothing')
      // The slot is really free: the next post of the bot is delivered (through the session the open cached).
      const next = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'again'), commandId: commandId() })
      await waitFor(() => stateOf(h, next.turns[0]!.operationId), (state) => state === 'done', 'the next turn runs')
      assert.equal(h.backend.deliveries.length, 1)
      assert.equal(turns.pendingCount(), 0)
      assert.equal(turns.hasPending(botId), false)
    } finally {
      await h.cleanup()
    }
  })

  it('cancelRoom answers the pending approval and question of the turn (cancelled / denied) and both cards close', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      let approval: Promise<ApprovalOutcome> | undefined
      let question: Promise<QuestionOutcome> | undefined
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)!
        assert.ok(sink.onQuestion !== undefined && sink.onApproval !== undefined, 'turns gives every turn sink both cards')
        question = sink.onQuestion({ callId: 'call_2', turnOpId: '', toolName: 'AskUserQuestion', title: 'Sure?', questions: [{ prompt: 'Go?', options: ['Yes', 'No'] }] })
        // The turn waits for the approval like a real adapter does; the question card is open beside it.
        approval = sink.onApproval({ callId: 'call_1', turnOpId: '', toolName: 'Bash', reason: 'rm -rf' })
        return `approval:${await approval}`
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'danger'), commandId: commandId() })
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => unanswered(post.card)).length, (n) => n === 2, 'the approval and question cards')
      assert.equal(turns.hasPending(botId), true)

      await turns.cancelRoom(roomId)

      assert.equal(await approval, 'cancelled')
      assert.equal((await question)?.kind, 'denied')
      assert.equal(stateOf(h, posted.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.hasPending(botId), false)
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => unanswered(post.card)).length, (n) => n === 0, 'both cards closed')
    } finally {
      await h.cleanup()
    }
  })

  it('purgeOrphans deletes only the turns of rooms outside the set, releases their memory, and reports the count', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'], 2)
      const [botId, roomA, roomB] = [botIds[0]!, roomIds[0]!, roomIds[1]!]
      const { facade, turns } = h.app()
      h.backend.script = () => 'done at once'
      const inA = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: mention('Ada', 'a'), commandId: commandId() })
      await waitFor(() => stateOf(h, inA.turns[0]!.operationId), (state) => state === 'done', 'room A turn done')
      // Delivery indexes: inA = 0, inB1 = 1 (hangs), inB2 = 2 (queued behind the slot).
      const { release } = gatedScript(h, [1])
      const inB1 = await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'b1'), commandId: commandId() })
      const inB2 = await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'b2'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the room B turn delivered')
      assert.equal(turns.hasPending(botId), true)

      assert.equal(await turns.purgeOrphans(new Set([roomB])), 1, 'only the room A turn is an orphan')
      assert.equal(turns.get(inA.turns[0]!.operationId), undefined)
      assert.equal(turns.list(roomA).length, 0)
      assert.equal(turns.list(roomB).length, 2, 'a room in the set keeps its records')
      assert.equal(stateOf(h, inB1.turns[0]!.operationId), 'delivered')
      assert.equal(stateOf(h, inB2.turns[0]!.operationId), 'reserved')
      assert.equal(await turns.purgeOrphans(new Set([roomA, roomB])), 0, 'nothing outside the set')
      release()
      await waitFor(() => stateOf(h, inB1.turns[0]!.operationId), (state) => state === 'done', 'the kept delivered turn still finishes')
      await waitFor(() => stateOf(h, inB2.turns[0]!.operationId), (state) => state === 'done', 'the kept queued turn still runs')

      // Everything outside an empty set is an orphan: a delivered one is aborted, a reserved one gives its reservation back.
      // Delivery indexes: inB3 = 3 (hangs), inB4 queued.
      gatedScript(h, [3])
      const inB3 = await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'b3'), commandId: commandId() })
      const inB4 = await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'b4'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 4, 'the third room B turn delivered')
      assert.equal(turns.pendingCount(), 1)
      assert.equal(await turns.purgeOrphans(new Set()), 4, 'b1 (done), b2 (done), b3 (delivered), b4 (reserved)')
      assert.equal(turns.get(inB3.turns[0]!.operationId), undefined)
      assert.equal(turns.get(inB4.turns[0]!.operationId), undefined)
      assert.equal(turns.list(roomB).length, 0)
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.slotOf(botId, roomB), undefined)
      assert.equal(turns.pendingCount(), 0, 'the reserved orphan gave its reservation back')
      assert.equal(h.backend.deliveries[3]!.signal.aborted, true, 'the delivered orphan was aborted')
    } finally {
      await h.cleanup()
    }
  })

  it('cancelBot ends the turns of one bot only; forgetBot drops its cached session — the next turn opens a fresh one', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada', 'Bob'])
      const [ada] = [botIds[0]!]
      const roomId = roomIds[0]!
      const { facade, turns } = h.app()
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      // Ada's first delivery hangs; Bob's and Ada's later ones reply at once.
      h.backend.script = (botId) => (botId === ada && h.backend.deliveries.filter((delivery) => delivery.botId === ada).length === 1 ? gate.then(() => 'late') : Promise.resolve('ok'))
      const forAda = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'one'), commandId: commandId() })
      const forBob = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Bob', 'one'), commandId: commandId() })
      const queuedAda = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'two'), commandId: commandId() })
      await waitFor(() => stateOf(h, forBob.turns[0]!.operationId), (state) => state === 'done', 'Bob done while Ada hangs')
      assert.equal(turns.hasPending(ada), true)
      assert.equal(h.backend.opens.filter((id) => id === ada).length, 1)

      await turns.cancelBot(ada)
      await turns.forgetBot(ada)

      assert.equal(stateOf(h, forAda.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, queuedAda.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, forBob.turns[0]!.operationId), 'done', 'another bot\'s turn is not touched')
      assert.equal(turns.hasPending(ada), false)
      assert.equal(turns.slotOf(ada, roomId), undefined)
      assert.equal(turns.pendingCount(), 0)
      assert.deepEqual(h.backend.cancels, ['bot removed'], 'the cached session was cancelled')
      release()
      // The room still exists, so the aborted delivery's `turn-finished` lands its notice (one for the delivered turn).
      await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => post.author.kind === 'system' && post.text.includes('Ada 的回合已取消')).length, (n) => n === 1, 'the 「已取消」 notice')
      assert.equal(stateOf(h, forAda.turns[0]!.operationId), 'cancelled')

      await turns.forgetBot(ada)
      assert.equal(turns.pendingCount(), 0, 'a bot without turns is fine to forget twice')
      const again = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'three'), commandId: commandId() })
      await waitFor(() => stateOf(h, again.turns[0]!.operationId), (state) => state === 'done', 'Ada runs again')
      assert.equal(h.backend.opens.filter((id) => id === ada).length, 2, 'a fresh session was opened — the old one was dropped, not reused')
    } finally {
      await h.cleanup()
    }
  })

  it('forgetBot settles the reserved turns still queued for the bot (I17), empties its FIFO and closes its session', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'])
      const [botId, roomId] = [botIds[0]!, roomIds[0]!]
      const { facade, turns } = h.app()
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      h.backend.script = () => gate.then(() => 'late')
      const first = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'one'), commandId: commandId() })
      const second = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'two'), commandId: commandId() })
      const third = await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'three'), commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the first turn delivered, two wait in the FIFO')
      assert.equal(turns.pendingCount(), 2)

      await turns.forgetBot(botId)

      assert.equal(stateOf(h, second.turns[0]!.operationId), 'cancelled')
      assert.equal(stateOf(h, third.turns[0]!.operationId), 'cancelled')
      assert.equal(turns.hasPending(botId), true, 'the delivered turn (cancelBot\'s business) still holds the slot')
      assert.equal(turns.slotOf(botId, roomId), first.turns[0]!.operationId)
      assert.equal(turns.pendingCount(), 0, 'both queued reservations went back')
      assert.deepEqual(h.backend.cancels, ['bot removed'])
      release()
      await waitFor(() => stateOf(h, first.turns[0]!.operationId), (state) => state === 'done', 'the delivered turn ends normally')
      assert.equal(h.backend.deliveries.length, 1, 'nothing was pumped out of the forgotten FIFO')
      assert.equal(turns.hasPending(botId), false)
      assert.equal(turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('approval.forgetBot drops the allowlist row of the bot and only that row', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada', 'Bob'])
      const [ada, bob] = [botIds[0]!, botIds[1]!]
      const roomId = roomIds[0]!
      const { facade, approval } = h.app()
      h.backend.script = async (id) => {
        await h.backend.sinks.get(id)!.onApproval({ callId: 'call_1', turnOpId: '', toolName: 'Bash', reason: 'ls' })
        return 'allowed or not'
      }
      await facade.rooms.post({ roomId, authorId: 'human', text: mention('Ada', 'run it'), commandId: commandId() })
      const found = await waitFor(
        async () => (await facade.posts.page(roomId)).find((post) => post.card?.type === 'approval' && post.card.state === 'pending'),
        (post) => post !== undefined,
        'the approval card',
      )
      assert.ok(found !== undefined)
      const card: Post = found
      assert.ok(card.card?.type === 'approval')
      const callId = card.card.callId
      assert.ok(callId !== undefined)
      await approval.decide(callId, 'allow', true)
      assert.equal(approval.isAllowed(ada, 'Bash'), true)
      await h.app().storage.allowlist.create(bob, { botId: bob, tools: ['Write'] })

      await approval.forgetBot(ada)

      assert.equal(approval.isAllowed(ada, 'Bash'), false)
      assert.equal(h.app().storage.allowlist.get(ada), undefined)
      assert.deepEqual(h.app().storage.allowlist.get(bob)?.tools, ['Write'], 'another bot\'s row stays')
      await approval.forgetBot('bot-never-existed')
    } finally {
      await h.cleanup()
    }
  })
})

describe('a turn cancelled while its session is opening (design 002 review)', () => {
  it('cancel during the open: the (bot, room) is opened once — its next turn there waits for the open in flight and reuses that session; another room opens its own', async () => {
    const h = await createAppHarness()
    try {
      const { botIds, roomIds } = await botsInRooms(h, ['Ada'], 2)
      const [botId, roomA, roomB] = [botIds[0]!, roomIds[0]!, roomIds[1]!]
      const { facade, turns } = h.app()
      let release: () => void = () => undefined
      h.backend.openGate = new Promise<void>((resolve) => { release = resolve })
      const first = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: mention('Ada', 'first'), commandId: commandId() })
      const second = await facade.rooms.post({ roomId: roomA, authorId: 'human', text: mention('Ada', 'second'), commandId: commandId() })
      // The first turn is inside `openSession` (still `reserved` until the open returns); the second of the same room waits behind the slot.
      await waitFor(() => h.backend.opens.length, (count) => count === 1, 'the first turn began opening its session')
      assert.equal(h.backend.deliveries.length, 0, 'the open has not returned yet')
      assert.equal(stateOf(h, second.turns[0]!.operationId), 'reserved')

      await turns.cancel(first.turns[0]!.operationId)

      // Settled cancelled; its slot is free although the first open is still pending, so the pump hands the room its next turn now.
      assert.equal(stateOf(h, first.turns[0]!.operationId), 'cancelled')
      assert.equal(h.backend.deliveries.length, 0, 'the cancelled turn never reached the adapter')
      release()
      await waitFor(() => h.backend.deliveries.length, (count) => count >= 1, 'the second turn is delivered')
      await waitFor(async () => (await facade.posts.page(roomA)).some((post) => post.author.kind === 'bot' && post.kind === 'message'), (landed) => landed, 'its reply lands in room A')
      assert.equal(h.backend.deliveries.length, 1, 'exactly one delivery: the cancelled turn never ran')
      assert.equal(h.backend.opens.length, 1, 'one session for (bot, room A): the second turn waited for the open in flight')
      assert.equal(turns.hasPending(botId), false)

      // Design 003 N2: the same bot in another room opens a session of its own (the two rooms never share one).
      await facade.rooms.post({ roomId: roomB, authorId: 'human', text: mention('Ada', 'in B'), commandId: commandId() })
      await waitFor(() => h.backend.opens.length, (count) => count === 2, 'room B opened the bot\'s second session')
      assert.equal(h.backend.openInputs[1]!.roomId, roomB)
    } finally {
      await h.cleanup()
    }
  })
})
