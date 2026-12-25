/**
 * Design 011 §4.3 / §4.6: the session worktree seam of `host/turns` (J-8's pattern — `index.ts` keeps the
 * session cache and hands this module the few closures it needs). One worktree per session, created before the
 * first `open` (the CLI archives transcripts per cwd, so the session must be born inside it); the row entry
 * `{ roomId, sessionId, worktreePath }` is written only when the id lands (`host/session-row.ts`), so between
 * the two only `prepared` here knows the directory exists — a crash in that window leaves an orphan the startup
 * sweep collects (§4.4 ③). Pure path facts live in `host/worktree-paths.ts`.
 */
import { existsSync } from 'node:fs'
import type { Bot } from '../../shared/domain/types.ts'
import { withinDirectory } from '../../shared/domain/index.ts'
import type { BackendRecord } from '../storage/records.ts'
import type { GitWorktree } from '../ports.ts'
import { realpathOr, removeWorktree, sessionBranchOf, subpathOf } from '../worktree-paths.ts'

export type SessionEntry = BackendRecord['sessions'][number]

/**
 * What the cwd of (bot, room)'s next session is, decided before anything is prepared:
 * `cwd` — the room directory (a legacy session, a non-repository, L12 / L13) or an existing worktree (the row's
 * entry, or one this process prepared whose id has not landed yet); `prepare` — no entry and the room directory
 * is inside a repository: C3 once the session slot is granted, `stale` naming the entry whose worktree lies in
 * another repository or was deleted by hand (L16 / L17: replaced, never reused); `replace` — the room directory
 * left every repository while the row still names a worktree (L17 → L12): the entry and its directory go, the
 * session opens in the room directory with no new one.
 */
export type CwdPlan =
  | { readonly kind: 'cwd'; readonly cwd: string | undefined }
  | { readonly kind: 'prepare'; readonly root: string; readonly stale?: string | undefined }
  | { readonly kind: 'replace'; readonly cwd: string | undefined; readonly stale: string }

/** A worktree this process prepared; `path` is absent when the prepare failed and the session falls back to the room directory (L12). */
export interface PreparedWorktree {
  readonly path: string | undefined
  readonly cwd: string | undefined
}

export interface WorktreeInternals {
  readonly worktree: GitWorktree | undefined
  readonly log: (event: string, data: Record<string, unknown>) => void
  readonly keyOf: (botId: string, roomId: string) => string
  /** Design 003 N1: the room's directory, else the bot's own first one. */
  readonly baseOf: (bot: Bot, roomId: string) => string | undefined
  readonly sessionEntryOf?: ((botId: string, roomId: string) => SessionEntry | undefined) | undefined
  readonly isMember: (botId: string, roomId: string) => boolean
  readonly forgetGeneration: (key: string) => number
}

/** The decision table of design 011 §4.3 `sessionCwdOf`, pure over the facts the caller read. */
export function cwdPlanOf(input: {
  readonly base: string | undefined
  readonly entry: SessionEntry | undefined
  readonly prepared: PreparedWorktree | undefined
  /** L13: the id + path write failed — this session lives in the room directory until it is replaced. */
  readonly refused: boolean
  /** `undefined` = the room directory is no repository (L12) or its worktree could not be prepared. */
  readonly root: string | undefined
  /** L16: whether a row entry's worktree directory still exists; the default asks the file system. */
  readonly exists?: ((path: string) => boolean) | undefined
}): CwdPlan {
  const { base, entry, prepared, root } = input
  if (base === undefined || input.refused) return { kind: 'cwd', cwd: base }
  if (prepared !== undefined) return { kind: 'cwd', cwd: root === undefined ? (prepared.path ?? base) : subpathOf(prepared.path ?? base, base, root).cwd }
  if (entry !== undefined) {
    // N8: a session from before the design never moves into a worktree.
    if (entry.worktreePath === undefined) return { kind: 'cwd', cwd: base }
    // L16: the directory was deleted by hand (`git worktree remove` / prune included) — never resumed in: the CLI adapters'
    // `mkdir` would bring it back as an empty plain directory while the row still calls it a worktree. Replaced like L17's.
    if (root !== undefined && (input.exists ?? existsSync)(entry.worktreePath) === false) return { kind: 'prepare', root, stale: entry.worktreePath }
    // L17: the room directory left every repository → the entry and its directory go, the session is a legacy one from here on
    // (L12). `rootOf` answers `undefined` for a failed `rev-parse` too: a transient git failure costs the session its context once.
    if (root === undefined) return { kind: 'replace', cwd: base, stale: entry.worktreePath }
    // L17: the room directory moved within its repository → the same worktree, the new sub-path; to another one → replaced.
    return withinDirectory(root, entry.worktreePath)
      ? { kind: 'cwd', cwd: subpathOf(entry.worktreePath, base, root).cwd }
      : { kind: 'prepare', root, stale: entry.worktreePath }
  }
  if (root === undefined) return { kind: 'cwd', cwd: base }
  return { kind: 'prepare', root }
}

export interface SessionWorktrees {
  /** Design 011 §4.3: the cwd the next session of (bot, room) runs on, and whether a worktree is to be prepared for it. */
  planOf(bot: Bot, roomId: string): Promise<CwdPlan>
  /**
   * C3: `prepare(root, bot-rooms/<botId>-<short id>)`, then the member / generation re-check. `undefined` = the
   * (bot, room) was forgotten / the bot left meanwhile: the directory is gone again and no session may open.
   */
  prepare(key: string, bot: Bot, roomId: string, root: string, generation: number): Promise<PreparedWorktree | undefined>
  /** A prepared directory goes with its table entry (L13 / L25 / L17's old one / the forget paths); never throws. */
  discard(key: string, reason: string): Promise<void>
  /** A directory of a row entry goes (the deletion paths, `forgetBot` by row); never throws. */
  remove(path: string): Promise<void>
  isPrepared(key: string): boolean
  preparedOf(botId: string, roomId: string): string | undefined
  /** The id + path write landed: the directory is the row's now. */
  recorded(botId: string, roomId: string): void
  /** L13: the id + path write failed — this session lives in the room directory from here on. */
  refuse(key: string): void
  /** A replaced / forgotten (bot, room): its prepared directory goes and its marks clear. */
  forget(key: string, reason: string): Promise<void>
  /** Every (bot, room) whose key passes `pick` — `forgetBot` / `forgetRoom`'s in-flight prepares included (design 002 B3 / 011 §4.4). */
  forgetWhere(pick: (key: string) => boolean, reason: string): Promise<void>
  dispose(): void
}

export function createSessionWorktrees(internals: WorktreeInternals): SessionWorktrees {
  const { worktree, log, keyOf } = internals
  /** §4.6: `key → prepared worktree`, from a successful `prepare` until the row write lands or the open is given up. */
  const prepared = new Map<string, PreparedWorktree>()
  /** L12: directories that are no repository / whose worktree could not be prepared — one log each, no second attempt. */
  const unavailable = new Set<string>()
  /** L26: keys whose sub-path is missing in the worktree — one log each. */
  const subpathMissing = new Set<string>()
  /** L13: keys whose id + path write failed. */
  const refused = new Set<string>()
  /** L16: row worktrees found deleted by hand — one log each (the entry is replaced on the spot). */
  const goneLogged = new Set<string>()

  const rootOf = async (base: string): Promise<string | undefined> => {
    if (worktree?.repoRootOf === undefined) return undefined
    return await worktree.repoRootOf(base).catch(() => undefined)
  }
  const exists = (path: string): boolean => worktree?.exists?.(path) ?? existsSync(path)
  const markUnavailable = (botId: string, roomId: string, base: string, extra: Record<string, unknown>): void => {
    unavailable.add(realpathOr(base))
    log('session.worktreeUnavailable', { botId, roomId, base, ...extra })
  }

  const discard = async (key: string, reason: string): Promise<void> => {
    const entry = prepared.get(key)
    prepared.delete(key)
    if (entry?.path === undefined) return
    await removeWorktree(worktree, entry.path, log)
    log('session.worktreeDiscarded', { path: entry.path, reason })
  }

  const remove = async (path: string): Promise<void> => { await removeWorktree(worktree, path, log) }

  const planOf = async (bot: Bot, roomId: string): Promise<CwdPlan> => {
    const base = internals.baseOf(bot, roomId)
    // No worktree adapter (a profile without one): every session is the room directory's, as before the design.
    if (worktree === undefined) return { kind: 'cwd', cwd: base }
    const key = keyOf(bot.id, roomId)
    const entry = internals.sessionEntryOf?.(bot.id, roomId)
    const isRefused = refused.has(key)
    // The repository is asked only where its answer can change the plan: a legacy entry (no path) is the room directory whatever it is.
    const skip = base === undefined || isRefused || (entry !== undefined && entry.worktreePath === undefined && !prepared.has(key))
    let root = skip || base === undefined ? undefined : await rootOf(base)
    if (root !== undefined && base !== undefined && unavailable.has(realpathOr(base))) root = undefined
    // L12: no repository (never `git init`ed, or the room directory just left it) — one log per directory; the session lives in
    // the room directory like a legacy one.
    if (!skip && base !== undefined && root === undefined && (entry === undefined || entry.worktreePath !== undefined) && !prepared.has(key) && !unavailable.has(realpathOr(base))) markUnavailable(bot.id, roomId, base, {})
    // L16: the row names a worktree whose directory is gone — replaced below; said once, the plan carries the rest.
    if (entry?.worktreePath !== undefined && !exists(entry.worktreePath) && !goneLogged.has(entry.worktreePath)) {
      goneLogged.add(entry.worktreePath)
      log('session.worktreeMissing', { botId: bot.id, roomId, path: entry.worktreePath })
    }
    return cwdPlanOf({ base, entry, prepared: prepared.get(key), refused: isRefused, root, exists })
  }

  const prepare = async (key: string, bot: Bot, roomId: string, root: string, generation: number): Promise<PreparedWorktree | undefined> => {
    const base = internals.baseOf(bot, roomId)
    if (worktree === undefined || base === undefined) return { path: undefined, cwd: base }
    const branch = sessionBranchOf(bot.id)
    let made: Awaited<ReturnType<GitWorktree['prepare']>>
    try {
      made = await worktree.prepare(root, branch)
    } catch (error) {
      // L12: never committed, `worktree add` failed — the session lives in the room directory.
      markUnavailable(bot.id, roomId, base, { reason: String(error) })
      return { path: undefined, cwd: base }
    }
    const sub = subpathOf(made.path, base, root)
    if (sub.missing && !subpathMissing.has(key)) {
      subpathMissing.add(key)
      log('session.worktreeSubpathMissing', { botId: bot.id, roomId, rel: sub.rel })
    }
    const entry: PreparedWorktree = { path: made.path, cwd: sub.cwd }
    prepared.set(key, entry)
    log('session.worktreePrepared', { botId: bot.id, roomId, path: made.path, root, branch, subpath: sub.rel })
    // The prepare took seconds: a forget or a removal meanwhile makes this a late worktree (Y-4's rule for the session, L25 for its directory).
    const member = internals.isMember(bot.id, roomId)
    if (!member || internals.forgetGeneration(key) !== generation) {
      await discard(key, member ? 'session forgotten' : 'bot left the room')
      return undefined
    }
    return entry
  }

  return {
    planOf,
    prepare,
    discard,
    remove,
    isPrepared: (key) => prepared.has(key),
    preparedOf: (botId, roomId) => prepared.get(keyOf(botId, roomId))?.path,
    recorded(botId, roomId) {
      const key = keyOf(botId, roomId)
      const entry = prepared.get(key)
      prepared.delete(key)
      if (entry !== undefined) log('session.worktreeRecorded', { botId, roomId, path: entry.path })
    },
    refuse: (key) => { refused.add(key) },
    async forget(key, reason) {
      refused.delete(key)
      subpathMissing.delete(key)
      await discard(key, reason)
    },
    async forgetWhere(pick, reason) {
      for (const key of [...prepared.keys(), ...refused, ...subpathMissing]) {
        if (!pick(key)) continue
        refused.delete(key)
        subpathMissing.delete(key)
        await discard(key, reason)
      }
    },
    dispose() {
      // A prepared directory whose id never landed is the startup sweep's (§4.4 ③); nothing here removes directories on unload.
      prepared.clear()
      refused.clear()
      subpathMissing.clear()
      unavailable.clear()
      goneLogged.clear()
    },
  }
}
