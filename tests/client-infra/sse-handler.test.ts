/**
 * host/api/sse: Last-Event-ID handling, immediate resync on a stale cursor, backpressure through
 * write()/drain, keep-alive frames, fault → resync, cleanup on close, and route registration
 * (design 4.2, 4.4 SSE row, F19/F20/F30/F21). The response is a structural fake; frames are
 * decoded with the client parser to prove both ends agree on the wire format.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerApiRoutes, sseHandler, type SseResponse, type SseTimers } from '../../host/api/sse.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'
import { SseParser, type SseMessage } from '../../client/transport/sse.ts'

class FakeResponse implements SseResponse {
  readonly frames: string[] = []
  status: number | undefined
  headers: Record<string, string> | undefined
  closed = false
  /** Next write() reports a full socket buffer (backpressure). */
  pauseNextWrite = false
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()

  writeHead(status: number, headers?: Record<string, string>): void { this.status = status; this.headers = headers }
  write(chunk: string): boolean {
    this.frames.push(chunk)
    if (this.pauseNextWrite) {
      this.pauseNextWrite = false
      return false
    }
    return true
  }
  end(chunk?: string): void {
    if (chunk !== undefined) this.frames.push(chunk)
    this.closed = true
  }
  on(event: string, listener: (...args: unknown[]) => void): unknown {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return undefined
  }
  off(event: string, listener: (...args: unknown[]) => void): unknown {
    this.listeners.get(event)?.delete(listener)
    return undefined
  }
  emit(event: string): void { for (const listener of [...(this.listeners.get(event) ?? [])]) listener() }
  listenerCount(event: string): number { return this.listeners.get(event)?.size ?? 0 }
  events(): SseMessage[] {
    const parser = new SseParser()
    return this.frames.flatMap((frame) => parser.push(frame)).filter((message) => message.event !== 'message')
  }
  changes(): SseMessage[] { return this.events().filter((message) => message.event === 'change') }
  ids(): (string | undefined)[] { return this.changes().map((message) => message.id) }
}

function fakeTimers(): SseTimers & { tick(): void; cleared: unknown[] } {
  let callback: (() => void) | undefined
  const cleared: unknown[] = []
  return {
    setInterval: (fn) => { callback = fn; return 'timer' },
    clearInterval: (handle) => { cleared.push(handle) },
    tick: () => { callback?.() },
    cleared,
  }
}

const change = (id: string) => ({ type: 'change' as const, kind: 'post' as const, roomId: id })
const connect = (res: FakeResponse, bus: EventBus, headers: Record<string, string | string[] | undefined> = {}, timers = fakeTimers(), method = 'GET') => {
  sseHandler({ method, headers }, res, { bus, timers, pingIntervalMs: 2_000, now: () => 42 })
  return timers
}

test('without Last-Event-ID the first frame is an immediate resync carrying the latest seq, then live events follow', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  bus.publish(change('r1'))
  bus.publish(change('r2'))
  const res = new FakeResponse()
  connect(res, bus)
  assert.equal(res.status, 200)
  assert.equal(res.headers?.['Content-Type'], 'text/event-stream; charset=utf-8')
  assert.equal(res.frames[0], ': connected\n\n')
  const [resync, ...rest] = res.events()
  assert.equal(resync?.event, 'resync')
  assert.equal(resync?.id, undefined, 'control frames carry no id so Last-Event-ID names the last change event')
  assert.deepEqual(JSON.parse(resync!.data), { type: 'resync', epoch: 'e1', seq: 2 })
  assert.deepEqual(rest, [])
  bus.publish(change('r3'))
  bus.publish(change('r4'))
  const live = res.events().filter((message) => message.event === 'change')
  assert.deepEqual(live.map((message) => message.id), ['e1:3', 'e1:4'])
  assert.equal((JSON.parse(live[0]!.data) as SseEventDto).seq, 3)
})

test('a valid Last-Event-ID resumes after that seq with no resync', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  bus.publish(change('r1'))
  bus.publish(change('r2'))
  const res = new FakeResponse()
  connect(res, bus, { 'last-event-id': 'e1:1' })
  assert.deepEqual(res.events().map((message) => message.id), ['e1:2'])
  // an array header (node joins duplicates) resolves to its first value
  const res2 = new FakeResponse()
  connect(res2, bus, { 'last-event-id': ['e1:2', 'e1:1'] })
  assert.deepEqual(res2.events(), [])
})

test('a cursor behind the ring, from another epoch, or malformed gets a resync instead of a gap (F20)', () => {
  const bus = new EventBus({ epoch: 'e1', size: 4 })
  for (let i = 1; i <= 6; i += 1) bus.publish(change(`r${String(i)}`))
  for (const lastEventId of ['e1:1', 'other:5', 'nope']) {
    const res = new FakeResponse()
    connect(res, bus, { 'last-event-id': lastEventId })
    const events = res.events()
    assert.equal(events.length, 1)
    assert.equal(events[0]?.event, 'resync')
    assert.deepEqual(JSON.parse(events[0]!.data), { type: 'resync', epoch: 'e1', seq: 6 })
  }
})

test('write() === false pauses the pump; drain resumes it and no event is lost (backpressure)', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  const res = new FakeResponse()
  connect(res, bus)
  res.pauseNextWrite = true
  for (let i = 1; i <= 3; i += 1) bus.publish(change(`r${String(i)}`))
  assert.deepEqual(res.ids(), ['e1:1'], 'the frame that filled the buffer is written; the rest wait')
  bus.publish(change('r4'))
  assert.deepEqual(res.ids(), ['e1:1'])
  res.emit('drain')
  assert.deepEqual(res.ids(), ['e1:1', 'e1:2', 'e1:3', 'e1:4'])
})

test('a paused connection that fell behind the ring is told to resync, not disconnected (F20)', () => {
  const bus = new EventBus({ epoch: 'e1', size: 4 })
  const res = new FakeResponse()
  connect(res, bus)
  res.pauseNextWrite = true
  for (let i = 1; i <= 8; i += 1) bus.publish(change(`r${String(i)}`))
  assert.deepEqual(res.ids(), ['e1:1'])
  res.emit('drain')
  const events = res.events()
  assert.equal(events.at(-1)?.event, 'resync')
  assert.deepEqual(JSON.parse(events.at(-1)!.data), { type: 'resync', epoch: 'e1', seq: 8 })
  assert.equal(res.closed, false)
})

test('a bus fault asks every open connection to resync (F30)', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  const a = new FakeResponse()
  const b = new FakeResponse()
  connect(a, bus, { 'last-event-id': 'e1:0' })
  connect(b, bus, { 'last-event-id': 'e1:0' })
  bus.publish(change('r1'))
  const originalError = console.error
  console.error = () => {}
  try {
    bus.fault(new Error('storage exploded'))
  } finally {
    console.error = originalError
  }
  for (const res of [a, b]) {
    const last = res.events().at(-1)
    assert.equal(last?.event, 'resync')
    assert.deepEqual(JSON.parse(last!.data), { type: 'resync', epoch: 'e1', seq: 1 })
  }
  // the resync moved the cursor: nothing older is replayed on the next pump
  bus.publish(change('r2'))
  assert.deepEqual(a.ids().slice(-1), ['e1:2'])
})

test('keep-alive ping frames carry the connection cursor and stop on close', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  const res = new FakeResponse()
  const timers = connect(res, bus)
  bus.publish(change('r1'))
  timers.tick()
  const ping = res.events().find((message) => message.event === 'ping')
  assert.deepEqual(JSON.parse(ping!.data), { type: 'ping', epoch: 'e1', seq: 1, at: 42 })
  assert.ok(res.frames.some((frame) => frame.startsWith('event: ping')), 'the ping frame has no id: line of its own')
  assert.ok(!res.frames.some((frame) => frame.startsWith('event: ping') && frame.includes('id:')))
  res.emit('close')
  assert.deepEqual(timers.cleared, ['timer'])
  const written = res.frames.length
  bus.publish(change('r2'))
  assert.equal(res.frames.length, written, 'a closed connection writes nothing')
  assert.equal(res.listenerCount('drain') + res.listenerCount('close') + res.listenerCount('error'), 0)
})

test('pingIntervalMs 0 disables keep-alive; a non-GET method is refused with 405', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  const res = new FakeResponse()
  sseHandler({ method: 'GET', headers: {} }, res, { bus, pingIntervalMs: 0, timers: fakeTimers() })
  assert.equal(res.events().length, 1)
  const refused = new FakeResponse()
  sseHandler({ method: 'POST', headers: {} }, refused, { bus, pingIntervalMs: 0, timers: fakeTimers() })
  assert.equal(refused.status, 405)
  assert.equal(refused.closed, true)
})

test('registerApiRoutes wires GET /ping and GET /events as authenticated exact routes and disposes both', () => {
  const bus = new EventBus({ epoch: 'e1', size: 8 })
  const routes: Array<{ kind: string; path: string; auth?: string; handler: (req: unknown, res: unknown) => unknown }> = []
  const dispose = registerApiRoutes({
    register: (route) => { routes.push(route as (typeof routes)[number]); return () => { routes.splice(routes.indexOf(route as (typeof routes)[number]), 1) } },
  }, { bus, ping: () => ({ ok: true, version: '1.2.3', epoch: 'e1' }), sse: { pingIntervalMs: 0 } })
  assert.deepEqual(routes.map((route) => [route.kind, route.path, route.auth]), [
    ['exact', ROUTES.ping, 'required'],
    ['exact', ROUTES.events, 'required'],
  ])
  const ping = new FakeResponse()
  routes[0]!.handler({ method: 'GET', headers: {} }, ping)
  assert.equal(ping.status, 200)
  assert.equal(ping.headers?.['Content-Type'], 'application/json; charset=utf-8')
  assert.deepEqual(JSON.parse(ping.frames[0]!), { ok: true, version: '1.2.3', epoch: 'e1' })
  const head = new FakeResponse()
  routes[0]!.handler({ method: 'HEAD', headers: {} }, head)
  assert.equal(head.status, 200)
  const post = new FakeResponse()
  routes[0]!.handler({ method: 'POST', headers: {} }, post)
  assert.equal(post.status, 405)
  const events = new FakeResponse()
  routes[1]!.handler({ method: 'GET', headers: { 'last-event-id': 'e1:0' } }, events)
  assert.equal(events.status, 200)
  assert.equal(events.headers?.['Content-Type'], 'text/event-stream; charset=utf-8')
  assert.equal(events.events().length, 0, 'cursor e1:0 on an empty ring is valid: no resync')
  dispose()
  assert.equal(routes.length, 0)
})
