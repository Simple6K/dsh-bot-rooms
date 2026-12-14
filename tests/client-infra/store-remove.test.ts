/**
 * client/store/reducer · design 002 (delete rooms / bots): a change event with `removed: true` drops
 * the record from every cache and never marks it dirty (a refetch of a deleted record can only 400);
 * a snapshot whose room list lacks the selected room clears the selection (the event was lost).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEvent, applyResource, applySnapshot, dropBot, dropRoom, selectRoom } from '../../client/store/reducer.ts'
import { initialClientState, NO_DISPATCHES, type ClientState } from '../../client/store/state.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'
import type { BotDto, DispatchDto, ItemDto, PostDto, StateDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

const E = 'epoch-1'

const removed = (seq: number, kind: 'room' | 'bot' | 'turn' | 'item' | 'dispatch' | 'post', ref: string): SseEventDto =>
  ({ type: 'change', epoch: E, seq, kind, ...(kind === 'post' ? { roomId: ref } : { id: ref }), removed: true }) as SseEventDto
const change = (seq: number, kind: 'room' | 'bot' | 'turn' | 'item' | 'dispatch' | 'post', ref: string): SseEventDto =>
  ({ type: 'change', epoch: E, seq, kind, ...(kind === 'post' ? { roomId: ref } : { id: ref }) }) as SseEventDto

const post = (seq: number, roomId: string): PostDto => ({ id: `p${String(seq)}`, roomId, seq, author: { kind: 'human' }, kind: 'message', text: `t${String(seq)}`, createdAt: seq })
const bot = (id: string): BotDto => ({ id, name: id.toUpperCase(), avatarColor: '#123456', homeDir: `/h/${id}`, workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false })
const entry = (operationId: string, roomId: string): TurnBoardEntryDto => ({ operationId, roomId, botId: 'b1', state: 'delivered', since: 1, updatedAt: 1 })
const item = (id: string, roomId: string): ItemDto => ({ id, roomId, number: 1, ownerId: 'b1', ownerName: 'B1', title: 'T', description: null, doneMeans: null, status: 'planned', links: [], version: 0, lastEventId: '', events: [], createdAt: 1, updatedAt: 1 })
const dispatch = (id: string, roomId: string): DispatchDto => ({ id, roomId, botId: 'b1', repo: 'r', task: 't', branch: 'b', worktreePath: '/w', baseCommit: 'c', state: 'running', worker: {}, startedAt: 1 })
const summary = (id: string): StateDto['rooms'][number] => ({ id, name: id.toUpperCase(), memberCount: 1, replyMode: 'all', unread: 0, postCount: 0, lastSeq: 0 })

/** r1 selected; r1 and r2 both have cached posts; r1 has items, turns (op1), dispatches, a quote and stale dirty marks. */
function seeded(): ClientState {
  return {
    ...initialClientState,
    epoch: E,
    atSeq: 10,
    rooms: [summary('r1'), summary('r2')],
    bots: [bot('b1'), bot('b2')],
    currentRoomId: 'r1',
    room: { id: 'r1', name: 'R1', memberIds: ['b1', 'b2'], replyMode: 'all' },
    posts: new Map([['r1', [post(1, 'r1')]], ['r2', [post(2, 'r2')]]]),
    items: new Map([['r1', [item('i1', 'r1')]]]),
    turns: new Map([['op1', entry('op1', 'r1')], ['op2', entry('op2', 'r2')]]),
    quotes: new Map([['r1', { postId: 'p1', botId: 'b1', name: 'B1', excerpt: 'e' }]]),
    dispatches: [dispatch('d1', 'r1')],
    dirty: new Set(['room:r1', 'post:r1', 'turn:op1', 'item:i1', 'dispatch:d1', 'turn:op2', 'bot:b2']),
  }
}

test('room removed (the selected room): it leaves the list and the selection, posts / items / turns / quotes / dispatches of it go; nothing is marked dirty', () => {
  const before = seeded()
  const state = applyEvent(before, removed(11, 'room', 'r1'))
  assert.deepEqual(state.rooms.map((room) => room.id), ['r2'])
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.room, undefined)
  assert.equal(state.posts.has('r1'), false)
  assert.deepEqual(state.posts.get('r2')?.map((entry) => entry.id), ['p2'], 'another room keeps its cache')
  assert.equal(state.items.has('r1'), false)
  assert.deepEqual([...state.turns.keys()], ['op2'], 'the other room\'s turn stays')
  assert.equal(state.quotes.has('r1'), false)
  assert.equal(state.dispatches, NO_DISPATCHES)
  assert.deepEqual([...state.dirty], ['turn:op2', 'bot:b2'], 'the stale marks of the deleted records go; nothing was added')
  assert.equal(state.lastSeq, 11)
  // The same drop through the store's "already deleted" path (RoomNotFound).
  const dropped = dropRoom(seeded(), 'r1')
  assert.equal(dropped.currentRoomId, undefined)
  assert.deepEqual([...dropped.dirty], ['turn:op2', 'bot:b2'])
})

test('room removed (another room): the selection and every cache of the selected room stay', () => {
  const state = applyEvent(seeded(), removed(11, 'room', 'r2'))
  assert.deepEqual(state.rooms.map((room) => room.id), ['r1'])
  assert.equal(state.currentRoomId, 'r1')
  assert.equal(state.room?.id, 'r1')
  assert.equal(state.posts.get('r1')?.length, 1)
  assert.equal(state.posts.has('r2'), false, 'the deleted room\'s cached posts go even when another room is selected')
  assert.deepEqual([...state.turns.keys()], ['op1'])
  assert.deepEqual([...state.dirty], ['room:r1', 'post:r1', 'turn:op1', 'item:i1', 'dispatch:d1', 'bot:b2'])
})

test('a removed event for a record the cache never held changes nothing but the watermark (no churn for useSyncExternalStore)', () => {
  const before = seeded()
  for (const [kind, ref] of [['room', 'r9'], ['bot', 'b9'], ['turn', 'op9'], ['item', 'i9'], ['dispatch', 'd9'], ['post', 'r9']] as const) {
    const state = applyEvent(before, removed(11, kind, ref))
    assert.deepEqual({ ...state, lastSeq: before.lastSeq }, before, `${kind}:${ref}`)
    assert.equal(state.dirty, before.dirty, `${kind}: dirty is the same set`)
    assert.equal(state.rooms, before.rooms, `${kind}: the list is the same reference`)
  }
  assert.equal(dropRoom(before, 'r9'), before)
  assert.equal(dropRoom(before, 'r9').dirty, before.dirty)
  assert.equal(dropBot(before, 'b9'), before, 'a bot the list never held: the same state, the same list reference (no churn for useSyncExternalStore)')
})

test('bot removed: it leaves the list and the selected room\'s roster; its history posts and turns stay (D5); nothing is marked dirty', () => {
  const state = applyEvent(seeded(), removed(11, 'bot', 'b2'))
  assert.deepEqual(state.bots.map((entry) => entry.id), ['b1'])
  assert.deepEqual(state.room?.memberIds, ['b1'])
  assert.equal(state.dirty.has('bot:b2'), false, 'a pending refetch of the deleted bot is dropped')
  assert.equal(state.posts.get('r1')?.length, 1)
  assert.equal(state.turns.size, 2)
  // A put never drops: without `removed` the same event is a plain dirty mark.
  const put = applyEvent(seeded(), change(11, 'bot', 'b2'))
  assert.equal(put.bots.length, 2)
  assert.equal(put.room?.memberIds.length, 2)
})

test('removed turn / item / dispatch / post events drop the cached record and its stale dirty mark, and never mark dirty', () => {
  let state = applyEvent(seeded(), removed(11, 'turn', 'op1'))
  assert.equal(state.turns.has('op1'), false)
  assert.deepEqual([...state.dirty], ['room:r1', 'post:r1', 'item:i1', 'dispatch:d1', 'turn:op2', 'bot:b2'])
  assert.equal(selectRoom(state, 'r2').turns.has('op2'), true, 'untouched')
  state = applyEvent(state, removed(12, 'item', 'i1'))
  assert.deepEqual(state.items.get('r1'), [])
  assert.equal(state.dirty.has('item:i1'), false)
  state = applyEvent(state, removed(13, 'dispatch', 'd1'))
  assert.equal(state.dispatches, NO_DISPATCHES)
  assert.equal(state.dirty.has('dispatch:d1'), false)
  state = applyEvent(state, removed(14, 'post', 'r1'))
  assert.equal(state.posts.has('r1'), false, 'a deleted posts chunk names its room; the room\'s list cannot be told apart and goes')
  assert.equal(state.posts.get('r2')?.length, 1)
  assert.deepEqual([...state.dirty], ['room:r1', 'turn:op2', 'bot:b2'])
  assert.equal(state.dirty.has('post:r1'), false)
})

test('the deleted room\'s events arrive after its room event (host order R2 → R5): every later one is a no-op on an already cleared cache', () => {
  let state = applyEvent(seeded(), removed(11, 'room', 'r1'))
  for (const [seq, kind, ref] of [[12, 'turn', 'op1'], [13, 'item', 'i1'], [14, 'dispatch', 'd1'], [15, 'post', 'r1']] as const) state = applyEvent(state, removed(seq, kind, ref))
  assert.equal(state.currentRoomId, undefined)
  assert.deepEqual([...state.dirty], ['turn:op2', 'bot:b2'])
  assert.equal(state.posts.size, 1)
})

test('snapshot fallback: a selected room missing from the snapshot\'s room list clears the selection (lost event, reconnect)', () => {
  const snapshot: StateDto = { epoch: E, atSeq: 20, bots: [bot('b1')], rooms: [summary('r2')], posts: [], items: [], turns: [entry('op2', 'r2')] }
  const state = applySnapshot(seeded(), snapshot, 'r1')
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.room, undefined)
  assert.equal(state.posts.has('r1'), false)
  assert.equal(state.dispatches, NO_DISPATCHES)
  assert.deepEqual([...state.turns.keys()], ['op2'])
  // A snapshot that still knows the room keeps the selection.
  const kept = applySnapshot(seeded(), { ...snapshot, rooms: [summary('r1'), summary('r2')] }, 'r1')
  assert.equal(kept.currentRoomId, 'r1')
})

test('a room removed while its snapshot is in flight: the buffered event replays on top of the snapshot and still clears the selection', () => {
  const snapshot: StateDto = { epoch: E, atSeq: 10, bots: [bot('b1')], rooms: [summary('r1'), summary('r2')], posts: [post(1, 'r1')], items: [], turns: [] }
  let state = applySnapshot(initialClientState, snapshot, 'r1')
  assert.equal(state.currentRoomId, 'r1')
  // After the deletion a later `/resource` page of the room may still land (sampled before R2): it must not resurrect anything by itself…
  state = applyResource(state, { kind: 'room', room: { id: 'r1', name: 'R1', memberIds: ['b1'], replyMode: 'all' } })
  assert.equal(state.room?.id, 'r1')
  // …the removed event decides.
  state = applyEvent(state, removed(11, 'room', 'r1'))
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.room, undefined)
  assert.equal(state.dirty.size, 0)
})
