/**
 * Client state tree (design 2.3 view model, 4.3 "client 快照缓存"): everything the panel and the
 * two tabs read. Immutable snapshots replaced by the reducer; React reads them through
 * `useSyncExternalStore`. `atSeq` follows the `/state` snapshot rule (C6): events ≤ atSeq are
 * already in the snapshot and are dropped.
 */
import type { ResourceKind } from '../../shared/protocol/enums.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'
import type { BotDto, DispatchDto, ItemDto, PostDto, ReplyRefDto, RoomDto, RoomSummaryDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'failed'

export interface ClientState {
  readonly connection: ConnectionStatus
  /** Reconnect attempt counter between two successful opens (F19: ≤ 50). */
  readonly reconnectAttempt: number
  readonly epoch: string | undefined
  /** `atSeq` of the last applied `/state` snapshot; undefined before the first one. */
  readonly atSeq: number | undefined
  /** Last seq seen on the wire; the `Last-Event-ID` sent on reconnect. */
  readonly lastSeq: number | undefined
  /** A `/state` fetch is in flight: wire events buffer until it lands (C6). */
  readonly snapshotInFlight: boolean
  /** The host asked for a full refresh (F20 / F30) or a gap / epoch change was detected. */
  readonly needsResync: boolean
  /** Seq of the latest resync request; a snapshot sampled before it does not clear `needsResync`. */
  readonly resyncSeq: number | undefined
  readonly rooms: readonly RoomSummaryDto[]
  readonly bots: readonly BotDto[]
  readonly currentRoomId: string | undefined
  readonly room: RoomDto | undefined
  readonly posts: ReadonlyMap<string, readonly PostDto[]>
  readonly items: ReadonlyMap<string, readonly ItemDto[]>
  readonly turns: ReadonlyMap<string, TurnBoardEntryDto>
  /** The bot reply each room's composer is quoting right now (roomId → quote); cleared when the post is sent. */
  readonly quotes: ReadonlyMap<string, ReplyRefDto>
  /** Worker dispatches of the selected room (BotLight `workerRunning`); empty without a room. */
  readonly dispatches: readonly DispatchDto[]
  /**
   * Design 004 K6 / K7: the latest clear point seen per room (`seq`) and whether the person unfolded it.
   * Recorded from every `RoomDto` that carries a `clearPoint`; the fallback for the frames in which
   * `room` is undefined (`selectRoom` resets it, `/state` has not landed yet) so the stream still folds.
   */
  readonly expandedClears: ReadonlyMap<string, ExpandedClear>
  /** `${kind}:${id | roomId}` entries whose resource must be refetched through `/resource`. */
  readonly dirty: ReadonlySet<string>
  /** Wire events received while no snapshot covers them (bounded to the ring size). */
  readonly pending: readonly SseEventDto[]
  readonly lastPingAt: number | undefined
  readonly error: string | undefined
}

/** Design 004 K7: one room's cached clear point. A new `seq` (the room was cleared again) resets `expanded` to false. */
export interface ExpandedClear {
  readonly seq: number
  readonly expanded: boolean
}

/**
 * The posts of a room the snapshot does not carry. `useClientState` selectors must hand React the
 * same reference for an unchanged value (`useSyncExternalStore` re-renders until two reads agree);
 * a fresh `[]` per read crashed the whole `main` slot with React #185 on the real dsh the first
 * time a room without posts was opened.
 */
export const NO_ITEMS: readonly ItemDto[] = Object.freeze([])
export const NO_POSTS: readonly PostDto[] = Object.freeze([])

/** The same rule for the dispatch list of the selected room: one frozen empty array, never a fresh `[]` per read. */
export const NO_DISPATCHES: readonly DispatchDto[] = Object.freeze([])

export const initialClientState: ClientState = Object.freeze({
  connection: 'idle',
  reconnectAttempt: 0,
  epoch: undefined,
  atSeq: undefined,
  lastSeq: undefined,
  snapshotInFlight: false,
  needsResync: false,
  resyncSeq: undefined,
  rooms: [],
  bots: [],
  currentRoomId: undefined,
  room: undefined,
  posts: new Map(),
  items: new Map(),
  turns: new Map(),
  quotes: new Map(),
  expandedClears: new Map(),
  dispatches: NO_DISPATCHES,
  dirty: new Set(),
  pending: [],
  lastPingAt: undefined,
  error: undefined,
}) as ClientState

export interface DirtyRef {
  readonly kind: ResourceKind
  readonly id: string
}

export function dirtyKey(kind: ResourceKind, id: string): string {
  return `${kind}:${id}`
}

/** Parses a `dirty` entry; `post` refs carry the roomId as `id`. */
export function parseDirtyKey(key: string): DirtyRef | undefined {
  const at = key.indexOf(':')
  if (at <= 0) return undefined
  const kind = key.slice(0, at)
  const id = key.slice(at + 1)
  if (id === '') return undefined
  if (kind === 'post' || kind === 'item' || kind === 'turn' || kind === 'bot' || kind === 'room' || kind === 'dispatch') return { kind, id }
  return undefined
}
