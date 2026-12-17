/**
 * `host/backends/session-key.ts` (design 003 N2 / N6): the (bot, room) key every adapter keeps sessions
 * by, and the `backends` row after a room reports a session id — the other rooms keep theirs, and a bot
 * rebound to another kind never hands its old kind's session ids to the new one.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sessionKey, sessionKeyPrefix, withSessionEntry } from '../../host/backends/session-key.ts'
import type { BackendRecord } from '../../host/storage/records.ts'

describe('session key (design 003)', () => {
  it('joins the pair with a separator no generated id contains, so a prefix names one bot exactly', () => {
    assert.equal(sessionKey('bot_1', 'room_1'), 'bot_1\u0000room_1')
    assert.equal(sessionKey('bot_1', undefined), 'bot_1\u0000')
    assert.equal(sessionKey('bot_1', 'room_1').startsWith(sessionKeyPrefix('bot_1')), true)
    assert.equal(sessionKey('bot_10', 'room_1').startsWith(sessionKeyPrefix('bot_1')), false)
  })
})

describe('withSessionEntry (design 003 N6)', () => {
  const row = (kind: BackendRecord['kind'], sessions: BackendRecord['sessions']): BackendRecord => ({ botId: 'bot_1', kind, sessions, workers: [] })

  it('a room\'s entry is replaced, the other rooms keep theirs', () => {
    const a = { roomId: 'room_a', sessionId: 'sess-a' }
    const b = { roomId: 'room_b', sessionId: 'sess-b' }
    const next = withSessionEntry(row('cli-acp', [a, b]), 'cli-acp', 'room_b', 'sess-b2')
    assert.deepEqual(next.sessions, [a, { roomId: 'room_b', sessionId: 'sess-b2' }])
    assert.deepEqual(withSessionEntry(row('cli-acp', [a]), 'cli-acp', 'room_c', 'sess-c').sessions, [a, { roomId: 'room_c', sessionId: 'sess-c' }])
  })

  it('a bot rebound to another kind starts over: the old kind\'s session ids never reach the new one', () => {
    const next = withSessionEntry(row('cli-acp', [{ roomId: 'room_a', sessionId: 'acp-a' }, { roomId: 'room_b', sessionId: 'acp-b' }]), 'ccb-dev', 'room_a', 'ccb-a')
    assert.equal(next.kind, 'ccb-dev')
    assert.deepEqual(next.sessions, [{ roomId: 'room_a', sessionId: 'ccb-a' }], 'room B\'s ACP id is gone, not handed to the stream-json backend')
  })
})
