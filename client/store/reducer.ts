/**
 * Pure state transitions (design 4.2 read path, C6). Nothing here does IO: the controller feeds
 * `/state` snapshots, wire events and `/resource` pages in, React reads the result out.
 */
import { EVENT_BUS_RING } from '../../shared/protocol/constants.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'
import type {
  DispatchDto, ItemDto, PostDto, ReplyRefDto, ResourcePage, RoomDto, RoomSummaryDto, StateDto, TurnBoardEntryDto, TurnDto,
} from '../../shared/protocol/dto.ts'
import { dirtyKey, initialClientState, NO_DISPATCHES, type ClientState, type ExpandedClear } from './state.ts'

/**
 * Design 004 §4.4 / K7: every `RoomDto` that carries a `clearPoint` records `{ seq, expanded: false }` for its
 * room; the same `seq` as the cached one keeps the same reference (and the person's `expanded` flag), a new
 * seq (cleared again) is folded again. A room without a clear point leaves the map alone — the entry of an
 * earlier clear point is never dropped by a DTO, only by `dropRoom` (a clear cannot be undone host-side).
 */
function recordClearPoint(cached: ReadonlyMap<string, ExpandedClear>, room: RoomDto | undefined): ReadonlyMap<string, ExpandedClear> {
  const seq = room?.clearPoint?.seq
  if (room === undefined || seq === undefined || cached.get(room.id)?.seq === seq) return cached
  return new Map(cached).set(room.id, { seq, expanded: false })
}

function upsert<T>(list: readonly T[], item: T, key: (entry: T) => string): readonly T[] {
  const index = list.findIndex((entry) => key(entry) === key(item))
  if (index < 0) return [...list, item]
  if (list[index] === item) return list
  return [...list.slice(0, index), item, ...list.slice(index + 1)]
}

/** Union by `seq`, oldest first: the tail page keeps posts the client already paged in. */
export function mergePosts(existing: readonly PostDto[], incoming: readonly PostDto[]): readonly PostDto[] {
  if (existing.length === 0) return [...incoming]
  if (incoming.length === 0) return existing
  const bySeq = new Map<number, PostDto>()
  for (const post of existing) bySeq.set(post.seq, post)
  for (const post of incoming) bySeq.set(post.seq, post)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

/** Marks a snapshot fetch in flight: wire events buffer until `applySnapshot` lands (C6). */
export function beginSnapshot(state: ClientState): ClientState {
  return { ...state, snapshotInFlight: true, pending: [] }
}

/**
 * Applies `/state`: replaces the trees, then replays buffered events newer than `atSeq`. Without a
 * `roomId` (nothing selected yet) only the global part lands: bots, room summaries, watermarks.
 */
export function applySnapshot(state: ClientState, snapshot: StateDto, roomId?: string): ClientState {
  const sameEpoch = state.epoch === undefined || state.epoch === snapshot.epoch
  const pending = sameEpoch ? state.pending : []
  const posts = new Map(state.posts)
  const items = new Map(state.items)
  const turns = new Map<string, TurnBoardEntryDto>(state.turns)
  if (roomId !== undefined) {
    posts.set(roomId, snapshot.posts)
    items.set(roomId, snapshot.items)
    for (const [key, entry] of turns) if (entry.roomId === roomId) turns.delete(key)
  }
  for (const entry of snapshot.turns) turns.set(entry.operationId, entry)
  let next: ClientState = {
    ...state,
    epoch: snapshot.epoch,
    atSeq: snapshot.atSeq,
    snapshotInFlight: false,
    // A resync newer than this snapshot means events it never saw were lost: one more fetch follows.
    needsResync: sameEpoch && (state.resyncSeq ?? 0) > snapshot.atSeq,
    resyncSeq: sameEpoch ? state.resyncSeq : undefined,
    rooms: snapshot.rooms,
    bots: snapshot.bots,
    ...(roomId === undefined ? {} : { currentRoomId: state.currentRoomId ?? roomId, room: snapshot.room }),
    posts,
    items,
    turns,
    // Design 004 K6: the snapshot's RoomDto carries the clear point; `/state` is also the reconnect fallback (F17).
    expandedClears: recordClearPoint(state.expandedClears, snapshot.room),
    // The selected room's dispatches replace the previous room's; a snapshot without them (no room) keeps the list.
    ...(roomId !== undefined && snapshot.dispatches !== undefined ? { dispatches: snapshot.dispatches } : {}),
    pending: [],
    error: undefined,
  }
  // Design 002 fallback for a lost `removed` event (or a deletion that raced this fetch): the
  // selected room is not in the snapshot's room list, so nothing is selected any more.
  const selected = next.currentRoomId
  if (selected !== undefined && !next.rooms.some((room) => room.id === selected)) next = dropRoom(next, selected)
  // Buffered change events bypass the watermark check (their seq already moved `lastSeq`).
  let expected = snapshot.atSeq
  for (const event of [...pending].sort((a, b) => a.seq - b.seq)) {
    if (event.seq <= snapshot.atSeq || event.type !== 'change') continue
    if (event.seq > expected + 1) next = { ...next, needsResync: true }
    expected = event.seq
    next = applyChange({ ...next, lastSeq: Math.max(next.lastSeq ?? 0, event.seq) }, event)
  }
  return next
}

/** No-room adoption of a resync: nothing is cached, so the cursor simply jumps to the resync seq. */
export function adoptResyncSeq(state: ClientState, seq: number): ClientState {
  return { ...state, atSeq: Math.max(state.atSeq ?? 0, seq), lastSeq: Math.max(state.lastSeq ?? 0, seq), needsResync: false, resyncSeq: undefined, snapshotInFlight: false, pending: [] }
}

export function applyEvent(state: ClientState, event: SseEventDto): ClientState {
  if (state.epoch === undefined) state = { ...state, epoch: event.epoch }
  else if (event.epoch !== state.epoch) {
    // The host restarted (random epoch, seq restarts): drop the watermarks or every new event would look old.
    return { ...state, epoch: event.epoch, lastSeq: undefined, atSeq: undefined, resyncSeq: undefined, pending: [], needsResync: true, error: 'host restarted; refreshing' }
  }
  if (event.type === 'resync') return { ...state, needsResync: true, resyncSeq: Math.max(state.resyncSeq ?? 0, event.seq) }
  if (event.type === 'ping') return { ...state, lastPingAt: event.at }
  const watermark = Math.max(state.lastSeq ?? -1, state.atSeq ?? -1)
  // Already covered (duplicate, replay, or inside the snapshot) → drop.
  if (event.seq <= watermark) return state
  // A jump past the watermark means a frame never reached us; only a snapshot can repair it.
  const gap = watermark >= 0 && event.seq > watermark + 1
  const next: ClientState = { ...state, lastSeq: event.seq, needsResync: state.needsResync || gap }
  if (state.atSeq === undefined || state.snapshotInFlight) {
    if (state.pending.length >= EVENT_BUS_RING) return { ...next, needsResync: true }
    return { ...next, pending: [...state.pending, event] }
  }
  return applyChange(next, event)
}

function applyChange(state: ClientState, event: Extract<SseEventDto, { type: 'change' }>): ClientState {
  if (event.removed === true) return applyRemoved(state, event)
  const dirty = new Set(state.dirty)
  switch (event.kind) {
    case 'post':
      dirty.add(dirtyKey('post', event.roomId ?? ''))
      return { ...state, dirty }
    case 'item':
      dirty.add(dirtyKey('item', event.id ?? ''))
      return { ...state, dirty }
    case 'dispatch':
      // State / progress live on the worker card post; the dispatch record itself is refetched for BotLight `workerRunning`.
      dirty.add(dirtyKey('dispatch', event.id ?? ''))
      return { ...state, dirty }
    case 'bot':
      dirty.add(dirtyKey('bot', event.id ?? ''))
      return { ...state, dirty }
    case 'room': {
      if (event.id === state.currentRoomId) dirty.add(dirtyKey('room', event.id ?? ''))
      if (event.summary === undefined) {
        dirty.add(dirtyKey('room', event.id ?? ''))
        return { ...state, dirty }
      }
      return { ...state, dirty, rooms: upsert(state.rooms, event.summary, (room) => room.id) }
    }
    case 'turn': {
      if (event.turn === undefined) {
        dirty.add(dirtyKey('turn', event.id ?? ''))
        return { ...state, dirty }
      }
      const turns = new Map(state.turns)
      turns.set(event.turn.operationId, event.turn)
      return { ...state, dirty, turns }
    }
  }
}

/**
 * Design 002: a `removed` event means the record is gone for good (a deleted room / bot and the
 * records that went with it). It never marks dirty — the refetch would 400 once per record and be
 * retried five times — the record leaves the caches here instead.
 */
function applyRemoved(state: ClientState, event: Extract<SseEventDto, { type: 'change' }>): ClientState {
  switch (event.kind) {
    case 'room': return event.id === undefined ? state : dropRoom(state, event.id)
    case 'bot': return event.id === undefined ? state : dropBot(state, event.id)
    case 'turn': return dropTurn(state, event.id)
    case 'item': return dropItem(state, event.id)
    case 'dispatch': return dropDispatch(state, event.id)
    case 'post': return event.roomId === undefined ? state : dropPosts(state, event.roomId)
  }
}

function withoutKeys<K, V>(map: ReadonlyMap<K, V>, keys: readonly K[]): ReadonlyMap<K, V> {
  if (!keys.some((key) => map.has(key))) return map
  const next = new Map(map)
  for (const key of keys) next.delete(key)
  return next
}

function withoutKey<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  return withoutKeys(map, [key])
}

function withoutDirty(dirty: ReadonlySet<string>, keys: readonly string[]): ReadonlySet<string> {
  let next: Set<string> | undefined
  for (const key of keys) {
    if (!dirty.has(key)) continue
    next ??= new Set(dirty)
    next.delete(key)
  }
  return next ?? dirty
}

/** The dirty marks of everything under `roomId`: a refetch of a deleted record can only fail. */
function dirtyKeysOfRoom(state: ClientState, roomId: string): string[] {
  const keys = [dirtyKey('room', roomId), dirtyKey('post', roomId)]
  for (const [operationId, entry] of state.turns) if (entry.roomId === roomId) keys.push(dirtyKey('turn', operationId))
  for (const item of state.items.get(roomId) ?? []) keys.push(dirtyKey('item', item.id))
  for (const dispatch of state.dispatches) if (dispatch.roomId === roomId) keys.push(dirtyKey('dispatch', dispatch.id))
  return keys
}

/**
 * The room leaves the list; when it is the selected one, the selection and everything cached for
 * it go too (posts / items / turns / quotes / dispatches) — the centre column falls back to 「选择左侧房间」.
 */
export function dropRoom(state: ClientState, roomId: string): ClientState {
  const current = state.currentRoomId === roomId
  const posts = withoutKey(state.posts, roomId)
  const items = withoutKey(state.items, roomId)
  const quotes = withoutKey(state.quotes, roomId)
  const expandedClears = withoutKey(state.expandedClears, roomId)
  const ownTurns = [...state.turns].filter(([, entry]) => entry.roomId === roomId).map(([operationId]) => operationId)
  const turns = ownTurns.length === 0 ? state.turns : withoutKeys(state.turns, ownTurns)
  const rooms = state.rooms.some((room) => room.id === roomId) ? state.rooms.filter((room) => room.id !== roomId) : state.rooms
  const dirty = withoutDirty(state.dirty, dirtyKeysOfRoom(state, roomId))
  if (!current && rooms === state.rooms && posts === state.posts && items === state.items && quotes === state.quotes && expandedClears === state.expandedClears && turns === state.turns && dirty === state.dirty) return state
  return {
    ...state,
    rooms,
    posts,
    items,
    turns,
    quotes,
    expandedClears,
    dirty,
    ...(current ? { currentRoomId: undefined, room: undefined, dispatches: NO_DISPATCHES } : {}),
  }
}

/** The bot leaves the list; the selected room's roster drops it (a bot in a room is never deleted, this is the fallback). */
export function dropBot(state: ClientState, botId: string): ClientState {
  const bots = state.bots.some((bot) => bot.id === botId) ? state.bots.filter((bot) => bot.id !== botId) : state.bots
  const dirty = withoutDirty(state.dirty, [dirtyKey('bot', botId)])
  const room = state.room?.memberIds.includes(botId) === true
    ? { ...state.room, memberIds: state.room.memberIds.filter((id) => id !== botId) }
    : state.room
  if (bots === state.bots && dirty === state.dirty && room === state.room) return state
  return { ...state, bots, dirty, room }
}

function dropTurn(state: ClientState, operationId: string | undefined): ClientState {
  if (operationId === undefined) return state
  const turns = withoutKey(state.turns, operationId)
  const dirty = withoutDirty(state.dirty, [dirtyKey('turn', operationId)])
  if (turns === state.turns && dirty === state.dirty) return state
  return { ...state, turns, dirty }
}

/** Items are cached per room; the event carries the item id only, so every room's list is searched. */
function dropItem(state: ClientState, itemId: string | undefined): ClientState {
  if (itemId === undefined) return state
  const nextItems = new Map(state.items)
  let changed = false
  for (const [roomId, list] of state.items) {
    if (!list.some((item) => item.id === itemId)) continue
    nextItems.set(roomId, list.filter((item) => item.id !== itemId))
    changed = true
  }
  const items = changed ? nextItems : state.items
  const dirty = withoutDirty(state.dirty, [dirtyKey('item', itemId)])
  if (items === state.items && dirty === state.dirty) return state
  return { ...state, items, dirty }
}

function dropDispatch(state: ClientState, dispatchId: string | undefined): ClientState {
  if (dispatchId === undefined) return state
  const dispatches = state.dispatches.filter((dispatch) => dispatch.id !== dispatchId)
  const dirty = withoutDirty(state.dirty, [dirtyKey('dispatch', dispatchId)])
  if (dispatches.length === state.dispatches.length && dirty === state.dirty) return state
  return { ...state, dispatches: dispatches.length === 0 ? NO_DISPATCHES : dispatches, dirty }
}

/** A deleted posts chunk names its room only; the room's cached posts cannot be told apart, so the list goes. */
function dropPosts(state: ClientState, roomId: string): ClientState {
  const posts = withoutKey(state.posts, roomId)
  const dirty = withoutDirty(state.dirty, [dirtyKey('post', roomId)])
  if (posts === state.posts && dirty === state.dirty) return state
  return { ...state, posts, dirty }
}

/**
 * A `TurnDto` carries no ring (design 008 N3: memory only), so a dirty refetch would drop the summary of a turn
 * that still has one on the host; the previous entry's `activity` is carried over. The host removes a ring
 * through a full `kind='turn'` event without the key (`reducer.ts` case `'turn'`), never through a refetch.
 */
function boardEntryOf(turn: TurnDto, previous: TurnBoardEntryDto | undefined): TurnBoardEntryDto {
  return {
    updatedAt: turn.updatedAt,
    operationId: turn.operationId,
    roomId: turn.roomId,
    botId: turn.botId,
    state: turn.state,
    ...(turn.trigger.kind === 'post' ? { postId: turn.trigger.postId } : {}),
    since: turn.updatedAt,
    // Design 011 N3 / F7: `fork` and `queuedReason` live in the board memory only (never on a TurnDto), like the ring —
    // a refetch that dropped them lost the 「分叉 n」 badge and turned a queued row into 「思考中」 (#35).
    ...(previous?.activity === undefined ? {} : { activity: previous.activity }),
    ...(previous?.fork === undefined ? {} : { fork: previous.fork }),
    ...(previous?.queuedReason === undefined ? {} : { queuedReason: previous.queuedReason }),
  }
}

function summaryOf(room: RoomDto, previous: RoomSummaryDto | undefined): RoomSummaryDto {
  return {
    id: room.id,
    name: room.name,
    memberCount: room.memberIds.length,
    replyMode: room.replyMode,
    ...(room.designatedBotId === undefined ? {} : { designatedBotId: room.designatedBotId }),
    ...(room.defaultWorkingDir === undefined ? {} : { defaultWorkingDir: room.defaultWorkingDir }),
    unread: previous?.unread ?? 0,
    postCount: previous?.postCount ?? 0,
    lastSeq: previous?.lastSeq ?? 0,
    ...(previous?.lastAt === undefined ? {} : { lastAt: previous.lastAt }),
  }
}

/** Applies one `/resource` page and clears its dirty mark. */
export function applyResource(state: ClientState, page: ResourcePage): ClientState {
  const dirty = new Set(state.dirty)
  switch (page.kind) {
    case 'post': {
      dirty.delete(dirtyKey('post', page.roomId))
      const posts = new Map(state.posts)
      posts.set(page.roomId, mergePosts(state.posts.get(page.roomId) ?? [], page.posts))
      return { ...state, dirty, posts }
    }
    case 'item': {
      dirty.delete(dirtyKey('item', page.item.id))
      const items = new Map(state.items)
      items.set(page.item.roomId, upsert(state.items.get(page.item.roomId) ?? [], page.item, (item: ItemDto) => item.id))
      return { ...state, dirty, items }
    }
    case 'turn': {
      dirty.delete(dirtyKey('turn', page.turn.operationId))
      const turns = new Map(state.turns)
      turns.set(page.turn.operationId, boardEntryOf(page.turn, state.turns.get(page.turn.operationId)))
      return { ...state, dirty, turns }
    }
    case 'bot': {
      dirty.delete(dirtyKey('bot', page.bot.id))
      return { ...state, dirty, bots: upsert(state.bots, page.bot, (bot) => bot.id) }
    }
    case 'room': {
      dirty.delete(dirtyKey('room', page.room.id))
      const rooms = upsert(state.rooms, summaryOf(page.room, state.rooms.find((room) => room.id === page.room.id)), (room) => room.id)
      // Design 004 K6: the clear point arrives with the `kind='room'` refetch the rooms-row write dirtied (C5 → C6).
      return { ...state, dirty, rooms, room: state.currentRoomId === page.room.id ? page.room : state.room, expandedClears: recordClearPoint(state.expandedClears, page.room) }
    }
    case 'dispatch': {
      dirty.delete(dirtyKey('dispatch', page.dispatch.id))
      // Only the selected room's dispatches are held (the snapshot rule); another room's page just clears its mark.
      if (page.dispatch.roomId !== state.currentRoomId) return { ...state, dirty }
      return { ...state, dirty, dispatches: upsert(state.dispatches, page.dispatch, (dispatch: DispatchDto) => dispatch.id) }
    }
  }
}

/** Switches the current room; its `RoomDto` arrives with the next snapshot, cached posts stay. */
export function selectRoom(state: ClientState, roomId: string): ClientState {
  return { ...state, currentRoomId: roomId, room: undefined }
}

export function setConnection(state: ClientState, patch: Partial<Pick<ClientState, 'connection' | 'reconnectAttempt' | 'error'>>): ClientState {
  return { ...state, ...patch }
}

/** 「引用」: the composer of `roomId` now quotes `quote` (one per room; a second pick replaces the first). */
export function setQuote(state: ClientState, roomId: string, quote: ReplyRefDto): ClientState {
  return { ...state, quotes: new Map(state.quotes).set(roomId, quote) }
}

export function clearQuote(state: ClientState, roomId: string): ClientState {
  if (!state.quotes.has(roomId)) return state
  const quotes = new Map(state.quotes)
  quotes.delete(roomId)
  return { ...state, quotes }
}

/**
 * Design 004 K7 「点击展开」: the fold of `roomId`'s cached clear point is unfolded. Without a cached clear
 * point, or already unfolded, the state is returned as is (no churn for `useSyncExternalStore`).
 */
export function expandClear(state: ClientState, roomId: string): ClientState {
  const cached = state.expandedClears.get(roomId)
  if (cached === undefined || cached.expanded) return state
  return { ...state, expandedClears: new Map(state.expandedClears).set(roomId, { seq: cached.seq, expanded: true }) }
}

/**
 * 「收起」 (user feedback 2026-12-17: an unfolded history had no way back): the fold of `roomId`'s cached clear
 * point folds again. Without a cached clear point, or already folded, the state is returned as is. The entry is a
 * new object so the `expandedClears.get(roomId)` selector re-renders.
 */
export function collapseClear(state: ClientState, roomId: string): ClientState {
  const cached = state.expandedClears.get(roomId)
  if (cached === undefined || !cached.expanded) return state
  return { ...state, expandedClears: new Map(state.expandedClears).set(roomId, { seq: cached.seq, expanded: false }) }
}

/**
 * Design 004 §4.5 「跳转配合」 for `QuoteBlock.jump` / ItemsTab 「在消息流作答」: unfolds the fold only when the
 * target post lies in it (`seq <=` the cached clear point's seq). A target that is not loaded cannot be
 * judged (the caller's `scrollToPost` toasts as before); a target after the clear point needs no unfold.
 */
export function expandClearPost(state: ClientState, roomId: string, postId: string): ClientState {
  const cached = state.expandedClears.get(roomId)
  const post = cached === undefined ? undefined : state.posts.get(roomId)?.find((entry) => entry.id === postId)
  if (cached === undefined || post === undefined || post.seq > cached.seq) return state
  return expandClear(state, roomId)
}

/** Approval cards still waiting for a human in `roomId` (design 4.3 "审批卡"); the cards live on posts. */
export function selectPendingApprovals(state: ClientState, roomId: string | undefined): readonly PostDto[] {
  if (roomId === undefined) return []
  return (state.posts.get(roomId) ?? []).filter((post) => post.card?.type === 'approval' && post.card.state === 'pending')
}

/** Design 008 §4.1 ⑦: one turn's board entry by id — the `TurnActivity` selector (a Map read, so the reference is stable until that entry changes). */
export function selectTurnEntry(state: ClientState, operationId: string): TurnBoardEntryDto | undefined {
  return state.turns.get(operationId)
}

/** The room's running turns (reserved / delivered), oldest first: one stream row each (the placeholder, or the activity block when the entry has a ring). */
export function selectRunningTurns(state: ClientState, roomId: string | undefined): readonly TurnBoardEntryDto[] {
  if (roomId === undefined) return []
  return [...state.turns.values()].filter((entry) => entry.roomId === roomId && (entry.state === 'reserved' || entry.state === 'delivered'))
}

/** BotLight `workerRunning` (design 4.3): one of the bot's dispatches is still `running` in the selected room. */
export function selectWorkerRunning(state: ClientState, botId: string): boolean {
  return (state.dispatches ?? NO_DISPATCHES).some((dispatch) => dispatch.botId === botId && dispatch.state === 'running')
}

export { initialClientState }
