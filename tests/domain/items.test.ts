/**
 * Work items: six statuses and who may move them (I6 / I7; Orca bot-items-tables.ts:165-336),
 * close guard (Orca bot-item-close-guard.ts:191-218), ask shape (Orca BotItemAskSchema), mail
 * owed / sent (design 4.1 工单唤醒链, F26 / F32), worker_done outcome (Orca legacy validation).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  closeGuard, isOpenItem, itemTransition, nextMailAttempt, owedMail, quickReplyText, askText, validateAsk, validateWorkerDone
} from '../../shared/domain/index.ts'
import { ITEM_STATUSES } from '../../shared/domain/index.ts'
import type { BotItem, ItemQuestion } from '../../shared/domain/index.ts'

const item = (fields: Partial<BotItem> = {}): BotItem => ({
  id: 'i1', roomId: 'r1', ownerId: 'b1', title: 't', status: 'working', titleSource: 'first-line', links: [], ask: undefined, version: 1, ...fields
})
const OPEN = ['planned', 'working', 'waiting', 'needs_you'] as const
const CLOSED = ['done', 'canceled'] as const
const ok = { ok: true as const }

test('four statuses are open, two are closed', () => {
  for (const status of OPEN) assert.equal(isOpenItem(status), true, status)
  for (const status of CLOSED) assert.equal(isOpenItem(status), false, status)
  assert.equal(ITEM_STATUSES.length, 6)
})

test('a human may move an item anywhere', () => {
  for (const from of ITEM_STATUSES) {
    for (const to of ITEM_STATUSES) {
      assert.deepEqual(itemTransition(from, to, { kind: 'human' }), ok, `${from} → ${to}`)
    }
  }
  assert.deepEqual(itemTransition('done', 'working', { kind: 'system' }), ok)
})

test('the owner bot moves freely among open statuses and may close its own item', () => {
  for (const from of OPEN) {
    for (const to of ITEM_STATUSES) {
      assert.deepEqual(itemTransition(from, to, { kind: 'bot', botId: 'b1' }, item()), ok, `${from} → ${to}`)
    }
  }
})

test('a bot that does not own the item never moves it', () => {
  for (const from of ITEM_STATUSES) {
    for (const to of ITEM_STATUSES) {
      assert.deepEqual(itemTransition(from, to, { kind: 'bot', botId: 'b2' }, item()), { ok: false, code: 'NotOwner' }, `${from} → ${to}`)
    }
  }
  // Without the item at hand the owner cannot be checked either.
  assert.deepEqual(itemTransition('working', 'done', { kind: 'bot', botId: 'b1' }), { ok: false, code: 'NotOwner' })
})

test('an illegal jump out of a closed item is refused: a bot reopens only to planned or working', () => {
  const done = item({ status: 'done', closedBy: { kind: 'bot', botId: 'b1' } })
  assert.deepEqual(itemTransition('done', 'planned', { kind: 'bot', botId: 'b1' }, done), ok)
  assert.deepEqual(itemTransition('done', 'working', { kind: 'bot', botId: 'b1' }, done), ok)
  for (const to of ['waiting', 'needs_you', 'done', 'canceled'] as const) {
    assert.deepEqual(itemTransition('done', to, { kind: 'bot', botId: 'b1' }, done), { ok: false, code: 'ItemClosed' }, `done → ${to}`)
    assert.deepEqual(itemTransition('canceled', to, { kind: 'bot', botId: 'b1' }, item({ status: 'canceled', closedBy: { kind: 'human' } })), { ok: false, code: 'ItemClosed' }, `canceled → ${to}`)
  }
})

test('a bot may not reopen what its human canceled, but may reopen what it canceled itself (Orca requireOwnerWrite)', () => {
  const canceledByHuman = item({ status: 'canceled', closedBy: { kind: 'human' } })
  const canceledByBot = item({ status: 'canceled', closedBy: { kind: 'bot', botId: 'b1' } })
  assert.deepEqual(itemTransition('canceled', 'planned', { kind: 'bot', botId: 'b1' }, canceledByHuman), { ok: false, code: 'ItemClosed' })
  assert.deepEqual(itemTransition('canceled', 'working', { kind: 'bot', botId: 'b1' }, canceledByHuman), { ok: false, code: 'ItemClosed' })
  assert.deepEqual(itemTransition('canceled', 'planned', { kind: 'bot', botId: 'b1' }, canceledByBot), ok)
  // The human can always reopen.
  assert.deepEqual(itemTransition('canceled', 'working', { kind: 'human' }, canceledByHuman), ok)
})

test('an unknown target status is an invalid transition', () => {
  assert.deepEqual(itemTransition('working', 'archived' as 'done', { kind: 'human' }), { ok: false, code: 'InvalidTransition' })
})

test('close guard: a live or unknown worker blocks closing; a finished or failed one does not', () => {
  const working = { workers: [{ dispatchId: 'd1', state: 'working' as const }] }
  assert.deepEqual(closeGuard(item(), working), { ok: false, code: 'ItemHasOpenWork', blockers: ['dispatch:d1 (working)'] })
  assert.deepEqual(closeGuard(item(), { workers: [{ dispatchId: 'd2', state: 'unknown' }] }), { ok: false, code: 'ItemHasOpenWork', blockers: ['dispatch:d2 (unknown)'] })
  assert.deepEqual(closeGuard(item(), { workers: [] }), ok)
  // Every live worker is listed, not just the first.
  const two = closeGuard(item(), { workers: [{ dispatchId: 'd1', state: 'working' }, { dispatchId: 'd3', state: 'working' }] })
  assert.ok(!two.ok)
  assert.deepEqual(two.blockers, ['dispatch:d1 (working)', 'dispatch:d3 (working)'])
})

test('worker_done: an outcome, when given, must be exactly succeeded or failed; absent, it is read off the subject', () => {
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 's', body: 'b', outcome: 'succeeded' }), { ok: true, outcome: 'succeeded' })
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 's', body: 'b', outcome: 'failed' }), { ok: true, outcome: 'failed' })
  for (const outcome of ['Succeeded', 'success', '', 'done']) {
    assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 's', body: 'b', outcome }), { ok: false, code: 'InvalidOutcome' }, outcome)
  }
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 'All tests pass', body: 'b' }), { ok: true, outcome: 'succeeded' })
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: ' Failed ', body: 'b' }), { ok: true, outcome: 'failed' })
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 'Failed: 2 tests red', body: 'b' }), { ok: true, outcome: 'failed' })
  assert.deepEqual(validateWorkerDone({ dispatchId: 'd1', subject: 'Successfully failed to fail', body: 'b' }), { ok: true, outcome: 'succeeded' })
})

const q = (prompt: string, options: readonly string[], recommended?: number): ItemQuestion => ({ prompt, options, multi: undefined, recommended })

test('an ask: 1–5 questions, distinct prompts, ≤ 8 distinct options, recommended inside its options', () => {
  assert.deepEqual(validateAsk([q('A or B?', ['A', 'B'], 1)]), ok)
  assert.deepEqual(validateAsk([q('Q?', [])]), ok)
  assert.deepEqual(validateAsk([]), { ok: false, code: 'InvalidAsk', message: 'An ask takes 1 to 5 questions.' })
  assert.deepEqual(validateAsk(Array.from({ length: 6 }, (_, i) => q(`Q${i}`, []))), { ok: false, code: 'InvalidAsk', message: 'An ask takes 1 to 5 questions.' })
  assert.deepEqual(validateAsk([q('Same?', []), q('Same?', [])]), { ok: false, code: 'InvalidAsk', message: 'Each question needs its own non-empty prompt.' })
  assert.deepEqual(validateAsk([q('   ', [])]), { ok: false, code: 'InvalidAsk', message: 'Each question needs its own non-empty prompt.' })
  assert.deepEqual(validateAsk([q('Q?', ['a', 'a'])]), { ok: false, code: 'InvalidAsk', message: 'Each option of a question needs its own non-empty label.' })
  assert.deepEqual(validateAsk([q('Q?', Array.from({ length: 9 }, (_, i) => `o${i}`))]), { ok: false, code: 'InvalidAsk', message: 'A question takes up to 8 options.' })
  assert.deepEqual(validateAsk([q('Q?', ['a'], 1)]), { ok: false, code: 'InvalidAsk', message: 'The recommended option is not one of its options.' })
  assert.deepEqual(validateAsk([q('Q?', ['a'], 0)]), ok)
  assert.deepEqual(validateAsk([q('Q?', ['a'], -1)]), { ok: false, code: 'InvalidAsk', message: 'The recommended option is not one of its options.' })
  assert.deepEqual(validateAsk([q('Q?', ['a', 'b'], 0.5)]), { ok: false, code: 'InvalidAsk', message: 'The recommended option is not one of its options.' })
  assert.deepEqual(validateAsk(Array.from({ length: 5 }, (_, i) => q(`Q${i}`, ['a', 'b'], i % 2))), ok)
})

test('ask text: context, numbered questions when several, options indented with the recommended one marked', () => {
  assert.equal(askText('Pick one.\n', [q('A or B?', ['A', 'B'], 1)]), 'Pick one.\n\nA or B?\n   - A\n   - B (recommended)')
  assert.equal(askText(undefined, [q('First?', ['x']), q('Second?', ['y'], 0)]), '1. First?\n   - x\n\n2. Second?\n   - y (recommended)')
})

test('a quick reply posts its label, or names its question when there are several (Orca botItemQuickReplyText)', () => {
  assert.equal(quickReplyText([q('Only?', ['yes', 'no'])], 0, 'yes'), 'yes')
  assert.equal(quickReplyText([q('First?\nmore', ['x']), q('Second?', ['y'])], 1, 'y'), 'Second? → y')
  assert.equal(quickReplyText([q('First?', ['x']), q('Second?', ['y'])], 0, 'x'), 'First? → x')
  assert.throws(() => quickReplyText([q('Only?', ['x'])], 3, 'x'), /no question 3/u)
})

test('mail: a new event is owed now; each failure keeps it owed on the 30 / 60 / 120 s backoff until the cap, then it fails', () => {
  assert.deepEqual(owedMail(1_000), { state: 'owed', attempts: 0, nextAt: 1_000 })
  let mail = owedMail(0)
  // Each failure happens at the scheduled retry time; 0 + 30 s, + 60 s, + 120 s, + 120 s.
  const expected = [30_000, 90_000, 210_000, 330_000]
  for (const [index, nextAt] of expected.entries()) {
    const result = nextMailAttempt(mail, mail.nextAt ?? 0)
    assert.equal(result.state, 'owed', `attempt ${index + 1}`)
    assert.equal(result.attempts, index + 1)
    assert.equal(result.nextAt, nextAt)
    mail = result
  }
  // attempts 4 → 5 reaches the cap of 5: the wake is given up.
  assert.deepEqual(nextMailAttempt(mail, 330_000), { state: 'failed', attempts: 5, nextAt: undefined })
  // The backoff stops growing at the last slot.
  assert.equal(nextMailAttempt({ state: 'owed', attempts: 2, nextAt: 0 }, 0).nextAt, 120_000)
  assert.equal(nextMailAttempt({ state: 'owed', attempts: 3, nextAt: 0 }, 0).nextAt, 120_000)
})
