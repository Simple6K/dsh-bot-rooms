/**
 * Catch-up (Orca botGroupContext / fitBotGroupContext / withNamingReply; I4 / I11 / I22).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CATCH_UP_MAX, catchUpLines, cutTailAtCodeUnits, fitCatchUp, withNamingReply } from '../../shared/domain/index.ts'
import type { RoomMessage, RoomTurn } from '../../shared/domain/index.ts'

const human = (seq: number, text: string, turns: readonly RoomTurn[] = []): RoomMessage => ({
  id: `p${seq}`, roomId: 'r1', seq, author: { kind: 'human' }, text, createdAt: seq, turns
})
const turn = (operationId: string, botId: string, botName: string, error = false): RoomTurn => ({ operationId, botId, botName, error })
const lines = (messages: readonly RoomMessage[], botId = 'ada', completed: ReadonlyMap<string, string> = new Map()) =>
  catchUpLines({ messages, completed, botId })

test('a new member sees the whole window', () => {
  const messages = [human(1, 'one'), human(2, 'two')]
  assert.deepEqual(lines(messages), [
    { author: { kind: 'human' }, text: 'one' },
    { author: { kind: 'human' }, text: 'two' }
  ])
})

test('design 004 N2 (illustrative): a bot with no reply after the clear point gets every line of the gated window', () => {
  // Illustration only — this case cannot fail on the gating itself: `lines` never sees the clear point. The gate
  // is `history.recent`'s (the composition root's) and is proven by tests/app/clear-history.test.ts; what this
  // pins is the domain consequence: handed a window that starts past the point (Ada's pre-clear reply is not in
  // it), `seen` is -1 for her and every line of the window is hers.
  const messages = [
    human(5, 'after the clear'),
    human(6, 'after two', [turn('turn:p6:bob', 'bob', 'Bob')])
  ]
  const completed = new Map([['turn:p6:bob', 'bob here']])
  assert.deepEqual(lines(messages, 'ada', completed), [
    { author: { kind: 'human' }, text: 'after the clear' },
    { author: { kind: 'human' }, text: 'after two' },
    { author: { kind: 'bot', botId: 'bob', name: 'Bob' }, text: 'bob here' }
  ])
  // Bob owns the last reply in the window: the post he answered is not news to him, and nothing followed it.
  assert.deepEqual(lines(messages, 'bob', completed), [])
})

test('lines start after the bot\'s own last turn; that post is not news but what followed it is', () => {
  const messages = [
    human(1, 'first'),
    human(2, 'for ada', [turn('turn:p2:ada', 'ada', 'Ada')]),
    human(3, 'after')
  ]
  assert.deepEqual(lines(messages), [{ author: { kind: 'human' }, text: 'after' }])
  // Another bot's view still includes the post ada answered and ada's reply to it.
  assert.deepEqual(lines(messages, 'bob', new Map([['turn:p2:ada', 'here you go']])).map((line) => line.text), ['first', 'for ada', 'here you go', 'after'])
})

test('other bots\' completed replies are interleaved under their post; the bot\'s own replies are left out', () => {
  const completed = new Map([['turn:p1:bob', 'bob here'], ['turn:p1:ada', 'ada here'], ['turn:p2:bob', 'half-written failed reply']])
  const messages = [
    human(1, 'hi all', [turn('turn:p1:bob', 'bob', 'Bob'), turn('turn:p1:ada', 'ada', 'Ada')]),
    human(2, 'again', [turn('turn:p2:bob', 'bob', 'Bob', true)])
  ]
  // Ada answered p1, so for Ada the room starts after it; Bob's reply to p1 is news, its own is not.
  assert.deepEqual(lines(messages, 'ada', completed), [
    { author: { kind: 'bot', botId: 'bob', name: 'Bob' }, text: 'bob here' },
    { author: { kind: 'human' }, text: 'again' }
  ])
  // A failed turn's text never enters a snapshot, whoever reads it.
  assert.equal(lines(messages, 'zed', completed).some((line) => line.text === 'half-written failed reply'), false)
  // A failed turn never counts as "seen": Ada gets the room since before it.
  assert.deepEqual(lines([human(1, 'x'), human(2, 'y', [turn('turn:p2:ada', 'ada', 'Ada', true)])], 'ada').map((line) => line.text), ['x', 'y'])
})

test('an unfinished turn (no completed text) contributes no reply line', () => {
  const messages = [human(1, 'hi', [turn('turn:p1:bob', 'bob', 'Bob')])]
  assert.deepEqual(lines(messages), [{ author: { kind: 'human' }, text: 'hi' }])
})

test('images ride on the post line as data', () => {
  const message: RoomMessage = { ...human(1, ''), images: ['shot.png'] }
  assert.deepEqual(lines([message]), [{ author: { kind: 'human' }, text: '', images: ['shot.png'] }])
})

test('the serialized snapshot drops the oldest lines until it fits 24k code units; kept lines always stay', () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ author: { kind: 'human' as const }, text: `${index} ${'x'.repeat(3_000)}` }))
  const fitted = fitCatchUp(many)
  assert.ok(fitted.length <= CATCH_UP_MAX, `${fitted.length}`)
  const parsed = JSON.parse(fitted) as { text: string }[]
  assert.ok(parsed.length < many.length)
  assert.ok(parsed.at(-1)?.text.startsWith('11 '))
  assert.equal(parsed[0]?.text.startsWith('0 '), false)

  // Kept lines are never dropped, even when the budget alone would demand it (I11 "kept 行本身超限除外").
  const huge = [
    { author: { kind: 'human' as const }, text: 'a'.repeat(13_000) },
    { author: { kind: 'human' as const }, text: 'b'.repeat(13_000) }
  ]
  assert.equal((JSON.parse(fitCatchUp(huge)) as unknown[]).length, 1)
  const kept = JSON.parse(fitCatchUp(huge, 2)) as { text: string }[]
  assert.equal(kept.length, 2)
  assert.ok(fitCatchUp(huge, 2).length > CATCH_UP_MAX)
  // With room to spare, kept is a floor, not a cap: everything that fits stays.
  const floor = JSON.parse(fitCatchUp(many, 2)) as { text: string }[]
  assert.ok(floor.length > 2)
  assert.ok(floor.at(-1)?.text.startsWith('11 '))

  assert.equal(fitCatchUp([]), '[]')
  assert.equal(fitCatchUp([{ author: { kind: 'human' }, text: 'a' }]), JSON.stringify([{ author: { kind: 'human' }, text: 'a' }]))
})

test('the JSON serialization of a full snapshot of a real window stays under the budget', () => {
  const messages = Array.from({ length: 40 }, (_, index) => human(index + 1, `${index} ${'y'.repeat(900)}`))
  const fitted = fitCatchUp(lines(messages))
  assert.ok(fitted.length <= CATCH_UP_MAX)
  assert.ok((JSON.parse(fitted) as unknown[]).length > 20)
})

test('cutTailAtCodeUnits never splits a surrogate pair', () => {
  const text = `${'a'.repeat(9)}😀tail`
  assert.equal(cutTailAtCodeUnits(text, 11), `${'a'.repeat(9)}😀`)
  assert.equal(cutTailAtCodeUnits(text, 10), 'a'.repeat(9))
  assert.equal(cutTailAtCodeUnits(text, 12), `${'a'.repeat(9)}😀t`)
  assert.equal(cutTailAtCodeUnits('short', 12), 'short')
  assert.equal(cutTailAtCodeUnits('x'.repeat(16_001)).length, 16_000)
})

test('withNamingReply keeps the line that named the woken bot inside the budget, oldest history going first', () => {
  const history = Array.from({ length: 12 }, (_, index) => ({ author: { kind: 'human' as const }, text: `${index} ${'x'.repeat(3_000)}` }))
  const speaker = { kind: 'bot' as const, botId: 'bob', name: 'Bob' }
  const context = fitCatchUp(history)
  const before = (JSON.parse(context) as unknown[]).length
  assert.ok(before >= 2 && before < history.length, `history alone fits ${before} lines`)
  const reply = `@Ada ${'r'.repeat(4_000)}`
  const result = withNamingReply(context, speaker, reply, 1)
  const parsed = JSON.parse(result) as { author: unknown; text: string }[]
  assert.deepEqual(parsed.at(-1), { author: speaker, text: reply })
  assert.ok(result.length <= CATCH_UP_MAX)
  // The reply line is larger than a history line, so at least one history line had to go.
  assert.ok(parsed.length - 1 < before, `kept ${parsed.length - 1} of ${before} history lines`)
})

test('withNamingReply reuses a reply the catch-up already holds: nothing before it survives a tight budget, all after it does', () => {
  const speaker = { kind: 'bot' as const, botId: 'bob', name: 'Bob' }
  const context = JSON.stringify([
    { author: { kind: 'human' as const }, text: 'o'.repeat(13_000) },
    { author: speaker, text: '@Ada go' },
    { author: { kind: 'human' as const }, text: 'n'.repeat(13_000) }
  ])
  assert.equal(withNamingReply(context, speaker, '@Ada go', 1), JSON.stringify([
    { author: speaker, text: '@Ada go' },
    { author: { kind: 'human' }, text: 'n'.repeat(13_000) }
  ]))
  // When everything fits, the snapshot is returned as it was.
  const small = JSON.stringify([{ author: { kind: 'human' }, text: 'old' }, { author: speaker, text: '@Ada go' }])
  assert.equal(withNamingReply(small, speaker, '@Ada go', 1), small)
})

test('withNamingReply shrinks an oversized reply around the @ until its line fits', () => {
  const speaker = { kind: 'bot' as const, botId: 'bob', name: 'Bob' }
  const reply = `${'z'.repeat(20_000)} @Ada ${'w'.repeat(20_000)}`
  const result = withNamingReply('[]', speaker, reply, 20_001)
  const [only] = JSON.parse(result) as { text: string }[]
  assert.ok(result.length <= CATCH_UP_MAX)
  assert.ok(only?.text.includes('@Ada'))
  assert.ok(only?.text.startsWith('…') && only.text.endsWith('…'))
})
