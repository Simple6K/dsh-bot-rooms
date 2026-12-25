/**
 * Wire contracts added by the final client review (C): the question answer is one entry per
 * question (bound = the question bound, no empty entry), a system post may carry the `notice`
 * that names its retry command, and `item.resend` names the event to re-owe.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CommandDtoSchema, UpdateBotCommandSchema } from '../../shared/protocol/commands.ts'
import { PostDtoSchema, TurnTriggerDtoSchema } from '../../shared/protocol/dto.ts'
import { TRIGGER_KINDS } from '../../shared/protocol/enums.ts'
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

test('#2: the turn-retry notices may carry the trigger post seq (a wire-only anchor); notices without it still parse and malformed ones are rejected', () => {
  const post = { id: 'p1', roomId: 'r1', seq: 5, author: { kind: 'system' }, kind: 'system', text: 'notice', createdAt: 1 }
  const handoff = PostDtoSchema.parse({ ...post, notice: { kind: 'handoff-incomplete', turnOpId: 'turn_1', triggerSeq: 3 } })
  assert.deepEqual(handoff.notice, { kind: 'handoff-incomplete', turnOpId: 'turn_1', triggerSeq: 3 })
  const failed = PostDtoSchema.parse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn_1', triggerSeq: 3 } })
  assert.deepEqual(failed.notice, { kind: 'turn-failed', turnOpId: 'turn_1', triggerSeq: 3 })
  // Posts / older hosts without the anchor keep parsing byte for byte.
  assert.deepEqual(PostDtoSchema.parse({ ...post, notice: { kind: 'handoff-incomplete', turnOpId: 'turn_1' } }).notice, { kind: 'handoff-incomplete', turnOpId: 'turn_1' })
  assert.deepEqual(PostDtoSchema.parse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn_1' } }).notice, { kind: 'turn-failed', turnOpId: 'turn_1' })
  assert.equal('triggerSeq' in (PostDtoSchema.parse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn_1' } }).notice as object), false)
  for (const triggerSeq of [0, -1, 1.5, '3', null]) {
    assert.equal(PostDtoSchema.safeParse({ ...post, notice: { kind: 'handoff-incomplete', turnOpId: 'turn_1', triggerSeq } }).success, false, `handoff triggerSeq ${String(triggerSeq)}`)
    assert.equal(PostDtoSchema.safeParse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn_1', triggerSeq } }).success, false, `failed triggerSeq ${String(triggerSeq)}`)
  }
})

test('design 009: the three receipt notices round-trip with their receipt; a turn-failed without one parses, a receipt-less cancelled / worker one does not', () => {
  const post = { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'system' }, kind: 'system', text: 'notice', createdAt: 1 }
  const receipt = { botName: 'Alice', targetName: 'Bob', state: 'notified' }
  const failed = PostDtoSchema.parse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn:p1:b1', receipt } })
  assert.deepEqual(failed.notice, { kind: 'turn-failed', turnOpId: 'turn:p1:b1', receipt })
  // A post-triggered failure post carries the button but no result line (its retry already lives on the trigger post).
  assert.deepEqual(PostDtoSchema.parse({ ...post, notice: { kind: 'turn-failed', turnOpId: 'turn:p1:b1' } }).notice, { kind: 'turn-failed', turnOpId: 'turn:p1:b1' })
  const cancelled = PostDtoSchema.parse({ ...post, notice: { kind: 'turn-cancelled', turnOpId: 'turn:p1:b1', receipt: { botName: '', state: 'declined' } } })
  assert.deepEqual(cancelled.notice, { kind: 'turn-cancelled', turnOpId: 'turn:p1:b1', receipt: { botName: '', state: 'declined' } })
  const worker = PostDtoSchema.parse({ ...post, dispatchId: 'disp_1', turnOpId: 'turn:dispatch:disp_1', notice: { kind: 'worker-failed', dispatchId: 'disp_1', receipt: { botName: 'Ada', state: 'failed', detail: 'GlobalTurnQueueFull' } } })
  assert.deepEqual(worker.notice, { kind: 'worker-failed', dispatchId: 'disp_1', receipt: { botName: 'Ada', state: 'failed', detail: 'GlobalTurnQueueFull' } })
  for (const bad of [
    { kind: 'turn-cancelled', turnOpId: 'turn:p1:b1' }, { kind: 'worker-failed', dispatchId: 'disp_1' },
    { kind: 'worker-failed', receipt }, { kind: 'turn-failed', turnOpId: 'turn:p1:b1', receipt: { botName: 'Alice', state: 'existing' } },
    { kind: 'turn-failed', turnOpId: 'turn:p1:b1', receipt: { state: 'notified' } },
  ]) {
    assert.equal(PostDtoSchema.safeParse({ ...post, notice: bad }).success, false, JSON.stringify(bad))
  }
})

test('design 009: the two receipt trigger kinds are on the wire with their frozen facts; the four older kinds parse as before', () => {
  assert.deepEqual([...TRIGGER_KINDS], ['post', 'handoff', 'handoff_result', 'wake', 'handoff_failed', 'worker_failed'])
  const handoffFailed = { kind: 'handoff_failed', roomId: 'r1', mailId: 'turn:p1:alice:bob', targetName: 'Bob', outcome: 'cancelled', error: 'cancelled by user', attempts: 1, settledAt: 1_700 }
  assert.deepEqual(TurnTriggerDtoSchema.parse(handoffFailed), handoffFailed)
  const workerFailed = { kind: 'worker_failed', roomId: 'r1', dispatchId: 'disp_1', outcome: 'unknown' }
  assert.deepEqual(TurnTriggerDtoSchema.parse(workerFailed), workerFailed)
  assert.deepEqual(TurnTriggerDtoSchema.parse({ ...workerFailed, cardPostId: 'p_1' }), { ...workerFailed, cardPostId: 'p_1' })
  assert.deepEqual(TurnTriggerDtoSchema.parse({ kind: 'wake', roomId: 'r1', eventId: 'e1' }), { kind: 'wake', roomId: 'r1', eventId: 'e1' })
  for (const bad of [
    { ...handoffFailed, outcome: 'unknown' }, { ...handoffFailed, attempts: -1 }, { ...handoffFailed, settledAt: 1.5 },
    { kind: 'handoff_failed', roomId: 'r1', mailId: 'm1' }, { ...workerFailed, outcome: 'failed:1' }, { kind: 'receipt', roomId: 'r1' },
  ]) {
    assert.equal(TurnTriggerDtoSchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
})
