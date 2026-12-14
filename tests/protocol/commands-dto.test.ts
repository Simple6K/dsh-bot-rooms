/**
 * Inbound command envelope and outbound DTO schemas (design 2.3: every boundary validates with zod).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandDtoSchema, CommandResponseSchema } from '../../shared/protocol/commands.ts'
import { BotDtoSchema, CardDtoSchema, PostDtoSchema, RoomDtoSchema, StateDtoSchema } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'

const commandId = 'cmd-0123456789'

test('a post command validates and keeps its payload', () => {
  const parsed = CommandDtoSchema.parse({ commandId, type: 'room.post', roomId: 'r1', text: 'hello' })
  assert.deepEqual(parsed, { commandId, type: 'room.post', roomId: 'r1', text: 'hello' })
})

test('a post command carries the post it quotes (「引用」), and only as a non-empty id', () => {
  const quoted = CommandDtoSchema.parse({ commandId, type: 'room.post', roomId: 'r1', text: 'hello', replyToPostId: 'p_7' })
  assert.equal(quoted.type === 'room.post' ? quoted.replyToPostId : undefined, 'p_7')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.post', roomId: 'r1', text: 'hello', replyToPostId: '' }).success, false)
})

test('a post DTO carries its quote snapshot; a post without one has no replyTo key', () => {
  const post = { id: 'p_9', roomId: 'r1', seq: 9, author: { kind: 'human' }, kind: 'message', text: 'hello', createdAt: 0 }
  const replyTo = { postId: 'p_7', botId: 'b_1', name: 'Ada', excerpt: 'first answer' }
  assert.deepEqual(PostDtoSchema.parse({ ...post, replyTo }).replyTo, replyTo)
  assert.equal('replyTo' in PostDtoSchema.parse(post), false)
  assert.equal(PostDtoSchema.safeParse({ ...post, replyTo: { postId: 'p_7' } }).success, false)
})

test('post text over the 16k limit is rejected before it reaches the executor', () => {
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.post', roomId: 'r1', text: 'x'.repeat(LIMITS.postTextMax + 1) }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.post', roomId: 'r1', text: 'x'.repeat(LIMITS.postTextMax) }).success, true)
})

test('every command needs a usable commandId and a known type', () => {
  assert.equal(CommandDtoSchema.safeParse({ commandId: 'short', type: 'room.markRead', roomId: 'r1' }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.explode' }).success, false)
})

test('room.create applies the mention-mode default but never picks a designated bot implicitly', () => {
  const parsed = CommandDtoSchema.parse({ commandId, type: 'room.create', name: 'r' })
  assert.deepEqual(parsed, { commandId, type: 'room.create', name: 'r', memberIds: [], replyMode: 'mentions' })
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.setReplyMode', roomId: 'r1', mode: 'everyone' }).success, false)
})

test('room.remove / bot.remove (design 002) take exactly one non-empty id', () => {
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'room.remove', roomId: 'r1' }), { commandId, type: 'room.remove', roomId: 'r1' })
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'bot.remove', botId: 'b1' }), { commandId, type: 'bot.remove', botId: 'b1' })
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.remove', roomId: '' }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.remove', botId: 'b1' }).success, false, 'room.remove names a room')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'bot.remove' }).success, false)
  // `room.remove` and `room.removeMember` are two commands, never confused by the discriminator.
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'room.removeMember', roomId: 'r1', botId: 'b1' }).success, true)
})

test('approval.decide accepts only allow / reject', () => {
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'approval.decide', callId: 'c1', decision: 'allow', alwaysAllow: true }).success, true)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'approval.decide', callId: 'c1', decision: 'maybe' }).success, false)
})

test('CommandResponse carries the commandId back for the client dedup table', () => {
  const parsed = CommandResponseSchema.parse({ ok: true, commandId, result: { type: 'void' } })
  assert.equal(parsed.commandId, commandId)
})

test('DTO schemas accept a minimal state and reject malformed records', () => {
  const bot = { id: 'b1', name: 'Ada', avatarColor: '#123456', homeDir: '/data/dsh-bot-rooms/bots/b1/', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false }
  assert.equal(BotDtoSchema.safeParse(bot).success, true)
  assert.equal(BotDtoSchema.safeParse({ ...bot, agent: { kind: 'other' } }).success, false)

  const room = { id: 'r1', name: 'room', memberIds: ['b1'], replyMode: 'bot', designatedBotId: 'b1' }
  assert.equal(RoomDtoSchema.safeParse(room).success, true)
  assert.equal(RoomDtoSchema.safeParse({ ...room, replyMode: 'bot' }).success, true, 'designatedBotId is optional at the wire level; I10 is enforced by the Facade')

  const post = { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'human' }, kind: 'message', text: 'hi', createdAt: 1 }
  assert.equal(PostDtoSchema.safeParse(post).success, true)
  assert.equal(PostDtoSchema.safeParse({ ...post, seq: 0 }).success, false, 'seq is positive (I1)')
  assert.equal(CardDtoSchema.safeParse({ type: 'approval', state: 'pending', toolName: 'bash' }).success, true)
  assert.equal(CardDtoSchema.safeParse({ type: 'approval', state: 'open', toolName: 'bash' }).success, false, 'card states are per type')

  const state = { epoch: 'e', atSeq: 0, bots: [bot], rooms: [], posts: [], items: [], turns: [] }
  assert.equal(StateDtoSchema.safeParse(state).success, true)
  assert.equal(StateDtoSchema.safeParse({ ...state, atSeq: -1 }).success, false)
})
