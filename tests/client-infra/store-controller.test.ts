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
  nextSnapshot: () => StateDto
  /** When set, `/state` waits on it before answering (drives the in-flight window). */
  gate: Promise<void> | undefined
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
    streamError: undefined, stateError: undefined, resourceError: undefined,
    nextSnapshot: snapshotProvider, pages, gate: undefined,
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
        const key = query.kind === 'post' ? `post:${query.roomId}` : `${query.kind}:${query.id}`
        const page = pages.get(key)
        if (page === undefined) throw new TransportError(404, 'PostNotFound')
        return page
      },
      command: async (command) => {
        commands.push(command)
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
