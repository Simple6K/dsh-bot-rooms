/**
 * Feeds the ring from the host (design 4.2 "api 订阅 domain/changed，只入环", F30): the storage
 * domain's `domain/changed` plus the Facade's `rooms.subscribe` / `turns.subscribe` (C18). Every
 * listener is wrapped: a failure is logged and turned into a bus fault (clients resync), never
 * rethrown at dsh.
 */
import type { DomainChanged } from './domain-change.ts'
import type { Facade } from '../facade.ts'
import type { Turn } from '../../shared/domain/types.ts'
import type { ResourceKind } from '../../shared/protocol/enums.ts'
import type { RoomSummaryDto, TurnActivityDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import { STORAGE_DOMAIN } from '../../shared/protocol/constants.ts'
import { turnOperationIdOf } from '../storage/records.ts'
import type { EventBus, RingInput } from './eventBus.ts'
import type { TurnLine } from '../turns/lines.ts'

/** Tables with a client-visible resource (design 4.2 `kind=`); `mails`, `commands`, `allowlist`, `backends` have none. */
const TABLE_KIND: Readonly<Record<string, ResourceKind>> = {
  posts: 'post',
  items: 'item',
  turns: 'turn',
  bots: 'bot',
  rooms: 'room',
  dispatches: 'dispatch',
}

/** dsh unit names reject `-` (host/storage/spec.ts `STORAGE_DOMAIN_NAME`); the event carries that name. */
export const STORAGE_DOMAIN_NAME = STORAGE_DOMAIN.replaceAll('-', '_')

/** `chunkKey(roomId, n)` of host/storage/records.ts: `<roomId>_<n>`. */
const CHUNK_KEY = /^(.+)_(\d+)$/u

/**
 * Translates one storage change into a ring event. A `posts` record is a chunk of one room
 * (`<roomId>_<n>`), so its write marks the room's post list; a `turns` record is keyed by
 * `turnKey(operationId)` and goes out as the operationId (#36: the client refetches by it and
 * clears its dirty mark by what comes back); every other table is keyed by resource id. Returns
 * undefined for other domains and tables without a client resource.
 * A deletion carries `removed: true` for every kind (design 002): the client drops the record
 * instead of refetching a gone one.
 */
export function resourceOf(change: DomainChanged, domain: string = STORAGE_DOMAIN_NAME): RingInput | undefined {
  if (change.domain !== domain) return undefined
  const kind = TABLE_KIND[change.table]
  if (kind === undefined) return undefined
  const removed = change.operation === 'deleted' ? { removed: true as const } : {}
  if (kind === 'post') {
    const match = CHUNK_KEY.exec(change.key)
    return { type: 'change', kind, roomId: match === null ? change.key : match[1] ?? change.key, ...removed }
  }
  return { type: 'change', kind, id: kind === 'turn' ? turnOperationIdOf(change.key) : change.key, ...removed }
}

export interface EventSource {
  on(name: 'domain/changed', listener: (change: DomainChanged) => void): () => unknown
}

/** Subscribes `domain/changed` for our domain; each hit is enqueued, a failure becomes a bus fault (F30). */
export function subscribeDomain(ctx: EventSource, bus: EventBus): () => void {
  const dispose = ctx.on('domain/changed', (change) => {
    try {
      const event = resourceOf(change)
      if (event !== undefined) bus.publish(event)
    } catch (error) {
      console.error(`bot-rooms.subscribe: domain/changed ${change.table}/${change.key} failed: ${String(error)}`)
      bus.fault(error)
    }
  })
  return () => { void dispose() }
}

function roomSummaryDto(summary: {
  readonly id: string; readonly name: string; readonly memberCount: number; readonly replyMode: RoomSummaryDto['replyMode']
  readonly designatedBotId: string | undefined; readonly defaultWorkingDir: string | undefined; readonly unread: number
  readonly postCount: number; readonly lastSeq: number; readonly lastAt: number | undefined
}): RoomSummaryDto {
  return {
    id: summary.id, name: summary.name, memberCount: summary.memberCount, replyMode: summary.replyMode,
    ...(summary.designatedBotId === undefined ? {} : { designatedBotId: summary.designatedBotId }),
    ...(summary.defaultWorkingDir === undefined ? {} : { defaultWorkingDir: summary.defaultWorkingDir }),
    unread: summary.unread, postCount: summary.postCount, lastSeq: summary.lastSeq,
    ...(summary.lastAt === undefined ? {} : { lastAt: summary.lastAt }),
  }
}

/**
 * `since` is the wall clock when the board heard this state; `updatedAt` comes from the stored record; `activity` is the turn's ring (design 008 K6);
 * `line` spreads the memory-only `fork` / `queuedReason` keys (design 011 N3 / F7), absent when the turn has neither.
 */
function turnBoardEntry(turn: Turn, state: TurnBoardEntryDto['state'], since: number, updatedAt: number | undefined, activity: TurnActivityDto | undefined, line: TurnLine | undefined): TurnBoardEntryDto {
  return {
    operationId: turn.operationId, roomId: turn.roomId, botId: turn.botId, state,
    ...(turn.trigger.kind === 'post' ? { postId: turn.trigger.postId } : {}),
    since,
    // The stored record's own clock; `since` is when this process heard the state.
    updatedAt: updatedAt ?? since,
    // Design 008 K6: the ring as the Facade holds it now — live or frozen; no key at all when the turn has none.
    ...(activity === undefined ? {} : { activity }),
    ...(line === undefined ? {} : line),
  }
}

export interface FacadeSubscriptionOptions {
  readonly now?: (() => number) | undefined
}

/** Subscribes the non-persistent sources (RoomIndex summaries, turn board states) and pushes each into the ring. */
export function subscribeFacade(facade: Pick<Facade, 'rooms' | 'turns'>, bus: EventBus, options: FacadeSubscriptionOptions = {}): () => void {
  const now = options.now ?? (() => Date.now())
  const push = (event: RingInput, what: string): void => {
    try {
      bus.publish(event)
    } catch (error) {
      console.error(`bot-rooms.subscribe: ${what} failed: ${String(error)}`)
      bus.fault(error)
    }
  }
  const unsubscribeRooms = facade.rooms.subscribe((summary) => {
    push({ type: 'change', kind: 'room', id: summary.id, summary: roomSummaryDto(summary) }, `room summary ${summary.id}`)
  })
  const unsubscribeTurns = facade.turns.subscribe((turnOpId, state) => {
    const turn = facade.turns.get(turnOpId)
    // Without the record (already removed) the client refetches `kind=turn` and gets nothing; still a valid invalidation.
    const entry = turn === undefined ? undefined : turnBoardEntry(turn, state, now(), facade.turns.updatedAtOf(turn.operationId), facade.turns.activityOf(turnOpId), facade.turns.lineOf(turnOpId))
    push({ type: 'change', kind: 'turn', id: turnOpId, ...(entry === undefined ? {} : { turn: entry }) }, `turn ${turnOpId}`)
  })
  return () => {
    unsubscribeRooms()
    unsubscribeTurns()
  }
}
