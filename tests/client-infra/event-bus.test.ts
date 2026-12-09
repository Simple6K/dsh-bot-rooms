/**
 * host/api/eventBus: ring semantics (1024, overwrite oldest), cursor judgement (epoch / behind /
 * ahead), and the "publishing never throws" rule (design 4.4 EventBus row, F20, F30).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventBus, judgeCursor } from '../../host/api/eventBus.ts'
import { EVENT_BUS_RING } from '../../shared/protocol/constants.ts'
import { eventId } from '../../shared/protocol/events.ts'

const change = (id: string) => ({ type: 'change' as const, kind: 'bot' as const, id })

test('publish stamps 1-based seqs and drain returns the retained window oldest-first', () => {
  const bus = new EventBus({ epoch: 'e1', size: 4 })
  assert.equal(bus.oldest, 0)
  assert.equal(bus.latest, 0)
  assert.deepEqual(bus.drain(0), [])
  for (let i = 1; i <= 3; i += 1) assert.equal(bus.publish(change(`b${String(i)}`)), i)
  assert.equal(bus.latest, 3)
  assert.equal(bus.oldest, 1)
  assert.deepEqual(bus.drain(0).map((event) => event.seq), [1, 2, 3])
  assert.deepEqual(bus.drain(2).map((event) => event.seq), [3])
  assert.deepEqual(bus.drain(3), [])
  assert.deepEqual(bus.drain(0, 2).map((event) => event.seq), [1, 2])
})

test('the ring overwrites the oldest event and moves the oldest cursor (1024 default)', () => {
  const bus = new EventBus({ epoch: 'e1' })
  assert.equal(bus.size, EVENT_BUS_RING)
  for (let i = 0; i < EVENT_BUS_RING + 2; i += 1) bus.publish(change(`b${String(i)}`))
  assert.equal(bus.latest, EVENT_BUS_RING + 2)
  assert.equal(bus.oldest, 3)
  const all = bus.drain(0)
  assert.equal(all.length, EVENT_BUS_RING)
  assert.equal(all[0]?.seq, 3)
  assert.equal(all.at(-1)?.seq, EVENT_BUS_RING + 2)
  // seq → index mapping stays correct across the wrap
  assert.equal((all.find((event) => event.seq === 600) as { id?: string } | undefined)?.id, 'b599')
})

test('events carry the epoch and the wire id is <epoch>:<seq>', () => {
  const bus = new EventBus({ epoch: 'abc', size: 2 })
  const seq = bus.publish(change('x'))
  const [event] = bus.drain(0)
  assert.equal(event?.epoch, 'abc')
  assert.equal(event?.seq, seq)
  assert.equal(eventId(event!.epoch, event!.seq), `abc:${String(seq)}`)
})

test('subscribers are notified per publish in order; a throwing subscriber is a fault, not an exception', () => {
  const bus = new EventBus({ epoch: 'e', size: 8 })
  const seen: number[] = []
  const faults: unknown[] = []
  const originalError = console.error
  console.error = () => {}
  try {
    bus.onFault((error) => faults.push(error))
    bus.subscribe((seq) => { seen.push(seq) })
    const boom = new Error('boom')
    const unsubscribeThrowing = bus.subscribe(() => { throw boom })
    assert.equal(bus.publish(change('a')), 1)
    assert.equal(bus.publish(change('b')), 2)
    unsubscribeThrowing()
  } finally {
    console.error = originalError
  }
  assert.deepEqual(seen, [1, 2])
  assert.equal(faults.length, 2)
  assert.equal((faults[0] as Error).message, 'boom')
  const unsubscribe = bus.subscribe(() => {})
  unsubscribe()
  assert.doesNotThrow(() => bus.publish(change('c')))
})

test('a fault listener that throws is contained', () => {
  const bus = new EventBus({ epoch: 'e', size: 8 })
  const originalError = console.error
  console.error = () => {}
  try {
    bus.onFault(() => { throw new Error('nested') })
    const seen: unknown[] = []
    bus.onFault((error) => seen.push(error))
    assert.doesNotThrow(() => bus.fault(new Error('outer')))
    assert.equal(seen.length, 1)
  } finally {
    console.error = originalError
  }
})

test('constructor validates the size and mints a random epoch', () => {
  assert.throws(() => new EventBus({ size: 0 }), /bad size/u)
  assert.notEqual(new EventBus().epoch, new EventBus().epoch)
  assert.match(new EventBus().epoch, /^[0-9a-f]{16}$/u)
})

test('judgeCursor: a missing or malformed Last-Event-ID asks for a resync', () => {
  const base = { epoch: 'e', oldest: 1, latest: 10 }
  assert.deepEqual(judgeCursor({ ...base, lastEventId: undefined }), { kind: 'resync', reason: 'no-id' })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: null }), { kind: 'resync', reason: 'no-id' })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'garbage' }), { kind: 'resync', reason: 'bad-id' })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:-1' }), { kind: 'resync', reason: 'bad-id' })
})

test('judgeCursor: a different epoch or a cursor outside the ring asks for a resync (F20)', () => {
  const base = { epoch: 'e', oldest: 5, latest: 10 }
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'other:7' }), { kind: 'resync', reason: 'epoch' })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:3' }), { kind: 'resync', reason: 'behind' })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:11' }), { kind: 'resync', reason: 'ahead' })
  assert.deepEqual(judgeCursor({ epoch: 'e', oldest: 0, latest: 0, lastEventId: 'e:0' }), { kind: 'ok', after: 0 })
  assert.deepEqual(judgeCursor({ epoch: 'e', oldest: 0, latest: 0, lastEventId: 'e:1' }), { kind: 'resync', reason: 'ahead' })
})

test('judgeCursor: a cursor at or just below the oldest retained event continues the stream', () => {
  const base = { epoch: 'e', oldest: 5, latest: 10 }
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:4' }), { kind: 'ok', after: 4 })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:10' }), { kind: 'ok', after: 10 })
  assert.deepEqual(judgeCursor({ ...base, lastEventId: 'e:7' }), { kind: 'ok', after: 7 })
})
