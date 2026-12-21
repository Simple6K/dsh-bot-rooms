/**
 * client/store/controller: the IO half of the read path — stream loop with bounded reconnect
 * backoff (F19), resync → `/state` → buffered replay, dirty → `/resource`, bounded refetch
 * retries, and command posting. The transport is a fake the test drives by hand.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { ClientStore, mintCommandId, reconnectDelayMs } from '../../client/store/controller.ts'
import { TransportError } from '../../client/transport/http.ts'
import type { Transport, EventStreamRequest } from '../../client/transport/index.ts'
import type { ResourceQuery } from '../../shared/protocol/routes.ts'
import type { CommandDto, CommandResponse } from '../../shared/protocol/commands.ts'
import type { BotDto, PostDto, ResourcePage, StateDto } from '../../shared/protocol/dto.ts'
import type { SseMessage } from '../../client/transport/sse.ts'

const E = 'ep'

const post = (seq: number): PostDto => ({ id: `p${String(seq)}`, roomId: 'r1', seq, author: { kind: 'human' }, kind: 'message', text: `t${String(seq)}`, createdAt: seq })
const bot = (id: string): BotDto => ({ id, name: id, avatarColor: '#000', homeDir: `/h/${id}`, workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false })
const snapshot = (atSeq: number, posts: PostDto[] = []): StateDto => ({
  epoch: E, atSeq, bots: [bot('b1')],
  rooms: [{ id: 'r1', name: 'R1', memberCount: 1, replyMode: 'all', unread: 0, postCount: posts.length, lastSeq: posts.at(-1)?.seq ?? 0 }, { id: 'r2', name: 'R2', memberCount: 0, replyMode: 'mentions', unread: 0, postCount: 0, lastSeq: 0 }],
  room: { id: 'r1', name: 'R1', memberIds: ['b1'], replyMode: 'all' }, posts, items: [], turns: [],
})

const change = (seq: number, kind: string, ref: string): SseMessage => ({
  event: 'change', id: `${E}:${String(seq)}`, data: JSON.stringify({ type: 'change', epoch: E, seq, kind, ...(kind === 'post' ? { roomId: ref } : { id: ref }) }),
})
const resync = (seq: number): SseMessage => ({ event: 'resync', id: undefined, data: JSON.stringify({ type: 'resync', epoch: E, seq }) })
const ping = (seq: number): SseMessage => ({ event: 'ping', id: undefined, data: JSON.stringify({ type: 'ping', epoch: E, seq, at: 1 }) })

async function settle(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve()
}

interface Harness {
  store: ClientStore
  readonly stateFetches: Array<string | undefined>
  readonly resourceFetches: ResourceQuery[]
  readonly commands: CommandDto[]
  readonly sleeps: number[]
  readonly scheduled: (() => void)[]
  readonly streams: EventStreamRequest[]
  /** Lets the current stream end as if the host closed it. */
  closeStream(): void
  /** Stream attempts reject with this error (undefined = connect normally). */
  streamError: Error | undefined
  /** `/state` rejects with this error. */
  stateError: Error | undefined
  resourceError: Error | undefined
  /** `/cmd` rejects with this error (undefined = answers `void`). */
  commandError: Error | undefined
  nextSnapshot: () => StateDto
  /** When set, `/state` waits on it before answering (drives the in-flight window). */
  gate: Promise<void> | undefined
  /** When set, `/resource` waits on it before answering (a page that lands after a `removed` event). */
  resourceGate: Promise<void> | undefined
  pages: Map<string, ResourcePage>
  open(): number
  push(message: SseMessage): void
  runScheduled(): Promise<void>
}

function harness(snapshotProvider: () => StateDto = () => snapshot(0)): Harness {
  const stateFetches: Array<string | undefined> = []
  const resourceFetches: ResourceQuery[] = []
  const commands: CommandDto[] = []
  const sleeps: number[] = []
  const scheduled: (() => void)[] = []
  const streams: EventStreamRequest[] = []
  const closers: Array<() => void> = []
  const pages = new Map<string, ResourcePage>()
  const harness: Harness = {
    store: undefined as unknown as ClientStore,
    stateFetches, resourceFetches, commands, sleeps, scheduled, streams,
    streamError: undefined, stateError: undefined, resourceError: undefined, commandError: undefined,
    nextSnapshot: snapshotProvider, pages, gate: undefined, resourceGate: undefined,
    open: () => closers.length,
    push: (message) => streams.at(-1)?.onEvent(message),
    closeStream: () => { closers.pop()?.() },
    runScheduled: async () => { while (scheduled.length > 0) { const fn = scheduled.shift()!; fn(); await settle() } },
  }
  const transport: Transport = {
    http: {
      ping: async () => ({ ok: true, version: 't', epoch: E }),
      state: async (roomId) => {
        stateFetches.push(roomId)
        if (harness.stateError !== undefined) throw harness.stateError
        if (harness.gate !== undefined) await harness.gate
        return harness.nextSnapshot()
      },
      resource: async (query) => {
        resourceFetches.push(query)
        if (harness.resourceError !== undefined) throw harness.resourceError
        if (harness.resourceGate !== undefined) await harness.resourceGate
        const key = query.kind === 'post' ? `post:${query.roomId}` : `${query.kind}:${query.id}`
        const page = pages.get(key)
        if (page === undefined) throw new TransportError(404, 'PostNotFound')
        return page
      },
      command: async (command) => {
        commands.push(command)
        if (harness.commandError !== undefined) throw harness.commandError
        const result: CommandResponse = { ok: true, commandId: command.commandId, result: { type: 'void' } }
        return result
      },
    },
    events: (request) => {
      streams.push(request)
      if (harness.streamError !== undefined) return Promise.reject(harness.streamError)
      request.onOpen()
      return new Promise<void>((resolve) => {
        closers.push(resolve)
        request.signal.addEventListener('abort', () => resolve(), { once: true })
      })
    },
  }
  harness.store = new ClientStore({
    transport,
    sleep: async (ms) => { sleeps.push(ms) },
    schedule: (callback) => { scheduled.push(callback) },
    newCommandId: (() => { let counter = 0; return () => mintCommandId(++counter, () => 0.5) })(),
    logger: { error: () => {}, warn: () => {} },
  })
  return harness
}

test('bootstrap: resync without a room fetches the global /state (bots + rooms); selecting a room fetches its snapshot and the loop resumes from the cursor', async () => {
  const h = harness(() => snapshot(5, [post(1), post(2)]))
  h.store.start()
  await settle()
  assert.equal(h.open(), 1)
  assert.equal(h.streams[0]?.cursor, undefined, 'a first connect sends no Last-Event-ID')
  assert.equal(h.store.getSnapshot().connection, 'open')
  h.push(resync(5))
  await settle()
  let state = h.store.getSnapshot()
  assert.equal(state.needsResync, false)
  assert.equal(state.atSeq, 5, 'the global snapshot carries the watermark')
  assert.equal(state.rooms.length, 2, 'the left rail learns the rooms before one is picked')
  assert.deepEqual(h.stateFetches, [undefined])
  await h.store.selectRoom('r1')
  state = h.store.getSnapshot()
  assert.equal(state.currentRoomId, 'r1')
  assert.equal(state.rooms.length, 2)
  assert.deepEqual(state.posts.get('r1')?.map((entry) => entry.seq), [1, 2])
  assert.equal(state.room?.name, 'R1')
  // a change newer than the snapshot is applied directly
  h.push(change(6, 'bot', 'b1'))
  await settle()
  assert.deepEqual([...h.store.getSnapshot().dirty], ['bot:b1'])
  h.store.stop()
  assert.equal(h.store.getSnapshot().connection, 'idle')
})

test('resync → /state with a newer atSeq, then dirty → /resource; the flush is scheduled, not inline', async () => {
  let current = snapshot(3, [post(1), post(2), post(3)])
  const h = harness(() => current)
  h.pages.set('post:r1', { kind: 'post', roomId: 'r1', posts: [post(1), post(2), post(3), post(4)] })
  h.store.start()
  await settle()
  h.push(resync(3))
  await h.store.selectRoom('r1')
  assert.equal(h.store.getSnapshot().atSeq, 3)
  assert.equal(h.store.getSnapshot().needsResync, false)
  current = snapshot(4)
  h.push(resync(4))
  await settle()
  assert.deepEqual(h.stateFetches, [undefined, 'r1', 'r1'])
  assert.equal(h.store.getSnapshot().snapshotInFlight, false)
  assert.equal(h.store.getSnapshot().atSeq, 4)
  h.push(change(5, 'post', 'r1'))
  await settle()
  assert.deepEqual([...h.store.getSnapshot().dirty], ['post:r1'])
  assert.deepEqual(h.resourceFetches, [], 'flush is scheduled, not inline')
  await h.runScheduled()
  assert.deepEqual(h.resourceFetches, [{ kind: 'post', roomId: 'r1' }])
  const state = h.store.getSnapshot()
  assert.deepEqual(state.posts.get('r1')?.map((entry) => entry.seq), [1, 2, 3, 4])
  assert.equal(state.dirty.size, 0)
  h.store.stop()
})

test('events that arrive while /state is in flight are buffered and replayed on top of it (C6)', async () => {
  const snapshots = [snapshot(3, [post(1), post(2), post(3)]), snapshot(4, [post(1), post(2), post(3), post(4)])]
  let current = snapshots[0]!
  const h = harness(() => current)
  h.store.start()
  await settle()
  h.push(resync(3))
  await h.store.selectRoom('r1')
  assert.equal(h.store.getSnapshot().atSeq, 3)
  let release: () => void = () => {}
  h.gate = new Promise<void>((resolve) => { release = resolve })
  h.push(resync(3))
  await settle()
  let state = h.store.getSnapshot()
  assert.equal(state.snapshotInFlight, true)
  assert.equal(state.atSeq, 3, 'the previous watermark stays until the new snapshot lands')
  h.push(change(4, 'post', 'r1'))
  h.push(change(5, 'bot', 'b9'))
  state = h.store.getSnapshot()
  assert.equal(state.pending.length, 2, 'buffered, not applied')
  assert.equal(state.dirty.size, 0)
  current = snapshots[1]!
  h.gate = undefined
  release()
  await settle()
  state = h.store.getSnapshot()
  assert.equal(state.atSeq, 4)
  assert.equal(state.snapshotInFlight, false)
  assert.equal(state.posts.get('r1')?.length, 4)
  assert.deepEqual([...state.dirty], ['bot:b9'], 'seq 4 is inside the snapshot; seq 5 is replayed')
  assert.equal(state.lastSeq, 5)
  h.store.stop()
})

test('a snapshot older than the resync that asked for it is followed by another fetch, bounded to 5 rounds', async () => {
  let current = snapshot(9, [post(1)])
  const h = harness(() => current)
  h.store.start()
  await settle()
  h.push(resync(9))
  await h.store.selectRoom('r1')
  assert.equal(h.store.getSnapshot().atSeq, 9)
  assert.equal(h.store.getSnapshot().needsResync, false)
  assert.equal(h.stateFetches.length, 2, 'the global snapshot + the room snapshot')
  // the host answers atSeq 9 to a resync at 20 (impossible under C6, but the loop must stay bounded)
  h.push(resync(20))
  await settle(40)
  assert.equal(h.stateFetches.length, 2 + 5, 'two snapshots, the resync fetch plus at most retryAbsoluteMax - 1 follow-ups')
  assert.equal(h.store.getSnapshot().needsResync, true)
  assert.match(h.store.getSnapshot().error ?? '', /lagging/u)
  current = snapshot(20)
  h.push(change(21, 'post', 'r1'))
  await settle()
  assert.equal(h.store.getSnapshot().atSeq, 20)
  assert.equal(h.store.getSnapshot().needsResync, false)
  h.store.stop()
})

test('stream failures reconnect with 1 s → 30 s backoff, give up after 50 attempts, and retryConnection restarts', async () => {
  const h = harness()
  h.streamError = new TransportError(0, undefined, 'refused')
  h.store.start()
  await settle(400)
  let state = h.store.getSnapshot()
  assert.equal(state.connection, 'failed')
  assert.equal(state.reconnectAttempt, 51)
  assert.equal(h.streams.length, 51)
  assert.equal(h.sleeps.length, 50)
  assert.deepEqual(h.sleeps.slice(0, 5), [1_000, 2_000, 4_000, 8_000, 16_000])
  assert.equal(h.sleeps.at(-1), 30_000)
  assert.deepEqual([1, 5, 6, 50].map((attempt) => reconnectDelayMs(attempt)), [1_000, 16_000, 30_000, 30_000])
  h.streamError = undefined
  h.store.retryConnection()
  await settle()
  state = h.store.getSnapshot()
  assert.equal(state.connection, 'open')
  assert.equal(state.reconnectAttempt, 0)
  assert.equal(state.error, undefined)
  // a clean close by the host reconnects with the Last-Event-ID of the last applied event
  h.push(resync(3))
  await settle()
  h.push(change(4, 'post', 'r1'))
  await settle()
  h.closeStream()
  await settle()
  assert.equal(h.streams.at(-1)?.cursor?.seq, 4)
  assert.equal(h.streams.at(-1)?.cursor?.epoch, E)
  assert.equal(h.store.getSnapshot().connection, 'open')
  h.store.stop()
})

test('a dirty resource that fails 5 times is dropped with an error; earlier failures back off', async () => {
  const h = harness(() => snapshot(0))
  h.store.start()
  await settle()
  h.push(resync(0))
  h.push(change(1, 'bot', 'b1'))
  await settle()
  h.resourceError = new TransportError(500, 'internal')
  h.scheduled.shift()!()
  await settle()
  assert.equal(h.store.getSnapshot().dirty.has('bot:b1'), true)
  assert.deepEqual(h.sleeps, [1_000], 'first failure: 1 s before the next try')
  assert.equal(h.store.getSnapshot().error, undefined)
  await h.runScheduled()
  assert.deepEqual(h.sleeps, [1_000, 2_000, 4_000, 8_000], 'each retry doubles the wait; the 5th failure drops the key')
  assert.equal(h.store.getSnapshot().dirty.has('bot:b1'), false)
  assert.match(h.store.getSnapshot().error ?? '', /bot:b1 unavailable/u)
  assert.equal(h.resourceFetches.length, 5)
  h.store.stop()
})

test('/state failures retry with backoff and stop after 5 (connection = failed)', async () => {
  const h = harness(() => { throw new TransportError(503, undefined) })
  h.store.start()
  await settle()
  h.stateError = new TransportError(503, undefined, 'authentication unavailable')
  await h.store.selectRoom('r1').catch(() => {})
  for (let i = 0; i < 4; i += 1) await settle()
  assert.equal(h.stateFetches.length, 5)
  assert.deepEqual(h.sleeps, [1_000, 2_000, 4_000, 8_000])
  assert.equal(h.store.getSnapshot().connection, 'failed')
  assert.match(h.store.getSnapshot().error ?? '', /authentication unavailable/u)
  h.store.stop()
})

test('send mints a fresh commandId per call and posts the full envelope', async () => {
  const h = harness()
  const first = await h.store.send({ type: 'room.markRead', roomId: 'r1' })
  const second = await h.store.send({ type: 'room.markRead', roomId: 'r1' })
  assert.equal(first.ok, true)
  assert.equal(h.commands.length, 2)
  assert.equal(h.commands[0]?.type, 'room.markRead')
  assert.equal(h.commands[0]?.commandId.length >= 8, true)
  assert.notEqual(h.commands[0]?.commandId, h.commands[1]?.commandId)
  assert.equal(second.commandId, h.commands[1]?.commandId)
  assert.equal(mintCommandId(0, () => 0).length >= 8, true)
  assert.match(mintCommandId(0, () => 0), /^[0-9a-z]{8}-[0-9a-z]{14}$/u)
})

test('malformed wire data is ignored with a warning; ping frames update liveness', async () => {
  const h = harness(() => snapshot(0))
  const warnings: string[] = []
  const transport: Transport = {
    http: { ping: async () => ({ ok: true, version: 't', epoch: E }), state: async () => snapshot(0), resource: async () => { throw new Error('x') }, command: async () => { throw new Error('x') } },
    events: (request) => { request.onOpen(); h.streams.push(request); return new Promise<void>((resolve) => { request.signal.addEventListener('abort', () => resolve(), { once: true }) }) },
  }
  const store = new ClientStore({ transport, sleep: async () => {}, schedule: () => {}, logger: { error: () => {}, warn: (message) => { warnings.push(message) } } })
  store.start()
  await settle()
  h.streams.at(-1)?.onEvent({ event: 'change', id: undefined, data: 'not json' })
  h.streams.at(-1)?.onEvent({ event: 'change', id: undefined, data: JSON.stringify({ type: 'change', epoch: E, seq: 1, kind: 'weird' }) })
  h.streams.at(-1)?.onEvent({ event: 'unknown', id: undefined, data: '{}' })
  assert.equal(warnings.length, 2)
  assert.equal(store.getSnapshot().lastSeq, undefined)
  h.streams.at(-1)?.onEvent(ping(0))
  assert.equal(store.getSnapshot().lastPingAt, 1)
  store.stop()
})

test('removeRoom / removeBot (design 002): a NotFound answer means "already deleted" — dropped locally, nothing thrown; BotInRoom and other failures are thrown and nothing is dropped', async () => {
  const h = harness(() => snapshot(3, [post(1)]))
  h.store.start()
  await settle()
  h.push(resync(3))
  await h.store.selectRoom('r1')
  assert.equal(h.store.getSnapshot().currentRoomId, 'r1')
  h.commandError = new TransportError(404, 'RoomNotFound', 'RoomNotFound: r1')
  await h.store.removeRoom('r1')
  const sent = h.commands.at(-1)
  assert.equal(sent?.type, 'room.remove')
  assert.equal(sent?.commandId.length >= 8, true, 'a minted commandId (F22 dedup)')
  assert.equal('roomId' in (sent ?? {}) && (sent as { roomId?: string }).roomId, 'r1')
  let state = h.store.getSnapshot()
  assert.deepEqual(state.rooms.map((room) => room.id), ['r2'], 'the missed event is repaired locally')
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.posts.has('r1'), false)
  h.commandError = new TransportError(409, 'BotInRoom', 'BotInRoom: b1: R1')
  await assert.rejects(h.store.removeBot('b1'), (error: unknown) => error instanceof TransportError && error.code === 'BotInRoom')
  assert.deepEqual(h.store.getSnapshot().bots.map((bot) => bot.id), ['b1'], 'a refusal leaves the bot alone')
  h.commandError = new TransportError(503, 'storageUnavailable', 'storageUnavailable')
  await assert.rejects(h.store.removeRoom('r2'))
  assert.deepEqual(h.store.getSnapshot().rooms.map((room) => room.id), ['r2'], 'a failed deletion leaves the room')
  assert.equal(h.commands.length, 3, 'a failed command is not retried (F22)')
  h.commandError = undefined
  await h.store.removeBot('b1')
  assert.equal(h.commands.at(-1)?.type, 'bot.remove')
  assert.deepEqual(h.store.getSnapshot().bots.map((bot) => bot.id), ['b1'], 'the record goes with the SSE event, not with the answer')
  h.store.stop()
})

test('clearHistory (design 004): room.clearHistory with a minted commandId; the clear point arrives through the kind=room refetch; RoomNotFound drops the room silently, other refusals are thrown and nothing is dropped', async () => {
  const h = harness(() => snapshot(3, [post(1), post(2)]))
  h.store.start()
  await settle()
  h.push(resync(3))
  await h.store.selectRoom('r1')
  await h.store.clearHistory('r1')
  const sent = h.commands.at(-1)
  assert.equal(sent?.type, 'room.clearHistory')
  assert.equal(sent?.commandId.length >= 8, true, 'a minted commandId (F22: a second click is a real clear)')
  assert.equal('roomId' in (sent ?? {}) && (sent as { roomId?: string }).roomId, 'r1')
  let state = h.store.getSnapshot()
  assert.equal(state.currentRoomId, 'r1', 'the room stays: nothing is patched locally, the RoomDto comes with the refetch')
  assert.equal(state.expandedClears.size, 0)
  // C5 → the rooms-row write dirties the current room → `/resource?kind=room` lands the clear point (K6).
  h.pages.set('room:r1', { kind: 'room', room: { id: 'r1', name: 'R1', memberIds: ['b1'], replyMode: 'all', clearPoint: { seq: 2, at: 99 } } })
  h.push(change(4, 'room', 'r1'))
  await h.runScheduled()
  state = h.store.getSnapshot()
  assert.deepEqual(state.expandedClears.get('r1'), { seq: 2, expanded: false })
  // expandClearPost: a target in the fold region unfolds; a later one does not.
  h.store.expandClearPost('r1', 'p2')
  assert.deepEqual(h.store.getSnapshot().expandedClears.get('r1'), { seq: 2, expanded: true })
  const expanded = h.store.getSnapshot()
  h.store.expandClearPost('r1', 'p3')
  h.store.expandClear('r9')
  assert.equal(h.store.getSnapshot(), expanded, 'no churn: no listener is woken for a no-op')
  h.store.expandClear('r1')
  assert.equal(h.store.getSnapshot(), expanded, 'already unfolded')
  h.store.stop()

  const gone = harness(() => snapshot(3, [post(1)]))
  gone.store.start()
  await settle()
  gone.push(resync(3))
  await gone.store.selectRoom('r1')
  gone.commandError = new TransportError(404, 'RoomNotFound', 'RoomNotFound: r1')
  await gone.store.clearHistory('r1')
  state = gone.store.getSnapshot()
  assert.equal(state.currentRoomId, undefined, 'F1: deleted elsewhere — dropped like removeRoom, nothing thrown')
  assert.equal(state.posts.has('r1'), false)
  gone.commandError = new TransportError(503, 'storageUnavailable', 'storageUnavailable')
  await assert.rejects(gone.store.clearHistory('r2'))
  assert.deepEqual(gone.store.getSnapshot().rooms.map((room) => room.id), ['r2'], 'F9 / F10: a failed clear leaves the room alone')
  assert.equal(gone.commands.length, 2, 'a failed command is not retried (F22)')
  gone.store.stop()
})

test('a /resource page that lands after the removed event of its record is dropped (design 002): the deleted room and bot are not put back into the lists', async () => {
  const h = harness(() => snapshot(3))
  h.pages.set('room:r1', { kind: 'room', room: { id: 'r1', name: 'R1', memberIds: ['b1'], replyMode: 'all' } })
  h.pages.set('bot:b1', { kind: 'bot', bot: bot('b1') })
  let release: () => void = () => undefined
  h.resourceGate = new Promise<void>((resolve) => { release = resolve })
  const removed = (seq: number, body: Record<string, unknown>): SseMessage => ({ event: 'change', id: `${E}:${String(seq)}`, data: JSON.stringify({ type: 'change', epoch: E, seq, removed: true, ...body }) })
  h.store.start()
  await settle()
  h.push(resync(3))
  await settle()
  await h.store.selectRoom('r1')
  h.push(change(4, 'room', 'r1'))
  h.push(change(5, 'bot', 'b1'))
  await h.runScheduled()
  assert.equal(h.resourceFetches.length, 1, 'the room page is in flight (sampled before the deletion)')
  // The removals arrive while the page is still on the wire.
  h.push(removed(6, { kind: 'room', id: 'r1' }))
  h.push(removed(7, { kind: 'bot', id: 'b1' }))
  await settle()
  release()
  await settle(12)
  await h.runScheduled()
  const state = h.store.getSnapshot()
  assert.equal(state.rooms.some((room) => room.id === 'r1'), false, 'the late page did not put the room back')
  assert.equal(state.bots.length, 0, 'nor the bot')
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.dirty.size, 0)
  assert.equal(h.resourceFetches.length, 2, 'the bot page was already asked for before its event; it is dropped the same way')
  assert.equal(state.error, undefined)
  h.store.stop()
})

test('removed events (design 002) never schedule a refetch: the deleted room\'s records and their pending dirty marks leave the cache, no `/resource` is asked', async () => {

  const h = harness(() => snapshot(3, [post(1), post(2)]))
  h.store.start()
  await settle()
  h.push(resync(3))
  await h.store.selectRoom('r1')
  h.push(change(4, 'turn', 'op1'))
  h.push(change(5, 'post', 'r1'))
  await settle()
  assert.deepEqual([...h.store.getSnapshot().dirty].sort(), ['post:r1', 'turn:op1'])
  const removed = (seq: number, body: Record<string, unknown>): SseMessage => ({ event: 'change', id: `${E}:${String(seq)}`, data: JSON.stringify({ type: 'change', epoch: E, seq, removed: true, ...body }) })
  h.push(removed(6, { kind: 'room', id: 'r1' }))
  h.push(removed(7, { kind: 'turn', id: 'op1' }))
  h.push(removed(8, { kind: 'item', id: 'i1' }))
  h.push(removed(9, { kind: 'dispatch', id: 'd1' }))
  h.push(removed(10, { kind: 'post', roomId: 'r1' }))
  await settle()
  const state = h.store.getSnapshot()
  assert.equal(state.currentRoomId, undefined)
  assert.equal(state.posts.has('r1'), false)
  assert.equal(state.dirty.size, 0, 'nothing to refetch: the stale marks went with the records')
  await h.runScheduled()
  assert.deepEqual(h.resourceFetches, [], 'no refetch of a deleted record (it would 400 and be retried five times)')
  assert.equal(h.store.getSnapshot().error, undefined)
  h.store.stop()
})
