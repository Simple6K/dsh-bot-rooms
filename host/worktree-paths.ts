/**
 * Design 011 F3 / N12 / N13: the path facts of a session worktree, shared by `host/turns/worktree.ts`
 * (the session's worktree lifecycle), `host/session-row.ts` (the row closures) and the startup sweep
 * (`host/app`). A session worktree is `git worktree add` under `<repo root>/.agents/worktrees/` like a
 * dispatch's (ADR-9); the two are told apart by the directory name only — a session's is
 * `bot-rooms-<botId>-<short id>` (branch `bot-rooms/<botId>-<short id>`), a dispatch's `bot-rooms-disp_…`.
 */
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, basename, dirname, join, relative } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { GitWorktree } from './ports.ts'

/** Where worktrees live under the repository root (ADR-9; also the one line `prepare` adds to `.git/info/exclude`, N9). */
export const WORKTREES_DIR = '.agents/worktrees'

/** Design 011 F3: the branch of a session worktree, `bot-rooms/<botId>-<12 hex>` — minted by the plugin, the agent session id does not exist yet. */
export function sessionBranchOf(botId: string): string {
  return `bot-rooms/${botId}-${randomBytes(6).toString('hex')}`
}

/** `realpath` that keeps the path as written when it cannot be resolved (a directory that is gone, a test double's path). */
export function realpathOr(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

/**
 * `realpath` through the deepest ancestor that exists: a path that does not exist yet (`/link/sub/repo` under a symlinked
 * room directory) still has its existing prefix resolved, so it compares equal to the same path spelled directly.
 */
export function realpathDeep(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    const parent = dirname(dir)
    return parent === dir ? dir : join(realpathDeep(parent), basename(dir))
  }
}

/** The repository root a worktree path lives under (`<root>/.agents/worktrees/<name>` → `<root>`); `undefined` for any other shape. */
export function repoRootOfPath(path: string): string | undefined {
  const at = path.indexOf(`/${WORKTREES_DIR}/`)
  return at > 0 ? path.slice(0, at) : undefined
}

/**
 * Design 011 §4.4 ③: the bot a listed worktree path belongs to when it is a session worktree under `root`
 * (`.agents/worktrees/bot-rooms-<botId>-…`); `undefined` for anything else — a dispatch's `bot-rooms-disp_…`
 * is never touched by the sweep.
 */
export function sessionWorktreeBotIdOf(path: string, root: string, botIds: Iterable<string>): string | undefined {
  const rel = relative(realpathOr(root), realpathOr(path))
  if (rel.startsWith('..') || isAbsolute(rel) || !rel.startsWith(`${WORKTREES_DIR}/`)) return undefined
  const name = rel.slice(WORKTREES_DIR.length + 1)
  if (name.length === 0 || name.includes('/') || name.startsWith('bot-rooms-disp_')) return undefined
  for (const botId of botIds) {
    if (name.startsWith(`bot-rooms-${botId}-`)) return botId
  }
  return undefined
}

export interface SubpathCwd {
  /** The cwd the bot runs on: the same relative sub-path inside the worktree, or the worktree root. */
  readonly cwd: string
  /** The room directory's path relative to the repository root; empty when the room directory is the root. */
  readonly rel: string
  /** L26: the sub-path does not exist in the worktree (untracked — the worktree is a checkout of HEAD), so the cwd fell back to the root. */
  readonly missing: boolean
}

/**
 * Design 011 N13 (the sub-path variant): the bot's cwd inside a worktree of `repoRoot` is the room directory's
 * relative path inside the repository — `sub/` for a room directory `/repo/sub`, nothing for `/repo` itself.
 * Both sides are realpath'ed: `repoRootOf` answers a realpath, the room directory may be a symlink. A sub-path
 * that does not exist in the worktree (untracked) gives the worktree root (L26), never a mkdir.
 */
export function subpathOf(worktreePath: string, roomDirectory: string, repoRoot: string, exists: (dir: string) => boolean = existsSync): SubpathCwd {
  const rel = relative(realpathOr(repoRoot), realpathOr(roomDirectory))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { cwd: worktreePath, rel: '', missing: false }
  const cwd = join(worktreePath, rel)
  const missing = !exists(cwd)
  return { cwd: missing ? worktreePath : cwd, rel, missing }
}

/**
 * Design 011 §4.4 / L15: a worktree directory goes (`remove --force`: the directory, not the branch). A failure is
 * logged, never thrown — the row is the truth and was written first. When the directory is already gone (deleted
 * by hand), `remove` throws: the repository's worktree list is pruned instead (`prune`, L15), silently.
 */
export async function removeWorktree(worktree: GitWorktree | undefined, path: string, log: (event: string, data: Record<string, unknown>) => void): Promise<void> {
  if (worktree === undefined) return
  const prune = async (): Promise<void> => {
    const root = repoRootOfPath(path)
    if (root === undefined || worktree.prune === undefined) return
    await worktree.prune(root).catch((error: unknown) => { log('session.worktreePruneFailed', { path, reason: String(error) }) })
  }
  try {
    await worktree.remove(path)
  } catch (error) {
    // The directory went meanwhile (by hand, by a removal that ran in parallel): nothing is left to remove.
    if (!existsSync(path)) {
      await prune()
      return
    }
    log('session.worktreeRemoveFailed', { path, reason: String(error) })
  }
}
