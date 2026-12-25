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

describe('withSessionEntry · worktreePath (design 011 F6 / N7)', () => {
  const row = (kind: BackendRecord['kind'], sessions: BackendRecord['sessions']): BackendRecord => ({ botId: 'bot_1', kind, sessions, workers: [] })
  const plain = { roomId: 'room_a', sessionId: 'sess-a' }
  const inWorktree = { roomId: 'room_b', sessionId: 'sess-b', worktreePath: '/repo/.agents/worktrees/bot-rooms-bot_1-abc' }

  it('a path given with the id lands in the same single write: one complete entry, the other rooms untouched', () => {
    const next = withSessionEntry(row('dsh-agent', [plain]), 'dsh-agent', 'room_b', 'sess-b', inWorktree.worktreePath)
    assert.deepEqual(next.sessions, [plain, inWorktree])
    assert.deepEqual(Object.keys(next.sessions[1]!), ['roomId', 'sessionId', 'worktreePath'], 'id and path in one entry')
    assert.equal(withSessionEntry(row('dsh-agent', [inWorktree]), 'dsh-agent', 'room_b', 'sess-b2', '/repo/.agents/worktrees/bot-rooms-bot_1-def').sessions[0]?.worktreePath, '/repo/.agents/worktrees/bot-rooms-bot_1-def', 'a replacement session\'s new path wins over the old one')
  })

  it('no path given (a later init frame, a reopen after the cap): the room\'s entry keeps its path, only the id moves; an entry without one stays without', () => {
    const next = withSessionEntry(row('claude-code', [plain, inWorktree]), 'claude-code', 'room_b', 'sess-b2')
    assert.deepEqual(next.sessions, [plain, { ...inWorktree, sessionId: 'sess-b2' }])
    const same = withSessionEntry(row('claude-code', [inWorktree]), 'claude-code', 'room_b', 'sess-b')
    assert.deepEqual(same, row('claude-code', [inWorktree]), 'the id and the path are written as they were, nothing else on the row moves')
    const fresh = withSessionEntry(row('claude-code', [plain]), 'claude-code', 'room_a', 'sess-a2')
    assert.deepEqual(fresh.sessions, [{ roomId: 'room_a', sessionId: 'sess-a2' }])
    assert.equal('worktreePath' in fresh.sessions[0]!, false, 'no `worktreePath: undefined` key appears')
  })

  it('a bot rebound to another kind loses the path with the ids: the old kind\'s worktree never becomes the new kind\'s session directory', () => {
    const next = withSessionEntry(row('dsh-agent', [inWorktree]), 'cli-acp', 'room_b', 'acp-b')
    assert.deepEqual(next.sessions, [{ roomId: 'room_b', sessionId: 'acp-b' }], 'the new kind starts in the room directory (a legacy session, F5)')
    assert.equal(withSessionEntry(row('dsh-agent', [inWorktree]), 'cli-acp', 'room_b', 'acp-b', '/repo/.agents/worktrees/bot-rooms-bot_1-new').sessions[0]?.worktreePath, '/repo/.agents/worktrees/bot-rooms-bot_1-new', 'a path of the new kind itself is kept, of course')
  })
})
