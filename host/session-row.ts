/**
 * The `backends` row's session entries (`host/index.ts` `recordSession` / `knownSessionOf` / the two deletion
 * closures, lifted out of the cordis entry so the composition root's tests reach the production path). Design 003
 * N6: one entry `{ roomId, sessionId }` per bot per room; design 011 F6 / N7 / §10-1: an entry gets its
 * `worktreePath` only together with the id, in the same update, when the session was born in a worktree this
 * process prepared — and that write is awaited by the adapter (`record` returns a promise only then), because a
 * session must never run on in a worktree the row does not know (L13).
 */
import type { BackendKind } from '../shared/protocol/enums.ts'
import { LIMITS } from '../shared/protocol/limits.ts'
import type { RetryOptions } from './storage/retry.ts'
import { withStorageRetry } from './storage/retry.ts'
import type { Storage } from './storage/index.ts'
import type { BackendRecord } from './storage/records.ts'
import type { TurnsFacade } from './facade.ts'
import { withSessionEntry } from './backends/session-key.ts'

export type Log = (event: string, data: Record<string, unknown>) => void

/** The turns methods the row write needs (design 011 §3 `TurnsDeps` row: late-bound through `app.facade`, like `storedKind`). */
export type WorktreeTurns = Pick<TurnsFacade, 'preparedWorktreeOf' | 'worktreeRecorded' | 'worktreeRecordFailed' | 'sessionIdLanded'>

export interface SessionRowDeps {
  /** The `backends` table once the app is built; `undefined` before that (an `onSession` that early has no row to keep). */
  readonly storageOf: () => Storage['backends'] | undefined
  /** The bot's current binding kind; a stored session is reused only when the row has it too (a rebound bot starts over). */
  readonly kindOf: (botId: string) => string | undefined
  readonly turnsOf: () => WorktreeTurns | undefined
  /** Design 011 §4.4 「换绑后端种类」: the OLD kind's adapter closes the room's session before its worktree directory goes. */
  readonly disposeRoomOfKind?: ((kind: BackendKind, botId: string, roomId: string) => Promise<void>) | undefined
  /** `host/worktree-paths.ts` `removeWorktree` bound to the adapter and the log. */
  readonly removeWorktree?: ((path: string) => Promise<void>) | undefined
  readonly log: Log
  readonly retry?: RetryOptions | undefined
}

export interface SessionRow {
  /**
   * The room's session id lands in the row. Returns a promise to await exactly when a worktree was prepared for
   * this (bot, room) (design 011 §3 `onSession`): the id and the path are one update with one bounded retry, and a
   * failure rejects — the adapter closes the session it just made and turns falls back to the room directory (L13).
   * Without a worktree it is fire-and-forget as before: a failure is logged, the session simply opens fresh next time.
   */
  record(kind: BackendKind, botId: string, roomId: string | undefined, sessionId: string): Promise<void> | undefined
  knownSessionOf(kind: BackendKind): (botId: string, roomId: string | undefined) => string | undefined
  /** Design 003: the room's entry leaves the row (a failed write propagates, #7); its worktree directory goes after — the row is the truth (design 011 §4.4). */
  forgetRoom(botId: string, roomId: string): Promise<void>
  /** Design 002 B4: the bot's whole row goes. */
  forgetRow(botId: string): Promise<void>
}

export function createSessionRow(deps: SessionRowDeps): SessionRow {
  /** Two rooms of one bot may report their ids at once: the writes of one bot run in a chain, each `update` sees the one before (design 003 N6). */
  const writes = new Map<string, Promise<void>>()

  const knownSessionOf = (kind: BackendKind) => (botId: string, roomId: string | undefined): string | undefined => {
    const record = deps.storageOf()?.get(botId)
    return record !== undefined && record.kind === kind && deps.kindOf(botId) === kind ? record.sessions.find((entry) => entry.roomId === roomId)?.sessionId : undefined
  }

  /** Design 011 §4.4: a bot rebound to another kind loses every entry — the old kind's processes still live in their worktrees, so they are closed first. */
  const disposeRebound = async (current: BackendRecord, botId: string): Promise<void> => {
    const withPaths = current.sessions.filter((entry) => entry.worktreePath !== undefined)
    for (const entry of withPaths) {
      await deps.disposeRoomOfKind?.(current.kind, botId, entry.roomId)
      await deps.removeWorktree?.(entry.worktreePath as string)
    }
    deps.log('session.worktreeKindChanged', { botId, from: current.kind, removed: withPaths.length })
  }

  const record = (kind: BackendKind, botId: string, roomId: string | undefined, sessionId: string): Promise<void> | undefined => {
    // A session opened outside any room (only a bare adapter in a test) has no entry to keep.
    if (roomId === undefined) return undefined
    const path = deps.turnsOf()?.preparedWorktreeOf(botId, roomId)
    const run = async (): Promise<void> => {
      const table = deps.storageOf()
      if (table === undefined) return
      const current = table.get(botId)
      if (current !== undefined && current.kind !== kind) await disposeRebound(current, botId)
      if (current === undefined) await table.replace(botId, { botId, kind, sessions: [], workers: [] })
      if (path === undefined) {
        await table.update(botId, (row) => withSessionEntry(row, kind, roomId, sessionId))
        // Design 011 L1: the id landing is what makes a stream-json trunk forkable — the queue behind it is judged again.
        deps.turnsOf()?.sessionIdLanded(botId, roomId)
        return
      }
      try {
        // N7 / §10-1: the id and the path in ONE update, one bounded retry (the adapter's open is waiting on this).
        await withStorageRetry(() => table.update(botId, (row) => withSessionEntry(row, kind, roomId, sessionId, path)), {
          ...(deps.retry === undefined ? {} : { sleep: deps.retry.sleep }), delays: LIMITS.storageRetryDelaysMs.slice(0, 1),
        })
        deps.turnsOf()?.worktreeRecorded(botId, roomId)
        deps.turnsOf()?.sessionIdLanded(botId, roomId)
      } catch (error) {
        deps.log('session.worktreeRecordFailed', { botId, roomId, path, reason: String(error) })
        // L13: turns gives the directory back and closes the session it may already hold; the rejection is the adapter's to act on.
        await deps.turnsOf()?.worktreeRecordFailed(botId, roomId)
        throw error
      }
    }
    const previous = writes.get(botId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(run)
    writes.set(botId, next)
    void next.catch(() => undefined).finally(() => { if (writes.get(botId) === next) writes.delete(botId) })
    if (path === undefined) {
      void next.catch((error: unknown) => { deps.log('backend.sessionRecordFailed', { botId, roomId, error: String(error) }) })
      return undefined
    }
    return next
  }

  return {
    record,
    knownSessionOf,
    async forgetRoom(botId, roomId) {
      const table = deps.storageOf()
      if (table === undefined || table.get(botId) === undefined) return
      // Read before the write (design 011 分歧五): a failed row write propagates and nothing is removed; a failed removal is only logged.
      const path = table.get(botId)?.sessions.find((entry) => entry.roomId === roomId)?.worktreePath
      await table.update(botId, (current) => ({ ...current, sessions: current.sessions.filter((entry) => entry.roomId !== roomId) }))
      if (path !== undefined) await deps.removeWorktree?.(path)
    },
    async forgetRow(botId) {
      await deps.storageOf()?.delete(botId)
    },
  }
}
