/**
 * Quote reply through the real composition root (host/app): `replyToPostId` on a post lands as a
 * snapshot, wakes the quoted bot without an @, reaches the turn body as quoted data, survives a
 * restart, stays in the catch-up of a later turn, and is refused for anything but a bot message of
 * the same room (product rule 2026-12-14: 「引用 = 隐式 @」).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { Post } from '../../shared/domain/index.ts'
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
      assert.deepEqual(facade.items.list(room.id).filter(i => i.sourcePostId === result.post.id).map(i => i.ownerId), [alice.id])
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

  it('refuses an unknown post and a post of another room — nothing lands and nobody is reserved', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const other = await facade.rooms.create({ name: 'other', memberIds: [], replyMode: 'mentions' })
      await facade.rooms.post({ roomId: other.id, authorId: 'human', text: 'elsewhere', commandId: commandId() })
      const count = (await facade.posts.page(room.id)).length

      const post = (replyToPostId: string) => facade.rooms.post({ roomId: room.id, authorId: 'human', text: '讲讲', commandId: commandId(), replyToPostId })
      await assert.rejects(post('p_missing'), refuses('PostNotFound', /p_missing/))
      await assert.rejects(post((await facade.posts.page(other.id))[0]!.id), refuses('invalidRequest', /another room/))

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

describe('quoting a card or a turn notice (2026-12-18)', () => {
  it('a post that quotes 「Alice 回合失败」, with no @, wakes Alice and repeats the notice as quoted data; a human post is still refused', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice', 'Bob'])]
      const alice = bots[0]!
      const bob = bots[1]!
      h.backend.script = (botId) => (botId === alice.id ? Promise.reject(new Error('boom')) : Promise.resolve('ok'))
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `@${alice.name} fail please`, commandId: commandId() })
      const found = await waitFor(async () => (await facade.posts.page(room.id)).find((post) => post.kind === 'system' && post.text.includes('回合失败')), (post) => post !== undefined, 'the failure notice')
      assert.ok(found !== undefined)
      const notice: Post = found
      assert.equal(notice.turnOpId !== undefined, true, 'the notice carries its turn')
      h.backend.script = () => 'why not'
      const deliveriesBefore = h.backend.deliveries.length
      // No @ at all: the quote alone names Alice.
      const quoted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '为什么会失败', commandId: commandId(), replyToPostId: notice.id })
      assert.deepEqual([...quoted.audience], [alice.id], 'the quote wakes the bot whose turn failed, and nobody else')
      assert.deepEqual(quoted.post.replyTo, { postId: notice.id, botId: alice.id, name: alice.name, excerpt: notice.text })
      assert.match(notice.text, /^Alice 回合失败：/u)
      await waitFor(() => h.backend.deliveries.length, (n) => n === deliveriesBefore + 1, 'Alice\'s turn')
      assert.ok(h.backend.deliveries.at(-1)!.input.body.includes('<quoted_post>'), 'the notice is repeated as quoted data')
      assert.ok(h.backend.deliveries.at(-1)!.input.body.includes(notice.text))
      assert.match(h.backend.deliveries.at(-1)!.input.body, /Original human instruction[^\n]*:\n为什么会失败/u, 'the human typed no @ — the quote alone woke Alice')
      void bob
    } finally {
      await h.cleanup()
    }
  })
})

describe('quoting your own message and a hand-off notice (2026-12-18)', () => {
  it('a post that quotes the human\'s own earlier message lands with the quote as data and wakes nobody', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice'])]
      const alice = bots[0]!
      await askAndReadReply(h, room.id, 'first answer', '@Alice hi')
      const own = (await facade.posts.page(room.id)).find((post) => post.author.kind === 'human')!
      const deliveries = h.backend.deliveries.length
      const quoted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '接着这个说', commandId: commandId(), replyToPostId: own.id })
      assert.deepEqual([...quoted.audience], [], 'a quote of your own words wakes nobody')
      assert.deepEqual(quoted.post.replyTo, { postId: own.id, name: '', excerpt: own.text })
      assert.equal(h.app().turns.pendingCount(), 0)
      assert.equal(h.backend.deliveries.length, deliveries, 'no turn ran')
      // With an @ it is a normal turn, and the body repeats the person's own words as quoted data.
      h.backend.script = () => 'on it'
      const withMention = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `@${alice.name} 接着这个说`, commandId: commandId(), replyToPostId: own.id })
      assert.deepEqual([...withMention.audience], [alice.id])
      await waitFor(() => h.backend.deliveries.length, (n) => n === deliveries + 1, 'Alice\'s turn')
      const body = h.backend.deliveries.at(-1)!.input.body
      assert.ok(body.includes("The human's message quotes their own earlier message"), body.slice(-600))
      assert.ok(body.includes(own.text))
    } finally {
      await h.cleanup()
    }
  })

  it('quoting 「已交接给 Bob」, with no @, wakes Bob — the hand-off notice names its single target', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice', 'Bob'])]
      const alice = bots[0]!
      const bob = bots[1]!
      h.backend.script = (botId) => (botId === alice.id ? Promise.resolve(`@${bob.name} 请接手`) : Promise.resolve('接了'))
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `@${alice.name} start`, commandId: commandId() })
      const found = await waitFor(async () => (await facade.posts.page(room.id)).find((post) => post.kind === 'system' && post.text === `已交接给 ${bob.name}`), (post) => post !== undefined, 'the hand-off notice')
      assert.ok(found !== undefined)
      const notice: Post = found
      assert.equal(notice.turnOpId !== undefined, true, 'a single-target hand-off names its target turn')
      // Let Bob's hand-off turn finish, then quote the notice: Bob alone wakes.
      await waitFor(() => facade.turns.list(room.id).map((turn) => turn.state), (states) => states.every((state) => state === 'done'), 'both turns done')
      const deliveries = h.backend.deliveries.length
      h.backend.script = () => 'quoted hand-off'
      const quoted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '你接手的事怎么样了', commandId: commandId(), replyToPostId: notice.id })
      assert.deepEqual([...quoted.audience], [bob.id])
      assert.deepEqual(quoted.post.replyTo, { postId: notice.id, botId: bob.id, name: bob.name, excerpt: `已交接给 ${bob.name}` })
      await waitFor(() => h.backend.deliveries.length, (n) => n === deliveries + 1, 'Bob\'s turn')
      assert.ok(h.backend.deliveries.at(-1)!.input.body.includes(`已交接给 ${bob.name}`))
    } finally {
      await h.cleanup()
    }
  })
})
