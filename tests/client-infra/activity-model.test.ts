/**
 * client/stream/activityModel (design 008 §4.3, K10): the pure half of the turn activity view — the duration
 * format, the summary copy per settled state, the stopwatch base, and the reference rules that keep
 * `memo(Message)` and the entry selector stable under the 1/s activity pushes.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createFailedTurnsIndex, formatDuration, hasStepList, NO_TURNS, runningElapsedMs, summaryPartsOf } from '../../client/stream/activityModel.ts'
import { DICTIONARY, type BotRoomsLocaleKey, type BotRoomsTranslate } from '../../client/locale.ts'
import type { TurnActivityDto, TurnActivityStepDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

// The host interpolates `{name}`-style params; the test does the same against the zh dictionary.
const t: BotRoomsTranslate = (key, params) => DICTIONARY.zh[key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params?.[name] ?? ''))
const text = (key: BotRoomsLocaleKey, params?: Record<string, unknown>): string => t(key, params)

const step = (at: number, state: TurnActivityStepDto['state']): TurnActivityStepDto => ({ at, text: `tool: Bash · cmd ${String(at)}`, state })
const ring = (steps: TurnActivityDto['steps'], extra: Partial<TurnActivityDto> = {}): TurnActivityDto => ({ startedAt: 1_000, steps, dropped: 0, toolCalls: steps.length, ...extra })
const turnsOf = (...entries: readonly TurnBoardEntryDto[]): ReadonlyMap<string, TurnBoardEntryDto> => new Map(entries.map((item) => [item.operationId, item]))
const entry = (state: TurnBoardEntryDto['state'], activity: TurnActivityDto | undefined, since = 2_000): TurnBoardEntryDto =>
  ({ operationId: 'op1', roomId: 'r1', botId: 'b1', state, postId: 'p2', since, updatedAt: since, ...(activity === undefined ? {} : { activity }) })

test('formatDuration: seconds, minutes + seconds, hours + minutes; floored; a negative reading (client clock behind) reads 0', () => {
  assert.equal(formatDuration(0, t), '0 秒')
  assert.equal(formatDuration(42_000, t), '42 秒')
  assert.equal(formatDuration(59_999, t), '59 秒')
  assert.equal(formatDuration(60_000, t), '1 分 0 秒')
  assert.equal(formatDuration(1_001_999, t), '16 分 41 秒')
  assert.equal(formatDuration(3_600_000, t), '1 小时 0 分')
  assert.equal(formatDuration(6 * 3_600_000 + 9 * 60_000 + 59_999, t), '6 小时 9 分')
  assert.equal(formatDuration(-5_000, t), '0 秒')
  // en carries the same three keys with the same placeholders (locale parity is asserted in locale.test.ts).
  const en: BotRoomsTranslate = (key, params) => DICTIONARY.en[key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params?.[name] ?? ''))
  assert.equal(formatDuration(3_723_000, en), '1h 2m')
  assert.equal(formatDuration(3_723_000, t), '1 小时 2 分')
})

test('the running stopwatch reads activity.startedAt, never entry.since (every push resets since to now())', () => {
  const activity = ring([step(1_000, 'running')])
  const justPushed = entry('delivered', activity, 43_000)
  assert.equal(runningElapsedMs(justPushed, 43_000), 42_000, 'a push that moved `since` to now does not reset the clock')
  assert.equal(runningElapsedMs(entry('delivered', activity, 2_000), 43_000), 42_000, 'the same ring, another `since`: the same reading')
  assert.equal(runningElapsedMs(entry('delivered', activity), 1_000), 0)
})

test('summary parts: done with ranMs and tool calls, done without ranMs, done without tool calls, failed, cancelled; running / unknown say nothing', () => {
  const done = ring([step(1_000, 'done'), step(2_000, 'done')], { ranMs: 42_000 })
  assert.deepEqual(summaryPartsOf('done', done, t), [{ key: 'activity.doneIn', params: { duration: '42 秒' } }, { key: 'activity.toolCalls', params: { count: 2 } }])
  assert.equal(summaryPartsOf('done', done, t).map((part) => text(part.key, part.params)).join(' · '), '已完成，用时 42 秒 · 2 次工具调用')
  // No ranMs (cancelled before deliver returned): the duration phrase gives way to 「已完成」; the tool count stays.
  const bare = [{ key: 'activity.done', params: {} }, { key: 'activity.toolCalls', params: { count: 1 } }]
  assert.deepEqual(summaryPartsOf('done', ring([step(1_000, 'done')]), t), bare)
  assert.deepEqual(summaryPartsOf('done', ring([step(1_000, 'done')], { ranMs: undefined }), t), bare)
  assert.equal(summaryPartsOf('done', ring([step(1_000, 'done')]), t).map((part) => text(part.key, part.params)).join(' · '), '已完成 · 1 次工具调用')
  assert.deepEqual(summaryPartsOf('done', ring([], { ranMs: 42_000 }), t), [{ key: 'activity.doneIn', params: { duration: '42 秒' } }], 'a turn with a ring but no tool line')
  // 「N 步」 counts every tool call, dropped ones included — the number the running header showed.
  const failed = ring([step(1_000, 'failed')], { dropped: 2, toolCalls: 3 })
  assert.deepEqual(summaryPartsOf('failed', failed, t), [{ key: 'activity.failed', params: { count: 3 } }])
  assert.equal(text('activity.failed', { count: 3 }), '处理失败 · 3 步')
  assert.deepEqual(summaryPartsOf('cancelled', failed, t), [{ key: 'activity.stopped', params: { count: 3 } }])
  assert.equal(text('activity.stopped', { count: 3 }), '已停止 · 3 步')
  for (const state of ['reserved', 'delivered', 'unknown'] as const) assert.deepEqual(summaryPartsOf(state, failed, t), [], `${state}: no summary line`)
  // A ring with no tool call (a turn that only streamed text, then failed / was cancelled) counts nothing: the
  // notice already says why it ended, and 「处理失败 · 0 步」 over an empty list would only add a toggle to nowhere.
  const textOnly = ring([], { ranMs: 42_000 })
  assert.equal(textOnly.toolCalls, 0)
  for (const state of ['failed', 'cancelled'] as const) assert.deepEqual(summaryPartsOf(state, textOnly, t), [], `${state} without a tool call: no summary line`)
  assert.deepEqual(summaryPartsOf('done', textOnly, t), [{ key: 'activity.doneIn', params: { duration: '42 秒' } }], 'a done turn keeps its 「已完成，用时」 line')
  // The list is shown only when it has something: a line, or the 「更早的 N 步已省略」 row.
  assert.equal(hasStepList(textOnly), false)
  assert.equal(hasStepList(ring([step(1_000, 'done')])), true)
  assert.equal(hasStepList(failed), true, 'dropped lines count too: the omitted row still lists')
  // The running header's 「第 N 步」 segment is the same toolCalls number.
  assert.equal(text('activity.step', { count: 3 }), '第 3 步')
})

test('the failed-turns index hands out the same arrays while the entries are the same references, and only the changed post\'s array changes', () => {
  const indexOf = createFailedTurnsIndex()
  const failedA: TurnBoardEntryDto = { ...entry('failed', undefined), operationId: 'op-a', postId: 'pa' }
  const failedB: TurnBoardEntryDto = { ...entry('unknown', undefined), operationId: 'op-b', postId: 'pb' }
  const done: TurnBoardEntryDto = { ...entry('done', undefined), operationId: 'op-done', postId: 'pa' }
  const first = indexOf(turnsOf(failedA, failedB, done))
  assert.equal(first.get('pa'), first.get('pa'))
  assert.deepEqual(first.get('pa'), [failedA])
  assert.deepEqual(first.get('pb'), [failedB])
  assert.equal(first.has('pc'), false, 'a post without a failed turn: the stream falls back to NO_TURNS')
  // An activity push copies the map (reducer case 'turn') with the same entry references.
  const pushed = turnsOf(failedA, failedB, { ...done, activity: ring([step(3, 'running')]) })
  const second = indexOf(pushed)
  assert.equal(second.get('pa'), first.get('pa'), 'same entries in → same array out')
  assert.equal(second.get('pb'), first.get('pb'))
  // One entry changed: only that post's array changes.
  const failedA2 = { ...failedA, state: 'failed' as const, since: 9 }
  const third = indexOf(turnsOf(failedA2, failedB, done))
  assert.notEqual(third.get('pa'), second.get('pa'))
  assert.deepEqual(third.get('pa'), [failedA2])
  assert.equal(third.get('pb'), second.get('pb'), 'the other post keeps its array')
  // A turn that went from failed to done (retried) leaves its post without a failed turn again.
  const fourth = indexOf(turnsOf({ ...failedA2, state: 'done' }, failedB))
  assert.equal(fourth.has('pa'), false)
  assert.equal(NO_TURNS.length, 0)
  // Two failed turns of one post (a retried turn that failed again under another opId) stay in map order.
  const fifth = indexOf(turnsOf(failedA2, { ...failedB, postId: 'pa' }))
  assert.deepEqual(fifth.get('pa'), [failedA2, { ...failedB, postId: 'pa' }])
})
