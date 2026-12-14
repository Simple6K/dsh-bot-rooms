/**
 * Quote reply through the real composition root (host/app): `replyToPostId` on a post lands as a
 * snapshot, wakes the quoted bot without an @, reaches the turn body as quoted data, survives a
 * restart, stays in the catch-up of a later turn, and is refused for anything but a bot message of
 * the same room (product rule 2026-12-14: 「引用 = 隐式 @」).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

async function roomWithBots(h: AppHarness, names: readonly string[], replyMode: 'mentions' | 'bot' | 'all' = 'mentions') {
  const { facade } = h.app()
  const bots = []
  for (const name of names) bots.push(await facade.bots.create({ name }))
  const room = await facade.rooms.create({
    name: `room-${names.join('-')}`, memberIds: bots.map((bot) => bot.id), replyMode,
    ...(replyMode === 'bot' ? { designatedBotId: bots[1]?.id } : {}),
  })
  return { bots, room }
}

/** Posts `text`, waits for the reply and returns it. */
async function askAndReadReply(h: AppHarness, roomId: string, reply: string, text: string) {
  const { facade } = h.app()
  h.backend.script = () => reply
  await facade.rooms.post({ roomId, authorId: 'human', text, commandId: commandId() })
  await waitFor(() => facade.posts.page(roomId), (posts) => posts.at(-1)?.author.kind === 'bot', 'the bot reply')
  return (await facade.posts.page(roomId)).at(-1)!
}

const refuses = (code: BotRoomsError['code'], pattern: RegExp) => (error: unknown) =>
  error instanceof BotRoomsError && error.code === code && pattern.test(error.message)

describe('quote reply (「引用 = 隐式 @」)', () => {
  it('a post that quotes a bot reply, with no @, wakes that bot; the quote is a snapshot on the post and quoted data in the turn body', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice'])]
      const alice = bots[0]!
      const reply = await askAndReadReply(h, room.id, 'first\nanswer', '@Alice hi')
      assert.equal(reply.author.kind, 'bot')

      h.backend.script = () => 'second paragraph explained'
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '第二段展开讲讲', commandId: commandId(), replyToPostId: reply.id })
      assert.deepEqual(result.audience, [alice.id], 'the quoted bot is woken with no @ in the text')
      assert.deepEqual(result.paused, [])
      assert.deepEqual(result.post.replyTo, { postId: reply.id, botId: alice.id, name: 'Alice', excerpt: 'first answer' })
      assert.equal(result.post.author.kind, 'human')

      const delivery = await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the quoted turn is delivered').then(() => h.backend.deliveries[1]!)
      assert.equal(delivery.botId, alice.id)
      assert.ok(delivery.input.body.includes('第二段展开讲讲'))
      assert.ok(delivery.input.body.includes('quotes your own earlier message'))
      assert.ok(delivery.input.body.includes(`<quoted_post>\nfirst\nanswer\n</quoted_post>`), 'the whole quoted reply, not the excerpt')
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 4, 'the second reply')
      assert.equal((await facade.posts.page(room.id))[2]!.replyTo?.postId, reply.id, 'the stored post carries the quote')
    } finally {
      await h.cleanup()
    }
  })

  it('the quote survives a restart', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice'])
      const reply = await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '讲讲', commandId: commandId(), replyToPostId: reply.id })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the quoted turn')
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 4, 'the second reply')
      await h.restart()
      assert.deepEqual(h.app().facade.posts.get(result.post.id)?.replyTo, { postId: reply.id, botId: bots[0]!.id, name: 'Alice', excerpt: 'first answer' })
      assert.equal(h.app().facade.posts.get(reply.id)?.replyTo, undefined, 'the bot reply itself quotes nothing')
    } finally {
      await h.cleanup()
    }
  })

  it('「指定成员」 mode: the quote is context for the designated member, who is the one woken', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob'], 'bot')
      const [alice, bob] = bots as [typeof bots[0], typeof bots[0]]
      const reply = await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const before = h.backend.deliveries.length

      h.backend.script = () => 'bob explains'
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '讲讲', commandId: commandId(), replyToPostId: reply.id })
      assert.deepEqual(result.audience, [bob!.id], 'only the designated member')
      assert.deepEqual(result.post.replyTo?.botId, alice!.id)
      const delivery = await waitFor(() => h.backend.deliveries.length, (n) => n === before + 1, 'the designated turn').then(() => h.backend.deliveries.at(-1)!)
      assert.equal(delivery.botId, bob!.id)
      assert.ok(delivery.input.body.includes('quotes an earlier message from Alice'))
      assert.ok(delivery.input.body.includes('<quoted_post>\nfirst answer\n</quoted_post>'), 'the designated member reads what was quoted')
    } finally {
      await h.cleanup()
    }
  })

  it('a later turn for another bot reads the quote in its catch-up', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob'])
      const [alice, bob] = bots as [typeof bots[0], typeof bots[0]]
      const reply = await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const before = h.backend.deliveries.length
      const quoted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '第二段展开讲讲', commandId: commandId(), replyToPostId: reply.id })
      assert.deepEqual(quoted.audience, [alice!.id], 'Bob is not woken by a quote of Alice')
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 4, 'the second reply')

      h.backend.script = () => 'bob comments'
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Bob 你怎么看', commandId: commandId() })
      const delivery = await waitFor(() => h.backend.deliveries.length, (n) => n === before + 2, 'Bob\'s turn').then(() => h.backend.deliveries.at(-1)!)
      assert.equal(delivery.botId, bob!.id)
      assert.ok(delivery.input.catchUp.includes(`"replyTo":{"postId":"${reply.id}","botId":"${alice!.id}","name":"Alice","excerpt":"first answer"}`), delivery.input.catchUp)
    } finally {
      await h.cleanup()
    }
  })

  it('refuses an unknown post, a post of another room, and a human post — nothing lands and nobody is reserved', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const other = await facade.rooms.create({ name: 'other', memberIds: [], replyMode: 'mentions' })
      await facade.rooms.post({ roomId: other.id, authorId: 'human', text: 'elsewhere', commandId: commandId() })
      const own = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '没人被叫', commandId: commandId() })
      const count = (await facade.posts.page(room.id)).length

      const post = (replyToPostId: string) => facade.rooms.post({ roomId: room.id, authorId: 'human', text: '讲讲', commandId: commandId(), replyToPostId })
      await assert.rejects(post('p_missing'), refuses('PostNotFound', /p_missing/))
      await assert.rejects(post((await facade.posts.page(other.id))[0]!.id), refuses('invalidRequest', /another room/))
      await assert.rejects(post(own.post.id), refuses('invalidRequest', /not a bot message/))

      assert.equal((await facade.posts.page(room.id)).length, count, 'no refused post landed')
      assert.equal(h.app().turns.pendingCount(), 0, 'nothing was reserved for a refused quote')
      assert.equal(h.backend.deliveries.length, 1, 'no turn ran')
    } finally {
      await h.cleanup()
    }
  })

  it('without replyToPostId nothing changes: no quote on the post, the audience is the @ alone', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      const result = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      assert.equal(result.post.replyTo, undefined)
      const delivery = await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'the turn').then(() => h.backend.deliveries[0]!)
      assert.equal(delivery.input.body.includes('quoted_post'), false)
    } finally {
      await h.cleanup()
    }
  })
})
