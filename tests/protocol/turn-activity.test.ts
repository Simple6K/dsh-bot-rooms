/**
 * Design 008 S1 · the protocol additions are backward compatible: a board entry written before activity
 * existed parses byte for byte (no `activity` key appears), the new ring shape is bounded the way the host
 * produces it (≤ 50 lines, ≤ 120 UTF-16 code units per line — enforced on `.length`, since zod's `.max()`
 * counts code points — and an emoji line never splits a surrogate pair).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { StateDtoSchema, TurnActivityDtoSchema, TurnActivityStepDtoSchema, TurnBoardEntryDtoSchema, type TurnActivityDto } from '../../shared/protocol/dto.ts'
import { ChangeEventDtoSchema, SseEventDtoSchema } from '../../shared/protocol/events.ts'

const entry = { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'delivered', postId: 'p1', since: 1_700_000_000_000, updatedAt: 1_700_000_000_000 }

/** The longest line the host may produce: exactly the code-unit budget, filled with astral glyphs (2 units each). */
const PREFIX = 'tool: Bash · '
const FILL = '🔧'.repeat(Math.floor((LIMITS.turnActivityTextMax - PREFIX.length) / 2))
const LONGEST = PREFIX + FILL + 'x'.repeat(LIMITS.turnActivityTextMax - PREFIX.length - FILL.length)

const ring = (steps: TurnActivityDto['steps'][number][]): TurnActivityDto => ({ startedAt: 1_700_000_000_000, steps, dropped: 0, toolCalls: steps.length })

test('a board entry without activity parses unchanged, on its own, in a change event and in /state; no activity key appears', () => {
  assert.deepEqual(TurnBoardEntryDtoSchema.parse(entry), entry)
  assert.equal('activity' in TurnBoardEntryDtoSchema.parse(entry), false, 'no default is added')
  const event = { type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: entry }
  assert.deepEqual(ChangeEventDtoSchema.parse(event), event)
  assert.deepEqual(SseEventDtoSchema.parse(event), event)
  const state = { epoch: 'e', atSeq: 1, bots: [], rooms: [], posts: [], items: [], turns: [entry] }
  assert.deepEqual(StateDtoSchema.parse(state), state)
})

test('a board entry carries the ring live (no ranMs) and frozen (with ranMs), and an old client strips nothing else', () => {
  const live = { ...entry, activity: ring([{ at: 1, text: 'tool: Read · src/app.ts', state: 'running' }]) }
  assert.deepEqual(TurnBoardEntryDtoSchema.parse(live), live)
  const frozen = { ...entry, state: 'done', activity: { ...ring([{ at: 1, text: 'tool: Read · src/app.ts', state: 'done' }]), ranMs: 42 } }
  assert.deepEqual(TurnBoardEntryDtoSchema.parse(frozen), frozen)
  assert.deepEqual(ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: live }), { type: 'change', epoch: 'e', seq: 1, kind: 'turn', id: 'op1', turn: live })
})

test('the ring shape is required in full: startedAt, steps, dropped and toolCalls; a step needs at, a non-empty text and a known state', () => {
  assert.equal(TurnActivityDtoSchema.safeParse({ startedAt: 1, steps: [], dropped: 0 }).success, false, 'toolCalls is required')
  assert.equal(TurnActivityDtoSchema.safeParse({ steps: [], dropped: 0, toolCalls: 0 }).success, false, 'startedAt is required')
  assert.equal(TurnActivityDtoSchema.safeParse({ startedAt: 1, steps: [], dropped: -1, toolCalls: 0 }).success, false)
  assert.equal(TurnActivityDtoSchema.safeParse({ startedAt: 1, steps: [], dropped: 0, toolCalls: 0, ranMs: -1 }).success, false)
  assert.equal(TurnActivityDtoSchema.safeParse({ startedAt: 1, steps: [], dropped: 0, toolCalls: 0, callIds: [] }).success, true, 'unknown keys are stripped, not refused')
  assert.equal('callIds' in TurnActivityDtoSchema.parse({ startedAt: 1, steps: [], dropped: 0, toolCalls: 0, callIds: [] }), false)
  for (const bad of [
    { at: 1, text: '', state: 'running' },
    { at: 1, text: 'tool: Read · a', state: 'pending' },
    { at: -1, text: 'tool: Read · a', state: 'done' },
    { text: 'tool: Read · a', state: 'done' },
  ]) {
    assert.equal(TurnActivityDtoSchema.safeParse({ ...ring([]), steps: [bad] }).success, false, JSON.stringify(bad))
  }
})

test('more than 50 steps are refused; exactly 50 parse and dropped / toolCalls still count beyond them', () => {
  const line = { at: 1, text: 'tool: Read · a', state: 'done' as const }
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, activity: { ...ring(Array.from({ length: LIMITS.turnActivityStepsMax }, () => line)), dropped: 7, toolCalls: 57 } }).success, true)
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, activity: ring(Array.from({ length: LIMITS.turnActivityStepsMax + 1 }, () => line)) }).success, false)
})

test('a line of exactly 120 code units full of astral glyphs parses; 121 is refused; the bound is code units, not code points', () => {
  assert.equal(LIMITS.turnActivityTextMax, 120)
  assert.equal(LONGEST.length, LIMITS.turnActivityTextMax, 'the fixture is the longest line the host may produce')
  // Every code unit of the fill is either a lead or a trail surrogate, paired: no lone surrogate anywhere.
  for (let i = PREFIX.length; i < PREFIX.length + FILL.length; i += 2) {
    const code = LONGEST.charCodeAt(i)
    assert.ok(code >= 0xd800 && code <= 0xdbff, `unit ${String(i)} is a lead surrogate`)
    const trail = LONGEST.charCodeAt(i + 1)
    assert.ok(trail >= 0xdc00 && trail <= 0xdfff, `unit ${String(i + 1)} is its trail`)
  }
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, activity: ring([{ at: 1, text: LONGEST, state: 'running' }]) }).success, true)
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, activity: ring([{ at: 1, text: `${LONGEST}x`, state: 'running' }]) }).success, false, '121 code units')
  // zod's `.max()` counts code points: 121 emoji are 121 points AND 242 units, 61 emoji only 61 points but 122 units —
  // both must be refused, which is why the schema refines on `.length` on top of `.max()`.
  assert.equal(TurnActivityStepDtoSchema.safeParse({ at: 1, text: '🔧'.repeat(121), state: 'done' }).success, false, '121 code points')
  assert.equal(TurnActivityStepDtoSchema.safeParse({ at: 1, text: '🔧'.repeat(61), state: 'done' }).success, false, '61 code points, 122 code units')
  assert.equal(TurnActivityStepDtoSchema.safeParse({ at: 1, text: '🔧'.repeat(60), state: 'done' }).success, true, '60 code points, 120 code units')
  // A multi-code-point grapheme (flag = 2 astral glyphs, 4 units) counts by code units too: 26 flags + 16 units of fill.
  const flagLine = `${PREFIX}${'🇨🇳'.repeat(26)}${'x'.repeat(LIMITS.turnActivityTextMax - PREFIX.length - 26 * 4)}`
  assert.equal(flagLine.length, LIMITS.turnActivityTextMax)
  assert.equal(TurnBoardEntryDtoSchema.safeParse({ ...entry, activity: ring([{ at: 1, text: flagLine, state: 'failed' }]) }).success, true)
})
