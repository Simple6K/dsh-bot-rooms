/**
 * The session key every adapter keeps its live sessions by (design 003 N2): one session per bot per
 * room. The separator is one no id contains, so a bot's entries are found by prefix and no two pairs
 * collide. A worker's input has no room; its session is the dispatch's own and never keyed here.
 */
import type { BackendRecord } from '../storage/records.ts'

export function sessionKey(botId: string, roomId: string | undefined): string {
  return `${botId}\u0000${roomId ?? ''}`
}

export function sessionKeyPrefix(botId: string): string {
  return `${botId}\u0000`
}

/**
 * The bot's `backends` row after one of its rooms reported a session id (design 003 N6): the room's entry is
 * replaced, the other rooms keep theirs. A row of another kind is a bot rebound to another backend: its old
 * kind's session ids must never reach the new one, so they go and the row takes the new kind.
 */
export function withSessionEntry(current: BackendRecord, kind: BackendRecord['kind'], roomId: string, sessionId: string): BackendRecord {
  const sessions = current.kind === kind ? current.sessions : []
  return { ...current, kind, sessions: [...sessions.filter((entry) => entry.roomId !== roomId), { roomId, sessionId }] }
}
