/**
 * Design 011 S1 · the board entry's line additions are backward compatible: an entry written before fork turns
 * existed parses byte for byte (no `fork` / `queuedReason` key appears), a fork line is a positive integer
 * (0 is refused — the trunk is "no key", never fork 0), and the three queued reasons round-trip. Both ride the
 * existing `kind='turn'` event and `/state`; nothing is stored.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { StateDtoSchema, TurnBoardEntryDtoSchema } from '../../shared/protocol/dto.ts'
import { ChangeEventDtoSchema, SseEventDtoSchema } from '../../shared/protocol/events.ts'

const entry = { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'reserved', since: 1_700_000_000_000, updatedAt: 1_700_000_000_000 }

test('a board entry written before design 011 parses unchanged and gains no key, on its own, in a change event and in /state', () => {
  assert.deepEqual(TurnBoardEntryDtoSchema.parse(entry), entry)
  const parsed = TurnBoardEntryDtoSchema.parse(entry)
  assert.equal('fork' in parsed, false)
  assert.equal('queuedReason' in parsed, false)
  const event = { type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: entry }
  assert.deepEqual(ChangeEventDtoSchema.parse(event), event)
  assert.deepEqual(SseEventDtoSchema.parse(event), event)
  const state = { epoch: 'e', atSeq: 1, bots: [], rooms: [], posts: [], items: [], turns: [entry] }
  assert.deepEqual(StateDtoSchema.parse(state), state)
})

test('fork is a positive integer line number; 0, negatives, fractions and strings are refused', () => {
  for (const fork of [1, 2, LIMITS.turnForksHardMax]) {
    assert.deepEqual(TurnBoardEntryDtoSchema.parse({ ...entry, state: 'delivered', fork }), { ...entry, state: 'delivered', fork })
  }
  for (const fork of [0, -1, 1.5, '1', null]) {
    assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, fork }).success, false, `fork ${String(fork)}`)
  }
})

test('queuedReason is one of the three designed reasons and round-trips with fork on the same wire shapes', () => {
  for (const queuedReason of ['lines-full', 'no-fork', 'trunk-busy'] as const) {
    const waiting = { ...entry, queuedReason }
    assert.deepEqual(TurnBoardEntryDtoSchema.parse(waiting), waiting, queuedReason)
    assert.deepEqual(ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: waiting }).turn, waiting)
  }
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, queuedReason: 'busy' }).success, false)
  // A claimed fork carries its line; the reason belongs to the entries still waiting, so a delivered entry has none.
  const forked = { ...entry, state: 'delivered' as const, fork: 2 }
  assert.deepEqual(ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: forked }).turn, forked)
})

test('the two limits are the user\'s numbers: 2 fork lines (trunk + 2 = 3), 8 at the most', () => {
  assert.equal(LIMITS.turnForksMax, 2)
  assert.equal(LIMITS.turnForksHardMax, 8)
})
