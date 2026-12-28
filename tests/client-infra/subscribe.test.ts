/**
 * host/api/subscribe: storage table → resource translation (design 4.2) and the F30 rule — a
 * listener failure becomes a bus fault, never an exception at the emitter.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventBus } from '../../host/api/eventBus.ts'
import type { DomainChanged } from '../../host/api/domain-change.ts'
import { resourceOf, subscribeDomain, subscribeFacade } from '../../host/api/subscribe.ts'
import type { Facade, RoomSummary } from '../../host/facade.ts'

const put = (table: string, key: string, domain = 'dsh_bot_rooms'): DomainChanged => ({ domain, table, key, operation: 'put' })

test('resourceOf maps every client-visible table; posts keys are chunkKey(roomId, n) = <roomId>_<n>', () => {
  assert.deepEqual(resourceOf(put('posts', 'room-1_3')), { type: 'change', kind: 'post', roomId: 'room-1' })
  assert.deepEqual(resourceOf(put('posts', 'r_2026_2')), { type: 'change', kind: 'post', roomId: 'r_2026' })
  assert.deepEqual(resourceOf(put('posts', 'room-1')), { type: 'change', kind: 'post', roomId: 'room-1' }, 'a key without a chunk suffix is taken as the room')
  assert.deepEqual(resourceOf(put('items', 'item-9', 'dsh_bot_rooms')), { type: 'change', kind: 'item', id: 'item-9' })
  assert.equal(resourceOf(put('posts', 'r_1', 'dsh-bot-rooms')), undefined, 'the dash form is never a dsh unit name')
  // A turns record is keyed by `turnKey(operationId)`; the event names the operationId the client refetches by (#36).
  assert.deepEqual(resourceOf(put('turns', 'turn__p1__b1')), { type: 'change', kind: 'turn', id: 'turn:p1:b1' })
  assert.deepEqual(resourceOf(put('turns', 'turn__mail__m1')), { type: 'change', kind: 'turn', id: 'turn:mail:m1' })
  assert.deepEqual(resourceOf({ ...put('turns', 'turn__p1__b1'), operation: 'deleted' }), { type: 'change', kind: 'turn', id: 'turn:p1:b1', removed: true }, 'a deletion carries removed for every kind (design 002)')
  assert.deepEqual(resourceOf({ ...put('posts', 'room-1_3'), operation: 'deleted' }), { type: 'change', kind: 'post', roomId: 'room-1', removed: true })
  assert.deepEqual(resourceOf({ ...put('rooms', 'r1'), operation: 'deleted' }), { type: 'change', kind: 'room', id: 'r1', removed: true })
  assert.equal('removed' in resourceOf(put('bots', 'b1'))!, false, 'a put never carries removed')
  assert.deepEqual(resourceOf(put('bots', 'b1')), { type: 'change', kind: 'bot', id: 'b1' })
  assert.deepEqual(resourceOf(put('rooms', 'r1')), { type: 'change', kind: 'room', id: 'r1' })
  assert.deepEqual(resourceOf(put('dispatches', 'd1')), { type: 'change', kind: 'dispatch', id: 'd1' })
})

test('resourceOf ignores other domains and tables without a client resource', () => {
  for (const table of ['mails', 'commands', 'allowlist', 'backends', '']) assert.equal(resourceOf(put(table, 'x')), undefined)
  assert.equal(resourceOf(put('posts', 'r#1', 'other-domain')), undefined)
})

test('subscribeDomain enqueues our changes only and turns a failure into a bus fault (F30)', () => {
  const bus = new EventBus({ epoch: 'e', size: 8 })
  const faults: unknown[] = []
  bus.onFault((error) => faults.push(error))
  const listeners: Array<(change: DomainChanged) => void> = []
  let disposed = 0
  const dispose = subscribeDomain({
    on: (_name, listener) => { listeners.push(listener); return () => { disposed += 1 } },
  }, bus)
  assert.equal(listeners.length, 1)
  const listener = listeners[0]!
  listener(put('posts', 'r1_1'))
  listener(put('mails', 'm1'))
  listener(put('bots', 'b2', 'someone-else'))
  listener(put('bots', 'b2'))
  assert.deepEqual(bus.drain(0).map((event) => (event as { id?: string; roomId?: string }).id ?? (event as { roomId?: string }).roomId), ['r1', 'b2'])
  // a poisoned event makes publish throw inside the listener → fault, not an exception
  const bomb = Object.create(null) as DomainChanged
  Object.defineProperty(bomb, 'domain', { get() { throw new Error('poisoned') } })
  const originalError = console.error
  console.error = () => {}
  try {
    assert.doesNotThrow(() => listener(bomb))
  } finally {
    console.error = originalError
  }
  assert.equal(faults.length, 1)
  assert.equal((faults[0] as Error).message, 'poisoned')
  assert.equal(bus.latest, 2)
  dispose()
  assert.equal(disposed, 1)
})

test('subscribeFacade pushes room summaries and turn board entries as kind=room / kind=turn payloads', () => {
  const bus = new EventBus({ epoch: 'e', size: 8 })
  const roomListeners: Array<(summary: RoomSummary) => void> = []
  const turnListeners: Array<(opId: string, state: string) => void> = []
  const facade = {
    rooms: { subscribe: (listener: (summary: RoomSummary) => void) => { roomListeners.push(listener); return () => {} } },
    turns: {
      subscribe: (listener: (opId: string, state: string) => void) => { turnListeners.push(listener); return () => {} },
      get: (opId: string) => opId === 'turn:p1:b1'
        ? { operationId: opId, roomId: 'r1', botId: 'b1', trigger: { kind: 'post', roomId: 'r1', postId: 'p1' }, state: 'reserved', attempts: 0, context: '', contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 0 }
        : undefined,
      // Design 008 K6: the exit reads the ring through the Facade; a turn without one sends no `activity` key.
      activityOf: () => undefined,
      // The stored record's clock (`Turn` has none): read through the Facade, no cast past it.
      updatedAtOf: (opId: string) => (opId === 'turn:p1:b1' ? 9 : undefined),
      // Design 011 N3 / F7: the memory-only `fork` / `queuedReason`; a turn with neither sends no key.
      lineOf: () => undefined,
    },
  } as unknown as Pick<Facade, 'rooms' | 'turns'>
  subscribeFacade(facade, bus, { now: () => 7 })
  roomListeners[0]!({ id: 'r1', name: 'Room', memberCount: 2, replyMode: 'all', designatedBotId: undefined, defaultWorkingDir: '/tmp', unread: 1, postCount: 5, lastSeq: 5, lastAt: undefined })
  turnListeners[0]!('turn:p1:b1', 'delivered')
  turnListeners[0]!('turn:gone', 'failed')
  const events = bus.drain(0) as Array<{ kind: string; id?: string; summary?: Record<string, unknown>; turn?: Record<string, unknown> }>
  assert.equal(events[0]?.kind, 'room')
  assert.deepEqual(events[0]?.summary, { id: 'r1', name: 'Room', memberCount: 2, replyMode: 'all', defaultWorkingDir: '/tmp', unread: 1, postCount: 5, lastSeq: 5 })
  assert.equal(events[1]?.kind, 'turn')
  assert.deepEqual(events[1]?.turn, { operationId: 'turn:p1:b1', roomId: 'r1', botId: 'b1', state: 'delivered', postId: 'p1', since: 7, updatedAt: 9 }, 'the stored updatedAt, not the push clock')
  assert.equal(events[2]?.turn, undefined, 'a removed turn still invalidates; the client refetches and finds nothing')
  assert.equal(events[2]?.id, 'turn:gone')
})
