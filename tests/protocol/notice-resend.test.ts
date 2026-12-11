/**
 * Wire contracts added by the final client review (C): the question answer is one entry per
 * question (bound = the question bound, no empty entry), a system post may carry the `notice`
 * that names its retry command, and `item.resend` names the event to re-owe.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandDtoSchema, UpdateBotCommandSchema } from '../../shared/protocol/commands.ts'
import { PostDtoSchema } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'

const commandId = 'cmd-0123456789'

test('item.answer takes one non-empty entry per question: 5 pass (the question bound), 6 or an empty entry are rejected', () => {
  const answers = (count: number): string[] => Array.from({ length: count }, (_, index) => `Q → ${String(index)}`)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: answers(LIMITS.askQuestionsMax) }).success, true)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: answers(LIMITS.askQuestionsMax + 1) }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['dev', ''] }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: [] }).success, false)
})

test('item.resend names the item and the event; both are required', () => {
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.resend', itemId: 'i1', eventId: 'evt_1' }), { commandId, type: 'item.resend', itemId: 'i1', eventId: 'evt_1' })
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.resend', itemId: 'i1' }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.resend', eventId: 'evt_1' }).success, false)
})

test('bot.update may rebind the backend (dsh-agent, or cli-acp with a command); a command-less cli-acp is rejected', () => {
  assert.deepEqual(UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent: { kind: 'cli-acp', command: 'claude', args: ['--acp'] } } }).patch, { agent: { kind: 'cli-acp', command: 'claude', args: ['--acp'] } })
  assert.deepEqual(UpdateBotCommandSchema.parse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent: { kind: 'dsh-agent' } } }).patch, { agent: { kind: 'dsh-agent' } })
  assert.equal(UpdateBotCommandSchema.safeParse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent: { kind: 'cli-acp', command: '' } } }).success, false)
  assert.equal(UpdateBotCommandSchema.safeParse({ commandId, type: 'bot.update', botId: 'b1', patch: { agent: { kind: 'other' } } }).success, false)
})

test('a system post may carry the notice that names its retry command; the two kinds carry exactly their ids', () => {
  const post = { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'system' }, kind: 'system', text: 'notice', createdAt: 1 }
  assert.equal(PostDtoSchema.safeParse(post).success, true, 'posts written before the notice existed still parse')
  const handoff = PostDtoSchema.parse({ ...post, notice: { kind: 'handoff-incomplete', turnOpId: 'turn_1' } })
  assert.deepEqual(handoff.notice, { kind: 'handoff-incomplete', turnOpId: 'turn_1' })
  const mail = PostDtoSchema.parse({ ...post, notice: { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' } })
  assert.deepEqual(mail.notice, { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' })
  assert.equal(PostDtoSchema.safeParse({ ...post, notice: { kind: 'handoff-incomplete' } }).success, false)
  assert.equal(PostDtoSchema.safeParse({ ...post, notice: { kind: 'mail-failed', itemId: 'i1' } }).success, false)
  assert.equal(PostDtoSchema.safeParse({ ...post, notice: { kind: 'anything', turnOpId: 'turn_1' } }).success, false)
})
