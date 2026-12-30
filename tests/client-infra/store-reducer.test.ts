/**
 * client/store/reducer: the pure part of the read path (design 4.2, C6) — snapshot application,
 * "drop events ≤ atSeq", in-flight buffering, gap / resync / epoch-change detection, dirty marks
 * and `/resource` application.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adoptResyncSeq, applyEvent, applyResource, applySnapshot, beginSnapshot, collapseClear, dropRoom, expandClear, expandClearPost, mergePosts, selectPendingApprovals,
  selectRunningTurns, selectRoom, selectTurnEntry,
} from '../../client/store/reducer.ts'
import { initialClientState, parseDirtyKey, dirtyKey } from '../../client/store/state.ts'
import { foldPosts } from '../../client/stream/fold.ts'
import { EVENT_BUS_RING } from '../../shared/protocol/constants.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'
import type { BotDto, PostDto, StateDto, TurnActivityDto, TurnBoardEntryDto, TurnDto } from '../../shared/protocol/dto.ts'

const E = 'epoch-1'

const change = (seq: number, kind: SseEventDto extends infer _ ? 'post' | 'bot' | 'room' | 'turn' | 'item' | 'dispatch' : never, ref: string, extra: Record<string, unknown> = {}): SseEventDto =>
  ({ type: 'change', epoch: E, seq, kind, ...(kind === 'post' ? { roomId: ref } : { id: ref }), ...extra }) as SseEventDto
const resync = (seq: number): SseEventDto => ({ type: 'resync', epoch: E, seq })
const ping = (seq: number): SseEventDto => ({ type: 'ping', epoch: E, seq, at: 1 })

const post = (seq: number, roomId = 'r1', extra: Partial<PostDto> = {}): PostDto => ({
  id: `p${String(seq)}`, roomId, seq, author: { kind: 'human' }, kind: 'message', text: `t${String(seq)}`, createdAt: seq, ...extra,
})
const bot = (id: string): BotDto => ({ id, name: id.toUpperCase(), avatarColor: '#123456', homeDir: `/h/${id}`, workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false })

const snapshot = (atSeq: number, overrides: Partial<StateDto> = {}): StateDto => ({
  epoch: E, atSeq, bots: [bot('b1')], rooms: [{ id: 'r1', name: 'Room 1', memberCount: 1, replyMode: 'all', unread: 0, postCount: 2, lastSeq: 2 }],
  room: { id: 'r1', name: 'Room 1', memberIds: ['b1'], replyMode: 'all' }, posts: [post(1), post(2)], items: [], turns: [], ...overrides,
})

test('a fresh state adopts the epoch from the first event and buffers until a snapshot lands', () => {
  let state = applyEvent(initialClientState, resync(5))
  assert.equal(state.epoch, E)
  assert.equal(state.needsResync, true)
  assert.equal(state.resyncSeq, 5)
  state = applyEvent(state, change(6, 'post', 'r1'))
  assert.equal(state.pending.length, 1)
  assert.equal(state.lastSeq, 6)
  assert.equal(state.posts.size, 0, 'nothing is applied before a snapshot covers it')
})

test('applySnapshot replaces the trees, drops buffered events ≤ atSeq and replays the newer ones', () => {
  let state = applyEvent(initialClientState, resync(2))
  state = applyEvent(state, change(3, 'post', 'r1'))
  state = beginSnapshot(state)
  assert.equal(state.pending.length, 0, 'events before the fetch started are covered by its atSeq (sampled after start)')
  state = applyEvent(state, change(4, 'post', 'r1'))
  assert.equal(state.snapshotInFlight, true)
  assert.equal(state.pending.length, 1)
  state = applySnapshot(state, snapshot(3), 'r1')
  assert.equal(state.snapshotInFlight, false)
  assert.equal(state.atSeq, 3)
  assert.equal(state.needsResync, false)
  assert.equal(state.currentRoomId, 'r1')
  assert.deepEqual(state.posts.get('r1')?.map((entry) => entry.seq), [1, 2])
  assert.deepEqual([...state.dirty], ['post:r1'], 'the seq-4 event (sampled after atSeq) is replayed on top of the snapshot')
  assert.equal(state.pending.length, 0)
})

test('a snapshot sampled before the resync that asked for it keeps needsResync set', () => {
  let state = applySnapshot(applyEvent(initialClientState, resync(2)), snapshot(2), 'r1')
  assert.equal(state.needsResync, false)
  state = applyEvent(state, resync(9))
  state = applySnapshot(state, snapshot(5), 'r1')
  assert.equal(state.needsResync, true, 'events 6..9 were never seen: one more fetch follows')
  state = applySnapshot(state, snapshot(9), 'r1')
  assert.equal(state.needsResync, false)
})

test('events at or below the watermark are dropped; a jump past it raises needsResync', () => {
  let state = applySnapshot(initialClientState, snapshot(10), 'r1')
  const before = state
  assert.equal(applyEvent(state, change(10, 'post', 'r1')), before, 'duplicate of the snapshot watermark')
  state = applyEvent(state, change(11, 'post', 'r1'))
  assert.equal(state.needsResync, false)
  assert.equal(state.lastSeq, 11)
  assert.equal(applyEvent(state, change(11, 'post', 'r1')), state, 'replayed frame')
  state = applyEvent(state, change(13, 'post', 'r1'))
  assert.equal(state.needsResync, true, 'seq 12 never arrived')
  assert.equal(state.lastSeq, 13)
})

test('ping frames only record liveness; resync raises the flag; a new epoch resets every watermark', () => {
  let state = applySnapshot(initialClientState, snapshot(10), 'r1')
  state = applyEvent(state, ping(10))
  assert.equal(state.lastPingAt, 1)
  assert.equal(state.lastSeq, undefined)
  state = applyEvent(state, { ...change(11, 'post', 'r1'), epoch: 'epoch-2' })
  assert.equal(state.epoch, 'epoch-2')
  assert.equal(state.needsResync, true)
  assert.equal(state.lastSeq, undefined, 'otherwise every small seq of the new epoch would look old')
  assert.equal(state.atSeq, undefined)
  state = applyEvent(state, { ...change(1, 'post', 'r1'), epoch: 'epoch-2' })
  assert.equal(state.pending.length, 1)
  assert.equal(state.needsResync, true)
})

test('adoptResyncSeq (no room selected) moves the watermark without a snapshot', () => {
  let state = applyEvent(initialClientState, resync(7))
  state = adoptResyncSeq(state, state.resyncSeq ?? 0)
  assert.equal(state.atSeq, 7)
  assert.equal(state.needsResync, false)
  assert.equal(applyEvent(state, change(7, 'bot', 'b1')), state)
  state = applyEvent(state, change(8, 'bot', 'b1'))
  assert.deepEqual([...state.dirty], ['bot:b1'])
})

test('the pre-snapshot buffer is bounded to the ring size', () => {
  let state = applyEvent(initialClientState, resync(0))
  for (let seq = 1; seq <= EVENT_BUS_RING + 1; seq += 1) state = applyEvent(state, change(seq, 'post', 'r1'))
  assert.equal(state.pending.length, EVENT_BUS_RING)
  assert.equal(state.needsResync, true)
})

test('change events mark resources dirty; room / turn payloads are applied inline', () => {
  let state = applySnapshot(initialClientState, snapshot(0), 'r1')
  state = applyEvent(state, change(1, 'post', 'r1'))
  state = applyEvent(state, change(2, 'item', 'i1'))
  state = applyEvent(state, change(3, 'bot', 'b1'))
  state = applyEvent(state, change(4, 'dispatch', 'd1'))
  assert.deepEqual([...state.dirty].sort(), ['bot:b1', 'dispatch:d1', 'item:i1', 'post:r1'], 'a dispatch change refetches the record (BotLight workerRunning)')
  state = applyEvent(state, change(5, 'room', 'r1', { summary: { id: 'r1', name: 'Renamed', memberCount: 2, replyMode: 'bot', designatedBotId: 'b1', unread: 3, postCount: 2, lastSeq: 2 } }))
  assert.equal(state.rooms[0]?.name, 'Renamed')
  assert.equal(state.rooms[0]?.memberCount, 2)
  assert.deepEqual([...state.dirty].sort(), ['bot:b1', 'dispatch:d1', 'item:i1', 'post:r1', 'room:r1'], 'the current room\'s RoomDto refetches too')
  state = applyEvent(state, change(6, 'room', 'r9'))
  assert.deepEqual([...state.dirty].sort(), ['bot:b1', 'dispatch:d1', 'item:i1', 'post:r1', 'room:r1', 'room:r9'])
  state = applyEvent(state, change(7, 'turn', 'op1', { turn: { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'delivered', postId: 'p2', since: 99 } }))
  assert.deepEqual(state.turns.get('op1'), { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'delivered', postId: 'p2', since: 99 })
  state = applyEvent(state, change(8, 'turn', 'op2'))
  assert.equal(state.turns.has('op2'), false)
  assert.equal(state.dirty.has('turn:op2'), true)
  assert.deepEqual(selectRunningTurns(state, 'r1').map((entry) => entry.botId), ['b1'])
})

test('applyResource clears the dirty mark and merges posts by seq', () => {
  let state = applySnapshot(initialClientState, snapshot(2), 'r1')
  state = applyEvent(state, change(3, 'post', 'r1'))
  state = applyEvent(state, change(4, 'bot', 'b2'))
  state = applyEvent(state, change(5, 'room', 'r1'))
  state = applyEvent(state, change(6, 'turn', 'op9'))
  state = applyEvent(state, change(7, 'item', 'i3'))
  state = applyResource(state, { kind: 'post', roomId: 'r1', posts: [post(2), post(3)] })
  assert.deepEqual(state.posts.get('r1')?.map((entry) => entry.seq), [1, 2, 3], 'older cached posts are kept')
  assert.equal(state.dirty.has('post:r1'), false)
  state = applyResource(state, { kind: 'bot', bot: bot('b2') })
  assert.deepEqual(state.bots.map((entry) => entry.id), ['b1', 'b2'])
  state = applyResource(state, { kind: 'bot', bot: { ...bot('b1'), paused: true } })
  assert.deepEqual(state.bots.map((entry) => entry.id), ['b1', 'b2'])
  assert.equal(state.bots[0]?.paused, true)
  state = applyResource(state, { kind: 'room', room: { id: 'r1', name: 'Room 1', memberIds: ['b1', 'b2'], replyMode: 'mentions' } })
  assert.equal(state.room?.memberIds.length, 2)
  assert.equal(state.rooms[0]?.memberCount, 2, 'the summary follows the record')
  assert.equal(state.rooms[0]?.unread, 0)
  state = applyResource(state, { kind: 'turn', turn: { operationId: 'op9', roomId: 'r1', botId: 'b1', trigger: { kind: 'wake', roomId: 'r1', eventId: 'ev1' }, state: 'done', attempts: 0, contextVersion: 0, runningMs: 5, handoffEvaluated: true, handedTo: [], depth: 0, createdAt: 1, updatedAt: 50 } })
  assert.deepEqual(state.turns.get('op9'), { operationId: 'op9', roomId: 'r1', botId: 'b1', state: 'done', since: 50, updatedAt: 50 })
  state = applyResource(state, { kind: 'item', item: { id: 'i3', roomId: 'r1', number: 3, ownerId: 'b1', ownerName: 'B1', title: 'T', description: null, doneMeans: null, status: 'planned', links: [], version: 0, lastEventId: '', events: [], createdAt: 1, updatedAt: 1 } })
  assert.deepEqual(state.items.get('r1')?.map((entry) => entry.id), ['i3'])
  assert.deepEqual([...state.dirty], [])
})

test('mergePosts unions by seq, newest wins on the same seq, oldest first', () => {
  const merged = mergePosts([post(2), post(1)], [post(3), post(2, 'r1', { text: 'edited' })])
  assert.deepEqual(merged.map((entry) => entry.seq), [1, 2, 3])
  assert.equal(merged[1]?.text, 'edited')
  assert.deepEqual(mergePosts([], [post(1)]).length, 1)
  assert.equal(mergePosts([post(1)], []).length, 1)
})

test('selectRoom keeps caches but drops the stale RoomDto; pending approvals come from the stream', () => {
  let state = applySnapshot(initialClientState, snapshot(2), 'r1')
  state = applyResource(state, { kind: 'post', roomId: 'r1', posts: [post(3, 'r1', { kind: 'card', card: { type: 'approval', state: 'pending', toolName: 'bash' } }), post(4, 'r1', { kind: 'card', card: { type: 'approval', state: 'allowed', toolName: 'bash' } })] })
  assert.equal(selectPendingApprovals(state, 'r1').length, 1)
  assert.equal(selectPendingApprovals(state, undefined).length, 0)
  state = selectRoom(state, 'r2')
  assert.equal(state.currentRoomId, 'r2')
  assert.equal(state.room, undefined)
  assert.equal(state.posts.get('r1')?.length, 4)
})

test('dirty keys round-trip', () => {
  assert.deepEqual(parseDirtyKey(dirtyKey('post', 'r1')), { kind: 'post', id: 'r1' })
  assert.equal(parseDirtyKey('nope:x'), undefined)
  assert.equal(parseDirtyKey('bot:'), undefined)
  assert.equal(parseDirtyKey('bot'), undefined)
})

/**
 * Design 004 K6 / K7 (S5): `expandedClears` caches the latest clear point per room from every `RoomDto` that
 * carries one (snapshot + `/resource`), so the stream folds even while `state.room` is undefined.
 */
const clearedRoom = (seq: number): NonNullable<StateDto['room']> => ({ id: 'r1', name: 'Room 1', memberIds: ['b1'], replyMode: 'all', clearPoint: { seq, at: 1000 + seq } })

test('design 004: every RoomDto with a clear point records expandedClears folded; the same seq keeps the reference and the expanded flag; a new seq is folded again', () => {
  let state = applySnapshot(initialClientState, snapshot(2, { room: clearedRoom(1) }), 'r1')
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 1, expanded: false })
  const foldedRef = state.expandedClears
  // The same RoomDto again (another snapshot, another /resource page): same seq → same map reference.
  state = applySnapshot(state, snapshot(3, { room: clearedRoom(1) }), 'r1')
  assert.equal(state.expandedClears, foldedRef)
  state = applyResource(state, { kind: 'room', room: clearedRoom(1) })
  assert.equal(state.expandedClears, foldedRef)
  // 「点击展开」 flips only the flag.
  state = expandClear(state, 'r1')
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 1, expanded: true })
  // 「收起」 folds it again: a new entry (the selector re-renders), the same seq; folding a fold is a no-op.
  const unfoldedRef = state.expandedClears
  state = collapseClear(state, 'r1')
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 1, expanded: false })
  assert.notEqual(state.expandedClears, unfoldedRef)
  assert.equal(collapseClear(state, 'r1'), state, 'already folded: same state (no churn)')
  assert.equal(collapseClear(state, 'r9'), state, 'no cached clear point: same state')
  assert.equal(foldPosts([post(1), post(2)], { seq: 1 }, state.expandedClears.get('r1')?.expanded ?? false).folded.length, 1, 'folded again after 「收起」')
  state = expandClear(state, 'r1')
  assert.equal(expandClear(state, 'r1'), state, 'already unfolded: same state (no churn)')
  assert.equal(expandClear(state, 'r9'), state, 'no cached clear point: same state')
  const expandedRef = state.expandedClears
  state = applyResource(state, { kind: 'room', room: clearedRoom(1) })
  assert.equal(state.expandedClears, expandedRef, 'the same seq after the refetch keeps the unfold (design §4.4)')
  // Cleared again (C5 moves the point): a new seq is folded again.
  state = applyResource(state, { kind: 'room', room: clearedRoom(5) })
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 5, expanded: false })
  assert.equal(state.room?.clearPoint?.seq, 5)
  // A RoomDto without a clear point (another room, never cleared) records nothing and drops nothing.
  state = applyResource(state, { kind: 'room', room: { id: 'r1', name: 'Room 1', memberIds: ['b1'], replyMode: 'all' } })
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 5, expanded: false })
  assert.equal(initialClientState.expandedClears.size, 0)
})

test('design 004: dropRoom (removed event or the store\'s "already gone" path) drops the cached clear point; another room\'s stays', () => {
  let state = applySnapshot(initialClientState, snapshot(2, { room: clearedRoom(2) }), 'r1')
  state = expandClear(state, 'r1')
  state = applyResource(state, { kind: 'room', room: { ...clearedRoom(1), id: 'r2', name: 'R2' } })
  assert.equal(state.expandedClears.size, 2)
  const other = state.expandedClears.get('r2')
  const dropped = dropRoom(state, 'r1')
  assert.equal(dropped.expandedClears.has('r1'), false)
  assert.equal(dropped.expandedClears.get('r2'), other, 'another room\'s entry is the same reference')
  const byEvent = applyEvent(state, change(3, 'room', 'r1', { removed: true }))
  assert.equal(byEvent.expandedClears.has('r1'), false)
  // The snapshot fallback (a selected room missing from the room list) goes through the same drop.
  const gone: StateDto = { ...snapshot(5), rooms: [{ id: 'r9', name: 'R9', memberCount: 0, replyMode: 'all', unread: 0, postCount: 0, lastSeq: 0 }] }
  assert.equal(applySnapshot(state, gone, 'r1').expandedClears.has('r1'), false)
})

test('design 004 K6: switching back to a cleared room while `room` is undefined still folds by the cached seq', () => {
  let state = applySnapshot(initialClientState, snapshot(2, { room: clearedRoom(1), posts: [post(1), post(2)] }), 'r1')
  state = applyResource(state, { kind: 'post', roomId: 'r1', posts: [post(3)] })
  // The person leaves and comes back: `selectRoom` resets `room`; the posts stay cached (K6's frame).
  state = selectRoom(selectRoom(state, 'r2'), 'r1')
  assert.equal(state.room, undefined)
  assert.equal(state.posts.get('r1')?.length, 3)
  const cached = state.expandedClears.get('r1')
  assert.deepEqual(cached, { seq: 1, expanded: false })
  assert.deepEqual(foldPosts(state.posts.get('r1') ?? [], cached, cached?.expanded ?? false).visible.map((entry) => entry.seq), [2, 3], 'the pre-clear post does not flash')
  // Unfolding works from the cache alone (the RoomDto has not arrived yet).
  state = expandClear(state, 'r1')
  const unfolded = state.expandedClears.get('r1')
  assert.equal(foldPosts(state.posts.get('r1') ?? [], unfolded, unfolded?.expanded ?? false).visible.length, 3)
  // Then `/state` lands with the same clear point: the unfold survives.
  state = applySnapshot(state, snapshot(2, { room: clearedRoom(1), posts: [post(1), post(2), post(3)] }), 'r1')
  assert.equal(state.expandedClears.get('r1'), unfolded)
})

test('design 004: expandClearPost unfolds only when the target post lies in the fold region', () => {
  let state = applySnapshot(initialClientState, snapshot(2, { room: clearedRoom(1), posts: [post(1), post(2)] }), 'r1')
  assert.equal(expandClearPost(state, 'r1', 'p2'), state, 'a target after the clear point needs no unfold')
  assert.equal(expandClearPost(state, 'r1', 'p404'), state, 'a target that is not loaded cannot be judged (the jump toasts as before)')
  assert.equal(expandClearPost(state, 'r9', 'p1'), state, 'a room without a clear point')
  const before = state
  state = expandClearPost(state, 'r1', 'p1')
  assert.notEqual(state, before)
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 1, expanded: true })
})

/**
 * Design 008 §4.1 ⑦ (S5): the ring rides on the board entry. A `kind='turn'` event replaces the whole entry
 * (so the host's replacement notification without `activity` drops the ring), while a dirty refetch — which
 * rebuilds the entry from a `TurnDto` that cannot carry a ring (N3) — keeps the previous entry's `activity`.
 */
const ring = (startedAt: number, steps: TurnActivityDto['steps'], extra: Partial<TurnActivityDto> = {}): TurnActivityDto =>
  ({ startedAt, steps, dropped: 0, toolCalls: steps.length, ...extra })
const runningEntry = (activity: TurnActivityDto, since: number): TurnBoardEntryDto => ({ operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'delivered', postId: 'p2', since, updatedAt: since, activity })
const turnDto = (state: TurnDto['state'], updatedAt: number): TurnDto => ({ operationId: 'op1', roomId: 'r1', botId: 'b1', trigger: { kind: 'post', roomId: 'r1', postId: 'p2' }, state, attempts: 0, contextVersion: 0, runningMs: 42, handoffEvaluated: false, handedTo: [], depth: 0, createdAt: 1, updatedAt })

test('design 008: a turn event with activity replaces the entry whole; the replacement without activity drops the ring; selectTurnEntry is a stable Map read', () => {
  let state = applySnapshot(initialClientState, snapshot(0), 'r1')
  const first = runningEntry(ring(1_000, [{ at: 1_000, text: 'tool: Read · a.ts', state: 'running' }]), 2_000)
  state = applyEvent(state, change(1, 'turn', 'op1', { turn: first }))
  assert.equal(selectTurnEntry(state, 'op1'), first)
  assert.deepEqual(selectRunningTurns(state, 'r1'), [first], 'the running row is the entry itself')
  // A 1/s push: a new entry with a new `since` (both exits pass now()) and the same `startedAt`.
  const pushed = runningEntry(ring(1_000, [{ at: 1_000, text: 'tool: Read · a.ts', state: 'done' }]), 3_000)
  state = applyEvent(state, change(2, 'turn', 'op1', { turn: pushed }))
  assert.equal(selectTurnEntry(state, 'op1'), pushed)
  assert.equal(state.turns.get('op1')?.since, 3_000)
  assert.equal(state.turns.get('op1')?.activity?.startedAt, 1_000, 'the stopwatch base does not move with a push')
  // Another turn's push copies the map; this entry's reference does not move (the TurnActivity selector).
  const kept = selectTurnEntry(state, 'op1')
  state = applyEvent(state, change(3, 'turn', 'op2', { turn: { operationId: 'op2', roomId: 'r1', botId: 'b1', state: 'reserved', since: 4_000, updatedAt: 4_000 } }))
  assert.equal(selectTurnEntry(state, 'op1'), kept)
  assert.deepEqual(selectRunningTurns(state, 'r1').map((entry) => entry.operationId), ['op1', 'op2'], 'a reserved turn queues behind the delivered one')
  // The host's replacement notification (LRU eviction, a retry's markDelivered) is a full entry without the key
  // (the JSON round trip drops the key the way the wire does).
  const replaced = JSON.parse(JSON.stringify({ ...pushed, since: 5_000, activity: undefined })) as TurnBoardEntryDto
  assert.equal('activity' in replaced, false)
  state = applyEvent(state, change(4, 'turn', 'op1', { turn: replaced }))
  assert.equal(state.turns.get('op1')?.activity, undefined, 'the old summary is gone')
  assert.equal(state.turns.get('op1')?.since, 5_000)
})

test('design 008: a dirty refetch rebuilds the entry from the TurnDto and carries the previous activity over; nothing to carry without one', () => {
  let state = applySnapshot(initialClientState, snapshot(0), 'r1')
  const activity = ring(1_000, [{ at: 1_000, text: 'tool: Read · a.ts', state: 'done' }], { ranMs: 42 })
  state = applyEvent(state, change(1, 'turn', 'op1', { turn: { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'done', postId: 'p2', since: 2_000, updatedAt: 1_042, activity, fork: 2 } }))
  // `event.turn === undefined` marks dirty; the page arrives as a TurnDto (no ring on the wire there).
  state = applyEvent(state, change(2, 'turn', 'op1'))
  assert.equal(state.dirty.has('turn:op1'), true)
  state = applyResource(state, { kind: 'turn', turn: turnDto('done', 1_042) })
  assert.deepEqual(state.turns.get('op1'), { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'done', postId: 'p2', since: 1_042, updatedAt: 1_042, activity, fork: 2 }, 'the ring and the fork line survive the refetch (#35: the badge used to vanish on the first one)')
  assert.equal(state.turns.get('op1')?.activity, activity, 'same reference: the summary component does not re-render')
  // A queued turn refetched while still reserved keeps its reason (the row reads 「排队中」, not 「思考中」).
  state = applyEvent(state, change(3, 'turn', 'op1', { turn: { operationId: 'op1', roomId: 'r1', botId: 'b1', state: 'reserved', postId: 'p2', since: 3_000, updatedAt: 3_000, queuedReason: 'trunk-busy' } }))
  state = applyEvent(state, change(4, 'turn', 'op1'))
  state = applyResource(state, { kind: 'turn', turn: { ...turnDto('reserved', 3_000) } })
  assert.equal(state.turns.get('op1')?.queuedReason, 'trunk-busy')
  assert.equal('fork' in (state.turns.get('op1') ?? {}), false, 'a reserved entry carries no fork line')
  // A refetch of a turn that never had a ring stays without one (F1 / after a restart).
  state = applyResource(state, { kind: 'turn', turn: { ...turnDto('failed', 9_000), operationId: 'op7' } })
  assert.equal(state.turns.get('op7')?.activity, undefined)
  assert.equal('activity' in (state.turns.get('op7') ?? {}), false, 'no empty key either')
})

test('automatic items retain source and handoff through resource refresh, then disappear on reclaim', () => {
  let state = applySnapshot(initialClientState, snapshot(1), 'r1')
  const item = { id: 'i', roomId: 'r1', number: 1, ownerId: 'b1', ownerName: 'B', title: 'task', sourcePostId: 'p1',
    titleSource: 'model' as const, status: 'planned' as const, description: null, doneMeans: null,
    links: [{ type: 'handoff' as const, ref: 'm', toBotId: 'b2' }], version: 2, lastEventId: 'e', events: [], createdAt: 1, updatedAt: 2 }
  state = applyResource(state, { kind: 'item', item })
  assert.deepEqual(state.items.get('r1'), [item])
  state = applyEvent(state, change(2, 'item', 'i', { removed: true }))
  assert.deepEqual(state.items.get('r1'), [])
})
