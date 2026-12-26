/**
 * client/stream/activityModel (design 008 §4.3, K10): the pure half of the turn activity view — what the
 * running block and the after-turn summary line say, how long the stopwatch reads, and the reference rules
 * that let `memo(Message)` hold under the 1/s activity pushes. Pure so the copy and the reference rules are
 * testable without a DOM (Node loads no `.tsx` here, and the primitives need `window`).
 */
import type { TurnActivityDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsLocaleKey, BotRoomsTranslate } from '../locale.ts'
import type { CommandInput } from '../store/controller.ts'

/** One translated run of the summary line; the component joins the parts with 「 · 」. */
export interface SummaryPart {
  readonly key: BotRoomsLocaleKey
  readonly params: Readonly<Record<string, unknown>>
}

const NO_PARAMS: Readonly<Record<string, unknown>> = Object.freeze({})
const NO_PARTS: readonly SummaryPart[] = Object.freeze([])
export const NO_TURNS: readonly TurnBoardEntryDto[] = Object.freeze([])

/** `{n} 秒` / `{n} 分 {s} 秒` / `{n} 小时 {m} 分`, floored; a negative reading (client clock behind the host's) reads 0. */
export function formatDuration(ms: number, t: BotRoomsTranslate): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  if (seconds < 60) return t('activity.seconds', { n: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('activity.minutesSeconds', { n: minutes, s: seconds % 60 })
  return t('activity.hoursMinutes', { n: Math.floor(minutes / 60), m: minutes % 60 })
}

/**
 * The running stopwatch reads `activity.startedAt` (the attempt's `deliveredAt`), never `entry.since`:
 * both exits pass `now()` on every push, so a 1/s push would reset `since` every second and the clock would
 * read 0 forever. `since` is only the fallback for an entry without a ring, which never reaches the block.
 */
export function runningElapsedMs(entry: TurnBoardEntryDto, now: number): number {
  return now - (entry.activity?.startedAt ?? entry.since)
}

/**
 * Whether the step list has anything to show (a line, or the 「更早的 N 步已省略」 row): a ring exists from the
 * first signal of any kind, so a turn that only streamed text has a ring with no tool line — no toggle then.
 */
export function hasStepList(activity: TurnActivityDto): boolean {
  return activity.steps.length + activity.dropped > 0
}

/**
 * The summary line of a settled turn: done → 「已完成，用时 {duration}」 (「已完成」 without a `ranMs`) plus
 * 「{count} 次工具调用」 when there was one; failed / cancelled → 「{count} 步」 (every tool call, dropped ones
 * included, the same number the running header showed) — nothing when the turn made no tool call: the notice
 * already says why it ended, and 「处理失败 · 0 步」 over an empty list says nothing. Any other state says nothing.
 */
export function summaryPartsOf(state: TurnBoardEntryDto['state'], activity: TurnActivityDto, t: BotRoomsTranslate): readonly SummaryPart[] {
  if (state === 'done') {
    const head: SummaryPart = activity.ranMs === undefined
      ? { key: 'activity.done', params: NO_PARAMS }
      : { key: 'activity.doneIn', params: { duration: formatDuration(activity.ranMs, t) } }
    return activity.toolCalls > 0 ? [head, { key: 'activity.toolCalls', params: { count: activity.toolCalls } }] : [head]
  }
  // A ring with no tool call (a turn that only streamed text) has no 「N 步」 to count.
  if (activity.toolCalls === 0) return NO_PARTS
  if (state === 'failed') return [{ key: 'activity.failed', params: { count: activity.toolCalls } }]
  if (state === 'cancelled') return [{ key: 'activity.stopped', params: { count: activity.toolCalls } }]
  return NO_PARTS
}

/**
 * Design 011 §4.5: the 「分叉 n」 badge part of a fork turn's head — only when `entry.fork` is there. The key is host
 * memory (`lineOf`, N3): absent on a trunk turn, on a reserved entry and on every entry after a restart, and the
 * client does nothing about that (the badge simply goes away).
 */
export function forkPartOf(entry: Pick<TurnBoardEntryDto, 'fork'>): SummaryPart | undefined {
  return entry.fork === undefined ? undefined : { key: 'activity.fork', params: { n: entry.fork } }
}

/** The three `queuedReason` values → their placeholder sentence (design 011 分歧三); `trunk-busy` is the neutral one. */
const QUEUED_KEYS: Readonly<Record<NonNullable<TurnBoardEntryDto['queuedReason']>, BotRoomsLocaleKey>> = {
  'no-fork': 'stream.queuedNoFork',
  'lines-full': 'stream.queuedLinesFull',
  'trunk-busy': 'stream.queuedTrunkBusy',
}

/**
 * The placeholder sentence of a running row (design 011 §4.5): a reserved turn waiting behind a busy trunk with a
 * reason says why (`{name} 的主线在忙 · 排队中（…）`); every other row — a delivered turn without a ring, a reserved
 * turn the host gave no reason, a fork whose open is in flight — keeps today's 「{name} 思考中」. Every key takes `{name}`.
 */
export function placeholderKeyOf(entry: Pick<TurnBoardEntryDto, 'state' | 'queuedReason'>): BotRoomsLocaleKey {
  return entry.state === 'reserved' && entry.queuedReason !== undefined ? QUEUED_KEYS[entry.queuedReason] : 'stream.thinking'
}

/**
 * #27: the 「停止」 a running row offers. The host's `turn.cancel` aborts a delivered turn and settles a reserved
 * one, so every row the stream lists as running is stoppable; a terminal row offers nothing. Pure, so the gate is
 * testable without a DOM.
 */
export function stopTurnCommandOf(entry: Pick<TurnBoardEntryDto, 'state' | 'operationId'>): CommandInput | undefined {
  return entry.state === 'reserved' || entry.state === 'delivered' ? { type: 'turn.cancel', operationId: entry.operationId } : undefined
}

/**
 * Groups the failed / unknown entries by the post that caused them, keeping the previous arrays whose entries
 * are the same references: an activity push copies the whole `turns` map (`reducer.ts` case `'turn'`), and a
 * fresh array per push would defeat `memo(Message)` for every bot post with a failed turn.
 */
export interface FailedTurnsIndex {
  (turns: ReadonlyMap<string, TurnBoardEntryDto>): ReadonlyMap<string, readonly TurnBoardEntryDto[]>
}

function sameEntries(a: readonly TurnBoardEntryDto[], b: readonly TurnBoardEntryDto[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

export function createFailedTurnsIndex(): FailedTurnsIndex {
  let previous: ReadonlyMap<string, readonly TurnBoardEntryDto[]> = new Map()
  return (turns) => {
    const next = new Map<string, readonly TurnBoardEntryDto[]>()
    for (const entry of turns.values()) {
      if (entry.postId === undefined || (entry.state !== 'failed' && entry.state !== 'unknown')) continue
      const kept = next.get(entry.postId)
      if (kept === undefined) next.set(entry.postId, [entry])
      else next.set(entry.postId, [...kept, entry])
    }
    for (const [postId, inputs] of next) {
      const before = previous.get(postId)
      if (before !== undefined && sameEntries(before, inputs)) next.set(postId, before)
    }
    previous = next
    return next
  }
}
