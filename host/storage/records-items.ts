import { z } from 'zod'
import { ASK_STATES, ITEM_EVENT_KINDS, ITEM_TITLE_SOURCES, ITEM_STATUSES, MAIL_STATES } from '../../shared/protocol/enums.ts'
import type { BotItem, ItemEvent } from '../../shared/domain/types.ts'
import { id, ms, QuestionRecordSchema } from './records-primitives.ts'

/* ---------------------------------------------------------------------------------------------
 * items — item + append-only events in one record
 * ------------------------------------------------------------------------------------------- */
export const ItemLinkRecordSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dispatch'),
    ref: id,
    title: z.string().optional(),
    state: z.enum(['working', 'completed', 'failed', 'stopped', 'unknown', 'missing']),
  }),
  z.object({ type: z.literal('pr'), ref: id, url: z.string().optional() }),
  z.object({ type: z.literal('url'), ref: z.string() }),
  z.object({ type: z.literal('handoff'), ref: id, toBotId: id }),
  z.object({ type: z.literal('file'), ref: z.string() }),
])

export const ItemActorRecordSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bot'), botId: id }),
  z.object({ kind: z.literal('human') }),
  z.object({ kind: z.literal('system') }),
])

export const ItemMailRecordSchema = z.object({
  state: z.enum(MAIL_STATES),
  attempts: z.number().int().nonnegative(),
  nextAt: ms.optional(),
})

export const ItemEventRecordSchema = z.object({
  id,
  kind: z.enum(ITEM_EVENT_KINDS),
  actor: ItemActorRecordSchema,
  data: z.record(z.string(), z.unknown()),
  at: ms,
  /** `null` for events that never wake the owner (ADR-8). */
  mail: ItemMailRecordSchema.nullable(),
})
export type ItemEventRecord = z.infer<typeof ItemEventRecordSchema>

export const ItemRecordSchema = z.object({
  id,
  /** Human-facing item number, unique within the room; allocated by host/items. */
  number: z.number().int().positive(),
  roomId: id,
  ownerId: id,
  ownerName: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  doneMeans: z.string().nullable(),
  status: z.enum(ITEM_STATUSES),
  sourcePostId: id.optional(),
  titleSource: z.enum(ITEM_TITLE_SOURCES).default('first-line'),
  links: z.array(ItemLinkRecordSchema),
  /** `questions` is kept so a card write that was interrupted (`opening`) can be re-run at startup. */
  ask: z.object({
    state: z.enum(ASK_STATES),
    questionPostId: id.optional(),
    questions: z.array(QuestionRecordSchema).optional(),
  }).optional(),
  questionPostId: id.optional(),
  version: z.number().int().nonnegative(),
  lastEventId: id,
  events: z.array(ItemEventRecordSchema),
  createdAt: ms,
  updatedAt: ms,
  closedAt: ms.optional(),
  /** Who closed it; a bot may not reopen what its human canceled (domain itemTransition). */
  closedBy: ItemActorRecordSchema.optional(),
})
export type ItemRecord = z.infer<typeof ItemRecordSchema>

export function toItem(record: ItemRecord): BotItem {
  return {
    id: record.id,
    roomId: record.roomId,
    ownerId: record.ownerId,
    title: record.title,
    titleSource: record.titleSource,
    ...(record.sourcePostId === undefined ? {} : { sourcePostId: record.sourcePostId }),
    status: record.status,
    links: record.links,
    ask: record.ask,
    version: record.version,
  }
}

export function toItemEvent(record: ItemEventRecord): ItemEvent {
  return { ...record, mail: record.mail === null ? null : { ...record.mail, nextAt: record.mail.nextAt } }
}
