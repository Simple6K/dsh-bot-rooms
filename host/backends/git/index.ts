/**
 * GitWorktree adapter (ADR-9): `git worktree add` / `remove` as short-lived subprocesses. The
 * design names `ctx.subprocess`; this adapter uses `node:child_process` because the command is
 * one-shot and the dsh subprocess service brings a spec / credential model meant for long-lived
 * agents (recorded in DECISIONS). Output is never echoed beyond stderr (F10 / F11). Design 011 adds
 * `repoRootOf` / `list` / `prune` and the one local write into the human's repository: the exclude line.
 */
import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import { WorktreeFailed, type GitWorktree } from '../../ports.ts'
import { WORKTREES_DIR } from '../../worktree-paths.ts'
import { excludeWorktrees } from './exclude.ts'

export interface GitWorktreeOptions {
  /**
   * Where worktrees live under the MAIN repository root (design ADR-9). The default is the one layout fact `WORKTREES_DIR`:
   * the path helpers (`repoRootOfPath` / `sessionWorktreeBotIdOf`) and the exclude line assume it, so another root leaves
   * the L15 prune fallback and the startup orphan sweep blind.
   */
  readonly root?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly execFile?: typeof execFile | undefined
  /** Design 011 N9 / L27: the exclude line's failure is logged here and nowhere else; absent → silent. */
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

const GIT_TIMEOUT_MS = 30_000

function git(exec: typeof execFile, cwd: string | undefined, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    exec('git', args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) {
        reject(new WorktreeFailed(stderr.toString().trim() || error.message))
        return
      }
      resolve(stdout.toString().trim())
    })
  })
}

/** A failing git call answers `undefined` (the callers that can go on without it: `repoRootOf` outside a repository). */
async function gitOrUndefined(exec: typeof execFile, cwd: string, args: readonly string[], timeoutMs: number): Promise<string | undefined> {
  try {
    return await git(exec, cwd, args, timeoutMs)
  } catch {
    return undefined
  }
}

/**
 * The MAIN repository root of whichever worktree `repo` is (ADR-9 layout: the directory that holds `.git`). Every worktree
 * of a repository goes under it: `--git-common-dir` answers the main `.git` from a linked worktree and its own `.git` from
 * the main one, as a realpath (`--path-format=absolute`). A dispatch prepared from a session worktree (design 011 N12)
 * therefore gets a SIBLING of that worktree, never a directory inside it — the session's `worktree remove --force`
 * would delete the nested directory and leave a `prunable` entry behind.
 */
async function mainRootOf(exec: typeof execFile, repo: string, timeoutMs: number): Promise<string> {
  return dirname(await git(exec, repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'], timeoutMs))
}

export function createGitWorktree(options: GitWorktreeOptions = {}): GitWorktree {
  const exec = options.execFile ?? execFile
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS
  const root = options.root ?? WORKTREES_DIR
  const log = options.log ?? (() => undefined)

  return {
    async prepare(repo, branch) {
      // Design 011 N9 / §10-3: first, so every worktree of this repository — a dispatch's included — is hidden
      // from the human's `git status`; a failure here never fails the prepare (L27).
      await excludeWorktrees(exec, repo, root, timeoutMs, log)
      // The base is the HEAD of `repo` as given (a session worktree's commits, N12); only the placement is the main root's.
      const baseCommit = await git(exec, repo, ['rev-parse', 'HEAD'], timeoutMs)
      const mainRoot = await mainRootOf(exec, repo, timeoutMs)
      const path = `${mainRoot}/${root}/${branch.replaceAll('/', '-')}`
      // `worktree add` runs in the main worktree: it owns the worktree table, and `repo` (a session's copy) may be going away.
      await git(exec, mainRoot, ['worktree', 'add', '-b', branch, path, baseCommit], timeoutMs)
      return { path, baseCommit }
    },
    async remove(path) {
      // `git worktree remove` must run inside the repository that owns the worktree: from any other cwd git answers
      // "not a working tree" (the plugin's own cwd is the dsh host's, never the human's repository). The repository
      // root is the path's prefix before the worktree directory (ADR-9's layout) — the MAIN root for every worktree
      // `prepare` makes, session and dispatch alike, so this is a worktree of the owning repository either way.
      const at = path.indexOf(`/${root}/`)
      await git(exec, at > 0 ? path.slice(0, at) : undefined, ['worktree', 'remove', '--force', path], timeoutMs)
    },
    async repoRootOf(dir) {
      // `--show-toplevel` fails outside any repository; it answers a realpath, so the two sides compare as real paths.
      const top = await gitOrUndefined(exec, dir, ['rev-parse', '--show-toplevel'], timeoutMs)
      return top === undefined || top.length === 0 ? undefined : top
    },
    async list(repo) {
      const out = await git(exec, repo, ['worktree', 'list', '--porcelain'], timeoutMs)
      return out.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
    },
    async prune(repo) {
      await git(exec, repo, ['worktree', 'prune'], timeoutMs)
    },
  }
}
