/**
 * Hand-off rules (I5; design 4.1 handoff-eval "只唤：活跃、∉ handedTo、未暂停、depth < 3"),
 * ids (I3, 4.1 step 2; the bounded mail id of `DECISIONS.md` O), card transitions (4.5) and the enum boundary (2.3 / I15).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { assertSafeKey, turnKey, TurnRecordSchema } from '../../host/storage/records.ts'
import * as domain from '../../shared/domain/index.ts'
import {
  cardTransition, dispatchStateFromDto, dispatchStateToDto, handoffTargets, itemStatusFromDto, itemStatusToDto, mailId,
  operationIdFor, replyModeFromDto, replyModeToDto, turnStateFromDto, turnStateToDto
} from '../../shared/domain/index.ts'
import type { Card, MemberInfo } from '../../shared/domain/index.ts'
import { createHarness } from '../storage/helpers/harness.ts'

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

test('the cap is the configured one (handoffs.depthMax, DECISIONS O): the second parameter moves it, the default stays LIMITS', () => {
  const input = { reply: '@Ada take the API part', speakerBotId: 'bob', members: MEMBERS, handedTo: [] }
  assert.deepEqual(handoffTargets({ ...input, depth: LIMITS.handoffDepthMax - 1 }), [{ botId: 'ada', start: 0 }], 'one under the default wakes')
  assert.deepEqual(handoffTargets({ ...input, depth: LIMITS.handoffDepthMax }), [], 'the default itself is the LIMITS value')
  assert.deepEqual(handoffTargets({ ...input, depth: 3 }, 5), [{ botId: 'ada', start: 0 }], 'depth 3 is not capped under 5')
  assert.deepEqual(handoffTargets({ ...input, depth: 4 }, 5), [{ botId: 'ada', start: 0 }], 'depth 4 is the last to wake under 5')
  assert.deepEqual(handoffTargets({ ...input, depth: 5 }, 5), [], 'depth 5 wakes nobody under 5')
  // The function stays pure: the same call answers the same again.
  assert.deepEqual(handoffTargets({ ...input, depth: 3 }), [])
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

/** `host/ids.ts` `newId`: `<prefix>_<12 hex>`. */
const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(12, '0')}`
const ROOM = 'room_000000000001'
const POST_TURN = operationIdFor({ kind: 'post', roomId: ROOM, postId: id('p', 1) }, id('bot', 1))

/** One hop of a relay chain: the mail the current turn sends, the target's turn id and a receipt id of that target (design 009 N1). */
function hop(srcTurnOpId: string, n: number): { readonly mailId: string; readonly turnOpId: string; readonly receiptOpId: string } {
  const mailId = domain.mailId(srcTurnOpId, id('bot', n))
  const trigger = { kind: 'handoff' as const, roomId: ROOM, mailId, fromPostId: id('p', n) }
  return {
    mailId,
    turnOpId: operationIdFor(trigger),
    receiptOpId: operationIdFor({ kind: 'handoff_failed', roomId: ROOM, mailId, targetName: 'T', outcome: 'failed', error: 'boom', attempts: 3, settledAt: 1_767_000_000_000 }),
  }
}

const relay = (hops: number): ReturnType<typeof hop>[] => {
  const out: ReturnType<typeof hop>[] = []
  let src = POST_TURN
  for (let n = 2; n < hops + 2; n += 1) {
    const current = hop(src, n)
    out.push(current)
    src = current.turnOpId
  }
  return out
}

test('mail id is bounded (DECISIONS O): a 30-hop chain keeps every mail id ≤ LIMITS.mailIdMax and every operation id ≤ 150 code units', () => {
  const chain = relay(30)
  for (const [index, step] of chain.entries()) {
    assert.ok(step.mailId.length <= LIMITS.mailIdMax, `hop ${String(index + 1)}: mail id ${String(step.mailId.length)} > ${String(LIMITS.mailIdMax)}`)
    assert.ok(step.turnOpId.length <= 150, `hop ${String(index + 1)}: turn id ${String(step.turnOpId.length)} > 150`)
    assert.ok(step.receiptOpId.length <= 150, `hop ${String(index + 1)}: receipt id ${String(step.receiptOpId.length)} > 150`)
    // The storage key: `:` → `__`, one file per record; well under the 255-byte file-name limit.
    const file = `${turnKey(step.receiptOpId)}.json`
    assert.ok(file.length <= 255, `hop ${String(index + 1)}: file name ${String(file.length)} bytes`)
    assert.equal(assertSafeKey('turns', turnKey(step.receiptOpId)), turnKey(step.receiptOpId))
  }
})

test('short chains keep the readable nested id: one and two hops are `<srcTurnOpId>:<toBotId>` as before, the third is hashed', () => {
  const [first, second, third] = relay(3)
  assert.equal(first!.mailId, `${POST_TURN}:${id('bot', 2)}`)
  assert.equal(second!.mailId, `${first!.turnOpId}:${id('bot', 3)}`)
  assert.ok(second!.mailId.length <= LIMITS.mailIdMax, 'the second hop still fits, so it is not hashed')
  assert.match(third!.mailId, /^[0-9a-f]{16}:bot_/u)
  assert.equal(third!.mailId, `${domain.hash16(second!.turnOpId)}:${id('bot', 4)}`)
  // A source exactly at the bound is kept readable; one code unit past it is hashed.
  const fits = 'x'.repeat(LIMITS.mailIdMax - 1 - id('bot', 9).length)
  assert.equal(domain.mailId(fits, id('bot', 9)), `${fits}:${id('bot', 9)}`)
  assert.match(domain.mailId(`${fits}x`, id('bot', 9)), /^[0-9a-f]{16}:bot_/u)
})

test('the same source id always hashes to the same mail id (I3 across restarts); a different source gets a different one', () => {
  const long = relay(2)[1]!.turnOpId
  assert.equal(domain.mailId(long, id('bot', 3)), domain.mailId(long, id('bot', 3)))
  assert.equal(domain.hash16(long), domain.hash16(long))
  assert.notEqual(domain.hash16(long), domain.hash16(`${long}x`))
  // Pinned so an algorithm change cannot silently rename every stored mail (the records keyed by the old ids would be orphaned).
  assert.equal(domain.hash16('turn:mail:turn:p_000000000001:bot_000000000001:bot_000000000001:bot_000000000002'), '728a49c86782a8a8')
  assert.match(domain.hash16(''), /^[0-9a-f]{16}$/u)
})

test('a 30-hop turn key round-trips through storage (the key passes assertSafeKey and the record reads back)', async () => {
  const h = await createHarness()
  try {
    const storage = await h.open()
    const last = relay(30).at(-1)!
    const record = TurnRecordSchema.parse({
      operationId: last.turnOpId, roomId: ROOM, botId: id('bot', 31), trigger: { kind: 'handoff', roomId: ROOM, mailId: last.mailId, fromPostId: id('p', 31) },
      state: 'reserved', attempts: 0, contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 30, createdAt: 1, updatedAt: 1,
    })
    await storage.turns.create(turnKey(last.turnOpId), record)
    assert.deepEqual(storage.turns.get(turnKey(last.turnOpId)), record)
    const restarted = await h.restart()
    assert.deepEqual(restarted.turns.get(turnKey(last.turnOpId)), record, 'the same key after a restart')
  } finally {
    await h.cleanup()
  }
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
