/**
 * S2 · turn question cards through the real composition root: a backend raises `sink.onQuestion`
 * (what `backends/claude-stream-json` does for a ccb-dev / claude-code AskUserQuestion), turns
 * holds the Promise like an approval, the executor writes a question card attached to the turn (no
 * work item), the human answers or dismisses it through `item.answer {postId}` and the picks reach
 * the backend unmunged; a cancel, a restart or a second answer follow the approval card's rules.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { CommandDtoSchema } from '../../shared/protocol/commands.ts'
import { PostDtoSchema } from '../../shared/protocol/dto.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import type { Post } from '../../shared/domain/types.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { createAppHarness, commandId, disposeAll, waitFor } from '../helpers/app-harness.ts'

const codeIs = (code: string) => (error: unknown): boolean => error instanceof BotRoomsError && error.code === code

const QUESTION = { callId: 'toolu_1', toolName: 'AskUserQuestion', title: 'Color pick', questions: [{ prompt: 'Red or blue?', options: ['Red', 'Blue'] }, { prompt: 'Which?', options: ['A', 'B'], multi: true }] }

async function roomWithBot(h: Awaited<ReturnType<typeof createAppHarness>>, name: string): Promise<{ readonly botId: string; readonly roomId: string }> {
  const { facade } = h.app()
  const bot = await facade.bots.create({ name })
  const room = await facade.rooms.create({ name: `room-${name}`, memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, roomId: room.id }
}

/** The first turn question card after `afterSeq`, narrowed to a question card (the only card kind this file writes). */
async function questionCard(h: Awaited<ReturnType<typeof createAppHarness>>, roomId: string, afterSeq: number): Promise<Post & { readonly card: Extract<Post['card'], { readonly type: 'question' }> }> {
  const post = await waitFor(
    async () => (await h.app().facade.posts.page(roomId)).find((candidate) => candidate.seq > afterSeq && candidate.card?.type === 'question'),
    (candidate) => candidate !== undefined,
    'the question card',
  )
  assert.ok(post !== undefined && post.card !== undefined && post.card.type === 'question')
  return post as Post & { readonly card: Extract<Post['card'], { readonly type: 'question' }> }
}

describe('turn question cards (S2)', () => {
  it('onQuestion → a question card on the turn (no item) → item.answer {postId, choices} → the picks reach the backend and the card shows the entries', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { botId, roomId } = await roomWithBot(h, 'Ada')
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)
        assert.ok(sink?.onQuestion !== undefined, 'turns gives every turn sink an onQuestion')
        const outcome = await sink.onQuestion({ ...QUESTION, turnOpId: '' })
        return `asked:${JSON.stringify(outcome)}`
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Ada pick', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      const card = await questionCard(h, roomId, posted.post.seq)
      assert.ok(card !== undefined)
      assert.equal(card.kind, 'card')
      assert.deepEqual(card.author, { kind: 'bot', botId, name: 'Ada' })
      assert.equal(card.itemId, undefined, 'no work item is created')
      assert.equal(card.turnOpId, opId, 'the card is attached to the running turn')
      assert.equal(card.card?.type, 'question')
      assert.equal(card.card.state, 'open')
      assert.equal(card.card.callId, `${opId}#toolu_1`, 'the card id is turn-scoped like an approval card\'s')
      assert.equal(card.card.title, 'Color pick')
      assert.deepEqual(card.card.questions, QUESTION.questions.map((question) => ({ ...question, multi: question.multi ?? undefined, recommended: undefined })), 'the card carries the questions the agent asked, normalised like an item ask')
      assert.match(card.text, /Red or blue\?/u)
      // The wire shape of the card is valid and carries the new optional fields only.
      const dto = PostDtoSchema.parse(JSON.parse(JSON.stringify(card)))
      assert.ok(dto.card?.type === 'question' && dto.card.callId === `${opId}#toolu_1`)
      assert.equal(facade.turns.get(opId)?.state, 'delivered', 'the turn waits for the human')

      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      await service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card.id, answers: ['Red', 'Which? → A、B'], choices: [['Red'], ['A', 'B']] })
      const reply = await waitFor(async () => (await facade.posts.page(roomId)).find((post) => post.author.kind === 'bot' && post.kind === 'message'), (post) => post !== undefined, 'the reply')
      assert.ok(reply !== undefined)
      assert.equal(reply.text, 'asked:{"kind":"answered","choices":[["Red"],["A","B"]]}', 'the raw picks per question reach the backend')
      const after = facade.posts.get(card.id)?.card
      assert.ok(after?.type === 'question')
      assert.equal(after.state, 'answered')
      assert.deepEqual(after.answer, ['Red', 'Which? → A、B'], 'the card shows the entries the client sent')
      assert.equal(facade.turns.get(opId)?.state, 'done')
      // The same answer again has no question to resolve any more.
      await assert.rejects(service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card.id, answers: ['Red', 'B'], choices: [['Red'], ['B']] }), codeIs('UnknownQuestion'))
    } finally {
      await h.cleanup()
    }
  })

  it('dismissing the card denies the ask; an older client that sends only the joined entries still answers it', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Bea')
      h.backend.script = async (id) => `asked:${JSON.stringify(await h.backend.sinks.get(id)!.onQuestion!({ ...QUESTION, turnOpId: '' }))}`
      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      const first = await facade.rooms.post({ roomId, authorId: 'human', text: '@Bea pick', commandId: commandId() })
      const card = await questionCard(h, roomId, first.post.seq)
      await service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card.id, answers: [], reject: true, reason: 'not now' })
      const reply = await waitFor(async () => (await facade.posts.page(roomId)).find((post) => post.author.kind === 'bot' && post.kind === 'message'), (post) => post !== undefined, 'the reply')
      assert.ok(reply !== undefined)
      assert.equal(reply.text, 'asked:{"kind":"denied","message":"not now"}')
      assert.equal(facade.posts.get(card.id)?.card?.state, 'cancelled')

      const second = await facade.rooms.post({ roomId, authorId: 'human', text: '@Bea again', commandId: commandId() })
      const card2 = await questionCard(h, roomId, reply.seq)
      assert.equal(card2.card.callId, `${second.turns[0]!.operationId}#toolu_1`)
      // No `choices`: the entries are split back on the card's own 「、」 joining.
      await service.dispatch({ commandId: commandId(), type: 'item.answer', postId: card2.id, answers: ['Blue', 'Which? → B、A'] })
      const reply2 = await waitFor(async () => (await facade.posts.page(roomId)).filter((post) => post.author.kind === 'bot' && post.kind === 'message'), (posts) => posts.length === 2, 'the second reply')
      assert.equal(reply2.at(-1)?.text, 'asked:{"kind":"answered","choices":[["Blue"],["B","A"]]}')
    } finally {
      await h.cleanup()
    }
  })

  it('cancelling the turn while the card is open denies the ask and cancels the card; an unknown post or a non-turn card is refused', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Cara')
      const outcomes: string[] = []
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)!
        const outcome = await Promise.race([sink.onQuestion!({ ...QUESTION, turnOpId: '' }), new Promise<null>((resolve) => { setTimeout(() => resolve(null), 1_000).unref() })])
        outcomes.push(JSON.stringify(outcome))
        return `asked:${JSON.stringify(outcome)}`
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Cara pick', commandId: commandId() })
      const card = await questionCard(h, roomId, posted.post.seq)
      await facade.turns.cancel(posted.turns[0]!.operationId)
      await waitFor(() => facade.turns.get(posted.turns[0]!.operationId)?.state, (state) => state === 'cancelled', 'the cancel')
      // The card patch is the executor's next write after the settle (one storage hop behind the turn state).
      await waitFor(() => facade.posts.get(card.id)?.card?.state, (state) => state === 'cancelled', 'the card cancelled')
      await waitFor(() => outcomes.length, (count) => count === 1, 'the backend to see the deny')
      assert.equal(outcomes[0], '{"kind":"denied","message":"the turn ended before the question was answered"}')

      const bus = new EventBus({ onFault: () => undefined })
      const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
      await assert.rejects(service.dispatch({ commandId: commandId(), type: 'item.answer', postId: 'p_missing', answers: ['Red'], choices: [['Red']] }), codeIs('PostNotFound'))
      const human = await facade.posts.page(roomId)
      assert.ok(human[0] !== undefined)
      await assert.rejects(service.dispatch({ commandId: commandId(), type: 'item.answer', postId: human[0].id, answers: ['Red'], choices: [['Red']] }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    } finally {
      await h.cleanup()
    }
  })

  it('S6 · a question card the room cannot write (PostTooLarge) denies the ask and resumes the turn timer: the turn then times out instead of running untimed', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 300 })
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Fay')
      const outcomes: string[] = []
      h.backend.script = async (id) => {
        const sink = h.backend.sinks.get(id)
        assert.ok(sink?.onQuestion !== undefined)
        // A legal but oversized ask: the field limits alone would let it through, the post guard does not.
        const outcome = await sink.onQuestion({ callId: 'toolu_huge', toolName: 'AskUserQuestion', title: 'Huge', turnOpId: '', questions: [{ prompt: 'q'.repeat(LIMITS.postBytesMax), options: ['a'] }] })
        outcomes.push(JSON.stringify(outcome))
        // Like an agent that carries on working after the denial: only the turn timer can end this.
        return await new Promise<string>(() => undefined)
      }
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Fay pick', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await waitFor(() => outcomes.length, (count) => count === 1, 'the backend to see the deny')
      assert.equal(outcomes[0], '{"kind":"denied","message":"the question card could not be written"}')
      assert.equal((await facade.posts.page(roomId)).some((post) => post.card?.type === 'question'), false, 'no card came out')
      // The pause ended with the failed write, so the budget clock runs again and the turn fails by timeout.
      const failed = await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'the turn to time out', 4_000)
      assert.equal(failed, 'failed')
      assert.equal(h.logs.some((entry) => entry.event === 'turn.timeout' && entry.data.operationId === opId), true, 'ended by the turn timer, not by anything else')
      // F2: a timeout is the one failure whose system post says so.
      const failure = await waitFor(async () => (await facade.posts.page(roomId)).find((post) => post.kind === 'system' && post.text.includes('已超时取消')), (post) => post !== undefined, 'the timeout system post')
      assert.ok(failure !== undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('a restart cancels a turn question card no resolver can answer any more', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { roomId } = await roomWithBot(h, 'Dan')
      h.backend.script = () => new Promise<string>(() => undefined)
      const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Dan pick', commandId: commandId() })
      // The session opens a few ticks after the post (design 011 §4.3 decides its cwd first); the sink is the delivery's.
      const sink = await waitFor(() => h.backend.sinks.get(facade.bots.list()[0]!.id), (candidate) => candidate !== undefined, 'the session sink')
      assert.ok(sink !== undefined && sink.onQuestion !== undefined)
      void sink.onQuestion({ ...QUESTION, turnOpId: posted.turns[0]!.operationId }).catch(() => undefined)
      const card = await questionCard(h, roomId, posted.post.seq)
      assert.equal(card.card?.state, 'open')
      await h.restart()
      const after = await waitFor(() => h.app().facade.posts.get(card.id)?.card?.state, (state) => state === 'cancelled', 'the stale card cancelled at startup')
      assert.equal(after, 'cancelled')
    } finally {
      await h.cleanup()
    }
  })

  it('a question raised for a bot without a running turn is denied, and the old item.answer shape still parses', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Eve' })
      const sink = h.backend.sinks.get(bot.id)
      assert.equal(sink, undefined, 'no sink before the first turn — the request goes through the one a turn got')
      const commandId = 'cmd-0123456789'
      assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['dev'] }), { commandId, type: 'item.answer', itemId: 'i1', answers: ['dev'] }, 'an item answer is unchanged on the wire')
      assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: [] }).success, false)
      assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', postId: 'p1', answers: ['a'] }).success, false, 'exactly one of itemId / postId')
      assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', answers: ['a'] }).success, false)
      assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['a'], reject: true }).success, false, 'an item card cannot be dismissed')
      assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.answer', postId: 'p1', answers: [], reject: true }), { commandId, type: 'item.answer', postId: 'p1', answers: [], reject: true }, 'a dismissed turn card needs no entries')
      assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', postId: 'p1', answers: [], reason: 'why' }).success, false, 'reason goes with reject')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
