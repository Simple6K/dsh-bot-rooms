/**
 * Design 008 §3 / N4–N6: one turn's activity ring — host memory only, tool lines only, bounded. Pure: `turns`
 * owns when it is created (the first signal), frozen (settlement) and evicted (the per-session LRU); the ring
 * only pairs calls by `callId`, keeps the open count and produces the wire DTO.
 */
import type { TurnActivityDto, TurnActivityStepDto } from '../../shared/protocol/dto.ts'
import { toolLineOf } from '../backends/tool-detail.ts'
import type { TurnActivityEvent } from '../ports.ts'

export interface ActivityRing {
  /** false when ignored (a heartbeat, a close without its line, frozen). An empty `callId` on a start takes a ring-local key, so parallel lines never pair up. */
  push(step: TurnActivityEvent, at: number): boolean
  /** Tool calls started and not yet ended — lines shifted out of the bound still count; a close whose line is gone still decrements. 0 once frozen. */
  openCount(): number
  /** Idempotent — the first call wins. Closes lines still running: `done` for a done turn, else `failed`; clears the open table. */
  freeze(ranMs: number | undefined, turnDone: boolean): void
  snapshot(): TurnActivityDto
}

export function createActivityRing(startedAt: number, maxSteps: number, textMax: number): ActivityRing {
  const lines: TurnActivityStepDto[] = []
  /**
   * callId → the line's absolute number (its index plus `dropped`), so a line shifted out of the bound needs no
   * bookkeeping here: its close still finds the entry, sees the line is gone, and decrements (N6 / F3).
   * A start with an empty callId takes a number as its key: a Map never matches a string key against a number,
   * and a close with an empty id is dropped anyway, so such lines never pair.
   */
  const open = new Map<string | number, number>()
  let appended = 0
  let anonymous = 0
  let dropped = 0
  let toolCalls = 0
  let frozen = false
  let ranMs: number | undefined

  return {
    push(step, at) {
      if (frozen || step.type === 'heartbeat') return false
      if (step.type === 'tool-start') {
        toolCalls += 1
        if (maxSteps <= 0) {
          dropped += 1
        } else {
          if (lines.length >= maxSteps) {
            lines.shift()
            dropped += 1
          }
          lines.push({ at, text: toolLineOf(step.name, step.detail ?? '', textMax), state: 'running' })
        }
        open.set(step.callId === '' ? anonymous++ : step.callId, appended)
        appended += 1
        return true
      }
      if (step.callId === '') return false
      const number = open.get(step.callId)
      if (number === undefined) return false
      open.delete(step.callId)
      const line = lines[number - dropped]
      if (line === undefined) return false
      line.state = step.outcome
      return true
    },
    openCount() {
      return open.size
    },
    freeze(runtime, turnDone) {
      if (frozen) return
      frozen = true
      ranMs = runtime
      open.clear()
      for (const line of lines) if (line.state === 'running') line.state = turnDone ? 'done' : 'failed'
    },
    snapshot() {
      return { startedAt, steps: lines.map((line) => ({ ...line })), dropped, toolCalls, ...(ranMs === undefined ? {} : { ranMs }) }
    },
  }
}
