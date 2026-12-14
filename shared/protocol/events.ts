/**
 * SSE events (design 4.2, 4.4, F20, F30). One ring buffer, one cursor per connection.
 * Wire shape: `id: <epoch>:<seq>`, `event: <type>`, `data: <json>`.
 */
import { z } from 'zod'
import { RESOURCE_KINDS } from './enums.ts'
import { RoomSummaryDtoSchema, TurnBoardEntryDtoSchema } from './dto.ts'

const seq = z.number().int().nonnegative()

/** Marks a `(kind, id)` — or `(post, roomId)` — as stale in the client store; the store refetches. */
export const ChangeEventDtoSchema = z.object({
  type: z.literal('change'),
  epoch: z.string(),
  seq,
  kind: z.enum(RESOURCE_KINDS),
  /** Resource id for every kind except `post` (keyed by `roomId`). */
  id: z.string().optional(),
  roomId: z.string().optional(),
  /** `kind='room'` is not persisted: the summary rides the event (design 4.2). */
  summary: RoomSummaryDtoSchema.optional(),
  /** `kind='turn'` is not persisted: the board entry rides the event. */
  turn: TurnBoardEntryDtoSchema.optional(),
  /**
   * Design 002: the record is gone for good (a deleted room / bot and everything that went with it).
   * The client drops it from its caches and never refetches it — a refetch would 400 per record.
   */
  removed: z.literal(true).optional(),
})
export type ChangeEventDto = z.infer<typeof ChangeEventDtoSchema>

/** Sent when a cursor fell behind the ring's oldest event (F20); the client refetches `/state`. */
export const ResyncEventDtoSchema = z.object({
  type: z.literal('resync'),
  epoch: z.string(),
  seq,
})
export type ResyncEventDto = z.infer<typeof ResyncEventDtoSchema>

/** Keep-alive frame so a quiet host still proves the stream is alive (design S0 signal). */
export const PingEventDtoSchema = z.object({
  type: z.literal('ping'),
  epoch: z.string(),
  seq,
  at: z.number().int().nonnegative(),
})
export type PingEventDto = z.infer<typeof PingEventDtoSchema>

export const SseEventDtoSchema = z.discriminatedUnion('type', [ChangeEventDtoSchema, ResyncEventDtoSchema, PingEventDtoSchema])
export type SseEventDto = z.infer<typeof SseEventDtoSchema>
export type SseEventType = SseEventDto['type']

export interface EventId {
  readonly epoch: string
  readonly seq: number
}

export function eventId(epoch: string, at: number): string {
  return `${epoch}:${at}`
}

/** Returns undefined for a malformed or negative `Last-Event-ID`; the caller then resyncs. */
export function parseEventId(value: string | null | undefined): EventId | undefined {
  if (value === null || value === undefined) return undefined
  const at = value.lastIndexOf(':')
  if (at <= 0 || at === value.length - 1) return undefined
  const seqText = value.slice(at + 1)
  if (!/^\d+$/u.test(seqText)) return undefined
  return { epoch: value.slice(0, at), seq: Number(seqText) }
}

/** Serialize one event as an SSE frame; `event:` carries the discriminator so listeners can filter. */
export function sseFrame(event: SseEventDto): string {
  const id = eventId(event.epoch, event.seq)
  return `id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}
