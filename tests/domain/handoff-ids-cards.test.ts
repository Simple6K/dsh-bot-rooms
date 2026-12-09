/**
 * Hand-off rules (I5; design 4.1 handoff-eval "只唤：活跃、∉ handedTo、未暂停、depth < 3"),
 * ids (I3, 4.1 step 2), card transitions (4.5) and the enum boundary (2.3 / I15).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cardTransition, dispatchStateFromDto, dispatchStateToDto, handoffTargets, itemStatusFromDto, itemStatusToDto, mailId,
  operationIdFor, replyModeFromDto, replyModeToDto, turnStateFromDto, turnStateToDto
} from '../../shared/domain/index.ts'
import type { Card, MemberInfo } from '../../shared/domain/index.ts'

const member = (id: string, name: string, paused = false): MemberInfo => ({ id, name, paused })
const MEMBERS = [member('bob', 'Bob'), member('ada', 'Ada'), member('sid', 'Sid', true), member('ned', 'Ned')]
const targets = (overrides: Partial<Parameters<typeof handoffTargets>[0]> = {}) =>
  handoffTargets({ reply: '@Ada take the API part', speakerBotId: 'bob', members: MEMBERS, handedTo: [], depth: 1, ...overrides }).map(({ botId }) => botId)

test('a reply naming members wakes exactly those, each once, with the first @ as its start', () => {
  const result = handoffTargets({ reply: 'I asked @Ada, and @Sid too, @Ada again', speakerBotId: 'bob', members: MEMBERS, handedTo: [], depth: 0 })
  assert.deepEqual(result, [{ botId: 'ada', start: 8 }])
})

test('the speaker never wakes itself; a bot already handed to is skipped (I5: handedTo only grows)', () => {
  assert.deepEqual(targets({ reply: '@Bob and @Ada' }), ['ada'])
  assert.deepEqual(targets({ handedTo: ['ada'] }), [])
  assert.deepEqual(targets({ reply: '@Ada and @Ned', handedTo: ['ada'] }), ['ned'])
})

test('paused bots are never handed to; a bot outside the room is not a target', () => {
  assert.deepEqual(targets({ reply: '@Sid @Ada' }), ['ada'])
  assert.deepEqual(targets({ reply: '@Gone @Ada', members: [member('bob', 'Bob'), member('ada', 'Ada')] }), ['ada'])
})

test('the chain stops at depth 3: nothing is handed on, whatever the reply says', () => {
  assert.deepEqual(targets({ depth: 2 }), ['ada'])
  assert.deepEqual(targets({ depth: 3 }), [])
  assert.deepEqual(targets({ depth: 9 }), [])
})

test('code and quoted history in a reply hand nothing off', () => {
  assert.deepEqual(targets({ reply: '```\n@Ada\n```' }), [])
  assert.deepEqual(targets({ reply: 'they wrote "@Ada should do it"' }), [])
  assert.deepEqual(targets({ reply: '<quoted_room_history>\n@Ada\n</quoted_room_history>\nI did it.' }), [])
})

test('mail id and operation ids are derived, deterministic, and per bot where one post wakes several', () => {
  assert.equal(mailId('turn:p1:b1', 'b2'), 'turn:p1:b1:b2')
  assert.equal(mailId('turn:p1:b1', 'b2'), mailId('turn:p1:b1', 'b2'))
  assert.equal(operationIdFor({ kind: 'post', roomId: 'r1', postId: 'p1' }, 'ada'), 'turn:p1:ada')
  assert.equal(operationIdFor({ kind: 'post', roomId: 'r1', postId: 'p1' }, 'bob'), 'turn:p1:bob')
  assert.equal(operationIdFor({ kind: 'handoff', roomId: 'r1', mailId: 'm1', fromPostId: 'p1' }), 'turn:mail:m1')
  assert.equal(operationIdFor({ kind: 'handoff_result', roomId: 'r1', mailId: 'm1' }), 'turn:mail:m1')
  assert.equal(operationIdFor({ kind: 'wake', roomId: 'r1', eventId: 'e1' }, 'ada'), 'turn:wake:e1:ada')
  assert.throws(() => operationIdFor({ kind: 'post', roomId: 'r1', postId: 'p1' }), /needs its botId/u)
  assert.throws(() => operationIdFor({ kind: 'wake', roomId: 'r1', eventId: 'e1' }), /needs its botId/u)
})

const approval: Card = { type: 'approval', state: 'pending', toolName: 'bash' }
const question: Card = { type: 'question', state: 'open', title: 'Q', questions: [{ prompt: 'A?', options: ['a', 'b'] }] }
const worker: Card = { type: 'worker', state: 'running', task: 't', steps: [{ at: 1, text: 'clone', state: 'done' }] }
const invalid = { ok: false, code: 'InvalidCardTransition' as const }

test('approval: pending → allowed | rejected | cancelled | unavailable, with a decision; terminal states never move', () => {
  for (const state of ['allowed', 'rejected', 'cancelled', 'unavailable'] as const) {
    assert.deepEqual(cardTransition(approval, { state, decision: 'reject' }), { ok: true }, state)
    assert.deepEqual(cardTransition({ ...approval, state }, { state: 'pending' }), invalid, `${state} → pending`)
    assert.deepEqual(cardTransition({ ...approval, state }, { decision: 'allow' }), invalid, `${state}: decision after terminal`)
  }
  assert.deepEqual(cardTransition(approval, { state: 'open' }), invalid)
  assert.deepEqual(cardTransition(approval, { type: 'question' }), invalid)
  assert.deepEqual(cardTransition(approval, { answer: ['x'] } as Partial<Card>), invalid)
  assert.deepEqual(cardTransition(approval, {}), { ok: true })
})

test('question: open → answered | expired | cancelled, with the answer', () => {
  for (const state of ['answered', 'expired', 'cancelled'] as const) {
    assert.deepEqual(cardTransition(question, { state, answer: ['a'] }), { ok: true }, state)
  }
  assert.deepEqual(cardTransition(question, { state: 'answered', answer: ['a'] }), { ok: true })
  assert.deepEqual(cardTransition({ ...question, state: 'cancelled' }, { state: 'open' }), invalid)
  assert.deepEqual(cardTransition(question, { state: 'allowed' }), invalid)
})

test('worker: running → done | failed | terminated | unknown; steps only grow and only the latest may change', () => {
  for (const state of ['done', 'failed', 'terminated', 'unknown'] as const) {
    assert.deepEqual(cardTransition(worker, { state }), { ok: true }, state)
  }
  assert.deepEqual(cardTransition(worker, { steps: [{ at: 1, text: 'clone', state: 'done' }, { at: 2, text: 'build', state: 'running' }] }), { ok: true })
  assert.deepEqual(cardTransition(worker, { steps: [{ at: 1, text: 'clone', state: 'failed' }, { at: 2, text: 'build' }] }), { ok: true })
  // Earlier steps are history: not editable, not removable.
  assert.deepEqual(cardTransition(worker, { steps: [{ at: 2, text: 'build' }] }), invalid)
  assert.deepEqual(cardTransition(worker, { steps: [] }), invalid)
  assert.deepEqual(cardTransition(
    { ...worker, steps: [{ at: 1, text: 'clone', state: 'done' }, { at: 2, text: 'build', state: 'running' }] },
    { steps: [{ at: 1, text: 'clone', state: 'failed' }, { at: 2, text: 'build', state: 'done' }] }
  ), invalid)
  assert.deepEqual(cardTransition({ ...worker, state: 'failed' }, { steps: [{ at: 3, text: 'late' }] }), invalid)
})

test('every enum crosses the boundary explicitly; an unknown wire value throws instead of passing through', () => {
  for (const status of ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const) {
    assert.equal(itemStatusFromDto(itemStatusToDto(status)), status)
  }
  for (const state of ['reserved', 'delivered', 'done', 'failed', 'cancelled', 'unknown'] as const) {
    assert.equal(turnStateFromDto(turnStateToDto(state)), state)
  }
  for (const mode of ['mentions', 'bot', 'all'] as const) {
    assert.equal(replyModeFromDto(replyModeToDto(mode)), mode)
  }
  for (const state of ['running', 'succeeded', 'failed', 'unknown'] as const) {
    assert.equal(dispatchStateFromDto(dispatchStateToDto(state)), state)
  }
  for (const bad of ['archived', undefined, 3, null]) {
    assert.throws(() => itemStatusFromDto(bad), /item status: unknown value/u)
    assert.throws(() => turnStateFromDto(bad), /turn state: unknown value/u)
    assert.throws(() => replyModeFromDto(bad), /reply mode: unknown value/u)
  }
})
