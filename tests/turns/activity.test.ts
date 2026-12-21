/**
 * Design 008 S2 · the activity ring (N4–N6) and the tool-line text rules (K8, F5): a tool line is paired by
 * `callId`, the open table is independent of the visible lines, the bound counts, every line fits the wire's
 * 120 code units without half a grapheme, and a token is redacted whole before any cut.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cutByGrapheme, toolDetailOf } from '../../host/backends/tool-detail.ts'
import { createActivityRing } from '../../host/turns/activity.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { TurnActivityDtoSchema, TurnBoardEntryDtoSchema, type TurnActivityDto } from '../../shared/protocol/dto.ts'

const STARTED = 1_700_000_000_000
const start = (callId: string, name: string, detail?: string) => ({ type: 'tool-start' as const, callId, name, ...(detail === undefined ? {} : { detail }) })
const end = (callId: string, outcome: 'done' | 'failed' = 'done') => ({ type: 'tool-end' as const, callId, outcome })

/** No lone surrogate anywhere: every lead unit is followed by its trail, every trail follows a lead. */
function assertWholeGraphemes(text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const trail = text.charCodeAt(i + 1)
      assert.ok(trail >= 0xdc00 && trail <= 0xdfff, `unit ${String(i)} is a lone lead surrogate in ${JSON.stringify(text)}`)
      i += 1
    } else {
      assert.ok(!(code >= 0xdc00 && code <= 0xdfff), `unit ${String(i)} is a lone trail surrogate in ${JSON.stringify(text)}`)
    }
  }
}

describe('activity ring (design 008 N4–N6)', () => {
  it('a tool-start opens a running line and its tool-end marks it done or failed; a second end is ignored', () => {
    const ring = createActivityRing(STARTED, LIMITS.turnActivityStepsMax, LIMITS.turnActivityTextMax)
    assert.equal(ring.push(start('c1', 'Read', 'src/app.ts'), 1), true)
    assert.equal(ring.push({ type: 'heartbeat' }, 2), false, 'a heartbeat touches nothing in the ring')
    assert.deepEqual(ring.snapshot().steps, [{ at: 1, text: 'tool: Read · src/app.ts', state: 'running' }])
    assert.equal(ring.push(end('c1'), 3), true)
    assert.deepEqual(ring.snapshot().steps, [{ at: 1, text: 'tool: Read · src/app.ts', state: 'done' }])
    assert.equal(ring.push(end('c1'), 4), false, 'already closed')
    assert.equal(ring.push(start('c2', 'Bash', 'pnpm typecheck'), 5), true)
    assert.equal(ring.push(end('c2', 'failed'), 6), true)
    assert.deepEqual(ring.snapshot().steps[1], { at: 5, text: 'tool: Bash · pnpm typecheck', state: 'failed' })
    assert.equal(ring.openCount(), 0)
  })

  it('a tool-end without an open line is dropped: no line, no noise, no count', () => {
    const ring = createActivityRing(STARTED, 50, 120)
    assert.equal(ring.push(end('nope'), 1), false)
    assert.equal(ring.push(end('nope', 'failed'), 2), false)
    assert.equal(ring.push({ type: 'heartbeat' }, 3), false)
    assert.deepEqual(ring.snapshot(), { startedAt: STARTED, steps: [], dropped: 0, toolCalls: 0 })
    assert.equal(ring.openCount(), 0)
  })

  it('starts with an empty callId each open their own line and never pair; an end with an empty callId is dropped', () => {
    const ring = createActivityRing(STARTED, 50, 120)
    assert.equal(ring.push(start('', 'Read', 'a'), 1), true)
    assert.equal(ring.push(start('', 'Read', 'b'), 2), true)
    assert.equal(ring.push(start('', 'Read', 'c'), 3), true)
    assert.equal(ring.openCount(), 3)
    assert.equal(ring.push(end(''), 4), false)
    assert.equal(ring.push(end('failed'), 4), false)
    assert.equal(ring.openCount(), 3, 'nothing paired')
    assert.deepEqual(ring.snapshot().steps.map((step) => step.state), ['running', 'running', 'running'])
    // A numbered real id is still a string key: it closes only its own line.
    assert.equal(ring.push(start('1', 'Grep', 'x'), 5), true)
    assert.equal(ring.push(end('1'), 6), true)
    assert.equal(ring.openCount(), 3)
    assert.equal(ring.snapshot().steps[3]?.state, 'done')
  })

  it('freeze closes the lines still running by the turn outcome and clears the open table', () => {
    const failedTurn = createActivityRing(STARTED, 50, 120)
    failedTurn.push(start('a', 'Read', 'a'), 1)
    failedTurn.push(start('b', 'Bash', 'b'), 2)
    failedTurn.push(end('a'), 3)
    assert.equal(failedTurn.openCount(), 1)
    failedTurn.freeze(4_200, false)
    assert.equal(failedTurn.openCount(), 0)
    assert.deepEqual(failedTurn.snapshot(), { startedAt: STARTED, steps: [{ at: 1, text: 'tool: Read · a', state: 'done' }, { at: 2, text: 'tool: Bash · b', state: 'failed' }], dropped: 0, toolCalls: 2, ranMs: 4_200 })
    const doneTurn = createActivityRing(STARTED, 50, 120)
    doneTurn.push(start('a', 'Read', 'a'), 1)
    doneTurn.push(start('', 'Bash', 'b'), 2)
    doneTurn.freeze(undefined, true)
    assert.deepEqual(doneTurn.snapshot().steps.map((step) => step.state), ['done', 'done'])
    assert.equal('ranMs' in doneTurn.snapshot(), false, 'no runtime to read → no ranMs')
    assert.equal(doneTurn.openCount(), 0)
  })

  it('freeze is idempotent: the first ranMs and the first outcome stay', () => {
    const ring = createActivityRing(STARTED, 50, 120)
    ring.push(start('a', 'Read', 'a'), 1)
    ring.freeze(10, true)
    ring.freeze(99, false)
    assert.deepEqual(ring.snapshot(), { startedAt: STARTED, steps: [{ at: 1, text: 'tool: Read · a', state: 'done' }], dropped: 0, toolCalls: 1, ranMs: 10 })
  })

  it('after freeze every later signal is ignored: no line, no count, no open entry', () => {
    const ring = createActivityRing(STARTED, 50, 120)
    ring.push(start('a', 'Read', 'a'), 1)
    ring.freeze(5, true)
    assert.equal(ring.push(start('b', 'Bash', 'b'), 6), false)
    assert.equal(ring.push(end('a', 'failed'), 7), false)
    assert.equal(ring.push({ type: 'heartbeat' }, 8), false)
    const snapshot = ring.snapshot()
    assert.deepEqual(snapshot.steps.map((step) => [step.text, step.state]), [['tool: Read · a', 'done']])
    assert.equal(snapshot.toolCalls, 1)
    assert.equal(ring.openCount(), 0, 'always 0 after freeze')
  })

  it('the ring keeps the newest 50 lines: the oldest is shifted out, dropped counts them, toolCalls counts every start', () => {
    const ring = createActivityRing(STARTED, LIMITS.turnActivityStepsMax, LIMITS.turnActivityTextMax)
    for (let i = 0; i < 60; i += 1) assert.equal(ring.push(start(`c${String(i)}`, 'Read', `f${String(i)}`), i), true)
    const snapshot = ring.snapshot()
    assert.equal(snapshot.steps.length, 50)
    assert.equal(snapshot.steps[0]?.text, 'tool: Read · f10')
    assert.equal(snapshot.steps[49]?.text, 'tool: Read · f59')
    assert.equal(snapshot.dropped, 10)
    assert.equal(snapshot.toolCalls, 60)
    assert.equal(ring.openCount(), 60, 'a shifted-out running line still counts as open')
  })

  it('a whole line is cut by grapheme into 120 code units: the detail gets what the prefix leaves, no half glyph', () => {
    const ring = createActivityRing(STARTED, 50, LIMITS.turnActivityTextMax)
    ring.push(start('a', 'Bash', '🔧'.repeat(100)), 1)
    const line = ring.snapshot().steps[0]?.text ?? ''
    assert.equal(line, `tool: Bash · ${'🔧'.repeat(53)}`, 'the prefix `tool: Bash · ` is 13 units → budget 107 → 53 emoji (106), the 54th would not fit')
    assert.equal(line.length, 119)
    assertWholeGraphemes(line)
    // A multi-code-point grapheme (a flag is 2 glyphs, 4 units) is kept whole too.
    ring.push(start('b', 'Bash', '🇨🇳'.repeat(40)), 2)
    const flags = ring.snapshot().steps[1]?.text ?? ''
    assert.equal(flags, `tool: Bash · ${'🇨🇳'.repeat(26)}`, '26 flags = 104 units, a 27th (108) would exceed 107')
    assert.equal(flags.length, 117)
    assertWholeGraphemes(flags)
    // Exactly the budget: nothing cut.
    ring.push(start('c', 'Bash', 'x'.repeat(107)), 3)
    assert.equal(ring.snapshot().steps[2]?.text.length, 120)
    // An empty detail leaves no separator; a name too long for the budget is cut itself.
    ring.push(start('d', 'Read', ''), 4)
    assert.equal(ring.snapshot().steps[3]?.text, 'tool: Read')
    ring.push(start('e', 'n'.repeat(200), 'tail'), 5)
    const longName = ring.snapshot().steps[4]?.text ?? ''
    assert.equal(longName, 'tool: '.concat('n'.repeat(114)))
    // A combined glyph at the edge (e + U+0301 is one grapheme of 2 units): the cut never splits it.
    assert.equal(cutByGrapheme('e\u0301'.repeat(10), 5), 'e\u0301e\u0301')
    assert.equal(cutByGrapheme('abc', 5), 'abc', 'short enough: untouched')
    for (const step of ring.snapshot().steps) assertWholeGraphemes(step.text)
  })

  it('the detail is redacted before it is cut: a token is replaced whole, never left as a fragment', () => {
    const secret = 'sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    const redact = (text: string): string => text.split(secret).join('[token]')
    const detail = toolDetailOf({ command: `run ${secret} done` }, 12, redact)
    assert.equal(detail, 'run [token] ')
    assert.equal(detail.includes('sk-live'), false, 'no head of the token survives the cut')
    const ring = createActivityRing(STARTED, 50, LIMITS.turnActivityTextMax)
    ring.push(start('a', 'Bash', toolDetailOf({ command: `echo ${secret} && echo ${secret}` }, 40, redact)), 1)
    const line = ring.snapshot().steps[0]?.text ?? ''
    assert.equal(line, 'tool: Bash · echo [token] && echo [token]')
    assert.equal(line.includes('sk-live'), false)
    assert.equal(line.includes(secret), false)
    // Invisible characters go after the redact and before the cut; non-string and unknown inputs give no detail.
    assert.equal(toolDetailOf({ command: 'a\u200bb\u202eexec\u0000' }, 20, redact), 'abexec')
    assert.equal(toolDetailOf({ file_path: '/a/b', command: 'ls' }, 20, redact), 'ls', 'the command reads first')
    assert.equal(toolDetailOf({ other: 'x' }, 20, redact), '')
    assert.equal(toolDetailOf('command', 20, redact), '')
    assert.equal(toolDetailOf(undefined, 20, redact), '')
    // The name half of the line is cleaned the same way (by the ring, since adapters pass it raw): an agent-authored
    // ACP title with a bidi override or a break reaches the wire flat, so the detail cannot display as the head.
    ring.push(start('f', 'Re\u202ead\nfile', toolDetailOf({ file_path: 'a\u200bb.ts' }, 120, redact)), 10)
    const named = ring.snapshot().steps[1]?.text ?? ''
    assert.equal(named, 'tool: Read file · ab.ts')
    assert.equal(TurnActivityDtoSchema.safeParse(ring.snapshot()).success, true)
  })

  it('openCount: 2 open 1 closed → 1; a close whose line was shifted out still decrements; after freeze always 0', () => {
    const ring = createActivityRing(STARTED, 2, 120)
    assert.equal(ring.push(start('a', 'Read', 'a'), 1), true)
    assert.equal(ring.push(start('b', 'Read', 'b'), 2), true)
    assert.equal(ring.push(end('b'), 3), true)
    assert.equal(ring.openCount(), 1)
    assert.equal(ring.push(start('c', 'Read', 'c'), 4), true)
    assert.equal(ring.snapshot().dropped, 1, 'a was shifted out while still running')
    assert.equal(ring.openCount(), 2)
    assert.equal(ring.push(end('a'), 5), false, 'its line is gone: nothing to mark')
    assert.equal(ring.openCount(), 1, 'but the call is no longer open')
    assert.equal(ring.push(end('a'), 6), false)
    assert.equal(ring.openCount(), 1)
    assert.equal(ring.push(end('c', 'failed'), 7), true)
    assert.equal(ring.openCount(), 0)
    assert.deepEqual(ring.snapshot().steps.map((step) => step.state), ['done', 'failed'])
    ring.push(start('d', 'Read', 'd'), 8)
    ring.freeze(9, true)
    assert.equal(ring.openCount(), 0)
    assert.equal(ring.push(end('d'), 10), false)
    assert.equal(ring.openCount(), 0)
  })

  it('snapshot is a fresh copy every time and always parses as the wire DTO, live and frozen, with emoji lines', () => {
    const ring = createActivityRing(STARTED, LIMITS.turnActivityStepsMax, LIMITS.turnActivityTextMax)
    const empty = ring.snapshot()
    assert.deepEqual(empty, { startedAt: STARTED, steps: [], dropped: 0, toolCalls: 0 })
    assert.equal(TurnActivityDtoSchema.safeParse(empty).success, true)
    // 55 starts → the visible lines are c5..c54 (steps[k] is c(k+5)), dropped 5; every line is a 119-unit emoji line.
    for (let i = 0; i < 55; i += 1) ring.push(start(`c${String(i)}`, 'Bash', '🔧'.repeat(100)), i + 1)
    ring.push(end('c54'), 60)
    const live = ring.snapshot()
    assert.equal(live.steps.length, 50)
    assert.equal(TurnActivityDtoSchema.safeParse(live).success, true, JSON.stringify(TurnActivityDtoSchema.safeParse(live).error?.issues))
    assert.equal(TurnBoardEntryDtoSchema.safeParse({ operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'delivered', since: 1, updatedAt: 1, activity: live }).success, true)
    // A snapshot is detached: the ring's later changes (and a frozen close) never reach an earlier copy.
    const before: TurnActivityDto = ring.snapshot()
    assert.equal(before.steps[49]?.state, 'done')
    assert.equal(before.steps[48]?.state, 'running')
    ring.push(end('c53'), 61)
    ring.freeze(70, false)
    assert.equal(before.steps[48]?.state, 'running')
    assert.equal('ranMs' in before, false)
    const frozen = ring.snapshot()
    assert.equal(frozen.steps[48]?.state, 'done')
    assert.equal(frozen.steps[47]?.state, 'failed', 'closed by the failed turn')
    assert.equal(frozen.steps[49]?.state, 'done')
    assert.equal(frozen.ranMs, 70)
    assert.equal(TurnActivityDtoSchema.safeParse(frozen).success, true)
    assert.notEqual(before.steps[0], frozen.steps[0])
  })
})
