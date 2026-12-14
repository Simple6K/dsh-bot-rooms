/**
 * SSE wire helpers (design 4.2 / F19 / F20): `<epoch>:<seq>` ids, frame serialization, resync detection.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ChangeEventDtoSchema, ResyncEventDtoSchema, SseEventDtoSchema, eventId, parseEventId, sseFrame,
} from '../../shared/protocol/events.ts'

test('eventId round-trips through parseEventId', () => {
  assert.equal(eventId('abc', 7), 'abc:7')
  assert.deepEqual(parseEventId('abc:7'), { epoch: 'abc', seq: 7 })
  assert.deepEqual(parseEventId('a:b:12'), { epoch: 'a:b', seq: 12 })
})

test('parseEventId rejects malformed Last-Event-ID so the caller resyncs', () => {
  for (const bad of ['', ':5', 'abc:', 'abc:-1', 'abc:1x', 'abc']) {
    assert.equal(parseEventId(bad), undefined, bad)
  }
  assert.equal(parseEventId(null), undefined)
  assert.equal(parseEventId(undefined), undefined)
})

test('sseFrame writes id, event and a JSON data line', () => {
  const frame = sseFrame({ type: 'change', epoch: 'e1', seq: 3, kind: 'post', roomId: 'r1' })
  assert.equal(frame, `id: e1:3\nevent: change\ndata: {"type":"change","epoch":"e1","seq":3,"kind":"post","roomId":"r1"}\n\n`)
  const data = JSON.parse(frame.slice(frame.indexOf('data: ') + 6))
  assert.deepEqual(SseEventDtoSchema.parse(data), { type: 'change', epoch: 'e1', seq: 3, kind: 'post', roomId: 'r1' })
})

test('schema accepts change, resync and ping; rejects unknown kinds', () => {
  assert.equal(SseEventDtoSchema.safeParse({ type: 'resync', epoch: 'e', seq: 1 }).success, true)
  assert.equal(SseEventDtoSchema.safeParse({ type: 'ping', epoch: 'e', seq: 1, at: 5 }).success, true)
  assert.equal(ResyncEventDtoSchema.safeParse({ type: 'resync', epoch: 'e', seq: -1 }).success, false)
  assert.equal(ChangeEventDtoSchema.safeParse({ type: 'change', epoch: 'e', seq: 1, kind: 'nope' }).success, false)
  assert.equal(ChangeEventDtoSchema.safeParse({ type: 'change', epoch: 'e', seq: 1, kind: 'turn', turn: { operationId: 't', roomId: 'r', botId: 'b', state: 'delivered', since: 1, updatedAt: 1 } }).success, true)
})

test('a change may carry removed: true (design 002, additive); an old event without it still parses and only the literal true is accepted', () => {
  assert.deepEqual(ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'room', id: 'r1', removed: true }), { type: 'change', epoch: 'e', seq: 1, kind: 'room', id: 'r1', removed: true })
  assert.deepEqual(ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'post', roomId: 'r1', removed: true }).removed, true)
  assert.equal('removed' in ChangeEventDtoSchema.parse({ type: 'change', epoch: 'e', seq: 1, kind: 'bot', id: 'b1' }), false)
  for (const bad of [false, 'true', 1, null]) {
    assert.equal(ChangeEventDtoSchema.safeParse({ type: 'change', epoch: 'e', seq: 1, kind: 'bot', id: 'b1', removed: bad }).success, false, String(bad))
  }
})
