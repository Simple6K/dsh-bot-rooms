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
 *
 * Design 011 F6 / N7: `worktreePath` comes with the id when a session born in its own worktree reports it — the
 * two are written in this one update. Without it (stream-json's init frame of every later turn, a reopen after the
 * session cap) the room's existing entry keeps its path; a rebound bot starts over, so the path goes with the ids.
 */
export function withSessionEntry(
  current: BackendRecord, kind: BackendRecord['kind'], roomId: string, sessionId: string, worktreePath?: string | undefined,
): BackendRecord {
  const kept = current.kind === kind ? current.sessions : []
  const path = worktreePath === undefined ? kept.find((entry) => entry.roomId === roomId)?.worktreePath : worktreePath
  const entry = { roomId, sessionId, ...(path === undefined ? {} : { worktreePath: path }) }
  return { ...current, kind, sessions: [...kept.filter((old) => old.roomId !== roomId), entry] }
}
