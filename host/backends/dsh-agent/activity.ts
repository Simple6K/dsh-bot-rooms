/**
 * Design 008 §4.1 ① (K9): the activity signals one `session/event` of a bot turn raises. `tool/call` opens a line
 * and `tool/result` closes it by `callId`; every other event is a heartbeat — dsh has no model-streaming events
 * (`dsh-session types.d.ts:329-347`), so one settled step is the finest grain a turn's idle clock can see.
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import type { BackendSink, TurnActivityEvent } from '../../ports.ts'
import { causeOf } from '../process.ts'
import { toolDetailOf } from '../tool-detail.ts'

/** `tool/call`'s `arguments` is the model's raw JSON string: anything unparsable or not an object simply yields no detail. */
function toolInputOf(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

export function activityEventsOf(event: SessionEvent): TurnActivityEvent[] {
  switch (event.type) {
    case 'tool/call': {
      const detail = toolDetailOf(toolInputOf(event.data.arguments), LIMITS.turnActivityTextMax, (text) => text)
      return [{ type: 'tool-start', callId: String(event.data.callId), name: event.data.name, ...(detail.length === 0 ? {} : { detail }) }]
    }
    case 'tool/result': {
      const message = event.data.message
      return [{ type: 'tool-end', callId: String(message.toolCallId), outcome: event.data.error !== undefined || message.isError === true ? 'failed' : 'done' }]
    }
    default:
      return [{ type: 'heartbeat' }]
  }
}

/**
 * Design 008 K4: `onActivity` is synchronous and must not throw; the listener runs inside the agent scope, so a
 * throwing sink is logged instead of becoming the agent loop's failure.
 */
export function reportActivity(sink: Pick<BackendSink, 'onActivity'>, event: TurnActivityEvent, log: (event: string, data: Record<string, unknown>) => void, botId: string): void {
  try {
    sink.onActivity?.(event)
  } catch (error) {
    log('backend.activitySinkFailed', { botId, reason: causeOf(error) })
  }
}
